"""verify_gates_set_aside.py - only a short, named list of screen-layout gates can ever be set aside (owner 2026-12-01).

build/gates_set_aside.py lets the release line carry on past a gate that fails on unchanged main, for the gates in
MAY_SET_ASIDE only. This gate keeps that list short and keeps everything else out of it. Nothing real is run.

  1. the list: every name is a release gate of sync_app.py; none is the speed gate, a post-sync gate, or a gate whose
     name says money, data, sync, sign-in, names, translations, kiosk or release tooling; it has at most 12 names
  2. add() refuses any other gate; load() ignores an entry for one, however it got into the file
  3. an entry ends after SET_ASIDE_MAX_HOURS whatever its "until" says; a start in the future does not count; a gate
     set aside again keeps its first start; remove() takes it out; an unreadable file is no entries
  4. sync_app.py does not run a gate that is set aside, says so, and lists it in the telemetry; a gate outside the
     list that someone wrote into the file is run as always

Usage: python build/verify_gates_set_aside.py
"""
from __future__ import annotations

import contextlib
import datetime as dt
import io
import json
import os
import re
import subprocess
import sys
import tempfile

BUILD = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, BUILD)
import gates_set_aside as gsa  # noqa: E402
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


# A name with one of these words is about something that must hold before anything ships.
NEVER_WORDS = re.compile(
    r"sync|row_|store|seed|perk|pay|salary|voucher|till|cash|vat|statement|twins|workbook|topup|agreement|rate_lock|"
    r"public_names|seat|face|pin|passkey|rbac|jwt|session|ticket|kiosk|deploy|shell|version|claims|release|speed|"
    r"i18n|legacy|kept|void|near_copy|hygiene|staff|role|contract|meter|truck|expense|headroom|map|push|unsent|"
    r"notice|source_behind|same_name|phone|id_renewal|gemini|ai_mask|autolock|preview|records|parity|slot|r2|export"
)

release_ids = {f"{repo}/{rel}" for repo, rel, _ in sa.RELEASE_GATES}
missing = sorted(g for g in gsa.MAY_SET_ASIDE if g not in release_ids)
check(not missing, "1a every gate that may be set aside is a release gate", str(missing))
worded = sorted(g for g in gsa.MAY_SET_ASIDE if NEVER_WORDS.search(os.path.basename(g)))
check(not worded, "1b none of them is about money, data, sign-in, names, translations, kiosk or release tooling", str(worded))
speed_id = f"{sa.SPEED_GATE[0]}/{sa.SPEED_GATE[1]}"
post_ids = {f"{repo}/{rel}" for repo, rel in sa.POST_SYNC_ONLY_GATES}
check(speed_id not in gsa.MAY_SET_ASIDE and not (post_ids & gsa.MAY_SET_ASIDE), "1c never the speed gate or a post-sync gate")
check(not any("verify_mfg" in g or "verify_boot" in g for g in gsa.MAY_SET_ASIDE), "1d never a main suite")
check(0 < len(gsa.MAY_SET_ASIDE) <= 12, "1e the list is short (12 names at most: a longer one is the owner's decision)", str(len(gsa.MAY_SET_ASIDE)))
share = len(gsa.MAY_SET_ASIDE) / max(1, len(release_ids))
check(share <= 0.15, "1f it is a small part of the release gates", f"{share:.0%}")

MAY = "isabi-app/build/verify_table_craft.mjs"
NEVER = "isabi-app/build/verify_perk_values.mjs"
check(gsa.may_set_aside(MAY) and not gsa.may_set_aside(NEVER) and not gsa.may_set_aside("") and not gsa.may_set_aside(speed_id),
      "1g may_set_aside: the list and nothing else")

old_env = os.environ.get(gsa.SET_ASIDE_PATH_ENV)
with tempfile.TemporaryDirectory(prefix="isabi-set-aside-") as td:
    path = os.path.join(td, "sub", "aside.json")
    os.environ[gsa.SET_ASIDE_PATH_ENV] = path
    try:
        T = dt.datetime(2026, 12, 1, 12, 0, tzinfo=dt.timezone.utc)
        H = dt.timedelta(hours=1)

        # 2. only the list
        check(gsa.load(T) == {}, "2a no file: nothing is set aside")
        check(gsa.add(NEVER, why="fails on main", now=T) is None and not os.path.exists(path), "2b add() refuses a gate outside the list and writes nothing")
        e = gsa.add(MAY, why="check 3  fails\non main", by="host-driver (test)", main={"app": "a1", "site": "s1"}, now=T)
        check(bool(e) and e["since"] == "2026-12-01T12:00:00Z" and e["until"] == "2026-12-03T12:00:00Z" and e["why"] == "check 3 fails on main",
              "2c add() writes the entry: 48 hours from now, the note on one line", str(e))
        raw = json.load(open(path, encoding="utf-8"))
        raw["gates"][NEVER] = {"since": "2026-12-01T12:00:00Z", "until": "2026-12-03T12:00:00Z", "why": "written by hand"}
        json.dump(raw, open(path, "w", encoding="utf-8"))
        got = gsa.load(T + H)
        check(set(got) == {MAY}, "2d load() ignores an entry for a gate outside the list", str(sorted(got)))

        # 3. time
        raw["gates"][MAY]["until"] = "2099-01-01T00:00:00Z"
        json.dump(raw, open(path, "w", encoding="utf-8"))
        check(gsa.load(T + 47 * H)[MAY]["until"] == "2026-12-03T12:00:00Z" and gsa.load(T + 49 * H) == {},
              "3a an entry ends 48 hours after its start whatever its 'until' says")
        raw["gates"][MAY]["until"] = "2026-12-01T18:00:00Z"
        json.dump(raw, open(path, "w", encoding="utf-8"))
        check(MAY in gsa.load(T + 5 * H) and gsa.load(T + 7 * H) == {}, "3b an earlier 'until' is kept")
        raw["gates"][MAY] = {"since": "2026-12-05T00:00:00Z", "until": "2026-12-06T00:00:00Z", "why": "x"}
        json.dump(raw, open(path, "w", encoding="utf-8"))
        check(gsa.load(T) == {}, "3c a start in the future does not count")
        raw["gates"][MAY] = {"until": "2026-12-06T00:00:00Z", "why": "no start"}
        json.dump(raw, open(path, "w", encoding="utf-8"))
        check(gsa.load(T) == {}, "3d no readable start: no entry")
        os.remove(path)
        gsa.add(MAY, why="first", now=T)
        again = gsa.add(MAY, why="met again", now=T + 30 * H)
        check(again["since"] == "2026-12-01T12:00:00Z" and again["until"] == "2026-12-03T12:00:00Z" and again["why"] == "met again",
              "3e set aside again: the first start is kept, the 48 hours are not renewed", str(again))
        late = gsa.add(MAY, why="a new spell", now=T + 60 * H)
        check(late["since"] == "2026-12-04T00:00:00Z", "3f after it ended, a new spell starts from now", str(late))
        check(gsa.remove(MAY) and gsa.load(T + 61 * H) == {} and not gsa.remove(MAY), "3g remove() takes it out, once")
        open(path, "w", encoding="utf-8").write("{ not json")
        check(gsa.load(T) == {}, "3h an unreadable file is no entries")
        check(bool(gsa.add(MAY, why="after a bad file", now=T)) and MAY in gsa.load(T), "3i and add() writes a good file over it")

        # 4. sync_app.py
        calls: list[str] = []

        def fake_run(cmd, **kw):
            calls.append(os.path.basename(str(cmd[-1])))
            return subprocess.CompletedProcess(cmd, 0, stdout="all: 5 passed, 0 failed\n", stderr="")

        real_run, real_node, real_isfile = sa.subprocess.run, sa._node_runtime, sa.os.path.isfile
        sa.subprocess.run = fake_run
        sa._node_runtime = lambda: (sys.executable, dict(os.environ))
        sa.os.path.isfile = lambda p: True      # the app repo may not be beside this checkout: every gate "exists"
        try:
            os.remove(path)
            gsa.add(MAY, why="check 3 fails on main")   # now: the real clock, as sync_app.py reads it
            raw = json.load(open(path, encoding="utf-8"))
            raw["gates"][NEVER] = dict(raw["gates"][MAY])
            json.dump(raw, open(path, "w", encoding="utf-8"))
            tel: dict = {"syncTiers": {}, "gateSecs": {}}
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                r1 = sa._run_gate("isabi-app", "build/verify_table_craft.mjs", "node", 600, "--skip-release-gates", telemetry=tel)
                r2 = sa._run_gate("isabi-app", "build/verify_perk_values.mjs", "node", 600, "--skip-release-gates", telemetry=tel)
            text = out.getvalue()
            check(r1.get("ok") and r1.get("set_aside") and "verify_table_craft.mjs" not in calls, "4a a gate that is set aside is not run")
            check("SET ASIDE: release gate " + MAY in text and "check 3 fails on main" in text, "4b and the sync says so, with the note", text[:300])
            check(tel.get("setAsideGates") == [MAY], "4c it is listed in the telemetry", str(tel.get("setAsideGates")))
            check(calls == ["verify_perk_values.mjs"] and not r2.get("set_aside") and "SET ASIDE: release gate " + NEVER not in text,
                  "4d a gate outside the list written into the file is run as always", str(calls))
            gsa.remove(MAY)
            calls.clear()
            with contextlib.redirect_stdout(io.StringIO()):
                r3 = sa._run_gate("isabi-app", "build/verify_table_craft.mjs", "node", 600, "--skip-release-gates", telemetry=tel)
            check(calls == ["verify_table_craft.mjs"] and not r3.get("set_aside"), "4e once taken out, the gate runs again")
        finally:
            sa.subprocess.run, sa._node_runtime, sa.os.path.isfile = real_run, real_node, real_isfile
    finally:
        if old_env is None:
            os.environ.pop(gsa.SET_ASIDE_PATH_ENV, None)
        else:
            os.environ[gsa.SET_ASIDE_PATH_ENV] = old_env

print(f"verify_gates_set_aside: {passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
