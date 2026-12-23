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

        def acknowledge_launch(seconds):
            # The Hub replay invokes Python synchronously inside its fake launch callback. Simulate the
            # acknowledgement which a real asynchronous launcher writes while its child is checking.
            assert c.HOME != home and c.HOME == Path.home() / ".theo"
            records = [p for p in c.STORE.glob("*/supervisor.json") if c.read(p).get("launching")]
            assert len(records) == 1
            path = records[0]
            owner = c.read(path)
            owner.pop("launching")
            owner.pop("unconfirmedWatch", None)
            c.write(path, dict(owner, state="checking", worker=dict(pid=42, startedAt=c.ms()), observedAt=c.ms()))

        with patch.object(Path, "home", return_value=q.root), patch.multiple(
                c, ROOT=q.site, HOME=home, STORE=home / "isabi-ship-requests", packet_path=packet_path,
                review_command=q.check, workspace_heads=lambda: q.heads), patch.object(c.rb, "_sleep", acknowledge_launch):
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
        q.refuse = lambda key: False
        q.exit_code = lambda key: 0
        q.lock = dict(lockId="driver", deployed=[])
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
            if q.refuse(key):
                return 1
            if key == "deploy":
                q.lock["deployed"].append(dict(sha=q.heads["site"]))
            if key.startswith("push:"):
                kind = key.split(":")[1]
                q.remote_heads[kind] = q.heads[kind]
            q.after(key)
            return q.exit_code(key)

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
        with patch.multiple(c.rb.RL, minutes_left=lambda lock: 60), patch.multiple(
                c.rb, _main_shas=lambda *args: q.remote_heads,
                _head=lambda repo: q.heads["app" if repo == q.app else "site"],
                _out=git,
                _leading=lambda cwd: (q.batch, q.lock), _lead_units=Mock(return_value=units),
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
            with self.assertRaisesRegex(c.rb.BatchError, "--attended"):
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

            def acknowledge(seconds):
                self.assertFalse(q.rows)
                v._later(q, seconds)
                heartbeat(token)

            with patch.object(c.rb, "_sleep", side_effect=acknowledge) as wait:
                c.run(token, launcher_pid=42)
            wait.assert_called_once()
            self.assertEqual(q.only()["request"]["token"], token)

    def test_join_room_recovery(self):
        with fixture() as q:
            token = admitted()
            d = c.directory(token)
            worker = c.read(d / "supervisor.json")["worker"]

            def passed(*args, **kwargs):
                result = v._passes_now(q)(*args, **kwargs)
                heartbeat(token, state="waiting", worker=worker, unconfirmedWatch=dict(obs=1),
                          reason="Release room unavailable. Waiting for fresh evidence.")
                return result

            def restore(seconds):
                self.assertFalse(q.rows)
                self.assertEqual(c.read(d / "receipt.json")["stage"], "TICKET")
                v._later(q, seconds)
                if q.t >= 120:
                    heartbeat(token, worker=worker)

            q.pf.side_effect = passed
            with patch.multiple(c.rb, _mono=lambda: q.t, _sleep=restore):
                c.run(token, launcher_pid=42)
            self.assertEqual(q.t, 120)
            q.pf.assert_called_once()
            self.assertEqual(q.only()["request"]["token"], token)

    def test_wake_before_join(self):
        with fixture() as q:
            token = admitted()
            owner = c.read(c.directory(token) / "supervisor.json")

            def passed(*args, **kwargs):
                result = v._passes_now(q)(*args, **kwargs)
                v._later(q, 180)
                return result

            def restore(seconds):
                self.assertFalse(q.rows)
                v._later(q, seconds)
                if q.t >= 310:
                    heartbeat(token, worker=owner["worker"])

            q.pf.side_effect = passed
            with patch.multiple(c.rb, _mono=lambda: q.t, _sleep=restore):
                c.run(token, launcher_pid=42)
            q.pf.assert_called_once()
            self.assertEqual(q.only()["request"]["token"], token)

    def test_join_wait_stops(self):
        for cause in ("timeout", "blocked", "cancel", "off", "expired", "replaced", "stale", "wrong", "moved"):
            with self.subTest(cause=cause), fixture() as q:
                token = admitted()
                d = c.directory(token)
                worker = c.read(d / "supervisor.json")["worker"]

                def passed(*args, **kwargs):
                    result = v._passes_now(q)(*args, **kwargs)
                    heartbeat(token, state="waiting", worker=worker,
                              reason="Release room unreachable. Check host network and relay.")
                    return result

                def stop(seconds):
                    self.assertFalse(q.rows)
                    v._later(q, seconds)
                    if cause == "timeout":
                        self.assertLessEqual(q.t, 180)
                    elif cause == "blocked":
                        heartbeat(token, state="blocked")
                    elif cause == "cancel":
                        c.cancel(token)
                    elif cause == "off":
                        (c.HOME / "release-continuity-mode").write_text("off")
                    elif cause == "expired":
                        q.at(86400)
                    elif cause == "replaced":
                        heartbeat(token, worker=dict(worker, pid=43))
                    elif cause == "stale":
                        q.at(200)
                        heartbeat(token, worker=worker, observedAt=c.ms() - 121000)
                    elif cause == "wrong":
                        heartbeat(token, worker=worker, binding="other")
                    elif cause == "moved":
                        q.base += 1
                        heartbeat(token, worker=worker)

                q.pf.side_effect = passed
                with patch.multiple(c.rb, _mono=lambda: q.t, _sleep=stop), self.assertRaises(c.rb.BatchError):
                    c.run(token)
                self.assertEqual(q.t, 180 if cause in ("timeout", "stale") else 62)
                q.pf.assert_called_once()
                self.assertFalse(q.rows)
                self.assertNotIn("entryId", c.read(d / "receipt.json"))
                self.assertEqual(c.read(d / "runner.json")["state"], "blocked")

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

    def test_local_publication_hold(self):
        for cause, reason in (("site", "main_moved"), ("app", "main_moved"), ("off", "disabled"),
                              ("packet", "evidence"), ("expired", "evidence")):
            with self.subTest(cause=cause), joined() as q:
                row = q.only()
                del row["batch"]
                c.rb._write_local_json(q.site, c.rb.BATCH_FILE, None)
                ordinary = q.add("d")
                d = c.directory(q.token_id)
                hold = d / "publication-hold.json"
                mode = c.HOME / "release-continuity-mode"
                packet = Path(c.packet_path())
                if cause == "off":
                    mode.write_text("off")
                elif cause == "packet":
                    c.write(packet, dict(q.packet, generation=2))
                elif cause == "expired":
                    q.at(86400)
                else:
                    q.remote_heads[cause] = "f" * 40
                before = q.line()
                for fetch in (True, False):
                    picked = c.rb._hold_pick(q.site, q.app, q.line(), fetch=fetch)
                    self.assertEqual([e["id"] for e in picked], [ordinary])
                    self.assertFalse(hold.exists())
                # The driver hands the unrelated work to lead. No lock or queue mutation in this fixture.
                now = c.ms()
                with patch.object(c.rb, "_spawn_lead", return_value={"state": "SHIPPED", "entries": [ordinary]}):
                    state, _ = c.rb.drive(q.site, holder="driver", batches=1, quiet=True, exact_first=False)
                self.assertEqual(state, "DONE")
                self.assertEqual(q.line(), before)
                self.assertEqual(c.read(hold), dict(token=q.token_id, entryId=row["id"], reason=reason, at=now))
                saved = hold.stat().st_mtime_ns
                mode.write_text("on")
                c.write(packet, q.packet)
                q.remote_heads = q.main()
                q.at(120)
                heartbeat(q.token_id, state="queued", entryId=row["id"])
                picked = c.rb._hold_pick(q.site, q.app, q.line(), record_holds=True)
                self.assertEqual([e["id"] for e in picked], [ordinary])
                self.assertEqual(hold.stat().st_mtime_ns, saved)
                self.assertEqual(c.status(q.token_id)["supervisor"]["state"], "blocked")
                self.assertFalse(c.status(q.token_id)["pickupConfirmed"])
                with self.assertRaises(c.rb.BatchError):
                    c.check_publication(row)

    def test_take_hold_identity(self):
        for unknown in ("foreign", "entry", "token", "known"):
            with self.subTest(unknown=unknown), joined() as q:
                row = q.only()
                del row["batch"]
                c.rb._write_local_json(q.site, c.rb.BATCH_FILE, None)
                if unknown == "foreign":
                    row["request"]["review"]["host"] = "foreign"
                elif unknown == "entry":
                    row["id"] = "other"
                elif unknown == "token":
                    row["request"]["token"] = "../bad"
                q.remote_heads = q.main(1)
                self.assertFalse(c.rb.take(q.site, holder="driver", quiet=True)["entries"])
                c.rb.RL.acquire.assert_not_called()
                self.assertEqual((c.directory(q.token_id) / c.PUBLICATION_HOLD).exists(), unknown == "known")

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
            for cause in ("main", "heads", "dirty", "outside", "row", "packet"):
                with self.subTest(point=point, cause=cause), joined() as q:
                    def after(key):
                        if key != point:
                            return
                        if cause == "row":
                            q.only()["gates"] = ["different"]
                        elif cause == "packet":
                            Path(c.packet_path()).unlink()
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

    def test_rejected_then_resumed(self):
        for step in ("deploy", "push:app", "push:site"):
            with self.subTest(step=step), joined() as q:
                q.refuse = lambda k: k == step and q.actions.count(k) == 1
                self.assertEqual(q.lead()[0], "FAILED")
                q.lead()
                self.assertEqual(q.actions.count(step), 2)
                self.assertEqual(q.actions.count("deploy"), 2 if step == "deploy" else 1)
                self.assertEqual(q.actions[-1], "done")
                self.assertEqual(q.remote_heads, q.heads)
                self.assertFalse((c.directory(q.token_id) / c.PUBLICATION_HOLD).exists())

    def test_publication_failure_hold(self):
        for step in ("deploy", "push:app", "push:site"):
            with self.subTest(step=step), joined() as q:
                q.refuse = lambda k: k == step
                for _ in range(2):
                    self.assertEqual(q.lead()[0], "FAILED")
                with self.assertRaises(c.rb.BatchError):
                    q.lead()
                self.assertEqual(q.actions.count(step), 2)
                self.assertEqual(c.read(c.directory(q.token_id) / c.PUBLICATION_HOLD)["reason"],
                                 step.split(":")[0] + "_failed")
                self.assertFalse(c.status(q.token_id)["pickupConfirmed"])
                if step == "deploy":
                    self.assertNotIn("deployStarted", c.rb._local_json(q.site, c.rb.LEAD_FILE))
                    other = q.add("d")
                    self.assertEqual([e["id"] for e in c.rb._hold_pick(q.site, q.app, q.line())], [other])

    def test_claimed_failure_and_lost_push_ack(self):
        for step in ("deploy", "push:app", "push:site"):
            with self.subTest(step=step), joined() as q:
                q.exit_code = lambda k: int(k == step)
                q.lead()
                if step == "deploy":
                    self.assertEqual(c.read(c.directory(q.token_id) / c.PUBLICATION_HOLD)["reason"], "deploy_uncertain")
                    with self.assertRaises(c.rb.BatchError):
                        q.lead()
                else:
                    self.assertEqual(q.actions[-1], "done")
                    self.assertEqual(q.remote_heads, q.heads)
                self.assertEqual(q.actions.count(step), 1)

    def test_tree_hold_and_shared_ancestor(self):
        with joined() as q:
            q.assembled = "e" * 40
            with patch.object(c.rb, "_trees_key", return_value=(q.assembled, {})), self.assertRaises(c.rb.BatchError):
                q.lead()
            self.assertEqual(c.read(c.directory(q.token_id) / c.PUBLICATION_HOLD)["reason"], "trees")
            other = q.add("d")
            self.assertEqual([e["id"] for e in c.rb._hold_pick(q.site, q.app, q.line())], [other])
        with joined() as q:
            row = q.only()
            del row["batch"]
            other = q.add("d")
            ancestor = q.rows[other]["app"]["sha"]
            with patch.object(c.rb, "_unreleased", side_effect=lambda repo, sha, main: {ancestor, sha}):
                for when in (60, 86400):
                    q.at(when)
                    self.assertEqual([e["id"] for e in c.rb._hold_pick(q.site, q.app, q.line(), record_holds=True)], [other])
                    self.assertEqual(c.read(c.directory(q.token_id) / c.PUBLICATION_HOLD)["reason"], "shared")

    def test_driver_releases_predeploy_hold(self):
        for reason in ("deploy_failed", "disabled", "evidence", "main_moved", "trees"):
            for expired in (False, True):
                with self.subTest(reason=reason, expired=expired), joined() as q:
                    if reason == "deploy_failed":
                        q.refuse = lambda k: k == "deploy"
                        q.lead()
                        q.lead()
                    else:
                        c.publication_stopped(q.only(), reason)
                    other = q.add("d")
                    active = [True]
                    q.lock["expiresAt"] = "2026-12-18T18:00:00Z" if expired else "2099-01-01T00:00:00Z"

                    def release(*args, **kwargs):
                        active[0] = False

                    def lead(*args, **kwargs):
                        self.assertFalse(active[0])
                        picked = c.rb._hold_pick(q.site, q.app, q.line(), record_holds=True)
                        self.assertEqual([e["id"] for e in picked], [other])
                        return dict(state="SHIPPED", entries=[other])

                    with patch.multiple(c.rb.RL, held_by_me=lambda *a: True, release=Mock(side_effect=release),
                                        read_remote_lock=lambda cwd: ("sha", q.lock) if active[0] else ("", {})), patch.multiple(
                            c.rb, _unmark=Mock(), _reset_batch_worktrees=Mock(), _spawn_lead=Mock(side_effect=lead),
                            _recheck_gates_set_aside=Mock(), _main_red_note=Mock(return_value="")):
                        state, _ = c.rb.drive(q.site, holder="driver", batches=1, quiet=True, exact_first=False, auto_drop=True)
                        self.assertEqual(state, "DONE")
                        c.rb.RL.release.assert_called_once()
                        c.rb._spawn_lead.assert_called_once()
                        self.assertFalse(c.rb._local_json(q.site, c.rb.BATCH_FILE))

    def test_driver_preserves_possible_deployment(self):
        for cause in ("started", "deployed", "claim", "busy"):
            with self.subTest(cause=cause), joined() as q:
                c.publication_stopped(q.only(), "disabled")
                journal = dict(lockId="driver", done=["deploy"] if cause == "deployed" else [])
                if cause == "started":
                    journal["deployStarted"] = "unknown"
                if cause == "claim":
                    q.lock["deployed"].append(dict(sha=q.heads["site"]))
                c.rb._write_local_json(q.site, c.rb.LEAD_FILE, journal)
                busy = patch.object(c.rb, "_lead_claim", side_effect=c.rb.BatchError("busy")) if cause == "busy" else contextlib.nullcontext()
                with busy, patch.multiple(c.rb.RL, held_by_me=lambda *a: True, read_remote_lock=lambda cwd: ("sha", q.lock)), patch.multiple(
                        c.rb, abort=Mock(side_effect=AssertionError("unsafe handback")), _auto_recover=Mock(return_value=None),
                        _cap_lock_ttl_on_predeploy_fail=Mock(return_value=None), _spawn_lead=Mock(return_value=dict(state="FAILED"))):
                    state, _ = c.rb.drive(q.site, holder="driver", batches=1, quiet=True, exact_first=False, auto_drop=True)
                    self.assertEqual(state, "FAILED")
                    self.assertEqual(c.rb._local_json(q.site, c.rb.LEAD_FILE), journal)

    def test_offline_push_readback(self):
        for step in ("push:app", "push:site"):
            for cause in ("arrived", "refused", "still_offline", "moved"):
                with self.subTest(step=step, cause=cause), joined() as q:
                    q.refuse = lambda k: k == step and cause != "arrived" and q.actions.count(step) == 1
                    q.exit_code = lambda k: int(k == step and cause == "arrived")

                    def fetch(repo):
                        if q.actions and q.actions[-1] == step:
                            raise c.rb.BatchError("offline")

                    with patch.object(c.rb, "_fetch_main", fetch):
                        self.assertEqual(q.lead()[0], "FAILED")
                    self.assertEqual(c.rb._local_json(q.site, c.rb.LEAD_FILE)["readBackPush"], step)
                    if cause in ("still_offline", "moved"):
                        if cause == "moved":
                            q.remote_heads[step.split(":")[1]] = "f" * 40
                        offline = patch.object(c.rb, "_fetch_main", fetch) if cause == "still_offline" else contextlib.nullcontext()
                        with offline, self.assertRaises(c.rb.BatchError):
                            q.lead()
                        self.assertEqual(c.read(c.directory(q.token_id) / c.PUBLICATION_HOLD)["reason"], "push_uncertain")
                    else:
                        q.lead()
                        self.assertEqual(q.actions[-1], "done")
                        self.assertEqual(q.remote_heads, q.heads)
                    self.assertEqual(q.actions.count(step), 2 if cause == "refused" else 1)
                    self.assertEqual(q.actions.count("deploy"), 1)

    def test_publication_time_budget(self):
        for cause in ("expired", "short", "off"):
            with self.subTest(cause=cause), joined() as q:
                def stop(key):
                    if key == "commit":
                        if cause == "off":
                            (c.HOME / "release-continuity-mode").write_text("off")
                        else:
                            q.at(86400 if cause == "expired" else 86400 - 2400)
                q.after = stop
                with self.assertRaises(c.rb.BatchError):
                    q.lead()
                self.assertEqual(q.actions, ["commit"])
                self.assertNotIn("deployStarted", c.rb._local_json(q.site, c.rb.LEAD_FILE))

    def test_finish_acknowledged_deploy(self):
        for cause in ("expired", "off"):
            for stop in ("", "deploy", "push:app"):
                with self.subTest(cause=cause, stop=stop), joined() as q:
                    def after(key):
                        if key == "deploy":
                            if cause == "off":
                                (c.HOME / "release-continuity-mode").write_text("off")
                            else:
                                q.at(86400)
                            with patch.object(c.rb.RL, "read_remote_lock", return_value=("sha", q.lock)):
                                self.assertFalse(c.rb._hold_pick(q.site, q.app, q.line(), record_holds=True))
                            self.assertFalse((c.directory(q.token_id) / c.PUBLICATION_HOLD).exists())

                    def leading(cwd):
                        if q.actions and q.actions[-1] == stop:
                            raise KeyboardInterrupt
                        return q.batch, q.lock

                    q.after = after
                    if stop:
                        with patch.object(c.rb, "_leading", leading), self.assertRaises(KeyboardInterrupt):
                            q.lead()
                    q.lead()
                    self.assertEqual(q.actions, ["commit", "deploy", "push:app", "push:site", "done"])
                    self.assertEqual(q.remote_heads, q.heads)

    def test_changed_deploy_evidence(self):
        for cause in ("lock", "journal", "claim", "worker"):
            with self.subTest(cause=cause), joined() as q:
                def after(key):
                    if key != "deploy":
                        return
                    if cause == "lock":
                        q.lock["lockId"] = "other"
                    elif cause == "claim":
                        q.lock["deployed"][0]["sha"] = "f" * 40
                    elif cause == "worker":
                        q.lock["deployed"].clear()
                    else:
                        c.rb._write_local_json(q.site, c.rb.LEAD_FILE, dict(lockId="other"))
                q.after = after
                with self.assertRaises(c.rb.BatchError):
                    q.lead()
                self.assertEqual(q.actions, ["commit", "deploy"])

    def test_ambiguous_write_never_replayed(self):
        for point in ("deploy", "push:app", "push:site"):
            with self.subTest(point=point), joined() as q:
                def interrupted(key):
                    if key == point:
                        raise KeyboardInterrupt
                q.after = interrupted
                with self.assertRaises(KeyboardInterrupt):
                    q.lead()
                actions = list(q.actions)
                with self.assertRaises(c.rb.BatchError):
                    q.lead()
                self.assertEqual(q.actions, actions)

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
