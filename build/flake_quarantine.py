"""7-day batch-log telemetry auto-quarantine for chronically unsteady ISABI release gates.

Reads `~/.theo/isabi-release-batches.log` (or `ISABI_FLAKE_QUARANTINE_LOG`) and identifies
chronically flaky `RELEASE_GATES` so `sync_app.py` can run them serially in isolation with an
extra retry instead of letting parallel contention abort whole batches. Quarantined gates are
NEVER skipped and still fail closed on real regressions.

CLI:
  python build/flake_quarantine.py [--batch-log PATH] [--json] [--dry]
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import pathlib
import sys
from typing import Any, Sequence

QUARANTINE_ENV = "ISABI_FLAKE_QUARANTINE"
QUARANTINE_LOG_ENV = "ISABI_FLAKE_QUARANTINE_LOG"
QUARANTINE_WINDOW_DAYS_ENV = "ISABI_FLAKE_QUARANTINE_WINDOW_DAYS"
QUARANTINE_MIN_SPAN_DAYS_ENV = "ISABI_FLAKE_QUARANTINE_MIN_SPAN_DAYS"
QUARANTINE_MIN_HITS_ENV = "ISABI_FLAKE_QUARANTINE_MIN_HITS"
QUARANTINE_TOP_K_ENV = "ISABI_FLAKE_QUARANTINE_TOP_K"

DEFAULT_WINDOW_DAYS = 7.0
DEFAULT_MIN_SPAN_DAYS = 7.0
DEFAULT_MIN_HITS = 3
QUARANTINE_MIN_FAILED_HITS = 2
DEFAULT_TOP_K = 5


def quarantine_enabled() -> bool:
    raw = str(os.environ.get(QUARANTINE_ENV) or "").strip().lower()
    return raw not in ("off", "0", "false", "no")


def default_batch_log_path() -> pathlib.Path:
    for env_name in (QUARANTINE_LOG_ENV, "ISABI_RELEASE_BATCH_LOG"):
        raw = str(os.environ.get(env_name) or "").strip()
        if raw:
            return pathlib.Path(raw)
    return pathlib.Path.home() / ".theo" / "isabi-release-batches.log"


def _clamped_float_env(name: str, default: float, lo: float, hi: float) -> float:
    raw = str(os.environ.get(name) or "").strip()
    if not raw:
        return default
    try:
        val = float(raw)
    except ValueError:
        return default
    if val != val:  # NaN
        return default
    return max(lo, min(hi, val))


def _clamped_int_env(name: str, default: int, lo: int, hi: int) -> int:
    raw = str(os.environ.get(name) or "").strip()
    if not raw:
        return default
    try:
        val = int(raw)
    except ValueError:
        return default
    return max(lo, min(hi, val))


def quarantine_window_days() -> float:
    return _clamped_float_env(QUARANTINE_WINDOW_DAYS_ENV, DEFAULT_WINDOW_DAYS, 1.0, 30.0)


def quarantine_min_span_days() -> float:
    return _clamped_float_env(QUARANTINE_MIN_SPAN_DAYS_ENV, DEFAULT_MIN_SPAN_DAYS, 0.0, 30.0)


def quarantine_min_hits() -> int:
    return _clamped_int_env(QUARANTINE_MIN_HITS_ENV, DEFAULT_MIN_HITS, 2, 20)


def quarantine_top_k() -> int:
    return _clamped_int_env(QUARANTINE_TOP_K_ENV, DEFAULT_TOP_K, 1, 15)


def _parse_iso_utc(raw: object) -> dt.datetime | None:
    s = str(raw or "").strip()
    if not s:
        return None
    try:
        parsed = dt.datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=dt.timezone.utc)
    return parsed.astimezone(dt.timezone.utc)


def _event_ids(ev: dict[str, Any]) -> set[str]:
    out: set[str] = set()
    raw_ids = ev.get("ids")
    if isinstance(raw_ids, list):
        for x in raw_ids:
            sx = str(x or "").strip()
            if sx:
                out.add(sx)
    entries = ev.get("entries")
    if isinstance(entries, list):
        for ent in entries:
            if isinstance(ent, dict):
                sx = str(ent.get("id") or "").strip()
                if sx:
                    out.add(sx)
    return out


def _read_log_events(log_path: pathlib.Path) -> list[tuple[int, dt.datetime, dict[str, Any]]]:
    if not log_path.is_file():
        return []
    try:
        text = log_path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return []
    rows: list[tuple[int, dt.datetime, dict[str, Any]]] = []
    for idx, line in enumerate(text.splitlines()):
        stripped = line.strip()
        if not stripped:
            continue
        try:
            obj = json.loads(stripped)
        except ValueError:
            continue
        if not isinstance(obj, dict):
            continue
        ts = _parse_iso_utc(obj.get("at"))
        if ts is None:
            continue
        rows.append((idx, ts, obj))
    return rows


def compute_quarantined_gates(
    *,
    batch_log: str | os.PathLike[str] | None = None,
    allowed_gates: set[str] | None = None,
    excluded_gates: set[str] | None = None,
    now: dt.datetime | None = None,
) -> dict[str, dict[str, Any]]:
    """Return `{gate_id: {score, intraFlakes, failedFlakes, lastAt}}` for top chronically flaky gates."""
    if not quarantine_enabled():
        return {}
    log_path = pathlib.Path(batch_log) if batch_log is not None else default_batch_log_path()
    rows = _read_log_events(log_path)
    if not rows:
        return {}

    now_utc = (
        dt.datetime.now(dt.timezone.utc)
        if now is None
        else (now.replace(tzinfo=dt.timezone.utc) if now.tzinfo is None else now.astimezone(dt.timezone.utc))
    )
    window_days = quarantine_window_days()
    min_span_days = quarantine_min_span_days()
    min_hits = quarantine_min_hits()
    top_k = quarantine_top_k()

    earliest_ts: dt.datetime | None = None
    earliest_phase0_ts: dt.datetime | None = None
    for _idx, ts, obj in rows:
        if ts > now_utc + dt.timedelta(minutes=5):
            continue
        if earliest_ts is None or ts < earliest_ts:
            earliest_ts = ts
        if any(k in obj for k in ("failedGate", "gateQueuedSecs", "lockSecs")):
            if earliest_phase0_ts is None or ts < earliest_phase0_ts:
                earliest_phase0_ts = ts

    if earliest_ts is None:
        return {}
    log_span_days = max(0.0, (now_utc - earliest_ts).total_seconds() / 86400.0)
    failed_gate_span_days = (
        max(0.0, (now_utc - earliest_phase0_ts).total_seconds() / 86400.0)
        if earliest_phase0_ts is not None
        else 0.0
    )

    win_start = now_utc - dt.timedelta(days=window_days)
    win_end = now_utc + dt.timedelta(minutes=5)

    # Index shipped and left_out events across the whole log (a batch near the tail can ship slightly later).
    # Real release_batch.py shipped records omit "event" and "lockId", carrying "version" and "entries".
    shipped_by_lock: dict[str, list[tuple[int, dt.datetime, set[str]]]] = {}
    shipped_by_ver: dict[str, list[tuple[int, dt.datetime, set[str]]]] = {}
    shipped_all: list[tuple[int, dt.datetime, str, str, set[str]]] = []
    shipped_lid_by_idx: dict[int, str] = {}
    left_out_by_lock: dict[str, list[tuple[int, set[str], str, str]]] = {}
    left_out_by_ver: dict[str, list[tuple[int, set[str], str, str]]] = {}

    for idx, ts, obj in rows:
        ev_name = str(obj.get("event") or "shipped")
        lid = str(obj.get("lockId") or "").strip()
        ver = str(obj.get("of") or obj.get("version") or "").strip()
        ids = _event_ids(obj)
        if ev_name == "shipped":
            shipped_all.append((idx, ts, lid, ver, ids))
            shipped_lid_by_idx[idx] = lid
            if lid:
                shipped_by_lock.setdefault(lid, []).append((idx, ts, ids))
            if ver:
                shipped_by_ver.setdefault(ver, []).append((idx, ts, ids))
        elif ev_name == "left_out":
            lo_gate = str(obj.get("failedGate") or "").strip()
            lo_note = str(obj.get("note") or "").lower()
            if lid:
                left_out_by_lock.setdefault(lid, []).append((idx, ids, lo_gate, lo_note))
            if ver:
                left_out_by_ver.setdefault(ver, []).append((idx, ids, lo_gate, lo_note))

    def _gate_eligible(gate_id: str) -> bool:
        if not gate_id:
            return False
        if allowed_gates is not None and gate_id not in allowed_gates:
            return False
        if excluded_gates is not None and gate_id in excluded_gates:
            return False
        return True

    def _find_matching_shipped_idx(fail_idx: int, fail_ts: dt.datetime, obj: dict[str, Any]) -> int | None:
        lid = str(obj.get("lockId") or "").strip()
        ver = str(obj.get("of") or obj.get("version") or "").strip()
        fail_ids = _event_ids(obj)
        candidates: list[tuple[int, dt.datetime, set[str]]] = []
        if lid:
            candidates.extend(shipped_by_lock.get(lid, ()))
        if ver:
            candidates.extend(shipped_by_ver.get(ver, ()))
        seen_c: set[int] = set()
        candidates_sorted: list[tuple[int, dt.datetime, set[str]]] = []
        for item in sorted(candidates, key=lambda t: t[0]):
            if item[0] not in seen_c:
                seen_c.add(item[0])
                candidates_sorted.append(item)
        for s_idx, s_ts, s_ids in candidates_sorted:
            if s_idx <= fail_idx or (s_ts - fail_ts).total_seconds() > 21600:
                continue
            if not fail_ids or not s_ids or fail_ids.issubset(s_ids):
                return s_idx
        if fail_ids:
            for s_idx, s_ts, _s_lid, _s_ver, s_ids in shipped_all:
                if s_idx <= fail_idx:
                    continue
                if (s_ts - fail_ts).total_seconds() > 21600:
                    break
                if s_ids and fail_ids.issubset(s_ids):
                    return s_idx
        return None

    def _later_shipped_without_gate_blame(fail_idx: int, fail_ts: dt.datetime, obj: dict[str, Any], gate_id: str) -> bool:
        lid = str(obj.get("lockId") or "").strip()
        ver = str(obj.get("of") or obj.get("version") or "").strip()
        fail_ids = _event_ids(obj)
        gate_base = gate_id.rsplit("/", 1)[-1].lower()
        lo_lists = []
        if lid:
            lo_lists.extend(left_out_by_lock.get(lid, ()))
        if ver:
            lo_lists.extend(left_out_by_ver.get(ver, ()))
        for lo_idx, lo_ids, lo_gate, lo_note in lo_lists:
            if lo_idx <= fail_idx:
                continue
            if fail_ids and lo_ids and not (fail_ids & lo_ids):
                continue
            if lo_gate == gate_id or gate_base in lo_note or "isolated" in lo_note or "main passes it alone" in lo_note:
                return False

        return _find_matching_shipped_idx(fail_idx, fail_ts, obj) is not None

    # Per-(batch_key, gate_id) dedup: "failed" beats "intra" within one batch.
    per_batch: dict[tuple[str, str], tuple[str, dt.datetime]] = {}

    def _record_hit(batch_key: str, gate_id: str, kind: str, ts: dt.datetime) -> None:
        if not _gate_eligible(gate_id):
            return
        k = (batch_key, gate_id)
        prev = per_batch.get(k)
        if prev is None:
            per_batch[k] = (kind, ts)
            return
        prev_kind, prev_ts = prev
        chosen_kind = "failed" if (prev_kind == "failed" or kind == "failed") else "intra"
        per_batch[k] = (chosen_kind, max(prev_ts, ts))

    for idx, ts, obj in rows:
        if ts < win_start or ts > win_end:
            continue
        ev_name = str(obj.get("event") or "shipped")
        lid = str(obj.get("lockId") or "").strip()
        ver = str(obj.get("of") or obj.get("version") or "").strip()
        if ev_name == "shipped":
            batch_key = lid or f"shipped:{idx}"
        else:
            matched_ship_idx = _find_matching_shipped_idx(idx, ts, obj)
            if matched_ship_idx is not None:
                ship_lid = shipped_lid_by_idx.get(matched_ship_idx, "")
                batch_key = ship_lid or f"shipped:{matched_ship_idx}"
            else:
                batch_key = lid or ver or ts.strftime("%Y-%m-%dT%H:%M")

        if ev_name in ("shipped", "failed"):
            flaky_list = obj.get("flakyGates")
            if isinstance(flaky_list, list):
                for fg in flaky_list:
                    _record_hit(batch_key, str(fg or "").strip(), "intra", ts)

        fg_single = str(obj.get("failedGate") or "").strip()
        if not fg_single:
            continue
        if ev_name == "retry":
            note_l = str(obj.get("note") or "").lower()
            if obj.get("retryPassed") is True or "passes when run alone" in note_l:
                _record_hit(batch_key, fg_single, "failed", ts)
        elif ev_name == "failed":
            if str(obj.get("step") or "") == "sync" and not bool(obj.get("timedOut")):
                if _later_shipped_without_gate_blame(idx, ts, obj, fg_single):
                    _record_hit(batch_key, fg_single, "failed", ts)

    stats: dict[str, dict[str, Any]] = {}
    for (_bkey, gate_id), (kind, ts) in per_batch.items():
        rec = stats.setdefault(gate_id, {"intra": 0, "failed": 0, "last_ts": ts})
        if kind == "failed":
            rec["failed"] += 1
        else:
            rec["intra"] += 1
        if ts > rec["last_ts"]:
            rec["last_ts"] = ts

    qualified: list[tuple[tuple[int, int, int, float, str], str, dict[str, Any]]] = []
    for gate_id, rec in stats.items():
        intra = int(rec["intra"])
        failed_f = int(rec["failed"])
        score = 2 * failed_f + intra
        qualifies = (
            (failed_gate_span_days >= min_span_days and failed_f >= QUARANTINE_MIN_FAILED_HITS)
            or (failed_f >= min_hits)
            or (log_span_days >= min_span_days and score >= min_hits and (intra + failed_f) >= 2)
        )
        if not qualifies:
            continue
        last_ts = rec["last_ts"]
        sort_key = (-score, -failed_f, -intra, -last_ts.timestamp(), gate_id)
        qualified.append((
            sort_key,
            gate_id,
            {
                "score": score,
                "intraFlakes": intra,
                "failedFlakes": failed_f,
                "lastAt": last_ts.strftime("%Y-%m-%dT%H:%M:%SZ"),
            },
        ))

    qualified.sort(key=lambda item: item[0])
    out: dict[str, dict[str, Any]] = {}
    for _sk, gate_id, info in qualified[:top_k]:
        out[gate_id] = info
    return out


def build_arg_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(
        prog="build/flake_quarantine.py",
        description="Inspect 7d batch-log flake telemetry for serial gate quarantine.",
        allow_abbrev=False,
    )
    ap.add_argument(
        "--batch-log",
        default="",
        help="Path to isabi-release-batches.log (defaults to ISABI_FLAKE_QUARANTINE_LOG or ~/.theo/isabi-release-batches.log)",
    )
    ap.add_argument("--json", action="store_true", help="Print JSON summary")
    ap.add_argument("--dry", action="store_true", help="Read-only preview (this tool never writes files)")
    return ap


def main(argv: Sequence[str] | None = None) -> int:
    args = build_arg_parser().parse_args(argv)
    log_path = pathlib.Path(args.batch_log) if args.batch_log else default_batch_log_path()
    quarantined = compute_quarantined_gates(batch_log=log_path)
    if args.json:
        print(json.dumps({"log": str(log_path), "enabled": quarantine_enabled(), "quarantined": quarantined}, indent=2))
    else:
        print(f"flake_quarantine: enabled={quarantine_enabled()} log={log_path} count={len(quarantined)}")
        for gid, info in quarantined.items():
            print(f"  {gid}: score={info['score']} failed={info['failedFlakes']} intra={info['intraFlakes']} last={info['lastAt']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
