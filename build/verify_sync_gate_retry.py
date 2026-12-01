"""verify_sync_gate_retry.py - a release gate that fails is run once more before it stops the sync (owner 2026-12-01).

On 2026-12-01 one unsteady browser gate failed three sync runs in a row on three different checks; each failure threw
away the gates that had passed before it and minutes of the release lock, and the change last merged was left out for
it. sync_app.py now runs a failed gate a second time. Nothing real is run here: subprocess is replaced by a recorder.

  1. a gate that fails once and passes the second time lets the sync go on; a WARN line names it and quotes the first
     run; the telemetry lists it under "flakyGates"; no "ERROR: release gate ... failed" line is printed for it
  2. a gate that fails twice stops the sync (SystemExit) with the ERROR line release_batch.py reads
  3. a failed run longer than GATE_RETRY_MAX_FIRST_S, a timeout past that limit and a missing Node are not run again
  4. ISABI_GATE_RETRIES=0 switches the second run off
  5. the speed gate is never run a second time
  6. a gate in a parallel tier is run again too, and its second run is the one that counts
  7. the time of both runs is in the telemetry
  8. the WARN keeps the end of the first run's output, and nothing in it can be read as a failed gate
  9. the second run has its own time limit
 10. run through the pool: a gate that fails then passes lets run_release_gates finish and is listed as flaky; when
     gates fail for good, the others do not start second runs (the sync is stopping)

Usage: python build/verify_sync_gate_retry.py
"""
from __future__ import annotations

import contextlib
import io
import os
import re
import subprocess
import sys
import time

real_sleep = time.sleep

BUILD = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, BUILD)
import sync_app as sa  # noqa: E402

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


# What release_batch.py looks for in a sync log (its _RE_SYNC_GATE_FAIL): kept here so a reworded line is caught.
RE_BATCH_FAIL = re.compile(r"ERROR:\s+release gate\s+(isabi|isabi-app)/(build/[^\s:]+)\s+failed")

GATE = ("isabi", "build/verify_sync_gate_retry.py", "python")   # any script that exists; it is never really run
GATE_ID = f"{GATE[0]}/{GATE[1]}"
calls: list[str] = []
timeouts: list[object] = []
plan: list[object] = []          # per call: an exit code, or "timeout"
per_script: dict[str, list[int]] = {}   # the pool tests: outcomes by script name (the last one repeats)
naps: dict[str, list[float]] = {}       # the pool tests: real seconds each run of a script takes (the last one repeats)
clock = {"now": 1000.0, "step": 1.0}
FAIL_OUT = "ok    1 first\nFAIL  3 something\nERROR: release gate isabi-app/build/verify_other.mjs failed (exit 1) quoted by a gate\nsummary: 4/5 passed, 1 failed\n"


def fake_run(cmd, **kw):
    name = os.path.basename(str(cmd[-1]))
    calls.append(name)
    timeouts.append(kw.get("timeout"))
    clock["now"] += clock["step"]
    if name in naps:
        seq_n = naps[name]
        real_sleep(seq_n.pop(0) if len(seq_n) > 1 else seq_n[0])
    if name in per_script:
        seq = per_script[name]
        nxt = seq.pop(0) if len(seq) > 1 else seq[0]
    else:
        nxt = plan.pop(0) if plan else 0
    if nxt == "timeout":
        raise subprocess.TimeoutExpired(cmd, kw.get("timeout") or 0)
    rc = int(nxt)
    return subprocess.CompletedProcess(cmd, rc, stdout=(FAIL_OUT if rc else "all: 5 passed, 0 failed\n"), stderr="")


def run_one(codes: list[object], *, step: float = 1.0, env: dict | None = None, fn=None, **kw):
    """Run one gate through sync_app with the given outcomes; returns (result or None, stopped, stdout, stderr, telemetry)."""
    calls.clear()
    timeouts.clear()
    per_script.clear()
    naps.clear()
    plan[:] = list(codes)
    clock["step"] = step
    tel: dict = {"syncTiers": {}, "gateSecs": {}}
    out, err = io.StringIO(), io.StringIO()
    old_env = {k: os.environ.get(k) for k in (env or {})}
    os.environ.update(env or {})
    res, stopped = None, False
    try:
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            try:
                res = (fn or sa._run_gate)(*GATE, 600, "--skip-release-gates", telemetry=tel, **kw)
            except SystemExit:
                stopped = True
    finally:
        for k, v in old_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
    return res, stopped, out.getvalue(), err.getvalue(), tel


real_run, real_mono = sa.subprocess.run, sa.time.monotonic
sa.subprocess.run = fake_run
sa.time.monotonic = lambda: clock["now"]
os.environ.pop(sa.GATE_RETRY_ENV, None)
try:
    # 1. fails once, passes the second time
    res, stopped, out, err, tel = run_one([1, 0])
    check(not stopped and res is not None and res.get("ok") is True, "1a a gate that passes its second run lets the sync go on")
    check(len(calls) == 2, "1b it was run twice", str(len(calls)))
    check("WARN: release gate " + GATE_ID + " failed once and passed when run again" in out, "1c a WARN line names the gate", out[:200])
    check("  | release gate " + GATE_ID + " failed (exit 1" in out, "1d the WARN quotes the first run", out[:300])
    check(not RE_BATCH_FAIL.search(out + err), "1e nothing release_batch.py would read as a failed gate", (out + err)[:300])
    check(tel.get("flakyGates") == [GATE_ID], "1f the telemetry lists it under flakyGates", str(tel.get("flakyGates")))
    check("failedGate" not in tel, "1g and not as the failed gate", str(tel.get("failedGate")))

    # 2. fails twice
    res, stopped, out, err, tel = run_one([1, 1])
    check(stopped and len(calls) == 2, "2a a gate that fails twice stops the sync after two runs", f"stopped={stopped} calls={len(calls)}")
    m = RE_BATCH_FAIL.search(err)
    check(bool(m) and f"{m.group(1)}/{m.group(2)}" == GATE_ID, "2b with the ERROR line release_batch.py reads", err[:200])
    check(len(RE_BATCH_FAIL.findall(err)) == 1, "2c that line appears once", str(len(RE_BATCH_FAIL.findall(err))))
    check("second run of " + GATE_ID in err, "2d the output says it was the second run", err[-300:])
    check(tel.get("failedGate") == GATE_ID and not tel.get("flakyGates"), "2e telemetry: the failed gate, no flaky mark", str(tel))

    # 3. not run again: a long failed run, a long timeout, a missing Node
    res, stopped, out, err, tel = run_one([1, 0], step=float(sa.GATE_RETRY_MAX_FIRST_S) + 5.0)
    check(stopped and len(calls) == 1, "3a a failed run longer than the limit is not run again", f"stopped={stopped} calls={len(calls)}")
    res, stopped, out, err, tel = run_one(["timeout", 0], step=float(sa.GATE_RETRY_MAX_FIRST_S) + 5.0)
    check(stopped and len(calls) == 1 and "did not finish within" in err, "3b a timeout past the limit is not run again", f"calls={len(calls)}")
    res, stopped, out, err, tel = run_one(["timeout", 0], step=2.0)
    check(not stopped and len(calls) == 2, "3c a quick timeout (a test limit) is run again", f"stopped={stopped} calls={len(calls)}")
    real_node = sa._node_runtime
    sa._node_runtime = lambda: None
    try:
        calls.clear()
        r = sa._exec_gate_retrying("isabi", "build/verify_sync_gate_retry.py", "node", 600, "--skip-release-gates")
        check(r.get("ok") is False and r.get("no_retry") is True and not calls and not r.get("retried"),
              "3d a missing Node is reported once, nothing is run", str({k: r.get(k) for k in ("ok", "no_retry", "retried")}))
    finally:
        sa._node_runtime = real_node

    # 4. switched off
    res, stopped, out, err, tel = run_one([1, 0], env={sa.GATE_RETRY_ENV: "0"})
    check(stopped and len(calls) == 1, "4a ISABI_GATE_RETRIES=0 switches the second run off", f"stopped={stopped} calls={len(calls)}")
    res, stopped, out, err, tel = run_one([1, 1, 0], env={sa.GATE_RETRY_ENV: "9"})
    check(stopped and len(calls) == 2, "4b never more than one second run", f"stopped={stopped} calls={len(calls)}")
    res, stopped, out, err, tel = run_one([1, 0], env={sa.GATE_RETRY_ENV: "abc"})
    check(not stopped and len(calls) == 2, "4c an unreadable value means the default (one second run)", f"calls={len(calls)}")

    # 5. the speed gate
    res, stopped, out, err, tel = run_one([1, 0], retry=False)
    check(stopped and len(calls) == 1, "5a _run_gate(retry=False) runs once", f"stopped={stopped} calls={len(calls)}")
    import inspect
    check("retry=False" in inspect.getsource(sa.run_speed_gate), "5b run_speed_gate asks for no second run")

    # 6. a parallel tier: the pool runs the retrying form
    src = inspect.getsource(sa.run_release_gates)
    check("pool.submit(_exec_gate_retrying," in src and "pool.submit(_exec_gate," not in src and "tier_stop" in src,
          "6a the parallel tiers run the retrying form, with the tier's stop mark")
    calls.clear()
    plan[:] = [1, 0]
    clock["step"] = 1.0
    r = sa._exec_gate_retrying(*GATE, 600, "--skip-release-gates", False, None)
    check(r.get("ok") is True and r.get("retried") is True and r.get("flaky") is True and len(calls) == 2,
          "6b called as the pool calls it: second run counts", str({k: r.get(k) for k in ("ok", "retried", "flaky")}))

    # 7. both runs are in the telemetry time
    res, stopped, out, err, tel = run_one([1, 0], step=7.0)
    secs = (tel.get("gateSecs") or {}).get(GATE_ID)
    check(secs == 14.0, "7a the time of both runs is recorded", str(secs))
    res, stopped, out, err, tel = run_one([0], step=7.0)
    check((tel.get("gateSecs") or {}).get(GATE_ID) == 7.0 and len(calls) == 1 and "WARN" not in out, "7b a gate that passes is run once, no WARN")

    # 8. what the WARN keeps of the first run
    res, stopped, out, err, tel = run_one([1, 0])
    check("  | FAIL  3 something" in out and "  | summary: 4/5 passed, 1 failed" in out, "8a the WARN keeps the end of the first run's output", out[:500])
    check("error: release gate isabi-app/build/verify_other.mjs failed" in out and "ERROR:" not in out,
          "8b an ERROR line the gate itself printed is quoted lower-case", out[:500])
    check(not RE_BATCH_FAIL.search(out + err), "8c so nothing of a gate that went on to pass reads as a failed gate")
    res, stopped, out, err, tel = run_one([1, 1])
    check(len(RE_BATCH_FAIL.findall(out)) == 0 and RE_BATCH_FAIL.search(err).group(2) == GATE[1],
          "8d a gate that fails twice is still named, and first, in what release_batch.py reads", err[:200])

    # 9. the second run's own limit
    res, stopped, out, err, tel = run_one([1, 0], step=10.0)
    check(timeouts[:2] == [600, sa.GATE_RETRY_MIN_SECOND_S], "9a second run: at least GATE_RETRY_MIN_SECOND_S", str(timeouts[:2]))
    calls.clear(); timeouts.clear(); per_script.clear(); plan[:] = [1, 0]; clock["step"] = 250.0
    sa._exec_gate_retrying(*GATE, 1800, "--skip-release-gates")
    check(timeouts[:2] == [1800, 750], "9b three times the first run when that is longer", str(timeouts[:2]))
    calls.clear(); timeouts.clear(); plan[:] = [1, 0]; clock["step"] = 250.0
    sa._exec_gate_retrying(*GATE, 700, "--skip-release-gates")
    check(timeouts[:2] == [700, 700], "9c never more than the gate's own limit", str(timeouts[:2]))
    # A browser gate first queues for the PC's one browser slot, and that wait counts: its second run keeps the whole
    # limit, or a second run cut short behind another session's suite would end as a timeout that names no failed gate.
    real_node9 = sa._node_runtime
    sa._node_runtime = lambda: (sys.executable, dict(os.environ))
    try:
        calls.clear(); timeouts.clear(); plan[:] = [1, 0]; clock["step"] = 30.0
        sa._exec_gate_retrying("isabi", "build/verify_sync_gate_retry.py", "node", 1800, "--skip-release-gates")
        check(timeouts[:2] == [1800, 1800], "9d a browser gate's second run keeps the whole limit", str(timeouts[:2]))
    finally:
        sa._node_runtime = real_node9

    # 10. through the pool, as a sync runs its "unit" tier
    POOL = [("isabi", "build/verify_sync_gate_retry.py", "python"), ("isabi", "build/verify_speed_gate_wiring.py", "python"),
            ("isabi", "build/verify_version_claims.py", "python")]
    names = [os.path.basename(g[1]) for g in POOL]
    saved = (sa.RELEASE_GATES, sa._gate_tier, sa.sync_gate_jobs, sa.load_gate_timing_hints, sa.save_gate_timing_hints)
    sa.RELEASE_GATES = list(POOL)
    sa._gate_tier = lambda repo, rel: "unit"
    sa.sync_gate_jobs = lambda: 3
    sa.load_gate_timing_hints = lambda: {}
    sa.save_gate_timing_hints = lambda observed: None

    def run_pool(outcomes: dict[str, list[int]]):
        calls.clear(); timeouts.clear(); plan[:] = []; clock["step"] = 1.0
        per_script.clear(); per_script.update({k: list(v) for k, v in outcomes.items()})
        tel: dict = {"syncTiers": {}, "gateSecs": {}}
        out, err = io.StringIO(), io.StringIO()
        stopped = False
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            try:
                sa.run_release_gates(telemetry=tel)
            except SystemExit:
                stopped = True
        return stopped, out.getvalue(), err.getvalue(), tel

    try:
        stopped, out, err, tel = run_pool({names[0]: [0], names[1]: [1, 0], names[2]: [0]})
        check(not stopped and sorted(calls) == sorted(names + [names[1]]), "10a pool: a gate that fails then passes lets the tier finish",
              f"stopped={stopped} calls={calls}")
        check(tel.get("flakyGates") == ["isabi/" + POOL[1][1]] and "failedGate" not in tel, "10b and is listed as flaky, not failed", str(tel))
        check("WARN: release gate isabi/" + POOL[1][1] in out and not RE_BATCH_FAIL.search(out + err), "10c its WARN is printed, no failed-gate line")
        stopped, out, err, tel = run_pool({n: [1] for n in names})
        check(stopped and len(calls) <= len(names) + 1, "10d pool: gates failing for good start one second run between them",
              f"stopped={stopped} calls={len(calls)}")
        check(len(RE_BATCH_FAIL.findall(err)) >= 1, "10e and the sync stops with a failed-gate line", err[:200])
        stopped, out, err, tel = run_pool({names[0]: [1], names[1]: [0], names[2]: [0]})
        check(stopped and calls.count(names[0]) == 2 and tel.get("failedGate") == "isabi/" + POOL[0][1],
              "10f pool: one gate failing twice stops the sync and is the failed gate", f"calls={calls} tel={tel.get('failedGate')}")
        # X fails twice (its second run takes a while); Y fails once meanwhile and is held back from its second run.
        # The gate named, in the telemetry and in the line release_batch.py reads, is X: Y might have passed.
        X, Y = names[0], names[1]
        naps.clear()
        per_script.clear()
        calls.clear(); timeouts.clear(); plan[:] = []; clock["step"] = 1.0
        per_script.update({X: [1], Y: [1], names[2]: [0]})
        naps.update({X: [0.0, 0.6], Y: [0.2], names[2]: [0.0]})
        tel_xy: dict = {"syncTiers": {}, "gateSecs": {}}
        out_xy, err_xy = io.StringIO(), io.StringIO()
        stopped_xy = False
        with contextlib.redirect_stdout(out_xy), contextlib.redirect_stderr(err_xy):
            try:
                sa.run_release_gates(telemetry=tel_xy)
            except SystemExit:
                stopped_xy = True
        naps.clear()
        named = [f"{m[0]}/{m[1]}" for m in RE_BATCH_FAIL.findall(err_xy.getvalue())]
        check(stopped_xy and calls.count(X) == 2 and calls.count(Y) == 1, "10g pool: the gate held back is not run again",
              f"calls={calls}")
        check(tel_xy.get("failedGate") == "isabi/" + POOL[0][1] and named == ["isabi/" + POOL[0][1]],
              "10h and the gate named is the one that failed twice, alone in the log", f"tel={tel_xy.get('failedGate')} named={named}")
        r_hb = None
        ev = sa.threading.Event(); ev.set()
        calls.clear(); plan[:] = [1]; per_script.clear()
        r_hb = sa._exec_gate_retrying(*GATE, 600, "--skip-release-gates", False, None, ev)
        check(r_hb.get("stopped_early") is True and len(calls) == 1 and any("was not run a second time" in x for x in r_hb.get("stderr_lines") or []),
              "10i a gate held back says so in its output", str(r_hb.get("stderr_lines"))[-200:])
    finally:
        sa.RELEASE_GATES, sa._gate_tier, sa.sync_gate_jobs, sa.load_gate_timing_hints, sa.save_gate_timing_hints = saved
finally:
    sa.subprocess.run, sa.time.monotonic = real_run, real_mono

print(f"verify_sync_gate_retry: {passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
