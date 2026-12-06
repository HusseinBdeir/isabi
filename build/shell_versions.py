"""Command Center shell versions: MAJOR.MINOR.PATCH, the level chosen by what a release changes (owner 2026-12-06).

Until v19.6.530 every release moved the last number by one. Now each change in a batch has a kind, the batch takes the
highest kind of its changes, exactly one number moves and the numbers to its right go back to 0:

  breaking  MAJOR  19.6.530 -> 20.0.0  every person or device must set up again (pair again, sign in again, enrol
                   Face ID again, a station key typed again, the Home Screen app installed again); saved data moves to
                   a shape the previous version cannot read, or a store is wiped or renamed; older installed versions
                   are cut off on purpose (refused beyond the routine rolling window, or an endpoint they use removed);
                   a screen, feature or workflow people use is removed, or a redesign moves familiar places
  feat      MINOR  19.6.530 -> 19.7.0  something new people can see or use, nothing taken away
  fix       PATCH  19.6.530 -> 19.6.531  fixes, speed, layout, wording, translations, icons, cache fixes, refactors,
                   dependency updates, invisible security hardening

The routine MIN_SYNC_SHELL_VER rolling-window advance is not a breaking change.

A change that does not declare its kind (release_batch.py ship / join --change) is read from its own commits, the
ones not on origin/main, by their Conventional Commit subjects (kind_of_commit). A subject with no known type counts
as fix, so a session on older tooling is never blocked, and the batch says so in its notes.

Releases are counted in shipped versions, not in patch numbers (release_sequence): the MIN_SYNC_SHELL_VER window, a
ticket's age in releases and the floor's advance all read the shell versions shipped on origin/main (the history of
isabi app/sw.js). Below the oldest version that history holds, patch numbers are counted down on that version's own
MAJOR.MINOR line, the rule before levels; across lines nothing is guessed.
Test: build/verify_release_batch.py (section 18v), build/verify_min_shell_parity.py, build/verify_version_claims.py
"""
from __future__ import annotations

import re
import subprocess
from pathlib import Path
from typing import Callable, Iterable

KINDS = ("fix", "feat", "breaking")                       # lowest to highest
LEVEL_OF = {"fix": "patch", "feat": "minor", "breaking": "major", "none": "none"}
_ALIASES = {"patch": "fix", "minor": "feat", "major": "breaking"}
_RANK = {"none": 0, "fix": 1, "feat": 2, "breaking": 3}
VERSION_RE = re.compile(r"^[0-9]+(\.[0-9]+){2}$")
_STAMP_RE = re.compile(rb"isabi-mfg-v([0-9]+(?:\.[0-9]+)*)")
HISTORY_PATH = "app/sw.js"        # in the isabi repo: one commit per shipped shell (sync_app.py's bundle)
HISTORY_MAX_COMMITS = 200         # one bounded read: about 8 MB of sw.js through one cat-file, well under a second
MAX_LAG = 15                      # MIN_SYNC_SHELL_VER may lag this many releases behind the shell (release_batch.py)
TARGET_LAG = 10                   # ...and is advanced to the version shipped this many releases earlier

# Conventional Commit subjects (https://www.conventionalcommits.org): `type(scope)!: text`.
_CC_RE = re.compile(r"^(?P<type>[A-Za-z][A-Za-z0-9_-]*)(?:\([^()\r\n]*\))?(?P<bang>!)?:\s*\S")
_BREAKING_FOOTER_RE = re.compile(r"^BREAKING[ -]CHANGE:", re.M)
FIX_TYPES = frozenset({"fix", "perf", "style", "refactor", "i18n", "a11y", "security", "revert", "chore"})
NONE_TYPES = frozenset({"test", "tests", "docs", "ci", "build"})
MAX_BRANCH_COMMITS = 200


def vt(ver: str) -> tuple[int, ...]:
    return tuple(int(x) for x in str(ver).strip().lstrip("v").split("."))


def fmt(t: Iterable[int]) -> str:
    return ".".join(str(x) for x in t)


def valid(ver: str) -> bool:
    return bool(VERSION_RE.match(str(ver or "").strip()))


def normalize_kind(kind: str) -> str:
    """breaking / feat / fix (or major / minor / patch); ValueError for anything else."""
    k = str(kind or "").strip().lower()
    k = _ALIASES.get(k, k)
    if k not in KINDS:
        raise ValueError(f"unknown change kind {kind!r}: one of {', '.join(KINDS)} (or major, minor, patch)")
    return k


def rank(kind: str) -> int:
    return _RANK.get(str(kind or "").lower(), 0)


def highest(kinds: Iterable[str]) -> str:
    """The highest kind; fix when there is none (a new shell number moves at least the last place)."""
    best = "fix"
    for k in kinds:
        if rank(k) > rank(best):
            best = str(k).lower()
    return best


def bump_tuple(t: tuple[int, ...], kind: str) -> tuple[int, ...]:
    k = normalize_kind(kind)
    if len(t) != 3:          # not a MAJOR.MINOR.PATCH number: only the last place can move
        return (*t[:-1], t[-1] + 1)
    if k == "breaking":
        return (t[0] + 1, 0, 0)
    if k == "feat":
        return (t[0], t[1] + 1, 0)
    return (t[0], t[1], t[2] + 1)


def bump(ver: str, kind: str) -> str:
    """19.6.530 + fix = 19.6.531, + feat = 19.7.0, + breaking = 20.0.0."""
    return fmt(bump_tuple(vt(ver), kind))


def kind_between(old: tuple[int, ...] | str, new: tuple[int, ...] | str) -> str:
    """The kind a move from `old` to `new` stands for (feat for 19.6.530 -> 19.7.0)."""
    a = vt(old) if isinstance(old, str) else tuple(old)
    b = vt(new) if isinstance(new, str) else tuple(new)
    if len(a) == len(b) == 3:
        if b[0] > a[0]:
            return "breaking"
        if b[0] == a[0] and b[1] > a[1]:
            return "feat"
    return "fix"


# ------------------------------------------------------------------------------------------ the kind of a change

def kind_of_commit(subject: str, body: str = "") -> tuple[str, bool]:
    """(kind, known) of one commit: kind is none / fix / feat / breaking; known False = the subject names no type
    listed here, counted as fix (the default, so a session on older tooling is never blocked)."""
    s = str(subject or "").strip()
    if _BREAKING_FOOTER_RE.search(str(body or "")):
        return "breaking", True
    if s.startswith('Revert "'):          # git's own revert subject
        return "fix", True
    m = _CC_RE.match(s)
    if not m:
        return "fix", False
    t = m.group("type").lower()
    known = t == "feat" or t in FIX_TYPES or t in NONE_TYPES
    if not known:   # "Hotfix!: x", "WIP!: x": not a type listed here, so fix by default, never a 20.0.0 by accident
        return "fix", False
    if m.group("bang"):
        return "breaking", True
    if t == "feat":
        return "feat", True
    if t in FIX_TYPES:
        return "fix", True
    return "none", True


def kind_of_commits(commits: list[tuple[str, str]]) -> dict:
    """{"kind", "commit": the subject that set it, "unknown": [subjects counted as fix by default], "count"}. Kind
    "none" when every commit is a test, docs, ci or build change; no commits at all is also "none"."""
    best, why = "none", ""
    unknown: list[str] = []
    for subject, body in commits:
        k, known = kind_of_commit(subject, body)
        if not known:
            unknown.append(str(subject or "").strip()[:120])
        if rank(k) > rank(best):
            best, why = k, str(subject or "").strip()[:120]
    return {"kind": best, "commit": why, "unknown": unknown, "count": len(commits)}


def _git(repo: Path | str, args: list[str], *, data: bytes | None = None, timeout: int = 60) -> subprocess.CompletedProcess | None:
    try:
        return subprocess.run(["git", *args], cwd=str(repo), input=data if data is not None else b"", capture_output=True,
                              timeout=timeout, check=False)
    except Exception:  # noqa: BLE001  (never stops a release: the caller falls back to the rule before levels)
        return None


def branch_commits(repo: Path | str, sha: str, base_ref: str, limit: int = MAX_BRANCH_COMMITS) -> list[tuple[str, str]] | None:
    """(subject, body) of the commits of `sha` not on `base_ref`, merges left out, newest first; None when git cannot
    say (the commit or the base is not known here)."""
    r = _git(repo, ["log", "--no-merges", f"-n{int(limit)}", "--format=%s%x1f%b%x1e", f"{base_ref}..{sha}"])
    if r is None or r.returncode != 0 or not isinstance(r.stdout, bytes):
        return None
    out: list[tuple[str, str]] = []
    for rec in r.stdout.decode("utf-8", errors="replace").split("\x1e"):
        rec = rec.strip("\r\n")
        if not rec.strip():
            continue
        subject, _, body = rec.partition("\x1f")
        out.append((subject.strip(), body))
    return out


# ------------------------------------------------------------------------------------------ releases, counted

def shipped_versions(repo: Path | str, ref: str = "origin/main", path: str = HISTORY_PATH,
                     limit: int = HISTORY_MAX_COMMITS) -> list[str] | None:
    """The distinct shell versions shipped on `ref` (the isabi-mfg-v stamp of `path` at each of its last `limit`
    commits that touched it), highest first. None when the history cannot be read or holds no version. One bounded
    git log and one git cat-file --batch; never raises."""
    r = _git(repo, ["log", f"-n{int(limit)}", "--format=%H", ref, "--", path])
    if r is None or r.returncode != 0 or not isinstance(r.stdout, bytes):
        return None
    shas = [ln.strip() for ln in r.stdout.decode("ascii", errors="replace").splitlines() if ln.strip()]
    if not shas or not all(re.fullmatch(r"[0-9a-f]{40,64}", s) for s in shas):
        return None
    req = "".join(f"{s}:{path}\n" for s in shas).encode("ascii")
    r2 = _git(repo, ["cat-file", "--batch"], data=req, timeout=120)
    if r2 is None or r2.returncode != 0 or not isinstance(r2.stdout, bytes):
        return None
    raw, pos, found = r2.stdout, 0, set()
    for _ in shas:
        nl = raw.find(b"\n", pos)
        if nl < 0:
            break
        head = raw[pos:nl].split()
        pos = nl + 1
        if len(head) != 3:
            continue          # "<name> missing": that commit deleted the file (no content follows)
        try:
            size = int(head[2])
        except ValueError:
            return None
        m = _STAMP_RE.search(raw[pos:pos + min(size, 600)]) if head[1] == b"blob" else None
        pos += size + 1       # the object, then its newline
        if m:
            v = m.group(1).decode("ascii")
            if valid(v):
                found.add(v)
    return sorted(found, key=vt, reverse=True) or None


def release_sequence(lo: str, hi: str, history: Iterable[str] | None) -> tuple[list[str], bool]:
    """The releases above `lo` up to and including `hi`, newest first (`hi` counts even when it is not shipped yet:
    it is the version being released), and whether that list is complete. From `history` (shipped versions); below
    the oldest version it holds, patch numbers count down on that version's own MAJOR.MINOR line when `lo` is on it
    (with no history at all: hi.patch - lo.patch, the rule before levels). Across lines nothing is guessed: the list
    is then a lower bound (complete False)."""
    lo_t, hi_t = vt(lo), vt(hi)
    if hi_t <= lo_t:
        return [], True
    hist = sorted({vt(v) for v in (history or ()) if valid(v)}, reverse=True)
    seq = [hi_t] + [v for v in hist if lo_t < v < hi_t]
    if hist and hist[-1] <= lo_t:     # the history reaches the floor: every release in between is in it
        return [fmt(v) for v in seq], True
    last = seq[-1]
    if len(last) == 3 and len(lo_t) == 3 and last[:2] == lo_t[:2]:
        seq += [(last[0], last[1], p) for p in range(last[2] - 1, lo_t[2], -1)]
        return [fmt(v) for v in seq], True
    return [fmt(v) for v in seq], False


def min_shell_window(floor: str, shell: str, history: Iterable[str] | Callable[[], Iterable[str] | None] | None, *,
                     max_lag: int = MAX_LAG, target_lag: int = TARGET_LAG) -> dict:
    """The MIN_SYNC_SHELL_VER rolling window for a release of `shell` with the floor at `floor`.
    Returns {"lag": releases behind (None when they cannot be counted), "advance": the new floor ("" = keep),
    "note": why the floor is kept without a count ("" = nothing to say), "how": what the count was read from}.
    Lag = the shipped versions above the floor, counting `shell`. Above max_lag the floor moves to the version
    shipped target_lag releases before `shell`. `history` may be a function: it is called only when the patch
    numbers alone cannot settle it (another line, or more than max_lag apart), so the usual release reads no git.
    Raises ValueError when the floor is above the shell."""
    fl, sw = vt(floor), vt(shell)
    if fl > sw:
        raise ValueError(f"MIN_SYNC_SHELL_VER={floor} exceeds sw.js={shell}")
    same_line = len(fl) == len(sw) == 3 and fl[:2] == sw[:2]
    if same_line and sw[2] - fl[2] <= max_lag:
        return {"lag": sw[2] - fl[2], "advance": "", "note": "", "how": "patch numbers"}
    hist = history() if callable(history) else history
    hist = list(hist) if hist else None
    if not hist and not same_line:
        return {"lag": None, "advance": "", "how": "unreadable",
                "note": (f"the shipped versions on origin/main could not be read, so the releases between "
                         f"MIN_SYNC_SHELL_VER {floor} and v{shell} (another MAJOR.MINOR line) cannot be counted: "
                         f"the floor stays at {floor}")}
    seq, complete = release_sequence(floor, shell, hist)
    how = "history" if hist else "patch numbers"
    lag = len(seq)
    if lag <= max_lag:
        if complete:
            return {"lag": lag, "advance": "", "note": "", "how": how}
        return {"lag": None, "advance": "", "how": how,
                "note": (f"the history of origin/main does not reach MIN_SYNC_SHELL_VER {floor} (another MAJOR.MINOR "
                         f"line): at least {lag} releases behind v{shell}, not counted further; the floor stays")}
    idx = min(max(0, target_lag), lag - 1)
    return {"lag": lag, "advance": seq[idx], "note": "", "how": how, "complete": complete}
