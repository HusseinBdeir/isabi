"""verify_speed_gate_wiring.py - the screen speed gate runs on every Command Center sync (owner 2026-11-20).

v19.6.384 shipped Sales and Fleet at twice the 150 ms screen budget and stayed live two days, because the speed gate
(isabi-app build/verify_speed_budget.mjs) was not part of a release. sync_app.py now runs it after RELEASE_GATES.
This gate keeps that wiring in place. Nothing is run: subprocess is replaced by a recorder.

  1. sync_app.SPEED_GATE names isabi-app build/verify_speed_budget.mjs (node) with its own timeout of 30 min or more
  2. it is not in RELEASE_GATES (its 600 s limit is too short for a full run on a loaded PC)
  3. --skip-release-gates still runs it; --skip-speed-gate "<reason>" skips it and prints the reason; a blank reason
     is refused
  4. a failing speed gate stops the sync (SystemExit), with the gate's own output
  4b. a release gate has 600 s; ISABI_GATE_TIMEOUT_S (set by release_batch.py lead) allows longer, because a
      browser gate first queues for the PC's one browser slot
  5. sync_command_app runs it after the RELEASE_GATES and before any file is copied
  9. the split (owner 2026-12-01): a release runs the gate's checks only (--checks-only, no stopwatch under the
     release lock); the other gates get no extra argument; the isabi-app gate beside this tree knows the flag
  9b. per-release timing retired (2026-12-18): a tier plan, even one an older release_tiers.py wrote with the timed
     --fast-verify, still runs --checks-only, and the sync says nothing is timed

Usage: python build/verify_speed_gate_wiring.py
"""
from __future__ import annotations

import contextlib
import io
import inspect
import json
import os
import subprocess
import sys
import tempfile
import threading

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


calls: list[dict] = []
next_rc = {"value": 0}
fake_stdout_pass = "PASSED: test\n"


def fake_run(cmd, **kw):
    calls.append({"cmd": [str(c) for c in cmd], "timeout": kw.get("timeout"), "cwd": kw.get("cwd")})
    return subprocess.CompletedProcess(cmd, next_rc["value"], stdout="FAILED: 7/8 correctness checks\n" if next_rc["value"] else fake_stdout_pass, stderr="")


def speed_calls() -> list[dict]:
    return [c for c in calls if any(x.replace("\\", "/").endswith("build/verify_speed_budget.mjs") for x in c["cmd"])]


# 1, 2
repo, rel, interp = sa.SPEED_GATE
check((repo, rel, interp) == ("isabi-app", "build/verify_speed_budget.mjs", "node"), "1 SPEED_GATE is isabi-app build/verify_speed_budget.mjs run with node", repr(sa.SPEED_GATE))
check(sa.SPEED_GATE_TIMEOUT_S >= 1800, f"1 the speed gate has its own timeout of 30 min or more ({sa.SPEED_GATE_TIMEOUT_S} s)")
check(all(g[1] != rel for g in sa.RELEASE_GATES), "2 the speed gate is not in RELEASE_GATES (600 s each)")

orig = {"run": sa.subprocess.run, "node": sa._node_runtime, "src": sa.APP_SRC_ROOT}
with tempfile.TemporaryDirectory() as td:
    os.makedirs(os.path.join(td, "build"))
    open(os.path.join(td, "build", "verify_speed_budget.mjs"), "w").close()
    for g in sa.RELEASE_GATES:
        if g[0] == "isabi-app":
            open(os.path.join(td, *g[1].split("/")), "w").close()
    try:
        sa.subprocess.run = fake_run
        sa._node_runtime = lambda: ("node", dict(os.environ))
        sa.APP_SRC_ROOT = td

        # 3. --skip-release-gates skips RELEASE_GATES, never the speed gate
        calls.clear()
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            sa.run_release_gates(skip_release_gates=True)
            sa.run_speed_gate(skip_reason="")
        sp = speed_calls()
        check(len(sp) == 1 and len(calls) == 1, "3 --skip-release-gates: the speed gate still runs, alone", f"{len(calls)} calls, {len(sp)} speed")
        check(bool(sp) and sp[0]["timeout"] == sa.SPEED_GATE_TIMEOUT_S, "3 the speed gate runs with its own timeout", str(sp[0]["timeout"] if sp else None))
        check(bool(sp) and os.path.normcase(sp[0]["cwd"] or "") == os.path.normcase(td), "3 the speed gate runs in the isabi-app tree being synced")

        calls.clear()
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            sa.run_speed_gate(skip_reason="passed by hand at 14:05")
        check(not speed_calls() and "passed by hand at 14:05" in out.getvalue() and "SKIPPED" in out.getvalue(),
              "3 --skip-speed-gate with a reason skips it and prints the reason", out.getvalue().strip())

        for argv, want_ok in ((["--dry", "--skip-speed-gate", "ran by hand"], True), (["--dry", "--skip-speed-gate", "  "], False), (["--dry", "--skip-speed-gate", ""], False)):
            err = io.StringIO()
            ok = True
            with contextlib.redirect_stderr(err):
                try:
                    a = sa.parse_cli_args(argv)
                    ok = a.skip_speed_gate == "ran by hand"
                except SystemExit:
                    ok = False
            check(ok == want_ok, f"3 {' '.join(repr(x) for x in argv[1:])} is {'accepted' if want_ok else 'refused (a reason is required)'}", err.getvalue().strip()[-160:])
        a = sa.parse_cli_args(["--dry", "--skip-release-gates"])
        check(not a.skip_speed_gate, "3 --skip-release-gates alone does not set a speed-gate skip")

        # 3b. a passing run with warnings shows the leader which screens were over the budget
        calls.clear()
        fake_stdout_pass = ("Fails (0):\n\nWarnings, not failed (2):\n  screen wtc / raw (repeat visit): this build 203 ms, baseline 199 ms\n"
                            "  screen wtc / reg_regions (repeat visit): this build 172 ms\n\nPASSED: 10/10 correctness checks\n")
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            sa.run_speed_gate(skip_reason="")
        txt = out.getvalue()
        check("Warnings, not failed (2)" in txt and "wtc / raw" in txt and "wtc / reg_regions" in txt and "PASSED: 10/10" in txt,
              "3 a pass with warnings prints the warned screens for the leader", txt.strip()[-300:])
        fake_stdout_pass = "PASSED: test\n"

        # 4. a failing speed gate stops the sync with its output
        calls.clear()
        next_rc["value"] = 1
        err = io.StringIO()
        stopped = False
        with contextlib.redirect_stderr(err), contextlib.redirect_stdout(io.StringIO()):
            try:
                sa.run_speed_gate(skip_reason="")
            except SystemExit as ex:
                stopped = ex.code not in (0, None)
        check(stopped and "FAILED: 7/8 correctness checks" in err.getvalue(), "4 a failing speed gate stops the sync and shows its output", err.getvalue().strip()[-200:])
        next_rc["value"] = 0
    finally:
        sa.subprocess.run = orig["run"]
        sa._node_runtime = orig["node"]
        sa.APP_SRC_ROOT = orig["src"]

# 4b. the per-gate limit: 600 s, longer only when ISABI_GATE_TIMEOUT_S asks (a browser gate queues for the browser slot)
saved_limit = os.environ.pop(sa.GATE_TIMEOUT_ENV, None)
try:
    check(sa.gate_timeout_s() == sa.GATE_TIMEOUT_S == 600, "4b a release gate has 600 s by default")
    seen = {}
    for raw in ("1800", "60", "few", "", "-5", "999999", " 900 "):
        os.environ[sa.GATE_TIMEOUT_ENV] = raw
        seen[raw] = sa.gate_timeout_s()
    check(seen == {"1800": 1800, "60": 600, "few": 600, "": 600, "-5": 600, "999999": sa.GATE_TIMEOUT_MAX_S, " 900 ": 900},
          "4b ISABI_GATE_TIMEOUT_S raises the limit, never below 600 s, at most an hour; anything else is ignored", repr(seen))
    os.environ[sa.GATE_TIMEOUT_ENV] = "1500"
    with tempfile.TemporaryDirectory() as td:
        os.makedirs(os.path.join(td, "build"))
        open(os.path.join(td, "build", "verify_speed_budget.mjs"), "w").close()
        for g in sa.RELEASE_GATES:
            if g[0] == "isabi-app":
                os.makedirs(os.path.dirname(os.path.join(td, *g[1].split("/"))), exist_ok=True)
                open(os.path.join(td, *g[1].split("/")), "w").close()
        try:
            sa.subprocess.run = fake_run
            sa._node_runtime = lambda: ("node", dict(os.environ))
            sa.APP_SRC_ROOT = td
            calls.clear()
            with contextlib.redirect_stdout(io.StringIO()):
                sa.run_release_gates()
                sa.run_speed_gate(skip_reason="")
            rel_calls = [c for c in calls if c not in speed_calls()]
            check(len(rel_calls) > 10 and all(c["timeout"] == 1500 for c in rel_calls),
                  "4b every release gate of the sync runs with the raised limit", repr(sorted({c["timeout"] for c in rel_calls})))
            check(len(speed_calls()) == 1 and speed_calls()[0]["timeout"] == sa.SPEED_GATE_TIMEOUT_S,
                  "4b the speed gate keeps its own limit")

            def slow_run(cmd, **kw):
                raise subprocess.TimeoutExpired(cmd, kw.get("timeout"))

            sa.subprocess.run = slow_run
            err = io.StringIO()
            stopped = False
            with contextlib.redirect_stderr(err), contextlib.redirect_stdout(io.StringIO()):
                try:
                    sa._run_gate(*sa.SPEED_GATE, 1500, "--skip-release-gates")
                except SystemExit as ex:
                    stopped = ex.code not in (0, None)
            check(stopped and "did not finish within 1500 s" in err.getvalue() and sa.GATE_TIMEOUT_ENV in err.getvalue()
                  and "browser slot is not counted" in err.getvalue(),
                  "4b a browser gate stopped at its limit says its queue for the browser slot was not counted (2026-12-08), "
                  "and how to allow longer", err.getvalue().strip()[-200:])
        finally:
            sa.subprocess.run = orig["run"]
            sa._node_runtime = orig["node"]
            sa.APP_SRC_ROOT = orig["src"]
finally:
    if saved_limit is None:
        os.environ.pop(sa.GATE_TIMEOUT_ENV, None)
    else:
        os.environ[sa.GATE_TIMEOUT_ENV] = saved_limit

# 5. order inside sync_command_app
src = inspect.getsource(sa.sync_command_app)
i_rel, i_speed, i_copy = src.find("run_release_gates("), src.find("run_speed_gate("), src.find("os.makedirs(APP_OUT")
check(0 <= i_rel < i_speed < i_copy, "5 sync_command_app runs RELEASE_GATES, then the speed gate, then copies files", f"{i_rel} {i_speed} {i_copy}")
check("skip_speed_gate=args.skip_speed_gate" in inspect.getsource(sa.main), "5 main passes --skip-speed-gate through to sync_command_app")

# 6. assemble.py forwards --skip-speed-gate to sync_command_app
import assemble as asm  # noqa: E402
for argv, want_ok in ((["--dry", "--skip-speed-gate", "ran by hand"], True), (["--dry", "--skip-speed-gate", "   "], False), (["--dry", "--skip-app-sync", "--skip-speed-gate", "x"], False)):
    err = io.StringIO()
    ok = True
    with contextlib.redirect_stderr(err):
        try:
            a = asm.parse_cli_args(argv)
            ok = a.skip_speed_gate == "ran by hand"
        except SystemExit:
            ok = False
    check(ok == want_ok, f"6 assemble.py {' '.join(repr(x) for x in argv)} is {'accepted' if want_ok else 'refused'}", err.getvalue().strip()[-160:])
asm_main_src = inspect.getsource(asm.main)
check("skip_speed_gate=args.skip_speed_gate" in asm_main_src, "6 assemble.main forwards --skip-speed-gate to sync_command_app")

# 7. Parallel gate scheduler honors ISABI_SYNC_JOBS, tier classification, and fail-fast stderr
saved_jobs = os.environ.get(sa.SYNC_JOBS_ENV)
try:
    dflt_jobs = max(1, min(6, os.cpu_count() or 4))
    jobs_seen = {}
    for raw in ("4", "1", "0", "99", "abc", ""):
        os.environ[sa.SYNC_JOBS_ENV] = raw
        jobs_seen[raw] = sa.sync_gate_jobs()
    check(
        jobs_seen == {"4": 4, "1": 1, "0": dflt_jobs, "99": sa.SYNC_JOBS_MAX, "abc": dflt_jobs, "": dflt_jobs},
        "7 ISABI_SYNC_JOBS clamps cleanly between 1 and SYNC_JOBS_MAX and ignores invalid input",
        repr(jobs_seen),
    )
    os.environ[sa.SYNC_JOBS_ENV] = "2"
    with tempfile.TemporaryDirectory() as td_par:
        os.makedirs(os.path.join(td_par, "build"))
        with open(os.path.join(td_par, "build", "t_unit.py"), "w", encoding="utf-8") as fh:
            fh.write("print('ok')\n")
        with open(os.path.join(td_par, "build", "t_light.mjs"), "w", encoding="utf-8") as fh:
            fh.write("const args = ['--headless'];\n")
        with open(os.path.join(td_par, "build", "t_slot.mjs"), "w", encoding="utf-8") as fh:
            fh.write("await acquireBrowserSlot();\n")
        for g in sa.RELEASE_GATES:
            if g[0] == "isabi-app":
                os.makedirs(os.path.dirname(os.path.join(td_par, *g[1].split("/"))), exist_ok=True)
                open(os.path.join(td_par, *g[1].split("/")), "w").close()
        orig_gates = list(sa.RELEASE_GATES)
        fail_target = [g for g in orig_gates if g[0] == "isabi-app"][1][1]

        def fail_one_run(cmd, **kw):
            if fail_target in " ".join(str(x) for x in cmd).replace("\\", "/"):
                return subprocess.CompletedProcess(cmd, 1, "", "boom from parallel gate\n")
            return subprocess.CompletedProcess(cmd, 0, "", "")

        sa.RELEASE_GATES[:] = [g for g in orig_gates if g[0] == "isabi-app"][:3]
        sa.subprocess.run = fail_one_run
        sa._node_runtime = lambda: ("node", dict(os.environ))
        sa.APP_SRC_ROOT = td_par
        p_err = io.StringIO()
        p_out = io.StringIO()
        p_stopped = False
        try:
            check(
                sa._gate_tier("isabi-app", "build/t_unit.py") == "unit"
                and sa._gate_tier("isabi-app", "build/t_light.mjs") == "light_browser"
                and sa._gate_tier("isabi-app", "build/t_slot.mjs") == "slot",
                "7 _gate_tier classifies unit, light_browser, and slot scripts",
            )
            with contextlib.redirect_stderr(p_err), contextlib.redirect_stdout(p_out):
                try:
                    sa.run_release_gates()
                except SystemExit as ex:
                    p_stopped = ex.code not in (0, None)
            check(
                p_stopped and "boom from parallel gate" in p_err.getvalue(),
                "7 parallel run_release_gates fails fast with failing gate stderr",
                p_err.getvalue().strip()[-160:],
            )

            # Tier concurrency caps: light_browser scales 4 (>=7.5 GiB) / 3 (4.5..<7.5 GiB) for leader,
            # 2 for non-leader when leader idle, 1 when leader active / quiet / <4.5 GiB RAM; slot <= browser_lanes(jobs).
            seen_workers = []
            real_tpe = sa.concurrent.futures.ThreadPoolExecutor

            class RecordingPool(real_tpe):
                def __init__(self, max_workers=None, *a, **kw):
                    seen_workers.append(max_workers)
                    super().__init__(max_workers=max_workers, *a, **kw)

            os.environ[sa.SYNC_JOBS_ENV] = "6"
            saved_lanes = os.environ.pop(sa.BL.BROWSER_LANES_ENV, None)
            saved_gt = os.environ.pop(sa.GATE_TIMEOUT_ENV, None)
            saved_bat = os.environ.get(sa.BL.BATTERY_ENV)
            saved_quiet = os.environ.get(sa.BL.QUIET_HOST_ENV)
            saved_ram = os.environ.get(sa.BL.FREE_RAM_MB_ENV)
            saved_prio = os.environ.get("ISABI_BROWSER_SLOT_PRIORITY")
            saved_ldr_act = os.environ.get(sa.BL.LEADER_ACTIVE_ENV)
            saved_light_max = os.environ.get(sa.BL.LIGHT_SUITES_MAX_ENV)
            os.environ[sa.BL.BATTERY_ENV] = "0"
            os.environ[sa.BL.QUIET_HOST_ENV] = "0"
            os.environ[sa.BL.FREE_RAM_MB_ENV] = "16384"
            os.environ.pop(sa.BL.LEADER_ACTIVE_ENV, None)
            os.environ.pop(sa.BL.LIGHT_SUITES_MAX_ENV, None)
            sa.RELEASE_GATES[:] = [
                ("isabi-app", "build/t_unit.py", "python"),
                ("isabi-app", "build/t_unit.py", "python"),
                ("isabi-app", "build/t_light.mjs", "node"),
                ("isabi-app", "build/t_light.mjs", "node"),
                ("isabi-app", "build/t_light.mjs", "node"),
                ("isabi-app", "build/t_light.mjs", "node"),
                ("isabi-app", "build/t_slot.mjs", "node"),
                ("isabi-app", "build/t_slot.mjs", "node"),
            ]
            seen_envs = []
            sa.subprocess.run = lambda cmd, **kw: (seen_envs.append((cmd, dict(kw.get("env") or {}))), subprocess.CompletedProcess(cmd, 0, "ok\n", ""))[1]
            sa.concurrent.futures.ThreadPoolExecutor = RecordingPool
            # A parent sync can supply its own wait. Exercise the default and explicit override separately.
            wait_key = "ISABI_LIGHT_SUITES_WAIT_MS"
            saved_wait = os.environ.pop(wait_key, None)
            try:
                with contextlib.redirect_stdout(io.StringIO()):
                    sa.run_release_gates()
                leader_16g_workers = list(seen_workers)
                os.environ[sa.BL.FREE_RAM_MB_ENV] = "5600"
                seen_workers.clear()
                with contextlib.redirect_stdout(io.StringIO()):
                    sa.run_release_gates()
                leader_5g_workers = list(seen_workers)
                os.environ[sa.BL.FREE_RAM_MB_ENV] = "16384"
                os.environ[sa.BL.BROWSER_LANES_ENV] = "1"
                seen_workers.clear()
                with contextlib.redirect_stdout(io.StringIO()):
                    sa.run_release_gates()
                lanes_1_workers = list(seen_workers)
                os.environ.pop(sa.BL.BROWSER_LANES_ENV, None)
                os.environ["ISABI_BROWSER_SLOT_PRIORITY"] = "off"
                os.environ[sa.BL.LEADER_ACTIVE_ENV] = "0"
                os.environ[sa.BL.FREE_RAM_MB_ENV] = "5600"
                seen_workers.clear()
                with contextlib.redirect_stdout(io.StringIO()):
                    sa.run_release_gates()
                non_leader_idle_workers = list(seen_workers)
                os.environ[sa.BL.LEADER_ACTIVE_ENV] = "1"
                os.environ[sa.BL.FREE_RAM_MB_ENV] = "16384"
                seen_workers.clear()
                with contextlib.redirect_stdout(io.StringIO()):
                    sa.run_release_gates()
                non_leader_active_workers = list(seen_workers)
                os.environ.pop("ISABI_BROWSER_SLOT_PRIORITY", None)
                os.environ.pop(sa.BL.LEADER_ACTIVE_ENV, None)
                os.environ[sa.BL.QUIET_HOST_ENV] = "1"
                seen_workers.clear()
                with contextlib.redirect_stdout(io.StringIO()):
                    sa.run_release_gates()
                quiet_workers = list(seen_workers)
                os.environ[sa.BL.QUIET_HOST_ENV] = "0"
                os.environ[sa.BL.FREE_RAM_MB_ENV] = "4096"
                seen_workers.clear()
                with contextlib.redirect_stdout(io.StringIO()):
                    sa.run_release_gates()
                low_ram_workers = list(seen_workers)
                default_envs = list(seen_envs)
                seen_envs.clear()
                os.environ[wait_key] = "1120000"
                with contextlib.redirect_stdout(io.StringIO()):
                    sa.run_release_gates()
                explicit = [e.get(wait_key) for c, e in seen_envs if any("t_light" in str(a) for a in c)]
                check(bool(explicit) and all(v == "1120000" for v in explicit),
                      "7 an explicit light-suite wait survives a nested sync", repr(explicit))
            finally:
                if saved_wait is None:
                    os.environ.pop(wait_key, None)
                else:
                    os.environ[wait_key] = saved_wait
                if saved_prio is None:
                    os.environ.pop("ISABI_BROWSER_SLOT_PRIORITY", None)
                else:
                    os.environ["ISABI_BROWSER_SLOT_PRIORITY"] = saved_prio
                if saved_ldr_act is None:
                    os.environ.pop(sa.BL.LEADER_ACTIVE_ENV, None)
                else:
                    os.environ[sa.BL.LEADER_ACTIVE_ENV] = saved_ldr_act
                if saved_light_max is None:
                    os.environ.pop(sa.BL.LIGHT_SUITES_MAX_ENV, None)
                else:
                    os.environ[sa.BL.LIGHT_SUITES_MAX_ENV] = saved_light_max
                sa.concurrent.futures.ThreadPoolExecutor = real_tpe
                if saved_lanes is None:
                    os.environ.pop(sa.BL.BROWSER_LANES_ENV, None)
                else:
                    os.environ[sa.BL.BROWSER_LANES_ENV] = saved_lanes
                if saved_gt is None:
                    os.environ.pop(sa.GATE_TIMEOUT_ENV, None)
                else:
                    os.environ[sa.GATE_TIMEOUT_ENV] = saved_gt
                if saved_bat is None:
                    os.environ.pop(sa.BL.BATTERY_ENV, None)
                else:
                    os.environ[sa.BL.BATTERY_ENV] = saved_bat
                if saved_quiet is None:
                    os.environ.pop(sa.BL.QUIET_HOST_ENV, None)
                else:
                    os.environ[sa.BL.QUIET_HOST_ENV] = saved_quiet
                if saved_ram is None:
                    os.environ.pop(sa.BL.FREE_RAM_MB_ENV, None)
                else:
                    os.environ[sa.BL.FREE_RAM_MB_ENV] = saved_ram
            light_envs = [e for c, e in default_envs if any("t_light" in str(a) for a in c)]
            check(
                leader_16g_workers == [2, 4, 2]
                and leader_5g_workers == [2, 3, 2]
                and lanes_1_workers == [2, 4]
                and non_leader_idle_workers == [2, 2, 2]
                and non_leader_active_workers == [2]
                and quiet_workers == [2]
                and low_ram_workers == [2]
                and bool(light_envs)
                and light_envs[0].get("ISABI_LIGHT_SUITES_WAIT_MS") == "320000",
                "7 ThreadPoolExecutor scales leader light 4/3, non-leader 2/1 by leader-active, serializes quiet/<4.5 GiB RAM to 1, and bounds light wait < gate timeout",
                repr({
                    "leader_16g": leader_16g_workers,
                    "leader_5g": leader_5g_workers,
                    "lanes_1": lanes_1_workers,
                    "non_leader_idle": non_leader_idle_workers,
                    "non_leader_active": non_leader_active_workers,
                    "quiet": quiet_workers,
                    "low_ram": low_ram_workers,
                    "light_wait": light_envs[0].get("ISABI_LIGHT_SUITES_WAIT_MS") if light_envs else None,
                }),
            )
        finally:
            sa.RELEASE_GATES[:] = orig_gates
            sa.subprocess.run = orig["run"]
            sa._node_runtime = orig["node"]
            sa.APP_SRC_ROOT = orig["src"]
finally:
    if saved_jobs is None:
        os.environ.pop(sa.SYNC_JOBS_ENV, None)
    else:
        os.environ[sa.SYNC_JOBS_ENV] = saved_jobs

# 8. Per-gate timing output, ISABI_SYNC_TELEMETRY_OUT, LPT slowest-first scheduling, and host-cache isolation
import release_batch as rb  # noqa: E402

saved_tel = os.environ.get(sa.SYNC_TELEMETRY_ENV)
saved_hints = os.environ.get(sa.GATE_TIMINGS_CACHE_ENV)
saved_jobs_8 = os.environ.get(sa.SYNC_JOBS_ENV)
saved_top_n = os.environ.get(sa.GATE_TOP_N_ENV)
try:
    os.environ.pop(sa.SYNC_TELEMETRY_ENV, None)
    os.environ.pop(sa.GATE_TIMINGS_CACHE_ENV, None)
    os.environ.pop(sa.GATE_TOP_N_ENV, None)
    with tempfile.TemporaryDirectory() as td8:
        os.makedirs(os.path.join(td8, "build"))
        g1, g2, g3 = "build/verify_t_fast.py", "build/verify_t_mid.py", "build/verify_t_slow.py"
        for rel_p in (g1, g2, g3, "build/verify_speed_budget.mjs"):
            open(os.path.join(td8, *rel_p.split("/")), "w", encoding="utf-8").close()

        orig_8 = {"run": sa.subprocess.run, "node": sa._node_runtime, "src": sa.APP_SRC_ROOT, "gates": list(sa.RELEASE_GATES)}
        try:
            sa.APP_SRC_ROOT = td8
            sa._node_runtime = lambda: ("node", dict(os.environ))
            sa.RELEASE_GATES[:] = [
                ("isabi-app", g1, "python"),
                ("isabi-app", g2, "python"),
                ("isabi-app", g3, "python"),
            ]
            # 8a. Mocked subprocess.run without ISABI_GATE_TIMINGS_PATH stays isolated from ~/.theo
            sa.subprocess.run = lambda cmd, **kw: subprocess.CompletedProcess(cmd, 0, "ok\n", "")
            check(sa.load_gate_timing_hints() == {}, "8a mocked subprocess.run without ISABI_GATE_TIMINGS_PATH ignores host cache")

            # 8b. LPT slowest-first launch order + canonical stdout order + hints persistence
            hints_path = os.path.join(td8, "hints.json")
            with open(hints_path, "w", encoding="utf-8") as fh:
                json.dump({
                    f"isabi-app/{g1}": 1.0,
                    f"isabi-app/{g2}": 40.0,
                    f"isabi-app/{g3}": 95.0,
                }, fh)
            os.environ[sa.GATE_TIMINGS_CACHE_ENV] = hints_path
            os.environ[sa.SYNC_JOBS_ENV] = "2"

            start_order: list[str] = []
            lock_8 = threading.Lock()
            barrier_8 = threading.Barrier(2, timeout=5)

            def lpt_run(cmd, **kw):
                rel_name = os.path.basename(str(cmd[1]))
                with lock_8:
                    start_order.append(rel_name)
                if rel_name in ("verify_t_slow.py", "verify_t_mid.py"):
                    try:
                        barrier_8.wait()
                    except threading.BrokenBarrierError:
                        pass
                return subprocess.CompletedProcess(cmd, 0, f"done {rel_name}\n", "")

            sa.subprocess.run = lpt_run
            tel: dict = {"syncTiers": {}, "gateSecs": {}}
            out_lpt = io.StringIO()
            with contextlib.redirect_stdout(out_lpt):
                sa.run_release_gates(telemetry=tel)
            stdout_lines = [ln for ln in out_lpt.getvalue().splitlines() if ln.startswith("OK: release gate ")]
            check(
                set(start_order[:2]) == {"verify_t_slow.py", "verify_t_mid.py"}
                and start_order[2] == "verify_t_fast.py",
                "8b LPT scheduling launches slowest hinted gates first (95s and 40s before 1s)",
                repr(start_order),
            )
            check(
                len(stdout_lines) == 3
                and g1 in stdout_lines[0] and "s):" in stdout_lines[0]
                and g2 in stdout_lines[1] and "s):" in stdout_lines[1]
                and g3 in stdout_lines[2] and "s):" in stdout_lines[2],
                "8b stdout emits canonical RELEASE_GATES order with per-gate elapsed seconds",
                repr(stdout_lines),
            )
            saved_hints_obj = json.loads(open(hints_path, "r", encoding="utf-8").read())
            check(
                set(saved_hints_obj.keys()) == {f"isabi-app/{g1}", f"isabi-app/{g2}", f"isabi-app/{g3}"}
                and all(isinstance(v, (int, float)) and v >= 0.0 for v in saved_hints_obj.values()),
                "8b hints file updates with passing gate durations",
                repr(saved_hints_obj),
            )

            # 8c. Passing & failing ISABI_SYNC_TELEMETRY_OUT + _RE_SYNC_GATE_FAIL regex parity
            tel_out_path = os.path.join(td8, "sync-telemetry.json")
            os.environ[sa.SYNC_TELEMETRY_ENV] = tel_out_path
            fake_tel_pass = {
                "syncTiers": {"i18n": 1.2, "unit": 4.5, "speed": 12.0},
                "gateSecsTop": sa.top_gate_timings({"isabi-app/build/a.py": 2.34, "isabi-app/build/b.py": 9.86, "isabi-app/build/c.py": 0.4}),
            }
            sa.write_sync_telemetry(fake_tel_pass)
            loaded_tel = json.loads(open(tel_out_path, "r", encoding="utf-8").read())
            check(
                list(loaded_tel["gateSecsTop"].items()) == [
                    ("isabi-app/build/b.py", 9.9),
                    ("isabi-app/build/a.py", 2.3),
                    ("isabi-app/build/c.py", 0.4),
                ],
                "8c write_sync_telemetry + top_gate_timings sort descending and round to 1 decimal",
                repr(loaded_tel),
            )

            with open(hints_path, "w", encoding="utf-8") as fh:
                json.dump({
                    f"isabi-app/{g2}": 40.0,
                    f"isabi-app/{g1}": 1.0,
                }, fh)

            def fail_mid_run(cmd, **kw):
                rel_name = os.path.basename(str(cmd[1]))
                if rel_name == "verify_t_mid.py":
                    return subprocess.CompletedProcess(cmd, 1, "bad output\n", "bad stderr\n")
                return subprocess.CompletedProcess(cmd, 0, "ok\n", "")

            sa.subprocess.run = fail_mid_run
            fail_tel: dict = {"syncTiers": {}, "gateSecs": {}}
            fail_err = io.StringIO()
            failed_exit = False
            with contextlib.redirect_stderr(fail_err), contextlib.redirect_stdout(io.StringIO()):
                try:
                    sa.run_release_gates(telemetry=fail_tel)
                except SystemExit:
                    failed_exit = True
                finally:
                    sa.write_sync_telemetry({
                        "syncTiers": fail_tel.get("syncTiers") or {},
                        "gateSecsTop": sa.top_gate_timings(fail_tel.get("gateSecs") or {}),
                        **({"failedGate": fail_tel["failedGate"]} if fail_tel.get("failedGate") else {}),
                    })
            err_txt = fail_err.getvalue()
            loaded_fail_tel = json.loads(open(tel_out_path, "r", encoding="utf-8").read())
            hints_after_fail = json.loads(open(hints_path, "r", encoding="utf-8").read())
            m_rb = rb._RE_SYNC_GATE_FAIL.findall(err_txt)
            check(
                failed_exit
                and m_rb == [("isabi-app", g2)]
                and loaded_fail_tel.get("failedGate") == f"isabi-app/{g2}"
                and "unit" in (loaded_fail_tel.get("syncTiers") or {})
                and hints_after_fail.get(f"isabi-app/{g2}") == 40.0,
                "8c failing gate keeps release_batch._RE_SYNC_GATE_FAIL match, preserves failedGate telemetry, and does not overwrite hints.json",
                f"regex={m_rb!r} tel={loaded_fail_tel!r} hints={hints_after_fail!r}",
            )

            # 8d. gate_top_n() boundary and invalid-input clamping
            top_n_seen = {}
            for raw_n in ("0", "-5", "1", "25", "99", "abc", ""):
                os.environ[sa.GATE_TOP_N_ENV] = raw_n
                top_n_seen[raw_n] = sa.gate_top_n()
            os.environ.pop(sa.GATE_TOP_N_ENV, None)
            check(
                top_n_seen == {"0": 10, "-5": 10, "1": 1, "25": 25, "99": 50, "abc": 10, "": 10},
                "8d gate_top_n clamps [1, 50] and falls back to 10 on invalid input",
                repr(top_n_seen),
            )

            # 8e. top_gate_timings() hostile inputs, tie-break, and truncation
            top_edge = sa.top_gate_timings(
                {"nan": float("nan"), "inf": float("inf"), "neg": -1.0, "bool": True, "none": None, "e": 9.81, "f": 9.84, "g": 0.5},
                limit=2,
            )
            check(
                list(top_edge.items()) == [("f", 9.8), ("e", 9.8)],
                "8e top_gate_timings filters non-finite/negative/bool/None, tie-breaks by raw secs, and truncates at limit",
                repr(top_edge),
            )

            # 8f. load_gate_timing_hints / save_gate_timing_hints corrupt recovery and 500-key LRU eviction
            with open(hints_path, "w", encoding="utf-8") as fh:
                fh.write("{bad json")
            bad_json_loaded = sa.load_gate_timing_hints()
            with open(hints_path, "w", encoding="utf-8") as fh:
                fh.write("[1, 2, 3]")
            non_dict_loaded = sa.load_gate_timing_hints()
            with open(hints_path, "w", encoding="utf-8") as fh:
                json.dump({"valid": 3.25, "neg": -2.0, "flag": True, "str": "bad"}, fh)
            filtered_loaded = sa.load_gate_timing_hints()
            with open(hints_path, "w", encoding="utf-8") as fh:
                json.dump({f"k{idx:03d}": float(idx) for idx in range(503)}, fh)
            sa.save_gate_timing_hints({"k503": 1.1, "k504": 2.2, "k000": 9.9})
            lru_loaded = sa.load_gate_timing_hints()
            check(
                bad_json_loaded == {}
                and non_dict_loaded == {}
                and filtered_loaded == {"valid": 3.25}
                and len(lru_loaded) == sa.GATE_TIMINGS_MAX_KEYS == 500
                and lru_loaded.get("k000") == 9.9
                and lru_loaded.get("k503") == 1.1
                and lru_loaded.get("k504") == 2.2
                and all(f"k{idx:03d}" not in lru_loaded for idx in range(1, 6)),
                "8f hints cache recovers cleanly from corrupt/non-dict/invalid entries and evicts oldest LRU above 500 keys",
                f"len={len(lru_loaded)} bad={bad_json_loaded!r} non_dict={non_dict_loaded!r} filt={filtered_loaded!r}",
            )
        finally:
            sa.RELEASE_GATES[:] = orig_8["gates"]
            sa.subprocess.run = orig_8["run"]
            sa._node_runtime = orig_8["node"]
            sa.APP_SRC_ROOT = orig_8["src"]
finally:
    if saved_tel is None:
        os.environ.pop(sa.SYNC_TELEMETRY_ENV, None)
    else:
        os.environ[sa.SYNC_TELEMETRY_ENV] = saved_tel
    if saved_hints is None:
        os.environ.pop(sa.GATE_TIMINGS_CACHE_ENV, None)
    else:
        os.environ[sa.GATE_TIMINGS_CACHE_ENV] = saved_hints
    if saved_jobs_8 is None:
        os.environ.pop(sa.SYNC_JOBS_ENV, None)
    else:
        os.environ[sa.SYNC_JOBS_ENV] = saved_jobs_8
    if saved_top_n is None:
        os.environ.pop(sa.GATE_TOP_N_ENV, None)
    else:
        os.environ[sa.GATE_TOP_N_ENV] = saved_top_n

# 9. The split: a release runs the checks only; the stopwatch runs after the deploy, outside the release lock.
check(getattr(sa, "SPEED_GATE_ARGS", None) == ("--checks-only",), "9 SPEED_GATE_ARGS is --checks-only and nothing else", repr(getattr(sa, "SPEED_GATE_ARGS", None)))
orig_9 = {"run": sa.subprocess.run, "node": sa._node_runtime, "src": sa.APP_SRC_ROOT}
with tempfile.TemporaryDirectory() as td9:
    os.makedirs(os.path.join(td9, "build"))
    open(os.path.join(td9, "build", "verify_speed_budget.mjs"), "w").close()
    for g in sa.RELEASE_GATES:
        if g[0] == "isabi-app":
            os.makedirs(os.path.dirname(os.path.join(td9, *g[1].split("/"))), exist_ok=True)
            open(os.path.join(td9, *g[1].split("/")), "w").close()
    try:
        sa.subprocess.run = fake_run
        sa._node_runtime = lambda: ("node", dict(os.environ))
        sa.APP_SRC_ROOT = td9
        calls.clear()
        out9 = io.StringIO()
        with contextlib.redirect_stdout(out9):
            sa.run_release_gates()
            sa.run_speed_gate(skip_reason="")
        sp9 = speed_calls()
        cmd9 = sp9[0]["cmd"] if sp9 else []
        check(len(sp9) == 1 and cmd9[-1:] == ["--checks-only"] and cmd9[-2].replace("\\", "/").endswith("build/verify_speed_budget.mjs"),
              "9 the speed gate is run as verify_speed_budget.mjs --checks-only", repr(cmd9[-3:]))
        check(bool(sp9) and not any(a.startswith(("--stopwatch", "--baseline", "--timings-only", "--force")) for a in cmd9),
              "9 a release never times under the lock (no --stopwatch, --timings-only, --baseline or --force)", repr(cmd9))
        others9 = [c for c in calls if c not in sp9]
        check(len(others9) > 10 and all(len(c["cmd"]) == 2 for c in others9), "9 every other release gate runs with no extra argument",
              repr(sorted({len(c["cmd"]) for c in others9})))
        check("--checks-only" in out9.getvalue() and "nothing is timed" in out9.getvalue() and "stopwatch" not in out9.getvalue(),
              "9b the sync says nothing is timed (no post-deploy stopwatch since 2026-12-18)", out9.getvalue().strip()[-200:])
        # 9b. A narrow tier plan (one written by an older release_tiers.py too) never brings back the timed --fast-verify.
        fv_plan = {"mode": "on", "runAll": False, "speedMode": "fast-verify", "speedTarget": "daily_ops@manufacturing-group"}
        saved_env9 = {k: os.environ.pop(k, None) for k in ("ISABI_FULL_GATES", "ISABI_TIERS")}
        try:
            check(sa._speed_args_for_tier_plan(fv_plan) == ("--checks-only",) and sa._speed_args_for_tier_plan(None) == ("--checks-only",),
                  "9b a tier plan with speedMode fast-verify still runs --checks-only", repr(sa._speed_args_for_tier_plan(fv_plan)))
        finally:
            for k, v in saved_env9.items():
                if v is not None:
                    os.environ[k] = v
        calls.clear()
        with contextlib.redirect_stdout(io.StringIO()):
            sa.run_speed_gate(skip_reason="", speed_args=sa._speed_args_for_tier_plan(fv_plan))
        fv_cmd = speed_calls()[0]["cmd"] if speed_calls() else []
        check(fv_cmd[-1:] == ["--checks-only"] and not any(a.startswith("--fast-verify") for a in fv_cmd),
              "9b the sync runs no --fast-verify for such a plan", repr(fv_cmd[-3:]))
    finally:
        sa.subprocess.run = orig_9["run"]
        sa._node_runtime = orig_9["node"]
        sa.APP_SRC_ROOT = orig_9["src"]
real_gate = os.path.join(sa.APP_SRC_ROOT, "build", "verify_speed_budget.mjs")
if os.path.isfile(real_gate):
    with open(real_gate, "r", encoding="utf-8") as fh:
        gate_src = fh.read()
    check("arg('checks-only'" in gate_src and "arg('stopwatch'" in gate_src,
          "9 the isabi-app speed gate beside this tree knows --checks-only and --stopwatch (an older one would time the whole walk under the lock)")
else:
    print("skip 9 no isabi-app tree beside this one: the gate's own flags are not checked here")

# 10. --gates-passed (release_batch.py lead, when every gate already passed on exactly these trees): RELEASE_GATES and
# the speed gate are not run again, and the two gates on the bundle this run writes still are. --skip-release-gates
# leaves those two out as well, which is why a lead never uses it for this.
check(sa.parse_cli_args(["--gates-passed", " passed at 10:00 "]).gates_passed == "passed at 10:00"
      and sa.parse_cli_args([]).gates_passed is None, "10 --gates-passed takes a reason")
try:
    with contextlib.redirect_stderr(io.StringIO()):
        sa.parse_cli_args(["--gates-passed", "  "])
    blank_refused = False
except SystemExit:
    blank_refused = True
check(blank_refused, "10 --gates-passed without a reason is refused")
check("gates_passed=args.gates_passed" in inspect.getsource(sa.main), "10 main passes --gates-passed through to sync_command_app")


def _sync_run_10(env_skip: bool, **kw) -> dict:
    """sync_command_app on a stand-in pair of folders: which gates it ran before the copy, and which after."""
    seen = {"release": None, "speed": None, "post": [], "copied": -1}
    names = ("APP_SRC_ROOT", "APP_OUT", "ISABI_ROOT", "verify_shell_version_parity", "verify_seed_manifest_parity",
             "rederive_deployed_shell_ver", "write_deployed_shell_ver", "run_release_gates", "run_speed_gate", "_run_gate",
             "write_sync_telemetry")
    orig = {n: getattr(sa, n) for n in names}
    saved_env = os.environ.get("ISABI_SKIP_RELEASE_GATES")
    with tempfile.TemporaryDirectory() as td:
        src, site = os.path.join(td, "isabi-app"), os.path.join(td, "isabi")
        os.makedirs(os.path.join(src, "js"))
        os.makedirs(site)
        for rel in ("sw.js", "index.html", os.path.join("js", "app.js")):
            with open(os.path.join(src, rel), "w", encoding="utf-8") as fh:
                fh.write("// x\n")
        try:
            sa.APP_SRC_ROOT, sa.APP_OUT, sa.ISABI_ROOT = src, os.path.join(site, "app"), site
            sa.verify_shell_version_parity = lambda: "1.2.3"
            sa.verify_seed_manifest_parity = lambda *_a, **_k: {"coreHash": "c", "recordsHash": "r", "industriesHash": "i"}
            sa.rederive_deployed_shell_ver = lambda: ("1.2.3", False)
            sa.write_deployed_shell_ver = lambda _v: False
            sa.run_release_gates = lambda **k: seen.__setitem__("release", bool(k.get("skip_release_gates") or k.get("passed")))
            sa.run_speed_gate = lambda **k: seen.__setitem__("speed", k.get("skip_reason"))
            sa._run_gate = lambda repo, rel, *_a, **_k: seen["post"].append(f"{repo}/{rel}")
            sa.write_sync_telemetry = lambda _doc: None
            if env_skip:
                os.environ["ISABI_SKIP_RELEASE_GATES"] = "1"
            else:
                os.environ.pop("ISABI_SKIP_RELEASE_GATES", None)
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                seen["copied"] = sa.sync_command_app(skip_i18n_audit=True, **kw)
        finally:
            for n, v in orig.items():
                setattr(sa, n, v)
            if saved_env is None:
                os.environ.pop("ISABI_SKIP_RELEASE_GATES", None)
            else:
                os.environ["ISABI_SKIP_RELEASE_GATES"] = saved_env
    return seen


POST_10 = [
    "isabi/build/verify_deployed_shell.py",
    "isabi/build/verify_min_shell_parity.py",
    "isabi/build/verify_bundle_minify_and_i18n.py",
]
plain_10 = _sync_run_10(False)
check(plain_10["release"] is False and not plain_10["speed"] and plain_10["post"] == POST_10 and plain_10["copied"] >= 1,
      "10 a plain sync runs RELEASE_GATES, the speed gate, the copy, then the two gates on the bundle", repr(plain_10))
passed_10 = _sync_run_10(False, gates_passed="passed on these trees at 10:00")
check(passed_10["release"] is True and passed_10["speed"] == "passed on these trees at 10:00" and passed_10["post"] == POST_10
      and passed_10["copied"] >= 1,
      "10 --gates-passed leaves RELEASE_GATES and the speed gate out and still runs the two gates on the bundle", repr(passed_10))
passed_env_10 = _sync_run_10(True, gates_passed="passed on these trees at 10:00")
check(passed_env_10["post"] == POST_10, "10 with --gates-passed the bundle is checked whatever ISABI_SKIP_RELEASE_GATES says", repr(passed_env_10))
gate_calls_10: list = []
orig_exec_10 = sa._exec_gate_retrying
sa._exec_gate_retrying = lambda *a, **k: gate_calls_10.append(a)
try:
    out_10 = io.StringIO()
    with contextlib.redirect_stdout(out_10):
        sa.run_release_gates(passed="passed on these trees at 10:00")
finally:
    sa._exec_gate_retrying = orig_exec_10
check(not gate_calls_10 and "skip-release-gates" not in out_10.getvalue(),
      "10 run_release_gates runs nothing when the gates already passed, and does not call it --skip-release-gates", out_10.getvalue())
dry_10, dry_skip_10 = io.StringIO(), io.StringIO()
orig_dry_10 = (sa.APP_SRC_ROOT, sa.verify_shell_version_parity)
with tempfile.TemporaryDirectory() as td10:
    try:
        sa.APP_SRC_ROOT, sa.verify_shell_version_parity = td10, (lambda: "1.2.3")
        with contextlib.redirect_stdout(dry_10):
            sa.print_dry_run_plan(sa.parse_cli_args(["--dry", "--gates-passed", "passed at 10:00"]))
        with contextlib.redirect_stdout(dry_skip_10):
            sa.print_dry_run_plan(sa.parse_cli_args(["--dry", "--skip-release-gates"]))
    finally:
        sa.APP_SRC_ROOT, sa.verify_shell_version_parity = orig_dry_10
check("NOT RUN AGAIN (--gates-passed: passed at 10:00)" in dry_10.getvalue()
      and "Gates on the synced bundle -> RUN build/verify_min_shell_parity.py, build/verify_deployed_shell.py" in dry_10.getvalue()
      and "Gates on the synced bundle -> SKIP" in dry_skip_10.getvalue(),
      "10 the dry run says which of the two it is, and whether the gates on the bundle run", dry_10.getvalue()[-400:])
skipped_10 = _sync_run_10(False, skip_release_gates=True)
check(skipped_10["release"] is True and skipped_10["post"] == [],
      "10 --skip-release-gates still leaves the gates on the bundle out too (by hand only; a lead never passes it)", repr(skipped_10))

# 11. --browser-free-gates (release_batch.py preflight, owner 2026-12-08): the RELEASE_GATES that open no browser, in
# parallel, nothing copied; refused beside any other option but --dry; --dry only lists; a skip is never a pass.
for extra_11 in (["--skip-release-gates"], ["--gates-passed", "r"], ["--scoped-fast-track", "r"], ["--skip-speed-gate", "r"],
                 ["--skip-i18n-audit"]):
    try:
        with contextlib.redirect_stderr(io.StringIO()):
            sa.parse_cli_args(["--browser-free-gates", *extra_11])
        code_11 = None
    except SystemExit as exc:
        code_11 = exc.code
    check(code_11 == 2, f"11 --browser-free-gates beside {extra_11[0]} is refused (exit 2)", repr(code_11))
bf_11 = sa.browser_free_release_gates()
check(bool(bf_11) and len(bf_11) < len(sa.RELEASE_GATES) and all(g in sa.RELEASE_GATES for g in bf_11)
      and all((r, p) not in set(sa.POST_SYNC_ONLY_GATES) and sa._gate_tier(r, p) == "unit" for r, p, _i in bf_11),
      "11 the browser-free gates are the unit tier of RELEASE_GATES, the gates on the synced bundle left out", f"{len(bf_11)}")
calls_11: list = []
orig_11 = {"run": sa.subprocess.run, "rrg": sa.run_release_gates}
sa.subprocess.run = lambda cmd, **kw: (calls_11.append(cmd), subprocess.CompletedProcess(cmd, 0, "", ""))[1]
sa.run_release_gates = lambda **k: calls_11.append(("run_release_gates", k))
try:
    out_11 = io.StringIO()
    with contextlib.redirect_stdout(out_11):
        rc_11 = sa.main(["--browser-free-gates", "--dry"])
finally:
    sa.subprocess.run, sa.run_release_gates = orig_11["run"], orig_11["rrg"]
check(rc_11 == 0 and not calls_11 and f"would run {len(bf_11)} of {len(sa.RELEASE_GATES)}" in out_11.getvalue(),
      "11 --browser-free-gates --dry only lists them: nothing runs", out_11.getvalue()[:200])
saved_skip_11 = os.environ.get("ISABI_SKIP_RELEASE_GATES")
os.environ["ISABI_SKIP_RELEASE_GATES"] = "1"
sa.run_release_gates = lambda **k: calls_11.append(("run_release_gates", k))
try:
    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
        rc_skip_11 = sa.run_browser_free_gates()
finally:
    sa.run_release_gates = orig_11["rrg"]
    if saved_skip_11 is None:
        os.environ.pop("ISABI_SKIP_RELEASE_GATES", None)
    else:
        os.environ["ISABI_SKIP_RELEASE_GATES"] = saved_skip_11
check(rc_skip_11 == 3 and not calls_11, "11 with ISABI_SKIP_RELEASE_GATES=1 it runs nothing and exits 3 (never reported as passed)")

# Real runs on stand-in trees: two browser-free gates pass and leave their passes; a browser gate never runs; a gate
# that fails stops the run with a non-zero exit (after its second run).
with tempfile.TemporaryDirectory() as td11:
    site_11, app_11 = os.path.join(td11, "isabi"), os.path.join(td11, "isabi-app")
    for root in (site_11, app_11):
        os.makedirs(os.path.join(root, "build"))
    # Parallel Windows appends to one file can overwrite a sibling's record.
    # Give each invocation a private file, including each retry.
    ran_11 = os.path.join(td11, "runs")
    os.mkdir(ran_11)

    def read_runs_11():
        rows = []
        for item in os.listdir(ran_11):
            record = os.path.join(ran_11, item)
            with open(record, encoding="utf-8") as fh:
                rows.extend(fh.read().split())
            os.remove(record)
        return rows

    standin = ("import os, sys, tempfile\n"
               "with tempfile.NamedTemporaryFile(dir=os.environ['RAN_11'], delete=False) as log:\n"
               "    log.write(os.path.basename(__file__).encode())\n"
               "print('ok')\nsys.exit(int(os.environ.get('EXIT_11', '0')) if os.path.basename(__file__) == os.environ.get('FAIL_11', '') else 0)\n")
    with open(os.path.join(app_11, "build", "verify_workbook_cache.py"), "w", encoding="utf-8") as fh:
        fh.write(standin)
    with open(os.path.join(site_11, "build", "verify_deploy_cli.py"), "w", encoding="utf-8") as fh:
        fh.write(standin)
    with open(os.path.join(app_11, "build", "verify_official_input_vat.mjs"), "w", encoding="utf-8") as fh:
        fh.write("// spawns msedge --remote-debugging-port\nrequire('fs').appendFileSync(process.env.RAN_11 + '/browser', 'browser\\n');\n")
    passes_11 = os.path.join(td11, "passes.json")
    names_11 = ("ISABI_ROOT", "APP_SRC_ROOT", "write_sync_telemetry")
    orig_r11 = {n: getattr(sa, n) for n in names_11}
    saved_env_11 = {k: os.environ.get(k) for k in ("RAN_11", "FAIL_11", "EXIT_11", sa.GATE_PASSES_OUT_ENV, sa.GATE_PASSES_IN_ENV,
                                                    "ISABI_SKIP_RELEASE_GATES", sa.FQ.QUARANTINE_LOG_ENV, sa.GATE_TIMINGS_CACHE_ENV)}
    tel_11: list = []
    try:
        sa.ISABI_ROOT, sa.APP_SRC_ROOT = site_11, app_11
        sa.write_sync_telemetry = lambda doc: tel_11.append(doc)
        # this PC's batch log and gate timings stay out of it: no quarantine, no stand-in timing saved for real gates
        os.environ.update({"RAN_11": ran_11, sa.GATE_PASSES_OUT_ENV: passes_11,
                           sa.FQ.QUARANTINE_LOG_ENV: os.path.join(td11, "no-batches.log"),
                           sa.GATE_TIMINGS_CACHE_ENV: os.path.join(td11, "timings.json")})
        for k in ("FAIL_11", "EXIT_11", sa.GATE_PASSES_IN_ENV, "ISABI_SKIP_RELEASE_GATES"):
            os.environ.pop(k, None)
        with contextlib.redirect_stdout(io.StringIO()) as o11, contextlib.redirect_stderr(io.StringIO()):
            rc_run_11 = sa.run_browser_free_gates()
        ran_list = read_runs_11()
        pass_doc = json.load(open(passes_11, encoding="utf-8")) if os.path.isfile(passes_11) else {}
        check(rc_run_11 == 0 and sorted(ran_list) == ["verify_deploy_cli.py", "verify_workbook_cache.py"]
              and sorted((pass_doc.get("gates") or {}).keys()) == ["isabi-app/build/verify_workbook_cache.py", "isabi/build/verify_deploy_cli.py"]
              and "browser" not in ran_list and "OK: every release gate that opens no browser passed" in o11.getvalue()
              and tel_11 and tel_11[-1].get("releaseScope") == "browser-free",
              "11 a run on stand-in trees runs the two browser-free gates (passes written), never the browser gate",
              f"rc={rc_run_11} ran={ran_list} passes={list((pass_doc.get('gates') or {}).keys())}")
        os.environ.update({"FAIL_11": "verify_deploy_cli.py", "EXIT_11": "4"})
        sa._reset_gate_passes()
        try:
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                sa.run_browser_free_gates()
            exit_11 = 0
        except SystemExit as exc:
            exit_11 = exc.code
        ran_fail = read_runs_11()
        check(exit_11 not in (0, None) and ran_fail.count("verify_deploy_cli.py") == 2
              and "browser" not in ran_fail and tel_11[-1].get("failedGateRetried") is True
              and tel_11[-1].get("failedGateRetryPassed") is False
              and tel_11[-1].get("failedGate") == "isabi/build/verify_deploy_cli.py",
              "11 a browser-free gate that fails twice fails the run (exit non-zero) and the telemetry names it",
              f"exit={exit_11} ran={ran_fail} tel={tel_11[-1] if tel_11 else None}")
    finally:
        for n, v in orig_r11.items():
            setattr(sa, n, v)
        for k, v in saved_env_11.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        sa._reset_gate_passes()

print(f"\nverify_speed_gate_wiring: {passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
