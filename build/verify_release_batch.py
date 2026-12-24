"""Gate: build/release_batch.py (the waiting line in front of the release lock; batched releases, owner 2026-11-13).

Offline: two bare repositories in a temp folder stand in for HusseinBdeir/isabi and HusseinBdeir/isabi-app; each
session is a pair of clones side by side (<session>/isabi, <session>/isabi-app). Never touches the real remotes, the
working tree of this checkout or Cloudflare.
Run: python build/verify_release_batch.py      (exit 1 with every failed check named)
     python build/verify_release_batch.py --pre-lock-refresh  (19.8.0 only, no git or workers)
     python build/verify_release_batch.py --release-continuity  (the release continuity cases alone)
"""
from __future__ import annotations

import contextlib
import datetime as dt
import io
import os
import pathlib
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import types
from copy import deepcopy
from unittest.mock import Mock, patch

sys.stdout.reconfigure(encoding="utf-8")
BUILD = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(BUILD))

from _wsl_fast import maybe_reexec_in_wsl  # noqa: E402

if sys.argv[1:] not in (["--pre-lock-refresh"], ["--release-continuity"]):
    maybe_reexec_in_wsl(__file__, __name__)

import release_batch as RB  # noqa: E402
import release_lock as RL  # noqa: E402

os.environ.pop(RB.ATTEMPT_DIR_ENV, None)  # fixture attempts never belong in an operator's log

# The record of gates set aside (build/gates_set_aside.py) lives in the home folder. The checks of the release line
# (this file and the ones that import it) read and write a throwaway one, never this PC's own.
os.environ[RB.GSA.SET_ASIDE_PATH_ENV] = os.path.join(tempfile.gettempdir(), f"isabi-gates-set-aside-test-{os.getpid()}.json")
# Entry tickets and passes kept by content have their own section in verify_release_lead.py. Everywhere else the
# checks of the line join changes without a preflight and count every step a batch runs, so both are off, and their
# stores, like the preflight's throwaway trees, are under the temp folder, never this PC's own.
os.environ[RB.TICKETS_ENV] = "off"
os.environ[RB.PASSES_ENV] = "off"
os.environ[RB.RELEASE_LOG_ENV] = "off"
# The battery hold reads this PC's power source; the checks of the line must not wait for AC because the laptop that runs
# them is unplugged. verify_release_lead.py section 13 tests the hold with its own stand-in for the power source.
os.environ[RB.BATTERY_HOLD_ENV] = "off"
# Release lanes Phase 6 (exact code: ready first, re-checks before the lock, every release gate in a preflight by
# default) changes which changes a batch takes and what a plain preflight runs. The checks of the line pin the line as
# it was before it, with both off; verify_release_fast_track.py section 8 turns them on and pins Phase 6 itself.
os.environ[RB.EXACT_FIRST_ENV] = "off"
os.environ[RB.PREFLIGHT_FULL_ENV] = "off"
_STORES = tempfile.mkdtemp(prefix="isabi-release-stores-")
os.environ[RB.PASS_DIR_ENV] = os.path.join(_STORES, "passes")
os.environ[RB.TICKET_DIR_ENV] = os.path.join(_STORES, "tickets")
os.environ[RB.PREFLIGHT_DIR_ENV] = os.path.join(_STORES, "preflight")

# Offline means offline: an inherited backend choice must never point this gate at the live Cloudflare coordinator.
for _k in ("ISABI_RELEASE_BACKEND", "ISABI_RELEASE_API_URL", "ISABI_BATCH_MAX"):
    os.environ.pop(_k, None)
# The same for the shell's own session id: every join here records no session unless a check sets one.
for _k in RB.SESSION_ENV:
    os.environ.pop(_k, None)

RESULTS: list[tuple[bool, str]] = []
NOW = "ISABI_RELEASE_LOCK_NOW"
LIVE = "ISABI_RELEASE_LIVE_SHELL"
T0 = dt.datetime(2026, 11, 13, 12, 0, 0, tzinfo=dt.timezone.utc)
CLOCK = [0]
IDENT = {"GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@t"}

SW = ("const SHELL_CACHE = 'isabi-mfg-v19.6.100';\nconst DATA_CACHE = 'isabi-mfg-data-v3';\n"
      "const SHELL_ASSETS = ['./index.html?v=19.6.100', './js/app.js?v=19.6.100', './vendor/face-api.js?v=1'];\n")
INDEX = ("<html><head><link rel=\"icon\" href=\"icon.svg?v=19.6.100\"></head><body>\n"
         "<script>window.__MFG_SHELL_VER = '19.6.100';</script>\n<script src=\"js/app.js?v=19.6.100\"></script>\n</body></html>\n")
MANIFEST = '{\n "start_url": "./index.html?v=19.6.100",\n "icons": [{"src": "icon-180.png?v=19.6.100"}]\n}\n'
APP_JS = "".join(f"line{i}\n" for i in range(1, 13))
API_JS = "a\nb\nc\n"


def check(ok: bool, name: str) -> None:
    RESULTS.append((bool(ok), name))
    print(f"[{'PASS' if ok else 'FAIL'}] {name}")


def git(cwd: pathlib.Path, *args: str) -> str:
    return subprocess.run(["git", *args], cwd=str(cwd), input="", capture_output=True, text=True, check=True,
                          env=dict(os.environ, **IDENT)).stdout.strip()


def tick(seconds: int = 1) -> None:
    """The line orders entries by the second they joined: every step of this gate happens at its own second."""
    CLOCK[0] += seconds
    os.environ[NOW] = RL._iso(T0 + dt.timedelta(seconds=CLOCK[0]))


def quiet(fn, *a, **k):
    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
        return fn(*a, **k)


def raises(fn, *a, **k) -> tuple[str, str]:
    """(exception class name, message) or ("", "")."""
    try:
        quiet(fn, *a, **k)
    except RL.LockError as exc:
        return type(exc).__name__, str(exc) or "error"
    return "", ""


def exits(fn, *a, **k):
    try:
        quiet(fn, *a, **k)
    except SystemExit as exc:
        return exc.code
    return None


def put(path: pathlib.Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(text.encode("utf-8"))


def text(path: pathlib.Path) -> str:
    return path.read_bytes().decode("utf-8").replace("\r\n", "\n")


def session(tmp: pathlib.Path, name: str) -> pathlib.Path:
    d = tmp / name
    d.mkdir()
    git(tmp, "clone", "-q", str(tmp / "isabi.git"), str(d / "isabi"))
    git(tmp, "clone", "-q", str(tmp / "isabi-app.git"), str(d / "isabi-app"))
    return d / "isabi"


def feature(repo: pathlib.Path, branch: str, files: dict[str, str], stamp: str = "") -> str:
    """A change on its own pushed branch off origin/main; `stamp` = the session also bumped the shell version."""
    git(repo, "fetch", "-q", "origin")
    git(repo, "checkout", "-q", "-B", branch, "origin/main")
    for rel, body in files.items():
        put(repo / rel, body)
    if stamp:
        for f in RB.APP_STAMP_FILES:
            (repo / f).write_bytes(RB.restamp((repo / f).read_bytes(), stamp))
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", branch)
    git(repo, "push", "-q", "-f", "origin", branch)
    return git(repo, "rev-parse", "HEAD")


def stacked(repo: pathlib.Path, branch: str, base: str, files: dict[str, str]) -> str:
    """A change on its own pushed branch built on top of another session's pushed branch (not on main)."""
    git(repo, "fetch", "-q", "origin")
    git(repo, "checkout", "-q", "-B", branch, f"origin/{base}")
    for rel, body in files.items():
        put(repo / rel, body)
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", branch)
    git(repo, "push", "-q", "-f", "origin", branch)
    return git(repo, "rev-parse", "HEAD")


def release_as_leader(site: pathlib.Path, *, deploy: bool = True, live: bool = True) -> str:
    """What the leader does after `take`: sync_app.py (shell into isabi/app + deployed_shell.js), commit, claim the
    deploy in the lock (deploy=), push isabi-app main then isabi main; the live site then serves it (live=).
    Returns the shell version shipped."""
    app = site.parent / "isabi-app"
    ver = RB.shell_ver_of((app / "sw.js").read_bytes())
    put(site / "app" / "sw.js", text(app / "sw.js"))
    put(site / "functions" / "_lib" / "deployed_shell.js", f"export const DEPLOYED_SHELL_VER = '{ver}';\n")
    git(site, "add", "-A")
    git(site, "commit", "-q", "--allow-empty", "-m", f"Command Center v{ver}")
    if deploy:
        quiet(RL.claim_deploy, site, git(site, "rev-parse", "HEAD"), "pages-only deploy")
    git(app, "push", "-q", "origin", "HEAD:main")
    git(site, "push", "-q", "origin", "HEAD:main")
    if live:
        os.environ[LIVE] = ver
    return ver


def stamps(app: pathlib.Path) -> set[str]:
    out: set[str] = set()
    for f in RB.APP_STAMP_FILES:
        out |= set(re.findall(r"\?v=([0-9]+\.[0-9]+\.[0-9]+)", text(app / f)))
    return out


def line_ids(repo: pathlib.Path, state: str = "") -> list[str]:
    return [e["id"] for e in RB.read_line(repo) if not state or e.get("state") == state]


def entry(repo: pathlib.Path, entry_id: str) -> dict:
    return next((e for e in RB.read_line(repo) if e["id"] == entry_id), {})


def is_ancestor(repo: pathlib.Path, sha: str, ref: str = "HEAD") -> bool:
    return subprocess.run(["git", "merge-base", "--is-ancestor", sha, ref], cwd=str(repo), capture_output=True).returncode == 0


def _utc(clock: str) -> str:
    return f"2026-12-18T{clock}Z"


class _RefreshLine:
    """In-memory versioned queue. Keep the runner's CAS retries, selection, ticket and pass readers real."""

    oldest, moved, issued, ship_at = map(_utc, ("03:57:56", "04:18:23", "05:30:51", "19:15:00"))
    script = "build/release_batch.py"

    def __init__(self, root: pathlib.Path, stack: contextlib.ExitStack, slots: int, now: str):
        self.root = root
        self.site, self.app = root / "isabi", root / "isabi-app"
        self.rows = {}
        self.base = 0
        self.spawn = Mock(return_value=(True, "fixture"))
        self.before_cas = None
        stack.enter_context(patch.dict(os.environ, {
            NOW: now, RB.TICKETS_ENV: "on", RB.PASSES_ENV: "on", RB.EXACT_FIRST_ENV: "on",
            RB.TICKET_DIR_ENV: str(root / "tickets"), RB.PASS_DIR_ENV: str(root / "passes"),
            RB.PREFLIGHT_DIR_ENV: str(root / "preflight"), RB.BATCH_LOG_ENV: str(root / "batch.log"),
            RB.GSA.SET_ASIDE_PATH_ENV: str(root / "aside.json"), RB.RELEASE_LOG_ENV: "off",
            RB.MAIN_CHECKOUT_ENV: str(root / "other"), RB.NO_KEEPALIVE_ENV: "1", RB.BATTERY_HOLD_ENV: "off",
            RB.PREFLIGHT_MAX_ENV: str(slots), RB.LEADER_SYNC_THROTTLE_ENV: "off",
        }, clear=True))
        stack.enter_context(patch("subprocess.Popen", side_effect=AssertionError("unexpected subprocess")))
        stack.enter_context(patch("urllib.request.urlopen", side_effect=AssertionError("unexpected network")))
        stack.enter_context(patch("threading.Thread"))  # no ticket or slot heartbeat workers
        stack.enter_context(patch.object(RB.BL, "is_quiet_host_active", return_value=False))
        stack.enter_context(patch.multiple(
            RL, git_dir=lambda cwd: root, _release_backend=lambda cwd: "cloudflare", _cf_request=self.cas,
            _in=lambda repo, sha, ref: sha in {self.main(i)["site"] for i in range(4)} | {self.main()["app"]},
            read_remote_lock=lambda cwd: ("", {}), renew=Mock(), acquire=Mock(return_value={"lockId": "a" * 32}),
            tools_only_plan=lambda *a: ({"changes": [{"path": self.script}]}, "")))
        stack.enter_context(patch.multiple(
            RB, app_root=lambda cwd: self.app, _require_clean=Mock(), _fetch_main=Mock(), _fetch_branches=Mock(),
            _main_shas=lambda *a: self.main(), _head_of_main=lambda repo: self.main()["app" if repo == self.app else "site"],
            _unreleased=lambda repo, sha, base: frozenset([sha]), _pid_alive=lambda pid: pid == os.getpid(),
            _blob=lambda repo, ref: SW.encode() if ref.endswith(":sw.js") else b"", _pass_env_clean=lambda app: True,
            _EXACT_PLAN_MEMO={}, _LAST_SHIP_ENTRY_ID=[""], _LAST_SHIP_TOOLS_LANE=[False], _LAST_SHIP_TOOK=[False],
            _remote_branch=lambda repo, branch, label: self.row["app"]["sha"], _out=self.remote,
            read_line=self.line, read_state=lambda cwd: ("", {}, self.line()), _spawn_recheck=self.spawn,
            join=lambda *a, **kw: deepcopy(self.row), wait=Mock(return_value=("TURN", "")),
            _version_plan=lambda *a: {"asked": "19.8.0"}, _carry_info=Mock(return_value=None),
            _assemble=self.assemble, _trees_key=lambda *a: self.assembled,
            batch_version=lambda *a, **kw: "19.8.0", preflight=Mock(side_effect=AssertionError("unexpected preflight"))))
        self.eid = self.add("a", stale=True)

    def main(self, n=None):
        return {"site": str(1 + (self.base if n is None else n)) * 40, "app": "5" * 40}

    def at(self, seconds):
        os.environ[NOW] = RL._iso(RL._parse_iso(self.ship_at) + dt.timedelta(seconds=seconds))

    @property
    def row(self):
        return self.rows[self.eid]

    def line(self, cwd=None):
        return deepcopy(sorted(self.rows.values(), key=RB._line_key))

    def cas(self, method, path, body):
        assert (method, path) == ("POST", "/queue/cas")
        if self.before_cas:
            hook, self.before_cas = self.before_cas, None
            hook()
        row = self.rows[body["entryId"]]
        if row["_sha"] != body["expectedVersion"]:
            return {"swapped": False}
        version = str(int(row["_sha"]) + 1)
        self.rows[row["id"]] = dict(deepcopy(body["entry"]), _sha=version, _ref=row["_ref"])
        return {"swapped": True, "version": version}

    def remote(self, args, repo, **kw):
        assert args[0] == "ls-remote"
        tip = self.main()["app" if repo == self.app else "site"]
        return "\n".join(f"{tip if ref.endswith('/main') else self.row['app']['sha']}\t{ref}" for ref in args[2:])

    def add(self, tag, *, stale=False, priority=False):
        eid = RL._now().strftime("%Y%m%dT%H%M%SZ-") + tag * 8
        row = dict(id=eid, state="waiting", holder=tag, queuedAt=os.environ[NOW], _sha="1", _ref=eid,
                   app={"branch": f"wt/{tag}", "sha": tag * 40}, solo=priority)
        if priority:
            row["priority"] = RB._priority_mark("owner", solo_before=False)
        self.write_ticket(row, stale=stale)
        row["ticket"] = RB._ticket_for_join(self.site, row, [], "")
        self.rows[eid] = row
        return eid

    def trees(self, row):
        # Different site mains always change the assembled tree, even with the same app commit.
        return self.main()["site"][:20] + row["app"]["sha"][:20], dict(self.main(), app=row["app"]["sha"])

    def write_ticket(self, row, *, stale=False, request=""):
        key, trees = self.trees(row)
        now = os.environ[NOW]
        RB._write_json_atomic(RB._ticket_path(row), {
            "v": RB.STORE_V, "app": row["app"]["sha"], "main": self.main(), "mainShell": "19.6.100",
            "at": self.issued if stale else now, "level": "full", "key": key, "gates": [],
            **({"shipRequest": request, "startedAt": now} if request else {}),
        })
        RB._write_json_atomic(self.root / "passes" / f"{key}.json", {
            "v": RB.STORE_V, "trees": trees, "units": {"main:desktop": {"at": self.oldest if stale else now},
                                                       "main:mobile": {"at": _utc("05:25:00") if stale else now}},
        })

    def step(self, holder="driver"):
        return RB._exact_drive_step(self.site, self.app, RB._waiting(self.line()), holder=holder, say=lambda _: None)

    def ship(self):
        RB._remember(self.site, self.row)
        return RB.ship(self.site, holder=self.row["holder"], summary="fixture", app_branch=self.row["app"]["branch"],
                       solo=self.row["solo"], version="19.8.0", wait_s=0, quiet=True)

    def assemble(self, cwd, app, lock, holder, pool, ver, **kw):
        self.assembled = self.trees(pool[0])
        for entry in pool:
            self.rows[entry["id"]]["batch"] = entry["batch"] = {"lockId": lock["lockId"]}
        return dict(entries=pool, notes=[], shell=ver)

    def take(self):
        batch = RB.take(self.site, holder="driver", quiet=True)
        RB._write_local_json(self.site, RB.BATCH_FILE, None)
        return batch

    def refresh(self, run):
        with patch.object(RB, "preflight", side_effect=run) as pf:
            result = RB.ticket_entry(self.site, self.eid, by="driver", quiet=True, recheck=True)
            check(pf.call_count == 1 and pf.call_args.kwargs["full"] is True, "recheck requests one full preflight")
            return result[0]

    def rejects_old_passes(self, candidate=None):
        candidate = candidate or self.row
        key, trees = self.trees(self.row)
        with patch.object(RB, "_trees_key", return_value=(key, trees)):
            transfer = RB._transfer_exact_passes(self.site, self.app, candidate)
        return (self.script in RB._exact_ready(self.site, self.app, candidate, self.main())
                and self.script in transfer.get("skipped", "") and not RB._load_passes(key)
                and not RB._kept_gate_count(key))


@contextlib.contextmanager
def _refresh_line(slots=1, *, now=_RefreshLine.ship_at):
    with tempfile.TemporaryDirectory(prefix="solo-refresh-") as tmp, contextlib.ExitStack() as stack:
        yield _RefreshLine(pathlib.Path(tmp), stack, slots, now)


def _check_refresh_clocks():
    # The ticket was signed after main moved but retains the base from the first pass.
    f = _RefreshLine
    for label, now, moved, reason in (
        ("fresh / old", f.issued, False, ""),
        ("fresh / new", f.issued, True, f.script),
        ("5h30 margin", _utc("09:27:56"), False, ""),
        ("one second inside margin", _utc("09:27:57"), False, "oldest pass"),
        ("6h", _utc("09:57:56"), False, "oldest pass"),
        ("6h + 1s", _utc("09:57:57"), False, "oldest pass"),
        ("expired / old", f.ship_at, False, "not kept"),
        ("expired / new", f.ship_at, True, "not kept"),
    ):
        with _refresh_line(now=now) as q:
            q.row["solo"] = True
            q.base = int(moved and now >= f.moved)
            ticket = RB._ticket_for_join(q.site, q.row, [], "")
            why = RB._exact_ready(q.site, q.app, q.row, q.main())
            check(f.oldest < f.moved < f.issued and RB._ticket_full(ticket) and ticket["at"] == f.issued
                  and ticket["main"] == q.main(0) and (reason in why if reason else not why),
                  f"19.8.0 {label}: valid full ticket, exact readiness: {why or 'ready'}")
            if label.startswith("6h"):
                check(("main:desktop" in RB._load_passes(ticket["key"])) == (label == "6h"),
                      f"{label}: individual pass TTL is inclusive, independent of readiness margin")
            if now not in (f.ship_at, f.issued):
                check(q.step() == ("wait" if reason else "lead") and q.spawn.call_count == int(bool(reason)),
                      f"{label}: drive respects the readiness margin")
                continue
            status, _, batch = q.ship()
            check((status == "WAITING" and not batch and not RL.acquire.called and q.spawn.call_count == 1
                   and q.spawn.call_args.args[1] == q.eid) if reason else
                  (status == "LEADER" and RL.acquire.called and not q.spawn.called),
                  f"19.8.0 {label}: owned solo ship expects {'refresh before lock' if reason else 'lock'} "
                  f"(got {status}, spawns={q.spawn.call_count}, locks={RL.acquire.call_count})")
        with _refresh_line(now=now) as q:
            q.row["solo"] = True
            q.base = int(moved)
            step = q.step()
            check(step == ("wait" if reason else "lead") and q.spawn.call_count == int(bool(reason)),
                  f"19.8.0 {label}: independent drive {'refreshes' if reason else 'leads'}")


def _check_refresh_contention():
    with _refresh_line() as q:
        # Pause one writer between read and CAS. Its rival wins, but no ticketRun exists yet.
        winner = []
        q.before_cas = lambda: winner.append(q.step("rival"))
        loser = q.step()
        check(winner == ["wait"] and loser == "wait" and not q.row.get("ticketRun")
              and q.spawn.call_count == 1 and q.row["recheck"]["n"] == 1 and q.row["recheck"]["by"] == "rival",
              f"two writers before ticketRun: losing CAS waits without a second spawn ({loser}, {q.spawn.call_count})")

    with _refresh_line() as q:
        check(q.step() == "wait", "stale ordinary starts refresh")
        q.at(10)
        ready = q.add("b")
        # Fake only the disjoint git histories. The real exact selector decides whether b can pass a.
        with patch.object(RL, "_in", return_value=False), patch.object(RB, "_out", return_value="base"), \
                patch.object(RB.RS, "_git_raw_changes", side_effect=lambda repo, mb, sha: (
                    True, [("M", sha + ".js", b"a", b"b")], "")):
            step, batch = q.step(), q.take()
        check(step == "lead" and batch.get("exactFirst") and batch.get("bypassedIds") == [q.eid]
              and [e["id"] for e in batch["entries"]] == [ready] and q.spawn.call_count == 1,
              "independent exact-ready entry progresses while an ordinary recheck starts")

    with _refresh_line() as q:
        q.row.update(solo=True, scopedBypassCount=RB.MICRO_LANE_MAX_BYPASS)
        q.at(15)
        first = q.add("b", priority=True)
        status, _, batch = q.ship()
        check(status == "LEADER" and [e["id"] for e in batch["entries"]] == [first] and not q.spawn.called,
              "explicit priority precedes owned solo even at the scoped bypass limit")


def _check_refresh_at_lock():
    with _refresh_line() as q:
        def rebuild(*args, **kwargs):
            pinned = q.main()
            q.at(20)
            q.base = 1
            try:
                RB._check_preflight_inputs(q.site, q.app, q.row, pinned, "19.8.0", "fix")
            except RB._RebuildPreflight:
                # Stand in for the rebuilt suites. Runner.test_rebuild_when_main_changes_mid_stage
                # in verify_release_reservation exercises the preflight loop itself.
                q.write_ticket(q.row)
                return "PASSED", ""
            return "ERROR", "changed main went undetected"

        def acquire(*args, **kwargs):
            q.base = 2
            return {"lockId": "a" * 32}

        check(q.step() == "wait" and q.spawn.call_count == 1, "M0 refresh starts before lock")
        state = q.refresh(rebuild)
        check(state == "PASSED" and q.row["ticket"]["main"] == q.main(1)
              and not RB._exact_ready(q.site, q.app, q.row, q.main()) and q.step() == "lead",
              "rebuilt M1 ticket is ready and can lead")
        RL.acquire.side_effect = acquire
        batch = q.take()
        check(q.base == 2 and not batch.get("exactFirst") and not batch.get("passesFrom")
              and q.assembled == q.trees(q.row) and q.rejects_old_passes(),
              "main advances again at lock acquisition and M1 passes cannot transfer to M2")


def _check_refresh_failures():
    # Supplement verify_release_reservation.Runner.test_late_result_does_not_create_pass_ticket_or_void
    # and test_publication_after_lock_and_before_verified_completion at the ticket/queue boundary.
    with patch.object(sys, "path", sys.path.copy()):
        from verify_release_reservation import Room

    with _refresh_line() as q:
        room = Room()
        lease = RB.RR.Reservation("enforce")

        def lose_lease(*args, **kwargs):
            lease.received(q.row, [q.eid])
            lease.claim(0)
            room.fence += 1
            lease.check()
            return "PASSED", ""

        old = q.row["ticket"]
        with patch.object(RL, "_cf_request", side_effect=lambda method, path, body, **kw:
                          room(method, path, body, **kw) if path == RB.RR.CAS else q.cas(method, path, body)), \
                patch.object(RB.RR, "_observe"):
            state = q.refresh(lose_lease)
            lease.close()
        check(lease.lost_preflight and state == "ERROR" and q.row["ticket"] == old
              and not RB._load_passes(old["key"]) and not q.row.get("ticketVoid"),
              "lost lease produces no new pass, ticket or gate failure")

    with _refresh_line() as q:
        state = q.refresh(lambda *a, **kw: ("FAILED", "main:desktop failed"))
        check(state == "FAILED" and not RB._has_ticket(q.row) and not q.row.get("ticketRun")
              and "main:desktop" in q.row["ticketVoid"]["why"] and not RB._hold_pick(q.site, q.app, q.line()),
              "failed recheck voids the stale ticket and cannot lead")

    with _refresh_line() as q:
        old = q.row["ticket"]

        def interrupt(*args, **kwargs):
            q.write_ticket(q.row)
            q.before_cas = Mock(side_effect=OSError("interrupted ticket publication"))
            return "PASSED", ""

        state = q.refresh(interrupt)
        check(state == "ERROR" and q.row["ticket"] == old and q.row["ticketRun"]["state"] == "ERROR"
              and RB._ticket_for_join(q.site, q.row, [], "")["at"] != old["at"],
              "interrupted queue publication leaves the new ticket local and ends the run")

    with _refresh_line() as q:
        room = Room()
        room.lock = "d" * 32
        lease = RB.RR.Reservation("enforce")
        with patch.object(RL, "_cf_request", side_effect=room):
            lease.adopt(dict(entries=[q.row], lockId=room.lock))
            try:
                lease.publish()
                raise KeyboardInterrupt
            except KeyboardInterrupt:
                lease.close()
        check(room.publishing and room.ops == ["adopt", "publish", "renew"] and room.phases[-1] == "RECONCILING",
              "interruption after publish stays fenced for reconciliation without completion or retry")


def _check_priority_burst(slots, bypass):
    """Helium: M1 races refresh one. M2 and M3 both land before refresh two reaches the queue."""
    with _refresh_line(slots) as q:
        label = f"Helium {slots} slot(s), bypass={bypass}"
        q.row["scopedBypassCount"] = bypass

        def slot(name, priority=False):
            return RB._acquire_host_preflight_slot(q.root, slug=name, branch=name, holder=name,
                                                   say=lambda _: None, priority=priority)

        def publish(tag, start):
            q.at(start + 15)
            first = q.add(tag, priority=True)
            step = q.step()
            batch = q.take()
            check(step == "lead" and batch.get("solo") and [e["id"] for e in batch["entries"]] == [first]
                  and not batch.get("bypassedIds") and q.row["scopedBypassCount"] == bypass,
                  f"{label}: priority {tag} leads at +{start + 15}s without a scoped bypass")
            q.at(start + 20)
            del q.rows[first]
            q.base += 1

        def during_refresh(*args, **kwargs):
            q.at(start + 1)
            check(RB._ticket_run_live(RB._ticket_run(q.row)) and q.step() == "wait"
                  and q.spawn.call_count == index + 1, f"{label}: live refresh {index + 1} waits without respawn")
            # The heavy stage yields its slot before the final ticket write. With two slots a priority
            # preflight can overlap it. With one slot the first poll releases the finished heavy stage.
            with contextlib.ExitStack() as heavy:
                heavy.enter_context(slot("ordinary"))

                def yield_slot(_):
                    if poll.call_count > 1:
                        raise AssertionError("priority stalled")
                    heavy.close()

                with patch.object(RB.time, "sleep", side_effect=yield_slot) as poll:
                    with slot(tag, priority=True):
                        check(poll.call_count == 2 - slots, f"{label}: priority slot admission on M{q.base}")
            # Worst-case race: preflight finished, but ticket_entry hasn't put the ticket on the queue.
            q.write_ticket(q.row)
            publish(tag, start)
            if index == 1:
                local = RB._ticket_for_join(q.site, q.row, [], "")
                check(q.rejects_old_passes(dict(q.row, ticket=local)), f"{label}: M1 passes rejected on M2")
                publish("d", start + 25)
            return "PASSED", ""

        # Let the process startup grace expire between completed rechecks without sleeping.
        interval = RB.EXACT_RECHECK_START_GRACE_S + 30
        for index, tag in enumerate(("b", "c")):
            start = index * interval
            q.at(start)
            pinned = q.main()
            check(q.step() == "wait" and q.spawn.call_count == index + 1 and RL.acquire.call_count == index,
                  f"{label}: refresh {index + 1} starts without locking")
            state = q.refresh(during_refresh)
            check(state == "PASSED" and q.row["ticket"]["main"] == pinned and q.rejects_old_passes(),
                  f"{label}: M{index} ticket cannot supply passes on M{q.base}")

        q.at(2 * interval)
        step = q.step()
        batch = q.take()
        check(q.base == 3 and q.spawn.call_count == 2 and q.row["recheck"]["n"] == 2
              and step == "lead" and [e["id"] for e in batch["entries"]] == [q.eid]
              and not batch.get("exactFirst") and not batch.get("passesFrom") and q.rejects_old_passes(),
              f"{label}: M3 ordinary leads via safe fallback without obsolete passes or a third recheck")


def _check_refresh_ownership():
    with _refresh_line() as q:
        q.step()
        q.at(1)
        second = q.add("b")
        RB._remember(q.site, q.rows[second])
        with patch.object(RB, "batch_cap", return_value=2):
            check(q.step() == "wait" and q.spawn.call_count == 1 and not RL.acquire.called,
                  "a local multi-entry batch waits outside the lock while a selected member refreshes")
    with _refresh_line() as q:
        lock = {"lockId": "original"}
        batch = q.assemble(q.site, q.app, lock, "test", [deepcopy(q.row)], "19.8.0")
        q.row["priority"] = RB._priority_mark("owner", solo_before=False)
        again = RB._take_pre_lock_checks(q.site, q.app, batch, lock, now=RL._now())
        check(not again["entries"] and again["preLockRace"] == [q.eid] and RB._priority(q.row),
              "a priority change during assembly sends the batch back with the owner's mark intact")

    with _refresh_line() as q:
        q.step()
        q.at(1)

        def complete(*a, **kw):
            q.write_ticket(q.row)
            return "PASSED", ""

        check(q.refresh(complete) == "PASSED" and q.step() == "lead" and q.take()["entries"][0]["id"] == q.eid,
              "completed recheck leads immediately without waiting out startup grace")

    with _refresh_line() as q, patch.object(RB, "_give_up") as undo:
        q.step()
        q.at(1)
        check(not q.take()["entries"] and undo.called and not RL.renew.called,
              "a competing take cannot lead beside the pending launch")

    for outcome in ("PASSED", "FAILED", "ERROR"):
        with _refresh_line() as q:
            q.step()
            q.at(1)
            old = q.row["ticket"]

            def race(*a, **kw):
                q.write_ticket(q.row)
                q.row["ticketRun"] = dict(q.row["ticketRun"], pid=1234567, pc="successor")
                return outcome, ""

            check(q.refresh(race) != "PASSED" and q.row["ticket"] == old and q.row["ticketRun"]["pc"] == "successor",
                  f"superseded run cannot write a {outcome} result over the new owner")

    with _refresh_line() as q:
        lock = {"lockId": "original"}
        batch = q.assemble(q.site, q.app, lock, "test", [deepcopy(q.row)], "19.8.0")
        q.row["batch"]["lockId"] = "successor"
        try:
            RB._take_pre_lock_checks(q.site, q.app, batch, lock, now=RL._now())
        except RB.BatchError:
            check(True, "lost batch ownership stops assembly")
        else:
            check(False, "lost batch ownership stops assembly")


_REAL_JOIN = RB.join   # the fixture queue stubs join; the request cases below run the real one
_REAL_PREFLIGHT = RB.preflight


@contextlib.contextmanager
def _request_line():
    """ship --preflight-first on the fixture queue: the real join, an empty line, a remote whose branch a case can move,
    a preflight that writes the ticket of what the branch holds when it runs, and receipts under the temp folder."""
    with _refresh_line() as q, contextlib.ExitStack() as stack:
        q.rows.clear()
        q.head, q.reads, q.move_on, q.on_main, q.lose = {"wt/a": "a" * 40}, 0, 0, False, ""
        queue_cas = q.cas

        def cas(method, path, body):
            eid = body["entryId"]
            if body["expectedVersion"] != "" and body["entry"] is not None:
                return queue_cas(method, path, body)
            if body["entry"] is None:   # a delete (join replacing an entry, leave)
                gone = eid in q.rows and q.rows[eid]["_sha"] == body["expectedVersion"]
                if gone:
                    del q.rows[eid]
                return {"swapped": gone}
            lose, q.lose = q.lose, ""
            if lose == "request":   # the request never reached the line
                raise RL.LockError("Connection was reset (fixture: request lost)")
            if eid in q.rows:
                return {"swapped": False}
            q.rows[eid] = dict(deepcopy(body["entry"]), _sha="1", _ref=eid)
            if lose == "answer":    # written, and the answer never came back
                raise RL.LockError("Connection was reset (fixture: answer lost)")
            return {"swapped": True, "version": "1"}

        def remote(repo, branch, label):
            q.reads += 1
            if q.move_on and q.reads >= q.move_on:
                q.head[branch] = "b" * 40
            return q.head[branch]

        def passed(*a, state="PASSED", **kw):
            q.at(60)
            q.write_ticket({"app": {"branch": "wt/a", "sha": q.head["wt/a"]}}, request=kw.get("_request_token", ""))
            return state, "fixture"

        q.passed = passed
        q.pf = Mock(side_effect=passed)
        stack.enter_context(patch.dict(os.environ, {RB.SHIP_REQUEST_DIR_ENV: str(q.root / "requests")}))
        stack.enter_context(patch.object(RL, "_cf_request", cas))
        stack.enter_context(patch.multiple(
            RB, join=_REAL_JOIN, preflight=q.pf, _tools_lane_by_name=Mock(return_value=False), _remote_branch=remote, _check_change_kind=Mock(), _own_session=lambda: None,
            _entry_change=lambda *a, **kw: {"kind": "fix", "from": "commits", "commit": "", "unknown": []},
            _parts_on_main=lambda cwd, e, **kw: q.on_main, wait=Mock(return_value=("WAITING", "in line"))))

        def req(**kw):
            args = dict(holder="a", summary="fixture", app_branch="wt/a", wait_s=0, quiet=True, preflight_first=True)
            args.update(kw)
            try:
                return RB.ship(q.site, **args)[0]
            except RL.LockError as exc:
                q.why = str(exc)
                return "REFUSED" if isinstance(exc, RB.BatchError) else "LOST"

        q.req = req
        q.token = lambda: RB._LAST_SHIP_REQUEST[0]
        q.receipt = lambda token=None: RB._read_json_file(q.root / "requests" / (token or q.token()) / RB.SHIP_REQUEST_RECEIPT)
        q.only = lambda: next(iter(q.rows.values())) if len(q.rows) == 1 else {}
        yield q


def _check_attempt_observer():
    from collections import Counter
    from release_replay.attempts import load_attempts
    tests = subprocess.run([sys.executable, "-B", str(BUILD / "release_replay" / "test_attempts.py")],
                           capture_output=True, text=True, timeout=60)
    check(tests.returncode == 0, "attempt reader offline tests" + (tests.stderr if tests.returncode else ""))
    with _request_line() as q, patch.dict(os.environ, {RB.ATTEMPT_DIR_ENV: str(q.root / "attempts")}):
        issues = Counter()
        q.req()
        recorded = load_attempts(q.root / "attempts", issues)
        check(not issues and [(r["route"], r["stage"], r["outcome"], r["reason"]) for r in recorded]
              == [("ship", "preflight", "PASSED", "checks_passed")], "attempts: real ship hook reaches reader")
        q.pf.side_effect = lambda *a, **kw: ("FAILED", "fixture failed (exit 1)")
        RB._observed_preflight(q.site, attempt_route="plain")
        RB._observed_preflight(q.site, attempt_route="ticket", attempt_entry="first")
        recorded = load_attempts(q.root / "attempts", issues)
        check(not issues and len(recorded) == 3 and
              {r["route"] for r in recorded if r["reason"] == "gate_exit" and r["stage"] == "preflight"}
              == {"plain", "ticket"}, "attempts: standalone and initial ticket failures are first checks")

    events = Mock()
    module = types.SimpleNamespace(record=events)
    with patch.dict(sys.modules, {"release_replay.attempts": module}), _request_line() as q:
        folder = q.root / "attempts"
        with patch.dict(os.environ, {RB.ATTEMPT_DIR_ENV: str(folder)}):
            check(RB.ATTEMPT_DIR_ENV not in RB._lead_env("fixture"), "attempts: nested gates cannot pollute the timeline")
            q.pf.side_effect = lambda *a, **kw: ("SLOT_TIMEOUT", "fixture")
            first, token = q.req(), q.token()
            q.pf.side_effect = q.passed
            second = q.req(request=token)
            rows = [call.kwargs for call in events.call_args_list]
            check(first == second == "WAITING" and q.pf.call_count == 2 and len(q.rows) == 1
                  and [r["outcome"] for r in rows] == ["START", "SLOT_TIMEOUT", "START", "PASSED"]
                  and rows[0]["attempt"] == rows[1]["attempt"] != rows[2]["attempt"] == rows[3]["attempt"]
                  and all(r["request"] == token and r["stage"] == "preflight" for r in rows)
                  and "attempt" not in q.receipt(), "attempts: retry history stays outside the one authoritative receipt")
            events.reset_mock()
            q.pf.side_effect = RuntimeError("cut off")
            try:
                RB._observed_preflight(q.site, attempt_entry="fixture", attempt_route="recheck", retry=True)
            except RuntimeError as exc:
                check(str(exc) == "cut off" and [c.kwargs["outcome"] for c in events.call_args_list]
                      == ["START", "ERROR"] and events.call_args.kwargs["stage"] == "recheck",
                      "attempts: faulted recheck keeps the original error")
            else:
                check(False, "attempts: swallowed preflight error")
            events.side_effect = OSError("disk full")
            q.pf.side_effect = lambda *a, **kw: ("FAILED", "fixture")
            check(RB._observed_preflight(q.site, attempt_entry="fixture") == ("FAILED", "fixture"),
                  "attempts: failed diagnostics preserve the failing result")
            events.reset_mock()
            os.environ[RB.ATTEMPT_DIR_ENV] = str(q.root / "requests" / token)
            RB._observed_preflight(q.site, attempt_entry="fixture")
            check(not events.called, "attempts: protect custom receipt directories from diagnostic files")
            os.environ[RB.ATTEMPT_DIR_ENV] = ""
            RB._observed_preflight(q.site, attempt_entry="fixture")
            check(not events.called, "attempts: disabled by default")


def _check_request_authorized():
    with _request_line() as q:
        state = q.req()
        row, token, rc = q.only(), q.token(), q.receipt()
        stamps = [rc.get(k, "") for k in ("requestedAt", "preflightStartAt", "preflightEndAt", "joinPlannedAt", "joinedAt")]
        log = [RB.json.loads(ln) for ln in (q.root / "batch.log").read_text(encoding="utf-8").splitlines()]
        check(state == "WAITING" and row.get("app") == {"branch": "wt/a", "sha": "a" * 40} and row.get("state") == "waiting"
              and (row.get("request") or {}).get("token") == token and RB._ticket_full(row.get("ticket"))
              and q.pf.call_count == 1 and q.pf.call_args.kwargs["full"] is True and q.pf.call_args.kwargs["tools_lane"] is False,
              f"preflight-first: one full preflight, then one entry for the authorized commits ({state}, {len(q.rows)} rows)")
        check(rc.get("parts") == {"app": {"branch": "wt/a", "sha": "a" * 40}} and rc.get("stage") == "JOINED"
              and rc.get("entryId") == row.get("id") and row["id"].endswith("-" + RB.hashlib.sha256(token.encode()).hexdigest()[:12])
              and not (q.root / "requests" / token / RB.PREFLIGHT_CLAIM).exists(),
              "the receipt binds the request to exact commits and its own entry id; its claim is given back")
        check(all(stamps) and stamps == sorted(stamps) and stamps[0] == q.ship_at and stamps[2] > stamps[1]
              and row["id"].startswith(RL._parse_iso(stamps[3]).strftime("%Y%m%dT%H%M%SZ"))
              and any(r.get("event") == "preflight_first" and r.get("requestedAt") == stamps[0] and r.get("joinedAt") == stamps[4]
                      and r.get("runner") == RB.RUNNER_HASH for r in log),
              "request timing: asked, preflight start and end, join planned and joined, in order (UTC); the place in line "
              "is the join's, not the request's")
        # A scoped file match must not replace an entry's full verification contract at take.
        scoped = {"tier": "scoped", "scopeHash": "css", "gates": [],
                  "footprint": {"kind": "cosmetic", "industries": "all", "views": "all"}}
        with patch.object(RB.RS, "fast_track_enabled", return_value=True), \
                patch.dict(os.environ, {RB.FULL_GATES_ENV: ""}), \
                patch.object(RB, "_sync_gate_sets_for_lead", return_value=(set(), set())), \
                patch.object(RB, "classify_release_scope", return_value=scoped):
            current = RB._pub(row)
            stale = dict(current, ticket=dict(current["ticket"], main={"app": "c" * 40, "site": "d" * 40}))
            narrow = dict(current, id="css", ticket={"level": "scoped", "scopeHash": "css"})
            for case, entries in (("exact", [current]), ("stale", [stale]), ("mixed", [narrow, current])):
                batch = {"entries": entries, "base": current["ticket"]["main"], "shell": "19.6.101"}
                choice = RB._compute_batch_scope(q.site, q.app, batch)
                with patch.object(RB, "_sync_takes_scoped_fast_track", return_value=True):
                    units = RB._lead_units(q.site, q.app, batch, scope=choice)
                keys = {u["key"] for u in units}
                sync = next(u for u in units if u["key"] == "sync")
                check(choice.get("tier") == "full" and choice.get("fullTicket")
                      and {"main:desktop", "main:mobile", "main:boot"} <= keys
                      and "--scoped-fast-track" not in sync["argv"] and "tier_plan" not in sync,
                      f"full ticket stays full in the {case} batch and its lead commands")
            with patch.object(RB.RS, "tiers_mode", return_value="on"), \
                    patch.object(RB.RT, "compute_tier_plan", wraps=RB.RT.compute_tier_plan) as plan:
                tier = RB._compute_tier_plan(q.site, batch, choice)
                check(plan.call_args.kwargs["mode"] == "shadow" and not plan.call_args.kwargs["force_full"]
                      and choice["footprint"] == scoped["footprint"] and tier["mode"] == "shadow"
                      and tier["releaseTier"] == "cosmetic" and not tier["runAll"]
                      and RB.RT.evaluate_shadow_miss(tier, failed_gate="isabi-app/build/verify_mfg.mjs")[0]
                      and not RB._tier_narrows(tier, choice, batch, q.site),
                      "full ticket keeps the shadow comparison even with live tiers")
            check(RB._compute_batch_scope(q.site, q.app, {"entries": [narrow]}) == scoped,
                  "scoped-only batch keeps its eligible route")
        # The same request again, and a new one for the same commits: nothing is checked or joined a second time.
        before = deepcopy(q.rows)
        again, fresh = q.req(request=token), q.req()
        check(again == "WAITING" and fresh == "WAITING" and q.pf.call_count == 1 and q.rows == before
              and q.receipt().get("adopted") is True and q.receipt().get("entryId") == row["id"],
              "a retry of the request, and a second request for the same commits, wait for the entry that is there")

    with _request_line() as q:   # plain commands are as before: ship never preflights, preflight never joins
        q.passed()
        state = q.req(preflight_first=False)
        check(state == "WAITING" and not q.pf.called and "request" not in q.only() and not (q.root / "requests").exists(),
              "without the flag ship only joins what has its ticket: no preflight, no request")
    with _request_line() as q, patch.object(RL, "ensure_push_guard"), patch.object(RB, "_create_entry") as created:
        q.pf.side_effect = None
        q.pf.return_value = ("PASSED", "fixture")
        code = quiet(RB.main, ["preflight", "--holder", "a", "--app-branch", "wt/a"])
        check(code == 0 and q.pf.call_count == 1 and not created.called and not q.rows and not (q.root / "requests").exists(),
              "standalone preflight stays check-only: it passes and nothing joins the line")
        check(exits(RB.main, ["preflight", "--holder", "a", "--app-branch", "wt/a", "--preflight-first"]) == 2
              and exits(RB.main, ["join", "--summary", "x", "--app-branch", "wt/a", "--preflight-first"]) == 2
              and exits(RB.main, ["join", "--summary", "x", "--app-branch", "wt/a", "--request", "t"]) == 2,
              "only ship takes --preflight-first and --request")
    with _request_line() as q:
        said = [q.req(force=True), q.req(no_ticket="owner said"), q.req(preflight_first=False, request="20261218T191500Z-" + "c" * 12)]
        check(said == ["REFUSED"] * 3 and not q.pf.called and not q.rows and not (q.root / "requests").exists(),
              "no shortcut: --force and --no-ticket are refused with the flag, --request without it")


def _check_request_branch_moves():
    for label, move_on in (("before its checks end", 2), ("inside the join", 3)):
        with _request_line() as q:
            if move_on == 2:   # the other commits even have a valid full ticket of their own
                q.write_ticket({"app": {"branch": "wt/a", "sha": "b" * 40}})
            q.move_on = move_on
            state, token = q.req(), q.token()
            rc = q.receipt()
            check(state == "REFUSED" and "nothing was joined" in q.why and not q.rows and q.pf.call_count == 1 and q.reads == move_on
                  and "entryId" not in rc and rc.get("parts", {}).get("app", {}).get("sha") == "a" * 40,
                  f"a branch that moves {label} is refused, whatever ticket the new commits have (read {q.reads} times)")
            check(q.req(request=token) == "REFUSED" and not q.rows and q.pf.call_count == 1 and q.receipt().get("stage") == "ENDED",
                  f"...and the request is over: a replay of its token ({label}) does nothing")
    with _request_line() as q:   # all of what was authorized, and nothing else
        a, s = {"branch": "wt/a", "sha": "a" * 40}, {"branch": "wt/s", "sha": "c" * 40}
        q.passed()
        outs = []
        for want in ({"app": a, "site": s}, {"site": s}, {"app": dict(a, branch="wt/other")}):
            try:
                _REAL_JOIN(q.site, holder="a", summary="fixture", app_branch="wt/a", quiet=True,
                           _intent={"token": "t", "requestedAt": q.ship_at, "entryId": "20261218T191500Z-" + "d" * 12, "parts": want})
                outs.append("joined")
            except RB.BatchError as exc:
                outs.append(str(exc)[:18])
        check(outs == ["nothing was joined"] * 3 and not q.rows
              and RB._intent_parts_moved({"app": a}, {"app": a}) == "" and RB._intent_parts_moved({"app": a}, {}) != "",
              "the join itself refuses a subset, an extra branch or another branch name of what was authorized")


def _check_request_failures():
    for outcome in ("FAILED", "CLASH"):
        with _request_line() as q:
            q.pf.side_effect = lambda *a, **kw: (outcome, "fixture")
            state, token = q.req(), q.token()
            check(state == outcome and not q.rows and q.req(request=token) == outcome and q.pf.call_count == 1
                  and q.receipt().get("ended", {}).get("state") == outcome,
                  f"a preflight that ends {outcome} joins nothing, and its request is not run again")
            q.pf.side_effect = q.passed
            check(q.req() == "WAITING" and len(q.rows) == 1 and q.token() != token, f"...a new request after {outcome} is a new check")
    with _request_line() as q:
        q.pf.side_effect = lambda *a, **kw: ("BATTERY", "fixture")
        state, token = q.req(), q.token()
        q.pf.side_effect = q.passed
        check(state == "WAITING" and not q.rows and q.req(request=token) == "WAITING" and len(q.rows) == 1 and q.pf.call_count == 2
              and q.only()["request"]["token"] == token, "a battery stop ends nothing: the same request carries on, on AC")
    with _request_line() as q:   # cut off right after its checks passed: the ticket is this request's, so no second run
        def killed(*a, **kw):
            q.passed(**kw)
            raise RuntimeError("fixture: process cut off")

        q.pf.side_effect = killed
        try:
            q.req()
            state = "returned"
        except RuntimeError:
            state = "cut off"
        token = q.token()
        check(state == "cut off" and not q.rows and q.receipt().get("stage") == "PREFLIGHT"
              and q.req(request=token) == "WAITING" and q.pf.call_count == 1 and q.only().get("request", {}).get("token") == token,
              "a request cut off after its preflight passed joins on that ticket when it is run again")
    with _request_line() as q:   # stale and foreign tokens
        old = (RL._now() - dt.timedelta(hours=RB.SHIP_REQUEST_MAX_AGE_H, seconds=5)).strftime("%Y%m%dT%H%M%SZ-") + "e" * 12
        unknown = (RL._now() - dt.timedelta(seconds=1)).strftime("%Y%m%dT%H%M%SZ-") + "e" * 12
        said = [q.req(request=old), q.req(request=unknown), q.req(request="not-a-token")]
        ok = q.req()
        other = q.req(request=q.token(), solo=True)
        check(said == ["REFUSED"] * 3 and ok == "WAITING" and other == "REFUSED" and q.pf.call_count == 1 and len(q.rows) == 1
              and not q.only().get("solo"),
              "stale replays: an old token, a fresh but unknown one, and a token used with another command do nothing")


def _check_request_respects_line():
    with _request_line() as q:
        eid = q.add("a")
        del q.rows[eid]["ticket"]
        check(q.req() == "REFUSED" and not q.pf.called and "ticket" not in q.only(),
              "existing unticketed entry is never replaced or implicitly retried")
    with _request_line() as q:   # removed (canceled) after it joined: never put back
        q.req()
        token = q.token()
        q.rows.clear()
        gone = q.req(request=token)
        check(gone == "GONE" and not q.rows and q.pf.call_count == 1 and q.req(request=token) == "GONE",
              "an entry removed after its request joined is not joined again by that request")
    with _request_line() as q:   # ...and one that shipped and was cleared reads SHIPPED
        q.req()
        token = q.token()
        q.rows.clear()
        q.on_main = True
        with patch.object(RB, "_live_evidence", side_effect=[(False, "19.8.0"), (True, "19.8.0")]):
            check(q.req(request=token) == "WAITING" and not q.rows,
                  "main without live evidence never counts as delivery or triggers another join")
            check(q.req(request=token) == "SHIPPED" and not q.rows, "cleared entry is verified live, never joined again")
    for label, change in (("held", {"hold": {"until": "2026-12-18T23:00:00Z", "with": []}, "ticket": None}),
                          ("left out", {"state": "left_out", "note": "gate failed", "gateFailed": True}),
                          ("in line with other commits", {"app": {"branch": "wt/a", "sha": "f" * 40}}),
                          ("another session's", {"holder": "someone-else"})):
        with _request_line() as q:
            eid = q.add("a")
            q.rows[eid] = {k: v for k, v in {**q.rows[eid], **change}.items() if v is not None}
            before = deepcopy(q.rows)
            state = q.req()
            check(state == "REFUSED" and q.rows == before and not q.pf.called
                  and (label != "held" or "ticket --id" in q.why),
                  f"an entry of the branch that is {label} stays exactly as it is: nothing checked, replaced or revived ({state})")
    with _request_line() as q:   # window, urgent, solo and priority are the join's own, as with a plain ship
        state = q.req(windowed=True)
        row = q.only()
        check(state == "WINDOWED" and row.get("windowed") is True and row.get("windowAfter") and q.req(windowed=True, urgent=True) == "REFUSED",
              "--windowed holds the joined change for the release window as a plain ship does")
    with _request_line() as q:
        state = q.req(priority=True)
        row = q.only()
        check(state == "WAITING" and RB._priority(row) and row.get("solo") is True and "windowed" not in row,
              "--priority and --solo reach the entry through the usual join")


def _check_request_concurrent():
    with _request_line() as q:   # another process works on the same request on this PC
        q.pf.side_effect = KeyboardInterrupt
        try:
            q.req()
        except KeyboardInterrupt:
            pass
        token = q.token()
        q.pf.reset_mock()
        q.pf.side_effect = q.passed
        claim = q.root / "requests" / token / RB.PREFLIGHT_CLAIM
        RB._write_json_atomic(claim, {"pid": 424242, "host": socket.gethostname(), "at": RL._iso(RL._now())})
        q.at((RB.PREFLIGHT_CLAIM_MAX_H + 1) * 3600)
        with patch.object(RB, "_pid_alive", lambda pid: True):
            state = q.req(request=token)
        q.at(0)
        check(state == "WAITING" and not q.pf.called and not q.rows and claim.exists(),
              "a second process of the same request starts nothing while the first is alive")
        state = q.req(request=token)   # that process is gone (the fixture's _pid_alive knows only this one): taken over
        check(state == "WAITING" and q.pf.call_count == 1 and len(q.rows) == 1 and not claim.exists(),
              "a request whose process died is carried on by the next run, once")
    with _request_line() as q:   # the line wrote the entry and the answer was lost
        q.lose = "answer"
        state, token = q.req(), q.token()
        check(state == "WAITING" and len(q.rows) == 1 and q.only()["request"]["token"] == token and q.receipt().get("stage") == "JOINED",
              "an entry written with its answer lost is found under the request's own id, not written twice")
    with _request_line() as q:   # the write never arrived: in doubt, so the request only reads the line from then on
        q.lose = "request"
        state, token = q.req(), q.token()
        rc = q.receipt()
        replay = q.req(request=token)
        check(state == "LOST" and rc.get("stage") == "JOINING" and rc.get("entryId") and replay == "GONE" and not q.rows
              and q.pf.call_count == 1, "a join cut off at its write is never repeated by a replay of the request")
        check(q.req() == "WAITING" and len(q.rows) == 1 and q.pf.call_count == 2, "...a new request then joins once")
    with _request_line() as q:   # two requests race to the line with the same id: the line creates it once
        first = {}

        def rival():
            first.update(RB._create_entry(q.site, dict(racing)))

        racing = {}
        real_create = RB._create_entry

        def create(cwd, entry):
            if not racing:
                racing.update(deepcopy(entry))
                rival()
            return real_create(cwd, entry)

        with patch.object(RB, "_create_entry", create):
            state = q.req()
        check(state == "WAITING" and len(q.rows) == 1 and first.get("id") == q.only()["id"] == q.receipt().get("entryId"),
              "two writers of one request meet at one entry (the line's own compare-and-swap on the request's id)")


def _check_ticket_not_downgraded():
    with _request_line() as q:
        eid = q.add("a")   # in line with this PC's ticket; a re-check on another PC then gave it a later one
        local = deepcopy(q.rows[eid]["ticket"])
        later = dict(local, at=RL._iso(RL._now() + dt.timedelta(hours=2)), key="k" * 40)
        q.rows[eid]["ticket"] = deepcopy(later)
        _REAL_JOIN(q.site, holder="a", summary="fixture", app_branch="wt/a", quiet=True)
        kept = q.rows[eid]["ticket"] == later
        q.at(3 * 3600)
        q.write_ticket(q.rows[eid])   # ...and a newer preflight here still replaces it
        _REAL_JOIN(q.site, holder="a", summary="fixture", app_branch="wt/a", quiet=True)
        newer = q.rows[eid]["ticket"]
        check(kept and newer != later and newer["at"] > later["at"] and len(q.rows) == 1 and not q.pf.called,
              "an unchanged join never puts an older ticket back over a later re-check's; a newer one still replaces it")
        check(RB._ticket_newer(later, local) and not RB._ticket_newer(local, later) and not RB._ticket_newer(dict(later, waived="w"), local)
              and not RB._ticket_newer(later, {"waived": "owner", "at": local["at"]}),
              "only two real tickets are weighed by their time: the owner's --no-ticket word is not")


def _check_request_boundaries():
    with _request_line() as q:
        q.pf.side_effect = RB.BatchError("a standalone check is already running")
        check(q.req() == "REFUSED" and not q.rows, "colliding preflight never joins")
        token = q.token()
        q.passed()
        q.pf.side_effect = q.passed
        check(q.req(request=token) == "WAITING" and q.pf.call_count == 2 and len(q.rows) == 1,
              "a standalone ticket completed during the request cannot authorize its join")
    with _request_line() as q:
        q.pf.side_effect = lambda *a, **kw: q.passed()
        check(q.req() == "REFUSED" and not q.rows, "a standalone ticket substituted after checks cannot join")
    with _request_line() as q, patch.object(RB, "_tools_lane", side_effect=AssertionError("unexpected tools push")):
        q.req()
        token = q.token()
        q.rows.clear()
        q.head["wt/a"] = "b" * 40
        check(q.req(request=token, tools_lane=True) == "GONE" and q.pf.call_count == 1 and not q.rows,
              "retry with a different tools branch cannot ship or revive a canceled request")
        receipt = q.root / "requests" / token / RB.SHIP_REQUEST_RECEIPT
        receipt.write_text("{", encoding="utf-8")
        check(q.req(request=token) == "REFUSED" and q.pf.call_count == 1 and not q.rows,
              "an unreadable receipt never authorizes a new shipment")
    with _request_line() as q:
        q.req()
        token = q.token()
        q.only()["app"]["sha"] = "f" * 40
        check(q.req(request=token) == "REFUSED" and q.pf.call_count == 1,
              "reconciliation rejects a different change under the same entry ID")
    with _request_line() as q:
        q.req()
        check(q.req(windowed=True) == "REFUSED" and len(q.rows) == 1 and q.pf.call_count == 1,
              "a windowed request cannot adopt a non-windowed entry")


# Release continuity (theo docs/release-continuity.md; the frozen v1 contract). The runner's part only: a browser slot
# that never let a request's check in is told apart from a check that failed (receipt preflight SLOT_TIMEOUT, WAITING,
# the same token carries on), the join of a supervised request runs inside its caller's before_join, and a claim whose
# process number was given to another process does not hold a request. Retries, their limit and their schedule are the
# Hub supervisor's: the runner keeps none of its own. Same fixture line as the request cases above (no git, no
# workers, temp folders, the fixture clock).
SLOT_TIMEOUT_LINE = ("Error: Timed out after 2700s waiting for browser-suite slot C:/fixture/browser-suite.lock; currently "
                     "held by verify_mfg.mjs (pid 4242).")   # isabi-app build/_browser_slot.mjs, the path aside


def _later(q, seconds):
    q.t = getattr(q, "t", 0) + seconds
    q.at(q.t)


def _passes_now(q):
    """q.passed without its clock reset: these cases move the clock on, and a ticket dated before its request's own
    preflight start is (rightly) not that request's."""
    def run(*a, **kw):
        _later(q, 60)
        q.write_ticket({"app": {"branch": "wt/a", "sha": q.head["wt/a"]}}, request=kw.get("_request_token", ""))
        return "PASSED", "fixture"
    return run


def _slot_gave_up(q, *, real_failure=False):
    """preflight of a request after 45 minutes in the browser queue: SLOT_TIMEOUT when the wait gave up before any test
    ran (as _slot_timeout_proven reads the step's log), FAILED when the same step was let in and a test failed."""
    def run(*a, **kw):
        _later(q, 2760)
        if real_failure:
            return "FAILED", "main:desktop failed (exit 1) on main plus this change alone: the change does not get its ticket."
        return "SLOT_TIMEOUT", "main:desktop never got this PC's browser slot (its wait gave up before any test ran)."
    return run


@contextlib.contextmanager
def _offline_gate(q, *, interrupt=False):
    """Run the browser-free preflight unit. Fake the trees and gate child, keep the clock, retry and receipt logic."""
    import sync_app as sync

    def units(site, app, *args, **kw):
        put(site / "build/sync_app.py", text(BUILD / "sync_app.py"))
        return []  # preflight inserts its own browser-free unit

    def execute(unit, log, env, site):
        assert unit["key"] == RB.BROWSER_FREE_KEY and not unit["retry"]
        limit = int(unit["env"][sync.GATE_TIMEOUT_ENV])
        assert limit == 1200
        if interrupt:
            put(log, "1/123 offline checks complete\n")
            _later(q, 180)
            raise KeyboardInterrupt

        # One poll spans the full budget on the fake clock. No child is started or killed.
        child = Mock()

        def communicate(timeout):
            if not stopped.called:
                _later(q, limit)
                raise subprocess.TimeoutExpired("fixture", timeout)
            return "", ""

        child.communicate.side_effect = communicate
        clock = types.SimpleNamespace(monotonic=lambda: getattr(q, "t", 0), time=lambda: RL._now().timestamp())
        gate = "build/verify_release_data_only.py"
        with patch.object(sync.GC, "time", clock), patch.object(sync.GC, "kill_tree") as stopped, \
                patch("subprocess.Popen", return_value=child) as launched:
            result = sync._exec_gate_retrying("isabi", gate, "python", limit, "")
        launched.assert_called_once()
        stopped.assert_called_once_with(child)
        put(log, "\n".join(result["stderr_lines"]))
        assert result["no_retry"] and result["timed_out"] and result["waited_secs"] == 0
        assert RB._unit_failed_gate(unit, log=log) == ("isabi/" + gate, False, True)
        return result["rc"]

    with patch.object(RL, "_fetch_main"), patch.multiple(
            RB, _reservation=lambda cwd: None, _can_wsl_merge=Mock(return_value=False), _run=Mock(),
            _head=lambda repo: q.main()["app" if repo.name == "isabi-app" else "site"],
            _merge_entry=Mock(return_value=(True, "", [], False)), _bump=Mock(), _ensure_min_sync_shell_window=Mock(),
            _compute_batch_scope=Mock(return_value={}), _compute_tier_plan=Mock(return_value=None),
            _trees_key=Mock(return_value=("", {})), _lead_units=units, _lead_exec=execute):
        previous, q.pf.side_effect = q.pf.side_effect, _REAL_PREFLIGHT
        try:
            yield
        finally:
            q.pf.side_effect = previous


def _check_continuity_stranded():
    with _request_line() as q:
        # Synthetic UTC timeline. Only the 1/123 progress and the turn ending three minutes later are incident anchors.
        q.ship_at = "2026-12-22T19:02:00Z"
        q.at(0)
        with _offline_gate(q):
            state, first = q.req(), q.token()
        failed = q.receipt(first)
        check(state == "FAILED" and failed.get("ended", {}).get("state") == "FAILED"
              and failed.get("preflight") == "FAILED" and not q.rows
              and q.req(request=first) == "FAILED" and q.pf.call_count == 1,
              f"foreground: {failed['preflightStartAt']} to {failed['preflightEndAt']} verify_release_data_only.py "
              "exhausted 1200s: terminal failure, no browser retry or join")
        _later(q, 60)
        with _offline_gate(q, interrupt=True):
            try:
                q.req()
            except KeyboardInterrupt:
                pass
            else:
                raise AssertionError("expected interrupted preflight")
        token, rc = q.token(), q.receipt()
        interrupted = os.environ[NOW]
        _later(q, 1200)
        folder = q.root / "requests" / token
        check(token != first and q.receipt(first) == failed and rc["parts"] == failed["parts"]
              and rc["stage"] == "PREFLIGHT" and not {"preflightEndAt", "entryId", "ended", "ownerThread"} & rc.keys()
              and not any((folder / name).exists() for name in ("supervise.json", "supervisor.json", "runner.json"))
              and not q.rows and q.receipt(token) == rc and q.pf.call_count == 2,
              f"foreground: fresh request {rc['preflightStartAt']}, interrupted {interrupted} after 1/123, "
              f"still PREFLIGHT at {os.environ[NOW]}, no handoff or queue entry")


def _check_continuity_routes():
    import release_continuity as continuity

    thread = "abcd1234-2222-4444-aaaa-012345678901"
    for key in RB.SHIP_THREAD_ENV:
        with _request_line() as q, patch.dict(os.environ, {key: thread}), \
                patch.multiple(continuity, ROOT=q.site, HOME=q.root, STORE=q.root / "requests"):
            check(q.req(change="fix") == "REFUSED" and not q.pf.called and not q.rows,
                  f"{key}: unavailable host never falls back to a foreground shipment")
    with _request_line() as q, patch.dict(os.environ, {"CODEX_THREAD_ID": thread}):
        q.pf.side_effect = _slot_gave_up(q)
        state, token = q.req(attended=True), q.token()
        check(state == "WAITING" and q.receipt()["ownerThread"] == thread and not q.rows
              and not (q.root / "requests" / token / "supervise.json").exists(),
              "attended: new foreground receipt names its original thread for reporting only")
        q.pf.side_effect = _passes_now(q)
        check(q.req(request=token) == "WAITING" and q.only()["request"]["token"] == token
              and q.receipt()["ownerThread"] == thread,
              "attended: --request resumes the original foreground receipt, without submission")
        check(q.req(request=" ") == "REFUSED" and q.req(attended=True, preflight_first=False) == "REFUSED",
              "empty continuation or unrelated attended flags do not start work")


def _check_continuity_slot_proof():
    with tempfile.TemporaryDirectory(prefix="isabi-slot-proof-") as tmp:
        def proven(body, rc=1, step="main"):
            log = pathlib.Path(tmp) / f"{len(os.listdir(tmp)):02d}.log"
            put(log, "$ node build/verify_mfg.mjs    (in isabi-app)\n" + body)
            return RB._slot_timeout_proven({"step": step, "key": "main:desktop"}, rc, log)

        waited = "[browser-slot] Waiting for active browser suite: verify_mfg.mjs pid 4242 (C:/fixture/browser-suite.lock)\n"
        yes = [proven(waited + SLOT_TIMEOUT_LINE + "\n"),
               proven("browser slot failed: Timed out waiting for outer browser slot (preflight: verify_mfg.mjs desktop + "
                      "mobile (2 lanes))\n"),
               proven(f"browser slot failed: {SLOT_TIMEOUT_LINE}\n"),
               proven(f"FAIL: {SLOT_TIMEOUT_LINE}\n", step="gates")]
        no = {"let in, then a test failed": proven("[browser-slot] Acquired browser slot after 41.0s (verify_mfg, pid 9).\n"
                                                    "AssertionError: KPI tile missing\n"),
              "let in after a wait, timed out later": proven("[browser-slot] verify_mfg starts after 12.0s (waited for: x 12s)\n"
                                                             + SLOT_TIMEOUT_LINE + "\n"),
              "a test result before the time-out": proven("[PASS] login\n" + SLOT_TIMEOUT_LINE + "\n"),
              "a plain failure": proven("AssertionError: KPI tile missing\n"),
              "over its limit (-9)": proven(SLOT_TIMEOUT_LINE + "\n", rc=-9),
              "could not start (-2)": proven(SLOT_TIMEOUT_LINE + "\n", rc=-2),
              "passed": proven(SLOT_TIMEOUT_LINE + "\n", rc=0),
              "the sync step": proven(SLOT_TIMEOUT_LINE + "\n", step="sync")}
        missing = RB._slot_timeout_proven({"step": "main"}, 1, pathlib.Path(tmp) / "none.log")
        check(all(yes) and not any(no.values()) and not missing,
              f"continuity: SLOT_TIMEOUT is proven only by a browser step's own slot time-out, nothing let in and no test "
              f"run ({yes}; wrongly proven: {[k for k, v in no.items() if v] or 'none'}; no log: {missing})")


def _check_continuity_admission():
    seen = {}
    for label, real in (("slot timeout", False), ("real failure", True)):
        with _request_line() as q:
            q.pf.side_effect = _slot_gave_up(q, real_failure=real)
            state, token = q.req(), q.token()
            rc = q.receipt()
            seen[label] = (state, rc.get("preflight"), (rc.get("ended") or {}).get("state"))
            if real:
                check(state == "FAILED" and rc.get("preflight") == "FAILED" and rc.get("ended", {}).get("state") == "FAILED"
                      and not q.rows and q.req(request=token) == "FAILED" and q.pf.call_count == 1,
                      "continuity: a real gate failure stays terminal: nothing joins, its token never checks again")
                continue
            check(state == "WAITING" and rc.get("preflight") == "SLOT_TIMEOUT" and "ended" not in rc
                  and rc.get("stage") == "PREFLIGHT" and not q.rows,
                  f"continuity: a browser slot that never let the check in ends nothing: WAITING, receipt preflight "
                  f"SLOT_TIMEOUT ({state}, {rc.get('preflight')}, ended {rc.get('ended')})")
            for _ in range(2):   # the runner keeps no limit or schedule of its own: each run is one check, still WAITING
                _later(q, 60)
                again = q.req(request=token)
            rc = q.receipt()
            check(again == "WAITING" and q.pf.call_count == 3 and "ended" not in rc and rc.get("preflight") == "SLOT_TIMEOUT"
                  and not ({"attempts", "nextCheckAt", "nextAt"} & set(rc)),
                  f"continuity: each run after a slot time-out is one check and waits again; the retry limit and its "
                  f"times are the supervisor's ({q.pf.call_count} checks, {again})")
            seen_start = []
            q.pf.side_effect = lambda *a, **kw: (seen_start.append(q.receipt().get("preflight")), _passes_now(q)(*a, **kw))[1]
            _later(q, 60)
            joined = q.req(request=token)
            rc = q.receipt()
            check(joined == "WAITING" and q.pf.call_count == 4 and len(q.rows) == 1 and seen_start == [None]
                  and (q.only().get("request") or {}).get("token") == token and rc.get("stage") == "JOINED"
                  and rc.get("preflight") == "PASSED" and rc.get("entryId") == q.only().get("id"),
                  f"continuity: once the slot is free the same token checks again (its old SLOT_TIMEOUT cleared as it "
                  f"starts) and joins once ({joined}, {len(q.rows)} rows, {seen_start})")
    check(seen["slot timeout"] != seen["real failure"],
          f"continuity: a slot time-out and a failed test are told apart ({seen})")
    with _request_line() as q:   # battery is as it was
        q.pf.side_effect = lambda *a, **kw: ("BATTERY", "fixture")
        check(q.req() == "WAITING" and q.receipt().get("preflight") == "BATTERY" and "ended" not in q.receipt(),
              "continuity: a battery stop stays BATTERY in the receipt (WAITING, nothing ended)")


def _join_window(q, *, stop=None):
    """A before_join as release_continuity.py gives it: what the receipt and the line read on the way in and out."""
    seen = {"in": [], "out": []}

    @contextlib.contextmanager
    def before_join():
        rc = q.receipt()
        seen["in"].append((rc.get("stage"), rc.get("entryId"), len(q.rows)))
        if stop is not None:
            raise stop
        yield
        rc = q.receipt()
        seen["out"].append((rc.get("stage"), rc.get("entryId") == q.only().get("id"), len(q.rows)))

    return before_join, seen


def _supervised(q, before_join, request=""):
    try:
        return RB._ship_preflight_first(q.site, q.app, holder="a", summary="fixture", app_branch="wt/a", site_branch="",
                                        gates=(), solo=False, log_note="", change="", windowed=False, urgent=False,
                                        priority=False, request=request, quiet=True, before_join=before_join)[0]
    except RL.LockError as exc:
        q.why = str(exc)
        return "REFUSED" if isinstance(exc, RB.BatchError) else "LOST"


def _check_continuity_join_window():
    with _request_line() as q:
        q.pf.side_effect = _passes_now(q)
        before_join, seen = _join_window(q)
        state = _supervised(q, before_join)
        check(state == "ENTRY" and seen["in"] == [("TICKET", None, 0)] and seen["out"] == [("JOINED", True, 1)]
              and len(q.rows) == 1 and q.receipt().get("entryId") == q.only()["id"],
              f"continuity: before_join holds the whole join: entered at TICKET before it is planned, left once JOINED "
              f"is recorded ({seen})")
    with _request_line() as q:   # cancelled under the caller's lock, at the door of the join
        q.pf.side_effect = _passes_now(q)
        before_join, seen = _join_window(q, stop=RB.BatchError("fixture: cancelled before the join"))
        state, token = _supervised(q, before_join), q.token()
        rc = q.receipt()
        check(state == "REFUSED" and not q.rows and rc.get("stage") == "TICKET" and "entryId" not in rc
              and "joinPlannedAt" not in rc and q.pf.call_count == 1,
              f"continuity: a before_join that stops the join leaves nothing planned and nothing in line ({rc.get('stage')})")
    with _request_line() as q:   # cut off right at the join's door, after its checks passed: the next run joins on them
        q.pf.side_effect = _passes_now(q)
        before_join, _seen = _join_window(q, stop=KeyboardInterrupt())
        try:
            _supervised(q, before_join)
            cut = False
        except KeyboardInterrupt:
            cut = True
        token = q.token()
        stage = q.receipt().get("stage")
        before_join, seen = _join_window(q)
        state = _supervised(q, before_join, request=token)
        check(cut and stage == "TICKET" and state == "ENTRY" and q.pf.call_count == 1 and len(q.rows) == 1
              and q.only()["request"]["token"] == token and seen["out"] == [("JOINED", True, 1)],
              f"continuity: a request cut off before its join joins once on the same token and its own ticket, with no "
              f"second check ({stage} -> {state}, {q.pf.call_count} checks)")
    with _request_line() as q:   # ...and once its entry id is planned, the line is only read
        q.pf.side_effect = _passes_now(q)
        q.lose = "request"
        before_join, seen = _join_window(q)
        first, token = _supervised(q, before_join), q.token()
        stage = q.receipt().get("stage")
        replay = _supervised(q, _join_window(q)[0], request=token)
        check(first == "LOST" and stage == "JOINING" and q.receipt().get("entryId") and replay == "GONE" and not q.rows
              and q.pf.call_count == 1 and seen["out"] == [],
              f"continuity: a supervised join cut off at its write is never written again ({first} at {stage}, then {replay})")


def _check_continuity_pid_reuse():
    with _request_line() as q:   # the claim a request's process writes names that process by its start time too
        mine = {}

        def look(*a, **kw):
            mine.update(RB._read_json_file(q.root / "requests" / q.token() / RB.PREFLIGHT_CLAIM))
            return _passes_now(q)(*a, **kw)

        q.pf.side_effect = look
        q.req()
        started = RB._pid_started_ms(os.getpid())
        check(mine.get("pid") == os.getpid() and started > 0 and mine.get("pidStartedMs") == started,
              f"continuity: a request's claim records its process's start time ({mine.get('pidStartedMs')} / {started})")
    for label, recorded, live, takes in (("reused by another process", 1_700_000_000_000, 1_766_000_000_000, True),
                                         ("still its own process", 1_766_000_000_000, 1_766_000_000_500, False),
                                         ("an older claim with no start time", None, 1_766_000_000_000, False)):
        with _request_line() as q:
            q.pf.side_effect = KeyboardInterrupt
            with contextlib.suppress(KeyboardInterrupt):
                q.req()
            token = q.token()
            claim = q.root / "requests" / token / RB.PREFLIGHT_CLAIM
            RB._write_json_atomic(claim, {"pid": 424242, "host": socket.gethostname(), "at": RL._iso(RL._now()),
                                          **({"pidStartedMs": recorded} if recorded else {})})
            q.pf.reset_mock()
            q.pf.side_effect = _passes_now(q)
            with patch.object(RB, "_pid_alive", lambda pid: True), patch.object(RB, "_pid_started_ms", lambda pid: live):
                state = q.req(request=token)
            ok = (state == "WAITING" and q.pf.call_count == 1 and len(q.rows) == 1 and not claim.exists()) if takes else \
                 (state == "WAITING" and not q.pf.called and not q.rows and claim.exists())
            check(ok, f"continuity: a claim whose process number is {label} "
                      f"{'is taken over and the request joins once' if takes else 'holds the request: nothing starts'} "
                      f"({state}, {q.pf.call_count} checks, {len(q.rows)} rows)")


def _check_continuity_intent():
    with _request_line() as q:
        q.pf.side_effect = _passes_now(q)
        q.req(gates=())
        args = dict(holder="a", app_branch="wt/a", site_branch="", gates=(), solo=False, priority=False, windowed=False,
                    urgent=False, change="")
        same = RB._ship_request_intent(**args, summary="any words", log_note="#x", thread="t", cwd="c")
        moved = {RB._ship_request_intent(**dict(args, **{k: v})) for k, v in
                 (("holder", "b"), ("app_branch", "wt/b"), ("gates", ("isabi: python build/x.py",)), ("solo", True),
                  ("priority", True), ("windowed", True), ("urgent", True), ("change", "feat"))}
        check(same == q.receipt().get("intent") == RB._ship_request_intent(**dict(args, app_branch="origin/wt/a"))
              and len(moved) == 8 and same not in moved,
              "continuity: _ship_request_intent is the receipt's own intent (summary, note and other words aside); every "
              "control that makes a request changes it")


def check_release_continuity() -> None:
    _check_continuity_stranded()
    _check_continuity_routes()
    _check_continuity_slot_proof()
    _check_continuity_admission()
    _check_continuity_join_window()
    _check_continuity_pid_reuse()
    _check_continuity_intent()


def check_pre_lock_refresh() -> None:
    check_release_continuity()
    _check_request_boundaries()
    _check_attempt_observer()
    _check_request_authorized()
    _check_request_branch_moves()
    _check_request_failures()
    _check_request_respects_line()
    _check_request_concurrent()
    _check_ticket_not_downgraded()
    _check_refresh_ownership()
    _check_refresh_clocks()
    _check_refresh_contention()
    _check_refresh_at_lock()
    _check_refresh_failures()
    for slots in (1, 2):
        for bypass in (0, RB.MICRO_LANE_MAX_BYPASS):
            _check_priority_burst(slots, bypass)


def main() -> int:  # noqa: PLR0915
    if sys.argv[1:] == ["--release-continuity"]:
        check_release_continuity()
        return int(any(not ok for ok, _ in RESULTS))
    check_pre_lock_refresh()
    if sys.argv[1:] == ["--pre-lock-refresh"]:
        return int(any(not ok for ok, _ in RESULTS))
    tmp = pathlib.Path(tempfile.mkdtemp(prefix="isabi-release-batch-"))
    saved = {k: os.environ.get(k) for k in ("ISABI_RELEASE_LOCK", NOW, LIVE, RB.NO_KEEPALIVE_ENV, RB.RELEASE_LOG_ENV,
                                            RB.LEVELS_ENV, *IDENT)}
    os.environ.pop("ISABI_RELEASE_LOCK", None)
    os.environ.pop(RB.LEVELS_ENV, None)   # version levels: off unless a check turns them on (18v)
    os.environ[RB.NO_KEEPALIVE_ENV] = "1"
    os.environ.update(IDENT)
    os.environ[LIVE] = "19.6.100"
    tick()
    try:
        for name in ("isabi.git", "isabi-app.git"):
            git(tmp, "init", "-q", "--bare", "-b", "main", str(tmp / name))
        seed = session(tmp, "seed")
        seed_app = seed.parent / "isabi-app"
        for rel, body in (("sw.js", SW), ("index.html", INDEX), ("manifest.json", MANIFEST), ("js/app.js", APP_JS), ("js/other.js", "other\n")):
            put(seed_app / rel, body)
        for rel, body in (("app/sw.js", SW), ("functions/_lib/deployed_shell.js", "export const DEPLOYED_SHELL_VER = '19.6.100';\n"),
                          ("functions/api.js", API_JS)):
            put(seed / rel, body)
        for repo in (seed_app, seed):
            git(repo, "add", "-A")
            git(repo, "commit", "-q", "-m", "seed")
            git(repo, "push", "-q", "origin", "HEAD:main")
        A, B, C, D, E = (session(tmp, n) for n in "ABCDE")
        appA, appB, appC, appD, appE = (s.parent / "isabi-app" for s in (A, B, C, D, E))

        # 1. empty line
        check(RB.read_line(A) == [], "an empty line reads as empty")
        check(quiet(RB.take, A, holder="session A")["entries"] == [] and RL.read_remote_lock(A) == ("", {}),
              "take with nothing waiting does not take the lock")

        # 2. joining
        sha_a = feature(appA, "wt/a", {"js/app.js": APP_JS.replace("line1\n", "line1 A\n")}, stamp="19.6.101")
        check("is not on origin" in raises(RB.join, A, holder="session A", summary="x", app_branch="wt/nope")[1],
              "a branch that is not pushed cannot join the line")
        check("name what ships" in raises(RB.join, A, holder="session A", summary="x")[1], "an entry must name a branch")
        tick()
        eA = quiet(RB.join, A, holder="session A", summary="A change", app_branch="wt/a", gates=["isabi-app: node build/verify_a.mjs"])
        got = entry(B, eA["id"])
        check(got.get("state") == "waiting" and got.get("app") == {"branch": "wt/a", "sha": sha_a} and got.get("gates") == ["isabi-app: node build/verify_a.mjs"],
              "a joined change is visible to another session with its exact commit and gates")
        tick()
        check(quiet(RB.join, A, holder="session A", summary="A change", app_branch="wt/a")["id"] == eA["id"] and len(RB.read_line(A)) == 1,
              "joining again with the same commit keeps the place in line")
        check(RB.poll_once(A, eA["id"])[0] == "TURN", "nothing releasing and first in line: it is this change's turn")

        # 3. nothing releasing: the change ships at once, alone
        put(A / "functions" / "api.js", "dirty\n")
        check("uncommitted changes" in raises(RB.take, A, holder="session A")[1] and RL.read_remote_lock(A) == ("", {}),
              "take refuses a dirty worktree before taking the lock")
        git(A, "checkout", "-q", "--", "functions/api.js")
        tick()
        bA = quiet(RB.take, A, holder="session A")
        lock = RL.read_remote_lock(B)[1]
        check([e["id"] for e in bA["entries"]] == [eA["id"]] and bA["shell"] == "19.6.101" and not bA["left_out"],
              "a lone change is released alone, one version above live and main")
        check(lock.get("holder") == "session A" and lock.get("version") == "v19.6.101" and lock.get("purpose") == "batch release of 1"
              and lock.get("batch") == [eA["id"]], "the leader holds the release lock, which names the batch")
        check(git(A, "branch", "--show-current") == bA["branch"] == git(appA, "branch", "--show-current") and bA["branch"].startswith("release/batch-"),
              "both worktrees are on the batch branch")
        sw = text(appA / "sw.js")
        check("isabi-mfg-v19.6.101'" in sw and "face-api.js?v=1'" in sw and "isabi-mfg-data-v3" in sw and stamps(appA) == {"19.6.101"}
              and "__MFG_SHELL_VER = '19.6.101'" in text(appA / "index.html"),
              "one shell version across sw.js, index.html and manifest.json; vendor ?v=1 and the data cache untouched")
        check("line1 A" in text(appA / "js" / "app.js") and is_ancestor(appA, sha_a), "the change's own commit is in the batch")
        check((entry(B, eA["id"]).get("batch") or {}).get("lockId") == lock.get("lockId"), "the entry is marked as in the batch being released")
        check("already leads" in raises(RB.take, A, holder="session A")[1], "a leader cannot start a second batch")
        put(A / "app" / "sw.js", "sync_app output\n")  # the leader has run sync_app.py: its tree is not clean
        st, _msg, again = RB.ship(A, holder="session A", summary="A change", app_branch="wt/a", wait_s=0, poll_s=0, quiet=True)
        git(A, "checkout", "-q", "--", "app/sw.js")
        check(RB.poll_once(A, eA["id"])[0] == "LEADER" and st == "LEADER" and [e["id"] for e in again["entries"]] == [eA["id"]]
              and RB.poll_once(B, eA["id"])[0] == "IN_BATCH" and RB._LAST_SHIP_TOOK[0] is False,
              "asked again from the leader's own worktree (sync output and all), ship says LEADER: it never waits on itself "
              "(and did not form that batch, so the ship command starts no lead on it)")

        # 3b. ship leads what it takes (owner 2026-12-10: a ship that answered LEADER took the lock and left it idle until
        # it nearly ran out): the ship command starts lead on a batch it formed, detached, and says where it logs; never a
        # second lead, never on a batch a lead already ran and stopped on, never with --no-lead or ISABI_SHIP_LEAD=off,
        # and never on a batch it only found led from here already
        spawned: list[dict] = []

        class FakeLead:
            def __init__(self, rc=None):
                self.pid, self._rc = 424242, rc

            def poll(self):
                return self._rc

        def claim_live(repo: pathlib.Path) -> None:
            RB._write_local_json(repo, RB.LEAD_PID_FILE, {"pid": os.getppid(), "host": socket.gethostname(), "at": "now"})

        def fake_spawn(rc=None, claims=True, records=False, broke_away=True):
            def spawn(cwd, *, holder):
                spawned.append({"cwd": cwd, "holder": holder})
                if claims:
                    claim_live(cwd)
                if records:   # a lead that got as far as its steps, and one failed in seconds
                    RB._write_local_json(cwd, RB.LEAD_FILE, {"lockId": bA["lockId"], "done": []})
                log_f = RL.git_dir(cwd) / RB.LEAD_LOG_DIR / "ship-lead-test.log"
                put(log_f, "[lead] ERROR: stand-in refusal\n")
                return FakeLead(rc), log_f, broke_away
            return spawn

        old_spawn_sl = RB._spawn_ship_lead
        try:
            RB._spawn_ship_lead = fake_spawn()
            note_ok = RB._ship_starts_lead(A, holder="session A", confirm_s=5)
            started_ok = [s["holder"] for s in spawned] == ["session A"] and spawned[0]["cwd"] == A
            note_busy = RB._ship_starts_lead(A, holder="session A", took=False)    # ship again while its lead runs
            note_stale = RB._ship_starts_lead(A, holder="session A", confirm_s=5)  # a fresh batch, a claim still standing
            RB._write_local_json(A, RB.LEAD_PID_FILE, None)
            n_sp = len(spawned)
            note_no = RB._ship_starts_lead(A, holder="session A", no_lead=True)
            os.environ[RB.SHIP_LEAD_ENV] = "off"
            note_off = RB._ship_starts_lead(A, holder="session A")
            os.environ.pop(RB.SHIP_LEAD_ENV)
            note_found = RB._ship_starts_lead(A, holder="session A", took=False)
            none_started = len(spawned) == n_sp
            RB._spawn_ship_lead = fake_spawn(rc=2, claims=False)
            note_dead = RB._ship_starts_lead(A, holder="session A", confirm_s=5)
            RB._spawn_ship_lead = fake_spawn(rc=1, claims=False, records=True)
            note_step = RB._ship_starts_lead(A, holder="session A", confirm_s=5)
            n_sp2 = len(spawned)
            note_ran = RB._ship_starts_lead(A, holder="session A", confirm_s=5)   # the record of that lead stays
            ran_none = len(spawned) == n_sp2
            RB._write_local_json(A, RB.LEAD_FILE, None)
            RB._spawn_ship_lead = fake_spawn(broke_away=False)
            note_job = RB._ship_starts_lead(A, holder="session A", confirm_s=5)
            RB._write_local_json(A, RB.LEAD_PID_FILE, None)
            RB._spawn_ship_lead = fake_spawn(rc=1)   # another lead claimed the worktree first; the one started gave way
            note_race = RB._ship_starts_lead(A, holder="session A", confirm_s=5)
            RB._write_local_json(A, RB.LEAD_PID_FILE, None)

            def spawn_raises(_cwd, *, holder):
                raise RuntimeError(f"stand-in fault for {holder}")

            RB._spawn_ship_lead = spawn_raises
            old_ship_x, old_root_x = RB.ship, RB.ISABI_ROOT

            def ship_took(*_a, **_kw):
                RB._LAST_SHIP_TOOK[0] = True
                return "LEADER", "you lead batch v19.6.101 with 1 change.", {}

            RB.ship, RB.ISABI_ROOT = ship_took, A
            buf_x = io.StringIO()
            try:
                with contextlib.redirect_stdout(buf_x):
                    rc_x = RB.main(["ship", "--holder", "session A", "--summary", "x", "--app-branch", "wt/a", "--wait", "0"])
            finally:
                RB.ship, RB.ISABI_ROOT = old_ship_x, old_root_x
        finally:
            RB._spawn_ship_lead = old_spawn_sl
            os.environ.pop(RB.SHIP_LEAD_ENV, None)
            RB._write_local_json(A, RB.LEAD_PID_FILE, None)
            RB._write_local_json(A, RB.LEAD_FILE, None)
        check(started_ok and f"lead runs it now in the background (process {os.getppid()}, started by this ship" in note_ok
              and "ship-lead-test.log" in note_ok and "do not run the release steps by hand" in note_ok
              and "could not leave" not in note_ok,
              "3b a ship that formed its batch starts lead on it, says the process that claimed the worktree and its log, "
              "and that the steps are not to be run by hand")
        check("lead already runs on it here" in note_busy and "let it finish" in note_busy and "delete" not in note_busy
              and n_sp == 1,
              "3b ship again while that lead runs: none is started, and nobody is told to clear the claim of a lead that runs")
        check("no lead was started" in note_stale and "since now" in note_stale and "delete" in note_stale and n_sp == 1,
              "3b a claim that stands beside a batch formed just now can only be a dead lead's whose number was reused: "
              "nothing is started, and the answer says since when, what to check and how to clear it")
        check("a lead that claimed this worktree first" in note_race and "gave way" in note_race,
              "3b a lead started by ship that gives way to one that claimed the worktree first is reported as such")
        check(note_no == "" and note_off == "" and "this ship starts none" in note_found and none_started,
              "3b --no-lead and ISABI_SHIP_LEAD=off start nothing (the steps, as before); nor does a ship that only found "
              "the batch led from here already, which says how to start one")
        check("ended at once with exit 2" in note_dead and "stand-in refusal" in note_dead
              and 'python build/release_batch.py lead --holder "session A"' in note_dead,
              "3b a lead that ends at once is reported with the end of its log and the command to run by hand")
        check("ended at once with exit 1" in note_step and "one failed: fix it, or drop" in note_step
              and "Run it yourself" not in note_step,
              "3b a lead that reached its steps and failed one at once is not to be rerun as is: fix or drop, then lead")
        check("ran here and stopped" in note_ran and ran_none,
              "3b no lead is started on a batch a lead already ran and stopped on (a failed step waits for a person)")
        check("could not leave this shell's job" in note_job,
              "3b a lead that could not leave the shell's job is said to end with it")
        check(rc_x == 0 and "RESULT: LEADER: you lead batch v19.6.101 with 1 change. ship could not start lead by itself "
              "(RuntimeError: stand-in fault for session A)" in buf_x.getvalue(),
              "3b whatever goes wrong starting lead, the session is still told it holds the lock (RESULT: LEADER)")

        popen_seen: list[tuple[list, dict]] = []
        old_popen_sl = RB.subprocess.Popen

        def popen_stub(argv, **kw):
            popen_seen.append((list(argv), dict(kw)))
            if os.name == "nt" and kw.get("creationflags", 0) & RB._CREATE_BREAKAWAY_FROM_JOB:
                raise OSError("stand-in: this job allows no breakaway")
            return FakeLead()

        os.environ[RB.LEAD_RESULT_ENV] = str(tmp / "drive-reads-this.json")
        try:
            RB.subprocess.Popen = popen_stub
            _proc_sl, log_sl, away_sl = RB._spawn_ship_lead(A, holder="session A")
        finally:
            RB.subprocess.Popen = old_popen_sl
            os.environ.pop(RB.LEAD_RESULT_ENV, None)
        argv_sl, kw_sl = popen_seen[-1]
        detached = ((len(popen_seen) == 2 and popen_seen[0][1]["creationflags"] == RB._ship_lead_flags(True)
                     and kw_sl["creationflags"] == RB._ship_lead_flags(False) and away_sl is False
                     and "allows no breakaway" in text(log_sl)) if os.name == "nt"
                    else (len(popen_seen) == 1 and kw_sl.get("start_new_session") is True and away_sl is True))
        check(argv_sl[2:] == ["lead"] and pathlib.Path(argv_sl[1]).name == "release_batch.py"
              and kw_sl["cwd"] == str(A) and kw_sl["stdin"] is subprocess.DEVNULL and kw_sl["stderr"] is subprocess.STDOUT
              and RB.LEAD_RESULT_ENV not in kw_sl["env"] and bool(detached)
              and log_sl.parent == RL.git_dir(A) / RB.LEAD_LOG_DIR and log_sl.name == "ship-lead-19_6_101.log"
              and "starts lead on it: python build/release_batch.py lead\n" in text(log_sl),
              "3b the lead ship starts is this script's own lead, in this worktree, with no --holder (it carries on with "
              "this batch and never takes another), detached, out of the shell's job when the job allows it (said in "
              "its log when not), its output in ship-lead-<batch>.log beside its steps' logs")
        # Windows: a hidden console of its own, never DETACHED_PROCESS (no console: every git, node and deploy it starts
        # would open a visible window, and closing one ends that step). Numbers, so this is checked in WSL too.
        check(RB._ship_lead_flags(True) == 0x09000200 and RB._ship_lead_flags(False) == 0x08000200
              and not RB._ship_lead_flags(True) & 0x00000008
              and (os.name != "nt" or (RB._CREATE_NO_WINDOW == subprocess.CREATE_NO_WINDOW
                                       and RB._CREATE_NEW_PROCESS_GROUP == subprocess.CREATE_NEW_PROCESS_GROUP
                                       and RB._CREATE_BREAKAWAY_FROM_JOB == subprocess.CREATE_BREAKAWAY_FROM_JOB)),
              "3b on Windows the lead gets CREATE_NO_WINDOW and a process group of its own, never DETACHED_PROCESS")

        buf_pb = io.StringIO()
        RB._SHIP_WILL_LEAD[0] = True
        try:
            with contextlib.redirect_stdout(buf_pb):
                RB._print_batch(A, appA, bA)
        finally:
            RB._SHIP_WILL_LEAD[0] = False
        buf_pb2 = io.StringIO()
        with contextlib.redirect_stdout(buf_pb2):
            RB._print_batch(A, appA, bA)
        check("Do not run them by hand" in buf_pb.getvalue() and "Next, the usual release steps" not in buf_pb.getvalue()
              and "Next, the usual release steps" in buf_pb2.getvalue(),
              "3b the batch a ship forms is listed with 'lead runs the steps; do not run them by hand', not the steps to "
              "type; take (and ship --no-lead) still list them")

        sl_calls: list[dict] = []
        seen_will: list[bool] = []
        old_ship_c, old_root_c, old_sl_c = RB.ship, RB.ISABI_ROOT, RB._ship_starts_lead

        def ship_leader(*_a, **_kw):
            seen_will.append(RB._SHIP_WILL_LEAD[0])
            RB._LAST_SHIP_TOOK[0] = True
            return "LEADER", "you lead batch v19.6.101 with 1 change.", {}

        RB.ship, RB.ISABI_ROOT = ship_leader, A
        RB._ship_starts_lead = lambda _cwd, **kw: (sl_calls.append(kw) or "lead runs it now (stand-in).")
        buf_sl = io.StringIO()
        try:
            with contextlib.redirect_stdout(buf_sl):
                rc_sl1 = RB.main(["ship", "--holder", "session A", "--summary", "x", "--app-branch", "wt/a", "--wait", "0"])
                rc_sl2 = RB.main(["ship", "--holder", "session A", "--summary", "x", "--app-branch", "wt/a", "--wait", "0",
                                  "--no-lead"])
        finally:
            RB.ship, RB.ISABI_ROOT, RB._ship_starts_lead = old_ship_c, old_root_c, old_sl_c
        check(rc_sl1 == 0 and rc_sl2 == 0
              and "RESULT: LEADER: you lead batch v19.6.101 with 1 change. lead runs it now (stand-in)." in buf_sl.getvalue()
              and sl_calls == [{"holder": "session A", "no_lead": False, "took": True},
                               {"holder": "session A", "no_lead": True, "took": True}]
              and seen_will == [True, False] and RB._SHIP_WILL_LEAD[0] is False,
              "3b the ship command adds what lead does to its one RESULT: LEADER line, and passes --no-lead on (the batch "
              "listing knows which, and the mark is gone after)")

        # 4. three changes finish while A is releasing: they wait in line
        sha_b = feature(appB, "wt/b", {"js/other.js": "other B\n"}, stamp="19.6.102")
        sha_c = feature(appC, "wt/c", {"js/app.js": APP_JS.replace("line9\n", "line9 C\n"), "js/c_new.js": "new C\n"}, stamp="19.6.103")
        sha_cs = feature(C, "wt/c-site", {"functions/api.js": "a\nb C\nc\n", "app/sw.js": "hand edit\n",
                                         "functions/_lib/deployed_shell.js": "export const DEPLOYED_SHELL_VER = '19.6.103';\n"})
        sha_d = feature(appD, "wt/d", {"js/app.js": APP_JS.replace("line9\n", "line9 D\n")}, stamp="19.6.104")
        tick()
        eB = quiet(RB.join, B, holder="session B", summary="B change", app_branch="wt/b")
        tick()
        eC = quiet(RB.join, C, holder="session C", summary="C change", app_branch="wt/c", site_branch="wt/c-site",
                   gates=["isabi-app: node build/verify_c.mjs"])
        tick()
        eD = quiet(RB.join, D, holder="session D", summary="D change", app_branch="wt/d")
        st, _msg, free = RB.poll_once(B, eB["id"])
        check(st == "WAITING" and free is False, "a change that finishes during a release waits")
        kind, msg = raises(RB.take, B, holder="session B")
        check(kind == "LockError" and "held by session A" in msg and git(appB, "branch", "--show-current") == "wt/b",
              "nobody else can lead while a release is running; their worktrees are not touched")
        check(RB.ship(B, holder="session B", summary="B change", app_branch="wt/b", wait_s=0, poll_s=0, quiet=True)[0] == "WAITING"
              and line_ids(B) == [eA["id"], eB["id"], eC["id"], eD["id"]], "ship during a release returns WAITING and keeps the place")

        # 5. A finishes
        check("not on origin/main yet" in raises(RB.done, A)[1] and RL.read_remote_lock(B)[0], "done is refused before the batch is on main; the lock stays held")
        release_as_leader(A, deploy=False, live=False)
        check("no deploy is recorded" in raises(RB.done, A)[1] and RL.read_remote_lock(B)[1].get("holder") == "session A"
              and entry(B, eA["id"]).get("state") == "waiting",
              "on main is not live: done is refused while no deploy is recorded, and the lock stays held")
        check(RB.poll_once(B, eA["id"], known=eA)[0] == "IN_BATCH", "a change on main whose leader has not finished is not reported shipped")
        quiet(RL.claim_deploy, A, git(A, "rev-parse", "HEAD"), "pages-only deploy")
        check("live serves shell v19.6.100, not v19.6.101" in raises(RB.done, A)[1] and RL.read_remote_lock(B)[0],
              "done is refused while the live site still serves the old shell")
        os.environ[LIVE] = "19.6.101"
        tick()
        quiet(RB.done, A)
        a_now = entry(B, eA["id"])
        check(RL.read_remote_lock(B) == ("", {}) and line_ids(B, "waiting") == [eB["id"], eC["id"], eD["id"]] and not RB._local_json(A, RB.BATCH_FILE)
              and a_now.get("state") == "shipped" and a_now.get("shippedVersion") == "19.6.101" and a_now.get("shippedBy") == "session A",
              "done marks the entry shipped with its version and frees the lock; the waiting ones stay in line")
        check("speedCheck" not in a_now,
              "done marks no change for a speed check (the post-deploy stopwatch was retired 2026-12-18), new shell or not")
        os.environ[LIVE] = "19.6.100"
        st, msg, _free = RB.poll_once(A, eA["id"], known=eA)
        check(st == "WAITING" and "live serves v19.6.100" in msg, "a waiting session is not told SHIPPED while live serves an older version")
        os.environ[LIVE] = "19.6.101"
        check(RB.wait(A, eA["id"], wait_s=0, poll_s=0, known=eA, quiet=True)[0] == "SHIPPED" and eA["id"] in line_ids(B),
              "once live serves it the session is told SHIPPED; its entry stays: THEO's Live for that session reads it "
              "until _prune clears it a day after the ship (section 13i)")

        # 5b. Retirement migration: legacy speed marks an older release left in the room (2026-12-18). speed-retire
        # lists them (dry run by default), marks the waiting ones and a silent walk superseded under a compare-and-swap,
        # leaves a walk an older host renewed this hour, settled results, the stopwatch's own claims and every other
        # field alone, never deletes an entry, and a second run finds nothing.
        legacy = {
            "pending": {"state": "pending"},
            "dead": {"state": "running", "by": "OldHost", "sha": "a" * 40, "at": RL._iso(T0 + dt.timedelta(seconds=CLOCK[0]) - dt.timedelta(hours=2))},
            "live": {"state": "running", "by": "OldHost", "sha": "b" * 40, "at": RL._iso(T0 + dt.timedelta(seconds=CLOCK[0]) - dt.timedelta(minutes=5))},
            "ok": {"state": "ok", "by": "Theo", "sha": "c" * 40},
        }
        quiet(RB._set_fields, A, eA["id"], {"speedCheck": legacy["pending"]})
        before5b = {e["id"]: dict(e) for e in RB.read_line(B)}
        dry5b = quiet(RB.speed_retire, A)
        check(dry5b["dry"] and [r["id"] for r in dry5b["found"]] == [eA["id"]] and not dry5b["superseded"]
              and entry(B, eA["id"]).get("speedCheck") == {"state": "pending"},
              "5b speed-retire is a dry run by default: it lists the legacy mark and writes nothing")
        variants = []
        for key in ("dead", "live", "ok"):
            quiet(RB._set_fields, A, eA["id"], {"speedCheck": legacy[key]})
            res = quiet(RB.speed_retire, A, apply=True)
            variants.append((key, res, dict(entry(B, eA["id"]).get("speedCheck") or {})))
        dead_res, dead_sc = variants[0][1], variants[0][2]
        check(dead_res["superseded"] and dead_sc.get("state") == "superseded" and dead_sc.get("previousState") == "running"
              and dead_sc.get("by") and "sha" not in dead_sc,
              "5b a walk silent for two hours is superseded (never timed, no verdict, previous state kept)")
        live_res, live_sc = variants[1][1], variants[1][2]
        check(not live_res["superseded"] and live_res["skipped"] and "timing it now" in live_res["skipped"][0]["why"]
              and live_sc == legacy["live"],
              "5b a walk an older host renewed this hour is left exactly as it is and listed (run again later)")
        ok_res, ok_sc = variants[2][1], variants[2][2]
        check(not ok_res["found"] and not ok_res["superseded"] and ok_sc == legacy["ok"],
              "5b a settled result is history: never touched")
        quiet(RB._set_fields, A, eA["id"], {"speedCheck": legacy["pending"]})
        applied = quiet(RB.speed_retire, A, apply=True)
        after = entry(B, eA["id"])
        check([r["id"] for r in applied["superseded"]] == [eA["id"]] and after.get("speedCheck", {}).get("state") == "superseded"
              and after.get("speedCheck", {}).get("previousState") == "pending",
              "5b --apply marks a waiting legacy mark superseded")
        check({k: v for k, v in after.items() if k not in ("speedCheck", "_sha")} == {k: v for k, v in before5b[eA["id"]].items() if k not in ("speedCheck", "_sha")}
              and set(line_ids(B)) == set(before5b),
              "5b nothing else changes: every other field of the entry, and every other entry, stays as it was")
        again = quiet(RB.speed_retire, A, apply=True)
        check(not again["found"] and not again["superseded"] and not again["skipped"],
              "5b idempotent: a second --apply finds nothing")
        quiet(RB._set_fields, A, eA["id"], {"speedCheck": None})

        # 6. whose turn
        check(RB.poll_once(B, eB["id"])[0] == "TURN", "the first in line leads the next batch")
        check(RB.poll_once(C, eC["id"])[0] == "WAITING" and RB.poll_once(C, eC["id"], free_for_s=60)[0] == "TURN"
              and RB.poll_once(D, eD["id"], free_for_s=60)[0] == "WAITING",
              "the others give the first a head start, then take over in line order if it never comes")

        # 7. everything waiting ships together; owner rule 1: a change that does not merge cleanly is left out
        tick()
        bB = quiet(RB.take, B, holder="session B")
        check([e["id"] for e in bB["entries"]] == [eB["id"], eC["id"]] and bB["shell"] == "19.6.102",
              "the changes waiting in line are released together as one version")
        check([x["id"] for x in bB["left_out"]] == [eD["id"]] and "js/app.js" in bB["left_out"][0]["why"],
              "rule 1: a change that clashes with one ahead of it is left out, naming the file")
        check(stamps(appB) == {"19.6.102"} and "isabi-mfg-v19.6.102'" in text(appB / "sw.js"),
              "branches that each bumped the shell version themselves merge without clashing on the stamps")
        app_js = text(appB / "js" / "app.js")
        check("line1 A" in app_js and "line9 C" in app_js and "line9 D" not in app_js and text(appB / "js" / "other.js") == "other B\n"
              and all(is_ancestor(appB, s) for s in (sha_b, sha_c)) and not is_ancestor(appB, sha_d),
              "the batch holds main plus both merged changes, and nothing of the one left out")
        check(text(B / "functions" / "api.js") == "a\nb C\nc\n" and is_ancestor(B, sha_cs), "a change's isabi-side branch is merged too")
        check("hand edit" not in text(B / "app" / "sw.js") and "19.6.101" in text(B / "functions" / "_lib" / "deployed_shell.js")
              and any("also changed app/" in n for n in bB["notes"]),
              "a branch's own copies of generated files (app/, deployed_shell.js) are ignored, with a note")
        d_now = entry(A, eD["id"])
        check(d_now.get("state") == "left_out" and "js/app.js" in d_now.get("note", "") and d_now.get("leftOutBy") == "session B"
              and RB.poll_once(D, eD["id"])[0] == "LEFT_OUT", "the left-out change's session is told why")
        check(RB.poll_once(C, eC["id"])[0] == "IN_BATCH", "a change in the running batch reads as IN_BATCH")
        check("being released now" in raises(RB.leave, C, eC["id"])[1], "a change in the running batch cannot leave the line")

        # 8. owner rule 2: the combined gates fail; the change that broke them is dropped, the others still ship
        put(B / "app" / "sw.js", "sync_app output\n")
        put(B / "app" / "js" / "c_new.js", "new C\n")  # sync_app.py copied the change's new file: untracked in isabi
        check("--reset" in raises(RB.drop, B, eC["id"], reason="verify_c failed")[1] and len(RB._local_json(B, RB.BATCH_FILE)["entries"]) == 2,
              "drop does not discard uncommitted work unless --reset is given")
        check("is not in this batch" in raises(RB.drop, B, eD["id"], reason="x", reset=True)[1], "only a change in the batch can be dropped")
        tick()
        bB2 = quiet(RB.drop, B, eC["id"], reason="verify_c failed", reset=True)
        app_js = text(appB / "js" / "app.js")
        check([e["id"] for e in bB2["entries"]] == [eB["id"]] and bB2["shell"] == "19.6.102" and stamps(appB) == {"19.6.102"},
              "rule 2: the batch is rebuilt without the dropped change and keeps its version")
        check("line9 C" not in app_js and text(B / "functions" / "api.js") == API_JS and text(appB / "js" / "other.js") == "other B\n"
              and not RB._dirty(B) and not is_ancestor(appB, sha_c), "nothing of the dropped change is left in either repo")
        check(not (B / "app" / "js" / "c_new.js").exists() and not (appB / "js" / "c_new.js").exists() and (B / "app" / "sw.js").exists(),
              "files sync_app.py copied for the dropped change are cleared from isabi/app, so the deploy cannot ship them")
        c_now = entry(A, eC["id"])
        check(c_now.get("state") == "left_out" and "verify_c failed" in c_now.get("note", "") and RB.poll_once(C, eC["id"])[0] == "LEFT_OUT",
              "the dropped change's session is told which gate failed")
        check(RL.read_remote_lock(A)[1].get("purpose") == "batch release of 1" and RL.read_remote_lock(A)[1].get("holder") == "session B",
              "the lock stays with the leader through the rebuild")

        # 9. a left-out change joins again; B ships
        tick()
        eD2 = quiet(RB.join, D, holder="session D", summary="D change", app_branch="wt/d")
        check(eD2["id"] != eD["id"] and line_ids(A, "waiting") == [eB["id"], eD2["id"]] and eD["id"] not in line_ids(A),
              "a left-out change that joins again gets a fresh entry at the end of the line")
        release_as_leader(B)
        check("already live" in raises(RB.drop, B, eB["id"], reason="x", reset=True)[1], "a change cannot be dropped once the batch is live")
        git(B, "commit", "-q", "--allow-empty", "-m", "a commit made after the deploy")
        git(B, "push", "-q", "origin", "HEAD:main")
        check("what is live is not what is on main" in raises(RB.done, B)[1] and RL.read_remote_lock(A)[0],
              "done is refused when main moved past the commit that was deployed")
        quiet(RL.claim_deploy, B, git(B, "rev-parse", "HEAD"), "pages-only deploy")
        tick()
        quiet(RB.done, B)
        check(RL.read_remote_lock(A) == ("", {}) and line_ids(A, "waiting") == [eD2["id"]] and entry(A, eB["id"]).get("shippedVersion") == "19.6.102"
              and entry(A, eC["id"]).get("state") == "left_out" and line_ids(A) == [eA["id"], eB["id"], eC["id"], eD2["id"]],
              "done touches only what shipped: the left-out entry and the newcomer are as they were (A's earlier ship "
              "stays for its day)")

        # 10. a leader dies: its batch marks go stale and the next in line takes over
        feature(appE, "wt/e", {"js/extra.js": "extra E\n"})
        tick()
        eE = quiet(RB.join, E, holder="session E", summary="E change", app_branch="wt/e")
        tick()
        bD = quiet(RB.take, D, holder="session D")
        check([e["id"] for e in bD["entries"]] == [eD2["id"], eE["id"]] and bD["shell"] == "19.6.103",
              "a change left out earlier merges once what it clashed with is not on main")
        check(RB.poll_once(E, eE["id"], free_for_s=600)[0] == "IN_BATCH", "while the leader's lock is good nobody takes over")
        tick(2 * 3600)
        check(RB.poll_once(E, eE["id"], free_for_s=60)[0] == "TURN", "after the leader's lock has expired the next in line may lead")
        bE = quiet(RB.take, E, holder="session E")
        lock_e = RL.read_remote_lock(A)[1]
        check([e["id"] for e in bE["entries"]] == [eD2["id"], eE["id"]] and lock_e.get("holder") == "session E"
              and all((entry(A, i).get("batch") or {}).get("lockId") == lock_e.get("lockId") for i in (eD2["id"], eE["id"])),
              "the new leader takes the whole line, including the dead leader's batch")
        check("no longer this batch's" in raises(RB.done, D)[1] and "no longer this batch's" in raises(RB.drop, D, eE["id"], reason="x")[1],
              "the old leader can neither finish nor change a batch it no longer holds")
        quiet(RB.abort, D)
        check(not RB._local_json(D, RB.BATCH_FILE) and (entry(A, eE["id"]).get("batch") or {}).get("lockId") == lock_e.get("lockId")
              and RL.read_remote_lock(A)[1].get("holder") == "session E", "the old leader's abort touches neither the new batch nor the lock")

        # 11. abort and leave
        tick()
        quiet(RB.abort, E)
        check(RL.read_remote_lock(A) == ("", {}) and line_ids(A, "waiting") == [eD2["id"], eE["id"]]
              and not any(entry(A, i).get("batch") for i in (eD2["id"], eE["id"])) and not RB._local_json(E, RB.BATCH_FILE),
              "abort puts the changes back in line and frees the lock")
        quiet(RB.leave, E, eE["id"])
        check(line_ids(A, "waiting") == [eD2["id"]] and "is not in the line" in raises(RB.leave, E, "nope")[1], "a waiting change can leave the line")

        # 12. ship: one command for a session
        tick()
        st, _msg, bD3 = RB.ship(D, holder="session D", summary="D change", app_branch="wt/d", wait_s=0, poll_s=0, quiet=True)
        check(st == "LEADER" and [e["id"] for e in bD3["entries"]] == [eD2["id"]] and bD3["shell"] == "19.6.103"
              and RB._LAST_SHIP_TOOK[0] is True,
              "ship with nothing releasing: the change leads at once (its place in line reused), and the ship command "
              "knows this ship formed the batch (so it starts lead on it)")
        feature(appC, "wt/c", {"js/app.js": APP_JS.replace("line9\n", "line9 C2\n")})
        tick()
        st, _msg, _b = RB.ship(C, holder="session C", summary="C change again", app_branch="wt/c", wait_s=0, poll_s=0, quiet=True)
        ids_c = [e["id"] for e in RB.read_line(A) if (e.get("app") or {}).get("branch") == "wt/c"]
        check(st == "WAITING" and len(ids_c) == 1 and ids_c[0] != eC["id"] and entry(A, ids_c[0]).get("state") == "waiting",
              "ship during a release joins and waits; the branch's old left-out entry is replaced")
        release_as_leader(D)
        tick()
        quiet(RB.done, D)
        st, msg, _b = RB.ship(C, holder="session C", summary="C change again", app_branch="wt/c", wait_s=0, poll_s=0, quiet=True)
        check(st == "LEFT_OUT" and "js/app.js" in msg and RL.read_remote_lock(A) == ("", {}) and not RB._local_json(C, RB.BATCH_FILE)
              and RB._LAST_SHIP_TOOK[0] is False,
              "a batch where nothing merges ships nothing: the lock is released and the session is told why")

        # 13. a batch with no Command Center change keeps the shell version
        git(A, "checkout", "-q", "-B", "wt/a-site", "origin/main")
        put(A / "functions" / "api.js", "a\nb\nc A\n")
        git(A, "commit", "-q", "-am", "local only")
        git(A, "push", "-q", "origin", "wt/a-site")
        put(A / "functions" / "api.js", "a\nb\nc A2\n")
        git(A, "commit", "-q", "-am", "not pushed")
        check("push it first" in raises(RB.join, A, holder="session A", summary="x", site_branch="wt/a-site")[1],
              "a branch with commits that are not pushed cannot join")
        git(A, "push", "-q", "origin", "wt/a-site")
        check("already on origin/main" in raises(RB.join, A, holder="session A", summary="x", app_branch="wt/a")[1],
              "a change that is already on main cannot join")
        tick()
        st, _msg, bA2 = RB.ship(A, holder="session A", summary="edge fix", site_branch="wt/a-site", wait_s=0, poll_s=0, quiet=True)
        check(st == "LEADER" and bA2["shell"] == "" and RL.read_remote_lock(B)[1].get("version") == "no shell change"
              and RB.shell_ver_of((appA / "sw.js").read_bytes()) == "19.6.103" and text(A / "functions" / "api.js") == "a\nb\nc A2\n",
              "a batch with only isabi-side changes does not bump the shell version")
        release_as_leader(A)
        tick()
        quiet(RB.done, A)
        check(RL.read_remote_lock(B) == ("", {}) and line_ids(A, "waiting") == [] and RB.poll_once(B, bA2["entries"][0]["id"])[0] == "SHIPPED",
              "that batch finishes like any other")

        # 13b. a leader that pushed and deployed but never ran done: nothing is released twice
        feature(appE, "wt/e2", {"js/extra2.js": "extra E2\n"})
        tick()
        st, _msg, bE2 = RB.ship(E, holder="session E", summary="E2 change", app_branch="wt/e2", wait_s=0, poll_s=0, quiet=True)
        eE2 = bE2["entries"][0]
        release_as_leader(E)
        check(st == "LEADER" and bE2["shell"] == "19.6.104" and RB.poll_once(B, eE2["id"], known=eE2)[0] == "IN_BATCH",
              "while its leader still holds the lock a pushed change reads as IN_BATCH")
        feature(appB, "wt/b2", {"js/other2.js": "other B2\n"})
        tick()
        eB2 = quiet(RB.join, B, holder="session B", summary="B2 change", app_branch="wt/b2")
        tick(2 * 3600)
        check(RB.poll_once(A, eE2["id"], known=eE2)[0] == "SHIPPED", "after that leader's lock expires its live change reads as SHIPPED, not as its turn")
        bB3 = quiet(RB.take, B, holder="session B")
        e2_now = entry(A, eE2["id"])
        check([e["id"] for e in bB3["entries"]] == [eB2["id"]] and bB3["shell"] == "19.6.105" and e2_now.get("state") == "shipped"
              and e2_now.get("shippedVersion") == "19.6.104" and any("already on main" in n for n in bB3["notes"]),
              "the next leader marks the already-live change shipped and releases only what is new")
        quiet(RB.abort, B)

        # 13c. a pushed waiting entry whose session went quiet (>3h) stays eligible in line
        tick(4 * 3600)
        bB_quiet = quiet(RB.take, B, holder="session B")
        check([e["id"] for e in bB_quiet["entries"]] == [eB2["id"]] and entry(A, eB2["id"]).get("state") == "waiting",
              "a pushed waiting entry with no sign of life for 4 hours is still taken into a batch")
        quiet(RB.abort, B)
        check(RB.poll_once(B, eB2["id"])[0] == "TURN", "its own session, back again, may lead")
        tick()
        check(quiet(RB.join, B, holder="session B", summary="B2 change", app_branch="wt/b2")["id"] == eB2["id"]
              and [e["id"] for e in RB._waiting(RB.read_line(A))] == [eB2["id"]], "joining again refreshes the entry in place")
        stale_copy = entry(A, eB2["id"])
        tick(400)
        RB._touch(B, eB2["id"])
        check(RB._update_entry(A, stale_copy, note="x") is None
              and (RB._set_fields(A, eB2["id"], {"note": "x"}) or {}).get("note") == "x" and entry(B, eB2["id"]).get("seenAt") != stale_copy.get("seenAt"),
              "a leader's write lands even when the waiting session refreshed the entry in between")

        # 13d. a take that fails after taking the lock gives the lock back; if it cannot, abort can
        os.environ[LIVE] = "unreadable"
        kind, msg = raises(RB.take, B, holder="session B")
        check(kind == "BatchError" and "cannot read the live shell version" in msg and RL.read_remote_lock(A) == ("", {})
              and not RB._local_json(B, RB.BATCH_FILE) and not entry(A, eB2["id"]).get("batch"),
              "a take that fails while forming frees the lock and unmarks the line")
        give_up, RB._give_up = RB._give_up, (lambda *a, **k: False)
        try:
            raises(RB.take, B, holder="session B")
        finally:
            RB._give_up = give_up
        check(RL.read_remote_lock(A)[1].get("holder") == "session B" and RB._local_json(B, RB.BATCH_FILE).get("forming") is True
              and "half-formed" in raises(RB.take, B, holder="session B")[1] and "half-formed" in raises(RB.done, B)[1],
              "if the lock could not be given back, the half-formed batch is on record")
        st, msg, _free = RB.poll_once(B, eB2["id"])
        check(st == "HALF_FORMED" and "abort" in msg and RB.wait(B, eB2["id"], wait_s=0, poll_s=0, quiet=True)[0] == "HALF_FORMED",
              "a session whose take was cut off is told to abort, not that it is waiting on its own release")
        stub = RB._local_json(B, RB.BATCH_FILE)
        RB._write_local_json(B, RB.BATCH_FILE, dict(stub, pid=os.getppid(), host=socket.gethostname()))  # a process that is alive
        st, msg, _free = RB.poll_once(B, eB2["id"])
        check(st == "WAITING" and "let it finish" in msg and "Do not abort" in msg and RB._pid_alive(os.getpid()) and not RB._pid_alive(0),
              "while the take that is forming the batch is still running, the session is told to let it finish, not to abort it")
        RB._write_local_json(B, RB.BATCH_FILE, stub)
        os.environ[LIVE] = "19.6.104"
        quiet(RB.abort, B)
        check(RL.read_remote_lock(A) == ("", {}) and not RB._local_json(B, RB.BATCH_FILE), "abort frees a lock left by a half-formed batch")
        quiet(RB.leave, B, eB2["id"])

        # 13e. a change built on top of another waiting change: both are in the batch, neither is "already released"
        sha_t = feature(appD, "wt/t", {"js/t.js": "t\n"})
        git(appE, "fetch", "-q", "origin")
        git(appE, "checkout", "-q", "-B", "wt/s", "origin/wt/t")
        put(appE / "js" / "s.js", "s\n")
        git(appE, "add", "-A")
        git(appE, "commit", "-q", "-m", "wt/s")
        git(appE, "push", "-q", "-f", "origin", "wt/s")
        tick()
        eS = quiet(RB.join, E, holder="session E", summary="S on top of T", app_branch="wt/s")
        tick()
        eT = quiet(RB.join, D, holder="session D", summary="T change", app_branch="wt/t")
        tick()
        bS = quiet(RB.take, E, holder="session E")
        t_now = entry(A, eT["id"])
        check([e["id"] for e in bS["entries"]] == [eS["id"], eT["id"]] and t_now.get("state") == "waiting"
              and (t_now.get("batch") or {}).get("lockId") == RL.read_remote_lock(A)[1].get("lockId") and RB.poll_once(D, eT["id"])[0] == "IN_BATCH",
              "a change whose commits came in with one built on top of it is in the batch, not marked shipped")
        bS2 = quiet(RB.drop, E, eS["id"], reason="verify_s failed", reset=True)
        check([e["id"] for e in bS2["entries"]] == [eT["id"]] and entry(A, eT["id"]).get("state") == "waiting" and is_ancestor(appE, sha_t)
              and (appE / "js" / "t.js").exists() and not (appE / "js" / "s.js").exists(),
              "dropping the change on top keeps the one underneath in the batch on its own")
        put(E / "app" / "js" / "s.js", "s\n")  # sync_app.py output of the batch about to be given up
        quiet(RB.abort, E)
        check(not (E / "app" / "js" / "s.js").exists() and entry(A, eT["id"]).get("state") == "waiting" and not entry(A, eT["id"]).get("batch"),
              "abort clears what sync_app.py copied into isabi/app and puts the change back in line")
        tick()
        eS2 = quiet(RB.join, E, holder="session E", summary="S on top of T", app_branch="wt/s")
        tick()
        bT = quiet(RB.take, E, holder="session E")
        bT2 = quiet(RB.drop, E, eT["id"], reason="verify_t failed", reset=True)
        s2_now = entry(A, eS2["id"])
        check([e["id"] for e in bT["entries"]] == [eT["id"], eS2["id"]] and bT2["entries"] == [] and s2_now.get("state") == "left_out"
              and "built on top of" in s2_now.get("note", "") and "verify_t failed" in s2_now.get("note", "")
              and RL.read_remote_lock(A) == ("", {}) and not RB._local_json(E, RB.BATCH_FILE) and not is_ancestor(appE, sha_t),
              "dropping the change underneath also leaves out the one built on it: the dropped code cannot ship through it")
        quiet(RB.leave, E, eS2["id"])
        quiet(RB.leave, D, eT["id"])

        # 13e2. rule 1 across both repos: T (app + site) is left out for its site half; S is built on T's app half
        sha_t2 = feature(appD, "wt/t2", {"js/t2.js": "t2\n"})
        feature(D, "wt/t2-site", {"functions/api.js": "a\nb T2\nc A2\n"})
        git(appE, "fetch", "-q", "origin")
        git(appE, "checkout", "-q", "-B", "wt/s3", "origin/wt/t2")
        put(appE / "js" / "s3.js", "s3\n")
        git(appE, "add", "-A")
        git(appE, "commit", "-q", "-m", "wt/s3")
        git(appE, "push", "-q", "-f", "origin", "wt/s3")
        feature(C, "wt/u", {"functions/api.js": "a\nb U\nc A2\n"})
        tick()
        eS3 = quiet(RB.join, E, holder="session E", summary="S3 on top of T2", app_branch="wt/s3")
        tick()
        eU = quiet(RB.join, C, holder="session C", summary="U edge change", site_branch="wt/u")
        tick()
        eT2 = quiet(RB.join, D, holder="session D", summary="T2 change", app_branch="wt/t2", site_branch="wt/t2-site")
        tick()
        bU = quiet(RB.take, E, holder="session E")
        check([e["id"] for e in bU["entries"]] == [eU["id"]] and {x["id"] for x in bU["left_out"]} == {eT2["id"], eS3["id"]}
              and bU["shell"] == "" and entry(A, eT2["id"]).get("state") == "left_out"
              and "built on top of" in entry(A, eS3["id"]).get("note", ""),
              "a change left out for one repo takes the change built on its other half out with it")
        check(not is_ancestor(appE, sha_t2) and not (appE / "js" / "t2.js").exists() and not (appE / "js" / "s3.js").exists()
              and text(E / "functions" / "api.js") == "a\nb U\nc A2\n",
              "no half of the left-out change is in the batch; the unrelated change still ships")
        quiet(RB.abort, E)
        for sess, ent in ((E, eS3), (C, eU), (D, eT2)):
            quiet(RB.leave, sess, ent["id"])

        # 13e3. a change built on BOTH halves of another: dropping the lower one takes the upper one out, no crash
        sha_t4 = feature(appD, "wt/t4", {"js/t4.js": "t4\n"})
        sha_t4s = feature(D, "wt/t4-site", {"functions/t4.js": "t4\n"})
        stacked(appE, "wt/s4", "wt/t4", {"js/s4.js": "s4\n"})
        stacked(E, "wt/s4-site", "wt/t4-site", {"functions/s4.js": "s4\n"})
        tick()
        eT4 = quiet(RB.join, D, holder="session D", summary="T4 change", app_branch="wt/t4", site_branch="wt/t4-site")
        tick()
        eS4 = quiet(RB.join, E, holder="session E", summary="S4 on both halves of T4", app_branch="wt/s4", site_branch="wt/s4-site")
        tick()
        b4 = quiet(RB.take, E, holder="session E")
        b4b = quiet(RB.drop, E, eT4["id"], reason="verify_t4 failed", reset=True)
        s4_now = entry(A, eS4["id"])
        check([e["id"] for e in b4["entries"]] == [eT4["id"], eS4["id"]] and b4b["entries"] == [] and s4_now.get("state") == "left_out"
              and "built on top of" in s4_now.get("note", "") and RL.read_remote_lock(A) == ("", {}) and not RB._local_json(E, RB.BATCH_FILE)
              and not is_ancestor(appE, sha_t4) and not is_ancestor(E, sha_t4s),
              "dropping a change takes out the one built on both of its halves; neither repo keeps the dropped commits")

        # 13e4. the same in a LATER batch: a change built on one that was dropped earlier does not carry it live
        stacked(appE, "wt/s5", "wt/t4", {"js/s5.js": "s5\n"})
        tick()
        eS5 = quiet(RB.join, E, holder="session E", summary="S5 on the dropped T4", app_branch="wt/s5")
        tick()
        b5 = quiet(RB.take, E, holder="session E")
        s5_now = entry(A, eS5["id"])
        check(b5["entries"] == [] and s5_now.get("state") == "left_out" and "built on top of" in s5_now.get("note", "")
              and eT4["id"] in s5_now.get("note", "") and "verify_t4 failed" in s5_now.get("note", "")
              and RL.read_remote_lock(A) == ("", {}) and not is_ancestor(appE, sha_t4),
              "a change built on one dropped in an earlier batch is left out, with that batch's reason")
        kind, msg = raises(RB.leave, E, eT4["id"])
        check(kind == "BatchError" and "did not join" in msg and "verify_t4 failed" in msg and entry(A, eT4["id"]).get("state") == "left_out",
              "another session cannot clear a left-out entry to get its own change through")
        quiet(RB.leave, D, eT4["id"])
        tick()
        eS5b = quiet(RB.join, E, holder="session E", summary="S5 with the fix", app_branch="wt/s5")
        tick()
        b5b = quiet(RB.take, E, holder="session E")
        check([e["id"] for e in b5b["entries"]] == [eS5b["id"]] and is_ancestor(appE, sha_t4),
              "once the old left-out entry is cleared, the branch that holds its commits can ship")
        quiet(RB.abort, E)
        for sess, ent in ((E, eS5b), (E, eS4)):
            quiet(RB.leave, sess, ent["id"])

        # 13e5. a quiet pushed waiting entry stays eligible in line (and keeps its owner guard); only a left-out parent blocks children
        sha_t6 = feature(appD, "wt/t6", {"js/t6.js": "t6\n"})
        tick()
        eT6 = quiet(RB.join, D, holder="session D", summary="T6, session gone quiet", app_branch="wt/t6")
        tick(4 * 3600)
        stacked(appE, "wt/s6", "wt/t6", {"js/s6.js": "s6\n"})
        tick()
        eS6 = quiet(RB.join, E, holder="session E", summary="S6 on the quiet T6", app_branch="wt/s6")
        tick()
        check(not RB._is_stale(entry(A, eT6["id"])) and line_ids(A, "waiting") == [eT6["id"], eS6["id"]],
              "a pushed waiting entry past 3 h stays eligible in line")
        check("did not join" in raises(RB.leave, E, eT6["id"])[1] and entry(A, eT6["id"]).get("state") == "waiting",
              "another session still cannot clear a quiet waiting change's entry")
        check("belongs to session D" in raises(RB.join, E, holder="session E", summary="x", app_branch="wt/t6")[1],
              "nor join the quiet waiting change's branch itself to take its entry over")
        RB._set_fields(A, eT6["id"], {"state": "left_out", "leftOutBy": "session X", "note": "left out conflict"})
        b6 = quiet(RB.take, E, holder="session E")
        s6_now = entry(A, eS6["id"])
        check(b6["entries"] == [] and s6_now.get("state") == "left_out" and "built on top of" in s6_now.get("note", "")
              and RL.read_remote_lock(A) == ("", {}) and not is_ancestor(appE, sha_t6),
              "a left-out change still blocks a change built on top of it")
        quiet(RB.leave, E, eS6["id"])
        quiet(RB.leave, D, eT6["id"])

        # 13e6. a member of the batch that goes quiet while the gates run stays eligible: a drop keeps the rest
        feature(appD, "wt/p7", {"js/p7.js": "p7\n"})
        tick()
        eP7 = quiet(RB.join, D, holder="session D", summary="P7 change", app_branch="wt/p7")
        tick(2 * 3600 + 50 * 60)
        feature(appC, "wt/q7", {"js/q7.js": "q7\n"})
        feature(appE, "wt/r7", {"js/r7.js": "r7\n"})
        tick()
        eQ7 = quiet(RB.join, C, holder="session C", summary="Q7 change", app_branch="wt/q7")
        tick()
        eR7 = quiet(RB.join, E, holder="session E", summary="R7 change", app_branch="wt/r7")
        tick()
        b7 = quiet(RB.take, E, holder="session E")
        tick(20 * 60)  # the gates run; P7's session has now been quiet for over three hours
        b7b = quiet(RB.drop, E, eQ7["id"], reason="verify_q7 failed", reset=True)
        p7_now = entry(A, eP7["id"])
        check([e["id"] for e in b7["entries"]] == [eP7["id"], eQ7["id"], eR7["id"]] and not RB._is_stale(p7_now)
              and [e["id"] for e in b7b["entries"]] == [eP7["id"], eR7["id"]] and p7_now.get("state") == "waiting"
              and RL.read_remote_lock(A)[1].get("holder") == "session E" and (appE / "js" / "p7.js").exists() and not (appE / "js" / "q7.js").exists(),
              "rule 2 holds when a member's session went quiet during the gates: the drop keeps the others and the lock")
        quiet(RB.abort, E)
        for sess, ent in ((D, eP7), (C, eQ7), (E, eR7)):
            quiet(RB.leave, sess, ent["id"])

        # 13f. a leader pushed isabi-app main, never deployed, and stopped: not SHIPPED; the next batch takes it live
        feature(appA, "wt/m2", {"js/m2.js": "m2\n"})
        tick()
        st, _msg, bM = RB.ship(A, holder="session A", summary="M2 change", app_branch="wt/m2", wait_s=0, poll_s=0, quiet=True)
        eM = bM["entries"][0]
        git(appA, "push", "-q", "origin", "HEAD:main")  # isabi-app main only: no deploy, isabi main not pushed
        tick(2 * 3600)
        check(st == "LEADER" and bM["shell"] == "19.6.105" and RB.poll_once(C, eM["id"], known=eM)[0] == "TURN",
              "a change on isabi-app main that never went live is not reported SHIPPED; it is still in line")
        bM2 = quiet(RB.take, B, holder="session B")
        check([e["id"] for e in bM2["entries"]] == [eM["id"]] and bM2["shell"] == "19.6.106" and entry(A, eM["id"]).get("state") == "waiting"
              and any("no sign it went live" in n for n in bM2["notes"]),
              "the next leader keeps it in the batch under a new version instead of marking it shipped")
        release_as_leader(B)
        tick()
        quiet(RB.done, B)
        check(entry(A, eM["id"]).get("shippedVersion") == "19.6.106" and RB.poll_once(C, eM["id"])[0] == "SHIPPED" and RL.read_remote_lock(A) == ("", {}),
              "it is shipped once that batch is live")

        # 13g. the same for an isabi-only change: being on main is not proof of a deploy
        feature(A, "wt/so", {"functions/so.js": "so\n"})
        tick()
        st, _msg, bSO = RB.ship(A, holder="session A", summary="edge change", site_branch="wt/so", wait_s=0, poll_s=0, quiet=True)
        eSO = bSO["entries"][0]
        git(A, "push", "-q", "origin", "HEAD:main")  # pushed, no deploy recorded
        tick(2 * 3600)
        check(st == "LEADER" and RB.poll_once(C, eSO["id"], known=eSO)[0] == "TURN" and RB._live_evidence(C, eSO, [])[0] is False,
              "an isabi-only change on main with no deploy on record is not reported SHIPPED")
        bSO2 = quiet(RB.take, B, holder="session B")
        release_as_leader(B)
        tick()
        quiet(RB.done, B)
        git(C, "fetch", "-q", "origin")
        check([e["id"] for e in bSO2["entries"]] == [eSO["id"]] and bSO2["shell"] == "" and RB.poll_once(C, eSO["id"])[0] == "SHIPPED"
              and RB._live_evidence(C, eSO, [{"sha": git(B, "rev-parse", "HEAD")}])[0] is True,
              "the next leader deploys it; a recorded deploy that contains the change is the evidence")
        so_now = entry(A, eSO["id"])
        check(RB.wait(A, eSO["id"], wait_s=0, poll_s=0, known=eSO, quiet=True)[0] == "SHIPPED"
              and so_now.get("state") == "shipped" and not so_now.get("shippedVersion") and not so_now.get("speedCheck")
              and entry(B, eSO["id"]).get("state") == "shipped",
              "a change with no shell number carries no speed mark (no change does since 2026-12-18), and its session "
              "hearing SHIPPED still leaves its entry in the line: it is the only record THEO's Live for that session can read")

        # 13g2. status labels a quiet entry whose change is already on main and live; it only reads, never clears
        feature(appC, "wt/sl", {"js/sl.js": "sl\n"})
        tick()
        eSL = quiet(RB.join, C, holder="session C", summary="SL, pushed by hand", app_branch="wt/sl")
        feature(appD, "wt/sq", {"js/sq.js": "sq\n"})
        tick()
        eSQ = quiet(RB.join, D, holder="session D", summary="SQ, not on main", app_branch="wt/sq")
        git(appC, "push", "-q", "origin", "wt/sl:main")  # its session pushed isabi-app main itself (live serves it), then went quiet
        fresh = RB.status(A)
        for quiet_one in (eSL, eSQ):  # last seen four hours ago (the clock stays put: 13i counts hours from the releases above)
            RB._set_fields(A, quiet_one["id"], {"seenAt": RL._iso(RL._now() - dt.timedelta(hours=4))})
        st_sl = RB.status(A)
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            RB._print_status(st_sl)
        rows = {ln.split("]")[0].split("[")[-1]: ln for ln in buf.getvalue().splitlines() if "[" in ln}
        check(eSL["id"] not in fresh["alreadyLive"] and list(st_sl["alreadyLive"]) == [eSL["id"]] and st_sl["alreadyLive"][eSL["id"]]
              and "ALREADY LIVE" in rows.get(eSL["id"], "") and "STALE:" not in rows.get(eSQ["id"], "")
              and ": waiting" in rows.get(eSQ["id"], "")
              and entry(A, eSL["id"]).get("state") == "waiting" and line_ids(A, "waiting") == [eSL["id"], eSQ["id"]],
              "status labels a quiet entry already on main and live as ALREADY LIVE, keeps unshipped one waiting (not STALE), changes nothing")
        live_was = os.environ[LIVE]
        os.environ[LIVE] = "19.6.100"
        behind = RB.status(A)["alreadyLive"]
        os.environ[LIVE] = "unreadable"
        unreadable = RB.status(A)["alreadyLive"]
        os.environ[LIVE] = live_was
        check(behind == {} and unreadable == {}, "on main is not live: no label while live serves an older version or cannot be read")
        quiet(RB.leave, C, eSL["id"])
        quiet(RB.leave, D, eSQ["id"])

        # 13h. two takes at once in one worktree: only one builds the batch, and the other does not give the lock away
        feature(appB, "wt/g1", {"js/g1.js": "g1\n"})
        tick()
        eG = quiet(RB.join, B, holder="session B", summary="G1 change", app_branch="wt/g1")
        real_acquire = RL.acquire

        def racing_acquire(cwd, **kw):  # the other run took the same (re-entrant) lock and wrote its batch file first
            info = real_acquire(cwd, **kw)
            RB._write_local_json(cwd, RB.BATCH_FILE, {"lockId": info["lockId"], "branch": "release/batch-other", "forming": True, "entries": []})
            return info

        RL.acquire = racing_acquire
        try:
            kind, msg = raises(RB.take, B, holder="session B")
        finally:
            RL.acquire = real_acquire
        check(kind == "BatchError" and "already forming a batch" in msg and RL.read_remote_lock(A)[1].get("holder") == "session B"
              and RB._local_json(B, RB.BATCH_FILE).get("branch") == "release/batch-other" and git(appB, "branch", "--show-current") == "wt/g1",
              "a second take in the same worktree stops without building a batch or touching the first one's lock and record")
        quiet(RB.abort, B)
        fake_clock = [0.0]

        def fake_mono() -> float:  # every look at the clock is 100 seconds later: the wait has used up the command
            fake_clock[0] += 100.0
            return fake_clock[0]

        real_mono, RB._mono = RB._mono, fake_mono
        try:
            st, msg, _b = RB.ship(B, holder="session B", summary="G1 change", app_branch="wt/g1", wait_s=540, poll_s=0, quiet=True)
        finally:
            RB._mono = real_mono
        check(st == "TURN" and "Too little" in msg and RL.read_remote_lock(A) == ("", {}) and not RB._local_json(B, RB.BATCH_FILE),
              "at the end of a long wait ship hands the turn back instead of starting a batch it may not finish")
        quiet(RB.leave, B, eG["id"])

        # 13i. the line is kept short: each kind of entry is cleared by its own clock, and only when it is old enough
        def garbage(name: str) -> None:
            blob_ = subprocess.run(["git", "hash-object", "-w", "--stdin"], cwd=str(A), input=b"not json", capture_output=True, check=True).stdout.decode().strip()
            tree_ = subprocess.run(["git", "mktree"], cwd=str(A), input=f"100644 blob {blob_}\tENTRY.json\n".encode(), capture_output=True, check=True).stdout.decode().strip()
            git(A, "push", "-q", "origin", f"{git(A, 'commit-tree', tree_, '-m', 'bad')}:{RB.QUEUE_NS}/{name}")

        feature(appD, "wt/p1", {"js/p1.js": "p1\n"})
        feature(appE, "wt/q1", {"js/q1.js": "q1\n"})
        feature(appC, "wt/r1", {"js/r1.js": "r1\n"})
        tick()
        eP = quiet(RB.join, D, holder="session D", summary="P1 waiting", app_branch="wt/p1")["id"]
        eQ = quiet(RB.join, E, holder="session E", summary="Q1 left out", app_branch="wt/q1")["id"]
        eR = quiet(RB.join, C, holder="session C", summary="R1 in a batch", app_branch="wt/r1")["id"]
        RB._set_fields(A, eQ, {"state": "left_out", "leftOutAt": RL._iso(RL._now()), "leftOutBy": "t", "note": "n"})
        RB._set_fields(A, eR, {"batch": {"lockId": "LOCKX", "holder": "t", "version": "1"}})
        bad_old, bad_new = "20000101T000000Z-bad00001", f"{RL._now().strftime('%Y%m%dT%H%M%SZ')}-bad00002"
        garbage(bad_old)
        garbage(bad_new)
        old_left, shipped_recent, shipped_older = ids_c[0], eSO["id"], eM["id"]
        before = set(line_ids(A))
        tick(23 * 3600)
        RB._prune(A, "LOCKX")
        ids = set(line_ids(A))
        check({shipped_recent, shipped_older, old_left, bad_old, bad_new, eP, eQ, eR} <= before and shipped_recent in ids and shipped_older not in ids
              and bad_old not in ids and bad_new in ids and {eP, eQ, eR, old_left} <= ids,
              "a shipped entry is kept for 23 hours and cleared after 24; an unreadable one from years ago is cleared")
        tick(2 * 3600)
        RB._prune(A, "LOCKX")
        ids = set(line_ids(A))
        check(shipped_recent not in ids and {eP, eQ, eR, old_left, bad_new} <= ids, "after 25 hours the shipped entry is cleared and nothing else")
        tick(6 * 86400 - 2 * 3600 - 600)  # 23 h + 2 h + this = 6 days 23 hours less 10 minutes since they joined
        RB._prune(A, "LOCKX")
        ids = set(line_ids(A))
        check({eP, eQ, eR, bad_new} <= ids and old_left not in ids,
              "six days and 23 hours on, waiting, left-out and unreadable entries are all kept (the one left out earlier is past its week)")
        tick(3600 + 1200)  # 7 days and 10 minutes since they joined
        RB._prune(A, "LOCKX")
        ids = set(line_ids(A))
        check(eP not in ids and eQ not in ids and bad_new not in ids and eR in ids,
              "after a week they are cleared, except the entry in the batch being released")
        RB._prune(A)
        check(eR not in line_ids(A), "that entry goes too once no release holds it")

        # 14. an entry that cannot be read never ships and never blocks
        blob = subprocess.run(["git", "hash-object", "-w", "--stdin"], cwd=str(A), input=b"not json", capture_output=True, check=True).stdout.decode().strip()
        tree = subprocess.run(["git", "mktree"], cwd=str(A), input=f"100644 blob {blob}\tENTRY.json\n".encode(), capture_output=True, check=True).stdout.decode().strip()
        bad = git(A, "commit-tree", tree, "-m", "bad")
        git(A, "push", "-q", "origin", f"{bad}:{RB.QUEUE_NS}/20000101T000000Z-bad00000")
        check([e.get("state") for e in RB.read_line(B) if e["id"].endswith("bad00000")] == ["unreadable"]
              and quiet(RB.take, B, holder="session B")["entries"] == [] and RL.read_remote_lock(B) == ("", {}),
              "an unreadable entry is listed, not shipped, and does not hold the line up")
        git(A, "push", "-q", "origin", f":{RB.QUEUE_NS}/20000101T000000Z-bad00000")

        # 14b. a dropped connection is waited out, never a reason to give up a place in line (2026-11-18 outage)
        reset = "fatal: unable to access 'https://github.com/x/isabi.git/': Recv failure: Connection was reset"
        real_git, real_sleep, real_poll, real_touch = RL._git, RB._sleep, RB.poll_once, RB._touch
        slept: list[float] = []
        fails = [0]

        def flaky_git(args, cwd, **kw):
            if args[:1] == ["fetch"] and any(str(a).startswith(f"+{RB.QUEUE_NS}/") for a in args) and fails[0] > 0:
                fails[0] -= 1
                return subprocess.CompletedProcess(["git", *args], 128, "", fails_text[0])
            return real_git(args, cwd, **kw)

        fails_text = [reset]
        RL._git, RB._sleep = flaky_git, slept.append
        try:
            fails[0] = 2
            line_ok = isinstance(RB.read_line(B), list)
            check(line_ok and slept == list(RB.NET_RETRY_S) and fails[0] == 0,
                  "reading the line retries a connection reset (after 5 s, then 15 s) and succeeds")
            slept.clear()
            fails[0] = 3
            kind, msg = raises(RB.read_line, B)
            check(kind == "BatchError" and "Connection was reset" in msg and len(slept) == len(RB.NET_RETRY_S),
                  "three failed reads in a row give up with the network error named")
            slept.clear()
            fails[0], fails_text[0] = 1, "fatal: repository 'https://github.com/x/nope.git/' not found"
            kind, msg = raises(RB.read_line, B)
            check(kind == "BatchError" and "not found" in msg and slept == [], "a failure that is not the network is reported at once, without retrying")
            fails[0] = 0
            slept.clear()
            orig_sub_run = RB.subprocess.run
            ls_fails = [2]

            def flaky_ls_run(cmd, *a, **kw):
                if len(cmd) >= 2 and cmd[1] == "ls-remote" and "wt/net-retry" in " ".join(cmd):
                    if ls_fails[0] > 0:
                        ls_fails[0] -= 1
                        return subprocess.CompletedProcess(cmd, 128, b"", reset.encode("utf-8"))
                    return subprocess.CompletedProcess(cmd, 0, f"{sha_a}\trefs/heads/wt/a\n".encode("utf-8"), b"")
                if len(cmd) >= 2 and cmd[1] == "fetch" and "wt/net-retry" in " ".join(cmd):
                    return subprocess.CompletedProcess(cmd, 0, b"", b"")
                return orig_sub_run(cmd, *a, **kw)

            RB.subprocess.run = flaky_ls_run
            try:
                got_sha = RB._remote_branch(appA, "wt/net-retry", "isabi-app")
                check(got_sha == sha_a and ls_fails[0] == 0 and slept == list(RB.NET_RETRY_S),
                      "_remote_branch retries transient ls-remote connection resets before succeeding")
                slept.clear()
                kind, msg = raises(RB._remote_branch, appA, "wt/nope", "isabi-app")
                check(kind == "BatchError" and "is not on origin" in msg and slept == [],
                      "_remote_branch still reports genuinely missing branch immediately without retrying")
            finally:
                RB.subprocess.run = orig_sub_run
                slept.clear()
            polls = [0]

            def offline_then_left_out(cwd, entry_id, **kw):
                polls[0] += 1
                if polls[0] <= 2:
                    raise RB.BatchError(f"cannot read the release line from origin ({reset})")
                return "LEFT_OUT", "left out (test)", False

            RB.poll_once, RB._touch = offline_then_left_out, (lambda cwd, entry_id: None)
            st, msg = RB.wait(B, "20990101T000000Z-test0001", wait_s=600, poll_s=7, quiet=True)
            check(st == "LEFT_OUT" and polls[0] == 3 and slept == [7, 7], "a session waiting in line keeps waiting while GitHub cannot be reached")
            slept.clear()
            RB.poll_once = lambda cwd, entry_id, **kw: (_ for _ in ()).throw(RB.BatchError(f"cannot read ({reset})"))
            st, msg = RB.wait(B, "20990101T000000Z-test0001", wait_s=0, poll_s=7, quiet=True)
            check(st == "WAITING" and "place in line is kept" in msg and "wait --id 20990101T000000Z-test0001" in msg,
                  "still offline when the wait runs out: WAITING, naming the wait command (ship re-joins first and does not wait out an outage)")
            # head start: free, then offline, then free again: the free time counts again from the reconnect
            seen_free: list[float] = []
            seq = iter(["free", "offline", "free", "free", "free"])
            fake_t = [0.0]

            def step_mono() -> float:
                fake_t[0] += 10.0
                return fake_t[0]

            def head_start_poll(cwd, entry_id, *, known=None, free_for_s=0.0):
                if next(seq) == "offline":
                    raise RL.LockError(f"cannot read the release lock from origin ({reset}); refusing to deploy")
                seen_free.append(free_for_s)
                return ("TURN", "turn", True) if len(seen_free) == 4 else ("WAITING", "second in line", True)

            real_mono2, RB._mono = RB._mono, step_mono
            RB.poll_once = head_start_poll
            try:
                st, msg = RB.wait(B, "20990101T000000Z-test0001", wait_s=600, poll_s=0, quiet=True)
            finally:
                RB._mono = real_mono2
            check(st == "TURN" and seen_free[0] == 0.0 and seen_free[1] == 0.0 and seen_free[2] > 0.0,
                  "an outage restarts the head-start clock: free time counts only from the reconnect")
            RB.poll_once = lambda cwd, entry_id, **kw: (_ for _ in ()).throw(RB.BatchError("the entry belongs to another worktree"))
            kind, msg = raises(RB.wait, B, "20990101T000000Z-test0001", wait_s=600, poll_s=7, quiet=True)
            check(kind == "BatchError" and "another worktree" in msg, "an error that is not the network still stops the wait")
            race = ("cannot read the release lock from origin (error: cannot lock ref 'refs/isabi-release-lock/seen': "
                    "is at 0b1a222 but expected bae52c1); refusing to deploy without knowing who holds it")
            check(RB._is_net_error(race)
                  and RB._is_net_error("git fetch --no-tags --quiet did not finish (TimeoutExpired)")
                  and RB._is_net_error("schannel: failed to receive handshake, SSL/TLS connection failed")
                  and not RB._is_net_error("error: cannot lock ref 'refs/isabi-release-queue/x': Unable to create "
                                           "'C:/r/.git/refs/isabi-release-queue/x.lock': File exists.")
                  and not RB._is_net_error("fatal: Unable to create 'C:/r/.git/packed-refs.lock': File exists.")
                  and not RB._is_net_error("git fetch --no-tags --quiet did not finish (FileNotFoundError)")
                  and not RB._is_net_error("schannel: SEC_E_UNTRUSTED_ROOT (0x80090325) - The certificate chain was issued by an untrusted authority.")
                  and not RB._is_net_error("schannel: next InitializeSecurityContext failed: CRYPT_E_NO_REVOCATION_CHECK")
                  and not RB._is_net_error("fatal: Authentication failed for 'https://github.com/x/isabi.git/'")
                  and not RB._is_net_error("fatal: repository 'https://github.com/x/nope.git/' not found"),
                  "a passing race on a local ref, a git timeout and a dropped TLS handshake are waited out; a lock file left "
                  "behind, a missing folder, an intercepted certificate, auth and a missing repository are reported")
            # the real read of the lock (a plain LockError from release_lock.py, not a BatchError) is waited out too
            RB.poll_once, RB._touch = real_poll, real_touch
            feature(appB, "wt/net1", {"js/net1.js": "net1\n"})
            tick()
            eN = quiet(RB.join, B, holder="session B", summary="net change", app_branch="wt/net1")
            lock_fails = [2]

            def flaky_lock_git(args, cwd, **kw):
                if args[:1] == ["fetch"] and any(str(a).startswith(f"+{RL.LOCK_REF}:") for a in args) and lock_fails[0] > 0:
                    lock_fails[0] -= 1
                    return subprocess.CompletedProcess(["git", *args], 128, "", "fatal: unable to access 'https://github.com/x/isabi.git/': "
                                                       "Failed to connect to github.com port 443 after 21049 ms: Could not connect to server")
                return real_git(args, cwd, **kw)

            RL._git = flaky_lock_git
            slept.clear()
            st, msg = RB.wait(B, eN["id"], wait_s=0, poll_s=3, known=eN, quiet=True)
            check(st == "WAITING" and lock_fails[0] == 1 and "wait --id" in msg and "21049" not in msg,
                  "the release lock unreadable on the real path: WAITING with the wait command, not exit 2")
            jump = [0.0]

            def jump_mono() -> float:  # 250 s per look at the clock: the 600 s wait ends after a few polls, whatever the line holds
                jump[0] += 250.0
                return jump[0]

            real_mono3, RB._mono = RB._mono, jump_mono
            try:
                st, msg = RB.wait(B, eN["id"], wait_s=600, poll_s=3, known=eN, quiet=True)
            finally:
                RB._mono = real_mono3
            check(lock_fails[0] == 0 and st in ("TURN", "WAITING", "IN_BATCH") and slept[:1] == [3] and "cannot be reached" not in msg,
                  "once the lock can be read again the wait carries on where it was")
            RL._git = real_git
            quiet(RB.leave, B, eN["id"])
        finally:
            RL._git, RB._sleep, RB.poll_once, RB._touch = real_git, real_sleep, real_poll, real_touch

        # 15. versions
        check(RB.next_version("fix", "19.6.9", "19.6.10", "") == "19.6.11" and RB.next_version("patch", "19.6.99") == "19.6.100",
              "the next version counts numerically")
        check(RB.next_version("feat", "19.6.530", "19.6.529") == "19.7.0" and RB.next_version("breaking", "19.6.530") == "20.0.0"
              and RB.next_version("minor", "19.7.4") == "19.8.0" and RB.next_version("major", "20.3.9") == "21.0.0"
              and "unknown change kind" in raises(RB.next_version, "huge", "19.6.1")[1],
              "a feat moves the middle number and a breaking change the left one; the numbers to their right go back to 0")
        check("is not above" in raises(RB.batch_version, A, appA, "19.6.50")[1] and RB.batch_version(A, appA, "v19.6.200") == "19.6.200",
              "a version asked for must be above live and both mains")
        os.environ[LIVE] = "unreadable"
        check("cannot read the live shell version" in raises(RB.batch_version, A, appA)[1], "no version is chosen when live cannot be read")
        os.environ[LIVE] = "19.6.250"
        check(RB.batch_version(A, appA) == "19.6.251", "a live shell ahead of main sets the floor")
        check(RB.batch_version(A, appA, level="feat") == "19.6.251" and RB._levels_on(A) == (False, f"{RB.LEVELS_FILE} on origin/main"),
              "version levels are off until the owner's switch is on origin/main: a feat still moves the last place")
        os.environ[RB.LEVELS_ENV] = "on"
        try:
            check(RB.batch_version(A, appA, level="fix") == "19.6.251" and RB.batch_version(A, appA, level="feat") == "19.7.0"
                  and RB.batch_version(A, appA, level="breaking") == "20.0.0",
                  "levels: fix = 19.6.251, feat = 19.7.0, breaking = 20.0.0 above the floor 19.6.250")
            low_k, low_m = raises(RB.batch_version, A, appA, "19.6.251", level="feat")
            check(low_k == "BatchError" and "lower than these changes need" in low_m and "19.7.0" in low_m
                  and RB.batch_version(A, appA, "19.7.3", level="feat") == "19.7.3"
                  and "lower than" in raises(RB.batch_version, A, appA, "19.9.0", level="breaking")[1],
                  "--version lower than the level the changes need is refused (a feat never ships as 19.6.251); at or above it is kept")
        finally:
            os.environ.pop(RB.LEVELS_ENV, None)
        check(RB.restamp(SW.encode(), "19.6.100") == SW.encode() and RB.restamp(INDEX.encode(), "20.0.1").count(b"20.0.1") == 3,
              "restamping to the same version changes nothing; every stamp follows a new one")

        initial = b'<span data-product-build="initial">v3.0.0</span>'
        first = RB._product_label(initial, "19.7.0", "19.7.1")
        fix = RB._product_label(first, "19.7.1", "19.7.2")
        feat = RB._product_label(fix, "19.7.2", "19.8.0")
        major = RB._product_label(feat, "19.8.0", "20.0.0")
        check(first == b'<span data-product-build="19.7.1">v3.0.0</span>' and b'>v3.0.1<' in fix
              and b'>v3.1.0<' in feat and b'>v4.0.0<' in major, "product follows batch impact independently of shell")
        check(RB.RS.restamp_bytes(fix) == RB.RS.restamp_bytes(major) and RB.restamp(fix, "20.0.0") == fix,
              "scope ignores label changes and branch normalization never bumps product")
        check(raises(RB._product_label, first, "19.7.2", "19.7.3")[0] == "BatchError", "reject stale label binding")

        # 16. wiring
        check(exits(RB.main, ["ship"]) == 2 and exits(RB.main, ["drop", "x"]) == 2, "the CLI rejects missing arguments (exit 2)")
        info = quiet(RL.acquire, A, holder="session A")
        info2 = quiet(RL.renew, A, extra={"version": "v1.2.3", "holder": "someone else", "lockId": "x", "deployed": ["x"], "expiresAt": "x"})
        check(info2.get("version") == "v1.2.3" and info2.get("holder") == "session A" and info2.get("lockId") == info.get("lockId")
              and info2.get("deployed") == [] and info2.get("expiresAt") != "x", "renew(extra=) describes the lock but cannot change who holds it")
        quiet(RL.release, A)
        wf = (BUILD.parent / ".github" / "workflows" / "deploy.yml").read_text(encoding="utf-8")
        check("python3 build/verify_release_batch.py" in wf, "the push-to-main workflow runs this gate")

        # 17. build/i18n_dict.json 3-way union-merge, js/i18n.js regeneration and fail-closed guards
        itmp = tmp / "i18n_suite"
        itmp.mkdir()
        for name in ("isabi.git", "isabi-app.git"):
            git(itmp, "init", "-q", "--bare", "-b", "main", str(itmp / name))
        iseed = session(itmp, "seed")
        iseed_app = iseed.parent / "isabi-app"
        i_compiler = (
            "import json, pathlib\n"
            "root = pathlib.Path(__file__).resolve().parent.parent\n"
            "d = json.loads((root / 'build' / 'i18n_dict.json').read_text(encoding='utf-8'))\n"
            "eng = (root / 'build' / 'i18n_engine.js').read_text(encoding='utf-8')\n"
            "out = '/* compiled */\\nconst DICT = ' + json.dumps(d, ensure_ascii=False, sort_keys=True) + ';\\n' + eng\n"
            "(root / 'js' / 'i18n.js').write_text(out, encoding='utf-8', newline='\\n')\n"
        )
        i_auditor = (
            "import json, pathlib, re, sys\n"
            "root = pathlib.Path(__file__).resolve().parent.parent\n"
            "d = json.loads((root / 'build' / 'i18n_dict.json').read_text(encoding='utf-8'))\n"
            "txt = (root / 'js' / 'app.js').read_text(encoding='utf-8')\n"
            "missing = [m for m in re.findall(r'<button>([^<]+)</button>', txt) if m not in d['ar'] or m not in d['fr']]\n"
            "if missing:\n"
            "    print('missing i18n:', missing, file=sys.stderr)\n"
            "    sys.exit(1)\n"
        )
        base_dict = {
            "ar": {"Base Key": "مفتاح أساسي"},
            "fr": {"Base Key": "Clé de base"},
            "noun_plurals": {"item": ["عناصر", "articles"]},
            "search_terms": {"base": ["أساسي", "base"]},
        }
        import json as _json
        for rel, body in (
            ("sw.js", SW),
            ("index.html", INDEX),
            ("manifest.json", MANIFEST),
            ("js/app.js", APP_JS),
            ("js/other.js", "other\n"),
            ("build/build_i18n.py", i_compiler),
            ("build/audit_i18n.py", i_auditor),
            ("build/i18n_engine.js", "const ENGINE = 1;\n"),
            ("build/i18n_dict.json", _json.dumps(base_dict, ensure_ascii=False, indent=2) + "\n"),
        ):
            put(iseed_app / rel, body)
        subprocess.run([sys.executable, str(iseed_app / "build" / "build_i18n.py")], cwd=str(iseed_app), check=True, stdin=subprocess.DEVNULL)
        for rel, body in (("app/sw.js", SW), ("functions/_lib/deployed_shell.js", "export const DEPLOYED_SHELL_VER = '19.6.100';\n"),
                          ("functions/api.js", API_JS)):
            put(iseed / rel, body)
        for repo in (iseed_app, iseed):
            git(repo, "add", "-A")
            git(repo, "commit", "-q", "-m", "seed")
            git(repo, "push", "-q", "origin", "HEAD:main")
        IA, IB, IC = (session(itmp, n) for n in ("IA", "IB", "IC"))
        iappA, iappB, iappC = (s.parent / "isabi-app" for s in (IA, IB, IC))
        os.environ[LIVE] = "19.6.100"

        def i18n_branch(repo: pathlib.Path, branch: str, extra_ar: dict, extra_fr: dict, *,
                        extra_pl: dict | None = None, extra_st: dict | None = None,
                        files: dict[str, str] | None = None, compile_out: bool = True) -> str:
            git(repo, "fetch", "-q", "origin")
            git(repo, "checkout", "-q", "-B", branch, "origin/main")
            d = _json.loads((repo / "build" / "i18n_dict.json").read_text(encoding="utf-8"))
            d["ar"].update(extra_ar)
            d["fr"].update(extra_fr)
            if extra_pl:
                d["noun_plurals"].update(extra_pl)
            if extra_st:
                d["search_terms"].update(extra_st)
            put(repo / "build" / "i18n_dict.json", _json.dumps(d, ensure_ascii=False, indent=2) + "\n")
            for rel, body in (files or {}).items():
                put(repo / rel, body)
            if compile_out:
                subprocess.run([sys.executable, str(repo / "build" / "build_i18n.py")], cwd=str(repo), check=True, stdin=subprocess.DEVNULL)
            git(repo, "add", "-A")
            git(repo, "commit", "-q", "-m", branch)
            git(repo, "push", "-q", "-f", "origin", branch)
            return git(repo, "rev-parse", "HEAD")

        # 17a. Three concurrent tail-append branches off the same origin/main all merge cleanly
        sha_i1 = i18n_branch(
            iappA, "wt/i1", {"Alpha Label": "ألفا"}, {"Alpha Label": "Alpha"},
            extra_pl={"alpha": ["ألفات", "alphas"]}, extra_st={"alpha": ["ألفا", "alpha"]},
            files={"js/app.js": APP_JS.replace("line1\n", "<button>Alpha Label</button>\n")},
        )
        sha_i2 = i18n_branch(
            iappB, "wt/i2", {"Beta Label": "بيتا"}, {"Beta Label": "Bêta"},
            extra_pl={"beta": ["بيتات", "bêtas"]}, extra_st={"beta": ["بيتا", "bêta"]},
            files={"js/app.js": APP_JS.replace("line6\n", "<button>Beta Label</button>\n")},
        )
        sha_i3 = i18n_branch(
            iappC, "wt/i3", {"Gamma Label": "غاما"}, {"Gamma Label": "Gamma"},
            extra_pl={"gamma": ["غامات", "gammas"]}, extra_st={"gamma": ["غاما", "gamma"]},
            files={"js/app.js": APP_JS.replace("line11\n", "<button>Gamma Label</button>\n")},
        )
        tick()
        eI1 = quiet(RB.join, IA, holder="sess I1", summary="I1 alpha", app_branch="wt/i1")
        tick()
        eI2 = quiet(RB.join, IB, holder="sess I2", summary="I2 beta", app_branch="wt/i2")
        tick()
        eI3 = quiet(RB.join, IC, holder="sess I3", summary="I3 gamma", app_branch="wt/i3")
        tick()
        bI = quiet(RB.take, IA, holder="sess I1")
        merged_d = _json.loads(text(iappA / "build" / "i18n_dict.json"))
        raw_i18n_bytes = (iappA / "js" / "i18n.js").read_bytes()
        compiled_i18n_txt = raw_i18n_bytes.decode("utf-8")
        check(
            [e["id"] for e in bI["entries"]] == [eI1["id"], eI2["id"], eI3["id"]]
            and not bI["left_out"]
            and b"\r\n" not in raw_i18n_bytes
            and all(k in merged_d["ar"] and k in merged_d["fr"] for k in ("Base Key", "Alpha Label", "Beta Label", "Gamma Label"))
            and all(k in merged_d["noun_plurals"] and k in merged_d["search_terms"] for k in ("alpha", "beta", "gamma"))
            and all(k in compiled_i18n_txt for k in ("Alpha Label", "Beta Label", "Gamma Label"))
            and sum("auto-merged build/i18n_dict.json" in n for n in bI["notes"]) == 2
            and all(is_ancestor(iappA, s) for s in (sha_i1, sha_i2, sha_i3)),
            "3 concurrent i18n tail-append branches union-merge into one batch with LF js/i18n.js and true git ancestry",
        )

        # 17b. Dropping the middle i18n branch rebuilds cleanly without its keys or code
        tick()
        bI_drop = quiet(RB.drop, IA, eI2["id"], reason="verify_i2 failed", reset=True)
        drop_d = _json.loads(text(iappA / "build" / "i18n_dict.json"))
        drop_js = text(iappA / "js" / "i18n.js")
        drop_app = text(iappA / "js" / "app.js")
        check(
            [e["id"] for e in bI_drop["entries"]] == [eI1["id"], eI3["id"]]
            and "Beta Label" not in drop_d["ar"] and "Beta Label" not in drop_js and "Beta Label" not in drop_app
            and all(k in drop_d["ar"] and k in drop_js for k in ("Alpha Label", "Gamma Label"))
            and is_ancestor(iappA, sha_i1) and is_ancestor(iappA, sha_i3) and not is_ancestor(iappA, sha_i2),
            "dropping middle i18n branch removes its dict keys, compiled js/i18n.js entry and app code cleanly",
        )
        quiet(RB.abort, IA)
        for sess, ent in ((IA, eI1), (IB, eI2), (IC, eI3)):
            quiet(RB.leave, sess, ent["id"])

        # 17c. Identical key additions from two branches merge cleanly
        i18n_branch(iappA, "wt/same1", {"Shared Phrase": "عبارة"}, {"Shared Phrase": "Phrase"}, files={"js/other.js": "other S1\n"})
        i18n_branch(iappB, "wt/same2", {"Shared Phrase": "عبارة"}, {"Shared Phrase": "Phrase"}, files={"js/app.js": APP_JS.replace("line2\n", "<button>Shared Phrase</button>\n")})
        tick()
        eS_1 = quiet(RB.join, IA, holder="sess S1", summary="Same 1", app_branch="wt/same1")
        tick()
        eS_2 = quiet(RB.join, IB, holder="sess S2", summary="Same 2", app_branch="wt/same2")
        tick()
        bSame = quiet(RB.take, IA, holder="sess S1")
        check(
            [e["id"] for e in bSame["entries"]] == [eS_1["id"], eS_2["id"]] and not bSame["left_out"]
            and _json.loads(text(iappA / "build" / "i18n_dict.json"))["ar"].get("Shared Phrase") == "عبارة",
            "two branches adding the same key with identical AR/FR values merge cleanly",
        )
        quiet(RB.abort, IA)
        for sess, ent in ((IA, eS_1), (IB, eS_2)):
            quiet(RB.leave, sess, ent["id"])

        # 17d-1. Newly added i18n key added concurrently with different values uses deterministic HEAD tie-breaker
        i18n_branch(iappA, "wt/conf_new1", {"Clash Key": "خيار ١"}, {"Clash Key": "Choix 1"}, files={"js/other.js": "new1\n"})
        i18n_branch(iappB, "wt/conf_new2", {"Clash Key": "خيار ٢"}, {"Clash Key": "Choix 1"}, files={"js/other.js": "other\n"})
        tick()
        eCN1 = quiet(RB.join, IA, holder="sess CN1", summary="Conf new 1", app_branch="wt/conf_new1")
        tick()
        eCN2 = quiet(RB.join, IB, holder="sess CN2", summary="Conf new 2", app_branch="wt/conf_new2")
        tick()
        bConfNew = quiet(RB.take, IA, holder="sess CN1")
        check(
            [e["id"] for e in bConfNew["entries"]] == [eCN1["id"], eCN2["id"]]
            and not bConfNew["left_out"]
            and _json.loads(text(iappA / "build" / "i18n_dict.json"))["ar"].get("Clash Key") == "خيار ١",
            "newly added key in both branches deterministically keeps HEAD translation",
        )
        quiet(RB.abort, IA)
        for sess, ent in ((IA, eCN1), (IB, eCN2)):
            quiet(RB.leave, sess, ent["id"])

        # 17d-2. Conflicting edits to an existing merge-base key still fail closed (second branch is LEFT_OUT)
        i18n_branch(iappA, "wt/conf1", {"Base Key": "أساس ١"}, {"Base Key": "Base 1"}, files={"js/other.js": "edit1\n"})
        i18n_branch(iappB, "wt/conf2", {"Base Key": "أساس ٢"}, {"Base Key": "Base 1"}, files={"js/other.js": "other\n"})
        tick()
        eC1 = quiet(RB.join, IA, holder="sess C1", summary="Conf 1", app_branch="wt/conf1")
        tick()
        eC2 = quiet(RB.join, IB, holder="sess C2", summary="Conf 2", app_branch="wt/conf2")
        tick()
        bConf = quiet(RB.take, IA, holder="sess C1")
        check(
            [e["id"] for e in bConf["entries"]] == [eC1["id"]]
            and [x["id"] for x in bConf["left_out"]] == [eC2["id"]]
            and "conflicting translation key(s)" in bConf["left_out"][0]["why"]
            and _json.loads(text(iappA / "build" / "i18n_dict.json"))["ar"].get("Base Key") == "أساس ١",
            "conflicting edits to existing merge-base key leave second branch out, naming conflict",
        )
        quiet(RB.abort, IA)
        for sess, ent in ((IA, eC1), (IB, eC2)):
            quiet(RB.leave, sess, ent["id"])

        # 17d-3. Edit-vs-delete of existing merge-base key AND empty/whitespace new key translation both fail closed
        git(iappB, "fetch", "-q", "origin")
        git(iappB, "checkout", "-q", "-B", "wt/del_base", "origin/main")
        d_del = _json.loads(text(iappB / "build" / "i18n_dict.json"))
        d_del["ar"].pop("Base Key", None)
        d_del["fr"].pop("Base Key", None)
        put(iappB / "build" / "i18n_dict.json", _json.dumps(d_del, ensure_ascii=False, indent=2) + "\n")
        subprocess.run([sys.executable, str(iappB / "build" / "build_i18n.py")], cwd=str(iappB), check=True, stdin=subprocess.DEVNULL)
        git(iappB, "add", "-A")
        git(iappB, "commit", "-q", "-m", "wt/del_base")
        git(iappB, "push", "-q", "-f", "origin", "wt/del_base")
        tick()
        eEd = quiet(RB.join, IA, holder="sess Ed", summary="Edit base", app_branch="wt/conf1")
        tick()
        eDl = quiet(RB.join, IB, holder="sess Dl", summary="Del base", app_branch="wt/del_base")
        tick()
        bEdDl = quiet(RB.take, IA, holder="sess Ed")
        check(
            [e["id"] for e in bEdDl["entries"]] == [eEd["id"]]
            and [x["id"] for x in bEdDl["left_out"]] == [eDl["id"]],
            "edit-vs-delete of existing merge-base key still fails closed and leaves delete branch out",
        )
        quiet(RB.abort, IA)
        for sess, ent in ((IA, eEd), (IB, eDl)):
            quiet(RB.leave, sess, ent["id"])

        i18n_branch(iappA, "wt/ws_new1", {"Empty New": "   "}, {"Empty New": "Vide 1"}, files={"js/other.js": "w1\n"})
        i18n_branch(iappB, "wt/ws_new2", {"Empty New": "غير فارغ"}, {"Empty New": "Vide 2"}, files={"js/other.js": "w2\n"})
        tick()
        eW1 = quiet(RB.join, IA, holder="sess W1", summary="WS new 1", app_branch="wt/ws_new1")
        tick()
        eW2 = quiet(RB.join, IB, holder="sess W2", summary="WS new 2", app_branch="wt/ws_new2")
        tick()
        bWs = quiet(RB.take, IA, holder="sess W1")
        check(
            [e["id"] for e in bWs["entries"]] == [eW1["id"]]
            and [x["id"] for x in bWs["left_out"]] == [eW2["id"]],
            "whitespace new key value does not trigger tie-breaker and still fails closed",
        )
        quiet(RB.abort, IA)
        for sess, ent in ((IA, eW1), (IB, eW2)):
            quiet(RB.leave, sess, ent["id"])

        # 17e. Uncompiled hand-edit in js/i18n.js fails closed even when first in line
        git(iappA, "fetch", "-q", "origin")
        git(iappA, "checkout", "-q", "-B", "wt/hand", "origin/main")
        put(iappA / "js" / "i18n.js", text(iappA / "js" / "i18n.js") + "// hand edit\n")
        git(iappA, "add", "-A")
        git(iappA, "commit", "-q", "-m", "wt/hand")
        git(iappA, "push", "-q", "-f", "origin", "wt/hand")
        tick()
        eHand = quiet(RB.join, IA, holder="sess Hand", summary="Hand edit", app_branch="wt/hand")
        tick()
        bHand = quiet(RB.take, IA, holder="sess Hand")
        check(
            bHand["entries"] == [] and [x["id"] for x in bHand["left_out"]] == [eHand["id"]]
            and "uncompiled edits" in bHand["left_out"][0]["why"],
            "uncompiled hand-edit in js/i18n.js is rejected even when first in line",
        )
        quiet(RB.leave, IA, eHand["id"])

        # 17f. audit_i18n.py failure after merge fails closed and leaves batch clean
        i18n_branch(iappA, "wt/aud1", {"Good Btn": "زر"}, {"Good Btn": "Bouton"}, files={"js/other.js": "other A\n"})
        i18n_branch(
            iappB, "wt/unaud", {"Extra Key": "إضافي"}, {"Extra Key": "Extra"},
            files={"js/app.js": APP_JS.replace("line3\n", "<button>Untranslated Foo</button>\n")},
        )
        tick()
        eA1 = quiet(RB.join, IA, holder="sess A1", summary="Good i18n", app_branch="wt/aud1")
        tick()
        eUn = quiet(RB.join, IB, holder="sess Unaud", summary="Missing i18n", app_branch="wt/unaud")
        tick()
        bAud = quiet(RB.take, IA, holder="sess A1")
        check(
            [e["id"] for e in bAud["entries"]] == [eA1["id"]]
            and [x["id"] for x in bAud["left_out"]] == [eUn["id"]]
            and "build/audit_i18n.py failed" in bAud["left_out"][0]["why"]
            and "Extra Key" not in _json.loads(text(iappA / "build" / "i18n_dict.json"))["ar"]
            and "Untranslated Foo" not in text(iappA / "js" / "app.js"),
            "audit_i18n.py failure after merge leaves failing branch out and rolls back batch",
        )
        quiet(RB.abort, IA)
        for sess, ent in ((IA, eA1), (IB, eUn)):
            quiet(RB.leave, sess, ent["id"])

        # 17g. Uncompiled build/i18n_dict.json edit (compile_out=False) fails closed even when first in line
        i18n_branch(iappA, "wt/uncomp_dict", {"Uncomp Key": "غير مترجم"}, {"Uncomp Key": "Non compilé"}, compile_out=False)
        tick()
        eUc = quiet(RB.join, IA, holder="sess Uncomp", summary="Uncompiled dict edit", app_branch="wt/uncomp_dict")
        tick()
        bUc = quiet(RB.take, IA, holder="sess Uncomp")
        check(
            bUc["entries"] == [] and [x["id"] for x in bUc["left_out"]] == [eUc["id"]]
            and "uncompiled edits" in bUc["left_out"][0]["why"]
            and "Uncomp Key" not in _json.loads(text(iappA / "build" / "i18n_dict.json"))["ar"],
            "uncompiled build/i18n_dict.json edit is rejected even when first in line",
        )
        quiet(RB.leave, IA, eUc["id"])

        # 17h. AR/FR key parity mismatch fails closed even when compiled into js/i18n.js
        i18n_branch(iappA, "wt/ar_only", {"Arabic Only Key": "فقط عربي"}, {})
        tick()
        eAr = quiet(RB.join, IA, holder="sess ArOnly", summary="AR only key", app_branch="wt/ar_only")
        tick()
        bAr = quiet(RB.take, IA, holder="sess ArOnly")
        check(
            bAr["entries"] == [] and [x["id"] for x in bAr["left_out"]] == [eAr["id"]]
            and "AR/FR key mismatch" in bAr["left_out"][0]["why"],
            "AR/FR key parity mismatch is rejected even when first in line",
        )
        quiet(RB.leave, IA, eAr["id"])

        # 17i. Single non-dict branch introducing untranslated UI fails audit_i18n.py on its own merge (not blaming next branch)
        i18n_branch(iappA, "wt/bad_ui", {}, {}, files={"js/app.js": APP_JS.replace("line4\n", "<button>Solo Untranslated</button>\n")}, compile_out=False)
        i18n_branch(iappB, "wt/good_i18n", {"Clean Key": "مفتاح سليم"}, {"Clean Key": "Clé propre"}, files={"js/app.js": APP_JS.replace("line5\n", "<button>Clean Key</button>\n")})
        tick()
        eBad = quiet(RB.join, IA, holder="sess BadUI", summary="Untranslated UI only", app_branch="wt/bad_ui")
        tick()
        eGood = quiet(RB.join, IB, holder="sess GoodI18N", summary="Valid i18n change", app_branch="wt/good_i18n")
        tick()
        bIso = quiet(RB.take, IA, holder="sess BadUI")
        check(
            [e["id"] for e in bIso["entries"]] == [eGood["id"]]
            and [x["id"] for x in bIso["left_out"]] == [eBad["id"]]
            and "build/audit_i18n.py failed" in bIso["left_out"][0]["why"]
            and "Solo Untranslated" not in text(iappA / "js" / "app.js")
            and "Clean Key" in text(iappA / "js" / "app.js"),
            "single non-dict branch with missing i18n is rejected itself instead of breaking the next innocent branch",
        )
        quiet(RB.abort, IA)
        for sess, ent in ((IA, eBad), (IB, eGood)):
            quiet(RB.leave, sess, ent["id"])

        # 18. MIN_SYNC_SHELL_VER lockstep parity & patch - 10 auto-advance when lag > 15
        ms_tmp = tmp / "minshell"
        ms_tmp.mkdir()
        for name in ("isabi.git", "isabi-app.git"):
            git(ms_tmp, "init", "-q", "--bare", "-b", "main", str(ms_tmp / name))
        ms_seed = session(ms_tmp, "seed")
        ms_seed_app = ms_seed.parent / "isabi-app"
        for rel, body in (("sw.js", RB.restamp(SW.encode("ascii"), "19.6.114").decode("ascii")),
                          ("index.html", RB.restamp(INDEX.encode("ascii"), "19.6.114").decode("ascii")),
                          ("manifest.json", RB.restamp(MANIFEST.encode("ascii"), "19.6.114").decode("ascii")),
                          ("js/app.js", APP_JS),
                          ("server.py", 'MIN_SYNC_SHELL_VER = "19.6.100"\n')):
            put(ms_seed_app / rel, body)
        for rel, body in (("app/sw.js", RB.restamp(SW.encode("ascii"), "19.6.114").decode("ascii")),
                          ("functions/_lib/deployed_shell.js", "export const DEPLOYED_SHELL_VER = '19.6.114';\n"),
                          ("functions/_lib/d1_store.js", "export const MIN_SYNC_SHELL_VER = '19.6.100';\n"),
                          ("functions/api.js", API_JS)):
            put(ms_seed / rel, body)
        for repo in (ms_seed_app, ms_seed):
            git(repo, "add", "-A")
            git(repo, "commit", "-q", "-m", "seed minshell")
            git(repo, "push", "-q", "origin", "HEAD:main")
        MA, MB = session(ms_tmp, "MA"), session(ms_tmp, "MB")
        mappA, mappB = MA.parent / "isabi-app", MB.parent / "isabi-app"
        os.environ[LIVE] = "19.6.114"

        # 18a. lag == 15 (19.6.115 vs 19.6.100): untouched
        feature(mappA, "wt/ms15", {"js/ms15.js": "ms15\n"})
        tick()
        e15 = quiet(RB.join, MA, holder="sess MA", summary="ms15", app_branch="wt/ms15")
        tick()
        b15 = quiet(RB.take, MA, holder="sess MA")
        check(b15["shell"] == "19.6.115"
              and RB._read_min_sync_shell_pair(MA, mappA) == ("19.6.100", "19.6.100")
              and not any("MIN_SYNC_SHELL_VER" in n for n in b15["notes"])
              and not RB._dirty(MA) and not RB._dirty(mappA),
              "lag == 15 leaves MIN_SYNC_SHELL_VER untouched at 19.6.100 with clean trees")
        release_as_leader(MA)
        tick()
        quiet(RB.done, MA)
        quiet(RB.wait, MA, e15["id"], wait_s=0, poll_s=0, known=e15)

        # 18b. lag == 16 (19.6.116 vs 19.6.100): advances both files to patch - 10 (19.6.106), LF-only, preserved across drop
        feature(mappA, "wt/ms16a", {"js/ms16a.js": "ms16a\n"})
        feature(mappB, "wt/ms16b", {"js/ms16b.js": "ms16b\n"})
        tick()
        e16a = quiet(RB.join, MA, holder="sess MA", summary="ms16a", app_branch="wt/ms16a")
        tick()
        e16b = quiet(RB.join, MB, holder="sess MB", summary="ms16b", app_branch="wt/ms16b")
        tick()
        b16 = quiet(RB.take, MA, holder="sess MA")
        d1_bytes = (MA / RB.D1_STORE_FILE).read_bytes()
        srv_bytes = (mappA / RB.APP_SERVER_FILE).read_bytes()
        check(b16["shell"] == "19.6.116"
              and RB._read_min_sync_shell_pair(MA, mappA) == ("19.6.106", "19.6.106")
              and b"\r\n" not in d1_bytes and b"\r\n" not in srv_bytes
              and not RB._dirty(MA) and not RB._dirty(mappA)
              and any("advanced MIN_SYNC_SHELL_VER 19.6.100 -> 19.6.106" in n for n in b16["notes"]),
              "lag == 16 advances MIN_SYNC_SHELL_VER to patch - 10 (19.6.106) in both repos with LF and clean commits")
        b16_drop = quiet(RB.drop, MA, e16b["id"], reason="ms16b failed", reset=True)
        check([e["id"] for e in b16_drop["entries"]] == [e16a["id"]]
              and RB._read_min_sync_shell_pair(MA, mappA) == ("19.6.106", "19.6.106")
              and not RB._dirty(MA) and not RB._dirty(mappA),
              "drop --reset keeps MIN_SYNC_SHELL_VER lockstep advance at 19.6.106 on the rebuilt batch")
        quiet(RB.abort, MA)
        for sess, ent in ((MA, e16a), (MB, e16b)):
            quiet(RB.leave, sess, ent["id"])

        # 18c. broken peer branch mutating server.py out of parity is left out cleanly; healthy peer still ships
        feature(mappA, "wt/ms_bad", {"server.py": 'MIN_SYNC_SHELL_VER = "19.6.112"\n'})
        feature(mappB, "wt/ms_good", {"js/ms_good.js": "ms_good\n"})
        tick()
        eBadMs = quiet(RB.join, MA, holder="sess MA", summary="bad minshell", app_branch="wt/ms_bad")
        tick()
        eGoodMs = quiet(RB.join, MB, holder="sess MB", summary="good change", app_branch="wt/ms_good")
        tick()
        b18c = quiet(RB.take, MA, holder="sess MA")
        check([e["id"] for e in b18c["entries"]] == [eGoodMs["id"]]
              and [x["id"] for x in b18c["left_out"]] == [eBadMs["id"]]
              and "MIN_SYNC_SHELL_VER parity mismatch" in b18c["left_out"][0]["why"]
              and RB._read_min_sync_shell_pair(MA, mappA) == ("19.6.106", "19.6.106"),
              "peer branch breaking MIN_SYNC_SHELL_VER parity is left out while healthy peer merges and advances floor")
        quiet(RB.abort, MA)
        for sess, ent in ((MA, eBadMs), (MB, eGoodMs)):
            quiet(RB.leave, sess, ent["id"])

        # 18v. version levels (owner 2026-12-06, build/shell_versions.py): each change is breaking / feat / fix, the
        # batch takes the highest and moves one number (19.6.530 -> 20.0.0 / 19.7.0 / 19.6.531); MIN_SYNC_SHELL_VER's
        # window and a ticket's age are counted in shipped releases, across MINOR and MAJOR boundaries.
        SVm = RB.SV
        H = [f"19.6.{p}" for p in range(530, 499, -1)]
        check(SVm.kind_of_commit("feat(reports): cash tab") == ("feat", True) and SVm.kind_of_commit("fix: x") == ("fix", True)
              and SVm.kind_of_commit("feat!: drop the old till") == ("breaking", True)
              and SVm.kind_of_commit("refactor(app)!: new store shape") == ("breaking", True)
              and SVm.kind_of_commit("docs: notes", "why\n\nBREAKING CHANGE: the store is renamed") == ("breaking", True)
              and all(SVm.kind_of_commit(f"{t}: x") == ("fix", True)
                      for t in ("perf", "style", "refactor", "i18n", "a11y", "security", "revert", "chore"))
              and all(SVm.kind_of_commit(f"{t}: x") == ("none", True) for t in ("test", "tests", "docs", "ci", "build"))
              and SVm.kind_of_commit('Revert "feat: x"') == ("fix", True)
              and SVm.kind_of_commit("Hotfix!: x") == ("fix", False) and SVm.kind_of_commit("WIP!: x") == ("fix", False),
              "Conventional Commit subjects map to kinds: type! or a BREAKING CHANGE line = breaking, feat = feat, "
              "fix/perf/style/refactor/i18n/a11y/security/revert/chore = fix, test/docs/ci/build = none")
        mix = SVm.kind_of_commits([("tweak the totals", ""), ("docs: readme", ""), ("feat: new tab", ""), ("fix: a", "")])
        check(SVm.kind_of_commit("Tidy the totals row") == ("fix", False) and SVm.kind_of_commit("v19.6.530: sync") == ("fix", False)
              and mix["kind"] == "feat" and mix["commit"] == "feat: new tab" and mix["unknown"] == ["tweak the totals"]
              and SVm.kind_of_commits([("docs: a", ""), ("ci: b", "")])["kind"] == "none"
              and SVm.highest(["fix", "none", "feat"]) == "feat" and SVm.highest(["none"]) == "fix" and SVm.highest([]) == "fix",
              "an unknown subject counts as fix and is named; a change takes its highest commit; a batch at least fix")
        check(SVm.min_shell_window("19.6.516", "19.7.0", H) == {"lag": 15, "advance": "", "note": "", "how": "history"},
              "MIN_SYNC lag across 19.6.x -> 19.7.0 is counted in releases: 19.6.516 under 19.7.0 is 15 behind (kept)")
        w_adv = SVm.min_shell_window("19.6.514", "19.7.0", H)
        check(w_adv["lag"] == 17 and w_adv["advance"] == "19.6.521" and not w_adv["note"],
              "17 behind across the boundary: the floor moves to the version shipped 10 releases before 19.7.0 (19.6.521)")
        w_none = SVm.min_shell_window("19.6.514", "19.7.0", None)
        w_unreach = SVm.min_shell_window("19.5.900", "19.7.0", ["19.7.0", "19.6.530", "19.6.529"])
        check(w_none["advance"] == "" and w_none["lag"] is None and "could not be read" in w_none["note"]
              and w_unreach["advance"] == "" and "does not reach" in w_unreach["note"],
              "no history across a boundary (or a history that does not reach the floor): the floor is kept and a note says so")
        reads: list[int] = []
        w_old = SVm.min_shell_window("19.6.100", "19.6.116", None)
        w_same = SVm.min_shell_window("19.6.100", "19.6.115", lambda: reads.append(1) or H)
        try:
            SVm.min_shell_window("19.7.1", "19.7.0", None)
            above_msg = ""
        except ValueError as exc:
            above_msg = str(exc)
        check(w_old == {"lag": 16, "advance": "19.6.106", "note": "", "how": "patch numbers", "complete": True}
              and w_same["lag"] == 15 and not w_same["advance"] and not reads and "exceeds" in above_msg,
              "one line, no history: the old rule exactly (patch - 10 past 15); within 15 on one line no history is read")
        check(SVm.release_sequence("19.6.530", "19.7.0", H) == (["19.7.0"], True)
              and len(SVm.release_sequence("19.6.524", "19.7.0", H)[0]) == 7
              and SVm.release_sequence("19.5.999", "19.6.530", H)[1] is False
              and SVm.release_sequence("19.6.90", "19.6.96", None) == ([f"19.6.{p}" for p in range(96, 90, -1)], True),
              "a ticket's age is counted in releases: 19.6.530 to 19.7.0 is one; across an unread line it cannot be counted")
        check(RB._validate_min_sync_shell_pair("19.6.520", "19.6.520", "19.7.0")[0] is True
              and "exceeds" in RB._validate_min_sync_shell_pair("19.7.1", "19.7.1", "19.7.0")[1]
              and "parity mismatch" in RB._validate_min_sync_shell_pair("19.6.520", "19.6.521", "19.7.0")[1],
              "a floor on an older line passes the merge check; a floor above the shell or out of parity does not")

        lv_tmp = tmp / "levels"
        lv_tmp.mkdir()
        for name in ("isabi.git", "isabi-app.git"):
            git(lv_tmp, "init", "-q", "--bare", "-b", "main", str(lv_tmp / name))
        lv_seed = session(lv_tmp, "seed")
        lv_seed_app = lv_seed.parent / "isabi-app"
        put(lv_seed_app / "js" / "app.js", APP_JS)
        put(lv_seed_app / "server.py", 'MIN_SYNC_SHELL_VER = "19.6.514"\n')
        put(lv_seed / "functions" / "_lib" / "d1_store.js", "export const MIN_SYNC_SHELL_VER = '19.6.514';\n")
        put(lv_seed / "functions" / "api.js", API_JS)
        for p in range(512, 531):   # isabi main: one app/sw.js commit per shipped shell, 19.6.512 to 19.6.530
            v = f"19.6.{p}"
            for f, body in (("sw.js", SW), ("index.html", INDEX), ("manifest.json", MANIFEST)):
                put(lv_seed_app / f, RB.restamp(body.encode("ascii"), v).decode("ascii"))
            put(lv_seed / "app" / "sw.js", RB.restamp(SW.encode("ascii"), v).decode("ascii"))
            put(lv_seed / "functions" / "_lib" / "deployed_shell.js", f"export const DEPLOYED_SHELL_VER = '{v}';\n")
            for repo in (lv_seed_app, lv_seed):
                git(repo, "add", "-A")
                git(repo, "commit", "-q", "-m", f"v{v}: sync Command Center bundle")
        for repo in (lv_seed_app, lv_seed):
            git(repo, "push", "-q", "origin", "HEAD:main")
        LA = session(lv_tmp, "LA")
        lappA = LA.parent / "isabi-app"
        os.environ[LIVE] = "19.6.530"
        os.environ[RB.LEVELS_ENV] = "on"   # the owner's switch, for one command (its own case is at the end of 18v)
        check(SVm.shipped_versions(LA, "origin/main") == [f"19.6.{p}" for p in range(530, 511, -1)]
              and SVm.shipped_versions(LA, "origin/nope") is None,
              "the shipped versions are read from isabi origin/main (app/sw.js history: distinct, newest first); none when unreadable")

        def lv_change(branch: str, subject: str) -> str:
            git(lappA, "fetch", "-q", "origin")
            git(lappA, "checkout", "-q", "-B", branch, "origin/main")
            put(lappA / "js" / f"{branch.rsplit('/', 1)[-1]}.js", f"{branch}\n")
            git(lappA, "add", "-A")
            git(lappA, "commit", "-q", "-m", subject)
            git(lappA, "push", "-q", "-f", "origin", branch)
            return git(lappA, "rev-parse", "HEAD")

        # a batch of fixes, one of them with a subject that names no type
        lv_change("wt/lv_fix", "fix(app): tidy the totals row")
        lv_change("wt/lv_odd", "tweak the totals spacing")
        tick()
        eFix = quiet(RB.join, LA, holder="sess LA", summary="lv fix", app_branch="wt/lv_fix")
        tick()
        check("--change" in raises(RB.join, LA, holder="sess LA", summary="lv odd", app_branch="wt/lv_odd")[1],
              "levels on: new unclassified work needs an explicit release impact")
        os.environ[RB.LEVELS_ENV] = "off"  # simulate a legacy entry already waiting at activation
        eOdd = quiet(RB.join, LA, holder="sess LA", summary="lv odd", app_branch="wt/lv_odd")
        os.environ[RB.LEVELS_ENV] = "on"
        check(entry(LA, eFix["id"]).get("change") == {"kind": "fix", "from": "commits", "commit": "fix(app): tidy the totals row"}
              and entry(LA, eOdd["id"]).get("change") == {"kind": "fix", "from": "commits", "commit": "tweak the totals spacing",
                                                           "unknown": ["tweak the totals spacing"], "unknownCount": 1},
              "join keeps the kind read from the change's own commits; a subject with no known type counts as fix, named")
        tick()
        bL1 = quiet(RB.take, LA, holder="sess LA")
        check(bL1["shell"] == "19.6.531" and bL1["level"] == "fix" and bL1["levelWhy"].startswith("patch (fix): ")
              and stamps(lappA) == {"19.6.531"} and any(eOdd["id"] in n and "count as fix" in n for n in bL1["notes"])
              and any(eOdd["id"] in n for n in bL1.get("levelNotes") or []),
              "fix batch = 19.6.531; the change with an unknown subject is named in the batch notes")
        check(RB._read_min_sync_shell_pair(LA, lappA) == ("19.6.521", "19.6.521")
              and any("advanced MIN_SYNC_SHELL_VER 19.6.514 -> 19.6.521" in n and "history" in n for n in bL1["notes"]),
              "on one line the window reads the history too: 17 releases behind, advanced to 19.6.521")
        quiet(RB.abort, LA)

        # a feat joins: --version below its level is refused, at or above it is kept, and the mixed batch is 19.7.0.
        # Its entry loses its recorded kind first, as an entry joined by tooling from before levels has none.
        lv_change("wt/lv_feat", "feat(reports): new cash report tab")
        tick()
        check("--change feat" in raises(RB.join, LA, holder="sess LA", summary="lv feat",
                                        app_branch="wt/lv_feat", change="fix")[1],
              "levels on: a declared fix cannot lower a known feature")
        eFeat = quiet(RB.join, LA, holder="sess LA", summary="lv feat", app_branch="wt/lv_feat")
        quiet(RB._set_fields, LA, eFeat["id"], {"change": None})
        check("change" not in entry(LA, eFeat["id"]), "an entry from older tooling carries no kind")
        tick()
        k_low, m_low = raises(RB.take, LA, holder="sess LA", version="19.6.531")
        check(k_low == "BatchError" and "lower than these changes need" in m_low and "19.7.0" in m_low
              and RL.read_remote_lock(LA) == ("", {}) and not RB._local_json(LA, RB.BATCH_FILE)
              and all(entry(LA, x["id"]).get("state") == "waiting" and not entry(LA, x["id"]).get("batch")
                      for x in (eFix, eOdd, eFeat)),
              "--version 19.6.531 with a feat in the batch is refused; the lock is free and every change still waits, unmarked")
        tick()
        bAsk = quiet(RB.take, LA, holder="sess LA", version="19.7.4")
        check(bAsk["shell"] == "19.7.4" and bAsk["level"] == "feat" and stamps(lappA) == {"19.7.4"},
              "--version above the level the changes need is kept (19.7.4)")
        quiet(RB.abort, LA)
        tick()
        bL2 = quiet(RB.take, LA, holder="sess LA")
        check(bL2["shell"] == "19.7.0" and bL2["level"] == "feat" and bL2["levelWhy"].startswith("minor (feat): ")
              and eFeat["id"] in bL2["levelWhy"] and "the other 2: fix" in bL2["levelWhy"] and stamps(lappA) == {"19.7.0"}
              and 'from commit "feat(reports): new cash report tab"' in bL2["levelWhy"]
              and RL.read_remote_lock(LA)[1].get("version") == "v19.7.0"
              and all((entry(LA, x["id"]).get("batch") or {}).get("version") == "19.7.0" for x in (eFix, eOdd, eFeat)),
              "feat batch = 19.7.0: a mixed batch takes the highest kind (read from the commits of an entry that has none "
              "recorded), says which change set it, and marks each change with it")
        check(RB._read_min_sync_shell_pair(LA, lappA) == ("19.6.521", "19.6.521")
              and any("advanced MIN_SYNC_SHELL_VER 19.6.514 -> 19.6.521" in n for n in bL2["notes"]),
              "MIN_SYNC across 19.6.x -> 19.7.0: 17 releases behind, the floor advances across the boundary to 19.6.521")
        # A batch file written by tooling from before levels has no plan: a drop keeps its number, as before.
        bf = RB._local_json(LA, RB.BATCH_FILE)
        bf.pop("plan", None)
        RB._write_local_json(LA, RB.BATCH_FILE, bf)
        bL2p = quiet(RB.drop, LA, eOdd["id"], reason="lv odd failed", reset=True)
        check(bL2p["version"] == "19.7.0" and bL2p["shell"] == "19.7.0" and bL2p.get("level") == "feat" and "plan" not in bL2p
              and [e["id"] for e in bL2p["entries"]] == [eFix["id"], eFeat["id"]] and stamps(lappA) == {"19.7.0"},
              "a batch file with no plan (older tooling) keeps its number through a drop; the level is still recorded")
        quiet(RB.abort, LA)
        tick()
        bL2 = quiet(RB.take, LA, holder="sess LA")
        check(bL2["shell"] == "19.7.0" and [e["id"] for e in bL2["entries"]] == [eFix["id"], eFeat["id"]],
              "taken again (the change left out stays out): 19.7.0")
        bL2d = quiet(RB.drop, LA, eFeat["id"], reason="lv feat failed", reset=True)
        check(bL2d["shell"] == "19.6.531" and bL2d["level"] == "fix" and stamps(lappA) == {"19.6.531"}
              and RL.read_remote_lock(LA)[1].get("version") == "v19.6.531",
              "dropping the only feat brings the rebuilt batch back to 19.6.531")
        quiet(RB.abort, LA)
        for x in (eFix, eOdd, eFeat):
            quiet(RB.leave, LA, x["id"])

        # a declared breaking change (its own subject says fix): 20.0.0; with no history the floor is kept
        lv_change("wt/lv_brk", "fix: small")
        tick()
        eBrk = quiet(RB.join, LA, holder="sess LA", summary="lv breaking", app_branch="wt/lv_brk", change="breaking")
        check(entry(LA, eBrk["id"]).get("change") == {"kind": "breaking", "from": "declared"},
              "--change breaking is kept on the entry as declared")
        tick()
        bL3 = quiet(RB.take, LA, holder="sess LA")
        check(bL3["shell"] == "20.0.0" and bL3["level"] == "breaking" and "declared with --change" in bL3["levelWhy"]
              and stamps(lappA) == {"20.0.0"} and RB._read_min_sync_shell_pair(LA, lappA) == ("19.6.521", "19.6.521"),
              "breaking batch = 20.0.0 (declared beats its fix subject); the floor still moves by releases (19.6.521)")
        quiet(RB.abort, LA)
        real_shipped = RB.SV.shipped_versions
        RB.SV.shipped_versions = lambda *_a, **_k: None
        try:
            tick()
            bL4 = quiet(RB.take, LA, holder="sess LA")
        finally:
            RB.SV.shipped_versions = real_shipped
        check(bL4["shell"] == "20.0.0" and RB._read_min_sync_shell_pair(LA, lappA) == ("19.6.514", "19.6.514")
              and any("MIN_SYNC_SHELL_VER kept at 19.6.514" in n and "could not be read" in n for n in bL4["notes"]),
              "no history across the boundary: the floor is kept (19.6.514), the batch is not stopped, and a note says so")
        quiet(RB.abort, LA)
        tick()
        check(quiet(RB.join, LA, holder="sess LA", summary="lv breaking", app_branch="wt/lv_brk", change="feat")["id"] == eBrk["id"]
              and entry(LA, eBrk["id"]).get("change") == {"kind": "feat", "from": "declared"}
              and "--change" in raises(RB.join, LA, holder="sess LA", summary="x", app_branch="wt/lv_brk", change="huge")[1],
              "joining again with another --change keeps the place and updates the kind; an unknown kind is refused")

        # The owner's switch: with no ISABI_VERSION_LEVELS and no build/version_levels.json on origin/main, a feat batch
        # still moves the last place (tooling from before levels refuses a floor on another line) and says what it
        # would have been; the switch committed to main turns levels on for every leader.
        os.environ.pop(RB.LEVELS_ENV, None)
        tick()
        bOff = quiet(RB.take, LA, holder="sess LA")
        check(bOff["shell"] == "19.6.531" and bOff["level"] == "fix" and bOff.get("levelWanted") == "feat"
              and bOff["levelWhy"].startswith("patch (fix): version levels are off") and "would ship as minor" in bOff["levelWhy"],
              "levels off (no switch on origin/main): a feat batch ships as 19.6.531 and says it would have been a minor")
        quiet(RB.abort, LA)
        put(lv_seed / RB.LEVELS_FILE, '{"levels": "on"}\n')
        git(lv_seed, "add", "-A")
        git(lv_seed, "commit", "-q", "-m", "chore: version levels on")
        git(lv_seed, "push", "-q", "origin", "HEAD:main")
        tick()
        bOn = quiet(RB.take, LA, holder="sess LA")
        check(bOn["shell"] == "19.7.0" and bOn["level"] == "feat" and not bOn.get("levelWanted")
              and (bOn.get("plan") or {}).get("levelsFrom") == f"{RB.LEVELS_FILE} on origin/main",
              "the switch on origin/main turns levels on: the same batch is 19.7.0")
        quiet(RB.abort, LA)
        quiet(RB.leave, LA, eBrk["id"])

        # A breaking change that raises the floor to its own new MAJOR (old shells refused) merges: it is checked
        # against the number the pool's kinds point to (20.0.0), not against 19.6.531.
        git(lappA, "fetch", "-q", "origin")
        git(lappA, "checkout", "-q", "-B", "wt/lv_cut", "origin/main")
        put(lappA / "server.py", 'MIN_SYNC_SHELL_VER = "20.0.0"\n')
        git(lappA, "add", "-A")
        git(lappA, "commit", "-q", "-m", "feat!: shells before 20.0.0 are refused")
        git(lappA, "push", "-q", "-f", "origin", "wt/lv_cut")
        git(LA, "fetch", "-q", "origin")
        git(LA, "checkout", "-q", "-B", "wt/lv_cut-site", "origin/main")
        put(LA / "functions" / "_lib" / "d1_store.js", "export const MIN_SYNC_SHELL_VER = '20.0.0';\n")
        git(LA, "add", "-A")
        git(LA, "commit", "-q", "-m", "feat!: shells before 20.0.0 are refused")
        git(LA, "push", "-q", "-f", "origin", "wt/lv_cut-site")
        tick()
        eCut = quiet(RB.join, LA, holder="sess LA", summary="lv cut", app_branch="wt/lv_cut", site_branch="wt/lv_cut-site")
        tick()
        bCut = quiet(RB.take, LA, holder="sess LA")
        check((entry(LA, eCut["id"]).get("change") or {}).get("kind") == "breaking" and bCut["shell"] == "20.0.0"
              and [e["id"] for e in bCut["entries"]] == [eCut["id"]] and not bCut["left_out"]
              and RB._read_min_sync_shell_pair(LA, lappA) == ("20.0.0", "20.0.0"),
              "a breaking change (feat!) that raises MIN_SYNC_SHELL_VER to 20.0.0 merges and ships as 20.0.0")
        quiet(RB.abort, LA)
        quiet(RB.leave, LA, eCut["id"])
        os.environ[LIVE] = "19.6.103"

        # 19. --gate validation at join/ship time (no queue/lock side effects on bad gates)
        feature(appA, "wt/gchk", {"js/gchk.js": "gchk\n"})
        line_before = line_ids(A)
        bad_gates = [
            ("node build/verify_a.mjs", "does not say where it runs"),
            ("foo: node build/verify_a.mjs", "does not say where it runs"),
            ("isabi-app:   ", "has no command"),
            ("isabi-app: node build/../verify_a.mjs", "must run a check script under build/"),
            ("isabi: python build/deploy_cloudflare.py --pages-only", "must run a check script under build/"),
            ("isabi: python build/verify_min_shell_parity.py", "post-sync bundle parity"),
            ("isabi: python build/verify_deployed_shell.py", "post-sync bundle parity"),
            ("isabi: python3 build/verify_min_shell_parity.py --extra", "post-sync bundle parity"),
        ]
        check(all(sub in raises(RB.join, A, holder="session A", summary="bad gate", app_branch="wt/gchk", gates=[g])[1]
                  for g, sub in bad_gates)
              and "does not say where it runs" in raises(RB.ship, A, holder="session A", summary="bad gate",
                                                       app_branch="wt/gchk", gates=["node build/verify_a.mjs"],
                                                       wait_s=0, poll_s=0, quiet=True)[1]
              and "post-sync bundle parity" in raises(RB.ship, A, holder="session A", summary="post-sync gate",
                                                      app_branch="wt/gchk", gates=["isabi: python build/verify_min_shell_parity.py"],
                                                      wait_s=0, poll_s=0, quiet=True)[1]
              and line_ids(A) == line_before and RL.read_remote_lock(A) == ("", {}),
              "join and ship reject malformed, dangerous, or post-sync-only --gate arguments before touching queue or lock")
        tick()
        eG1 = quiet(RB.join, A, holder="session A", summary="gate fix", app_branch="wt/gchk",
                    gates=["isabi-app: node build/verify_a.mjs"])
        tick()
        eG2 = quiet(RB.join, A, holder="session A", summary="gate fix", app_branch="wt/gchk",
                    gates=["isabi-app: node build/verify_b.mjs"])
        check(eG2["id"] == eG1["id"] and entry(A, eG1["id"]).get("gates") == ["isabi-app: node build/verify_b.mjs"],
              "re-joining an unchanged branch with a corrected --gate updates gates in place while keeping its slot")
        quiet(RB.leave, A, eG1["id"])

        # 20. Auto-dedup of RELEASE_GATES / SPEED_GATE / built-in main suites at join time
        git(seed, "fetch", "-q", "origin")
        git(seed, "reset", "--hard", "origin/main")
        put(seed / "build" / "sync_app.py", (
            "RELEASE_GATES = [\n"
            "    ('isabi-app', 'build/verify_a.mjs', 'node'),\n"
            "    ('isabi', 'build/verify_y.py', 'python'),\n"
            "]\n"
            "SPEED_GATE = ('isabi-app', 'build/verify_speed_budget.mjs', 'node')\n"
            "POST_SYNC_ONLY_GATES = (('isabi', 'build/verify_min_shell_parity.py'),)\n"
        ))
        git(seed, "add", "build/sync_app.py")
        git(seed, "commit", "-q", "-m", "add sync_app gates")
        git(seed, "push", "-q", "origin", "HEAD:main")
        git(A, "fetch", "-q", "origin")
        dedup_buf = io.StringIO()
        tick()
        with contextlib.redirect_stdout(dedup_buf):
            eDedup = RB.join(
                A,
                holder="session A",
                summary="gate dedup",
                app_branch="wt/gchk",
                gates=[
                    "isabi-app: node build/verify_a.mjs",
                    "mfg-web: python3 build/verify_y.py",
                    "isabi: python build/verify_y.py",
                    "isabi-app: node build/verify_speed_budget.mjs",
                    "isabi-app: node build/verify_mfg.mjs",
                    "isabi-app: node build/verify_mfg.mjs --mobile",
                    "isabi-app: node build/verify_boot_saved_scope.mjs",
                    "isabi-app: node build/verify_a.mjs --mobile",
                    "isabi-app: node build/verify_custom.mjs",
                    "mfg-web: node build/verify_custom.mjs",
                ],
            )
        dedup_out = dedup_buf.getvalue()
        check(
            entry(A, eDedup["id"]).get("gates") == [
                "mfg-web: python3 build/verify_y.py",
                "isabi-app: node build/verify_a.mjs --mobile",
                "isabi-app: node build/verify_custom.mjs",
            ]
            and "NOTE: skipping redundant --gate already run during batch sync/main" in dedup_out,
            "join strips parameterless RELEASE_GATES/SPEED_GATE and main suites while keeping custom args, wrong-repo mismatch, and unique gates",
        )
        tick()
        eDedupKeep = quiet(RB.join, A, holder="session A", summary="gate dedup", app_branch="wt/gchk")
        check(
            eDedupKeep["id"] == eDedup["id"]
            and len(entry(A, eDedup["id"]).get("gates") or []) == 3,
            "re-joining with no --gate flags preserves existing gates",
        )
        tick()
        eDedupCleared = quiet(
            RB.join, A, holder="session A", summary="gate dedup", app_branch="wt/gchk",
            gates=["isabi-app: node build/verify_a.mjs"],
        )
        check(
            eDedupCleared["id"] == eDedup["id"] and entry(A, eDedup["id"]).get("gates") == [],
            "re-joining an unchanged branch with only redundant RELEASE_GATES clears earlier gates to []",
        )
        quiet(RB.leave, A, eDedup["id"])

        # 21. Keepalive retirement & backwards compatibility: no background pythonw workers spawned; CLI flags stay accepted
        feature(appA, "wt/ka1", {"js/ka1.js": "ka1\n"})
        tick()
        eKA = quiet(RB.join, A, holder="session A", summary="keepalive retired test", app_branch="wt/ka1")
        pid_file = RB._keepalive_pid_file(A, eKA["id"])
        RB._write_local_json(A, pid_file.name, {"pid": 99999999, "entry_id": eKA["id"]})
        check(RB.run_keepalive(A, eKA["id"]) == 0 and not pid_file.exists(),
              "run_keepalive is a clean no-op that removes any leftover pid file and exits 0")

        spawn_calls = []
        old_popen = RB.subprocess.Popen
        old_no_ka = os.environ.pop(RB.NO_KEEPALIVE_ENV, None)
        try:
            RB.subprocess.Popen = lambda cmd, **kw: spawn_calls.append((cmd, kw))
            check(RB._spawn_keepalive(A, eKA["id"]) is False and len(spawn_calls) == 0,
                  "_spawn_keepalive is retired and spawns no background worker")
        finally:
            RB.subprocess.Popen = old_popen
            os.environ[RB.NO_KEEPALIVE_ENV] = old_no_ka or "1"

        # CLI main() accepts --no-keepalive on ship/join/wait and keepalive subcommand without spawning
        feature(appA, "wt/noka", {"js/noka.js": "noka\n"})
        tick()
        old_argv, old_ship, old_wait, old_join, old_spawn, old_root = (
            sys.argv, RB.ship, RB.wait, RB.join, RB._spawn_keepalive, RB.ISABI_ROOT
        )
        cli_spawns = []
        RB.ISABI_ROOT = A
        RB.ship = lambda *a, **kw: ("WAITING", "still waiting", None)
        RB.wait = lambda *a, **kw: ("WAITING", "still waiting")
        RB.join = lambda *a, **kw: {"id": "20261127T120000Z-a1b2c3d4", "state": "waiting"}
        RB._spawn_keepalive = lambda *a, **kw: (cli_spawns.append(a) or False)
        try:
            sys.argv = ["release_batch.py", "ship", "--holder", "session A", "--summary", "noka", "--app-branch", "wt/noka", "--wait", "0", "--no-keepalive"]
            rc_cli_ship = RB.main()
            sys.argv = ["release_batch.py", "join", "--holder", "session A", "--summary", "noka", "--app-branch", "wt/noka", "--no-keepalive"]
            rc_cli_join = RB.main()
            sys.argv = ["release_batch.py", "wait", "--id", "20261127T120000Z-a1b2c3d4", "--wait", "0", "--no-keepalive"]
            rc_cli_wait = RB.main()
            sys.argv = ["release_batch.py", "keepalive", "--id", eKA["id"]]
            rc_cli_ka = RB.main()
        finally:
            sys.argv, RB.ship, RB.wait, RB.join, RB._spawn_keepalive, RB.ISABI_ROOT = (
                old_argv, old_ship, old_wait, old_join, old_spawn, old_root
            )
        check(rc_cli_ship == 0 and rc_cli_join == 0 and rc_cli_wait == 0 and rc_cli_ka == 0,
              "main() keeps --no-keepalive and keepalive subcommand backwards-compatible")
        quiet(RB.leave, A, eKA["id"])

        # _joined_entry_id_for_ship resolves entry ID across stripped holder and two-branch join
        feature(appA, "wt/jres", {"js/jres.js": "jres\n"})
        feature(A, "wt/jres_s", {"functions/jres.js": "jres_s\n"})
        tick()
        eJRes = quiet(RB.join, A, holder="session A", summary="jres", app_branch="wt/jres", site_branch="wt/jres_s")
        check(RB._joined_entry_id_for_ship(A, "session A", "wt/jres", "wt/jres_s") == eJRes["id"],
              "_joined_entry_id_for_ship resolves two-branch ship entry ID")
        quiet(RB.leave, A, eJRes["id"])

        # Session links (2026-11-29): an entry records the session that joined it (first 8 hex digits of its id), so
        # the THEO sidebars show its place beside that session's name; --holder defaults to the session's own id.
        claude_id = "8D47B890-9ff4-4f0a-bc10-a9d88fd4a48e"
        agy_id = "6394e865-1111-2222-3333-444455556666"
        try:
            feature(appC, "wt/sl1", {"js/sl1.js": "sl1\n"})
            tick()
            eS1 = quiet(RB.join, C, holder="session C", summary="sl1", app_branch="wt/sl1")
            check("session" not in entry(C, eS1["id"]), "with no session id in the shell an entry records no session")
            os.environ["CLAUDE_CODE_SESSION_ID"] = claude_id
            tick()
            quiet(RB.join, C, holder="session C", summary="sl1", app_branch="wt/sl1")
            got = entry(C, eS1["id"])
            check(got.get("session") == {"provider": "claude", "id": "8d47b890"} and line_ids(C, "waiting").count(eS1["id"]) == 1,
                  "an unchanged rejoin by the same holder links an older entry, keeps its place, stores only 8 hex digits")
            os.environ.pop("CLAUDE_CODE_SESSION_ID")
            feature(appC, "wt/sl2", {"js/sl2.js": "sl2\n"})
            tick()
            eS2 = quiet(RB.join, C, holder="session C", summary="sl2", app_branch="wt/sl2")
            os.environ["CLAUDE_CODE_SESSION_ID"] = claude_id
            tick()
            quiet(RB.join, C, holder="session X", summary="sl2", app_branch="wt/sl2", force=True)
            check("session" not in entry(C, eS2["id"]), "a rejoin under another holder does not link the entry to this session")
            feature(appC, "wt/sl3", {"js/sl3.js": "sl3\n"})
            tick()
            eS3 = quiet(RB.join, C, holder="session C", summary="sl3", app_branch="wt/sl3")
            check(entry(C, eS3["id"]).get("session") == {"provider": "claude", "id": "8d47b890"},
                  "a new entry records the Claude session id from CLAUDE_CODE_SESSION_ID")
            feature(appC, "wt/sl4", {"js/sl4.js": "sl4\n"})
            tick()
            eS4 = quiet(RB.join, C, holder="agy-18509b2a (till-date)", summary="sl4", app_branch="wt/sl4")
            check("session" not in entry(C, eS4["id"]),
                  "an entry joined under a holder naming another session keeps that session's link, not this one's")
            # Every session that joined a change shows its pill (owner 2026-12-10): the session that ran a join under
            # another session's holder name, and the sessions of the older entries of the branch a join replaced
            # before they shipped, go to alsoSessions; `session` stays the owner's link.
            mine = {"provider": "claude", "id": "8d47b890"}
            check(entry(C, eS4["id"]).get("alsoSessions") == [mine],
                  "a join under a holder naming another session records the session that ran it in alsoSessions")
            check(entry(C, eS2["id"]).get("alsoSessions") == [mine] and line_ids(C, "waiting").count(eS2["id"]) == 1,
                  "another session joining the same commits again goes to alsoSessions, place kept")
            check("alsoSessions" not in entry(C, eS3["id"]) and "alsoSessions" not in entry(C, eS1["id"]),
                  "a join by the entry's own session records no alsoSessions")
            feature(appC, "wt/sl5", {"js/sl5.js": "sl5\n"})
            tick()
            eS5 = quiet(RB.join, C, holder="agy-45006ae6 (lions)", summary="sl5", app_branch="wt/sl5")
            RB._set_fields(C, eS5["id"], {"state": "left_out", "note": "merge clash"})
            os.environ["CLAUDE_CODE_SESSION_ID"] = "a4fe52ff-f919-4b32-a7a3-277aab06f96f"
            feature(appC, "wt/sl5", {"js/sl5.js": "sl5 fixed\n"})
            tick()
            eS5b = quiet(RB.join, C, holder="claude-a4fe52ff", summary="sl5", app_branch="wt/sl5", force=True)
            got5 = entry(C, eS5b["id"])
            check(eS5b["id"] != eS5["id"] and not entry(C, eS5["id"])
                  and got5.get("session") == {"provider": "claude", "id": "a4fe52ff"}
                  and got5.get("alsoSessions") == [{"provider": "antigravity", "id": "45006ae6"}, mine],
                  "a session taking over a left-out change keeps its earlier sessions (the holder's and the joiner's)")
            RB._set_fields(C, eS5b["id"], {"state": "shipped", "shippedVersion": "19.6.998", "shippedAt": RB.RL._iso(RB.RL._now())})
            os.environ["CLAUDE_CODE_SESSION_ID"] = claude_id
            feature(appC, "wt/sl5", {"js/sl5.js": "sl5 next\n"})
            tick()
            eS5c = quiet(RB.join, C, holder="claude-8d47b890", summary="sl5 next", app_branch="wt/sl5")
            check(not entry(C, eS5b["id"]) and "alsoSessions" not in entry(C, eS5c["id"]),
                  "a later change on the branch of a shipped entry starts clean: no alsoSessions carried")
            many = [{"provider": "claude", "id": f"{i:08x}"} for i in range(9)]
            check(RB._also_sessions(many[0], many + [{"provider": "claude", "id": "nothex!!"}, many[1]]) == many[1:7]
                  and RB._entry_sessions({"holder": "THEO hbdei (x)", "alsoSessions": [many[2], "bad", many[2]]}) == [many[2]],
                  "alsoSessions leaves out the owner, repeats and malformed items, and keeps at most 6")
            quiet(RB.leave, C, eS5c["id"], force=True)
            check(RB._session_for_holder("claude-8d47b890 (x)") == {"provider": "claude", "id": "8d47b890"}
                  and RB._session_for_holder("THEO hbdei (x)") == {"provider": "claude", "id": "8d47b890"},
                  "a holder naming this session, or no session, takes this session's id")
            check(RB.default_holder("wt/till-date") == "claude-8d47b890 (till-date)" and RB.default_holder() == "claude-8d47b890",
                  "the default holder is the session's provider, 8 hex digits and the branch slug")
            os.environ["ANTIGRAVITY_CONVERSATION_ID"] = agy_id
            os.environ["CLAUDE_PID"] = str(os.getpid())
            check(RB._own_session() == {"provider": "claude", "id": "8d47b890"},
                  "with both ids and the Claude process an ancestor, the Claude session wins")
            child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
            try:
                os.environ["CLAUDE_PID"] = str(child.pid)
                check(RB._own_session() == {"provider": "antigravity", "id": "6394e865"},
                      "a Claude id inherited from a process that is not an ancestor gives way to the Antigravity id")
            finally:
                child.kill()
                child.wait()
            os.environ.pop("CLAUDE_PID")
            os.environ["CLAUDE_CODE_SESSION_ID"] = "zz<script>"
            check(RB._own_session() == {"provider": "antigravity", "id": "6394e865"}, "a malformed id is ignored")
            os.environ["THEO_SESSION_ID"] = "ABCDEF01-2345"
            check(RB._own_session() == {"provider": "antigravity", "id": "abcdef01"},
                  "THEO_SESSION_ID wins over both; with no provider it is an Antigravity session")
            os.environ["THEO_SESSION_PROVIDER"] = "claude"
            check(RB._own_session() == {"provider": "claude", "id": "abcdef01"}, "THEO_SESSION_PROVIDER names the provider")
            for k in RB.SESSION_ENV:
                os.environ.pop(k, None)
            check(exits(RB.main, ["join", "--summary", "x", "--app-branch", "wt/a"]) == 2,
                  "join with no --holder and no session id in the shell stops with a usage error")
            for e in (eS1, eS2, eS3, eS4):
                quiet(RB.leave, C, e["id"], force=True)
        finally:
            for k in RB.SESSION_ENV:
                os.environ.pop(k, None)

        # 18. Progressive slot refill: when a picked entry conflicts, take() pulls waiting replacements up to cap
        # and stamps leftOutLockId so the blocking batch can be tracked.
        D_s = session(tmp, "R4")
        appD_s = D_s.parent / "isabi-app"
        feature(appA, "wt/refill1", {"js/refill_shared.js": "one\n"})
        feature(appB, "wt/refill2", {"js/refill_shared.js": "two\n"})
        feature(appC, "wt/refill3", {"js/refill3.js": "three\n"})
        feature(appD_s, "wt/refill4", {"js/refill4.js": "four\n"})
        tick()
        eR1 = quiet(RB.join, A, holder="session R1", summary="refill 1", app_branch="wt/refill1")
        tick()
        eR2 = quiet(RB.join, B, holder="session R2", summary="refill 2", app_branch="wt/refill2")
        tick()
        eR3 = quiet(RB.join, C, holder="session R3", summary="refill 3", app_branch="wt/refill3")
        tick()
        eR4 = quiet(RB.join, D_s, holder="session R4", summary="refill 4", app_branch="wt/refill4")
        tick()
        bRef = quiet(RB.take, A, holder="session R1", max_changes=3)
        r2_stored = entry(A, eR2["id"])
        check(
            [e["id"] for e in bRef["entries"]] == [eR1["id"], eR3["id"], eR4["id"]]
            and [x["id"] for x in bRef["left_out"]] == [eR2["id"]]
            and r2_stored.get("leftOutLockId") == bRef["lockId"]
            and line_ids(A, "waiting") == [eR1["id"], eR3["id"], eR4["id"]],
            "take(cap=3) progressively refills vacated conflict slot with #4 and stamps leftOutLockId",
        )
        quiet(RB.abort, A)
        for sess, ent in ((A, eR1), (B, eR2), (C, eR3), (D_s, eR4)):
            quiet(RB.leave, sess, ent["id"], force=True)

        # 19. build/sync_app.py AST union-merge for RELEASE_GATES / SEED_RELEASE_GATES + fail closed on non-gate edits
        git(seed, "fetch", "-q", "origin")
        git(seed, "checkout", "-q", "-B", "main", "origin/main")
        base_sync = (
            "RELEASE_GATES = [\n"
            "    ('isabi-app', 'build/verify_base.py', 'python'),\n"
            "]\n"
            "SEED_RELEASE_GATES = (\n"
            "    ('isabi-app', 'build/verify_base.py', 'python'),\n"
            ")\n"
        )
        put(seed / "build" / "sync_app.py", base_sync)
        git(seed, "add", "-A")
        git(seed, "commit", "-q", "-m", "seed sync_app")
        git(seed, "push", "-q", "origin", "HEAD:main")
        for repo_s, sbr, gpath, cmt in (
            (A, "wt/sa1", "build/verify_sa1.py", "gate one comment"),
            (B, "wt/sa2", "build/verify_sa2.py", "gate two comment"),
        ):
            git(repo_s, "fetch", "-q", "origin")
            git(repo_s, "checkout", "-q", "-B", sbr, "origin/main")
            put(
                repo_s / "build" / "sync_app.py",
                (
                    "RELEASE_GATES = [\n"
                    "    ('isabi-app', 'build/verify_base.py', 'python'),\n"
                    f"    ('isabi-app', '{gpath}', 'python'),  # {cmt}\n"
                    "]\n"
                    "SEED_RELEASE_GATES = (\n"
                    "    ('isabi-app', 'build/verify_base.py', 'python'),\n"
                    f"    ('isabi-app', '{gpath}', 'python'),  # {cmt}\n"
                    ")\n"
                ),
            )
            git(repo_s, "add", "-A")
            git(repo_s, "commit", "-q", "-m", sbr)
            git(repo_s, "push", "-q", "-f", "origin", sbr)
        tick()
        eSA1 = quiet(RB.join, A, holder="session SA1", summary="sync gate 1", site_branch="wt/sa1")
        tick()
        eSA2 = quiet(RB.join, B, holder="session SA2", summary="sync gate 2", site_branch="wt/sa2")
        tick()
        bSA = quiet(RB.take, A, holder="session SA1")
        merged_sa = text(A / "build" / "sync_app.py")
        check(
            [e["id"] for e in bSA["entries"]] == [eSA1["id"], eSA2["id"]]
            and not bSA["left_out"]
            and merged_sa.count("build/verify_sa1.py") == 2
            and merged_sa.count("build/verify_sa2.py") == 2
            and merged_sa.count("# gate one comment") == 2
            and merged_sa.count("# gate two comment") == 2,
            "build/sync_app.py AST union-merge merges concurrent RELEASE_GATES and SEED_RELEASE_GATES preserving comments",
        )
        quiet(RB.abort, A)
        quiet(RB.leave, A, eSA1["id"])
        quiet(RB.leave, B, eSA2["id"])

        for repo_s, sbr, tout in ((A, "wt/sa_bad1", "111"), (B, "wt/sa_bad2", "222")):
            git(repo_s, "fetch", "-q", "origin")
            git(repo_s, "checkout", "-q", "-B", sbr, "origin/main")
            put(repo_s / "build" / "sync_app.py", base_sync + f"SYNC_TIMEOUT_S = {tout}\n")
            git(repo_s, "add", "-A")
            git(repo_s, "commit", "-q", "-m", sbr)
            git(repo_s, "push", "-q", "-f", "origin", sbr)
        tick()
        eSB1 = quiet(RB.join, A, holder="session SB1", summary="sync bad 1", site_branch="wt/sa_bad1")
        tick()
        eSB2 = quiet(RB.join, B, holder="session SB2", summary="sync bad 2", site_branch="wt/sa_bad2")
        tick()
        bSB = quiet(RB.take, A, holder="session SB1")
        check(
            [e["id"] for e in bSB["entries"]] == [eSB1["id"]]
            and [x["id"] for x in bSB["left_out"]] == [eSB2["id"]],
            "build/sync_app.py non-gate edit conflict still fails closed and leaves second branch out",
        )
        quiet(RB.abort, A)
        quiet(RB.leave, A, eSB1["id"])
        quiet(RB.leave, B, eSB2["id"])

        # Pushed quiet entry (>3h without keepalive) ships cleanly in drive without needing --stopped-sessions
        feature(appB, "wt/st_owner", {"js/st_owner.js": "st_owner\n"})
        tick()
        eStOwner = quiet(RB.join, B, holder="session B", summary="quiet pushed entry", app_branch="wt/st_owner")
        tick(RB.STALE_AFTER_MIN * 60 + 60)
        old_spawn_lead = RB._spawn_lead
        lead_spawns = []
        RB._spawn_lead = lambda c, **kw: (
            lead_spawns.append((c, kw)),
            RB._set_fields(c, eStOwner["id"], {"state": "shipped", "shippedVersion": "19.6.999", "shippedBy": kw.get("holder", "driver A"), "shippedAt": RB.RL._iso(RB.RL._now())}),
            {"state": "SHIPPED", "version": "19.6.999", "entries": [eStOwner]},
        )[-1]
        try:
            st_no_opt = quiet(RB.drive, A, holder="driver A", batches=1, wait_s=0, stopped_sessions=False)
        finally:
            RB._spawn_lead = old_spawn_lead
        check(st_no_opt[0] == "DONE" and len(lead_spawns) == 1 and entry(A, eStOwner["id"]).get("state") == "shipped",
              "drive ships quiet pushed entries past 3h without requiring --stopped-sessions")
        quiet(RB.leave, B, eStOwner["id"])

        # Canonical batch release-log writing at done(), --log-note validation, and _release_log.mjs parity
        log_tmp = tmp / "rellog"
        log_tmp.mkdir()
        rel_log_lf = log_tmp / "ISABICommandReleasesReference.md"
        base_rel_header = "# ISABI Releases\n\n## v19.6.484 onward\n\n- **v19.6.100 Base (`0000000`, 2026-11-12):** seed.\n"
        rel_log_lf.write_bytes(base_rel_header.encode("utf-8"))
        os.environ[RB.RELEASE_LOG_ENV] = str(rel_log_lf)

        # Validation rejects missing #id, non-route unconditional #id, and oversized --log-note across join, preflight, and ship
        feature(appA, "wt/log_bad_id", {"index.html": INDEX + '<div id="realModal"></div>\n', "js/app.js": APP_JS})
        _, err_missing = raises(RB.join, A, holder="session LA", summary="bad id", app_branch="wt/log_bad_id",
                                log_note="uses `#ghostMissingId:conditional`")
        _, err_uncond = raises(RB.join, A, holder="session LA", summary="uncond modal", app_branch="wt/log_bad_id",
                               log_note="uses `#realModal`")
        _, err_big = raises(RB.join, A, holder="session LA", summary="too big", app_branch="wt/log_bad_id",
                            log_note="x" * (RB.MAX_LOG_NOTE_BYTES + 10))
        _, err_pf = raises(RB.preflight, A, holder="session LA", summary="pf bad id", app_branch="wt/log_bad_id",
                           log_note="uses `#ghostMissingId:conditional`")
        _, err_ship = raises(RB.ship, A, holder="session LA", summary="ship uncond", app_branch="wt/log_bad_id",
                             log_note="uses `#realModal`", wait_s=0)
        check("unknown id" in err_missing.lower() or "not in the web bundle" in err_missing,
              "join --log-note rejects #id absent from the branch web bundle")
        check(":conditional" in err_uncond,
              "join --log-note rejects unconditional non-route #id")
        check("exceeds" in err_big.lower(),
              "join --log-note rejects notes above MAX_LOG_NOTE_BYTES")
        check("not in the web bundle" in err_pf and ":conditional" in err_ship and not RL.read_remote_lock(A)[0],
              "preflight and ship reject bad/unconditional --log-note anchors before running suites or taking the lock")

        # Idempotent re-join updates logNote; 1-change shell batch writes single canonical line (<=2200 B)
        eL1 = quiet(RB.join, A, holder="session LA", summary="modal feature", app_branch="wt/log_bad_id",
                    log_note="initial `#realModal:conditional`")
        tick()
        eL1b = quiet(RB.join, A, holder="session LA", summary="modal feature", app_branch="wt/log_bad_id",
                     log_note="updated `#realModal:conditional` with colour `#B0244A` — arrow → note")
        check(eL1b["id"] == eL1["id"] and eL1b.get("logNote") == "updated `#realModal:conditional` with colour `#B0244A` - arrow to note",
              "idempotent re-join normalizes punctuation, skips hex colours, and updates logNote")
        quiet(RB.take, A, holder="session LA")
        vL1 = release_as_leader(A)
        bL1 = quiet(RB.done, A)
        txtL1 = rel_log_lf.read_bytes().decode("utf-8")
        first_entry_L1 = next((l for l in txtL1.splitlines() if l.startswith(f"- **v{vL1} ")), "")
        check(
            bL1.get("releaseLogWritten") is True
            and entry(A, eL1["id"]).get("releaseLogWritten") is True
            and bool(first_entry_L1)
            and "`#realModal:conditional`" in first_entry_L1
            and len(first_entry_L1.encode("utf-8")) <= RB.MAX_RELEASE_LOG_LINE_BYTES
            and "\u2014" not in first_entry_L1
            and "\u2192" not in first_entry_L1,
            "done writes 1-line canonical release-log entry and stamps releaseLogWritten on entry",
        )
        # Idempotency check if _write_batch_release_log runs twice for same site_tip
        before_idem = rel_log_lf.read_bytes()
        site_tip_L1 = git(A, "rev-parse", "origin/main")
        app_tip_L1 = git(appA, "rev-parse", "origin/main")
        check(
            RB._write_batch_release_log(A, appA, bL1, bL1["entries"], shell=vL1, site_tip=site_tip_L1, app_tip=app_tip_L1, quiet=True) is True
            and rel_log_lf.read_bytes() == before_idem,
            "_write_batch_release_log is idempotent for the same commit/version",
        )
        quiet(RB.leave, A, eL1["id"])

        # 3-change shell batch writes header + 3 indented sub-bullets, demotes legacy bad #id, preserves CRLF, passes verify_release_log_sync.mjs
        rel_log_crlf = log_tmp / "ISABICommandReleasesReference_crlf.md"
        rel_log_crlf.write_bytes(base_rel_header.replace("\n", "\r\n").encode("utf-8"))
        os.environ[RB.RELEASE_LOG_ENV] = str(rel_log_crlf)
        feature(appA, "wt/log_m1", {"index.html": INDEX + '<div data-view="m1View"></div><div id="m1Modal"></div>\n', "js/m1.js": "m1\n"})
        feature(appB, "wt/log_m2", {"js/m2.js": "const legacyModal = 'legacyModal';\n"})
        feature(A, "wt/log_m3", {"functions/m3.js": "m3\n"})
        tick()
        em1 = quiet(RB.join, A, holder="claude-11111111", summary="first `#m1View` change", app_branch="wt/log_m1",
                    log_note="opens `#m1Modal:conditional`")
        tick()
        em2 = quiet(RB.join, B, holder="agy-22222222", summary="second legacy summary", app_branch="wt/log_m2",
                    gates=["isabi-app: node build/verify_b.mjs"] if (appB / "build" / "verify_b.mjs").exists() else [])
        RB._set_fields(B, em2["id"], {"summary": "legacy `#staleBadId` and `#legacyModal`"})
        tick()
        em3 = quiet(RB.join, A, holder="claude-33333333", summary="third site helper", site_branch="wt/log_m3")
        quiet(RB.take, A, holder="claude-11111111")
        vM3 = release_as_leader(A)
        bM3 = quiet(RB.done, A)
        rawM3 = rel_log_crlf.read_bytes()
        txtM3 = rawM3.decode("utf-8")
        linesM3 = txtM3.split("\r\n")
        sync_gate_res = subprocess.run(
            ["node", str(BUILD / "verify_release_log_sync.mjs")],
            cwd=str(BUILD.parent),
            env={**os.environ, "THEO_RELEASE_LOG": str(rel_log_crlf)},
            capture_output=True,
            text=True,
        )
        hdrM3 = next((l for l in linesM3 if l.startswith(f"- **v{vM3} Batch of 3 ")), "")
        check(
            bM3.get("releaseLogWritten") is True
            and all(entry(A, eid).get("releaseLogWritten") is True for eid in (em1["id"], em2["id"], em3["id"]))
            and b"\n" not in rawM3.replace(b"\r\n", b"")
            and bool(hdrM3)
            and sum(1 for l in linesM3 if l.startswith("  - **")) == 3
            and "`#m1View`" in txtM3
            and "`#m1Modal:conditional`" in txtM3
            and "`#staleBadId`" not in txtM3
            and "`staleBadId`" in hdrM3
            and "`staleBadId`" in txtM3
            and "`#legacyModal`" not in hdrM3
            and "`#legacyModal:conditional`" in hdrM3
            and "`#legacyModal:conditional`" in txtM3
            and all(len(l.encode("utf-8")) <= RB.MAX_RELEASE_LOG_LINE_BYTES for l in linesM3)
            and sync_gate_res.returncode == 0,
            "3-change batch writes header + 3 sub-bullets, sanitizes legacy #id and unconditional #id in header+child, preserves CRLF, and passes verify_release_log_sync.mjs",
        )
        quiet(RB.leave, A, em1["id"])
        quiet(RB.leave, B, em2["id"])
        quiet(RB.leave, A, em3["id"])

        # Site-only batch + missing log path fallback leaves releaseLogWritten unset and releases lock
        feature(A, "wt/log_site_only", {"functions/rlog_so.js": "rlog_so\n"})
        tick()
        es1 = quiet(RB.join, A, holder="session SO", summary="site-only helper", site_branch="wt/log_site_only")
        quiet(RB.take, A, holder="session SO")
        git(A, "commit", "--allow-empty", "-q", "-m", "site-only deploy")
        quiet(RL.claim_deploy, A, git(A, "rev-parse", "HEAD"), "site-only")
        git(A, "push", "-q", "origin", "HEAD:main")
        bs1 = quiet(RB.done, A)
        check(
            bs1.get("releaseLogWritten") is True
            and "Site / release update, no shell change" in rel_log_crlf.read_text(encoding="utf-8"),
            "site-only batch writes no-shell-change canonical release-log entry",
        )
        quiet(RB.leave, A, es1["id"])

        os.environ[RB.RELEASE_LOG_ENV] = str(log_tmp / "does-not-exist.md")
        feature(A, "wt/log_missing_file", {"functions/rlog_mf.js": "rlog_mf\n"})
        tick()
        emiss = quiet(RB.join, A, holder="session MF", summary="missing log file", site_branch="wt/log_missing_file")
        quiet(RB.take, A, holder="session MF")
        git(A, "commit", "--allow-empty", "-q", "-m", "missing log deploy")
        quiet(RL.claim_deploy, A, git(A, "rev-parse", "HEAD"), "missing log")
        git(A, "push", "-q", "origin", "HEAD:main")
        bmiss = quiet(RB.done, A)
        check(
            bmiss.get("releaseLogWritten") is False
            and entry(A, emiss["id"]).get("releaseLogWritten") is None
            and not RL.read_remote_lock(A)[0],
            "missing release-log file falls back gracefully (releaseLogWritten False, lock released)",
        )
        quiet(RB.leave, A, emiss["id"])

        # Bad UTF-8 bytes in release log and git/bundle inspection BatchError in done() both fall back non-throwing and free lock
        bad_utf8_log = log_tmp / "bad_utf8.md"
        bad_utf8_log.write_bytes(b"# Releases\n\xff\xfe\n")
        os.environ[RB.RELEASE_LOG_ENV] = str(bad_utf8_log)
        feature(A, "wt/log_bad_utf8", {"functions/rlog_bu.js": "rlog_bu\n"})
        tick()
        ebu = quiet(RB.join, A, holder="session BU", summary="bad utf8 fallback", site_branch="wt/log_bad_utf8")
        quiet(RB.take, A, holder="session BU")
        git(A, "commit", "--allow-empty", "-q", "-m", "bad utf8 deploy")
        quiet(RL.claim_deploy, A, git(A, "rev-parse", "HEAD"), "bad utf8")
        git(A, "push", "-q", "origin", "HEAD:main")
        bbu = quiet(RB.done, A)
        check(
            bbu.get("releaseLogWritten") is False
            and entry(A, ebu["id"]).get("state") == "shipped"
            and entry(A, ebu["id"]).get("releaseLogWritten") is None
            and not RL.read_remote_lock(A)[0],
            "bad UTF-8 bytes in release log fall back non-throwing at done() and release lock",
        )
        quiet(RB.leave, A, ebu["id"])

        os.environ[RB.RELEASE_LOG_ENV] = str(rel_log_lf)
        feature(A, "wt/log_git_err", {"functions/rlog_ge.js": "rlog_ge\n"})
        tick()
        ege = quiet(RB.join, A, holder="session GE", summary="git err fallback", site_branch="wt/log_git_err")
        RB._set_fields(A, ege["id"], {"summary": "legacy `#someId` with git err"})
        quiet(RB.take, A, holder="session GE")
        git(A, "commit", "--allow-empty", "-q", "-m", "git err deploy")
        quiet(RL.claim_deploy, A, git(A, "rev-parse", "HEAD"), "git err")
        git(A, "push", "-q", "origin", "HEAD:main")
        orig_tokens_fn = RB._web_bundle_tokens_and_routes
        RB._web_bundle_tokens_and_routes = lambda *a, **k: (_ for _ in ()).throw(RB.BatchError("simulated git failure"))
        try:
            bge = quiet(RB.done, A)
        finally:
            RB._web_bundle_tokens_and_routes = orig_tokens_fn
        check(
            bge.get("releaseLogWritten") is False
            and entry(A, ege["id"]).get("state") == "shipped"
            and entry(A, ege["id"]).get("releaseLogWritten") is None
            and not RL.read_remote_lock(A)[0],
            "BatchError during bundle inspection in done() falls back non-throwing and releases lock",
        )
        quiet(RB.leave, A, ege["id"])
        os.environ[RB.RELEASE_LOG_ENV] = "off"

        # Auto-delete shipped origin/wt/* branches in done() while keeping waiting/left_out/moved branches
        sha_pw = feature(appB, "wt/prune_wait", {"js/pw.js": "pw\n"})
        sha_pa = feature(appA, "wt/prune_app", {"js/pa.js": "pa\n", "js/app.js": APP_JS.replace("line9\n", "line9 PA\n")})
        sha_ps = feature(A, "wt/prune_site", {"functions/ps.js": "ps\n"})
        sha_pl = feature(appC, "wt/prune_leftout", {"js/app.js": APP_JS.replace("line9\n", "line9 PL\n")})
        sha_pm = feature(appD, "wt/prune_moved", {"js/pm.js": "pm1\n"})
        tick()
        e_pa = quiet(RB.join, A, holder="session PA", summary="prune app+site", app_branch="wt/prune_app", site_branch="wt/prune_site")
        tick()
        e_pm = quiet(RB.join, D, holder="session PM", summary="prune moved", app_branch="wt/prune_moved")
        tick()
        e_pl = quiet(RB.join, C, holder="session PL", summary="prune leftout", app_branch="wt/prune_leftout")
        tick()
        b_pr = quiet(RB.take, A, holder="session PA")
        # Now join a new waiting branch and push a new commit onto wt/prune_moved before done() runs
        e_pw = quiet(RB.join, B, holder="session PW", summary="prune wait", app_branch="wt/prune_wait")
        git(appD, "checkout", "-q", "wt/prune_moved")
        put(appD / "js" / "pm.js", "pm2\n")
        git(appD, "commit", "-q", "-am", "new unshipped commit on moved branch")
        git(appD, "push", "-q", "origin", "wt/prune_moved")
        sha_pm_new = git(appD, "rev-parse", "HEAD")
        release_as_leader(A)
        tick()
        b_done_pr = quiet(RB.done, A)
        rem_app_pr = git(appA, "ls-remote", "--heads", "origin", "wt/*")
        rem_site_pr = git(A, "ls-remote", "--heads", "origin", "wt/*")
        check(
            "wt/prune_app" not in rem_app_pr
            and "wt/prune_site" not in rem_site_pr
            and "wt/prune_wait" in rem_app_pr
            and "wt/prune_leftout" in rem_app_pr
            and entry(A, e_pl["id"]).get("state") == "left_out"
            and "wt/prune_moved" in rem_app_pr
            and sha_pm_new in rem_app_pr
            and not RL.read_remote_lock(A)[0]
            and "wt/prune_app" in (b_done_pr.get("prunedBranches") or {}).get("isabi-app", [])
            and "wt/prune_site" in (b_done_pr.get("prunedBranches") or {}).get("isabi", []),
            "done() auto-deletes shipped origin/wt/* branches and preserves waiting, left_out, and moved branches via lease",
        )
        # Re-joining an already-shipped local branch whose origin/wt/* was pruned reports already on main
        _, err_rejoin_pruned = raises(RB.join, A, holder="session PA", summary="rejoin pruned", app_branch="wt/prune_app")
        check(
            "already on origin/main" in err_rejoin_pruned,
            "join on already-shipped local branch whose origin/wt/* was pruned still reports already on origin/main",
        )
        quiet(RB.leave, B, e_pw["id"])
        quiet(RB.leave, C, e_pl["id"])
        for eid_done in (e_pa["id"], e_pm["id"]):
            if eid_done in line_ids(A):
                quiet(RB.leave, A, eid_done)

        # ---- Asia/Beirut twice-daily release windows (--windowed / --polish, --urgent, --flush-window) ----
        beirut_tz = RB._beirut_tz()
        t_pre6 = dt.datetime(2026, 12, 6, 4, 30, tzinfo=beirut_tz).astimezone(dt.timezone.utc)
        t_in6 = dt.datetime(2026, 12, 6, 6, 30, tzinfo=beirut_tz).astimezone(dt.timezone.utc)
        t_mid = dt.datetime(2026, 12, 6, 11, 0, tzinfo=beirut_tz).astimezone(dt.timezone.utc)
        t_in14 = dt.datetime(2026, 12, 6, 14, 45, tzinfo=beirut_tz).astimezone(dt.timezone.utc)
        t_late = dt.datetime(2026, 12, 6, 17, 0, tzinfo=beirut_tz).astimezone(dt.timezone.utc)
        in_pre6, nx_pre6 = RB.beirut_release_window(t_pre6)
        in_in6, _ = RB.beirut_release_window(t_in6)
        in_mid, nx_mid = RB.beirut_release_window(t_mid)
        in_in14, _ = RB.beirut_release_window(t_in14)
        in_late, nx_late = RB.beirut_release_window(t_late)
        check(
            not in_pre6 and nx_pre6.astimezone(beirut_tz).hour == 6
            and in_in6
            and not in_mid and nx_mid.astimezone(beirut_tz).hour == 14
            and in_in14
            and not in_late and nx_late.astimezone(beirut_tz).hour == 6 and nx_late.astimezone(beirut_tz).date() == dt.date(2026, 12, 7),
            "beirut_release_window opens at 06:00 and 14:00 Asia/Beirut for 90 min and targets next window outside",
        )

        # Solo --windowed entry is held outside the window, rides behind urgent entry, and releases on wake past windowAfter or flush_window
        w_held = {"id": "win-1", "windowed": True, "windowAfter": RB.RL._iso(nx_mid), "ticket": {"waived": True}}
        w_urgent = {"id": "urg-1", "ticket": {"waived": True}}
        check(
            RB._hold_pick(A, appA, [w_held], fetch=False, now=t_mid) == []
            and [e["id"] for e in RB._hold_pick(A, appA, [w_held], fetch=False, now=t_in14)] == ["win-1"]
            and [e["id"] for e in RB._hold_pick(A, appA, [w_held], fetch=False, now=t_late)] == ["win-1"]
            and [e["id"] for e in RB._hold_pick(A, appA, [w_held], fetch=False, flush_window=True, now=t_mid)] == ["win-1"]
            and [e["id"] for e in RB._hold_pick(A, appA, [w_held, w_urgent], fetch=False, now=t_mid)] == ["urg-1", "win-1"],
            "_hold_pick holds solo --windowed polish outside window, prioritizes urgent, catches up on wake, and honours flush_window",
        )

        # Fallback timezone DST rules (EET UTC+2 in winter, EEST UTC+3 in summer) and CLI mutual exclusion
        fb = RB._BeirutFallbackTz()
        dt_win = dt.datetime(2026, 12, 6, 12, 0, tzinfo=dt.timezone.utc).astimezone(fb)
        dt_sum = dt.datetime(2026, 7, 15, 12, 0, tzinfo=dt.timezone.utc).astimezone(fb)
        cli_rc = None
        try:
            with contextlib.redirect_stderr(io.StringIO()):
                RB.main(["join", "--holder", "h", "--summary", "s", "--app-branch", "wt/x", "--windowed", "--urgent"])
        except SystemExit as exc:
            cli_rc = exc.code
        check(
            dt_win.utcoffset() == dt.timedelta(hours=2)
            and dt_sum.utcoffset() == dt.timedelta(hours=3)
            and cli_rc == 2,
            "Beirut fallback tz honors EET/EEST DST and CLI rejects --windowed + --urgent",
        )

        # Full repo lifecycle outside Beirut window: WINDOWED ship, poll_once, take starvation guard, drop refill guard, solo skip, flush_window, urgent upgrade
        orig_rl_now = RL._now
        win_now = [t_mid]
        RL._now = lambda: win_now[0]
        def _win_tick(sec: int = 2) -> None:
            win_now[0] = win_now[0] + dt.timedelta(seconds=sec)
        win_clean_ids = []
        try:
            feature(appA, "wt/win_1", {"js/win1.js": "win1\n"})
            feature(appB, "wt/win_2", {"js/win2.js": "win2\n"})
            feature(appC, "wt/win_3", {"js/win3.js": "win3\n"})
            feature(appD, "wt/urg_4", {"js/urg4.js": "urg4\n"})
            _win_tick()
            st_w1, msg_w1, _ = RB.ship(A, holder="win1", summary="windowed polish 1", app_branch="wt/win_1", wait_s=0, quiet=True, windowed=True)
            e_w1 = next(x for x in RB.read_line(A) if x.get("app", {}).get("branch") == "wt/win_1")
            win_clean_ids.append(e_w1["id"])
            st_poll_w, msg_poll_w, _ = RB.poll_once(A, e_w1["id"])
            b_empty = quiet(RB.take, A, holder="drv", flush_window=False)
            drv_st, drv_msg = RB.drive(A, holder="drv", flush_window=False, quiet=True)
            check(
                st_w1 == "WINDOWED"
                and "Asia/Beirut" in msg_w1
                and st_poll_w == "WAITING"
                and "Asia/Beirut release window" in msg_poll_w
                and "shares unreleased commits" not in msg_poll_w
                and b_empty["entries"] == []
                and not RL.read_remote_lock(A)[0]
                and drv_st == "HELD"
                and "Asia/Beirut window" in drv_msg,
                "lone --windowed change returns WINDOWED on ship, accurate poll_once, empty take, and HELD on drive",
            )

            _win_tick()
            e_w2 = quiet(RB.join, B, holder="win2", summary="windowed polish 2", app_branch="wt/win_2", windowed=True)
            win_clean_ids.append(e_w2["id"])
            _win_tick()
            e_w3 = quiet(RB.join, C, holder="win3", summary="windowed polish 3", app_branch="wt/win_3", windowed=True)
            win_clean_ids.append(e_w3["id"])
            _win_tick()
            e_u4 = quiet(RB.join, D, holder="urg4", summary="urgent hotfix 4", app_branch="wt/urg_4")
            win_clean_ids.append(e_u4["id"])
            b_mix = quiet(RB.take, A, holder="drv", max_changes=3)
            mix_ids = [x["id"] for x in b_mix["entries"]]
            b_drop = quiet(RB.drop, A, e_u4["id"], reason="unit test drop", reset=True)
            check(
                mix_ids == [e_u4["id"], e_w1["id"], e_w2["id"]]
                and b_drop["entries"] == []
                and not RL.read_remote_lock(A)[0],
                "non-windowed urgent change leads ahead of 3 queued --windowed entries (no starvation), and dropping urgent never leaves windowed-only batch",
            )

            # Solo --windowed entry ahead of non-windowed entry is skipped outside window; flush_window ships windowed pool; urgent clears windowed flags
            feature(appB, "wt/win_solo", {"js/winsolo.js": "winsolo\n"})
            feature(appC, "wt/urg_5", {"js/urg5.js": "urg5\n"})
            _win_tick()
            e_ws = quiet(RB.join, B, holder="wins", summary="windowed solo", app_branch="wt/win_solo", windowed=True, solo=True)
            win_clean_ids.append(e_ws["id"])
            _win_tick()
            e_u5 = quiet(RB.join, C, holder="urg5", summary="urgent 5", app_branch="wt/urg_5")
            win_clean_ids.append(e_u5["id"])
            b_solo_skip = quiet(RB.take, A, holder="drv")
            skip_ids = [x["id"] for x in b_solo_skip["entries"]]
            quiet(RB.abort, A)
            quiet(RB.leave, C, e_u5["id"])
            quiet(RB.leave, B, e_ws["id"])
            b_flush = quiet(RB.take, A, holder="drv", flush_window=True)
            flush_ids = [x["id"] for x in b_flush["entries"]]
            quiet(RB.abort, A)
            e_w1_urg = quiet(RB.join, A, holder="win1", summary="windowed polish 1", app_branch="wt/win_1", urgent=True)
            check(
                e_u5["id"] in skip_ids and e_ws["id"] not in skip_ids
                and len(flush_ids) >= 2 and e_w1["id"] in flush_ids
                and not e_w1_urg.get("windowed") and not e_w1_urg.get("windowAfter"),
                "solo --windowed waits past urgent outside window, flush_window=True leads windowed entries, and --urgent clears window hold",
            )
        finally:
            RL._now = orig_rl_now
            if RL.read_remote_lock(A)[0]:
                quiet(RB.abort, A)
            for eid_wc in win_clean_ids:
                if eid_wc in line_ids(A):
                    quiet(RB.leave, A, eid_wc, force=True)

        # No batch is led from the PC's main isabi checkout (owner 2026-12-08, idea #3 of the Ship next hand-off): take
        # refuses there with the way out, and takes nothing; another worktree of the same PC leads as before; the owner's
        # --in-main-checkout lets it lead there anyway; a batch already led there still finishes.
        mc_keys = (RB.MAIN_CHECKOUT_ENV, RB.LEAD_IN_MAIN_CHECKOUT_ENV)
        mc_saved = {k: os.environ.get(k) for k in mc_keys}
        mc_ids: list[str] = []
        try:
            for k in mc_keys:
                os.environ.pop(k, None)
            feature(appB, "wt/main_co", {"js/mainco.js": "mainco\n"})
            tick()
            e_mc = quiet(RB.join, B, holder="mainco", summary="main checkout change", app_branch="wt/main_co")
            mc_ids.append(e_mc["id"])
            os.environ[RB.MAIN_CHECKOUT_ENV] = str(A)
            kind_mc, err_mc = raises(RB.take, A, holder="drv")
            check(kind_mc == "BatchError" and "main isabi checkout" in err_mc and "--in-main-checkout" in err_mc
                  and "~/.theo/wt/" in err_mc and not RL.read_remote_lock(A)[0] and not RB._local_json(A, RB.BATCH_FILE)
                  and e_mc["id"] in line_ids(A, "waiting"),
                  "take refuses in the PC's main isabi checkout, says where to lead from, and takes no lock")
            b_wt = quiet(RB.take, C, holder="drv")
            check([x["id"] for x in b_wt["entries"]] == [e_mc["id"]],
                  "another worktree of the same PC leads the same change as before")
            quiet(RB.abort, C)
            os.environ[RB.MAIN_CHECKOUT_ENV] = str(A) + os.sep   # the same folder, written another way
            check("main isabi checkout" in raises(RB.take, A, holder="drv")[1],
                  "the main checkout is recognised however its path is written")
            os.environ[RB.LEAD_IN_MAIN_CHECKOUT_ENV] = "1"
            b_own = quiet(RB.take, A, holder="drv")
            check([x["id"] for x in b_own["entries"]] == [e_mc["id"]] and RL.read_remote_lock(A)[0],
                  "--in-main-checkout (the owner's word) leads from the main checkout anyway")
            os.environ.pop(RB.LEAD_IN_MAIN_CHECKOUT_ENV, None)
            check(RB._local_json(A, RB.BATCH_FILE).get("lockId") and not RB._main_checkout_refusal(C),
                  "a batch already led from the main checkout stays its own, and other worktrees are never refused")
            quiet(RB.abort, A)
            src_mc = (BUILD / "release_batch.py").read_text(encoding="utf-8")
            check(all(f"_add_main_checkout_arg({p})" in src_mc for p in ("sh", "t", "ld", "dv"))
                  and "os.environ[LEAD_IN_MAIN_CHECKOUT_ENV] = \"1\"" in src_mc,
                  "ship, take, lead and drive take --in-main-checkout, and it reaches take")
        finally:
            for k, v in mc_saved.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v
            if RL.read_remote_lock(A)[0]:
                quiet(RB.abort, A)
            for eid_mc in mc_ids:
                if eid_mc in line_ids(A):
                    quiet(RB.leave, A, eid_mc, force=True)
    finally:
        for k, v in saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        shutil.rmtree(tmp, ignore_errors=True)

    exact = subprocess.run([sys.executable, "-B", str(BUILD / "verify_tools_exact.py")], cwd=BUILD)
    check(exact.returncode == 0, "exact tools lane publishes only pinned commits and stops on drift")

    failed = [n for ok, n in RESULTS if not ok]
    print(f"\n{len(RESULTS) - len(failed)}/{len(RESULTS)} checks passed")
    for n in failed:
        print(f"FAILED: {n}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
