"""A release gate's clock runs while it works, not while it queues for this PC's browser (owner 2026-12-08).

Why
---
sync_app.py stops a release gate after 600 s (ISABI_GATE_TIMEOUT_S), and a browser gate first queues for this PC's
one browser slot or a light seat (isabi-app build/_browser_slot.mjs). That queue counted against the limit:
v19.6.433 stopped on verify_shell_gate_and_reload.mjs "did not finish within 600 s" after 394 s queued behind a
peer's suite and 29 s of work (idea of 2026-11-24), and the leader of v19.6.444 lost its sync the same way (576 s).

How
---
run_gate_process gives each gate an empty folder of its own, named in ISABI_GATE_WAIT_DIR. While a process of that
gate queues, _browser_slot.mjs keeps `<pid>.json` there: the waits it has had, the current one still open. The gate's
limit is moved on by the time it spent queued (overlapping waits of two processes counted once), up to
ISABI_GATE_SLOT_WAIT_MAX_S (default 2700 s: the slot's own longest wait), so a gate stuck in the queue still ends.
An isabi-app tree older than this writes nothing, and the limit is what it was. A gate stopped at its limit is ended
with its child processes (the headless browser it started included).

A whole step has the same clock (owner 2026-12-08; a `preflight --full` sync step stopped at its 6,000 s limit with no
gate failed, after one gate queued 1,782 s for the browser). release_batch.py names a folder for the step in
ISABI_STEP_WAIT_DIR; each gate's folder is then made inside it and kept until the step ends, and the step's reader
(WaitReader nested=True) moves the step's limit on by the time its gates queued, overlaps counted once, up to the same
cap. The gate's own process never sees ISABI_STEP_WAIT_DIR.
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import tempfile
import time
from dataclasses import dataclass

WAIT_DIR_ENV = "ISABI_GATE_WAIT_DIR"
STEP_WAIT_DIR_ENV = "ISABI_STEP_WAIT_DIR"
WAIT_MAX_ENV = "ISABI_GATE_SLOT_WAIT_MAX_S"
DEFAULT_WAIT_MAX_S = 2700   # _browser_slot.mjs DEFAULT_BROWSER_SLOT_WAIT_MS: the slot itself gives up after 45 min
WAIT_MAX_CAP_S = 3600
POLL_S = 1.0                # how often the limit is worked out again while a gate runs
DRAIN_AFTER_KILL_S = 30     # output still collected from a gate stopped at its limit


def slot_wait_max_s() -> int:
    """Seconds of queueing that may move a gate's limit: 2700, or ISABI_GATE_SLOT_WAIT_MAX_S (0 to 3600)."""
    raw = (os.environ.get(WAIT_MAX_ENV) or "").strip()
    if raw.isdigit():
        return min(int(raw), WAIT_MAX_CAP_S)
    return DEFAULT_WAIT_MAX_S


def pid_alive(pid: int) -> bool:
    """Is process `pid` still running? (Windows: OpenProcess + exit code; elsewhere signal 0.) Unsure means yes."""
    if pid <= 0:
        return False
    if os.name == "nt":
        import ctypes  # noqa: PLC0415
        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        handle = k32.OpenProcess(0x1000, False, int(pid))   # PROCESS_QUERY_LIMITED_INFORMATION
        if not handle:
            return ctypes.get_last_error() == 5             # access denied: it exists; anything else: gone
        try:
            code = ctypes.c_ulong()
            if not k32.GetExitCodeProcess(handle, ctypes.byref(code)):
                return True
            return code.value == 259                        # STILL_ACTIVE
        finally:
            k32.CloseHandle(handle)
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except OSError:
        return True


class WaitReader:
    """The waits the processes of one gate wrote into its folder. A file that cannot be read this time (being
    replaced) keeps its last good reading. A wait still open in the file of a process that is gone (killed while it
    queued: no clean-up ran) ends when the reader first sees it gone, so it cannot keep moving the gate's limit on.
    `nested`: a step's folder, whose gates each have a folder inside it: the files one level down are read too."""

    def __init__(self, wait_dir: str, *, not_before_ms: float = 0.0, alive=pid_alive, nested: bool = False) -> None:
        self.wait_dir = wait_dir
        self.not_before_ms = float(not_before_ms)
        self._alive = alive
        self._nested = bool(nested)
        self._last: dict[str, tuple[float, list[tuple[float, float]], int]] = {}
        self._gone_at: dict[str, float] = {}

    def _names(self) -> list[str]:
        try:
            top = os.listdir(self.wait_dir)
        except OSError:
            return []
        names = [n for n in top if n.endswith(".json")]
        if self._nested:
            for sub in top:
                sub_path = os.path.join(self.wait_dir, sub)
                if not os.path.isdir(sub_path):
                    continue
                try:
                    names.extend(f"{sub}/{n}" for n in os.listdir(sub_path) if n.endswith(".json"))
                except OSError:
                    continue
        return names

    def _refresh(self) -> None:
        for name in self._names():
            try:
                with open(os.path.join(self.wait_dir, *name.split("/")), "r", encoding="utf-8") as fh:
                    data = json.load(fh)
            except (OSError, ValueError):
                continue
            if not isinstance(data, dict):
                continue
            prior = data.get("priorMs")
            prior_ms = float(prior) if isinstance(prior, (int, float)) and not isinstance(prior, bool) and prior > 0 else 0.0
            waits: list[tuple[float, float]] = []
            for item in data.get("waits") or []:
                if not (isinstance(item, (list, tuple)) and len(item) == 2):
                    continue
                s, e = item
                if not isinstance(s, (int, float)) or isinstance(s, bool) or not isinstance(e, (int, float)) or isinstance(e, bool):
                    continue
                waits.append((float(s), float(e)))
            pid = data.get("pid")
            self._last[name] = (prior_ms, waits, int(pid) if isinstance(pid, int) and not isinstance(pid, bool) else 0)

    def queued_s(self, now_ms: float | None = None) -> float:
        """Seconds this gate has spent queued so far: closed waits plus the open one, overlaps counted once."""
        self._refresh()
        now = time.time() * 1000.0 if now_ms is None else float(now_ms)
        spans: list[tuple[float, float]] = []
        prior_total = 0.0
        for name, (prior_ms, waits, pid) in self._last.items():
            prior_total += prior_ms
            open_end = now
            if any(e <= 0 for _s, e in waits):
                if name not in self._gone_at and not self._alive(pid):
                    self._gone_at[name] = now
                open_end = min(now, self._gone_at.get(name, now))
            for s, e in waits:
                start = max(s, self.not_before_ms)
                end = open_end if e <= 0 else min(e, now)
                if end > start:
                    spans.append((start, end))
        spans.sort()
        total = 0.0
        cur_s = cur_e = None
        for s, e in spans:
            if cur_e is None or s > cur_e:
                if cur_e is not None:
                    total += cur_e - cur_s
                cur_s, cur_e = s, e
            else:
                cur_e = max(cur_e, e)
        if cur_e is not None:
            total += cur_e - cur_s
        return (total + prior_total) / 1000.0


@dataclass
class GateRun:
    args: list[str]
    returncode: int | None   # None: stopped at its limit
    stdout: str
    stderr: str
    elapsed_s: float         # from start to end, queueing included
    queued_s: float          # time its processes queued for the browser
    credited_s: float        # the part of queued_s that moved its limit (at most the cap)
    timed_out: bool


def kill_tree(proc: subprocess.Popen) -> None:
    """End a gate and the processes it started (the browser too): Popen.kill alone leaves a headless Edge behind."""
    try:
        if os.name == "nt":
            subprocess.run(["taskkill", "/F", "/T", "/PID", str(proc.pid)], capture_output=True, timeout=30, check=False)
        if proc.poll() is None:
            proc.kill()
    except (OSError, subprocess.SubprocessError):
        pass


def run_gate_process(cmd: list[str], *, cwd: str, env: dict[str, str], timeout_s: float,
                     wait_max_s: float | None = None, poll_s: float = POLL_S) -> GateRun:
    """Run one gate with `timeout_s` of its own time: time its processes queue for the browser moves the limit on
    (see the module text). Output is collected whole, as subprocess.run(capture_output=True) does."""
    cap = float(slot_wait_max_s() if wait_max_s is None else max(0.0, float(wait_max_s)))
    # Inside the step's folder when a step names one (kept for the step's reader; the step removes it at its end).
    step_dir = str(env.get(STEP_WAIT_DIR_ENV) or "").strip()
    keep_dir = bool(step_dir) and os.path.isdir(step_dir)
    wait_dir = tempfile.mkdtemp(prefix="isabi-gate-wait-", dir=step_dir if keep_dir else None)
    run_env = dict(env)
    run_env.pop(STEP_WAIT_DIR_ENV, None)
    run_env[WAIT_DIR_ENV] = wait_dir
    reader = WaitReader(wait_dir, not_before_ms=time.time() * 1000.0)
    t0 = time.monotonic()
    out, err = "", ""
    timed_out = False
    proc = subprocess.Popen(cmd, cwd=cwd, env=run_env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace")
    try:
        while True:
            credit = min(reader.queued_s(), cap)
            remaining = t0 + float(timeout_s) + credit - time.monotonic()
            if remaining <= 0:
                timed_out = True
                break
            try:
                out, err = proc.communicate(timeout=max(0.05, min(poll_s, remaining)))
                break
            except subprocess.TimeoutExpired:
                continue   # communicate() again keeps what was read so far
        if timed_out:
            kill_tree(proc)
            try:
                out, err = proc.communicate(timeout=DRAIN_AFTER_KILL_S)
            except subprocess.TimeoutExpired:
                out, err = out or "", err or ""
    finally:
        if proc.poll() is None:
            kill_tree(proc)
        queued = reader.queued_s()
        if not keep_dir:
            shutil.rmtree(wait_dir, ignore_errors=True)
    return GateRun(args=list(cmd), returncode=None if timed_out else proc.returncode, stdout=out or "", stderr=err or "",
                   elapsed_s=round(max(0.0, time.monotonic() - t0), 2), queued_s=round(queued, 2),
                   credited_s=round(min(queued, cap), 2), timed_out=timed_out)
