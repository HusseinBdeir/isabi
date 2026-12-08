"""verify_gate_clock.py: a release gate's limit is its own time, not its time queued for the browser (build/_gate_clock.py).

Runs real processes (no stand-ins): a stand-in gate that writes the waits _browser_slot.mjs writes, a gate that stays
queued, a gate that hangs with a child of its own, and, when the isabi-app tree next door has the gate clock, a node
gate that really queues for a held browser slot. About 25 s.
"""
from __future__ import annotations

import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import textwrap
import threading
import time
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

BUILD = Path(__file__).resolve().parent
sys.path.insert(0, str(BUILD))
import _gate_clock as GC  # noqa: E402

PASS = 0
FAIL = 0


def check(ok: bool, name: str, detail: str = "") -> None:
    global PASS, FAIL
    if ok:
        PASS += 1
        print(f"ok   {name}")
    else:
        FAIL += 1
        print(f"FAIL {name}{(' - ' + detail) if detail else ''}")


def pid_alive(pid: int) -> bool:
    if os.name == "nt":
        r = subprocess.run(["tasklist", "/FI", f"PID eq {pid}", "/NH", "/FO", "CSV"], capture_output=True, text=True,
                           timeout=30, check=False)
        return f'"{pid}"' in (r.stdout or "")
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


# A stand-in gate: queues QUEUE_S (written as _browser_slot.mjs writes it, open then closed), works WORK_S, prints.
FAKE_GATE = textwrap.dedent(r"""
    import json, os, sys, time, subprocess
    d = os.environ.get("ISABI_GATE_WAIT_DIR", "")
    q, w = float(os.environ.get("QUEUE_S", "0")), float(os.environ.get("WORK_S", "0"))
    mode = os.environ.get("MODE", "")
    def write(waits):
        if not d:
            return
        p = os.path.join(d, f"{os.getpid()}.json")
        tmp = p + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump({"v": 1, "pid": os.getpid(), "priorMs": 0, "waits": waits}, fh)
        os.replace(tmp, p)
    if mode == "child":
        kid = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(120)"])
        with open(os.environ["KID_FILE"], "w") as fh:
            fh.write(str(kid.pid))
    if mode == "child-dies-queued":
        # a child suite that starts to queue (writes an open wait) and is killed: it never closes the wait
        code = ("import json, os, time\n"
                "d = os.environ['ISABI_GATE_WAIT_DIR']\n"
                "p = os.path.join(d, str(os.getpid()) + '.json')\n"
                "json.dump({'v': 1, 'pid': os.getpid(), 'waits': [[time.time() * 1000, 0]]}, open(p, 'w'))\n"
                "os._exit(9)\n")
        subprocess.run([sys.executable, "-c", code])
        time.sleep(60)
    if mode == "slot-gave-up":
        print("Error: Timed out after 2700s waiting for browser-suite slot C:/x.lock; currently held by y.")
        sys.exit(1)
    if os.environ.get("ISABI_STEP_WAIT_DIR"):
        print("STEP-DIR-SEEN")
    if q > 0:
        s = time.time() * 1000
        write([[s, 0]])
        if mode == "queued-forever" or mode == "child":
            time.sleep(600)
        time.sleep(q)
        write([[s, time.time() * 1000]])
    time.sleep(w)
    if mode == "big":
        sys.stdout.write("x" * 300000 + "\n")
    print("PASSED: stand-in gate done")
    sys.exit(int(os.environ.get("EXIT", "0")))
""")


def main() -> int:
    tmp = Path(tempfile.mkdtemp(prefix="isabi-gate-clock-test-"))
    gate = tmp / "gate.py"
    gate.write_text(FAKE_GATE, encoding="utf-8")
    base_env = {k: v for k, v in os.environ.items() if k not in (GC.WAIT_DIR_ENV, GC.WAIT_MAX_ENV, GC.STEP_WAIT_DIR_ENV)}
    try:
        # 1. The reader: two processes' waits overlap once, an open wait runs to now, junk is passed over, no wait is
        #    older than the gate, folded waits count.
        d1 = tmp / "w1"
        d1.mkdir()
        (d1 / "11.json").write_text(json.dumps({"v": 1, "pid": 11, "priorMs": 500, "waits": [[1000, 4000], [10000, 0]]}), encoding="utf-8")
        (d1 / "12.json").write_text(json.dumps({"v": 1, "pid": 12, "waits": [[3000, 6000], [-5, 900]]}), encoding="utf-8")
        (d1 / "13.json").write_text("{not json", encoding="utf-8")
        (d1 / "14.json").write_text(json.dumps({"waits": [["a", 1], [True, 5], [1, 2, 3]]}), encoding="utf-8")
        (d1 / "note.txt").write_text("ignored", encoding="utf-8")
        r1 = GC.WaitReader(str(d1), not_before_ms=500, alive=lambda pid: True)
        got1 = r1.queued_s(now_ms=12000)
        # union: [500,900] (clamped), [1000,6000], [10000,12000] = 400 + 5000 + 2000 = 7400 ms, + priorMs 500
        check(abs(got1 - 7.9) < 1e-6, "1 waits of two processes are counted once where they overlap; open waits run to now", f"{got1}")
        (d1 / "12.json").write_text("{half", encoding="utf-8")
        check(abs(r1.queued_s(now_ms=12000) - 7.9) < 1e-6, "1 a file caught while being replaced keeps its last good reading")
        check(GC.WaitReader(str(tmp / "missing")).queued_s() == 0.0, "1 no folder, no waits")
        # A process killed while it queued ran no clean-up: its open wait ends when the reader first sees it gone.
        d1b = tmp / "w1b"
        d1b.mkdir()
        (d1b / "21.json").write_text(json.dumps({"v": 1, "pid": 21, "waits": [[1000, 0]]}), encoding="utf-8")
        alive = {"21": True}
        r1b = GC.WaitReader(str(d1b), alive=lambda pid: alive[str(pid)])
        a1b = r1b.queued_s(now_ms=4000)
        alive["21"] = False
        b1b = r1b.queued_s(now_ms=6000)
        c1b = r1b.queued_s(now_ms=60000)
        check(a1b == 3.0 and b1b == 5.0 and c1b == 5.0, "1 a queued process that is gone stops moving its gate's limit", f"{a1b} {b1b} {c1b}")
        check(GC.pid_alive(os.getpid()) and not GC.pid_alive(0), "1 pid_alive: this process yes, pid 0 no")

        # 2. The cap: ISABI_GATE_SLOT_WAIT_MAX_S, 0 to 3600, default 2700.
        saved = os.environ.get(GC.WAIT_MAX_ENV)
        try:
            os.environ.pop(GC.WAIT_MAX_ENV, None)
            a = GC.slot_wait_max_s()
            os.environ[GC.WAIT_MAX_ENV] = "99999"
            b = GC.slot_wait_max_s()
            os.environ[GC.WAIT_MAX_ENV] = "0"
            c = GC.slot_wait_max_s()
            os.environ[GC.WAIT_MAX_ENV] = "-5"
            d = GC.slot_wait_max_s()
        finally:
            if saved is None:
                os.environ.pop(GC.WAIT_MAX_ENV, None)
            else:
                os.environ[GC.WAIT_MAX_ENV] = saved
        check((a, b, c, d) == (2700, 3600, 0, 2700), "2 the queue cap: 2700 s by default, at most 3600, 0 switches it off", f"{(a, b, c, d)}")

        # 3. A gate that queued 4 s and worked 0.5 s passes a 3 s limit (it would have been stopped at 3 s before).
        own_tmp = tmp / "own-tmp"
        own_tmp.mkdir()
        saved_tempdir = tempfile.tempdir
        tempfile.tempdir = str(own_tmp)   # the gate's wait folder goes here, so this check sees only its own
        try:
            r3 = GC.run_gate_process([sys.executable, str(gate)], cwd=str(tmp), env={**base_env, "QUEUE_S": "4", "WORK_S": "0.5"},
                                     timeout_s=3)
        finally:
            tempfile.tempdir = saved_tempdir
        check(not r3.timed_out and r3.returncode == 0 and "PASSED" in r3.stdout and 3.5 <= r3.queued_s <= 6 and r3.elapsed_s > 3,
              "3 a gate's time queued for the browser does not count against its limit",
              f"timed_out={r3.timed_out} rc={r3.returncode} queued={r3.queued_s} elapsed={r3.elapsed_s}")
        check(list(own_tmp.iterdir()) == [], "3 the gate's wait folder is removed after it", f"{list(own_tmp.iterdir())}")

        # 4. The queue counts only up to the cap: queued forever, 1 s cap, 1.5 s limit -> stopped at about 2.5 s.
        t4 = time.monotonic()
        r4 = GC.run_gate_process([sys.executable, str(gate)], cwd=str(tmp), env={**base_env, "QUEUE_S": "1", "MODE": "queued-forever"},
                                 timeout_s=1.5, wait_max_s=1)
        took4 = time.monotonic() - t4
        check(r4.timed_out and r4.returncode is None and 2.0 <= r4.elapsed_s < 12 and abs(r4.credited_s - 1.0) < 1e-6 and r4.queued_s >= 1.5,
              "4 a gate stuck in the queue still ends: the limit moves on by the cap at most",
              f"elapsed={r4.elapsed_s} credited={r4.credited_s} queued={r4.queued_s} took={took4:.1f}")

        # 5. No waits written (an isabi-app tree older than the clock, or a script gate): the limit is as before.
        r5 = GC.run_gate_process([sys.executable, str(gate)], cwd=str(tmp), env={**base_env, "WORK_S": "30"}, timeout_s=1.5)
        check(r5.timed_out and 1.4 <= r5.elapsed_s < 10 and r5.queued_s == 0, "5 a gate that writes no waits is stopped at its plain limit",
              f"elapsed={r5.elapsed_s} queued={r5.queued_s}")

        # 6. A gate stopped at its limit is ended with what it started (a headless browser, here a sleeping child).
        kid_file = tmp / "kid.pid"
        r6 = GC.run_gate_process([sys.executable, str(gate)], cwd=str(tmp),
                                 env={**base_env, "QUEUE_S": "1", "MODE": "child", "KID_FILE": str(kid_file)}, timeout_s=1.5, wait_max_s=0)
        kid = int(kid_file.read_text().strip()) if kid_file.is_file() else 0
        alive = True
        for _ in range(40):
            alive = bool(kid) and pid_alive(kid)
            if not alive:
                break
            time.sleep(0.25)
        check(r6.timed_out and kid > 0 and not alive, "6 a gate stopped at its limit is ended with its child processes",
              f"timed_out={r6.timed_out} kid={kid} alive={alive}")
        if kid and alive:
            subprocess.run(["taskkill", "/F", "/PID", str(kid)] if os.name == "nt" else ["kill", "-9", str(kid)], capture_output=True, check=False)

        # 6b. A child that queued and was killed (no clean-up ran) does not keep moving its gate's limit on.
        r6b = GC.run_gate_process([sys.executable, str(gate)], cwd=str(tmp), env={**base_env, "MODE": "child-dies-queued"}, timeout_s=2)
        check(r6b.timed_out and r6b.elapsed_s < 9 and r6b.queued_s < 4, "6 a queued child that was killed stops counting as queued",
              f"elapsed={r6b.elapsed_s} queued={r6b.queued_s}")

        # 7. Output comes back whole and the exit code with it (a pipe that fills is read while the gate runs).
        r7 = GC.run_gate_process([sys.executable, str(gate)], cwd=str(tmp), env={**base_env, "MODE": "big", "EXIT": "3"}, timeout_s=60)
        check(not r7.timed_out and r7.returncode == 3 and len(r7.stdout) > 300000 and r7.stdout.strip().endswith("PASSED: stand-in gate done"),
              "7 a gate's whole output and its exit code come back", f"rc={r7.returncode} len={len(r7.stdout)}")

        # 8. sync_app.py runs every real gate this way (stand-in subprocess.run of the tooling's checks: the old call).
        import sync_app as SA  # noqa: PLC0415
        fake_root = tmp / "isabi"
        (fake_root / "build").mkdir(parents=True)
        shutil.copy(gate, fake_root / "build" / "verify_clock_standin.py")
        old_root = SA.ISABI_ROOT
        SA.ISABI_ROOT = str(fake_root)
        saved_env = {k: os.environ.get(k) for k in ("QUEUE_S", "WORK_S", "MODE", "EXIT", GC.WAIT_MAX_ENV)}
        try:
            os.environ.update({"QUEUE_S": "4", "WORK_S": "0.3"})
            os.environ.pop("MODE", None)
            os.environ.pop("EXIT", None)
            res8 = SA._exec_gate("isabi", "build/verify_clock_standin.py", "python", 3, "--skip-release-gates")
            line8 = (res8.get("stdout_lines") or [""])[0]
            check(res8.get("ok") and res8.get("waited_secs", 0) >= 3.5 and "queued for the browser" in line8 and line8.startswith("OK: release gate isabi/build/verify_clock_standin.py ("),
                  "8 sync_app.py: a gate that queued 4 s passes its 3 s limit, and its OK line says how long it queued", f"{res8}")
            os.environ.update({"MODE": "queued-forever", "QUEUE_S": "1", GC.WAIT_MAX_ENV: "1"})
            out8, err8 = io.StringIO(), io.StringIO()
            with redirect_stdout(out8), redirect_stderr(err8):
                res8b = SA._exec_gate("isabi", "build/verify_clock_standin.py", "python", 2, "--skip-release-gates")
            msg8b = "\n".join(res8b.get("stderr_lines") or [])
            check(not res8b.get("ok") and "did not finish within 2 s; sync stopped." in msg8b and "queued" in msg8b and f"{GC.WAIT_MAX_ENV}" in msg8b,
                  "8 sync_app.py: past the cap the gate stops, and the message names the queue and its cap", msg8b[:300])
            check(res8b.get("no_retry") is True, "8 a gate stopped at its limit is never run a second time")
            os.environ.update({"MODE": "slot-gave-up"})
            res8c = SA._exec_gate("isabi", "build/verify_clock_standin.py", "python", 30, "--skip-release-gates")
            check(not res8c.get("ok") and res8c.get("no_retry") is True,
                  "8 a gate that failed because its own wait for the browser slot ran out is not run a second time")
            os.environ.update({"MODE": "", "EXIT": "1", "QUEUE_S": "0"})
            res8d = SA._exec_gate("isabi", "build/verify_clock_standin.py", "python", 30, "--skip-release-gates")
            check(not res8d.get("ok") and not res8d.get("no_retry"), "8 an ordinary failure still gets its second run")
        finally:
            SA.ISABI_ROOT = old_root
            for k, v in saved_env.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v

        # 9. A gate that queued long and failed fast is still run a second time (its own time decides, not the queue).
        calls9: list[int] = []
        real_exec = SA._exec_gate

        def fake_exec(*a, **k):
            calls9.append(1)
            if len(calls9) == 1:
                return {"ok": False, "rc": 1, "gate": "isabi-app/build/verify_x.mjs", "secs": 420.0, "waited_secs": 400.0,
                        "skipped": False, "stdout_lines": [], "stderr_lines": ["ERROR: release gate isabi-app/build/verify_x.mjs failed (exit 1, 420.0s) in sync_app.py!"]}
            return {"ok": True, "rc": 0, "gate": "isabi-app/build/verify_x.mjs", "secs": 20.0, "skipped": False,
                    "stdout_lines": ["OK: release gate isabi-app/build/verify_x.mjs (20.0s): ok"], "stderr_lines": []}
        SA._exec_gate = fake_exec
        try:
            r9 = SA._exec_gate_retrying("isabi-app", "build/verify_x.mjs", "node", 600, "--skip-release-gates")
        finally:
            SA._exec_gate = real_exec
        check(len(calls9) == 2 and r9.get("ok") and r9.get("flaky"), "9 420 s of which 400 s queued is a 20 s gate: it gets its second run",
              f"calls={len(calls9)} res={r9.get('ok')}")
        tel9: dict = {}
        obs9: dict = {}
        SA._record_gate_res(tel9, {"ok": True, "gate": "g", "secs": 100.0, "waited_secs": 70.0}, obs9)
        check(obs9.get("g") == 30.0 and tel9.get("gateSecs", {}).get("g") == 100.0 and tel9.get("gateQueuedSecs", {}).get("g") == 70.0,
              "9 slowest-first scheduling learns the gate's own time; the queue is reported beside it", f"{obs9} {tel9}")

        # 9b. Retried failed gate accumulates first_waited_secs and sets failedGateRetried / failedGateRetryPassed.
        calls9b: list[int] = []

        def fake_exec_9b(*a, **k):
            calls9b.append(1)
            return {
                "ok": False,
                "rc": 1,
                "gate": "isabi-app/build/verify_y.mjs",
                "secs": 50.0 if len(calls9b) == 1 else 60.0,
                "waited_secs": 35.0 if len(calls9b) == 1 else 25.0,
                "skipped": False,
                "stdout_lines": [],
                "stderr_lines": ["ERROR: release gate isabi-app/build/verify_y.mjs failed (exit 1) in sync_app.py!"],
            }

        SA._exec_gate = fake_exec_9b
        try:
            r9b = SA._exec_gate_retrying("isabi-app", "build/verify_y.mjs", "node", 600, "--skip-release-gates")
        finally:
            SA._exec_gate = real_exec
        tel9b: dict = {}
        SA._record_gate_res(tel9b, r9b)
        check(len(calls9b) == 2 and tel9b.get("failedGate") == "isabi-app/build/verify_y.mjs"
              and tel9b.get("failedGateRetried") is True and tel9b.get("failedGateRetryPassed") is False
              and tel9b.get("gateQueuedSecs", {}).get("isabi-app/build/verify_y.mjs") == 60.0,
              "9b retried failing gate keeps failedGateRetried=True, failedGateRetryPassed=False and sums both waits",
              f"{tel9b}")

        # 10. The data-only release runs its seed gates the same way.
        rdo = (BUILD / "release_data_only.py").read_text(encoding="utf-8")
        check("GC.run_gate_process([exe, rel], cwd=str(gate_cwd), env=env, timeout_s=gate_timeout_s())" in rdo and "timeout=gate_timeout_s()" not in rdo,
              "10 release_data_only.py runs its seed gates on the gate's own clock")
        sa_src = (BUILD / "sync_app.py").read_text(encoding="utf-8")
        check("GC.run_gate_process([exe, script, *args], cwd=roots[repo], env=run_env, timeout_s=timeout_s)" in sa_src
              and "if subprocess.run is _ORIG_SUBPROCESS_RUN:" in sa_src, "10 sync_app.py runs every real gate on the gate's own clock")

        # 11. End to end with the real browser slot of the isabi-app tree next door (skipped on a tree without the clock).
        app_src = Path(os.environ.get("ISABI_APP_SRC") or (BUILD.parent.parent / "isabi-app"))
        slot_mod = app_src / "build" / "_browser_slot.mjs"
        node = shutil.which("node")
        if not (node and slot_mod.is_file() and "ISABI_GATE_WAIT_DIR" in slot_mod.read_text(encoding="utf-8", errors="replace")):
            print("skip 11 the isabi-app tree next door has no gate clock in build/_browser_slot.mjs (or no node)")
        else:
            lock = tmp / "e2e" / "slot.lock"
            mod_url = slot_mod.resolve().as_uri()
            holder_js = tmp / "holder.mjs"
            holder_js.write_text(textwrap.dedent(f"""
                import {{ acquireBrowserSlot }} from {json.dumps(mod_url)};
                const s = await acquireBrowserSlot({{ lockFile: {json.dumps(str(lock))}, label: 'e2e-holder', priority: false, quiet: true, slotLog: false }});
                console.log('HELD');
                await new Promise(r => setTimeout(r, Number(process.env.HOLD_MS)));
                s.releaseSync();
            """), encoding="utf-8")
            gate_js = tmp / "gate_e2e.mjs"
            gate_js.write_text(textwrap.dedent(f"""
                import {{ acquireBrowserSlot }} from {json.dumps(mod_url)};
                const s = await acquireBrowserSlot({{ lockFile: {json.dumps(str(lock))}, label: 'e2e-gate', priority: false, quiet: true, slotLog: false, pollMs: 50 }});
                await new Promise(r => setTimeout(r, 300));
                s.releaseSync();
                console.log('PASSED: e2e gate waited ' + s.waitedMs + ' ms');
            """), encoding="utf-8")
            env11 = {k: v for k, v in base_env.items() if k not in ("ISABI_BROWSER_SLOT", "ISABI_BROWSER_SLOT_PRIORITY")}
            holder = subprocess.Popen([node, str(holder_js)], env={**env11, "HOLD_MS": "4500"}, stdout=subprocess.PIPE, text=True)
            try:
                first = holder.stdout.readline().strip() if holder.stdout else ""
                r11 = GC.run_gate_process([node, str(gate_js)], cwd=str(tmp), env=env11, timeout_s=3)
            finally:
                try:
                    holder.wait(timeout=30)
                except subprocess.TimeoutExpired:
                    GC.kill_tree(holder)
            check(first == "HELD" and not r11.timed_out and r11.returncode == 0 and r11.queued_s >= 3 and "PASSED" in r11.stdout,
                  "11 a node gate queued about 4.5 s behind a held browser slot passes a 3 s limit (real _browser_slot.mjs)",
                  f"first={first!r} timed_out={r11.timed_out} rc={r11.returncode} queued={r11.queued_s} out={r11.stdout[-200:]!r} err={r11.stderr[-300:]!r}")

        # 12. A whole step's limit is its own time too (owner 2026-12-08: a preflight --full sync step stopped at 6,000 s
        #     with no gate failed, after one gate queued 1,782 s): its gates' folders sit in the step's folder.
        d12 = tmp / "step12"
        (d12 / "g1").mkdir(parents=True)
        (d12 / "g2").mkdir()
        (d12 / "31.json").write_text(json.dumps({"v": 1, "pid": 31, "waits": [[0, 1000]]}), encoding="utf-8")
        (d12 / "g1" / "32.json").write_text(json.dumps({"v": 1, "pid": 32, "waits": [[2000, 5000]]}), encoding="utf-8")
        (d12 / "g2" / "33.json").write_text(json.dumps({"v": 1, "pid": 33, "waits": [[4000, 7000]]}), encoding="utf-8")
        flat12 = GC.WaitReader(str(d12), alive=lambda pid: True).queued_s(now_ms=10000)
        nest12 = GC.WaitReader(str(d12), alive=lambda pid: True, nested=True).queued_s(now_ms=10000)
        check(flat12 == 1.0 and nest12 == 6.0, "12 a step's reader reads its gates' folders too, overlaps once (a gate's reader: its own only)",
              f"flat={flat12} nested={nest12}")
        step_dir = tmp / "step12b"
        step_dir.mkdir()
        r12 = GC.run_gate_process([sys.executable, str(gate)], cwd=str(tmp),
                                  env={**base_env, GC.STEP_WAIT_DIR_ENV: str(step_dir), "QUEUE_S": "1", "WORK_S": "0.2"}, timeout_s=30)
        kept12 = [p for p in step_dir.iterdir() if p.is_dir()]
        check(r12.returncode == 0 and len(kept12) == 1 and any(kept12[0].glob("*.json")) and "STEP-DIR-SEEN" not in r12.stdout
              and abs(GC.WaitReader(str(step_dir), nested=True).queued_s() - r12.queued_s) < 0.5,
              "12 in a step, a gate's folder is made in the step's folder and kept for it; the gate never sees the step's folder",
              f"rc={r12.returncode} kept={kept12} out={r12.stdout[-120:]!r}")
        r12b = GC.run_gate_process([sys.executable, str(gate)], cwd=str(tmp),
                                   env={**base_env, GC.STEP_WAIT_DIR_ENV: str(tmp / "no-such-step"), "WORK_S": "0.1"}, timeout_s=30)
        check(r12b.returncode == 0 and not (tmp / "no-such-step").exists(), "12 a step folder that does not exist is ignored (the gate's own, removed after)")

        import release_batch as RB  # noqa: PLC0415
        sync_standin = tmp / "sync_standin.py"
        sync_standin.write_text(textwrap.dedent(f"""
            import os, sys
            sys.path.insert(0, {json.dumps(str(BUILD))})
            import _gate_clock as GC
            r = GC.run_gate_process([sys.executable, {json.dumps(str(gate))}], cwd=os.getcwd(), env=dict(os.environ), timeout_s=60)
            print("INNER rc=%s queued=%.1f" % (r.returncode, r.queued_s))
            sys.exit(r.returncode or 0)
        """), encoding="utf-8")
        saved_poll = RB.LEAD_POLL_S
        RB.LEAD_POLL_S = 0.25
        step_tmp = tmp / "step-tmp"
        step_tmp.mkdir()
        saved_tempdir12 = tempfile.tempdir
        saved_max12 = os.environ.get(GC.WAIT_MAX_ENV)
        os.environ.pop(GC.WAIT_MAX_ENV, None)
        tempfile.tempdir = str(step_tmp)   # the steps' wait folders go here, so this check sees only its own
        try:
            env12 = {k: v for k, v in base_env.items() if k != GC.STEP_WAIT_DIR_ENV}
            # 8 s limit, 10 s queued, 0.5 s of work: the two process start-ups fit well inside, even on a loaded PC
            u12 = {"step": "sync", "key": "sync", "argv": [sys.executable, str(sync_standin)], "cwd": tmp, "timeout": 8, "no_renew": True}
            log12 = tmp / "lead12.log"
            t12 = time.monotonic()
            rc12 = RB._lead_exec(u12, log12, {**env12, "QUEUE_S": "10", "WORK_S": "0.5"}, tmp)
            took12 = time.monotonic() - t12
            check(rc12 == 0 and took12 > 8.5 and "INNER rc=0" in log12.read_text(encoding="utf-8", errors="replace")
                  and "_queued_secs" not in u12,
                  "12 lead: a sync step whose gate queued 10 s passes an 8 s step limit (its queue is not counted twice as the step's)",
                  f"rc={rc12} took={took12:.1f} log={log12.read_text(encoding='utf-8', errors='replace')[-300:]!r}")
            u12b = dict(u12, timeout=2)
            rc12b = RB._lead_exec(u12b, log12, {**env12, "QUEUE_S": "0", "WORK_S": "30"}, tmp)
            check(rc12b == -9 and "over its limit of 2 s" in log12.read_text(encoding="utf-8", errors="replace"),
                  "12 lead: a sync step that works past its limit is still stopped there", f"rc={rc12b}")
            # the cap: a gate queued for good moves the step's limit on by ISABI_GATE_SLOT_WAIT_MAX_S at most
            os.environ[GC.WAIT_MAX_ENV] = "1"
            t12d = time.monotonic()
            rc12d = RB._lead_exec(dict(u12, timeout=2), log12, {**env12, "QUEUE_S": "1", "MODE": "queued-forever"}, tmp)
            took12d = time.monotonic() - t12d
            os.environ.pop(GC.WAIT_MAX_ENV, None)
            check(rc12d == -9 and took12d < 15 and "queued for the browser" in log12.read_text(encoding="utf-8", errors="replace"),
                  "12 lead: a sync step stuck in the queue still ends: its limit moves on by the cap at most",
                  f"rc={rc12d} took={took12d:.1f}")
            u12c = {"step": "main", "key": "main:desktop", "argv": [sys.executable, str(gate)], "cwd": tmp, "timeout": 8, "no_renew": True}
            rc12c = RB._lead_exec(u12c, log12, {**env12, "QUEUE_S": "10", "WORK_S": "0.5"}, tmp)
            check(rc12c == 0 and float(u12c.get("_queued_secs") or 0) >= 9.5,
                  "12 lead: a suite's time queued for the browser moves its step limit on as well", f"rc={rc12c} q={u12c.get('_queued_secs')}")
            left12 = [p.name for p in step_tmp.iterdir()]
            check(left12 == [], "12 lead: no step wait folder is left behind (the gates' folders inside it go with it)", f"{left12}")
        finally:
            RB.LEAD_POLL_S = saved_poll
            tempfile.tempdir = saved_tempdir12
            if saved_max12 is None:
                os.environ.pop(GC.WAIT_MAX_ENV, None)
            else:
                os.environ[GC.WAIT_MAX_ENV] = saved_max12

        # 13. The leader's sync mark lasts as long as its sync can: the heartbeat rolls untilMs on (each write within
        #     LEADER_SYNC_MAX_MS of now, which _browser_slot.mjs believes), up to the step's limit plus the queue cap.
        mark12 = tmp / "leader.mark"
        saved_mark = os.environ.get(RB.LEADER_SYNC_MARK_ENV)
        saved_beat = RB.LEADER_SYNC_HEARTBEAT_S
        os.environ[RB.LEADER_SYNC_MARK_ENV] = str(mark12)
        RB.LEADER_SYNC_HEARTBEAT_S = 0.2
        try:
            with RB._hold_leader_sync_mark(tmp, {"holder": "t", "lockId": "l"}, label="sync", timeout_s=60):
                u0 = int(json.loads(mark12.read_text(encoding="utf-8"))["untilMs"])
                time.sleep(1.2)
                doc13 = json.loads(mark12.read_text(encoding="utf-8"))
                now13 = time.time() * 1000
            gone13 = not mark12.exists()
            os.environ[GC.WAIT_MAX_ENV] = "0"   # no queue credit: the hard end is the first horizon, nothing rolls
            with RB._hold_leader_sync_mark(tmp, {"holder": "t", "lockId": "l"}, label="sync", timeout_s=60):
                v0 = int(json.loads(mark12.read_text(encoding="utf-8"))["untilMs"])
                time.sleep(1.2)
                v1 = int(json.loads(mark12.read_text(encoding="utf-8"))["untilMs"])
        finally:
            RB.LEADER_SYNC_HEARTBEAT_S = saved_beat
            os.environ.pop(GC.WAIT_MAX_ENV, None)
            if saved_max12 is not None:
                os.environ[GC.WAIT_MAX_ENV] = saved_max12
            if saved_mark is None:
                os.environ.pop(RB.LEADER_SYNC_MARK_ENV, None)
            else:
                os.environ[RB.LEADER_SYNC_MARK_ENV] = saved_mark
        u1 = int(doc13["untilMs"])
        check(u1 >= u0 + 800 and u1 - now13 <= RB.LEADER_SYNC_MAX_MS and gone13 and v1 == v0,
              "13 the leader's sync mark rolls on while the step runs, never further ahead than a slot believes, never past "
              "the step's limit plus the queue cap, and is gone after", f"u0={u0} u1={u1} ahead={u1 - now13:.0f} v0={v0} v1={v1}")

        # 13b. A rewrite Windows refuses (a reader holds the file) still counts as a beat, and leaves no temp file;
        #      a mark another leader wrote between our read and our rewrite is never replaced (nor removed at the end).
        real_write, real_read = RB._write_json_atomic_threadsafe, RB._read_json_file
        os.environ[RB.LEADER_SYNC_MARK_ENV] = str(mark12)
        RB.LEADER_SYNC_HEARTBEAT_S = 0.2
        try:
            with RB._hold_leader_sync_mark(tmp, {"holder": "t", "lockId": "l"}, label="sync", timeout_s=60):
                w0 = json.loads(mark12.read_text(encoding="utf-8"))["untilMs"]
                m0 = mark12.stat().st_mtime_ns

                def refused(path, doc):
                    t = path.with_name(f"{path.name}.tmp-{os.getpid()}-{threading.get_ident()}")
                    t.write_text("{}", encoding="utf-8")
                    raise PermissionError("the file is open in another process")

                RB._write_json_atomic_threadsafe = refused
                time.sleep(1.0)
                m1 = mark12.stat().st_mtime_ns
                w1 = json.loads(mark12.read_text(encoding="utf-8"))["untilMs"]
                tmps = [p.name for p in tmp.glob("leader.mark.tmp-*")]
                RB._write_json_atomic_threadsafe = real_write
            refused_ok = m1 > m0 and w1 == w0 and tmps == []
            foreign = {"token": "another-leader", "pid": os.getpid(), "atMs": int(time.time() * 1000),
                       "untilMs": int(time.time() * 1000) + 60_000}
            raced = {"n": 0}

            def read_then_race(path):
                doc = real_read(path)
                if path == mark12 and doc.get("token") and doc.get("token") != "another-leader" and raced["n"] == 0:
                    raced["n"] += 1
                    time.sleep(0.02)
                    mark12.write_text(json.dumps(foreign), encoding="utf-8")   # another leader writes right after our read
                return doc

            with RB._hold_leader_sync_mark(tmp, {"holder": "t", "lockId": "l"}, label="sync", timeout_s=60):
                RB._read_json_file = read_then_race
                time.sleep(1.0)
                RB._read_json_file = real_read
                tok_during = json.loads(mark12.read_text(encoding="utf-8")).get("token")
            tok_after = json.loads(mark12.read_text(encoding="utf-8")).get("token") if mark12.exists() else None
        finally:
            RB._write_json_atomic_threadsafe, RB._read_json_file = real_write, real_read
            RB.LEADER_SYNC_HEARTBEAT_S = saved_beat
            mark12.unlink(missing_ok=True)
            if saved_mark is None:
                os.environ.pop(RB.LEADER_SYNC_MARK_ENV, None)
            else:
                os.environ[RB.LEADER_SYNC_MARK_ENV] = saved_mark
        check(refused_ok, "13 a rewrite the OS refuses still counts as a beat (the mark's time moves), with no temp file left",
              f"m0={m0} m1={m1} w0={w0} w1={w1} tmps={tmps}")
        check(raced["n"] == 1 and tok_during == "another-leader" and tok_after == "another-leader",
              "13 a mark another leader wrote between our read and our rewrite is never replaced, nor removed when our step ends",
              f"raced={raced['n']} during={tok_during} after={tok_after}")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    print(f"\nverify_gate_clock: {PASS} passed, {FAIL} failed")
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
