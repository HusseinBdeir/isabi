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

Usage: python build/verify_sync_gate_retry.py
"""
from __future__ import annotations

import contextlib
import io
import os
import re
import subprocess
import sys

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
plan: list[object] = []          # per call: an exit code, or "timeout"
clock = {"now": 1000.0, "step": 1.0}


def fake_run(cmd, **kw):
    calls.append(str(cmd[-1]))
    clock["now"] += clock["step"]
    nxt = plan.pop(0) if plan else 0
    if nxt == "timeout":
        raise subprocess.TimeoutExpired(cmd, kw.get("timeout") or 0)
    rc = int(nxt)
    return subprocess.CompletedProcess(cmd, rc, stdout=("FAIL  3 something\n" if rc else "all: 5 passed, 0 failed\n"), stderr="")


def run_one(codes: list[object], *, step: float = 1.0, env: dict | None = None, fn=None, **kw):
    """Run one gate through sync_app with the given outcomes; returns (result or None, stopped, stdout, stderr, telemetry)."""
    calls.clear()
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
    check("first run: release gate " + GATE_ID + " failed (exit 1" in out, "1d the WARN quotes the first run", out[:300])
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
    check("pool.submit(_exec_gate_retrying," in src and "pool.submit(_exec_gate," not in src, "6a the parallel tiers run the retrying form")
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
finally:
    sa.subprocess.run, sa.time.monotonic = real_run, real_mono

print(f"verify_sync_gate_retry: {passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
