"""Optional scheduling of expensive release checks. Never grants a release lock.

One attempt per preflight or lead invocation. Only a stable submission hash crosses
the process boundary. The next leader proves its own lock and adopts a new fence.
"""
from __future__ import annotations

import atexit
import collections
import hashlib
import json
import os
import re
import threading
import time
import uuid
from pathlib import Path

import release_lock as RL

MODE = "ISABI_RELEASE_RESERVATION"
FLEET = "ISABI_RESERVATION_FLEET_READY"
CAS = "/reservation/cas"
HEARTBEAT_S = 30
POLL_S = 10
MAX_SAFE = 2**53 - 1


def mode(cwd: Path) -> str:
    selected = os.environ.get(MODE, "").strip().lower()
    if selected == "off":
        return "off"
    if selected == "enforce":
        if os.environ.get(FLEET) != "1" or RL._release_backend(cwd) != "cloudflare":
            raise RL.LockError(f"Release reservation enforcement requires Cloudflare and {FLEET}=1.")
        return selected
    if selected not in ("", "shadow"):
        raise RL.LockError(f"{MODE} must be off, shadow or enforce.")
    if not selected and (os.environ.get("ISABI_RELEASE_LOCK_NOW") or os.environ.get("ISABI_RELEASE_LIVE_SHELL")
                         or os.environ.get("ISABI_RELEASE_API_URL", "").strip().rstrip("/") not in ("", RL.DEFAULT_CF_RELEASE_URL)):
        return "off"
    try:
        return "shadow" if RL._release_backend(cwd) == "cloudflare" else "off"
    except Exception:
        return "off"


def submission_id(entry: dict) -> str:
    pair = "|".join(str(part.get("sha") or "") if isinstance(part, dict) else ""
                    for part in (entry.get("app"), entry.get("site")))
    return hashlib.sha256(pair.encode()).hexdigest()


def _entry_ids(ids) -> list[str]:
    return [i for i in ids if isinstance(i, str) and re.fullmatch(r"[A-Za-z0-9._-]{1,120}", i)][:20]


# Preserve event ordering without making checks, lock renewal or cleanup wait on
# telemetry. Keep only recent events if the coordinator is slow or unavailable.
_pending = collections.deque(maxlen=32)
_guard = threading.Lock()
_sender: threading.Thread | None = None


def _drain() -> None:
    global _sender
    while True:
        with _guard:
            if not _pending:
                _sender = None
                return
            request, payload = _pending.popleft()
        try:
            request("POST", CAS, payload, timeout=2)
        except Exception:
            pass  # Never log response bodies or authentication details.


def _observe(payload: dict) -> None:
    global _sender
    with _guard:
        _pending.append((RL._cf_request, payload))
        if _sender is None:
            try:
                _sender = threading.Thread(target=_drain, name="release-progress", daemon=True)
                _sender.start()
            except Exception:
                _sender = None


@atexit.register
def _flush() -> None:
    # Give a short-lived CLI's last event a chance, even on an older relay.
    sender = _sender
    if sender is not None:
        sender.join(timeout=0.35)


def _written_passes(path: Path, since_ns: int) -> set[bytes]:
    """Read only a new atomic v1 snapshot from this invocation, bounded like the log."""
    try:
        with path.open("rb") as source:
            if os.fstat(source.fileno()).st_mtime_ns < since_ns:
                return set()
            data = source.read(512 * 1024 + 1)
        if len(data) > 512 * 1024:
            return set()
        doc = json.loads(data)
        if not isinstance(doc, dict) or doc.get("v") != 1 or not isinstance(doc.get("gates"), dict):
            return set()
        return {k.encode("ascii") for k, v in doc["gates"].items()
                if re.fullmatch(r"isabi(?:-app)?/build/[A-Za-z0-9_./-]+", k)
                and isinstance(v, dict) and isinstance(v.get("at"), str)
                and type(v.get("secs")) in (float, int) and v["secs"] >= 0}
    except (OSError, ValueError, RecursionError):
        return set()


class Reservation:
    def __init__(self, selected: str):
        self.enforced = selected == "enforce"
        self._owner = uuid.uuid4().hex
        self._attempt = uuid.uuid4().hex
        self._seq = 0
        self._submission = ""
        self._entries: list[str] = []
        self.version = ""
        self._lock_id = ""
        self._fence = 0
        self._mutex = threading.RLock()
        self._stop = threading.Event()
        self._lost = False
        self._finished = False
        self.publishing = False

    def _event(self, phase: str, stage: str) -> dict:
        # Only fixed stage names. Never send unit labels, gate specs, errors or paths.
        self._seq += 1
        event = {"phase": phase, "attemptId": self._attempt, "seq": self._seq, "stage": stage}
        if self._entries:
            event["entryIds"] = self._entries
        if isinstance(self.version, str) and re.fullmatch(r"[0-9]+(?:\.[0-9]+)+", self.version):
            event["candidateVersion"] = self.version
        return event

    def _cas(self, op: str, event: dict | None = None) -> bool:
        payload = {"v": 1, "op": op, "ownerId": self._owner, "submissionId": self._submission,
                   "operationId": uuid.uuid4().hex}
        if event:
            payload["event"] = event
        if op == "observe":
            _observe(payload)
            return True
        if op in ("adopt", "publish"):
            payload["lockId"] = self._lock_id
        if op not in ("claim", "adopt"):
            payload["fence"] = self._fence
        started = time.monotonic()
        for attempt in range(2):
            try:
                reply = RL._cf_request("POST", CAS, payload, timeout=5)
                break
            except Exception:
                if attempt:
                    raise RL.LockError(f"Release reservation {op} not acknowledged. Check coordination before retrying.") from None
                # Lost acknowledgement: retry only the identical operation, including publish.
        if isinstance(reply, dict) and reply.get("ok") is True:
            if reply.get("swapped") is False and op == "claim":
                return False
            fence = reply.get("fence")
            now, expiry = reply.get("serverTime"), reply.get("expiresAt")
            if (reply.get("swapped") is True and type(fence) is int and 0 < fence <= MAX_SAFE
                    and (op in ("adopt", "claim") or self._fence == fence)
                    and (op in ("release", "complete") or (
                        type(now) is int and type(expiry) is int and 0 <= now < expiry <= MAX_SAFE
                        and expiry - now > (time.monotonic() - started) * 1000))):
                self._fence = fence
                return True
        raise RL.LockError(f"Release reservation {op} refused or invalid. Check ownership before retrying.")

    def _heartbeat(self) -> None:
        while not self._stop.wait(HEARTBEAT_S):
            try:
                with self._mutex:
                    if self._stop.is_set():
                        return
                    self.check()
            except RL.LockError:
                return

    def _start(self) -> None:
        threading.Thread(target=self._heartbeat, name="release-reservation", daemon=True).start()

    def received(self, parts: dict, entry_ids: list[str]) -> None:
        self._submission = submission_id(parts)
        self._entries = _entry_ids(entry_ids)
        self.stage("RECEIVED", "Preflight")

    def claim(self, wait_s: float) -> None:
        if self.enforced:
            deadline = time.monotonic() + wait_s
            while not self._cas("claim", self._event("WAITING", "Release reservation")):
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise RL.LockError("Still waiting for a release reservation. Retry preflight.")
                time.sleep(min(POLL_S, remaining))
            self._start()
        self.stage("WAITING", "Host slot")

    def adopt(self, batch: dict) -> None:
        entries = batch["entries"]
        self._lock_id = batch["lockId"]
        self._submission = (submission_id(entries[0]) if len(entries) == 1 else
                            hashlib.sha256(("batch|" + self._lock_id).encode()).hexdigest())
        self._entries = _entry_ids(e.get("id") for e in entries)
        self.version = batch.get("shell") or ""
        if self.enforced:
            self._cas("adopt", self._event("TESTING", "Locked batch"))
            self._start()
        else:
            self.stage("TESTING", "Locked batch")

    def check(self, event: dict | None = None) -> None:
        if self.enforced:
            with self._mutex:
                if not self._fence or self._lost or self._finished:
                    raise RL.LockError("Release reservation is no longer held. Discard this result.")
                try:
                    self._cas("renew", event)
                except RL.LockError:
                    self._lost = True
                    raise

    @property
    def lost_preflight(self) -> bool:
        return self.enforced and self._lost and not self._lock_id and not self._finished

    def stage(self, phase: str, stage: str) -> None:
        event = self._event(phase, stage)
        if self.enforced and self._fence:
            self.check(event)
        else:
            self._cas("observe", event)

    def report_checks(self, log: Path, previous: int, *, output: str = "", since_ns: int = 0,
                      alive: bool = False) -> int:
        """Display only. Never use these counts to accept a ticket or reuse a pass."""
        try:
            with log.open("rb") as source:
                data = source.read(2 * 1024 * 1024)
            gates = set(re.findall(
                rb"^(?:OK|KEPT): release gate (isabi(?:-app)?/build/[A-Za-z0-9_./-]+) (?:\(|passed )",
                data, re.MULTILINE))
            # sync_app prints a parallel group in order, long after individual passes.
            # Only its current output is evidence. Never read the offered cache as progress.
            if output and since_ns:
                gates.update(_written_passes(Path(output), since_ns))
            count = max(previous, len(gates))
            if count > previous or alive:
                event = self._event("TESTING", "Release checks" if count > previous else "Checks still running")
                if count:
                    event["passed"] = count
                if self.enforced:
                    self.check(event)
                else:
                    self._cas("observe", event)
            return count
        except Exception:
            # Loss of ownership is latched by check() and enforced at the stage boundary.
            return previous

    def publish(self) -> None:
        with self._mutex:
            if self.publishing and not self.enforced:
                return  # A repeated observation neither queues another event nor interrupts the runner.
            if self.enforced and (self.publishing or self._lost or self._finished or not self._fence or not self._lock_id):
                raise RL.LockError("Cannot start publication with this reservation.")
            self.publishing = True  # Even a lost acknowledgement must never trigger release.
            self._cas("publish" if self.enforced else "observe", self._event("PUBLISHING", "Deploy"))

    def finish(self, phase: str, stage: str) -> None:
        with self._mutex:
            self._stop.set()
            event = self._event(phase, stage)
            if self.enforced:
                if self._lost or self._finished or not self._fence:
                    raise RL.LockError("Lost release reservation. Cannot accept this result.")
                op = {"READY": "ready", "VERIFIED": "complete"}.get(phase, "release")
                if self.publishing and op != "complete":
                    op = "renew"  # Leave ambiguous publication fenced for explicit reconciliation.
                self._cas(op, event)
            else:
                self._cas("observe", event)
            self._finished = True

    def close(self, *, rebuilding: bool = False) -> None:
        if self._submission and not self._finished:
            if self.enforced and not self._fence and self._lock_id:
                return  # Rejected adoption. Do not write over another leader's progress.
            try:
                if self.enforced and not self._fence:
                    self._cas("observe", self._event("INTERVENTION", "Preflight stopped"))
                    return
                if self.publishing:
                    self.finish("RECONCILING", "Check publication")
                elif rebuilding:
                    self.finish("REBUILDING", "Candidate changed")
                else:
                    self.finish("INTERVENTION", "Checks stopped")
            except RL.LockError:
                pass  # Retain the original failure. A lost lease will expire.
