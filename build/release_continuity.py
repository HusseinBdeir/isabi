"""Register a reviewed ISABI release. Confirm host pickup with status TOKEN.

Keep the clean worktree pair through join and private THEO_REVIEW_PACKET through publication.
The submitting host releases each supervised change alone.
Before review, put isabiRelease on the first affected isabi / isabi-app
target: rule (16), authorization (reference), report (conversation://REVIEWER),
checks (list), main (app and site SHAs), expiresAt (UTC milliseconds within
24 hours), commandDigest (digest with the exact submission flags). The Vault
checker binds target metadata and reads the linked verdict at every check.
The driver owns the integrated batch and its separate release checkpoint.
"""
from __future__ import annotations

import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import sys
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parent))
import release_batch as rb  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
HOME = Path.home() / ".theo"
STORE = HOME / "isabi-ship-requests"
HOST = socket.gethostname()
THREAD = re.compile(r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}")
TOKEN = re.compile(r"\d{8}T\d{6}Z-[0-9a-f]{12}")
PUBLICATION_HOLD = "publication-hold.json"
read = rb._read_json_file
write = rb._write_json_atomic


def ms():
    return int(rb.RL._now().timestamp() * 1000)


def require(ok, message):
    if not ok:
        raise rb.BatchError(message)


@contextlib.contextmanager
def exclusive(path):
    """Process death releases the OS lock. Never delete or replace this file."""
    with path.open("a+b") as f:
        if os.name == "nt":
            import msvcrt
            f.seek(0)
            msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def mode():
    try:
        return (HOME / "release-continuity-mode").read_text("utf-8-sig").strip()
    except FileNotFoundError:
        return "observe"


def command_digest(command):
    return hashlib.sha256(json.dumps(command, sort_keys=True).encode()).hexdigest()


def host_binding(job):
    # Match the supervisor's SHA-256 of JSON.stringify(job), including property order.
    return hashlib.sha256(json.dumps(job, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def packet_path():
    return os.getenv("THEO_REVIEW_PACKET", "")


def review_command(path, parent, *args):
    """Call the installed verifier, never a checker from a candidate tree or a supplied PASS file."""
    checker = Path.home() / "bhfirms/memory/Admin/independent-review.cjs"
    node = shutil.which("node")
    require(node and checker.is_file(), "Independent review checker unavailable. Parent must verify the release.")
    env = {k: v for k, v in os.environ.items() if not k.startswith(("NODE_", "GIT_"))}
    env.update(THEO_REVIEW_PACKET=str(path), THEO_SESSION_ID=parent)
    try:
        result = subprocess.run([node, str(checker), *args], env=env, cwd=checker.parent, timeout=120,
                                stdin=subprocess.DEVNULL, capture_output=True, text=True, encoding="utf-8")
    except (OSError, subprocess.SubprocessError, UnicodeError):
        raise rb.BatchError("Independent review unavailable. Parent must reconcile the linked result.") from None
    require(result.returncode == 0, "Independent review not verified. Parent must check the exact candidate.")
    return result.stdout.strip()


def workspace_heads():
    heads = {}
    for kind, repo in (("site", ROOT), ("app", rb.app_root(ROOT))):
        require(not rb._out(["status", "--porcelain", "--untracked-files=normal"], repo),
                "Keep both reviewed worktrees clean through join.")
        heads[kind] = rb._head(repo)
    return heads


def current_inputs(parts, main):
    app = rb.app_root(ROOT)
    for repo in (ROOT, app):
        rb._fetch_main(repo)
    require(rb._main_shas(ROOT, app) == main, "Main changed. Rebuild and review the integrated candidate.")
    require(workspace_heads() == {k: parts[k]["sha"] if k in parts else main[k] for k in ("site", "app")},
            "Checkout no longer matches the reviewed branches and bases.")


def final_inputs(command, parts, evidence):
    require(rb._ship_request_parts(ROOT, rb.app_root(ROOT), command["app_branch"], command["site_branch"]) == parts,
            "Branches moved. Rebuild and review the integrated candidate.")
    current_inputs(parts, evidence["main"])
    try:
        digest = hashlib.sha256(Path(evidence["path"]).read_bytes()).hexdigest()
    except OSError:
        raise rb.BatchError("Private review packet no longer available.") from None
    require(digest == evidence["packetDigest"] and ms() < evidence["expiresAt"],
            "Review changed or expired. Parent must reconcile before proceeding.")


def verify_review(thread, command, parts, location):
    """The packet names the candidate. Only the linked independent result authorizes it."""
    path = Path(location)
    require(path.is_absolute() and not str(path).startswith(("\\\\", "//")),
            "Set THEO_REVIEW_PACKET to a private local file outside Git and sync.")
    try:
        path = path.resolve(strict=True)
        require(path.is_file() and not path.is_relative_to(Path.home() / "bhfirms/memory")
                and not any((p / ".git").exists() or p.name.lower().startswith("onedrive") for p in path.parents),
                "Keep the private review packet outside Git and sync.")
        raw = path.read_bytes()
        packet = json.loads(raw.decode("utf-8-sig"))
    except (OSError, ValueError):
        raise rb.BatchError("Private review packet missing or unreadable. Parent must restore evidence.") from None
    require(isinstance(packet, dict) and packet.get("parent") == thread and THREAD.fullmatch(thread)
            and isinstance(packet.get("reviewer"), str) and THREAD.fullmatch(packet["reviewer"])
            and packet["reviewer"] != thread, "Review parent or independent reviewer mismatch.")
    projects = {"isabi": "site", "isabi-app": "app"}
    targets = packet.get("targets")
    require(isinstance(targets, list) and all(isinstance(t, dict) and isinstance(t.get("project"), str)
                                               for t in targets), "Review targets missing.")
    affected = [t for t in targets if t.get("project") in projects]
    require(len(affected) == len(parts) and {projects[t["project"]] for t in affected} == set(parts),
            "Review must include the exact ISABI targets.")
    scope = affected[0].get("isabiRelease")
    require(isinstance(scope, dict) and scope.get("rule") == 16 and scope.get("commandDigest") == command_digest(command)
            and scope.get("report") == "conversation://" + packet["reviewer"]
            and isinstance(scope.get("authorization"), str) and scope["authorization"].strip()
            and isinstance(scope.get("checks"), list) and scope["checks"]
            and all(isinstance(s, str) and s.strip() for s in scope["checks"]),
            "Missing or mismatched reviewed ISABI authorization, checks or report.")
    main, expires = scope.get("main"), scope.get("expiresAt")
    require(isinstance(main, dict) and set(main) == {"site", "app"}
            and all(isinstance(s, str) and re.fullmatch(r"[a-f0-9]{40}", s) for s in main.values()),
            "Both main revisions must be reviewed.")
    require(type(expires) is int and ms() < expires <= ms() + rb.SHIP_REQUEST_MAX_AGE_H * 3600000,
            "Review expired or outside the request window.")
    for t in affected:
        kind = projects[t["project"]]
        require(t.get("revision") == parts[kind]["sha"] and t.get("base") == main[kind],
                "Branch tip or reviewed baseline changed. Obtain a fresh verdict.")
    proof = review_command(path, thread, "prepare")
    require(re.fullmatch(r"THEO-REVIEW-V1 [a-f0-9]{64}", proof), "Missing review binding.")
    for t in affected:
        repo = ROOT if t["project"] == "isabi" else rb.app_root(ROOT)
        verified = review_command(path, thread, "check", t["project"], str(repo), t["base"])
        require(verified == f"Independent review verified for {t['project']} {proof[-12:]}",
                "Independent review binding changed.")
    current_inputs(parts, main)
    require(raw == path.read_bytes() and ms() < expires, "Review changed or expired during verification.")
    return dict(path=str(path), packetDigest=hashlib.sha256(raw).hexdigest(), proof=proof, main=main, expiresAt=expires)


def validate(command):
    require(not (command["windowed"] and (command["priority"] or command["urgent"])), "Conflicting release flags.")
    require(rb._tickets_on(), "Entry tickets are required.")
    require(not os.environ.get(rb.SHIP_REQUEST_DIR_ENV), "Use the default host receipt store.")
    require(command["holder"].strip() and command["summary"].strip(), "Holder and summary required.")
    require(command["app_branch"] or command["site_branch"], "Specify an app or site branch.")
    require(command["change"] in rb.SV.KINDS, "Invalid release kind.")
    rb._require_clean(ROOT, "isabi")
    rb._require_clean(rb.app_root(ROOT), "isabi-app")
    rb._validate_join_gates(command["gates"], cwd=ROOT, has_app=bool(command["app_branch"]))


def submit(thread, command, *, pilot=False):
    command = dict(command, solo=True)
    require(THREAD.fullmatch(thread), "Use the original full THEO thread ID.")
    require(not rb._theo_ship() or rb._ship_thread() == thread, "Use the original THEO session to submit.")
    require(mode() == "on" or (pilot and mode() == "observe"),
            "No submission. Host disabled or observing. Use --pilot only for an approved pilot, "
            "or ship --preflight-first --attended for an explicitly attended release.")
    validate(command)
    parts = rb._ship_request_parts(ROOT, rb.app_root(ROOT), command["app_branch"], command["site_branch"])
    require(parts and not rb._tools_lane_by_name(ROOT, parts), "Nothing eligible. Use plain ship for tools.")
    require(all(bool(command[k + "_branch"]) == (k in parts) for k in ("site", "app")),
            "Name only branches with reviewed changes still awaiting release.")
    intent = rb._ship_request_intent(**command)
    evidence = verify_review(thread, command, parts, packet_path())
    digest = command_digest(evidence)
    STORE.mkdir(exist_ok=True, parents=True)
    with exclusive(STORE / "submit.lock"):
        # Only published manifests are work. A crash before the last write leaves
        # an unowned receipt that the host will never start.
        for manifest in STORE.glob("*/supervise.json"):
            other = read(manifest)
            require(other.get("v") == 1, "Corrupt host request. Reconcile before submitting.")
            if other.get("parts") == parts:
                require(other.get("command") == command and other.get("threadId") == thread
                        and other.get("reviewDigest") == digest and other.get("cwd") == str(ROOT)
                        and other.get("host") == HOST and other.get("token") == manifest.parent.name,
                        "Those commits already have a request. Reconcile it before submitting.")
                prior = read(manifest.parent / "supervisor.json")
                receipt = read(manifest.parent / "receipt.json")
                require(read(manifest.parent / "review.json") == evidence and receipt.get("reviewDigest") == digest
                        and receipt.get("token") == other["token"] and receipt.get("ownerThread") == thread
                        and receipt.get("commandDigest") == command_digest(command) and receipt.get("parts") == parts
                        and receipt.get("intent") == other.get("intent") == intent
                        and other.get("expiresAt") == evidence["expiresAt"]
                        and not (manifest.parent / PUBLICATION_HOLD).exists()
                        and not (manifest.parent / "cancel.json").exists() and not receipt.get("ended")
                        and read(manifest.parent / "runner.json").get("state") != "blocked"
                        and prior.get("state") not in ("cancelled", "blocked", "verified")
                        and ms() < other.get("expiresAt", 0),
                        "Existing request " + other["token"] + " ended or expired. Reconcile it before a new submission.")
                return other["token"]
        require(rb._ship_request_in_line(ROOT, parts, command["holder"]) is None,
                "Already queued. Observe the existing entry.")
        final_inputs(command, parts, evidence)
        require(ms() < evidence["expiresAt"] and (mode() == "on" or (pilot and mode() == "observe")),
                "Review expired or host disabled during registration.")
        now = rb.RL._now()
        token = now.strftime("%Y%m%dT%H%M%SZ-") + uuid.uuid4().hex[:12]
        d = STORE / token
        d.mkdir()
        start = int(now.timestamp() * 1000)
        shared = dict(v=1, token=token, intent=intent, parts=parts, reviewDigest=digest)
        write(d / "review.json", evidence)
        write(d / "receipt.json", dict(**shared, requestedAt=rb.RL._iso(now), stage="AUTHORIZED",
                                       ownerThread=thread, commandDigest=command_digest(command)))
        job = dict(**shared, threadId=thread, host=HOST, cwd=str(ROOT), createdAt=start,
                   expiresAt=evidence["expiresAt"], command=command)
        write(d / "supervise.json", job)
        return token


def directory(token):
    require(TOKEN.fullmatch(token), "Invalid request ID.")
    d = STORE / token
    require(d.resolve() == STORE.resolve() / token and d.is_dir(), "Invalid request directory.")
    return d


def cancel(token):
    d = directory(token)
    with exclusive(d / "join.lock"):
        rc = read(d / "receipt.json")
        require(read(d / "supervise.json").get("token") == token and rc.get("token") == token,
                "Missing supervisor receipt.")
        require(not rc.get("entryId") and not rc.get("ended"), "Already ended or joining. Inspect the release queue.")
        write(d / "cancel.json", dict(token=token, at=ms()))


def registration_message(token):
    return (f"{token}. Registration alone does not confirm pickup. Keep both trees through join and packet through release. "
            f"Check python build/release_continuity.py status {token} before ending the turn.")


def matching_owner(job, owner):
    return (owner.get("token") == job.get("token") and owner.get("threadId") == job.get("threadId")
            and owner.get("binding") == host_binding(job))


def checker_recorded(job, owner, now):
    worker = owner.get("worker")
    return (isinstance(worker, dict) and type(worker.get("pid")) is int and 1 < worker["pid"] <= 2147483647
            and type(worker.get("startedAt")) is int and type(job.get("createdAt")) is int
            and job["createdAt"] <= worker["startedAt"] <= now)


def publication(entry, manifest):
    """Public queue fence. No thread, authorization text, report, packet path or review proof leaves this host."""
    ticket = entry.get("ticket") or {}
    require(entry.get("solo") is True and ticket.get("level") == "full" and not ticket.get("waived")
            and ticket.get("shipRequest") == manifest["token"]
            and re.fullmatch("[a-f0-9]{40}", str(ticket.get("key") or "")), "Missing exact reviewed preflight trees.")
    controls = {k: entry.get(k) for k in ("id", "holder", "summary", "logNote", "gates", "change", "solo",
                                         "priority", "windowed", "windowAfter")}
    controls["ticket"] = {k: ticket.get(k) for k in ("level", "main", "key", "startedAt", "at", "shipRequest")}
    return dict(v=1, host=HOST, main=ticket["main"], parts=manifest["parts"], expiresAt=manifest["expiresAt"],
                digest=manifest["reviewDigest"], controls=command_digest(controls))


def _record_hold(d, entry_id, reason):
    """Publish once, even with concurrent drivers. The first signal stays until parent reconciliation."""
    path = d / PUBLICATION_HOLD
    if path.exists():
        return
    tmp = d / (PUBLICATION_HOLD + "." + uuid.uuid4().hex)
    try:
        with tmp.open("x", encoding="utf-8") as f:
            json.dump(dict(token=d.name, entryId=entry_id, reason=reason, at=ms()), f)
        os.link(tmp, path)
    except FileExistsError:
        pass
    finally:
        tmp.unlink(missing_ok=True)


def _publication_identity(entry):
    """Only a known local request can receive a driver hold."""
    request = entry.get("request")
    require(isinstance(request, dict) and isinstance(request.get("token"), str), "Missing supervised request identity.")
    d = directory(request["token"])
    job, rc, evidence = (read(d / name) for name in ("supervise.json", "receipt.json", "review.json"))
    review = request.get("review")
    require(job.get("host") == HOST and job.get("token") == rc.get("token") == d.name
            and isinstance(review, dict) and review.get("host") == HOST
            and rc.get("entryId") and rc["entryId"] == entry.get("id")
            and THREAD.fullmatch(str(job.get("threadId"))) and rc.get("ownerThread") == job["threadId"],
            "Unknown supervised release identity.")
    return d, job, rc, evidence


def publication_stopped(entry, reason):
    d, _, _, _ = _publication_identity(entry)
    _record_hold(d, entry["id"], reason)


def check_publication(entry, *, mains=None, record_hold=False, deployed=False, remaining_ms=0):
    """Acknowledged deployments can only finish their matching pushes."""
    d, job, rc, evidence = _publication_identity(entry)
    require(not (d / PUBLICATION_HOLD).exists(), "Publication held for parent reconciliation.")
    reason = "evidence"
    try:
        if not deployed and mode() not in ("on", "pilot " + d.name):
            reason = "disabled"
            raise rb.BatchError("Supervised publication disabled.")
        require(rb._has_ticket(entry, deployed=deployed), "Supervised ticket missing or expired.")
        _check_evidence(d, entry, job, rc, evidence, deployed, remaining_ms)
        if mains is not None and mains != evidence["main"]:
            reason = "main_moved"
            raise rb.BatchError("Main moved. Rebuild and review the integrated candidate.")
    except (rb.BatchError, OSError, ValueError, KeyError, TypeError):
        if record_hold and not deployed:
            _record_hold(d, entry["id"], reason)
        raise rb.BatchError("Supervised publication held. Reconcile the original request before proceeding.") from None


def _check_evidence(d, entry, job, rc, evidence, deployed, remaining_ms):
    request = entry["request"]
    require(job.get("v") == rc.get("v") == 1 and rc.get("stage") in ("JOINING", "JOINED") and not rc.get("ended")
            and request.get("at") == rc.get("requestedAt") and rc.get("intent") == job.get("intent")
            and command_digest(job.get("command")) == rc.get("commandDigest")
            and not (d / "cancel.json").exists()
            and job.get("reviewDigest") == rc.get("reviewDigest") == command_digest(evidence)
            and type(job.get("createdAt")) is int and type(job.get("expiresAt")) is int
            and job["expiresAt"] == evidence.get("expiresAt") and job["createdAt"] <= ms()
            and (deployed or ms() + remaining_ms < job["expiresAt"])
            and evidence.get("main") == entry["ticket"].get("main")
            and job.get("parts") == rc.get("parts") == {k: entry[k] for k in ("app", "site") if k in entry}
            and request.get("review") == rc.get("publication") == publication(entry, job),
            "Supervised release changed or expired. Reconcile the original request before publication.")
    try:
        packet = Path(evidence["path"]).read_bytes()
    except OSError:
        raise rb.BatchError("Keep the private review packet available until publication is verified.") from None
    require(hashlib.sha256(packet).hexdigest() == evidence["packetDigest"]
            and json.loads(packet.decode("utf-8-sig"))["parent"] == job["threadId"], "Review changed after joining.")


def status(token):
    """Expose a small projection only. A staged, stale or mismatched record is never a pickup."""
    d = directory(token)
    job, rc, owner = (read(d / name) for name in ("supervise.json", "receipt.json", "supervisor.json"))
    now, setting = ms(), mode()
    enabled = setting in ("on", "pilot " + token)
    cancelled = (d / "cancel.json").exists()
    state, observed, next_at = owner.get("state"), owner.get("observedAt"), owner.get("nextAt")
    active = ("checking", "waiting", "retry", "queued", "releasing", "verifying")
    registered = (job.get("v") == 1 and job.get("token") == token and job.get("host") == HOST and job.get("cwd") == str(ROOT)
                  and job.get("threadId") == rc.get("ownerThread") and THREAD.fullmatch(str(job.get("threadId")))
                  and all(job.get(k) == rc.get(k) for k in ("v", "token", "intent", "parts", "reviewDigest"))
                  and job.get("reviewDigest") == command_digest(read(d / "review.json"))
                  and command_digest(job.get("command")) == rc.get("commandDigest"))
    matched = registered and matching_owner(job, owner)
    fresh = (matched and type(observed) is int and type(job.get("createdAt")) is int
             and job["createdAt"] <= observed <= now and now - observed <= 120000
             and type(next_at) is int and next_at >= observed)
    if (d / PUBLICATION_HOLD).exists():
        phase = "blocked"
    elif cancelled:
        phase = "cancelled"
    elif not registered:
        phase = "invalid"
    elif matched and state == "verified" and (not rc.get("entryId") or owner.get("entryId") != rc["entryId"]):
        phase = "unconfirmed"
    elif matched and state in ("verified", "cancelled", "blocked"):
        phase = state
    elif rc.get("ended") or read(d / "runner.json").get("state") == "blocked":
        phase = "blocked"
    elif type(job.get("expiresAt")) is not int or now >= job["expiresAt"]:
        phase = "expired"
    elif not enabled:
        phase = "observe" if setting == "observe" else "disabled"
    elif not owner:
        phase = "registered"
    elif not fresh or state not in active:
        phase = "stale" if matched else "unconfirmed"
    elif (owner.get("launching") or owner.get("probeSince") or owner.get("unconfirmedWatch")
          or (state == "waiting" and owner.get("reason") not in (
              "Waiting for host resources.", "Waiting for AC power.", "Waiting for a browser slot.",
              "Quiet host.", "Release held. Watching the queue."))
          or (state == "retry" and owner.get("retryAt") != next_at)
          or (state == "checking" and not checker_recorded(job, owner, now))
          or (state in ("queued", "releasing", "verifying") and (not rc.get("entryId")
                                                                 or owner.get("entryId") != rc["entryId"]))):
        phase = "unconfirmed"
    else:
        phase = state
    stage = rc.get("stage")
    return dict(token=token, stage=stage if stage in ("AUTHORIZED", "PREFLIGHT", "TICKET", "JOINING", "JOINED", "ENDED") else None,
                cancelled=cancelled, pickupConfirmed=phase in active,
                supervisor=dict(state=phase, observedAt=observed if matched and type(observed) is int else None,
                                nextAt=next_at if matched and type(next_at) is int else None))


def run(token, *, launcher_pid=None):
    """Host-only adapter. It can check and join, never lead or deploy."""
    d = directory(token)
    manifest = read(d / "supervise.json")
    command = manifest.get("command") or {}
    evidence = read(d / "review.json")
    result = d / "runner.json"
    worker = None
    deadline = None

    def check_request(entry_id):
        rc = read(d / "receipt.json")
        require(manifest.get("v") == 1 and manifest.get("token") == token and manifest.get("host") == HOST
                and manifest.get("cwd") == str(ROOT) and read(d / "supervise.json") == manifest
                and all(manifest.get(k) == rc.get(k) for k in ("v", "token", "intent", "parts", "reviewDigest"))
                and evidence and manifest.get("reviewDigest") == command_digest(evidence)
                and read(d / "review.json") == evidence and evidence.get("expiresAt") == manifest.get("expiresAt")
                and manifest.get("threadId") == rc.get("ownerThread")
                and command_digest(command) == rc.get("commandDigest")
                and rb._ship_request_intent(**command) == rc.get("intent"), "Request mismatch.")
        require(not rc.get("ended") and rc.get("entryId") == entry_id
                and (not entry_id or rc.get("stage") == "JOINING"), "Handoff already planned or request ended.")
        require(not (d / "cancel.json").exists() and not (d / PUBLICATION_HOLD).exists()
                and mode() in ("on", "pilot " + token)
                and manifest["createdAt"] <= ms() < manifest["expiresAt"], "Stopped, disabled or expired.")

    def guard(entry_id=None, *, joining=False):
        nonlocal deadline, worker
        while True:
            check_request(entry_id)
            owner = read(d / "supervisor.json")
            now = ms()
            starting = owner.get("state") == "waiting" and owner.get("launching") is True
            stamp = owner.get("launchedAt" if starting else "observedAt")
            require(matching_owner(manifest, owner) and not owner.get("probeSince")
                    and type(stamp) is int and manifest["createdAt"] <= stamp <= now,
                    "Host stopped or ownership lost.")
            checking = owner.get("state") == "checking"
            if checking:
                require(not owner.get("launching") and not owner.get("unconfirmedWatch")
                        and checker_recorded(manifest, owner, now)
                        and (launcher_pid is None or owner["worker"]["pid"] == launcher_pid)
                        and (worker is None or owner["worker"] == worker), "Host stopped or ownership lost.")
                worker = owner["worker"]
                if now - stamp <= 120000:
                    return
            # A launch is sufficient to start checks. Joining always needs the matching acknowledged worker.
            if starting and not joining and worker is None and now - stamp <= 120000:
                return
            room = owner.get("state") == "waiting" and owner.get("reason") in (
                "Release room unavailable. Waiting for fresh evidence.",
                "Release room unreachable. Check host network and relay.")
            require(joining and not entry_id and (room or starting or checking), "Host stopped or ownership lost.")
            # One shared wait budget before planning the write. The Hub alone can restore ownership.
            if deadline is None:
                deadline = rb._mono() + 120
            remaining = min(deadline - rb._mono(), (manifest["expiresAt"] - now) / 1000)
            require(remaining > 0, "Host acknowledgement unavailable. Reconcile before joining.")
            rb._sleep(min(2, remaining))

    def recheck(*, joining=False):
        guard(joining=joining)
        validate(command)
        require(verify_review(manifest["threadId"], command, manifest["parts"], evidence["path"]) == evidence,
                "Review changed. Parent must obtain a fresh verdict.")
        guard(joining=joining)

    def before_write(entry):
        ticket = entry.get("ticket")
        require(ticket and ticket.get("main") == evidence["main"], "Ticket used another base. Review again.")
        final_inputs(command, manifest["parts"], evidence)
        guard(entry["id"], joining=True)
        return publication(entry, manifest)

    @contextlib.contextmanager
    def before_join():
        recheck(joining=True)
        with exclusive(d / "join.lock"):
            guard(joining=True)
            yield before_write

    with exclusive(d / "run.lock"):
        result.unlink(missing_ok=True)
        try:
            recheck()
            state, _, _ = rb._ship_preflight_first(ROOT, rb.app_root(ROOT), request=token, quiet=False,
                                                    before_join=before_join, **command)
            rc = read(d / "receipt.json")
            if state == "ENTRY" and rc.get("stage") == "JOINED" and rc.get("entryId"):
                outcome = "joined", "Queue owns this release"
            elif state == "WAITING" and rc.get("preflight") == "SLOT_TIMEOUT":
                outcome = "slot_timeout", "Browser slot unavailable"
            elif state == "WAITING" and rc.get("preflight") == "BATTERY":
                outcome = "waiting", "Waiting for AC power"
            else:
                outcome = "blocked", "Check release receipt and gate log"
        except Exception:
            write(result, dict(state="blocked", at=ms(), reason="Runner refused or could not verify the request"))
            raise
        write(result, dict(state=outcome[0], at=ms(), reason=outcome[1]))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    job = sub.add_parser("submit", help="Register one authorized preflight and release")
    job.add_argument("--thread", default=rb._ship_thread())
    job.add_argument("--pilot", action="store_true", help="Stage only while observing. Requires explicit host activation.")
    for key in ("holder", "summary", "change"):
        job.add_argument("--" + key, required=True)
    for key in ("app-branch", "site-branch", "log-note"):
        job.add_argument("--" + key, default="")
    job.add_argument("--gate", dest="gates", action="append", default=[])
    for key in ("solo", "priority", "urgent", "windowed"):
        job.add_argument("--" + key, action="store_true")
    sub.add_parser("digest", parents=[job], add_help=False, help="Print the command digest offline before review")
    for action in ("status", "cancel", "run"):
        sub.add_parser(action).add_argument("token")
    args = vars(parser.parse_args())
    action = args.pop("action")
    if action in ("submit", "digest"):
        thread, pilot = args.pop("thread"), args.pop("pilot")
        if action == "digest":
            print(command_digest(dict(args, solo=True)))
            return
        token = submit(thread, args, pilot=pilot)
        print("Registered", registration_message(token))
    elif action == "run":
        # The host launcher writes its PID before releasing the wrapper to start us.
        d = directory(args["token"])
        launcher = read(d / "driver.pid")
        supervisor = read(d / "supervisor.json")
        require(launcher.get("pid") == os.getppid()
                and launcher.get("args") == ["-u", "build/release_continuity.py", "run", d.name]
                and supervisor.get("token") == d.name
                and (supervisor.get("launching") or supervisor.get("state") == "checking"),
                "Host launch evidence is missing. Use status to check the request.")
        run(d.name, launcher_pid=launcher["pid"])
    elif action == "cancel":
        cancel(args["token"])
        print("Stopped before join. An active test may finish.")
    else:
        print(json.dumps(status(args["token"])))


if __name__ == "__main__":
    try:
        main()
    except (rb.BatchError, rb.RL.LockError, OSError) as exc:
        sys.exit(f"Release continuity: {exc}")
