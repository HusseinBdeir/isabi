"""Record when release checks start and end, and read them beside receipts and the batch log.

A receipt keeps only its latest check, so an earlier one that was cut off leaves no trace.
Recording is off unless the caller passes a folder. Nothing here decides a release.
"""
import argparse
from collections import Counter
from datetime import datetime, timedelta
import hashlib
import json
import os
from pathlib import Path
import re
import time

ATTEMPT = re.compile(r"[0-9a-f]{32}")
OPAQUE = re.compile(r"(?:[0-9a-f]{32})?")
OUTCOME = re.compile(r"[A-Z][A-Z_]{0,31}")
STAGES = ("preflight", "recheck")
ROUTES = ("ship", "ticket", "recheck", "plain")
REASONS = {"START": ("started",), "PASSED": ("checks_passed",), "FAILED": ("step_error", "gate_exit"),
           "ERROR": ("runner_error", "refused"), "INTERRUPTED": ("cancelled",), "NOTHING": ("already_on_main",),
           "BATTERY": ("battery_hold",), "SLOT_TIMEOUT": ("slot_wait",), "CLASH": ("merge_conflict",)}
RECEIPT_STORE = "isabi-ship-requests"
UNFINISHED = "NO_END"


def _hash(text):
    return hashlib.sha256(text.encode()).hexdigest()


def entry_key(entry):
    return _hash("entry:" + entry)[:32] if entry else ""


def request_key(request):
    """release_batch.py ends the entry a request creates with sha256(token)[:12]. Hashing that
    part lets a batch row find its request after the receipt has been cleared."""
    return _hash("request:" + _hash(request)[:12])[:32] if request else ""


def _when(value):
    try:
        moment = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except (AttributeError, TypeError, ValueError):
        return None
    return moment if moment.utcoffset() == timedelta(0) else None


def _iso(moment):
    return moment.isoformat().replace("+00:00", "Z") if moment else None


def record(directory: Path, *, request: str, entry: str, attempt: str, stage: str, outcome: str, at: str,
           route: str = "", reason: str = "") -> None:
    """Append one START or result. Raises on bad input or a failed write: the caller must ignore that."""
    moment = _when(at)
    if not (request or entry) or not ATTEMPT.fullmatch(attempt) or stage not in STAGES \
            or not OUTCOME.fullmatch(outcome) or moment is None:
        raise ValueError("invalid attempt record")
    route = route or ("recheck" if stage == "recheck" else "ship")
    reason = reason or REASONS.get(outcome, ("",))[0]
    if route not in ROUTES or reason not in REASONS.get(outcome, ()):
        raise ValueError("invalid route or reason")
    root = Path(directory).resolve()
    if RECEIPT_STORE in (part.lower() for part in root.parts):
        # Clearing old receipts removes empty folders and stops at one that holds anything else.
        raise ValueError("keep attempts outside the receipt folders")
    root.mkdir(parents=True, exist_ok=True)
    row = dict(v=1, attempt=attempt, request=request_key(request), entry=entry_key(entry),
               sequence=time.time_ns(), route=route, stage=stage, outcome=outcome, reason=reason, at=_iso(moment))
    # One file per attempt has one writer. The leading newline keeps a torn line from spoiling the next.
    with open(root / f"{attempt}.jsonl", "ab", buffering=0) as log:
        log.write(b"\n" + json.dumps(row).encode() + b"\n")
        os.fsync(log.fileno())


def _rows(path, issues, kind):
    try:
        text = path.read_text(encoding="utf-8-sig", errors="replace")
    except OSError:
        issues[f"{kind} unreadable"] += 1
        return
    for line in text.split("\n"):
        if line.strip():
            try:
                row = json.loads(line)
            except (ValueError, RecursionError):
                row = None
            if isinstance(row, dict):
                yield row
            else:
                issues[f"{kind} bad lines"] += 1


def load_attempts(directory, issues):
    if not Path(directory).is_dir():
        issues["attempts folder missing"] += 1
    found = []
    for path in sorted(Path(directory).glob("*.jsonl")):
        rows = []
        for row in _rows(path, issues, "attempts"):
            if (row.get("v") == 1 and ATTEMPT.fullmatch(path.stem) and row.get("attempt") == path.stem
                    and row.get("stage") in STAGES and (row.get("request") or row.get("entry"))
                    and all(isinstance(row.get(k), str) and rule.fullmatch(row[k]) for k, rule in
                            (("request", OPAQUE), ("entry", OPAQUE), ("outcome", OUTCOME)))
                    and type(row.get("sequence")) is int and row["sequence"] > 0 and row.get("route") in ROUTES
                    and row.get("reason") in REASONS.get(row["outcome"], ()) and _when(row.get("at"))):
                if row not in rows:   # the same event written twice
                    rows.append(row)
            else:
                issues["attempts bad lines"] += 1
        if not rows:
            continue
        starts = [r for r in rows if r["outcome"] == "START"]
        ends = [r for r in rows if r["outcome"] != "START"]
        same = len({(r["request"], r["entry"], r["stage"], r["route"]) for r in rows}) == 1
        start, end = (_when(r[0]["at"]) if r else None for r in (starts, ends))
        if len(starts) > 1 or len(ends) > 1 or not same:
            issues["attempts contradictory"] += 1
            continue  # never attribute a result to two different starts, requests or outcomes
        if start and end and end < start:
            issues["attempts contradictory"] += 1
            end, ends = None, []
        if not starts:
            issues["attempts without a start"] += 1
        found.append(dict({k: (starts or rows)[0][k] for k in ("attempt", "request", "entry", "stage", "route", "sequence")},
                          start=start, end=end, reason=ends[0]["reason"] if ends else "missing_result",
                          outcome=ends[0]["outcome"] if ends else UNFINISHED))
    return sorted(found, key=lambda a: (a["start"] or a["end"], a["sequence"]))


def load_receipts(directory, issues):
    if not Path(directory).is_dir():
        issues["receipts folder missing"] += 1
    found = []
    for path in sorted(Path(directory).glob("*/receipt.json")):
        try:
            doc = json.loads(path.read_text(encoding="utf-8-sig"))
        except (OSError, ValueError, RecursionError):
            doc = None
        if isinstance(doc, dict) and doc.get("token") == path.parent.name and _when(doc.get("requestedAt")):
            found.append(doc)
        else:
            issues["receipts unreadable"] += 1
    return found


def load_shipped(path, issues):
    """Completed batches by entry ID. Event rows and old rows without entries are skipped."""
    found = {}
    for row in _rows(Path(path), issues, "batch log"):
        entries = row.get("entries")
        for entry in entries if "event" not in row and isinstance(entries, list) else ():
            if isinstance(entry, dict) and isinstance(entry.get("id"), str) and _when(row.get("at")):
                if entry["id"] in found:
                    issues["batch log repeated entries"] += 1   # the first completion stands
                found.setdefault(entry["id"], (row, entry))
            else:
                issues["batch log bad entries"] += 1
    return found


def split(start, finish, spans):
    """Give every second to exactly one label. A later span wins, so overlap counts once."""
    marks = sorted({min(max(t, start), finish) for a, b, _ in [(start, finish, ""), *spans] for t in (a, b)})
    secs = Counter()
    for a, b in zip(marks, marks[1:]):
        secs[next((name for s, e, name in reversed(spans) if s <= a and b <= e), "unknown")] += (b - a).total_seconds()
    return dict(secs)


def _timeline(key, entry_id, receipt, shipped, attempts):
    row, entry = shipped.get(entry_id, ({}, {}))
    ended = receipt.get("ended") if isinstance(receipt.get("ended"), dict) else {}
    asked = _when(receipt.get("requestedAt") or entry.get("requestedAt"))
    finish = _when(row.get("at") or ended.get("at"))
    joined = _when(receipt.get("joinedAt") or entry.get("queuedAt"))
    taken = _when(entry.get("takenAt") or row.get("takenAt"))
    ticket = _when(entry.get("preflightStartAt")), _when(entry.get("preflightEndAt"))
    # A concurrent check can straddle the ticket's end. Only mark a unique
    # successful attempt covering the whole ticket interval.
    matches = [a for a in attempts if a["outcome"] == "PASSED" and a["start"] and a["end"]
               and all(ticket) and a["start"] <= ticket[0] <= ticket[1] <= a["end"]]
    last = _when(receipt.get("preflightStartAt")), _when(receipt.get("preflightEndAt"))
    # Lowest priority first. Time no span covers is unknown.
    spans = [(a["start"], b["start"] if b else finish, f"unknown, {a['stage']} never ended")
             for a, b in zip(attempts, [*attempts[1:], None]) if not a["end"]]
    spans += [(joined, taken, "line"), (last[1], joined, "handoff")]
    # The batch row keeps its ticket's times, even if the process died before it could note the result.
    spans.append((*ticket, "recheck PASSED" if joined and ticket[0] and ticket[0] >= joined else "preflight PASSED"))
    spans.append((*last, f"preflight {receipt.get('preflight')}"))
    spans += [(a["start"], a["end"], f"{a['stage']} {a['outcome']}") for a in attempts]
    spans.append((taken, finish if row else None, "lock"))
    whole = asked and finish and asked <= finish
    return dict(
        request=key, version=str(row.get("version") or ""),
        state="SHIPPED" if row else str(ended.get("state") or "OPEN"),
        requestedAt=_iso(asked), finishedAt=_iso(finish),
        elapsedSecs=(finish - asked).total_seconds() if whole else None,
        secs=split(asked, finish, [s for s in spans if s[0] and s[1] and s[0] <= s[1]]) if whole else {},
        attempts=[dict(stage=a["stage"], outcome=a["outcome"], start=_iso(a["start"]), end=_iso(a["end"]),
                       route=a["route"], sequence=a["sequence"], reason=a["reason"],
                       shipped=len(matches) == 1 and a is matches[0])
                  for a in attempts])


def report(attempts_dir, receipts_dir, batch_log):
    """Read only. Failed, open and shipped requests stay separate, as do releases nobody timed."""
    issues = Counter()
    attempts, receipts = load_attempts(attempts_dir, issues), load_receipts(receipts_dir, issues)
    shipped = load_shipped(batch_log, issues)
    cases = [(request_key(r["token"]), r["entryId"] if isinstance(r.get("entryId"), str) else "", r) for r in receipts]
    known = {entry for _, entry, _ in cases}
    # An entry keeps its request time and ID after the receipt is cleared.
    cases += [(_hash("request:" + entry_id.rsplit("-", 1)[-1])[:32], entry_id, {})
              for entry_id, (_, entry) in shipped.items() if entry_id not in known and _when(entry.get("requestedAt"))]
    used, timelines = set(), []
    for key, entry_id, receipt in cases:
        mine = [a for a in attempts if a["request"] == key or (entry_id and a["entry"] == entry_key(entry_id))]
        used.update(a["attempt"] for a in mine)
        timelines.append(_timeline(key, entry_id, receipt, shipped, mine))
    return dict(requests=sorted(timelines, key=lambda t: (t["requestedAt"], t["request"])),
                unmatched=[dict(route=a["route"], sequence=a["sequence"], stage=a["stage"], outcome=a["outcome"],
                                reason=a["reason"], start=_iso(a["start"]), end=_iso(a["end"]))
                           for a in attempts if a["attempt"] not in used],
                attemptsWithoutRequest=sum(a["attempt"] not in used for a in attempts),
                releasesWithoutRequest=len(set(shipped) - {entry for _, entry, _ in cases}),
                issues=dict(sorted(issues.items())))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--attempts", type=Path, required=True, help="folder the recorder wrote to")
    parser.add_argument("--receipts", type=Path, required=True, help="folder of request receipts")
    parser.add_argument("--batch-log", type=Path, required=True, help="completed batches, one JSON row per line")
    args = parser.parse_args()
    print(json.dumps(report(args.attempts, args.receipts, args.batch_log), indent=2))
