"""Submit an authorized ISABI release to the THEO host before preflight.

Keep this clean worktree pair available until join. No AI session is needed
after submission. The existing release driver handles all work after join.
"""
from __future__ import annotations

import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path
import re
import socket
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
    require(THREAD.fullmatch(thread), "Use the original full THEO thread ID.")
    require(mode() == "on" or (pilot and mode() == "observe"),
            "No submission. Host disabled or observing. Use --pilot only for an approved pilot.")
    validate(command)
    parts = rb._ship_request_parts(ROOT, rb.app_root(ROOT), command["app_branch"], command["site_branch"])
    require(parts and not rb._tools_lane_by_name(ROOT, parts), "Nothing eligible. Use plain ship for tools.")
    intent = rb._ship_request_intent(**command)
    STORE.mkdir(exist_ok=True, parents=True)
    with exclusive(STORE / "submit.lock"):
        # Only published manifests are work. A crash between the two writes leaves
        # an unowned receipt that the host will never start.
        for manifest in STORE.glob("*/supervise.json"):
            other = read(manifest)
            require(other.get("v") == 1, "Corrupt host request. Reconcile before submitting.")
            if other.get("parts") == parts:
                require(other.get("command") == command and other.get("threadId") == thread,
                        "Those commits already have a request. Reconcile it before submitting.")
                prior = read(manifest.parent / "supervisor.json")
                receipt = read(manifest.parent / "receipt.json")
                require(not (manifest.parent / "cancel.json").exists() and not receipt.get("ended")
                        and prior.get("state") not in ("cancelled", "blocked", "verified")
                        and ms() < other.get("expiresAt", 0),
                        "Existing request " + other["token"] + " ended or expired. Reconcile it before a new submission.")
                return other["token"]
        require(rb._ship_request_in_line(ROOT, parts, command["holder"]) is None,
                "Already queued. Observe the existing entry.")
        now = rb.RL._now()
        token = now.strftime("%Y%m%dT%H%M%SZ-") + uuid.uuid4().hex[:12]
        d = STORE / token
        d.mkdir()
        start = int(now.timestamp() * 1000)
        shared = dict(v=1, token=token, intent=intent, parts=parts)
        write(d / "receipt.json", dict(**shared, requestedAt=rb.RL._iso(now), stage="AUTHORIZED",
                                       ownerThread=thread, commandDigest=command_digest(command)))
        job = dict(**shared, threadId=thread, host=HOST, cwd=str(ROOT), createdAt=start,
                   expiresAt=start + rb.SHIP_REQUEST_MAX_AGE_H * 3600000, command=command)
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


def run(token):
    """Host-only adapter. It can check and join, never lead or deploy."""
    d = directory(token)
    manifest = read(d / "supervise.json")
    command = manifest.get("command") or {}
    result = d / "runner.json"

    def guard():
        rc = read(d / "receipt.json")
        owner = read(d / "supervisor.json")
        require(owner.get("token") == token and owner.get("threadId") == manifest.get("threadId")
                and owner.get("state") in ("checking", "waiting"), "Host stopped or ownership lost.")
        require(manifest.get("v") == 1 and manifest.get("token") == token and manifest.get("host") == HOST
                and manifest.get("cwd") == str(ROOT) and read(d / "supervise.json") == manifest
                and all(manifest.get(k) == rc.get(k) for k in ("v", "token", "intent", "parts"))
                and manifest.get("threadId") == rc.get("ownerThread")
                and command_digest(command) == rc.get("commandDigest")
                and rb._ship_request_intent(**command) == rc.get("intent"), "Request mismatch.")
        require(not rc.get("entryId") and not rc.get("ended"), "Handoff already planned or request ended.")
        require(not (d / "cancel.json").exists() and mode() in ("on", "pilot " + token)
                and manifest["createdAt"] <= ms() < manifest["expiresAt"], "Stopped, disabled or expired.")

    @contextlib.contextmanager
    def before_join():
        with exclusive(d / "join.lock"):
            guard()
            yield

    with exclusive(d / "run.lock"):
        result.unlink(missing_ok=True)
        try:
            guard()
            validate(command)
            state, _, _ = rb._ship_preflight_first(ROOT, rb.app_root(ROOT), request=token, quiet=False,
                                                    before_join=before_join, **command)
            rc = read(d / "receipt.json")
            if rc.get("entryId"):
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
    job.add_argument("--thread", default=os.getenv("CODEX_THREAD_ID") or os.getenv("THEO_SESSION_ID")
                     or os.getenv("CLAUDE_CODE_SESSION_ID") or os.getenv("ANTIGRAVITY_CONVERSATION_ID", ""))
    job.add_argument("--pilot", action="store_true", help="Stage only while observing. Requires explicit host activation.")
    for key in ("holder", "summary", "change"):
        job.add_argument("--" + key, required=True)
    for key in ("app-branch", "site-branch", "log-note"):
        job.add_argument("--" + key, default="")
    job.add_argument("--gate", dest="gates", action="append", default=[])
    for key in ("solo", "priority", "urgent", "windowed"):
        job.add_argument("--" + key, action="store_true")
    for action in ("status", "cancel", "run"):
        sub.add_parser(action).add_argument("token")
    args = vars(parser.parse_args())
    action = args.pop("action")
    if action == "submit":
        thread, pilot = args.pop("thread"), args.pop("pilot")
        token = submit(thread, args, pilot=pilot)
        print("Registered", token, "on", HOST, "- confirm host pickup with status before reporting progress.")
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
        run(d.name)
    elif action == "cancel":
        cancel(args["token"])
        print("Stopped before join. An active test may finish.")
    else:
        d = directory(args["token"])
        state = read(d / "supervisor.json")
        if state.get("state") == "checking" and not 0 <= ms() - state.get("observedAt", 0) <= 120000:
            state.update(state="waiting", reason="Status stale. Waiting for the host.")
        print(json.dumps(dict(token=d.name, stage=read(d / "receipt.json").get("stage"),
                              cancelled=(d / "cancel.json").exists(), supervisor=state or "No host evidence")))


if __name__ == "__main__":
    try:
        main()
    except (rb.BatchError, rb.RL.LockError, OSError) as exc:
        sys.exit(f"Release continuity: {exc}")
