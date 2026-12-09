#!/usr/bin/env python3
"""ISABI Release Lanes Phase 3: Summarize shadow-mode tier telemetry toward Phase 5 go/no-go."""
from __future__ import annotations

import argparse
import json
import pathlib
import sys
from collections import Counter

BUILD_ROOT = pathlib.Path(__file__).resolve().parent
if str(BUILD_ROOT) not in sys.path:
    sys.path.insert(0, str(BUILD_ROOT))

import release_tiers as RT  # noqa: E402


def summarize_shadow_log(path: str | pathlib.Path | None = None) -> dict:
    p = RT.shadow_log_path(path)
    rows: list[dict] = []
    if p.is_file():
        for raw in p.read_text(encoding="utf-8", errors="replace").splitlines():
            s = raw.strip()
            if not s:
                continue
            try:
                rows.append(json.loads(s))
            except json.JSONDecodeError:
                continue

    # Count distinct lead batches (preflight / retry rows stay in totalRows/misses but do not inflate the bar).
    lead_seen: dict[str, str] = {}
    anonymous_leads = 0
    for r in rows:
        src = str(r.get("source") or "lead")
        if src != "lead":
            continue
        lid = str(r.get("lockId") or "").strip()
        tier = str(r.get("releaseTier") or "shared")
        if lid:
            lead_seen[lid] = tier
        else:
            anonymous_leads += 1
    if lead_seen or anonymous_leads:
        tier_counts = Counter(lead_seen.values())
        if anonymous_leads:
            for r in rows:
                if str(r.get("source") or "lead") == "lead" and not str(r.get("lockId") or "").strip():
                    tier_counts[str(r.get("releaseTier") or "shared")] += 1
        batches = len(lead_seen) + anonymous_leads
    else:
        tier_counts = Counter()
        batches = 0
    misses = [r for r in rows if r.get("tierMiss")]
    ready_for_phase5 = (
        batches >= 15
        and tier_counts["cosmetic"] >= 10
        and tier_counts["local"] >= 10
        and tier_counts["propagation"] >= 10
        and len(misses) == 0
    )
    return {
        "logPath": str(p),
        "totalRows": len(rows),
        "distinctBatches": batches,
        "byTier": {
            "cosmetic": tier_counts["cosmetic"],
            "local": tier_counts["local"],
            "propagation": tier_counts["propagation"],
            "shared": tier_counts["shared"],
        },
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
        "readyForPhase5": ready_for_phase5,
    }


def format_report(rep: dict) -> str:
    lines = [
        f"Shadow Log: {rep['logPath']} ({rep['totalRows']} rows across {rep['distinctBatches']} batches)",
        (
            f"  Cosmetic: {rep['byTier']['cosmetic']}/10 | "
            f"One industry: {rep['byTier']['local']}/10 | "
            f"Cross-industry visual: {rep['byTier']['propagation']}/10 | "
            f"Shared core: {rep['byTier']['shared']}"
        ),
        f"  Misses: {rep['missCount']} | Phase 5 Go/No-Go Bar (>=15 batches, >=10 per narrow tier, 0 misses): {rep['readyForPhase5']}",
    ]
    for m in rep["misses"]:
        lines.append(f"    MISS {m.get('at')} v{m.get('version')} ({RT.tier_display_name(str(m.get('releaseTier') or 'shared'))}): {m.get('tierMissGate')}")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Summarize ISABI Phase 3 shadow tier telemetry.")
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
