"""Offline unit tests for 7d batch-log flake telemetry auto-quarantine and sync_app integration.

Exercises:
  1. Missing/empty/malformed log, ISABI_FLAKE_QUARANTINE=off, and >7d event aging.
  2. Intra-run flakyGates 7d span, >=3 threshold, per-batch dedup, and auto-graduation.
  3. Phase 0 failedGate signals (retry retryPassed/"passes when run alone", failed ->
     same-lockId shipped without left_out blame, excluding timedOut=True and left_out blame).
  4. TOP_K cap, deterministic score ordering, and SPEED_GATE / POST_SYNC_ONLY_GATES exclusion.
  5. sync_app.py integration via ISABI_FLAKE_QUARANTINE_LOG:
     - quarantined gate isolated into serial pass with ISABI_QUARANTINE_GATE=1 & ISABI_TIMEOUT_SCALE=2
     - 3rd-attempt pass [1, 1, 0] -> flakyGates + quarantinedGates + syncTiers['quarantine']
     - 3rd-attempt fail [1, 1, 1] -> fail-closed SystemExit + failedGate
     - ISABI_GATE_RETRIES=0 still stops after 1 run (disables extra retry too)
     - mocked subprocess.run without ISABI_FLAKE_QUARANTINE_LOG ignores host log
  6. CLI --dry and --json exit 0 cleanly.
"""
from __future__ import annotations

import datetime as dt
import json
import os
import pathlib
import subprocess
import sys
import tempfile
from unittest import mock

BUILD_DIR = pathlib.Path(__file__).resolve().parent
if str(BUILD_DIR) not in sys.path:
    sys.path.insert(0, str(BUILD_DIR))

import flake_quarantine as fq  # noqa: E402
import sync_app as sa  # noqa: E402


PASS = 0
FAIL = 0


def check(cond: bool, label: str, detail: str = "") -> None:
    global PASS, FAIL
    if cond:
        PASS += 1
    else:
        FAIL += 1
        print(f"FAIL: {label}" + (f" ({detail})" if detail else ""))


def _iso(ts: dt.datetime) -> str:
    return ts.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _write_jsonl(path: pathlib.Path, rows: list[object]) -> None:
    lines: list[str] = []
    for r in rows:
        if isinstance(r, str):
            lines.append(r)
        else:
            lines.append(json.dumps(r))
    path.write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")


def _clean_quarantine_env() -> dict[str, str | None]:
    keys = (
        fq.QUARANTINE_ENV,
        fq.QUARANTINE_LOG_ENV,
        "ISABI_RELEASE_BATCH_LOG",
        fq.QUARANTINE_WINDOW_DAYS_ENV,
        fq.QUARANTINE_MIN_SPAN_DAYS_ENV,
        fq.QUARANTINE_MIN_HITS_ENV,
        fq.QUARANTINE_TOP_K_ENV,
    )
    saved = {k: os.environ.get(k) for k in keys}
    for k in keys:
        os.environ.pop(k, None)
    return saved


def _restore_env(saved: dict[str, str | None]) -> None:
    for k, v in saved.items():
        if v is None:
            os.environ.pop(k, None)
        else:
            os.environ[k] = v


def test_suite_1_empty_malformed_off_and_aging(tmp: pathlib.Path) -> None:
    now = dt.datetime(2026, 12, 8, 12, 0, 0, tzinfo=dt.timezone.utc)
    missing = tmp / "does-not-exist.log"
    check(fq.compute_quarantined_gates(batch_log=missing, now=now) == {}, "s1-missing-log")

    empty = tmp / "empty.log"
    empty.write_text("", encoding="utf-8")
    check(fq.compute_quarantined_gates(batch_log=empty, now=now) == {}, "s1-empty-log")

    malformed = tmp / "malformed.log"
    _write_jsonl(
        malformed,
        [
            "{not valid json",
            "[]",
            {"event": "shipped", "of": "19.6.1"},  # missing "at"
            {"at": "not-a-date", "event": "shipped", "flakyGates": ["build/a.mjs"]},
        ],
    )
    check(fq.compute_quarantined_gates(batch_log=malformed, now=now) == {}, "s1-malformed-log")

    # Events >7d ago must age out even when total log span is >= 7d.
    aged = tmp / "aged.log"
    _write_jsonl(
        aged,
        [
            {"at": _iso(now - dt.timedelta(days=10)), "lockId": "L1", "flakyGates": ["build/old.mjs"]},
            {"at": _iso(now - dt.timedelta(days=9)), "lockId": "L2", "flakyGates": ["build/old.mjs"]},
            {"at": _iso(now - dt.timedelta(days=8)), "lockId": "L3", "flakyGates": ["build/old.mjs"]},
            {"at": _iso(now - dt.timedelta(hours=1)), "lockId": "L4", "flakyGates": []},
        ],
    )
    check(fq.compute_quarantined_gates(batch_log=aged, now=now) == {}, "s1-aged-out-7d")

    saved = _clean_quarantine_env()
    try:
        recent = tmp / "off.log"
        _write_jsonl(
            recent,
            [
                {"at": _iso(now - dt.timedelta(days=8)), "lockId": "L0", "flakyGates": []},
                {"at": _iso(now - dt.timedelta(days=2)), "lockId": "L1", "flakyGates": ["build/g.mjs"]},
                {"at": _iso(now - dt.timedelta(days=1)), "lockId": "L2", "flakyGates": ["build/g.mjs"]},
                {"at": _iso(now - dt.timedelta(hours=2)), "lockId": "L3", "flakyGates": ["build/g.mjs"]},
            ],
        )
        check("build/g.mjs" in fq.compute_quarantined_gates(batch_log=recent, now=now), "s1-enabled-baseline")
        os.environ["ISABI_RELEASE_BATCH_LOG"] = str(recent)
        check(fq.default_batch_log_path() == recent, "s1-honors-release-batch-log-env")
        os.environ[fq.QUARANTINE_ENV] = "off"
        check(fq.compute_quarantined_gates(batch_log=recent, now=now) == {}, "s1-env-off")
    finally:
        _restore_env(saved)


def test_suite_2_flaky_gates_span_threshold_and_graduation(tmp: pathlib.Path) -> None:
    now = dt.datetime(2026, 12, 8, 12, 0, 0, tzinfo=dt.timezone.utc)
    saved = _clean_quarantine_env()
    try:
        # < 7d span: intra-run flakyGates alone MUST NOT quarantine (even with 4 hits).
        short_span = tmp / "short_span.log"
        _write_jsonl(
            short_span,
            [
                {"at": _iso(now - dt.timedelta(days=3)), "lockId": "L1", "flakyGates": ["build/g1.mjs"]},
                {"at": _iso(now - dt.timedelta(days=2)), "lockId": "L2", "flakyGates": ["build/g1.mjs"]},
                {"at": _iso(now - dt.timedelta(days=1)), "lockId": "L3", "flakyGates": ["build/g1.mjs"]},
                {"at": _iso(now - dt.timedelta(hours=4)), "lockId": "L4", "flakyGates": ["build/g1.mjs"]},
            ],
        )
        check(fq.compute_quarantined_gates(batch_log=short_span, now=now) == {}, "s2-intra-needs-7d-span")

        # >= 7d span, 3 hits across distinct batches -> qualifies; 2 hits -> does not.
        # Also verify duplicate intra-hits within one lockId dedup to 1 hit.
        long_span = tmp / "long_span.log"
        _write_jsonl(
            long_span,
            [
                {"at": _iso(now - dt.timedelta(days=9)), "lockId": "L0", "flakyGates": []},
                {"at": _iso(now - dt.timedelta(days=6)), "lockId": "L1", "flakyGates": ["build/q.mjs", "build/two.mjs"]},
                {"at": _iso(now - dt.timedelta(days=5)), "lockId": "L2", "flakyGates": ["build/q.mjs", "build/two.mjs"]},
                {"at": _iso(now - dt.timedelta(days=4)), "lockId": "L3", "flakyGates": ["build/q.mjs"]},
                # Same batchKey "L3" repeated for build/two.mjs -> still only 2 unique batches total.
                {"at": _iso(now - dt.timedelta(days=4, minutes=5)), "lockId": "L2", "flakyGates": ["build/two.mjs"]},
            ],
        )
        q = fq.compute_quarantined_gates(batch_log=long_span, now=now)
        check("build/q.mjs" in q and q["build/q.mjs"]["score"] == 3, "s2-q-score-3", repr(q))
        check("build/two.mjs" not in q, "s2-two-hits-excluded", repr(q))

        # Auto-graduation: advance clock 8 days past the flaky batches with clean shipped batches.
        _write_jsonl(
            long_span,
            [
                {"at": _iso(now - dt.timedelta(days=9)), "lockId": "L0", "flakyGates": []},
                {"at": _iso(now - dt.timedelta(days=6)), "lockId": "L1", "flakyGates": ["build/q.mjs"]},
                {"at": _iso(now - dt.timedelta(days=5)), "lockId": "L2", "flakyGates": ["build/q.mjs"]},
                {"at": _iso(now - dt.timedelta(days=4)), "lockId": "L3", "flakyGates": ["build/q.mjs"]},
                {"at": _iso(now + dt.timedelta(days=4)), "lockId": "L4", "flakyGates": []},
            ],
        )
        later = now + dt.timedelta(days=5)
        check(fq.compute_quarantined_gates(batch_log=long_span, now=later) == {}, "s2-auto-graduated")
    finally:
        _restore_env(saved)


def test_suite_3_failed_gate_signals(tmp: pathlib.Path) -> None:
    now = dt.datetime(2026, 12, 8, 12, 0, 0, tzinfo=dt.timezone.utc)
    saved = _clean_quarantine_env()
    try:
        log = tmp / "phase0.log"
        _write_jsonl(
            log,
            [
                # Establish >=7d Phase 0 failedGate telemetry span so 2 failedFlakes qualify.
                {"at": _iso(now - dt.timedelta(days=8)), "event": "shipped", "lockId": "old", "failedGate": None},
                # Gate A: 1 retry (retryPassed=True) + 1 sync failed followed by same-lockId shipped -> score=4.
                {
                    "at": _iso(now - dt.timedelta(days=3)),
                    "event": "retry",
                    "lockId": "A1",
                    "failedGate": "build/gate_a.mjs",
                    "retryPassed": True,
                },
                {
                    "at": _iso(now - dt.timedelta(days=2)),
                    "event": "failed",
                    "step": "sync",
                    "lockId": "A2",
                    "ids": ["t1"],
                    "failedGate": "build/gate_a.mjs",
                    "timedOut": False,
                },
                {"at": _iso(now - dt.timedelta(days=2) + dt.timedelta(minutes=10)), "event": "shipped", "lockId": "A2", "ids": ["t1"]},
                # Gate B: 2 "passes when run alone" retry notes -> score=4.
                {
                    "at": _iso(now - dt.timedelta(days=4)),
                    "event": "retry",
                    "lockId": "B1",
                    "failedGate": "build/gate_b.mjs",
                    "note": "gate passes when run alone",
                },
                {
                    "at": _iso(now - dt.timedelta(days=1)),
                    "event": "retry",
                    "lockId": "B2",
                    "failedGate": "build/gate_b.mjs",
                    "note": "Passes when run alone under no contention",
                },
                # Gate T: timedOut=True MUST NOT count as flake.
                {
                    "at": _iso(now - dt.timedelta(days=3)),
                    "event": "failed",
                    "step": "sync",
                    "lockId": "T1",
                    "ids": ["t2"],
                    "failedGate": "build/gate_timeout.mjs",
                    "timedOut": True,
                },
                {"at": _iso(now - dt.timedelta(days=3) + dt.timedelta(minutes=5)), "event": "shipped", "lockId": "T1", "ids": ["t2"]},
                {
                    "at": _iso(now - dt.timedelta(days=2)),
                    "event": "failed",
                    "step": "sync",
                    "lockId": "T2",
                    "ids": ["t3"],
                    "failedGate": "build/gate_timeout.mjs",
                    "timedOut": True,
                },
                {"at": _iso(now - dt.timedelta(days=2) + dt.timedelta(minutes=5)), "event": "shipped", "lockId": "T2", "ids": ["t3"]},
                # Gate R: true regression isolated out -> left_out cancels blame.
                {
                    "at": _iso(now - dt.timedelta(days=3)),
                    "event": "failed",
                    "step": "sync",
                    "lockId": "R1",
                    "ids": ["bad1"],
                    "failedGate": "build/gate_real_reg.mjs",
                    "timedOut": False,
                },
                {
                    "at": _iso(now - dt.timedelta(days=3) + dt.timedelta(minutes=3)),
                    "event": "left_out",
                    "lockId": "R1",
                    "ids": ["bad1"],
                    "failedGate": "build/gate_real_reg.mjs",
                    "note": "main passes it alone; isolated bad1",
                },
                {"at": _iso(now - dt.timedelta(days=3) + dt.timedelta(minutes=6)), "event": "shipped", "lockId": "R1", "ids": ["good1"]},
                {
                    "at": _iso(now - dt.timedelta(days=2)),
                    "event": "failed",
                    "step": "sync",
                    "lockId": "R2",
                    "ids": ["bad2"],
                    "failedGate": "build/gate_real_reg.mjs",
                    "timedOut": False,
                },
                {
                    "at": _iso(now - dt.timedelta(days=2) + dt.timedelta(minutes=3)),
                    "event": "left_out",
                    "lockId": "R2",
                    "ids": ["bad2"],
                    "failedGate": "build/gate_real_reg.mjs",
                },
                {"at": _iso(now - dt.timedelta(days=2) + dt.timedelta(minutes=6)), "event": "shipped", "lockId": "R2", "ids": ["good2"]},
            ],
        )
        q = fq.compute_quarantined_gates(batch_log=log, now=now)
        check("build/gate_a.mjs" in q and q["build/gate_a.mjs"]["failedFlakes"] == 2, "s3-gate-a", repr(q))
        check("build/gate_b.mjs" in q and q["build/gate_b.mjs"]["failedFlakes"] == 2, "s3-gate-b", repr(q))
        check("build/gate_timeout.mjs" not in q, "s3-excludes-timedOut", repr(q))
        check("build/gate_real_reg.mjs" not in q, "s3-excludes-left-out-blame", repr(q))

        # Real release_batch.py shipped record format: no "event", no "lockId", version + entries=[{id}],
        # plus no-shell-change (version="", of="") and same-batch retry+shipped flakyGates dedup.
        real_fmt = tmp / "real_shipped_fmt.log"
        _write_jsonl(
            real_fmt,
            [
                {"at": _iso(now - dt.timedelta(days=8)), "version": "19.6.490", "failedGate": None, "entries": [{"id": "old"}]},
                # 3a: versioned failed (has lockId+of) -> real shipped (no event/lockId, has version+entries)
                {
                    "at": _iso(now - dt.timedelta(days=3)),
                    "event": "failed",
                    "step": "sync",
                    "lockId": "L_VER",
                    "of": "19.6.500",
                    "ids": ["v1"],
                    "failedGate": "build/gate_real_ver.mjs",
                    "timedOut": False,
                },
                {
                    "at": _iso(now - dt.timedelta(days=3) + dt.timedelta(minutes=20)),
                    "version": "19.6.500",
                    "entries": [{"id": "v1"}],
                },
                # 3b: no-shell-change failed (of="") -> real shipped (version="", entries=[{id}])
                {
                    "at": _iso(now - dt.timedelta(days=2)),
                    "event": "failed",
                    "step": "sync",
                    "lockId": "L_NOSHELL",
                    "of": "",
                    "ids": ["ns1"],
                    "failedGate": "build/gate_real_ver.mjs",
                    "timedOut": False,
                },
                {
                    "at": _iso(now - dt.timedelta(days=2) + dt.timedelta(minutes=15)),
                    "version": "",
                    "entries": [{"id": "ns1"}],
                },
                # 3c: same-batch retry (has lockId+of) + shipped (no lockId, has version+flakyGates) dedup -> 1 failed, 0 intra -> does NOT qualify alone
                {
                    "at": _iso(now - dt.timedelta(days=1)),
                    "event": "retry",
                    "lockId": "L_DEDUP",
                    "of": "19.6.501",
                    "ids": ["d1"],
                    "failedGate": "build/gate_dedup_once.mjs",
                    "retryPassed": True,
                },
                {
                    "at": _iso(now - dt.timedelta(days=1) + dt.timedelta(minutes=10)),
                    "version": "19.6.501",
                    "entries": [{"id": "d1"}],
                    "flakyGates": ["build/gate_dedup_once.mjs"],
                },
            ],
        )
        qr = fq.compute_quarantined_gates(batch_log=real_fmt, now=now)
        check("build/gate_real_ver.mjs" in qr and qr["build/gate_real_ver.mjs"]["failedFlakes"] == 2, "s3-real-shipped-format", repr(qr))
        check("build/gate_dedup_once.mjs" not in qr, "s3-real-retry-shipped-dedups-to-1", repr(qr))
    finally:
        _restore_env(saved)


def test_suite_4_top_k_ordering_and_exclusions(tmp: pathlib.Path) -> None:
    now = dt.datetime(2026, 12, 8, 12, 0, 0, tzinfo=dt.timezone.utc)
    saved = _clean_quarantine_env()
    try:
        log = tmp / "topk.log"
        rows: list[dict] = [{"at": _iso(now - dt.timedelta(days=8)), "lockId": "seed", "failedGate": None}]
        # Generate 7 flaky gates with scores 3..9 plus protected SPEED_GATE & POST_SYNC_ONLY_GATES.
        for idx, count in enumerate([3, 4, 5, 6, 7, 8, 9]):
            g = f"build/g{idx}.mjs"
            for b in range(count):
                rows.append({"at": _iso(now - dt.timedelta(hours=10 + b)), "lockId": f"G{idx}_{b}", "flakyGates": [g]})
        speed_id = f"{sa.SPEED_GATE[0]}/{sa.SPEED_GATE[1]}"
        post_ids = {f"{r}/{p}" for r, p in sa.POST_SYNC_ONLY_GATES}
        for b in range(10):
            rows.append({"at": _iso(now - dt.timedelta(hours=1 + b)), "lockId": f"S_{b}", "flakyGates": [speed_id]})
            for pg in sorted(post_ids):
                rows.append({"at": _iso(now - dt.timedelta(hours=20 + b)), "lockId": f"P_{pg}_{b}", "flakyGates": [pg]})
        _write_jsonl(log, rows)

        allowed = {f"build/g{i}.mjs" for i in range(7)} | {speed_id} | post_ids
        excluded = {speed_id} | post_ids
        q = fq.compute_quarantined_gates(batch_log=log, allowed_gates=allowed, excluded_gates=excluded, now=now)
        keys = list(q.keys())
        check(len(keys) == 5, "s4-top5-default", repr(keys))
        check(keys == ["build/g6.mjs", "build/g5.mjs", "build/g4.mjs", "build/g3.mjs", "build/g2.mjs"], "s4-order-desc", repr(keys))
        check(speed_id not in q, "s4-excludes-speed-gate")
        check(not (post_ids & set(q)), "s4-excludes-post-sync-only")

        os.environ[fq.QUARANTINE_TOP_K_ENV] = "2"
        q2 = fq.compute_quarantined_gates(batch_log=log, allowed_gates=allowed, excluded_gates=excluded, now=now)
        check(list(q2.keys()) == ["build/g6.mjs", "build/g5.mjs"], "s4-top2-override", repr(q2))
    finally:
        _restore_env(saved)


def test_suite_5_sync_app_integration(tmp: pathlib.Path) -> None:
    now = dt.datetime.now(dt.timezone.utc)
    qlog = tmp / "sync-q.log"
    q_repo, q_rel, q_interp = "isabi", "build/verify_sync_gate_retry.py", "python"
    n_repo, n_rel, n_interp = "isabi", "build/verify_speed_gate_wiring.py", "python"
    q_gate = f"{q_repo}/{q_rel}"
    n_gate = f"{n_repo}/{n_rel}"
    _write_jsonl(
        qlog,
        [
            {"at": _iso(now - dt.timedelta(days=8)), "event": "shipped", "lockId": "S0", "failedGate": None},
            {"at": _iso(now - dt.timedelta(days=2)), "event": "retry", "lockId": "S1", "failedGate": q_gate, "retryPassed": True},
            {"at": _iso(now - dt.timedelta(days=1)), "event": "retry", "lockId": "S2", "failedGate": q_gate, "retryPassed": True},
        ],
    )

    saved_env = _clean_quarantine_env()
    saved_retry = os.environ.get(sa.GATE_RETRY_ENV)
    os.environ[fq.QUARANTINE_LOG_ENV] = str(qlog)
    os.environ.pop(sa.GATE_RETRY_ENV, None)

    saved_sa = (
        sa.RELEASE_GATES,
        sa._gate_tier,
        sa.sync_gate_jobs,
        sa.load_gate_timing_hints,
        sa.save_gate_timing_hints,
        sa._kept_gate_passes,
        sa.gates_set_aside.load,
    )
    sa.RELEASE_GATES = [(n_repo, n_rel, n_interp), (q_repo, q_rel, q_interp)]
    sa._gate_tier = lambda repo, rel: "unit"
    sa.sync_gate_jobs = lambda: 2
    sa.load_gate_timing_hints = lambda: {}
    sa.save_gate_timing_hints = lambda observed: None
    sa._kept_gate_passes = lambda: {}
    sa.gates_set_aside.load = lambda: {}

    try:
        # 5a: 3rd-attempt pass [1, 1, 0] on quarantined gate -> runs serially, sets env vars, succeeds, populates telemetry.
        calls: list[tuple[str, str | None, str | None]] = []
        outcomes = iter([0, 1, 1, 0])

        def _fake_run(cmd, cwd=None, env=None, **_kw):
            cmd_str = " ".join(str(x) for x in cmd)
            calls.append((
                cmd_str,
                (env or {}).get("ISABI_QUARANTINE_GATE"),
                (env or {}).get("ISABI_TIMEOUT_SCALE"),
            ))
            rc = next(outcomes)
            if rc != 0:
                return subprocess.CompletedProcess(cmd, rc, stdout="", stderr="transient timeout")
            return subprocess.CompletedProcess(cmd, 0, stdout="ok", stderr="")

        tel: dict = {}
        with mock.patch.object(sa.subprocess, "run", side_effect=_fake_run):
            sa.run_release_gates(telemetry=tel)

        q_calls = [c for c in calls if "verify_sync_gate_retry.py" in c[0]]
        n_calls = [c for c in calls if "verify_speed_gate_wiring.py" in c[0]]
        check(len(q_calls) == 3, "s5a-quarantined-3-attempts", repr(q_calls))
        check(all(c[1] == "1" and c[2] == "2" for c in q_calls), "s5a-quarantine-env-flags", repr(q_calls))
        check(len(n_calls) == 1 and n_calls[0][1] is None, "s5a-normal-gate-unflagged", repr(n_calls))
        check(q_gate in tel.get("flakyGates", []), "s5a-flaky-telemetry", repr(tel))
        check(q_gate in tel.get("quarantinedGates", []), "s5a-quarantined-telemetry", repr(tel))
        check("quarantine" in tel.get("syncTiers", {}), "s5a-tier-recorded", repr(tel))

        # 5b: [1, 1, 1] fail-closed -> raises SystemExit(1) and records failedGate.
        tel_fail: dict = {}
        fail_outcomes = iter([0, 1, 1, 1])

        def _fake_fail(cmd, cwd=None, env=None, **_kw):
            rc = next(fail_outcomes)
            return subprocess.CompletedProcess(cmd, rc, stdout="", stderr="still broken" if rc else "ok")

        raised = False
        with mock.patch.object(sa.subprocess, "run", side_effect=_fake_fail):
            try:
                sa.run_release_gates(telemetry=tel_fail)
            except SystemExit as exc:
                raised = exc.code == 1
        check(raised, "s5b-fail-closed-after-3-attempts")
        check(tel_fail.get("failedGate") == q_gate, "s5b-failed-gate-telemetry", repr(tel_fail))

        # 5c: ISABI_GATE_RETRIES=0 stops after 1 attempt even on quarantined gate.
        os.environ[sa.GATE_RETRY_ENV] = "0"
        tel_zero: dict = {}
        zero_calls = 0

        def _fake_zero(cmd, **_kw):
            nonlocal zero_calls
            if "verify_sync_gate_retry.py" in " ".join(str(x) for x in cmd):
                zero_calls += 1
                return subprocess.CompletedProcess(cmd, 1, stdout="", stderr="fail")
            return subprocess.CompletedProcess(cmd, 0, stdout="ok", stderr="")

        raised_zero = False
        with mock.patch.object(sa.subprocess, "run", side_effect=_fake_zero):
            try:
                sa.run_release_gates(telemetry=tel_zero)
            except SystemExit:
                raised_zero = True
        check(raised_zero and zero_calls == 1, "s5c-retries-0-disables-extra-retry", f"calls={zero_calls}")
        os.environ.pop(sa.GATE_RETRY_ENV, None)

        # 5d: Mocked subprocess.run without ISABI_FLAKE_QUARANTINE_LOG ignores host log completely.
        os.environ.pop(fq.QUARANTINE_LOG_ENV, None)
        sa.RELEASE_GATES = [(q_repo, q_rel, q_interp)]
        tel_mocked: dict = {}
        seen_envs: list[str | None] = []

        def _fake_ignore(cmd, cwd=None, env=None, **_kw):
            seen_envs.append((env or {}).get("ISABI_QUARANTINE_GATE"))
            return subprocess.CompletedProcess(cmd, 0, stdout="ok", stderr="")

        with mock.patch.object(sa.subprocess, "run", side_effect=_fake_ignore):
            sa.run_release_gates(telemetry=tel_mocked)
        check(seen_envs == [None], "s5d-mocked-ignores-host-log", repr(seen_envs))
        check("quarantine" not in tel_mocked.get("syncTiers", {}), "s5d-no-quarantine-tier", repr(tel_mocked))
    finally:
        (
            sa.RELEASE_GATES,
            sa._gate_tier,
            sa.sync_gate_jobs,
            sa.load_gate_timing_hints,
            sa.save_gate_timing_hints,
            sa._kept_gate_passes,
            sa.gates_set_aside.load,
        ) = saved_sa
        if saved_retry is None:
            os.environ.pop(sa.GATE_RETRY_ENV, None)
        else:
            os.environ[sa.GATE_RETRY_ENV] = saved_retry
        _restore_env(saved_env)


def test_suite_6_cli(tmp: pathlib.Path) -> None:
    now = dt.datetime.now(dt.timezone.utc)
    cli_log = tmp / "cli.log"
    _write_jsonl(
        cli_log,
        [
            {"at": _iso(now - dt.timedelta(days=8)), "event": "shipped", "lockId": "C0", "failedGate": None},
            {"at": _iso(now - dt.timedelta(days=2)), "event": "retry", "lockId": "C1", "failedGate": "build/g.mjs", "retryPassed": True},
            {"at": _iso(now - dt.timedelta(days=1)), "event": "retry", "lockId": "C2", "failedGate": "build/g.mjs", "retryPassed": True},
        ],
    )
    script = str(BUILD_DIR / "flake_quarantine.py")
    p_dry = subprocess.run(
        [sys.executable, script, "--batch-log", str(cli_log), "--dry"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    check(p_dry.returncode == 0 and "build/g.mjs" in p_dry.stdout, "s6-cli-dry", p_dry.stdout + p_dry.stderr)

    p_json = subprocess.run(
        [sys.executable, script, "--batch-log", str(cli_log), "--json"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    parsed = {}
    try:
        parsed = json.loads(p_json.stdout or "{}")
    except ValueError:
        parsed = {}
    check(
        p_json.returncode == 0 and "build/g.mjs" in parsed.get("quarantined", {}),
        "s6-cli-json",
        p_json.stdout + p_json.stderr,
    )


def main() -> int:
    with tempfile.TemporaryDirectory(prefix="isabi_fq_") as td:
        tmp = pathlib.Path(td)
        test_suite_1_empty_malformed_off_and_aging(tmp)
        test_suite_2_flaky_gates_span_threshold_and_graduation(tmp)
        test_suite_3_failed_gate_signals(tmp)
        test_suite_4_top_k_ordering_and_exclusions(tmp)
        test_suite_5_sync_app_integration(tmp)
        test_suite_6_cli(tmp)
    print(f"verify_flake_quarantine: {PASS} passed, {FAIL} failed")
    return 1 if FAIL else 0


if __name__ == "__main__":
    raise SystemExit(main())
