"""Replay and measure ISABI release history (Phase 0 of the Release Lanes Plan).

Read-only analysis tool (zero side effects on classification or release routing):
  1. Walks and pairs the newest N (default 120) `batch:` merges across `isabi-app` and `isabi`,
     diffing each merged branch tip against `merge-base(first parent, tip)`.
  2. Replays `release_scope.classify_diff_blobs` against every merge pair and ranks Top 20 `full` reasons.
  3. Builds the Revision 2 hook-token index across JS UI and browser gates, checks strict markup-only
     preservation, and groups the 120 merges into the 4 Phase 1 buckets:
       Cosmetic | One industry | Cross-industry visual | Shared core
  4. Correlates `~/.theo/isabi-release-batches.log`, `~/.theo/isabi-release-driver.log`, and
     `isabi-release-lead-logs/*.log` to sort failed events into Flake, Time limit, One change's own
     fault, and Changes that only fail together.
  5. Computes shipped releases per day, exact wire bytes (raw and gzip) re-fetched by a signed-in
     phone on shell version bumps, and projected daily lock utilization under Phase 5/6 targets.

Run:
  python build/scope_replay.py --dry
  python build/scope_replay.py --limit 120 --report-out ... --json-out ...
"""
from __future__ import annotations

import argparse
import ast
import collections
import concurrent.futures
import contextlib
import datetime as dt
import functools
import html.parser
import json
import os
import pathlib
import re
import statistics
import subprocess
import sys
import zlib
from typing import Any, Sequence

sys.stdout.reconfigure(encoding="utf-8")

BUILD = pathlib.Path(__file__).resolve().parent
SITE_REPO_DEFAULT = BUILD.parent
APP_REPO_DEFAULT = SITE_REPO_DEFAULT.parent / "isabi-app"

sys.path.insert(0, str(BUILD))
import release_scope as RS  # noqa: E402

_ORIG_TOKENIZE_JS_AST = RS._tokenize_js_ast


@functools.lru_cache(maxsize=4)
def _cached_tokenize_tuple(src_text: str) -> tuple[Any, ...] | None:
    res = _ORIG_TOKENIZE_JS_AST(src_text)
    return tuple(res) if res is not None else None


def _fast_tokenize_js_ast(src_text: str) -> list[Any] | None:
    res = _cached_tokenize_tuple(src_text)
    return list(res) if res is not None else None

BUCKET_COSMETIC = "Cosmetic"
BUCKET_ONE_INDUSTRY = "One industry"
BUCKET_CROSS_VISUAL = "Cross-industry visual"
BUCKET_SHARED_CORE = "Shared core"

CAUSE_TIMEOUT = "Time limit"
CAUSE_FLAKE = "Flake"
CAUSE_SINGLE = "One change's own fault"
CAUSE_PAIR = "Changes that only fail together"

_STRING_TOK_TYPES = frozenset({"STR", "STRING", "TPL", "TPL_HEAD", "TPL_MID", "TPL_TAIL"})
_COSMETIC_HTML_ATTRS = frozenset({"class", "style", "title", "aria-label"})
_MUTATING_LOGIC_HINTS = re.compile(
    r"\b(?:fetch|d1|sql|insert|update|delete|save|persist|commit|post|put|patch|"
    r"fifo|vat|ttc|journal|ledger|coa|balance|trial|invoice|payment|retainer|"
    r"auth|rbac|role|perm|stepup|totp|webauthn|session|sync|sw|cache|migrate|"
    r"schema|eval|Function)\b",
    re.IGNORECASE,
)

_CORE_RUNTIME_SYM_RE = re.compile(
    r"(?:Sync|Auth|Totp|StepUp|Passkey|Fifo|Vat|Ledger|Journal|Cash|Kpi|Seed|Kept|"
    r"Void|Statutory|Official|PeriodClose|Hygiene|Counterparty|Approval|Role|Shift|"
    r"Perk|Payroll|FleetBucket|Memo)"
)
_ISOLATED_JS_FILES = frozenset({
    "js/client_portal.js",
    "js/owner_billing.js",
    "build/extract_bazooka_source.py",
})
_CROSS_UI_MODULES = frozenset({
    "js/table_columns.js",
    "js/a11y_dialog.js",
    "js/command_palette.js",
    "js/icons.js",
})
_NON_CORE_STAMP_FILES = frozenset({
    "sw.js",
    "manifest.json",
    "js/seed_manifest.js",
    "js/local_dev_roster.js",
    "sitemap.xml",
    "functions/_lib/deployed_shell.js",
})

# Direct mapping from RS._APP_SYMBOL_RULES rule_name to single-industry/domain name
# Cross-industry rules ("treasury_eoq", "unsent_voids", "form_table_craft",
# "staff_ids", "kiosk_opt", "face_enrol") intentionally omitted.
_RULE_INDUSTRY_MAP: dict[str, str] = {
    "trading": "Trading",
    "hospitality": "Hospitality",
    "realestate": "RealEstate",
    "holding": "Holding",
    "insurance": "Insurance",
}

_INDUSTRY_PREFIX_RULES: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("Trading", re.compile(r"^(?:_?(?:trd|Trd|TRD)(?:_|[A-Z0-9])|[A-Za-z0-9_$]*(?:Trading|Korri|Shacman|HoldSlip|QuoteSheet|QuoteCard))")),
    ("Hospitality", re.compile(r"^(?:_?(?:hsp|Hsp|HSP)(?:_|[A-Z0-9])|SAFE_HSP_|[A-Za-z0-9_$]*(?:Hospitality|PosCatalog|PosFloor|HspMenu|Blanca|LaUna|Cabana))")),
    ("RealEstate", re.compile(r"^(?:_?(?:rePhase|reTenant|reLease|rePeriod|reOfficial)|RE_ENTITY_|_RE_STATUTORY_|[A-Za-z0-9_$]*(?:RealEstate|ReTenant|ReLease|LeaseStep|c4235))")),
    ("Holding", re.compile(r"^(?:_?(?:hld|Hld|HLD)(?:_|[A-Z0-9])|_IC_CO_ALIASES|[A-Za-z0-9_$]*(?:Holding|Intercompany))")),
    ("Insurance", re.compile(r"^(?:_?(?:ins|Ins|INS)(?:_|[A-Z0-9])|[A-Za-z0-9_$]*(?:Insurance|Bordereau))")),
    ("Manufacturing", re.compile(r"^(?:_?(?:mfg|Mfg|MFG|wtc|WTC|bbc|BBC)(?:_|[A-Z0-9])|[A-Za-z0-9_$]*(?:Lions|Quarry|BatchPlant|DieselRecon|SteepCorridor|Haulage))")),
    ("ClientPortal", re.compile(r"^(?:_?(?:bazooka|Bazooka|clientPortal|ClientPortal)|_?cli_(?:_|[A-Z0-9]))")),
    ("Billing", re.compile(r"^(?:_?(?:ownerBilling|OwnerBilling|payRail|PayRail|retainer|Retainer)|canViewOwnerBilling)")),
)

_SITE_VERTICAL_PATH_RULES: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("Hospitality", re.compile(r"^(?:pos/|app/pos/|functions/api/(?:pos_|hsp_)|build/verify_hsp)")),
    ("Workforce", re.compile(r"^(?:attendance/|app/attendance/|functions/api/(?:attendance|shifts|payroll)|build/verify_(?:attendance|workforce|kiosk))")),
    ("ClientPortal", re.compile(r"^(?:app/client/|functions/api/client_|build/verify_(?:bazooka|client_))")),
    ("Billing", re.compile(r"^(?:app/pay/|pay/|functions/api/(?:owner_billing|pay|retainer)|build/verify_(?:billing|owner_billing))")),
    ("Trading", re.compile(r"^build/verify_tr(?:d|ading_)")),
    ("RealEstate", re.compile(r"^build/verify_re(?:_|_phase|$)")),
    ("Holding", re.compile(r"^build/verify_h(?:ld|olding_)")),
    ("Insurance", re.compile(r"^build/verify_ins(?:_|urance|$)")),
    ("Manufacturing", re.compile(r"^build/verify_(?:mfg|lions_)")),
)

_APP_PATH_INDUSTRY_RULES: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("ClientPortal", re.compile(r"^(?:build/(?:verify_(?:bazooka|client_)|extract_bazooka)|(?:js|css)/client_portal)")),
    ("Billing", re.compile(r"^(?:build/verify_(?:billing|owner_billing)|(?:js|css)/owner_billing)")),
    ("Hospitality", re.compile(r"^(?:build/verify_hsp|(?:js|css)/(?:hsp|pos))")),
    ("Trading", re.compile(r"^build/verify_trading")),
    ("RealEstate", re.compile(r"^build/verify_re_")),
    ("Holding", re.compile(r"^build/verify_holding")),
    ("Insurance", re.compile(r"^build/verify_ins(?:_|urance|$)")),
    ("Manufacturing", re.compile(r"^build/verify_(?:lions|steep_corridor|site_recs|site_lifecycle)")),
)

_SHARED_UI_CSS_FILES = frozenset({
    "css/app.css",
    "css/ai_edge.css",
    "css/form_craft.css",
    "css/step_up_auth.css",
    "css/daily_ops.css",
    "css/workflow.css",
    "css/command_palette.css",
})

_DOM_SELECTOR_RE = re.compile(
    r"""(?:\b(?:querySelector(?:All)?|closest|matches|waitForSelector|locator)\s*\(\s*|\.\$\$?\s*\(\s*)(?:"([^"\n]{1,240})"|'([^'\n]{1,240})'|`([^`]{1,240})`)"""
)
_GET_BY_ID_RE = re.compile(r"""getElementById\s*\(\s*(['"])([A-Za-z0-9_-]+)\1""")
_GET_BY_CLASS_RE = re.compile(r"""getElementsByClassName\s*\(\s*(['"])([^'"]+)\1""")
_CLASSLIST_RE = re.compile(r"""classList\.(?:add|remove|toggle|contains|replace)\s*\(([^)\n]{1,200})\)""")
_DATASET_RE = re.compile(r"""\.dataset\.([A-Za-z0-9_]+)""")
_INLINE_STRING_RE = re.compile(r"""(['"])([A-Za-z0-9_-]+)\1""")
_DYNAMIC_PREFIX_RE = re.compile(
    r"""(?:\b(?:getElementById|querySelector(?:All)?)|classList\.\w+)\s*\(\s*(?:`([A-Za-z0-9_.-]{1,60}-)\$\{|(['"])([A-Za-z0-9_.-]{1,60}-)\2\s*\+)"""
)

_STEP_ORDER = {"gates": 0, "main": 1, "sync": 2, "commit": 3, "deploy": 4, "push": 5, "done": 6}


def _camel_to_kebab(name: str) -> str:
    out = re.sub(r"([a-z0-9])([A-Z])", r"\1-\2", name)
    return "data-" + out.replace("_", "-").lower()


def _git_lines(repo: pathlib.Path, args: Sequence[str], *, check: bool = True) -> list[str]:
    proc = subprocess.run(
        ["git", "-C", str(repo), *args],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=check,
    )
    return proc.stdout.splitlines()


def _read_blobs(repo: pathlib.Path, shas: Sequence[str]) -> dict[str, bytes]:
    wanted = [s for s in dict.fromkeys(shas) if s and set(s) != {"0"}]
    if not wanted:
        return {}
    proc = subprocess.Popen(
        ["git", "-C", str(repo), "cat-file", "--batch"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    raw_out, _ = proc.communicate(("\n".join(wanted) + "\n").encode("ascii"))
    result: dict[str, bytes] = {}
    pos, n = 0, len(raw_out)
    while pos < n:
        nl = raw_out.find(b"\n", pos)
        if nl < 0:
            break
        parts = raw_out[pos:nl].decode("ascii", errors="replace").split()
        pos = nl + 1
        if len(parts) >= 3 and parts[1] != "missing":
            sz = int(parts[2])
            result[parts[0]] = raw_out[pos : pos + sz]
            pos += sz + 1  # trailing LF
    return result


def _diff_tree_entries(repo: pathlib.Path, base_sha: str, tip_sha: str) -> list[tuple[str, str, str, str]]:
    """Return list of (status, path, old_blob_sha, new_blob_sha)."""
    proc = subprocess.run(
        ["git", "-C", str(repo), "diff-tree", "-r", "-M", "--raw", "--no-commit-id", "-z", base_sha, tip_sha],
        capture_output=True,
        check=True,
    )
    tokens = proc.stdout.split(b"\x00")
    out: list[tuple[str, str, str, str]] = []
    i = 0
    while i < len(tokens):
        meta = tokens[i]
        if not meta:
            i += 1
            continue
        meta_s = meta.decode("utf-8", errors="replace")
        parts = meta_s.split()
        if len(parts) < 5 or not parts[0].startswith(":"):
            i += 1
            continue
        old_sha, new_sha, status = parts[2], parts[3], parts[4]
        i += 1
        if status.startswith(("R", "C")) and i + 1 < len(tokens):
            _old_path = tokens[i].decode("utf-8", errors="replace")
            new_path = tokens[i + 1].decode("utf-8", errors="replace")
            i += 2
            out.append((status, new_path, old_sha, new_sha))
        elif i < len(tokens):
            path = tokens[i].decode("utf-8", errors="replace")
            i += 1
            out.append((status, path, old_sha, new_sha))
    return out


def _parse_batch_merge_subject(subject: str) -> tuple[str, str, str]:
    """Extract (normalized_title, holder, clean_branch) from a `batch:` merge commit subject."""
    s = subject.strip()
    holder = ""
    branch = ""
    title = s
    m = re.match(r"^(batch:\s*.*?)\s+\(([^;()]+(?:\s*\([^)]*\))?);\s*([^()\s]+)\s+[0-9a-f]{6,12}\)\s*$", s)
    if m:
        title = m.group(1).strip()
        holder = m.group(2).strip()
        branch = m.group(3).strip()
    else:
        m2 = re.match(r"^(batch:\s*.*?)\s+\(([^;()]+);\s*([^)]+)\)\s*$", s)
        if m2:
            title = m2.group(1).strip()
            holder = m2.group(2).strip()
            branch = m2.group(3).strip()
    norm_branch = branch[:-5] if branch.endswith("-site") else branch
    norm_title = re.sub(r"\s+", " ", title).strip()
    return norm_title, holder, norm_branch


def walk_and_pair_batch_merges(
    app_repo: pathlib.Path,
    site_repo: pathlib.Path,
    ref: str,
    limit: int,
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    """Collect the newest `limit` paired batch change units across `isabi-app` and `isabi`."""
    fetch_n = max(limit * 4, 240)
    app_lines = _git_lines(app_repo, ["log", ref, "--first-parent", "--merges", "-n", str(fetch_n), "--format=%H\t%P\t%ct\t%cI\t%s"])
    site_lines = _git_lines(site_repo, ["log", ref, "--first-parent", "--merges", "-n", str(fetch_n), "--format=%H\t%P\t%ct\t%cI\t%s"])

    def _parse_lines(lines: list[str]) -> list[dict[str, Any]]:
        rows: list[dict[str, Any]] = []
        for idx, line in enumerate(lines):
            parts = line.split("\t", 4)
            if len(parts) != 5:
                continue
            sha, parents_s, ct_s, ci_s, subj = parts
            if not subj.lstrip().startswith("batch:"):
                continue
            parents = parents_s.split()
            if len(parents) < 2:
                continue
            title, holder, norm_branch = _parse_batch_merge_subject(subj)
            rows.append({
                "sha": sha,
                "p1": parents[0],
                "p2": parents[-1],
                "ct": int(ct_s),
                "ci": ci_s,
                "subject": subj,
                "title": title,
                "holder": holder,
                "normBranch": norm_branch,
                "idx": idx,
            })
        return rows

    app_merges = _parse_lines(app_lines)
    site_merges = _parse_lines(site_lines)

    used_site: set[int] = set()
    units: list[dict[str, Any]] = []

    for a in app_merges:
        best_j: int | None = None
        best_dist = 10**9
        for j, s in enumerate(site_merges):
            if j in used_site:
                continue
            if abs(a["ct"] - s["ct"]) > 900:
                continue
            same_branch = bool(a["normBranch"] and s["normBranch"] and a["normBranch"] == s["normBranch"])
            same_holder = bool(a["holder"] and s["holder"] and a["holder"] == s["holder"])
            same_title = a["title"][:60] == s["title"][:60]
            if (same_branch and same_holder) or (same_holder and same_title):
                dist = abs(a["ct"] - s["ct"])
                if dist < best_dist:
                    best_dist = dist
                    best_j = j
        site_match = site_merges[best_j] if best_j is not None else None
        if best_j is not None:
            used_site.add(best_j)
        units.append({
            "ct": a["ct"],
            "ci": a["ci"],
            "title": a["title"],
            "holder": a["holder"],
            "kind": "app+site" if site_match else "app-only",
            "app": a,
            "site": site_match,
        })

    for j, s in enumerate(site_merges):
        if j in used_site:
            continue
        units.append({
            "ct": s["ct"],
            "ci": s["ci"],
            "title": s["title"],
            "holder": s["holder"],
            "kind": "site-only",
            "app": None,
            "site": s,
        })

    units.sort(key=lambda u: u["ct"], reverse=True)
    selected = units[:limit]
    pair_counts = dict(collections.Counter(u["kind"] for u in selected))
    return selected, pair_counts


def build_hook_token_index(app_repo: pathlib.Path, site_repo: pathlib.Path, ref: str) -> dict[str, Any]:
    """Scan JS UI and browser verify gates at `ref` for DOM selector / class / id / dataset hooks."""
    classes: set[str] = set()
    ids: set[str] = set()
    data_attrs: set[str] = set()
    prefixes: set[str] = set()

    def _scan_text(txt: str) -> None:
        for s1, s2, s3 in _DOM_SELECTOR_RE.findall(txt):
            sel = s1 or s2 or s3
            clean = re.sub(r"\$\{[^}]*\}", " ", sel)
            for tok in re.findall(r"\.([A-Za-z_-][A-Za-z0-9_-]*)", clean):
                classes.add(tok)
            for tok in re.findall(r"#([A-Za-z_-][A-Za-z0-9_-]*)", clean):
                ids.add(tok)
            for tok in re.findall(r"\[(data-[A-Za-z0-9_-]+)", clean):
                data_attrs.add(tok.lower())
        for _q, eid in _GET_BY_ID_RE.findall(txt):
            ids.add(eid)
        for _q, clist in _GET_BY_CLASS_RE.findall(txt):
            for c in clist.split():
                if c:
                    classes.add(c)
        for args_s in _CLASSLIST_RE.findall(txt):
            for _q, tok in _INLINE_STRING_RE.findall(args_s):
                classes.add(tok)
        for camel in _DATASET_RE.findall(txt):
            data_attrs.add(_camel_to_kebab(camel))
        for p1, _q, p2 in _DYNAMIC_PREFIX_RE.findall(txt):
            pfx = p1 or p2
            if pfx:
                prefixes.add(pfx)

    def _collect_shas(repo: pathlib.Path, pred: Any) -> list[str]:
        shas: list[str] = []
        for ln in _git_lines(repo, ["ls-tree", "-r", ref]):
            if "\t" not in ln:
                continue
            meta, path = ln.split("\t", 1)
            pts = meta.split()
            if len(pts) >= 3 and pts[1] == "blob" and pred(path):
                shas.append(pts[2])
        return shas

    def _load_and_scan(repo: pathlib.Path, pred: Any) -> int:
        shas = _collect_shas(repo, pred)
        blobs = _read_blobs(repo, shas)
        for raw in blobs.values():
            _scan_text(raw.decode("utf-8", errors="replace"))
        return len(blobs)

    scanned_files = _load_and_scan(
        app_repo,
        lambda p: p.endswith((".js", ".mjs", ".py")) and (p.startswith("js/") or p.startswith("build/verify_")),
    ) + _load_and_scan(
        site_repo,
        lambda p: p.endswith((".js", ".mjs", ".py"))
        and (p.startswith("build/verify_") or p.startswith(("assets/", "pos/js/", "attendance/js/")) or "/" not in p),
    )
    classes = {c for c in classes if len(c) >= 2}
    ids = {x for x in ids if len(x) >= 2}
    return {
        "classes": classes,
        "ids": ids,
        "dataAttrs": data_attrs,
        "prefixes": prefixes,
        "scannedFiles": scanned_files,
    }


def _is_hooked_class(tok: str, hook_idx: dict[str, Any]) -> bool:
    if tok in hook_idx["classes"]:
        return True
    return any(tok.startswith(pfx) for pfx in hook_idx["prefixes"])


class _DomSkeletonParser(html.parser.HTMLParser):
    """Capture structural tag stream and non-cosmetic attributes for strict markup checks."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.tags: list[tuple[str, bool, tuple[tuple[str, str], ...]]] = []
        self.classes: set[str] = set()
        self.had_tag = False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self.had_tag = True
        kept: list[tuple[str, str]] = []
        for k, v in attrs:
            kl = k.lower()
            val = v or ""
            if kl == "class":
                for c in val.split():
                    if c:
                        self.classes.add(c)
                continue
            if kl in _COSMETIC_HTML_ATTRS:
                continue
            kept.append((kl, val))
        kept.sort()
        self.tags.append((tag.lower(), False, tuple(kept)))

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self.handle_starttag(tag, attrs)
        self.tags.append((tag.lower(), True, ()))

    def handle_endtag(self, tag: str) -> None:
        self.had_tag = True
        self.tags.append((tag.lower(), True, ()))


def _parse_html_skeleton(fragment: str) -> _DomSkeletonParser:
    p = _DomSkeletonParser()
    p.feed(fragment)
    p.close()
    return p


def _strip_js_string_token(tok_type: str, tok_val: str) -> str:
    if tok_type in ("STR", "STRING"):
        try:
            v = ast.literal_eval(tok_val)
            return v if isinstance(v, str) else tok_val[1:-1]
        except Exception:
            return tok_val[1:-1]
    s = tok_val
    if s.startswith(("`", "}")):
        s = s[1:]
    if s.endswith("${"):
        s = s[:-2]
    elif s.endswith("`"):
        s = s[:-1]
    return s


def _check_markup_strings(
    old_strs: list[tuple[str, str]],
    new_strs: list[tuple[str, str]],
    hook_idx: dict[str, Any],
) -> tuple[bool, str]:
    """Compare aligned string/template tokens for strict Rev 2 markup-only preservation."""
    old_joined = "\n__SLOT__\n".join(_strip_js_string_token(t, v) for t, v in old_strs)
    new_joined = "\n__SLOT__\n".join(_strip_js_string_token(t, v) for t, v in new_strs)
    if "<" not in old_joined and "<" not in new_joined:
        return True, "copy-only"
    p_old = _parse_html_skeleton(old_joined)
    p_new = _parse_html_skeleton(new_joined)
    if not p_old.had_tag and not p_new.had_tag:
        return True, "copy-only"
    if p_old.tags != p_new.tags:
        old_tag_names = [(t, end) for t, end, _ in p_old.tags]
        new_tag_names = [(t, end) for t, end, _ in p_new.tags]
        if old_tag_names != new_tag_names:
            return False, "html-tag-structure-changed"
        return False, "non-cosmetic-attr-changed"
    changed_classes = p_old.classes ^ p_new.classes
    for cls in changed_classes:
        if _is_hooked_class(cls, hook_idx):
            return False, f"hooked-class-touched:{cls}"
    return True, "strict-markup"


def _infer_industry_from_symbol(sym_name: str, stmt_text: str = "") -> set[str]:
    found: set[str] = set()
    for ind, pat in _INDUSTRY_PREFIX_RULES:
        if pat.search(sym_name):
            found.add(ind)
    if not found:
        for rule_name, pat, _gates, _globals in RS._APP_SYMBOL_RULES:
            if pat.search(sym_name):
                mapped = _RULE_INDUSTRY_MAP.get(rule_name)
                if mapped:
                    found.add(mapped)
    return found


def _analyze_app_js_diff(
    old_bytes: bytes | None,
    new_bytes: bytes | None,
    hook_idx: dict[str, Any],
) -> dict[str, Any]:
    """Extract changed declarations, industry footprint, and strict markup-only verdict for js/app.js."""
    out: dict[str, Any] = {
        "changedSyms": [],
        "industries": [],
        "strictMarkupOnly": False,
        "visualIntent": False,
        "blockReasons": [],
        "hasLogicOrMutation": False,
    }
    if old_bytes is None or new_bytes is None:
        out["blockReasons"].append("app.js added/deleted")
        out["hasLogicOrMutation"] = True
        return out
    old_txt = old_bytes.replace(b"\r\n", b"\n").decode("utf-8", errors="replace")
    new_txt = new_bytes.replace(b"\r\n", b"\n").decode("utf-8", errors="replace")
    old_toks = RS._tokenize_js_ast(old_txt)
    new_toks = RS._tokenize_js_ast(new_txt)
    if old_toks is None or new_toks is None or len(old_toks) < 12 or len(new_toks) < 12:
        out["blockReasons"].append("app.js unparseable")
        out["hasLogicOrMutation"] = True
        return out

    def _unwrap_stmts(toks: list[Any]) -> list[list[Any]]:
        inner = toks[5:-5] if toks[-1][1] == ";" else toks[5:-4]
        return RS._split_js_statements(inner, 1, 1)

    def _index_stmts(stmts: list[list[Any]]) -> tuple[dict[str, list[tuple[Any, list[Any]]]], list[Any]]:
        decls: dict[str, list[tuple[Any, list[Any]]]] = {}
        others: list[Any] = []
        for s in stmts:
            k, nm, _exp = RS._classify_decl_stmt(s, 1, 1, allow_window_assign=True)
            if k == "decl" and nm:
                decls.setdefault(nm, []).append((RS._stmt_sig(s), s))
            else:
                others.append(RS._stmt_sig(s))
        return decls, others

    dec_b, oth_b = _index_stmts(_unwrap_stmts(old_toks))
    dec_h, oth_h = _index_stmts(_unwrap_stmts(new_toks))

    changed_syms: list[str] = []
    industries: set[str] = set()
    all_strict = True
    any_diff = False
    all_visual_strings_only = True
    block_reasons: set[str] = set()
    has_logic_or_mutation = False

    if oth_b != oth_h:
        any_diff = True
        changed_syms.append("<top-level-init>")
        all_strict = False
        all_visual_strings_only = False
        has_logic_or_mutation = True
        block_reasons.add("top-level-init-changed")

    for nm, b_entries in dec_b.items():
        if nm not in dec_h:
            any_diff = True
            changed_syms.append(nm)
            preview = " ".join(t[1] for t in b_entries[0][1][:24])
            industries.update(_infer_industry_from_symbol(nm, preview))
            all_strict = False
            all_visual_strings_only = False
            has_logic_or_mutation = True
            block_reasons.add("stmt-delete")

    for nm, h_entries in dec_h.items():
        b_entries = dec_b.get(nm)
        if b_entries is None:
            any_diff = True
            changed_syms.append(nm)
            preview = " ".join(t[1] for t in h_entries[0][1][:24])
            industries.update(_infer_industry_from_symbol(nm, preview))
            all_strict = False
            all_visual_strings_only = False
            has_logic_or_mutation = True
            block_reasons.add("stmt-insert")
            continue
        if [sig for sig, _ in b_entries] == [sig for sig, _ in h_entries]:
            continue
        any_diff = True
        changed_syms.append(nm)
        preview = " ".join(t[1] for t in h_entries[0][1][:24])
        industries.update(_infer_industry_from_symbol(nm, preview))
        if len(b_entries) != 1 or len(h_entries) != 1:
            all_strict = False
            all_visual_strings_only = False
            has_logic_or_mutation = True
            block_reasons.add("duplicate-decl-modified")
            continue

        os_stmt, ns_stmt = b_entries[0][1], h_entries[0][1]
        if len(os_stmt) != len(ns_stmt):
            all_strict = False
            all_visual_strings_only = False
            non_str_old = [(t[0], t[1]) for t in os_stmt if t[0] not in _STRING_TOK_TYPES]
            non_str_new = [(t[0], t[1]) for t in ns_stmt if t[0] not in _STRING_TOK_TYPES]
            if non_str_old != non_str_new:
                has_logic_or_mutation = True
                block_reasons.add("js-token-count-or-logic-changed")
            else:
                block_reasons.add("template-slot-count-changed")
            continue

        old_str_toks: list[tuple[str, str]] = []
        new_str_toks: list[tuple[str, str]] = []
        stmt_non_str_diff = False
        for ot, nt in zip(os_stmt, ns_stmt):
            if (ot[0], ot[1]) != (nt[0], nt[1]):
                if ot[0] in _STRING_TOK_TYPES and nt[0] in _STRING_TOK_TYPES:
                    old_str_toks.append((ot[0], ot[1]))
                    new_str_toks.append((nt[0], nt[1]))
                else:
                    stmt_non_str_diff = True
                    break
        if stmt_non_str_diff:
            all_strict = False
            all_visual_strings_only = False
            has_logic_or_mutation = True
            block_reasons.add("js-code-token-changed")
        elif old_str_toks:
            ok_mk, why_mk = _check_markup_strings(old_str_toks, new_str_toks, hook_idx)
            if not ok_mk:
                all_strict = False
                block_reasons.add(why_mk)

    if has_logic_or_mutation:
        for s in changed_syms:
            if RS._APP_CORE_DENY_RE.match(s):
                block_reasons.add(f"core-symbol:{s}")

    out["changedSyms"] = changed_syms[:40]
    out["unmappedSyms"] = [nm for nm in changed_syms if nm and not _infer_industry_from_symbol(nm)][:40]
    out["industries"] = sorted(industries)
    out["strictMarkupOnly"] = bool(any_diff and all_strict)
    out["visualIntent"] = bool(any_diff and (all_strict or all_visual_strings_only))
    out["blockReasons"] = sorted(block_reasons)
    out["hasLogicOrMutation"] = has_logic_or_mutation
    return out


def _check_html_blob_strict(old_b: bytes | None, new_b: bytes | None, hook_idx: dict[str, Any]) -> tuple[bool, bool, str]:
    """Return (strict_cosmetic_ok, visual_intent, detail) for .html edits (ignoring ?v= noise)."""
    if old_b is None or new_b is None:
        return False, False, "html-added-or-deleted"
    t_old = RS.restamp_bytes(old_b, "0.0.0").decode("utf-8", errors="replace")
    t_new = RS.restamp_bytes(new_b, "0.0.0").decode("utf-8", errors="replace")
    if t_old == t_new:
        return True, True, "version-stamp-only"
    sc_old = re.findall(r"<script\b[^>]*>(.*?)</script>", t_old, flags=re.DOTALL | re.IGNORECASE)
    sc_new = re.findall(r"<script\b[^>]*>(.*?)</script>", t_new, flags=re.DOTALL | re.IGNORECASE)
    if sc_old != sc_new:
        return False, False, "inline-script-changed"
    p_old = _parse_html_skeleton(t_old)
    p_new = _parse_html_skeleton(t_new)
    if p_old.tags != p_new.tags:
        return False, True, "html-tag-or-attr-changed"
    for cls in p_old.classes ^ p_new.classes:
        if _is_hooked_class(cls, hook_idx):
            return False, True, f"hooked-class-touched:{cls}"
    return True, True, "strict-html-markup"


def _check_css_blob(old_b: bytes | None, new_b: bytes | None, hook_idx: dict[str, Any]) -> tuple[bool, str]:
    """Return (strict_cosmetic_ok, detail) for .css files (safe unless removing hooked selectors)."""
    if old_b is None:
        return True, "css-added"
    if new_b is None:
        return False, "css-deleted"
    t_old = RS.restamp_bytes(old_b, "0.0.0").decode("utf-8", errors="replace")
    t_new = RS.restamp_bytes(new_b, "0.0.0").decode("utf-8", errors="replace")
    old_cls = set(re.findall(r"\.([A-Za-z_-][A-Za-z0-9_-]*)", t_old))
    new_cls = set(re.findall(r"\.([A-Za-z_-][A-Za-z0-9_-]*)", t_new))
    removed_hooked = [c for c in (old_cls - new_cls) if _is_hooked_class(c, hook_idx)]
    if removed_hooked:
        return False, f"css-removed-hooked:{removed_hooked[0]}"
    return True, "css-style-only"


def _normalize_full_reason(reason: str) -> str:
    """Group noisy per-file reasons into clean actionable categories for the Top 20 table."""
    r = reason.strip()
    if r.startswith("isabi-app core/unscoped path changed:"):
        p = r.split(":", 1)[1].strip()
        return f"isabi-app unscoped path: {p}"
    if r.startswith("isabi core/unscoped path changed:"):
        p = r.split(":", 1)[1].strip()
        if p.startswith("app/js/") or p.startswith("app/"):
            p = "synced bundle mirror (" + "/".join(p.split("/")[:2]) + ")"
        return f"isabi unscoped path: {p}"
    if r.startswith("js/app.js "):
        if ":" in r:
            head, tail = r.split(":", 1)
            syms = [x.strip() for x in tail.split(",") if x.strip()]
            preview = ", ".join(syms[:2]) + (" ..." if len(syms) > 2 else "")
            return f"{head}: {preview}"
        return r
    if r.startswith("functions/[[route]].js "):
        return r[:100]
    if r.startswith("deleted or renamed file"):
        return "deleted or renamed file (fail-closed)"
    if r.startswith("no scoped files changed"):
        return "no scoped files changed (version/manifest noise or empty)"
    return r[:110]


def _is_gate_or_test_meta(p: str) -> bool:
    return (
        p.startswith(("build/verify_", "build/audit_", "build/check_", "build/_", ".github/"))
        or (p.startswith("build/") and p.endswith(("_known.json", "_allow.json")))
    )


def _is_isolated_domain_file(p: str) -> bool:
    if p in _ISOLATED_JS_FILES:
        return True
    for _ind, pat in _APP_PATH_INDUSTRY_RULES + _SITE_VERTICAL_PATH_RULES:
        if pat.search(p):
            return True
    return False


def _classify_unit_bucket(
    app_entries: list[tuple[str, str, str, str]],
    site_entries: list[tuple[str, str, str, str]],
    app_blobs: dict[str, bytes],
    site_blobs: dict[str, bytes],
    app_js_info: dict[str, Any] | None,
    hook_idx: dict[str, Any],
    scope_res: dict[str, Any],
    known_gates: set[tuple[str, str, str]],
) -> dict[str, Any]:
    """Assign each change unit into one of the 4 Phase 1 buckets + strict Rev 2 tracking."""
    app_paths = [p for _st, p, _o, _n in app_entries]
    non_mirror_site = [e for e in site_entries if not e[1].startswith("app/")]

    def _is_stamp_only_html(p: str, old_s: str, new_s: str, blobs: dict[str, bytes]) -> bool:
        if not p.endswith(".html"):
            return False
        ob, nb = blobs.get(old_s), blobs.get(new_s)
        if ob is None or nb is None:
            return False
        return RS.restamp_bytes(ob, "0.0.0") == RS.restamp_bytes(nb, "0.0.0")

    effective_paths = [
        p for _st, p, o, n in app_entries
        if p not in _NON_CORE_STAMP_FILES and not p.endswith(".md") and not _is_stamp_only_html(p, o, n, app_blobs)
    ] + [
        p for _st, p, o, n in non_mirror_site
        if p not in _NON_CORE_STAMP_FILES and not p.endswith(".md") and not _is_stamp_only_html(p, o, n, site_blobs)
    ]
    all_build_only = bool(effective_paths) and all(
        p.startswith(("build/", ".github/")) or p.endswith(".txt")
        for p in effective_paths
    ) and not any(p in ("build/i18n_dict.json", "build/i18n_engine.js") for p in effective_paths)
    all_showcase_only = bool(non_mirror_site) and not app_entries and all(
        p in ("index.html", "404.html", "styles.css", "main.js", "sitemap.xml", "robots.txt", "sw.js", "manifest.json", "_headers", "_redirects")
        or p.startswith(("assets/", "img/", "video/"))
        for p in [e[1] for e in non_mirror_site]
    )

    industries: set[str] = set()
    if app_js_info:
        industries.update(app_js_info.get("industries", []))
    for p in app_paths:
        for ind, pat in _APP_PATH_INDUSTRY_RULES:
            if pat.search(p):
                industries.add(ind)
    for _st, p, _o, _n in non_mirror_site:
        for ind, pat in _SITE_VERTICAL_PATH_RULES:
            if pat.search(p):
                industries.add(ind)
    if all_showcase_only:
        industries.add("Showcase")

    strict_cosmetic = True
    visual_intent = True
    visual_blockers: list[str] = []
    touched_core_file = False
    is_cross_ui_module = False
    i18n_engine_blocked = False

    def _inspect_file(st: str, p: str, old_s: str, new_s: str, blobs: dict[str, bytes]) -> None:
        nonlocal strict_cosmetic, visual_intent, touched_core_file, is_cross_ui_module, i18n_engine_blocked
        if p in _NON_CORE_STAMP_FILES or p.endswith(".md"):
            return
        old_b = blobs.get(old_s)
        new_b = blobs.get(new_s)
        if p == "build/i18n_dict.json":
            return
        if p == "build/sync_app.py":
            g_kind, _g_added, _g_why = RS._classify_sync_app_gates_only(old_b, new_b, known_release_gates=known_gates)
            if g_kind == "scoped":
                return
            strict_cosmetic = False
            visual_intent = False
            touched_core_file = True
            return
        if _is_gate_or_test_meta(p):
            return
        if p == "build/i18n_engine.js":
            tb = old_b.replace(b"\r\n", b"\n").decode("utf-8", errors="replace") if old_b else None
            th = new_b.replace(b"\r\n", b"\n").decode("utf-8", errors="replace") if new_b else None
            ekind, ewhy = ("full", "deleted/added") if (tb is None or th is None) else RS._classify_i18n_engine_rules(tb, th, p)
            if ekind in ("scoped", "stamp"):
                return
            i18n_engine_blocked = True
            strict_cosmetic = False
            visual_intent = False
            touched_core_file = True
            visual_blockers.append(ewhy)
            return
        if p.startswith("build/") or p.startswith("migrations/"):
            strict_cosmetic = False
            visual_intent = False
            if not _is_isolated_domain_file(p):
                touched_core_file = True
            return
        if p.endswith(".css"):
            ok, why = _check_css_blob(old_b, new_b, hook_idx)
            if not ok:
                strict_cosmetic = False
                visual_blockers.append(why)
            return
        if p.endswith(".html"):
            ok, vis, why = _check_html_blob_strict(old_b, new_b, hook_idx)
            if not ok:
                strict_cosmetic = False
                visual_blockers.append(why)
            if not vis:
                visual_intent = False
            return
        if p == "js/i18n.js" or p.startswith("js/i18n_"):
            if p == "js/i18n.js":
                kind, why = RS._classify_i18n_js(old_b, new_b)
                if kind == "full":
                    i18n_engine_blocked = True
                    strict_cosmetic = False
                    visual_intent = False
                    touched_core_file = True
                    visual_blockers.append(why)
            return
        if p == "js/app.js":
            assert app_js_info is not None
            if not app_js_info["strictMarkupOnly"]:
                strict_cosmetic = False
                visual_blockers.extend(app_js_info["blockReasons"])
            if not app_js_info["visualIntent"]:
                visual_intent = False
            return
        if p in _CROSS_UI_MODULES:
            strict_cosmetic = False
            visual_intent = True
            is_cross_ui_module = True
            return
        if _is_isolated_domain_file(p):
            strict_cosmetic = False
            visual_intent = False
            return
        if p.startswith("functions/"):
            strict_cosmetic = False
            visual_intent = False
            if (
                p in ("functions/_lib/d1_store.js", "functions/_lib/auth.js", "functions/[[route]].js", "functions/app/api/[[route]].js")
                or p.startswith("functions/api/auth")
                or scope_res.get("tier") != "scoped"
            ):
                if not _is_isolated_domain_file(p):
                    touched_core_file = True
            return
        strict_cosmetic = False
        visual_intent = False
        if scope_res.get("tier") != "scoped":
            touched_core_file = True

    for st, p, o, n in app_entries:
        _inspect_file(st, p, o, n, app_blobs)
    for st, p, o, n in non_mirror_site:
        _inspect_file(st, p, o, n, site_blobs)

    if app_js_info and app_js_info["hasLogicOrMutation"]:
        changed_syms = app_js_info.get("changedSyms", [])
        if any(RS._APP_CORE_DENY_RE.match(s) for s in changed_syms):
            touched_core_file = True
        elif len(industries) != 1 and any(_CORE_RUNTIME_SYM_RE.search(s) for s in changed_syms):
            touched_core_file = True

    has_shared_unmapped_surface = False
    if app_js_info is not None:
        if app_js_info.get("unmappedSyms"):
            has_shared_unmapped_surface = True
    elif any(p in _SHARED_UI_CSS_FILES for p in effective_paths):
        has_shared_unmapped_surface = True

    is_cross_ui_render = False
    if not strict_cosmetic and not touched_core_file and not all_build_only:
        non_meta_app = [
            p for p in effective_paths
            if not _is_gate_or_test_meta(p) and p != "build/i18n_dict.json"
        ]
        if is_cross_ui_module or (
            (len(industries) != 1 or has_shared_unmapped_surface)
            and (non_meta_app or non_mirror_site)
            and any(
                p.endswith(".css")
                or p in ("index.html", "build/toggle_groups_known.json")
                or p.startswith(("build/verify_toggle", "build/verify_company_switch", "build/verify_table_", "build/verify_page_proportions", "build/verify_form_proportions"))
                for p in app_paths
            )
            and (app_js_info is None or not any(RS._APP_CORE_DENY_RE.match(s) for s in app_js_info.get("changedSyms", [])))
        ):
            is_cross_ui_render = True

    is_six_ind = bool(industries & {"Trading", "Hospitality", "RealEstate", "Holding", "Insurance", "Manufacturing"})
    is_scoped_module = bool(industries & {"ClientPortal", "Billing", "Showcase"})
    has_non_core_i18n_only_block = bool(
        len(industries) == 1
        and i18n_engine_blocked
        and not any(
            (p == "js/app.js" and app_js_info and any(RS._APP_CORE_DENY_RE.match(s) for s in app_js_info.get("changedSyms", [])))
            or p in ("functions/_lib/d1_store.js", "functions/_lib/auth.js", "functions/[[route]].js", "functions/app/api/[[route]].js")
            or p.startswith("migrations/")
            for p in effective_paths
        )
    )

    if all_build_only:
        bucket = BUCKET_SHARED_CORE
        sub = "build-tooling-only"
    elif strict_cosmetic and effective_paths:
        bucket = BUCKET_COSMETIC
        sub = "strict-visual-tokens"
    elif len(industries) == 1 and not touched_core_file and not has_shared_unmapped_surface:
        bucket = BUCKET_ONE_INDUSTRY
        ind_name = next(iter(industries))
        sub = ("six-industry-" if is_six_ind else "single-domain-") + ind_name
    elif scope_res.get("tier") == "scoped" and len(industries) <= 1 and not strict_cosmetic and not is_cross_ui_render and not has_shared_unmapped_surface:
        bucket = BUCKET_ONE_INDUSTRY
        sub = "scoped-" + (next(iter(industries)) if industries else "single")
    elif is_cross_ui_render or (visual_intent and not touched_core_file):
        bucket = BUCKET_CROSS_VISUAL
        sub = "visual-chrome-or-blocked-cosmetic"
    else:
        bucket = BUCKET_SHARED_CORE
        sub = "core-or-multi-domain"

    # Under strict Revision 2 (§ 4.2), Cosmetic and Cross-industry visual require strict_cosmetic
    if bucket in (BUCKET_COSMETIC, BUCKET_CROSS_VISUAL) and not strict_cosmetic:
        strict_rev2_bucket = BUCKET_SHARED_CORE
    else:
        strict_rev2_bucket = bucket

    blocked_from_cosmetic = bool(
        not all_build_only
        and not touched_core_file
        and not strict_cosmetic
        and (visual_intent or is_cross_ui_render)
    )
    return {
        "bucket": bucket,
        "strictRev2Bucket": strict_rev2_bucket,
        "subCategory": sub,
        "strictCosmetic": strict_cosmetic,
        "visualIntent": visual_intent,
        "blockedFromCosmetic": blocked_from_cosmetic,
        "forcedToCoreByI18nEngine": has_non_core_i18n_only_block and bucket == BUCKET_SHARED_CORE,
        "blockReasons": sorted(set(visual_blockers))[:10],
        "industries": sorted(industries),
        "allBuildOnly": all_build_only,
        "allShowcaseOnly": all_showcase_only,
        "isSixIndustry": len(industries) == 1 and is_six_ind and not touched_core_file and not has_shared_unmapped_surface,
        "isSingleDomainOther": len(industries) == 1 and is_scoped_module and not is_six_ind and not touched_core_file and not has_shared_unmapped_surface,
    }


def _merge_base_diff_entries(repo: pathlib.Path, part: dict[str, Any] | None) -> list[tuple[str, str, str, str]]:
    if not part:
        return []
    mb_lines = _git_lines(repo, ["merge-base", part["p1"], part["p2"]], check=False)
    base_sha = mb_lines[0].strip() if mb_lines and mb_lines[0].strip() else part["p1"]
    return _diff_tree_entries(repo, base_sha, part["p2"])


@contextlib.contextmanager
def _env(values: dict[str, str | None]):
    """Set (or with None, remove) environment variables for one call and put them back afterwards: with --workers 1
    the workers run in this process."""
    saved = {k: os.environ.get(k) for k in values}
    try:
        for k, v in values.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        yield
    finally:
        for k, v in saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


def _replay_worker(args: tuple[str, str, dict[str, Any], set[tuple[str, str, str]], dict[str, Any]]) -> dict[str, Any]:
    RS._tokenize_js_ast = _fast_tokenize_js_ast
    app_repo_s, site_repo_s, unit, known_gates, hook_idx = args
    app_repo = pathlib.Path(app_repo_s)
    site_repo = pathlib.Path(site_repo_s)

    app_entries = _merge_base_diff_entries(app_repo, unit["app"])
    site_entries = _merge_base_diff_entries(site_repo, unit["site"])

    app_shas = [s for _st, _p, o, n in app_entries for s in (o, n)]
    site_shas = [s for _st, _p, o, n in site_entries for s in (o, n)]
    app_blobs = _read_blobs(app_repo, app_shas)
    site_blobs = _read_blobs(site_repo, site_shas)

    def _to_rs_changes(entries: list[tuple[str, str, str, str]], blobs: dict[str, bytes]) -> list[tuple[str, str, bytes | None, bytes | None]]:
        out = []
        for st, p, o, n in entries:
            ob = None if set(o) == {"0"} else blobs.get(o)
            nb = None if set(n) == {"0"} else blobs.get(n)
            out.append((st, p, ob, nb))
        return out

    app_changes = _to_rs_changes(app_entries, app_blobs)
    site_changes = _to_rs_changes(site_entries, site_blobs)

    with _env({RS.TIERS_ENV: "off"}):   # Phase 0 replays today's tier only (the footprint has --footprint)
        scope_res = RS.classify_diff_blobs(
            app_changes=app_changes,
            site_changes=site_changes,
            entry_gates=(),
            known_release_gates=known_gates,
        )

    app_js_info = None
    for _st, p, o, n in app_entries:
        if p == "js/app.js":
            app_js_info = _analyze_app_js_diff(app_blobs.get(o), app_blobs.get(n), hook_idx)
            break

    bucket_info = _classify_unit_bucket(
        app_entries, site_entries, app_blobs, site_blobs, app_js_info, hook_idx, scope_res, known_gates
    )

    return {
        "ci": unit["ci"],
        "ct": unit["ct"],
        "title": unit["title"],
        "holder": unit["holder"],
        "kind": unit["kind"],
        "appSha": unit["app"]["sha"][:10] if unit["app"] else None,
        "siteSha": unit["site"]["sha"][:10] if unit["site"] else None,
        "tier": scope_res.get("tier", "full"),
        "reason": scope_res.get("reason", ""),
        "reasonGroup": _normalize_full_reason(scope_res.get("reason", "")),
        "gates": scope_res.get("gates", []),
        "changedAppCount": len(app_entries),
        "changedSiteCount": len(site_entries),
        "changedAppFiles": [p for _st, p, _o, _n in app_entries][:40],
        "changedSiteFiles": [p for _st, p, _o, _n in site_entries][:40],
        "appJsSyms": app_js_info["changedSyms"] if app_js_info else [],
        **bucket_info,
    }


def _parse_iso_ts(s: str) -> float:
    return dt.datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()


def _shipped_total_secs(ev: dict[str, Any]) -> float:
    ts_val = ev.get("totalSecs")
    if isinstance(ts_val, (int, float)) and not isinstance(ts_val, bool):
        return float(ts_val)
    s_val = ev.get("secs")
    if isinstance(s_val, (int, float)) and not isinstance(s_val, bool):
        return float(s_val)
    return 0.0


def _shipped_ids(ev: dict[str, Any]) -> list[str]:
    entries = ev.get("entries")
    if isinstance(entries, list):
        found = [str(x["id"]) for x in entries if isinstance(x, dict) and x.get("id")]
        if found:
            return found
    raw_ids = ev.get("ids")
    if isinstance(raw_ids, list) and raw_ids:
        return [str(x) for x in raw_ids]
    why = str(ev.get("levelWhy") or "")
    return re.findall(r"\b(20\d{6}T\d{6}Z-[0-9a-f]{8})\b", why)


def _find_common_git_dir(site_repo: pathlib.Path) -> pathlib.Path:
    out = _git_lines(site_repo, ["rev-parse", "--git-common-dir"], check=False)
    raw = out[0].strip() if out and out[0].strip() else ".git"
    p = pathlib.Path(raw)
    return p.resolve() if p.is_absolute() else (site_repo / p).resolve()


def analyze_failed_events(
    batch_log: pathlib.Path,
    driver_log: pathlib.Path,
    site_repo: pathlib.Path,
) -> dict[str, Any]:
    """Correlate batches.log + driver.log + lead logs to classify failed attempts into 4 causes."""
    events: list[dict[str, Any]] = []
    if batch_log.is_file():
        for ln in batch_log.read_text(encoding="utf-8", errors="replace").splitlines():
            if ln.strip():
                try:
                    events.append(json.loads(ln))
                except json.JSONDecodeError:
                    continue

    driver_entries: list[tuple[float, str]] = []
    driver_by_ver: dict[str, list[str]] = collections.defaultdict(list)
    if driver_log.is_file():
        cur_ver = ""
        for ln in driver_log.read_text(encoding="utf-8", errors="replace").splitlines():
            if ln.startswith("[browser-slot]"):
                continue
            vm = re.search(r"\bv?(\d+\.\d+\.\d+)\b", ln)
            if vm:
                cur_ver = vm.group(1)
            if cur_ver and any(k in ln for k in ("ERROR:", "FAIL", "failed", "timed out", "did not finish", "limit", "stopped", "left out", "set aside", "uncommitted")):
                driver_by_ver[cur_ver].append(ln.strip())
            m = re.match(r"^\[?(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\]?\s*(.*)$", ln)
            if m:
                driver_entries.append((_parse_iso_ts(m.group(1)), m.group(2)))

    lead_logs: list[tuple[str, str, str]] = []
    lead_by_ver: dict[str, list[tuple[str, str]]] = collections.defaultdict(list)
    common_git_dir = _find_common_git_dir(site_repo)
    if common_git_dir.is_dir():
        for p in common_git_dir.rglob("isabi-release-lead-logs/*.log"):
            try:
                txt = p.read_text(encoding="utf-8", errors="replace")
            except OSError:
                continue
            vm = re.match(r"^(\d+_\d+_\d+)-", p.name)
            ver = vm.group(1).replace("_", ".") if vm else ""
            lead_logs.append((p.name, ver, txt))
            if ver:
                lead_by_ver[ver].append((p.name, txt))

    by_lock: dict[str, list[tuple[int, dict[str, Any]]]] = collections.defaultdict(list)
    by_ver: dict[str, list[tuple[int, dict[str, Any]]]] = collections.defaultdict(list)
    for gi, ev in enumerate(events):
        lid = str(ev.get("lockId") or "")
        ver = str(ev.get("of") or ev.get("version") or "")
        if lid:
            by_lock[lid].append((gi, ev))
        if ver:
            by_ver[ver].append((gi, ev))

    failed_rows = [(gi, ev) for gi, ev in enumerate(events) if ev.get("event") == "failed"]
    cause_stats: dict[str, dict[str, Any]] = {
        CAUSE_FLAKE: {"count": 0, "secs": 0.0, "highConfidence": 0, "inferred": 0},
        CAUSE_TIMEOUT: {"count": 0, "secs": 0.0, "highConfidence": 0, "inferred": 0},
        CAUSE_SINGLE: {"count": 0, "secs": 0.0, "highConfidence": 0, "inferred": 0},
        CAUSE_PAIR: {"count": 0, "secs": 0.0, "highConfidence": 0, "inferred": 0},
    }
    by_step: dict[str, dict[str, int]] = collections.defaultdict(lambda: collections.Counter())
    matched_driver = 0
    matched_lead = 0
    classified_details: list[dict[str, Any]] = []

    for gi, ev in failed_rows:
        ts = _parse_iso_ts(ev["at"])
        secs = float(ev.get("secs") or 0.0)
        step = str(ev.get("step") or "")
        key = str(ev.get("key") or "")
        note = str(ev.get("note") or "")
        lock_id = str(ev.get("lockId") or "")
        ver = str(ev.get("of") or ev.get("version") or "")
        ids = tuple(ev.get("ids") or ())
        ids_set = set(ids)
        in_batch = int(ev.get("inBatch") or len(ids) or 1)

        win_lo = ts - secs - 90.0
        win_hi = ts + 90.0
        drv_snip = [msg for t, msg in driver_entries if win_lo <= t <= win_hi]
        if ver and driver_by_ver.get(ver):
            drv_snip = drv_snip + driver_by_ver[ver]
        if drv_snip:
            matched_driver += 1

        lead_hits = [
            (nm, body) for nm, body in lead_by_ver.get(ver, [])
            if (step and step in nm) or (not step)
        ]
        if not lead_hits and lock_id:
            lead_hits = [(nm, body) for nm, _v, body in lead_logs if lock_id in body]
        if not lead_hits and ids:
            lead_hits = [
                (nm, body) for nm, _v, body in lead_logs
                if ids[0] in body and ev["at"][:10] in body
            ]
        if lead_hits:
            matched_lead += 1
        lead_text = "\n".join(b for _nm, b in lead_hits)
        drv_text = "\n".join(drv_snip)
        combined = f"{note}\n{drv_text}\n{lead_text}".lower()

        ver_stream = by_ver.get(ver, []) if ver else []
        lock_stream = by_lock.get(lock_id, []) if lock_id else []
        combined_stream = ver_stream if ver_stream else lock_stream
        later_same = [(k_idx, s) for k_idx, s in combined_stream if k_idx > gi and s.get("event") != "battery_rerun"]
        later_lock = [(k_idx, s) for k_idx, s in lock_stream if k_idx > gi and s.get("event") != "battery_rerun"]

        next_ev = later_same[0][1] if later_same else None
        next_type = str(next_ev.get("event", "shipped")) if next_ev else ""
        next_note = str(next_ev.get("note") or "").lower() if next_ev else ""

        left_out_later = [s for _k, s in later_same if s.get("event") == "left_out"]
        blamed_single_left_out = any(
            set(str(x) for x in (lo.get("ids") or ())) & ids_set
            and any(tag in str(lo.get("note") or "").lower() for tag in ("isolated", "main passes it alone", "gates:"))
            for lo in left_out_later
        )
        has_main_red = any(s.get("event") == "main_red" for _k, s in later_same)
        has_set_aside = any(s.get("event") == "set_aside" for _k, s in later_same)
        has_cleared = any(s.get("event") == "cleared" for _k, s in later_same)
        has_held_fast = any(s.get("event") == "held" for _k, s in later_same) and secs < 5.0

        # Same lockId advancement or shipped without dropping ids
        same_lock_shipped_or_advanced = False
        cur_step_ord = _STEP_ORDER.get(step, 0)
        for _k, s in later_lock:
            s_type = str(s.get("event", "shipped"))
            if s_type == "shipped":
                s_ids = set(_shipped_ids(s))
                if not s_ids or (ids_set and ids_set.issubset(s_ids)):
                    same_lock_shipped_or_advanced = True
                    break
            elif s_type == "failed":
                s_ids = set(str(x) for x in (s.get("ids") or ()))
                if s_ids == ids_set and _STEP_ORDER.get(str(s.get("step") or ""), 0) > cur_step_ord:
                    same_lock_shipped_or_advanced = True
                    break

        cause: str
        confidence = "high"
        why = ""

        if (
            "over its time limit" in note.lower()
            or "exit -9" in note.lower()
            or (next_type == "retry" and "ran out of time" in next_note)
            or (
                any(k in combined for k in ("did not finish within", "timed out", "ran past its limit"))
                and (next_type != "left_out" or secs >= 1750)
            )
            or (step == "deploy" and secs >= 2380)
        ):
            cause = CAUSE_TIMEOUT
            why = "step or gate hit wall-clock limit"
        elif (
            next_type == "retry"
            or has_main_red
            or has_held_fast
            or step in ("deploy", "push")
            or "4294967295" in note
            or same_lock_shipped_or_advanced
        ):
            cause = CAUSE_FLAKE
            if step == "deploy" and next_type != "retry" and not has_main_red:
                confidence = "inferred"
            why = f"transient/flake or main-red ({note or step})"
        elif blamed_single_left_out or "uncommitted changes" in note.lower():
            cause = CAUSE_SINGLE
            why = "single entry blamed or left out after isolation"
        elif in_batch >= 2 and not has_main_red and ((has_set_aside and has_cleared) or left_out_later):
            cause = CAUSE_PAIR
            confidence = "inferred"
            why = "multi-change batch peeled or set aside between changes without single-entry blame"
        else:
            cause = CAUSE_SINGLE
            confidence = "high" if in_batch == 1 else "inferred"
            why = f"{step} failure ({note or key}) blocked batch until fix/resubmit"

        st = cause_stats[cause]
        st["count"] += 1
        st["secs"] += secs
        if confidence == "high":
            st["highConfidence"] += 1
        else:
            st["inferred"] += 1
        by_step[step][cause] += 1

        classified_details.append({
            "at": ev["at"],
            "of": ver or None,
            "step": step,
            "key": key,
            "secs": round(secs, 1),
            "inBatch": in_batch,
            "cause": cause,
            "confidence": confidence,
            "why": why,
        })

    total_secs = sum(s["secs"] for s in cause_stats.values())
    return {
        "totalFailedEvents": len(failed_rows),
        "totalFailedHours": round(total_secs / 3600.0, 2),
        "totalFailedSecs": round(total_secs, 1),
        "driverMatched": matched_driver,
        "leadLogMatched": matched_lead,
        "byCause": {
            k: {
                "count": v["count"],
                "hours": round(v["secs"] / 3600.0, 2),
                "secs": round(v["secs"], 1),
                "shareCountPct": round(100.0 * v["count"] / max(1, len(failed_rows)), 1),
                "shareHoursPct": round(100.0 * v["secs"] / max(1e-9, total_secs), 1),
                "highConfidence": v["highConfidence"],
                "inferred": v["inferred"],
            }
            for k, v in cause_stats.items()
        },
        "byStep": {k: dict(v) for k, v in sorted(by_step.items())},
        "events": classified_details,
    }


def _parse_sw_assets(sw_text: str) -> tuple[list[tuple[str, bool]], set[str]]:
    """Return (shell_entries=(app_rel_path, is_v_stamped), known_hashed_set) from app/sw.js."""
    def _extract_array(const_name: str) -> list[tuple[str, bool]]:
        m = re.search(rf"const\s+{const_name}\s*=\s*\[(.*?)\];", sw_text, flags=re.DOTALL)
        if not m:
            return []
        entries: list[tuple[str, bool]] = []
        for raw in re.findall(r"""['"]([^'"]+)['"]""", m.group(1)):
            if not raw.startswith("./"):
                continue
            rel = raw[2:]
            is_v = "?v=" in rel
            clean = rel.split("?", 1)[0]
            app_rel = "app/index.html" if clean in ("", "./") else f"app/{clean}"
            entries.append((app_rel, is_v))
        return entries

    shell_list = _extract_array("SHELL_ASSETS")
    known_list = _extract_array("KNOWN_HASHED_ASSETS")
    known_set = {p for p, _v in known_list}
    return shell_list, known_set


def analyze_releases_and_wire_bytes(
    batch_log: pathlib.Path,
    site_repo: pathlib.Path,
    ref: str,
    bucket_shares: dict[str, float],
    strict_rev2_fast_share: float | None = None,
) -> dict[str, Any]:
    """Compute releases/day, recent phone wire bytes on shell bump, and projected lock hours/day."""
    events: list[dict[str, Any]] = []
    if batch_log.is_file():
        for ln in batch_log.read_text(encoding="utf-8", errors="replace").splitlines():
            if ln.strip():
                try:
                    events.append(json.loads(ln))
                except json.JSONDecodeError:
                    continue

    shipped = [ev for ev in events if ev.get("event", "shipped") == "shipped"]
    by_day: dict[str, dict[str, Any]] = collections.defaultdict(lambda: {"count": 0, "secs": 0.0, "entries": 0})
    for ev in shipped:
        day = str(ev.get("at", ""))[:10]
        if not day:
            continue
        by_day[day]["count"] += 1
        by_day[day]["secs"] += _shipped_total_secs(ev)
        by_day[day]["entries"] += int(ev.get("changes") or ev.get("n") or len(_shipped_ids(ev)) or 1)

    ordered_days = sorted(by_day.keys())
    full_days = ordered_days[:-1] if len(ordered_days) > 1 else ordered_days
    counts_full = [by_day[d]["count"] for d in full_days]
    med_per_day = round(statistics.median(counts_full), 1) if counts_full else 0.0
    mean_per_day = round(statistics.mean(counts_full), 1) if counts_full else 0.0
    max_per_day = max(counts_full) if counts_full else 0

    shipped_hours = round(sum(_shipped_total_secs(e) for e in shipped) / 3600.0, 2)
    failed_hours = round(sum(float(e.get("secs") or 0.0) for e in events if e.get("event") == "failed") / 3600.0, 2)
    shipped_secs = sorted(_shipped_total_secs(e) for e in shipped if _shipped_total_secs(e) > 0)
    med_shipped_secs = round(statistics.median(shipped_secs), 1) if shipped_secs else 0.0

    # Per-bucket Phase 5 (10/15/20m under lock) and Phase 6 (<=10m target / 5.3m floor) lock-hours projection
    s_cos = bucket_shares.get(BUCKET_COSMETIC, 0.0)
    s_ind = bucket_shares.get(BUCKET_ONE_INDUSTRY, 0.0)
    s_vis = bucket_shares.get(BUCKET_CROSS_VISUAL, 0.0)
    s_core = bucket_shares.get(BUCKET_SHARED_CORE, 1.0 - (s_cos + s_ind + s_vis))
    fast_share = s_cos + s_ind + s_vis
    rev2_fast = strict_rev2_fast_share if strict_rev2_fast_share is not None else fast_share

    hist_core_min = med_shipped_secs / 60.0 if med_shipped_secs > 0 else 44.8
    recent_core_min = 6515.0 / 60.0  # Baseline B3 full-batch median (108.6 min)

    p5_weighted_hist_min = s_cos * 10.0 + s_ind * 15.0 + s_vis * 20.0 + s_core * hist_core_min
    p5_weighted_recent_min = s_cos * 10.0 + s_ind * 15.0 + s_vis * 20.0 + s_core * recent_core_min
    p6_target_hist_min = fast_share * 10.0 + s_core * hist_core_min
    p6_floor_hist_min = fast_share * 5.3 + s_core * hist_core_min
    p6_target_recent_min = fast_share * 10.0 + s_core * recent_core_min
    p6_floor_recent_min = fast_share * 5.3 + s_core * recent_core_min
    p5_rev2_hist_min = s_cos * 10.0 + (rev2_fast - s_cos) * 15.0 + (1.0 - rev2_fast) * hist_core_min

    bump_commits = _git_lines(
        site_repo,
        ["log", ref, "--first-parent", "-n", "12", "--format=%H\t%cI\t%s", "--", "app/sw.js"],
    )
    wire_samples: list[dict[str, Any]] = []
    for line in bump_commits[:11]:
        sha, ci_s, subj = (line.split("\t", 2) + ["", "", ""])[:3]
        parents = _git_lines(site_repo, ["rev-list", "--parents", "-n", "1", sha])
        p_parts = parents[0].split() if parents else []
        if len(p_parts) < 2:
            continue
        p1 = p_parts[1]
        tree_now: dict[str, str] = {}
        for ln in _git_lines(site_repo, ["ls-tree", "-r", sha, "app"]):
            pts = ln.split()
            if len(pts) >= 4 and pts[1] == "blob":
                tree_now[pts[3]] = pts[2]
        tree_prev: dict[str, str] = {}
        for ln in _git_lines(site_repo, ["ls-tree", "-r", p1, "app"]):
            pts = ln.split()
            if len(pts) >= 4 and pts[1] == "blob":
                tree_prev[pts[3]] = pts[2]

        sw_blobs = _read_blobs(site_repo, [s for s in (tree_now.get("app/sw.js", ""), tree_prev.get("app/sw.js", "")) if s])
        sw_now_txt = sw_blobs.get(tree_now.get("app/sw.js", ""), b"").decode("utf-8", errors="replace")
        sw_prev_txt = sw_blobs.get(tree_prev.get("app/sw.js", ""), b"").decode("utf-8", errors="replace")
        shell_now, known_now = _parse_sw_assets(sw_now_txt)
        shell_prev, known_prev = _parse_sw_assets(sw_prev_txt)
        prev_cached = {p for p, _v in shell_prev} | known_prev

        if shell_now:
            fixed_paths = {"app/sw.js", "app/index.html"} | {p for p, is_v in shell_now if is_v}
            shell_hashed_changed = [
                p for p, is_v in shell_now
                if not is_v and p not in fixed_paths and (p not in prev_cached or tree_now.get(p) != tree_prev.get(p))
            ]
            shell_set = {p for p, _v in shell_now} | fixed_paths
            lazy_hashed_changed = [
                p for p in sorted(known_now - shell_set)
                if p not in prev_cached or tree_now.get(p) != tree_prev.get(p)
            ]
        else:
            # Minimal unit-test fixture without SHELL_ASSETS array in app/sw.js
            diffs = _diff_tree_entries(site_repo, p1, sha)
            fixed_paths = {p for p in ("app/index.html", "app/sw.js", "app/manifest.json", "app/js/seed_manifest.js", "app/js/local_dev_roster.js") if p in tree_now}
            app_diff_paths = [p for _st, p, _o, n in diffs if p.startswith("app/") and p not in fixed_paths and set(n) != {"0"}]
            hashed_prefixes = {re.sub(r"\.[0-9a-f]{8,16}\.", ".", p) for p in app_diff_paths if re.search(r"\.[0-9a-f]{8,16}\.", p)}
            shell_hashed_changed = [p for p in app_diff_paths if re.search(r"\.[0-9a-f]{8,16}\.", p) or p not in hashed_prefixes]
            lazy_hashed_changed = []

        fixed_shas = {p: tree_now[p] for p in fixed_paths if p in tree_now}
        changed_shell_pairs = [(p, tree_now[p]) for p in shell_hashed_changed if p in tree_now]
        changed_lazy_pairs = [(p, tree_now[p]) for p in lazy_hashed_changed if p in tree_now]
        all_shas = list(fixed_shas.values()) + [s for _p, s in changed_shell_pairs] + [s for _p, s in changed_lazy_pairs]
        blobs = _read_blobs(site_repo, all_shas)

        raw_fixed = sum(len(blobs[s]) for s in fixed_shas.values() if s in blobs)
        gz_fixed = sum(len(zlib.compress(blobs[s], level=9)) for s in fixed_shas.values() if s in blobs)
        raw_changed = sum(len(blobs[s]) for _p, s in changed_shell_pairs if s in blobs)
        gz_changed = sum(len(zlib.compress(blobs[s], level=9)) for _p, s in changed_shell_pairs if s in blobs)
        raw_lazy = sum(len(blobs[s]) for _p, s in changed_lazy_pairs if s in blobs)
        gz_lazy = sum(len(zlib.compress(blobs[s], level=9)) for _p, s in changed_lazy_pairs if s in blobs)

        changed_names = [p.split("app/", 1)[1] for p, _n in changed_shell_pairs]
        ver_m = re.search(r"(v\d+\.\d+\.\d+)", subj)
        wire_samples.append({
            "sha": sha[:10],
            "at": ci_s,
            "version": ver_m.group(1) if ver_m else sha[:10],
            "changedHashedCount": len(changed_shell_pairs),
            "lazyHashedCount": len(changed_lazy_pairs),
            "changedHashedSample": [n.rsplit("/", 1)[-1] for n in changed_names[:5]],
            "fixedRawBytes": raw_fixed,
            "fixedGzBytes": gz_fixed,
            "changedRawBytes": raw_changed,
            "changedGzBytes": gz_changed,
            "lazyRawBytes": raw_lazy,
            "lazyGzBytes": gz_lazy,
            "totalRawBytes": raw_fixed + raw_changed,
            "totalGzBytes": gz_fixed + gz_changed,
        })

    return {
        "shippedTotal": len(shipped),
        "shippedHours": shipped_hours,
        "failedHours": failed_hours,
        "medianShippedSecs": med_shipped_secs,
        "daysTotal": len(ordered_days),
        "fullDays": len(full_days),
        "medianPerDay": med_per_day,
        "meanPerDay": mean_per_day,
        "maxPerDay": max_per_day,
        "daily": [{"date": d, **by_day[d], "hours": round(by_day[d]["secs"] / 3600.0, 2)} for d in ordered_days],
        "projectedLockHoursPerDay": {
            "fastSharePct": round(fast_share * 100.0, 1),
            "strictRev2FastSharePct": round(rev2_fast * 100.0, 1),
            "histCoreMin": round(hist_core_min, 1),
            "recentCoreMin": round(recent_core_min, 1),
            "phase5Rev2HistHours": round(mean_per_day * p5_rev2_hist_min / 60.0, 2),
            "phase5Rev2BusyHistHours": round(11 * p5_rev2_hist_min / 60.0, 2),
            "phase5MeanHistHours": round(mean_per_day * p5_weighted_hist_min / 60.0, 2),
            "phase5MeanRecentHours": round(mean_per_day * p5_weighted_recent_min / 60.0, 2),
            "phase6TargetMeanHistHours": round(mean_per_day * p6_target_hist_min / 60.0, 2),
            "phase6FloorMeanHistHours": round(mean_per_day * p6_floor_hist_min / 60.0, 2),
            "phase6TargetMeanRecentHours": round(mean_per_day * p6_target_recent_min / 60.0, 2),
            "phase6FloorMeanRecentHours": round(mean_per_day * p6_floor_recent_min / 60.0, 2),
            "busyDayReleases": 11,
            "phase5BusyHistHours": round(11 * p5_weighted_hist_min / 60.0, 2),
            "phase5BusyRecentHours": round(11 * p5_weighted_recent_min / 60.0, 2),
            "phase6TargetBusyHistHours": round(11 * p6_target_hist_min / 60.0, 2),
            "phase6FloorBusyHistHours": round(11 * p6_floor_hist_min / 60.0, 2),
        },
        "wireSamples": wire_samples,
    }


def _check_clean_markdown(md_text: str) -> None:
    if "\u2014" in md_text:
        raise ValueError("Generated Markdown contains forbidden em-dash (U+2014)")
    if "\u2192" in md_text:
        raise ValueError("Generated Markdown contains forbidden arrow (U+2192)")
    if re.search(r"\bT[0-3]\b", md_text):
        raise ValueError("Generated Markdown contains forbidden shorthand T0..T3")
    for idx, ln in enumerate(md_text.splitlines(), 1):
        if len(ln.encode("utf-8")) >= 2500:
            raise ValueError(f"Generated Markdown line {idx} exceeds 2500 B cap")


def render_markdown_report(summary: dict[str, Any]) -> str:
    rep = summary["replay"]
    fail = summary["failures"]
    rel = summary["releases"]

    lines: list[str] = [
        f"# ISABI Release Scope Replay Report ({summary['generatedDate']})",
        "",
        f"Measured against `{summary['ref']}` across the newest **{rep['totalUnits']}** paired `batch:` merges "
        f"({rep['pairCounts'].get('app+site', 0)} `app+site`, {rep['pairCounts'].get('app-only', 0)} `app-only`, "
        f"{rep['pairCounts'].get('site-only', 0)} `site-only`). Hook index scanned **{summary['hookIndex']['scannedFiles']}** "
        f"JS/verify files ({summary['hookIndex']['classes']} classes, {summary['hookIndex']['ids']} ids, "
        f"{summary['hookIndex']['dataAttrs']} `data-*` attrs, {summary['hookIndex']['prefixes']} dynamic prefixes).",
        "",
        "## 1. Current `classify_release_scope` Replay",
        "",
        "| Current tier | Merges | Share |",
        "|---|---:|---:|",
        f"| `scoped` | {rep['currentTiers'].get('scoped', 0)} | {rep['currentSharePct'].get('scoped', 0.0):.1f}% |",
        f"| `full` | {rep['currentTiers'].get('full', 0)} | {rep['currentSharePct'].get('full', 0.0):.1f}% |",
        f"| `no_op` | {rep['currentTiers'].get('no_op', 0)} | {rep['currentSharePct'].get('no_op', 0.0):.1f}% |",
        "",
        "## 2. Four-Bucket Classification and Revision 2 Strict Markup Check",
        "",
        "| Phase 1 Bucket | Domain / Intent | Passes Strict Rev 2 (section 4.2) | Notes |",
        "|---|---:|---:|---|",
    ]

    strict_rev2 = rep.get("strictRev2Buckets", rep["buckets"])
    for bname in (BUCKET_COSMETIC, BUCKET_ONE_INDUSTRY, BUCKET_CROSS_VISUAL, BUCKET_SHARED_CORE):
        b = rep["buckets"].get(bname, {"count": 0, "pct": 0.0})
        sb = strict_rev2.get(bname, {"count": 0, "pct": 0.0})
        note = ""
        if bname == BUCKET_COSMETIC:
            note = "Strict Revision 2 markup/copy/CSS only, zero hooked tokens, tags, or expr edits"
        elif bname == BUCKET_ONE_INDUSTRY:
            note = (
                f"{rep['subCounts'].get('sixIndustry', 0)} across 6 verticals, "
                f"{rep['subCounts'].get('singleDomainOther', 0)} isolated Client Portal / Billing / Showcase"
            )
        elif bname == BUCKET_CROSS_VISUAL:
            note = (
                f"{rep['subCounts'].get('blockedFromCosmetic', 0)} visual/UI-chrome changes alter DOM tags, "
                "`${...}` expressions, or UI helpers outside strict markup-only"
            )
        elif bname == BUCKET_SHARED_CORE:
            note = (
                f"{rep['subCounts'].get('buildOnly', 0)} build/gate-tooling-only; "
                f"{rep['subCounts'].get('forcedToCoreByI18nEngine', 0)} single-industry edits coupled to non-rule `i18n_engine.js`"
            )
        lines.append(
            f"| **{bname}** | {b['count']} ({b['pct']:.1f}%) | {sb['count']} ({sb['pct']:.1f}%) | {note} |"
        )

    fast_count = sum(
        rep["buckets"].get(b, {}).get("count", 0)
        for b in (BUCKET_COSMETIC, BUCKET_ONE_INDUSTRY, BUCKET_CROSS_VISUAL)
    )
    fast_pct = round(100.0 * fast_count / max(1, rep["totalUnits"]), 1)
    rev2_fast_count = sum(
        strict_rev2.get(b, {}).get("count", 0)
        for b in (BUCKET_COSMETIC, BUCKET_ONE_INDUSTRY, BUCKET_CROSS_VISUAL)
    )
    rev2_fast_pct = round(100.0 * rev2_fast_count / max(1, rep["totalUnits"]), 1)
    lines.extend([
        "",
        f"Combined non-core fast-track share: **{fast_count}/{rep['totalUnits']} ({fast_pct:.1f}%)** by domain intent, "
        f"or **{rev2_fast_count}/{rep['totalUnits']} ({rev2_fast_pct:.1f}%)** under strict Revision 2 markup/hook checks "
        f"({rep['subCounts'].get('blockedFromCosmetic', 0)} visual-intent / UI-chrome edits step out of Cosmetic).",
        "",
        "## 3. Top 20 Reasons Sending Merges to `full`",
        "",
        "| Rank | Full-tier reason | Merges |",
        "|---:|---|---:|",
    ])
    for i, item in enumerate(rep["topFullReasons"][:20], 1):
        safe_reason = item["reason"].replace("|", "/")
        lines.append(f"| {i} | `{safe_reason}` | {item['count']} |")

    flake_stats = fail["byCause"].get(CAUSE_FLAKE, {})
    time_stats = fail["byCause"].get(CAUSE_TIMEOUT, {})
    pair_stats = fail["byCause"].get(CAUSE_PAIR, {})
    ft_hours = round(float(flake_stats.get("hours", 0.0)) + float(time_stats.get("hours", 0.0)), 2)
    ft_pct = round(100.0 * ft_hours / max(1e-9, float(fail["totalFailedHours"])), 1) if fail["totalFailedHours"] else 0.0

    lines.extend([
        "",
        f"## 4. Failed Batch Events Breakdown ({fail['totalFailedEvents']} events, {fail['totalFailedHours']:.1f} h)",
        "",
        f"Correlated `{summary['batchLogPath']}` with `{summary['driverLogPath']}` ({fail['driverMatched']}/{fail['totalFailedEvents']} events matched) "
        f"and `isabi-release-lead-logs/*.log` ({fail['leadLogMatched']}/{fail['totalFailedEvents']} matched).",
        "",
        "| Failure Cause | Events | Event Share | Lock Hours | Hour Share | High Confidence | Inferred |",
        "|---|---:|---:|---:|---:|---:|---:|",
    ])
    for cname in (CAUSE_FLAKE, CAUSE_TIMEOUT, CAUSE_SINGLE, CAUSE_PAIR):
        c = fail["byCause"].get(cname, {})
        lines.append(
            f"| **{cname}** | {c.get('count', 0)} | {c.get('shareCountPct', 0.0):.1f}% | "
            f"{c.get('hours', 0.0):.2f} h | {c.get('shareHoursPct', 0.0):.1f}% | "
            f"{c.get('highConfidence', 0)} | {c.get('inferred', 0)} |"
        )
    lines.extend([
        "",
        f"Takeaway: **Flake + Time limit** account for **{ft_hours:.2f} h ({ft_pct:.1f}%)** of failed lock time "
        "(a separate gate/timeout fix the release lanes alone will not deliver), while **Changes that only fail together** "
        f"account for **{pair_stats.get('count', 0)} events ({pair_stats.get('hours', 0.0):.2f} h)**.",
        "",
        "## 5. Shipped Releases per Day and Lock Utilization",
        "",
        f"Shipped batches on record: **{rel['shippedTotal']}** ({rel['shippedHours']:.1f} h shipped lock time + "
        f"{rel['failedHours']:.1f} h failed attempts; median shipped duration **{rel['medianShippedSecs']:.0f} s**). "
        f"Across **{rel['fullDays']}** complete UTC days: median **{rel['medianPerDay']}** / day, "
        f"mean **{rel['meanPerDay']}** / day, peak **{rel['maxPerDay']}** / day.",
        "",
        "| UTC Date | Shipped | Entries | Lock Hours |",
        "|---|---:|---:|---:|",
    ])
    for d in rel["daily"]:
        lines.append(f"| {d['date']} | {d['count']} | {d['entries']} | {d['hours']:.2f} h |")

    proj = rel["projectedLockHoursPerDay"]
    lines.extend([
        "",
        f"Projected daily lock hours using per-bucket targets (Plan section 4.2) at mean **{rel['meanPerDay']}** releases/day "
        f"and busy day **{proj['busyDayReleases']}** releases/day (domain fast share **{proj['fastSharePct']:.1f}%**; "
        f"strict Revision 2 fast share **{proj['strictRev2FastSharePct']:.1f}%**):",
        "",
        "| Scenario (Cosmetic 10m, One industry 15m, Cross-industry visual 20m in Phase 5; <=10m / 5.3m floor in Phase 6) | Mean day | Busy day (11 rel) |",
        "|---|---:|---:|",
        f"| Phase 5 strict Rev 2 fast share (Shared core historical {proj['histCoreMin']} min median) | {proj['phase5Rev2HistHours']:.2f} h/day | {proj['phase5Rev2BusyHistHours']:.2f} h/day |",
        f"| Phase 5 full domain fast share (Shared core historical {proj['histCoreMin']} min median) | {proj['phase5MeanHistHours']:.2f} h/day | {proj['phase5BusyHistHours']:.2f} h/day |",
        f"| Phase 5 full domain fast share (Shared core Baseline B3 {proj['recentCoreMin']} min full median) | {proj['phase5MeanRecentHours']:.2f} h/day | {proj['phase5BusyRecentHours']:.2f} h/day |",
        f"| Phase 6 target 10 min fast lanes (Shared core historical) | {proj['phase6TargetMeanHistHours']:.2f} h/day | {proj['phase6TargetBusyHistHours']:.2f} h/day |",
        f"| Phase 6 floor 5.3 min fast lanes (Shared core historical) | {proj['phase6FloorMeanHistHours']:.2f} h/day | {proj['phase6FloorBusyHistHours']:.2f} h/day |",
        "",
        "## 6. Wire Bytes Re-Fetched by a Signed-In Phone per Shell Bump (`SHELL_ASSETS`)",
        "",
        "| Commit / Version | Changed `SHELL_ASSETS` | Immediate Shell Raw | Immediate Shell Gzip | Lazy Hashed (+ if opened) | Sample Changed Shell Bundles |",
        "|---|---:|---:|---:|---:|---|",
    ])
    for w in rel["wireSamples"]:
        sample_files = ", ".join(w["changedHashedSample"]) or "fixed shell base only (`index.html`, `sw.js`, `?v=` files)"
        lazy_note = f"{w['lazyGzBytes']/1024:.0f} KB ({w['lazyHashedCount']})" if w.get("lazyHashedCount") else "0 KB"
        lines.append(
            f"| `{w['version']}` ({w['sha']}) | {w['changedHashedCount']} | "
            f"{w['totalRawBytes']:,} B | {w['totalGzBytes']:,} B ({w['totalGzBytes']/1024:.0f} KB) | {lazy_note} | {sample_files} |"
        )
    lines.append("")

    md_text = "\n".join(lines)
    _check_clean_markdown(md_text)
    return md_text


# ----------------------------------------------------------------------- Phase 1: footprint replay (before / after)

_FOOTPRINT_NAMES = {
    "cosmetic": BUCKET_COSMETIC,
    "local": BUCKET_ONE_INDUSTRY,
    "propagation": BUCKET_CROSS_VISUAL,
    "shared": BUCKET_SHARED_CORE,
}


def _footprint_worker(args: tuple[str, str, str, dict[str, Any], set[tuple[str, str, str]]]) -> dict[str, Any]:
    """One merge through classify_diff_blobs with a git footprint context at merge base and tip (no token cache
    beyond release_scope's own two, so a worker holds at most two js/app.js token lists)."""
    import time as _time
    RS._tokenize_js_ast = _ORIG_TOKENIZE_JS_AST
    app_repo_s, site_repo_s, ref, unit, known_gates = args[:5]
    both_rules = len(args) > 5 and bool(args[5])
    app_repo, site_repo = pathlib.Path(app_repo_s), pathlib.Path(site_repo_s)

    def _base(repo: pathlib.Path, part: dict[str, Any] | None) -> tuple[str, str]:
        if not part:
            return ref, ref
        mb = _git_lines(repo, ["merge-base", part["p1"], part["p2"]], check=False)
        return (mb[0].strip() if mb and mb[0].strip() else part["p1"]), part["p2"]

    b_app, h_app = _base(app_repo, unit["app"])
    b_site, h_site = _base(site_repo, unit["site"])
    app_entries = _diff_tree_entries(app_repo, b_app, h_app) if unit["app"] else []
    site_entries = _diff_tree_entries(site_repo, b_site, h_site) if unit["site"] else []
    app_blobs = _read_blobs(app_repo, [s for _st, _p, o, n in app_entries for s in (o, n)])
    site_blobs = _read_blobs(site_repo, [s for _st, _p, o, n in site_entries for s in (o, n)])

    def _changes(entries, blobs):
        return [(st, p, None if set(o) == {"0"} else blobs.get(o), None if set(n) == {"0"} else blobs.get(n))
                for st, p, o, n in entries]

    ctx = RS.git_footprint_context(site_repo, app_repo, base_site=b_site, head_site=h_site, base_app=b_app, head_app=h_app)
    t0 = _time.time()
    extra: dict[str, Any] = {}
    if both_rules:
        # Broad Cosmetic replay (cosmetic_rule.py): the same merge under the Phase 1 rule and the broad rule, sharing one
        # tokenized js/app.js (classify_diff_blobs would clear it between the two).
        import cosmetic_rule as CR
        ach, sch = _changes(app_entries, app_blobs), _changes(site_entries, site_blobs)
        try:
            with _env({RS.TIERS_ENV: None, RS.FOOTPRINT_EXHAUSTIVE_ENV: "1", CR.RULE_ENV: "strict"}):
                tier = RS._classify_tier_blobs(app_changes=ach, site_changes=sch, entry_gates=(), known_release_gates=set(known_gates))
                fp_strict = RS.compute_footprint(ach, sch, ctx=ctx, entry_gates=(), known_release_gates=set(known_gates))
            t1 = _time.time()
            with _env({RS.TIERS_ENV: None, RS.FOOTPRINT_EXHAUSTIVE_ENV: "1", CR.RULE_ENV: "broad"}):
                fp = RS.compute_footprint(ach, sch, ctx=ctx, entry_gates=(), known_release_gates=set(known_gates))
            extra = {"footprintStrict": fp_strict, "broadSecs": round(_time.time() - t1, 1)}
            res = tier
        finally:
            RS.clear_token_cache()
            import sys as _sys
            for _m in ("app_symbol_owners", "cosmetic_rule"):
                if _sys.modules.get(_m) is not None:
                    _sys.modules[_m].clear_memory()
    else:
        # Every unit, even after one is already Shared core; the footprint on whatever ISABI_TIERS says.
        with _env({RS.TIERS_ENV: None, RS.FOOTPRINT_EXHAUSTIVE_ENV: "1"}):
            res = RS.classify_diff_blobs(app_changes=_changes(app_entries, app_blobs), site_changes=_changes(site_entries, site_blobs),
                                         entry_gates=(), known_release_gates=set(known_gates), footprint_ctx=ctx)
        fp = res.get("footprint") or {}
    return {
        **extra,
        "ci": unit["ci"], "title": unit["title"], "holder": unit["holder"], "kind": unit["kind"],
        "appSha": unit["app"]["sha"][:10] if unit["app"] else None,
        "siteSha": unit["site"]["sha"][:10] if unit["site"] else None,
        "tier": res.get("tier", "full"),
        "footprint": fp,
        "secs": round(_time.time() - t0, 1),
        "changedFiles": [p for _st, p, _o, _n in app_entries][:30] + [f"isabi/{p}" for _st, p, _o, _n in site_entries if not p.startswith("app/")][:20],
    }


def run_footprint_replay(app_repo: pathlib.Path, site_repo: pathlib.Path, ref: str, limit: int, workers: int,
                         phase0_json: pathlib.Path | None, both_rules: bool = False) -> dict[str, Any]:
    sync_src = (site_repo / "build" / "sync_app.py").read_text(encoding="utf-8", errors="replace")
    known_gates = RS.parse_release_gates_from_sync_src(sync_src)
    units, pair_counts = walk_and_pair_batch_merges(app_repo, site_repo, ref, limit)
    tasks = [(str(app_repo), str(site_repo), ref, u, known_gates, both_rules) for u in units]
    results: list[dict[str, Any]] = []
    if workers > 1 and len(tasks) > 1:
        with concurrent.futures.ProcessPoolExecutor(max_workers=workers) as ex:
            results = list(ex.map(_footprint_worker, tasks))
    else:
        results = [_footprint_worker(t) for t in tasks]
    phase0: dict[tuple[Any, Any], dict[str, Any]] = {}
    phase0_releases: dict[str, Any] = {}
    if phase0_json and phase0_json.is_file():
        p0doc = json.loads(phase0_json.read_text(encoding="utf-8"))
        phase0_releases = p0doc.get("releases") or {}
        for u in p0doc.get("replay", {}).get("units", []):
            phase0[(u.get("appSha"), u.get("siteSha"))] = u
    for r in results:
        p0 = phase0.get((r["appSha"], r["siteSha"])) or {}
        r["phase0Bucket"] = p0.get("bucket", "")
        r["phase0StrictBucket"] = p0.get("strictRev2Bucket", "")
        r["after"] = _FOOTPRINT_NAMES.get(str(r["footprint"].get("kind")), BUCKET_SHARED_CORE)
        if both_rules:
            r["afterStrict"] = _FOOTPRINT_NAMES.get(str((r.get("footprintStrict") or {}).get("kind")), BUCKET_SHARED_CORE)
    secs = [r["secs"] for r in results]
    return {
        "bothRules": both_rules,
        "phase0Releases": {k: phase0_releases.get(k) for k in ("meanPerDay", "medianPerDay", "projectedLockHoursPerDay")} if phase0_releases else {},
        "generatedAt": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "generatedDate": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d"),
        "ref": ref,
        "pairCounts": pair_counts,
        "total": len(results),
        "joinedPhase0": sum(1 for r in results if r["phase0Bucket"]),
        "classifySecs": {"median": statistics.median(secs) if secs else 0.0, "max": max(secs) if secs else 0.0},
        "units": results,
    }


_HOLD_CATEGORIES = (
    ("Numbers", ("Numbers:",)),
    ("Saved data", ("Saved data:",)),
    ("Access", ("Access:",)),
    ("Save button", ("Save button:",)),
    ("Unknown (cannot read it)", ("Unknown:", "does not read", "not readable", "unreadable", "too large", "not UTF-8")),
    ("Start-up code or order", ("start-up", "when the app starts", "when the module loads", "moved")),
    ("Core plumbing declaration", ("core declaration", "declared more than once", "eval, dynamic import")),
    ("Declaration removed", ("removed",)),
)


def _hold_category(u: dict[str, Any]) -> str:
    """The plain-language reason a Shared core unit holds its merge (broad Cosmetic replay)."""
    path = str(u.get("path") or "")
    why = str(u.get("why") or "")
    if why.startswith("not read:"):
        return ""
    bare = path.split("#", 1)[0]
    if bare.startswith("isabi/functions/") or bare.startswith("functions/") or bare == "server.py" or "/migrations/" in bare or bare.startswith("isabi/migrations"):
        return "Edge function, server or schema"
    if "seed" in bare or bare in ("sw.js", "manifest.json"):
        return "Seeds, Service Worker or manifest"
    for name, keys in _HOLD_CATEGORIES:
        if any(k in why for k in keys):
            return name
    if "renamed" in why or "deleted" in why or "copied" in why:
        return "File renamed or deleted"
    if "gate" in why or "core suite" in why:
        return "Check script (gate) change"
    if bare.startswith("isabi/build/") or bare.startswith("build/") or "tooling" in why or "sync_app" in why:
        return "Release or build tooling"
    if "no footprint model" in why:
        return "File with no footprint model"
    return "Other"


def render_cosmetic_report(summary: dict[str, Any]) -> str:
    """Broad Cosmetic replay (owner 2026-12-11): the same merges under the Phase 1 rule and the broad rule."""
    buckets = (BUCKET_COSMETIC, BUCKET_ONE_INDUSTRY, BUCKET_CROSS_VISUAL, BUCKET_SHARED_CORE)
    units = summary["units"]
    total = max(1, summary["total"])
    before = collections.Counter(u.get("afterStrict", BUCKET_SHARED_CORE) for u in units)
    after = collections.Counter(u["after"] for u in units)
    click = sum(1 for u in units if u["after"] == BUCKET_COSMETIC and u["footprint"].get("clickThrough"))
    lines = [
        f"# ISABI Broad Cosmetic Replay ({summary['generatedDate']})",
        "",
        f"The **{summary['total']}** newest `batch:` merges on `{summary['ref']}` (pairing as in Phase 0), each diffed against its "
        "merge base and judged twice by `release_scope.compute_footprint`: under the Phase 1 rule (`ISABI_COSMETIC_RULE=strict`) "
        "and under the broad rule (`build/cosmetic_rule.py`, the default). One merge took "
        f"{summary['classifySecs']['median']:.1f} s (median, both rules), {summary['classifySecs']['max']:.1f} s at most.",
        "",
        "## 1. Share per tier",
        "",
        "| Tier | Phase 1 rule | Broad rule |",
        "|---|---:|---:|",
    ]
    for b in buckets:
        lines.append(f"| **{b}** | {before.get(b, 0)} ({100.0 * before.get(b, 0) / total:.1f}%) | {after.get(b, 0)} ({100.0 * after.get(b, 0) / total:.1f}%) |")
    fast_b = total - before.get(BUCKET_SHARED_CORE, 0)
    fast_a = total - after.get(BUCKET_SHARED_CORE, 0)
    lines += ["", f"Fast share (any tier below Shared core): **{100.0 * fast_b / total:.1f}%** before, **{100.0 * fast_a / total:.1f}%** "
              f"after. {click} of the broad Cosmetic merges carry display logic or the same looks in several industries, so their "
              "plan adds the click-through (`verify_mfg.mjs` desktop on the touched screens and industries).", ""]
    lines += ["## 2. Before and after (rows: Phase 1 rule; columns: broad rule)", "",
              "| Phase 1 rule | " + " | ".join(buckets) + " |", "|---|" + "---:|" * len(buckets)]
    for rb in buckets:
        row = [sum(1 for u in units if u.get("afterStrict") == rb and u["after"] == cb) for cb in buckets]
        lines.append(f"| {rb} | " + " | ".join(str(x) for x in row) + " |")
    narrower = [u for u in units if u["after"] != BUCKET_SHARED_CORE]
    lines += ["", f"## 3. Every merge the broad rule puts below Shared core ({len(narrower)}), for the hand check", "",
              "| Merge (app / site) | Title | Tier | Industries | Click-through | Parts (file or declaration: why) |", "|---|---|---|---|---|---|"]
    for u in narrower:
        fp = u["footprint"]
        parts = [x for x in fp.get("units", []) if x.get("kind") != "neutral"]
        ptxt = "; ".join(f"`{x['path']}` {x['kind']} ({str(x.get('why', ''))[:70]})" for x in parts[:6])
        if len(parts) > 6:
            ptxt += f"; and {len(parts) - 6} more"
        inds = fp.get("industries")
        lines.append(f"| `{u['appSha'] or '-'}` / `{u['siteSha'] or '-'}` | {str(u['title'])[:80].replace('|', '/')} | {u['after']} | "
                     f"{'all' if inds == 'all' else ', '.join(inds or []) or 'none'} | {'yes' if fp.get('clickThrough') else 'no'} | {ptxt.replace('|', '/')} |")
    held = [u for u in units if u["after"] == BUCKET_SHARED_CORE]
    per_merge: list[set[str]] = []
    for u in held:
        cats = {c for c in (_hold_category(x) for x in u["footprint"].get("units", []) if x.get("kind") == "shared") if c}
        per_merge.append(cats or {"Other"})
    cat_c = collections.Counter(c for s in per_merge for c in s)
    alone = collections.Counter(next(iter(s)) for s in per_merge if len(s) == 1)
    lines += ["", f"## 4. What still holds the other {len(held)} merges in Shared core", "",
              "Counted per merge (a merge counts once per reason it has). \"Alone\" = the only reason that merge is held.", "",
              "| Reason | Merges | Alone |", "|---|---:|---:|"]
    for c, n in cat_c.most_common():
        lines.append(f"| {c} | {n} | {alone.get(c, 0)} |")
    p0 = summary.get("phase0Releases") or {}
    proj = p0.get("projectedLockHoursPerDay") or {}
    mean_day = p0.get("meanPerDay")
    core_min = proj.get("histCoreMin")
    if mean_day and core_min:
        def _hours(per_day: float, shares: dict[str, float], targets: dict[str, float]) -> float:
            mins = sum(shares[k] * targets[k] for k in shares) + (1.0 - sum(shares.values())) * core_min
            return round(per_day * mins / 60.0, 2)

        def _shares(counter: collections.Counter, click_n: int) -> dict[str, float]:
            return {"cos": (counter.get(BUCKET_COSMETIC, 0) - click_n) / total, "cosClick": click_n / total,
                    "local": counter.get(BUCKET_ONE_INDUSTRY, 0) / total, "prop": counter.get(BUCKET_CROSS_VISUAL, 0) / total}

        click_b = sum(1 for u in units if u.get("afterStrict") == BUCKET_COSMETIC and (u.get("footprintStrict") or {}).get("clickThrough"))
        p5 = {"cos": 10.0, "cosClick": 20.0, "local": 15.0, "prop": 20.0}
        p6 = {"cos": 10.0, "cosClick": 10.0, "local": 10.0, "prop": 10.0}
        sb, sa = _shares(before, click_b), _shares(after, click)
        busy = proj.get("busyDayReleases") or 11
        lines += ["", "## 5. Projected lock hours per day", "",
                  f"Same method as the Phase 0 report: mean **{mean_day}** releases a day, busy day **{busy}**, a Shared core release "
                  f"at its historical **{core_min}** min median; plan 4.2 targets per tier (Cosmetic 10 min, with the click-through "
                  "20 min like Cross-industry visual, One industry 15 min in Phase 5; 10 min for every fast tier after Phase 6).", "",
                  "| Scenario | Mean day | Busy day |", "|---|---:|---:|",
                  f"| Phase 5, Phase 1 rule | {_hours(mean_day, sb, p5)} h | {_hours(busy, sb, p5)} h |",
                  f"| Phase 5, broad rule | {_hours(mean_day, sa, p5)} h | {_hours(busy, sa, p5)} h |",
                  f"| Phase 6, Phase 1 rule | {_hours(mean_day, sb, p6)} h | {_hours(busy, sb, p6)} h |",
                  f"| Phase 6, broad rule | {_hours(mean_day, sa, p6)} h | {_hours(busy, sa, p6)} h |",
                  f"| Today (every release Shared core) | {round(mean_day * core_min / 60.0, 2)} h | {round(busy * core_min / 60.0, 2)} h |"]
    md = "\n".join(lines)
    _check_clean_markdown(md)
    return md


def render_footprint_report(summary: dict[str, Any]) -> str:
    buckets = (BUCKET_COSMETIC, BUCKET_ONE_INDUSTRY, BUCKET_CROSS_VISUAL, BUCKET_SHARED_CORE)
    units = summary["units"]
    total = max(1, summary["total"])
    after = collections.Counter(u["after"] for u in units)
    lines = [
        f"# ISABI Release Footprint Replay, Phase 1 ({summary['generatedDate']})",
        "",
        f"The same **{summary['total']}** `batch:` merges as the Phase 0 replay (pairing on `{summary['ref']}`), each diffed "
        "against its merge base and classified by `release_scope.classify_diff_blobs` with the Phase 1 footprint "
        f"({summary['joinedPhase0']} joined to their Phase 0 row). One classification took {summary['classifySecs']['median']:.1f} s "
        f"(median), {summary['classifySecs']['max']:.1f} s at most.",
        "",
        "## 1. After: footprint kind",
        "",
        "| Footprint | Merges | Share |",
        "|---|---:|---:|",
    ]
    for b in buckets:
        lines.append(f"| **{b}** | {after.get(b, 0)} | {100.0 * after.get(b, 0) / total:.1f}% |")
    lines += [
        "",
        "## 2. Before and after (rows: Phase 0 strict Revision 2 bucket; columns: Phase 1 footprint)",
        "",
        "| Phase 0 strict bucket | " + " | ".join(buckets) + " |",
        "|---|" + "---:|" * len(buckets),
    ]
    grid = collections.Counter((u["phase0StrictBucket"] or "(not joined)", u["after"]) for u in units)
    for rb in list(buckets) + ["(not joined)"]:
        if any(grid.get((rb, cb), 0) for cb in buckets):
            lines.append(f"| {rb} | " + " | ".join(str(grid.get((rb, cb), 0)) for cb in buckets) + " |")
    lines += [
        "",
        "Rows by Phase 0 domain intent (looser than strict Revision 2):",
        "",
        "| Phase 0 intent bucket | " + " | ".join(buckets) + " |",
        "|---|" + "---:|" * len(buckets),
    ]
    grid2 = collections.Counter((u["phase0Bucket"] or "(not joined)", u["after"]) for u in units)
    for rb in list(buckets) + ["(not joined)"]:
        if any(grid2.get((rb, cb), 0) for cb in buckets):
            lines.append(f"| {rb} | " + " | ".join(str(grid2.get((rb, cb), 0)) for cb in buckets) + " |")
    narrower = [u for u in units if u["after"] != BUCKET_SHARED_CORE]
    lines += [
        "",
        f"## 3. Every merge the footprint puts below Shared core ({len(narrower)}), for the hand check",
        "",
        "| Merge (app / site) | Title | Footprint | Industries | Units (file or declaration: kind, why) |",
        "|---|---|---|---|---|",
    ]
    for u in narrower:
        fp = u["footprint"]
        inds = fp.get("industries")
        inds_s = "all" if inds == "all" else (", ".join(inds) or "none")
        ul = "; ".join(f"`{x['path']}` {x['kind']} ({str(x.get('why', ''))[:70]})" for x in (fp.get("units") or [])[:6])
        title = u["title"].replace("|", "/").replace("batch: ", "")[:90]
        lines.append(f"| `{u['appSha'] or '-'}` / `{u['siteSha'] or '-'}` | {title} | {u['after']} | {inds_s} | {ul.replace('|', '/')} |")
    why_c = collections.Counter(str((u["footprint"].get("why") or "")).split(": ", 1)[-1][:90] for u in units if u["after"] == BUCKET_SHARED_CORE)
    lines += [
        "",
        "## 4. Top reasons a merge stays Shared core",
        "",
        "| Reason (first shared unit) | Merges |",
        "|---|---:|",
    ]
    for w, c in why_c.most_common(15):
        lines.append(f"| {w.replace('|', '/')} | {c} |")
    lines.append("")
    md = "\n".join(lines)
    _check_clean_markdown(md)
    return md


def run_replay(
    app_repo: pathlib.Path,
    site_repo: pathlib.Path,
    ref: str,
    limit: int,
    batch_log: pathlib.Path,
    driver_log: pathlib.Path,
    workers: int,
) -> dict[str, Any]:
    sync_src = (site_repo / "build" / "sync_app.py").read_text(encoding="utf-8", errors="replace")
    known_gates = RS.parse_release_gates_from_sync_src(sync_src)
    units, pair_counts = walk_and_pair_batch_merges(app_repo, site_repo, ref, limit)
    hook_idx = build_hook_token_index(app_repo, site_repo, ref)

    tasks = [(str(app_repo), str(site_repo), u, known_gates, hook_idx) for u in units]
    results: list[dict[str, Any]] = []
    if workers > 1 and len(tasks) > 1:
        with concurrent.futures.ProcessPoolExecutor(max_workers=workers) as ex:
            for res in ex.map(_replay_worker, tasks):
                results.append(res)
    else:
        for t in tasks:
            results.append(_replay_worker(t))

    total = len(results)
    tier_counts = collections.Counter(r["tier"] for r in results)
    bucket_counts = collections.Counter(r["bucket"] for r in results)
    rev2_counts = collections.Counter(r["strictRev2Bucket"] for r in results)
    reason_counts = collections.Counter(r["reasonGroup"] for r in results if r["tier"] == "full")

    bucket_shares = {
        b: bucket_counts[b] / max(1, total)
        for b in (BUCKET_COSMETIC, BUCKET_ONE_INDUSTRY, BUCKET_CROSS_VISUAL, BUCKET_SHARED_CORE)
    }
    rev2_fast_share = sum(rev2_counts[b] for b in (BUCKET_COSMETIC, BUCKET_ONE_INDUSTRY, BUCKET_CROSS_VISUAL)) / max(1, total)

    failures = analyze_failed_events(batch_log, driver_log, site_repo)
    releases = analyze_releases_and_wire_bytes(batch_log, site_repo, ref, bucket_shares, strict_rev2_fast_share=rev2_fast_share)

    return {
        "generatedAt": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "generatedDate": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d"),
        "ref": ref,
        "batchLogPath": str(batch_log),
        "driverLogPath": str(driver_log),
        "hookIndex": {
            "scannedFiles": hook_idx["scannedFiles"],
            "classes": len(hook_idx["classes"]),
            "ids": len(hook_idx["ids"]),
            "dataAttrs": len(hook_idx["dataAttrs"]),
            "prefixes": len(hook_idx["prefixes"]),
        },
        "replay": {
            "totalUnits": total,
            "pairCounts": pair_counts,
            "currentTiers": dict(tier_counts),
            "currentSharePct": {k: round(100.0 * v / max(1, total), 1) for k, v in tier_counts.items()},
            "buckets": {
                b: {"count": bucket_counts[b], "pct": round(100.0 * bucket_counts[b] / max(1, total), 1)}
                for b in (BUCKET_COSMETIC, BUCKET_ONE_INDUSTRY, BUCKET_CROSS_VISUAL, BUCKET_SHARED_CORE)
            },
            "strictRev2Buckets": {
                b: {"count": rev2_counts[b], "pct": round(100.0 * rev2_counts[b] / max(1, total), 1)}
                for b in (BUCKET_COSMETIC, BUCKET_ONE_INDUSTRY, BUCKET_CROSS_VISUAL, BUCKET_SHARED_CORE)
            },
            "subCounts": {
                "sixIndustry": sum(1 for r in results if r["isSixIndustry"]),
                "singleDomainOther": sum(1 for r in results if r["isSingleDomainOther"]),
                "blockedFromCosmetic": sum(1 for r in results if r["blockedFromCosmetic"]),
                "forcedToCoreByI18nEngine": sum(1 for r in results if r["forcedToCoreByI18nEngine"]),
                "buildOnly": sum(1 for r in results if r["allBuildOnly"]),
                "showcaseOnly": sum(1 for r in results if r["allShowcaseOnly"]),
            },
            "topFullReasons": [{"reason": k, "count": v} for k, v in reason_counts.most_common(20)],
            "units": results,
        },
        "failures": failures,
        "releases": releases,
    }


def main(argv: Sequence[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        description="Phase 0 replay and telemetry report generator (no behavior change).",
        allow_abbrev=False,
    )
    ap.add_argument("--app-repo", default=str(APP_REPO_DEFAULT), help="Path to isabi-app repository")
    ap.add_argument("--site-repo", default=str(SITE_REPO_DEFAULT), help="Path to isabi repository")
    ap.add_argument("--ref", default="origin/main", help="Git ref to replay")
    ap.add_argument("--limit", type=int, default=120, help="Newest batch merges to replay")
    ap.add_argument("--batch-log", default=str(pathlib.Path.home() / ".theo" / "isabi-release-batches.log"))
    ap.add_argument("--driver-log", default=str(pathlib.Path.home() / ".theo" / "isabi-release-driver.log"))
    ap.add_argument("--workers", type=int, default=min(6, os.cpu_count() or 2), help="Worker processes")
    ap.add_argument("--report-out", default="", help="Write Markdown report to this path (unless --dry)")
    ap.add_argument("--json-out", default="", help="Write full JSON output to this path (unless --dry)")
    ap.add_argument("--dry", action="store_true", help="Run replay and print JSON summary to stdout without writing files")
    ap.add_argument("--footprint", action="store_true", help="Phase 1: replay the merges through the footprint classifier instead")
    ap.add_argument("--phase0-json", default="", help="With --footprint: the Phase 0 JSON whose buckets each merge is joined to")
    ap.add_argument("--cosmetic", action="store_true",
                    help="With --footprint: judge each merge under the Phase 1 rule and the broad Cosmetic rule (cosmetic_rule.py)")
    args = ap.parse_args(argv)

    if args.footprint:
        fsum = run_footprint_replay(pathlib.Path(args.app_repo), pathlib.Path(args.site_repo), args.ref, max(1, args.limit),
                                    max(1, args.workers), pathlib.Path(args.phase0_json) if args.phase0_json else None,
                                    both_rules=bool(args.cosmetic))
        fmd = render_cosmetic_report(fsum) if args.cosmetic else render_footprint_report(fsum)
        if not args.dry:
            if args.json_out:
                jp = pathlib.Path(args.json_out)
                jp.parent.mkdir(parents=True, exist_ok=True)
                jp.write_text(json.dumps(fsum, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
            if args.report_out:
                rp = pathlib.Path(args.report_out)
                rp.parent.mkdir(parents=True, exist_ok=True)
                rp.write_text(fmd + "\n", encoding="utf-8", newline="\n")
        print(json.dumps({"total": fsum["total"], "after": dict(collections.Counter(u["after"] for u in fsum["units"])),
                          "classifySecs": fsum["classifySecs"], "dry": bool(args.dry)}, ensure_ascii=False))
        return 0

    summary = run_replay(
        app_repo=pathlib.Path(args.app_repo),
        site_repo=pathlib.Path(args.site_repo),
        ref=args.ref,
        limit=max(1, args.limit),
        batch_log=pathlib.Path(args.batch_log),
        driver_log=pathlib.Path(args.driver_log),
        workers=max(1, args.workers),
    )
    md_text = render_markdown_report(summary)

    if not args.dry:
        if args.json_out:
            jp = pathlib.Path(args.json_out)
            jp.parent.mkdir(parents=True, exist_ok=True)
            jp.write_text(json.dumps(summary, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
        if args.report_out:
            rp = pathlib.Path(args.report_out)
            rp.parent.mkdir(parents=True, exist_ok=True)
            rp.write_text(md_text + "\n", encoding="utf-8", newline="\n")

    compact = {
        "totalUnits": summary["replay"]["totalUnits"],
        "currentTiers": summary["replay"]["currentTiers"],
        "buckets": summary["replay"]["buckets"],
        "subCounts": summary["replay"]["subCounts"],
        "failedEvents": summary["failures"]["totalFailedEvents"],
        "failedHours": summary["failures"]["totalFailedHours"],
        "dry": bool(args.dry),
    }
    print(json.dumps(compact, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
