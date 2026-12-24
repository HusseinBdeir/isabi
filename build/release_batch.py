"""Batched releases: a waiting line in front of the release lock (owner 2026-11-13).

Why
---
build/release_lock.py lets one session release at a time. With eight sessions finishing changes, each one still waited
for its own turn and then ran its own version bump, sync, gates and deploy: 53 pushes to main in one day. The owner's
rule: a finished change releases at once when nothing is releasing; changes that finish while a release is running
wait in a line, and when that release ends the changes at the front of the line ship together as ONE version.

One or a few at a time (owner 2026-11-25): a batch takes at most MAX_BATCH (3) changes, in line order; the rest stay
in line and the next leader takes the next few. A batch of 14 took 98 minutes to form and one failing change held
back all the others; small batches form in minutes and a failure costs one short round. The leader's own change is
always in its batch, and a waiting change that a picked one is built on rides along (see _pick_batch).
`take --max N` / `ship --max N` or ISABI_BATCH_MAX change the limit for one command (0 = no limit).
The limit follows the line (owner 2026-11-26): about 30 of a batch's 37 minutes are checks that cost the same for 1
change or 6, so while more than LONG_LINE_OVER (6) changes wait a batch takes MAX_BATCH_LONG (6), and 3 again once the
line is short. The price: one failing change means a rebuild and a second check run of a bigger batch.

How it works
------------
The line and the release lock live in Cloudflare (owner 2026-11-25): the Durable Object `IsabiReleaseRoom` behind
`theo-edge-relay` `/release/*`, one row per finished change (release_lock.py: _release_backend, _cf_request). GitHub
no longer carries them; a local bare-repo remote (the offline gates) still uses the refs
`refs/release-queue/<time>-<id>` described next, and the rules are the same on both.
Each entry holds one document, ENTRY.json: who, a one-line summary, the pushed isabi-app branch and/or isabi branch
with the exact commits, and the gates that change needs. Joining creates a new entry, so two sessions never
collide; every later change to an entry is a compare-and-swap on the version this session read.

  ship   join the line, then: nothing releasing and you are first -> you lead the batch (same as `take`), and the
         ship command starts `lead` on it in the background at once (owner 2026-12-10: a lock taken and left idle ran
         out; --no-lead only takes it);
         a release is running -> wait until your change is live (shipped by another leader), left out, or it is
         your turn to lead.
  take   take the release lock, check out `release/batch-<lock>` at origin/main in this isabi worktree and its sibling
         isabi-app, and merge every waiting change in line order. One shell version for the whole batch.
  drop   leader only: leave one change out (its gate failed) and rebuild the batch without it.
  done   leader only, after deploy + push of both mains: mark the entries shipped and give the lock back. Refused
         until the batch is on both mains, the deploy recorded in the lock is the commit on isabi main, and the live
         site serves the batch's shell version. On main is not live.

A waiting session is told SHIPPED only when its entry is marked shipped (or its commits are on main) AND the live
site serves that version or a later one; it then clears its own entry. Entries nobody collects go after 24 hours
(left-out and abandoned ones after a week). A change found on main that no leader marked shipped (its leader stopped
after pushing) counts as shipped only on evidence that it is live; otherwise the next batch takes it live.
A change built on top of another waiting change carries that change's commits: both are in the batch. When the lower
one is left out (rule 1) or dropped (rule 2), the upper one is left out with it and the batch is built again, so no
part of a left-out change ships through another: in either repo, in this batch or a later one (as long as the
left-out entry is in the line; its own session replaces it by joining again with the fix, or clears it with leave).
An entry is cleared only from the worktree that joined it (leave --force when the owner says a change is abandoned).
A session waiting in line refreshes its entry every 10 minutes; an entry with no sign of life for 3 hours is
skipped by leaders (never shipped behind its session's back) until that session joins again.
A dropped connection is waited out: reading the line retries twice, and a session waiting in line keeps its place and
keeps polling until the line answers again, so one network blip never ends a wait. Still offline when the wait runs out:
WAITING, and the message names `wait --id <entry>` (which waits out an outage; ship re-joins first and does not).
The line is ordered by the second each change joined, by each PC's own clock: a skewed clock can change the order
of a batch, never what ships.

The two owner rules
  1. A change that does not merge cleanly with main plus the changes ahead of it is left out of that batch. Its entry
     says why; its session rebases, pushes and joins again. The others still ship.
  2. When the combined gates fail, the leader drops the change that broke them (`drop`) and the batch is rebuilt and
     gated again without it. The others still ship.

Which change broke them (owner 2026-11-30): `drive --auto-drop` used to drop the last-merged change whenever a shared
check failed and no change could be told apart, so a change was left out, told so, and sent to the back of the line
for a failure it had no part in. Now nobody is left out on a guess (_auto_recover has the rules): a failure is seen
twice first; part of the batch is then set aside quietly (_peel: still waiting, place kept, no notice) and the rest
is tried again, the check that failed running first. A change is left out only when the check passes with that one
change taken away, or when it is alone in the batch and the same check passes on main. A check that fails on main
itself leaves nobody out: the batch goes back to the line and drive holds off. Neither does a failure that cannot be
compared with main (it only shows inside sync_app.py, names no gate, or main could not be run): the change goes back
and is led again beside another change, where the next batch can tell them apart. A change that comes back after being
left out for a gate is the first one set aside next time (`suspect`); it does not get a batch of its own. `--solo` on
ship / join does that, for a risky migration only (_solo_rule). What did not ship is in the batch log too, one line
per failed step, retry, set-aside and left-out change (`event`), so how often this happens can be counted.

Version stamps: every change used to bump the shell version itself (about 190 lines in sw.js, index.html and
manifest.json), so any two branches clashed. Before merging, a branch's stamps are rewritten to the ones on main (a
commit on top of the branch, made without touching any working tree), and the batch gets one new number at the end,
above the highest of live, isabi main and isabi-app main (the floor) at the level its changes need (owner 2026-12-06,
build/shell_versions.py): each change is breaking (MAJOR), feat (MINOR) or fix (PATCH), declared with ship / join
--change or read from its own commits' Conventional Commit subjects; the batch takes the highest, one number moves and
the ones to its right go back to 0 (19.6.530 + feat = 19.7.0). The level is decided on the changes actually merged
(_batch_change), so a drop can lower it again; `--version` may only ask for a number at or above that level's. Levels
take effect once the owner's switch build/version_levels.json ({"levels": "on"}) is on origin/main (LEVELS_FILE: older
tooling refuses a floor on another line); until then the last place moves and the batch says which level it would have
taken. On the isabi side, app/ and
functions/_lib/deployed_shell.js are generated by sync_app.py, so a branch's copies of them are ignored the same way.
When both main/batch and a branch edit build/i18n_dict.json or js/i18n.js, `take` deterministically 3-way
union-merges build/i18n_dict.json (`ar`, `fr`, `noun_plurals`, `search_terms`), rebuilds js/i18n.js with
build/build_i18n.py, and runs build/audit_i18n.py (leaving out any branch with conflicting translations,
uncompiled edits in js/i18n.js, AR/FR key mismatch, or audit failure).

The leader then runs the release steps: the static checks (STATIC_GATES: seconds each, no browser, so a slip in a
change's own test fails at once), gates, `python build/sync_app.py`, commit,
`python build/deploy_cloudflare.py --pages-only`, push main (isabi-app, then isabi), and
`python build/release_batch.py done`. A PC on battery takes no batch and runs no browser step (see BATTERY_HOLD_MAX_MIN):
browser suites time out on a throttled CPU, so such a failure is never counted against a change. `lead` runs all of them in that order as one command and stops at the first
failure with the lock held (fix or drop, then `lead` again: it carries on where it stopped); `drive` leads batch after
batch until the line is empty, so the lock never sits free while changes wait (owner 2026-11-26). The leader's PC makes the batch live (owner 2026-11-26): the GitHub workflow runs
its checks on a push to main and deploys nothing, so a GitHub outage or a red run there never stops a release.
A main that moved while the batch was led (nobody but the leader pushes to a main under the lock, and nothing enforced
it): before the deploy and before each push `lead` reads that main. Commits on isabi-app main that change checks only
(gate scripts under build/ that no other tool names) are merged into the batch and it carries on, with no check run
again; anything else, and any commit on isabi main, stops it before the deploy, with nothing live (owner 2026-12-08;
_catch_up has the rules, ISABI_LEAD_CATCH_UP=off turns it off). Unattended, `drive --auto-drop` then gives that batch
back to the line itself (abort) and leads the next one on main as it is now, twice in a row at most (until a batch
ships or a person aborts), and never once a deploy of the batch was started (_give_back_moved;
ISABI_DRIVE_MOVED_GIVE_BACK=off stops for a person as before).

The tools lane (owner 2026-12-09): a change of release tools and checks only (isabi: files under build/; isabi-app:
check scripts and their helpers under build/ that no other tool names; the rules the push guard reads) never joins the
line. ship, join and preflight see it by themselves: main plus the change is built in throwaway trees, the static
checks, a syntax check of the changed scripts and the gates it names run there, and ship / join then push it to main
directly, also while a batch is led that carries such commits; ship waits for a release that does not. No ticket, no
shell number, no deploy. --no-tools-lane or ISABI_TOOLS_LANE=off sends it through the line as before (_tools_lane).

Commands
  python build/release_batch.py status [--json]
  python build/release_batch.py join  (zero-token session entry: join, spawn heartbeat keepalive, and exit; host driver ships)
  python build/release_batch.py ship --holder "<session>" --summary "<what ships>" [--app-branch wt/x]
                                     [--site-branch wt/y] [--gate "isabi-app: node build/verify_x.mjs"]... [--wait 540]
                                     [--solo] [--change breaking|feat|fix] [--priority] [--no-lead]
                                     [--preflight-first [--attended | --request <token>]]  (new THEO requests register
                                      with the host by default; exit 4 means registration only, check pickup)
  python build/release_continuity.py submit --thread <uuid> --holder "<session>" --app-branch wt/x --summary "<what ships>"
                                     --change fix [--gate "isabi-app: node build/verify_x.mjs"]...
                                     (unattended release: the same check-then-ship request, recorded before anything
                                      runs and carried on by this PC's host after the session ends; a browser slot
                                      that never let the check in is waited out on the same token, a real failure ends
                                      it. Its status and cancel subcommands read and stop it; its run is the host's)
  python build/release_batch.py prioritize --id <entry> [--off] [--by "<who>"] [--json]
                                     (only on the owner's word: that change goes first in line, in a batch of its own;
                                      see "owner priority jump". Test: python build/verify_release_priority.py)
  python build/release_batch.py wait --id <entry> [--wait 540]
  python build/release_batch.py take --holder "<session>" [--version X.Y.Z]
  python build/release_batch.py drop <entry> --reason "<which gate failed>" [--reset]
  python build/release_batch.py done
  python build/release_batch.py abort
  python build/release_batch.py leave --id <entry> [--force]
  python build/release_batch.py lead --holder "<session>" [--max N] [--from gates|main|sync|deploy|push]
  python build/release_batch.py drive --holder "<session>" [--batches N] [--wait 1800] [--idle 0] [--stopped-sessions] [--auto-drop]
ship and wait end with one line, `RESULT: <STATE>: ...`: LEADER (you hold the lock; from ship, lead already runs the
release steps in the background and the line says its log, or why it does not: then run them), SHIPPED
(live), LEFT_OUT (why), WAITING (run the same command again), TURN (run take now), HALF_FORMED (run abort), GONE.
On the tools lane ship and join end SHIPPED (on main: nothing of it is deployed), WAITING, CLASH (rebase, push, run
again) or FAILED (a check failed; nothing was pushed), the last two with exit 3.
Test: python build/verify_release_batch.py; the tools lane: python build/verify_release_catch_up.py (section 18)
"""
from __future__ import annotations

import argparse
import ast
import base64
import concurrent.futures
import contextlib
import datetime as dt
import fnmatch
import functools
import hashlib
import io
import itertools
import json
import math
import os
import re
import shlex
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from pathlib import Path
try:
    from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
except ImportError:  # pragma: no cover
    ZoneInfo = None  # type: ignore[assignment]
    ZoneInfoNotFoundError = Exception  # type: ignore[assignment]

sys.path.insert(0, str(Path(__file__).resolve().parent))

import _browser_lanes as BL  # noqa: E402
import _gate_clock as GC  # noqa: E402
import release_lock as RL  # noqa: E402
import release_scope as RS  # noqa: E402
import gates_set_aside as GSA  # noqa: E402  (the few gates that may wait while they fail on unchanged main)
import gate_manifest as GM  # noqa: E402
import _wsl_fast as WF  # noqa: E402  (THEO-Linux WSL2 runner for merge/normalise loops)
import release_tiers as RT  # noqa: E402
import shell_versions as SV  # noqa: E402  (MAJOR.MINOR.PATCH by the kind of change; releases counted in shipped versions)

# Some offline gates copy only the older set of release scripts into a fixture.
if Path(__file__).with_name("release_reservation.py").is_file():
    import release_reservation as RR
else:
    RR = None
try:
    import release_overlap as RO   # diagnostics only, called through _overlap_note
except Exception:  # noqa: BLE001 - missing or broken, a release runs without it
    RO = None

classify_release_scope = RS.classify_release_scope

try:
    sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)
except Exception:
    pass

ISABI_ROOT = RL.ISABI_ROOT
QUEUE_NS = "refs/release-queue"            # on the remote: one ref per change waiting to ship
SEEN_NS = "refs/isabi-release-queue"       # local copies of those refs (so ENTRY.json can be read)
BATCH_FILE = "isabi-release-batch.json"    # in this worktree's git dir: the batch this worktree leads
JOINED_FILE = "isabi-release-joined.json"  # in this worktree's git dir: entries joined from here
TEMP_INDEX = "isabi-release-batch.index"
APP_STAMP_FILES = ("sw.js", "index.html", "manifest.json")
D1_STORE_FILE = "functions/_lib/d1_store.js"
APP_SERVER_FILE = "server.py"
MAX_MIN_SHELL_LAG = 15
MIN_SHELL_TARGET_LAG = 10
DRIVE_FAIL_TTL_MIN = 10
BEIRUT_WINDOW_HOURS = (6, 14)
BEIRUT_WINDOW_OPEN_MIN = 90
FLUSH_WINDOW_ENV = "ISABI_FLUSH_RELEASE_WINDOW"


def _last_sunday(year: int, month: int) -> dt.date:
    next_month = dt.date(year + (1 if month == 12 else 0), 1 if month == 12 else month + 1, 1)
    last_day = next_month - dt.timedelta(days=1)
    offset = (last_day.weekday() + 1) % 7
    return last_day - dt.timedelta(days=offset)


class _BeirutFallbackTz(dt.tzinfo):
    """Asia/Beirut fallback when tzdata is absent on Windows: EET (UTC+2) / EEST (UTC+3, last Sun Mar..last Sun Oct)."""

    def _is_dst(self, d: dt.datetime) -> bool:
        naive = d.replace(tzinfo=None)
        dst_start = dt.datetime.combine(_last_sunday(naive.year, 3), dt.time(0, 0))
        dst_end = dt.datetime.combine(_last_sunday(naive.year, 10), dt.time(0, 0))
        return dst_start <= naive < dst_end

    def utcoffset(self, d: dt.datetime | None) -> dt.timedelta:
        if d is None:
            return dt.timedelta(hours=2)
        return dt.timedelta(hours=3 if self._is_dst(d) else 2)

    def dst(self, d: dt.datetime | None) -> dt.timedelta:
        if d is None:
            return dt.timedelta(0)
        return dt.timedelta(hours=1 if self._is_dst(d) else 0)

    def tzname(self, d: dt.datetime | None) -> str:
        return "EEST" if (d is not None and self._is_dst(d)) else "EET"

    def fromutc(self, d: dt.datetime) -> dt.datetime:
        naive_utc = d.replace(tzinfo=None)
        dst_start_utc = dt.datetime.combine(_last_sunday(naive_utc.year, 3) - dt.timedelta(days=1), dt.time(22, 0))
        dst_end_utc = dt.datetime.combine(_last_sunday(naive_utc.year, 10) - dt.timedelta(days=1), dt.time(21, 0))
        hrs = 3 if dst_start_utc <= naive_utc < dst_end_utc else 2
        return (d + dt.timedelta(hours=hrs)).replace(tzinfo=self)


_BEIRUT_FALLBACK_TZ = _BeirutFallbackTz()


def _beirut_tz() -> dt.tzinfo:
    if ZoneInfo is not None:
        try:
            return ZoneInfo("Asia/Beirut")
        except ZoneInfoNotFoundError:
            pass
    return _BEIRUT_FALLBACK_TZ


def beirut_release_window(now: dt.datetime | None = None) -> tuple[bool, dt.datetime]:
    """Return `(in_open_window, release_after_utc)` for twice-daily Asia/Beirut release windows (06:00 & 14:00, 90m open)."""
    now_utc = (now or RL._now()).astimezone(dt.timezone.utc)
    tz = _beirut_tz()
    local = now_utc.astimezone(tz)
    day = local.date()
    candidates: list[tuple[dt.datetime, dt.datetime]] = []
    for d_off in (0, 1):
        d_cur = day + dt.timedelta(days=d_off)
        for hr in BEIRUT_WINDOW_HOURS:
            start_l = dt.datetime(d_cur.year, d_cur.month, d_cur.day, hr, 0, tzinfo=tz)
            end_l = start_l + dt.timedelta(minutes=BEIRUT_WINDOW_OPEN_MIN)
            candidates.append((start_l, end_l))
    for start_l, end_l in candidates:
        if start_l <= local < end_l:
            return True, now_utc
        if local < start_l:
            return False, start_l.astimezone(dt.timezone.utc)
    return False, candidates[-1][0].astimezone(dt.timezone.utc)


def is_window_held(entry: dict, now: dt.datetime | None = None) -> bool:
    """True while a `--windowed` polish entry should wait for the next Asia/Beirut release window (or urgent batch)."""
    if not entry or not entry.get("windowed"):
        return False
    if (os.environ.get(FLUSH_WINDOW_ENV) or "").strip() == "1":
        return False
    now_utc = (now or RL._now()).astimezone(dt.timezone.utc)
    in_open, _ = beirut_release_window(now_utc)
    if in_open:
        return False
    wa = RL._parse_iso(str(entry.get("windowAfter") or ""))
    if wa is not None:
        return now_utc < wa.astimezone(dt.timezone.utc)
    return True
PRE_DEPLOY_STEPS = ("static", "gates", "main", "sync", "commit")
POST_COMMIT_STEPS = ("deploy", "push")   # safe to repeat: the same committed bundle is uploaded, a push is a fast-forward
POST_COMMIT_RERUNS_PER_BATCH = 1         # drive --auto-drop: a batch that stopped at one of them is run on once, after
POST_COMMIT_RERUN_WAIT_S = 60            # ...this long
_RE_D1_MIN_SHELL = re.compile(r"(export\s+const\s+MIN_SYNC_SHELL_VER\s*=\s*['\"])([^'\"]+)(['\"])")
_RE_SRV_MIN_SHELL = re.compile(r"(^MIN_SYNC_SHELL_VER\s*=\s*['\"])([^'\"]+)(['\"])", re.M)
I18N_DICT_FILE = "build/i18n_dict.json"
I18N_ENGINE_FILE = "build/i18n_engine.js"
I18N_COMPILER_FILE = "build/build_i18n.py"
I18N_AUDIT_FILE = "build/audit_i18n.py"
I18N_OUT_FILE = "js/i18n.js"
I18N_SECTIONS = ("ar", "fr", "noun_plurals", "search_terms")
_MISSING = object()
SITE_GENERATED_DIR = "app"
SITE_GENERATED_FILE = "functions/_lib/deployed_shell.js"
SYNC_APP_FILE = "build/sync_app.py"
SYNC_GATE_TARGETS = ("RELEASE_GATES", "SEED_RELEASE_GATES")
MAX_AUTO_DROPS_PER_BATCH = 6
FLAKE_RERUNS_PER_BATCH = 1  # drive --auto-drop: a sync gate that fails in the step but passes alone is waited out this often
MAIN_RED_FILE = "isabi-release-main-red.json"  # in this worktree's git dir: a shared check failed on main (_main_red_note)
MAIN_RED_HOLD_MIN = 30      # a shared check failed on main itself: nothing is led for this long, unless a main moves
MOVED_BACK_FILE = "isabi-release-moved-back.json"  # in this worktree's git dir: batches drive gave back for a moved main
MOVED_BACK_MAX = 2          # drive --auto-drop gives back at most this many batches in a row because a main moved
                            # (counted from 0 again only when a batch ships from that worktree, or a person aborts there)
MOVED_BACK_ENV = "ISABI_DRIVE_MOVED_GIVE_BACK"  # "off": drive stops at a moved main as before, for a person to abort
ALONE_HOLD_MIN = 240        # a change that failed with nothing to compare it with is held this long at most (_hold_order)
STATES = ("waiting", "left_out", "shipped")
STALE_AFTER_MIN = 180   # a waiting entry whose session gave no sign of life for this long is skipped, not shipped
HEARTBEAT_S = 600       # a session waiting in line refreshes its entry this often
KEEPALIVE_MAX_S = 48 * 3600  # background ship/wait keepalive hard lifetime cap so nothing runs forever
KEEPALIVE_PREFIX = "isabi-release-keepalive-"
NO_KEEPALIVE_ENV = "ISABI_NO_KEEPALIVE"
SHIPPED_KEEP_H = 24     # a shipped entry is cleared this long after its ship (THEO's "Live" reads it until then)
PRUNE_SHIPPED_WT_ENV = "ISABI_PRUNE_SHIPPED_WT"  # "off"/"0"/"false": skip auto-deleting shipped origin/wt/* in done()
DEAD_KEEP_DAYS = 7      # left-out, unreadable and abandoned waiting entries are cleared after this long
HEAD_START_S = 60       # a waiter that is Nth in line leads only after the lock has been free N * this long
DEFAULT_WAIT_S = 540    # under the 10 minute limit of a foreground command; run again to keep waiting
TAKE_BUDGET_S = 180     # ship does not start forming a batch with less than this left after a long wait
POLL_S = 20
CF_POLL_S = 5
MAX_BATCH = 3           # a leader takes at most this many changes per batch (owner 2026-11-25); 0 = no limit
MAX_BATCH_LONG = 6      # ...and this many while the line is long (owner 2026-11-26)
LONG_LINE_OVER = 6      # the line is long when more than this many changes wait
MAX_BATCH_ENV = "ISABI_BATCH_MAX"   # fixes the limit for one command, long line or not (take/ship --max N does the same)
LEAD_FILE = "isabi-release-lead.json"      # in this worktree's git dir: how far `lead` got with the batch led here
RELEASE_LOG_ENV = "THEO_RELEASE_LOG"
RELEASE_LOG_LOCK_NAME = ".theo-release-roll.lock"
MAX_LOG_NOTE_BYTES = 1400
MAX_RELEASE_LOG_LINE_BYTES = 2200
_LOG_ID_RE = re.compile(r"`#([A-Za-z][A-Za-z0-9_-]{2,})(:conditional)?`")
_HEX_COLOUR_RE = re.compile(r"^(?=[0-9A-Fa-f]*\d)(?:[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$")
_NON_DOM_PROSE_IDS = frozenset({"idx", "hsp_expenses", "NNN"})
_CONDITIONAL_SAFE_IDS = frozenset({
    "indEntryScanFileInput", "permSelectAllTabsPagesCb",
    "authGate", "loginScreen", "loginCard", "loginForm", "quickSeatList",
    "pinSetupOverlay", "stepUpAuthModal", "suaPinInput", "suaAiBriefBox", "nuRolePopover", "nu_auth_mode",
    "tabletKeysModal", "kioskStationKeysOpenBtn",
    "mobileSubnav", "mobileBottomNav", "mobileDrawer", "mobilePageGuideBtn", "mobileLangBtn", "mobileSearchBtn",
    "thermalPrintModal", "docCamModal", "docCamCardSubBar", "docCamTopDeck", "docCamConfirmBtn",
    "docCamGuide", "docCamPhoneQrBtn", "pscCardSubBar", "phoneScanCompanionShell",
    "ssPageSwitcher", "ssSplitPreviewPane", "faceCamVideo", "faceEnrollModal",
    "entryUnsavedPrompt", "indUnsavedPrompt", "telHistoryReconDrawer",
    "hldReopenAllEntitiesBtn", "pgTourSpotlight", "pgTourCard", "pgInlineAnswerBox", "stmtPinnedCoverNote", "aieFuzzyPartyHint",
    "cfAppOnlyStrip", "cfSalesPanel", "cfExpPanel", "cfBorPanel", "cfBorUnsplitRow",
    "cfSalPanel", "cfExtPanel", "cfExtdConvPanel", "cfConvOnlyPanel",
})
_ALWAYS_REACHED_ROUTES = frozenset({"workspace", "sidebarNav", "railSystemBar", "hubSubtabBar", "companySwitch"})
# Entry tickets and passes kept by content (owner 2026-12-01, "the line is where problems get discovered"): see the
# section "entry tickets" below.
PASSES_ENV = "ISABI_RELEASE_PASSES"            # "off": lead neither reuses nor records passes (the checks of the line)
PASS_DIR_ENV = "ISABI_RELEASE_PASSES_DIR"      # where passes are kept (default ~/.theo/isabi-release-passes)
PASS_MAX_AGE_H = 6                             # a pass older than this is not reused
PASS_STEPS = ("gates", "main", "sync")
TICKETS_ENV = "ISABI_TICKETS"                  # "off": no ticket is asked for (the checks of the line; an emergency)
TICKET_DIR_ENV = "ISABI_RELEASE_TICKETS_DIR"   # where tickets are kept (default ~/.theo/isabi-release-tickets)
TICKET_MAX_BEHIND = 5       # releases main may be ahead of the main a ticket's preflight ran on
TICKET_MAX_AGE_H = 24       # at the moment a change joins; a change already in line with its ticket keeps both
REJOIN_FULL_ENV = "ISABI_REJOIN_FULL"   # "off": a change left out for a failed gate rejoins on any ticket (as before 2026-12-10)
# Passes and tickets written by an earlier form of these rules are not read: 2 = the trees are read again when a step
# ends, a file git does not know counts as a change, and a shell that skips checks leaves no pass.
STORE_V = 2
PREFLIGHT_DIR_ENV = "ISABI_PREFLIGHT_DIR"      # where preflight builds its throwaway trees (default ~/.theo/isabi-preflight)
PREFLIGHT_LOG_DIR = "isabi-preflight-logs"     # in this worktree's git dir: one log per step of `preflight`
LEADER_SYNC_MARK_ENV = "ISABI_LEADER_SYNC_MARK_FILE"
LEADER_SYNC_THROTTLE_ENV = "ISABI_LEADER_SYNC_THROTTLE"
PREFLIGHT_RUN_ENV = "ISABI_PREFLIGHT_RUN"
PREFLIGHT_THROTTLE_ENV = "ISABI_PREFLIGHT_THROTTLE"
PREFLIGHT_MAX_ENV = "ISABI_PREFLIGHT_MAX"
PREFLIGHT_LEADER_SYNC_MAX_ENV = "ISABI_PREFLIGHT_LEADER_SYNC_MAX"
PREFLIGHT_SLOT_WAIT_MAX_ENV = "ISABI_PREFLIGHT_SLOT_WAIT_S"
PREFLIGHT_LEADER_SYNC_WAIT_MAX_ENV = "ISABI_PREFLIGHT_LEADER_SYNC_WAIT_S"
PREFLIGHT_THROTTLE_POLL_ENV = "ISABI_PREFLIGHT_THROTTLE_POLL_S"
DEFAULT_PREFLIGHT_HOST_MAX = 2
DEFAULT_PREFLIGHT_LEADER_SYNC_MAX = 1
DEFAULT_PREFLIGHT_SLOT_WAIT_S = 5400
DEFAULT_PREFLIGHT_LEADER_SYNC_WAIT_S = 2700
PREFLIGHT_THROTTLE_POLL_S = 1.0
LEADER_SYNC_HEARTBEAT_S = 10.0
LEADER_SYNC_STALE_MS = 45_000
LEADER_SYNC_MAX_MS = 120 * 60 * 1000
PREFLIGHT_HOST_SLOTS_DIRNAME = ".host-slots"
PREFLIGHT_HOST_SLOT_STALE_MS = 60_000
PREFLIGHT_HOST_SLOT_MAX_AGE_MS = 8 * 3600 * 1000
LEAD_LOG_DIR = "isabi-release-lead-logs"   # in this worktree's git dir: one log per step of `lead`
LEAD_PID_FILE = "isabi-release-lead.pid"   # in this worktree's git dir: the one `lead` running here
LEAD_RENEW_S = 600      # `lead` renews the release lock this often while a step runs
LEAD_POLL_S = 15        # ...and looks at the running step this often
DEPLOY_TIMEOUT_S = 2400
DEPLOY_REVIEW_MS = (DEPLOY_TIMEOUT_S + LEAD_POLL_S) * 1000
DRIVE_BUSY_MAX = 30     # `drive` gives up after this many batches in a row that another session took first
LEAD_RESULT_ENV = "ISABI_LEAD_RESULT_FILE"         # `drive` reads each batch's outcome from this file
SHIP_LEAD_ENV = "ISABI_SHIP_LEAD"   # "off": a ship that becomes LEADER only takes the lock (as before 2026-12-10; --no-lead)
SHIP_LEAD_CONFIRM_S = 30            # ship waits at most this long to see the lead it started claim the worktree
BATCH_LOG_ENV = "ISABI_RELEASE_BATCH_LOG"          # where `lead` keeps one line per batch (default ~/.theo/...)
FULL_GATES_ENV = "ISABI_FULL_GATES"                # "1": force full 145-gate + desktop/mobile main suite even on scoped diffs
SCOPED_FIRST_ENV = "ISABI_SCOPED_FIRST"            # "off": disable scoped-first micro-lanes; "1": enable on lead/take too
_DRIVE_SCOPED_FIRST_ENV = "ISABI_DRIVE_SCOPED_FIRST"  # internal env handoff from drive() to _spawn_lead()
MICRO_LANE_MAX_BATCH = 3                           # scoped-first micro-lanes ship 1..3 independent scoped entries at a time
MICRO_LANE_MAX_BYPASS = 2                          # max shipped micro-batches that may overtake a waiting entry before FIFO wins
MICRO_LANE_MAX_BYPASS_ENV = "ISABI_MICRO_LANE_MAX_BYPASS"
# Release lanes Phase 6, exact code (owner 2026-12-12; see "checked before the lock, on the exact code it ships as").
EXACT_FIRST_ENV = "ISABI_EXACT_FIRST"              # "off": the line as before Phase 6; "on": also for take/lead/ship
_DRIVE_EXACT_FIRST_ENV = "ISABI_DRIVE_EXACT_FIRST"  # internal env handoff from drive() to _spawn_lead()
EXACT_RECHECK_MAX = 2          # re-checks before the lock for one change; past them it goes through the line as before
EXACT_READY_MARGIN_H = 0.5     # a ticket this close to PASS_MAX_AGE_H is not ready: its passes would run out under the lock
PREFLIGHT_FULL_ENV = "ISABI_PREFLIGHT_FULL"        # "off": a preflight without --full runs the suites only (as before)
POST_SWEEP_ENV ="ISABI_POST_SWEEP"                # "spawn"/"1": legacy self-spawn opt-in (default: host-idle scheduler in theo-hub)
POST_SWEEP_DIR_ENV = "ISABI_POST_SWEEP_DIR"        # detached worktree & PID directory for post-deploy full sweep
POST_SWEEP_STOP_ENV = "ISABI_POST_SWEEP_STOP_FILE" # stop-file path written by theo-hub when a release, quiet host, or battery interrupts
POST_SWEEP_STALE_S = 5400    # seconds before a different host's `running` post-deploy sweep mark is considered orphaned
DRIVE_WAIT_S = 1800     # `drive` waits this long for another session's release to end before returning WAITING
_IDENT = {"GIT_AUTHOR_NAME": "ISABI release batch", "GIT_AUTHOR_EMAIL": "release-batch@isabi.invalid",
          "GIT_COMMITTER_NAME": "ISABI release batch", "GIT_COMMITTER_EMAIL": "release-batch@isabi.invalid"}


_mono = time.monotonic  # the clock for waits and budgets (the gate swaps it to test them without waiting)


class BatchError(RL.LockError):
    """The line or the batch cannot be used as asked; the message says what to do."""


def _runner_hash() -> str:
    """This file by content, as the process loaded it. Never raises."""
    try:
        return hashlib.sha256(Path(__file__).read_bytes()).hexdigest()[:16]
    except OSError:
        return ""


RUNNER_HASH = _runner_hash()   # read once, at import: which release_batch.py a batch log line was written by


def _reservation(cwd: Path):
    if RR is None:
        if os.environ.get("ISABI_RELEASE_RESERVATION", "").strip().lower() == "enforce":
            raise BatchError("Release reservation enforcement requires build/release_reservation.py.")
        return None
    mode = RR.mode(cwd)
    return RR.Reservation(mode) if mode != "off" else None


def _check_stage(unit: dict) -> str:
    # Unit names can contain arbitrary gate commands. Send only these labels.
    return {"main:desktop": "Desktop", "main:mobile": "Mobile", "main:boot": "Startup",
            BROWSER_FREE_KEY: "Browser-free checks", "sync": "Bundle and release checks",
            "commit": "Commit bundle", "push:app": "Push app", "push:site": "Push site",
            "done": "Verify release"}.get(unit["key"], "Quick checks" if unit["step"] == "static" else "Change checks")


# A dropped connection (Wi-Fi, DNS, a GitHub hiccup) is no reason to give up a place in line: reading the line retries,
# and a session waiting in line keeps waiting through it. 2026-11-18: one "Recv failure: Connection was reset" ended the
# waits of six sessions at once (exit 2) and their entries went stale for 3 hours.
_NET_ERR_RE = re.compile(
    r"Could not resolve host|Connection (?:was )?reset|Recv failure|Send failure|Failed to connect|"
    r"Connection timed out|Operation timed out|Connection refused|Network is unreachable|"
    r"remote end hung up|early EOF|Empty reply from server|SSL connection timeout|gnutls_handshake\(\) failed|"
    r"did not finish \(TimeoutExpired\)|The requested URL returned error: 5\d\d|"
    r"HTTP Error (?:429|5\d\d)|URLError|RemoteDisconnected|timed out|EOF occurred in violation of protocol|"
    # Only the schannel errors that clear by themselves: an untrusted root or a failed revocation check (a proxy or an
    # antivirus intercepting TLS) stays until someone fixes it, so it must be reported, not waited out.
    r"schannel: (?:failed to receive handshake|server closed (?:the connection )?abruptly|failed to decrypt data)|"
    # Not the network but just as passing: every session ships from the same checkout, so two sessions fetching the
    # line or the lock at once race on the same local ref. Only that race: a lock FILE left behind by a killed git
    # ("Unable to create '...lock': File exists") stays until removed and must be reported. Never apply this pattern
    # to push output (a lost compare-and-swap on GitHub reads the same and is not passing).
    r"cannot lock ref '[^']*': is at [0-9a-f]+ but expected [0-9a-f]+", re.IGNORECASE)
NET_RETRY_S = (5, 15)   # pauses between the attempts of one read of the line
_sleep = time.sleep     # the gate swaps it to test the retries without waiting
_inner_retries = [True]  # wait() turns these off: its own loop retries, within its own deadline


def _is_net_error(text: str) -> bool:
    """True when a git failure is the network, not the repository: worth waiting out, never worth giving up for."""
    return bool(_NET_ERR_RE.search(text or ""))


def _offline_hint(msg: str, err: str, entry_id: str) -> str:
    """A WAITING message that ended on a network error names `wait --id` (ship re-joins first and is not tolerant)."""
    if not _is_net_error(err):
        return msg
    return f"{msg} Offline: keep waiting with: python build/release_batch.py wait --id {entry_id}"


# ------------------------------------------------------------------------------------------------------ git plumbing

def _run(args: list[str], cwd: Path, *, data: bytes = b"", env_extra: dict | None = None, check: bool = True,
         timeout: int = 180) -> subprocess.CompletedProcess:
    """git with bytes in and out (file contents pass through untouched)."""
    env = dict(os.environ)
    env.setdefault("GIT_TERMINAL_PROMPT", "0")
    if env_extra:
        env.update(env_extra)
    can_retry = bool(args and args[0] in ("fetch", "ls-remote") and not data)
    pauses = list(NET_RETRY_S) if (can_retry and _inner_retries[0]) else []
    while True:
        try:
            r = subprocess.run(["git", *args], cwd=str(cwd), input=data, capture_output=True, timeout=timeout, env=env)
            err = "" if r.returncode == 0 else ((r.stderr or r.stdout).decode("utf-8", errors="replace").strip() or f"git {args[0]} exit {r.returncode}")
        except (OSError, subprocess.TimeoutExpired) as exc:
            r = None
            err = f"git {' '.join(args[:3])} did not finish in {cwd} ({type(exc).__name__})"
        if not err:
            return r
        if pauses and _is_net_error(err):
            _sleep(pauses.pop(0))
            continue
        if r is None:
            raise BatchError(err) from None
        if check:
            msg = (r.stderr or r.stdout).decode("utf-8", errors="replace").strip()[:400]
            raise BatchError(f"git {' '.join(args[:3])} failed in {cwd}: {msg}")
        return r


def _out(args: list[str], cwd: Path, **kw) -> str:
    return _run(args, cwd, **kw).stdout.decode("utf-8", errors="replace").strip()


def _fetch_main(repo: Path) -> None:
    pauses = list(NET_RETRY_S) if _inner_retries[0] else []
    while True:
        try:
            getattr(RL, "_fetch_main")(repo)
            return
        except RL.LockError as exc:
            if not pauses or not _is_net_error(str(exc)):
                raise
            _sleep(pauses.pop(0))


def _ident_env(repo: Path) -> dict:
    """The user's own git identity when there is one; the batch identity otherwise (CI, a bare test clone)."""
    if os.environ.get("GIT_AUTHOR_NAME") and os.environ.get("GIT_COMMITTER_NAME"):
        return {}
    name = _out(["config", "user.name"], repo, check=False)
    mail = _out(["config", "user.email"], repo, check=False)
    return {} if name and mail else dict(_IDENT)


def _blob(repo: Path, rev_path: str) -> bytes | None:
    r = _run(["cat-file", "blob", rev_path], repo, check=False)
    return r.stdout if r.returncode == 0 else None


def _head(repo: Path) -> str:
    return _out(["rev-parse", "HEAD"], repo)


def _known_commit(repo: Path, sha: str) -> bool:
    return _run(["cat-file", "-e", f"{sha}^{{commit}}"], repo, check=False).returncode == 0


def _dirty(repo: Path) -> list[str]:
    # Not _out: it trims the text, and the first line of a status may begin with a space (" M path").
    raw = _run(["status", "--porcelain", "--untracked-files=no"], repo).stdout.decode("utf-8", errors="replace")
    return [ln for ln in raw.splitlines() if ln.strip()]


def _require_clean(repo: Path, label: str) -> None:
    d = _dirty(repo)
    if d:
        raise BatchError(f"{label} worktree {repo} has uncommitted changes ({', '.join(x[3:] for x in d[:5])}"
                         f"{', ...' if len(d) > 5 else ''}): commit or stash them first; the batch is built by checking out "
                         "origin/main here.")


def app_root(cwd: Path) -> Path:
    """The isabi-app worktree next to this isabi worktree (the same rule as sync_app.py)."""
    for name in ("isabi-app", "mfg-web"):
        p = cwd.parent / name
        if (p / ".git").exists():
            return p
    raise BatchError(f"no isabi-app worktree next to {cwd} (expected {cwd.parent / 'isabi-app'}): a batch needs the pair "
                     "side by side, like sync_app.py.")


# ------------------------------------------------------------------------------------------------- version stamps

_RE_CACHE = re.compile(rb"(isabi-mfg-v)[0-9]+(?:\.[0-9]+)*")
_RE_HTML_VER = re.compile(rb"(__MFG_SHELL_VER\s*=\s*['\"])[0-9]+(?:\.[0-9]+)*(['\"])")
_RE_QUERY = re.compile(rb"(\?v=)[0-9]+\.[0-9]+\.[0-9]+")
_RE_VERSION = re.compile(r"^[0-9]+(\.[0-9]+){2}$")


def restamp(data: bytes, ver: str) -> bytes:
    """Every shell version stamp in a file set to `ver`: SHELL_CACHE, __MFG_SHELL_VER and the ?v=X.Y.Z query strings
    (the three places sync_app.py checks for parity). ?v=1 on vendor files and the data cache name are not stamps."""
    v = ver.encode("ascii")
    data = _RE_CACHE.sub(lambda m: m.group(1) + v, data)
    data = _RE_HTML_VER.sub(lambda m: m.group(1) + v + m.group(2), data)
    return _RE_QUERY.sub(lambda m: m.group(1) + v, data)


def shell_ver_of(data: bytes | None) -> str:
    m = re.search(rb"isabi-mfg-v([0-9]+(?:\.[0-9]+)*)", (data or b"")[:600])
    return m.group(1).decode("ascii") if m else ""


def _vt(ver: str) -> tuple[int, ...]:
    return tuple(int(x) for x in ver.split("."))


def next_version(level: str, *known: str) -> str:
    """One step above the highest of the given versions at `level` (breaking / feat / fix, or major / minor / patch):
    19.6.530 -> 20.0.0 / 19.7.0 / 19.6.531."""
    try:
        kind = SV.normalize_kind(level)
    except ValueError as exc:
        raise BatchError(str(exc)) from None
    have = [v for v in known if v and _RE_VERSION.match(v)]
    if not have:
        raise BatchError("no shell version could be read from live or main; pass --version")
    return SV.bump(max(have, key=_vt), kind)


def live_shell_version() -> str:
    fixed = os.environ.get("ISABI_RELEASE_LIVE_SHELL", "").strip()  # tests only
    if fixed:
        return "" if fixed == "unreadable" else fixed
    return shell_ver_of(RL._live_bytes("/app/sw.js"))


# Version levels are switched on by the owner, once (owner 2026-12-06): `build/version_levels.json` on isabi origin/main
# holding {"levels": "on"}. Until then every batch still moves the patch number and says which level it would have
# taken. Why a switch: release_batch.py from before levels refuses a MIN_SYNC_SHELL_VER floor on another MAJOR.MINOR
# line ("major/minor branch differs"), so after a first 19.7.0 a driver or a session still running that code would
# leave out every change it merges, for the dozen or so releases until the floor reaches the new line. Turn it on once
# the host driver has restarted on this code and the sessions' isabi worktrees are on it (git checkout --detach
# origin/main). ISABI_VERSION_LEVELS=on|off overrides it for one command (the gates; an emergency).
LEVELS_FILE = "build/version_levels.json"
LEVELS_ENV = "ISABI_VERSION_LEVELS"
MIN_SHELL_KEPT_ENV = "ISABI_MIN_SHELL_KEPT"   # "<floor>@<shell>": this batch kept the floor uncounted (sync_app.py notes it)


def _levels_on(cwd: Path) -> tuple[bool, str]:
    """(are version levels on?, where that was read). Never raises: unreadable = off."""
    raw = os.environ.get(LEVELS_ENV, "").strip().lower()
    if raw in ("on", "1", "true", "yes"):
        return True, f"{LEVELS_ENV}=on"
    if raw in ("off", "0", "false", "no"):
        return False, f"{LEVELS_ENV}=off"
    try:
        doc = json.loads((_blob(cwd, f"{RL.REMOTE}/main:{LEVELS_FILE}") or b"{}").decode("utf-8", errors="replace"))
    except (ValueError, RL.LockError, OSError):
        doc = {}
    on = isinstance(doc, dict) and str(doc.get("levels") or "").strip().lower() == "on"
    return on, f"{LEVELS_FILE} on {RL.REMOTE}/main"


def _version_plan(cwd: Path, app: Path, asked: str = "") -> dict:
    """What a batch's number is chosen from: the floor (the highest of live, isabi main and isabi-app main) and the
    number asked for with --version, if any. Live must be readable: a number at or below live would be refused by
    devices (minShellVer floor) or silently not update them. The level is not known yet: _plan_version adds it."""
    live = live_shell_version()
    if not live:
        raise BatchError(f"cannot read the live shell version from {RL.LIVE_BASE}/app/sw.js; not choosing a version blind. "
                         "Check the network and run again.")
    site_main = shell_ver_of(_blob(cwd, f"{RL.REMOTE}/main:app/sw.js"))
    app_main = shell_ver_of(_blob(app, f"{RL.REMOTE}/main:sw.js"))
    have = [v for v in (live, site_main, app_main) if v and _RE_VERSION.match(v)]
    if not have:
        raise BatchError("no shell version could be read from live or main; pass --version")
    floor = max(have, key=_vt)
    asked = (asked or "").strip().lstrip("v")
    if asked:
        if not _RE_VERSION.match(asked):
            raise BatchError(f"--version {asked!r} is not X.Y.Z")
        if _vt(asked) <= _vt(floor):
            raise BatchError(f"--version {asked} is not above {floor} (live {live or '?'}, isabi main {site_main or '?'}, "
                             f"isabi-app main {app_main or '?'})")
    levels, levels_from = _levels_on(cwd)
    return {"floor": floor, "asked": asked, "live": live, "siteMain": site_main, "appMain": app_main,
            "levels": levels, "levelsFrom": levels_from}


def _plan_kind(plan: dict, kind: str) -> str:
    """The kind the number moves by: `kind`, or fix while version levels are off (see LEVELS_FILE)."""
    return kind if plan.get("levels", True) else "fix"


def _plan_version(plan: dict, kind: str, base: str = "") -> str:
    """The number for changes of `kind` (the highest in the batch): one step at that level above the floor (or above
    `base`, the isabi-app main the batch was built on, when that is higher). A --version asked for must not be lower
    than that: a batch with a feat never ships as 19.6.531. While levels are off (LEVELS_FILE) that step is a patch."""
    kind = _plan_kind(plan, kind)
    floor = max((v for v in (str(plan.get("floor") or ""), base) if v and _RE_VERSION.match(v)), key=_vt)
    need = SV.bump(floor, kind)
    asked = str(plan.get("asked") or "")
    if asked:
        if _vt(asked) < _vt(need):
            raise BatchError(f"--version {asked} is lower than these changes need: they include a {kind} change "
                             f"({SV.LEVEL_OF[kind].upper()} level), so the batch ships as {need} or "
                             f"higher (floor {floor}). Leave --version out, or ask for {need} or above.")
        return asked
    return need


def batch_version(cwd: Path, app: Path, asked: str = "", level: str = "fix") -> str:
    """The number a batch of changes of kind `level` ships as (the floor plus one step at that level), or `asked`
    when it is above the floor and not lower than that level needs."""
    try:
        kind = SV.normalize_kind(level)
    except ValueError as exc:
        raise BatchError(str(exc)) from None
    return _plan_version(_version_plan(cwd, app, asked), kind)


def _entry_change(cwd: Path, app: Path | None, entry: dict) -> dict:
    """The kind of one change (breaking / feat / fix / none) and where it was read: {"kind", "from": declared /
    commits / default, "commit": the subject that set it, "unknown": subjects counted as fix by default}. Declared
    (ship / join --change) wins; otherwise the change's own commits, the ones not on origin/main, are read now (so a
    change already partly shipped through another is judged on what is left); when they cannot be read, the kind
    recorded at join, else fix."""
    rec = entry.get("change") if isinstance(entry.get("change"), dict) else {}
    if rec.get("from") == "declared" and rec.get("kind") in SV.KINDS:
        return {"kind": rec["kind"], "from": "declared", "commit": "", "unknown": []}
    got = _commits_change(cwd, app, entry)
    if got is not None and got["count"]:
        return {"kind": got["kind"], "from": "commits", "commit": got["commit"], "unknown": got["unknown"]}
    if rec.get("kind") in (*SV.KINDS, "none"):
        return {"kind": rec["kind"], "from": str(rec.get("from") or "commits"), "commit": str(rec.get("commit") or ""),
                "unknown": list(rec.get("unknown") or [])[:5]}
    return {"kind": "fix", "from": "default", "commit": "", "unknown": []}


def _check_change_kind(cwd: Path, selection: dict, inferred: dict, *, fetch_site: bool = False) -> None:
    """Check new entries before any queue mutation. Older queued entries can still drain."""
    declared = selection.get("from") == "declared"
    if declared and SV.rank(selection["kind"]) >= SV.rank(inferred["kind"]):
        return
    if not declared and not inferred.get("unknown") and inferred.get("from") != "default":
        return
    if fetch_site:
        _fetch_main(cwd)  # app-only join needs the current levels switch
    if not _levels_on(cwd)[0]:
        return
    if declared:
        raise BatchError(f"--change {selection['kind']} would understate {inferred['commit']!r}. "
                         f"Use at least --change {inferred['kind']}.")
    example = (inferred.get("unknown") or ["unreadable commit history"])[0]
    raise BatchError(f"Cannot infer release impact from {example!r}. Declare the highest impact with "
                     "--change fix (repair), --change feat (new capability) or --change breaking (major).")


def _commits_change(cwd: Path, app: Path | None, entry: dict) -> dict | None:
    """SV.kind_of_commits of a change's commits not on origin/main, both halves; None when a half cannot be read."""
    commits: list[tuple[str, str]] = []
    for kind, repo in (("app", app), ("site", cwd)):
        sha = str((entry.get(kind) or {}).get("sha") or "")
        if not sha:
            continue
        if repo is None:
            return None
        got = SV.branch_commits(repo, sha, f"{RL.REMOTE}/main")
        if got is None:
            return None
        commits += got
    return SV.kind_of_commits(commits)


def _change_record(c: dict) -> dict:
    """What an entry keeps of its kind (`change`): small, and only what status and the sidebars can show."""
    out = {"kind": c["kind"], "from": c["from"]}
    if c.get("commit"):
        out["commit"] = str(c["commit"])[:120]
    if c.get("unknown"):
        out["unknown"] = [str(s)[:80] for s in c["unknown"][:3]]
        out["unknownCount"] = len(c["unknown"])
    return out


def _change_text(c: dict) -> str:
    if c["from"] == "declared":
        return f"{c['kind']} (declared with --change)"
    if c["from"] == "commits":
        return f"{c['kind']} (from commit \"{c.get('commit') or '?'}\")" if c["kind"] != "none" else \
            "none (only test, docs, ci or build commits)"
    return f"{c['kind']} (default: its commits could not be read)"


def _batch_change(cwd: Path, app: Path, entries: list[dict]) -> tuple[str, str, list[str]]:
    """(kind, why, notes) of a batch: the highest kind of its changes (at least fix: a new number moves at least the
    last place), the sentence that says which change set it and how, and one note per change whose commit subjects
    named no known type (counted as fix by default)."""
    per = [(e, _entry_change(cwd, app, e)) for e in entries]
    kind = SV.highest(c["kind"] for _e, c in per)
    top = [(e, c) for e, c in per if c["kind"] == kind]
    if not top:   # only test / docs / ci / build changes: a new number still moves the last place
        why = (f"{SV.LEVEL_OF[kind]} ({kind}): no change in the batch needs more than a patch ("
               + "; ".join(f"{e['id']}: {_change_text(c)}" for e, c in per[:3]) + ")")
    else:
        why = (f"{SV.LEVEL_OF[kind]} ({kind}): "
               + "; ".join(f"{e['id']} ({str(e.get('summary') or '')[:60]}): {_change_text(c)}" for e, c in top[:3])
               + (f"; and {len(top) - 3} more" if len(top) > 3 else ""))
        rest = [c["kind"] for _e, c in per if c["kind"] != kind]
        if rest:
            why += f"; the other {len(rest)}: " + ", ".join(sorted(set(rest), key=SV.rank, reverse=True))
    notes = []
    for e, c in per:
        if c.get("unknown"):
            notes.append(f"{e['id']}: {len(c['unknown'])} commit subject(s) name no Conventional Commit type and count as "
                         f"fix (the default), e.g. \"{c['unknown'][0][:80]}\"; declare the kind with --change when that "
                         "is wrong")
        elif c["from"] == "default":
            notes.append(f"{e['id']}: its commits could not be read and it declared no --change: counted as fix")
    return kind, why, notes


# ------------------------------------------------------------------------------------------------------ the line

def _pub(entry: dict) -> dict:
    return {k: v for k, v in entry.items() if not k.startswith("_")}


def _supervised(entry: dict) -> bool:
    return ((isinstance(entry.get("request"), dict) and "review" in entry["request"])
            or (isinstance(entry.get("ticket"), dict) and "supervised" in entry["ticket"]))


def _entry_commit(entry: dict, cwd: Path, parent: str = "") -> str:
    body = json.dumps(_pub(entry), ensure_ascii=False, indent=1, sort_keys=True) + "\n"
    blob = RL._git(["hash-object", "-w", "--stdin"], cwd, input_text=body).stdout.strip()
    tree = RL._git(["mktree"], cwd, input_text=f"100644 blob {blob}\tENTRY.json\n").stdout.strip()
    args = ["commit-tree", tree, "-m", f"release line: {entry.get('holder', '?')}: {str(entry.get('summary', ''))[:80]}"]
    if parent:
        args += ["-p", parent]
    return RL._git(args, cwd).stdout.strip()


def _push_ref(ref: str, new_sha: str, expected_old: str, cwd: Path) -> bool:
    """Compare-and-swap on a remote ref, the same way as the lock: create = plain push that the server refuses when
    the ref exists; replace and delete = --force-with-lease on the exact value this session read, with no "+" in the
    refspec (a "+" makes git force the update and ignore a lease that does not match)."""
    if not expected_old and not new_sha:
        return False
    if not expected_old:
        args = ["push", "--porcelain", "--no-verify", RL.REMOTE, f"{new_sha}:{ref}"]
    else:
        spec = f"{new_sha}:{ref}" if new_sha else f":{ref}"
        args = ["push", "--porcelain", "--no-verify", f"--force-with-lease={ref}:{expected_old}", RL.REMOTE, spec]
    return RL._git(args, cwd, check=False, timeout=90).returncode == 0


# ------------------------------------------------------------------------------------------- owner priority jump
#
# Owner 2026-12-08 ("build them both"): the line is first come, first served, so a change the owner needs live now
# waited behind every change that joined before it (#22 in line that afternoon), and the only way round was to stop
# the other sessions one by one. Now the owner's word puts one waiting change first: `ship --priority` / `join
# --priority` when it joins, `prioritize --id <entry>` for one already in line (the THEO phone app's Ship Next).
#   - It is first in line order itself (_line_key), so everything that reads the line agrees: who leads next, the
#     place each session is told, the head start of the first in line, status.
#   - It ships in a batch of its own (it is marked --solo): nobody else's change can fail its batch, and a batch of
#     that one change on the same main reuses its preflight (see "entry tickets"), so it goes out in minutes.
#   - Its preflight goes ahead of other sessions' preflights for the PC's host slot and browser seats (preflight
#     --priority, or by itself once the change is marked in the line); the release leader still goes before it.
#   - Nothing that protects the line is waived: it still needs its entry ticket, a hold after a failure still holds
#     it, and a batch that is being released is never interrupted. At most PRIORITY_MAX changes carry the mark at once,
#     in the order they were given it (a line where everything is first has no order).
PRIORITY_MAX = 3
PRIORITY_SLOT_ENV_VALUE = "owner"     # ISABI_BROWSER_SLOT_PRIORITY for a preflight of a change the owner put first


def _priority(e: dict) -> dict | None:
    """The owner's "first in line" mark of an entry ({at, by, ...}), or None."""
    p = e.get("priority") if isinstance(e, dict) else None
    return p if isinstance(p, dict) and p.get("at") else None


def _line_key(e: dict) -> tuple:
    """Line order: the waiting changes the owner put first, in the order they were put there; then every entry by its
    id (the moment it joined). Only a waiting entry is moved: a shipped or left-out one stays where its id puts it."""
    p = _priority(e) if e.get("state") == "waiting" else None
    return (0, str(p["at"]), str(e["id"])) if p else (1, "", str(e["id"]))


def _parse_cf_entries(raw_entries) -> list[dict]:
    entries: list[dict] = []
    for item in raw_entries or []:
        if not isinstance(item, dict):
            continue
        name = str(item.get("id") or "")
        ver = str(item.get("version") or "")
        e = item.get("entry")
        if not name:
            continue
        if not isinstance(e, dict) or e.get("id") != name or e.get("state") not in STATES:
            e = {"id": name, "state": "unreadable", "holder": "?", "summary": "(entry cannot be read)"}
        e["_ref"], e["_sha"] = f"cf:{name}", ver
        entries.append(e)
    entries.sort(key=_line_key)
    return entries


def read_state(cwd: Path = ISABI_ROOT) -> tuple[str, dict, list[dict]]:
    """Atomic snapshot of (lock_ver_or_sha, lock_info, entries)."""
    pauses = list(NET_RETRY_S) if _inner_retries[0] else []
    if RL._release_backend(cwd) == "cloudflare":
        while True:
            try:
                res = RL._cf_request("GET", "/state")
                break
            except RL.LockError as exc:
                err = str(exc)
                if not pauses or not _is_net_error(err):
                    raise BatchError(f"cannot read the release state from Cloudflare ({err[:300]})") from None
                _sleep(pauses.pop(0))
        lock_ver, lock = RL._parse_cf_lock_payload(res, ver_key="lockVersion")
        return lock_ver, lock, _parse_cf_entries(res.get("entries"))
    line = read_line(cwd)
    lock_sha, lock = RL.read_remote_lock(cwd)
    return lock_sha, lock, line


def read_line(cwd: Path = ISABI_ROOT) -> list[dict]:
    """Every entry in the line, oldest first. Each carries `_ref` and `_sha` (the version/sha to compare-and-swap on).
    An entry that cannot be read is listed with state "unreadable" and never shipped."""
    pauses = list(NET_RETRY_S) if _inner_retries[0] else []
    if RL._release_backend(cwd) == "cloudflare":
        while True:
            try:
                res = RL._cf_request("GET", "/queue")
                break
            except RL.LockError as exc:
                err = str(exc)
                if not pauses or not _is_net_error(err):
                    raise BatchError(f"cannot read the release line from Cloudflare ({err[:300]})") from None
                _sleep(pauses.pop(0))
        return _parse_cf_entries(res.get("entries"))

    while True:
        try:
            r = RL._git(["fetch", "--no-tags", "--quiet", "--prune", RL.REMOTE, f"+{QUEUE_NS}/*:{SEEN_NS}/*"], cwd,
                        check=False, timeout=90)
            err = "" if r.returncode == 0 else ((r.stderr or r.stdout).strip() or f"git fetch exit {r.returncode}")
        except RL.LockError as exc:  # git hung or could not start
            err = str(exc)
        if not err:
            break
        if not pauses or not _is_net_error(err):
            raise BatchError(f"cannot read the release line from {RL.REMOTE} ({err[:300]})")
        _sleep(pauses.pop(0))
    out = RL._git(["for-each-ref", "--format=%(refname) %(objectname)", f"{SEEN_NS}/"], cwd).stdout
    entries = []
    for ln in out.splitlines():
        if not ln.strip():
            continue
        ref, sha = ln.split()
        name = ref[len(SEEN_NS) + 1:]
        raw = RL._git(["cat-file", "blob", f"{sha}:ENTRY.json"], cwd, check=False)
        try:
            e = json.loads(raw.stdout) if raw.returncode == 0 else None
        except ValueError:
            e = None
        if not isinstance(e, dict) or e.get("id") != name or e.get("state") not in STATES:
            e = {"id": name, "state": "unreadable", "holder": "?", "summary": "(entry cannot be read)"}
        e["_ref"], e["_sha"] = f"{QUEUE_NS}/{name}", sha
        entries.append(e)
    entries.sort(key=_line_key)
    return entries


def _create_entry(cwd: Path, entry: dict) -> dict:
    """Insert a brand-new entry into the line."""
    if RL._release_backend(cwd) == "cloudflare":
        res = RL._cf_request("POST", "/queue/cas", {"entryId": entry["id"], "expectedVersion": "", "entry": _pub(entry)})
        if not res.get("swapped"):
            raise BatchError(f"could not write {entry['id']} to Cloudflare release queue (already exists)")
        out = dict(entry)
        out["_ref"], out["_sha"] = f"cf:{entry['id']}", str(res.get("version") or "")
        return out
    commit = _entry_commit(entry, cwd)
    ref = f"{QUEUE_NS}/{entry['id']}"
    if not _push_ref(ref, commit, "", cwd):
        raise BatchError(f"could not write {ref} on {RL.REMOTE} (network, or no push rights)")
    out = dict(entry)
    out["_ref"], out["_sha"] = ref, commit
    return out


def _update_entry(cwd: Path, entry: dict, **changes) -> dict | None:
    """Write changed fields into an entry. None when it changed or went away on the remote since it was read."""
    new = _pub(entry)
    for k, v in changes.items():
        if v is None:
            new.pop(k, None)
        else:
            new[k] = v
    if RL._release_backend(cwd) == "cloudflare":
        res = RL._cf_request("POST", "/queue/cas", {"entryId": entry["id"], "expectedVersion": entry["_sha"], "entry": new})
        if not res.get("swapped"):
            return None
        new["_ref"], new["_sha"] = entry["_ref"], str(res.get("version") or "")
        return new
    commit = _entry_commit(new, cwd, parent=entry["_sha"])
    if not _push_ref(entry["_ref"], commit, entry["_sha"], cwd):
        return None
    new["_ref"], new["_sha"] = entry["_ref"], commit
    return new


def _delete_entry(cwd: Path, entry: dict) -> bool:
    if RL._release_backend(cwd) == "cloudflare":
        res = RL._cf_request("POST", "/queue/cas", {"entryId": entry["id"], "expectedVersion": entry["_sha"], "entry": None})
        return bool(res.get("swapped"))
    return _push_ref(entry["_ref"], "", entry["_sha"], cwd)


def _set_fields(cwd: Path, entry_id: str, changes: dict, *, only_if=None, tries: int = 4) -> dict | None:
    """Write fields into the entry as it is on the remote NOW, retrying when another session wrote it in between (a
    waiting session refreshes its entry while a leader marks it). None when the entry is gone, unreadable, or
    `only_if(entry)` says the change no longer applies."""
    for _ in range(max(1, tries)):
        cur = next((e for e in read_line(cwd) if e["id"] == entry_id), None)
        if cur is None or cur.get("state") not in STATES or (only_if is not None and not only_if(cur)):
            return None
        new = _update_entry(cwd, cur, **changes)
        if new is not None:
            return new
    return None


def _is_stale(entry: dict, now: dt.datetime | None = None) -> bool:
    """Pushed waiting entries no longer go STALE after 3 h (kept eligible up to DEAD_KEEP_DAYS = 7d)."""
    if any((entry.get(k) or {}).get("sha") for k in ("app", "site")):
        return False
    seen = RL._parse_iso(entry.get("seenAt") or entry.get("queuedAt") or "")
    cur = now if now is not None else RL._now()
    return seen is None or seen + dt.timedelta(minutes=STALE_AFTER_MIN) <= cur


def _waiting(line: list[dict], keep: str = "", *, now: dt.datetime | None = None) -> list[dict]:
    """The entries a leader would ship, in line order: all pushed waiting entries (`keep` = fallback)."""
    snap_now = now if now is not None else RL._now()
    return [e for e in line if e.get("state") == "waiting" and (e["id"] == keep or not _is_stale(e, now=snap_now))]


def _touch(cwd: Path, entry_id: str) -> None:
    """A sign of life from the entry's session (at most one write per HEARTBEAT_S / 2)."""
    fresh = RL._now() - dt.timedelta(seconds=HEARTBEAT_S / 2)

    def due(e: dict) -> bool:
        seen = RL._parse_iso(e.get("seenAt") or "")
        return e.get("state") == "waiting" and (seen is None or seen <= fresh)

    try:
        _set_fields(cwd, entry_id, {"seenAt": RL._iso(RL._now())}, only_if=due, tries=1)
    except RL.LockError:
        pass


def _id_time(entry_id: str) -> dt.datetime | None:
    try:
        return dt.datetime.strptime(entry_id.split("-")[0], "%Y%m%dT%H%M%SZ").replace(tzinfo=dt.timezone.utc)
    except ValueError:
        return None


def _prune(cwd: Path, lock_id: str = "") -> None:
    """Clear entries that have done their job or were abandoned, so the line every waiting session reads stays short:
    shipped a day ago (THEO's "Live" reads it until then; see _wait); left out, unreadable, or waiting with no sign of life for a week. An entry
    whose age cannot be told is kept, and so is anything in the batch being released under `lock_id`."""
    now = RL._now()
    for e in read_line(cwd):
        if lock_id and (e.get("batch") or {}).get("lockId") == lock_id:
            continue
        state = e.get("state")
        if state == "shipped":
            ps_keep = e.get("postDeploySweep")
            if isinstance(ps_keep, dict) and ps_keep.get("state") in ("pending", "running", "failed"):
                continue
            at, keep = e.get("shippedAt"), dt.timedelta(hours=SHIPPED_KEEP_H)
        elif state == "left_out":
            at, keep = e.get("leftOutAt"), dt.timedelta(days=DEAD_KEEP_DAYS)
        elif state == "waiting":
            at, keep = e.get("seenAt") or e.get("queuedAt"), dt.timedelta(days=DEAD_KEEP_DAYS)
        else:
            at, keep = "", dt.timedelta(days=DEAD_KEEP_DAYS)
        when = RL._parse_iso(at or "") or _id_time(e["id"])
        if when is not None and when + keep <= now:
            _delete_entry(cwd, e)


def _find(line: list[dict], entry_id: str) -> dict | None:
    hits = [e for e in line if e["id"] == entry_id] or [e for e in line if entry_id and e["id"].endswith("-" + entry_id)]
    return hits[0] if len(hits) == 1 else None


def _local_json(cwd: Path, name: str) -> dict:
    try:
        d = json.loads((RL.git_dir(cwd) / name).read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def _write_local_json(cwd: Path, name: str, data: dict | None) -> None:
    p = RL.git_dir(cwd) / name
    if data is None:
        try:
            p.unlink()
        except OSError:
            pass
        return
    p.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")


def _remote_branch(repo: Path, branch: str, label: str) -> str:
    """The commit a pushed branch points at on the remote (fetched here). The line only ships what is on GitHub."""
    branch = branch.removeprefix("origin/").removeprefix("refs/heads/")
    out = _out(["ls-remote", RL.REMOTE, f"refs/heads/{branch}"], repo, check=True, timeout=150)
    sha = out.split()[0] if out.split() else ""
    local = _out(["rev-parse", "-q", "--verify", f"refs/heads/{branch}"], repo, check=False)
    if not sha:
        if local:
            _fetch_main(repo)
            if RL._in(repo, local, f"{RL.REMOTE}/main"):
                return local
        raise BatchError(f"{label} branch {branch!r} is not on {RL.REMOTE}: push it first (git push origin {branch}).")
    _run(["fetch", "--no-tags", "--quiet", RL.REMOTE, f"+refs/heads/{branch}:refs/remotes/{RL.REMOTE}/{branch}"], repo,
         timeout=180)
    if local and local != sha:
        raise BatchError(f"{label} branch {branch!r} is {local[:7]} here but {sha[:7]} on {RL.REMOTE}: push it first, so the "
                         "line ships what you tested.")
    return sha


_POST_SYNC_ONLY_SCRIPTS = frozenset({
    "build/verify_min_shell_parity.py",
    "build/verify_deployed_shell.py",
})
_MAIN_SUITE_GATES = frozenset({
    ("isabi-app", "build/verify_mfg.mjs", "node", ()),
    ("isabi-app", "build/verify_mfg.mjs", "node", ("--mobile",)),
    ("isabi-app", "build/verify_boot_saved_scope.mjs", "node", ()),
})
# Lead's limit for each main suite (_lead_units); the tools lane runs an edited suite for the same (_tools_lane_own_gates).
MAIN_SUITE_TIMEOUT_S = {"build/verify_mfg.mjs": 5400, "build/verify_boot_saved_scope.mjs": 1800}


def _canonical_gate_spec(gate: str) -> tuple[str, str, str, tuple[str, ...]] | None:
    """Return canonical (repo_key, script_rel, interp, extra_args) for a node/python gate, else None."""
    where, sep, cmd = gate.partition(":")
    where_l = where.strip().lower()
    if not sep or where_l not in ("isabi-app", "mfg-web", "isabi"):
        return None
    repo_key = "isabi" if where_l == "isabi" else "isabi-app"
    try:
        argv = shlex.split(cmd.strip().replace("\\", "/"))
    except ValueError:
        return None
    if len(argv) < 2 or argv[0] not in ("node", "python", "python3", "py"):
        return None
    rel = argv[1].removeprefix("./")
    interp = "node" if argv[0] == "node" else "python"
    return (repo_key, rel, interp, tuple(argv[2:]))


def _parse_sync_app_gates_src(src: str) -> tuple[set[str], set[tuple[str, str, str]]]:
    """Extract POST_SYNC_ONLY_GATES, RELEASE_GATES, and SPEED_GATE from sync_app.py AST without executing it."""
    post_sync: set[str] = set()
    sync_covered: set[tuple[str, str, str]] = set()
    if not src:
        return post_sync, sync_covered
    try:
        tree = ast.parse(src)
    except SyntaxError:
        return post_sync, sync_covered
    targets_wanted = {"POST_SYNC_ONLY_GATES", "RELEASE_GATES", "SPEED_GATE"}
    raw_vals: dict[str, object] = {}
    for node in tree.body:
        val_node = None
        names: list[str] = []
        if isinstance(node, ast.Assign):
            names = [t.id for t in node.targets if isinstance(t, ast.Name)]
            val_node = node.value
        elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
            names = [node.target.id]
            val_node = node.value
        if val_node is None:
            continue
        hit = [n for n in names if n in targets_wanted]
        if not hit:
            continue
        try:
            val = ast.literal_eval(val_node)
        except (ValueError, TypeError, SyntaxError):
            continue
        for n in hit:
            raw_vals[n] = val
    ps_raw = raw_vals.get("POST_SYNC_ONLY_GATES")
    if isinstance(ps_raw, (list, tuple, set, frozenset)):
        for item in ps_raw:
            if isinstance(item, (list, tuple)) and len(item) >= 2:
                rel = str(item[1]).replace("\\", "/").removeprefix("./")
                if rel:
                    post_sync.add(rel)
            elif isinstance(item, str) and item.strip():
                post_sync.add(item.strip().replace("\\", "/").removeprefix("./"))
    rg_items: list[object] = []
    rg_raw = raw_vals.get("RELEASE_GATES")
    if isinstance(rg_raw, (list, tuple)):
        rg_items.extend(rg_raw)
    sg_raw = raw_vals.get("SPEED_GATE")
    if isinstance(sg_raw, (list, tuple)) and len(sg_raw) == 3 and all(isinstance(x, str) for x in sg_raw):
        rg_items.append(sg_raw)
    for item in rg_items:
        if isinstance(item, (list, tuple)) and len(item) >= 3:
            repo_k = str(item[0]).strip().lower()
            if repo_k == "mfg-web":
                repo_k = "isabi-app"
            rel = str(item[1]).replace("\\", "/").removeprefix("./")
            interp = "node" if str(item[2]).strip().lower() == "node" else "python"
            if repo_k in ("isabi", "isabi-app") and rel:
                sync_covered.add((repo_k, rel, interp))
    return post_sync, sync_covered


def _sync_gate_sets_for_join(cwd: Path | None) -> tuple[set[str], set[tuple[str, str, str]]]:
    """Read sync_app.py gates from origin/main (or working tree) for join-time --gate validation."""
    src = ""
    if cwd is not None:
        raw_blob = _blob(cwd, f"{RL.REMOTE}/main:build/sync_app.py")
        if raw_blob:
            src = raw_blob.decode("utf-8", errors="replace")
        else:
            p = cwd / "build" / "sync_app.py"
            if p.is_file():
                try:
                    src = p.read_text(encoding="utf-8", errors="replace")
                except OSError:
                    src = ""
    post_sync, sync_covered = _parse_sync_app_gates_src(src)
    return set(_POST_SYNC_ONLY_SCRIPTS) | post_sync, sync_covered


def _sync_gate_sets_for_lead(cwd: Path) -> tuple[set[str], set[tuple[str, str, str]]]:
    """Read sync_app.py gates from the assembled batch worktree that lead's sync step will run."""
    src = ""
    p = cwd / "build" / "sync_app.py"
    if p.is_file():
        try:
            src = p.read_text(encoding="utf-8", errors="replace")
        except OSError:
            src = ""
    post_sync, sync_covered = _parse_sync_app_gates_src(src)
    return set(_POST_SYNC_ONLY_SCRIPTS) | post_sync, sync_covered


def _validate_join_gates(
    gates: tuple[str, ...] | list[str],
    *,
    cwd: Path | None = None,
    has_app: bool = False,
    skipped_out: list[str] | None = None,
) -> list[str]:
    """Validate --gate flags before touching the queue or lock so malformed or post-sync-only gates never poison a batch."""
    post_sync_scripts, sync_covered = _sync_gate_sets_for_join(cwd)
    cleaned: list[str] = []
    seen_specs: set[tuple[str, str, str, tuple[str, ...]] | str] = set()
    for raw in gates or ():
        g = " ".join(str(raw).split())
        if not g:
            continue
        where, sep, cmd = g.partition(":")
        where_l = where.strip().lower()
        if not sep or where_l not in ("isabi-app", "mfg-web", "isabi"):
            raise BatchError(f'gate {g!r} does not say where it runs ("isabi-app: ..." or "isabi: ...")')
        try:
            argv = shlex.split(cmd.strip().replace("\\", "/"))
        except ValueError:
            raise BatchError(f"gate {g!r} cannot be read as a command") from None
        if not argv:
            raise BatchError(f"gate {g!r} has no command after {where.strip()}:")
        if argv[0] in ("node", "python", "python3", "py"):
            if len(argv) < 2 or ".." in argv[1] or not _GATE_SCRIPT_RE.match(argv[1]):
                raise BatchError(
                    f"gate {g!r} must run a check script under build/ (verify_*, audit_* or check_*)"
                )
        spec = _canonical_gate_spec(g)
        if spec is not None:
            repo_k, rel, interp, extra_args = spec
            if rel in post_sync_scripts:
                raise BatchError(
                    f"gate {g!r} checks post-sync bundle parity and fails before sync_app.py runs; "
                    "omit it from --gate (sync_app.py RELEASE_GATES runs it automatically)"
                )
            if (extra_args == () and (repo_k, rel, interp) in sync_covered) or (has_app and spec in _MAIN_SUITE_GATES):
                if skipped_out is not None and g not in skipped_out:
                    skipped_out.append(g)
                continue
        dedup_key: tuple[str, str, str, tuple[str, ...]] | str = spec if spec is not None else g
        if dedup_key not in seen_specs:
            seen_specs.add(dedup_key)
            cleaned.append(g)
    return cleaned


SESSION_ENV = ("THEO_SESSION_ID", "THEO_SESSION_PROVIDER", "CLAUDE_CODE_SESSION_ID", "CLAUDE_PID",
               "ANTIGRAVITY_CONVERSATION_ID")
_HOLDER_SESSION_RE = re.compile(r"(?:^|[^A-Za-z0-9])(agy|claude)-([0-9a-f]{8})(?=$|[^0-9a-f])", re.I)


def _env_session_prefix(var: str) -> str:
    """The first 8 hex digits of a session id in `var`, or "" when unset or not an id."""
    sid = os.environ.get(var, "").strip().lower()
    return sid[:8] if re.fullmatch(r"[0-9a-f]{8}[0-9a-f-]{0,56}", sid) else ""


def _parent_pids() -> dict[int, int] | None:
    """pid -> parent pid for every process, or None when it cannot be read."""
    try:
        if os.name == "nt":
            import ctypes
            from ctypes import wintypes

            class _PE(ctypes.Structure):
                _fields_ = [("dwSize", wintypes.DWORD), ("cntUsage", wintypes.DWORD), ("th32ProcessID", wintypes.DWORD),
                            ("th32DefaultHeapID", ctypes.c_size_t), ("th32ModuleID", wintypes.DWORD),
                            ("cntThreads", wintypes.DWORD), ("th32ParentProcessID", wintypes.DWORD),
                            ("pcPriClassBase", ctypes.c_long), ("dwFlags", wintypes.DWORD),
                            ("szExeFile", ctypes.c_char * 260)]

            k32 = ctypes.WinDLL("kernel32", use_last_error=True)
            k32.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
            k32.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
            k32.Process32First.argtypes = k32.Process32Next.argtypes = [wintypes.HANDLE, ctypes.POINTER(_PE)]
            k32.CloseHandle.argtypes = [wintypes.HANDLE]
            snap = k32.CreateToolhelp32Snapshot(0x2, 0)  # TH32CS_SNAPPROCESS
            if not snap or snap == wintypes.HANDLE(-1).value:
                return None
            try:
                pe = _PE()
                pe.dwSize = ctypes.sizeof(_PE)
                out: dict[int, int] = {}
                ok = k32.Process32First(snap, ctypes.byref(pe))
                while ok:
                    out[int(pe.th32ProcessID)] = int(pe.th32ParentProcessID)
                    ok = k32.Process32Next(snap, ctypes.byref(pe))
                return out or None
            finally:
                k32.CloseHandle(snap)
        out = {}
        for d in Path("/proc").iterdir():
            if d.name.isdigit():
                try:
                    out[int(d.name)] = int((d / "stat").read_text().rsplit(")", 1)[1].split()[1])
                except (OSError, ValueError, IndexError):
                    continue
        return out or None
    except Exception:  # noqa: BLE001 (a best-effort check: unknown, never a crash)
        return None


def _is_ancestor_pid(pid_text: str) -> bool | None:
    """True when process `pid_text` is this process or one of its ancestors, False when it is not, None when unknown."""
    try:
        want = int(str(pid_text).strip())
    except ValueError:
        return None
    parents = _parent_pids()
    if not parents:
        return None
    cur, seen = os.getpid(), set()
    while cur and cur not in seen and len(seen) < 64:  # noqa: PLR2004
        if cur == want:
            return True
        seen.add(cur)
        cur = parents.get(cur, 0)
    return False


def _own_session() -> dict | None:
    """The session running this command, when its agent says so, as {provider, id: first 8 hex digits}:
    THEO_SESSION_ID (+ THEO_SESSION_PROVIDER, default antigravity) set by hand; else CLAUDE_CODE_SESSION_ID (Claude Code
    sets it in every shell it starts), trusted only while CLAUDE_PID is an ancestor of this process, since a process
    started from a Claude shell (a service, an editor, an Antigravity conversation it opened) inherits it; else
    ANTIGRAVITY_CONVERSATION_ID. Claude wins over Antigravity when both are genuine (a Claude session opened from an
    Antigravity terminal). Stored on the entry so the THEO sidebars show the change's place beside that session."""
    theo = _env_session_prefix("THEO_SESSION_ID")
    if theo:
        prov = os.environ.get("THEO_SESSION_PROVIDER", "").strip().lower()
        return {"provider": "claude" if prov == "claude" else "antigravity", "id": theo}
    claude = _env_session_prefix("CLAUDE_CODE_SESSION_ID")
    if claude and os.environ.get("CLAUDE_PID", "").strip() and _is_ancestor_pid(os.environ["CLAUDE_PID"]) is False:
        claude = ""  # inherited from a Claude shell this process is not running under
    if claude:
        return {"provider": "claude", "id": claude}
    agy = _env_session_prefix("ANTIGRAVITY_CONVERSATION_ID")
    return {"provider": "antigravity", "id": agy} if agy else None


def _session_for_holder(holder: str) -> dict | None:
    """The session to record for an entry joined under `holder`: none when the holder names a different session (one
    session re-queueing another's change keeps the link on the owner's row)."""
    own = _own_session()
    m = _HOLDER_SESSION_RE.search(holder or "")
    if own and m and (m.group(2).lower() != own["id"] or (m.group(1).lower() == "claude") != (own["provider"] == "claude")):
        return None
    return own


# Every session that joined a change shows its release pill (owner 2026-12-10: "every session that joined it", after
# Lions Transport Phase 3 was taken over by another session and the release pill moved off the session the owner was
# watching). `session` stays the owner's link (the session that answers for the entry: its row opens from the line,
# its wake-up after a left-out). `alsoSessions` lists the other sessions that joined the same change: the session that
# ran a join under another session's holder name, and the sessions of the older entries of the same branch a join
# replaced before they shipped. Display only: the THEO host gives each of them the entry's pill.
ALSO_SESSIONS_MAX = 6


def _session_ref(raw) -> dict | None:
    """{provider, id: first 8 hex digits} from a recorded session, or None."""
    if not isinstance(raw, dict):
        return None
    sid = str(raw.get("id") or "").strip().lower()[:8]
    if not re.fullmatch(r"[0-9a-f]{8}", sid):
        return None
    return {"provider": "claude" if str(raw.get("provider") or "").strip().lower() == "claude" else "antigravity", "id": sid}


def _holder_session(holder: str) -> dict | None:
    """The session a holder is named after ("claude-<8 hex> (slug)", "agy-<8 hex>"), or None."""
    m = _HOLDER_SESSION_RE.search(holder or "")
    if not m:
        return None
    return {"provider": "claude" if m.group(1).lower() == "claude" else "antigravity", "id": m.group(2).lower()}


def _entry_owner(e: dict) -> dict | None:
    """The session an entry answers to: its `session`, else the session its holder is named after, else None."""
    return _session_ref(e.get("session")) or _holder_session(str(e.get("holder") or ""))


def _entry_also(e: dict) -> list[dict]:
    """An entry's `alsoSessions`, as recorded (bad items left out)."""
    also = e.get("alsoSessions") if isinstance(e.get("alsoSessions"), list) else []
    return [s for s in (_session_ref(x) for x in also) if s]


def _entry_sessions(e: dict) -> list[dict]:
    """Every session an entry names: its owner (when it has one) first, then its `alsoSessions`. No repeats."""
    out: list[dict] = []
    for s in [_entry_owner(e)] + _entry_also(e):
        if s and s not in out:
            out.append(s)
    return out


def _also_sessions(owner: dict | None, *groups: list[dict]) -> list[dict]:
    """The sessions of `groups`, in order, without `owner` and without repeats, at most ALSO_SESSIONS_MAX."""
    out: list[dict] = []
    for group in groups:
        for s in group:
            s = _session_ref(s)
            if s and s != owner and s not in out and len(out) < ALSO_SESSIONS_MAX:
                out.append(s)
    return out


def default_holder(slug: str = "") -> str:
    """The holder name when --holder is left out: "claude-<8 hex> (slug)" / "agy-<8 hex> (slug)" from the session's
    own id, the slug being the branch that ships without its wt/ prefix."""
    s = _own_session()
    if not s:
        return ""
    name = f"{'claude' if s['provider'] == 'claude' else 'agy'}-{s['id']}"
    slug = re.sub(r"[^A-Za-z0-9._-]+", "-", slug.removeprefix("origin/").removeprefix("refs/heads/").removeprefix("wt/")).strip("-")[:48]
    return f"{name} ({slug})" if slug else name


def _normalize_log_text(raw: str) -> str:
    return " ".join(str(raw or "").replace("\u2014", "-").replace("\u2192", " to ").split())


def _web_bundle_tokens_and_routes(cwd: Path, app: Path | None, *, site_ref: str = "",
                                  app_ref: str = "") -> tuple[set[str], set[str]]:
    chunks: list[str] = []
    index_chunks: list[str] = []
    if app is not None and app_ref:
        ls = _run(["ls-tree", "-r", "--name-only", app_ref, "--", "index.html", "js", "css"], app, check=False)
        if ls.returncode == 0:
            files = [p for p in ls.stdout.decode("utf-8", errors="replace").splitlines()
                     if p and not re.search(r"seed_.*\.json$", p, re.I)]
            if files:
                batch_in = "".join(f"{app_ref}:{p}\n" for p in files).encode("utf-8")
                cat = _run(["cat-file", "--batch"], app, data=batch_in, check=False)
                if cat.returncode == 0:
                    chunks.append(cat.stdout.decode("utf-8", errors="replace"))
        app_idx = _blob(app, f"{app_ref}:index.html")
        if app_idx:
            index_chunks.append(app_idx.decode("utf-8", errors="replace"))
    if site_ref:
        for rel in ("index.html", f"{SITE_GENERATED_DIR}/index.html"):
            blob = _blob(cwd, f"{site_ref}:{rel}")
            if blob:
                dec = blob.decode("utf-8", errors="replace")
                chunks.append(dec)
                index_chunks.append(dec)
    text = "\n".join(chunks)
    tokens = set(re.findall(r"[A-Za-z][A-Za-z0-9_-]{2,}", text))
    routes = (set(re.findall(r"""data-(?:view|hub-subtab)=["']([A-Za-z][A-Za-z0-9_-]{2,})["']""", "\n".join(index_chunks)))
              | _ALWAYS_REACHED_ROUTES | _CONDITIONAL_SAFE_IDS)
    return tokens, routes


def _is_non_dom_log_token(id_name: str) -> bool:
    return id_name in _NON_DOM_PROSE_IDS or bool(_HEX_COLOUR_RE.match(id_name))


def _validate_entry_log_anchors(summary: str, log_note: str, *, cwd: Path, app: Path | None,
                                parts: dict[str, dict]) -> str:
    cleaned = _normalize_log_text(log_note)
    if len(cleaned.encode("utf-8")) > MAX_LOG_NOTE_BYTES:
        raise BatchError(f"--log-note exceeds {MAX_LOG_NOTE_BYTES} bytes ({len(cleaned.encode('utf-8'))} B); keep it concise.")
    matches = [m for text in (summary, cleaned) if text for m in _LOG_ID_RE.finditer(text)
               if not _is_non_dom_log_token(m.group(1))]
    if not matches:
        return cleaned
    site_ref = (parts.get("site") or {}).get("sha") or f"{RL.REMOTE}/main"
    app_ref = (parts.get("app") or {}).get("sha") or (f"{RL.REMOTE}/main" if app is not None else "")
    tokens, routes = _web_bundle_tokens_and_routes(cwd, app, site_ref=site_ref, app_ref=app_ref)
    for m in matches:
        id_name, cond = m.group(1), m.group(2)
        if id_name not in tokens:
            raise BatchError(
                f"release-log anchor `#{id_name}` is not in the web bundle (index.html, js/*, css/*); "
                f"verify_live_parity.mjs Phase E would fail. Drop `#` if `{id_name}` is not a DOM id."
            )
        if not cond and id_name not in routes:
            raise BatchError(
                f"release-log anchor `#{id_name}` is not a static route view; write `#{id_name}:conditional` "
                "so verify_live_parity.mjs Phase E does not require it visibly on screen during the demo walk."
            )
    return cleaned


def _ticket_newer(cur: object, new: object) -> bool:
    """Is the ticket an entry carries (`cur`) a later check than the one a join brings (`new`)? Only between two real
    tickets: the owner's --no-ticket word, given now or standing on the entry, is never weighed by its time."""
    if not (isinstance(cur, dict) and isinstance(new, dict)) or cur.get("waived") or new.get("waived"):
        return False
    c_at, n_at = RL._parse_iso(str(cur.get("at") or "")), RL._parse_iso(str(new.get("at") or ""))
    return c_at is not None and n_at is not None and c_at > n_at


def _intent_parts_moved(want: dict, have: dict) -> str:
    """'' when `have` (the branches as just read: {kind: {branch, sha}}) is exactly what a request was authorized for
    (`want`): the same repositories, each the same branch at the same commit. Else what differs, for the refusal: a
    branch that moved, one that is no longer part of it (it reached main, or is gone), or one that was not asked for."""
    for kind, label in (("app", "isabi-app"), ("site", "isabi")):
        w, h = want.get(kind) or {}, have.get(kind) or {}
        if not w and not h:
            continue
        if not h:
            return f"{label} {w.get('branch')} ({str(w.get('sha') or '')[:7]}) is no longer what this request would ship"
        if not w:
            return f"{label} {h.get('branch')} was not part of what this request was authorized for"
        if str(w.get("branch") or "") != str(h.get("branch") or "") or str(w.get("sha") or "") != str(h.get("sha") or "") \
                or not w.get("sha"):
            return (f"{label} {w.get('branch')} was authorized at {str(w.get('sha') or '')[:7]} and is at "
                    f"{str(h.get('sha') or '')[:7]} now")
    return ""


def join(cwd: Path = ISABI_ROOT, *, holder: str, summary: str, app_branch: str = "", site_branch: str = "",
         gates: tuple[str, ...] | list[str] = (), quiet: bool = False, force: bool = False, solo: bool = False,
         no_ticket: str = "", log_note: str = "", change: str = "", windowed: bool = False, urgent: bool = False,
         priority: bool = False, _intent: dict | None = None) -> dict:
    """Put a finished, pushed change in the line. Joining again with the same commits keeps its place.
    `_intent` (ship --preflight-first only, see "preflight first"): the join of one request, bound to the exact commits
    it was authorized for. The branches are read here once more and must be those commits, all of them and no others;
    the ticket must be a full one of this request's own time, never a waiver; no entry of the branch is replaced; and
    the entry is created under the request's own id, so a second try of the same request finds it instead of adding one.
    `solo`: this change ships in a batch of its own (a risky migration: see _solo_rule). `windowed`: holds non-urgent
    shell polish for the twice-daily Asia/Beirut windows (06:00/14:00) unless an urgent batch ships sooner. A change
    that joins again after a leader left it out for a failed gate is marked `suspect`: it ships in a normal batch,
    but when that batch fails a check nobody named, it is the first change set aside (see _pick_peel). Such a change
    joins only on a ticket whose preflight ran every release gate (--full; "entry tickets", rule 7).
    `change`: breaking / feat / fix, the kind of this change (the batch's version level, build/shell_versions.py);
    left out, it is read from the change's own commits (Conventional Commit subjects) and kept on the entry.
    `priority`: the owner's word that this change goes first, in a batch of its own ("owner priority jump")."""
    if windowed and urgent:
        raise BatchError("--windowed and --urgent cannot be combined")
    if windowed and priority:
        raise BatchError("--windowed and --priority cannot be combined")
    solo_asked = bool(solo)   # asked for by the session itself: kept when the owner's mark is taken off again
    if priority:
        solo, urgent = True, True   # first in line, alone in its batch, and never held for a release window
    holder, summary = holder.strip(), _normalize_log_text(summary)
    if not holder or not summary:
        raise BatchError("--holder and --summary are both needed (who is shipping, and one line on what ships)")
    if not app_branch and not site_branch:
        raise BatchError("name what ships: --app-branch (isabi-app) and/or --site-branch (isabi)")
    declared = ""
    if str(change or "").strip():
        try:
            declared = SV.normalize_kind(change)
        except ValueError as exc:
            raise BatchError(f"--change: {exc}") from None
    skipped_gates: list[str] = []
    cleaned_gates = _validate_join_gates(gates, cwd=cwd, has_app=bool(app_branch), skipped_out=skipped_gates)
    if skipped_gates and not quiet:
        print(f"NOTE: skipping redundant --gate already run during batch sync/main: {', '.join(skipped_gates)}")
    parts: dict[str, dict] = {}
    try:
        app: Path | None = app_root(cwd)
    except RL.LockError:
        if app_branch:
            raise
        app = None
    for kind, branch, repo in (("app", app_branch, app if app_branch else None), ("site", site_branch, cwd)):
        if not branch:
            continue
        label = "isabi-app" if kind == "app" else "isabi"
        sha = _remote_branch(repo, branch, label)
        _fetch_main(repo)
        if RL._in(repo, sha, f"{RL.REMOTE}/main"):
            if not quiet:
                print(f"NOTE: {label} {branch} ({sha[:7]}) is already on main; not queued.")
            continue
        parts[kind] = {"branch": branch.removeprefix("origin/").removeprefix("refs/heads/"), "sha": sha}
    if _intent is not None:
        if force or str(no_ticket or "").strip():
            raise BatchError("a --preflight-first request joins on its own checks: never with --force or --no-ticket.")
        moved = _intent_parts_moved(_intent.get("parts") or {}, parts)
        if moved:   # read inside the join itself: what joins is what was authorized, or nothing
            raise BatchError(f"nothing was joined: {moved}. This request was for those exact commits; start a new one for "
                             "what the branches hold now.")
    if not parts:
        raise BatchError("everything named is already on origin/main: nothing to release.")
    cleaned_note = _validate_entry_log_anchors(summary, log_note, cwd=cwd, app=app, parts=parts)
    inferred = _entry_change(cwd, app, parts)
    kind_now = ({"kind": declared, "from": "declared", "commit": "", "unknown": []} if declared else inferred)
    _check_change_kind(cwd, kind_now, inferred, fetch_site=not site_branch)
    ticket, no_ticket_err = None, None
    try:
        ticket = _ticket_for_join(cwd, parts, cleaned_gates, no_ticket)   # raises when the change has none
    except BatchError as exc:
        no_ticket_err = exc   # raised below, unless this change already waits in line with the ticket it joined with
    if ticket and "supervised" in ticket and not (_intent and _intent.get("before_write")):
        raise BatchError("This ticket belongs to a supervised request. Reconcile it with the host.")
    if _intent is not None and _tickets_on():
        if no_ticket_err is not None:
            raise no_ticket_err   # its own preflight just ran: an entry's older ticket is no stand-in for it
        if not _request_ticket(ticket, _intent["token"], _intent.get("preflightStartAt")):
            raise BatchError("nothing was joined: the ticket on record for these commits is not the full preflight this "
                             "request ran. Check the original request and ticket.")
    lock_sha, lock, line = read_state(cwd)
    # A change that comes back after a failed gate (it is marked suspect below) counts only a ticket whose preflight ran
    # every release gate (owner 2026-12-10; see "entry tickets", rule 7). Set before the loop, so an entry of the branch
    # that waits with its ticket keeps its place and that ticket, as for any refusal below.
    came_back = _came_back_after_gate(line, parts) if _tickets_on() else None
    if came_back is not None and not (no_ticket_err is None and _ticket_full(ticket)):
        ticket, no_ticket_err = None, _full_ticket_refusal(came_back, parts, cleaned_gates, cwd)
    joined_here = _local_json(cwd, JOINED_FILE)
    suspect = False
    carried_note = ""
    carried_bypass_count = 0
    carried_bypass_lock = ""
    carried_priority: dict | None = None
    carried_sessions: list[dict] = []   # the sessions of the older entries this join replaces (see ALSO_SESSIONS_MAX)
    joiner = _own_session()   # the session running this join, whatever holder name it joins under
    if priority:
        _priority_room(line, parts, holder)   # raises when PRIORITY_MAX other changes are first in line already
    for old in line:
        same = [k for k in parts if (old.get(k) or {}).get("branch") == parts[k]["branch"]]
        if not same:
            continue
        if _supervised(old) and old.get("state") == "waiting":
            raise BatchError("A supervised release already owns this branch. Reconcile its request before replacing it.")
        if old.get("state") in ("waiting", "left_out") and old["id"] not in joined_here and old.get("holder") != holder and not force:
            # The same rule as leave: refreshing or replacing another session's entry would ship its commits behind
            # its back (a quiet one) or put failed commits back in line (a left-out one).
            what = f"was left out ({old.get('note') or 'no reason given'})" if old.get("state") == "left_out" else "is waiting in line"
            raise BatchError(f"{old['id']} ({old.get('summary')}) is for the same branch ({parts[same[0]]['branch']}), {what}, and "
                             f"belongs to {old.get('holder', '?')}: only that session joins it again or clears it. "
                             "--force only when the owner says so.")
        in_live_batch = bool(lock_sha) and (old.get("batch") or {}).get("lockId") == lock.get("lockId")
        unchanged = all((old.get(k) or {}).get("sha") == (parts.get(k) or {}).get("sha") for k in ("app", "site"))
        if _intent is not None and old.get("state") == "waiting" and unchanged:
            # A competing join arrived during our checks. It owns the controls and may be on hold.
            raise BatchError("This change joined during preflight. Resume the request to reconcile the existing entry.")
        if _intent is not None and old.get("state") in ("waiting", "left_out"):
            # A plain join replaces such an entry (other commits of the branch, or one a leader left out). A request
            # that only asked to check and ship these commits never does: what is in line stays as it is.
            raise BatchError(f"nothing was joined: {old['id']} ({parts[same[0]]['branch']}) is "
                             f"{'left out' if old.get('state') == 'left_out' else 'in line with other commits'}, and a "
                             "--preflight-first request never replaces an entry of its branch. Clear it first (leave --id), "
                             "or ship the new commits with the usual preflight and ship.")
        void = old.get("ticketVoid") if isinstance(old.get("ticketVoid"), dict) else {}
        if ticket and not ticket.get("waived") and void and unchanged and old.get("state") == "waiting" and not old.get("ticket"):
            t_at, v_at = RL._parse_iso(str(ticket.get("at") or "")), RL._parse_iso(str(void.get("at") or ""))
            if t_at is None or (v_at is not None and t_at < v_at):
                ticket = None
                no_ticket_err = BatchError(
                    f"no entry ticket: a preflight of these same commits failed after the one on record here ({_void_text(void)}). "
                    f"Run it again, in the background: {_preflight_hint(parts, cleaned_gates, cwd)} and then this same command; "
                    f"{old['id']} keeps its place.")
        if no_ticket_err is not None and not (old.get("state") == "waiting" and unchanged and old.get("ticket")
                                              and not (gates and (old.get("gates") or []) != cleaned_gates)):
            raise no_ticket_err
        if old.get("state") == "waiting" and unchanged:
            changes = {"seenAt": RL._iso(RL._now())}
            own = _session_for_holder(holder)
            if own and not old.get("session") and old.get("holder") == holder:
                changes["session"] = own  # an entry joined before sessions were recorded: link it now
            if joiner and _session_ref(joiner) not in _entry_sessions({**old, **changes}):
                # Another session joins these same commits again (under the owner's holder name, or --force): it
                # shows the entry's pill too, newest joiner first.
                changes["alsoSessions"] = _also_sessions(_entry_owner({**old, **changes}), [joiner], _entry_also(old))
            gates_skipped_live = False
            if gates and (old.get("gates") or []) != cleaned_gates:
                if in_live_batch:
                    gates_skipped_live = True
                else:
                    changes["gates"] = cleaned_gates
            if cleaned_note and old.get("logNote") != cleaned_note and not in_live_batch:
                changes["logNote"] = cleaned_note
            if priority and not _priority(old) and not in_live_batch:
                changes["priority"] = _priority_mark(holder, solo_before=bool(old.get("solo")) or solo_asked)
            elif solo_asked and _priority(old) and not _priority(old).get("soloBefore") and not in_live_batch:
                changes["priority"] = {**_priority(old), "soloBefore": True}   # --solo asked for after the mark
            if solo and not old.get("solo") and not in_live_batch:
                changes["solo"] = True
            old_change = old.get("change") if isinstance(old.get("change"), dict) else {}
            change_skipped_live = False
            if (declared and (old_change.get("from") != "declared" or old_change.get("kind") != declared)) or not old_change:
                if in_live_batch:
                    change_skipped_live = bool(declared)
                else:
                    changes["change"] = _change_record(kind_now)
            # Never back to an older ticket: the entry may carry one from a later check of these same commits (a
            # re-check before the lock, run on another PC), and a join run again from here, with this PC's older ticket
            # file, would undo it and cost the change that check a second time. Not when this join names other gates:
            # then only the ticket on record here is known to cover them.
            if (ticket and old.get("ticket") != ticket and not in_live_batch
                    and not ("gates" not in changes and _ticket_newer(old.get("ticket"), ticket))):
                changes["ticket"] = ticket  # an entry that waited without one (joined before the rule) keeps its place
                if old.get("ticketVoid"):
                    changes["ticketVoid"] = None
                if _ticket_run(old) and not _ticket_run_live(_ticket_run(old)):
                    changes["ticketRun"] = None   # the end of an owner's ticket run says nothing once a ticket is on it
            if not in_live_batch:
                if windowed and not urgent:
                    now_w = RL._now()
                    in_open, next_utc = beirut_release_window(now_w)
                    changes["windowed"] = True
                    changes["windowAfter"] = RL._iso(now_w if in_open else next_utc)
                elif urgent and old.get("windowed"):
                    changes["windowed"] = None
                    changes["windowAfter"] = None
            # Do not undo a hold, recheck result, or new batch stamp that raced this read.
            expected = _recheck_snapshot(old)
            updated = _set_fields(cwd, old["id"], changes, only_if=lambda e: _recheck_snapshot(e) == expected)
            if updated is None:
                raise BatchError("The queue entry changed during join. Check status before retrying.")
            old = updated
            _remember(cwd, old)
            if not quiet:
                print(f"Already in line: {old['id']} (place kept).")
                if "priority" in changes and _priority(old):
                    print(f"PRIORITY: {old['id']} is first in line now, in a batch of its own (the owner's word).")
                if priority and in_live_batch:
                    print(f"NOTE: {old['id']} is already in the batch being released, so --priority changes nothing.")
                if gates_skipped_live:
                    print(f"NOTE: {old['id']} is already in a live batch, so --gates were not updated.")
                if change_skipped_live:
                    print(f"NOTE: {old['id']} is already in a live batch, so --change was not updated.")
                if "change" in changes:
                    print(f"Change kind: {_change_text(kind_now)}.")
            return old
        if old.get("state") == "waiting" and in_live_batch:
            raise BatchError(f"{old['id']} ({parts[same[0]]['branch']}) is in the batch being released now by "
                             f"{(old.get('batch') or {}).get('holder', '?')}; wait for it (wait --id {old['id']}), then join the "
                             "new commits.")
        # Never for a merge clash (rule 1): only a failed gate (rule 2) makes the change that comes back a suspect.
        # Carried only from an entry that has not shipped: a later change on the same branch starts clean.
        suspect = suspect or (old.get("state") == "left_out" and old.get("gateFailed") is True) or (
            old.get("state") == "waiting" and old.get("suspect") is True)
        solo = solo or (old.get("state") in ("waiting", "left_out") and old.get("solo") is True)
        if old.get("state") in ("waiting", "left_out") and _priority(old) and carried_priority is None:
            # The owner's word was for the change, not for these commits: it carries over to the fix, like --solo.
            carried_priority = dict(_priority(old))
        old_change = old.get("change") if isinstance(old.get("change"), dict) else {}
        if (not declared and old.get("state") in ("waiting", "left_out") and old_change.get("from") == "declared"
                and old_change.get("kind") in SV.KINDS and SV.rank(old_change["kind"]) >= SV.rank(inferred["kind"])):
            # The kind its session declared carries over to new commits of the same change, like --solo.
            kind_now = {"kind": old_change["kind"], "from": "declared", "commit": "", "unknown": []}
        if not cleaned_note and not carried_note and old.get("logNote"):
            try:
                carried_note = _validate_entry_log_anchors(summary, str(old.get("logNote") or ""), cwd=cwd, app=app, parts=parts)
            except BatchError:
                carried_note = ""
        if old.get("state") == "waiting":
            old_bc = int(old.get("scopedBypassCount") or 0)
            if old_bc > carried_bypass_count:
                carried_bypass_count = old_bc
                carried_bypass_lock = str(old.get("lastBypassLockId") or "")
        if old.get("state") in ("waiting", "left_out"):
            # The sessions that joined the change before keep its pill, like --solo (a shipped entry's start clean).
            carried_sessions.extend(_entry_sessions(old))
        if _intent is None or not _intent.get("before_write"):
            _delete_entry(cwd, old)  # a supervised request never deletes a prior release's evidence
    if no_ticket_err is not None:
        raise no_ticket_err
    now = RL._now()
    entry = {
        "id": f"{now.strftime('%Y%m%dT%H%M%SZ')}-{uuid.uuid4().hex[:8]}",
        "holder": holder,
        "pc": socket.gethostname(),
        "summary": summary,
        "gates": cleaned_gates,
        "queuedAt": RL._iso(now),
        "seenAt": RL._iso(now),
        "state": "waiting",
        **parts,
    }
    effective_note = cleaned_note or carried_note
    if effective_note:
        entry["logNote"] = effective_note
    own = _session_for_holder(holder)
    if own:
        entry["session"] = own
    also = _also_sessions(_entry_owner(entry), [joiner] if joiner else [], carried_sessions)
    if also:
        entry["alsoSessions"] = also
    if carried_priority is not None and not priority:
        # A mark carried from a left-out entry was not counted while that entry stood outside the waiting line:
        # it comes back only while there is room for it (a mark the session asks for now was checked above).
        try:
            _priority_room([e for e in line if e.get("state") == "waiting"], parts, holder)
        except BatchError:
            if not carried_priority.get("soloBefore") and not solo_asked:
                solo = False   # it was solo only because of the mark
            carried_priority = None
            if not quiet:
                print(f"NOTE: the owner's priority mark of the entry this replaces is not carried over: {PRIORITY_MAX} "
                      "other changes are first in line already.")
    if carried_priority is not None:
        entry["priority"] = {**carried_priority, "soloBefore": bool(carried_priority.get("soloBefore")) or solo_asked}
        solo = True
    elif priority:
        entry["priority"] = _priority_mark(holder, solo_before=solo_asked)
    if solo:
        entry["solo"] = True
    if suspect:
        entry["suspect"] = True
    if ticket:
        entry["ticket"] = ticket
    if carried_bypass_count > 0:
        entry["scopedBypassCount"] = carried_bypass_count
        if carried_bypass_lock:
            entry["lastBypassLockId"] = carried_bypass_lock
    entry["change"] = _change_record(kind_now)
    if windowed and not urgent and not _priority(entry):
        in_open, next_utc = beirut_release_window(now)
        entry["windowed"] = True
        entry["windowAfter"] = RL._iso(now if in_open else next_utc)
    if _intent is not None:
        # The request's own id (planned and kept in its receipt before this write) and its token on the entry: the
        # line creates an id once, so a write whose answer was lost, or a second process of the same request, meets
        # the entry that is there instead of adding one.
        entry["id"] = str(_intent["entryId"])
        entry["request"] = {"token": str(_intent.get("token") or ""), "at": str(_intent.get("requestedAt") or "")}
        if _intent.get("before_write"):
            entry["ticket"]["supervised"] = True
            entry["request"]["review"] = _intent["before_write"](entry)
        _intent["writing"] = True   # from here on a failure may have written the line: the request only reads it again
        try:
            entry = _create_entry(cwd, entry)
        except RL.LockError:
            there = _find(read_line(cwd), entry["id"])
            if not (there is not None and there.get("state") == "waiting"
                    and (there.get("request") or {}).get("token") == entry["request"]["token"]
                    and (not _intent.get("before_write") or there.get("request") == entry["request"])
                    and not _intent_parts_moved(parts, {k: there[k] for k in ("app", "site") if isinstance(there.get(k), dict)})):
                raise
            entry = there
    else:
        entry = _create_entry(cwd, entry)
    _remember(cwd, entry)
    if not quiet:
        print(f"In line: {entry['id']} ({_parts_text(entry)}).")
        if _priority(entry):
            print(f"PRIORITY: {entry['id']} is first in line, in a batch of its own (the owner's word"
                  f"{', carried over from the entry it replaces' if carried_priority is not None else ''}).")
        print(f"Change kind: {_change_text(kind_now)}"
              + (f"; {len(kind_now['unknown'])} commit subject(s) name no Conventional Commit type and count as fix "
                 f"(e.g. \"{kind_now['unknown'][0][:80]}\"): declare it with --change if that is wrong"
                 if kind_now.get("unknown") else "") + ".")
    return entry


def _priority_mark(by: str, *, solo_before: bool) -> dict:
    """The mark itself: when, on whose word, and whether the change was --solo before (so taking the mark off again
    leaves a change that asked for a batch of its own with one)."""
    return {"at": RL._iso(RL._now()), "by": " ".join(str(by or "").split())[:80] or "owner", "soloBefore": bool(solo_before)}


def _priority_room(line: list[dict], parts: dict | None = None, holder: str = "", *, entry_id: str = "") -> None:
    """Raises when PRIORITY_MAX other waiting changes are first in line already. An entry for the same branch (it is
    replaced or refreshed by this join) and the entry itself do not count."""
    others = []
    for e in line:
        if e.get("state") != "waiting" or not _priority(e) or e.get("id") == entry_id:
            continue
        if parts and any((e.get(k) or {}).get("branch") == parts[k]["branch"] for k in parts):
            continue
        others.append(e)
    if len(others) >= PRIORITY_MAX:
        names = "; ".join(f"{e['id']} ({str(e.get('summary') or '')[:60]}, by {(_priority(e) or {}).get('by', '?')})" for e in others)
        raise BatchError(f"{len(others)} changes are first in line already on the owner's word, and {PRIORITY_MAX} is the "
                         f"most at once: {names}. Let one ship, or take the mark off one "
                         "(python build/release_batch.py prioritize --id <entry> --off).")


def prioritize(cwd: Path, entry_id: str, *, by: str = "", off: bool = False, quiet: bool = False) -> dict:
    """The owner's word for a change that is already in line: put it first, in a batch of its own (`off`: take the
    mark off again; it goes back to the place its id gives it). Returns the entry as it is now. Its ticket, a hold
    after a failure and a batch that is being released are all left as they are.
    Each try reads the lock and the line in one snapshot and writes the entry only if it has not changed since: a
    leader that takes the entry into a batch in between changes it (the batch stamp), so the write fails and the
    next try sees the stamp and refuses. (A leader that read the line a moment before the mark was written may still
    take the change into a batch with others: it then ships at once, which is what the mark asked for.)"""
    new: dict | None = None
    had: dict | None = None
    lock_sha, lock = "", {}
    for _try in range(5):
        lock_sha, lock, line = read_state(cwd)
        e = _find(line, entry_id)
        if e is None:
            raise BatchError(f"{entry_id} is not in the line (see status).")
        if e.get("state") != "waiting":
            raise BatchError(f"{e['id']} is not waiting ({e.get('state')}): only a change that waits in line can be put first.")
        if bool(lock_sha) and (e.get("batch") or {}).get("lockId") == lock.get("lockId"):
            raise BatchError(f"{e['id']} is in the batch being released now by {(e.get('batch') or {}).get('holder', '?')}: "
                             "it is going out already.")
        had = _priority(e)
        if off:
            if not had:
                if not quiet:
                    print(f"{e['id']} carries no priority mark: nothing to take off.")
                return _pub(e)
            changes: dict = {"priority": None}
            if not had.get("soloBefore"):
                changes["solo"] = None
        else:
            if had:
                if not quiet:
                    print(f"{e['id']} is first in line already (since {had.get('at')}, by {had.get('by', '?')}).")
                return _pub(e)
            _priority_room(line, entry_id=e["id"])
            changes = {"priority": _priority_mark(by, solo_before=bool(e.get("solo"))), "solo": True}
            if e.get("windowed"):
                changes.update(windowed=None, windowAfter=None)   # the owner's word is "now": never held for a window
        new = _update_entry(cwd, e, **changes)   # compare-and-swap on the entry as it was read above
        if new is not None:
            break
    if new is None:
        raise BatchError(f"{entry_id} kept changing on the remote while the mark was being {'taken off' if off else 'set'} "
                         "(its session or a leader is writing it); run status and try again.")
    if off:
        if not quiet:
            print(f"{new['id']}: the priority mark is off; it stands where it joined the line.")
        return _pub(new)
    if not quiet:
        waiting = _waiting(read_line(cwd), keep=new["id"])
        pos = next((i for i, x in enumerate(waiting) if x["id"] == new["id"]), 0)
        print(f"PRIORITY: {new['id']} ({str(new.get('summary') or '')[:90]}) is {pos + 1} of {len(waiting)} in line now and "
              "ships in a batch of its own.")
        if not _has_ticket(new):
            print(f"NOTE: it has no entry ticket yet, so no batch takes it until its session has run: "
                  f"{_preflight_hint(new, new.get('gates') or [], cwd)} --priority, and joined again; or, on the owner's word, "
                  f"until this PC has run it for the change in line: python build/release_batch.py ticket --id {new['id']}")
        elif _held(new):
            print(f"NOTE: it is held until {(new.get('hold') or {}).get('until', '?')} after a failed check; the mark does "
                  "not lift that hold.")
        if lock_sha and not RL.is_expired(lock, 0):
            print(f"A batch is being released now ({RL.describe(lock)}): this change leads the one after it.")
    return _pub(new)


# ------------------------------------------------------------------------------------------- the owner's ticket button
#
# Owner 2026-12-08 ("build ideas #1, #2 and #3, but for the priority I want it to be a button, not a prompt"): a change
# put first that waits with no entry ticket was still not led until its own session ran its preflight and joined again,
# and that session may be idle or closed. Now the owner's tap in the THEO app (Ship next, or Check now on a change
# already first) has the PC that got the tap run that preflight itself: `ticket --id <entry>`, started in the background
# by the THEO hub (theo-hub unsaved-work.js startReleaseEntryTicket). No session is woken and no prompt is sent.
#   - Only the commits that wait in line, with the gates the entry named: a branch that moved after its join is refused
#     (its session joins the newer commits itself), and the ticket goes on the entry only while it still waits with
#     those same commits, as the session's own join would have put it there.
#   - While it runs the entry says so (`ticketRun`: when, which PC and process, a beat every TICKET_RUN_BEAT_S), so every
#     PC and the phone show the change as being checked, and a second tap on any PC is refused while the run is alive.
#     A run whose PC slept or whose process was cut off stops counting after TICKET_RUN_LIVE_S with no beat.
#   - A failed check is written on the entry as a failed preflight's is (`ticketVoid`, saying what failed); a clash with
#     main, a battery stop, a refusal or a fault is kept on `ticketRun` with its end, so the row can say why.
#   - Nothing else on the entry changes: its place, its priority mark, its gates, its holder. Its session may still run
#     its own preflight and join: whichever passes first gives the ticket (join clears a finished `ticketRun`).
TICKET_RUN_BEAT_S = 600
TICKET_RUN_LIVE_S = 1800
TICKET_RUN_STARTED = "TICKET-RUN: started"   # the hub waits for this line (theo-hub unsaved-work.js)
TICKET_RUN_WHY_MAX = 240


def _ticket_run(e: dict) -> dict | None:
    """The owner's ticket run of an entry ({at, pc, pid, by, beat?, ended?, state?, why?}), or None."""
    r = e.get("ticketRun") if isinstance(e, dict) else None
    return r if isinstance(r, dict) and r.get("at") else None


def _ticket_run_live(run: dict | None, now: dt.datetime | None = None) -> bool:
    """Is this ticket run still going? Not once it has ended, when its last beat is older than TICKET_RUN_LIVE_S, or when
    it was started on this PC by a process that is gone."""
    if not run or run.get("ended"):
        return False
    cur = now if now is not None else RL._now()
    beat = RL._parse_iso(str(run.get("beat") or run.get("at") or ""))
    if beat is None or (cur - beat).total_seconds() > TICKET_RUN_LIVE_S:
        return False
    try:
        pid = int(run.get("pid") or 0)
    except (TypeError, ValueError):
        pid = 0
    if pid and str(run.get("pc") or "").lower() == socket.gethostname().lower():
        return _pid_alive(pid)
    return True


def _ticket_run_text(run: dict) -> str:
    return f"on {run.get('pc') or '?'} since {run.get('at') or '?'} (at the word of {run.get('by') or '?'})"


def _short_why(msg: str) -> str:
    """What failed, for the entry: the message without its log path (the PC that ran it keeps the log)."""
    text = " ".join(str(msg or "").split())
    return (text.split(" Log: ")[0] or text)[:TICKET_RUN_WHY_MAX]


def ticket_entry(cwd: Path, entry_id: str, *, by: str = "", quiet: bool = False, recheck: bool = False) -> tuple[str, str]:
    """The owner's ticket button: run the preflight of a change that waits in line with no entry ticket, here, for its own
    commits and gates, and put the ticket on it when it passes (see above). `recheck` (drive, Phase 6 rule 3): the
    change has a ticket from an older main; its full preflight runs again on main as it is now, and the new ticket
    replaces one older than this run (a failure takes it away, as any failed preflight does). Returns (state, message):
    PASSED   the preflight passed and the entry carries its ticket now
    ALREADY  the entry has its ticket already (nothing was run)
    FAILED / CLASH / BATTERY   as preflight; written on the entry
    NOTHING  its commits are on main already
    MOVED    it passed, but the line no longer holds these commits (the ticket stays on this PC for a join of them)
    ERROR    a fault while it ran; written on the entry
    Raises BatchError when the entry cannot be checked (not in line, not waiting, in the batch being released, its branch
    moved, a run of it is alive already); when the entry waits, that refusal is written on it too."""
    def say(text: str) -> None:
        if not quiet:
            print(text, flush=True)

    by = " ".join(str(by or "").split())[:80] or "owner"
    lock_sha, lock, line = read_state(cwd)
    e = _find(line, entry_id)
    if e is None:
        raise BatchError(f"{entry_id} is not in the line (see status).")
    eid = e["id"]
    if e.get("state") != "waiting":
        raise BatchError(f"{eid} is not waiting ({e.get('state')}): only a change that waits in line is checked here.")
    if bool(lock_sha) and (e.get("batch") or {}).get("lockId") == lock.get("lockId"):
        raise BatchError(f"{eid} is in the batch being released now by {(e.get('batch') or {}).get('holder', '?')}: it is "
                         "going out already.")
    if _has_ticket(e) and not recheck:
        say(f"{eid} has its entry ticket already: nothing to run.")
        return "ALREADY", f"{eid} has its entry ticket already."
    if _supervised(e):
        raise BatchError("A supervised ticket cannot be replaced. Review the current base before resubmitting.")
    if recheck and isinstance(e.get("ticket"), dict) and e["ticket"].get("waived"):
        raise BatchError(f"{eid} waits on the owner's --no-ticket word: there is no preflight of it to run again.")
    parts = {k: {"branch": str((e.get(k) or {}).get("branch") or ""), "sha": str((e.get(k) or {}).get("sha") or "")}
             for k in ("app", "site") if (e.get(k) or {}).get("sha") and (e.get(k) or {}).get("branch")}
    gates = [str(g) for g in (e.get("gates") or []) if isinstance(g, str)]
    me = {"at": RL._iso(RL._now()), "pc": socket.gethostname(), "pid": os.getpid(), "by": by,
          **({"recheck": True} if recheck else {})}
    started_at = RL._parse_iso(me["at"])

    def same(x: dict) -> bool:
        return (x.get("state") == "waiting"
                and all((x.get(k) or {}).get("sha") == (parts.get(k) or {}).get("sha") for k in ("app", "site")))

    def older_ticket(x: dict) -> bool:
        """No ticket, or (a re-check) one its session's preflight wrote before this run started: this run's may replace it."""
        if not _has_ticket(x):
            return True
        if not recheck or not isinstance(x.get("ticket"), dict) or x["ticket"].get("waived"):
            return False
        t_at = RL._parse_iso(str(x["ticket"].get("at") or ""))
        return t_at is not None and started_at is not None and t_at < started_at

    def free(x: dict) -> bool:
        return (same(x) and older_ticket(x) and not _ticket_run_live(_ticket_run(x))
                and (x.get("batch") or {}).get("lockId") == (e.get("batch") or {}).get("lockId")
                and x.get("gates") == e.get("gates") and x.get("recheck") == e.get("recheck"))

    def mine(x: dict) -> bool:
        r = _ticket_run(x)
        return (same(x) and x.get("gates") == e.get("gates") and r is not None and not r.get("ended")
                and all(str(r.get(k)) == str(me[k]) for k in ("at", "pc", "pid")))

    def ended(state: str, why: str) -> dict:
        return {**me, "ended": RL._iso(RL._now()), "state": state, "why": _short_why(why)}

    def refuse(why: str) -> BatchError:
        # Kept on the entry so its row says why; never over a run of it that is alive (that run's mark stays).
        with contextlib.suppress(RL.LockError, OSError):
            _set_fields(cwd, eid, {"ticketRun": ended("REFUSED", why)}, only_if=free, tries=2)
        return BatchError(why)

    run0 = _ticket_run(e)
    if _ticket_run_live(run0):
        raise BatchError(f"{eid} is being checked already, {_ticket_run_text(run0)}: its ticket comes when that passes.")
    if not parts:
        raise refuse(f"{eid} names no pushed commits to check.")
    try:
        app = app_root(cwd) if "app" in parts else None
    except RL.LockError as exc:
        raise refuse(f"isabi-app cannot be found next to this checkout ({str(exc)[:160]})") from None
    for kind, repo in (("app", app), ("site", cwd)):
        if kind not in parts or repo is None:
            continue
        label = "isabi-app" if kind == "app" else "isabi"
        try:
            now_sha = _remote_branch(repo, parts[kind]["branch"], label)
        except RL.LockError as exc:
            raise refuse(f"its {label} branch cannot be read here ({str(exc)[:200]})") from None
        if now_sha != parts[kind]["sha"]:
            raise refuse(f"its {label} branch {parts[kind]['branch']} has moved since it joined ({parts[kind]['sha'][:7]} "
                         f"waits in line, the branch is at {now_sha[:7]}): its session joins the newer commits itself")
    if _set_fields(cwd, eid, {"ticketRun": me}, only_if=free) is None:
        cur = _find(read_line(cwd), eid)
        if cur is not None and _has_ticket(cur) and not older_ticket(cur):
            return "ALREADY", f"{eid} got its entry ticket while this check was being started."
        if cur is not None and _ticket_run_live(_ticket_run(cur)):
            raise BatchError(f"{eid} is being checked already, {_ticket_run_text(_ticket_run(cur))}.")
        raise BatchError(f"{eid} changed while its check was being started (its session joined other commits, or it "
                         "left the line); see status.")
    say(f"{TICKET_RUN_STARTED} {eid} on {me['pc']} (process {me['pid']})")

    stop = threading.Event()

    def beat() -> None:
        while not stop.wait(TICKET_RUN_BEAT_S):
            try:   # a missed beat only shortens how long other PCs count the run as alive
                _set_fields(cwd, eid, {"ticketRun": {**me, "beat": RL._iso(RL._now())}}, only_if=mine, tries=2)
            except Exception:  # noqa: BLE001, S110
                pass

    beater = threading.Thread(target=beat, name=f"ticket-beat-{eid}", daemon=True)
    beater.start()
    change_rec = e.get("change") if isinstance(e.get("change"), dict) else {}
    declared = str(change_rec.get("kind") or "") if change_rec.get("from") == "declared" else ""
    need_full = e.get("suspect") is True and _rejoin_full_on()   # it came back after a failed gate: rule 7 of the tickets

    def lease_held() -> bool:
        """Is the run marked on the entry still this one? Asked by the preflight inside the host slot and before it
        writes its ticket. A line that cannot be read just now does not end a check: the write on the entry below is
        compared with the entry itself, and decides."""
        try:
            cur_e = _find(read_line(cwd), eid)
        except RL.LockError:
            return True
        return cur_e is not None and mine(cur_e)

    try:
        try:
            # A plain ticket refresh after a failed --recheck is another queue attempt.
            state, msg = _observed_preflight(cwd, attempt_entry=eid,
                                   attempt_route="recheck" if recheck else "ticket",
                                   retry=bool(recheck or run0 or e.get("ticket") or e.get("request")),
                                   holder=by, summary=str(e.get("summary") or ""),
                                   app_branch=(parts.get("app") or {}).get("branch", ""),
                                   site_branch=(parts.get("site") or {}).get("branch", ""), gates=gates, change=declared,
                                   priority=bool(_priority(e)), quiet=quiet, _queued=e, _lease=lease_held,
                                   # every release gate for a suspect or a re-check; else the preflight's own default
                                   # (Phase 6 rule 4), or the suites only, as before, with that default off
                                   full=True if (need_full or recheck) else (None if _preflight_full_default() else False))
        except RL.LockError as exc:
            state, msg = "ERROR", str(exc)
        except Exception as exc:  # noqa: BLE001  (written on the entry, so the row never says "Checking" for a dead run)
            state, msg = "ERROR", f"{type(exc).__name__}: {exc}"
    finally:
        stop.set()
        beater.join(timeout=5)

    def write(fields: dict, only_if) -> dict | None:
        """One result on the entry; a fault of the line is said, never raised (the run's mark then stops counting
        within TICKET_RUN_LIVE_S, and the ticket file stays on this PC for a join of these commits)."""
        try:
            return _set_fields(cwd, eid, fields, only_if=only_if, tries=6)
        except (RL.LockError, OSError) as exc:
            say(f"NOTE: the result could not be written on {eid} ({str(exc)[:160]}); its run stops counting within "
                f"{TICKET_RUN_LIVE_S // 60} minutes.")
            return None

    def gone_or_moved() -> str:
        """Why this run's result is not this change's any more ('' when it still is): the entry left the line or
        waits with other commits, or the branch moved while it ran (so the preflight may have checked other commits)."""
        try:
            cur = _find(read_line(cwd), eid)
        except RL.LockError:
            cur = e
        if cur is None or not same(cur):
            return f"{eid} no longer waits with these commits (its session joined newer ones, or it left the line)"
        for kind, repo in (("app", app), ("site", cwd)):
            if kind in parts and repo is not None:
                # The remote alone (never _remote_branch's local-copy check): a session that commits on its branch on
                # this PC without pushing has not changed what waits in line.
                try:
                    out = _out(["ls-remote", RL.REMOTE, f"refs/heads/{parts[kind]['branch']}"], repo, check=True, timeout=150)
                    now_sha = out.split()[0] if out.split() else ""
                except RL.LockError:
                    now_sha = ""
                if now_sha != parts[kind]["sha"]:
                    return (f"its branch {parts[kind]['branch']} moved while it was being checked ({parts[kind]['sha'][:7]} waits "
                            f"in line, the branch is at {now_sha[:7] or '?'}): its session joins the newer commits itself")
        return ""

    if state in ("PASSED", "FAILED"):
        # A result counts for the change in line only if the commits it checked are still the ones that wait: the
        # preflight reads the branch by name, so a push during the run may have been what it checked.
        why_not = gone_or_moved()
        if why_not:
            write({"ticketRun": ended("REFUSED", why_not)}, lambda x: mine(x))
            say(f"MOVED: {why_not}; nothing is written on it from this run.")
            return "MOVED", f"{msg} But {why_not}: nothing from this run is written on the change."
    if state == "PASSED":
        try:
            ticket = _ticket_for_join(cwd, parts, gates, "")
            t_at, started = RL._parse_iso(str((ticket or {}).get("at") or "")), RL._parse_iso(me["at"])
            if ticket is not None and (t_at is None or started is None or t_at < started):
                raise BatchError("the ticket on record is older than this run (another preflight wrote it)")
            if ticket is not None and (need_full or recheck) and not _ticket_full(ticket):
                raise BatchError("the ticket on record did not run every release gate (--full), which a change that came "
                                 "back after a failed gate, or one checked again before the lock, needs")
        except RL.LockError as exc:
            state, msg = "ERROR", f"the preflight passed, but its ticket does not count for the change in line: {exc}"
        else:
            if ticket is None:
                state, msg = "ERROR", "entry tickets are off on this PC, so there is no ticket to put on the change."
            else:
                # Only while the run marked on the entry is this one (it implies the same commits): a run whose mark
                # another one replaced (it stopped beating, and a second check was started) puts no ticket on the change.
                put = write({"ticket": ticket, "ticketVoid": None, "ticketRun": None},
                            lambda x: mine(x) and older_ticket(x))
                if put is not None:
                    say(f"TICKET: {eid} carries its entry ticket now: the line leads it like any change that has one.")
                    return "PASSED", f"{msg} The ticket is on {eid} in the line now."
                try:
                    cur = _find(read_line(cwd), eid)
                except RL.LockError:
                    cur = None
                if cur is not None and same(cur) and _has_ticket(cur) and not older_ticket(cur):
                    write({"ticketRun": None}, mine)   # its session's own join put its ticket on meanwhile: that one stays
                    return "ALREADY", f"{msg} Its session's own ticket was put on {eid} meanwhile; that one stays."
                if cur is not None and same(cur) and not mine(cur):
                    return "MOVED", (f"{msg} But this check is no longer the one marked on {eid} (another run took its "
                                     "place): nothing from this run is written on the change, and the ticket stays on this "
                                     "PC for a join of these same commits.")
                if cur is not None and same(cur):
                    state, msg = "ERROR", (f"the preflight passed, but its ticket could not be written on {eid} (the line kept "
                                           "changing, or could not be reached); the ticket file stays on this PC")
                else:
                    write({"ticketRun": None}, mine)
                    return "MOVED", (f"{msg} But {eid} no longer waits with these commits (its session joined newer ones, or "
                                     "it left the line): the ticket stays on this PC for a join of these same commits.")
    if state == "FAILED":
        # As a failed preflight takes the ticket of a change that waits with these same commits (_void_entry_tickets):
        # never the owner's --no-ticket, never one in the batch being released now (its stamp is the current lock's).
        lock_known = True
        try:
            lock_now_sha, lock_now = RL.read_remote_lock(cwd)
        except RL.LockError:
            lock_now_sha, lock_now, lock_known = "", {}, False

        def in_live_batch(x: dict) -> bool:
            stamp = str((x.get("batch") or {}).get("lockId") or "")
            if not stamp:
                return False
            if not lock_known:
                return True   # the lock cannot be read: a stamped entry is left alone
            return bool(lock_now_sha) and stamp == str(lock_now.get("lockId") or "")

        def failed_on(x: dict) -> bool:
            return mine(x) and not in_live_batch(x) \
                and not (isinstance(x.get("ticket"), dict) and x["ticket"].get("waived"))

        put = write({"ticket": None, "ticketVoid": {"at": RL._iso(RL._now()), "by": by, "pc": me["pc"],
                                                     "why": _short_why(msg)}, "ticketRun": None}, failed_on)
        if put is None:
            write({"ticketRun": ended("FAILED", msg)}, mine)   # never left reading "Checking" with no reason
        return state, msg
    write({"ticketRun": None} if state == "NOTHING" else {"ticketRun": ended(state, msg)}, mine)
    return state, msg


def _remember(cwd: Path, entry: dict) -> None:
    rec = _local_json(cwd, JOINED_FILE)
    # Kept a month from the last time this worktree joined or refreshed it: far longer than a left-out entry lives in
    # the line (a week), so the session that owns an entry can always clear it.
    cutoff = RL._iso(RL._now() - dt.timedelta(days=30))
    rec = {k: v for k, v in rec.items() if max(str(v.get("queuedAt", "")), str(v.get("seenAt", ""))) >= cutoff}
    rec[entry["id"]] = _pub(entry)
    _write_local_json(cwd, JOINED_FILE, rec)


def _parts_text(entry: dict) -> str:
    bits = []
    for kind, label in (("app", "isabi-app"), ("site", "isabi")):
        p = entry.get(kind) or {}
        if p.get("sha"):
            bits.append(f"{label} {p.get('branch')} {p['sha'][:7]}")
    return ", ".join(bits) or "nothing"


def _parts_on_main(cwd: Path, entry: dict, *, fetch: bool = True) -> bool:
    for kind in ("app", "site"):
        p = entry.get(kind) or {}
        if not p.get("sha"):
            continue
        repo = app_root(cwd) if kind == "app" else cwd
        if fetch:
            _fetch_main(repo)
        if not RL._in(repo, p["sha"], f"{RL.REMOTE}/main"):
            return False
    return True


def leave(cwd: Path, entry_id: str, *, force: bool = False) -> None:
    lock_sha, lock, line = read_state(cwd)
    e = _find(line, entry_id)
    if not e:
        raise BatchError(f"{entry_id} is not in the line (run status)")
    if e.get("state") in ("left_out", "waiting") and e["id"] not in _local_json(cwd, JOINED_FILE) and not force:
        # An entry is the record of a change's commits and the gates they need. A left-out one says they failed; a
        # waiting one whose session went quiet is skipped. While either is in the line nothing built on those commits
        # ships, so clearing it is for the session that owns the change.
        what = f"was left out ({e.get('note') or 'no reason given'})" if e.get("state") == "left_out" else "is waiting in line"
        raise BatchError(f"{e['id']} ({e.get('summary')}) {what} and this worktree did not join it. Its session "
                         f"({e.get('holder', '?')}) clears it with leave, or replaces it by joining again. "
                         "--force only when the owner says that change is abandoned.")
    if lock_sha and e.get("state") == "waiting" and (e.get("batch") or {}).get("lockId") == lock.get("lockId"):
        raise BatchError(f"{e['id']} is in the batch being released now by {(e.get('batch') or {}).get('holder', '?')}: "
                         "ask that session to drop it (release_batch.py drop).")
    if not _delete_entry(cwd, e):
        raise BatchError(f"{e['id']} changed while leaving the line; run status and try again")
    rec = _local_json(cwd, JOINED_FILE)
    rec.pop(e["id"], None)
    _write_local_json(cwd, JOINED_FILE, rec or None)
    print(f"Left the line: {e['id']}.")


# ------------------------------------------------------------------------------------------------- waiting in line

def _pid_alive(pid: int) -> bool:
    """Is a process with this id running on this PC? (Never os.kill on Windows: there it terminates the process.)"""
    if pid <= 0:
        return False
    if os.name == "nt":
        import ctypes  # noqa: PLC0415

        handle = ctypes.windll.kernel32.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not handle:
            return False
        try:
            code = ctypes.c_ulong()
            return bool(ctypes.windll.kernel32.GetExitCodeProcess(handle, ctypes.byref(code))) and code.value == 259  # STILL_ACTIVE
        finally:
            ctypes.windll.kernel32.CloseHandle(handle)
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False
    return True


_PID_START_SLACK_MS = 2000   # Linux reads the start to the clock tick and boot second; Windows to the 100 ns


def _pid_started_ms(pid: int) -> int:
    """When process `pid` started (epoch ms), or 0 when that cannot be read. With the process number it names one
    process: Windows gives the number of a process that ended to the next one started (release continuity)."""
    if pid <= 0:
        return 0
    if os.name == "nt":
        import ctypes  # noqa: PLC0415
        from ctypes import wintypes  # noqa: PLC0415

        k32 = ctypes.windll.kernel32
        handle = k32.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not handle:
            return 0
        try:
            times = [wintypes.FILETIME() for _ in range(4)]
            if not k32.GetProcessTimes(handle, *(ctypes.byref(t) for t in times)):
                return 0
            ticks = (times[0].dwHighDateTime << 32) | times[0].dwLowDateTime   # 100 ns since 1601
            return max(0, ticks // 10_000 - 11_644_473_600_000)
        finally:
            k32.CloseHandle(handle)
    try:
        with open(f"/proc/{pid}/stat", encoding="ascii", errors="replace") as fh:
            started_ticks = int(fh.read().rsplit(")", 1)[1].split()[19])
        with open("/proc/stat", encoding="ascii") as fh:
            boot_s = next(int(ln.split()[1]) for ln in fh if ln.startswith("btime "))
        return int((boot_s + started_ticks / os.sysconf("SC_CLK_TCK")) * 1000)
    except (OSError, ValueError, IndexError, StopIteration):
        return 0


def _claim_pid_reused(doc: dict) -> bool:
    """A claim's process number now names another process: it was written with its process's start time, and the
    process of that number now started at another time. An older claim (no start time), or a start time that cannot
    be read now, is not called reused: the claim is then judged as before."""
    try:
        pid, was = int(doc.get("pid") or 0), int(doc.get("pidStartedMs") or 0)
    except (TypeError, ValueError):
        return False
    if pid <= 0 or was <= 0:
        return False
    now = _pid_started_ms(pid)
    return bool(now) and abs(now - was) > _PID_START_SLACK_MS


def _own_batch(cwd: Path, lock_sha: str, lock: dict) -> tuple[str, str] | None:
    """When the release an entry here would wait for is this worktree's own: (state, message). Never report a
    session as waiting on itself.
    LEADER       this worktree leads a formed batch
    WAITING      a take or ship is forming the batch here right now (its process is alive): let it finish
    HALF_FORMED  a take was cut off while forming and still holds the lock: abort frees it"""
    mine = _local_json(cwd, BATCH_FILE)
    if not (mine and lock_sha and RL.held_by_me(lock, cwd) and lock.get("lockId") == mine.get("lockId")):
        return None
    if not mine.get("forming"):
        shell = mine.get("shell")
        return "LEADER", (f"this worktree leads batch {('v' + shell) if shell else '(no shell change)'} with "
                          f"{len(mine.get('entries') or [])} change(s): carry on with the release steps (or abort).")
    try:
        pid = int(mine.get("pid") or 0)
    except (TypeError, ValueError):
        pid = 0
    # A lock past its expiry is not being worked under (a process id can also be reused by something long-lived).
    if not RL.is_expired(lock, 0) and mine.get("host") == socket.gethostname() and pid != os.getpid() and _pid_alive(pid):
        return "WAITING", (f"a take or ship is forming the batch in this worktree right now (process {pid}): let it "
                           "finish, then run ship again. Do not abort it.")
    return "HALF_FORMED", ("this worktree holds the release lock for a batch that was cut off while forming (the process "
                           "that was forming it is gone). Run: python build/release_batch.py abort, then ship again.")


def poll_once(cwd: Path, entry_id: str, *, known: dict | None = None, free_for_s: float = 0.0) -> tuple[str, str, bool]:
    """Where one entry stands now: (state, message, lock free?). LEADER and HALF_FORMED: see _own_batch.
    SHIPPED   its commits are on origin/main (another leader shipped it)
    LEFT_OUT  a leader left it out; the message says why
    TURN      nothing is releasing and it is this entry's turn to lead the batch
    IN_BATCH  it is in the batch being released now
    WAITING   a release is running, or an entry ahead of it leads
    GONE      not in the line and not on main (withdrawn, or joined from another worktree)"""
    lock_sha, lock, line = read_state(cwd)
    e = _find(line, entry_id)
    free = not lock_sha or RL.is_expired(lock, RL.TAKEOVER_GRACE_MIN)
    own = _own_batch(cwd, lock_sha, lock)
    if own:
        return own[0], own[1], False

    if e is None:
        rec = known or _local_json(cwd, JOINED_FILE).get(entry_id)
        if rec and _parts_on_main(cwd, rec):
            # Its entry was cleared (pruned a day after a leader's done checked the deploy, left, or collected by an
            # older copy of this script that still cleared its own shipped entry).
            bar = _app_main_shell(cwd) if (rec.get("app") or {}).get("sha") else ""
            return (*_live_verdict(entry_id, bar, "another session"), free)
        return "GONE", (f"{entry_id} is not in the line and its commits are not on main: it was withdrawn, or this "
                        "worktree has no record of it. Run status; join again if it still has to ship."), free
    if e.get("state") == "shipped":
        return (*_live_verdict(e["id"], e.get("shippedVersion") or "", e.get("shippedBy") or "?"), free)
    if e.get("state") == "left_out":
        return "LEFT_OUT", (f"{e['id']} was left out by {e.get('leftOutBy', '?')}: {e.get('note') or 'no reason given'}. "
                            "Fix it (rebase onto origin/main), push, and join again."), free
    if e.get("state") != "waiting":
        return "GONE", f"{e['id']} cannot be read on the remote; leave --id {e['id']} and join again.", free
    if not _has_ticket(e) and not _parts_on_main(cwd, e, fetch=False):
        void = e.get("ticketVoid") if isinstance(e.get("ticketVoid"), dict) else {}
        lost = f" Its earlier ticket is void: a preflight of these same commits failed ({_void_text(void)})." if void else ""
        run = _ticket_run(e)
        if _ticket_run_live(run):
            lost += f" Its entry check is running on the owner's word, {_ticket_run_text(run)}: the ticket comes when it passes."
        return "WAITING", (f"{e['id']} has no entry ticket, so no batch takes it (its place in line is kept).{lost} Run, in "
                           f"the background: {_preflight_hint(e, e.get('gates') or [], cwd)} and then the same ship or join "
                           "command again."), free
    waiting = _waiting(line, keep=e["id"])
    pos = next(i for i, x in enumerate(waiting) if x["id"] == e["id"])
    if not free:
        b = e.get("batch") or {}
        if b.get("lockId") == lock.get("lockId"):
            return "IN_BATCH", f"{e['id']} is in the batch {b.get('holder', '?')} is releasing as v{b.get('version') or '?'}.", free
        return "WAITING", f"{e['id']} is {pos + 1} of {len(waiting)} in line; release lock {RL.describe(lock)}.", free
    if _parts_on_main(cwd, e):
        # Its leader pushed it to main and never ran done. SHIPPED only on evidence that it is live; without that it
        # stays in line like any other change, and the next batch takes it live.
        live_ok, bar = _live_evidence(cwd, e, (lock.get("deployed") or []) if lock_sha else [])
        if live_ok:
            by = (e.get("batch") or {}).get("holder") or "another session"
            return "SHIPPED", (f"{e['id']} is live: pushed and deployed by {by}"
                               f"{(' (live serves v' + bar + ' or later)') if bar else ' (no shell change)'}."), free
    try:  # what a take would build (held changes do not lead and are not waited for: _hold_order, _hold_pick)
        order = _hold_pick(cwd, app_root(cwd), waiting, fetch=False)
    except RL.LockError:
        order = _hold_order(waiting)
    if not any(x["id"] == e["id"] for x in order):
        lower = [x for x in waiting if not _has_ticket(x)]
        try:
            on_lower = bool(lower) and e["id"] in _built_on(cwd, app_root(cwd), [e], lower, fetch=False)
        except RL.LockError:
            on_lower = False
        if on_lower:
            return "WAITING", (f"{e['id']} is built on a change that has no entry ticket yet ({', '.join(x['id'] for x in lower)}; "
                               "see status), so it waits with it: that change's commits would go live through this one. It "
                               "is led once that change has its ticket."), free
        if is_window_held(e):
            return "WAITING", (f"{e['id']} is queued for the next Asia/Beirut release window "
                               f"({e.get('windowAfter') or '06:00 / 14:00'}) or next urgent batch "
                               "(re-run with --urgent or lead --flush-window to release sooner)."), free
        if not _held(e):
            return "WAITING", (f"{e['id']} shares unreleased commits with a change that is held or windowed (see status), "
                               "so it waits with it: led together once that hold ends, or once that change is fixed and joined again."), free
        hold = e.get("hold") or {}
        return "WAITING", (f"{e['id']} is held until {hold.get('until', '?')}: {hold.get('label') or 'a shared check'} failed twice "
                           "with it alone in the batch and could not be compared with main, so nobody was left out. It is led "
                           "again beside another change; fix it and join again, or leave it, if the failure is its own."), free
    pos = next(i for i, x in enumerate(order) if x["id"] == e["id"])
    if pos == 0 or free_for_s >= pos * HEAD_START_S:
        return "TURN", f"nothing is releasing and {e['id']} is {'first' if pos == 0 else 'next'} in line: lead the batch.", free
    return "WAITING", (f"nothing is releasing; {order[0].get('holder', '?')} is first in line and leads the batch "
                       f"({e['id']} is {pos + 1} of {len(order)} in line; a batch takes {_cap_text(len(waiting))})."), free


def _app_main_shell(cwd: Path) -> str:
    """The shell version on isabi-app origin/main (call after a fetch of that main, e.g. _parts_on_main)."""
    return shell_ver_of(_blob(app_root(cwd), f"{RL.REMOTE}/main:sw.js"))


def _live_evidence(cwd: Path, entry: dict, deployed: list) -> tuple[bool, str]:
    """For an entry whose commits are all on origin/main but that no leader marked shipped: is there evidence it is
    live? Returns (yes?, the shell version live had to reach, "" for an isabi-only change).
    Command Center change: live serves at least the shell version isabi-app main carries (main holds the change, and
    live is only ever built from main). isabi-only change: nothing on the live site can be read for it, so the
    evidence is a deploy recorded in the lock (`deployed`: LOCK.json's list) whose commit contains the change."""
    if (entry.get("app") or {}).get("sha"):
        bar, live = _app_main_shell(cwd), live_shell_version()
        ok = bool(bar and live and _RE_VERSION.match(bar) and _RE_VERSION.match(live) and _vt(live) >= _vt(bar))
        return ok, bar
    sha = (entry.get("site") or {}).get("sha") or ""
    deps = [d for d in deployed or [] if isinstance(d, dict) and d.get("sha")]
    last = deps[-1]["sha"] if deps else ""
    return bool(sha and last and (last == sha or RL._in(cwd, sha, last))), ""


def _live_verdict(entry_id: str, ver: str, by: str) -> tuple[str, str]:
    """SHIPPED only when the live site serves the version the change went out in: on main is not live. A change
    with no shell version (isabi-side only) has nothing to read on live; its leader's `done` checked the deploy."""
    if not ver:
        return "SHIPPED", f"{entry_id} is on main and deployed by {by} (no shell change)."
    live = live_shell_version()
    if live and _RE_VERSION.match(live) and _RE_VERSION.match(ver) and _vt(live) >= _vt(ver):
        return "SHIPPED", f"{entry_id} is live: shipped in v{ver} by {by} (live serves v{live})."
    return "WAITING", (f"{entry_id} is on main as v{ver}, but live serves v{live or '?'}: not live yet. Checking again; "
                       "if it stays like this, run status (the deploy failed or was rolled back).")


def _resolve_poll_s(cwd: Path, poll_s: int | None) -> int:
    if poll_s is not None:
        return int(poll_s)
    return CF_POLL_S if RL._release_backend(cwd) == "cloudflare" else POLL_S


def wait(cwd: Path, entry_id: str, *, wait_s: int = DEFAULT_WAIT_S, poll_s: int | None = None, known: dict | None = None,
         quiet: bool = False) -> tuple[str, str]:
    """Poll until the entry is SHIPPED (live), LEFT_OUT, GONE, or it is its TURN; WAITING when wait_s runs out.
    While waiting, the entry is refreshed so leaders know its session is still there. Network errors are waited out
    by this loop alone (read_line's own retries are off here, so a long outage cannot push a wait past its deadline)."""
    prev, _inner_retries[0] = _inner_retries[0], False
    try:
        return _wait(cwd, entry_id, wait_s=wait_s, poll_s=poll_s, known=known, quiet=quiet)
    finally:
        _inner_retries[0] = prev


def _wait(cwd: Path, entry_id: str, *, wait_s: int, poll_s: int | None, known: dict | None, quiet: bool) -> tuple[str, str]:
    eff_poll = _resolve_poll_s(cwd, poll_s)
    deadline = _mono() + max(0, wait_s)
    free_since: float | None = None
    touched: float | None = None
    shown = ""
    while True:
        try:
            if touched is None or _mono() - touched >= HEARTBEAT_S:
                _touch(cwd, entry_id)
                touched = _mono()
            state, msg, free = poll_once(cwd, entry_id, known=known,
                                         free_for_s=(_mono() - free_since) if free_since is not None else 0.0)
        except RL.LockError as exc:
            if not _is_net_error(str(exc)):
                raise
            # Offline: the place in line is kept (the entry goes stale only after 3 hours without a heartbeat), so keep
            # waiting; the lock may have changed meanwhile, so the head-start clock starts again once back online.
            free_since = None
            why = re.sub(r"\s*after \d+ ms", "", str(exc).splitlines()[0])[:200]  # the same text each poll: printed once
            # The hint is `wait`, not ship: ship reads the lock and joins again first, and neither waits out an outage.
            msg = (f"{entry_id}: the release line cannot be reached ({why}); your place in line is kept. Still offline when this "
                   f"command ends? Keep waiting with: python build/release_batch.py wait --id {entry_id}")
            if not quiet and msg != shown:
                print(msg, flush=True)
                shown = msg
            if _mono() >= deadline:
                return "WAITING", msg
            _sleep(max(0, eff_poll))
            continue
        free_since = (free_since if free_since is not None else _mono()) if free else None
        # SHIPPED leaves the entry in the line: it is the only record that names the session whose change went live.
        # THEO draws that session's "Live" from it, and the stopwatch and the post-deploy sweep find their work in it.
        # _prune clears it a day after the ship (SHIPPED_KEEP_H), the same day THEO keeps "Live" (owner 2026-12-09:
        # until then the session cleared it here at once, so a change with no shell number, which owes no speed
        # check, never showed "Live", and a timed one lost it on the session's next wait).
        if state in ("SHIPPED", "LEFT_OUT", "GONE", "TURN", "LEADER", "HALF_FORMED"):
            return state, msg
        if not quiet and msg != shown:
            print(msg, flush=True)
            shown = msg
        if _mono() >= deadline:
            return "WAITING", msg
        _sleep(max(0, eff_poll))


def _keepalive_pid_file(cwd: Path, entry_id: str) -> Path:
    safe = re.sub(r"[^A-Za-z0-9._-]+", "_", str(entry_id or "").strip()) or "entry"
    return RL.git_dir(cwd) / f"{KEEPALIVE_PREFIX}{safe}.json"


def _read_keepalive_pid(cwd: Path, entry_id: str) -> int:
    data = _local_json(cwd, _keepalive_pid_file(cwd, entry_id).name)
    if not isinstance(data, dict):
        return 0
    try:
        return int(data.get("pid") or 0)
    except (TypeError, ValueError):
        return 0


def _joined_entry_id_for_ship(cwd: Path, holder: str, app_branch: str, site_branch: str) -> str:
    app_b = app_branch.removeprefix("origin/").removeprefix("refs/heads/")
    site_b = site_branch.removeprefix("origin/").removeprefix("refs/heads/")
    best_id, best_ts = "", ""
    for eid, rec in _local_json(cwd, JOINED_FILE).items():
        if not isinstance(rec, dict):
            continue
        if rec.get("holder") != holder:
            continue
        if ((rec.get("app") or {}).get("branch") or "") != app_b:
            continue
        if ((rec.get("site") or {}).get("branch") or "") != site_b:
            continue
        ts = max(str(rec.get("seenAt") or ""), str(rec.get("queuedAt") or ""))
        if ts >= best_ts:
            best_id, best_ts = eid, ts
    return best_id


_CANON_ENTRY_ID_RE = re.compile(r"^\d{8}T\d{6}Z-[0-9a-f]{6,}$")


def _resolve_keepalive_entry_id(cwd: Path, entry_id: str, *, allow_network: bool = True) -> str:
    """Resolve an entry ID (fast-path canonical ID, then local JOINED_FILE, then remote line if allowed)."""
    raw = str(entry_id or "").strip()
    if not raw:
        return ""
    if _CANON_ENTRY_ID_RE.match(raw):
        return raw
    joined = _local_json(cwd, JOINED_FILE)
    if isinstance(joined, dict):
        if raw in joined:
            return raw
        suffix = f"-{raw}"
        local_matches = [str(k) for k in joined.keys() if isinstance(k, str) and k.endswith(suffix)]
        if len(local_matches) == 1:
            return local_matches[0]
    if allow_network:
        try:
            e = _find(read_line(cwd), raw)
            if e and e.get("id"):
                return str(e["id"])
        except RL.LockError:
            pass
    return raw


def _claim_keepalive_pid(pid_path: Path, entry_id: str, my_pid: int) -> bool:
    """Atomically claim pid_path via O_EXCL unless a live PID already owns it."""
    payload = json.dumps({
        "pid": my_pid,
        "entry_id": entry_id,
        "startedAt": RL._iso(RL._now()),
    }, ensure_ascii=False, indent=1) + "\n"
    for _ in range(2):
        try:
            with open(pid_path, "x", encoding="utf-8") as fh:
                fh.write(payload)
            return True
        except FileExistsError:
            try:
                old = json.loads(pid_path.read_text(encoding="utf-8"))
                old_pid = int(old.get("pid") or 0) if isinstance(old, dict) else 0
            except (OSError, ValueError, TypeError, AttributeError):
                old_pid = 0
            if old_pid and old_pid != my_pid and _pid_alive(old_pid):
                return False
            try:
                pid_path.unlink()
            except FileNotFoundError:
                pass
            except OSError:
                return False
    return False


_LAST_SHIP_ENTRY_ID: list[str] = [""]
_LAST_SHIP_TOOK: list[bool] = [False]   # the last ship() formed its LEADER batch itself (not one led here already)
_SHIP_WILL_LEAD: list[bool] = [False]   # set by the ship command only: _print_batch says lead runs the steps


def run_keepalive(cwd: Path, entry_id: str, *, interval_s: int = HEARTBEAT_S,
                  max_s: int = KEEPALIVE_MAX_S, max_ticks: int | None = None) -> int:
    """Backwards-compatible no-op: 3h STALE skipping is retired so waiting entries no longer need background heartbeats."""
    del interval_s, max_s, max_ticks
    canon_id = _resolve_keepalive_entry_id(cwd, entry_id, allow_network=False)
    if canon_id:
        pid_path = _keepalive_pid_file(cwd, canon_id)
        if pid_path.exists():
            _write_local_json(cwd, pid_path.name, None)
    return 0


def _spawn_keepalive(cwd: Path, entry_id: str) -> bool:
    """Retired no-op: pushed waiting entries stay eligible for 7 days without detached heartbeat workers."""
    del cwd, entry_id
    return False


# ------------------------------------------------------------------------------------------------- building a batch

def _temp_index_env(repo: Path) -> tuple[Path, dict]:
    p = RL.git_dir(repo) / TEMP_INDEX
    try:
        p.unlink()
    except OSError:
        pass
    return p, {"GIT_INDEX_FILE": str(p)}


def _tree_oids(repo: Path, rev: str, paths: tuple[str, ...] | list[str]) -> dict[str, tuple[str, str]]:
    r = _run(["ls-tree", rev, "--", *paths], repo, check=False)
    if r.returncode != 0:
        return {}
    out: dict[str, tuple[str, str]] = {}
    for ln in r.stdout.decode("utf-8", errors="replace").splitlines():
        if "\t" not in ln:
            continue
        meta, path_str = ln.split("\t", 1)
        parts = meta.split()
        if len(parts) >= 3:
            out[path_str] = (parts[0], parts[2])
    return out


def _parse_i18n_dict(raw: bytes | None, label: str) -> tuple[dict | None, str]:
    if raw is None:
        return None, f"missing {I18N_DICT_FILE} in {label}"
    try:
        data = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as exc:
        return None, f"invalid JSON in {I18N_DICT_FILE} ({label}: {exc})"
    if not isinstance(data, dict) or set(data.keys()) != set(I18N_SECTIONS):
        return None, f"{I18N_DICT_FILE} in {label} must have sections {I18N_SECTIONS}"
    for sec in I18N_SECTIONS:
        if not isinstance(data[sec], dict):
            return None, f"{I18N_DICT_FILE} section {sec!r} in {label} must be an object"
    return data, ""


def _merge_i18n_dicts(base_d: dict, head_d: dict, branch_d: dict,
                      *, kept_head_out: list[str] | None = None) -> tuple[dict | None, str, int]:
    """Deterministic 3-way union merge of build/i18n_dict.json across all 4 sections.
    Keeps batch HEAD's translation when both branches newly add the same key (absent from merge-base);
    fails closed when both sides mutate or delete an existing merge-base key differently or AR/FR parity breaks."""
    merged: dict[str, dict] = {}
    conflicts: list[str] = []
    branch_changes = 0
    for sec in I18N_SECTIONS:
        base_s, head_s, br_s = base_d[sec], head_d[sec], branch_d[sec]
        out_s: dict = {}
        for k in dict.fromkeys([*head_s.keys(), *br_s.keys()]):
            o_val = base_s.get(k, _MISSING)
            h_val = head_s.get(k, _MISSING)
            b_val = br_s.get(k, _MISSING)
            if b_val == o_val:
                val = h_val
            elif h_val == o_val:
                val = b_val
                branch_changes += 1
            elif b_val == h_val:
                val = h_val
            elif o_val is _MISSING and h_val is not _MISSING and b_val is not _MISSING and (
                (isinstance(h_val, str) and bool(h_val.strip()) and isinstance(b_val, str) and bool(b_val.strip()))
                or (sec in ("noun_plurals", "search_terms") and isinstance(h_val, (list, dict)) and bool(h_val)
                    and isinstance(b_val, (list, dict)) and bool(b_val))
            ):
                val = h_val
                if kept_head_out is not None:
                    kept_head_out.append(f"{sec}[{k!r}]")
            else:
                conflicts.append(f"{sec}[{k!r}]")
                continue
            if val is not _MISSING:
                out_s[k] = val
        merged[sec] = out_s
    if conflicts:
        detail = ", ".join(conflicts[:6]) + (", ..." if len(conflicts) > 6 else "")
        return None, f"{I18N_DICT_FILE} conflicting translation key(s): {detail}", 0
    ar_keys, fr_keys = set(merged["ar"].keys()), set(merged["fr"].keys())
    if ar_keys != fr_keys:
        only_ar = sorted(ar_keys - fr_keys)[:4]
        only_fr = sorted(fr_keys - ar_keys)[:4]
        return None, f"{I18N_DICT_FILE} AR/FR key mismatch after merge (only_ar={only_ar}, only_fr={only_fr})", 0
    return merged, "", branch_changes


def _compile_i18n_at_rev(app: Path, rev: str) -> tuple[bytes | None, str]:
    """Compile js/i18n.js in isolation from `rev`'s build/{build_i18n.py,i18n_dict.json,i18n_engine.js}."""
    compiler = _blob(app, f"{rev}:{I18N_COMPILER_FILE}")
    dict_b = _blob(app, f"{rev}:{I18N_DICT_FILE}")
    eng_b = _blob(app, f"{rev}:{I18N_ENGINE_FILE}")
    if compiler is None or dict_b is None or eng_b is None:
        return None, f"missing i18n build sources at {rev[:9]}"
    with tempfile.TemporaryDirectory(prefix="isabi-i18n-chk-") as td:
        root = Path(td)
        (root / "build").mkdir()
        (root / "js").mkdir()
        (root / I18N_COMPILER_FILE).write_bytes(compiler)
        (root / I18N_DICT_FILE).write_bytes(dict_b)
        (root / I18N_ENGINE_FILE).write_bytes(eng_b)
        env = dict(os.environ)
        env["PYTHONDONTWRITEBYTECODE"] = "1"
        try:
            r = subprocess.run([sys.executable, str(root / I18N_COMPILER_FILE)], cwd=str(root),
                               capture_output=True, text=True, encoding="utf-8", errors="replace",
                               timeout=60, env=env, stdin=subprocess.DEVNULL)
        except (OSError, subprocess.TimeoutExpired) as exc:
            return None, f"{I18N_COMPILER_FILE} did not finish ({type(exc).__name__})"
        if r.returncode != 0:
            err = (r.stderr or r.stdout).strip()[:200]
            return None, f"{I18N_COMPILER_FILE} failed ({err})"
        out_p = root / I18N_OUT_FILE
        if not out_p.is_file():
            return None, f"{I18N_COMPILER_FILE} produced no {I18N_OUT_FILE}"
        return out_p.read_bytes().replace(b"\r\n", b"\n"), ""


def _prepare_app_i18n_merge(app: Path, sha: str) -> tuple[str, dict | None, str]:
    """Check whether both HEAD and `sha` touched build/i18n_dict.json / js/i18n.js and prepare a 3-way dict merge.
    Also rejects uncompiled js/i18n.js edits or AR/FR key mismatches on `sha` even when `sha` is first in line.
    Returns ('none'|'merge'|'conflict', merged_dict_or_none, note_or_error)."""
    mbase = _out(["merge-base", "HEAD", sha], app, check=False)
    if not mbase:
        return "none", None, ""
    watched = (I18N_DICT_FILE, I18N_ENGINE_FILE, I18N_OUT_FILE)
    base_oids = _tree_oids(app, mbase, watched)
    head_oids = _tree_oids(app, "HEAD", (*watched, I18N_COMPILER_FILE))
    sha_oids = _tree_oids(app, sha, (*watched, I18N_COMPILER_FILE))
    required = (I18N_DICT_FILE, I18N_ENGINE_FILE, I18N_COMPILER_FILE)
    sha_has_i18n_build = all(p in sha_oids for p in required)
    if sha_has_i18n_build:
        if any(sha_oids.get(p) != base_oids.get(p) for p in watched):
            compiled, comp_err = _compile_i18n_at_rev(app, sha)
            if compiled is None:
                return "conflict", None, f"{I18N_OUT_FILE} check failed on branch: {comp_err}"
            actual = (_blob(app, f"{sha}:{I18N_OUT_FILE}") or b"").replace(b"\r\n", b"\n")
            if actual != compiled:
                return "conflict", None, (f"{I18N_OUT_FILE} on branch has uncompiled edits; put translations in "
                                          f"{I18N_DICT_FILE} or {I18N_ENGINE_FILE} and run {I18N_COMPILER_FILE}")
        if sha_oids.get(I18N_DICT_FILE) != base_oids.get(I18N_DICT_FILE):
            br_chk, err = _parse_i18n_dict(_blob(app, f"{sha}:{I18N_DICT_FILE}"), "branch")
            if br_chk is None:
                return "conflict", None, err
            ar_k, fr_k = set(br_chk["ar"].keys()), set(br_chk["fr"].keys())
            if ar_k != fr_k:
                only_ar = sorted(ar_k - fr_k)[:4]
                only_fr = sorted(fr_k - ar_k)[:4]
                return "conflict", None, f"{I18N_DICT_FILE} AR/FR key mismatch on branch (only_ar={only_ar}, only_fr={only_fr})"
    head_changed = any(head_oids.get(p) != base_oids.get(p) for p in watched)
    sha_changed = any(sha_oids.get(p) != base_oids.get(p) for p in watched)
    if not (head_changed and sha_changed):
        return "none", None, ""
    if not all(p in head_oids for p in required) or not sha_has_i18n_build:
        return "none", None, ""
    if I18N_DICT_FILE in base_oids:
        base_d, err = _parse_i18n_dict(_blob(app, f"{mbase}:{I18N_DICT_FILE}"), "merge-base")
        if base_d is None:
            return "conflict", None, err
    else:
        base_d = {sec: {} for sec in I18N_SECTIONS}
    head_d, err = _parse_i18n_dict(_blob(app, f"HEAD:{I18N_DICT_FILE}"), "batch HEAD")
    if head_d is None:
        return "conflict", None, err
    br_d, err = _parse_i18n_dict(_blob(app, f"{sha}:{I18N_DICT_FILE}"), "branch")
    if br_d is None:
        return "conflict", None, err
    kept_head: list[str] = []
    merged, err, branch_changes = _merge_i18n_dicts(base_d, head_d, br_d, kept_head_out=kept_head)
    if merged is None:
        return "conflict", None, err
    note = f"auto-merged {I18N_DICT_FILE} ({branch_changes} branch key change(s)) and regenerated {I18N_OUT_FILE}"
    if kept_head:
        detail = ", ".join(kept_head[:6]) + (", ..." if len(kept_head) > 6 else "")
        note += f" (kept batch HEAD translation for duplicate new key(s): {detail})"
    return "merge", merged, note


def _normalised_app_commit(app: Path, sha: str, ver: str, *, carry_head_paths: tuple[str, ...] = ()) -> str:
    """A commit on top of `sha` whose shell version stamps equal `ver` (the stamps on main) and, when i18n is
    auto-merged separately, whose generated i18n dict/output match HEAD so git merge never false-conflicts on JSON
    tail adjacency. Built from blobs: no working tree is touched. `sha` itself when nothing differs."""
    changes: list[tuple[str, str, str]] = []
    removals: list[str] = []
    for f in APP_STAMP_FILES:
        ls = _out(["ls-tree", sha, "--", f], app)
        data = _blob(app, f"{sha}:{f}") if ls else None
        if data is None:
            continue
        new = restamp(data, ver)
        if new != data:
            changes.append((ls.split()[0], _out(["hash-object", "-w", "--stdin"], app, data=new), f))
    if carry_head_paths:
        head_oids = _tree_oids(app, "HEAD", carry_head_paths)
        sha_oids = _tree_oids(app, sha, carry_head_paths)
        for f in carry_head_paths:
            if f in head_oids:
                if head_oids[f] != sha_oids.get(f):
                    changes.append((head_oids[f][0], head_oids[f][1], f))
            elif f in sha_oids:
                removals.append(f)
    if not changes and not removals:
        return sha
    idx, env = _temp_index_env(app)
    try:
        _run(["read-tree", sha], app, env_extra=env)
        for mode, blob, f in changes:
            _run(["update-index", "--add", "--cacheinfo", f"{mode},{blob},{f}"], app, env_extra=env)
        if removals:
            _run(["rm", "-f", "-q", "--cached", "--ignore-unmatch", "--", *removals], app, env_extra=env)
        tree = _out(["write-tree"], app, env_extra=env)
    finally:
        try:
            idx.unlink()
        except OSError:
            pass
    return _out(["commit-tree", tree, "-p", sha, "-m", f"batch: shell version stamps as on main (v{ver})"], app, env_extra=_IDENT)


def _sync_gate_ast_info(src_bytes: bytes) -> tuple[dict[str, tuple[int, int, list[tuple[str, str, str]], list[tuple[int, int, tuple[str, str, str], str]]]], bool]:
    """Parse top-level RELEASE_GATES / SEED_RELEASE_GATES assignments from build/sync_app.py bytes.
    Returns ({name: (val_start_byte, val_end_byte, tuples, elt_spans)}, ok)."""
    try:
        src_text = src_bytes.decode("utf-8")
        tree = ast.parse(src_text)
    except (UnicodeDecodeError, SyntaxError):
        return {}, False
    lines = src_bytes.splitlines(keepends=True)
    line_starts = [0]
    for ln in lines:
        line_starts.append(line_starts[-1] + len(ln))

    def byte_pos(lineno: int, col_off: int) -> int:
        return line_starts[lineno - 1] + col_off

    info: dict[str, tuple[int, int, list[tuple[str, str, str]], list[tuple[int, int, tuple[str, str, str], str]]]] = {}
    for node in tree.body:
        val_node = None
        names: list[str] = []
        if isinstance(node, ast.Assign):
            names = [t.id for t in node.targets if isinstance(t, ast.Name)]
            val_node = node.value
        elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
            names = [node.target.id]
            val_node = node.value
        if val_node is None:
            continue
        matched = [n for n in names if n in SYNC_GATE_TARGETS]
        if not matched:
            continue
        if len(matched) != 1 or len(names) != 1 or not isinstance(val_node, (ast.List, ast.Tuple)):
            return {}, False
        name = matched[0]
        if name in info or val_node.lineno is None or val_node.end_lineno is None or val_node.end_col_offset is None:
            return {}, False
        tuples: list[tuple[str, str, str]] = []
        elt_spans: list[tuple[int, int, tuple[str, str, str], str]] = []
        for elt in val_node.elts:
            if not isinstance(elt, ast.Tuple) or len(elt.elts) != 3:
                return {}, False
            vals: list[str] = []
            for c in elt.elts:
                if not isinstance(c, ast.Constant) or not isinstance(c.value, str):
                    return {}, False
                vals.append(c.value)
            t3 = (vals[0], vals[1], vals[2])
            if elt.lineno is None or elt.end_lineno is None or elt.end_col_offset is None:
                return {}, False
            comment = ""
            if elt.lineno == elt.end_lineno:
                ln_bytes = lines[elt.end_lineno - 1].rstrip(b"\r\n")
                tail = ln_bytes[elt.end_col_offset:].decode("utf-8", errors="replace").lstrip(" \t,")
                if tail.startswith("#"):
                    comment = tail
            tuples.append(t3)
            elt_spans.append((byte_pos(elt.lineno, elt.col_offset), byte_pos(elt.end_lineno, elt.end_col_offset), t3, comment))
        info[name] = (
            byte_pos(val_node.lineno, val_node.col_offset),
            byte_pos(val_node.end_lineno, val_node.end_col_offset),
            tuples,
            elt_spans,
        )
    return info, bool(info)


def _mask_sync_gate_spans(src_bytes: bytes, info: dict) -> bytes:
    """Replace each gate-list literal span with a fixed marker so edits outside the gate lists are detected."""
    spans = sorted(((v[0], v[1], name) for name, v in info.items()), reverse=True)
    out = src_bytes
    for st, en, name in spans:
        out = out[:st] + f"__GATE_SPAN_{name}__".encode("ascii") + out[en:]
    return out


def _prepare_site_sync_gates_merge(cwd: Path, sha: str) -> tuple[str, bytes | None, str]:
    """Deterministically union-merge RELEASE_GATES / SEED_RELEASE_GATES tuple changes in build/sync_app.py when
    both batch HEAD and `sha` edited build/sync_app.py and `sha` touched ONLY those tuple lists."""
    mbase = _out(["merge-base", "HEAD", sha], cwd, check=False)
    if not mbase:
        return "none", None, ""
    watched = (SYNC_APP_FILE,)
    base_oids = _tree_oids(cwd, mbase, watched)
    head_oids = _tree_oids(cwd, "HEAD", watched)
    sha_oids = _tree_oids(cwd, sha, watched)
    if head_oids.get(SYNC_APP_FILE) == base_oids.get(SYNC_APP_FILE) or sha_oids.get(SYNC_APP_FILE) == base_oids.get(SYNC_APP_FILE):
        return "none", None, ""
    base_raw = (_blob(cwd, f"{mbase}:{SYNC_APP_FILE}") or b"").replace(b"\r\n", b"\n")
    head_raw = (_blob(cwd, f"HEAD:{SYNC_APP_FILE}") or b"").replace(b"\r\n", b"\n")
    sha_raw = (_blob(cwd, f"{sha}:{SYNC_APP_FILE}") or b"").replace(b"\r\n", b"\n")
    if not (base_raw and head_raw and sha_raw):
        return "none", None, ""
    base_info, ok_b = _sync_gate_ast_info(base_raw)
    head_info, ok_h = _sync_gate_ast_info(head_raw)
    sha_info, ok_s = _sync_gate_ast_info(sha_raw)
    if not (ok_b and ok_h and ok_s) or set(base_info.keys()) != set(sha_info.keys()):
        return "none", None, ""
    if _mask_sync_gate_spans(base_raw, base_info) != _mask_sync_gate_spans(sha_raw, sha_info):
        return "none", None, ""
    if not set(base_info.keys()) <= set(head_info.keys()):
        return "none", None, ""

    merged_bytes = head_raw
    added_total = 0
    removed_total = 0
    expected_final: dict[str, list[tuple[str, str, str]]] = {}
    # Apply splices from bottom of file upward so byte offsets for earlier targets stay valid.
    for name in sorted(base_info.keys(), key=lambda n: head_info[n][0], reverse=True):
        base_tuples = base_info[name][2]
        head_start, head_end, head_tuples, head_elts = head_info[name]
        sha_tuples = sha_info[name][2]
        sha_comments = {t3: cmt for _s, _e, t3, cmt in sha_info[name][3] if cmt}
        base_set, sha_set, head_set = set(base_tuples), set(sha_tuples), set(head_tuples)
        removed_set = base_set - sha_set
        added_list = [t for t in sha_tuples if t not in base_set and t not in head_set]
        expected_final[name] = [t for t in head_tuples if t not in removed_set] + added_list
        if not removed_set and not added_list:
            continue
        span_bytes = merged_bytes[head_start:head_end]
        lines = span_bytes.splitlines(keepends=True)
        if not lines or len(lines) < 2:
            return "none", None, ""
        # Remove single-line tuples deleted by `sha`.
        if removed_set:
            rem_lines: set[int] = set()
            for es, ee, t3, _cmt in head_elts:
                if t3 not in removed_set:
                    continue
                rel_s, rel_e = es - head_start, ee - head_start
                if b"\n" in span_bytes[rel_s:rel_e]:
                    return "none", None, ""
                idx = span_bytes[:rel_s].count(b"\n")
                if idx <= 0 or idx >= len(lines) - 1:
                    return "none", None, ""
                rem_lines.add(idx)
            lines = [ln for idx, ln in enumerate(lines) if idx not in rem_lines]
            removed_total += len(rem_lines)
        # Append newly added tuples right before the closing bracket line.
        if added_list:
            closing_ln = lines[-1]
            # Ensure the preceding element line ends with a comma before appending.
            if len(lines) >= 2:
                for p_idx in range(len(lines) - 2, 0, -1):
                    stripped = lines[p_idx].rstrip(b"\r\n")
                    code_part = stripped.split(b"#", 1)[0].rstrip()
                    if not code_part:
                        continue
                    if not code_part.endswith(b","):
                        lines[p_idx] = code_part + b"," + stripped[len(code_part):] + b"\n"
                    break
            insert_lines: list[bytes] = []
            for repo_k, rel_k, interp_k in added_list:
                cmt = sha_comments.get((repo_k, rel_k, interp_k), "")
                suffix = f"  {cmt}" if cmt else ""
                insert_lines.append(
                    f"    ({json.dumps(repo_k)}, {json.dumps(rel_k)}, {json.dumps(interp_k)}),{suffix}\n".encode("utf-8")
                )
            lines = [*lines[:-1], *insert_lines, closing_ln]
            added_total += len(added_list)
        merged_bytes = merged_bytes[:head_start] + b"".join(lines) + merged_bytes[head_end:]

    chk_info, ok_chk = _sync_gate_ast_info(merged_bytes)
    if not ok_chk:
        return "none", None, ""
    for name, want_list in expected_final.items():
        if name not in chk_info or chk_info[name][2] != want_list:
            return "none", None, ""
    return "merge", merged_bytes, f"auto-merged {SYNC_APP_FILE} gate list (+{added_total} added, -{removed_total} removed)"


def _normalised_site_commit(cwd: Path, sha: str, *, carry_head_paths: tuple[str, ...] = ()) -> tuple[str, bool]:
    """A commit on top of `sha` whose generated files (app/, deployed_shell.js) and optionally auto-merged paths
    equal the batch's: sync_app.py rewrites them for the batch anyway. Returns (commit, did the branch carry its own app/ changes?)."""
    idx, env = _temp_index_env(cwd)
    try:
        _run(["read-tree", sha], cwd, env_extra=env)
        _run(["rm", "-r", "-q", "-f", "--cached", "--ignore-unmatch", "--", SITE_GENERATED_DIR, SITE_GENERATED_FILE], cwd,
             env_extra=env)
        if _run(["rev-parse", "-q", "--verify", f"HEAD:{SITE_GENERATED_DIR}"], cwd, check=False).returncode == 0:
            _run(["read-tree", f"--prefix={SITE_GENERATED_DIR}/", f"HEAD:{SITE_GENERATED_DIR}"], cwd, env_extra=env)
        ls = _out(["ls-tree", "HEAD", "--", SITE_GENERATED_FILE], cwd)
        if ls:
            mode, _typ, blob = ls.split()[:3]
            _run(["update-index", "--add", "--cacheinfo", f"{mode},{blob},{SITE_GENERATED_FILE}"], cwd, env_extra=env)
        if carry_head_paths:
            head_oids = _tree_oids(cwd, "HEAD", carry_head_paths)
            sha_oids = _tree_oids(cwd, sha, carry_head_paths)
            removals = [f for f in carry_head_paths if f not in head_oids and f in sha_oids]
            if removals:
                _run(["rm", "-f", "-q", "--cached", "--ignore-unmatch", "--", *removals], cwd, env_extra=env)
            for f in carry_head_paths:
                if f in head_oids and head_oids[f] != sha_oids.get(f):
                    _run(["update-index", "--add", "--cacheinfo", f"{head_oids[f][0]},{head_oids[f][1]},{f}"], cwd, env_extra=env)
        tree = _out(["write-tree"], cwd, env_extra=env)
    finally:
        try:
            idx.unlink()
        except OSError:
            pass
    if tree == _out(["rev-parse", f"{sha}^{{tree}}"], cwd):
        return sha, False
    base = _out(["merge-base", "HEAD", sha], cwd, check=False)
    own_app = bool(base) and (_out(["rev-parse", "-q", "--verify", f"{base}:{SITE_GENERATED_DIR}"], cwd, check=False)
                              != _out(["rev-parse", "-q", "--verify", f"{sha}:{SITE_GENERATED_DIR}"], cwd, check=False))
    commit = _out(["commit-tree", tree, "-p", sha, "-m", "batch: generated files (app/, deployed_shell.js) as in the batch"],
                  cwd, env_extra=_IDENT)
    return commit, own_app


def _read_min_sync_shell_pair(cwd: Path, app: Path, site_rev: str = "HEAD",
                                app_rev: str = "HEAD") -> tuple[str, str] | None:
    """Return (d1_store_ver, server_ver), or None when neither repo carries the MIN_SYNC_SHELL_VER files."""
    d1_b = _blob(cwd, f"{site_rev}:{D1_STORE_FILE}")
    srv_b = _blob(app, f"{app_rev}:{APP_SERVER_FILE}")
    if d1_b is None and srv_b is None:
        return None
    m_d1 = _RE_D1_MIN_SHELL.search(d1_b.decode("utf-8", errors="replace")) if d1_b is not None else None
    m_srv = _RE_SRV_MIN_SHELL.search(srv_b.decode("utf-8", errors="replace")) if srv_b is not None else None
    return (m_d1.group(2).strip() if m_d1 else "", m_srv.group(2).strip() if m_srv else "")


def _validate_min_sync_shell_pair(d1_ver: str, srv_ver: str, sw_ver: str) -> tuple[bool, str, int]:
    """Validate d1_store.js == server.py MIN_SYNC_SHELL_VER and return (ok, error_msg, lag)."""
    if not sw_ver or not _RE_VERSION.match(sw_ver):
        return False, f"invalid sw.js shell version {sw_ver!r} for MIN_SYNC_SHELL_VER check", 0
    if not d1_ver or not _RE_VERSION.match(d1_ver):
        return False, f"missing or invalid MIN_SYNC_SHELL_VER={d1_ver!r} in {D1_STORE_FILE}", 0
    if not srv_ver or not _RE_VERSION.match(srv_ver):
        return False, f"missing or invalid MIN_SYNC_SHELL_VER={srv_ver!r} in {APP_SERVER_FILE}", 0
    if d1_ver != srv_ver:
        return False, f"MIN_SYNC_SHELL_VER parity mismatch: d1_store.js={d1_ver} vs server.py={srv_ver}", 0
    # Any line below the shell is fine (19.6.520 under 19.7.0 since levels, owner 2026-12-06); above it never is.
    if _vt(d1_ver) > _vt(sw_ver):
        return False, f"MIN_SYNC_SHELL_VER={d1_ver} exceeds sw.js={sw_ver}", 0
    seq, _complete = SV.release_sequence(d1_ver, sw_ver, None)   # patch numbers only: the window reads the history
    return True, "", len(seq)


def _ensure_min_sync_shell_window(cwd: Path, app: Path, eff_ver: str, notes: list[str],
                                  kept_out: list[str] | None = None) -> str:
    """Keep MIN_SYNC_SHELL_VER in lockstep across d1_store.js and server.py. Its lag is counted in shipped releases
    (the shell versions on origin/main, SV.min_shell_window), so it crosses a MINOR or MAJOR boundary like any other
    release: past MAX_MIN_SHELL_LAG it moves to the version shipped MIN_SHELL_TARGET_LAG releases before eff_ver. On one
    MAJOR.MINOR line with the history unread this is the old rule (patch - 10 when patch lag > 15). When the releases
    across a boundary cannot be counted the floor is kept and a note says so: never a reason to stop a release.
    `kept_out` gets "<floor>@<eff_ver>" then, which the leader hands to sync_app.py (MIN_SHELL_KEPT_ENV) so its own
    count of the same window notes it instead of stopping the release."""
    pair = _read_min_sync_shell_pair(cwd, app)
    if pair is None:
        return ""
    d1_ver, srv_ver = pair
    ok, why, _lag = _validate_min_sync_shell_pair(d1_ver, srv_ver, eff_ver)
    if not ok:
        raise BatchError(why)
    win = SV.min_shell_window(d1_ver, eff_ver, lambda: SV.shipped_versions(cwd, f"{RL.REMOTE}/main"),
                              max_lag=MAX_MIN_SHELL_LAG, target_lag=MIN_SHELL_TARGET_LAG)
    if win.get("note"):
        notes.append(f"MIN_SYNC_SHELL_VER kept at {d1_ver}: {win['note']}")
        if kept_out is not None:
            kept_out.append(f"{d1_ver}@{eff_ver}")
    if not win.get("advance"):
        return d1_ver
    lag, new_ver = win["lag"], win["advance"]
    if _vt(new_ver) <= _vt(d1_ver):
        raise BatchError(f"cannot advance MIN_SYNC_SHELL_VER from {d1_ver} toward v{eff_ver} (target {new_ver})")

    d1_raw = (_blob(cwd, f"HEAD:{D1_STORE_FILE}") or b"").decode("utf-8").replace("\r\n", "\n")
    srv_raw = (_blob(app, f"HEAD:{APP_SERVER_FILE}") or b"").decode("utf-8").replace("\r\n", "\n")
    d1_new, n_d1 = _RE_D1_MIN_SHELL.subn(lambda m: f"{m.group(1)}{new_ver}{m.group(3)}", d1_raw, count=1)
    srv_new, n_srv = _RE_SRV_MIN_SHELL.subn(lambda m: f"{m.group(1)}{new_ver}{m.group(3)}", srv_raw, count=1)
    if n_d1 != 1 or n_srv != 1:
        raise BatchError(f"could not update MIN_SYNC_SHELL_VER in {D1_STORE_FILE}/{APP_SERVER_FILE}")

    (app / APP_SERVER_FILE).write_bytes(srv_new.encode("utf-8"))
    _run(["-c", "core.autocrlf=false", "add", "--", APP_SERVER_FILE], app)
    _run(["commit", "-q", "-m", f"Advance MIN_SYNC_SHELL_VER to {new_ver} (parity with isabi d1_store.js)"],
         app, env_extra=_ident_env(app))

    (cwd / D1_STORE_FILE).write_bytes(d1_new.encode("utf-8"))
    _run(["-c", "core.autocrlf=false", "add", "--", D1_STORE_FILE], cwd)
    _run(["commit", "-q", "-m",
          f"Advance MIN_SYNC_SHELL_VER to {new_ver} (rolling window: sw.js {eff_ver}, max lag {MAX_MIN_SHELL_LAG})"],
         cwd, env_extra=_ident_env(cwd))

    chk = _read_min_sync_shell_pair(cwd, app)
    if chk != (new_ver, new_ver):
        raise BatchError(f"MIN_SYNC_SHELL_VER advance verification failed: got {chk!r}, expected {(new_ver, new_ver)!r}")
    notes.append(
        f"advanced MIN_SYNC_SHELL_VER {d1_ver} -> {new_ver} in {D1_STORE_FILE} and {APP_SERVER_FILE} "
        f"(lag was {lag} behind v{eff_ver}, max {MAX_MIN_SHELL_LAG}; counted in {win.get('how') or 'releases'})"
    )
    return new_ver


def _merge_entry(cwd: Path, app: Path, entry: dict, base_ver: str, notes: list[str],
                 fetched_branches: set[tuple[str, str]] | None = None,
                 target_ver: str = "") -> tuple[bool, str, list[str], bool]:
    """Merge one entry's branches into the batch branches. All or nothing across the two repos. Returns (merged
    cleanly?, why not, which parts brought new commits: "app" / "site", is every part already on origin/main?).
    A part that is in the batch already but NOT on main came in with a change ahead of it that was built on top of
    it: it is part of this batch like any other, never "already released"."""
    before = {str(app): (app, _head(app)), str(cwd): (cwd, _head(cwd))}
    brought: list[str] = []
    all_on_main = True

    def undo() -> None:
        for repo, sha in before.values():
            _run(["merge", "--abort"], repo, check=False)
            _run(["reset", "--hard", "-q", sha], repo)

    for kind, repo, label in (("app", app, "isabi-app"), ("site", cwd, "isabi")):
        part = entry.get(kind) or {}
        sha = part.get("sha")
        if not sha:
            continue
        branch = part.get("branch", "")
        fetch_key = (str(repo), branch)
        if fetched_branches is None or fetch_key not in fetched_branches or not _known_commit(repo, sha):
            _run(["fetch", "--no-tags", "--quiet", RL.REMOTE, f"+refs/heads/{branch}:refs/remotes/{RL.REMOTE}/{branch}"], repo,
                 check=False, timeout=180)
            if fetched_branches is not None:
                fetched_branches.add(fetch_key)
        if not _known_commit(repo, sha):
            undo()
            return False, f"{label} {branch} no longer has {sha[:7]} on {RL.REMOTE} (rewritten or deleted since it joined)", [], False
        if RL._in(repo, sha, f"{RL.REMOTE}/main"):
            continue
        all_on_main = False
        if RL._in(repo, sha, "HEAD"):
            continue
        i18n_mode, merged_i18n, i18n_msg = "none", None, ""
        sync_mode, merged_sync, sync_msg = "none", None, ""
        if kind == "app":
            i18n_mode, merged_i18n, i18n_msg = _prepare_app_i18n_merge(app, sha)
            if i18n_mode == "conflict":
                undo()
                return False, f"does not merge cleanly with main plus the changes ahead of it in the batch ({label}: {i18n_msg})", [], False
            commit = _normalised_app_commit(app, sha, base_ver,
                                            carry_head_paths=(I18N_DICT_FILE, I18N_OUT_FILE) if i18n_mode == "merge" else ())
        else:
            sync_mode, merged_sync, sync_msg = _prepare_site_sync_gates_merge(cwd, sha)
            commit, own_app = _normalised_site_commit(
                cwd, sha, carry_head_paths=(SYNC_APP_FILE,) if sync_mode == "merge" else ()
            )
            if own_app:
                notes.append(f"{entry['id']}: isabi {branch} also changed app/; ignored (app/ is rebuilt from isabi-app by sync_app.py)")
        msg = f"batch: {str(entry.get('summary', ''))[:140]} ({entry.get('holder', '?')}; {branch} {sha[:7]})"
        r = _run(["merge", "-X", "histogram", "--no-ff", "--no-edit", "-q", "-m", msg, commit], repo, check=False, env_extra=_ident_env(repo))
        if r.returncode != 0:
            files = [f for f in _out(["diff", "--name-only", "--diff-filter=U"], repo, check=False).splitlines() if f.strip()]
            detail = (", ".join(files[:6]) + (", ..." if len(files) > 6 else "")) if files else \
                (r.stderr or r.stdout).decode("utf-8", errors="replace").strip()[:200]
            undo()
            return False, f"does not merge cleanly with main plus the changes ahead of it in the batch ({label}: {detail})", [], False
        if kind == "site" and sync_mode == "merge" and merged_sync is not None:
            (cwd / SYNC_APP_FILE).write_bytes(merged_sync)
            _run(["-c", "core.autocrlf=false", "add", "--", SYNC_APP_FILE], cwd)
            _run(["commit", "--amend", "--no-edit", "-q"], cwd, env_extra=_ident_env(cwd))
            notes.append(f"{entry['id']}: {sync_msg}")
        if kind == "app":
            comp_env = dict(os.environ)
            comp_env["PYTHONDONTWRITEBYTECODE"] = "1"
            if i18n_mode == "merge" and merged_i18n is not None:
                (app / I18N_DICT_FILE).write_bytes((json.dumps(merged_i18n, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
                try:
                    cr = subprocess.run([sys.executable, str(app / I18N_COMPILER_FILE)], cwd=str(app),
                                        capture_output=True, text=True, encoding="utf-8", errors="replace",
                                        timeout=60, env=comp_env, stdin=subprocess.DEVNULL)
                except (OSError, subprocess.TimeoutExpired) as exc:
                    undo()
                    return False, (f"does not merge cleanly with main plus the changes ahead of it in the batch "
                                   f"({label}: {I18N_COMPILER_FILE} did not finish ({type(exc).__name__}))"), [], False
                if cr.returncode != 0:
                    cerr = (cr.stderr or cr.stdout).strip()[:200]
                    undo()
                    return False, (f"does not merge cleanly with main plus the changes ahead of it in the batch "
                                   f"({label}: {I18N_COMPILER_FILE} failed: {cerr})"), [], False
                _run(["-c", "core.autocrlf=false", "add", "--", I18N_DICT_FILE, I18N_OUT_FILE], app)
                _run(["commit", "--amend", "--no-edit", "-q"], app, env_extra=_ident_env(app))
                notes.append(f"{entry['id']}: {i18n_msg}")
            if (app / I18N_AUDIT_FILE).is_file():
                try:
                    ar = subprocess.run([sys.executable, str(app / I18N_AUDIT_FILE)], cwd=str(app),
                                        capture_output=True, text=True, encoding="utf-8", errors="replace",
                                        timeout=120, env=comp_env, stdin=subprocess.DEVNULL)
                except (OSError, subprocess.TimeoutExpired) as exc:
                    undo()
                    return False, (f"does not merge cleanly with main plus the changes ahead of it in the batch "
                                   f"({label}: {I18N_AUDIT_FILE} did not finish ({type(exc).__name__}))"), [], False
                if ar.returncode != 0:
                    aerr = (ar.stderr or ar.stdout).strip()[:200]
                    undo()
                    return False, (f"does not merge cleanly with main plus the changes ahead of it in the batch "
                                   f"({label}: {I18N_AUDIT_FILE} failed: {aerr})"), [], False
        brought.append(kind)
    if brought:
        pair = _read_min_sync_shell_pair(cwd, app)
        if pair is not None:
            ok_ms, why_ms, _ = _validate_min_sync_shell_pair(pair[0], pair[1], target_ver or base_ver)
            if not ok_ms:
                undo()
                return False, f"does not merge cleanly with main plus the changes ahead of it in the batch ({why_ms})", [], False
    return True, "", brought, all_on_main


def _product_label(data: bytes, previous: str, ver: str) -> bytes:
    """Advance the visible release only at final stamping, never during branch normalization."""
    if b'data-product-build=' not in data:
        return data  # checkout predating product versions
    matches = list(RS.PRODUCT_STAMP.finditer(data))
    if len(matches) != 1 or data.count(b'data-product-build=') != 1:
        raise BatchError("expected one product label in index.html")
    bound, product = (s.decode("ascii") for s in matches[0].groups())
    if bound != "initial":
        if bound != previous or _vt(ver) <= _vt(previous):
            raise BatchError(f"product v{product} belongs to build {bound}, cannot stamp {previous} -> {ver}")
        product = SV.bump(product, SV.kind_between(previous, ver))
    label = f'data-product-build="{ver}">v{product}'
    return RS.PRODUCT_STAMP.sub(label.encode("ascii"), data)


def _bump(app: Path, ver: str, count: int) -> None:
    previous = shell_ver_of((app / "sw.js").read_bytes())
    changed = []
    # Validate the product binding before writing any build stamps.
    for f in sorted(APP_STAMP_FILES, key=lambda name: name != "index.html"):
        p = app / f
        if not p.is_file():
            continue
        data = p.read_bytes()
        new = restamp(data, ver)
        if f == "index.html":
            new = _product_label(new, previous, ver)
        if new != data:
            p.write_bytes(new)
            changed.append(f)
    if not changed or shell_ver_of((app / "sw.js").read_bytes()) != ver:
        raise BatchError(f"could not stamp shell v{ver} in {app} (sw.js, index.html, manifest.json)")
    _run(["add", "--", *changed], app)
    _run(["commit", "-q", "-m", f"v{ver}: shell version (batch of {count})"], app, env_extra=_ident_env(app))


_ORIG_MERGE_ENTRY = _merge_entry
_ORIG_BUMP = _bump
_ORIG_ENSURE_MIN_SHELL = _ensure_min_sync_shell_window


def _can_wsl_merge(cwd: Path, app: Path | None) -> bool:
    if app is None or sys.platform != "win32" or os.environ.get("THEO_WSL_INNER") == "1":
        return False
    if (_merge_entry is not _ORIG_MERGE_ENTRY
            or _bump is not _ORIG_BUMP
            or _ensure_min_sync_shell_window is not _ORIG_ENSURE_MIN_SHELL):
        return False
    mode = (os.environ.get("THEO_WSL_FAST") or "").strip().lower()
    if mode in ("0", "false", "off", "no"):
        return False
    if mode == "require":
        return True
    return WF.wsl_fast_enabled()


def _resolve_wsl_repo_spec(repo: Path) -> dict | None:
    try:
        raw_common = _out(["rev-parse", "--git-common-dir"], repo)
    except BatchError:
        return None
    common_git = Path(raw_common)
    if not common_git.is_absolute():
        common_git = (repo / common_git).resolve()
    else:
        common_git = common_git.resolve()
    objs_dir = common_git / "objects"
    if not objs_dir.is_dir():
        return None
    wsl_objects = WF.win_to_wsl_path(objs_dir)
    if not wsl_objects:
        return None
    extra_alternates: list[str] = []
    alt_file = objs_dir / "info" / "alternates"
    if alt_file.is_file():
        try:
            lines = alt_file.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            return None
        for ln in lines:
            s = ln.strip()
            if not s or s.startswith("#"):
                continue
            p = Path(s)
            p = p.resolve() if p.is_absolute() else (objs_dir / p).resolve()
            wp = WF.win_to_wsl_path(p)
            if not wp:
                return None
            extra_alternates.append(wp)
    ident = _ident_env(repo)
    author_name = (os.environ.get("GIT_AUTHOR_NAME") or os.environ.get("GIT_COMMITTER_NAME")
                   or ident.get("GIT_AUTHOR_NAME") or _out(["config", "user.name"], repo, check=False)
                   or _IDENT["GIT_AUTHOR_NAME"])
    author_email = (os.environ.get("GIT_AUTHOR_EMAIL") or os.environ.get("GIT_COMMITTER_EMAIL")
                    or ident.get("GIT_AUTHOR_EMAIL") or _out(["config", "user.email"], repo, check=False)
                    or _IDENT["GIT_AUTHOR_EMAIL"])
    return {
        "wsl_objects": wsl_objects,
        "extra_alternates": extra_alternates,
        "author_name": author_name,
        "author_email": author_email,
    }


def _wsl_prepare_solo_merges(cwd: Path, app: Path, entries: list[dict], *, ver: str = "",
                             preflight_finalize: bool = False, fallback_base_ver: str = "") -> dict | None:
    """Delegate solo entry merge/normalise/i18n/stamp steps into THEO-Linux /tmp, returning unpacked SHAs."""
    if not entries or not _can_wsl_merge(cwd, app):
        return None
    site_spec = _resolve_wsl_repo_spec(cwd)
    app_spec = _resolve_wsl_repo_spec(app)
    if not site_spec or not app_spec:
        return None
    repos = {"site": cwd, "app": app}
    specs = {"site": site_spec, "app": app_spec}
    for kind, repo in repos.items():
        missing_branches: list[str] = []
        for e in entries:
            part = e.get(kind) or {}
            sha = str(part.get("sha") or "")
            branch = str(part.get("branch") or "")
            if sha and branch and not _known_commit(repo, sha):
                missing_branches.append(branch)
        if missing_branches:
            _fetch_branches(repo, missing_branches)
        try:
            main_sha = _out(["rev-parse", f"{RL.REMOTE}/main"], repo)
        except BatchError:
            return None
        known_shas = [main_sha]
        branch_tips: dict[str, str] = {}
        for e in entries:
            part = e.get(kind) or {}
            sha = str(part.get("sha") or "")
            branch = str(part.get("branch") or "")
            if sha and _known_commit(repo, sha):
                known_shas.append(sha)
                if branch:
                    branch_tips[branch] = sha
        specs[kind]["main_sha"] = main_sha
        specs[kind]["known_shas"] = list(dict.fromkeys(known_shas))
        specs[kind]["branch_tips"] = branch_tips

    payload = {
        "remote": RL.REMOTE,
        "ver": ver,
        "preflight_finalize": bool(preflight_finalize),
        "fallback_base_ver": fallback_base_ver,
        "site": specs["site"],
        "app": specs["app"],
        "entries": entries,
    }
    if preflight_finalize:
        # The shipped shell versions, read here: the worker's MIN_SYNC_SHELL_VER window then counts exactly what
        # sync_app.py on this side counts (a history walk through /mnt/c could time out where this one does not).
        payload["shipped"] = SV.shipped_versions(cwd, f"{RL.REMOTE}/main")
    res = WF.run_python_json_in_wsl(__file__, "--wsl-merge-worker", payload, timeout_s=300)
    if not isinstance(res, dict):
        return None
    if res.get("abort_batch_error"):
        return res
    results = res.get("results")
    if not isinstance(results, list) or len(results) != len(entries):
        return None
    for repo, pack_b64 in ((cwd, res.get("site_pack_b64")), (app, res.get("app_pack_b64"))):
        if pack_b64:
            try:
                pack_bytes = base64.b64decode(pack_b64)
            except (ValueError, TypeError):
                return None
            if pack_bytes:
                r = _run(["unpack-objects", "-q"], repo, data=pack_bytes, check=False, timeout=180)
                if r.returncode != 0:
                    return None
    for r_item in results:
        if not isinstance(r_item, dict):
            return None
        if r_item.get("ok"):
            s_sha = str(r_item.get("site_sha") or "")
            a_sha = str(r_item.get("app_sha") or "")
            if not (s_sha and a_sha and _known_commit(cwd, s_sha) and _known_commit(app, a_sha)):
                return None
    return res


def _init_wsl_repo(repo_dir: Path, spec: dict, remote_name: str) -> None:
    repo_dir.mkdir(parents=True, exist_ok=True)
    _run(["init", "-q"], repo_dir)
    _run(["config", "core.autocrlf", "false"], repo_dir)
    _run(["config", "core.filemode", "false"], repo_dir)
    _run(["config", "user.name", str(spec.get("author_name") or _IDENT["GIT_AUTHOR_NAME"])], repo_dir)
    _run(["config", "user.email", str(spec.get("author_email") or _IDENT["GIT_AUTHOR_EMAIL"])], repo_dir)
    _run(["remote", "add", remote_name, "/nonexistent-wsl-offline"], repo_dir)
    alt_lines = [str(spec["wsl_objects"])] + [str(x) for x in (spec.get("extra_alternates") or []) if x]
    alt_path = repo_dir / ".git" / "objects" / "info" / "alternates"
    alt_path.parent.mkdir(parents=True, exist_ok=True)
    alt_path.write_text("\n".join(alt_lines) + "\n", encoding="utf-8")
    main_sha = str(spec["main_sha"])
    _run(["update-ref", f"refs/remotes/{remote_name}/main", main_sha], repo_dir)
    for branch, sha in (spec.get("branch_tips") or {}).items():
        clean_b = str(branch).removeprefix(f"{remote_name}/").removeprefix("refs/heads/")
        if clean_b and sha:
            _run(["update-ref", f"refs/remotes/{remote_name}/{clean_b}", str(sha)], repo_dir)
    _run(["checkout", "-q", "--detach", main_sha], repo_dir)


def _wsl_merge_worker_main(in_path_str: str, out_path_str: str) -> int:
    """Run solo entry merges inside THEO-Linux /tmp using read-only alternates to Windows objects."""
    in_path = Path(in_path_str)
    out_path = Path(out_path_str)
    payload = json.loads(in_path.read_text(encoding="utf-8"))
    remote_name = str(payload.get("remote") or "origin")
    RL.REMOTE = remote_name
    ver = str(payload.get("ver") or "")
    preflight_finalize = bool(payload.get("preflight_finalize"))
    fallback_base_ver = str(payload.get("fallback_base_ver") or "")
    site_spec = payload["site"]
    app_spec = payload["app"]
    entries = list(payload.get("entries") or [])
    if "shipped" in payload:   # read on the Windows side (see _wsl_prepare_solo_merges)
        shipped = [str(v) for v in (payload.get("shipped") or []) if SV.valid(str(v))] or None
        SV.shipped_versions = lambda *_a, **_k: list(shipped) if shipped else None

    work_dir = in_path.parent / "work"
    wt_site = work_dir / "isabi"
    wt_app = work_dir / "isabi-app"
    _init_wsl_repo(wt_site, site_spec, remote_name)
    _init_wsl_repo(wt_app, app_spec, remote_name)

    fetched_branches: set[tuple[str, str]] = set()
    for wt, spec in ((wt_site, site_spec), (wt_app, app_spec)):
        known_set = set(spec.get("known_shas") or ())
        kind = "site" if wt == wt_site else "app"
        for e in entries:
            part = e.get(kind) or {}
            sha = str(part.get("sha") or "")
            branch = str(part.get("branch") or "")
            if sha and branch and sha in known_set:
                fetched_branches.add((str(wt), branch))

    base_ver = shell_ver_of(_blob(wt_app, "HEAD:sw.js")) or fallback_base_ver
    if preflight_finalize and not base_ver:
        out_path.write_text(
            json.dumps({"abort_batch_error": "cannot read the shell version of isabi-app origin/main (sw.js)"}, ensure_ascii=False),
            encoding="utf-8",
        )
        return 0

    results: list[dict] = []
    for idx, entry in enumerate(entries):
        if idx > 0:
            for wt, msha in ((wt_site, str(site_spec["main_sha"])), (wt_app, str(app_spec["main_sha"]))):
                _run(["merge", "--abort"], wt, check=False)
                _run(["reset", "--hard", "-q", msha], wt)
                _run(["clean", "-fdq"], wt)
        notes: list[str] = []
        has_app = bool((entry.get("app") or {}).get("sha"))
        target_ver = (ver if has_app else base_ver) if preflight_finalize else ""
        ok, why, brought, all_on_main = _merge_entry(
            wt_site, wt_app, entry, base_ver, notes,
            fetched_branches=fetched_branches, target_ver=target_ver,
        )
        shell = ""
        kept: list[str] = []
        if ok and preflight_finalize:
            if has_app or "app" in brought:
                _bump(wt_app, ver, 1)
                shell = ver
            _ensure_min_sync_shell_window(wt_site, wt_app, shell or base_ver, notes, kept_out=kept)
        results.append({
            "id": str(entry.get("id") or ""),
            "ok": bool(ok),
            "why": str(why or ""),
            "brought": list(brought),
            "all_on_main": bool(all_on_main),
            "shell": shell,
            "minShellKept": kept[-1] if kept else "",
            "notes": notes,
            "site_sha": _head(wt_site) if ok else "",
            "app_sha": _head(wt_app) if ok else "",
        })

    packs: dict[str, str] = {}
    for kind, wt, spec in (("site", wt_site, site_spec), ("app", wt_app, app_spec)):
        known_list = [str(s) for s in (spec.get("known_shas") or []) if s]
        known_set = set(known_list)
        new_heads = list(dict.fromkeys(
            r[f"{kind}_sha"] for r in results if r["ok"] and r[f"{kind}_sha"] and r[f"{kind}_sha"] not in known_set
        ))
        pack_b64 = ""
        if new_heads:
            rev_stdin = ("\n".join([*new_heads, *(f"^{s}" for s in known_list)]) + "\n").encode("ascii")
            objs = _run(["rev-list", "--objects", "--stdin"], wt, data=rev_stdin).stdout
            if objs.strip():
                pack_bytes = _run(["pack-objects", "-q", "--stdout"], wt, data=objs).stdout
                if pack_bytes:
                    pack_b64 = base64.b64encode(pack_bytes).decode("ascii")
        packs[f"{kind}_pack_b64"] = pack_b64

    out_doc = {
        "main": {"app": str(app_spec["main_sha"]), "site": str(site_spec["main_sha"])},
        "base_ver": base_ver,
        "results": results,
        **packs,
    }
    out_path.write_text(json.dumps(out_doc, ensure_ascii=False), encoding="utf-8")
    return 0


def _batch_branch(lock: dict) -> str:
    return f"release/batch-{lock['lockId'][:8]}"


def _assemble(cwd: Path, app: Path, lock: dict, holder: str, cands: list[dict], ver: str, *,
              exclude: dict[str, tuple[dict, str]] | None = None,
              cap: int = 0, own_ids: set[str] | None = None, plan: dict | None = None) -> dict:
    """Check out the batch branch at origin/main in both worktrees and merge candidates in line order.
    When `cap > 0`, `cands` is the full eligible waiting pool and vacated slots from left-out or already-shipped
    candidates are progressively refilled up to `cap` (keeping any leader entry from `own_ids`, plus unreleased-commit
    riders above `cap`). `exclude` = {entry id: (entry, why)} already left out by the caller (drop).
    `plan` (_version_plan: floor and --version): the number is chosen once the merged changes are known, at the level
    the highest of them needs (_batch_change); `ver` is only the number entries are marked with while the batch forms.
    Without a plan (a batch file written by older tooling) `ver` is kept as it is."""
    if any(_supervised(e) for e in cands) and (len(cands) != 1 or not _has_ticket(cands[0])):
        raise BatchError("The supervised request needs a valid solo ticket. Reconcile before assembly.")
    branch = _batch_branch(lock)
    # app/ in isabi is sync_app.py output. Files it copied for an earlier or dropped batch are untracked, survive a
    # checkout or reset, and the deploy stages app/ from disk: clear them (ignored seed files are kept).
    _run(["clean", "-fdq", "--", SITE_GENERATED_DIR], cwd)
    for repo in (cwd, app):
        _fetch_main(repo)
        _run(["checkout", "-q", "--no-track", "-B", branch, f"{RL.REMOTE}/main"], repo)
    base_ver = shell_ver_of(_blob(app, "HEAD:sw.js"))
    if not base_ver:
        raise BatchError(f"cannot read the shell version of isabi-app origin/main ({app}/sw.js)")
    pool = list(cands)
    pos_map = {e["id"]: idx for idx, e in enumerate(pool)}
    own_set = set(own_ids or ())
    left: list[dict] = []
    notes: list[str] = []
    stamp = {"lockId": lock["lockId"], "holder": holder, "version": ver, "at": RL._iso(RL._now())}
    taken_iso = str(lock.get("acquiredAt") or stamp["at"])
    stamped: dict[str, dict] = {}
    withdrawn: set[str] = set()

    def ensure_stamped(e: dict) -> dict | None:
        eid = e["id"]
        if eid in stamped:
            return stamped[eid]
        if eid in withdrawn:
            return None
        prev_batch = e.get("batch") if isinstance(e.get("batch"), dict) else {}
        prev_taken = str(prev_batch.get("takenAt") or "") if prev_batch.get("lockId") == lock["lockId"] else ""
        entry_taken = prev_taken or (stamp["at"] if exclude else taken_iso)
        cur = _set_fields(cwd, eid, {"batch": dict(stamp, takenAt=entry_taken)}, only_if=lambda x: x.get("state") == "waiting")
        if cur and (_supervised(cur) or _supervised(e)) and cur.get("request") != e.get("request"):
            raise BatchError("Supervised release changed during assembly. Reconcile the queue.")
        if cur is None:
            withdrawn.add(eid)
            left.append({"id": eid, "holder": e.get("holder"), "summary": e.get("summary"),
                         "why": "it changed or was withdrawn while the batch was forming (still in line if it exists)"})
            return None
        stamped[eid] = cur
        return cur

    # Left out: id -> (entry, why). `exclude` = left out by the caller already (drop), not merged and not marked here.
    out: dict[str, tuple[dict, str]] = dict(exclude or {})
    given = set(out)
    shipped: set[str] = set()
    repos = {"app": app, "site": cwd}
    # Commits that must not ship: every part of every change that is left out, in this batch or in an earlier one
    # (its entry in the line still says left_out). (kind, commit) -> (entry id, summary, why it was left out).
    blocked: dict[tuple[str, str], tuple[str, str, str]] = {}

    def block(x: dict, why: str) -> None:
        for kind in repos:
            sha = (x.get(kind) or {}).get("sha")
            if sha:
                blocked.setdefault((kind, sha), (x["id"], str(x.get("summary") or ""), why))

    def in_batch_only(kind: str, sha: str, ref: str) -> bool:
        """Is this commit contained in `ref` without being on main (where it would be released already)?"""
        repo = repos[kind]
        return _known_commit(repo, sha) and not RL._in(repo, sha, f"{RL.REMOTE}/main") and RL._in(repo, sha, ref)

    def built_on(m: dict) -> tuple[str, str, str] | None:
        """The left-out change whose commits this change's branches contain, if any (m's branches were fetched by
        _merge_entry, so every ancestor of them is known here)."""
        for (kind, sha), who in blocked.items():
            msha = (m.get(kind) or {}).get("sha")
            if msha and who[0] != m["id"] and in_batch_only(kind, sha, msha):
                return who
        return None

    in_this_batch = {c["id"] for c in pool}
    for x in read_line(cwd):
        if x.get("state") == "left_out":
            block(x, str(x.get("note") or "left out of an earlier batch"))
        elif x.get("state") == "waiting" and _is_stale(x) and x["id"] not in in_this_batch:
            # Skipped because its session has gone quiet: it must not ship behind that session's back through a
            # change built on top of it either. Never a member of this batch: it was fresh when the batch formed,
            # and the hours its gates take must not turn a later drop into the loss of the whole batch.
            block(x, f"no sign of its session ({x.get('holder', '?')}) for {STALE_AFTER_MIN // 60} h")
    for x, why in out.values():
        block(x, why)
    fetched_branches: set[tuple[str, str]] = set()
    if len(pool) > 1:
        for kind, repo in repos.items():
            brs = [(e.get(kind) or {}).get("branch", "") for e in pool if (e.get(kind) or {}).get("sha")]
            _fetch_branches(repo, brs)
            for b in brs:
                if b:
                    fetched_branches.add((str(repo), b))
    final_riders: set[str] = set()
    while True:
        # One pass builds the batch from origin/main without everything left out so far. A change left out may have
        # commits in the batch through a change built on top of it (on either of its halves, in this batch or a
        # later one): that change is left out too and the batch is built again, so nothing of a left-out change
        # ever ships through another. Exclusions only grow, so this ends.
        for repo in (cwd, app):
            _run(["checkout", "-q", "--no-track", "-B", branch, f"{RL.REMOTE}/main"], repo)
        merged: list[dict] = []
        merged_ids: set[str] = set()
        pass_notes: list[str] = []
        pass_riders: set[str] = set()
        bump = False

        def try_candidate(cand: dict) -> str:
            nonlocal bump
            cur = ensure_stamped(cand)
            if cur is None:
                return "withdrawn"
            ok, why, brought, all_on_main = _merge_entry(
                cwd, app, cur, base_ver, pass_notes, fetched_branches=fetched_branches,
                target_ver=ver if (bump or (cur.get("app") or {}).get("sha")) else base_ver,
            )
            if ok and all_on_main:
                # A leader pushed it to main and never ran done. With evidence that it is live it is marked shipped
                # and not released again; without, it stays in this batch, so this release takes it live.
                live_ok, bar = _live_evidence(cwd, cur, (lock.get("tookOverFrom") or {}).get("deployed") or [])
                if live_ok:
                    _set_fields(cwd, cur["id"], {"state": "shipped", "shippedVersion": bar, "shippedAt": RL._iso(RL._now()),
                                                 "shippedBy": "an earlier release", "batch": None, "leftOutLockId": None})
                    notes.append(f"{cur['id']} ({cur.get('summary')}) is already on main and live: marked shipped, not released again")
                    shipped.add(cur["id"])
                    stamped.pop(cur["id"], None)
                    return "shipped"
                pass_notes.append(f"{cur['id']} ({cur.get('summary')}) is on main but there is no sign it went live: it "
                                  "stays in this batch, which takes it live")
                merged.append(cur)
                merged_ids.add(cur["id"])
                bump = bump or bool((cur.get("app") or {}).get("sha"))
                return "merged"
            if ok:
                merged.append(cur)
                merged_ids.add(cur["id"])
                bump = bump or "app" in brought
                return "merged"
            out[cur["id"]] = (cur, why)
            block(cur, why)
            return "out"

        reserved_own_id = (
            next((e["id"] for e in pool if e["id"] in own_set and e["id"] not in out and e["id"] not in shipped and e["id"] not in withdrawn), "")
            if cap > 0 else ""
        )
        for cur in pool:
            eid = cur["id"]
            if eid in out or eid in shipped or eid in withdrawn:
                continue
            if cap > 0:
                own_pending = (
                    bool(reserved_own_id)
                    and reserved_own_id not in merged_ids
                    and reserved_own_id not in out
                    and reserved_own_id not in shipped
                    and reserved_own_id not in withdrawn
                )
                if own_pending and eid != reserved_own_id and len(merged) >= cap - 1:
                    continue
                if not own_pending and len(merged) >= cap:
                    break
            try_candidate(cur)
        if cap > 0 and len(merged) < cap:
            for cur in pool:
                if len(merged) >= cap:
                    break
                eid = cur["id"]
                if eid in merged_ids or eid in out or eid in shipped or eid in withdrawn:
                    continue
                try_candidate(cur)
        rider_failed = False
        if cap > 0 and merged:
            eligible_rest = [e for e in pool if e["id"] not in merged_ids and e["id"] not in out and e["id"] not in shipped and e["id"] not in withdrawn]
            if eligible_rest:
                picked_with_riders = set(merged_ids)
                rider_notes = _expand_unreleased_riders(cwd, app, pool, eligible_rest, picked_with_riders, cap)
                for r_e in pool:
                    if r_e["id"] in picked_with_riders and r_e["id"] not in merged_ids:
                        pass_riders.add(r_e["id"])
                        if try_candidate(r_e) == "out":
                            rider_failed = True
                if rider_notes and not rider_failed:
                    pass_notes.extend(rider_notes)
        grew = rider_failed
        for m in merged:
            if m["id"] in out or m["id"] in shipped:
                continue
            who = built_on(m)
            if who:
                why = (f"it is built on top of {who[0]} ({who[1]}), which is not shipping: {who[2]}. Rebase it without "
                       "those commits, or join again once that change has shipped or its own session has rejoined it "
                       "with the fix (only that session clears its entry)")
                out[m["id"]] = (m, why)
                block(m, why)
                grew = True
        if not grew:
            final_riders = pass_riders
            break
    merged.sort(key=lambda e: pos_map.get(e["id"], 0))
    merged_id_set = {e["id"] for e in merged}
    for eid in list(stamped):
        if eid not in merged_id_set and eid not in out and eid not in shipped:
            _set_fields(cwd, eid, {"batch": None}, only_if=lambda x: (x.get("batch") or {}).get("lockId") == lock["lockId"])
    for (kind, sha), who in blocked.items():  # the invariant, checked on what was actually built
        if in_batch_only(kind, sha, "HEAD"):
            raise BatchError(f"{who[0]} was left out but its commit {sha[:7]} is still in the batch; not building a batch "
                             "that ships it.")
    # The number, at the level the merged changes need (owner 2026-12-06). Before any left-out mark is written: a
    # --version lower than that level stops here, and take / drop give the batch back.
    level, level_why, level_notes = _batch_change(cwd, app, merged) if merged else ("fix", "", [])
    level_wanted = level
    if plan and merged and _plan_kind(plan, level) != level:
        level = _plan_kind(plan, level)
        level_why = (f"patch (fix): version levels are off ({plan.get('levelsFrom') or LEVELS_FILE} does not say on), so the "
                     f"number moves the last place; with levels on these changes would ship as {SV.LEVEL_OF[level_wanted]}: "
                     f"{level_why}")
    if plan:
        ver = _plan_version(plan, level, base_ver)
        if ver != stamp["version"]:   # the entries were marked with the number the batch formed under
            stamp = dict(stamp, version=ver)
            merged = [_set_fields(cwd, e["id"], {"batch": dict(stamp, takenAt=str((e.get("batch") or {}).get("takenAt") or taken_iso))},
                                  only_if=lambda x: (x.get("batch") or {}).get("lockId") == lock["lockId"])
                      or dict(e, batch=dict(stamp, takenAt=str((e.get("batch") or {}).get("takenAt") or taken_iso))) for e in merged]
    notes += level_notes
    notes += pass_notes
    if cap > 0:
        refilled = [e["id"] for e in merged if pos_map.get(e["id"], 0) >= cap and e["id"] not in own_set and e["id"] not in final_riders]
        n_left_here = len(out) - len(given)
        if refilled and n_left_here > 0:
            notes.append(f"refilled {len(refilled)} waiting change(s) into batch after {n_left_here} ahead change(s) were left out")
    for xid, (x, why) in out.items():
        if xid in given:
            continue
        if _set_fields(cwd, xid, {"state": "left_out", "note": why, "leftOutBy": holder,
                                  "leftOutLockId": lock["lockId"], "leftOutAt": RL._iso(RL._now()), "batch": None}) is None:
            notes.append(f"{xid}: could not write the left-out mark (it changed on the remote); tell {x.get('holder')}")
        left.append({"id": xid, "holder": x.get("holder"), "summary": x.get("summary"), "why": why})
    later_pool = [e for e in pool if e["id"] not in merged_id_set and e["id"] not in out and e["id"] not in shipped and e["id"] not in withdrawn]
    shell = ""
    if bump:
        _bump(app, ver, len(merged))
        shell = ver
    kept_floor: list[str] = []
    if merged:
        _ensure_min_sync_shell_window(cwd, app, shell or base_ver, notes, kept_out=kept_floor)
    out_batch = {
        "lockId": lock["lockId"], "holder": holder, "branch": branch, "version": ver, "shell": shell,
        "takenAt": taken_iso,
        "base": {"app": _out(["rev-parse", f"{RL.REMOTE}/main"], app), "site": _out(["rev-parse", f"{RL.REMOTE}/main"], cwd)},
        "entries": [_pub(e) for e in merged], "left_out": left, "notes": notes,
        "later": [{"id": e["id"], "holder": e.get("holder"), "summary": e.get("summary")} for e in later_pool],
    }
    if merged:
        out_batch["scope"] = _compute_batch_scope(cwd, app, out_batch)
        out_batch.update(level=level, levelWhy=level_why + ("" if shell else " (no shell change: the number is not used)"))
        if level_wanted != level:
            out_batch["levelWanted"] = level_wanted
        if level_notes:
            out_batch["levelNotes"] = level_notes
    if kept_floor:
        out_batch["minShellKept"] = kept_floor[-1]
    if plan:
        out_batch["plan"] = dict(plan)
    if any(_supervised(e) for e in merged):
        _check_supervised_batch(cwd, app, out_batch, capture=True)
    return out_batch


def _unmark(cwd: Path, lock_id: str) -> None:
    """Every entry marked as in this lock's batch goes back to plain waiting."""
    for e in read_line(cwd):
        if e.get("state") == "waiting" and (e.get("batch") or {}).get("lockId") == lock_id:
            _set_fields(cwd, e["id"], {"batch": None}, only_if=lambda x: (x.get("batch") or {}).get("lockId") == lock_id)


def _give_up(cwd: Path, lock_id: str) -> bool:
    """A batch that could not be formed: unmark its entries and free the lock, each on its own, so a failure of one
    never leaves the lock held. False when the lock could not be released (the batch file stays, so abort works)."""
    try:
        _unmark(cwd, lock_id)
    except RL.LockError as exc:
        print(f"WARN: could not unmark the line ({str(exc).splitlines()[0]}); the marks go stale with the lock.", file=sys.stderr)
    try:
        RL.release(cwd, quiet=True)
    except RL.LockError as exc:
        print(f"WARN: the release lock is still held ({str(exc).splitlines()[0]}). Run: python build/release_batch.py abort",
              file=sys.stderr)
        return False
    _reset_batch_worktrees(cwd, f"release/batch-{lock_id[:8]}")
    _write_local_json(cwd, BATCH_FILE, None)
    return True


def _reset_batch_worktrees(cwd: Path, branch: str) -> None:
    """Put the batch branch back to a clean state in both worktrees: a half-built batch, and what sync_app.py wrote
    for it (tracked edits and new files in isabi/app), must not ride along into the session's own branch or its next
    release. Only where the batch branch is checked out: that branch is this tool's own."""
    try:
        pair = (cwd, app_root(cwd))
    except RL.LockError:
        pair = (cwd,)
    for repo in pair:
        if branch and _out(["branch", "--show-current"], repo, check=False) == branch:
            _run(["merge", "--abort"], repo, check=False)
            _run(["reset", "--hard", "-q"], repo, check=False)
            if repo == cwd:
                _run(["clean", "-fdq", "--", SITE_GENERATED_DIR], cwd, check=False)


def batch_cap(asked: int | None = None, waiting: int = 0) -> int:
    """How many changes one batch takes at most: `asked` (take/ship --max), else ISABI_BATCH_MAX, else the limit that
    follows the line: MAX_BATCH_LONG while more than LONG_LINE_OVER changes wait (`waiting`), MAX_BATCH otherwise.
    0 = no limit."""
    if asked is None:
        raw = os.environ.get(MAX_BATCH_ENV, "").strip()
        if not raw:
            return MAX_BATCH_LONG if waiting > LONG_LINE_OVER else MAX_BATCH
        try:
            asked = int(raw)
        except ValueError:
            raise BatchError(f"{MAX_BATCH_ENV} must be a whole number (0 = no limit), not {raw!r}") from None
    if asked < 0:
        raise BatchError("the batch size limit must be 0 (no limit) or more")
    return asked


def _cap_text(waiting: int = 0) -> str:
    """For messages only: the limit in force with `waiting` changes in line (a bad ISABI_BATCH_MAX is reported by
    take, not here)."""
    try:
        cap = batch_cap(None, waiting)
    except BatchError:
        cap = MAX_BATCH
    return f"the first {cap}" if cap else "everything waiting"


def _expand_unreleased_riders(cwd: Path, app: Path, all_pool: list[dict], riders_from: list[dict],
                              picked: set[str], cap: int) -> list[str]:
    repos = {"app": app, "site": cwd}
    for kind, repo in repos.items():  # every candidate branch, so each change's commits are known here
        _fetch_branches(repo, [(e.get(kind) or {}).get("branch", "") for e in all_pool if (e.get(kind) or {}).get("sha")])
    seen: dict[tuple[str, str], frozenset[str]] = {}

    def unreleased(kind: str, sha: str) -> frozenset[str]:
        """The commits of `sha` that are not on main (none when the commit is not known here: _assemble says so)."""
        if (kind, sha) not in seen:
            r = _run(["rev-list", sha, "--not", f"{RL.REMOTE}/main"], repos[kind], check=False)
            seen[(kind, sha)] = (frozenset(r.stdout.decode("utf-8", errors="replace").split())
                                 if r.returncode == 0 else frozenset())
        return seen[(kind, sha)]

    def shares(a: dict, b: dict) -> bool:
        for kind in repos:
            sa, sb = (a.get(kind) or {}).get("sha"), (b.get(kind) or {}).get("sha")
            if sa and sb and unreleased(kind, sa) & unreleased(kind, sb):
                return True
        return False

    notes: list[str] = []
    grew = True
    while grew:
        grew = False
        for e in riders_from:
            if e["id"] in picked:
                continue
            with_ = next((p for p in all_pool if p["id"] in picked and shares(e, p)), None)
            if with_ is not None:
                picked.add(e["id"])
                grew = True
                notes.append(f"{e['id']} ({e.get('summary')}) rides in this batch above the limit of {cap}: it shares "
                             f"unreleased commits with {with_['id']} ({with_.get('summary')}), so the two ship together")
    return notes


# (repository, commit, origin/main) -> the commits of that commit that are not on that main. Both are fixed by their
# hashes, so the answer never changes; a session that polls the line asks git once per waiting change, not every time.
_UNRELEASED_MEMO: dict[tuple[str, str, str], frozenset[str]] = {}


def _unreleased(repo: Path, sha: str, main_sha: str) -> frozenset[str] | None:
    """The commits of `sha` that are not on the main `main_sha` names; None when the commit is not known here."""
    memo_key = (str(repo), str(sha), str(main_sha))
    if main_sha and memo_key in _UNRELEASED_MEMO:
        return _UNRELEASED_MEMO[memo_key]
    # Against the commit the key names, not the ref: a fetch by another session may move the ref in between.
    r = _run(["rev-list", sha, "--not", main_sha or f"{RL.REMOTE}/main"], repo, check=False)
    if r.returncode != 0:
        return None
    found = frozenset(r.stdout.decode("utf-8", errors="replace").split())
    if main_sha:
        if len(_UNRELEASED_MEMO) > 4000:   # noqa: PLR2004
            _UNRELEASED_MEMO.clear()
        _UNRELEASED_MEMO[memo_key] = found
    return found


def _main_shas(cwd: Path, app: Path) -> dict[str, str]:
    return {kind: _run(["rev-parse", f"{RL.REMOTE}/main"], repo, check=False).stdout.decode("utf-8", errors="replace").strip()
            for kind, repo in (("app", app), ("site", cwd))}


def _built_on(cwd: Path, app: Path, order: list[dict], lower: list[dict], *, fetch: bool) -> set[str]:
    """The ids in `order` whose commits contain the commit of one of `lower`: built on it, or the same commit under
    another branch. Shipping such a change takes the lower one's commits live with it. The other way round is not
    bound: the change a lower one is built ON ships none of its commits, and neither does a sibling."""
    repos = {"app": app, "site": cwd}
    heads = {kind: {str((x.get(kind) or {}).get("sha")) for x in lower if (x.get(kind) or {}).get("sha")} for kind in repos}
    if not any(heads.values()):
        return set()
    mains = _main_shas(cwd, app)
    out: set[str] = set()
    for e in order:
        for kind, repo in repos.items():
            sha = str((e.get(kind) or {}).get("sha") or "")
            if not sha or not heads[kind]:
                continue
            if sha in heads[kind]:
                out.add(e["id"])
                break
            commits = _unreleased(repo, sha, mains[kind])
            if commits is None and fetch:   # not known here yet: fetched only then, never on every look at the line
                _fetch_branches(repo, [str((e.get(kind) or {}).get("branch") or "")])
                commits = _unreleased(repo, sha, mains[kind])
            if commits and commits & heads[kind]:
                out.add(e["id"])
                break
    return out


def _share_groups(cwd: Path, app: Path, entries: list[dict], *, fetch: bool = False) -> list[list[dict]]:
    """`entries` (line order) as groups, in line order: changes that share unreleased commits are one group, because
    they ship or wait together (see _pick_batch); every other change is a group of its own. `fetch`: the branches
    may not be known here yet (the batch's own are: _merge_entry fetched them)."""
    if len(entries) < 2:
        return [[e] for e in entries]
    repos = {"app": app, "site": cwd}
    if fetch:
        for kind, repo in repos.items():
            _fetch_branches(repo, [(e.get(kind) or {}).get("branch", "") for e in entries if (e.get(kind) or {}).get("sha")])
    none: frozenset[str] = frozenset()
    own: dict[str, dict[str, frozenset[str]]] = {}
    mains = _main_shas(cwd, app)
    for e in entries:
        own[e["id"]] = {}
        for kind, repo in repos.items():
            sha = (e.get(kind) or {}).get("sha")
            if sha:
                found = _unreleased(repo, str(sha), mains[kind])
                own[e["id"]][kind] = none if found is None else found   # None: not known here yet, asked again next time
    groups: list[list[dict]] = []
    for e in entries:
        mine = own[e["id"]]
        hit = [i for i, g in enumerate(groups) if any(mine.get(k, none) & own[o["id"]].get(k, none) for o in g for k in repos)]
        if not hit:
            groups.append([e])
            continue
        groups[hit[0]].append(e)
        for i in reversed(hit[1:]):  # this change joins two groups: they are one
            groups[hit[0]].extend(groups.pop(i))
    pos = {e["id"]: i for i, e in enumerate(entries)}
    for g in groups:
        g.sort(key=lambda x: pos[x["id"]])
    groups.sort(key=lambda g: pos[g[0]["id"]])
    return groups


def _held(e: dict, now: dt.datetime | None = None) -> bool:
    """Is this waiting change held right now (`hold`, written by _auto_recover; it ends by itself at `hold.until`)?"""
    until = RL._parse_iso(str((e.get("hold") or {}).get("until") or ""))
    cur = now if now is not None else RL._now()
    return until is not None and until > cur


def _hold_order(waiting: list[dict], *, company: list[str] | tuple[str, ...] = (),
                now: dt.datetime | None = None) -> list[dict]:
    """`waiting` (line order) as the next batch may take it when some changes are held. A change is held when it
    failed a shared check twice alone in its batch and main could not be judged (_auto_recover): nobody was left out,
    and led alone again it would only fail the same way.
      - A held change never stands in the way: the changes that are not held come first, in line order.
      - It rides along behind them when the batch has room, because beside another change a failure can be told
        apart (it is set aside first: `probeHint`). Only beside a change it has not already failed with
        (`hold.with`), and never when it is --solo, which shares no batch.
      - It is never led alone: [] when nothing but held changes wait (`company`: changes already in the batch).
    The hold is on the entry in the line, so every leader sees it; it ends at `hold.until`, and with the entry when
    its session joins it again with other commits."""
    snap_now = now if now is not None else RL._now()
    free = [e for e in waiting if not _held(e, now=snap_now)]
    if not free and not company:
        return []
    beside = {e["id"] for e in free} | set(company)
    return free + [e for e in waiting if _held(e, now=snap_now) and not e.get("solo")
                   and beside - set((e.get("hold") or {}).get("with") or [])]


def _hold_pick(cwd: Path, app: Path, waiting: list[dict], *, company: list[str] | tuple[str, ...] = (),
               fetch: bool = True, flush_window: bool = False, now: dt.datetime | None = None,
               window_company: bool = False, record_holds: bool = False) -> list[dict]:
    """_hold_pick_core plus Asia/Beirut twice-daily release window gating for `--windowed` entries.
    Non-windowed entries always lead ahead of window-held entries; `--solo` window-held entries wait for the window."""
    snap_now = now if now is not None else RL._now()
    picked = _hold_pick_core(cwd, app, waiting, company=company, fetch=fetch, now=snap_now, record_holds=record_holds)
    if not picked or flush_window or (os.environ.get(FLUSH_WINDOW_ENV) or "").strip() == "1":
        return picked
    solo_win_ids = {e["id"] for e in picked if e.get("solo") and is_window_held(e, now=snap_now)}
    if solo_win_ids:
        tied_win = ({e["id"] for g in _share_groups(cwd, app, waiting, fetch=fetch)
                     if any(x["id"] in solo_win_ids for x in g) for e in g}
                    if len(waiting) > 1 else solo_win_ids)
        picked = [e for e in picked if e["id"] not in tied_win]
    non_win = [e for e in picked if not is_window_held(e, now=snap_now)]
    win_riders = [e for e in picked if is_window_held(e, now=snap_now)]
    if not non_win and not window_company:
        return []
    return non_win + win_riders


def _hold_pick_core(cwd: Path, app: Path, waiting: list[dict], *, company: list[str] | tuple[str, ...] = (),
                    fetch: bool = True, now: dt.datetime | None = None, record_holds: bool = False) -> list[dict]:
    """_hold_order, and what it leaves behind stays behind whole: a change that shares unreleased commits with a held
    change that is not taken (it is --solo, or has no new company) waits with it, or that change's commits would go
    live through it while its own entry is still held. No git work at all while no held change is left behind.
    `fetch` False: only with the commits this worktree already knows (a session that polls every few seconds must not
    fetch every time; the take that follows looks again with a fetch, before it takes the lock)."""
    # No entry ticket: it waits where it is until its session has one, and so does a change built on it (its commits
    # would go live through that one, its own gates never run). The change it is built on, and a sibling, do not wait.
    snap_now = now if now is not None else RL._now()
    # Treat an expired or displaced approval like a missing ticket. A dependent change cannot carry it either.
    refused = set()
    supervised = [e for e in waiting if _supervised(e)]
    if supervised:
        import release_continuity as continuity

        if fetch:
            for repo in (cwd, app):
                _fetch_main(repo)
        mains = _main_shas(cwd, app)
        # A concurrent take must not latch a new hold against the current leader's in-flight deployment.
        active_lock = None
        if record_holds and fetch and any(e.get("batch") for e in supervised):
            active_lock = RL.read_remote_lock(cwd)[1].get("lockId")
        for entry in supervised:
            try:
                active = active_lock and active_lock == (entry.get("batch") or {}).get("lockId")
                continuity.check_publication(entry, mains=mains, record_hold=record_holds and fetch and not active,
                                             remaining_ms=DEPLOY_REVIEW_MS)
            except (RL.LockError, OSError, ValueError, RuntimeError):
                # Local proof failures affect only this request and changes built on it.
                refused.add(entry["id"])
        # A solo review cannot carry another entry. Hold only the supervised request.
        # _built_on below still protects its exact commits and dependents, but lets an
        # independent ancestor ship. Never hide that ancestor behind a refused approval.
        eligible = [e for e in waiting if e["id"] not in refused]
        for group in _share_groups(cwd, app, eligible, fetch=fetch):
            if len(group) < 2:
                continue
            for entry in group:
                if _supervised(entry):
                    refused.add(entry["id"])
                    if record_holds and fetch and not (active_lock and active_lock == (entry.get("batch") or {}).get("lockId")):
                        continuity.publication_stopped(entry, "shared")
    no_ticket = [e for e in waiting if e["id"] in refused or not _has_ticket(e)]
    no_ids = {e["id"] for e in no_ticket}
    order = _hold_order([e for e in waiting if e["id"] not in no_ids], company=company, now=snap_now)
    if not order:
        return order
    taken = {e["id"] for e in order}
    behind = {e["id"] for e in waiting if _held(e, now=snap_now) and e["id"] not in taken}
    bound: set[str] = set()
    if behind:
        bound |= {e["id"] for g in _share_groups(cwd, app, waiting, fetch=fetch) if any(x["id"] in behind for x in g) for e in g}
    if no_ticket:
        bound |= _built_on(cwd, app, order, no_ticket, fetch=fetch)
    if not bound:
        return order
    # Judged again: a held change is never led alone, and what it was to ride beside may be what just fell away. A
    # held change that falls away now stays behind whole, like one left behind the first time.
    rest = [e for e in order if e["id"] not in bound]
    while True:
        again = _hold_order(rest, company=company, now=snap_now)
        fell = {e["id"] for e in rest} - {e["id"] for e in again}
        if not fell:
            return again
        tied = {e["id"] for g in _share_groups(cwd, app, waiting, fetch=fetch) if any(x["id"] in fell for x in g) for e in g}
        rest = [e for e in again if e["id"] not in tied]
        if len(rest) == len(again):
            return again


def _solo_group_ids(cwd: Path, app: Path, waiting: list[dict]) -> tuple[list[list[dict]], set[str]]:
    """(the share groups of `waiting`, the ids in a group that holds a change joined with --solo). No git work at
    all while no waiting change is solo."""
    if not any(e.get("solo") for e in waiting):
        return [], set()
    groups = _share_groups(cwd, app, waiting, fetch=True)
    return groups, {e["id"] for g in groups if any(x.get("solo") for x in g) for e in g}


def _solo_rule(cwd: Path, app: Path, waiting: list[dict], own_ids: set[str]) -> tuple[list[dict], bool, list[str]]:
    """A change joined with --solo ships in a batch of its own, so that what goes live with it, and what a rollback
    takes back, is that change and nothing else (owner 2026-11-30). Returns (the changes this batch may take, is this
    the batch of that one change?, notes).
      - The leader's own solo change, or a solo change that is first in line: this batch is that change alone.
      - Any other solo change is passed over by this batch, which fills up from the changes behind it; it leads the
        next batch once it is first in line, so it waits one batch at most and nobody waits behind a half-empty one.
      - Changes that share unreleased commits with it stay with it either way: they ship or wait together."""
    groups, solo_ids = _solo_group_ids(cwd, app, waiting)
    if not solo_ids:
        return list(waiting), False, []
    solo_groups = [g for g in groups if g[0]["id"] in solo_ids]
    # A change the owner put first in line leads, whoever takes the batch: not even the leader's own --solo change
    # goes ahead of it ("owner priority jump"; it is first in `waiting` and marked solo, so the next rule takes it).
    owner_first = bool(_priority(waiting[0])) and waiting[0]["id"] in solo_ids
    lead = None if owner_first else next((g for g in solo_groups if any(e.get("solo") and e["id"] in own_ids for e in g)), None)
    if lead is None and waiting[0]["id"] in solo_ids:
        lead = groups[0]
    if lead is not None:
        names = "; ".join(f"{e['id']} ({e.get('summary')})" for e in lead if e.get("solo"))
        return list(lead), True, [f"joined with --solo, so this batch is that change alone: {names}"]
    names = "; ".join(f"{e['id']} ({e.get('summary')})" for e in waiting if e["id"] in solo_ids)
    return ([e for e in waiting if e["id"] not in solo_ids], False,
            [f"joined with --solo, so not in this batch (it leads a batch of its own once it is first in line): {names}"])


def _pick_batch(cwd: Path, app: Path, waiting: list[dict], cap: int) -> tuple[list[dict], list[dict], list[str]]:
    """Owner rule 2026-11-25: release one or a few changes at a time. From the changes a leader could ship (`waiting`,
    in line order) pick this batch: the first `cap`. Returns (this batch, the changes that wait for the next one,
    notes), both lists in line order.
      - The leader's own change (joined from this worktree) is always in its batch: when it stands further back, it
        takes the last place, so a session never leads a batch that leaves its own change waiting.
      - A waiting change that shares unreleased commits with a picked one rides in the same batch, above the limit
        (a picked change built on top of it, or on an earlier push of it that it has since fixed, or both built on
        the same unreleased work): those commits ship with the picked change anyway, and a change must never go live
        in part, without its later fix, its gates or its entry being marked. Repeated until nothing more rides."""
    if cap <= 0 or len(waiting) <= cap:
        return list(waiting), [], []
    own = set(_local_json(cwd, JOINED_FILE))
    picked = {e["id"] for e in waiting[:cap]}
    if not picked & own:
        mine = next((e["id"] for e in waiting[cap:] if e["id"] in own), "")
        if mine:
            picked = {e["id"] for e in waiting[:cap - 1]} | {mine}
    notes = _expand_unreleased_riders(cwd, app, waiting, waiting, picked, cap)
    return ([e for e in waiting if e["id"] in picked], [e for e in waiting if e["id"] not in picked], notes)


def _refill_after_drop(cwd: Path, app: Path, line: list[dict], kept_cands: list[dict],
                       cap: int, *, flush_window: bool = False,
                       now: dt.datetime | None = None) -> tuple[list[dict], list[dict], list[str]]:
    """Refill a batch up to `cap` from fresh waiting entries after `drop` removes a failing change."""
    snap_now = now if now is not None else RL._now()
    kept_ids = {e["id"] for e in kept_cands}
    fresh_rest = [e for e in _waiting(line, now=snap_now) if e["id"] not in kept_ids]
    solo_ids = _solo_group_ids(cwd, app, fresh_rest)[1]  # a --solo change never fills a place in another batch
    fresh_rest = _hold_pick(cwd, app, [e for e in fresh_rest if e["id"] not in solo_ids], company=sorted(kept_ids),
                            flush_window=flush_window, now=snap_now,
                            window_company=any(not is_window_held(e, now=snap_now) for e in kept_cands))
    if not fresh_rest:
        return list(kept_cands), [], []
    picked_fresh = list(fresh_rest) if cap <= 0 else fresh_rest[:max(0, cap - len(kept_cands))]
    pool = sorted([*kept_cands, *fresh_rest], key=_line_key)
    picked = kept_ids | {e["id"] for e in picked_fresh}
    notes = _expand_unreleased_riders(cwd, app, pool, fresh_rest, picked, cap)
    added = [e for e in fresh_rest if e["id"] in picked]
    if added:
        notes.append(f"refilled {len(added)} waiting change(s) into batch after drop: "
                     + ", ".join(e["id"] for e in added))
    return ([e for e in pool if e["id"] in picked], [e for e in fresh_rest if e["id"] not in picked], notes)


def _fetch_branches(repo: Path, branches: list[str]) -> None:
    """Fetch several branches of `origin` in one go. A branch that is gone fails the whole fetch: then one by one
    (what is still missing after that is reported by _assemble, which names the branch)."""
    specs = [f"+refs/heads/{b}:refs/remotes/{RL.REMOTE}/{b}" for b in sorted({b for b in branches if b})]
    if not specs:
        return
    if _run(["fetch", "--no-tags", "--quiet", RL.REMOTE, *specs], repo, check=False, timeout=240).returncode != 0:
        for spec in specs:
            _run(["fetch", "--no-tags", "--quiet", RL.REMOTE, spec], repo, check=False, timeout=180)



def _scoped_first_enabled(*, explicit: bool | None = None, default: bool = False, full_gates: bool = False) -> bool:
    """Whether scoped-first batch micro-lanes are active for this command."""
    if (
        full_gates
        or not RS.fast_track_enabled()
        or (os.environ.get(FULL_GATES_ENV) or "").strip().lower() in ("1", "true", "yes", "on")
    ):
        return False
    if explicit is False:
        return False
    raw = (os.environ.get(SCOPED_FIRST_ENV) or "").strip().lower()
    if raw in ("off", "0", "false", "no"):
        return False
    if explicit is True:
        return True
    if raw in ("1", "true", "yes", "on"):
        return True
    drv = (os.environ.get(_DRIVE_SCOPED_FIRST_ENV) or "").strip().lower()
    if drv == "1":
        return True
    if drv in ("0", "off", "false", "no"):
        return False
    return default


# ------------------------------------------------------- checked before the lock, on the exact code it ships as
#
# Release lanes Phase 6 (owner 2026-12-12, "exact-code checks"; plan Reports/isabi-release/release-lanes-plan-2026-12-08.md
# section 10 and the re-aimed Phase 6 of 2026-12-10). Under the lock a batch ran every release check again: 15 of the
# 18 shipped batches 2026-12-08..11 were one change, median 70 min of lock, though most had run the same checks in their
# preflight. Now each change is checked in full once, before the lock, on the code it ships as, and the lock covers
# what is left: the merge, the quick checks, the bundle checks, the deploy and the pushes.
#   1. Ready first (take, _select_exact_first): a change whose full preflight ran on the main the line has now (or on a
#      main that has since gained only checks or release tools, rule 2) is led in a batch of its own, ahead of changes
#      that are not ready, at most MICRO_LANE_MAX_BYPASS times past any one of them (the same count as the scoped
#      micro-lane), never past a --no-ticket change, never when it shares a commit or a file with one ahead of it.
#   2. A main that gained only checks or release tools since the preflight (_transfer_exact_passes): the batch is built
#      on main as it is now; its trees differ from the preflight's only in those build/ files (read back with git), so
#      every pass of a check whose files (_exact_reach_fn: the check, its arguments, and everything they load or read
#      at any depth, both repos) none of them touches is copied to the batch's trees, with its own time. Every other
#      check runs again, every gate inside the sync when a file the sync loads moved, and the change is not ready at
#      all when sync_app.py, a helper (build/_*), a release script (build/release_*.py) or a file that is not code or
#      JSON (its readers cannot be found by name) moved.
#   3. Re-checked before the lock (drive, _exact_drive_step): when another release landed first, drive runs the change's
#      full preflight again on the new main (ticket --recheck, in the background, on this PC) and leads nothing for it
#      until that passes; the lock stays free meanwhile. EXACT_RECHECK_MAX re-checks per change; past them, or when
#      the re-check cannot run, the change goes through the line as before (every check under the lock). A re-check
#      that fails takes the ticket away, as a failed preflight does: that change waits for its session, nobody else.
#   4. A preflight runs every release gate by default (PREFLIGHT_FULL_ENV), so its ticket can be ready.
#   5. One rule for every way to the lock (owner 2026-12-19, v19.8.0: a --solo change shipped from its own worktree
#      went under the lock 15 h after its checks, on a main that had gained a release script, and ran every check
#      there). Rule 3 is also asked by a session's own ship at its turn, before its take, and a change joined from the
#      worktree that leads, --solo or not, is read like any other. The re-check is marked on the entry exactly as it was
#      read (_recheck_snapshot), so of two sessions that ask at once one starts it and the other waits; its ticket goes
#      on the entry only while the run marked there is that run; take leads no change whose check is running
#      (_recheck_in_flight) and reads a batch of one again under its lock (_take_pre_lock_checks). The count on the
#      entry is never set back, so a main that keeps moving costs EXACT_RECHECK_MAX checks, then the line as before.
# Rules 1, 3 and 4 decide nothing about what passed: lead still reads each step's pass under the exact trees it ships,
# so a wrong guess about "ready" only means a longer lock. Rule 2 does: it writes passes under the batch's trees, so it
# is only as good as the reach it reads, and refuses what that reach cannot see (above). Off: ISABI_EXACT_FIRST=off
# brings back the line as it was, preflights included; ISABI_PREFLIGHT_FULL=off, the preflights alone.

def _exact_first_enabled(*, explicit: bool | None = None, default: bool = False) -> bool:
    """Whether ready-first batches and re-checks before the lock (Phase 6) are on for this command."""
    raw = (os.environ.get(EXACT_FIRST_ENV) or "").strip().lower()
    if raw in ("off", "0", "false", "no") or explicit is False:
        return False
    if explicit is True or raw in ("1", "true", "yes", "on"):
        return True
    drv = (os.environ.get(_DRIVE_EXACT_FIRST_ENV) or "").strip().lower()
    if drv == "1":
        return True
    if drv in ("0", "off", "false", "no"):
        return False
    return default


def _preflight_full_default() -> bool:
    """Does a preflight without --full run every release gate (rule 4)? Not with ISABI_PREFLIGHT_FULL=off, and not with
    ISABI_EXACT_FIRST=off either: that one switch brings back the line as it was, preflights included."""
    off = ("off", "0", "false", "no")
    return ((os.environ.get(PREFLIGHT_FULL_ENV) or "").strip().lower() not in off
            and (os.environ.get(EXACT_FIRST_ENV) or "").strip().lower() not in off)


_EXACT_SHA_RE = re.compile(r"[0-9a-f]{40,64}")
EXACT_RECHECK_START_GRACE_S = 300     # a re-check just started may take this long to show as running on its entry
EXACT_RECHECK_WAIT_MAX_S = 5400       # drive waits this long at most for one check of the first change, then leads as before
_EXACT_PLAN_MEMO: dict[tuple[str, str, str, str], tuple[dict | None, str]] = {}


def _exact_moved_plan(cwd: Path, app: Path, kind: str, want: str, have: str) -> tuple[dict | None, str]:
    """What main gained in one repo since a ticket's preflight ran on `want` (main is `have` now): ({"changes": []}, "")
    when it is the same commit; (plan, "") when every commit since changes checks only (isabi-app,
    RL.app_checks_only_plan) or files under build/ only (isabi, RL.tools_only_plan); (None, why) otherwise."""
    label = "isabi-app" if kind == "app" else "isabi"
    if not (_EXACT_SHA_RE.fullmatch(want or "") and _EXACT_SHA_RE.fullmatch(have or "")):
        return None, f"{label} main could not be compared with the main its ticket ran on"
    if want == have:
        return {"changes": [], "commits": []}, ""
    repo = app if kind == "app" else cwd
    memo_key = (kind, str(repo), want, have)   # commits never change: one answer per pair (drive asks every poll)
    if memo_key in _EXACT_PLAN_MEMO:
        return _EXACT_PLAN_MEMO[memo_key]
    try:
        if not RL._in(repo, want, have):
            return None, f"{label} main is no longer built on the main its ticket ran on"
    except RL.LockError as exc:
        return None, f"{label} main could not be compared ({str(exc).splitlines()[0][:120]})"
    if kind == "app":
        plan, why = RL.app_checks_only_plan(repo, want, have, max_commits=CATCH_UP_MAX_COMMITS, max_paths=CATCH_UP_MAX_PATHS)
    else:
        plan, why = RL.tools_only_plan(repo, want, have)
    out: tuple[dict | None, str] = (plan, "")
    if plan is None:
        # Not kept: the rule may have said no because git could not be read this once.
        return None, f"{label} main gained more than checks and release tools since its ticket ({why})"
    for c in (plan or {}).get("changes") or ():
        p = str(c.get("path") or "")
        name = p.rsplit("/", 1)[-1]
        if p == SYNC_APP_FILE and kind == "site":
            out = (None, "isabi main changed build/sync_app.py since its ticket: every release gate runs again")
        elif name.startswith("_"):
            out = (None, f"{label} main changed {p}, a helper the checks load, since its ticket")
        elif kind == "site" and _TOOLS_LANE_RELEASE_SCRIPT_RE.match(p):
            # It says how the release runs its steps (argv, limits, environment), which no check's reach can show.
            out = (None, f"isabi main changed {p}, a release script, since its ticket")
        elif not name.endswith((".py", ".mjs", ".cjs", ".js", ".json")):
            # A file whose readers cannot be found by name (_TOOLS_LANE_MENTION_RE reads code and JSON names only).
            out = (None, f"{label} main changed {p}, a file the checks may read without naming it, since its ticket")
        if out[0] is None:
            break
    if len(_EXACT_PLAN_MEMO) > 256:  # noqa: PLR2004
        _EXACT_PLAN_MEMO.clear()
    _EXACT_PLAN_MEMO[memo_key] = out
    return out


def _exact_ready(cwd: Path, app: Path, e: dict, mains: dict[str, str], *, now: dt.datetime | None = None) -> str:
    """'' when this waiting change is ready (rule 1 above): a ticket of its own whose preflight ran every release gate
    ("full", or "scoped" for a scoped change), young enough that its passes outlive a batch, kept on this PC, and run on
    main as it is now or on a main that has since gained only checks and release tools (rule 2). Else why not."""
    return _exact_ready_cat(cwd, app, e, mains, now=now)[1]


def _exact_ready_cat(cwd: Path, app: Path, e: dict, mains: dict[str, str], *,
                     now: dt.datetime | None = None) -> tuple[str, str]:
    """_exact_ready with a fixed word for the batch log beside the sentence people read: ("ready", "") or (one of
    no_ticket, coverage, passes_absent, passes_expired, passes_undated, age, main_moved; why not)."""
    t = e.get("ticket")
    if not isinstance(t, dict) or t.get("waived"):
        return "no_ticket", "it has no entry ticket of its own checks"
    if str(t.get("level") or "") not in ("full", "scoped"):
        return "coverage", "its ticket's preflight did not run every release gate"
    key = str(t.get("key") or "")
    units_raw = _read_json_file(_store_dir(PASS_DIR_ENV, "isabi-release-passes") / f"{key}.json").get("units") if key else None
    gates_raw = _read_json_file(_gate_passes_path(key)).get("gates") if key else None
    if not key or not (_load_passes(key) or _kept_gate_count(key)):
        # The sentence is the same for passes that were never here and for ones that are all too old to reuse.
        return ("passes_expired" if (units_raw or gates_raw) else "passes_absent",
                "the passes of its preflight are not kept on this PC")
    # Its oldest pass, read as written (one already too old counts too), not the ticket's own time: a long preflight
    # wrote its first passes an hour or more before its ticket.
    stamps = []
    # The suites and gates a batch would reuse; never a whole-step or quick-check key an older run left in the file.
    for v in [*(v for k, v in (units_raw.items() if isinstance(units_raw, dict) else ())
                if str(k).startswith(("main:", "gates:"))),
              *((gates_raw or {}).values() if isinstance(gates_raw, dict) else ())]:
        at = RL._parse_iso(str((v or {}).get("at") or "")) if isinstance(v, dict) else None
        if at is None:
            return "passes_undated", "a pass of its preflight carries no time"
        stamps.append(at if at.tzinfo is not None else at.replace(tzinfo=dt.timezone.utc))
    if not stamps:
        return "passes_absent", "the passes of its preflight are not kept on this PC"
    age_h = ((now or RL._now()) - min(stamps)).total_seconds() / 3600
    if not (-(5 / 60) <= age_h <= PASS_MAX_AGE_H - EXACT_READY_MARGIN_H):
        return "age", f"the oldest pass of its preflight is {age_h:.1f} h old"
    tm = t.get("main") if isinstance(t.get("main"), dict) else {}
    for kind in ("app", "site"):
        plan, why = _exact_moved_plan(cwd, app, kind, str(tm.get(kind) or ""), str(mains.get(kind) or ""))
        if plan is None:
            return "main_moved", why
    return "ready", ""


def _recheck_snapshot(e: dict) -> str:
    """What a re-check before the lock is asked on, read off one entry: its commits, its gates, the ticket it has (the
    main and shell number it ran on, what it covered), the last re-check mark and the last check run. A mark is written
    only on the very entry it was decided on (_exact_drive_step), so two sessions that read the same line cannot both
    count one re-check and start it twice. Heartbeats are ignored. The batch stamp must be unchanged."""
    t = e.get("ticket") if isinstance(e.get("ticket"), dict) else {}
    run = _ticket_run(e)
    change = e.get("change") if isinstance(e.get("change"), dict) else {}
    return json.dumps({
        "state": e.get("state"),
        "lock": (e.get("batch") or {}).get("lockId"),
        "controls": [e.get(k) for k in ("solo", "priority", "hold", "windowed", "windowAfter")],
        "heads": {k: [str((e.get(k) or {}).get("branch") or ""), str((e.get(k) or {}).get("sha") or "")] for k in ("app", "site")},
        "gates": [str(g) for g in (e.get("gates") or []) if isinstance(g, str)],
        "ticket": {k: t.get(k) for k in ("at", "key", "main", "mainShell", "level", "scopeHash", "waived")},
        "kind": str(change.get("kind") or ""),
        "recheck": e.get("recheck") if isinstance(e.get("recheck"), dict) else None,
        "run": {k: run.get(k) for k in ("at", "pc", "pid", "ended", "state", "recheck")} if run else None,
    }, sort_keys=True, default=str)


def _recheck_in_flight(e: dict, now: dt.datetime | None = None) -> bool:
    """Is a check of this waiting change running, or just asked for, by the rules _exact_drive_step waits on? A run
    that is alive and younger than EXACT_RECHECK_WAIT_MAX_S, or a re-check marked within EXACT_RECHECK_START_GRACE_S
    whose process has not shown on the entry yet. `take` leads no such change: its full preflight would run a second
    time, under the lock, beside the one that is already running."""
    cur = now if now is not None else RL._now()
    cur = cur if cur.tzinfo is not None else cur.replace(tzinfo=dt.timezone.utc)

    def age_s(iso: object) -> float | None:
        at = RL._parse_iso(str(iso or ""))
        if at is None:
            return None
        return (cur - (at if at.tzinfo is not None else at.replace(tzinfo=dt.timezone.utc))).total_seconds()

    run = _ticket_run(e)
    if _ticket_run_live(run):
        run_age = age_s(run.get("at"))
        return run_age is None or run_age <= EXACT_RECHECK_WAIT_MAX_S
    rc = e.get("recheck") if isinstance(e.get("recheck"), dict) else {}
    if not int(rc.get("n") or 0) or rc.get("failed"):
        return False
    started = age_s(rc.get("at"))
    t = e.get("ticket") if isinstance(e.get("ticket"), dict) else {}
    if str(t.get("at") or "") > str(rc.get("at") or ""):
        return False   # that re-check has ended: its ticket is on the entry (a run that passed leaves no run mark)
    return (started is not None and -60 <= started < EXACT_RECHECK_START_GRACE_S   # noqa: PLR2004
            and not (run and str(run.get("at") or "") >= str(rc.get("at") or "")))


def _select_exact_first(cwd: Path, app: Path, line: list[dict], fresh: list[dict], *, solo_ids: set[str] | frozenset[str],
                        own_ids: set[str], flush_window: bool = False, now: dt.datetime | None = None) -> dict | None:
    """The change ready first leads alone (rule 1): {"cand": entry, "bypassed": [ids ahead of it]} or None (the line as
    before). A change that waits alone is picked too: its batch is the same, and rule 2 may reuse its passes."""
    snap_now = now if now is not None else RL._now()
    if not fresh:
        return None
    if any(e["id"] in own_ids for e in fresh):
        # A session's own ship leads its own change (ship leads what it takes): left to the line as before.
        return None
    max_bypass = _micro_lane_max_bypass()
    if len(fresh) > 1:   # their commits are compared below: every branch must be known here (as the micro-lane does)
        for kind, repo in (("app", app), ("site", cwd)):
            _fetch_branches(repo, [(e.get(kind) or {}).get("branch", "") for e in fresh if (e.get(kind) or {}).get("sha")])
    mains = _main_shas(cwd, app)

    def eligible(e: dict) -> bool:
        if e.get("state") != "waiting" or _held(e, now=snap_now) or e.get("suspect") or e.get("solo") or e["id"] in solo_ids:
            return False
        if not (flush_window or (os.environ.get(FLUSH_WINDOW_ENV) or "").strip() == "1" or not is_window_held(e, now=snap_now)):
            return False
        return not _recheck_in_flight(e, now=snap_now) and _exact_ready(cwd, app, e, mains, now=snap_now) == ""

    ahead: list[dict] = []
    diff_cache: dict[str, tuple[bool, dict[str, frozenset[str]], frozenset[tuple[str, str]]]] = {}

    def diff_of(x: dict) -> tuple[bool, dict[str, frozenset[str]], frozenset[tuple[str, str]]]:
        if x["id"] not in diff_cache:
            diff_cache[x["id"]] = _entry_effective_diff_and_files(cwd, app, x, mains, verify_scoped=False)
        return diff_cache[x["id"]]

    for idx, cand in enumerate(fresh):
        if not eligible(cand):
            ahead.append(cand)
            continue
        # Held changes sit at the end of `fresh` (_hold_pick) yet joined before: they count as ahead too.
        eff_ahead = ahead + [h for j, h in enumerate(fresh) if j > idx and _held(h, now=snap_now) and h["id"] < cand["id"]]
        if not eff_ahead:
            return {"cand": cand, "bypassed": []}
        if any((isinstance(a.get("ticket"), dict) and bool(a["ticket"].get("waived")))
               or int(a.get("scopedBypassCount") or 0) >= max_bypass or a.get("solo") or a["id"] in solo_ids
               for a in eff_ahead):
            return None
        ok_c, c_commits, c_files = diff_of(cand)
        if not ok_c:
            ahead.append(cand)
            continue
        clash = False
        for other in fresh:
            if other["id"] == cand["id"]:
                continue
            ok_o, o_commits, o_files = diff_of(other)
            if not ok_o:
                return None
            if any(c_commits[k] & o_commits[k] for k in ("app", "site")):
                clash = True
                break
            if other in eff_ahead and ((c_files & o_files) or ("site", D1_STORE_FILE) in o_files
                                       or ("app", APP_SERVER_FILE) in o_files):
                clash = True
                break
        if clash:
            ahead.append(cand)
            continue
        return {"cand": cand, "bypassed": [a["id"] for a in eff_ahead]}
    return None


def _exact_reach_fn(roots: dict[str, Path]):
    """reach((repo, build/ path)) -> (files reached, names mentioned, build/ globs listed, complete), as
    _tools_lane_reach reads them from these trees, with each file read once for every check asked about."""
    index = _tools_lane_index(roots)
    names_memo: dict[tuple[str, str], tuple[set[str], set[tuple[str, bool, str]]]] = {}

    def names_of(item: tuple[str, str]) -> tuple[set[str], set[tuple[str, bool, str]]]:
        if item not in names_memo:
            try:
                data = (roots[item[0]] / item[1]).read_bytes()
            except (OSError, KeyError):
                data = b""
            names = {m.decode("utf-8", errors="replace") for m in _TOOLS_LANE_MENTION_RE.findall(data)}
            scans = {(item[0], bool(rec), pat.decode("utf-8", errors="replace")) for rec, pat in _TOOLS_LANE_SCAN_RE.findall(data)}
            if item[1].endswith(".py"):
                for from_mod, import_list in _TOOLS_LANE_IMPORT_RE.findall(data):
                    for part in ([from_mod] if from_mod else import_list.split(b",")):
                        words = part.strip().split()
                        if words:
                            names.add(words[0].split(b".")[0].decode("utf-8", errors="replace") + ".py")
                names |= {m.split(b".")[0].decode("utf-8", errors="replace") + ".py"
                          for m in _TOOLS_LANE_DYN_IMPORT_RE.findall(data)}
            else:
                names |= {m.decode("utf-8", errors="replace").replace("\\", "/").rsplit("/", 1)[-1]
                          for m in _TOOLS_LANE_JS_IMPORT_RE.findall(data)}
            names_memo[item] = (names, scans)
        return names_memo[item]

    def reach(start: tuple[str, str]) -> tuple[set[tuple[str, str]], set[str], set[tuple[str, bool, str]], bool]:
        seen: set[tuple[str, str]] = set()
        mentioned: set[str] = set()
        scanned: set[tuple[str, bool, str]] = set()
        todo = [start]
        while todo:
            if len(seen) >= _TOOLS_LANE_REACH_MAX:
                return seen, mentioned, scanned, False
            item = todo.pop()
            if item in seen:
                continue
            seen.add(item)
            names, scans = names_of(item)
            mentioned |= names
            scanned |= scans
            for n in names:
                todo.extend(hit for hit in index.get(n, ()) if hit not in seen)
        return seen, mentioned, scanned, True

    return reach


def _exact_touched(reached: tuple, moved: set[tuple[str, str]]) -> bool:
    """Does a check whose reach is `reached` (_exact_reach_fn) read any of the `moved` files ((repo, build/ path))?
    A walk cut short counts as yes; a moved file that is gone counts by its name, as in _tools_lane_reaches_sync."""
    seen, mentioned, scanned, complete = reached
    if not complete:
        return True
    for repo, p in moved:
        if (repo, p) in seen or p.rsplit("/", 1)[-1] in mentioned:
            return True
        in_build = p.removeprefix("build/") if p.startswith("build/") else ""
        for s_repo, rec, pat in scanned:
            if s_repo == repo and in_build and (fnmatch.fnmatchcase(in_build.rsplit("/", 1)[-1], pat) if rec
                                                else "/" not in in_build and fnmatch.fnmatchcase(in_build, pat)):
                return True
    return False


_EXACT_MAIN_SCRIPTS = {"main:desktop": ("isabi-app", "build/verify_mfg.mjs"), "main:mobile": ("isabi-app", "build/verify_mfg.mjs"),
                       "main:boot": ("isabi-app", "build/verify_boot_saved_scope.mjs")}


def _transfer_exact_passes(cwd: Path, app: Path, entry: dict) -> dict:
    """Rule 2 above, for a batch of this one change just built (by take) on main as it is now: copy to these trees the
    passes kept for the trees its ticket's preflight checked, for every check none of the build/ files main gained since
    then reaches. Returns what was done (with "from"), {} for the very trees its preflight checked, or {"skipped": why}
    when nothing is copied. Never raises: a pass that is not copied is only run again."""
    try:
        t = entry.get("ticket") if isinstance(entry.get("ticket"), dict) else {}
        old_key = str(t.get("key") or "")
        new_key, new_trees = _trees_key(cwd, app)
        if not old_key or not new_key or new_key == old_key or not _passes_on() or not _pass_env_clean(app):
            return {} if new_key == old_key else {"skipped": "no ticket key, no clean trees, or passes off"}
        old_doc = _read_json_file(_store_dir(PASS_DIR_ENV, "isabi-release-passes") / f"{old_key}.json")
        old_gates_doc = _read_json_file(_gate_passes_path(old_key))
        old_trees = old_doc.get("trees") or old_gates_doc.get("trees") or {}
        if not (isinstance(old_trees, dict) and all(_EXACT_SHA_RE.fullmatch(str(old_trees.get(k) or "")) for k in ("app", "site"))):
            return {"skipped": "the trees its preflight checked are not on record here"}
        tm = t.get("main") if isinstance(t.get("main"), dict) else {}
        moved: set[tuple[str, str]] = set()
        for kind, repo in (("app", app), ("site", cwd)):
            plan, why = _exact_moved_plan(cwd, app, kind, str(tm.get(kind) or ""), _head_of_main(repo))
            if plan is None:
                return {"skipped": why[:200]}
            paths = sorted({str(c.get("path") or "") for c in plan.get("changes") or ()} - {""})
            label = "isabi-app" if kind == "app" else "isabi"
            moved |= {(label, p) for p in paths}
            # Proof, by content address: the batch's tree with each of those files put back as it was on the main the
            # preflight ran on is, hash for hash, the tree the preflight checked. So the two differ in those files
            # only. (Needs no object of the preflight's own: it may have run in another clone.)
            if not paths:
                if new_trees[kind] != old_trees[kind]:
                    return {"skipped": f"the {label} tree differs from the checked one though {label} main did not move"}
                continue
            idx, env = _temp_index_env(repo)
            try:
                _run(["read-tree", str(new_trees[kind])], repo, env_extra=env)
                for p in paths:
                    old_e = _catch_up_entry(repo, str(tm.get(kind)), p)
                    if old_e is None:
                        return {"skipped": f"{p} could not be read on the main its preflight ran on"}
                    if old_e[2]:
                        _run(["update-index", "--add", "--cacheinfo", f"{old_e[0]},{old_e[2]},{p}"], repo, env_extra=env)
                    else:
                        _run(["update-index", "--force-remove", "--", p], repo, env_extra=env)
                back = _out(["write-tree"], repo, env_extra=env)
            finally:
                with contextlib.suppress(OSError):
                    idx.unlink()
            if back != str(old_trees[kind]):
                return {"skipped": f"the batch's {label} tree differs from the checked one in more than main's new files"}
        void_at = _void_at(cwd, {k: entry[k] for k in ("app", "site") if isinstance(entry.get(k), dict)})

        def fresh_enough(v: dict) -> bool:
            if void_at is None:
                return True
            at = RL._parse_iso(str(v.get("at") or ""))
            if at is None:
                return False
            if at.tzinfo is None:
                at = at.replace(tzinfo=dt.timezone.utc)
            cut = void_at if void_at.tzinfo is not None else void_at.replace(tzinfo=dt.timezone.utc)
            return at > cut

        reach = _exact_reach_fn({"isabi": cwd, "isabi-app": app})
        sync_touched = _exact_touched(reach(("isabi", SYNC_APP_FILE)), moved)
        units_out: dict[str, dict] = {}
        rerun: list[str] = []
        for k, v in _load_passes(old_key).items():
            if not fresh_enough(v):
                continue
            script: tuple[str, str] | None = _EXACT_MAIN_SCRIPTS.get(k)
            starts: list[tuple[str, str]] = []
            if script is None and k.startswith("gates:"):
                spec = _canonical_gate_spec(k.removeprefix("gates:"))
                if spec is not None:
                    script = (spec[0], spec[1])
                    # A file a gate is handed by its arguments is read too (node build/run_x.mjs build/verify_y.mjs).
                    starts = [(spec[0], m) for a in spec[3] for m in re.findall(r"build/[A-Za-z0-9_./-]+", str(a))]
            if script is None:   # sync, static checks, tier-filtered suites: never copied (they run, or are not kept)
                continue
            if any(_exact_touched(reach(s), moved) for s in [script, *starts]):
                rerun.append(k)
                continue
            units_out[k] = dict(v, copiedFrom=old_key[:12])
        gates_out: dict[str, dict] = {}
        for gk, gv in _fresh_gate_passes(old_gates_doc).items():
            if not fresh_enough(gv):
                continue
            repo_s, _sep, rest = gk.partition("/")
            rel = rest.split(" ", 1)[0]
            if sync_touched or _exact_touched(reach((repo_s, rel)), moved):
                rerun.append(gk)
                continue
            gates_out[gk] = gv
        if units_out:
            path = _store_dir(PASS_DIR_ENV, "isabi-release-passes") / f"{new_key}.json"
            doc = _read_json_file(path)
            if doc.get("trees") != new_trees:
                doc = {"v": STORE_V, "trees": new_trees, "units": {}}
            for k, v in units_out.items():
                doc["units"].setdefault(k, v)
            _write_json_atomic(path, doc)
        if gates_out:
            gpath = _gate_passes_path(new_key)
            have = _fresh_gate_passes(_read_json_file(gpath))
            _write_json_atomic(gpath, {"v": GATE_PASSES_V, "key": new_key, "trees": new_trees, "gates": {**gates_out, **have}})
        return {"from": old_key[:12], "moved": sorted(f"{r}/{p}" for r, p in moved)[:20], "units": len(units_out),
                "gates": len(gates_out), "rerun": sorted(rerun)[:40], "rerunCount": len(rerun),
                "syncTouched": bool(sync_touched)}
    except (OSError, BatchError, RL.LockError, TypeError, ValueError, KeyError, OverflowError) as exc:
        return {"skipped": f"{type(exc).__name__}: {str(exc).splitlines()[0][:160] if str(exc) else ''}"}


def _head_of_main(repo: Path) -> str:
    try:
        return _out(["rev-parse", "--verify", "--quiet", f"{RL.REMOTE}/main^{{commit}}"], repo)
    except (BatchError, RL.LockError):
        return ""


def _micro_lane_max_bypass() -> int:
    raw = os.environ.get(MICRO_LANE_MAX_BYPASS_ENV, "").strip()
    if not raw:
        return MICRO_LANE_MAX_BYPASS
    try:
        val = int(raw)
    except ValueError:
        raise BatchError(f"{MICRO_LANE_MAX_BYPASS_ENV} must be a whole number (0 or more), not {raw!r}") from None
    if val < 0:
        raise BatchError(f"{MICRO_LANE_MAX_BYPASS_ENV} must be 0 or more")
    return val


def _is_scoped_micro_candidate(
    e: dict,
    *,
    solo_ids: set[str] | frozenset[str] = frozenset(),
    flush_window: bool = False,
    now: dt.datetime | None = None,
) -> bool:
    """Eligible to ride in a scoped-first micro-lane: waiting, unheld, non-suspect, non-solo, non-windowed, scoped ticket."""
    if e.get("state") != "waiting":
        return False
    snap_now = now if now is not None else RL._now()
    if _held(e, now=snap_now) or e.get("suspect") or e.get("solo") or e.get("id") in solo_ids:
        return False
    if not (flush_window or (os.environ.get(FLUSH_WINDOW_ENV) or "").strip() == "1" or not is_window_held(e, now=snap_now)):
        return False
    t = e.get("ticket")
    return isinstance(t, dict) and not t.get("waived") and str(t.get("level") or "") == "scoped"


def _entry_effective_diff_and_files(
    cwd: Path,
    app: Path,
    entry: dict,
    mains: dict[str, str],
    *,
    verify_scoped: bool = False,
    known_release_gates: set[tuple[str, str, str]] | None = None,
) -> tuple[bool, dict[str, frozenset[str]], frozenset[tuple[str, str]]]:
    """Return `(ok, unreleased_commits_by_repo, effective_files)` using `merge-base(origin/main, sha)..sha`."""
    repos = {"app": app, "site": cwd}
    commits_by_repo: dict[str, frozenset[str]] = {"app": frozenset(), "site": frozenset()}
    raw_by_repo: dict[str, list[tuple[str, str, bytes | None, bytes | None]]] = {"app": [], "site": []}
    eff_files: set[tuple[str, str]] = set()

    for kind, repo in repos.items():
        sha = str((entry.get(kind) or {}).get("sha") or "")
        if not sha:
            continue
        commits = _unreleased(repo, sha, mains[kind])
        if commits is None:
            return False, commits_by_repo, frozenset()
        commits_by_repo[kind] = commits
        if RL._in(repo, sha, mains[kind]):
            continue
        mb = _out(["merge-base", mains[kind], sha], repo, check=False).strip()
        if not mb:
            return False, commits_by_repo, frozenset()
        ok_raw, raw_changes, _err = RS._git_raw_changes(repo, mb, sha)
        if not ok_raw:
            return False, commits_by_repo, frozenset()
        raw_by_repo[kind] = raw_changes
        for _status, rel, base_b, head_b in raw_changes:
            rel_n = rel.replace("\\", "/").lstrip("/")
            if kind == "site":
                if rel_n == SITE_GENERATED_DIR or rel_n.startswith(f"{SITE_GENERATED_DIR}/") or rel_n == SITE_GENERATED_FILE:
                    continue
                eff_files.add(("site", rel_n))
            else:
                if rel_n in APP_STAMP_FILES:
                    if (
                        base_b is not None
                        and head_b is not None
                        and RS.restamp_bytes(base_b).replace(b"\r\n", b"\n")
                        == RS.restamp_bytes(head_b).replace(b"\r\n", b"\n")
                    ):
                        continue
                eff_files.add(("app", rel_n))

    if ("app", I18N_DICT_FILE) in eff_files or ("app", I18N_OUT_FILE) in eff_files:
        eff_files.add(("app", I18N_DICT_FILE))
        eff_files.add(("app", I18N_OUT_FILE))

    if verify_scoped:
        if not raw_by_repo["app"] and not raw_by_repo["site"]:
            return False, commits_by_repo, frozenset(eff_files)
        cls = RS.classify_diff_blobs(
            app_changes=raw_by_repo["app"],
            site_changes=raw_by_repo["site"],
            entry_gates=entry.get("gates") or (),
            known_release_gates=known_release_gates,
        )
        if cls.get("tier") != "scoped":
            return False, commits_by_repo, frozenset(eff_files)

    return True, commits_by_repo, frozenset(eff_files)


def _select_scoped_micro_lane(
    cwd: Path,
    app: Path,
    line: list[dict],
    fresh: list[dict],
    *,
    solo_ids: set[str] | frozenset[str] = frozenset(),
    cap: int,
    own_ids: set[str],
    plan: dict,
    flush_window: bool = False,
    now: dt.datetime | None = None,
) -> dict | None:
    """Pick 1..MICRO_LANE_MAX_BATCH independent `scoped`-ticketed waiting entries when FIFO would mix or stall behind full items."""
    snap_now = now if now is not None else RL._now()
    fresh_non_solo = [e for e in fresh if e["id"] not in solo_ids]
    raw_sync = _blob(cwd, f"{RL.REMOTE}/main:{SYNC_APP_FILE}")
    sync_ft_ok = (
        '"--scoped-fast-track"' in raw_sync.decode("utf-8", errors="replace")
        if raw_sync is not None
        else _sync_takes_scoped_fast_track(cwd)
    )
    if not sync_ft_ok or len(fresh) < 2 or len(fresh_non_solo) < 2:
        return None
    fresh_own = [e for e in fresh if e["id"] in own_ids]
    if any(not _is_scoped_micro_candidate(e, solo_ids=solo_ids, flush_window=flush_window, now=snap_now) for e in fresh_own):
        return None
    fifo_window = fresh_non_solo if cap <= 0 else fresh_non_solo[:cap]
    if all(_is_scoped_micro_candidate(e, solo_ids=solo_ids, flush_window=flush_window, now=snap_now) for e in fifo_window):
        return None
    if not any(_is_scoped_micro_candidate(e, solo_ids=solo_ids, flush_window=flush_window, now=snap_now) for e in fresh):
        return None

    max_bypass = _micro_lane_max_bypass()
    if any(_held(he, now=snap_now) and int(he.get("scopedBypassCount") or 0) >= max_bypass for he in fresh):
        return None

    for kind, repo in (("app", app), ("site", cwd)):
        _fetch_branches(repo, [(e.get(kind) or {}).get("branch", "") for e in fresh if (e.get(kind) or {}).get("sha")])

    mains = _main_shas(cwd, app)
    known_rel = _sync_gate_sets_for_join(cwd)[1]

    blocked_commits: dict[str, set[str]] = {"app": set(), "site": set()}
    fresh_ids = {e["id"] for e in fresh}
    for x in line:
        if x.get("state") == "left_out" or (x.get("state") == "waiting" and _is_stale(x, now=snap_now) and x["id"] not in fresh_ids):
            for kind, repo in (("app", app), ("site", cwd)):
                sha = str((x.get(kind) or {}).get("sha") or "")
                if sha:
                    cset = _unreleased(repo, sha, mains[kind])
                    if cset:
                        blocked_commits[kind].update(cset)

    micro_cap = min(MICRO_LANE_MAX_BATCH, cap) if cap > 0 else MICRO_LANE_MAX_BATCH
    min_pair = _read_min_sync_shell_pair(cwd, app, site_rev=f"{RL.REMOTE}/main", app_rev=f"{RL.REMOTE}/main")
    base_ver = shell_ver_of(_blob(app, f"{RL.REMOTE}/main:sw.js"))
    shipped_cache: list[list[str] | None] = []

    def _get_shipped() -> list[str] | None:
        if not shipped_cache:
            shipped_cache.append(SV.shipped_versions(cwd, f"{RL.REMOTE}/main"))
        return shipped_cache[0]

    def _would_advance_min_shell(cands: list[dict]) -> bool:
        if min_pair is None:
            return False
        d1_ver, srv_ver = min_pair
        # Fail closed when parity is already broken or unreadable on origin/main so a parity-repair commit is never bypassed.
        if (
            not base_ver
            or not _RE_VERSION.match(base_ver)
            or not d1_ver
            or not srv_ver
            or d1_ver != srv_ver
            or not _RE_VERSION.match(d1_ver)
            or _vt(d1_ver) > _vt(base_ver)
        ):
            return True
        if not any((x.get("app") or {}).get("sha") for x in cands):
            eff_ver = base_ver
        else:
            prov = SV.highest(str((x.get("change") or {}).get("kind") or "") for x in cands if isinstance(x.get("change"), dict))
            eff_ver = plan["asked"] or SV.bump(plan["floor"], _plan_kind(plan, prov))
        if _vt(d1_ver) > _vt(eff_ver):
            return True
        try:
            win = SV.min_shell_window(d1_ver, eff_ver, _get_shipped, max_lag=MAX_MIN_SHELL_LAG, target_lag=MIN_SHELL_TARGET_LAG)
        except ValueError:
            return True
        return bool(win.get("advance"))

    picked: list[dict] = []
    picked_commits: dict[str, set[str]] = {"app": set(), "site": set()}
    picked_files: set[tuple[str, str]] = set()
    unpicked_ahead: list[tuple[int, dict]] = []
    diff_cache: dict[str, tuple[bool, dict[str, frozenset[str]], frozenset[tuple[str, str]]]] = {}

    for idx, cand in enumerate(fresh):
        if len(picked) >= micro_cap:
            break
        if not _is_scoped_micro_candidate(cand, solo_ids=solo_ids, flush_window=flush_window, now=snap_now):
            unpicked_ahead.append((idx, cand))
            continue

        picked_ids_now = {e["id"] for e in picked}
        # Reordered _held entries placed at the end of `fresh` remain chronologically ahead when he["id"] < cand["id"]
        effective_ahead = [ae for _j, ae in unpicked_ahead] + [
            he for j, he in enumerate(fresh)
            if j > idx and he["id"] not in picked_ids_now and _held(he, now=snap_now) and he["id"] < cand["id"]
        ]

        # Anti-starvation & --no-ticket waiver barrier across all entries ahead of cand
        starved_or_waived = any(
            (isinstance(ae.get("ticket"), dict) and bool(ae["ticket"].get("waived")))
            or int(ae.get("scopedBypassCount") or 0) >= max_bypass
            for ae in effective_ahead
        )
        if starved_or_waived:
            break

        ok_c, c_commits, c_files = _entry_effective_diff_and_files(
            cwd, app, cand, mains, verify_scoped=True, known_release_gates=known_rel,
        )
        if not ok_c or any(c_commits[k] & blocked_commits[k] for k in ("app", "site")):
            unpicked_ahead.append((idx, cand))
            continue

        # Intra-micro-batch zero commit/file overlap
        if any(c_commits[k] & picked_commits[k] for k in ("app", "site")) or (c_files & picked_files):
            unpicked_ahead.append((idx, cand))
            continue

        # Ahead-entry zero commit/file overlap + trailing/reordered entry zero commit overlap (fail closed if unreadable)
        conflict_ahead = False
        broken_ahead = False
        ahead_touches_min_shell = False
        effective_ahead_ids = {ae["id"] for ae in effective_ahead}
        for ae in effective_ahead:
            ae_id = ae["id"]
            if ae_id not in diff_cache:
                diff_cache[ae_id] = _entry_effective_diff_and_files(cwd, app, ae, mains, verify_scoped=False)
            ok_a, a_commits, a_files = diff_cache[ae_id]
            if not ok_a:
                broken_ahead = True
                break
            if any(c_commits[k] & a_commits[k] for k in ("app", "site")) or (c_files & a_files):
                conflict_ahead = True
                break
            if ("site", D1_STORE_FILE) in a_files or ("app", APP_SERVER_FILE) in a_files:
                ahead_touches_min_shell = True
        if broken_ahead:
            break
        if conflict_ahead:
            unpicked_ahead.append((idx, cand))
            continue

        broken_other = False
        conflict_other_commit = False
        for j, other in enumerate(fresh):
            oid = other["id"]
            if j == idx or oid in picked_ids_now or oid in effective_ahead_ids:
                continue
            if oid not in diff_cache:
                diff_cache[oid] = _entry_effective_diff_and_files(cwd, app, other, mains, verify_scoped=False)
            ok_o, o_commits, _o_files = diff_cache[oid]
            if not ok_o:
                broken_other = True
                break
            if any(c_commits[k] & o_commits[k] for k in ("app", "site")):
                conflict_other_commit = True
                break
        if broken_other:
            break
        if conflict_other_commit:
            unpicked_ahead.append((idx, cand))
            continue

        if ahead_touches_min_shell and _would_advance_min_shell([*picked, cand]):
            unpicked_ahead.append((idx, cand))
            continue

        picked.append(cand)
        for k in ("app", "site"):
            picked_commits[k].update(c_commits[k])
        picked_files.update(c_files)

    if not picked:
        return None
    if fresh_own and not (own_ids & {e["id"] for e in picked}):
        return None
    return {"cands": picked, "cap": micro_cap}


# No batch is led from the PC's main isabi checkout (owner 2026-12-08, idea #3 of the Ship next hand-off): a batch led
# from ~/bhfirms/isabi left it on its release/batch-* branch, which the hourly catch-up never moves (it fast-forwards a
# checkout only while it stands on main), so tools that read "what is on main" from it (the THEO hub's Ship next and
# ticket button, the push guard's fallback copy) read a batch instead. A batch is led from a worktree of its own (the
# host's driver has one under ~/.theo/release-driver); a batch already led from the main checkout still finishes there.
MAIN_CHECKOUT_ENV = "ISABI_MAIN_CHECKOUT"                    # where the main checkout is (tests); default ~/bhfirms/isabi
LEAD_IN_MAIN_CHECKOUT_ENV = "ISABI_LEAD_IN_MAIN_CHECKOUT"    # "1": lead from it anyway (--in-main-checkout)


def _main_checkout_refusal(cwd: Path) -> str:
    """Why no batch is taken in `cwd` ('' when one may be): it is the PC's main isabi checkout."""
    if os.environ.get(LEAD_IN_MAIN_CHECKOUT_ENV, "").strip() == "1":
        return ""
    raw = os.environ.get(MAIN_CHECKOUT_ENV, "").strip()
    main_co = Path(raw) if raw else Path.home() / "bhfirms" / "isabi"
    try:
        here = os.path.normcase(os.path.realpath(str(cwd)))
        there = os.path.normcase(os.path.realpath(str(main_co)))
    except (OSError, ValueError):
        return ""
    if here != there:
        return ""
    return (f"{cwd} is this PC's main isabi checkout: a batch led here leaves it on its release/batch-* branch, which the "
            "hourly catch-up never moves, and the tools that read main from it would read the batch. Lead from a "
            "worktree of your own (git worktree add ~/.theo/wt/<session>/isabi origin/main, isabi-app beside it), or let "
            "the host's driver lead; a change in line keeps its place. Only on the owner's word: --in-main-checkout.")


def _take_pre_lock_checks(cwd: Path, app: Path, batch: dict, lock: dict, *, now: dt.datetime) -> dict:
    """With Phase 6 on, under the lock this take holds and for the batch it has just built: what was read before the
    lock is read once more, on the line as it is now. The one lock is kept throughout; nothing here starts a check.
      - A change of the batch whose check before the lock is running, or was just asked for (_recheck_in_flight: the
        very rule drive and ship wait on), is not led beside that check: the batch goes back to the line whole
        (`entries` [] and `preLockRace`; the caller frees the lock, lead answers BUSY and its caller looks again).
      - A batch of one change that was not led ready first (a --solo change, the leader's own change, one behind a
        barrier of rule 1): the entry must still be the one merged (this lock's stamp, the same commits), and its
        readiness is read again at the time of the take (ticket, coverage, age of its passes, the mains). Ready: rule 2
        copies what it may (_transfer_exact_passes proves the trees by hash, shell number included). Anything else:
        as before, every check under the lock. lead still reads each pass under the trees it ships.
      - `preLock` on the batch, for the batch log: fixed words and counts only.
    If the line cannot be read, take's normal error path unwinds the unpublished batch."""
    line = read_line(cwd)
    ids = [e["id"] for e in batch["entries"]]
    for merged in batch["entries"]:
        current = _find(line, merged["id"])
        if (not current or current.get("state") != "waiting" or not _has_ticket(current)
                or (current.get("batch") or {}).get("lockId") != lock["lockId"]
                or any(current.get(k) != merged.get(k) for k in ("app", "site"))):
            raise BatchError("The queued change or its ownership changed during assembly. Retry from the current line.")
        if any(current.get(k) != merged.get(k) for k in ("gates", "solo", "priority", "hold", "windowed",
                                                        "windowAfter", "change")):
            _log_event("recheck_race", batch, ids=[merged["id"]], cat="controls_changed", runner=RUNNER_HASH)
            return dict(batch, entries=[], preLockRace=[merged["id"]],
                        notes=[*batch["notes"], "Release controls changed during assembly. Read the line again."])
    flying = [i for i in ids if _recheck_in_flight(_find(line, i) or {}, now=now)]
    if flying:
        _log_event("recheck_race", batch, ids=flying, cat="in_flight", runner=RUNNER_HASH)
        return dict(batch, entries=[], preLockRace=flying,
                    notes=[*batch["notes"], f"{', '.join(flying)}: a check before the lock is running for it (or was just "
                                            "asked for), so it is not led beside that check; the batch goes back to the line"])
    pre: dict = {"runner": RUNNER_HASH, "lockAt": str(lock.get("acquiredAt") or RL._iso(now))}
    if len(ids) != 1:
        pre["reuse"] = "multi"
        return dict(batch, preLock=pre)
    one = batch["entries"][0]
    cur = _find(line, one["id"])
    rc = (cur or one).get("recheck") if isinstance((cur or one).get("recheck"), dict) else {}
    n = int(rc.get("n") or 0)
    notes: list[str] = []
    more: dict = {}
    if batch.get("exactFirst"):   # led ready first: read under this lock already (_select_exact_first)
        reuse = "transferred" if isinstance(batch.get("passesFrom"), dict) else "trees" if batch.get("passesSkipped") else "exact"
    elif batch.get("microLane"):
        reuse = "micro_lane"
    else:
        reuse, _why = _exact_ready_cat(cwd, app, cur, _main_shas(cwd, app), now=now)
        if reuse == "ready":
            tr = _transfer_exact_passes(cwd, app, cur)
            if tr.get("skipped"):
                reuse = "trees"   # the sentence stays in the batch's notes; the batch log gets the word only
                notes.append(f"no pass of its preflight reused: {str(tr['skipped'])[:200]}")
            elif tr:
                reuse = "transferred"
                more["passesFrom"] = tr
                notes.append(
                    f"main gained only checks or release tools since this change's preflight ({len(tr.get('moved') or [])} "
                    f"file(s)): {tr.get('units', 0)} step and {tr.get('gates', 0)} gate pass(es) it kept are reused, "
                    f"{tr.get('rerunCount', 0)} check(s) those files reach run again")
            else:
                reuse = "exact"
                notes.append("its full preflight ran on the code this batch ships: the lock runs only what has not passed "
                             "on these trees")
    hit = reuse in ("exact", "transferred")
    pre.update(reuse=reuse, n=n, discarded=n if not hit else max(0, n - 1))
    if n and rc.get("at"):
        pre["requestedAt"] = str(rc.get("at"))
    return dict(batch, **more, preLock=pre, notes=[*batch["notes"], *notes])


def take(cwd: Path = ISABI_ROOT, *, holder: str, version: str = "", ttl_min: int = RL.DEFAULT_TTL_MIN,
         quiet: bool = False, max_changes: int | None = None, flush_window: bool = False,
         scoped_first: bool | None = None, pre_lock: bool = False) -> dict:
    """Lead a batch: take the release lock and merge the first changes waiting in the line, at most batch_cap() of
    them (see _pick_batch); the rest stay in line for the next batch. Raises RL.LockError (not a BatchError) when
    another session holds the lock.
    `pre_lock` (a ship's own take; drive's lead has it through the handoff): what was read before the lock is read
    again under it (_take_pre_lock_checks). It never changes which changes this take picks."""
    holder = holder.strip()
    if not holder:
        raise BatchError("--holder is needed (who is releasing)")
    why_main = _main_checkout_refusal(cwd)
    if why_main:
        raise BatchError(f"no batch is taken here: {why_main}")
    if _on_battery():   # lead and ship ask first and answer BATTERY / WAITING; this stops a take typed by hand
        raise BatchError(f"this PC runs on battery: no batch is taken (browser suites time out on battery). Take it on AC "
                         f"({BATTERY_HOLD_ENV}=off takes one anyway).")
    batch_cap(max_changes)  # a bad limit stops here; the limit itself is set under the lock, from the line as it is then
    _micro_lane_max_bypass()
    app = app_root(cwd)
    old = _local_json(cwd, BATCH_FILE)
    if old:
        lock_sha, lock = RL.read_remote_lock(cwd)
        if lock_sha and RL.held_by_me(lock, cwd) and lock.get("lockId") == old.get("lockId"):
            if old.get("forming"):
                raise BatchError("a batch is forming here, or was left half-formed, and holds the release lock. If another "
                                 "take or ship is still running in this worktree, let it finish; if not, run abort, then "
                                 "take again.")
            raise BatchError(f"this worktree already leads batch v{old.get('version')} ({len(old.get('entries') or [])} changes): "
                             "finish it (deploy, push, done) or give it up (abort).")
        _write_local_json(cwd, BATCH_FILE, None)  # a batch whose lock is gone
    _require_clean(cwd, "isabi")
    _require_clean(app, "isabi-app")
    pre_now = RL._now()
    if not _hold_pick(cwd, app, _waiting(read_line(cwd), now=pre_now), flush_window=flush_window, now=pre_now,
                      record_holds=True):
        if not quiet:
            print("Nothing is waiting in the line that can be led now (see status for changes that are held, windowed, or that "
                  "wait for their entry ticket: python build/release_batch.py preflight ...).")
        return {"entries": [], "left_out": [], "notes": [], "version": "", "shell": ""}
    lock = RL.acquire(cwd, holder=holder, purpose="batch release", ttl_min=ttl_min, quiet=True)
    # Written before anything can fail, so `abort` can always free a lock this command took. Created exclusively:
    # acquire is re-entrant for this worktree, so a second take or ship started here at the same moment gets the
    # same lock, and only one of the two may go on to build the batch.
    stub = {"lockId": lock["lockId"], "holder": holder, "branch": _batch_branch(lock), "version": "", "shell": "",
            "entries": [], "left_out": [], "notes": [], "forming": True, "pid": os.getpid(), "host": socket.gethostname()}
    try:
        with open(RL.git_dir(cwd) / BATCH_FILE, "x", encoding="utf-8") as fh:
            fh.write(json.dumps(stub, ensure_ascii=False, indent=1) + "\n")
    except FileExistsError:
        raise BatchError("another take or ship is already forming a batch in this worktree; let it finish (the lock is "
                         "its).") from None
    try:
        line = read_line(cwd)  # the line as it is under the lock
        for repo in (cwd, app):
            _fetch_main(repo)
        take_now = RL._now()
        fresh = _hold_pick(cwd, app, _waiting(line, now=take_now), flush_window=flush_window, now=take_now,
                           record_holds=True)
        cap = batch_cap(max_changes, len(fresh))
        own_ids = set(_local_json(cwd, JOINED_FILE))
        plan = _version_plan(cwd, app, version)
        _groups, solo_ids = _solo_group_ids(cwd, app, fresh)
        pool, solo, solo_notes = _solo_rule(cwd, app, fresh, own_ids)
        # Ready first (Phase 6, "checked before the lock, on the exact code it ships as"): a change whose full
        # preflight ran on this main leads alone, so the batch's trees are the ones its preflight checked.
        exact_batch: dict | None = None
        exact_left: list[dict] = []
        if not solo and _exact_first_enabled(default=False):
            ex = _select_exact_first(cwd, app, line, fresh, solo_ids=solo_ids, own_ids=own_ids,
                                     flush_window=flush_window, now=take_now)
            if ex is not None:
                cand = ex["cand"]
                prov = SV.highest(str((x.get("change") or {}).get("kind") or "") for x in [cand] if isinstance(x.get("change"), dict))
                ver = plan["asked"] or SV.bump(plan["floor"], _plan_kind(plan, prov))
                b_ex = _assemble(cwd, app, lock, holder, [cand], ver, cap=1, own_ids=own_ids, plan=plan)
                if [x["id"] for x in b_ex["entries"]] == [cand["id"]]:
                    still = [bid for bid in ex["bypassed"]
                             if (bx := _find(line, bid)) is not None and not _parts_on_main(cwd, bx, fetch=False)]
                    b_ex["exactFirst"] = True
                    b_ex["cap"] = 1
                    if still:
                        b_ex["bypassedIds"] = still
                    b_ex["later"] = [{"id": x["id"], "holder": x.get("holder"), "summary": x.get("summary")}
                                     for x in fresh if x["id"] != cand["id"]]
                    tr = _transfer_exact_passes(cwd, app, cand)
                    if tr.get("skipped"):
                        b_ex["passesSkipped"] = str(tr["skipped"])[:240]
                        b_ex["notes"].append(f"no pass of its preflight reused: {str(tr['skipped'])[:200]}")
                    elif tr:
                        b_ex["passesFrom"] = tr
                        b_ex["notes"].append(
                            f"main gained only checks or release tools since this change's preflight ({len(tr.get('moved') or [])} "
                            f"file(s)): {tr.get('units', 0)} step and {tr.get('gates', 0)} gate pass(es) it kept are reused, "
                            f"{tr.get('rerunCount', 0)} check(s) those files reach run again")
                    b_ex["notes"].append(
                        "ready first: its full preflight ran on the code this batch ships, so the lock runs only what has not "
                        "passed on these trees" + (f"; it goes ahead of {len(still)} change(s) not ready yet" if still else ""))
                    exact_batch = b_ex
                else:
                    exact_left = list(b_ex.get("left_out") or ())
                    _unmark(cwd, lock["lockId"])
                    _reset_batch_worktrees(cwd, _batch_branch(lock))
                    line = read_line(cwd)
                    take_now = RL._now()
                    fresh = _hold_pick(cwd, app, _waiting(line, now=take_now), flush_window=flush_window, now=take_now,
                                       record_holds=True)
                    cap = batch_cap(max_changes, len(fresh))
                    _groups, solo_ids = _solo_group_ids(cwd, app, fresh)
                    pool, solo, solo_notes = _solo_rule(cwd, app, fresh, own_ids)
        ml = None
        if exact_batch is None and not solo and _scoped_first_enabled(explicit=scoped_first, default=False) and not _sweep_debt_status(line)["forceFull"]:
            ml = _select_scoped_micro_lane(cwd, app, line, fresh, solo_ids=solo_ids, cap=cap, own_ids=own_ids,
                                           plan=plan, flush_window=flush_window, now=take_now)
        if exact_batch is not None:
            batch = exact_batch
        elif ml is not None:
            ml_cands = ml["cands"]
            prov = SV.highest(str((e.get("change") or {}).get("kind") or "") for e in ml_cands if isinstance(e.get("change"), dict))
            ver = plan["asked"] or SV.bump(plan["floor"], _plan_kind(plan, prov))
            batch = _assemble(cwd, app, lock, holder, ml_cands, ver, cap=len(ml_cands), own_ids=own_ids, plan=plan)
            if batch["entries"] and (batch.get("scope") or {}).get("tier") == "scoped":
                merged_ids = {e["id"] for e in batch["entries"]}
                left_ids = {x["id"] for x in batch.get("left_out") or ()}
                pos_in_fresh = {e["id"]: i for i, e in enumerate(fresh)}
                max_merged_pos = max((pos_in_fresh[eid] for eid in merged_ids if eid in pos_in_fresh), default=-1)
                max_merged_id = max(merged_ids, default="")
                actual_bypassed = [
                    e for i, e in enumerate(fresh)
                    if (i < max_merged_pos or (_held(e, now=take_now) and e["id"] < max_merged_id))
                    and e["id"] not in merged_ids
                    and e["id"] not in left_ids
                    and not (e["id"] in solo_ids and i >= max_merged_pos)
                    and not _parts_on_main(cwd, e, fetch=False)
                ]
                batch["microLane"] = True
                batch["bypassedIds"] = [e["id"] for e in actual_bypassed]
                handled_ids = merged_ids | left_ids | {c["id"] for c in ml_cands}
                batch["later"] = [{"id": e["id"], "holder": e.get("holder"), "summary": e.get("summary")} for e in pool if e["id"] not in handled_ids]
                batch["cap"] = ml["cap"]
                if actual_bypassed:
                    batch["notes"].append(
                        f"scoped-first micro-lane: flushed {len(batch['entries'])} independent scoped change(s) "
                        f"(cap {ml['cap']}) ahead of {len(actual_bypassed)} waiting change(s)"
                    )
                else:
                    batch["notes"].append(
                        f"scoped-first micro-lane: isolated {len(batch['entries'])} front scoped change(s) "
                        f"(cap {ml['cap']}) from trailing full change(s)"
                    )
            else:
                prior_left = list(batch.get("left_out") or ())
                _unmark(cwd, lock["lockId"])
                _reset_batch_worktrees(cwd, _batch_branch(lock))
                line = read_line(cwd)
                take_now = RL._now()
                fresh = _hold_pick(cwd, app, _waiting(line, now=take_now), flush_window=flush_window, now=take_now,
                                   record_holds=True)
                cap = batch_cap(max_changes, len(fresh))
                pool, solo, solo_notes = _solo_rule(cwd, app, fresh, own_ids)
                prov = SV.highest(str((e.get("change") or {}).get("kind") or "") for e in pool if isinstance(e.get("change"), dict))
                ver = plan["asked"] or SV.bump(plan["floor"], _plan_kind(plan, prov))
                batch = _assemble(cwd, app, lock, holder, pool, ver, cap=0 if solo else cap, own_ids=own_ids, plan=plan)
                if prior_left:
                    seen_left = {x["id"] for x in batch.get("left_out") or ()}
                    batch["left_out"] = [x for x in prior_left if x["id"] not in seen_left] + list(batch.get("left_out") or ())
                batch["notes"].append("scoped-first micro-lane fell back to normal FIFO batch (merged scope not scoped or empty)")
                batch["notes"] += solo_notes
                if solo:
                    batch["solo"] = True
                if not solo and max_changes is None and not os.environ.get(MAX_BATCH_ENV, "").strip() and cap == MAX_BATCH_LONG != MAX_BATCH:
                    batch["notes"].append(f"the line is long ({len(fresh)} changes waiting, more than {LONG_LINE_OVER}): this batch "
                                          f"takes up to {cap}, not {MAX_BATCH}")
                batch["cap"] = cap
        else:
            # What entries are marked with, and what a change's own MIN_SYNC_SHELL_VER is checked against while it merges,
            # until the merged changes set the level: the highest kind the pool declared or recorded at join (a breaking
            # change that raises the floor to 20.0.0 must not be checked against 19.6.531). Settled in _assemble.
            prov = SV.highest(str((e.get("change") or {}).get("kind") or "") for e in pool if isinstance(e.get("change"), dict))
            ver = plan["asked"] or SV.bump(plan["floor"], _plan_kind(plan, prov))
            batch = _assemble(cwd, app, lock, holder, pool, ver, cap=0 if solo else cap, own_ids=own_ids, plan=plan)
            batch["notes"] += solo_notes
            if solo:
                batch["solo"] = True
            if not solo and max_changes is None and not os.environ.get(MAX_BATCH_ENV, "").strip() and cap == MAX_BATCH_LONG != MAX_BATCH:
                batch["notes"].append(f"the line is long ({len(fresh)} changes waiting, more than {LONG_LINE_OVER}): this batch "
                                      f"takes up to {cap}, not {MAX_BATCH}")
            batch["cap"] = cap
        if exact_left:   # the ready change itself fell out while it merged (a clash): it is left out as before
            seen_left = {x["id"] for x in batch.get("left_out") or ()}
            batch["left_out"] = [x for x in exact_left if x["id"] not in seen_left] + list(batch.get("left_out") or ())
        if flush_window:
            batch["flushWindow"] = True
        if batch["entries"] and _exact_first_enabled(explicit=True if pre_lock else None, default=False):
            batch = _take_pre_lock_checks(cwd, app, batch, lock, now=RL._now())
    except BaseException:
        _give_up(cwd, lock["lockId"])
        raise
    if batch["entries"] and all(_held(e, now=take_now) for e in batch["entries"]):
        # The changes they were to ride beside all fell out while the batch formed (a merge clash, already live,
        # withdrawn): a held change is never led alone, it would only fail the same way. Back to the line.
        batch = dict(batch, entries=[], notes=[*batch["notes"], "only held changes were left in the batch: not led alone"])
    if batch["entries"] and not flush_window and (os.environ.get(FLUSH_WINDOW_ENV) or "").strip() != "1" and all(is_window_held(e, now=take_now) for e in batch["entries"]):
        batch = dict(batch, entries=[], notes=[*batch["notes"], "only windowed polish changes were left in the batch outside Asia/Beirut window: waiting for window"])
    if not batch["entries"]:
        _give_up(cwd, lock["lockId"])
        if not quiet:
            _print_batch(cwd, app, batch)
            print("Nothing to release: the release lock is free again.")
        return batch
    RL.renew(cwd, ttl_min=ttl_min, quiet=True, extra=_lock_extra(cwd, batch))
    _write_local_json(cwd, BATCH_FILE, batch)
    if not quiet:
        _print_batch(cwd, app, batch)
    return batch


def _print_batch(cwd: Path, app: Path, batch: dict) -> None:
    n, shell = len(batch["entries"]), batch.get("shell")
    print(f"Batch {('v' + shell) if shell else '(no shell change)'}: {n} change{'s' if n != 1 else ''}"
          f"{', ' + str(len(batch['left_out'])) + ' left out' if batch['left_out'] else ''} on branch {batch.get('branch', '?')}")
    if n and batch.get("levelWhy"):
        asked = str((batch.get("plan") or {}).get("asked") or "")
        print(f"  Version level: {batch['levelWhy']}"
              + (f" (--version {asked} asked for; floor {(batch.get('plan') or {}).get('floor')})" if asked else ""))
    for i, e in enumerate(batch["entries"], 1):
        print(f"  {i}. {e.get('summary')} ({e.get('holder')}; {_parts_text(e)}) [{e['id']}]")
    for x in batch["left_out"]:
        print(f"  left out: {x.get('summary')} ({x.get('holder')}) [{x['id']}]: {x['why']}")
    for note in batch.get("notes") or []:
        print(f"  NOTE: {note}")
    later = batch.get("later") or []
    if later:
        print(f"  {len(later)} more waiting: they ship in the next batch{'es' if len(later) > (batch.get('cap') or 0) else ''} "
              f"(at most {batch.get('cap')} changes per batch), in line order, next: "
              + "; ".join(f"{x.get('summary')} ({x.get('holder')})" for x in later[:3]))
    gates =[(e["id"], g) for e in batch["entries"] for g in e.get("gates") or []]
    if not n:
        return
    ship_leads = bool(_SHIP_WILL_LEAD[0])   # the ship command starts lead on this batch next ("ship leads what it takes")
    if gates:
        print(f"Gates named by the changes ({'lead runs each' if ship_leads else 'run each on this batch'}):")
        for eid, g in gates:
            print(f"  {g}    [{eid}]")
    if ship_leads:
        print("Release steps: ship starts lead on this batch now, and lead runs them all (the static checks, gates, the "
              "main suite, sync_app.py, commit, deploy, push, done). Do not run them by hand; the RESULT line below says "
              "where lead logs, or what to do if it could not start.")
        return
    print("Next, the usual release steps on this batch:")
    print(f"  1. gates above plus the browser gates the changes need (isabi-app: {app})")
    print(f"  2. in {cwd}: python build/sync_app.py, commit, then deploy from this PC:")
    print("       python build/deploy_cloudflare.py --pages-only")
    print("     (sync_app.py also runs the screen speed gate, side by side with origin/main: up to 20 min when screen code"
          " changed; --skip-release-gates does not skip it)")
    print("     This PC makes it live. GitHub Actions no longer deploys on a push to main (owner 2026-11-26): do not push"
          " first and wait for a run. `--pages-only` automatically uploads changed R2 private seeds from `isabi-app/js/`"
          " (and full `deploy_cloudflare.py` / `release_data_only.py` is only needed for D1 SQL row deltas).")
    print("  3. push main: isabi-app (git push origin HEAD:main), then isabi (git push origin HEAD:main)")
    print("  4. python build/release_batch.py done")
    print("  Or all four as one command, in the background (about half an hour; it stops at the first failure with the lock "
          "held): python build/release_batch.py lead")
    print('  A gate fails: python build/release_batch.py drop <entry> --reason "<gate>" --reset, then gate again.')
    print("  The lock lasts 60 minutes from here (each deploy renews it). Gates running long: python build/release_lock.py renew")


def _leading(cwd: Path) -> tuple[dict, dict]:
    """(batch, lock) when this worktree leads a batch and still holds its lock; raises otherwise."""
    batch = _local_json(cwd, BATCH_FILE)
    if not batch:
        raise BatchError("this worktree does not lead a batch (take or ship starts one).")
    if batch.get("forming"):
        raise BatchError("the batch here was left half-formed: run abort (it frees the lock), then take again.")
    lock_sha, lock = RL.read_remote_lock(cwd)
    if not lock_sha or not RL.held_by_me(lock, cwd) or lock.get("lockId") != batch.get("lockId"):
        raise BatchError(f"the release lock is no longer this batch's ({RL.describe(lock) if lock_sha else 'nobody holds it'}): "
                         "do not deploy or push this batch. Run abort here; the changes are still in the line.")
    return batch, lock


def drop(cwd: Path, entry_id: str, *, reason: str, reset: bool = False, quiet: bool = False) -> dict:
    """Owner rule 2: leave out the change that broke the combined gates and rebuild the batch without it."""
    reason = " ".join(reason.split())
    if not reason:
        raise BatchError("--reason is needed (which gate failed): the change's session reads it")
    batch, lock = _leading(cwd)
    app = app_root(cwd)
    hit = _find([dict(e, _ref="", _sha="") for e in batch["entries"]], entry_id)
    if not hit:
        raise BatchError(f"{entry_id} is not in this batch ({', '.join(e['id'] for e in batch['entries'])})")
    if RL.last_deploy(lock):
        raise BatchError("this batch is already live (a deploy is recorded in the lock): fix forward and ship, or redeploy "
                         "main; a change cannot be dropped from a live batch.")
    for repo, label in ((cwd, "isabi"), (app, "isabi-app")):
        if _dirty(repo) and not reset:
            raise BatchError(f"{label} worktree {repo} has uncommitted changes (sync_app.py output?). The rebuild starts again "
                             "from origin/main: pass --reset to discard them and any commit made on the batch branch.")
    in_line = next((e for e in read_line(cwd) if e["id"] == hit["id"]), None)
    # From just before the left-out mark until the new batch is written, the batch on record must not be gated or
    # deployed: it still lists the dropped change, and soon the trees are not it. Say so first (_trees_off): a command
    # cut off anywhere below, even one whose mark reached the line while its answer was lost, leaves that flag, which
    # lead refuses and drive --auto-drop answers by giving the batch back.
    _write_local_json(cwd, BATCH_FILE, dict(batch, rebuilding={"at": RL._iso(RL._now()), "why": f"drop {hit['id']}"}))
    _carry_off_while_rebuilding(cwd)
    if in_line and in_line.get("state") == "waiting":
        # Must be written before the rebuild: an entry still marked waiting would be led, or shipped, by its session.
        # gateFailed: this was a gate, not a merge clash. When its session joins it again it is marked suspect (join).
        if _set_fields(cwd, hit["id"], {"state": "left_out", "note": f"gates failed in the batch: {reason}",
                                        "leftOutBy": batch["holder"], "leftOutLockId": batch["lockId"],
                                        "leftOutAt": RL._iso(RL._now()), "batch": None, "gateFailed": True,
                                        "probeHint": None},
                       only_if=lambda x: x.get("state") == "waiting") is None:
            now_e = next((x for x in read_line(cwd) if x["id"] == hit["id"]), None) or {}
            if not (now_e.get("state") == "left_out" and now_e.get("leftOutLockId") == batch["lockId"]):
                _write_local_json(cwd, BATCH_FILE, batch)  # the line answered and nothing was written: the batch stands
                try:   # ...and so does what the lock said it carries (taken out just above)
                    RL.renew(cwd, quiet=True, extra={"carry": _carry_info(cwd, batch)})
                except RL.LockError:
                    pass
            raise BatchError(f"could not mark {hit['id']} as left out (it kept changing on the remote). Nothing was rebuilt: "
                             "run status, then drop again.")
    keep = {e["id"] for e in batch["entries"] if e["id"] != hit["id"]}
    line = read_line(cwd)
    drop_now = RL._now()
    kept_cands = [e for e in line if e["id"] in keep and e.get("state") == "waiting"]
    raw_cap = batch.get("cap")
    cap = batch_cap(None, len(_waiting(line, now=drop_now))) if raw_cap is None else int(raw_cap)
    if batch.get("solo"):  # the batch of one --solo change takes nothing else, also after a drop
        cands, later, pick_notes = list(kept_cands), [], []
    elif batch.get("microLane") or batch.get("exactFirst"):
        cands = list(kept_cands)
        later = [e for e in _waiting(line, now=drop_now) if e["id"] not in keep and e["id"] != hit["id"]]
        pick_notes = []
    else:
        cands, later, pick_notes = _refill_after_drop(cwd, app, line, kept_cands, cap,
                                                      flush_window=bool(batch.get("flushWindow")), now=drop_now)
    for repo in (cwd, app):
        _run(["merge", "--abort"], repo, check=False)
        _run(["reset", "--hard", "-q"], repo)
    # A change built on top of the dropped one carries its commits: _assemble leaves it out with it.
    try:
        new = _assemble(cwd, app, lock, batch["holder"], cands, batch["version"],
                        exclude={hit["id"]: (hit, f"gates failed in the batch: {reason}")}, plan=batch.get("plan"))
    except BaseException:
        # Never leave a batch record that still lists the dropped change with the lock held: give the batch up
        # (the remaining changes go back to waiting; the dropped one stays left out).
        _give_up(cwd, batch["lockId"])
        raise
    new["notes"] += pick_notes
    new["later"] = [{"id": e["id"], "holder": e.get("holder"), "summary": e.get("summary")} for e in later]
    new["cap"] = cap
    if batch.get("takenAt"):
        new["takenAt"] = batch["takenAt"]
    if batch.get("solo"):
        new["solo"] = True
    if batch.get("flushWindow"):
        new["flushWindow"] = True
    if batch.get("microLane"):
        new["microLane"] = True
    if batch.get("exactFirst"):
        new["exactFirst"] = True
    if batch.get("bypassedIds") and new["entries"]:
        new_eids = {e["id"] for e in new["entries"]}
        max_new_id = max(new_eids)
        rem_byp = [str(bid) for bid in batch["bypassedIds"] if str(bid) != hit["id"] and str(bid) not in new_eids and str(bid) < max_new_id]
        if rem_byp:
            new["bypassedIds"] = rem_byp
    new["left_out"] = [*batch.get("left_out", []), {"id": hit["id"], "holder": hit.get("holder"), "summary": hit.get("summary"),
                                                      "why": f"gates failed in the batch: {reason}"}, *new["left_out"]]
    if new["entries"] and all(_held(e, now=drop_now) for e in new["entries"]):
        new["entries"] = []  # only held changes are left (their company fell out in the rebuild): never led alone
    if new["entries"] and not batch.get("flushWindow") and (os.environ.get(FLUSH_WINDOW_ENV) or "").strip() != "1" and all(is_window_held(e, now=drop_now) for e in new["entries"]):
        new["entries"] = []  # only windowed polish changes are left outside Beirut window: waiting for window
    if not new["entries"]:
        _give_up(cwd, batch["lockId"])
        if not quiet:
            _print_batch(cwd, app, new)
            print("Nothing left in the batch: the release lock is free again.")
        return new
    try:
        RL.renew(cwd, quiet=True, extra=_lock_extra(cwd, new))
    except BaseException:
        _give_up(cwd, batch["lockId"])  # the lock could not be renewed for the rebuilt batch: back to the line
        raise
    _write_local_json(cwd, BATCH_FILE, new)
    if not quiet:
        _print_batch(cwd, app, new)
    return new


def _slim(e: dict) -> dict:
    return {"id": e["id"], "holder": e.get("holder"), "summary": e.get("summary"),
            **{k: e[k] for k in ("app", "site") if e.get(k)}}


def _peel(cwd: Path, entry_ids: list[str], *, probe: dict, quiet: bool = False) -> dict:
    """drive --auto-drop, a failed check that no single change answers for: set these changes aside and rebuild the
    batch without them, to see whether it then passes. Nothing is decided yet, so nothing is said: they go back to
    plain waiting (place in line kept, no left-out mark, no notice to their sessions), and no waiting change takes
    their place, because a new change would blur the answer. `probe` goes into the batch file: which check failed and
    what was set aside. lead settles it when that check passes (_probe_answered), drive when it fails again
    (_auto_recover). A leader that stops here loses nothing: the changes set aside are simply waiting."""
    batch, lock = _leading(cwd)
    app = app_root(cwd)
    if RL.last_deploy(lock):
        raise BatchError("this batch is already live (a deploy is recorded in the lock): nothing can be set aside from it.")
    gone = set(entry_ids)
    keep = {e["id"] for e in batch["entries"] if e["id"] not in gone}
    if not keep or len(keep) == len(batch["entries"]):
        raise BatchError("setting changes aside takes at least one change out of the batch and leaves at least one in it")
    kept = [e for e in read_line(cwd) if e["id"] in keep and e.get("state") == "waiting"]
    # From here until the new batch is written the trees are not the batch on record: say so first (_trees_off), so a
    # command cut off in between can never have these trees gated, deployed or blamed as that batch.
    _write_local_json(cwd, BATCH_FILE, dict(batch, rebuilding={"at": RL._iso(RL._now()), "why": "set aside"}))
    _carry_off_while_rebuilding(cwd)
    for repo in (cwd, app):
        _run(["merge", "--abort"], repo, check=False)
        _run(["reset", "--hard", "-q"], repo)
    try:
        new = _assemble(cwd, app, lock, batch["holder"], kept, batch["version"],   # no cap: exactly these, no refill
                        plan=batch.get("plan"))
        new["later"] = batch.get("later") or []
        new["cap"] = batch.get("cap")
        if batch.get("takenAt"):
            new["takenAt"] = batch["takenAt"]
        if batch.get("solo"):
            new["solo"] = True
        if batch.get("microLane"):
            new["microLane"] = True
        if batch.get("bypassedIds") and new["entries"]:
            new_eids = {e["id"] for e in new["entries"]}
            max_new_id = max(new_eids)
            rem_byp = [str(bid) for bid in batch["bypassedIds"] if str(bid) not in new_eids and str(bid) < max_new_id]
            if rem_byp:
                new["bypassedIds"] = rem_byp
        new["left_out"] = [*batch.get("left_out", []), *new["left_out"]]
        if new.get("base") != batch.get("base"):
            # A main moved while this batch was being judged: the smaller batch stands on other ground than the one
            # that failed, so its passing may be main's doing. The changes set aside are marked, never left out.
            probe = dict(probe, confirmed=False)
        new["probe"] = probe
        # Probing a peeled subset removes suspected entries to confirm whether a failing check now passes; never
        # downgrade a "full" batch (or narrow a scoped gate union) during a probe, or the failing check is skipped.
        if (batch.get("scope") or {}).get("tier") == "full" or (new.get("scope") or {}).get("tier") == "scoped":
            new["scope"] = {"tier": "full", "reason": "probing failure on peeled batch",
                            "changedApp": [], "changedSite": [], "gates": [], "scopeHash": "",
                            **_keep_footprint(new.get("scope"))}
        if new["entries"]:
            RL.renew(cwd, quiet=True, extra=_lock_extra(cwd, new))
    except BaseException:
        _give_up(cwd, batch["lockId"])
        raise
    if not new["entries"]:
        _give_up(cwd, batch["lockId"])
        return new
    _write_local_json(cwd, BATCH_FILE, new)
    # Last, once the batch on record is the smaller one: a mark left behind by a command cut off here only makes the
    # change read "in the batch" until the lock is given back; taken off first, a cut-off command would leave a batch
    # on record that still ships the change with nothing in the line saying so.
    for eid in sorted(gone):
        _set_fields(cwd, eid, {"batch": None},
                    only_if=lambda x: x.get("state") == "waiting" and (x.get("batch") or {}).get("lockId") == batch["lockId"])
    if not quiet:
        _print_batch(cwd, app, new)
    return new


def _probe_answered(cwd: Path, batch: dict, say) -> None:
    """The check that failed has now passed without the changes set aside (_peel): the cause is among them.
      - One change was set aside (or one stack of changes built on each other), after a failure seen twice with it in
        the batch: it is left out with the reason, like any dropped change (of a stack, the last one: `drop`'s rule).
      - Several were set aside, or the failure was seen once: nobody is blamed. They stay in line, marked
        (`probeHint`) so that the next batch that fails a shared check sets them aside first.
    Written under the batch's lock, before its deploy: the batch that goes on holds none of their commits."""
    probe = batch.get("probe") or {}
    peeled = list(probe.get("peeled") or [])
    if not peeled:
        return
    label = str(probe.get("label") or probe.get("sig") or "a shared check")
    now = RL._iso(RL._now())

    def as_set_aside(e: dict):  # still the entry that was in the batch: waiting, the same commits
        return lambda x: (x.get("state") == "waiting"
                          and all((x.get(k) or {}).get("sha") == (e.get(k) or {}).get("sha") for k in ("app", "site")))

    blamed = peeled[-1]["id"] if probe.get("confirmed") and probe.get("units") == 1 else ""
    if blamed:
        app = app_root(cwd)
        sig = str(probe.get("sig") or "")
        if sig.startswith("sync:"):
            # The gate must still be part of this smaller batch: when it came with a change that was set aside,
            # sync_app.py skips it and "passes", which says nothing about who broke it.
            repo_k, _, rel_k = sig[5:].partition("/")
            listed = {(r, s) for r, s, _i in _sync_gate_sets_for_lead(cwd)[1]}
            if (batch.get("scope") or {}).get("tier") == "scoped":
                scoped_pairs = {(r, s) for r, s, _i in ((batch.get("scope") or {}).get("gates") or ())}
                listed = listed & scoped_pairs if listed else scoped_pairs
            if not ((app if repo_k == "isabi-app" else cwd) / rel_k).is_file() or (listed and (repo_k, rel_k) not in listed):
                blamed = ""
        for kind, repo in (("app", app), ("site", cwd)):
            # ...and nothing of the change may be in the batch that goes on (it would ship as a left-out change).
            sha = (peeled[-1].get(kind) or {}).get("sha")
            if sha and _known_commit(repo, sha) and not RL._in(repo, sha, f"{RL.REMOTE}/main") and RL._in(repo, sha, "HEAD"):
                blamed = ""
    left: list[str] = []
    for e in peeled:
        if e["id"] == blamed:
            why = f"gates failed in the batch: {label} failed with this change in the batch and passed without it"
            if _set_fields(cwd, e["id"], {"state": "left_out", "note": why, "gateFailed": True, "leftOutBy": batch["holder"],
                                          "leftOutLockId": batch["lockId"], "leftOutAt": now, "batch": None,
                                          "probeHint": None}, only_if=as_set_aside(e)) is not None:
                batch.setdefault("left_out", []).append({"id": e["id"], "holder": e.get("holder"),
                                                         "summary": e.get("summary"), "why": why})
                left.append(e["id"])
                say(f"[lead] {label} passes without {e['id']} ({e.get('holder')}: {str(e.get('summary') or '')[:80]}): left out")
        else:
            _set_fields(cwd, e["id"], {"probeHint": {"sig": probe.get("sig"), "at": now}}, only_if=as_set_aside(e))
    if not left:
        say(f"[lead] {label} passes without {', '.join(e['id'] for e in peeled)}: the cause is among them; nobody is "
            "left out, they stay in line and are checked first next time")
    _log_event("left_out" if left else "undecided", batch, sig=probe.get("sig"), ids=[e["id"] for e in peeled], leftOut=left)
    batch.pop("probe", None)
    _write_local_json(cwd, BATCH_FILE, batch)


def _resolve_release_log_path(cwd: Path) -> tuple[Path | None, bool]:
    """Return (path, explicit) for ISABICommandReleasesReference.md, or (None, False) when disabled/offline test."""
    raw = os.environ.get(RELEASE_LOG_ENV, "").strip()
    if raw:
        if raw.lower() in ("0", "off", "false", "none"):
            return None, False
        return Path(raw), True
    origin = _out(["remote", "get-url", RL.REMOTE], cwd, check=False)
    is_real_remote = RL._release_backend(cwd) == "cloudflare" or origin.startswith(("https://", "http://", "git@", "ssh://"))
    if not is_real_remote:
        return None, False
    p = Path.home() / "bhfirms" / "memory" / "ISABICommandReleasesReference.md"
    return (p if p.is_file() else None), False


def _sanitize_anchors_for_done(text: str, tokens: set[str], routes: set[str]) -> str:
    def repl(m: re.Match[str]) -> str:
        id_name, cond = m.group(1), m.group(2)
        if _is_non_dom_log_token(id_name):
            return m.group(0)
        if id_name not in tokens:
            return f"`{id_name}`"
        if not cond and id_name not in routes:
            return f"`#{id_name}:conditional`"
        return m.group(0)
    return _LOG_ID_RE.sub(repl, text)


def _truncate_utf8_clean(text: str, max_bytes: int) -> str:
    raw = text.encode("utf-8")
    if len(raw) <= max_bytes:
        return text
    budget = max(16, max_bytes - 3)
    cut = raw[:budget].decode("utf-8", errors="ignore").rstrip()
    if cut.count("`") % 2 == 1:
        tick = cut.rfind("`")
        if tick > 0:
            cut = cut[:tick].rstrip()
    return cut + "..."


def _clean_bold_text(text: str) -> str:
    return _normalize_log_text(text).replace("**", "")


def _entry_branch_label(e: dict) -> str:
    ab = str((e.get("app") or {}).get("branch") or "").strip()
    sb = str((e.get("site") or {}).get("branch") or "").strip()
    if ab and sb and sb == f"{ab}-site":
        return ab
    return ", ".join(x for x in (ab, sb) if x) or str(e.get("id") or "?")


def _entry_gate_suffix(e: dict, body: str) -> str:
    extra: list[str] = []
    for g in e.get("gates") or []:
        spec = _canonical_gate_spec(str(g))
        name = Path(spec[1]).name if spec else ""
        if name and name not in body and name not in extra:
            extra.append(name)
    return f" (gates: {', '.join(f'`{g}`' for g in extra)})" if extra else ""


def _format_batch_release_log_lines(cwd: Path, app: Path, batch: dict, entries: list[dict],
                                    *, shell: str, site_tip: str, app_tip: str) -> list[str]:
    date_str = RL._now().strftime("%Y-%m-%d")
    site_sha = site_tip[:7]
    app_sha = app_tip[:7] if shell else ""
    repo_stamp = f"`HusseinBdeir/isabi` `{site_sha}` / `isabi-app` `{app_sha}`" if shell else f"`HusseinBdeir/isabi` `{site_sha}`"
    has_anchors = any(_LOG_ID_RE.search(str(e.get(k) or "")) for e in entries for k in ("summary", "logNote"))
    tokens, routes = (_web_bundle_tokens_and_routes(cwd, app, site_ref=site_tip, app_ref=app_tip)
                      if has_anchors else (set(), set()))

    def body_for(e: dict) -> tuple[str, str]:
        raw_sum = _normalize_log_text(e.get("summary") or e["id"])
        raw_note = _normalize_log_text(e.get("logNote") or "")
        safe_sum = _sanitize_anchors_for_done(raw_sum, tokens, routes) if has_anchors else raw_sum
        safe_note = _sanitize_anchors_for_done(raw_note, tokens, routes) if (has_anchors and raw_note) else raw_note
        if safe_note:
            if safe_note.lower().startswith(safe_sum.lower()[:40]):
                combined = safe_note
            else:
                combined = f"{safe_sum} - {safe_note}"
        else:
            combined = safe_sum
        combined += _entry_gate_suffix(e, combined)
        return safe_sum, combined

    prepared = [(e, *body_for(e)) for e in entries]
    overview = _truncate_utf8_clean(
        "; ".join(_truncate_utf8_clean(_clean_bold_text(safe_sum), 70) for _e, safe_sum, _body in prepared),
        400,
    )

    if not shell:
        live_ver = live_shell_version() or shell_ver_of(_blob(cwd, f"{RL.REMOTE}/main:{SITE_GENERATED_DIR}/sw.js")) or "?"
        if len(prepared) == 1:
            e, safe_sum, body = prepared[0]
            title = _truncate_utf8_clean(_clean_bold_text(safe_sum).rstrip(".:;"), 100)
            prov = _clean_bold_text(e.get("holder") or "?")
            prefix = f"- **Site / release update, no shell change (live stays v{live_ver}): {title} ({repo_stamp}, {date_str}; {prov}, `{e['id']}`):** "
            return [_truncate_utf8_clean(prefix + body, MAX_RELEASE_LOG_LINE_BYTES)]
        leader = _clean_bold_text(batch.get("holder") or "?")
        hdr = f"- **Site / release update, no shell change (live stays v{live_ver}), batch of {len(prepared)} ({repo_stamp}, {date_str}, led by {leader}):** {overview}"
        lines = [_truncate_utf8_clean(hdr, MAX_RELEASE_LOG_LINE_BYTES)]
        for e, _safe_sum, body in prepared:
            lbl = _clean_bold_text(_entry_branch_label(e))
            who = _clean_bold_text(e.get("holder") or "?")
            lines.append(_truncate_utf8_clean(f"  - **{lbl} ({who}, `{e['id']}`):** {body}", MAX_RELEASE_LOG_LINE_BYTES))
        return lines

    if len(prepared) == 1:
        e, safe_sum, body = prepared[0]
        title = _truncate_utf8_clean(_clean_bold_text(safe_sum).rstrip(".:;"), 110)
        prov = _clean_bold_text(e.get("holder") or "?")
        prefix = f"- **v{shell} {title} ({repo_stamp}, {date_str}; {prov}, `{e['id']}`):** "
        return [_truncate_utf8_clean(prefix + body, MAX_RELEASE_LOG_LINE_BYTES)]

    leader = _clean_bold_text(batch.get("holder") or "?")
    hdr = f"- **v{shell} Batch of {len(prepared)} ({repo_stamp}, {date_str}, led by {leader}):** {overview}"
    lines = [_truncate_utf8_clean(hdr, MAX_RELEASE_LOG_LINE_BYTES)]
    for e, _safe_sum, body in prepared:
        lbl = _clean_bold_text(_entry_branch_label(e))
        who = _clean_bold_text(e.get("holder") or "?")
        lines.append(_truncate_utf8_clean(f"  - **{lbl} ({who}, `{e['id']}`):** {body}", MAX_RELEASE_LOG_LINE_BYTES))
    return lines


def _acquire_release_log_lock(lock_path: Path, timeout_s: float = 3.0) -> bool:
    deadline = _mono() + timeout_s
    while True:
        try:
            fd = os.open(str(lock_path), os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            os.close(fd)
            return True
        except FileExistsError:
            try:
                if time.time() - lock_path.stat().st_mtime > 120:
                    lock_path.unlink(missing_ok=True)
                    continue
            except OSError:
                pass
            if _mono() >= deadline:
                return False
            _sleep(0.1)
        except OSError:
            return False


def _write_batch_release_log(cwd: Path, app: Path, batch: dict, entries: list[dict],
                             *, shell: str, site_tip: str, app_tip: str, quiet: bool = False) -> bool:
    lock_path: Path | None = None
    lock_acquired = False
    log_path: Path | None = None
    try:
        log_path, explicit = _resolve_release_log_path(cwd)
        if log_path is None:
            return False
        if not log_path.is_file():
            if explicit and not quiet:
                print(f"WARN: release log file not found at {log_path}; skipping auto-log.", file=sys.stderr)
            return False
        lock_path = log_path.parent / RELEASE_LOG_LOCK_NAME
        if not _acquire_release_log_lock(lock_path):
            if not quiet:
                print(f"WARN: could not acquire {lock_path.name}; skipping auto-log.", file=sys.stderr)
            return False
        lock_acquired = True
        raw = log_path.read_bytes()
        nl = "\r\n" if b"\r\n" in raw else "\n"
        text = raw.decode("utf-8")
        lines = text.splitlines()
        band_idx = next(
            (i for i, ln in enumerate(lines) if ln.startswith("## ") and not ln.startswith("## Subsystem index")),
            -1,
        )
        if band_idx < 0:
            if not quiet:
                print(f"WARN: no release band heading in {log_path}; skipping auto-log.", file=sys.stderr)
            return False
        next_band = next((i for i in range(band_idx + 1, len(lines)) if lines[i].startswith("## ")), len(lines))
        site_tag = f"`{site_tip[:7]}`"
        eids = [str(e.get("id") or "") for e in entries if e.get("id")]
        shell_pfx = f"- **v{shell} " if shell else ""
        for idx in range(band_idx + 1, next_band):
            ln = lines[idx]
            if not ln.startswith("- **"):
                continue
            if site_tag in ln:
                return True
            if shell_pfx and ln.startswith(shell_pfx) and eids:
                end_blk = idx + 1
                while end_blk < next_band and not lines[end_blk].startswith("- **"):
                    end_blk += 1
                blk = "\n".join(lines[idx:end_blk])
                if all(eid in blk for eid in eids):
                    return True

        new_lines = _format_batch_release_log_lines(
            cwd, app, batch, entries, shell=shell, site_tip=site_tip, app_tip=app_tip,
        )
        ins = band_idx + 1
        while ins < len(lines) and lines[ins] == "":
            ins += 1
        insert_block = list(new_lines)
        if ins < len(lines) and lines[ins] != "":
            insert_block.append("")
        out_lines = lines[:ins] + insert_block + lines[ins:]
        out_text = nl.join(out_lines) + (nl if text.endswith(("\n", "\r\n")) or not out_lines else "")
        fd, tmp_name = tempfile.mkstemp(prefix=".isabi-rellog-", dir=str(log_path.parent))
        try:
            with os.fdopen(fd, "wb") as fh:
                fh.write(out_text.encode("utf-8"))
            os.replace(tmp_name, log_path)
        except BaseException:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
            raise
        return True
    except (OSError, UnicodeError, ValueError, RL.LockError, subprocess.SubprocessError) as exc:
        if not quiet:
            where = str(log_path) if log_path is not None else "release log"
            print(f"WARN: could not update {where} ({exc}); skipping auto-log.", file=sys.stderr)
        return False
    finally:
        if lock_acquired and lock_path is not None:
            try:
                lock_path.unlink(missing_ok=True)
            except OSError:
                pass


def _cleanup_shipped_wt_branches(
    cwd: Path,
    app: Path,
    batch: dict,
    live_by_id: dict[str, dict],
    *,
    quiet: bool = False,
) -> dict[str, list[str]]:
    """Best-effort batched lease-guarded deletion of shipped `wt/*` refs on `origin` and `github`."""
    if os.environ.get(PRUNE_SHIPPED_WT_ENV, "").strip().lower() in ("off", "0", "false", "no"):
        return {}
    entries = [e for e in (batch.get("entries") or []) if isinstance(e, dict)]
    if not entries:
        return {}
    if not live_by_id:
        try:
            live_by_id = {e["id"]: e for e in read_line(cwd) if e.get("id")}
        except RL.LockError as exc:
            if not quiet:
                print(f"WARN: could not read release line before pruning shipped wt/* ({exc})", file=sys.stderr)
            return {}
    shipped_ids = {str(e.get("id") or "") for e in entries if e.get("id")}
    active_other: set[tuple[str, str]] = set()
    for ent in live_by_id.values():
        if not isinstance(ent, dict) or str(ent.get("id") or "") in shipped_ids:
            continue
        if ent.get("state") not in ("waiting", "left_out"):
            continue
        for kind, rlbl in (("app", "isabi-app"), ("site", "isabi")):
            b = RL._normalize_wt_branch((ent.get(kind) or {}).get("branch") or "")
            if b:
                active_other.add((rlbl, b))

    pruned: dict[str, list[str]] = {}
    for kind, repo, rlbl in (("app", app, "isabi-app"), ("site", cwd, "isabi")):
        raw_targets: list[tuple[str, str]] = []
        for e in entries:
            part = e.get(kind) or {}
            b = RL._normalize_wt_branch(part.get("branch") or "")
            sha = str(part.get("sha") or "").strip()
            if b and sha and (rlbl, b) not in active_other:
                raw_targets.append((b, sha))
        if not raw_targets:
            continue
        try:
            dirty_or_ahead = RL._protected_worktree_branches(repo)
            targets = [(b, sha) for b, sha in raw_targets if b not in dirty_or_ahead]
            if not targets:
                continue
            res = RL.delete_remote_wt_branches(repo, targets, remote=RL.REMOTE, mirror_github=True)
            if res.get("deleted"):
                pruned[rlbl] = res["deleted"]
        except Exception as exc:
            if not quiet:
                print(f"WARN: could not prune shipped origin/wt/* in {rlbl} ({exc})", file=sys.stderr)
    return pruned


def done(cwd: Path = ISABI_ROOT, *, quiet: bool = False) -> dict:
    """After deploy and push of both mains: remove the shipped entries from the line, then give the lock back."""
    batch, lock = _leading(cwd)
    app = app_root(cwd)
    for repo in (cwd, app):
        _fetch_main(repo)
    missing = []
    for e in batch["entries"]:
        for kind, repo, label in (("app", app, "isabi-app"), ("site", cwd, "isabi")):
            sha = (e.get(kind) or {}).get("sha")
            if sha and not RL._in(repo, sha, f"{RL.REMOTE}/main"):
                missing.append(f"{label} {sha[:7]} ({e.get('summary')})")
    if batch.get("shell"):
        main_ver = shell_ver_of(_blob(app, f"{RL.REMOTE}/main:sw.js"))
        if not main_ver or _vt(main_ver) < _vt(batch["shell"]):
            missing.append(f"isabi-app main is at shell v{main_ver or '?'}, not v{batch['shell']}")
        site_ver = shell_ver_of(_blob(cwd, f"{RL.REMOTE}/main:app/sw.js"))
        if not site_ver or _vt(site_ver) < _vt(batch["shell"]):
            missing.append(f"isabi main carries shell v{site_ver or '?'}, not v{batch['shell']} (sync_app.py + commit + push)")
    if missing:
        raise BatchError("not on origin/main yet: " + "; ".join(missing) + ". Push isabi-app, then isabi "
                         "(git push origin HEAD:main), then run done again. The lock stays held.")
    # On main is not live. The sessions waiting on this batch are told "shipped" on the strength of these checks.
    last = RL.last_deploy(lock)
    site_tip = _out(["rev-parse", f"{RL.REMOTE}/main"], cwd)
    app_tip = _out(["rev-parse", f"{RL.REMOTE}/main"], app)
    if not last:
        raise BatchError("the batch is on main but no deploy is recorded under this lock, so nothing says it went live "
                         "(GitHub Actions no longer deploys on a push to main). Deploy it from this PC "
                         "(python build/deploy_cloudflare.py --pages-only), then run done again. The lock stays held.")
    if last["sha"] != site_tip and not _site_tip_is_deploy_plus_tools(cwd, str(last["sha"]), site_tip):
        # (A main that is the deployed commit plus files under build/ is what lead pushes when release tools reached
        # main while the batch was led: nothing under build/ is served, so what is live is what is on main.)
        raise BatchError(f"the last deploy under this lock is {last['sha'][:7]} but isabi origin/main is {site_tip[:7]}: what "
                         "is live is not what is on main. Deploy the commit that is on main, then run done again.")
    shell = batch.get("shell") or ""
    if shell:
        live = live_shell_version()
        if live != shell:
            raise BatchError(f"live serves shell v{live or '?'}, not v{shell}: the deploy has not gone live. Check the deploy "
                             "(release_lock.py status), then run done again. The lock stays held.")
    live_by_id: dict[str, dict] = {}
    for _rl_try in range(2):
        try:
            live_by_id = {e["id"]: e for e in read_line(cwd) if e.get("id")}
            break
        except RL.LockError:
            if _rl_try == 0:
                time.sleep(0.5)
            else:
                live_by_id = {}
                if (batch.get("scope") or {}).get("tier") == "full" and not quiet:
                    print("[done] WARN: release line unreadable while checking ancestor sweep debt.", flush=True)
    log_entries = []
    for e in batch["entries"]:
        cur = live_by_id.get(e["id"])
        if cur and cur.get("logNote") and not e.get("logNote"):
            merged_e = dict(e, logNote=cur["logNote"])
        else:
            merged_e = dict(e)
        log_entries.append(merged_e)
    log_written = _write_batch_release_log(
        cwd, app, batch, log_entries, shell=shell, site_tip=site_tip, app_tip=app_tip, quiet=quiet,
    )
    ids = [e["id"] for e in batch["entries"]]
    # No change is marked for a speed check any more: the post-deploy stopwatch (owner 2026-12-01) was retired on
    # 2026-12-18 (theo docs/pwa-periodic-performance.md, Wave 1) and releases trigger no timing; the THEO Hub's daily
    # PWA Speed scan owns it. None removes the field, as it always did for a change with no shell; a legacy mark an
    # older release left is cleared by `speed-retire --apply`.
    speed_check = None
    scope_obj = batch.get("scope") if isinstance(batch.get("scope"), dict) else {}
    scope_tier = str(scope_obj.get("tier") or "full")
    scope_forced_full = bool(scope_obj.get("forcedFull"))
    done_tier_plan = (
        _compute_tier_plan(cwd, batch, scope_obj, force_full=(scope_tier == "full" and scope_forced_full))
        if RS.tiers_mode() != "off"
        else None
    )
    # Only a batch that ran its tier's checks owes the sweep (a tier still in shadow ran everything); what lead
    # recorded for this very batch wins over the plan worked out again here (_tier_sweep_owed).
    owes_tier_sweep = _tier_sweep_owed(done_tier_plan, forced_full=scope_forced_full,
                                       lead_state=_local_json(cwd, LEAD_FILE), lock_id=str(batch.get("lockId") or ""))
    done_now_iso = RL._iso(RL._now())
    post_sweep_doc = (
        {
            "state": "pending",
            "siteSha": site_tip,
            "appSha": app_tip,
            **({"version": shell} if shell else {}),
            "queuedAt": done_now_iso,
        }
        if (scope_tier == "scoped" or owes_tier_sweep)
        else None
    )
    for eid in ids:
        fields = {"state": "shipped", "shippedVersion": shell, "shippedAt": done_now_iso,
                  "shippedBy": batch["holder"], "batch": None, "leftOutLockId": None,
                  "speedCheck": speed_check, "releaseScope": scope_tier,
                  **({"releaseTier": _release_tier(batch.get("scope"))} if RS.tiers_mode() != "off" else {})}
        if post_sweep_doc is not None:
            fields["postDeploySweep"] = post_sweep_doc
        if batch.get("microLane"):
            fields["microLane"] = True
        if log_written:
            fields["releaseLogWritten"] = True
        _set_fields(cwd, eid, fields, only_if=lambda x: (x.get("batch") or {}).get("lockId") == batch["lockId"])
    if post_sweep_doc is None:
        # Phase 4 Rule 1: a Shared core (full) release proves origin/main and clears ancestor sweep debt.
        cleared_label = f"v{shell}" if shell else site_tip[:7]
        done_host = socket.gethostname()
        id_set = set(ids)
        for oe_id, oe in live_by_id.items():
            if oe_id in id_set or oe.get("stopwatchClaim") or oe.get("state") != "shipped":
                continue
            ops = oe.get("postDeploySweep") if isinstance(oe.get("postDeploySweep"), dict) else None
            if not ops or ops.get("state") not in ("pending", "running", "failed"):
                continue
            if not _parts_on_main(cwd, oe, fetch=False):
                continue
            cleared_ps = {
                **ops,
                "state": "ok",
                "at": done_now_iso,
                "by": done_host,
                "sha": site_tip,
                "clearedBy": cleared_label,
            }
            _set_fields(
                cwd,
                oe_id,
                {"postDeploySweep": cleared_ps},
                only_if=lambda x: ((x.get("postDeploySweep") or {}).get("state") in ("pending", "running", "failed")),
            )
    bypassed_ids = [str(bid) for bid in (batch.get("bypassedIds") or ()) if str(bid)]
    if bypassed_ids:
        lock_id = str(batch.get("lockId") or "")
        for bid in bypassed_ids:
            for _attempt in range(4):
                try:
                    cur = _find(read_line(cwd), bid)
                except RL.LockError:
                    break
                if not cur or cur.get("state") != "waiting":
                    break
                if lock_id and cur.get("lastBypassLockId") == lock_id:
                    break
                next_count = int(cur.get("scopedBypassCount") or 0) + 1
                try:
                    updated = _update_entry(
                        cwd,
                        cur,
                        scopedBypassCount=next_count,
                        lastBypassLockId=lock_id,
                    )
                except RL.LockError:
                    break
                if updated is not None:
                    break
    _prune(cwd, batch["lockId"])
    RL.release(cwd, quiet=True)
    _write_local_json(cwd, BATCH_FILE, None)
    has_pending_sweep = (post_sweep_doc is not None) or any(
        isinstance(ent, dict)
        and ent.get("state") == "shipped"
        and isinstance(ent.get("postDeploySweep"), dict)
        and ent["postDeploySweep"].get("state") == "pending"
        for ent in live_by_id.values()
    )
    if has_pending_sweep:
        _maybe_spawn_post_sweep(cwd)
    pruned_wt = _cleanup_shipped_wt_branches(cwd, app, batch, live_by_id, quiet=quiet)
    if pruned_wt:
        batch["prunedBranches"] = pruned_wt
    batch["releaseLogWritten"] = bool(log_written)
    if not quiet:
        print(f"Batch {('v' + shell) if shell else '(no shell change)'} shipped: {len(ids)} change{'s' if len(ids) != 1 else ''}; "
              "the release lock is free.")
        for e in batch["entries"]:
            print(f"  - {e.get('summary')} ({e.get('holder')}; {_parts_text(e)})")
        for x in batch.get("left_out") or []:
            print(f"  left out, still to ship: {x.get('summary')} ({x.get('holder')}): {x['why']}")
        if pruned_wt:
            parts_txt = ", ".join(f"{k}: {', '.join(v)}" for k, v in pruned_wt.items())
            print(f"Pruned shipped remote branch(es): {parts_txt}")
        if log_written:
            print("Recorded canonical batch entry in ISABICommandReleasesReference.md.")
        else:
            print("Write ONE release log entry for this version, naming each change above.")
    return batch


def abort(cwd: Path = ISABI_ROOT, *, quiet: bool = False) -> None:
    """Give a batch up before it is live: its changes go back to waiting and the lock is released."""
    batch = _local_json(cwd, BATCH_FILE)
    if not batch:
        raise BatchError("this worktree does not lead a batch.")
    lock_sha, lock = RL.read_remote_lock(cwd)
    mine = bool(lock_sha) and RL.held_by_me(lock, cwd) and lock.get("lockId") == batch.get("lockId")
    if mine and RL.unpushed_deploys(lock, cwd):
        raise BatchError("this batch is live and not on main: it cannot be given up. Push it to main and run done, or "
                         "deploy origin/main again and release the lock by hand (release_lock.py release --force).")
    if mine:
        try:
            _unmark(cwd, batch["lockId"])
        except RL.LockError as exc:
            print(f"WARN: could not unmark the line ({str(exc).splitlines()[0]}); the marks go stale with the lock.", file=sys.stderr)
        RL.release(cwd, quiet=True)
    _reset_batch_worktrees(cwd, batch.get("branch") or "")  # whoever holds the lock now: the files here are this batch's
    _write_local_json(cwd, BATCH_FILE, None)
    if not quiet:
        print("Batch given up: its changes are back in the line" + (" and the release lock is free." if mine else
              " (the lock was already someone else's; nothing else changed)."))
        print(f"This worktree and its isabi-app are still on {batch.get('branch')}: check out your own branch again.")


def abort_by_hand(cwd: Path = ISABI_ROOT) -> None:
    """`release_batch.py abort`: a person gives the batch up. A person has looked, so the batches drive gave back here
    for a moved main (_moved_back_count) count from 0 again; drive's own aborts never clear that count."""
    abort(cwd)
    _write_local_json(cwd, MOVED_BACK_FILE, None)


# ------------------------------------------------------------------------------------------------------ preflight first
#
# Owner 2026-12-19. `ship --preflight-first` is one command for "check this change, and ship it if it passes": the
# host runs new THEO requests unless explicitly attended. Both routes use the same full preflight and join.
# A plain `preflight` still only checks and writes a ticket. No job watches for standalone tickets.
#   - What was asked for is exact commits. The request reads each branch on the remote before it starts and keeps the
#     commits in its receipt; it reads them again after the preflight, and join reads them a third time itself
#     (_intent): another commit, a branch that reached main meanwhile, or one more branch is a refusal, whatever
#     ticket those other commits may have. Never with --force or --no-ticket.
#   - One receipt per request, on this PC (SHIP_REQUEST_DIR_ENV/<token>/receipt.json), worked on by one process at a
#     time (the claim a preflight folder uses). The token is printed (REQUEST:) and given again with --request to carry
#     the same request on after a cut-off command; a second process of it waits, a token over SHIP_REQUEST_MAX_AGE_H
#     old, or one without a readable local receipt, is refused.
#   - The entry is created under the request's own id, planned and written in the receipt before the line is touched,
#     and carries the token. Once that id is planned the request never creates again: a later run only reads the line
#     (the entry is there: carry on waiting for it, whatever its state; if absent, require evidence of live delivery
#     before reporting SHIPPED). So an entry that was removed, left out or held is never put back or changed by a retry.
#   - What is in line already stays as it is: the same commits waiting with a ticket (or being checked or
#     released) are waited for as they are, with no second preflight and no change to them; another session's entry,
#     other commits of the branch, or a left-out entry is a refusal, where a plain join would replace it.
#   - Use plain ship for release tools and checks. A retry must never enter the separate tools push path.
SHIP_REQUEST_DIR_ENV = "ISABI_SHIP_REQUEST_DIR"   # where requests keep their receipts (default ~/.theo/isabi-ship-requests)
ATTEMPT_DIR_ENV = "ISABI_RELEASE_ATTEMPT_DIR"    # optional local observations, separate from request receipts
SHIP_REQUEST_RECEIPT = "receipt.json"
SHIP_REQUEST_MAX_AGE_H = 24      # a request is carried on with its token this long (a ticket's own age at a join)
SHIP_REQUEST_KEEP_DAYS = 3       # receipts older than this are cleared when a new request starts
_SHIP_REQUEST_RE = re.compile(r"^(\d{8}T\d{6}Z)-([0-9a-f]{8,32})$")
_LAST_SHIP_REQUEST: list[str] = [""]   # the token of the last ship --preflight-first (the command prints it)
SHIP_THREAD_ENV = ("THEO_SESSION_ID", "CODEX_THREAD_ID", "CLAUDE_CODE_SESSION_ID", "ANTIGRAVITY_CONVERSATION_ID")


def _ship_thread() -> str:
    """Never guess a parent from a short holder or choose between conflicting sessions."""
    ids = {os.environ[k].strip().lower() for k in SHIP_THREAD_ENV if os.environ.get(k)}
    return ids.pop() if len(ids) == 1 else ""


def _theo_ship() -> bool:
    return any(k in os.environ for k in (*SHIP_THREAD_ENV, "THEO_SESSION_PROVIDER", "CODEX_SESSION_ID"))


def _ship_request_parts(cwd: Path, app: Path, app_branch: str, site_branch: str) -> dict[str, dict]:
    """The commits the named branches hold on the remote now, as join reads them: {kind: {branch, sha}}, without a
    branch whose commit is on main already."""
    parts: dict[str, dict] = {}
    for kind, branch, repo in (("app", app_branch, app), ("site", site_branch, cwd)):
        if not branch:
            continue
        sha = _remote_branch(repo, branch, "isabi-app" if kind == "app" else "isabi")
        _fetch_main(repo)
        if not RL._in(repo, sha, f"{RL.REMOTE}/main"):
            parts[kind] = {"branch": branch.removeprefix("origin/").removeprefix("refs/heads/"), "sha": sha}
    return parts


def _request_ticket(ticket: dict | None, token: str, began: str | None) -> bool:
    """A standalone ticket can finish during an authorized request. Only its own full run counts."""
    if (not ticket or ticket.get("waived") or ticket.get("level") != "full"
            or not token or ticket.get("shipRequest") != token):
        return False
    try:
        stamps = [RL._parse_iso(str(value or "")) for value in (began, ticket.get("startedAt"), ticket.get("at"))]
        return all(stamps) and stamps[0] <= stamps[1] <= stamps[2]
    except (TypeError, ValueError):
        return False


def _ship_request_in_line(cwd: Path, parts: dict, holder: str) -> dict | None:
    """What the line already holds for these branches, before a request spends a preflight or joins. The entry to wait
    for as it is (the same commits, waiting with a ticket, being checked or being released), or None (nothing of
    the branch waits).
    Raises for what a plain join would replace or take over: a request never does."""
    lock_sha, lock, line = read_state(cwd)
    joined_here = _local_json(cwd, JOINED_FILE)
    for old in line:
        same = [k for k in parts if (old.get(k) or {}).get("branch") == parts[k]["branch"]]
        if not same or old.get("state") not in ("waiting", "left_out"):
            continue
        name = f"{old['id']} ({parts[same[0]]['branch']})"
        if old["id"] not in joined_here and old.get("holder") != holder:
            raise BatchError(f"{name} belongs to {old.get('holder', '?')}: only that session joins it again or clears it. "
                             "Nothing was checked or joined.")
        unchanged = all((old.get(k) or {}).get("sha") == (parts.get(k) or {}).get("sha") for k in ("app", "site"))
        if old.get("state") == "waiting" and unchanged:
            in_live = bool(lock_sha) and (old.get("batch") or {}).get("lockId") == lock.get("lockId")
            if old.get("ticket") or in_live or _ticket_run_live(_ticket_run(old)):
                return old
            # Do not turn a pre-existing entry into a new shipment if it is withdrawn during preflight.
            raise BatchError(f"{name} is already waiting without a ticket. Check it with ticket --id {old['id']}.")
        raise BatchError(f"{name} is {'left out' if old.get('state') == 'left_out' else 'in line with other commits'}, and a "
                         "--preflight-first request never replaces or revives an entry of its branch. Nothing was checked "
                         "or joined. Clear it first (leave --id), or use the usual preflight and ship.")
    return None


def _ship_request_prune(store: Path) -> None:
    """Receipts older than SHIP_REQUEST_KEEP_DAYS go. Best effort."""
    try:
        cutoff = time.time() - SHIP_REQUEST_KEEP_DAYS * 86400
        for d in list(store.iterdir())[:400]:
            if d.is_dir() and _SHIP_REQUEST_RE.match(d.name) and d.stat().st_mtime < cutoff \
                    and not (d / PREFLIGHT_CLAIM).exists():
                if (d / "supervise.json").exists():
                    continue  # Retain the host handoff and its terminal evidence together.
                receipt = d / SHIP_REQUEST_RECEIPT
                if not d.is_symlink() and d.resolve().parent == store.resolve() and _read_json_file(receipt).get("token") == d.name:
                    receipt.unlink()
                    d.rmdir()
    except OSError:
        pass


def _ship_preflight_first(cwd: Path, app: Path, *, holder: str, summary: str, app_branch: str, site_branch: str,
                          gates: tuple[str, ...] | list[str], solo: bool, log_note: str, change: str, windowed: bool,
                          urgent: bool, priority: bool, request: str, quiet: bool,
                          before_join=None) -> tuple[str, str, dict | None]:
    """One request of `ship --preflight-first` (see above). ("ENTRY", "", entry): the change is in line, ship carries on
    as after its join. Else (state, message, None): WAITING (another process works on this request, the PC is on
    battery, or its preflight never got the browser slot: receipt preflight SLOT_TIMEOUT), FAILED / CLASH (its
    preflight; nothing was joined), SHIPPED / GONE (an earlier run of this request joined it, and the entry has left
    the line). Raises BatchError for a refusal: nothing was joined. `before_join`: see _ship_request_run."""
    now = RL._now()
    token = "".join(str(request or "").split())
    given = bool(token)
    if not given:
        token = f"{now.strftime('%Y%m%dT%H%M%SZ')}-{uuid.uuid4().hex[:12]}"
    m = _SHIP_REQUEST_RE.match(token)
    try:
        made = dt.datetime.strptime(m.group(1), "%Y%m%dT%H%M%SZ").replace(tzinfo=dt.timezone.utc) if m else None
    except ValueError:
        made = None
    if made is None:
        raise BatchError("--request takes the token a --preflight-first ship printed (REQUEST: <UTC time>-<hex>).")
    age_s = ((now if now.tzinfo is not None else now.replace(tzinfo=dt.timezone.utc)) - made).total_seconds()
    if not -300 <= age_s <= SHIP_REQUEST_MAX_AGE_H * 3600:   # noqa: PLR2004
        how_old = "dated in the future" if age_s < 0 else f"over {SHIP_REQUEST_MAX_AGE_H} hours old"
        raise BatchError(f"request {token} is not carried on: its token is {how_old}. See status for what is in line, "
                         "and start a new request (the same command without --request).")
    store = _store_dir(SHIP_REQUEST_DIR_ENV, "isabi-ship-requests")
    req_dir = store / token
    if given and before_join is None and ((req_dir / "supervise.json").exists()
                                          or (req_dir / "review.json").exists()
                                          or _read_json_file(req_dir / SHIP_REQUEST_RECEIPT).get("commandDigest")):
        raise BatchError("The host owns this request. Check release_continuity.py status before any further action.")
    if given and not _read_json_file(req_dir / SHIP_REQUEST_RECEIPT):
        raise BatchError(f"request {token} has no readable receipt on this PC. Check the original checkout and queue.")
    _LAST_SHIP_REQUEST[0] = token
    if not given:
        _ship_request_prune(store)
    req_dir.mkdir(parents=True, exist_ok=True)
    claim = req_dir / PREFLIGHT_CLAIM
    try:
        _preflight_claim(req_dir, request=True)   # one process per request on this PC; a claim left by a process that is gone is taken over
    except BatchError:
        _host, other_pid = _claim_owner(_read_json_file(claim))
        return "WAITING", (f"request {token} is being worked on here already (process {other_pid or '?'}): nothing is "
                           f"started twice. Run the same command with --request {token} again to see how it ended."), None
    try:
        return _ship_request_run(cwd, app, token, req_dir / SHIP_REQUEST_RECEIPT, holder=holder, summary=summary,
                                 app_branch=app_branch, site_branch=site_branch, gates=gates, solo=solo, log_note=log_note,
                                 change=change, windowed=windowed, urgent=urgent, priority=priority, quiet=quiet,
                                 before_join=before_join)
    finally:
        with contextlib.suppress(OSError):
            if _claim_owner(_read_json_file(claim)) == (socket.gethostname(), os.getpid()):
                claim.unlink()


def _ship_request_intent(*, holder: str, app_branch: str, site_branch: str, gates: tuple[str, ...] | list[str],
                         solo: bool, priority: bool, windowed: bool, urgent: bool, change: str, **ignored) -> str:
    """The receipt's `intent`: the hash of what a request was made with, so a token only carries on the command it was
    printed for. release_continuity.py submit writes the same value (summary and log_note are not part of it)."""
    return hashlib.sha256(json.dumps(
        [str(holder or "").strip(), str(app_branch or "").removeprefix("origin/").removeprefix("refs/heads/"),
         str(site_branch or "").removeprefix("origin/").removeprefix("refs/heads/"), sorted(str(g) for g in gates or ()),
         bool(solo), bool(priority), bool(windowed), bool(urgent), str(change or "").strip().lower()]).encode()).hexdigest()[:16]


def _observed_preflight(cwd: Path, *, attempt_entry: str = "", attempt_route: str = "ship",
                        retry: bool = False, **kwargs) -> tuple[str, str]:
    """Optional local timing for original ship attempts and subsequent queue rechecks.

    Only the preflight decides the result. The observation never writes to the
    receipt, ticket or queue, even if interrupted between the two events.
    """
    directory = os.environ.get(ATTEMPT_DIR_ENV, "")
    request = kwargs.get("_request_token", "")
    if not directory:
        return preflight(cwd, **kwargs)
    try:
        from release_replay.attempts import record

        root = Path(directory)
        receipts = _store_dir(SHIP_REQUEST_DIR_ENV, "isabi-ship-requests")
        if not root.is_absolute() or root.resolve().is_relative_to(receipts.resolve()):
            raise ValueError("attempts need a separate absolute directory")
        attempt = uuid.uuid4().hex
    except Exception:  # Best effort even on hosts without the optional reader.
        return preflight(cwd, **kwargs)

    def note(outcome: str, reason: str = "") -> None:
        try:
            record(root, request=request or (attempt if not attempt_entry else ""), entry=attempt_entry,
                   attempt=attempt, route=attempt_route, stage="recheck" if retry else "preflight",
                   outcome=outcome, reason=reason, at=RL._iso(RL._now()))
        except Exception:  # A failed diagnostic write must never affect release or resume.
            pass

    note("START")
    outcome, reason = "INTERRUPTED", ""
    try:
        result = preflight(cwd, **kwargs)
        outcome = result[0]
        if outcome == "FAILED":
            reason = "gate_exit" if isinstance(result[1], str) and "failed (exit " in result[1] else "step_error"
        return result
    except BatchError:
        outcome, reason = "ERROR", "refused"
        raise
    except Exception:
        outcome = "ERROR"  # reserve INTERRUPTED for cancellation or exit
        raise
    finally:
        note(outcome, reason)


def _ship_request_run(cwd: Path, app: Path, token: str, receipt: Path, *, holder: str, summary: str, app_branch: str,
                      site_branch: str, gates: tuple[str, ...] | list[str], solo: bool, log_note: str, change: str,
                      windowed: bool, urgent: bool, priority: bool, quiet: bool,
                      before_join=None) -> tuple[str, str, dict | None]:
    """The steps of one request, under its claim. The receipt is written before each step that the next run must know
    of, so a run cut off anywhere is carried on, or ended, from what the receipt and the line say.
    `before_join` (release_continuity.py only): a callable giving a context manager, entered before the join is planned
    in the receipt and left once the join is recorded; it may raise to stop the join (cancelled under its lock).
    Without it (every other caller) the join is as before."""
    def say(text: str) -> None:
        if not quiet:
            print(text, flush=True)

    def iso() -> str:
        return RL._iso(RL._now())

    rc = _read_json_file(receipt)
    if not rc and receipt.exists():
        raise BatchError("Unreadable shipment receipt. Check the original request and queue.")

    def keep(**more) -> None:
        nonlocal rc
        rc = {k: v for k, v in {**rc, **more}.items() if v is not None}
        _write_json_atomic(receipt, rc)

    def ended(state: str, why: str) -> None:
        keep(stage="ENDED", ended={"state": state, "at": iso(), "why": why})
        _log_event("preflight_first", {"lockId": "", "holder": holder, "version": ""}, request=token, cat=why,
                   stage=state, requestedAt=rc.get("requestedAt"), preflightStartAt=rc.get("preflightStartAt"),
                   preflightEndAt=rc.get("preflightEndAt"), runner=RUNNER_HASH)

    again = "Start a new request if it should still ship (the same command without --request)."
    intent = _ship_request_intent(holder=holder, app_branch=app_branch, site_branch=site_branch, gates=gates, solo=solo,
                                  priority=priority, windowed=windowed, urgent=urgent, change=change)
    if rc and (rc.get("v") != 1 or rc.get("token") != token or not isinstance(rc.get("parts"), dict)):
        raise BatchError(f"the receipt of request {token} cannot be read ({receipt}): nothing is done from it. {again}")
    if rc and rc.get("intent") != intent:
        raise BatchError(f"request {token} was made with another command (holder, branches, gates or flags differ): a "
                         "token only carries on the request it was printed for.")

    # 1. A request that reached its join only reads the line from then on: nothing is created a second time.
    if rc.get("entryId"):
        there = next((e for e in read_line(cwd) if e["id"] == rc["entryId"]), None)
        if there is not None:
            if (_intent_parts_moved(rc["parts"], there)
                    or (not rc.get("adopted") and (there.get("request") or {}).get("token") != token)):
                raise BatchError("The recorded queue entry no longer matches this shipment request.")
            if there.get("state") == "waiting" and not rc.get("joinedAt"):
                keep(stage="JOINED", joinedAt=iso())
            say(f"REQUEST: {token} joined {there['id']} already ({there.get('state')}): nothing is joined again.")
            return "ENTRY", "", there
        if _parts_on_main(cwd, rc["parts"]):
            # An interrupted publication may have advanced main before verification.
            _, lock = RL.read_remote_lock(cwd)
            live, _ = _live_evidence(cwd, rc["parts"], (lock or {}).get("deployed") or [])
            if not live:
                return "WAITING", f"Request {token} is on main. Live delivery is unconfirmed. Nothing was requeued.", None
            if not rc.get("ended"):
                ended("SHIPPED", "verified_after_removal")
            return "SHIPPED", f"Request {token} is on main and live. Nothing was requeued.", None
        if not rc.get("ended"):
            ended("GONE", "entry_absent")
        return "GONE", (f"request {token}: its entry {rc['entryId']} is not in the line "
                        f"({'removed or cleared since it joined' if rc.get('joinedAt') else 'its join was cut off, and nothing of it is there'}), "
                        f"and a request never joins a second time. {again}"), None

    # 2. A request that ended is not done again.
    if isinstance(rc.get("ended"), dict):
        end_state, end_at = str(rc["ended"].get("state") or ""), str(rc["ended"].get("at") or "?")
        text = f"request {token} ended at {end_at} ({rc['ended'].get('why') or end_state}): nothing is done again for it. {again}"
        if end_state in ("FAILED", "CLASH"):
            return end_state, text, None
        raise BatchError(text)

    # 3. Authorization: the exact commits the branches hold on the remote, and the line as it is.
    parts_now = _ship_request_parts(cwd, app, app_branch, site_branch)
    if not rc:
        if not parts_now:
            raise BatchError("everything named is already on origin/main: nothing to release.")
        if _tools_lane_by_name(cwd, parts_now):
            raise BatchError("For a tools-only change use plain ship. The tools lane checks it before pushing.")
        waits = _ship_request_in_line(cwd, parts_now, holder)
        owner = _ship_thread()
        keep(v=1, token=token, intent=intent, requestedAt=iso(), parts=parts_now, stage="AUTHORIZED",
             ownerThread=owner if re.fullmatch(r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}", owner) else None)
        say(f"REQUEST: {token} (" + "; ".join(f"{'isabi-app' if k == 'app' else 'isabi'} {p['branch']} at {p['sha'][:7]}"
                                              for k, p in parts_now.items())
            + f"). If this command is cut off, run it again with --request {token}: the same request carries on.")
    else:
        moved = _intent_parts_moved(rc["parts"], parts_now)
        if moved:
            ended("REFUSED", "branch_moved")
            raise BatchError(f"nothing was joined: {moved}. Request {token} was for those exact commits. {again}")
        waits = _ship_request_in_line(cwd, rc["parts"], holder)
    want = rc["parts"]
    if waits is not None:
        if before_join:
            raise BatchError("Another entry owns this change. Reconcile it before requesting a release.")
        if (_intent_parts_moved(want, waits)
                or set(_validate_join_gates(gates, cwd=cwd, has_app=bool(app_branch))) - set(waits.get("gates") or [])
                or (solo and not waits.get("solo")) or (priority and not _priority(waits))
                or (windowed and not waits.get("windowed"))):
            raise BatchError("A queued change has different controls or checks. Resolve that entry first.")
        keep(stage="JOINED", entryId=waits["id"], adopted=True, joinedAt=iso())
        say(f"REQUEST: {token}: {waits['id']} is in line with these commits already: it is waited for as it is (no second "
            "preflight, nothing changed on it).")
        return "ENTRY", "", waits

    # 4. Its own full preflight (the existing one), unless this request's ticket is on record: a run cut off after it.
    # Only a ticket written since this request's own preflight was started (the receipt says when): a request that has
    # not started one yet always runs it, however fresh a ticket of these commits already is.
    t_have = _read_json_file(_ticket_path(want))
    if not (t_have.get("v") == STORE_V and _request_ticket(t_have, token, rc.get("preflightStartAt"))
            and all(str(t_have.get(k) or "") == str((want.get(k) or {}).get("sha") or "") for k in ("app", "site"))):
        keep(stage="PREFLIGHT", preflightStartAt=iso(), preflightEndAt=None, preflight=None)
        state, msg = _observed_preflight(cwd, holder=holder, summary=summary, app_branch=app_branch, site_branch=site_branch,
                               gates=gates, full=True, quiet=quiet, log_note=log_note, change=change, priority=priority,
                               tools_lane=False, _request_token=token, **({"_host_request": True} if before_join else {}))
        keep(preflightEndAt=iso(), preflight=state)
        if state == "BATTERY":
            return "WAITING", f"{msg} Nothing was joined. On AC, run the same command with --request {token}.", None
        if state == "SLOT_TIMEOUT":   # never admitted to the browser slot, so nothing was judged: the request is not over
            return "WAITING", (f"{msg} Nothing was joined. Once the browser slot is free, run the same command with "
                               f"--request {token}."), None
        if state == "NOTHING":
            ended("REFUSED", "on_main")
            raise BatchError("everything named is already on origin/main: nothing to release.")
        if state != "PASSED":
            ended(state if state in ("FAILED", "CLASH") else "FAILED", "preflight")
            return (state if state in ("FAILED", "CLASH") else "FAILED"), f"{msg} Nothing was joined: request {token} ends here.", None
    keep(stage="TICKET")

    # 5. Authorization again, on the branches as they are after the checks (join reads them once more itself).
    moved = _intent_parts_moved(want, _ship_request_parts(cwd, app, app_branch, site_branch))
    if moved:
        ended("REFUSED", "branch_moved")
        raise BatchError(f"nothing was joined: {moved}. The checks ran on the commits request {token} was for, and the "
                         f"branch is not at them any more. {again}")

    # 6. The join, under the request's own id, planned in the receipt before the line is written. A supervised request
    # (release_continuity.py) plans and writes it inside its caller's before_join, which may stop it there.
    with (before_join() if before_join else contextlib.nullcontext()) as before_write:
        def bind(entry):
            # A process can die between the queue CAS and JOINED. Persist the expected row first, under join.lock.
            review = before_write(entry)
            keep(publication=review)
            return review

        plan = {"token": token, "requestedAt": str(rc.get("requestedAt") or ""), "parts": want,
                "before_write": bind if before_write else None,
                "preflightStartAt": rc["preflightStartAt"],
                "entryId": f"{RL._now().strftime('%Y%m%dT%H%M%SZ')}-{hashlib.sha256(token.encode()).hexdigest()[:12]}"}
        keep(stage="JOINING", entryId=plan["entryId"], joinPlannedAt=iso())
        try:
            entry = join(cwd, holder=holder, summary=summary, app_branch=app_branch, site_branch=site_branch, gates=gates,
                         quiet=quiet, solo=solo, log_note=log_note, change=change, windowed=windowed, urgent=urgent,
                         priority=priority, _intent=plan)
        except RL.LockError:
            if not plan.get("writing"):   # refused before the line was written: the plan is taken back, nothing is in doubt
                keep(stage="TICKET", entryId=None, joinPlannedAt=None, publication=None)
            raise
        keep(stage="JOINED", entryId=entry["id"], joinedAt=iso(),
             adopted=True if (entry.get("request") or {}).get("token") != token else None)
    _log_event("preflight_first", {"lockId": "", "holder": holder, "version": ""}, ids=[entry["id"]], request=token,
               stage="JOINED", requestedAt=rc.get("requestedAt"), preflightStartAt=rc.get("preflightStartAt"),
               preflightEndAt=rc.get("preflightEndAt"), joinedAt=rc.get("joinedAt"), runner=RUNNER_HASH)
    return "ENTRY", "", entry


def ship(cwd: Path = ISABI_ROOT, *, no_ticket: str = "", holder: str, summary: str, app_branch: str = "", site_branch: str = "",
         gates: tuple[str, ...] | list[str] = (), version: str = "", wait_s: int = DEFAULT_WAIT_S, poll_s: int | None = None,
         quiet: bool = False, force: bool = False, max_changes: int | None = None,
         solo: bool = False, log_note: str = "", change: str = "", windowed: bool = False, urgent: bool = False,
         priority: bool = False, tools_lane: bool = False, preflight_first: bool = False,
         request: str = "", attended: bool = False) -> tuple[str, str, dict | None]:
    """Join the line, then lead the batch when nothing is releasing, or wait for the batch this change goes out in.
    Returns (state, message, the batch when LEADER). States: LEADER (this worktree holds the lock: run the release
    steps; the ship command starts lead for them, this function never does: see "ship leads what it takes"),
    SHIPPED (live), LEFT_OUT, GONE, WAITING (run again), TURN (too little time left to form the batch here:
    run take), WINDOWED (queued cleanly for next Asia/Beirut window or urgent batch), HALF_FORMED (run abort).
    `priority`: the owner's word that this change goes first, in a batch of its own ("owner priority jump").
    `tools_lane` (the ship command asks for it): a change of release tools and checks only is checked and pushed to
    main directly, never joining the line (see "the tools lane"); then also CLASH and FAILED (nothing was pushed),
    and SHIPPED means on main, since nothing of it is ever deployed."""
    if windowed and urgent:
        raise BatchError("--windowed and --urgent cannot be combined")
    if windowed and priority:
        raise BatchError("--windowed and --priority cannot be combined")
    if request and not preflight_first:
        raise BatchError("--request carries on a --preflight-first request: give both.")
    if request and not request.strip():
        raise BatchError("A non-empty request token is required.")
    if attended and (not preflight_first or request):
        raise BatchError("--attended is for a new foreground --preflight-first request only.")
    if preflight_first and not _tickets_on():
        raise BatchError("--preflight-first requires entry tickets.")
    if preflight_first and (force or str(no_ticket or "").strip()):
        raise BatchError("--preflight-first ships a change on its own checks: it cannot be combined with --force or "
                         "--no-ticket.")
    batch_cap(max_changes)  # a bad limit stops here, before the change joins the line
    _validate_join_gates(gates, cwd=cwd, has_app=bool(app_branch))
    app = app_root(cwd)
    # First of all: is the release already this worktree's own? (Its tree is then on the batch branch, maybe with
    # sync_app.py output in it, and must not be asked to be clean.)
    _LAST_SHIP_ENTRY_ID[0] = ""
    _LAST_SHIP_TOOLS_LANE[0] = False
    _LAST_SHIP_TOOK[0] = False
    _LAST_SHIP_REQUEST[0] = ""
    if preflight_first and not request and not attended and _theo_ship():
        # Decide before looking for a local leader. Registration can never take a lock or start a lead.
        import release_continuity as continuity

        if version or max_changes is not None or cwd.resolve() != continuity.ROOT.resolve():
            raise BatchError("Unsupported supervised checkout or leader overrides. Nothing started.")
        command = dict(holder=holder, summary=summary, app_branch=app_branch, site_branch=site_branch,
                       change=change, gates=list(gates), solo=solo, log_note=log_note, priority=priority,
                       urgent=urgent, windowed=windowed)
        token = continuity.submit(_ship_thread(), command)
        _LAST_SHIP_REQUEST[0] = token
        return "REGISTERED", continuity.registration_message(token), None
    own = _own_batch(cwd, *RL.read_remote_lock(cwd))
    if own:
        return own[0], own[1], (_local_json(cwd, BATCH_FILE) or None) if own[0] == "LEADER" else None
    _require_clean(cwd, "isabi")
    _require_clean(app, "isabi-app")
    # A retry must reconcile its original receipt even if the branch now names tools only.
    if tools_lane and not preflight_first:
        lane = _tools_lane(cwd, holder=holder, app_branch=app_branch, site_branch=site_branch, gates=gates, push=True,
                           wait_s=wait_s, poll_s=poll_s, quiet=quiet)
        if lane is not None:   # release tools and checks only: never in the line
            _LAST_SHIP_TOOLS_LANE[0] = True
            return ("WAITING" if lane[0] in ("BATTERY", "HELD") else lane[0]), lane[1], None
    if preflight_first:
        # Only here, on the flag: its full preflight first, then the join of exactly what was checked ("preflight first").
        pf_state, pf_msg, pf_entry = _ship_preflight_first(
            cwd, app, holder=holder, summary=summary, app_branch=app_branch, site_branch=site_branch, gates=gates, solo=solo,
            log_note=log_note, change=change, windowed=windowed, urgent=urgent, priority=priority, request=request, quiet=quiet)
        if pf_entry is None:
            return pf_state, pf_msg, None
        entry = pf_entry
    else:
        entry = join(cwd, holder=holder, summary=summary, app_branch=app_branch, site_branch=site_branch, gates=gates,
                     quiet=quiet, force=force, solo=solo, no_ticket=no_ticket, log_note=log_note, change=change,
                     windowed=windowed, urgent=urgent, priority=priority)
    _LAST_SHIP_ENTRY_ID[0] = entry["id"]
    if windowed and not urgent and is_window_held(entry) and not _hold_pick(cwd, app, _waiting(read_line(cwd)), fetch=False):
        return ("WINDOWED", f"queued for the next Asia/Beirut release window ({entry.get('windowAfter')}) or next urgent batch.", None)
    started = _mono()
    deadline = started + max(0, wait_s)
    while True:
        left = max(0, int(deadline - _mono()))
        state, msg = wait(cwd, entry["id"], wait_s=left, poll_s=poll_s, known=entry, quiet=quiet)
        if state == "LEADER":
            return state, msg, _local_json(cwd, BATCH_FILE) or None
        if state != "TURN":
            return state, msg, None
        if wait_s > 0 and _mono() - started > 60 and deadline - _mono() < TAKE_BUDGET_S:
            # Forming a batch takes minutes on a loaded PC. Starting it at the end of a long wait risks the command
            # being cut off with the lock held: hand the turn back to the session to run take on its own clock.
            return "TURN", msg + " Too little of this command's time is left to form the batch safely.", None
        if _on_battery():
            return "WAITING", (f"{msg} This PC runs on battery, so it takes no batch (browser suites time out on battery): "
                               "your change keeps its place; the host's driver or another PC leads, or run the same "
                               "command again on AC."), None
        if _exact_first_enabled(default=True):
            # Checked before the lock, as drive does (_exact_drive_step, one rule for both): when the one change this
            # take would lead is not ready on main as it is now, its full preflight runs again first, in the
            # background, and no lock is taken meanwhile. On unless ISABI_EXACT_FIRST=off.
            try:
                turn_line = _waiting(read_line(cwd))
            except RL.LockError as exc:
                if not _is_net_error(str(exc)):
                    raise
                turn_line = []
            if turn_line and _exact_drive_step(cwd, app, turn_line, holder=holder,
                                               say=(lambda _t: None) if quiet else (lambda t: print(t, flush=True)),
                                               max_changes=max_changes, via="ship") == "wait":
                if _mono() >= deadline:
                    return "WAITING", (f"{entry['id']} waits for a check before the lock: the change this turn would lead "
                                       "is being checked again on main as it is now, in the background on a PC of the "
                                       "line, and no release lock is held meanwhile. Your change keeps its place."), None
                _sleep(max(0, _resolve_poll_s(cwd, poll_s)))
                continue
        try:
            batch = take(cwd, holder=holder, version=version, quiet=quiet, max_changes=max_changes, pre_lock=True)
        except BatchError:
            raise
        except RL.LockError as exc:  # another waiter took the lock first, or an expired lock cannot be taken yet
            if not quiet:
                print(str(exc).splitlines()[0], flush=True)
            if _mono() >= deadline:
                return "WAITING", _offline_hint(str(exc).splitlines()[0], str(exc), entry["id"]), None
            _sleep(max(0, _resolve_poll_s(cwd, poll_s)))
            continue
        if batch["entries"]:
            mine = any(e["id"] == entry["id"] for e in batch["entries"])
            note = "" if mine else (" Your own change is not in it: the change first in line was joined with --solo and "
                                    "ships alone. Yours still waits: ship this batch, then run ship again."
                                    if batch.get("solo") else
                                    " Your own change was left out (see above); the lock is yours, so ship the others, "
                                    "then fix yours and join again.")
            shell = batch.get("shell")
            lvl = SV.LEVEL_OF.get(str(batch.get("level") or ""), "")
            _LAST_SHIP_TOOK[0] = True   # this call formed the batch: the ship command leads it (_ship_starts_lead)
            return "LEADER", (f"you lead batch {('v' + shell) if shell else '(no shell change)'}"
                              f"{(' (' + lvl + ' release)') if lvl and shell else ''} with "
                              f"{len(batch['entries'])} change{'s' if len(batch['entries']) != 1 else ''}.{note}"), batch
        if _mono() >= deadline:  # nothing merged (this entry was left out): the next poll says why
            try:
                state, msg, _free = poll_once(cwd, entry["id"], known=entry)
            except RL.LockError as exc:
                if not _is_net_error(str(exc)):
                    raise
                return "WAITING", _offline_hint(str(exc).splitlines()[0], str(exc), entry["id"]), None
            return ("WAITING" if state in ("TURN", "IN_BATCH") else state), msg, None
        _sleep(max(0, _resolve_poll_s(cwd, poll_s)))  # nothing could be led this time: never ask again at once


# ------------------------------------------------------------------------------------------ ship leads what it takes
#
# Owner 2026-12-10 ("build both ideas"). A ship command that answered LEADER took the release lock, printed the steps
# and exited 0 with nothing gated: on 2026-12-09 a detached ship for Client Portal Phase 7 held the 60-minute lock idle
# until a session noticed with 6 minutes left, and the host driver later left the change out. Now the ship command
# starts `lead` on the batch itself, in a process of its own that outlives it (the command the session was told to run),
# so a lock taken is a lock worked under. Not while a lead runs in this worktree, and not when a lead already ran on
# this batch and stopped: a failed step waits for a person (fix or drop, then lead again). The function ship() itself
# never starts anything; only the command does. --no-lead or ISABI_SHIP_LEAD=off: the lock and the steps, as before.

def _ship_lead_on() -> bool:
    return (os.environ.get(SHIP_LEAD_ENV) or "").strip().lower() not in ("off", "0", "false", "no")


def _lead_claim_here(cwd: Path) -> tuple[int, str]:
    """(process number, since when) of the `lead` that runs in this worktree on this PC (its claim, _lead_claim), or
    (0, '')."""
    doc = _read_json_file(RL.git_dir(cwd) / LEAD_PID_FILE)
    try:
        pid = int(doc.get("pid") or 0)
    except (TypeError, ValueError):
        return 0, ""
    if pid and doc.get("host") == socket.gethostname() and pid != os.getpid() and _pid_alive(pid):
        return pid, str(doc.get("at") or "?")
    return 0, ""


def _lead_alive_here(cwd: Path) -> int:
    """The process number of the `lead` that runs in this worktree on this PC, or 0."""
    return _lead_claim_here(cwd)[0]


def _lead_ran_on_batch(cwd: Path) -> bool:
    """A lead of the batch this worktree leads has run here already (its record names the batch's lock)."""
    lock_id = _local_json(cwd, BATCH_FILE).get("lockId")
    return bool(lock_id) and _local_json(cwd, LEAD_FILE).get("lockId") == lock_id


def _ship_lead_plan(cwd: Path, *, took: bool = True) -> tuple[bool, str]:
    """(start lead?, why not) for the batch this worktree leads, right after ship answered LEADER. `took`: this ship
    formed the batch seconds ago, so a lead claim that reads as alive can only be one left by a lead killed hard whose
    process number Windows gave to another program since: only then does the answer say how to clear it. On a batch
    led here already the claim is that lead's, and nobody is told to delete it."""
    batch = _local_json(cwd, BATCH_FILE)
    if not batch or batch.get("forming") or not batch.get("entries"):
        return False, "no formed batch is on record here"
    pid, since = _lead_claim_here(cwd)
    logs = RL.git_dir(cwd) / LEAD_LOG_DIR
    if pid and not took:
        return False, (f"lead already runs on it here (process {pid}, since {since}; logs in {logs}): nothing to run, let "
                       "it finish.")
    if pid:
        return False, (f"no lead was started: this worktree's lead claim names process {pid} (since {since}), but this ship "
                       "formed the batch just now, so that claim was left by a lead that was killed and the number is "
                       f"another program's now. Check that process {pid} is not python running release_batch.py lead, "
                       f"then delete {RL.git_dir(cwd) / LEAD_PID_FILE} and run python build/release_batch.py lead in the "
                       "background (the lock lasts 60 minutes).")
    if _lead_ran_on_batch(cwd):
        return False, (f"a lead of this batch ran here and stopped (logs in {logs}): fix the step that failed, or drop "
                       "the change that broke it, then run python build/release_batch.py lead again (or abort).")
    return True, ""


# Windows process flags of the lead ship starts (numbers, so the checks also read them where these names do not exist).
# Never DETACHED_PROCESS: a process with no console gives every console program it starts (git, node, sync_app.py,
# the deploy) a visible window of its own, and closing one ends that step. CREATE_NO_WINDOW gives the lead a console
# nobody sees, shared by what it starts; its own process group keeps Ctrl+C in the session's shell away from it.
_CREATE_NEW_PROCESS_GROUP = 0x00000200
_CREATE_NO_WINDOW = 0x08000000
_CREATE_BREAKAWAY_FROM_JOB = 0x01000000


def _ship_lead_flags(breakaway: bool) -> int:
    return _CREATE_NO_WINDOW | _CREATE_NEW_PROCESS_GROUP | (_CREATE_BREAKAWAY_FROM_JOB if breakaway else 0)


def _spawn_ship_lead(cwd: Path, *, holder: str) -> tuple[subprocess.Popen, Path, bool]:
    """Start `lead` on the batch this worktree leads, detached: it outlives the ship command and the shell that ran
    it. Its output goes to ship-lead-<batch>.log beside the logs of its steps. Returns (process, log, left the shell's
    job: False only on Windows when the job allows no breakaway, so the lead ends if that job is closed). Raises
    OSError when it cannot start. No --holder: lead only carries on with this batch, and never takes another one if
    this one is gone by the time it starts (an abort, or done, in those seconds)."""
    del holder   # named in the log; lead reads the holder from the batch itself
    batch = _local_json(cwd, BATCH_FILE)
    logs = RL.git_dir(cwd) / LEAD_LOG_DIR
    logs.mkdir(parents=True, exist_ok=True)
    tag = (str(batch.get("shell") or "") or str(batch.get("lockId") or "")[:8] or "batch").replace(".", "_")
    log_path = logs / f"ship-lead-{tag}.log"
    argv = [sys.executable, str(Path(__file__).resolve()), "lead"]
    env = dict(os.environ, PYTHONUNBUFFERED="1")
    env.pop(LEAD_RESULT_ENV, None)   # drive's file for the lead it runs; nobody reads one for this lead
    kwargs: dict = {"cwd": str(cwd), "stdin": subprocess.DEVNULL, "stderr": subprocess.STDOUT, "close_fds": True,
                    "env": env}
    broke_away = True
    with open(log_path, "a", encoding="utf-8") as log_fh:
        log_fh.write(f"[ship] {RL._iso(RL._now())}: ship took batch {('v' + str(batch['shell'])) if batch.get('shell') else '(no shell change)'} "
                     f"(lock {batch.get('lockId')}, {batch.get('holder') or '?'}) and starts lead on it: "
                     f"python build/release_batch.py {' '.join(argv[2:])}\n")
        log_fh.flush()
        if os.name == "nt":
            try:   # out of the shell's job as well, where the job allows it (one closed with its job ends its processes)
                proc = subprocess.Popen(argv, stdout=log_fh, creationflags=_ship_lead_flags(True), **kwargs)
            except OSError as exc:
                broke_away = False
                log_fh.write(f"[ship] the shell's job allows no breakaway ({exc}): lead stays in it and ends if that job "
                             "is closed\n")
                log_fh.flush()
                proc = subprocess.Popen(argv, stdout=log_fh, creationflags=_ship_lead_flags(False), **kwargs)
        else:
            proc = subprocess.Popen(argv, stdout=log_fh, start_new_session=True, **kwargs)
    return proc, log_path, broke_away


def _ship_starts_lead(cwd: Path, *, holder: str, no_lead: bool = False, took: bool = True,
                      confirm_s: float = SHIP_LEAD_CONFIRM_S) -> str:
    """What the ship command adds to its RESULT: LEADER line: '' with --no-lead or ISABI_SHIP_LEAD=off (the steps were
    printed, as before); else it starts lead (_spawn_ship_lead) and waits until that lead has claimed this worktree,
    or has ended at once (then it says so with the end of its log, and names the command to run by hand).
    `took` False: this ship found a batch this worktree led already (ship run again; a person may be running the
    steps by hand), so nothing is started: it only says whether a lead runs on it."""
    if no_lead or not _ship_lead_on():
        return ""
    ok, why = _ship_lead_plan(cwd, took=took)
    if not ok:
        return why
    lead_cmd = "python build/release_batch.py lead" + (f' --holder "{holder.strip()}"' if holder.strip() else "")
    by_hand = f"Run it yourself now, in the background (the lock lasts 60 minutes): {lead_cmd}"
    if not took:
        return ("No lead runs on it here, and this ship starts none: it found the batch led from this worktree already "
                f"(someone may be running the steps by hand). If nobody is, run in the background: {lead_cmd}")
    try:
        proc, log_path, broke_away = _spawn_ship_lead(cwd, holder=holder)
    except OSError as exc:
        return f"ship could not start lead by itself ({exc}). {by_hand}"
    deadline = _mono() + max(0.0, confirm_s)
    while True:
        rc = proc.poll()
        if rc is not None and not _lead_alive_here(cwd):
            tail = " ".join(_log_tail(str(log_path), 600).split())[-400:]
            # A lead that got as far as its steps (a static check fails in seconds) recorded this batch: running it
            # again by hand would only repeat that step.
            after = ("It reached the release steps and one failed: fix it, or drop the change that broke it, then run "
                     f"lead again (or abort); the steps' logs are in {RL.git_dir(cwd) / LEAD_LOG_DIR}."
                     if _lead_ran_on_batch(cwd) else by_hand)
            return (f"ship started lead (process {proc.pid}), but it ended at once with exit {rc}"
                    f"{(': ' + tail) if tail else ''} (log {log_path}). {after}")
        if _lead_alive_here(cwd):
            break
        if _mono() >= deadline:
            break
        _sleep(0.25)
    claim_pid = _lead_alive_here(cwd)
    if claim_pid and claim_pid != proc.pid and proc.poll() is not None:
        # The one started here ended, and another lead holds this worktree (it claimed it first): that one runs it.
        return (f"lead runs it now in the background (process {claim_pid}, a lead that claimed this worktree first; the "
                f"one this ship started gave way, log {log_path}): nothing more to run, and do not run the release steps "
                "by hand or start a second lead here.")
    return (f"lead runs it now in the background (process {claim_pid or proc.pid}, started by this ship; log {log_path}): nothing more "
            "to run, and do not run the release steps by hand or start a second lead here. It ends with the batch live "
            "and the lock free, or stops at the first failure with the lock held (fix or drop, then lead again)."
            + ("" if broke_away else " It could not leave this shell's job, so closing the program that ran ship may "
                                     "end it: then run lead again."))


# ------------------------------------------------------------------------------------------------------ entry tickets
#
# Owner 2026-12-01. Measured on 2026-11-26 to 2026-12-01: a batch that goes clean takes 55 minutes, but only a third
# of the clock went to batches that shipped. The rest went to failures found under the release lock: on 2026-12-01 a
# change that added a tab to Sales failed the main suite's Sales check five times in a row, each time for all the
# changes merged with it, and five other changes were left out before it. The line was where problems were discovered.
#
# Now a change joins the line with a ticket: proof that it passed, by itself on top of a recent main, the checks most
# likely to stop a batch. `preflight` gives it: it builds main plus this one change in a pair of throwaway trees,
# exactly as a batch of one would be built (_merge_entry, the batch's shell number), and runs the gates the change
# names, the main suite (desktop, mobile, start-up) and, with --full or for a change with no Command Center part,
# sync_app.py with its gates. No release lock is taken and nothing is deployed, so every session runs its own while
# another batch releases; its suites queue for the PC's browser slot behind the leader's, never ahead.
#
# What passed is kept by content: the two git trees a step ran on (_trees_key). `lead` asks the same store before each
# step, so a step that passed on exactly these trees is not run again: a batch that turns out to be that one change on
# that same main reuses the preflight, and a batch whose lock ran out, or that another worktree took over, carries on
# where it stopped instead of starting again. A batch of several changes has other trees and runs everything: that run
# is the one test of how the changes behave together, which is all the line still has to find out.
#
# Rules to keep: (1) a pass is for two trees, never for a branch, an entry or a lock; nothing is kept for a dirty
# tree, a tree with a file git does not know, or a run whose environment skips checks (_pass_env_clean); the trees
# are read again when a step ends, and a pass is kept only if they are still the same; (2) sync_app.py is never
# skipped, only its gates (it builds app/: --gates-passed); the post-sync gates and the deploy's own checks always run; (3) a pass is reused for PASS_MAX_AGE_H hours, because a few gates read things outside the trees
# (the clock, the vault); (4) a ticket is for exact commits: a new push needs a new preflight; it is refused when main
# has moved more than TICKET_MAX_BEHIND releases since; (5) a change with no ticket is never led, and never left out
# for it either: it waits, its place kept, until its session joins it again with one; (6) --no-ticket "<reason>" is
# the owner's word, written on the entry and shown in status; (7) a change of a branch that a leader left out for a
# failed gate (or that waits marked suspect) comes back only on a ticket whose preflight ran sync_app.py with every
# release gate (level "full": --full, or a change with no Command Center part). Owner 2026-12-10: a plain ticket never
# runs the release gates, so Lions Phase 3 and Client Portal Phase 7 each met their failing gates one batch or one
# preflight at a time. preflight turns --full on by itself for such a change (it reads the line), and so does the
# ticket button; join refuses any other ticket and names the command. ISABI_REJOIN_FULL=off: as before.

def _passes_on() -> bool:
    return (os.environ.get(PASSES_ENV) or "").strip().lower() != "off"


def _tickets_on() -> bool:
    return (os.environ.get(TICKETS_ENV) or "").strip().lower() != "off"


def _store_dir(env_name: str, default_name: str) -> Path:
    return Path((os.environ.get(env_name) or "").strip() or (Path.home() / ".theo" / default_name))


def _write_json_atomic(path: Path, doc: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.name}.tmp-{os.getpid()}")
    tmp.write_text(json.dumps(doc, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def _read_json_file(path: Path) -> dict:
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return doc if isinstance(doc, dict) else {}


def _key_dirty(repo: Path, *, site: bool) -> list[str]:
    """Tracked files changed in the tree, beyond what a release itself writes there: sync_app.py's output in isabi
    (app/ and deployed_shell.js) and compiled Python files a gate leaves behind."""
    out = []
    # A file git does not know counts too: sync_app.py copies whatever is in the isabi-app folders, known or not, and
    # a preflight's clean trees never had it.
    # -z: one entry per NUL, "XY path", paths as they are (no quoting); a rename or copy is followed by its old path.
    raw = _run(["status", "--porcelain", "-z", "--untracked-files=all"], repo).stdout.decode("utf-8", errors="replace")
    parts = raw.split("\0")
    i = 0
    while i < len(parts):
        ent = parts[i]
        i += 1
        if len(ent) < 4:   # noqa: PLR2004
            continue
        paths = [ent[3:]]
        if ent[0] in "RC" or ent[1] in "RC":   # the old path too: a file moved into app/ is a file gone from elsewhere
            if i < len(parts) and parts[i]:
                paths.append(parts[i])
            i += 1
        for path in paths:
            path = path.replace("\\", "/")
            if "__pycache__/" in path or path.endswith(".pyc"):
                continue
            if site and (path == SITE_GENERATED_FILE or path.startswith(SITE_GENERATED_DIR + "/")):
                continue
            out.append(path)
    return out


def _trees_key(cwd: Path, app: Path) -> tuple[str, dict]:
    """The name under which passes for the trees checked out here are kept, and the trees: ("", {}) when either tree
    has uncommitted changes of its own (what ran on it is then not what git calls that tree) or cannot be read."""
    try:
        if _key_dirty(app, site=False) or _key_dirty(cwd, site=True):
            return "", {}
        trees = {"app": _out(["rev-parse", "HEAD^{tree}"], app), "site": _out(["rev-parse", "HEAD^{tree}"], cwd)}
    except BatchError:
        return "", {}
    if not (re.fullmatch(r"[0-9a-f]{40,64}", trees["app"]) and re.fullmatch(r"[0-9a-f]{40,64}", trees["site"])):
        return "", {}
    return hashlib.sha256(f"v{STORE_V}\napp {trees['app']}\nsite {trees['site']}\n".encode("utf-8")).hexdigest()[:40], trees


_PASS_SKIP_ENVS = ("ISABI_SKIP_RELEASE_GATES", "ISABI_SKIP_I18N_AUDIT")


def _pass_env_clean(app: Path) -> bool:
    """May a step run from this shell be kept, or reused, as a pass? Not when the shell tells sync_app.py to skip
    checks, nor when it points sync_app.py at another isabi-app folder than the batch's own: the step would exit 0
    without having checked these trees."""
    if any((os.environ.get(k) or "").strip() == "1" for k in _PASS_SKIP_ENVS):
        return False
    src = (os.environ.get("ISABI_APP_SRC") or "").strip()
    if src:
        try:
            return Path(src).resolve() == Path(app).resolve()
        except OSError:
            return False
    return True


def _keep_pass(cwd: Path, app: Path, key: str, trees: dict, unit_key: str, *, secs: float, by: str) -> bool:
    """_record_pass, once the two trees have been read again and are still the ones the step started on (a gate
    that rewrote a file ran the steps after it on other contents), and never a sync while a gate is set aside."""
    if not key:
        return False
    if (unit_key.startswith("sync") or unit_key == BROWSER_FREE_KEY) and GSA.load():
        return False
    if _trees_key(cwd, app)[0] != key:
        return False
    _record_pass(key, trees, unit_key, secs=secs, by=by)
    return True


# Gate passes inside the sync step (sync_app.py GATE_PASSES_IN_ENV / GATE_PASSES_OUT_ENV, where the rules are): the
# leader keeps, under the same trees key as its whole-step passes, each sync_app.py gate that passed on those trees. A
# sync run again on the same trees (after a gate failed, after a PC stop, after a lock ran out) then runs only what
# has not passed there yet. sync_app.py writes this run's passes to a file of its own; they are added to the store
# here only once the trees have been read again and are still the same.
# A full preflight keeps them in the same store (owner 2026-12-11, "keep the full preflight's release-check pass"):
# its browser-free gates and its sync step's gates, each as it passed. Until then it kept no gate, and its sync was not
# kept as a whole-step pass either once the browser-free gates were handed to it, so lead ran every release gate again
# for a batch of that one change on the very trees the preflight had checked (10 of 46 shipped batches, 2026-12-04 to
# 12-10, 30 to 70 min each under the lock).
GATE_PASSES_IN_ENV = "ISABI_SYNC_GATE_PASSES_IN"
GATE_PASSES_OUT_ENV = "ISABI_SYNC_GATE_PASSES_OUT"
GATE_PASSES_V = 1
_GATE_PASS_KEY_RE = re.compile(r"^(isabi|isabi-app)/build/[A-Za-z0-9_./-]+( --[a-z-]+)*$")


def _gate_passes_path(key: str) -> Path:
    return _store_dir(PASS_DIR_ENV, "isabi-release-passes") / f"{key}.gates.json"


def _fresh_gate_passes(doc: dict) -> dict[str, dict]:
    gates = doc.get("gates") if doc.get("v") == GATE_PASSES_V and isinstance(doc.get("gates"), dict) else {}
    out: dict[str, dict] = {}
    for k, v in gates.items():
        if not (isinstance(k, str) and _GATE_PASS_KEY_RE.match(k) and isinstance(v, dict)):
            continue
        at = RL._parse_iso(str(v.get("at") or ""))
        if at is None:
            continue
        if at.tzinfo is None:   # written without a zone: read as UTC, never an error (the file may be hand-edited)
            at = at.replace(tzinfo=dt.timezone.utc)
        age_h = (RL._now() - at).total_seconds() / 3600
        secs = v.get("secs")
        if -(5 / 60) <= age_h <= PASS_MAX_AGE_H:
            out[k] = {"at": str(v.get("at")), "secs": float(secs) if isinstance(secs, (int, float)) and not isinstance(secs, bool) else 0.0}
    return out


def _merge_gate_passes(cwd: Path, app: Path, key: str, trees: dict, new_file: Path, *, left_over: bool = False,
                       need_clean: bool = False) -> int:
    """Add the gate passes a sync_app.py run wrote in `new_file` to what is kept for these trees; `new_file` is
    removed either way. Nothing is added when the trees are no longer the ones the key names (a gate wrote into them,
    or they hold changes): what ran after that ran on other contents. `left_over`: the file is from a sync that was
    killed, so nobody read the trees when it ended; it is taken only if sync_app.py itself found both trees
    untouched at every pass it wrote ("clean": true). `need_clean`: that same test for a run that ended (a preflight's
    browser-free gates, as before they were kept). Returns how many were added. Never raises."""
    try:
        try:
            doc = _read_json_file(new_file)
            new = _fresh_gate_passes(doc) if (not (left_over or need_clean) or doc.get("clean") is True) else {}
        except (TypeError, ValueError, OverflowError):
            new = {}
    finally:
        try:
            new_file.unlink(missing_ok=True)
        except OSError:
            pass
    if not key or not new:
        return 0
    try:
        if _trees_key(cwd, app)[0] != key:
            return 0
        path = _gate_passes_path(key)
        have = _fresh_gate_passes(_read_json_file(path))
        have.update(new)
        _write_json_atomic(path, {"v": GATE_PASSES_V, "key": key, "trees": trees, "gates": have})
    except (OSError, BatchError, TypeError, ValueError, OverflowError):
        return 0
    return len(new)


def _kept_gate_count(key: str) -> int:
    """How many gate passes are kept, and still fresh, for these trees. Never raises."""
    try:
        return len(_fresh_gate_passes(_read_json_file(_gate_passes_path(key)))) if key else 0
    except (OSError, TypeError, ValueError, OverflowError):
        return 0


def _offer_gate_passes(key: str, out: Path, *, after: dt.datetime | None = None) -> int:
    """For a preflight's sync step: write to `out`, in the shape sync_app.py reads (GATE_PASSES_IN_ENV), the gate
    passes kept for these trees that are still fresh and, with `after` (a failed preflight of these same commits,
    _void_at), newer than it: as load_have does for whole steps, passes from before that failure do not answer it.
    Those leave the store too: lead reads it with no such cut, and a gate this preflight does not run itself (set
    aside here for now) would otherwise still be skipped for a batch on one of them. Returns how many; `out` is
    removed when there are none. Never raises."""
    try:
        out.unlink(missing_ok=True)
        path = _gate_passes_path(key) if key else None
        doc = _read_json_file(path) if path is not None else {}
        have = _fresh_gate_passes(doc)
        if after is not None and have:
            cut = after if after.tzinfo is not None else after.replace(tzinfo=dt.timezone.utc)
            kept: dict[str, dict] = {}
            for k, v in have.items():
                at = RL._parse_iso(str(v.get("at") or ""))
                if at is None:
                    continue
                if at.tzinfo is None:
                    at = at.replace(tzinfo=dt.timezone.utc)
                if at > cut:
                    kept[k] = v
            if len(kept) < len(have) and path is not None:
                _write_json_atomic(path, {"v": GATE_PASSES_V, "key": key, "trees": doc.get("trees") or {}, "gates": kept})
            have = kept
        if not have:
            return 0
        _write_json_atomic(out, {"v": GATE_PASSES_V, "key": key, "gates": have})
    except (OSError, TypeError, ValueError, OverflowError):
        return 0
    return len(have)


def _read_sync_kept(path: Path) -> int:
    """How many gates sync_app.py did not run because they had passed on these same trees ("keptGates" in its
    telemetry). Read before _read_sync_telemetry, which removes the file. Never raises."""
    try:
        raw = json.loads(path.read_text(encoding="utf-8", errors="replace"))
    except (OSError, ValueError, TypeError):
        return 0
    n = raw.get("keptGates") if isinstance(raw, dict) else None
    return n if isinstance(n, int) and not isinstance(n, bool) and 0 < n < 10000 else 0  # noqa: PLR2004


def _load_passes(key: str) -> dict[str, dict]:
    """unit key -> {at, secs, by, pc} for the steps that passed on these trees and are still fresh. Never raises."""
    if not key:
        return {}
    doc = _read_json_file(_store_dir(PASS_DIR_ENV, "isabi-release-passes") / f"{key}.json")
    units = doc.get("units") if isinstance(doc.get("units"), dict) else {}
    out: dict[str, dict] = {}
    for k, v in units.items():
        at = RL._parse_iso(str((v or {}).get("at") or "")) if isinstance(v, dict) else None
        if at is None:
            continue
        age_h = (RL._now() - at).total_seconds() / 3600
        if 0 <= age_h <= PASS_MAX_AGE_H:
            out[str(k)] = v
    return out


def _record_pass(key: str, trees: dict, unit_key: str, *, secs: float, by: str) -> None:
    """A step passed on these trees. Best effort: a pass that cannot be written is only run again one day."""
    if not key:
        return
    try:
        path = _store_dir(PASS_DIR_ENV, "isabi-release-passes") / f"{key}.json"
        doc = _read_json_file(path)
        if doc.get("trees") != trees:
            doc = {"v": STORE_V, "trees": trees, "units": {}}
        doc["units"][unit_key] = {"at": RL._iso(RL._now()), "secs": round(float(secs), 1), "by": str(by)[:80],
                                  "pc": socket.gethostname()}
        _write_json_atomic(path, doc)
        cutoff = time.time() - 3 * 86400       # the store keeps three days; nothing older is ever reused
        for old in list(path.parent.glob("*.json"))[:400]:
            if old.stat().st_mtime < cutoff:
                old.unlink(missing_ok=True)
    except (OSError, ValueError, TypeError):
        pass


def _ticket_path(parts: dict) -> Path:
    name = "__".join(str((parts.get(k) or {}).get("sha") or "none") for k in ("app", "site"))
    return _store_dir(TICKET_DIR_ENV, "isabi-release-tickets") / f"{name}.json"


def _void_text(void: dict) -> str:
    """Who found what, for an entry whose ticket a failed preflight took away."""
    return (f"on {void.get('pc') or '?'} at {void.get('at') or '?'}, by {void.get('by') or '?'}: "
            f"{str(void.get('why') or 'a step failed')[:200]}")


def _has_ticket(e: dict, *, deployed=False) -> bool:
    if _supervised(e):
        request = e.get("request")
        review = request.get("review") if isinstance(request, dict) else None
        return bool(isinstance(review, dict) and review.get("host") == socket.gethostname()
                    and type(review.get("expiresAt")) is int and (deployed or RL._now().timestamp() * 1000 < review["expiresAt"])
                    and e.get("solo") is True and _ticket_full(e.get("ticket")) and not e["ticket"].get("waived")
                    and e["ticket"].get("supervised") is True)
    return not _tickets_on() or bool(e.get("ticket"))


def _preflight_hint(parts: dict, gates: list[str] | tuple[str, ...], cwd: Path | None = None, *, full: bool = False) -> str:
    """The preflight command that gives these commits their ticket. With `cwd`: for a change of release tools and
    checks only the command says --no-tools-lane, because a plain preflight of it takes the tools lane and writes no
    ticket (whoever is told to run this joined such a change through the line on purpose). `full`: the ticket must have
    run every release gate (rule 7)."""
    args = []
    if (parts.get("app") or {}).get("branch"):
        args.append(f"--app-branch {parts['app']['branch']}")
    if (parts.get("site") or {}).get("branch"):
        args.append(f"--site-branch {parts['site']['branch']}")
    args += [f'--gate "{g}"' for g in gates]
    if full:
        args.append("--full")
    if cwd is not None and _tools_lane_by_name(cwd, parts):
        args.append("--no-tools-lane")
    return "python build/release_batch.py preflight " + " ".join(args)


def _rejoin_full_on() -> bool:
    return (os.environ.get(REJOIN_FULL_ENV) or "").strip().lower() not in ("off", "0", "false", "no")


def _came_back_after_gate(line: list[dict] | None, parts: dict) -> dict | None:
    """Rule 7: the entry in line that makes a change joining these branches a suspect (join's own test): one of the same
    branch left out of a batch for a failed gate, or waiting marked suspect. None when there is none or the rule is
    off. A merge clash never counts (rule 1 of the line: rebase and come back)."""
    if not _rejoin_full_on():
        return None
    for e in line or []:
        if not any((parts.get(k) or {}).get("branch") and (e.get(k) or {}).get("branch") == parts[k]["branch"]
                   for k in ("app", "site")):
            continue
        if (e.get("state") == "left_out" and e.get("gateFailed") is True) or (
                e.get("state") == "waiting" and e.get("suspect") is True):
            return e
    return None


def _ticket_full(ticket: dict | None) -> bool:
    """A ticket whose preflight ran sync_app.py with every release gate (--full, or a change with no shell number,
    whose preflight always does), or the owner's --no-ticket word."""
    return isinstance(ticket, dict) and (bool(ticket.get("waived")) or str(ticket.get("level") or "") == "full")


def _full_ticket_refusal(e: dict, parts: dict, gates: list[str] | tuple[str, ...], cwd: Path) -> BatchError:
    """Rule 7's answer to a join with a ticket that did not run every release gate (or with none)."""
    why = (f"was left out of a batch for a failed gate ({_short_why(str(e.get('note') or 'no reason given'))})"
           if e.get("state") == "left_out" else "came back after a failed gate and is marked suspect")
    return BatchError(
        f"no entry ticket that counts: {e['id']} for this branch {why}, so the change comes back only on a ticket whose "
        "preflight ran every release gate (--full). A plain preflight runs none of the release gates a batch runs, so a "
        "change that failed one used to meet the next ones a batch at a time (owner 2026-12-10). Run, in the background "
        f"(it takes no lock and deploys nothing):\n  {_preflight_hint(parts, gates, cwd, full=True)}\nthen this same "
        "command again; a change already in line keeps its place. Only on the owner's word: --no-ticket \"<reason>\".")


def _ticket_for_join(cwd: Path, parts: dict, gates: list[str], no_ticket: str) -> dict | None:
    """The ticket this change joins with, as it is written on its entry; None while tickets are off. Raises BatchError,
    saying what to run, when the change has none that still counts."""
    if not _tickets_on():
        return None
    reason = " ".join(str(no_ticket or "").split())
    if reason:
        return {"waived": reason[:200], "at": RL._iso(RL._now())}

    def refuse(why: str) -> BatchError:
        hint = _preflight_hint(parts, gates, cwd)
        return BatchError(
            f"no entry ticket: {why}. A change joins the line only after it has passed the main suite and its own gates "
            "by itself on top of current main (owner 2026-12-01: the line is no longer where failures are found). Run, in "
            f"the background (it takes no lock and deploys nothing):\n  {hint}\nthen this same command again; a change "
            'already in line keeps its place. Only on the owner\'s word: --no-ticket "<reason>".')

    t = _read_json_file(_ticket_path(parts))
    if not t:
        raise refuse("these commits have no preflight on record on this PC")
    if t.get("v") != STORE_V:
        raise refuse("its preflight was made under earlier rules of the release tooling")
    for kind in ("app", "site"):
        if str(t.get(kind) or "") != str((parts.get(kind) or {}).get("sha") or ""):
            raise refuse("the preflight on record is for other commits")
    missing = [g for g in gates if g not in (t.get("gates") or [])]
    if missing:
        raise refuse(f"its preflight did not run the gate it now names ({missing[0]})")
    try:
        app = app_root(cwd)
    except BatchError:
        app = None
    main = t.get("main") if isinstance(t.get("main"), dict) else {}
    for kind, repo in (("site", cwd), ("app", app)):
        sha = str(main.get(kind) or "")
        if repo is None or not sha:
            continue
        _fetch_main(repo)
        if not RL._in(repo, sha, f"{RL.REMOTE}/main"):
            raise refuse("its preflight ran on a main that is not part of main any more")
    at = RL._parse_iso(str(t.get("at") or ""))
    age_h = (RL._now() - at).total_seconds() / 3600 if at is not None else -1.0
    if not 0 <= age_h <= TICKET_MAX_AGE_H:
        raise refuse(f"its preflight is more than {TICKET_MAX_AGE_H} hours old" if age_h >= 0 else "its preflight has no date")
    now_shell = shell_ver_of(_blob(app, f"{RL.REMOTE}/main:sw.js")) if app is not None else ""
    then_shell = str(t.get("mainShell") or "")
    if now_shell and then_shell and _RE_VERSION.match(now_shell) and _RE_VERSION.match(then_shell):
        # Counted in shipped releases (the shell versions on origin/main), so 19.6.530 to 19.7.0 is one release. On one
        # MAJOR.MINOR line within the limit the patch numbers settle it without reading any history.
        lo_t, hi_t = _vt(then_shell), _vt(now_shell)
        if not (lo_t[:-1] == hi_t[:-1] and hi_t[-1] - lo_t[-1] <= TICKET_MAX_BEHIND):
            seq, complete = SV.release_sequence(then_shell, now_shell, SV.shipped_versions(cwd, f"{RL.REMOTE}/main"))
            if not complete:
                raise refuse(f"main is on another version line since its preflight (v{then_shell} to v{now_shell}) and the "
                             f"releases between cannot all be counted from origin/main (at least {len(seq)})")
            if len(seq) > TICKET_MAX_BEHIND:
                raise refuse(f"main has moved {len(seq)} releases since its preflight (v{then_shell} to v{now_shell}; more "
                             f"than {TICKET_MAX_BEHIND})")
    if str(t.get("level") or "") == "scoped" and not RS.fast_track_enabled():
        raise refuse(f"its preflight used scoped fast-track, which is disabled ({RS.FAST_TRACK_ENV}=off)")
    out_ticket = {"at": str(t.get("at") or ""), "key": str(t.get("key") or ""), "mainShell": then_shell,
                  "main": {k: str(main.get(k) or "") for k in ("app", "site")}, "level": str(t.get("level") or "")}
    if t.get("shipRequest"):
        out_ticket["shipRequest"] = str(t["shipRequest"])
    if "supervised" in t:
        out_ticket["supervised"] = t["supervised"]
    if t.get("scopeHash"):
        out_ticket["scopeHash"] = str(t["scopeHash"])
    if isinstance(t.get("startedAt"), str) and RL._parse_iso(t["startedAt"]) is not None:
        out_ticket["startedAt"] = t["startedAt"]   # when its preflight was started (`at` is when it ended)
    if isinstance(t.get("preflightSecs"), (int, float)) and not isinstance(t.get("preflightSecs"), bool):
        out_ticket["preflightSecs"] = round(float(t["preflightSecs"]), 1)
    if isinstance(t.get("browserQueuedSecs"), (int, float)) and not isinstance(t.get("browserQueuedSecs"), bool):
        out_ticket["browserQueuedSecs"] = round(float(t["browserQueuedSecs"]), 1)
    return out_ticket


PREFLIGHT_CLAIM = "preflight.pid"
PREFLIGHT_CLAIM_BLANK_S = 10     # a claim that cannot be read and is older than this was left by a preflight cut off
PREFLIGHT_CLAIM_MAX_H = 8        # no preflight runs this long: an older claim is stale even if its process number is in use
_PREFLIGHT_CLAIM_SETTLE_S = 0.3


def _preflight_slug(parts: dict) -> str:
    """The folder of a preflight: named by the commits alone, so that two preflights of the same commits meet at the
    same claim whatever their branches are called (the ticket is named by the commits too)."""
    return "pf-" + hashlib.sha256("|".join(str((parts.get(k) or {}).get("sha")) for k in ("app", "site")).encode()).hexdigest()[:16]


def _claim_owner(doc: dict) -> tuple[str, int]:
    try:
        return str(doc.get("host") or ""), int(doc.get("pid") or 0)
    except (TypeError, ValueError):
        return str(doc.get("host") or ""), 0


def _preflight_claim(root: Path, *, request: bool = False) -> None:
    """One preflight per set of commits on this PC. The claim file is made only if it is not there; one left by a
    process that is gone is cleared and the claim made again. Raises BatchError when another preflight of the same
    commits is running here."""
    claim, me = root / PREFLIGHT_CLAIM, (socket.gethostname(), os.getpid())
    for _attempt in range(5):
        try:
            with open(claim, "x", encoding="utf-8") as fh:
                fh.write(json.dumps({"pid": me[1], "host": me[0], "at": RL._iso(RL._now()),
                                     "pidStartedMs": _pid_started_ms(me[1]) or None}) + "\n")
        except FileExistsError:
            other = _read_json_file(claim)
            host, pid = _claim_owner(other)
            if (host, pid) == me and not request:
                return
            since = RL._parse_iso(str(other.get("at") or ""))
            too_old = since is not None and (RL._now() - since).total_seconds() > PREFLIGHT_CLAIM_MAX_H * 3600
            # The request owns a single join time (the FIFO position). Never take it from a live process. A process
            # number given since to another process (its start time differs) is not that process: the claim is left.
            if host == me[0] and pid and _pid_alive(pid) and not _claim_pid_reused(other) and (request or not too_old):
                raise BatchError(f"a preflight of these same commits is already running here (process {pid}, since "
                                 f"{other.get('at', '?')}): let it finish; its result and ticket are the same. (Its claim "
                                 f"is {claim}: delete that file if no preflight is running.)") from None
            if not other:   # being written this instant by another preflight, or left empty by one that was cut off
                try:
                    young = time.time() - claim.stat().st_mtime < PREFLIGHT_CLAIM_BLANK_S
                except OSError:
                    continue
                if young:
                    time.sleep(0.5)
                    continue
            try:
                if _read_json_file(claim) == other:   # still the claim that was judged, not one made since
                    claim.unlink(missing_ok=True)     # left by a preflight that is gone
            except OSError:
                time.sleep(0.5)
            continue
        except (FileNotFoundError, PermissionError):
            # The folder was cleared this instant by the preflight that just ended, or Windows has not finished
            # removing its claim: made again, and asked again.
            time.sleep(0.2)
            try:
                root.mkdir(parents=True, exist_ok=True)
            except OSError:
                pass
            continue
        # Two preflights that cleared the same dead claim at the same instant: the later one's file is the one that
        # stays. Look again after a moment, and give way when the claim is no longer this process's.
        time.sleep(_PREFLIGHT_CLAIM_SETTLE_S)
        host, pid = _claim_owner(_read_json_file(claim))
        if (host, pid) == me:
            return
        raise BatchError(f"a preflight of these same commits started here at the same moment (process {pid or '?'}): let it "
                         "finish; its result and ticket are the same.")
    raise BatchError(f"cannot take the preflight folder {root}: its claim file {claim} cannot be read or cleared. Try again "
                     "in a few seconds.")


def _preflight_sandbox(cwd: Path, app: Path, slug: str) -> tuple[Path, Path, Path]:
    """A pair of throwaway worktrees at origin/main, side by side the way sync_app.py expects them. An earlier pair
    for the same branch is cleared first."""
    root = _store_dir(PREFLIGHT_DIR_ENV, "isabi-preflight") / slug
    wt_site, wt_app = root / "isabi", root / "isabi-app"
    root.mkdir(parents=True, exist_ok=True)
    _preflight_claim(root)
    try:
        _preflight_cleanup(cwd, app, root, keep_claim=True)
        for repo in (cwd, app):
            _fetch_main(repo)
        # --force: a pair left registered by a preflight that was cut off, whose folder is gone, may be made again.
        _run(["-c", "core.autocrlf=false", "worktree", "add", "--force", "--detach", "-q", str(wt_site), f"{RL.REMOTE}/main"], cwd, timeout=600)
        _run(["-c", "core.autocrlf=false", "worktree", "add", "--force", "--detach", "-q", str(wt_app), f"{RL.REMOTE}/main"], app, timeout=600)
    except BaseException:
        _preflight_cleanup(cwd, app, root)   # the claim never outlives a preflight that could not start
        raise
    return root, wt_site, wt_app


def _preflight_cleanup(cwd: Path, app: Path, root: Path, *, keep_claim: bool = False) -> None:
    """Remove a preflight's two worktrees. They hold no links to anything outside themselves, so removing them
    removes nothing else."""
    for repo, wt in ((cwd, root / "isabi"), (app, root / "isabi-app")):
        if wt.exists():
            _run(["worktree", "remove", "--force", str(wt)], repo, check=False, timeout=300)
    if keep_claim:
        return
    try:
        claim = root / PREFLIGHT_CLAIM
        doc = _read_json_file(claim)
        if not doc or _claim_owner(doc) == (socket.gethostname(), os.getpid()):   # never another preflight's claim
            claim.unlink(missing_ok=True)
        if root.exists() and not any(root.iterdir()):
            root.rmdir()
    except OSError:
        pass


def _void_at(cwd: Path, parts: dict) -> dt.datetime | None:
    """When a preflight of these same commits last failed for a change that waits in line (its `ticketVoid`), on
    whichever PC; None when none did, or the line cannot be read. Never raises."""
    try:
        line = read_line(cwd)
    except (RL.LockError, OSError):
        return None
    found = None
    for e in line:
        void = e.get("ticketVoid")
        if (e.get("state") != "waiting" or not isinstance(void, dict)
                or not all((e.get(k) or {}).get("sha") == (parts.get(k) or {}).get("sha") for k in ("app", "site"))):
            continue
        at = RL._parse_iso(str(void.get("at") or ""))
        if at is not None and (found is None or at > found):
            found = at
    return found


def _void_entry_tickets(cwd: Path, parts: dict, *, by: str, why: str) -> str:
    """A preflight of these commits has just failed a step: a change that waits in line with these same commits (both
    halves the same) loses the ticket an earlier preflight gave it, and its entry says who found what, where
    (`ticketVoid`): a ticket file older than that, still on another PC, does not bring the ticket back (join). It
    keeps its place and is not led until a preflight passes. Never one in the batch being released (the lock is read
    again for each), never the owner's --no-ticket, never for a merge clash (the line finds that itself, at no cost).
    Returns what to add to the message; never raises."""
    if not _tickets_on():
        return ""
    try:
        line = read_line(cwd)
    except (RL.LockError, OSError):
        return ""

    def mine(e: dict) -> bool:
        t = e.get("ticket") or {}
        if not (e.get("state") == "waiting" and bool(t) and not t.get("waived")
                and all((e.get(k) or {}).get("sha") == (parts.get(k) or {}).get("sha") for k in ("app", "site"))):
            return False
        stamp = str((e.get("batch") or {}).get("lockId") or "")
        if not stamp:
            return True
        try:   # read now, not before: a batch may have taken it since
            lock_sha, lock = RL.read_remote_lock(cwd)
        except (RL.LockError, OSError):
            return False
        return not (lock_sha and str(lock.get("lockId") or "") == stamp)

    mark = {"at": RL._iso(RL._now()), "by": str(by)[:80], "pc": socket.gethostname(), "why": " ".join(str(why).split())[:240]}
    voided = []
    for e in line:
        try:
            if mine(e) and _set_fields(cwd, e["id"], {"ticket": None, "ticketVoid": mark}, only_if=mine) is not None:
                voided.append(e["id"])
        except (RL.LockError, OSError):
            pass
    if not voided:
        return ""
    return (f" {', '.join(voided)} waits in line with these same commits: its earlier ticket is void, it keeps its place "
            "and is not led until a preflight of it passes.")


_HOST_PREFLIGHT_SEQ = itertools.count(1)
_HOST_PREFLIGHT_SEQ_LOCK = threading.Lock()


def _next_host_preflight_token() -> str:
    with _HOST_PREFLIGHT_SEQ_LOCK:
        seq = next(_HOST_PREFLIGHT_SEQ)
    return f"{seq:08d}-{uuid.uuid4().hex[:12]}"


def _throttle_flag_off(env_name: str) -> bool:
    return (os.environ.get(env_name) or "").strip().lower() in ("off", "0", "false", "no")


def _throttle_int_env(env_name: str, default: int, *, minimum: int = 0) -> int:
    raw = (os.environ.get(env_name) or "").strip()
    if not raw:
        return default
    try:
        val = int(raw)
    except ValueError:
        return default
    return val if val >= minimum else default


def _throttle_float_env(env_name: str, default: float, *, minimum: float = 0.0) -> float:
    raw = (os.environ.get(env_name) or "").strip()
    if not raw:
        return default
    try:
        val = float(raw)
    except ValueError:
        return default
    return val if (math.isfinite(val) and val >= minimum) else default


def _write_json_atomic_threadsafe(path: Path, doc: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.name}.tmp-{os.getpid()}-{threading.get_ident()}")
    tmp.write_text(json.dumps(doc, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def _leader_sync_mark_path() -> Path:
    explicit = (os.environ.get(LEADER_SYNC_MARK_ENV) or "").strip()
    if explicit:
        return Path(explicit).expanduser().resolve()
    slot_file = (os.environ.get("ISABI_BROWSER_SLOT_FILE") or "").strip()
    if slot_file:
        return Path(f"{Path(slot_file).expanduser().resolve()}.leader-sync")
    pf_dir = (os.environ.get(PREFLIGHT_DIR_ENV) or "").strip()
    if pf_dir:
        return Path(pf_dir).expanduser().resolve().parent / "isabi-browser-suite.lock.leader-sync"
    return Path.home() / ".theo" / "isabi-browser-suite.lock.leader-sync"


def _remove_stale_mark(path: Path, seen_mtime_s: float) -> None:
    try:
        st = path.stat()
        if st.st_mtime != seen_mtime_s:
            return
        path.unlink(missing_ok=True)
    except OSError:
        pass


def _inspect_leader_sync_mark(
    mark_path: Path | None = None,
    *,
    now_ms: int | None = None,
    pid_alive=None,
    stale_ms: int = LEADER_SYNC_STALE_MS,
) -> tuple[str, dict | None, float]:
    path = mark_path or _leader_sync_mark_path()
    now_val = int(time.time() * 1000) if now_ms is None else int(now_ms)
    alive_fn = pid_alive or _pid_alive
    try:
        st = path.stat()
    except OSError:
        return "none", None, 0.0
    doc = _read_json_file(path)
    try:
        pid = int(doc.get("pid") or 0)
    except (TypeError, ValueError):
        pid = 0
    tok = doc.get("token")
    if not isinstance(tok, str) or not tok or pid <= 0:
        state = "none" if (now_val - int(st.st_mtime * 1000)) < 5_000 else "stale"
        return state, None, st.st_mtime
    try:
        at_ms = int(doc.get("atMs") or 0)
        until_ms = int(doc.get("untilMs") or 0)
    except (TypeError, ValueError):
        return "stale", doc, st.st_mtime
    beat_ms = max(int(st.st_mtime * 1000), at_ms)
    live = bool(alive_fn(pid)) and (now_val - beat_ms <= stale_ms) and (until_ms > now_val) and (until_ms - now_val <= LEADER_SYNC_MAX_MS)
    return ("live" if live else "stale"), doc, st.st_mtime


@contextlib.contextmanager
def _hold_leader_sync_mark(cwd: Path, batch: dict, *, label: str, timeout_s: float):
    """Advertise an active release leader `sync_app.py` phase on this host so non-leader heavy/preflight suites yield."""
    mark_path = _leader_sync_mark_path()
    token = uuid.uuid4().hex
    opened_ms = int(time.time() * 1000)
    horizon_ms = max(60_000, min(LEADER_SYNC_MAX_MS, int(max(float(timeout_s or 0), 3600.0) * 1000) + 300_000))
    # The step's limit moves on by the time it queues for the browser (_lead_exec, up to GC.slot_wait_max_s()), so the
    # heartbeat rolls untilMs forward up to the step's longest run; each write stays within LEADER_SYNC_MAX_MS of now
    # (_browser_slot.mjs does not believe a mark further ahead).
    hard_end_ms = opened_ms + int((max(float(timeout_s or 0), 3600.0) + float(GC.slot_wait_max_s())) * 1000) + 300_000
    mark_doc = {
        "token": token,
        "pid": os.getpid(),
        "host": socket.gethostname(),
        "holder": str(batch.get("holder") or ""),
        "lockId": str(batch.get("lockId") or ""),
        "shell": str(batch.get("shell") or ""),
        "label": label,
        "cwd": str(cwd),
        "atMs": opened_ms,
        "untilMs": opened_ms + horizon_ms,
    }
    written = False
    try:
        _write_json_atomic_threadsafe(mark_path, mark_doc)
        written = True
    except OSError:
        written = False
    stop_ev = threading.Event()

    def _heartbeat() -> None:
        while not stop_ev.wait(LEADER_SYNC_HEARTBEAT_S):
            try:
                try:
                    seen_mtime = mark_path.stat().st_mtime_ns
                except OSError:
                    seen_mtime = None
                cur = _read_json_file(mark_path)
                now_ms = int(time.time() * 1000)
                rolled = min(hard_end_ms, now_ms + horizon_ms)
                if rolled > int(mark_doc["untilMs"]):
                    mark_doc["untilMs"] = rolled
                if not cur:
                    _write_json_atomic_threadsafe(mark_path, mark_doc)
                elif cur.get("token") == token:
                    rewrote = False
                    if int(cur.get("untilMs") or 0) < int(mark_doc["untilMs"]):
                        # Only over the file just read (another leader's mark written meanwhile is never replaced);
                        # a replace refused (a reader holds the file on Windows) still counts as a beat.
                        try:
                            if seen_mtime is not None and mark_path.stat().st_mtime_ns == seen_mtime:
                                _write_json_atomic_threadsafe(mark_path, mark_doc)
                                rewrote = True
                        except OSError:
                            mark_path.with_name(f"{mark_path.name}.tmp-{os.getpid()}-{threading.get_ident()}").unlink(missing_ok=True)
                    if not rewrote:
                        os.utime(mark_path, None)
                else:
                    return
            except OSError:
                pass

    hb_thread: threading.Thread | None = None
    if written:
        hb_thread = threading.Thread(target=_heartbeat, daemon=True)
        hb_thread.start()
    try:
        yield mark_path if written else None
    finally:
        stop_ev.set()
        if hb_thread is not None:
            hb_thread.join(timeout=2.0)
        if written:
            try:
                cur = _read_json_file(mark_path)
                if not cur or cur.get("token") == token:
                    mark_path.unlink(missing_ok=True)
            except OSError:
                pass


def _list_host_preflight_slots(
    slots_dir: Path,
    *,
    now_ms: int | None = None,
    pid_alive=None,
    stale_ms: int = PREFLIGHT_HOST_SLOT_STALE_MS,
    max_age_ms: int = PREFLIGHT_HOST_SLOT_MAX_AGE_MS,
    prune: bool = True,
) -> list[dict]:
    now_val = int(time.time() * 1000) if now_ms is None else int(now_ms)
    alive_fn = pid_alive or _pid_alive
    try:
        entries = list(slots_dir.iterdir())
    except OSError:
        return []
    out: list[dict] = []
    for p in entries:
        name = p.name
        if not name.endswith(".json"):
            if prune and ".tmp-" in name:
                try:
                    if now_val - int(p.stat().st_mtime * 1000) > 60_000:
                        p.unlink(missing_ok=True)
                except OSError:
                    pass
            continue
        try:
            mtime_ms = int(p.stat().st_mtime * 1000)
        except OSError:
            continue
        doc = _read_json_file(p)
        if doc.get("withdrawn") is True:
            if prune:
                try:
                    p.unlink(missing_ok=True)
                except OSError:
                    pass
            continue
        tok = doc.get("token")
        try:
            pid = int(doc.get("pid") or 0)
            at_ms = int(doc.get("atMs") or 0)
        except (TypeError, ValueError):
            pid, at_ms = 0, 0
        if not isinstance(tok, str) or not tok or pid <= 0 or at_ms <= 0:
            if prune and now_val - mtime_ms > 60_000:
                try:
                    p.unlink(missing_ok=True)
                except OSError:
                    pass
            continue
        if (not alive_fn(pid)) or (now_val - mtime_ms > stale_ms) or (now_val - at_ms > max_age_ms) or (at_ms - now_val > max_age_ms):
            if prune:
                try:
                    p.unlink(missing_ok=True)
                except OSError:
                    pass
            continue
        out.append({
            "token": tok,
            "pid": pid,
            "slug": str(doc.get("slug") or ""),
            "branch": str(doc.get("branch") or ""),
            "holder": str(doc.get("holder") or ""),
            "state": "running" if doc.get("state") == "running" else "waiting",
            "committed": bool(doc.get("committed")),
            "atMs": at_ms,
            "startedMs": int(doc.get("startedMs") or 0),
            "prio": bool(doc.get("prio")),
            "path": p,
        })
    out.sort(key=_host_slot_key)
    return out


def _host_slot_key(s: dict) -> tuple:
    """The order preflights take the host slot in: one for a change the owner put first in line ("owner priority
    jump"), then first come, first served. A preflight that runs is never interrupted."""
    return (0 if s.get("prio") else 1, int(s["atMs"]), str(s["token"]))


def _preflight_host_max(*, leader_sync_live: bool, on_battery: bool, quiet_host: bool) -> int:
    """Host preflight concurrency cap: 1 (or ISABI_PREFLIGHT_LEADER_SYNC_MAX) during active leader sync,
    1 on battery/quiet-host, else 2 (or ISABI_PREFLIGHT_MAX; 0 = unlimited)."""
    if leader_sync_live:
        return _throttle_int_env(PREFLIGHT_LEADER_SYNC_MAX_ENV, DEFAULT_PREFLIGHT_LEADER_SYNC_MAX, minimum=0)
    raw_max = (os.environ.get(PREFLIGHT_MAX_ENV) or "").strip()
    if raw_max:
        val = _throttle_int_env(PREFLIGHT_MAX_ENV, DEFAULT_PREFLIGHT_HOST_MAX, minimum=0)
        if val == 0:
            return -1  # unlimited
        return min(val, 1) if (on_battery or quiet_host) else val
    return 1 if (on_battery or quiet_host) else DEFAULT_PREFLIGHT_HOST_MAX


@contextlib.contextmanager
def _acquire_host_preflight_slot(store_root: Path, *, slug: str, branch: str, holder: str, say, priority: bool = False):
    """FIFO host preflight slot limiting concurrent preflight suites & heavy builds on the host (a preflight's merge
    and static checks run before it asks: "quick part first" in preflight). `priority`: the
    preflight of a change the owner put first in line goes ahead of the ones that wait (_host_slot_key)."""
    if _throttle_flag_off(PREFLIGHT_THROTTLE_ENV):
        yield
        return
    slots_dir = store_root / PREFLIGHT_HOST_SLOTS_DIRNAME
    token = _next_host_preflight_token()
    at_ms = int(time.time() * 1000)
    slot_file = slots_dir / f"{os.getpid()}-{token}.json"
    slot_doc = {
        "token": token,
        "pid": os.getpid(),
        "host": socket.gethostname(),
        "slug": slug,
        "branch": branch,
        "holder": holder,
        "state": "waiting",
        "committed": False,
        "atMs": at_ms,
        "startedMs": 0,
    }
    if priority:
        slot_doc["prio"] = True
    my_key = _host_slot_key({"prio": bool(priority), "atMs": at_ms, "token": token})
    try:
        slots_dir.mkdir(parents=True, exist_ok=True)
        _write_json_atomic_threadsafe(slot_file, slot_doc)
    except OSError:
        yield
        return

    wait_max_s = _throttle_float_env(PREFLIGHT_SLOT_WAIT_MAX_ENV, float(DEFAULT_PREFLIGHT_SLOT_WAIT_S), minimum=0.0)
    poll_s = _throttle_float_env(PREFLIGHT_THROTTLE_POLL_ENV, PREFLIGHT_THROTTLE_POLL_S, minimum=0.02)
    deadline_mono = time.monotonic() + wait_max_s
    last_why = ""
    last_log_mono = 0.0
    mark_path = _leader_sync_mark_path()
    sync_throttle_off = _throttle_flag_off(LEADER_SYNC_THROTTLE_ENV)
    probe_host = (_lead_exec is _ORIG_LEAD_EXEC)

    def _touch_slot() -> None:
        try:
            os.utime(slot_file, None)
        except FileNotFoundError:
            try:
                _write_json_atomic_threadsafe(slot_file, slot_doc)
            except OSError:
                pass
        except OSError:
            pass

    stop_hb = threading.Event()
    hb_thread: threading.Thread | None = None
    try:
        while True:
            now_ms = int(time.time() * 1000)
            ls_state, ls_doc, ls_mtime = ("none", None, 0.0) if sync_throttle_off else _inspect_leader_sync_mark(mark_path, now_ms=now_ms)
            if ls_state == "stale":
                _remove_stale_mark(mark_path, ls_mtime)
            leader_sync_live = ls_state == "live"
            on_bat = _on_battery()
            quiet_host = BL.is_quiet_host_active(probe_disk=probe_host)
            max_slots = _preflight_host_max(leader_sync_live=leader_sync_live, on_battery=on_bat, quiet_host=quiet_host)

            others = [s for s in _list_host_preflight_slots(slots_dir, now_ms=now_ms) if s["token"] != token]
            running = [s for s in others if s["state"] == "running"]
            ahead = [s for s in others if s["state"] == "waiting" and _host_slot_key(s) < my_key]

            blocked = False
            why = ""
            if max_slots == 0:
                blocked = True
                who_ls = str((ls_doc or {}).get("holder") or "leader")
                why = f"active release leader sync ({who_ls}) holds new preflights at the doorway"
            elif max_slots > 0 and len(running) + len(ahead) >= max_slots:
                blocked = True
                mode = "during leader sync" if leader_sync_live else ("on battery/quiet host" if (on_bat or quiet_host) else "on this host")
                names = ", ".join(s["branch"] or s["slug"] for s in running[:3]) or "none yet"
                why = f"{len(running)} preflight(s) active ({names}){f' and {len(ahead)} ahead' if ahead else ''}; cap is {max_slots} {mode}"

            if not blocked or time.monotonic() >= deadline_mono:
                if max_slots > 0 and time.monotonic() < deadline_mono:
                    slot_doc["state"] = "running"
                    slot_doc["committed"] = False
                    slot_doc["startedMs"] = int(time.time() * 1000)
                    try:
                        _write_json_atomic_threadsafe(slot_file, slot_doc)
                    except OSError:
                        break
                    cur_others = [s for s in _list_host_preflight_slots(slots_dir, prune=False) if s["token"] != token]
                    cur_blocking = [
                        s for s in cur_others
                        if (s["state"] == "running" and s.get("committed")) or _host_slot_key(s) < my_key
                    ]
                    if len(cur_blocking) >= max_slots:
                        slot_doc["state"] = "waiting"
                        slot_doc["committed"] = False
                        slot_doc["startedMs"] = 0
                        try:
                            _write_json_atomic_threadsafe(slot_file, slot_doc)
                        except OSError:
                            pass
                        time.sleep(min(poll_s, 0.05))
                        continue
                slot_doc["state"] = "running"
                slot_doc["committed"] = True
                slot_doc["startedMs"] = slot_doc["startedMs"] or int(time.time() * 1000)
                try:
                    _write_json_atomic_threadsafe(slot_file, slot_doc)
                except OSError:
                    break
                break

            now_mono = time.monotonic()
            if why != last_why or now_mono - last_log_mono >= 60.0:
                say(f"[preflight] throttle wait ({branch}): {why}")
                last_why = why
                last_log_mono = now_mono
            time.sleep(min(poll_s, max(0.02, deadline_mono - now_mono)))
            _touch_slot()

        def _hb_loop() -> None:
            while not stop_hb.wait(LEADER_SYNC_HEARTBEAT_S):
                _touch_slot()

        hb_thread = threading.Thread(target=_hb_loop, daemon=True)
        hb_thread.start()
        yield
    finally:
        stop_hb.set()
        if hb_thread is not None:
            hb_thread.join(timeout=2.0)
        try:
            slot_file.unlink(missing_ok=True)
        except OSError:
            try:
                _write_json_atomic_threadsafe(slot_file, {"withdrawn": True, "token": token})
            except OSError:
                pass


def _wait_for_leader_sync_clear(say, *, what: str) -> None:
    """Pause before heavy uncached browser/sync preflight steps while an active release leader runs sync_app.py."""
    if _throttle_flag_off(PREFLIGHT_THROTTLE_ENV) or _throttle_flag_off(LEADER_SYNC_THROTTLE_ENV):
        return
    mark_path = _leader_sync_mark_path()
    wait_max_s = _throttle_float_env(
        PREFLIGHT_LEADER_SYNC_WAIT_MAX_ENV, float(DEFAULT_PREFLIGHT_LEADER_SYNC_WAIT_S), minimum=0.0
    )
    poll_s = _throttle_float_env(PREFLIGHT_THROTTLE_POLL_ENV, PREFLIGHT_THROTTLE_POLL_S, minimum=0.02)
    deadline_mono = time.monotonic() + wait_max_s
    logged = False
    last_log_mono = 0.0
    while True:
        state, doc, mtime_s = _inspect_leader_sync_mark(mark_path)
        if state == "stale":
            _remove_stale_mark(mark_path, mtime_s)
            return
        if state != "live":
            if logged:
                say(f"[preflight] release leader sync finished: resuming {what}")
            return
        now_mono = time.monotonic()
        if now_mono >= deadline_mono:
            say(f"[preflight] WARN: leader sync wait limit ({wait_max_s:.0f}s) reached; continuing {what}")
            return
        if not logged or now_mono - last_log_mono >= 60.0:
            who = str((doc or {}).get("holder") or "leader")
            ver = f" v{doc['shell']}" if (doc or {}).get("shell") else ""
            say(f"[preflight] holding {what} while release leader {who}{ver} runs sync_app.py")
            logged = True
            last_log_mono = now_mono
        time.sleep(min(poll_s, max(0.02, deadline_mono - now_mono)))


class _RebuildPreflight(BatchError):
    """The next expensive step needs a fresh merge and version plan."""


# A step whose browser wait gave up before it was let in (release continuity, owner 2026-12-21): the 6:39 AM preflight
# waited 45 minutes for the PC's browser slot, and ended FAILED with no test run. Proven only from the step's own log:
# the slot's own words (isabi-app build/_browser_slot.mjs, or _browser_lanes.py for the desktop + mobile pair), no
# line of the slot letting it in, and no test result. Anything else that fails is a failure, as before.
_SLOT_TIMEOUT_RE = re.compile(r"Timed out after \d+s waiting for browser-suite slot |Timed out waiting for outer browser slot")
_SLOT_ADMITTED_RE = re.compile(r"\[browser-slot\] (?:Acquired browser slot|.* starts after \d)")
_TEST_RESULT_RE = re.compile(r"^\s*(?:\[(?:PASS|FAIL|OK)\]|PASS\b|FAIL\b|ok \d|not ok \d|[✓✔✗✘])", re.M)


def _slot_timeout_proven(unit: dict, rc: int, log: Path) -> bool:
    """The step never got this PC's browser slot, so nothing in it was judged: an ordinary exit that is not 0 (not
    stopped at its limit, -9, nor unable to start, -2) of a browser step (main or named gates; never the sync, whose
    other gates may have run), whose log has the slot's time-out, nothing let in and no test result."""
    if rc <= 0 or unit.get("step") not in ("main", "gates"):
        return False
    try:
        text = log.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return False
    if not _SLOT_TIMEOUT_RE.search(text) or _SLOT_ADMITTED_RE.search(text):
        return False
    rest = "\n".join(ln for ln in text.splitlines() if not _SLOT_TIMEOUT_RE.search(ln))
    return not _TEST_RESULT_RE.search(rest)


def _check_preflight_inputs(cwd: Path, app: Path, parts: dict, main: dict, ver: str, level: str) -> None:
    for kind, repo in (("site", cwd), ("app", app)):
        part = parts.get(kind)
        refs = ["refs/heads/main"]
        if part:
            refs.append(f"refs/heads/{part['branch']}")
        lines = _out(["ls-remote", RL.REMOTE, *refs], repo, timeout=150).splitlines()
        tips = {ref: sha for sha, ref in (line.split() for line in lines)}
        if part and tips.get(refs[1]) != part["sha"]:
            raise BatchError("The change moved during preflight. Retry with the current branches.")
        if not tips.get(refs[0]) or tips[refs[0]] != main[kind]:
            raise _RebuildPreflight("A main moved during preflight.")
    if batch_version(cwd, app, level=level) != ver:
        raise _RebuildPreflight("The release version changed during preflight.")


def _check_preflight_change(cwd: Path, app: Path, parts: dict) -> None:
    """The change's own branches, read on the remote now: each must still be at the commit being checked. For a
    preflight whose reservation only watches (shadow): it reads its inputs inside the host slot too, and a change that
    moved, or cannot be read, ends it there with no ticket (the passes it kept stay, by trees)."""
    for kind, repo in (("site", cwd), ("app", app)):
        part = parts.get(kind)
        if not part:
            continue
        ref = f"refs/heads/{part['branch']}"
        tips = {r: s for s, r in (ln.split() for ln in _out(["ls-remote", RL.REMOTE, ref], repo, timeout=150).splitlines()
                                  if len(ln.split()) == 2)}   # noqa: PLR2004
        if tips.get(ref) != part["sha"]:
            raise BatchError("The change moved during preflight. Retry with the current branches.")


def preflight(cwd: Path = ISABI_ROOT, *, holder: str, summary: str = "", app_branch: str = "", site_branch: str = "",
              gates: tuple[str, ...] | list[str] = (), full: bool | None = None, retries: int = 1, keep: bool = False,
              quiet: bool = False, log_note: str = "", change: str = "", priority: bool = False,
              tools_lane: bool = False, _queued: dict | None = None, _lease=None, _request_token: str = "",
              _host_request: bool = False) -> tuple[str, str]:
    """The entry ticket of one change (see "entry tickets" above). `_lease` (ticket_entry: is the check run marked on
    the entry in line still this one?): asked inside the host slot and before the ticket is written; a run that lost
    its mark to another one writes no ticket. `priority`: the owner put this change first in line
    ("owner priority jump"), so this preflight goes ahead of other sessions' for the host slot and the browser seats;
    read from the line by itself when the change already waits there with the mark. `tools_lane` (the preflight
    command asks for it): a change of release tools and checks only runs the checks of "the tools lane" instead, with
    no browser suite and no ticket, because ship pushes it straight to main. Returns (state, message):
    PASSED  every step passed (or had already passed on these same trees); the ticket is written
    CLASH   the change does not merge with current main: rebase it, push, run again
    FAILED  a step failed; the log named in the message says which check, on main plus this change alone
    BATTERY this PC ran on battery for PREFLIGHT_BATTERY_WAIT_MIN before a browser step: stopped, nothing failed
    NOTHING everything named is on main already"""
    def say(text: str) -> None:
        if not quiet:
            print(text, flush=True)

    holder = holder.strip() or "preflight"
    pf_started_at = RL._iso(RL._now())   # on the ticket beside its end (`at`): when this preflight was started
    if not app_branch and not site_branch:
        raise BatchError("name what to check: --app-branch (isabi-app) and/or --site-branch (isabi)")
    # Phase 6 (owner 2026-12-12): every release gate by default for a change that is not scoped, so its ticket is ready
    # for a batch that only has to deploy (exact code, rule 4); a scoped change keeps its scoped preflight (the
    # micro-lane's ticket). --suites-only, ISABI_PREFLIGHT_FULL=off or ISABI_EXACT_FIRST=off: the suites only, as before.
    full_by_default = full is None and _preflight_full_default()
    full = bool(full)
    if tools_lane:
        lane = _tools_lane(cwd, holder=holder, app_branch=app_branch, site_branch=site_branch, gates=gates, push=False,
                           retries=retries, keep=keep, quiet=quiet)
        if lane is not None:   # release tools and checks only: its checks ran, and it needs no ticket
            return lane
    try:
        app: Path | None = app_root(cwd)
    except RL.LockError:
        if app_branch:
            raise
        app = None
    cleaned_gates = _validate_join_gates(gates, cwd=cwd, has_app=bool(app_branch), skipped_out=[])
    parts: dict[str, dict] = {}
    for kind, branch, repo in (("app", app_branch, app), ("site", site_branch, cwd)):
        if not branch:
            continue
        label = "isabi-app" if kind == "app" else "isabi"
        sha = _remote_branch(repo, branch, label)
        _fetch_main(repo)
        if RL._in(repo, sha, f"{RL.REMOTE}/main"):
            say(f"NOTE: {label} {branch} ({sha[:7]}) is already on main.")
            continue
        parts[kind] = {"branch": branch.removeprefix("origin/").removeprefix("refs/heads/"), "sha": sha}
    if not parts:
        return "NOTHING", "everything named is already on origin/main: nothing to check or release."
    _validate_entry_log_anchors(summary, log_note, cwd=cwd, app=app, parts=parts)
    if app is None:
        app = app_root(cwd)
    RL._fetch_main(cwd)   # the owner's levels switch is read from isabi origin/main, also for an app-only change
    # The number this change would ship as alone: its level (--change, else its commits) above the floor.
    inferred = _entry_change(cwd, app, parts)
    if str(change or "").strip():
        try:
            kind_pf = {"kind": SV.normalize_kind(change), "from": "declared", "commit": "", "unknown": []}
        except ValueError as exc:
            raise BatchError(f"--change: {exc}") from None
    else:
        kind_pf = inferred
    _check_change_kind(cwd, kind_pf, inferred)
    version_level = SV.highest([kind_pf["kind"]])
    ver = batch_version(cwd, app, level=version_level)
    say(f"[preflight] change kind: {_change_text(kind_pf)}; alone it would ship as v{ver}")
    first = bool(priority)
    came_back = None
    line_now = []
    if not first or (not full and _tickets_on()):
        # Best effort: a line that cannot be read changes nothing.
        try:
            line_now = read_line(cwd)
        except RL.LockError:
            line_now = []
        # Marked first in line already (prioritize, or Ship Next on the phone)? Then its preflight is the thing the
        # line waits for.
        first = first or any(e.get("state") == "waiting" and _priority(e)
                             and all((e.get(k) or {}).get("sha") == (parts.get(k) or {}).get("sha") for k in ("app", "site"))
                             for e in line_now)
        # Left out of a batch for a failed gate before (rule 7 of the tickets): the ticket it comes back with must have
        # run every release gate, so this preflight runs them too.
        came_back = _came_back_after_gate(line_now, parts) if (not full and _tickets_on()) else None
    if first:
        say("[preflight] the owner put this change first in line: its preflight goes ahead of other sessions' for the "
            "host slot and the browser seats (behind the release leader)")
    if came_back is not None:
        full = True
        say(f"[preflight] {came_back['id']} for this branch was left out of a batch for a failed gate (or waits marked "
            "suspect): this preflight also runs sync_app.py with every release gate (--full), the only ticket such a "
            "change comes back with")
    slug = _preflight_slug(parts)
    name = re.sub(r"[^A-Za-z0-9]+", "-", (parts.get("app") or parts.get("site"))["branch"]).strip("-")[:40] or "change"
    root = _store_dir(PREFLIGHT_DIR_ENV, "isabi-preflight") / slug
    wt_site, wt_app = root / "isabi", root / "isabi-app"
    reservation = _reservation(cwd)
    enforce = bool(reservation and reservation.enforced)
    # An owner's priority jump can use the existing isolated ticket path while another
    # preflight tests. It does not take, interrupt or release the ordinary test lease.
    # Keep enforce=True for all input checks and private pass outputs. The locked
    # leader always obtains its own fence, even for a priority ticket.
    if enforce and first:
        reservation = RR.Reservation("shadow")
        say("[preflight] owner priority: isolated tests can run alongside an ordinary reservation")
    if _queued and any((_queued.get(k) or {}).get("sha") != (parts.get(k) or {}).get("sha") for k in ("app", "site")):
        raise BatchError("The queued change moved before preflight. Retry with the current branches.")
    root.mkdir(parents=True, exist_ok=True)
    _preflight_claim(root)

    def watched_inputs() -> None:
        """Not enforced: the same inputs are still read at the two moments that decide a ticket, inside the host slot
        (attempt) and right before it is written (validate). Fail closed: a change that moved, or a run that lost its
        mark on the entry in line, writes nothing. A main that moved is left to the rules as they are (the slot's own
        look at it below, and the check before the lock)."""
        if reservation:   # shadow: enforcement reads all of it at every step (_check_preflight_inputs)
            _check_preflight_change(cwd, app, parts)
        if _lease is not None and not _lease():
            raise BatchError("This check is no longer the one marked on the change in line (another run took its "
                             "place, or the change left the line). Discarding the result.")

    def run(slot_held: bool = False):
        """The preflight's steps, as a generator. It merges main plus this change and runs the seconds-fast static
        checks, then pauses once (`yield`, giving the main it merged onto) before its first step that needs the host
        slot; the caller takes the slot and resumes it. It returns (state, message) at its end, or at once on a CLASH
        or a static check that failed: those never wait for the slot (see "quick part first" below). With
        `slot_held` (started again inside the slot) it never pauses."""
        nonlocal pf_run
        _preflight_cleanup(cwd, app, root, keep_claim=True)
        # The ticket these commits had is void from here: a preflight that now fails, or clashes with a main that has
        # moved, must not leave the older pass standing. (After the claim: never under a preflight that is running.)
        _ticket_path(parts).unlink(missing_ok=True)
        logs = RL.git_dir(cwd) / PREFLIGHT_LOG_DIR
        logs.mkdir(exist_ok=True)
        entry = {"id": f"preflight-{slug}", "holder": holder, "summary": " ".join(summary.split()) or "preflight",
                 "gates": cleaned_gates, **parts}
        notes: list[str] = []
        wsl_res = None
        if not keep and _can_wsl_merge(cwd, app):
            for repo in (cwd, app):
                _fetch_main(repo)
            wsl_res = _wsl_prepare_solo_merges(cwd, app, [entry], ver=ver, preflight_finalize=True)
        if wsl_res is not None:
            if wsl_res.get("abort_batch_error"):
                raise BatchError(str(wsl_res["abort_batch_error"]))
            r0 = wsl_res["results"][0]
            if not r0["ok"]:
                return "CLASH", (f"{r0['why']}. Rebase the branch onto origin/main, push it, and run preflight again (nothing was "
                                 "tested: the line would have left this change out for the same reason).")
            _run(["-c", "core.autocrlf=false", "worktree", "add", "--force", "--detach", "-q", str(wt_site), r0["site_sha"]], cwd, timeout=600)
            _run(["-c", "core.autocrlf=false", "worktree", "add", "--force", "--detach", "-q", str(wt_app), r0["app_sha"]], app, timeout=600)
            main = wsl_res["main"]
            base_ver = wsl_res["base_ver"]
            shell = r0["shell"]
            kept_floor = [str(r0.get("minShellKept") or "")] if r0.get("minShellKept") else []
            notes.extend(r0["notes"])
        else:
            for repo in (cwd, app):
                _fetch_main(repo)
            _run(["-c", "core.autocrlf=false", "worktree", "add", "--force", "--detach", "-q", str(wt_site), f"{RL.REMOTE}/main"], cwd, timeout=600)
            _run(["-c", "core.autocrlf=false", "worktree", "add", "--force", "--detach", "-q", str(wt_app), f"{RL.REMOTE}/main"], app, timeout=600)
            main = {"app": _head(wt_app), "site": _head(wt_site)}
            base_ver = shell_ver_of(_blob(wt_app, "HEAD:sw.js"))
            if not base_ver:
                raise BatchError(f"cannot read the shell version of isabi-app origin/main ({wt_app}/sw.js)")
            has_app = bool((parts.get("app") or {}).get("sha"))
            ok, why, brought, _on_main = _merge_entry(wt_site, wt_app, entry, base_ver, notes,
                                                      target_ver=ver if has_app else base_ver)
            if not ok:
                return "CLASH", (f"{why}. Rebase the branch onto origin/main, push it, and run preflight again (nothing was "
                                 "tested: the line would have left this change out for the same reason).")
            shell = ""
            if has_app or "app" in brought:   # the batch's own rule (_assemble): a Command Center change gets the number
                _bump(wt_app, ver, 1)
                shell = ver
            kept_floor = []
            _ensure_min_sync_shell_window(wt_site, wt_app, shell or base_ver, notes, kept_out=kept_floor)
        if slot_held:   # begun again on a newer main: the very one it merged onto
            pf_run = _overlap_note(lambda: RO.preflight_started(main, pf_run)) or pf_run
        batch = {"lockId": f"preflight-{slug}", "holder": holder, "shell": shell, "entries": [entry], "base": main}
        scope = _compute_batch_scope(wt_site, wt_app, batch, force_full=full)
        is_scoped = (not full) and scope.get("tier") == "scoped" and _sync_takes_scoped_fast_track(wt_site)
        run_full = full or (full_by_default and not is_scoped)   # Phase 6: every release gate unless scoped
        if is_scoped:
            batch["scope"] = scope
            level = "scoped"
            want = ("static", "gates", "main", "sync")
        else:
            batch["scope"] = {"tier": "full", "reason": scope.get("reason") or ("--full requested" if full else "full suite"),
                              "changedApp": [], "changedSite": [], "gates": [], "scopeHash": "",
                              **({"forcedFull": True} if run_full else {}), **_keep_footprint(scope)}
            level = "full" if (run_full or not shell) else "suites"
            want = ("static", "gates", "main", "sync") if level == "full" else ("static", "gates", "main")
        # Forced full whenever the ticket will say "full" (rule 7 reads it as every release gate run), so a live tier
        # never narrows what such a preflight runs.
        units = [u for u in _lead_units(wt_site, wt_app, batch, scope=batch["scope"], force_full=run_full) if u["step"] in want]
        pf_tier_plan = _compute_tier_plan(wt_site, batch, batch["scope"], force_full=run_full) if RS.tiers_mode() != "off" else None
        bf_unit = _browser_free_unit(wt_site, wt_app)
        if bf_unit is not None:   # the last static check: seconds-fast ones answer first
            units.insert(max((n + 1 for n, u in enumerate(units) if u["step"] == "static"), default=0), bf_unit)
        tkey, trees = _trees_key(wt_site, wt_app)

        def validate(final: bool = False) -> None:
            if enforce:
                _check_preflight_inputs(cwd, app, parts, main, ver, version_level)
                if not tkey or _trees_key(wt_site, wt_app)[0] != tkey:
                    raise BatchError("The preflight trees changed. Discarding the result.")
                if reservation.enforced:
                    reservation.check()
            elif final:
                watched_inputs()

        if reservation:
            reservation.version = shell

        def load_have() -> dict[str, dict]:
            """The passes kept for these trees, read now: again after the wait for the slot (a pass may have grown
            too old meanwhile, or a preflight of these commits failed on another PC)."""
            got = _load_passes(tkey) if _passes_on() else {}
            void_at = _void_at(cwd, parts) if got else None
            if void_at is not None:   # passes from before that failure do not answer it: those steps run again
                got = {k: v for k, v in got.items() if (RL._parse_iso(str(v.get("at") or "")) or void_at) > void_at}
            return got

        have = load_have()
        env = _lead_env(holder)
        for k in _PASS_SKIP_ENVS:                       # a preflight is a check: this shell's shortcuts do not apply to it
            env.pop(k, None)
        env.pop("ISABI_BROWSER_SLOT_PRIORITY", None)   # a preflight is nobody's release: its suites wait their turn
        if first:   # ...ahead of other sessions' suites when the owner put this change first; behind the leader's
            env["ISABI_BROWSER_SLOT_PRIORITY"] = PRIORITY_SLOT_ENV_VALUE
        env["ISABI_APP_SRC"] = str(wt_app)              # sync_app.py reads this pair, whatever this shell's own setting says
        env[PREFLIGHT_RUN_ENV] = "1"
        if kept_floor:                                  # MIN_SYNC_SHELL_VER kept uncounted: sync_app.py notes, never stops
            env[MIN_SHELL_KEPT_ENV] = kept_floor[-1]
        tag = f"{name}-{slug[3:11]}"[:48]
        say(f"[preflight] main ({main['site'][:7]} / {main['app'][:7]}) plus this change, as batch "
            f"{('v' + shell) if shell else '(no shell change)'}: {len(units)} steps ({level}); logs in {logs}")
        if is_scoped:
            say(f"[preflight] scope: scoped fast-track ({scope.get('reason')})")
        if pf_tier_plan is not None:
            pf_sel = len(pf_tier_plan.get("selectedGates") or ())
            pf_tot = pf_sel + len(pf_tier_plan.get("skippedGates") or ())
            say(f"[preflight] tier ({pf_tier_plan.get('mode', 'shadow')}): {pf_tier_plan.get('displayName')} ({pf_sel}/{pf_tot} gates)")
        idx = 0
        ran: list[str] = []
        bat_reruns: dict[str, int] = {}
        in_slot = slot_held   # the host slot is taken (held already, or the caller resumed this after its one pause)
        pf_t0 = _mono()
        pf_sync_wait_s = 0.0
        pf_gate_queued: dict[str, float] = {}
        pf_slot_holder_queued = 0.0

        def battery_rerun(u: dict, failed_logs: list[Path], note: str) -> bool:
            """As in lead: a browser step that failed on battery is not counted and runs again on AC (at most
            BATTERY_RERUNS_PER_STEP times); a battery failure must never void this change's ticket."""
            n = bat_reruns.get(u["key"], 0) + 1
            if n > BATTERY_RERUNS_PER_STEP:
                return False
            bat_reruns[u["key"]] = n
            for lg in failed_logs:
                try:
                    lg.replace(lg.with_name(lg.stem + f".battery{n}.log"))
                except OSError:
                    pass
            say(f"[preflight] {u['label']}: {note} while this PC was on battery: not counted; it runs again on AC "
                f"({n} of {BATTERY_RERUNS_PER_STEP})")
            return True

        while idx < len(units):
            i = idx + 1
            unit = units[idx]
            key, label = unit["key"], unit["label"]
            pass_key = unit.get("pass_key") or key
            if key in ran:   # passed earlier in this run, beside a suite that failed on battery
                idx += 1
                continue
            if not in_slot and (unit["step"] != "static" or key == BROWSER_FREE_KEY):
                # The quick part is done: the change merged and the seconds-fast checks passed. Only now does this
                # preflight wait for the host slot. Its own clock (preflightSecs) leaves that wait out, as before.
                n_quick = sum(1 for k in ran if k.startswith("static:"))
                say(f"[preflight] merged onto main; {n_quick} quick check{'s' if n_quick != 1 else ''} passed in "
                    f"{max(0.0, _mono() - pf_t0):.0f}s; next: {label}, once this preflight has the host slot")
                t_wait = _mono()
                yield main
                in_slot = True
                pf_t0 += _mono() - t_wait
                validate()
                have = load_have()   # read again: kept passes are judged at the time they are used
            if pass_key in have:
                if in_slot:
                    validate()
                say(f"[preflight] PASS {label} (already passed on these same trees at {have[pass_key].get('at')})")
                ran.append(key)
                idx += 1
                continue
            if unit["step"] in POWER_STEPS or key == BROWSER_FREE_KEY:   # minutes of parallel gates: the leader first
                _w0 = time.monotonic()
                _wait_for_leader_sync_clear(say, what=f"preflight {name} ({label})")
                pf_sync_wait_s += round(max(0.0, time.monotonic() - _w0), 1)
            # The browser-free gates were in the sync step, which waits for AC and does not count a failure on
            # battery: they keep that rule (a gate can time out on a throttled CPU without a browser too).
            power_unit = unit["step"] in POWER_STEPS or key == BROWSER_FREE_KEY
            if power_unit and not _wait_for_ac(say, max_s=PREFLIGHT_BATTERY_WAIT_MIN * 60,
                                               what=f"preflight {name} ({label})"):
                return "BATTERY", (f"this PC ran on battery for {PREFLIGHT_BATTERY_WAIT_MIN} min before {label}: preflight "
                                   f"stopped there (browser suites time out on battery), nothing failed. Steps passed so "
                                   f"far: {', '.join(ran) or 'none'} (kept for these same trees). Run preflight again on AC.")
            if (
                key == "main:desktop"
                and idx + 1 < len(units)
                and units[idx + 1]["key"] == "main:mobile"
                and (units[idx + 1].get("pass_key") or units[idx + 1]["key"]) not in have
                and units[idx + 1]["key"] not in ran
                and _parallel_main_lanes(leader=False) >= 2
            ):
                u_d, u_m = unit, units[idx + 1]
                validate()
                if reservation:
                    reservation.stage("TESTING", "Desktop and mobile")
                u_d["no_renew"] = True
                u_m["no_renew"] = True
                log_d = logs / f"{tag}-{i:02d}-{re.sub(r'[^A-Za-z0-9]+', '-', u_d['key'])[:60].strip('-')}.log"
                log_m = logs / f"{tag}-{i + 1:02d}-{re.sub(r'[^A-Za-z0-9]+', '-', u_m['key'])[:60].strip('-')}.log"
                res_list, _pair_wall = _run_main_pair_lanes(
                    [u_d, u_m], [log_d, log_m], env, wt_site, wt_app,
                    retries=retries, label_prefix=f"preflight {name}", tag_prefix="preflight", say=say, renew_cb=None,
                    validate=validate if enforce else None,
                )
                validate()
                pair_q = round(max(
                    float(u_d.get("_pair_slot_queued_secs") or 0.0),
                    max((float(r.get("queued_secs") or 0.0) for r in res_list), default=0.0),
                ), 1)
                if pair_q >= 1.0:
                    pf_gate_queued["isabi-app/build/verify_mfg.mjs"] = round(
                        pf_gate_queued.get("isabi-app/build/verify_mfg.mjs", 0.0) + pair_q, 1
                    )
                for res in res_list:
                    if res["rc"] != 0:
                        continue
                    ru, rsecs, rtries = res["unit"], res["secs"], res["tries"]
                    rk, rlabel = ru["key"], ru["label"]
                    r_pass_key = ru.get("pass_key") or rk
                    say(f"[preflight] PASS {rlabel} ({rsecs:.0f}s{', on try ' + str(rtries) if rtries > 1 else ''})")
                    ran.append(rk)
                    if _passes_on() and tkey and not _keep_pass(wt_site, wt_app, tkey, trees, r_pass_key, secs=rsecs, by=holder):
                        say(f"[preflight] note: {rlabel} passed, but this pass is not kept for a batch to reuse (the trees are not "
                            "as they were when it started: a check wrote into them; or a gate is set aside on this PC)")
                bad = next(
                    (r for r in res_list if r["rc"] != 0 and not r["stopped_early"]),
                    next((r for r in res_list if r["rc"] != 0), None),
                )
                failed_res = [r for r in res_list if r["rc"] != 0]
                if (failed_res and any(r.get("on_battery") for r in failed_res)
                        and all(r.get("on_battery") or r["stopped_early"] for r in failed_res)
                        and all(bat_reruns.get(r["unit"]["key"], 0) < BATTERY_RERUNS_PER_STEP for r in failed_res)):
                    for r in failed_res:
                        battery_rerun(r["unit"], [r["log"]], f"failed (exit {r['rc']})")
                    continue   # a suite that passed is in `ran`: only the other one runs again
                if bad is not None:
                    bu, blog, brc, bsecs = bad["unit"], bad["log"], bad["rc"], bad["secs"]
                    tail = []
                    if blog.is_file():
                        tail = [ln for ln in blog.read_text(encoding="utf-8", errors="replace").splitlines() if ln.strip()][-25:]
                    say(f"[preflight] FAIL {bu['label']} (exit {brc}; {bsecs:.0f}s)  log: {blog}")
                    for ln in tail:
                        say("   | " + ln[:230])
                    if _request_token and _slot_timeout_proven(bu, brc, blog):   # a request's only: see _slot_timeout_proven
                        return "SLOT_TIMEOUT", (f"{bu['label']} never got this PC's browser slot (its wait gave up before "
                                                f"any test ran): nothing was judged. Log: {blog}.")
                    if pf_tier_plan is not None:
                        bfg, _bfg_ret, bfg_to = _unit_failed_gate(bu, log=blog, tries=int(bad.get("tries") or 1))
                        RT.append_shadow_record(pf_tier_plan, version=shell, lock_id=batch["lockId"], holder=holder,
                                                release_scope=str(batch["scope"].get("tier") or "full"),
                                                failed_gate=bfg or bu["key"], retry_passed=False,
                                                timed_out=bool(bfg_to or brc == -9), source="preflight")
                    return "FAILED", (f"{bu['label']} failed (exit {brc}) on main plus this change alone: the change does not get its "
                                      f"ticket. Log: {blog}. If the same check fails on plain main too, that is main's to fix "
                                      "first; say so to the owner rather than joining with --no-ticket.")
                idx += 2
                continue
            unit["no_renew"] = True   # there is no lock here
            log = logs / f"{tag}-{i:02d}-{re.sub(r'[^A-Za-z0-9]+', '-', key)[:60].strip('-')}.log"
            try:
                if unit.get("gate"):
                    unit["cwd"], unit["argv"] = _gate_command(unit["gate"], wt_site, wt_app)
            except BatchError as exc:
                return "FAILED", f"{label}: {exc}"
            unit_env, notes_file = env, None
            bf_out: Path | None = None
            sync_gates_out: Path | None = None   # the sync's own gate passes, kept for these trees once it ends
            sync_gates_in: Path | None = None    # the gate passes it was told of (a copy, removed once it ends)
            sync_handed = 0   # how many kept gate passes the sync was told of
            # Kept gate by gate only at the full level, with passes on and trees that have a key (each pass written costs
            # sync_app.py two git reads of both trees): the store lead reads for a batch of this one change.
            keep_gates = level == "full" and _passes_on() and bool(tkey) and any(u["key"] == "sync" for u in units)
            if key == BROWSER_FREE_KEY and keep_gates and "sync" not in have:
                bf_out = logs / f"{tag}-{i:02d}-browser-free-passes.json"
                bf_out.unlink(missing_ok=True)
                unit_env = {**env, GATE_PASSES_OUT_ENV: str(bf_out)}
            run_unit = ({**unit, "_progress": reservation}
                        if reservation and key in ("sync", BROWSER_FREE_KEY) else unit)
            tp_file: Path | None = None
            if key == "sync":   # what sync_app.py notes beside its timings: a gate it left out (set aside) among them
                notes_file = logs / f"{tag}-{i:02d}-sync-telemetry.json"
                notes_file.unlink(missing_ok=True)
                unit_env = {**env, SYNC_TELEMETRY_ENV: str(notes_file)}
                if unit.get("tier_plan") and _sync_takes_tier_plan(wt_site):
                    tp_file = logs / f"{tag}-{i:02d}-tier-plan.json"
                    _write_json_atomic(tp_file, unit["tier_plan"])
                    run_unit = {**run_unit, "argv": [*unit["argv"], "--tier-plan", str(tp_file)]}
                # The trees are read once more here, as lead does: a suite since then may have written into them, and
                # then nothing is kept or offered (what ran after that ran on other contents).
                if keep_gates and _trees_key(wt_site, wt_app)[0] == tkey:
                    # Named after these commits and the trees, as lead's after the trees: a file left by a sync of this
                    # preflight that was killed (a PC stop) is then known to be theirs, and is taken in first, only if
                    # sync_app.py found the trees clean at every pass. The commits too: two preflights from one worktree
                    # (an amended message) can merge to the same trees, and each takes in only its own file.
                    sync_gates_out = logs / f"sync-gate-passes-{slug}-{tkey[:16]}.json"
                    if enforce:
                        # An interrupted owner cannot prove a final fence check to the next attempt.
                        sync_gates_out = logs / f"sync-gate-passes-{uuid.uuid4().hex}.json"
                    else:
                        _merge_gate_passes(wt_site, wt_app, tkey, trees, sync_gates_out, left_over=True)
                    unit_env[GATE_PASSES_OUT_ENV] = str(sync_gates_out)
                    # Gates that passed on these same trees (the browser-free gates just now, or a sync run again after
                    # battery) are not run again.
                    sync_gates_in = logs / f"{tag}-{i:02d}-sync-gate-passes-in.json"
                    void_cut = _void_at(cwd, parts) if _kept_gate_count(tkey) else None
                    sync_handed = _offer_gate_passes(tkey, sync_gates_in, after=void_cut)
                    if sync_handed:
                        unit_env[GATE_PASSES_IN_ENV] = str(sync_gates_in)
            t0, tries, rc = time.monotonic(), 1, 0
            on_bat = False
            try:
                while True:
                    if in_slot:
                        validate()
                    if reservation and in_slot:
                        reservation.stage("TESTING", _check_stage(unit))
                    with _PowerWatch() as pw:
                        rc = _lead_exec(run_unit, log, unit_env, wt_site)
                    if in_slot:
                        validate()
                    on_bat = pw.seen and (unit["step"] in POWER_STEPS or key == BROWSER_FREE_KEY)
                    if rc == 0 or on_bat or not unit.get("retry") or tries > retries:
                        break
                    say(f"[preflight] {label}: failed (exit {rc}); running it again ({tries} of {retries})")
                    tries += 1
            finally:
                if tp_file is not None:
                    tp_file.unlink(missing_ok=True)
            secs = round(time.monotonic() - t0, 1)
            s_kept = _read_sync_kept(notes_file) if notes_file is not None else 0
            if sync_gates_out is not None:
                # As lead: whether the step passed or stopped, what did pass is kept, if the trees are still the same.
                # A sync run again (after battery, or a later preflight of these commits) then skips those gates.
                _merge_gate_passes(wt_site, wt_app, tkey, trees, sync_gates_out)
            if sync_gates_in is not None:
                try:   # a copy only; one still held open (a scanner) is left behind, never a reason to stop here
                    sync_gates_in.unlink(missing_ok=True)
                except OSError:
                    pass
            uq = round(float(unit.get("_queued_secs") or 0.0), 1)
            if uq >= 1.0:
                ug = _unit_failed_gate(unit)[0] or key
                pf_gate_queued[ug] = round(pf_gate_queued.get(ug, 0.0) + uq, 1)
            if rc not in (0, -2) and on_bat and battery_rerun(unit, [log], f"failed (exit {rc})"):
                continue   # the top of the loop waits for AC first
            if rc != 0:
                tail = []
                if log.is_file():
                    tail = [ln for ln in log.read_text(encoding="utf-8", errors="replace").splitlines() if ln.strip()][-25:]
                say(f"[preflight] FAIL {label} (exit {rc}; {secs:.0f}s)  log: {log}")
                for ln in tail:
                    say("   | " + ln[:230])
                if _request_token and _slot_timeout_proven(unit, rc, log):   # a request's only: see _slot_timeout_proven
                    return "SLOT_TIMEOUT", (f"{label} never got this PC's browser slot (its wait gave up before any test "
                                            f"ran): nothing was judged. Log: {log}.")
                if pf_tier_plan is not None:
                    p_extra = _read_sync_extra(notes_file) if (key == "sync" and notes_file is not None) else {}
                    pfg, _pfg_ret, pfg_to = _unit_failed_gate(unit, sync_extra=(p_extra if key == "sync" else None), log=log, tries=tries)
                    RT.append_shadow_record(pf_tier_plan, version=shell, lock_id=batch["lockId"], holder=holder,
                                            release_scope=str(batch["scope"].get("tier") or "full"),
                                            failed_gate=pfg or key, retry_passed=False,
                                            timed_out=bool(pfg_to or rc == -9), source="preflight")
                return "FAILED", (f"{label} failed (exit {rc}) on main plus this change alone: the change does not get its "
                                  f"ticket. Log: {log}. If the same check fails on plain main too, that is main's to fix "
                                  "first; say so to the owner rather than joining with --no-ticket.")
            say(f"[preflight] PASS {label} ({secs:.0f}s{', on try ' + str(tries) if tries > 1 else ''})")
            ran.append(key)
            if bf_out is not None:
                # Kept for these trees (the sync step below is told of them, and so is lead's for a batch of this one
                # change) only when sync_app.py found both trees untouched at every pass and they still read the same.
                _merge_gate_passes(wt_site, wt_app, tkey, trees, bf_out, need_clean=True)
            s_notes = _read_sync_notes(notes_file) if notes_file is not None else {}
            s_extra = _read_sync_extra(notes_file) if notes_file is not None else {}
            left_out = s_notes.get("setAsideGates") or []
            if notes_file is not None:
                notes_file.unlink(missing_ok=True)
            pf_slot_holder_queued += float(s_extra.get("slotHolderQueuedSecs") or 0.0)
            for gk, gv in (s_extra.get("gateQueuedSecs") or {}).items():
                pf_gate_queued[gk] = round(pf_gate_queued.get(gk, 0.0) + float(gv), 1)
            if left_out:
                say(f"[preflight] not run, set aside while they fail on main: {', '.join(left_out)} (so this pass of "
                    "sync_app.py is not kept for a batch to reuse)")
            elif sync_handed or s_kept:
                # As lead: a sync that left kept gates out is not a pass of the whole step (a pass dated now would
                # stretch the age of gates that passed earlier). Its gates are kept one by one instead, each dated when
                # it passed, for a batch of this one change to reuse. The ticket is not affected.
                n_kept = _kept_gate_count(tkey)
                say(f"[preflight] {n_kept} gate pass{'es' if n_kept != 1 else ''} of sync_app.py kept for these trees, "
                    "each as it passed, for a batch of this one change to reuse (not the whole step: "
                    f"{s_kept or sync_handed} of its gates passed earlier on these same trees)")
            elif _passes_on() and tkey and not _keep_pass(wt_site, wt_app, tkey, trees, pass_key, secs=secs, by=holder):
                say(f"[preflight] note: {label} passed, but this pass is not kept for a batch to reuse (the trees are not "
                    "as they were when it started: a check wrote into them; or a gate is set aside on this PC)")
            idx += 1
        pf_browser_queued = round(sum(pf_gate_queued.values()) + pf_slot_holder_queued + pf_sync_wait_s, 1)
        ticket = {"v": STORE_V, "app": str((parts.get("app") or {}).get("sha") or ""), "site": str((parts.get("site") or {}).get("sha") or ""),
                  "main": main, "mainShell": base_ver, "key": tkey, "trees": trees, "units": ran, "level": level,
                  **({"scopeHash": scope["scopeHash"]} if is_scoped and scope.get("scopeHash") else {}),
                  "preflightSecs": round(max(0.0, _mono() - pf_t0), 1),
                  "browserQueuedSecs": pf_browser_queued,
                  **({"gateQueuedSecs": dict(sorted(pf_gate_queued.items(), key=lambda kv: (-kv[1], kv[0])))} if pf_gate_queued else {}),
                  **({"shipRequest": _request_token} if _request_token else {}),
                  "gates": cleaned_gates, "startedAt": pf_started_at, "at": RL._iso(RL._now()), "by": holder,
                  "pc": socket.gethostname()}
        if _host_request:
            ticket["supervised"] = True
        if reservation and not in_slot:   # even an all-static ticket needs a current fence
            reservation.claim(DEFAULT_PREFLIGHT_SLOT_WAIT_S)
        validate(final=True)
        if reservation and reservation.enforced:
            # Do not expose a ticket even briefly if READY loses the race to adoption.
            reservation.finish("READY", "Preflight passed")
        _write_json_atomic(_ticket_path(parts), ticket)
        if reservation and not reservation.enforced:
            reservation.finish("READY", "Preflight passed")
        if pf_tier_plan is not None:
            RT.append_shadow_record(pf_tier_plan, version=shell, lock_id=batch["lockId"], holder=holder,
                                    release_scope=str(batch["scope"].get("tier") or "full"), source="preflight")
        return "PASSED", (f"main plus this change passed {len(ran)} step{'s' if len(ran) != 1 else ''} ({level}); the entry "
                          "ticket is written. Join the line now with your usual ship or join command (the same branches and "
                          "gates); a change already in line keeps its place.")

    # Quick part first (owner 2026-12-09). The host slot used to be taken before anything ran, so on 2026-12-09 the
    # Client Portal Phase 7 preflight waited about 1.5 h in line for it and then failed in 8 s on the form-craft dialog
    # list, and its next run waited 10 min to find a CLASH. Now the merge (CLASH) and the static checks (STATIC_GATES,
    # seconds each, no browser) run before the wait, so either answer comes within a minute and a change that cannot
    # pass never holds a place in line. The trees made for them are kept through the wait and used for the steps
    # after it; when main moved meanwhile, the preflight starts again inside the slot on the new main (merge and static
    # checks again: seconds), so its suites still run on the main of the moment.
    def finish(steps) -> tuple[str, str]:
        while True:
            try:
                next(steps)
            except StopIteration as done:
                return done.value

    def attempt():
        nonlocal ver, steps, merged_on, pf_run
        try:
            merged_on = next(steps)
        except StopIteration as done:   # CLASH, a static check failed, or nothing left that needs the slot
            state, msg = done.value
        else:
            if reservation:
                reservation.claim(DEFAULT_PREFLIGHT_SLOT_WAIT_S)
            with _acquire_host_preflight_slot(root.parent, slug=slug, branch=name, holder=holder, say=say, priority=first):
                for repo in (cwd, app):
                    _fetch_main(repo)
                if not enforce:
                    watched_inputs()
                now_main = _main_shas(cwd, app)
                if any(now_main[k] != str(merged_on.get(k) or "") for k in ("app", "site")):
                    if reservation:
                        reservation.stage("REBUILDING", "Main changed")
                    say(f"[preflight] main moved while this preflight waited for the host slot ("
                        f"{merged_on.get('site', '')[:7]} / {merged_on.get('app', '')[:7]} -> {now_main['site'][:7]} / "
                        f"{now_main['app'][:7]}): merging and running the quick checks again on the new main")
                    steps.close()
                    try:   # run() reads it: a release may have shipped meanwhile
                        ver = batch_version(cwd, app, level=version_level)
                    except BatchError as exc:   # the live number could not be read just now: the one from the start
                        if enforce:
                            raise
                        say(f"[preflight] note: the shell number is kept as v{ver} ({str(exc).splitlines()[0]})")
                    steps = run(slot_held=True)
                else:
                    pf_run = _overlap_note(lambda: RO.preflight_started(now_main, pf_run)) or pf_run
                for rebuild in range(3):
                    try:
                        state, msg = finish(steps)
                        break
                    except _RebuildPreflight as exc:
                        if rebuild == 2:
                            raise BatchError("Release inputs keep changing. Retry preflight.") from exc
                        reservation.stage("REBUILDING", "Main or version changed")
                        say(f"[preflight] {exc} Discarding the stage and rebuilding.")
                        for repo in (cwd, app):
                            _fetch_main(repo)
                        ver = batch_version(cwd, app, level=version_level)
                        steps = run(slot_held=True)
        return state, msg

    steps = run()
    merged_on = None
    pf_run = ""   # this preflight in release_overlap.py's log, once it holds the host slot
    pf_state = "ERROR"
    try:
        if reservation:
            ids = [e["id"] for e in ([_queued] if _queued else line_now)
                   if e.get("state") == "waiting" and e.get("id") and RR.submission_id(e) == RR.submission_id(parts)]
            reservation.received(parts, ids)
        try:
            state, msg = attempt()
        except RL.LockError:
            # A priority publication can supersede an ordinary test lease. Retry once
            # outside the host slot, only on a confirmed new base, with a new owner.
            # An expired lease on unchanged main must still fail closed.
            if not (reservation and reservation.lost_preflight and merged_on):
                raise
            for repo in (cwd, app):
                _fetch_main(repo)
            if _main_shas(cwd, app) == merged_on:
                raise
            reservation.close()
            steps.close()
            ver = batch_version(cwd, app, level=version_level)
            say("[preflight] main advanced after lease loss. Discarding old work and rejoining the test queue.")
            reservation = RR.Reservation("enforce")
            reservation.received(parts, ids)
            steps = run()
            state, msg = attempt()
        pf_state = state
    finally:
        if reservation:
            reservation.close()
        steps.close()
        try:
            _overlap_note(lambda: RO.preflight_ended(pf_run, pf_state))
        finally:
            if not keep:
                _preflight_cleanup(cwd, app, root)
    if state == "FAILED" and _lease is None:
        # A queued run voids its entry with its own ownership check in ticket_entry.
        msg += _void_entry_tickets(cwd, parts, by=holder, why=msg)
    return state, msg


# ------------------------------------------------------------------------------------ the tools lane (owner 2026-12-09)
#
# A change that touches release tools and checks only has nothing to deploy and nothing a browser suite can tell, yet
# it joined the line like a Command Center change: a preflight for its ticket (with no shell change that is the "full"
# level, sync_app.py and every gate), then a place behind every release that waits. Since 2026-12-08 the push guard
# lets exactly such commits through to main even while a batch is led ("release tools pushed to isabi main during a
# batch" in release_lock.py), so the wait was only the tooling's own habit, and sessions got around it by pushing by
# hand, with nothing checked first.
# Now the commands ship, join and preflight look first (the functions only when asked: `tools_lane`). When every commit
# a change adds is a plain commit of
#   isabi      files under build/ (RL.tools_only_plan), and/or
#   isabi-app  check scripts and check helpers under build/ that no other tool names (RL.app_checks_only_plan),
# which are the very two rules the guard and the leader read, the change takes the tools lane:
#   1. main plus the change is built in a pair of throwaway trees: the branch as it is when it stands on main, its
#      commits replayed onto main otherwise (a plain rebase; a conflict is a CLASH). The rule is then read again, on
#      exactly the commits that would be pushed;
#   2. the static checks run there (STATIC_GATES), then a syntax check of every script the change touches, then the
#      browser-free release gates when the change reaches what every sync runs, then every gate the change names
#      (all of them: no sync_app.py step follows here that would cover one), every check the release runs by name
#      that the change adds or edits, and every test GitHub CI runs on a push to main that loads what the change
#      touches (see "The release's own checks" below);
#   3. ship and join push those commits to main (isabi-app, then isabi) once the guard lets them through: at once when
#      nobody releases, or when the batch being led carries them; otherwise ship waits, holding no lock and no place
#      in line, and pushes when it may (within --wait; join does not wait). preflight stops after 2 and writes no
#      ticket: none is asked for.
# No shell number, no entry in the line, no deploy, no release-log line. A change with one part that qualifies and one
# that does not, anything the rule refuses, and everything under ISABI_TOOLS_LANE=off or --no-tools-lane goes through
# the line exactly as before. The guard stays the judge: what is asked here first is its own question (RL.
# push_guard_verdict), and the pre-push hook asks it again when the push is made.
TOOLS_LANE_ENV = "ISABI_TOOLS_LANE"   # "off": a tools-only change joins the line like any other (as before 2026-12-09)
TOOLS_LANE_RACES = 3                  # pushes one command loses to a main that moved, before it says WAITING
TOOLS_LANE_SYNTAX_TIMEOUT_S = 300
_TOOLS_LANE_SCRIPT_SUFFIXES = (".py", ".mjs", ".cjs", ".js")
# The release's own checks in the lane (owner 2026-12-09, "build recommendations #1 and #2"). Until then the lane ran
# STATIC_GATES, a syntax check and the gates a session named. A tools change that broke a RELEASE_GATES entry, or
# sync_app.py itself, reached main and was met only by the next batch's sync, with the lock held; a session that
# edited a listed check and named no --gate had its syntax checked, nothing more. Now:
#   a. a change that may reach what every sync runs also runs the browser-free release gates, preflight's own unit
#      (BROWSER_FREE_KEY), as its last static check (_tools_lane_reaches_sync). In isabi that is any build/ file but a
#      check script that nothing the release runs, loads or reads: sync_app.py, a release script, a tool a listed gate
#      imports (deploy_cloudflare.py is loaded by eight of them), a helper, a data file a gate reads. In isabi-app: a
#      check the release runs by name (the speed gate and the main suites too), a check helper build/_*.{mjs,cjs,js},
#      or a check that a listed gate loads, reads or runs, at any depth (_tools_lane_reach: verify_browser_slot.mjs
#      reads the speed gate's source). A change whose sync_app.py can no longer run that unit although main's can is
#      not taken at all: the lane cannot check it, and it goes through the line;
#   b. a check the release runs by name (sync_app.py RELEASE_GATES, SEED_RELEASE_GATES, the speed gate with its
#      arguments; lead's main suites) that the change adds or edits runs as if the change had named it, browser gates
#      included (_tools_lane_own_gates), except one set aside on this PC (the release would not run it either). One
#      that has just passed inside a., on trees that still read the same, is not run a second time: sync_app.py's own
#      passes file says which (GATE_PASSES_OUT_ENV), and is believed only when the change brings no isabi tool of its
#      own (it could be the very code that writes that file).
# Both read the lists from the trees being checked (main plus the change), so a gate the change adds to RELEASE_GATES
# counts. Both are power units, as in preflight: they wait for a leader's sync and for AC (ship and join only within
# --wait), and one that fails while the PC ran on battery ends BATTERY (not counted, no ticket voided), never FAILED.
#   c. the tests GitHub CI runs on a push to main (owner 2026-12-10, "Have the tools lane run the tests of the code it
#      changes") that load what the change touches run before the push, as CI would run them after it
#      (_tools_lane_ci_units). On 2026-12-10 a change to release_batch.py (isabi 869929c) reached main after 7 quick
#      checks: verify_release_batch.py, _lead.py, _catch_up.py and _batch_cap.py, the tests of the release tools, are in
#      no release list (so neither a. nor b. runs them) and run only in CI, after the push. A test loads a file when it
#      is that file, names it (a spawn, a read, an import), or imports a module that imports it, at any depth. Names
#      count in the test's own text only (below it, data files only): the release tools name nearly every gate, so
#      following names through them takes every test for every change (all 32 on 2026-12-10); imports alone took 15
#      for release_batch.py. CI checks out isabi alone, so only isabi files count. The list is read from the trees
#      (.github/workflows/*.yml of isabi; a change to a workflow never takes the lane): only a workflow that runs on
#      push, only steps and jobs with no `if:` (an emergency deploy's steps, its live probe, have one). Gate units like
#      b., with ISABI_ROOT / ISABI_APP_SRC on the lane's trees and never vouched for by a browser-free pass; one already
#      named or run by b. runs once (as named, or as the release runs it), and CI's run takes the place of an own gate
#      b. only names (post-sync, set aside). A tool CI runs that is no check is named, not run, unless it only reads
#      (_TOOLS_LANE_CI_TOOL_RUNS).
_TOOLS_LANE_HELPER_RE = re.compile(r"^build/_[^/]+\.(?:mjs|cjs|js)$")   # a JavaScript helper the checks load
_TOOLS_LANE_RELEASE_SCRIPT_RE = re.compile(r"^build/release_[^/]+\.py$")
_TOOLS_LANE_SYNC_ROOTS = ("build/sync_app.py", "build/release_batch.py")   # what they load or read counts too
_TOOLS_LANE_REACH_MAX = 3000   # files read while following what the checks load (307 on 2026-12-09, 0.4 s)
_TOOLS_LANE_MENTION_RE = re.compile(rb"[A-Za-z0-9_][A-Za-z0-9_.-]*\.(?:py|mjs|cjs|js|json)\b")
_TOOLS_LANE_IMPORT_RE = re.compile(rb"^[ \t]*(?:from[ \t]+([A-Za-z_][A-Za-z0-9_.]*)|import[ \t]+([A-Za-z_][A-Za-z0-9_., \t]*))",
                                   re.MULTILINE)
_TOOLS_LANE_SCAN_RE = re.compile(rb"\bBUILD(?:_DIR)?\s*\.\s*(r?)glob\(\s*[rbuRBU]?[\"']([^\"'\n]+)[\"']")
_TOOLS_LANE_TRIPLE_RE = re.compile(rb"\(\s*[\"'](isabi|isabi-app|mfg-web)[\"']\s*,\s*[\"'](build/[^\"'\s]+)[\"']\s*,\s*"
                                   rb"[\"'](node|python)[\"']\s*\)")
TOOLS_LANE_SCOPED_TIMEOUT_S = 3600   # lead's limit for a gate it runs by name in a scoped release (_lead_units)
TOOLS_LANE_SPEED_TIMEOUT_S = 2700   # sync_app.py SPEED_GATE_TIMEOUT_S: a gate with arguments of its own runs once
TOOLS_LANE_MAIN_SUITE_TIMEOUT_S = 5400   # lead's own limit for a main suite (_lead_units)
_TOOLS_LANE_CI_DIR = ".github/workflows"
TOOLS_LANE_CI_TIMEOUT_S = 1800   # each CI test (GitHub gives each release-tool test 600 s on its runner)
# `python3 [flags] build/<file> [args]` or `node [flags] build/<file> [args]` in a run: line (a flag may take a value:
# `-X utf8`); the args end at a shell operator. A flag that runs something else (`node --check`, `python3 -m x`, `-c`)
# makes it no run of that file (_TOOLS_LANE_CI_NOT_RUN).
_TOOLS_LANE_CI_CMD_RE = re.compile(r"(?:^|[\s;&|(])(python3?|node)((?:[ \t]+-{1,2}[A-Za-z][\w-]*(?:=\S+|[ \t]+(?!(?:\./)?build/)"
                                   r"[^\s-]\S*)?)*)[ \t]+(?:\./)?(build/[\w./-]+\.(?:py|mjs|cjs|js))((?:[ \t]+[^\s|&;<>()]+)*)")
_TOOLS_LANE_CI_NOT_RUN = frozenset({"--check", "-c", "-m", "-e", "--eval", "-p", "--print"})
# Interpreter flags the lane may leave out (the gate command carries none): they change no result. Any other flag
# (`--experimental-vm-modules`, `--import x`) makes the command one the lane cannot run as CI does: named, not run.
_TOOLS_LANE_CI_HARMLESS_FLAGS = frozenset({"--no-warnings", "--no-deprecation", "-u", "-B", "-X", "utf8"})
_TOOLS_LANE_CI_SHELL_RE = re.compile(r"[$`\"'\\*?~{}\[\]]")   # an argument only the runner's shell could give
# CI's commands that are no check (_GATE_SCRIPT_RE) but read only, so the lane runs them too when they load the change
# (each with the variables that point what it reads of this PC, which CI does not have, at a path that is not there);
# any other is named, not run (a tool may write, stage or publish).
_TOOLS_LANE_CI_TOOL_RUNS: dict[tuple[str, tuple[str, ...]], tuple[str, ...]] = {
    ("build/tier_shadow_report.py", ("--json",)): ("ISABI_TIER_SHADOW_LOG", "ISABI_POST_SWEEP_DIR"),
}
# What a reached file loads (beyond the test's own text): a JavaScript import or require of a file, or a Python
# importlib.import_module("name").
_TOOLS_LANE_JS_IMPORT_RE = re.compile(rb"(?:\bfrom|\bimport|\brequire)\s*\(?\s*[\"']([^\"'\n]+\.(?:mjs|cjs|js|json))[\"']")
_TOOLS_LANE_DYN_IMPORT_RE = re.compile(rb"\bimport_module\(\s*[\"']([A-Za-z_][A-Za-z0-9_.]*)[\"']")
# One process for all of a repo's changed scripts: Python sources are parsed here, JavaScript by `node --check`.
_TOOLS_LANE_SYNTAX_SRC = (
    "import ast, subprocess, sys\n"
    "bad = 0\n"
    "for f in sys.argv[1:]:\n"
    "    if f.endswith('.py'):\n"
    "        try:\n"
    "            ast.parse(open(f, 'rb').read(), f)\n"
    "        except (SyntaxError, ValueError) as exc:\n"
    "            bad += 1\n"
    "            print(f'SYNTAX {f}: {exc}')\n"
    "    else:\n"
    "        r = subprocess.run(['node', '--check', f], capture_output=True, text=True, errors='replace')\n"
    "        if r.returncode != 0:\n"
    "            bad += 1\n"
    "            print(f'SYNTAX {f}:\\n' + ((r.stderr or r.stdout).strip() or 'node --check failed')[:1500])\n"
    "print(f'{len(sys.argv) - 1} script(s) read, {bad} with a syntax error')\n"
    "sys.exit(1 if bad else 0)\n"
)
_LAST_SHIP_TOOLS_LANE: list[bool] = [False]   # did the last ship() go the tools lane? (main() words its hints by it)
_TOOLS_LANE_LABEL = {"app": "isabi-app", "site": "isabi"}
_TOOLS_LANE_RULE_FILE = "build/release_lock.py"   # isabi: a change to it never takes the lane (_tools_lane_named)
_PUSH_MOVED_RE = re.compile(r"non-fast-forward|fetch first|\[rejected\]|stale info|cannot lock ref|failed to update ref",
                            re.IGNORECASE)


def _tools_lane_on() -> bool:
    return (os.environ.get(TOOLS_LANE_ENV) or "").strip().lower() not in ("off", "0", "no", "false")


def _tools_lane_named(repo: Path, kind: str, main_sha: str, tip: str) -> str:
    """"" when, by names alone, everything `tip` adds to `main_sha` could take the tools lane: plain commits whose
    files are all release tools (isabi) or checks (isabi-app). Otherwise what stands in the way. Only a screen: the
    rule itself is read later, on the commits as they would be pushed (_tools_lane_plan)."""
    carried = RL.is_tools_path if kind == "site" else RL.is_app_check_path
    r = _run(["rev-list", "--min-parents=2", "--max-count=1", f"{main_sha}..{tip}"], repo, check=False)
    if r.returncode != 0:
        return "its commits could not be read"
    if r.stdout.strip():
        return "it holds a merge commit"
    r = _run(["log", "--format=", "--name-only", "--no-renames", "-z", f"{main_sha}..{tip}"], repo, check=False)
    if r.returncode != 0:
        return "the files its commits change could not be read"
    touched = sorted({p.strip("\n") for p in r.stdout.decode("utf-8", errors="surrogateescape").split("\0") if p.strip("\n")})
    if not touched:
        return "its commits name no file"
    other = [p for p in touched if not carried(p)]
    if other:
        return f"it changes {other[0]}" + (f" and {len(other) - 1} more" if len(other) > 1 else "")
    if kind == "site" and _TOOLS_LANE_RULE_FILE in touched:
        # The rule that admits a change to this lane lives there, and this process (and the hook in the tree that
        # pushes) would read the change's own copy: a change never judges itself by a rule it brings.
        return f"it changes {_TOOLS_LANE_RULE_FILE}, whose rules decide what this lane takes"
    return ""


def _tools_lane_remote_tip(repo: Path, branch: str) -> str:
    """The commit `branch` points at on the remote now (no fetch); "" when it is gone or cannot be read."""
    try:
        out = _out(["ls-remote", RL.REMOTE, f"refs/heads/{branch}"], repo, check=False, timeout=150)
    except BatchError:
        return ""
    return out.split()[0] if out.split() else ""


def _tools_lane_maybe(repo: Path, kind: str, branch: str) -> bool:
    """False only when this checkout already shows, with no call to the remote, that the branch changes more than
    tools or checks: every ordinary change is then on its usual way within two local git calls. Refs that are not
    here, or that are behind, answer True, or False for a change that would have qualified: it then joins the line,
    as it always did."""
    name = branch.removeprefix("origin/").removeprefix("refs/heads/")
    main_sha = _out(["rev-parse", "-q", "--verify", f"refs/remotes/{RL.REMOTE}/main^{{commit}}"], repo, check=False)
    tip = ""
    for ref in (f"refs/remotes/{RL.REMOTE}/{name}", f"refs/heads/{name}"):
        tip = _out(["rev-parse", "-q", "--verify", f"{ref}^{{commit}}"], repo, check=False)
        if tip:
            break
    if not main_sha or not tip:
        return True
    if RL._in(repo, tip, main_sha):
        return True   # all of it is on main (the half of a pair an earlier run pushed): it stands in nobody's way
    return not _tools_lane_named(repo, kind, main_sha, tip)


def _tools_lane_by_name(cwd: Path, parts: dict) -> bool:
    """Would a plain preflight of these commits take the tools lane? By names, from what this checkout already holds
    (no call to the remote); False when the lane is off, a part cannot be read, or anything else is in doubt. Only
    for wording a hint (_preflight_hint): never a decision about what is pushed."""
    if not _tools_lane_on():
        return False
    try:
        got = False
        for kind in ("app", "site"):
            sha = str((parts.get(kind) or {}).get("sha") or "")
            if not sha:
                continue
            repo = app_root(cwd) if kind == "app" else cwd
            main_sha = _out(["rev-parse", "-q", "--verify", f"refs/remotes/{RL.REMOTE}/main^{{commit}}"], repo, check=False)
            if not main_sha or not _known_commit(repo, sha):
                return False
            if RL._in(repo, sha, main_sha):
                continue   # this part is on main already: the other one decides
            if _tools_lane_named(repo, kind, main_sha, sha):
                return False
            got = True
        return got
    except (RL.LockError, OSError):
        return False


def _tools_lane_hold(say, label: str, hold_until: float) -> str:
    """Before a gate the change names, in a command that goes on to push (ship, join): such a gate may drive a
    browser, so it does not start while a release leader's sync_app.py runs on this PC, nor on battery. It waits for
    both, but only as long as the command itself may wait (`hold_until`, on the _mono clock): "" = go, otherwise what
    it could not wait out. (A preflight waits as a preflight does, with its own limits.)"""
    told = False
    while True:
        busy = (not _throttle_flag_off(PREFLIGHT_THROTTLE_ENV) and not _throttle_flag_off(LEADER_SYNC_THROTTLE_ENV)
                and _inspect_leader_sync_mark(_leader_sync_mark_path())[0] == "live")
        why = ("a release leader is running sync_app.py on this PC" if busy
               else "this PC runs on battery (browser suites time out on battery)" if _on_battery() else "")
        if not why:
            return ""
        left = hold_until - _mono()
        if left <= 0:
            return why
        if not told:
            told = True
            say(f"[tools lane] {label} waits ({why}; up to {int(left)} s)")
        _sleep(max(1.0, min(float(BATTERY_POLL_S), left)))


def _tools_lane_plan(wt: Path, kind: str, main_sha: str, tip: str) -> tuple[dict | None, str]:
    """The rule itself, on the commits that would be pushed (`tip` stands on `main_sha`): the one the push guard and
    the batch leader read (release_lock.py)."""
    if kind == "site":
        return RL.tools_only_plan(wt, main_sha, tip)
    return RL.app_checks_only_plan(wt, main_sha, tip)


def _tools_lane_tree(repo: Path, wt: Path, main_sha: str, tip: str) -> tuple[str, str]:
    """Put the throwaway worktree `wt` of `repo` on main plus the change: `tip` itself when it stands on `main_sha`,
    its commits replayed onto `main_sha` otherwise (a plain rebase: the same commits in the same order on new parents;
    one that main already holds falls away). No `tip`: main alone. Returns (the commit `wt` stands on, "") or
    ("", why the change does not replay). The branch itself is never moved."""
    start = tip or main_sha
    if wt.exists():
        # Only ever inside the worktree itself: a leftover folder that is no worktree any more would have git walk
        # up to whatever repository encloses it.
        top = _out(["rev-parse", "--show-toplevel"], wt, check=False)
        if not top or not RL._same_dir(top, wt):
            raise BatchError(f"{wt} is in the way and is not a git worktree: delete that folder and run the command again.")
        _run(["rebase", "--abort"], wt, check=False)   # one cut off in an earlier round; "no rebase in progress" otherwise
        _run(["-c", "core.autocrlf=false", "checkout", "-q", "-f", "--detach", start], wt, timeout=600)
    else:
        _run(["-c", "core.autocrlf=false", "worktree", "add", "--force", "--detach", "-q", str(wt), start], repo, timeout=600)
    if not tip or RL._in(repo, main_sha, tip):
        return start, ""
    # This checkout's own rebase settings must not reshape what is replayed: no squashing of fixup! commits, no
    # other branch moved along, nothing stashed.
    r = _run(["-c", "core.autocrlf=false", "-c", "rebase.autoSquash=false", "-c", "rebase.updateRefs=false",
              "-c", "rebase.autoStash=false", "rebase", "-q", main_sha], wt, check=False, timeout=900,
             env_extra=_ident_env(repo))
    if r.returncode != 0:
        why = " ".join((r.stderr or r.stdout).decode("utf-8", errors="replace").split())[:300] or f"git rebase exit {r.returncode}"
        _run(["rebase", "--abort"], wt, check=False)
        return "", why
    return _head(wt), ""


def _tools_lane_index(roots: dict[str, Path]) -> dict[str, set[tuple[str, str]]]:
    """Every file git tracks under build/ in the trees `roots` (repo -> worktree), by file name: name -> {(repo,
    build/ path)}. A tree that cannot be listed adds nothing."""
    index: dict[str, set[tuple[str, str]]] = {}
    for repo, root in roots.items():
        try:
            raw = _run(["ls-files", "-z", "--", "build"], root, check=False).stdout.decode("utf-8", errors="surrogateescape")
        except BatchError:
            raw = ""
        for p in raw.split("\0"):
            if p:
                index.setdefault(p.rsplit("/", 1)[-1], set()).add((repo, p))
    return index


def _tools_lane_reach(roots: dict[str, Path],
                      starts: list[tuple[str, str]]) -> tuple[set[tuple[str, str]], set[str], set[tuple[str, bool, str]]]:
    """What the release's own checks can load or read, from the files `starts` ((repo, build/ path)), at any depth
    and across both repos: every build/ file whose name a reached file mentions (a read, a spawn, a JavaScript
    import: `readFileSync('verify_x.mjs')`, `[node, 'build/verify_y.mjs']`) or whose module a reached Python file
    imports (a lazy import inside a function too; a relative import names no build/ module). Returns (the files
    reached, every file name they mention, so a file the change deletes is judged by its name, and the build/
    folders they list: (repo, recursive, pattern) for each glob or rglob call on BUILD (_TOOLS_LANE_SCAN_RE), as
    verify_voucher_name_guard.py reads every isabi-app build/*.py; left out are a STATIC_GATES script's own listing,
    since the lane runs it anyway, and sync_app.py's and release_batch.py's, which are tools, not gates). Text, not
    syntax: a name in a comment counts too, which only ever means one more check run. A file that cannot be read
    adds nothing."""
    no_scan = ({("isabi-app" if r == "isabi-app" else "isabi", rel) for r, rel, _a in STATIC_GATES}
               | {("isabi", rel) for rel in _TOOLS_LANE_SYNC_ROOTS})
    scanned: set[tuple[str, bool, str]] = set()
    index = _tools_lane_index(roots)
    seen: set[tuple[str, str]] = set()
    mentioned: set[str] = set()
    todo = list(starts)
    while todo and len(seen) < _TOOLS_LANE_REACH_MAX:
        item = todo.pop()
        if item in seen:
            continue
        seen.add(item)
        try:
            data = (roots[item[0]] / item[1]).read_bytes()
        except (OSError, KeyError):
            continue
        names = {m.decode("utf-8", errors="replace") for m in _TOOLS_LANE_MENTION_RE.findall(data)}
        if item not in no_scan:
            for rec, pat in _TOOLS_LANE_SCAN_RE.findall(data):
                scanned.add((item[0], bool(rec), pat.decode("utf-8", errors="replace")))
        if item[1].endswith(".py"):
            for from_mod, import_list in _TOOLS_LANE_IMPORT_RE.findall(data):
                for part in ([from_mod] if from_mod else import_list.split(b",")):
                    words = part.strip().split()
                    if words:
                        names.add(words[0].split(b".")[0].decode("utf-8", errors="replace") + ".py")
        mentioned |= names
        for n in names:
            todo.extend(hit for hit in index.get(n, ()) if hit not in seen)
    return seen, mentioned, scanned


def _tools_lane_sync_lists(wt_site: Path, wt_app: Path | None = None, site_main: str = "") -> dict:
    """What the release in these trees runs by name, read from its files (nothing is run): `gates`, the checks
    build/sync_app.py lists, as (repo, rel, interp, args) in its own order (RELEASE_GATES, SEED_RELEASE_GATES, then
    the speed gate with SPEED_GATE_ARGS); `post_sync`, the gates that pass only after a sync; `reached` and
    `mentioned`, what those gates, sync_app.py and release_batch.py load or read, at any depth, and `scanned`, the
    build/ file patterns they list (_tools_lane_reach); `speed`, the speed gate's (repo, rel, interp); `scoped`, the
    gates lead runs by name in a scoped release (every gate triple build/release_scope.py names); `main_gates` and
    `main_scoped`, the same as main has them (with `site_main`; None without). A file that is missing or does not
    parse adds nothing (a change to that very file still reaches the sync by its own name; a change whose lists
    cannot be read is not the lane's: _tools_lane_refusal)."""
    out: dict = {"gates": [], "post_sync": set(_POST_SYNC_ONLY_SCRIPTS), "reached": set(), "mentioned": set(),
                 "scanned": set(), "speed": None, "scoped": [], "main_gates": None, "main_scoped": None}
    try:
        src = (wt_site / "build" / "sync_app.py").read_text(encoding="utf-8", errors="replace")
    except OSError:
        src = ""
    out["post_sync"] |= _parse_sync_app_gates_src(src)[0]
    out["gates"], out["speed"] = _tools_lane_listed_gates(src)
    try:
        out["scoped"] = _tools_lane_scoped_gates((wt_site / "build" / "release_scope.py").read_bytes())
    except OSError:
        out["scoped"] = []
    if site_main:   # main's own lists: a gate the change adds to them, or a changed speed gate, is the change's too
        main_src = _blob(wt_site, f"{site_main}:build/sync_app.py")
        out["main_gates"] = _tools_lane_listed_gates(main_src.decode("utf-8", errors="replace") if main_src else "")[0]
        out["main_scoped"] = _tools_lane_scoped_gates(_blob(wt_site, f"{site_main}:build/release_scope.py") or b"")
    # What they load or read: a module that no longer imports, a helper that is gone, a check another gate reads or
    # runs, stops every sync (or every gate that uses it) as surely as sync_app.py itself would.
    roots = {"isabi": wt_site, **({"isabi-app": wt_app} if wt_app is not None else {})}
    starts = [("isabi", rel) for rel in _TOOLS_LANE_SYNC_ROOTS]
    starts += [(repo, rel) for repo, rel, _i, _a in [*out["gates"], *out["scoped"]] if repo in roots]
    out["reached"], out["mentioned"], out["scanned"] = _tools_lane_reach(roots, starts)
    return out


def _tools_lane_scoped_gates(src: bytes) -> list[tuple[str, str, str, tuple[str, ...]]]:
    """Every gate a release_scope.py source names, as (repo, rel, interp, ()) in its order: the checks a scoped
    release (lead, preflight) runs by name for the files it maps them to. By their text (`("isabi-app",
    "build/verify_x.mjs", "node")`), so a map built from named tuples counts as well as a literal one."""
    out: list[tuple[str, str, str, tuple[str, ...]]] = []
    for repo_b, rel_b, interp_b in _TOOLS_LANE_TRIPLE_RE.findall(src or b""):
        repo = "isabi-app" if repo_b.decode() in ("isabi-app", "mfg-web") else "isabi"
        spec = (repo, rel_b.decode("utf-8", errors="replace"), interp_b.decode(), ())
        if spec not in out:
            out.append(spec)
    return out


def _tools_lane_literals(src: str, wanted: tuple[str, ...]) -> dict[str, object]:
    """The value of each top-level assignment to a name in `wanted` in a Python source, read as a literal, never run:
    the last assignment counts, as when the module runs; one that is no literal (or a source that does not parse)
    leaves the name out."""
    try:
        body = ast.parse(src).body if src else []
    except (SyntaxError, ValueError):
        body = []
    vals: dict[str, object] = {}
    for node in body:
        if isinstance(node, ast.Assign):
            names, value = [t.id for t in node.targets if isinstance(t, ast.Name)], node.value
        elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name) and node.value is not None:
            names, value = [node.target.id], node.value
        else:
            continue
        for n in names:
            if n in wanted:
                try:
                    vals[n] = ast.literal_eval(value)
                except (ValueError, TypeError, SyntaxError, MemoryError, RecursionError):
                    vals.pop(n, None)
    return vals


def _tools_lane_listed_gates(src: str) -> tuple[list[tuple[str, str, str, tuple[str, ...]]], tuple[str, str, str] | None]:
    """The checks a sync_app.py source lists, as (repo, rel, interp, args) in its own order: RELEASE_GATES,
    SEED_RELEASE_GATES, then the speed gate with SPEED_GATE_ARGS; and the speed gate's own (repo, rel, interp), or
    None. Read, never run: the last assignment counts, as when the module runs; a source that does not parse, or a
    list that is no literal, lists nothing."""
    out: list[tuple[str, str, str, tuple[str, ...]]] = []
    vals = _tools_lane_literals(src, ("RELEASE_GATES", "SEED_RELEASE_GATES", "SPEED_GATE", "SPEED_GATE_ARGS"))
    seen: set[tuple[str, str, str, tuple[str, ...]]] = set()

    def add(item: object, args: tuple[str, ...] = ()) -> tuple[str, str, str] | None:
        if not (isinstance(item, (list, tuple)) and len(item) >= 3 and all(isinstance(x, str) for x in item[:3])):
            return None
        repo = item[0].strip().lower()
        repo = "isabi-app" if repo == "mfg-web" else repo
        rel = item[1].replace("\\", "/").removeprefix("./")
        if repo not in ("isabi", "isabi-app") or not rel:
            return None
        spec = (repo, rel, "node" if item[2].strip().lower() == "node" else "python", args)
        if spec not in seen:
            seen.add(spec)
            out.append(spec)
        return spec[:3]

    for n in ("RELEASE_GATES", "SEED_RELEASE_GATES"):
        listed = vals.get(n)
        if isinstance(listed, (list, tuple)):
            for item in listed:
                add(item)
    sg_args = vals.get("SPEED_GATE_ARGS")
    speed = add(vals.get("SPEED_GATE"),
                tuple(sg_args) if isinstance(sg_args, (list, tuple)) and all(isinstance(a, str) for a in sg_args) else ())
    return out, speed


def _tools_lane_reaches_sync(plans: dict, lists: dict) -> str:
    """Why this change runs the browser-free release gates (a. above), or "" when it reaches nothing every sync runs.
    A file the change deletes counts too: a module that is gone breaks its import as surely as one that does not
    parse. Every check the release runs by name counts (other gates read some of them: verify_browser_slot.mjs reads
    the speed gate and the main suite), and so does every file those checks, sync_app.py or release_batch.py load or
    read (`reached`; by its name when the change deletes it). In isabi every build/ file counts but a check script
    nothing runs, loads or reads: the release tools are what the gates import and read."""
    by_name = ({(repo, rel) for repo, rel, _i, _a in [*lists["gates"], *(lists.get("scoped") or ())]}
               | {(r, rel) for r, rel, _i, _a in _MAIN_SUITE_GATES})
    for kind in ("site", "app"):
        repo = "isabi" if kind == "site" else "isabi-app"
        for c in (plans.get(kind) or {}).get("changes") or ():
            p = str(c.get("path") or "")
            if kind == "site" and p == "build/sync_app.py":
                return "it changes build/sync_app.py"
            if (repo, p) in by_name:
                return f"it changes {p}, a check the release runs by name"
            if kind == "site" and _TOOLS_LANE_RELEASE_SCRIPT_RE.match(p):
                return f"it changes {p}, a release script"
            if (repo, p) in lists["reached"] or (not c.get("oid") and p.rsplit("/", 1)[-1] in lists["mentioned"]):
                return f"it changes {p}, which a release gate, sync_app.py or release_batch.py loads or reads"
            in_build = p.removeprefix("build/") if p.startswith("build/") else ""
            for s_repo, rec, pat in lists.get("scanned") or ():
                if s_repo == repo and in_build and (fnmatch.fnmatchcase(in_build.rsplit("/", 1)[-1], pat) if rec
                                                    else "/" not in in_build and fnmatch.fnmatchcase(in_build, pat)):
                    return f"it changes {p}, in the build/ files a release gate lists ({pat})"
            if _TOOLS_LANE_HELPER_RE.match(p):
                return f"it changes {p}, a helper the checks load"
            if kind == "site" and not _GATE_SCRIPT_RE.match(p):
                return f"it changes {p}, a release tool or a file the release gates read"
    return ""


def _tools_lane_own_gates(plans: dict, lists: dict, wt_site: Path, wt_app: Path) -> list[dict]:
    """b. above: one gate unit for every check the release runs by name that this change adds or edits (one it
    deletes runs nowhere any more), in the release's own order: sync_app.py's lists, lead's main suites, then the
    gates lead runs by name in a scoped release (release_scope.py). Never a gate that passes only after a sync (it
    reads app/, which only a sync writes), a STATIC_GATES command (it ran already), or a file that is no check by
    _GATE_SCRIPT_RE (lead runs no other from the line). A gate set aside on this PC (gates_set_aside.py: it fails on
    unchanged main) is not run either, as a sync would not run it: its unit only says so (`skip_note`). A gate the
    change newly lists or maps (or whose arguments it changes: SPEED_GATE_ARGS) is the change's too, its script
    changed or not (`main_gates`, `main_scoped`), unless its script is not in the trees: sync_app.py then skips it,
    so that a list may name a gate before the branch that adds it merges."""
    changed = {("isabi" if k == "site" else "isabi-app", str(c.get("path") or ""))
               for k in ("app", "site") for c in (plans.get(k) or {}).get("changes") or () if c.get("oid")}
    roots = {"isabi": wt_site, "isabi-app": wt_app}

    def new_in(mine: list, theirs: list | None) -> set:
        if theirs is None:
            return set()
        return {s for s in mine if s not in set(theirs) and (roots[s[0]] / s[1]).is_file()}

    new_specs = new_in(lists["gates"], lists.get("main_gates")) | new_in(lists.get("scoped") or [], lists.get("main_scoped"))
    static = {(r, rel, "python" if rel.endswith(".py") else "node", tuple(a)) for r, rel, a in STATIC_GATES}
    by_sync = [(spec, "sync") for spec in lists["gates"]]
    by_lead = [(spec, "lead") for spec in sorted(_MAIN_SUITE_GATES) if spec not in set(lists["gates"])]
    by_scope = [(spec, "scope") for spec in lists.get("scoped") or ()
                if spec not in set(lists["gates"]) and spec not in _MAIN_SUITE_GATES]
    try:
        aside = GSA.load()
    except Exception:  # noqa: BLE001 - load() never raises by its word; an unreadable file sets nothing aside
        aside = {}
    units: list[dict] = []
    for (repo, rel, interp, args), source in by_sync + by_lead + by_scope:
        is_new = (repo, rel, interp, args) in new_specs
        if ((repo, rel) not in changed and not is_new) or (repo, rel, interp, args) in static:
            continue
        if ".." in rel or not _GATE_SCRIPT_RE.match(rel):
            continue
        g = " ".join([f"{repo}:", interp, *(shlex.quote(x) for x in (rel, *args))])
        if rel in lists["post_sync"]:   # said, so the session knows where it first runs
            units.append({"step": "gates", "key": f"gates:{g}", "label": g, "gate": g, "own": True,
                          "skip_note": ("passes only after a sync (it reads app/, which only a sync writes): not run "
                                        "here; its first run is the next release's sync")})
            continue
        if source == "sync" and f"{repo}/{rel}" in aside:
            units.append({"step": "gates", "key": f"gates:{g}", "label": g, "gate": g, "own": True,
                          "skip_note": (f"set aside on this PC since {aside[f'{repo}/{rel}'].get('since') or '?'} (it fails on "
                                        "unchanged main), so a release does not run it either: not run here")})
            continue
        # The release's own limits and second runs, by which gate it is: sync_app.py runs a listed gate for lead's
        # limit (_lead_env) and once more after a failure, but the speed gate once, for its own limit; lead runs each
        # main suite for its own limit, and a scoped release's gates for 3600 s, each once more (_lead_units).
        is_speed = source == "sync" and (repo, rel, interp) == lists.get("speed")
        unit = {"step": "gates", "key": f"gates:{g}", "label": g, "gate": g, "own": True, "retry": not is_speed,
                "timeout": (TOOLS_LANE_SPEED_TIMEOUT_S if is_speed else LEAD_GATE_TIMEOUT_S if source == "sync"
                            else MAIN_SUITE_TIMEOUT_S.get(rel, TOOLS_LANE_MAIN_SUITE_TIMEOUT_S) if source == "lead"
                            else TOOLS_LANE_SCOPED_TIMEOUT_S),
                "why": (f"this change {'edits' if (repo, rel) in changed else 'lists'} {rel}, which "
                        + {"sync": "sync_app.py runs in every release", "lead": "lead runs as a main suite",
                           "scope": "lead runs by name in a scoped release (release_scope.py)"}[source]
                        + ": it runs as if named with --gate")}
        if source == "sync":   # as sync_app.py runs its gates (_exec_gate), on these trees
            unit["env"] = {"ISABI_ROOT": str(wt_site), "ISABI_APP_SRC": str(wt_app), "ISABI_SYNC_IN_PROGRESS": "1"}
        units.append(unit)
    return units


def _tools_lane_ci_runs(text: str) -> list[str]:
    """The `run:` scripts a push runs in one GitHub workflow file (c. above): none unless its `on:` names push, and
    of those only the steps with no `if:`, in jobs with no `if:` (an emergency deploy's steps and its live probe have
    one). Read by indentation, never run: a file laid out otherwise gives fewer scripts, never more (the real one is
    held to a floor by verify_release_fast_track.py)."""
    lines = text.splitlines()

    def ind(s: str) -> int:
        return len(s) - len(s.lstrip(" "))

    def skip(s: str) -> bool:   # a blank or comment line never ends a block
        return not s.strip() or s.lstrip().startswith("#")

    def block_end(i: int) -> int:   # the end of the lines indented deeper than lines[i]
        j = i + 1
        while j < len(lines) and (skip(lines[j]) or ind(lines[j]) > ind(lines[i])):
            j += 1
        return j

    on_push = False
    for i, ln in enumerate(lines):
        m = re.match(r"""^(?:on|"on"|'on')\s*:\s*(.*)$""", ln)
        if m:
            rest = m.group(1).split("#", 1)[0]
            on_push = (bool(re.search(r"\bpush\b", rest)) if rest.strip() else
                       any(re.match(r"^\s+(?:-\s*)?push\s*(?::|$)", s) for s in lines[i + 1:block_end(i)]))
            break
    jobs_at = next((i for i, ln in enumerate(lines) if re.match(r"^jobs\s*:\s*(?:#.*)?$", ln)), -1)
    if not on_push or jobs_at < 0:
        return []
    runs: list[str] = []
    jobs_end, i = block_end(jobs_at), jobs_at + 1
    while i < jobs_end:
        if skip(lines[i]):
            i += 1
            continue
        job_end = block_end(i)
        kids = [k for k in range(i + 1, job_end) if not skip(lines[k])]
        k_ind = min((ind(lines[k]) for k in kids), default=0)
        mine = [k for k in kids if ind(lines[k]) == k_ind]
        if any(re.match(r"^\s*if\s*:", lines[k]) for k in mine):
            i = job_end
            continue
        at = next((k for k in mine if re.match(r"^\s*steps\s*:\s*(?:#.*)?$", lines[k])), -1)
        items: list[int] = []
        item_ind, j = -1, at + 1
        while at >= 0 and j < job_end:   # a step list may sit at the indent of `steps:` itself, or deeper
            s = lines[j]
            if not skip(s):
                dash = s.lstrip().startswith("- ") or s.strip() == "-"
                if item_ind < 0:
                    if not dash or ind(s) < k_ind:
                        break
                    item_ind = ind(s)
                if ind(s) < item_ind or (ind(s) == item_ind and not dash):
                    break
                if ind(s) == item_ind and dash:
                    items.append(j)
            j += 1
        for n, a in enumerate(items):
            b = items[n + 1] if n + 1 < len(items) else j
            first = lines[a].lstrip()[1:]
            key_ind = item_ind + 1 + (len(first) - len(first.lstrip(" ")))
            body = [" " * key_ind + first.lstrip(" ")] + lines[a + 1:b]
            keys = [k for k, s in enumerate(body) if not skip(s) and ind(s) == key_ind]
            if any(re.match(r"^\s*if\s*:", body[k]) for k in keys):
                continue
            for k in keys:
                m = re.match(r"^\s*run\s*:\s*(.*)$", body[k])
                if not m:
                    continue
                val = m.group(1).strip()
                if len(val) >= 2 and val[0] == val[-1] and val[0] in "\"'":   # run: "python3 build/x.py"
                    val = val[1:-1]
                if val[:1] in ("|", ">"):
                    e = k + 1
                    while e < len(body) and (not body[e].strip() or ind(body[e]) > key_ind):
                        e += 1
                    runs.append("\n".join(body[k + 1:e]))
                else:
                    runs.append(val)
        i = job_end
    return runs


def _tools_lane_ci_tests(wt_site: Path) -> list[tuple[str, str, tuple[str, ...], bool, bool]]:
    """Every script GitHub CI runs on a push to isabi main, in its order (c. above): (build/ path, interp, args,
    shell, check) for each `python3|node [flags] build/<file> [args]` in the runs of .github/workflows/*.yml
    (_tools_lane_ci_runs); a flag that runs something else (_TOOLS_LANE_CI_NOT_RUN: `node --check`, `python3 -m`)
    left out. `shell`: what only the runner's shell can give is part of it ($VAR, quotes, a glob in an argument, a
    `VAR=x` before it), so it is not run as written; a file descriptor before a redirection (`2>&1`) is no argument.
    `check`: a check by _GATE_SCRIPT_RE (otherwise a tool, run only when _TOOLS_LANE_CI_TOOL_RUNS names it)."""
    try:
        files = sorted(p for p in (wt_site / _TOOLS_LANE_CI_DIR).iterdir()
                       if p.suffix in (".yml", ".yaml") and p.is_file())
    except OSError:
        return []
    out: list[tuple[str, str, tuple[str, ...], bool, bool]] = []
    for f in files:
        try:
            text = f.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        for run in _tools_lane_ci_runs(text):
            for line in run.splitlines():
                s = re.split(r"\s#", " " + line.strip(), maxsplit=1)[0].strip()   # a shell comment ends the line
                if not s:
                    continue
                for m in _TOOLS_LANE_CI_CMD_RE.finditer(s):
                    interp, flags, rel, args = m.groups()
                    if _TOOLS_LANE_CI_NOT_RUN & {t.split("=", 1)[0] for t in flags.split()} or ".." in rel:
                        continue
                    argv = tuple(args.split())
                    if argv and argv[-1].isdigit() and s[m.end():m.end() + 1] in (">", "<"):
                        argv = argv[:-1]   # `2>&1`: the 2 is the shell's, not an argument
                    before = re.split(r"[;&|(){}]", s[:m.start(1)])[-1]
                    shell = (bool(re.search(r"(?:^|\s)[A-Za-z_]\w*=\S*\s*$", before))
                             or any(_TOOLS_LANE_CI_SHELL_RE.search(a) for a in argv)
                             or any(t not in _TOOLS_LANE_CI_HARMLESS_FLAGS for t in flags.split()))
                    spec = (rel, "node" if interp == "node" else "python", argv, shell, bool(_GATE_SCRIPT_RE.match(rel)))
                    if spec not in out:
                        out.append(spec)
    return out


def _tools_lane_ci_loads(roots: dict[str, Path], index: dict[str, set[tuple[str, str]]], start: tuple[str, str],
                         memo: dict[tuple[str, str], set[str]]) -> tuple[set[tuple[str, str]], set[str], bool]:
    """What one CI test loads (c. above), from its file `start` ((repo, build/ path)), in the trees `roots`: every
    build/ file whose name the test's own text mentions (a spawn, a read, an import, `[node, 'build/x.mjs']`), then,
    at any depth from those, every module a reached Python file imports (a lazy import and import_module("x") too),
    every file a reached JavaScript file imports or requires, and every .json file a reached file names. Other names
    in the text of a file other than the test itself are not followed (see c.). Returns (the files reached, every
    file name they load, so a file the change
    deletes is judged by its name, and whether the walk stopped at _TOOLS_LANE_REACH_MAX: then the test counts as
    loading everything). `memo` keeps each file's names between tests of the same trees."""

    def names_of(item: tuple[str, str], top: bool) -> set[str]:
        key = (item[0], item[1] + ("\0top" if top else ""))
        if key in memo:
            return memo[key]
        try:
            data = (roots[item[0]] / item[1]).read_bytes()
        except (OSError, KeyError):
            data = b""
        mentions = {m.decode("utf-8", errors="replace") for m in _TOOLS_LANE_MENTION_RE.findall(data)}
        # The test's own text: every name. Below it: data files by name too (gate_manifest.json, read by modules the
        # tests import); a data file loads nothing further, so they never widen the walk the way a hub's names would.
        names: set[str] = mentions if top else {n for n in mentions if n.endswith(".json")}
        if item[1].endswith(".py"):
            for from_mod, import_list in _TOOLS_LANE_IMPORT_RE.findall(data):
                for part in ([from_mod] if from_mod else import_list.split(b",")):
                    words = part.strip().split()
                    if words:
                        names.add(words[0].split(b".")[0].decode("utf-8", errors="replace") + ".py")
            names |= {m.split(b".")[0].decode("utf-8", errors="replace") + ".py"
                      for m in _TOOLS_LANE_DYN_IMPORT_RE.findall(data)}
        else:
            names |= {m.decode("utf-8", errors="replace").replace("\\", "/").rsplit("/", 1)[-1]
                      for m in _TOOLS_LANE_JS_IMPORT_RE.findall(data)}
        memo[key] = names
        return names

    seen: set[tuple[str, str]] = set()
    loaded: set[str] = set()
    todo: list[tuple[tuple[str, str], bool]] = [(start, True)]
    while todo:
        if len(seen) >= _TOOLS_LANE_REACH_MAX:
            return seen, loaded, True
        item, top = todo.pop()
        if item in seen:
            continue
        seen.add(item)
        names = names_of(item, top)
        loaded |= names
        for n in names:
            todo.extend((hit, False) for hit in index.get(n, ()) if hit not in seen)
    return seen, loaded, False


def _tools_lane_ci_units(plans: dict, wt_site: Path, wt_app: Path) -> list[dict]:
    """c. above: one unit for every script GitHub CI runs on a push to isabi main that loads a file this change
    edits or deletes (_tools_lane_ci_loads), in CI's order, run as CI runs it: from the isabi tree, with its own
    arguments, once more after a failure (as any gate here). CI checks out isabi alone, so only isabi files count
    (an isabi-app check of the same name is never what CI loads), and a STATIC_GATES command is not repeated (it
    ran already). A test that is itself deleted fails (CI would fail on main without it). Named, not run
    (`skip_note`): one whose command only the runner's shell could give, and a tool that is no check and not on
    _TOOLS_LANE_CI_TOOL_RUNS (a tool may write, stage or publish)."""
    changes = [("isabi", str(c.get("path") or ""), bool(c.get("oid"))) for c in (plans.get("site") or {}).get("changes") or ()]
    tests = _tools_lane_ci_tests(wt_site) if changes else []
    if not tests:
        return []
    roots = {"isabi": wt_site}
    index = _tools_lane_index(roots)
    memo: dict[tuple[str, str], set[str]] = {}
    static = {(rel, tuple(a)) for r, rel, a in STATIC_GATES if r == "isabi"}
    units: list[dict] = []
    for rel, interp, args, shell, is_check in tests:
        if is_check and (rel, args) in static and (wt_site / rel).is_file():
            continue   # ran already (a missing one ran nowhere: _static_units leaves it out; it fails below)
        seen, loaded, capped = _tools_lane_ci_loads(roots, index, ("isabi", rel), memo)
        hit = next(((repo, p, live) for repo, p, live in changes
                    if (repo, p) in seen or (not live and p.rsplit("/", 1)[-1] in loaded)), None)
        if hit is None and not capped:
            continue
        g = " ".join(["isabi:", interp, *(shlex.quote(x) for x in (rel, *args))])
        if hit is None:
            why = f"it loads more files than the lane follows ({_TOOLS_LANE_REACH_MAX}), so it counts as loading this change"
        elif hit[:2] == ("isabi", rel):
            why = "this change edits it" if hit[2] else "this change deletes it (CI would fail on main without it)"
        else:
            why = f"it loads {hit[0]}/{hit[1]}, which this change {'edits' if hit[2] else 'deletes'}"
        env = {"ISABI_ROOT": str(wt_site), "ISABI_APP_SRC": str(wt_app)}
        if is_check:
            unit = {"step": "gates", "key": f"gates:{g}", "label": g, "gate": g, "ci": True, "retry": True,
                    "timeout": TOOLS_LANE_CI_TIMEOUT_S, "env": env,
                    "why": f"GitHub CI runs it on every push to main, and {why}: it runs here first, before the push"}
        else:   # a tool, not a check: _gate_command would refuse it, so it runs from its own argv (only if listed)
            gone = wt_site.parent / "ci-tool-reads-nothing-of-this-pc"   # never made: what CI has of this PC's files
            unit = {"step": "gates", "key": f"ci:{g}", "label": g, "ci": True, "retry": True,
                    "timeout": TOOLS_LANE_CI_TIMEOUT_S, "cwd": wt_site,
                    "env": {**env, **{name: str(gone / name.lower()) for name in _TOOLS_LANE_CI_TOOL_RUNS.get((rel, args), ())}},
                    "argv": [("node" if interp == "node" else sys.executable), rel, *args],
                    "why": f"GitHub CI runs it on every push to main, and {why}: it runs here first, before the push"}
            if (rel, args) not in _TOOLS_LANE_CI_TOOL_RUNS and not shell:
                unit["skip_note"] = (f"GitHub CI runs it on every push to main, and {why}; but it is a tool, not a check "
                                     "(verify_/audit_/check_), and not one the lane knows to only read, so the lane does "
                                     "not run it: only CI runs it, after the push")
        if shell:
            unit["skip_note"] = (f"GitHub CI runs it on every push to main, and {why}; but part of its command is the "
                                 "runner's shell's to give ($VAR, quotes, a glob, a VAR=x before it) or an interpreter "
                                 "flag the lane does not pass on, so the lane cannot run it as written: only CI runs it, "
                                 "after the push")
        units.append(unit)
    return units


def _tools_lane_refusal(wt_site: Path, site_main: str) -> str:
    """Why the lane cannot check a change whose isabi part stands in `wt_site` (main plus the change), or "": main's
    build/sync_app.py runs the browser-free release gates and the change's no longer can (the flag moved or dropped,
    the file gone), or one of the release's lists can be read on one side only (RELEASE_GATES or SEED_RELEASE_GATES,
    each on its own; the gates build/release_scope.py names): a change that rewrites one as something no literal
    reading follows, or a main whose lists cannot be read, would leave the lane knowing of no gate, or taking every
    gate for new. Nothing after the lane would ever run what it misses: the lane does not take it. (Both sides
    unreadable is verify_release_fast_track.py's to catch: it is in the browser-free tier.)"""
    main_src = _blob(wt_site, f"{site_main}:build/sync_app.py") if site_main else None
    if main_src and f'"{BROWSER_FREE_FLAG}"'.encode() in main_src and _browser_free_unit(wt_site, wt_site) is None:
        return f"its build/sync_app.py no longer runs {BROWSER_FREE_FLAG}, which main's does, so the lane cannot check it"
    try:
        tree_src = (wt_site / "build" / "sync_app.py").read_text(encoding="utf-8", errors="replace")
    except OSError:
        tree_src = ""
    # Each list on its own: a readable SEED_RELEASE_GATES or SPEED_GATE must not hide an unreadable RELEASE_GATES.
    main_text = main_src.decode("utf-8", errors="replace") if main_src else ""
    for name in ("RELEASE_GATES", "SEED_RELEASE_GATES"):
        in_main = _tools_lane_literals(main_text, (name,)).get(name)
        in_tree = _tools_lane_literals(tree_src, (name,)).get(name)
        if in_main and not in_tree:
            return (f"its build/sync_app.py {name} cannot be read as a plain list (main's can), so the lane cannot "
                    "tell which gates it runs")
        if in_tree and not in_main:
            return f"main's build/sync_app.py {name} cannot be read, so the lane cannot tell which gates are new"
    main_scope = _tools_lane_scoped_gates(_blob(wt_site, f"{site_main}:build/release_scope.py") or b"") if site_main else []
    try:
        tree_scope = _tools_lane_scoped_gates((wt_site / "build" / "release_scope.py").read_bytes())
    except OSError:
        tree_scope = []
    if main_scope and not tree_scope:
        return ("its build/release_scope.py names no gate the lane can read (main's names some), so the lane cannot "
                "tell which gates a scoped release runs")
    return ""


def _tools_lane_units(wt_site: Path, wt_app: Path, plans: dict, gates: list[str], *, site_main: str = "") -> list[dict]:
    """The checks of the tools lane, in order: STATIC_GATES, the syntax of every script the change touches, the
    browser-free release gates when the change reaches what every sync runs, then every gate the change names, every
    check the release runs by name that the change adds, edits or newly lists, and every test GitHub CI runs on a push
    to main that loads what the change touches (each command once).
    `site_main`: the isabi main the trees stand on, whose sync_app.py lists tell what the change newly lists."""
    units = _static_units(wt_site, wt_app)
    for kind, wt in (("app", wt_app), ("site", wt_site)):
        files = [c["path"] for c in (plans.get(kind) or {}).get("changes") or ()
                 if c.get("oid") and str(c["path"]).endswith(_TOOLS_LANE_SCRIPT_SUFFIXES)]
        if files:
            units.append({"step": "static", "key": f"static:syntax:{kind}",
                          "label": f"{_TOOLS_LANE_LABEL[kind]}: syntax of {len(files)} changed script{'s' if len(files) != 1 else ''}",
                          "cwd": wt, "argv": [sys.executable, "-c", _TOOLS_LANE_SYNTAX_SRC, *files],
                          "timeout": TOOLS_LANE_SYNTAX_TIMEOUT_S})
    lists = _tools_lane_sync_lists(wt_site, wt_app, site_main=site_main)
    why_bf = _tools_lane_reaches_sync(plans, lists)
    bf = _browser_free_unit(wt_site, wt_app) if why_bf else None
    if bf is not None:   # the last static check, as in preflight (trees whose sync_app.py never had it: as before)
        units.append({**bf, "why": why_bf})
    # Passes inside the browser-free run are believed only when the change brings no isabi tool: sync_app.py and what
    # it loads write the passes file, and could be the very code that is wrong.
    trust_bf = bf is not None and not any(not _GATE_SCRIPT_RE.match(str(c.get("path") or ""))
                                          for c in (plans.get("site") or {}).get("changes") or ())
    if bf is not None and not trust_bf:
        # The same code also chooses which gates run: a run that exits 0 having run (almost) none must not pass. The
        # floor is half of main's listed Python gates that are in these trees and not set aside (nearly all of them
        # open no browser; 61 of 64 on 2026-12-09, beside about 100 gates such a run passes).
        try:
            aside = GSA.load()
        except Exception:  # noqa: BLE001 - load() never raises by its word
            aside = {}
        py = [s for s in (lists.get("main_gates") if lists.get("main_gates") is not None else lists["gates"])
              if s[2] == "python" and not s[3] and s[1] not in lists["post_sync"] and f"{s[0]}/{s[1]}" not in aside
              and ({"isabi": wt_site, "isabi-app": wt_app}[s[0]] / s[1]).is_file()]
        if py:
            units[-1]["passes_floor"] = (len(py) + 1) // 2
    kept: dict = {}
    named = [{"step": "gates", "key": f"gates:{g}", "label": g, "gate": g, "retry": True, "timeout": 3600} for g in gates]
    for unit in named + _tools_lane_own_gates(plans, lists, wt_site, wt_app) + _tools_lane_ci_units(plans, wt_site, wt_app):
        spec = _canonical_gate_spec(unit["gate"]) if unit.get("gate") else None
        dedup = spec if spec is not None else unit.get("gate") or unit["key"]
        if dedup in kept:   # named by the session, edited by the change, run by CI: once, the first way it came
            first = kept[dedup]
            if unit.get("ci") and not unit.get("skip_note") and first.get("skip_note"):
                # An own gate the release would not run here (it passes only after a sync, or is set aside on this
                # PC) is still one CI runs right after the push: CI's run takes its place, as CI runs it.
                runs_now = {**unit, **({"own": True} if first.get("own") else {})}
                units[units.index(first)] = runs_now
                kept[dedup] = runs_now
                continue
            if (unit.get("own") or unit.get("ci")) and not unit.get("skip_note") and not first.get("skip_note"):
                if unit.get("env"):
                    first["env"] = {**(first.get("env") or {}), **unit["env"]}
                first["timeout"] = max(int(first.get("timeout") or 0), int(unit.get("timeout") or 0))
                first["retry"] = bool(first.get("retry")) and bool(unit.get("retry"))
                for mark in ("own", "ci"):   # the batch log counts it among the release's own gates / CI's tests
                    if unit.get(mark):
                        first[mark] = True
                if unit.get("ci"):   # as below: no pass inside the browser-free run stands in for a CI test
                    first.pop("browser_free_key", None)
            continue
        kept[dedup] = unit
        # A CI test runs as CI does (no ISABI_SYNC_IN_PROGRESS): a pass inside the browser-free run, made the way a
        # sync runs it, never stands in for it.
        if trust_bf and spec is not None and not spec[3] and not unit.get("ci"):
            unit["browser_free_key"] = f"{spec[0]}/{spec[1]}"   # sync_app.gate_pass_key of the same command
        units.append(unit)
    for unit in units:   # CI runs a post-sync gate on main's committed app/: a change that needs its own sync fails here
        spec = _canonical_gate_spec(unit["gate"]) if unit.get("ci") and unit.get("gate") else None
        if spec is not None and spec[0] == "isabi" and spec[1] in lists["post_sync"]:
            unit["fail_hint"] = (f" {spec[1]} reads app/, which only a sync writes, and CI runs it on main's app/ as "
                                 "committed: if it fails because this change needs its own sync, send the change through "
                                 "the line (the same command with --no-tools-lane), where a sync runs first.")
    return units


def _tools_lane_checks(units: list[dict], *, logs: Path, tag: str, env: dict, wt_site: Path, wt_app: Path,
                       retries: int, say, hold_until: float | None = None) -> tuple[str, str]:
    """Run the units in order. ("", "") when all passed; ("FAILED" | "BATTERY", message) at the first that did not.
    `hold_until`: the command goes on to push, and waits for a leader's sync or for AC no longer than that
    (_tools_lane_hold); None: a preflight, which waits as a preflight does. A gate with a `browser_free_key` that
    passed inside the browser-free release gates of this same run, on trees that still read the same, is not run
    again."""
    bf_passed: set[str] = set()   # gates that passed inside the browser-free release gates (sync_app.py's passes file)
    bf_trees = ""                 # the trees they passed on (_trees_key), read once that unit had passed
    for i, unit in enumerate(units, 1):
        key, label = unit["key"], unit["label"]
        unit["no_renew"] = True   # there is no lock here
        log = logs / f"{tag}-{i:02d}-{re.sub(r'[^A-Za-z0-9]+', '-', key)[:60].strip('-')}.log"
        if unit.get("skip_note"):
            say(f"[tools lane] {label}: {unit['skip_note']}")
            continue
        bf_key = str(unit.get("browser_free_key") or "")
        if bf_key and bf_key in bf_passed and bf_trees and _trees_key(wt_site, wt_app)[0] == bf_trees:
            say(f"[tools lane] PASS {label} (it passed inside the browser-free release gates just now, on these same trees)")
            continue
        if unit.get("why"):
            say(f"[tools lane] {label}: {unit['why']}")
        if unit.get("gate"):
            try:
                unit["cwd"], unit["argv"] = _gate_command(unit["gate"], wt_site, wt_app)
            except BatchError as exc:
                return "FAILED", f"{label}: {exc}"
        # The browser-free release gates count as a browser step here too, as in preflight: minutes of parallel
        # gates go after a leader's sync, and they time out on a throttled CPU as a suite does.
        power = unit["step"] in POWER_STEPS or key == BROWSER_FREE_KEY
        if power and hold_until is not None:
            held_by = _tools_lane_hold(say, label, hold_until)
            if held_by:
                return "BATTERY", (f"{label} was not started: {held_by}, and this command does not wait longer than its "
                                   "--wait for that. Nothing failed and nothing was pushed. Run the same command again.")
        elif power:   # a gate may drive a browser: it waits as a preflight's does
            _wait_for_leader_sync_clear(say, what=f"tools lane ({label})")
            if not _wait_for_ac(say, max_s=PREFLIGHT_BATTERY_WAIT_MIN * 60, what=f"tools lane ({label})"):
                return "BATTERY", (f"this PC ran on battery for {PREFLIGHT_BATTERY_WAIT_MIN} min before {label}: stopped there "
                                   "(browser suites time out on battery), nothing failed and nothing was pushed. Run the "
                                   "same command again on AC.")
        run_env, bf_out = env, None
        if key == BROWSER_FREE_KEY:   # sync_app.py writes each gate there as it passes
            bf_out = log.with_name(log.stem + "-passes.json")
            bf_out.unlink(missing_ok=True)
            run_env = {**env, GATE_PASSES_OUT_ENV: str(bf_out)}
        t0, tries = time.monotonic(), 1
        on_bat = False
        while True:
            watch = _PowerWatch() if power else None
            if watch is not None:
                with watch:
                    rc = _lead_exec(unit, log, run_env, wt_site)
            else:
                rc = _lead_exec(unit, log, run_env, wt_site)
            on_bat = watch is not None and watch.seen
            if rc == 0 or on_bat or not unit.get("retry") or tries > retries:
                break
            say(f"[tools lane] {label}: failed (exit {rc}); running it again ({tries} of {retries})")
            tries += 1
        secs = round(time.monotonic() - t0, 1)
        if rc not in (0, -2) and on_bat:   # as in preflight: never counted, so never a FAILED that takes a ticket away
            if bf_out is not None:
                bf_out.unlink(missing_ok=True)
            say(f"[tools lane] {label}: failed (exit {rc}; {secs:.0f}s) while this PC ran on battery: not counted  log: {log}")
            return "BATTERY", (f"{label} failed (exit {rc}) while this PC ran on battery, so it is not counted (checks time "
                               "out on a throttled CPU): nothing failed and nothing was pushed. Run the same command again "
                               f"on AC. Log: {log}")
        if rc != 0:
            if bf_out is not None:
                bf_out.unlink(missing_ok=True)
            tail: list[str] = []
            if log.is_file():
                tail = [ln for ln in log.read_text(encoding="utf-8", errors="replace").splitlines() if ln.strip()][-25:]
            say(f"[tools lane] FAIL {label} (exit {rc}; {secs:.0f}s)  log: {log}")
            for ln in tail:
                say("   | " + ln[:230])
            return "FAILED", (f"{label} failed (exit {rc}) on main plus this change alone: nothing was pushed. Log: {log}. "
                              "If the same check fails on plain main too, that is main's to fix first."
                              + str(unit.get("fail_hint") or ""))
        say(f"[tools lane] PASS {label} ({secs:.0f}s{', on try ' + str(tries) if tries > 1 else ''})")
        if bf_out is not None:
            # Only a run that found both trees untouched at every pass vouches for its gates (as preflight hands them
            # to its sync step); the trees are read here and again before each gate it would stand in for.
            doc = _read_json_file(bf_out)
            bf_out.unlink(missing_ok=True)
            floor = int(unit.get("passes_floor") or 0)
            n_passed = len(doc["gates"]) if doc.get("v") == 1 and isinstance(doc.get("gates"), dict) else 0
            if floor and n_passed < floor:
                say(f"[tools lane] FAIL {label}: it passed {n_passed} gate{'s' if n_passed != 1 else ''}, fewer than {floor}")
                return "FAILED", (f"{label} exited 0 but passed {n_passed} gate{'s' if n_passed != 1 else ''}, fewer than "
                                  f"{floor} (half of the Python release gates main lists): this change's sync_app.py, or a "
                                  "module it loads, no longer runs them. Nothing was pushed. Log: " + str(log))
            got = doc.get("gates") if doc.get("clean") is True and doc.get("v") == 1 else None
            if isinstance(got, dict) and got:
                bf_passed = {str(k) for k in got}
                bf_trees = _trees_key(wt_site, wt_app)[0]
    return "", ""


def _tools_lane_push(wt: Path, tip: str, *, lock_id: str = "") -> tuple[str, str]:
    """Push `tip` to main from the throwaway worktree `wt`, through the pre-push hook like any push. Returns
    ("ok", ""), ("guard", text) when the hook refused it, ("moved", text) when main is no longer what `tip` stands
    on, ("error", text) for anything else (the caller looks whether it arrived all the same)."""
    try:
        r = _run(["push", "-q", RL.REMOTE, f"{tip}:refs/heads/main"], wt, check=False, timeout=600,
                 env_extra={RL.PUSH_GUARD_LOCK_ID_ENV: lock_id} if lock_id else None)
    except BatchError as exc:   # it did not finish
        return "error", str(exc)
    if r.returncode == 0:
        return "ok", ""
    err = (r.stderr or r.stdout).decode("utf-8", errors="replace").strip() or f"git push exit {r.returncode}"
    if "isabi push guard: not pushing to main" in err:
        return "guard", err
    if _PUSH_MOVED_RE.search(err):
        return "moved", err
    return "error", err


def _tools_lane_same(e: dict, asked: dict) -> tuple[bool, bool]:
    """(same branch, same commits) of a line entry and the parts a lane command was asked for (`asked`: every part
    named, a half already on main included)."""
    e_parts = {k: (e.get(k) or {}) for k in ("app", "site") if (e.get(k) or {}).get("sha")}
    if not e_parts:
        return False, False
    same_branch = any(str(p.get("branch") or "") and str(p.get("branch")) == str((asked.get(k) or {}).get("branch") or "")
                      for k, p in e_parts.items())
    same_commits = all(str(p.get("sha")) == str((asked.get(k) or {}).get("sha") or "") for k, p in e_parts.items())
    return same_branch, same_commits


def _tools_lane_line_screen(cwd: Path, asked: dict, holder: str) -> tuple[str, str, list[dict]]:
    """Before the lane checks and pushes (ship, join): join's rules for an entry of the same branch, in join's order.
    Reads only. Returns (verdict, why, older):
      ""       go on. `older`: this worktree's or this holder's entries for other commits (or other parts) of the same
               branch, not in a batch being released. join replaces them; the lane does so only once it has taken the
               change (_tools_lane_take_out_older), so a change it turns away reaches join with them, and with all
               they carry (the owner's priority, a suspect mark, a declared kind)
      "line"   the change goes the usual way: another session's entry stands for that branch (join refuses it in its
               own words, or --force replaces it); an entry for these very commits is in the batch being released
               (join keeps its place and ship waits for that batch, as ever); or an entry of the branch was left out
               of a batch for a failed gate, or is marked suspect (the gate that failed is one only a batch runs, so
               the change goes back through a batch)
      "HELD"   other commits of a branch whose entry is in the batch being released: nothing is checked or pushed
               until that release has ended (join refuses the same)"""
    lock_sha, lock, line = read_state(cwd)
    live_id = str((lock or {}).get("lockId") or "") if lock_sha else ""
    joined_here = _local_json(cwd, JOINED_FILE)
    older: list[dict] = []
    for e in line:
        if e.get("state") not in ("waiting", "left_out"):
            continue
        same_branch, same_commits = _tools_lane_same(e, asked)
        if not same_branch:
            continue
        if e["id"] not in joined_here and e.get("holder") != holder:
            return "line", f"{e['id']} for the same branch belongs to {e.get('holder', '?')}", []
        if live_id and e.get("state") == "waiting" and (e.get("batch") or {}).get("lockId") == live_id:
            if same_commits:
                return "line", f"{e['id']} for these same commits is in the batch being released now: it ships with it", []
            return "HELD", (f"{e['id']} ({e.get('summary') or 'the same branch'}) is in the batch being released now "
                            f"by {(e.get('batch') or {}).get('holder', '?')}: nothing was checked or pushed for the "
                            "branch's new commits. Run the same command again once that release has ended."), []
        if (e.get("state") == "left_out" and e.get("gateFailed") is True) or e.get("suspect") is True:
            return "line", (f"{e['id']} for this branch was left out of a batch for a failed gate (or is marked suspect): "
                            "the change goes back through a batch, where that gate runs again"), []
        if not same_commits:
            older.append(e)
    return "", "", older


def _tools_lane_take_out_older(cwd: Path, older: list[dict], asked: dict, parts_at_start: dict,
                               pushing: tuple[str, ...] | list[str] = ("app", "site")) -> tuple[str, str]:
    """The lane has taken the change: the branch's older entries go, as join replaces them (the branch no longer holds
    their commits, and a ticket on them must never ship them in a later batch, whatever this command ends in).
    ("", note) when done (an entry already gone counts as taken out); ("HELD", msg) when that would be wrong or could
    not be done, and nothing is checked or pushed: the branch no longer points at the commits this command checks
    (pushed again meanwhile, or unreadable: what it holds now goes its own way, with the older entry still there for
    join to replace), or an older entry could not be taken out (a batch took it in meanwhile)."""
    joined_here = _local_json(cwd, JOINED_FILE)
    for k, p in asked.items():
        if k not in pushing:
            continue   # a half already on main is not checked or pushed here (its branch may even be deleted by now)
        now = _tools_lane_remote_tip(app_root(cwd) if k == "app" else cwd, str(p.get("branch") or ""))
        start = str((parts_at_start.get(k) or {}).get("sha") or "")
        if now != start:
            how = f"now points at {now[:7]}: it was pushed again since this command started" if now else "could not be read"
            return "HELD", (f"{_TOOLS_LANE_LABEL[k]} {p.get('branch')} {how}, so nothing was checked or pushed and its "
                            "entries in the line were left as they were. Run the same command again for what the branch "
                            "holds now.")
    notes: list[str] = []
    for e in older:
        kinds = [k for k in ("app", "site") if (e.get(k) or {}).get("sha") and k in asked]
        differs = any(str((e.get(k) or {}).get("sha")) != str(asked[k].get("sha") or "") for k in kinds)
        why = "it was for older commits of the same branch" if differs else "it also named a part this command did not"
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                leave(cwd, e["id"], force=e["id"] not in joined_here)
        except RL.LockError as exc:
            if "is not in the line" in str(exc):
                continue   # gone already (another run for these commits took it out)
            return "HELD", (f"{e['id']} ({why}) could not be taken out of the line ({str(exc)[:200]}): nothing was "
                            "checked or pushed. Run the same command again once that has settled.")
        notes.append(f"Its entry {e['id']} was taken out of the line ({why}).")
    return "", " ".join(notes)


def _tools_lane_tidy(cwd: Path, asked: dict, holder: str) -> str:
    """After the lane put a change on main: an entry for those same commits, or for older commits of the same branch,
    may still wait in the line (joined before the lane existed, with --no-tools-lane, or before the change was cut
    down to tools only). As join would replace it: one this worktree joined, or this holder's for the same branch, is
    taken out (a ticket on older commits must never ship them later); another session's is named, and so is one in
    the batch being released (leave refuses that one: its leader settles it). `asked`: every part the command named,
    a half already on main included. A sentence for the result message, or "". Best effort: the change is on main
    whatever the line answers."""
    notes: list[str] = []
    tips_now: dict[str, str] = {}

    def branch_now(kind: str) -> str:
        """What the branch of that part points at on the remote now ("" unknown), read once."""
        if kind not in tips_now:
            try:
                repo = app_root(cwd) if kind == "app" else cwd
                tips_now[kind] = _tools_lane_remote_tip(repo, str((asked.get(kind) or {}).get("branch") or ""))
            except RL.LockError:
                tips_now[kind] = ""
        return tips_now[kind]

    try:
        lock_sha, lock, line = read_state(cwd)
        live_id = str((lock or {}).get("lockId") or "") if lock_sha else ""
        joined_here = _local_json(cwd, JOINED_FILE)
        for e in line:
            if e.get("state") not in ("waiting", "left_out"):
                continue
            same_branch, same_commits = _tools_lane_same(e, asked)
            if not (same_branch or same_commits):
                continue
            if not same_commits:
                # Other commits of the same branch, joined while this command ran: older ones were taken out before
                # the checks (_tools_lane_take_out_older). One whose commits are what the branch holds now is newer than
                # what was pushed, and one whose branch cannot be read is not judged: both keep their place.
                kinds = [k for k in ("app", "site") if (e.get(k) or {}).get("sha") and k in asked]
                newer = [k for k in kinds if (e.get(k) or {}).get("sha") == branch_now(k)]
                if newer:
                    notes.append(f"Entry {e['id']} for newer commits of the same branch keeps its place in the line.")
                    continue
                if any(not branch_now(k) for k in kinds):
                    notes.append(f"Entry {e['id']} for other commits of the same branch keeps its place in the line (the "
                                 "branch could not be read to tell which are newer).")
                    continue
            what = "for these same commits" if same_commits else "for older commits of the same branch"
            if live_id and e.get("state") == "waiting" and (e.get("batch") or {}).get("lockId") == live_id:
                notes.append(f"Entry {e['id']} {what} is in the batch "
                             f"{(e.get('batch') or {}).get('holder', '?')} is releasing now: that batch settles it.")
                continue
            if e["id"] in joined_here or (same_branch and e.get("holder") == holder):
                try:
                    with contextlib.redirect_stdout(io.StringIO()):
                        leave(cwd, e["id"], force=e["id"] not in joined_here)
                    notes.append(f"Its entry {e['id']} was taken out of the line"
                                 + ("." if same_commits else " (it was for older commits of the same branch)."))
                    continue
                except RL.LockError:
                    pass
            notes.append(f"Entry {e['id']} {what} still stands in the line ({e.get('holder', '?')}): "
                         f"clear it with leave --id {e['id']}.")
    except (RL.LockError, OSError, ValueError):
        return ""
    return (" " + " ".join(notes)) if notes else ""


def _exact_drift(repos, bases, named, pushed):
    """Never substitute replayed or newly published code for a reviewed pair."""
    for kind, repo in repos.items():
        expected = pushed.get(kind, bases[kind])
        if _tools_lane_remote_tip(repo, "main") != expected:
            return f"{kind} main moved or unreadable (expected {expected})"
        if kind in named and _tools_lane_remote_tip(repo, named[kind]["branch"]) != named[kind]["sha"]:
            return f"{kind} branch moved or unreadable"
    return ""


def _tools_lane(cwd: Path, *, holder: str, app_branch: str = "", site_branch: str = "",   # noqa: PLR0911, PLR0912, PLR0915
                gates: tuple[str, ...] | list[str] = (), push: bool, wait_s: int = 0, poll_s: int | None = None,
                retries: int = 1, keep: bool = False, quiet: bool = False,
                exact: tuple[str, ...] = ()) -> tuple[str, str] | None:
    """The tools lane (see above). None: this change is not release tools and checks only, or the lane is off; the
    caller carries on as it always did, and nothing was changed. Otherwise (state, message):
    MOVED    exact mode observed drift, no replay or line fallback
    PASSED   `push` False (preflight): the checks passed; nothing was pushed and no ticket is written
    SHIPPED  the change is on main (pushed here, or main already held the same patches)
    NOTHING  `push` False and main already holds the same patches
    CLASH    the change does not replay onto current main: rebase it, push the branch, run again
    FAILED   a check failed on main plus this change; nothing was pushed
    BATTERY  a gate (or the browser-free release gates) waited for AC too long, or failed while the PC ran on
             battery; nothing is counted as failed, nothing was pushed
    HELD     `push`: the branch's entry is in the batch being released and these are other commits (join refuses
             them the same way), an older entry of the branch could not be taken out of the line, or the branch was
             pushed again before the lane took the change: nothing was checked or pushed; run it again
    WAITING  the push guard does not let it through yet (a release is led that does not carry it), main kept
             moving, or the branch was pushed again meanwhile: nothing is held; run ship again
    (ship and join show BATTERY and HELD as WAITING.)"""
    def say(text: str) -> None:
        if not quiet:
            print(text, flush=True)

    if not _tools_lane_on() or (not app_branch and not site_branch):
        return None
    try:
        app = app_root(cwd)
    except RL.LockError:
        return None   # the usual way says what is missing
    repos = {"app": app, "site": cwd}
    asked = {k: b for k, b in (("app", app_branch), ("site", site_branch)) if b}
    if exact:
        if len(exact) != 4 or not all(re.fullmatch("[0-9a-f]{40}", s) for s in exact):
            raise BatchError("--exact needs four full lowercase commit hashes")
        bases = dict(zip(("app", "site"), exact[:2]))
        targets = dict(zip(("app", "site"), exact[2:]))
        if {k for k in bases if bases[k] != targets[k]} != set(asked):
            raise BatchError("--exact needs one branch for each changed repository")
    if not all(_tools_lane_maybe(repos[k], k, b) for k, b in asked.items()):
        return None
    # Every part named, as the line knows a change (its entry and its ticket are for both halves), and the parts still
    # missing from main, which are what this command checks and pushes (a half an earlier run pushed is not).
    named_parts: dict[str, dict] = {}
    parts: dict[str, dict] = {}
    for kind, branch in asked.items():
        sha = _remote_branch(repos[kind], branch, _TOOLS_LANE_LABEL[kind])
        _fetch_main(repos[kind])
        named_parts[kind] = {"branch": branch.removeprefix("origin/").removeprefix("refs/heads/"), "sha": sha}
        if not RL._in(repos[kind], sha, f"{RL.REMOTE}/main"):
            parts[kind] = named_parts[kind]
    if exact:
        if any(p["sha"] != targets[k] for k, p in named_parts.items()):
            return "MOVED", "Branch differs from the reviewed commit"
        drift = _exact_drift(repos, bases, named_parts, {})
        if drift:
            return "MOVED", drift
        if any(not RL._in(repos[k], bases[k], targets[k]) for k in asked):
            return "MOVED", "Reviewed commits must descend from both named bases. Replay refused."
    if not parts:
        return None   # everything named is on main already: the usual way says so
    mains = {k: _out(["rev-parse", f"{RL.REMOTE}/main^{{commit}}"], repos[k]) for k in ("app", "site")}
    if any(_tools_lane_named(repos[k], k, mains[k], p["sha"]) for k, p in parts.items()):
        return None
    if push and _own_batch(cwd, *RL.read_remote_lock(cwd)):
        # This worktree leads a batch (or is forming one): what it pushes to main is that batch, by lead's own steps.
        # The lock's id must never take a second, unchecked-against-the-batch push past the guard. (ship answers
        # this before it gets here; join gets here first.)
        return None
    # A malformed or post-sync-only gate is refused as ever, before anything in the line is looked at or changed.
    _validate_join_gates(gates, cwd=cwd, has_app=bool(app_branch))
    older: list[dict] = []   # the branch's older entries, taken out once the lane has taken the change
    if push:
        screen, why_screen, older = _tools_lane_line_screen(cwd, named_parts, holder)
        if screen == "line":
            say(f"[tools lane] not taken: {why_screen}. It goes the usual way.")
            return None
        if screen:
            return screen, why_screen
    pre_note = ""   # what was done in the line once the lane took the change (older entries of the branch taken out)
    older_done = [not older]

    def take_change() -> tuple[str, str] | None:
        """The lane answers for this change from here on: the branch's older entries go now (once). None, or
        ("HELD", why) when one could not be taken out."""
        nonlocal pre_note
        if older_done[0]:
            return None
        verdict, note = _tools_lane_take_out_older(cwd, older, named_parts, named_parts, pushing=tuple(parts))
        if verdict:
            return verdict, note
        older_done[0] = True
        if note:
            pre_note = " " + note
            say(f"[tools lane] {note}")
        return None
    named_gates: list[str] = []
    for raw in gates or ():   # every one of them runs: nothing after this lane would cover a gate sync_app.py lists
        g = " ".join(str(raw).split())
        if g and g not in named_gates:
            named_gates.append(g)

    # Named after every part asked for, so a run again after half a pair was pushed uses (and cleans) the same folder.
    slug = "tl-" + hashlib.sha256("|".join(str((named_parts.get(k) or {}).get("sha")) for k in ("app", "site")).encode()).hexdigest()[:16]
    root = _store_dir(PREFLIGHT_DIR_ENV, "isabi-preflight") / slug
    wts = {"app": root / "isabi-app", "site": root / "isabi"}
    logs = RL.git_dir(cwd) / PREFLIGHT_LOG_DIR
    name = re.sub(r"[^A-Za-z0-9]+", "-", (parts.get("app") or parts.get("site"))["branch"]).strip("-")[:32] or "change"
    tag = f"tools-{name}-{slug[3:11]}"[:48]
    env = _lead_env(holder)
    for k in _PASS_SKIP_ENVS:                       # these are checks: this shell's shortcuts do not apply to them
        env.pop(k, None)
    env.pop("ISABI_BROWSER_SLOT_PRIORITY", None)   # nobody's release: a named browser gate waits its turn
    env["ISABI_APP_SRC"] = str(wts["app"])
    env[PREFLIGHT_RUN_ENV] = "1"
    what = " and ".join(f"{_TOOLS_LANE_LABEL[k]} {p['branch']} ({p['sha'][:7]})" for k, p in parts.items())
    t_start = _mono()
    deadline = t_start + max(0, wait_s)
    pushed: dict[str, str] = {}     # part -> the commit this command put on main
    replayed: dict[str, str] = {}   # part -> the commit its branch tip became on main, when it was replayed
    checked: tuple[str, str] | None = None
    lane_extra: dict = {}   # browserFree / ownGates of the checks that passed, for the batch log
    lane_heavy = bool(named_gates)   # do the checks take minutes? (then a lost race reruns them only within --wait)
    n_checks = races = 0
    under = "free"
    waited_s = 0.0

    def on_main_note() -> str:
        """For a result that is not SHIPPED after one of two parts was pushed: which half is on main, and that the
        same command finishes the other (a check on isabi-app main that isabi's tools do not name yet changes nothing
        for a batch; it is only not used)."""
        if not pushed:
            return pre_note
        if exact:
            return " Already published: " + str(pushed) + ". Reconcile both mains before another review." + pre_note
        rest = [_TOOLS_LANE_LABEL[k] for k in parts if k not in pushed]
        return (" Already on main from this command: " + ", ".join(f"{_TOOLS_LANE_LABEL[k]} {s[:7]}" for k, s in pushed.items())
                + "." + (f" Not on main yet: the {' and '.join(rest)} part; the same command again pushes it." if rest else "")
                + pre_note)

    root.mkdir(parents=True, exist_ok=True)
    try:
        _preflight_claim(root)   # one run per set of commits on this PC, as for a preflight
    except BatchError as exc:
        raise BatchError(f"the tools lane already runs for these same commits on this PC: let it finish. ({exc})") from None
    try:
        _preflight_cleanup(cwd, app, root, keep_claim=True)
        logs.mkdir(exist_ok=True)
        say(f"[tools lane] {what}: release tools and checks only, so no entry ticket, no place in line and nothing to "
            "deploy; checked on main plus this change" + (", then pushed to main" if push else "")
            + (" (the gates it names can take minutes: run this command in the background)" if named_gates else ""))
        while True:
            for repo in (cwd, app):
                _fetch_main(repo)
            mains = {k: _out(["rev-parse", f"{RL.REMOTE}/main^{{commit}}"], repos[k]) for k in ("app", "site")}
            if exact and mains != {**bases, **pushed}:
                return "MOVED", "Main differs from the reviewed base." + on_main_note()
            tips: dict[str, str] = {}
            plans: dict[str, dict] = {}
            clash: tuple[str, dict, str] | None = None
            for kind in ("app", "site"):
                part = None if kind in pushed else parts.get(kind)
                if part is not None and RL._in(repos[kind], part["sha"], f"{RL.REMOTE}/main"):
                    part = None   # it reached main meanwhile, as it is
                tip, why = _tools_lane_tree(repos[kind], wts[kind], mains[kind], part["sha"] if part else "")
                if exact and tip != targets[kind]:
                    return "MOVED", f"{kind} would need replay." + on_main_note()
                if not tip:
                    clash = clash or (kind, part, why)   # answered once the other part's rule has been read too
                    continue
                if part is None or tip == mains[kind]:
                    continue   # nothing of this part is missing from main (the same patches are there)
                plan, why = _tools_lane_plan(wts[kind], kind, mains[kind], tip)
                if plan is None:
                    if pushed or (older and older_done[0]):   # the lane had already answered for it (a later round)
                        return "WAITING", (f"{_TOOLS_LANE_LABEL[kind]} {part['branch']} no longer counts as release tools and "
                                           f"checks only on current main ({why}).{on_main_note()} Run the same command with "
                                           "--no-tools-lane to send the rest through the line.")
                    say(f"[tools lane] not taken after all: {_TOOLS_LANE_LABEL[kind]} {part['branch']}: {why}. It goes "
                        "through the line as usual.")
                    return None
                tips[kind], plans[kind] = tip, plan
                if tip != part["sha"]:
                    replayed[kind] = tip
            # A sync_app.py that can no longer run the browser-free release gates though main's can, or lists that can
            # be read on one side only: the lane cannot check it, so it is not the lane's (refused like a change the
            # rule refuses: before anything in the line is touched, so its entry, marks and ticket stay as they are).
            why_lb = _tools_lane_refusal(wts["site"], mains["site"]) if "site" in tips else ""
            if why_lb:
                if pushed or (older and older_done[0]):
                    return "WAITING", (f"isabi {parts['site']['branch']}: {why_lb}.{on_main_note()} Run the same command "
                                       "with --no-tools-lane to send the rest through the line.")
                say(f"[tools lane] not taken: isabi {parts['site']['branch']}: {why_lb}. It goes through the line as "
                    "usual, where a full sync runs.")
                return None
            # Every part that replays is the lane's by its rule: from here on the lane answers for this change (the
            # branch's older entries go first, CLASH included).
            held = take_change()
            if held:
                return held
            if clash is not None:
                k_c, part_c, why_c = clash
                return "CLASH", (f"{_TOOLS_LANE_LABEL[k_c]} {part_c['branch']} does not replay onto current main ({why_c}). "
                                 "Rebase the branch onto origin/main, push it, and run the same command again; nothing was "
                                 f"pushed for it.{on_main_note()}")
            if not tips:
                if pushed or push:
                    return "SHIPPED", ((f"{what}: on main." if pushed else
                                        f"{what}: main already holds the same changes, so there was nothing to push.")
                                       + on_main_note() + _tools_lane_tidy(cwd, named_parts, holder))
                return "NOTHING", f"{what}: main already holds the same changes; nothing to check or push."
            # By content: a change replayed again (after the hook refused it) is a new commit with the same trees, and
            # what passed on those trees has passed.
            now_key = tuple(_out(["rev-parse", f"{tips.get(k) or mains[k]}^{{tree}}"], repos[k]) for k in ("app", "site"))
            if now_key != checked:
                units = _tools_lane_units(wts["site"], wts["app"], plans, named_gates, site_main=mains["site"])
                long_ones = [u for u in units if (u["key"] == BROWSER_FREE_KEY or u.get("own") or u.get("ci"))
                             and not u.get("skip_note")]
                lane_heavy = bool(named_gates or long_ones)
                say(f"[tools lane] main ({mains['site'][:7]} / {mains['app'][:7]}) plus this change"
                    + ("".join(f"; {_TOOLS_LANE_LABEL[k]} replayed onto main as {s[:7]}" for k, s in replayed.items() if k in tips))
                    + f": {len(units)} check{'s' if len(units) != 1 else ''}; logs in {logs}"
                    + (f" ({len(long_ones)} of them the release's own gates or CI's tests, which take minutes: run this "
                       "command in the background)" if long_ones and not named_gates else ""))
                heads_up = _overlap_note(lambda: RO.notice(_preflights_now(mains))) if push and not checked else ""
                if heads_up:
                    say(f"[tools lane] {heads_up}")
                state, msg = _tools_lane_checks(units, logs=logs, tag=tag, env=env, wt_site=wts["site"], wt_app=wts["app"],
                                                retries=retries, say=say, hold_until=deadline if push else None)
                if state == "FAILED":
                    # As after any failed preflight: a ticket these same commits earned earlier does not stand. A
                    # ticket, like an entry, is for every part of the change; after half a pair reached main, one
                    # may also have been made for the remaining half alone.
                    why_failed = msg
                    for p_set in ([named_parts, parts] if parts != named_parts else [named_parts]):
                        _ticket_path(p_set).unlink(missing_ok=True)
                        msg += _void_entry_tickets(cwd, p_set, by=holder, why=why_failed)
                if state:
                    return state, msg + on_main_note()
                checked, n_checks = now_key, len([u for u in units if not u.get("skip_note")])
                # For the batch log: what of the release's own checks (a. and b. above) and of CI's tests (c.) this
                # change ran.
                own_ran = [u["label"] for u in units if u.get("own") and not u.get("skip_note")]
                ci_ran = [u["label"] for u in units if u.get("ci") and not u.get("skip_note")]
                lane_extra = {**({"browserFree": True} if any(u["key"] == BROWSER_FREE_KEY for u in units) else {}),
                              **({"ownGates": own_ran} if own_ran else {}), **({"ciTests": ci_ran} if ci_ran else {})}
            if exact and (drift := _exact_drift(repos, bases, named_parts, pushed)):
                return "MOVED", drift + on_main_note()
            if not push:
                return "PASSED", (f"{what}: release tools and checks only, and main plus this change passed {n_checks} "
                                  f"check{'s' if n_checks != 1 else ''}. No entry ticket is written, because none is asked "
                                  "for: run your usual ship or join command with the same branches and gates, and it "
                                  "pushes this to main directly (no line, no deploy).")
            # The guard's question, before the push: is nobody releasing, or does the batch being led carry this?
            own_lock = ""
            seen_lock: str | None = None
            said_wait = moved = False
            w0 = _mono()
            while True:
                lock_sha, info = RL.read_remote_lock(cwd)
                lock_now = str((info or {}).get("lockId") or "") if lock_sha else ""
                if seen_lock is not None and lock_now != seen_lock:
                    # Another release holds the lock now, or none: what would be pushed is built on the main of before.
                    for repo in (cwd, app):
                        _fetch_main(repo)
                    if any(_out(["rev-parse", f"{RL.REMOTE}/main^{{commit}}"], repos[k]) != mains[k] for k in ("app", "site")):
                        moved = True
                        break
                seen_lock = lock_now
                verdicts: dict[str, tuple[str, str]] = {}
                own_lock = ""
                for kind, tip in tips.items():
                    v, why = RL.push_guard_verdict(lock_sha, info, wts[kind], tip, mains[kind])
                    if v == "held":
                        try:   # the lock is this very worktree's, taken by hand (never a batch's): its id goes with the push
                            mine = RL.held_by_me(info, cwd) and (_local_json(cwd, BATCH_FILE) or {}).get("lockId") != lock_now
                        except RL.LockError:
                            mine = False
                        if mine and lock_now:
                            v, why, own_lock = "holder", "this worktree holds the lock", lock_now
                    verdicts[kind] = (v, why)
                held = {k: w for k, (v, w) in verdicts.items() if v == "held"}
                if not held:
                    kinds_v = {v for v, _w in verdicts.values()}
                    under = "carried" if "carried" in kinds_v else "holder" if "holder" in kinds_v else "free"
                    break
                k0 = next(iter(held))
                why_held = (f"the release lock is {RL.describe(info)}"
                            + (f", and that batch does not carry this push ({_TOOLS_LANE_LABEL[k0]}: {held[k0]})" if held[k0]
                               else ", and that release carries no tools pushes"))
                if _mono() >= deadline:
                    waited_s += _mono() - w0
                    return "WAITING", (f"{what} passed its checks, but {why_held}. Nothing is held for it: no lock, no place "
                                       f"in line. It goes to main as soon as that release ends or carries it.{on_main_note()}")
                if not said_wait:
                    said_wait = True
                    say(f"[tools lane] checks passed; {why_held}: waiting for it (up to {max(0, int(deadline - _mono()))} s; "
                        "nothing is held meanwhile)")
                _sleep(max(1, _resolve_poll_s(cwd, poll_s)))
            waited_s += _mono() - w0
            if moved:
                say("[tools lane] a main moved while this waited: building main plus this change again")
                continue
            met = _preflights_now(mains)   # for the batch log; nothing below reads it
            # The branch, read again on the remote right before the push: a session that pushed a fix meanwhile (or ran
            # this command again for it) must never see main get the commits its branch replaced.
            now_tips = {k: _tools_lane_remote_tip(repos[k], parts[k]["branch"]) for k in tips}
            gone = [k for k in tips if now_tips[k] != parts[k]["sha"]]
            if gone:
                if exact:
                    return "MOVED", f"{gone[0]} branch changed or unreadable." + on_main_note()
                k0 = gone[0]
                how = (f"now points at {now_tips[k0][:7]}: it was pushed again since this command started" if now_tips[k0]
                       else f"could not be read on {RL.REMOTE} (or is gone)")
                return "WAITING", (f"{_TOOLS_LANE_LABEL[k0]} {parts[k0]['branch']} {how}, so {parts[k0]['sha'][:7]} is not "
                                   "pushed: nothing of it was. Run the same command again for what the branch holds now."
                                   f"{on_main_note()}")
            lost: tuple[str, str, str] | None = None
            for kind in ("app", "site"):   # isabi-app first, as a batch does: a check exists before a tool names it
                if kind not in tips:
                    continue
                if exact and (drift := _exact_drift(repos, bases, named_parts, pushed)):
                    return "MOVED", drift + on_main_note()
                res, err = _tools_lane_push(wts[kind], tips[kind], lock_id=own_lock)
                if res == "error":   # cut off, or the answer was lost: did it arrive all the same?
                    try:
                        _fetch_main(repos[kind])
                        if RL._in(repos[kind], tips[kind], f"{RL.REMOTE}/main"):
                            res = "ok"
                    except RL.LockError:
                        pass
                if res != "ok":
                    lost = (kind, res, err)
                    break
                pushed[kind] = tips[kind]
                say(f"[tools lane] {_TOOLS_LANE_LABEL[kind]}: {mains[kind][:7]}..{tips[kind][:7]} pushed to main"
                    + (" (carried by the batch being led)" if verdicts[kind][0] == "carried" else ""))
            if lost is None:
                secs = round(max(0.0, _mono() - t_start), 1)
                _log_batch({"at": RL._iso(RL._now()), "event": "tools_lane", "holder": holder, "pc": socket.gethostname(),
                            "pushed": dict(pushed), "branches": {k: p["branch"] for k, p in parts.items()},
                            "checks": n_checks, "secs": secs, "waitedSecs": round(waited_s, 1), "under": under,
                            **({"replayed": sorted(replayed)} if replayed else {}), **lane_extra,
                            **({"overlap": met} if met else {})})
                return "SHIPPED", (
                    f"{what}: release tools and checks only, pushed to main directly ("
                    + ", ".join(f"{_TOOLS_LANE_LABEL[k]} {s[:7]}" for k, s in pushed.items())
                    + f") after {n_checks} check{'s' if n_checks != 1 else ''} on main plus this change; no line, no shell "
                    "number, nothing to deploy"
                    + ("; the batch being led carries it" if under == "carried" else "") + "."
                    + ("".join(f" {_TOOLS_LANE_LABEL[k]} {parts[k]['branch']} was replayed onto main: its commits are there "
                               f"as {s[:7]}, and the branch itself was not moved." for k, s in replayed.items() if k in pushed))
                    + pre_note + _tools_lane_tidy(cwd, named_parts, holder))
            kind, res, err = lost
            if exact and res == "moved":
                return "MOVED", f"{kind} main moved during push." + on_main_note()
            if res == "error":
                raise BatchError(f"{_TOOLS_LANE_LABEL[kind]}: the push to main failed: {' '.join(err.split())[:400]}"
                                 f"{on_main_note()}" + ("" if exact else " Run the same command again."))
            if res == "moved":
                races += 1
                # Checks of seconds are run again at once; gates that take minutes (named by the change, the release's
                # own: the browser-free run, a main suite) only within --wait.
                if races >= TOOLS_LANE_RACES or (lane_heavy and _mono() >= deadline):
                    return "WAITING", (f"{what}: {_TOOLS_LANE_LABEL[kind]} main moved {races} time{'s' if races != 1 else ''} "
                                       f"while this was being pushed; nothing is held for it.{on_main_note()}")
                say(f"[tools lane] {_TOOLS_LANE_LABEL[kind]} main moved before the push landed: building main plus this "
                    f"change again ({races} of {TOOLS_LANE_RACES})")
                continue
            # The hook refused what the lock, read a moment ago, allowed: a batch was taken in between.
            if _mono() >= deadline:
                return "WAITING", (f"{what} passed its checks, but the push guard refused the push to {_TOOLS_LANE_LABEL[kind]} "
                                   f"main (a release took the lock meanwhile). Nothing is held for it.{on_main_note()}")
            say(f"[tools lane] the push guard refused the push to {_TOOLS_LANE_LABEL[kind]} main (a release took the lock "
                "meanwhile): waiting for it")
            _sleep(max(1, _resolve_poll_s(cwd, poll_s)))
    finally:
        if not keep:
            _preflight_cleanup(cwd, app, root)


# ---------------------------------------------------------------------------------------- lead: one batch, one command

# A leader used to type the release steps one by one (named gates, the main suite, sync_app.py, commit, deploy, two
# pushes, done) and every session learned them again; between two steps, and between two batches, the lock sat held or
# free with nothing running (2026-11-26: free from 01:01 to 01:21 with more than 20 changes in line). `lead` runs the
# steps in order for the batch this worktree leads (taking one first when it leads none) and stops at the first
# failure with the lock held, so the leader decides: fix, or drop the change that broke it, then `lead` again. What
# passed is remembered while the batch stays the same (same lock, same changes, same commits), so the second run
# carries on where the first stopped. Nothing here decides which change is at fault: that stays with the session.
LEAD_STEPS = ("static", "gates", "main", "sync", "commit", "deploy", "push", "done")
LEAD_FROM = ("gates", "main", "sync", "deploy", "push")   # lead --from: the steps before it were done by hand

# The static step (owner 2026-12-05, "build what is needed"). Of the 8 failed batch runs of 3 and 4 Dec, 2 were a 0.5 s
# check (verify_gate_theme_switch.py on the change's own new test) met inside sync_app.py after 12 to 25 minutes of main
# suites, and 2 were the form-craft gate's dialog list (a dialog another change in flight added), met 3 minutes into
# that gate. Checks with no browser and no network, seconds each, now run first: in preflight, and as the first step
# of lead, so such a failure costs seconds, not a batch. They still run in sync_app.py too. A check missing from the
# trees (an older main, a test's stand-in trees) is left out, and so is one that does not know the flag it is given
# (an older verify_form_craft.mjs would ignore --inventory-only and walk every form in a browser).
STATIC_GATES: tuple[tuple[str, str, tuple[str, ...]], ...] = (
    ("isabi-app", "build/verify_gate_theme_switch.py", ()),               # a gate that switches to Dark sets STATE.theme (1 s)
    ("isabi-app", "build/verify_form_craft.mjs", ("--inventory-only",)),  # every dialog id is named in the form-craft gate (4 s)
    ("isabi-app", "build/audit_i18n.py", ()),                             # EN/AR/FR: 0 missing (3 s)
    ("isabi-app", "build/verify_public_names.py", ()),                    # no real person's name in public files (10 s)
    ("isabi", "build/verify_period_close_routes.py", ()),                 # period-close views match the live parity gate (1 s)
    ("isabi", "build/verify_deploy_preflight.py", ()),                    # Edge entry files parse; the D1 schema can run (1 s)
)
STATIC_GATE_TIMEOUT_S = 300

# Battery hold (owner 2026-12-05). 3 of the same 8 failed runs were on battery (Windows Kernel-Power 105): browser suites
# time out on a throttled CPU (CDP 45 s), on unchanged main as well; one such batch sat failed overnight. The lane throttle
# (_browser_lanes: 1 lane on battery) never stopped the line. Now: a PC on battery takes no batch; a batch in hand waits
# for AC before each browser step, up to BATTERY_HOLD_MAX_MIN with the lock held, and then goes back to the line (places
# kept, passes kept by content) so another PC can lead; a browser step that failed while the PC was on battery is not
# counted and runs again on AC. Preflight waits the same way (no lock; it ends BATTERY instead of failing).
BATTERY_HOLD_ENV = "ISABI_BATTERY_HOLD"   # "off": no hold, no rerun (ISABI_ON_BATTERY only sets the lane count)
BATTERY_POLL_S = 30
BATTERY_HOLD_MAX_MIN = 20                 # lock held: how long a batch waits for AC before it goes back to the line
PREFLIGHT_BATTERY_WAIT_MIN = 60           # no lock: how long a preflight waits for AC before it ends BATTERY
BATTERY_RERUNS_PER_STEP = 2               # a step that failed on battery runs again on AC this often at most
POWER_STEPS = ("gates", "main", "sync")   # the steps that drive a browser; static, commit, deploy and push do not


def _on_battery() -> bool:
    """Is this PC running on battery right now? Asked of the OS every time (GetSystemPowerStatus on Windows; /sys on
    Linux, where THEO-Linux and the GitHub runner report none). Never raises."""
    if str(os.environ.get(BATTERY_HOLD_ENV) or "").strip().lower() in ("off", "0", "false", "no"):
        return False
    try:
        return bool(BL._probe_os_on_battery())
    except Exception:  # noqa: BLE001 - a probe that cannot answer is "on AC": the hold never blocks on its own failure
        return False


class _PowerWatch:
    """Was this PC on battery at any moment while a step ran? Asked at the start, every BATTERY_POLL_S / 2 meanwhile,
    and at the end (a step that dropped to battery and came back before it ended still counts)."""

    def __init__(self) -> None:
        self.seen = False
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    def _look(self) -> None:
        if _on_battery():
            self.seen = True

    def _loop(self) -> None:
        while not self._stop.wait(max(1.0, BATTERY_POLL_S / 2)):
            self._look()

    def __enter__(self) -> "_PowerWatch":
        self._look()
        self._thread = threading.Thread(target=self._loop, daemon=True)
        self._thread.start()
        return self

    def __exit__(self, *_exc) -> bool:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=5)
        self._look()
        return False


def _wait_for_ac(say, *, max_s: float, what: str, renew_cwd: Path | None = None) -> bool:
    """Wait while this PC runs on battery. True once it is on AC (at once when it is), False when `max_s` passed first.
    With `renew_cwd`, the release lock held there is renewed meanwhile, every LEAD_RENEW_S."""
    if not _on_battery():
        return True
    start = renewed = _mono()
    say(f"[battery] this PC runs on battery: {what} waits for AC (up to {max_s / 60:.0f} min); browser suites time out "
        "on battery")
    while True:
        _sleep(BATTERY_POLL_S)
        if not _on_battery():
            say(f"[battery] on AC again after {(_mono() - start) / 60:.1f} min: carrying on")
            return True
        if _mono() - start >= max_s:
            return False
        if renew_cwd is not None and _mono() - renewed >= LEAD_RENEW_S:
            renewed = _mono()
            try:
                RL.renew(renew_cwd, quiet=True)
            except RL.LockError as exc:
                say(f"[battery] WARN: the release lock was not renewed: {str(exc).splitlines()[0]}")


def _static_units(cwd: Path, app: Path) -> list[dict]:
    """The static step's commands for these trees (see STATIC_GATES), in order."""
    units: list[dict] = []
    for repo_k, rel, args in STATIC_GATES:
        root = app if repo_k == "isabi-app" else cwd
        try:
            src = (root / rel).read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        if any(a.startswith("--") and a.split("=", 1)[0] not in src for a in args):
            continue
        env = {"ISABI_ROOT": str(cwd), "ISABI_APP_SRC": str(app), "ISABI_SYNC_IN_PROGRESS": "1"}
        if rel == "build/verify_public_names.py":
            env["ISABI_NAMES_REQUIRE_REPO"] = "1"
        label = f"{repo_k}/{rel}" + (" " + " ".join(args) if args else "")
        # retry: run once more on failure like every other check (seconds), so a failure is seen twice before drive
        # --auto-drop judges it (a check can still trip once on the PC: a node child that fails to start, a locked file).
        units.append({"step": "static", "key": f"static:{label}", "label": label, "cwd": root,
                      "argv": [sys.executable if rel.endswith(".py") else "node", rel, *args], "env": env,
                      "timeout": STATIC_GATE_TIMEOUT_S, "retry": True})
    return units


# Every release gate that opens no browser, in the entry ticket (owner 2026-12-08, "build both suggestions"). v19.6.554
# left the input VAT change out on verify_typo_hygiene_unit.mjs, a 2 s gate in a node vm sandbox that no ticket ran (a
# preflight with no sync step runs none of sync_app.py's RELEASE_GATES), and getting back in took about 12 hours of
# preflights under load. `sync_app.py --browser-free-gates` runs its "unit" tier (every RELEASE_GATES entry that opens no
# browser; the gates on the synced bundle left out) in parallel, as the last static check of preflight: 2 to 6 minutes
# on a loaded PC. Preflight only: lead's sync step runs that tier first anyway. A tree whose sync_app.py does not know
# the flag (an older main) is left as it was. At the full level its gate passes go to the sync step after it (the same
# trees, read again), so no gate runs twice.
BROWSER_FREE_FLAG = "--browser-free-gates"
BROWSER_FREE_KEY = "static:browser-free-gates"
BROWSER_FREE_TIMEOUT_S = 3600   # 600 s a gate, twice, plus a quarantined gate's serial runs: the gate is named first
BROWSER_FREE_JOBS = "4"   # ISABI_SYNC_JOBS unless the shell sets one: a preflight shares the PC with a leader's sync
# Each gate's limit there: a loaded PC's slowest browser-free gate (verify_release_fast_track.py) has taken 160 to 360 s,
# so 1200 s leaves room (it had 1800 s inside the sync); a gate plus its second run stays under the unit's 3600 s.
BROWSER_FREE_GATE_TIMEOUT_S = "1200"


def _browser_free_unit(cwd: Path, app: Path) -> dict | None:
    """The browser-free release gates as one static unit of preflight, or None when these trees cannot run them."""
    try:
        src = (cwd / "build" / "sync_app.py").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None
    if f'"{BROWSER_FREE_FLAG}"' not in src:
        return None
    # ISABI_GATE_TIMEOUT_S: sync_app.py's own 600 s per gate (these gates never queue for the browser), not lead's 1800 s,
    # so a gate and its second run end inside the unit's limit and a hung gate is named in the log.
    env = {"ISABI_ROOT": str(cwd), "ISABI_APP_SRC": str(app), "ISABI_SYNC_IN_PROGRESS": "1",
           "ISABI_SYNC_JOBS": (os.environ.get("ISABI_SYNC_JOBS") or "").strip() or BROWSER_FREE_JOBS,
           "ISABI_GATE_TIMEOUT_S": BROWSER_FREE_GATE_TIMEOUT_S}
    # retry: no. sync_app.py runs a failed gate once more itself; the whole tier is never run a second time.
    return {"step": "static", "key": BROWSER_FREE_KEY, "cwd": cwd, "env": env, "timeout": BROWSER_FREE_TIMEOUT_S,
            "label": f"python build/sync_app.py {BROWSER_FREE_FLAG} (every release gate that opens no browser, in parallel)",
            "argv": [sys.executable, "build/sync_app.py", BROWSER_FREE_FLAG], "retry": False}
# sync_app.py stops a release gate after 600 s, and a browser gate spends part of that queued for the PC's one browser
# slot. The leader goes next but never interrupts a running suite (a speed run takes 10 to 20 minutes), so lead allows
# each gate this long instead (sync_app.py reads ISABI_GATE_TIMEOUT_S; a value the caller already set is kept).
LEAD_GATE_TIMEOUT_ENV, LEAD_GATE_TIMEOUT_S = "ISABI_GATE_TIMEOUT_S", 1800
SYNC_TELEMETRY_ENV = "ISABI_SYNC_TELEMETRY_OUT"
# A named gate is a check: build/verify_*, build/audit_* or build/check_* (in a subfolder too). Never a script that
# releases, deploys, syncs, seeds or pushes: with the release lock held by this worktree, `deploy_cloudflare.py` named
# as a "gate" would take the batch live before its checks ran, and `release_lock.py release` would free the lock.
_GATE_SCRIPT_RE = re.compile(r"^build/(?:[A-Za-z0-9_-]+/)*(?:verify|audit|check)_[A-Za-z0-9_.-]+\.(?:mjs|cjs|js|py)$")
_TEXT_SUFFIXES = (".js", ".mjs", ".html", ".css", ".json", ".svg", ".txt", ".webmanifest", ".xml", ".md")


def _gate_command(gate: str, cwd: Path, app: Path) -> tuple[Path, list[str]]:
    """Where and how a gate named by a change runs: "isabi-app: node build/verify_x.mjs [args]" or "isabi: python
    build/verify_y.py [args]". Only a node or python script under build/ that is in the batch is run from here: the
    text comes from the line, written by another session."""
    where, sep, cmd = gate.partition(":")
    where = where.strip().lower()
    if not sep or where not in ("isabi-app", "mfg-web", "isabi"):
        raise BatchError(f'gate {gate!r} does not say where it runs ("isabi-app: ..." or "isabi: ...")')
    repo = cwd if where == "isabi" else app
    try:
        argv = shlex.split(cmd.strip().replace("\\", "/"))  # build\verify_x.mjs, as typed on Windows
    except ValueError:
        raise BatchError(f"gate {gate!r} cannot be read as a command") from None
    if len(argv) < 2 or argv[0] not in ("node", "python", "python3", "py"):
        raise BatchError(f"gate {gate!r} is not `node build/<file>` or `python build/<file>`: run it by hand on this batch, "
                         "then lead --from main")
    script = argv[1]
    if not _GATE_SCRIPT_RE.match(script) or ".." in script:
        raise BatchError(f"gate {gate!r} does not name a check under build/ (verify_*, audit_* or check_*): lead runs nothing "
                         "else from the line. Run it by hand on this batch if it is one, then lead --from main")
    if not (repo / script).is_file():
        raise BatchError(f"gate {gate!r}: {script} is not in this batch ({repo})")
    return repo, [("node" if argv[0] == "node" else sys.executable), script, *argv[2:]]


def _release_tier(scope: dict | None) -> str:
    """Release Lanes Phase 1 (shadow): the footprint kind of a batch scope, logged as `releaseTier` beside
    `releaseScope`; `shared` when no footprint was computed. Nothing routes on it yet."""
    fp = scope.get("footprint") if isinstance(scope, dict) else None
    kind = str((fp or {}).get("kind") or "") if isinstance(fp, dict) else ""
    return kind if kind in RS.FOOTPRINT_KINDS else "shared"


def _keep_footprint(scope: dict | None) -> dict:
    """The footprint of a scope that is being replaced by a full one (kept for the shadow log, never for routing)."""
    fp = scope.get("footprint") if isinstance(scope, dict) else None
    return {"footprint": fp} if isinstance(fp, dict) else {}


def _sync_takes_scoped_fast_track(cwd: Path) -> bool:
    """Does the sync_app.py of this batch know --scoped-fast-track?"""
    try:
        return '"--scoped-fast-track"' in (cwd / "build" / "sync_app.py").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return False


def _sync_takes_tier_plan(cwd: Path) -> bool:
    """Does the sync_app.py of this batch accept --tier-plan?"""
    try:
        return '"--tier-plan"' in (cwd / "build" / "sync_app.py").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return False


def _scope_changed_paths(scope: dict | None) -> list[str]:
    if not isinstance(scope, dict):
        return []
    out: list[str] = []
    for p in scope.get("changedApp") or ():
        if isinstance(p, str) and p:
            out.append(p if p.startswith("isabi-app/") else f"isabi-app/{p}")
    for p in scope.get("changedSite") or ():
        if isinstance(p, str) and p:
            out.append(p if p.startswith("isabi/") else f"isabi/{p}")
    fp = scope.get("footprint")
    if isinstance(fp, dict):
        for u in fp.get("units") or ():
            if isinstance(u, dict) and isinstance(u.get("path"), str) and u["path"]:
                out.append(u["path"])
    return list(dict.fromkeys(out))


def _compute_tier_plan(cwd: Path, batch: dict, scope: dict | None, *, force_full: bool = False) -> dict | None:
    """Build Phase 3 tier execution plan from `scope`; None when ISABI_TIERS=off."""
    if RS.tiers_mode() == "off":
        return None
    m_path = cwd / "build" / "gate_manifest.json"
    manifest = GM.load_gate_manifest(m_path) if m_path.is_file() else None
    post_sync_scripts, sync_covered = _sync_gate_sets_for_lead(cwd)
    rel_gates = sorted(sync_covered) if sync_covered else None
    eff_force = bool(force_full or (isinstance(scope, dict) and scope.get("forcedFull")))
    extra_entry_gates: list[tuple[str, str]] = []
    for e in batch.get("entries") or ():
        for raw_g in e.get("gates") or ():
            spec = _canonical_gate_spec(" ".join(str(raw_g).split()))
            if spec is not None:
                extra_entry_gates.append((spec[0], spec[1]))
    return RT.compute_tier_plan(
        scope,
        # A full ticket still supplies evidence for a hypothetical narrower
        # tier. Keep it observational even when that tier is live elsewhere.
        mode="shadow" if isinstance(scope, dict) and scope.get("fullTicket") else None,
        manifest=manifest,
        release_gates=rel_gates,
        has_shell=bool(batch.get("shell")),
        changed_paths=_scope_changed_paths(scope),
        extra_entry_gates=extra_entry_gates,
        force_full=eff_force,
    )


def _tier_narrows(plan: dict | None, scope: dict | None, batch: dict, cwd: Path) -> bool:
    """True when _lead_units runs only `plan`'s tier checks for this batch: tiers on, the plan's own tier live
    (`mode: on`, Phase 5 lists), not Shared core, not a scoped fast-track batch, not a probe run."""
    is_scoped = isinstance(scope, dict) and scope.get("tier") == "scoped" and _sync_takes_scoped_fast_track(cwd)
    return bool(RS.tiers_mode() == "on" and not is_scoped and not (batch.get("probe") or {}).get("peeled")
                and isinstance(plan, dict) and plan.get("mode") == "on" and not plan.get("runAll"))


def _tier_sweep_owed(plan: dict | None, *, forced_full: bool, lead_state: dict | None, lock_id: str) -> bool:
    """Does a shipped batch owe the post-deploy full sweep for its tier? Yes when lead recorded that it narrowed
    this very batch's checks (`tierNarrowed`, kept through reruns), or when the plan worked out at done() routes
    (its tier live). A tier still in shadow ran everything and owes nothing (Phase 5, D4)."""
    st = lead_state if isinstance(lead_state, dict) else {}
    if lock_id and st.get("lockId") == lock_id and st.get("tierNarrowed"):
        return True
    return bool(not forced_full and isinstance(plan, dict) and plan.get("mode") == "on"
                and not plan.get("runAll") and plan.get("owesPostSweep"))


def _tier_sync_pass_key(plan: dict) -> str:
    inds = plan.get("industries")
    views = plan.get("views")
    i_txt = "all" if inds == "all" else ",".join(inds) if isinstance(inds, list) else "all"
    v_txt = "all" if views == "all" else ",".join(views) if isinstance(views, list) else "all"
    sp = f"{plan.get('speedMode') or 'none'}:{plan.get('speedTarget') or ''}"
    digest = hashlib.sha1(f"{plan.get('releaseTier')}|{i_txt}|{v_txt}|{sp}|{','.join(plan.get('selectedGates') or ())}".encode("utf-8")).hexdigest()[:12]
    return f"sync:tier:{plan.get('releaseTier', 'shared')}:{digest}"


# Debt cap, owner decision D2 (2026-12-08, release-lanes-plan s.7): at most 4 unswept narrow releases or 6 h.
POST_SWEEP_MAX_RELEASES = 4
POST_SWEEP_MAX_AGE_S = 21600   # 6 h oldest unswept narrow release age ceiling
POST_SWEEP_MAX_RELEASES_ENV = "ISABI_POST_SWEEP_MAX_RELEASES"
POST_SWEEP_MAX_AGE_ENV = "ISABI_POST_SWEEP_MAX_AGE_S"
POST_SWEEP_PIN_FILE = "pinned-sweep.json"


def _sweep_limits() -> tuple[int, int]:
    def _pos_int(env_name: str, default: int) -> int:
        raw = (os.environ.get(env_name) or "").strip()
        if not raw:
            return default
        try:
            v = int(raw)
        except ValueError:
            return default
        return max(1, v)
    return _pos_int(POST_SWEEP_MAX_RELEASES_ENV, POST_SWEEP_MAX_RELEASES), _pos_int(POST_SWEEP_MAX_AGE_ENV, POST_SWEEP_MAX_AGE_S)


def _sweep_debt_status(line: list[dict], *, now: dt.datetime | None = None) -> dict:
    """Inspect shipped postDeploySweep debt (Phase 4 Rules 1 & 4).

    Returns `{frozen, failedEntries, unsweptReleases, oldestAgeS, capExceeded, forceFull, reason}`.
    """
    cur_now = now or RL._now()
    max_rel, max_age = _sweep_limits()
    failed_entries: list[dict] = []
    unswept_entries: list[dict] = []
    rel_keys: set[tuple[str, ...]] = set()
    oldest_age_s: float | None = None

    for e in line or ():
        if e.get("state") != "shipped" or e.get("stopwatchClaim"):
            continue
        ps = e.get("postDeploySweep")
        if not isinstance(ps, dict):
            continue
        st_s = str(ps.get("state") or "")
        if st_s == "failed":
            failed_entries.append(e)
        elif st_s in ("pending", "running"):
            unswept_entries.append(e)
            site_sha = str(ps.get("siteSha") or ps.get("sha") or "")
            app_sha = str(ps.get("appSha") or "")
            ver = str(ps.get("version") or e.get("shippedVersion") or "")
            if site_sha or app_sha:
                rel_keys.add(("sha", site_sha, app_sha))
            elif ver:
                rel_keys.add(("ver", ver))
            else:
                rel_keys.add(("id", str(e.get("id") or "")))
            at_dt = RL._parse_iso(str(ps.get("queuedAt") or e.get("shippedAt") or ""))
            if at_dt is not None:
                age_s = max(0.0, (cur_now - at_dt).total_seconds())
                if oldest_age_s is None or age_s > oldest_age_s:
                    oldest_age_s = age_s

    frozen = bool(failed_entries)
    unswept_n = len(rel_keys)
    age_over = oldest_age_s is not None and oldest_age_s >= float(max_age)
    count_over = unswept_n >= max_rel
    cap_exceeded = count_over or age_over
    force_full = frozen or cap_exceeded
    reason = ""
    if frozen:
        fg = str((failed_entries[0].get("postDeploySweep") or {}).get("failedGate") or "post-sweep")
        reason = f"post-deploy sweep FAILED ({fg}): narrow tiers frozen to Shared core until repaired"
    elif count_over:
        reason = f"post-sweep debt cap reached ({unswept_n}/{max_rel} unswept narrow releases): forcing Shared core"
    elif age_over:
        mins = int((oldest_age_s or 0.0) // 60)
        reason = f"post-sweep age cap reached ({mins}m >= {max_age // 60}m): forcing Shared core"
    return {
        "frozen": frozen,
        "failedEntries": failed_entries,
        "unsweptReleases": unswept_n,
        "oldestAgeS": round(oldest_age_s, 1) if oldest_age_s is not None else None,
        "capExceeded": cap_exceeded,
        "forceFull": force_full,
        "reason": reason,
    }


def _compute_batch_scope(cwd: Path, app: Path, batch: dict, *, force_full: bool = False) -> dict:
    """Deterministically classify a batch or preflight worktree pair as `'scoped'` or `'full'`."""
    if not force_full:
        try:
            debt = _sweep_debt_status(read_line(cwd))
        except Exception:  # noqa: BLE001
            debt = {"forceFull": False, "reason": ""}
        if debt.get("forceFull"):
            return {
                "tier": "full",
                "reason": str(debt.get("reason") or "post-sweep debt safety freeze"),
                "changedApp": [],
                "changedSite": [],
                "gates": [],
                "scopeHash": "",
                "forcedFull": True,
            }
    if force_full or not RS.fast_track_enabled() or (os.environ.get(FULL_GATES_ENV) or "").strip().lower() in ("1", "true", "yes", "on"):
        return {
            "tier": "full",
            "reason": "--full-gates / ISABI_FULL_GATES requested",
            "changedApp": [],
            "changedSite": [],
            "gates": [],
            "scopeHash": "",
            "forcedFull": True,
        }
    base = batch.get("base") if isinstance(batch.get("base"), dict) else {}
    base_site = str(base.get("site") or f"{RL.REMOTE}/main")
    base_app = str(base.get("app") or f"{RL.REMOTE}/main")
    all_entry_gates = [str(g) for e in (batch.get("entries") or ()) for g in (e.get("gates") or ())]
    _post_sync, known_rel = _sync_gate_sets_for_lead(cwd)
    res = classify_release_scope(
        cwd,
        app,
        base_site=base_site,
        head_site="HEAD",
        base_app=base_app,
        head_app="HEAD",
        entry_gates=all_entry_gates,
        known_release_gates=known_rel,
    )
    # The final diff can be narrower than an entry's preflight (including an
    # explicit full request). Keep the full route even on a new base or in a
    # mixed batch. Eligibility to reuse passes is still checked by content.
    if any(isinstance(e.get("ticket"), dict) and e["ticket"].get("level") == "full"
           for e in batch.get("entries") or ()):
        return {**res, "tier": "full", "fullTicket": True, "gates": [], "scopeHash": "",
                "reason": "full entry ticket" if res.get("tier") == "scoped" else res.get("reason") or "full entry ticket"}
    if res.get("tier") == "scoped":
        for repo_k, rel_k, _interp_k in res.get("gates") or ():
            target = cwd if repo_k == "isabi" else app
            if not (target / rel_k).is_file():
                return {
                    "tier": "full",
                    "reason": f"mapped gate missing on disk: {repo_k}/{rel_k}",
                    "changedApp": [],
                    "changedSite": [],
                    "gates": [],
                    "scopeHash": "",
                    **_keep_footprint(res),
                }
    return res


def _lead_units(cwd: Path, app: Path, batch: dict, *, scope: dict | None = None, force_full: bool = False) -> list[dict]:
    """Every command of the release, in order. `retry`: a gate that failed runs again (a loaded PC times a browser
    gate out now and then); nothing after the gates is ever repeated by itself."""
    post_sync_scripts, sync_covered = _sync_gate_sets_for_lead(cwd)
    eff_scope = scope if scope is not None else (batch.get("scope") if isinstance(batch.get("scope"), dict) else {"tier": "full"})
    is_scoped = eff_scope.get("tier") == "scoped" and _sync_takes_scoped_fast_track(cwd)
    main_covered = _MAIN_SUITE_GATES if batch.get("shell") else frozenset()
    units: list[dict] = _static_units(cwd, app)   # seconds, no browser: first, so they answer before any suite runs
    seen: dict[tuple[str, str, str, tuple[str, ...]] | str, dict] = {}
    for e in batch["entries"]:
        for g in e.get("gates") or []:
            g = " ".join(str(g).split())
            if not g:
                continue
            spec = _canonical_gate_spec(g)
            if spec is not None:
                if spec[1] in post_sync_scripts:
                    continue
                if spec[3] == () and spec[:3] in sync_covered:
                    continue
                if spec in main_covered:
                    continue
            dedup_key: tuple[str, str, str, tuple[str, ...]] | str = spec if spec is not None else g
            if dedup_key not in seen:
                # `named_by`: a gate two changes name runs once, and its failure is then neither one's own claim.
                seen[dedup_key] = {"step": "gates", "key": f"gates:{g}", "label": g, "gate": g, "entry": e, "named_by": [e["id"]],
                                   "retry": True, "timeout": 3600}
                units.append(seen[dedup_key])
            elif e["id"] not in seen[dedup_key]["named_by"]:
                seen[dedup_key]["named_by"].append(e["id"])
    if is_scoped:
        for repo_k, rel_k, interp_k in eff_scope.get("gates") or ():
            if rel_k in post_sync_scripts or (repo_k, rel_k, interp_k) in sync_covered:
                continue
            if (repo_k, rel_k, interp_k) in (
                ("isabi-app", "build/verify_boot_saved_scope.mjs", "node"),
                ("isabi", "build/verify_pwa_ios_contract.py", "python"),
            ):
                continue
            spec_s = (repo_k, rel_k, interp_k, ())
            if spec_s not in seen:
                g_str = f"{repo_k}: {'python' if interp_k == 'python' else 'node'} {rel_k}"
                seen[spec_s] = {"step": "gates", "key": f"gates:{g_str}", "label": g_str, "gate": g_str,
                                "named_by": [], "retry": True, "timeout": 3600}
                units.append(seen[spec_s])
    scope_boot = tuple(eff_scope.get("gates") or ())
    lead_tier_plan = (
        _compute_tier_plan(cwd, batch, eff_scope, force_full=force_full)
        if (RS.tiers_mode() == "on" and not is_scoped and not (batch.get("probe") or {}).get("peeled"))
        else None
    )
    tier_active = _tier_narrows(lead_tier_plan, eff_scope, batch, cwd)
    if batch.get("shell"):  # a Command Center change: full runs desktop+mobile+boot; scoped runs boot only
        if is_scoped:
            units += [
                {"step": "main", "key": "main:boot", "label": "node build/verify_boot_saved_scope.mjs", "cwd": app,
                 "argv": ["node", "build/verify_boot_saved_scope.mjs"], "retry": True,
                 "timeout": MAIN_SUITE_TIMEOUT_S["build/verify_boot_saved_scope.mjs"]},
            ]
        elif tier_active:
            filter_env = dict(lead_tier_plan.get("mainFilterEnv") or {})
            tier_pk_suffix = _tier_sync_pass_key(lead_tier_plan) if filter_env else ""
            for sk in lead_tier_plan.get("mainSuites") or ():
                if sk == "main:desktop":
                    units.append({"step": "main", "key": "main:desktop", "label": "node build/verify_mfg.mjs", "cwd": app,
                                  "argv": ["node", "build/verify_mfg.mjs"], "retry": True, "timeout": 5400,
                                  **({"pass_key": f"main:desktop:{tier_pk_suffix}", "env": dict(filter_env)} if filter_env else {})})
                elif sk == "main:mobile":
                    units.append({"step": "main", "key": "main:mobile", "label": "node build/verify_mfg.mjs --mobile", "cwd": app,
                                  "argv": ["node", "build/verify_mfg.mjs", "--mobile"], "retry": True, "timeout": 5400,
                                  **({"pass_key": f"main:mobile:{tier_pk_suffix}", "env": dict(filter_env)} if filter_env else {})})
                elif sk == "main:boot":
                    units.append({"step": "main", "key": "main:boot", "label": "node build/verify_boot_saved_scope.mjs", "cwd": app,
                                  "argv": ["node", "build/verify_boot_saved_scope.mjs"], "retry": True, "timeout": 1800,
                                  **({"pass_key": f"main:boot:{tier_pk_suffix}", "env": dict(filter_env)} if filter_env else {})})
        else:
            units += [
                {"step": "main", "key": "main:desktop", "label": "node build/verify_mfg.mjs", "cwd": app,
                 "argv": ["node", "build/verify_mfg.mjs"], "retry": True,
                 "timeout": MAIN_SUITE_TIMEOUT_S["build/verify_mfg.mjs"]},
                {"step": "main", "key": "main:mobile", "label": "node build/verify_mfg.mjs --mobile", "cwd": app,
                 "argv": ["node", "build/verify_mfg.mjs", "--mobile"], "retry": True,
                 "timeout": MAIN_SUITE_TIMEOUT_S["build/verify_mfg.mjs"]},
                {"step": "main", "key": "main:boot", "label": "node build/verify_boot_saved_scope.mjs", "cwd": app,
                 "argv": ["node", "build/verify_boot_saved_scope.mjs"], "retry": True,
                 "timeout": MAIN_SUITE_TIMEOUT_S["build/verify_boot_saved_scope.mjs"]},
            ]
    elif is_scoped and ("isabi-app", "build/verify_boot_saved_scope.mjs", "node") in [tuple(g) for g in scope_boot]:
        units += [
            {"step": "main", "key": "main:boot", "label": "node build/verify_boot_saved_scope.mjs", "cwd": app,
             "argv": ["node", "build/verify_boot_saved_scope.mjs"], "retry": True,
             "timeout": MAIN_SUITE_TIMEOUT_S["build/verify_boot_saved_scope.mjs"]},
        ]
    if is_scoped:
        sync_scoped = [
            f"{repo_k}/{rel_k}"
            for repo_k, rel_k, interp_k in (eff_scope.get("gates") or ())
            if (repo_k, rel_k, interp_k) in sync_covered and rel_k not in post_sync_scripts
        ]
        sync_argv = [
            sys.executable,
            "build/sync_app.py",
            "--scoped-fast-track",
            str(eff_scope.get("reason") or "scoped fast-track")[:160],
            *[arg for gate_id in sync_scoped for arg in ("--scoped-gate", gate_id)],
        ]
        scope_hash = str(eff_scope.get("scopeHash") or "")
        sync_unit = {
            "step": "sync",
            "key": "sync",
            "pass_key": f"sync:scoped:{scope_hash}",
            "label": f"python build/sync_app.py --scoped-fast-track ({len(sync_scoped)} scoped gate(s) + bundle checks)",
            "cwd": cwd,
            "argv": sync_argv,
            "timeout": 6000,
        }
    elif tier_active and _sync_takes_tier_plan(cwd):
        sync_unit = {
            "step": "sync",
            "key": "sync",
            "pass_key": _tier_sync_pass_key(lead_tier_plan),
            "tier_plan": lead_tier_plan,
            "label": f"python build/sync_app.py (tier {lead_tier_plan.get('displayName')}: {len(lead_tier_plan.get('selectedGates') or ())} gates)",
            "cwd": cwd,
            "argv": [sys.executable, "build/sync_app.py"],
            "timeout": 6000,
        }
    else:
        sync_unit = {
            "step": "sync",
            "key": "sync",
            "label": "python build/sync_app.py (release gates, then the speed gate)",
            "cwd": cwd,
            "argv": [sys.executable, "build/sync_app.py"],
            "timeout": 6000,
        }
    units += [
        sync_unit,
        {"step": "commit", "key": "commit", "label": "commit the synced bundle in isabi"},
        # deploy_cloudflare.py writes the deploy into the lock itself: no renewal from here while it runs.
        {"step": "deploy", "key": "deploy", "label": "python build/deploy_cloudflare.py --pages-only", "cwd": cwd,
         "argv": [sys.executable, "build/deploy_cloudflare.py", "--pages-only"], "timeout": DEPLOY_TIMEOUT_S, "no_renew": True},
        {"step": "push", "key": "push:app", "label": "isabi-app: git push origin HEAD:main", "cwd": app,
         "argv": ["git", "push", "-q", RL.REMOTE, "HEAD:main"], "timeout": 600, "no_renew": True},
        {"step": "push", "key": "push:site", "label": "isabi: git push origin HEAD:main", "cwd": cwd,
         "argv": ["git", "push", "-q", RL.REMOTE, "HEAD:main"], "timeout": 600, "no_renew": True},
        {"step": "done", "key": "done", "label": "release_batch.py done"},
    ]
    return units


def _kill_tree(proc: subprocess.Popen) -> None:
    try:
        if os.name == "nt":
            subprocess.run(["taskkill", "/F", "/T", "/PID", str(proc.pid)], capture_output=True, timeout=30, check=False)
        else:
            proc.kill()
        proc.wait(timeout=30)
    except (OSError, subprocess.SubprocessError):
        pass


def _lead_exec(unit: dict, log: Path, env: dict, cwd: Path) -> int:
    """Run one command with its output in `log`. While it runs the release lock is renewed every LEAD_RENEW_S (a suite
    can wait 45 minutes for the PC's browser slot). Exit code; -9 = over its time limit, -2 = could not start.
    The limit of a gates, main or sync step is its own time (owner 2026-12-08, as _gate_clock.py does per gate): the
    time it queued for the browser moves the limit on, overlaps counted once, up to GC.slot_wait_max_s(). A sync step's
    gates queue inside sync_app.py: their folders sit in the step's own (GC.STEP_WAIT_DIR_ENV), read nested; that
    reading only moves the limit (sync_app.py reports each gate's queue in its telemetry)."""
    wait_dir = ""
    reader = None
    step_reader = None
    try:
        with open(log, "w", encoding="utf-8", errors="replace") as fh:
            fh.write(f"$ {' '.join(unit['argv'])}    (in {unit['cwd']})\n")
            fh.flush()
            run_env = {**env, **(unit.get("env") or {})}   # a static check's own variables (_static_units)
            if unit.get("step") in ("gates", "main") and not run_env.get(GC.WAIT_DIR_ENV):
                wait_dir = tempfile.mkdtemp(prefix="isabi-step-wait-")
                run_env[GC.WAIT_DIR_ENV] = wait_dir
                reader = GC.WaitReader(wait_dir, not_before_ms=time.time() * 1000.0)
            elif unit.get("step") == "sync" and not run_env.get(GC.STEP_WAIT_DIR_ENV):
                wait_dir = tempfile.mkdtemp(prefix="isabi-step-wait-")
                run_env[GC.STEP_WAIT_DIR_ENV] = wait_dir
                step_reader = GC.WaitReader(wait_dir, not_before_ms=time.time() * 1000.0, nested=True)
            clock = reader or step_reader
            cap = float(GC.slot_wait_max_s())
            progress = unit.get("_progress")
            since_ns = time.time_ns()
            next_update = time.monotonic() + 120 if progress is not None else 0
            proc = subprocess.Popen(unit["argv"], cwd=str(unit["cwd"]), env=BL.with_battery_env(run_env), stdout=fh,
                                    stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL)
            last_passed = 0
            started = renewed = time.monotonic()
            while True:
                try:
                    return proc.wait(timeout=LEAD_POLL_S)
                except subprocess.TimeoutExpired:
                    pass
                if progress is not None:
                    now = time.monotonic()
                    count = progress.report_checks(log, last_passed, output=run_env.get(GATE_PASSES_OUT_ENV, ""),
                                                   since_ns=since_ns, alive=now >= next_update)
                    if count > last_passed or now >= next_update:
                        next_update = now + 120
                    last_passed = count
                limit = float(unit.get("timeout", 3600))
                credit = min(clock.queued_s(), cap) if clock is not None else 0.0
                if time.monotonic() - started > limit + credit:
                    _kill_tree(proc)
                    fh.write(f"\n[lead] stopped: over its limit of {unit.get('timeout', 3600)} s"
                             + (f" (+{credit:.0f} s it queued for the browser)" if credit >= 1 else "") + "\n")
                    return -9
                if not unit.get("no_renew") and time.monotonic() - renewed >= LEAD_RENEW_S:
                    renewed = time.monotonic()
                    try:
                        RL.renew(cwd, quiet=True)
                    except RL.LockError as exc:
                        fh.write(f"\n[lead] WARN: the release lock was not renewed: {str(exc).splitlines()[0]}\n")
                        fh.flush()
    except OSError as exc:
        try:
            log.write_text(f"could not start {unit['argv'][0]}: {exc}\n", encoding="utf-8")
        except OSError:
            pass
        return -2
    finally:
        if reader is not None:
            try:
                unit["_queued_secs"] = round(float(reader.queued_s()), 1)
            except OSError:
                pass
        if wait_dir:
            shutil.rmtree(wait_dir, ignore_errors=True)


_ORIG_LEAD_EXEC = _lead_exec


def _parallel_main_lanes(*, leader: bool = True) -> int:
    if _lead_exec is not _ORIG_LEAD_EXEC and os.environ.get(BL.BROWSER_LANES_FORCE_ENV) != "1":
        return 1
    probe_os = (_lead_exec is _ORIG_LEAD_EXEC)
    return BL.browser_lanes(leader=leader, probe_os=probe_os)


def _run_main_pair_lanes(
    pair_units: list[dict],
    logs_pair: list[Path],
    env: dict,
    cwd: Path,
    app: Path,
    *,
    retries: int,
    label_prefix: str,
    tag_prefix: str,
    say,
    renew_cb=None,
    rename_on_retry: bool = False,
    validate=None,
) -> tuple[list[dict], float]:
    """Run main:desktop and main:mobile concurrently across 2 browser lanes under one held PC browser slot."""
    t_pair = time.monotonic()
    pair_stop = threading.Event()
    pair_retry_lock = threading.Lock()
    say_lock = threading.Lock()
    try:
        with BL.hold_browser_lanes(
            app,
            lanes=2,
            label=f"{label_prefix}: verify_mfg.mjs desktop + mobile (2 lanes)",
            base_env=env,
            on_wait_tick=renew_cb,
            log_fn=lambda msg: say(msg),
        ) as lane_pool:
            def run_one(u: dict, u_log: Path) -> dict:
                u_copy = {**u, "no_renew": True}
                with lane_pool.checkout() as lane_env:
                    u_env = {**env, **lane_env} if lane_env else env
                    t0 = time.monotonic()
                    tries = 1
                    stopped_early = False
                    with _PowerWatch() as pw:
                        rc = _lead_exec(u_copy, u_log, u_env, cwd)
                    on_battery = pw.seen
                    # A run that met battery is not retried here: the caller waits for AC and runs it again, uncounted.
                    while rc != 0 and not on_battery and u_copy.get("retry") and tries <= retries:
                        if pair_stop.is_set():
                            stopped_early = True
                            break
                        with pair_retry_lock:
                            if pair_stop.is_set():
                                stopped_early = True
                                break
                            with say_lock:
                                say(f"[{tag_prefix}] {u_copy['label']}: failed (exit {rc}); running it again ({tries} of {retries})")
                            if rename_on_retry:
                                try:
                                    u_log.replace(u_log.with_name(u_log.stem + f".try{tries}.log"))
                                except OSError:
                                    pass
                            tries += 1
                            if validate:
                                validate()
                            with _PowerWatch() as pw:
                                rc = _lead_exec(u_copy, u_log, u_env, cwd)
                            on_battery = pw.seen
                            if rc != 0 and (tries > retries or on_battery):
                                pair_stop.set()
                    if rc != 0 and not stopped_early:
                        pair_stop.set()
                    return {
                        "unit": u,
                        "log": u_log,
                        "rc": rc,
                        "secs": round(time.monotonic() - t0, 1),
                        "tries": tries,
                        "stopped_early": stopped_early,
                        "on_battery": on_battery,
                        "queued_secs": round(float(u_copy.get("_queued_secs") or 0.0), 1),
                    }

            if validate:   # the local browser wait can outlast a reservation
                validate()
            pair_units[0]["_pair_slot_queued_secs"] = round(float(getattr(lane_pool, "outer_waited_s", 0.0) or 0.0), 1)
            with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
                futs = [pool.submit(run_one, u, lg) for u, lg in zip(pair_units, logs_pair)]
                pending = set(futs)
                while pending:
                    _done, pending = concurrent.futures.wait(pending, timeout=0.5)
                    if renew_cb is not None:
                        renew_cb()
            return [f.result() for f in futs], round(max(0.0, time.monotonic() - t_pair), 1)
    except BL.BrowserSlotError as exc:
        try:
            logs_pair[0].write_text(f"browser slot failed: {exc}\n", encoding="utf-8")
        except OSError:
            pass
        return [{"unit": pair_units[0], "log": logs_pair[0], "rc": 1, "secs": 0.0, "tries": 1, "stopped_early": False,
                 "on_battery": False}], 0.0


def _lead_commit(cwd: Path, app: Path, batch: dict) -> tuple[bool, str]:
    """After sync_app.py: commit what it wrote in isabi (app/ and deployed_shell.js, nothing else), LF only."""
    left = _dirty(app)
    if left:
        return False, (f"isabi-app has uncommitted changes after sync_app.py ({', '.join(x[2:].strip() for x in left[:5])}): "
                       "not committing a bundle that differs from the batch")
    raw = _run(["status", "--porcelain"], cwd).stdout.decode("utf-8", errors="replace")
    paths = [ln[3:].strip().strip('"') for ln in raw.splitlines() if ln.strip()]
    outside = [f for f in paths if not (f.startswith(SITE_GENERATED_DIR + "/") or f == SITE_GENERATED_FILE)]
    if outside:
        return False, (f"sync_app.py left changes outside {SITE_GENERATED_DIR}/ and {SITE_GENERATED_FILE} "
                       f"({', '.join(outside[:5])}{', ...' if len(outside) > 5 else ''}): not committed")
    if not paths:
        if batch.get("shell"):
            return _synced_shell(cwd, batch)
        return True, "nothing to commit (no Command Center change in this batch)"
    _run(["add", "-A", "--", *[f for f in (SITE_GENERATED_DIR, SITE_GENERATED_FILE) if any(x == f or x.startswith(f + "/") for x in paths)]],
         cwd)
    staged = [f for f in _run(["diff", "--cached", "--name-only", "-z"], cwd).stdout.decode("utf-8", errors="replace").split("\0") if f]
    crlf = [f for f in staged if f.lower().endswith(_TEXT_SUFFIXES) and b"\r\n" in (_blob(cwd, f":{f}") or b"")]
    if crlf:
        _run(["reset", "-q"], cwd, check=False)
        return False, (f"{len(crlf)} file(s) staged with CRLF line endings ({', '.join(crlf[:4])}): live would differ from main. "
                       "Not committed; fix the line endings of the checkout, then lead again")
    shell = batch.get("shell") or shell_ver_of(_blob(cwd, f":{SITE_GENERATED_DIR}/sw.js")) or "?"
    n = len(batch["entries"])
    what = "; ".join(" ".join(str(e.get("summary") or "").split())[:110] for e in batch["entries"])
    _run(["commit", "-q", "-m", f"v{shell}: sync Command Center bundle (batch of {n}: {what})"], cwd, env_extra=_ident_env(cwd),
         timeout=900)
    ok, why = _synced_shell(cwd, batch)
    return (True, f"{len(staged)} file(s) committed as v{shell}") if ok else (False, why)


def _synced_shell(cwd: Path, batch: dict) -> tuple[bool, str]:
    """A batch with a shell version goes live only with that version in the committed bundle. (sync_app.py passed, then
    its output was cleaned away with a stray file: the commit step would find nothing to commit and the deploy would
    send the old app/ with the batch's functions/.)"""
    want = batch.get("shell") or ""
    have = shell_ver_of(_blob(cwd, f"HEAD:{SITE_GENERATED_DIR}/sw.js"))
    if want and have != want:
        return False, (f"the bundle committed in isabi is shell v{have or '?'}, not the batch's v{want}: sync_app.py's output is "
                       "not in this commit. Run: python build/release_batch.py lead --from sync")
    return True, f"the bundle in isabi is v{want}" if want else ""


# --------------------------------------------------------------------- a main that moved while the batch was being led
#
# Nothing but the leader pushes to a main while the release lock is held; that is a rule, and nothing enforced it
# (2026-12-08, v19.6.552: two commits of check scripts reached isabi-app main 28 and 56 minutes into a batch; the batch
# deployed, its push was refused as not a fast-forward, and it was built and checked from the start a third time, close
# to four hours with the lock and the PC's browser slot held). A push that is refused after the deploy leaves live
# ahead of main, the worst place for a batch to stand.
#
# What is carried, and why it is safe. Before the deploy and before each push, lead reads the main it is about to
# deploy over or push to. When that main holds commits the batch does not, the batch carries on only if that main is
# isabi-app's and every one of those commits changes nothing but checks: gate scripts under build/ (verify_*, audit_*,
# check_*) and their JavaScript helper modules (build/_*.mjs), none of them a file that a tool of isabi-app other than
# a check names (_catch_up_used_by_tools). The one file of isabi-app a step after the commit runs is
# build/pack_seed_parts.py (the deploy, through seed_parts_r2.py): it is not a check, so it is never carried, and a
# check it came to name would not be either. The scan asks who names a file, not who names its namers: a helper that
# only checks and other helpers import is carried (build/_browser_slot.mjs is one). Such a commit changes no file that
# is synced, staged or served, and no file a step still to run reads, so what was checked is still, byte for byte,
# what ships: the bundle committed in isabi is not touched at all.
# The batch's isabi-app tree then takes exactly those files as they are on main (never a merge by content: each file
# must be one the batch itself left as it was on the common ancestor), in one merge commit with main as its second
# parent, so the push is a fast-forward again and every commit the batch recorded keeps its name. The result is the
# tree main would hold had that push waited for the lock as it should have.
# isabi itself is never carried: its build/ holds the release tools, the deploy step runs one of its checks
# (build/verify_live_parity.mjs) to decide whether a deploy passed, and the lock and `done` name the very commit that
# was deployed. An isabi main that moved stops the batch, as the deploy command always did.
# Anything else stops the batch too, as before, but before the deploy rather than after it wherever nothing has been
# uploaded yet: a commit that touches any other file, a file the batch changed too, a merge commit, a symlink or
# submodule, more commits or files than CATCH_UP_MAX_*, a tree that holds uncommitted changes, any git command that
# fails. A main that cannot be read (offline) decides nothing: the step runs as it always did.
# The record of the run (LEAD_FILE) is written right after the merge. A lead killed between the two finds an isabi-app
# HEAD it does not know and runs every step again: slow, never wrong.
CATCH_UP_ENV = "ISABI_LEAD_CATCH_UP"   # "off": a main that moved is not looked at; the push fails as it used to
CATCH_UP_MAX_COMMITS = 20              # more commits than this on a main since the batch was built: a person looks
CATCH_UP_MAX_PATHS = 60                # ...or more files changed by them
CATCH_UP_MAX_PER_BATCH = 3             # merges of one main into one batch; a main that keeps moving stops the batch
_CATCH_UP_REPO = {"app": "isabi-app", "site": "isabi"}
_CATCH_UP_BLOB_MODES = ("100644", "100755")


def _catch_up_on() -> bool:
    return (os.environ.get(CATCH_UP_ENV) or "").strip().lower() not in ("off", "0", "no", "false")


def _catch_up_carried(kind: str, path: str) -> bool:
    """Is `path` a file a batch may take from a main that moved without checking anything again? A check or check JS
    helper of isabi-app (by its name; _catch_up_used_by_tools then asks who uses it). Never a file of isabi."""
    return kind == "app" and RL.is_app_check_path(path)


def _catch_up_used_by_tools(repo: Path, kind: str, head: str, paths: list[str]) -> str:
    """'' when no file of the batch's tree other than a check names one of `paths`; else which file names which."""
    if kind != "app":
        return f"{kind} does not carry checks"
    return RL._app_used_by_tools(repo, head, paths)


def _catch_up_entry(repo: Path, rev: str, path: str) -> tuple[str, str, str] | None:
    """(mode, type, oid) of exactly `path` in `rev`; ("", "", "") when it is not there; None when git could not say."""
    r = _run(["ls-tree", "-z", rev, "--", path], repo, check=False)
    if r.returncode != 0:
        return None
    for rec in r.stdout.decode("utf-8", errors="surrogateescape").split("\0"):
        meta, tab, name = rec.partition("\t")
        parts = meta.split()
        if tab and name == path and len(parts) == 3:   # noqa: PLR2004
            return parts[0], parts[1], parts[2]
    return "", "", ""


def _catch_up_plan(repo: Path, kind: str, head: str, tip: str) -> tuple[dict | None, str]:
    """What it takes for the batch at `head` to hold the main at `tip`: delegates to release_lock.app_checks_only_plan."""
    if kind != "app":
        return None, f"{_CATCH_UP_REPO.get(kind, kind)} is not carried"
    return RL.app_checks_only_plan(repo, head, tip, max_commits=CATCH_UP_MAX_COMMITS, max_paths=CATCH_UP_MAX_PATHS)


def _catch_up_commit(repo: Path, plan: dict, title: str) -> tuple[str, str]:
    """The merge commit for a plan: (sha, "") or ("", why). The batch's tree with main's version of the planned files
    and nothing else; parents: the batch, then main. Written with an index of its own: no working tree, the checked-out
    branch and its index are left as they are."""
    label = _CATCH_UP_REPO[plan["kind"]]
    head, tip = plan["head"], plan["tip"]
    paths = [c["path"] for c in plan["changes"]]
    idx, env = _temp_index_env(repo)
    try:
        _run(["read-tree", head], repo, env_extra=env)
        for c in plan["changes"]:
            if c["oid"]:
                _run(["update-index", "--add", "--cacheinfo", f"{c['mode']},{c['oid']},{c['path']}"], repo, env_extra=env)
            else:
                _run(["update-index", "--force-remove", "--", c["path"]], repo, env_extra=env)
        tree = _out(["write-tree"], repo, env_extra=env)
    except BatchError as exc:
        return "", f"the merged tree of {label} could not be written ({str(exc).splitlines()[0][:160]})"
    finally:
        try:
            idx.unlink()
        except OSError:
            pass
    if not re.fullmatch(r"[0-9a-f]{40,64}", tree):
        return "", f"the merged tree of {label} could not be written"
    # Proof, read back from what was written: against the batch it differs in exactly the planned files, and each of
    # those is main's.
    r = _run(["diff-tree", "-r", "--no-renames", "--name-only", "-z", head, tree], repo, check=False)
    differs = sorted(p for p in r.stdout.decode("utf-8", errors="surrogateescape").split("\0") if p) if r.returncode == 0 else None
    if differs != sorted(paths):
        return "", f"the merged tree of {label} does not differ from the batch in exactly the files main changed"
    for path in paths:
        got, want = _catch_up_entry(repo, tree, path), _catch_up_entry(repo, tip, path)
        if got is None or got != want:
            return "", f"{path} in the merged tree of {label} is not main's"
    if plan["kind"] == "site":
        msg = (f"Merge {RL.REMOTE}/main ({tip[:7]}) into {title}: {len(plan['commits'])} commit(s) of release tools pushed "
               f"to main while the batch was led\n\nThe batch as it was deployed (first parent) plus main's version of "
               f"{len(paths)} file(s) under build/, none of them changed by the batch and none of them served, staged or "
               "bundled (release_lock.py, tools_only_plan). The batch itself never ran them.\n"
               + "".join(f"  {p}\n" for p in paths[:CATCH_UP_MAX_PATHS]))
    else:
        msg = (f"Merge {RL.REMOTE}/main ({tip[:7]}) into {title}: {len(plan['commits'])} commit(s) of checks pushed to main "
               f"while the batch was led\n\nCarried without running a check again: {len(paths)} file(s), all checks under "
               "build/, none of them changed by the batch (release_batch.py, _catch_up_plan).\n"
               + "".join(f"  {p}\n" for p in paths[:CATCH_UP_MAX_PATHS]))
    try:
        sha = _out(["commit-tree", tree, "-p", head, "-p", tip, "-m", msg], repo, env_extra=_ident_env(repo))
    except BatchError as exc:
        return "", f"the merge commit of {label} could not be written ({str(exc).splitlines()[0][:160]})"
    return (sha, "") if re.fullmatch(r"[0-9a-f]{40,64}", sha) else ("", f"the merge commit of {label} could not be written")


def _catch_up(repo: Path, kind: str, title: str, *, may_merge: bool = True) -> tuple[str, str, dict]:
    """Does this batch hold the main it is about to deploy over or push to? (verdict, note, info):
      level    it does: nothing to do
      merged   main had gained commits of checks only; the batch holds them now (info: from, to, tip, commits, paths)
      blocked  main gained something else, or the merge could not be made safely: note says what (info: tip)
      unknown  main could not be read (offline): nothing is decided here
      onmain / ahead   isabi only: see _site_tools_ahead
    Nothing is changed unless the verdict is `merged`; `may_merge` False never merges (a main that keeps moving)."""
    label = _CATCH_UP_REPO[kind]
    try:
        _fetch_main(repo)
        tip = _out(["rev-parse", "--verify", "--quiet", f"{RL.REMOTE}/main^{{commit}}"], repo)
        head = _head(repo)
    except RL.LockError as exc:
        return "unknown", f"{label} main could not be read ({str(exc).splitlines()[0][:160]})", {}
    if not re.fullmatch(r"[0-9a-f]{40,64}", tip) or not re.fullmatch(r"[0-9a-f]{40,64}", head):
        return "unknown", f"{label} main could not be read", {}
    try:
        level = tip == head or RL._in(repo, tip, head)
    except RL.LockError as exc:
        return "unknown", f"{label} main could not be compared with the batch ({str(exc).splitlines()[0][:160]})", {}
    if level:
        return "level", "", {}
    if kind != "app":
        # isabi: never merged into the worktree, whatever main gained (the plan below is for isabi-app alone). Commits
        # of release tools under build/ are carried another way: see _site_tools_ahead and "release tools pushed to
        # isabi main while a batch is led".
        return _site_tools_ahead(repo, head, tip)
    if not may_merge:
        return "blocked", (f"{label} main moved again ({tip[:7]}) after {CATCH_UP_MAX_PER_BATCH} merges of it into this "
                           "batch: it keeps moving while the release lock is held"), {"tip": tip}
    try:
        plan, why = _catch_up_plan(repo, kind, head, tip)
        if plan is None:
            return "blocked", why, {"tip": tip}
        if _dirty(repo):
            return "blocked", f"the {label} worktree here holds uncommitted changes, so main's new commits are not merged into it", {"tip": tip}
        if head == plan["base"]:
            sha = tip
        else:
            sha, why = _catch_up_commit(repo, plan, title)
            if not sha:
                return "blocked", why, {"tip": tip}
        if _head(repo) != head:
            return "blocked", f"the {label} worktree here moved while main's new commits were being merged", {"tip": tip}
        # A fast-forward of the checked-out branch to the commit just proved: git refuses it, changing nothing, when a
        # file in the way is not the batch's own.
        r = _run(["merge", "--ff-only", "--no-edit", "-q", sha], repo, check=False, timeout=600)
        if r.returncode != 0 or _head(repo) != sha:
            err = (r.stderr or r.stdout).decode("utf-8", errors="replace").strip().splitlines()
            return "blocked", (f"the {label} worktree here could not be moved to the merged commit "
                               f"({(err[-1] if err else 'git merge --ff-only failed')[:160]})"), {"tip": tip}
    except RL.LockError as exc:
        return "blocked", f"main's new commits could not be merged into {label} ({str(exc).splitlines()[0][:160]})", {"tip": tip}
    return "merged", "", {"repo": label, "from": head, "to": sha, "tip": tip, "commits": [c[:10] for c in plan["commits"]],
                          "paths": [c["path"] for c in plan["changes"]]}


# ------------------------------------------------------------ release tools pushed to isabi main while a batch is led
#
# Owner 2026-12-08 ("build them both"): sessions that work on the release tools waited behind every Command Center
# release, up to 2.5 hours, to push a change that no release ships. The rule and why it is safe are written once, in
# release_lock.py ("release tools pushed to isabi main during a batch", tools_only_plan): commits that change files
# under isabi's build/ and nothing else. What lead does with them:
#   - before the deploy: isabi main is ahead of the batch by such commits and the batch changed none of those files.
#     Nothing is merged and the worktree is not moved: the deploy runs the batch's own tools on the batch's own commit
#     (ISABI_DEPLOY_CARRY_TOOLS=1 lets deploy_cloudflare.py and the lock's claim accept a main that is ahead this way);
#   - before `push:site`: one merge commit (_catch_up_commit: the batch's tree with main's version of exactly those
#     files, main as second parent) is pushed to main instead of HEAD. The worktree still stands on the commit that
#     was deployed; `done` accepts a main that is that commit plus files under build/ (_site_tip_is_deploy_plus_tools);
#   - a lead run again finds its own commit on main already (verdict `onmain`) and does not push twice.
# Anything else on isabi main stops the batch before the deploy, as it always did. The leader says in the lock that it
# carries such commits (`carry`, _carry_info), and only then does the push guard let them through.
def _site_tools_ahead(repo: Path, head: str, tip: str) -> tuple[str, str, dict]:
    """_catch_up for isabi, once main is known not to be part of the batch: (verdict, note, info).
      onmain   the batch's commit is on main already (this lead pushed it inside a merge): nothing to push
      ahead    main gained commits of release tools only; info["plan"] is what the merge at the push takes
      blocked  main gained anything else: note says what"""
    label = _CATCH_UP_REPO["site"]
    try:
        n_new = _out(["rev-list", "--count", f"{head}..{tip}"], repo, check=False)
    except RL.LockError:
        n_new = ""
    gained = (f"{label} main gained {n_new if n_new.isdigit() else 'some'} commit(s) while this batch was led "
              f"(it is at {tip[:7]})")
    try:
        head_on_main = RL._in(repo, head, tip)
    except RL.LockError as exc:
        return "unknown", f"{label} main could not be compared with the batch ({str(exc).splitlines()[0][:160]})", {}
    why = ""
    if RL.tools_carry_on():
        # The rule first, whatever the batch's own commit is: a batch that made no commit in isabi (its changes are all
        # isabi-app's, the bundle unchanged) stands on the very commit main was built from, and main moving by anything
        # but release tools must stop it like any other batch.
        plan, why = RL.tools_only_plan(repo, head, tip)
        if plan is not None:
            return "ahead", "", {"tip": tip, "plan": plan, "commits": [c[:10] for c in plan["commits"]],
                                 "paths": [c["path"] for c in plan["changes"]], "headOnMain": head_on_main}
    if head_on_main and _site_tip_is_deploy_plus_tools(repo, head, tip):
        # Main is this batch's commit plus files under build/ and nothing else: the merge an earlier run of this lead
        # pushed (a merge commit, which the rule above never passes), maybe with more tools on top since. Said
        # whatever the switch says now: a push that already happened is not undone by turning the switch off.
        # `note` is what a step that cannot go on from here says (main_moved, at the deploy).
        return "onmain", gained + (f": {why}" if why else ""), {"tip": tip}
    return "blocked", gained + (f": {why}" if why else ""), {"tip": tip}


def _app_carry_fields(app: Path, app_base: str, *, head_rev: str = "HEAD") -> dict:
    """What the push guard needs for isabi-app checks while this batch is led: appBase, all build/* files changed by
    the batch (appPaths), and newly added non-check tool tokens (appToolTokens)."""
    if not re.fullmatch(r"[0-9a-f]{40,64}", app_base):
        return {}
    try:
        if not RL._in(app, app_base, head_rev):
            return {}
        r_b = _run(["diff-tree", "-r", "--no-renames", "--name-only", "-z", app_base, head_rev, "--", "build"], app, check=False)
        if r_b.returncode != 0:
            return {}
        app_paths = sorted(p for p in r_b.stdout.decode("utf-8", errors="surrogateescape").split("\0") if p)
        if len(app_paths) > 400 or any(   # noqa: PLR2004
            p != p.strip() or "\\" in p or ".." in p.split("/") or not p.startswith("build/") for p in app_paths
        ):
            return {}
        r_t = _run(
            ["diff-tree", "-r", "--no-renames", "--name-status", "-z", app_base, head_rev, "--", "build", "*.py", "*.mjs", "*.cjs"],
            app,
            check=False,
        )
        if r_t.returncode != 0:
            return {}
    except RL.LockError:
        return {}
    fields = [f for f in r_t.stdout.decode("utf-8", errors="surrogateescape").split("\0") if f]
    if len(fields) % 2:
        return {}
    tool_tokens: dict[str, list[str]] = {}
    total_toks = 0
    for status, path in zip(fields[0::2], fields[1::2]):
        if status == "D" or RL.is_app_check_path(path):
            continue
        head_blob = _blob(app, f"{head_rev}:{path}")
        if head_blob is None:
            return {}
        head_toks = RL.extract_app_tool_tokens(head_blob) if b"\x00" not in head_blob else set()
        base_toks: set[str] = set()
        if status != "A":
            base_blob = _blob(app, f"{app_base}:{path}")
            if base_blob is not None and b"\x00" not in base_blob:
                base_toks = RL.extract_app_tool_tokens(base_blob)
        added = sorted(head_toks - base_toks)
        if added:
            total_toks += len(added)
            if total_toks > 400:   # noqa: PLR2004
                return {}
            tool_tokens[path] = added
    return {"appBase": app_base, "appPaths": app_paths, "appToolTokens": tool_tokens}


def _without_app_carry(carry_obj: object) -> dict | None:
    if not isinstance(carry_obj, dict):
        return None
    kept = {k: v for k, v in carry_obj.items() if k not in ("appBase", "appPaths", "appToolTokens")}
    return kept if "siteBase" in kept else None


def _carry_info(cwd: Path, batch: dict) -> dict | None:
    """What the push guard, on any PC, needs to let commits of release tools (isabi) and checks (isabi-app) through to
    main while this batch is led (RL.push_guard_tools_only). None when neither can be told or switches are off."""
    if not RL.tools_carry_on() or not _catch_up_on():
        return None
    out: dict = {"v": RL.TOOLS_CARRY_V}
    base = str((batch.get("base") or {}).get("site") or "")
    if re.fullmatch(r"[0-9a-f]{40,64}", base):
        try:
            if RL._in(cwd, base, "HEAD"):
                r = _run(["diff-tree", "-r", "--no-renames", "--name-only", "-z", base, "HEAD", "--", "build"], cwd, check=False)
                if r.returncode == 0:
                    paths = sorted(p for p in r.stdout.decode("utf-8", errors="surrogateescape").split("\0") if p)
                    if len(paths) <= 400 and all(RL.is_tools_path(p) for p in paths):   # noqa: PLR2004
                        out["siteBase"] = base
                        out["sitePaths"] = paths
        except RL.LockError:
            pass
    try:
        app = app_root(cwd)
    except BatchError:
        app = None
    if app is not None:
        app_fields = _app_carry_fields(app, str((batch.get("base") or {}).get("app") or ""))
        out.update(app_fields)
    return out if ("siteBase" in out or "appBase" in out) else None


def _carry_off_while_rebuilding(cwd: Path) -> None:
    """Before a batch is rebuilt (drop, _peel): take `carry` out of the lock. Until the new batch is written the lock
    would name the old batch's base and build/ files, and the push guard would let through tools the rebuilt batch
    (other changes, maybe another base) cannot carry. Best effort: a lock that cannot be written keeps the old word,
    and the leader's own plan still refuses what it cannot merge."""
    try:
        RL.renew(cwd, quiet=True, extra={"carry": None})
    except RL.LockError:
        pass


def _lock_extra(cwd: Path, batch: dict) -> dict:
    """What a leader writes into the lock about its batch (take, drop, _peel): descriptive fields only."""
    return {"version": f"v{batch['shell']}" if batch.get("shell") else "no shell change",
            "purpose": f"batch release of {len(batch['entries'])}", "batch": [e["id"] for e in batch["entries"]],
            "carry": None if any(_supervised(e) for e in batch["entries"]) else _carry_info(cwd, batch)}


def _site_tip_is_deploy_plus_tools(cwd: Path, deployed: str, tip: str) -> bool:
    """Is isabi main (`tip`) the commit that was deployed plus files under build/ and nothing else (the merge lead
    pushes when release tools reached main while the batch was led)? What is live is then what is on main."""
    try:
        if not deployed or not tip or not RL._in(cwd, deployed, tip):
            return False
        r = _run(["diff-tree", "-r", "--no-renames", "--name-only", "-z", deployed, tip], cwd, check=False)
    except RL.LockError:
        return False
    if r.returncode != 0:
        return False
    paths = [p for p in r.stdout.decode("utf-8", errors="surrogateescape").split("\0") if p]
    return bool(paths) and all(RL.is_tools_path(p) for p in paths)


def _batch_log_path() -> Path:
    return Path(os.environ.get(BATCH_LOG_ENV, "").strip() or (Path.home() / ".theo" / "isabi-release-batches.log"))


def _overlap_note(ask, default=None):
    """What `ask` reads or records through release_overlap.py: what a release reused, and which tools pushes met a
    running preflight. It decides nothing, so with the notes off, or whatever goes wrong inside `ask` (its arguments are
    worked out there too), the command goes on with `default`."""
    try:
        return ask() if RO is not None and RO.on() else default
    except Exception:  # noqa: BLE001
        return default


def _preflights_now(mains: dict) -> dict | None:
    """The preflights that run on this PC now, counted by the main they check (release_overlap.overlap)."""
    return _overlap_note(lambda: RO.overlap(_store_dir(PREFLIGHT_DIR_ENV, "isabi-preflight") / PREFLIGHT_HOST_SLOTS_DIRNAME,
                                            mains, pid_alive=_pid_alive, stale_ms=PREFLIGHT_HOST_SLOT_STALE_MS))


def _sync_uncounted(cwd: Path, st: dict) -> object:
    """Just before a sync starts: what the runs before it were counted as, for _sync_reuse. The record on disk says
    `uncounted` until this run has been counted, so one that is cut off (the PC stops, Ctrl+C, a lost lease) leaves this
    release's counts unknown instead of being left out of them."""
    prev, st["passReuse"] = st.get("passReuse"), {"uncounted": True}
    with contextlib.suppress(OSError, ValueError, TypeError):
        _write_local_json(cwd, LEAD_FILE, st)
    return prev


def _sync_reuse(batch: dict, lock: dict, prev: object, *, telemetry: Path, offered: int, passes_out: Path | None,
                began: dt.datetime, whole: bool) -> dict:
    """release_overlap.sync_counts for a sync that has just ended, beside the passes its one change's preflight kept."""
    entries = batch.get("entries") or []
    ticket = entries[0].get("ticket") if len(entries) == 1 else None
    key = str(ticket.get("key") or "") if isinstance(ticket, dict) else ""
    return RO.sync_counts(prev, telemetry=telemetry, offered=offered, passes_out=passes_out, now=began, whole=whole,
                          preflight_passes=_gate_passes_path(key) if re.fullmatch(r"[0-9a-f]{40,64}", key) else None,
                          before=str(batch.get("takenAt") or lock.get("acquiredAt") or ""))


def _log_batch(rec: dict) -> None:
    """One line per batch that went live (who, what, how long each step took), so "why is the line slow?" is read from
    a file, not rebuilt from session logs. Best effort."""
    try:
        p = _batch_log_path()
        p.parent.mkdir(parents=True, exist_ok=True)
        with open(p, "a", encoding="utf-8") as fh:
            fh.write(json.dumps(rec, ensure_ascii=False) + "\n")
    except OSError:
        pass


def _read_sync_telemetry(path: Path) -> tuple[dict[str, float], dict[str, float]]:
    """Read and clean up sync_app.py telemetry JSON; never raises on missing or malformed files."""
    raw: object = None
    try:
        raw = json.loads(path.read_text(encoding="utf-8", errors="replace"))
    except (OSError, ValueError, TypeError):
        raw = None
    finally:
        try:
            path.unlink(missing_ok=True)
        except OSError:
            pass
    if not isinstance(raw, dict):
        return {}, {}
    tiers: dict[str, float] = {}
    raw_tiers = raw.get("syncTiers")
    if isinstance(raw_tiers, dict):
        for k, v in raw_tiers.items():
            if len(tiers) >= 10:
                break
            if isinstance(k, str) and isinstance(v, (int, float)) and not isinstance(v, bool):
                fv = float(v)
                if math.isfinite(fv) and fv >= 0.0:
                    tiers[k] = round(fv, 1)
    top_items: list[tuple[str, float]] = []
    raw_top = raw.get("gateSecsTop")
    if isinstance(raw_top, dict):
        for k, v in raw_top.items():
            if isinstance(k, str) and isinstance(v, (int, float)) and not isinstance(v, bool):
                fv = float(v)
                if math.isfinite(fv) and fv >= 0.0:
                    top_items.append((k, fv))
    top_items.sort(key=lambda item: (-round(item[1], 1), -item[1], item[0]))
    return tiers, {k: round(v, 1) for k, v in top_items[:50]}


_VALID_GATE_KEY_RE = re.compile(r"^(isabi|isabi-app)/build/[A-Za-z0-9_./-]+$")


def _read_sync_notes(path: Path) -> dict[str, list[str]]:
    """What sync_app.py noted beside its timings: gates that failed once and passed when run again ("flakyGates") and
    gates not run because they are set aside ("setAsideGates"). Read before _read_sync_telemetry, which removes the
    file. Never raises; only names of checks under build/ are kept."""
    try:
        raw = json.loads(path.read_text(encoding="utf-8", errors="replace"))
    except (OSError, ValueError, TypeError):
        return {}
    out: dict[str, list[str]] = {}
    if isinstance(raw, dict):
        for k in ("flakyGates", "setAsideGates", "edgePoolFlakyGates"):
            v = raw.get(k)
            if isinstance(v, list):
                names = [str(x) for x in v if isinstance(x, str) and ".." not in x and _VALID_GATE_KEY_RE.match(x)]
                if names:
                    out[k] = names[:20]
    return out


def _read_sync_extra(path: Path) -> dict:
    """Read failing gate, retry outcome, and browser-queue seconds from sync_app.py telemetry JSON before
    _read_sync_telemetry unlinks it. Never raises."""
    try:
        raw = json.loads(path.read_text(encoding="utf-8", errors="replace"))
    except (OSError, ValueError, TypeError):
        return {}
    if not isinstance(raw, dict):
        return {}
    out: dict = {}
    fg = raw.get("failedGate")
    if isinstance(fg, str) and ".." not in fg and _VALID_GATE_KEY_RE.match(fg):
        out["failedGate"] = fg
        if isinstance(raw.get("failedGateRetried"), bool):
            out["failedGateRetried"] = bool(raw["failedGateRetried"])
        if isinstance(raw.get("failedGateRetryPassed"), bool):
            out["failedGateRetryPassed"] = bool(raw["failedGateRetryPassed"])
        if isinstance(raw.get("failedGateTimedOut"), bool) and raw["failedGateTimedOut"]:
            out["failedGateTimedOut"] = True
    gq_raw = raw.get("gateQueuedSecs")
    if isinstance(gq_raw, dict):
        gq_items: list[tuple[str, float]] = []
        for k, v in gq_raw.items():
            if isinstance(k, str) and ".." not in k and _VALID_GATE_KEY_RE.match(k) and isinstance(v, (int, float)) and not isinstance(v, bool):
                fv = float(v)
                if math.isfinite(fv) and fv >= 0.0:
                    gq_items.append((k, fv))
        gq_items.sort(key=lambda item: (-round(item[1], 1), -item[1], item[0]))
        if gq_items:
            out["gateQueuedSecs"] = {k: round(v, 1) for k, v in gq_items[:200]}
    shq = raw.get("slotHolderQueuedSecs")
    if isinstance(shq, (int, float)) and not isinstance(shq, bool) and math.isfinite(float(shq)) and float(shq) >= 0.0:
        out["slotHolderQueuedSecs"] = round(float(shq), 1)
    return out


def _unit_failed_gate(
    unit: dict,
    *,
    sync_extra: dict | None = None,
    log: Path | None = None,
    tries: int = 1,
) -> tuple[str, bool, bool]:
    """Return `(failed_gate, retried, timed_out)` for a step unit."""
    pg = unit.get("probe_gate")
    if isinstance(pg, (tuple, list)) and len(pg) == 2:
        return f"{pg[0]}/{pg[1]}", False, False
    step = str(unit.get("step") or "")
    key = str(unit.get("key") or "")
    retried = tries > 1
    if step == "static" and key == BROWSER_FREE_KEY:
        if log is not None:
            tail = _log_tail(str(log))
            slow = _RE_SYNC_GATE_SLOW.findall(tail)
            failed = _RE_SYNC_GATE_FAIL.findall(tail)
            gate = tuple(slow[-1]) if slow else tuple(failed[-1]) if failed else None
            if gate:
                return f"{gate[0]}/{gate[1]}", retried, bool(slow)
        return "", retried, False
    if step == "static" and key.startswith("static:"):
        head = key[len("static:"):].strip().split()[0]
        return (head if _VALID_GATE_KEY_RE.match(head) else ""), retried, False
    if step == "gates" and unit.get("gate"):
        spec = _canonical_gate_spec(str(unit["gate"]))
        if spec is not None:
            return f"{spec[0]}/{spec[1]}", retried, False
        return "", retried, False
    if key in ("main:desktop", "main:mobile"):
        return "isabi-app/build/verify_mfg.mjs", retried, False
    if key == "main:boot":
        return "isabi-app/build/verify_boot_saved_scope.mjs", retried, False
    if key == "sync":
        fg = str((sync_extra or {}).get("failedGate") or "")
        s_retried = bool((sync_extra or {}).get("failedGateRetried", False))
        s_timed = bool((sync_extra or {}).get("failedGateTimedOut", False))
        if not fg and log is not None:
            tail = _log_tail(str(log))
            slow = _RE_SYNC_GATE_SLOW.findall(tail)
            failed = _RE_SYNC_GATE_FAIL.findall(tail)
            gate = tuple(slow[-1]) if slow else tuple(failed[-1]) if failed else None
            if gate:
                fg = f"{gate[0]}/{gate[1]}"
                if slow:
                    s_timed = True
        return fg, s_retried, s_timed
    if key == "deploy" and log is not None:
        tail = _log_tail(str(log))
        if "verify_live_parity.mjs" in tail and ("FAIL" in tail or "ERROR" in tail or "failed" in tail.lower()):
            return "isabi/build/verify_live_parity.mjs", retried, False
    return "", retried, False


def _log_event(event: str, batch: dict, **more) -> None:
    """One line in the batch log for what did not ship: a failed step, a retry, changes set aside, a change left out,
    a check that fails on main. A line for a batch that went live has no `event` key. Best effort."""
    # `of` / `inBatch`, not `version` / `changes`: a count of what shipped never has to tell these lines apart.
    if event in {"preflight_first", "recheck", "recheck_resume", "recheck_race"}:
        # Timings need only opaque queue IDs, category codes, counters and UTC stamps.
        _log_batch({"at": RL._iso(RL._now()), "event": event,
                    **{k: v for k, v in more.items() if v is not None and k not in ("request", "note")}})
        return
    _log_batch({"at": RL._iso(RL._now()), "event": event, "of": batch.get("shell") or "", "lockId": batch.get("lockId"),
                "holder": batch.get("holder"), "pc": socket.gethostname(), "inBatch": len(batch.get("entries") or []),
                **{k: v for k, v in more.items() if v is not None and v != "" and v != [] and v != {}}})


def _trees_off(batch: dict) -> str:
    """Why the worktrees here are not the batch on record ("" = they are): a command that rewrites them was cut off
    before it wrote the batch it built. Nothing may run or deploy from such trees: lead refuses, and drive
    --auto-drop gives the batch back to the line (abort), where every change of it still waits."""
    if batch.get("baseline"):
        return "a check of main alone was cut off in this worktree (the failed check was being run without any waiting change)"
    if batch.get("rebuilding"):
        return "a rebuild of the batch was cut off in this worktree (a change was being dropped or set aside)"
    return ""


SPEED_GATE_REL = "build/verify_speed_budget.mjs"
# sync_app.py gates that cannot be run by themselves on a batch: the two checks of the synced bundle need sync_app.py's
# output, and the main suite is lead's own step.
_NOT_ALONE_GATES = frozenset({"build/verify_min_shell_parity.py", "build/verify_deployed_shell.py", "build/verify_mfg.mjs"})


def _gate_alone(cwd: Path, app: Path, repo_k: str, rel_k: str, *, holder: str, tag: str) -> tuple[str, Path | None]:
    """One gate of sync_app.py by itself on this worktree pair, run as the leader runs any step (its environment, the
    lock kept alive, a time limit, a log). Returns (verdict, log): "pass", "fail", "missing" (the script is not in
    these trees) or "skip" (not a check under build/, could not start, over its time limit: it says nothing)."""
    # The name was read from a step's log, which also holds whatever the gates printed: only a check under build/.
    if repo_k not in ("isabi", "isabi-app") or not _GATE_SCRIPT_RE.match(rel_k) or ".." in rel_k:
        return "skip", None
    target = app if repo_k == "isabi-app" else cwd
    if not (target / rel_k).is_file():
        return "missing", None
    env = _lead_env(holder)
    env.update(ISABI_ROOT=str(cwd), ISABI_APP_SRC=str(app), ISABI_SYNC_IN_PROGRESS="1")
    if rel_k == "build/verify_public_names.py":
        env["ISABI_NAMES_REQUIRE_REPO"] = "1"
    logs = RL.git_dir(cwd) / LEAD_LOG_DIR
    logs.mkdir(exist_ok=True)
    log = logs / f"{tag}-alone-{re.sub(r'[^A-Za-z0-9]+', '-', rel_k)[:50].strip('-')}.log"
    unit = {"key": f"alone:{repo_k}/{rel_k}", "cwd": target, "argv": [sys.executable if rel_k.endswith(".py") else "node", rel_k],
            "timeout": 3600 if rel_k == SPEED_GATE_REL else LEAD_GATE_TIMEOUT_S}
    rc = _lead_exec(unit, log, env, cwd)
    return ("pass" if rc == 0 else "skip" if rc in (-2, -9) else "fail"), log


def _sync_takes_gates_passed(cwd: Path) -> bool:
    """Does the sync_app.py of this batch know --gates-passed? One that does not runs every gate again."""
    try:
        return '"--gates-passed"' in (cwd / "build" / "sync_app.py").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return False


def _lead_env(holder: str) -> dict:
    """The environment of every command a release leader runs."""
    # PYTHONUNBUFFERED: a step's stdout and stderr reach its log in the order they were written, so the ERROR line
    # of a failing sync_app.py is at the end of the log (the part shown), not above sixty passing gates.
    env = dict(os.environ, PYTHONDONTWRITEBYTECODE="1", PYTHONIOENCODING="utf-8", PYTHONUNBUFFERED="1",
               # The release leader's suites take this PC's browser slot next (isabi-app build/_browser_slot.mjs).
               ISABI_BROWSER_SLOT_PRIORITY="leader", ISABI_RELEASE_HOLDER=str(holder or ""))
    # The two files of kept gate passes are named by lead for one sync step only, never taken from the shell.
    env.pop(GATE_PASSES_IN_ENV, None)
    env.pop(GATE_PASSES_OUT_ENV, None)
    env.pop(MIN_SHELL_KEPT_ENV, None)   # set from the batch's own record only (_lead, preflight)
    env.pop(PREFLIGHT_RUN_ENV, None)    # a leader step is never throttled as a preflight suite
    env.pop(RL.TOOLS_DEPLOY_ENV, None)  # lead says it to its own deploy step only (_lead), never the shell to every step
    # Source checks can run offline copies of the release scripts. Only the
    # outer lead/preflight coordinates. Detached leads and rechecks inherit
    # the operator's mode through their own launchers.
    env["ISABI_RELEASE_RESERVATION"] = "off"
    env.pop(ATTEMPT_DIR_ENV, None)  # offline fixture attempts must not leak into this host's timeline
    env.pop("ISABI_RESERVATION_FLEET_READY", None)
    env.pop("ISABI_GATE_INDUSTRIES", None)
    env.pop("ISABI_GATE_VIEWS", None)
    env.setdefault("GIT_TERMINAL_PROMPT", "0")
    env.setdefault(LEAD_GATE_TIMEOUT_ENV, str(LEAD_GATE_TIMEOUT_S))
    return env


def _probe_first(units: list[dict], probe: dict) -> list[dict]:
    """Changes were set aside to see whether a failed check then passes (_peel): that check runs first, so a batch
    that still fails says so in minutes, not after every step ahead of it has run again. A check of the main suite
    (or a gate several changes named) moves to the front. A sync_app.py gate is run alone ahead of everything, but
    only one that was seen to fail when run alone on the batch (`aloneFails`): a gate that fails inside sync_app.py
    and passes by itself would "pass" here whatever was set aside, so for that one only the sync step answers."""
    sig = str(probe.get("sig") or "")
    if sig.startswith("sync"):
        repo_k, _, rel_k = sig[5:].partition("/")
        if probe.get("aloneFails") and repo_k in ("isabi", "isabi-app") and rel_k and rel_k not in _NOT_ALONE_GATES:
            return [{"step": "sync", "key": "probe", "label": f"{repo_k}/{rel_k} alone (the check that failed)",
                     "probe_gate": (repo_k, rel_k)}, *units]
        return units
    return sorted(units, key=lambda u: u["key"] != sig)  # stable: everything else keeps its order


def _main_pair_saved(secs: dict, main_pair_wall_secs: float | None) -> float:
    if (
        isinstance(main_pair_wall_secs, (int, float))
        and not isinstance(main_pair_wall_secs, bool)
        and "main:desktop" in secs
        and "main:mobile" in secs
    ):
        return max(0.0, float(secs["main:desktop"]) + float(secs["main:mobile"]) - float(main_pair_wall_secs))
    return 0.0


def _step_minutes(secs: dict, main_pair_wall_secs: float | None = None) -> str:
    by: dict[str, float] = {}
    for key, v in secs.items():
        by[key.split(":")[0]] = by.get(key.split(":")[0], 0.0) + float(v)
    saved = _main_pair_saved(secs, main_pair_wall_secs)
    if saved > 0 and "main" in by:
        by["main"] = max(0.0, by["main"] - saved)
    return ", ".join(f"{step} {by[step] / 60:.1f}" for step in LEAD_STEPS if step in by)


def lead(cwd: Path = ISABI_ROOT, *, holder: str = "", version: str = "", max_changes: int | None = None,
         from_step: str = "", retries: int = 1, quiet: bool = False, flush_window: bool = False,
         full_gates: bool = False, scoped_first: bool | None = None) -> tuple[str, str]:
    """Lead one batch from start to finish. Returns (state, message):
    SHIPPED  the batch is live, on both mains, its entries are marked and the lock is free
    NOTHING  no change to release (nothing waiting, or everything was left out or is live already)
    BUSY     another session holds the release lock
    BATTERY  this PC runs on battery: no batch was taken, or the batch went back to the line after waiting
             BATTERY_HOLD_MAX_MIN for AC (nothing failed, nobody left out; the lock is free)
    FAILED   a step failed; the lock is still held by this worktree: fix or drop, then lead again (or abort)"""
    result: dict = {}
    pid_file: Path | None = None
    reservation = None
    try:
        reservation = _reservation(cwd)
        pid_file = _lead_claim(cwd)
        state, msg = _lead(cwd, holder=holder, version=version, max_changes=max_changes, from_step=from_step,
                           retries=max(0, retries), quiet=quiet, result=result, flush_window=flush_window,
                           full_gates=full_gates, scoped_first=scoped_first, reservation=reservation)
    except RL.LockError as exc:
        result.update({"state": "ERROR", "message": str(exc)})
        raise
    finally:
        if reservation:
            reservation.close(rebuilding=bool(result.get("main_moved")))
        if pid_file is not None:
            try:
                pid_file.unlink()
            except OSError:
                pass
        out = os.environ.get(LEAD_RESULT_ENV, "").strip()
        if out:
            try:
                Path(out).write_text(json.dumps(result, ensure_ascii=False) + "\n", encoding="utf-8")
            except OSError:
                pass
    return state, msg


def _lead_claim(cwd: Path) -> Path:
    """One lead per worktree: a second one (the same command run again after a foreground time limit, or a lead beside
    a drive) would run sync_app.py, the commit and the deploy twice in the same tree. Returns the file to remove."""
    p = RL.git_dir(cwd) / LEAD_PID_FILE
    for _ in range(2):
        try:
            with open(p, "x", encoding="utf-8") as fh:
                fh.write(json.dumps({"pid": os.getpid(), "host": socket.gethostname(), "at": RL._iso(RL._now())}) + "\n")
            return p
        except FileExistsError:
            try:
                cur = json.loads(p.read_text(encoding="utf-8"))
                pid = int(cur.get("pid") or 0)
            except (OSError, ValueError, TypeError, AttributeError):
                cur, pid = {}, 0
            if cur.get("host") == socket.gethostname() and pid != os.getpid() and _pid_alive(pid):
                raise BatchError(f"lead is already running in this worktree (process {pid}, since {cur.get('at', '?')}): let it "
                                 "finish; its output and the logs in the git dir say where it is.") from None
            try:
                p.unlink()  # left by a lead that was killed
            except OSError:
                pass
    raise BatchError(f"could not write {p}")


def _publication_stop(batch, reason):
    import release_continuity as continuity

    if len(batch["entries"]) == 1 and _supervised(batch["entries"][0]):
        continuity.publication_stopped(batch["entries"][0], reason)


def _publication_failure(cwd, app, batch, st, key, rc):
    """Reconcile a returned failure under the original lock. Never replay an interrupted command."""
    reason = "deploy_uncertain" if key == "deploy" else "push_uncertain"
    reading = key != "deploy" and rc > 0
    try:
        current, fresh = _leading(cwd)
        reading = False
        if (current["lockId"] != batch["lockId"] or fresh.get("lockId") != batch["lockId"]
                or rc < 0 or RL.minutes_left(fresh) <= 0):
            raise BatchError("Cannot establish publication outcome.")
        if key == "deploy":
            if fresh.get("deployed") != []:
                raise BatchError("Deployment may already have been claimed.")
            # deploy_cloudflare must claim this lock before upload. A normal exit
            # without that claim is the only safe case to clear the launch fence.
            st.pop("deployStarted")
            reason = "deploy_failed"
        else:
            kind = key.split(":")[1]
            repo = app if kind == "app" else cwd
            reading = True
            _fetch_main(repo)
            remote = _main_shas(cwd, app)[kind]
            reading = False
            if remote == _head(repo):
                # Even if the transport lost the response, the exact head arrived.
                # The normal success path clears pendingPush with the done marker.
                return 0
            if remote != batch["base"][kind]:
                raise BatchError("Remote main moved during push.")
            st.pop("pendingPush")
            reason = "push_failed"
        # The existing driver resumes once. Keep the bound across driver restarts.
        retried = st.setdefault("publicationRetries", [])
        if key not in retried:
            retried.append(key)
            _write_json_atomic(RL.git_dir(cwd) / LEAD_FILE, st)
            return rc
        _write_json_atomic(RL.git_dir(cwd) / LEAD_FILE, st)
    except (RL.LockError, OSError, ValueError, KeyError, RuntimeError):
        if reading:
            # A positive exit confirms the command returned. Preserve the fence and
            # allow one more read on the next lead, never a blind repeat of a write.
            st["readBackPush"] = key
            _write_json_atomic(RL.git_dir(cwd) / LEAD_FILE, st)
            return rc
    _publication_stop(batch, reason)
    return rc


def _read_back_push(cwd, app, batch, st, lock):
    """Resolve a returned push once under the lead claim. A crash without an exit stays fenced."""
    key = st["readBackPush"]
    try:
        expected = "push:site" if "push:app" in st["done"] else "push:app"
        if (key != expected or key != st.get("pendingPush") or "deploy" not in st["done"]
                or key in st["done"] or RL.minutes_left(lock) <= 0):
            raise BatchError("Unexpected push journal.")
        kind = key.split(":")[1]
        repo = app if kind == "app" else cwd
        _fetch_main(repo)
        remote = _main_shas(cwd, app)[kind]
        resolved = {k: v for k, v in st.items() if k not in ("pendingPush", "readBackPush")}
        if remote == _head(repo):
            resolved["done"] = [*st["done"], key]
        elif remote == batch["base"][kind] and key not in st.get("publicationRetries", []):
            resolved["publicationRetries"] = [*st.get("publicationRetries", []), key]
        else:
            raise BatchError("Push refused twice or main moved.")
        _check_supervised_batch(cwd, app, batch, journal=resolved, lock=lock)
        if _local_json(cwd, LEAD_FILE) != st:
            raise BatchError("Push journal changed.")
        _write_json_atomic(RL.git_dir(cwd) / LEAD_FILE, resolved)
        st.clear()
        st.update(resolved)
    except (RL.LockError, OSError, ValueError, KeyError, RuntimeError):
        _publication_stop(batch, "push_uncertain")
        raise BatchError("Push still uncertain. Reconcile both mains with the live version.") from None


def _check_supervised_batch(cwd: Path, app: Path, batch: dict, *, capture=False, journal=None, lock=None) -> None:
    """A solo group can still share commits. Require exactly one approved entry and the full preflight trees.
    Only sync's generated site commit and this driver's own acknowledged pushes can advance those heads."""
    import release_continuity as continuity

    entries = batch["entries"]
    if len(entries) != 1 or not _supervised(entries[0]):
        raise BatchError("A supervised request must ship alone. Review the combined candidate first.")
    entry = entries[0]
    st = journal or {}
    done_steps = st.get("done", [])
    deployed = "deploy" in done_steps
    # The lock records a claim *before* upload. Only the same driver's successful deploy plus that claim
    # authorizes completion after expiry. Never infer a pass from a claim or retry an unacknowledged push.
    if st.get("pendingPush") or (deployed and (
            not st.get("deployStarted") or st.get("lockId") != batch["lockId"]
            or (lock or {}).get("lockId") != batch["lockId"]
            or (RL.last_deploy(lock) or {}).get("sha") != st.get("siteAfterCommit")
            or st.get("deployedRequest") != entry.get("request")
            or [step for step in done_steps if step in ("commit", "deploy", "push:app", "push:site")] not in (
                ["commit", "deploy"], ["commit", "deploy", "push:app"], ["commit", "deploy", "push:app", "push:site"]))):
        _publication_stop(batch, "push_uncertain" if st.get("pendingPush") else "deploy_uncertain")
        raise BatchError("Unconfirmed supervised publication. Reconcile the lock, live release and pushes.")
    token = (entry.get("request") or {}).get("token")
    matches = [e for e in read_line(cwd) if e["id"] == entry["id"] or (e.get("request") or {}).get("token") == token]
    current = matches[0] if len(matches) == 1 and matches[0]["id"] == entry["id"] else None
    if (not current or current.get("state") != "waiting" or _held(current)
            or (current.get("batch") or {}).get("lockId") != batch["lockId"]
            or any(current.get(k) != entry.get(k) for k in ("request", "app", "site", "ticket", "solo", "gates", "change"))):
        raise BatchError("Supervised queue entry changed or expired. Reconcile the release before continuing.")
    main = batch.get("base")
    if not isinstance(main, dict) or not _pass_env_clean(app):
        raise BatchError("Supervised batch base or verification environment changed.")
    expected = dict(main)
    for kind, repo in (("app", app), ("site", cwd)):
        _fetch_main(repo)
        if "push:" + kind in done_steps:
            expected[kind] = _head(repo)
    mains = _main_shas(cwd, app)
    if not _has_ticket(current, deployed=deployed) or mains != expected:
        continuity.check_publication(current, deployed=deployed, mains=None if deployed else mains,
                                     record_hold=not deployed)
        raise BatchError("Supervised ticket or mains changed. Reconcile the original request.")
    heads = {"site": _head(cwd), "app": _head(app)}
    if "commit" not in done_steps:
        if _trees_key(cwd, app)[0] != current["ticket"]["key"]:
            continuity.publication_stopped(current, "trees")
            raise BatchError("Supervised batch differs from its full preflight trees.")
        if capture:
            batch["reviewedHeads"] = heads
    elif (st.get("heads") != batch.get("reviewedHeads") or st.get("entries") != [entry["id"]]
          or any(_out(["status", "--porcelain", "--untracked-files=normal"], repo) for repo in (app, cwd))):
        raise BatchError("The supervised bundle or driver journal changed. Reconcile before publication.")
    approved = dict(batch.get("reviewedHeads") or {})
    if "commit" in done_steps:
        approved["site"] = st.get("siteAfterCommit")
        parent = batch["reviewedHeads"]["site"]
        if approved["site"] != parent and (
                _out(["rev-list", "--parents", "-1", "HEAD"], cwd).split() != [approved["site"], parent]
                or _out(["diff", "--name-only", "--no-renames", parent, "HEAD", "--", ".",
                         f":(exclude){SITE_GENERATED_DIR}/", f":(exclude){SITE_GENERATED_FILE}"], cwd)):
            raise BatchError("Only the sync bundle may change after the reviewed trees were checked.")
    continuity.check_publication(current, deployed=deployed, mains=None if deployed else mains,
                                 record_hold=not deployed, remaining_ms=DEPLOY_REVIEW_MS)
    if heads != approved or main != current["request"]["review"]["main"]:
        raise BatchError("Supervised heads or mains changed. Nothing further is authorized.")


def _lead(cwd: Path, *, holder: str, version: str, max_changes: int | None, from_step: str, retries: int, quiet: bool,
          result: dict, flush_window: bool = False, full_gates: bool = False,
          scoped_first: bool | None = None, reservation=None) -> tuple[str, str]:
    def say(text: str) -> None:
        if not quiet:
            print(text, flush=True)

    def end(state: str, msg: str, **more) -> tuple[str, str]:
        result.update({"state": state, "message": msg, **more})
        return state, msg

    if from_step and from_step not in LEAD_FROM:
        raise BatchError(f"--from must be one of: {', '.join(LEAD_FROM)}")
    app = app_root(cwd)
    if not _local_json(cwd, BATCH_FILE):
        if from_step:
            # The steps before --from were "done by hand": impossible on a batch that does not exist yet.
            raise BatchError("--from is for a batch this worktree already leads (its earlier steps were done by hand); it "
                             "leads none. Run lead without --from: it takes a batch and runs every step.")
        if not holder.strip():
            raise BatchError("this worktree leads no batch: --holder is needed to take one (who is releasing)")
        if _on_battery():
            return end("BATTERY", "this PC runs on battery: no batch was taken (browser suites time out on battery). Lead "
                                  "again on AC; the line waits for this PC or another one "
                                  f"({BATTERY_HOLD_ENV}=off takes one anyway).")
        try:
            eff_sf_take = False if full_gates else scoped_first
            batch = take(cwd, holder=holder, version=version, max_changes=max_changes, quiet=quiet,
                         flush_window=flush_window, scoped_first=eff_sf_take)
        except BatchError:
            raise
        except RL.LockError as exc:
            # BUSY only when another session really holds the lock now (drive then waits for it). Anything else
            # (an expired lock whose deploy is not on main, a lock that cannot be written) needs someone to look.
            try:
                now_sha, now_lock = RL.read_remote_lock(cwd)
            except RL.LockError:
                raise exc from None
            if now_sha and not RL.held_by_me(now_lock, cwd) and not RL.is_expired(now_lock, 0):
                return end("BUSY", str(exc).splitlines()[0])
            raise
        if not batch["entries"]:
            if batch.get("preLockRace"):
                # Let drive read the controls and running checks again on its usual clock.
                return end("BUSY", "A check is in progress or release controls changed. The lock is free. Retry from the line.",
                           left_out=batch.get("left_out") or [])
            return end("NOTHING", "no change to release; the release lock is free.", left_out=batch.get("left_out") or [])
    batch, lock = _leading(cwd)
    if _trees_off(batch):
        return end("FAILED", f"{_trees_off(batch)}, so the trees here are not the batch on record and nothing is run on them. "
                             "Run drive --auto-drop again (it gives the batch back to the line), or: "
                             "python build/release_batch.py abort.")
    shell = batch.get("shell") or ""
    name = f"v{shell}" if shell else "(no shell change)"
    ids = [e["id"] for e in batch["entries"]]
    heads = {"app": _head(app), "site": _head(cwd)}
    eff_scope = batch.get("scope") if isinstance(batch.get("scope"), dict) else {"tier": "full"}
    try:
        lead_debt = _sweep_debt_status(read_line(cwd))
    except Exception:  # noqa: BLE001
        lead_debt = {"forceFull": False, "reason": ""}
    full_flag = bool(
        full_gates
        or lead_debt.get("forceFull")
        or not RS.fast_track_enabled()
        or (os.environ.get(FULL_GATES_ENV) or "").strip().lower() in ("1", "true", "yes", "on")
    )
    if full_flag:
        why_full = (
            str(lead_debt.get("reason") or "post-sweep safety freeze")
            if lead_debt.get("forceFull")
            else "--full-gates / ISABI_FULL_GATES requested"
            if (full_gates or (os.environ.get(FULL_GATES_ENV) or "").strip().lower() in ("1", "true", "yes", "on"))
            else f"{RS.FAST_TRACK_ENV}=off"
        )
        eff_scope = {"tier": "full", "reason": why_full,
                     "changedApp": [], "changedSite": [], "gates": [], "scopeHash": "",
                     "forcedFull": True,
                     **_keep_footprint(batch.get("scope"))}
        if batch.get("scope") != eff_scope:
            batch["scope"] = eff_scope
            _write_local_json(cwd, BATCH_FILE, batch)
    units = _lead_units(cwd, app, batch, scope=eff_scope, force_full=full_flag)
    lead_tier_plan = (
        _compute_tier_plan(cwd, batch, eff_scope, force_full=full_flag)
        if RS.tiers_mode() != "off"
        else None
    )
    if (batch.get("probe") or {}).get("peeled"):
        units = _probe_first(units, batch["probe"])

    # What an earlier run of lead already did for this very batch. Anything else (another lock, a drop, a commit made
    # by hand on the batch branch) starts again from the gates: a pass says nothing about a batch that changed.
    st = _local_json(cwd, LEAD_FILE)
    supervised = bool(batch.get("reviewedHeads")) or any(_supervised(e) for e in batch["entries"])
    finishing = False
    if supervised:
        prior = st if st.get("lockId") == batch["lockId"] else {}
        finishing = "deploy" in prior.get("done", [])
        if (from_step or prior.get("byHand") or prior.get("caughtUp")
                or ((prior.get("deployStarted") or RL.last_deploy(lock)) and not finishing)):
            if not finishing and (prior.get("deployStarted") or RL.last_deploy(lock)):
                _publication_stop(batch, "deploy_uncertain")
            raise BatchError("Supervised publication cannot skip checks or repeat an uncertain deploy. Reconcile first.")
        if prior.get("readBackPush"):
            _read_back_push(cwd, app, batch, prior, lock)
        _check_supervised_batch(cwd, app, batch, journal=prior, lock=lock)
        if finishing:
            units = [u for u in units if u["key"] in ("push:app", "push:site", "done")]
    enforce = bool(reservation and reservation.enforced)
    if reservation:
        if enforce and not finishing and (from_step == "push" or RL.last_deploy(lock)
                        or (st.get("lockId") == batch["lockId"] and (st.get("deployStarted") or "deploy" in st.get("done", [])))):
            raise BatchError("Publication may already have started. Reconcile live, the lock and both mains before resuming.")
        # Only the executing child with the existing production lock can adopt.
        # The reservation never substitutes for _leading, pass keys or deploy checks.
        reservation.adopt(batch)
    same = st.get("lockId") == batch["lockId"] and st.get("entries") == ids and (st.get("heads") or {}).get("app") == heads["app"]
    if same and "commit" in (st.get("done") or []):
        same = st.get("siteAfterCommit") == heads["site"]
    elif same:
        same = (st.get("heads") or {}).get("site") == heads["site"]
    if not same:
        if finishing:
            raise BatchError("Supervised journal changed. Reconcile the published release.")
        if st.get("lockId") == batch["lockId"] and st.get("done"):
            say("[lead] the batch changed since the last run here (a drop, or a commit on the batch branch): every step runs again.")
        # A deploy command started under this same lock may have written before it failed (seeds and the schema come
        # before its claim in the lock): that stays known through a drop, for drive (lost lock, _give_back_moved).
        kept = ({"deployStarted": st["deployStarted"]}
                if st.get("lockId") == batch["lockId"] and st.get("deployStarted") else {})
        st = {"lockId": batch["lockId"], "entries": ids, "heads": heads, "done": [], "secs": {},
              "syncTiers": {}, "gateSecsTop": {}, "startedAt": RL._iso(RL._now()), **kept}
    if from_step:
        first = LEAD_STEPS.index(from_step)
        prev_done = set(st.get("done") or [])
        st["done"] = [u["key"] for u in units if LEAD_STEPS.index(u["step"]) < first]
        st["byHand"] = from_step
        secs_map = st.setdefault("secs", {})
        for u in units:
            if LEAD_STEPS.index(u["step"]) >= first:
                secs_map.pop(u["key"], None)
        if first <= LEAD_STEPS.index("main"):
            st.pop("mainPairWallSecs", None)
            st.pop("pairSlotQueuedSecs", None)
        if first <= LEAD_STEPS.index("sync") or "sync" not in prev_done:
            st["syncTiers"] = {}
            st["gateSecsTop"] = {}
            st.pop("syncGateQueuedSecs", None)
            st.pop("slotHolderQueuedSecs", None)
            secs_map.pop("sync", None)
            if first > LEAD_STEPS.index("sync"):   # the sync that ships was run by hand: an earlier one's counts are not its
                st.pop("passReuse", None)
        step_q_map = st.setdefault("stepQueuedSecs", {})
        for u in units:
            if LEAD_STEPS.index(u["step"]) >= first:
                step_q_map.pop(u["key"], None)
        if first > LEAD_STEPS.index("commit"):
            st["siteAfterCommit"] = heads["site"]
    # Passes kept by content (see "entry tickets"): a step that already passed on exactly these two trees, here or in
    # a preflight, is not run again. sync_app.py still runs, because it also builds app/: only its gates are left out.
    tkey, trees = ("", {})
    pass_note = ""
    if _passes_on() and "commit" not in st["done"]:
        if not _pass_env_clean(app):
            pass_note = ("this shell tells sync_app.py to skip checks or to read another isabi-app (ISABI_SKIP_RELEASE_GATES, "
                         "ISABI_SKIP_I18N_AUDIT, ISABI_APP_SRC)")
        else:
            tkey, trees = _trees_key(cwd, app)
            if not tkey:
                pass_note = "a tree here holds changes, or files git does not know"
        if pass_note:
            say(f"[lead] note: {pass_note}: no step is taken as passed already, and none is kept as a pass")
    if tkey and not from_step and not (batch.get("probe") or {}).get("peeled"):
        if enforce:
            reservation.check()
        have = _load_passes(tkey)
        reused: list[str] = []
        for u in units:
            pass_key = u.get("pass_key") or u["key"]
            if u.get("probe_gate") or u["key"] in st["done"] or pass_key not in have:
                continue
            if u["step"] in ("gates", "main"):
                st["done"].append(u["key"])
                st["secs"][u["key"]] = 0.0
                reused.append(u["key"])
            elif u["key"] == "sync" and _sync_takes_gates_passed(cwd):
                # --gates-passed, not --skip-release-gates: the two gates on the bundle this run writes still run.
                scope_lbl = "scoped" if pass_key != "sync" else "every"
                u["argv"] = [sys.executable, "build/sync_app.py", "--gates-passed",
                             f"{scope_lbl} gate passed on these same trees at {have[pass_key].get('at')}"]
                u["label"] = "python build/sync_app.py (copy and the gates on the bundle: its other gates passed on these same trees)"
                u["gates_reused"] = True
                reused.append("sync")
        if reused:
            st["reused"] = sorted(set(list(st.get("reused") or []) + reused))
            say(f"[lead] already passed on these same trees, not run again: {', '.join(reused)}")
    # Phase 5: this run checks only its tier (the same test as _lead_units). Kept for this batch, never cleared by a
    # rerun of it, so done() owes the post-deploy sweep whatever it works out later.
    if _tier_narrows(lead_tier_plan, eff_scope, batch, cwd):
        st["tierNarrowed"] = str((lead_tier_plan or {}).get("releaseTier") or "narrow")
    _write_local_json(cwd, LEAD_FILE, st)

    logs = RL.git_dir(cwd) / LEAD_LOG_DIR
    logs.mkdir(exist_ok=True)
    for old in [*logs.glob("*.log"), *logs.glob("sync-gate-passes-*.json")]:
        try:
            if time.time() - old.stat().st_mtime > DEAD_KEEP_DAYS * 86400:
                old.unlink()
        except OSError:
            pass
    tag = (shell or batch["lockId"][:8]).replace(".", "_")
    env = _lead_env(str(batch.get("holder") or holder or ""))
    if supervised:
        env.pop(RL.TOOLS_DEPLOY_ENV, None)
    if batch.get("minShellKept"):   # the batch kept MIN_SYNC_SHELL_VER uncounted: sync_app.py notes it, never stops on it
        env[MIN_SHELL_KEPT_ENV] = str(batch["minShellKept"])
    say(f"[lead] batch {name}: {len(ids)} change{'s' if len(ids) != 1 else ''}, {len(units)} steps"
        + (f" ({len(st['done'])} done earlier)" if st["done"] else "") + f"; logs in {logs}")
    if eff_scope.get("tier") == "scoped" and _sync_takes_scoped_fast_track(cwd):
        ml_note = " (micro-lane)" if batch.get("microLane") else ""
        say(f"[lead] scope: scoped fast-track ({eff_scope.get('reason')}){ml_note}")
    if lead_tier_plan is not None:
        lt_sel = len(lead_tier_plan.get("selectedGates") or ())
        lt_tot = lt_sel + len(lead_tier_plan.get("skippedGates") or ())
        lt_suites = ", ".join(lead_tier_plan.get("mainSuites") or ()) or "none"
        say(f"[lead] tier ({lead_tier_plan.get('mode', 'shadow')}): {lead_tier_plan.get('displayName')} ({lt_sel}/{lt_tot} gates; main: {lt_suites})")
    if batch.get("levelWhy"):
        say(f"[lead] version level: {batch['levelWhy']}")

    bat_reruns: dict[str, int] = {}   # browser steps run again, uncounted, after they failed on battery

    def give_back(u: dict) -> tuple[str, str]:
        """On battery for BATTERY_HOLD_MAX_MIN before a browser step: the batch goes back to the line whole. Every
        browser step comes before the commit, so nothing of it is live; what passed is kept by content (_keep_pass)."""
        _log_event("battery", batch, step=u["step"], key=u["key"], ids=ids, note=f"on battery {BATTERY_HOLD_MAX_MIN} min")
        abort(cwd, quiet=True)
        _write_local_json(cwd, LEAD_FILE, None)
        return end("BATTERY", (f"batch {name}: this PC ran on battery for {BATTERY_HOLD_MAX_MIN} min before {u['label']}, "
                               f"so the batch went back to the line ({', '.join(ids)} keep their places; nobody was left "
                               "out) and the release lock is free. Lead again on AC: steps that passed on the same trees "
                               "are not run again."),
                   # No `step` / `key`: a drive from before the hold reads a step as a failure to judge (_auto_recover)
                   # and would look for a batch that is gone; without them it reports the message and stops.
                   heldBefore=u["key"], version=shell, entries=ids)

    def battery_rerun(u: dict, failed_logs: list[Path], note: str) -> bool:
        """A browser step failed while this PC was on battery: not counted, run again on AC (the top of the loop waits
        for it), BATTERY_RERUNS_PER_STEP times at most. False = the limit is reached: it counts like any failure."""
        n = bat_reruns.get(u["key"], 0) + 1
        if n > BATTERY_RERUNS_PER_STEP:
            return False
        bat_reruns[u["key"]] = n
        for lg in failed_logs:
            try:
                lg.replace(lg.with_name(lg.stem + f".battery{n}.log"))
            except OSError:
                pass
        say(f"[lead] {u['label']}: {note} while this PC was on battery: not counted; it runs again on AC "
            f"({n} of {BATTERY_RERUNS_PER_STEP})")
        _log_event("battery_rerun", batch, step=u["step"], key=u["key"], ids=ids, note=note)
        return True

    # What main_moved found for the push about to run, when isabi main is ahead by release tools only: "push" = the
    # merge commit to push instead of HEAD. Cleared at every call.
    carry: dict = {}
    # The lock says what this leader carries (take wrote it). A run with either switch off carries nothing: say so in
    # the lock, or the push guard would keep letting through tools this run then stops on.
    if isinstance(lock.get("carry"), dict) and not (RL.tools_carry_on() and _catch_up_on()):
        try:
            RL.renew(cwd, quiet=True, extra={"carry": None})
        except RL.LockError as exc:
            say(f"[lead] note: the lock still says this batch carries release tools ({str(exc).splitlines()[0][:160]})")
    elif (
        isinstance(lock.get("carry"), dict)
        and "appBase" in lock["carry"]
        and sum(1 for c in st.get("caughtUp") or [] if c.get("repo") == _CATCH_UP_REPO["app"]) >= CATCH_UP_MAX_PER_BATCH
    ):
        try:
            lock = RL.renew(cwd, quiet=True, extra={"carry": _without_app_carry(lock.get("carry"))})
        except RL.LockError as exc:
            say(f"[lead] note: the lock still says this batch carries isabi-app checks ({str(exc).splitlines()[0][:160]})")

    def main_moved(key: str, lock: dict) -> tuple[str, str, str]:
        """Before the deploy and before each push: does the batch hold the main it deploys over or pushes to (see
        "a main that moved while the batch was being led")? ("go", "", "") = run the step; ("stop", why, what to do)
        = the step is not started; ("skip", why, "") = the step has nothing left to do (isabi main holds the batch)."""
        carry.clear()
        if supervised or not _catch_up_on():
            return "go", "", ""
        deployed = bool(RL.last_deploy(lock))   # written by the deploy command right before its upload
        # isabi first: it can only stop the batch, and a batch about to stop is not merged into.
        for kind in (("site", "app") if key == "deploy" else (key.partition(":")[2],)):
            repo, label = (app if kind == "app" else cwd), _CATCH_UP_REPO[kind]
            merges = sum(1 for c in st.get("caughtUp") or [] if c.get("repo") == label)
            verdict, why, info = _catch_up(repo, kind, f"batch {name}", may_merge=merges < CATCH_UP_MAX_PER_BATCH)
            if verdict == "unknown":
                if enforce:
                    raise BatchError("Cannot validate main under the release reservation. Check the remote before resuming.")
                say(f"[lead] note: {why}: {label} main is not compared with the batch before this step")
            elif verdict == "onmain":
                # isabi only: the batch's commit is part of main already (an earlier run of this lead pushed it inside
                # a merge with release tools). Nothing to push; before a deploy there is nothing to decide here.
                if key == "push:site":
                    return "skip", f"isabi main ({info['tip'][:7]}) already holds this batch's commit", ""
                # At the deploy the deploy command would refuse (main is ahead of the worktree through a merge), after
                # its seed and schema steps. With a deploy recorded this batch is live and on main: only `done` is
                # left. With none recorded, main moved under a batch that is not live: it goes back to the line.
                own_commit = _head(repo) != str((batch.get("base") or {}).get("site") or "")
                if deployed and own_commit:
                    # Only this lead's push, after a deploy that passed, puts the batch's own commit on main.
                    return "stop", (f"isabi main ({info['tip'][:7]}) already holds this batch's commit, pushed inside a merge "
                                    "with release tools: the deploy is not run again from here"), (
                        "This batch is live and on main: python build/release_batch.py lead --from push (it finishes "
                        "with done). To deploy main as it is now, check out origin/main in a clean isabi worktree.")
                if deployed:
                    # The batch made no commit of its own in isabi, so its commit being on main says nothing about
                    # the deploy: a deploy is recorded before its upload, and this one may have failed after it.
                    return "stop", (f"isabi main ({info['tip'][:7]}) moved while a deploy of this batch was recorded, and the "
                                    "batch has no commit of its own in isabi to tell whether that deploy went out"), (
                        "Check what is live first (python build/release_lock.py status). Live as the batch: python "
                        "build/release_batch.py lead --from push. Not live: deploy origin/main from a clean isabi "
                        "worktree (python build/deploy_cloudflare.py --pages-only), then lead --from push.")
                return "stop", f"{why}; isabi main is never merged into a batch being led", (
                    "No deploy of this batch is recorded, so its bundle is not live. Give the batch back to the line "
                    "(python build/release_batch.py abort) and lead again: the next batch is built on main as it is now, "
                    "and its checks run on that.")
            elif verdict == "ahead":
                # isabi only: main gained commits of release tools (build/) and nothing else, none of them a file the
                # batch changed. The worktree is not moved (see "release tools pushed to isabi main while a batch is
                # led"): the deploy goes out from the batch's own commit, the push sends one merge commit.
                tools = (f"{label} main gained {len(info['commits'])} commit{'s' if len(info['commits']) != 1 else ''} of "
                         f"release tools while this batch was led ({', '.join(c[:7] for c in info['commits'][:4])}"
                         f"{', ...' if len(info['commits']) > 4 else ''}: "   # noqa: PLR2004
                         f"{', '.join(info['paths'][:4])}{', ...' if len(info['paths']) > 4 else ''})")   # noqa: PLR2004
                if key == "deploy":
                    say(f"[lead] {tools}: nothing that ships is on main only, so the batch deploys from its own commit "
                        "and merges them at its push")
                    continue
                if info.get("headOnMain"):
                    # The batch made no commit of its own in isabi: main already holds the commit it stands on, and
                    # the tools on top of it are main's own. Nothing to merge, nothing to push.
                    return "skip", f"isabi main ({info['tip'][:7]}) already holds this batch's commit", ""
                sha, why_not = _catch_up_commit(repo, info["plan"], f"batch {name}")
                if not sha:
                    todo = ((f"This batch is live and not on main: do not abort it. Merge {RL.REMOTE}/main into the batch "
                             f"branch in {repo} by hand (only files under build/ differ), then: python build/release_batch.py "
                             "lead --from push.") if deployed else
                            "Give the batch back to the line (python build/release_batch.py abort) and lead again.")
                    return "stop", f"{tools}, and the merge commit for them could not be made: {why_not}", todo
                # First the record of this run, then the push: lead again finds the batch's commit on main (onmain).
                st.setdefault("caughtUp", []).append({"repo": label, "from": info["plan"]["head"], "to": sha, "tip": info["tip"],
                                                      "commits": info["commits"], "paths": info["paths"], "before": key,
                                                      "pushOnly": True, "at": RL._iso(RL._now())})
                _write_local_json(cwd, LEAD_FILE, st)
                carry["push"] = sha
                _log_event("caught_up", batch, step=unit["step"], key=key, ids=ids, note=tools[:400])
                say(f"[lead] {tools}: pushing {sha[:7]}, the batch as it was deployed plus those files; the worktree "
                    "stays on the deployed commit")
            elif verdict == "merged":
                # First the record of this run: it names the commit the batch stands on, and lead again must find it.
                st.setdefault("caughtUp", []).append({**info, "before": key, "at": RL._iso(RL._now())})
                st["heads"] = {**(st.get("heads") or {}), "app": info["to"]}
                _write_local_json(cwd, LEAD_FILE, st)
                if RL.tools_carry_on() and _catch_up_on() and isinstance(lock.get("carry"), dict) and "appBase" in lock["carry"]:
                    app_merges = sum(1 for c in st.get("caughtUp") or [] if c.get("repo") == label)
                    base_carry = _without_app_carry(lock.get("carry"))
                    if app_merges >= CATCH_UP_MAX_PER_BATCH:
                        next_carry = base_carry
                    else:
                        af = _app_carry_fields(app, info["tip"], head_rev=info["to"])
                        next_carry = ({**(base_carry or {"v": RL.TOOLS_CARRY_V}), **af} if af else base_carry)
                    try:
                        renewed_lock = RL.renew(cwd, quiet=True, extra={"carry": next_carry})
                        if isinstance(renewed_lock, dict):
                            lock.update(renewed_lock)
                    except RL.LockError:
                        pass
                what = (f"{label} main gained {len(info['commits'])} commit{'s' if len(info['commits']) != 1 else ''} of "
                        f"checks while this batch was led ({', '.join(c[:7] for c in info['commits'][:4])}"
                        f"{', ...' if len(info['commits']) > 4 else ''}: "   # noqa: PLR2004
                        f"{', '.join(info['paths'][:4])}{', ...' if len(info['paths']) > 4 else ''})")   # noqa: PLR2004
                _log_event("caught_up", batch, step=unit["step"], key=key, ids=ids, note=what[:400])
                say(f"[lead] {what}: merged into the batch as {info['to'][:7]}; nothing that ships changed, so no check runs again")
            elif verdict == "blocked":
                if key == "deploy" and deployed and kind == "app":
                    # A deploy of this batch is recorded in the lock: its bundle may be live, and deploying it again
                    # reads nothing of isabi-app main. The step runs as before; the isabi-app push then stops, with
                    # what to do. (An isabi that does not hold main is refused by the deploy command: stopped here.)
                    say(f"[lead] note: {why}; a deploy of this batch is already recorded, so the step runs as it is")
                    continue
                if deployed and kind == "app":
                    todo = (f"This batch is live and not on main: do not abort it. Merge {RL.REMOTE}/main into the batch "
                            f"branch in {repo} and run the checks that merge calls for, then: python build/release_batch.py "
                            "lead --from push. What main gained is then on main beside the batch, not in the live "
                            "bundle: it goes live with the next batch, like any change pushed to isabi-app main.")
                elif deployed:
                    todo = (f"This batch is live and not on main: do not abort it. Merge {RL.REMOTE}/main into the batch "
                            f"branch in {repo} and run the checks that merge calls for, then: python build/release_batch.py "
                            "lead --from deploy (the merged commit is deployed, then pushed).")
                else:
                    todo = ("No deploy of this batch is recorded, so its bundle is not live. Give the batch back to the "
                            "line (python build/release_batch.py abort) and lead again: the next batch is built on main "
                            "as it is now, and its checks run on that.")
                only = ("isabi main is never merged into a batch being led (it carries on only past commits that change "
                        "release tools under build/ alone)" if kind == "site" else
                        "a batch carries on only past commits that change checks alone")
                return "stop", f"{why}; {only}", todo
        return "go", "", ""

    idx = 0
    while idx < len(units):
        i = idx + 1
        unit = units[idx]
        key, label = unit["key"], unit["label"]
        if key in st["done"]:
            idx += 1
            continue
        batch, lock = _leading(cwd)  # still this batch's lock? (raises when it was lost or taken over)
        if supervised != (bool(batch.get("reviewedHeads")) or any(_supervised(e) for e in batch["entries"])):
            raise BatchError("Supervised batch identity changed under the driver.")
        if supervised:
            if len(batch["entries"]) != 1 or batch["lockId"] != st["lockId"] or batch["entries"][0]["id"] != ids[0]:
                raise BatchError("Supervised batch changed under the driver.")
            if "deploy" not in st["done"] and not _has_ticket(batch["entries"][0]):
                _check_supervised_batch(cwd, app, batch, journal=st, lock=lock)
                raise BatchError("Supervised review is no longer valid. Stop and reconcile.")
        if unit["step"] == "static" and ("commit" in st["done"] or RL.last_deploy(lock)):
            # A record written by a lead from before the static step, resumed after its commit or deploy: these checks
            # belong before the commit only. Run now, a failure would stop a batch that may be live, at a step that
            # neither drive nor the host runs again (they rerun deploy and push).
            idx += 1
            continue
        if key not in ("done", "push:app", "push:site") and RL.minutes_left(lock) < RL.DEFAULT_TTL_MIN - 10:
            RL.renew(cwd, quiet=True)
        if unit["step"] in POWER_STEPS and not RL.last_deploy(lock) and not _wait_for_ac(
                say, max_s=BATTERY_HOLD_MAX_MIN * 60, what=f"batch {name} ({label})", renew_cwd=cwd):
            return give_back(unit)
        if (
            key == "main:desktop"
            and not unit.get("probe_gate")
            and idx + 1 < len(units)
            and units[idx + 1]["key"] == "main:mobile"
            and units[idx + 1]["key"] not in st["done"]
            and not units[idx + 1].get("probe_gate")
            and _parallel_main_lanes(leader=True) >= 2
        ):
            u_d, u_m = unit, units[idx + 1]
            if reservation:
                reservation.stage("TESTING", "Desktop and mobile")
            log_d = logs / f"{tag}-{i:02d}-{re.sub(r'[^A-Za-z0-9]+', '-', u_d['key'])[:60].strip('-')}.log"
            log_m = logs / f"{tag}-{i + 1:02d}-{re.sub(r'[^A-Za-z0-9]+', '-', u_m['key'])[:60].strip('-')}.log"
            last_renew = [time.monotonic()]

            def _renew_pair_lock() -> None:
                if time.monotonic() - last_renew[0] >= LEAD_RENEW_S:
                    last_renew[0] = time.monotonic()
                    try:
                        RL.renew(cwd, quiet=True)
                    except RL.LockError as exc:
                        say(f"[lead] WARN: the release lock was not renewed: {str(exc).splitlines()[0]}")

            res_list, pair_wall_secs = _run_main_pair_lanes(
                [u_d, u_m], [log_d, log_m], env, cwd, app,
                retries=retries, label_prefix=f"batch {name}", tag_prefix="lead",
                say=say, renew_cb=_renew_pair_lock, rename_on_retry=True,
                validate=reservation.check if enforce else None,
            )
            if enforce:
                reservation.check()
            pair_slot_q = round(float(u_d.get("_pair_slot_queued_secs") or 0.0), 1)
            if pair_slot_q >= 1.0:
                st["pairSlotQueuedSecs"] = round(float(st.get("pairSlotQueuedSecs") or 0.0) + pair_slot_q, 1)
            asked = str((batch.get("probe") or {}).get("sig") or "")
            for res in res_list:
                if res["rc"] != 0:
                    continue
                ru, rsecs, rtries = res["unit"], res["secs"], res["tries"]
                rk, rlabel = ru["key"], ru["label"]
                r_pass_key = ru.get("pass_key") or rk
                st["done"].append(rk)
                st["secs"][rk] = rsecs
                rq = round(float(res.get("queued_secs") or 0.0), 1)
                if rq >= 1.0:
                    st.setdefault("stepQueuedSecs", {})[rk] = rq
                if rtries > 1:
                    fg_pass = _unit_failed_gate(ru)[0]
                    if fg_pass:
                        sf = st.setdefault("stepFlakyGates", [])
                        if fg_pass not in sf:
                            sf.append(fg_pass)
                if tkey and ru["step"] in PASS_STEPS and not ru.get("probe_gate") and not ru.get("gates_reused"):
                    if not _keep_pass(cwd, app, tkey, trees, r_pass_key, secs=rsecs, by=str(batch.get("holder") or holder or "")) and not pass_note:
                        pass_note = "said"
                        say(f"[lead] note: {rlabel} is not kept as a pass (the trees are not as they were when the batch started, "
                            "or a gate is set aside on this PC)")
                _write_local_json(cwd, LEAD_FILE, st)
                say(f"[lead] PASS {rlabel} ({rsecs:.0f}s{', on try ' + str(rtries) if rtries > 1 else ''})")
                if bool(asked) and rk == asked and (batch.get("probe") or {}).get("peeled"):
                    if rtries > 1:
                        batch["probe"]["confirmed"] = False
                    _probe_answered(cwd, batch, say)
            bad = next(
                (r for r in res_list if r["rc"] != 0 and not r["stopped_early"]),
                next((r for r in res_list if r["rc"] != 0), None),
            )
            failed_res = [r for r in res_list if r["rc"] != 0]
            if (failed_res and any(r.get("on_battery") for r in failed_res)
                    and all(r.get("on_battery") or r["stopped_early"] for r in failed_res)
                    and all(bat_reruns.get(r["unit"]["key"], 0) < BATTERY_RERUNS_PER_STEP for r in failed_res)):
                # The two lanes ran side by side: battery under one was battery under both. A suite that passed stays
                # passed (in st["done"] above); the loop comes back here and runs the rest again once on AC.
                for r in failed_res:
                    battery_rerun(r["unit"], [r["log"]], f"failed (exit {r['rc']})")
                _write_local_json(cwd, LEAD_FILE, st)
                continue
            if bad is not None:
                bu, blog, brc, bsecs = bad["unit"], bad["log"], bad["rc"], bad["secs"]
                bk, blabel = bu["key"], bu["label"]
                bnote = f"exit {brc}" + (" (over its time limit)" if brc == -9 else "")
                bno_start = brc == -2  # noqa: PLR2004
                st.get("secs", {}).pop(bk, None)
                tail = []
                if blog.is_file():
                    tail = [ln for ln in blog.read_text(encoding="utf-8", errors="replace").splitlines() if ln.strip()][-30:]
                say(f"[lead] FAIL {blabel} ({bnote}; {bsecs:.0f}s)" + (f"  log: {blog}" if tail else ""))
                for ln in tail:
                    say("   | " + ln[:230])
                bfg, bfg_retried, bfg_timed = _unit_failed_gate(bu, log=blog, tries=int(bad.get("tries") or 1))
                b_miss, b_miss_gate = (
                    RT.evaluate_shadow_miss(lead_tier_plan, failed_gate=bfg or bk, retry_passed=False)
                    if lead_tier_plan is not None
                    else (False, None)
                )
                fail_rec = {"key": bk, "note": bnote, "at": RL._iso(RL._now())}
                if bfg:
                    fail_rec["failedGate"] = bfg
                st.setdefault("failed", []).append(fail_rec)
                _write_local_json(cwd, LEAD_FILE, st)
                _log_event(
                    "failed", batch, step=bu["step"], key=bk, note=bnote, secs=round(bsecs, 1), ids=ids,
                    failedGate=bfg or None,
                    retried=(bfg_retried if bfg else None),
                    retryPassed=(False if bfg else None),
                    timedOut=(True if (bfg_timed or brc == -9) else None),
                    releaseTier=(lead_tier_plan["releaseTier"] if lead_tier_plan is not None else None),
                    tierMiss=(True if b_miss else None),
                    tierMissGate=(b_miss_gate or None),
                )
                if lead_tier_plan is not None:
                    RT.append_shadow_record(
                        lead_tier_plan, version=shell, lock_id=batch["lockId"], holder=str(batch.get("holder") or ""),
                        release_scope=str(eff_scope.get("tier") or "full"), failed_gate=bfg or bk,
                        retry_passed=False, timed_out=bool(bfg_timed or brc == -9), source="lead",
                    )
                left = RL.minutes_left(RL.read_remote_lock(cwd)[1])
                return end("FAILED", (f"batch {name} stopped at step {bu['step']}: {blabel} ({bnote}). The release lock is still "
                                      f"this worktree's ({left:.0f} min left). Fix it, or leave out the change that broke it "
                                      f'(python build/release_batch.py drop <entry> --reason "<gate>" --reset), then run lead again: '
                                      "it carries on from here. Giving up: python build/release_batch.py abort."),
                           step=bu["step"], key=bk, log=str(blog), version=shell, entries=ids,
                           culprit_id="", no_start=bno_start)
            st["mainPairWallSecs"] = pair_wall_secs
            _write_local_json(cwd, LEAD_FILE, st)
            idx += 2
            continue
        if reservation and key != "deploy":
            phase = "PUBLISHING" if unit["step"] in ("push", "done") else "TESTING"
            reservation.stage(phase, _check_stage(unit))
        t0 = time.monotonic()
        log = logs / f"{tag}-{i:02d}-{re.sub(r'[^A-Za-z0-9]+', '-', key)[:60].strip('-')}.log"
        ok, note, tries, no_start = True, "", 1, False
        asked = str((batch.get("probe") or {}).get("sig") or "")  # the check changes were set aside for (_peel)
        answers = bool(asked) and (key == asked or (key == "sync" and asked.startswith("sync")))
        moved = main_moved(key, lock) if key in ("deploy", "push:app", "push:site") else ("go", "", "")
        if moved[0] == "stop":
            ok, note = False, moved[1]
            try:
                log.write_text(f"not started: {moved[1]}\n{moved[2]}\n", encoding="utf-8")
            except OSError:
                pass
        elif moved[0] == "skip":
            note = moved[1]
            try:
                log.write_text(f"not run: {moved[1]}\n", encoding="utf-8")
            except OSError:
                pass
        elif unit.get("probe_gate"):
            repo_k, rel_k = unit["probe_gate"]
            with _PowerWatch() as pw:
                verdict, alone_log = _gate_alone(cwd, app, repo_k, rel_k, holder=str(batch.get("holder") or ""), tag=f"{tag}-{i:02d}")
            if enforce:
                reservation.check()
            if verdict in ("fail", "skip") and pw.seen and battery_rerun(unit, [alone_log] if alone_log else [], verdict):
                continue
            answers = verdict == "pass"
            shown = _log_tail(str(alone_log), 6000)
            if verdict == "fail":  # the line sync_app.py prints, so the failure reads the same wherever it is met
                ok, note = False, "exit 1"
                shown += f"\nERROR: release gate {repo_k}/{rel_k} failed (exit 1) in sync_app.py!\n"
            elif verdict != "pass":
                note = "it could not be run alone here; sync_app.py decides"
            try:
                log.write_text(f"$ {repo_k}/{rel_k} alone: {verdict}\n{shown}\n", encoding="utf-8", errors="replace")
            except OSError:
                pass
        elif key == "commit":
            if supervised:
                _check_supervised_batch(cwd, app, batch, journal=st)
            ok, note = _lead_commit(cwd, app, batch)
            if ok:
                st["siteAfterCommit"] = _head(cwd)
        elif key == "done":
            if supervised:
                _check_supervised_batch(cwd, app, batch, journal=st, lock=lock)
            done(cwd, quiet=quiet)
            if reservation:
                # --from push can mark deploy done by hand. A journal entry by
                # itself does not prove that the live parity gate passed.
                if reservation.publishing or (st.get("byHand") != "push" and "deploy" in st["done"]):
                    reservation.finish("VERIFIED", "Release verified")
                else:
                    reservation.finish("RECONCILING", "Confirm manual deployment")
        elif key == "deploy" and not _synced_shell(cwd, batch)[0]:
            ok, note = _synced_shell(cwd, batch)   # refused before the deploy command is started: nothing is uploaded
        else:
            try:
                if unit.get("gate"):
                    unit["cwd"], unit["argv"] = _gate_command(unit["gate"], cwd, app)
            except BatchError as exc:
                ok, note = False, str(exc)
            sync_tel: Path | None = None
            gate_passes_out: Path | None = None
            gates_offered = 0   # kept gate passes sync_app.py was told of for this run
            unit_env = env
            if key == "sync":
                sync_began, reuse_before = RL._now(), _sync_uncounted(cwd, st)
                sync_tel = logs / f"{tag}-{i:02d}-sync-telemetry.json"
                try:
                    sync_tel.unlink(missing_ok=True)
                except OSError:
                    pass
                unit_env = {**env, SYNC_TELEMETRY_ENV: str(sync_tel)}
                # The trees are read again here: a step since the start of this run may have written into them.
                if tkey and not unit.get("gates_reused") and _trees_key(cwd, app)[0] == tkey:
                    # Named after the trees, so a file left by a sync that was killed (a PC stop) is known to be
                    # theirs: it is taken in first. Gates kept for these trees are not run again, except where the
                    # leader asked for this very step (--from) or a failed check is being tried (changes set aside).
                    gate_passes_out = logs / f"sync-gate-passes-{tkey[:16]}.json"
                    if enforce:
                        gate_passes_out = logs / f"sync-gate-passes-{uuid.uuid4().hex}.json"
                    else:
                        _merge_gate_passes(cwd, app, tkey, trees, gate_passes_out, left_over=True)
                    unit_env = {**unit_env, GATE_PASSES_OUT_ENV: str(gate_passes_out)}
                    if not from_step and not (batch.get("probe") or {}).get("peeled"):
                        unit_env[GATE_PASSES_IN_ENV] = str(_gate_passes_path(tkey))
                        gates_offered = _kept_gate_count(tkey)
            if ok and key == "deploy":
                if enforce:
                    if not _catch_up_on():
                        for repo in (cwd, app):
                            _fetch_main(repo)
                        if _main_shas(cwd, app) != batch["base"]:
                            raise BatchError("Main changed before publication. Rebuild this batch.")
                    if shell and batch_version(cwd, app, asked=(batch.get("plan") or {}).get("asked", ""),
                                               level=batch.get("level") or "fix") != shell:
                        raise BatchError("Release version changed before publication. Rebuild this batch.")
                if supervised:
                    _check_supervised_batch(cwd, app, batch, journal=st)
                if reservation:
                    reservation.publish()
                # Written before the deploy command starts: from here on the bundle may be live, whether the step
                # then passes, fails after its upload, or is cut off with the PC (drive reads it when this batch's
                # lock is lost: such a record is never cleared as "before it deployed").
                if not supervised:
                    st["deployStarted"] = RL._iso(RL._now())
                    _write_local_json(cwd, LEAD_FILE, st)
                if not supervised and RL.tools_carry_on() and _catch_up_on():
                    # Every deploy of a leader, not only one main_moved found main ahead for: release tools may reach
                    # isabi main while the deploy command itself runs (its seed and schema steps take minutes before
                    # its claim in the lock). The word changes nothing by itself: the deploy command and the claim
                    # each read the rule again (RL.tools_only_ahead) and refuse anything that is not tools only.
                    unit_env = {**unit_env, RL.TOOLS_DEPLOY_ENV: "1"}
            run_unit = ({**unit, "_progress": reservation}
                        if reservation and key in ("sync", BROWSER_FREE_KEY) else unit)
            tp_file: Path | None = None
            if key == "sync" and unit.get("tier_plan") and _sync_takes_tier_plan(cwd):
                tp_file = logs / f"{tag}-{i:02d}-tier-plan.json"
                _write_json_atomic(tp_file, unit["tier_plan"])
                run_unit = {**run_unit, "argv": [*run_unit["argv"], "--tier-plan", str(tp_file)]}
            if ok and key == "push:site" and carry.get("push"):
                # Not HEAD: the merge commit that holds the batch as deployed plus main's release tools (main_moved).
                run_unit = {**run_unit, "argv": ["git", "push", "-q", RL.REMOTE, f"{carry['push']}:refs/heads/main"]}
            sync_extra: dict = {}
            rc = 0
            on_bat = False
            carry_tries = 0
            sync_cm = _hold_leader_sync_mark(cwd, batch, label=label, timeout_s=float(unit.get("timeout", 6000))) if key == "sync" else contextlib.nullcontext()
            try:
                with sync_cm:
                    while ok:
                        if enforce and key != "deploy":
                            reservation.check()
                        with _PowerWatch() as pw:
                            if supervised and key in ("deploy", "push:app", "push:site"):
                                _check_supervised_batch(cwd, app, batch, journal=st, lock=lock)
                                if _local_json(cwd, LEAD_FILE) != json.loads(json.dumps(st)):
                                    raise BatchError("Supervised journal changed before publication. Reconcile first.")
                                if key == "deploy":
                                    if RL.last_deploy(lock) or st.get("deployStarted"):
                                        raise BatchError("Deployment may have started. Reconcile before proceeding.")
                                    st["deployStarted"] = RL._iso(RL._now())
                                else:
                                    if "deploy" not in st["done"]:
                                        raise BatchError("No acknowledged deployment for this push.")
                                    st["pendingPush"] = key
                                _write_json_atomic(RL.git_dir(cwd) / LEAD_FILE, st)
                            rc = _lead_exec(run_unit, log, unit_env, cwd)
                            if (supervised and key in ("deploy", "push:app", "push:site")
                                    and _local_json(cwd, LEAD_FILE) != json.loads(json.dumps(st))):
                                _publication_stop(batch, "deploy_uncertain" if key == "deploy" else "push_uncertain")
                                raise BatchError("Supervised journal changed during publication. Reconcile first.")
                            if supervised and rc != 0 and key in ("deploy", "push:app", "push:site"):
                                rc = _publication_failure(cwd, app, batch, st, key, rc)
                        if enforce:
                            reservation.check()
                        on_bat = pw.seen and unit["step"] in POWER_STEPS
                        if rc != 0 and key == "push:app" and not supervised and _catch_up_on() and carry_tries < 2:   # noqa: PLR2004
                            carry_tries += 1
                            head_before = _head(app)
                            again = main_moved(key, lock)
                            if again[0] == "go" and _head(app) != head_before:
                                say(f"[lead] {label}: refused (exit {rc}); isabi-app main moved by checks: pushing the new merge")
                                continue
                            if again[0] == "stop":
                                moved = again
                                ok, note = False, again[1]
                                break
                        if rc != 0 and key == "push:site" and carry.get("push") and carry_tries < 2:   # noqa: PLR2004
                            # The push of the merge was refused: more release tools reached main in the moment between
                            # the merge and the push. Look again (the same rule) and push a merge with those too.
                            carry_tries += 1
                            again = main_moved(key, lock)
                            if again[0] == "skip":
                                rc = 0
                                break
                            if again[0] == "go" and carry.get("push"):
                                say(f"[lead] {label}: refused (exit {rc}); isabi main moved again by release tools: pushing the new merge")
                                run_unit = {**unit, "argv": ["git", "push", "-q", RL.REMOTE, f"{carry['push']}:refs/heads/main"]}
                                continue
                            if again[0] == "stop":
                                moved = again
                                ok, note = False, again[1]
                                break
                        if rc == 0 or on_bat or not unit.get("retry") or tries > retries:
                            break   # a run that met battery is not retried on battery: it runs again on AC (battery_rerun)
                        say(f"[lead] {label}: failed (exit {rc}); running it again ({tries} of {retries})")
                        try:
                            log.replace(log.with_name(log.stem + f".try{tries}.log"))
                        except OSError:
                            pass
                        tries += 1
            finally:
                if tp_file is not None:
                    tp_file.unlink(missing_ok=True)
            if sync_tel is not None:
                # Counted here, before the telemetry and the list of this run's passes are read and removed.
                st["passReuse"] = _overlap_note(lambda: _sync_reuse(
                    batch, lock, reuse_before, telemetry=sync_tel, offered=gates_offered, passes_out=gate_passes_out,
                    began=sync_began, whole=bool(unit.get("gates_reused"))),
                    default={"uncounted": True})   # from here on this release's counts are unknown, not the other runs'
                s_notes = _read_sync_notes(sync_tel)
                s_kept = _read_sync_kept(sync_tel)
                sync_extra = _read_sync_extra(sync_tel)
                s_tiers, s_top = _read_sync_telemetry(sync_tel)
                st["syncTiers"] = s_tiers
                st["gateSecsTop"] = s_top
                if sync_extra.get("gateQueuedSecs"):
                    st["syncGateQueuedSecs"] = sync_extra["gateQueuedSecs"]
                if sync_extra.get("slotHolderQueuedSecs"):
                    st["slotHolderQueuedSecs"] = round(
                        float(st.get("slotHolderQueuedSecs") or 0.0) + float(sync_extra["slotHolderQueuedSecs"]), 1
                    )
                for note_key in ("flakyGates", "setAsideGates", "edgePoolFlakyGates"):
                    st[note_key] = s_notes.get(note_key) or []
                if st["edgePoolFlakyGates"]:   # failed in sync_app.py's warm Edge pool, passed on their own Edge
                    say(f"[lead] failed only in the Edge pool: {', '.join(st['edgePoolFlakyGates'])} (see the sync log)")
                # What sync_app.py says it left out; if its note could not be read, what it was told of counts: a
                # sync that may have left gates out is never kept as a pass of the whole step.
                st["keptGates"] = s_kept or gates_offered
                if st["flakyGates"]:
                    say(f"[lead] unsteady: {', '.join(st['flakyGates'])} failed once and passed when run again (see the sync log)")
                if st["setAsideGates"]:
                    say(f"[lead] not run, set aside while they fail on main: {', '.join(st['setAsideGates'])}")
                if s_kept:
                    say(f"[lead] {s_kept} gate{'s' if s_kept != 1 else ''} of sync_app.py not run again: passed on these same "
                        "trees earlier (KEPT in the sync log)")
            if gate_passes_out is not None:
                # Whether the step passed or stopped: what did pass is kept, if the trees are still the same.
                _merge_gate_passes(cwd, app, tkey, trees, gate_passes_out)
            if ok and rc not in (0, -2) and on_bat and battery_rerun(unit, [log], f"failed (exit {rc})"):
                continue   # the top of the loop waits for AC first; a sync that keeps passes skips the gates that passed
            if ok and rc != 0:
                ok, note, no_start = False, f"exit {rc}" + (" (over its time limit)" if rc == -9 else ""), rc == -2  # noqa: PLR2004
        secs = round(time.monotonic() - t0, 1)
        if not ok:
            st.get("secs", {}).pop(key, None)
            tail = []
            if log.is_file():
                tail = [ln for ln in log.read_text(encoding="utf-8", errors="replace").splitlines() if ln.strip()][-30:]
            say(f"[lead] FAIL {label} ({note}; {secs:.0f}s)" + (f"  log: {log}" if tail else ""))
            for ln in tail:
                say("   | " + ln[:230])
            e = unit.get("entry") or {}
            named_by = list(unit.get("named_by") or ([e["id"]] if e else []))
            whose = ""
            if len(named_by) == 1:
                whose = f" It is the gate named by {e.get('id')} ({e.get('holder')}: {str(e.get('summary') or '')[:90]})."
            elif named_by:  # nobody's own claim: any of them, or none, may have broken it
                whose = f" {len(named_by)} changes named this gate ({', '.join(named_by)})."
                e = {}
            fg, fg_retried, fg_timed = _unit_failed_gate(
                unit,
                sync_extra=locals().get("sync_extra") if key == "sync" else None,
                log=log,
                tries=tries,
            )
            f_miss, f_miss_gate = (
                RT.evaluate_shadow_miss(lead_tier_plan, failed_gate=fg or key, retry_passed=False)
                if lead_tier_plan is not None
                else (False, None)
            )
            fail_rec = {"key": key, "note": note, "at": RL._iso(RL._now())}
            if fg:
                fail_rec["failedGate"] = fg
            st.setdefault("failed", []).append(fail_rec)
            _write_local_json(cwd, LEAD_FILE, st)
            _log_event(
                "failed", batch, step=unit["step"], key=key, note=note, secs=round(secs, 1), ids=ids,
                failedGate=fg or None,
                retried=(fg_retried if fg else None),
                retryPassed=(False if fg else None),
                timedOut=(True if (fg_timed or "-9" in note) else None),
                flakyGates=(st.get("flakyGates") if key == "sync" and st.get("flakyGates") else None),
                gateQueuedSecs=((locals().get("sync_extra") or {}).get("gateQueuedSecs") if key == "sync" else None),
                releaseTier=(lead_tier_plan["releaseTier"] if lead_tier_plan is not None else None),
                tierMiss=(True if f_miss else None),
                tierMissGate=(f_miss_gate or None),
            )
            if lead_tier_plan is not None:
                RT.append_shadow_record(
                    lead_tier_plan, version=shell, lock_id=batch["lockId"], holder=str(batch.get("holder") or ""),
                    release_scope=str(eff_scope.get("tier") or "full"), failed_gate=fg or key,
                    retry_passed=False, timed_out=bool(fg_timed or "-9" in note), source="lead",
                )
            left = RL.minutes_left(RL.read_remote_lock(cwd)[1])
            if moved[0] == "stop":   # no change of the batch is at fault, and no step of it failed: main moved under it
                return end("FAILED", (f"batch {name} stopped before {label}: {note}. The release lock is still this "
                                      f"worktree's ({left:.0f} min left). {moved[2]}"),
                           step=unit["step"], key=key, log=str(log), version=shell, entries=ids, culprit_id="",
                           no_start=False, main_moved=True, moved=note[:600])
            return end("FAILED", (f"batch {name} stopped at step {unit['step']}: {label} ({note}).{whose} The release lock is still "
                                  f"this worktree's ({left:.0f} min left). Fix it, or leave out the change that broke it "
                                  f'(python build/release_batch.py drop <entry> --reason "<gate>" --reset), then run lead again: '
                                  "it carries on from here. Giving up: python build/release_batch.py abort."),
                       step=unit["step"], key=key, log=str(log), version=shell, entries=ids,
                       culprit_id=str(e.get("id") or ""), no_start=no_start)
        st["done"].append(key)
        if supervised and key == "deploy":
            st["deployedRequest"] = batch["entries"][0]["request"]
        if supervised and key in ("push:app", "push:site"):
            st.pop("pendingPush", None)
        st["secs"][key] = secs
        uq = round(float(unit.get("_queued_secs") or 0.0), 1)
        if uq >= 1.0:
            st.setdefault("stepQueuedSecs", {})[key] = uq
        if tries > 1 and unit["step"] in ("static", "gates", "main"):
            fg_pass = _unit_failed_gate(unit)[0]
            if fg_pass:
                sf = st.setdefault("stepFlakyGates", [])
                if fg_pass not in sf:
                    sf.append(fg_pass)
        # A sync that left gates out is not kept as a pass of the whole step: a set-aside gate did not run at all,
        # and a kept gate passed up to PASS_MAX_AGE_H ago (a whole-step pass dated now would stretch that).
        if (tkey and unit["step"] in PASS_STEPS and not unit.get("probe_gate") and not unit.get("gates_reused")
                and not (key == "sync" and (st.get("setAsideGates") or st.get("keptGates")))):
            pass_key = unit.get("pass_key") or key
            if not _keep_pass(cwd, app, tkey, trees, pass_key, secs=secs, by=str(batch.get("holder") or holder or "")) and not pass_note:
                pass_note = "said"
                say(f"[lead] note: {label} is not kept as a pass (the trees are not as they were when the batch started, "
                    "or a gate is set aside on this PC)")
        if key != "done":
            if supervised and "deploy" in st["done"]:
                _write_json_atomic(RL.git_dir(cwd) / LEAD_FILE, st)
            else:
                _write_local_json(cwd, LEAD_FILE, st)
            say(f"[lead] PASS {label} ({secs:.0f}s{', on try ' + str(tries) if tries > 1 else ''}{'; ' + note if note else ''})")
            if answers and (batch.get("probe") or {}).get("peeled"):
                if tries > 1:  # it failed here too before it passed: this pass singles nobody out
                    batch["probe"]["confirmed"] = False
                _probe_answered(cwd, batch, say)  # the check that failed passes without the changes set aside
        idx += 1

    _write_local_json(cwd, LEAD_FILE, None)
    done_now = RL._now()
    pair_wall = st.get("mainPairWallSecs")
    pair_saved = _main_pair_saved(st["secs"], pair_wall)
    total = max(0.0, sum(float(v) for v in st["secs"].values()) - pair_saved)
    steps = _step_minutes(st["secs"], pair_wall)
    taken_iso = str(batch.get("takenAt") or lock.get("acquiredAt") or st.get("startedAt") or "")
    taken_dt = RL._parse_iso(taken_iso)
    lock_secs = round(max(0.0, (done_now - taken_dt).total_seconds()), 1) if taken_dt is not None else round(total, 1)

    gate_queued: dict[str, float] = {}
    for gk, gv in (st.get("syncGateQueuedSecs") or {}).items():
        gate_queued[gk] = round(gate_queued.get(gk, 0.0) + float(gv), 1)
    step_q_map = st.get("stepQueuedSecs") or {}
    pair_q_sum = 0.0
    if "main:desktop" in step_q_map or "main:mobile" in step_q_map:
        pair_q_sum = round(max(float(step_q_map.get("main:desktop") or 0.0), float(step_q_map.get("main:mobile") or 0.0)), 1)
    pair_holder_q = round(float(st.get("pairSlotQueuedSecs") or 0.0), 1)
    eff_pair_q = max(pair_holder_q, pair_q_sum)
    if eff_pair_q >= 1.0:
        gate_queued["isabi-app/build/verify_mfg.mjs"] = round(
            gate_queued.get("isabi-app/build/verify_mfg.mjs", 0.0) + eff_pair_q, 1
        )
    non_pair_step_q = 0.0
    for sk, sv_q in step_q_map.items():
        if sk in ("main:desktop", "main:mobile"):
            continue
        non_pair_step_q += float(sv_q)
        g_name = ""
        if sk == "main:boot":
            g_name = "isabi-app/build/verify_boot_saved_scope.mjs"
        elif sk.startswith("gates:"):
            spec = _canonical_gate_spec(sk[len("gates:"):])
            if spec is not None:
                g_name = f"{spec[0]}/{spec[1]}"
        if g_name and float(sv_q) >= 1.0:
            gate_queued[g_name] = round(gate_queued.get(g_name, 0.0) + float(sv_q), 1)
    gate_queued_sorted = {k: v for k, v in sorted(gate_queued.items(), key=lambda kv: (-kv[1], kv[0]))}
    sync_gq_sum = sum(float(v) for v in (st.get("syncGateQueuedSecs") or {}).values())
    browser_queued_secs = round(
        sync_gq_sum + float(st.get("slotHolderQueuedSecs") or 0.0) + eff_pair_q + non_pair_step_q, 1
    )

    entry_rows: list[dict] = []
    for e in batch["entries"]:
        eb = e.get("batch") if isinstance(e.get("batch"), dict) else {}
        e_taken_dt = RL._parse_iso(str(eb.get("takenAt") or taken_iso or ""))
        q_dt = RL._parse_iso(str(e.get("queuedAt") or ""))
        q_secs = round(max(0.0, (e_taken_dt - q_dt).total_seconds()), 1) if (e_taken_dt and q_dt) else None
        tk = e.get("ticket") if isinstance(e.get("ticket"), dict) else {}
        pf_secs = round(float(tk["preflightSecs"]), 1) if isinstance(tk.get("preflightSecs"), (int, float)) and not isinstance(tk.get("preflightSecs"), bool) else None
        pf_bq = round(float(tk["browserQueuedSecs"]), 1) if isinstance(tk.get("browserQueuedSecs"), (int, float)) and not isinstance(tk.get("browserQueuedSecs"), bool) else None
        row = {
            "id": e["id"],
            "holder": str(e.get("holder") or ""),
            "queueSecs": q_secs,
            "preflightSecs": pf_secs,
            "browserQueuedSecs": pf_bq,
        }
        # The same clock readings as moments (UTC), each only when the entry carries it: joined, its preflight's start
        # and end (the ticket's own), and the batch's take.
        for row_key, stamp_raw in (("queuedAt", e.get("queuedAt")), ("preflightStartAt", tk.get("startedAt")),
                                   ("preflightEndAt", tk.get("at")), ("takenAt", eb.get("takenAt"))):
            if isinstance(stamp_raw, str) and RL._parse_iso(stamp_raw) is not None:
                row[row_key] = stamp_raw
        row["priority"] = bool(_priority(e))
        row["solo"] = bool(e.get("solo"))
        for field, raw in (("requestedAt", (e.get("request") or {}).get("at")),
                           ("heldAt", (e.get("hold") or {}).get("at")),
                           ("holdUntil", (e.get("hold") or {}).get("until")),
                           ("windowAfter", e.get("windowAfter"))):
            if isinstance(raw, str) and RL._parse_iso(raw) is not None:
                row[field] = raw
        entry_rows.append(row)

    merged_flaky = list(dict.fromkeys([*(st.get("stepFlakyGates") or []), *(st.get("flakyGates") or [])]))[:20]

    rec = {"at": RL._iso(done_now), "version": shell, "holder": batch.get("holder"), "pc": socket.gethostname(),
           "changes": len(ids), "cap": batch.get("cap"), "leftOut": len(batch.get("left_out") or []),
           "releaseScope": str(eff_scope.get("tier") or "full"),
           **({"releaseTier": _release_tier(eff_scope)} if RS.tiers_mode() != "off" else {}),
           "microLane": bool(batch.get("microLane")), "bypassedFull": len(batch.get("bypassedIds") or []),
           "secs": st["secs"], "totalSecs": round(total, 1),
           "lockSecs": lock_secs, "takenAt": taken_iso,
           "browserQueuedSecs": browser_queued_secs,
           "entries": entry_rows,
           "syncTiers": st.get("syncTiers") or {}, "gateSecsTop": st.get("gateSecsTop") or {},
           "startedAt": st.get("startedAt"), "byHand": st.get("byHand", "")}
    if gate_queued_sorted:
        rec["gateQueuedSecs"] = gate_queued_sorted
    if batch.get("exactFirst"):   # Phase 6: led ready first, on the code its preflight checked
        rec["exactFirst"] = True
    if isinstance(batch.get("passesFrom"), dict):   # ...with its preflight's passes reused across checks-only main moves
        rec["passesFrom"] = {k: batch["passesFrom"].get(k) for k in ("from", "units", "gates", "rerunCount", "syncTouched")}
    if batch.get("passesSkipped"):
        rec["passesSkipped"] = str(batch["passesSkipped"])[:240]
    rechecks = {str(e.get("id")): int((e.get("recheck") or {}).get("n") or 0) for e in batch.get("entries") or ()
                if isinstance(e.get("recheck"), dict) and (e.get("recheck") or {}).get("n")}
    if rechecks:
        rec["rechecks"] = rechecks
    rec["runner"] = RUNNER_HASH   # the release_batch.py this lead loaded, by content
    if isinstance(batch.get("preLock"), dict):
        # What the take read under the lock: fixed words (`reuse`: exact, transferred, or why not), counts and moments.
        pl = batch["preLock"]
        rec["preLock"] = {k: pl[k] for k in ("reuse", "n", "discarded", "requestedAt", "lockAt", "runner")
                          if isinstance(pl.get(k), (str, int)) and not isinstance(pl.get(k), bool) and pl.get(k) != ""}
        rec["preLock"]["verifiedAt"] = RL._iso(done_now)
    if batch.get("level"):
        rec["level"] = SV.LEVEL_OF.get(str(batch["level"]), str(batch["level"]))   # patch / minor / major
        rec["levelWhy"] = str(batch.get("levelWhy") or "")[:400]
        if batch.get("levelWanted"):   # version levels off: the level these changes would have taken
            rec["levelWanted"] = SV.LEVEL_OF.get(str(batch["levelWanted"]), str(batch["levelWanted"]))
        if batch.get("minShellKept"):
            rec["minShellKept"] = str(batch["minShellKept"])
        if batch.get("levelNotes"):   # e.g. commit subjects with no Conventional Commit type, counted as fix
            rec["levelNotes"] = [str(n)[:200] for n in batch["levelNotes"][:6]]
        if (batch.get("plan") or {}).get("asked"):
            rec["versionAsked"] = str(batch["plan"]["asked"])
    if isinstance(pair_wall, (int, float)) and not isinstance(pair_wall, bool):
        rec["mainPairWallSecs"] = round(float(pair_wall), 1)
    if merged_flaky:
        rec["flakyGates"] = merged_flaky
    for note_key in ("setAsideGates", "reused", "keptGates", "edgePoolFlakyGates"):
        if st.get(note_key):
            rec[note_key] = st[note_key]
    if st.get("caughtUp"):   # commits of checks that reached a main while this batch was led, merged without a rerun
        rec["caughtUp"] = [{k: c.get(k) for k in ("repo", "to", "tip", "commits", "paths", "before", "at")} for c in st["caughtUp"]]
    reuse_note = _overlap_note(lambda: RO.release_reuse(batch, st, {"site": cwd, "app": app}))
    if reuse_note:   # a count of 0 is written as 0 here; `keptGates` above is left out when it is 0
        rec["passReuse"] = reuse_note
    _log_batch(rec)
    if lead_tier_plan is not None:
        RT.append_shadow_record(
            lead_tier_plan,
            version=shell,
            lock_id=batch["lockId"],
            holder=str(batch.get("holder") or ""),
            release_scope=str(eff_scope.get("tier") or "full"),
            lock_secs=lock_secs,
            source="lead",
            tier_narrowed=bool(st.get("tierNarrowed")),
        )
    lvl = SV.LEVEL_OF.get(str(batch.get("level") or ""), "")
    return end("SHIPPED", f"batch {name}{(' (' + lvl + ' release)') if lvl and shell else ''} with {len(ids)} "
                          f"change{'s' if len(ids) != 1 else ''} is live and on both mains; the "
                          f"release lock is free. Steps took {total / 60:.1f} min ({steps}).",
               version=shell, level=lvl, entries=[{"id": e["id"], "holder": e.get("holder"), "summary": e.get("summary")} for e in batch["entries"]],
               left_out=batch.get("left_out") or [], secs=round(total, 1))


# ------------------------------------------------------------------------------------- drive: one session for the line

def _adopt_stopped(cwd: Path, holder: str) -> list[dict]:
    """Owner's word only (drive --stopped-sessions): a waiting change whose session went quiet is otherwise skipped
    until that session joins again, which means the owner waking each stopped session by hand. The driver vouches for
    it instead: the entry keeps its id, place, holder, commits and gates, and says who kept it in line. Never a new
    entry and never other commits than the ones its session queued."""
    kept = []
    for e in read_line(cwd):
        if e.get("state") == "waiting" and _is_stale(e):
            now = RL._iso(RL._now())
            new = _set_fields(cwd, e["id"], {"seenAt": now, "drivenBy": holder, "drivenAt": now},
                              only_if=lambda x: x.get("state") == "waiting" and _is_stale(x))
            if new is not None:
                kept.append(new)
    return kept


def _spawn_lead(cwd: Path, *, holder: str, max_changes: int | None, retries: int) -> dict:
    """One batch in a process of its own, so each batch runs the release scripts as they are on main by then."""
    out = RL.git_dir(cwd) / "isabi-release-lead-result.json"
    try:
        out.unlink()
    except OSError:
        pass
    argv = [sys.executable, str(Path(__file__).resolve()), "lead", "--holder", holder, "--retries", str(retries)]
    if max_changes is not None:
        argv += ["--max", str(max_changes)]
    if (os.environ.get(FLUSH_WINDOW_ENV) or "").strip() == "1":
        argv += ["--flush-window"]
    drv_sf = (os.environ.get(_DRIVE_SCOPED_FIRST_ENV) or "").strip().lower()
    if drv_sf == "1":
        argv += ["--scoped-first"]
    elif drv_sf in ("0", "off", "false", "no"):
        argv += ["--no-scoped-first"]
    rc = subprocess.run(argv, cwd=str(cwd), env=dict(os.environ, **{LEAD_RESULT_ENV: str(out)}), stdin=subprocess.DEVNULL,
                        check=False).returncode
    try:
        res = json.loads(out.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        res = {}
    if not isinstance(res, dict) or not res.get("state"):
        res = {"state": "ERROR", "message": f"lead ended with exit {rc} and no result (see its output above)"}
    return res


def _cap_lock_ttl_on_predeploy_fail(cwd: Path, *, step: str, ttl_min: int = DRIVE_FAIL_TTL_MIN) -> int | None:
    """When unattended `drive` stops on a pre-deploy failure (no deploy recorded), shorten a long lock to `ttl_min`."""
    if step not in (*PRE_DEPLOY_STEPS, "half_formed"):
        return None
    try:
        lock_sha, lock = RL.read_remote_lock(cwd)
    except RL.LockError:
        return None
    if not lock_sha or not RL.held_by_me(lock, cwd) or RL.is_expired(lock, 0) or RL.last_deploy(lock):
        return None
    if RL.minutes_left(lock) <= ttl_min:
        return None
    try:
        RL.renew(cwd, ttl_min=ttl_min, quiet=True, _seen=(lock_sha, lock))
        return ttl_min
    except RL.LockError:
        return None


_RE_SYNC_GATE_FAIL = re.compile(r"ERROR:\s+release gate\s+(isabi|isabi-app)/(build/[^\s:]+)\s+failed")
_NON_ISOLATABLE_GATES = frozenset({
    "build/verify_speed_budget.mjs",
    "build/verify_mfg.mjs",
    "build/verify_min_shell_parity.py",
    "build/verify_deployed_shell.py",
})


_RE_SYNC_GATE_SLOW = re.compile(r"ERROR:\s+release gate\s+(isabi|isabi-app)/(build/[^\s:]+)\s+did not finish within")


def _log_tail(log_path_str: str, chars: int = 16000) -> str:
    if not log_path_str:
        return ""
    p = Path(log_path_str)
    if not p.is_file():
        return ""
    try:
        return p.read_text(encoding="utf-8", errors="replace")[-chars:]
    except OSError:
        return ""


_RE_SPEED_SUMMARY = re.compile(r"FAILED: (\d+)/(\d+) correctness checks; .*?; (\d+) failed \(clearly slower than [^)]*\), "
                               r".*?(\d+) not measured; (\d+) uncaught errors")


def _speed_verdict(text: str) -> bool:
    """Did the speed gate itself find a screen clearly slower than origin/main, with nothing else wrong in the run?
    Read from its closing line. Anything else that makes it exit non-zero (the browser would not start, a check of
    its own failed, an uncaught error, a screen it could not time, no baseline to compare with) is not that verdict."""
    hits = _RE_SPEED_SUMMARY.findall(text or "")
    if not hits:
        return False
    passed, total, slower, unmeasured, uncaught = (int(x) for x in hits[-1])
    return passed == total and slower > 0 and unmeasured == 0 and uncaught == 0


def _extract_failed_sync_gate(log_path_str: str) -> tuple[str, str] | None:
    """Return (repo_key, rel_script) from the tail of a failed sync_app.py lead log, or None."""
    hits = _RE_SYNC_GATE_FAIL.findall(_log_tail(log_path_str))
    if not hits:
        return None
    return hits[-1][0], hits[-1][1]


def _run_sync_gate(site: Path, app: Path, repo_k: str, rel_k: str, *, timeout_s: int = 240) -> tuple[str, str]:
    """One release gate of sync_app.py run by itself on the trees `site` / `app`, the way sync_app.py runs it.
    Returns (verdict, the end of its output): "pass", "fail", "missing" (the script is not in this tree) or "skip"
    (it could not be run: no Node.js, could not start, over its time limit)."""
    # The name was read from a step's log, which also holds whatever the gates printed: only a check under build/.
    if repo_k not in ("isabi", "isabi-app") or not _GATE_SCRIPT_RE.match(rel_k) or ".." in rel_k:
        return "skip", f"{repo_k}/{rel_k} is not a check under build/"
    target = app if repo_k == "isabi-app" else site
    script = target / rel_k
    if not script.is_file():
        return "missing", f"{repo_k}/{rel_k} is not in this tree"
    if rel_k.endswith(".py"):
        interp, env = sys.executable, dict(os.environ)
    else:
        try:
            import sync_app as _sa  # noqa: PLC0415
            node_rt = _sa._node_runtime()
        except Exception:
            node_rt = None
        if node_rt is None:
            node_exe = shutil.which("node")
            if not node_exe:
                return "skip", "no Node.js on this PC"
            node_rt = (node_exe, dict(os.environ))
        interp, env = node_rt[0], dict(node_rt[1])
    env.update(ISABI_ROOT=str(site), ISABI_APP_SRC=str(app), ISABI_SYNC_IN_PROGRESS="1", PYTHONDONTWRITEBYTECODE="1")
    if rel_k == "build/verify_public_names.py":
        env["ISABI_NAMES_REQUIRE_REPO"] = "1"
    try:
        chk = subprocess.run([interp, str(script)], cwd=str(target), env=env, capture_output=True, text=True,
                             encoding="utf-8", errors="replace", timeout=timeout_s, stdin=subprocess.DEVNULL)
    except (OSError, subprocess.SubprocessError) as exc:
        return "skip", f"{repo_k}/{rel_k} could not be run alone ({type(exc).__name__})"
    return ("pass" if chk.returncode == 0 else "fail"), ((chk.stdout or "") + (chk.stderr or ""))[-4000:]


def _isolate_sync_gate_culprit(cwd: Path, app: Path, entries: list[dict], repo_k: str, rel_k: str,
                               main_red: list[str] | None = None) -> str:
    """Test each batch entry solo on origin/main in a temporary detached worktree for `repo_k/rel_k`.
    Returns the failing entry id (newest-first), or '' if isolation cannot run or every entry passes solo.
    `main_red`: gets the gate's name when plain origin/main fails it twice there (nobody is blamed on that; the caller
    decides what a main that fails the gate means: see _set_gate_aside)."""
    if rel_k in _NON_ISOLATABLE_GATES or len(entries) <= 1:
        return ""
    if not (cwd / ".git").exists() or not (app / ".git").exists():
        return ""
    tmp_root = Path(tempfile.mkdtemp(prefix="isabi-autodrop-"))
    wt_site = tmp_root / "isabi"
    wt_app = tmp_root / "isabi-app"
    try:
        _run(["-c", "core.autocrlf=false", "worktree", "add", "--detach", "-q", str(wt_site), f"{RL.REMOTE}/main"], cwd, check=True, timeout=180)
        _run(["-c", "core.autocrlf=false", "worktree", "add", "--detach", "-q", str(wt_app), f"{RL.REMOTE}/main"], app, check=True, timeout=180)
        base_ver = shell_ver_of(_blob(wt_app, "HEAD:sw.js")) or "19.6.1"
        # Plain main first. A gate that fails here with no change at all (a red main, something this bare worktree
        # lacks) would "fail alone" for whichever change is tried first: then running it alone tells nothing.
        on_plain_main = _run_sync_gate(wt_site, wt_app, repo_k, rel_k)[0]
        if on_plain_main not in ("pass", "missing"):
            if main_red is not None and on_plain_main == "fail" and _run_sync_gate(wt_site, wt_app, repo_k, rel_k)[0] == "fail":
                main_red.append(f"{repo_k}/{rel_k}")
            return ""
        rev_entries = list(reversed(entries))
        wsl_res = _wsl_prepare_solo_merges(
            cwd, app, rev_entries, preflight_finalize=False, fallback_base_ver=base_ver,
        )
        if wsl_res is not None:
            for cand, r_cand in zip(rev_entries, wsl_res["results"]):
                if not r_cand["ok"]:
                    return ""  # it does not merge alone here (another base version, a slow compile): the gate judged nothing
                _run(["-c", "core.autocrlf=false", "checkout", "--detach", "-f", "-q", r_cand["site_sha"]], wt_site, check=True)
                _run(["clean", "-fdq"], wt_site, check=False)
                _run(["-c", "core.autocrlf=false", "checkout", "--detach", "-f", "-q", r_cand["app_sha"]], wt_app, check=True)
                _run(["clean", "-fdq"], wt_app, check=False)
                verdict = _run_sync_gate(wt_site, wt_app, repo_k, rel_k)[0]
                if verdict == "skip":
                    return ""
                if verdict == "fail":
                    # Twice, like every failure a change is left out for; once and not again tells nothing.
                    return cand["id"] if _run_sync_gate(wt_site, wt_app, repo_k, rel_k)[0] == "fail" else ""
            return ""
        for cand in rev_entries:
            _run(["merge", "--abort"], wt_site, check=False)
            _run(["merge", "--abort"], wt_app, check=False)
            _run(["-c", "core.autocrlf=false", "reset", "--hard", "-q", f"{RL.REMOTE}/main"], wt_site, check=True)
            _run(["-c", "core.autocrlf=false", "reset", "--hard", "-q", f"{RL.REMOTE}/main"], wt_app, check=True)
            ok, _why, _br, _am = _merge_entry(wt_site, wt_app, cand, base_ver, [])
            if not ok:
                return ""  # it does not merge alone here (another base version, a slow compile): the gate judged nothing
            verdict = _run_sync_gate(wt_site, wt_app, repo_k, rel_k)[0]
            if verdict == "skip":
                return ""
            if verdict == "fail":
                # Twice, like every failure a change is left out for; once and not again tells nothing.
                return cand["id"] if _run_sync_gate(wt_site, wt_app, repo_k, rel_k)[0] == "fail" else ""
    except (BatchError, OSError, subprocess.SubprocessError):
        return ""
    finally:
        for repo, wt in ((cwd, wt_site), (app, wt_app)):
            if wt.exists():
                _run(["worktree", "remove", "--force", str(wt)], repo, check=False, timeout=120)
        shutil.rmtree(tmp_root, ignore_errors=True)
    return ""


def _set_gate_aside(batch: dict, label: str, *, key: str, sig: str, ids: list[str], how: str, say) -> bool:
    """A sync_app.py gate failed twice on unchanged main, so it says nothing about the changes that wait. When it is
    one of the few gates that may wait (build/gates_set_aside.py: screen layout only; money, data, sign-in, names,
    translations and the release tooling's own checks never are) it is set aside: sync_app.py does not run it, for 48
    hours at most or until it passes on main again (_recheck_gates_set_aside), and the line carries on. True = set
    aside. False = this gate never waits, or the record could not be written: the caller holds the line as before."""
    if not GSA.may_set_aside(label):
        return False
    base = batch.get("base") or {}
    try:
        entry = GSA.add(label, why=f"failed twice on unchanged main ({how})", by=str(batch.get("holder") or ""),
                        main={"app": base.get("app"), "site": base.get("site")})
    except (OSError, ValueError, TypeError):
        return False
    if not entry:
        return False
    say(f"[drive] {label} fails on main itself ({how}) and is a screen-layout gate that may wait: SET ASIDE, not run until "
        f"it passes on main again ({entry['until']} at the latest). No change was left out. The owner should know: "
        "status and the batch log name it.")
    _log_event("gate_set_aside", batch, key=key, sig=sig, ids=ids, gate=label, until=entry["until"])
    return True


def _recheck_gates_set_aside(cwd: Path, app: Path, say) -> None:
    """Before a batch is led: every gate that is set aside is tried on plain origin/main again once a main has moved
    since it was last tried there (a fix may have landed). It passes: it is taken out and runs in every sync again.
    It still fails: it stays set aside, its 48 hours counted from the first time. It could not be run now (the browser
    slot was busy): it stays set aside and is tried again when a main next moves. Never raises."""
    try:
        live = GSA.load()
        if not live:
            return
        for repo in (cwd, app):
            _fetch_main(repo)
        now = {"site": _out(["rev-parse", f"{RL.REMOTE}/main"], cwd), "app": _out(["rev-parse", f"{RL.REMOTE}/main"], app)}
        due = [g for g, e in live.items() if (e.get("main") or {}) != now]
        if not due:
            return
    except (RL.LockError, OSError, ValueError, subprocess.SubprocessError):
        return
    tmp_root = Path(tempfile.mkdtemp(prefix="isabi-set-aside-"))
    wt_site, wt_app = tmp_root / "isabi", tmp_root / "isabi-app"
    try:
        _run(["-c", "core.autocrlf=false", "worktree", "add", "--detach", "-q", str(wt_site), f"{RL.REMOTE}/main"], cwd, check=True, timeout=180)
        _run(["-c", "core.autocrlf=false", "worktree", "add", "--detach", "-q", str(wt_app), f"{RL.REMOTE}/main"], app, check=True, timeout=180)
        for gate_id in due:
            repo_k, _sep, rel_k = gate_id.partition("/")
            verdict = _run_sync_gate(wt_site, wt_app, repo_k, rel_k)[0]
            if verdict in ("pass", "missing"):
                GSA.remove(gate_id)
                say(f"[drive] {gate_id} passes on main again: no longer set aside, it runs in every sync from now on")
                _log_event("gate_back", {"holder": "", "entries": []}, gate=gate_id)
            else:   # it fails still, or could not be run now (the browser slot was busy): next when main moves
                GSA.add(gate_id, why=live[gate_id].get("why") or "", by=live[gate_id].get("by") or "", main=now)
    except (RL.LockError, OSError, ValueError, TypeError, subprocess.SubprocessError):
        return
    finally:
        for repo, wt in ((cwd, wt_site), (app, wt_app)):
            if wt.exists():
                _run(["worktree", "remove", "--force", str(wt)], repo, check=False, timeout=120)
        shutil.rmtree(tmp_root, ignore_errors=True)


def _pick_peel(units: list[list[dict]]) -> list[list[dict]]:
    """Which groups of a failing batch are set aside first (`units`: _share_groups, two or more; at least one stays).
      1. a change that a leader left out for a failed gate before and that came back (`suspect`, see join);
      2. a change that was set aside with others when an earlier batch then passed (`probeHint`): the cause was
         among them;
      3. otherwise the batch itself, from the back: the last change, and the later half once there are four or more,
         so a batch of six is settled in three rounds at most, not five.
    Of the first kind found, the later half goes (one when there are fewer than four)."""
    def rank(u: list[dict]) -> int:
        return 2 if any(e.get("suspect") for e in u) else 1 if any(e.get("probeHint") for e in u) else 0

    top = max(rank(u) for u in units)
    pool = [u for u in units if rank(u) == top]
    n = len(pool) // 2 if len(pool) >= 4 else 1  # noqa: PLR2004
    return pool[len(pool) - n:]


def _check_on_main(cwd: Path, app: Path, batch: dict, res: dict, alone_gate: tuple[str, str] | None) -> str:
    """One change (or one stack) is left in the batch and a check it did not name still fails. Before it is blamed:
    the same check on main alone, in these worktrees (same PC, same data, same browser), twice at most.
    "pass" = main is sound, so the change answers for the failure; "fail" = main fails it too, both times: nobody
    is blamed; "unknown" = the check cannot be run on main here, or did not start or finish there: that says
    nothing, and the caller blames nobody on it.
    `alone_gate`: a sync_app.py gate that was seen to fail when run by itself on the batch. A sync failure that only
    shows inside sync_app.py has none: run alone it would pass on main whatever main is like, which proves nothing.
    While this runs the batch file says so (`baseline`, see _trees_off): the trees are main, not the batch, until the
    caller rebuilds the batch (drop) or gives it up (abort)."""
    step, key = str(res.get("step") or ""), str(res.get("key") or "")
    unit = None
    if step in ("main", "gates", "static"):
        unit = next((dict(u) for u in _lead_units(cwd, app, batch) if u["key"] == key), None)
        if unit is None:
            return "unknown"
    elif not alone_gate:
        return "unknown"
    base = batch.get("base") or {}
    if not (base.get("app") and base.get("site") and batch.get("branch")):
        return "unknown"
    _write_local_json(cwd, BATCH_FILE, dict(batch, baseline={"key": key, "at": RL._iso(RL._now())}))
    _run(["clean", "-fdq", "--", SITE_GENERATED_DIR], cwd, check=False)
    for repo, sha in ((cwd, base["site"]), (app, base["app"])):
        _run(["merge", "--abort"], repo, check=False)
        _run(["reset", "--hard", "-q"], repo)
        _run(["checkout", "-q", "--no-track", "-B", batch["branch"], sha], repo)
    holder = str(batch.get("holder") or "")
    if unit is not None and unit.get("step") == "static" and key not in {u["key"] for u in _static_units(cwd, app)}:
        return "pass"  # main has no such check, or an older one that does not know its flag: it came with this change
    if unit is not None and unit.get("gate"):
        where, _sep, cmd = unit["gate"].partition(":")
        script = (cmd.split() + ["", ""])[1].replace("\\", "/")
        if script and not ((cwd if where.strip().lower() == "isabi" else app) / script).is_file():
            return "pass"  # the gate is not on main: it came with this change, so main cannot fail it
        try:
            unit["cwd"], unit["argv"] = _gate_command(unit["gate"], cwd, app)
        except BatchError:
            return "unknown"
    logs = RL.git_dir(cwd) / LEAD_LOG_DIR
    logs.mkdir(exist_ok=True)
    tag = (batch.get("shell") or batch["lockId"][:8]).replace(".", "_")
    for attempt in (1, 2):
        if unit is not None:
            log = logs / f"{tag}-main-alone-{attempt}-{re.sub(r'[^A-Za-z0-9]+', '-', key)[:50].strip('-')}.log"
            rc = _lead_exec(unit, log, _lead_env(holder), cwd)
            if rc in (-2, -9):  # could not start, or ran out of time: main was not judged
                return "unknown"
            if rc == 0:
                return "pass"
        else:
            verdict = _gate_alone(cwd, app, alone_gate[0], alone_gate[1], holder=holder, tag=f"{tag}-main-alone-{attempt}")[0]
            if verdict == "missing":  # the gate came with this change: main cannot fail it
                return "pass"
            if verdict == "skip":
                return "unknown"
            if verdict == "pass":
                return "pass"
    return "fail"


def _pc_offline(cwd: Path) -> bool:
    """Can this PC not reach the repository right now? Asked of the network itself, never read from a step's output:
    some gates switch their browser offline on purpose and print exactly that when they fail."""
    try:
        _fetch_main(cwd)
    except RL.LockError as exc:
        return _is_net_error(str(exc))
    return False


def _main_red_note(cwd: Path, app: Path) -> str:
    """Why drive --auto-drop leads nothing right now ("" = nothing stands in the way): a check failed on main itself
    (_auto_recover wrote MAIN_RED_FILE) less than MAIN_RED_HOLD_MIN minutes ago and neither main has moved since.
    Every batch would stop at that same check. Cleared here when a main moves or the time is up."""
    rec = _local_json(cwd, MAIN_RED_FILE)
    if not rec:
        return ""
    at = RL._parse_iso(str(rec.get("at") or ""))
    try:
        for repo in (cwd, app):
            _fetch_main(repo)
        now = {"site": _out(["rev-parse", f"{RL.REMOTE}/main"], cwd), "app": _out(["rev-parse", f"{RL.REMOTE}/main"], app)}
    except RL.LockError:
        return ""
    age_min = (RL._now() - at).total_seconds() / 60 if at else MAIN_RED_HOLD_MIN
    if age_min >= MAIN_RED_HOLD_MIN or age_min < 0 or now != {"site": rec.get("site"), "app": rec.get("app")}:
        _write_local_json(cwd, MAIN_RED_FILE, None)
        return ""
    return (f"{rec.get('label') or 'a shared check'} failed on main itself {age_min:.0f} min ago (no waiting change in the "
            f"tree) and main has not moved since: fix main or this PC first. drive --auto-drop leads nothing for "
            f"{MAIN_RED_HOLD_MIN - age_min:.0f} min more (to try at once, delete {RL.git_dir(cwd) / MAIN_RED_FILE}).")


def _moved_back_count(cwd: Path) -> int:
    """How many batches in a row drive gave back from this worktree because a main moved under them
    (_give_back_moved). 0 again only once a batch ships from here (drive clears the record) or a person runs abort
    here: never by time, so a batch kept for a person stays kept however often the host starts drive again. A record
    that cannot be read (a write cut off half way) counts as the limit: nothing is given back on a guess."""
    rec = _local_json(cwd, MOVED_BACK_FILE)
    if not rec:
        return MOVED_BACK_MAX if (RL.git_dir(cwd) / MOVED_BACK_FILE).exists() else 0
    try:
        count = int(rec.get("count"))
    except (TypeError, ValueError):
        return MOVED_BACK_MAX
    return count if count >= 0 else MOVED_BACK_MAX


def _give_back_held(cwd, *, say):
    """Yield only a known stopped solo batch, with no evidence publication could have begun."""
    batch = _local_json(cwd, BATCH_FILE)
    if not batch.get("reviewedHeads") or len(batch.get("entries") or []) != 1:
        return False
    entry = batch["entries"][0]
    if not _supervised(entry):
        return False
    import release_continuity as continuity

    d = continuity.directory(entry["request"]["token"])
    if not (d / continuity.PUBLICATION_HOLD).exists():
        return False
    try:
        claim = _lead_claim(cwd)
    except BatchError:
        return False
    try:
        if _local_json(cwd, BATCH_FILE) != batch:
            return False
        continuity._publication_identity(entry)
        hold = continuity.read(d / continuity.PUBLICATION_HOLD)
        if (hold.get("entryId") != entry["id"] or hold.get("token") != d.name
                or hold.get("reason") not in ("deploy_failed", "disabled", "evidence", "main_moved", "trees", "shared")):
            return False
        journal = _local_json(cwd, LEAD_FILE)
        if journal.get("lockId") == batch.get("lockId") and (
                journal.get("deployStarted") or journal.get("pendingPush") or journal.get("deployedRequest")
                or set(journal.get("done") or []) & {"deploy", "push:app", "push:site", "done"}):
            return False
        lock_sha, lock = RL.read_remote_lock(cwd)
        if (not lock_sha or not batch.get("lockId") or lock.get("lockId") != batch["lockId"]
                or not RL.held_by_me(lock, cwd) or lock.get("deployed") != []):
            return False
        abort(cwd, quiet=True)
        if _local_json(cwd, BATCH_FILE):
            raise BatchError("Could not clear the held batch. Reconcile before continuing.")
        if journal.get("lockId") == batch["lockId"]:
            _write_local_json(cwd, LEAD_FILE, None)
        say("[drive] supervised release held before deployment. Returned the batch to the line.")
        return True
    finally:
        claim.unlink(missing_ok=True)


def _give_back_moved(cwd: Path, res: dict, *, say) -> tuple[bool, str]:
    """drive --auto-drop, after lead stopped a batch before its deploy because a main moved under it (`main_moved`:
    what main gained was not checks only, or it was isabi main, so lead's carry-on could not take it in). Running any
    step again meets the same main, and lead's own advice is to abort and lead again: drive does that itself, and the
    next batch is built on main as it is now. Returns (True, "") once the batch is back in the line and the lock is
    free; otherwise (False, why or ""), and drive stops as before, the lock held, for a person.

    Given back only when nothing of the batch can be live or on a main, each read here, never taken from lead's
    message: lead stopped at the deploy step itself; the lock is still this batch's, held here, and records no deploy;
    lead never started the deploy command for it (`deployStarted`: a deploy that failed may have uploaded first); and
    no deploy or push is among its done steps. After a deploy lead says what to do instead, and that stays a person's.
    All of it is read and done holding this worktree's lead claim (_lead_claim), so a lead started here by hand meanwhile
    cannot start a deploy under it. At most MOVED_BACK_MAX batches in a row from this worktree (_moved_back_count, on
    disk because the host starts drive again after a stop): a main that moves under every new batch means someone
    pushes to main past the lock, and a person looks. The count is this driver's: each PC that drives counts its own."""
    if (os.environ.get(MOVED_BACK_ENV) or "").strip().lower() in ("off", "0", "no", "false"):
        return False, ""
    try:
        claim = _lead_claim(cwd)
    except BatchError:
        return False, ""   # a lead runs in this worktree right now: it is not drive's to give anything back
    try:
        return _give_back_moved_claimed(cwd, res, say=say)
    finally:
        try:
            claim.unlink()
        except OSError:
            pass


def _give_back_moved_claimed(cwd: Path, res: dict, *, say) -> tuple[bool, str]:
    """_give_back_moved, with this worktree's lead claim held."""
    batch = _local_json(cwd, BATCH_FILE)
    lock_id = str(batch.get("lockId") or "")
    if not res.get("main_moved") or str(res.get("key") or "") != "deploy" or not lock_id:
        return False, ""
    st = _local_json(cwd, LEAD_FILE)
    if st.get("lockId") != lock_id or set(st.get("done") or []) & {"deploy", "push:app", "push:site", "done"}:
        return False, ""
    if st.get("deployStarted"):
        return False, ("drive gives back no batch whose deploy command was started (it may have uploaded before it "
                       "failed): check live against main (release_lock.py status) before giving it back by hand.")
    try:
        lock_sha, lock = RL.read_remote_lock(cwd)
    except RL.LockError:
        return False, ""
    if not lock_sha or lock.get("lockId") != lock_id or not RL.held_by_me(lock, cwd) or RL.last_deploy(lock):
        return False, ""
    try:   # the batch's own isabi commit on main already (pushed by hand, no deploy recorded): never given back unattended
        site_head, site_base = _head(cwd), str((batch.get("base") or {}).get("site") or "")
        if site_head != site_base and RL._in(cwd, site_head, f"{RL.REMOTE}/main"):
            return False, ("drive gives back no batch whose isabi commit is on main already: check live against main "
                           "(release_lock.py status), then deploy or give it back by hand.")
    except RL.LockError:
        return False, ""
    count = _moved_back_count(cwd)
    if count >= MOVED_BACK_MAX:
        return False, (f"drive gave back {count} batch{'es' if count != 1 else ''} in a row already because a main "
                       "moved under them, so it keeps this one for a person: something keeps pushing to main past the "
                       "release lock (python build/release_batch.py abort gives it back).")
    name = f"v{batch['shell']}" if batch.get("shell") else "(no shell change)"
    ids = [str(e.get("id")) for e in batch.get("entries") or []]
    moved = str(res.get("moved") or "a main moved while it was led").strip()
    # Counted first: a give-back cut off half way still counts towards the limit.
    _write_local_json(cwd, MOVED_BACK_FILE, {"count": count + 1, "at": RL._iso(RL._now()), "lockId": lock_id,
                                             "of": name, "ids": ids, "why": moved[:400]})
    try:
        abort(cwd, quiet=True)
    except (BatchError, RL.LockError) as exc:
        return False, f"drive could not give it back to the line ({str(exc).splitlines()[0][:200]})."
    _write_local_json(cwd, LEAD_FILE, None)
    _log_event("given_back", batch, key="deploy", ids=ids, note=moved[:400])
    say(f"[drive] batch {name} stopped before its deploy: {moved}. Nothing of it is live or on a main, so it went back "
        f"to the line ({', '.join(ids)} keep their places; nobody was left out) and the release lock is free: leading "
        f"the next batch on main as it is now ({count + 1} of {MOVED_BACK_MAX} in a row at most)")
    return True, ""


def _auto_recover(cwd: Path, app: Path, res: dict, *, retries: int, say, quiet: bool) -> tuple[str, str] | None:
    """drive --auto-drop, after a batch stopped before its deploy. Returns ("again", "") = something was done, lead
    the batch again; ("stop", why) = stop driving; None = nothing safe to do here (drive reports what lead said).

    Nobody is left out on a guess (owner 2026-11-30; before, the last-merged change of a failing batch was dropped).
    A change is left out only on one of these: it alone named the gate that failed; the check fails with it alone on
    main and passes on main without it; the check fails twice with it in the batch and passes with only it taken
    away; or it is alone in the batch and the same check passes on main. Everything else leaves nobody out:
      1. A command that could not be started, or a PC that cannot reach the repository: that is the PC. drive stops
         with the batch intact (offline: after one more try).
      2. Any other failure is first seen twice on the same batch. lead already runs a failed suite again. A
         sync_app.py gate is run again by itself: it fails (`aloneFails`: from then on the gate alone is a fair test);
         it passes: the step is run again, FLAKE_RERUNS_PER_BATCH times at most, after which it is a failure that only
         shows inside sync_app.py and only the whole step is a fair test. The speed gate runs by itself in sync_app.py
         and reads a slow screen three times: once is enough. Anything else is run again once.
      3. A sync_app.py gate is tried on each change by itself on main (_isolate_sync_gate_culprit): the one that fails
         it alone, while plain main passes it, is left out.
      4. Otherwise part of the batch is set aside, quietly, and the rest is tried again (_pick_peel, _peel). It still
         fails: the part set aside was not the cause and simply waits. It passes: lead settles it on the spot
         (_probe_answered), leaving a change out only when it was the one thing taken away.
      5. One change left: the check is run on main alone (_check_on_main; the speed gate times main beside the batch
         itself). Main passes: the change is left out. Main fails too: nobody is, the batch goes back to the line and
         drive holds off (_main_red_note). Main cannot be judged: nobody is, the batch goes back, and the change is
         held (_hold_order): the line goes on past it, and it is taken again beside another change, where the batch
         can tell them apart.
    A failure that ran out of time, and a speed gate that failed without giving its verdict, never single a change out
    by passing without it (`confirmed` False): a loaded PC, or a tree with no screen change, passes the same way."""
    step = str(res.get("step") or "")
    if step not in ("static", "gates", "main", "sync"):
        return None
    batch, lock = _leading(cwd)
    entries = list(batch.get("entries") or [])
    if RL.last_deploy(lock) or not entries:
        return None
    ids = [e["id"] for e in entries]
    key = str(res.get("key") or step)
    if step in POWER_STEPS and _on_battery():
        # Never judged on battery: what follows runs suites on main and on parts of the batch, which a throttled CPU
        # fails as it may have failed this one. The batch runs again; lead waits for AC before that step (and gives the
        # batch back to the line after BATTERY_HOLD_MAX_MIN). Nobody is left out, nothing is counted.
        say(f"[drive] {key} failed and this PC now runs on battery: not judged; the batch runs again on AC")
        _log_event("retry", batch, key=key, note="on battery: not judged")
        return "again", ""

    def leave_out(entry_id: str, reason: str) -> tuple[str, str]:
        say(f"[drive] auto-drop {entry_id}: {reason}")
        drop(cwd, entry_id, reason=reason, reset=True, quiet=quiet)
        _log_event("left_out", batch, key=key, ids=[entry_id], leftOut=[entry_id], note=reason)
        return "again", ""

    # The PC first: a command that cannot start, or no way to the repository, is nobody's failure, not even the
    # failure of the change that named the gate.
    if res.get("no_start"):
        return "stop", (f"batch stopped at {key}: its command could not be started on this PC (log: {res.get('log')}). That is "
                        "the PC, not a change: nobody was left out and the batch is intact, with the lock held. Fix it, then "
                        "run drive again.")
    offline = _pc_offline(cwd)
    culprit = str(res.get("culprit_id") or "").strip()
    if culprit in ids and not offline:
        return leave_out(culprit, f"{key} failed")

    tail = _log_tail(str(res.get("log") or ""))
    slow = _RE_SYNC_GATE_SLOW.findall(tail) if step == "sync" else []
    failed = _RE_SYNC_GATE_FAIL.findall(tail) if step == "sync" else []
    timed_out = bool(slow) or "(over its time limit)" in str(res.get("message") or "")
    gate = tuple(slow[-1]) if slow else tuple(failed[-1]) if failed else None
    label = f"{gate[0]}/{gate[1]}" if gate else key
    sig = f"sync:{label}" if gate else key
    # The speed gate's own verdict (not a crash of it, which prints the same ERROR line in sync_app.py): it ran by
    # itself, timed origin/main beside the batch, and read each slow screen twice more before counting it.
    speed = bool(gate) and gate[1] == SPEED_GATE_REL and not timed_out and _speed_verdict(tail)
    # The speed gate passes at once on a tree with no screen change, so a run of it on main compares nothing.
    runs_alone = bool(gate) and gate[1] not in _NOT_ALONE_GATES
    main_fair = runs_alone and gate[1] != SPEED_GATE_REL
    holder = str(batch.get("holder") or "")
    tag = (batch.get("shell") or batch["lockId"][:8]).replace(".", "_")
    probe = dict(batch.get("probe") or {})
    seen = probe.get("seen") or {}
    same = (seen.get("sig"), seen.get("ids")) == (sig, ids)
    count = int(seen.get("count") or 0) if same else 0
    flakes = int(seen.get("flakes") or 0) if same else 0
    alone_fails = bool(seen.get("aloneFails")) if same else False
    why_again = ""

    def not_judged(what: str, *, trees_are_main: bool = False) -> tuple[str, str]:
        """The PC was on battery at some moment while a check ran to judge this failure (alone, per change on main, or
        on main in these trees): whatever it answered says nothing. Nobody is left out, no main-red mark is written,
        nothing is counted. The trees are main after _check_on_main, so that batch goes back to the line ("next")."""
        say(f"[drive] {label}: this PC ran on battery while {what}: not judged, nobody left out; the batch runs again on AC")
        _log_event("retry", batch, key=key, sig=sig, note=f"on battery while {what}: not judged")
        if trees_are_main:
            abort(cwd, quiet=True)
            return "next", ""
        return "again", ""

    alone_ran = False
    alone_passed: bool | None = None
    if offline:
        count += 1
        if count >= 2:  # noqa: PLR2004
            return "stop", (f"batch stopped at {label} twice while this PC could not reach the repository (offline): no "
                            "change was left out and the batch is intact, with the lock held. Run drive again once the "
                            "network is back.")
        why_again = "this PC cannot reach the repository"
    elif step != "sync" and retries >= 1:
        count += 2  # lead ran it a second time before it stopped (static checks too: they carry retry like the rest)
    elif speed:
        count, alone_fails = 2, True
    elif runs_alone and not timed_out:
        with _PowerWatch() as pw_alone:
            verdict = _gate_alone(cwd, app, gate[0], gate[1], holder=holder, tag=f"{tag}-again")[0]
        if pw_alone.seen:
            return not_judged("the gate ran alone on the batch")
        if verdict == "fail":
            alone_ran, alone_passed = True, False
            count, alone_fails = 2, True
        elif verdict == "pass":
            alone_ran, alone_passed = True, True
            flakes += 1
            count = 2 if flakes > FLAKE_RERUNS_PER_BATCH else 0  # noqa: PLR2004
            why_again = "it passes when run alone on this same batch"
        else:
            count += 1
            why_again = "it could not be run alone"
    else:
        count += 1
        why_again = "it ran out of time" if timed_out else "seen once"
    probe["seen"] = {"sig": sig, "ids": ids, "count": count, "flakes": flakes, "aloneFails": alone_fails}
    if count < 2:  # noqa: PLR2004
        if probe.get("peeled") and probe.get("sig") == sig:
            # The check was now seen to fail WITHOUT the changes set aside as well. Should it pass on the next run,
            # that pass no longer singles them out: they are marked to go first next time, nobody is left out.
            probe["confirmed"] = False
        _write_local_json(cwd, BATCH_FILE, dict(batch, probe=probe))
        say(f"[drive] {label} failed ({why_again}): running the step again before anything is decided")
        _log_event(
            "retry", batch, key=key, sig=sig, note=why_again,
            failedGate=(label if gate else None),
            retryPassed=(alone_passed if alone_ran else None),
        )
        return "again", ""

    was_aside = list(probe.get("peeled") or []) if probe.get("sig") == sig else []
    cleared = list(probe.get("cleared") or []) if probe.get("sig") == sig else []
    if was_aside:
        for e in was_aside:  # not the cause: no longer first in turn to be set aside
            _set_fields(cwd, e["id"], {"probeHint": None}, only_if=lambda x: x.get("state") == "waiting" and x.get("probeHint"))
        cleared += [e["id"] for e in was_aside]
        say(f"[drive] {label} still fails without {', '.join(e['id'] for e in was_aside)}: not the cause, still waiting")
        _log_event("cleared", batch, sig=sig, ids=[e["id"] for e in was_aside])
    hint_only = timed_out or (bool(gate) and gate[1] == SPEED_GATE_REL and not speed)
    probe = {"sig": sig, "label": label, "confirmed": not hint_only, "aloneFails": alone_fails, "peeled": [], "units": 0,
             "cleared": cleared, "seen": probe["seen"]}

    # Only a gate seen to fail by itself on the batch: one that fails inside sync_app.py alone says nothing by itself.
    if gate and alone_fails and gate[1] not in _NON_ISOLATABLE_GATES and len(entries) > 1:
        main_red: list[str] = []
        with _PowerWatch() as pw_iso:
            iso_id = _isolate_sync_gate_culprit(cwd, app, entries, gate[0], gate[1], main_red=main_red)
        if pw_iso.seen:
            return not_judged("each change was tried alone on main")
        if iso_id:
            return leave_out(iso_id, f"{label} failed (isolated)")
        if main_red and _set_gate_aside(batch, label, key=key, sig=sig, ids=ids, say=say,
                                        how="run twice in a clean worktree at origin/main, no waiting change in it"):
            # The batch is whole and its trees untouched: the step is run again, and sync_app.py leaves the gate out.
            _write_local_json(cwd, BATCH_FILE, dict(batch, probe={}))
            return "again", ""
    units = _share_groups(cwd, app, entries)
    if len(units) == 1:
        if speed:
            on_main, how = "pass", " (the speed gate times main beside it)"
        elif hint_only:
            # Ran out of time, or the speed gate failed without its verdict: main passing later (the browser slot is
            # free by then, or main has no screen change to time) would not be the same test. Nobody is judged on it.
            on_main, how = "unknown", ""
        else:
            with _PowerWatch() as pw_main:
                on_main = _check_on_main(cwd, app, batch, res, gate if (alone_fails and main_fair) else None)
            how = " (main passes it alone)"
            if pw_main.seen and step in POWER_STEPS:   # a static check answers the same on battery: judged as usual
                return not_judged("the check ran on main", trees_are_main=True)
        if on_main == "pass":
            return leave_out(units[0][-1]["id"], f"{label} failed{how}")
        base = batch.get("base") or {}
        mark = {"sig": sig, "label": label, "at": RL._iso(RL._now()), "site": base.get("site"), "app": base.get("app")}
        if on_main == "fail" and gate and _set_gate_aside(batch, label, key=key, sig=sig, ids=ids, say=say,
                                                          how="run twice in this worktree with no waiting change in the tree"):
            abort(cwd, quiet=True)  # the trees are main, not the batch (_check_on_main): it goes back and is led again
            return "next", ""
        if on_main == "fail":
            _write_local_json(cwd, MAIN_RED_FILE, mark)
            _log_event("main_red", batch, key=key, sig=sig, ids=ids)
            abort(cwd, quiet=True)
            return "stop", (f"{label} fails on main itself (run twice in this worktree with no waiting change in the tree), "
                            f"so no change was left out: {', '.join(ids)} went back to the line and the release lock is "
                            f"free. Fix main or this PC first; drive --auto-drop leads nothing for {MAIN_RED_HOLD_MIN} min "
                            "unless a main moves.")
        until = RL._iso(RL._now() + dt.timedelta(minutes=ALONE_HOLD_MIN))
        for e in entries:
            # Held (_hold_order): passed over, then taken beside a change it has not failed with yet, where it is set
            # aside first (probeHint) and the batch can tell them apart.
            failed_with = sorted(set((e.get("hold") or {}).get("with") or []) | set(cleared) | (set(ids) - {e["id"]}))
            _set_fields(cwd, e["id"], {"probeHint": {"sig": sig, "at": mark["at"]},
                                       "hold": {"until": until, "sig": sig, "label": label, "with": failed_with,
                                                "by": holder, "at": mark["at"]}},
                        only_if=lambda x: x.get("state") == "waiting")
        say(f"[drive] {label} failed twice for {', '.join(ids)} alone and cannot be compared with main here: nobody is left "
            f"out. Held: the line goes on past it, and it is led again beside another change (alone at {until} at the latest)")
        _log_event("held", batch, key=key, sig=sig, ids=ids)
        abort(cwd, quiet=True)
        return "next", ""
    picked = _pick_peel(units)
    aside = [e for u in picked for e in u]
    probe.update(peeled=[_slim(e) for e in aside], units=len(picked))
    say(f"[drive] {label} failed for the batch as a whole: setting aside {', '.join(e['id'] for e in aside)} (still "
        "waiting, nothing decided) and trying the rest")
    _log_event("set_aside", batch, key=key, sig=sig, ids=[e["id"] for e in aside])
    _peel(cwd, [e["id"] for e in aside], probe=probe, quiet=quiet)
    return "again", ""


RECHECK_LOG_DIR_ENV = "ISABI_TICKET_RUN_LOG_DIR"   # where re-check runs log (default ~/.theo/isabi-ticket-runs, as THEO's)


def _spawn_recheck(cwd: Path, entry_id: str, *, by: str) -> tuple[bool, str]:
    """Start `ticket --id <entry> --recheck` in the background, detached like ship's lead (it outlives drive and the
    host's restarts of it). (started, log path or why not). Never raises."""
    raw = (os.environ.get(RECHECK_LOG_DIR_ENV) or "").strip()
    logs = Path(raw) if raw else Path.home() / ".theo" / "isabi-ticket-runs"
    try:
        logs.mkdir(parents=True, exist_ok=True)
        log_path = logs / f"{re.sub(r'[^A-Za-z0-9_.-]+', '-', entry_id)[:80]}.log"
        argv = [sys.executable, str(Path(__file__).resolve()), "ticket", "--id", entry_id, "--recheck", "--by", by[:80]]
        env = dict(os.environ, PYTHONUNBUFFERED="1")
        for k in (LEAD_RESULT_ENV, _DRIVE_EXACT_FIRST_ENV, _DRIVE_SCOPED_FIRST_ENV):
            env.pop(k, None)
        kwargs: dict = {"cwd": str(cwd), "stdin": subprocess.DEVNULL, "stderr": subprocess.STDOUT, "close_fds": True, "env": env}
        with open(log_path, "a", encoding="utf-8") as log_fh:
            log_fh.write(f"[drive] {RL._iso(RL._now())}: {by} checks {entry_id} again on main as it is now, before the "
                         f"lock: python build/release_batch.py {' '.join(argv[2:])}\n")
            log_fh.flush()
            if os.name == "nt":
                try:
                    subprocess.Popen(argv, stdout=log_fh, creationflags=_ship_lead_flags(True), **kwargs)
                except OSError:
                    subprocess.Popen(argv, stdout=log_fh, creationflags=_ship_lead_flags(False), **kwargs)
            else:
                subprocess.Popen(argv, stdout=log_fh, start_new_session=True, **kwargs)
        return True, str(log_path)
    except OSError as exc:
        return False, f"it could not be started ({exc})"


_REFRESH_HELD: dict[str, str] = {}   # entry id -> since when (UTC) this process holds off for its check before the lock


def _exact_drive_step(cwd: Path, app: Path, waiting: list[dict], *, holder: str, say, flush_window: bool = False,
                      max_changes: int | None = None, via: str = "drive") -> str:
    """Rule 3 of "checked before the lock": what drive does before it leads, and what a session's own ship does at its
    turn, before its take (`via` "ship"). "lead": lead now (a change is ready, or the first change cannot be checked
    again here, or has been EXACT_RECHECK_MAX times: it goes through the line as before). "wait": the change this take
    would lead is being checked again on main as it is now (started here now, or running already, here or on another
    PC); nothing is led for it until that ends. Never raises: "lead" when unsure.
    A change joined from this worktree is read like any other (owner 2026-12-19: a --solo change shipped from its own
    worktree went under the lock 15 h after its checks, and every check ran again there). With such a change in line
    the take here leads what _solo_rule and _pick_batch give it, so that is what is read: one change is checked like the
    first in line; several are a batch no preflight has checked, led as before."""
    try:
        now = RL._now()
        fresh = _hold_pick(cwd, app, waiting, flush_window=flush_window, now=now)
        if not fresh:
            return "lead"
        for repo in (cwd, app):   # main as it is now: a ticket's main newer than this copy would read as moved past
            _fetch_main(repo)
        own_ids = set(_local_json(cwd, JOINED_FILE))
        _groups, solo_ids = _solo_group_ids(cwd, app, fresh)
        mains = _main_shas(cwd, app)
        line_now = read_line(cwd)

        def window_free(e: dict) -> bool:
            return flush_window or (os.environ.get(FLUSH_WINDOW_ENV) or "").strip() == "1" or not is_window_held(e, now=now)

        if any(e["id"] in own_ids for e in fresh):
            pool, solo, _notes = _solo_rule(cwd, app, fresh, own_ids)
            picked = list(pool) if solo else _pick_batch(cwd, app, pool, batch_cap(max_changes, len(fresh)))[0]
            if any(_recheck_in_flight(_find(line_now, e["id"]) or {}, now=now) for e in picked):
                say(f"[{via}] a selected change is being checked. Waiting outside the lock.")
                return "wait"
            if len(picked) != 1 or _held(picked[0], now=now) or not window_free(picked[0]):
                return "lead"
            head = picked[0]
        else:
            if _select_exact_first(cwd, app, line_now, fresh, solo_ids=solo_ids, own_ids=own_ids,
                                   flush_window=flush_window, now=now) is not None:
                return "lead"
            head = next((e for e in fresh if not _held(e, now=now) and window_free(e)), None)
            if head is None:
                return "lead"
        head = _find(line_now, head["id"]) or {}   # as the line has it now: a mark is written on this very reading
        if head.get("state") != "waiting":
            return "lead"
        if _supervised(head):
            return "lead"  # the driver checks the original proof and trees. Never replace the ticket on a new main.
        t = head.get("ticket")
        if not isinstance(t, dict) or t.get("waived"):
            return "lead"   # the owner's --no-ticket word: there is no preflight to run again
        cat, why = _exact_ready_cat(cwd, app, head, mains, now=now)
        run = _ticket_run(head)
        rc = head.get("recheck") if isinstance(head.get("recheck"), dict) else {}
        n = int(rc.get("n") or 0)
        log_as = {"lockId": "", "holder": holder, "version": ""}

        def hold() -> str:
            _REFRESH_HELD.setdefault(head["id"], RL._iso(now))
            return "wait"

        def go(how: str) -> str:
            """Lead. When this process held off for this change, the batch log says from when to when, and how it ended
            (a fixed word, never a message)."""
            held_at = _REFRESH_HELD.pop(head["id"], "")
            if held_at:
                _log_event("recheck_resume", log_as, ids=[head["id"]], heldAt=held_at, resumedAt=RL._iso(now), cat=how,
                           n=n, via=via, runner=RUNNER_HASH)
            return "lead"

        if not why:
            if _recheck_in_flight(head, now=now):
                return hold()
            return go("ready")   # ready, yet not picked (a session's own change in line, a solo rule): the line decides

        def age_s(iso: str) -> float | None:
            at = RL._parse_iso(str(iso or ""))
            if at is None:
                return None
            at = at if at.tzinfo is not None else at.replace(tzinfo=dt.timezone.utc)
            cur = now if now.tzinfo is not None else now.replace(tzinfo=dt.timezone.utc)
            return (cur - at).total_seconds()

        if _ticket_run_live(run):
            run_age = age_s(str(run.get("at") or ""))
            if run_age is not None and run_age > EXACT_RECHECK_WAIT_MAX_S:
                # A check that queued for the host slot behind other preflights can run on for hours: the line does
                # not wait for it past this; the change goes through as before, and the check's ticket still counts.
                say(f"[{via}] {head['id']} has been checked for {run_age / 60:.0f} min, {_ticket_run_text(run)}: the line "
                    "leads as before instead of waiting longer")
                return go("wait_cap")
            say(f"[{via}] {head['id']} is being checked on main as it is now, {_ticket_run_text(run)}: nothing is led "
                "for it until that ends")
            return hold()
        started_age = age_s(str(rc.get("at") or "")) if n else None
        if started_age is not None and -60 <= started_age < EXACT_RECHECK_START_GRACE_S and not (  # noqa: PLR2004
                run and str(run.get("at") or "") >= str(rc.get("at") or "")):
            # Started here moments ago, and its process has not marked the entry yet (Python, the line, a fetch).
            say(f"[{via}] {head['id']}: its check before the lock was started {started_age:.0f} s ago and is starting up")
            return hold()
        if n >= EXACT_RECHECK_MAX:
            # Counted per entry and never set back: a main that keeps moving (three releases put first, one after the
            # other) costs this change EXACT_RECHECK_MAX checks, then it is led as before, every check under the lock.
            return go("recheck_cap")
        if n and run and run.get("recheck") and run.get("ended") and str(run.get("at") or "") >= str(rc.get("at") or "") \
                and str(run.get("state") or "") in ("REFUSED", "ERROR", "CLASH"):
            return go("recheck_stopped")   # the last re-check could not run here (its branch moved, a clash, a fault)
        mark = {"n": n + 1, "at": RL._iso(now), "by": holder[:80], "pc": socket.gethostname(),
                "main": {k: str(mains.get(k) or "") for k in ("app", "site")}, "why": why[:200], "cat": cat, "via": via}
        # Written only on the entry exactly as it was read above (_recheck_snapshot): the mark and run it had, its
        # commits, gates and ticket. _set_fields reads the entry again at each try, so a mark another session wrote in
        # between (the same re-check, counted from the same reading) makes this one give way instead of counting it
        # again and starting a second process within EXACT_RECHECK_START_GRACE_S.
        snap = _recheck_snapshot(head)
        cur = _set_fields(cwd, head["id"], {"recheck": mark}, only_if=lambda x: _recheck_snapshot(x) == snap)
        if cur is None:
            again = _find(read_line(cwd), head["id"])
            if again is None or again.get("state") != "waiting":
                return go("gone")
            # It is not as it was read: another session marked or started its check, its ticket or commits changed, or
            # the line kept moving. Nothing is started from here; the next look reads it as it is then.
            say(f"[{via}] {head['id']} changed while its check before the lock was being asked for (another session "
                "asked first, or its entry moved): nothing is started here; looking again")
            return hold()
        ok, where = _spawn_recheck(cwd, head["id"], by=holder)
        if not ok:
            with contextlib.suppress(RL.LockError, OSError):
                _set_fields(cwd, head["id"], {"recheck": dict(mark, n=EXACT_RECHECK_MAX, failed=where[:200])},
                            only_if=lambda x: (x.get("recheck") or {}).get("at") == mark["at"])
            say(f"[{via}] {head['id']} could not be checked again before the lock ({where}): it goes through the line as before")
            return go("spawn_failed")
        # `discarded`: checks of this change asked for before this one, none of which left it ready.
        _log_event("recheck", log_as, ids=[head["id"]], note=f"{n + 1} of {EXACT_RECHECK_MAX}: {cat}", cat=cat, n=n + 1,
                   discarded=n, requestedAt=mark["at"], via=via, runner=RUNNER_HASH)
        say(f"[{via}] {head['id']} is checked again on main as it is now, before the lock ({n + 1} of {EXACT_RECHECK_MAX}: "
            f"{why}); log {where}")
        return hold()
    except (RL.LockError, BatchError, OSError, ValueError, TypeError):
        return "lead"


def drive(cwd: Path = ISABI_ROOT, *, holder: str, max_changes: int | None = None, batches: int = 0,
          wait_s: int = DRIVE_WAIT_S, idle_s: int = 0, poll_s: int = POLL_S, stopped_sessions: bool = False,
          retries: int = 1, auto_drop: bool = False, quiet: bool = False, flush_window: bool = False,
          full_gates: bool = False, scoped_first: bool | None = None, exact_first: bool | None = None) -> tuple[str, str]:
    """Lead batch after batch until the line is empty: the lock never sits free while changes wait. One driver session
    per line is enough; any other session still leads when its own turn comes (the lock decides). With `auto_drop=True`,
    a failure before the deploy leaves out only the change shown to cause it, and nobody when none is (_auto_recover),
    and drive carries on; a batch that lead stopped before its deploy because a main moved under it goes back to the
    line whole and the next batch is led, MOVED_BACK_MAX in a row at most (_give_back_moved). Returns:
    EMPTY    nothing is waiting any more
    HELD     only held changes wait (_hold_order): nothing to lead until another change joins or a hold runs out.
             Not a failure, but the command ends non-zero like one, so a host that restarts drive waits its usual
             pause instead of starting it again at once, and still starts it as soon as the line changes.
    DONE     --batches N reached
    WAITING  another session has been releasing for wait_s (run drive again)
    FAILED   a batch stopped at a failing step with the lock held (see lead), or could not be led"""
    holder = holder.strip()
    if not holder:
        raise BatchError("--holder is needed (who drives the line)")
    batch_cap(max_changes)
    _micro_lane_max_bypass()
    app = app_root(cwd)
    shipped: list[dict] = []
    nothing = busy = auto_drops = post_commit_reruns = 0
    wait_from: float | None = None
    idle_from: float | None = None
    shown = ""

    def say(text: str) -> None:
        nonlocal shown
        if not quiet and text != shown:
            print(text, flush=True)
            shown = text

    def tally() -> str:
        if not shipped:
            return "no batch shipped by this run"
        return (f"{len(shipped)} batch{'es' if len(shipped) != 1 else ''} shipped by this run ("
                + ", ".join((("v" + b["version"]) if b.get("version") else "no shell change") + f": {len(b.get('entries') or [])}"
                            for b in shipped) + " changes)")

    while True:
        try:
            lock_sha, lock = RL.read_remote_lock(cwd)
            own = _own_batch(cwd, lock_sha, lock)
            if own and own[0] == "LEADER" and auto_drop and _give_back_held(cwd, say=say):
                post_commit_reruns = auto_drops = 0
                continue
            if own and own[0] == "LEADER" and auto_drop and _trees_off(_local_json(cwd, BATCH_FILE) or {}):
                # A command that rewrites the trees was cut off (_trees_off): they are not the batch on record.
                say(f"[drive] {_trees_off(_local_json(cwd, BATCH_FILE) or {})}: giving the batch back to the line")
                abort(cwd, quiet=quiet)
                continue
            if own and own[0] != "LEADER":
                if own[0] == "HALF_FORMED" and auto_drop:
                    say("[drive] clearing dead HALF_FORMED batch before continuing")
                    abort(cwd, quiet=quiet)
                    continue
                capped = _cap_lock_ttl_on_predeploy_fail(cwd, step="half_formed") if own[0] == "HALF_FORMED" else None
                note = f" (lock TTL capped to {capped} min)" if capped is not None else ""
                return "FAILED", own[1] + note + " " + tally() + "."
            if not own and auto_drop:
                # A batch on record here whose lock is gone (this PC stopped mid-batch, the lock ran out, another
                # session took the line over and shipped or re-led the changes): `lead` would refuse it for ever
                # ("the release lock is no longer this batch's ... run abort here"; 2026-12-01, the host driver's
                # first start after the line reopened). Its changes are in the line, so the record is cleared and
                # drive carries on. Never when that batch had deployed: live may be ahead of main, a person looks.
                lost = _local_json(cwd, BATCH_FILE)
                if lost:
                    led = _local_json(cwd, LEAD_FILE) or {}
                    lost_name = f"v{lost.get('shell')}" if lost.get("shell") else "(no shell change)"
                    if lock_sha and lock.get("lockId") == lost.get("lockId"):
                        # The lock is still this batch's, but this worktree no longer reads as its holder (its token
                        # file was lost): clearing the record would leave a lock nobody tracks.
                        return "FAILED", (f"batch {lost_name} on record here still has its release lock ({RL.describe(lock)}), "
                                          "but this worktree no longer holds the lock's token. Wait for the lock to run out, "
                                          f"or release it by hand (release_lock.py release --force), then run abort here. {tally()}.")
                    same_led = led.get("lockId") == lost.get("lockId")
                    led_done = (led.get("done") or []) if same_led else []
                    # A deploy command that was started may have uploaded, though the step is not among the done ones:
                    # it failed after its upload (the live check runs last), or the PC stopped while it ran. lead
                    # writes `deployStarted` right before it starts that command, never for a deploy it refused.
                    deploy_tried = same_led and bool(led.get("deployStarted"))
                    if ("deploy" in led_done or deploy_tried) and "push:site" not in led_done:
                        # Deployed and not (all) pushed. Once push:site is done everything is on main and only `done`
                        # was missing: that record is safe to clear.
                        if lost.get("reviewedHeads"):
                            _publication_stop(lost, "push_uncertain" if "deploy" in led_done else "deploy_uncertain")
                        return "FAILED", (f"this worktree has batch {lost_name} on record, deployed from here and not pushed, "
                                          "and its release lock is gone: live may be ahead of main. Check live against main "
                                          f"(release_lock.py status), push or deploy again as needed, then run abort here. {tally()}.")
                    how = "after it was pushed to main" if "push:site" in led_done else "before it deployed"
                    say(f"[drive] batch {lost_name} on record here lost its release lock {how} "
                        f"({RL.describe(lock) if lock_sha else 'nobody holds it now'}): clearing the record; its changes "
                        "are in the line")
                    abort(cwd, quiet=True)
                    _write_local_json(cwd, LEAD_FILE, None)
                    if _local_json(cwd, BATCH_FILE):   # the file could not be removed: never round and round on it
                        return "FAILED", (f"the record of batch {lost_name}, whose release lock is gone, could not be removed "
                                          f"({RL.git_dir(cwd) / BATCH_FILE}): delete that file, then run drive again. {tally()}.")
                    _log_event("lost_lock", lost, ids=[e.get("id") for e in lost.get("entries") or []])
                    continue
            if not own:
                if stopped_sessions:
                    for e in _adopt_stopped(cwd, holder):
                        say(f"[drive] kept in line for its quiet session: {e['id']} ({e.get('holder')}: {str(e.get('summary') or '')[:80]})")
                waiting = _waiting(read_line(cwd))
                if not waiting:
                    idle_from = _mono() if idle_from is None else idle_from
                    if _mono() - idle_from >= max(0, idle_s):
                        _maybe_spawn_post_sweep(cwd)
                        return "EMPTY", f"nothing is waiting in the line; {tally()}."
                    say(f"[drive] the line is empty; watching it for {int(idle_s - (_mono() - idle_from))} s more")
                    _sleep(max(0, poll_s))
                    continue
                idle_from = None
                if lock_sha and not RL.is_expired(lock, RL.TAKEOVER_GRACE_MIN):
                    wait_from = _mono() if wait_from is None else wait_from
                    if _mono() - wait_from >= max(0, wait_s):
                        return "WAITING", (f"{len(waiting)} waiting, and the release lock is {RL.describe(lock)}; {tally()}. "
                                           "Run drive again to keep going.")
                    say(f"[drive] {len(waiting)} waiting; another session is releasing: {RL.describe(lock)}")
                    _sleep(max(0, poll_s))
                    continue
                if _on_battery():
                    # No batch on battery (browser suites time out), and no set-aside gate tried on main either (a
                    # browser gate failing on battery would stay set aside): the lock stays free for another PC.
                    # Asked before _hold_pick, which fetches both repositories.
                    wait_from = _mono() if wait_from is None else wait_from
                    if _mono() - wait_from >= max(0, wait_s):
                        return "WAITING", (f"{len(waiting)} waiting, and this PC has been on battery for "
                                           f"{(_mono() - wait_from) / 60:.0f} min: no batch is taken on battery. "
                                           f"{tally()}. Run drive again on AC.")
                    say(f"[drive] {len(waiting)} waiting; this PC runs on battery: no batch is taken until it is on AC")
                    _sleep(max(0, poll_s))
                    continue
                if not _hold_pick(cwd, app, waiting, flush_window=flush_window, record_holds=True):
                    if any(_supervised(e) and not _held(e) and not is_window_held(e) for e in waiting):
                        return "HELD", ("Supervised release held. Check the original host, review expiry, main revisions "
                                        "and shared commits. Reconcile before resubmitting.")
                    windowed_held = [e for e in waiting if _has_ticket(e) and is_window_held(e)]
                    if windowed_held and not any(_has_ticket(e) and not _held(e) and not is_window_held(e) for e in waiting):
                        earliest = min((str(e.get("windowAfter") or "") for e in windowed_held if e.get("windowAfter")), default="?")
                        return "HELD", (f"{len(windowed_held)} windowed polish change(s) waiting until {earliest} Asia/Beirut window "
                                        f"(or next urgent batch; pass --flush-window to ship now). {tally()}.")
                    until = min((str((e.get("hold") or {}).get("until") or "") for e in waiting if _held(e)), default="?")
                    unticketed = [e for e in waiting if not _has_ticket(e)]
                    if unticketed and not any(_held(e) for e in waiting):
                        rest = ("" if len(unticketed) == len(waiting) else
                                "; the others are built on one of those and wait with it")
                        return "HELD", (f"{len(waiting)} waiting, none can be led now: {len(unticketed)} without an entry "
                                        "ticket yet (each session runs python build/release_batch.py preflight for its "
                                        f"change, then joins again; places are kept; see status){rest}. {tally()}.")
                    return "HELD", (f"{len(waiting)} waiting, none can be led now: held changes (each failed a shared check "
                                    "twice with nothing to compare it with; nobody was left out; see status) and any change "
                                    f"built on one wait until another change joins, or {until} at the latest. {tally()}.")
                if auto_drop:
                    _recheck_gates_set_aside(cwd, app, say)
                red = _main_red_note(cwd, app) if auto_drop else ""
                if red:
                    return "FAILED", f"{red} {len(waiting)} waiting; {tally()}."
                if _exact_first_enabled(explicit=exact_first, default=True) and \
                        _exact_drive_step(cwd, app, waiting, holder=holder, say=say, flush_window=flush_window,
                                          max_changes=max_changes) == "wait":
                    # Phase 6 rule 3: the first change is checked again on main as it is now, outside the lock. Waited
                    # out on drive's own clock; the check runs on by itself, and the next drive leads it once ready.
                    wait_from = _mono() if wait_from is None else wait_from
                    if _mono() - wait_from >= max(0, wait_s):
                        return "WAITING", (f"{len(waiting)} waiting; the first is being checked again on main as it is now, "
                                           f"before the lock (the release lock stays free meanwhile); {tally()}. Run drive "
                                           "again to keep going.")
                    _sleep(max(0, poll_s))
                    continue
                say(f"[drive] {len(waiting)} waiting and nothing is releasing: leading the next batch "
                    f"(up to {batch_cap(max_changes, len(waiting)) or 'all'} changes)")
        except RL.LockError as exc:
            if not _is_net_error(str(exc)):
                raise
            wait_from = _mono() if wait_from is None else wait_from
            if _mono() - wait_from >= max(0, wait_s):
                return "WAITING", f"the release line cannot be reached ({str(exc).splitlines()[0][:200]}); {tally()}. Run drive again."
            say(f"[drive] the release line cannot be reached ({str(exc).splitlines()[0][:160]}); trying again")
            _sleep(max(0, poll_s))
            continue
        prev_flush = os.environ.get(FLUSH_WINDOW_ENV)
        prev_full = os.environ.get(FULL_GATES_ENV)
        prev_sf = os.environ.get(_DRIVE_SCOPED_FIRST_ENV)
        eff_sf = _scoped_first_enabled(explicit=scoped_first, default=True, full_gates=full_gates)
        try:
            if eff_sf and _sweep_debt_status(read_line(cwd)).get("forceFull"):
                eff_sf = False
        except Exception:  # noqa: BLE001
            pass
        os.environ[_DRIVE_SCOPED_FIRST_ENV] = "1" if eff_sf else "0"
        prev_ef = os.environ.get(_DRIVE_EXACT_FIRST_ENV)
        os.environ[_DRIVE_EXACT_FIRST_ENV] = "1" if _exact_first_enabled(explicit=exact_first, default=True) else "0"
        if flush_window:
            os.environ[FLUSH_WINDOW_ENV] = "1"
        if full_gates:
            os.environ[FULL_GATES_ENV] = "1"
        try:
            res = _spawn_lead(cwd, holder=holder, max_changes=max_changes, retries=retries)
        finally:
            if prev_ef is None:
                os.environ.pop(_DRIVE_EXACT_FIRST_ENV, None)
            else:
                os.environ[_DRIVE_EXACT_FIRST_ENV] = prev_ef
            if prev_sf is None:
                os.environ.pop(_DRIVE_SCOPED_FIRST_ENV, None)
            else:
                os.environ[_DRIVE_SCOPED_FIRST_ENV] = prev_sf
            if flush_window:
                if prev_flush is None:
                    os.environ.pop(FLUSH_WINDOW_ENV, None)
                else:
                    os.environ[FLUSH_WINDOW_ENV] = prev_flush
            if full_gates:
                if prev_full is None:
                    os.environ.pop(FULL_GATES_ENV, None)
                else:
                    os.environ[FULL_GATES_ENV] = prev_full
        state = res.get("state")
        if state not in ("BUSY", "BATTERY"):
            wait_from, busy = None, 0
        if state == "BATTERY":
            # Nothing failed and nobody was left out: no batch was taken, or the batch went back to the line after
            # waiting for AC. The loop above waits for AC (on the same clock as any wait) before the next one.
            say(f"[drive] {res.get('message')}")
            wait_from = _mono() if wait_from is None else wait_from
            if _mono() - wait_from >= max(0, wait_s):
                return "WAITING", f"{res.get('message')} {tally()}. Run drive again on AC."
            _sleep(max(0, poll_s))
            continue
        if state == "SHIPPED":
            nothing = 0
            auto_drops = 0
            post_commit_reruns = 0
            _write_local_json(cwd, MOVED_BACK_FILE, None)   # a batch shipped: give-backs for a moved main count from 0
            shipped.append(res)
            if batches and len(shipped) >= batches:
                return "DONE", f"{tally()}; stopped after {batches} as asked."
        elif state == "NOTHING":
            auto_drops = 0
            nothing += 1  # everything picked was left out or is live already: those entries no longer wait
            if nothing >= 3:
                return "FAILED", f"three batches in a row had nothing to release though changes wait: run status. {tally()}."
        elif state == "BUSY":
            # Another session took the lock between the look above and the take: wait for it like any release, on the
            # same clock (wait_s) and never without end.
            busy += 1
            wait_from = _mono() if wait_from is None else wait_from
            if busy >= DRIVE_BUSY_MAX or _mono() - wait_from >= max(0, wait_s):
                return "WAITING", f"another session keeps taking the release lock first ({res.get('message')}); {tally()}. Run drive again."
            say(f"[drive] {res.get('message')}")
            _sleep(max(0, poll_s))
        else:
            step = str(res.get("step") or "")
            moved_note = ""
            if auto_drop and state == "FAILED" and _give_back_held(cwd, say=say):
                post_commit_reruns = auto_drops = 0
                continue
            if auto_drop and state == "FAILED" and res.get("main_moved"):
                # Ahead of the run-on below: a main that moved stays moved, so running the deploy again only meets it
                # again. Nothing of the batch live: it goes back to the line and the next one is led (_give_back_moved).
                gave, moved_note = _give_back_moved(cwd, res, say=say)
                if gave:
                    post_commit_reruns = auto_drops = 0
                    continue
            if state != "SHIPPED" and step not in POST_COMMIT_STEPS:
                post_commit_reruns = 0
            if (auto_drop and state == "FAILED" and step in POST_COMMIT_STEPS and not res.get("no_start")
                    and post_commit_reruns < POST_COMMIT_RERUNS_PER_BATCH):
                # The batch passed every check and stopped at the deploy or a push: a host that answered with an
                # error, a network blip. Its bundle may already be live while main does not have it, so standing still
                # is the worst place to be (2026-12-01, v19.6.502: live and unpushed for 20 minutes). The steps from
                # here on are safe to repeat (the deploy uploads the same committed bundle, a push is a fast-forward),
                # so the step is run again once after a wait; lead carries on from it. A second failure stops drive.
                post_commit_reruns += 1
                why_again = (f"batch stopped at {res.get('key') or step} after every check had passed: running that step "
                             f"again in {POST_COMMIT_RERUN_WAIT_S} s ({post_commit_reruns} of {POST_COMMIT_RERUNS_PER_BATCH})")
                say(f"[drive] {why_again}")
                _log_event("retry", _local_json(cwd, BATCH_FILE) or {}, step=step, key=str(res.get("key") or step),
                           note=why_again)
                _sleep(POST_COMMIT_RERUN_WAIT_S)
                continue
            if auto_drop and auto_drops < MAX_AUTO_DROPS_PER_BATCH:
                try:
                    did = _auto_recover(cwd, app, res, retries=retries, say=say, quiet=quiet)
                except RL.LockError:
                    did = None
                if did and did[0] in ("again", "next"):  # next: that batch went back to the line, on to another
                    auto_drops = 0 if did[0] == "next" else auto_drops + 1
                    continue
                if did:
                    capped = _cap_lock_ttl_on_predeploy_fail(cwd, step=str(res.get("step") or ""))
                    note = f" (lock TTL capped to {capped} min)" if capped is not None else ""
                    return "FAILED", f"{did[1]}{note} {tally()}."
            capped = _cap_lock_ttl_on_predeploy_fail(cwd, step=str(res.get("step") or ""))
            msg = str(res.get("message") or "lead failed")
            if capped is not None:
                new_msg, n_sub = re.subn(r"\(\d+ min left\)", f"({capped} min left; capped by drive)", msg, count=1)
                msg = new_msg if n_sub else f"{msg} (lock TTL capped to {capped} min)"
            if moved_note:
                msg = f"{msg} {moved_note}"
            return "FAILED", f"{msg} {tally()}."


# -------------------------------------------------------------------------------------- post-deploy idle full sweep

def _post_sweep_dir() -> Path:
    raw = (os.environ.get(POST_SWEEP_DIR_ENV) or "").strip()
    return Path(raw) if raw else (Path.home() / ".theo" / "release-post-sweep")


def _post_sweep_pid_alive(sweep_dir: Path) -> bool:
    pid_file = sweep_dir / "post-sweep.pid"
    if not pid_file.is_file():
        return False
    try:
        doc = json.loads(pid_file.read_text(encoding="utf-8"))
        pid = int(doc.get("pid") or 0)
    except (OSError, ValueError, TypeError):
        return False
    return bool(doc.get("host") == socket.gethostname() and pid and pid != os.getpid() and _pid_alive(pid))


def _maybe_spawn_post_sweep(cwd: Path) -> bool:
    """Host-idle `theo-hub` scheduler owns `post-sweep --if-idle` by default; legacy self-spawn runs only when opted in."""
    if (os.environ.get(POST_SWEEP_ENV) or "").strip().lower() not in ("spawn", "1", "true", "auto"):
        return False
    if RL._release_backend(cwd) != "cloudflare" or os.environ.get("ISABI_RELEASE_LIVE_SHELL"):
        return False
    if _lead_exec is not _ORIG_LEAD_EXEC or _on_battery():
        return False
    sweep_dir = _post_sweep_dir()
    if _post_sweep_pid_alive(sweep_dir):
        return False
    log_path = Path.home() / ".theo" / "isabi-post-sweep.log"
    try:
        log_path.parent.mkdir(parents=True, exist_ok=True)
        kwargs: dict = {"cwd": str(cwd), "stdin": subprocess.DEVNULL, "close_fds": True}
        if os.name == "nt":
            kwargs["creationflags"] = subprocess.DETACHED_PROCESS | subprocess.CREATE_NO_WINDOW
        else:
            kwargs["start_new_session"] = True
        with open(log_path, "a", encoding="utf-8") as log_fh:
            subprocess.Popen(
                [sys.executable, str(Path(__file__).resolve()), "post-sweep", "--if-idle"],
                stdout=log_fh,
                stderr=subprocess.STDOUT,
                **kwargs,
            )
        return True
    except OSError:
        return False


def _quiet_host_active() -> bool:
    """True when Quiet Host mode is enabled on this PC (never cached across yield checks)."""
    try:
        BL._quiet_cache.clear()
        return bool(BL.is_quiet_host_active(probe_disk=True))
    except Exception:  # noqa: BLE001
        return False


def _write_post_sweep_result(result_file: str | Path | None, payload: dict) -> None:
    if not result_file:
        return
    try:
        p = Path(result_file)
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_name(f"{p.name}.tmp-{os.getpid()}")
        tmp.write_text(json.dumps(payload) + "\n", encoding="utf-8")
        tmp.replace(p)
    except OSError:
        pass


# Phone notice drill (Release Lanes Phase 5, owner 2026-12-10 "#2"): one urgent post-deploy sweep notice marked DRILL,
# sent to the owner's phone the real way. This writes a request into the folder the THEO host service already watches
# for sweep results; the service turns it into the same alert a failed sweep makes (theo-hub unsaved-work.js
# readReleasePostSweepWatch, buildPostSweepPushPlan), pushes it to every THEO phone like one (remote.js, requireInteraction)
# and writes a receipt. Nothing is written to the release room, so no lane freezes (_sweep_debt_status reads the room
# only), no card shows a failed sweep and nothing is staged.
SWEEP_DRILL_FILE = "drill-notice.json"
SWEEP_DRILL_RECEIPT_FILE = "drill-notice-receipt.json"
SWEEP_DRILL_MAX_AGE_S = 1800   # the service ignores an older request (unsaved-work.js RELEASE_POST_SWEEP_DRILL_MAX_AGE_MS)
SWEEP_DRILL_KEY_PREFIX = "isabi-rel-sweep-drill-"


def sweep_drill(*, wait_s: int = 0, version: str = "", say=print, sleep=time.sleep, clock=time.time) -> tuple[str, str]:
    """Hand the THEO host service one DRILL notice; with `wait_s`, wait for its receipt.
    Answers QUEUED (not waited for), SENT, NOT_SENT (no phone took it) or WAITING (no receipt yet, or an earlier drill
    still waits)."""
    sweep_dir = _post_sweep_dir()
    req_p = sweep_dir / SWEEP_DRILL_FILE
    rec_p = sweep_dir / SWEEP_DRILL_RECEIPT_FILE
    now_s = clock()
    old = _read_json_file(req_p)   # {} when there is none
    try:
        old_age_s = now_s - float(old.get("atMs") or 0) / 1000.0
    except (TypeError, ValueError):
        old_age_s = -1.0
    if old and 0 <= old_age_s < SWEEP_DRILL_MAX_AGE_S:
        return "WAITING", (f"the drill asked for at {old.get('requestedAt')} still waits for the THEO host service "
                           f"({req_p}); is the service running a theo-hub that knows drills? Nothing new was sent.")
    ver = version.strip().lstrip("vV")
    if not ver:
        try:
            ver = live_shell_version()
        except Exception:  # noqa: BLE001 (the title then names "the live build")
            ver = ""
    stamp = time.strftime("%Y%m%dT%H%M%SZ", time.gmtime(now_s))
    key = f"{SWEEP_DRILL_KEY_PREFIX}{stamp}-{os.urandom(3).hex()}"
    doc = {"v": 1, "kind": "drill", "key": key, "versions": [ver] if ver else [], "by": socket.gethostname(),
           "atMs": int(now_s * 1000), "requestedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now_s))}
    sweep_dir.mkdir(parents=True, exist_ok=True)
    tmp = req_p.with_name(f"{req_p.name}.tmp-{os.getpid()}")
    tmp.write_text(json.dumps(doc) + "\n", encoding="utf-8")
    tmp.replace(req_p)
    say(f"[sweep-drill] asked the THEO host service for one DRILL notice ({key}, {req_p}).")
    if wait_s <= 0:
        return "QUEUED", f"{key} waits for the THEO host service; its receipt will be {rec_p}."
    deadline = _mono() + wait_s
    while True:
        rec = _read_json_file(rec_p)
        if rec.get("key") == key:
            try:
                ok_n, dev_n = int(rec.get("ok") or 0), int(rec.get("devices") or 0)
            except (TypeError, ValueError):
                ok_n, dev_n = 0, 0
            if ok_n > 0:
                return "SENT", (f"the THEO host service ({rec.get('by') or '?'}) pushed the DRILL notice to {ok_n} of "
                                f"{dev_n} THEO device(s) at {rec.get('sentAt')}. Check the phone: it should arrive "
                                "and stay on screen until dismissed.")
            return "NOT_SENT", (f"the THEO host service took the drill at {rec.get('sentAt')} but no device accepted the "
                                f"push (0 of {dev_n}; {rec.get('error') or 'no detail'}).")
        if _mono() >= deadline:
            return "WAITING", (f"no receipt from the THEO host service within {wait_s}s. Either the service runs a "
                               "theo-hub that does not know drills yet, or the push went out and its receipt could not "
                               f"be written: check the phone. The request stays for {SWEEP_DRILL_MAX_AGE_S // 60} min "
                               f"({req_p}) and is never pushed twice.")
        sleep(2)


_SHA40_RE = re.compile(r"^[0-9a-f]{40}$")


def _is_git_ancestor(repo: Path, anc: str, desc: str) -> bool:
    if not (_SHA40_RE.match(anc) and _SHA40_RE.match(desc)):
        return False
    return _run(["merge-base", "--is-ancestor", anc, desc], repo, check=False).returncode == 0


_DATA_LANE_LABELS = {"mfg": "Manufacturing", "hsp": "Hospitality", "trd": "Trading", "re": "Real Estate",
                     "hld": "Holding", "ins": "Insurance"}


def _is_data_lane_entry(entry: dict) -> bool:
    """A shipped entry release_data_only.py wrote for a data top-up that ran its lane's checks only."""
    return isinstance(entry, dict) and isinstance(entry.get("dataLane"), dict)


def _data_lane_label(entry: dict) -> str:
    lane = str((entry.get("dataLane") or {}).get("lane") or "")
    return f"data top-up ({_DATA_LANE_LABELS.get(lane, 'sibling industries')})"


def _sweep_failure_notice(pin_entries: list[dict], culprit: dict | None, failed_gate: str) -> tuple[str, str]:
    """(revert command, note) of a failed post-deploy sweep. A data top-up that went out in a data lane
    (release_data_only.py, Release Lanes Phase 7) is never rolled back through the code line: its rows are in D1 and
    R2, not only in git. When the releases blamed are data top-ups only, no command is offered and the note says
    what puts it right: the corrected data (or check) released through the code line, whose full run clears the
    freeze (done(), Phase 4 rule 1); the data lanes stay closed while the sweep stands failed."""
    culprit_ids = {str(x) for x in ((culprit or {}).get("entryIds") or ())}
    blamed = [ge for ge in pin_entries if ge["id"] in culprit_ids] if culprit_ids else list(pin_entries)
    if blamed and all(_is_data_lane_entry(ge) for ge in blamed):
        return "", (f"{_data_lane_label(blamed[0])} at {failed_gate}: no automatic rollback; correct the data or the "
                    "check and release it through the code line (a full release clears the freeze)")
    if culprit and culprit.get("entryIds"):
        return (f"python build/release_batch.py revert-culprit --entry {culprit['entryIds'][0]} --solo",
                f"culprit v{culprit['version'] or '?'} at {failed_gate}")
    return ("python build/release_batch.py revert-culprit --from-failed-sweep --solo",
            f"culprit v{culprit['version'] or '?'} at {failed_gate}" if culprit else f"post-deploy sweep failed at {failed_gate}")


def _culprit_single_gate_unit(failed_gate: str, fallback_unit: dict, wt_site: Path, wt_app: Path) -> dict:
    """Build a single-check unit for chronological culprit isolation inside `post_sweep`."""
    fk = str(fallback_unit.get("key") or "")
    if fk == "main:desktop":
        return {"step": "main", "key": "main:desktop", "label": "node build/verify_mfg.mjs", "cwd": wt_app,
                "argv": ["node", "build/verify_mfg.mjs"], "timeout": 5400, "no_renew": True}
    if fk == "main:mobile":
        return {"step": "main", "key": "main:mobile", "label": "node build/verify_mfg.mjs --mobile", "cwd": wt_app,
                "argv": ["node", "build/verify_mfg.mjs", "--mobile"], "timeout": 5400, "no_renew": True}
    fg = str(failed_gate or "").strip().replace("\\", "/")
    if _VALID_GATE_KEY_RE.match(fg):
        repo_k, _, rel_k = fg.partition("/")
        target_cwd = wt_site if repo_k == "isabi" else wt_app
        if (target_cwd / rel_k).is_file():
            exe = sys.executable if rel_k.endswith(".py") else "node"
            return {
                "step": "gates",
                "key": fg,
                "label": f"{repo_k}: {rel_k}",
                "cwd": target_cwd,
                "argv": [exe, rel_k],
                "timeout": 1800,
                "no_renew": True,
            }
    return {**fallback_unit, "cwd": (wt_site if fk == "sync" else wt_app), "no_renew": True}


def _topo_sort_sha_pairs(cwd: Path, app: Path, pairs: list[tuple[str, str]]) -> list[tuple[str, str]]:
    """Topologically order distinct `(siteSha, appSha)` pairs oldest ancestor -> newest descendant."""
    n = len(pairs)
    if n <= 1:
        return list(pairs)
    edges: list[set[int]] = [set() for _ in range(n)]
    indeg = [0] * n
    for i in range(n):
        si, ai = pairs[i]
        for j in range(n):
            if i == j:
                continue
            sj, aj = pairs[j]
            if (si != sj or ai != aj) and _is_git_ancestor(cwd, si, sj) and _is_git_ancestor(app, ai, aj):
                if not (_is_git_ancestor(cwd, sj, si) and _is_git_ancestor(app, aj, ai)):
                    if j not in edges[i]:
                        edges[i].add(j)
                        indeg[j] += 1
    ready = [i for i in range(n) if indeg[i] == 0]
    order: list[int] = []
    seen_idx: set[int] = set()
    while ready:
        cur = ready.pop(0)
        if cur in seen_idx:
            continue
        seen_idx.add(cur)
        order.append(cur)
        for nxt in sorted(edges[cur]):
            indeg[nxt] -= 1
            if indeg[nxt] <= 0 and nxt not in seen_idx:
                ready.append(nxt)
                ready.sort()
    for i in range(n):
        if i not in seen_idx:
            order.append(i)
    return [pairs[i] for i in order]


def _find_sweep_culprit(
    wt_site: Path,
    wt_app: Path,
    *,
    release_groups: list[tuple[str, str, str, list[dict]]],
    failed_gate: str,
    fallback_unit: dict,
    logs: Path,
    tag: str,
    env: dict[str, str],
    say,
    idle_block_fn=None,
) -> tuple[dict | None, str]:
    """Chronologically run only `failed_gate` across pinned release groups; returns `(culprit, yield_reason)`."""
    if len(release_groups) <= 1:
        return None, ""
    say(f"[post-sweep] running chronological culprit search for {failed_gate} across {len(release_groups)} release(s)...")
    for idx_g, (g_site, g_app, g_ver, g_entries) in enumerate(release_groups, 1):
        if callable(idle_block_fn):
            why_yield = str(idle_block_fn() or "")
            if why_yield:
                return None, why_yield
        try:
            _run(["clean", "-fdq", "--", "app"], wt_site, check=False, timeout=60)
            _run(["checkout", "--detach", "-f", "-q", g_site], wt_site, check=True, timeout=180)
            _run(["checkout", "--detach", "-f", "-q", g_app], wt_app, check=True, timeout=180)
        except RL.LockError:
            return None, ""
        probe = _culprit_single_gate_unit(failed_gate, fallback_unit, wt_site, wt_app)
        p_log = logs / f"{tag}-culprit-{idx_g:02d}-{re.sub(r'[^A-Za-z0-9]+', '-', str(probe.get('key') or 'gate'))[:30]}.log"
        p_env = {**env, "ISABI_APP_SRC": str(wt_app), "ISABI_ROOT": str(wt_site)}
        rc = _lead_exec(probe, p_log, p_env, wt_site)
        if rc != 0:
            culprit = {
                "version": g_ver,
                "siteSha": g_site,
                "appSha": g_app,
                "entryIds": [str(e["id"]) for e in g_entries],
            }
            say(f"[post-sweep] culprit isolated: v{g_ver or '?'} ({', '.join(culprit['entryIds'])}) at {failed_gate}")
            return culprit, ""
    return None, ""


def post_sweep(
    cwd: Path = ISABI_ROOT,
    *,
    if_idle: bool = False,
    dry: bool = False,
    quiet: bool = False,
    stop_file: str | Path | None = None,
    result_file: str | Path | None = None,
) -> tuple[str, str]:
    """Run the deferred full 145-gate + desktop/mobile main suite on pinned release SHAs after narrow deploys,
    resuming the same pinned SHA if interrupted and running chronological culprit isolation on failure."""
    def say(text: str) -> None:
        if not quiet:
            print(text, flush=True)

    raw_stop = str(stop_file or os.environ.get(POST_SWEEP_STOP_ENV) or "").strip()
    stop_p = Path(raw_stop) if raw_stop else None

    def _ret(
        state: str,
        msg: str,
        *,
        sha: str = "",
        count: int = 0,
        failed_gate: str = "",
        culprit: dict | None = None,
        revert_cmd: str = "",
    ) -> tuple[str, str]:
        if not dry:
            payload: dict[str, object] = {"state": state, "message": msg, "sha": sha, "entries": count}
            if failed_gate:
                payload["failedGate"] = failed_gate
            if culprit:
                payload["culprit"] = culprit
            if revert_cmd:
                payload["revertCmd"] = revert_cmd
            _write_post_sweep_result(result_file, payload)
        return state, msg

    app = app_root(cwd)
    for repo in (cwd, app):
        _fetch_main(repo)
    lock_sha, lock, line = read_state(cwd)
    site_tip = _out(["rev-parse", f"{RL.REMOTE}/main"], cwd)
    app_tip = _out(["rev-parse", f"{RL.REMOTE}/main"], app)
    host = socket.gethostname()
    sweep_dir = _post_sweep_dir()
    other_alive = _post_sweep_pid_alive(sweep_dir)

    def _sweep_entry_eligible(ps: dict) -> bool:
        st_s = str(ps.get("state") or "")
        if st_s == "pending":
            return True
        if st_s != "running" or other_alive:
            return False
        by = str(ps.get("by") or "").strip()
        if not by or by.lower() == host.lower():
            return True
        at_dt = RL._parse_iso(str(ps.get("at") or ""))
        if at_dt is None:
            return True
        return (RL._now() - at_dt).total_seconds() >= POST_SWEEP_STALE_S

    pending = [
        e for e in line
        if e.get("state") == "shipped"
        and not e.get("stopwatchClaim")
        and isinstance(e.get("postDeploySweep"), dict)
        and _sweep_entry_eligible(e["postDeploySweep"])
        and _parts_on_main(cwd, e, fetch=False)
    ]
    if not pending:
        return _ret("NOTHING", "no pending post-deploy full sweep.", sha=site_tip, count=0)
    if dry:
        ids_txt = ", ".join(e["id"] for e in pending)
        return "DRY", f"{len(pending)} shipped scoped entry/entries pending post-deploy full sweep: {ids_txt}."

    def _idle_block_reason() -> str:
        if stop_p is not None and stop_p.exists():
            return "stop requested"
        if _quiet_host_active():
            return "Quiet Host active"
        if _on_battery():
            return "PC is on battery"
        try:
            cur_sha, cur_lock, cur_line = read_state(cwd)
        except RL.LockError:
            return "release state unreadable"
        if cur_sha and not RL.is_expired(cur_lock, 0):
            return f"release lock active ({RL.describe(cur_lock)})"
        if _waiting(cur_line):
            return f"{len(_waiting(cur_line))} change(s) waiting in line"
        return ""

    if if_idle:
        blk = _idle_block_reason()
        if blk:
            return _ret("BUSY", f"post-deploy full sweep deferred until idle ({blk}).", sha=site_tip, count=len(pending))

    sweep_dir.mkdir(parents=True, exist_ok=True)
    pid_file = sweep_dir / "post-sweep.pid"
    if _post_sweep_pid_alive(sweep_dir):
        return _ret("BUSY", "another post-deploy full sweep is already running on this PC.", sha=site_tip, count=len(pending))
    pid_file.write_text(json.dumps({"pid": os.getpid(), "host": socket.gethostname(), "at": RL._iso(RL._now())}) + "\n",
                        encoding="utf-8")

    # Phase 4 Rule 2: determine/resume exact pinned (siteSha, appSha) so mid-sweep releases do not float targets.
    pin_file = sweep_dir / POST_SWEEP_PIN_FILE
    pin_doc = _read_json_file(pin_file)
    pin_site = ""
    pin_app = ""
    pin_entries: list[dict] = []
    completed_units: set[str] = set()

    if isinstance(pin_doc, dict) and pin_doc:
        p_s = str(pin_doc.get("siteSha") or "")
        p_a = str(pin_doc.get("appSha") or "")
        p_ids = {str(x) for x in (pin_doc.get("entryIds") or ()) if str(x)}
        matched = [e for e in pending if e["id"] in p_ids]
        if (
            matched
            and _is_git_ancestor(cwd, p_s, site_tip)
            and _is_git_ancestor(app, p_a, app_tip)
        ):
            pin_site, pin_app, pin_entries = p_s, p_a, matched
            completed_units = {str(u) for u in (pin_doc.get("completedUnits") or ()) if str(u)}

    pending_sorted = sorted(
        pending,
        key=lambda e: (str((e.get("postDeploySweep") or {}).get("queuedAt") or e.get("shippedAt") or ""), str(e["id"])),
    )
    if not pin_entries:
        pin_entries = pending_sorted
        # Use tipmost topologically covering SHAs across pin_entries; fall back to current tips if absent/non-ancestor.
        pin_site, pin_app = site_tip, app_tip
        stamped = [
            (
                str((e.get("postDeploySweep") or {}).get("siteSha") or ""),
                str((e.get("postDeploySweep") or {}).get("appSha") or ""),
            )
            for e in pin_entries
        ]
        if stamped and all(_is_git_ancestor(cwd, s_sha, site_tip) and _is_git_ancestor(app, a_sha, app_tip) for s_sha, a_sha in stamped):
            topo = _topo_sort_sha_pairs(cwd, app, list(dict.fromkeys(stamped)))
            cand_site, cand_app = topo[-1]
            if all(_is_git_ancestor(cwd, s_sha, cand_site) and _is_git_ancestor(app, a_sha, cand_app) for s_sha, a_sha in stamped):
                pin_site, pin_app = cand_site, cand_app
        _write_json_atomic(
            pin_file,
            {
                "v": 1,
                "siteSha": pin_site,
                "appSha": pin_app,
                "entryIds": [e["id"] for e in pin_entries],
                "completedUnits": [],
            },
        )

    wt_site, wt_app = sweep_dir / "isabi", sweep_dir / "isabi-app"
    iso_now = RL._iso(RL._now())
    marked_ids: list[str] = []
    settled = False

    def _update_pending_sweep(payload_fn, *, only_running: bool = False) -> None:
        for e in pin_entries:
            eid = e["id"]
            if only_running and eid not in marked_ids:
                continue
            for _attempt in range(4):
                try:
                    cur = _find(read_line(cwd), eid)
                except RL.LockError:
                    break
                if not cur or cur.get("state") != "shipped":
                    break
                ps = cur.get("postDeploySweep") if isinstance(cur.get("postDeploySweep"), dict) else {}
                if only_running:
                    by_cur = str(ps.get("by") or "").strip()
                    if not (ps.get("state") == "running" and ps.get("sha") == pin_site and (not by_cur or by_cur.lower() == host.lower())):
                        break
                elif not _sweep_entry_eligible(ps):
                    break
                next_ps = dict(payload_fn(ps) if callable(payload_fn) else payload_fn)
                for mk in ("siteSha", "appSha", "version", "queuedAt"):
                    if mk in ps and mk not in next_ps:
                        next_ps[mk] = ps[mk]
                try:
                    updated = _update_entry(cwd, cur, postDeploySweep=next_ps)
                except RL.LockError:
                    break
                if updated is not None:
                    e["postDeploySweep"] = next_ps
                    break

    try:
        for repo, wt in ((cwd, wt_site), (app, wt_app)):
            if wt.exists():
                _run(["worktree", "remove", "--force", str(wt)], repo, check=False, timeout=180)
        _run(["-c", "core.autocrlf=false", "worktree", "add", "--force", "--detach", "-q", str(wt_site), pin_site],
             cwd, timeout=600)
        _run(["-c", "core.autocrlf=false", "worktree", "add", "--force", "--detach", "-q", str(wt_app), pin_app],
             app, timeout=600)

        _update_pending_sweep(lambda _ps: {"state": "running", "at": iso_now, "by": host, "sha": pin_site})
        marked_ids = [e["id"] for e in pin_entries]

        env = _lead_env(f"post-sweep ({host})")
        env["ISABI_BROWSER_SLOT_PRIORITY"] = "off"
        env["ISABI_APP_SRC"] = str(wt_app)
        env["ISABI_ROOT"] = str(wt_site)

        tkey, trees = _trees_key(wt_site, wt_app)
        logs = RL.git_dir(cwd) / LEAD_LOG_DIR
        logs.mkdir(exist_ok=True)
        tag = f"post-sweep-{pin_site[:7]}"

        sweep_units: list[dict] = [
            {"step": "sync", "key": "sync", "label": "python build/sync_app.py (full post-deploy sweep)", "cwd": wt_site,
             "argv": [sys.executable, "build/sync_app.py"], "timeout": 6000, "no_renew": True},
        ]
        if any(e.get("shippedVersion") or (e.get("app") or {}).get("sha") for e in pin_entries):
            sweep_units += [
                {"step": "main", "key": "main:desktop", "label": "node build/verify_mfg.mjs", "cwd": wt_app,
                 "argv": ["node", "build/verify_mfg.mjs"], "timeout": 5400, "no_renew": True},
                {"step": "main", "key": "main:mobile", "label": "node build/verify_mfg.mjs --mobile", "cwd": wt_app,
                 "argv": ["node", "build/verify_mfg.mjs", "--mobile"], "timeout": 5400, "no_renew": True},
            ]

        for idx_u, u in enumerate(sweep_units, 1):
            if u["key"] in completed_units:
                continue
            if if_idle:
                blk = _idle_block_reason()
                if blk:
                    _update_pending_sweep(lambda _ps: {"state": "pending"}, only_running=True)
                    settled = True
                    say(f"[post-sweep] yielded before {u['key']} at pinned {pin_site[:7]}: {blk}")
                    return _ret("BUSY", f"post-deploy full sweep yielded to active line ({blk}); left pending at {pin_site[:7]}.",
                                sha=pin_site, count=len(pin_entries))
            u_log = logs / f"{tag}-{idx_u:02d}-{re.sub(r'[^A-Za-z0-9]+', '-', u['key'])[:40]}.log"
            u_env = dict(env)
            gate_out: Path | None = None
            sync_tel: Path | None = None
            if u["key"] == "sync":
                sync_tel = logs / f"{tag}-sync-telemetry.json"
                sync_tel.unlink(missing_ok=True)
                u_env[SYNC_TELEMETRY_ENV] = str(sync_tel)
                if _passes_on() and tkey:
                    gate_out = logs / f"post-sweep-gate-passes-{tkey[:16]}.json"
                    _merge_gate_passes(wt_site, wt_app, tkey, trees, gate_out, left_over=True)
                    u_env[GATE_PASSES_OUT_ENV] = str(gate_out)
                    u_env[GATE_PASSES_IN_ENV] = str(_gate_passes_path(tkey))
            rc = _lead_exec(u, u_log, u_env, wt_site)
            if gate_out is not None:
                _merge_gate_passes(wt_site, wt_app, tkey, trees, gate_out)
            sync_extra_ps = _read_sync_extra(sync_tel) if (sync_tel is not None and sync_tel.is_file()) else {}
            if sync_tel is not None:
                sync_tel.unlink(missing_ok=True)
            if rc != 0:
                yield_why = (
                    "stop requested" if (stop_p is not None and stop_p.exists())
                    else "Quiet Host active" if _quiet_host_active()
                    else "battery" if _on_battery()
                    else ""
                )
                if if_idle and yield_why:
                    _update_pending_sweep(lambda _ps: {"state": "pending"}, only_running=True)
                    settled = True
                    return _ret("BUSY", f"post-deploy full sweep hit {yield_why} during {u['key']}; left pending.",
                                sha=pin_site, count=len(pin_entries))

                fg_raw, _fg_ret, _fg_timed = _unit_failed_gate(
                    u, sync_extra=(sync_extra_ps if u["key"] == "sync" else None), log=u_log
                )
                fg = fg_raw or u["key"]

                # Group pinned entries chronologically & topologically into discrete releases for Phase 4 Rule 3 search.
                groups_map: dict[tuple[str, str], tuple[str, list[dict]]] = {}
                groups_order: list[tuple[str, str]] = []
                for ge in pin_entries:
                    gps = ge.get("postDeploySweep") if isinstance(ge.get("postDeploySweep"), dict) else {}
                    gs = str(gps.get("siteSha") or pin_site)
                    ga = str(gps.get("appSha") or pin_app)
                    gv = str(gps.get("version") or ge.get("shippedVersion") or "")
                    gk_t = (gs, ga)
                    if gk_t not in groups_map:
                        groups_map[gk_t] = (gv, [])
                        groups_order.append(gk_t)
                    groups_map[gk_t][1].append(ge)
                valid_pairs = [
                    (gs, ga) for gs, ga in groups_order
                    if _is_git_ancestor(cwd, gs, pin_site) and _is_git_ancestor(app, ga, pin_app)
                ]
                release_groups = [
                    (gs, ga, groups_map[(gs, ga)][0], groups_map[(gs, ga)][1])
                    for gs, ga in _topo_sort_sha_pairs(cwd, app, valid_pairs)
                ]
                culprit, probe_yield = _find_sweep_culprit(
                    wt_site, wt_app,
                    release_groups=release_groups,
                    failed_gate=fg,
                    fallback_unit=u,
                    logs=logs,
                    tag=tag,
                    env=env,
                    say=say,
                    idle_block_fn=(_idle_block_reason if if_idle else None),
                )
                if probe_yield:
                    _update_pending_sweep(lambda _ps: {"state": "pending"}, only_running=True)
                    settled = True
                    return _ret("BUSY", f"post-deploy culprit isolation yielded to {probe_yield}; left pending.",
                                sha=pin_site, count=len(pin_entries))
                revert_cmd, note_msg = _sweep_failure_notice(pin_entries, culprit, fg)
                fail_payload = {
                    "state": "failed",
                    "at": RL._iso(RL._now()),
                    "by": host,
                    "sha": pin_site,
                    "failedGate": fg,
                    "note": note_msg,
                    "revertCmd": revert_cmd,
                    **({"culprit": culprit} if culprit else {}),
                }
                _update_pending_sweep(lambda _ps: dict(fail_payload), only_running=True)
                pin_file.unlink(missing_ok=True)
                settled = True
                return _ret(
                    "FAILED",
                    f"post-deploy full sweep failed at {u['label']} ({note_msg}; exit {rc}; log {u_log}).",
                    sha=pin_site,
                    count=len(pin_entries),
                    failed_gate=fg,
                    culprit=culprit,
                    revert_cmd=revert_cmd,
                )
            completed_units.add(u["key"])
            _write_json_atomic(
                pin_file,
                {
                    "v": 1,
                    "siteSha": pin_site,
                    "appSha": pin_app,
                    "entryIds": [e["id"] for e in pin_entries],
                    "completedUnits": sorted(completed_units),
                },
            )

        _update_pending_sweep(lambda _ps: {"state": "ok", "at": RL._iso(RL._now()), "by": host, "sha": pin_site}, only_running=True)
        pin_file.unlink(missing_ok=True)
        settled = True
        return _ret("OK", f"post-deploy full sweep passed for {len(pin_entries)} shipped scoped entry/entries at {pin_site[:7]}.",
                    sha=pin_site, count=len(pin_entries))
    finally:
        if marked_ids and not settled:
            try:
                _update_pending_sweep(lambda _ps: {"state": "pending"}, only_running=True)
            except Exception:
                pass
        for repo, wt in ((cwd, wt_site), (app, wt_app)):
            if wt.exists():
                _run(["worktree", "remove", "--force", str(wt)], repo, check=False, timeout=180)
        try:
            cur = json.loads(pid_file.read_text(encoding="utf-8"))
            if int(cur.get("pid") or 0) == os.getpid():
                pid_file.unlink(missing_ok=True)
        except (OSError, ValueError, TypeError):
            pass


def _is_generated_site_path(rel_path: str) -> bool:
    p = rel_path.strip().replace("\\", "/")
    return p == "functions/_lib/deployed_shell.js" or p.startswith("app/")


def _revert_commit_in_wt(
    repo: Path,
    wt: Path,
    commit_shas: str | list[str],
    branch_name: str,
    *,
    is_site: bool = False,
) -> str | None:
    """Create `branch_name` off `origin/main` in `wt` and apply non-destructive `git revert` of `commit_shas`.

    Returns `""` when an `isabi` commit list only modified generated bundle files (`app/` / `deployed_shell.js`),
    `HEAD` SHA on clean revert commit, or `None` if an unresolvable conflict occurred.
    """
    shas = [commit_shas] if isinstance(commit_shas, str) else list(commit_shas)
    shas = [s for s in shas if _SHA40_RE.match(str(s or ""))]
    if not shas:
        return None
    non_gen_shas: list[str] = []
    for c_sha in shas:
        if is_site:
            changed = [
                p for p in _out(["diff-tree", "-m", "--no-commit-id", "--name-only", "-r", "--first-parent", c_sha], repo).splitlines()
                if p.strip()
            ]
            if changed and all(_is_generated_site_path(p) for p in changed):
                continue
        non_gen_shas.append(c_sha)
    if not non_gen_shas:
        return ""
    if wt.exists():
        _run(["worktree", "remove", "--force", str(wt)], repo, check=False, timeout=180)
    _run(["-c", "core.autocrlf=false", "worktree", "add", "--force", "-B", branch_name, str(wt), f"{RL.REMOTE}/main"],
         repo, timeout=180)
    for c_sha in non_gen_shas:
        parents = _out(["rev-list", "--parents", "-n", "1", c_sha], wt).split()[1:]
        argv = ["revert", "--no-commit", *(["-m", "1"] if len(parents) > 1 else []), c_sha]
        _run(argv, wt, check=False, timeout=180)
        if is_site:
            _run(["reset", "-q", "HEAD", "--", "app", "functions/_lib/deployed_shell.js"], wt, check=False, timeout=60)
            _run(["checkout", "HEAD", "--", "app", "functions/_lib/deployed_shell.js"], wt, check=False, timeout=60)
        else:
            unmerged_now = {p.strip() for p in _out(["diff", "--name-only", "--diff-filter=U"], wt).splitlines() if p.strip()}
            stamp_conflicts = [f for f in APP_STAMP_FILES if f in unmerged_now]
            if stamp_conflicts:
                _run(["checkout", "--ours", "--", *stamp_conflicts], wt, check=False, timeout=60)
                _run(["add", "--", *stamp_conflicts], wt, check=False, timeout=60)
        unmerged = [p.strip() for p in _out(["diff", "--name-only", "--diff-filter=U"], wt).splitlines() if p.strip()]
        if unmerged:
            _run(["revert", "--abort"], wt, check=False, timeout=60)
            return None
    staged = [p.strip() for p in _out(["diff", "--cached", "--name-only"], wt).splitlines() if p.strip()]
    if not staged:
        _run(["revert", "--abort"], wt, check=False, timeout=60)
        return ""
    msg = f"Revert {non_gen_shas[0][:7]}" if len(non_gen_shas) == 1 else f"Revert {len(non_gen_shas)} culprit commits"
    _run(["commit", "-m", msg], wt, check=True, timeout=180, env_extra=_ident_env(wt))
    return _out(["rev-parse", "HEAD"], wt)


def _resolve_entry_revert_shas(
    repo: Path,
    repo_main: str,
    part: dict,
    fallback_sha: str,
) -> list[str]:
    """Find revertible commit SHAs on `repo_main` independently for one repo (`isabi` or `isabi-app`)."""
    out: list[str] = []
    br = str(part.get("branch") or "").strip()
    sha = str(part.get("sha") or "").strip()
    if br and sha:
        needle = f"({sha[:7]})"
        # `_merge_entry` logs `batch: <summary> (<holder>; <branch> <sha[:7]})` on first-parent main.
        m_hits = _out(
            ["log", "--first-parent", repo_main, "-n", "120", "--format=%H", "--fixed-strings", f"--grep=; {br} {sha[:7]})"],
            repo,
            check=False,
        ).splitlines()
        for mh in m_hits:
            mh = mh.strip()
            if _SHA40_RE.match(mh) and _is_git_ancestor(repo, mh, repo_main):
                out.append(mh)
                return out
        _ = needle
    if sha and _is_git_ancestor(repo, sha, repo_main):
        return [sha]
    if fallback_sha and _is_git_ancestor(repo, fallback_sha, repo_main):
        return [fallback_sha]
    return []


def revert_culprit(
    cwd: Path = ISABI_ROOT,
    *,
    entry_id: str = "",
    from_failed_sweep: bool = False,
    stage_only: bool = False,
    dry: bool = False,
    holder: str = "",
) -> dict:
    """Stage a roll-forward `git revert` in isolated worktrees for a failed post-sweep culprit (Phase 4 Rule 4).

    Never resets or force-pushes `main`. Emits the exact `--solo` ship/preflight plan.
    """
    app = app_root(cwd)
    for repo in (cwd, app):
        _fetch_main(repo)
    _sha, _lock, line = read_state(cwd)
    shipped = [e for e in line if e.get("state") == "shipped" and not e.get("stopwatchClaim")]

    targets: list[dict] = []
    if entry_id:
        want = entry_id.strip()
        targets = [e for e in shipped if e["id"] == want or e["id"].endswith("-" + want) or e["id"].endswith(want)]
    elif from_failed_sweep:
        failed = [e for e in shipped if isinstance(e.get("postDeploySweep"), dict) and e["postDeploySweep"].get("state") == "failed"]
        culprit_ids: list[str] = []
        for fe in failed:
            c_doc = (fe.get("postDeploySweep") or {}).get("culprit")
            if isinstance(c_doc, dict):
                culprit_ids.extend(str(cid) for cid in (c_doc.get("entryIds") or ()) if str(cid))
        if culprit_ids:
            cset = set(culprit_ids)
            targets = [e for e in shipped if e["id"] in cset]
        else:
            targets = failed
    if not targets:
        raise BatchError("no matching failed sweep culprit entry found to revert")
    code_targets = [t for t in targets if not _is_data_lane_entry(t)]
    if not code_targets:
        raise BatchError("a data top-up is never rolled back through the code line (its rows are in D1 and R2, not "
                         "only in git): put it right with a new top-up")
    targets = code_targets

    failed_gate = ""
    culprit_ver = ""
    site_commits: list[str] = []
    app_commits: list[str] = []
    site_main = _out(["rev-parse", f"{RL.REMOTE}/main"], cwd)
    app_main = _out(["rev-parse", f"{RL.REMOTE}/main"], app)

    for t in targets:
        ps = t.get("postDeploySweep") if isinstance(t.get("postDeploySweep"), dict) else {}
        failed_gate = failed_gate or str(ps.get("failedGate") or "")
        culprit_ver = culprit_ver or str((ps.get("culprit") or {}).get("version") if isinstance(ps.get("culprit"), dict) else (t.get("shippedVersion") or ""))
        c_doc = ps.get("culprit") if isinstance(ps.get("culprit"), dict) else {}
        fb_site = str(c_doc.get("siteSha") or ps.get("siteSha") or "")
        fb_app = str(c_doc.get("appSha") or ps.get("appSha") or "")
        for s_sha in _resolve_entry_revert_shas(cwd, site_main, t.get("site") or {}, fb_site):
            if s_sha not in site_commits:
                site_commits.append(s_sha)
        for a_sha in _resolve_entry_revert_shas(app, app_main, t.get("app") or {}, fb_app):
            if a_sha not in app_commits:
                app_commits.append(a_sha)

    if not site_commits and not app_commits:
        raise BatchError("no revertible commit SHA on origin/main found for culprit entry")

    # Sort culprit commits reverse-chronologically (newest descendant first) for safe multi-commit revert.
    site_commits = [c for c, _ in reversed(_topo_sort_sha_pairs(cwd, cwd, [(s, s) for s in site_commits]))]
    app_commits = [c for _, c in reversed(_topo_sort_sha_pairs(app, app, [(a, a) for a in app_commits]))]

    slug_id = re.sub(r"[^A-Za-z0-9]+", "-", targets[0]["id"].split("-")[-1])[:12] or "culprit"
    site_branch = f"wt/revert-{slug_id}" if site_commits else ""
    app_branch = f"wt/revert-{slug_id}" if app_commits else ""
    summary = f"revert: roll back {('v' + culprit_ver) if culprit_ver else slug_id} ({failed_gate or 'post-sweep failure'})"
    who = holder or default_holder("") or "owner"
    solo_cmd = (
        f'python build/release_batch.py ship --solo --holder "{who}" --summary "{summary}"'
        + (f' --app-branch "{app_branch}"' if app_branch else "")
        + (f' --site-branch "{site_branch}"' if site_branch else "")
    )
    out = {
        "entryIds": [t["id"] for t in targets],
        "version": culprit_ver,
        "failedGate": failed_gate,
        "siteCommits": site_commits,
        "appCommits": app_commits,
        "siteBranch": site_branch,
        "appBranch": app_branch,
        "soloCmd": solo_cmd,
        "staged": False,
        "pushed": False,
        "dry": bool(dry),
    }
    if dry:
        return out

    stage_root = RL.git_dir(cwd) / "revert-stage"
    stage_root.mkdir(parents=True, exist_ok=True)
    if site_commits:
        rev_site = _revert_commit_in_wt(cwd, stage_root / "isabi", site_commits, site_branch, is_site=True)
        if rev_site is None:
            raise BatchError(f"git revert failed cleanly on isabi {site_commits[0][:7]}")
        if rev_site:
            out["siteRevertHead"] = rev_site
            out["siteWorktree"] = str(stage_root / "isabi")
            if not stage_only:
                _run(["push", "-f", "-q", RL.REMOTE, f"HEAD:refs/heads/{site_branch}"], stage_root / "isabi", check=True, timeout=180)
                out["pushed"] = True
        else:
            # Generated-only isabi commit (sync_app.py regenerates app/ during --solo ship).
            out["siteBranch"] = ""
    if app_commits:
        rev_app = _revert_commit_in_wt(app, stage_root / "isabi-app", app_commits, app_branch, is_site=False)
        if rev_app is None:
            raise BatchError(f"git revert failed cleanly on isabi-app {app_commits[0][:7]}")
        if rev_app:
            out["appRevertHead"] = rev_app
            out["appWorktree"] = str(stage_root / "isabi-app")
            if not stage_only:
                _run(["push", "-f", "-q", RL.REMOTE, f"HEAD:refs/heads/{app_branch}"], stage_root / "isabi-app", check=True, timeout=180)
                out["pushed"] = True
        else:
            out["appBranch"] = ""
    out["soloCmd"] = (
        f'python build/release_batch.py ship --solo --holder "{who}" --summary "{summary}"'
        + (f' --app-branch "{out["appBranch"]}"' if out["appBranch"] else "")
        + (f' --site-branch "{out["siteBranch"]}"' if out["siteBranch"] else "")
    )
    out["staged"] = bool(out.get("siteRevertHead") or out.get("appRevertHead"))
    if not out["staged"]:
        raise BatchError("no non-generated source changes remained to revert")
    return out


# ------------------------------------------------------------------------------------------------------ status, CLI

def _already_live(cwd: Path, entry: dict, deployed: list, *, fetch: bool = True) -> str | None:
    """For a quiet waiting entry: the shell version live had to reach ("" for an isabi-only change) when all its
    commits are on origin/main and there is evidence live has them (the same test a leader uses to mark it shipped);
    None otherwise, or when that cannot be told. Read only: status never changes the line."""
    if not any((entry.get(k) or {}).get("sha") for k in ("app", "site")):
        return None
    try:
        if not _parts_on_main(cwd, entry, fetch=fetch):
            return None
        ok, bar = _live_evidence(cwd, entry, deployed)
    except RL.LockError:  # offline, or the isabi-app checkout is missing: status still prints, unlabelled
        return None
    return bar if ok else None


def _is_quiet_waiting(entry: dict, min_minutes: int = 30) -> bool:
    seen = RL._parse_iso(entry.get("seenAt") or entry.get("queuedAt") or "")
    return seen is None or seen + dt.timedelta(minutes=min_minutes) <= RL._now()


def status(cwd: Path = ISABI_ROOT) -> dict:
    lock_sha, lock, line = read_state(cwd)
    deployed = (lock.get("deployed") or []) if lock_sha else []
    quiet_waiting = [
        e for e in line
        if (e.get("state") == "waiting" and _is_quiet_waiting(e)
            and not (lock_sha and (e.get("batch") or {}).get("lockId") == lock.get("lockId")))
    ]
    already = {}
    if quiet_waiting:
        fetched: set[str] = set()
        for kind in ("site", "app"):
            if any((e.get(kind) or {}).get("sha") for e in quiet_waiting):
                try:
                    repo = app_root(cwd) if kind == "app" else cwd
                    if str(repo) not in fetched:
                        _fetch_main(repo)
                        fetched.add(str(repo))
                except RL.LockError:
                    pass
        for e in quiet_waiting:
            bar = _already_live(cwd, e, deployed, fetch=False)
            if bar is not None:
                already[e["id"]] = bar
    return {"lock": lock if lock_sha else None, "held_here": bool(lock_sha) and RL.held_by_me(lock, cwd),
            "line": [_pub(e) for e in line], "leading": _local_json(cwd, BATCH_FILE) or None, "alreadyLive": already,
            "gatesSetAside": GSA.load()}


def _print_status(st: dict) -> None:
    lock = st["lock"]
    print(f"Release lock: {RL.describe(lock) if lock else 'free'}{' (this worktree)' if st['held_here'] else ''}")
    for gate_id, e in sorted((st.get("gatesSetAside") or {}).items()):
        print(f"GATE SET ASIDE on this PC (not run in a release): {gate_id}, since {e.get('since')}: {e.get('why') or 'no note'}. "
              f"Back when it passes on main again, {e.get('until')} at the latest.")
    line = st["line"]
    if not line:
        print("Line: empty.")
        return
    print(f"Line: {len(line)} entr{'y' if len(line) == 1 else 'ies'}")
    for i, e in enumerate(line, 1):
        b = e.get("batch") or {}
        if e.get("state") == "left_out":
            where = f"LEFT OUT by {e.get('leftOutBy', '?')}: {e.get('note', '')}"
        elif e.get("state") == "shipped":
            ver = e.get("shippedVersion")
            speed = e.get("speedCheck") if isinstance(e.get("speedCheck"), dict) else {}
            psweep = e.get("postDeploySweep") if isinstance(e.get("postDeploySweep"), dict) else {}
            if e.get("releaseScope") == "scoped" and psweep.get("state"):
                ml_part = ", micro-lane" if e.get("microLane") else ""
                scope_tag = f" [scoped fast-track{ml_part}; sweep {psweep.get('state')}]"
            else:
                scope_tag = ""
            if e.get("stopwatchClaim"):
                # Not a change: an older THEO host's own claim on a commit it timed after a deploy (retired 2026-12-18).
                where = (f"SPEED CHECK of the live build{(' v' + ver) if ver else ''}: {speed.get('state') or '?'} "
                         "(the retired post-deploy stopwatch; clears itself after a day)")
            elif speed.get("state") in SPEED_LEGACY_WAITING:
                where = (f"SHIPPED {('in v' + ver) if ver else '(no shell change)'} by {e.get('shippedBy', '?')}{scope_tag}; it still "
                         "carries a legacy speed check mark (retired; `speed-retire --apply` clears it)")
            else:
                where = (f"SHIPPED {('in v' + ver) if ver else '(no shell change)'} by {e.get('shippedBy', '?')}{scope_tag}; kept a day "
                         "after the ship (its session's Live)")
        elif e.get("state") != "waiting":
            where = "UNREADABLE"
        elif lock and b.get("lockId") == lock.get("lockId"):
            where = f"in the batch being released as v{b.get('version') or '?'}"
        elif e["id"] in (st.get("alreadyLive") or {}):
            bar = st["alreadyLive"][e["id"]]
            where = (f"ALREADY LIVE{(' (live serves v' + bar + ' or later)') if bar else ' (a recorded deploy has it)'}: "
                     f"nothing left to ship; its session clears it with leave, or it clears itself after {DEAD_KEEP_DAYS} days")
        elif _is_stale(e):
            where = f"STALE: no sign of its session for {STALE_AFTER_MIN // 60} h; skipped until it joins again"
        elif not _has_ticket(e):
            void = e.get("ticketVoid") if isinstance(e.get("ticketVoid"), dict) else {}
            where = ("waiting, NO ENTRY TICKET: not led until its session has run preflight for it and joined again "
                     "(place kept): " + _preflight_hint(e, e.get("gates") or [], ISABI_ROOT)
                     + (f" [its earlier ticket is void: a preflight failed {_void_text(void)}]" if void else ""))
        else:
            t_doc = e.get("ticket") if isinstance(e.get("ticket"), dict) else {}
            is_sc_w = (not t_doc.get("waived")) and str(t_doc.get("level") or "") == "scoped"
            byp_n = int(e.get("scopedBypassCount") or 0)
            where = ("waiting" + (f" (its session is quiet: kept in line by {e['drivenBy']})" if e.get("drivenBy") else "")
                     + (" [scoped]" if is_sc_w else "")
                     + (f" [bypassed {byp_n}x]" if byp_n > 0 else "")
                     + (f" [PRIORITY: first in line on the owner's word, by {_priority(e).get('by', '?')}]" if _priority(e) else "")
                     + (" (--solo: ships in a batch of its own)" if e.get("solo") else "")
                     + (f" [windowed until {e.get('windowAfter') or 'next Asia/Beirut window'}]" if is_window_held(e) else "")
                     + ((f" (HELD until {(e.get('hold') or {}).get('until')}: {(e.get('hold') or {}).get('label')} failed twice "
                         "with nothing to compare it with; nobody was left out, and it is led again beside another change)")
                        if _held(e) else ""))
        if e.get("state") == "waiting" and _priority(e) and "[PRIORITY" not in where:
            where += " [PRIORITY: the owner put it first]"
        print(f"  {i}. [{e['id']}] {e.get('summary')} ({e.get('holder')}; {_parts_text(e)}): {where}")
    failed_sweeps = [
        e for e in line
        if e.get("state") == "shipped"
        and isinstance(e.get("postDeploySweep"), dict)
        and e["postDeploySweep"].get("state") == "failed"
    ]
    for fs_e in failed_sweeps:
        fg = (fs_e.get("postDeploySweep") or {}).get("failedGate") or "?"
        print(f"WARN: post-deploy full sweep failed for [{fs_e['id']}] v{fs_e.get('shippedVersion') or '?'} at {fg}")


def _add_ship_args(p: argparse.ArgumentParser) -> None:
    p.add_argument("--holder", default="",
                   help="who is shipping (session name); default claude-<8 hex> / agy-<8 hex> from the session's own id")
    p.add_argument("--summary", required=True, help="one line on what ships (goes in the batch commit and the release log)")
    p.add_argument("--app-branch", default="", help="pushed isabi-app branch holding the change, e.g. wt/till-date")
    p.add_argument("--site-branch", default="", help="pushed isabi branch holding site-side changes (functions/, build/)")
    p.add_argument("--gate", action="append", default=[], metavar="CMD",
                   help='a gate this change needs on the batch, e.g. "isabi-app: node build/verify_x.mjs" (repeatable)')
    p.add_argument("--force", action="store_true",
                   help="replace an entry for the same branch that another session joined (only when the owner says so)")
    p.add_argument("--no-ticket", default="", metavar="REASON",
                   help="join without an entry ticket; only on the owner's word, and the reason is written on the entry")
    p.add_argument("--solo", action="store_true",
                   help="ship this change in a batch of its own (a risky migration: what goes live, and what a rollback "
                        "takes back, is this change alone); it costs the line one whole batch, so not for ordinary changes")
    p.add_argument("--log-note", default="", metavar="TEXT",
                   help="optional 1-line release-log detail (key functions, #id:conditional anchors, gates) written at done")
    p.add_argument("--windowed", "--polish", dest="windowed", action="store_true",
                   help="hold non-urgent shell polish for the twice-daily Asia/Beirut release windows (06:00 and 14:00) or next urgent batch")
    p.add_argument("--urgent", action="store_true",
                   help="bypass windowed polish hold and release immediately")
    p.add_argument("--priority", action="store_true",
                   help="only on the owner's word: this change goes first in line, in a batch of its own (it still needs "
                        f"its entry ticket; at most {PRIORITY_MAX} changes carry the mark at once). For a change already in "
                        "line: prioritize --id <entry>")
    _add_tools_lane_arg(p)
    _add_change_arg(p)


def _add_tools_lane_arg(p: argparse.ArgumentParser) -> None:
    p.add_argument("--exact", nargs=4, metavar=("APP_BASE", "SITE_BASE", "APP_TIP", "SITE_TIP"),
                   help="tools only, no replay or queue fallback. Supply four full hashes, repeating an unchanged base.")
    p.add_argument("--no-tools-lane", action="store_true",
                   help="send a change of release tools and checks only (isabi build/, isabi-app check scripts) through the "
                        "line like any other change, instead of checking it and pushing it to main directly "
                        f"({TOOLS_LANE_ENV}=off does the same)")


def _add_main_checkout_arg(p: argparse.ArgumentParser) -> None:
    p.add_argument("--in-main-checkout", action="store_true",
                   help="only on the owner's word: lead a batch from this PC's main isabi checkout (~/bhfirms/isabi) "
                        "although it then stands on the batch branch until someone moves it back to main")


def _add_scoped_first_args(p: argparse.ArgumentParser, *, drive_default: bool = False) -> None:
    sfx = " (default in drive)" if drive_default else ""
    grp = p.add_mutually_exclusive_group()
    grp.add_argument("--scoped-first", dest="scoped_first", action="store_true", default=None,
                     help=f"flush independent scoped-ticketed changes in 1..3 change micro-lanes ahead of full entries{sfx}")
    grp.add_argument("--no-scoped-first", dest="scoped_first", action="store_false",
                     help="disable scoped-first micro-lanes and use strict FIFO ordering")


# ---- Retirement of the post-deploy speed stopwatch (2026-12-18, theo docs/pwa-periodic-performance.md, Wave 1) -------
# `done` no longer marks a shipped change for the stopwatch, and the THEO Hub no longer runs it. A shipped change an
# older release marked, and that the stopwatch never timed, still carries `speedCheck: pending` (or a `running` mark of
# a walk that went silent): a THEO service from before the retirement would still time it and push its result. The
# scoped migration below marks those `superseded` (never timed, no verdict, previous state kept): no host from before
# the retirement acts on that state, and no host since shows it. Settled results (ok, slow, unmeasured) and the
# stopwatch's own claims (stopwatchClaim) are history and are never touched. Idempotent: a second run finds nothing.
SPEED_LEGACY_WAITING = ("pending", "running")
SPEED_RETIRED_STATE = "superseded"
# A `running` mark renewed this recently belongs to a walk an older host has in hand (it renews every 20 minutes).
SPEED_RUNNING_FRESH_S = 60 * 60


def _speed_mark_retirable(entry: dict, now: dt.datetime) -> str:
    """'' when the entry's legacy speed mark may be superseded now, else why not."""
    if entry.get("state") != "shipped" or entry.get("stopwatchClaim"):
        return "not a shipped change"
    sc = entry.get("speedCheck") if isinstance(entry.get("speedCheck"), dict) else {}
    st = str(sc.get("state") or "")
    if st not in SPEED_LEGACY_WAITING:
        return "no legacy mark waiting"
    if st == "running":
        at = RL._parse_iso(str(sc.get("at") or ""))
        if at is not None and now - at < dt.timedelta(seconds=SPEED_RUNNING_FRESH_S):
            return "an older THEO host is timing it now; run speed-retire again after it ends"
    return ""


def speed_retire(cwd: Path, *, apply: bool = False) -> dict:
    """Mark the legacy speed check marks of shipped changes superseded (dry run unless `apply`). Each write is a
    compare-and-swap on the entry as it is then (_set_fields), so a mark another host renewed or settled meanwhile is
    left alone and listed."""
    now = RL._now()
    found: list[dict] = []
    skipped: list[dict] = []
    for e in read_line(cwd):
        sc = e.get("speedCheck") if isinstance(e.get("speedCheck"), dict) else {}
        if e.get("state") != "shipped" or e.get("stopwatchClaim") or str(sc.get("state") or "") not in SPEED_LEGACY_WAITING:
            continue
        row = {"id": e["id"], "state": str(sc.get("state")), "version": str(e.get("shippedVersion") or "")}
        why = _speed_mark_retirable(e, now)
        (skipped.append({**row, "why": why}) if why else found.append(row))
    superseded: list[dict] = []
    if apply:
        host = socket.gethostname()
        for row in found:
            mark = {"state": SPEED_RETIRED_STATE, "previousState": row["state"], "at": RL._iso(RL._now()), "by": host}
            res = _set_fields(cwd, row["id"], {"speedCheck": mark}, only_if=lambda x: not _speed_mark_retirable(x, RL._now()))
            if res is not None:
                superseded.append(row)
            else:
                skipped.append({**row, "why": "renewed, settled or gone meanwhile: left as it is"})
    return {"ok": True, "dry": not apply, "found": found, "superseded": superseded, "skipped": skipped}


def _add_change_arg(p: argparse.ArgumentParser) -> None:
    p.add_argument("--change", default="", choices=("", *SV.KINDS), metavar="{breaking,feat,fix}",
                   help="the kind of this change, which sets the batch's version level: breaking = MAJOR (everyone sets "
                        "up again, data or old versions cut off, a screen people use removed or moved), feat = MINOR "
                        "(something new to see or use, nothing taken away), fix = PATCH (fixes, speed, layout, wording, "
                        "refactors). Default: read from the change's own Conventional Commit subjects. With levels on, declare unclassified work and never lower a known level")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Batched ISABI releases: a waiting line in front of the release lock.",
                                 allow_abbrev=False)
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("status", help="the release lock and the line")
    s.add_argument("--json", action="store_true")
    sh = sub.add_parser("ship", allow_abbrev=False, help="join the line; lead the batch when nothing is releasing, else wait for your batch")
    _add_ship_args(sh)
    sh.add_argument("--version", default="", help="shell version for the batch if you lead it (default: one step above live "
                                                  "and main at the level its changes need; never lower than that)")
    sh.add_argument("--wait", type=int, default=DEFAULT_WAIT_S, help="seconds to wait before returning WAITING (default 540)")
    sh.add_argument("--max", type=int, default=None, dest="max_changes", metavar="N",
                    help=f"if you lead: at most N changes in the batch (default {MAX_BATCH}, or {MAX_BATCH_ENV}; 0 = no limit)")
    _add_main_checkout_arg(sh)
    sh.add_argument("--no-lead", action="store_true",
                    help="when you become leader, only take the lock and print the release steps (default: ship starts "
                         f"lead on the batch itself, in the background, and says where it logs; {SHIP_LEAD_ENV}=off the same)")
    sh.add_argument("--no-keepalive", action="store_true",
                    help="legacy no-op (waiting entries stay eligible up to 7 days without heartbeats)")
    sh.add_argument("--preflight-first", action="store_true",
                    help="full checks before joining. New THEO requests register with the host (THEO_REVIEW_PACKET "
                         "required). Confirm pickup with release_continuity.py status TOKEN. Use plain ship for tools.")
    sh.add_argument("--attended", action="store_true",
                    help="stay here for a new --preflight-first shipment, without host supervision")
    sh.add_argument("--request", default="", metavar="TOKEN",
                    help="with --preflight-first: the token an earlier run of this same command printed, to carry that "
                         f"request on after it was cut off instead of starting a second one (kept {SHIP_REQUEST_MAX_AGE_H} "
                         "h, on the PC that started it)")
    j = sub.add_parser("join", help="join the line without waiting (host driver ships; stays eligible up to 7 days)")
    _add_ship_args(j)
    j.add_argument("--no-keepalive", action="store_true",
                   help="legacy no-op (waiting entries stay eligible up to 7 days without heartbeats)")
    pf = sub.add_parser("preflight", help="the entry ticket of a change: main plus this one change, the gates it names and "
                                          "the main suite, in throwaway trees; no lock, nothing deployed. Run it in the "
                                          "background before ship or join")
    pf.add_argument("--holder", default="", help="who runs it (default: this session's id)")
    pf.add_argument("--summary", default="")
    pf.add_argument("--app-branch", default="", help="pushed isabi-app branch holding the change")
    pf.add_argument("--site-branch", default="", help="pushed isabi branch holding site-side changes")
    pf.add_argument("--gate", action="append", default=[], metavar="CMD", help="a gate this change will name when it joins (repeatable)")
    pf.add_argument("--full", action="store_true", default=None,
                    help="also run sync_app.py with every release gate: a batch of this one change on the same main then "
                         "reuses all of it and only deploys. The default since Phase 6 (owner 2026-12-12; "
                         f"{PREFLIGHT_FULL_ENV}=off: not), and always for a change of a branch left out of a batch "
                         f"for a failed gate, which rejoins only on such a ticket ({REJOIN_FULL_ENV}=off: not)")
    pf.add_argument("--suites-only", dest="full", action="store_false", default=None,
                    help="the gates the change names and the main suites only, not every release gate (as before Phase 6): "
                         "its ticket is never ready, so drive checks it again in full before the lock")
    pf.add_argument("--keep", action="store_true", help="leave the throwaway trees in place afterwards (to look at a failure)")
    pf.add_argument("--retries", type=int, default=1)
    pf.add_argument("--log-note", default="", metavar="TEXT",
                    help="optional release-log detail to validate #id:conditional anchors before running suites")
    pf.add_argument("--priority", action="store_true",
                    help="only on the owner's word: this preflight goes ahead of other sessions' preflights for this PC's "
                         "host slot and browser seats (the release leader still goes first). Set by itself when the "
                         "change is already marked first in line")
    _add_tools_lane_arg(pf)
    _add_change_arg(pf)
    pr = sub.add_parser("prioritize", help="only on the owner's word: put a change that waits in line first, in a batch of "
                                           "its own (--off takes the mark off again)")
    pr.add_argument("--id", required=True, help="the entry (its id, or the 8 characters after the dash)")
    pr.add_argument("--by", default="", help="who gave the word (default: this session's id)")
    pr.add_argument("--off", action="store_true", help="take the mark off: the change goes back to where it joined the line")
    pr.add_argument("--json", action="store_true", help="print the entry as it is afterwards")
    tk = sub.add_parser("ticket", help="only on the owner's word: run, on this PC, the preflight of a change that waits in "
                                       "line with no entry ticket (its own commits and gates), and put the ticket on it "
                                       "when it passes; no session is woken (the THEO app's ticket button). Takes as "
                                       "long as a preflight: run it in the background")
    tk.add_argument("--id", required=True, help="the entry (its id, or the 8 characters after the dash)")
    tk.add_argument("--by", default="", help="who gave the word (default: this session's id)")
    tk.add_argument("--recheck", action="store_true",
                    help="drive's re-check before the lock (Phase 6): the change has a ticket from an older main; run its "
                         "full preflight again on main as it is now, and put the new ticket on it")
    w = sub.add_parser("wait", help="wait for an entry: shipped, left out, or its turn to lead")
    w.add_argument("--id", required=True)
    w.add_argument("--wait", type=int, default=DEFAULT_WAIT_S)
    w.add_argument("--no-keepalive", action="store_true",
                   help="legacy no-op (waiting entries stay eligible up to 7 days without heartbeats)")
    ka = sub.add_parser("keepalive", help="retired no-op (cleans up any leftover PID file and exits 0)")
    ka.add_argument("--id", required=True)
    ka.add_argument("--interval", type=int, default=HEARTBEAT_S)
    t = sub.add_parser("take", help="lead a batch now: take the lock and merge the first changes waiting")
    t.add_argument("--holder", required=True)
    t.add_argument("--version", default="")
    t.add_argument("--max", type=int, default=None, dest="max_changes", metavar="N",
                   help=f"at most N changes in the batch (default {MAX_BATCH}, or {MAX_BATCH_ENV}; 0 = no limit)")
    t.add_argument("--flush-window", action="store_true", help="include windowed polish entries outside Asia/Beirut windows")
    _add_scoped_first_args(t)
    _add_main_checkout_arg(t)
    d = sub.add_parser("drop", help="leader: leave a change out (its gate failed) and rebuild the batch")
    d.add_argument("entry")
    d.add_argument("--reason", required=True)
    d.add_argument("--reset", action="store_true", help="discard uncommitted changes and commits on the batch branch")
    sub.add_parser("done", help="leader: after deploy and push, clear the shipped entries and release the lock")
    sub.add_parser("abort", help="leader: give the batch up before it is live")
    lv = sub.add_parser("leave", help="take an entry out of the line")
    lv.add_argument("--id", required=True)
    lv.add_argument("--force", action="store_true",
                    help="clear a waiting or left-out entry another session joined (only when the owner says that change is abandoned)")
    ld = sub.add_parser("lead", help="lead one batch from start to finish: take (when not leading yet), gates, sync_app.py, "
                                     "commit, deploy, push, done; stops at the first failure with the lock held. About half "
                                     "an hour: run it in the background")
    ld.add_argument("--holder", default="", help="who is releasing (needed to take a batch; not to carry on with one)")
    ld.add_argument("--version", default="")
    ld.add_argument("--max", type=int, default=None, dest="max_changes", metavar="N",
                    help=f"at most N changes in the batch (default: {MAX_BATCH}, or {MAX_BATCH_LONG} while more than "
                         f"{LONG_LINE_OVER} wait; {MAX_BATCH_ENV}; 0 = no limit)")
    ld.add_argument("--from", default="", dest="from_step", choices=LEAD_FROM,
                    help="start at this step (the ones before it were done by hand); default: where the last run stopped")
    ld.add_argument("--retries", type=int, default=1, help="run a failed gate again this many times (default 1)")
    ld.add_argument("--flush-window", action="store_true", help="include windowed polish entries outside Asia/Beirut windows")
    ld.add_argument("--full-gates", action="store_true", help="force full 145-gate + desktop/mobile main suite even on scoped diffs")
    _add_scoped_first_args(ld)
    _add_main_checkout_arg(ld)
    dv = sub.add_parser("drive", help="lead batch after batch until the line is empty (one driver session for the line); "
                                      "run it in the background")
    dv.add_argument("--holder", required=True)
    dv.add_argument("--max", type=int, default=None, dest="max_changes", metavar="N")
    dv.add_argument("--batches", type=int, default=0, metavar="N", help="stop after N batches (default: until the line is empty)")
    dv.add_argument("--wait", type=int, default=DRIVE_WAIT_S,
                    help=f"seconds to wait for another session's release before returning WAITING (default {DRIVE_WAIT_S})")
    dv.add_argument("--idle", type=int, default=0, help="seconds to keep watching an empty line for new changes (default 0)")
    dv.add_argument("--stopped-sessions", action="store_true",
                    help="also ship waiting changes whose session has gone quiet (STALE); only on the owner's word, each time")
    dv.add_argument("--retries", type=int, default=1)
    dv.add_argument("--auto-drop", action="store_true",
                    help="on a failure before the deploy, find the change that causes it and leave only that one out, then "
                         "keep driving: a failure is first seen twice, changes are set aside quietly to narrow it down, "
                         "and a check that fails on main itself leaves nobody out; a batch stopped before its deploy "
                         f"because a main moved goes back to the line whole ({MOVED_BACK_MAX} in a row at most)")
    dv.add_argument("--flush-window", action="store_true", help="include windowed polish entries outside Asia/Beirut windows")
    dv.add_argument("--full-gates", action="store_true", help="force full 145-gate + desktop/mobile main suite even on scoped diffs")
    _add_scoped_first_args(dv, drive_default=True)
    _add_main_checkout_arg(dv)
    ps = sub.add_parser("post-sweep", help="run deferred full 145-gate + main suite backstop after scoped fast-track deploys")
    ps.add_argument("--if-idle", action="store_true", help="defer cleanly if the release line is active, Quiet Host is on, stop_file exists, or PC is on battery")
    ps.add_argument("--dry", "--dry-run", dest="dry", action="store_true", help="report pending scoped sweeps without running")
    ps.add_argument("--stop-file", default="", help="stop-file path watched between steps to yield cleanly")
    ps.add_argument("--result", dest="result_file", default="", help="optional JSON output path for host-idle scheduler outcome")
    rcp = sub.add_parser("revert-culprit", help="stage a roll-forward git revert for a failed post-sweep culprit release (never resets main)")
    rcp.add_argument("--from-failed-sweep", action="store_true", help="select failed postDeploySweep entry/culprit automatically")
    rcp.add_argument("--entry", default="", help="explicit shipped entry ID (or 8-char suffix) to revert")
    rcp.add_argument("--stage-only", action="store_true", help="create revert branch in isolated worktree without pushing or joining")
    rcp.add_argument("--dry", "--dry-run", dest="dry", action="store_true", help="print planned revert & --solo ship command only")
    rcp.add_argument("--holder", default="", help="session holder name for generated --solo command")
    rcp.add_argument("--json", action="store_true", help="emit machine-readable JSON output")
    sdr = sub.add_parser("sweep-drill", help="send one urgent post-deploy sweep notice marked DRILL to the owner's phone "
                                             "through the THEO host service (nothing fails, freezes or is staged)")
    sdr.add_argument("--wait", type=int, default=180, help="seconds to wait for the service's receipt (0: do not wait)")
    sdr.add_argument("--version", default="", help="shell version the notice names (default: the live one)")
    srt = sub.add_parser("speed-retire", help="mark the legacy post-deploy speed check marks of shipped changes superseded, "
                                              "never timed (the stopwatch was retired 2026-12-18); dry run unless --apply")
    srt.add_argument("--apply", action="store_true", help="write the marks (default: list them only)")
    srt.add_argument("--json", action="store_true", help="print the result as JSON")
    args = ap.parse_args(argv)
    if getattr(args, "in_main_checkout", False):
        os.environ[LEAD_IN_MAIN_CHECKOUT_ENV] = "1"   # read by take (and by lead and drive through it)
    if args.cmd in ("ship", "join") and getattr(args, "windowed", False) and getattr(args, "urgent", False):
        ap.error("--windowed and --urgent cannot be combined")
    if args.cmd in ("ship", "join") and getattr(args, "windowed", False) and getattr(args, "priority", False):
        ap.error("--windowed and --priority cannot be combined")
    if getattr(args, "wait", 0) < 0 or getattr(args, "wait", 0) > 3600:  # noqa: PLR2004
        ap.error("--wait must be 0 to 3600 seconds")
    if args.cmd == "preflight" and not args.holder.strip():
        args.holder = default_holder(args.app_branch or args.site_branch) or "preflight"
    if args.cmd in ("ship", "join") and not args.holder.strip():
        args.holder = default_holder(args.app_branch or args.site_branch)
        if not args.holder:
            ap.error("--holder is needed: this shell does not say which session runs it "
                     "(no CLAUDE_CODE_SESSION_ID, ANTIGRAVITY_CONVERSATION_ID or THEO_SESSION_ID)")
    cwd = ISABI_ROOT
    # No push to main while another session's release holds the lock (owner 2026-12-08): the pre-push hook that
    # refuses one is put in place here, on every PC that uses the line (release_lock.py "push guard"; idempotent).
    RL.ensure_push_guard(cwd)
    try:
        if getattr(args, "exact", None):
            if args.no_tools_lane or getattr(args, "request", "") or getattr(args, "preflight_first", False):
                ap.error("--exact requires a direct tools lane command")
            _require_clean(cwd, "isabi")
            _require_clean(app_root(cwd), "isabi-app")
            result = _tools_lane(cwd, holder=args.holder, app_branch=args.app_branch, site_branch=args.site_branch,
                                 gates=args.gate, push=args.cmd != "preflight", wait_s=getattr(args, "wait", 0),
                                 keep=getattr(args, "keep", False), retries=getattr(args, "retries", 1),
                                 exact=tuple(args.exact))
            state, msg = result or ("FAILED", "Exact release requires eligible tools only. No queue fallback.")
            print(f"RESULT: {state}: {msg}")
            return 0 if state == ("PASSED" if args.cmd == "preflight" else "SHIPPED") else 3
        if args.cmd == "status":
            st = status(cwd)
            if args.json:
                print(json.dumps(st, ensure_ascii=False, indent=1))
            else:
                _print_status(st)
        elif args.cmd == "ship":
            _SHIP_WILL_LEAD[0] = not args.no_lead and _ship_lead_on()
            try:
                state, msg, _batch = ship(cwd, holder=args.holder, summary=args.summary, app_branch=args.app_branch,
                                          site_branch=args.site_branch, gates=args.gate, version=args.version,
                                          wait_s=args.wait, force=args.force, max_changes=args.max_changes, solo=args.solo,
                                          no_ticket=args.no_ticket, log_note=args.log_note, change=args.change,
                                          windowed=args.windowed, urgent=args.urgent, priority=args.priority,
                                          tools_lane=not args.no_tools_lane, preflight_first=args.preflight_first,
                                          request=args.request, **({"attended": True} if args.attended else {}))
            finally:
                _SHIP_WILL_LEAD[0] = False
            if state == "LEADER" and not _LAST_SHIP_TOOLS_LANE[0]:
                # The lock taken is worked under at once: ship starts lead on the batch ("ship leads what it takes").
                # Whatever goes wrong here, the session is still told it holds the lock (the RESULT line below).
                try:
                    lead_note = _ship_starts_lead(cwd, holder=args.holder, no_lead=args.no_lead, took=_LAST_SHIP_TOOK[0])
                except Exception as exc:  # noqa: BLE001
                    lead_note = (f"ship could not start lead by itself ({type(exc).__name__}: {str(exc)[:200]}). Run it "
                                 "yourself now, in the background (the lock lasts 60 minutes): "
                                 "python build/release_batch.py lead")
                if lead_note:
                    msg = f"{msg} {lead_note}"
            print(f"RESULT: {state}: {msg}")
            if state == "REGISTERED":
                return 4  # ownership is a separate status check, never infer it from submission
            if _LAST_SHIP_TOOLS_LANE[0]:   # never in the line: no entry to keep alive, no batch to lead
                if state == "WAITING":
                    print("Run the same ship command again to keep waiting (nothing is held meanwhile).")
                return 3 if state in ("CLASH", "FAILED") else 0
            if state == "WAITING":
                if not args.no_keepalive:
                    eid = _LAST_SHIP_ENTRY_ID[0] or _joined_entry_id_for_ship(cwd, args.holder.strip(), args.app_branch, args.site_branch)
                    if eid and _spawn_keepalive(cwd, eid):
                        print(f"Background heartbeat active for {eid} (stays fresh past 3 h).")
                if args.preflight_first and _LAST_SHIP_REQUEST[0]:
                    print(f"To resume this shipment, use the same command with --request {_LAST_SHIP_REQUEST[0]}.")
                elif "wait --id" not in msg:  # offline: the message names the wait command instead
                    print("Run the same ship command again to keep waiting (a place in line is kept).")
            elif state == "WINDOWED":
                print("Waiting cleanly for the Asia/Beirut window (lead --flush-window or ship --urgent releases sooner).")
            elif state == "TURN":
                print(f'Lead the batch now, in the background or with a long timeout (it can take minutes):\n'
                      f'  python build/release_batch.py take --holder "{args.holder}"')
            # FAILED / CLASH: only from --preflight-first (its preflight; nothing was joined).
            return 3 if state in ("LEFT_OUT", "GONE", "HALF_FORMED", "FAILED", "CLASH") else 0
        elif args.cmd == "join":
            # A change of release tools and checks only has no line to join: it is checked and pushed here, once,
            # without waiting (ship waits for a release that does not carry it).
            lane = None if args.no_tools_lane else _tools_lane(cwd, holder=args.holder, app_branch=args.app_branch,
                                                               site_branch=args.site_branch, gates=args.gate, push=True)
            if lane is not None:
                state, msg = ("WAITING" if lane[0] in ("BATTERY", "HELD") else lane[0]), lane[1]
                print(f"RESULT: {state}: {msg}")
                if lane[0] == "WAITING":   # (HELD: an entry of the branch is being released; ship would not wait either)
                    print("To wait for it, run ship with the same branches and gates (nothing is held meanwhile).")
                return 3 if state in ("CLASH", "FAILED") else 0
            entry = join(cwd, holder=args.holder, summary=args.summary, app_branch=args.app_branch,
                         site_branch=args.site_branch, gates=args.gate, force=args.force, solo=args.solo,
                         no_ticket=args.no_ticket, log_note=args.log_note, change=args.change,
                         windowed=args.windowed, urgent=args.urgent, priority=args.priority)
            if not args.no_keepalive and entry.get("state") == "waiting" and _spawn_keepalive(cwd, entry["id"]):
                print(f"Background heartbeat active for {entry['id']} (stays fresh past 3 h).")
        elif args.cmd == "preflight":
            state, msg = _observed_preflight(cwd, attempt_route="plain", holder=args.holder, summary=args.summary, app_branch=args.app_branch,
                                   site_branch=args.site_branch, gates=args.gate, full=args.full, keep=args.keep,
                                   retries=args.retries, log_note=args.log_note, change=args.change,
                                   priority=args.priority, tools_lane=not args.no_tools_lane)
            print(f"RESULT: {state}: {msg}")
            return 0 if state in ("PASSED", "NOTHING") else 5 if state == "BATTERY" else 3
        elif args.cmd == "prioritize":
            by = args.by.strip() or default_holder("") or "owner"
            got = prioritize(cwd, args.id, by=by, off=args.off, quiet=args.json)
            if args.json:
                print(json.dumps(got, ensure_ascii=False, indent=1))
            else:
                print(f"RESULT: {'OFF' if args.off else 'PRIORITY'}: {got['id']}")
        elif args.cmd == "ticket":
            by = args.by.strip() or default_holder("") or "owner"
            state, msg = ticket_entry(cwd, args.id, by=by, recheck=bool(args.recheck))
            print(f"RESULT: {state}: {msg}")
            return 0 if state in ("PASSED", "ALREADY", "NOTHING") else 5 if state == "BATTERY" else 3
        elif args.cmd == "wait":
            state, msg = wait(cwd, args.id, wait_s=args.wait)
            print(f"RESULT: {state}: {msg}")
            if state == "WAITING" and not args.no_keepalive:
                canon_wait_id = _resolve_keepalive_entry_id(cwd, args.id, allow_network=("wait --id" not in msg))
                if canon_wait_id and _spawn_keepalive(cwd, canon_wait_id):
                    print(f"Background heartbeat active for {canon_wait_id} (stays fresh past 3 h).")
            if state == "TURN":
                print('Lead the batch: python build/release_batch.py take --holder "<session>"')
            return 3 if state in ("LEFT_OUT", "GONE", "HALF_FORMED") else 0
        elif args.cmd == "keepalive":
            return run_keepalive(cwd, args.id, interval_s=max(1, args.interval))
        elif args.cmd == "take":
            batch = take(cwd, holder=args.holder, version=args.version, max_changes=args.max_changes,
                         flush_window=args.flush_window, scoped_first=args.scoped_first)
            if batch["entries"]:
                shell = batch.get("shell")
                print(f"RESULT: LEADER: batch {('v' + shell) if shell else '(no shell change)'} with {len(batch['entries'])} change(s)"
                      + (f"; version level {batch['levelWhy']}" if shell and batch.get("levelWhy") else "") + ".")
            else:
                print("RESULT: NOTHING: no change to release.")
        elif args.cmd == "drop":
            drop(cwd, args.entry, reason=args.reason, reset=args.reset)
        elif args.cmd == "done":
            done(cwd)
        elif args.cmd == "abort":
            abort_by_hand(cwd)
        elif args.cmd == "lead":
            state, msg = lead(cwd, holder=args.holder, version=args.version, max_changes=args.max_changes,
                              from_step=args.from_step, retries=args.retries, flush_window=args.flush_window,
                              full_gates=args.full_gates, scoped_first=args.scoped_first)
            print(f"RESULT: {state}: {msg}")
            return {"SHIPPED": 0, "NOTHING": 0, "BUSY": 4, "BATTERY": 5}.get(state, 1)
        elif args.cmd == "drive":
            state, msg = drive(cwd, holder=args.holder, max_changes=args.max_changes, batches=args.batches, wait_s=args.wait,
                               idle_s=args.idle, stopped_sessions=args.stopped_sessions, retries=args.retries,
                               auto_drop=args.auto_drop, flush_window=args.flush_window, full_gates=args.full_gates,
                               scoped_first=args.scoped_first)
            print(f"RESULT: {state}: {msg}")
            return {"EMPTY": 0, "DONE": 0, "WAITING": 0}.get(state, 1)
        elif args.cmd == "post-sweep":
            state, msg = post_sweep(cwd, if_idle=args.if_idle, dry=args.dry,
                                    stop_file=args.stop_file, result_file=args.result_file)
            print(f"RESULT: {state}: {msg}")
            return 0 if state in ("OK", "NOTHING", "DRY", "BUSY") else 1
        elif args.cmd == "revert-culprit":
            if not args.from_failed_sweep and not args.entry.strip():
                ap.error("revert-culprit requires --from-failed-sweep or --entry <id>")
            info = revert_culprit(cwd, entry_id=args.entry, from_failed_sweep=args.from_failed_sweep,
                                  stage_only=args.stage_only, dry=args.dry, holder=args.holder)
            if args.json:
                print(json.dumps(info, indent=2))
            else:
                print(f"RESULT: {'DRY' if info.get('dry') else 'STAGED'}: {info.get('soloCmd')}")
            return 0
        elif args.cmd == "sweep-drill":
            state, msg = sweep_drill(wait_s=args.wait, version=args.version)
            print(f"RESULT: {state}: {msg}")
            return {"SENT": 0, "QUEUED": 0, "WAITING": 4}.get(state, 3)
        elif args.cmd == "speed-retire":
            info = speed_retire(cwd, apply=args.apply)
            if args.json:
                print(json.dumps(info, indent=2))
            else:
                for r in info["found"]:
                    done = any(s["id"] == r["id"] for s in info["superseded"])
                    print(f"  {'SUPERSEDED' if done else ('WOULD MARK' if info['dry'] else 'LEFT')} {r['id']} "
                          f"({r['state']}{', v' + r['version'] if r['version'] else ''})")
                for s in info["skipped"]:
                    print(f"  SKIPPED {s['id']} ({s['state']}): {s['why']}")
            held = [s for s in info["skipped"] if "timing it now" in s["why"]]
            n = len(info["found"]) if info["dry"] else len(info["superseded"])
            print(f"RESULT: {'DRY' if info['dry'] else 'DONE'}: {n} legacy speed check mark(s) "
                  f"{'would be' if info['dry'] else ''} superseded{f', {len(held)} held by an older host (run again later)' if held else ''}"
                  f"{' (add --apply to write)' if info['dry'] else ''}".replace("  ", " "))
            return 3 if held else 0
        else:
            leave(cwd, args.id, force=args.force)
    except RL.LockError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    if len(sys.argv) == 4 and sys.argv[1] == "--wsl-merge-worker":
        sys.exit(_wsl_merge_worker_main(sys.argv[2], sys.argv[3]))
    sys.exit(main())
