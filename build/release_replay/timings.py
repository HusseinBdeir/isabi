"""Offline Wave 1 evidence. Only --check-log and --refresh read local JSONL."""
import argparse
import json
import math
import statistics
from datetime import datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
VERSIONS = [f"19.6.{n}" for n in range(574, 592)] + ["19.7.0", "19.7.1"]
FOLLOWUP = "19.7.2"
PAIR = ("main:desktop", "main:mobile")


def seconds(value):
    if type(value) not in (float, int) or not math.isfinite(value) or value < 0:
        raise ValueError("invalid duration")
    return value


def summarize(row):
    reused = row.get("reused", [])
    pair = [key in reused for key in PAIR]
    if row["releaseTier"] != "shared" or pair[0] != pair[1]:
        raise ValueError("unexpected tier or partial reuse")
    if not pair[0] and not all(seconds(row["secs"][key]) > 0 for key in PAIR):
        raise ValueError("missing suite run")
    return {"version": row["version"], "bothReused": pair[0], "lockSecs": seconds(row["lockSecs"])}


def extract(lines):
    # Event rows share this log. Pin the contiguous completion window even as it grows.
    rows = []
    for line in lines:
        if not line.strip():
            continue
        row = json.loads(line)
        if "lockSecs" in row and "version" in row:
            rows.append(row)
            if row["version"] == FOLLOWUP:
                break
    window = rows[-(len(VERSIONS) + 1):]
    if [r["version"] for r in window] != VERSIONS + [FOLLOWUP]:
        raise ValueError("unexpected release sequence")
    first, last = window[-2:]
    entry, = last["entries"]
    # Project only validated versions, booleans, numeric durations and clock values.
    def clock(row, key):
        instant = datetime.fromisoformat(row[key])
        if instant.utcoffset() != timedelta(0):
            raise ValueError("expected UTC timestamp")
        return instant.astimezone(timezone(timedelta(hours=2))).strftime("%H:%M:%S")

    outcome = {
        **summarize(last),
        "previousDone": clock(first, "at"),
        "taken": clock(last, "takenAt"),
        "started": clock(last, "startedAt"),
        "done": clock(last, "at"),
        "preflightSecs": seconds(entry["preflightSecs"]),
        "preflightBrowserQueuedSecs": seconds(entry["browserQueuedSecs"]),
        "queueSecs": seconds(entry["queueSecs"]),
        "mainPairWallSecs": seconds(last["mainPairWallSecs"]),
        "totalSecs": seconds(last["totalSecs"]),
    }
    return [summarize(r) for r in window[:-1]], outcome


def groups(history):
    for reused in (True, False):
        times = [r["lockSecs"] for r in history if r["bothReused"] == reused]
        yield reused, len(times), statistics.median(times)


def overlap(actual, join_delay=25):
    """Dec 17 Beirut clocks. Join delay is approximate, from the incident account."""
    def t(key):
        h, m, s = map(int, actual[key].split(":"))
        return h * 3600 + m * 60 + s

    handoff, taken, start, done = map(t, ("previousDone", "taken", "started", "done"))
    queued = taken - actual["queueSecs"]
    passed = queued - join_delay
    submitted = passed - actual["preflightSecs"]
    if not submitted < handoff < passed <= queued <= taken <= start < done:
        raise ValueError("expected two overlapping submissions on the same day")
    return {
        "startHeadStartSecs": start - handoff,
        "lockHeadStartSecs": taken - handoff,
        "obsoleteTailSecs": round(passed - handoff, 1),
        "elapsedFromPreflightSecs": round(done - submitted, 1),
        "waitForHandoffSecs": round(handoff - submitted, 1),
        "immediateStartFinish": str(timedelta(seconds=handoff + done - start)),
        "retainSetupFinish": str(timedelta(seconds=handoff + done - taken)),
    }


def load():
    return tuple(json.loads((HERE / name).read_text(encoding="utf8"))
                 for name in ("history.json", "outcome.json"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check-log", action="store_true")
    mode.add_argument("--refresh", action="store_true")
    args = parser.parse_args()
    if args.refresh or args.check_log:
        with (Path.home() / ".theo/isabi-release-batches.log").open(encoding="utf-8-sig") as log:
            fixtures = extract(log)
        if args.refresh:
            for name, data in zip(("history.json", "outcome.json"), fixtures):
                (HERE / name).write_text(json.dumps(data, indent=2) + "\n", encoding="utf8", newline="\n")
        if fixtures != load():
            raise SystemExit("local evidence differs from fixtures")
    history, actual = load()
    for reused, n, median in groups(history):
        print(f"Measured bothReused={reused}: n={n}, median lock {median}s")
    print("Separate measured outcome", actual)
    print("Overlap estimates and clock differences", overlap(actual))
