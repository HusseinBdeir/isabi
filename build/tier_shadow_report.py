#!/usr/bin/env python3
"""ISABI Release Lanes: summarize tier telemetry toward the Phase 5 switch, one tier at a time (owner D4, 2026-12-10).

A narrow tier (Cosmetic, One industry, Cross-industry visual) is ready to go on when the log holds at least 15 lead
batches in all and at least 10 of that tier run in shadow (every check ran, so a miss would have shown), with 0 misses
in that tier. Switching it on stays the owner's yes: the report prints the setting that would do it
(release_scope.TIERS_DEFAULT), never changes it. Batches of a tier already live are counted apart (Phase 5 exit:
first 10 live batches with their lock time).
"""
from __future__ import annotations

import argparse
import json
import pathlib
import statistics
import sys
from collections import Counter

BUILD_ROOT = pathlib.Path(__file__).resolve().parent
if str(BUILD_ROOT) not in sys.path:
    sys.path.insert(0, str(BUILD_ROOT))

import release_scope as RS  # noqa: E402
import release_tiers as RT  # noqa: E402

MIN_BATCHES = 15        # lead batches in the log, all tiers together
MIN_TIER_BATCHES = 10   # shadow batches of the tier itself
LIVE_EXIT_BATCHES = 10  # Phase 5 exit: live batches logged per tier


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


def summarize_shadow_log(path: str | pathlib.Path | None = None) -> dict:
    p = RT.shadow_log_path(path)
    rows: list[dict] = []
    if p.is_file():
        for raw in p.read_text(encoding="utf-8", errors="replace").splitlines():
            s = raw.strip()
            if not s:
                continue
            try:
                row = json.loads(s)
            except json.JSONDecodeError:
                continue
            if isinstance(row, dict):
                rows.append(row)

    batches = _lead_batches(rows)
    tier_counts = Counter(str(b.get("releaseTier") or "shared") for b in batches)
    misses = [r for r in rows if r.get("tierMiss")]
    _mode, live_now = RS.tiers_setting()

    tiers: dict[str, dict] = {}
    for t in RS.NARROW_TIERS:
        mine = [b for b in batches if str(b.get("releaseTier") or "shared") == t]
        shadow_n = sum(1 for b in mine if str(b.get("mode") or "shadow") != "on")
        live_rows = [b for b in mine if str(b.get("mode") or "") == "on"]
        lock_secs = [float(b["lockSecs"]) for b in live_rows if isinstance(b.get("lockSecs"), (int, float))]
        t_misses = sum(1 for m in misses if str(m.get("releaseTier") or "") == t)
        tiers[t] = {
            "name": RT.tier_display_name(t),
            "shadowBatches": shadow_n,
            "liveBatches": len(live_rows),
            "liveLockSecsMedian": round(statistics.median(lock_secs), 1) if lock_secs else None,
            "misses": t_misses,
            "ready": len(batches) >= MIN_BATCHES and shadow_n >= MIN_TIER_BATCHES and t_misses == 0,
            "live": t in live_now,
        }
    ready = [t for t in RS.NARROW_TIERS if tiers[t]["ready"]]
    switch_to = [t for t in RS.NARROW_TIERS if tiers[t]["live"] or tiers[t]["ready"]]
    return {
        "logPath": str(p),
        "totalRows": len(rows),
        "distinctBatches": len(batches),
        "byTier": {t: tier_counts[t] for t in (*RS.NARROW_TIERS, "shared")},
        "tiers": tiers,
        "liveTiers": [t for t in RS.NARROW_TIERS if t in live_now],
        "readyTiers": ready,
        # What TIERS_DEFAULT would read with every ready tier switched on (owner's yes per tier); "" = nothing new.
        "switchSetting": ",".join(switch_to) if any(tiers[t]["ready"] and not tiers[t]["live"] for t in RS.NARROW_TIERS) else "",
        "missCount": len(misses),
        "misses": [
            {
                "at": m.get("at"),
                "version": m.get("version"),
                "releaseTier": m.get("releaseTier"),
                "tierMissGate": m.get("tierMissGate"),
            }
            for m in misses
        ],
        "readyForPhase5": all(tiers[t]["ready"] for t in RS.NARROW_TIERS),
    }


def format_report(rep: dict) -> str:
    lines = [
        f"Shadow Log: {rep['logPath']} ({rep['totalRows']} rows across {rep['distinctBatches']} batches; "
        f"a tier needs {MIN_BATCHES} batches in all)",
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
    lines.append(f"  Misses: {rep['missCount']} | Live now: {live}")
    if rep["switchSetting"]:
        names = ", ".join(rep["tiers"][t]["name"] for t in rep["readyTiers"] if not rep["tiers"][t]["live"])
        lines.append(f"  Ready to switch on with the owner's yes: {names} "
                     f"(release_scope.py TIERS_DEFAULT = \"{rep['switchSetting']}\", pinned in verify_release_tiers.py)")
    else:
        lines.append("  No tier is ready to switch on yet.")
    for m in rep["misses"]:
        lines.append(f"    MISS {m.get('at')} v{m.get('version')} ({RT.tier_display_name(str(m.get('releaseTier') or 'shared'))}): {m.get('tierMissGate')}")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Summarize ISABI tier telemetry toward the Phase 5 switch, tier by tier.")
    ap.add_argument("--log-path", default="", help="Override ~/.theo/isabi-tier-shadow.jsonl path")
    ap.add_argument("--json", action="store_true", help="Emit machine-readable JSON summary")
    args = ap.parse_args(argv)
    rep = summarize_shadow_log(args.log_path or None)
    if args.json:
        print(json.dumps(rep, indent=2))
        return 0
    print(format_report(rep))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
