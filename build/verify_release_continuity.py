"""Offline tests with the real shipment claim, receipt and join, and an in-memory release line."""
import contextlib
import io
import json
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import verify_release_batch as v
import release_continuity as c

THREAD = "abcd1234-2222-4444-aaaa-012345678901"
REVIEWER = "aaaa1234-2222-4444-bbbb-012345678901"
PROOF = "THEO-REVIEW-V1 " + "d" * 64
COMMAND = dict(holder="a", summary="fixture", app_branch="wt/a", site_branch="", change="fix",
               gates=[], solo=True, log_note="", priority=False, urgent=False, windowed=False)


@contextlib.contextmanager
def fixture():
    with v._request_line() as q:
        os.environ.pop(v.RB.SHIP_REQUEST_DIR_ENV)
        home = q.root / ".theo"
        home.mkdir()
        (home / "release-continuity-mode").write_text("on")
        q.packet = dict(parent=THREAD, reviewer=REVIEWER, generation=1, task="synthetic", requirements="fixture",
                        contributors=[], contributorModels=[], previousReviewers=[],
                        targets=[dict(project="isabi-app", base=q.main()["app"], revision=q.head["wt/a"], build="fixture",
                                      isabiRelease=dict(rule=16, authorization="fixture", checks=["offline"],
                                                        report="conversation://" + REVIEWER, main=q.main(),
                                                        expiresAt=c.ms() + 86400000,
                                                        commandDigest=c.command_digest(COMMAND)))])

        def packet_path():
            # The cross-repository replay gives each Python invocation the same disposable home.
            path = c.HOME / "fixture-packet.json"
            if not path.exists():
                c.write(path, q.packet)
            return str(path)

        def check(path, parent, action, *args):
            if action == "prepare":
                return PROOF
            assert action == "check" and parent == THREAD
            return f"Independent review verified for {args[0]} {PROOF[-12:]}"

        q.check = Mock(side_effect=check)
        q.heads = dict(q.main(), app=q.head["wt/a"])
        with patch.object(Path, "home", return_value=q.root), patch.multiple(
                c, ROOT=q.site, HOME=home, STORE=home / "isabi-ship-requests", packet_path=packet_path,
                review_command=q.check, workspace_heads=lambda: q.heads):
            yield q


def heartbeat(request, **overrides):
    d = c.directory(request)
    owner = dict(token=request, threadId=THREAD, state="checking", worker=dict(pid=42, startedAt=c.ms()),
                 binding=c.host_binding(c.read(d / "supervise.json")), observedAt=c.ms(), nextAt=c.ms() + 60000)
    c.write(d / "supervisor.json", dict(owner, **overrides))


def admitted():
    token = c.submit(THREAD, COMMAND)
    heartbeat(token)
    return token


@contextlib.contextmanager
def joined():
    """Run the real host handoff. Simulate only the repositories, lock and external release steps."""
    with fixture() as q:
        q.token_id = admitted()
        v.quiet(c.run, q.token_id)
        q.only()["batch"] = dict(lockId="driver")
        q.batch = dict(lockId="driver", holder="driver", shell="19.8.0", base=q.main(), entries=q.line())
        q.assembled = q.trees(q.only())
        q.remote_heads = q.main()
        q.dirty, q.outside = "", ""
        q.actions = []
        q.after = lambda key: None
        units = [dict(key=k, step=k.split(":")[0], label=k) for k in
                 ("commit", "deploy", "push:app", "push:site", "done")]

        def commit(*args):
            q.heads["site"] = "b" * 40
            q.actions.append("commit")
            q.after("commit")
            return True, "fixture"

        def execute(unit, log, env, cwd):
            assert c.rb.RL.TOOLS_DEPLOY_ENV not in env
            key = unit["key"]
            q.actions.append(key)
            if key.startswith("push:"):
                kind = key.split(":")[1]
                q.remote_heads[kind] = q.heads[kind]
            q.after(key)
            return 0

        def lead(start=""):
            return v.quiet(c.rb._lead, q.site, holder="driver", version="", max_changes=None, from_step=start,
                           retries=0, quiet=True, result={})

        def git(argv, repo):
            if argv[0] == "status":
                return q.dirty
            if argv[0] == "rev-list":
                return q.heads["site"] + " " + q.batch["reviewedHeads"]["site"]
            if argv[0] == "diff":
                return q.outside
            return q.remote(argv, repo)

        q.lead = lead
        with patch.multiple(c.rb.RL, last_deploy=lambda lock: None, minutes_left=lambda lock: 60), patch.multiple(
                c.rb, _main_shas=lambda *args: q.remote_heads,
                _head=lambda repo: q.heads["app" if repo == q.app else "site"],
                _out=git,
                _leading=lambda cwd: (q.batch, dict(lockId="driver")), _lead_units=Mock(return_value=units),
                _compute_tier_plan=Mock(return_value=None), _synced_shell=Mock(return_value=(True, "")),
                _lead_commit=commit, _lead_exec=execute, done=lambda *a, **kw: q.actions.append("done"),
                _catch_up=Mock(side_effect=AssertionError("cannot merge another main")),
                _lead_env=lambda holder: {c.rb.RL.TOOLS_DEPLOY_ENV: "1"}):
            c.rb._check_supervised_batch(q.site, q.app, q.batch, capture=True)
            c.rb._write_local_json(q.site, c.rb.BATCH_FILE, q.batch)
            yield q


class Continuity(unittest.TestCase):
    def test_cli(self):
        flags = ["--holder", "a", "--summary", "fixture", "--app-branch", "wt/a", "--change", "fix"]
        with fixture() as q, patch.dict(os.environ, {"CODEX_THREAD_ID": THREAD}), \
                patch.object(c.rb, "ISABI_ROOT", q.site), patch.object(c.rb.RL, "ensure_push_guard"), \
                patch.object(c.rb, "_own_batch", side_effect=AssertionError("cannot take a lock")):
            out = io.StringIO()
            with patch.object(sys, "argv", ["release_continuity.py", "digest", *flags]), contextlib.redirect_stdout(out):
                c.main()
            self.assertEqual(out.getvalue().strip(), c.command_digest(COMMAND))
            self.assertFalse(c.STORE.exists())
            args = ["ship", "--preflight-first", *flags]
            self.assertEqual(v.quiet(c.rb.main, args), 4)
            token = q.token()
            self.assertEqual(c.submit(THREAD, COMMAND), token)
            self.assertEqual(len(list(c.STORE.glob("*/supervise.json"))), 1)
            self.assertFalse(c.status(token)["pickupConfirmed"])
            self.assertEqual(v.quiet(c.rb.main, args + ["--force"]), 2)
            self.assertEqual(v.quiet(c.rb.main, args + ["--max", "1"]), 2)
            (c.HOME / "release-continuity-mode").write_text("off")
            self.assertEqual(v.quiet(c.rb.main, args), 2)
            q.pf.assert_not_called()
            self.assertFalse(q.rows)

    def test_owner_evidence(self):
        with fixture() as q:
            mode = c.HOME / "release-continuity-mode"
            mode.unlink()
            with self.assertRaises(c.rb.BatchError):
                c.submit(THREAD, COMMAND)
            token = c.submit(THREAD, COMMAND, pilot=True)
            heartbeat(token)
            self.assertEqual(c.status(token)["supervisor"]["state"], "observe")
            self.assertFalse(c.status(token)["pickupConfirmed"])
            mode.write_text("pilot " + token)
            for bad in (dict(token="wrong"), dict(threadId=REVIEWER), dict(binding="x"), dict(observedAt=c.ms()+1),
                        dict(launching=True), dict(state="blocked"), dict(state="waiting", reason="Observation only."),
                        dict(worker=None), dict(worker=dict(pid=1, startedAt=c.ms())), dict(nextAt=0), dict(state="queued"),
                        dict(state="waiting", reason="Release room unavailable. Waiting for fresh evidence."),
                        dict(unconfirmedWatch=dict(obs=1)), dict(state="retry")):
                heartbeat(token, **bad)
                self.assertFalse(c.status(token)["pickupConfirmed"], bad)
            heartbeat(token, reason="private arguments")
            self.assertTrue(c.status(token)["pickupConfirmed"])
            self.assertNotIn("private", json.dumps(c.status(token)))
            q.at(121)
            self.assertFalse(c.status(token)["pickupConfirmed"])
            with self.assertRaises(c.rb.BatchError):
                c.run(token)
            q.pf.assert_not_called()

    def test_delayed_launch(self):
        with fixture() as q:
            token = admitted()
            previous = c.ms()
            v._later(q, 600)
            heartbeat(token, state="waiting", worker=None, launching=True, observedAt=previous, launchedAt=c.ms())
            self.assertFalse(c.status(token)["pickupConfirmed"])
            q.pf.side_effect = v._passes_now(q)
            c.run(token)
            self.assertEqual(q.only()["request"]["token"], token)

    def test_no_weaker_resume(self):
        with fixture() as q:
            token = admitted()
            (c.directory(token) / "supervise.json").unlink()
            self.assertEqual(q.req(request=token, change="fix"), "REFUSED")
            self.assertFalse(q.rows)
            q.pf.assert_not_called()

    def test_pair_and_site(self):
        for paired in (False, True):
            with self.subTest(paired=paired), fixture() as q:
                cmd = dict(COMMAND, site_branch="wt/site", app_branch="wt/a" if paired else "")
                q.heads["site"] = q.head["wt/site"] = "c" * 40
                if not paired:
                    q.heads["app"] = q.main()["app"]
                target = q.packet["targets"][0]
                site = dict(project="isabi", revision=q.head["wt/site"], base=q.main()["site"], build="site")
                if paired:
                    q.packet["targets"].append(site)
                else:
                    target.update(site)
                target["isabiRelease"]["commandDigest"] = c.command_digest(cmd)
                token = c.submit(THREAD, cmd)
                heartbeat(token)

                def passed(*args, **kwargs):
                    receipt = c.read(c.directory(token) / "receipt.json")
                    parts = receipt["parts"]
                    c.write(c.rb._ticket_path(parts), dict(v=c.rb.STORE_V, main=q.main(), gates=[], level="full", key="e"*40,
                            shipRequest=kwargs["_request_token"], startedAt=receipt["preflightStartAt"],
                            at=os.environ[v.NOW], **{k: part["sha"] for k, part in parts.items()}))
                    return "PASSED", "fixture"

                q.pf.side_effect = passed
                c.run(token)
                self.assertEqual(q.only()["site"]["sha"], site["revision"])
                self.assertEqual("app" in q.only(), paired)
                checked = [call.args[3] for call in q.check.call_args_list if call.args[2] == "check"]
                self.assertEqual(checked, [t["project"] for t in q.packet["targets"]] * 3)

    def test_review_required(self):
        for cause in ("parent", "reviewer", "branch", "base", "command", "auth", "checks", "report", "expiry",
                      "long", "moved", "checkout", "checker", "private", "session"):
            with self.subTest(cause=cause), fixture() as q:
                target = q.packet["targets"][0]
                scope = target["isabiRelease"]
                if cause == "parent":
                    q.packet["parent"] = REVIEWER
                if cause == "reviewer":
                    q.packet["reviewer"] = THREAD
                if cause == "branch":
                    target["revision"] = "b" * 40
                if cause == "base":
                    target["base"] = "b" * 40
                if cause == "command":
                    scope["commandDigest"] = c.command_digest(dict(COMMAND, gates=["other"]))
                if cause == "auth":
                    del scope["authorization"]
                if cause == "checks":
                    scope["checks"] = []
                if cause == "report":
                    scope["report"] = "GATE: PASS"
                if cause == "expiry":
                    scope["expiresAt"] = c.ms()
                if cause == "long":
                    scope["expiresAt"] += 1
                if cause == "moved":
                    q.base += 1
                if cause == "checkout":
                    q.heads["app"] = "b" * 40
                if cause == "checker":
                    q.check.side_effect = [PROOF, "GATE: PASS"]
                if cause == "private":
                    (c.HOME / ".git").mkdir()
                if cause == "session":
                    os.environ["THEO_SESSION_ID"] = REVIEWER
                with self.assertRaises(c.rb.BatchError):
                    c.submit(THREAD, COMMAND)
                self.assertFalse(c.STORE.exists())
                q.pf.assert_not_called()

    def test_review_before_join(self):
        for cause in ("missing", "generation", "checker", "other_main", "ticket", "expired", "last_main", "last_tip"):
            with self.subTest(cause=cause), fixture() as q:
                if cause == "expired":
                    q.packet["targets"][0]["isabiRelease"]["expiresAt"] = c.ms() + 60000
                token = admitted()
                original = c.rb._ticket_for_join

                def after_checks(*args, **kwargs):
                    result = q.passed(*args, **kwargs)
                    if cause == "missing":
                        Path(c.packet_path()).unlink()
                    if cause == "generation":
                        c.write(Path(c.packet_path()), dict(q.packet, generation=2))
                    if cause == "checker":
                        q.check.side_effect = c.rb.BatchError("independence lost")
                    if cause == "other_main":
                        q.base += 1
                    if cause == "ticket":
                        p = c.rb._ticket_path(dict(app=dict(sha=q.head["wt/a"])))
                        c.write(p, dict(c.read(p), main=q.main(1)))
                    if cause in ("last_main", "last_tip"):
                        def moved(*a, **kw):
                            ticket = original(*a, **kw)
                            if cause == "last_main":
                                q.base += 1
                            else:
                                q.head["wt/a"] = "e" * 40
                            return ticket

                        ticket_reader.side_effect = moved
                    return result

                q.pf.side_effect = after_checks
                with patch.object(c.rb, "_ticket_for_join", wraps=c.rb._ticket_for_join) as ticket_reader:
                    with self.assertRaises(c.rb.BatchError):
                        c.run(token)
                self.assertFalse(q.rows)
                self.assertNotIn("entryId", c.read(c.directory(token) / "receipt.json"))
                self.assertEqual(c.read(c.directory(token) / "runner.json")["state"], "blocked")

    def test_publication(self):
        with joined() as q:
            row = q.only()
            review = row["request"]["review"]
            self.assertEqual(review["parts"], {"app": row["app"]})
            self.assertEqual(review["main"], q.main())
            self.assertTrue(row["solo"])
            for secret in (PROOF, THREAD, REVIEWER, "fixture-packet"):
                self.assertNotIn(secret, json.dumps(row))
            self.assertEqual(q.step(), "lead")
            q.spawn.assert_not_called()
            with self.assertRaises(c.rb.BatchError):
                c.rb.ticket_entry(q.site, row["id"], recheck=True)
            heartbeat(q.token_id, state="queued", entryId="another")
            self.assertFalse(c.status(q.token_id)["pickupConfirmed"])
            heartbeat(q.token_id, state="queued", entryId=row["id"])
            self.assertTrue(c.status(q.token_id)["pickupConfirmed"])
            q.lead()
            self.assertEqual(q.actions, ["commit", "deploy", "push:app", "push:site", "done"])

    def test_ordinary_queue_is_independent(self):
        with joined() as q:
            row = q.only()
            del row["batch"]
            other = q.add("d")
            sibling = q.add("e")
            q.rows[sibling]["app"]["sha"] = row["app"]["sha"]
            picked = c.rb._hold_pick(q.site, q.app, q.line())
            self.assertEqual([e["id"] for e in picked], [other])
            del q.rows[sibling]
            q.at(86400)
            self.assertEqual([e["id"] for e in c.rb._hold_pick(q.site, q.app, q.line())], [other])
            self.assertFalse(c.rb._supervised(q.rows[other]))

    def test_publication_refused(self):
        for cause in ("mixed", "base", "moved", "parts", "trees", "gates", "ticket", "missing", "manual",
                      "expired", "hold", "packet", "cancel", "off", "uncertain", "solo", "host", "duplicate"):
            with self.subTest(cause=cause), joined() as q:
                row = q.only()
                d = c.directory(q.token_id)
                if cause == "mixed":
                    q.batch["entries"].append(dict(row, id="second"))
                elif cause == "base":
                    q.batch["base"] = q.main(1)
                elif cause == "moved":
                    q.remote_heads = q.main(1)
                    self.assertFalse(c.rb._hold_pick(q.site, q.app, q.line()))
                elif cause == "parts":
                    row["app"]["sha"] = "c" * 40
                elif cause == "trees":
                    q.assembled = ("f" * 40, {})
                elif cause == "gates":
                    row["gates"] = ["different"]
                elif cause == "ticket":
                    row["ticket"]["key"] = "f" * 40
                elif cause == "missing":
                    del row["request"]["review"]
                    self.assertFalse(c.rb._has_ticket(row))
                elif cause == "expired":
                    q.at(86400)
                elif cause == "hold":
                    row["hold"] = dict(until="2099-01-01T00:00:00Z")
                elif cause == "packet":
                    Path(c.packet_path()).unlink()
                elif cause == "cancel":
                    c.write(d / "cancel.json", dict(token=q.token_id))
                elif cause == "off":
                    (c.HOME / "release-continuity-mode").write_text("off")
                elif cause == "duplicate":
                    q.rows["second"] = dict(row, id="second")
                elif cause == "uncertain":
                    c.rb._write_local_json(q.site, c.rb.LEAD_FILE, dict(lockId="driver", deployStarted="unknown"))
                elif cause == "solo":
                    row["solo"] = False
                elif cause == "host":
                    row["request"]["review"]["host"] = "elsewhere"
                if cause not in ("mixed", "duplicate"):
                    q.batch["entries"] = q.line()  # even an assembly which adopts a changed queue row must stop
                with self.assertRaises(c.rb.BatchError):
                    q.lead("push" if cause == "manual" else "")
                self.assertEqual(q.actions, [])

    def test_late_publication_refused(self):
        for point, expected in (("commit", ["commit"]), ("deploy", ["commit", "deploy"]),
                                ("push:app", ["commit", "deploy", "push:app"])):
            for cause in ("main", "expired", "heads", "dirty", "outside"):
                with self.subTest(point=point, cause=cause), joined() as q:
                    def after(key):
                        if key != point:
                            return
                        if cause == "expired":
                            q.at(86400)
                        elif cause == "main":
                            q.remote_heads["site"] = "f" * 40
                        elif cause == "heads":
                            q.heads["app"] = "c" * 40
                        elif cause == "outside":
                            q.outside = "functions/unreviewed.js"
                        else:
                            q.dirty = "?? extra"

                    q.after = after
                    with self.assertRaises(c.rb.BatchError):
                        q.lead()
                    self.assertEqual(q.actions, expected)

    def test_missing_pickup(self):
        with fixture() as q:
            token = c.submit(THREAD, COMMAND)
            d = c.directory(token)
            self.assertFalse((d / "supervisor.json").exists())
            with self.assertRaisesRegex(c.rb.BatchError, "ownership lost"):
                c.run(token)
            self.assertEqual(c.read(d / "runner.json")["state"], "blocked")
            self.assertEqual(c.read(d / "receipt.json")["stage"], "AUTHORIZED")
            q.pf.assert_not_called()
            self.assertFalse(q.rows)

    def test_gate_deadline(self):
        with fixture() as q, v._offline_gate(q):
            token = admitted()
            d = c.directory(token)
            c.run(token)
            rc = c.read(d / "receipt.json")
            self.assertEqual(rc["ended"]["state"], "FAILED")
            self.assertEqual(c.read(d / "runner.json")["state"], "blocked")
            with self.assertRaises(c.rb.BatchError):
                c.run(token)
            q.pf.assert_called_once()
            self.assertFalse(q.rows)
            print(f"supervised: {rc['preflightEndAt']} gate timeout blocked, no retry or join")

    def test_interrupted_check(self):
        with fixture() as q:
            token = admitted()
            d = c.directory(token)
            with v._offline_gate(q, interrupt=True), self.assertRaises(KeyboardInterrupt):
                c.run(token)
            rc = c.read(d / "receipt.json")
            self.assertEqual(rc["stage"], "PREFLIGHT")
            self.assertNotIn("preflightEndAt", rc)
            self.assertFalse((d / "runner.json").exists())
            self.assertEqual(c.read(d / "supervise.json")["threadId"], THREAD)
            self.assertFalse(q.rows)
            # Simulate the host invoking the same request after one minute. The Hub owns the retry schedule.
            v._later(q, 60)
            heartbeat(token)
            q.pf.side_effect = v._passes_now(q)
            c.run(token)
            joined = c.read(d / "receipt.json")
            self.assertEqual(joined["stage"], "JOINED")
            self.assertEqual(joined["entryId"], q.only()["id"])
            self.assertEqual(q.only()["request"]["token"], token)
            self.assertEqual(c.read(d / "runner.json")["state"], "joined")
            self.assertEqual(q.pf.call_count, 2)
            c.rb.wait.assert_not_called()
            print(f"supervised: {rc['preflightStartAt']} interrupted check, {joined['preflightStartAt']} retry, "
                  f"{joined['joinedAt']} one join on the original token")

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
            create = c.rb._create_entry

            def lost_ack(*args):
                create(*args)
                raise KeyboardInterrupt()

            with patch.object(c.rb, "_create_entry", lost_ack), self.assertRaises(KeyboardInterrupt):
                c.run(token)
            receipt = c.read(c.directory(token) / "receipt.json")
            self.assertEqual(receipt["stage"], "JOINING")
            self.assertEqual(receipt["publication"], q.only()["request"]["review"])
            c.check_publication(q.only())
            with self.assertRaises(c.rb.BatchError):
                c.run(token)
            self.assertEqual(len(q.rows), 1)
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
