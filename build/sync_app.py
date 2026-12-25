"""sync_app.py — Syncs the ISABI Command Center PWA bundle (from bhfirms/isabi-app) into bhfirms/isabi/app/.
Ensures https://isabisystems.com/app/ serves the exact verified Command Center assets.

Usage:
  python build/sync_app.py [--dry] [--skip-release-gates] [--skip-i18n-audit] [--skip-speed-gate "<reason>"]
                           [--gates-passed "<reason>"]
"""
import argparse
import concurrent.futures
import contextlib
import datetime
import hashlib
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _browser_lanes as BL  # noqa: E402
import _edge_pool as EP  # noqa: E402  (build/_edge_pool.py: warm Edges for the light_browser tier, ISABI_EDGE_POOL=off)
import _gate_clock as GC  # noqa: E402  (build/_gate_clock.py: a gate's limit leaves out its time queued for the browser)
import flake_quarantine as FQ  # noqa: E402  (build/flake_quarantine.py: 7d telemetry auto-quarantine for unsteady gates)
import gates_set_aside  # noqa: E402  (build/gates_set_aside.py: the few gates that may wait while main is red)
import shell_versions as SV  # noqa: E402  (build/shell_versions.py: MIN_SYNC_SHELL_VER lag counted in shipped releases)
from release_scope import classify_release_scope  # noqa: E402, F401

_ORIG_SUBPROCESS_RUN = subprocess.run

ISABI_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_PARENT_DIR = os.path.dirname(ISABI_ROOT)
APP_SRC_ROOT = os.environ.get("ISABI_APP_SRC") or (
    os.path.join(_PARENT_DIR, "isabi-app")
    if os.path.isdir(os.path.join(_PARENT_DIR, "isabi-app"))
    else os.path.join(_PARENT_DIR, "mfg-web")
)
APP_OUT = os.path.join(ISABI_ROOT, "app")

TOP_FILES = [
    "index.html",
    "sw.js",
    "manifest.json",
    "favicon.ico",
    "favicon-dark.ico",
    "icon.svg",
    "icon-dark.svg",
    "icon-180.png",
    "icon-192.png",
    "icon-512.png",
    "icon-512-maskable.png",
]

EXCLUDED_JS_FILES = {
    "seed_core.json",
    "seed_records.json",
    "seed_industries.json",
}

RAW_JS_FILES = {
    "local_dev_roster.js",
    "seed_manifest.js",
}

SYNC_JS_STAMP_PREFIX = b"/* isabi-sync sha256:"
SYNC_CSS_STAMP_PREFIX = b"/* isabi-sync sha256:"
SYNC_HTML_STAMP_PREFIX = "<!-- isabi-sync-src sha256:"
SYNC_SW_SRC_STAMP_PREFIX = "/* isabi-sync-src sha256:"
HASHED_ASSET_RE = re.compile(r"^([A-Za-z0-9_-]+)\.([0-9a-f]{10})\.(js|css)$")
_I18N_DICT_START = "  const DICT = {\n    en: {},\n    ar: "
_I18N_DICT_END = "\n  };\n\n"
_ANCHOR_COMMENT_RE = re.compile(
    r"^[ \t]*//[ \t]*<(/?(?:row-sync-client|row-sync-glue|unchanged-key-glue))>[^\n]*$",
    re.M,
)
_RESTORE_ANCHOR_RE = re.compile(r"//!__ISABI_ANCHOR__:(/?[a-z0-9-]+)")


def has_splittable_i18n_dict(src_bytes: bytes) -> bool:
    head = _I18N_DICT_START.encode("utf-8")
    tail = _I18N_DICT_END.encode("utf-8")
    idx = src_bytes.find(head)
    return idx >= 0 and src_bytes.find(tail, idx + len(head)) > idx


def expected_synced_js_header(rel_posix: str, src_bytes: bytes, *, split_i18n: bool = False) -> bytes:
    if rel_posix == "js/i18n.js" and split_i18n:
        domain = b"i18n-core-v1:"
    elif rel_posix == "js/i18n_ar.js":
        domain = b"i18n-ar-v1:"
    elif rel_posix == "js/i18n_fr.js":
        domain = b"i18n-fr-v1:"
    else:
        domain = b"js-v1:"
    digest = hashlib.sha256(domain + src_bytes).hexdigest()
    return f"/* isabi-sync sha256:{digest} */\n".encode("ascii")


def expected_synced_css_header(rel_posix: str, src_bytes: bytes) -> bytes:
    digest = hashlib.sha256(b"css-v1:" + src_bytes).hexdigest()
    return f"/* isabi-sync sha256:{digest} */\n".encode("ascii")


def hashed_asset_rel_for_canonical(rel_posix: str, content_bytes: bytes) -> str:
    """Return e.g. `js/app.<sha10>.js` or `css/app.<sha10>.css` for canonical stamped asset bytes."""
    norm_rel = rel_posix.replace("\\", "/").lstrip("/")
    parent, fname = os.path.split(norm_rel)
    stem, ext = os.path.splitext(fname)
    sha10 = hashlib.sha256(content_bytes).hexdigest()[:10]
    hashed_name = f"{stem}.{sha10}{ext}"
    return f"{parent}/{hashed_name}" if parent else hashed_name


def find_esbuild_binary() -> str | None:
    override = (os.environ.get("ISABI_ESBUILD_BIN") or "").strip()
    if override.lower() == "none":
        return None
    if override and os.path.isfile(override):
        return override
    found = shutil.which("esbuild")
    if found:
        return found
    home = os.path.expanduser("~")
    exe_rels = (
        ("win32-x64", "esbuild.exe"),
        ("win32-arm64", "esbuild.exe"),
        ("linux-x64", os.path.join("bin", "esbuild")),
        ("linux-arm64", os.path.join("bin", "esbuild")),
        ("darwin-arm64", os.path.join("bin", "esbuild")),
        ("darwin-x64", os.path.join("bin", "esbuild")),
    )
    roots = [
        os.path.join(home, ".local", "node", "node_modules", "wrangler", "node_modules", "@esbuild"),
        os.path.join(ISABI_ROOT, "node_modules", "@esbuild"),
        "/usr/local/lib/node_modules/wrangler/node_modules/@esbuild",
        "/usr/lib/node_modules/wrangler/node_modules/@esbuild",
    ]
    for base in roots:
        for plat_dir, bin_rel in exe_rels:
            cand = os.path.join(base, plat_dir, bin_rel)
            if os.path.isfile(cand):
                # Do not run a Windows .exe on Linux/WSL or an ELF binary on Windows.
                if (os.name == "nt") != cand.lower().endswith(".exe"):
                    continue
                return cand
    return None


def _python_fallback_trim_css(src_txt: str) -> str:
    out_lines: list[str] = []
    for raw_ln in src_txt.replace("\r\n", "\n").split("\n"):
        stripped = raw_ln.strip()
        if not stripped:
            continue
        out_lines.append(stripped)
    return "\n".join(out_lines) + "\n"


def minify_css_bytes(src_bytes: bytes, *, esbuild_bin: str | None = None) -> bytes:
    clean_in = src_bytes.replace(b"\r\n", b"\n")
    txt = clean_in.decode("utf-8")
    if esbuild_bin and len(clean_in) >= 512:
        chk = _ORIG_SUBPROCESS_RUN(
            [
                esbuild_bin,
                "--loader=css",
                "--minify-whitespace",
                "--charset=utf8",
                "--legal-comments=inline",
                "--log-level=silent",
            ],
            input=clean_in,
            capture_output=True,
            timeout=120,
        )
        if chk.returncode != 0 or not chk.stdout:
            err_msg = chk.stderr.decode("utf-8", errors="replace").strip()[:400]
            raise SystemExit(f"ERROR: esbuild CSS minification failed (exit {chk.returncode}): {err_msg}")
        min_txt = chk.stdout.decode("utf-8").replace("\r\n", "\n")
        if not min_txt.endswith("\n"):
            min_txt += "\n"
        return min_txt.encode("utf-8")
    return _python_fallback_trim_css(txt).encode("utf-8")


def rewrite_synced_index_html(raw_idx_bytes: bytes, asset_map: dict[str, str]) -> bytes:
    """Stamp source digest + inject __MFG_ASSET_MAP and rewrite shell JS/CSS ?v= links to hashed files."""
    clean_raw = raw_idx_bytes.replace(b"\r\n", b"\n")
    src_sha = hashlib.sha256(clean_raw).hexdigest()
    txt = clean_raw.decode("utf-8")
    ref_re = re.compile(r"(\./)?((?:js|css)/[A-Za-z0-9_-]+\.(?:js|css))\?v=[0-9.]+")

    def _sub_ref(m: re.Match[str]) -> str:
        rel_key = m.group(2)
        mapped = asset_map.get(rel_key)
        if not mapped:
            return m.group(0)
        hashed_rel = mapped[2:] if mapped.startswith("./") else mapped
        return (m.group(1) or "") + hashed_rel

    txt = ref_re.sub(_sub_ref, txt)
    stamp_and_map = (
        f"{SYNC_HTML_STAMP_PREFIX}{src_sha} -->\n"
        f"  <script id=\"mfgAssetMap\">window.__MFG_ASSET_MAP={json.dumps(asset_map, sort_keys=True, separators=(',', ':'))};</script>\n"
    )
    anchor = '<script id="pre">' if '<script id="pre">' in txt else '<script id="kioskLiteLoader">'
    if anchor in txt:
        txt = txt.replace(anchor, stamp_and_map + "  " + anchor, 1)
    else:
        txt = stamp_and_map + txt
    return txt.encode("utf-8")


def rewrite_synced_sw_js(raw_sw_bytes: bytes, asset_map: dict[str, str]) -> bytes:
    """Keep SHELL_CACHE on line 1, inject source digest + KNOWN_HASHED_ASSETS on line 2, and hash precache entries."""
    clean_raw = raw_sw_bytes.replace(b"\r\n", b"\n")
    src_sha = hashlib.sha256(clean_raw).hexdigest()
    txt = clean_raw.decode("utf-8")
    ref_re = re.compile(r"(\./)((?:js|css)/[A-Za-z0-9_-]+\.(?:js|css))\?v=(?:[0-9.]+|\$\{SHELL_VER\})")

    def _sub_ref(m: re.Match[str]) -> str:
        rel_key = m.group(2)
        mapped = asset_map.get(rel_key)
        if not mapped:
            return m.group(0)
        hashed_rel = mapped[2:] if mapped.startswith("./") else mapped
        return m.group(1) + hashed_rel

    txt = ref_re.sub(_sub_ref, txt)
    known = sorted(asset_map.values())
    inject = (
        f"{SYNC_SW_SRC_STAMP_PREFIX}{src_sha} */\n"
        f"const KNOWN_HASHED_ASSETS = {json.dumps(known, separators=(',', ':'))};\n"
    )
    nl_idx = txt.find("\n")
    if nl_idx >= 0:
        txt = txt[: nl_idx + 1] + inject + txt[nl_idx + 1 :]
    else:
        txt = txt + "\n" + inject
    return txt.encode("utf-8")


def _python_fallback_trim_js(src_txt: str) -> str:
    out_lines: list[str] = []
    for raw_ln in src_txt.replace("\r\n", "\n").split("\n"):
        stripped = raw_ln.strip()
        if not stripped:
            continue
        if stripped.startswith("//") and not _ANCHOR_COMMENT_RE.match(raw_ln):
            continue
        out_lines.append(raw_ln.rstrip())
    return "\n".join(out_lines) + "\n"


def minify_js_bytes(src_bytes: bytes, *, esbuild_bin: str | None = None) -> bytes:
    clean_in = src_bytes.replace(b"\r\n", b"\n")
    txt = clean_in.decode("utf-8")
    # Synthetic unit-test fixtures (< 512 B) or environments without esbuild use the zero-subprocess trimmer.
    if esbuild_bin and len(clean_in) >= 512:
        safe_txt = txt.replace("//!__ISABI_ANCHOR__:", "// __ISABI_ANCHOR_ESC__:")
        tagged_txt = _ANCHOR_COMMENT_RE.sub(r"//!__ISABI_ANCHOR__:\1", safe_txt)
        chk = _ORIG_SUBPROCESS_RUN(
            [
                esbuild_bin,
                "--loader=js",
                "--minify-whitespace",
                "--charset=utf8",
                "--legal-comments=inline",
                "--log-level=silent",
            ],
            input=tagged_txt.encode("utf-8"),
            capture_output=True,
            timeout=120,
        )
        if chk.returncode != 0 or not chk.stdout:
            err_msg = chk.stderr.decode("utf-8", errors="replace").strip()[:400]
            raise SystemExit(f"ERROR: esbuild minification failed (exit {chk.returncode}): {err_msg}")
        min_txt = chk.stdout.decode("utf-8").replace("\r\n", "\n")
        min_txt = _RESTORE_ANCHOR_RE.sub(r"\n// <\1>\n", min_txt)
        if not min_txt.endswith("\n"):
            min_txt += "\n"
        return min_txt.encode("utf-8")
    return _python_fallback_trim_js(txt).encode("utf-8")


def extract_i18n_split_sources(src_bytes: bytes) -> tuple[bytes, bytes, bytes]:
    """Split compiled authoring js/i18n.js into (core_js_src, ar_bundle_js, fr_bundle_js)."""
    txt = src_bytes.replace(b"\r\n", b"\n").decode("utf-8")
    i0 = txt.find(_I18N_DICT_START)
    i1 = txt.find(_I18N_DICT_END, i0 + len(_I18N_DICT_START)) if i0 >= 0 else -1
    if i0 < 0 or i1 < 0:
        raise SystemExit("ERROR: Could not locate compiled DICT block in js/i18n.js")
    ar_json_start = i0 + len(_I18N_DICT_START)
    fr_sep = "\n    },\n    fr: "
    i_fr = txt.find(fr_sep, ar_json_start)
    if i_fr < 0 or i_fr >= i1:
        raise SystemExit("ERROR: Could not locate fr dictionary separator in js/i18n.js")
    ar_raw = txt[ar_json_start : i_fr + len("\n    }")]
    fr_raw = txt[i_fr + len(fr_sep) : i1]
    dict_ar = json.loads(ar_raw)
    dict_fr = json.loads(fr_raw)
    if not isinstance(dict_ar, dict) or not isinstance(dict_fr, dict) or not dict_ar or not dict_fr:
        raise SystemExit("ERROR: Parsed empty or invalid ar/fr dictionary in js/i18n.js")
    core_txt = txt[:i0] + "  const DICT = { en: {}, ar: {}, fr: {} };\n\n" + txt[i1 + len(_I18N_DICT_END) :]

    def _bundle(code: str, d: dict) -> bytes:
        compact = json.dumps(d, ensure_ascii=False, separators=(",", ":"))
        body = (
            f"(function(){{var d={compact};"
            f"window.__ISABI_I18N_BUNDLES=window.__ISABI_I18N_BUNDLES||{{}};"
            f"window.__ISABI_I18N_BUNDLES.{code}=d;"
            f"if(window.MFG_I18N&&typeof window.MFG_I18N.registerLocale===\"function\")"
            f"{{window.MFG_I18N.registerLocale({json.dumps(code)},null,d,{{isCoreBundle:true}});}}}})();\n"
        )
        return body.encode("utf-8")

    return core_txt.encode("utf-8"), _bundle("ar", dict_ar), _bundle("fr", dict_fr)

SUB_DIRS = [
    "css",
    "js",
    "vendor",
]

# Offline regression gates run before every sync (about 4 s together; none touches the network or live D1).
# (repo, path inside it, interpreter). A gate missing from the tree is reported as SKIP, so this file can merge
# before the branch that adds the gate; a gate that exists and fails stops the sync.
RELEASE_GATES = [
    ("isabi-app", "build/verify_workbook_cache.py", "python"),       # top-up workbook cache + lazy openpyxl
    ("isabi-app", "build/verify_form_craft_fast_skip.py", "python"), # form-craft UI fast-skip unit test (no browser)
    ("isabi-app", "build/verify_sharepoint_hash_skip.py", "python"), # Graph quickXorHash re-read skip
    ("isabi-app", "build/verify_topup_shifted_diff.py", "python"),   # sequence-aligned diff & indexed _pair_shifted_block parity
    ("isabi-app", "build/verify_legacy_id_sunset.py", "python"),     # legacy_id_map sunset gate
    ("isabi", "build/verify_legacy_id_hits.mjs", "node"),            # Edge legacy_id_hits counter + minShellVer floor/cap
    ("isabi", "build/verify_deployed_shell.py", "python"),           # deployed_shell.js = app/sw.js (minShellVer ceiling)
    ("isabi", "build/verify_min_shell_parity.py", "python"),         # d1_store.js == server.py MIN_SYNC_SHELL_VER & rolling-window lag cap
    ("isabi", "build/verify_deploy_cli.py", "python"),              # build/*.py CLI argparse + --dry + stale-checkout gate
    ("isabi", "build/verify_deploy_retry.py", "python"),            # deploy rides out Cloudflare blips; a failed list never creates
    ("isabi", "build/verify_store_kv_guard.py", "python"),          # D1 seed never leaves the live store unparseable (staged swap)
    ("isabi", "build/verify_seed_stale_store.py", "python"),        # D1 seed never deletes / overwrites live rows from a stale store copy
    ("isabi", "build/verify_export_runtime_tables.py", "python"),   # D1 seed never touches Edge runtime tables
    ("isabi-app", "build/verify_min_shell_ver_local.py", "python"),  # server.py minShellVer floor/cap
    ("isabi-app", "build/verify_server_queue_size_local.py", "python"),  # server.py 128-slot backlog, HTTP/1.1 keep-alive, 100-continue & static ETag 304
    ("isabi-app", "build/verify_shell_gate_and_reload.mjs", "node"), # 426 outdated-shell replay, SW pill & 10m idle reload CDP gate
    ("isabi-app", "build/verify_orphan_expense_lines.py", "python"), # top-up reconcile: orphan expense lines
    ("isabi-app", "build/verify_sum_twins.py", "python"),            # top-up reconcile: one app row = several workbook rows
    ("isabi-app", "build/verify_custom_store_headroom.py", "python"), # store headroom 70% gate, 60d stub retirement, sync truncation/resurrection guards
    ("isabi-app", "build/verify_meter_check.py", "python"),          # top-up reconcile: workbook quantity back on re-sized tickets, truck logs fresh from the workbooks
    ("isabi-app", "build/verify_truck_log_reopen.py", "python"),     # top-up: a truck log the workbook leaves open and its loads bear out is not kept ended
    ("isabi-app", "build/verify_staff_company_routes.py", "python"), # top-up: Holding and Lions Transport rows move off their workbook company, stamped for the app; the Group keeps Lions costs
    ("isabi-app", "build/verify_lions_wtc_base.mjs", "node"),        # the app cuts a Lions row from WTC once (never one the top-up stamped); bridge signs, LBP credit bridges
    ("isabi-app", "build/verify_kept_app_entries.py", "python"),      # top-up reconcile: kept pairs, Lions seed rows the app or the top-up moved keep their edits and voids
    ("isabi-app", "build/verify_cashflow_behind.py", "python"),       # cash-flow drill-down: moved Lions bills on their plant's till, bridges never cash
    ("isabi-app", "build/verify_changed_old_entries.py", "python"),   # the owner's workbook-edits notice: derived rows (#HLD-, #LT-SAL-/EXP-/AP-) and moved rows never listed
    ("isabi-app", "build/verify_close_twins.py", "python"),          # top-up reconcile: one-difference twins (cross-entity Extended side under WTC, stakeholder slips)
    ("isabi-app", "build/verify_cash_table_heal.py", "python"),      # top-up: every External / Conversion row has one app record
    ("isabi-app", "build/verify_excel_error_cells.py", "python"),    # top-up: an Excel error in a number or date cell is held (new row) or stops the run, named
    ("isabi", "build/verify_gemini_tier_routing.mjs", "node"),       # semantic tier routing + Gemini 4 hygiene
    ("isabi", "build/verify_ask_access.mjs", "node"),
    ("isabi", "build/verify_investigation.mjs", "node"),
    ("isabi-app", "build/verify_ask_investigation.mjs", "node"),
    ("isabi-app", "build/verify_ask_report_bridge.mjs", "node"),
    ("isabi", "build/verify_ask_budget.mjs", "node"),
    ("isabi", "build/verify_ask_provider.mjs", "node"),
    ("isabi", "build/verify_ask_connection.mjs", "node"),
    ("isabi", "build/verify_seat_ai_mask_edge.mjs", "node"),         # zero canViewHub('books'), 12-seat JS/Python parity, Edge & server.py AI mask
    ("isabi", "build/verify_release_log_sync.mjs", "node"),          # parity gate's release-log status sync keeps hand-written lines
    ("isabi-app", "build/verify_face_or_pin_local.py", "python"),    # server.py sign-in: Face ID or PIN, never both
    ("isabi", "build/verify_kiosk_optical_diag_edge.mjs", "node"),
    ("isabi-app", "build/verify_kiosk_optical_and_bio_sync.mjs", "node"),
    ("isabi-app", "build/verify_seat_preview_resume.mjs", "node"),   # a seat preview (Impersonate) is never resumed on reopening; Face ID decides the seat
    ("isabi-app", "build/verify_records_rbac_parity.py", "python"),  # Local server.py vs Edge d1_store.js /api/records RBAC & DDL parity
    ("isabi-app", "build/verify_face_pad_unit.mjs", "node"),        # passive Face ID liveness + PAD + source bypass guards
    ("isabi-app", "build/verify_desktop_idle_autolock.mjs", "node"), # per-seat desktop idle auto-lock, DOM scrub, draft restore & RBAC parity
    ("isabi", "build/verify_passkeys_edge.mjs", "node"),            # WebAuthn FIDO2 Passkeys Edge + server.py parity, replay/clone/RLS guards
    ("isabi", "build/verify_totp_edge.mjs", "node"),                # RFC 6238 TOTP Authenticator Edge + server.py parity, step-burn & RLS guards
    ("isabi-app", "build/verify_workbook_agreement_rules.py", "python"),  # top-up: price agreements + VAT invoices follow the workbook sheets
    ("isabi-app", "build/verify_staff_contract_sync.py", "python"),  # top-up: staff contracts by rule + back-pay notice
    ("isabi-app", "build/verify_source_behind.py", "python"),        # Owner notices: sibling payload + stale-notice clear after a top-up
    ("isabi", "build/verify_staff_rule_keys.mjs", "node"),           # staff rules per company: a rule filed under another company's key is never stored
    ("isabi", "build/verify_version_claims.py", "python"),           # deploy guard: refuse unbumped or peer-claimed shell versions
    ("isabi", "build/verify_same_name_edge.mjs", "node"),            # server-side same-name guard, sync floor, and staff_members.father_name
    ("isabi", "build/verify_hr_phone_edge.mjs", "node"),             # single-use QR phone-scan lifecycle, R2 purge, RLS, and 13 HR columns
    ("isabi", "build/verify_map_controls_edge.mjs", "node"),         # 4-tier map-write controls, >=12-co RLS, deferred LIMIT & 6-vertical parity
    ("isabi-app", "build/verify_i18n_templates.mjs", "node"),        # dynamic EN/AR/FR template & edge-case coverage (negative $, empty date, fallbacks)
    ("isabi", "build/verify_google_maps_edge.mjs", "node"),          # Edge Google Maps tiles/places/routes/elevation & quota counters
    ("isabi-app", "build/verify_gmaps_local.py", "python"),          # Local server.py Maps Routes/quota/elevation & /api/alert_rules RBAC
    ("isabi", "build/verify_jwt_secret_keep.py", "python"),         # a deploy never replaces the live signing secret unless asked
    ("isabi", "build/verify_parity_browser.mjs", "node"),          # headless browser launcher, CI D-Bus/sandbox flags & fallback
    ("isabi-app", "build/verify_changed_entries_notice.mjs", "node"),  # Owner notice: workbook edits to already-loaded entries
    ("isabi-app", "build/verify_near_copy.mjs", "node"),             # warn at Post on a likely second copy (ticket slip, 11% VAT apart)
    ("isabi-app", "build/verify_typo_hygiene_unit.mjs", "node"),     # site/staff typo, sibling near-copy, Data Hygiene skeleton/AI/RLS
    ("isabi", "build/verify_geo_audit_gate_dwell_edge.mjs", "node"), # Geo audit log, gt1.* gate pins & RLS parity
    ("isabi", "build/verify_web_push_unit.mjs", "node"),             # RFC 8291 / VAPID / CAS / sibling digest unit gate
    ("isabi", "build/verify_device_unsent.mjs", "node"),             # device reports of unsent entries: seat-owned rows, Owner-only list
    ("isabi-app", "build/verify_void_set_aside.mjs", "node"),        # voids the cloud refuses are set aside, the rest of the sync goes; refusal shown to the Owner
    ("isabi", "build/verify_ticket_rate_lock_edge.mjs", "node"),    # ticket rates come only from the agreement: a save never freezes a rate the stored row did not (overrides, manual flags)
    ("isabi", "build/verify_kept_copy_void.mjs", "node"),            # a kept pair's Excel copy sent back is taken only when the cloud's data shows the pair; held rows; save log
    ("isabi-app", "build/verify_kept_copy_local.py", "python"),      # the same three on the local server (server.py)
    ("isabi", "build/verify_release_data_only.py", "python"),        # data-only release runs desktop suite against candidate bundle before commit
    ("isabi", "build/verify_speed_gate_wiring.py", "python"),        # the screen speed gate (SPEED_GATE below) runs on every sync
    ("isabi", "build/verify_sync_gate_retry.py", "python"),          # a gate that fails is run once more before it stops the sync; the speed gate never is
    ("isabi", "build/verify_flake_quarantine.py", "python"),         # 7d batch-log flake quarantine runs unsteady gates serially with an extra retry; fails closed
    ("isabi", "build/verify_gates_set_aside.py", "python"),          # only a short named list of screen-layout gates can be set aside while main is red
    ("isabi", "build/verify_sync_gate_passes.py", "python"),         # gates that passed on these same trees are kept for the leader's next sync; the gates on the bundle always run
    ("isabi", "build/verify_browser_lanes.py", "python"),           # 2-lane browser-slot pool for slot + speed --checks-only and desktop + mobile main suites
    ("isabi", "build/verify_edge_pool.py", "python"),               # warm Edge pool of the light tier: a pooled context shows a gate what a cold Edge does
    ("isabi", "build/verify_wsl_fast.py", "python"),                # THEO-Linux helper: unit checks every run; its live sections once per helper version per PC
    ("isabi", "build/verify_parity_retry.py", "python"),             # a server error right after a deploy: the live check asks again and runs once more after a wait
    ("isabi-app", "build/verify_speed_verdict.mjs", "node"),         # the speed gate's fail / warn rules and its "nothing on screen changed" skip
    ("isabi-app", "build/verify_public_names.py", "python"),         # no real person's name in public /app/ or isabi files
    ("isabi-app", "build/verify_trading_import_vat_landed.mjs", "node"),  # Trading 11% Import VAT (4426), Pro-Rata Allocator, RDL/Statutory & RBAC parity
    ("isabi-app", "build/verify_browser_slot.mjs", "node"),          # per-PC single-slot mutex for heavy headless browser suites
    ("isabi-app", "build/verify_mobile_popovers.mjs", "node"),       # mobile/tablet/desktop popover bounds, .geo-place-menu & iOS visualViewport fit
    ("isabi", "build/verify_period_close_routes.py", "python"),      # PERIOD_CLOSE_STUDIO_VIEWS & HOLDING_CLOSE_GATE_VIEWS match verify_live_parity.mjs
    ("isabi", "build/verify_r2_seed_parity.py", "python"),           # seed_manifest.js, demo seeds, and R2 seed hash parity guard
    ("isabi-app", "build/verify_seed_parts.py", "python"),           # records seed by year: the year files reassemble to the whole file; a closed year keeps its bytes
    ("isabi-app", "build/verify_seed_parts_e2e.mjs", "node"),        # records seed by year in the worker and the real app: only the changed year is downloaded; whole file when anything does not fit
    ("isabi", "build/verify_seed_parts_edge.mjs", "node"),           # GET /api/seed/rhead and /rpart: that object or a 404, session only, the three whole seeds unchanged
    ("isabi", "build/verify_seed_parts_r2.py", "python"),            # year files in the vault: years first, head last and only when the years are seen; clean-up deletes nothing when unsure
    ("isabi", "build/verify_sync_delta_edge.mjs", "node"),         # 64MB unstick /sync gate, shift-backfill prune parity & deltaSyncV1 + RLS
    ("isabi", "build/verify_row_sync_edge.mjs", "node"),           # row sync: changed entries only, index rebuilds itself, RLS, live entries without edit history
    ("isabi-app", "build/verify_row_sync_e2e.mjs", "node"),          # row sync in the browser against the real Edge code: partial reads, own save, conflict, fallback
    ("isabi", "build/verify_row_store_edge.mjs", "node"),          # row store: one entry per row, exact, switch-over and fallback, damaged rows, an id listed twice, Owner notice
    ("isabi-app", "build/verify_sync_health_notice.mjs", "node"),    # Owner notice: Sync Health line and Reset (EN/AR/FR)
    ("isabi-app", "build/verify_repeated_ids_local.py", "python"),   # local server: a whole save that lists an id twice stores it once
    ("isabi", "build/verify_row_store_tools.py", "python"),       # build scripts read a store kept as rows, never swap a document over it; the switch-over command
    ("isabi-app", "build/verify_insp_step_and_rates.mjs", "node"),   # #recordInspector Prev/Next stepping + 1-tap Active Price/Rate Agreements share
    ("isabi-app", "build/verify_statement_books.mjs", "node"),       # statements 02-05 and 19: only what was recorded, cash at the counted till, sample figures in the demo only
    ("isabi-app", "build/verify_saved_workbook_row_till.mjs", "node"), # a workbook row saved in the app is counted once: till unchanged, no app mark from the entry form
    ("isabi-app", "build/verify_multi_slip_stepper.mjs", "node"),     # Multi-slip 1-of-N stepper queue + 6-vertical cross-module auto-routing
    ("isabi-app", "build/verify_insp_return_and_compound_nav.mjs", "node"), # Back to 360° Inspector return pill + 6-industry compound Ask ISABI hub filter jumps
    ("isabi-app", "build/verify_table_craft.mjs", "node"),                 # 6-vertical table visual-craft gate (monograms, opacity, alignment, typography, rail clearance)
    ("isabi-app", "build/verify_form_craft.mjs", "node"),                  # 6-vertical form control craft gate (fast-skips when UI files untouched)
    ("isabi-app", "build/verify_voucher_name_guard.py", "python"),   # a voucher number is never a person's name: loader stop, top-up order, app/loader rule parity, saved seed clean
    ("isabi-app", "build/verify_role_schedule_probation.mjs", "node"),   # future-dated role hold, backdated overlap guard, and S24 first-hire 75-90d probation sentinel
    ("isabi-app", "build/verify_voucher_name_guard.mjs", "node"),    # the entry forms refuse a voucher code as Staff / Driver / Cashier name (EN/AR/FR)
    ("isabi-app", "build/verify_gate_theme_switch.py", "python"),   # a gate that switches to Dark also sets STATE.theme (renderApp puts it back otherwise)
    # The leader's PC deploys (owner 2026-11-26); these stood before a deploy only on the GitHub runner (2 s together).
    ("isabi", "build/verify_deploy_preflight.py", "python"),         # Edge entry files parse; 0001_schema.sql can run on every deploy
    ("isabi", "build/verify_kiosk_cloud.mjs", "node"),               # tablet kiosk routes: station keys, pos_sales, <site>__att
    ("isabi", "build/verify_build_ticket.mjs", "node"),              # build-ticket sign-in through the real Edge router
    ("isabi", "build/verify_build_ticket_guard.py", "python"),       # build scripts never issue a ticket in a gate or a dry run
    ("isabi", "build/verify_pwa_ios_contract.py", "python"),      # iOS 26/27 standalone CSS, top-header backdrop-filter & ?v= contract
    ("isabi", "build/verify_perk_pay_edge.mjs", "node"),  # Edge: perk amounts survive older apps; posted perk months merge by month; payroll/Owner rights
    ("isabi-app", "build/verify_perk_values.mjs", "node"),  # perk amounts: dated rules, payroll register / salary form / Statement 10 tie-out
    ("isabi-app", "build/verify_perk_pay_local.py", "python"),  # server.py keeps perk amounts an older app leaves out; no amount change without payroll dollar rights
    ("isabi-app", "build/verify_page_proportions.mjs", "node"),  # every page section shares the page edges and one rhythm, all views x 6 industries, desktop/wide/tablet/phone/RTL
    ("isabi-app", "build/verify_toggle_groups.mjs", "node"),  # toggle groups (EN | AR | FR, presets, mode bars) are one tray: no box in a box, no rounded/doubled seams, height of the control beside them; all views x 6 industries, AR, Dark
    ("isabi-app", "build/verify_form_proportions.mjs", "node"),  # all modals, 360 inspectors, and 12-track form grids x 6 industries, desktop/wide/tablet/phone/RTL/Dark
    ("isabi-app", "build/verify_inspector_cmd_bar.mjs", "node"),  # 360° Inspector .pa-cmd-bar priority order, Modify Record CTA, 0 EN/AR/FR toggle & Light/Dark contrast
    ("isabi", "build/verify_id_renewal_edge.mjs", "node"),  # WhatsApp ID renewal links: upload-only, one submission, HR-only company-scoped list/fetch/close
    ("isabi", "build/verify_sync_unchanged_edge.mjs", "node"),  # "nothing changed" answered from the head row and a key: equal to the whole read on every ask, what ends a key, never for a ticket or the demo
    ("isabi", "build/verify_att_capture_edge.mjs", "node"),  # Edge: who uses the attendance machine keeps its own clock on the business entry; company-scoped
    ("isabi-app", "build/verify_att_capture_local.py", "python"),  # server.py: the same own-clock rule for who uses the attendance machine
    ("isabi-app", "build/verify_att_machine_or_hand.mjs", "node"),  # Who Uses the Machine: by-hand punches make no row, rows leave / come back, preview = apply, sync, EN/AR/FR
    ("isabi-app", "build/verify_horizon_and_baseline_guard.py", "python"),  # bidirectional SharePoint baseline split-brain guard + dynamic 2027+ period_bounds_for
    ("isabi-app", "build/verify_2027_horizon.mjs", "node"),  # dynamic 2027+ reporting horizon across 6 industries, statements 14/16, pbi_pages & EN/AR/FR labels
    ("isabi-app", "build/verify_baseline_r2_sync.py", "python"),  # encrypted Cloudflare R2 baseline sync + auto-restore + dry-run isolation
    ("isabi-app", "build/verify_tb_rollover.mjs", "node"),  # Lebanese PCG YYYY-01-01 Class 6/7 -> 121 Trial Balance & GL rollover across all 6 verticals + Demo
    ("isabi-app", "build/verify_official_books_phase_a.mjs", "node"),  # Official Books Phase A: mixed AR/AP FIFO, split raw legs, NSSF payroll & CoA 164
    ("isabi", "build/verify_daytime_shift_edge.mjs", "node"),  # Edge: companyPolicyDefaults[co].daytime_shift Sub-clock 4 LWW merge & RLS parity
    ("isabi-app", "build/verify_daytime_shift_link.mjs", "node"),  # Daytime Hours shift selector, Saturday/weekday cutoff, Night tracking in Daily Ops & EN/AR/FR
    ("isabi-app", "build/verify_official_books_phase_b.mjs", "node"),  # Official Books Phase B across all 5 sibling verticals, per-row Book Scope controls, #pbi, #ledger, #statements, Ctrl+K
    ("isabi-app", "build/verify_trading_phase2.mjs", "node"),  # Trading Phase 2 Cap Table (GL 4515), 135-row SOA, GL 1689 loans, Confirmed Orders (GL 4659), & strict books+partnerSplits RLS
    ("isabi-app", "build/verify_dops_filter_totals.mjs", "node"),  # #daily_ops parent summary rows & tfoot totals reconcile across all active spotlight filters & quick search
    ("isabi-app", "build/verify_trading_phase3.mjs", "node"),  # Trading Phase 3 + #1: 1-Click 4515 Settlement & SOA Printout, 3 new forms + trd_promises RLS, multi-line sales/purchases + Stage B Twin-Matching
    ("isabi-app", "build/verify_daily_ops_off_hours.mjs", "node"),  # Option A Shift Scope (All/Day/Off-Hours), combined/split Material & Transport cards, EN/AR/FR zero clipping
    ("isabi-app", "build/verify_official_only_phase1.mjs", "node"),  # Phase 1 Official Only Row Exclusion & IVA UI retirement across all 8 Mfg tables, RBAC, Undo, Linked Guard
    ("isabi-app", "build/verify_off_hours_phase_a.mjs", "node"),  # Phase A: Ghost Night Load Guard (S25), Night Cash Handover, Overnight Handover Bridge across 6 verticals
    ("isabi-app", "build/verify_trading_ui_phase1.mjs", "node"),  # Phase 1 Trading & 5-vertical Daily Ops Bento fix, Partners & Capital sidebar item, zero non-GL codes/raw hash IDs, serialized reorder & zero seeded Overpaid alerts
    ("isabi-app", "build/verify_trading_ui_phase2.mjs", "node"),  # Phase 2 Trading 5-stage Shipment-to-Showroom Pipeline, Owner/Supervisor Stock Reservations, Customer Advance Match (>=$50), + Sell / + PDI & Edge/Server RBAC
    ("isabi-app", "build/verify_trading_ui_phase3.mjs", "node"),  # Phase 3 Trading Vector Icons & Silhouettes, Showroom Cards | Table Toggle, Catalog Photo Studio, Safe 1..N Quote Sheet, Hold Slip (A5/WhatsApp) & Server/Edge RBAC
    ("isabi-app", "build/verify_trading_packing_scan.mjs", "node"),  # Trading Smart Scan Packing List & B/L Batch Extractor + Quote PDF Thumbnails & Share Card PNG Export
    ("isabi-app", "build/verify_official_only_phase2.mjs", "node"),  # Phase 2 + Rec #1: 5 sibling verticals + rollup Official Only exclusion, Rec #1 #tables & Ctrl+K cross-register review, EN/AR/FR
    ("isabi-app", "build/verify_speed_wave2a.mjs", "node"),  # Speed Wave 2A: micro-step idle prewarm, WebKit iOS 18.2 two-step paint, <500ms first-visit entities/statements/fleet_equip & $0.00 parity across 6 verticals
    ("isabi", "build/verify_bundle_minify_and_i18n.py", "python"),  # Speed Wave 1 & 2B: esbuild JS/CSS minification + sha256 stamp, hashed assets, split i18n_{ar,fr}.js, lazy LOWER_DICT & SW trim
    ("isabi-app", "build/verify_speed_wave2b.mjs", "node"),       # Speed Wave 2B: lazy secondary modules (rdl_reports, fleet_pnl, demo_workspace) & SW hashed carry-forward
    ("isabi", "build/verify_cloudflare_rum.py", "python"),        # Cloudflare Web Analytics RUM telemetry summary reader (offline mocked tests)
    ("isabi-app", "build/verify_off_hours_phase_b.mjs", "node"),  # Trimmed Phase B: Shift Classifier, #sales/#raw & #pbi shift filters, Off-Hours trend & 14d Night Cash audit, 1-tap Ghost WhatsApp Check
    ("isabi", "build/verify_statutory_seals_edge.mjs", "node"),  # Edge: statutory_filing_seals AES-256-GCM R2 + D1 metadata, RBAC, step-up & tamper guard
    ("isabi-app", "build/verify_official_books_phase_c.mjs", "node"),  # Official Books Phase C (Option C2) + Rec #3 + internal HT/VAT/TTC/CSV reconciliation across all 6 verticals
    ("isabi", "build/verify_client_portal_edge.mjs", "node"),  # Parameterized /app/client/:tenantSlug isolation, Owner-vs-Client JWT separation, entity scoping, presets, pins & workbook CRUD, 0-hardcoding gate
    ("isabi", "build/verify_owner_billing_edge.mjs", "node"),  # Edge: /app/api/owner_billing/* Platform Owner RBAC, Step-Up gate, single-use billing_bridge_tickets & proof binary pass-through
    ("isabi-app", "build/verify_bazooka_phase3.mjs", "node"),  # Bazooka Phase 3 Store Network Map (Leaflet, 15 STORES_GEO, 3km trade-zone rings, 1-click pin fine-tuning, RBAC, EN/AR/FR, 390x844 mobile dock)
    ("isabi-app", "build/verify_bazooka_phase4.mjs", "node"),  # Bazooka Pre-Phase 4 + Phase 4 (Drop-In .xlsx Uploader 0.00 variance, 6 QSR Sentinels #01..#06, Turnaround Preset PDF Export Pack, RBAC, EN/AR/FR)
    ("isabi-app", "build/verify_bazooka_phase6.py", "python"),  # Client data depth: sub-lines, account lines, platform fees, HQ lines & audited cash flows tie out; entity isolation; engine checks
    ("isabi-app", "build/verify_bazooka_phase6_ui.mjs", "node"),  # Client Source Coverage card, on-demand /snapshot/detail, sentinel parity vector & unset-threshold state, entity scoping, EN/AR/FR, 390x844
    ("isabi-app", "build/verify_bazooka_phase5.mjs", "node"),  # Bazooka Phase 5 (1.5/3/5 km catchment tiers, client seat/TOTP/WebAuthn MFA, 1-click .xlsx template, pre-apply MoM/sentinel delta preview)
    ("isabi-app", "build/verify_bazooka_phase8.mjs", "node"),  # Client Diagnosis: findings F01-F19 against plan fixtures, bridges to 0.00, scorecard, sentinels #07-#09, scoped seat, synthetic tenant, EN/AR/FR
    ("isabi-app", "build/verify_bazooka_phase9.mjs", "node"),  # Client Financial Position: hand-fixture ratios, statements foot in every currency, F20, sentinel #10, A4 print, scoped seat, EN/AR/FR
    ("isabi-app", "build/verify_bazooka_phase10.mjs", "node"),  # Client advisory layer: draft/publish, action tracker money rule vs hand fixture, seat writes and step-up on server.py, MMR, EN/AR/FR
    ("isabi-app", "build/verify_bazooka_phase11.mjs", "node"),  # Client navigation order, one-row 390 px dock (EN/AR/FR), menu, first paint before the detail request, memoised findings, view budgets
    ("isabi-app", "build/verify_bazooka_cash_dates.mjs", "node"),
    ("isabi-app", "build/verify_bazooka_workflow_ux.mjs", "node"),
    ("isabi-app", "build/verify_bazooka_store_path.mjs", "node"),
    ("isabi-app", "build/verify_bazooka_action_path.mjs", "node"),
    ("isabi-app", "build/verify_bazooka_cash_entry.mjs", "node"),
    ("isabi-app", "build/verify_bazooka_branches.mjs", "node"),
    ("isabi-app", "build/verify_bazooka_comparison.mjs", "node"),
    ("isabi-app", "build/verify_bazooka_delivery.mjs", "node"),
    ("isabi-app", "build/verify_bazooka_explorer.mjs", "node"),
    ("isabi-app", "build/verify_client_review_privacy.py", "python"),
    ("isabi-app", "build/verify_billing_phase4.mjs", "node"),  # Owner Billing Studio & Client Portal Billing E2E, Smart Rail defaults, net fees, retainers, Stale-View WhatsApp, RBAC, AR RTL & FR
    ("isabi-app", "build/verify_double_tap_guards.mjs", "node"), # global touch-action zoom guard, pre-await save locks, and 450 ms two-tap Void arming dwell
    ("isabi-app", "build/verify_hsp_pos_phase1.mjs", "node"), # Phase 1 Hospitality Unified #hsp_menu Studio, Modifier Groups, Omega Importer & pos_catalog_sync
    ("isabi-app", "build/verify_speed_fleet_and_phone.mjs", "node"), # Cold Fleet Bucket Index (<300ms) + 4x CPU top-3 screen repeat memoization parity across 6 verticals
    ("isabi-app", "build/verify_hsp_pos_phase2.mjs", "node"), # Phase 2 Hospitality Floor, Beach & Cabana Studio, qr_token Phase 6 hook & pos_floor_sync / pos_catalog_sync parity
    ("isabi-app", "build/verify_hsp_pos_phase3.mjs", "node"), # Phase 3 Hospitality menu KDS course, SLA & trilingual fields; edge / server.py parity
    ("isabi-app", "build/verify_hsp_pos_phase4.mjs", "node"), # Phase 4 Hospitality split check, multi-rail tender, member folios & 0% VAT tips
    ("isabi-app", "build/verify_hub_badge_reads.mjs", "node"),  # no browser: every hub badge reads a count its compute function returns (static audit, every ticket runs it)
    ("isabi-app", "build/verify_hub_badge_fields.mjs", "node"),  # hub badge pills on rail + hub tabs equal the compute counts, seat lenses, EN/AR/FR
    ("isabi-app", "build/verify_sidebar_subtab_opt.mjs", "node"),  # sidebar rail: figure-only pills, no hub name cut in EN/AR/FR x 6 industries (3-digit pill in every slot), hub counts, subtab order, pill jump, Ctrl+K
    ("isabi-app", "build/verify_server_json_constants.py", "python"),  # server.py reads NaN / Infinity in a request body as bad JSON, like the edge's JSON.parse
    ("isabi", "build/verify_release_fast_track.py", "python"), # Deterministic diff-scoped fast-track classifier, sync_app subsetting, pass-cache isolation & post-sweep
    ("isabi", "build/verify_gate_clock.py", "python"),         # a gate's limit is its own time: its queue for the browser slot does not count (_gate_clock.py)
    ("isabi", "build/verify_push_guard.py", "python"),         # no push to main while another session's release holds the lock (release_lock.py push-guard)
    ("isabi", "build/verify_i18n_rule_scope.py", "python"),    # added translation rules in build/i18n_engine.js / js/i18n.js take the fast path; other engine edits stay full
    ("isabi-app", "build/verify_company_switch.mjs", "node"),  # company buttons are one flat .co-switch tray; From/To pills centred sans-serif; Daily Ops presets match the stepper (every page x 6 industries, AR, Dark, phone)
    ("isabi-app", "build/verify_bazooka_aggregators.mjs", "node"),  # Bazooka Client Portal Aggregator Statement & Payout Reconciliation Gate (contracts, 1-click column mapper, GL tie-out, 2-sheet dispute .xlsx, RBAC)
    ("isabi-app", "build/verify_kept_copies_check.py", "python"),  # --check-kept-copies: a live kept entry without its Excel copy/lines fails; restore parity; read-only
    ("isabi-app", "build/verify_sync_floor_row.mjs", "node"),  # Cloud Sync Floor row (Users & Security): floor sources, states, EN/AR/FR, 390px
    ("isabi", "build/verify_scope_replay.py", "python"),        # Phase 0 release scope replay, hook-token & failure-cause report generator (read-only)
    ("isabi-app", "build/verify_official_input_vat.mjs", "node"),  # Official Books input VAT inside VAT suppliers' credit expenses (442, not cost), registry VAT suppliers, VAT return counted once, All Books unchanged, TB tied
    ("isabi", "build/verify_release_tiers.py", "python"),       # Release Lanes Phase 1 footprint: ISABI_TIERS=off parity, ownership, 60 seeded faults at or above their true tier
    ("isabi", "build/verify_symbol_owners.py", "python"),       # app_symbol_owners.py snapshots rebuild from their pinned commits; the builder still reads today's js/app.js
    ("isabi", "build/verify_gate_manifest.py", "python"),      # Gate manifest schema, fail-closed footprint matching & strict RELEASE_GATES coverage
    ("isabi-app", "build/verify_gate_scope.mjs", "node"),       # Shared industry/view gate filter parser & scope helper unit checks
    ("isabi", "build/verify_post_sweep_safety.py", "python"),   # Phase 4 post-sweep safety net: debt cap, pinned SHA resume, culprit search, freeze & revert
    ("isabi-app", "build/verify_hsp_inv_guard_srv.py", "python"),  # server.py Hospitality stock count gate (POS Phase 5), mirrors verify_kiosk_cloud.mjs
    ("isabi-app", "build/verify_hsp_pos_phase5.mjs", "node"),  # Phase 5 Hospitality inventory: 3-level recipe depletion, WAC, blind counts (count point, Post Variance / Dismiss), R3, GL legs & Collect Folio
    ("isabi-app", "build/verify_bazooka_phase7.mjs", "node"),  # Client comparisons: budget / last year / trend on cards, chart and Store P&L (sub-lines, ledger accounts, store groups), CSV + PDF columns, platform keys, EN/AR/FR, 390x844
    ("isabi-app", "build/verify_hsp_pos_phase6.mjs", "node"),  # Phase 6 Hospitality: guest QR menu fields, QR token security & Guest QR Cards, wristbands on server.py, band line outlets in depletion, Owner Re-freeze this day
    ("isabi-app", "build/verify_nav_wait.mjs", "node"),  # A press never waits for another device's change: stepped redraw after a sync, and index / lookup shortcuts equal to plain reads (owner 2026-12-24)
]


GATE_TIMEOUT_S = 600   # a gate that hangs (e.g. OneDrive fetching a cloud-only workbook) stops the sync, not the PC
# A browser gate first queues for this PC's one browser slot (isabi-app build/_browser_slot.mjs). That wait used to
# count: on 2026-11-26 the leader of v19.6.444 lost its sync because verify_shell_gate_and_reload.mjs stood 576 s
# behind another session's speed suite. Since 2026-12-08 the limit is the gate's own time: build/_gate_clock.py moves
# it on by the time the gate queued (up to ISABI_GATE_SLOT_WAIT_MAX_S, 2700 s). ISABI_GATE_TIMEOUT_S raises the limit
# for one run (never below 600 s, at most an hour); `release_batch.py lead` sets it.
GATE_TIMEOUT_ENV = "ISABI_GATE_TIMEOUT_S"
GATE_TIMEOUT_MAX_S = 3600


def gate_timeout_s() -> int:
    """Seconds one release gate may take: 600, or ISABI_GATE_TIMEOUT_S when that is a larger whole number (capped)."""
    raw = (os.environ.get(GATE_TIMEOUT_ENV) or "").strip()
    if not raw.isdigit():
        return GATE_TIMEOUT_S
    return max(GATE_TIMEOUT_S, min(int(raw), GATE_TIMEOUT_MAX_S))


# The screen speed gate (owner 2026-11-20, after v19.6.384 shipped Sales and Fleet at twice the 150 ms budget and stayed
# live two days): runs after RELEASE_GATES on every sync. --skip-release-gates does not skip it (leaders pass that flag
# after running the other gates by hand); only --skip-speed-gate "<reason>" does, and the reason is printed. The gate
# itself returns at once when nothing on screen changed since origin/main or this exact screen code already passed it.
# Split (owner 2026-12-01, "build the split"; the whole gate held the release lock a median 16 minutes of a 57 minute
# batch): a release runs the gate's checks only (SPEED_GATE_ARGS: A1 to A8, the work counts among them, which do not
# depend on the PC's load and would have stopped v19.6.384). An isabi-app tree older than the split ignores the flag
# and runs the whole gate. The stopwatch walk that the THEO host service ran after each deploy, and the narrow tiers'
# timed --fast-verify, were retired on 2026-12-18 (theo docs/pwa-periodic-performance.md, Wave 1): no release times
# anything (release_batch.py done marks no "speedCheck pending"); the THEO Hub's daily PWA Speed scan owns timing.
# The timed modes of verify_speed_budget.mjs (--stopwatch, --fast-verify, a whole run) stay callable by hand.
SPEED_GATE = ("isabi-app", "build/verify_speed_budget.mjs", "node")
SPEED_GATE_ARGS = ("--checks-only",)
SPEED_GATE_TIMEOUT_S = 2700

# Gates in RELEASE_GATES that inspect the synced `isabi/app/` bundle or `deployed_shell.js == app/sw.js`
# and therefore fail pre-sync without `ISABI_SYNC_IN_PROGRESS=1` whenever `isabi-app` changed.
POST_SYNC_ONLY_GATES = (
    ("isabi", "build/verify_min_shell_parity.py"),
    ("isabi", "build/verify_deployed_shell.py"),
    ("isabi", "build/verify_bundle_minify_and_i18n.py"),
)

# Subset of RELEASE_GATES whose assertions depend on operational seed JSONs, demo seeds, namebook, or data/mfg.db;
# also executed by `build/release_data_only.py` against candidate top-up seeds before committing to main.
SEED_RELEASE_GATES = (
    ("isabi-app", "build/verify_legacy_id_sunset.py", "python"),
    ("isabi-app", "build/verify_near_copy.mjs", "node"),
    ("isabi-app", "build/verify_public_names.py", "python"),
    ("isabi-app", "build/verify_insp_step_and_rates.mjs", "node"),
    ("isabi-app", "build/verify_statement_books.mjs", "node"),
    ("isabi-app", "build/verify_multi_slip_stepper.mjs", "node"),
    ("isabi-app", "build/verify_insp_return_and_compound_nav.mjs", "node"),
    ("isabi-app", "build/verify_voucher_name_guard.py", "python"),
)


def _node_runtime() -> tuple[str, dict] | None:
    """node on PATH, else the same fallbacks as audit_showcase_i18n.find_node_runtime (VS Code's Electron)."""
    env = dict(os.environ)
    found = shutil.which("node")
    if found:
        return found, env
    for c in (
        os.path.join(os.path.expanduser("~"), ".local", "node", "node.exe"),
        r"C:\Program Files\nodejs\node.exe",
        os.path.join(os.environ.get("LOCALAPPDATA", ""), "Programs", "Microsoft VS Code", "Code.exe"),
        r"C:\Program Files\Microsoft VS Code\Code.exe",
    ):
        if os.path.isfile(c):
            if os.path.basename(c).lower() == "code.exe":
                env["ELECTRON_RUN_AS_NODE"] = "1"
            return c, env
    return None


def _warning_block(stdout: str) -> list[str]:
    """The speed gate's "Warnings, not failed (N):" block: screens over the budget that did not fail."""
    out: list[str] = []
    grab = False
    for line in (stdout or "").splitlines():
        if line.startswith("Warnings, not failed"):
            grab = True
            out.append(line)
            continue
        if grab:
            if not line.strip():
                break
            out.append(line)
    return out


SYNC_JOBS_ENV = "ISABI_SYNC_JOBS"
SYNC_JOBS_MAX = 8
SYNC_TELEMETRY_ENV = "ISABI_SYNC_TELEMETRY_OUT"
GATE_TIMINGS_CACHE_ENV = "ISABI_GATE_TIMINGS_PATH"
GATE_TOP_N_ENV = "ISABI_GATE_TOP_N"
DEFAULT_GATE_TOP_N = 10
GATE_TIMINGS_MAX_KEYS = 500
_LIGHT_BROWSER_MARKERS = (
    "makeTestProfileDir",
    "--headless",
    "msedge",
    "remote-debugging-port",
    "launchParityBrowser",
)


def gate_top_n() -> int:
    """How many slowest gates to keep in gateSecsTop (default 10, clamped to [1, 50])."""
    raw = (os.environ.get(GATE_TOP_N_ENV) or "").strip()
    if raw.isdigit() and int(raw) >= 1:
        return min(int(raw), 50)
    return DEFAULT_GATE_TOP_N


def _gate_timings_cache_path() -> tuple[str, bool]:
    raw = (os.environ.get(GATE_TIMINGS_CACHE_ENV) or "").strip()
    if raw:
        return raw, True
    return os.path.join(os.path.expanduser("~"), ".theo", "isabi-sync-gate-secs.json"), False


def load_gate_timing_hints() -> dict[str, float]:
    """Load persisted per-gate durations for slowest-first (LPT) worker scheduling."""
    path, explicit_env = _gate_timings_cache_path()
    if not explicit_env and subprocess.run is not _ORIG_SUBPROCESS_RUN:
        return {}
    try:
        with open(path, "r", encoding="utf-8") as fh:
            raw = json.load(fh)
    except (OSError, ValueError, TypeError):
        return {}
    if not isinstance(raw, dict):
        return {}
    out: dict[str, float] = {}
    for k, v in raw.items():
        if isinstance(k, str) and isinstance(v, (int, float)) and not isinstance(v, bool):
            fv = float(v)
            if math.isfinite(fv) and fv >= 0.0:
                out[k] = fv
    return out


def save_gate_timing_hints(observed: dict[str, float]) -> None:
    """Persist observed passing gate durations atomically (best effort)."""
    if not observed:
        return
    path, explicit_env = _gate_timings_cache_path()
    if not explicit_env and subprocess.run is not _ORIG_SUBPROCESS_RUN:
        return
    merged: dict[str, float] = {}
    try:
        with open(path, "r", encoding="utf-8") as fh:
            existing = json.load(fh)
        if isinstance(existing, dict):
            for k, v in existing.items():
                if isinstance(k, str) and isinstance(v, (int, float)) and not isinstance(v, bool):
                    fv = float(v)
                    if math.isfinite(fv) and fv >= 0.0:
                        merged[k] = round(fv, 2)
    except (OSError, ValueError, TypeError):
        pass
    for k, v in observed.items():
        if isinstance(k, str) and isinstance(v, (int, float)) and not isinstance(v, bool):
            fv = float(v)
            if math.isfinite(fv) and fv >= 0.0:
                merged.pop(k, None)
                merged[k] = round(fv, 2)
    if not merged:
        return
    if len(merged) > GATE_TIMINGS_MAX_KEYS:
        merged = dict(list(merged.items())[-GATE_TIMINGS_MAX_KEYS:])
    parent = os.path.dirname(os.path.abspath(path))
    tmp_path = ""
    try:
        os.makedirs(parent, exist_ok=True)
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", newline="\n", dir=parent, prefix=".sync-timings-", suffix=".tmp", delete=False
        ) as fh:
            tmp_path = fh.name
            json.dump(merged, fh, ensure_ascii=False, indent=1)
            fh.write("\n")
        os.replace(tmp_path, path)
    except OSError:
        if tmp_path:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass


def top_gate_timings(gate_secs: dict[str, float], limit: int | None = None) -> dict[str, float]:
    """Return the top N slowest gates sorted descending by rounded/raw seconds, then gate name."""
    cap = gate_top_n() if limit is None else max(1, int(limit))
    valid: list[tuple[str, float]] = []
    for k, v in (gate_secs or {}).items():
        if isinstance(k, str) and isinstance(v, (int, float)) and not isinstance(v, bool):
            fv = float(v)
            if math.isfinite(fv) and fv >= 0.0:
                valid.append((k, fv))
    valid.sort(key=lambda item: (-round(item[1], 1), -item[1], item[0]))
    return {k: round(v, 1) for k, v in valid[:cap]}


def write_sync_telemetry(payload: dict) -> None:
    """Write structured sync timing telemetry to ISABI_SYNC_TELEMETRY_OUT atomically (best effort)."""
    out_path = (os.environ.get(SYNC_TELEMETRY_ENV) or "").strip()
    if not out_path:
        return
    parent = os.path.dirname(os.path.abspath(out_path))
    tmp_path = ""
    try:
        os.makedirs(parent, exist_ok=True)
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", newline="\n", dir=parent, prefix=".sync-telemetry-", suffix=".tmp", delete=False
        ) as fh:
            tmp_path = fh.name
            json.dump(payload, fh, ensure_ascii=False)
            fh.write("\n")
        os.replace(tmp_path, out_path)
    except OSError:
        if tmp_path:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass


def sync_gate_jobs() -> int:
    """Worker count for parallel unit RELEASE_GATES (default min(6, cpu_count or 4); 1 = serial)."""
    raw = (os.environ.get(SYNC_JOBS_ENV) or "").strip()
    if raw.isdigit() and int(raw) >= 1:
        return min(int(raw), SYNC_JOBS_MAX)
    return max(1, min(6, os.cpu_count() or 4))


def _gate_tier(repo: str, rel: str) -> str:
    """Classify a RELEASE_GATES script into 'unit', 'light_browser', or 'slot'."""
    roots = {"isabi-app": APP_SRC_ROOT, "isabi": ISABI_ROOT}
    script = os.path.join(roots[repo], *rel.split("/"))
    if not os.path.isfile(script):
        return "unit"
    if rel in ("build/verify_browser_slot.mjs", "build/verify_browser_lanes.py"):
        return "unit"
    try:
        with open(script, "r", encoding="utf-8", errors="replace") as fh:
            txt = fh.read()
    except OSError:
        return "unit"
    if "acquireBrowserSlot" in txt:
        return "slot"
    if rel != "build/verify_parity_browser.mjs" and any(m in txt for m in _LIGHT_BROWSER_MARKERS):
        return "light_browser"
    return "unit"


# Gate passes kept inside one sync (owner 2026-12-01, "build and ship all recommendations": the sync step was 29 of a
# batch's 49 minutes, and a sync that stopped at its 61st gate ran the 60 that had passed all over again). The release
# leader (release_batch.py lead, preflight) names two files:
#   GATE_PASSES_IN_ENV   gates that already passed on exactly these two trees (kept by the leader under the trees'
#                        key, the same key its whole-step passes use). A gate found there is not run: "KEPT".
#   GATE_PASSES_OUT_ENV  where this run writes each gate as it passes (after every gate, so a sync that is killed
#                        leaves what it had). The leader reads the trees again when the step ends and only then adds
#                        these to what it keeps: a gate that rewrote a tracked file never vouches for the gates after it.
# sync_app.py itself decides nothing about trees: with neither variable set (every run by hand) nothing is kept and
# nothing is skipped. Only RELEASE_GATES and the speed gate take part (run with keep_pass); the i18n audit, the parity
# checks and the two gates on the synced bundle always run. A gate that is set aside is neither kept nor skipped as
# kept. A pass older than GATE_PASS_MAX_AGE_H is not reused (a few gates read the clock or the vault): the same age as
# release_batch.py PASS_MAX_AGE_H (verify_sync_gate_passes.py checks the two agree).
GATE_PASSES_IN_ENV = "ISABI_SYNC_GATE_PASSES_IN"
GATE_PASSES_OUT_ENV = "ISABI_SYNC_GATE_PASSES_OUT"
GATE_PASS_MAX_AGE_H = 6
GATE_PASSES_V = 1
_GATE_PASS_LOCK = threading.Lock()
_GATE_PASSES_NEW: dict[str, dict] = {}        # this run's passes, as written to GATE_PASSES_OUT_ENV
_GATE_PASSES_KEPT: dict[str, dict] | None = None   # read once per run from GATE_PASSES_IN_ENV


def gate_pass_key(repo: str, rel: str, args: tuple[str, ...] = ()) -> str:
    return f"{repo}/{rel}" + (" " + " ".join(args) if args else "")


def _utc_now() -> datetime.datetime:
    return datetime.datetime.now(datetime.timezone.utc)


def read_gate_passes(path: str, now: datetime.datetime | None = None) -> dict[str, dict]:
    """gate key -> {"at", "secs"} for the passes in `path` that are still fresh. Never raises: a file that is missing,
    unreadable or of another shape keeps nothing."""
    if not path:
        return {}
    try:
        with open(path, "r", encoding="utf-8") as fh:
            doc = json.load(fh)
    except (OSError, ValueError):
        return {}
    gates = doc.get("gates") if isinstance(doc, dict) and doc.get("v") == GATE_PASSES_V else None
    if not isinstance(gates, dict):
        return {}
    now = now or _utc_now()
    out: dict[str, dict] = {}
    for key, rec in gates.items():
        if not isinstance(key, str) or not isinstance(rec, dict):
            continue
        try:
            at = datetime.datetime.fromisoformat(str(rec.get("at") or "").replace("Z", "+00:00"))
        except ValueError:
            continue
        if at.tzinfo is None:
            at = at.replace(tzinfo=datetime.timezone.utc)
        age_h = (now - at).total_seconds() / 3600
        if -(5 / 60) <= age_h <= GATE_PASS_MAX_AGE_H:
            secs = rec.get("secs")
            out[key] = {"at": str(rec.get("at")),
                        "secs": float(secs) if isinstance(secs, (int, float)) and not isinstance(secs, bool) else 0.0}
    return out


def _kept_gate_passes() -> dict[str, dict]:
    global _GATE_PASSES_KEPT
    kept = _GATE_PASSES_KEPT
    if kept is not None:      # read once per run; after that no gate waits for the lock to look a pass up
        return kept
    with _GATE_PASS_LOCK:
        if _GATE_PASSES_KEPT is None:
            _GATE_PASSES_KEPT = read_gate_passes((os.environ.get(GATE_PASSES_IN_ENV) or "").strip())
        return _GATE_PASSES_KEPT


def _trees_touched() -> bool:
    """Does either tree hold a change, or a file git does not know, beyond what a release itself writes (the same
    exclusions as release_batch.py _key_dirty: compiled Python files anywhere, app/ and deployed_shell.js in isabi)?
    True too when git cannot say. Read with git's own lock left alone: gates run git in these trees meanwhile."""
    for root, site in ((APP_SRC_ROOT, False), (ISABI_ROOT, True)):
        try:
            r = _ORIG_SUBPROCESS_RUN(["git", "--no-optional-locks", "status", "--porcelain", "-z", "--untracked-files=all"],
                                     cwd=root, capture_output=True, timeout=120, stdin=subprocess.DEVNULL)
        except (OSError, subprocess.SubprocessError):
            return True
        if r.returncode != 0:
            return True
        parts = r.stdout.decode("utf-8", errors="replace").split("\0")
        i = 0
        while i < len(parts):
            ent = parts[i]
            i += 1
            if len(ent) < 4:   # noqa: PLR2004
                continue
            paths = [ent[3:]]
            if ent[0] in "RC" or ent[1] in "RC":   # a rename or copy is followed by its old path
                if i < len(parts) and parts[i]:
                    paths.append(parts[i])
                i += 1
            for path in paths:
                path = path.replace("\\", "/")
                if "__pycache__/" in path or path.endswith(".pyc"):
                    continue
                if site and (path == "functions/_lib/deployed_shell.js" or path.startswith("app/")):
                    continue
                return True
    return False


_GATE_PASSES_CLEAN = {"clean": True}   # False from the first pass that found a tree touched, for the rest of the run


def _note_gate_pass(key: str, secs: float) -> None:
    """A gate passed in this run: written at once to GATE_PASSES_OUT_ENV (whole file, atomically). Best effort.
    The file also says whether both trees were still untouched at every pass so far ("clean"): the leader reads the
    trees itself when a sync ends, but a file left by a sync that was killed has only this to vouch for it, and a
    gate that passed after another gate wrote into a tracked file passed on other contents."""
    out_path = (os.environ.get(GATE_PASSES_OUT_ENV) or "").strip()
    if not out_path:
        return
    # Asked outside the lock (two git calls, most of a second): the mark only ever goes to False, so a reading taken
    # just before another pass is written is still a true one, and no gate waits on git to note its pass.
    touched = _GATE_PASSES_CLEAN["clean"] and _trees_touched()
    with _GATE_PASS_LOCK:
        if touched:
            _GATE_PASSES_CLEAN["clean"] = False
        _GATE_PASSES_NEW[key] = {"at": _utc_now().strftime("%Y-%m-%dT%H:%M:%SZ"), "secs": round(float(secs), 1)}
        tmp = f"{out_path}.tmp-{os.getpid()}"
        try:
            with open(tmp, "w", encoding="utf-8", newline="\n") as fh:
                json.dump({"v": GATE_PASSES_V, "clean": _GATE_PASSES_CLEAN["clean"], "gates": _GATE_PASSES_NEW}, fh,
                          ensure_ascii=False, indent=1, sort_keys=True)
                fh.write("\n")
            os.replace(tmp, out_path)
        except OSError:
            try:
                os.unlink(tmp)
            except OSError:
                pass


def _reset_gate_passes() -> None:
    """Start of a sync (and the tests): what an earlier run in this process read or wrote is forgotten."""
    global _GATE_PASSES_KEPT
    with _GATE_PASS_LOCK:
        _GATE_PASSES_KEPT = None
        _GATE_PASSES_NEW.clear()
        _GATE_PASSES_CLEAN["clean"] = True


def _exec_gate(repo: str, rel: str, interp: str, timeout_s: int, skip_hint: str, show_warnings: bool = False, extra_env: dict[str, str] | None = None,
               args: tuple[str, ...] = (), *, keep_pass: bool = False, lane_pool: BL.BrowserLanePool | None = None,
               edge_pool: EP.EdgePool | None = None) -> dict:
    gate_id = f"{repo}/{rel}"
    roots = {"isabi-app": APP_SRC_ROOT, "isabi": ISABI_ROOT}
    script = os.path.join(roots[repo], *rel.split("/"))
    if not os.path.isfile(script):
        return {"ok": True, "rc": 0, "gate": gate_id, "secs": 0.0, "skipped": True,
                "stdout_lines": [f"SKIP: release gate {repo}/{rel} is not in this tree"], "stderr_lines": []}
    aside = gates_set_aside.load().get(gate_id)
    if aside:
        # Fails on unchanged main and is one of the few gates that may wait (build/gates_set_aside.py): not run, said so.
        return {"ok": True, "rc": 0, "gate": gate_id, "secs": 0.0, "skipped": True, "set_aside": True,
                "stdout_lines": [f"SET ASIDE: release gate {repo}/{rel} is not run: it fails on unchanged main since "
                                 f"{aside['since']} ({aside['why'] or 'no note'}); it is run again by {aside['until']} at the latest"],
                "stderr_lines": []}
    has_gate_filter = bool(extra_env and (extra_env.get("ISABI_GATE_INDUSTRIES") or extra_env.get("ISABI_GATE_VIEWS")))
    has_fast_verify = any(str(a).startswith("--fast-verify") for a in args)
    eff_keep_pass = bool(keep_pass and not has_gate_filter and not has_fast_verify)
    pass_key = gate_pass_key(repo, rel, args)
    kept = _kept_gate_passes().get(pass_key) if eff_keep_pass else None
    if kept:
        return {"ok": True, "rc": 0, "gate": gate_id, "secs": 0.0, "skipped": True, "kept": True,
                "stdout_lines": [f"KEPT: release gate {pass_key} passed on these same trees at {kept['at']} "
                                 f"({kept['secs']:.1f}s then): not run again"],
                "stderr_lines": []}
    env = dict(os.environ)
    if interp == "python":
        exe = sys.executable
    else:
        rt = _node_runtime()
        if rt is None:
            return {
                "ok": False,
                "rc": 1,
                "gate": gate_id,
                "secs": 0.0,
                "skipped": False,
                "stdout_lines": [],
                "no_retry": True,
                "stderr_lines": [
                    f"ERROR: release gate {repo}/{rel} needs Node.js, and none was found (PATH, ~/.local/node, "
                    f"Program Files, VS Code). Install Node 22.5+ or pass {skip_hint} for this run."
                ],
            }
        exe, env = rt
    env["ISABI_ROOT"] = ISABI_ROOT
    env["ISABI_APP_SRC"] = APP_SRC_ROOT
    # Never inherit stale industry/view filter vars from a parent shell into shadow, off, or unit runs.
    env.pop("ISABI_GATE_INDUSTRIES", None)
    env.pop("ISABI_GATE_VIEWS", None)
    # The two files of kept gate passes are this run's alone: a gate that itself imports sync_app.py (the tooling's own
    # checks run gates with stand-in names) must never read them, let alone write its stand-ins into them.
    env.pop(GATE_PASSES_IN_ENV, None)
    env.pop(GATE_PASSES_OUT_ENV, None)
    if extra_env:
        env.update(extra_env)
    if rel == "build/verify_public_names.py":
        env["ISABI_NAMES_REQUIRE_REPO"] = "1"
    t0 = time.monotonic()
    queued = 0.0
    lane_cm = lane_pool.checkout() if (lane_pool is not None and interp != "python") else contextlib.nullcontext({})
    # A light browser gate's Edge from the warm pool (build/_edge_pool.py): the shim and its lease, or {} (its own Edge).
    edge_cm = edge_pool.checkout(script) if (edge_pool is not None and interp != "python") else contextlib.nullcontext({})
    pool_note = ("  (this run's Edge was a context of the warm Edge pool, build/_edge_pool.py: ISABI_EDGE_POOL=off starts "
                 "the gate's own Edge)")
    with lane_cm as lane_env, edge_cm as edge_env:
        run_env = {**env, **(lane_env or {}), **(edge_env or {})} if (lane_env or edge_env) else env
        if subprocess.run is _ORIG_SUBPROCESS_RUN:
            # The gate's own clock: time its processes queue for this PC's browser moves the limit on (_gate_clock.py).
            run = GC.run_gate_process([exe, script, *args], cwd=roots[repo], env=run_env, timeout_s=timeout_s)
            queued = run.queued_s
            if run.timed_out:
                served = bool(getattr(edge_env, "served", False))
                errs = [f"ERROR: release gate {repo}/{rel} did not finish within {timeout_s} s; sync stopped."]
                if run.queued_s >= 1:
                    errs.append(f"  It also queued {run.queued_s:.0f} s for this PC's browser, which does not count up to "
                                f"{GC.slot_wait_max_s()} s ({GC.WAIT_MAX_ENV}); {run.credited_s:.0f} s of it was added.")
                if interp != "python":
                    errs.append(f"  Time queued for this PC's browser slot is not counted (build/_gate_clock.py): the gate "
                                f"itself ran past its limit. Run sync_app.py again, or allow longer for this run: set "
                                f"{GATE_TIMEOUT_ENV}=1800 (release_batch.py lead does).")
                if served:
                    errs.append(pool_note)
                # Never a second run: one that queues again could hold the release lock another 45 min (red-team).
                return {"ok": False, "rc": 1, "gate": gate_id, "secs": run.elapsed_s, "waited_secs": round(queued, 2),
                        "skipped": False, "no_retry": True, "timed_out": True, "stdout_lines": [], "stderr_lines": errs,
                        **({"edge_pooled": True} if served else {})}
            chk = subprocess.CompletedProcess(run.args, run.returncode, run.stdout, run.stderr)
        else:
            # A stand-in subprocess.run (the tooling's own checks): the call they expect, with the plain limit.
            try:
                chk = subprocess.run([exe, script, *args], capture_output=True, text=True, encoding="utf-8", errors="replace",
                                     cwd=roots[repo], env=run_env, timeout=timeout_s, stdin=subprocess.DEVNULL)
            except subprocess.TimeoutExpired:
                elapsed = round(max(0.0, time.monotonic() - t0), 2)
                errs = [f"ERROR: release gate {repo}/{rel} did not finish within {timeout_s} s; sync stopped."]
                if interp != "python":
                    errs.append(f"  Time queued for this PC's browser slot is not counted (build/_gate_clock.py): the gate "
                                f"itself ran past its limit. Run sync_app.py again, or allow longer for this run: set "
                                f"{GATE_TIMEOUT_ENV}=1800 (release_batch.py lead does).")
                return {"ok": False, "rc": 1, "gate": gate_id, "secs": elapsed, "skipped": False,
                        "timed_out": True, "stdout_lines": [], "stderr_lines": errs}
    elapsed = round(max(0.0, time.monotonic() - t0), 2)
    served = bool(getattr(edge_env, "served", False))   # the pool gave this run an Edge (not only offered one)
    tail = (chk.stdout.strip().splitlines() or ["(no output)"])[-1]
    if chk.returncode != 0:
        errs = [f"ERROR: release gate {repo}/{rel} failed (exit {chk.returncode}, {elapsed:.1f}s) in sync_app.py!"]
        if served:
            errs.append(pool_note)
        # The heading above is the one line that names the failed gate (release_batch.py reads the newest
        # "ERROR: release gate ... failed" of a sync log). A gate that prints such a line of its own must not be read
        # in its place, so the gate's output is shown with that prefix lower-case.
        if chk.stdout:
            errs.append(chk.stdout[-6000:].replace("ERROR: release gate", "error: release gate"))
        if chk.stderr:
            errs.append(chk.stderr[-3000:].replace("ERROR: release gate", "error: release gate"))
        # A gate whose own wait for the browser slot ran out (45 min, _browser_slot.mjs) failed on the queue, not on
        # the change: a second run would only queue again with the release lock held (red-team 2026-12-08).
        slot_gave_up = "waiting for browser-suite slot" in f"{chk.stdout or ''}{chk.stderr or ''}"
        return {"ok": False, "rc": chk.returncode or 1, "gate": gate_id, "secs": elapsed, "waited_secs": round(queued, 2),
                "skipped": False, "no_retry": slot_gave_up, "slot_gave_up": bool(slot_gave_up),
                "stdout_lines": [], "stderr_lines": errs, **({"edge_pooled": True} if served else {})}
    queued_note = f", {queued:.0f}s of it queued for the browser" if queued >= 1 else ""
    out_lines = [f"OK: release gate {repo}/{rel} ({elapsed:.1f}s{queued_note}): {tail}"]
    if show_warnings:
        for line in _warning_block(chk.stdout):
            out_lines.append(f"  {line}")
    if eff_keep_pass:
        _note_gate_pass(pass_key, round(max(0.0, elapsed - queued), 2))
    return {"ok": True, "rc": 0, "gate": gate_id, "secs": elapsed, "waited_secs": round(queued, 2), "skipped": False,
            "stdout_lines": out_lines, "stderr_lines": [], **({"edge_pooled": True} if served else {})}


# A release gate that fails is run once more before it stops the sync (owner 2026-12-01). Measured on the batches of
# 2026-12-01: verify_seat_preview_resume.mjs failed three sync runs in a row on three different checks (twice with its
# local test server giving no answer), and each failure threw away the 60 gates that had passed before it and 6 to 9
# minutes of the release lock. A gate that passes the second time is reported (a WARN with the end of the first run's
# output, "flakyGates" in the telemetry) and never counted against a change; one that fails both times stops the sync
# as before. Second runs go one at a time, but not alone: the other gates of a parallel tier keep running beside them.
GATE_RETRY_ENV = "ISABI_GATE_RETRIES"   # second runs a failed gate gets: 1 by default, 0 switches it off
GATE_RETRY_MAX_FIRST_S = 600            # allow normal 301-595s heavy browser gates their retry; true timeouts set no_retry
GATE_RETRY_MAX_FIRST_ENV = "ISABI_GATE_RETRY_MAX_FIRST_S"
GATE_RETRY_MIN_SECOND_S = 600           # the second run's own limit: this, or three times the first run if longer
GATE_RETRY_QUOTED_LINES = 5             # how much of the first run's output the WARN keeps
_GATE_RETRY_LOCK = threading.Lock()     # second runs go one at a time, also out of a parallel tier


def gate_retries() -> int:
    raw = (os.environ.get(GATE_RETRY_ENV) or "").strip()
    try:
        n = int(raw) if raw else 1
    except ValueError:
        n = 1
    return 1 if n >= 1 else 0


def gate_retry_max_first_s() -> float:
    raw = (os.environ.get(GATE_RETRY_MAX_FIRST_ENV) or "").strip()
    if raw:
        try:
            val = float(raw)
            if val > 0:
                return min(val, float(GATE_TIMEOUT_MAX_S))
        except ValueError:
            pass
    return float(GATE_RETRY_MAX_FIRST_S)


def _quote_first_run(first_lines: list[str]) -> tuple[str, list[str]]:
    """The first run's heading and the end of its output, safe to print: no line of it can be read as "ERROR: release
    gate ... failed" (release_batch.py _extract_failed_sync_gate takes the newest such line of a sync log for the gate
    that stopped it), whatever the gate itself printed."""
    def tame(text: str) -> str:
        return text.replace("ERROR:", "error:").rstrip()[:300]

    head = tame(first_lines[0].splitlines()[0]).replace("error: ", "", 1).strip() if first_lines else "no output"
    body = [ln for part in first_lines[1:] for ln in part.splitlines() if ln.strip()]
    return head, [tame(ln) for ln in body[-GATE_RETRY_QUOTED_LINES:]]


def _exec_gate_retrying(repo: str, rel: str, interp: str, timeout_s: int, skip_hint: str, show_warnings: bool = False,
                        extra_env: dict[str, str] | None = None, stop: threading.Event | None = None, *,
                        args: tuple[str, ...] = (), retry: bool = True, keep_pass: bool = False,
                        lane_pool: BL.BrowserLanePool | None = None, extra_retries: int = 0,
                        edge_pool: EP.EdgePool | None = None) -> dict:
    """_exec_gate, and retry on failure (`gate_retries()` + `extra_retries` for quarantined gates).
    `stop`: shared by the gates of one parallel tier. It is set as soon as one of them has failed for good, and a gate
    that finds it set gives its first result back: the sync is stopping, a second run could only hold the lock longer.
    `edge_pool`: the first run only. A second run starts its own Edge, as before the pool, and a first run the pool
    served gets its second run even past the 600 s rule; one that passes then is unsteady in the pool
    (edgePoolFlakyGates), kept out of flakyGates so flake_quarantine.py never quarantines a gate for it. So a gate
    that would get no second run (ISABI_GATE_RETRIES=0, a gate with arguments) gets no pool either. A run stopped at
    its time limit is never run twice (it would hold the release lock again); its error names the pool."""
    if not retry or args or gate_retries() <= 0:
        edge_pool = None
    res = _exec_gate(repo, rel, interp, timeout_s, skip_hint, show_warnings=show_warnings, extra_env=extra_env,
                     args=args, keep_pass=keep_pass, lane_pool=lane_pool, edge_pool=edge_pool)
    if res.get("ok") or res.get("skipped"):
        return res
    served_first = bool(res.get("edge_pooled"))
    first_secs = float(res.get("secs") or 0.0)
    first_waited = float(res.get("waited_secs") or 0.0)
    # The gate's own time: minutes queued for the browser are no sign of a slow gate (_gate_clock.py).
    first_work = max(0.0, first_secs - first_waited)

    def held_back(cur: dict) -> dict:
        # Failed once and not run again because the tier is stopping: marked, so that run_tier names the gate that
        # failed for good and not this one (it might have passed its second run).
        cur["stopped_early"] = True
        cur["stderr_lines"] = list(cur.get("stderr_lines") or []) + [
            f"  ({repo}/{rel} was not run a second time: another gate of this tier had failed for good)"
        ]
        return cur

    base_retries = gate_retries()
    allowed_retries = (base_retries + max(0, int(extra_retries))) if base_retries > 0 else 0
    if (not retry or args or res.get("no_retry") or allowed_retries <= 0
            or (first_work > gate_retry_max_first_s() and not served_first)):
        if stop is not None:
            stop.set()
        return res
    if stop is not None and stop.is_set():
        return held_back(res)
    first_lines = [str(x) for x in (res.get("stderr_lines") or []) if str(x).strip()]
    first_head, first_tail = _quote_first_run(first_lines)
    # A browser gate's second run keeps the whole limit (a run where the queue for the browser is not counted, see
    # _gate_clock.py, can still meet a PC that is slow for other reasons). A script gate gets 600 s, or three times
    # its first run's own time when that is longer.
    second_timeout = timeout_s if interp != "python" else int(min(timeout_s, max(GATE_RETRY_MIN_SECOND_S, 3 * first_work)))
    total_prior_secs = first_secs
    total_prior_waited = first_waited
    last = res
    for retry_idx in range(1, allowed_retries + 1):
        with _GATE_RETRY_LOCK:
            if stop is not None and stop.is_set():   # another gate failed for good while this one waited its turn
                return held_back(last)
            again = _exec_gate(repo, rel, interp, second_timeout, skip_hint, show_warnings=show_warnings, extra_env=extra_env,
                               args=args, keep_pass=keep_pass, lane_pool=lane_pool)
        again["retried"] = True
        again["first_secs"] = total_prior_secs
        again["first_waited_secs"] = total_prior_waited
        if again.get("ok"):
            pooled_note = []
            if served_first:   # unsteady in the pool: edgePoolFlakyGates, not flakyGates (_record_gate_res)
                again["edge_pool_first"] = True
                pooled_note = ["  (its first run was a context of the warm Edge pool, build/_edge_pool.py; the second "
                               "started its own Edge: if this repeats, set ISABI_EDGE_POOL=off and report it)"]
            else:
                again["flaky"] = True
            again["stdout_lines"] = [
                f"WARN: release gate {repo}/{rel} failed once and passed when run again (an unsteady gate, "
                "not a verdict on the change). Its first run:",
                f"  | {first_head}",
            ] + [f"  | {ln}" for ln in first_tail] + pooled_note + list(again.get("stdout_lines") or [])
            return again
        total_prior_secs += float(again.get("secs") or 0.0)
        total_prior_waited += float(again.get("waited_secs") or 0.0)
        last = again
        if again.get("no_retry") or again.get("timed_out") or retry_idx >= allowed_retries:
            break
    if stop is not None:
        stop.set()
    run_label = "second run" if allowed_retries == 1 else f"run {allowed_retries + 1}"
    last["stderr_lines"] = list(last.get("stderr_lines") or []) + [
        f"  ({run_label} of {repo}/{rel}; the first run: {first_head})"
    ]
    return last


def _record_gate_res(telemetry: dict | None, res: dict, observed_pass: dict[str, float] | None = None) -> None:
    if res.get("set_aside") and telemetry is not None:
        aside = telemetry.setdefault("setAsideGates", [])
        if str(res.get("gate") or "") not in aside:
            aside.append(str(res.get("gate") or ""))
    if res.get("kept") and telemetry is not None:
        kept = telemetry.setdefault("keptGates", [])
        if str(res.get("gate") or "") not in kept:
            kept.append(str(res.get("gate") or ""))
    if res.get("skipped"):
        return
    g = str(res.get("gate") or "")
    s = float(res.get("secs") or 0.0)
    if telemetry is not None and g:
        gs = telemetry.setdefault("gateSecs", {})
        gs[g] = round(float(gs.get(g, 0.0)) + s + float(res.get("first_secs") or 0.0), 2)
        if res.get("edge_pool_first"):   # failed in the pool, passed on its own Edge: not counted as an unsteady gate
            pooled = telemetry.setdefault("edgePoolFlakyGates", [])
            if g not in pooled:
                pooled.append(g)
        elif res.get("flaky"):
            flaky = telemetry.setdefault("flakyGates", [])
            if g not in flaky:
                flaky.append(g)
        if not res.get("ok"):
            telemetry["failedGate"] = g
            telemetry["failedGateRetried"] = bool(res.get("retried"))
            telemetry["failedGateRetryPassed"] = False
            if res.get("timed_out"):
                telemetry["failedGateTimedOut"] = True
            else:
                telemetry.pop("failedGateTimedOut", None)
        total_waited = float(res.get("waited_secs") or 0.0) + float(res.get("first_waited_secs") or 0.0)
        if total_waited >= 1.0:
            gq = telemetry.setdefault("gateQueuedSecs", {})
            gq[g] = round(float(gq.get(g, 0.0)) + total_waited, 2)
    if observed_pass is not None and res.get("ok") and g:
        # Slowest-first scheduling wants the gate's own time, not the minutes it queued for the browser.
        observed_pass[g] = round(max(0.0, s - float(res.get("waited_secs") or 0.0)), 2)


def _emit_gate_result(res: dict) -> None:
    for line in res.get("stdout_lines") or ():
        print(line)
    for line in res.get("stderr_lines") or ():
        print(line, file=sys.stderr)
    if not res.get("ok"):
        raise SystemExit(res.get("rc") or 1)


def _run_gate(
    repo: str,
    rel: str,
    interp: str,
    timeout_s: int,
    skip_hint: str,
    show_warnings: bool = False,
    extra_env: dict[str, str] | None = None,
    telemetry: dict | None = None,
    observed_pass: dict[str, float] | None = None,
    args: tuple[str, ...] = (),
    retry: bool = True,
    keep_pass: bool = False,
    extra_retries: int = 0,
    edge_pool: EP.EdgePool | None = None,
) -> dict:
    if retry and not args:
        res = _exec_gate_retrying(repo, rel, interp, timeout_s, skip_hint, show_warnings=show_warnings, extra_env=extra_env,
                                  keep_pass=keep_pass, extra_retries=extra_retries, edge_pool=edge_pool)
    else:   # a gate run with arguments of its own (the speed gate) is never run a second time: never in the Edge pool
        res = _exec_gate(repo, rel, interp, timeout_s, skip_hint, show_warnings=show_warnings, extra_env=extra_env, args=args,
                         keep_pass=keep_pass)
    _record_gate_res(telemetry, res, observed_pass)
    _emit_gate_result(res)
    return res


def browser_free_release_gates() -> list[tuple[str, str, str]]:
    """The RELEASE_GATES entries that open no browser (the "unit" tier of _gate_tier), in list order, the gates on the
    synced bundle left out (they read app/, which only a sync writes)."""
    return [g for g in RELEASE_GATES if (g[0], g[1]) not in set(POST_SYNC_ONLY_GATES) and _gate_tier(g[0], g[1]) == "unit"]


def run_release_gates(*, skip_release_gates: bool = False, sync_in_progress: bool = False, telemetry: dict | None = None,
                      passed: str = "", overlap_speed_gate: bool = False, _speed_done: list[bool] | None = None,
                      scoped_gates: set[tuple[str, str]] | None = None, browser_free_only: bool = False,
                      tier_plan: dict | None = None, speed_args: tuple[str, ...] | None = None) -> None:
    if passed:   # --gates-passed: said once by sync_command_app, with the reason
        return
    if skip_release_gates or os.environ.get("ISABI_SKIP_RELEASE_GATES") == "1":
        print("WARN: release gates skipped (--skip-release-gates / ISABI_SKIP_RELEASE_GATES=1)")
        return
    real_subproc = subprocess.run is _ORIG_SUBPROCESS_RUN
    _prio_env = os.environ.get("ISABI_BROWSER_SLOT_PRIORITY", "").strip().lower()
    if _prio_env in ("off", "0", "false", "no"):
        is_leader_sync = False
    elif _prio_env == "leader":
        is_leader_sync = True
    else:
        is_leader_sync = not real_subproc

    def _sample_host_concurrency() -> tuple[bool, bool, int | None, bool]:
        bat = BL.is_on_battery_power(probe_os=real_subproc) if (
            real_subproc or os.environ.get(BL.BATTERY_ENV)
        ) else False
        qh = BL.is_quiet_host_active(probe_disk=real_subproc) if (
            real_subproc or os.environ.get(BL.QUIET_HOST_ENV)
        ) else False
        ram = BL.probe_free_ram_mb(probe_os=real_subproc) if (
            real_subproc or os.environ.get(BL.FREE_RAM_MB_ENV)
        ) else None
        other_ldr = (
            False
            if is_leader_sync
            else (
                BL.is_leader_active_on_host(probe_disk=real_subproc)
                if (real_subproc or os.environ.get(BL.LEADER_ACTIVE_ENV))
                else False
            )
        )
        return bat, qh, ram, other_ldr

    full_env = (os.environ.get("ISABI_FULL_GATES") or "").strip().lower() in ("1", "true", "yes", "on")
    tiers_off = (os.environ.get("ISABI_TIERS") or "").strip().lower() in ("off", "0", "false")
    tier_active = (
        not full_env
        and not tiers_off
        and isinstance(tier_plan, dict)
        and tier_plan.get("mode") == "on"
        and not tier_plan.get("runAll")
    )
    eff_speed_args = tuple(speed_args) if (speed_args and not full_env and not tiers_off) else SPEED_GATE_ARGS
    # The tier plan's industry/view filters (ISABI_GATE_*) go to the browser tiers only, never to unit gates.
    tier_gate_env: dict[str, str] = {}
    if tier_active and isinstance(tier_plan.get("gateEnv"), dict):
        for k, v in tier_plan["gateEnv"].items():
            if isinstance(k, str) and isinstance(v, str) and v:
                tier_gate_env[k] = v
    timeout_s = gate_timeout_s()

    def _tier_env_extra(bat: bool, qh: bool, *, is_light: bool = False, with_tier: bool = True) -> dict[str, str] | None:
        extra = {"ISABI_SYNC_IN_PROGRESS": "1"} if sync_in_progress else {}
        if bat and not os.environ.get(BL.BATTERY_ENV):
            extra[BL.BATTERY_ENV] = "1"
        if qh and not os.environ.get(BL.QUIET_HOST_ENV):
            extra[BL.QUIET_HOST_ENV] = "1"
        if is_light and not os.environ.get("ISABI_LIGHT_SUITES_WAIT_MS"):
            extra["ISABI_LIGHT_SUITES_WAIT_MS"] = str(max(120, min(1200, int((timeout_s - 120) / 1.5))) * 1000)
        if with_tier:
            extra.update(tier_gate_env)
        return extra or None

    on_battery, quiet_host, free_ram_mb, other_leader_active = _sample_host_concurrency()
    unit_extra_arg: dict[str, str] | None = _tier_env_extra(on_battery, quiet_host, is_light=False, with_tier=False)
    gate_extra_arg: dict[str, str] | None = _tier_env_extra(on_battery, quiet_host, is_light=False)
    light_extra_arg: dict[str, str] | None = _tier_env_extra(on_battery, quiet_host, is_light=True)
    jobs = sync_gate_jobs()
    hints = load_gate_timing_hints()
    observed_pass: dict[str, float] = {}
    tiers: dict[str, list[tuple[str, str, str, tuple[str, ...], int, str, bool, bool]]] = {
        "unit": [],
        "light_browser": [],
        "slot": [],
    }
    # The two gates on the synced bundle also run here, before the copy, on the bundle as it stands: never kept, like
    # their runs after the copy (they read app/, which the trees key leaves out).
    bundle_gates = set(POST_SYNC_ONLY_GATES)
    selected_gates = RELEASE_GATES
    if scoped_gates is not None:
        selected_gates = [
            g for g in RELEASE_GATES
            if (g[0], g[1]) in scoped_gates
            or (g[0], g[1]) in bundle_gates
            or (g[0], g[1]) == ("isabi", "build/verify_pwa_ios_contract.py")
        ]
        print(f"Scoped fast-track: running {len(selected_gates)} of {len(RELEASE_GATES)} RELEASE_GATES + post-sync bundle gates.")
    elif tier_active and not browser_free_only:
        want_keys = set(tier_plan.get("selectedGates") or ()) | {f"{r}/{p}" for r, p in bundle_gates}
        selected_gates = [g for g in RELEASE_GATES if f"{g[0]}/{g[1]}" in want_keys]
        t_label = tier_plan.get("displayName") or tier_plan.get("releaseTier") or "tier"
        print(f"Tier plan ({t_label}): running {len(selected_gates)} of {len(RELEASE_GATES)} RELEASE_GATES + post-sync bundle gates.")
    if browser_free_only:   # --browser-free-gates (release_batch.py preflight): no browser, no bundle, no speed gate
        selected_gates = browser_free_release_gates()
        overlap_speed_gate = False
        print(f"Browser-free gates: running the {len(selected_gates)} of {len(RELEASE_GATES)} RELEASE_GATES that open no "
              "browser (the gates on the synced bundle and the browser gates run in the sync).", flush=True)
    quarantine_items: list[tuple[str, str, str, tuple[str, ...], int, str, bool, bool]] = []
    quarantined_map: dict[str, dict] = {}
    if real_subproc or bool((os.environ.get(FQ.QUARANTINE_LOG_ENV) or "").strip()):
        allowed_ids = {f"{r}/{p}" for r, p, _ in RELEASE_GATES}
        excluded_ids = {f"{SPEED_GATE[0]}/{SPEED_GATE[1]}"} | {f"{r}/{p}" for r, p in bundle_gates}
        quarantined_map = FQ.compute_quarantined_gates(allowed_gates=allowed_ids, excluded_gates=excluded_ids)
    for repo, rel, interp in selected_gates:
        item = (repo, rel, interp, (), timeout_s, "--skip-release-gates", False, True)
        if f"{repo}/{rel}" in quarantined_map:
            quarantine_items.append(item)
        else:
            tiers[_gate_tier(repo, rel)].append(item)

    speed_id = f"{SPEED_GATE[0]}/{SPEED_GATE[1]}"
    if overlap_speed_gate:
        print(f"Screen speed gate {SPEED_GATE[0]}/{SPEED_GATE[1]} {' '.join(eff_speed_args)} (the checks; returns at once when nothing on screen changed; "
              "nothing is timed: per-release timing was retired) ...", flush=True)
        tiers["slot"].append((*SPEED_GATE, eff_speed_args, SPEED_GATE_TIMEOUT_S, '--skip-speed-gate "<reason>"', True, False))
        if _speed_done is not None:
            _speed_done.append(True)

    def keeps(repo: str, rel: str) -> bool:
        return (repo, rel) not in bundle_gates

    def runnable_browser_scripts(items: list[tuple[str, str, str, tuple[str, ...], int, str, bool, bool]]) -> list[str]:
        """The node gates of `items` that will really run (in this tree, not set aside, not kept)."""
        roots = {"isabi-app": APP_SRC_ROOT, "isabi": ISABI_ROOT}
        aside_map = gates_set_aside.load()
        kept_map = _kept_gate_passes()
        out: list[str] = []
        for repo, rel, interp, item_args, _to, _hint, _warn, _retry in items:
            if interp == "python":
                continue
            script = os.path.join(roots[repo], *rel.split("/"))
            if not os.path.isfile(script):
                continue
            if f"{repo}/{rel}" in aside_map:
                continue
            # With tier filters on, browser gates get ISABI_GATE_* and _exec_gate ignores kept passes: they all run.
            if keeps(repo, rel) and not tier_gate_env and gate_pass_key(repo, rel, item_args) in kept_map:
                continue
            out.append(script)
        return out

    def count_runnable_browsers(items: list[tuple[str, str, str, tuple[str, ...], int, str, bool, bool]]) -> int:
        return len(runnable_browser_scripts(items))

    def run_tier(tier_name: str, items: list[tuple[str, str, str, tuple[str, ...], int, str, bool, bool]],
                 max_workers: int, *, use_browser_lanes: bool = False,
                 extra_retries: int = 0, extra_env_override: dict[str, str] | None = None,
                 edge_pool: EP.EdgePool | None = None) -> None:
        if not items:
            return
        tier_extra = (
            extra_env_override
            if extra_env_override is not None
            else (unit_extra_arg if tier_name == "unit" else (light_extra_arg if tier_name == "light_browser" else gate_extra_arg))
        )
        t_tier = time.monotonic()
        speed_res: dict | None = None
        try:
            if max_workers <= 1 or len(items) == 1:
                for repo, rel, interp, item_args, item_timeout, item_hint, item_warn, item_retry in items:
                    res = _run_gate(repo, rel, interp, item_timeout, item_hint, show_warnings=item_warn,
                                    extra_env=tier_extra, telemetry=telemetry, observed_pass=observed_pass,
                                    args=item_args, retry=item_retry, keep_pass=keeps(repo, rel),
                                    extra_retries=extra_retries, edge_pool=edge_pool)
                    if f"{repo}/{rel}" == speed_id and item_args == eff_speed_args:
                        speed_res = res
                return
            ordered = sorted(
                enumerate(items),
                key=lambda p: (0 if p[1][3] else 1, -hints.get(f"{p[1][0]}/{p[1][1]}", 0.0), p[0]),
            )
            tier_stop = threading.Event()   # one gate of the tier failed for good: the others skip their second run
            can_lanes = (
                use_browser_lanes
                and max_workers >= 2
                and count_runnable_browsers(items) >= 2
                and (subprocess.run is _ORIG_SUBPROCESS_RUN or os.environ.get(BL.BROWSER_LANES_FORCE_ENV) == "1")
            )
            # In a step that names a folder (release_batch.py _lead_exec), the lane holder's own wait for the browser
            # slot is written inside it too, so it moves the step's limit on like a gate's queue (_gate_clock.py).
            holder_env = {**os.environ, **(tier_extra or {})}
            step_dir = str(os.environ.get(GC.STEP_WAIT_DIR_ENV) or "").strip()
            holder_env.pop(GC.STEP_WAIT_DIR_ENV, None)
            if can_lanes and step_dir and os.path.isdir(step_dir):
                try:
                    holder_env[GC.WAIT_DIR_ENV] = tempfile.mkdtemp(prefix="isabi-lanes-wait-", dir=step_dir)
                except OSError:
                    pass
            lanes_cm = (
                BL.hold_browser_lanes(
                    APP_SRC_ROOT,
                    lanes=min(max_workers, 2),
                    label="sync_app.py (2 browser lanes)",
                    base_env=holder_env,
                    wait_ms=max(timeout_s, SPEED_GATE_TIMEOUT_S) * 1000,
                    node_runtime_fn=_node_runtime,
                )
                if can_lanes
                else contextlib.nullcontext(BL.BrowserLanePool(active=False))
            )
            try:
                with lanes_cm as lane_pool:
                    if telemetry is not None and getattr(lane_pool, "outer_waited_s", 0.0) >= 1.0:
                        telemetry["slotHolderQueuedSecs"] = round(
                            float(telemetry.get("slotHolderQueuedSecs") or 0.0) + float(lane_pool.outer_waited_s), 2
                        )
                    with concurrent.futures.ThreadPoolExecutor(max_workers=min(max_workers, len(items))) as pool:
                        fut_to_idx = {
                            pool.submit(_exec_gate_retrying, repo, rel, interp, item_timeout, item_hint, item_warn, tier_extra,
                                        tier_stop, args=item_args, retry=item_retry, keep_pass=keeps(repo, rel), lane_pool=lane_pool,
                                        extra_retries=extra_retries, edge_pool=edge_pool): idx
                            for idx, (repo, rel, interp, item_args, item_timeout, item_hint, item_warn, item_retry) in ordered
                        }
                        results: list[dict | None] = [None] * len(items)
                        failures: list[dict] = []
                        for fut in concurrent.futures.as_completed(fut_to_idx):
                            if fut.cancelled():
                                continue
                            idx = fut_to_idx[fut]
                            res = fut.result()
                            _record_gate_res(telemetry, res, observed_pass)
                            if items[idx][3] == eff_speed_args and f"{items[idx][0]}/{items[idx][1]}" == speed_id:
                                speed_res = res
                            if not res.get("ok"):
                                tier_stop.set()
                                for pending in fut_to_idx:
                                    pending.cancel()
                                failures.append(res)
                            results[idx] = res
                        if failures:
                            # The gates still running end quickly once the tier is stopping (they start no second run), so
                            # every failure is in hand here. Prefer an isolatable slot gate over SPEED_GATE when both fail,
                            # and prefer a gate that failed for good over one held back from its second run.
                            final = next(
                                (r for r in failures if not r.get("stopped_early") and r.get("gate") != speed_id),
                                next((r for r in failures if not r.get("stopped_early")), failures[0]),
                            )
                            if telemetry is not None:
                                telemetry["failedGate"] = str(final.get("gate") or "")
                                telemetry["failedGateRetried"] = bool(final.get("retried"))
                                telemetry["failedGateRetryPassed"] = False
                                if final.get("timed_out"):
                                    telemetry["failedGateTimedOut"] = True
                                else:
                                    telemetry.pop("failedGateTimedOut", None)
                            _emit_gate_result(final)
                        for res in results:
                            if res is not None:
                                _emit_gate_result(res)
            except BL.BrowserSlotError as exc:
                print(f"ERROR: browser slot failed in sync_app.py: {exc}", file=sys.stderr)
                raise SystemExit(1) from exc
        finally:
            if telemetry is not None:
                telemetry.setdefault("syncTiers", {})[tier_name] = round(max(0.0, time.monotonic() - t_tier), 1)
                if tier_name == "slot" and overlap_speed_gate and speed_res is not None:
                    telemetry["syncTiers"]["speed"] = round(float(speed_res.get("secs") or 0.0), 1)

    try:
        run_tier("unit", tiers["unit"], jobs)
        on_battery, quiet_host, free_ram_mb, other_leader_active = _sample_host_concurrency()
        light_workers = BL.light_browser_workers(
            jobs,
            on_battery=on_battery,
            quiet_host=quiet_host,
            leader=is_leader_sync,
            leader_active=other_leader_active,
            free_ram_mb=free_ram_mb,
            probe_os=False,
        )
        # Warm Edges for the light tier (build/_edge_pool.py): about one per light worker, started here, a fresh browser
        # context in one of them for each node gate that runs; ended when the tier ends. Not with a stand-in
        # subprocess.run (the tooling's own checks). Off: ISABI_EDGE_POOL=off.
        light_items = tiers["light_browser"]
        light_env = _tier_env_extra(on_battery, quiet_host, is_light=True)
        node_rt = _node_runtime() if (real_subproc and light_items) else None
        edge_pool_cm = (
            EP.open_pool(light_workers, runnable_browser_scripts(light_items), node_exe=node_rt[0] if node_rt else None,
                         leader=is_leader_sync, env_extra=light_env, log=lambda line: print(line, flush=True))
            if real_subproc and light_items
            else contextlib.nullcontext(None)
        )
        with edge_pool_cm as edge_pool:
            try:
                run_tier("light_browser", light_items, light_workers, extra_env_override=light_env, edge_pool=edge_pool)
            finally:
                if edge_pool is not None and telemetry is not None:
                    telemetry["edgePool"] = edge_pool.stats   # the same dict: final once the pool has closed
        on_battery, quiet_host, free_ram_mb, other_leader_active = _sample_host_concurrency()
        slot_workers = BL.browser_lanes(
            jobs,
            on_battery=on_battery,
            quiet_host=quiet_host,
            leader=is_leader_sync,
            leader_active=other_leader_active,
            free_ram_mb=free_ram_mb,
            probe_os=False,
        )
        run_tier("slot", tiers["slot"], slot_workers, use_browser_lanes=True,
                 extra_env_override=_tier_env_extra(on_battery, quiet_host, is_light=False))
        if quarantine_items:
            q_ids = [f"{r}/{p}" for r, p, *_ in quarantine_items]
            print(f"QUARANTINE: running {len(quarantine_items)} unsteady gate(s) serially in isolation (7d telemetry): {', '.join(q_ids)}", flush=True)
            if telemetry is not None:
                telemetry["quarantinedGates"] = q_ids
            q_extra = dict(_tier_env_extra(on_battery, quiet_host, is_light=True, with_tier=False) or {})
            q_extra["ISABI_QUARANTINE_GATE"] = "1"
            if not (os.environ.get("ISABI_TIMEOUT_SCALE") or "").strip():
                q_extra["ISABI_TIMEOUT_SCALE"] = "2"
            if not tier_gate_env:   # no tier filters (shadow, off, full): one serial run in list order, as before
                run_tier("quarantine", quarantine_items, 1, extra_retries=1, extra_env_override=q_extra)
            else:   # the tier's industry/view filters reach quarantined browser gates only, never unit gates
                q_unit_items = [it for it in quarantine_items if _gate_tier(it[0], it[1]) == "unit"]
                q_browser_items = [it for it in quarantine_items if _gate_tier(it[0], it[1]) != "unit"]
                q_unit_secs = 0.0
                if q_unit_items:
                    run_tier("quarantine", q_unit_items, 1, extra_retries=1, extra_env_override=q_extra)
                    if telemetry is not None:
                        q_unit_secs = float((telemetry.get("syncTiers") or {}).get("quarantine") or 0.0)
                if q_browser_items:
                    try:
                        run_tier("quarantine", q_browser_items, 1, extra_retries=1,
                                 extra_env_override={**q_extra, **tier_gate_env})
                    finally:   # syncTiers["quarantine"] is both halves' time, not the browser half's alone
                        if telemetry is not None and q_unit_secs:
                            st = telemetry.setdefault("syncTiers", {})
                            st["quarantine"] = round(q_unit_secs + float(st.get("quarantine") or 0.0), 1)
    finally:
        save_gate_timing_hints(observed_pass)


def run_speed_gate(*, skip_reason: str = "", telemetry: dict | None = None,
                   speed_args: tuple[str, ...] | None = None) -> None:
    repo, rel, interp = SPEED_GATE
    if skip_reason:
        print(f"WARN: screen speed gate {repo}/{rel} SKIPPED: {skip_reason}")
        return
    eff_args = tuple(speed_args) if speed_args else SPEED_GATE_ARGS
    print(f"Screen speed gate {repo}/{rel} {' '.join(eff_args)} (the checks; returns at once when nothing on screen changed; "
          "nothing is timed: per-release timing was retired) ...", flush=True)
    t_sp = time.monotonic()
    observed_sp: dict[str, float] = {}
    try:
        # The speed gate judges its own doubtful readings (it times a slow item again): it is never run a second time here.
        _run_gate(repo, rel, interp, SPEED_GATE_TIMEOUT_S, '--skip-speed-gate "<reason>"', show_warnings=True,
                  telemetry=telemetry, observed_pass=observed_sp, args=eff_args, retry=False, keep_pass=True)
    finally:
        if telemetry is not None:
            telemetry.setdefault("syncTiers", {})["speed"] = round(max(0.0, time.monotonic() - t_sp), 1)
        save_gate_timing_hints(observed_sp)


_SEED_HEX10_RE = re.compile(r"^[0-9a-f]{10}$")
_SEED_MANIFEST_KINDS = (
    ("core", "coreHash", "core", "apiCore", "seed_core.json"),
    ("records", "recordsHash", "records", "apiRecords", "seed_records.json"),
    ("industries", "industriesHash", "industries", "apiIndustries", "seed_industries.json"),
)
_DEMO_SEED_MANIFEST_KINDS = (
    ("core", "demoCoreHash", "demoCore", "seed_demo_core.json"),
    ("records", "demoRecordsHash", "demoRecords", "seed_demo_records.json"),
    ("industries", "demoIndustriesHash", "demoIndustries", "seed_demo_industries.json"),
)


def parse_seed_manifest_text(text: str, label: str = "seed_manifest.js") -> dict:
    marker = "__MFG_SEED_MANIFEST"
    pos = text.find(marker)
    if pos < 0:
        raise SystemExit(f"ERROR: {label} does not contain __MFG_SEED_MANIFEST")
    brace = text.find("{", pos + len(marker))
    if brace < 0:
        raise SystemExit(f"ERROR: {label} has no JSON object after __MFG_SEED_MANIFEST")
    try:
        parsed, _ = json.JSONDecoder().raw_decode(text[brace:])
    except json.JSONDecodeError as ex:
        raise SystemExit(f"ERROR: {label} contains invalid JSON in __MFG_SEED_MANIFEST ({ex})") from ex
    if not isinstance(parsed, dict):
        raise SystemExit(f"ERROR: {label} __MFG_SEED_MANIFEST must decode to a JSON object")
    return parsed


def _file_sha10(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        while True:
            chunk = fh.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()[:10]


def verify_seed_manifest_parity(
    app_src_root: str = APP_SRC_ROOT,
    isabi_root: str = ISABI_ROOT,
    *,
    check_git_origin: bool = True,
) -> dict:
    man_path = os.path.join(app_src_root, "js", "seed_manifest.js")
    if not os.path.isfile(man_path):
        raise SystemExit(f"ERROR: Missing js/seed_manifest.js in {app_src_root}")
    with open(man_path, "r", encoding="utf-8") as fh:
        manifest = parse_seed_manifest_text(fh.read(), man_path)

    js_dir = os.path.join(app_src_root, "js")
    for kind, hkey, url_key, api_key, fname in _SEED_MANIFEST_KINDS:
        h = str(manifest.get(hkey) or "")
        if not _SEED_HEX10_RE.fullmatch(h):
            raise SystemExit(f"ERROR: {man_path} invalid {hkey}={h!r} (expected 10-char lowercase hex)")
        for uk in (url_key, api_key):
            uval = str(manifest.get(uk) or "")
            if not uval.endswith(f"?d={h}"):
                raise SystemExit(f"ERROR: {man_path} {uk}={uval!r} must end with ?d={h} matching {hkey}")
        private_seed = os.path.join(js_dir, fname)
        if os.path.isfile(private_seed):
            got = _file_sha10(private_seed)
            if got != h:
                raise SystemExit(
                    f"ERROR: Local private seed {private_seed} ({got}) != {hkey} ({h}) in {man_path}; "
                    "run pack_seed_split.py / rebuild seeds before syncing."
                )

    for _dkind, dhkey, durl_key, dfname in _DEMO_SEED_MANIFEST_KINDS:
        dh = str(manifest.get(dhkey) or "")
        if not _SEED_HEX10_RE.fullmatch(dh):
            raise SystemExit(f"ERROR: {man_path} invalid {dhkey}={dh!r} (expected 10-char lowercase hex)")
        duval = str(manifest.get(durl_key) or "")
        if not duval.endswith(f"?d={dh}"):
            raise SystemExit(f"ERROR: {man_path} {durl_key}={duval!r} must end with ?d={dh} matching {dhkey}")
        demo_seed = os.path.join(js_dir, dfname)
        if not os.path.isfile(demo_seed):
            raise SystemExit(f"ERROR: Missing demo seed {demo_seed} referenced by {dhkey}={dh}")
        got_d = _file_sha10(demo_seed)
        if got_d != dh:
            raise SystemExit(
                f"ERROR: Demo seed {demo_seed} ({got_d}) != {dhkey} ({dh}) in {man_path}; rebuild demo seeds before syncing."
            )

    idx_path = os.path.join(app_src_root, "index.html")
    if os.path.isfile(idx_path):
        with open(idx_path, "r", encoding="utf-8") as fh:
            idx_txt = fh.read()
        core_h = str(manifest["coreHash"])
        for m_d in re.findall(r"js/seed_manifest\.js\?v=[0-9][0-9.]*(?:&amp;|&)d=([0-9a-fA-F]+)", idx_txt):
            if m_d != core_h:
                raise SystemExit(
                    f"ERROR: {idx_path} embeds seed_manifest.js?v=...&d={m_d} which disagrees with coreHash={core_h}"
                )

    if check_git_origin:
        chk = subprocess.run(
            ["git", "cat-file", "blob", "refs/remotes/origin/main:app/js/seed_manifest.js"],
            cwd=isabi_root,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
            timeout=15,
        )
        if chk.returncode == 0 and chk.stdout:
            try:
                orig_man = parse_seed_manifest_text(chk.stdout, "origin/main:app/js/seed_manifest.js")
            except SystemExit:
                orig_man = {}
            changed = [
                f"{kind} ({orig_man.get(hkey, '?')} -> {manifest[hkey]})"
                for kind, hkey, _, _, _ in _SEED_MANIFEST_KINDS
                if orig_man.get(hkey) != manifest[hkey]
            ]
            if changed:
                print(
                    "NOTICE: Private seed hash(es) changed vs origin/main "
                    f"({', '.join(changed)}); `deploy_cloudflare.py --pages-only` auto-uploads local matching "
                    "seeds to R2 (or pre-stage via `--stage-r2-seeds` / `release_data_only.py r2`)."
                )

    return manifest


MAX_MIN_SHELL_LAG = 15
_PLAIN_SHELL_VER_RE = re.compile(r"^\d{1,4}(?:\.\d{1,6}){0,3}$")
_READ_SHELL_HISTORY = [True]   # print_dry_run_plan turns it off: a dry run starts no git process
MIN_SHELL_KEPT_ENV = "ISABI_MIN_SHELL_KEPT"   # "<floor>@<shell>" set by release_batch.py lead / preflight only


def verify_min_sync_shell_parity(
    sw_ver: str,
    app_src_root: str = APP_SRC_ROOT,
    isabi_root: str = ISABI_ROOT,
    *,
    max_lag: int = MAX_MIN_SHELL_LAG,
    history: list[str] | None = None,
    read_history: bool | None = None,
) -> str:
    """Assert d1_store.js and server.py match MIN_SYNC_SHELL_VER, js/app.js MIN_SYNC_SHELL_FALLBACK <= MIN_SYNC_SHELL_VER,
    and MIN_SYNC_SHELL_VER stays within max_lag releases of sw_ver. Releases are counted in shipped versions (the
    shell versions on isabi origin/main, build/shell_versions.py), so the floor may sit on an older MAJOR.MINOR line
    (19.6.520 under 19.7.0). `history` gives those versions directly (the gate's own cases); otherwise they are read
    from `isabi_root` only when the patch numbers cannot settle it, and never when `read_history` is False (--dry).
    When the releases across a line cannot be counted the floor is not judged: a NOTE says so."""
    if not _PLAIN_SHELL_VER_RE.fullmatch(str(sw_ver or "").strip()):
        raise SystemExit(f"ERROR: Invalid sw.js shell version {sw_ver!r} for MIN_SYNC_SHELL_VER parity check")
    d1_path = os.path.join(isabi_root, "functions", "_lib", "d1_store.js")
    srv_path = os.path.join(app_src_root, "server.py")
    app_js_path = os.path.join(app_src_root, "js", "app.js")
    if not os.path.isfile(d1_path):
        raise SystemExit(f"ERROR: Missing {d1_path} for MIN_SYNC_SHELL_VER parity check")
    if not os.path.isfile(srv_path):
        raise SystemExit(f"ERROR: Missing {srv_path} for MIN_SYNC_SHELL_VER parity check")
    if not os.path.isfile(app_js_path):
        raise SystemExit(f"ERROR: Missing {app_js_path} for MIN_SYNC_SHELL_FALLBACK parity check")
    with open(d1_path, "r", encoding="utf-8") as fh:
        m_d1 = re.search(r"export\s+const\s+MIN_SYNC_SHELL_VER\s*=\s*['\"]([^'\"]+)['\"]", fh.read())
    with open(srv_path, "r", encoding="utf-8") as fh:
        m_srv = re.search(r"^MIN_SYNC_SHELL_VER\s*=\s*['\"]([^'\"]+)['\"]", fh.read(), re.M)
    with open(app_js_path, "r", encoding="utf-8") as fh:
        m_app = re.search(r"\bMIN_SYNC_SHELL_FALLBACK\s*=\s*['\"]([^'\"]+)['\"]", fh.read())
    if not m_d1:
        raise SystemExit(f"ERROR: Could not parse MIN_SYNC_SHELL_VER in {d1_path}")
    if not m_srv:
        raise SystemExit(f"ERROR: Could not parse MIN_SYNC_SHELL_VER in {srv_path}")
    if not m_app:
        raise SystemExit(f"ERROR: Could not parse MIN_SYNC_SHELL_FALLBACK in {app_js_path}")
    d1_ver = m_d1.group(1).strip()
    srv_ver = m_srv.group(1).strip()
    app_fb_ver = m_app.group(1).strip()
    for lbl, val in (("d1_store.js", d1_ver), ("server.py", srv_ver), ("js/app.js MIN_SYNC_SHELL_FALLBACK", app_fb_ver)):
        if not _PLAIN_SHELL_VER_RE.fullmatch(val):
            raise SystemExit(f"ERROR: Invalid MIN_SYNC_SHELL_VER={val!r} in {lbl}")
    if d1_ver != srv_ver:
        raise SystemExit(
            f"ERROR: MIN_SYNC_SHELL_VER parity mismatch: d1_store.js={d1_ver} vs server.py={srv_ver}"
        )
    fl_parts = [int(x) for x in d1_ver.split(".")]
    fb_parts = [int(x) for x in app_fb_ver.split(".")]
    if len(fb_parts) < 3:
        raise SystemExit(
            f"ERROR: js/app.js MIN_SYNC_SHELL_FALLBACK={app_fb_ver} is not a 3-part MAJOR.MINOR.PATCH version"
        )
    # Any line below the floor is fine since levels (owner 2026-12-06): the fallback stays put while the floor moves on.
    if tuple(fb_parts) > tuple(fl_parts):
        raise SystemExit(
            f"ERROR: js/app.js MIN_SYNC_SHELL_FALLBACK={app_fb_ver} exceeds MIN_SYNC_SHELL_VER={d1_ver}"
        )
    sw_parts = [int(x) for x in sw_ver.strip().split(".")]
    if len(sw_parts) < 3 or len(fl_parts) < 3:
        raise SystemExit(
            f"ERROR: Expected 3-part dotted versions for MIN_SYNC_SHELL_VER ({d1_ver}) and sw.js ({sw_ver})"
        )
    if tuple(fl_parts) > tuple(sw_parts):
        raise SystemExit(
            f"ERROR: MIN_SYNC_SHELL_VER={d1_ver} exceeds sw.js={sw_ver}"
        )
    if read_history is None:
        read_history = _READ_SHELL_HISTORY[0]
    if history is not None:
        hist_src = list(history)
    elif read_history:
        hist_src = lambda: SV.shipped_versions(isabi_root, "origin/main")  # noqa: E731  (read only when needed)
    else:
        hist_src = None
    win = SV.min_shell_window(d1_ver, sw_ver.strip(), hist_src, max_lag=max_lag)
    if win.get("advance") and os.environ.get(MIN_SHELL_KEPT_ENV, "").strip() == f"{d1_ver}@{sw_ver.strip()}":
        # The release that built this bundle could not count these releases and kept the floor (release_batch.py
        # _ensure_min_sync_shell_window): a floor left behind is never a reason to stop that release.
        print(f"NOTE: MIN_SYNC_SHELL_VER={d1_ver} lags {win['lag']} releases behind sw.js={sw_ver} (max {max_lag}), but "
              f"the release kept it ({MIN_SHELL_KEPT_ENV}): the next release advances it")
    elif win.get("advance"):
        raise SystemExit(
            f"ERROR: MIN_SYNC_SHELL_VER={d1_ver} lags {win['lag']} releases behind sw.js={sw_ver} (max {max_lag}, counted in "
            f"{win.get('how') or 'releases'}); advance MIN_SYNC_SHELL_VER"
        )
    if win.get("note"):
        print(f"NOTE: MIN_SYNC_SHELL_VER={d1_ver} not judged against sw.js={sw_ver}: {win['note']}")
    return d1_ver


def verify_shell_version_parity() -> str:
    sw_path = os.path.join(APP_SRC_ROOT, "sw.js")
    idx_path = os.path.join(APP_SRC_ROOT, "index.html")
    man_path = os.path.join(APP_SRC_ROOT, "manifest.json")
    with open(sw_path, "r", encoding="utf-8") as f:
        sw_txt = f.read()
    with open(idx_path, "r", encoding="utf-8") as f:
        idx_txt = f.read()
    with open(man_path, "r", encoding="utf-8") as f:
        man_txt = f.read()

    m_cache = re.search(r"SHELL_CACHE\s*=\s*['\"]isabi-mfg-v([^'\"]+)['\"]", sw_txt)
    if not m_cache:
        raise SystemExit("ERROR: Could not parse SHELL_CACHE version in sw.js")
    ver = m_cache.group(1)

    m_html_ver = re.search(r"__MFG_SHELL_VER\s*=\s*['\"]([^'\"]+)['\"]", idx_txt)
    if not m_html_ver or m_html_ver.group(1) != ver:
        raise SystemExit(
            f"ERROR: Version mismatch: sw.js SHELL_CACHE={ver} vs index.html __MFG_SHELL_VER={m_html_ver.group(1) if m_html_ver else 'MISSING'}"
        )

    for label, txt in [("sw.js", sw_txt), ("index.html", idx_txt), ("manifest.json", man_txt)]:
        q_vers = set(re.findall(r"\?v=([0-9]+\.[0-9]+\.[0-9]+)", txt))
        if q_vers != {ver}:
            raise SystemExit(f"ERROR: ?v= query string mismatch in {label}: found {sorted(q_vers)}, expected {[ver]}")

    verify_min_sync_shell_parity(ver)
    return ver


DEPLOYED_SHELL_JS = os.path.join(ISABI_ROOT, "functions", "_lib", "deployed_shell.js")
_DEPLOYED_SHELL_RE = re.compile(r"export const DEPLOYED_SHELL_VER = '([0-9.]+)';")


def render_deployed_shell_js(ver: str) -> str:
    return (
        "// The Command Center shell version this deploy serves (SHELL_CACHE in app/sw.js). Written by build/sync_app.py in\n"
        "// the same pass that copies app/sw.js, and checked again by build/stage_pages_bundle.py before every deploy.\n"
        "// It is the ceiling for the store's minShellVer (holdMinShellVer in d1_store.js). Do not edit by hand.\n"
        f"export const DEPLOYED_SHELL_VER = '{ver}';\n"
    )


def write_deployed_shell_ver(ver: str) -> bool:
    """Keeps functions/_lib/deployed_shell.js equal to the shell just copied into app/ (the Edge caps the store's
    minShellVer at it). Returns True when the file changed."""
    if not re.fullmatch(r"\d{1,4}(?:\.\d{1,6}){0,3}", ver):
        raise SystemExit(f"ERROR: shell version {ver!r} is not a plain dotted version; deployed_shell.js not written")
    want = render_deployed_shell_js(ver)
    try:
        with open(DEPLOYED_SHELL_JS, "r", encoding="utf-8") as f:
            if f.read() == want:
                return False
    except FileNotFoundError:
        pass
    with open(DEPLOYED_SHELL_JS, "w", encoding="utf-8", newline="\n") as f:
        f.write(want)
    return True


def rederive_deployed_shell_ver(app_out: str | None = None) -> tuple[str, bool]:
    """Rewrites deployed_shell.js from the sw.js already in app/ (not the source being synced). Returns the version
    found ('' when app/sw.js is missing or unreadable) and whether the file changed."""
    try:
        with open(os.path.join(app_out or APP_OUT, "sw.js"), "r", encoding="utf-8") as f:
            m = re.search(r"SHELL_CACHE\s*=\s*['\"]isabi-mfg-v([0-9.]+)['\"]", f.read())
    except FileNotFoundError:
        return "", False
    if not m:
        return "", False
    return m.group(1), write_deployed_shell_ver(m.group(1))


_SCOPED_GATE_RE = re.compile(r"^(isabi|isabi-app)/(build/[A-Za-z0-9_./-]+\.(?:py|mjs|cjs|js))$")


def _parse_scoped_gate_arg(text: str) -> str:
    norm = (text or "").strip().replace("\\", "/")
    m = _SCOPED_GATE_RE.fullmatch(norm)
    if not m or ".." in norm:
        raise argparse.ArgumentTypeError(
            f"invalid --scoped-gate {text!r}: expected 'isabi/build/verify_...' or 'isabi-app/build/verify_...'"
        )
    return norm


def _parse_scoped_gate_set(items: list[str] | tuple[str, ...]) -> set[tuple[str, str]]:
    out: set[tuple[str, str]] = set()
    for item in items or ():
        norm = _parse_scoped_gate_arg(str(item))
        repo_k, _, rel_k = norm.partition("/")
        out.add((repo_k, rel_k))
    return out


def _resolve_tier_plan(tier_plan: dict | str | None) -> dict | None:
    if tier_plan is None or tier_plan == "":
        return None
    if isinstance(tier_plan, dict):
        return tier_plan
    if isinstance(tier_plan, str):
        try:
            with open(tier_plan, "r", encoding="utf-8") as fh:
                doc = json.load(fh)
        except (OSError, ValueError) as exc:
            raise SystemExit(f"ERROR: unreadable --tier-plan {tier_plan!r}: {exc}") from exc
        if not isinstance(doc, dict):
            raise SystemExit(f"ERROR: invalid --tier-plan {tier_plan!r}: expected JSON object")
        return doc
    return None


def _speed_args_for_tier_plan(plan: dict | None) -> tuple[str, ...]:
    """Always the checks only (SPEED_GATE_ARGS). Until 2026-12-18 a narrow tier plan with speedMode "fast-verify" ran
    `--fast-verify=<view>@<scope>`, which also failed a release on a millisecond budget; per-release timing was retired
    (theo docs/pwa-periodic-performance.md, Wave 1), so a plan an older release_tiers.py wrote gets the checks too."""
    return SPEED_GATE_ARGS


def sync_command_app(*, skip_release_gates: bool = False, skip_i18n_audit: bool = False, skip_speed_gate: str = "",
                     gates_passed: str = "", scoped_fast_track: str = "",
                     scoped_gates: list[str] | tuple[str, ...] = (),
                     tier_plan: dict | str | None = None) -> int:
    """`gates_passed` (release_batch.py lead, never typed by hand): RELEASE_GATES and the speed gate already passed
    on exactly these two trees, so they are not run again. Unlike --skip-release-gates it leaves the two gates that
    read the bundle this run writes (verify_deployed_shell.py, verify_min_shell_parity.py) running after the copy,
    whatever ISABI_SKIP_RELEASE_GATES says: what is deployed from this checkout is always checked here."""
    if not os.path.isdir(APP_SRC_ROOT):
        print(f"WARN: {APP_SRC_ROOT} not found, skipping app/ sync.")
        return 0

    ver = verify_shell_version_parity()
    print(f"OK: Shell version parity verified (v{ver} across sw.js, index.html, manifest.json)")
    man = verify_seed_manifest_parity(APP_SRC_ROOT, ISABI_ROOT, check_git_origin=True)
    print(f"OK: Seed manifest parity verified (core={man['coreHash']} records={man['recordsHash']} industries={man['industriesHash']})")

    resolved_tier_plan = _resolve_tier_plan(tier_plan)
    tier_speed_args = _speed_args_for_tier_plan(resolved_tier_plan)
    scoped_reason = (scoped_fast_track or "").strip()
    scoped_set = _parse_scoped_gate_set(scoped_gates) if scoped_reason else None
    eff_skip_speed = skip_speed_gate or (
        f"scoped fast-track ({scoped_reason}); idle full sweep active" if scoped_reason else ""
    )

    telemetry: dict = {"syncTiers": {}, "gateSecs": {}}
    if scoped_reason:
        telemetry["releaseScope"] = "scoped"
    if isinstance(resolved_tier_plan, dict) and resolved_tier_plan.get("releaseTier"):
        telemetry["releaseTier"] = str(resolved_tier_plan["releaseTier"])
    _reset_gate_passes()
    try:
        audit_script = os.path.join(APP_SRC_ROOT, "build", "audit_i18n.py")
        if os.path.isfile(audit_script) and not skip_i18n_audit and os.environ.get("ISABI_SKIP_I18N_AUDIT") != "1":
            t_i18n = time.monotonic()
            chk = subprocess.run([sys.executable, audit_script], capture_output=True, text=True, encoding="utf-8")
            telemetry["syncTiers"]["i18n"] = round(max(0.0, time.monotonic() - t_i18n), 1)
            if chk.returncode != 0:
                telemetry["failedGate"] = "isabi-app/build/audit_i18n.py"
                telemetry["failedGateRetried"] = False
                telemetry["failedGateRetryPassed"] = False
                print("ERROR: Command Center i18n gate failed in sync_app.py!", file=sys.stderr)
                if chk.stdout:
                    print(chk.stdout, file=sys.stderr)
                if chk.stderr:
                    print(chk.stderr, file=sys.stderr)
                raise SystemExit(chk.returncode)
            if chk.stdout.strip():
                print(chk.stdout.strip())

        # deployed_shell.js is derived from app/sw.js: re-derive it from the shell this tree holds now, so a sync that
        # stopped after copying sw.js (or a merged peer shell bump) never leaves the gates below failing for good.
        cur_ver, cur_changed = rederive_deployed_shell_ver()
        if cur_changed:
            print(f"OK: functions/_lib/deployed_shell.js re-derived from the current app/sw.js (v{cur_ver})")

        if gates_passed:
            print(f"NOTE: release gates and the speed gate are not run again ({gates_passed}); the gates on the synced "
                  "bundle run after the copy.")
        speed_done: list[bool] = []
        run_release_gates(
            skip_release_gates=skip_release_gates,
            sync_in_progress=True,
            telemetry=telemetry,
            passed=gates_passed,
            overlap_speed_gate=not (eff_skip_speed or gates_passed),
            _speed_done=speed_done,
            scoped_gates=scoped_set,
            tier_plan=resolved_tier_plan,
            speed_args=tier_speed_args,
        )
        if not speed_done:
            run_speed_gate(skip_reason=eff_skip_speed or gates_passed, telemetry=telemetry, speed_args=tier_speed_args)

        os.makedirs(APP_OUT, exist_ok=True)
        copied = 0

        for fname in TOP_FILES:
            src = os.path.join(APP_SRC_ROOT, fname)
            if os.path.isfile(src):
                shutil.copyfile(src, os.path.join(APP_OUT, fname))
                copied += 1
        # Straight after sw.js is copied, so nothing below can leave the two out of step.
        changed = write_deployed_shell_ver(ver)
        print(f"OK: functions/_lib/deployed_shell.js {'set to' if changed else 'already at'} v{ver} (minShellVer ceiling)")

        esbuild_bin = find_esbuild_binary()
        js_minify_jobs: list[tuple[str, str, str]] = []
        css_minify_jobs: list[tuple[str, str, str]] = []
        i18n_split_job: tuple[str, str] | None = None
        asset_map: dict[str, str] = {}
        active_hashed_paths: set[str] = set()

        for dname in SUB_DIRS:
            src_dir = os.path.join(APP_SRC_ROOT, dname)
            dst_dir = os.path.join(APP_OUT, dname)
            if not os.path.isdir(src_dir):
                continue
            for root, _, files in os.walk(src_dir):
                rel = os.path.relpath(root, src_dir)
                target_root = dst_dir if rel == "." else os.path.join(dst_dir, rel)
                os.makedirs(target_root, exist_ok=True)
                for f in files:
                    if dname == "js" and rel == "." and f in EXCLUDED_JS_FILES:
                        stale_dst = os.path.join(target_root, f)
                        if os.path.exists(stale_dst):
                            os.remove(stale_dst)
                        continue
                    src_file = os.path.join(root, f)
                    dst_file = os.path.join(target_root, f)
                    if dname == "js" and f.endswith(".js") and not (rel == "." and f in RAW_JS_FILES):
                        if rel == "." and HASHED_ASSET_RE.match(f):
                            continue
                        rel_posix = os.path.relpath(src_file, APP_SRC_ROOT).replace("\\", "/")
                        if rel == "." and f == "i18n.js":
                            i18n_split_job = (src_file, target_root)
                        else:
                            js_minify_jobs.append((rel_posix, src_file, dst_file))
                        continue
                    if dname == "css" and rel == "." and f.endswith(".css"):
                        if HASHED_ASSET_RE.match(f):
                            continue
                        rel_posix = os.path.relpath(src_file, APP_SRC_ROOT).replace("\\", "/")
                        css_minify_jobs.append((rel_posix, src_file, dst_file))
                        continue
                    shutil.copyfile(src_file, dst_file)
                    copied += 1

        def _build_one_js(job: tuple[str, str, str]) -> tuple[int, str | None, bytes | None]:
            rel_posix, src_file, dst_file = job
            with open(src_file, "rb") as fh:
                src_bytes = fh.read()
            hdr = expected_synced_js_header(rel_posix, src_bytes)
            body = minify_js_bytes(src_bytes, esbuild_bin=esbuild_bin)
            final_bytes = hdr + body
            with open(dst_file, "wb") as fh:
                fh.write(final_bytes)
            top_rel = rel_posix if "/" in rel_posix and rel_posix.count("/") == 1 else None
            return 1, top_rel, final_bytes

        def _build_one_css(job: tuple[str, str, str]) -> tuple[int, str, bytes]:
            rel_posix, src_file, dst_file = job
            with open(src_file, "rb") as fh:
                src_bytes = fh.read()
            hdr = expected_synced_css_header(rel_posix, src_bytes)
            body = minify_css_bytes(src_bytes, esbuild_bin=esbuild_bin)
            final_bytes = hdr + body
            with open(dst_file, "wb") as fh:
                fh.write(final_bytes)
            return 1, rel_posix, final_bytes

        def _register_hashed(rel_posix: str | None, final_bytes: bytes | None) -> int:
            if not rel_posix or final_bytes is None:
                return 0
            hashed_rel = hashed_asset_rel_for_canonical(rel_posix, final_bytes)
            hashed_dst = os.path.join(APP_OUT, *hashed_rel.split("/"))
            with open(hashed_dst, "wb") as fh:
                fh.write(final_bytes)
            asset_map[rel_posix] = "./" + hashed_rel
            active_hashed_paths.add(os.path.normcase(os.path.abspath(hashed_dst)))
            return 1

        if js_minify_jobs:
            workers = max(1, min(4, len(js_minify_jobs), os.cpu_count() or 2))
            if workers == 1:
                for job in js_minify_jobs:
                    n_done, r_p, fb = _build_one_js(job)
                    copied += n_done + _register_hashed(r_p, fb)
            else:
                with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
                    for n_done, r_p, fb in pool.map(_build_one_js, js_minify_jobs):
                        copied += n_done + _register_hashed(r_p, fb)

        if css_minify_jobs:
            workers = max(1, min(4, len(css_minify_jobs), os.cpu_count() or 2))
            if workers == 1:
                for job in css_minify_jobs:
                    n_done, r_p, fb = _build_one_css(job)
                    copied += n_done + _register_hashed(r_p, fb)
            else:
                with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
                    for n_done, r_p, fb in pool.map(_build_one_css, css_minify_jobs):
                        copied += n_done + _register_hashed(r_p, fb)

        if i18n_split_job is not None:
            i18n_src_file, i18n_dst_dir = i18n_split_job
            with open(i18n_src_file, "rb") as fh:
                i18n_src_bytes = fh.read()
            if has_splittable_i18n_dict(i18n_src_bytes):
                core_src, ar_bundle, fr_bundle = extract_i18n_split_sources(i18n_src_bytes)
                core_min = minify_js_bytes(core_src, esbuild_bin=esbuild_bin)
                for out_name, out_rel, out_body in (
                    ("i18n.js", "js/i18n.js", core_min),
                    ("i18n_ar.js", "js/i18n_ar.js", ar_bundle),
                    ("i18n_fr.js", "js/i18n_fr.js", fr_bundle),
                ):
                    hdr = expected_synced_js_header(out_rel, i18n_src_bytes, split_i18n=True)
                    final_bytes = hdr + out_body
                    with open(os.path.join(i18n_dst_dir, out_name), "wb") as fh:
                        fh.write(final_bytes)
                    copied += 1 + _register_hashed(out_rel, final_bytes)
            else:
                hdr = expected_synced_js_header("js/i18n.js", i18n_src_bytes, split_i18n=False)
                body = minify_js_bytes(i18n_src_bytes, esbuild_bin=esbuild_bin)
                final_bytes = hdr + body
                with open(os.path.join(i18n_dst_dir, "i18n.js"), "wb") as fh:
                    fh.write(final_bytes)
                copied += 1 + _register_hashed("js/i18n.js", final_bytes)
                for extra_loc in ("i18n_ar.js", "i18n_fr.js"):
                    stale_loc = os.path.join(i18n_dst_dir, extra_loc)
                    if os.path.exists(stale_loc):
                        os.remove(stale_loc)

        # Prune stale content-hashed JS/CSS files from prior sync passes
        for sub_name in ("js", "css"):
            sub_dir = os.path.join(APP_OUT, sub_name)
            if not os.path.isdir(sub_dir):
                continue
            for entry_name in os.listdir(sub_dir):
                if HASHED_ASSET_RE.match(entry_name):
                    cand_p = os.path.normcase(os.path.abspath(os.path.join(sub_dir, entry_name)))
                    if cand_p not in active_hashed_paths:
                        os.remove(os.path.join(sub_dir, entry_name))

        # Rewrite app/index.html and app/sw.js with deterministic content-hashed URLs & KNOWN_HASHED_ASSETS
        raw_idx_src = os.path.join(APP_SRC_ROOT, "index.html")
        if os.path.isfile(raw_idx_src):
            with open(raw_idx_src, "rb") as fh:
                raw_idx_bytes = fh.read()
            with open(os.path.join(APP_OUT, "index.html"), "wb") as fh:
                fh.write(rewrite_synced_index_html(raw_idx_bytes, asset_map))
        raw_sw_src = os.path.join(APP_SRC_ROOT, "sw.js")
        if os.path.isfile(raw_sw_src):
            with open(raw_sw_src, "rb") as fh:
                raw_sw_bytes = fh.read()
            with open(os.path.join(APP_OUT, "sw.js"), "wb") as fh:
                fh.write(rewrite_synced_sw_js(raw_sw_bytes, asset_map))

        # Overwrite local_dev_roster.js with an empty public stub so real staff seats/emails never ship in /app/js/
        public_roster_stub = os.path.join(APP_OUT, "js", "local_dev_roster.js")
        if os.path.isdir(os.path.dirname(public_roster_stub)):
            with open(public_roster_stub, "w", encoding="utf-8", newline="\n") as f:
                f.write(
                    "/* Public bundle stub: real dev seats live only in server D1 */\n"
                    "window.__ISABI_LOCAL_DEV_USERS = [];\n"
                    "window.__ISABI_LOCAL_MULTI_SEATS = [];\n"
                )

        # Remove retired/private files so they are never bundled into public /app/
        for stale_path in (
            os.path.join(APP_OUT, "js", "seed_data.js"),
            os.path.join(APP_OUT, "js", "seed_core.json"),
            os.path.join(APP_OUT, "js", "seed_records.json"),
            os.path.join(APP_OUT, "js", "seed_industries.json"),
            os.path.join(APP_OUT, "reset.html"),
            os.path.join(APP_OUT, "server.py"),
            os.path.join(ISABI_ROOT, "reset.html"),
        ):
            if os.path.exists(stale_path):
                os.remove(stale_path)

        # Security gate: assert zero internal @bhfirms.com emails ship in public /app/js/
        js_out_dir = os.path.join(APP_OUT, "js")
        if os.path.isdir(js_out_dir):
            for root, _, files in os.walk(js_out_dir):
                for fname in files:
                    if not fname.endswith(".js"):
                        continue
                    fpath = os.path.join(root, fname)
                    with open(fpath, "r", encoding="utf-8", errors="replace") as f:
                        content = f.read()
                    if "@bhfirms.com" in content.lower():
                        raise SystemExit(f"ERROR: Internal @bhfirms.com address leaked into public bundle: {fpath}")

        if gates_passed or (not skip_release_gates and os.environ.get("ISABI_SKIP_RELEASE_GATES") != "1"):
            t_post = time.monotonic()
            try:
                _run_gate("isabi", "build/verify_deployed_shell.py", "python", gate_timeout_s(), "--skip-release-gates",
                          extra_env={"ISABI_SYNC_IN_PROGRESS": "0"}, telemetry=telemetry)
                _run_gate("isabi", "build/verify_min_shell_parity.py", "python", gate_timeout_s(), "--skip-release-gates",
                          extra_env={"ISABI_SYNC_IN_PROGRESS": "0"}, telemetry=telemetry)
                _run_gate("isabi", "build/verify_bundle_minify_and_i18n.py", "python", gate_timeout_s(), "--skip-release-gates",
                          extra_env={"ISABI_SYNC_IN_PROGRESS": "0"}, telemetry=telemetry)
            finally:
                telemetry["syncTiers"]["post_sync"] = round(max(0.0, time.monotonic() - t_post), 1)

        if telemetry["syncTiers"] or telemetry["gateSecs"]:
            tier_txt = " · ".join(f"{k} {v:.1f}s" for k, v in telemetry["syncTiers"].items())
            top5 = top_gate_timings(telemetry["gateSecs"], limit=5)
            top_txt = ", ".join(f"{k} {v:.1f}s" for k, v in top5.items())
            print(f"TIMING: sync tiers ({tier_txt or 'none'}) | slowest gates: {top_txt or 'none'}")

        print(f"OK: Synced {copied} Command Center files from {APP_SRC_ROOT} -> {APP_OUT}")
        return copied
    finally:
        write_sync_telemetry(_telemetry_payload(telemetry))


def _telemetry_payload(telemetry: dict) -> dict:
    """What a run writes to ISABI_SYNC_TELEMETRY_OUT (release_batch.py reads it)."""
    tel_payload: dict = {
        "syncTiers": telemetry.get("syncTiers") or {},
        "gateSecsTop": top_gate_timings(telemetry.get("gateSecs") or {}),
    }
    if telemetry.get("failedGate"):
        tel_payload["failedGate"] = telemetry["failedGate"]
        tel_payload["failedGateRetried"] = bool(telemetry.get("failedGateRetried"))
        tel_payload["failedGateRetryPassed"] = bool(telemetry.get("failedGateRetryPassed", False))
        if telemetry.get("failedGateTimedOut"):
            tel_payload["failedGateTimedOut"] = True
    if telemetry.get("gateQueuedSecs"):
        tel_payload["gateQueuedSecs"] = top_gate_timings(telemetry["gateQueuedSecs"], limit=200)
    if float(telemetry.get("slotHolderQueuedSecs") or 0.0) >= 1.0:
        tel_payload["slotHolderQueuedSecs"] = round(float(telemetry["slotHolderQueuedSecs"]), 1)
    if telemetry.get("flakyGates"):
        tel_payload["flakyGates"] = list(telemetry["flakyGates"])[:20]
    if telemetry.get("edgePoolFlakyGates"):
        tel_payload["edgePoolFlakyGates"] = list(telemetry["edgePoolFlakyGates"])[:20]
    if isinstance(telemetry.get("edgePool"), dict):
        tel_payload["edgePool"] = {k: v for k, v in telemetry["edgePool"].items() if isinstance(v, (int, float))}
    if telemetry.get("setAsideGates"):
        tel_payload["setAsideGates"] = list(telemetry["setAsideGates"])[:20]
    if telemetry.get("keptGates"):
        tel_payload["keptGates"] = len(telemetry["keptGates"])
    if telemetry.get("releaseScope"):
        tel_payload["releaseScope"] = telemetry["releaseScope"]
    if telemetry.get("releaseTier"):
        tel_payload["releaseTier"] = telemetry["releaseTier"]
    return tel_payload


def run_browser_free_gates() -> int:
    """`--browser-free-gates` (release_batch.py preflight, owner 2026-12-08): every RELEASE_GATES entry that opens no
    browser, in parallel, before any suite (browser_free_release_gates). Nothing is copied or written to app/; kept
    gate passes and telemetry work as in a sync. A gate that fails stops the run (exit != 0), after its second run."""
    if os.environ.get("ISABI_SKIP_RELEASE_GATES") == "1":   # a skip is never reported as a pass (exit 3)
        print("SKIPPED: ISABI_SKIP_RELEASE_GATES=1 is set: no browser-free gate ran", file=sys.stderr)
        return 3
    telemetry: dict = {"syncTiers": {}, "gateSecs": {}, "releaseScope": "browser-free"}
    _reset_gate_passes()
    try:
        run_release_gates(sync_in_progress=True, telemetry=telemetry, browser_free_only=True)
        top5 = top_gate_timings(telemetry["gateSecs"], limit=5)
        print(f"TIMING: browser-free gates {float(telemetry['syncTiers'].get('unit') or 0.0):.1f}s"
              + (f" (quarantine {float(telemetry['syncTiers']['quarantine']):.1f}s)" if "quarantine" in telemetry["syncTiers"] else "")
              + f" | slowest: {', '.join(f'{k} {v:.1f}s' for k, v in top5.items()) or 'none'}")
        aside = telemetry.get("setAsideGates") or []
        kept = telemetry.get("keptGates") or []
        print("OK: every release gate that opens no browser passed"
              + (f" ({len(kept)} kept from an earlier pass on these trees)" if kept else "")
              + (f"; set aside, not run: {', '.join(aside)}" if aside else ""))
        return 0
    finally:
        write_sync_telemetry(_telemetry_payload(telemetry))


def _speed_skip_reason(text: str) -> str:
    reason = (text or "").strip()
    if not reason:
        raise argparse.ArgumentTypeError('a reason is required, e.g. --skip-speed-gate "passed by hand at 14:05 on this batch"')
    return reason


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="build/sync_app.py",
        description="Sync the ISABI Command Center PWA bundle from isabi-app into isabi/app/.",
        allow_abbrev=False,
    )
    parser.add_argument(
        "--dry",
        "--dry-run",
        dest="dry",
        action="store_true",
        help="Print the sync plan and verify shell version parity without running gates or writing files.",
    )
    parser.add_argument(
        "--skip-release-gates",
        action="store_true",
        help="Skip offline RELEASE_GATES before syncing (not the screen speed gate: see --skip-speed-gate).",
    )
    parser.add_argument(
        "--skip-speed-gate",
        metavar="REASON",
        default=None,              # not "": argparse runs a string default through type=, which refuses a blank
        type=_speed_skip_reason,
        help="Skip the screen speed gate (isabi-app build/verify_speed_budget.mjs); the reason is required and printed.",
    )
    parser.add_argument(
        "--skip-i18n-audit",
        action="store_true",
        help="Skip isabi-app/build/audit_i18n.py before syncing.",
    )
    parser.add_argument(
        "--gates-passed",
        metavar="REASON",
        default=None,
        type=_speed_skip_reason,
        help="For release_batch.py lead only: RELEASE_GATES and the speed gate already passed on exactly these trees and "
             "are not run again; the two gates on the synced bundle still run after the copy.",
    )
    parser.add_argument(
        "--scoped-fast-track",
        metavar="REASON",
        default=None,
        type=_speed_skip_reason,
        help="For deterministic diff-scoped releases only: run only the scoped RELEASE_GATES subset + post-sync bundle gates "
             "and defer the speed gate's checks to the full sweep post-deploy.",
    )
    parser.add_argument(
        "--scoped-gate",
        action="append",
        default=[],
        metavar="REPO/REL",
        type=_parse_scoped_gate_arg,
        help="Additional RELEASE_GATES script (isabi/build/verify_... or isabi-app/build/verify_...) required for --scoped-fast-track.",
    )
    parser.add_argument(
        "--browser-free-gates",
        action="store_true",
        help="For release_batch.py preflight: run only the RELEASE_GATES that open no browser, in parallel; nothing is "
             "synced (with --dry: list them).",
    )
    parser.add_argument(
        "--tier-plan",
        default="",
        metavar="PATH",
        help="Optional release_tiers.py JSON plan file for tier subsetting (ISABI_TIERS=on) and telemetry.",
    )
    return parser


def parse_cli_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = build_arg_parser()
    args = parser.parse_args(argv)
    if args.scoped_gate and not args.scoped_fast_track:
        parser.error("--scoped-gate requires --scoped-fast-track")
    if args.browser_free_gates and (args.skip_release_gates or args.gates_passed or args.scoped_fast_track
                                    or args.skip_speed_gate or args.skip_i18n_audit or args.tier_plan):
        parser.error("--browser-free-gates runs gates only: it takes no other option but --dry")
    return args


def _count_syncable_files(src_root: str) -> int:
    total = 0
    for fname in TOP_FILES:
        if os.path.isfile(os.path.join(src_root, fname)):
            total += 1
    for dname in SUB_DIRS:
        src_dir = os.path.join(src_root, dname)
        if not os.path.isdir(src_dir):
            continue
        for root, _, files in os.walk(src_dir):
            rel = os.path.relpath(root, src_dir)
            for fname in files:
                if dname == "js" and rel == "." and fname in EXCLUDED_JS_FILES:
                    continue
                total += 1
    return total


def print_dry_run_plan(args: argparse.Namespace) -> int:
    print("DRY RUN — 0 local writes or subprocesses")
    print(f"  Source   : {APP_SRC_ROOT}")
    print(f"  Target   : {APP_OUT}")
    if not os.path.isdir(APP_SRC_ROOT):
        print("  Status   : source directory not found (sync would warn and skip)")
        return 0

    _READ_SHELL_HISTORY[0] = False   # 0 subprocesses: no git history of shipped shells is read in a dry run
    try:
        ver = verify_shell_version_parity()
    finally:
        _READ_SHELL_HISTORY[0] = True
    seed_line = "Seed manifest -> missing js/seed_manifest.js"
    if os.path.isfile(os.path.join(APP_SRC_ROOT, "js", "seed_manifest.js")):
        man = verify_seed_manifest_parity(APP_SRC_ROOT, ISABI_ROOT, check_git_origin=False)
        seed_line = f"core={man['coreHash']} records={man['recordsHash']} industries={man['industriesHash']} (demo parity OK)"
    file_count = _count_syncable_files(APP_SRC_ROOT)
    want_ds = render_deployed_shell_js(ver)
    try:
        with open(DEPLOYED_SHELL_JS, "r", encoding="utf-8") as f:
            ds_matches = f.read() == want_ds
    except FileNotFoundError:
        ds_matches = False

    skip_i18n = args.skip_i18n_audit or os.environ.get("ISABI_SKIP_I18N_AUDIT") == "1"
    skip_gates = args.skip_release_gates or os.environ.get("ISABI_SKIP_RELEASE_GATES") == "1"
    audit_script = os.path.join(APP_SRC_ROOT, "build", "audit_i18n.py")
    if skip_i18n:
        i18n_step = "Command Center i18n audit -> SKIP (--skip-i18n-audit / ISABI_SKIP_I18N_AUDIT=1)"
    elif not os.path.isfile(audit_script):
        i18n_step = f"Command Center i18n audit -> SKIP ({audit_script} not found)"
    else:
        i18n_step = f"Command Center i18n audit -> RUN {audit_script}"

    tier_plan = _resolve_tier_plan(getattr(args, "tier_plan", "") or None)
    full_env = (os.environ.get("ISABI_FULL_GATES") or "").strip().lower() in ("1", "true", "yes", "on")
    tiers_off = (os.environ.get("ISABI_TIERS") or "").strip().lower() in ("off", "0", "false")
    tier_active = (
        not full_env
        and not tiers_off
        and isinstance(tier_plan, dict)
        and tier_plan.get("mode") == "on"
        and not tier_plan.get("runAll")
    )
    tier_speed_args = _speed_args_for_tier_plan(tier_plan)
    scoped_reason = getattr(args, "scoped_fast_track", None) or ""
    scoped_gates = getattr(args, "scoped_gate", None) or []
    gates_step = (
        f"Offline release gates -> NOT RUN AGAIN (--gates-passed: {args.gates_passed})"
        if args.gates_passed
        else "Offline release gates -> SKIP (--skip-release-gates / ISABI_SKIP_RELEASE_GATES=1)"
        if skip_gates
        else f"Offline release gates -> SCOPED FAST-TRACK ({scoped_reason}; {len(scoped_gates)} scoped gate(s) + post-sync bundle gates)"
        if scoped_reason
        else f"Offline release gates -> TIER {tier_plan.get('displayName') or tier_plan.get('releaseTier')} ({len(tier_plan.get('selectedGates') or ())} of {len(RELEASE_GATES)} RELEASE_GATES)"
        if tier_active
        else f"Offline release gates -> RUN {len(RELEASE_GATES)} RELEASE_GATES checks"
    )
    post_step = (
        "Gates on the synced bundle -> SKIP (--skip-release-gates / ISABI_SKIP_RELEASE_GATES=1)"
        if (skip_gates and not args.gates_passed)
        else "Gates on the synced bundle -> RUN " + ", ".join(rel for _repo, rel in POST_SYNC_ONLY_GATES)
    )
    ds_status = "unchanged" if ds_matches else f"UPDATE to v{ver}"
    speed_skip = args.skip_speed_gate or args.gates_passed or (
        f"scoped fast-track ({scoped_reason})" if scoped_reason else ""
    )
    speed_step = (
        f"Screen speed gate -> SKIP ({speed_skip})"
        if speed_skip
        else f"Screen speed gate -> RUN {SPEED_GATE[0]}/{SPEED_GATE[1]} {' '.join(tier_speed_args)} (checks only, nothing is timed; not skipped by --skip-release-gates)"
    )

    print(f"  Shell    : v{ver} (sw.js, index.html, manifest.json ?v= parity OK)")
    print(f"  Seeds    : {seed_line}")
    print("  Steps    :")
    print(f"    1. {i18n_step}")
    print(f"    2. {gates_step}")
    print(f"    3. {speed_step}")
    print(
        f"    4. Copy {file_count} public files to {APP_OUT}, stamp deployed_shell.js ({ds_status}), "
        "write empty local_dev_roster.js stub, remove retired seeds, and verify zero @bhfirms.com leaks"
    )
    print(f"    5. {post_step}")
    return 0


def main(argv: list[str] | None = None) -> int:
    args = parse_cli_args(argv)
    if args.browser_free_gates:
        if args.dry:
            gates = browser_free_release_gates()
            print(f"DRY: --browser-free-gates would run {len(gates)} of {len(RELEASE_GATES)} RELEASE_GATES (no browser):")
            for repo, rel, interp in gates:
                print(f"  {repo}/{rel} ({interp})")
            return 0
        return run_browser_free_gates()
    if args.dry:
        sys.exit(print_dry_run_plan(args))
    sync_command_app(
        skip_release_gates=args.skip_release_gates,
        skip_i18n_audit=args.skip_i18n_audit,
        skip_speed_gate=args.skip_speed_gate or "",
        gates_passed=args.gates_passed or "",
        scoped_fast_track=getattr(args, "scoped_fast_track", None) or "",
        scoped_gates=getattr(args, "scoped_gate", None) or [],
        tier_plan=getattr(args, "tier_plan", "") or None,
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
