"""verify_min_shell_parity.py - offline gate for MIN_SYNC_SHELL_VER parity (d1_store.js == server.py)
and rolling-window lag bounds in build/sync_app.py. Touches only a temp directory.

Run: python build/verify_min_shell_parity.py
"""
from __future__ import annotations

import contextlib
import io
import os
import pathlib
import re
import subprocess
import sys
import tempfile

sys.stdout.reconfigure(encoding="utf-8")
BUILD = pathlib.Path(__file__).resolve().parent
ROOT = BUILD.parent
sys.path.insert(0, str(BUILD))

from _fixture_git import fixture_command, configure_fixture  # noqa: E402

import sync_app as SA  # noqa: E402

FAILED: list[str] = []
COUNT = 0


def check(label: str, got, want) -> None:
    global COUNT
    COUNT += 1
    if got != want:
        FAILED.append(f"{label}: got {got!r}, expected {want!r}")


def raises(label: str, fn) -> None:
    global COUNT
    COUNT += 1
    try:
        fn()
    except SystemExit:
        return
    FAILED.append(f"{label}: expected SystemExit")


def make_tree(tmp_root: pathlib.Path, label: str, d1_ver: str, srv_ver: str, app_fb_ver: str | None = None) -> tuple[str, str]:
    tmp = tmp_root / label
    app_dir = tmp / "isabi-app"
    site_dir = tmp / "isabi"
    (site_dir / "functions" / "_lib").mkdir(parents=True)
    for d in ("css", "js", "vendor"):
        (app_dir / d).mkdir(parents=True)
        (site_dir / "app" / d).mkdir(parents=True)
    (site_dir / "functions" / "_lib" / "d1_store.js").write_text(
        f"export const MIN_SYNC_SHELL_VER = '{d1_ver}';\n",
        encoding="utf-8",
    )
    (app_dir / "server.py").write_text(
        f'MIN_SYNC_SHELL_VER = "{srv_ver}"\n',
        encoding="utf-8",
    )
    fb_val = srv_ver if app_fb_ver is None else app_fb_ver
    fb_line = f"const MIN_SYNC_SHELL_FALLBACK = '{fb_val}';\n" if fb_val != "__OMIT__" else ""
    files = {
        "index.html": "<!doctype html><html></html>\n",
        "sw.js": f"const SHELL_CACHE = 'isabi-mfg-v{srv_ver}';\n",
        "manifest.json": f'{{"name":"ISABI","version":"{srv_ver}"}}\n',
        "css/app.css": f"/* app.css v{srv_ver} */\n",
        "js/app.js": f"/* app.js v{srv_ver} */\n{fb_line}",
        "js/geo_dispatch.js": f"/* geo_dispatch.js v{srv_ver} */\n",
        "js/i18n.js": f"/* i18n.js v{srv_ver} */\n",
        "js/step_up_auth.js": f"/* step_up_auth.js v{srv_ver} */\n",
    }
    for rel, body in files.items():
        raw_b = body.encode("utf-8")
        (app_dir / rel).write_bytes(raw_b)
        if rel.startswith("js/") and rel.endswith(".js") and pathlib.Path(rel).name not in SA.RAW_JS_FILES:
            hdr = SA.expected_synced_js_header(rel, raw_b, split_i18n=False)
            stamped = hdr + raw_b
            (site_dir / "app" / rel).write_bytes(stamped)
            h_rel = SA.hashed_asset_rel_for_canonical(rel, stamped)
            (site_dir / "app" / h_rel).write_bytes(stamped)
        elif rel.startswith("css/") and rel.endswith(".css"):
            hdr = SA.expected_synced_css_header(rel, raw_b)
            stamped = hdr + raw_b
            (site_dir / "app" / rel).write_bytes(stamped)
            h_rel = SA.hashed_asset_rel_for_canonical(rel, stamped)
            (site_dir / "app" / h_rel).write_bytes(stamped)
        else:
            (site_dir / "app" / rel).write_bytes(raw_b)
    return str(app_dir), str(site_dir)


_PUBLIC_ROSTER_STUB = (
    b"/* Public bundle stub: real dev seats live only in server D1 */\n"
    b"window.__ISABI_LOCAL_DEV_USERS = [];\n"
    b"window.__ISABI_LOCAL_MULTI_SEATS = [];\n"
)


def _is_transformed_js_rel(rel: str) -> bool:
    return rel.startswith("js/") and rel.endswith(".js") and pathlib.Path(rel).name not in SA.RAW_JS_FILES


def _is_transformed_css_rel(rel: str) -> bool:
    return rel.startswith("css/") and rel.endswith(".css") and rel.count("/") == 1


def _iter_expected_bundle_rels(app_root: pathlib.Path) -> tuple[list[str], bool]:
    rels: list[str] = []
    split_i18n = False
    i18n_src = app_root / "js" / "i18n.js"
    if i18n_src.is_file():
        split_i18n = SA.has_splittable_i18n_dict(i18n_src.read_bytes())
    for fname in SA.TOP_FILES:
        if (app_root / fname).is_file():
            rels.append(fname)
    for dname in SA.SUB_DIRS:
        base = app_root / dname
        if not base.is_dir():
            continue
        for p in sorted(base.rglob("*")):
            if not p.is_file():
                continue
            rel = p.relative_to(app_root).as_posix()
            if dname == "js" and p.parent == base and p.name in SA.EXCLUDED_JS_FILES:
                continue
            if dname in ("js", "css") and p.parent == base and SA.HASHED_ASSET_RE.match(p.name):
                continue
            rels.append(rel)
            if rel == "js/i18n.js" and split_i18n:
                rels.append("js/i18n_ar.js")
                rels.append("js/i18n_fr.js")
    return rels, split_i18n


def check_bundle_parity(app_root: str | pathlib.Path, site_root: str | pathlib.Path, *, sync_in_progress: bool) -> None:
    if sync_in_progress:
        return
    import hashlib
    app_p = pathlib.Path(app_root)
    out_p = pathlib.Path(site_root) / "app"
    expected_rels, split_i18n = _iter_expected_bundle_rels(app_p)
    i18n_src_bytes = (app_p / "js" / "i18n.js").read_bytes() if (app_p / "js" / "i18n.js").is_file() else b""
    expected_hashed_rels: set[str] = set()
    for rel in expected_rels:
        is_split_locale = rel in ("js/i18n_ar.js", "js/i18n_fr.js")
        src_f = (app_p / "js" / "i18n.js") if is_split_locale else (app_p / rel)
        dst_f = out_p / rel
        if not src_f.is_file():
            raise SystemExit(f"ERROR: Missing source shell file: {src_f}")
        if not dst_f.is_file():
            raise SystemExit(f"ERROR: Missing synced bundle file: {dst_f}")
        if rel == "js/local_dev_roster.js":
            if dst_f.read_bytes() != _PUBLIC_ROSTER_STUB:
                raise SystemExit(f"ERROR: Public stub mismatch on {rel} ({dst_f}); run python build/sync_app.py")
        elif _is_transformed_js_rel(rel):
            src_bytes = i18n_src_bytes if rel in ("js/i18n.js", "js/i18n_ar.js", "js/i18n_fr.js") else src_f.read_bytes()
            want_hdr = SA.expected_synced_js_header(rel, src_bytes, split_i18n=split_i18n)
            dst_bytes = dst_f.read_bytes()
            if not dst_bytes.startswith(want_hdr) or len(dst_bytes) <= len(want_hdr) or b"\r\n" in dst_bytes:
                raise SystemExit(f"ERROR: Synced JS stamp mismatch on {rel} ({dst_f} vs {src_f}); run python build/sync_app.py")
            if rel.count("/") == 1:
                h_rel = SA.hashed_asset_rel_for_canonical(rel, dst_bytes)
                h_f = out_p / h_rel
                if not h_f.is_file() or h_f.read_bytes() != dst_bytes:
                    raise SystemExit(f"ERROR: Synced hashed JS mismatch on {h_rel}; run python build/sync_app.py")
                expected_hashed_rels.add(h_rel)
        elif _is_transformed_css_rel(rel):
            want_hdr = SA.expected_synced_css_header(rel, src_f.read_bytes())
            dst_bytes = dst_f.read_bytes()
            if not dst_bytes.startswith(want_hdr) or len(dst_bytes) <= len(want_hdr) or b"\r\n" in dst_bytes:
                raise SystemExit(f"ERROR: Synced CSS stamp mismatch on {rel} ({dst_f} vs {src_f}); run python build/sync_app.py")
            h_rel = SA.hashed_asset_rel_for_canonical(rel, dst_bytes)
            h_f = out_p / h_rel
            if not h_f.is_file() or h_f.read_bytes() != dst_bytes:
                raise SystemExit(f"ERROR: Synced hashed CSS mismatch on {h_rel}; run python build/sync_app.py")
            expected_hashed_rels.add(h_rel)
        elif rel in ("index.html", "sw.js"):
            raw_src = src_f.read_bytes().replace(b"\r\n", b"\n")
            dst_bytes = dst_f.read_bytes()
            if raw_src != dst_bytes:
                src_sha = hashlib.sha256(raw_src).hexdigest()
                stamp = (f"{SA.SYNC_HTML_STAMP_PREFIX}{src_sha} -->" if rel == "index.html" else f"{SA.SYNC_SW_SRC_STAMP_PREFIX}{src_sha} */").encode("ascii")
                if stamp not in dst_bytes or b"\r\n" in dst_bytes:
                    raise SystemExit(f"ERROR: Synced bundle mismatch on {rel} ({dst_f} != {src_f}); run python build/sync_app.py")
        elif src_f.read_bytes() != dst_f.read_bytes():
            raise SystemExit(f"ERROR: Synced bundle mismatch on {rel} ({dst_f} != {src_f}); run python build/sync_app.py")
    expected_set = set(expected_rels) | expected_hashed_rels
    for dname in SA.SUB_DIRS:
        out_dir = out_p / dname
        if not out_dir.is_dir():
            continue
        for p in sorted(out_dir.rglob("*")):
            if not p.is_file():
                continue
            rel = p.relative_to(out_p).as_posix()
            if rel not in expected_set:
                raise SystemExit(f"ERROR: Extra synced bundle file {rel} in {out_p} absent from {app_p}; clean & run python build/sync_app.py")


def check_repo_parity(app_ver_in: str, site_ver_in: str, app_root: str, site_root: str, *, sync_in_progress: bool) -> tuple[str, str]:
    fl_app = SA.verify_min_sync_shell_parity(app_ver_in, app_root, site_root)
    if sync_in_progress:
        return fl_app, fl_app
    fl_site = SA.verify_min_sync_shell_parity(site_ver_in, app_root, site_root)
    check_bundle_parity(app_root, site_root, sync_in_progress=False)
    return fl_app, fl_site


# 1. Live tree parity & lag check (pre-copy during sync_app.py validates source sw.js only; post-copy validates app/sw.js too)
app_sw = pathlib.Path(SA.APP_SRC_ROOT) / "sw.js"
site_sw = ROOT / "app" / "sw.js"
app_ver = re.search(r"SHELL_CACHE\s*=\s*['\"]isabi-mfg-v([0-9.]+)['\"]", app_sw.read_text(encoding="utf-8")).group(1)
site_ver = re.search(r"SHELL_CACHE\s*=\s*['\"]isabi-mfg-v([0-9.]+)['\"]", site_sw.read_text(encoding="utf-8")).group(1)
sync_in_progress = os.environ.get("ISABI_SYNC_IN_PROGRESS") == "1"
floor_app, floor_site = check_repo_parity(app_ver, site_ver, SA.APP_SRC_ROOT, str(ROOT), sync_in_progress=sync_in_progress)
check("live repo floor parity matches across app & site", floor_app, floor_site)
d1_src = (ROOT / "functions" / "_lib" / "d1_store.js").read_text(encoding="utf-8")
srv_src = (pathlib.Path(SA.APP_SRC_ROOT) / "server.py").read_text(encoding="utf-8")
app_js_src = (pathlib.Path(SA.APP_SRC_ROOT) / "js" / "app.js").read_text(encoding="utf-8")
check("d1_store.js GET /device_unsent includes minSyncShellVer", "minSyncShellVer" in d1_src, True)
check("server.py GET /device_unsent includes minSyncShellVer", "minSyncShellVer" in srv_src, True)
check("js/app.js wires devicesMinSyncShellVer from minSyncShellVer", ("devicesMinSyncShellVer" in app_js_src and "minSyncShellVer" in app_js_src), True)

with tempfile.TemporaryDirectory(prefix="min_shell_parity_") as _tmp_dir:
    _tmp_root = pathlib.Path(_tmp_dir)
    # 2. Exact match & bounded lag succeed
    a_ok, s_ok = make_tree(_tmp_root, "ok", "19.6.425", "19.6.425")
    check("exact match (sw == floor) passes", SA.verify_min_sync_shell_parity("19.6.425", a_ok, s_ok), "19.6.425")
    check("lag of 1 release (sw = floor + 1) passes", SA.verify_min_sync_shell_parity("19.6.426", a_ok, s_ok), "19.6.425")
    check("lag exactly at MAX_MIN_SHELL_LAG passes", SA.verify_min_sync_shell_parity(f"19.6.{425 + SA.MAX_MIN_SHELL_LAG}", a_ok, s_ok), "19.6.425")

    # 3. Pre-sync vs post-sync stale-bundle edge case: source sw.js / bundle matches while pre-copy site lags below floor or differs on js/app.js
    check("pre-sync mode passes when source sw matches floor while pre-copy site sw lags below floor",
          check_repo_parity("19.6.425", "19.6.424", a_ok, s_ok, sync_in_progress=True),
          ("19.6.425", "19.6.425"))
    raises("post-sync mode stops when copied site sw still lags below floor",
           lambda: check_repo_parity("19.6.425", "19.6.424", a_ok, s_ok, sync_in_progress=False))
    for drift_rel in ("js/app.js", "css/app.css", "js/i18n.js", "js/step_up_auth.js", "manifest.json"):
        a_bdrift, s_bdrift = make_tree(_tmp_root, "bdrift_" + drift_rel.replace("/", "_").replace(".", "_"), "19.6.425", "19.6.425")
        (pathlib.Path(s_bdrift) / "app" / drift_rel).write_text("/* stale */\n", encoding="utf-8")
        check(f"pre-sync mode skips unsynced app/{drift_rel} mismatch",
              check_repo_parity("19.6.425", "19.6.425", a_bdrift, s_bdrift, sync_in_progress=True),
              ("19.6.425", "19.6.425"))
        raises(f"post-sync mode stops when app/{drift_rel} differs from isabi-app",
               lambda r_a=a_bdrift, r_s=s_bdrift: check_repo_parity("19.6.425", "19.6.425", r_a, r_s, sync_in_progress=False))

    # 4. Mismatch, excessive lag, floor > sw, major/minor drift, and malformed strings fail
    a_mis, s_mis = make_tree(_tmp_root, "mis", "19.6.425", "19.6.420")
    raises("d1_store.js vs server.py mismatch stops sync", lambda: SA.verify_min_sync_shell_parity("19.6.425", a_mis, s_mis))
    a_fb_ahead, s_fb_ahead = make_tree(_tmp_root, "fb_ahead", "19.6.425", "19.6.425", "19.6.420")
    check("server floor auto-advanced ahead of js/app.js MIN_SYNC_SHELL_FALLBACK passes", SA.verify_min_sync_shell_parity("19.6.430", a_fb_ahead, s_fb_ahead), "19.6.425")
    a_fb_above, s_fb_above = make_tree(_tmp_root, "fb_above", "19.6.425", "19.6.425", "19.6.430")
    raises("js/app.js MIN_SYNC_SHELL_FALLBACK above MIN_SYNC_SHELL_VER stops sync", lambda: SA.verify_min_sync_shell_parity("19.6.430", a_fb_above, s_fb_above))
    a_fb_omit, s_fb_omit = make_tree(_tmp_root, "fb_omit", "19.6.425", "19.6.425", "__OMIT__")
    raises("missing js/app.js MIN_SYNC_SHELL_FALLBACK stops sync", lambda: SA.verify_min_sync_shell_parity("19.6.425", a_fb_omit, s_fb_omit))
    a_fb_bad, s_fb_bad = make_tree(_tmp_root, "fb_bad", "19.6.425", "19.6.425", "19.6.bad")
    raises("malformed js/app.js MIN_SYNC_SHELL_FALLBACK stops sync", lambda: SA.verify_min_sync_shell_parity("19.6.425", a_fb_bad, s_fb_bad))
    raises("lag > MAX_MIN_SHELL_LAG stops sync", lambda: SA.verify_min_sync_shell_parity(f"19.6.{425 + SA.MAX_MIN_SHELL_LAG + 1}", a_ok, s_ok))
    raises("floor > sw stops sync", lambda: SA.verify_min_sync_shell_parity("19.6.424", a_ok, s_ok))
    raises("floor on a later line than sw stops sync", lambda: SA.verify_min_sync_shell_parity("19.5.999", a_ok, s_ok))

    a_bad, s_bad = make_tree(_tmp_root, "bad", "19.6.bad", "19.6.bad")
    raises("malformed MIN_SYNC_SHELL_VER stops sync", lambda: SA.verify_min_sync_shell_parity("19.6.425", a_bad, s_bad))

    # 5. Version levels (owner 2026-12-06): the shell moves MAJOR / MINOR / PATCH, so the lag is counted in shipped
    #    releases (the shell versions on isabi origin/main), never in patch numbers across a line.
    hist = [f"19.6.{p}" for p in range(440, 409, -1)]   # shipped 19.6.410 to 19.6.440, newest first
    raises("19.7.0 over a 19.6.425 floor: 15 shipped above it plus 19.7.0 = 16 releases stops sync",
           lambda: SA.verify_min_sync_shell_parity("19.7.0", a_ok, s_ok, history=hist))
    a_l, s_l = make_tree(_tmp_root, "line", "19.6.430", "19.6.430", "19.6.420")
    check("lag across 19.6.x -> 19.7.0 counted in releases: 10 shipped above 19.6.430 plus 19.7.0 = 11 passes",
          SA.verify_min_sync_shell_parity("19.7.0", a_l, s_l, history=hist), "19.6.430")
    check("lag across a MAJOR boundary (19.6.430 under 20.0.0) counted the same way passes",
          SA.verify_min_sync_shell_parity("20.0.0", a_l, s_l, history=hist), "19.6.430")
    raises("16 releases behind across the boundary stops sync",
           lambda: SA.verify_min_sync_shell_parity("19.7.0", a_l, s_l, history=hist + [f"19.6.{p}" for p in range(445, 440, -1)]))
    kept_buf = io.StringIO()
    os.environ[SA.MIN_SHELL_KEPT_ENV] = "19.6.425@19.7.0"
    try:
        with contextlib.redirect_stdout(kept_buf):
            got_kept = SA.verify_min_sync_shell_parity("19.7.0", a_ok, s_ok, history=hist)
        os.environ[SA.MIN_SHELL_KEPT_ENV] = "19.6.425@19.7.1"
        raises("ISABI_MIN_SHELL_KEPT counts only for that exact floor and shell",
               lambda: SA.verify_min_sync_shell_parity("19.7.0", a_ok, s_ok, history=hist))
    finally:
        os.environ.pop(SA.MIN_SHELL_KEPT_ENV, None)
    check("a floor the release kept uncounted (ISABI_MIN_SHELL_KEPT from release_batch.py) is a NOTE, never a stop",
          (got_kept, "the release kept it" in kept_buf.getvalue()), ("19.6.425", True))
    note_buf = io.StringIO()
    with contextlib.redirect_stdout(note_buf):
        got_none = SA.verify_min_sync_shell_parity("19.7.0", a_l, s_l, read_history=False)
    check("no history across the boundary: the floor is not judged (passes) and a NOTE says so",
          (got_none, "could not be read" in note_buf.getvalue()), ("19.6.430", True))
    check("no history on one line: the old rule (patch numbers) still passes within 15",
          SA.verify_min_sync_shell_parity("19.6.445", a_l, s_l, read_history=False), "19.6.430")
    raises("no history on one line: the old rule still stops sync past 15",
           lambda: SA.verify_min_sync_shell_parity("19.6.446", a_l, s_l, read_history=False))
    a_fb_line, s_fb_line = make_tree(_tmp_root, "fb_line", "19.7.2", "19.7.2", "19.6.444")
    check("js/app.js MIN_SYNC_SHELL_FALLBACK on an older line (19.6.444 under 19.7.2) passes",
          SA.verify_min_sync_shell_parity("19.7.5", a_fb_line, s_fb_line, read_history=False), "19.7.2")
    a_fb_up, s_fb_up = make_tree(_tmp_root, "fb_up", "19.7.2", "19.7.2", "19.8.0")
    raises("js/app.js MIN_SYNC_SHELL_FALLBACK on a later line than the floor stops sync",
           lambda: SA.verify_min_sync_shell_parity("19.8.1", a_fb_up, s_fb_up, read_history=False))

    # 6. The history itself, read from git (one bounded git log + cat-file --batch): a tiny isabi repo whose
    #    origin/main carries one app/sw.js commit per shipped shell.
    g_repo = _tmp_root / "git_isabi"
    g_repo.mkdir()
    g_env = dict(os.environ, GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@t", GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@t")

    def _g(*args: str) -> str:
        return subprocess.run(["git", *args], cwd=str(g_repo), env=g_env, capture_output=True, text=True, check=True).stdout.strip()

    _g(*fixture_command("init", g_repo), "-q", "-b", "main")
    configure_fixture(g_repo)
    (g_repo / "app").mkdir()
    for p in range(420, 431):
        (g_repo / "app" / "sw.js").write_text(f"const SHELL_CACHE = 'isabi-mfg-v19.6.{p}';\n", encoding="utf-8")
        _g("add", "-A")
        _g("commit", "-q", "-m", f"v19.6.{p}")
    (g_repo / "README").write_text("not the shell\n", encoding="utf-8")
    _g("add", "-A")
    _g("commit", "-q", "-m", "docs: readme")
    _g("update-ref", "refs/remotes/origin/main", "HEAD")
    check("shipped versions read from origin/main app/sw.js history (distinct, newest first)",
          SA.SV.shipped_versions(g_repo, "origin/main"), [f"19.6.{p}" for p in range(430, 419, -1)])
    check("no origin/main to read: no history (None), never an error", SA.SV.shipped_versions(_tmp_root, "origin/main"), None)

    def _floor_in_repo(ver: str) -> None:
        (g_repo / "functions" / "_lib").mkdir(parents=True, exist_ok=True)
        (g_repo / "functions" / "_lib" / "d1_store.js").write_text(f"export const MIN_SYNC_SHELL_VER = '{ver}';\n", encoding="utf-8")

    _floor_in_repo("19.6.420")
    a_g, _s_g = make_tree(_tmp_root, "gitfloor", "19.6.420", "19.6.420")
    check("sync_app reads that history from isabi_root: 10 shipped above 19.6.420 plus 19.7.0 = 11 passes",
          SA.verify_min_sync_shell_parity("19.7.0", a_g, str(g_repo)), "19.6.420")
    _floor_in_repo("19.6.415")
    a_g2, _s_g2 = make_tree(_tmp_root, "gitfloor2", "19.6.415", "19.6.415")
    raises("...and 16 releases behind across the boundary stops sync (19.6.415: 11 read, 4 counted below them on the "
           "same line, plus 19.7.0)",
           lambda: SA.verify_min_sync_shell_parity("19.7.0", a_g2, str(g_repo)))

if FAILED:
    print(f"verify_min_shell_parity: {len(FAILED)} of {COUNT} checks FAILED")
    for item in FAILED:
        print("  FAIL", item)
    sys.exit(1)
print(f"verify_min_shell_parity: {COUNT}/{COUNT} passed (floor={floor_app}, max_lag={SA.MAX_MIN_SHELL_LAG})")
