"""Matched timings of the browser-free release gates, for a change that only makes a gate faster.

A tool for a person or a session, never part of a release: nothing reads its results, it keeps no gate pass and it
writes only its own --out folder. A tree is a folder with `isabi` and `isabi-app` side by side (two git worktrees).

  python build/bench_browser_free.py gate    --tree base=DIR --tree new=DIR [--rounds 3] [--route native|linux]
  python build/bench_browser_free.py stage   --tree base=DIR --tree new=DIR [--rounds 3]
  python build/bench_browser_free.py asserts --tree base=DIR --tree new=DIR [--route native|linux]
  python build/bench_browser_free.py report  --out DIR

gate     one gate alone (--gate, verify_release_data_only.py by default)
stage    the whole stage as preflight runs it (release_batch.py _browser_free_unit: same command, workers and limits)
asserts  runs the gate once per tree and counts how often each assert (by its text) really ran, so a route or an edit
         that skips one is seen; a gate that prints "ok" for a check it left out does not hide it

What makes two times comparable: the trees take turns going first; each tree starts from the same saved gate order and
then keeps its own (ISABI_GATE_TIMINGS_PATH), as it would once released; CPU and free memory are sampled all along; and
free memory at the end, with the light browser workers it would allow, is written down, because that is what the next
stage starts from. A run that failed, ran out of time or was stopped has no time in the report, and nothing is ever run
again to turn it into a pass. Two runs are a pair only when both passed, no gate needed its second run and the same
gates ran in both.

Releases go first. The bench holds nothing. No run of any kind, timed or not, starts while a release leads, a preflight
runs or waits, or another session's tools-lane push or browser-free stage runs on this PC, and one that begins ends the
bench's own run (exit 4). (2026-12-24: runs "only for evidence" beside another session's stage, which holds no slot and
leaves no mark, were part of the load under which its data-only gate ran into the 1200 s limit.) --route linux needs
THEO-Linux and never falls back: a gate that could not run there has no result.
"""
from __future__ import annotations

import argparse
import ast
import atexit
import json
import os
import re
import shutil
import statistics
import subprocess
import sys
import threading
import time
from pathlib import Path

BUILD = Path(__file__).resolve().parent
sys.path.insert(0, str(BUILD))

import _browser_lanes as BL  # noqa: E402
import _wsl_fast as WF  # noqa: E402

GATE = "build/verify_release_data_only.py"
GATE_TIMEOUT_S = 1200     # preflight's limit for one gate (release_batch.py BROWSER_FREE_GATE_TIMEOUT_S)
SAMPLE_S = 5.0
LOOK_S = 30.0             # how often a run looks for release work that began
GATE_LINE_RE = re.compile(r"^(OK|WARN|ERROR): release gate (\S+?)(?: \((\d+(?:\.\d+)?)s| failed once)", re.M)
EXIT_FAILED, EXIT_RELEASE, EXIT_NOWHERE = 1, 4, 5


# ---------------------------------------------------------------- the host
def _cpu_times() -> tuple[int, int] | None:
    """(idle, total) processor time of this PC, or None where it cannot be read."""
    if os.name != "nt":
        return None
    import ctypes  # noqa: PLC0415
    idle, kernel, user = ctypes.c_ulonglong(), ctypes.c_ulonglong(), ctypes.c_ulonglong()
    if not ctypes.windll.kernel32.GetSystemTimes(ctypes.byref(idle), ctypes.byref(kernel), ctypes.byref(user)):
        return None
    return idle.value, kernel.value + user.value   # kernel time includes the idle time


def foreign_release_work(rows: dict[int, tuple[int, str]], me: int) -> str:
    """Release work among the processes `rows` (pid: parent, command line) that `me` did not start, or ""."""
    def mine(pid: int) -> bool:
        seen = set()
        while pid in rows and pid not in seen and pid != me:
            seen.add(pid)
            pid = rows[pid][0]
        return pid == me

    for pid, (_parent, cmd) in rows.items():
        c = cmd.replace("\\", "/")
        if (re.search(r"(?:^|[\s/\"])sync_app\.py\"?(?:\s|$)", c) or re.search(r"build/release_batch\.py\"? (?:ship|lead|drive|preflight|ticket|post-sweep)\b", c)
                or re.search(r"build/release_data_only\.py\"? ", c)) and not mine(pid):
            return f"another session's release work runs on this PC (process {pid})"
    return ""


def pc_processes() -> dict[int, tuple[int, str]]:
    """Every process of this PC as pid: (parent, command line); empty where that cannot be read."""
    try:
        out = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command",
                              "Get-CimInstance Win32_Process | ForEach-Object { '{0}|{1}|{2}' -f $_.ProcessId,$_.ParentProcessId,$_.CommandLine }"],
                             capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60, stdin=subprocess.DEVNULL).stdout
    except (OSError, subprocess.SubprocessError):
        return {}
    return {int(m[1]): (int(m[2]), m[3]) for m in re.finditer(r"^(\d+)\|(\d+)\|(.*)$", out, re.M)}


def release_running() -> str:
    """Why no run may go now (a release leads, a preflight runs or waits, or other release work runs on this PC), or ""."""
    if BL.is_leader_active_on_host(probe_disk=True):
        return "a release leads on this PC"
    import release_batch as RB  # noqa: PLC0415
    root = RB._store_dir(RB.PREFLIGHT_DIR_ENV, "isabi-preflight") / RB.PREFLIGHT_HOST_SLOTS_DIRNAME
    if RB._list_host_preflight_slots(root, prune=False):
        return "a preflight runs or waits on this PC"
    if os.name != "nt":
        return ""
    rows = pc_processes()
    return foreign_release_work(rows, os.getpid()) if os.getpid() in rows else "the processes of this PC could not be read"


class Sampler(threading.Thread):
    """CPU and free memory of the PC while a run goes."""

    def __init__(self) -> None:
        super().__init__(daemon=True)
        self.cpu: list[float] = []
        self.free: list[int] = []
        self._halt = threading.Event()

    def run(self) -> None:
        last = _cpu_times()
        while True:
            free = BL.probe_free_ram_mb(probe_os=True)
            if free is not None:
                self.free.append(int(free))
            if self._halt.wait(SAMPLE_S):
                return
            now = _cpu_times()
            if last and now and now[1] > last[1]:
                self.cpu.append(100.0 * (1 - (now[0] - last[0]) / (now[1] - last[1])))
            last = now

    def done(self) -> dict:
        self._halt.set()
        self.join(timeout=10)
        end = BL.probe_free_ram_mb(probe_os=True)
        return {"cpuAvg": round(statistics.fmean(self.cpu), 1) if self.cpu else None,
                "freeMinMb": min(self.free, default=None), "freeEndMb": None if end is None else int(end),
                "lightWorkersNext": BL.light_browser_workers(4, on_battery=BL.is_on_battery_power(), quiet_host=BL.is_quiet_host_active(),
                                                             leader=False, leader_active=False, free_ram_mb=end, probe_os=False)}


# ---------------------------------------------------------------- one run
def run_once(argv: list[str], *, cwd: Path, env: dict, timeout_s: float, log: Path, busy=release_running, poll_s: float = 1.0) -> dict:
    """Run once and say how it ended: passed, failed, timed out or stopped for a release. Only a pass has a time."""
    why = busy()
    if why:
        return {"end": "stopped", "why": why}
    sampler = Sampler()
    sampler.start()
    t0 = time.monotonic()
    end = why = ""
    with open(log, "w", encoding="utf-8", errors="replace") as fh:
        proc = subprocess.Popen(argv, cwd=str(cwd), env=env, stdin=subprocess.DEVNULL, stdout=fh, stderr=subprocess.STDOUT)
        try:
            next_look = time.monotonic() + LOOK_S * poll_s
            while proc.poll() is None:
                time.sleep(poll_s if poll_s < 1 else 0.2)
                now = time.monotonic()
                if now - t0 > timeout_s:
                    end = "timed out"
                    break
                if now >= next_look:
                    next_look = now + LOOK_S * poll_s
                    why = busy()
                    if why:
                        end = "stopped"
                        break
        finally:
            if proc.poll() is None:   # a limit, a release, or Ctrl-C here: the run ends with everything it started
                BL._kill_proc_tree(proc)
                proc.wait(timeout=30)
    secs = round(time.monotonic() - t0, 2)
    out = {"end": end or ("passed" if proc.returncode == 0 else "failed"), "rc": proc.returncode, **sampler.done(), "log": log.name}
    if why:
        out["why"] = why
    out["secs" if out["end"] == "passed" else "endedAfterSecs"] = secs
    return out


def clean_env(tree: Path) -> dict:
    env = {k: v for k, v in os.environ.items()
           if k not in ("ISABI_SYNC_GATE_PASSES_IN", "ISABI_SYNC_GATE_PASSES_OUT", "ISABI_SKIP_RELEASE_GATES", "ISABI_SYNC_JOBS")}
    env.update(ISABI_ROOT=str(tree / "isabi"), ISABI_APP_SRC=str(tree / "isabi-app"), ISABI_SYNC_IN_PROGRESS="1")
    return env


def gate_argv(tree: Path, gate: str, route: str) -> list[str]:
    script = str(tree / "isabi" / gate)
    return [sys.executable, "-u", script] if route == "native" else [sys.executable, "-u", str(Path(__file__).resolve()), "_linux", script]


def run_gate(tree: Path, name: str, out: Path, tag: str, args) -> dict:
    return run_once(gate_argv(tree, args.gate, args.route), cwd=tree / "isabi", env=clean_env(tree),
                    timeout_s=args.timeout or GATE_TIMEOUT_S, log=out / f"{tag}.log")


def run_stage(tree: Path, name: str, out: Path, tag: str, args) -> dict:
    import release_batch as RB  # noqa: PLC0415
    env = clean_env(tree)
    unit = RB._browser_free_unit(tree / "isabi", tree / "isabi-app")
    if not unit:
        raise SystemExit(f"{tree}: this sync_app.py has no browser-free stage")
    hints, tele = out / f"order-{name}.json", out / f"{tag}.telemetry.json"
    if not hints.is_file():
        first = out / "order-start.json"   # the same saved order for every tree, taken once
        if not first.is_file():
            src = Path.home() / ".theo" / "isabi-sync-gate-secs.json"
            first.write_bytes(src.read_bytes() if src.is_file() else b"{}")
        shutil.copyfile(first, hints)
    env.update(unit["env"], ISABI_SYNC_JOBS=RB.BROWSER_FREE_JOBS, ISABI_GATE_TIMINGS_PATH=str(hints), ISABI_SYNC_TELEMETRY_OUT=str(tele))
    log = out / f"{tag}.log"
    row = run_once(unit["argv"], cwd=unit["cwd"], env=env, timeout_s=args.timeout or unit["timeout"], log=log)
    text = log.read_text(encoding="utf-8", errors="replace") if log.is_file() else ""
    found = [(kind, gate, secs) for kind, gate, secs in GATE_LINE_RE.findall(text)]
    row["gates"] = {gate: float(secs) for kind, gate, secs in found if kind == "OK" and secs}
    row["ranTwice"] = {gate for kind, gate, _ in found if kind == "WARN"}
    row["notRun"] = sorted(set(re.findall(r"^(?:SET ASIDE|KEPT|SKIP): release gate (\S+)", text, re.M)))
    try:
        t = json.loads(tele.read_text(encoding="utf-8"))
        row["stageSecs"] = {k: v for k, v in (t.get("syncTiers") or {}).items()}
        row["ranTwice"] |= set(t.get("flakyGates") or []) | set(t.get("edgePoolFlakyGates") or [])
        row["queuedSecs"] = round(sum((t.get("gateQueuedSecs") or {}).values()), 1)
        if t.get("failedGate"):
            row["failedGate"] = t["failedGate"]
    except (OSError, ValueError):
        pass
    row["ranTwice"] = sorted(row["ranTwice"])
    return row


def unmatched(a: dict, b: dict) -> str:
    """Why two runs of one round are no matched pair, or "". A gate that passed only on its second run costs its run
    twice, and a gate that ran in one tree alone is work the other did not do."""
    if a.get("end") != "passed" or b.get("end") != "passed":
        return "a run did not pass"
    twice = sorted({*a.get("ranTwice", ()), *b.get("ranTwice", ())})
    if twice:
        return "ran a second time: " + ", ".join(twice)
    apart = sorted(set(a.get("gates", ())) ^ set(b.get("gates", ())) | set(a.get("notRun", ())) ^ set(b.get("notRun", ())))
    return "not the same gates ran: " + ", ".join(apart) if apart else ""


# ---------------------------------------------------------------- which asserts ran
def assert_names(source: str) -> tuple[ast.Module, list[str]]:
    """The gate's tree with a note before every assert, and what each note stands for (its text, not its line)."""
    tree, names = ast.parse(source), []

    class Mark(ast.NodeTransformer):
        def visit_Assert(self, node: ast.Assert):   # noqa: N802
            names.append(ast.unparse(node.test))
            call = ast.Expr(ast.Call(ast.Name("__assert_ran__", ast.Load()), [ast.Constant(len(names) - 1)], []))
            return [ast.copy_location(call, node), node]

    marked = Mark().visit(tree)
    ast.fix_missing_locations(marked)
    return marked, names


def run_marked(gate: str, out_file: str) -> None:
    marked, names = assert_names(Path(gate).read_text(encoding="utf-8"))
    ran: dict[str, int] = {}
    # A nested run of the same gate is a plain one (it starts the file itself), so its asserts are not in this count.
    atexit.register(lambda: Path(out_file).write_text(json.dumps({"all": sorted(set(names)), "ran": ran}), encoding="utf-8"))

    def seen(i: int) -> None:
        ran[names[i]] = ran.get(names[i], 0) + 1
    sys.argv = [gate]
    sys.path[0] = str(Path(gate).resolve().parent)
    exec(compile(marked, gate, "exec"), {"__name__": "__main__", "__file__": gate, "__builtins__": __builtins__, "__assert_ran__": seen})  # noqa: S102


def run_asserts(tree: Path, name: str, out: Path, tag: str, args) -> dict:
    gate, ran = str(tree / "isabi" / args.gate), out / f"{tag}.asserts.json"
    me = str(Path(__file__).resolve())
    if args.route == "native":
        argv = [sys.executable, "-u", me, "_marked", gate, str(ran)]
    else:
        argv = [sys.executable, "-u", me, "_linux", me, "_marked", WF.win_to_wsl_path(gate) or "", WF.win_to_wsl_path(ran) or ""]
    row = run_once(argv, cwd=tree / "isabi", env=clean_env(tree), timeout_s=args.timeout or GATE_TIMEOUT_S, log=out / f"{tag}.log")
    row["endedAfterSecs"] = row.pop("secs", row.get("endedAfterSecs"))   # slowed by the listing itself: no time
    try:
        doc = json.loads(ran.read_text(encoding="utf-8"))
        row.update(asserts=len(doc["all"]), assertsRan=doc["ran"], neverRan=sorted(set(doc["all"]) - set(doc["ran"])))
    except (OSError, ValueError):
        pass
    return row


def run_linux(script: str, rest: list[str]) -> int:
    """`script` in THEO-Linux and nowhere else: no fallback, so a time or a pass is never another route's."""
    os.environ["THEO_WSL_FAST"] = "require"
    sys.argv = [script, *rest]
    WF.maybe_reexec_in_wsl(script, "__main__")   # exits with the gate's own code
    print("the gate did not run in THEO-Linux: no result", file=sys.stderr)
    return EXIT_NOWHERE


# ---------------------------------------------------------------- rounds and report
def rounds(kind: str, trees: list[tuple[str, Path]], out: Path, args, *, run=None, say=print) -> int:
    run = run or {"gate": run_gate, "stage": run_stage, "asserts": run_asserts}[kind]
    out.mkdir(parents=True, exist_ok=True)
    rows = out / "runs.jsonl"
    done = len(rows.read_text(encoding="utf-8").splitlines()) if rows.is_file() else 0
    code, start = 0, f"{time.strftime('%Y%m%dT%H%M%SZ', time.gmtime())}-{os.getpid()}-{done}"
    for r in range(1 if kind == "asserts" else args.rounds):
        for name, tree in (trees if r % 2 == 0 else trees[::-1]):
            done += 1
            tag = f"{done:03d}-{kind}-{name}-{args.route}"
            row = {"n": done, "kind": kind, "tree": name, "route": args.route, "start": start, "round": r + 1,
                   "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), **run(tree, name, out, tag, args)}
            with open(rows, "a", encoding="utf-8", newline="\n") as fh:
                fh.write(json.dumps(row) + "\n")
            say(f"{tag}: {row['end']}" + (f" in {row['secs']:.1f}s" if "secs" in row else "" if row["end"] == "passed" else f" ({row.get('why') or 'exit ' + str(row.get('rc'))})")
                + f" | cpu {row.get('cpuAvg')}% | free at end {row.get('freeEndMb')} MB, light workers next {row.get('lightWorkersNext')}")
            if row["end"] == "stopped":
                say("Stopped: the bench waits until no release work runs on this PC.")
                return EXIT_RELEASE
            code = code if row["end"] == "passed" else EXIT_FAILED
    return code


def report(out: Path, say=print) -> int:
    rows = [json.loads(ln) for ln in (out / "runs.jsonl").read_text(encoding="utf-8").splitlines() if ln.strip()]
    for kind, route in sorted({(r["kind"], r["route"]) for r in rows}):
        mine = [r for r in rows if (r["kind"], r["route"]) == (kind, route)]
        say(f"\n{kind} ({route})")
        for name in dict.fromkeys(r["tree"] for r in mine):
            of = [r for r in mine if r["tree"] == name]
            ok = [r["secs"] for r in of if "secs" in r]
            say(f"  {name}: {sum(r['end'] == 'passed' for r in of)} of {len(of)} runs passed" + (f", median {statistics.median(ok):.1f}s, {min(ok):.1f} to {max(ok):.1f}s" if ok else "")
                + "".join(f"; run {r['n']} {r['end']}" for r in of if r["end"] != "passed"))
        names = list(dict.fromkeys(r["tree"] for r in mine))
        if kind == "asserts":
            last = {r["tree"]: r for r in mine if "assertsRan" in r}
            for name, r in last.items():
                left = r["neverRan"]   # a run that failed stopped there: what came after it says nothing
                say(f"  {name}: {len(r['assertsRan'])} of {r['asserts']} different asserts ran" + (" before it failed" if r["end"] != "passed" else "")
                    + "".join(f"\n      never ran: {x[:150]}" for x in left[:12]) + (f"\n      and {len(left) - 12} more" if len(left) > 12 else ""))
            if len(last) == 2:
                (a, ra), (b, rb) = last.items()
                for x, y, rx, ry in ((a, b, ra, rb), (b, a, rb, ra)):
                    for t in sorted(set(rx["assertsRan"]) - set(ry["assertsRan"])):
                        say(f"  ran in {x} only: {t[:150]}")
                for t in sorted(set(ra["assertsRan"]) & set(rb["assertsRan"])):
                    if ra["assertsRan"][t] != rb["assertsRan"][t]:
                        say(f"  ran {ra['assertsRan'][t]} times in {a}, {rb['assertsRan'][t]} in {b}: {t[:130]}")
            continue
        if len(names) == 2:
            # A pair is two runs of one round of one start of the bench: hours may lie between two starts.
            for n, key in enumerate(dict.fromkeys((r["start"], r["round"]) for r in mine), 1):
                pair = [next((x for x in mine if (x["start"], x["round"], x["tree"]) == (*key, name)), {}) for name in names]
                a, b = pair
                why = unmatched(a, b)
                if not why:
                    say(f"  pair {n}: {names[0]} {a['secs']:.1f}s, {names[1]} {b['secs']:.1f}s, difference {b['secs'] - a['secs']:+.1f}s"
                        f" (cpu {a.get('cpuAvg')}% / {b.get('cpuAvg')}%, free at end {a.get('freeEndMb')} / {b.get('freeEndMb')} MB)")
                else:
                    say(f"  pair {n}: not a matched pair ({why})")
    return 0


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    if argv[:1] == ["_linux"]:
        return run_linux(argv[1], argv[2:])
    if argv[:1] == ["_marked"]:
        run_marked(argv[1], argv[2])
        return 0
    ap = argparse.ArgumentParser(description="Matched timings of the browser-free release gates.", allow_abbrev=False)
    ap.add_argument("what", choices=("gate", "stage", "asserts", "report"))
    ap.add_argument("--tree", action="append", default=[], metavar="NAME=DIR", help="a folder with isabi and isabi-app; give it once per tree")
    ap.add_argument("--out", default=str(Path.home() / ".theo" / "isabi-bench"), help="where runs, logs and saved orders go")
    ap.add_argument("--rounds", type=int, default=3)
    ap.add_argument("--route", choices=("native", "linux"), default="native")
    ap.add_argument("--gate", default=GATE)
    ap.add_argument("--timeout", type=float, default=0.0, help="seconds; default: preflight's own limit")
    args = ap.parse_args(argv)
    if args.what == "report":
        return report(Path(args.out))
    trees = []
    for t in args.tree:
        name, sep, folder = t.partition("=")
        if not sep or not re.fullmatch(r"[\w-]+", name) or not (Path(folder) / "isabi" / "build").is_dir():
            ap.error(f"--tree {t}: want NAME=DIR, DIR holding isabi and isabi-app")
        trees.append((name, Path(folder).resolve()))
    if not trees or len({n for n, _ in trees}) != len(trees) or args.rounds < 1:
        ap.error("give at least one --tree, each with its own name, and one round or more")
    if args.what == "stage" and args.route != "native":
        ap.error("the stage runs as preflight runs it: --route is for gate and asserts")
    return rounds(args.what, trees, Path(args.out), args)


if __name__ == "__main__":
    sys.exit(main())
