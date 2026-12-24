#!/usr/bin/env python3
"""Gate: Phase 4 Post-Sweep Safety Net (Rules 1-5 of release-lanes-plan §4.5).

Validates in isolated temporary git bare+worktree repos:
  Rule 1: debt cap (shipped default 4 unswept narrow releases / 6 h, owner D2; the drill pins 3 / 90 min by env);
          Shared core done() clears ancestor debt.
  Rule 2: Pinned-SHA sweep survives mid-sweep main advances and BUSY yields without floating targets.
  Rule 3: Chronological culprit search runs only the single failed check across grouped releases.
  Rule 4: Failed post-sweep freezes narrow tiers to Shared core and stages a clean roll-forward `revert-culprit`.
  Rule 5: Forbidden narrow paths (schema, seed, migrations, functions, sw.js, manifest, rm, mv) fail closed.
  Phase 5: a batch lead narrowed owes its sweep at done() even under a debt freeze (10); the phone notice drill
          (`sweep-drill`) leaves the request the THEO host service reads, waits for its receipt, never reaches the
          release room, and agrees with theo-hub on file names and key shape (11).
Usage:
  python build/verify_post_sweep_safety.py
"""
from __future__ import annotations

import datetime as dt
import json
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile

BUILD = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(BUILD))

from _fixture_git import fixture_command  # noqa: E402

import gate_manifest as GM  # noqa: E402
import release_batch as RB  # noqa: E402
import release_lock as RL  # noqa: E402
import release_scope as RS  # noqa: E402
import release_tiers as RT  # noqa: E402
import sync_app as SA  # noqa: E402

PASSES = 0
FAILS: list[str] = []


def check(ok: bool, label: str, detail: str = "") -> None:
    global PASSES
    if ok:
        PASSES += 1
        print(f"  PASS {label}", flush=True)
    else:
        msg = f"{label}{' :: ' + detail if detail else ''}"
        FAILS.append(msg)
        print(f"  FAIL {msg}", flush=True)


def _git(repo: pathlib.Path, *args: str, check_rc: bool = True) -> str:
    env = {**os.environ, "GIT_AUTHOR_NAME": "Test", "GIT_AUTHOR_EMAIL": "t@x",
           "GIT_COMMITTER_NAME": "Test", "GIT_COMMITTER_EMAIL": "t@x"}
    r = subprocess.run(["git", "-c", "core.autocrlf=false", *args], cwd=repo, capture_output=True, text=True, encoding="utf-8", env=env)
    if check_rc and r.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)} in {repo} failed: {r.stderr.strip()}")
    return r.stdout.strip()


def _init_repos(tmp: pathlib.Path) -> tuple[pathlib.Path, pathlib.Path, pathlib.Path, pathlib.Path, dict]:
    """Create bare remotes + S1, D worktree pairs mirroring real isabi + isabi-app."""
    remote_site = tmp / "remote-site.git"
    remote_app = tmp / "remote-app.git"
    for r in (remote_site, remote_app):
        subprocess.run(["git", *fixture_command("init"), "--bare", str(r)], check=True, capture_output=True)

    s1_root = tmp / "s1"
    s1_site = s1_root / "isabi"
    s1_app = s1_root / "isabi-app"
    subprocess.run(["git", *fixture_command("clone"), str(remote_site), str(s1_site)], check=True, capture_output=True)
    subprocess.run(["git", *fixture_command("clone"), str(remote_app), str(s1_app)], check=True, capture_output=True)
    for r in (s1_site, s1_app):
        _git(r, "checkout", "-B", "main")
        _git(r, "config", "user.name", "Test")
        _git(r, "config", "user.email", "t@x")

    (s1_app / "build").mkdir(parents=True)
    (s1_app / "js").mkdir(parents=True)
    (s1_app / "sw.js").write_text("const SHELL_CACHE = 'isabi-mfg-v19.6.100';\n", encoding="utf-8")
    (s1_app / "index.html").write_text("<!doctype html><html><script src='app.js?v=19.6.100'></script></html>\n", encoding="utf-8")
    (s1_app / "manifest.json").write_text('{"name":"ISABI","start_url":"/?v=19.6.100"}\n', encoding="utf-8")
    (s1_app / "js" / "app.js").write_text("function f() { return 1; }\n", encoding="utf-8")
    (s1_app / "js" / "totp_auth.js").write_text("// totp\n", encoding="utf-8")
    (s1_app / "build" / "verify_culprit_gate.py").write_text("import sys\nsys.exit(0)\n", encoding="utf-8")
    _git(s1_app, "add", "-A")
    _git(s1_app, "commit", "-m", "init app")
    _git(s1_app, "push", "-u", "origin", "main")

    (s1_site / "build").mkdir(parents=True)
    (s1_site / "app" / "js").mkdir(parents=True)
    (s1_site / "app" / "sw.js").write_text("const SHELL_CACHE = 'isabi-mfg-v19.6.100';\n", encoding="utf-8")
    (s1_site / "build" / "sync_app.py").write_text('print("sync")\n# "--scoped-fast-track" "--gates-passed" "--tier-plan"\n', encoding="utf-8")
    _git(s1_site, "add", "-A")
    _git(s1_site, "commit", "-m", "init site")
    _git(s1_site, "push", "-u", "origin", "main")

    d_root = tmp / "driver"
    d_site = d_root / "isabi"
    d_app = d_root / "isabi-app"
    subprocess.run(["git", *fixture_command("clone"), str(remote_site), str(d_site)], check=True, capture_output=True)
    subprocess.run(["git", *fixture_command("clone"), str(remote_app), str(d_app)], check=True, capture_output=True)
    for r in (d_site, d_app):
        _git(r, "config", "user.name", "Driver")
        _git(r, "config", "user.email", "d@x")

    store = {"lock": None, "entries": {}}
    return s1_site, s1_app, d_site, d_app, store


DRILL_KEY_RE = r"^isabi-rel-sweep-drill-\d{8}T\d{6}Z-[0-9a-f]{6}$"   # theo-hub unsaved-work.js RELEASE_POST_SWEEP_DRILL_KEY_RE


def drill_checks() -> None:
    """Phase 5 phone notice drill (owner 2026-12-10 "#2"): `release_batch.py sweep-drill` leaves the request the THEO
    host service reads, waits for its receipt, and never touches the release room."""
    import re
    print("11. phone notice drill (sweep-drill)", flush=True)
    tmp = pathlib.Path(tempfile.mkdtemp(prefix="isabi-sweep-drill-"))
    saved = {k: os.environ.get(k) for k in (RB.POST_SWEEP_DIR_ENV, "ISABI_RELEASE_LIVE_SHELL")}
    orig_mono, orig_req = RB._mono, RL._cf_request
    room_calls: list = []

    def _no_room(*a, **k):
        room_calls.append(a)
        raise AssertionError("sweep-drill must not reach the release room")

    req_p, rec_p = tmp / RB.SWEEP_DRILL_FILE, tmp / RB.SWEEP_DRILL_RECEIPT_FILE
    quiet = lambda *_a, **_k: None  # noqa: E731
    try:
        os.environ[RB.POST_SWEEP_DIR_ENV] = str(tmp)
        os.environ["ISABI_RELEASE_LIVE_SHELL"] = "19.6.567"
        RL._cf_request = _no_room
        t0 = 1_765_375_200.0   # 2025-12-10T14:00:00Z, a fixed clock
        st_q, _m = RB.sweep_drill(wait_s=0, say=quiet, clock=lambda: t0)
        doc = json.loads(req_p.read_text(encoding="utf-8"))
        check(st_q == "QUEUED" and doc.get("kind") == "drill" and re.match(DRILL_KEY_RE, str(doc.get("key")))
              and doc.get("versions") == ["19.6.567"] and doc.get("atMs") == int(t0 * 1000) and doc.get("by"),
              "11a sweep-drill leaves one request the service reads (drill key, live version, time, this PC)", json.dumps(doc))
        st_again, _m = RB.sweep_drill(wait_s=0, say=quiet, clock=lambda: t0 + 60)
        check(st_again == "WAITING" and json.loads(req_p.read_text(encoding="utf-8"))["key"] == doc["key"],
              "11b a second drill while one waits sends nothing new")
        req_p.write_text(json.dumps({**doc, "atMs": int((t0 - 31 * 60) * 1000)}), encoding="utf-8")
        st_stale, _m = RB.sweep_drill(wait_s=0, say=quiet, clock=lambda: t0)
        check(st_stale == "QUEUED" and json.loads(req_p.read_text(encoding="utf-8"))["key"] != doc["key"],
              "11c a request older than 30 minutes (the service ignores it) does not block a new drill")

        def _answer(ok_n: int, dev_n: int):
            def _sleep(_s):
                key = json.loads(req_p.read_text(encoding="utf-8"))["key"]
                rec_p.write_text(json.dumps({"v": 1, "key": key, "sentAt": "2025-12-10T14:00:05Z", "by": "Theo",
                                             "devices": dev_n, "ok": ok_n, **({"error": "Push HTTP 410"} if not ok_n else {})}),
                                 encoding="utf-8")
            return _sleep
        req_p.unlink()
        st_sent, m_sent = RB.sweep_drill(wait_s=30, say=quiet, sleep=_answer(1, 2), clock=lambda: t0)
        req_p.unlink(missing_ok=True)
        st_ns, m_ns = RB.sweep_drill(wait_s=30, say=quiet, sleep=_answer(0, 1), clock=lambda: t0)
        req_p.unlink(missing_ok=True)
        rec_p.write_text(json.dumps({"key": "isabi-rel-sweep-drill-20251210T135000Z-000000", "ok": 1, "devices": 1}), encoding="utf-8")
        fake_now = [0.0]
        RB._mono = lambda: fake_now[0]

        def _tick(s):
            fake_now[0] += s
        st_to, _m = RB.sweep_drill(wait_s=5, say=quiet, sleep=_tick, clock=lambda: t0)
        check(st_sent == "SENT" and "1 of 2" in m_sent and st_ns == "NOT_SENT" and "410" in m_ns
              and st_to == "WAITING" and req_p.is_file(),
              "11d it waits for its own receipt: SENT (n of m phones), NOT_SENT (none took it), WAITING (no receipt, "
              "an older receipt is not this drill's; the request stays)", f"{st_sent} {st_ns} {st_to}")
        check(not room_calls, "11e the drill never reaches the release room (no lane freezes, no card shows a failed sweep)")
        hub = next((p for p in (BUILD.parent.parent / "theo-hub" / "unsaved-work.js",
                                pathlib.Path.home() / "bhfirms" / "theo-hub" / "unsaved-work.js") if p.is_file()), None)
        if hub is None:
            print("  NOTE theo-hub not next to this checkout: 11f (file names and key shape agree with the service) skipped",
                  flush=True)
        else:
            js = hub.read_text(encoding="utf-8")
            if "RELEASE_POST_SWEEP_DRILL_FILE" not in js:
                print(f"  NOTE {hub} has no drill reader yet (theo-hub before Phase 5): 11f skipped", flush=True)
            else:
                check(f"'{RB.SWEEP_DRILL_FILE}'" in js and f"'{RB.SWEEP_DRILL_RECEIPT_FILE}'" in js
                      and f"RELEASE_POST_SWEEP_DRILL_MAX_AGE_MS = {RB.SWEEP_DRILL_MAX_AGE_S // 60} * 60 * 1000" in js
                      and f"/{DRILL_KEY_RE}/" in js
                      and "'release-post-sweep'" in js,
                      f"11f file names, folder, age limit and key shape agree with the THEO host service ({hub})")
    finally:
        RB._mono, RL._cf_request = orig_mono, orig_req
        for k, v in saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        shutil.rmtree(tmp, ignore_errors=True)


def main() -> int:
    tmp = pathlib.Path(tempfile.mkdtemp(prefix="isabi-p4-safety-"))
    saved_env = dict(os.environ)
    orig_exec = RB._lead_exec
    orig_store = {
        "req": RL._cf_request, "cfg": RL._cf_config, "bk": RL._release_backend,
        "bat": RB._on_battery, "quiet": RB._quiet_host_active,
        "fetch": RB._fetch_main, "spawn": RB._maybe_spawn_post_sweep,
    }
    try:
        s1_site, s1_app, d_site, d_app, store = _init_repos(tmp)
        sweep_dir = tmp / "sweep-work"
        os.environ["ISABI_POST_SWEEP_DIR"] = str(sweep_dir)
        os.environ["ISABI_RELEASE_ROOT"] = str(tmp)
        os.environ["ISABI_RELEASE_BATCH_LOG"] = str(tmp / "batches.log")   # release_batch.BATCH_LOG_ENV (also moves shadow rows)
        # done() below runs on a stand-in Cloudflare backend, so it would write its stand-in batches into the real
        # ~/bhfirms/memory/ISABICommandReleasesReference.md (it did on 2026-12-09 and 2026-12-10). Never.
        os.environ[RB.RELEASE_LOG_ENV] = "off"
        os.environ["ISABI_PASSES"] = "0"
        os.environ["ISABI_POST_SWEEP_MAX_RELEASES"] = "3"
        os.environ["ISABI_POST_SWEEP_MAX_AGE_S"] = "5400"

        def fake_cf(method: str, path: str, payload=None, **_kw):
            body = payload or {}
            if path == "/state":
                return {"ok": True, "lock": store["lock"], "lockVersion": ("lk1" if store["lock"] else None), "entries": [
                    {"id": eid, "version": v["v"], "entry": dict(v["entry"])}
                    for eid, v in store["entries"].items()
                ]}
            if path == "/queue":
                return {"ok": True, "entries": [
                    {"id": eid, "version": v["v"], "entry": dict(v["entry"])}
                    for eid, v in store["entries"].items()
                ]}
            if path == "/lock":
                return {"ok": True, "lock": store["lock"], "version": ("lk1" if store["lock"] else None)}
            if path == "/queue/upsert":
                eid = body["id"]
                cur = store["entries"].get(eid)
                nv = "v-" + str(len(store["entries"]) + 1)
                store["entries"][eid] = {"v": nv if not cur else cur["v"] + "+", "entry": dict(body["entry"])}
                return {"ok": True}
            if path == "/queue/cas":
                eid = body["entryId"]
                cur = store["entries"].get(eid)
                if not cur or cur["v"] != body["expectedVersion"]:
                    return {"ok": True, "swapped": False}
                if body.get("entry") is None:
                    store["entries"].pop(eid, None)
                    return {"ok": True, "swapped": True}
                cur["entry"] = dict(body["entry"])
                cur["v"] = cur["v"] + "+"
                return {"ok": True, "swapped": True, "version": cur["v"]}
            if path == "/lock/cas":
                store["lock"] = body.get("lock")
                return {"ok": True, "swapped": True, "version": "lk2"}
            if path == "/queue/delete":
                store["entries"].pop(body["entryId"], None)
                return {"ok": True}
            raise AssertionError(f"unexpected CF path: {method} {path}")

        RL._cf_request = fake_cf
        RL._cf_config = lambda _c=None: ("https://relay.example", "tok")
        RL._release_backend = lambda *_a: "cloudflare"
        RB._on_battery = lambda: False
        RB._quiet_host_active = lambda: False
        RB._maybe_spawn_post_sweep = lambda _c=None: False
        RB._fetch_main = lambda r: _git(r, "fetch", "-q", "origin")
        check(RB._resolve_release_log_path(d_site) == (None, False),
              "0 the stand-in batches never reach the real release log (THEO_RELEASE_LOG=off)")

        # ------------------------------------------------------------------ Rule 1: debt cap & shared clear
        now_dt = dt.datetime.now(dt.timezone.utc)
        old_iso = (now_dt - dt.timedelta(minutes=95)).strftime("%Y-%m-%dT%H:%M:%SZ")
        fresh_iso = (now_dt - dt.timedelta(minutes=5)).strftime("%Y-%m-%dT%H:%M:%SZ")
        # Two entries sharing same siteSha/appSha count as 1 distinct release!
        d_same = RB._sweep_debt_status([
            {"id": "e1", "state": "shipped", "shippedVersion": "19.6.101", "shippedAt": fresh_iso,
             "postDeploySweep": {"state": "pending", "siteSha": "1" * 40, "appSha": "2" * 40, "queuedAt": fresh_iso}},
            {"id": "e2", "state": "shipped", "shippedVersion": "19.6.101", "shippedAt": fresh_iso,
             "postDeploySweep": {"state": "pending", "siteSha": "1" * 40, "appSha": "2" * 40, "queuedAt": fresh_iso}},
        ], now=now_dt)
        check(d_same["unsweptReleases"] == 1 and not d_same["forceFull"],
              "1a two entries in one release count as 1 unswept release (under cap)")

        d_three = RB._sweep_debt_status([
            {"id": f"r{i}", "state": "shipped", "shippedVersion": f"19.6.10{i}", "shippedAt": fresh_iso,
             "postDeploySweep": {"state": "pending", "siteSha": str(i) * 40, "appSha": str(i + 3) * 40, "queuedAt": fresh_iso}}
            for i in (1, 2, 3)
        ], now=now_dt)
        check(d_three["unsweptReleases"] == 3 and d_three["capExceeded"] and d_three["forceFull"],
              "1b 3 distinct unswept releases hit debt cap and force Shared core")

        d_age = RB._sweep_debt_status([
            {"id": "old1", "state": "shipped", "shippedVersion": "19.6.101", "shippedAt": old_iso,
             "postDeploySweep": {"state": "pending", "siteSha": "9" * 40, "appSha": "8" * 40, "queuedAt": old_iso}},
        ], now=now_dt)
        check(d_age["capExceeded"] and d_age["forceFull"],
              "1c oldest unswept release >=90 min forces Shared core even when release count == 1")

        # Shipped defaults (env unset) are owner decision D2: at most 4 unswept narrow releases or 6 h.
        def _rows(n: int, at_iso: str) -> list[dict]:
            return [{"id": f"d{i}", "state": "shipped", "shippedVersion": f"19.6.2{i:02d}", "shippedAt": at_iso,
                     "postDeploySweep": {"state": "pending", "siteSha": f"{i:x}" * 40, "appSha": f"{i + 5:x}" * 40,
                                         "queuedAt": at_iso}} for i in range(1, n + 1)]
        saved_caps = {k: os.environ.pop(k, None) for k in ("ISABI_POST_SWEEP_MAX_RELEASES", "ISABI_POST_SWEEP_MAX_AGE_S")}
        try:
            lim_def = RB._sweep_limits()
            iso_5h = (now_dt - dt.timedelta(hours=5)).strftime("%Y-%m-%dT%H:%M:%SZ")
            iso_6h = (now_dt - dt.timedelta(hours=6, minutes=1)).strftime("%Y-%m-%dT%H:%M:%SZ")
            def_three = RB._sweep_debt_status(_rows(3, fresh_iso), now=now_dt)
            def_four = RB._sweep_debt_status(_rows(4, fresh_iso), now=now_dt)
            def_5h = RB._sweep_debt_status(_rows(1, iso_5h), now=now_dt)
            def_6h = RB._sweep_debt_status(_rows(1, iso_6h), now=now_dt)
        finally:
            for k, v in saved_caps.items():
                if v is not None:
                    os.environ[k] = v
        check(lim_def == (4, 21600) and not def_three["forceFull"] and def_four["forceFull"]
              and not def_5h["forceFull"] and def_6h["forceFull"],
              "1e shipped defaults = owner D2 (3 unswept ok, 4 force Shared core; 5 h ok, 6 h force Shared core)",
              f"limits={lim_def} three={def_three['forceFull']} four={def_four['forceFull']} "
              f"5h={def_5h['forceFull']} 6h={def_6h['forceFull']}")

        # ------------------------------------------------------------------ Rule 2 & 3: real git commits #1, #2 (culprit), #3
        def push_release(filename: str, content: str, summary: str, eid: str, ver: str) -> tuple[str, str]:
            _git(s1_app, "pull", "--ff-only", "-q", "origin", "main")
            _git(s1_site, "pull", "--ff-only", "-q", "origin", "main")
            p = s1_app / filename
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(content, encoding="utf-8")
            (s1_app / "sw.js").write_text(f"const SHELL_CACHE = 'isabi-mfg-v{ver}';\n", encoding="utf-8")
            _git(s1_app, "add", "-A")
            _git(s1_app, "commit", "-m", summary)
            _git(s1_app, "push", "-q", "origin", "main")
            app_sha = _git(s1_app, "rev-parse", "HEAD")
            (s1_site / "app" / "sw.js").write_text(f"const SHELL_CACHE = 'isabi-mfg-v{ver}';\n", encoding="utf-8")
            _git(s1_site, "add", "-A")
            _git(s1_site, "commit", "-m", f"sync {ver}")
            _git(s1_site, "push", "-q", "origin", "main")
            site_sha = _git(s1_site, "rev-parse", "HEAD")
            store["entries"][eid] = {"v": "v1", "entry": {
                "id": eid, "state": "shipped", "holder": "s1", "summary": summary,
                "shippedVersion": ver, "shippedAt": fresh_iso,
                "app": {"sha": app_sha}, "site": {"sha": site_sha},
                "releaseScope": "scoped",
                "postDeploySweep": {"state": "pending", "siteSha": site_sha, "appSha": app_sha, "version": ver, "queuedAt": fresh_iso},
            }}
            return site_sha, app_sha

        s1_sha, a1_sha = push_release("js/totp_auth.js", "// ok 1\n", "good 1", "20261209T000100Z-aaa11111", "19.6.101")
        s2_sha, a2_sha = push_release("build/verify_culprit_gate.py", "import sys\nprint('ERROR: release gate isabi-app/build/verify_culprit_gate.py failed')\nsys.exit(1)\n", "bad culprit 2", "20261209T000200Z-bbb22222", "19.6.102")

        # Rule 2: Start sweep on #1+#2; yield BUSY after `sync` completes, push #3 while paused, resume pinned SHA #2!
        pinned_seen_shas: list[str] = []
        stop_file = tmp / "stop"

        def exec_yield_after_sync(unit: dict, log: pathlib.Path, env: dict, cwd: pathlib.Path) -> int:
            head_app = _git(pathlib.Path(env["ISABI_APP_SRC"]), "rev-parse", "HEAD")
            head_site = _git(pathlib.Path(env["ISABI_ROOT"]), "rev-parse", "HEAD")
            pinned_seen_shas.append(f"{unit['key']}:{head_site[:7]}:{head_app[:7]}")
            log.write_text(f"ran {unit['key']} at {head_site[:7]}/{head_app[:7]}\n", encoding="utf-8")
            if unit["key"] == "sync":
                stop_file.write_text("yield", encoding="utf-8")  # causes BUSY before main:desktop
                return 0
            return 0

        RB._lead_exec = exec_yield_after_sync
        st_y, _ = RB.post_sweep(d_site, if_idle=True, stop_file=stop_file, quiet=True)
        stop_file.unlink(missing_ok=True)
        pin_doc = json.loads((sweep_dir / RB.POST_SWEEP_PIN_FILE).read_text(encoding="utf-8"))
        # Push release #3 while paused
        s3_sha, a3_sha = push_release("js/totp_auth.js", "// good 3\n", "good 3", "20261209T000300Z-ccc33333", "19.6.103")

        def exec_culprit_resume(unit: dict, log: pathlib.Path, env: dict, cwd: pathlib.Path) -> int:
            head_app = _git(pathlib.Path(env["ISABI_APP_SRC"]), "rev-parse", "HEAD")
            head_site = _git(pathlib.Path(env["ISABI_ROOT"]), "rev-parse", "HEAD")
            pinned_seen_shas.append(f"{unit['key']}:{head_site[:7]}:{head_app[:7]}")
            if unit["key"] in ("main:desktop", "isabi-app/build/verify_mfg.mjs", "isabi-app/build/verify_culprit_gate.py"):
                r = subprocess.run([sys.executable, "build/verify_culprit_gate.py"], cwd=env["ISABI_APP_SRC"], capture_output=True, text=True)
                log.write_text(r.stdout + r.stderr, encoding="utf-8")
                return r.returncode
            log.write_text("ok\n", encoding="utf-8")
            return 0

        RB._lead_exec = exec_culprit_resume
        res_file = tmp / "ps-result.json"
        st_f, _ = RB.post_sweep(d_site, if_idle=True, result_file=res_file, quiet=True)
        res_doc = json.loads(res_file.read_text(encoding="utf-8"))
        e1 = store["entries"]["20261209T000100Z-aaa11111"]["entry"]
        e2 = store["entries"]["20261209T000200Z-bbb22222"]["entry"]
        e3 = store["entries"]["20261209T000300Z-ccc33333"]["entry"]

        check(
            st_y == "BUSY"
            and pin_doc["siteSha"] == s2_sha and pin_doc["appSha"] == a2_sha
            and "sync" in pin_doc["completedUnits"]
            and any(s.startswith(f"main:desktop:{s2_sha[:7]}:{a2_sha[:7]}") for s in pinned_seen_shas)
            and not any(s.startswith(f"sync:{s2_sha[:7]}") and pinned_seen_shas.count(s) > 1 for s in pinned_seen_shas)
            and e3["postDeploySweep"]["state"] == "pending",
            "2a-2b pinned sweep yields on BUSY, preserves completed sync, resumes exact pinned SHA #2 despite #3 on main",
            f"seen={pinned_seen_shas}",
        )
        check(
            st_f == "FAILED"
            and res_doc.get("failedGate") == "isabi-app/build/verify_mfg.mjs"
            and (res_doc.get("culprit") or {}).get("entryIds") == ["20261209T000200Z-bbb22222"]
            and (e2["postDeploySweep"].get("culprit") or {}).get("version") == "19.6.102"
            and "revert-culprit" in (e2["postDeploySweep"].get("revertCmd") or "")
            and e1["postDeploySweep"]["state"] == "failed",
            "3a chronological search on main:desktop failure isolates culprit #2 (19.6.102) without blaming #1 or #3",
            f"res={res_doc}",
        )

        # Path 3b: chronological search when `sync` fails naming `isabi-app/build/verify_culprit_gate.py`
        for eid_x, sx, ax, vx in (("20261209T000100Z-aaa11111", s1_sha, a1_sha, "19.6.101"),
                                  ("20261209T000200Z-bbb22222", s2_sha, a2_sha, "19.6.102"),
                                  ("20261209T000300Z-ccc33333", s3_sha, a3_sha, "19.6.103")):
            store["entries"][eid_x]["entry"]["postDeploySweep"] = {"state": "pending", "siteSha": sx, "appSha": ax, "version": vx, "queuedAt": fresh_iso}
        (sweep_dir / RB.POST_SWEEP_PIN_FILE).unlink(missing_ok=True)
        probe_calls_3b: list[str] = []

        def exec_sync_gate_fail(unit: dict, log: pathlib.Path, env: dict, cwd: pathlib.Path) -> int:
            head_app = _git(pathlib.Path(env["ISABI_APP_SRC"]), "rev-parse", "HEAD")
            probe_calls_3b.append(f"{unit['key']}:{head_app[:7]}")
            if unit["key"] == "sync":
                log.write_text("ERROR: release gate isabi-app/build/verify_culprit_gate.py failed (exit 1, 0.2s)\n", encoding="utf-8")
                return 1
            if "verify_culprit_gate.py" in str(unit.get("argv") or ()):
                r = subprocess.run([sys.executable, "build/verify_culprit_gate.py"], cwd=env["ISABI_APP_SRC"], capture_output=True, text=True)
                log.write_text(r.stdout + r.stderr, encoding="utf-8")
                return r.returncode
            log.write_text("ok\n", encoding="utf-8")
            return 0

        RB._lead_exec = exec_sync_gate_fail
        st_f2, _ = RB.post_sweep(d_site, if_idle=True, result_file=res_file, quiet=True)
        res_doc2 = json.loads(res_file.read_text(encoding="utf-8"))
        check(
            st_f2 == "FAILED"
            and res_doc2.get("failedGate") == "isabi-app/build/verify_culprit_gate.py"
            and (res_doc2.get("culprit") or {}).get("entryIds") == ["20261209T000200Z-bbb22222"]
            and probe_calls_3b == [f"sync:{a3_sha[:7]}", f"isabi-app/build/verify_culprit_gate.py:{a1_sha[:7]}", f"isabi-app/build/verify_culprit_gate.py:{a2_sha[:7]}"],
            "3b chronological single-gate search on sync failure runs ONLY verify_culprit_gate across #1 -> #2 and stops at culprit #2",
            f"calls={probe_calls_3b} res={res_doc2}",
        )

        # ------------------------------------------------------------------ Rule 4: Freeze + clean revert-culprit
        debt_frozen = RB._sweep_debt_status([v["entry"] for v in store["entries"].values()], now=now_dt)
        forced_scope = RB._compute_batch_scope(d_site, d_app, {"entries": [], "base": {"site": "origin/main", "app": "origin/main"}})
        rev_info = RB.revert_culprit(d_site, from_failed_sweep=True, stage_only=True, holder="owner")
        rev_app_diff = _git(pathlib.Path(rev_info["appWorktree"]), "show", "--stat", "HEAD")
        check(
            debt_frozen["frozen"] and debt_frozen["forceFull"] and forced_scope["tier"] == "full"
            and rev_info["staged"] is True
            and "--solo" in rev_info["soloCmd"]
            and "verify_culprit_gate.py" in rev_app_diff
            and _git(s1_app, "rev-parse", "origin/main") == a3_sha,
            "4 failed sweep freezes narrow tiers to Shared core and stages clean git revert --solo without rewriting main",
            f"rev={rev_info}",
        )

        # Rule 1 full clear test on live store: a Shared core release done() clears ancestor pending + failed debt!
        _git(s1_app, "pull", "--ff-only", "-q", "origin", "main")
        _git(s1_site, "pull", "--ff-only", "-q", "origin", "main")
        (s1_app / "js" / "app.js").write_text("function f() { return 2; }\n", encoding="utf-8")
        _git(s1_app, "add", "-A")
        _git(s1_app, "commit", "-m", "shared core fix")
        _git(s1_app, "push", "-q", "origin", "main")
        core_app_sha = _git(s1_app, "rev-parse", "HEAD")
        (s1_site / "app" / "sw.js").write_text("const SHELL_CACHE = 'isabi-mfg-v19.6.104';\n", encoding="utf-8")
        (s1_app / "sw.js").write_text("const SHELL_CACHE = 'isabi-mfg-v19.6.104';\n", encoding="utf-8")
        _git(s1_app, "add", "-A")
        _git(s1_app, "commit", "-m", "bump sw 19.6.104")
        _git(s1_app, "push", "-q", "origin", "main")
        core_app_sha = _git(s1_app, "rev-parse", "HEAD")
        _git(s1_site, "add", "-A")
        _git(s1_site, "commit", "-m", "sync 19.6.104")
        _git(s1_site, "push", "-q", "origin", "main")
        _git(d_site, "pull", "--ff-only", "-q", "origin", "main")
        _git(d_app, "pull", "--ff-only", "-q", "origin", "main")
        core_eid = "20261209T000400Z-ddd44444"
        core_lock_id = "lk-core-104"
        orig_store.update({
            "live": RB.live_shell_version,
            "held": RL.held_by_me,
            "rel": RL.release,
            "r_lock": RL.read_remote_lock,
        })
        RL.held_by_me = lambda *_a, **_kw: True
        RL.release = lambda *_a, **_kw: store.update({"lock": None}) or True
        RL.read_remote_lock = lambda *_a, **_kw: ("lock-sha", store["lock"])
        RB.live_shell_version = lambda: "19.6.104"
        core_site_head = _git(d_site, "rev-parse", "HEAD")
        exp_iso = (now_dt + dt.timedelta(minutes=30)).strftime("%Y-%m-%dT%H:%M:%SZ")
        store["lock"] = {"lockId": core_lock_id, "holder": "owner", "expiresAt": exp_iso, "deployed": [{"sha": core_site_head, "site": core_site_head, "app": core_app_sha, "shell": "19.6.104", "at": fresh_iso}]}
        store["entries"][core_eid] = {"v": "v1", "entry": {
            "id": core_eid, "state": "waiting", "holder": "owner", "summary": "core release",
            "batch": {"lockId": core_lock_id}, "app": {"sha": core_app_sha}, "site": {"sha": core_site_head},
        }}
        RB._write_local_json(d_site, RB.BATCH_FILE, {
            "lockId": core_lock_id, "holder": "owner", "shell": "19.6.104",
            "entries": [{"id": core_eid, "holder": "owner", "summary": "core release", "app": {"sha": core_app_sha}, "site": {"sha": core_site_head}}],
            "scope": {"tier": "full", "reason": "core"},
        })
        RB.done(d_site, quiet=True)
        e1_cleared = store["entries"]["20261209T000100Z-aaa11111"]["entry"]
        e2_cleared = store["entries"]["20261209T000200Z-bbb22222"]["entry"]
        e3_cleared = store["entries"]["20261209T000300Z-ccc33333"]["entry"]
        debt_after_clear = RB._sweep_debt_status([e1_cleared, e2_cleared, e3_cleared], now=now_dt)
        check(
            e1_cleared["postDeploySweep"]["state"] == "ok" and e1_cleared["postDeploySweep"].get("clearedBy") == "v19.6.104"
            and e2_cleared["postDeploySweep"]["state"] == "ok"
            and e3_cleared["postDeploySweep"]["state"] == "ok"
            and not debt_after_clear["forceFull"],
            "1d Shared core done() clears ancestor pending + failed postDeploySweep debt with clearedBy=v19.6.104",
        )
        # Also verify Rule 5 fail-closed in RS.compute_footprint AND release_tiers directly
        fp_mig = RS.compute_footprint([], [("A", "migrations/0099.sql", None, b"SELECT 1;")], known_release_gates=set())
        fp_rm = RS.compute_footprint([("D", "js/totp_auth.js", b"x", None)], [], known_release_gates=set())
        fp_mv = RS.compute_footprint([("R100", "js/t2.js", b"x", b"x")], [], known_release_gates=set())
        fp_fn = RS.compute_footprint([], [("M", "functions/api/pay.js", b"a", b"b")], known_release_gates=set())
        check(
            fp_mig["kind"] == "shared" and fp_rm["kind"] == "shared" and fp_mv["kind"] == "shared" and fp_fn["kind"] == "shared"
            and RT.compute_tier_plan({"kind": "cosmetic", "industries": ["hsp"], "views": ["hsp_revenue"], "units": []},
                                     changed_paths=["isabi-app/js/seed_core.json"], mode="on")["releaseTier"] == "shared"
            and RT.compute_tier_plan({"kind": "cosmetic", "industries": ["hsp"], "views": ["hsp_revenue"], "units": []},
                                     changed_paths=["isabi/functions/api/pay.js"], mode="on")["releaseTier"] == "shared"
            and RT.compute_tier_plan({"kind": "cosmetic", "industries": ["hsp"], "views": ["hsp_revenue"], "units": []},
                                     changed_paths=["isabi-app/sw.js"], mode="on")["releaseTier"] == "shared",
            "5 forbidden narrow paths (seed, functions, sw.js, migrations, rm, mv) fail closed to Shared core in scope & tiers",
        )

        # Finding 4: _culprit_single_gate_unit respects main:mobile even when failedGate is verify_mfg.mjs
        mob_u = RB._culprit_single_gate_unit(
            "isabi-app/build/verify_mfg.mjs",
            {"step": "main", "key": "main:mobile", "label": "node build/verify_mfg.mjs --mobile"},
            d_site,
            d_app,
        )
        check(
            mob_u.get("key") == "main:mobile" and "--mobile" in (mob_u.get("argv") or ()),
            "6 _culprit_single_gate_unit preserves --mobile on main:mobile culprit probes",
            f"got={mob_u}",
        )

        # Finding 5: revert_culprit falls back independently per repo and pushes branch when stage_only=False
        norm_eid = "20261209T000450Z-eee55555"
        store["entries"][norm_eid] = {"v": "v1", "entry": {
            "id": norm_eid, "state": "shipped", "holder": "s1", "summary": "normalised culprit",
            "shippedVersion": "19.6.102", "shippedAt": fresh_iso,
            "app": {"sha": "f" * 40, "branch": "wt/missing"},  # normalised pre-merge sha no longer on main
            "site": {"sha": s2_sha},
            "postDeploySweep": {"state": "failed", "siteSha": s2_sha, "appSha": a2_sha, "version": "19.6.102", "failedGate": "isabi-app/build/verify_culprit_gate.py"},
        }}
        rev_pushed = RB.revert_culprit(d_site, entry_id=norm_eid, stage_only=False, holder="owner")
        remote_has_branch = _git(d_app, "ls-remote", "--heads", "origin", rev_pushed["appBranch"])
        check(
            rev_pushed["pushed"] is True and bool(remote_has_branch) and rev_pushed["appCommits"] == [a2_sha],
            "7 revert_culprit resolves per-repo fallback SHA independently and pushes wt/revert-* when stage_only=False",
            f"rev={rev_pushed} remote={remote_has_branch}",
        )

        # Finding 6: _prune preserves shipped entry when postDeploySweep.state == 'failed' even past SHIPPED_KEEP_H
        stale_iso = (now_dt - dt.timedelta(hours=48)).strftime("%Y-%m-%dT%H:%M:%SZ")
        fail_keep_id = "20261207T000000Z-fff66666"
        ok_drop_id = "20261207T000000Z-fff77777"
        store["entries"][fail_keep_id] = {"v": "v1", "entry": {
            "id": fail_keep_id, "state": "shipped", "shippedVersion": "19.6.090", "shippedAt": stale_iso,
            "postDeploySweep": {"state": "failed", "failedGate": "main:mobile"},
        }}
        store["entries"][ok_drop_id] = {"v": "v1", "entry": {
            "id": ok_drop_id, "state": "shipped", "shippedVersion": "19.6.089", "shippedAt": stale_iso,
            "postDeploySweep": {"state": "ok"},
        }}
        RB._prune(d_site)
        check(
            fail_keep_id in store["entries"] and ok_drop_id not in store["entries"],
            "8 _prune spares shipped entries with postDeploySweep.state == failed while pruning old ok entries",
        )
        store["entries"].pop(fail_keep_id, None)

        # Finding 3: ISABI_TIERS=on forcedFull (debt freeze) clears ancestor debt in done() rather than keeping owesPostSweep=True
        os.environ["ISABI_TIERS"] = "on"
        ff_fail_prev = "20261209T000490Z-ggg66666"
        store["entries"][ff_fail_prev] = {"v": "v1", "entry": {
            "id": ff_fail_prev, "state": "shipped", "holder": "s1", "summary": "failed sweep on main",
            "shippedVersion": "19.6.102", "shippedAt": fresh_iso,
            "app": {"sha": a2_sha}, "site": {"sha": s2_sha},
            "postDeploySweep": {"state": "failed", "siteSha": s2_sha, "appSha": a2_sha, "failedGate": "isabi-app/build/verify_mfg.mjs"},
        }}
        ff_eid = "20261209T000500Z-ggg77777"
        store["entries"][ff_eid] = {"v": "v1", "entry": {
            "id": ff_eid, "state": "waiting", "holder": "owner", "summary": "forced full clears debt",
            "batch": {"lockId": core_lock_id}, "app": {"sha": core_app_sha}, "site": {"sha": core_site_head},
        }}
        RB._write_local_json(d_site, RB.BATCH_FILE, {
            "lockId": core_lock_id, "holder": "owner", "shell": "19.6.104",
            "entries": [{"id": ff_eid, "holder": "owner", "summary": "forced full clears debt", "app": {"sha": core_app_sha}, "site": {"sha": core_site_head}}],
            "scope": {"tier": "full", "reason": "post-sweep freeze", "forcedFull": True,
                      "footprint": {"kind": "cosmetic", "industries": ["hsp"], "views": ["hsp_revenue"], "units": []}},
        })
        store["lock"] = {"lockId": core_lock_id, "holder": "owner", "expiresAt": exp_iso, "deployed": [{"sha": core_site_head, "site": core_site_head, "app": core_app_sha, "shell": "19.6.104", "at": fresh_iso}]}
        RB.done(d_site, quiet=True)
        check(
            store["entries"][ff_fail_prev]["entry"]["postDeploySweep"]["state"] == "ok"
            and store["entries"][ff_fail_prev]["entry"]["postDeploySweep"].get("clearedBy") == "v19.6.104"
            and "postDeploySweep" not in store["entries"][ff_eid]["entry"],
            "9 ISABI_TIERS=on forcedFull Shared core done() clears ancestor failed debt and skips pending sweep on itself",
            f"ff_entry={store['entries'][ff_eid]['entry']} prev={store['entries'][ff_fail_prev]['entry']['postDeploySweep']}",
        )

        # 10 (Phase 5): lead narrowed this very batch's checks (tierNarrowed in its lead record), then done() runs
        # under a debt freeze (forcedFull). It still owes its own sweep and clears nobody's debt.
        nl_prev = "20261209T000510Z-hhh88888"
        store["entries"][nl_prev] = {"v": "v1", "entry": {
            "id": nl_prev, "state": "shipped", "holder": "s1", "summary": "failed sweep on main",
            "shippedVersion": "19.6.102", "shippedAt": fresh_iso,
            "app": {"sha": a2_sha}, "site": {"sha": s2_sha},
            "postDeploySweep": {"state": "failed", "siteSha": s2_sha, "appSha": a2_sha, "failedGate": "isabi-app/build/verify_mfg.mjs"},
        }}
        nl_eid = "20261209T000520Z-hhh99999"
        store["entries"][nl_eid] = {"v": "v1", "entry": {
            "id": nl_eid, "state": "waiting", "holder": "owner", "summary": "narrowed then frozen",
            "batch": {"lockId": core_lock_id}, "app": {"sha": core_app_sha}, "site": {"sha": core_site_head},
        }}
        RB._write_local_json(d_site, RB.BATCH_FILE, {
            "lockId": core_lock_id, "holder": "owner", "shell": "19.6.104",
            "entries": [{"id": nl_eid, "holder": "owner", "summary": "narrowed then frozen", "app": {"sha": core_app_sha}, "site": {"sha": core_site_head}}],
            "scope": {"tier": "full", "reason": "post-sweep freeze", "forcedFull": True,
                      "footprint": {"kind": "cosmetic", "industries": ["hsp"], "views": ["hsp_revenue"], "units": []}},
        })
        RB._write_local_json(d_site, RB.LEAD_FILE, {"lockId": core_lock_id, "tierNarrowed": "cosmetic", "done": []})
        store["lock"] = {"lockId": core_lock_id, "holder": "owner", "expiresAt": exp_iso, "deployed": [{"sha": core_site_head, "site": core_site_head, "app": core_app_sha, "shell": "19.6.104", "at": fresh_iso}]}
        os.environ["ISABI_TIERS"] = "cosmetic"
        RB.done(d_site, quiet=True)
        nl_ps = store["entries"][nl_eid]["entry"].get("postDeploySweep") or {}
        check(
            nl_ps.get("state") == "pending" and nl_ps.get("siteSha") == core_site_head
            and store["entries"][nl_prev]["entry"]["postDeploySweep"]["state"] == "failed",
            "10 a batch lead narrowed owes its own sweep at done() even under a debt freeze, and clears nobody's debt",
            f"entry={store['entries'][nl_eid]['entry']} prev={store['entries'][nl_prev]['entry']['postDeploySweep']}",
        )
        RB._write_local_json(d_site, RB.LEAD_FILE, None)
    finally:
        RB._lead_exec = orig_exec
        RL._cf_request = orig_store["req"]
        RL._cf_config = orig_store["cfg"]
        RL._release_backend = orig_store["bk"]
        RB._on_battery = orig_store["bat"]
        RB._quiet_host_active = orig_store["quiet"]
        RB._fetch_main = orig_store["fetch"]
        RB._maybe_spawn_post_sweep = orig_store["spawn"]
        if "live" in orig_store:
            RB.live_shell_version = orig_store["live"]
            RL.held_by_me = orig_store["held"]
            RL.release = orig_store["rel"]
            RL.read_remote_lock = orig_store["r_lock"]
        os.environ.clear()
        os.environ.update(saved_env)
        shutil.rmtree(tmp, ignore_errors=True)

    drill_checks()
    print(f"\nverify_post_sweep_safety: {PASSES} passed, {len(FAILS)} failed")
    if FAILS:
        print("FAILURES:\n  " + "\n  ".join(FAILS))
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
