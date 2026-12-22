"""Drive the real request, resume and recheck code through cut-offs. Offline, in temporary folders.

python -B build/release_replay/test_attempt_runner.py [--new BUILD] [--old BUILD]

--new is the build folder under test (default: this one). --old is one without the recorder. With it,
the unchanged runner must finish a request the new one started. Checks, line and clock are stand-ins.
"""
import contextlib
import json
import os
from pathlib import Path
import random
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone

HERE = Path(__file__).resolve()
NEW, OLD = HERE.parents[1], None
ZERO = datetime(2026, 12, 18, 19, 15, tzinfo=timezone.utc)   # the clock of the runner's own fixture queue
ON = "ISABI_RELEASE_ATTEMPT_DIR"


def at(seconds):
    return (ZERO + timedelta(seconds=seconds)).isoformat().replace("+00:00", "Z")


def child(build, root, record, steps):
    """One runner process: the fixture queue of verify_release_batch.py on a folder that outlives it."""
    sys.path.insert(0, build)
    root = Path(root)
    tempfile.tempdir = str(root / "tmp")
    Path(tempfile.tempdir).mkdir(exist_ok=True)
    import verify_release_batch as V
    RB = V.RB
    tempfile.TemporaryDirectory = lambda **kw: contextlib.nullcontext(str(root))
    saved = root / "rows.json"
    # The fixture queue writes a ticket of its own as it starts. Put back what the last process left.
    kept = {p: p.read_bytes() for n in ("tickets", "passes") for p in (root / n).glob("*.json")}
    with V._request_line() as q:
        for p in [p for n in ("tickets", "passes") for p in (root / n).glob("*.json")]:
            p.write_bytes(kept[p]) if p in kept else p.unlink()
        if saved.exists():
            q.rows.update(json.loads(saved.read_text()))
        if record == "on":
            os.environ[ON] = str(root / "attempts")
        for step in steps:
            q.base, end = step.get("main", 0), step.get("end")

            def checks(*a, **kw):
                started = os.environ[V.NOW]
                if step.get("twice"):
                    step["inner"] = q.req(request=q.token())
                q.at(step["t"] + step["secs"])
                if end == "KILL":
                    os._exit(9)
                if end == "CTRL-C":
                    raise KeyboardInterrupt
                if end == "REFUSED":
                    raise RB.BatchError("fixture: the change moved")
                if end.startswith("PASSED"):
                    parts = {"app": {"branch": "wt/a", "sha": q.head["wt/a"]}}
                    q.write_ticket(parts, request=kw.get("_request_token", ""))
                    path = RB._ticket_path(parts)
                    RB._write_json_atomic(path, dict(RB._read_json_file(path), startedAt=started))
                    if end == "PASSED, KILL":
                        os._exit(9)
                    return "PASSED", "fixture"
                return end, "fixture"

            q.pf.side_effect = checks
            q.pf.reset_mock()
            q.at(step["t"])
            try:
                if step["do"] == "ship":
                    said = q.req(**({"request": step["request"]} if step.get("request") else {}))
                else:
                    q.eid, = q.rows
                    try:
                        said = RB.ticket_entry(q.site, q.eid, by="a", quiet=True,
                                               recheck=step["do"] == "recheck")[0]
                    except RB.BatchError as exc:
                        said = f"REFUSED: {exc}"
            except KeyboardInterrupt:
                said = "CTRL-C"
            saved.write_text(json.dumps(q.rows))
            print(json.dumps(dict(said=said, checks=q.pf.call_count, inner=step.get("inner"))))


class Runner(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.log = self.root / "shipped.log"
        self.log.write_text("")

    def run_steps(self, *steps, build=None, record="on", root=None, code=0):
        work = (root or self.root).resolve()
        self.assertTrue(work.is_relative_to(self.root.resolve()))
        script = ("import json, runpy, sys, os; "
                  "runpy.run_path(sys.argv[1])['child'](sys.argv[2], os.getcwd(), sys.argv[3], json.loads(sys.argv[4]))")
        done = subprocess.run([sys.executable, "-B", "-c", script, str(HERE), str(build or NEW), record,
                               json.dumps(steps)], cwd=work, capture_output=True, text=True, timeout=120)
        self.assertEqual(done.returncode, code, done.stderr[-2000:])
        return [json.loads(line) for line in done.stdout.splitlines() if line.startswith("{")]

    def token(self, root=None):
        return sorted(p.name for p in ((root or self.root) / "requests").iterdir())[-1]

    def entry(self, root=None):
        entry, = json.loads(((root or self.root) / "rows.json").read_text()).values()
        return entry

    def publish(self, taken, done):
        """The completed row, with the fields release_batch.py copies from the entry and its ticket."""
        e = self.entry()
        self.log.write_text(json.dumps(dict(at=at(done), version="19.8.0", takenAt=at(taken), entries=[dict(
            id=e["id"], queuedAt=e["queuedAt"], preflightStartAt=e["ticket"]["startedAt"], preflightEndAt=e["ticket"]["at"],
            takenAt=at(taken), requestedAt=e["request"]["at"])])) + "\n")

    def report(self):
        from release_replay.attempts import report
        result = report(self.root / "attempts", self.root / "requests", self.log)
        for r in result["requests"]:
            if r["elapsedSecs"] is not None:
                self.assertEqual(sum(r["secs"].values()), r["elapsedSecs"])
        return result

    def files(self):
        return sorted((self.root / "attempts").glob("*"))

    def test_killed_then_resumed(self):
        self.run_steps(dict(do="ship", t=0, secs=600, end="KILL"), code=9)
        said, = self.run_steps(dict(do="ship", t=900, secs=4000, end="PASSED", request=self.token()))
        self.assertEqual((said["said"], said["checks"]), ("WAITING", 1))
        self.publish(5000, 5400)
        case, = self.report()["requests"]
        self.assertEqual(case["secs"], {"unknown, preflight never ended": 900, "preflight PASSED": 4000, "line": 100, "lock": 400})
        self.assertEqual([(a["outcome"], a["shipped"]) for a in case["attempts"]], [("NO_END", False), ("PASSED", True)])

    def test_slot_battery_and_ctrl_c(self):
        said = self.run_steps(dict(do="ship", t=0, secs=2700, end="SLOT_TIMEOUT"))
        said += self.run_steps(dict(do="ship", t=3000, secs=1800, end="BATTERY", request=self.token()),
                               dict(do="ship", t=5400, secs=50, end="CTRL-C", request=self.token()),
                               dict(do="ship", t=5500, secs=4000, end="PASSED", request=self.token()))
        self.assertEqual([s["said"] for s in said], ["WAITING", "WAITING", "CTRL-C", "WAITING"])
        self.publish(9600, 10000)
        case, = self.report()["requests"]
        self.assertEqual(case["secs"], {"preflight SLOT_TIMEOUT": 2700, "preflight BATTERY": 1800, "preflight INTERRUPTED": 50,
                                        "unknown": 950, "preflight PASSED": 4000, "line": 100, "lock": 400})

    def test_duplicate_resumes_add_nothing(self):
        said, = self.run_steps(dict(do="ship", t=0, secs=4000, end="PASSED", twice=True))
        self.assertEqual((said["inner"], len(self.files())), ("WAITING", 1))
        before = [p.read_bytes() for p in self.files()], self.entry()
        again = self.run_steps(*[dict(do="ship", t=t, secs=9, end="FAILED", request=self.token()) for t in (4100, 4200)])
        self.assertEqual([(s["said"], s["checks"]) for s in again], [("WAITING", 0)] * 2)
        self.assertEqual(([p.read_bytes() for p in self.files()], self.entry()), before)

    def test_killed_after_passing(self):
        """The ticket was written, so the resume joins on it and runs no second check."""
        self.run_steps(dict(do="ship", t=0, secs=4000, end="PASSED, KILL"), code=9)
        said, = self.run_steps(dict(do="ship", t=4300, secs=9, end="FAILED", request=self.token()))
        self.assertEqual((said["said"], said["checks"], len(self.files())), ("WAITING", 0, 1))
        self.publish(4400, 4800)
        case, = self.report()["requests"]
        self.assertEqual(case["secs"], {"preflight PASSED": 4000, "unknown, preflight never ended": 300, "line": 100, "lock": 400})
        self.assertEqual([a["shipped"] for a in case["attempts"]], [False])   # its own result was never written

    def test_main_moves_in_line(self):
        said = self.run_steps(dict(do="ship", t=0, secs=4000, end="PASSED"),
                              dict(do="recheck", t=5000, secs=3000, end="FAILED", main=1),
                              dict(do="ticket", t=8060, secs=3500, end="PASSED", main=1),
                              dict(do="ticket", t=11600, secs=9, end="FAILED", main=1))
        self.assertEqual([(s["said"], s["checks"]) for s in said], [("WAITING", 1), ("FAILED", 1), ("PASSED", 1), ("ALREADY", 0)])
        self.publish(11700, 12000)
        case, = self.report()["requests"]
        self.assertEqual(case["secs"], {"preflight PASSED": 4000, "line": 1200, "recheck FAILED": 3000, "recheck PASSED": 3500,
                                        "lock": 300})
        self.assertEqual([a["shipped"] for a in case["attempts"]], [False, False, True])

    def test_recheck_killed_in_line(self):
        self.run_steps(dict(do="ship", t=0, secs=4000, end="PASSED"))
        self.run_steps(dict(do="recheck", t=5000, secs=3000, end="KILL", main=1), code=9)
        self.publish(9000, 9400)
        case, = self.report()["requests"]
        self.assertEqual(case["secs"], {"preflight PASSED": 4000, "line": 5000, "lock": 400})
        self.assertEqual([a["outcome"] for a in case["attempts"]], ["PASSED", "NO_END"])

    def test_cleared_receipts(self):
        self.run_steps(dict(do="ship", t=0, secs=100, end="FAILED"))
        self.run_steps(dict(do="ship", t=200, secs=4000, end="PASSED"))
        self.publish(4300, 4700)
        whole = self.report()
        self.assertEqual([r["state"] for r in whole["requests"]], ["FAILED", "SHIPPED"])
        history = {p.name: p.read_bytes() for p in self.files()}
        stale = datetime.now().timestamp() - 4 * 86400
        for folder in (self.root / "requests").iterdir():
            os.utime(folder, (stale, stale))
        self.run_steps(dict(do="ship", t=5000, secs=9, end="FAILED"))   # adopts the entry, after the runner cleared the others
        self.assertEqual(len(list((self.root / "requests").iterdir())), 1)
        self.assertEqual({p.name: p.read_bytes() for p in self.files()}, history)
        (self.root / "requests" / self.token() / "receipt.json").unlink()
        after = self.report()
        case, = after["requests"]
        self.assertEqual((case["secs"], case["attempts"]), (whole["requests"][1]["secs"], whole["requests"][1]["attempts"]))
        self.assertEqual(after["attemptsWithoutRequest"], 1)

    def test_damaged_history_never_reaches_the_runner(self):
        self.run_steps(dict(do="ship", t=0, secs=600, end="SLOT_TIMEOUT"))
        first, = self.files()
        first.write_bytes(first.read_bytes()[:-30])
        (self.root / "attempts" / f"{'f' * 32}.jsonl").write_bytes(b"\x00\xff{" * 50)
        said, = self.run_steps(dict(do="ship", t=700, secs=4000, end="PASSED", request=self.token()))
        self.assertEqual((said["said"], self.entry()["state"]), ("WAITING", "waiting"))
        self.publish(4800, 5000)
        result = self.report()
        self.assertEqual(result["requests"][0]["secs"], {"unknown, preflight never ended": 700, "preflight PASSED": 4000,
                                                         "line": 100, "lock": 200})
        self.assertEqual(result["issues"], {"attempts bad lines": 2})
        # A folder that cannot be written to at all.
        other = self.root / "other"
        other.mkdir()
        (other / "attempts").write_text("a file")
        said = self.run_steps(dict(do="ship", t=0, secs=4000, end="PASSED"), dict(do="recheck", t=5000, secs=9, end="FAILED", main=1),
                              root=other)
        self.assertEqual([s["said"] for s in said], ["WAITING", "FAILED"])
        self.assertEqual((other / "attempts").read_text(), "a file")

    def test_unchanged_runner_resumes(self):
        if not OLD:
            self.skipTest("needs --old")
        for end, code in (("KILL", 9), ("SLOT_TIMEOUT", 0), ("BATTERY", 0), ("PASSED, KILL", 9)):
            seen = []
            for name, first, record in (("on", NEW, "on"), ("off", NEW, "off"), ("old", OLD, "on")):
                root = self.root / f"{name} {end}".replace(", ", " ")
                root.mkdir()
                self.run_steps(dict(do="ship", t=0, secs=600, end=end), build=first, record=record, root=root, code=code)
                token = self.token(root)
                said = self.run_steps(dict(do="ship", t=900, secs=4000, end="PASSED", request=token),
                                      dict(do="recheck", t=6000, secs=3000, end="FAILED", main=1),
                                      dict(do="ticket", t=9100, secs=3000, end="PASSED", main=1), build=OLD, root=root)
                self.assertEqual((root / "attempts").exists(), record == "on" and first == NEW)
                receipt = (root / "requests" / token / "receipt.json").read_text()
                entry = self.entry(root)
                state = json.dumps([said, receipt, {k: v for k, v in entry.items() if k != "ticketRun"},
                                    sorted(p.name for p in (root / "requests" / token).iterdir())])
                seen.append(state.replace(entry["id"], "ENTRY").replace(token, "TOKEN"))
            self.assertEqual(len(set(seen)), 1, end)

    def test_a_refusal_is_not_an_interruption(self):
        self.run_steps(dict(do="ship", t=0, secs=30, end="REFUSED"))
        from release_replay.attempts import load_attempts
        found, = load_attempts(self.root / "attempts", {})
        self.assertEqual(found["outcome"], "ERROR")

    def test_many_writers(self):
        code = ("import sys, uuid; from pathlib import Path; sys.path.insert(0, sys.argv[1]);"
                "from release_replay.attempts import record\n"
                "for _ in range(25):\n key = uuid.uuid4().hex\n"
                " for name in ('START', 'PASSED'): record(Path(sys.argv[2]), request='r', entry='', attempt=key,"
                " stage='preflight', outcome=name, at='2026-12-21T01:00:00Z')")
        running = [subprocess.Popen([sys.executable, "-B", "-c", code, str(NEW), str(self.root / "attempts")]) for _ in range(6)]
        self.assertEqual([p.wait(60) for p in running], [0] * 6)
        from collections import Counter
        from release_replay.attempts import load_attempts
        issues = Counter()
        self.assertEqual((len(load_attempts(self.root / "attempts", issues)), issues), (150, {}))


class Exact(unittest.TestCase):
    def test_against_a_second_by_second_count(self):
        """2,000 random overlapping histories, painted one second at a time in the documented order."""
        from release_replay.attempts import split
        rng = random.Random(22)
        for _ in range(2000):
            length = rng.randrange(0, 90)
            spans = []
            for name in rng.choices("abcde", k=rng.randrange(0, 9)):
                a, b = sorted(rng.randrange(-20, 110) for _ in range(2))
                spans.append((a, b, name))
            truth = {}
            for second in range(length):
                name = "unknown"
                for a, b, label in spans:
                    if a <= second < b:
                        name = label
                truth[name] = truth.get(name, 0) + 1
            got = split(ZERO, ZERO + timedelta(seconds=length),
                        [(ZERO + timedelta(seconds=a), ZERO + timedelta(seconds=b), n) for a, b, n in spans])
            self.assertEqual(got, truth)


if __name__ == "__main__":
    args = sys.argv[1:]
    for flag in ("--new", "--old"):
        if flag in args:
            i = args.index(flag)
            globals()[flag[2:].upper()] = Path(args[i + 1]).resolve()
            del args[i:i + 2]
    sys.path.insert(0, str(NEW))
    unittest.main(argv=[sys.argv[0], *args], verbosity=2)
