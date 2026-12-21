"""Offline tests with the real shipment claim, receipt and join, and an in-memory release line."""
import contextlib
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import verify_release_batch as v
import release_continuity as c

THREAD = "abcd1234-2222-4444-aaaa-012345678901"
COMMAND = dict(holder="a", summary="fixture", app_branch="wt/a", site_branch="", change="fix",
               gates=[], solo=False, log_note="", priority=False, urgent=False, windowed=False)


@contextlib.contextmanager
def fixture():
    with v._request_line() as q:
        os.environ.pop(v.RB.SHIP_REQUEST_DIR_ENV)
        home = q.root / ".theo"
        home.mkdir()
        (home / "release-continuity-mode").write_text("on")
        with patch.object(Path, "home", return_value=q.root), patch.multiple(
                c, ROOT=q.site, HOME=home, STORE=home / "isabi-ship-requests"):
            yield q


def admitted():
    token = c.submit(THREAD, COMMAND)
    c.write(c.directory(token) / "supervisor.json", dict(token=token, threadId=THREAD, state="checking"))
    return token


class Continuity(unittest.TestCase):
    def test_submit(self):
        with fixture() as q:
            token = admitted()
            self.assertEqual(token, c.submit(THREAD, COMMAND))
            d = c.directory(token)
            self.assertFalse(q.pf.called)
            self.assertEqual(c.read(d / "receipt.json")["stage"], "AUTHORIZED")
            with self.assertRaises(c.rb.BatchError):
                c.submit(THREAD, dict(COMMAND, holder="another"))
            c.run(token)
            self.assertEqual(c.read(d / "runner.json")["state"], "joined")
            self.assertEqual(q.only()["request"]["token"], token)
            with self.assertRaises(c.rb.BatchError):
                c.run(token)
            with self.assertRaises(c.rb.BatchError):
                c.cancel(token)
            self.assertEqual(len(q.rows), 1)

    def test_recover(self):
        with fixture() as q:
            token = admitted()
            d = c.directory(token)
            q.pf.side_effect = lambda *a, **kw: ("SLOT_TIMEOUT", "browser admission")
            c.run(token)
            self.assertEqual(c.read(d / "runner.json")["state"], "slot_timeout")
            q.pf.side_effect = KeyboardInterrupt
            with self.assertRaises(KeyboardInterrupt):
                c.run(token)
            self.assertFalse((d / "runner.json").exists())
            self.assertFalse(q.rows)
            q.pf.side_effect = q.passed
            c.run(token)
            self.assertEqual(q.only()["request"]["token"], token)

    def test_stops(self):
        for cause in ("cancel", "failed", "off", "expired", "changed", "cancel_during", "blocked_during", "wrong_host"):
            with self.subTest(cause=cause), fixture() as q:
                token = admitted()
                d = c.directory(token)
                if cause == "cancel":
                    c.cancel(token)
                if cause == "off":
                    (c.HOME / "release-continuity-mode").write_text("off")
                if cause == "expired":
                    q.at(86500)
                if cause == "changed":
                    q.head["wt/a"] = "b" * 40
                if cause == "wrong_host":
                    file = d / "supervise.json"
                    c.write(file, dict(c.read(file), host="other"))
                if cause == "cancel_during":
                    def cancelled(*a, **kw):
                        c.cancel(token)
                        return q.passed(*a, **kw)
                    q.pf.side_effect = cancelled
                if cause == "blocked_during":
                    def blocked(*a, **kw):
                        c.write(d / "supervisor.json", dict(token=token, threadId=THREAD, state="blocked"))
                        return q.passed(*a, **kw)
                    q.pf.side_effect = blocked
                if cause == "failed":
                    q.pf.side_effect = lambda *a, **kw: ("FAILED", "test assertion")
                with contextlib.suppress(c.rb.BatchError):
                    c.run(token)
                self.assertEqual(c.read(d / "runner.json")["state"], "blocked")
                self.assertFalse(q.rows)
                if cause in ("cancel", "blocked_during"):
                    with self.assertRaises(c.rb.BatchError):
                        c.submit(THREAD, COMMAND)
                if cause == "failed":
                    self.assertEqual(c.read(d / "receipt.json")["ended"]["state"], "FAILED")
                if cause == "cancel_during":
                    self.assertTrue((d / "cancel.json").exists())

    def test_ambiguous_join(self):
        with fixture() as q:
            token = admitted()
            q.lose = "answer"
            c.run(token)
            self.assertEqual(c.read(c.directory(token) / "receipt.json")["stage"], "JOINED")
            self.assertEqual(c.read(c.directory(token) / "receipt.json")["entryId"], q.only()["id"])
            with self.assertRaises(c.rb.BatchError):
                c.run(token)
            self.assertEqual(len(q.rows), 1)


if __name__ == "__main__":
    unittest.main()
