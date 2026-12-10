"""Gate: the owner's priority jump of build/release_batch.py (owner 2026-12-08: "build them both").

The line is first come, first served. On the owner's word one waiting change goes first, in a batch of its own:
`ship --priority` / `join --priority` when it joins, `prioritize --id <entry>` for one already in line (the THEO phone
app's Ship Next), and its preflight goes ahead of other sessions' for the host slot. This gate proves, on real git:
  first      a marked change is first in line order itself, so every reader of the line agrees (who leads next, the
             place a session is told, the batch a leader takes), and it ships alone
  bounded    at most PRIORITY_MAX changes carry the mark, in the order they were given it; nothing that protects the
             line is waived (the entry ticket, a batch being released, --windowed cannot be combined with it)
  undone     `prioritize --off` puts the change back where it joined, and leaves a --solo change solo
  carried    the mark is for the change: it carries over to the fix that replaces a left-out or waiting entry

Offline, like verify_release_batch_cap.py (whose helpers it uses): two bare repositories in a temp folder stand in for
isabi and isabi-app; each session is a pair of clones. Never touches the real remotes, this checkout or Cloudflare.
Run: python build/verify_release_priority.py      (exit 1 with every failed check named)
"""
from __future__ import annotations

import contextlib
import io
import os
import pathlib
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time

sys.stdout.reconfigure(encoding="utf-8")
BUILD = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(BUILD))

from _wsl_fast import maybe_reexec_in_wsl  # noqa: E402

maybe_reexec_in_wsl(__file__, __name__)

import release_batch as RB  # noqa: E402
import release_lock as RL  # noqa: E402
import verify_release_batch as V  # noqa: E402

check, git, tick, quiet, raises, put = V.check, V.git, V.tick, V.quiet, V.raises, V.put
ENV_KEYS = ("ISABI_RELEASE_LOCK", "ISABI_RELEASE_BACKEND", "ISABI_RELEASE_API_URL", RB.MAX_BATCH_ENV, RB.TICKETS_ENV,
            RB.PREFLIGHT_THROTTLE_ENV, RB.PREFLIGHT_MAX_ENV, V.NOW, V.LIVE, *V.IDENT)


def ids(batch: dict, key: str = "entries") -> list[str]:
    return [e["id"] for e in batch.get(key) or []]


def said(fn, *a, **k) -> tuple[object, str]:
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(buf):
        out = fn(*a, **k)
    return out, buf.getvalue()


def main() -> int:  # noqa: PLR0915
    tmp = pathlib.Path(tempfile.mkdtemp(prefix="isabi-release-priority-"))
    saved = {k: os.environ.get(k) for k in ENV_KEYS}
    for k in ("ISABI_RELEASE_LOCK", "ISABI_RELEASE_BACKEND", "ISABI_RELEASE_API_URL", RB.MAX_BATCH_ENV,
              RB.PREFLIGHT_THROTTLE_ENV, RB.PREFLIGHT_MAX_ENV):
        os.environ.pop(k, None)
    os.environ.update(V.IDENT)
    os.environ[V.LIVE] = "19.6.100"
    tick()
    try:
        for name in ("isabi.git", "isabi-app.git"):
            git(tmp, "init", "-q", "--bare", "-b", "main", str(tmp / name))
        seed = V.session(tmp, "seed")
        seed_app = seed.parent / "isabi-app"
        for rel, body in (("sw.js", V.SW), ("index.html", V.INDEX), ("manifest.json", V.MANIFEST), ("js/app.js", V.APP_JS)):
            put(seed_app / rel, body)
        for rel, body in (("app/sw.js", V.SW), ("functions/_lib/deployed_shell.js", "export const DEPLOYED_SHELL_VER = '19.6.100';\n"),
                          ("functions/api.js", V.API_JS)):
            put(seed / rel, body)
        for repo in (seed_app, seed):
            git(repo, "add", "-A")
            git(repo, "commit", "-q", "-m", "seed")
            git(repo, "push", "-q", "origin", "HEAD:main")
        S = [V.session(tmp, f"S{i}") for i in range(1, 7)]
        apps = [s.parent / "isabi-app" for s in S]

        def join(i: int, name: str, **kw) -> dict:
            """Session i (1-based) pushes a change in its own file and joins the line."""
            V.feature(apps[i - 1], f"wt/{name}", {f"js/{name}.js": f"{name}\n"})
            tick()
            return quiet(RB.join, S[i - 1], holder=f"session {i}", summary=f"{name} change", app_branch=f"wt/{name}", **kw)

        def finish(i: int) -> None:
            V.release_as_leader(S[i - 1])
            tick()
            quiet(RB.done, S[i - 1])

        def waiting() -> list[str]:
            return V.line_ids(S[0], "waiting")

        # ------------------------------------------------------------------ 1. the order of the line itself
        a, b, c, d = join(1, "a"), join(2, "b"), join(3, "c"), join(4, "d")
        check(waiting() == [a["id"], b["id"], c["id"], d["id"]] and RB.PRIORITY_MAX == 3,
              "1 without a mark the line is first come, first served")
        tick()
        got, out = said(RB.prioritize, S[5], d["id"], by="owner (test)")
        e_d = V.entry(S[0], d["id"])
        check(waiting() == [d["id"], a["id"], b["id"], c["id"]] and e_d.get("solo") is True
              and (e_d.get("priority") or {}).get("by") == "owner (test)" and (e_d.get("priority") or {}).get("soloBefore") is False
              and "is 1 of 4 in line now" in out and "batch of its own" in out and got["id"] == d["id"] and "_sha" not in got,
              "1 prioritize puts the last change first in line, marks it for a batch of its own, and says where it stands")
        st_d, msg_d, _f = RB.poll_once(S[3], d["id"])
        st_a, msg_a, _f = RB.poll_once(S[0], a["id"])
        check(st_d == "TURN" and "first in line" in msg_d and st_a == "WAITING" and "2 of 4 in line" in msg_a,
              "1 every session reads the same order: the marked change leads next, the one that was first is told it is second")
        _st, out = said(lambda: RB._print_status(RB.status(S[0])))
        first_line = next((ln for ln in out.splitlines() if ln.strip().startswith("1. ")), "")
        check(d["id"] in first_line and "PRIORITY" in first_line and "by owner (test)" in first_line,
              "1 status lists it first and says on whose word")
        got2, out2 = said(RB.prioritize, S[5], d["id"], by="someone else")
        check((V.entry(S[0], d["id"]).get("priority") or {}).get("by") == "owner (test)" and "first in line already" in out2,
              "1 marking it a second time changes nothing (the first word stands)")

        # ------------------------------------------------------------------ 2. it ships alone, the rest keep their order
        tick()
        b1 = quiet(RB.take, S[0], holder="session 1")   # the session whose own change was first leads
        check(ids(b1) == [d["id"]] and b1.get("solo") is True and V.entry(S[0], a["id"]).get("state") == "waiting"
              and not V.entry(S[0], a["id"]).get("batch"),
              "2 whoever leads next takes the marked change alone: not even the leader's own change rides with it")
        err = raises(RB.prioritize, S[5], d["id"], off=True)[1]
        check("in the batch being released now" in err, "2 a change that is going out already is left alone (mark neither set nor taken off)")
        finish(1)
        check(V.entry(S[0], d["id"]).get("state") == "shipped" and waiting() == [a["id"], b["id"], c["id"]]
              and RL.read_remote_lock(S[0]) == ("", {}),
              "2 it ships, and the line behind it is as it was")

        # ------------------------------------------------------------------ 3. several marks: in the order given; a limit
        e, f, g = join(4, "e"), join(5, "f"), join(6, "g")
        tick()
        quiet(RB.prioritize, S[5], c["id"], by="owner")
        tick()
        quiet(RB.prioritize, S[5], a["id"], by="owner")
        check(waiting() == [c["id"], a["id"], b["id"], e["id"], f["id"], g["id"]],
              "3 two marked changes stand in the order they were marked, not in the order they joined")
        tick()
        quiet(RB.prioritize, S[5], g["id"], by="owner")
        err = raises(RB.prioritize, S[5], f["id"], by="owner")[1]
        check(f"{RB.PRIORITY_MAX} is the most at once" in err and c["id"] in err and "prioritize --id <entry> --off" in err
              and not V.entry(S[0], f["id"]).get("priority"),
              f"3 a mark above the limit of {RB.PRIORITY_MAX} is refused, naming the ones that carry it and the way on")
        V.feature(apps[2], "wt/h", {"js/h.js": "h\n"})
        tick()
        err = raises(RB.join, S[2], holder="session 3", summary="h change", app_branch="wt/h", priority=True)[1]
        check("is the most at once" in err and not any(x.get("summary") == "h change" for x in RB.read_line(S[0])),
              "3 join --priority above the limit is refused before the change joins the line")

        # ------------------------------------------------------------------ 4. taken off again
        tick()
        got, out = said(RB.prioritize, S[5], g["id"], off=True)
        e_g = V.entry(S[0], g["id"])
        check(not e_g.get("priority") and not e_g.get("solo") and waiting() == [c["id"], a["id"], b["id"], e["id"], f["id"], g["id"]]
              and "stands where it joined the line" in out,
              "4 prioritize --off: the change is back where it joined, and no longer asks for a batch of its own")
        _got, out = said(RB.prioritize, S[5], g["id"], off=True)
        check("nothing to take off" in out, "4 taking off a mark that is not there changes nothing")
        s = join(3, "s", solo=True)
        tick()
        quiet(RB.prioritize, S[5], s["id"], by="owner")
        tick()
        quiet(RB.prioritize, S[5], s["id"], off=True)
        check(V.entry(S[0], s["id"]).get("solo") is True and not V.entry(S[0], s["id"]).get("priority"),
              "4 a change that joined --solo is still solo after its mark is taken off")
        quiet(RB.leave, S[2], s["id"])
        s2 = join(3, "s2")
        tick()
        quiet(RB.prioritize, S[5], s2["id"], by="owner")
        tick()
        quiet(RB.join, S[2], holder="session 3", summary="s2 change", app_branch="wt/s2", solo=True)   # asks for --solo afterwards
        tick()
        quiet(RB.prioritize, S[5], s2["id"], off=True)
        check(V.entry(S[0], s2["id"]).get("solo") is True and not V.entry(S[0], s2["id"]).get("priority"),
              "4 a change whose session asked for --solo after it was marked is still solo once the mark is off")
        quiet(RB.leave, S[2], s2["id"])

        # ------------------------------------------------------------------ 5. joining with the mark; what cannot be combined
        tick()
        quiet(RB.prioritize, S[5], a["id"], off=True)   # room for one more
        V.feature(apps[2], "wt/h", {"js/h.js": "h\n"})
        tick()
        (h, out) = said(RB.join, S[2], holder="session 3", summary="h change", app_branch="wt/h", priority=True)
        e_h = V.entry(S[0], h["id"])
        check(waiting()[:2] == [c["id"], h["id"]] and e_h.get("solo") is True and (e_h.get("priority") or {}).get("by") == "session 3"
              and "PRIORITY" in out and not e_h.get("windowed"),
              "5 join --priority: the new change stands behind the one marked before it and ahead of everyone else")
        err = raises(RB.join, S[2], holder="session 3", summary="h change", app_branch="wt/h", priority=True, windowed=True)[1]
        err2 = raises(RB.ship, S[2], holder="session 3", summary="h change", app_branch="wt/h", priority=True, windowed=True, wait_s=0)[1]
        check("--windowed and --priority cannot be combined" in err and "--windowed and --priority cannot be combined" in err2,
              "5 --windowed (wait for a release window) and --priority (go first) cannot be combined")
        w = join(4, "w", windowed=True)
        tick()
        quiet(RB.prioritize, S[5], a["id"], off=True)
        quiet(RB.prioritize, S[5], h["id"], off=True)
        tick()
        quiet(RB.prioritize, S[5], w["id"], by="owner")
        e_w = V.entry(S[0], w["id"])
        check(not e_w.get("windowed") and not e_w.get("windowAfter") and not RB.is_window_held(e_w) and waiting()[:2] == [c["id"], w["id"]],
              "5 marking a change that waits for a release window lifts the window: the owner's word is now")
        quiet(RB.prioritize, S[5], w["id"], off=True)
        quiet(RB.leave, S[3], w["id"])

        # ------------------------------------------------------------------ 6. the mark is for the change: it carries to the fix
        tick()
        V.feature(apps[2], "wt/c", {"js/c.js": "c, fixed\n"})   # session 3 pushes other commits of the change marked first
        tick()
        (c2, out) = said(RB.join, S[2], holder="session 3", summary="c change", app_branch="wt/c")
        e_c2 = V.entry(S[0], c2["id"])
        check(c2["id"] != c["id"] and not V.entry(S[0], c["id"]) and (e_c2.get("priority") or {}).get("by") == "owner"
              and e_c2.get("solo") is True and waiting()[0] == c2["id"] and "carried over" in out,
              "6 new commits of a marked change replace its entry and keep the mark: still first, still alone")

        # ------------------------------------------------------------------ 7. nothing that protects the line is waived
        os.environ[RB.TICKETS_ENV] = "on"
        try:
            order = [x["id"] for x in RB._hold_pick(S[0], apps[0], RB._waiting(RB.read_line(S[0])), fetch=False)]
            st_c, msg_c, _f = RB.poll_once(S[2], c2["id"])
            _got, out = said(RB.prioritize, S[5], b["id"], by="owner")
        finally:
            os.environ[RB.TICKETS_ENV] = "off"
        check(order == [] and st_c == "WAITING" and "no entry ticket" in msg_c and "no entry ticket yet" in out
              and "--priority" in out,
              "7 a marked change with no entry ticket is still not led (its place kept), and prioritize says what it needs")
        quiet(RB.prioritize, S[5], b["id"], off=True)
        err = raises(RB.prioritize, S[5], "20260101T000000Z-deadbeef")[1]
        check("is not in the line" in err, "7 an entry that is not in the line: refused")
        # a hold after a failure is not lifted by the mark: the change keeps its mark and its place, and is not led
        import datetime as _dt  # noqa: PLC0415
        until = RL._iso(RL._now() + _dt.timedelta(hours=2))
        RB._set_fields(S[0], c2["id"], {"hold": {"until": until, "label": "main:desktop", "with": []}})
        tick()
        st_h, msg_h, _f = RB.poll_once(S[2], c2["id"])
        b_h = quiet(RB.take, S[0], holder="session 1")
        check(c2["id"] not in ids(b_h) and bool(ids(b_h)) and (V.entry(S[0], c2["id"]).get("priority") or {}).get("at")
              and st_h == "WAITING" and "is held until" in msg_h and V.entry(S[0], c2["id"]).get("state") == "waiting",
              "7 a marked change that is held after a failed check is not led (the batch takes the others), keeps its mark, "
              "and its session is told it is held")
        quiet(RB.abort, S[0])
        RB._set_fields(S[0], c2["id"], {"hold": None})
        # a leader takes the change into its batch between prioritize's look at the line and its write: refused, no mark
        tick()
        b_r = quiet(RB.take, S[0], holder="session 1")
        target = next(x for x in waiting() if x not in ids(b_r))
        live_id = RL.read_remote_lock(S[0])[1]["lockId"]
        real_update = RB._update_entry
        swaps: list[str] = []

        def racing_update(write):
            def wrapped(cwd, entry, **changes):
                if "priority" in changes and not swaps:
                    swaps.append("raced")
                    RB._update_entry = real_update
                    try:
                        RB._set_fields(S[0], entry["id"], write)   # another writer gets in first
                    finally:
                        RB._update_entry = wrapped
                else:
                    swaps.append("swap")
                return real_update(cwd, entry, **changes)
            return wrapped

        RB._update_entry = racing_update({"batch": {"lockId": live_id, "holder": "session 1", "version": "x"}})
        try:
            err = raises(RB.prioritize, S[5], target, by="owner")[1]
        finally:
            RB._update_entry = real_update
        check("is in the batch being released now" in err and not V.entry(S[0], target).get("priority")
              and not V.entry(S[0], target).get("solo") and swaps == ["raced"],
              "7 a leader stamps the change into its batch between prioritize's look and its write: the write fails (the "
              "entry changed), the next look sees the stamp, and no mark is written")
        RB._set_fields(S[0], target, {"batch": None})
        swaps.clear()
        RB._update_entry = racing_update({"seenAt": RL._iso(RL._now())})
        try:
            quiet(RB.prioritize, S[5], target, by="owner")
        finally:
            RB._update_entry = real_update
        check(swaps == ["raced", "swap"] and (V.entry(S[0], target).get("priority") or {}).get("by") == "owner",
              "7 a heartbeat of its own session in that same moment only costs a second try: the mark is written once")
        quiet(RB.prioritize, S[5], target, off=True)
        quiet(RB.abort, S[0])

        # a mark carried over from a left-out entry comes back only while there is room for it
        m = join(5, "m")
        tick()
        quiet(RB.prioritize, S[5], m["id"], by="owner")
        RB._set_fields(S[0], m["id"], {"state": "left_out", "note": "a stand-in gate failed", "leftOutAt": RL._iso(RL._now())})
        line_now = [x for x in RB.read_line(S[0]) if x.get("state") == "waiting"]
        already = [x["id"] for x in line_now if RB._priority(x)]
        marked_now = [x["id"] for x in line_now if not RB._priority(x)][:RB.PRIORITY_MAX - len(already)]   # fill the room
        for x in marked_now:
            tick()
            quiet(RB.prioritize, S[5], x, by="owner")
        V.feature(apps[4], "wt/m", {"js/m.js": "m, fixed\n"})
        tick()
        (m2, out_m) = said(RB.join, S[4], holder="session 5", summary="m change", app_branch="wt/m")
        e_m2 = V.entry(S[0], m2["id"])
        check(not e_m2.get("priority") and not e_m2.get("solo") and "is not carried over" in out_m
              and sum(1 for x in RB.read_line(S[0]) if x.get("state") == "waiting" and RB._priority(x)) == RB.PRIORITY_MAX,
              f"7 a mark carried from a left-out entry is dropped when {RB.PRIORITY_MAX} others are first already, and the "
              "change is no longer solo because of it")
        for x in marked_now:
            quiet(RB.prioritize, S[5], x, off=True)
        quiet(RB.leave, S[4], m2["id"])

        own_solo = join(2, "ownsolo", solo=True)   # session 2's own --solo change, joined long after the marked one
        tick()
        b3 = quiet(RB.take, S[1], holder="session 2")
        check(ids(b3) == [c2["id"]] and b3.get("solo") is True and not V.entry(S[0], own_solo["id"]).get("batch"),
              "7 the marked change leads the next batch, alone: not even the leader's own --solo change goes ahead of it")
        finish(2)
        quiet(RB.leave, S[1], own_solo["id"])
        err = raises(RB.prioritize, S[5], c2["id"])[1]
        check("is not waiting (shipped)" in err, "7 a change that has shipped cannot be put first")
        check(waiting() == [a["id"], b["id"], e["id"], f["id"], g["id"], h["id"]],
              "7 with no mark left the line is first come, first served again")

        # ------------------------------------------------------------------ 8. the host slot: a marked preflight goes next
        slots = tmp / "store" / RB.PREFLIGHT_HOST_SLOTS_DIRNAME
        slots.mkdir(parents=True)
        now_ms = int(time.time() * 1000)

        def slot(name: str, at_ms: int, state: str = "waiting", **more) -> None:
            RB._write_json_atomic(slots / f"{os.getpid()}-{name}.json",
                                  {"token": name, "pid": os.getpid(), "slug": name, "branch": name, "holder": name,
                                   "state": state, "committed": state == "running", "atMs": at_ms, "startedMs": 0, **more})

        slot("early", now_ms - 3000)
        slot("middle", now_ms - 2000)
        slot("owner", now_ms - 500, prio=True)
        slot("flag-off", now_ms - 4000, prio=False)
        listed = [s["token"] for s in RB._list_host_preflight_slots(slots, prune=False)]
        check(listed == ["owner", "flag-off", "early", "middle"],
              "8 host preflight slots: the marked preflight first, then first come, first served")
        for p in slots.iterdir():
            p.unlink()
        os.environ[RB.PREFLIGHT_MAX_ENV] = "1"
        slot("runs-now", now_ms - 9000, state="running")
        slot("waits", now_ms - 8000)
        says: list[str] = []
        entered: list[float] = []
        import threading  # noqa: PLC0415

        def marked() -> None:
            with RB._acquire_host_preflight_slot(tmp / "store", slug="pf-owner", branch="owner-branch", holder="t",
                                                 say=says.append, priority=True):
                entered.append(time.monotonic())

        os.environ[RB.PREFLIGHT_THROTTLE_POLL_ENV] = "0.05"
        th = threading.Thread(target=marked, daemon=True)
        th.start()
        time.sleep(0.6)
        held_back = not entered   # a preflight that runs is never interrupted
        (slots / f"{os.getpid()}-runs-now.json").unlink()
        th.join(timeout=15)
        still_waiting = (slots / f"{os.getpid()}-waits.json").is_file()
        os.environ.pop(RB.PREFLIGHT_THROTTLE_POLL_ENV, None)
        os.environ.pop(RB.PREFLIGHT_MAX_ENV, None)
        check(held_back and len(entered) == 1 and still_waiting and any("throttle wait" in s for s in says),
              "8 a marked preflight waits for the one that runs, then takes the slot ahead of the one that waited longer")

        # ------------------------------------------------------------------ 9. wiring
        src = (BUILD / "release_batch.py").read_text(encoding="utf-8")
        check(src.count("entries.sort(key=_line_key)") == 2 and "sorted([*kept_cands, *fresh_rest], key=_line_key)" in src,
              "9 the line is put in order in one way wherever it is read (both stores, and a batch refilled after a drop)")
        check('env["ISABI_BROWSER_SLOT_PRIORITY"] = PRIORITY_SLOT_ENV_VALUE' in src and RB.PRIORITY_SLOT_ENV_VALUE == "owner"
              and "priority=first" in src,
              "9 a marked preflight tells the browser slot and the host slot (isabi-app build/_browser_slot.mjs reads 'owner')")
        ap_err = io.StringIO()
        try:
            with contextlib.redirect_stderr(ap_err), contextlib.redirect_stdout(ap_err):
                RB.main(["join", "--summary", "x", "--app-branch", "wt/x", "--holder", "t", "--windowed", "--priority"])
            rc = 0
        except SystemExit as exc:
            rc = exc.code
        check(rc == 2 and "--windowed and --priority cannot be combined" in ap_err.getvalue(),
              "9 the command line refuses --windowed with --priority before anything is read")
        check('sub.add_parser("prioritize"' in src and 'p.add_argument("--priority"' in src and 'pf.add_argument("--priority"' in src,
              "9 ship, join and preflight take --priority, and prioritize is a command")

        # ------------------------------------------------------------------ 10. the owner's ticket button
        # (owner 2026-12-08: "for the priority I want it to be a button, not a prompt"): Ship next on a change with no
        # entry ticket has the PC that got the tap run its preflight (`ticket --id`) and put the ticket on it; no session
        # is woken. The preflight itself is stood in for here (verify_release_lead.py proves the real one); everything
        # around it runs on the line as it is.
        for x in RB.read_line(S[0]):
            if x.get("state") == "waiting":
                quiet(RB.leave, S[0], x["id"], force=True)
        real_preflight = RB.preflight
        calls: list[dict] = []
        seen_run: list[dict] = []
        outcome = ["PASSED"]
        during: list = [None]   # what happens while the stand-in preflight runs (a push, a join, another PC)

        pf_level = ["full"]   # the level the stand-in preflight's ticket says it ran at

        def write_ticket(site: pathlib.Path, branch: str, gates_: list[str], holder: str, key: str = "test",
                         level: str = "full") -> None:
            """What a passing preflight leaves on this PC for these commits."""
            app = site.parent / "isabi-app"
            git(site, "fetch", "-q", "origin")
            sha = RB._remote_branch(app, branch, "isabi-app")
            RB._write_json_atomic(RB._ticket_path({"app": {"branch": branch, "sha": sha}}), {
                "v": RB.STORE_V, "app": sha, "site": "", "mainShell": "", "key": key, "trees": {}, "units": ["main"],
                "main": {"app": git(app, "rev-parse", "origin/main"), "site": git(site, "rev-parse", "origin/main")},
                "level": level, "gates": list(gates_), "at": RL._iso(RL._now()), "by": holder, "pc": "test"})

        def fake_preflight(cwd, *, holder, summary="", app_branch="", site_branch="", gates=(), change="",
                           priority=False, quiet=False, full=False, **_k):  # noqa: ARG001
            calls.append({"holder": holder, "app_branch": app_branch, "site_branch": site_branch, "gates": list(gates),
                          "priority": priority, "summary": summary, "full": full})
            cur = next((x for x in RB.read_line(cwd) if (x.get("app") or {}).get("branch") == app_branch
                        and x.get("state") == "waiting"), {})
            run = RB._ticket_run(cur) or {}
            seen_run.append({**run, "live": RB._ticket_run_live(run)})
            if during[0] is not None:
                during[0](cwd, app_branch)
            if outcome[0] == "PASSED":
                write_ticket(cwd, app_branch, list(gates), holder, level=pf_level[0])
                return "PASSED", "main plus this change passed 2 steps (full); the entry ticket is written."
            if outcome[0] == "FAILED":
                return "FAILED", ("main:boot failed (exit 1) on main plus this change alone: the change does not get its "
                                  "ticket. Log: C:/x/pf/preflight-main.log. If the same check fails on plain main too...")
            if outcome[0] == "RAISE":
                raise RuntimeError("the PC ran out of disk")
            return outcome[0], "the change does not merge with current main (js/app.js). Rebase the branch onto origin/main"

        RB.preflight = fake_preflight
        try:
            os.environ[RB.TICKETS_ENV] = "off"   # they join the way a session joined before its preflight: no ticket
            t1, t2, t3, t4, t5, t6, t7, t8, t9, t10, t11, t12, t13 = (join(5, f"t{i}") for i in range(1, 14))
            os.environ[RB.TICKETS_ENV] = "on"
            tick()
            quiet(RB.prioritize, S[5], t1["id"], by="owner (THEO app)")
            tick()
            (st1, msg1), out1 = said(RB.ticket_entry, S[0], t1["id"], by="owner (THEO app)")
            e1 = V.entry(S[0], t1["id"])
            check(st1 == "PASSED" and RB._has_ticket(e1) and not e1.get("ticketRun") and not e1.get("ticketVoid")
                  and (e1.get("priority") or {}).get("by") == "owner (THEO app)" and "The ticket is on" in msg1
                  and out1.lstrip().startswith(RB.TICKET_RUN_STARTED),
                  "10 the button runs the preflight on this PC and puts the ticket on the change in line (mark kept)")
            check(len(calls) == 1 and calls[0]["app_branch"] == "wt/t1" and calls[0]["site_branch"] == ""
                  and calls[0]["priority"] is True and calls[0]["holder"] == "owner (THEO app)"
                  and calls[0]["gates"] == list(e1.get("gates") or []) and calls[0]["summary"] == "t1 change"
                  and seen_run and seen_run[0].get("live") is True and seen_run[0].get("pc") == socket.gethostname()
                  and seen_run[0].get("by") == "owner (THEO app)",
                  "10 it checks the entry's own branch and gates as the owner's priority preflight, and the line shows it running")
            order = [x["id"] for x in RB._hold_pick(S[0], apps[0], RB._waiting(RB.read_line(S[0])), fetch=False)]
            check(order == [t1["id"]], "10 with its ticket the change is led next; the others still wait for theirs")
            (st1b, _m), _o = said(RB.ticket_entry, S[0], t1["id"], by="owner")
            check(st1b == "ALREADY" and len(calls) == 1, "10 a change that has its ticket: nothing is run")

            outcome[0] = "FAILED"
            (st2, _m), _o = said(RB.ticket_entry, S[0], t2["id"], by="owner (THEO app)")
            e2 = V.entry(S[0], t2["id"])
            void2 = e2.get("ticketVoid") or {}
            check(st2 == "FAILED" and not RB._has_ticket(e2) and not e2.get("ticketRun")
                  and "main:boot failed" in str(void2.get("why")) and "Log:" not in str(void2.get("why"))
                  and void2.get("pc") == socket.gethostname() and void2.get("by") == "owner (THEO app)",
                  "10 a failed check is written on the change as a failed preflight's is (what failed, where); no run mark left")
            st_p, msg_p, _f = RB.poll_once(S[4], t2["id"])
            check(st_p == "WAITING" and "no entry ticket" in msg_p and "main:boot failed" in msg_p,
                  "10 its session is told what failed")

            outcome[0] = "CLASH"
            (st3, _m), _o = said(RB.ticket_entry, S[0], t3["id"], by="owner")
            r3 = RB._ticket_run(V.entry(S[0], t3["id"])) or {}
            check(st3 == "CLASH" and r3.get("state") == "CLASH" and bool(r3.get("ended"))
                  and "does not merge" in str(r3.get("why")) and not RB._ticket_run_live(r3),
                  "10 a clash with main is kept on the change's run mark, with its end")
            outcome[0] = "RAISE"
            (st3b, _m), _o = said(RB.ticket_entry, S[0], t3["id"], by="owner")
            r3b = RB._ticket_run(V.entry(S[0], t3["id"])) or {}
            check(st3b == "ERROR" and r3b.get("state") == "ERROR" and "out of disk" in str(r3b.get("why")),
                  "10 a fault while it runs is written too: the change never reads as checked by a run that is over")

            tick()
            other = {"at": RL._iso(RL._now()), "pc": "OTHER-PC", "pid": 4242, "by": "owner (phone)"}
            RB._set_fields(S[0], t3["id"], {"ticketRun": other})
            n_calls = len(calls)
            err_live = raises(RB.ticket_entry, S[0], t3["id"], by="owner")[1]
            check("being checked already" in err_live and "OTHER-PC" in err_live and len(calls) == n_calls
                  and (RB._ticket_run(V.entry(S[0], t3["id"])) or {}).get("pc") == "OTHER-PC",
                  "10 a run alive on another PC: a second tap is refused, and that run's mark is left as it is")
            tick(RB.TICKET_RUN_LIVE_S + 5)
            check(not RB._ticket_run_live(RB._ticket_run(V.entry(S[0], t3["id"]))),
                  "10 a run with no beat for TICKET_RUN_LIVE_S stops counting (its PC slept or its process was cut off)")
            gone = int(subprocess.run([sys.executable, "-c", "import os; print(os.getpid())"], capture_output=True,
                                      text=True, check=True).stdout.strip())
            here = {"at": RL._iso(RL._now()), "pc": socket.gethostname(), "pid": gone, "by": "owner"}
            check(not RB._ticket_run_live(here) and RB._ticket_run_live({**here, "pid": os.getpid()}),
                  "10 a run started on this PC by a process that is gone stops counting at once")
            outcome[0] = "PASSED"
            (st3c, _m), _o = said(RB.ticket_entry, S[0], t3["id"], by="owner")
            check(st3c == "PASSED" and RB._has_ticket(V.entry(S[0], t3["id"])),
                  "10 once the other run is over, the button runs and the ticket goes on")

            V.feature(apps[4], "wt/t4", {"js/t4.js": "t4, newer\n"})   # its session pushed newer commits after joining
            n_calls = len(calls)
            err_mv = raises(RB.ticket_entry, S[0], t4["id"], by="owner")[1]
            r4 = RB._ticket_run(V.entry(S[0], t4["id"])) or {}
            check("has moved since it joined" in err_mv and len(calls) == n_calls and r4.get("state") == "REFUSED"
                  and "has moved" in str(r4.get("why")),
                  "10 a branch that moved after its join is refused (its session joins those), and the change says why")
            check("is not in the line" in raises(RB.ticket_entry, S[0], "20260101T000000Z-deadbeef")[1],
                  "10 an entry that is not in the line: refused")

            tick()
            RB._set_fields(S[0], t5["id"], {"ticketRun": {**other, "at": RL._iso(RL._now()), "ended": RL._iso(RL._now()),
                                                         "state": "CLASH", "why": "x"}})
            write_ticket(S[4], "wt/t5", [], "session 5")   # its session ran its own preflight
            quiet(RB.join, S[4], holder="session 5", summary="t5 change", app_branch="wt/t5")
            e5 = V.entry(S[0], t5["id"])
            check(RB._has_ticket(e5) and not e5.get("ticketRun"),
                  "10 its session's own join with a ticket still works, and clears a finished run's mark")

            # Rule 7 of the tickets (owner 2026-12-10): a change that came back after a failed gate (suspect) gets only a
            # ticket whose preflight ran every release gate; the button asks for --full, and a ticket that says less does
            # not go on it.
            tick()
            RB._set_fields(S[0], t12["id"], {"suspect": True})
            RB._set_fields(S[0], t13["id"], {"suspect": True})
            outcome[0], pf_level[0] = "PASSED", "full"
            (st12, _m), _o = said(RB.ticket_entry, S[0], t12["id"], by="owner")
            e12 = V.entry(S[0], t12["id"])
            check(st12 == "PASSED" and calls[-1]["app_branch"] == "wt/t12" and calls[-1]["full"] is True
                  and (e12.get("ticket") or {}).get("level") == "full" and calls[0]["full"] is False,
                  "10 for a suspect change the button runs the preflight with --full and puts that ticket on it (a change "
                  "that is not suspect gets the plain preflight, as before)")
            pf_level[0] = "suites"
            (st13, msg13), _o = said(RB.ticket_entry, S[0], t13["id"], by="owner")
            e13 = V.entry(S[0], t13["id"])
            r13 = RB._ticket_run(e13) or {}
            pf_level[0] = "full"
            check(st13 == "ERROR" and "every release gate" in msg13 and not RB._has_ticket(e13)
                  and r13.get("state") == "ERROR" and "every release gate" in str(r13.get("why")),
                  "10 a ticket that did not run every release gate never goes on a suspect change: ERROR, written on it")

            # ---- what happens while a run is out (red-team round 1): the run's result counts only for the commits
            # that still wait, its beat never writes over another run, and two taps never run twice.
            def by_branch(branch: str) -> dict:
                return next((x for x in RB.read_line(S[0]) if (x.get("app") or {}).get("branch") == branch
                             and x.get("state") == "waiting"), {})

            def push_and_rejoin(_cwd, branch):   # its session pushes newer commits and joins them
                V.feature(apps[4], branch, {f"js/{branch[3:]}.js": f"{branch}, newer\n"})
                os.environ[RB.TICKETS_ENV] = "off"
                try:
                    quiet(RB.join, S[4], holder="session 5", summary=f"{branch[3:]} change", app_branch=branch)
                finally:
                    os.environ[RB.TICKETS_ENV] = "on"

            tick()
            outcome[0], during[0] = "PASSED", push_and_rejoin
            (st6, _m), _o = said(RB.ticket_entry, S[0], t6["id"], by="owner")
            e6 = by_branch("wt/t6")
            check(st6 == "MOVED" and not V.entry(S[0], t6["id"]) and e6 and e6["id"] != t6["id"]
                  and not RB._has_ticket(e6) and not e6.get("ticketRun"),
                  "10 newer commits joined while it ran: nothing from the run is written, the new entry has no ticket")

            # The commits in line passed an earlier preflight on this PC, a later one failed (the entry says so), and its
            # session pushes newer commits while the owner's run checks the branch: the old ticket file never comes back.
            tick()
            write_ticket(S[4], "wt/t7", [], "session 5")
            tick()
            void7 = {"at": RL._iso(RL._now()), "by": "session 5", "pc": "x", "why": "main:boot failed"}
            RB._set_fields(S[0], t7["id"], {"ticketVoid": void7})
            tick()
            during[0] = lambda _cwd, branch: V.feature(apps[4], branch, {"js/t7.js": "t7, pushed mid-run\n"})
            (st7, _m), _o = said(RB.ticket_entry, S[0], t7["id"], by="owner")
            e7 = V.entry(S[0], t7["id"])
            r7 = RB._ticket_run(e7) or {}
            check(st7 == "MOVED" and not RB._has_ticket(e7) and e7.get("ticketVoid") == void7
                  and r7.get("state") == "REFUSED" and "moved while it was being checked" in str(r7.get("why")),
                  "10 a push while it runs: the check may have been of other commits, so no ticket and no void is written")

            def join_own_ticket(_cwd, branch):   # its session's own preflight passed and it joins with that ticket
                write_ticket(S[4], branch, [], "session 5", key="session")
                quiet(RB.join, S[4], holder="session 5", summary=f"{branch[3:]} change", app_branch=branch)

            tick()
            outcome[0], during[0] = "FAILED", join_own_ticket
            (st8, _m), _o = said(RB.ticket_entry, S[0], t8["id"], by="owner")
            e8 = V.entry(S[0], t8["id"])
            check(st8 == "FAILED" and not RB._has_ticket(e8) and "main:boot failed" in str((e8.get("ticketVoid") or {}).get("why"))
                  and not e8.get("ticketRun"),
                  "10 its session joined with a ticket while the run failed on the same commits: the ticket is void, as a "
                  "failed preflight makes it")
            tick()
            outcome[0] = "PASSED"
            (st9, _m), _o = said(RB.ticket_entry, S[0], t9["id"], by="owner")
            e9 = V.entry(S[0], t9["id"])
            check(st9 == "ALREADY" and (e9.get("ticket") or {}).get("key") == "session" and not e9.get("ticketRun"),
                  "10 its session joined with its own ticket while the run passed: the session's ticket stays")
            during[0] = None

            tick()   # a batch that took it and is over left its stamp (crashed before done)
            RB._set_fields(S[0], t11["id"], {"batch": {"lockId": "lock-of-a-batch-that-is-over", "holder": "crashed", "version": "19.6.1"}})
            outcome[0] = "FAILED"
            (st11, _m), _o = said(RB.ticket_entry, S[0], t11["id"], by="owner")
            e11 = V.entry(S[0], t11["id"])
            check(st11 == "FAILED" and "main:boot failed" in str((e11.get("ticketVoid") or {}).get("why")) and not e11.get("ticketRun"),
                  "10 a stamp left by a batch that is over does not stop a failed run's result from being written")

            # The beat, and two runs at once. The beat thread and the checks both use the line's git store here, so
            # they take turns (the real line is a Cloudflare room: no shared files).
            turn = threading.RLock()
            real_set, real_read = RB._set_fields, RB.read_line

            def set_in_turn(*a, **k):
                with turn:
                    return real_set(*a, **k)

            def read_in_turn(*a, **k):
                with turn:
                    return real_read(*a, **k)

            real_beat = RB.TICKET_RUN_BEAT_S
            RB._set_fields, RB.read_line = set_in_turn, read_in_turn
            try:
                RB.TICKET_RUN_BEAT_S = 0.05
                beats: dict = {}

                def watch_beat(cwd, _branch):
                    first = RB._ticket_run(V.entry(S[0], t10["id"])) or {}
                    t_end = time.time() + 5
                    while time.time() < t_end and not (RB._ticket_run(V.entry(S[0], t10["id"])) or {}).get("beat"):
                        time.sleep(0.05)
                    beat = RB._ticket_run(V.entry(S[0], t10["id"])) or {}
                    beats["same"] = bool(beat.get("beat")) and all(beat.get(k) == first.get(k) for k in ("at", "pc", "pid"))
                    RB._set_fields(cwd, t10["id"], {"ticketRun": {**other, "at": RL._iso(RL._now())}})  # another PC takes over
                    time.sleep(0.4)
                    beats["kept"] = (RB._ticket_run(V.entry(S[0], t10["id"])) or {}).get("pc") == "OTHER-PC"

                tick()
                outcome[0], during[0] = "FAILED", watch_beat
                (st10, _m), _o = said(RB.ticket_entry, S[0], t10["id"], by="owner")
                e10 = V.entry(S[0], t10["id"])
                check(beats.get("same") is True, "10 a run that is out beats on its own mark (same start, PC and process)")
                check(beats.get("kept") is True and (RB._ticket_run(e10) or {}).get("pc") == "OTHER-PC"
                      and not e10.get("ticketVoid"),
                      "10 its beat and its result never write over another PC's run of the change")
                RB.TICKET_RUN_BEAT_S = real_beat
                during[0] = None
                RB._set_fields(S[0], t10["id"], {"ticketRun": None})

                gate_in, gate_out = threading.Event(), threading.Event()
                during[0] = lambda _cwd, _branch: (gate_in.set(), gate_out.wait(20))
                outcome[0] = "FAILED"
                first_run: dict = {}
                runner = threading.Thread(target=lambda: first_run.update(res=said(RB.ticket_entry, S[0], t10["id"], by="owner")))
                n_calls = len(calls)
                runner.start()
                gate_in.wait(20)
                err_two = raises(RB.ticket_entry, S[1], t10["id"], by="owner (phone)")[1]
                gate_out.set()
                runner.join(30)
                check("being checked already" in err_two and len(calls) == n_calls + 1
                      and (first_run.get("res") or (("",),))[0][0] == "FAILED",
                      "10 two taps at once (here two worktrees of one PC): the change is checked once, the second is refused")
            finally:
                RB._set_fields, RB.read_line = real_set, real_read
                RB.TICKET_RUN_BEAT_S = real_beat
                during[0] = None
            src = (BUILD / "release_batch.py").read_text(encoding="utf-8")
            check('tk = sub.add_parser("ticket"' in src and 'elif args.cmd == "ticket":' in src
                  and RB.TICKET_RUN_STARTED == "TICKET-RUN: started",
                  "10 ticket is a command, and its start line is the one the THEO hub waits for")
        finally:
            RB.preflight = real_preflight
            os.environ[RB.TICKETS_ENV] = "off"
    finally:
        for k, v in saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        shutil.rmtree(tmp, ignore_errors=True)

    failed = [n for ok, n in V.RESULTS if not ok]
    print(f"\nverify_release_priority: {len(V.RESULTS) - len(failed)}/{len(V.RESULTS)} checks passed")
    for n in failed:
        print(f"FAILED: {n}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
