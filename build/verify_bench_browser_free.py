"""Checks of build/bench_browser_free.py on small stand-in trees: offline, no browser, no release tool started.

A timing tool may never make a run look better than it was. So: a failed, timed-out or stopped run has no time and is
never run again, a release or preflight on this PC keeps it from starting and ends a run already going, a stopped run
leaves no process behind, the trees take turns, no kept gate pass gets in, and the Linux route has no result where
THEO-Linux is missing. The assert listing must see a check that was skipped behind an "ok" line.
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

BUILD = Path(__file__).resolve().parent
sys.path.insert(0, str(BUILD))

import bench_browser_free as B  # noqa: E402

FAILED: list[str] = []
COUNT = [0]


def check(ok: bool, name: str) -> None:
    COUNT[0] += 1
    print(("ok   " if ok else "FAIL ") + name)
    if not ok:
        FAILED.append(name)


def make_tree(base: Path, name: str, gate: str) -> Path:
    tree = base / name
    (tree / "isabi" / "build").mkdir(parents=True)
    (tree / "isabi-app").mkdir()
    (tree / "isabi" / "build" / "verify_stub.py").write_text(gate, encoding="utf-8")
    return tree


def opts(**kw) -> argparse.Namespace:
    return argparse.Namespace(**{"rounds": 2, "route": "native", "gate": "build/verify_stub.py", "timeout": 60.0, **kw})


def rows_of(out: Path) -> list[dict]:
    return [json.loads(ln) for ln in (out / "runs.jsonl").read_text(encoding="utf-8").splitlines()]


def main() -> int:
    never = lambda: ""  # noqa: E731
    real_busy = B.release_running
    quiet: list[str] = []
    try:
        with tempfile.TemporaryDirectory(prefix="verify-bench-") as td:
            base = Path(td)
            env = dict(os.environ)
            py = lambda code: [sys.executable, "-c", code]  # noqa: E731
            one = lambda code, **kw: B.run_once(py(code), cwd=base, env=env, log=base / "x.log", **{"timeout_s": 60, "busy": never, **kw})  # noqa: E731

            got = one("print('hi')")
            check(got["end"] == "passed" and got["secs"] > 0 and got["rc"] == 0 and "hi" in (base / "x.log").read_text(encoding="utf-8"), "a pass has a time and its log")
            check({"cpuAvg", "freeMinMb", "freeEndMb", "lightWorkersNext"} <= set(got) and got["lightWorkersNext"] in (1, 2),
                  "every run notes CPU, free memory and the light workers that memory allows next")
            got = one("import sys; sys.exit(3)")
            check(got["end"] == "failed" and got["rc"] == 3 and "secs" not in got, "a failure keeps its exit code and has no time")

            # A limit ends the run and what it started.
            pid_file = base / "child.pid"
            code = ("import pathlib, subprocess, sys, time\n"
                    "p = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(120)'])\n"
                    f"pathlib.Path({str(pid_file)!r}).write_text(str(p.pid))\ntime.sleep(120)\n")

            def child_gone() -> bool:
                pid = int(pid_file.read_text(encoding="utf-8"))
                end = time.monotonic() + 15
                while time.monotonic() < end:
                    if not B.BL._is_pid_alive(pid):
                        return True
                    time.sleep(0.2)
                return False

            if os.name == "nt":   # _kill_proc_tree ends a whole tree on Windows only
                got = one(code, timeout_s=4)
                check(got["end"] == "timed out" and "secs" not in got and got["endedAfterSecs"] < 40 and child_gone(), "a limit ends the run with its children, and is no time")
                began = time.monotonic()
                got = one(code, poll_s=0.05, busy=lambda: "a release leads" if time.monotonic() - began > 4 else "")
                check(got["end"] == "stopped" and got["why"] == "a release leads" and "secs" not in got and child_gone(), "a release that begins mid-run stops it, with its children")
            started = base / "started"
            got = one(f"open({str(started)!r}, 'w')", busy=lambda: "a preflight runs")
            check(got == {"end": "stopped", "why": "a preflight runs"} and not started.exists(), "nothing starts while a preflight runs")

            # The real look at this PC, on a store and a leader mark of its own.
            import release_batch as RB  # noqa: PLC0415
            names = (RB.PREFLIGHT_DIR_ENV, B.BL.LEADER_ACTIVE_ENV)
            kept = {k: os.environ.get(k) for k in names}
            real_processes = B.pc_processes
            check(os.name != "nt" or os.getpid() in real_processes(), "the processes of this PC can be read, this one among them")
            B.pc_processes = lambda: {os.getpid(): (0, "this test")}   # (what other sessions run now is not this test's business)
            slots = base / "store" / RB.PREFLIGHT_HOST_SLOTS_DIRNAME
            slots.mkdir(parents=True)
            try:
                os.environ.update({names[0]: str(base / "store"), names[1]: "0"})
                free = B.release_running()
                now_ms = int(time.time() * 1000)
                slot = slots / "a.json"
                slot.write_text(json.dumps({"token": "t", "pid": os.getpid(), "atMs": now_ms, "state": "running"}), encoding="utf-8")
                taken = B.release_running()
                old = time.time() - RB.PREFLIGHT_HOST_SLOT_STALE_MS / 1000 - 5
                os.utime(slot, (old, old))
                left = B.release_running()
                still_there = slot.is_file()
                os.environ[names[1]] = "1"
                leads = B.release_running()
                os.environ[names[1]] = "0"
                slot.unlink()
                B.pc_processes = lambda: {}
                unread = B.release_running()
                B.pc_processes = lambda: {os.getpid(): (0, "this test"), 20: (1, "python build/release_batch.py ship")}
                slotless = B.release_running()
            finally:
                B.pc_processes = real_processes
                for k, v in kept.items():
                    os.environ.pop(k, None)
                    if v is not None:
                        os.environ[k] = v
            check((free, taken, left) == ("", "a preflight runs or waits on this PC", "") and still_there, "a live preflight slot is seen, a dead one is not, and neither is touched")
            check(leads == "a release leads on this PC", "a leading release is seen")
            if os.name == "nt":
                check(unread == "the processes of this PC could not be read" and slotless.endswith("(process 20)"), "a push without a slot is seen, and a PC that cannot be read counts as busy")

            # Release work that holds no slot and leaves no mark: seen in others' processes, never in the bench's own.
            stage, me = "C:\\py\\python.exe -B build/sync_app.py --browser-free-gates", 10
            tree = {1: (0, "explorer.exe"), me: (1, "python build/bench_browser_free.py stage"), 11: (me, "cmd"), 12: (11, stage)}
            check(B.foreign_release_work(tree, me) == "", "the stage the bench itself started is not taken for another's")
            for cmd in (stage, "python build/release_batch.py post-sweep", "python sync_app.py", "python build/sync_app.py --dry", '"C:\\py\\python.exe" "C:\\x\\isabi\\build\\sync_app.py" --browser-free-gates', "python build/release_batch.py ship --summary x",
                        "python build\\release_batch.py preflight --app-branch b", "python build/release_batch.py lead", "python build/release_data_only.py upload"):
                check(B.foreign_release_work(tree | {20: (1, cmd)}, me).endswith("(process 20)"), f"seen in another session: {cmd[-48:]}")
            for cmd in ("python build/release_batch.py status", "python build/verify_release_data_only.py", "python build/verify_sync_app.py", "notepad release_batch.py ship.txt"):
                check(B.foreign_release_work(tree | {20: (1, cmd)}, me) == "", f"not release work: {cmd[-48:]}")
            check(B.foreign_release_work({20: (21, "x"), 21: (20, stage)}, me).endswith("(process 21)"), "a parent loop (a reused process number) ends")

            # Rounds: turns, no second run, stop at once.
            trees = [("base", make_tree(base, "t1", "print('PASS')\n")), ("new", make_tree(base, "t2", "import sys\nprint('no')\nsys.exit(1)\n"))]
            B.run_once.__kwdefaults__["busy"] = never   # run_gate and run_stage name none
            rc = B.rounds("gate", trees, base / "o1", opts(), say=quiet.append)
            rows = rows_of(base / "o1")
            check([r["tree"] for r in rows] == ["base", "new", "new", "base"], "the trees take turns going first")
            check(rc == B.EXIT_FAILED and [r["end"] for r in rows] == ["passed", "failed", "failed", "passed"], "a failed gate is recorded once per round, never run again, and the bench exits 1")
            quiet.clear()
            B.report(base / "o1", say=quiet.append)
            text = "\n".join(quiet)
            check("new: 0 of 2 runs passed; run 2 failed; run 3 failed" in text and text.count("not a matched pair") == 2 and "difference" not in text,
                  "the report gives no difference for a pair with a failed run")
            rows = [{"n": i, "kind": "gate", "route": "native", "tree": tree, "start": s, "round": 1, "end": e, **({"secs": secs} if secs else {})}
                    for i, (tree, s, e, secs) in enumerate((("base", "s1", "stopped", 0), ("new", "s1", "passed", 50.0), ("base", "s2", "passed", 90.0),
                                                            ("base", "s3", "passed", 80.0), ("new", "s3", "passed", 60.0)), 1)]
            (base / "o7").mkdir()
            (base / "o7" / "runs.jsonl").write_text("\n".join(map(json.dumps, rows)), encoding="utf-8")
            quiet.clear()
            B.report(base / "o7", say=quiet.append)
            text = "\n".join(quiet)
            check(text.count("not a matched pair") == 2 and text.count("difference") == 1 and "base 80.0s, new 60.0s, difference -20.0s" in text,
                  "runs of two starts of the bench are never paired")
            calls: list[str] = []

            def stopped_run(_tree, name, _out, _tag, _args) -> dict:
                calls.append(name)
                return {"end": "stopped", "why": "a release leads"}
            check(B.rounds("gate", trees, base / "o2", opts(), run=stopped_run, say=quiet.append) == B.EXIT_RELEASE and calls == ["base"], "a stopped run ends the bench (exit 4)")

            # The stage: preflight's own command, each tree its own saved order, no kept passes let in.
            stub = ('"--browser-free-gates"\nimport json, os, sys\n'
                    "assert sys.argv[1:] == ['--browser-free-gates'] and os.environ['ISABI_SYNC_JOBS'] == '4' and os.environ['ISABI_GATE_TIMEOUT_S'] == '1200'\n"
                    "assert not any(k.startswith('ISABI_SYNC_GATE_PASSES') for k in os.environ)\n"
                    "p = os.environ['ISABI_GATE_TIMINGS_PATH']\nd = json.load(open(p)); d['n'] = d.get('n', 0) + 1; json.dump(d, open(p, 'w'))\n"
                    "print('WARN: release gate isabi/build/verify_b.py failed once and passed when run again (an unsteady gate)')\n"
                    "print('OK: release gate isabi/build/verify_a.py (12.5s): fine')\nprint('OK: release gate isabi/build/verify_b.py (3.0s): fine')\n"
                    "json.dump({'syncTiers': {'unit': 15.5}}, open(os.environ['ISABI_SYNC_TELEMETRY_OUT'], 'w'))\n")
            for _n, tree in trees:
                (tree / "isabi" / "build" / "sync_app.py").write_text(stub, encoding="utf-8")
            saved_env = {k: os.environ.get(k) for k in ("ISABI_SYNC_GATE_PASSES_IN", "ISABI_SYNC_JOBS")}
            os.environ.update(ISABI_SYNC_GATE_PASSES_IN="x.json", ISABI_SYNC_JOBS="8")
            try:
                rc = B.rounds("stage", trees, base / "o3", opts(timeout=0.0), say=quiet.append)
            finally:
                for k, v in saved_env.items():
                    os.environ.pop(k, None)
                    if v is not None:
                        os.environ[k] = v
            rows = rows_of(base / "o3")
            check(rc == 0 and rows[0]["gates"] == {"isabi/build/verify_a.py": 12.5, "isabi/build/verify_b.py": 3.0} and rows[0]["ranTwice"] == ["isabi/build/verify_b.py"]
                  and rows[0]["stageSecs"] == {"unit": 15.5}, "a stage run reads each gate's time, its second runs and the stage's own time")
            quiet.clear()
            B.report(base / "o3", say=quiet.append)
            check("\n".join(quiet).count("not a matched pair (ran a second time: isabi/build/verify_b.py)") == 2 and "difference" not in "\n".join(quiet),
                  "a stage with a gate that needed its second run is no matched pair")
            ok = {"end": "passed", "gates": {"a": 1.0, "b": 2.0}, "ranTwice": [], "notRun": ["c"]}
            check(B.unmatched(ok, dict(ok, gates={"a": 9.0, "b": 2.0})) == "" and B.unmatched(ok, dict(ok, gates={"a": 1.0})) == "not the same gates ran: b"
                  and B.unmatched(ok, dict(ok, notRun=[])) == "not the same gates ran: c" and B.unmatched(ok, {}) == "a run did not pass",
                  "a pair needs the same gates run and the same gates left out")
            aside = base / "aside"
            stub_aside = stub.replace("print('WARN: release gate isabi/build/verify_b.py failed once and passed when run again (an unsteady gate)')\n", "").replace(
                "'OK: release gate isabi/build/verify_b.py (3.0s): fine'", "'SET ASIDE: release gate isabi/build/verify_b.py is not run: it fails on unchanged main'")
            one_aside = [("base", trees[0][1])]
            (trees[0][1] / "isabi" / "build" / "sync_app.py").write_text(stub_aside, encoding="utf-8")
            B.rounds("stage", one_aside, aside, opts(rounds=1, timeout=0.0), say=quiet.append)
            row = rows_of(aside)[0]
            check(row["end"] == "passed" and row["notRun"] == ["isabi/build/verify_b.py"] and list(row["gates"]) == ["isabi/build/verify_a.py"] and row["ranTwice"] == [],
                  "a gate that was set aside is written down as not run")
            check([json.loads((base / "o3" / f"order-{n}.json").read_text(encoding="utf-8"))["n"] for n, _ in trees] == [2, 2]
                  and "n" not in json.loads((base / "o3" / "order-start.json").read_text(encoding="utf-8")), "each tree keeps its own saved order, from one shared start")

            # Which asserts ran.
            gate = ("import sys\nHEAD = {}\nfor i in range(3):\n    assert i >= 0, 'loop'\n"
                    "if HEAD:\n    assert HEAD['wtc'] == 'mfg'\nprint('ok   company table')\nassert sys.argv[0] == __file__\n")
            seen = [("base", make_tree(base, "a1", gate.replace("HEAD = {}", "HEAD = {'wtc': 'mfg'}"))), ("new", make_tree(base, "a2", gate))]
            rc = B.rounds("asserts", seen, base / "o4", opts(), say=quiet.append)
            rows = rows_of(base / "o4")
            check(rc == 0 and rows[0]["assertsRan"]["i >= 0"] == 3 and rows[0]["neverRan"] == [] and rows[1]["neverRan"] == ["HEAD['wtc'] == 'mfg'"], "an assert skipped behind an ok line is listed")
            check(all("secs" not in r for r in rows), "the listing gives no time")
            B.run_once.__kwdefaults__["busy"] = lambda: "another session's release work runs"
            check(B.rounds("asserts", seen, base / "o6", opts(), say=quiet.append) == B.EXIT_RELEASE and "assertsRan" not in rows_of(base / "o6")[0], "the listing stands back for release work too")
            B.run_once.__kwdefaults__["busy"] = never
            quiet.clear()
            B.report(base / "o4", say=quiet.append)
            check("  ran in base only: HEAD['wtc'] == 'mfg'" in quiet, "the report names the assert only one tree ran")
            bad = [("bad", make_tree(base, "a3", "assert 1 == 1\nassert 1 == 2, 'broken'\n"))]
            check(B.rounds("asserts", bad, base / "o5", opts(), say=quiet.append) == B.EXIT_FAILED and rows_of(base / "o5")[0]["end"] == "failed", "a failing assert still fails the listed run")

            # The Linux route: no THEO-Linux, no result (never this PC's own Python in its place).
            home = base / "empty-home"
            home.mkdir()
            marker = base / "ran-here"
            (base / "touch.py").write_text(f"open({str(marker)!r}, 'w')\n", encoding="utf-8")
            r = subprocess.run([sys.executable, str(BUILD / "bench_browser_free.py"), "_linux", str(base / "touch.py")], capture_output=True, text=True,
                               env={**env, "THEO_WSL_HOME": str(home), "THEO_WSL_FAST": "off"}, stdin=subprocess.DEVNULL, timeout=60)
            check(r.returncode != 0 and not marker.exists(), f"the Linux route without THEO-Linux has no result and runs nothing here [exit {r.returncode}]")

            for bad_argv in (["gate"], ["gate", "--tree", "x"], ["gate", "--tree", f"a={base}"], ["stage", "--tree", f"a={trees[0][1]}", "--route", "linux"],
                             ["gate", "--tree", f"a={trees[0][1]}", "--tree", f"a={trees[1][1]}"], ["gate", "--tree", f"a={trees[0][1]}", "--rounds", "0"]):
                r = subprocess.run([sys.executable, str(BUILD / "bench_browser_free.py"), *bad_argv], capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=60)
                check(r.returncode == 2, f"refused: {' '.join(a if len(a) < 20 else '...' for a in bad_argv)}")
    finally:
        B.run_once.__kwdefaults__["busy"] = real_busy
    print(f"\nverify_bench_browser_free: {COUNT[0] - len(FAILED)}/{COUNT[0]} checks passed")
    return 1 if FAILED else 0


if __name__ == "__main__":
    sys.exit(main())
