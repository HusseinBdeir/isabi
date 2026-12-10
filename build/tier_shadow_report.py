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
(release_tiers.FleetRoom; a copy is kept in ~/.theo/isabi-tier-fleet.json), then counts them all. It offers the switch
only when that read worked and the room holds every row of this PC; otherwise it says so and offers nothing. A test's
log, a named log, or ISABI_TIER_FLEET=off: this log alone, as before.
"""
from __future__ import annotations

import argparse
import json
import os
import pathlib
import re
import statistics
import sys
import tempfile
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


def _read_fleet_cache(path: pathlib.Path) -> tuple[int, dict[str, dict]]:
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return 0, {}
    if not isinstance(doc, dict) or doc.get("v") != 1 or not isinstance(doc.get("rows"), list):
        return 0, {}
    rows: dict[str, dict] = {}
    for r in doc["rows"]:
        if isinstance(r, dict) and RT.FLEET_ROW_ID_RE.match(str(r.get("id") or "")) and RT.FLEET_PC_RE.match(str(r.get("pc") or "")):
            rows[r["id"]] = r
    try:
        last = max(0, int(doc.get("lastSeq") or 0))
    except (TypeError, ValueError):
        last = 0
    return (last if rows else 0), rows


def _write_fleet_cache(path: pathlib.Path, last_seq: int, rows: dict[str, dict]) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=str(path.parent))
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as fh:
            json.dump({"v": 1, "lastSeq": int(last_seq), "rows": list(rows.values())}, fh, ensure_ascii=False)
        os.replace(tmp, path)
    except OSError:
        pass


def _short(exc: BaseException) -> str:
    return re.sub(r"\s+", " ", f"{type(exc).__name__}: {exc}").strip()[:200]


def sync_fleet(local: list[tuple[int, str, dict]], *, room, pc: str, cache_path: pathlib.Path) -> tuple[list[dict], dict]:
    """Send this PC's rows the release room lacks and read every row added since the last read.

    Returns (every PC's rows as last read, including this PC's once the room holds them; info). `info["checked"]` is
    True only when the room was read to its end and holds every row of this PC's log the report counts."""
    last_seq, held = _read_fleet_cache(cache_path)
    info: dict = {"checked": False, "unsent": 0, "error": ""}

    def pull() -> None:
        nonlocal last_seq, held
        for _ in range(FLEET_MAX_PAGES):
            res = room.pull(last_seq)
            if not isinstance(res, dict) or not res.get("ok") or not isinstance(res.get("rows"), list):
                raise ValueError("the release room answered without its tier rows")
            try:
                rev = int(str(res.get("rev") or "0"))
            except ValueError:
                rev = -1
            if 0 <= rev < last_seq:   # the room's rows were cleared: read them all again (and send this PC's again)
                last_seq, held = 0, {}
                continue
            for r in res["rows"]:
                rid, rpc, row = str((r or {}).get("id") or ""), str((r or {}).get("pc") or ""), (r or {}).get("row")
                if RT.FLEET_ROW_ID_RE.match(rid) and RT.FLEET_PC_RE.match(rpc) and isinstance(row, dict):
                    held[rid] = {**row, "id": rid, "pc": rpc}
            nxt = int(res.get("lastSeq") or last_seq)
            if nxt < last_seq:
                raise ValueError("the release room's cursor went back")
            last_seq = nxt
            if not res.get("more"):
                return
        raise ValueError(f"the release room holds more than {FLEET_MAX_PAGES} pages of rows")

    mine = [RT.fleet_row(row, pc=pc, n=n, line=line) for n, line, row in local if RT.fleet_wanted(row)]
    try:
        pull()
        missing = [r for r in mine if r["id"] not in held]
        if missing:
            for i in range(0, min(len(missing), RT.FLEET_ADD_MAX_ROWS * FLEET_ADD_MAX_CALLS), RT.FLEET_ADD_MAX_ROWS):
                res = room.add(missing[i:i + RT.FLEET_ADD_MAX_ROWS])
                if not isinstance(res, dict) or not res.get("ok"):
                    raise ValueError("the release room did not take this PC's rows")
            pull()   # they come back with their place in the room: the proof it holds them
        unsent = sum(1 for r in mine if r["id"] not in held)
        info["unsent"] = unsent
        info["checked"] = unsent == 0
        if unsent:
            info["error"] = f"{unsent} of this PC's rows are not in the release room yet"
    except Exception as exc:   # noqa: BLE001 - any failure leaves the count unchecked, never a crash
        info["error"] = _short(exc)
        info["unsent"] = sum(1 for r in mine if r["id"] not in held)
    _write_fleet_cache(cache_path, last_seq, held)
    return list(held.values()), info


def summarize_shadow_log(
    path: str | pathlib.Path | None = None,
    *,
    drill_receipt: str | pathlib.Path | None = None,
    fleet=None,
    fleet_cache: str | pathlib.Path | None = None,
    pc: str | None = None,
) -> dict:
    """The Phase 5 report. `fleet`: None decides by itself (the live log counts every PC's rows through the release
    room; any other log, or ISABI_TIER_FLEET=off, this log alone); False, this log alone; or a room object with
    `pull(after)` / `add(rows)` (release_tiers.FleetRoom; tests pass a stand-in)."""
    p = RT.shadow_log_path(path)
    local = _read_log_lines(p)
    me = RT.fleet_pc(pc)

    if fleet is False:
        fleet_mode, room = "local", None
    elif fleet is not None:
        fleet_mode, room = "room", fleet
    elif RT.fleet_off():
        fleet_mode, room = "off", None
    elif not RT.is_live_shadow_log(p):
        fleet_mode, room = "local", None
    else:
        fleet_mode, room = "room", (RT.FleetRoom() if RT.FleetRoom.available() else None)

    fleet_info: dict = {"mode": fleet_mode, "checked": fleet_mode != "room", "unsent": 0, "error": "", "thisPc": me}
    # Every row once, keyed by its id: the room's copies, then this log's own (the same rows of this PC, and the rows
    # the room is not sent). Ordered by time, then PC and line, so the last row of a lock is the same on every PC.
    by_id: dict[str, dict] = {}
    if fleet_mode == "room":
        if room is None:
            fleet_info["error"] = "this checkout has no release room (its release backend is git)"
            _last, cached = _read_fleet_cache(fleet_cache_path(fleet_cache))
            by_id.update(cached)
        else:
            fleet_rows, got = sync_fleet(local, room=room, pc=me, cache_path=fleet_cache_path(fleet_cache))
            fleet_info.update(got)
            by_id.update({r["id"]: r for r in fleet_rows})
    for n, line, row in local:
        rid = RT.fleet_row_id(line)
        by_id[rid] = {**row, "id": rid, "pc": me, "n": n}
    rows = sorted(by_id.values(), key=lambda r: (str(r.get("at") or ""), str(r.get("pc") or ""), int(r.get("n") or 0)))

    batches = _lead_batches(rows)
    evidence = [b for b in batches if _is_evidence(b)]
    tier_counts = Counter(str(b.get("releaseTier") or "shared") for b in batches)
    misses = [r for r in rows if r.get("tierMiss")]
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
    drill = phone_drill_receipt(drill_receipt)
    drill_ok = bool(drill and drill["ok"] > 0)
    fleet_ok = bool(fleet_info["checked"])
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
        "phoneDrill": drill,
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
            }
            for m in misses
        ],
        "readyForPhase5": all(tiers[t]["ready"] for t in RS.NARROW_TIERS),
    }


def _fleet_line(rep: dict) -> str:
    f = rep.get("fleet") or {}
    pcs = ", ".join(f"{d['pc']} {d['batches']} batch{'es' if d['batches'] != 1 else ''}" for d in (f.get("pcs") or []))
    mode = f.get("mode")
    if mode == "room" and f.get("checked"):
        return f"  Counted on every PC through the release room: {pcs or 'no batch yet'}"
    if mode == "room":
        return (f"  Fleet count NOT checked ({f.get('error') or 'the release room was not read'}): the counts below may "
                f"lack another PC's batches or misses, so no tier is offered until it is. Counted: {pcs or 'nothing'}")
    if mode == "off":
        return "  Counted from this PC's log only (ISABI_TIER_FLEET=off)"
    return "  Counted from this log only (no release room read)"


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
    if d and d["ok"] > 0:
        lines.append(f"  Phone notice drill: pushed to {d['ok']} of {d['devices']} THEO device(s) at {d['sentAt']}")
    elif d:
        lines.append(f"  Phone notice drill: no device took it ({d['sentAt']}); run it again: python build/release_batch.py sweep-drill")
    else:
        lines.append("  Phone notice drill: not run on this PC (python build/release_batch.py sweep-drill)")
    names = ", ".join(rep["tiers"][t]["name"] for t in rep["readyTiers"] if not rep["tiers"][t]["live"])
    if rep["switchSetting"]:
        lines.append(f"  Ready to switch on with the owner's yes: {names} "
                     f"(release_scope.py TIERS_DEFAULT = \"{rep['switchSetting']}\", pinned in verify_release_tiers.py)")
    elif rep.get("switchWaitsForDrill"):
        lines.append(f"  Ready on the evidence: {names}. Run the phone notice drill first; no tier goes on before it.")
    elif rep.get("switchWaitsForFleet"):
        lines.append(f"  Ready on the rows read: {names}. The count could not be checked against every PC's rows; "
                     "no tier is offered until it is (run this report again).")
    else:
        lines.append("  No tier is ready to switch on yet.")
    many_pcs = len((rep.get("fleet") or {}).get("pcs") or []) > 1
    for m in rep["misses"]:
        on_pc = f" on {m.get('pc')}" if many_pcs and m.get("pc") else ""
        lines.append(f"    MISS {m.get('at')} v{m.get('version')} ({RT.tier_display_name(str(m.get('releaseTier') or 'shared'))})"
                     f"{on_pc}: {m.get('tierMissGate')}")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Summarize ISABI tier telemetry toward the Phase 5 switch, tier by tier.")
    ap.add_argument("--log-path", default="", help="Override ~/.theo/isabi-tier-shadow.jsonl path")
    ap.add_argument("--json", action="store_true", help="Emit machine-readable JSON summary")
    ap.add_argument("--drill-receipt", default="", help="Override ~/.theo/release-post-sweep/drill-notice-receipt.json")
    ap.add_argument("--local", action="store_true",
                    help="Count this PC's log only: no release room (the switch is then offered on this PC's rows alone)")
    args = ap.parse_args(argv)
    rep = summarize_shadow_log(args.log_path or None, drill_receipt=args.drill_receipt or None,
                               fleet=False if args.local else None)
    if args.json:
        print(json.dumps(rep, indent=2))
        return 0
    print(format_report(rep))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
