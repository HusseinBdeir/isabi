"""verify_browser_lanes.py - 2-lane browser-slot pool for sync_app.py and release_batch.py.

Verifies:
  1. _browser_lanes.browser_lanes() env parsing, clamping, and max_jobs cap.
  2. Real Node + _browser_slot.mjs (and self-contained CI fallback fixture) concurrency:
     - 2 child gates run concurrently on isolated lane-0.lock / lane-1.lock
     - a 3rd child gate queues on a free lane (max_active == 2)
     - an outside contender on the outer PC lock waits until the entire lane pool exits
     - leader priority / .leader mark works on the outer lock
     - on_wait_tick fires while queued behind an external outer-lock holder
     - mid-pool holder exit degrades safely to {} (no unserialized child run)
     - stale isabi-browser-lanes-* temp dirs with dead owner PIDs are pruned cleanly
  3. sync_app.py overlaps slot gates + verify_speed_budget.mjs --checks-only in one 2-worker pool,
     LPT-schedules SPEED_GATE first, never retries SPEED_GATE while retrying isolatable slot gates,
     prefers isolatable slot failures over SPEED_GATE in failedGate, records syncTiers["slot"] and
     syncTiers["speed"], and respects ISABI_BROWSER_LANES=1, --skip-speed-gate, --skip-release-gates,
     and --gates-passed.
  4. release_batch.py runs main:desktop + main:mobile concurrently across 2 browser lanes in both
     lead and preflight, keeps lock renewal single-threaded on the main thread (no_renew=True),
     deducts overlap in totalSecs / _step_minutes via mainPairWallSecs, preserves passing halves on
     partial failure across resumes, and rejects clean passes for both parallel suites if either
     writes into the working trees.

On Windows with THEO-Linux provisioned, section 4 runs inside it (`--section-4-only`, _wsl_fast) and its exit
code joins this gate's; sections 0-3 and 4w (the first two preflights, through the Windows-to-WSL2 merge
hand-off) stay native. Elsewhere every section runs here.
  0. _section4_in_wsl passes the THEO-Linux exit code through (Ctrl-C stops the gate), and main() (sections
     stubbed) fails on it, runs 4w only after a THEO-Linux run and says when section 4 did not run.
"""
from __future__ import annotations

import contextlib
import io
import json
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import threading
import time

BUILD = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(BUILD))

from _wsl_fast import maybe_reexec_in_wsl  # noqa: E402

import _browser_lanes as BL  # noqa: E402
import gates_set_aside as gsa  # noqa: E402
import release_batch as RB  # noqa: E402
import release_lock as RL  # noqa: E402
import sync_app as sa  # noqa: E402
import verify_release_batch as V  # noqa: E402

passed = 0
failed = 0


def check(ok: bool, name: str, detail: str = "") -> None:
    global passed, failed
    if ok:
        passed += 1
        print(f"ok   {name}")
    else:
        failed += 1
        print(f"FAIL {name}{' - ' + detail if detail else ''}")


_FALLBACK_SLOT_MJS = """import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

export async function acquireBrowserSlot(opts = {}) {
  const bypassed = ['off', '0', 'false'].includes(String(process.env.ISABI_BROWSER_SLOT || '').trim().toLowerCase());
  const lockFile = path.resolve(opts.lockFile || process.env.ISABI_BROWSER_SLOT_FILE || path.join(os.homedir(), '.theo', 'isabi-browser-suite.lock'));
  if (bypassed) return { acquired: false, bypassed: true, waitedMs: 0, token: '', lockFile, releaseSync() {} };
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  const waitMs = Number(opts.waitMs ?? process.env.ISABI_BROWSER_SLOT_WAIT_MS ?? 10000);
  const pollMs = Number(opts.pollMs ?? 25);
  const label = String(opts.label || 'slot');
  const start = Date.now();
  const token = crypto.randomUUID();
  const isLeader = String(process.env.ISABI_BROWSER_SLOT_PRIORITY || '').toLowerCase() === 'leader';
  const leaderMark = `${lockFile}.leader`;
  let logged = false;
  while (true) {
    let defer = false;
    try {
      const m = JSON.parse(fs.readFileSync(leaderMark, 'utf8'));
      if (m && m.token && m.kind === 'waiting' && !isLeader) defer = true;
    } catch (_) {}
    if (!defer) {
      try {
        const fd = fs.openSync(lockFile, 'wx');
        fs.writeFileSync(fd, JSON.stringify({ token, pid: process.pid, label, leader: isLeader }), 'utf8');
        fs.closeSync(fd);
        try {
          const m = JSON.parse(fs.readFileSync(leaderMark, 'utf8'));
          if (m && m.pid === process.pid) fs.unlinkSync(leaderMark);
        } catch (_) {}
        let released = false;
        const releaseSync = () => {
          if (released) return;
          released = true;
          try {
            const cur = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
            if (cur && cur.token === token) fs.unlinkSync(lockFile);
          } catch (_) {}
        };
        process.once('exit', releaseSync);
        return { acquired: true, bypassed: false, waitedMs: Date.now() - start, token, lockFile, releaseSync };
      } catch (err) {
        if (!err || err.code !== 'EEXIST') throw err;
      }
    }
    if (isLeader) {
      try { fs.writeFileSync(leaderMark, JSON.stringify({ kind: 'waiting', token, pid: process.pid, label }), 'utf8'); } catch (_) {}
    }
    if (!logged && opts.log) {
      logged = true;
      opts.log(`[browser-slot] Waiting for active browser suite (${lockFile})`);
    }
    if (Date.now() - start >= waitMs) {
      try {
        const m = JSON.parse(fs.readFileSync(leaderMark, 'utf8'));
        if (m && m.token === token) fs.unlinkSync(leaderMark);
      } catch (_) {}
      throw new Error(`Timed out waiting for browser-suite slot ${lockFile}`);
    }
    await new Promise(r => setTimeout(r, pollMs));
  }
}
"""


def _run_node_slot_tests(tmp: pathlib.Path, node_exe: str, node_env: dict[str, str], slot_mjs: pathlib.Path, tag: str) -> None:
    """Exercise hold_browser_lanes + checkout() against a real _browser_slot.mjs module."""
    outer_lock = tmp / f"outer-{tag}.lock"
    events_log = tmp / f"events-{tag}.log"
    child_code = (
        f"import {{ acquireBrowserSlot }} from {json.dumps(slot_mjs.resolve().as_uri())};\n"
        f"import fs from 'node:fs';\n"
        f"const id = process.env.TEST_CHILD_ID;\n"
        f"const hold = Number(process.env.TEST_HOLD_MS || 220);\n"
        f"const slot = await acquireBrowserSlot({{ label: 'child-' + id, pollMs: 20, waitMs: 15000 }});\n"
        f"fs.appendFileSync({json.dumps(str(events_log))}, JSON.stringify({{ id, ev: 'start', t: Date.now(), lock: slot.lockFile }}) + '\\n');\n"
        f"await new Promise(r => setTimeout(r, hold));\n"
        f"fs.appendFileSync({json.dumps(str(events_log))}, JSON.stringify({{ id, ev: 'end', t: Date.now(), lock: slot.lockFile }}) + '\\n');\n"
        f"slot.releaseSync();\n"
    )
    base = {
        **node_env,
        "ISABI_BROWSER_SLOT_FILE": str(outer_lock),
        "ISABI_BROWSER_SLOT_WAIT_MS": "15000",
        "ISABI_BROWSER_SLOT_PRIORITY": "off",
    }
    base.pop("ISABI_BROWSER_SLOT", None)

    def spawn_child(cid: str, env_over: dict[str, str], hold_ms: int = 220) -> subprocess.CompletedProcess:
        cenv = {**base, **env_over, "TEST_CHILD_ID": cid, "TEST_HOLD_MS": str(hold_ms)}
        return subprocess.run(
            [node_exe, "--input-type=module", "-e", child_code],
            cwd=str(tmp),
            env=cenv,
            capture_output=True,
            text=True,
            timeout=30,
            stdin=subprocess.DEVNULL,
        )

    # 2a. 2 concurrent children overlap, 3rd child waits for a free lane, outside contender waits for pool end
    with BL.hold_browser_lanes(
        tmp, lanes=2, label=f"pool-{tag}", base_env=base,
        slot_mjs_override=slot_mjs, log_fn=None, node_runtime_fn=lambda: (node_exe, node_env),
    ) as pool:
        check(pool.active and outer_lock.is_file(), f"2a-{tag} outer lock acquired while pool is active")
        lane_dir = pathlib.Path(os.path.dirname(pool._queue.queue[0]))
        check((lane_dir / "owner.json").is_file(), f"2a-{tag} lane dir records owner.json")

        out_res: list[subprocess.CompletedProcess] = []

        def run_pooled(cid: str) -> None:
            with pool.checkout() as lane_env:
                out_res.append(spawn_child(cid, lane_env, hold_ms=260))

        def run_outside() -> None:
            out_res.append(spawn_child("outside", {}, hold_ms=40))

        threads = [
            threading.Thread(target=run_pooled, args=("c1",)),
            threading.Thread(target=run_pooled, args=("c2",)),
            threading.Thread(target=run_pooled, args=("c3",)),
        ]
        for th in threads:
            th.start()
        time.sleep(0.12)
        t_out = threading.Thread(target=run_outside)
        t_out.start()
        for th in threads:
            th.join(timeout=30)

    t_out.join(timeout=30)
    check(not outer_lock.exists(), f"2a-{tag} outer lock is released when pool exits")
    check(not lane_dir.exists(), f"2a-{tag} lane temp dir is cleaned up on pool exit")
    check(len(out_res) == 4 and all(r.returncode == 0 for r in out_res), f"2a-{tag} all 4 Node children exited 0", repr([r.returncode for r in out_res]))

    evs = [json.loads(ln) for ln in events_log.read_text(encoding="utf-8").splitlines() if ln.strip()]
    starts = {e["id"]: e["t"] for e in evs if e["ev"] == "start"}
    ends = {e["id"]: e["t"] for e in evs if e["ev"] == "end"}
    locks = {e["id"]: e["lock"] for e in evs if e["ev"] == "start"}
    active = 0
    max_active_pooled = 0
    for e in sorted(evs, key=lambda x: (x["t"], 0 if x["ev"] == "end" else 1)):
        if e["id"] == "outside":
            continue
        active += 1 if e["ev"] == "start" else -1
        max_active_pooled = max(max_active_pooled, active)
    pooled_max_end = max(ends[k] for k in ("c1", "c2", "c3"))
    check(max_active_pooled == 2, f"2a-{tag} 2 children overlap and 3rd waits (max_active == 2)", f"max_active={max_active_pooled} locks={locks}")
    check(starts["outside"] >= pooled_max_end - 25, f"2a-{tag} outside contender waits until entire pool releases", repr({"outside_start": starts["outside"], "pooled_end": pooled_max_end}))

    # 2b. on_wait_tick + leader priority when outer lock is held by a non-leader
    ext_ready = tmp / f"ext-ready-{tag}"
    ext_release = tmp / f"ext-release-{tag}"
    ext_code = (
        f"import {{ acquireBrowserSlot }} from {json.dumps(slot_mjs.resolve().as_uri())};\n"
        f"import fs from 'node:fs';\n"
        f"const slot = await acquireBrowserSlot({{ label: 'blocker', pollMs: 20, waitMs: 15000 }});\n"
        f"fs.writeFileSync({json.dumps(str(ext_ready))}, '1');\n"
        f"const releaseDeadline = Date.now() + 12000;\n"
        f"while (!fs.existsSync({json.dumps(str(ext_release))}) && Date.now() < releaseDeadline) {{\n"
        f"  await new Promise(r => setTimeout(r, 25));\n"
        f"}}\n"
        f"slot.releaseSync();\n"
    )
    ext_proc = subprocess.Popen(
        [node_exe, "--input-type=module", "-e", ext_code],
        cwd=str(tmp), env=base, stdout=subprocess.PIPE, stderr=subprocess.PIPE, stdin=subprocess.DEVNULL, text=True,
    )
    try:
        for _ in range(400):
            if ext_ready.is_file():
                break
            time.sleep(0.025)
        check(ext_ready.is_file(), f"2b-{tag} external blocker acquired outer lock")
        ticks = [0]
        logs_seen: list[str] = []

        def _on_holder_log(ln: str) -> None:
            logs_seen.append(ln)
            if "Waiting for active browser suite" in ln and not ext_release.exists():
                try:
                    ext_release.write_text("1", encoding="utf-8")
                except OSError:
                    pass

        leader_env = {**base, "ISABI_BROWSER_SLOT_PRIORITY": "leader", "ISABI_RELEASE_HOLDER": "driver"}
        with BL.hold_browser_lanes(
            tmp, lanes=2, label=f"leader-pool-{tag}", base_env=leader_env,
            on_wait_tick=lambda: ticks.__setitem__(0, ticks[0] + 1),
            log_fn=_on_holder_log, slot_mjs_override=slot_mjs, node_runtime_fn=lambda: (node_exe, node_env),
        ) as pool2:
            check(ext_release.is_file(), f"2b-{tag} deterministic blocker release signal triggered")
            check(pool2.active and ticks[0] >= 1, f"2b-{tag} on_wait_tick fired while waiting for outer lock", f"ticks={ticks[0]}")
            check(any("Waiting for active browser suite" in ln for ln in logs_seen), f"2b-{tag} waiting log forwarded from holder", repr(logs_seen))
    finally:
        try:
            if not ext_release.exists():
                ext_release.write_text("1", encoding="utf-8")
        except OSError:
            pass
        ext_proc.wait(timeout=15)

    # 2c. Holder crash mid-pool falls back cleanly to {} (outer lock) rather than leaving child unserialized
    crash_env = {**base, "ISABI_BROWSER_SLOT_FILE": str(tmp / f"outer-crash-{tag}.lock")}
    with BL.hold_browser_lanes(
        tmp, lanes=2, label=f"crash-{tag}", base_env=crash_env,
        slot_mjs_override=slot_mjs, log_fn=None, node_runtime_fn=lambda: (node_exe, node_env),
    ) as pool3:
        assert pool3._holder_proc is not None
        pool3._holder_proc.kill()
        pool3._holder_proc.wait(timeout=5)
        with pool3.checkout() as fallen_back:
            check(fallen_back == {}, f"2c-{tag} dead holder mid-pool returns empty env so child queues on outer lock", repr(fallen_back))


def _test_sync_app_overlap(tmp: pathlib.Path) -> None:
    td = tmp / "sync-overlap"
    app_td = td / "isabi-app"
    (app_td / "build").mkdir(parents=True)
    (app_td / "js").mkdir(parents=True)
    for fname in ("sw.js", "index.html", "manifest.json", "js/app.js"):
        (app_td / fname).write_text("// x\n", encoding="utf-8")
    g_slot1 = "build/verify_t_slot1.mjs"
    g_slot2 = "build/verify_t_slot2.mjs"
    for rel in (g_slot1, g_slot2, "build/verify_speed_budget.mjs"):
        (app_td / rel).write_text("await acquireBrowserSlot();\n", encoding="utf-8")

    hints_path = td / "hints.json"
    hints_path.write_text(json.dumps({
        f"isabi-app/{g_slot1}": 40.0,
        f"isabi-app/{g_slot2}": 15.0,
    }), encoding="utf-8")
    tel_out = td / "sync-tel.json"
    aside_f = td / "aside.json"

    orig = {
        "APP_SRC_ROOT": sa.APP_SRC_ROOT,
        "APP_OUT": sa.APP_OUT,
        "ISABI_ROOT": sa.ISABI_ROOT,
        "RELEASE_GATES": list(sa.RELEASE_GATES),
        "sub_run": sa.subprocess.run,
        "node_rt": sa._node_runtime,
        "verify_shell": sa.verify_shell_version_parity,
        "verify_seed": sa.verify_seed_manifest_parity,
        "rederive": sa.rederive_deployed_shell_ver,
        "write_ver": sa.write_deployed_shell_ver,
        "hold": BL.hold_browser_lanes,
    }
    env_keys = (
        sa.GATE_TIMINGS_CACHE_ENV, sa.SYNC_TELEMETRY_ENV, sa.SYNC_JOBS_ENV,
        BL.BROWSER_LANES_ENV, BL.BROWSER_LANES_FORCE_ENV, BL.BATTERY_ENV, BL.QUIET_HOST_ENV, BL.QUIET_HOST_FILE_ENV, BL.FREE_RAM_MB_ENV, gsa.SET_ASIDE_PATH_ENV, sa.GATE_RETRY_ENV,
    )
    saved_env = {k: os.environ.get(k) for k in env_keys}
    try:
        os.environ[sa.GATE_TIMINGS_CACHE_ENV] = str(hints_path)
        os.environ[sa.SYNC_TELEMETRY_ENV] = str(tel_out)
        os.environ[sa.SYNC_JOBS_ENV] = "4"
        os.environ[BL.BROWSER_LANES_FORCE_ENV] = "1"
        os.environ[BL.BATTERY_ENV] = "0"
        os.environ[BL.QUIET_HOST_ENV] = "0"
        os.environ[BL.FREE_RAM_MB_ENV] = "16384"
        os.environ[gsa.SET_ASIDE_PATH_ENV] = str(aside_f)
        os.environ.pop(BL.BROWSER_LANES_ENV, None)
        os.environ.pop(sa.GATE_RETRY_ENV, None)

        sa.APP_SRC_ROOT = str(app_td)
        sa.APP_OUT = str(td / "isabi" / "app")
        sa.ISABI_ROOT = str(td / "isabi")
        (td / "isabi" / "js").mkdir(parents=True, exist_ok=True)
        sa.verify_shell_version_parity = lambda: "19.6.999"
        sa.verify_seed_manifest_parity = lambda *_a, **_k: {"coreHash": "c", "recordsHash": "r", "industriesHash": "i"}
        sa.rederive_deployed_shell_ver = lambda: ("19.6.999", False)
        sa.write_deployed_shell_ver = lambda _v: False
        sa._node_runtime = lambda: (sys.executable, dict(os.environ))
        sa.RELEASE_GATES[:] = [("isabi-app", g_slot1, "node"), ("isabi-app", g_slot2, "node")]

        # Fake holder_proc with poll() == None so checkout() issues isolated lane files cleanly
        class _AliveProc:
            def poll(self):
                return None

        @contextlib.contextmanager
        def fake_hold_alive(*_a, lanes=2, **_kw):
            yield BL.BrowserLanePool(active=True, lane_files=[str(td / f"lane-{i}.lock") for i in range(lanes)], holder_proc=_AliveProc())

        BL.hold_browser_lanes = fake_hold_alive

        # 3a. Concurrent overlap, LPT order (SPEED_GATE first even when cached hint is tiny), distinct lane files
        hints_path.write_text(json.dumps({
            "isabi-app/build/verify_speed_budget.mjs": 1.2,
            f"isabi-app/{g_slot1}": 40.0,
            f"isabi-app/{g_slot2}": 15.0,
        }), encoding="utf-8")
        start_order: list[str] = []
        seen_lanes: list[str] = []
        call_counts: dict[str, int] = {}
        lock = threading.Lock()
        barrier = threading.Barrier(2, timeout=5)

        def concurrent_run(cmd, **kw):
            name = os.path.basename(str(cmd[1]))
            lane = (kw.get("env") or {}).get("ISABI_BROWSER_SLOT_FILE", "")
            with lock:
                start_order.append(name)
                seen_lanes.append(lane)
                call_counts[name] = call_counts.get(name, 0) + 1
            if name in ("verify_speed_budget.mjs", "verify_t_slot1.mjs"):
                try:
                    barrier.wait()
                except threading.BrokenBarrierError:
                    pass
            return subprocess.CompletedProcess(cmd, 0, "PASSED: ok\n", "")

        sa.subprocess.run = concurrent_run
        out_3a = io.StringIO()
        with contextlib.redirect_stdout(out_3a):
            sa.sync_command_app(skip_i18n_audit=True)
        tel_3a = json.loads(tel_out.read_text(encoding="utf-8"))
        check(
            set(start_order[:2]) == {"verify_speed_budget.mjs", "verify_t_slot1.mjs"}
            and start_order[2] == "verify_t_slot2.mjs"
            and call_counts.get("verify_speed_budget.mjs") == 1,
            "3a sync_command_app overlaps SPEED_GATE + slowest slot gate via LPT and runs SPEED_GATE once",
            repr({"order": start_order, "counts": call_counts}),
        )
        check(
            len({os.path.basename(x) for x in seen_lanes if x}) == 2
            and "slot" in (tel_3a.get("syncTiers") or {}) and "speed" in (tel_3a.get("syncTiers") or {}),
            "3a workers receive 2 distinct lane lockfiles and telemetry records both slot and speed tiers",
            repr({"lanes": seen_lanes, "tiers": tel_3a.get("syncTiers")}),
        )

        # 3b. SPEED_GATE is never retried, slot gate retries once; isolatable slot gate wins failedGate
        call_counts.clear()
        tel_out.unlink(missing_ok=True)
        sa._reset_gate_passes()
        hints_path.write_text(json.dumps({
            "isabi-app/build/verify_speed_budget.mjs": 540.0,
            f"isabi-app/{g_slot1}": 350.0,
            f"isabi-app/{g_slot2}": 50.0,
        }), encoding="utf-8")
        barrier_3b = threading.Barrier(2, timeout=5)

        def both_fail(cmd, **kw):
            name = os.path.basename(str(cmd[1]))
            with lock:
                n = call_counts.get(name, 0) + 1
                call_counts[name] = n
            if name in ("verify_speed_budget.mjs", "verify_t_slot1.mjs"):
                if n == 1:
                    try:
                        barrier_3b.wait()
                    except threading.BrokenBarrierError:
                        pass
                    if name == "verify_speed_budget.mjs":
                        time.sleep(0.15)
                return subprocess.CompletedProcess(cmd, 1, "FAIL in " + name + "\n", "")
            return subprocess.CompletedProcess(cmd, 0, "PASSED: ok\n", "")

        sa.subprocess.run = both_fail
        tel_3b: dict = {"syncTiers": {}, "gateSecs": {}}
        stopped_3b = False
        err_3b = io.StringIO()
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(err_3b):
            try:
                sa.run_release_gates(sync_in_progress=True, telemetry=tel_3b, overlap_speed_gate=True)
            except SystemExit:
                stopped_3b = True
        check(
            stopped_3b
            and call_counts.get("verify_speed_budget.mjs") == 1
            and call_counts.get("verify_t_slot1.mjs") == 2
            and tel_3b.get("failedGate") == f"isabi-app/{g_slot1}",
            "3b SPEED_GATE runs once (never retried), slot gate retries once, and isolatable slot gate wins failedGate",
            repr({"counts": call_counts, "failedGate": tel_3b.get("failedGate")}),
        )

        # 3c. ISABI_BROWSER_LANES=1 runs slot gates and SPEED_GATE serially without opening hold_browser_lanes
        os.environ[BL.BROWSER_LANES_ENV] = "1"
        hold_called = [0]

        @contextlib.contextmanager
        def spy_hold(*_a, **_kw):
            hold_called[0] += 1
            yield BL.BrowserLanePool(active=False)

        BL.hold_browser_lanes = spy_hold
        seen_lanes.clear()
        sa.subprocess.run = lambda cmd, **kw: (seen_lanes.append((kw.get("env") or {}).get("ISABI_BROWSER_SLOT_FILE", "")), subprocess.CompletedProcess(cmd, 0, "PASSED: ok\n", ""))[1]
        with contextlib.redirect_stdout(io.StringIO()):
            sa.sync_command_app(skip_i18n_audit=True)
        check(
            hold_called[0] == 0 and all(x == "" for x in seen_lanes),
            "3c ISABI_BROWSER_LANES=1 skips lane holder and runs browser gates serially",
            repr({"hold_called": hold_called[0], "lanes": seen_lanes}),
        )

        # 3d. --skip-speed-gate and --gates-passed skip SPEED_GATE inside slot
        os.environ.pop(BL.BROWSER_LANES_ENV, None)
        BL.hold_browser_lanes = fake_hold_alive
        ran_names: list[str] = []
        sa.subprocess.run = lambda cmd, **kw: (ran_names.append(os.path.basename(str(cmd[1]))), subprocess.CompletedProcess(cmd, 0, "PASSED: ok\n", ""))[1]
        out_skip = io.StringIO()
        with contextlib.redirect_stdout(out_skip):
            sa.sync_command_app(skip_i18n_audit=True, skip_speed_gate="checked by hand")
        check(
            "verify_speed_budget.mjs" not in ran_names and "SKIPPED: checked by hand" in out_skip.getvalue(),
            "3d --skip-speed-gate keeps SPEED_GATE out of overlapped slot tier and prints skip reason",
            repr(ran_names),
        )
        ran_names.clear()
        with contextlib.redirect_stdout(io.StringIO()):
            sa.sync_command_app(skip_i18n_audit=True, gates_passed="passed on these trees")
        check("verify_speed_budget.mjs" not in ran_names and g_slot1.split("/")[-1] not in ran_names,
              "3d --gates-passed runs neither RELEASE_GATES nor SPEED_GATE", repr(ran_names))

        # 3e. ISABI_ON_BATTERY=1 serializes light_browser + slot, skips hold_browser_lanes, and propagates env
        g_light1, g_light2 = "build/verify_t_light1.mjs", "build/verify_t_light2.mjs"
        for rel_l in (g_light1, g_light2):
            (app_td / rel_l).write_text("const args = ['--headless'];\n", encoding="utf-8")
        sa.RELEASE_GATES[:] = [
            ("isabi-app", g_light1, "node"),
            ("isabi-app", g_light2, "node"),
            ("isabi-app", g_slot1, "node"),
            ("isabi-app", g_slot2, "node"),
        ]
        sa._reset_gate_passes()
        os.environ.pop(BL.BROWSER_LANES_ENV, None)
        os.environ[BL.BATTERY_ENV] = "1"
        hold_called_bat = [0]

        @contextlib.contextmanager
        def spy_hold_bat(*_a, **_kw):
            hold_called_bat[0] += 1
            yield BL.BrowserLanePool(active=False)

        BL.hold_browser_lanes = spy_hold_bat
        bat_active = [0]
        bat_max_active = [0]
        bat_envs: list[str] = []
        bat_lock = threading.Lock()

        def bat_run(cmd, **kw):
            with bat_lock:
                bat_active[0] += 1
                bat_max_active[0] = max(bat_max_active[0], bat_active[0])
                bat_envs.append(str((kw.get("env") or {}).get(BL.BATTERY_ENV, "")))
            try:
                time.sleep(0.03)
                return subprocess.CompletedProcess(cmd, 0, "PASSED: ok\n", "")
            finally:
                with bat_lock:
                    bat_active[0] -= 1

        sa.subprocess.run = bat_run
        with contextlib.redirect_stdout(io.StringIO()):
            sa.run_release_gates()
        check(
            hold_called_bat[0] == 0
            and bat_max_active[0] == 1
            and len(bat_envs) == 4
            and all(v == "1" for v in bat_envs),
            "3e ISABI_ON_BATTERY=1 serializes light_browser + slot, skips hold_browser_lanes, and propagates ISABI_ON_BATTERY=1",
            repr({"hold_called": hold_called_bat[0], "max_active": bat_max_active[0], "envs": bat_envs}),
        )
    finally:
        BL.hold_browser_lanes = orig["hold"]
        sa.APP_SRC_ROOT = orig["APP_SRC_ROOT"]
        sa.APP_OUT = orig["APP_OUT"]
        sa.ISABI_ROOT = orig["ISABI_ROOT"]
        sa.RELEASE_GATES[:] = orig["RELEASE_GATES"]
        sa.subprocess.run = orig["sub_run"]
        sa._node_runtime = orig["node_rt"]
        sa.verify_shell_version_parity = orig["verify_shell"]
        sa.verify_seed_manifest_parity = orig["verify_seed"]
        sa.rederive_deployed_shell_ver = orig["rederive"]
        sa.write_deployed_shell_ver = orig["write_ver"]
        sa._reset_gate_passes()
        for k, v in saved_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


def _test_release_batch_main_lanes(tmp: pathlib.Path, *, handoff_only: bool = False) -> None:
    """Test 2-lane main:desktop + main:mobile in release_batch.py lead and preflight.

    handoff_only: stop after the first two 4a preflights and check they merged through the THEO-Linux worker
    (`_wsl_prepare_solo_merges`), the Windows-side path a release PC takes; used on Windows when the rest of
    this section runs inside THEO-Linux, where that path does not exist.
    """
    bt = tmp / "rb-lanes"
    bt.mkdir()
    saved_env = {k: os.environ.get(k) for k in (
        "ISABI_RELEASE_LOCK", "ISABI_RELEASE_BACKEND", "ISABI_RELEASE_API_URL", RB.MAX_BATCH_ENV, RB.BATCH_LOG_ENV,
        RB.LEAD_RESULT_ENV, RB.SYNC_TELEMETRY_ENV, RB.RELEASE_LOG_ENV, RB.PASSES_ENV, RB.TICKETS_ENV, RB.PASS_DIR_ENV,
        RB.TICKET_DIR_ENV, RB.PREFLIGHT_DIR_ENV, BL.BROWSER_LANES_ENV, BL.BROWSER_LANES_FORCE_ENV, BL.BATTERY_ENV,
        BL.QUIET_HOST_ENV, BL.QUIET_HOST_FILE_ENV, BL.FREE_RAM_MB_ENV, BL.LEADER_ACTIVE_ENV, BL.LEADER_SYNC_MARK_ENV,
        BL.LEADER_SYNC_THROTTLE_ENV, BL.LIGHT_SUITES_MAX_ENV, V.NOW, V.LIVE, *V.IDENT,
    )}
    real_exec, real_sleep, real_mono = RB._lead_exec, RB._sleep, RB._mono
    real_hold = BL.hold_browser_lanes
    real_wsl_merge = RB._wsl_prepare_solo_merges
    handoff: list = []
    try:
        if handoff_only:
            def spy_wsl_merge(*a, **kw):
                res = real_wsl_merge(*a, **kw)
                handoff.append(res)
                return res

            RB._wsl_prepare_solo_merges = spy_wsl_merge
        for k in (
            "ISABI_RELEASE_LOCK", "ISABI_RELEASE_BACKEND", "ISABI_RELEASE_API_URL", RB.MAX_BATCH_ENV, RB.LEAD_RESULT_ENV,
            BL.BROWSER_LANES_ENV, BL.LEADER_ACTIVE_ENV, BL.LEADER_SYNC_MARK_ENV, BL.LEADER_SYNC_THROTTLE_ENV,
            BL.LIGHT_SUITES_MAX_ENV,
        ):
            os.environ.pop(k, None)
        os.environ[BL.BATTERY_ENV] = "0"
        os.environ[BL.QUIET_HOST_ENV] = "0"
        os.environ[BL.FREE_RAM_MB_ENV] = "16384"
        os.environ[BL.LEADER_ACTIVE_ENV] = "0"
        os.environ.update(V.IDENT)
        os.environ[V.LIVE] = "19.6.100"
        os.environ[RB.RELEASE_LOG_ENV] = "off"
        os.environ[RB.PASSES_ENV] = "on"
        os.environ[RB.TICKETS_ENV] = "off"
        batch_log = bt / "batches.log"
        os.environ[RB.BATCH_LOG_ENV] = str(batch_log)
        os.environ[RB.PASS_DIR_ENV] = str(bt / "passes")
        os.environ[RB.TICKET_DIR_ENV] = str(bt / "tickets")
        os.environ[RB.PREFLIGHT_DIR_ENV] = str(bt / "preflight")
        os.environ[BL.BROWSER_LANES_FORCE_ENV] = "1"
        V.tick()

        for name in ("isabi.git", "isabi-app.git"):
            V.git(bt, "init", "-q", "--bare", "-b", "main", str(bt / name))
        seed = V.session(bt, "seed")
        seed_app = seed.parent / "isabi-app"
        for rel, body in (("sw.js", V.SW), ("index.html", V.INDEX), ("manifest.json", V.MANIFEST), ("js/app.js", V.APP_JS)):
            V.put(seed_app / rel, body)
        for rel, body in (("app/sw.js", V.SW), ("functions/_lib/deployed_shell.js", "export const DEPLOYED_SHELL_VER = '19.6.100';\n"),
                          ("functions/api.js", V.API_JS)):
            V.put(seed / rel, body)
        for repo in (seed_app, seed):
            V.git(repo, "add", "-A")
            V.git(repo, "commit", "-q", "-m", "seed")
            V.git(repo, "push", "-q", "origin", "HEAD:main")
        s1 = V.session(bt, "S1")
        s1_app = s1.parent / "isabi-app"
        (bt / "driver").mkdir()
        d_site, d_app = bt / "driver" / "isabi", bt / "driver" / "isabi-app"
        V.git(bt, "clone", "-q", "-c", "core.autocrlf=false", str(bt / "isabi.git"), str(d_site))
        V.git(bt, "clone", "-q", "-c", "core.autocrlf=false", str(bt / "isabi-app.git"), str(d_app))

        class _AliveProc:
            def poll(self):
                return None

        @contextlib.contextmanager
        def fake_hold(*_a, lanes=2, **_kw):
            yield BL.BrowserLanePool(active=True, lane_files=[str(bt / f"lane-{i}.lock") for i in range(lanes)], holder_proc=_AliveProc())

        BL.hold_browser_lanes = fake_hold
        exec_lock = threading.Lock()
        barrier = threading.Barrier(2, timeout=5)
        fail_next: dict[str, int] = {}
        dirty_mobile = [False]
        seen_no_renew: list[tuple[str, bool]] = []
        seen_lanes: dict[str, str] = {}

        def parallel_exec(unit: dict, log: pathlib.Path, env: dict, cwd: pathlib.Path) -> int:
            key = unit["key"]
            with exec_lock:
                seen_no_renew.append((key, bool(unit.get("no_renew"))))
                if key in ("main:desktop", "main:mobile"):
                    seen_lanes[key] = env.get("ISABI_BROWSER_SLOT_FILE", "")
            log.write_text(f"$ {' '.join(unit['argv'])}\nok {key}\n", encoding="utf-8")
            if key in ("main:desktop", "main:mobile") and os.environ.get(BL.LEADER_ACTIVE_ENV) != "1":
                try:
                    barrier.wait()
                except threading.BrokenBarrierError:
                    pass
                time.sleep(0.15)
            with exec_lock:
                if fail_next.get(key, 0) > 0:
                    fail_next[key] -= 1
                    return 1
            if key == "main:mobile" and dirty_mobile[0]:
                # Simulate a check writing an untracked file into the app tree
                (unit["cwd"] / "js" / "dirty_from_mobile.js").write_text("// dirty\n", encoding="utf-8")
            if key == "sync":
                app_dir = cwd.parent / "isabi-app"
                ver = RB.shell_ver_of((app_dir / "sw.js").read_bytes())
                (cwd / "app").mkdir(exist_ok=True)
                (cwd / "app" / "sw.js").write_bytes(V.text(app_dir / "sw.js").encode("utf-8"))
                V.put(cwd / "functions" / "_lib" / "deployed_shell.js", f"export const DEPLOYED_SHELL_VER = '{ver}';\n")
            elif key == "deploy":
                V.quiet(RL.claim_deploy, cwd, V.git(cwd, "rev-parse", "HEAD"), "pages-only deploy")
                os.environ[V.LIVE] = RB.shell_ver_of((cwd / "app" / "sw.js").read_bytes())
            elif key.startswith("push:"):
                return real_exec(unit, log, env, cwd)
            return 0

        RB._lead_exec = parallel_exec
        RB._sleep = lambda _s: V.tick(20)
        RB._mono = lambda: float(V.CLOCK[0])

        # 4a. Default AC preflight with leader idle runs 2 lanes concurrently and caches passes; when leader is active it serializes to 1 lane
        if not handoff_only:
            os.environ[BL.LEADER_ACTIVE_ENV] = "1"
            V.feature(s1_app, "wt/lane_pf_serial", {"js/lane_pf_serial.js": "pf_s\n"})
            V.tick()
            st_pf_ser, msg_pf_ser = V.quiet(RB.preflight, s1, holder="session 1", app_branch="wt/lane_pf_serial")
            check(
                st_pf_ser == "PASSED" and not any(seen_lanes.values()),
                "4a AC preflight while leader is active serializes main:desktop + main:mobile (1 lane) without opening hold_browser_lanes",
                repr({"st": st_pf_ser, "lanes": seen_lanes, "msg": msg_pf_ser}),
            )
            seen_lanes.clear()
            os.environ[BL.LEADER_ACTIVE_ENV] = "0"
        V.feature(s1_app, "wt/lane_pf", {"js/lane_pf.js": "pf\n"})
        V.tick()
        st_pf, msg_pf = V.quiet(RB.preflight, s1, holder="session 1", app_branch="wt/lane_pf")
        check(
            st_pf == "PASSED"
            and len({os.path.basename(seen_lanes.get(k, "")) for k in ("main:desktop", "main:mobile") if seen_lanes.get(k)}) == 2,
            "4a default AC preflight (leader idle) runs main:desktop and main:mobile concurrently across 2 distinct lane files",
            repr({"st": st_pf, "lanes": seen_lanes, "msg": msg_pf}),
        )
        seen_no_renew.clear()
        st_pf_cached, _ = V.quiet(RB.preflight, s1, holder="session 1", app_branch="wt/lane_pf")
        ran_clean_recheck = [k for k, _nr in seen_no_renew]
        check(
            st_pf_cached == "PASSED"
            and "main:desktop" not in ran_clean_recheck and "main:mobile" not in ran_clean_recheck,
            "4a clean parallel preflight caches both main:desktop and main:mobile for immediate reuse",
            repr(ran_clean_recheck),
        )
        if handoff_only:
            check(
                bool(handoff)
                and all(isinstance(r, dict) and r.get("results") and all(x.get("ok") for x in r["results"]) for r in handoff),
                "4w preflight on Windows merges through the THEO-Linux worker (_wsl_prepare_solo_merges), as on a release PC",
                repr(handoff)[:400],
            )
            return
        # Verify dirty tree from mobile rejects pass caching for BOTH parallel suites
        os.environ[BL.BROWSER_LANES_ENV] = "2"
        V.feature(s1_app, "wt/lane_dirty", {"js/lane_dirty.js": "d\n"})
        V.tick()
        dirty_mobile[0] = True
        st_d1, _ = V.quiet(RB.preflight, s1, holder="session 1", app_branch="wt/lane_dirty")
        dirty_mobile[0] = False
        shutil.rmtree(bt / "preflight", ignore_errors=True)
        # Re-run preflight with clean execution: neither suite may have been cached from the dirty run
        seen_no_renew.clear()
        st_d2, _ = V.quiet(RB.preflight, s1, holder="session 1", app_branch="wt/lane_dirty")
        os.environ.pop(BL.BROWSER_LANES_ENV, None)
        ran_after_dirty = [k for k, _nr in seen_no_renew]
        check(
            st_d1 == "PASSED" and st_d2 == "PASSED"
            and "main:desktop" in ran_after_dirty and "main:mobile" in ran_after_dirty,
            "4a dirty tree from main:mobile prevents caching clean pass for both parallel suites",
            repr(ran_after_dirty),
        )

        # 4b. lead runs main:desktop + main:mobile concurrently with no_renew=True and deducts overlap from totalSecs
        entry = V.quiet(RB.join, s1, holder="session 1", summary="lane lead test", app_branch="wt/lane_dirty")
        V.tick()
        seen_no_renew.clear()
        seen_lanes.clear()
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            # Run on a fresh feature whose trees aren't cached yet so lead actually executes main:desktop + main:mobile
            V.feature(s1_app, "wt/lane_lead", {"js/lane_lead.js": "lead\n"})
        V.tick()
        V.quiet(RB.preflight, s1, holder="session 1", app_branch="wt/lane_lead")
        # Clear pass store so lead runs all steps itself
        shutil.rmtree(bt / "passes", ignore_errors=True)
        e_lead = V.quiet(RB.join, s1, holder="session 1", summary="lane lead fresh", app_branch="wt/lane_lead")
        # Drop earlier entry from line so batch has only e_lead
        V.quiet(RB.leave, s1, entry["id"], force=True)
        seen_no_renew.clear()
        seen_lanes.clear()
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            st_ld, msg_ld = RB.lead(d_site, holder="driver")
        recs = [json.loads(ln) for ln in batch_log.read_text(encoding="utf-8").splitlines() if ln.strip() and not json.loads(ln).get("event")]
        last_rec = recs[-1]
        pair_saved = float(last_rec["secs"]["main:desktop"]) + float(last_rec["secs"]["main:mobile"]) - float(last_rec["mainPairWallSecs"])
        expected_total = round(sum(float(v) for v in last_rec["secs"].values()) - max(0.0, pair_saved), 1)
        check(
            st_ld == "SHIPPED"
            and e_lead["id"]
            and ("main:desktop", True) in seen_no_renew and ("main:mobile", True) in seen_no_renew
            and isinstance(last_rec.get("mainPairWallSecs"), (int, float))
            and abs(float(last_rec["totalSecs"]) - expected_total) < 0.2,
            "4b lead runs main pair with no_renew=True, records mainPairWallSecs, and deducts overlap in totalSecs",
            repr({"state": st_ld, "no_renew": seen_no_renew, "rec": last_rec, "expected_total": expected_total, "msg": msg_ld}),
        )
        check(
            RB._step_minutes({"main:desktop": 120.0, "main:mobile": 120.0, "main:boot": 60.0}, 120.0) == "main 3.0",
            "4b _step_minutes deducts parallel pair overlap from main step minutes",
            RB._step_minutes({"main:desktop": 120.0, "main:mobile": 120.0, "main:boot": 60.0}, 120.0),
        )

        # 4c. Partial failure saves passing main:desktop; resumed lead runs only main:mobile + remaining steps
        shutil.rmtree(bt / "passes", ignore_errors=True)
        V.feature(s1_app, "wt/lane_partial", {"js/lane_partial.js": "partial\n"})
        V.tick()
        V.quiet(RB.preflight, s1, holder="session 1", app_branch="wt/lane_partial")
        shutil.rmtree(bt / "passes", ignore_errors=True)
        V.quiet(RB.join, s1, holder="session 1", summary="lane partial", app_branch="wt/lane_partial")
        fail_next["main:mobile"] = 2
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            st_f, _msg_f = RB.lead(d_site, holder="driver")
        seen_no_renew.clear()
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            st_r, _msg_r = RB.lead(d_site)
        resumed_keys = [k for k, _nr in seen_no_renew]
        check(
            st_f == "FAILED" and st_r == "SHIPPED"
            and "main:desktop" not in resumed_keys and "main:mobile" in resumed_keys and "main:boot" in resumed_keys,
            "4c partial failure saves main:desktop; resumed lead skips main:desktop and finishes with main:mobile",
            repr({"fail": st_f, "resume": st_r, "resumed_keys": resumed_keys}),
        )

        # 4d. When both parallel main suites fail on try 1, only one retry runs across the pair
        os.environ[BL.BROWSER_LANES_ENV] = "2"
        V.feature(s1_app, "wt/lane_both_fail", {"js/lane_both_fail.js": "bf\n"})
        V.tick()
        fail_next["main:desktop"] = 2
        fail_next["main:mobile"] = 2
        seen_no_renew.clear()
        st_bf, _msg_bf = V.quiet(RB.preflight, s1, holder="session 1", app_branch="wt/lane_both_fail")
        os.environ.pop(BL.BROWSER_LANES_ENV, None)
        fail_next.clear()
        both_fail_calls = [k for k, _nr in seen_no_renew]
        check(
            st_bf == "FAILED" and len(both_fail_calls) == 3,
            "4d when both main suites fail permanently, only one retry runs across the pair (3 runs total)",
            repr({"st": st_bf, "calls": both_fail_calls}),
        )

        # 4e. _parallel_main_lanes returns 1 on ISABI_ON_BATTERY=1 (unless ISABI_BROWSER_LANES=2 overrides)
        os.environ.pop(BL.BROWSER_LANES_ENV, None)
        os.environ[BL.BATTERY_ENV] = "1"
        bat_main_lanes = RB._parallel_main_lanes()
        os.environ[BL.BROWSER_LANES_ENV] = "2"
        bat_override_lanes = RB._parallel_main_lanes()
        os.environ.pop(BL.BROWSER_LANES_ENV, None)
        os.environ[BL.BATTERY_ENV] = "0"
        check(
            bat_main_lanes == 1 and bat_override_lanes == 2,
            "4e _parallel_main_lanes serializes main pair on ISABI_ON_BATTERY=1 and honors ISABI_BROWSER_LANES=2 override",
            repr({"battery": bat_main_lanes, "override": bat_override_lanes}),
        )

        # 4f. _parallel_main_lanes allows 2 lanes on >= 4.5 GiB free RAM (incl. non-leader when leader idle), serializes when leader active / quiet / < 4.5 GiB RAM
        os.environ.pop(BL.BROWSER_LANES_ENV, None)
        os.environ[BL.BATTERY_ENV] = "0"
        os.environ[BL.QUIET_HOST_ENV] = "0"
        os.environ[BL.FREE_RAM_MB_ENV] = "5600"
        os.environ[BL.LEADER_ACTIVE_ENV] = "0"
        clear_leader = RB._parallel_main_lanes(leader=True)
        idle_non_leader = RB._parallel_main_lanes(leader=False)
        os.environ[BL.LEADER_ACTIVE_ENV] = "1"
        busy_non_leader = RB._parallel_main_lanes(leader=False)
        os.environ[BL.LEADER_ACTIVE_ENV] = "0"
        os.environ[BL.FREE_RAM_MB_ENV] = "4096"
        low_ram_leader = RB._parallel_main_lanes(leader=True)
        os.environ[BL.FREE_RAM_MB_ENV] = "12288"
        os.environ[BL.QUIET_HOST_ENV] = "1"
        quiet_leader = RB._parallel_main_lanes(leader=True)
        os.environ[BL.QUIET_HOST_ENV] = "0"
        check(
            clear_leader == 2 and idle_non_leader == 2 and busy_non_leader == 1 and low_ram_leader == 1 and quiet_leader == 1,
            "4f _parallel_main_lanes allows 2 lanes >=4.5 GiB (and non-leader when leader idle), serializing when leader active, quiet, or <4.5 GiB",
            repr({"clear": clear_leader, "idle_non_leader": idle_non_leader, "busy_non_leader": busy_non_leader, "low_ram": low_ram_leader, "quiet": quiet_leader}),
        )
    finally:
        BL.hold_browser_lanes = real_hold
        RB._wsl_prepare_solo_merges = real_wsl_merge
        RB._lead_exec, RB._sleep, RB._mono = real_exec, real_sleep, real_mono
        for k, v in saved_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


# Section 4 runs hundreds of git commands (about 0.7 s each with Windows MinGit): 158 s on Windows, about 12 s in
# THEO-Linux (THEO PC, 2026-12-05). Only section 4 goes there: sections 1 to 3 test the Windows branches of
# _browser_lanes.py and _browser_slot.mjs (process checks, battery probe, taskkill, NTFS locks) that releases run,
# so they stay native (about 6 s), and so do the first two 4a preflights (4w), which on Windows merge through the
# THEO-Linux worker as a release PC does. ISABI_APP_SRC passes through, as release_batch._pass_env_clean reads it.
SECTION4_ONLY_FLAG = "--section-4-only"


def _gate_rc(n_failed: int, wsl_rc: int | None) -> int:
    """The gate's exit code: a failed check here, or section 4 failing in THEO-Linux, fails it."""
    return 1 if n_failed or wsl_rc else 0


def _section4_in_wsl() -> tuple[int | None, bool]:
    """Run section 4 in THEO-Linux: (its exit code, True). (1, False) when THEO_WSL_FAST=require finds no
    THEO-Linux; (None, False) when it ran nowhere, so it runs here."""
    saved_argv = sys.argv[:]
    sys.argv = [saved_argv[0], *[a for a in saved_argv[1:] if a != SECTION4_ONLY_FLAG], SECTION4_ONLY_FLAG]
    try:
        maybe_reexec_in_wsl(__file__, "__main__", forward_path_env=("ISABI_APP_SRC",))
    except SystemExit as exc:
        if exc.code == 130:
            raise  # Ctrl-C while section 4 ran: stop the gate, do not go on to 4w
        if isinstance(exc.code, int):
            return exc.code, True
        print(f"FAIL 4 section 4 could not run in THEO-Linux - {exc.code}")
        return 1, False
    finally:
        sys.argv = saved_argv
    return None, False


def _test_section4_dispatch() -> None:
    """0. How section 4 is sent to THEO-Linux and how its result counts (no WSL2 needed; runs everywhere)."""
    global passed, failed
    real = globals()["maybe_reexec_in_wsl"]
    saved_argv = sys.argv[:]
    seen: list[list[str]] = []
    fwd_seen: list = []

    def fake(code):
        def _reexec(*_a, **kw):
            seen.append(sys.argv[:])
            fwd_seen.append(kw.get("forward_path_env"))
            if code is not None:
                raise SystemExit(code)
        return _reexec

    cases = (("exit 3", 3), ("exit 0", 0), ("text exit", "THEO-Linux WSL2 runner unavailable"), ("ran nowhere", None))
    got: dict[str, object] = {}
    try:
        sys.argv = [saved_argv[0], "--other", SECTION4_ONLY_FLAG]
        for label, code in (*cases, ("ctrl-c", 130)):
            globals()["maybe_reexec_in_wsl"] = fake(code)
            with contextlib.redirect_stdout(io.StringIO()):
                try:
                    got[label] = _section4_in_wsl()
                except SystemExit as exc:
                    got[label] = f"raised {exc.code}"
        argv_after = sys.argv[:]
    finally:
        globals()["maybe_reexec_in_wsl"] = real
        sys.argv = saved_argv
    check(
        got == {"exit 3": (3, True), "exit 0": (0, True), "text exit": (1, False), "ran nowhere": (None, False),
                "ctrl-c": "raised 130"}
        and argv_after == [saved_argv[0], "--other", SECTION4_ONLY_FLAG]
        and len(seen) == 5 and all(a == [saved_argv[0], "--other", SECTION4_ONLY_FLAG] for a in seen)
        and all(f == ("ISABI_APP_SRC",) for f in fwd_seen),
        "0 _section4_in_wsl returns the THEO-Linux exit code (1 for a text exit, None when it ran nowhere, Ctrl-C "
        "stops), passes --section-4-only once with ISABI_APP_SRC forwarded, and restores argv",
        repr({"got": got, "seen": seen, "fwd": fwd_seen, "after": argv_after}),
    )
    check(
        _gate_rc(0, None) == 0 and _gate_rc(0, 0) == 0 and _gate_rc(0, 3) == 1 and _gate_rc(0, 1) == 1 and _gate_rc(2, 0) == 1,
        "0 the gate fails when section 4 failed in THEO-Linux or a check here failed",
    )

    # main() wiring: section 4's result reaches the exit code; 4w runs only after a THEO-Linux run, the whole
    # section here only when it ran nowhere (sections 1-3 and section 4 stubbed).
    calls: list[bool] = []
    stubs = {
        "_sections_1_to_3": lambda _tmp: None,
        "_test_release_batch_main_lanes": lambda _tmp, *, handoff_only=False: calls.append(handoff_only),
    }
    real_fns = {k: globals()[k] for k in stubs}
    saved_counts = (passed, failed)
    wiring: dict[str, tuple[int, list[bool]]] = {}
    last_lines: dict[str, str] = {}
    try:
        globals().update(stubs)
        sys.argv = [saved_argv[0]]
        for label, code in cases:
            calls.clear()
            globals()["maybe_reexec_in_wsl"] = fake(code)
            passed = failed = 0
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                wiring[label] = (main(), calls[:])
            last_lines[label] = ([ln for ln in buf.getvalue().splitlines() if ln.strip()] or [""])[-1]
    finally:
        globals().update(real_fns)
        globals()["maybe_reexec_in_wsl"] = real
        sys.argv = saved_argv
        passed, failed = saved_counts
    check(
        wiring == {"exit 3": (1, [True]), "exit 0": (0, [True]), "text exit": (1, []), "ran nowhere": (0, [False])}
        and "section 4 in THEO-Linux FAILED (exit 3)" in last_lines.get("exit 3", "")
        and "section 4 in THEO-Linux passed" in last_lines.get("exit 0", "")
        and "section 4 did not run" in last_lines.get("text exit", "")
        and "THEO-Linux" not in last_lines.get("ran nowhere", "x"),
        "0 main() fails on a THEO-Linux failure, runs 4w only after a THEO-Linux run, runs section 4 here when it "
        "ran nowhere, and its summary line says which",
        repr({"wiring": wiring, "last": last_lines}),
    )


def _sections_1_to_3(tmp: pathlib.Path) -> None:
    """The checks of the Windows-facing code (lane parsing, battery probe, Node holders, PID pruning, sync_app tiers)."""
    _test_section4_dispatch()

    # 1. browser_lanes() & light_browser_workers() parsing, clamping + battery/quiet/RAM/leader-active throttling
    check(
        BL.MIN_DUAL_LANE_FREE_RAM_MB == 4608
        and BL.MIN_QUAD_LIGHT_FREE_RAM_MB == 7680
        and BL.browser_lanes(env={}) == 2
        and BL.browser_lanes(env={}, leader=False) == 2
        and BL.browser_lanes(env={BL.LEADER_ACTIVE_ENV: "1"}, leader=False) == 1
        and BL.browser_lanes(env={BL.LEADER_ACTIVE_ENV: "1"}, leader=True) == 2
        and BL.browser_lanes(env={BL.BROWSER_LANES_ENV: "1"}) == 1
        and BL.browser_lanes(env={BL.BROWSER_LANES_ENV: "0"}) == 1
        and BL.browser_lanes(env={BL.BROWSER_LANES_ENV: "off"}) == 1
        and BL.browser_lanes(env={BL.BROWSER_LANES_ENV: "9"}) == 2
        and BL.browser_lanes(max_jobs=1, env={}) == 1,
        "1 browser_lanes() honors ISABI_BROWSER_LANES, leader-idle non-leader=2, leader-active non-leader=1, clamps to [1, 2], and respects max_jobs",
    )
    q_test_file = tmp / "test.quiet-host"
    q_test_file.write_text('{"quiet": true}\n', encoding="utf-8")
    q_enabled_file = tmp / "test-enabled.quiet-host"
    q_enabled_file.write_text('{"enabled": true}\n', encoding="utf-8")
    pwr_test_file = tmp / "host-probe.power"
    os.environ[BL.POWER_CACHE_ENV] = str(pwr_test_file)
    BL._battery_cache.update({"file": "", "at": 0.0, "val": False})
    check(
        BL.is_on_battery_power(env={BL.BATTERY_ENV: "1"}) is True
        and BL.is_on_battery_power(env={BL.BATTERY_ENV: "0"}) is False
        and BL.is_on_battery_power(env={}) is False
        and BL.browser_lanes(env={BL.BATTERY_ENV: "1"}) == 1
        and BL.browser_lanes(env={BL.BATTERY_ENV: "1", BL.BROWSER_LANES_ENV: "2"}) == 2
        and BL.with_battery_env({}, on_battery=True)[BL.BATTERY_ENV] == "1"
        and BL.with_battery_env({BL.BATTERY_ENV: "0"}, on_battery=True)[BL.BATTERY_ENV] == "0"
        and isinstance(BL.is_on_battery_power(probe_os=True), bool),
        "1b battery-aware throttling drops default lanes to 1 on battery and preserves explicit overrides",
    )
    check(
        BL.is_quiet_host_active(env={BL.QUIET_HOST_ENV: "1"}) is True
        and BL.is_quiet_host_active(env={BL.QUIET_HOST_ENV: "0"}) is False
        and BL.is_quiet_host_active(env={BL.QUIET_HOST_FILE_ENV: str(q_test_file)}, probe_disk=True) is True
        and BL.is_quiet_host_active(env={BL.QUIET_HOST_FILE_ENV: str(q_enabled_file)}, probe_disk=True) is True
        and BL.browser_lanes(env={BL.QUIET_HOST_ENV: "1"}) == 1
        and BL.browser_lanes(env={BL.FREE_RAM_MB_ENV: "4096"}) == 1
        and BL.browser_lanes(env={BL.FREE_RAM_MB_ENV: "4607"}, leader=True) == 1
        and BL.browser_lanes(env={BL.FREE_RAM_MB_ENV: "4608"}, leader=True) == 2
        and BL.browser_lanes(env={BL.FREE_RAM_MB_ENV: "5600"}, leader=False) == 2
        and BL.browser_lanes(env={BL.FREE_RAM_MB_ENV: "12288"}, leader=False, leader_active=True) == 1
        and BL.browser_lanes(env={BL.FREE_RAM_MB_ENV: "4096", BL.BROWSER_LANES_ENV: "2"}) == 2,
        "1c quiet host, <4608 MiB free RAM boundary, and leader-active non-leader throttle to 1 lane unless ISABI_BROWSER_LANES overrides",
    )
    check(
        BL.light_browser_workers(env={}) == 4
        and BL.light_browser_workers(env={BL.FREE_RAM_MB_ENV: "16384"}, leader=True) == 4
        and BL.light_browser_workers(env={BL.FREE_RAM_MB_ENV: "7680"}, leader=True) == 4
        and BL.light_browser_workers(env={BL.FREE_RAM_MB_ENV: "7679"}, leader=True) == 3
        and BL.light_browser_workers(env={BL.FREE_RAM_MB_ENV: "5600"}, leader=True) == 3
        and BL.light_browser_workers(env={BL.FREE_RAM_MB_ENV: "4608"}, leader=True) == 3
        and BL.light_browser_workers(env={BL.FREE_RAM_MB_ENV: "4607"}, leader=True) == 1
        and BL.light_browser_workers(env={BL.FREE_RAM_MB_ENV: "5600"}, leader=False) == 2
        and BL.light_browser_workers(env={BL.FREE_RAM_MB_ENV: "16384"}, leader=False, leader_active=True) == 1
        and BL.light_browser_workers(env={BL.FREE_RAM_MB_ENV: "4607"}, leader=False) == 1
        and BL.light_browser_workers(env={BL.BATTERY_ENV: "1"}, leader=True) == 1
        and BL.light_browser_workers(env={BL.QUIET_HOST_ENV: "1"}, leader=True) == 1
        and BL.light_browser_workers(env={BL.LIGHT_SUITES_MAX_ENV: "0"}, leader=True) == 4
        and BL.light_browser_workers(env={BL.LIGHT_SUITES_MAX_ENV: "1"}, leader=True) == 1
        and BL.light_browser_workers(max_jobs=2, env={BL.FREE_RAM_MB_ENV: "16384"}, leader=True) == 2,
        "1e light_browser_workers scales 4 (>=7.5 GiB/unprobed) / 3 (4.5..<7.5 GiB) for leader, 2/1 for non-leader, and 1 on battery/quiet/<4.5 GiB",
    )

    # 1f. is_leader_active_on_host() disk probes (.leader-sync, .leader linger, active leader heavy slot)
    ldr_lock = tmp / "ldr-probe" / "slot.lock"
    ldr_lock.parent.mkdir(parents=True, exist_ok=True)
    ldr_sync = pathlib.Path(f"{ldr_lock}.leader-sync")
    ldr_mark = pathlib.Path(f"{ldr_lock}.leader")
    now_ms_1f = int(time.time() * 1000)
    probe_env_1f = {
        "ISABI_BROWSER_SLOT_FILE": str(ldr_lock),
        BL.BATTERY_ENV: "0",
        BL.QUIET_HOST_ENV: "0",
        BL.FREE_RAM_MB_ENV: "16384",
    }
    BL._leader_active_cache.update({"key": "", "at": 0.0, "val": False})
    idle_1f = BL.is_leader_active_on_host(probe_env_1f, probe_disk=True)
    ldr_sync.write_text(json.dumps({"token": "t", "pid": os.getpid(), "atMs": now_ms_1f, "untilMs": now_ms_1f + 60_000}), encoding="utf-8")
    BL._leader_active_cache.update({"key": "", "at": 0.0, "val": False})
    sync_live_1f = BL.is_leader_active_on_host(probe_env_1f, probe_disk=True) and BL.browser_lanes(env=probe_env_1f, leader=False, probe_os=True) == 1
    ldr_sync.write_text(json.dumps({"token": "t", "pid": 99999993, "atMs": now_ms_1f, "untilMs": now_ms_1f + 60_000}), encoding="utf-8")
    BL._leader_active_cache.update({"key": "", "at": 0.0, "val": False})
    sync_dead_1f = BL.is_leader_active_on_host(probe_env_1f, probe_disk=True)
    ldr_sync.unlink(missing_ok=True)
    ldr_mark.write_text(json.dumps({"kind": "reserved", "token": "t", "pid": 99999993, "atMs": now_ms_1f, "untilMs": now_ms_1f + 60_000}), encoding="utf-8")
    BL._leader_active_cache.update({"key": "", "at": 0.0, "val": False})
    linger_live_1f = BL.is_leader_active_on_host(probe_env_1f, probe_disk=True)
    ldr_mark.unlink(missing_ok=True)
    ldr_lock.write_text(json.dumps({"token": "t", "pid": os.getpid(), "leader": True, "heartbeatMs": now_ms_1f}), encoding="utf-8")
    BL._leader_active_cache.update({"key": "", "at": 0.0, "val": False})
    slot_leader_1f = BL.is_leader_active_on_host(probe_env_1f, probe_disk=True)
    ldr_lock.write_text(json.dumps({"token": "t", "pid": os.getpid(), "leader": False, "heartbeatMs": now_ms_1f}), encoding="utf-8")
    BL._leader_active_cache.update({"key": "", "at": 0.0, "val": False})
    slot_nonleader_1f = BL.is_leader_active_on_host(probe_env_1f, probe_disk=True)
    ldr_lock.unlink(missing_ok=True)
    check(
        idle_1f is False and sync_live_1f is True and sync_dead_1f is False
        and linger_live_1f is True and slot_leader_1f is True and slot_nonleader_1f is False,
        "1f is_leader_active_on_host detects live .leader-sync, .leader linger, and leader heavy slot while ignoring dead PID and non-leader slot",
        repr({"idle": idle_1f, "sync": sync_live_1f, "dead": sync_dead_1f, "linger": linger_live_1f, "slot_ldr": slot_leader_1f, "slot_non": slot_nonleader_1f}),
    )

    # 1d. .power disk cache TTL/expiry/corrupt/clock-skew + Linux sysfs power supply + RAM cache
    pwr_cache_file = tmp / "unit-cache.power"
    os.environ[BL.POWER_CACHE_ENV] = str(pwr_cache_file)
    os.environ.pop(BL.BATTERY_ENV, None)
    probe_calls_1d = [0]
    orig_probe_os_bat = BL._probe_os_on_battery
    try:
        def _fake_probe_os_false():
            probe_calls_1d[0] += 1
            return False

        BL._probe_os_on_battery = _fake_probe_os_false
        now_ms_1d = int(time.time() * 1000)
        pwr_cache_file.write_text(json.dumps({"onBattery": True, "atMs": now_ms_1d}), encoding="utf-8")
        BL._battery_cache.update({"file": "", "at": 0.0, "val": False})
        disk_hit = BL.is_on_battery_power(probe_os=True)

        # Future skew beyond 2s (-2000ms guard) must fall back to OS probe rather than trusting bogus future stamp
        pwr_cache_file.write_text(json.dumps({"onBattery": True, "atMs": now_ms_1d + 60000}), encoding="utf-8")
        BL._battery_cache.update({"file": "", "at": 0.0, "val": False})
        skew_miss = BL.is_on_battery_power(probe_os=True)

        # Corrupt JSON recovers cleanly via OS probe
        pwr_cache_file.write_text("{corrupt-json", encoding="utf-8")
        BL._battery_cache.update({"file": "", "at": 0.0, "val": False})
        corrupt_ok = BL.is_on_battery_power(probe_os=True)

        # Expired entry (>15s) invokes OS probe
        pwr_cache_file.write_text(json.dumps({"onBattery": True, "atMs": now_ms_1d - 60000}), encoding="utf-8")
        BL._battery_cache.update({"file": "", "at": 0.0, "val": False})
        expired_ok = BL.is_on_battery_power(probe_os=True)
    finally:
        BL._probe_os_on_battery = orig_probe_os_bat

    sys_ps = tmp / "linux_ps"
    (sys_ps / "AC0").mkdir(parents=True, exist_ok=True)
    (sys_ps / "BAT0").mkdir(parents=True, exist_ok=True)
    (sys_ps / "hidpp").mkdir(parents=True, exist_ok=True)
    (sys_ps / "AC0" / "type").write_text("Mains\n", encoding="utf-8")
    (sys_ps / "AC0" / "online").write_text("0\n", encoding="utf-8")
    (sys_ps / "BAT0" / "type").write_text("Battery\n", encoding="utf-8")
    (sys_ps / "BAT0" / "status").write_text("Discharging\n", encoding="utf-8")
    (sys_ps / "hidpp" / "type").write_text("Battery\n", encoding="utf-8")
    (sys_ps / "hidpp" / "scope").write_text("Device\n", encoding="utf-8")
    (sys_ps / "hidpp" / "status").write_text("Discharging\n", encoding="utf-8")
    orig_plat, orig_path_cls = BL.sys.platform, BL.Path
    try:
        BL.sys.platform = "linux"
        BL.Path = lambda p="": sys_ps if str(p) == "/sys/class/power_supply" else orig_path_cls(p)
        lin_dis = BL._probe_os_on_battery()
        (sys_ps / "AC0" / "online").write_text("1\n", encoding="utf-8")
        lin_mains = BL._probe_os_on_battery()
        (sys_ps / "AC0" / "online").write_text("0\n", encoding="utf-8")
        (sys_ps / "BAT0" / "status").write_text("Charging\n", encoding="utf-8")
        lin_dev_only = BL._probe_os_on_battery()
    finally:
        BL.sys.platform = orig_plat
        BL.Path = orig_path_cls

    ram_calls_1d = [0]
    orig_probe_ram = BL._probe_os_free_ram_mb
    try:
        def _fake_ram():
            ram_calls_1d[0] += 1
            return 9001

        BL._probe_os_free_ram_mb = _fake_ram
        BL._ram_cache.update({"at": 0.0, "val": None})
        r1 = BL.probe_free_ram_mb(probe_os=True)
        r2 = BL.probe_free_ram_mb(probe_os=True)
    finally:
        BL._probe_os_free_ram_mb = orig_probe_ram
    check(
        disk_hit is True and skew_miss is False and corrupt_ok is False and expired_ok is False
        and probe_calls_1d[0] == 3
        and lin_dis is True and lin_mains is False and lin_dev_only is False
        and r1 == 9001 and r2 == 9001 and ram_calls_1d[0] == 1,
        "1d .power disk cache (TTL, skew guard, corrupt JSON), Linux sysfs probe, and RAM cache hit",
    )

    # 2. Real Node + _browser_slot.mjs concurrency & stale dir pruning
    rt = BL.find_node_runtime()
    if rt is None:
        check(False, "2 Node runtime found for browser-lane holder tests")
    else:
        node_exe, node_env = rt
        ci_fixture = tmp / "fallback_browser_slot.mjs"
        ci_fixture.write_text(_FALLBACK_SLOT_MJS, encoding="utf-8")
        _run_node_slot_tests(tmp, node_exe, node_env, ci_fixture, "ci")
        app_src = os.environ.get("ISABI_APP_SRC", "").strip()
        real_slot_mjs = (pathlib.Path(app_src) / "build" / "_browser_slot.mjs") if app_src else (BUILD.parent.parent / "isabi-app" / "build" / "_browser_slot.mjs")
        if real_slot_mjs.is_file():
            _run_node_slot_tests(tmp, node_exe, node_env, real_slot_mjs, "real")

    # Stale lane dir pruning (dead PID)
    stale_dir = pathlib.Path(tempfile.gettempdir()) / f"isabi-browser-lanes-dead-{os.getpid()}"
    stale_dir.mkdir(exist_ok=True)
    (stale_dir / "owner.json").write_text(json.dumps({"pid": 99999999, "at": 0}), encoding="utf-8")
    pruned = BL.prune_stale_lane_dirs()
    check(pruned >= 1 and not stale_dir.exists(), "2d prune_stale_lane_dirs removes dead-PID temp directories", f"pruned={pruned}")

    # 3. sync_app.py 2-lane overlap tests
    _test_sync_app_overlap(tmp)


def main() -> int:
    section4_only = SECTION4_ONLY_FLAG in sys.argv[1:]
    wsl_rc: int | None = None
    in_wsl = False
    tmp = pathlib.Path(tempfile.mkdtemp(prefix="isabi-verify-browser-lanes-"))
    saved_env = {k: os.environ.get(k) for k in (
        BL.BROWSER_LANES_ENV, BL.BATTERY_ENV, BL.QUIET_HOST_ENV, BL.QUIET_HOST_FILE_ENV, BL.FREE_RAM_MB_ENV,
        BL.POWER_CACHE_ENV, BL.LEADER_ACTIVE_ENV, BL.LEADER_SYNC_MARK_ENV, BL.LEADER_SYNC_THROTTLE_ENV,
        BL.LIGHT_SUITES_MAX_ENV, "ISABI_BROWSER_SLOT", "ISABI_BROWSER_SLOT_FILE",
    )}
    try:
        if not section4_only:
            _sections_1_to_3(tmp)
            wsl_rc, in_wsl = _section4_in_wsl()
            if in_wsl:
                # 4w. Section 4 ran in THEO-Linux: keep its first preflights here, through the Windows-side hand-off.
                _test_release_batch_main_lanes(tmp, handoff_only=True)
        if wsl_rc is None:
            # 4. release_batch.py 2-lane main:desktop + main:mobile bonus tests (here: no THEO-Linux, or its own run)
            _test_release_batch_main_lanes(tmp)
    finally:
        for k, v in saved_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        shutil.rmtree(tmp, ignore_errors=True)

    if section4_only:
        print(f"\nverify_browser_lanes section 4: {passed} passed, {failed} failed")
    elif in_wsl:
        part4 = "passed" if wsl_rc == 0 else f"FAILED (exit {wsl_rc})"
        print(f"\nverify_browser_lanes: {passed} passed, {failed} failed on Windows (sections 0-3, 4w); section 4 in THEO-Linux {part4}")
    elif wsl_rc is not None:
        print(f"\nverify_browser_lanes: {passed} passed, {failed} failed on Windows (sections 0-3); "
              "section 4 did not run (THEO-Linux unavailable under THEO_WSL_FAST=require): FAILED")
    else:
        print(f"\nverify_browser_lanes: {passed} passed, {failed} failed")
    return _gate_rc(failed, wsl_rc)


if __name__ == "__main__":
    sys.exit(main())
