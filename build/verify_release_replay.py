"""Offline Wave 1 replay. Run python -B build/verify_release_replay.py."""
import json
import sys
import unittest
from dataclasses import replace
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from release_replay.observations import summarize
from release_replay.model import (
    BUSY, CHECKS, IDLE, Job, Lane, Pin, Ticket, batch, batch_ready, metrics, priority_overlap, replay,
)
from release_replay.timings import VERSIONS, extract, groups, load, overlap


class Evidence(unittest.TestCase):
    def test_receipt_report(self):
        def row(key, revision, start, end, phase="VERIFIED", shadow=True):
            return dict(submissionId=key, revision=revision, submittedAt=start * 1000,
                        updatedAt=end * 1000, phase=phase, shadow=shadow)
        data = [row("a", 4, 1, 5), row("a", 1, 1, 2, "TESTING"),
                row("b", 3, 2, 4), row("c", 5, 5, 8, shadow=False),
                row("d", 6, 9, 10, "INTERVENTION"), row("e", 7, 42, 3)]
        result = summarize(data)
        self.assertEqual(result["shadow busy"], dict(verified=2, intervention=0, other=0,
                                                      medianSecs=3, p95Secs=4))
        self.assertEqual(result["coordinated no overlap seen"]["verified"], 1)
        self.assertEqual(result["shadow no overlap seen"]["intervention"], 1)
        self.assertNotIn("medianSecs", result["shadow no overlap seen"])
        self.assertEqual(result, summarize(reversed(data)))
        self.assertEqual(summarize([]), {})

    def test_pinned_window(self):
        history, actual = load()
        self.assertEqual([r["version"] for r in history], VERSIONS)
        self.assertEqual(list(groups(history)), [(True, 10, 321), (False, 10, 4107.5)])
        self.assertEqual(actual["version"], "19.7.2")
        self.assertFalse(actual["bothReused"])
        self.assertEqual(actual["lockSecs"], 4098)
        self.assertEqual(actual["mainPairWallSecs"], 663.3)

    def test_competition(self):
        history, actual = load()
        self.assertTrue(history[-1]["bothReused"])
        self.assertEqual(actual["preflightSecs"], 5110.8)
        self.assertEqual(actual["done"], "19:41:50")
        self.assertEqual(overlap(actual), dict(
            startHeadStartSecs=2523, lockHeadStartSecs=2479, obsoleteTailSecs=2451,
            elapsedFromPreflightSecs=9236.8, waitForHandoffSecs=2659.8,
            immediateStartFinish="18:59:47", retainSetupFinish="19:00:31"))
        self.assertEqual(overlap(actual, join_delay=0)["startHeadStartSecs"], 2523)

    def test_sign_in_first_handoff(self):
        history, actual = load()
        # Clock zero is the inferred start of the successful display preflight.
        handoff = overlap(actual)["waitForHandoffSecs"]
        sign_in = Job("sign-in")
        display = Job("display", solo=True)
        lane = Lane([sign_in, display])
        speculative = Ticket(display, lane.pin, CHECKS)
        first = lane.claim(0, ttl=handoff + 1)
        taken = handoff - history[-1]["lockSecs"]
        self.assertIsNone(lane.claim(taken))
        self.assertTrue(lane.stage(first, taken, CHECKS))
        self.assertTrue(lane.publish(first, taken))
        self.assertTrue(lane.reconcile(first, verified=True))
        second = lane.claim(handoff, ttl=actual["lockSecs"], previous=speculative)
        self.assertFalse(lane.publish(second, handoff))
        self.assertEqual(lane.ticket.checks, frozenset())
        self.assertEqual(lane.pin.version, 2)
        # Synthetic stage boundaries. The log only supplies aggregate durations.
        self.assertTrue(lane.stage(second, handoff + 700, {"desktop", "mobile"}))
        self.assertFalse(lane.publish(second, handoff + 700))
        self.assertTrue(lane.stage(second, handoff + 3600, CHECKS - {"desktop", "mobile"}))
        self.assertTrue(lane.publish(second, handoff + 3600))
        self.assertTrue(lane.reconcile(second, verified=True))
        self.assertEqual(lane.live, [sign_in, display])

    def test_projection_and_window(self):
        rows = [dict(version=v, releaseTier="shared", lockSecs=10,
                     reused=["main:desktop", "main:mobile", "secret"],
                     at="2026-12-17T15:52:13Z", holder="secret")
                for v in VERSIONS + ["19.7.2"]]
        rows[-1].update(takenAt="2026-12-17T16:33:32Z", startedAt="2026-12-17T16:34:16Z",
                        mainPairWallSecs=5, totalSecs=8, reused=[],
                        secs={"main:desktop": 4, "main:mobile": 5},
                        entries=[dict(queueSecs=3, preflightSecs=5, browserQueuedSecs=1, id="secret")])
        fixtures = extract(map(json.dumps, [{}, *rows, dict(version="19.7.3", lockSecs=5)]))
        self.assertNotIn("secret", json.dumps(fixtures))
        self.assertEqual(len(fixtures[0]), 20)
        with self.assertRaises(ValueError):
            extract(map(json.dumps, rows[1:]))
        rows[0]["reused"] = ["main:desktop"]
        with self.assertRaises(ValueError):
            extract(map(json.dumps, rows))
        rows[0].update(reused=rows[1]["reused"], lockSecs="secret")
        with self.assertRaises(ValueError):
            extract(map(json.dumps, rows))


class Scheduling(unittest.TestCase):
    def test_idle_and_independent(self):
        self.assertEqual(replay(IDLE, False), replay(IDLE, True))
        results = replay([Job("one"), Job("two", target="other")], True)
        self.assertEqual([r.first_start for r in results], [0, 0])
        self.assertEqual([r.live for r in results], [3900, 3900])

    def test_busy(self):
        old, new = [replay(BUSY, reserved) for reserved in (False, True)]
        for releases in old, new:
            self.assertCountEqual([r.job for r in releases], BUSY)
        self.assertEqual([r.job.name for r in new], ["first", "urgent", "solo"])
        for a, b in zip(new, new[1:]):
            self.assertEqual(a.live, b.first_start)
        self.assertEqual(metrics(old), dict(median=7500, p95=12000, discarded=8400,
                                            maxQueueAge=2100, completedDayOne=3))
        self.assertEqual(metrics(new), dict(median=5100, p95=10500, discarded=0,
                                            maxQueueAge=5400, completedDayOne=3))

    def test_priority_overlap(self):
        self.assertEqual(priority_overlap(IDLE), replay(IDLE, True))
        runs = priority_overlap(BUSY)
        self.assertEqual([r.job.name for r in runs], ["urgent", "solo", "first"])
        self.assertEqual(runs[0].live - runs[0].job.arrival, 2100)
        self.assertEqual(metrics(runs), dict(median=7500, p95=12000, discarded=3600,
                                              maxQueueAge=4500, completedDayOne=3))
        self.assertEqual(runs[2].first_start, 0)
        self.assertEqual(runs[2].tests_done - runs[1].live, BUSY[0].duration)
        normal, urgent = priority_overlap([Job("normal", 0, 100), Job("urgent", 50, 200, priority=True)])
        self.assertEqual(urgent.discarded, 200)
        self.assertEqual(urgent.tests_done, normal.live + 200)

    def test_isolation_and_combined_candidate(self):
        jobs = [Job(str(i)) for i in range(7)]
        self.assertEqual(batch(jobs), jobs[:3])
        self.assertEqual(batch(jobs, 6), jobs[:6])
        self.assertEqual(batch(BUSY), [BUSY[2]])
        self.assertEqual(batch(BUSY[:2]), [BUSY[0]])
        self.assertEqual(batch([BUSY[1], Job("later", 700)]), [BUSY[1]])
        pair = jobs[:2]
        tickets = {j: Ticket(j, Pin(), CHECKS) for j in pair}
        combined = (tuple(pair), Pin(), CHECKS)
        self.assertTrue(batch_ready(pair, Pin(), tickets, combined))
        self.assertFalse(batch_ready(pair, Pin(), tickets, None))
        self.assertFalse(batch_ready(pair[::-1], Pin(), tickets, combined))
        del tickets[pair[0]]
        self.assertFalse(batch_ready(pair, Pin(), tickets, combined))


class Recovery(unittest.TestCase):
    def test_receipt_and_mandatory_checks(self):
        for missing in CHECKS:
            lane = Lane(IDLE)
            owner = lane.claim(0)
            self.assertFalse(lane.publish(owner, 1))
            lane.stage(owner, 2, CHECKS - {missing})
            self.assertFalse(lane.publish(owner, 3))
            lane.stage(owner, 4, {missing})
            self.assertTrue(lane.publish(owner, 5))

    def test_recheck(self):
        previous = Ticket(IDLE[0], Pin(), CHECKS)
        for ticket, force, allowed in (
            (previous, False, True), (previous, True, False),
            (replace(previous, job=BUSY[0]), False, False),
            (replace(previous, pin=Pin(site=1)), False, False),
        ):
            lane = Lane(IDLE)
            epoch = lane.claim(0, previous=ticket, recheck=force)
            self.assertEqual(lane.publish(epoch, 1), allowed)

    def test_external_update(self):
        for field in ("app", "site", "version"):
            lane = Lane(BUSY[:2])
            old = lane.claim(0, ttl=2000)
            lane.stage(old, 1, CHECKS)
            lane.pin = replace(lane.pin, **{field: 2})
            self.assertFalse(lane.publish(old, 601))
            self.assertFalse(lane.stage(old, 602, CHECKS))
            new = lane.claim(603, previous=lane.ticket)
            self.assertEqual(lane.pending, BUSY[:2])
            self.assertEqual(lane.job, BUSY[0])
            self.assertFalse(lane.publish(new, 604))
            self.assertTrue(lane.stage(new, 605, CHECKS))
            self.assertTrue(lane.publish(new, 606))

    def test_failed_check_kept_for_intervention(self):
        lane = Lane(BUSY[:2])
        old = lane.claim(0)
        self.assertFalse(lane.stage(old, 1, {"own"}, passed=False))
        self.assertFalse(lane.publish(old, 2))
        self.assertIsNotNone(lane.claim(600))
        self.assertEqual(lane.job, BUSY[1])
        self.assertEqual(lane.intervention, [BUSY[0]])
        self.assertCountEqual(lane.pending + lane.intervention, BUSY[:2])

    def test_death_expiry_and_uncertain_publication(self):
        lane = Lane(IDLE)
        dead = lane.claim(0)
        self.assertTrue(lane.renew(dead, 50))
        self.assertIsNone(lane.claim(100))
        owner = lane.claim(110)
        self.assertNotEqual(dead, owner)
        self.assertFalse(lane.renew(dead, 111))
        self.assertFalse(lane.stage(dead, 112, CHECKS))
        self.assertTrue(lane.stage(owner, 113, CHECKS))
        self.assertFalse(lane.publish(dead, 114))
        self.assertTrue(lane.publish(owner, 115))
        self.assertFalse(lane.reconcile(owner, verified=False))
        self.assertIsNone(lane.claim(200))
        self.assertTrue(lane.reconcile(owner, verified=True))
        self.assertFalse(lane.reconcile(owner, verified=True))
        self.assertEqual(lane.live, IDLE)
        self.assertFalse(lane.pending)


if __name__ == "__main__":
    unittest.main(verbosity=2)
