"""Data-only release of the Command Center: publish a Manufacturing top-up without shipping the shell.

Use it after `isabi-app/build/topup_from_sharepoint.py` has rebuilt the seeds, whenever the shell must stay as it is:
another session has unfinished UI or Edge-API work in the `isabi-app` or `isabi` working trees, or there is simply no
shell change to ship. `sync_app.py` + `deploy_cloudflare.py` would publish whatever is in the working tree; this script
publishes the committed site plus the new data, and nothing else.

Where the data lives (since v19.6.248): the operational seeds are private objects in R2 (`isabi-vault/seeds/
seed_{core,records,industries}.json`, served to a signed-in seat by `./api/seed/:kind`); the ledger rows are in D1; the
public site carries only `app/js/seed_manifest.js`, which names the seed hashes.

What it guarantees
  * Only committed code is deployed. The site comes from a clean git worktree of HEAD, staged by that commit's own
    `build/stage_pages_bundle.py` (the public allowlist), and the D1 export / deploy helpers are loaded from HEAD too,
    so uncommitted edits in build/, functions/ or app/ never run and never ship.
  * The working tree is never touched. The release commit is built from blobs written straight into the index
    (app/js/seed_manifest.js and app/index.html).
  * Installed devices fetch the new data: the shell loads `js/seed_manifest.js?v=<ver>` cache-first, so the release
    changes that URL to `...&d=<coreHash>` in app/index.html. No shell version bump.
  * The store document, the sign-in sessions and the seats are left alone: their D1 statements are dropped from the
    delta (the Edge API owns them).

Order of a release (THEO runs it; each stage refuses when the one before it has not been done):
  1. isabi-app:  python build/topup_from_sharepoint.py --until <date> --skip-cloud      (all six gates)
  2. isabi-app:  commit the data files and the loader
  3. isabi:      python build/release_data_only.py commit      manifest + index.html into a release commit
  4. isabi-app:  python build/reconcile_cloud_store.py --until <date>                    (cloud store twins)
  5. isabi:      python build/release_data_only.py export      D1 delta, nothing written remotely
  6. isabi:      python build/release_data_only.py upload      apply the delta to remote D1
  7. isabi:      python build/release_data_only.py r2          upload the changed private seeds to R2
  8. isabi:      python build/release_data_only.py pages       deploy the committed site from a clean worktree
  9. git push origin main (both repos), then `status` to compare live with disk,
     then `python build/release_lock.py release`.
`upload`, `r2` and `pages` hold the release lock (build/release_lock.py; taken when free, refused while another
session holds it unless `--wait-lock [SECONDS]` is passed, which polls every 12s up to 540s by default — or run
`wait-lock` first to claim the lock before live writes), and `pages` refuses a HEAD that does not contain origin/main
(rebase the release commit first). `check` is read-only and can be run at any time. `status` prints what is live
against what is on disk.

Data lanes (Release Lanes Phase 7, 2026-12-12; `ISABI_DATA_LANES`, `lanes` stage prints all of it, read-only)
  * A top-up of ONE sibling industry (Hospitality, Trading, Real Estate, Holding or Insurance) rides this script too:
    the release commit then also names the new `seed_industries.json`, and app/index.html loads
    `seed_manifest.js?v=<ver>&d=<coreHash>&i=<industriesHash>`. Which industry changed is read from the seed itself,
    table by table and row by row, against the industries seed that is live; anything that cannot be given to one
    industry (two industries, the cutoff date, a row with no owner) is refused as before and goes the code line.
  * A lane runs its own checks only: the desktop suite walking that industry (and Holding, whose group screens read
    every sibling), the seed release gates and the release gates the gate manifest gives that industry by name. Its
    pass is kept per lane and does not depend on the other lanes' data or on a release commit landing on main, so a
    WTC top-up and a resort top-up are checked independently. They still deploy one at a time, under the lock.
  * A release that ran its lane's checks only owes the post-deploy full sweep and counts toward the debt cap like a
    narrow code release (release_batch.py, 4 unswept releases or 6 h): `commit` gives no lane while the cap is
    reached, a sweep has failed or the release line cannot be read, and `upload`, `r2` and `pages` each stop then
    too. The debt goes on the line right before the first live write (the D1 rows and the R2 seed keys are read by
    the live Functions before the site is deployed) and is never taken back. The sweep tests isabi-app's commit, so
    that commit must sit on isabi-app's main, add only top-up data files and carry a manifest that names the seeds
    (commit the top-up in isabi-app before `commit` here). A failed sweep never stages an automatic rollback of
    data: the corrected data goes the code line, whose full run clears the freeze.
  * `ISABI_DATA_LANES`: `off` = this script exactly as before; `siblings` (default) = the five sibling lanes;
    `on` = those plus the Manufacturing lane (desktop suite without the sibling walks; it then owes the sweep too);
    or a list of lanes (`hsp,trd`). One unknown word = off.
"""
from __future__ import annotations

import argparse
import ast
import contextlib
import datetime as dt
import hashlib
import inspect
import io
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tarfile
import tempfile
import time
import types
import urllib.error
import urllib.request
from collections import Counter
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")

ISABI = Path(__file__).resolve().parent.parent
ISABI_APP = ISABI.parent / "isabi-app"
WORKTREES = ISABI.parent / "_wt"
LIVE_MANIFEST_URL = "https://isabisystems.com/app/js/seed_manifest.js"
MANIFEST_RE = re.compile(r"__MFG_SEED_MANIFEST=(\{.*\});")
INDEX_MANIFEST_RE = re.compile(rb"(js/seed_manifest\.js\?v=[0-9][0-9.]*)(?:&amp;d=[0-9a-f]+)?(?:&amp;i=[0-9a-f]+)?")
STMT_RE = re.compile(r"^\s*(INSERT OR REPLACE INTO|INSERT INTO|DELETE FROM)\s+\"?([A-Za-z0-9_]+)\"?", re.I)
# store document, sign-in sessions, seats and PINs, plus the Edge runtime tables (export_d1_seed.EDGE_RUNTIME_TABLES):
# remote override requests, the override audit trail, geo audit / gate suggestion logs and per-seat saved views
EDGE_OWNED = {
    "ask_budget_requests", "ask_budget_ledger", "ask_budget_daily",
    "edge_kv_store", "auth_sessions", "users", "override_requests", "saved_views", "override_audit", "geo_audit_log", "geo_gate_suggestions", "push_subscriptions", "user_passkeys", "passkey_challenges", "user_totp", "user_totp_push", "user_totp_challenges", "user_totp_push_nonces", "kiosk_totp", "kiosk_totp_audit", "statutory_filing_seals", "client_tenants", "client_users", "client_sessions", "client_presets", "client_store_pins", "client_invoices", "client_payments", "client_payment_events", "client_retainer_schedules", "billing_bridge_tickets", "client_workbooks", "client_user_totp", "client_user_passkeys", "client_auth_challenges", "client_aggregator_mappings", "client_aggregator_statements", "client_aggregator_claims", "client_advisory_notes", "client_actions", "client_action_events"}
NO_RELEASE_LOCK = False  # set from --no-release-lock in main()
RELEASE_HOLDER = ""      # set from --holder in main(): who a sweep debt entry names
DEFAULT_WAIT_LOCK_S = 540
DEFAULT_POLL_LOCK_S = 12
GATE_TIMEOUT_S = 600
GATE_TIMEOUT_ENV = "ISABI_GATE_TIMEOUT_S"
GATE_TIMEOUT_MAX_S = 3600
DEFAULT_SEED_RELEASE_GATES = (
    ("isabi-app", "build/verify_legacy_id_sunset.py", "python"),
    ("isabi-app", "build/verify_near_copy.mjs", "node"),
    ("isabi-app", "build/verify_public_names.py", "python"),
    ("isabi-app", "build/verify_insp_step_and_rates.mjs", "node"),
    ("isabi-app", "build/verify_statement_books.mjs", "node"),
    ("isabi-app", "build/verify_multi_slip_stepper.mjs", "node"),
    ("isabi-app", "build/verify_insp_return_and_compound_nav.mjs", "node"),
    ("isabi-app", "build/verify_voucher_name_guard.py", "python"),
)
_mono = time.monotonic
_sleep = time.sleep
_LEGACY_NET_ERR_RE = re.compile(
    r"Could not resolve host|Connection (?:was )?reset|Recv failure|Send failure|Failed to connect|"
    r"Connection timed out|Operation timed out|Connection refused|Network is unreachable|"
    r"remote end hung up|early EOF|Empty reply from server|SSL connection timeout|gnutls_handshake\(\) failed|"
    r"did not finish \(TimeoutExpired\)|The requested URL returned error: 5\d\d|"
    r"schannel: (?:failed to receive handshake|server closed (?:the connection )?abruptly|failed to decrypt data)|"
    r"cannot lock ref '[^']*': is at [0-9a-f]+ but expected [0-9a-f]+",
    re.IGNORECASE,
)


def sha10(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()[:10]


def git(args: list[str], cwd: Path = ISABI, text: bool = True, input_bytes: bytes | None = None, check: bool = True):
    return subprocess.run(
        ["git", *args],
        cwd=str(cwd),
        capture_output=True,
        text=text if input_bytes is None else False,
        encoding="utf-8" if (text and input_bytes is None) else None,
        input=input_bytes,
        check=check,
    )


def head_blob(path: str) -> bytes:
    return git(["cat-file", "blob", f"HEAD:{path}"], text=False).stdout


def head_sha() -> str:
    return git(["rev-parse", "HEAD"]).stdout.strip()


def parse_manifest(text: str) -> dict:
    m = MANIFEST_RE.search(text)
    if not m:
        raise SystemExit("ABORT: seed_manifest.js has no __MFG_SEED_MANIFEST object")
    return json.loads(m.group(1))


def head_manifest() -> dict:
    return parse_manifest(head_blob("app/js/seed_manifest.js").decode("utf-8"))


def shell_version() -> str:
    m = re.search(r"isabi-mfg-v([0-9][0-9.]*)", head_blob("app/sw.js").decode("utf-8", errors="replace"))
    return m.group(1) if m else "?"


def _load_committed(mod_name: str):
    """Import build/<mod_name>.py as committed at HEAD, with __file__ at its real path so every path it derives still
    points into this checkout. Uncommitted edits in build/ are never executed."""
    src = head_blob(f"build/{mod_name}.py").decode("utf-8")
    mod = types.ModuleType(mod_name)
    mod.__file__ = str(ISABI / "build" / f"{mod_name}.py")
    sys.modules[mod_name] = mod
    exec(compile(src, mod.__file__, "exec"), mod.__dict__)
    return mod


_MODS: dict = {}


def lock_mod():
    """build/release_lock.py as committed at HEAD (like the other helpers: uncommitted edits never run)."""
    if "L" not in _MODS:
        try:
            _MODS["L"] = _load_committed("release_lock")
        except subprocess.CalledProcessError:
            raise SystemExit("ABORT: HEAD has no build/release_lock.py; rebase the release commit onto origin/main") from None
    return _MODS["L"]


def mods():
    if not _MODS.get("D"):
        try:
            # First of all: export_d1_seed and deploy_cloudflare import it, and would otherwise take the file on disk.
            _MODS["R"] = _load_committed("row_store_read")
        except subprocess.CalledProcessError:
            pass  # a HEAD from before the row store: its helpers do not import it
        _MODS["E"] = _load_committed("export_d1_seed")  # first: deploy_cloudflare imports from it
        _MODS["D"] = _load_committed("deploy_cloudflare")
    return _MODS["E"], _MODS["D"]


def year_files_mod():
    """build/seed_parts_r2.py as committed at HEAD; None on a HEAD from before year files (nothing to do then)."""
    if "Y" not in _MODS:
        try:
            _MODS["Y"] = _load_committed("seed_parts_r2")
        except subprocess.CalledProcessError:
            _MODS["Y"] = None
    return _MODS["Y"]


def baseline_r2_mod():
    """isabi-app build/baseline_r2_sync.py as committed at HEAD; None if absent."""
    if "B" not in _MODS:
        src_p = ISABI_APP / "build" / "baseline_r2_sync.py"
        code = None
        if (ISABI_APP / ".git").exists():
            r = git(["cat-file", "blob", "HEAD:build/baseline_r2_sync.py"], cwd=ISABI_APP, text=False, check=False)
            if r.returncode == 0 and r.stdout:
                code = r.stdout.decode("utf-8")
        elif src_p.is_file():
            code = src_p.read_text(encoding="utf-8")
        if code is None:
            _MODS["B"] = None
        else:
            mod = types.ModuleType("baseline_r2_sync")
            mod.__file__ = str(src_p)
            sys.modules["baseline_r2_sync"] = mod
            exec(compile(code, mod.__file__, "exec"), mod.__dict__)
            _MODS["B"] = mod
    return _MODS["B"]


def live_updated_at() -> str:
    """updatedAt of the live store document, read straight from the Edge (no cache fallback)."""
    E, _ = mods()
    doc = E._fetch_edge_store()
    if not isinstance(doc, dict) or not doc:
        raise SystemExit("ABORT: could not read the live store from the Edge")
    inner = doc.get("docs", {}).get("mfg_web_store") if isinstance(doc.get("docs"), dict) else None
    val = (inner or doc).get("updatedAt") or doc.get("updatedAt") or ""
    if not val:
        raise SystemExit("ABORT: live store has no updatedAt")
    return str(val)


def live_manifest() -> dict:
    opener = urllib.request.urlopen
    real_opener = (
        getattr(opener, "__module__", "") == "urllib.request"
        and getattr(opener, "__name__", "") == "urlopen"
        and not hasattr(opener, "__wrapped__")
        and getattr(opener, "__globals__", None) is vars(urllib.request)
    )
    attempts = 3 if real_opener else 1
    for attempt in range(attempts):
        req = urllib.request.Request(f"{LIVE_MANIFEST_URL}?t={int(time.time())}", headers={"User-Agent": "ISABI-Release/1.0", "Cache-Control": "no-cache"})
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                return parse_manifest(resp.read().decode("utf-8"))
        except Exception as exc:
            transient = (
                isinstance(exc, urllib.error.HTTPError) and exc.code in (429, 500, 502, 503, 504)
            ) or (not isinstance(exc, urllib.error.HTTPError) and isinstance(exc, (urllib.error.URLError, TimeoutError, ConnectionError)))
            if attempt + 1 < attempts and transient:
                _sleep(2.0 if attempt == 0 else 5.0)
                continue
            raise


# ----------------------------------------------------------------------------------------------------- stages

def _seed_file(kind: str) -> Path:
    return ISABI_APP / "js" / f"seed_{kind}.json"


def stage_status() -> None:
    E, D = mods()
    hm = head_manifest()
    meta = D.load_edge_meta()
    r2 = meta.get("r2_seed_shas") or {}
    print(f"shell at HEAD        : v{shell_version()}  ({head_sha()[:7]})")
    print(f"isabi HEAD manifest  : core {hm.get('coreHash')} records {hm.get('recordsHash')} industries {hm.get('industriesHash')} generated {hm.get('generated_at')}")
    print("isabi-app seeds      : " + " ".join(f"{k} {sha10(_seed_file(k).read_bytes())}" for k in ("core", "records", "industries") if _seed_file(k).is_file()))
    print("private seeds in R2  : " + " ".join(f"{k} {str(r2.get(k) or '?')[:10]}" for k in ("core", "records", "industries")) + "  (as recorded by the last upload from this PC)")
    try:
        lm = live_manifest()
        print(f"live site manifest   : core {lm.get('coreHash')} records {lm.get('recordsHash')} industries {lm.get('industriesHash')} generated {lm.get('generated_at')}")
    except Exception as exc:
        print(f"live site manifest   : not readable ({exc})")


def _file_sha10(path: Path) -> str:
    return sha10(path.read_bytes()) if path.is_file() else ""


def _suite_stamp_path() -> Path:
    E, _ = mods()
    return E.OUT_DIR / "dataonly_suite_stamp.json"


def gate_timeout_s() -> int:
    raw = (os.environ.get(GATE_TIMEOUT_ENV) or "").strip()
    if not raw.isdigit():
        return GATE_TIMEOUT_S
    return max(GATE_TIMEOUT_S, min(int(raw), GATE_TIMEOUT_MAX_S))


def seed_release_gates() -> tuple[tuple[str, str, str], ...]:
    """Read SEED_RELEASE_GATES from committed HEAD:build/sync_app.py (AST only), falling back to DEFAULT_SEED_RELEASE_GATES."""
    res = git(["cat-file", "blob", "HEAD:build/sync_app.py"], check=False)
    if res.returncode == 0 and res.stdout:
        try:
            tree = ast.parse(res.stdout)
        except SyntaxError:
            tree = None
        if tree is not None:
            for node in tree.body:
                val_node = None
                names: list[str] = []
                if isinstance(node, ast.Assign):
                    names = [t.id for t in node.targets if isinstance(t, ast.Name)]
                    val_node = node.value
                elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
                    names = [node.target.id]
                    val_node = node.value
                if val_node is None or "SEED_RELEASE_GATES" not in names:
                    continue
                try:
                    val = ast.literal_eval(val_node)
                except (ValueError, TypeError, SyntaxError):
                    continue
                if isinstance(val, (list, tuple)) and val:
                    parsed: list[tuple[str, str, str]] = []
                    valid = True
                    for item in val:
                        if not (isinstance(item, (list, tuple)) and len(item) == 3 and all(isinstance(x, str) for x in item)):
                            valid = False
                            break
                        parsed.append((item[0], item[1], item[2]))
                    if valid and parsed:
                        return tuple(parsed)
    return DEFAULT_SEED_RELEASE_GATES


def _expected_suite_stamp(core_h: str, recs_h: str) -> dict:
    return {
        "coreHash": core_h,
        "recordsHash": recs_h,
        "industriesHash": _file_sha10(_seed_file("industries")),
        "dbSha": _file_sha10(ISABI_APP / "data" / "mfg.db"),
        "snapshotSha": _file_sha10(ISABI_APP / "data" / "mfg_snapshot.json"),
        "isabiHead": head_sha(),
        "isabiAppHead": git(["rev-parse", "HEAD"], cwd=ISABI_APP).stdout.strip(),
        "shellVersion": shell_version(),
        "seedGates": [f"{r}:{p}" for r, p, _ in seed_release_gates()],
    }


# ------------------------------------------------------------------------------------------- data lanes (Phase 7)
# See the module docstring. Everything here fails closed to the release as it was before the lanes: a change that
# cannot be given to one lane is not carried, and a lane that may not run narrow runs everything (Manufacturing) or
# is refused (a sibling industry, whose full check is the code line).
DATA_LANES_ENV = "ISABI_DATA_LANES"
SIBLING_LANES = ("hsp", "trd", "re", "hld", "ins")
DATA_LANES = ("mfg",) + SIBLING_LANES          # in the gate filter's own order (build/_gate_scope.mjs)
DATA_LANES_DEFAULT = "siblings"
LANE_LABELS = {"mfg": "Manufacturing", "hsp": "Hospitality", "trd": "Trading", "re": "Real Estate",
               "hld": "Holding", "ins": "Insurance"}
# Who owns a row of js/seed_industries.json: its table's prefix, or for the shared spine.* tables the row's id.
_TABLE_LANE = (("hospitality.", "hsp"), ("trading.", "trd"), ("realestate.", "re"), ("holding.", "hld"),
               ("insurance.", "ins"))
_SPINE_ID_LANE = (("dv-hsp-", "hsp"), ("dv-trd-", "trd"), ("dv-re-", "re"), ("dv-hld-", "hld"), ("dv-ins-", "ins"))
# Walked with the lane: Holding's group screens (consolidation, intercompany, treasury) read every sibling's rows.
LANE_READERS = {"hsp": ("hld",), "trd": ("hld",), "re": ("hld",), "ins": ("hld",)}
LANE_TRAILER = "Data-Lane"
_LANE_TRAILER_RE = re.compile(r"^Data-Lane: (mfg|hsp|trd|re|hld|ins) (narrowed|unchecked)\s*$", re.M)
_GATE_FILTER_ENV = ("ISABI_GATE_INDUSTRIES", "ISABI_GATE_VIEWS")
# Sweep debt cap: the same numbers and switches as release_batch.py (owner decision D2, 2026-12-08).
POST_SWEEP_MAX_RELEASES = 4
POST_SWEEP_MAX_AGE_S = 21600
POST_SWEEP_MAX_RELEASES_ENV = "ISABI_POST_SWEEP_MAX_RELEASES"
POST_SWEEP_MAX_AGE_ENV = "ISABI_POST_SWEEP_MAX_AGE_S"
BATCH_LOG_ENV = "ISABI_RELEASE_BATCH_LOG"
# Files a top-up writes in isabi-app: data, not code, so a lane's pass does not depend on their committed copies
# (the lane's own data is hashed from disk instead, _expected_lane_stamp).
_SIBLING_APP_DATA_PATHS = frozenset({
    "js/seed_industries.json", "js/seed_manifest.js", "data/industry_legacy_id_map.json",
})
_MFG_APP_DATA_PATHS = frozenset({
    "js/seed_core.json", "js/seed_records.json", "js/seed_manifest.js",
    "js/seed_demo_core.json", "js/seed_demo_records.json", "js/seed_demo_industries.json",
    "data/mfg.db", "data/mfg_snapshot.json",
})
_APP_DATA_PATHS = _MFG_APP_DATA_PATHS | _SIBLING_APP_DATA_PATHS
_SITE_DATA_PATHS = frozenset({"app/js/seed_manifest.js", "app/index.html"})
_INDUSTRY_NAME_LANE = {
    "manufacturing": "mfg", "hospitality": "hsp", "trading": "trd",
    "real estate": "re", "holding": "hld", "insurance": "ins",
}
_BUCKET_PREFIX_LANE = (
    ("hsp", "hsp"), ("hospitality", "hsp"),
    ("trd", "trd"), ("trading", "trd"),
    ("re", "re"), ("realestate", "re"), ("real_estate", "re"),
    ("hld", "hld"), ("holding", "hld"),
    ("ins", "ins"), ("insurance", "ins"),
    ("mfg", "mfg"), ("manufacturing", "mfg"),
)
_MFG_REGISTRY_D1_TABLES = frozenset({
    "products", "items", "product_types", "uoms", "sites", "regions", "equipment", "drivers",
    "staff_roles", "expense_categories", "expense_subcategories", "fx_rates", "vat_rates",
    "currencies", "gl_accounts",
})
_MFG_ID_RE = re.compile(
    r"^(?:(?:st|rp|fi|ex|exi|oil|rc|sp|sa|at|em|ls|cv|dt)(?:\d+|_[0-9a-f]{10,16})"
    r"|wbmalf-[a-z0-9-]+|wbrecur-[a-z0-9-]+)(?:-i\d+)?$"
)


def data_lanes_setting(env: dict | None = None) -> frozenset:
    """The lanes that may run their own checks only (ISABI_DATA_LANES). Empty = the release as before the lanes."""
    raw = str((env if env is not None else os.environ).get(DATA_LANES_ENV) or "").strip().lower() or DATA_LANES_DEFAULT
    if raw in ("off", "0", "false", "no"):
        return frozenset()
    if raw in ("on", "1", "true", "yes", "all"):
        return frozenset(DATA_LANES)
    out: set[str] = set()
    for tok in re.split(r"[\s,]+", raw):
        if not tok:
            continue
        if tok == "siblings":
            out.update(SIBLING_LANES)
        elif tok in DATA_LANES:
            out.add(tok)
        else:
            return frozenset()  # one unknown word: off
    return frozenset(out)


def lane_industries(lane: str) -> list[str]:
    """The industries a lane's suite walks: its own, and the ones that read its rows."""
    want = {lane, *LANE_READERS.get(lane, ())}
    return [i for i in DATA_LANES if i in want]


def _unpack_industries(raw: bytes) -> dict:
    """js/seed_industries.json unpacked: rows as dicts per table, the legacy id map with its targets spelled out, and
    every other top-level value (the cutoff date) as it is. Raises on a shape it does not know."""
    doc = json.loads(raw.decode("utf-8"))
    if not isinstance(doc, dict) or not isinstance(doc.get("tables"), dict):
        raise ValueError("no tables")
    pool = doc.get("_s") or []
    tables: dict[str, list[dict]] = {}
    extras: dict[str, dict] = {}
    for name, tbl in doc["tables"].items():
        cols, sc = tbl.get("c") or [], tbl.get("sc") or []
        if any(k not in ("c", "sc", "r") for k in tbl):  # a table flag this reader does not know (export_d1_seed reads some)
            extras[str(name)] = {k: v for k, v in tbl.items() if k not in ("c", "sc", "r")}
        rows = []
        for r in tbl.get("r") or []:
            obj = {}
            for i, v in enumerate(r):
                if v is None or i >= len(cols):
                    continue
                if i < len(sc) and sc[i] and type(v) is int:
                    v = pool[v]
                obj[cols[i]] = v
            rows.append(obj)
        tables[str(name)] = rows
    leg = doc.get("legacy_id_map")
    if leg is not None and not isinstance(leg, dict):
        raise ValueError("legacy_id_map is not an object")
    legacy = None if leg is None else {str(k): (pool[v] if type(v) is int else v) for k, v in leg.items()}
    other = {k: v for k, v in doc.items() if k not in ("generated_at", "_s", "tables", "legacy_id_map")}
    return {"tables": tables, "legacy": legacy, "other": other, "extras": extras}


def _canon(value) -> str:
    """A value as text that tells 1 from true and from 1.0 (plain equality does not)."""
    return json.dumps(value, sort_keys=True, ensure_ascii=False)


def _row_lane(table: str, row: dict) -> str:
    for pref, lane in _TABLE_LANE:
        if table.startswith(pref):
            return lane
    if table.startswith("spine."):
        rid = str(row.get("id") or "")
        for pref, lane in _SPINE_ID_LANE:
            if rid.startswith(pref):
                return lane
    return ""


def _company_lane_map() -> dict[str, str]:
    """Company -> lane as the gate filter knows them (COMPANY_TO_INDUSTRY of HEAD:build/_gate_scope.mjs, the copy
    the gates themselves read). {} when it cannot be read: no company is known then, so nothing is carried."""
    res = git(["cat-file", "blob", "HEAD:build/_gate_scope.mjs"], check=False)
    m = re.search(r"COMPANY_TO_INDUSTRY\s*=\s*Object\.freeze\(\{(.*?)\}\)", res.stdout or "", re.S) if res.returncode == 0 else None
    out: dict[str, str] = {}
    for k1, k2, k3, lane in re.findall(r"""(?:'([^']+)'|"([^"]+)"|([A-Za-z0-9_]+))\s*:\s*'([a-z]+)'""", m.group(1) if m else ""):
        if lane in DATA_LANES:
            out[(k1 or k2 or k3).strip().lower()] = lane
    return out


def _company_lane(name, cmap: dict) -> str:
    norm = re.sub(r"\s+", " ", str(name).strip().lower()).rstrip(".")
    for cand in (norm, norm.replace(" ", ""), norm.replace(" ", "_"), norm.replace(" ", "-")):
        if cand in cmap:
            return cmap[cand]
    return ""


def industries_seed_footprint(before: bytes, after: bytes, cmap: dict | None = None) -> dict:
    """Which industries a new js/seed_industries.json changes against the one before it.
    {industries: [lanes] | "all", companies: [names] | "all", tables: {name: {added, removed, changed}}, why}.
    A changed row counts for the industry that owns its table (or, in the shared spine.* tables, its id), for the
    industry of its `company`, and for the industry of its `counterparty` when that is one of the group's own
    companies: Holding's sister legs are a resort's rows against WTC, and that resort's screens read them.
    "all" whenever the change cannot be proven to stay inside named industries."""
    def unproven(why: str) -> dict:
        return {"industries": "all", "companies": "all", "tables": {}, "why": why}

    try:
        b, a = _unpack_industries(before), _unpack_industries(after)
    except Exception as exc:  # noqa: BLE001 - any shape this reader does not know is not provable
        return unproven(f"the industries seed cannot be read ({type(exc).__name__})")
    cmap = _company_lane_map() if cmap is None else cmap
    if _canon(b["other"]) != _canon(a["other"]):
        keys = sorted(k for k in set(b["other"]) | set(a["other"]) if _canon(b["other"].get(k)) != _canon(a["other"].get(k)))
        return unproven(f"{', '.join(keys)} changed (every sibling industry reads it)")
    if _canon(b["extras"]) != _canon(a["extras"]):
        return unproven("a table flag changed (" + ", ".join(sorted(set(b["extras"]) | set(a["extras"]))) + ")")
    id_lanes: dict[str, set[str]] = {}
    for src in (b, a):
        for tname, rows in src["tables"].items():
            for r in rows:
                if r.get("id") is not None:
                    owners = id_lanes.setdefault(str(r["id"]), set())
                    owners.add(_row_lane(tname, r))
                    if isinstance(r.get("company"), str) and r["company"].strip():
                        owners.add(_company_lane(r["company"], cmap))  # "" (unknown) makes the id unprovable
    lanes: set[str] = set()
    companies: set[str] = set()
    co_all = False
    tables: dict[str, dict] = {}

    def keyed(rows: list[dict]) -> dict | None:
        out: dict[str, tuple[dict, str]] = {}
        for r in rows:
            rid = r.get("id")
            if rid is None or str(rid) in out:
                return None
            out[str(rid)] = (r, _canon(r))
        return out

    for tname in sorted(set(b["tables"]) | set(a["tables"])):
        rb, ra = b["tables"].get(tname, []), a["tables"].get(tname, [])
        if [_canon(r) for r in rb] == [_canon(r) for r in ra]:
            continue
        kb, ka = keyed(rb), keyed(ra)
        if kb is None or ka is None:
            return unproven(f"{tname}: rows without an id of their own")
        ids = [i for i in sorted(set(kb) | set(ka)) if (kb.get(i) or (None, None))[1] != (ka.get(i) or (None, None))[1]]
        counts = {"added": sum(1 for i in ids if i not in kb), "removed": sum(1 for i in ids if i not in ka),
                  "changed": sum(1 for i in ids if i in kb and i in ka)}
        if not ids:  # the same rows in another order: every row of the table moved
            ids, counts["reordered"] = sorted(ka), len(ka)
        for rid in ids:
            for pair in (kb.get(rid), ka.get(rid)):
                if pair is None:
                    continue
                row = pair[0]
                lane = _row_lane(tname, row)
                if not lane:
                    return unproven(f"{tname} row {rid}: no single industry owns it")
                lanes.add(lane)
                co = row.get("company")
                if co is None or (isinstance(co, str) and not co.strip()):
                    co_all = True
                else:
                    co_lane = _company_lane(co, cmap) if isinstance(co, str) else ""
                    if not co_lane:
                        return unproven(f"{tname} row {rid}: company {co!r} is not one the gate filter knows")
                    lanes.add(co_lane)
                    companies.add(co.strip())
                cp = row.get("counterparty")
                if isinstance(cp, str) and _company_lane(cp, cmap):
                    lanes.add(_company_lane(cp, cmap))
        tables[tname] = counts
    if b["legacy"] != a["legacy"]:
        if b["legacy"] is None or a["legacy"] is None:
            return unproven("the legacy id map was added or retired")
        moved = [k for k in sorted(set(b["legacy"]) | set(a["legacy"])) if b["legacy"].get(k) != a["legacy"].get(k)]
        for k in moved:
            hit: set[str] = set()
            for target in (b["legacy"].get(k), a["legacy"].get(k)):
                if target is not None:
                    hit |= id_lanes.get(str(target), {""})
            if not hit or "" in hit:
                return unproven(f"legacy id {k}: its row is not in one industry")
            lanes |= hit
        tables["legacy_id_map"] = {"changed": len(moved)}
    return {
        "industries": [i for i in DATA_LANES if i in lanes],
        "companies": "all" if (co_all or not companies) else sorted(companies),
        "tables": tables,
        "why": "" if lanes else "the file differs but no row does",
    }


def _live_industries_seed(want_h: str) -> bytes | None:
    """The industries seed that is live (the one HEAD's manifest names), read from isabi-app's history. None when no
    commit holds it: the change cannot be measured then."""
    if not want_h or not (ISABI_APP / ".git").exists():
        return None
    revs = ["refs/remotes/origin/main", "HEAD"]
    for tip in list(revs):
        log = git(["log", "-n", "40", "--format=%H", tip, "--", "js/seed_industries.json"], cwd=ISABI_APP, check=False)
        if log.returncode == 0:
            revs += [ln.strip() for ln in (log.stdout or "").splitlines() if ln.strip()]
    seen: set[str] = set()
    for rev in revs:
        if rev in seen:
            continue
        seen.add(rev)
        blob = git(["cat-file", "blob", f"{rev}:js/seed_industries.json"], cwd=ISABI_APP, text=False, check=False)
        if blob.returncode == 0 and blob.stdout and sha10(blob.stdout) == want_h:
            return blob.stdout
    return None


def data_footprint(hm: dict | None = None) -> dict:
    """What the seeds on disk in isabi-app change against the manifest at HEAD (what is live):
    {mfg, siblingsChanged, siblings: [lanes] | "all", companies, tables, why, industriesHash}."""
    hm = hm if hm is not None else head_manifest()
    ind_p = _seed_file("industries")
    ind_h = _file_sha10(ind_p)
    live_ind = str(hm.get("industriesHash") or "")
    fp = {
        "mfg": hm.get("coreHash") != _file_sha10(_seed_file("core")) or hm.get("recordsHash") != _file_sha10(_seed_file("records")),
        "siblingsChanged": bool(live_ind) and bool(ind_h) and ind_h != live_ind,
        "siblings": [], "companies": "all", "tables": {}, "why": "", "industriesHash": ind_h,
    }
    if fp["siblingsChanged"]:
        base = _live_industries_seed(live_ind)
        if base is None:
            fp["siblings"] = "all"
            fp["why"] = f"the live industries seed ({live_ind}) is not in isabi-app's history, so the change cannot be measured"
        else:
            d = industries_seed_footprint(base, ind_p.read_bytes())
            fp.update(siblings=d["industries"], companies=d["companies"], tables=d["tables"], why=d["why"])
    return fp


def _sweep_limits() -> tuple[int, int]:
    def _pos_int(env_name: str, default: int) -> int:
        raw = (os.environ.get(env_name) or "").strip()
        if not raw:
            return default
        try:
            return max(1, int(raw))
        except ValueError:
            return default
    return _pos_int(POST_SWEEP_MAX_RELEASES_ENV, POST_SWEEP_MAX_RELEASES), _pos_int(POST_SWEEP_MAX_AGE_ENV, POST_SWEEP_MAX_AGE_S)


def sweep_debt(line: list[dict], *, now: dt.datetime | None = None) -> dict:
    """The post-deploy sweep debt on the release line: a copy of release_batch._sweep_debt_status (this script never
    imports the release line's code; verify_release_data_only.py holds the two equal).
    {frozen, unsweptReleases, oldestAgeS, forceFull, reason}."""
    L = lock_mod()
    cur_now = now or L._now()
    max_rel, max_age = _sweep_limits()
    failed_gate = ""
    frozen = False
    rel_keys: set[tuple] = set()
    oldest: float | None = None
    for e in line or ():
        if not isinstance(e, dict) or e.get("state") != "shipped" or e.get("stopwatchClaim"):
            continue
        ps = e.get("postDeploySweep")
        if not isinstance(ps, dict):
            continue
        st_s = str(ps.get("state") or "")
        if st_s == "failed":
            if not frozen:
                failed_gate = str(ps.get("failedGate") or "post-sweep")
            frozen = True
        elif st_s in ("pending", "running"):
            site_sha, app_sha = str(ps.get("siteSha") or ps.get("sha") or ""), str(ps.get("appSha") or "")
            ver = str(ps.get("version") or e.get("shippedVersion") or "")
            rel_keys.add(("sha", site_sha, app_sha) if (site_sha or app_sha) else ("ver", ver) if ver else ("id", str(e.get("id") or "")))
            at_dt = L._parse_iso(str(ps.get("queuedAt") or e.get("shippedAt") or ""))
            if at_dt is not None:
                age = max(0.0, (cur_now - at_dt).total_seconds())
                oldest = age if oldest is None or age > oldest else oldest
    n = len(rel_keys)
    age_over = oldest is not None and oldest >= float(max_age)
    count_over = n >= max_rel
    reason = ""
    if frozen:
        reason = f"a post-deploy sweep FAILED ({failed_gate}): narrow releases are frozen until it is repaired"
    elif count_over:
        reason = f"the post-sweep debt cap is reached ({n}/{max_rel} unswept narrow releases)"
    elif age_over:
        reason = f"the post-sweep age cap is reached ({int((oldest or 0.0) // 60)}m >= {max_age // 60}m)"
    return {"frozen": frozen, "unsweptReleases": n, "oldestAgeS": round(oldest, 1) if oldest is not None else None,
            "forceFull": frozen or count_over or age_over, "reason": reason}


def read_release_line() -> list[dict] | None:
    """Every entry of the release line (the Cloudflare release room), or None when it cannot be read: no room on
    this checkout (a local remote), the network, a reply this script does not know."""
    try:
        L = lock_mod()
        if L._release_backend(ISABI) != "cloudflare":
            return None
        res = L._cf_request("GET", "/queue")
    except (Exception, SystemExit):  # noqa: BLE001 - unreadable is an answer here, never a crash
        return None
    raw = res.get("entries") if isinstance(res, dict) else None
    if not isinstance(raw, list):
        return None
    return [item["entry"] for item in raw if isinstance(item, dict) and isinstance(item.get("entry"), dict)]


def narrow_allowed() -> tuple[bool, str]:
    """May a release that ran its lane's checks only go out now? No while the sweep debt is at its cap, a sweep has
    failed, or the line cannot be read (the debt is unknown then)."""
    line = read_release_line()
    if line is None:
        return False, "the release line cannot be read, so the sweep debt is unknown"
    debt = sweep_debt(line)
    return (not debt["forceFull"]), str(debt["reason"])


def _committed_json(rel: str) -> dict:
    res = git(["cat-file", "blob", f"HEAD:{rel}"], check=False)
    try:
        doc = json.loads(res.stdout) if (res.returncode == 0 and res.stdout) else {}
    except ValueError:
        doc = {}
    return doc if isinstance(doc, dict) else {}


def _committed_gate_list(name: str) -> tuple[tuple[str, str, str], ...]:
    """A top-level list of (repo, script, interpreter) in HEAD:build/sync_app.py, read as text (AST); () when it
    is not there or not a plain literal."""
    res = git(["cat-file", "blob", "HEAD:build/sync_app.py"], check=False)
    if res.returncode != 0 or not res.stdout:
        return ()
    try:
        tree = ast.parse(res.stdout)
    except SyntaxError:
        return ()
    for node in tree.body:
        names: list[str] = []
        val_node = None
        if isinstance(node, ast.Assign):
            names, val_node = [t.id for t in node.targets if isinstance(t, ast.Name)], node.value
        elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
            names, val_node = [node.target.id], node.value
        if val_node is None or name not in names:
            continue
        try:
            val = ast.literal_eval(val_node)
        except (ValueError, TypeError, SyntaxError):
            continue
        if isinstance(val, (list, tuple)) and val and all(
            isinstance(x, (list, tuple)) and len(x) == 3 and all(isinstance(y, str) for y in x) for x in val
        ):
            return tuple((x[0], x[1], x[2]) for x in val)
    return ()


def lane_gates(lane: str) -> tuple[tuple[str, str, str], ...]:
    """The checks a lane runs after its suite: every seed release gate the gate manifest does not give to other
    industries only, then (sibling lanes) the release gates the manifest gives by name to an industry the lane
    walks. A gate the manifest does not list covers every industry."""
    gates_doc = _committed_json("build/gate_manifest.json").get("gates")
    gates_doc = gates_doc if isinstance(gates_doc, dict) else {}

    def covers(repo: str, rel: str):
        entry = gates_doc.get(f"{repo}/{rel}")
        c = entry.get("covers") if isinstance(entry, dict) else "all"
        return c if isinstance(c, list) else "all"

    walk = set(lane_industries(lane))
    out = [g for g in seed_release_gates() if covers(g[0], g[1]) == "all" or walk & set(covers(g[0], g[1]))]
    if lane != "mfg":
        seen = {(g[0], g[1]) for g in out}
        for g in _committed_gate_list("RELEASE_GATES"):
            c = covers(g[0], g[1])
            if c != "all" and walk & set(c) and (g[0], g[1]) not in seen:
                out.append(g)
                seen.add((g[0], g[1]))
    return tuple(out)


def plan_data_release(hm: dict | None = None, *, setting: frozenset | None = None) -> dict:
    """Which lane the seeds on disk go out in, and how they are checked.
    {on, lane, narrow, carry, industries, walk, companies, gates, industriesHash, note}:
      lane   "" (the release as before the lanes), "mfg" or one sibling lane
      narrow the lane runs its own checks only, and the release then owes the sweep
      carry  the release commit also names the new industries seed
      note   why a change that is there is not carried, or why a lane runs everything."""
    setting = data_lanes_setting() if setting is None else setting
    plan = {"on": bool(setting), "lane": "", "narrow": False, "carry": False, "industries": [], "walk": [],
            "companies": "all", "gates": (), "industriesHash": "", "note": ""}
    if not setting:
        return plan
    fp = data_footprint(hm)
    plan["industriesHash"] = fp["industriesHash"]
    sib = fp["siblings"]
    if fp["mfg"] and not fp["siblingsChanged"]:
        plan.update(lane="mfg", industries=["mfg"])
        if "mfg" in setting:
            ok, why = narrow_allowed()
            if ok:
                plan.update(narrow=True, walk=lane_industries("mfg"), gates=lane_gates("mfg"))
            else:
                plan["note"] = f"the Manufacturing lane runs every check: {why}"
        return plan
    if not fp["siblingsChanged"]:
        return plan
    if fp["mfg"]:
        plan["note"] = ("the sibling-industry seed changed together with the Manufacturing seeds: one lane at a time "
                        "(release the Manufacturing top-up, then the sibling top-up)")
    elif sib == "all" or not sib:
        plan["note"] = f"the sibling-industry change cannot be given to one industry: {fp['why'] or 'unknown rows'}"
    elif len(sib) > 1:
        plan["note"] = ("the sibling-industry change touches " + ", ".join(LANE_LABELS[s] for s in sib)
                        + ": more than one industry goes the code line")
    elif sib[0] not in setting:
        plan["note"] = f"the {LANE_LABELS[sib[0]]} lane is switched off ({DATA_LANES_ENV})"
    else:
        ok, why = narrow_allowed()
        if not ok:
            plan["note"] = f"the {LANE_LABELS[sib[0]]} lane is closed for now: {why}"
        else:
            plan.update(lane=sib[0], narrow=True, carry=True, industries=[sib[0]], walk=lane_industries(sib[0]),
                        companies=fp["companies"], gates=lane_gates(sib[0]))
    return plan


def _tree_key(repo: Path, sha: str, skip: frozenset, prefix: str = "") -> str:
    """A commit's files (mode, blob, path), without the paths in `skip`, as one short hash."""
    out = git(["ls-tree", "-r", sha, *(["--", prefix] if prefix else [])], cwd=repo).stdout
    keep = [ln for ln in out.splitlines() if ln.split("\t", 1)[-1] not in skip]
    return hashlib.sha256("\n".join(keep).encode("utf-8")).hexdigest()[:16]


def _lane_stamp_path(lane: str) -> Path:
    """Beside the D1 batch folder, not in it: the export stage empties that folder (export_d1_seed removes it whole),
    and `pages` reads the lane's pass after it for the batch log, as a full pass is read to clear a claim."""
    E, _ = mods()
    return E.OUT_DIR.parent / f"dataonly_lane_stamp_{lane}.json"


def _full_stamp_copy_path() -> Path:
    E, _ = mods()
    return E.OUT_DIR.parent / "dataonly_full_stamp.json"


def _expected_lane_stamp(plan: dict, core_h: str, recs_h: str, app_sha: str, site_sha: str) -> dict:
    """What a lane's pass stands for: the lane's own data as it is on disk, the code both repos ship (every file but
    the top-ups' data files and the release commit's two), and the checks. Not the other lanes' data and not the
    commit ids, so a release landing in another lane keeps this pass."""
    lane = str(plan["lane"])
    if lane == "mfg":
        data = {"coreHash": core_h, "recordsHash": recs_h,
                "dbSha": _file_sha10(ISABI_APP / "data" / "mfg.db"),
                "snapshotSha": _file_sha10(ISABI_APP / "data" / "mfg_snapshot.json"),
                "demo": [_file_sha10(_seed_file(f"demo_{k}")) for k in ("core", "records", "industries")]}
    else:
        data = {"industriesHash": _file_sha10(_seed_file("industries")),
                "legacyMapSha": _file_sha10(ISABI_APP / "data" / "industry_legacy_id_map.json")}
    idx = INDEX_MANIFEST_RE.sub(rb"\1", git(["cat-file", "blob", f"{site_sha}:app/index.html"], text=False).stdout)
    return {
        "v": 1,
        "lane": lane,
        "walk": list(plan["walk"]),
        "data": data,
        "appCode": _tree_key(ISABI_APP, app_sha, _APP_DATA_PATHS),
        "siteCode": _tree_key(ISABI, site_sha, _SITE_DATA_PATHS, "app") + ":" + sha10(idx),
        "gates": [f"{r}:{p}" for r, p, _ in plan["gates"]],
    }


@contextlib.contextmanager
def _suite_env(plan: dict | None):
    """The gate filter for the suite and the gates: the lane's industries when it runs narrow; nothing inherited
    while the lanes are on (a full run must walk everything to owe no sweep). Lanes off: the environment as it is."""
    if not (plan and plan.get("on")):
        yield
        return
    saved = {k: os.environ.get(k) for k in _GATE_FILTER_ENV}
    try:
        for k in _GATE_FILTER_ENV:
            os.environ.pop(k, None)
        if plan.get("narrow"):
            os.environ["ISABI_GATE_INDUSTRIES"] = ",".join(plan["walk"])
        yield
    finally:
        for k, v in saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


def _lane_text(plan: dict) -> str:
    return f"{LANE_LABELS.get(plan['lane'], plan['lane'])} data lane (walks {', '.join(plan['walk'])}; {len(plan['gates'])} gates)"


def _full_stamp_passed() -> bool:
    """Did the whole desktop suite and every seed gate pass, with no gate filter in force, for the seeds on disk and
    the two commits as they are?"""
    try:
        expected = _expected_suite_stamp(sha10(_seed_file("core").read_bytes()), sha10(_seed_file("records").read_bytes()))
    except (OSError, subprocess.CalledProcessError):
        return False
    for path in (_full_stamp_copy_path(), _suite_stamp_path()):   # the copy outlives the export stage
        try:
            saved = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if (isinstance(saved, dict) and saved.get("passed") is True and saved.get("unfiltered") is True
                and all(saved.get(k) == expected[k] for k in expected)):
            return True
    return False


_SEED_HASH_KEYS = ("coreHash", "recordsHash", "industriesHash")


def _live_manifest_or_none() -> dict | None:
    try:
        lm = live_manifest()
    except (Exception, SystemExit):  # noqa: BLE001 - offline, or a manifest that does not parse
        return None
    return lm if isinstance(lm, dict) else None


def release_sweep_claim() -> dict | None:
    """Does the release at HEAD owe the post-deploy sweep? {lane, mode, industries, carried} when a release commit that is
    not live yet says it ran its lane's checks only (its Data-Lane trailer), or when HEAD names another industries
    seed than the one that is live; None otherwise, and for a Manufacturing release that passed everything after
    all (the full stamp). Measured against the live site, so a release commit that reached origin/main before it
    was deployed is still seen; with the site unreadable, the unpushed release commits and the recent ones no
    shipped entry on the line covers."""
    hm = head_manifest()
    live = _live_manifest_or_none()
    shas = [ln.strip() for ln in (git(["log", "-n", "30", "--format=%H", "HEAD", "--", "app/js/seed_manifest.js"], check=False).stdout or "").splitlines() if ln.strip()]

    def trailers(sha: str) -> list:
        return _LANE_TRAILER_RE.findall(git(["show", "-s", "--format=%B", sha], check=False).stdout or "")

    claims: list = []
    if live is not None:
        if all(str(hm.get(k) or "") == str(live.get(k) or "") for k in _SEED_HASH_KEYS):
            return None  # what HEAD names is what is live
        carried = str(hm.get("industriesHash") or "") != str(live.get("industriesHash") or "")
        for sha in shas:
            blob = git(["cat-file", "blob", f"{sha}:app/js/seed_manifest.js"], check=False)
            m_at = MANIFEST_RE.search(blob.stdout or "") if blob.returncode == 0 else None
            try:
                man_at = json.loads(m_at.group(1)) if m_at else None
            except ValueError:
                man_at = None
            if isinstance(man_at, dict) and all(str(man_at.get(k) or "") == str(live.get(k) or "") for k in _SEED_HASH_KEYS):
                break  # this commit and everything before it is live
            claims += trailers(sha)
    else:
        # What is live cannot be told. A release commit counts when it is not on origin/main yet, or when it is
        # recent (a day) and no shipped entry on the release line covers it: a narrowed commit that was pushed but
        # never deployed must not slip through under a later commit, while an old lane release, long live and
        # swept, must not turn every later Manufacturing top-up into a release that owes the sweep.
        orig = git(["cat-file", "blob", "refs/remotes/origin/main:app/js/seed_manifest.js"], check=False)
        have_origin = orig.returncode == 0 and bool(MANIFEST_RE.search(orig.stdout or ""))
        if have_origin:
            carried = str(parse_manifest(orig.stdout).get("industriesHash") or "") != str(hm.get("industriesHash") or "")
            out_log = git(["log", "--format=%H", "refs/remotes/origin/main..HEAD", "--", "app/js/seed_manifest.js"], check=False)
            unpushed = set((out_log.stdout or "").split()) if out_log.returncode == 0 else set(shas)
        else:
            # No origin to measure against: did the newest release commit itself change the industries seed?
            prev = git(["cat-file", "blob", f"{shas[1]}:app/js/seed_manifest.js"], check=False) if len(shas) > 1 else None
            m_prev = MANIFEST_RE.search(prev.stdout or "") if (prev is not None and prev.returncode == 0) else None
            try:
                prev_ind = str(json.loads(m_prev.group(1)).get("industriesHash") or "") if m_prev else None
            except ValueError:
                prev_ind = None
            carried = prev_ind is not None and prev_ind != str(hm.get("industriesHash") or "")
            unpushed = set(shas[:1])
        line = read_release_line()
        covering = [str((e.get("site") or {}).get("sha") or "") for e in (line or ()) if isinstance(e, dict) and e.get("state") == "shipped"]
        covering = [c for c in covering if re.fullmatch(r"[0-9a-f]{40}", c)]
        day_ago = time.time() - 86400   # (by committer date: a backdated commit reads as old; a later full run covers it)
        for sha in shas:
            if sha not in unpushed:
                ct = (git(["show", "-s", "--format=%ct", sha], check=False).stdout or "").strip()
                if not ct.isdigit() or int(ct) < day_ago:
                    continue
                if any(git(["merge-base", "--is-ancestor", sha, c], check=False).returncode == 0 for c in covering):
                    continue
            claims += trailers(sha)
    if not claims and not carried:
        return None
    lanes = [c[0] for c in claims]
    if not carried and all(ln == "mfg" for ln in lanes) and _full_stamp_passed():
        return None
    lane = next((ln for ln in lanes if ln != "mfg"), lanes[0] if lanes else "")
    return {"lane": lane, "mode": "unchecked" if any(c[1] == "unchecked" for c in claims) else "narrowed",
            "industries": [i for i in DATA_LANES if i in set(lanes)], "carried": bool(carried)}


_STAGE_STATE = {"upload": "Nothing was written", "r2": "The seeds were not uploaded (the D1 delta may be applied already)",
                "pages": "Nothing was deployed (D1 and R2 may hold the new data already)"}


def app_release_problems(want: dict, *, lane: str = "") -> list[str]:
    """Why the post-deploy sweep could not test this release at isabi-app's HEAD; [] when it can. The sweep (and the
    code line's sync step after it) reads what isabi-app holds at the commit the debt names, so that commit must:
    sit on top of isabi-app's main and add only top-up data files (it reaches main unchanged, by a plain push);
    have nothing uncommitted under js/ or data/; hold the three seeds `want` names (coreHash, recordsHash,
    industriesHash); and carry a js/seed_manifest.js of its own that names them and its demo seeds (what
    sync_app.py's seed manifest check refuses otherwise)."""
    if not (ISABI_APP / ".git").exists():
        return ["isabi-app is not a git checkout"]
    out: list[str] = []
    git(["-c", "http.version=HTTP/1.1", "fetch", "--quiet", "origin", "main"], cwd=ISABI_APP, check=False)
    main_ref = "refs/remotes/origin/main"
    if git(["rev-parse", "--verify", "--quiet", main_ref], cwd=ISABI_APP, check=False).returncode != 0:
        out.append("isabi-app has no origin/main to measure its HEAD against")
    elif git(["merge-base", "--is-ancestor", main_ref, "HEAD"], cwd=ISABI_APP, check=False).returncode != 0:
        out.append("isabi-app's HEAD does not contain its origin/main (rebase the top-up commit onto it)")
    else:
        diff_files = [f.strip() for f in git(["diff", "--name-only", main_ref, "HEAD"], cwd=ISABI_APP).stdout.split("\n") if f.strip()]
        extra = [f for f in diff_files if f not in _APP_DATA_PATHS]
        if extra:
            out.append("isabi-app's HEAD carries more than top-up data over its main: " + ", ".join(extra[:6]))
        elif lane in SIBLING_LANES:
            other_lane = [f for f in diff_files if f not in _SIBLING_APP_DATA_PATHS]
            if other_lane:
                out.append(f"isabi-app's HEAD carries files outside the {LANE_LABELS[lane]} lane over its main: " + ", ".join(other_lane[:6]))
        elif lane == "mfg":
            other_lane = [f for f in diff_files if f not in _MFG_APP_DATA_PATHS]
            if other_lane:
                out.append("isabi-app's HEAD carries files outside the Manufacturing lane over its main: " + ", ".join(other_lane[:6]))
    dirty = [ln.strip() for ln in git(["status", "--porcelain", "--untracked-files=no", "--", "js", "data"], cwd=ISABI_APP).stdout.splitlines() if ln.strip()]
    if dirty:
        out.append("uncommitted in isabi-app: " + ", ".join(dirty[:6]))

    def blob10(rel: str) -> str:
        res = git(["cat-file", "blob", f"HEAD:{rel}"], cwd=ISABI_APP, text=False, check=False)
        return sha10(res.stdout) if (res.returncode == 0 and res.stdout) else ""

    man_res = git(["cat-file", "blob", "HEAD:js/seed_manifest.js"], cwd=ISABI_APP, check=False)
    m_app = MANIFEST_RE.search(man_res.stdout or "") if man_res.returncode == 0 else None
    try:
        app_man = json.loads(m_app.group(1)) if m_app else None
    except ValueError:
        app_man = None
    if not isinstance(app_man, dict):
        out.append("isabi-app's HEAD holds no readable js/seed_manifest.js")
        app_man = {}
    for kind, key in (("core", "coreHash"), ("records", "recordsHash"), ("industries", "industriesHash")):
        h = str(want.get(key) or "")
        if not h:
            continue
        if blob10(f"js/seed_{kind}.json") != h:
            out.append(f"isabi-app's HEAD does not hold the {kind} seed this release names ({h})")
        if app_man and str(app_man.get(key) or "") != h:
            out.append(f"isabi-app's own js/seed_manifest.js names {key} {app_man.get(key)!r}, not {h}")
        for url_key in (kind, "api" + kind.capitalize()):
            if app_man.get(url_key) and not str(app_man[url_key]).endswith(f"?d={h}"):
                out.append(f"isabi-app's own js/seed_manifest.js: {url_key} does not end with ?d={h}")
    for kind in ("core", "records", "industries"):
        dh = str(app_man.get(f"demo{kind.capitalize()}Hash") or "")
        if dh and blob10(f"js/seed_demo_{kind}.json") != dh:
            out.append(f"isabi-app's HEAD does not hold the demo {kind} seed its manifest names ({dh})")
    return out


def require_narrow_release_allowed(stage: str = "upload", holder: str = "") -> dict | None:
    """Right before each live write (upload, r2, pages) of a release that owes the sweep (None for any other):
      * it goes no further while a sweep stands failed, the line cannot be read, or (until its own debt is on the
        line) the debt cap is reached;
      * nor when the sweep could not test it at isabi-app's HEAD (app_release_problems), or its industries seed no
        longer changes its own lane only against what is live;
      * then its debt goes on the line, before the first byte is written: D1 rows and the R2 seed keys are read by
        the live Functions before the site is deployed. One entry per release commit, never taken back.
    Returns the claim with the entry's id."""
    claim = release_sweep_claim()
    if claim is None:
        return None
    label = LANE_LABELS.get(claim["lane"], "data")
    state = _STAGE_STATE.get(stage, _STAGE_STATE["upload"])
    head = head_sha()
    # (whose debt an entry is, and whether HEAD is behind, are read against origin/main as it is now; best effort)
    git(["-c", "http.version=HTTP/1.1", "fetch", "--quiet", "origin", "main"], check=False)
    line = read_release_line()
    if line is None:
        ok, why = False, "the release line cannot be read, so the sweep debt is unknown"
    else:
        debt = sweep_debt(line)
        seeds_now = _release_seeds()
        mine = any(_is_own_debt(e, seeds_now, head) for e in line)
        # A failed sweep stops every narrow release; the count and age caps no longer stop one that is counted already.
        ok, why = (not debt["frozen"] and (mine or not debt["forceFull"])), str(debt["reason"])
    if not ok:
        if claim["lane"] == "mfg":
            full_hint = "run `check` (it runs every check now), then this stage again"
        elif line is not None and debt["frozen"]:
            # (a failed sweep is not run again: only a full release through the code line clears it)
            full_hint = "push the top-up's isabi-app commit and release it through the code line (its full run clears the failed sweep)"
        else:
            full_hint = ("wait for the sweep (it runs when the PC is idle: python build/release_batch.py post-sweep), "
                         "or push the top-up's isabi-app commit and release it through the code line")
        raise SystemExit(
            f"ABORT: this release ran the {label} lane's checks only and would owe the post-deploy sweep, but {why}. "
            f"{state}; {full_hint}."
        )
    if claim["carried"] and (not claim["lane"] or claim["lane"] == "mfg"):
        if git(["merge-base", "--is-ancestor", "refs/remotes/origin/main", "HEAD"], check=False).returncode == 1:
            raise SystemExit(
                "ABORT: HEAD is behind origin/main, which names a newer industries seed (another release landed): reset to "
                f"origin/main and run commit again. {state}."
            )
        raise SystemExit(
            "ABORT: the release commit carries a new industries seed but no Data-Lane line (its message was rewritten, "
            f"or it was not made by the commit stage): reset to origin/main and run commit again. {state}."
        )
    hm = head_manifest()
    problems = app_release_problems(hm, lane=claim["lane"])
    for kind, key in (("core", "coreHash"), ("records", "recordsHash"), ("industries", "industriesHash")):
        if hm.get(key) and _file_sha10(_seed_file(kind)) != hm[key]:
            problems.append(f"js/seed_{kind}.json on disk in isabi-app is not the one this release names ({hm[key]})")
    if problems:
        raise SystemExit(
            "ABORT: the post-deploy sweep this release owes could not test it at isabi-app's HEAD: " + "; ".join(problems[:5])
            + f". Commit the top-up's files in isabi-app, on top of its main, first. {state}."
        )
    if claim["carried"]:
        live = _live_manifest_or_none()
        if live is None:
            orig = git(["cat-file", "blob", "refs/remotes/origin/main:app/js/seed_manifest.js"], check=False)
            live = parse_manifest(orig.stdout) if (orig.returncode == 0 and MANIFEST_RE.search(orig.stdout or "")) else None
        live_ind = str((live or {}).get("industriesHash") or "")
        if live_ind != str(hm.get("industriesHash") or ""):
            base = _live_industries_seed(live_ind)
            fp = industries_seed_footprint(base, _seed_file("industries").read_bytes()) if base is not None else {"industries": "all", "why": "the live industries seed is not in isabi-app's history"}
            if fp["industries"] != [claim["lane"]]:
                got = fp["industries"] if fp["industries"] == "all" else ", ".join(LANE_LABELS[i] for i in fp["industries"]) or "nothing"
                raise SystemExit(
                    f"ABORT: against the industries seed that is live now ({live_ind or '?'}) this release changes {got}, not "
                    f"{label} only ({fp.get('why') or 'another release landed, or the seed was built on an older one'}): run the "
                    f"top-up again on the live seed. {state}."
                )
    # (read once more right before the write: a sweep can fail while the checks above run)
    line = read_release_line()
    if line is None or sweep_debt(line)["frozen"]:
        raise SystemExit(
            f"ABORT: this release ran the {label} lane's checks only and would owe the post-deploy sweep, but "
            + ("the release line cannot be read" if line is None else str(sweep_debt(line)["reason"])) + f". {state}."
        )
    reg = register_sweep_debt(claim, head, holder, state=state)
    print(f"Post-deploy sweep owed: {reg['id']} is on the release line"
          + ("" if reg["created"] else " (moved to the commits as they are now)" if reg["moved"] else " (already there)") + ".", flush=True)
    return {**claim, "entry": reg["id"]}


def _app_head_sha() -> str:
    if not (ISABI_APP / ".git").exists():
        return ""
    sha = git(["rev-parse", "HEAD"], cwd=ISABI_APP, check=False).stdout.strip()
    return sha if re.fullmatch(r"[0-9a-f]{40}", sha) else ""


def _release_seeds(hm: dict | None = None) -> dict:
    hm = hm if hm is not None else head_manifest()
    return {k: str(hm.get(k) or "") for k in _SEED_HASH_KEYS}


def _is_own_debt(entry: dict, seeds: dict, head: str) -> bool:
    """Is this line entry the debt of the release at `head`? It names the same seeds and its sweep is still owed,
    and either it names this very release commit, or it is still pending and its release commit never reached
    origin/main (this release, committed again since: a rebase). An entry whose commit is on main, or that a sweep
    is running on, belongs to a release that went out: the same seeds released again owe a sweep of their own."""
    if not (isinstance(entry, dict) and entry.get("state") == "shipped"
            and isinstance(entry.get("dataLane"), dict) and entry["dataLane"].get("seeds") == seeds
            and isinstance(entry.get("postDeploySweep"), dict)
            and entry["postDeploySweep"].get("state") in ("pending", "running")):
        return False
    site = str((entry.get("site") or {}).get("sha") or "")
    if site == head:
        return True
    if entry["postDeploySweep"].get("state") != "pending" or not re.fullmatch(r"[0-9a-f]{40}", site):
        return False
    # A commit from before a rebase is never an ancestor of the commit made again; an earlier release always is
    # (this holds even where origin/main is stale). Exit 1 = known here and not an ancestor; anything else (an
    # ancestor, or a commit this checkout does not hold: another PC's release) is not ours.
    if git(["merge-base", "--is-ancestor", site, head], check=False).returncode != 1:
        return False
    return git(["merge-base", "--is-ancestor", site, "refs/remotes/origin/main"], check=False).returncode == 1


def _sweep_debt_entry(claim: dict, head: str, holder: str = "") -> dict:
    L = lock_mod()
    app_head = _app_head_sha()
    now = L._now()
    now_iso = L._iso(now)
    label = LANE_LABELS.get(claim["lane"], "data")
    who = holder or f"data-only release ({socket.gethostname()})"
    return {
        "id": f"{now.strftime('%Y%m%dT%H%M%SZ')}-data{head[:8]}",
        "state": "shipped",
        "holder": who,
        "pc": socket.gethostname(),
        "summary": f"{label} data top-up ({'no checks run' if claim['mode'] == 'unchecked' else 'its lane checks only'})",
        "queuedAt": now_iso,
        "shippedAt": now_iso,
        "shippedBy": who,
        "shippedVersion": "",
        "releaseScope": "data",
        "releaseTier": "data",
        "dataLane": {"lane": claim["lane"], "mode": claim["mode"], "industries": list(claim["industries"]),
                     "seeds": _release_seeds()},
        "site": {"sha": head},
        **({"app": {"sha": app_head}} if app_head else {}),
        "postDeploySweep": {"state": "pending", "siteSha": head, "queuedAt": now_iso, **({"appSha": app_head} if app_head else {})},
    }


def register_sweep_debt(claim: dict, head: str, holder: str = "", *, state: str = "Nothing was written") -> dict:
    """Put the release on the line as shipped with its sweep pending, before its first live write: no release that
    ran its lane's checks only serves a byte without its debt on record. One entry per release, found again by the
    seeds it names: a later stage, or the same stage run again, finds it, and when the release commit or the
    isabi-app commit was rebased since (the guard asks for that when isabi-app's main moved) the entry is moved to
    the commits as they are now, so the sweep finds them on main. It is never taken back: a release that stops
    half-way has data live. {id, created, moved}."""
    L = lock_mod()
    seeds = _release_seeds()
    app_head = _app_head_sha()
    try:
        if L._release_backend(ISABI) != "cloudflare":
            raise RuntimeError("this checkout has no release room")
        for _attempt in range(3):
            res = L._cf_request("GET", "/queue")
            items = res.get("entries") if isinstance(res, dict) else None
            if not isinstance(items, list):
                raise RuntimeError("the release line cannot be read")
            item = next((it for it in items if isinstance(it, dict) and _is_own_debt(it.get("entry"), seeds, head)), None)
            if item is None:
                entry = _sweep_debt_entry(claim, head, holder)
                made = L._cf_request("POST", "/queue/cas", {"entryId": entry["id"], "expectedVersion": "", "entry": entry})
                if made.get("swapped"):
                    return {"id": entry["id"], "created": True, "moved": False}
                continue  # written under this id in the same second: read again
            cur = item["entry"]
            ps = cur["postDeploySweep"]
            same = (cur.get("site") or {}).get("sha") == head and str((cur.get("app") or {}).get("sha") or "") == app_head
            if same or ps.get("state") == "running":   # a sweep that runs on it is left alone
                return {"id": str(cur.get("id") or item.get("id")), "created": False, "moved": False}
            fresh = _sweep_debt_entry(claim, head, holder)   # what this release says now (its lane, how it was checked)
            moved = dict(cur, site={"sha": head}, postDeploySweep={**ps, "siteSha": head, **({"appSha": app_head} if app_head else {})},
                         dataLane=fresh["dataLane"], summary=fresh["summary"], **({"app": {"sha": app_head}} if app_head else {}))
            done = L._cf_request("POST", "/queue/cas", {"entryId": moved["id"], "expectedVersion": str(item.get("version") or ""), "entry": moved})
            if done.get("swapped"):
                return {"id": moved["id"], "created": False, "moved": True}
        raise RuntimeError("the release line kept changing under this entry")
    except (Exception, SystemExit) as exc:  # noqa: BLE001
        raise SystemExit(
            f"ABORT: the post-deploy sweep this release owes could not be put on the release line ({exc}). "
            f"{state}; run this stage again."
        ) from None


def log_data_lane(rec: dict) -> None:
    """One line in the batch log per data release that went out in a lane (event data_lane). Best effort."""
    try:
        raw = (os.environ.get(BATCH_LOG_ENV) or "").strip()
        p = Path(raw) if raw else (Path.home() / ".theo" / "isabi-release-batches.log")
        p.parent.mkdir(parents=True, exist_ok=True)
        with open(p, "a", encoding="utf-8") as fh:
            fh.write(json.dumps(rec, ensure_ascii=False) + "\n")
    except OSError:
        pass


def _extract_tar_bytes(tar_bytes: bytes, dest: Path, strip_prefix: str = "") -> None:
    if not tar_bytes:
        return
    dest_res = dest.resolve()
    with tarfile.open(fileobj=io.BytesIO(tar_bytes), mode="r:") as tf:
        for member in tf.getmembers():
            if member.issym() or member.islnk():
                raise SystemExit(f"ABORT: link entry not allowed in git archive: {member.name!r}")
            raw_name = member.name or ""
            if "\\" in raw_name or raw_name.startswith("/"):
                raise SystemExit(f"ABORT: unsafe path in git archive: {member.name!r}")
            rel = raw_name
            while rel.startswith("./"):
                rel = rel[2:]
            if strip_prefix:
                if not rel.startswith(strip_prefix):
                    continue
                rel = rel[len(strip_prefix):]
            if not rel or rel == ".":
                continue
            raw_parts = [p for p in rel.split("/") if p]
            if any(p == ".." for p in raw_parts) or os.path.isabs(rel):
                raise SystemExit(f"ABORT: unsafe path in git archive: {member.name!r}")
            norm_rel = os.path.normpath(rel)
            if os.path.isabs(norm_rel) or norm_rel == ".." or norm_rel.startswith(".." + os.sep):
                raise SystemExit(f"ABORT: unsafe path in git archive: {member.name!r}")
            target = (dest_res / norm_rel).resolve()
            if target != dest_res and not target.is_relative_to(dest_res):
                raise SystemExit(f"ABORT: path escapes suite sandbox: {member.name!r}")
            if member.isdir():
                target.mkdir(parents=True, exist_ok=True)
            elif member.isreg():
                target.parent.mkdir(parents=True, exist_ok=True)
                src_f = tf.extractfile(member)
                if src_f is not None:
                    with src_f:
                        target.write_bytes(src_f.read())


def _node_runtime() -> tuple[str, dict] | None:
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


def _run_node_suite(suite_cwd: Path) -> int:
    rt = _node_runtime()
    if rt is None:
        raise SystemExit("ABORT: node runtime not found for build/verify_mfg.mjs (install Node or VS Code, or pass --skip-suite)")
    node_exe, node_env = rt
    r = subprocess.run([node_exe, "build/verify_mfg.mjs"], cwd=str(suite_cwd), env=node_env, check=False)
    return int(r.returncode)


def _run_seed_release_gates(suite_cwd: Path, gates: tuple | None = None) -> None:
    """Run all seed- and mfg.db-sensitive RELEASE_GATES against the isolated candidate sandbox (`gates`: a data
    lane's own list instead)."""
    for repo, rel, interp in (seed_release_gates() if gates is None else gates):
        gate_cwd = suite_cwd if repo == "isabi-app" else ISABI
        script_path = gate_cwd / Path(rel)
        if not script_path.is_file():
            print(f"[data-only] SKIP: seed release gate {repo}/{rel} is not in candidate sandbox")
            continue
        if interp == "python":
            exe, env = sys.executable, dict(os.environ)
        else:
            rt = _node_runtime()
            if rt is None:
                raise SystemExit(f"ABORT: node runtime not found for seed release gate {repo}/{rel}")
            exe, env = rt
        env["ISABI_APP_SRC"] = str(suite_cwd)
        env["PYTHON"] = sys.executable
        env["PYTHONDONTWRITEBYTECODE"] = "1"
        if repo == "isabi-app":
            env.pop("ISABI_ROOT", None)
            env.pop("ISABI_NAMES_REQUIRE_REPO", None)
        else:
            env["ISABI_ROOT"] = str(ISABI)
        # The gate's own clock (build/_gate_clock.py, owner 2026-12-08): the 5 Dec top-up lost
        # verify_multi_slip_stepper.mjs twice to 600 s and 1800 s spent queued for the browser, for 2 min of work.
        if str(Path(__file__).resolve().parent) not in sys.path:
            sys.path.insert(0, str(Path(__file__).resolve().parent))
        import _gate_clock as GC  # noqa: PLC0415
        chk = GC.run_gate_process([exe, rel], cwd=str(gate_cwd), env=env, timeout_s=gate_timeout_s())
        if chk.timed_out:
            queued = f" (plus {chk.queued_s:.0f} s queued for the browser, {chk.credited_s:.0f} s of it not counted)" if chk.queued_s >= 1 else ""
            raise SystemExit(f"ABORT: seed release gate {repo}/{rel} timed out after {gate_timeout_s()} s{queued}")
        if chk.returncode != 0:
            if chk.stdout:
                print(chk.stdout[-4000:], file=sys.stderr)
            if chk.stderr:
                print(chk.stderr[-4000:], file=sys.stderr)
            raise SystemExit(f"ABORT: seed release gate {repo}/{rel} failed with exit {chk.returncode}")
        tail = (chk.stdout.strip().splitlines() or ["(no output)"])[-1]
        print(f"[data-only] OK: seed release gate {repo}/{rel}: {tail}", flush=True)


def _build_candidate_manifest_and_index(hm: dict, core: bytes, recs: bytes, core_h: str, recs_h: str, ind_h: str = "",
                                        index_i: str = "") -> tuple[dict, bytes, bytes, str]:
    """`ind_h`: the release also carries a new industries seed (a sibling data lane), and the manifest then names it.
    `index_i` (or `ind_h`): app/index.html loads the manifest under `...&d=<coreHash>&i=<industries hash>`. With the
    Manufacturing seeds unchanged the `d=` alone would leave the URL, and so every installed device's cached
    manifest, as it was; with the lanes on every release writes it, so the URL always names both seeds."""
    snap_gen = ""
    try:
        with open(ISABI_APP / "data" / "mfg_snapshot.json", encoding="utf-8") as fh:
            m_gen = re.search(r'"generated_at"\s*:\s*"([^"]+)"', fh.read(400))
        snap_gen = m_gen.group(1) if m_gen else ""
    except OSError:
        pass
    if not snap_gen:
        snap_gen = str(json.loads(core.decode("utf-8")).get("generated_at") or "")
    if not snap_gen:
        raise SystemExit("ABORT: cannot read generated_at of the new seed")
    new_m = dict(hm)  # keeps the committed keys and their order (industries and demo seeds stay as they are live)
    new_m["generated_at"] = snap_gen
    for key, val in (
        ("core", f"./js/seed_core.json?d={core_h}"), ("records", f"./js/seed_records.json?d={recs_h}"),
        ("apiCore", f"./api/seed/core?d={core_h}"), ("apiRecords", f"./api/seed/records?d={recs_h}"),
    ):
        if key in new_m:
            new_m[key] = val
    new_m["coreHash"] = core_h
    new_m["recordsHash"] = recs_h
    if ind_h:
        if not re.fullmatch(r"[0-9a-f]{10}", ind_h) or not new_m.get("industriesHash"):
            raise SystemExit("ABORT: the manifest at HEAD names no industries seed; a sibling data lane cannot add one")
        for key, val in (("industries", f"./js/seed_industries.json?d={ind_h}"), ("apiIndustries", f"./api/seed/industries?d={ind_h}")):
            if key in new_m:
                new_m[key] = val
        new_m["industriesHash"] = ind_h
        if "industries_generated_at" in new_m:
            try:
                with open(_seed_file("industries"), encoding="utf-8") as fh:
                    m_ind = re.search(r'"generated_at"\s*:\s*"([^"]+)"', fh.read(400))
            except OSError:
                m_ind = None
            if m_ind:
                new_m["industries_generated_at"] = m_ind.group(1)
    old_man = head_blob("app/js/seed_manifest.js")
    eol = b"\r\n" if b"\r\n" in old_man else b"\n"
    first_line = old_man.split(eol)[0]
    new_line = ("(typeof self!=='undefined'?self:window).__MFG_SEED_MANIFEST=" + json.dumps(new_m, ensure_ascii=False, separators=(",", ":")) + ";").encode("utf-8")
    man_bytes = first_line + eol + new_line + eol
    if parse_manifest(man_bytes.decode("utf-8")) != new_m:
        raise SystemExit("ABORT: generated manifest does not parse back")
    old_idx = head_blob("app/index.html")
    hits = INDEX_MANIFEST_RE.findall(old_idx)
    if len(hits) != 1:
        raise SystemExit(f"ABORT: app/index.html references seed_manifest.js {len(hits)} times; expected 1")
    i_param = ind_h or index_i
    if i_param and not re.fullmatch(r"[0-9a-f]{10}", i_param):
        raise SystemExit(f"ABORT: {i_param!r} is not an industries seed hash")
    tail = b"&amp;d=" + core_h.encode("ascii") + ((b"&amp;i=" + i_param.encode("ascii")) if i_param else b"")
    idx_bytes = INDEX_MANIFEST_RE.sub(lambda mo: mo.group(1) + tail, old_idx)
    return new_m, man_bytes, idx_bytes, snap_gen


# Source JS for the seed release gates (top-up of 2026-12-06).
# Since v19.6.525 sync_app.py ships app/js/*.js minified, each file headed `/* isabi-sync sha256:<hex> */`, and splits
# i18n.js into i18n.js + i18n_ar.js + i18n_fr.js, so after the isabi/app overlay the sandbox holds the shipped bundle.
# verify_mfg.mjs keeps testing that bundle. The seed release gates are written for the isabi-app source tree
# (sync_app.py runs them there) and several lift functions out of js/app.js by its source layout: verify_near_copy.mjs
# looks for `\n  function normTicketNo(` and stopped the first data-only top-up after the minify change. So the
# sandbox gets isabi-app's own js/**/*.js back before those gates, from the commit the suite stamp records, and only
# once every shipped file is shown to come from that source (its sync header, or a verbatim copy from an older shell).
# Archives are read with core.autocrlf=false, as the release line builds: the headers hash the LF source.
# Staged by the sandbox itself, never compared or replaced: the candidate manifest and the dev roster.
_SEED_GATE_KEEP_JS = frozenset({"js/seed_manifest.js", "js/local_dev_roster.js"})
# Shipped files built from js/i18n.js when sync_app.py splits it.
_SPLIT_LOCALE_JS = frozenset({"js/i18n_ar.js", "js/i18n_fr.js"})
# Retired files sync_app.py removes from the bundle itself; never compared either way.
_RETIRED_JS = frozenset({"js/seed_data.js"})
_HASHED_JS_RE = re.compile(r"^(js/[A-Za-z0-9_-]+)\.[0-9a-f]{10}\.js$")


def _synced_js_header(rel_posix: str, src_bytes: bytes, *, split_i18n: bool = False) -> bytes:
    """The header sync_app.py puts on each shipped app/js file. A copy of sync_app.expected_synced_js_header
    (verify_release_data_only.py holds the two equal), so this script never imports working-tree build code."""
    if rel_posix == "js/i18n.js" and split_i18n:
        domain = b"i18n-core-v1:"
    elif rel_posix == "js/i18n_ar.js":
        domain = b"i18n-ar-v1:"
    elif rel_posix == "js/i18n_fr.js":
        domain = b"i18n-fr-v1:"
    else:
        domain = b"js-v1:"
    return f"/* isabi-sync sha256:{hashlib.sha256(domain + src_bytes).hexdigest()} */\n".encode("ascii")


def _tar_js_files(arc: bytes, prefix: str, label: str) -> dict[str, bytes]:
    """The `<prefix>js/**/*.js` members of a git archive, keyed `js/...` and read into memory; others skipped."""
    out: dict[str, bytes] = {}
    with tarfile.open(fileobj=io.BytesIO(arc), mode="r:") as tf:
        for member in tf.getmembers():
            if member.issym() or member.islnk():
                raise SystemExit(f"ABORT: link entry not allowed in git archive: {member.name!r}")
            if not member.isfile():
                continue
            name = member.name or ""
            while name.startswith("./"):
                name = name[2:]
            if not name.startswith(prefix + "js/") or not name.endswith(".js"):
                continue
            rel = name[len(prefix):]
            parts = rel.split("/")
            if "\\" in rel or ":" in rel or ".." in parts or "" in parts:
                raise SystemExit(f"ABORT: unexpected path in {label} archive: {member.name!r}")
            fh = tf.extractfile(member)
            out[rel] = fh.read() if fh is not None else b""
    return out


def _app_source_js(app_sha: str) -> dict[str, bytes]:
    """isabi-app's js/**/*.js at `app_sha`, read into memory (no second copy of anything on disk)."""
    arc = git(["-c", "core.autocrlf=false", "archive", "--format=tar", app_sha, "--", "js/*.js"],
              cwd=ISABI_APP, text=False, check=True).stdout
    return _tar_js_files(arc, "", "isabi-app js")


def _check_bundle_from_app_source(shipped_js: dict[str, bytes], src_js: dict[str, bytes], app_sha: str) -> None:
    """Stop unless every shipped app/js file (from the isabi archive itself, not the sandbox, which already holds
    every source file) was built from `src_js`, and every source file was shipped: otherwise the seed gates would
    pass code that is not live."""
    skip = _SEED_GATE_KEEP_JS | _RETIRED_JS
    split = "js/i18n_ar.js" in shipped_js
    bad: list[str] = []
    for rel, body in sorted(shipped_js.items()):
        if rel in skip:
            continue
        hm_js = _HASHED_JS_RE.match(rel)
        if hm_js:
            canon_rel = f"{hm_js.group(1)}.js"
            if canon_rel not in shipped_js:
                bad.append(f"{rel} (hashed twin missing canonical {canon_rel})")
            elif body != shipped_js[canon_rel]:
                bad.append(f"{rel} (hashed twin differs from {canon_rel})")
            continue
        src = src_js.get("js/i18n.js" if rel in _SPLIT_LOCALE_JS else rel)
        if src is None:
            bad.append(f"{rel} (shipped, not in isabi-app; if the module was retired, git rm app/{rel} in isabi)")
            continue
        if body == src:
            continue
        if not body.startswith(_synced_js_header(rel, src, split_i18n=split)):
            bad.append(f"{rel} (shipped from other source)")
    for rel in sorted(set(src_js) - set(shipped_js) - skip):
        bad.append(f"{rel} (in isabi-app, not shipped)")
    if bad:
        more = f" (+{len(bad) - 12} more)" if len(bad) > 12 else ""
        raise SystemExit(
            f"ABORT: isabi-app {app_sha[:10]} is not the source of the shipped app/js bundle, so the seed release "
            f"gates would test code that is not live. Release the isabi-app change first, or align the two repos. "
            f"Differs: " + ", ".join(bad[:12]) + more
        )


def _restore_app_source_js(suite_dir: Path, src_js: dict[str, bytes]) -> tuple[int, int]:
    """Put isabi-app's source js/**/*.js over the shipped bundle and remove bundle-only *.js (the split locale
    files), keeping the candidate seed_manifest.js and the dev roster as staged. A hashed twin js/<name>.<10 hex>.js
    is what the shipped index.html loads (__MFG_ASSET_MAP), so it gets the same source (or the kept file) instead of
    being removed: removed, the page never started and every browser seed gate failed on `window.STATE` (the
    2026-12-11 top-up). Seed JSON and every other file are left alone. Returns (restored, removed)."""
    suite_res = suite_dir.resolve()
    restored = removed = 0
    js_dir = suite_dir / "js"
    if js_dir.is_dir():
        for p in sorted(js_dir.rglob("*.js")):
            rel = p.relative_to(suite_dir).as_posix()
            if not p.is_file() or rel in src_js or rel in _SEED_GATE_KEEP_JS:
                continue
            hm_twin = _HASHED_JS_RE.match(rel)
            canon = f"{hm_twin.group(1)}.js" if hm_twin else ""
            if canon in _SEED_GATE_KEEP_JS and (suite_dir / canon).is_file():
                p.write_bytes((suite_dir / canon).read_bytes())
                restored += 1
                continue
            if canon and canon in src_js:
                p.write_bytes(src_js[canon])
                restored += 1
                continue
            p.unlink()
            removed += 1
    for rel, data in sorted(src_js.items()):
        if rel in _SEED_GATE_KEEP_JS:
            continue
        dst = (suite_dir / rel).resolve()
        if not dst.is_relative_to(suite_res):
            raise SystemExit(f"ABORT: path escapes suite sandbox: {rel!r}")
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_bytes(data)
        restored += 1
    return restored, removed


def _index_i(plan: dict | None, hm: dict) -> str:
    """The `&i=` of app/index.html while the lanes are on: the industries seed the release's manifest names."""
    if not (plan and plan.get("on")):
        return ""
    val = str(plan.get("industriesHash") if plan.get("carry") else hm.get("industriesHash") or "")
    return val if re.fullmatch(r"[0-9a-f]{10}", val) else ""


def run_desktop_suite_against_new_seed(skip_suite: bool = False, plan: dict | None = None, *, keep_stamp: bool = True) -> None:
    """`plan` (plan_data_release): a lane that runs narrow walks its own industries, runs its own gates and keeps its
    own pass; any other plan, and none, is the whole suite and every seed gate as before. `keep_stamp=False` (the
    `lanes --rehearse` stage): run, never read or write a pass."""
    if skip_suite:
        print("[data-only] --skip-suite: skipping desktop regression suite gate.")
        return
    core = _seed_file("core").read_bytes()
    recs = _seed_file("records").read_bytes()
    core_h, recs_h = sha10(core), sha10(recs)
    hm = head_manifest()
    lane = plan if (plan and plan.get("narrow") and plan.get("lane")) else None
    if lane:
        site_sha = head_sha()
        app_sha = git(["rev-parse", "HEAD"], cwd=ISABI_APP).stdout.strip()
        expected = _expected_lane_stamp(lane, core_h, recs_h, app_sha, site_sha)
        stamp_path = _lane_stamp_path(lane["lane"])
        what = _lane_text(lane)
    else:
        expected = _expected_suite_stamp(core_h, recs_h)
        stamp_path = _suite_stamp_path()
        # Build from the commits the stamp records, never a HEAD read again later: a commit landing in either repo
        # while the suite runs (minutes) must not change what the seed gates test.
        app_sha, site_sha = expected["isabiAppHead"], expected["isabiHead"]
        what = "Desktop suite"
    if keep_stamp and stamp_path.is_file():
        try:
            saved = json.loads(stamp_path.read_text(encoding="utf-8"))
        except Exception:
            saved = {}
        if isinstance(saved, dict) and saved.get("passed") is True and all(saved.get(k) == expected[k] for k in expected):
            print(f"[data-only] {what} already passed for candidate seed {core_h}/{recs_h}; reusing stamp.")
            return
    _, man_bytes, idx_bytes, _ = _build_candidate_manifest_and_index(
        hm, core, recs, core_h, recs_h,
        ind_h=(str(lane["industriesHash"]) if (lane and lane.get("carry")) else ""), index_i=_index_i(plan, hm),
    )
    t_run = time.monotonic()
    tmp_dir = Path(tempfile.mkdtemp(prefix="isabi-dataonly-suite-"))
    try:
        app_arc = git(["-c", "core.autocrlf=false", "archive", "--format=tar", app_sha],
                      cwd=ISABI_APP, text=False, check=True).stdout
        _extract_tar_bytes(app_arc, tmp_dir)
        # The shipped bundle must be there: without it verify_mfg.mjs would test source, not what is live.
        site_arc = git(["-c", "core.autocrlf=false", "archive", "--format=tar", site_sha, "--", "app"],
                       cwd=ISABI, text=False, check=True).stdout
        _extract_tar_bytes(site_arc, tmp_dir, strip_prefix="app/")
        # isabi/app/js/local_dev_roster.js is intentionally emptied (`[]`) by sync_app.py for public deploys;
        # restore isabi-app's committed/local dev roster inside this disposable sandbox only so offline verify_mfg.mjs login works.
        local_roster = ISABI_APP / "js" / "local_dev_roster.js"
        if local_roster.is_file():
            (tmp_dir / "js").mkdir(parents=True, exist_ok=True)
            shutil.copy2(local_roster, tmp_dir / "js" / "local_dev_roster.js")
        else:
            head_roster = git(["cat-file", "blob", f"{app_sha}:js/local_dev_roster.js"], cwd=ISABI_APP, text=False, check=False)
            if head_roster.returncode == 0 and head_roster.stdout:
                (tmp_dir / "js").mkdir(parents=True, exist_ok=True)
                (tmp_dir / "js" / "local_dev_roster.js").write_bytes(head_roster.stdout)
        (tmp_dir / "data").mkdir(parents=True, exist_ok=True)
        for fn in ("mfg.db", "mfg_snapshot.json", "industry_legacy_id_map.json"):
            src_p = ISABI_APP / "data" / fn
            if src_p.is_file():
                shutil.copy2(src_p, tmp_dir / "data" / fn)
        (tmp_dir / "js").mkdir(parents=True, exist_ok=True)
        for seed_p in (ISABI_APP / "js").glob("seed_*.json"):
            if seed_p.is_file():
                shutil.copy2(seed_p, tmp_dir / "js" / seed_p.name)
        (tmp_dir / "js" / "seed_manifest.js").write_bytes(man_bytes)
        (tmp_dir / "index.html").write_bytes(idx_bytes)
        src_js = _app_source_js(app_sha)
        _check_bundle_from_app_source(_tar_js_files(site_arc, "app/", "isabi app"), src_js, app_sha)
        with _suite_env(plan):
            if lane:
                print(f"[data-only] Running the {what}: node build/verify_mfg.mjs with ISABI_GATE_INDUSTRIES="
                      f"{','.join(lane['walk'])} against candidate seed {core_h}/{recs_h}"
                      + (f" and industries seed {lane['industriesHash']}" if lane.get("carry") else "") + "...", flush=True)
            else:
                print(f"[data-only] Running desktop suite (node build/verify_mfg.mjs) against candidate seed {core_h}/{recs_h}...", flush=True)
            unfiltered = not any((os.environ.get(k) or "").strip() for k in _GATE_FILTER_ENV)
            rc = _run_node_suite(tmp_dir)
            if rc != 0:
                raise SystemExit(f"ABORT: desktop suite (node build/verify_mfg.mjs) failed with exit {rc} against candidate seed {core_h}/{recs_h}")
            restored, removed = _restore_app_source_js(tmp_dir, src_js)
            print(
                f"[data-only] Seed release gates read isabi-app source JS ({restored} file(s) restored over the "
                f"shipped bundle, {removed} bundle-only file(s) removed).",
                flush=True,
            )
            _run_seed_release_gates(tmp_dir, lane["gates"] if lane else None)
        secs = round(time.monotonic() - t_run, 1)
        if not keep_stamp:
            print(f"[data-only] {what} passed in {secs:.0f} s (rehearsal: no pass kept).", flush=True)
            return
        stamp_path.parent.mkdir(parents=True, exist_ok=True)
        stamp_payload = {**expected, "passed": True, "ts": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}
        if lane:
            stamp_payload.update(checkSecs=secs, isabiHead=site_sha, isabiAppHead=app_sha)
        else:
            stamp_payload["unfiltered"] = unfiltered  # no gate filter was in force (read by _full_stamp_passed only)
        stamp_path.write_text(json.dumps(stamp_payload, indent=2), encoding="utf-8")
        if not lane and plan and plan.get("on"):
            _full_stamp_copy_path().write_text(json.dumps(stamp_payload, indent=2), encoding="utf-8")
        print(f"[data-only] {what} passed and stamped for candidate seed {core_h}/{recs_h}"
              + (f" ({secs:.0f} s)." if lane else "."), flush=True)
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def require_current_namebook(core_bytes: bytes) -> None:
    """Since v19.6.270 the private seed carries the private name book (`namebook`, from isabi-app
    build/private_namebook.json). A seed packed without it would switch off every rule that reads real names on
    live, so a data release refuses it."""
    book_path = ISABI_APP / "build" / "private_namebook.json"
    if not book_path.exists():
        return
    want = {k: v for k, v in json.loads(book_path.read_text(encoding="utf-8")).items() if not k.startswith("_")}
    have = json.loads(core_bytes.decode("utf-8")).get("namebook")
    if have != want:
        raise SystemExit("ABORT: isabi-app/js/seed_core.json carries " + ("no" if have is None else "an out-of-date")
                         + " `namebook`; repack it with build/pack_seed_split.py (it must match build/private_namebook.json).")


def stage_check(skip_suite: bool = False) -> None:
    require_current_namebook(_seed_file("core").read_bytes())
    E, D = mods()
    env = D.build_env()
    ok, acct = D.ensure_logged_in(env)
    if not ok:
        raise SystemExit(2)
    r = D.run_wrangler(["d1", "execute", "isabi-ledger", "--remote", "--command", "SELECT COUNT(*) AS n FROM sales_tickets", "--json"], env, check=False)
    print("D1 read exit:", r.returncode, (r.stdout or "").strip()[-220:].replace("\n", " "))
    if r.returncode != 0:
        print((r.stderr or "")[-400:])
        raise SystemExit(3)
    print("account id found:", bool(acct), "| live store updatedAt:", live_updated_at())
    stage_status()
    plan = plan_data_release()
    _say_plan(plan)
    run_desktop_suite_against_new_seed(skip_suite=skip_suite, plan=plan)


def _say_plan(plan: dict) -> None:
    """One or two lines on the lane the seeds on disk go out in. Silent with the lanes off."""
    if not plan.get("on"):
        return
    if plan.get("narrow"):
        print(f"[data-only] {_lane_text(plan)}: its own checks only, then the post-deploy sweep is owed"
              + (f"; companies {', '.join(plan['companies'])}" if isinstance(plan.get("companies"), list) else "") + ".", flush=True)
    elif plan.get("lane"):
        print(f"[data-only] {LANE_LABELS[plan['lane']]} top-up: every check, as before the lanes.", flush=True)
    if plan.get("note"):
        print(f"[data-only] NOTE: {plan['note']}.", flush=True)


def _unswept_data_entries(line: list[dict]) -> list[dict]:
    out: list[dict] = []
    for e in line or ():
        if not isinstance(e, dict) or e.get("state") != "shipped" or e.get("stopwatchClaim"):
            continue
        if not isinstance(e.get("dataLane"), dict):
            continue
        ps = e.get("postDeploySweep")
        if isinstance(ps, dict) and str(ps.get("state") or "") in ("pending", "running", "failed"):
            out.append(e)
    return out


def forget_sweep_debt(entry_id: str, why: str = "") -> dict:
    """Clear the sweep debt of an abandoned data-lane release whose commits never reached origin/main and whose
    seeds are not live. Fails closed on an active lock, non-data entries, running/failed/ok sweeps, unreachable
    origin/main, shallow clones, commits present on origin/main, or seeds served live."""
    L = lock_mod()
    if L._release_backend(ISABI) != "cloudflare":
        raise SystemExit("ABORT: this checkout has no release room")
    try:
        res = L._cf_request("GET", "/queue")
    except (Exception, SystemExit) as exc:  # noqa: BLE001
        raise SystemExit(f"ABORT: the release line cannot be read ({exc})") from None
    if not isinstance(res, dict) or not isinstance(res.get("entries"), list):
        raise SystemExit("ABORT: the release line returned an unreadable response")
    lock = res.get("lock")
    if isinstance(lock, dict) and lock.get("lockId") and not L.is_expired(lock, 0):
        raise SystemExit(
            f"ABORT: the release lock is currently held ({L.describe(lock)}); wait for it to finish or release the "
            "lock before forgetting an abandoned debt."
        )
    items = [it for it in res["entries"] if isinstance(it, dict) and isinstance(it.get("entry"), dict)]
    hits = [it for it in items if str(it["entry"].get("id") or "") == entry_id]
    if not hits:
        hits = [it for it in items if entry_id and str(it["entry"].get("id") or "").endswith("-" + entry_id)]
    if not hits:
        raise SystemExit(f"ABORT: {entry_id!r} is not on the release line (run `lanes` to list entries)")
    if len(hits) > 1:
        raise SystemExit(f"ABORT: {entry_id!r} matches {len(hits)} entries; pass the full entry id")
    item = hits[0]
    entry = item["entry"]
    eid = str(entry.get("id") or item.get("id") or "")
    version = str(item.get("version") or "")
    if entry.get("state") != "shipped" or entry.get("stopwatchClaim"):
        raise SystemExit(f"ABORT: {eid} is not a shipped sweep-debt entry (state: {entry.get('state')!r})")
    dl = entry.get("dataLane")
    if not isinstance(dl, dict):
        raise SystemExit(f"ABORT: {eid} is not a data-lane release; only an abandoned data-lane debt can be forgotten here")
    ps = entry.get("postDeploySweep")
    if not isinstance(ps, dict):
        raise SystemExit(f"ABORT: {eid} carries no postDeploySweep record")
    ps_state = str(ps.get("state") or "")
    if ps_state == "failed":
        raise SystemExit(
            f"ABORT: {eid}'s post-deploy sweep FAILED; a failed sweep freeze is cleared only by shipping a full "
            "release through the code line."
        )
    if ps_state == "running":
        raise SystemExit(f"ABORT: a post-deploy sweep is currently running on {eid}; wait for it to finish")
    if ps_state != "pending":
        raise SystemExit(f"ABORT: {eid}'s sweep is not pending (state: {ps_state!r})")

    sha_re = re.compile(r"^[0-9a-f]{40}$")
    site_shas = list(dict.fromkeys(
        s for s in (str((entry.get("site") or {}).get("sha") or ""), str(ps.get("siteSha") or "")) if sha_re.match(s)
    ))
    app_shas = list(dict.fromkeys(
        s for s in (str((entry.get("app") or {}).get("sha") or ""), str(ps.get("appSha") or "")) if sha_re.match(s)
    ))
    if not site_shas:
        raise SystemExit(f"ABORT: {eid} carries no valid site commit SHA; cannot verify whether it reached main")

    def _assert_not_on_main(repo: Path, label: str, shas: list[str]) -> None:
        if not (repo / ".git").exists():
            raise SystemExit(f"ABORT: {label} is not a git checkout; cannot verify origin/main")
        sh = git(["rev-parse", "--is-shallow-repository"], cwd=repo, check=False)
        if sh.returncode != 0 or sh.stdout.strip().lower() == "true":
            raise SystemExit(f"ABORT: {label} is a shallow checkout; cannot prove commits never reached origin/main")
        ft = git(["-c", "http.version=HTTP/1.1", "fetch", "--quiet", "origin", "main"], cwd=repo, check=False)
        if ft.returncode != 0:
            raise SystemExit(f"ABORT: could not fetch {label} origin/main; cannot verify whether {eid} shipped")
        if git(["rev-parse", "--verify", "--quiet", "refs/remotes/origin/main"], cwd=repo, check=False).returncode != 0:
            raise SystemExit(f"ABORT: {label} has no refs/remotes/origin/main")
        for sha in shas:
            has_obj = git(["cat-file", "-e", f"{sha}^{{commit}}"], cwd=repo, check=False)
            if has_obj.returncode != 0:
                continue  # after fetching full origin/main, an absent commit cannot be on origin/main
            anc = git(["merge-base", "--is-ancestor", sha, "refs/remotes/origin/main"], cwd=repo, check=False)
            if anc.returncode == 0:
                hint = (
                    "this release shipped and must be swept by post-sweep, not forgotten"
                    if label == "isabi"
                    else "finish pushing isabi or revert isabi-app before forgetting this debt"
                )
                raise SystemExit(f"ABORT: commit {sha[:7]} is already on {label} origin/main; {hint}")
            if anc.returncode != 1:
                raise SystemExit(f"ABORT: could not check {sha[:7]} against {label} origin/main (exit {anc.returncode})")

    _assert_not_on_main(ISABI, "isabi", site_shas)
    if app_shas:
        _assert_not_on_main(ISABI_APP, "isabi-app", app_shas)

    live = _live_manifest_or_none()
    if live is None:
        raise SystemExit("ABORT: the live manifest cannot be read, so we cannot verify that this release's seeds are not live")
    lane = str(dl.get("lane") or "")
    seeds = dl.get("seeds") if isinstance(dl.get("seeds"), dict) else {}
    if lane == "mfg":
        c_h, r_h = str(seeds.get("coreHash") or ""), str(seeds.get("recordsHash") or "")
        if not c_h or not r_h:
            raise SystemExit(f"ABORT: {eid} carries incomplete Manufacturing seed hashes")
        if str(live.get("coreHash") or "") == c_h and str(live.get("recordsHash") or "") == r_h:
            raise SystemExit(
                f"ABORT: the live site is serving {eid}'s Manufacturing seeds ({c_h}/{r_h}); push its commits so "
                "post-sweep can verify it instead of forgetting it."
            )
    else:
        i_h = str(seeds.get("industriesHash") or "")
        if not i_h:
            raise SystemExit(f"ABORT: {eid} carries no industriesHash")
        if str(live.get("industriesHash") or "") == i_h:
            raise SystemExit(
                f"ABORT: the live site is serving {eid}'s industries seed ({i_h}); push its commits so post-sweep "
                "can verify it instead of forgetting it."
            )

    try:
        done = L._cf_request("POST", "/queue/cas", {"entryId": eid, "expectedVersion": version, "entry": None})
    except (Exception, SystemExit) as exc:  # noqa: BLE001
        raise SystemExit(f"ABORT: could not clear {eid} from the release line ({exc})") from None
    if not isinstance(done, dict) or not done.get("swapped"):
        raise SystemExit(f"ABORT: {eid} changed on the release line while checking; run `lanes` and try again")

    now_iso = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    log_data_lane({
        "at": now_iso, "event": "data_lane_forgotten", "pc": socket.gethostname(),
        "entry": eid, "lane": lane, "site": site_shas[0], "app": app_shas[0] if app_shas else "",
        "seeds": seeds, "why": why,
    })
    label = LANE_LABELS.get(lane, lane or "data")
    print(f"Forgot abandoned {label} sweep debt: {eid} (site {site_shas[0][:7]}"
          + (f", app {app_shas[0][:7]}" if app_shas else "") + (f"; {why}" if why else "") + ").")
    print("Note: if `upload` or `r2` already ran before this release was abandoned, the next top-up or code release will reconcile D1/R2.")
    return {"id": eid, "lane": lane, "forgotten": True}


def stage_lanes(rehearse: str = "", forget: str = "", why: str = "") -> None:
    """Read-only: the lanes that are on, what the seeds on disk change, the lane they would go out in, the sweep
    debt and each lane's checks. `rehearse` runs one lane's checks against the seeds on disk and keeps no pass.
    `forget` clears the sweep debt of an abandoned data-lane release whose commits never reached main."""
    if forget:
        forget_sweep_debt(forget, why=why)
        return
    setting = data_lanes_setting()
    print(f"{DATA_LANES_ENV}: " + (", ".join(i for i in DATA_LANES if i in setting) if setting else "off (the release as before the lanes)"))
    line = read_release_line()
    if line is None:
        print("sweep debt           : unknown (the release line cannot be read): no lane runs narrow")
    else:
        debt = sweep_debt(line)
        max_rel, max_age = _sweep_limits()
        print(f"sweep debt           : {debt['unsweptReleases']}/{max_rel} unswept narrow release(s), oldest "
              f"{int((debt['oldestAgeS'] or 0) // 60)}m of {max_age // 60}m" + (f" -> {debt['reason']}" if debt["forceFull"] else ""))
        for ent in _unswept_data_entries(line):
            dl = ent.get("dataLane") or {}
            ps = ent.get("postDeploySweep") or {}
            s_sha = str((ent.get("site") or {}).get("sha") or ps.get("siteSha") or "")[:7] or "?"
            print(f"  unswept data entry : {ent.get('id')}  lane={dl.get('lane', '?')}  sweep={ps.get('state', '?')}  site={s_sha}")
    fp = data_footprint()
    print(f"seeds on disk        : Manufacturing {'changed' if fp['mfg'] else 'as live'}; sibling industries "
          + ("as live" if not fp["siblingsChanged"] else
             ("changed, " + (", ".join(LANE_LABELS[s] for s in fp["siblings"]) if isinstance(fp["siblings"], list) and fp["siblings"] else "not attributable"))))
    for tname, c in sorted((fp.get("tables") or {}).items()):
        print(f"  {tname:34} " + " ".join(f"{k}={v}" for k, v in c.items()))
    if fp.get("why"):
        print(f"  ({fp['why']})")
    if isinstance(fp.get("companies"), list):
        print(f"  companies: {', '.join(fp['companies'])}")
    plan = plan_data_release(setting=setting)
    if plan.get("narrow") or plan.get("lane") or plan.get("note"):
        _say_plan(plan)
    else:
        print("[data-only] Nothing on disk differs from what is live." if setting else "")
    for ln in DATA_LANES:
        gates = lane_gates(ln)
        print(f"lane {ln:4} {LANE_LABELS[ln]:13} {'on ' if ln in setting else 'off'} walks {','.join(lane_industries(ln)):8} "
              f"gates {len(gates)}: " + ", ".join(Path(g[1]).name for g in gates))
    if rehearse:
        if rehearse not in DATA_LANES:
            raise SystemExit(f"ABORT: unknown lane {rehearse!r} (one of {', '.join(DATA_LANES)})")
        # A sibling lane is rehearsed as it would run: the manifest names the industries seed that is on disk.
        reh = {"on": True, "lane": rehearse, "narrow": True, "carry": rehearse != "mfg", "industries": [rehearse],
               "walk": lane_industries(rehearse), "companies": "all", "gates": lane_gates(rehearse),
               "industriesHash": _file_sha10(_seed_file("industries")), "note": ""}
        print(f"[data-only] Rehearsing the {_lane_text(reh)} against the seeds on disk; nothing is written or kept.", flush=True)
        run_desktop_suite_against_new_seed(plan=reh, keep_stamp=False)


def stage_commit(message: str = "", skip_suite: bool = False) -> None:
    """Release commit from blobs: the public manifest with the new seed hashes, and app/index.html pointing at it.
    The seeds themselves are private (R2) and are not in this repository. The working tree is left as it is."""
    if git(["diff", "--cached", "--name-only"]).stdout.strip():
        raise SystemExit("ABORT: the isabi index has staged changes; a data release commits only its own two files")
    core = _seed_file("core").read_bytes()
    recs = _seed_file("records").read_bytes()
    require_current_namebook(core)
    core_h, recs_h = sha10(core), sha10(recs)
    hm = head_manifest()
    plan = plan_data_release(hm)
    _say_plan(plan)
    ind_h = str(plan["industriesHash"]) if plan.get("carry") else ""
    if hm.get("coreHash") == core_h and hm.get("recordsHash") == recs_h and not ind_h:
        print(f"Nothing to commit: HEAD already names core {core_h} / records {recs_h}")
        return
    if plan.get("narrow"):
        # A lane's release owes the sweep, and the sweep tests the isabi-app commit: it must hold these very seeds,
        # on top of isabi-app's main, with its own manifest naming them (checked again before every live write).
        problems = app_release_problems({"coreHash": core_h, "recordsHash": recs_h,
                                         "industriesHash": ind_h or str(hm.get("industriesHash") or "")},
                                        lane=plan["lane"])
        if problems:
            raise SystemExit(
                "ABORT: the post-deploy sweep this release will owe could not test it at isabi-app's HEAD: "
                + "; ".join(problems[:5]) + ". Commit the top-up's files in isabi-app, on top of its main, first."
            )
    run_desktop_suite_against_new_seed(skip_suite=skip_suite, plan=plan)
    if ind_h and _file_sha10(_seed_file("industries")) != ind_h:
        raise SystemExit("ABORT: js/seed_industries.json changed while its lane was being checked; run commit again")
    _, man_bytes, idx_bytes, snap_gen = _build_candidate_manifest_and_index(
        hm, core, recs, core_h, recs_h, ind_h=ind_h, index_i=_index_i(plan, hm),
    )
    staged = {}
    for path, data in (("app/js/seed_manifest.js", man_bytes), ("app/index.html", idx_bytes)):
        sha = git(["hash-object", "-w", "--stdin"], input_bytes=data).stdout.decode("ascii").strip()
        git(["update-index", "--add", "--cacheinfo", f"100644,{sha},{path}"])
        staged[path] = sha
    names = set(git(["diff", "--cached", "--name-only"]).stdout.split())
    if not names or not names <= set(staged):
        raise SystemExit(f"ABORT: unexpected staged paths {sorted(names)}")
    if ind_h:
        msg = message or f"Command Center {LANE_LABELS[plan['lane']]} data top-up (data only, shell stays v{shell_version()})"
    else:
        msg = message or f"Command Center data top-up to {snap_gen[:10]} (data only, shell stays v{shell_version()})"
    if plan.get("narrow"):
        # What the release owes is read from here by upload, r2 and pages (release_sweep_claim).
        msg = f"{msg.rstrip()}\n\n{LANE_TRAILER}: {plan['lane']} {'unchecked' if skip_suite else 'narrowed'}\n"
    r = git(["commit", "-m", msg], check=False)
    print((r.stdout or "").strip()[-600:])
    if r.returncode != 0:
        print((r.stderr or "").strip()[-600:])
        raise SystemExit("ABORT: commit failed; the two paths are still staged")
    cm = head_manifest()
    if cm.get("coreHash") != core_h or cm.get("recordsHash") != recs_h or (ind_h and cm.get("industriesHash") != ind_h):
        raise SystemExit("ABORT: committed manifest does not name the seeds on disk")
    i_now = _index_i(plan, hm)
    print(f"Committed {head_sha()[:7]}: core {core_h} / records {recs_h}" + (f" / industries {ind_h}" if ind_h else "")
          + f"; app/index.html loads seed_manifest.js?v={shell_version()}&d={core_h}" + (f"&i={i_now}" if i_now else ""))


def _stamp_path():
    E, _ = mods()
    return E.OUT_DIR / "dataonly_export_stamp.json"


def batch_counts(files: list[Path]) -> tuple[Counter, Counter]:
    ups, dels = Counter(), Counter()
    for bf in files:
        for ln in bf.read_text(encoding="utf-8").split("\n"):
            m = STMT_RE.match(ln)
            if m:
                (ups if m.group(1).upper().startswith("INSERT") else dels)[m.group(2)] += 1
    return ups, dels


_INSERT_SQL_RE = re.compile(r"^\s*INSERT(?:\s+OR\s+REPLACE)?\s+INTO\s+\"?([A-Za-z0-9_]+)\"?\s*\(([^)]+)\)\s*VALUES\s*\((.*)\)\s*;?\s*$", re.I | re.S)
_DELETE_IN_SQL_RE = re.compile(r"^\s*DELETE\s+FROM\s+\"?([A-Za-z0-9_]+)\"?\s+WHERE\s+\"?([A-Za-z0-9_]+)\"?\s+IN\s*\((.*)\)\s*;?\s*$", re.I | re.S)
_DELETE_EQ_SQL_RE = re.compile(r"^\s*DELETE\s+FROM\s+\"?([A-Za-z0-9_]+)\"?\s+WHERE\s+(.+?)\s*;?\s*$", re.I | re.S)
_EQ_CLAUSE_RE = re.compile(r"^\s*\"?([A-Za-z0-9_]+)\"?\s*=\s*(.+?)\s*$")
_CHAR_CALL_RE = re.compile(r"^char\(([\d,\s]+)\)$", re.I)


def _split_sql_csv(raw: str) -> list[str]:
    """Split top-level SQL comma-separated expressions, respecting '...' ('') strings and (...) nesting."""
    parts: list[str] = []
    cur: list[str] = []
    depth = 0
    in_str = False
    i = 0
    n = len(raw)
    while i < n:
        ch = raw[i]
        if in_str:
            cur.append(ch)
            if ch == "'":
                if i + 1 < n and raw[i + 1] == "'":
                    cur.append("'")
                    i += 1
                else:
                    in_str = False
        else:
            if ch == "'":
                in_str = True
                cur.append(ch)
            elif ch == "(":
                depth += 1
                cur.append(ch)
            elif ch == ")":
                depth = max(0, depth - 1)
                cur.append(ch)
            elif ch == "," and depth == 0:
                parts.append("".join(cur).strip())
                cur = []
                i += 1
                continue
            else:
                cur.append(ch)
        i += 1
    tail = "".join(cur).strip()
    if tail or parts:
        parts.append(tail)
    return parts


def _split_sql_top(raw: str, sep: str) -> list[str]:
    """Split a SQL expression on top-level `sep` (e.g. `||` or case-insensitive ` AND `)."""
    parts: list[str] = []
    cur: list[str] = []
    depth = 0
    in_str = False
    i = 0
    n = len(raw)
    sep_len = len(sep)
    sep_up = sep.upper()
    while i < n:
        ch = raw[i]
        if in_str:
            cur.append(ch)
            if ch == "'":
                if i + 1 < n and raw[i + 1] == "'":
                    cur.append("'")
                    i += 1
                else:
                    in_str = False
            i += 1
            continue
        if ch == "'":
            in_str = True
            cur.append(ch)
            i += 1
        elif ch == "(":
            depth += 1
            cur.append(ch)
            i += 1
        elif ch == ")":
            depth = max(0, depth - 1)
            cur.append(ch)
            i += 1
        elif depth == 0 and raw[i : i + sep_len].upper() == sep_up:
            parts.append("".join(cur).strip())
            cur = []
            i += sep_len
        else:
            cur.append(ch)
            i += 1
    parts.append("".join(cur).strip())
    return parts


def _decode_sql_expr(expr: str) -> str | None:
    s = expr.strip()
    if not s or s.upper() == "NULL":
        return None
    while s.startswith("(") and s.endswith(")"):
        # Only strip matching outer parentheses that wrap the entire expression.
        depth = 0
        in_str = False
        wraps = True
        idx = 0
        while idx < len(s):
            ch = s[idx]
            if in_str:
                if ch == "'":
                    if idx + 1 < len(s) and s[idx + 1] == "'":
                        idx += 2
                        continue
                    in_str = False
            else:
                if ch == "'":
                    in_str = True
                elif ch == "(":
                    depth += 1
                elif ch == ")":
                    depth -= 1
                    if depth == 0 and idx < len(s) - 1:
                        wraps = False
                        break
            idx += 1
        if not wraps or depth != 0:
            break
        s = s[1:-1].strip()
    if s.upper() == "NULL":
        return None
    if len(s) >= 2 and s[0] == "'" and s[-1] == "'":
        # Verify this is one string literal rather than `'a' || 'b'`.
        inner: list[str] = []
        i = 1
        closed_at = -1
        while i < len(s):
            if s[i] == "'":
                if i + 1 < len(s) and s[i + 1] == "'":
                    inner.append("'")
                    i += 2
                    continue
                closed_at = i
                break
            inner.append(s[i])
            i += 1
        if closed_at == len(s) - 1:
            return "".join(inner)
    chunks = _split_sql_top(s, "||")
    if len(chunks) > 1:
        out: list[str] = []
        for ch in chunks:
            part = _decode_sql_expr(ch)
            if part is None:
                return None
            out.append(part)
        return "".join(out)
    cm = _CHAR_CALL_RE.match(s)
    if cm:
        try:
            return "".join(chr(int(tok.strip())) for tok in cm.group(1).split(",") if tok.strip())
        except ValueError:
            return s
    return s


def _parse_sql_insert(stmt: str) -> tuple[str, dict[str, str | None]] | None:
    m = _INSERT_SQL_RE.match(stmt)
    if not m:
        return None
    table = m.group(1)
    cols = [c.strip().strip('"`') for c in m.group(2).split(",") if c.strip()]
    vals = _split_sql_csv(m.group(3))
    if len(cols) != len(vals):
        return None
    return table, {c: _decode_sql_expr(v) for c, v in zip(cols, vals)}


def _parse_sql_delete(stmt: str) -> tuple[str, list[dict[str, str | None]]] | None:
    mi = _DELETE_IN_SQL_RE.match(stmt)
    if mi:
        table, col = mi.group(1), mi.group(2)
        items = [_decode_sql_expr(v) for v in _split_sql_csv(mi.group(3)) if v.strip()]
        return table, [{col: val} for val in items]
    me = _DELETE_EQ_SQL_RE.match(stmt)
    if me:
        table = me.group(1)
        clauses = _split_sql_top(me.group(2), " AND ")
        pk: dict[str, str | None] = {}
        for cl in clauses:
            mc = _EQ_CLAUSE_RE.match(cl)
            if not mc:
                return None
            pk[mc.group(1)] = _decode_sql_expr(mc.group(2))
        return (table, [pk]) if pk else None
    return None


def _bucket_lane(val: str) -> str:
    low = str(val or "").strip().lower()
    if not low:
        return ""
    for pref, lane in _BUCKET_PREFIX_LANE:
        if low == pref or low.startswith(pref + "_") or low.startswith(pref + ".") or low.startswith(pref + ":"):
            return lane
    return ""


def _spine_id_lane(rid: str) -> str:
    s = str(rid or "")
    for pref, lane in _SPINE_ID_LANE:
        if s.startswith(pref):
            return lane
    return ""


def _classify_d1_insert(table: str, row: dict[str, str | None], cmap: dict[str, str]) -> set[str]:
    if table == "companies":
        for cand in (row.get("key") or "", row.get("name") or ""):
            if str(cand).strip():
                ln = _company_lane(cand, cmap)
                if ln:
                    return {ln}
        ind_ln = _INDUSTRY_NAME_LANE.get(str(row.get("industry") or "").strip().lower(), "")
        return {ind_ln} if ind_ln else {"unknown"}

    if table == "industry_custom_rows":
        lanes: set[str] = set()
        co = str(row.get("company") or "").strip()
        if co:
            co_ln = _company_lane(co, cmap)
            lanes.add(co_ln or "unknown")
        b_ln = _bucket_lane(str(row.get("bucket") or ""))
        if b_ln:
            lanes.add(b_ln)
        id_ln = _spine_id_lane(str(row.get("row_id") or ""))
        if id_ln:
            lanes.add(id_ln)
        return lanes or {"unknown"}

    if table == "industry_row_edits":
        lanes = set()
        ek = str(row.get("edit_key") or "").strip()
        parts = ek.split("::")
        if parts and parts[0].upper() == "WF" and len(parts) >= 2:
            b_ln = _bucket_lane(parts[1])
            if b_ln:
                lanes.add(b_ln)
        elif parts:
            for p in parts[:2]:
                b_ln = _bucket_lane(p)
                if b_ln:
                    lanes.add(b_ln)
                    break
        if len(parts) >= 3:
            id_ln = _spine_id_lane(parts[-1])
            if id_ln:
                lanes.add(id_ln)
        pj = row.get("payload_json")
        if isinstance(pj, str) and pj.strip().startswith("{"):
            try:
                pobj = json.loads(pj)
            except ValueError:
                pobj = None
            if isinstance(pobj, dict):
                co = str(pobj.get("company") or "").strip()
                if co:
                    lanes.add(_company_lane(co, cmap) or "unknown")
        return lanes or {"unknown"}

    lanes = set()
    co = str(row.get("company") or "").strip()
    if co:
        lanes.add(_company_lane(co, cmap) or "unknown")
    rid = str(row.get("id") or row.get("staff_key") or "").strip()
    id_ln = _spine_id_lane(rid)
    if id_ln:
        lanes.add(id_ln)
    pj = row.get("payload_json")
    if isinstance(pj, str) and pj.strip().startswith("{"):
        try:
            pobj = json.loads(pj)
        except ValueError:
            pobj = None
        if isinstance(pobj, dict):
            cp = str(pobj.get("counterparty") or "").strip()
            if cp:
                cp_ln = _company_lane(cp, cmap)
                if cp_ln:
                    lanes.add(cp_ln)
    if not lanes and not co:
        if _MFG_ID_RE.match(rid) or table in _MFG_REGISTRY_D1_TABLES or table in ("customers", "suppliers", "staff_members"):
            lanes.add("mfg")
    return lanes or {"unknown"}


def _classify_d1_delete(table: str, pk: dict[str, str | None], cmap: dict[str, str]) -> set[str]:
    if table == "companies":
        key = str(pk.get("key") or "").strip()
        ln = _company_lane(key, cmap) if key else ""
        return {ln} if ln else {"unknown"}
    if table == "industry_custom_rows":
        lanes: set[str] = set()
        b_ln = _bucket_lane(str(pk.get("bucket") or ""))
        if b_ln:
            lanes.add(b_ln)
        id_ln = _spine_id_lane(str(pk.get("row_id") or ""))
        if id_ln:
            lanes.add(id_ln)
        return lanes or {"unknown"}
    if table == "industry_row_edits":
        lanes = set()
        parts = str(pk.get("edit_key") or "").strip().split("::")
        if parts and parts[0].upper() == "WF" and len(parts) >= 2:
            b_ln = _bucket_lane(parts[1])
            if b_ln:
                lanes.add(b_ln)
        elif parts:
            for p in parts[:2]:
                b_ln = _bucket_lane(p)
                if b_ln:
                    lanes.add(b_ln)
                    break
        if len(parts) >= 3:
            id_ln = _spine_id_lane(parts[-1])
            if id_ln:
                lanes.add(id_ln)
        return lanes or {"unknown"}
    rid = str(pk.get("id") or pk.get("staff_key") or "").strip()
    id_ln = _spine_id_lane(rid)
    if id_ln:
        return {id_ln}
    if _MFG_ID_RE.match(rid) or table in _MFG_REGISTRY_D1_TABLES:
        return {"mfg"}
    return {"unknown"}


def d1_delta_by_lane(files: list[Path], cmap: dict[str, str] | None = None) -> dict:
    """Attribute every D1 delta SQL statement in `files` to DATA_LANES (plus "unknown" on unprovable rows).
    Returns `{upserts: Counter, deletes: Counter, tables_by_lane: dict[str, set[str]]}`."""
    cmap = _company_lane_map() if cmap is None else cmap
    ups, dels = Counter(), Counter()
    tables_by_lane: dict[str, set[str]] = {}
    for bf in files:
        for raw_ln in bf.read_text(encoding="utf-8").split("\n"):
            ln = raw_ln.strip()
            if not ln:
                continue
            ins = _parse_sql_insert(ln)
            if ins is not None:
                tbl, row = ins
                for lane in _classify_d1_insert(tbl, row, cmap):
                    ups[lane] += 1
                    tables_by_lane.setdefault(lane, set()).add(tbl)
                continue
            dlt = _parse_sql_delete(ln)
            if dlt is not None:
                tbl, pks = dlt
                for pk in pks:
                    for lane in _classify_d1_delete(tbl, pk, cmap):
                        dels[lane] += 1
                        tables_by_lane.setdefault(lane, set()).add(tbl)
                continue
            m = STMT_RE.match(ln)
            tbl = m.group(2) if m else "?"
            if m and m.group(1).upper().startswith("INSERT"):
                ups["unknown"] += 1
            else:
                dels["unknown"] += 1
            tables_by_lane.setdefault("unknown", set()).add(tbl)
    return {"upserts": ups, "deletes": dels, "tables_by_lane": tables_by_lane}


def _d1_other_lanes(summary: dict, own_lane: str) -> dict[str, tuple[int, int]]:
    ups, dels = summary["upserts"], summary["deletes"]
    out: dict[str, tuple[int, int]] = {}
    for ln in (*DATA_LANES, "unknown"):
        if ln == own_lane:
            continue
        u, d = int(ups.get(ln, 0)), int(dels.get(ln, 0))
        if u or d:
            out[ln] = (u, d)
    return out


def _format_d1_lanes(other: dict[str, tuple[int, int]]) -> str:
    bits: list[str] = []
    for ln, (u, d) in other.items():
        lbl = LANE_LABELS.get(ln, ln)
        bits.append(f"{lbl} ({u} upserts, {d} deletes)")
    return ", ".join(bits)


def stage_export(catch_up_d1: bool = False) -> None:
    E, _ = mods()
    hm = head_manifest()
    if hm.get("coreHash") != sha10(_seed_file("core").read_bytes()):
        raise SystemExit("ABORT: isabi HEAD does not name the seed that is on disk in isabi-app; run the commit stage first")
    # HEAD's industries seed must match disk in isabi-app (set by `commit` for a sibling lane, or live otherwise).
    live_ind = _seed_file("industries")
    if hm.get("industriesHash") and sha10(live_ind.read_bytes()) != hm["industriesHash"]:
        raise SystemExit(
            f"ABORT: isabi-app/js/seed_industries.json ({sha10(live_ind.read_bytes())}) is not the live industries seed "
            f"({hm['industriesHash']}); a data-only release cannot carry a sibling-industry change"
        )
    E.OUT_DIR.mkdir(parents=True, exist_ok=True)
    if not E.COMMITTED_MANIFEST_JSON.exists():
        raise SystemExit("ABORT: no committed D1 manifest on this PC; a delta is not possible and a full seed is out of scope here")
    for old in E.OUT_DIR.glob("batch_*.sql"):
        old.unlink()
    upd_before = live_updated_at()
    t0 = time.time()
    files, meta = E.export_all(delta=True)
    if not meta.get("delta_mode"):
        raise SystemExit("ABORT: export fell back to FULL mode; a data-only release must be a delta")
    if not E.LIVE_CACHE_JSON.exists() or E.LIVE_CACHE_JSON.stat().st_mtime < t0 - 1:
        raise SystemExit("ABORT: the export did not read the live store (it used a cached copy)")
    upd_after = live_updated_at()
    if upd_after != upd_before:
        raise SystemExit(f"ABORT: the live store changed during the export ({upd_before} -> {upd_after}); run export again")
    dropped = Counter()
    kept_files = []
    for bf in files:
        with open(bf, encoding="utf-8", newline="") as fh:
            lines = [ln + "\n" for ln in fh.read().split("\n") if ln != ""]  # one statement per line
        keep = []
        for ln in lines:
            m = STMT_RE.match(ln)
            if m and m.group(2) in EDGE_OWNED:
                dropped[m.group(2)] += 1
                continue
            keep.append(ln)
        if any(STMT_RE.match(ln) for ln in keep):
            if len(keep) != len(lines):
                bf.write_text("".join(keep), encoding="utf-8", newline="")
            kept_files.append(bf)
        else:
            bf.unlink()
    print(f"Dropped Edge-owned statements from the delta: {dict(dropped)}")
    for bf in kept_files:
        with open(bf, encoding="utf-8", newline="") as fh:
            bad = [ln[:60] for ln in fh.read().split("\n") if ln.strip() and (not STMT_RE.match(ln) or STMT_RE.match(ln).group(2) in EDGE_OWNED)]
        if bad:
            raise SystemExit(f"ABORT: unexpected or Edge-owned statement in {bf.name}: {bad[:2]}")
    ups, dels = batch_counts(kept_files)
    print("\nPer-table D1 delta (upserts / deletes):")
    for t in sorted(set(ups) | set(dels)):
        print(f"  {t:28} upserts={ups[t]:6}  deletes={dels[t]:6}")
    print(f"  TOTAL upserts={sum(ups.values())} deletes={sum(dels.values())} batches={len(kept_files)}")
    lane_summary = d1_delta_by_lane(kept_files)
    if lane_summary["upserts"] or lane_summary["deletes"]:
        print("\nPer-lane D1 delta (upserts / deletes):")
        for ln in (*DATA_LANES, "unknown"):
            lu, ld = int(lane_summary["upserts"].get(ln, 0)), int(lane_summary["deletes"].get(ln, 0))
            if lu or ld:
                lbl = LANE_LABELS.get(ln, ln)
                print(f"  {lbl:28} upserts={lu:6}  deletes={ld:6}")
    claim = release_sweep_claim()
    if claim is not None and (lane_summary["upserts"] or lane_summary["deletes"]):
        own_lane = str(claim.get("lane") or "")
        other = _d1_other_lanes(lane_summary, own_lane)
        if other:
            if not catch_up_d1:
                for bf in kept_files:
                    bf.unlink(missing_ok=True)
                E.PENDING_MANIFEST_JSON.unlink(missing_ok=True)
                _stamp_path().unlink(missing_ok=True)
                raise SystemExit(
                    f"ABORT: D1 delta for the {LANE_LABELS.get(own_lane, own_lane or 'data')} lane holds rows "
                    f"outside that lane ({_format_d1_lanes(other)}). Re-sync this PC's D1 manifest or pass "
                    "--catch-up-d1 (owner only) to include catch-up rows."
                )
            print(
                f"[data-only] --catch-up-d1: allowing D1 catch-up rows outside the "
                f"{LANE_LABELS.get(own_lane, own_lane or 'data')} lane ({_format_d1_lanes(other)}).",
                flush=True,
            )
    _stamp_path().write_text(
        json.dumps(
            {
                "db_sha256": E.file_sha256(E.DB_PATH),
                "snapshot_sha256": E.file_sha256(E.SNAPSHOT_JSON),
                "industries_sha256": E.file_sha256(live_ind),
                "pending_sha256": E.file_sha256(E.PENDING_MANIFEST_JSON),
                "batches": {f.name: E.file_sha256(f) for f in kept_files},
                "live_updated_at": upd_after,
                "head": head_sha(),
                "d1_lanes": {
                    ln: {"upserts": int(lane_summary["upserts"].get(ln, 0)), "deletes": int(lane_summary["deletes"].get(ln, 0))}
                    for ln in (*DATA_LANES, "unknown")
                    if lane_summary["upserts"].get(ln, 0) or lane_summary["deletes"].get(ln, 0)
                },
                "catch_up_d1": bool(catch_up_d1),
            }
        ),
        encoding="utf-8",
    )
    print("live store updatedAt at export:", upd_after)


def stage_upload(catch_up_d1: bool = False) -> None:
    E, D = mods()
    stamp_p = _stamp_path()
    if not stamp_p.exists():
        raise SystemExit("ABORT: run the export stage first")
    stamp = json.loads(stamp_p.read_text(encoding="utf-8"))
    live_ind = _seed_file("industries")
    checks = {
        "mfg.db": (stamp["db_sha256"], E.file_sha256(E.DB_PATH)),
        "mfg_snapshot.json": (stamp["snapshot_sha256"], E.file_sha256(E.SNAPSHOT_JSON)),
        "live industries seed": (stamp["industries_sha256"], E.file_sha256(live_ind)),
        "pending manifest": (stamp["pending_sha256"], E.file_sha256(E.PENDING_MANIFEST_JSON)),
        "isabi HEAD": (stamp.get("head"), head_sha()),
    }
    for label, (want, got) in checks.items():
        if want != got:
            raise SystemExit(f"ABORT: {label} changed since the export stage; run export again")
    batches = sorted(E.OUT_DIR.glob("batch_*.sql"))
    if {b.name: E.file_sha256(b) for b in batches} != stamp["batches"]:
        raise SystemExit("ABORT: batch files on disk differ from the export stage")
    now_upd = live_updated_at()
    if now_upd != stamp["live_updated_at"]:
        raise SystemExit(f"ABORT: the live store changed since the export ({stamp['live_updated_at']} -> {now_upd}); run export again")
    env = D.build_env()
    ok, _acct = D.ensure_logged_in(env)
    if not ok:
        raise SystemExit(2)
    claim = release_sweep_claim()
    if claim is not None and batches:
        lane_summary = d1_delta_by_lane(batches)
        own_lane = str(claim.get("lane") or "")
        other = _d1_other_lanes(lane_summary, own_lane)
        if other and not catch_up_d1:
            raise SystemExit(
                f"ABORT: D1 upload for the {LANE_LABELS.get(own_lane, own_lane or 'data')} lane holds rows "
                f"outside that lane ({_format_d1_lanes(other)}). Nothing was written; pass --catch-up-d1 "
                "(owner only) if those are known D1 catch-up rows."
            )
        if other and catch_up_d1:
            print(
                f"[data-only] --catch-up-d1: uploading D1 catch-up rows outside the "
                f"{LANE_LABELS.get(own_lane, own_lane or 'data')} lane ({_format_d1_lanes(other)}).",
                flush=True,
            )
    # The first live write is next. A release that ran its lane's checks only goes no further while its lane is
    # closed, and its sweep debt goes on the release line before a row is written.
    require_narrow_release_allowed("upload", RELEASE_HOLDER)
    meta = D.load_edge_meta()
    schema_sha = E.file_sha256(E.SCHEMA_SQL)
    if meta.get("last_schema_sha256") != schema_sha:
        print("Applying 0001_schema.sql to remote D1 (idempotent CREATE IF NOT EXISTS)...")
        D.run_wrangler(["d1", "execute", "isabi-ledger", "--remote", f"--file={E.SCHEMA_SQL}", "-y"], env, check=True)
        meta = D.load_edge_meta()
        meta["last_schema_sha256"] = schema_sha
        D.save_edge_meta(meta)
    total = len(batches)
    run_sig = f"DATAONLY:{stamp['pending_sha256']}"
    meta = D.load_edge_meta()
    done = set(meta.get("applied_batch_shas") or []) if meta.get("applied_batch_run_sig") == run_sig else set()
    meta["applied_batch_run_sig"] = run_sig
    meta["applied_batch_shas"] = sorted(done)
    D.save_edge_meta(meta)
    print(f"Uploading {total} DELTA batch(es) to remote D1 isabi-ledger...", flush=True)
    for i, bf in enumerate(batches, 1):
        b_sha = E.file_sha256(bf)
        if b_sha in done:
            print(f"  [{i}/{total}] {bf.name} skipped (already applied)", flush=True)
            continue
        D._upload_one_batch(bf, env)  # raises on the 4th failed attempt
        done.add(b_sha)
        meta = D.load_edge_meta()
        meta["applied_batch_run_sig"] = run_sig
        meta["applied_batch_shas"] = sorted(done)
        D.save_edge_meta(meta)
        if i == 1 or i % 10 == 0 or i == total:
            print(f"  [{i}/{total}] {bf.name} applied", flush=True)
    if E.promote_pending_manifest():
        print(f"Promoted D1 row-hash manifest -> {E.COMMITTED_MANIFEST_JSON.name}")
    meta = D.load_edge_meta()
    meta.pop("applied_batch_shas", None)
    meta.pop("applied_batch_run_sig", None)
    meta["last_seeded_db_sha256"] = stamp["db_sha256"]
    D.save_edge_meta(meta)
    stamp_p.unlink()
    print("D1 delta applied. live store updatedAt now:", live_updated_at())


def stage_r2() -> None:
    """Upload the changed private seeds (core, records, industries) to R2. The hashes must be the ones HEAD's manifest names."""
    _, D = mods()
    head = head_sha()
    hm = head_manifest()
    r_orig = git(["cat-file", "blob", "refs/remotes/origin/main:app/js/seed_manifest.js"], check=False)
    orig_hm = parse_manifest(r_orig.stdout) if (r_orig.returncode == 0 and MANIFEST_RE.search(r_orig.stdout or "")) else {}
    env = D.build_env()
    ok, _acct = D.ensure_logged_in(env)
    if not ok:
        raise SystemExit(2)
    # The unversioned seed keys are read by the live Functions: a live write, guarded like the D1 upload.
    require_narrow_release_allowed("r2", RELEASE_HOLDER)
    meta = D.load_edge_meta()
    synced_head = str(meta.get("r2_seed_synced_head") or "")
    r2_shas = dict(meta.get("r2_seed_shas") or {})
    r2_ver_shas = {
        k: list(v)
        for k, v in (meta.get("r2_versioned_seed_shas") or {}).items()
        if k in ("core", "records", "industries") and isinstance(v, list)
    }
    for kind, key in (("core", "coreHash"), ("records", "recordsHash"), ("industries", "industriesHash")):
        src = _seed_file(kind)
        want_h = str(hm.get(key) or "")
        orig_h = str(orig_hm.get(key) or "")
        if kind == "industries" and (not want_h or not src.is_file()):
            continue
        full = hashlib.sha256(src.read_bytes()).hexdigest()
        if full[:10] != want_h:
            raise SystemExit(f"ABORT: seed_{kind}.json on disk ({full[:10]}) is not the one HEAD's manifest names ({want_h}); run the commit stage first")
        vkey = f"seeds/seed_{kind}.{full[:10]}.json"
        lkey = f"seeds/seed_{kind}.json"
        stale_vs_origin = bool(orig_h) and want_h != orig_h and synced_head != head
        need_ver = stale_vs_origin or (full[:10] not in r2_ver_shas.get(kind, []))
        need_lat = stale_vs_origin or (r2_shas.get(kind) != full)
        if not need_ver and not need_lat:
            print(f"R2 {lkey} & {vkey} already hold {full[:10]} (no upload)")
            continue
        if need_ver:
            print(f"Uploading {vkey} ({src.stat().st_size:,} B, {full[:10]}) to R2 isabi-vault...", flush=True)
            D.run_wrangler(["r2", "object", "put", f"isabi-vault/{vkey}", f"--file={src}", "--content-type=application/json", "--remote"], env, check=True)
            if hasattr(D, "_record_versioned_seed_sha"):
                D._record_versioned_seed_sha(meta, kind, full[:10])
                r2_ver_shas[kind] = list(meta["r2_versioned_seed_shas"][kind])
            else:
                cur = [x for x in r2_ver_shas.get(kind, []) if x != full[:10]] + [full[:10]]
                r2_ver_shas[kind] = cur[-50:]
                meta["r2_versioned_seed_shas"] = r2_ver_shas
        if need_lat:
            print(f"Uploading {lkey} ({src.stat().st_size:,} B, {full[:10]}) to R2 isabi-vault...", flush=True)
            D.run_wrangler(["r2", "object", "put", f"isabi-vault/{lkey}", f"--file={src}", "--content-type=application/json", "--remote"], env, check=True)
            r2_shas[kind] = full
            meta["r2_seed_shas"] = r2_shas
        D.save_edge_meta(meta)
    if meta.get("r2_seed_synced_head") != head:
        meta["r2_seed_synced_head"] = head
        D.save_edge_meta(meta)
    print("Private seeds in R2 match the committed manifest.")
    # The records seed by year, beside the whole file (build/seed_parts_r2.py): with them a device downloads the
    # current year instead of the whole seed. Best effort, after the whole files are in place; it never raises.
    Y = year_files_mod()
    if Y is not None:
        Y.ensure_year_files(D, env, _seed_file("records"), app_dir=ISABI_APP, acct=_acct or "", manifest=hm, repo_dir=ISABI)
    # Encrypted Equal-Hosts SharePoint baseline mirror (best effort; never stops a data release).
    try:
        B = baseline_r2_mod()
        exp_dir = ISABI_APP.parent / "manufacturing-operations" / "exports"
        if B is not None and exp_dir.is_dir():
            snap_raw = ""
            if (ISABI_APP / ".git").exists():
                r_snap = git(["cat-file", "blob", "HEAD:data/mfg_snapshot.json"], cwd=ISABI_APP, text=False, check=False)
                if r_snap.returncode == 0 and r_snap.stdout:
                    snap_raw = r_snap.stdout.decode("utf-8")
            elif (ISABI_APP / "data" / "mfg_snapshot.json").is_file():
                snap_raw = (ISABI_APP / "data" / "mfg_snapshot.json").read_text(encoding="utf-8")
            if snap_raw:
                B.ensure_baseline_uploaded(json.loads(snap_raw), exp_dir, prune=True, app_dir=ISABI_APP, site_dir=ISABI)
    except (Exception, SystemExit) as exc:  # noqa: BLE001
        print(f"WARN: R2 baseline mirror skipped ({exc})", flush=True)


def stage_pages(message: str = "", keep: bool = False, holder: str = "") -> None:
    """Deploy the committed site: a clean worktree of HEAD supplies functions/ and wrangler.toml, and that commit's own
    build/stage_pages_bundle.py stages the public allowlist that is uploaded."""
    _, D = mods()
    head = head_sha()
    hm = head_manifest()
    # A release that ran its lane's checks only (or carries a new industries seed) owes the post-deploy sweep.
    claim = require_narrow_release_allowed("pages", holder or RELEASE_HOLDER)
    meta = D.load_edge_meta()
    r2 = meta.get("r2_seed_shas") or {}
    for kind, key in (("core", "coreHash"), ("records", "recordsHash")):
        if str(r2.get(kind) or "")[:10] != hm.get(key):
            raise SystemExit(f"ABORT: R2 does not hold the {kind} seed the manifest names ({hm.get(key)}); run the r2 stage first")
    # (asked of a sibling lane's release even when "carried" cannot be told, as long as this PC ever recorded one)
    if (claim is not None and (claim["carried"] or (claim["lane"] in SIBLING_LANES and r2.get("industries")))
            and str(r2.get("industries") or "")[:10] != hm.get("industriesHash")):
        raise SystemExit(f"ABORT: R2 does not hold the industries seed the manifest names ({hm.get('industriesHash')}); run the r2 stage first")
    t_pages = time.monotonic()
    tag = time.strftime("%Y%m%d-%H%M%S")
    wt = WORKTREES / f"isabi-release-{tag}"
    bundle = WORKTREES / f"isabi-release-{tag}-public"
    WORKTREES.mkdir(parents=True, exist_ok=True)
    git(["worktree", "add", "--detach", str(wt), head])
    try:
        st = git(["status", "--porcelain"], cwd=wt).stdout.strip()
        if st:
            raise SystemExit(f"ABORT: the release worktree is not clean:\n{st}")
        stager_src = (wt / "build" / "stage_pages_bundle.py").read_text(encoding="utf-8")
        stager = types.ModuleType("stage_pages_bundle_release")
        stager.__file__ = str(wt / "build" / "stage_pages_bundle.py")  # its ISABI_ROOT resolves to the worktree
        exec(compile(stager_src, stager.__file__, "exec"), stager.__dict__)
        n = stager.stage_pages_bundle(bundle)
        for must_not in ("build", "migrations", "exports", "functions", "wrangler.toml", ".dev.vars", ".git", "app/js/seed_core.json", "app/js/seed_records.json", "app/js/seed_industries.json"):
            if (bundle / must_not).exists():
                raise SystemExit(f"ABORT: {must_not} must not be in the public bundle")
        for must in ("index.html", "_headers", "_routes.json", "app/index.html", "app/sw.js", "app/js/app.js", "app/js/seed_manifest.js"):
            if not (bundle / must).is_file():
                raise SystemExit(f"ABORT: {must} is missing from the public bundle")
        man = parse_manifest((bundle / "app" / "js" / "seed_manifest.js").read_text(encoding="utf-8"))
        if man != hm:
            raise SystemExit("ABORT: the staged manifest is not the committed one")
        idx_txt = (bundle / "app" / "index.html").read_text(encoding="utf-8")
        if f"seed_manifest.js?v={shell_version()}&amp;d={man['coreHash']}" not in idx_txt:
            raise SystemExit("ABORT: app/index.html does not point at the new seed manifest")
        m_i = re.search(r"js/seed_manifest\.js\?v=[0-9][0-9.]*&amp;d=[0-9a-f]+&amp;i=([0-9a-f]+)", idx_txt)
        if (m_i and m_i.group(1) != man.get("industriesHash")) or (claim is not None and claim["carried"] and not m_i):
            raise SystemExit("ABORT: app/index.html does not point at the industries seed the manifest names")
        print(f"Public bundle: {n} allowlisted files from {head[:7]}")
        env = D.build_env()
        # Under the release lock: a HEAD without origin/main would roll back what another session already shipped.
        D.check_checkout_not_behind_origin(ISABI, allow_behind_origin=False, fetch=True, env=env)
        ok, acct = D.ensure_logged_in(env)
        if not ok:
            raise SystemExit(2)
        if acct and not env.get("CLOUDFLARE_ACCOUNT_ID"):
            env["CLOUDFLARE_ACCOUNT_ID"] = acct
        # Last check before going live: still the lock holder, HEAD contains origin/main, HEAD recorded as live.
        lock_mod().claim_deploy_or_exit(ISABI, head, "data-only pages", bypass=NO_RELEASE_LOCK)
        if claim is not None and claim["carried"]:
            msg = message or f"{LANE_LABELS.get(claim['lane'], 'Sibling')} top-up (data only)"
        else:
            msg = message or f"Manufacturing top-up to {str(hm.get('generated_at') or '')[:10]} (data only)"
        print(f"Deploying Cloudflare Pages from {bundle} (functions from {wt}) at {head[:7]}...", flush=True)
        pages_delays = D.wrangler_retry_delays()
        r = None
        for p_att in range(1 + len(pages_delays)):
            r = subprocess.run(
                [D.wrangler_bin(env), "pages", "deploy", str(bundle), "--project-name=isabi-systems", "--branch=main", "--commit-dirty=true", f"--commit-hash={head}", f"--commit-message={msg}"],
                cwd=str(wt),
                env=env,
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
            )
            if r.returncode == 0 or p_att >= len(pages_delays) or not D.wrangler_failure_is_transient(r):
                break
            print(f"WARN: pages deploy transient failure ({D.wrangler_failure_reason(r)}); retry {p_att + 1}/{len(pages_delays)} in {pages_delays[p_att]:.0f}s...", flush=True)
            _sleep(pages_delays[p_att])
        print(r.stdout)
        if r.stderr:
            print(r.stderr)
        if r.returncode != 0:
            # (a release that owes the sweep keeps its debt on the line: its rows and seeds were written before this)
            raise SystemExit(r.returncode)
        if claim is not None:
            lane_stamp: dict = {}
            try:
                lane_stamp = json.loads(_lane_stamp_path(claim["lane"]).read_text(encoding="utf-8"))
            except (OSError, ValueError):
                pass
            log_data_lane({
                "at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "event": "data_lane",
                "pc": socket.gethostname(), "lane": claim["lane"], "mode": claim["mode"],
                "walk": lane_industries(claim["lane"]), "gates": len(lane_stamp.get("gates") or ()),
                # the lane's pass for the very seeds this release names (it was stamped before the release commit)
                "checkSecs": lane_stamp.get("checkSecs") if all(
                    (lane_stamp.get("data") or {}).get(k) == hm.get(k)
                    for k in (("coreHash", "recordsHash") if claim["lane"] == "mfg" else ("industriesHash",))
                ) else None,
                "deploySecs": round(time.monotonic() - t_pages, 1), "site": head, "entry": claim.get("entry", ""),
                "coreHash": hm.get("coreHash"), "industriesHash": hm.get("industriesHash"), "owesSweep": True,
            })
    finally:
        if not keep:
            shutil.rmtree(bundle, ignore_errors=True)
            git(["worktree", "remove", "--force", str(wt)], check=False)
    if hasattr(D, "prune_old_r2_private_seeds"):
        D.prune_old_r2_private_seeds(env, acct, manifest=hm, repo_dir=ISABI)
    try:
        lm = live_manifest()
        print(f"Live manifest now: core {lm.get('coreHash')} records {lm.get('recordsHash')} (committed core {hm.get('coreHash')})")
    except Exception as exc:
        print(f"Live manifest not readable yet ({exc})")


def _sanitize_status_note(note: str) -> str:
    cleaned = " ".join(str(note or "").replace("\u2014", "-").replace("\u2192", " to ").split())
    # Neutralize bare #id tokens (preserving explicit #id:conditional) so live-parity Phase E never breaks
    cleaned = re.sub(
        r"#([A-Za-z][A-Za-z0-9_-]{2,})(:conditional\b)?",
        lambda m: m.group(0) if m.group(2) else m.group(1),
        cleaned,
    )
    cleaned = cleaned.replace("*", "")
    raw = cleaned.encode("utf-8")
    if len(raw) > 2000:
        cleaned = raw[:1997].decode("utf-8", errors="ignore").rstrip() + "..."
    return cleaned


def append_release_status_note(note: str, log_path: Path | None = None, *, date_str: str = "") -> bool:
    """Append an indented `*Status YYYY-MM-DD: ...*` line under the top release entry in ISABICommandReleasesReference.md."""
    clean_note = _sanitize_status_note(note)
    if not clean_note:
        return False
    if log_path is None:
        env_raw = str(os.environ.get("ISABI_RELEASE_LOG_PATH") or "").strip()
        if env_raw.lower() in ("0", "off", "false", "none"):
            return False
        log_path = Path(env_raw) if env_raw else (Path.home() / "bhfirms" / "memory" / "ISABICommandReleasesReference.md")
    if not log_path.is_file():
        return False

    eff_date = date_str or dt.datetime.now(dt.timezone(dt.timedelta(hours=2))).strftime("%Y-%m-%d")
    status_line = f"  *Status {eff_date}: {clean_note}*"
    if len(status_line.encode("utf-8")) > 3900:
        status_line = status_line.encode("utf-8")[:3896].decode("utf-8", errors="ignore").rstrip() + "*"

    lock_path = log_path.parent / ".theo-release-roll.lock"
    deadline = _mono() + 3.0
    locked = False
    while True:
        try:
            fd = os.open(str(lock_path), os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            os.close(fd)
            locked = True
            break
        except FileExistsError:
            try:
                if time.time() - lock_path.stat().st_mtime > 120:
                    lock_path.unlink(missing_ok=True)
                    continue
            except OSError:
                pass
            if _mono() >= deadline:
                return False
            _sleep(0.1)
        except OSError:
            return False

    try:
        raw = log_path.read_bytes()
        nl = "\r\n" if b"\r\n" in raw else "\n"
        text = raw.decode("utf-8")
        lines = text.splitlines()
        band_idx = next(
            (i for i, ln in enumerate(lines) if ln.startswith("## ") and not ln.startswith("## Subsystem index")),
            -1,
        )
        if band_idx < 0:
            return False
        next_band = next((i for i in range(band_idx + 1, len(lines)) if lines[i].startswith("## ")), len(lines))
        first_entry = next((i for i in range(band_idx + 1, next_band) if lines[i].startswith("- **")), -1)
        if first_entry < 0:
            return False
        end_blk = first_entry + 1
        while end_blk < next_band and lines[end_blk].strip() != "" and not lines[end_blk].startswith("- **"):
            if lines[end_blk] == status_line:
                return True
            end_blk += 1
        out_lines = lines[:end_blk] + [status_line] + lines[end_blk:]
        out_text = nl.join(out_lines) + (nl if text.endswith(("\n", "\r\n")) or not out_lines else "")
        fd, tmp_name = tempfile.mkstemp(prefix=".isabi-rellog-note-", dir=str(log_path.parent))
        try:
            with os.fdopen(fd, "wb") as fh:
                fh.write(out_text.encode("utf-8"))
            os.replace(tmp_name, log_path)
        except BaseException:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
            raise
        return True
    finally:
        if locked:
            try:
                lock_path.unlink(missing_ok=True)
            except OSError:
                pass


def stage_pages_with_log(message: str = "", keep: bool = False, log_note: str = "", holder: str = "") -> None:
    stage_pages(message, keep, holder)
    if log_note:
        append_release_status_note(log_note)


def _require_or_wait_release_lock(*, purpose: str, bypass: bool, wait_s: int, poll_s: int, holder: str = "") -> dict | None:
    L = lock_mod()
    if "wait_s" in inspect.signature(L.require_release_lock).parameters:
        return lock_mod().require_release_lock(
            ISABI, purpose=purpose, bypass=bypass, holder=holder, wait_s=wait_s, poll_s=poll_s,
        )
    if bypass or os.environ.get("ISABI_RELEASE_LOCK", "").strip().lower() in ("off", "0", "no"):
        return lock_mod().require_release_lock(ISABI, purpose=purpose, bypass=bypass)
    if wait_s <= 0:
        return lock_mod().require_release_lock(ISABI, purpose=purpose, bypass=False)

    # Legacy fallback when HEAD's committed release_lock.py does not accept wait_s/poll_s yet.
    deadline = _mono() + max(0.0, float(wait_s))
    eff_poll = max(1.0, float(poll_s))
    shown_wait = ""
    last_log: float | None = None
    while True:
        try:
            sha, info = L.read_remote_lock(ISABI)
        except L.LockError as exc:
            if _LEGACY_NET_ERR_RE.search(str(exc) or "") and _mono() < deadline:
                msg = str(exc).splitlines()[0]
                if msg != shown_wait:
                    print(f"Release lock read hiccup ({msg[:180]}); retrying in {int(eff_poll)}s...", flush=True)
                    shown_wait = msg
                _sleep(min(eff_poll, max(0.0, deadline - _mono())))
                continue
            print(f"ERROR: {exc}", file=sys.stderr, flush=True)
            raise SystemExit(2) from None
        if not (info and L.held_by_me(info, ISABI)) and sha and not L.is_expired(info, L.TAKEOVER_GRACE_MIN):
            rem = deadline - _mono()
            desc = L.describe(info)
            if rem <= 0:
                print(
                    f"ERROR: RELEASE LOCK: {desc}.\nStill held after waiting {int(wait_s)}s; run again with --wait-lock to keep waiting.",
                    file=sys.stderr,
                    flush=True,
                )
                raise SystemExit(2)
            now_m = _mono()
            if desc != shown_wait or last_log is None or now_m - last_log >= 60:
                print(f"Waiting for release lock (polling every {int(eff_poll)}s, {int(rem)}s left): {desc}", flush=True)
                shown_wait, last_log = desc, now_m
            _sleep(min(eff_poll, max(0.0, rem)))
            continue
        try:
            return lock_mod().require_release_lock(ISABI, purpose=purpose, bypass=False)
        except SystemExit:
            if _mono() >= deadline:
                raise
            # A peer may have grabbed the free lock right before require_release_lock pushed, or a transient read hiccup occurred.
            try:
                sha_now, info_now = L.read_remote_lock(ISABI)
            except L.LockError as exc2:
                if _LEGACY_NET_ERR_RE.search(str(exc2) or "") and _mono() < deadline:
                    _sleep(min(eff_poll, max(0.0, deadline - _mono())))
                    continue
                raise
            if sha_now and not L.is_expired(info_now, L.TAKEOVER_GRACE_MIN) and not L.held_by_me(info_now, ISABI):
                _sleep(min(eff_poll, max(0.0, deadline - _mono())))
                continue
            raise


def build_arg_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(description="Publish a Manufacturing data top-up without shipping the shell.", allow_abbrev=False)
    ap.add_argument("stage", choices=["status", "check", "commit", "export", "upload", "r2", "pages", "wait-lock", "log-note", "lanes"])
    ap.add_argument("--rehearse", default="", metavar="LANE",
                    help="lanes: run that lane's checks (mfg, hsp, trd, re, hld, ins) against the seeds on disk; no pass is kept")
    ap.add_argument("--forget", default=None, metavar="ENTRY",
                    help="lanes: clear the sweep debt of an abandoned data-lane release whose commits never reached main")
    ap.add_argument("--why", default="", metavar="TEXT",
                    help="lanes --forget: optional reason logged when clearing an abandoned debt")
    ap.add_argument("--catch-up-d1", action="store_true",
                    help="export / upload: owner override allowing a lane release's D1 delta to carry catch-up rows of other lanes")
    ap.add_argument("--message", default="", help="Commit / deployment message (default: derived from the seed date)")
    ap.add_argument("--log-note", default="", help="pages / log-note: append sanitized *Status YYYY-MM-DD: ...* note under top release entry")
    ap.add_argument("--keep", action="store_true", help="pages: keep the release worktree and bundle for inspection")
    ap.add_argument("--no-release-lock", action="store_true", help="upload / r2 / pages without the release lock (owner only)")
    ap.add_argument("--skip-suite", action="store_true", help="check / commit: emergency bypass of the desktop suite gate")
    ap.add_argument(
        "--wait-lock",
        nargs="?",
        const=DEFAULT_WAIT_LOCK_S,
        default=None,
        type=int,
        metavar="SECONDS",
        help=f"upload / r2 / pages / wait-lock: wait up to SECONDS (default {DEFAULT_WAIT_LOCK_S}) polling the release lock",
    )
    ap.add_argument(
        "--poll-lock",
        default=DEFAULT_POLL_LOCK_S,
        type=int,
        metavar="SECONDS",
        help=f"seconds between release-lock polls when waiting (default {DEFAULT_POLL_LOCK_S})",
    )
    ap.add_argument("--holder", default="", help="optional holder name when taking the release lock")
    return ap


def parse_cli_args(argv: list[str] | None = None) -> argparse.Namespace:
    ap = build_arg_parser()
    a = ap.parse_args(argv)
    if a.wait_lock is not None and a.stage not in ("upload", "r2", "pages", "wait-lock"):
        ap.error("--wait-lock is only valid with upload, r2, pages or wait-lock")
    if a.log_note and a.stage not in ("pages", "log-note"):
        ap.error("--log-note is only valid with pages or log-note")
    if a.stage == "log-note" and not str(a.log_note or "").strip():
        ap.error("log-note requires --log-note")
    if a.rehearse and a.stage != "lanes":
        ap.error("--rehearse is only valid with lanes")
    if a.forget is not None:
        if a.stage != "lanes":
            ap.error("--forget is only valid with lanes")
        if not str(a.forget).strip():
            ap.error("--forget requires an entry id")
        if a.rehearse:
            ap.error("--forget cannot be combined with --rehearse")
    if a.why and a.forget is None:
        ap.error("--why is only valid with lanes --forget")
    if a.catch_up_d1 and a.stage not in ("export", "upload"):
        ap.error("--catch-up-d1 is only valid with export or upload")
    if a.no_release_lock and (a.stage == "wait-lock" or a.wait_lock is not None):
        ap.error("--no-release-lock cannot be combined with wait-lock / --wait-lock")
    eff_wait = (DEFAULT_WAIT_LOCK_S if a.wait_lock is None else a.wait_lock) if a.stage == "wait-lock" else (0 if a.wait_lock is None else a.wait_lock)
    if eff_wait < 0 or eff_wait > 3600:  # noqa: PLR2004
        ap.error("--wait-lock must be 0 to 3600 seconds")
    if a.poll_lock < 1 or a.poll_lock > 300:  # noqa: PLR2004
        ap.error("--poll-lock must be 1 to 300 seconds")
    a.eff_wait_lock = eff_wait
    return a


def main(argv: list[str] | None = None) -> int:
    a = parse_cli_args(argv)
    global NO_RELEASE_LOCK, RELEASE_HOLDER
    NO_RELEASE_LOCK = a.no_release_lock
    RELEASE_HOLDER = a.holder
    if a.stage in ("upload", "r2", "pages"):
        # Live writes (D1, R2, Pages) happen one release at a time: build/release_lock.py.
        _require_or_wait_release_lock(
            purpose=f"data-only release ({a.stage})",
            bypass=a.no_release_lock,
            wait_s=a.eff_wait_lock,
            poll_s=a.poll_lock,
            holder=a.holder,
        )
    elif a.stage == "wait-lock":
        _require_or_wait_release_lock(
            purpose="data-only release",
            bypass=False,
            wait_s=a.eff_wait_lock,
            poll_s=a.poll_lock,
            holder=a.holder,
        )
        return 0
    if a.stage == "status":
        stage_status()
    elif a.stage == "check":
        stage_check(skip_suite=a.skip_suite)
    elif a.stage == "commit":
        stage_commit(a.message, skip_suite=a.skip_suite)
    elif a.stage == "export":
        stage_export(catch_up_d1=a.catch_up_d1)
    elif a.stage == "upload":
        stage_upload(catch_up_d1=a.catch_up_d1)
    elif a.stage == "r2":
        stage_r2()
    elif a.stage == "log-note":
        if not append_release_status_note(a.log_note):
            raise SystemExit("ABORT: could not append status note to ISABICommandReleasesReference.md")
    elif a.stage == "lanes":
        stage_lanes(a.rehearse.strip().lower(), forget=(a.forget or "").strip(), why=a.why.strip())
    else:
        stage_pages_with_log(a.message, a.keep, log_note=a.log_note, holder=a.holder)
    return 0


if __name__ == "__main__":
    sys.exit(main())
