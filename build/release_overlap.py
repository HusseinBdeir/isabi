#!/usr/bin/env python3
"""What a release reused from its preflight, what ran again, and which tools pushes met a running preflight.

Diagnostics only (owner 2026-12-23). A batch log row without `keptGates` could mean that no pass was reused or that
nobody wrote it down, so nobody could say how often a release repeats its checks, or whether a tools push that moved main
had anything to do with it. This module reads and records. It never waits, skips a check, copies a pass, or changes a
ticket, a line entry, a lock, a slot or an exit code. release_batch.py calls it only through _overlap_note, which reads
any failure here as "nothing to say".

  None is unknown. 0 is a proven zero. One is never written for the other.

A replay of 39 releases and 18 tools pushes (12 to 22 December 2026) found that holding tools pushes back for a running
preflight costs more time than it can save, so nothing here holds one.

  python build/release_overlap.py report [--since 2026-12-24] [--json]

Off: ISABI_OVERLAP_NOTES=off. Its own log, newest 2,000 rows, no names: ~/.theo/isabi-release-overlap.jsonl
(ISABI_OVERLAP_LOG)."""
from __future__ import annotations

import argparse
import contextlib
import datetime as dt
import json
import os
import re
import subprocess
import sys
import time
import uuid
from pathlib import Path

V = 1
MAX_ROWS = 2000
PATHS_MAX = 20
ENV_OFF = "ISABI_OVERLAP_NOTES"
ENV_LOG = "ISABI_OVERLAP_LOG"
PASS_MAX_AGE_H = 6          # release_batch.py PASS_MAX_AGE_H: an older pass had to run again
CLOCK_SLACK_S = 300
OPEN_MAX_S = 8 * 3600       # release_batch.py PREFLIGHT_HOST_SLOT_MAX_AGE_MS: no preflight runs longer
LOCK_TRY_S = 0.5            # twice in one command at most
GIT_BUDGET_S = 4.0          # for every git call of one release row together
_LOCK_AT = 0x7FFF0000       # one byte far past the end of the log: locks writers, never the rows a reader reads
# The runner's own words for what a take could reuse (release_batch.py _take_pre_lock_checks, _exact_ready_cat).
REASONS = frozenset({"exact", "transferred", "trees", "multi", "micro_lane", "no_ticket", "coverage", "passes_absent",
                     "passes_expired", "passes_undated", "age", "main_moved", "unknown"})
# What sync_app.py runs on the finished bundle in every sync, whatever was kept (its POST_SYNC_ONLY_GATES).
POST_SYNC = frozenset({"isabi/build/verify_deployed_shell.py", "isabi/build/verify_min_shell_parity.py",
                       "isabi/build/verify_bundle_minify_and_i18n.py"})
RESULTS = frozenset({"PASSED", "CLASH", "FAILED", "BATTERY", "NOTHING", "ERROR"})
_SHA_RE = re.compile(r"[0-9a-f]{40,64}")
_RUN_RE = re.compile(r"[0-9a-f]{16}")
_KINDS = ("site", "app")


def on() -> bool:
    return (os.environ.get(ENV_OFF) or "").strip().lower() not in ("off", "0", "false", "no")


def log_path() -> Path:
    raw = (os.environ.get(ENV_LOG) or "").strip()
    if raw:
        return Path(raw)
    beside = (os.environ.get("ISABI_RELEASE_BATCH_LOG") or "").strip()   # a test that moves the batch log moves this too
    return (Path(beside).parent if beside else Path.home() / ".theo") / "isabi-release-overlap.jsonl"


def _now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _time(raw: object) -> dt.datetime | None:
    if not isinstance(raw, str) or not raw:
        return None
    try:
        at = dt.datetime.fromisoformat(raw.replace("Z", "+00:00"))
        return (at if at.tzinfo is not None else at.replace(tzinfo=dt.timezone.utc)).astimezone(dt.timezone.utc)
    except (ValueError, OverflowError):
        return None


def _count(raw: object) -> int | None:
    return raw if isinstance(raw, int) and not isinstance(raw, bool) and raw >= 0 else None


def _shas(raw: object) -> dict[str, str] | None:
    """{"app", "site"} when both are full commit names, else None."""
    if not isinstance(raw, dict):
        return None
    out = {k: raw.get(k) for k in _KINDS}
    return out if all(isinstance(v, str) and _SHA_RE.fullmatch(v) for v in out.values()) else None


def _json(path: object) -> object:
    """The JSON in a file, or None when it is missing, unreadable or not JSON."""
    try:
        return json.loads(Path(path).read_bytes().decode("utf-8"))   # type: ignore[arg-type]
    except (OSError, ValueError, TypeError, RecursionError):
        return None


# ------------------------------------------------------------------------------------------------- the overlap log

@contextlib.contextmanager
def _locked(fd: int):
    """True while this process alone holds the log. The system frees the lock when a process dies, so it is never stale;
    a log that stays busy for LOCK_TRY_S gives False. The lock is on the log itself: no second file is made."""
    held = False
    end = time.monotonic() + LOCK_TRY_S
    if os.name == "nt":
        import msvcrt

        def lock(mode: int) -> None:
            os.lseek(fd, _LOCK_AT, os.SEEK_SET)
            msvcrt.locking(fd, mode, 1)
        take, give = (lambda: lock(msvcrt.LK_NBLCK)), (lambda: lock(msvcrt.LK_UNLCK))
    else:
        import fcntl
        take, give = (lambda: fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)), (lambda: fcntl.flock(fd, fcntl.LOCK_UN))
    while not held:
        try:
            take()
            held = True
        except OSError:
            if time.monotonic() >= end:
                break
            time.sleep(0.01)
    try:
        yield held
    finally:
        if held:
            with contextlib.suppress(OSError):
                give()


def _read_all(fd: int) -> bytes:
    os.lseek(fd, 0, os.SEEK_SET)
    parts = []
    while chunk := os.read(fd, 1 << 20):
        parts.append(chunk)
    return b"".join(parts)


def _write_at(fd: int, pos: int, data: bytes) -> None:
    os.lseek(fd, pos, os.SEEK_SET)
    while data:
        data = data[os.write(fd, data):]


_FLAGS = getattr(os, "O_BINARY", 0) | getattr(os, "O_NOINHERIT", 0)


def append(row: dict) -> bool:
    """One row at the end of the log, which keeps its newest MAX_ROWS. False when nothing was written."""
    if not on() or not isinstance(row, dict):
        return False
    try:
        data = (json.dumps(row, separators=(",", ":")) + "\n").encode("ascii")
        path = log_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        fd = os.open(path, os.O_RDWR | os.O_CREAT | _FLAGS, 0o600)
        try:
            with _locked(fd) as held:
                if not held:
                    return False
                old = _read_all(fd)
                lines = old.splitlines(keepends=True)
                if len(lines) >= MAX_ROWS:
                    new = b"".join(ln if ln.endswith(b"\n") else ln + b"\n" for ln in lines[len(lines) - MAX_ROWS + 1:]) + data
                    _write_at(fd, 0, new)
                    os.ftruncate(fd, len(new))
                else:   # a writer that was cut off may have left half a line: it stays a bad row of its own
                    _write_at(fd, len(old), (b"" if not old or old.endswith(b"\n") else b"\n") + data)
                return True
        finally:
            os.close(fd)
    except (OSError, ValueError, TypeError, RecursionError):
        return False


def _rows(raw: bytes) -> tuple[list[dict], int]:
    rows, bad = [], 0
    for line in raw.splitlines():
        if not line.strip():
            continue
        try:
            row = json.loads(line.decode("utf-8"))
        except (ValueError, RecursionError):
            row = None
        if isinstance(row, dict):
            rows.append(row)
        else:
            bad += 1
    return rows, bad


def read_rows(path: object = None) -> dict:
    """{"rows", "bad"}: the version 1 rows of the overlap log and how many lines are none. No file: no rows. A file that
    cannot be read: both None."""
    try:
        fd = os.open(Path(path) if path is not None else log_path(), os.O_RDONLY | _FLAGS)   # type: ignore[arg-type]
    except FileNotFoundError:
        return {"rows": [], "bad": 0}
    except (OSError, ValueError, TypeError):
        return {"rows": None, "bad": None}
    try:
        with _locked(fd) as held:
            if not held:
                return {"rows": None, "bad": None}
            rows, bad = _rows(_read_all(fd))
    except OSError:
        return {"rows": None, "bad": None}
    finally:
        os.close(fd)
    good = [r for r in rows if r.get("v") == V and not isinstance(r.get("v"), bool)]
    return {"rows": good, "bad": bad + len(rows) - len(good)}


def preflight_started(base: dict, run: str = "") -> str:
    """A preflight holds its host slot and begins its long steps on this main. `run` again: it began again on a new one."""
    if not on():
        return ""
    rid = run if isinstance(run, str) and _RUN_RE.fullmatch(run) else uuid.uuid4().hex[:16]
    row = {"v": V, "event": "preflight_started", "run": rid, "pid": os.getpid(),
           "base": _shas(base) or {"app": None, "site": None}, "at": _now_iso()}
    return rid if append(row) else ""


def preflight_ended(run: str, result: str) -> None:
    if on() and isinstance(run, str) and _RUN_RE.fullmatch(run):
        append({"v": V, "event": "preflight_ended", "run": run,
                "result": result if isinstance(result, str) and result in RESULTS else "ERROR", "at": _now_iso()})


# ------------------------------------------------------------------------------------- a tools push and the preflights

def _unknown_overlap() -> dict:
    return {"state": "unknown", "same": None, "other": None, "unclear": None}


def overlap(slots_dir: object, mains: dict, *, pid_alive, stale_ms: int, now_ms: int | None = None) -> dict:
    """How many preflights hold a host slot now, by the main they check: the `same` as `mains`, an `other` one, or
    `unclear` (an older runner, a file that cannot be read). Reads only: a stale slot is left for the runner to clear."""
    want = _shas(mains)
    if not on() or want is None:
        return _unknown_overlap()
    try:
        files = [p for p in Path(slots_dir).iterdir() if p.name.endswith(".json")]   # type: ignore[arg-type]
    except FileNotFoundError:
        files = []
    except (OSError, TypeError, ValueError):
        return _unknown_overlap()
    got = read_rows()
    if got["rows"] is None:
        return _unknown_overlap()
    ended = {r.get("run") for r in got["rows"] if r.get("event") == "preflight_ended"}
    newest: dict[int, dict] = {}
    for r in got["rows"]:
        if r.get("event") == "preflight_started" and _count(r.get("pid")):
            newest[r["pid"]] = r
    newest = {pid: r for pid, r in newest.items() if r.get("run") not in ended}   # an older run of that number is over too
    now = int(time.time() * 1000) if now_ms is None else now_ms
    out = {"state": "read", "same": 0, "other": 0, "unclear": 0}
    slots: set[int] = set()
    try:
        for p in files:
            try:
                age_ms = now - int(p.stat().st_mtime * 1000)
            except FileNotFoundError:   # its preflight ended meanwhile
                continue
            if age_ms > stale_ms:
                continue
            doc = _json(p)
            doc = doc if isinstance(doc, dict) else {}
            running, sure = doc.get("state") == "running", doc.get("committed")
            if doc.get("withdrawn") is True or doc.get("state") == "waiting" or (running and sure is False):
                continue
            if not running or sure is not True or not _count(doc.get("pid")):
                out["unclear"] += p.exists()   # it says nothing a runner writes; one that is gone ended meanwhile
                continue
            if not pid_alive(doc["pid"]):
                continue
            slots.add(doc["pid"])
            row = newest.get(doc["pid"]) or {}
            base, began, at = _shas(row.get("base")), _count(doc.get("startedMs")), _time(row.get("at"))
            if age_ms < -CLOCK_SLACK_S * 1000 or (base and began and at and at.timestamp() * 1000 + 5000 < began):
                base = None   # the clock was set back, or the row is from before this slot: another process had this number
            out["unclear" if base is None else "same" if base == want else "other"] += 1
        for pid, row in newest.items():   # it began and has not ended, but holds no slot (the throttle is off): not a zero
            at = _time(row.get("at"))
            if pid not in slots and at and abs(now / 1000 - at.timestamp()) <= OPEN_MAX_S and pid_alive(pid):
                out["unclear"] += 1
    except Exception:  # noqa: BLE001 - pid_alive is the caller's; anything unread makes the count unknown, not smaller
        return _unknown_overlap()
    return out


def notice(ov: object) -> str:
    n = _count(ov.get("same")) if isinstance(ov, dict) else None
    if not on() or not n:
        return ""
    who = "a preflight is" if n == 1 else f"{n} preflights are"
    return (f"note: {who} running on this same main. If this push lands before that release takes the lock, some of its "
            "checks may run again. Nothing waits for it.")


# --------------------------------------------------------------------------------------------- what a release reused

def _passes(path: object) -> dict[str, dict] | None:
    doc = _json(path) if path is not None else None
    gates = doc.get("gates") if isinstance(doc, dict) and doc.get("v") == 1 else None
    if not isinstance(gates, dict) or not all(isinstance(v, dict) for v in gates.values()):
        return None
    return gates


def _repeats(ran: dict | None, before_lock: dict | None, cut: dt.datetime | None, now: dt.datetime,
             first_run: bool) -> tuple[int | None, int | None]:
    if ran == {}:
        return 0, 0
    if ran is None or before_lock is None or cut is None:
        return None, None
    total = fresh = 0
    for key in ran.keys() & before_lock.keys():
        at = _time(before_lock[key].get("at"))
        if at is None or (at >= cut and not first_run):   # an earlier run of this lock may have dated the pass anew
            return None, None
        if at < cut:
            total += 1
            fresh += -CLOCK_SLACK_S <= (now - at).total_seconds() <= PASS_MAX_AGE_H * 3600
    return total, fresh


def _only_post_sync(timed: object) -> bool:
    """Do the slowest-gates timings show that nothing ran but the checks of the finished bundle? Only when they name one
    (a sync that stopped early names none) and the list has room for more names than those (ISABI_GATE_TOP_N, read as
    sync_app.py reads it: 10 unless it is 1 or more): a shorter one may have left a gate out."""
    raw = (os.environ.get("ISABI_GATE_TOP_N") or "").strip()
    room = int(raw) if raw.isascii() and raw.isdigit() and int(raw) >= 1 else 10
    return isinstance(timed, dict) and bool(timed) and timed.keys() <= POST_SYNC and room > len(POST_SYNC)


def sync_counts(prev: object, *, telemetry: object, offered: object, passes_out: object, preflight_passes: object,
                before: object, now: object = None, whole: bool = False) -> dict:
    """One run of sync_app.py under a release's lock, added to the runs before it (`prev`). `ran` counts gates that ran
    and passed (sync_app.py's own list of this run); `repeated`, those of them this change's preflight had passed before
    the lock; `repeatedFresh`, the part of those whose pass was still young enough to count at `now` (the run's start).
    `whole`: its gates were not asked for at all, because the whole step had passed on these same trees. A run that was
    not counted (`uncounted` in `prev`) leaves nothing to add to: the release stays uncounted."""
    prev = prev if isinstance(prev, dict) else {}
    if prev.get("uncounted"):
        return {"uncounted": True}
    runs = _count(prev.get("syncRuns")) or 0
    tel = _json(telemetry) if telemetry is not None else None
    kept = None
    if isinstance(tel, dict) and isinstance(tel.get("syncTiers"), dict):   # written whole: a count left out is a zero
        kept = _count(tel["keptGates"]) if "keptGates" in tel else 0
    out = _passes(passes_out)
    if out is None and kept is not None and passes_out is not None and not os.path.lexists(str(passes_out)) \
            and _only_post_sync(tel.get("gateSecsTop")):
        out = {}   # sync_app.py writes no list when no gate passed; its timings prove that none ran
    at = _time(now.isoformat() if isinstance(now, dt.datetime) else now) or dt.datetime.now(dt.timezone.utc)
    total, fresh = _repeats(out, _passes(preflight_passes), _time(before), at, first_run=not runs)
    this = {"ran": None if out is None else len(out), "repeated": total, "repeatedFresh": fresh}

    def add(key: str) -> int | None:
        if not runs:
            return this[key]
        was = _count(prev.get(key))
        return None if was is None or this[key] is None else was + this[key]

    return {"syncRuns": runs + 1, "whole": bool(whole) and (not runs or prev.get("whole") is True), "offered": _count(offered), "kept": kept, **{k: add(k) for k in this}}


def _git(repo: object, until: float, *args: str) -> tuple[int, bytes]:
    flags = {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0)} if os.name == "nt" else {}
    r = subprocess.run(["git", "--no-optional-locks", "-C", str(repo), *args], stdin=subprocess.DEVNULL, capture_output=True,
                       timeout=max(0.05, until - time.monotonic()), check=False, **flags)
    return r.returncode, r.stdout


def gained(repo: object, old: object, new: object, until: float | None = None) -> dict:
    """What main gained from `old` to `new`, read from git: which files changed, never why a check ran."""
    unknown = {"kind": "unknown", "files": None, "paths": None}
    if not all(isinstance(x, str) and _SHA_RE.fullmatch(x) for x in (old, new)):
        return unknown
    if old == new:
        return {"kind": "none", "files": 0, "paths": []}
    until = time.monotonic() + GIT_BUDGET_S if until is None else until
    try:
        if _git(repo, until, "merge-base", "--is-ancestor", str(old), str(new))[0] != 0:
            return unknown
        rc, raw = _git(repo, until, "diff", "--name-only", "--no-renames", "-z", str(old), str(new))
    except (OSError, subprocess.SubprocessError, ValueError):
        return unknown
    if rc != 0:
        return unknown
    paths = sorted(p for p in raw.decode("utf-8", errors="replace").split("\0") if p)
    kind = "none" if not paths else "build_only" if all(p.startswith("build/") for p in paths) else "other_files"
    return {"kind": kind, "files": len(paths), "paths": paths[:PATHS_MAX]}


def release_reuse(batch: dict, state: dict, repos: dict) -> dict:
    """`passReuse` on a release row. `reason` is the word the runner itself recorded when it took the batch."""
    batch, state, repos = (x if isinstance(x, dict) else {} for x in (batch, state, repos))
    pre = batch.get("preLock") if isinstance(batch.get("preLock"), dict) else {}
    word = pre.get("reuse")
    reused = state.get("reused") if isinstance(state.get("reused"), list) else []
    counts = state.get("passReuse") if isinstance(state.get("passReuse"), dict) else {}
    sync = "unknown" if counts.get("uncounted") or not _count(counts.get("syncRuns")) else "reused" if counts.get("whole") is True else "ran"
    secs = state.get("secs")

    def steps(prefix: str) -> dict:
        if not isinstance(secs, dict):
            return {"kept": None, "ran": None}
        mine = [k for k in secs if isinstance(k, str) and k.startswith(prefix)]
        # A step that was reused took 0 seconds; one asked for again since (--from) took time after all.
        kept = sum(k in reused and secs[k] == 0 and secs[k] is not False for k in mine)
        return {"kept": kept, "ran": len(mine) - kept}

    entries = batch.get("entries") if isinstance(batch.get("entries"), list) else []
    one = entries[0] if len(entries) == 1 and isinstance(entries[0], dict) else {}
    ticket = one.get("ticket") if isinstance(one.get("ticket"), dict) else {}
    was, base = ticket.get("main"), batch.get("base")
    until = time.monotonic() + GIT_BUDGET_S
    moved = {k: gained(repos.get(k), was.get(k), base.get(k), until) for k in _KINDS} if isinstance(was, dict) and isinstance(base, dict) else None
    return {"v": V, "reason": word if isinstance(word, str) and word in REASONS else "unknown", "sync": sync,
            # What a second run under the lock kept may be what the first one ran: only a single run's count says what was
            # reused from before the lock.
            **{k: _count(counts.get(k)) if sync == "ran" and (counts["syncRuns"] == 1 or k not in ("offered", "kept")) else None
               for k in ("syncRuns", "offered", "kept", "ran", "repeated", "repeatedFresh")},
            "steps": {"main": steps("main:"), "gates": steps("gates:")}, "gained": moved}


# ------------------------------------------------------------------------------------------------------- the report

def _one_kind(moved: object) -> str:
    kinds = {(moved.get(k) or {}).get("kind") if isinstance(moved.get(k), dict) else "unknown" for k in _KINDS} \
        if isinstance(moved, dict) else {"unknown"}
    for k in ("unknown", "other_files", "build_only"):
        if k in kinds:
            return k
    return "none" if kinds == {"none"} else "unknown"


def _sum(values: list) -> int | None:
    known = [v for v in values if v is not None]
    return sum(known) if known else None   # what is known of it; the rows that do not say are counted beside it


def _tally(words: list[str]) -> dict[str, int]:
    return {w: words.count(w) for w in sorted(set(words))}


def report(batch_log: object, overlap_log: object = None, since: str = "") -> dict:
    """Counts of what was recorded. A row from before this module says nothing and is counted as not recorded."""
    try:
        rows, bad = _rows(Path(batch_log).read_bytes())   # type: ignore[arg-type]
    except FileNotFoundError:
        rows, bad = [], 0
    except (OSError, ValueError, TypeError):
        rows, bad = [], None
    cut = _time(since)
    if cut is None and since:   # a bare date
        cut = _time(f"{since}T00:00:00Z")
    late = [r for r in rows if cut is None or ((at := _time(r.get("at"))) is not None and at >= cut)]
    rel = [r for r in late if not r.get("event") and "lockSecs" in r]   # a release of the site alone has no version
    tools = [r for r in late if r.get("event") == "tools_lane"]
    every_push = [at for r in rows if r.get("event") == "tools_lane" and (at := _time(r.get("at"))) is not None]
    noted = [(r, r["passReuse"]) for r in rel if isinstance(r.get("passReuse"), dict)]
    met = [r["overlap"] for r in tools if isinstance(r.get("overlap"), dict)]
    log = read_rows(overlap_log)
    mine = [r for r in log["rows"] or [] if cut is None or ((at := _time(r.get("at"))) is not None and at >= cut)]
    begun = {r.get("run") for r in mine if r.get("event") == "preflight_started"}
    ended = {r.get("run"): str(r.get("result")) for r in mine if r.get("event") == "preflight_ended"}
    pairs = []
    for r, p in noted:
        entries = r.get("entries") if isinstance(r.get("entries"), list) else []
        starts = [_time(e.get("preflightStartAt")) for e in entries if isinstance(e, dict)]
        start, take = min((s for s in starts if s), default=None), _time(r.get("takenAt"))
        if start is None or take is None:
            continue
        n = sum(start < at <= take for at in every_push)
        pairs.append({"version": r.get("version"), "pushes": n, "repeated": _count(p.get("repeated")),
                      "repeatedFresh": _count(p.get("repeatedFresh")), "lockSecs": r.get("lockSecs")})
    if bad is None:   # the batch log could not be read: no count of it is a zero
        rel_out, tools_out, pairs = None, None, None
    else:
        rel_out, tools_out = {
                     "total": len(rel), "recorded": len(noted), "notRecorded": len(rel) - len(noted),
                     "provenZeroKept": sum(_count(p.get("kept")) == 0 for _r, p in noted),
                     "syncReused": sum(p.get("sync") == "reused" for _r, p in noted),
                     "unknownKept": sum(_count(p.get("kept")) is None and p.get("sync") != "reused" for _r, p in noted),
                     "repeated": _sum([_count(p.get("repeated")) for _r, p in noted]),
                     "repeatedUnknown": sum(_count(p.get("repeated")) is None and p.get("sync") != "reused" for _r, p in noted),
                     "repeatedFresh": _sum([_count(p.get("repeatedFresh")) for _r, p in noted]),
                     "byReason": _tally([str(p.get("reason")) for _r, p in noted]),
                     "byGained": _tally([_one_kind(p["gained"]) if p.get("gained") is not None else "not_compared" for _r, p in noted]),
        }, {
                        "total": len(tools), "recorded": len(met), "notRecorded": len(tools) - len(met),
                        "sameBase": sum((_count(o.get("same")) or 0) >= 1 for o in met),
                        "otherBase": sum((_count(o.get("other")) or 0) >= 1 for o in met),
                        "unclear": sum((_count(o.get("unclear")) or 0) >= 1 for o in met),
                        "unknown": sum(o.get("state") != "read" for o in met),
        }
    pf_out = None if log["rows"] is None else {
        "started": len(begun), "ended": len(begun & ended.keys()), "openOrLost": len(begun - ended.keys()),
        "byResult": _tally([v for k, v in ended.items() if k in begun])}
    return {"releases": rel_out, "toolsPushes": tools_out, "preflights": pf_out, "pairs": pairs,
            "badRows": {"batchLog": bad, "overlapLog": log["bad"]}}


def _text(rep: dict) -> str:
    def say(v: object) -> str:
        return "unknown" if v is None else str(v)
    r, t, p, lines = rep["releases"], rep["toolsPushes"], rep["preflights"], []
    if r is None or t is None:
        lines.append("The batch log could not be read: releases and tools pushes are unknown.")
    else:
        lines += [
            f"Releases: {r['total']}. Reuse recorded on {r['recorded']}, not recorded on {r['notRecorded']} (older rows, nothing assumed).",
            f"  The whole sync step had passed already: {r['syncReused']}. No gate reused, proven: {r['provenZeroKept']}. "
            f"Reuse unknown: {r['unknownKept']}.",
            f"  Gates that passed in the preflight and ran again: {say(r['repeated'])} (their pass still counted: "
            f"{say(r['repeatedFresh'])}); not known for {r['repeatedUnknown']} release(s).",
            f"  What the runner recorded: {r['byReason'] or 'nothing'}. What main gained since the preflight: {r['byGained'] or 'nothing'}.",
            f"Tools pushes: {t['total']}. Overlap recorded on {t['recorded']}. A preflight ran on the same main for {t['sameBase']}, "
            f"on another for {t['otherBase']}, unclear for {t['unclear']}, unknown for {t['unknown']}.",
        ]
    lines.append("The overlap log could not be read: preflights are unknown." if p is None else
                 f"Preflights that took a host slot: {p['started']}. Ended: {p['ended']} {p['byResult'] or ''}. No end on record: "
                 f"{p['openOrLost']}.")
    for x in rep["pairs"] or []:
        if x["pushes"]:
            name = f"v{x['version']}" if x["version"] else "a release of the site alone"
            lines.append(f"  {name}: {x['pushes']} tools push(es) between its preflight's start and its lock; ran again "
                         f"{say(x['repeated'])}, pass still counted {say(x['repeatedFresh'])}; lock {say(x['lockSecs'])} s")
    lines.append(f"Lines that could not be read: batch log {say(rep['badRows']['batchLog'])}, overlap log "
                 f"{say(rep['badRows']['overlapLog'])}.")
    lines.append("These are observations. They do not show that a push caused a check to run again, or what waiting would have saved.")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="build/release_overlap.py", allow_abbrev=False,
                                 description="What releases reused and which tools pushes met a preflight. Reads only.")
    sub = ap.add_subparsers(dest="cmd", required=True)
    rp = sub.add_parser("report", allow_abbrev=False, help="counts from the batch log and the overlap log")
    rp.add_argument("--since", default="", help="only rows from this UTC date or time on")
    rp.add_argument("--batch-log", default=os.environ.get("ISABI_RELEASE_BATCH_LOG") or str(Path.home() / ".theo" / "isabi-release-batches.log"))
    rp.add_argument("--overlap-log", default=None)
    rp.add_argument("--json", action="store_true")
    args = ap.parse_args(argv)
    if args.since and _time(args.since) is None and _time(f"{args.since}T00:00:00Z") is None:
        ap.error("--since takes a UTC date (2026-12-24) or time (2026-12-24T08:00:00Z)")
    rep = report(args.batch_log, args.overlap_log, args.since)
    print(json.dumps(rep, indent=1) if args.json else _text(rep))
    return 0


if __name__ == "__main__":
    sys.exit(main())
