"""One release at a time: an exclusive lock (IsabiReleaseRoom Durable Object on Cloudflare; refs/locks/release on bare git remotes) that says who is deploying.

Why
---
Parallel sessions each deploy the site from their own worktree. When session A deploys before pushing its commit to
main, session B (which fetched main before A pushed) deploys a site without A's work and live goes backwards. On
2026-11-13 four sessions claimed v19.6.311 to 314 within an hour and live came off both mains twice.

How it works
------------
The primary lock lives in Cloudflare (`IsabiReleaseRoom` SQLite Durable Object on `theo-edge-relay`), with local bare
git repos continuing to use `refs/locks/release` for offline gate suites. Every write is an atomic compare-and-swap
on the lock state (holder, PC, worktree, version, when it expires, which commits were deployed under it). Taking the
lock checks no unexpired holder owns it; renewing and releasing send the last-seen version so a session can only
change a lock it holds. Nothing in the working tree or the index is touched.

The release order it enforces (deploy_cloudflare.py and release_data_only.py call `require_release_lock` at the
start and `claim_deploy_or_exit` right before each live upload):
  1. take the lock (the deploy script takes it by itself when it is free);
  2. fetch and rebase onto origin/main of both repos (the deploy scripts refuse a HEAD behind origin/main);
  3. deploy: just before going live the script proves it still holds the lock, checks the commit contains the
     current origin/main, and writes it into the lock as the live deploy;
  4. git push origin main (isabi-app, then isabi);
  5. python build/release_lock.py release   (refused while the live deploy is not on origin/main).

Only the latest deploy under a lock counts (a redeploy after a rebase supersedes the earlier one). A lock expires
after its TTL (60 minutes by default; each deploy renews it) and is taken over only 10 minutes after that (clock skew
between PCs), and only when its latest deploy is already on origin/main; otherwise `acquire --takeover` is needed,
after checking what that session left unpushed. A lock that exists but cannot be read is never treated as free.

The GitHub workflow (.github/workflows/deploy.yml) no longer deploys on a push to main (owner 2026-11-26: the release
leader's PC deploys, `deploy_cloudflare.py --pages-only`); a push only runs its offline checks. Run by hand on main
with "deploy" ticked (emergency: no PC can deploy) it is one more holder: `ci-acquire` waits up to 10 minutes for
a session's release, takes the lock, records the commit; the workflow renews it right before going live and
releases it at the end. It does not deploy when the lock stays held, and fails when an expired lock's live deploy is
not part of that commit (deploying would roll that work back).

Commands
  python build/release_lock.py status [--json]          who holds it, and whether live and both mains match
  python build/release_lock.py acquire --holder "<session>" [--version v19.6.N] [--ttl 60] [--takeover]
  python build/release_lock.py renew [--ttl 60]
  python build/release_lock.py release [--force]
  python build/release_lock.py prune [--days 7] [--dry] [--json] [--include-abandoned]
  python build/release_lock.py stalled [--hours 24] [--json]
  python build/release_lock.py ci-acquire --sha <commit>   (the workflow; writes deploy=true|false to GITHUB_OUTPUT)
  python build/release_lock.py install-push-guard          (pre-push hook in isabi and isabi-app; see "push guard")
  python build/release_lock.py push-guard <remote> <url>   (the hook itself: refuses a push to main while another
                                                          session holds the lock)
Bypass (only when the owner says so): ISABI_RELEASE_LOCK=off, or deploy_cloudflare.py --no-release-lock;
ISABI_PUSH_GUARD=off for one push to main while the lock is held.
Test: python build/verify_release_lock.py

Batched releases (owner 2026-11-13): build/release_batch.py keeps a waiting line in front of this lock. A change that
finishes while a release is running joins the line, and whoever takes the lock next ships everything in the line as one
version (`release_batch.py ship`). The lock itself is unchanged: a batch leader is a holder like any other.
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import http.client
import json
import os
import re
import socket
import ssl
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass

ISABI_ROOT = Path(__file__).resolve().parent.parent
LOCK_REF = "refs/locks/release"
SEEN_REF = "refs/isabi-release-lock/seen"  # local copy of the remote lock commit (so its LOCK.json can be read)
QUEUE_NS = "refs/release-queue"
QUEUE_SEEN_NS = "refs/isabi-release-lock-queue"
DEFAULT_PRUNE_DAYS = 7
DEFAULT_STALLED_HOURS = 24
STALLED_QUEUE_HEARTBEAT_MIN = 180
_PURE_GENERATED_PATHS = ("js/i18n.js", "js/seed_manifest.js", "functions/_lib/deployed_shell.js")
REMOTE = os.environ.get("ISABI_RELEASE_LOCK_REMOTE", "origin")
TOKEN_FILE = "isabi-release-lock.json"  # in this worktree's own git dir: one holder per worktree
DEFAULT_TTL_MIN = 60
DEFAULT_POLL_S = 12     # slightly faster than release_batch.py POLL_S (20s) so short top-ups can slip in between batches
CF_DEFAULT_POLL_S = 4   # fast polling (~4s) when backed by Cloudflare IsabiReleaseRoom DO
TAKEOVER_GRACE_MIN = 10  # an expired lock is taken over only this long after its expiry (clock skew between PCs)
_mono = time.monotonic   # swapped in tests to exercise polling without real sleeps
_sleep = time.sleep
_LOCK_NET_ERR_RE = re.compile(
    r"Could not resolve host|Connection (?:was )?reset|Recv failure|Send failure|Failed to connect|"
    r"Connection timed out|Operation timed out|Connection refused|Network is unreachable|"
    r"remote end hung up|early EOF|Empty reply from server|SSL connection timeout|gnutls_handshake\(\) failed|"
    r"did not finish \(TimeoutExpired\)|The requested URL returned error: 5\d\d|"
    r"HTTP Error (?:429|5\d\d)|URLError|RemoteDisconnected|timed out|EOF occurred in violation of protocol|"
    r"schannel: (?:failed to receive handshake|server closed (?:the connection )?abruptly|failed to decrypt data)|"
    r"cannot lock ref '[^']*': is at [0-9a-f]+ but expected [0-9a-f]+",
    re.IGNORECASE,
)

DEFAULT_CF_RELEASE_URL = "https://theo-edge-relay.husseinbdeir.workers.dev/release"
_BACKEND_CACHE: dict[tuple[str, str], str] = {}


def _is_local_git_remote(url: str) -> bool:
    u = (url or "").strip()
    if not u:
        return True
    if u.startswith("file://"):
        return True
    if "://" in u or re.match(r"^[^/\s@]+@[^:\s]+:", u):
        return False
    return True


def _release_backend(cwd: Path = ISABI_ROOT) -> str:
    explicit = os.environ.get("ISABI_RELEASE_BACKEND", "").strip().lower()
    if explicit in ("cloudflare", "git"):
        return explicit
    if os.environ.get("ISABI_RELEASE_API_URL", "").strip():
        return "cloudflare"
    remote_name = REMOTE
    key = (str(Path(cwd).resolve()), remote_name)
    if key in _BACKEND_CACHE:
        return _BACKEND_CACHE[key]
    r = _git(["remote", "get-url", remote_name], cwd, check=False, timeout=15)
    # No such remote (a wrong ISABI_RELEASE_LOCK_REMOTE, a broken checkout): the git backend, which then fails on
    # its first read, never the live coordinator.
    mode = "git" if (r.returncode != 0 or _is_local_git_remote(r.stdout.strip())) else "cloudflare"
    _BACKEND_CACHE[key] = mode
    return mode


def _load_theo_creds() -> dict:
    p = Path.home() / ".theo" / "credentials.json"
    try:
        if p.is_file():
            data = json.loads(p.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return data
    except (OSError, ValueError):
        pass
    return {}


def _cf_config() -> tuple[str, dict[str, str]]:
    creds = _load_theo_creds()
    base_url = os.environ.get("ISABI_RELEASE_API_URL", "").strip()
    if not base_url:
        relay_ws = str(creds.get("edgeRelayUrl") or "").strip()
        if relay_ws:
            http_base = re.sub(r"^wss://", "https://", relay_ws, flags=re.I)
            http_base = re.sub(r"^ws://", "http://", http_base, flags=re.I)
            http_base = re.sub(r"/ws/?$", "", http_base.rstrip("/"))
            base_url = f"{http_base}/release"
        else:
            base_url = DEFAULT_CF_RELEASE_URL
    base_url = base_url.rstrip("/")

    api_tok = os.environ.get("ISABI_RELEASE_API_TOKEN", "").strip()
    if api_tok:
        return base_url, {"Authorization": f"Bearer {api_tok}"}

    edge_key = (os.environ.get("THEO_EDGE_KEY", "") or str(creds.get("edgeAccessKey") or "")).strip()
    if edge_key:
        auth_tok = hashlib.sha256(f"theo-edge-v1:{edge_key}".encode("utf-8")).hexdigest()
        return base_url, {"Authorization": f"Bearer {auth_tok}"}

    cf_tok = os.environ.get("CLOUDFLARE_API_TOKEN", "").strip()
    cf_acct = os.environ.get("CLOUDFLARE_ACCOUNT_ID", "").strip()
    if cf_tok and cf_acct:
        return base_url, {
            "Authorization": f"Bearer {cf_tok}",
            "X-CF-Account-Id": cf_acct,
            "X-CF-Verify-Token": "1",
        }

    raise LockError(
        "Cannot authenticate to Cloudflare release coordinator: pair this PC (~/.theo/credentials.json) "
        "or set ISABI_RELEASE_API_TOKEN / CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID."
    )


def _cf_request(method: str, subpath: str, payload: dict | None = None, *, timeout: int = 20) -> dict:
    base_url, auth_headers = _cf_config()
    url = f"{base_url}{subpath}"
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
    headers = {
        "User-Agent": "ISABI-ReleaseLock/2.0",
        "Cache-Control": "no-store",
        **auth_headers,
    }
    if data is not None:
        headers["Content-Type"] = "application/json; charset=utf-8"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
        parsed = json.loads(raw) if raw else {}
        if not isinstance(parsed, dict) or not parsed.get("ok"):
            raise LockError(f"Cloudflare release coordinator error on {subpath}: {raw[:240]}")
        return parsed
    except urllib.error.HTTPError as exc:
        body = ""
        try:
            body = exc.read().decode("utf-8", errors="replace")
        except Exception:
            pass
        detail = body
        try:
            j = json.loads(body)
            if isinstance(j, dict) and j.get("error"):
                detail = str(j["error"])
        except Exception:
            pass
        if exc.code in (429, 500, 502, 503, 504):
            raise LockError(f"HTTP Error {exc.code} from Cloudflare release coordinator ({subpath}): {detail[:240]}") from None
        raise LockError(
            f"Cloudflare release coordinator rejected {subpath} (HTTP {exc.code}): {detail[:240]}"
        ) from None
    except (urllib.error.URLError, TimeoutError, socket.timeout, http.client.HTTPException, OSError) as exc:
        if isinstance(exc, ssl.SSLCertVerificationError) or isinstance(getattr(exc, "reason", None), ssl.SSLCertVerificationError):
            # Stays until someone fixes it (a proxy or an antivirus intercepting TLS): reported, never waited out.
            raise LockError(f"TLS certificate check failed for the Cloudflare release coordinator ({subpath}): "
                            f"{getattr(exc, 'reason', exc)}") from None
        raise LockError(
            f"URLError contacting Cloudflare release coordinator ({subpath}): {type(exc).__name__}: {exc}"
        ) from None
    except ValueError as exc:
        raise LockError(f"Invalid JSON from Cloudflare release coordinator ({subpath}): {exc}") from None


def _is_transient_lock_net_error(text: str) -> bool:
    return bool(_LOCK_NET_ERR_RE.search(text or ""))
LIVE_BASE = "https://isabisystems.com"
# Files compared between live, isabi origin/main and isabi-app origin/main (isabi path, isabi-app path, live path).
COMPARE_FILES = (
    ("app/sw.js", "sw.js", "/app/sw.js"),
    ("app/index.html", "index.html", "/app/index.html"),
    ("app/js/app.js", "js/app.js", None),
)


class LockError(Exception):
    """The lock is not ours to use, or could not be read; the message says what to do."""


# ------------------------------------------------------------------------------------------------------ git plumbing

def _git(args: list[str], cwd: Path, *, input_text: str | None = None, check: bool = True, timeout: int = 60):
    env = dict(os.environ)
    env.setdefault("GIT_TERMINAL_PROMPT", "0")
    for k, v in (("GIT_AUTHOR_NAME", "ISABI release lock"), ("GIT_AUTHOR_EMAIL", "release-lock@isabi.invalid")):
        env.setdefault(k, v)
        env.setdefault(k.replace("AUTHOR", "COMMITTER"), v)
    # stdin goes as bytes: in text mode Windows would turn "\n" into "\r\n" (a tree entry named "LOCK.json\r").
    try:
        rb = subprocess.run(["git", *args], cwd=str(cwd), input=(input_text or "").encode("utf-8"), capture_output=True,
                            timeout=timeout, env=env)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise LockError(f"git {' '.join(args[:3])} did not finish ({type(exc).__name__})") from None
    r = subprocess.CompletedProcess(rb.args, rb.returncode, rb.stdout.decode("utf-8", errors="replace"),
                                    rb.stderr.decode("utf-8", errors="replace"))
    if check and r.returncode != 0:
        raise LockError(f"git {' '.join(args[:3])} failed: {(r.stderr or r.stdout).strip()[:400]}")
    return r


def _now() -> dt.datetime:
    fixed = os.environ.get("ISABI_RELEASE_LOCK_NOW", "").strip()  # tests only
    if fixed:
        return dt.datetime.fromisoformat(fixed.replace("Z", "+00:00"))
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0)


def _iso(t: dt.datetime) -> str:
    return t.astimezone(dt.timezone.utc).isoformat().replace("+00:00", "Z")


def _parse_iso(s: str) -> dt.datetime | None:
    try:
        return dt.datetime.fromisoformat(str(s).replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None


_GIT_DIRS: dict[str, Path] = {}


def git_dir(cwd: Path = ISABI_ROOT) -> Path:
    key = str(Path(cwd).resolve())
    if key not in _GIT_DIRS:
        _GIT_DIRS[key] = Path(_git(["rev-parse", "--absolute-git-dir"], cwd).stdout.strip())
    return _GIT_DIRS[key]


def _current_branch(cwd: Path) -> str:
    r = _git(["symbolic-ref", "--quiet", "--short", "HEAD"], cwd, check=False, timeout=15)
    return r.stdout.strip() if r.returncode == 0 else ""


def _parse_cf_lock_payload(res: dict, *, ver_key: str = "version") -> tuple[str, dict]:
    info = res.get("lock")
    ver = str(res.get(ver_key) or res.get("version") or "")
    if info is None and not ver:
        return "", {}
    if not isinstance(info, dict) or not info.get("lockId") or not info.get("expiresAt") or not ver:
        raise LockError(
            "the release lock on Cloudflare Durable Object cannot be read (malformed LOCK payload); "
            "refusing to treat it as free."
        )
    return ver, info


def read_remote_lock(cwd: Path = ISABI_ROOT) -> tuple[str, dict]:
    """(version_or_sha, LOCK.json) of the lock, or ("", {}) when nobody holds it."""
    if _release_backend(cwd) == "cloudflare":
        res = _cf_request("GET", "/lock")
        return _parse_cf_lock_payload(res)
    r = _git(["fetch", "--no-tags", "--quiet", REMOTE, f"+{LOCK_REF}:{SEEN_REF}"], cwd, check=False, timeout=90)
    if r.returncode != 0:
        err = (r.stderr or r.stdout or "").lower()
        if "couldn't find remote ref" in err or "could not find remote ref" in err:
            _git(["update-ref", "-d", SEEN_REF], cwd, check=False)
            return "", {}
        raise LockError(f"cannot read the release lock from {REMOTE} ({(r.stderr or r.stdout).strip()[:300]}); "
                        "refusing to deploy without knowing who holds it")
    sha = _git(["rev-parse", SEEN_REF], cwd).stdout.strip()
    # Fail closed: a lock that exists but cannot be read is never treated as free.
    raw = _git(["cat-file", "blob", f"{sha}:LOCK.json"], cwd, check=False, timeout=90)
    try:
        info = json.loads(raw.stdout) if raw.returncode == 0 else None
    except ValueError:
        info = None
    if not isinstance(info, dict) or not info.get("lockId") or not info.get("expiresAt"):
        raise LockError(f"the release lock {sha[:7]} on {REMOTE} cannot be read ({(raw.stderr or 'bad LOCK.json').strip()[:200]}); "
                        "refusing to treat it as free. Check it with `git fetch origin refs/locks/release` and "
                        "`git show FETCH_HEAD:LOCK.json`; delete it only if it is broken: git push origin :refs/locks/release")
    return sha, info


def _write_remote_lock(new_info: dict | None, expected_old: str, cwd: Path, *, parent: str = "") -> tuple[bool, str]:
    """Atomic CAS on the release lock (Cloudflare DO or GitHub ref)."""
    if _release_backend(cwd) == "cloudflare":
        res = _cf_request("POST", "/lock/cas", {"expectedVersion": expected_old, "lock": new_info})
        return bool(res.get("swapped")), str(res.get("version") or "")
    if new_info is None:
        return _push_lock("", expected_old, cwd), ""
    commit = _make_lock_commit(new_info, cwd, parent=parent)
    return _push_lock(commit, expected_old, cwd), commit


def _make_lock_commit(info: dict, cwd: Path, parent: str = "") -> str:
    body = json.dumps(info, ensure_ascii=False, indent=1, sort_keys=True) + "\n"
    blob = _git(["hash-object", "-w", "--stdin"], cwd, input_text=body).stdout.strip()
    tree = _git(["mktree"], cwd, input_text=f"100644 blob {blob}\tLOCK.json\n").stdout.strip()
    args = ["commit-tree", tree, "-m", f"release lock: {info.get('holder', '?')} ({info.get('version') or 'no version'})"]
    if parent:
        args += ["-p", parent]
    return _git(args, cwd).stdout.strip()


def _push_lock(new_sha: str, expected_old: str, cwd: Path) -> bool:
    """Compare-and-swap on the remote ref. expected_old "" = the ref must not exist. new_sha "" = delete.

    Creating is a plain push (no force): a lock commit is an orphan, so it is never a fast-forward of an existing lock,
    and the server refuses the update when the ref exists (the update names the old value it expects). An empty
    --force-with-lease value is NOT used for this: it let a second session overwrite a held lock in the gate.
    Replacing and deleting use --force-with-lease with the exact sha this session read. The refspec carries NO "+":
    with "+" git forces the update and ignores a lease that does not match (a stale renew or takeover overwrote the
    other session's lock; fixed 2026-11-13). A matching lease by itself allows the non-fast-forward update."""
    if not expected_old and not new_sha:
        return False
    if not expected_old:
        args = ["push", "--porcelain", "--no-verify", REMOTE, f"{new_sha}:{LOCK_REF}"]
    else:
        spec = f"{new_sha}:{LOCK_REF}" if new_sha else f":{LOCK_REF}"
        args = ["push", "--porcelain", "--no-verify", f"--force-with-lease={LOCK_REF}:{expected_old}", REMOTE, spec]
    r = _git(args, cwd, check=False, timeout=90)
    return r.returncode == 0


def _contains(cwd: Path, sha: str, ref: str) -> bool:
    if not sha:
        return True
    r = _git(["merge-base", "--is-ancestor", sha, ref], cwd, check=False)
    return r.returncode == 0


def _fetch_main(cwd: Path) -> None:
    _git(["fetch", "--no-tags", "--quiet", REMOTE, "main"], cwd, timeout=120)


# ------------------------------------------------------------------------------------------------------ the token

def _token_path(cwd: Path) -> Path:
    return git_dir(cwd) / TOKEN_FILE


def read_token(cwd: Path = ISABI_ROOT) -> dict:
    p = _token_path(cwd)
    try:
        tok = json.loads(p.read_text(encoding="utf-8"))
        return tok if isinstance(tok, dict) else {}
    except (OSError, ValueError):
        return {}


def _write_token(cwd: Path, info: dict, sha: str) -> None:
    _token_path(cwd).write_text(json.dumps({"lockId": info["lockId"], "sha": sha, "holder": info.get("holder")}, indent=1) + "\n",
                                encoding="utf-8")
    _drop_pending(cwd, info["lockId"])


def _drop_token(cwd: Path) -> None:
    try:
        _token_path(cwd).unlink()
    except OSError:
        pass


# A lock write whose answer is lost (a dropped connection) may have landed. Each attempt leaves its own small file
# first, named by its random lockId, so the next read knows such a lock as this worktree's own (held_by_me) and renews
# it instead of waiting behind itself until it expires. Its own file per attempt: two commands started in the same
# worktree at the same moment never touch each other's, or the token of the one that won.
PENDING_PREFIX = "isabi-release-lock.pending-"
PENDING_KEEP_S = 24 * 3600
_LOCK_ID_RE = re.compile(r"^[0-9a-f]{32}$")


def _pending_path(cwd: Path, lock_id: str) -> Path | None:
    return git_dir(cwd) / f"{PENDING_PREFIX}{lock_id}.json" if _LOCK_ID_RE.match(str(lock_id or "")) else None


def _write_pending(cwd: Path, info: dict) -> None:
    p = _pending_path(cwd, info["lockId"])
    if p is None:
        return
    try:
        for old in p.parent.glob(f"{PENDING_PREFIX}*.json"):  # attempts that never landed
            if time.time() - old.stat().st_mtime > PENDING_KEEP_S:
                old.unlink()
    except OSError:
        pass
    p.write_text(json.dumps({"lockId": info["lockId"], "holder": info.get("holder"), "at": _iso(_now())}) + "\n", encoding="utf-8")


def _drop_pending(cwd: Path, lock_id: str) -> None:
    p = _pending_path(cwd, lock_id)
    try:
        if p is not None:
            p.unlink()
    except OSError:
        pass


def _is_pending(cwd: Path, lock_id: str) -> bool:
    p = _pending_path(cwd, lock_id)
    return p is not None and p.is_file()


# ------------------------------------------------------------------------------------------------------ lock logic

def is_expired(info: dict, grace_min: float = 0) -> bool:
    exp = _parse_iso(info.get("expiresAt", ""))
    return exp is None or exp + dt.timedelta(minutes=grace_min) <= _now()


def minutes_left(info: dict) -> float:
    exp = _parse_iso(info.get("expiresAt", ""))
    return 0.0 if exp is None else (exp - _now()).total_seconds() / 60


def held_by_me(info: dict, cwd: Path = ISABI_ROOT) -> bool:
    tok = read_token(cwd)
    lock_id = info.get("lockId")
    return bool(lock_id) and (tok.get("lockId") == lock_id or _is_pending(cwd, lock_id))


def last_deploy(info: dict) -> dict | None:
    """What is live under this lock: the latest deploy (a redeploy after a rebase supersedes the earlier ones)."""
    deps = [d for d in info.get("deployed") or [] if isinstance(d, dict) and d.get("sha")]
    return deps[-1] if deps else None


def _in(cwd: Path, sha: str, ref: str) -> bool:
    if _git(["cat-file", "-e", f"{sha}^{{commit}}"], cwd, check=False).returncode != 0:
        return False  # not even known here: certainly not part of ref
    return _contains(cwd, sha, ref)


def unpushed_deploys(info: dict, cwd: Path) -> list[dict]:
    """[the latest deploy] when its commit is not on origin/main (fetches main), else []."""
    last = last_deploy(info)
    if not last:
        return []
    _fetch_main(cwd)
    return [] if _in(cwd, last["sha"], f"{REMOTE}/main") else [last]


def _same_lock(now_sha: str, seen_sha: str) -> bool:
    return (now_sha or "") == (seen_sha or "")


def _resolve_poll_s(cwd: Path, poll_s: float | None, *, fallback: int = DEFAULT_POLL_S) -> float:
    if poll_s is not None:
        return max(1.0, float(poll_s))
    return float(CF_DEFAULT_POLL_S if _release_backend(cwd) == "cloudflare" else fallback)


def ci_acquire(cwd: Path, sha: str, *, wait_s: int = 600, poll_s: int | None = None, holder: str = "") -> tuple[bool, bool, str]:
    """For the push-to-main workflow: take the lock like any session, waiting up to wait_s for a session to finish
    (a session releases right after pushing main, so this is usually a minute or two), then record `sha` as the
    deploy. Returns (deploy?, fail the run?, message). The workflow then renews the lock just before going live and
    releases it at the end, so a session and the workflow can never deploy at the same time."""
    import time  # noqa: PLC0415

    eff_poll = _resolve_poll_s(cwd, poll_s)
    deadline = time.monotonic() + max(0, wait_s)
    last_msg = ""
    while True:
        try:
            lsha, info = read_remote_lock(cwd)
        except LockError as exc:
            if _is_transient_lock_net_error(str(exc)) and time.monotonic() < deadline:
                last_msg = str(exc).splitlines()[0]
                print(f"waiting for transient release lock error: {last_msg}", flush=True)
                time.sleep(eff_poll)
                continue
            raise  # a lock that cannot be read is never free: the run fails (main() turns this into fail=True)
        # mine: an earlier attempt of this run wrote the lock and lost the answer (acquire below then renews it).
        mine = bool(lsha) and held_by_me(info, cwd) and not is_expired(info)
        if mine or not lsha or is_expired(info, TAKEOVER_GRACE_MIN):
            last = last_deploy(info) if (lsha and not mine) else None
            if last and not (last["sha"] == sha or _in(cwd, last["sha"], sha)):
                return False, True, (f"release lock {describe(info)}: it expired with its latest deploy {last['sha'][:7]} "
                                     f"live and not part of {sha[:7]}; deploying would roll that work back. Get that work "
                                     "onto main (or take the lock over by hand), then re-run this workflow.")
            try:
                acquire(cwd, holder=holder or f"GitHub Actions {sha[:7]}", purpose="emergency deploy from the runner",
                        version=_worktree_shell_version(cwd), ttl_min=30, takeover=True, quiet=True, poll_s=eff_poll)
                got = True
            except LockError as exc:
                got, last_msg = False, str(exc)
                if _is_transient_lock_net_error(last_msg) and time.monotonic() < deadline:
                    print(f"waiting for transient release lock acquire error: {last_msg.splitlines()[0]}", flush=True)
                    time.sleep(eff_poll)
                    continue
                # A lost race leaves the lock changed. Unchanged (or still free) means this run cannot write the
                # lock at all (token, permissions, network): fail loudly instead of never deploying again.
                try:
                    cur_lsha = read_remote_lock(cwd)[0]
                except LockError as exc2:
                    if _is_transient_lock_net_error(str(exc2)) and time.monotonic() < deadline:
                        print(f"waiting for transient release lock check error: {str(exc2).splitlines()[0]}", flush=True)
                        time.sleep(eff_poll)
                        continue
                    return False, True, f"cannot take the release lock ({exc}; post-check: {exc2})"
                if _same_lock(cur_lsha, lsha):
                    target_name = "Cloudflare" if _release_backend(cwd) == "cloudflare" else LOCK_REF
                    return False, True, f"cannot take the release lock (the write to {target_name} failed): {exc}"
            if got:
                try:
                    claim_deploy(cwd, sha, "emergency deploy from the runner")
                    return True, False, f"release lock taken for {sha[:7]}"
                except LockError as exc:
                    try:
                        release(cwd, force=True, quiet=True)
                    except LockError:
                        pass
                    newer = "does not contain origin/main" in str(exc)
                    return False, not newer, (f"not deployed: {exc}" + (" (a newer push has its own run)" if newer else ""))
        else:
            last = last_deploy(info)
            if last and last["sha"] == sha:
                return False, False, f"release lock {describe(info)}: that session already deployed {sha[:7]}; nothing to do here"
            last_msg = f"release lock {describe(info)}"
        if time.monotonic() >= deadline:
            return False, False, (f"{last_msg}. Not deployed after waiting {wait_s // 60} min: that release is still "
                                  "running. Its holder deploys a commit that contains main (the deploy scripts refuse "
                                  "one behind main), or re-run this workflow once it is released.")
        print(f"waiting for the release lock: {last_msg}", flush=True)
        time.sleep(eff_poll)


def describe(info: dict) -> str:
    if not info:
        return "free"
    left = minutes_left(info)
    when = f"expires in {left:.0f} min" if left > 0 else f"EXPIRED {-left:.0f} min ago"
    deps = info.get("deployed") or []
    dep = f"; deployed {', '.join(str(d.get('sha', ''))[:7] + ' ' + str(d.get('what', '')) for d in deps)}" if deps else ""
    return (f"held by {info.get('holder', '?')} on {info.get('pc', '?')} ({info.get('version') or 'no version'}; "
            f"{info.get('purpose') or 'release'}; since {info.get('acquiredAt', '?')}; {when}){dep}")


def default_holder(cwd: Path) -> str:
    env = os.environ.get("ISABI_RELEASE_HOLDER", "").strip()
    return env or f"{socket.gethostname()}:{cwd}"


def acquire(cwd: Path = ISABI_ROOT, *, holder: str = "", version: str = "", purpose: str = "release",
            ttl_min: int = DEFAULT_TTL_MIN, takeover: bool = False, quiet: bool = False,
            wait_s: float = 0, poll_s: float | None = None) -> dict:
    eff_poll = _resolve_poll_s(cwd, poll_s)
    shown_wait = ""
    last_log: float | None = None
    app_repo = _prune_app_repo(cwd)
    branch_name = _current_branch(cwd)
    app_branch_name = _current_branch(app_repo) if app_repo is not None else ""
    deadline = (_mono() + max(0.0, float(wait_s))) if wait_s and float(wait_s) > 0 else None
    tried: list[str] = []  # lockIds this call tried to write and got no answer for

    while True:
        try:
            sha, info = read_remote_lock(cwd)
        except LockError as exc:
            if deadline is not None and _is_transient_lock_net_error(str(exc)) and _mono() < deadline:
                msg = str(exc).splitlines()[0]
                if not quiet and msg != shown_wait:
                    print(f"Release lock read hiccup ({msg[:180]}); retrying in {int(eff_poll)}s...", flush=True)
                    shown_wait = msg
                _sleep(min(eff_poll, max(0.0, deadline - _mono())))
                continue
            raise
        for lid in tried:  # an earlier attempt of this call that the lock does not show did not land
            if lid != (info or {}).get("lockId"):
                _drop_pending(cwd, lid)
        tried = [lid for lid in tried if lid == (info or {}).get("lockId")]
        if info and held_by_me(info, cwd):
            return renew(cwd, ttl_min=ttl_min, quiet=quiet, _seen=(sha, info))
        if sha and not is_expired(info, TAKEOVER_GRACE_MIN):
            desc = describe(info)
            if deadline is None:
                raise LockError(f"RELEASE LOCK: {desc}.\nWait for that release to finish (its session pushes main, then "
                                "runs `python build/release_lock.py release`), or ask the owner. Do not deploy around it.")
            rem = deadline - _mono()
            if rem <= 0:
                raise LockError(f"RELEASE LOCK: {desc}.\nStill held after waiting {int(wait_s)}s; run again with --wait-lock to keep waiting.")
            now_m = _mono()
            if not quiet and (desc != shown_wait or last_log is None or now_m - last_log >= 60):
                print(f"Waiting for release lock (polling every {int(eff_poll)}s, {int(rem)}s left): {desc}", flush=True)
                shown_wait, last_log = desc, now_m
            _sleep(min(eff_poll, max(0.0, rem)))
            continue
        if sha:
            # A grace period after expiry: another PC's clock may run ahead of the holder's.
            left_behind = unpushed_deploys(info, cwd)
            if left_behind and not takeover:
                lst = ", ".join(f"{d['sha'][:7]} ({d.get('what', '')})" for d in left_behind)
                raise LockError(f"RELEASE LOCK: {describe(info)}.\nIt expired, but it deployed {lst}, which is not on origin/main: "
                                "taking over now could roll that work back. Find that work (the holder's worktree or branch), "
                                "get it onto main, then run `python build/release_lock.py acquire --takeover --holder ...`.")
        now = _now()
        new = {
            "lockId": uuid.uuid4().hex,
            "holder": holder or default_holder(cwd),
            "pc": socket.gethostname(),
            "branch": branch_name,
            "worktree": str(cwd),
            "version": version,
            "purpose": purpose,
            "acquiredAt": _iso(now),
            "expiresAt": _iso(now + dt.timedelta(minutes=ttl_min)),
            "deployed": [],
        }
        if app_branch_name:
            new["appBranch"] = app_branch_name
        if sha:
            new["tookOverFrom"] = {k: info.get(k) for k in ("holder", "pc", "acquiredAt", "expiresAt", "deployed")}
        # Before the write (see PENDING_PREFIX): lockId is random, so the file matches only a write that really landed.
        _write_pending(cwd, new)
        tried.append(new["lockId"])
        try:
            ok_swap, commit = _write_remote_lock(new, sha, cwd)
        except LockError as exc:
            if deadline is not None and _is_transient_lock_net_error(str(exc)) and _mono() < deadline:
                msg_w = str(exc).splitlines()[0]
                if not quiet and msg_w != shown_wait:
                    print(f"Release lock write hiccup ({msg_w[:180]}); retrying in {int(eff_poll)}s...", flush=True)
                    shown_wait = msg_w
                _sleep(min(eff_poll, max(0.0, deadline - _mono())))
                continue
            raise
        if ok_swap:
            _write_token(cwd, new, commit)
            if not quiet:
                print(f"Release lock taken: {describe(new)}")
            return new
        _drop_pending(cwd, new["lockId"])  # the write was refused: that lock does not exist (the token is not touched)
        try:
            sha2, info2 = read_remote_lock(cwd)
        except LockError as exc2:
            if deadline is not None and _is_transient_lock_net_error(str(exc2)) and _mono() < deadline:
                msg2 = str(exc2).splitlines()[0]
                if not quiet and msg2 != shown_wait:
                    print(f"Release lock post-race read hiccup ({msg2[:180]}); retrying in {int(eff_poll)}s...", flush=True)
                    shown_wait = msg2
                _sleep(min(eff_poll, max(0.0, deadline - _mono())))
                continue
            raise
        if _same_lock(sha2, sha):
            raise LockError(f"RELEASE LOCK: could not write the lock ({LOCK_REF} on {REMOTE}, or the Cloudflare coordinator: "
                            f"{describe(info2) if sha2 else 'unchanged'}).")
        desc2 = describe(info2) if sha2 else "it changed while taking it"
        if deadline is not None and _mono() < deadline:
            if not quiet:
                print(f"Release lock race ({desc2}); retrying in {int(eff_poll)}s...", flush=True)
                shown_wait = desc2
            _sleep(min(eff_poll, max(0.0, deadline - _mono())))
            continue
        raise LockError(f"RELEASE LOCK: another session took it first: {desc2}.")


def renew(cwd: Path = ISABI_ROOT, *, ttl_min: int = DEFAULT_TTL_MIN, quiet: bool = False, deployed: dict | None = None,
          extra: dict | None = None, _seen: tuple[str, dict] | None = None) -> dict:
    """`extra` adds descriptive fields to the lock (release_batch.py: the batch's version, purpose and entries); it
    can never change who holds the lock, when it expires or what was deployed under it."""
    sha, info = _seen or read_remote_lock(cwd)
    if not sha or not held_by_me(info, cwd):
        raise LockError(f"RELEASE LOCK: this worktree does not hold it ({describe(info) if sha else 'nobody holds it'}).")
    new = dict(info)
    new.update({k: v for k, v in (extra or {}).items() if k not in ("lockId", "holder", "pc", "acquiredAt", "expiresAt", "deployed")})
    new["expiresAt"] = _iso(_now() + dt.timedelta(minutes=ttl_min))
    if deployed:
        new["deployed"] = [*(info.get("deployed") or []), deployed]
    ok_swap, commit = _write_remote_lock(new, sha, cwd, parent=sha)
    if not ok_swap:
        raise LockError("RELEASE LOCK: it changed on the remote while renewing it (taken over?); stop and run status.")
    _write_token(cwd, new, commit)
    if not quiet:
        print(f"Release lock renewed: {describe(new)}")
    return new


def release(cwd: Path = ISABI_ROOT, *, force: bool = False, quiet: bool = False) -> bool:
    sha, info = read_remote_lock(cwd)
    if not sha:
        _drop_token(cwd)
        if not quiet:
            print("Release lock: nobody holds it.")
        return True
    if not held_by_me(info, cwd):
        raise LockError(f"RELEASE LOCK: this worktree does not hold it ({describe(info)}); not releasing someone else's lock.")
    left = unpushed_deploys(info, cwd)
    if left and not force:
        lst = ", ".join(f"{d['sha'][:7]} ({d.get('what', '')})" for d in left)
        raise LockError(f"RELEASE LOCK: still held: the live deploy {lst} is not on origin/main. Push it to main "
                        "(git push origin HEAD:main), then release. If the push was refused and you rebased, the rebased "
                        "commit is not what is live: deploy the rebased HEAD again (it is recorded here), push, then "
                        "release. --force only if that deploy was rolled back on purpose.")
    ok_swap, _ = _write_remote_lock(None, sha, cwd)
    if not ok_swap:
        raise LockError("RELEASE LOCK: it changed on the remote while releasing it; run status.")
    _drop_token(cwd)
    _drop_pending(cwd, info.get("lockId", ""))
    if not quiet:
        print("Release lock released.")
        last = last_deploy(info)
        main_sha = _git(["rev-parse", f"{REMOTE}/main"], cwd, check=False).stdout.strip()
        if last and main_sha and main_sha != last["sha"]:
            print(f"NOTE: live is {last['sha'][:7]} but origin/main is {main_sha[:7]}, and a push to main no longer "
                  "deploys. Deploy origin/main from a PC: check it out, then python build/deploy_cloudflare.py "
                  "--pages-only (emergency only, no PC can deploy: GitHub, Actions, Run workflow on main with deploy "
                  "ticked).")
    return True


def require_release_lock(cwd: Path = ISABI_ROOT, *, purpose: str, bypass: bool = False,
                         holder: str = "", wait_s: float = 0, poll_s: float | None = None) -> dict | None:
    """For deploy scripts: hold the lock (taking it when free, renewing it when held here) or stop."""
    if bypass or os.environ.get("ISABI_RELEASE_LOCK", "").strip().lower() in ("off", "0", "no"):
        print("WARN: release lock bypassed (--no-release-lock / ISABI_RELEASE_LOCK=off): another session's live work can be rolled back.")
        return None
    try:
        if wait_s and float(wait_s) > 0:
            return acquire(cwd, holder=holder, purpose=purpose, version=_worktree_shell_version(cwd),
                           wait_s=wait_s, poll_s=poll_s)
        sha, info = read_remote_lock(cwd)
        if sha and held_by_me(info, cwd):
            return renew(cwd, ttl_min=DEFAULT_TTL_MIN, quiet=False, _seen=(sha, info))
        return acquire(cwd, holder=holder, purpose=purpose, version=_worktree_shell_version(cwd))
    except LockError as exc:
        print(f"ERROR: {exc}", file=sys.stderr, flush=True)
        raise SystemExit(2) from None


# ------------------------------------------------------------------ release tools pushed to isabi main during a batch
#
# Owner 2026-12-08: a session that works on the release tools themselves (build/ of isabi) waited up to 2.5 hours
# behind every Command Center release, because nothing but the leader may push to main while the lock is held.
# Nothing under build/ is served, staged into the Pages bundle (stage_pages_bundle.py refuses a bundle that holds a
# build/ folder) or bundled into Functions. So commits that change files under build/ and nothing else may reach
# isabi main while a batch is led, and the batch carries on:
#   - the leader's worktree is never moved. Every step of the batch, the deploy included, runs the tools the batch
#     itself was built and checked with; none of main's new files is read by it;
#   - the deploy goes out from the batch's own commit although main is ahead of it (TOOLS_DEPLOY_ENV, set by
#     release_batch.py lead for that one step): nothing that is live is on main only, so nothing is rolled back;
#   - right before its push the leader makes one merge commit, the batch's tree with main's version of exactly those
#     build/ files (never a merge by content: each must be a file the batch left as it was), main as second parent,
#     and pushes that commit. Main then holds the batch as it was deployed plus the other session's tools: the tree
#     it would hold had that push waited for the lock.
# `tools_only_plan` is the one rule for all of them: the push guard (may this push through while a batch is led?),
# the deploy (may this commit go live although main is ahead?) and the leader (what does the merge commit take?).
# The guard needs the leader's word that it carries such commits: the `carry` field a batch leader writes into the
# lock (the main the batch was built on, and the build/ files the batch itself changed). A lock without it (an older
# leader, a data-only release, a lock taken by hand) refuses the push as before.
TOOLS_CARRY_ENV = "ISABI_TOOLS_CARRY"            # "off": no such push is let through or carried (as before 2026-12-08)
TOOLS_DEPLOY_ENV = "ISABI_DEPLOY_CARRY_TOOLS"    # "1": set by release_batch.py lead for its deploy step alone
TOOLS_MAX_COMMITS = 20                           # more commits than this on main since the batch was built: not carried
TOOLS_MAX_PATHS = 60                             # ...or more files changed by them
TOOLS_CARRY_V = 1
_TOOLS_PATH_RE = re.compile(r"^build/(?:[A-Za-z0-9_][A-Za-z0-9_.-]*/)*[A-Za-z0-9_][A-Za-z0-9_.-]*$")
_APP_GATE_SCRIPT_RE = re.compile(r"^build/(?:[A-Za-z0-9_-]+/)*(?:verify|audit|check)_[A-Za-z0-9_.-]+\.(?:mjs|cjs|js|py)$")
_APP_CHECK_HELPER_RE = re.compile(r"^build/_[A-Za-z0-9_.-]+\.(?:mjs|cjs|js)$")
_APP_TOOL_TOKEN_RE = re.compile(r"[A-Za-z0-9_.-]{4,}")
_TOOLS_BLOB_MODES = ("100644", "100755")
_WINDOWS_DEVICE_NAMES = frozenset({"con", "prn", "aux", "nul", *(f"com{i}" for i in range(1, 10)), *(f"lpt{i}" for i in range(1, 10))})
_FULL_SHA_RE = re.compile(r"^[0-9a-f]{40,64}$")


def tools_carry_on(env: dict | None = None) -> bool:
    env = os.environ if env is None else env
    return str(env.get(TOOLS_CARRY_ENV) or "").strip().lower() not in ("off", "0", "no", "false")


def is_tools_path(path: str) -> bool:
    """A file under isabi's build/ folder (release tools and checks; never served, staged or bundled), by its name."""
    if not path or path != path.strip() or "\\" in path or ".." in path.split("/") or not _TOOLS_PATH_RE.match(path):
        return False
    # A name Windows cannot check out (it ends in a dot, or is a device name whatever its extension) would stop the
    # next batch at its checkout once it is on main: not a file this rule lets through.
    return not any(seg.endswith(".") or seg.split(".", 1)[0].lower() in _WINDOWS_DEVICE_NAMES for seg in path.split("/"))


def is_app_check_path(path: str) -> bool:
    """A check script or check JS helper under isabi-app's build/ folder, by its name."""
    if not path or path != path.strip() or "\\" in path or ".." in path.split("/"):
        return False
    if not (_APP_GATE_SCRIPT_RE.match(path) or _APP_CHECK_HELPER_RE.match(path)):
        return False
    return not any(seg.endswith(".") or seg.split(".", 1)[0].lower() in _WINDOWS_DEVICE_NAMES for seg in path.split("/"))


def extract_app_tool_tokens(raw: bytes) -> set[str]:
    """Linear O(N) identifier/filename token extraction from a non-check tool file."""
    return {m for m in _APP_TOOL_TOKEN_RE.findall(raw.decode("utf-8", errors="surrogateescape")) if "_" in m}


def _app_used_by_tools(cwd: Path, rev: str, paths: list[str], *, batch_tool_tokens: dict | None = None) -> str:
    """Empty string when no non-check file in `rev` (or `batch_tool_tokens`) names any of `paths`."""
    for path in paths:
        stem = path.rsplit("/", 1)[-1].rsplit(".", 1)[0]
        if len(stem) < 4:   # noqa: PLR2004
            return f"{path} has too short a name to tell who uses it"
        r = _git(["grep", "-l", "-z", "-I", "-F", "-e", stem, rev, "--", "build", "*.py", "*.mjs", "*.cjs"],
                 cwd, check=False, timeout=300)
        if r.returncode not in (0, 1):
            return f"who uses {path} could not be read"
        for hit in r.stdout.split("\0"):
            name = hit.partition(":")[2] if hit.startswith(rev + ":") else hit
            if name and name != path and not is_app_check_path(name):
                return f"{path} is named by {name}, which is not a check"
        if batch_tool_tokens:
            for t_file, t_list in sorted(batch_tool_tokens.items()):
                if t_file and t_file != path and not is_app_check_path(t_file) and any(stem in tok for tok in t_list):
                    return f"{path} is named by {t_file}, which is not a check"
    return ""


def app_checks_only_plan(
    cwd: Path,
    head: str,
    tip: str,
    *,
    batch_paths=None,
    batch_tool_tokens: dict | None = None,
    max_commits: int | None = None,
    max_paths: int | None = None,
) -> tuple[dict | None, str]:
    """What it takes for `head` to hold `tip` (isabi-app main as it is now): (plan, "") when every commit `head` lacks
    is a plain commit that changes checks or check JS helpers under build/ only, none referenced by a non-check tool,
    and none changed by the batch; (None, why) otherwise. Reads only; never raises."""
    eff_max_commits = TOOLS_MAX_COMMITS if max_commits is None else max_commits
    eff_max_paths = TOOLS_MAX_PATHS if max_paths is None else max_paths
    try:
        if not _FULL_SHA_RE.match(str(head or "")) or not _FULL_SHA_RE.match(str(tip or "")):
            return None, "the commits to compare could not be read"
        bases = _git(["merge-base", "--all", head, tip], cwd, check=False).stdout.split()
        if len(bases) != 1 or not _FULL_SHA_RE.match(bases[0]):
            return None, "isabi-app main and the batch do not share one common commit"
        base = bases[0]
        if batch_paths is not None and base != head:
            return None, "the push is not built on the main the batch being led was built on"
        r = _git(["rev-list", f"{head}..{tip}"], cwd, check=False)
        commits = r.stdout.split() if r.returncode == 0 else []
        if not commits or any(not _FULL_SHA_RE.match(c) for c in commits):
            return None, "the commits isabi-app main gained could not be read"
        shown = ", ".join(c[:7] for c in commits[:4]) + (", ..." if len(commits) > 4 else "")   # noqa: PLR2004
        if len(commits) > eff_max_commits:
            return None, f"isabi-app main gained {len(commits)} commits ({shown}): more than {eff_max_commits}"
        r = _git(["rev-list", "--min-parents=2", f"{head}..{tip}"], cwd, check=False)
        if r.returncode != 0 or r.stdout.strip():
            return None, f"isabi-app main gained a merge commit ({shown}): only plain commits of checks are carried"
        r = _git(["log", "--format=", "--name-only", "--no-renames", "-z", f"{head}..{tip}"], cwd, check=False)
        if r.returncode != 0:
            return None, "the files isabi-app main's new commits changed could not be read"
        touched = sorted({p.strip("\n") for p in r.stdout.split("\0") if p.strip("\n")})
        if not touched:
            return None, f"isabi-app main gained {len(commits)} commit(s) ({shown}) that name no file"
        other = [p for p in touched if not is_app_check_path(p)]
        if other:
            return None, (f"isabi-app main gained {len(commits)} commit(s) ({shown}) that change more than checks: "
                          f"{', '.join(other[:4])}{', ...' if len(other) > 4 else ''}")   # noqa: PLR2004
        if len(touched) > eff_max_paths:
            return None, f"isabi-app main's new commits ({shown}) change {len(touched)} files: more than {eff_max_paths}"
        theirs = None if batch_paths is None else {str(p) for p in batch_paths}
        if theirs is not None:
            clash = sorted(set(touched) & theirs)
            if clash:
                return None, f"isabi-app main and this batch both changed {clash[0]}"
        used = _app_used_by_tools(
            cwd,
            base if batch_paths is not None else head,
            touched,
            batch_tool_tokens=batch_tool_tokens if batch_paths is not None else None,
        )
        if used:
            return None, f"isabi-app main gained {len(commits)} commit(s) ({shown}) that change more than checks: {used}"
        if theirs is None:
            for tp in touched:
                tb, th = _tree_entry(cwd, base, tp), _tree_entry(cwd, head, tp)
                if tb is None or th is None:
                    return None, f"{tp} could not be read in isabi-app"
                if th != tb:
                    return None, f"isabi-app main and this batch both changed {tp}"
        r = _git(["diff-tree", "-r", "--no-renames", "--name-status", "-z", base, tip], cwd, check=False)
        if r.returncode != 0:
            return None, "isabi-app main could not be compared with the commit the batch was built on"
        fields = [f for f in r.stdout.split("\0") if f]
        if len(fields) % 2:
            return None, "isabi-app main's changes could not be read"
        changes: list[dict] = []
        for status, path in zip(fields[0::2], fields[1::2]):
            if status not in ("A", "M", "D") or path not in touched:
                return None, f"isabi-app main changed {path} in a way that is not carried ({status})"
            at_base, at_tip = _tree_entry(cwd, base, path), _tree_entry(cwd, tip, path)
            if at_base is None or at_tip is None:
                return None, f"{path} could not be read in isabi-app"
            if theirs is not None:
                both = path in theirs
            else:
                at_head = _tree_entry(cwd, head, path)
                if at_head is None:
                    return None, f"{path} could not be read in isabi-app"
                both = at_head != at_base
            if both:
                return None, f"isabi-app main and this batch both changed {path}"
            if status == "D":
                if at_tip != ("", "", ""):
                    return None, f"{path} could not be read in isabi-app"
                changes.append({"path": path, "mode": "", "oid": ""})
                continue
            if at_tip[1] != "blob" or at_tip[0] not in _TOOLS_BLOB_MODES:
                return None, f"{path} on isabi-app main is not a plain file"
            changes.append({"path": path, "mode": at_tip[0], "oid": at_tip[2]})
        if not changes:
            return None, f"isabi-app main gained {len(commits)} commit(s) ({shown}) and holds the same files as before them"
        r = _git(["ls-tree", "-r", "--name-only", "-z", head, "--", "build"], cwd, check=False)
        if r.returncode != 0:
            return None, "the build/ folder of the batch could not be read"
        by_fold: dict[str, set[str]] = {}
        for known in ([p for p in r.stdout.split("\0") if p] + sorted(theirs or ()) + sorted(touched)
                      + [c["path"] for c in changes if c["oid"]]):
            by_fold.setdefault(known.casefold(), set()).add(known)
        for c in changes:
            twins = by_fold.get(c["path"].casefold(), set()) - {c["path"]}
            if c["oid"] and twins:
                return None, f"{c['path']} on isabi-app main differs only in the case of its name from {sorted(twins)[0]}"
        return {"kind": "app", "base": base, "head": head, "tip": tip, "commits": commits, "changes": changes}, ""
    except LockError as exc:
        return None, f"isabi-app main could not be compared with the batch ({str(exc).splitlines()[0][:160]})"


def _tree_entry(cwd: Path, rev: str, path: str) -> tuple[str, str, str] | None:
    """(mode, type, oid) of exactly `path` in `rev`; ("", "", "") when it is not there; None when git could not say."""
    try:
        r = _git(["ls-tree", "-z", rev, "--", path], cwd, check=False)
    except LockError:
        return None
    if r.returncode != 0:
        return None
    for rec in r.stdout.split("\0"):
        meta, tab, name = rec.partition("\t")
        parts = meta.split()
        if tab and name == path and len(parts) == 3:   # noqa: PLR2004
            return parts[0], parts[1], parts[2]
    return "", "", ""


def tools_only_plan(cwd: Path, head: str, tip: str, *, batch_paths=None) -> tuple[dict | None, str]:
    """What it takes for `head` to hold `tip` (isabi main as it is now): (plan, "") when every commit `head` lacks is
    a plain commit that changes files under build/ and nothing else, and none of those files was changed by the batch;
    (None, why) otherwise. Reads only; never raises.
    `head` is the batch being led (its tree is compared with the common commit), or, with `batch_paths`, the main the
    batch was built on (the push guard: the batch's own tree is not at hand, so the leader's list in the lock says
    which build/ files the batch changed)."""
    try:
        if not _FULL_SHA_RE.match(str(head or "")) or not _FULL_SHA_RE.match(str(tip or "")):
            return None, "the commits to compare could not be read"
        bases = _git(["merge-base", "--all", head, tip], cwd, check=False).stdout.split()
        if len(bases) != 1 or not _FULL_SHA_RE.match(bases[0]):
            return None, "isabi main and the batch do not share one common commit"
        base = bases[0]
        if batch_paths is not None and base != head:
            return None, "the push is not built on the main the batch being led was built on"
        r = _git(["rev-list", f"{head}..{tip}"], cwd, check=False)
        commits = r.stdout.split() if r.returncode == 0 else []
        if not commits or any(not _FULL_SHA_RE.match(c) for c in commits):
            return None, "the commits isabi main gained could not be read"
        shown = ", ".join(c[:7] for c in commits[:4]) + (", ..." if len(commits) > 4 else "")   # noqa: PLR2004
        if len(commits) > TOOLS_MAX_COMMITS:
            return None, f"isabi main gained {len(commits)} commits ({shown}): more than {TOOLS_MAX_COMMITS}"
        r = _git(["rev-list", "--min-parents=2", f"{head}..{tip}"], cwd, check=False)
        if r.returncode != 0 or r.stdout.strip():
            return None, f"isabi main gained a merge commit ({shown}): only plain commits of release tools are carried"
        # Every file any of those commits touched, not only what differs at the end: a commit that changed a file that
        # ships and a later one that changed it back are not "tools only".
        r = _git(["log", "--format=", "--name-only", "--no-renames", "-z", f"{head}..{tip}"], cwd, check=False)
        if r.returncode != 0:
            return None, "the files isabi main's new commits changed could not be read"
        touched = sorted({p.strip("\n") for p in r.stdout.split("\0") if p.strip("\n")})
        if not touched:
            return None, f"isabi main gained {len(commits)} commit(s) ({shown}) that name no file"
        other = [p for p in touched if not is_tools_path(p)]
        if other:
            return None, (f"isabi main gained {len(commits)} commit(s) ({shown}) that change more than release tools under "
                          f"build/: {', '.join(other[:4])}{', ...' if len(other) > 4 else ''}")   # noqa: PLR2004
        if len(touched) > TOOLS_MAX_PATHS:
            return None, f"isabi main's new commits ({shown}) change {len(touched)} files: more than {TOOLS_MAX_PATHS}"
        r = _git(["diff-tree", "-r", "--no-renames", "--name-status", "-z", base, tip], cwd, check=False)
        if r.returncode != 0:
            return None, "isabi main could not be compared with the commit the batch was built on"
        fields = [f for f in r.stdout.split("\0") if f]
        if len(fields) % 2:
            return None, "isabi main's changes could not be read"
        theirs = None if batch_paths is None else {str(p) for p in batch_paths}
        changes: list[dict] = []
        for status, path in zip(fields[0::2], fields[1::2]):
            if status not in ("A", "M", "D") or path not in touched:
                return None, f"isabi main changed {path} in a way that is not carried ({status})"
            at_base, at_tip = _tree_entry(cwd, base, path), _tree_entry(cwd, tip, path)
            if at_base is None or at_tip is None:
                return None, f"{path} could not be read in isabi"
            if theirs is not None:
                both = path in theirs
            else:
                at_head = _tree_entry(cwd, head, path)
                if at_head is None:
                    return None, f"{path} could not be read in isabi"
                both = at_head != at_base
            if both:
                return None, f"isabi main and the batch being led both changed {path}"
            if status == "D":
                if at_tip != ("", "", ""):
                    return None, f"{path} could not be read in isabi"
                changes.append({"path": path, "mode": "", "oid": ""})
                continue
            if at_tip[1] != "blob" or at_tip[0] not in _TOOLS_BLOB_MODES:
                return None, f"{path} on isabi main is not a plain file"
            changes.append({"path": path, "mode": at_tip[0], "oid": at_tip[2]})
        if theirs is not None:
            # Also a file the batch changed that main's commits touched and put back: the leader's merge would take
            # main's version of nothing there, but "touched by both" is not for this guard to wave through.
            clash = sorted(set(touched) & theirs)
            if clash:
                return None, f"isabi main and the batch being led both changed {clash[0]}"
        if not changes:
            return None, f"isabi main gained {len(commits)} commit(s) ({shown}) and holds the same files as before them"
        # Two names that differ only in case are two files to git and one file in a Windows checkout: main's
        # build/Sync_app.py beside the batch's build/sync_app.py would pass every check above, and the next batch
        # would run whichever of the two the checkout happened to write. Never carried.
        r = _git(["ls-tree", "-r", "--name-only", "-z", head, "--", "build"], cwd, check=False)
        if r.returncode != 0:
            return None, "the build/ folder of the batch could not be read"
        by_fold: dict[str, set[str]] = {}
        for known in [p for p in r.stdout.split("\0") if p] + sorted(theirs or ()) + [c["path"] for c in changes if c["oid"]]:
            by_fold.setdefault(known.casefold(), set()).add(known)
        for c in changes:
            twins = by_fold.get(c["path"].casefold(), set()) - {c["path"]}
            if c["oid"] and twins:
                return None, f"{c['path']} on isabi main differs only in the case of its name from {sorted(twins)[0]}"
        return {"kind": "site", "base": base, "head": head, "tip": tip, "commits": commits, "changes": changes}, ""
    except LockError as exc:
        return None, f"isabi main could not be compared with the batch ({str(exc).splitlines()[0][:160]})"


def tools_only_ahead(cwd: Path, sha: str, ref: str) -> tuple[bool, str]:
    """Is `ref` (origin/main) ahead of `sha` by commits of release tools only (tools_only_plan)? (yes?, what was
    found). For the deploy of a batch being led: such a main holds nothing live that `sha` lacks."""
    try:
        tip = _git(["rev-parse", "--verify", "--quiet", f"{ref}^{{commit}}"], cwd, check=False).stdout.strip()
        head = _git(["rev-parse", "--verify", "--quiet", f"{sha}^{{commit}}"], cwd, check=False).stdout.strip()
    except LockError as exc:
        return False, str(exc).splitlines()[0][:200]
    plan, why = tools_only_plan(cwd, head, tip)
    if plan is None:
        return False, why
    return True, (f"{len(plan['commits'])} commit(s) of release tools under build/ "
                  f"({', '.join(c['path'] for c in plan['changes'][:4])}{', ...' if len(plan['changes']) > 4 else ''})")   # noqa: PLR2004


def deploy_carries_tools(env: dict | None = None) -> bool:
    """Did the batch leader ask for this deploy to go out although isabi main is ahead by release tools only?"""
    env = os.environ if env is None else env
    return tools_carry_on(env) and str(env.get(TOOLS_DEPLOY_ENV) or "").strip() == "1"


def claim_deploy(cwd: Path, sha: str, what: str, *, allow_behind: bool = False) -> dict:
    """Call right BEFORE a live upload. Proves this worktree still holds the lock (raises if it was lost or taken
    over), checks that `sha` contains the current origin/main (so nothing pushed since the lock was taken is rolled
    back), and writes `sha` into the lock as its latest deploy, so the lock cannot be released or taken over, and the
    push-to-main workflow will not deploy over it, until that commit is on main.
    A batch leader's deploy (TOOLS_DEPLOY_ENV) also goes out when origin/main is ahead of `sha` by commits of release
    tools only: see "release tools pushed to isabi main during a batch"."""
    rsha, info = read_remote_lock(cwd)
    if not rsha or not held_by_me(info, cwd):
        raise LockError(f"RELEASE LOCK: this worktree no longer holds it ({describe(info) if rsha else 'nobody holds it'}); "
                        "not going live. Run the deploy again (it takes the lock when free).")
    if not allow_behind:
        _fetch_main(cwd)
        if not _in(cwd, f"{REMOTE}/main", sha):
            tools_ok, tools_what = tools_only_ahead(cwd, sha, f"{REMOTE}/main") if deploy_carries_tools() else (False, "")
            if not tools_ok:
                raise LockError(f"RELEASE LOCK: {sha[:7]} does not contain origin/main "
                                f"({_git(['rev-parse', '--short', f'{REMOTE}/main'], cwd).stdout.strip()}): something reached main "
                                "since this release started. Not going live; rebase onto origin/main and deploy again."
                                + (f" (Not release tools only: {tools_what}.)" if tools_what else ""))
            print(f"Release lock: origin/main is ahead of {sha[:7]} by {tools_what}; nothing live is on main only, so "
                  "the deploy goes out and the leader merges them at its push.", flush=True)
    new = renew(cwd, quiet=True, deployed={"sha": sha, "what": what, "at": _iso(_now())}, _seen=(rsha, info))
    print(f"Release lock: {sha[:7]} recorded as the live deploy ({what}). After it: push main (isabi-app, then isabi), "
          "then `python build/release_lock.py release`.", flush=True)
    return new


def claim_deploy_or_exit(cwd: Path, sha: str, what: str, *, bypass: bool = False, allow_behind: bool = False) -> None:
    """claim_deploy for the deploy scripts: prints the reason and exits 2 instead of going live."""
    if bypass or os.environ.get("ISABI_RELEASE_LOCK", "").strip().lower() in ("off", "0", "no"):
        return
    try:
        claim_deploy(cwd, sha, what, allow_behind=allow_behind)
    except LockError as exc:
        print(f"ERROR: {exc}", file=sys.stderr, flush=True)
        raise SystemExit(2) from None


def _worktree_shell_version(cwd: Path) -> str:
    try:
        m = re.search(r"isabi-mfg-v([0-9][0-9.]*)", (cwd / "app" / "sw.js").read_text(encoding="utf-8", errors="replace")[:400])
        return f"v{m.group(1)}" if m else ""
    except OSError:
        return ""


# ------------------------------------------------------------------------------------------------------ status

def _git_bytes(cwd: Path, rev_path: str) -> bytes:
    r = subprocess.run(["git", "cat-file", "blob", rev_path], cwd=str(cwd), capture_output=True, timeout=60)
    return r.stdout if r.returncode == 0 else b""


_CF_BEACON_RE = re.compile(rb"\s*<script[^>]*static\.cloudflareinsights\.com[^>]*>\s*</script>")


def _served_id(path: str, data: bytes) -> str:
    """Identity of a file as a browser gets it: Cloudflare adds its Web Analytics beacon to HTML (and drops the last
    newline), so HTML is compared without the beacon, a BOM or trailing whitespace. Other files byte for byte."""
    if path.endswith(".html"):
        data = _CF_BEACON_RE.sub(b"", data.removeprefix(b"\xef\xbb\xbf")).rstrip()
    return hashlib.sha1(data).hexdigest()


def _tree_blob(cwd: Path, ref: str, path: str) -> str:
    r = _git(["ls-tree", ref, "--", path], cwd, check=False)
    parts = r.stdout.split()
    return parts[2] if len(parts) >= 3 else ""


def _shell_in(cwd: Path, ref: str, path: str) -> str:
    r = _git(["cat-file", "blob", f"{ref}:{path}"], cwd, check=False)
    m = re.search(r"isabi-mfg-v([0-9][0-9.]*)", r.stdout[:400])
    return m.group(1) if m else "?"


def _live_bytes(path: str) -> bytes | None:
    try:
        req = urllib.request.Request(f"{LIVE_BASE}{path}?release-lock={int(_now().timestamp())}",
                                     headers={"User-Agent": "ISABI-ReleaseLock/1.0", "Cache-Control": "no-cache"})
        with urllib.request.urlopen(req, timeout=20) as resp:
            return resp.read()
    except Exception:
        return None


def mains_and_live(cwd: Path = ISABI_ROOT) -> dict:
    """Shell versions and file identity of live, isabi origin/main and isabi-app origin/main."""
    app_repo = cwd.parent / "isabi-app"
    if not (app_repo / ".git").exists():
        app_repo = Path.home() / "bhfirms" / "isabi-app"
    _fetch_main(cwd)
    have_app = (app_repo / ".git").exists()
    if have_app:
        _git(["fetch", "--no-tags", "--quiet", REMOTE, "main"], app_repo, check=False, timeout=120)
    out: dict = {
        "isabi_main": _git(["rev-parse", "--short", f"{REMOTE}/main"], cwd).stdout.strip(),
        "isabi_main_shell": _shell_in(cwd, f"{REMOTE}/main", "app/sw.js"),
        "isabi_app_main": _git(["rev-parse", "--short", f"{REMOTE}/main"], app_repo, check=False).stdout.strip() if have_app else "",
        "isabi_app_main_shell": _shell_in(app_repo, f"{REMOTE}/main", "sw.js") if have_app else "?",
        "files": [],
    }
    live_sw = _live_bytes("/app/sw.js")
    m = re.search(rb"isabi-mfg-v([0-9][0-9.]*)", live_sw or b"")
    out["live_shell"] = m.group(1).decode() if m else "?"
    for ip, ap, lp in COMPARE_FILES:
        row = {"file": ip, "isabi_main": _tree_blob(cwd, f"{REMOTE}/main", ip)}
        if have_app:
            row["isabi_app_main"] = _tree_blob(app_repo, f"{REMOTE}/main", ap)
            row["synced_match"] = row["isabi_main"] == row["isabi_app_main"]
            if not row["synced_match"] and row["isabi_main"] and row["isabi_app_main"]:
                site_blob = _git_bytes(cwd, f"{REMOTE}/main:{ip}") or b""
                app_blob = _git_bytes(app_repo, f"{REMOTE}/main:{ap}") or b""
                if ip.endswith(".js") and site_blob.startswith(b"/* isabi-sync sha256:"):
                    want_hdr = f"/* isabi-sync sha256:{hashlib.sha256(b'js-v1:' + app_blob).hexdigest()} */\n".encode("ascii")
                    row["synced_match"] = site_blob.startswith(want_hdr)
                elif ip == "app/index.html" and app_blob:
                    want_tag = f"<!-- isabi-sync-src sha256:{hashlib.sha256(app_blob.replace(b'\r\n', b'\n')).hexdigest()} -->".encode("ascii")
                    row["synced_match"] = want_tag in site_blob
                elif ip == "app/sw.js" and app_blob:
                    want_tag = f"/* isabi-sync-src sha256:{hashlib.sha256(app_blob.replace(b'\r\n', b'\n')).hexdigest()} */".encode("ascii")
                    row["synced_match"] = want_tag in site_blob
        if lp:
            data = live_sw if lp == "/app/sw.js" else _live_bytes(lp)
            row["live"] = _served_id(ip, data) if data is not None else ""
            row["live_vs_main"] = bool(data is not None and row["live"] == _served_id(ip, _git_bytes(cwd, f"{REMOTE}/main:{ip}")))
        out["files"].append(row)
    mains_match = all(not have_app or r.get("synced_match", r["isabi_main"] == r.get("isabi_app_main")) for r in out["files"])
    live_match = all(("live" not in r) or r["live_vs_main"] for r in out["files"])
    out["mains_match"] = mains_match
    out["live_matches_isabi_main"] = live_match
    return out


def cmd_status(cwd: Path, as_json: bool) -> int:
    sha, info = read_remote_lock(cwd)
    mine = bool(sha) and held_by_me(info, cwd)
    try:
        ml = mains_and_live(cwd)
    except LockError as exc:
        ml = {"error": str(exc)}
    if as_json:
        print(json.dumps({"lock": info if sha else None, "lock_sha": sha, "held_here": mine, **ml}, indent=1))
        return 0
    print(f"Release lock: {describe(info) if sha else 'free'}{' (this worktree)' if mine else ''}")
    if "error" in ml:
        print(f"Live vs mains: not checked ({ml['error']})")
        return 0
    print(f"Live shell v{ml['live_shell']} | isabi main {ml['isabi_main']} v{ml['isabi_main_shell']} | "
          f"isabi-app main {ml['isabi_app_main'] or '-'} v{ml['isabi_app_main_shell']}")
    for r in ml["files"]:
        bits = [f"isabi {r['isabi_main'][:7] or '-'}"]
        if "isabi_app_main" in r:
            bits.append(f"isabi-app {r['isabi_app_main'][:7] or '-'}")
        if "live" in r:
            bits.append("live = isabi main" if r["live_vs_main"] else ("live DIFFERS" if r["live"] else "live unreadable"))
        print(f"  {r['file']}: " + ", ".join(bits))
    print("Both mains carry the same shell." if ml["mains_match"] else
          "MISMATCH: isabi main does not carry isabi-app main's shell (sync_app.py + commit + push pending, or a rollback).")
    print("Live serves isabi main." if ml["live_matches_isabi_main"] else
          "MISMATCH: live is not isabi main (a deploy not pushed to main, a rollback, or a deploy in progress).")
    return 0


# ------------------------------------------------------------------------------------------------------ prune wt/*

def _prune_app_repo(cwd: Path) -> Path | None:
    """Resolve sibling `isabi-app` checkout without falling back across unrelated temp directories."""
    for name in ("isabi-app", "mfg-web"):
        cand = cwd.parent / name
        if (cand / ".git").exists():
            return cand
    home_isabi = (Path.home() / "bhfirms" / "isabi").resolve()
    home_app = Path.home() / "bhfirms" / "isabi-app"
    if cwd.resolve() == home_isabi and (home_app / ".git").exists():
        return home_app
    return None


def _protected_worktree_branches(repo: Path) -> set[str]:
    """Protect `wt/*` branches currently checked out with dirty edits or ahead/unpushed commits."""
    protected: set[str] = set()
    r = _git(["worktree", "list", "--porcelain"], repo, check=False, timeout=30)
    if r.returncode != 0:
        return protected
    cur_path = None
    cur_branch = ""
    blocks: list[tuple[Path, str]] = []
    for ln in r.stdout.splitlines():
        if not ln.strip():
            if cur_path is not None and cur_branch:
                blocks.append((cur_path, cur_branch))
            cur_path, cur_branch = None, ""
        elif ln.startswith("worktree "):
            cur_path = Path(ln[9:].strip())
        elif ln.startswith("branch "):
            cur_branch = ln[7:].strip()
    if cur_path is not None and cur_branch:
        blocks.append((cur_path, cur_branch))

    for wt_path, full_ref in blocks:
        if not full_ref.startswith("refs/heads/wt/") or not wt_path.exists():
            continue
        short_b = full_ref[len("refs/heads/"):]
        st = _git(["status", "--porcelain", "--untracked-files=no"], wt_path, check=False, timeout=30)
        if st.returncode != 0 or st.stdout.strip():
            protected.add(short_b)
            continue
        h_sha = _git(["rev-parse", "-q", "--verify", "HEAD"], wt_path, check=False).stdout.strip()
        r_sha = _git(["rev-parse", "-q", "--verify", f"refs/remotes/{REMOTE}/{short_b}"], repo, check=False).stdout.strip()
        if h_sha and r_sha and h_sha != r_sha:
            protected.add(short_b)
    return protected


def _read_queue_details(
    cwd: Path, locked_batch_ids: set[str] | None = None
) -> tuple[set[tuple[str, str]], set[tuple[str, str, str]], set[tuple[str, str]], set[tuple[str, str]]]:
    """Read queue entries (Cloudflare DO or `refs/release-queue/*`) directly without importing `release_batch.py`.
    Returns (protected, shipped, fresh_heartbeat, batch_locked)."""
    protected: set[tuple[str, str]] = set()
    shipped: set[tuple[str, str, str]] = set()
    fresh_heartbeat: set[tuple[str, str]] = set()
    batch_locked: set[tuple[str, str]] = set()
    batch_ids = set(locked_batch_ids or ())
    now_dt = _now()

    def _consume_entry(entry: object) -> None:
        if not isinstance(entry, dict):
            return
        eid = str(entry.get("id") or "")
        state = entry.get("state")
        hb_dt = _parse_iso(str(entry.get("seenAt") or entry.get("queuedAt") or ""))
        is_fresh = hb_dt is not None and (now_dt - hb_dt).total_seconds() <= STALLED_QUEUE_HEARTBEAT_MIN * 60
        for kind, repo_label in (("app", "isabi-app"), ("site", "isabi")):
            part = entry.get(kind)
            if not isinstance(part, dict):
                continue
            branch = str(part.get("branch") or "").removeprefix("origin/").removeprefix("refs/heads/")
            psha = str(part.get("sha") or "")
            if not branch:
                continue
            if eid and eid in batch_ids:
                batch_locked.add((repo_label, branch))
            if state in ("waiting", "left_out"):
                protected.add((repo_label, branch))
                if is_fresh:
                    fresh_heartbeat.add((repo_label, branch))
            elif state == "shipped" and psha:
                shipped.add((repo_label, branch, psha))

    if _release_backend(cwd) == "cloudflare":
        try:
            res = _cf_request("GET", "/queue")
        except LockError as exc:
            raise LockError(f"cannot inspect release queue before pruning ({exc})") from None
        for item in res.get("entries") or []:
            if isinstance(item, dict):
                _consume_entry(item.get("entry"))
        return protected, shipped, fresh_heartbeat, batch_locked

    r = _git(["fetch", "--no-tags", "--quiet", "--prune", REMOTE, f"+{QUEUE_NS}/*:{QUEUE_SEEN_NS}/*"],
             cwd, check=False, timeout=90)
    if r.returncode != 0:
        err = (r.stderr or r.stdout or "").lower()
        if "couldn't find remote ref" not in err and "could not find remote ref" not in err:
            raise LockError(f"cannot inspect release queue before pruning ({(r.stderr or r.stdout).strip()[:240]})")
        return protected, shipped, fresh_heartbeat, batch_locked
    refs = _git(["for-each-ref", "--format=%(refname) %(objectname)", f"{QUEUE_SEEN_NS}/"], cwd, check=False).stdout
    try:
        for ln in refs.splitlines():
            parts = ln.strip().split(maxsplit=1)
            if len(parts) != 2:
                continue
            sha = parts[1]
            raw = _git(["cat-file", "blob", f"{sha}:ENTRY.json"], cwd, check=False)
            if raw.returncode != 0:
                continue
            try:
                entry = json.loads(raw.stdout)
            except ValueError:
                continue
            _consume_entry(entry)
    finally:
        for ln in refs.splitlines():
            ref = ln.strip().split(maxsplit=1)[0]
            if ref.startswith(QUEUE_SEEN_NS + "/"):
                _git(["update-ref", "-d", ref], cwd, check=False)
    return protected, shipped, fresh_heartbeat, batch_locked


def _read_queue_for_prune(cwd: Path) -> tuple[set[tuple[str, str]], set[tuple[str, str, str]]]:
    protected, shipped, _fresh, _bl = _read_queue_details(cwd)
    return protected, shipped


def _locked_branch_refs(
    lock_sha: str, lock_info: dict, batch_locked: set[tuple[str, str]] | None = None
) -> set[tuple[str, str]]:
    """Branches protected by a currently active (unexpired) release lock."""
    locked_refs: set[tuple[str, str]] = set()
    if not (lock_sha and lock_info and not is_expired(lock_info, 0)):
        return locked_refs
    if batch_locked:
        locked_refs.update(batch_locked)
    for item in lock_info.get("entries") or []:
        if isinstance(item, dict):
            for kind, rlbl in (("app", "isabi-app"), ("site", "isabi")):
                b = str((item.get(kind) or {}).get("branch") or "").removeprefix("origin/").removeprefix("refs/heads/")
                if b:
                    locked_refs.add((rlbl, b))
    lock_b = str(lock_info.get("branch") or "").removeprefix("origin/").removeprefix("refs/heads/")
    app_b = str(lock_info.get("appBranch") or "").removeprefix("origin/").removeprefix("refs/heads/")
    if lock_b:
        locked_refs.add(("isabi", lock_b))
    if app_b:
        locked_refs.add(("isabi-app", app_b))
    return {x for x in locked_refs if x[1]}


_SHELL_BUMP_SUBJECT_RE = re.compile(r"^\ufeff?v\d+\.\d+\.\d+:\s*shell version\b", re.IGNORECASE)


def _main_history_index(repo: Path, main_ref: str, limit: int = 600) -> tuple[str, set[str]]:
    """Recent main commit messages and normalized subjects (single fast git-log call)."""
    r = _git(["log", main_ref, "--format=%B%x00", "-n", str(limit)], repo, check=False, timeout=60)
    if r.returncode != 0 or not r.stdout:
        return "", set()
    main_subjects: set[str] = set()
    chunks = r.stdout.split("\x00")
    for ch in chunks:
        for ln in ch.splitlines():
            s = ln.lstrip("\ufeff").strip()
            if s:
                main_subjects.add(s)
                break
    return r.stdout.replace("\x00", "\n"), main_subjects


def _is_patch_equivalent(repo: Path, main_ref: str, sha: str) -> bool:
    """True when `git cherry <main> <sha>` reports zero unapplied commits (cleanly cherry-picked/rebased)."""
    r = _git(["cherry", main_ref, sha], repo, check=False, timeout=60)
    if r.returncode != 0:
        return False
    return not any(ln.startswith("+ ") for ln in r.stdout.splitlines() if ln.strip())


def _is_rebased_by_subjects(repo: Path, main_ref: str, sha: str, main_subjects: set[str]) -> bool:
    """True when every non-shell-bump commit subject on the branch already appears verbatim on main."""
    if not main_subjects:
        return False
    mb = _git(["merge-base", main_ref, sha], repo, check=False, timeout=30)
    base_sha = (mb.stdout or "").strip()
    if mb.returncode != 0 or not base_sha:
        return False
    lg = _git(["log", f"{base_sha}..{sha}", "--format=%s"], repo, check=False, timeout=30)
    if lg.returncode != 0:
        return False
    substantive = [
        ln.lstrip("\ufeff").strip()
        for ln in lg.stdout.splitlines()
        if ln.lstrip("\ufeff").strip() and not _SHELL_BUMP_SUBJECT_RE.match(ln.lstrip("\ufeff").strip())
    ]
    return bool(substantive) and all(s in main_subjects for s in substantive)


def _is_generated_only(repo: Path, main_ref: str, sha: str, *, repo_label: str = "") -> bool:
    """True when a branch's only unshipped diffs are generated build/sync files and all source files match main."""
    mb = _git(["merge-base", main_ref, sha], repo, check=False, timeout=30)
    base_sha = (mb.stdout or "").strip()
    if mb.returncode != 0 or not base_sha:
        return False
    ch = _git(["diff", "--name-only", base_sha, sha], repo, check=False, timeout=30)
    if ch.returncode != 0:
        return False
    changed = [ln.strip() for ln in ch.stdout.splitlines() if ln.strip()]
    if not changed:
        return True
    non_gen = [
        p for p in changed
        if p not in _PURE_GENERATED_PATHS
        and not (p.startswith("js/seed_demo_") and p.endswith(".json"))
        and not (repo_label == "isabi" and p.startswith("app/"))
    ]
    if not non_gen:
        return True
    dq = _git(["diff", "--quiet", main_ref, sha, "--", *non_gen], repo, check=False, timeout=30)
    return dq.returncode == 0


def _branch_shipped_reason(
    repo: Path,
    main_ref: str,
    branch: str,
    sha: str,
    *,
    repo_label: str,
    shipped_queue: set[tuple[str, str, str]],
    main_text: str,
    main_subjects: set[str] = frozenset(),
    check_stalled_heuristics: bool = False,
    merged_shas: set[str] | None = None,
) -> str:
    """Return non-empty reason if `branch` (`sha`) has already landed on `main_ref`."""
    if (sha in merged_shas) if merged_shas is not None else _contains(repo, sha, main_ref):
        return "merged"
    if (repo_label, branch, sha) in shipped_queue:
        return "shipped_queue"
    if sha and f"{branch} {sha[:7]}" in main_text:
        return "batch_commit"
    if _is_patch_equivalent(repo, main_ref, sha):
        return "patch_equivalent"
    if check_stalled_heuristics:
        if re.search(rf"(?<![\w/-]){re.escape(branch)}(?![\w/-])", main_text):
            return "main_commit_trail"
        if _is_rebased_by_subjects(repo, main_ref, sha, main_subjects):
            return "rebased_on_main"
        if _is_generated_only(repo, main_ref, sha, repo_label=repo_label):
            return "generated_only"
    return ""


_WT_BRANCH_RE = re.compile(r"^wt/[A-Za-z0-9._/-]+$")
_FULL_HEX40_RE = re.compile(r"^[0-9a-f]{40}$")
_SHORT_HEX_RE = re.compile(r"^[0-9a-f]{4,39}$")


def _normalize_wt_branch(branch: str, remote: str = REMOTE) -> str:
    """Normalize a `wt/*` branch name and reject unsafe, empty, or non-`wt/` refs."""
    b = str(branch or "").strip()
    for pfx in (f"refs/remotes/{remote}/", f"{remote}/", "refs/remotes/origin/", "origin/", "refs/heads/"):
        if b.startswith(pfx):
            b = b[len(pfx):]
    if (
        not b
        or not _WT_BRANCH_RE.match(b)
        or ".." in b
        or "//" in b
        or "@{" in b
        or b.startswith(("/", "."))
        or b.endswith(("/", ".", ".lock"))
        or any(seg.startswith(".") or seg.endswith(".lock") for seg in b.split("/"))
    ):
        return ""
    return b


def _resolve_commit_oid(repo: Path, sha: str) -> str:
    """Return lowercase 40-hex commit OID for `sha`, resolving short hashes via git if needed."""
    s = str(sha or "").strip().lower()
    if _FULL_HEX40_RE.fullmatch(s):
        return s
    if _SHORT_HEX_RE.fullmatch(s):
        r = _git(["rev-parse", "-q", "--verify", f"{s}^{{commit}}"], repo, check=False, timeout=15)
        full = (r.stdout or "").strip().lower()
        if r.returncode == 0 and _FULL_HEX40_RE.fullmatch(full):
            return full
    return ""


def _merged_wt_shas(repo: Path, main_ref: str) -> set[str] | None:
    """Return all `origin/wt/*` commit OIDs merged into `main_ref` in a single git call."""
    r = _git(
        ["for-each-ref", f"--merged={main_ref}", "--format=%(objectname)", f"refs/remotes/{REMOTE}/wt/"],
        repo,
        check=False,
        timeout=30,
    )
    if r.returncode != 0:
        return None
    return {ln.strip() for ln in r.stdout.splitlines() if ln.strip()}


def delete_remote_wt_branches(
    repo: Path,
    targets: list[tuple[str, str]],
    *,
    remote: str = REMOTE,
    mirror_github: bool = True,
    chunk_size: int = 40,
) -> dict[str, list[str]]:
    """Batch-delete `wt/*` branches on `remote` with `--force-with-lease` and mirror to `github`."""
    dedup: dict[str, str] = {}
    for raw_b, raw_sha in targets:
        b = _normalize_wt_branch(raw_b, remote)
        if not b:
            continue
        oid = _resolve_commit_oid(repo, raw_sha)
        if oid:
            dedup[b] = oid
    if not dedup:
        return {"deleted": [], "skipped_moved": []}

    ordered = sorted(dedup.items())
    step = max(1, int(chunk_size))
    push_env = {
        **os.environ,
        "THEO_GIT_MIRROR_ACTIVE": "1",
        "GIT_TERMINAL_PROMPT": "0",
        "GCM_INTERACTIVE": "never",
    }

    def _delete_tracking_refs(rem: str, branches: list[str]) -> None:
        if not branches:
            return
        cmds = "".join(f"delete refs/remotes/{rem}/{b}\n" for b in branches)
        _git(["update-ref", "--stdin"], repo, input_text=cmds, check=False, timeout=30)

    def _push_delete_chunk(
        rem: str,
        chunk: list[tuple[str, str]],
        *,
        strict: bool,
    ) -> tuple[list[tuple[str, str]], list[tuple[str, str]], str]:
        args = [
            "git",
            "push",
            "--no-verify",
            rem,
            *[f"--force-with-lease=refs/heads/{b}:{sha}" for b, sha in chunk],
            *[f":refs/heads/{b}" for b, _ in chunk],
        ]
        try:
            dp = subprocess.run(
                args,
                cwd=str(repo),
                env=push_env,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=90,
                check=False,
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            err = f"{type(exc).__name__}: {exc}"[:240]
            if strict:
                raise LockError(f"failed to delete wt/* on {rem}: {err}") from None
            return [], [], err

        if dp.returncode == 0:
            _delete_tracking_refs(rem, [b for b, _ in chunk])
            return list(chunk), [], ""

        try:
            ls = subprocess.run(
                ["git", "ls-remote", "--heads", rem, *[f"refs/heads/{b}" for b, _ in chunk]],
                cwd=str(repo),
                env=push_env,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=45,
                check=False,
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            err = (dp.stderr or dp.stdout or f"{type(exc).__name__}: {exc}").strip()[:240]
            if strict:
                raise LockError(f"failed to verify wt/* delete on {rem}: {err}") from None
            return [], [], err

        if ls.returncode != 0:
            err = (dp.stderr or dp.stdout or ls.stderr or f"exit {dp.returncode}").strip()[:240]
            if strict:
                raise LockError(f"failed to delete wt/* on {rem}: {err}")
            return [], [], err

        live_heads: dict[str, str] = {}
        for ln in (ls.stdout or "").splitlines():
            parts = ln.split()
            if len(parts) >= 2 and parts[1].startswith("refs/heads/"):
                live_heads[parts[1][len("refs/heads/"):]] = parts[0].lower()

        chunk_deleted: list[tuple[str, str]] = []
        chunk_moved: list[tuple[str, str]] = []
        still_same: list[str] = []
        for b, sha in chunk:
            live_sha = live_heads.get(b, "")
            if not live_sha:
                chunk_deleted.append((b, sha))
            elif live_sha != sha:
                chunk_moved.append((b, live_sha))
            else:
                still_same.append(b)
        _delete_tracking_refs(rem, [b for b, _ in chunk_deleted])
        if still_same:
            err = (dp.stderr or dp.stdout or f"exit {dp.returncode}").strip()[:240]
            if strict:
                raise LockError(f"failed to delete {still_same[0]} on {rem}: {err}")
            return chunk_deleted, chunk_moved, err
        return chunk_deleted, chunk_moved, ""

    deleted_pairs: list[tuple[str, str]] = []
    skipped_moved: list[str] = []
    try:
        for i in range(0, len(ordered), step):
            c_del, c_moved, _err = _push_delete_chunk(remote, ordered[i : i + step], strict=True)
            deleted_pairs.extend(c_del)
            skipped_moved.extend(b for b, _ in c_moved)
    finally:
        if mirror_github and deleted_pairs and remote == "origin":
            gh_r = _git(["remote", "get-url", "github"], repo, check=False, timeout=15)
            or_r = _git(["remote", "get-url", "origin"], repo, check=False, timeout=15)
            gh_url = (gh_r.stdout or "").strip() if gh_r.returncode == 0 else ""
            or_url = (or_r.stdout or "").strip() if or_r.returncode == 0 else ""
            if gh_url and gh_url.rstrip("/") != or_url.rstrip("/"):
                gh_deleted_names: set[str] = set()
                gh_moved_retry: list[tuple[str, str]] = []
                gh_skipped_names: set[str] = set()
                gh_errors: list[str] = []
                main_ref = f"refs/remotes/{remote}/main"
                for i in range(0, len(deleted_pairs), step):
                    g_del, g_moved, g_err = _push_delete_chunk("github", deleted_pairs[i : i + step], strict=False)
                    gh_deleted_names.update(b for b, _ in g_del)
                    for b, live_sha in g_moved:
                        if _in(repo, live_sha, main_ref):
                            gh_moved_retry.append((b, live_sha))
                        else:
                            gh_skipped_names.add(b)
                    if g_err:
                        gh_errors.append(g_err)
                for i in range(0, len(gh_moved_retry), step):
                    g_del, g_moved2, g_err = _push_delete_chunk("github", gh_moved_retry[i : i + step], strict=False)
                    gh_deleted_names.update(b for b, _ in g_del)
                    gh_skipped_names.update(b for b, _ in g_moved2)
                    if g_err:
                        gh_errors.append(g_err)
                unmirrored = [(b, sha) for b, sha in deleted_pairs if b not in gh_deleted_names and b not in gh_skipped_names]
                if unmirrored:
                    err_msg = gh_errors[0] if gh_errors else "mirror delete incomplete"
                    hook_py = Path.home() / ".theo" / "git-hooks" / "theo-artifacts-git.py"
                    if hook_py.is_file() and or_url:
                        hook_in = "".join(f"(delete) {'0' * 40} refs/heads/{b} {sha}\n" for b, sha in unmirrored)
                        try:
                            subprocess.run(
                                [sys.executable, str(hook_py), "pre-push", "origin", or_url],
                                cwd=str(repo),
                                input=hook_in,
                                capture_output=True,
                                text=True,
                                encoding="utf-8",
                                errors="replace",
                                timeout=10,
                                check=False,
                            )
                        except (OSError, subprocess.TimeoutExpired):
                            pass
                    print(f"WARN: github mirror wt/* delete deferred ({err_msg})", file=sys.stderr)

    return {"deleted": [b for b, _ in deleted_pairs], "skipped_moved": skipped_moved}


def _fetch_repo_main_and_wt(rdir: Path, repo_label: str) -> None:
    r_both = _git(
        [
            "fetch",
            "--no-tags",
            "--quiet",
            "--prune",
            REMOTE,
            f"+refs/heads/main:refs/remotes/{REMOTE}/main",
            f"+refs/heads/wt/*:refs/remotes/{REMOTE}/wt/*",
        ],
        rdir,
        check=False,
        timeout=120,
    )
    if r_both.returncode == 0:
        return
    r_main = _git(["fetch", "--no-tags", "--quiet", REMOTE, "main"], rdir, check=False, timeout=120)
    if r_main.returncode != 0:
        raise LockError(f"cannot fetch main in {repo_label} ({(r_main.stderr or r_main.stdout).strip()[:240]})")
    r_wt = _git(["fetch", "--no-tags", "--quiet", "--prune", REMOTE, f"+refs/heads/wt/*:refs/remotes/{REMOTE}/wt/*"],
                rdir, check=False, timeout=120)
    if r_wt.returncode != 0:
        err = (r_wt.stderr or r_wt.stdout or "").lower()
        if "couldn't find remote ref" not in err and "could not find remote ref" not in err:
            raise LockError(f"cannot fetch wt/* in {repo_label} ({(r_wt.stderr or r_wt.stdout).strip()[:240]})")


def prune_stale_wt(
    cwd: Path = ISABI_ROOT,
    *,
    days: int = DEFAULT_PRUNE_DAYS,
    dry: bool = False,
    include_abandoned: bool = False,
) -> dict:
    """Safely prune merged, patch-equivalent, or batch-shipped `origin/wt/*` branches older than `days`."""
    if days < 0:
        raise LockError("--days must be >= 0")
    if include_abandoned and days < 1:
        raise LockError("--days must be at least 1 when --include-abandoned is set")
    lock_sha, lock_info = read_remote_lock(cwd)
    locked_batch_ids = (
        {str(x) for x in (lock_info.get("batch") or []) if x}
        if (lock_sha and lock_info and not is_expired(lock_info, 0))
        else set()
    )
    protected_queue, shipped_queue, _fresh_hb, batch_locked = _read_queue_details(cwd, locked_batch_ids)
    locked_refs = _locked_branch_refs(lock_sha, lock_info, batch_locked)

    repos: list[tuple[str, Path]] = [("isabi", cwd)]
    app_repo = _prune_app_repo(cwd)
    if app_repo is not None:
        repos.append(("isabi-app", app_repo))

    now_ts = _now().timestamp()
    cutoff_s = max(0.0, float(days)) * 86400.0
    report: dict = {"days": days, "dry": dry, "include_abandoned": include_abandoned, "repos": []}

    for repo_label, rdir in repos:
        _fetch_repo_main_and_wt(rdir, repo_label)
        main_ref = f"refs/remotes/{REMOTE}/main"
        main_text, main_subjects = _main_history_index(rdir, main_ref)
        dirty_local = _protected_worktree_branches(rdir)
        merged_shas = _merged_wt_shas(rdir, main_ref)
        out = _git(["for-each-ref", "--format=%(refname)|%(objectname)|%(committerdate:unix)",
                    f"refs/remotes/{REMOTE}/wt/"], rdir).stdout

        deleted: list[dict] = []
        would_delete: list[dict] = []
        kept_recent: list[str] = []
        kept_protected: list[str] = []
        kept_unmerged: list[str] = []
        candidates: list[tuple[str, str, dict]] = []

        for ln in out.splitlines():
            if not ln.strip():
                continue
            parts = ln.split("|")
            if len(parts) != 3:
                continue
            refname, sha, ts_str = parts
            branch = refname[len(f"refs/remotes/{REMOTE}/"):]
            try:
                age_days = max(0.0, (now_ts - int(ts_str)) / 86400.0)
            except ValueError:
                kept_recent.append(branch)
                continue
            if cutoff_s > 0 and (now_ts - int(ts_str)) < cutoff_s:
                kept_recent.append(branch)
                continue
            if (branch in dirty_local
                    or (repo_label, branch) in protected_queue
                    or (repo_label, branch) in locked_refs):
                kept_protected.append(branch)
                continue

            reason = _branch_shipped_reason(
                rdir,
                main_ref,
                branch,
                sha,
                repo_label=repo_label,
                shipped_queue=shipped_queue,
                main_text=main_text,
                main_subjects=main_subjects,
                check_stalled_heuristics=False,
                merged_shas=merged_shas,
            ) or ("abandoned" if include_abandoned else "")

            if not reason:
                kept_unmerged.append(branch)
                continue

            item = {"branch": branch, "sha": sha[:10], "age_days": round(age_days, 1), "reason": reason}
            candidates.append((branch, sha, item))

        if dry:
            would_delete = [item for _b, _s, item in candidates]
        elif candidates:
            del_res = delete_remote_wt_branches(
                rdir,
                [(b, s) for b, s, _item in candidates],
                remote=REMOTE,
                mirror_github=True,
            )
            del_set = set(del_res["deleted"])
            deleted = [item for b, _s, item in candidates if b in del_set]
            kept_unmerged.extend(del_res["skipped_moved"])

        report["repos"].append({
            "repo": repo_label,
            "deleted": deleted,
            "would_delete": would_delete,
            "kept_recent": kept_recent,
            "kept_protected": kept_protected,
            "kept_unmerged": kept_unmerged,
        })
    return report


def stalled_wt_branches(
    cwd: Path = ISABI_ROOT,
    *,
    hours: float = DEFAULT_STALLED_HOURS,
) -> dict:
    """Detect remote `origin/wt/*` branches in isabi and isabi-app older than `hours` carrying unshipped
    commits, with no active release lock covering them and no fresh (<= 180 min) release-queue heartbeat."""
    hrs = max(0.0, float(hours))
    lock_sha, lock_info = read_remote_lock(cwd)
    locked_batch_ids = (
        {str(x) for x in (lock_info.get("batch") or []) if x}
        if (lock_sha and lock_info and not is_expired(lock_info, 0))
        else set()
    )
    _protected_queue, shipped_queue, fresh_heartbeat, batch_locked = _read_queue_details(cwd, locked_batch_ids)
    locked_refs = _locked_branch_refs(lock_sha, lock_info, batch_locked)

    repos: list[tuple[str, Path]] = [("isabi", cwd)]
    app_repo = _prune_app_repo(cwd)
    if app_repo is not None:
        repos.append(("isabi-app", app_repo))

    now_dt = _now()
    now_ts = now_dt.timestamp()
    cutoff_s = hrs * 3600.0
    all_items: list[dict] = []
    repo_reports: list[dict] = []

    for repo_label, rdir in repos:
        _fetch_repo_main_and_wt(rdir, repo_label)
        main_ref = f"refs/remotes/{REMOTE}/main"
        main_text, main_subjects = _main_history_index(rdir, main_ref)
        merged_shas = _merged_wt_shas(rdir, main_ref)
        out = _git(
            ["for-each-ref", "--format=%(refname)|%(objectname)|%(committerdate:unix)|%(committerdate:iso-strict)|%(subject)",
             f"refs/remotes/{REMOTE}/wt/"],
            rdir,
        ).stdout

        stalled: list[dict] = []
        skipped_recent = 0
        skipped_shipped = 0
        skipped_active = 0

        for ln in out.splitlines():
            if not ln.strip():
                continue
            parts = ln.split("|", 4)
            if len(parts) < 3:
                continue
            refname, sha, ts_str = parts[0], parts[1], parts[2]
            iso_dt = parts[3].strip() if len(parts) > 3 else ""
            subj = parts[4].strip() if len(parts) > 4 else ""
            branch = refname[len(f"refs/remotes/{REMOTE}/"):]
            try:
                ts_val = int(ts_str)
            except ValueError:
                skipped_recent += 1
                continue
            age_s = max(0.0, now_ts - ts_val)
            if age_s < cutoff_s:
                skipped_recent += 1
                continue
            if (repo_label, branch) in locked_refs or (repo_label, branch) in fresh_heartbeat:
                skipped_active += 1
                continue
            reason = _branch_shipped_reason(
                rdir,
                main_ref,
                branch,
                sha,
                repo_label=repo_label,
                shipped_queue=shipped_queue,
                main_text=main_text,
                main_subjects=main_subjects,
                check_stalled_heuristics=True,
                merged_shas=merged_shas,
            )
            if reason:
                skipped_shipped += 1
                continue
            ah_r = _git(["rev-list", "--count", f"{main_ref}..{sha}"], rdir, check=False, timeout=30)
            try:
                ahead = int((ah_r.stdout or "").strip() or 0) if ah_r.returncode == 0 else 0
            except ValueError:
                ahead = 0
            if ahead <= 0:
                skipped_shipped += 1
                continue
            item = {
                "repo": repo_label,
                "branch": branch,
                "sha": sha[:10],
                "ageHours": round(age_s / 3600.0, 1),
                "ahead": ahead,
                "subject": subj[:100],
                "committedAt": iso_dt,
            }
            stalled.append(item)
            all_items.append(item)

        repo_reports.append({
            "repo": repo_label,
            "stalled": stalled,
            "skippedRecent": skipped_recent,
            "skippedShipped": skipped_shipped,
            "skippedActive": skipped_active,
        })

    all_items.sort(key=lambda x: (-x["ageHours"], x["repo"], x["branch"]))
    return {
        "hours": hrs,
        "cutoffHours": hrs,
        "checkedAt": _iso(now_dt),
        "stalledCount": len(all_items),
        "items": all_items,
        "repos": repo_reports,
    }


def cmd_stalled(cwd: Path, *, hours: float, as_json: bool) -> int:
    rep = stalled_wt_branches(cwd, hours=hours)
    if as_json:
        print(json.dumps(rep, indent=1))
        return 0
    print(f"Stalled unshipped origin/wt/* branches (>={hours:g} h): {rep['stalledCount']}")
    for it in rep["items"]:
        print(f"  - [{it['repo']}] {it['branch']} ({it['sha']}, {it['ageHours']}h, +{it['ahead']} vs main) :: {it['subject']}")
    for rr in rep["repos"]:
        print(f"  [{rr['repo']}] stalled={len(rr['stalled'])}, recent={rr['skippedRecent']}, "
              f"shipped={rr['skippedShipped']}, active_lock_or_queue={rr['skippedActive']}")
    return 0


def cmd_prune(cwd: Path, *, days: int, dry: bool, as_json: bool, include_abandoned: bool) -> int:
    rep = prune_stale_wt(cwd, days=days, dry=dry, include_abandoned=include_abandoned)
    if as_json:
        print(json.dumps(rep, indent=1))
        return 0
    for rr in rep["repos"]:
        act = rr["would_delete"] if dry else rr["deleted"]
        verb = "Would prune" if dry else "Pruned"
        print(f"[{rr['repo']}] {verb} {len(act)} stale wt/* branch(es) (>={days}d) | "
              f"kept: {len(rr['kept_recent'])} recent, {len(rr['kept_protected'])} protected, {len(rr['kept_unmerged'])} unmerged")
        for it in act:
            print(f"  - {it['branch']} ({it['sha']}, {it['age_days']}d, {it['reason']})")
    return 0


# ------------------------------------------------------------------------------------------------------ push guard
# No push to main while another session's release holds the lock (owner 2026-12-08). v19.6.552 took the lock at 00:17
# and deployed at 02:31; then its `git push origin HEAD:main` of isabi-app was refused, because two build-tool commits
# of another session (00:45, 01:13) had reached isabi-app main inside the hold, and the batch ran its whole suite again.
# The rule was a memory note only. Now a pre-push hook in isabi and isabi-app (`install-push-guard`; release_batch.py
# puts it in place on every PC that uses the line) asks the release room before any push that moves main, and refuses
# it while someone else holds the lock.
# Who passes while the lock is held: the worktree that holds it (its token), the isabi-app checkout next to it on the
# same PC (the leader's `push:app`, the headless top-up's), and a push run with ISABI_RELEASE_LOCK_ID = the lock's id.
# Also let through, since the same day: a push to isabi main that adds release tools only (files under build/) while a
# batch leader says it carries them (`carry` in the lock; push_guard_tools_only and "release tools pushed to isabi
# main during a batch" above). ISABI_TOOLS_CARRY=off refuses those again.
# It never blocks by accident: no answer from the room, no credentials, a local remote, a push that leaves main alone,
# git's own mirror pushes (--no-verify) and anything unexpected all let the push through, with a line saying so.
# ISABI_PUSH_GUARD=off lets one push through on purpose (the owner's call).
PUSH_GUARD_ENV = "ISABI_PUSH_GUARD"
PUSH_GUARD_LOCK_ID_ENV = "ISABI_RELEASE_LOCK_ID"
PUSH_GUARD_REFUSE_RC = 42      # the hook turns this into a refused push; any other code lets the push through
# 15 s, not less: on 2026-12-08 the room answered in 5.5-8.6 s (TLS handshakes up to 3.7 s on a slow link), so a
# 6 s limit let most pushes through untested. Only an unreachable room makes a push wait this long.
PUSH_GUARD_TIMEOUT_S = 15
PUSH_GUARD_MARKER = "# Installed by isabi build/release_lock.py install-push-guard"
PUSH_GUARD_CHAINED = "pre-push.isabi-chained"   # a pre-push hook that was there before: run after the guard
_ARTIFACTS_HOOK_MARKER = "# Installed by theo-artifacts-git.py"
_ARTIFACTS_CHAIN = "pre-push.theo-chained"      # where theo-artifacts-git.py's own repo shim chains to
_GIT_LOCATION_ENV = ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY",
                     "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_PREFIX")


def _push_moves_main(stdin_text: str) -> bool:
    """pre-push stdin: `<local ref> <local sha> <remote ref> <remote sha>` per ref; a delete is a zero local sha."""
    for line in (stdin_text or "").splitlines():
        parts = line.split()
        if len(parts) >= 4 and parts[2] == "refs/heads/main":
            return True
    return False


def _same_dir(a: Path | str, b: Path | str) -> bool:
    try:
        return os.path.normcase(str(Path(a).resolve())) == os.path.normcase(str(Path(b).resolve()))
    except OSError:
        return False


def push_guard_decision(info: dict, top: Path, *, env: dict | None = None, host: str | None = None) -> tuple[bool, str]:
    """(may push, why) for a push to main from the checkout `top` while `info` holds the lock."""
    env = os.environ if env is None else env
    lock_id = str(info.get("lockId") or "")
    if lock_id and str(env.get(PUSH_GUARD_LOCK_ID_ENV) or "").strip() == lock_id:
        return True, f"it carries the lock's id ({PUSH_GUARD_LOCK_ID_ENV})"
    try:
        if held_by_me(info, top):
            return True, "this worktree holds the lock"
    except LockError:
        pass
    holder_wt = str(info.get("worktree") or "").strip()
    if holder_wt and str(info.get("pc") or "") == (host or socket.gethostname()):
        hw = Path(holder_wt)
        if hw.is_dir() and not _same_dir(hw, top):
            try:
                holder_here = held_by_me(info, hw)
            except LockError:
                holder_here = False
            app = _prune_app_repo(hw)
            if holder_here and app is not None and _same_dir(app, top):
                return True, "this is the isabi-app checkout next to the worktree that holds the lock"
    return False, ""


def _detect_push_guard_repo_kind(top: Path) -> str:
    """'site' for an isabi checkout, 'app' for an isabi-app checkout, else ''."""
    top = Path(top)
    if (top / "build" / "release_lock.py").is_file():
        return "site"
    if (top / "sw.js").is_file() and (top / "js" / "app.js").is_file() and not (top / "app" / "sw.js").is_file():
        return "app"
    return ""


def push_guard_tools_only(info: dict, top: Path, stdin_text: str, *, env: dict | None = None) -> tuple[bool, str]:
    """(may push, why or why not) for a push to isabi or isabi-app main from someone else's checkout while a batch is
    led: yes when the leader says it carries tools/checks (`carry` in the lock) and everything this push adds to the
    main the batch was built on is plain commits of carried files under build/ that the batch itself did not change.
    A "no" with a reason is added to the refusal; a "no" without one means the rule does not apply here at all."""
    if not tools_carry_on(env):
        return False, ""
    carry = info.get("carry")
    if not isinstance(carry, dict) or carry.get("v") != TOOLS_CARRY_V:
        return False, ""
    top = Path(top)
    repo_kind = _detect_push_guard_repo_kind(top)
    if not repo_kind:
        return False, ""
    if repo_kind == "site":
        base = str(carry.get("siteBase") or "")
        paths = carry.get("sitePaths")
        if not _FULL_SHA_RE.match(base) or not isinstance(paths, list) or any(not isinstance(p, str) for p in paths):
            return False, ""
        tool_tokens = None
    else:
        base = str(carry.get("appBase") or "")
        paths = carry.get("appPaths")
        tool_tokens = carry.get("appToolTokens")
        if (
            not _FULL_SHA_RE.match(base)
            or not isinstance(paths, list)
            or any(not isinstance(p, str) for p in paths)
            or not isinstance(tool_tokens, dict)
            or any(
                not isinstance(k, str) or not isinstance(v, list) or any(not isinstance(s, str) for s in v)
                for k, v in tool_tokens.items()
            )
        ):
            return False, ""
    try:
        if _git(["cat-file", "-e", f"{base}^{{commit}}"], top, check=False, timeout=15).returncode != 0:
            return False, ""
    except LockError:
        return False, ""
    pushes = [ln.split() for ln in (stdin_text or "").splitlines()]
    pushes = [p for p in pushes if len(p) >= 4 and p[2] == "refs/heads/main"]   # noqa: PLR2004
    if not pushes:
        return False, ""
    found = ""
    for _local_ref, local_sha, _remote_ref, remote_sha in (p[:4] for p in pushes):
        if not _FULL_SHA_RE.match(local_sha) or not local_sha.strip("0"):
            return False, "a push that deletes main is never let through"
        if not _FULL_SHA_RE.match(remote_sha) or not remote_sha.strip("0"):
            return False, "what main holds now could not be read from the push"
        try:
            if _git(["merge-base", "--is-ancestor", remote_sha, local_sha], top, check=False, timeout=30).returncode != 0:
                return False, "the push does not contain what main holds now (a forced push)"
        except LockError as exc:
            return False, str(exc).splitlines()[0][:200]
        if repo_kind == "site":
            plan, why = tools_only_plan(top, base, local_sha, batch_paths=paths)
            if plan is None:
                return False, why
            found = (f"it adds release tools only ({len(plan['commits'])} commit(s), {len(plan['changes'])} file(s) under "
                     "build/, none changed by the batch being led): the leader merges them at its own push")
        else:
            plan, why = app_checks_only_plan(
                top, base, local_sha, batch_paths=paths, batch_tool_tokens=tool_tokens
            )
            if plan is None:
                return False, why
            found = (f"it adds checks only ({len(plan['commits'])} commit(s), {len(plan['changes'])} file(s) under "
                     "build/, none changed by the batch being led): the leader merges them into the batch")
    return bool(found), found


def push_guard_verdict(lock_sha: str, info: dict, top: Path, local_sha: str, remote_sha: str, *,
                       env: dict | None = None) -> tuple[str, str]:
    """The guard's own answer, for a tool that asks before it pushes (release_batch.py's tools lane): may `local_sha`
    go to main, which holds `remote_sha`, from the checkout `top`, with the release lock as just read (`lock_sha`,
    `info`)? Returns (verdict, why):
      "free"     nobody holds the lock, or it has expired: the hook lets any push through
      "holder"   `top` is the holder's own worktree, the isabi-app next to it, or the push carries the lock's id
      "carried"  a batch is led and carries exactly such commits (push_guard_tools_only)
      "held"     the hook would refuse this push; `why` says what the tools rule found, when it applies at all
    Reads only, never raises. The hook still judges the push itself: this is the same question, asked one step early."""
    if not lock_sha or not info or is_expired(info):
        return "free", ""
    ok, why = push_guard_decision(info, top, env=env)
    if ok:
        return "holder", why
    ok, why = push_guard_tools_only(info, top, f"HEAD {local_sha} refs/heads/main {remote_sha}\n", env=env)
    return ("carried" if ok else "held"), why


def _push_guard_refusal(info: dict, tools_why: str = "", *, repo_kind: str = "site") -> str:
    lines = [
        f"isabi push guard: not pushing to main. The release lock is {describe(info)}.",
        "  A release is between its checks and its own push to main: a commit that lands on main now makes that push",
        "  fail, and the release runs every check again (v19.6.552, 8 Dec 2026).",
    ]
    if tools_why:
        if repo_kind == "app":
            lines += [
                "  Commits that change checks under build/ of isabi-app and nothing else do go through while a batch is",
                f"  led; this push does not count as one: {tools_why}.",
            ]
        else:
            lines += [
                "  Commits that change release tools under build/ of isabi and nothing else do go through while a batch is",
                f"  led; this push does not count as one: {tools_why}.",
            ]
    lines += [
        "  To ship a change, join the line: python build/release_batch.py ship ...",
        "  To push by hand, wait for the release (python build/release_lock.py status), or take the lock first",
        "  (python build/release_lock.py acquire --holder \"<who>\" --wait 3600) and push from that isabi worktree",
        "  and the isabi-app checkout next to it.",
        f"  Owner's call only, to push anyway: set {PUSH_GUARD_ENV}=off for this one push.",
    ]
    return "\n".join(lines)


def cmd_push_guard(remote: str, url: str, stdin_text: str, *, read_lock=None) -> int:
    """The pre-push hook's question: 0 lets the push through, PUSH_GUARD_REFUSE_RC refuses it. Never raises."""
    try:
        if str(os.environ.get(PUSH_GUARD_ENV) or "").strip().lower() in ("off", "0", "no", "false"):
            return 0
        if not _push_moves_main(stdin_text):
            return 0
        if _is_local_git_remote(url) and os.environ.get("ISABI_PUSH_GUARD_ANY_REMOTE") != "1":   # =1: tests only
            return 0    # a bare repo on disk (the tooling's own checks): no release room behind it
        top_r = subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True, timeout=15, check=False)
        top = Path(top_r.stdout.strip() or os.getcwd())
        for k in _GIT_LOCATION_ENV:   # git exports these to its hooks; the checks below name each checkout themselves
            os.environ.pop(k, None)
        if read_lock is None:
            if _release_backend(top) != "cloudflare":
                return 0
            try:
                ver, info = _parse_cf_lock_payload(_cf_request("GET", "/lock", timeout=PUSH_GUARD_TIMEOUT_S))
            except LockError as exc:
                print(f"isabi push guard: the release room did not answer ({str(exc).splitlines()[0][:200]}); push allowed.",
                      file=sys.stderr)
                return 0
        else:
            ver, info = read_lock()
        if not ver or not info or is_expired(info):
            return 0
        ok, why = push_guard_decision(info, top)
        if ok:
            print(f"isabi push guard: the release lock is held, and {why}: push allowed.", file=sys.stderr)
            return 0
        tools_ok, tools_why = push_guard_tools_only(info, top, stdin_text)
        if tools_ok:
            print(f"isabi push guard: the release lock is held, and {tools_why}: push allowed.", file=sys.stderr)
            return 0
        print(_push_guard_refusal(info, tools_why, repo_kind=_detect_push_guard_repo_kind(top)), file=sys.stderr)
        return PUSH_GUARD_REFUSE_RC
    except Exception as exc:  # noqa: BLE001  the guard never stops a push by accident
        print(f"isabi push guard: skipped ({type(exc).__name__}: {str(exc)[:200]}); push allowed.", file=sys.stderr)
        return 0


def push_guard_hook_text(guard: Path) -> str:
    """The pre-push hook. It tries the pushing checkout's own guard, then the isabi checkout next to it, then `guard`
    (an older release_lock.py without `push-guard` answers 2: the next one is asked; none answering lets the push
    through). It runs the hook it replaced, if there was one, after it."""
    g = str(guard).replace("\\", "/").replace("'", "")
    return f"""#!/bin/sh
{PUSH_GUARD_MARKER} (owner 2026-12-08).
# Refuses a push to main while another session holds the ISABI release lock (build/release_lock.py push-guard).
# No Python, no guard or no answer from the release room: the push goes through.
STDIN_DATA=""
if [ ! -t 0 ]; then
  STDIN_DATA="$(cat)"
fi
PY=""
for c in python python3 py "/c/Python314/python.exe" "$HOME/.local/python312/python.exe"; do
  if "$c" -c "import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)" >/dev/null 2>&1; then PY="$c"; break; fi
done
TOP="$(git rev-parse --show-toplevel 2>/dev/null)"
if [ -n "$PY" ] && [ -n "$STDIN_DATA" ]; then
  for g in "$TOP/build/release_lock.py" "$TOP/../isabi/build/release_lock.py" '{g}'; do
    [ -f "$g" ] || continue
    MSG="$(printf '%s\\n' "$STDIN_DATA" | "$PY" "$g" push-guard "$1" "$2" 2>&1)"
    rc=$?
    # 0 or {PUSH_GUARD_REFUSE_RC}: a guard answered (say what it said). Anything else: an older guard that has no
    # push-guard (its usage text is not shown), ask the next.
    if [ "$rc" -eq {PUSH_GUARD_REFUSE_RC} ]; then printf '%s\\n' "$MSG" >&2; exit 1; fi
    if [ "$rc" -eq 0 ]; then
      [ -n "$MSG" ] && printf '%s\\n' "$MSG" >&2
      break
    fi
  done
fi
CHAINED="$(dirname "$0")/{PUSH_GUARD_CHAINED}"
if [ -f "$CHAINED" ] && ! grep -q "{PUSH_GUARD_MARKER}" "$CHAINED" 2>/dev/null; then
  printf '%s\\n' "$STDIN_DATA" | "$CHAINED" "$@"
  exit $?
fi
exit 0
"""


def _push_guard_repos(isabi_root: Path) -> list[Path]:
    """isabi and the isabi-app next to it. A worktree shares its repo's git folder (`--git-common-dir`), so the hook
    written there covers the main checkout and every worktree of that repo."""
    out: list[Path] = []
    for cand in (isabi_root, _prune_app_repo(isabi_root)):
        if cand is not None and (Path(cand) / ".git").exists() and not any(_same_dir(cand, o) for o in out):
            out.append(Path(cand))
    return out


def install_push_guard(isabi_root: Path = ISABI_ROOT, *, quiet: bool = False) -> list[str]:
    """Put the pre-push hook in place in the hooks folder of isabi and isabi-app (idempotent). Returns what it did."""
    home_guard = Path.home() / "bhfirms" / "isabi" / "build" / "release_lock.py"
    guard = home_guard if home_guard.is_file() else Path(isabi_root) / "build" / "release_lock.py"
    text = push_guard_hook_text(guard)
    done: list[str] = []
    seen: list[Path] = []
    for repo in _push_guard_repos(Path(isabi_root)):
        r = _git(["rev-parse", "--git-common-dir"], repo, check=False, timeout=15)
        if r.returncode != 0:
            continue
        common = Path(r.stdout.strip())
        common = common if common.is_absolute() else (repo / common)
        hooks = common.resolve() / "hooks"
        if any(_same_dir(hooks, s) for s in seen):
            continue
        seen.append(hooks)
        hooks.mkdir(parents=True, exist_ok=True)
        hook = hooks / "pre-push"
        target = hook
        old = hook.read_text(encoding="utf-8", errors="replace") if hook.is_file() else ""
        if old and _ARTIFACTS_HOOK_MARKER in old:
            target = hooks / _ARTIFACTS_CHAIN    # that shim runs its chain file after the mirror; the guard goes there
            old = target.read_text(encoding="utf-8", errors="replace") if target.is_file() else ""
        if old and PUSH_GUARD_MARKER not in old:
            keep = target.parent / PUSH_GUARD_CHAINED
            # Read again just before moving: a run beside this one may have put the guard there meanwhile, and the
            # guard must never become its own chained hook (it would call itself on every push).
            now_text = target.read_text(encoding="utf-8", errors="replace") if target.is_file() else ""
            if PUSH_GUARD_MARKER in now_text:
                old = now_text
            elif keep.exists():
                done.append(f"{repo.name}: {target} is someone else's hook and {keep.name} is taken; not installed")
                continue
            else:
                try:
                    os.rename(target, keep)       # refuses to overwrite on Windows
                except FileExistsError:
                    done.append(f"{repo.name}: {keep.name} appeared while installing; not installed")
                    continue
                old = ""
                done.append(f"{repo.name}: kept the hook that was there as {keep.name} (it runs after the guard)")
        if old == text:
            continue
        tmp = target.with_name(target.name + f".tmp-{os.getpid()}")
        tmp.write_bytes(text.encode("utf-8"))
        os.replace(tmp, target)
        try:
            os.chmod(target, 0o755)
        except OSError:
            pass
        done.append(f"{repo.name}: push guard {'updated' if old else 'installed'} in {target}")
        hp = _git(["config", "--get", "core.hooksPath"], repo, check=False, timeout=15).stdout.strip()
        if hp and target.name == _ARTIFACTS_CHAIN:
            done.append(f"{repo.name}: core.hooksPath is {hp}: the repo's own theo-artifacts shim (and so the guard) "
                        "does not run; see theo-artifacts-git.py --status")
    if not quiet:
        for line in done or ["push guard: already in place"]:
            print(line)
    return done


def ensure_push_guard(isabi_root: Path = ISABI_ROOT) -> None:
    """release_batch.py calls this on every run: the guard is in place on every PC that uses the release line.
    Only for the real repos (a remote that is not a folder on disk); never raises; says what it did on stderr only
    (stdout of `status --json` is read by other tools)."""
    try:
        if str(os.environ.get(PUSH_GUARD_ENV) or "").strip().lower() in ("off", "0", "no", "false"):
            return
        if _release_backend(Path(isabi_root)) != "cloudflare":
            return
        for line in install_push_guard(Path(isabi_root), quiet=True):
            print(f"[push guard] {line}", file=sys.stderr, flush=True)
    except Exception:  # noqa: BLE001
        pass


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="One release at a time: the ISABI release lock (IsabiReleaseRoom on Cloudflare; refs/locks/release fallback).",
                                 allow_abbrev=False)
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("status", help="who holds the lock; live vs both mains")
    s.add_argument("--json", action="store_true")
    a = sub.add_parser("acquire", help="take the lock before rebasing and deploying")
    a.add_argument("--holder", required=True, help="who is releasing (session name / what ships)")
    a.add_argument("--version", default="", help="shell version being released, e.g. v19.6.315")
    a.add_argument("--purpose", default="release")
    a.add_argument("--ttl", type=int, default=DEFAULT_TTL_MIN, help="minutes before it expires (default 60)")
    a.add_argument("--takeover", action="store_true", help="take an expired lock even if it deployed commits not on main")
    a.add_argument("--wait", type=int, default=0, help="seconds to poll until the lock frees (0 = fail immediately; max 3600)")
    a.add_argument("--poll", type=int, default=None, help=f"seconds between lock polls when --wait > 0 (default {CF_DEFAULT_POLL_S}s Cloudflare, {DEFAULT_POLL_S}s Git)")
    r = sub.add_parser("renew", help="push the expiry out")
    r.add_argument("--ttl", type=int, default=DEFAULT_TTL_MIN)
    rl = sub.add_parser("release", help="give the lock back after pushing main")
    rl.add_argument("--force", action="store_true", help="release even if a deployed commit is not on origin/main")
    pr = sub.add_parser("prune", help="delete merged, patch-equivalent or batch-shipped origin/wt/* branches older than N days")
    pr.add_argument("--days", type=int, default=DEFAULT_PRUNE_DAYS, help=f"minimum age in days (default {DEFAULT_PRUNE_DAYS}; 0 = any age for merged/shipped)")
    pr.add_argument("--dry", action="store_true", help="show what would be deleted without deleting any branch")
    pr.add_argument("--json", action="store_true")
    pr.add_argument("--include-abandoned", action="store_true", help="also delete unmerged origin/wt/* branches older than --days")
    st = sub.add_parser("stalled", help="list unshipped origin/wt/* branches older than N hours with no active lock or fresh queue heartbeat")
    st.add_argument("--hours", type=float, default=DEFAULT_STALLED_HOURS, help=f"minimum age in hours (default {DEFAULT_STALLED_HOURS})")
    st.add_argument("--json", action="store_true")
    ci = sub.add_parser("ci-acquire", help="push-to-main workflow: wait for and take the lock, record this commit")
    ci.add_argument("--sha", required=True)
    ci.add_argument("--wait", type=int, default=600, help="seconds to wait for a session's release (default 600)")
    ci.add_argument("--holder", default="")
    pg = sub.add_parser("push-guard", help="the pre-push hook: refuse a push to main while another session holds the lock (reads stdin)")
    pg.add_argument("remote", nargs="?", default="")
    pg.add_argument("url", nargs="?", default="")
    sub.add_parser("install-push-guard", help="put the pre-push hook in place in isabi and isabi-app (release_batch.py does it on every run)")
    args = ap.parse_args(argv)
    if args.cmd == "push-guard":
        try:
            data = sys.stdin.read() if not sys.stdin.isatty() else ""
        except (OSError, ValueError):
            data = ""
        return cmd_push_guard(args.remote, args.url, data)
    if args.cmd == "install-push-guard":
        try:
            install_push_guard(ISABI_ROOT)
        except (LockError, OSError) as exc:
            print(f"push guard not installed: {exc}", file=sys.stderr)
            return 2
        return 0
    if args.cmd == "ci-acquire":
        try:
            ok, fail, msg = ci_acquire(ISABI_ROOT, args.sha, wait_s=args.wait, holder=args.holder)
        except LockError as exc:
            ok, fail, msg = False, True, str(exc)
        out = os.environ.get("GITHUB_OUTPUT", "")
        if out:
            with open(out, "a", encoding="utf-8") as fh:
                fh.write(f"deploy={'true' if ok else 'false'}\n")
        print(msg if ok else (f"::error::{msg}" if fail else f"::warning::{msg}"))
        return 1 if fail else 0
    if getattr(args, "ttl", 1) < 1 or getattr(args, "ttl", 1) > 240:  # noqa: PLR2004
        ap.error("--ttl must be 1 to 240 minutes")
    if args.cmd == "acquire":
        if args.wait < 0 or args.wait > 3600:  # noqa: PLR2004
            ap.error("--wait must be 0 to 3600 seconds")
        if args.poll is not None and (args.poll < 1 or args.poll > 300):  # noqa: PLR2004
            ap.error("--poll must be 1 to 300 seconds")
    if args.cmd == "prune":
        if args.days < 0:
            ap.error("--days must be >= 0")
        if args.include_abandoned and args.days < 1:
            ap.error("--days must be at least 1 when --include-abandoned is set")
    if args.cmd == "stalled" and args.hours < 0:
        ap.error("--hours must be >= 0")
    cwd = ISABI_ROOT
    try:
        if args.cmd == "status":
            return cmd_status(cwd, args.json)
        if args.cmd == "prune":
            return cmd_prune(cwd, days=args.days, dry=args.dry, as_json=args.json, include_abandoned=args.include_abandoned)
        if args.cmd == "stalled":
            return cmd_stalled(cwd, hours=args.hours, as_json=args.json)
        if args.cmd == "acquire":
            acquire(cwd, holder=args.holder, version=args.version, purpose=args.purpose, ttl_min=args.ttl,
                    takeover=args.takeover, wait_s=args.wait, poll_s=args.poll)
        elif args.cmd == "renew":
            renew(cwd, ttl_min=args.ttl)
        else:
            release(cwd, force=args.force)
    except LockError as exc:
        print(str(exc), file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
