"""Offline tests in temporary folders. Run python -B build/release_replay/test_attempts.py."""
from collections import Counter
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from release_replay.attempts import entry_key, load_attempts, record, report, request_key

# Clock readings of the four releases measured on 21 and 22 December 2026 (UTC). The IDs are invented.
# asked, last check start and end, joined, ticket start and end, taken, done, elapsed seconds
BASELINE = {
    "19.12.2": ("21T02:33:36", "21T06:01:43", "21T07:18:47", "21T07:19:03", "21T06:01:43", "21T07:18:45",
                "21T07:19:11", "21T07:25:33", 17517),
    "19.12.3": ("21T18:24:20", "21T19:31:43", "21T21:14:44", "21T21:15:04", "21T19:31:43", "21T21:14:42",
                "21T21:16:37", "21T21:27:56", 11016),
    "19.13.0": ("21T20:05:51", "21T20:05:51", "21T21:48:41", "21T21:49:09", "22T00:05:03", "22T01:12:14",
                "22T01:12:51", "22T01:19:27", 18816),
    "19.15.0": ("22T10:52:20", "22T10:52:20", "22T12:14:10", "22T12:14:27", "22T10:52:20", "22T12:14:03",
                "22T12:14:35", "22T12:21:27", 5347),
}


def at(clock):
    return f"2026-12-{clock}Z"


def token(version):
    return "20261221T000000Z-" + hashlib.sha256(version.encode()).hexdigest()[:12]


def entry_id(version):
    return "20261221T000001Z-" + hashlib.sha256(token(version).encode()).hexdigest()[:12]


class Attempts(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.attempts, self.receipts, self.log = (self.root / n for n in ("attempts", "receipts", "batches.log"))
        self.receipts.mkdir()
        self.log.write_text("", encoding="utf8")
        self.count = 0

    def receipt(self, name, **fields):
        path = self.receipts / name / "receipt.json"
        path.parent.mkdir(exist_ok=True)
        path.write_text(json.dumps(dict(v=1, token=name, **fields)), encoding="utf8")
        return path

    def batch(self, **row):
        with self.log.open("a", encoding="utf8") as log:
            log.write(json.dumps(row) + "\n")

    def ship(self, version):
        asked, start, end, joined, t_start, t_end, taken, done, _ = BASELINE[version]
        self.receipt(token(version), requestedAt=at(asked), stage="JOINED", preflightStartAt=at(start),
                     preflightEndAt=at(end), preflight="PASSED", entryId=entry_id(version), joinedAt=at(joined))
        self.batch(at=at(done), version=version, takenAt=at(taken), entries=[dict(
            id=entry_id(version), requestedAt=at(asked), queuedAt=at(joined), preflightStartAt=at(t_start),
            preflightEndAt=at(t_end), takenAt=at(taken))])

    def attempt(self, start, end=None, outcome="PASSED", request="", entry=""):
        self.count += 1
        key = f"{self.count:032x}"
        for name, clock in (("START", start), (outcome, end)):
            if clock:
                record(self.attempts, request=request, entry=entry, attempt=key,
                       stage="preflight" if request else "recheck", outcome=name, at=at(clock))
        return self.attempts / f"{key}.jsonl"

    def read(self):
        result = report(self.attempts, self.receipts, self.log)
        for case in result["requests"]:
            if case["elapsedSecs"] is not None:
                self.assertEqual(sum(case["secs"].values()), case["elapsedSecs"])
        return result

    def one(self):
        case, = self.read()["requests"]
        return case

    def test_baseline_without_records(self):
        for version in BASELINE:
            self.ship(version)
        result = self.read()
        self.assertEqual({r["version"]: r["elapsedSecs"] for r in result["requests"]},
                         {v: row[-1] for v, row in BASELINE.items()})
        by = {r["version"]: r["secs"] for r in result["requests"]}
        self.assertEqual(by["19.12.2"], {"unknown": 12487, "preflight PASSED": 4624, "handoff": 16, "line": 8, "lock": 382})
        self.assertEqual(by["19.12.3"]["unknown"], 4043)
        self.assertNotIn("unknown", by["19.13.0"])
        self.assertNotIn("unknown", by["19.15.0"])
        self.assertEqual(result["issues"], {"attempts folder missing": 1})

    def test_cut_off_then_resumed(self):
        self.ship("19.12.2")
        self.attempt("21T02:33:36", request=token("19.12.2"))
        self.attempt("21T06:01:43", "21T07:18:47", request=token("19.12.2"))
        case = self.one()
        self.assertEqual(case["secs"]["unknown, preflight never ended"], 12487)
        self.assertNotIn("unknown", case["secs"])
        self.assertEqual([(a["outcome"], a["shipped"]) for a in case["attempts"]], [("NO_END", False), ("PASSED", True)])

    def test_rechecks_and_overlap_count_once(self):
        self.ship("19.13.0")
        name, entry = token("19.13.0"), entry_id("19.13.0")
        self.attempt("21T20:05:51", "21T21:48:41", request=name)
        self.attempt("21T22:47:54", "22T00:04:00", "FAILED", entry=entry)
        self.attempt("22T00:05:03", "22T01:12:17", entry=entry)
        case = self.one()
        self.assertEqual(case["secs"], {"preflight PASSED": 6170, "handoff": 28, "line": 3622, "recheck FAILED": 4566,
                                        "recheck PASSED": 4034, "lock": 396})
        self.assertEqual([a["shipped"] for a in case["attempts"]], [False, False, True])
        # Another recheck across the failed one, and one that runs on past the lock.
        self.attempt("21T23:00:00", "21T23:30:00", "FAILED", entry=entry)
        self.attempt("22T01:00:00", "22T01:19:00", entry=entry)
        again = self.one()["secs"]
        self.assertEqual((again["recheck FAILED"], again["lock"]), (4566, 396))
        self.assertEqual(again["recheck PASSED"], 4068)
        self.assertEqual([a["shipped"] for a in self.one()["attempts"]], [False, False, False, True, False])
        self.attempt("22T00:05:02", "22T01:12:18", "FAILED", entry=entry)
        self.assertEqual(sum(a["shipped"] for a in self.one()["attempts"]), 1)
        self.attempt("22T00:05:01", "22T01:12:18", entry=entry)
        self.assertFalse(any(a["shipped"] for a in self.one()["attempts"]))

    def test_link_survives_a_cleared_receipt(self):
        self.ship("19.12.2")
        self.attempt("21T06:01:43", "21T07:18:47", request=token("19.12.2"))
        (self.receipts / token("19.12.2") / "receipt.json").unlink()
        result = self.read()
        case, = result["requests"]
        self.assertEqual((case["request"], case["elapsedSecs"]), (request_key(token("19.12.2")), 17517))
        self.assertEqual((len(case["attempts"]), result["attemptsWithoutRequest"]), (1, 0))

    def test_ticket_times_replace_a_missing_result(self):
        self.ship("19.12.2")
        self.attempt("21T06:01:43", request=token("19.12.2"))   # killed after its ticket, before its result
        (self.receipts / token("19.12.2") / "receipt.json").unlink()
        case = self.one()
        self.assertEqual(case["secs"], {"unknown": 12487, "preflight PASSED": 4622, "unknown, preflight never ended": 18,
                                        "line": 8, "lock": 382})
        self.assertEqual([a["shipped"] for a in case["attempts"]], [False])

    def test_failed_open_and_unmatched_stay_apart(self):
        self.receipt(token("a"), requestedAt=at("21T01:18:16"), preflightStartAt=at("21T01:18:16"),
                     preflightEndAt=at("21T01:53:47"), preflight="FAILED",
                     ended=dict(state="FAILED", at=at("21T01:53:47"), why="preflight"))
        self.receipt(token("b"), requestedAt=at("22T18:48:40"), stage="PREFLIGHT", preflightStartAt=at("22T18:48:40"))
        self.attempt("22T18:48:40", "22T19:48:40", "SLOT_TIMEOUT", request=token("b"))
        self.attempt("22T10:00:00", request=token("unseen"))
        self.batch(at=at("22T07:44:46"), version="19.14.0", entries=[dict(id="20261222T073801Z-88aa88aa")])
        self.batch(at=at("22T07:44:46"), event="failed", entries=[dict(id="ignored")])
        self.batch(at=at("22T07:44:46"), version="19.6.1")
        result = self.read()
        self.assertEqual([(r["state"], r["elapsedSecs"], r["secs"]) for r in result["requests"]],
                         [("FAILED", 2131, {"preflight FAILED": 2131}), ("OPEN", None, {})])
        self.assertEqual(result["requests"][1]["attempts"][0]["outcome"], "SLOT_TIMEOUT")
        self.assertEqual((result["attemptsWithoutRequest"], result["releasesWithoutRequest"], result["issues"]), (1, 1, {}))

    def test_damaged_history(self):
        self.ship("19.12.2")
        good = self.attempt("21T06:01:43", "21T07:18:47", request=token("19.12.2"))
        start, _ = good.read_bytes().split(b"\n\n")
        good.write_bytes(start + b'\n\n{"v": 1, "attempt": \xff\xfe')           # its end was cut short
        (self.attempts / f"{'e' * 32}.jsonl").write_bytes(b"")
        torn = self.attempt("21T03:00:00", "21T04:00:00", "BATTERY", request=token("19.12.2"))
        _, end = torn.read_bytes().split(b"\n\n")
        torn.write_bytes(b'\n{"v": 1, "att' + b"\n" + end)                      # its start was cut short
        self.attempt("21T05:00:00", "21T04:30:00", request=token("19.12.2"))    # the clock moved back
        for name, body in (("x", "{"), ("y", "[]"), ("z", json.dumps(dict(token="other", requestedAt=at("21T01:00:00"))))):
            (self.receipts / name).mkdir()
            (self.receipts / name / "receipt.json").write_text(body, encoding="utf8")
        with self.log.open("ab") as log:
            log.write(b'[1]\n{"at": 5, "entries": [{"id": "q"}, 7]}\n{"at": "2026-12-22T00:0')
        result = self.read()
        case, = result["requests"]
        self.assertEqual(case["elapsedSecs"], 17517)
        self.assertEqual([a["outcome"] for a in case["attempts"]], ["BATTERY", "NO_END", "NO_END"])
        self.assertIsNone(case["attempts"][0]["start"])
        self.assertIsNone(case["attempts"][1]["end"])
        self.assertEqual(result["issues"], {
            "attempts bad lines": 2, "attempts contradictory": 1, "attempts without a start": 1,
            "batch log bad entries": 2, "batch log bad lines": 2, "receipts unreadable": 3})

    def test_missing_sources(self):
        result = report(self.root / "a", self.root / "b", self.root / "c")
        self.assertEqual((result["requests"], result["issues"]), ([], {
            "attempts folder missing": 1, "batch log unreadable": 1, "receipts folder missing": 1}))

    def test_repeats_and_contradictions(self):
        path = self.attempt("21T01:00:00", "21T02:00:00", request=token("a"))
        path.write_bytes(path.read_bytes() * 2)
        issues = Counter()
        self.assertEqual(len(load_attempts(self.attempts, issues)), 1)
        self.assertFalse(issues)
        record(self.attempts, request=token("a"), entry="", attempt=path.stem, stage="preflight", outcome="FAILED",
               at=at("21T03:00:00"))
        self.assertEqual(load_attempts(self.attempts, issues), [])
        self.assertEqual(issues, {"attempts contradictory": 1})

    def test_same_second_and_bad_codes(self):
        from unittest.mock import patch
        with patch("release_replay.attempts.time.time_ns", side_effect=[123, 124]):
            for label in ("f", "a"):
                record(self.attempts, request=token("a"), entry="", attempt=label * 32,
                       stage="preflight", route="plain", outcome="START", at=at("21T01:00:00"))
        path = self.attempts / ("a" * 32 + ".jsonl")
        row = json.loads(path.read_text(encoding="utf8"))
        with path.open("a", encoding="utf8") as stream:
            for change in (dict(sequence=True), dict(route="invalid"), dict(reason="refused")):
                print(json.dumps({**row, **change}), file=stream)
        issues = Counter()
        events = load_attempts(self.attempts, issues)
        self.assertEqual([e["attempt"][0] for e in events], ["f", "a"])
        self.assertEqual(issues, {"attempts bad lines": 3})

    def test_reading_changes_nothing(self):
        self.ship("19.13.0")
        self.attempt("21T22:47:54", "22T00:04:00", "FAILED", entry=entry_id("19.13.0"))

        def state():
            return {str(p.relative_to(self.root)): (p.stat().st_mtime_ns, p.read_bytes() if p.is_file() else None)
                    for p in self.root.rglob("*")}
        before = state()
        self.read()
        self.assertEqual(state(), before)

    def test_records_are_opaque_and_checked(self):
        name, entry = token("a"), entry_id("a")
        good = dict(request=name, entry=entry, attempt="a" * 32, stage="preflight", outcome="START", at=at("21T01:00:00"))
        record(self.attempts, **good)
        text = (self.attempts / f"{'a' * 32}.jsonl").read_text(encoding="utf8")
        for secret in (name, entry, name.split("-")[1], entry.split("-")[1]):
            self.assertNotIn(secret, text)
        row = json.loads(text)
        self.assertGreater(row.pop("sequence"), 0)
        self.assertEqual(row, dict(v=1, route="ship", reason="started", attempt="a" * 32, request=request_key(name), entry=entry_key(entry),
                                                stage="preflight", outcome="START", at=at("21T01:00:00")))
        for bad in (dict(request="", entry=""), dict(attempt="../" + "a" * 29), dict(attempt="A" * 32),
                    dict(route="other"), dict(reason="refused"), dict(outcome="OTHER"), dict(stage="deploy"), dict(outcome="failed: a name"), dict(outcome=""), dict(at="2026-12-21T01:00:00"),
                    dict(at="2026-12-21T03:00:00+02:00"), dict(at="soon")):
            with self.subTest(bad), self.assertRaises(ValueError) as error:
                record(self.root / "never", **{**good, **bad})
            self.assertNotIn(name, str(error.exception))
        self.assertFalse((self.root / "never").exists())
        with self.assertRaises(ValueError):
            record(self.root / "isabi-ship-requests" / name, **good)
        self.assertFalse((self.root / "isabi-ship-requests").exists())
        blocked = self.root / "file"
        blocked.write_text("x", encoding="utf8")
        with self.assertRaises(OSError):
            record(blocked, **good)


if __name__ == "__main__":
    unittest.main(verbosity=2)
