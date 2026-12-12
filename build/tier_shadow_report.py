#!/usr/bin/env python3
"""ISABI Release Lanes: summarize tier telemetry toward the Phase 5 switch, one tier at a time (owner D4, 2026-12-10).

Evidence is a lead batch whose last row is a full-scope run that shipped (no failed gate): every check ran, so a miss
would have shown. A scoped fast-track batch (it ran only its mapped gates) or an attempt that failed and was given up
is no evidence. A narrow tier (Cosmetic, One industry, Cross-industry visual) is ready to go on when the log holds at
least 15 evidence batches in all and at least 10 of that tier run in shadow, with 0 misses in that tier. Switching it
on stays the owner's yes, and comes after the phone notice drill (`release_batch.py sweep-drill`) has a receipt with a
phone that took it: the report prints the setting that would do it (release_scope.TIERS_DEFAULT), never changes it.
Batches of a tier already live are counted apart (Phase 5 exit: first 10 live batches with their lock time).

One fleet-wide count (owner 2026-12-11): each PC logs only the batches it led and the misses its own preflights found,
so the live log's report first sends this PC's rows to the release room and reads every other PC's back
(release_tiers.FleetRoom; a copy tied to that room's id and address is kept in ~/.theo/isabi-tier-fleet.json), says
this PC's word (how many of its rows the room lacks), then counts them all. It offers the switch only when the room
was read to its end, holds every row of this PC, and every other PC said within a day that it holds all of its own (a
PC silent 14 days counts as retired); otherwise it says why and offers nothing. On the live log, --local and
ISABI_TIER_FLEET=off count this PC alone and offer nothing; a test's or a named log counts itself and offers on it, as
before. A false miss is withdrawn on the owner's word with --withdraw <row id> --why "...": the room drops it for
every PC, for good.

The phone notice drill counts fleet-wide too (owner 2026-12-11, "#1"): each PC's report sends its own drill receipt to
the release room as a `drill` row (never a batch, never a miss), and every PC counts the newest drill a phone took on
any PC. A PC's newest drill stands for that PC: one no device took replaces its older ones (run it again there), while
a drill another PC's phone took still counts and is named. A drill row can be withdrawn like any row. Why a count is
not one every PC is in goes out as `fleet.held` (one entry per reason, in the order found), so THEO's card can say it.

A PC THEO pairs counts as part of the fleet too (owner 2026-12-12, "#1"): a PC with no row in the room and no word was
not counted at all, while the report still said "counted on every PC". THEO's host service writes the PCs its fleet saw
within 14 days (~/.theo/isabi-tier-known-pcs.json, theo-hub unsaved-work.js writeReleaseTiersKnownPcs), and the live
log's count waits for each of them to say its word like a PC with rows: one that never said a word holds it (`unheard`),
and one THEO still sees is never counted as retired. A list THEO has not renewed within a day, or none, holds the count
too (`paired`): the fleet could not be read.
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
import pathlib
import re
import statistics
import sys
import tempfile
import time
from collections import Counter

BUILD_ROOT = pathlib.Path(__file__).resolve().parent
if str(BUILD_ROOT) not in sys.path:
    sys.path.insert(0, str(BUILD_ROOT))

import release_scope as RS  # noqa: E402
import release_tiers as RT  # noqa: E402

MIN_BATCHES = 15        # evidence batches in the log, all tiers together
MIN_TIER_BATCHES = 10   # shadow evidence batches of the tier itself
LIVE_EXIT_BATCHES = 10  # Phase 5 exit: live batches logged per tier
# The phone notice drill's receipt (release_batch.py _post_sweep_dir() / SWEEP_DRILL_RECEIPT_FILE; verify_release_tiers 4c).
POST_SWEEP_DIR_ENV = "ISABI_POST_SWEEP_DIR"
DRILL_RECEIPT_FILE = "drill-notice-receipt.json"
# Every PC's rows as last read from the release room (cursor + rows), so a report reads only what is new.
FLEET_CACHE_ENV = "ISABI_TIER_FLEET_CACHE"
FLEET_CACHE_NAME = "isabi-tier-fleet.json"
FLEET_MAX_PAGES = 60          # 30,000 rows in one run, past the room's 20,000-row cap
FLEET_ADD_MAX_CALLS = 40      # 2,000 of this PC's rows sent in one run (a first run sends its whole history)
# Every PC says after each report run how many of its rows the room still lacks (POST /release/tiers/report); its THEO
# service runs the report within a minute of a new row and at least every 6 h. A PC silent for a day holds the count
# unchecked (it may hold a row it could not send); one silent for 14 days counts as retired and is named, not waited for.
FLEET_PC_STALE_S = 24 * 3600
FLEET_PC_RETIRED_S = 14 * 24 * 3600
# THEO's list of the PCs it pairs (theo-hub unsaved-work.js RELEASE_TIERS_KNOWN_NAME, written by its host service):
# {"v": 1, "at": when THEO last read its fleet, "pcs": [{"pc": the PC's name in the room, "seenAt": when THEO last saw it}]}.
FLEET_KNOWN_ENV = "ISABI_TIER_FLEET_KNOWN"
FLEET_KNOWN_NAME = "isabi-tier-known-pcs.json"
FLEET_KNOWN_MAX_PCS = 64


def _is_evidence(b: dict) -> bool:
    """A full-scope run that shipped: its last row has releaseScope full and no failed gate."""
    return str(b.get("releaseScope") or "") == "full" and not str(b.get("failedGate") or "").strip()


def phone_drill_receipt(path: str | pathlib.Path | None = None) -> dict | None:
    """The last phone notice drill's receipt on this PC (None when there is none or it is unreadable)."""
    if path is None:
        raw = (os.environ.get(POST_SWEEP_DIR_ENV) or "").strip()
        path = (pathlib.Path(raw) if raw else pathlib.Path.home() / ".theo" / "release-post-sweep") / DRILL_RECEIPT_FILE
    try:
        doc = json.loads(pathlib.Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(doc, dict):
        return None
    try:
        ok_n, dev_n = int(doc.get("ok") or 0), int(doc.get("devices") or 0)
    except (TypeError, ValueError):
        return None
    return {"ok": ok_n, "devices": dev_n, "sentAt": str(doc.get("sentAt") or ""), "key": str(doc.get("key") or "")}


DRILL_SOURCE = "drill"   # a drill row's `source` in the release room (no lead row, no miss)
DRILL_KEY_RE = re.compile(r"^isabi-rel-sweep-drill-\d{8}T\d{6}Z-[0-9a-f]{6}$")   # release_batch.py SWEEP_DRILL_KEY_PREFIX


def drill_row(receipt: dict | None, *, pc: str) -> dict | None:
    """This PC's drill receipt as a release room row (None when there is none, or its key is not a drill's). Its id is
    the receipt's (key and send time), the same on every read and never the PC's name, like a logged row's."""
    if not receipt or not DRILL_KEY_RE.match(str(receipt.get("key") or "")):
        return None
    sent = str(receipt.get("sentAt") or "")[:32]
    rid = "t-" + hashlib.sha256(f"isabi-tier-drill-v1\n{receipt['key']}\n{sent}".encode("utf-8")).hexdigest()[:32]
    return {"id": rid, "pc": pc, "source": DRILL_SOURCE, "at": sent, "drillKey": str(receipt["key"]),
            "ok": max(0, _as_int(receipt.get("ok"))), "devices": max(0, _as_int(receipt.get("devices")))}


def _is_drill(r: dict) -> bool:
    """A drill row as drill_row writes it: never one that carries a miss, and only with a drill's key (red-team round 1:
    any other row marked drill stays a row, so a miss on it still counts)."""
    return (str(r.get("source") or "") == DRILL_SOURCE and not r.get("tierMiss")
            and bool(DRILL_KEY_RE.match(str(r.get("drillKey") or ""))))


def fleet_drills(drill_rows: list[dict], me: str) -> tuple[dict | None, list[dict]]:
    """(the drill that counts, each PC's newest drill). A PC's newest drill stands for that PC (a later one no device
    took replaces its older ones); the one that counts is the newest of those a phone took, on any PC. With none a
    phone took, the newest drill of any PC is returned (it says to run it again); with no drill at all, None."""
    newest: dict[str, dict] = {}
    for r in drill_rows:
        pc = str(r.get("pc") or me)
        k = (str(r.get("at") or ""), str(r.get("drillKey") or ""))
        cur = newest.get(pc)
        if cur is None or k > (str(cur.get("at") or ""), str(cur.get("drillKey") or "")):
            newest[pc] = r
    # A phone count above the devices pushed to is no more than those devices.
    per_pc = sorted(({"pc": pc, "ok": min(max(0, _as_int(r.get("ok"))), max(0, _as_int(r.get("devices")))),
                      "devices": max(0, _as_int(r.get("devices"))),
                      "sentAt": str(r.get("at") or ""), "key": str(r.get("drillKey") or ""), "own": pc == me,
                      "id": str(r.get("id") or "")} for pc, r in newest.items()),
                    key=lambda d: (d["sentAt"], d["key"]), reverse=True)
    took = [d for d in per_pc if d["ok"] > 0]
    return (took[0] if took else (per_pc[0] if per_pc else None)), per_pc


def _lead_batches(rows: list[dict]) -> list[dict]:
    """One record per lead batch: the last row of each lock id (a failed attempt and the shipped run share one),
    every row without a lock id on its own."""
    by_lock: dict[str, dict] = {}
    anon: list[dict] = []
    for r in rows:
        if str(r.get("source") or "lead") != "lead":
            continue
        lid = str(r.get("lockId") or "").strip()
        if lid:
            by_lock[lid] = r
        else:
            anon.append(r)
    return [*by_lock.values(), *anon]


def _read_log_lines(p: pathlib.Path) -> list[tuple[int, str, dict]]:
    """(line number among the log's non-empty lines, the line, its row) for every row that reads as one."""
    out: list[tuple[int, str, dict]] = []
    if not p.is_file():
        return out
    n = -1
    for raw in p.read_text(encoding="utf-8", errors="replace").splitlines():
        s = raw.strip()
        if not s:
            continue
        n += 1
        try:
            row = json.loads(s)
        except json.JSONDecodeError:
            continue
        if isinstance(row, dict):
            out.append((n, s, row))
    return out


def fleet_cache_path(override: str | pathlib.Path | None = None) -> pathlib.Path:
    if override:
        return pathlib.Path(override)
    env_p = (os.environ.get(FLEET_CACHE_ENV) or "").strip()
    return pathlib.Path(env_p) if env_p else pathlib.Path.home() / ".theo" / FLEET_CACHE_NAME


def _as_int(v, default: int = 0) -> int:
    try:
        return int(v) if not isinstance(v, bool) else default
    except (TypeError, ValueError, OverflowError):
        return default


class FleetCache:
    """Every PC's rows as last read from one release room: the room's id and address, the read cursor, the rows held,
    and the ids withdrawn there (their tombstones)."""

    def __init__(self, room_id: str = "", base: str = "", last_seq: int = 0, rows: dict | None = None,
                 withdrawn: set | None = None, tombs: dict | None = None):
        self.room_id, self.base, self.last_seq = room_id, base, last_seq
        self.rows: dict[str, dict] = rows or {}
        self.withdrawn: set[str] = withdrawn or set()
        self.tombs: dict[str, dict] = tombs or {}   # withdrawn id -> {by, why, at}: shown in every report

    def reset(self, room_id: str = "", base: str = "") -> None:
        self.__init__(room_id, base)


def _read_fleet_cache(path: pathlib.Path) -> FleetCache:
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return FleetCache()
    if not isinstance(doc, dict) or doc.get("v") != 2 or not isinstance(doc.get("rows"), list):
        return FleetCache()   # v1 (no room id) is read again from the start
    rows: dict[str, dict] = {}
    for r in doc["rows"]:
        if isinstance(r, dict) and RT.FLEET_ROW_ID_RE.match(str(r.get("id") or "")) and RT.FLEET_PC_RE.match(str(r.get("pc") or "")):
            rows[r["id"]] = r
    withdrawn = {str(w) for w in (doc.get("withdrawn") or []) if RT.FLEET_ROW_ID_RE.match(str(w))}
    tombs = {k: v for k, v in (doc.get("tombs") or {}).items() if k in withdrawn and isinstance(v, dict)} if isinstance(doc.get("tombs"), dict) else {}
    last = max(0, _as_int(doc.get("lastSeq")))
    return FleetCache(str(doc.get("roomId") or ""), str(doc.get("base") or ""), last if (rows or withdrawn) else 0, rows,
                      withdrawn, tombs)


def _write_fleet_cache(path: pathlib.Path, c: FleetCache) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=str(path.parent))
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as fh:
            json.dump({"v": 2, "roomId": c.room_id, "base": c.base, "lastSeq": int(c.last_seq), "rows": list(c.rows.values()),
                       "withdrawn": sorted(c.withdrawn), "tombs": c.tombs}, fh, ensure_ascii=False)
        os.replace(tmp, path)
    except OSError:
        pass


def _short(exc: BaseException) -> str:
    return re.sub(r"\s+", " ", f"{type(exc).__name__}: {exc}").strip()[:200]


def _room_base(room) -> str:
    try:
        return str(room.base()) if hasattr(room, "base") else ""
    except Exception:   # noqa: BLE001
        return ""


def _held(kind: str, pc: str = "", at: str = "", n: int = 0) -> dict:
    """One reason the count is not one every PC is in (THEO's card words it): `kind` room, own, paired, stale, newer,
    unsent, behind, silent, unheard (sync_fleet) or one-pc (summarize_shadow_log); the PC it waits for, the time it
    waits since (its last word, or its newest row) and a count where one applies."""
    return {"kind": kind, "pc": pc[:64], "at": at[:32], "n": max(0, int(n))}


def known_pcs_path(override: str | pathlib.Path | None = None) -> pathlib.Path:
    if override:
        return pathlib.Path(override)
    env_p = (os.environ.get(FLEET_KNOWN_ENV) or "").strip()
    return pathlib.Path(env_p) if env_p else pathlib.Path.home() / ".theo" / FLEET_KNOWN_NAME


def read_known_pcs(source: str | pathlib.Path | list | None = None, *,
                   now_ms: int | None = None) -> tuple[list[dict] | None, str]:
    """The PCs THEO pairs: ([{"pc", "seenAt" (ms)}], "") from a list of those or from THEO's file (None: its default
    path), or (None, why it could not be read). THEO's file must be its own shape and renewed within a day (by this
    PC's clock: THEO wrote it here). The 14-day cut on `seenAt` is sync_fleet's, on the room's clock."""
    now = now_ms if now_ms is not None else int(time.time() * 1000)
    if isinstance(source, list):
        items = source
    else:
        p = known_pcs_path(source)
        try:
            doc = json.loads(p.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return None, "THEO has not written its list of paired PCs on this PC (its host service writes it)"
        except (OSError, ValueError) as exc:
            return None, f"THEO's list of paired PCs could not be read ({_short(exc)})"
        if not isinstance(doc, dict) or doc.get("v") != 1 or not isinstance(doc.get("pcs"), list):
            return None, "THEO's list of paired PCs is not in a shape this report reads"
        at_ms = _parse_iso_ms(str(doc.get("at") or ""))
        if not at_ms or now - at_ms > FLEET_PC_STALE_S * 1000:
            age = f"{(now - at_ms) / 3_600_000:.0f} h old" if at_ms else "undated"
            return None, f"THEO's list of paired PCs is {age} (THEO's host service renews it while it reads its fleet)"
        items = doc["pcs"]
    best: dict[str, int] = {}
    for it in items[:FLEET_KNOWN_MAX_PCS * 2]:
        if not isinstance(it, dict):
            continue
        name = str(it.get("pc") or "")
        seen = it.get("seenAt")
        seen_ms = _as_int(seen) if isinstance(seen, int) else _parse_iso_ms(str(seen or ""))
        if RT.FLEET_PC_RE.match(name) and seen_ms > 0:
            best[name] = max(best.get(name, 0), seen_ms)
    return [{"pc": k, "seenAt": v} for k, v in sorted(best.items())][:FLEET_KNOWN_MAX_PCS], ""


def _iso_of_ms(ms: int) -> str:
    try:
        return dt.datetime.fromtimestamp(ms / 1000, dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z") if ms > 0 else ""
    except (OverflowError, OSError, ValueError):
        return ""


def sync_fleet(local: list[tuple[int, str, dict]], *, room, pc: str, cache_path: pathlib.Path,
               drill: dict | None = None,
               known: tuple[list[dict] | None, str] | None = None) -> tuple[list[dict], set[str], dict]:
    """Send this PC's rows the release room lacks (its drill receipt's row, `drill`, among them), read every row added
    since the last read, and say this PC's word.

    Returns (every PC's rows as last read, the ids withdrawn in the room, info). `info["checked"]` is True only when the
    room was read to its end, holds every row of this PC's log the report counts, and every other PC that reported in
    the last 14 days said within a day that the room holds all of its rows. `info["held"]` says why not, one entry per
    reason (_held). `known` is read_known_pcs()'s answer (None: no list is checked): every PC THEO saw within 14 days
    must have said its word as well, rows or none, and is never counted as retired; a list not read holds the count."""
    c = _read_fleet_cache(cache_path)
    base = _room_base(room)
    if base and c.base and c.base != base:   # this PC now reads another room: nothing cached is that room's
        c.reset(base=base)
    c.base = base or c.base
    info: dict = {"checked": False, "unsent": 0, "error": "", "reports": [], "held": []}
    held: list[dict] = info["held"]
    pcs_said: list[dict] = []
    server_ms = 0

    def pull() -> None:
        nonlocal pcs_said, server_ms
        for _ in range(FLEET_MAX_PAGES):
            res = room.pull(c.last_seq)
            if not isinstance(res, dict) or not res.get("ok") or not isinstance(res.get("rows"), list):
                raise ValueError("the release room answered without its tier rows")
            rid = str(res.get("roomId") or "")
            if rid and c.room_id and rid != c.room_id:   # another room at the same address (it was made again)
                c.reset(room_id=rid, base=c.base)
                continue
            c.room_id = c.room_id or rid
            rev = _as_int(res.get("rev"), -1)
            if 0 <= rev < c.last_seq:   # the room's rows were cleared: read them all again (and send this PC's again)
                c.reset(room_id=c.room_id, base=c.base)
                continue
            for r in res["rows"]:
                r = r if isinstance(r, dict) else {}
                rid_r, rpc, row = str(r.get("id") or ""), str(r.get("pc") or ""), r.get("row")
                if not isinstance(row, dict):
                    continue
                if RT.FLEET_TOMB_ID_RE.match(rid_r) and RT.FLEET_ROW_ID_RE.match(str(row.get("withdraws") or "")):
                    c.withdrawn.add(row["withdraws"])
                    c.rows.pop(row["withdraws"], None)
                    c.tombs[row["withdraws"]] = {"by": str(row.get("pc") or rpc)[:64], "why": str(row.get("why") or "")[:200],
                                                 "at": str(row.get("at") or "")[:32]}
                elif RT.FLEET_ROW_ID_RE.match(rid_r) and RT.FLEET_PC_RE.match(rpc) and rid_r not in c.withdrawn:
                    c.rows[rid_r] = {**row, "id": rid_r, "pc": rpc}
            nxt = _as_int(res.get("lastSeq"), -1)
            if nxt < c.last_seq:
                raise ValueError("the release room's cursor went back")
            c.last_seq = nxt
            pcs_said = [p for p in (res.get("pcs") or []) if isinstance(p, dict)]
            server_ms = _as_int(res.get("serverTime"))
            if not res.get("more"):
                return
        raise ValueError(f"the release room holds more than {FLEET_MAX_PAGES} pages of rows")

    mine_all = [RT.fleet_row(row, pc=pc, n=n, line=line) for n, line, row in local if RT.fleet_wanted(row)]
    if drill:   # this PC's drill receipt, sent with its rows; ahead of them, so the word's "newest" stays its log's last
        mine_all.insert(0, drill)   # row (a drill sent once, then trimmed by the room, never reads as a missing newest)
    problems: list[str] = []
    try:
        pull()
        mine = [r for r in mine_all if r["id"] not in c.withdrawn]
        missing = [r for r in mine if r["id"] not in c.rows]
        send_err = ""
        if missing:
            try:
                for i in range(0, min(len(missing), RT.FLEET_ADD_MAX_ROWS * FLEET_ADD_MAX_CALLS), RT.FLEET_ADD_MAX_ROWS):
                    res = room.add(missing[i:i + RT.FLEET_ADD_MAX_ROWS])
                    if not isinstance(res, dict) or not res.get("ok"):
                        raise ValueError("the release room did not take this PC's rows")
            except Exception as exc:   # noqa: BLE001 - the count stays unchecked; this PC still says how many are left
                send_err = _short(exc)
            pull()   # they come back with their place in the room: the proof it holds them
        mine = [r for r in mine_all if r["id"] not in c.withdrawn]
        unsent = sum(1 for r in mine if r["id"] not in c.rows)
        info["unsent"] = unsent
        if unsent:
            problems.append(send_err or f"{unsent} of this PC's rows are not in the release room yet")
            held.append(_held("own", pc, n=unsent))
        try:
            room.report(pc, unsent, mine[-1]["id"] if mine else "")
        except Exception as exc:   # noqa: BLE001 - the other PCs see this PC's older word (stale after a day)
            problems.append(f"this PC's word did not reach the release room ({_short(exc)})")
            held.append(_held("own", pc))
        now_ms = server_ms or int(time.time() * 1000)
        # The PCs THEO pairs, seen within 14 days (by the room's clock: THEO stamps them on its store's), less this one.
        known_seen: dict[str, int] = {}
        if known is not None:
            known_list, known_err = known
            if known_list is None:
                problems.append(known_err or "THEO's list of paired PCs could not be read")
                held.append(_held("paired"))
            else:
                known_seen = {str(k["pc"]): _as_int(k.get("seenAt")) for k in known_list
                              if str(k.get("pc") or "") != pc and now_ms - _as_int(k.get("seenAt")) <= FLEET_PC_RETIRED_S * 1000}
            info["known"] = sorted(known_seen) if known_list is not None else None
        # Each other PC's newest row here (its own clock): a PC still adding rows is never retired, and one whose rows
        # are newer than its last word (by more than an hour of clock drift) has not said they are all here.
        newest_at: dict[str, str] = {}
        for r in c.rows.values():
            rp = str(r.get("pc") or "")
            if rp != pc:
                newest_at[rp] = max(newest_at.get(rp, ""), str(r.get("at") or ""))
        said = {}
        for p in pcs_said:
            ppc = str(p.get("pc") or "")
            if not RT.FLEET_PC_RE.match(ppc) or ppc == pc:
                continue
            said_ms = _as_int(p.get("reportedAt"))
            age = max(0, now_ms - said_ms) / 1000
            row_ms = _parse_iso_ms(newest_at.get(ppc, ""))
            rows_age = max(0, now_ms - row_ms) / 1000 if row_ms else None
            if age > FLEET_PC_RETIRED_S and (rows_age is None or rows_age > FLEET_PC_RETIRED_S) and ppc not in known_seen:
                state = "retired"   # a PC THEO still sees is never retired: its word is only stale
            elif age > FLEET_PC_STALE_S:
                state = "stale"
            elif row_ms and row_ms > said_ms + 3600 * 1000:
                state = "newer"
            else:
                state = "ok"
            newest = str(p.get("newest") or "")
            if state == "ok" and _as_int(p.get("unsent")) > 0:
                state = "unsent"
            elif state == "ok" and newest and newest not in c.rows and newest not in c.withdrawn:
                state = "behind"
            said[ppc] = state
            said_at = _iso_of_ms(said_ms)
            info["reports"].append({"pc": ppc, "state": state, "hoursAgo": round(age / 3600, 1), "unsent": _as_int(p.get("unsent")),
                                    "saidAt": said_at})
            if state == "stale":
                problems.append(f"{ppc} last said it sent its rows {age / 3600:.0f} h ago")
                held.append(_held("stale", ppc, said_at))
            elif state == "newer":
                problems.append(f"{ppc} has rows newer than its last word that its rows are all here")
                held.append(_held("newer", ppc, newest_at.get(ppc, "")))
            elif state == "unsent":
                problems.append(f"{ppc} has {_as_int(p.get('unsent'))} rows not in the release room yet")
                # No time: that PC's word moves on with each of its runs, and the card must not change with it.
                held.append(_held("unsent", ppc, n=_as_int(p.get("unsent"))))
            elif state == "behind":
                problems.append(f"{ppc}'s newest row is not in the release room")
                held.append(_held("behind", ppc))
        # A PC whose rows are here but which never said a word (it has no THEO service running the report): its rows may
        # not all be here. One whose newest row is 14 days old counts as retired.
        for rp, at in sorted((k, v) for k, v in newest_at.items() if k not in said):
            at_ms = _parse_iso_ms(at)
            if at_ms and now_ms - at_ms > FLEET_PC_RETIRED_S * 1000 and rp not in known_seen:
                info["reports"].append({"pc": rp, "state": "retired", "hoursAgo": round((now_ms - at_ms) / 3_600_000, 1), "unsent": 0})
                continue
            info["reports"].append({"pc": rp, "state": "silent", "hoursAgo": None, "unsent": 0})
            problems.append(f"{rp} has rows here but never said it sent them all")
            held.append(_held("silent", rp, at))
        # A PC THEO pairs with no row here and no word (owner 2026-12-12, "#1"): its THEO service runs no tier report
        # that reads the room (none, or an older one), so any batch it led or miss it found is not in this count.
        for kp in sorted(k for k in known_seen if k not in said and k not in newest_at):
            info["reports"].append({"pc": kp, "state": "unheard", "hoursAgo": None, "unsent": 0})
            problems.append(f"{kp} is paired with THEO but never said a word to the release room")
            held.append(_held("unheard", kp))
    except Exception as exc:   # noqa: BLE001 - any failure leaves the count unchecked, never a crash
        problems.append(_short(exc))
        held.insert(0, _held("room"))   # the room not read (or read only in part): the first reason
        info["unsent"] = sum(1 for r in mine_all if r["id"] not in c.withdrawn and r["id"] not in c.rows)
    info["checked"] = not problems
    info["error"] = "; ".join(problems)[:400]
    info["roomId"] = c.room_id
    # Rows withdrawn on the owner's word are named in every report (and the push), never hidden.
    info["withdrawnCount"] = len(c.withdrawn)
    info["withdrawn"] = sorted(({"id": k, **v} for k, v in c.tombs.items()), key=lambda w: str(w.get("at") or ""), reverse=True)[:10]
    _write_fleet_cache(cache_path, c)
    return list(c.rows.values()), set(c.withdrawn), info


def _parse_iso_ms(s: str) -> int:
    try:
        return int(dt.datetime.fromisoformat(str(s).replace("Z", "+00:00")).timestamp() * 1000)
    except (TypeError, ValueError, OverflowError):
        return 0


def summarize_shadow_log(
    path: str | pathlib.Path | None = None,
    *,
    drill_receipt: str | pathlib.Path | None = None,
    fleet=None,
    fleet_cache: str | pathlib.Path | None = None,
    pc: str | None = None,
    known_pcs: str | pathlib.Path | list | None = None,
) -> dict:
    """The Phase 5 report. `fleet`: None decides by itself (the live log counts every PC's rows through the release
    room; any other log, or ISABI_TIER_FLEET=off, this log alone); False, this log alone; or a room object with
    `pull(after)` / `add(rows)` / `report(pc, unsent, newest)` (release_tiers.FleetRoom; tests pass a stand-in).
    The switch is offered on the live log only from a count every PC is in; a test's or a named log offers it on its
    own rows, as before. `known_pcs`: the PCs THEO pairs (read_known_pcs: a list, or a path to THEO's file); None reads
    THEO's own file for the live log's count through the room and no list anywhere else (a test's stand-in room)."""
    p = RT.shadow_log_path(path)
    local = _read_log_lines(p)
    me = RT.fleet_pc(pc)
    live_log = RT.is_live_shadow_log(p)

    if fleet is False:
        fleet_mode, room = "local", None
    elif fleet is not None:
        fleet_mode, room = "room", fleet
    elif RT.fleet_off():
        fleet_mode, room = "off", None
    elif not live_log:
        fleet_mode, room = "local", None
    else:
        fleet_mode, room = "room", (RT.FleetRoom() if RT.FleetRoom.available() else None)

    fleet_info: dict = {"mode": fleet_mode, "checked": fleet_mode != "room", "unsent": 0, "error": "", "thisPc": me,
                        "reports": [], "held": []}
    # This PC's drill receipt, as the row the room holds for it (every PC counts the newest one a phone took). Only the
    # receipt release_batch.py sweep-drill waits for goes to the room (red-team round 1, High: a file named with
    # --drill-receipt on the live log would count on every PC); a named one counts in this run's answer only, as before.
    my_drill = drill_row(phone_drill_receipt(drill_receipt), pc=me)
    send_drill = my_drill if (drill_receipt is None or (fleet is not None and fleet is not False)) else None
    # Every row once, keyed by its id: the room's copies, then this log's own (the same rows of this PC, and the rows
    # the room is not sent), less any the owner withdrew in the room.
    by_id: dict[str, dict] = {}
    withdrawn: set[str] = set()
    if fleet_mode == "room":
        if room is None:
            fleet_info["error"] = "this checkout has no release room (its release backend is git, or this is CI)"
            fleet_info["held"] = [_held("one-pc")]
            cached = _read_fleet_cache(fleet_cache_path(fleet_cache))
            by_id.update(cached.rows)
            withdrawn = cached.withdrawn
            fleet_info["withdrawnCount"] = len(withdrawn)
            fleet_info["withdrawn"] = sorted(({"id": k, **v} for k, v in cached.tombs.items()),
                                             key=lambda w: str(w.get("at") or ""), reverse=True)[:10]
        else:
            # Every PC THEO pairs (owner 2026-12-12, "#1"): read for the live log's own count, or as a caller names it.
            known = (read_known_pcs(known_pcs) if known_pcs is not None
                     else read_known_pcs() if (fleet is None and live_log) else None)
            fleet_rows, withdrawn, got = sync_fleet(local, room=room, pc=me, cache_path=fleet_cache_path(fleet_cache),
                                                    drill=send_drill, known=known)
            fleet_info.update(got)
            by_id.update({r["id"]: r for r in fleet_rows})
    elif live_log:   # --local or ISABI_TIER_FLEET=off on the live log: one PC's count, offered nowhere
        fleet_info["held"] = [_held("one-pc")]
    for n, line, row in local:
        rid = RT.fleet_row_id(line)
        by_id[rid] = {**row, "id": rid, "pc": me, "n": n}
    if my_drill:   # this PC's own receipt counts here whether or not the room holds it yet
        by_id[my_drill["id"]] = my_drill
    for rid in withdrawn:
        by_id.pop(rid, None)
    # A drill row is no batch and no miss: drills are read apart (fleet_drills), and only on a count that reads the
    # room; a test's or a named log reads this PC's receipt alone, as before.
    drills = [r for r in by_id.values() if _is_drill(r) and (fleet_mode == "room" or r.get("pc") == me)]
    # One lock's rows are all on the PC that led it, in its log's order: that order (PC, line) decides a lock's last
    # row, whatever the PCs' clocks say. Misses read newest last by their time.
    rows = sorted((r for r in by_id.values() if not _is_drill(r)), key=lambda r: (str(r.get("pc") or ""), _as_int(r.get("n"))))

    batches = _lead_batches(rows)
    evidence = [b for b in batches if _is_evidence(b)]
    tier_counts = Counter(str(b.get("releaseTier") or "shared") for b in batches)
    misses = sorted((r for r in rows if r.get("tierMiss")), key=lambda r: (str(r.get("at") or ""), str(r.get("pc") or ""), _as_int(r.get("n"))))
    _mode, live_now = RS.tiers_setting()

    tiers: dict[str, dict] = {}
    for t in RS.NARROW_TIERS:
        mine = [b for b in evidence if str(b.get("releaseTier") or "shared") == t]
        # A run lead narrowed at some step (then finished under shadow) did not run every check: no shadow evidence.
        shadow_n = sum(1 for b in mine if str(b.get("mode") or "shadow") != "on" and not b.get("tierNarrowed"))
        live_rows = [b for b in mine if str(b.get("mode") or "") == "on"]
        lock_secs = [float(b["lockSecs"]) for b in live_rows if isinstance(b.get("lockSecs"), (int, float))]
        t_misses = [m for m in misses if str(m.get("releaseTier") or "") == t]
        tiers[t] = {
            "name": RT.tier_display_name(t),
            "shadowBatches": shadow_n,
            "liveBatches": len(live_rows),
            "liveLockSecsMedian": round(statistics.median(lock_secs), 1) if lock_secs else None,
            "misses": len(t_misses),                                   # every PC's
            "ownMisses": sum(1 for m in t_misses if m.get("pc") == me),   # this PC's log's (THEO draws the others' apart)
            "ready": len(evidence) >= MIN_BATCHES and shadow_n >= MIN_TIER_BATCHES and not t_misses,
            "live": t in live_now,
        }
    ready = [t for t in RS.NARROW_TIERS if tiers[t]["ready"]]
    switch_to = [t for t in RS.NARROW_TIERS if tiers[t]["live"] or tiers[t]["ready"]]
    drill, drills_by_pc = fleet_drills(drills, me)
    drill_ok = bool(drill and drill["ok"] > 0)
    # The live log offers the switch only from a count every PC is in (--local or ISABI_TIER_FLEET=off count one PC).
    fleet_ok = bool(fleet_info["checked"]) and (fleet_mode == "room" or not live_log)
    fleet_info["offers"] = fleet_ok
    new_ready = any(tiers[t]["ready"] and not tiers[t]["live"] for t in RS.NARROW_TIERS)
    per_pc: dict[str, dict] = {}
    for r in rows:
        per_pc.setdefault(str(r.get("pc") or me), {"rows": 0, "batches": 0, "evidence": 0})["rows"] += 1
    for b in batches:
        per_pc[str(b.get("pc") or me)]["batches"] += 1
    for b in evidence:
        per_pc[str(b.get("pc") or me)]["evidence"] += 1
    fleet_info["pcs"] = [{"pc": k, **v} for k, v in sorted(per_pc.items(), key=lambda kv: (-kv[1]["batches"], kv[0]))]
    fleet_info["newestAt"] = max((str(r.get("at") or "") for r in rows), default="")
    return {
        "logPath": str(p),
        "totalRows": len(rows),
        "distinctBatches": len(batches),
        "evidenceBatches": len(evidence),
        "byTier": {t: tier_counts[t] for t in (*RS.NARROW_TIERS, "shared")},
        "tiers": tiers,
        "liveTiers": [t for t in RS.NARROW_TIERS if t in live_now],
        "readyTiers": ready,
        # The drill that counts: the newest a phone took on any PC (`pc`, `own`), else the newest of any PC, else None.
        "phoneDrill": drill,
        "phoneDrills": drills_by_pc,   # each PC's newest drill, newest first
        # What TIERS_DEFAULT would read with every ready tier switched on (owner's yes per tier); "" = nothing new, the
        # phone notice drill has no receipt with a phone that took it yet (it comes first), or the count could not be
        # checked against every PC's rows.
        "switchSetting": ",".join(switch_to) if (new_ready and drill_ok and fleet_ok) else "",
        "switchWaitsForDrill": bool(new_ready and not drill_ok),
        "switchWaitsForFleet": bool(new_ready and not fleet_ok),
        "fleet": fleet_info,
        "missCount": len(misses),
        "ownMissCount": sum(1 for m in misses if m.get("pc") == me),
        "misses": [
            {
                "at": m.get("at"),
                "version": m.get("version"),
                "releaseTier": m.get("releaseTier"),
                "tierMissGate": m.get("tierMissGate"),
                "pc": str(m.get("pc") or me),
                "own": m.get("pc") == me,
                "id": str(m.get("id") or ""),   # for --withdraw, on the owner's word that it was a false miss
            }
            for m in misses
        ],
        "readyForPhase5": all(tiers[t]["ready"] for t in RS.NARROW_TIERS),
    }


def _fleet_line(rep: dict) -> str:
    f = rep.get("fleet") or {}
    pcs = ", ".join(f"{d['pc']} {d['batches']} batch{'es' if d['batches'] != 1 else ''}" for d in (f.get("pcs") or []))
    mode = f.get("mode")
    retired = [r["pc"] for r in (f.get("reports") or []) if r.get("state") == "retired"]
    retired_txt = f" ({', '.join(retired)} silent 14 days: counted as retired)" if retired else ""
    known = f.get("known")
    paired_txt = (f"; THEO's other paired PCs said their word: {', '.join(known)}" if known
                  else "; THEO pairs no other PC" if known is not None else "")
    if mode == "room" and f.get("checked"):
        return f"  Counted on every PC through the release room: {pcs or 'no batch yet'}{retired_txt}{paired_txt}"
    if mode == "room":
        return (f"  Fleet count NOT checked ({f.get('error') or 'the release room was not read'}): the counts below may "
                f"lack another PC's batches or misses, so no tier is offered until it is. Counted: {pcs or 'nothing'}")
    held = "" if f.get("offers") else ": no tier is offered from one PC's count of the live log"
    if mode == "off":
        return f"  Counted from this PC's log only (ISABI_TIER_FLEET=off){held}"
    return f"  Counted from this log only (no release room read){held}"


def format_report(rep: dict) -> str:
    lines = [
        f"Shadow Log: {rep['logPath']} ({rep['totalRows']} rows across {rep['distinctBatches']} batches, "
        f"{rep['evidenceBatches']} of them full runs that shipped; a tier needs {MIN_BATCHES} of those in all)",
        _fleet_line(rep),
    ]
    for t in RS.NARROW_TIERS:
        d = rep["tiers"][t]
        state = "Live" if d["live"] else "Ready" if d["ready"] else "Not ready"
        live_txt = ""
        if d["live"] or d["liveBatches"]:
            med = f", median lock {d['liveLockSecsMedian']:.0f} s" if d["liveLockSecsMedian"] is not None else ""
            live_txt = f" | live batches {d['liveBatches']}/{LIVE_EXIT_BATCHES}{med}"
        lines.append(f"  {d['name']}: {d['shadowBatches']}/{MIN_TIER_BATCHES} in shadow, {d['misses']} misses | {state}{live_txt}")
    lines.append(f"  Shared core: {rep['byTier']['shared']}")
    live = ", ".join(rep["tiers"][t]["name"] for t in rep["liveTiers"]) or "none"
    lines.append(f"  Misses: {rep['missCount']} | Live by this checkout's setting: {live}")
    d = rep.get("phoneDrill")
    per_pc = [x for x in (rep.get("phoneDrills") or []) if isinstance(x, dict)]
    fleet_room = (rep.get("fleet") or {}).get("mode") == "room"
    many = len((rep.get("fleet") or {}).get("pcs") or []) > 1 or any(not x.get("own", True) for x in per_pc)

    def on_pc(x: dict) -> str:
        return f" on {x['pc']}" if x.get("pc") and (many or not x.get("own", True)) else ""

    def row_id(x: dict) -> str:   # for --withdraw, on the owner's word that a drill did not reach the phone
        return f" [{x['id']}]" if x.get("id") else ""

    if d and d["ok"] > 0:
        lines.append(f"  Phone notice drill: pushed to {d['ok']} of {d['devices']} THEO device(s) at {d['sentAt']}{on_pc(d)}{row_id(d)}")
    elif d:
        lines.append(f"  Phone notice drill: no device took it ({d['sentAt']}{on_pc(d)}); run it again: python build/release_batch.py sweep-drill{row_id(d)}")
    elif fleet_room:
        lines.append("  Phone notice drill: not run on any PC yet (python build/release_batch.py sweep-drill)")
    else:
        lines.append("  Phone notice drill: not run on this PC (python build/release_batch.py sweep-drill)")
    # A PC whose newest drill no device took is named even while another PC's counts: its own pushes may not arrive.
    for x in per_pc:
        if d and x.get("id") and x.get("id") == d.get("id"):
            continue
        if x["ok"] == 0:
            lines.append(f"    {x['pc']}'s newest drill reached no device ({x['sentAt']}); run it again there{row_id(x)}")
    names = ", ".join(rep["tiers"][t]["name"] for t in rep["readyTiers"] if not rep["tiers"][t]["live"])
    if rep["switchSetting"]:
        lines.append(f"  Ready to switch on with the owner's yes: {names} "
                     f"(release_scope.py TIERS_DEFAULT = \"{rep['switchSetting']}\", pinned in verify_release_tiers.py)")
    elif rep.get("switchWaitsForDrill"):
        lines.append(f"  Ready on the evidence: {names}. Run the phone notice drill first; no tier goes on before it.")
    elif rep.get("switchWaitsForFleet"):
        lines.append(f"  Ready on the rows read: {names}. The count is not one every PC is in; no tier is offered until "
                     "it is (run this report again).")
    else:
        lines.append("  No tier is ready to switch on yet.")
    fw = rep.get("fleet") or {}
    if fw.get("withdrawnCount"):
        n_w = int(fw["withdrawnCount"])
        last = (fw.get("withdrawn") or [{}])[0]
        lines.append(f"  Withdrawn on the owner's word: {n_w} row{'s' if n_w != 1 else ''} not counted on any PC"
                     + (f" (newest {last.get('at')} by {last.get('by')}: {last.get('why') or 'no reason given'})" if last.get("id") else ""))
    many_pcs = len((rep.get("fleet") or {}).get("pcs") or []) > 1
    for m in rep["misses"]:
        on_pc = f" on {m.get('pc')}" if many_pcs and m.get("pc") else ""
        row_id = f" [{m['id']}]" if m.get("id") else ""
        lines.append(f"    MISS {m.get('at')} v{m.get('version')} ({RT.tier_display_name(str(m.get('releaseTier') or 'shared'))})"
                     f"{on_pc}: {m.get('tierMissGate')}{row_id}")
    return "\n".join(lines)


def withdraw_row(row_id: str, why: str, *, room=None, by: str | None = None) -> tuple[bool, str]:
    """The owner's word that a row (a false miss) no longer counts on any PC: the release room drops it for good and
    every PC's next report leaves it out, its own log's copy too. Returns (done, what happened)."""
    if not RT.FLEET_ROW_ID_RE.match(row_id or ""):
        return False, f"not a row id: {row_id!r} (the report prints a miss's id in [t-...])"
    if room is None:
        if not RT.FleetRoom.available():
            return False, "this checkout has no release room (its release backend is git, or this is CI)"
        room = RT.FleetRoom()
    try:
        res = room.withdraw(row_id, RT.fleet_pc(by), why)
    except Exception as exc:   # noqa: BLE001
        return False, f"the release room did not answer: {_short(exc)}"
    if not isinstance(res, dict) or not res.get("ok"):
        return False, "the release room refused it"
    if res.get("already"):
        return True, f"{row_id} was already withdrawn"
    return True, f"{row_id} is withdrawn: no PC's report counts it from its next run"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Summarize ISABI tier telemetry toward the Phase 5 switch, tier by tier.")
    ap.add_argument("--log-path", default="", help="Override ~/.theo/isabi-tier-shadow.jsonl path")
    ap.add_argument("--json", action="store_true", help="Emit machine-readable JSON summary")
    ap.add_argument("--drill-receipt", default="", help="Override ~/.theo/release-post-sweep/drill-notice-receipt.json")
    ap.add_argument("--local", action="store_true",
                    help="Count this PC's log only, no release room (on the live log no tier is then offered)")
    ap.add_argument("--withdraw", default="", metavar="ROW_ID",
                    help="only on the owner's word: a row (a false miss, its id as the report prints it) no longer counts "
                         "on any PC")
    ap.add_argument("--why", default="", help="with --withdraw: why it no longer counts (kept in the room)")
    args = ap.parse_args(argv)
    if args.withdraw:
        if not args.why.strip():
            print("--withdraw needs --why \"<the owner's reason>\"")
            return 2
        ok, msg = withdraw_row(args.withdraw.strip(), args.why.strip())
        print(msg)
        return 0 if ok else 3
    rep = summarize_shadow_log(args.log_path or None, drill_receipt=args.drill_receipt or None,
                               fleet=False if args.local else None)
    if args.json:
        print(json.dumps(rep, indent=2))
        return 0
    print(format_report(rep))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
