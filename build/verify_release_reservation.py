"""Offline runner checks. No checkout, relay, credentials, browsers or deploys.

Run with python -B build/verify_release_reservation.py
"""
from __future__ import annotations

import contextlib
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent))

import release_batch as RB
import release_lock as RL
import release_reservation as RR


ENTRY = {"id": "entry-1", "state": "waiting", "app": {"branch": "change", "sha": "a" * 40}}
LOCK = "d" * 32
BATCH = {"entries": [ENTRY], "lockId": LOCK, "shell": "1.0.1", "scope": {"tier": "full"}}


class Room:
    """A deterministic CAS peer with a controllable clock and lost replies."""

    def __init__(self):
        self.calls = []
        self.results = {}
        self.now = 1000
        self.until = self.fence = 0
        self.owner = None
        self.publishing = False
        self.lock = ""
        self.drop = self.reject = ""
        self.guard = threading.Lock()

    def __call__(self, method, path, body, *, timeout):
        assert (method, path) == ("POST", "/reservation/cas") and timeout <= 5
        with self.guard:
            self.calls.append(body)
            op, oid = body["op"], body["operationId"]
            if oid in self.results:
                return self.results[oid]
            active = self.now < self.until
            owner = (body["ownerId"], body["submissionId"])
            held = active and owner == self.owner and body.get("fence") == self.fence
            locked = self.lock and body.get("lockId") == self.lock
            ok = False
            if op == self.reject:
                pass
            elif op == "observe":
                ok = True
            elif not self.publishing and ((op == "claim" and not active and not self.lock) or (op == "adopt" and locked)):
                self.fence += 1
                self.owner, self.until = owner, self.now + 180000
                ok = True
            elif held:
                if op == "renew" or (op == "ready" and not self.publishing):
                    self.until = self.now + (120000 if op == "ready" else 180000)
                    ok = True
                elif op == "publish" and locked and not self.publishing:
                    self.publishing = ok = True
                elif (op == "complete" and self.publishing) or (op == "release" and not self.publishing):
                    self.publishing, self.until, ok = False, 0, True
            reply = dict(ok=True, swapped=ok, fence=self.fence, serverTime=self.now, expiresAt=self.until)
            self.results[oid] = reply
            if self.drop == op:
                self.drop = ""
                raise TimeoutError("simulated lost acknowledgement")
            return reply

    @property
    def ops(self):
        return [c["op"] for c in self.calls]

    @property
    def phases(self):
        return [c["event"]["phase"] for c in self.calls if "event" in c]


class Offline(unittest.TestCase):
    def setUp(self):
        self.stack = contextlib.ExitStack()
        self.addCleanup(self.stack.close)
        self.root = Path(self.stack.enter_context(tempfile.TemporaryDirectory()))
        self.room = Room()
        self.stack.enter_context(patch.dict(os.environ, {
            "ISABI_RELEASE_BACKEND": "cloudflare", RR.MODE: "enforce", RR.FLEET: "1",
            RB.TICKET_DIR_ENV: str(self.root / "tickets"), RB.PREFLIGHT_DIR_ENV: str(self.root / "preflight"),
            RB.PASS_DIR_ENV: str(self.root / "passes"), RB.BATCH_LOG_ENV: str(self.root / "batch.log"),
            RB.BATTERY_HOLD_ENV: "off", RB.GSA.SET_ASIDE_PATH_ENV: str(self.root / "set-aside.json"),
            RB.PASSES_ENV: "off", "ISABI_TIERS": "off",
        }, clear=True))
        self.stack.enter_context(patch("subprocess.Popen", side_effect=AssertionError("unexpected subprocess")))
        self.stack.enter_context(patch("urllib.request.urlopen", side_effect=AssertionError("unexpected network")))
        self.replace(RL, _cf_request=self.room, _cf_config=Mock(side_effect=AssertionError("credentials")))
        self.addCleanup(RR._flush)

    def replace(self, obj, **kwargs):
        self.stack.enter_context(patch.multiple(obj, **kwargs))

    def reserve(self):
        r = RB._reservation(self.root)
        self.addCleanup(r.close)
        return r


class Protocol(Offline):
    def test_defaults_copied_script_and_fleet_gate(self):
        del os.environ[RR.FLEET]
        with self.assertRaises(RL.LockError):
            self.reserve()
        del os.environ[RR.MODE]
        self.assertEqual(RR.mode(self.root), "shadow")
        for key in ("ISABI_RELEASE_LIVE_SHELL", "ISABI_RELEASE_LOCK_NOW", "ISABI_RELEASE_API_URL"):
            with patch.dict(os.environ, {key: "fixture"}):
                self.assertIsNone(RB._reservation(self.root))
        os.environ["ISABI_RELEASE_BACKEND"] = "git"
        self.assertIsNone(RB._reservation(self.root))
        os.environ.update({RR.MODE: "enforce", RR.FLEET: "1"})
        with self.assertRaises(RL.LockError):
            self.reserve()
        with patch.object(RB, "RR", None):
            with self.assertRaises(RL.LockError):
                self.reserve()
            os.environ[RR.MODE] = "off"
            self.assertIsNone(RB._reservation(self.root))
        self.assertFalse(self.room.calls)

    def test_nonblocking_shadow_order_and_privacy(self):
        entered, unblock = threading.Event(), threading.Event()

        def offline(*args, **kwargs):
            entered.set()
            unblock.wait(3)
            self.room(*args, **kwargs)
            raise RL.LockError("private error")

        self.replace(RL, _cf_request=offline)
        os.environ[RR.MODE] = "shadow"
        r = self.reserve()
        try:
            r.adopt(dict(BATCH, entries=[ENTRY, {"id": "entry-2"}]))
            self.assertTrue(entered.wait(1))
            r.stage("TESTING", RB._check_stage({"key": "gates:secret/path", "step": "gates"}))
            r.publish()
            r.finish("VERIFIED", "Release verified")
            self.assertFalse(self.room.calls)
        finally:
            unblock.set()
            RR._flush()
        self.assertEqual(self.room.ops, ["observe"] * 4)
        self.assertEqual([c["event"]["seq"] for c in self.room.calls], [1, 2, 3, 4])
        self.assertEqual(len({c["operationId"] for c in self.room.calls}), 4)
        self.assertNotIn(LOCK, json.dumps(self.room.calls))
        self.assertNotIn("secret", json.dumps(self.room.calls))
        self.assertEqual(self.room.calls[-1]["event"]["entryIds"], ["entry-1", "entry-2"])

    def test_contenders_expiry_and_fencing(self):
        a, b = self.reserve(), self.reserve()
        a.received(ENTRY, [])
        b.received({"site": {"sha": "b" * 40}}, [])
        a.claim(1)
        with patch.object(RR.time, "sleep", side_effect=lambda _: setattr(self.room, "now", self.room.until)):
            b.claim(1)
        self.assertEqual(self.room.ops.count("claim"), 3)
        with self.assertRaises(RL.LockError):
            a.check()
        a.close()
        b.check()
        b.close()
        self.assertEqual(self.room.ops.count("release"), 1)
        self.assertEqual(self.room.fence, 2)

    def test_lost_heartbeat_is_sticky(self):
        self.room.lock = LOCK
        r = self.reserve()
        beat = threading.Event()

        def fail(*args, **kwargs):
            if args[2]["op"] == "renew":
                beat.set()
                raise TimeoutError("private data")
            return self.room(*args, **kwargs)

        self.replace(RL, _cf_request=fail)
        with patch.object(RR, "HEARTBEAT_S", 0.01):
            r.adopt(BATCH)
            self.assertTrue(beat.wait(2))
            with self.assertRaisesRegex(RL.LockError, "no longer held"):
                r.check()
            with self.assertRaises(RL.LockError):
                r.publish()
        self.assertNotIn("publish", self.room.ops)

    def test_invalid_and_expired_acknowledgements_fail_closed(self):
        for override in ({"fence": True}, {"fence": 2**53}, {"expiresAt": 1000}, {"swapped": "true"}):
            r = self.reserve()
            reply = dict(ok=True, swapped=True, serverTime=1000, expiresAt=181000, fence=1)
            with patch.object(RL, "_cf_request", return_value={**reply, **override}):
                with self.assertRaises(RL.LockError):
                    r.adopt(BATCH)
                with self.assertRaises(RL.LockError):
                    r.publish()

    def test_locked_leader_supersedes_preflight_without_waiting(self):
        preflight, leader = self.reserve(), self.reserve()
        preflight.received(ENTRY, [])
        preflight.claim(1)
        with self.assertRaises(RL.LockError):
            preflight.publish()
        self.room.lock = LOCK
        leader.adopt(BATCH)
        with self.assertRaises(RL.LockError):
            preflight.finish("READY", "Preflight passed")
        leader.check()
        leader.close()
        self.assertEqual(self.room.until, 0)

    def test_adoption_and_replayed_publication_ack(self):
        a, b = self.reserve(), self.reserve()
        a.received(ENTRY, [])
        a.claim(1)
        a.finish("READY", "Preflight passed")
        self.assertEqual(self.room.until - self.room.now, 120000)
        self.room.lock = LOCK
        b.adopt(BATCH)
        self.room.drop = "publish"
        b.publish()
        with self.assertRaises(RL.LockError):
            b.publish()
        calls = [c for c in self.room.calls if c["op"] == "publish"]
        self.assertEqual(calls, [calls[0]] * 2)
        self.assertEqual(calls[0]["fence"], 2)
        self.assertEqual(calls[0]["submissionId"], hashlib.sha256(("a" * 40 + "|").encode()).hexdigest())
        b.close()
        self.assertTrue(self.room.publishing)
        self.room.now = self.room.until + 1
        with self.assertRaises(RL.LockError):
            self.reserve().adopt(BATCH)
        self.assertNotIn("release", self.room.ops)
        self.assertNotIn("complete", self.room.ops)


class Runner(Offline):
    def setUp(self):
        super().setUp()
        self.site, self.app = self.root / "isabi", self.root / "isabi-app"
        self.main = {"app": "1" * 40, "site": "2" * 40}
        self.version = "1.0.1"
        self.ran = []
        self.on_run = lambda key: 0
        self.lock = {"lockId": LOCK}
        self.entry = dict(ENTRY)

        def remote(args, repo, **kw):
            self.assertEqual(args[0], "ls-remote")
            sha = self.main["app" if repo == self.app else "site"]
            return "\n".join(f"{sha if ref.endswith('/main') else ENTRY['app']['sha']}\t{ref}" for ref in args[2:])

        def execute(unit, log, env, cwd):
            self.assertEqual(env[RR.MODE], "off")
            self.assertNotIn(RR.FLEET, env)
            self.ran.append(unit["key"])
            if unit["key"] == "deploy" and os.environ[RR.MODE] == "enforce":
                self.assertTrue(self.room.publishing)
                self.assertTrue(RB._local_json(self.site, RB.LEAD_FILE)["deployStarted"])
            return self.on_run(unit["key"])

        def update(cwd, eid, fields, *, only_if, **kw):
            self.assertEqual(eid, self.entry["id"])
            if only_if(self.entry):
                self.entry.update(fields)
                return self.entry

        def units(*args, **kw):
            return [dict(key=k, step=k.split(":")[0], label="private path") for k in
                    ("static:fast", "main:desktop", "sync", "deploy", "push:app", "push:site", "done")]

        self.replace(RL, git_dir=lambda cwd: self.root, _fetch_main=Mock(), minutes_left=lambda _: 55,
                     _in=lambda repo, sha, ref: sha in self.main.values(), held_by_me=lambda *a: True,
                     read_remote_lock=lambda _: ("token", self.lock))
        self.replace(RB, app_root=lambda _: self.app, _out=remote, _run=Mock(), _remote_branch=lambda *a: ENTRY["app"]["sha"],
                     _head=lambda p: self.main["app" if p.name == "isabi-app" else "site"], _main_shas=lambda *a: self.main.copy(),
                     _blob=lambda *a: b"const SHELL_CACHE = 'isabi-mfg-v1.0.0';",
                     _entry_change=lambda *a: {"kind": "fix", "from": "declared", "commit": "", "unknown": []},
                     _check_change_kind=Mock(), _validate_join_gates=lambda *a, **kw: [], batch_version=lambda *a, **kw: self.version,
                     read_line=lambda _: [self.entry], read_state=lambda _: ("", {}, [self.entry]), _set_fields=update,
                     _can_wsl_merge=lambda *a: False, _merge_entry=lambda *a, **kw: (True, "", ["app"], False),
                     _bump=Mock(), _ensure_min_sync_shell_window=Mock(), _compute_batch_scope=lambda *a, **kw: {"tier": "full"},
                     _lead_units=units, _browser_free_unit=lambda *a: None, _trees_key=lambda *a: (self.main["site"], self.main.copy()),
                     _acquire_host_preflight_slot=lambda *a, **kw: contextlib.nullcontext(), _wait_for_leader_sync_clear=Mock(),
                     _hold_leader_sync_mark=lambda *a, **kw: contextlib.nullcontext(), _lead_exec=execute,
                     _catch_up=lambda *a, **kw: ("level", "", {}), _synced_shell=lambda *a: (True, ""), done=Mock(),
                     _PREFLIGHT_CLAIM_SETTLE_S=0)
        self.replace(RB.RS, tiers_mode=lambda: "off")
        self.ticket = RB._ticket_path(ENTRY)

    def preflight(self):
        return RB.preflight(self.site, holder="test", app_branch="change", full=True, quiet=True)[0]

    def lead(self):
        self.room.lock = LOCK
        RB._write_local_json(self.site, RB.BATCH_FILE, BATCH)
        return RB.lead(self.site, holder="test", quiet=True)[0]

    def test_tools_lane_bypasses_reservation(self):
        self.replace(RB, _tools_lane=Mock(return_value=("PASSED", "")))
        del os.environ[RR.FLEET]
        RB.preflight(self.site, holder="test", app_branch="change", tools_lane=True)
        self.assertFalse(self.room.calls)
        self.assertFalse(self.ticket.exists())

    def test_owner_priority_can_test_beside_a_lease_but_cannot_publish(self):
        ordinary = self.reserve()
        ordinary.received(dict(site=dict(sha="b" * 40)), [])
        ordinary.claim(1)
        old = self.room.owner, self.room.fence
        slot = Mock(return_value=contextlib.nullcontext())
        self.replace(RB, _acquire_host_preflight_slot=slot)
        self.entry["priority"] = {"at": "2026-12-17T00:00:00Z"}
        self.assertEqual(self.preflight(), "PASSED")
        self.assertTrue(slot.call_args.kwargs["priority"])
        self.assertEqual(self.ran, ["static:fast", "main:desktop", "sync"])
        self.assertEqual(old, (self.room.owner, self.room.fence))
        self.assertEqual(self.room.ops.count("claim"), 1)
        self.assertNotIn("publish", self.room.ops)
        ordinary.check()
        self.assertEqual(self.lead(), "SHIPPED")
        self.assertEqual(self.room.ops.count("adopt"), 1)
        self.assertEqual(self.room.ops.count("publish"), 1)
        with self.assertRaises(RL.LockError):
            ordinary.check()

    def test_priority_rebuilds_on_change_and_fails_closed_on_leader_refusal(self):
        def move(key):
            if key == "main:desktop":
                self.main["site"] = "4" * 40
            return 0
        self.on_run = move
        result = RB.preflight(self.site, holder="test", app_branch="change", full=True, quiet=True, priority=True)
        self.assertEqual(result[0], "PASSED")
        self.assertEqual(self.ran.count("main:desktop"), 2)
        self.assertEqual(RB._read_json_file(self.ticket)["main"], self.main)
        self.room.reject = "adopt"
        with self.assertRaises(RL.LockError):
            self.lead()
        self.assertNotIn("deploy", self.ran)

    def test_unrelated_mark_cannot_grant_priority(self):
        self.entry.update(priority={"at": "now"}, app={"sha": "b" * 40})
        self.assertEqual(self.preflight(), "PASSED")
        self.assertIn("claim", self.room.ops)
        self.assertIn("ready", self.room.ops)

    def test_shadow_offline_does_not_change_checks_or_ticket(self):
        os.environ[RR.MODE] = "shadow"
        self.replace(RL, _cf_request=Mock(side_effect=TimeoutError))
        self.assertEqual(self.preflight(), "PASSED")
        self.assertEqual(self.ran, ["static:fast", "main:desktop", "sync"])
        self.assertEqual(RB._read_json_file(self.ticket)["units"], self.ran)
        self.assertEqual(self.lead(), "SHIPPED")
        RB.done.assert_called_once()

    def test_rebuild_when_main_changes_mid_stage(self):
        def move(key):
            if key == "main:desktop":
                self.main["site"] = "3" * 40
                self.version = "1.0.2"
            return 0

        self.on_run = move
        self.assertEqual(self.preflight(), "PASSED")
        self.assertEqual(self.ran, ["static:fast", "main:desktop", "static:fast", "main:desktop", "sync"])
        self.assertEqual(RB._read_json_file(self.ticket)["main"], self.main)
        self.assertIn("REBUILDING", self.room.phases)
        self.assertEqual(self.room.ops.count("claim"), 1)
        self.assertEqual(self.room.calls[-1]["event"]["candidateVersion"], "1.0.2")

    def test_recheck_refreshes_version_after_wait_and_keeps_entry(self):
        @contextlib.contextmanager
        def slot(*args, **kw):
            self.assertIn("claim", self.room.ops)
            self.assertEqual(self.ran, ["static:fast"])
            self.version = "1.0.2"
            yield

        self.replace(RB, _acquire_host_preflight_slot=slot)
        self.entry["ticket"] = {"at": "2024-01-01T00:00:00Z"}
        result = RB.ticket_entry(self.site, ENTRY["id"], recheck=True, quiet=True)
        self.assertEqual(result[0], "PASSED", result)
        self.assertEqual(self.entry["ticket"]["level"], "full")
        self.assertEqual(self.entry["state"], "waiting")
        self.assertIsNone(self.entry["ticketRun"])
        self.assertEqual(self.ran, ["static:fast", "static:fast", "main:desktop", "sync"])
        self.assertEqual(self.room.calls[-1]["event"]["entryIds"], [ENTRY["id"]])
        self.assertEqual(self.room.ops[-1], "ready")

    def test_displaced_preflight_rejoins_with_new_owner_on_new_main(self):
        def move(key):
            if key == "main:desktop" and self.ran.count(key) == 1:
                self.main["site"] = "4" * 40
                self.room.fence += 1
                self.room.until = 0
            return 0

        self.on_run = move
        self.assertEqual(self.preflight(), "PASSED")
        self.assertEqual(self.ran, ["static:fast", "main:desktop", "static:fast", "main:desktop", "sync"])
        self.assertEqual(RB._read_json_file(self.ticket)["main"], self.main)
        self.assertEqual(len({r["ownerId"] for r in self.room.calls if r["op"] == "claim"}), 2)
        self.assertEqual(self.room.ops.count("ready"), 1)

    def test_late_result_does_not_create_pass_ticket_or_void(self):
        os.environ[RB.PASSES_ENV] = "on"
        self.replace(RB, _void_entry_tickets=Mock())

        def supersede(key):
            if key == "main:desktop":
                self.room.fence += 1
            return 0

        self.on_run = supersede
        with self.assertRaises(RL.LockError):
            self.preflight()
        self.assertNotIn("main:desktop", RB._load_passes(self.main["site"]))
        self.assertFalse(self.ticket.exists())
        self.assertNotIn("sync", self.ran)
        RB._void_entry_tickets.assert_not_called()

    def test_failure_and_interrupt_release(self):
        self.on_run = lambda key: int(key == "sync")
        self.assertEqual(self.preflight(), "FAILED")
        self.assertEqual(self.room.ops[-1], "release")
        self.assertEqual(self.room.phases[-1], "INTERVENTION")
        self.on_run = Mock(side_effect=[0, KeyboardInterrupt()])
        with self.assertRaises(KeyboardInterrupt):
            self.preflight()
        self.assertEqual(self.room.ops.count("release"), 2)
        self.assertFalse(self.ticket.exists())

    def test_paired_suites_losing_ownership_keep_neither_pass(self):
        def pair(units, *args, validate, **kw):
            validate()
            self.room.fence += 1
            return [dict(unit=u, rc=0, secs=1, tries=1) for u in units], 1

        os.environ[RB.PASSES_ENV] = "on"
        self.replace(RB, _lead_units=lambda *a, **kw: [dict(step="main", key="main:" + k, label=k)
                                                       for k in ("desktop", "mobile")],
                     _parallel_main_lanes=lambda **kw: 2, _run_main_pair_lanes=pair, _keep_pass=Mock())
        with self.assertRaises(RL.LockError):
            self.preflight()
        RB._keep_pass.assert_not_called()
        self.assertFalse(self.ticket.exists())

    def test_rejected_ready_does_not_leave_a_ticket(self):
        self.room.reject = "ready"
        with self.assertRaises(RL.LockError):
            self.preflight()
        self.assertFalse(self.ticket.exists())

    def test_publication_after_lock_and_before_verified_completion(self):
        self.assertEqual(self.preflight(), "PASSED")
        self.room.drop = "publish"
        self.assertEqual(self.lead(), "SHIPPED")
        RB.done.assert_called_once()
        self.assertEqual(self.room.ops[-1], "complete")
        self.assertEqual(self.room.phases[-1], "VERIFIED")
        self.assertEqual(self.ran.count("deploy"), 1)
        self.assertEqual(self.room.ops.count("publish"), 2)
        self.assertNotIn("ownerId", self.ticket.read_text())

    def test_adoption_does_not_replace_the_lock(self):
        self.replace(RL, held_by_me=lambda *a: False)
        with self.assertRaises(RL.LockError):
            self.lead()
        self.assertFalse(self.room.calls)
        self.assertFalse(self.ran)

    def test_rejected_publish_prevents_launch(self):
        self.room.reject = "publish"
        with self.assertRaises(RL.LockError):
            self.lead()
        self.assertNotIn("deploy", self.ran)
        self.assertNotIn("deployStarted", RB._local_json(self.site, RB.LEAD_FILE))

    def test_manual_push_alone_is_not_live_parity_evidence(self):
        os.environ[RR.MODE] = "shadow"
        RB._write_local_json(self.site, RB.BATCH_FILE, BATCH)
        self.assertEqual(RB.lead(self.site, holder="test", quiet=True, from_step="push")[0], "SHIPPED")
        RR._flush()
        self.assertNotIn("VERIFIED", self.room.phases)
        self.assertEqual(self.room.phases[-1], "RECONCILING")

    def test_failed_verification_never_completes_or_republishes(self):
        RB.done.side_effect = RB.BatchError("private error")
        with self.assertRaises(RL.LockError):
            self.lead()
        with self.assertRaises(RL.LockError):
            self.lead()
        self.assertEqual(self.ran.count("deploy"), 1)
        self.assertEqual(self.room.phases[-1], "RECONCILING")
        self.assertNotIn("VERIFIED", self.room.phases)
        self.assertNotIn("release", self.room.ops)
        self.assertTrue(self.room.publishing)


class StepProgress(unittest.TestCase):
    def test_parallel_output_before_log_flush_and_heartbeat(self):
        with tempfile.TemporaryDirectory() as td, patch.object(RR, "_observe") as send:
            log, out = Path(td) / "sync.log", Path(td) / "passes.json"
            log.write_text("KEPT: release gate isabi/build/a.py passed earlier\n")
            passed = {"at": "2026-12-18T00:00:00Z", "secs": 17}
            out.write_text(json.dumps({"v": 1, "gates": {"isabi/build/a.py": passed,
                "isabi-app/build/b.py": passed, "untrusted": passed, "isabi/build/c.py": {}}}))
            r = RR.Reservation("shadow")
            stamp = out.stat().st_mtime_ns
            self.assertEqual(r.report_checks(log, 1, output=str(out), since_ns=stamp+1), 1)
            send.assert_not_called()
            self.assertEqual(r.report_checks(log, 1, output=str(out), since_ns=stamp), 2)
            out.write_text("broken")
            self.assertEqual(r.report_checks(log, 2, output=str(out), since_ns=stamp, alive=True), 2)
            self.assertEqual(send.call_count, 2)
            event = send.call_args.args[0]["event"]
            self.assertEqual(event["passed"], 2)
            self.assertEqual(event["stage"], "Checks still running")
            self.assertNotIn("b.py", str(send.call_args))

    def test_distinct_results_only(self):
        with tempfile.TemporaryDirectory() as td, patch.object(RR, "_observe") as send:
            log = Path(td) / "sync.log"
            r = RR.Reservation("shadow")
            self.assertEqual(r.report_checks(log, 0), 0)
            log.write_text("OK: release gate isabi/build/verify_a.py (0.1s): secret text\n"
                           "KEPT: release gate isabi/build/verify_a.py passed earlier\n"
                           "KEPT: release gate isabi-app/build/verify_b.mjs passed earlier\n"
                           "ERROR: release gate isabi/build/verify_c.py failed\n")
            self.assertEqual(r.report_checks(log, 0), 2)
            self.assertEqual(r.report_checks(log, 2), 2)
            send.assert_called_once()
            self.assertEqual(send.call_args.args[0]["event"]["passed"], 2)
            self.assertNotIn("verify_a", str(send.call_args))
            self.assertNotIn("secret text", str(send.call_args))


if __name__ == "__main__":
    unittest.main(verbosity=2)
