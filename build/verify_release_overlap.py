"""Contract verification suite for build/release_overlap.py (written from contract.md alone).

Offline and isolated: standard-library Python 3.12 only, disposable temporary directories
and throwaway git repositories, ISABI_OVERLAP_LOG scoped inside each test temp folder.
Never touches ~/.theo, live queues, locks, browsers, or the network.

Usage:
  python -B build/verify_release_overlap.py [--module-dir PATH]

Output:
  One "PASS <name>" or "FAIL <name>: <detail>" line per check, ending with "N/N passed".
  Exits 0 when every check passes, 1 on any failure.
"""
from __future__ import annotations

import argparse
import collections
import contextlib
import datetime as dt
import importlib.util
import io
import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile
import time
from unittest.mock import patch

sys.stdout.reconfigure(encoding="utf-8")

BUILD_DIR = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(BUILD_DIR))

from _fixture_git import fixture_command, configure_fixture  # noqa: E402
EXPECTED_REASONS = {
    "exact", "transferred", "trees", "multi", "micro_lane", "no_ticket",
    "coverage", "passes_absent", "passes_expired", "passes_undated",
    "age", "main_moved", "unknown",
}
EXPECTED_RESULTS = {"PASSED", "CLASH", "FAILED", "BATTERY", "NOTHING", "ERROR"}

SHA_A1 = "a" * 40
SHA_S1 = "b" * 40
SHA_A2 = "c" * 40
SHA_S2 = "d" * 40
SHA64_A = "0123456789abcdef" * 4
SHA64_S = "fedcba9876543210" * 4

CHECKS: list[tuple[bool, str]] = []


def check(ok: bool, name: str, detail: str = "") -> None:
    passed = bool(ok)
    CHECKS.append((passed, name))
    if passed:
        print(f"PASS {name}", flush=True)
    else:
        suffix = f": {detail}" if detail else ""
        print(f"FAIL {name}{suffix}", flush=True)


def load_module(module_dir: pathlib.Path):
    target = module_dir / "release_overlap.py"
    if not target.is_file():
        raise FileNotFoundError(f"release_overlap.py not found in {module_dir}")
    spec = importlib.util.spec_from_file_location("release_overlap", str(target))
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load module spec from {target}")
    mod = importlib.util.module_from_spec(spec)
    sys.modules["release_overlap"] = mod
    spec.loader.exec_module(mod)
    return mod


@contextlib.contextmanager
def scoped_env(updates: dict[str, str | None]):
    saved = {k: os.environ.get(k) for k in updates}
    try:
        for k, v in updates.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        yield
    finally:
        for k, prev in saved.items():
            if prev is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = prev


@contextlib.contextmanager
def isolated_case():
    with tempfile.TemporaryDirectory(prefix="overlap-test-") as raw:
        root = pathlib.Path(raw)
        log = root / "overlap" / "overlap.jsonl"
        log.parent.mkdir(parents=True, exist_ok=True)
        with scoped_env({
            "ISABI_OVERLAP_LOG": str(log),
            "ISABI_OVERLAP_NOTES": None,
            "ISABI_RELEASE_BATCH_LOG": None,
            "ISABI_GATE_TOP_N": None,
        }):
            yield root, log


def write_json(path: pathlib.Path, obj: object) -> pathlib.Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj), encoding="utf-8")
    return path


def set_mtime_ms(path: pathlib.Path, mtime_ms: int) -> None:
    t = mtime_ms / 1000.0
    os.utime(path, (t, t))


def run_git(repo: pathlib.Path, *args: str) -> str:
    env = dict(
        os.environ,
        GIT_AUTHOR_NAME="test-actor",
        GIT_AUTHOR_EMAIL="test@example.invalid",
        GIT_COMMITTER_NAME="test-actor",
        GIT_COMMITTER_EMAIL="test@example.invalid",
        GIT_CONFIG_NOSYSTEM="1",
    )
    res = subprocess.run(
        ["git", *args],
        cwd=str(repo),
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=True,
        env=env,
    )
    return res.stdout.strip()


def init_repo(repo: pathlib.Path) -> str:
    repo.mkdir(parents=True, exist_ok=True)
    run_git(repo, *fixture_command("init", repo), "-q", "-b", "main")
    configure_fixture(repo)
    run_git(repo, "config", "core.autocrlf", "false")
    run_git(repo, "config", "core.quotepath", "false")
    (repo / "README.txt").write_text("seed\n", encoding="utf-8")
    run_git(repo, "add", "README.txt")
    run_git(repo, "commit", "-q", "-m", "seed")
    return run_git(repo, "rev-parse", "HEAD")


def commit_files(repo: pathlib.Path, files: dict[str, str | None], msg: str) -> str:
    for rel, body in files.items():
        p = repo / rel
        if body is None:
            if p.exists():
                p.unlink()
        else:
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(body, encoding="utf-8")
    run_git(repo, "add", "-A")
    run_git(repo, "commit", "-q", "-m", msg)
    return run_git(repo, "rev-parse", "HEAD")


def snapshot_tree(root: pathlib.Path, *, exclude: set[pathlib.Path] | None = None) -> dict[str, tuple[bytes, int]]:
    excl = {p.resolve() for p in (exclude or set())}
    snap: dict[str, tuple[bytes, int]] = {}
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames.sort()
        for fname in sorted(filenames):
            full = pathlib.Path(dirpath) / fname
            if full.resolve() in excl:
                continue
            rel = full.relative_to(root).as_posix()
            st = full.stat()
            snap[rel] = (full.read_bytes(), st.st_mtime_ns)
    return snap


# ---------------------------------------------------------------------------
# Test Groups
# ---------------------------------------------------------------------------

def test_constants_and_exports(M) -> None:
    check(getattr(M, "V", None) == 1, "const V == 1", f"got {getattr(M, 'V', None)!r}")
    check(getattr(M, "MAX_ROWS", None) == 2000, "const MAX_ROWS == 2000", f"got {getattr(M, 'MAX_ROWS', None)!r}")
    check(getattr(M, "PATHS_MAX", None) == 20, "const PATHS_MAX == 20", f"got {getattr(M, 'PATHS_MAX', None)!r}")
    check(getattr(M, "ENV_OFF", None) == "ISABI_OVERLAP_NOTES", "const ENV_OFF", f"got {getattr(M, 'ENV_OFF', None)!r}")
    check(getattr(M, "ENV_LOG", None) == "ISABI_OVERLAP_LOG", "const ENV_LOG", f"got {getattr(M, 'ENV_LOG', None)!r}")
    check(set(getattr(M, "REASONS", ())) == EXPECTED_REASONS, "const REASONS exact set",
          f"got {getattr(M, 'REASONS', None)!r}")
    check(set(getattr(M, "RESULTS", ())) == EXPECTED_RESULTS, "const RESULTS exact set",
          f"got {getattr(M, 'RESULTS', None)!r}")

    required_fns = (
        "on", "log_path", "append", "read_rows", "preflight_started", "preflight_ended",
        "overlap", "notice", "sync_counts", "gained", "release_reuse", "report", "main",
    )
    missing = [fn for fn in required_fns if not callable(getattr(M, fn, None))]
    check(not missing, "all contract functions exported", f"missing {missing}")


def test_off_switch_and_log_path(M) -> None:
    with isolated_case() as (root, log):
        # Enabled values
        enabled_ok = True
        for val in (None, "", "on", "1", "true", "yes", "ON"):
            with scoped_env({"ISABI_OVERLAP_NOTES": val}):
                if M.on() is not True:
                    enabled_ok = False
        check(enabled_ok, "on() true when unset or enabled")

        # Off values (any case)
        off_vals = ("off", "OFF", "Off", "0", "false", "FALSE", "False", "no", "NO", "No")
        bad_off = []
        for val in off_vals:
            with scoped_env({"ISABI_OVERLAP_NOTES": val}):
                if M.on() is not False:
                    bad_off.append(val)
        check(not bad_off, "on() false for off/0/false/no in any case", f"failed for {bad_off}")

        # log_path() order (Contract v2 #8): ISABI_OVERLAP_LOG > beside ISABI_RELEASE_BATCH_LOG > ~/.theo/
        batch_env = root / "custom_batch" / "batches.log"
        with scoped_env({"ISABI_OVERLAP_LOG": str(log), "ISABI_RELEASE_BATCH_LOG": str(batch_env)}):
            check(M.log_path() == log,
                  "log_path() prefers ISABI_OVERLAP_LOG over ISABI_RELEASE_BATCH_LOG",
                  f"got {M.log_path()!r}")

        with scoped_env({"ISABI_OVERLAP_LOG": None, "ISABI_RELEASE_BATCH_LOG": str(batch_env)}):
            expected_beside = batch_env.parent / "isabi-release-overlap.jsonl"
            check(M.log_path() == expected_beside,
                  "log_path() falls back beside ISABI_RELEASE_BATCH_LOG",
                  f"got {M.log_path()!r}")

        # log_path() default points to ~/.theo/isabi-release-overlap.jsonl (mocked home, zero I/O)
        fake_home = root / "fake-home"
        with scoped_env({"ISABI_OVERLAP_LOG": None, "ISABI_RELEASE_BATCH_LOG": None}), \
                patch.object(pathlib.Path, "home", return_value=fake_home):
            default_p = M.log_path()
            expected_p = fake_home / ".theo" / "isabi-release-overlap.jsonl"
            check(default_p == expected_p and not fake_home.exists(),
                  "log_path() default path without touching disk", f"got {default_p!r}")

        # When off: no write, no read, no notice; offline report still works (Contract v2 #9)
        slots = root / "slots"
        slots.mkdir()
        off_now_ms = 1_797_700_000_000
        off_slot = write_json(slots / "s1.json", {
            "pid": os.getpid(), "token": "t1", "state": "running", "committed": True, "withdrawn": False
        })
        set_mtime_ms(off_slot, off_now_ms - 5_000)
        bl_off = root / "bl_off.jsonl"
        bl_off.write_text(json.dumps({
            "at": "2026-12-20T02:00:00Z", "version": "19.9.0", "lockSecs": 300.0,
            "takenAt": "2026-12-20T01:55:00Z", "entries": [],
        }) + "\n", encoding="utf-8")
        pid_called = [0]

        def spy_alive(pid: int) -> bool:
            pid_called[0] += 1
            return True

        with scoped_env({"ISABI_OVERLAP_NOTES": "off"}):
            r_app = M.append({"v": 1, "event": "preflight_started", "run": "1" * 16})
            r_start = M.preflight_started({"app": SHA_A1, "site": SHA_S1})
            r_end = M.preflight_ended("1" * 16, "PASSED")
            r_ov = M.overlap(slots, {"app": SHA_A1, "site": SHA_S1}, pid_alive=spy_alive, stale_ms=60_000, now_ms=off_now_ms)
            r_not = M.notice({"state": "read", "same": 2, "other": 0, "unclear": 0})
            r_rep = M.report(bl_off, log)
            check(r_app is False and r_start == "" and r_end is None and not log.exists(),
                  "off switch blocks append/preflight_started/preflight_ended writes",
                  f"app={r_app!r} start={r_start!r} end={r_end!r} exists={log.exists()}")
            check(pid_called[0] == 0 and r_ov.get("same") is None and r_ov.get("state") == "unknown",
                  "off switch suppresses overlap() reads and returns unknown",
                  f"pid_called={pid_called[0]} ov={r_ov!r}")
            check(r_not == "", "off switch suppresses notice()", f"got {r_not!r}")
            check(isinstance(r_rep, dict) and (r_rep.get("releases") or {}).get("total") == 1,
                  "off switch still allows offline report() to read logs (v2 #9)",
                  f"got {r_rep!r}")


def test_read_rows_and_file_hazards(M) -> None:
    with isolated_case() as (root, log):
        # Missing file -> empty list, proven 0 bad
        r_miss = M.read_rows(log)
        check(r_miss == {"rows": [], "bad": 0} and type(r_miss["bad"]) is int,
              "read_rows() missing file -> rows=[], bad=0", f"got {r_miss!r}")

        # Empty file (0 bytes)
        empty_f = root / "empty.jsonl"
        empty_f.write_bytes(b"")
        r_empty = M.read_rows(empty_f)
        check(r_empty == {"rows": [], "bad": 0}, "read_rows() empty file -> rows=[], bad=0", f"got {r_empty!r}")

        # Corrupt, truncated, wrong-type, wrong-version lines mixed with valid v1 lines
        mixed = root / "mixed.jsonl"
        lines = [
            json.dumps({"v": 1, "event": "preflight_started", "run": "a" * 16}),
            "{truncated",
            "not json at all",
            json.dumps([1, 2, 3]),
            json.dumps("a string"),
            json.dumps(123),
            json.dumps(None),
            json.dumps({"v": 2, "event": "preflight_started", "run": "b" * 16}),
            json.dumps({"event": "preflight_started", "run": "c" * 16}),
            json.dumps({"v": "1", "event": "preflight_started", "run": "d" * 16}),
            json.dumps({"v": True, "event": "preflight_started", "run": "e" * 16}),
            json.dumps({"v": 1, "event": "preflight_ended", "run": "a" * 16, "result": "PASSED"}),
        ]
        mixed.write_text("\n".join(lines) + "\n", encoding="utf-8")
        r_mix = M.read_rows(mixed)
        check(
            isinstance(r_mix.get("rows"), list) and len(r_mix["rows"]) == 2 and r_mix.get("bad") == 10,
            "read_rows() counts corrupt/truncated/wrong-type/wrong-v lines as bad",
            f"got {r_mix!r}",
        )

        # Non-UTF-8 bytes spoil only their own line, which counts in bad (Contract v2 #10)
        bad_utf8 = root / "non_utf8_only.jsonl"
        bad_utf8.write_bytes(b"\xff\xfe\x80\x81\x00\xc3\x28\n")
        r_bin = M.read_rows(bad_utf8)
        check(r_bin == {"rows": [], "bad": 1},
              "read_rows() non-UTF-8-only line counts as bad=1, rows=[] (v2 #10)", f"got {r_bin!r}")

        mixed_utf8 = root / "mixed_utf8.jsonl"
        good1 = json.dumps({"v": 1, "event": "preflight_started", "run": "1" * 16}).encode("utf-8")
        good2 = json.dumps({"v": 1, "event": "preflight_ended", "run": "1" * 16, "result": "PASSED"}).encode("utf-8")
        mixed_utf8.write_bytes(good1 + b"\n" + b'{"v":1,"bad":"\xff\xfe"}\n' + good2 + b"\n")
        r_mutf8 = M.read_rows(mixed_utf8)
        check(
            isinstance(r_mutf8.get("rows"), list) and len(r_mutf8["rows"]) == 2 and r_mutf8.get("bad") == 1,
            "read_rows() non-UTF-8 line spoils only its own line and preserves valid rows (v2 #10)",
            f"got {r_mutf8!r}",
        )

        # Folder where a file is expected -> {"rows": None, "bad": None}
        folder = root / "a_folder"
        folder.mkdir()
        r_dir = M.read_rows(folder)
        check(r_dir == {"rows": None, "bad": None},
              "read_rows() folder instead of file -> rows=None, bad=None", f"got {r_dir!r}")

        # Wrong-type path argument -> never raises, returns unknown
        try:
            r_wt = M.read_rows(12345)
            check(r_wt == {"rows": None, "bad": None},
                  "read_rows() wrong-type path -> rows=None, bad=None", f"got {r_wt!r}")
        except Exception as exc:
            check(False, "read_rows() wrong-type path -> rows=None, bad=None", repr(exc))

        # Default path=None reads ISABI_OVERLAP_LOG
        log.write_text(json.dumps({"v": 1, "event": "preflight_ended", "run": "1" * 16, "result": "PASSED"}) + "\n",
                       encoding="utf-8")
        r_def = M.read_rows()
        check(len(r_def.get("rows") or []) == 1 and r_def.get("bad") == 0,
              "read_rows(None) reads ISABI_OVERLAP_LOG", f"got {r_def!r}")


def test_append_and_preflight_events(M) -> None:
    with isolated_case() as (root, log):
        # Basic append + read_rows roundtrip
        ok1 = M.append({"v": 1, "event": "preflight_started", "run": "0" * 16, "pid": 1,
                        "base": {"app": SHA_A1, "site": SHA_S1}, "at": "2026-12-20T00:00:00Z"})
        r1 = M.read_rows(log)
        check(ok1 is True and len(r1["rows"]) == 1 and r1["bad"] == 0,
              "append() writes readable v1 row", f"ok={ok1!r} r={r1!r}")

        # Bad append inputs never raise and return False
        bad_ok = True
        for bad_row in (None, "str", 123, [1, 2], {"x": object()}):
            try:
                if M.append(bad_row) is not False:
                    bad_ok = False
            except Exception:
                bad_ok = False
        check(bad_ok and len(M.read_rows(log)["rows"]) == 1 and M.read_rows(log)["bad"] == 0,
              "append() rejects bad inputs without raising or corrupting log")

        # Truncated half-line without trailing newline: next row must land on its own line
        half_log = root / "half_line.jsonl"
        with scoped_env({"ISABI_OVERLAP_LOG": str(half_log)}):
            first_row = json.dumps({"v": 1, "event": "preflight_ended", "run": "1" * 16, "result": "PASSED", "at": "2026-12-20T00:00:00Z"})
            half_log.write_bytes((first_row + "\n").encode("utf-8") + b'{"v":1,"event":"preflight_started","run":"dead')
            ok_half = M.append({"v": 1, "event": "preflight_ended", "run": "2" * 16, "result": "FAILED", "at": "2026-12-20T00:01:00Z"})
            rd_half = M.read_rows(half_log)
            check(
                ok_half is True and rd_half["bad"] == 1 and len(rd_half["rows"]) == 2
                and rd_half["rows"][0].get("run") == "1" * 16 and rd_half["rows"][1].get("run") == "2" * 16,
                "append() after truncated half-line without newline puts new row on its own line",
                f"ok={ok_half!r} rd={rd_half!r}",
            )

        # Single half-line file with preflight_started()
        half_only = root / "half_only.jsonl"
        with scoped_env({"ISABI_OVERLAP_LOG": str(half_only)}):
            half_only.write_bytes(b'{"v":1,"event":"cut_off')
            rid_half = M.preflight_started({"app": SHA_A1, "site": SHA_S1})
            rd_only = M.read_rows(half_only)
            check(
                bool(rid_half) and rd_only["bad"] == 1 and len(rd_only["rows"]) == 1
                and rd_only["rows"][0].get("run") == rid_half,
                "preflight_started() after truncated half-line without newline leaves half-line in bad and row readable",
                f"rid={rid_half!r} rd={rd_only!r}",
            )

        # Truncated half-line at MAX_ROWS (2,000) trim boundary
        half_trim = root / "half_trim.jsonl"
        with scoped_env({"ISABI_OVERLAP_LOG": str(half_trim)}):
            seed_1999 = [
                json.dumps({"v": 1, "event": "preflight_ended", "run": f"00000000{i:08x}", "result": "PASSED", "at": "2026-12-20T00:00:00Z"})
                for i in range(1999)
            ]
            half_trim.write_bytes(("\n".join(seed_1999) + "\n").encode("utf-8") + b'{"v":1,"event":"cut_at_limit')
            ok_trim = M.append({"v": 1, "event": "preflight_ended", "run": "f" * 16, "result": "PASSED", "at": "2026-12-20T00:02:00Z"})
            rd_trim = M.read_rows(half_trim)
            check(
                ok_trim is True and rd_trim["bad"] == 1 and len(rd_trim["rows"]) == 1999
                and rd_trim["rows"][-1].get("run") == "f" * 16,
                "append() at MAX_ROWS trim boundary separates trailing half-line from new row",
                f"ok={ok_trim!r} bad={rd_trim.get('bad')!r} len={len(rd_trim.get('rows') or [])} last={rd_trim['rows'][-1] if rd_trim.get('rows') else None!r}",
            )

        # Contract v3 #8: lock wait bounded to at most 0.5s per call under external contention
        lock_limit = getattr(M, "LOCK_TRY_S", None)
        if lock_limit is not None:
            check(isinstance(lock_limit, (int, float)) and 0 < lock_limit <= 0.5,
                  "LOCK_TRY_S <= 0.5s (v3 #8)", f"got {lock_limit!r}")

        # Unwritable target (directory) returns False without long sleeps or hanging (Rule 3)
        dir_target = root / "dir_log"
        dir_target.mkdir()
        with scoped_env({"ISABI_OVERLAP_LOG": str(dir_target)}):
            slept_s = [0.0]
            real_sleep = time.sleep

            def spy_sleep(secs: float) -> None:
                slept_s[0] += max(0.0, float(secs))
                real_sleep(secs)

            t0 = time.monotonic()
            with patch.object(time, "sleep", side_effect=spy_sleep):
                res_dir = M.append({"v": 1, "event": "preflight_ended", "run": "0" * 16, "result": "PASSED"})
            dt_s = time.monotonic() - t0
            check(res_dir is False and slept_s[0] <= 0.6 and dt_s < 15.0,
                  "append() to folder returns False within lock limit",
                  f"res={res_dir!r} slept={slept_s[0]:.2f}s dt={dt_s:.2f}s")
            r_st_dir = M.preflight_started({"app": SHA_A1, "site": SHA_S1})
            check(r_st_dir == "", "preflight_started() returns '' when log unwritable", f"got {r_st_dir!r}")

    # preflight_started / preflight_ended schemas, bases, restarts, no names
    with isolated_case() as (root, log):
        run1 = M.preflight_started({
            "app": SHA_A1, "site": SHA_S1,
            "holder": "HOLDER_SENTINEL", "branch": "BRANCH_SENTINEL",
            "title": "TITLE_SENTINEL", "summary": "SUMMARY_SENTINEL",
            "user": "USER_SENTINEL", "path": str(root),
        })
        run2 = M.preflight_started({"app": SHA64_A, "site": SHA64_S})
        run1_restart = M.preflight_started({"app": SHA_A2, "site": SHA_S2}, run=run1)

        rows = M.read_rows(log)["rows"]
        hex16 = re.compile(r"^[0-9a-f]{16}$")
        utc_z = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$")
        check(
            bool(hex16.match(run1)) and bool(hex16.match(run2)) and run1 != run2 and run1_restart == run1,
            "preflight_started() generates distinct 16-hex run ids and honors supplied run",
            f"run1={run1!r} run2={run2!r} restart={run1_restart!r}",
        )
        check(
            len(rows) == 3
            and rows[0]["v"] == 1 and rows[0]["event"] == "preflight_started"
            and rows[0]["pid"] == os.getpid()
            and rows[0]["base"] == {"app": SHA_A1, "site": SHA_S1}
            and bool(utc_z.match(str(rows[0].get("at") or "")))
            and rows[1]["base"] == {"app": SHA64_A, "site": SHA64_S}
            and rows[2]["run"] == run1 and rows[2]["base"] == {"app": SHA_A2, "site": SHA_S2},
            "preflight_started() row schema supports 40-hex, 64-hex, and restart row",
            f"rows={rows!r}",
        )
        raw_log = log.read_text(encoding="utf-8")
        leaked = [s for s in ("HOLDER_SENTINEL", "BRANCH_SENTINEL", "TITLE_SENTINEL", "SUMMARY_SENTINEL", "USER_SENTINEL", str(root))
                  if s in raw_log]
        check(not leaked, "preflight_started() leaks no names or absolute paths (Rule 5)", f"leaked {leaked}")

    # Invalid bases in preflight_started -> {"app": None, "site": None}
    with isolated_case() as (_, log):
        invalid_bases = [
            None, {}, "bad", [], 123,
            {"app": SHA_A1.upper(), "site": SHA_S1},
            {"app": "a" * 39, "site": SHA_S1},
            {"app": "a" * 65, "site": SHA_S1},
            {"app": "g" * 40, "site": SHA_S1},
            {"app": SHA_A1, "site": ""},
            {"app": SHA_A1, "site": None},
            {"app": SHA_A1},
            {"app": 123, "site": SHA_S1},
        ]
        for b in invalid_bases:
            M.preflight_started(b)
        rows = M.read_rows(log)["rows"]
        all_none = len(rows) == len(invalid_bases) and all(r.get("base") == {"app": None, "site": None} for r in rows)
        check(all_none, "preflight_started() writes {app:None, site:None} for every invalid base",
              f"got {[r.get('base') for r in rows if r.get('base') != {'app': None, 'site': None}]!r}")

    # preflight_ended results and empty run
    with isolated_case() as (_, log):
        M.preflight_ended("", "PASSED")
        M.preflight_ended(None, "PASSED")
        M.preflight_ended(123, "PASSED")
        check(not log.exists() or len(M.read_rows(log)["rows"]) == 0,
              "preflight_ended() does nothing for empty/invalid run")

        for res_word in sorted(EXPECTED_RESULTS):
            M.preflight_ended("1" * 16, res_word)
        for bad_res in ("UNKNOWN", "passed", "", None, 99):
            M.preflight_ended("2" * 16, bad_res)
        rows = M.read_rows(log)["rows"]
        got_valid = [r.get("result") for r in rows[:len(EXPECTED_RESULTS)]]
        got_bad = [r.get("result") for r in rows[len(EXPECTED_RESULTS):]]
        check(
            got_valid == sorted(EXPECTED_RESULTS) and got_bad == ["ERROR"] * 5,
            "preflight_ended() keeps valid RESULTS and maps unknown results to ERROR",
            f"valid={got_valid!r} bad={got_bad!r}",
        )


def test_concurrency_and_row_limit(M, module_dir: pathlib.Path) -> None:
    worker_code = (
        "import importlib.util, os, pathlib, sys, time\n"
        "mod_dir, wid, count, ready_dir, go_file, budget_s = (\n"
        "    sys.argv[1], int(sys.argv[2]), int(sys.argv[3]),\n"
        "    pathlib.Path(sys.argv[4]), pathlib.Path(sys.argv[5]), float(sys.argv[6]),\n"
        ")\n"
        "spec = importlib.util.spec_from_file_location('release_overlap', os.path.join(mod_dir, 'release_overlap.py'))\n"
        "mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)\n"
        "(ready_dir / f'{wid}.ready').write_text(str(os.getpid()), encoding='utf-8')\n"
        "bar_end = time.monotonic() + 90.0\n"
        "while not go_file.exists():\n"
        "    if time.monotonic() >= bar_end:\n"
        "        sys.exit(2)\n"
        "    time.sleep(0.01)\n"
        "deadline = time.monotonic() + budget_s\n"
        "for i in range(count):\n"
        "    rid = f'{wid:08x}{i:08x}'\n"
        "    row = {'v': 1, 'event': 'preflight_ended', 'run': rid, 'result': 'PASSED', 'at': '2026-12-20T00:00:00Z'}\n"
        "    while True:\n"
        "        if mod.append(row):\n"
        "            print(rid, flush=True)\n"
        "            break\n"
        "        if time.monotonic() >= deadline:\n"
        "            sys.exit(4)\n"
        "        time.sleep(0.005)\n"
    )

    def run_workers(root: pathlib.Path, log: pathlib.Path, script_name: str,
                    wids: list[int], per_worker: int, *, budget_s: float = 60.0) -> tuple[list[int], list[str], list[str]]:
        script = root / script_name
        script.write_text(worker_code, encoding="utf-8")
        ready_dir = root / f"{script_name}_ready"
        ready_dir.mkdir()
        go_file = root / f"{script_name}_go"
        env = dict(os.environ, ISABI_OVERLAP_LOG=str(log))
        env.pop("ISABI_OVERLAP_NOTES", None)
        procs = [
            subprocess.Popen(
                [sys.executable, "-B", str(script), str(module_dir), str(wid), str(per_worker),
                 str(ready_dir), str(go_file), f"{budget_s:.1f}"],
                env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
            )
            for wid in wids
        ]
        rcs: list[int] = []
        reported: list[str] = []
        errs: list[str] = []
        try:
            bar_deadline = time.monotonic() + 90.0
            while time.monotonic() < bar_deadline:
                if len(list(ready_dir.glob("*.ready"))) >= len(wids):
                    break
                if any(p.poll() is not None for p in procs):
                    break
                time.sleep(0.01)
            go_file.write_text("go", encoding="utf-8")
            overall_end = time.monotonic() + budget_s + 60.0
            for p in procs:
                try:
                    out, err = p.communicate(timeout=max(5.0, overall_end - time.monotonic()))
                    rcs.append(p.returncode)
                    reported.extend(ln.strip() for ln in out.splitlines() if ln.strip())
                    if err.strip():
                        errs.append(err.strip())
                except subprocess.TimeoutExpired:
                    p.kill()
                    out, err = p.communicate(timeout=15)
                    rcs.append(-9)
                    reported.extend(ln.strip() for ln in out.splitlines() if ln.strip())
                    errs.append(f"timeout: {err.strip()}")
        finally:
            for p in procs:
                if p.poll() is None:
                    p.kill()
                    try:
                        p.wait(timeout=10)
                    except subprocess.TimeoutExpired:
                        pass
        return rcs, reported, errs

    # 1) 8 separate processes appending 50 rows each at the same moment (400 rows)
    with isolated_case() as (root, log):
        wids = list(range(8))
        rcs, reported, errs = run_workers(root, log, "worker_append.py", wids, 50, budget_s=60.0)
        rd = M.read_rows(log)
        rows = rd.get("rows") or []
        row_counts = collections.Counter(r.get("run") for r in rows)
        expected_runs = {f"{wid:08x}{i:08x}" for wid in wids for i in range(50)}
        rep_set = set(reported)
        not_once = [r for r in rep_set if row_counts[r] != 1]
        check(
            all(rc == 0 for rc in rcs) and len(reported) == 400 and rep_set == expected_runs
            and rd["bad"] == 0 and len(rows) == 400 and not not_once,
            "8 processes x 50 concurrent appends: every reported row written once and zero broken lines",
            f"rcs={rcs} reported={len(reported)} bad={rd.get('bad')} len={len(rows)} not_once={len(not_once)} errs={errs[:2]!r}",
        )

    # 2) Single-process 2,000-row trim
    with isolated_case() as (_, log):
        seed_lines = [
            json.dumps({"v": 1, "event": "preflight_ended", "run": f"00000000{i:08x}", "result": "PASSED", "at": "2026-12-20T00:00:00Z"})
            for i in range(1995)
        ]
        log.write_text("\n".join(seed_lines) + "\n", encoding="utf-8")
        all_ok = all(
            M.append({"v": 1, "event": "preflight_ended", "run": f"00000000{i:08x}", "result": "PASSED", "at": "2026-12-20T00:00:00Z"})
            for i in range(1995, 2005)
        )
        rd = M.read_rows(log)
        runs = [r.get("run") for r in (rd.get("rows") or [])]
        check(
            all_ok and rd["bad"] == 0 and len(runs) == 2000
            and runs[0] == f"00000000{5:08x}" and runs[-1] == f"00000000{2004:08x}",
            "append() trims single-process log to newest MAX_ROWS (2000)",
            f"ok={all_ok} bad={rd.get('bad')} len={len(runs)} first={runs[0] if runs else None} last={runs[-1] if runs else None}",
        )

    # 3) Multi-process appends at the 2,000-row limit
    with isolated_case() as (root, log):
        seed_lines = [
            json.dumps({"v": 1, "event": "preflight_ended", "run": f"ffff0000{i:08x}", "result": "PASSED", "at": "2026-12-20T00:00:00Z"})
            for i in range(1980)
        ]
        log.write_text("\n".join(seed_lines) + "\n", encoding="utf-8")
        wids = [wid + 1 for wid in range(6)]
        rcs, reported, errs = run_workers(root, log, "worker_limit.py", wids, 10, budget_s=60.0)
        rd = M.read_rows(log)
        rows = rd.get("rows") or []
        row_counts = collections.Counter(r.get("run") for r in rows)
        new_runs = {f"{wid:08x}{i:08x}" for wid in wids for i in range(10)}
        rep_set = set(reported)
        not_once = [r for r in rep_set if row_counts[r] != 1]
        check(
            all(rc == 0 for rc in rcs) and len(reported) == 60 and rep_set == new_runs
            and rd["bad"] == 0 and len(rows) == 2000 and not not_once,
            "6 processes x 10 appends at 2,000-row limit: capped at 2,000, every reported row written once, zero broken lines",
            f"rcs={rcs} reported={len(reported)} bad={rd.get('bad')} len={len(rows)} not_once={len(not_once)} errs={errs[:2]!r}",
        )


def test_overlap_cases(M) -> None:
    mains = {"app": SHA_A1, "site": SHA_S1}
    other_mains = {"app": SHA_A2, "site": SHA_S2}
    now_ms = 1_797_700_000_000
    stale_ms = 60_000

    def make_slot(slots_dir: pathlib.Path, name: str, doc: dict, *, age_ms: int = 5_000) -> pathlib.Path:
        p = write_json(slots_dir / name, doc)
        set_mtime_ms(p, now_ms - age_ms)
        return p

    def write_log(log: pathlib.Path, rows: list[dict]) -> None:
        log.write_text("\n".join(json.dumps(r) for r in rows) + ("\n" if rows else ""), encoding="utf-8")

    # Missing & empty slots dir -> proven zeros
    with isolated_case() as (root, log):
        r_miss = M.overlap(root / "no_slots", mains, pid_alive=lambda p: True, stale_ms=stale_ms, now_ms=now_ms)
        check(r_miss == {"state": "read", "same": 0, "other": 0, "unclear": 0},
              "overlap() missing slots_dir -> proven zeros", f"got {r_miss!r}")
        empty_slots = root / "empty_slots"
        empty_slots.mkdir()
        r_emp = M.overlap(empty_slots, mains, pid_alive=lambda p: True, stale_ms=stale_ms, now_ms=now_ms)
        check(r_emp == {"state": "read", "same": 0, "other": 0, "unclear": 0},
              "overlap() empty slots_dir -> proven zeros", f"got {r_emp!r}")

    # Unlistable slots_dir (file instead of folder), unreadable overlap log (folder), invalid mains -> unknown
    with isolated_case() as (root, log):
        f_not_dir = root / "file_slots"
        f_not_dir.write_text("x", encoding="utf-8")
        unk = {"state": "unknown", "same": None, "other": None, "unclear": None}
        check(M.overlap(f_not_dir, mains, pid_alive=lambda p: True, stale_ms=stale_ms, now_ms=now_ms) == unk,
              "overlap() file instead of slots folder -> unknown")

        slots = root / "slots"
        slots.mkdir()
        bad_mains_ok = all(
            M.overlap(slots, m, pid_alive=lambda p: True, stale_ms=stale_ms, now_ms=now_ms) == unk
            for m in (None, {}, "bad", {"app": SHA_A1}, {"app": SHA_A1.upper(), "site": SHA_S1}, {"app": "abc", "site": SHA_S1})
        )
        check(bad_mains_ok, "overlap() invalid mains -> unknown")

        dir_log = root / "dir_log"
        dir_log.mkdir()
        with scoped_env({"ISABI_OVERLAP_LOG": str(dir_log)}):
            r_unr = M.overlap(slots, mains, pid_alive=lambda p: True, stale_ms=stale_ms, now_ms=now_ms)
            check(r_unr == unk, "overlap() unreadable overlap log -> unknown", f"got {r_unr!r}")

    # Individual slot skip & classification rules
    with isolated_case() as (root, log):
        write_log(log, [
            {"v": 1, "event": "preflight_started", "run": "1" * 16, "pid": 1001, "base": mains, "at": "2026-12-20T10:00:00Z"},
            {"v": 1, "event": "preflight_started", "run": "2" * 16, "pid": 1002, "base": other_mains, "at": "2026-12-20T10:00:00Z"},
            {"v": 1, "event": "preflight_started", "run": "3" * 16, "pid": 1003, "base": {"app": None, "site": None}, "at": "2026-12-20T10:00:00Z"},
            {"v": 1, "event": "preflight_started", "run": "4" * 16, "pid": 1004, "base": mains, "at": "2026-12-20T10:00:00Z"},
            {"v": 1, "event": "preflight_ended", "run": "4" * 16, "result": "PASSED", "at": "2026-12-20T10:05:00Z"},
        ])

        def one_slot_case(label: str, doc: dict | bytes, *, pid_ok=True, age_ms: int = 5_000, expected: dict, fname: str = "s.json"):
            sdir = root / f"case_{re.sub(r'[^a-z0-9]+', '_', label.lower())}"
            sdir.mkdir()
            p = sdir / fname
            if isinstance(doc, bytes):
                p.write_bytes(doc)
            else:
                write_json(p, doc)
            set_mtime_ms(p, now_ms - age_ms)
            got = M.overlap(sdir, mains, pid_alive=lambda pid: pid_ok, stale_ms=stale_ms, now_ms=now_ms)
            check(got == expected, f"overlap() {label}", f"expected={expected!r} got={got!r}")

        one_slot_case("same base live", {"pid": 1001, "token": "t1", "state": "running", "committed": True, "withdrawn": False},
                      expected={"state": "read", "same": 1, "other": 0, "unclear": 0})
        one_slot_case("wrong base live", {"pid": 1002, "token": "t2", "state": "running", "committed": True, "withdrawn": False},
                      expected={"state": "read", "same": 0, "other": 1, "unclear": 0})
        one_slot_case("missing base in log", {"pid": 1003, "token": "t3", "state": "running", "committed": True, "withdrawn": False},
                      expected={"state": "read", "same": 0, "other": 0, "unclear": 1})
        one_slot_case("ended run has no open start", {"pid": 1004, "token": "t4", "state": "running", "committed": True, "withdrawn": False},
                      expected={"state": "read", "same": 0, "other": 0, "unclear": 1})
        one_slot_case("pid missing from log", {"pid": 9999, "token": "t9", "state": "running", "committed": True, "withdrawn": False},
                      expected={"state": "read", "same": 0, "other": 0, "unclear": 1})
        one_slot_case("dead process skipped", {"pid": 1001, "token": "t1", "state": "running", "committed": True, "withdrawn": False},
                      pid_ok=False, expected={"state": "read", "same": 0, "other": 0, "unclear": 0})
        one_slot_case("stale slot skipped", {"pid": 1001, "token": "t1", "state": "running", "committed": True, "withdrawn": False},
                      age_ms=stale_ms + 5_000, expected={"state": "read", "same": 0, "other": 0, "unclear": 0})
        one_slot_case("waiting slot skipped", {"pid": 1001, "token": "t1", "state": "waiting", "committed": True, "withdrawn": False},
                      expected={"state": "read", "same": 0, "other": 0, "unclear": 0})
        one_slot_case("uncommitted slot skipped", {"pid": 1001, "token": "t1", "state": "running", "committed": False, "withdrawn": False},
                      expected={"state": "read", "same": 0, "other": 0, "unclear": 0})
        one_slot_case("withdrawn slot skipped", {"pid": 1001, "token": "t1", "state": "running", "committed": True, "withdrawn": True},
                      expected={"state": "read", "same": 0, "other": 0, "unclear": 0})
        one_slot_case("unparsable corrupt slot within stale_ms -> unclear", b"{broken",
                      expected={"state": "read", "same": 0, "other": 0, "unclear": 1})
        one_slot_case("unparsable non-UTF-8 slot within stale_ms -> unclear", b"\xff\xfe\x80\x81",
                      expected={"state": "read", "same": 0, "other": 0, "unclear": 1})
        one_slot_case("unparsable stale slot skipped", b"{broken",
                      age_ms=stale_ms + 5_000, expected={"state": "read", "same": 0, "other": 0, "unclear": 0})
        one_slot_case("non-json file ignored", b"{broken", fname="slot.tmp",
                      expected={"state": "read", "same": 0, "other": 0, "unclear": 0})

    # Restarted run with second start row (including when clock went backward on second row)
    with isolated_case() as (root, log):
        write_log(log, [
            {"v": 1, "event": "preflight_started", "run": "a" * 16, "pid": 2001, "base": other_mains, "at": "2026-12-20T12:00:00Z"},
            {"v": 1, "event": "preflight_started", "run": "a" * 16, "pid": 2001, "base": mains, "at": "2026-12-20T11:00:00Z"},
        ])
        sdir = root / "restart_same"
        sdir.mkdir()
        make_slot(sdir, "r1.json", {"pid": 2001, "token": "t1", "state": "running", "committed": True, "withdrawn": False})
        got = M.overlap(sdir, mains, pid_alive=lambda p: True, stale_ms=stale_ms, now_ms=now_ms)
        check(got == {"state": "read", "same": 1, "other": 0, "unclear": 0},
              "overlap() restarted run uses newest start row (even if clock jumped back)", f"got {got!r}")

        # Reverse: restarted onto other_mains
        write_log(log, [
            {"v": 1, "event": "preflight_started", "run": "b" * 16, "pid": 2002, "base": mains, "at": "2026-12-20T10:00:00Z"},
            {"v": 1, "event": "preflight_started", "run": "b" * 16, "pid": 2002, "base": other_mains, "at": "2026-12-20T10:05:00Z"},
        ])
        sdir2 = root / "restart_other"
        sdir2.mkdir()
        make_slot(sdir2, "r2.json", {"pid": 2002, "token": "t2", "state": "running", "committed": True, "withdrawn": False})
        got2 = M.overlap(sdir2, mains, pid_alive=lambda p: True, stale_ms=stale_ms, now_ms=now_ms)
        check(got2 == {"state": "read", "same": 0, "other": 1, "unclear": 0},
              "overlap() restarted run onto other base counts as other", f"got {got2!r}")

    # Two (and three) live preflights simultaneously
    with isolated_case() as (root, log):
        write_log(log, [
            {"v": 1, "event": "preflight_started", "run": "1" * 16, "pid": 3001, "base": mains, "at": "2026-12-20T10:00:00Z"},
            {"v": 1, "event": "preflight_started", "run": "2" * 16, "pid": 3002, "base": {"app": SHA_A1, "site": SHA_S2}, "at": "2026-12-20T10:01:00Z"},
            {"v": 1, "event": "preflight_started", "run": "3" * 16, "pid": 3003, "base": mains, "at": "2026-12-20T10:02:00Z"},
        ])
        sdir = root / "multi"
        sdir.mkdir()
        make_slot(sdir, "a.json", {"pid": 3001, "token": "t1", "state": "running", "committed": True, "withdrawn": False})
        make_slot(sdir, "b.json", {"pid": 3002, "token": "t2", "state": "running", "committed": True, "withdrawn": False})
        got_two = M.overlap(sdir, mains, pid_alive=lambda p: True, stale_ms=stale_ms, now_ms=now_ms)
        check(got_two == {"state": "read", "same": 1, "other": 1, "unclear": 0},
              "overlap() two live preflights (one same, one other)", f"got {got_two!r}")

        make_slot(sdir, "c.json", {"pid": 3003, "token": "t3", "state": "running", "committed": True, "withdrawn": False})
        make_slot(sdir, "d.json", {"pid": 3004, "token": "t4", "state": "running", "committed": True, "withdrawn": False})
        got_four = M.overlap(sdir, mains, pid_alive=lambda p: True, stale_ms=stale_ms, now_ms=now_ms)
        check(got_four == {"state": "read", "same": 2, "other": 1, "unclear": 1},
              "overlap() multiple live preflights (2 same, 1 other, 1 unclear)", f"got {got_four!r}")

    # Clock set forward and clock set back
    with isolated_case() as (root, log):
        write_log(log, [
            {"v": 1, "event": "preflight_started", "run": "5" * 16, "pid": 4001, "base": mains, "at": "2026-12-20T10:00:00Z"},
        ])
        sdir = root / "clock"
        sdir.mkdir()
        make_slot(sdir, "c.json", {"pid": 4001, "token": "t1", "state": "running", "committed": True, "withdrawn": False}, age_ms=0)
        # Clock jumped forward 2 hours -> slot is stale (skipped)
        r_fwd = M.overlap(sdir, mains, pid_alive=lambda p: True, stale_ms=stale_ms, now_ms=now_ms + 7_200_000)
        check(r_fwd == {"state": "read", "same": 0, "other": 0, "unclear": 0},
              "overlap() clock set forward treats slot as stale", f"got {r_fwd!r}")

        # Clock set back (Contract v2 #5): <= 5m future accepted, > 5m future is unclear
        r_back_ok = M.overlap(sdir, mains, pid_alive=lambda p: True, stale_ms=stale_ms, now_ms=now_ms - 120_000)
        check(r_back_ok == {"state": "read", "same": 1, "other": 0, "unclear": 0},
              "overlap() clock set back within 5m slack still reads as same (v2 #5)", f"got {r_back_ok!r}")

        r_back = M.overlap(sdir, mains, pid_alive=lambda p: True, stale_ms=stale_ms, now_ms=now_ms - 360_000)
        check(r_back == {"state": "read", "same": 0, "other": 0, "unclear": 1},
              "overlap() clock set back > 5m in the future is unclear (v2 #5)", f"got {r_back!r}")

        # pid_alive raising must never escape (Rule 2)
        def boom(_pid: int) -> bool:
            raise RuntimeError("pid probe failed")
        try:
            r_boom = M.overlap(sdir, mains, pid_alive=boom, stale_ms=stale_ms, now_ms=now_ms)
            check(isinstance(r_boom, dict) and r_boom.get("state") in ("read", "unknown") and r_boom.get("same") in (0, None),
                  "overlap() catches exception in pid_alive without raising", f"got {r_boom!r}")
        except Exception as exc:
            check(False, "overlap() catches exception in pid_alive without raising", repr(exc))

    # Contract v2 #4 (throttle-off preflight without a slot) & v2 #6 (slot startedMs vs row at)
    with isolated_case() as (root, log):
        t_row = dt.datetime(2026, 12, 20, 10, 0, 0, tzinfo=dt.timezone.utc)
        t_row_ms = int(t_row.timestamp() * 1000)
        t_now_5m_ms = t_row_ms + 5 * 60 * 1000
        t_now_9h_ms = t_row_ms + 9 * 3600 * 1000

        write_log(log, [
            {"v": 1, "event": "preflight_started", "run": "a" * 16, "pid": 6001, "base": mains, "at": "2026-12-20T10:00:00Z"},
            {"v": 1, "event": "preflight_started", "run": "b" * 16, "pid": 6002, "base": mains, "at": "2026-12-20T10:00:00Z"},
            {"v": 1, "event": "preflight_ended", "run": "b" * 16, "result": "PASSED", "at": "2026-12-20T10:02:00Z"},
        ])
        empty_s = root / "no_slot_dir"
        empty_s.mkdir()

        # Open run, alive pid, no slot, <= 8h -> unclear=1 (even if slots_dir missing)
        r_th_on = M.overlap(empty_s, mains, pid_alive=lambda p: p == 6001, stale_ms=stale_ms, now_ms=t_now_5m_ms)
        r_th_miss = M.overlap(root / "absent_slots", mains, pid_alive=lambda p: p == 6001, stale_ms=stale_ms, now_ms=t_now_5m_ms)
        check(
            r_th_on == {"state": "read", "same": 0, "other": 0, "unclear": 1}
            and r_th_miss == {"state": "read", "same": 0, "other": 0, "unclear": 1},
            "overlap() throttle-off open run (alive pid, no slot, <= 8h) -> unclear=1 (v2 #4)",
            f"empty={r_th_on!r} absent={r_th_miss!r}",
        )

        # Both negative sides of v2 #4: > 8h old -> 0; dead pid -> 0; ended run -> 0
        r_th_old = M.overlap(empty_s, mains, pid_alive=lambda p: p == 6001, stale_ms=stale_ms, now_ms=t_now_9h_ms)
        r_th_dead = M.overlap(empty_s, mains, pid_alive=lambda p: False, stale_ms=stale_ms, now_ms=t_now_5m_ms)
        r_th_ended = M.overlap(empty_s, mains, pid_alive=lambda p: p == 6002, stale_ms=stale_ms, now_ms=t_now_5m_ms)
        check(
            r_th_old == {"state": "read", "same": 0, "other": 0, "unclear": 0}
            and r_th_dead == {"state": "read", "same": 0, "other": 0, "unclear": 0}
            and r_th_ended == {"state": "read", "same": 0, "other": 0, "unclear": 0},
            "overlap() open run > 8h, dead pid, or ended run without slot -> 0 (v2 #4)",
            f"old={r_th_old!r} dead={r_th_dead!r} ended={r_th_ended!r}",
        )

        # Contract v2 #6: startedMs vs row.at (> 5s later -> unclear; <= 5s later or earlier -> matched)
        s_reuse = root / "started_ms_reuse"
        s_reuse.mkdir()
        p_reuse = write_json(s_reuse / "s.json", {
            "pid": 6001, "token": "t1", "state": "running", "committed": True, "withdrawn": False,
            "startedMs": t_row_ms + 10_000,   # 10s later than row.at -> PID reused -> unclear
        })
        set_mtime_ms(p_reuse, t_now_5m_ms - 5_000)
        r_reused = M.overlap(s_reuse, mains, pid_alive=lambda p: True, stale_ms=stale_ms, now_ms=t_now_5m_ms)
        check(r_reused == {"state": "read", "same": 0, "other": 0, "unclear": 1},
              "overlap() slot startedMs > row.at + 5s -> unclear (PID reuse, v2 #6)", f"got {r_reused!r}")

        s_ok = root / "started_ms_ok"
        s_ok.mkdir()
        p_ok = write_json(s_ok / "s.json", {
            "pid": 6001, "token": "t1", "state": "running", "committed": True, "withdrawn": False,
            "startedMs": t_row_ms + 3_000,   # 3s later, within 5s tolerance -> same
        })
        set_mtime_ms(p_ok, t_now_5m_ms - 5_000)
        r_sok = M.overlap(s_ok, mains, pid_alive=lambda p: True, stale_ms=stale_ms, now_ms=t_now_5m_ms)
        check(r_sok == {"state": "read", "same": 1, "other": 0, "unclear": 0},
              "overlap() slot startedMs <= row.at + 5s matches row and does not double-count (v2 #4/#6)",
              f"got {r_sok!r}")

        s_earlier = root / "started_ms_earlier"
        s_earlier.mkdir()
        p_earl = write_json(s_earlier / "s.json", {
            "pid": 6001, "token": "t1", "state": "running", "committed": True, "withdrawn": False,
            "startedMs": t_row_ms - 60_000,   # slot started before restarted row.at -> same
        })
        set_mtime_ms(p_earl, t_now_5m_ms - 5_000)
        r_earl = M.overlap(s_earlier, mains, pid_alive=lambda p: True, stale_ms=stale_ms, now_ms=t_now_5m_ms)
        check(r_earl == {"state": "read", "same": 1, "other": 0, "unclear": 0},
              "overlap() slot startedMs earlier than restarted row.at -> same (v2 #6)", f"got {r_earl!r}")

    # Contract v3 #7: older open run behind a newer ended run of the same pid; waiting/uncommitted slot with pid=0
    with isolated_case() as (root, log):
        t_now_v3_ms = int(dt.datetime(2026, 12, 20, 10, 25, 0, tzinfo=dt.timezone.utc).timestamp() * 1000)
        write_log(log, [
            # PID 7001: older unclosed Run 1 on mains, followed by newer Run 2 on other_mains that ENDED
            {"v": 1, "event": "preflight_started", "run": "1" * 16, "pid": 7001, "base": mains, "at": "2026-12-20T10:00:00Z"},
            {"v": 1, "event": "preflight_started", "run": "2" * 16, "pid": 7001, "base": other_mains, "at": "2026-12-20T10:10:00Z"},
            {"v": 1, "event": "preflight_ended", "run": "2" * 16, "result": "PASSED", "at": "2026-12-20T10:20:00Z"},
            # PID 7002: older ended Run 3, followed by newer OPEN Run 4 on mains
            {"v": 1, "event": "preflight_started", "run": "3" * 16, "pid": 7002, "base": other_mains, "at": "2026-12-20T10:00:00Z"},
            {"v": 1, "event": "preflight_ended", "run": "3" * 16, "result": "PASSED", "at": "2026-12-20T10:05:00Z"},
            {"v": 1, "event": "preflight_started", "run": "4" * 16, "pid": 7002, "base": mains, "at": "2026-12-20T10:15:00Z"},
        ])
        s_empty = root / "v3_empty"
        s_empty.mkdir()
        # Idle PID 7001 has no open run anymore (older Run 1 is over too) -> 0
        r_idle_7001 = M.overlap(s_empty, mains, pid_alive=lambda p: p == 7001, stale_ms=stale_ms, now_ms=t_now_v3_ms)
        # Old-runner slot on PID 7001 (no startedMs) must NOT resurrect Run 1 -> unclear=1 (not same=1!)
        s_old_7001 = root / "v3_old_slot"
        s_old_7001.mkdir()
        p_7001 = write_json(s_old_7001 / "s.json", {"pid": 7001, "token": "t", "state": "running", "committed": True, "withdrawn": False})
        set_mtime_ms(p_7001, t_now_v3_ms - 5_000)
        r_slot_7001 = M.overlap(s_old_7001, mains, pid_alive=lambda p: p == 7001, stale_ms=stale_ms, now_ms=t_now_v3_ms)
        # Positive side: PID 7002's newer open Run 4 STILL counts (same=1 with slot, unclear=1 without slot)
        s_7002 = root / "v3_7002_slot"
        s_7002.mkdir()
        p_7002 = write_json(s_7002 / "s.json", {"pid": 7002, "token": "t", "state": "running", "committed": True, "withdrawn": False})
        set_mtime_ms(p_7002, t_now_v3_ms - 5_000)
        r_slot_7002 = M.overlap(s_7002, mains, pid_alive=lambda p: p == 7002, stale_ms=stale_ms, now_ms=t_now_v3_ms)
        r_noslot_7002 = M.overlap(s_empty, mains, pid_alive=lambda p: p == 7002, stale_ms=stale_ms, now_ms=t_now_v3_ms)
        check(
            r_idle_7001 == {"state": "read", "same": 0, "other": 0, "unclear": 0}
            and r_slot_7001 == {"state": "read", "same": 0, "other": 0, "unclear": 1}
            and r_slot_7002 == {"state": "read", "same": 1, "other": 0, "unclear": 0}
            and r_noslot_7002 == {"state": "read", "same": 0, "other": 0, "unclear": 1},
            "overlap() newest ended run closes older open runs of same pid; newer open run still counts (v3 #7)",
            f"idle7001={r_idle_7001!r} slot7001={r_slot_7001!r} slot7002={r_slot_7002!r} noslot7002={r_noslot_7002!r}",
        )

        # Waiting / uncommitted / withdrawn slot with pid=0 skipped; running+committed slot with pid=0 -> unclear
        s_pid0_skip = root / "v3_pid0_skip"
        s_pid0_skip.mkdir()
        for idx, doc in enumerate((
            {"pid": 0, "token": "t1", "state": "waiting", "committed": False, "withdrawn": False},
            {"pid": 0, "token": "t2", "state": "running", "committed": False, "withdrawn": False},
            {"pid": 0, "token": "t3", "state": "running", "committed": True, "withdrawn": True},
        )):
            sp = write_json(s_pid0_skip / f"s{idx}.json", doc)
            set_mtime_ms(sp, t_now_v3_ms - 5_000)
        r_pid0_skip = M.overlap(s_pid0_skip, mains, pid_alive=lambda p: False, stale_ms=stale_ms, now_ms=t_now_v3_ms)

        s_pid0_run = root / "v3_pid0_run"
        s_pid0_run.mkdir()
        sp_run = write_json(s_pid0_run / "s.json", {"pid": 0, "token": "t4", "state": "running", "committed": True, "withdrawn": False})
        set_mtime_ms(sp_run, t_now_v3_ms - 5_000)
        r_pid0_run = M.overlap(s_pid0_run, mains, pid_alive=lambda p: False, stale_ms=stale_ms, now_ms=t_now_v3_ms)
        check(
            r_pid0_skip == {"state": "read", "same": 0, "other": 0, "unclear": 0}
            and r_pid0_run == {"state": "read", "same": 0, "other": 0, "unclear": 1},
            "overlap() skips waiting/uncommitted/withdrawn slots with pid=0 and marks running+committed pid=0 unclear (v3 #7)",
            f"skip={r_pid0_skip!r} run={r_pid0_run!r}",
        )

        # Contract v4 #3: only withdrawn, waiting, or running with committed===False are skipped;
        # any other fresh slot file that is not running+committed=True+positive pid is unclear (including {})
        v4_unclear_cases = (
            ("empty_obj", {}),
            ("unrelated_obj", {"foo": 1}),
            ("missing_committed", {"pid": 7009, "state": "running"}),
            ("committed_none", {"pid": 7009, "state": "running", "committed": None}),
            ("committed_zero", {"pid": 7009, "state": "running", "committed": 0}),
            ("committed_one", {"pid": 7009, "state": "running", "committed": 1}),
            ("unknown_state", {"pid": 7009, "state": "other", "committed": True}),
            ("bool_pid", {"pid": True, "state": "running", "committed": True}),
        )
        v4_bad_unclear = []
        for label, doc in v4_unclear_cases:
            sdir = root / f"v4_unclear_{label}"
            sdir.mkdir()
            sp = write_json(sdir / "s.json", doc)
            set_mtime_ms(sp, t_now_v3_ms - 5_000)
            got = M.overlap(sdir, mains, pid_alive=lambda p: p == 7009, stale_ms=stale_ms, now_ms=t_now_v3_ms)
            if got != {"state": "read", "same": 0, "other": 0, "unclear": 1}:
                v4_bad_unclear.append((label, got))

        s_v4_skip = root / "v4_skip_minimal"
        s_v4_skip.mkdir()
        for idx, doc in enumerate((
            {"withdrawn": True},
            {"state": "waiting"},
            {"state": "running", "committed": False},
        )):
            sp = write_json(s_v4_skip / f"s{idx}.json", doc)
            set_mtime_ms(sp, t_now_v3_ms - 5_000)
        r_v4_skip = M.overlap(s_v4_skip, mains, pid_alive=lambda p: p == 7009, stale_ms=stale_ms, now_ms=t_now_v3_ms)
        r_v4_live = M.overlap(s_7002, mains, pid_alive=lambda p: p == 7002, stale_ms=stale_ms, now_ms=t_now_v3_ms)
        check(
            not v4_bad_unclear
            and r_v4_skip == {"state": "read", "same": 0, "other": 0, "unclear": 0}
            and r_v4_live == {"state": "read", "same": 1, "other": 0, "unclear": 0},
            "overlap() skips only withdrawn/waiting/running+committed=False and marks {}, missing/non-bool committed and unknown state unclear (v4 #3)",
            f"bad_unclear={v4_bad_unclear!r} skip={r_v4_skip!r} live={r_v4_live!r}",
        )


def test_notice(M) -> None:
    with isolated_case():
        for bad_ov in (
            None, {}, "bad", [],
            {"state": "unknown", "same": None, "other": None, "unclear": None},
            {"state": "read", "same": 0, "other": 2, "unclear": 1},
            {"state": "read", "same": -1, "other": 0, "unclear": 0},
            {"state": "read", "same": True, "other": 0, "unclear": 0},
            {"state": "read", "same": "1", "other": 0, "unclear": 0},
        ):
            got = M.notice(bad_ov)
            if got != "":
                check(False, "notice() empty when same < 1 or invalid", f"ov={bad_ov!r} -> {got!r}")
                break
        else:
            check(True, "notice() empty when same < 1 or invalid")

        n1 = M.notice({"state": "read", "same": 1, "other": 0, "unclear": 0})
        n2 = M.notice({"state": "read", "same": 2, "other": 1, "unclear": 0})
        n5 = M.notice({"state": "read", "same": 5, "other": 0, "unclear": 2})
        lo1 = n1.lower()
        single_line = bool(n1) and ("\n" not in n1) and ("\r" not in n1) and bool(n2) and ("\n" not in n2)
        says_no_wait = any(w in lo1 for w in ("not wait", "no wait", "nothing wait", "without waiting", "continues", "continuing", "does not wait", "won't wait", "doesn't wait", "immediately"))
        says_may = any(w in lo1 for w in ("may", "might", "could"))
        claims_will = bool(re.search(r"\bwill\s+(run|rerun|re-run|trigger|cause|repeat|invalidate)\b", lo1))
        check(single_line, "notice() returns one non-empty line when same >= 1", f"n1={n1!r}")
        check(says_no_wait and says_may and not claims_will,
              "notice() states nothing waits and checks may (not will) run again",
              f"n1={n1!r} no_wait={says_no_wait} may={says_may} will={claims_will}")
        # Contract v5 #2: "a preflight is" / "N preflights are", without "full"
        check(
            "a preflight is" in n1 and "preflights are" not in n1 and "full" not in n1.lower()
            and "2 preflights are" in n2 and "a preflight is" not in n2 and "full" not in n2.lower()
            and "5 preflights are" in n5 and "full" not in n5.lower(),
            "notice() says 'a preflight is' for 1 and 'N preflights are' for >1, without 'full' (v5 #2)",
            f"n1={n1!r} n2={n2!r} n5={n5!r}",
        )


def test_sync_counts(M) -> None:
    before = "2026-12-20T12:00:00Z"
    now_fresh = "2026-12-20T12:10:00Z"

    with isolated_case() as (root, _):
        # 1) Proven zeros vs unknowns for each field separately
        tel_zero_absent = write_json(root / "tel_zero_absent.json", {"syncTiers": {"unit": 1.2}})
        tel_zero_explicit = write_json(root / "tel_zero_explicit.json", {"syncTiers": {}, "keptGates": 0})
        tel_pos = write_json(root / "tel_pos.json", {"syncTiers": {"unit": 1.0}, "keptGates": 7})
        tel_no_tiers = write_json(root / "tel_no_tiers.json", {"other": 1})
        tel_bad_tiers = write_json(root / "tel_bad_tiers.json", {"syncTiers": []})
        tel_corrupt = root / "tel_corrupt.json"
        tel_corrupt.write_text("{bad", encoding="utf-8")
        tel_non_utf8 = root / "tel_bin.json"
        tel_non_utf8.write_bytes(b"\xff\xfe\x80")
        tel_dir = root / "tel_dir"
        tel_dir.mkdir()

        po_zero = write_json(root / "po_zero.json", {"v": 1, "gates": {}})
        po_two = write_json(root / "po_two.json", {"v": 1, "gates": {
            "g1": {"at": "2026-12-20T12:05:00Z", "secs": 1.0},
            "g2": {"at": "2026-12-20T12:06:00Z", "secs": 2.0},
        }})
        po_bad_v = write_json(root / "po_bad_v.json", {"v": 2, "gates": {}})
        po_bad_gates = write_json(root / "po_bad_gates.json", {"v": 1, "gates": []})
        po_corrupt = root / "po_corrupt.json"
        po_corrupt.write_text("{", encoding="utf-8")

        pf_empty = write_json(root / "pf_empty.json", {"v": 1, "gates": {}})
        pf_mixed = write_json(root / "pf_mixed.json", {"v": 1, "gates": {
            "g1": {"at": "2026-12-20T10:00:00Z", "secs": 1.0},   # earlier than before, 2h10m old -> repeated & fresh
            "g2": {"at": "2026-12-20T05:00:00Z", "secs": 2.0},   # earlier than before, 7h10m old -> repeated, expired!
            "g3": {"at": "2026-12-20T12:00:00Z", "secs": 1.0},   # equal to before -> NOT earlier
            "g4": {"at": "2026-12-20T12:01:00Z", "secs": 1.0},   # after before -> NOT earlier
        }})
        po_four = write_json(root / "po_four.json", {"v": 1, "gates": {
            "g1": {"at": "2026-12-20T12:05:00Z", "secs": 1.0},
            "g2": {"at": "2026-12-20T12:06:00Z", "secs": 1.0},
            "g3": {"at": "2026-12-20T12:07:00Z", "secs": 1.0},
            "g4": {"at": "2026-12-20T12:08:00Z", "secs": 1.0},
        }})

        # Proven zeros everywhere (Contract v3 #1 adds whole=False default)
        rz = M.sync_counts(None, telemetry=tel_zero_absent, offered=0, passes_out=po_zero,
                           preflight_passes=pf_empty, before=before, now=now_fresh)
        check(
            rz == {"syncRuns": 1, "whole": False, "offered": 0, "kept": 0, "ran": 0, "repeated": 0, "repeatedFresh": 0}
            and all(type(rz[k]) is int for k in ("offered", "kept", "ran", "repeated", "repeatedFresh")),
            "sync_counts() proven zeros for every field (incl. absent keptGates with object syncTiers)",
            f"got {rz!r}",
        )

        # Contract v3 #1: whole parameter (False default, True when whole sync step was reused)
        rw_true = M.sync_counts(None, telemetry=tel_zero_absent, offered=0, passes_out=None,
                                preflight_passes=None, before=before, now=now_fresh, whole=True)
        rw_false = M.sync_counts(None, telemetry=tel_zero_absent, offered=0, passes_out=None,
                                 preflight_passes=None, before=before, now=now_fresh, whole=False)
        check(
            rw_true.get("whole") is True and rw_false.get("whole") is False and rz.get("whole") is False,
            "sync_counts() records whole=True and whole=False (default False) (v3 #1)",
            f"true={rw_true!r} false={rw_false!r}",
        )

        # Explicit keptGates=0 and positive keptGates
        r_ke = M.sync_counts(None, telemetry=tel_zero_explicit, offered=3, passes_out=po_zero,
                             preflight_passes=pf_empty, before=before, now=now_fresh)
        r_kp = M.sync_counts(None, telemetry=tel_pos, offered=10, passes_out=po_zero,
                             preflight_passes=pf_empty, before=before, now=now_fresh)
        check(r_ke.get("kept") == 0 and r_kp.get("kept") == 7,
              "sync_counts() reads explicit keptGates=0 and positive keptGates",
              f"ke={r_ke.get('kept')!r} kp={r_kp.get('kept')!r}")

        # Unknown offered (bool, str, float, negative, None)
        bad_off = [
            v for v in (None, True, False, "0", 1.5, -1)
            if M.sync_counts(None, telemetry=tel_pos, offered=v, passes_out=po_zero,
                             preflight_passes=pf_empty, before=before, now=now_fresh).get("offered") is not None
        ]
        check(not bad_off, "sync_counts() non-int/bool/negative offered -> None", f"failed {bad_off!r}")

        # Unknown kept (missing, None, no syncTiers, wrong syncTiers type, corrupt, non-UTF-8, dir)
        bad_tel = [
            p for p in (None, root / "missing.json", tel_no_tiers, tel_bad_tiers, tel_corrupt, tel_non_utf8, tel_dir)
            if M.sync_counts(None, telemetry=p, offered=0, passes_out=po_zero,
                             preflight_passes=pf_empty, before=before, now=now_fresh).get("kept") is not None
        ]
        check(not bad_tel, "sync_counts() unreadable/malformed telemetry -> kept=None (never 0)", f"failed {bad_tel!r}")

        # Unknown ran (missing, None, bad v, bad gates, corrupt, dir)
        bad_po = [
            p for p in (None, root / "missing.json", po_bad_v, po_bad_gates, po_corrupt, tel_dir)
            if M.sync_counts(None, telemetry=tel_pos, offered=0, passes_out=p,
                             preflight_passes=pf_empty, before=before, now=now_fresh).get("ran") is not None
        ]
        check(not bad_po, "sync_counts() unreadable/malformed passes_out -> ran=None (never 0)", f"failed {bad_po!r}")

        # repeated and repeatedFresh boundaries (< before, == before, > before, <= 6h vs > 6h)
        rm = M.sync_counts(None, telemetry=tel_zero_absent, offered=4, passes_out=po_four,
                           preflight_passes=pf_mixed, before=before, now=now_fresh)
        check(
            rm.get("ran") == 4 and rm.get("repeated") == 2 and rm.get("repeatedFresh") == 1,
            "sync_counts() repeated (< before) and repeatedFresh (<= 6h) boundary check",
            f"got {rm!r}",
        )

        # Exact 6h boundary: 6h00m00s fresh, 6h00m01s expired
        pf_edge = write_json(root / "pf_edge.json", {"v": 1, "gates": {
            "g1": {"at": "2026-12-20T06:00:00Z", "secs": 1.0},
            "g2": {"at": "2026-12-20T05:59:59Z", "secs": 1.0},
        }})
        r_edge = M.sync_counts(None, telemetry=tel_zero_absent, offered=2, passes_out=po_two,
                               preflight_passes=pf_edge, before="2026-12-20T12:00:00Z", now="2026-12-20T12:00:00Z")
        check(r_edge.get("repeated") == 2 and r_edge.get("repeatedFresh") == 1,
              "sync_counts() exact 6h pass expiry boundary (21600s fresh, 21601s expired)",
              f"got {r_edge!r}")

        # Clock set back: now < pass.at -> must NOT falsely mark as fresh!
        r_back = M.sync_counts(None, telemetry=tel_zero_absent, offered=2, passes_out=po_two,
                               preflight_passes=pf_mixed, before=before, now="2026-12-20T04:00:00Z")
        check(r_back.get("repeated") == 2 and r_back.get("repeatedFresh") in (0, None),
              "sync_counts() clock set back (now < pass.at) never marks future pass fresh",
              f"got {r_back!r}")

        # Contract v2 #2: when ran == 0, repeated and repeatedFresh are proven 0 whatever the other files say;
        # when ran > 0, missing preflight_passes or bad before -> repeated & repeatedFresh are None.
        r_ran0_nopf = M.sync_counts(None, telemetry=tel_pos, offered=0, passes_out=po_zero,
                                    preflight_passes=None, before="not-a-timestamp", now=now_fresh)
        r_ran2_nopf = M.sync_counts(None, telemetry=tel_pos, offered=0, passes_out=po_two,
                                    preflight_passes=None, before=before, now=now_fresh)
        r_ran2_badb = M.sync_counts(None, telemetry=tel_pos, offered=0, passes_out=po_two,
                                    preflight_passes=pf_mixed, before="not-a-timestamp", now=now_fresh)
        check(
            r_ran0_nopf.get("ran") == 0 and r_ran0_nopf.get("repeated") == 0 and r_ran0_nopf.get("repeatedFresh") == 0,
            "sync_counts() ran==0 gives proven repeated=0 and repeatedFresh=0 even without preflight_passes/before (v2 #2)",
            f"got {r_ran0_nopf!r}",
        )
        check(
            r_ran2_nopf.get("ran") == 2 and r_ran2_nopf.get("repeated") is None and r_ran2_nopf.get("repeatedFresh") is None
            and r_ran2_badb.get("ran") == 2 and r_ran2_badb.get("repeated") is None and r_ran2_badb.get("repeatedFresh") is None,
            "sync_counts() ran>0 with missing preflight_passes or bad before -> repeated & repeatedFresh are None (v2 #2)",
            f"nopf={r_ran2_nopf!r} badb={r_ran2_badb!r}",
        )

        # Contract v2 #1: ran==0 proven without passes_out when telemetry gateSecsTop names only POST_SYNC
        post_sync_3 = {
            "isabi/build/verify_deployed_shell.py": 1.0,
            "isabi/build/verify_min_shell_parity.py": 1.1,
            "isabi/build/verify_bundle_minify_and_i18n.py": 1.2,
        }
        tel_post3 = write_json(root / "tel_post3.json", {"syncTiers": {"post_sync": 3.3}, "keptGates": 10, "gateSecsTop": post_sync_3})
        tel_other_gate = write_json(root / "tel_other_gate.json", {
            "syncTiers": {"post_sync": 3.3}, "keptGates": 9,
            "gateSecsTop": {**post_sync_3, "isabi/build/verify_other.py": 2.0},
        })
        tel_no_top = write_json(root / "tel_no_top.json", {"syncTiers": {"post_sync": 3.3}, "keptGates": 10})
        tel_bad_top = write_json(root / "tel_bad_top.json", {"syncTiers": {"post_sync": 3.3}, "keptGates": 10, "gateSecsTop": []})
        missing_po = root / "no_such_passes_out.json"

        r_zproof = M.sync_counts(None, telemetry=tel_post3, offered=10, passes_out=missing_po,
                                 preflight_passes=None, before="", now=now_fresh)
        check(
            r_zproof == {"syncRuns": 1, "whole": False, "offered": 10, "kept": 10, "ran": 0, "repeated": 0, "repeatedFresh": 0},
            "sync_counts() missing passes_out + POST_SYNC-only gateSecsTop -> proven ran=0, repeated=0 (v2 #1/#2, v3 #4)",
            f"got {r_zproof!r}",
        )
        # Contract v3 #4: passes_out=None (not given) or empty gateSecsTop={} must keep ran=None;
        # >=1 POST_SYNC key proves ran=0; ISABI_GATE_TOP_N='0' or non-numeric defaults to 10 (ran=0), '1'..'3' -> None
        tel_post1 = write_json(root / "tel_post1.json", {
            "syncTiers": {"post_sync": 1.0}, "keptGates": 10,
            "gateSecsTop": {"isabi/build/verify_deployed_shell.py": 1.0},
        })
        tel_empty_top = write_json(root / "tel_empty_top.json", {
            "syncTiers": {"post_sync": 0.0}, "keptGates": 0, "gateSecsTop": {},
        })
        r_po_none_post = M.sync_counts(None, telemetry=tel_post3, offered=10, passes_out=None,
                                       preflight_passes=pf_mixed, before=before, now=now_fresh)
        r_empty_top = M.sync_counts(None, telemetry=tel_empty_top, offered=0, passes_out=missing_po,
                                    preflight_passes=pf_mixed, before=before, now=now_fresh)
        r_post1 = M.sync_counts(None, telemetry=tel_post1, offered=10, passes_out=missing_po,
                                preflight_passes=None, before="", now=now_fresh)
        check(
            r_po_none_post.get("ran") is None and r_po_none_post.get("repeated") is None
            and r_empty_top.get("ran") is None and r_empty_top.get("repeated") is None
            and r_post1.get("ran") == 0 and r_post1.get("repeated") == 0 and r_post1.get("repeatedFresh") == 0,
            "sync_counts() passes_out=None or empty gateSecsTop={} stays None; >=1 POST_SYNC key proves 0 (v3 #4)",
            f"po_none={r_po_none_post!r} empty_top={r_empty_top!r} post1={r_post1!r}",
        )
        top_def_bad = []
        for n_str in ("0", "4", "abc"):
            with scoped_env({"ISABI_GATE_TOP_N": n_str}):
                r_d = M.sync_counts(None, telemetry=tel_post3, offered=10, passes_out=missing_po,
                                    preflight_passes=None, before="", now=now_fresh)
                if r_d.get("ran") != 0:
                    top_def_bad.append((n_str, r_d.get("ran")))
        check(not top_def_bad, "sync_counts() ISABI_GATE_TOP_N in {'0', '4', 'abc'} allows proven ran=0 (v3 #4)",
              f"failed {top_def_bad!r}")

        # Every condition that must keep ran unknown (None) under v2 #1
        tel_other_only = write_json(root / "tel_other_only.json", {
            "syncTiers": {"unit": 2.0}, "keptGates": 0,
            "gateSecsTop": {"isabi/build/verify_other.py": 2.0},
        })
        tel_no_top_k0 = write_json(root / "tel_no_top_k0.json", {"syncTiers": {"post_sync": 3.3}})
        tel_null_top = write_json(root / "tel_null_top.json", {"syncTiers": {"post_sync": 3.3}, "keptGates": 10, "gateSecsTop": None})

        missing_top_bad = []
        for label, tel_p, po_p in (
            ("missing_po+no_top", tel_no_top, missing_po),
            ("none_po+no_top", tel_no_top, None),
            ("missing_po+no_top_k0", tel_no_top_k0, missing_po),
            ("none_po+no_top_k0", tel_no_top_k0, None),
            ("missing_po+null_top", tel_null_top, missing_po),
            ("missing_po+bad_top", tel_bad_top, missing_po),
        ):
            r_x = M.sync_counts(None, telemetry=tel_p, offered=10, passes_out=po_p,
                                preflight_passes=pf_mixed, before=before, now=now_fresh)
            if r_x.get("ran") is not None or r_x.get("repeated") is not None or r_x.get("repeatedFresh") is not None:
                missing_top_bad.append((label, r_x))
        check(
            not missing_top_bad,
            "sync_counts() keeps ran/repeated/repeatedFresh=None when gateSecsTop is missing or non-dict (v2 #1)",
            f"failed {missing_top_bad!r}",
        )

        other_gate_bad = []
        for label, tel_p, po_p in (
            ("missing_po+post_plus_other", tel_other_gate, missing_po),
            ("none_po+post_plus_other", tel_other_gate, None),
            ("missing_po+other_only", tel_other_only, missing_po),
            ("none_po+other_only", tel_other_only, None),
        ):
            r_x = M.sync_counts(None, telemetry=tel_p, offered=10, passes_out=po_p,
                                preflight_passes=pf_mixed, before=before, now=now_fresh)
            if r_x.get("ran") is not None or r_x.get("repeated") is not None or r_x.get("repeatedFresh") is not None:
                other_gate_bad.append((label, r_x))
        check(
            not other_gate_bad,
            "sync_counts() keeps ran/repeated/repeatedFresh=None when gateSecsTop names any non-POST_SYNC gate (v2 #1)",
            f"failed {other_gate_bad!r}",
        )

        r_unk_notel = M.sync_counts(None, telemetry=tel_no_tiers, offered=10, passes_out=missing_po,
                                    preflight_passes=pf_mixed, before=before, now=now_fresh)
        r_unk_exists_bad = M.sync_counts(None, telemetry=tel_post3, offered=10, passes_out=po_corrupt,
                                         preflight_passes=pf_mixed, before=before, now=now_fresh)
        top_le3_bad = []
        for n_str in ("1", "2", "3"):
            with scoped_env({"ISABI_GATE_TOP_N": n_str}):
                r_n = M.sync_counts(None, telemetry=tel_post3, offered=10, passes_out=missing_po,
                                    preflight_passes=pf_mixed, before=before, now=now_fresh)
                if r_n.get("ran") is not None:
                    top_le3_bad.append((n_str, r_n.get("ran")))
        check(
            r_unk_notel.get("ran") is None and r_unk_exists_bad.get("ran") is None and not top_le3_bad,
            "sync_counts() keeps ran=None when telemetry invalid, passes_out exists unreadable, or ISABI_GATE_TOP_N<=3 (v2 #1)",
            f"notel={r_unk_notel.get('ran')!r} exists_bad={r_unk_exists_bad.get('ran')!r} top<=3={top_le3_bad!r}",
        )

        # Contract v2 #3: now accepts datetime or ISO string; anything else means present
        now_dt_edge = dt.datetime(2026, 12, 20, 12, 0, 0, tzinfo=dt.timezone.utc)
        r_now_dt = M.sync_counts(None, telemetry=tel_zero_absent, offered=2, passes_out=po_two,
                                 preflight_passes=pf_edge, before="2026-12-20T12:00:00Z", now=now_dt_edge)
        check(r_now_dt.get("repeated") == 2 and r_now_dt.get("repeatedFresh") == 1,
              "sync_counts() accepts datetime object for now (v2 #3)", f"got {r_now_dt!r}")

        recent_iso = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(minutes=5)).strftime("%Y-%m-%dT%H:%M:%SZ")
        before_future = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=1)).strftime("%Y-%m-%dT%H:%M:%SZ")
        pf_present = write_json(root / "pf_present.json", {"v": 1, "gates": {
            "g1": {"at": recent_iso, "secs": 1.0},
            "g2": {"at": "2020-01-01T00:00:00Z", "secs": 1.0},
        }})
        r_now_fallback = M.sync_counts(None, telemetry=tel_zero_absent, offered=2, passes_out=po_two,
                                       preflight_passes=pf_present, before=before_future, now="not-a-timestamp")
        check(r_now_fallback.get("repeated") == 2 and r_now_fallback.get("repeatedFresh") == 1,
              "sync_counts() invalid now falls back to present (v2 #3)", f"got {r_now_fallback!r}")

        # Independent zero vs unknown per field (one unknown field must not poison unrelated fields)
        r_ind1 = M.sync_counts(None, telemetry=tel_no_tiers, offered=0, passes_out=po_zero,
                               preflight_passes=pf_empty, before=before, now=now_fresh)
        r_ind2 = M.sync_counts(None, telemetry=tel_zero_absent, offered=None, passes_out=po_zero,
                               preflight_passes=pf_empty, before=before, now=now_fresh)
        r_ind3 = M.sync_counts(None, telemetry=tel_zero_absent, offered=0, passes_out=None,
                               preflight_passes=pf_empty, before=before, now=now_fresh)
        check(
            r_ind1 == {"syncRuns": 1, "whole": False, "offered": 0, "kept": None, "ran": 0, "repeated": 0, "repeatedFresh": 0}
            and r_ind2 == {"syncRuns": 1, "whole": False, "offered": None, "kept": 0, "ran": 0, "repeated": 0, "repeatedFresh": 0}
            and r_ind3 == {"syncRuns": 1, "whole": False, "offered": 0, "kept": 0, "ran": None, "repeated": None, "repeatedFresh": None},
            "sync_counts() zero vs unknown stays independent per field",
            f"ind1={r_ind1!r} ind2={r_ind2!r} ind3={r_ind3!r}",
        )

        # Two-run accumulation: ran/repeated/repeatedFresh add up; offered/kept describe newest run
        run1 = M.sync_counts(None, telemetry=tel_zero_absent, offered=10, passes_out=po_four,
                             preflight_passes=pf_mixed, before=before, now=now_fresh)
        run2 = M.sync_counts(run1, telemetry=tel_pos, offered=6, passes_out=po_two,
                             preflight_passes=pf_mixed, before=before, now=now_fresh)
        check(
            run2 == {"syncRuns": 2, "whole": False, "offered": 6, "kept": 7, "ran": 6, "repeated": 4, "repeatedFresh": 2},
            "sync_counts() over two good runs sums ran/repeated/repeatedFresh and takes newest offered/kept",
            f"run1={run1!r} run2={run2!r}",
        )

        # Contract v3 #5: in a second or later run, a gate in ran whose preflight pass is dated >= before
        # makes repeated and repeatedFresh None (earlier run may have re-dated it); first run simply skips it.
        po_g3 = write_json(root / "po_g3.json", {"v": 1, "gates": {"g3": {"at": "2026-12-20T12:15:00Z", "secs": 1.0}}})
        po_g4 = write_json(root / "po_g4.json", {"v": 1, "gates": {"g4": {"at": "2026-12-20T12:15:00Z", "secs": 1.0}}})
        r1_eq = M.sync_counts(None, telemetry=tel_zero_absent, offered=1, passes_out=po_g3,
                              preflight_passes=pf_mixed, before=before, now=now_fresh)
        r2_eq = M.sync_counts(run1, telemetry=tel_pos, offered=1, passes_out=po_g3,
                              preflight_passes=pf_mixed, before=before, now=now_fresh)
        r2_gt = M.sync_counts(run1, telemetry=tel_pos, offered=1, passes_out=po_g4,
                              preflight_passes=pf_mixed, before=before, now=now_fresh)
        check(
            r1_eq.get("repeated") == 0 and r1_eq.get("repeatedFresh") == 0
            and r2_eq.get("ran") == 5 and r2_eq.get("repeated") is None and r2_eq.get("repeatedFresh") is None
            and r2_gt.get("ran") == 5 and r2_gt.get("repeated") is None and r2_gt.get("repeatedFresh") is None,
            "sync_counts() run 2+ with preflight pass at >= before -> repeated/repeatedFresh=None; run 1 skips it (v3 #5)",
            f"r1_eq={r1_eq!r} r2_eq={r2_eq!r} r2_gt={r2_gt!r}",
        )

        # Sticky None: unknown in run 1 MUST stay None after a good run 2 (all and partial)
        bad_run1_all = M.sync_counts(None, telemetry=tel_zero_absent, offered=5, passes_out=None,
                                     preflight_passes=pf_mixed, before=before, now=now_fresh)
        after_good2_all = M.sync_counts(bad_run1_all, telemetry=tel_pos, offered=8, passes_out=po_two,
                                        preflight_passes=pf_mixed, before=before, now=now_fresh)
        check(
            after_good2_all["syncRuns"] == 2
            and after_good2_all["offered"] == 8 and after_good2_all["kept"] == 7
            and after_good2_all["ran"] is None
            and after_good2_all["repeated"] is None
            and after_good2_all["repeatedFresh"] is None,
            "sync_counts() unknown ran/repeated/repeatedFresh in run 1 stay None after good run 2",
            f"got {after_good2_all!r}",
        )

        bad_run1_part = M.sync_counts(None, telemetry=tel_zero_absent, offered=5, passes_out=po_two,
                                      preflight_passes=None, before=before, now=now_fresh)
        after_good2_part = M.sync_counts(bad_run1_part, telemetry=tel_pos, offered=8, passes_out=po_two,
                                         preflight_passes=pf_mixed, before=before, now=now_fresh)
        check(
            after_good2_part["syncRuns"] == 2
            and after_good2_part["ran"] == 4
            and after_good2_part["repeated"] is None
            and after_good2_part["repeatedFresh"] is None,
            "sync_counts() partial unknown (repeated=None) in run 1 stays None while ran still sums",
            f"got {after_good2_part!r}",
        )

        # Contract v4 #1: prev={"uncounted": True} returns {"uncounted": True} and nothing else; uncounted=False counts normally
        r_unc_ran = M.sync_counts({"uncounted": True}, telemetry=tel_pos, offered=8, passes_out=po_two,
                                  preflight_passes=pf_mixed, before=before, now=now_fresh)
        r_unc_whole = M.sync_counts({"uncounted": True}, telemetry=None, offered=None, passes_out=None,
                                    preflight_passes=None, before=None, whole=True)
        r_unc_false = M.sync_counts(
            {"uncounted": False, "syncRuns": 1, "whole": False, "offered": 1, "kept": 1, "ran": 1, "repeated": 0, "repeatedFresh": 0},
            telemetry=tel_pos, offered=8, passes_out=po_two, preflight_passes=pf_mixed, before=before, now=now_fresh,
        )
        check(
            r_unc_ran == {"uncounted": True}
            and r_unc_whole == {"uncounted": True}
            and r_unc_false.get("syncRuns") == 2
            and r_unc_false.get("whole") is False
            and r_unc_false.get("offered") == 8
            and r_unc_false.get("kept") == 7
            and r_unc_false.get("ran") == 3
            and r_unc_false.get("repeated") == 2
            and r_unc_false.get("repeatedFresh") == 1
            and "uncounted" not in r_unc_false,
            "sync_counts() prev={'uncounted': True} returns exact {'uncounted': True} while uncounted=False counts normally (v4 #1)",
            f"unc_ran={r_unc_ran!r} unc_whole={r_unc_whole!r} unc_false={r_unc_false!r}",
        )

        # Contract v4 #2: whole is True only if this run AND every prior run under the lock was whole
        r1_ran_v4 = M.sync_counts(None, telemetry=tel_pos, offered=8, passes_out=po_two,
                                  preflight_passes=pf_mixed, before=before, now=now_fresh)
        r2_ran_then_whole = M.sync_counts(r1_ran_v4, telemetry=None, offered=None, passes_out=None,
                                          preflight_passes=None, before=None, whole=True)
        r1_whole_v4 = M.sync_counts(None, telemetry=None, offered=None, passes_out=None,
                                    preflight_passes=None, before=None, whole=True)
        r2_whole_then_ran = M.sync_counts(r1_whole_v4, telemetry=tel_pos, offered=8, passes_out=po_two,
                                          preflight_passes=pf_mixed, before=before, now=now_fresh)
        r2_missing_whole = M.sync_counts({"syncRuns": 1}, telemetry=None, offered=None, passes_out=None,
                                         preflight_passes=None, before=None, whole=True)
        r2_all_whole = M.sync_counts(r1_whole_v4, telemetry=None, offered=None, passes_out=None,
                                     preflight_passes=None, before=None, whole=True)
        check(
            r2_ran_then_whole.get("syncRuns") == 2 and r2_ran_then_whole.get("whole") is False
            and r2_whole_then_ran.get("syncRuns") == 2 and r2_whole_then_ran.get("whole") is False
            and r2_missing_whole.get("syncRuns") == 2 and r2_missing_whole.get("whole") is False
            and r2_all_whole.get("syncRuns") == 2 and r2_all_whole.get("whole") is True,
            "sync_counts() whole is True only if this run and every prior run under the lock was whole (v4 #2)",
            f"ran_then_w={r2_ran_then_whole!r} w_then_ran={r2_whole_then_ran!r} missing_w={r2_missing_whole!r} all_w={r2_all_whole!r}",
        )


def test_gained_on_real_repos(M) -> None:
    with isolated_case() as (root, _):
        repo = root / "repo"
        c0 = init_repo(repo)

        # Same commit -> none, 0, []
        g_same = M.gained(repo, c0, c0)
        check(g_same == {"kind": "none", "files": 0, "paths": []},
              "gained() same commit -> none, 0, []", f"got {g_same!r}")

        # Build-only change
        c_build = commit_files(repo, {"build/z.py": "z\n", "build/sub/a.py": "a\n"}, "build only")
        g_bo = M.gained(repo, c0, c_build)
        check(g_bo == {"kind": "build_only", "files": 2, "paths": ["build/sub/a.py", "build/z.py"]},
              "gained() build-only commits -> build_only with sorted paths", f"got {g_bo!r}")

        # Other files (including tricky prefix build_other/ and build.py)
        c_tricky = commit_files(repo, {"build_other/x.py": "x\n"}, "tricky prefix")
        g_tricky = M.gained(repo, c_build, c_tricky)
        check(g_tricky == {"kind": "other_files", "files": 1, "paths": ["build_other/x.py"]},
              "gained() build_other/ prefix is other_files (not build_only)", f"got {g_tricky!r}")

        c_other = commit_files(repo, {"build/b.py": "b\n", "js/app.js": "console.log(1);\n"}, "mixed")
        g_other = M.gained(repo, c_tricky, c_other)
        check(g_other == {"kind": "other_files", "files": 2, "paths": ["build/b.py", "js/app.js"]},
              "gained() mixed build/ and js/ -> other_files", f"got {g_other!r}")

        # Not an ancestor (reversed order)
        g_rev = M.gained(repo, c_other, c0)
        check(g_rev == {"kind": "unknown", "files": None, "paths": None},
              "gained() reversed commits (not ancestor) -> unknown", f"got {g_rev!r}")

        # Not an ancestor (diverged branch)
        run_git(repo, "checkout", "-q", "-b", "side", c0)
        c_side = commit_files(repo, {"build/side.py": "side\n"}, "side")
        run_git(repo, "checkout", "-q", "main")
        g_div = M.gained(repo, c_side, c_other)
        check(g_div == {"kind": "unknown", "files": None, "paths": None},
              "gained() diverged branches -> unknown", f"got {g_div!r}")

        # Deleted files (build-only delete vs other delete)
        c_del_b = commit_files(repo, {"build/z.py": None}, "del build")
        g_del_b = M.gained(repo, c_other, c_del_b)
        check(g_del_b == {"kind": "build_only", "files": 1, "paths": ["build/z.py"]},
              "gained() deleted build file -> build_only", f"got {g_del_b!r}")

        c_del_o = commit_files(repo, {"js/app.js": None}, "del app")
        g_del_o = M.gained(repo, c_del_b, c_del_o)
        check(g_del_o == {"kind": "other_files", "files": 1, "paths": ["js/app.js"]},
              "gained() deleted non-build file -> other_files", f"got {g_del_o!r}")

        # Renamed files: within build/ vs across js/ -> build/ (must catch deleted js/ source!)
        payload = "line\n" * 40
        c_ren_seed = commit_files(repo, {"build/old_tool.py": payload, "js/src_mod.js": payload}, "seed renames")
        c_ren_b = commit_files(repo, {"build/old_tool.py": None, "build/new_tool.py": payload}, "rename within build")
        g_ren_b = M.gained(repo, c_ren_seed, c_ren_b)
        check(g_ren_b["kind"] == "build_only" and g_ren_b["files"] >= 1 and all(p.startswith("build/") for p in g_ren_b["paths"]),
              "gained() rename within build/ -> build_only", f"got {g_ren_b!r}")

        c_ren_cross = commit_files(repo, {"js/src_mod.js": None, "build/moved_mod.js": payload}, "rename js -> build")
        g_ren_cross = M.gained(repo, c_ren_b, c_ren_cross)
        check(g_ren_cross["kind"] == "other_files",
              "gained() rename from js/ into build/ -> other_files (not fooled by rename detection)",
              f"got {g_ren_cross!r}")

        # More than 20 paths (25 files) -> files=25, paths=first 20 sorted
        many_files = {f"build/m{i:02d}.py": f"{i}\n" for i in range(25)}
        c_many = commit_files(repo, many_files, "25 build files")
        g_many = M.gained(repo, c_ren_cross, c_many)
        expected_20 = sorted(many_files.keys())[:20]
        check(
            g_many == {"kind": "build_only", "files": 25, "paths": expected_20},
            "gained() >20 paths returns full count 25 and first 20 sorted paths",
            f"got kind={g_many.get('kind')} files={g_many.get('files')} len_paths={len(g_many.get('paths') or [])}",
        )

        # Non-ASCII paths (no octal quoting, clean UTF-8)
        na_build = "build/caf\u00e9_tool.py"
        c_na_b = commit_files(repo, {na_build: "u\n"}, "non-ascii build")
        g_na_b = M.gained(repo, c_many, c_na_b)
        check(
            g_na_b == {"kind": "build_only", "files": 1, "paths": [na_build]},
            "gained() non-ASCII build path decoded cleanly without git octal quotes",
            f"got {g_na_b!r}",
        )

        na_other = "js/na\u00efve_mod.js"
        c_na_o = commit_files(repo, {na_other: "u\n"}, "non-ascii other")
        g_na_o = M.gained(repo, c_na_b, c_na_o)
        check(
            g_na_o == {"kind": "other_files", "files": 1, "paths": [na_other]},
            "gained() non-ASCII non-build path -> other_files",
            f"got {g_na_o!r}",
        )

        # Contract v3 #6: two distinct commits with identical files -> none, 0, []; same hash skips git
        c_tmp_add = commit_files(repo, {"js/temp_revert.js": "temp\n"}, "add temp")
        c_tmp_del = commit_files(repo, {"js/temp_revert.js": None}, "revert temp")
        run_git(repo, "commit", "-q", "--allow-empty", "-m", "empty commit")
        c_empty = run_git(repo, "rev-parse", "HEAD")
        g_eq_revert = M.gained(repo, c_na_o, c_tmp_del)
        g_eq_empty = M.gained(repo, c_tmp_del, c_empty)
        g_same_nogit = M.gained(root / "missing_repo_nogit", SHA_A1, SHA_A1)
        check(
            g_eq_revert == {"kind": "none", "files": 0, "paths": []}
            and g_eq_empty == {"kind": "none", "files": 0, "paths": []}
            and g_same_nogit == {"kind": "none", "files": 0, "paths": []},
            "gained() equal files across two commits -> none/0/[]; same hash returns none without git (v3 #6)",
            f"revert={g_eq_revert!r} empty={g_eq_empty!r} nogit={g_same_nogit!r}",
        )

        # Unknown hash, invalid hashes, option injection, missing repo, non-git folder
        non_git = root / "not_a_repo"
        non_git.mkdir()
        unk = {"kind": "unknown", "files": None, "paths": None}
        bad_gained_cases = [
            ("unknown hash", repo, c0, "f" * 40),
            ("invalid short hash", repo, "abc", c0),
            ("uppercase hash", repo, c0.upper(), c0),
            ("flag injection", repo, "--all", c0),
            ("None hash", repo, None, c0),
            ("missing repo", root / "missing_repo", c0, c_build),
            ("non-git folder", non_git, c0, c_build),
        ]
        failed_bg = []
        for label, r_arg, o_arg, n_arg in bad_gained_cases:
            try:
                got = M.gained(r_arg, o_arg, n_arg)
                if got != unk:
                    failed_bg.append((label, got))
            except Exception as exc:
                failed_bg.append((label, repr(exc)))
        check(not failed_bg, "gained() unknown/invalid hashes and bad repos -> unknown without raising",
              f"failed {failed_bg!r}")


def test_release_reuse(M) -> None:
    with isolated_case() as (root, _):
        site_repo = root / "site"
        app_repo = root / "app"
        s0 = init_repo(site_repo)
        a0 = init_repo(app_repo)
        s1 = commit_files(site_repo, {"build/tool.py": "v2\n"}, "site tool")
        repos = {"site": site_repo, "app": app_repo}

        # 1) sync == "ran" with single entry, valid reason, steps, gained
        batch = {
            "holder": "HOLDER_SENTINEL",
            "title": "TITLE_SENTINEL",
            "preLock": {"reuse": "transferred"},
            "base": {"site": s1, "app": a0},
            "entries": [{
                "branch": "BRANCH_SENTINEL",
                "summary": "SUMMARY_SENTINEL",
                "ticket": {"main": {"site": s0, "app": a0}},
            }],
        }
        state = {
            "reused": ["main:desktop", "gates:g1"],
            "secs": {"sync": 2500.0, "main:desktop": 0.0, "main:mobile": 600.0, "gates:g1": 0.0, "gates:g2": 10.0, "gates:g3": 5.0, "deploy": 20.0},
            "passReuse": {"syncRuns": 2, "offered": 10, "kept": 0, "ran": 5, "repeated": 3, "repeatedFresh": 2},
        }
        rr = M.release_reuse(batch, state, repos)
        check(
            rr.get("v") == 1
            and rr.get("reason") == "transferred"
            and rr.get("sync") == "ran"
            and rr.get("syncRuns") == 2 and rr.get("offered") is None and rr.get("kept") is None
            and rr.get("ran") == 5 and rr.get("repeated") == 3 and rr.get("repeatedFresh") == 2
            and rr.get("steps") == {"main": {"kept": 1, "ran": 1}, "gates": {"kept": 1, "ran": 2}}
            and rr.get("gained") == {
                "site": {"kind": "build_only", "files": 1, "paths": ["build/tool.py"]},
                "app": {"kind": "none", "files": 0, "paths": []},
            },
            "release_reuse() ran sync with steps, counts (offered/kept None on syncRuns>1), and single-entry gained (v5 #1)",
            f"got {rr!r}",
        )
        # Contract v5 #1 both sides: syncRuns==1 keeps offered/kept (including proven 0); syncRuns>1 sets offered/kept to None
        rr_one_pos = M.release_reuse(
            {"preLock": {"reuse": "transferred"}},
            {"secs": {}, "passReuse": {"syncRuns": 1, "whole": False, "offered": 10, "kept": 6, "ran": 4, "repeated": 2, "repeatedFresh": 1}},
            repos,
        )
        rr_one_zero = M.release_reuse(
            {"preLock": {"reuse": "main_moved"}},
            {"secs": {}, "passReuse": {"syncRuns": 1, "whole": False, "offered": 0, "kept": 0, "ran": 0, "repeated": 0, "repeatedFresh": 0}},
            repos,
        )
        rr_two_zero = M.release_reuse(
            {"preLock": {"reuse": "transferred"}},
            {"secs": {}, "passReuse": {"syncRuns": 2, "whole": False, "offered": 8, "kept": 7, "ran": 0, "repeated": 0, "repeatedFresh": 0}},
            repos,
        )
        rr_three = M.release_reuse(
            {"preLock": {"reuse": "transferred"}},
            {"secs": {}, "passReuse": {"syncRuns": 3, "whole": False, "offered": 12, "kept": 9, "ran": 6, "repeated": 4, "repeatedFresh": 3}},
            repos,
        )
        check(
            rr_one_pos.get("sync") == "ran" and rr_one_pos.get("syncRuns") == 1
            and rr_one_pos.get("offered") == 10 and rr_one_pos.get("kept") == 6
            and rr_one_pos.get("ran") == 4 and rr_one_pos.get("repeated") == 2 and rr_one_pos.get("repeatedFresh") == 1
            and rr_one_zero.get("sync") == "ran" and rr_one_zero.get("syncRuns") == 1
            and rr_one_zero.get("offered") == 0 and rr_one_zero.get("kept") == 0
            and rr_one_zero.get("ran") == 0 and rr_one_zero.get("repeated") == 0 and rr_one_zero.get("repeatedFresh") == 0
            and rr_two_zero.get("sync") == "ran" and rr_two_zero.get("syncRuns") == 2
            and rr_two_zero.get("offered") is None and rr_two_zero.get("kept") is None
            and rr_two_zero.get("ran") == 0 and rr_two_zero.get("repeated") == 0 and rr_two_zero.get("repeatedFresh") == 0
            and rr_three.get("sync") == "ran" and rr_three.get("syncRuns") == 3
            and rr_three.get("offered") is None and rr_three.get("kept") is None
            and rr_three.get("ran") == 6 and rr_three.get("repeated") == 4 and rr_three.get("repeatedFresh") == 3,
            "release_reuse() keeps offered/kept on syncRuns==1 (including 0) and sets them None on syncRuns>1 while keeping syncRuns/ran/repeated/repeatedFresh (v5 #1)",
            f"one_pos={rr_one_pos!r} one_zero={rr_one_zero!r} two_zero={rr_two_zero!r} three={rr_three!r}",
        )
        raw_rr = json.dumps(rr)
        leaked = [s for s in ("HOLDER_SENTINEL", "BRANCH_SENTINEL", "TITLE_SENTINEL", "SUMMARY_SENTINEL", str(root)) if s in raw_rr]
        check(not leaked, "release_reuse() leaks no names or absolute paths (Rule 5)", f"leaked {leaked}")

        # 2) Contract v3 #2: sync == "reused" comes from passReuse.syncRuns>=1 and passReuse.whole is True
        #    (state["reused"] containing "sync" alone no longer decides sync)
        state_reused = {
            "reused": ["main:desktop", "main:mobile"],
            "secs": {"sync": 0.0, "main:desktop": 0.0, "main:mobile": 0.0},
            "passReuse": {"syncRuns": 1, "whole": True, "offered": 5, "kept": 5, "ran": 0, "repeated": 0, "repeatedFresh": 0},
        }
        rr_reused = M.release_reuse({"preLock": {"reuse": "exact"}, "base": {"site": s0, "app": a0}, "entries": []}, state_reused, repos)
        check(
            rr_reused.get("reason") == "exact"
            and rr_reused.get("sync") == "reused"
            and all(rr_reused.get(k) is None for k in ("syncRuns", "offered", "kept", "ran", "repeated", "repeatedFresh"))
            and rr_reused.get("steps") == {"main": {"kept": 2, "ran": 0}, "gates": {"kept": 0, "ran": 0}}
            and rr_reused.get("gained") is None,
            "release_reuse() whole=True sets sync='reused', all sync counts None, and steps proven zeros (v3 #2)",
            f"got {rr_reused!r}",
        )

        # Negative sides of v3 #2: "sync" in state["reused"] ignored when syncRuns absent or whole is False
        rr_sync_no_runs = M.release_reuse(
            {"preLock": {"reuse": "exact"}},
            {"reused": ["sync"], "secs": {"sync": 0.0}},
            repos,
        )
        rr_sync_whole_false = M.release_reuse(
            {"preLock": {"reuse": "exact"}},
            {"reused": ["sync"], "secs": {"sync": 5.0}, "passReuse": {"syncRuns": 1, "whole": False, "offered": 1, "kept": 1, "ran": 0, "repeated": 0, "repeatedFresh": 0}},
            repos,
        )
        check(
            rr_sync_no_runs.get("sync") == "unknown" and rr_sync_whole_false.get("sync") == "ran",
            "release_reuse() ignores 'sync' in state['reused'] when syncRuns missing (-> unknown) or whole=False (-> ran) (v3 #2)",
            f"no_runs={rr_sync_no_runs.get('sync')!r} whole_false={rr_sync_whole_false.get('sync')!r}",
        )

        # Contract v3 #3: steps in reused count as kept ONLY when secs[k]==0; >0 counts as ran; absent from secs not counted
        rr_steps_v3 = M.release_reuse(
            {"preLock": {"reuse": "exact"}},
            {
                "reused": ["main:desktop", "main:mobile", "main:boot", "gates:g1", "gates:g2", "gates:g_missing"],
                "secs": {"main:desktop": 0.0, "main:mobile": 42.5, "gates:g1": 0, "gates:g2": 3.1, "gates:g3": 1.0},
            },
            repos,
        )
        check(
            rr_steps_v3.get("steps") == {"main": {"kept": 1, "ran": 1}, "gates": {"kept": 1, "ran": 2}},
            "release_reuse() steps in reused with secs>0 count as ran and missing from secs are ignored (v3 #3)",
            f"got {rr_steps_v3.get('steps')!r}",
        )

        # Contract v4 #1: release_reuse() with uncounted=True -> sync="unknown" and all 6 counts None; uncounted=False runs normally
        count_keys = ("syncRuns", "offered", "kept", "ran", "repeated", "repeatedFresh")
        rr_unc_bare = M.release_reuse(
            {"preLock": {"reuse": "exact"}},
            {"secs": {}, "passReuse": {"uncounted": True}},
            repos,
        )
        rr_unc_ran = M.release_reuse(
            {"preLock": {"reuse": "exact"}},
            {"secs": {}, "passReuse": {"uncounted": True, "syncRuns": 1, "whole": False, "offered": 2, "kept": 1, "ran": 1, "repeated": 0, "repeatedFresh": 0}},
            repos,
        )
        rr_unc_whole = M.release_reuse(
            {"preLock": {"reuse": "exact"}},
            {"secs": {}, "passReuse": {"uncounted": True, "syncRuns": 2, "whole": True}},
            repos,
        )
        rr_unc_ok = M.release_reuse(
            {"preLock": {"reuse": "exact"}},
            {"secs": {}, "passReuse": {"uncounted": False, "syncRuns": 1, "whole": False, "offered": 2, "kept": 1, "ran": 1, "repeated": 0, "repeatedFresh": 0}},
            repos,
        )
        check(
            rr_unc_bare.get("sync") == "unknown" and all(rr_unc_bare.get(k) is None for k in count_keys)
            and rr_unc_ran.get("sync") == "unknown" and all(rr_unc_ran.get(k) is None for k in count_keys)
            and rr_unc_whole.get("sync") == "unknown" and all(rr_unc_whole.get(k) is None for k in count_keys)
            and rr_unc_ok.get("sync") == "ran" and rr_unc_ok.get("syncRuns") == 1
            and rr_unc_ok.get("offered") == 2 and rr_unc_ok.get("kept") == 1
            and rr_unc_ok.get("ran") == 1 and rr_unc_ok.get("repeated") == 0 and rr_unc_ok.get("repeatedFresh") == 0,
            "release_reuse() uncounted=True gives sync='unknown' and all counts None while uncounted=False runs normally (v4 #1)",
            f"bare={rr_unc_bare!r} ran={rr_unc_ran!r} whole={rr_unc_whole!r} ok={rr_unc_ok!r}",
        )

        # Contract v4 #2: chained sync_counts (whole=False then whole=True) keeps sync='ran'; all-whole gives sync='reused'
        sc_kw = dict(telemetry=None, offered=None, passes_out=None, preflight_passes=None, before=None)
        sc_mixed = M.sync_counts(M.sync_counts(None, **sc_kw, whole=False), **sc_kw, whole=True)
        sc_all_w = M.sync_counts(M.sync_counts(None, **sc_kw, whole=True), **sc_kw, whole=True)
        rr_mixed_w = M.release_reuse({"preLock": {"reuse": "exact"}}, {"secs": {}, "passReuse": sc_mixed}, repos)
        rr_all_w = M.release_reuse({"preLock": {"reuse": "exact"}}, {"secs": {}, "passReuse": sc_all_w}, repos)
        check(
            rr_mixed_w.get("sync") == "ran" and rr_mixed_w.get("syncRuns") == 2
            and rr_all_w.get("sync") == "reused" and all(rr_all_w.get(k) is None for k in count_keys),
            "release_reuse() whole=False then whole=True stays sync='ran' while all-whole gives sync='reused' (v4 #2)",
            f"mixed={rr_mixed_w!r} all_w={rr_all_w!r}",
        )

        # Contract v4 #4: steps kept needs numeric 0 in state['secs']; False, None, and text are not 0
        rr_steps_v4_bad = M.release_reuse(
            {"preLock": {"reuse": "exact"}},
            {
                "reused": ["main:desktop", "main:mobile", "main:boot", "gates:g1", "gates:g2"],
                "secs": {"main:desktop": False, "main:mobile": None, "main:boot": "0", "gates:g1": False, "gates:g2": ""},
            },
            repos,
        )
        rr_steps_v4_ok = M.release_reuse(
            {"preLock": {"reuse": "exact"}},
            {
                "reused": ["main:desktop", "main:mobile", "gates:g1"],
                "secs": {"main:desktop": 0, "main:mobile": 0.0, "gates:g1": -0.0, "gates:g2": 0},
            },
            repos,
        )
        check(
            rr_steps_v4_bad.get("steps") == {"main": {"kept": 0, "ran": 3}, "gates": {"kept": 0, "ran": 2}}
            and rr_steps_v4_ok.get("steps") == {"main": {"kept": 2, "ran": 0}, "gates": {"kept": 1, "ran": 1}},
            "release_reuse() steps kept needs numeric 0 (not False, None, or text) in state['secs'] (v4 #4)",
            f"bad={rr_steps_v4_bad.get('steps')!r} ok={rr_steps_v4_ok.get('steps')!r}",
        )

        # 3) sync == "unknown", invalid reason -> "unknown", non-dict secs -> steps None, multi-entry -> gained None
        batch_multi = {
            "preLock": {"reuse": "not_a_reason"},
            "base": {"site": s1, "app": a0},
            "entries": [
                {"ticket": {"main": {"site": s0, "app": a0}}},
                {"ticket": {"main": {"site": s0, "app": a0}}},
            ],
        }
        rr_unk = M.release_reuse(batch_multi, {"reused": [], "secs": "bad"}, repos)
        check(
            rr_unk.get("reason") == "unknown"
            and rr_unk.get("sync") == "unknown"
            and all(rr_unk.get(k) is None for k in ("syncRuns", "offered", "kept", "ran", "repeated", "repeatedFresh"))
            and rr_unk.get("steps") == {"main": {"kept": None, "ran": None}, "gates": {"kept": None, "ran": None}}
            and rr_unk.get("gained") is None,
            "release_reuse() unknown sync, invalid reason, bad secs, and multi-entry gained=None",
            f"got {rr_unk!r}",
        )

        # 4) All REASONS accepted verbatim without inference
        bad_reasons = [
            w for w in sorted(EXPECTED_REASONS)
            if M.release_reuse({"preLock": {"reuse": w}}, {"secs": {}}, repos).get("reason") != w
        ]
        check(not bad_reasons, "release_reuse() repeats every word in REASONS verbatim", f"failed {bad_reasons}")

        # 5) Bad inputs never raise
        try:
            rr_bad = M.release_reuse(None, None, None)
            check(isinstance(rr_bad, dict) and rr_bad.get("v") == 1 and rr_bad.get("reason") == "unknown",
                  "release_reuse(None, None, None) never raises and returns unknown form", f"got {rr_bad!r}")
        except Exception as exc:
            check(False, "release_reuse(None, None, None) never raises and returns unknown form", repr(exc))


def test_report_and_cli(M) -> None:
    with isolated_case() as (root, ov_log):
        batch_log = root / "batch_log.jsonl"

        # Build batch log with:
        # - 1 old release row BEFORE --since (to test --since filtering)
        # - 1 old release row WITHOUT passReuse (notRecorded; must NOT add to any other release counter!)
        # - 1 recorded release row with kept=0 (provenZeroKept), repeated=3, repeatedFresh=2, preflightStartAt + takenAt
        # - 1 recorded release row with kept=None (unknownKept), sync="ran", repeated=None
        # - 1 recorded release row with kept=10, sync="ran", repeated=0, repeatedFresh=0
        # - 5 tools_lane pushes (1 without overlap -> notRecorded, 1 same>=1, 1 other>=1, 1 unclear>=1, 1 unknown state)
        # - 2 corrupt lines in batch_log
        batch_lines = [
            # Old before --since
            json.dumps({
                "at": "2026-12-10T05:00:00Z", "version": "19.0.1", "lockSecs": 300.0,
                "takenAt": "2026-12-10T04:55:00Z",
                "entries": [{"preflightStartAt": "2026-12-10T04:00:00Z"}],
            }),
            # Old row without passReuse (within --since)
            json.dumps({
                "at": "2026-12-20T02:00:00Z", "version": "19.1.0", "lockSecs": 400.0,
                "takenAt": "2026-12-20T01:54:00Z",
                "entries": [{"preflightStartAt": "2026-12-20T01:00:00Z"}],
            }),
            # Tools push 1: lands right AT preflightStartAt (boundary: NOT after start!) and has no overlap field
            json.dumps({
                "at": "2026-12-20T03:00:00Z", "event": "tools_lane", "secs": 120.0,
                "pushed": {"site": SHA_S1, "app": SHA_A1}, "under": "free",
            }),
            # Tools push 2: lands inside 19.1.1 window (03:00..04:00), same=2 -> counts ONCE in total & sameBase!
            json.dumps({
                "at": "2026-12-20T03:30:00Z", "event": "tools_lane", "secs": 200.0,
                "pushed": {"site": SHA_S2}, "under": "free",
                "overlap": {"state": "read", "same": 2, "other": 0, "unclear": 0},
            }),
            # Tools push 3: lands AT takenAt (04:00:00Z, boundary: up to takenAt -> INCLUDED!), other=1
            json.dumps({
                "at": "2026-12-20T04:00:00Z", "event": "tools_lane", "secs": 150.0,
                "pushed": {"app": SHA_A2}, "under": "free",
                "overlap": {"state": "read", "same": 0, "other": 1, "unclear": 0},
            }),
            # Release 19.1.1b: overlapping window (03:15..03:45) ALSO contains Tools push 2 -> push 2 still counted ONCE!
            json.dumps({
                "at": "2026-12-20T04:15:00Z", "version": "19.1.1b", "lockSecs": 1800.0,
                "takenAt": "2026-12-20T03:45:00Z",
                "entries": [{"preflightStartAt": "2026-12-20T03:15:00Z"}],
                "passReuse": {
                    "v": 1, "reason": "transferred", "sync": "ran", "syncRuns": 1,
                    "offered": 2, "kept": 1, "ran": 2, "repeated": 1, "repeatedFresh": 1,
                    "steps": {"main": {"kept": 0, "ran": 2}, "gates": {"kept": 0, "ran": 0}},
                    "gained": {"site": {"kind": "build_only", "files": 1, "paths": ["build/x.py"]},
                               "app": {"kind": "none", "files": 0, "paths": []}},
                },
            }),
            # Release 19.1.1: recorded, provenZeroKept (kept=0), repeated=3, repeatedFresh=2, 2 pushes in (03:00, 04:00]
            json.dumps({
                "at": "2026-12-20T05:00:00Z", "version": "19.1.1", "lockSecs": 3600.0,
                "takenAt": "2026-12-20T04:00:00Z",
                "entries": [{"preflightStartAt": "2026-12-20T03:00:00Z"}],
                "passReuse": {
                    "v": 1, "reason": "transferred", "sync": "ran", "syncRuns": 1,
                    "offered": 5, "kept": 0, "ran": 5, "repeated": 3, "repeatedFresh": 2,
                    "steps": {"main": {"kept": 0, "ran": 2}, "gates": {"kept": 0, "ran": 0}},
                    "gained": {"site": {"kind": "build_only", "files": 1, "paths": ["build/x.py"]},
                               "app": {"kind": "none", "files": 0, "paths": []}},
                },
            }),
            # Tools push 4: unclear=1
            json.dumps({
                "at": "2026-12-20T06:00:00Z", "event": "tools_lane", "secs": 100.0,
                "pushed": {"site": SHA_S1}, "under": "free",
                "overlap": {"state": "read", "same": 0, "other": 0, "unclear": 1},
            }),
            # Tools push 5: unknown state
            json.dumps({
                "at": "2026-12-20T06:10:00Z", "event": "tools_lane", "secs": 100.0,
                "pushed": {"site": SHA_S1}, "under": "free",
                "overlap": {"state": "unknown", "same": None, "other": None, "unclear": None},
            }),
            # Release 19.1.2: recorded, unknownKept (kept=None), no preflightStartAt (must NOT appear in pairs)
            json.dumps({
                "at": "2026-12-20T07:00:00Z", "version": "19.1.2", "lockSecs": 2400.0,
                "takenAt": "2026-12-20T06:20:00Z",
                "entries": [{}],
                "passReuse": {
                    "v": 1, "reason": "main_moved", "sync": "ran", "syncRuns": 1,
                    "offered": 0, "kept": None, "ran": 10, "repeated": None, "repeatedFresh": None,
                    "steps": {"main": {"kept": 0, "ran": 2}, "gates": {"kept": 0, "ran": 0}},
                    "gained": {"site": {"kind": "other_files", "files": 1, "paths": ["js/a.js"]},
                               "app": {"kind": "none", "files": 0, "paths": []}},
                },
            }),
            # Release 19.1.3: recorded, kept=10, repeated=0, repeatedFresh=0
            json.dumps({
                "at": "2026-12-20T09:00:00Z", "version": "19.1.3", "lockSecs": 350.0,
                "takenAt": "2026-12-20T08:54:00Z",
                "entries": [{"preflightStartAt": "2026-12-20T08:00:00Z"}],
                "passReuse": {
                    "v": 1, "reason": "exact", "sync": "ran", "syncRuns": 1,
                    "offered": 10, "kept": 10, "ran": 0, "repeated": 0, "repeatedFresh": 0,
                    "steps": {"main": {"kept": 2, "ran": 0}, "gates": {"kept": 0, "ran": 0}},
                    "gained": {"site": {"kind": "none", "files": 0, "paths": []},
                               "app": {"kind": "none", "files": 0, "paths": []}},
                },
            }),
            "{corrupt batch row",
            json.dumps([1, 2, 3]),
        ]
        batch_log.write_text("\n".join(batch_lines) + "\n", encoding="utf-8")

        # Overlap log: 1 restarted run that PASSED, 1 open run (no end), 1 FAILED run, 1 bad line
        ov_lines = [
            json.dumps({"v": 1, "event": "preflight_started", "run": "1" * 16, "pid": 10, "base": {"app": SHA_A1, "site": SHA_S1}, "at": "2026-12-20T03:00:00Z"}),
            json.dumps({"v": 1, "event": "preflight_started", "run": "1" * 16, "pid": 10, "base": {"app": SHA_A2, "site": SHA_S2}, "at": "2026-12-20T03:10:00Z"}),
            json.dumps({"v": 1, "event": "preflight_ended", "run": "1" * 16, "result": "PASSED", "at": "2026-12-20T03:50:00Z"}),
            json.dumps({"v": 1, "event": "preflight_started", "run": "2" * 16, "pid": 11, "base": {"app": SHA_A1, "site": SHA_S1}, "at": "2026-12-20T05:00:00Z"}),
            json.dumps({"v": 1, "event": "preflight_started", "run": "3" * 16, "pid": 12, "base": {"app": SHA_A1, "site": SHA_S1}, "at": "2026-12-20T06:00:00Z"}),
            json.dumps({"v": 1, "event": "preflight_ended", "run": "3" * 16, "result": "FAILED", "at": "2026-12-20T06:15:00Z"}),
            "corrupt overlap line",
        ]
        ov_log.write_text("\n".join(ov_lines) + "\n", encoding="utf-8")

        rep = M.report(batch_log, ov_log, since="2026-12-20T00:00:00Z")
        rel = rep.get("releases") or {}
        tp = rep.get("toolsPushes") or {}
        pf = rep.get("preflights") or {}
        pairs = rep.get("pairs") or []
        bad = rep.get("badRows") or {}

        check(
            rel.get("total") == 5 and rel.get("recorded") == 4 and rel.get("notRecorded") == 1
            and rel.get("provenZeroKept") == 1 and rel.get("unknownKept") == 1
            and isinstance(rel.get("repeated"), int) and rel["repeated"] >= 2
            and isinstance(rel.get("repeatedFresh"), int) and rel["repeatedFresh"] >= 2,
            "report() releases totals, notRecorded excluded from kept/repeated counts, since filter applied",
            f"rel={rel!r}",
        )
        check(
            rel.get("byReason") == {"transferred": 2, "main_moved": 1, "exact": 1}
            and isinstance(rel.get("byGained"), dict) and sum(rel["byGained"].values()) == 4,
            "report() releases byReason and byGained exclude unrecorded rows",
            f"byReason={rel.get('byReason')!r} byGained={rel.get('byGained')!r}",
        )
        check(
            tp.get("total") == 5 and tp.get("recorded") == 4 and tp.get("notRecorded") == 1
            and tp.get("sameBase") == 1 and tp.get("otherBase") == 1
            and tp.get("unclear") == 1 and tp.get("unknown") == 1,
            "report() toolsPushes counts each push once even when overlapping 2 releases or 2 repos",
            f"tp={tp!r}",
        )
        check(
            pf.get("ended") == 2 and pf.get("openOrLost") == 1
            and pf.get("started") in (3, 4)
            and pf.get("byResult") == {"PASSED": 1, "FAILED": 1},
            "report() preflights counts started/ended/openOrLost/byResult",
            f"pf={pf!r}",
        )
        p_by_v = {p.get("version"): p for p in pairs}
        no_savings = not any(
            any(w in k.lower() for w in ("save", "saving", "net"))
            for p in pairs for k in p.keys()
        )
        check(
            set(p_by_v.keys()) == {"19.1.1", "19.1.1b", "19.1.3"}
            and p_by_v["19.1.1"] == {"version": "19.1.1", "pushes": 2, "repeated": 3, "repeatedFresh": 2, "lockSecs": 3600.0}
            and p_by_v["19.1.1b"] == {"version": "19.1.1b", "pushes": 1, "repeated": 1, "repeatedFresh": 1, "lockSecs": 1800.0}
            and p_by_v["19.1.3"] == {"version": "19.1.3", "pushes": 0, "repeated": 0, "repeatedFresh": 0, "lockSecs": 350.0}
            and no_savings,
            "report() pairs matches (preflightStartAt, takenAt] pushes and computes no savings",
            f"pairs={pairs!r}",
        )
        check(
            bad == {"batchLog": 2, "overlapLog": 1},
            "report() badRows counts malformed lines in batchLog and overlapLog",
            f"bad={bad!r}",
        )

        # CLI main(argv): --json, text mode, bad args -> exit 2
        buf_json = io.StringIO()
        with contextlib.redirect_stdout(buf_json):
            rc_json = M.main(["report", "--since", "2026-12-20T00:00:00Z", "--batch-log", str(batch_log), "--overlap-log", str(ov_log), "--json"])
        try:
            parsed = json.loads(buf_json.getvalue())
        except Exception:
            parsed = None
        check(rc_json == 0 and parsed == rep, "main() report --json exits 0 and matches report()",
              f"rc={rc_json!r}")

        buf_txt = io.StringIO()
        with contextlib.redirect_stdout(buf_txt):
            rc_txt = M.main(["report", "--batch-log", str(batch_log), "--overlap-log", str(ov_log)])
        check(rc_txt == 0 and bool(buf_txt.getvalue().strip()), "main() report text mode exits 0",
              f"rc={rc_txt!r}")

        bad_arg_rcs = []
        for bad_argv in ([], ["bogus"], ["report", "--unknown-flag"]):
            buf_err = io.StringIO()
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(buf_err):
                try:
                    rc = M.main(bad_argv)
                except SystemExit as exc:
                    rc = exc.code
            bad_arg_rcs.append((bad_argv, rc))
        check(all(rc == 2 for _, rc in bad_arg_rcs), "main() exits 2 on bad arguments",
              f"got {bad_arg_rcs!r}")

        # Missing vs unreadable folder logs (Contract v3 #9)
        dir_x = root / "not_a_log_file"
        dir_x.mkdir()
        try:
            rep_m = M.report(root / "missing_batch.jsonl", root / "missing_ov.jsonl")
            rep_d_both = M.report(dir_x, dir_x)
            rep_d_batch = M.report(dir_x, ov_log)
            rep_d_ov = M.report(batch_log, dir_x)
            buf_unr = io.StringIO()
            with contextlib.redirect_stdout(buf_unr):
                rc_unr = M.main(["report", "--batch-log", str(dir_x), "--overlap-log", str(dir_x)])
            check(
                isinstance(rep_m.get("releases"), dict) and rep_m["releases"].get("total") == 0
                and isinstance(rep_m.get("preflights"), dict) and rep_m["preflights"].get("started") == 0
                and rep_m.get("badRows") == {"batchLog": 0, "overlapLog": 0}
                and rep_d_both == {
                    "releases": None, "toolsPushes": None, "preflights": None, "pairs": None,
                    "badRows": {"batchLog": None, "overlapLog": None},
                }
                and rep_d_batch["releases"] is None and rep_d_batch["toolsPushes"] is None and rep_d_batch["pairs"] is None
                and isinstance(rep_d_batch["preflights"], dict)
                and isinstance(rep_d_ov["releases"], dict) and rep_d_ov["preflights"] is None
                and rc_unr == 0 and bool(buf_unr.getvalue().strip()),
                "report() missing logs -> empty zeros; unreadable batch/overlap logs -> None sections (v3 #9)",
                f"m={rep_m!r} both={rep_d_both!r} db={rep_d_batch!r} dov={rep_d_ov!r} rc={rc_unr}",
            )
        except Exception as exc:
            check(False, "report() missing logs -> empty zeros; unreadable batch/overlap logs -> None sections (v3 #9)", repr(exc))

        # Contract v3 #9: syncReused, repeatedUnknown, not_compared, since with earlier push, site-only text wording
        v3_log = root / "v3_batch.jsonl"
        v3_lines = [
            # Push BEFORE --since (03:45Z) that lands inside release 19.2.0's (preflightStartAt=03:30Z, takenAt=04:30Z]
            json.dumps({
                "at": "2026-12-20T03:45:00Z", "event": "tools_lane", "secs": 50.0,
                "pushed": {"site": SHA_S1}, "under": "free",
                "overlap": {"state": "read", "same": 1, "other": 0, "unclear": 0},
            }),
            # Release 19.2.0 (at 05:00Z >= since 04:00Z): sync="reused" -> syncReused=1, NOT unknownKept, NOT repeatedUnknown!
            json.dumps({
                "at": "2026-12-20T05:00:00Z", "version": "19.2.0", "lockSecs": 120.0,
                "takenAt": "2026-12-20T04:30:00Z",
                "entries": [{"preflightStartAt": "2026-12-20T03:30:00Z"}],
                "passReuse": {
                    "v": 1, "reason": "exact", "sync": "reused", "syncRuns": None,
                    "offered": None, "kept": None, "ran": None, "repeated": None, "repeatedFresh": None,
                    "steps": {"main": {"kept": 2, "ran": 0}, "gates": {"kept": 0, "ran": 0}},
                    "gained": {"site": {"kind": "none", "files": 0, "paths": []},
                               "app": {"kind": "none", "files": 0, "paths": []}},
                },
            }),
            # Release 19.2.1: sync="ran", kept=None, repeated=None, gained=None (multi-entry) -> unknownKept=1, repeatedUnknown=1, not_compared=1
            json.dumps({
                "at": "2026-12-20T06:00:00Z", "version": "19.2.1", "lockSecs": 900.0,
                "takenAt": "2026-12-20T05:45:00Z", "entries": [{}, {}],
                "passReuse": {
                    "v": 1, "reason": "multi", "sync": "ran", "syncRuns": 1,
                    "offered": 0, "kept": None, "ran": None, "repeated": None, "repeatedFresh": None,
                    "steps": {"main": {"kept": 0, "ran": 2}, "gates": {"kept": 0, "ran": 0}},
                    "gained": None,
                },
            }),
            # Push inside site-only release window (after --since)
            json.dumps({
                "at": "2026-12-20T07:30:00Z", "event": "tools_lane", "secs": 40.0,
                "pushed": {"site": SHA_S2}, "under": "free",
                "overlap": {"state": "read", "same": 0, "other": 1, "unclear": 0},
            }),
            # Site-only release (version="") with repeated=2, repeatedFresh=1, gained=None
            json.dumps({
                "at": "2026-12-20T08:00:00Z", "version": "", "lockSecs": 200.0,
                "takenAt": "2026-12-20T07:55:00Z",
                "entries": [{"preflightStartAt": "2026-12-20T07:00:00Z"}],
                "passReuse": {
                    "v": 1, "reason": "transferred", "sync": "ran", "syncRuns": 1,
                    "offered": 4, "kept": 2, "ran": 2, "repeated": 2, "repeatedFresh": 1,
                    "steps": {"main": {"kept": 0, "ran": 0}, "gates": {"kept": 0, "ran": 0}},
                    "gained": None,
                },
            }),
        ]
        v3_log.write_text("\n".join(v3_lines) + "\n", encoding="utf-8")
        rep_v3 = M.report(v3_log, root / "missing_ov.jsonl", since="2026-12-20T04:00:00Z")
        v3_rel = rep_v3.get("releases") or {}
        v3_tp = rep_v3.get("toolsPushes") or {}
        v3_pairs = {p["version"]: p for p in (rep_v3.get("pairs") or [])}
        check(
            v3_rel.get("syncReused") == 1
            and v3_rel.get("unknownKept") == 1
            and v3_rel.get("repeatedUnknown") == 1
            and v3_rel.get("repeated") == 2 and v3_rel.get("repeatedFresh") == 1
            and v3_rel.get("byGained") == {"none": 1, "not_compared": 2},
            "report() computes syncReused, unknownKept (excl. reused), repeatedUnknown, and not_compared in byGained (v3 #9)",
            f"rel={v3_rel!r}",
        )
        check(
            v3_tp.get("total") == 1
            and v3_pairs.get("19.2.0", {}).get("pushes") == 1
            and v3_pairs.get("", {}).get("pushes") == 1,
            "report() pairs includes tools push before --since while toolsPushes.total honors --since (v3 #9)",
            f"tp={v3_tp!r} pairs={v3_pairs!r}",
        )
        buf_v3_txt = io.StringIO()
        with contextlib.redirect_stdout(buf_v3_txt):
            rc_v3_txt = M.main(["report", "--since", "2026-12-20T04:00:00Z", "--batch-log", str(v3_log), "--overlap-log", str(root / "missing_ov.jsonl")])
        v3_txt = buf_v3_txt.getvalue()
        check(
            rc_v3_txt == 0 and "site alone" in v3_txt.lower() and "  v:" not in v3_txt,
            "main() report text names site-only release without bare 'v:' (v3 #9)",
            f"rc={rc_v3_txt} txt={v3_txt!r}",
        )

        # Contract v2 #7: site-only releases (version="" with lockSecs and no event) counted as releases;
        # event rows with lockSecs and non-event rows without lockSecs are NOT counted as releases.
        site_only_log = root / "site_only_batch.jsonl"
        site_only_lines = [
            json.dumps({
                "at": "2026-12-20T10:30:00Z", "event": "tools_lane", "secs": 50.0,
                "pushed": {"site": SHA_S1}, "under": "free",
                "overlap": {"state": "read", "same": 1, "other": 0, "unclear": 0},
            }),
            json.dumps({
                "at": "2026-12-20T11:00:00Z", "version": "", "lockSecs": 305.0,
                "takenAt": "2026-12-20T10:55:00Z",
                "entries": [{"preflightStartAt": "2026-12-20T10:00:00Z"}],
                "passReuse": {
                    "v": 1, "reason": "exact", "sync": "ran", "syncRuns": 1,
                    "offered": 3, "kept": 3, "ran": 0, "repeated": 0, "repeatedFresh": 0,
                    "steps": {"main": {"kept": 0, "ran": 0}, "gates": {"kept": 0, "ran": 0}},
                    "gained": {"site": {"kind": "none", "files": 0, "paths": []},
                               "app": {"kind": "none", "files": 0, "paths": []}},
                },
            }),
            json.dumps({
                "at": "2026-12-20T12:00:00Z", "version": "", "lockSecs": 280.0,
                "takenAt": "2026-12-20T11:55:00Z", "entries": [],
            }),
            # Non-release rows that must NOT be counted as releases:
            json.dumps({"at": "2026-12-20T12:10:00Z", "event": "failed", "lockSecs": 90.0}),
            json.dumps({"at": "2026-12-20T12:20:00Z", "version": "19.9.9"}),
        ]
        site_only_log.write_text("\n".join(site_only_lines) + "\n", encoding="utf-8")
        rep_so = M.report(site_only_log, root / "missing_ov.jsonl")
        so_rel = rep_so.get("releases") or {}
        so_pairs = rep_so.get("pairs") or []
        check(
            so_rel.get("total") == 2 and so_rel.get("recorded") == 1 and so_rel.get("notRecorded") == 1
            and len(so_pairs) == 1 and so_pairs[0].get("version") == "" and so_pairs[0].get("pushes") == 1,
            "report() counts site-only releases (version='', lockSecs, no event) and ignores event/no-lockSecs rows (v2 #7)",
            f"rel={so_rel!r} pairs={so_pairs!r}",
        )


def test_nothing_but_overlap_log_changes(M) -> None:
    """Rule 4: compare names, bytes, and modification times of EVERY other file before and after."""
    with isolated_case() as (root, ov_log):
        # Populate a realistic tree of sibling artifacts that must stay untouched byte-for-byte & mtime-for-mtime
        slots = root / "slots"
        slots.mkdir()
        now_ms = 1_797_700_000_000
        # Live slot, stale slot (must NOT be pruned!), withdrawn slot, dead-pid slot, corrupt slot
        p_live = write_json(slots / "live.json", {"pid": os.getpid(), "token": "t1", "state": "running", "committed": True, "withdrawn": False})
        p_stale = write_json(slots / "stale.json", {"pid": 999999, "token": "t2", "state": "running", "committed": True, "withdrawn": False})
        p_with = write_json(slots / "withdrawn.json", {"pid": os.getpid(), "token": "t3", "state": "running", "committed": True, "withdrawn": True})
        p_bad = slots / "corrupt.json"
        p_bad.write_text("{corrupt", encoding="utf-8")
        set_mtime_ms(p_live, now_ms - 5_000)
        set_mtime_ms(p_stale, now_ms - 3_600_000)
        set_mtime_ms(p_with, now_ms - 5_000)
        set_mtime_ms(p_bad, now_ms - 5_000)

        tel = write_json(root / "telemetry" / "sync.json", {"syncTiers": {"unit": 1.0}, "keptGates": 0})
        po = write_json(root / "passes" / "out.json", {"v": 1, "gates": {"g1": {"at": "2026-12-20T12:05:00Z", "secs": 1.0}}})
        pf = write_json(root / "passes" / "pf.json", {"v": 1, "gates": {"g1": {"at": "2026-12-20T11:00:00Z", "secs": 1.0}}})
        write_json(root / "tickets" / "ticket.json", {"v": 1, "app": SHA_A1, "site": SHA_S1})
        write_json(root / "queue" / "entry.json", {"id": "e1", "state": "waiting"})
        (root / "locks").mkdir()
        (root / "locks" / "release.lock").write_text("locked\n", encoding="utf-8")
        batch_log = root / "logs" / "batch.jsonl"
        batch_log.parent.mkdir()
        batch_log.write_text(json.dumps({"at": "2026-12-20T12:10:00Z", "version": "19.9.1", "lockSecs": 300.0, "takenAt": "2026-12-20T12:05:00Z", "entries": []}) + "\n", encoding="utf-8")

        site_repo = root / "repos" / "site"
        app_repo = root / "repos" / "app"
        s0 = init_repo(site_repo)
        a0 = init_repo(app_repo)
        s1 = commit_files(site_repo, {"build/x.py": "x\n"}, "tool")

        before_snap = snapshot_tree(root, exclude={ov_log})

        # Exercise every public function
        run_id = M.preflight_started({"app": a0, "site": s1})
        ov = M.overlap(slots, {"app": a0, "site": s1}, pid_alive=lambda p: p == os.getpid(), stale_ms=60_000, now_ms=now_ms)
        _ = M.notice(ov)
        sc = M.sync_counts(None, telemetry=tel, offered=1, passes_out=po, preflight_passes=pf, before="2026-12-20T12:00:00Z", now="2026-12-20T12:10:00Z")
        _ = M.gained(site_repo, s0, s1)
        _ = M.release_reuse(
            {"preLock": {"reuse": "transferred"}, "base": {"site": s1, "app": a0}, "entries": [{"ticket": {"main": {"site": s0, "app": a0}}}]},
            {"reused": [], "secs": {"sync": 100.0}, "passReuse": sc},
            {"site": site_repo, "app": app_repo},
        )
        M.preflight_ended(run_id, "PASSED")
        _ = M.report(batch_log, ov_log)
        with contextlib.redirect_stdout(io.StringIO()):
            _ = M.main(["report", "--batch-log", str(batch_log), "--overlap-log", str(ov_log), "--json"])

        after_snap = snapshot_tree(root, exclude={ov_log})

        added = sorted(set(after_snap) - set(before_snap))
        removed = sorted(set(before_snap) - set(after_snap))
        changed_bytes = sorted(k for k in (set(before_snap) & set(after_snap)) if before_snap[k][0] != after_snap[k][0])
        changed_mtime = sorted(k for k in (set(before_snap) & set(after_snap)) if before_snap[k][1] != after_snap[k][1])

        check(ov_log.is_file() and len(M.read_rows(ov_log)["rows"]) == 2,
              "overlap log itself recorded the preflight rows")
        check(
            not added and not removed and not changed_bytes and not changed_mtime,
            "Rule 4: nothing except overlap log created, deleted, modified, or touched (names, bytes, mtimes)",
            f"added={added} removed={removed} changed_bytes={changed_bytes} changed_mtime={changed_mtime}",
        )


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Verify build/release_overlap.py against contract.md.")
    ap.add_argument("--module-dir", type=pathlib.Path, default=BUILD_DIR,
                    help="Folder containing release_overlap.py (default: script's own folder).")
    args = ap.parse_args(argv)

    CHECKS.clear()
    try:
        M = load_module(args.module_dir.resolve())
    except Exception as exc:
        check(False, "load release_overlap.py", repr(exc))
        print("0/1 passed", flush=True)
        return 1

    test_constants_and_exports(M)
    test_off_switch_and_log_path(M)
    test_read_rows_and_file_hazards(M)
    test_append_and_preflight_events(M)
    test_concurrency_and_row_limit(M, args.module_dir.resolve())
    test_overlap_cases(M)
    test_notice(M)
    test_sync_counts(M)
    test_gained_on_real_repos(M)
    test_release_reuse(M)
    test_report_and_cli(M)
    test_nothing_but_overlap_log_changes(M)

    passed = sum(1 for ok, _ in CHECKS if ok)
    total = len(CHECKS)
    print(f"{passed}/{total} passed", flush=True)
    return 0 if passed == total else 1


if __name__ == "__main__":
    raise SystemExit(main())
