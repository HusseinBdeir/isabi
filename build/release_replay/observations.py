"""Summarize the release room's retained progress. No writes and no rollout decisions."""
import argparse
import json
from math import ceil
from pathlib import Path
from statistics import median
import sys


def summarize(rows):
    """Separate shadow and coordinated samples. Busy means overlapping another observed submission."""
    latest = {}
    for r in rows:
        if not isinstance(r, dict) or not r.get("submissionId"):
            continue
        if not all(type(r.get(k)) is int and r[k] > 0 for k in ("revision", "updatedAt", "submittedAt")):
            continue
        if r["submittedAt"] > r["updatedAt"] or type(r.get("shadow")) is not bool:
            continue
        key = r["submissionId"]
        if key not in latest or latest[key]["revision"] < r["revision"]:
            latest[key] = r
    groups = {}
    for key, r in latest.items():
        busy = any(k != key and other["submittedAt"] < r["updatedAt"] and
                   r["submittedAt"] < other["updatedAt"] for k, other in latest.items())
        mode = "shadow" if r["shadow"] else "coordinated"
        g = groups.setdefault(mode + (" busy" if busy else " no overlap seen"),
                              {"verified": 0, "intervention": 0, "other": 0, "durations": []})
        if r.get("phase") == "VERIFIED":
            g["verified"] += 1
            g["durations"].append((r["updatedAt"] - r["submittedAt"]) / 1000)
        else:
            g["intervention" if r.get("phase") == "INTERVENTION" else "other"] += 1
    for g in groups.values():
        times = sorted(g.pop("durations"))
        if times:
            g.update(medianSecs=median(times), p95Secs=times[ceil(.95 * len(times)) - 1])
    return groups


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--live", action="store_true", help="read the configured release room")
    source.add_argument("--file", type=Path, help="offline reservation JSON snapshot")
    args = parser.parse_args()
    if args.live:
        sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
        from release_lock import _cf_request
        doc = _cf_request("GET", "/reservation")
    else:
        doc = json.loads(args.file.read_text(encoding="utf-8-sig"))
    if doc.get("reservationV") != 1 or not isinstance(doc.get("progress"), list):
        raise SystemExit("Release progress v1 unavailable")
    print(json.dumps(summarize(doc["progress"]), indent=2, sort_keys=True))
    print("Only retained receipts count. Times run from first observation to verified event."
          " Missing observations can hide overlap. No automatic rollout decision.")


if __name__ == "__main__":
    main()
