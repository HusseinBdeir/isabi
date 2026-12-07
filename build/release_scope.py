"""Deterministic, fail-closed diff classifier for ISABI Command Center fast-track releases.

Given the base and head git states of `isabi` and `isabi-app`, decides whether the combined diff
is strictly confined to isolated modules/styles/SVG/i18n-dict/registered-gate edits (`"scoped"`)
or touches any core runtime, shared ledger, sync/store, migration, seed, or unrecognized path (`"full"`).

Any parse failure, git failure, submodule, deletion of a core/tracked asset, or unrecognized path
fails closed to `"full"`.
"""
from __future__ import annotations

import ast
import difflib
import hashlib
import json
import os
import re
import shlex
import subprocess
from pathlib import Path
from typing import Iterable, Sequence

FAST_TRACK_ENV = "ISABI_FAST_TRACK"

_RE_CACHE = re.compile(rb"(isabi-mfg-v)[0-9]+(?:\.[0-9]+)*")
_RE_HTML_VER = re.compile(rb"(__MFG_SHELL_VER\s*=\s*['\"])[0-9]+(?:\.[0-9]+)*(['\"])")
_RE_QUERY = re.compile(rb"(\?v=)[0-9]+\.[0-9]+\.[0-9]+")

_RE_D1_MIN_SHELL = re.compile(r"(export\s+const\s+MIN_SYNC_SHELL_VER\s*=\s*['\"])([^'\"]+)(['\"])")
_RE_SRV_MIN_SHELL = re.compile(r"(^MIN_SYNC_SHELL_VER\s*=\s*['\"])([^'\"]+)(['\"])", re.M)

_I18N_DICT_START = "  const DICT = {\n    en: {},\n    ar: "
_I18N_DICT_FR_SEP = "\n    },\n    fr: "
_I18N_DICT_END = "\n  };\n\n"

_RE_SCRIPT_BLOCK = re.compile(r"<script\b[^>]*>[\s\S]*?</script>", re.I)
_RE_STYLE_BLOCK = re.compile(r"<style\b[^>]*>[\s\S]*?</style>", re.I)
_RE_HEAD_BLOCK = re.compile(r"<head\b[^>]*>[\s\S]*?</head>", re.I)
_RE_DOM_ID = re.compile(r"""\bid\s*=\s*(?:"([^"]*)"|'([^']*)')""", re.I)
_RE_INLINE_HANDLER = re.compile(r"""\bon[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)""", re.I)
_RE_SVG_BLOCK = re.compile(r"<svg\b[^>]*>[\s\S]*?</svg>", re.I)
_RE_META_LINK_IFRAME = re.compile(r"<(?:meta|link|style|iframe)\b[^>]*>", re.I)
_RE_STRUCTURAL_OPEN_TAG = re.compile(r"<(?:script|style|meta|link|iframe|base|object|embed)\b", re.I)

_RE_VERIFY_GATE_PATH = re.compile(r"^build/verify_[A-Za-z0-9_.-]+\.(?:mjs|py)$")
_RE_CLIENT_SEED_PATH = re.compile(r"^data/clients/[A-Za-z0-9_-]+_seed\.json$")
_RE_BRAND_SVG_PATH = re.compile(r"^css/brand/[A-Za-z0-9_-]+\.svg$")

_DISALLOWED_VERIFY_GATES = frozenset({
    "build/verify_mfg.mjs",
    "build/verify_speed_budget.mjs",
})

_BOOT_GATE = ("isabi-app", "build/verify_boot_saved_scope.mjs", "node")
_PWA_GATE = ("isabi", "build/verify_pwa_ios_contract.py", "python")

_CLIENT_PORTAL_GATES: tuple[tuple[str, str, str], ...] = (
    ("isabi", "build/verify_client_portal_edge.mjs", "node"),
    ("isabi-app", "build/verify_bazooka_phase1.py", "python"),
    ("isabi-app", "build/verify_bazooka_phase2.mjs", "node"),
    ("isabi-app", "build/verify_bazooka_phase3.mjs", "node"),
    ("isabi-app", "build/verify_bazooka_phase4.mjs", "node"),
    ("isabi-app", "build/verify_bazooka_phase5.mjs", "node"),
    ("isabi-app", "build/verify_bazooka_candidate_sim.mjs", "node"),
)

_OWNER_BILLING_GATES: tuple[tuple[str, str, str], ...] = (
    ("isabi", "build/verify_owner_billing_edge.mjs", "node"),
    ("isabi-app", "build/verify_billing_phase4.mjs", "node"),
)

_MIN_SHELL_GATES: tuple[tuple[str, str, str], ...] = (
    ("isabi-app", "build/verify_min_shell_ver_local.py", "python"),
    ("isabi", "build/verify_min_shell_parity.py", "python"),
    ("isabi-app", "build/verify_shell_gate_and_reload.mjs", "node"),
)

_APP_SCOPED_GATES: dict[str, tuple[tuple[str, str, str], ...]] = {
    "js/totp_auth.js": (
        ("isabi-app", "build/verify_totp_e2e.mjs", "node"),
        ("isabi", "build/verify_totp_edge.mjs", "node"),
    ),
    "js/passkeys.js": (
        ("isabi-app", "build/verify_passkeys_e2e.mjs", "node"),
        ("isabi", "build/verify_passkeys_edge.mjs", "node"),
    ),
    "js/step_up_auth.js": (
        ("isabi-app", "build/verify_step_up_auth.mjs", "node"),
        ("isabi-app", "build/verify_totp_e2e.mjs", "node"),
    ),
    "css/step_up_auth.css": (
        ("isabi-app", "build/verify_step_up_auth.mjs", "node"),
        ("isabi-app", "build/verify_totp_e2e.mjs", "node"),
    ),
    "js/client_portal.js": _CLIENT_PORTAL_GATES,
    "css/client_portal.css": _CLIENT_PORTAL_GATES,
    "js/owner_billing.js": _OWNER_BILLING_GATES,
    "css/owner_billing.css": _OWNER_BILLING_GATES,
    "js/command_palette.js": (("isabi-app", "build/verify_command_palette.mjs", "node"),),
    "css/command_palette.css": (("isabi-app", "build/verify_command_palette.mjs", "node"),),
    "js/saved_views.js": (
        ("isabi-app", "build/verify_void_btn_ui.mjs", "node"),
        ("isabi-app", "build/verify_form_craft.mjs", "node"),
    ),
    "js/void_log.js": (
        ("isabi-app", "build/verify_void_log.mjs", "node"),
        ("isabi-app", "build/verify_double_tap_guards.mjs", "node"),
    ),
    "js/icons.js": (
        ("isabi-app", "build/verify_universal_name_caps.mjs", "node"),
        ("isabi-app", "build/verify_table_craft.mjs", "node"),
        ("isabi-app", "build/verify_void_btn_ui.mjs", "node"),
    ),
    "css/app.css": (
        ("isabi-app", "build/verify_page_proportions.mjs", "node"),
        ("isabi-app", "build/verify_table_craft.mjs", "node"),
        ("isabi-app", "build/verify_mobile_popovers.mjs", "node"),
    ),
    "css/form_craft.css": (
        ("isabi-app", "build/verify_form_craft.mjs", "node"),
        ("isabi-app", "build/verify_form_proportions.mjs", "node"),
    ),
    "build/i18n_dict.json": (("isabi-app", "build/verify_i18n_templates.mjs", "node"),),
}

_AUX_CSS_FILES = frozenset({
    "css/ai_edge.css",
    "css/ask_isabi.css",
    "css/daily_ops.css",
    "css/doc_scanner.css",
    "css/fleet_pnl.css",
    "css/geo_dispatch.css",
    "css/smart_scan.css",
    "css/telematics.css",
    "css/workflow.css",
})

_AUX_CSS_GATES: tuple[tuple[str, str, str], ...] = (
    ("isabi-app", "build/verify_page_proportions.mjs", "node"),
    ("isabi-app", "build/verify_form_proportions.mjs", "node"),
)

_SITE_SCOPED_GATES: dict[str, tuple[tuple[str, str, str], ...]] = {
    "functions/_lib/client_portal.js": _CLIENT_PORTAL_GATES,
    "functions/_lib/client_workbook.js": _CLIENT_PORTAL_GATES,
    "functions/_lib/owner_billing.js": _OWNER_BILLING_GATES,
    "functions/_lib/totp.js": (
        ("isabi", "build/verify_totp_edge.mjs", "node"),
        ("isabi-app", "build/verify_totp_e2e.mjs", "node"),
    ),
    "functions/_lib/webauthn.js": (
        ("isabi", "build/verify_passkeys_edge.mjs", "node"),
        ("isabi-app", "build/verify_passkeys_e2e.mjs", "node"),
    ),
}


def fast_track_enabled() -> bool:
    raw = (os.environ.get(FAST_TRACK_ENV) or "").strip().lower()
    return raw not in ("off", "0", "false", "no")


def restamp_bytes(data: bytes, ver: str = "0.0.0") -> bytes:
    """Normalize SHELL_CACHE, __MFG_SHELL_VER, and ?v=X.Y.Z stamps while keeping all other bytes untouched."""
    v = ver.encode("ascii")
    out = _RE_CACHE.sub(lambda m: m.group(1) + v, data)
    out = _RE_HTML_VER.sub(lambda m: m.group(1) + v + m.group(2), out)
    return _RE_QUERY.sub(lambda m: m.group(1) + v, out)


def _canonical_entry_gate_pairs(entry_gates: Sequence[str]) -> set[tuple[str, str]]:
    pairs: set[tuple[str, str]] = set()
    for g in entry_gates or ():
        where, sep, cmd = str(g or "").partition(":")
        wl = where.strip().lower()
        if not sep or wl not in ("isabi-app", "mfg-web", "isabi"):
            continue
        repo_k = "isabi" if wl == "isabi" else "isabi-app"
        try:
            argv = shlex.split(cmd.strip().replace("\\", "/"))
        except ValueError:
            continue
        if len(argv) >= 2 and argv[0] in ("node", "python", "python3", "py"):
            pairs.add((repo_k, argv[1].removeprefix("./")))
    return pairs


def parse_release_gates_from_sync_src(src_text: str) -> set[tuple[str, str, str]]:
    """Parse RELEASE_GATES (repo, rel, interp) tuples from sync_app.py AST."""
    try:
        tree = ast.parse(src_text)
    except SyntaxError:
        return set()
    out: set[tuple[str, str, str]] = set()
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "RELEASE_GATES" for t in node.targets):
            val = node.value
        elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name) and node.target.id == "RELEASE_GATES":
            val = node.value
        else:
            continue
        if not isinstance(val, (ast.List, ast.Tuple)):
            continue
        for elt in val.elts:
            if isinstance(elt, ast.Tuple) and len(elt.elts) == 3:
                items = [e.value if isinstance(e, ast.Constant) and isinstance(e.value, str) else None for e in elt.elts]
                if all(isinstance(x, str) for x in items):
                    out.add((items[0], items[1], items[2]))  # type: ignore[arg-type]
    return out


def _classify_index_html(base_b: bytes | None, head_b: bytes | None) -> tuple[str, tuple[tuple[str, str, str], ...], str]:
    """Return ('stamp' | 'scoped' | 'full', extra_gates, reason) for index.html."""
    if base_b is None or head_b is None:
        return "full", (), "index.html added or deleted"
    nb = restamp_bytes(base_b).replace(b"\r\n", b"\n")
    nh = restamp_bytes(head_b).replace(b"\r\n", b"\n")
    if nb == nh:
        return "stamp", (), "stamp-only index.html"
    try:
        tb = nb.decode("utf-8")
        th = nh.decode("utf-8")
    except UnicodeDecodeError:
        return "full", (), "index.html non-UTF-8"

    if _RE_STRUCTURAL_OPEN_TAG.findall(tb) != _RE_STRUCTURAL_OPEN_TAG.findall(th):
        return "full", (), "index.html structural tag open sequence changed"
    if _RE_SCRIPT_BLOCK.findall(tb) != _RE_SCRIPT_BLOCK.findall(th):
        return "full", (), "index.html <script> tag or inline script changed"
    if _RE_STYLE_BLOCK.findall(tb) != _RE_STYLE_BLOCK.findall(th):
        return "full", (), "index.html <style> block changed"
    hb = _RE_HEAD_BLOCK.search(tb)
    hh = _RE_HEAD_BLOCK.search(th)
    if (hb is None) != (hh is None) or (hb is not None and hh is not None and hb.group(0) != hh.group(0)):
        return "full", (), "index.html <head> changed"

    def _markup_only(t: str) -> str:
        return _RE_STYLE_BLOCK.sub("", _RE_SCRIPT_BLOCK.sub("", t))

    mb, mh = _markup_only(tb), _markup_only(th)
    if _RE_META_LINK_IFRAME.findall(mb) != _RE_META_LINK_IFRAME.findall(mh):
        return "full", (), "index.html structural link/meta/style/iframe tag changed"
    if _RE_INLINE_HANDLER.findall(mb) != _RE_INLINE_HANDLER.findall(mh):
        return "full", (), "index.html inline event handler changed"

    ids_b = [a or b for a, b in _RE_DOM_ID.findall(mb)]
    ids_h = [a or b for a, b in _RE_DOM_ID.findall(mh)]
    if len(ids_h) != len(set(ids_h)):
        return "full", (), "index.html introduced duplicate DOM id"
    missing_ids = set(ids_b) - set(ids_h)
    if missing_ids:
        return "full", (), f"index.html removed DOM id(s): {', '.join(sorted(missing_ids)[:3])}"

    svg_stripped_b = _RE_SVG_BLOCK.sub("<svg/>", tb)
    svg_stripped_h = _RE_SVG_BLOCK.sub("<svg/>", th)
    if svg_stripped_b == svg_stripped_h:
        gates: list[tuple[str, str, str]] = []
        diff_lines = list(difflib.unified_diff(tb.splitlines(), th.splitlines(), n=5))
        diff_ctx = "\n".join(diff_lines).lower()
        if "authtotp" in diff_ctx or "totp" in diff_ctx:
            gates.append(("isabi-app", "build/verify_totp_e2e.mjs", "node"))
        if "passkey" in diff_ctx:
            gates.append(("isabi-app", "build/verify_passkeys_e2e.mjs", "node"))
        return "scoped", tuple(gates), "pure SVG glyph edit in index.html"

    return (
        "scoped",
        (
            ("isabi-app", "build/verify_page_proportions.mjs", "node"),
            ("isabi-app", "build/verify_form_craft.mjs", "node"),
        ),
        "non-script HTML markup/copy edit in index.html (IDs, head, and scripts intact)",
    )


def _classify_i18n_js(base_b: bytes | None, head_b: bytes | None) -> tuple[str, str]:
    if base_b is None or head_b is None:
        return "full", "js/i18n.js added or deleted"
    try:
        tb = base_b.replace(b"\r\n", b"\n").decode("utf-8")
        th = head_b.replace(b"\r\n", b"\n").decode("utf-8")
    except UnicodeDecodeError:
        return "full", "js/i18n.js non-UTF-8"

    def _split(txt: str) -> tuple[str, dict, dict] | None:
        i0 = txt.find(_I18N_DICT_START)
        i1 = txt.find(_I18N_DICT_END, i0 + len(_I18N_DICT_START)) if i0 >= 0 else -1
        if i0 < 0 or i1 < 0:
            return None
        ar_start = i0 + len(_I18N_DICT_START)
        i_fr = txt.find(_I18N_DICT_FR_SEP, ar_start)
        if i_fr < 0 or i_fr >= i1:
            return None
        ar_raw = txt[ar_start : i_fr + len("\n    }")]
        fr_raw = txt[i_fr + len(_I18N_DICT_FR_SEP) : i1]
        try:
            d_ar = json.loads(ar_raw)
            d_fr = json.loads(fr_raw)
        except ValueError:
            return None
        if not isinstance(d_ar, dict) or not isinstance(d_fr, dict):
            return None
        return txt[:i0] + txt[i1:], d_ar, d_fr

    sb = _split(tb)
    sh = _split(th)
    if sb is None or sh is None:
        return "full", "js/i18n.js DICT block unparseable"
    if sb[0] != sh[0]:
        return "full", "js/i18n.js runtime engine code outside DICT changed"
    if sb[1] == sh[1] and sb[2] == sh[2]:
        return "stamp", "js/i18n.js unchanged"
    return "scoped", "js/i18n.js compiled DICT translations only"


def _classify_min_shell_only(base_b: bytes | None, head_b: bytes | None, pat: re.Pattern[str], label: str) -> tuple[str, str]:
    if base_b is None or head_b is None:
        return "full", f"{label} added or deleted"
    try:
        tb = base_b.replace(b"\r\n", b"\n").decode("utf-8")
        th = head_b.replace(b"\r\n", b"\n").decode("utf-8")
    except UnicodeDecodeError:
        return "full", f"{label} non-UTF-8"
    mb = pat.findall(tb)
    mh = pat.findall(th)
    if len(mb) != 1 or len(mh) != 1:
        return "full", f"{label} missing single MIN_SYNC_SHELL_VER definition"
    nb = pat.sub(r"\g<1>0.0.0\g<3>", tb)
    nh = pat.sub(r"\g<1>0.0.0\g<3>", th)
    if nb == nh:
        return "scoped", f"{label} MIN_SYNC_SHELL_VER bump only"
    return "full", f"{label} runtime code changed beyond MIN_SYNC_SHELL_VER"


def _classify_sync_app_gates_only(
    base_b: bytes | None,
    head_b: bytes | None,
    *,
    known_release_gates: set[tuple[str, str, str]],
) -> tuple[str, tuple[tuple[str, str, str], ...], str]:
    if base_b is None or head_b is None:
        return "full", (), "build/sync_app.py added or deleted"
    try:
        tb = base_b.replace(b"\r\n", b"\n").decode("utf-8")
        th = head_b.replace(b"\r\n", b"\n").decode("utf-8")
    except UnicodeDecodeError:
        return "full", (), "build/sync_app.py non-UTF-8"

    def _extract(src: str) -> tuple[str, list[tuple[str, str, str]]] | None:
        try:
            tree = ast.parse(src)
        except SyntaxError:
            return None
        lines = src.splitlines(keepends=True)
        offsets: list[int] = [0]
        for ln in lines:
            offsets.append(offsets[-1] + len(ln.encode("utf-8")))
        src_b = src.encode("utf-8")
        spans: list[tuple[int, int]] = []
        items: list[tuple[str, str, str]] | None = None
        for node in tree.body:
            if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "RELEASE_GATES" for t in node.targets):
                val = node.value
            elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name) and node.target.id == "RELEASE_GATES":
                val = node.value
            else:
                continue
            if items is not None or not isinstance(val, (ast.List, ast.Tuple)):
                return None
            parsed: list[tuple[str, str, str]] = []
            for elt in val.elts:
                if not (isinstance(elt, ast.Tuple) and len(elt.elts) == 3):
                    return None
                strs = [e.value if isinstance(e, ast.Constant) and isinstance(e.value, str) else None for e in elt.elts]
                if not all(isinstance(x, str) for x in strs):
                    return None
                parsed.append((strs[0], strs[1], strs[2]))  # type: ignore[arg-type]
            items = parsed
            s_byte = offsets[node.lineno - 1] + node.col_offset
            e_byte = offsets[(node.end_lineno or node.lineno) - 1] + (node.end_col_offset or node.col_offset)
            spans.append((s_byte, e_byte))
        if items is None or len(spans) != 1:
            return None
        s0, e0 = spans[0]
        masked = (src_b[:s0] + b"RELEASE_GATES = []" + src_b[e0:]).decode("utf-8", errors="replace")
        return masked, items

    eb = _extract(tb)
    eh = _extract(th)
    if eb is None or eh is None:
        return "full", (), "build/sync_app.py RELEASE_GATES AST unparseable"
    if eb[0] != eh[0]:
        return "full", (), "build/sync_app.py changed outside RELEASE_GATES"
    removed = set(eb[1]) - set(eh[1])
    if removed:
        return "full", (), f"build/sync_app.py removed gate(s) from RELEASE_GATES: {sorted(removed)[0]}"
    added = [g for g in eh[1] if g not in set(eb[1])]
    for repo_k, rel_k, interp_k in added:
        if repo_k not in ("isabi", "isabi-app") or interp_k not in ("python", "node"):
            return "full", (), f"build/sync_app.py added invalid gate spec {(repo_k, rel_k, interp_k)}"
        if not _RE_VERIFY_GATE_PATH.match(rel_k) or rel_k in _DISALLOWED_VERIFY_GATES:
            return "full", (), f"build/sync_app.py added disallowed/core gate {rel_k}"
        known_release_gates.add((repo_k, rel_k, interp_k))
    return "scoped", tuple(added), "build/sync_app.py additive RELEASE_GATES registration only"


def _classify_verify_script(
    repo_k: str,
    status: str,
    rel: str,
    *,
    entry_gate_pairs: set[tuple[str, str]],
    known_release_gates: set[tuple[str, str, str]],
) -> tuple[bool, tuple[tuple[str, str, str], ...], str]:
    if status == "D":
        return False, (), f"deleted gate {repo_k}/{rel}"
    if rel in _DISALLOWED_VERIFY_GATES:
        return False, (), f"core suite {repo_k}/{rel} changed"
    interp = "python" if rel.endswith(".py") else "node"
    spec = (repo_k, rel, interp)
    if spec in known_release_gates:
        return True, (spec,), f"registered release gate {repo_k}/{rel}"
    if (repo_k, rel) in entry_gate_pairs:
        return True, (), f"branch gate {repo_k}/{rel}"
    return False, (), f"unregistered gate {repo_k}/{rel} not named in --gate"


def classify_diff_blobs(
    *,
    app_changes: Sequence[tuple[str, str, bytes | None, bytes | None]],
    site_changes: Sequence[tuple[str, str, bytes | None, bytes | None]],
    entry_gates: Sequence[str] = (),
    known_release_gates: Iterable[tuple[str, str, str]] | None = None,
) -> dict:
    """Pure fail-closed classifier over in-memory `(status, rel_path, base_bytes, head_bytes)` tuples."""

    def _full(reason: str, changed_app: list[str] | None = None, changed_site: list[str] | None = None) -> dict:
        return {
            "tier": "full",
            "reason": reason,
            "changedApp": changed_app or [],
            "changedSite": changed_site or [],
            "gates": [],
            "scopeHash": "",
        }

    if not fast_track_enabled():
        return _full(f"{FAST_TRACK_ENV}=off")

    known_gates = set(known_release_gates or ())
    entry_pairs = _canonical_entry_gate_pairs(entry_gates)

    eff_app: list[str] = []
    eff_site: list[str] = []
    gates: set[tuple[str, str, str]] = set()
    reasons: list[str] = []
    saw_app_runtime = False

    # Inspect build/sync_app.py first when present so newly added RELEASE_GATES are known when checking build/verify_*.
    ordered_site = sorted(site_changes, key=lambda x: 0 if x[1].replace("\\", "/").lstrip("/") == "build/sync_app.py" else 1)

    for status, rel, base_b, head_b in ordered_site:
        rel_n = rel.replace("\\", "/").lstrip("/")
        if status.startswith(("R", "C")):
            return _full(f"site rename/copy path requires full verification: {rel_n}")
        if rel_n == "app" or rel_n.startswith("app/") or rel_n == "functions/_lib/deployed_shell.js":
            continue
        if status == "D":
            return _full(f"isabi deleted file {rel_n}")
        if rel_n == "build/sync_app.py":
            kind, extra, why = _classify_sync_app_gates_only(base_b, head_b, known_release_gates=known_gates)
            if kind == "full":
                return _full(why)
            eff_site.append(rel_n)
            gates.update(extra)
            reasons.append(why)
            continue
        if rel_n == "functions/_lib/d1_store.js":
            kind, why = _classify_min_shell_only(base_b, head_b, _RE_D1_MIN_SHELL, "functions/_lib/d1_store.js")
            if kind == "full":
                return _full(why)
            eff_site.append(rel_n)
            gates.update(_MIN_SHELL_GATES)
            reasons.append(why)
            continue
        if rel_n in _SITE_SCOPED_GATES:
            eff_site.append(rel_n)
            gates.update(_SITE_SCOPED_GATES[rel_n])
            reasons.append(rel_n)
            continue
        if _RE_VERIFY_GATE_PATH.match(rel_n):
            ok, extra, why = _classify_verify_script("isabi", status, rel_n, entry_gate_pairs=entry_pairs, known_release_gates=known_gates)
            if not ok:
                return _full(why)
            eff_site.append(rel_n)
            gates.update(extra)
            reasons.append(why)
            continue
        return _full(f"isabi core/unscoped path changed: {rel_n}")

    for status, rel, base_b, head_b in app_changes:
        rel_n = rel.replace("\\", "/").lstrip("/")
        if status.startswith(("R", "C")):
            return _full(f"isabi-app rename/copy path requires full verification: {rel_n}")
        if status == "D":
            return _full(f"isabi-app deleted file {rel_n}")
        if rel_n in ("sw.js", "manifest.json"):
            if base_b is None or head_b is None:
                return _full(f"isabi-app {rel_n} added or deleted")
            if restamp_bytes(base_b).replace(b"\r\n", b"\n") == restamp_bytes(head_b).replace(b"\r\n", b"\n"):
                continue
            return _full(f"isabi-app {rel_n} changed beyond version stamp")
        if rel_n == "index.html":
            kind, extra, why = _classify_index_html(base_b, head_b)
            if kind == "stamp":
                continue
            if kind == "full":
                return _full(why)
            eff_app.append(rel_n)
            gates.update(extra)
            saw_app_runtime = True
            reasons.append(why)
            continue
        if rel_n == "js/i18n.js":
            kind, why = _classify_i18n_js(base_b, head_b)
            if kind == "stamp":
                continue
            if kind == "full":
                return _full(why)
            eff_app.append(rel_n)
            gates.add(("isabi-app", "build/verify_i18n_templates.mjs", "node"))
            saw_app_runtime = True
            reasons.append(why)
            continue
        if rel_n == "server.py":
            kind, why = _classify_min_shell_only(base_b, head_b, _RE_SRV_MIN_SHELL, "server.py")
            if kind == "full":
                return _full(why)
            eff_app.append(rel_n)
            gates.update(_MIN_SHELL_GATES)
            reasons.append(why)
            continue
        if rel_n in _APP_SCOPED_GATES:
            eff_app.append(rel_n)
            gates.update(_APP_SCOPED_GATES[rel_n])
            if not rel_n.startswith("build/"):
                saw_app_runtime = True
            reasons.append(rel_n)
            continue
        if rel_n in _AUX_CSS_FILES or _RE_BRAND_SVG_PATH.match(rel_n):
            eff_app.append(rel_n)
            gates.update(_AUX_CSS_GATES)
            saw_app_runtime = True
            reasons.append(rel_n)
            continue
        if _RE_CLIENT_SEED_PATH.match(rel_n):
            eff_app.append(rel_n)
            gates.update(_CLIENT_PORTAL_GATES)
            saw_app_runtime = True
            reasons.append(rel_n)
            continue
        if _RE_VERIFY_GATE_PATH.match(rel_n):
            ok, extra, why = _classify_verify_script("isabi-app", status, rel_n, entry_gate_pairs=entry_pairs, known_release_gates=known_gates)
            if not ok:
                return _full(why)
            eff_app.append(rel_n)
            gates.update(extra)
            reasons.append(why)
            continue
        return _full(f"isabi-app core/unscoped path changed: {rel_n}")

    if not eff_app and not eff_site:
        return _full("no effective scoped file diff found")

    if saw_app_runtime:
        gates.add(_BOOT_GATE)
        gates.add(_PWA_GATE)
    elif eff_site and any(r.startswith("functions/_lib/") for r in eff_site):
        gates.add(_BOOT_GATE)

    sorted_gates = sorted(gates)
    sig_payload = json.dumps(
        {"gates": sorted_gates, "app": sorted(eff_app), "site": sorted(eff_site)},
        separators=(",", ":"),
    ).encode("utf-8")
    scope_hash = hashlib.sha256(sig_payload).hexdigest()[:12]
    summary = "; ".join(dict.fromkeys(reasons))
    if len(summary) > 160:
        summary = summary[:157] + "..."
    return {
        "tier": "scoped",
        "reason": summary,
        "changedApp": sorted(eff_app),
        "changedSite": sorted(eff_site),
        "gates": sorted_gates,
        "scopeHash": scope_hash,
    }


def _git_raw_changes(repo: Path, base_ref: str, head_ref: str) -> tuple[bool, list[tuple[str, str, bytes | None, bytes | None]], str]:
    """Read `(status, path, base_bytes, head_bytes)` from `git diff --raw -z` fail-closed."""
    try:
        r_b = subprocess.run(
            ["git", "--no-optional-locks", "rev-parse", "--verify", f"{base_ref}^{{commit}}"],
            cwd=str(repo), capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30, check=False,
        )
        r_h = subprocess.run(
            ["git", "--no-optional-locks", "rev-parse", "--verify", f"{head_ref}^{{commit}}"],
            cwd=str(repo), capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30, check=False,
        )
    except (OSError, subprocess.SubprocessError) as exc:
        return False, [], f"git rev-parse failed in {repo}: {exc}"
    if r_b.returncode != 0 or r_h.returncode != 0:
        return False, [], f"git rev-parse failed in {repo} ({base_ref}..{head_ref})"
    if r_b.stdout.strip() == r_h.stdout.strip():
        return True, [], ""

    try:
        r_diff = subprocess.run(
            ["git", "--no-optional-locks", "diff", "--raw", "--no-renames", "-z", base_ref, head_ref],
            cwd=str(repo), capture_output=True, timeout=60, check=False,
        )
    except (OSError, subprocess.SubprocessError) as exc:
        return False, [], f"git diff failed in {repo}: {exc}"
    if r_diff.returncode != 0:
        return False, [], f"git diff exit {r_diff.returncode} in {repo}"

    tokens = r_diff.stdout.split(b"\0")
    out: list[tuple[str, str, bytes | None, bytes | None]] = []
    i = 0
    while i < len(tokens):
        meta = tokens[i]
        i += 1
        if not meta:
            continue
        if i >= len(tokens):
            return False, [], f"malformed git diff --raw record in {repo}"
        path_b = tokens[i]
        i += 1
        try:
            meta_s = meta.decode("utf-8", errors="strict")
            path_s = path_b.decode("utf-8", errors="strict")
        except UnicodeDecodeError:
            return False, [], f"non-UTF-8 path in git diff in {repo}"
        if not meta_s.startswith(":"):
            return False, [], f"unexpected git diff header in {repo}"
        parts = meta_s[1:].split()
        if len(parts) < 5:
            return False, [], f"malformed git diff meta in {repo}"
        old_mode, new_mode, old_oid, new_oid, status = parts[:5]
        if old_mode == "160000" or new_mode == "160000":
            return False, [], f"submodule diff {path_s} requires full suite"
        if status.startswith(("R", "C")):
            return False, [], f"rename/copy diff {path_s} requires full suite"

        def _read_oid(oid: str) -> tuple[bool, bytes | None]:
            if set(oid) == {"0"}:
                return True, None
            rc_cat = subprocess.run(
                ["git", "--no-optional-locks", "cat-file", "blob", oid],
                cwd=str(repo), capture_output=True, timeout=30, check=False,
            )
            if rc_cat.returncode != 0:
                return False, None
            return True, rc_cat.stdout

        ok_old, base_bytes = _read_oid(old_oid)
        ok_new, head_bytes = _read_oid(new_oid)
        if not ok_old or not ok_new:
            return False, [], f"unreadable git blob for {path_s} in {repo}"
        out.append((status, path_s, base_bytes, head_bytes))
    return True, out, ""


def _load_known_release_gates(site_repo: Path | None, head_site: str) -> set[tuple[str, str, str]]:
    if site_repo is None:
        return set()
    try:
        r = subprocess.run(
            ["git", "--no-optional-locks", "cat-file", "blob", f"{head_site}:build/sync_app.py"],
            cwd=str(site_repo), capture_output=True, timeout=30, check=False,
        )
        if r.returncode == 0 and r.stdout:
            return parse_release_gates_from_sync_src(r.stdout.decode("utf-8", errors="replace"))
    except (OSError, subprocess.SubprocessError):
        pass
    sync_p = site_repo / "build" / "sync_app.py"
    if sync_p.is_file():
        try:
            return parse_release_gates_from_sync_src(sync_p.read_text(encoding="utf-8", errors="replace"))
        except OSError:
            pass
    return set()


def classify_release_scope(
    site_repo: Path | str | None,
    app_repo: Path | str | None,
    *,
    base_site: str = "origin/main",
    head_site: str = "HEAD",
    base_app: str = "origin/main",
    head_app: str = "HEAD",
    entry_gates: Sequence[str] = (),
    known_release_gates: Iterable[tuple[str, str, str]] | None = None,
) -> dict:
    """Classify the batch diff across `(site_repo, app_repo)` as `'scoped'` or `'full'` (fail-closed)."""
    if not fast_track_enabled():
        return {
            "tier": "full",
            "reason": f"{FAST_TRACK_ENV}=off",
            "changedApp": [],
            "changedSite": [],
            "gates": [],
            "scopeHash": "",
        }

    site_p = Path(site_repo) if site_repo else None
    app_p = Path(app_repo) if app_repo else None

    site_changes: list[tuple[str, str, bytes | None, bytes | None]] = []
    app_changes: list[tuple[str, str, bytes | None, bytes | None]] = []

    if site_p is not None:
        ok_s, site_changes, err_s = _git_raw_changes(site_p, base_site, head_site)
        if not ok_s:
            return {
                "tier": "full",
                "reason": err_s or "failed to diff isabi",
                "changedApp": [],
                "changedSite": [],
                "gates": [],
                "scopeHash": "",
            }

    if app_p is not None:
        ok_a, app_changes, err_a = _git_raw_changes(app_p, base_app, head_app)
        if not ok_a:
            return {
                "tier": "full",
                "reason": err_a or "failed to diff isabi-app",
                "changedApp": [],
                "changedSite": [],
                "gates": [],
                "scopeHash": "",
            }

    known = set(known_release_gates) if known_release_gates is not None else _load_known_release_gates(site_p, head_site)
    return classify_diff_blobs(
        app_changes=app_changes,
        site_changes=site_changes,
        entry_gates=entry_gates,
        known_release_gates=known,
    )
