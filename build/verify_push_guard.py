"""verify_push_guard.py: no push to main while another session's release holds the lock (release_lock.py "push guard").

Offline: temporary repos and a bare remote on disk; the release room is a stand-in (read_lock), never the live one.
Checks the decision (who may push), that it never blocks by accident, the pre-push hook git really runs (refuse,
let through, an older guard, the hook it replaced, the global THEO hook chaining into it), and its installer.
"""
from __future__ import annotations

import io
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
from contextlib import redirect_stderr
from pathlib import Path

BUILD = Path(__file__).resolve().parent
sys.path.insert(0, str(BUILD))
import release_lock as RL  # noqa: E402

PASS = 0
FAIL = 0
MAIN_LINE = "refs/heads/wt/x 1111111111111111111111111111111111111111 refs/heads/main 2222222222222222222222222222222222222222\n"
WT_LINE = "refs/heads/wt/x 1111111111111111111111111111111111111111 refs/heads/wt/x 0000000000000000000000000000000000000000\n"
URL = "https://example.invalid/git/bhfirms/isabi.git"


def check(ok: bool, name: str, detail: str = "") -> None:
    global PASS, FAIL
    if ok:
        PASS += 1
        print(f"ok   {name}")
    else:
        FAIL += 1
        print(f"FAIL {name}{(' - ' + detail) if detail else ''}")


def git(args: list[str], cwd: Path, **kw) -> subprocess.CompletedProcess:
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t.invalid",
           "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@t.invalid", **kw.pop("env", {})}
    return subprocess.run(["git", *args], cwd=str(cwd), capture_output=True, text=True, env=env, check=False, timeout=120, **kw)


def new_repo(path: Path) -> Path:
    path.mkdir(parents=True, exist_ok=True)
    git(["init", "-q", "-b", "main"], path)
    (path / "f.txt").write_text("1\n", encoding="utf-8")
    git(["add", "-A"], path)
    git(["-c", "core.hooksPath=", "commit", "-q", "--no-verify", "-m", "first"], path)
    return path


def held(lock_id: str = "a" * 32, *, worktree: str = "", pc: str = "", expired: bool = False) -> dict:
    exp = "2000-01-01T00:00:00Z" if expired else "2999-01-01T00:00:00Z"
    return {"lockId": lock_id, "holder": "claude-test (release)", "pc": pc or socket.gethostname(), "worktree": worktree,
            "version": "v19.6.999", "purpose": "batch release of 1", "acquiredAt": "2026-12-08T00:00:00Z", "expiresAt": exp,
            "deployed": []}


def give_token(repo: Path, lock_id: str) -> None:
    RL._token_path(repo).write_text(json.dumps({"lockId": lock_id, "sha": "1", "holder": "claude-test"}) + "\n", encoding="utf-8")


def guard(cwd: Path, stdin: str, info: dict | None, *, url: str = URL, env: dict | None = None) -> tuple[int, str, int]:
    """cmd_push_guard run from `cwd` (as git runs a hook: in the checkout, GIT_DIR exported). -> (rc, stderr, reads)."""
    reads = [0]

    def read_lock():
        reads[0] += 1
        if isinstance(info, Exception):
            raise info
        return ("v1", info) if info else ("", {})
    saved_cwd = os.getcwd()
    saved = {k: os.environ.get(k) for k in ("GIT_DIR", RL.PUSH_GUARD_ENV, RL.PUSH_GUARD_LOCK_ID_ENV)}
    err = io.StringIO()
    try:
        os.chdir(cwd)
        os.environ["GIT_DIR"] = str(RL.git_dir(cwd))
        RL._GIT_DIRS.clear()   # every git folder is looked up again, with the pushing repo's GIT_DIR in the env
        os.environ.pop(RL.PUSH_GUARD_ENV, None)
        os.environ.pop(RL.PUSH_GUARD_LOCK_ID_ENV, None)
        os.environ.update(env or {})
        with redirect_stderr(err):
            rc = RL.cmd_push_guard("origin", url, stdin, read_lock=read_lock)
    finally:
        os.chdir(saved_cwd)
        for k, v in saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
    return rc, err.getvalue(), reads[0]


def main() -> int:
    tmp = Path(tempfile.mkdtemp(prefix="isabi-push-guard-test-"))
    try:
        # 1. Which pushes move main.
        check(RL._push_moves_main(MAIN_LINE) and not RL._push_moves_main(WT_LINE) and not RL._push_moves_main("")
              and RL._push_moves_main("(delete) 0000000000000000000000000000000000000000 refs/heads/main 2222222222222222222222222222222222222222\n")
              and RL._push_moves_main(WT_LINE + MAIN_LINE),
              "1 a push moves main when any of its refs is refs/heads/main (a delete too); a wt/* push does not")

        # The layout of a release on one PC: the holder's isabi worktree and the isabi-app next to it; elsewhere,
        # another session's isabi-app (the speed tooling of 8 Dec pushed from one like it).
        lead = tmp / "lead"
        site = new_repo(lead / "isabi")
        app = new_repo(lead / "isabi-app")
        other_app = new_repo(tmp / "other" / "isabi-app")
        other_site = new_repo(tmp / "other" / "isabi")
        lid = "b" * 32
        give_token(site, lid)
        info = held(lid, worktree=str(site))

        # 2. While another session holds the lock, a push to main is refused, and says why and what to do.
        rc, err, _ = guard(other_app, MAIN_LINE, info)
        check(rc == RL.PUSH_GUARD_REFUSE_RC and "not pushing to main" in err and "claude-test (release)" in err
              and "release_batch.py ship" in err and f"{RL.PUSH_GUARD_ENV}=off" in err,
              "2 another session's push to main is refused while the lock is held, naming the holder and the ways on", err[:400])
        rc, err, _ = guard(other_site, MAIN_LINE, info)
        check(rc == RL.PUSH_GUARD_REFUSE_RC, "2 also from another isabi checkout")

        # 3. Who passes: the holder's worktree, the isabi-app next to it (GIT_DIR of the pushing repo exported, as git
        #    does for hooks), a push with the lock's id.
        rc, err, _ = guard(site, MAIN_LINE, info)
        check(rc == 0 and "this worktree holds the lock" in err, "3 the worktree that holds the lock pushes main", err[:300])
        rc, err, _ = guard(app, MAIN_LINE, info)
        check(rc == 0 and "next to the worktree that holds the lock" in err,
              "3 the isabi-app checkout next to the holder's worktree pushes main (the leader's push:app, the headless top-up)", err[:300])
        rc, err, _ = guard(other_app, MAIN_LINE, info, env={RL.PUSH_GUARD_LOCK_ID_ENV: lid})
        check(rc == 0, f"3 a push run with {RL.PUSH_GUARD_LOCK_ID_ENV} = the lock's id goes through")
        rc, _, _ = guard(other_app, MAIN_LINE, info, env={RL.PUSH_GUARD_LOCK_ID_ENV: "c" * 32})
        check(rc == RL.PUSH_GUARD_REFUSE_RC, "3 a wrong lock id does not")

        # 4. The isabi-app next door passes only when the holder is on this PC and really holds the lock there.
        rc, _, _ = guard(app, MAIN_LINE, held(lid, worktree=str(site), pc="another-pc"))
        check(rc == RL.PUSH_GUARD_REFUSE_RC, "4 a lock held on another PC: the isabi-app next to a folder of the same name here is refused")
        give_token(site, "d" * 32)
        rc, _, _ = guard(app, MAIN_LINE, info)
        check(rc == RL.PUSH_GUARD_REFUSE_RC, "4 a holder worktree whose token is for another lock: its isabi-app next door is refused")
        rc, _, _ = guard(site, MAIN_LINE, info)
        check(rc == RL.PUSH_GUARD_REFUSE_RC, "4 and so is that worktree itself")
        give_token(site, lid)

        # 5. It never blocks by accident.
        rc, _, reads = guard(other_app, WT_LINE, info)
        check(rc == 0 and reads == 0, "5 a push that leaves main alone goes through without asking the room")
        rc, _, reads = guard(other_app, MAIN_LINE, info, url=str(tmp / "remote.git"))
        check(rc == 0 and reads == 0, "5 a remote on disk (the tooling's own checks) is not guarded")
        rc, _, reads = guard(other_app, MAIN_LINE, info, env={RL.PUSH_GUARD_ENV: "off"})
        check(rc == 0 and reads == 0, f"5 {RL.PUSH_GUARD_ENV}=off lets one push through on purpose")
        rc, _, _ = guard(other_app, MAIN_LINE, None)
        check(rc == 0, "5 nobody holds the lock: push")
        rc, _, _ = guard(other_app, MAIN_LINE, held(lid, worktree=str(site), expired=True))
        check(rc == 0, "5 an expired lock does not hold pushes back")
        rc, err, _ = guard(other_app, MAIN_LINE, RuntimeError("boom"))
        check(rc == 0 and "skipped" in err and "push allowed" in err, "5 anything unexpected lets the push through, and says so", err[:200])
        real_req, real_backend = RL._cf_request, RL._release_backend
        try:
            def no_answer(*a, **k):
                raise RL.LockError("URLError contacting Cloudflare release coordinator (/lock): timed out")
            RL._cf_request = no_answer
            RL._release_backend = lambda *a, **k: "cloudflare"
            saved_cwd = os.getcwd()
            err = io.StringIO()
            try:
                os.chdir(other_app)
                with redirect_stderr(err):
                    rc = RL.cmd_push_guard("origin", URL, MAIN_LINE)
            finally:
                os.chdir(saved_cwd)
            check(rc == 0 and "did not answer" in err.getvalue() and "push allowed" in err.getvalue(),
                  "5 the release room does not answer (network, credentials): push allowed, with a line", err.getvalue()[:200])
            seen_timeout = []
            RL._cf_request = lambda method, sub, payload=None, *, timeout=20: (seen_timeout.append(timeout), {"ok": True, "lock": None, "version": ""})[1]
            os.chdir(other_app)
            try:
                rc = RL.cmd_push_guard("origin", URL, MAIN_LINE)
            finally:
                os.chdir(saved_cwd)
            check(rc == 0 and seen_timeout == [RL.PUSH_GUARD_TIMEOUT_S] and 10 <= RL.PUSH_GUARD_TIMEOUT_S <= 20,
                  "5 the room is asked once, with a limit long enough for a slow link (10-20 s)", f"{seen_timeout}")
        finally:
            RL._cf_request, RL._release_backend = real_req, real_backend

        # 6. The hook git runs. A bare remote, a pushing repo with a stand-in guard of its own (build/release_lock.py),
        #    and the stand-in the hook was written with.
        remote = tmp / "remote.git"
        git(["init", "-q", "--bare", str(remote)], tmp)
        pusher = new_repo(tmp / "pusher")
        git(["remote", "add", "origin", str(remote)], pusher)
        git(["-c", "core.hooksPath=", "push", "-q", "--no-verify", "origin", "main"], pusher)
        (pusher / "build").mkdir()
        stub = ("import os, sys\n"
                "data = sys.stdin.read()\n"
                "mode = os.environ.get('STUB_MODE', 'allow')\n"
                "if mode == 'old':\n"
                "    print('usage: release_lock.py [-h] {status,acquire} OLD-GUARD-USAGE', file=sys.stderr); sys.exit(2)\n"
                "if 'refs/heads/main' in data and mode == 'refuse':\n"
                "    print('stand-in guard: refused', file=sys.stderr); sys.exit(42)\n"
                "sys.exit(0)\n")
        (pusher / "build" / "release_lock.py").write_text(stub, encoding="utf-8")
        baked = tmp / "baked" / "build" / "release_lock.py"
        baked.parent.mkdir(parents=True)
        baked.write_text("import sys\nsys.stdin.read()\nprint('baked guard: refused', file=sys.stderr)\nsys.exit(42)\n", encoding="utf-8")
        hooks = pusher / ".git" / "hooks"
        (hooks / "pre-push").write_bytes(RL.push_guard_hook_text(baked).encode("utf-8"))
        os.chmod(hooks / "pre-push", 0o755)
        n = [1]

        def push(ref: str = "HEAD:main", hooks_path: Path = hooks, **env) -> subprocess.CompletedProcess:
            n[0] += 1
            (pusher / "f.txt").write_text(f"{n[0]}\n", encoding="utf-8")
            git(["-c", "core.hooksPath=", "commit", "-q", "-am", f"c{n[0]}", "--no-verify"], pusher)
            return git(["-c", f"core.hooksPath={hooks_path}", "push", "origin", ref], pusher, env=env)

        def remote_main() -> str:
            return git(["rev-parse", "main"], remote).stdout.strip()

        before = remote_main()
        r = push(STUB_MODE="refuse")
        check(r.returncode != 0 and remote_main() == before and "stand-in guard: refused" in r.stderr,
              "6 the hook refuses a push to main when the guard says so (main on the remote unchanged)", r.stderr[-300:])
        r = push(STUB_MODE="allow")
        check(r.returncode == 0 and remote_main() != before, "6 the hook lets the push through when the guard does", r.stderr[-300:])
        r = push("HEAD:refs/heads/wt/feature", STUB_MODE="refuse")
        check(r.returncode == 0, "6 a push to a wt/* branch is not held back", r.stderr[-300:])
        before = remote_main()
        r = push(STUB_MODE="old")
        check(r.returncode != 0 and "baked guard: refused" in r.stderr and remote_main() == before
              and "OLD-GUARD-USAGE" not in r.stderr,
              "6 an older guard that does not know push-guard (exit 2): the next one is asked, and the old one's usage text is not shown",
              r.stderr[-300:])
        baked.unlink()
        r = push(STUB_MODE="old")
        check(r.returncode == 0, "6 no guard answers at all: the push goes through", r.stderr[-300:])
        (pusher / "build" / "release_lock.py").unlink()
        r = push()
        check(r.returncode == 0, "6 no guard on disk: the push goes through", r.stderr[-300:])
        (pusher / "build" / "release_lock.py").write_text(stub, encoding="utf-8")

        # 7. The hook it replaced runs after it, with the same refs, and can still refuse.
        mark = tmp / "chained.txt"
        chained = hooks / RL.PUSH_GUARD_CHAINED
        chained.write_text(f"#!/bin/sh\ncat > '{mark.as_posix()}'\nexit ${{CHAIN_RC:-0}}\n", encoding="utf-8")
        os.chmod(chained, 0o755)
        r = push(STUB_MODE="allow")
        check(r.returncode == 0 and mark.is_file() and "refs/heads/main" in mark.read_text(encoding="utf-8"),
              "7 the hook that was there before runs after the guard, with the refs", r.stderr[-300:])
        r = push(STUB_MODE="allow", CHAIN_RC="1")
        check(r.returncode != 0, "7 and can still refuse the push")
        mark.unlink()
        r = push(STUB_MODE="refuse")
        check(r.returncode != 0 and not mark.exists(), "7 a push the guard refuses does not reach it")
        chained.write_bytes((hooks / "pre-push").read_bytes())   # the guard as its own chained hook (an install race)
        r = push(STUB_MODE="allow")
        check(r.returncode == 0, "7 a chained hook that is the guard itself is not run (it would call itself on every push)",
              r.stderr[-300:])
        chained.unlink()

        # 8. Through the THEO global hook (~/.theo/git-hooks/pre-push), which chains into the repo's own pre-push.
        theo_hook = Path.home() / ".theo" / "git-hooks" / "pre-push"
        if theo_hook.is_file():
            gh = tmp / "global-hooks"
            gh.mkdir()
            shutil.copy(theo_hook, gh / "pre-push")   # without its mirror helper beside it: that part is skipped
            os.chmod(gh / "pre-push", 0o755)
            before = remote_main()
            r = push(hooks_path=gh, STUB_MODE="refuse")
            check(r.returncode != 0 and remote_main() == before and "stand-in guard: refused" in r.stderr,
                  "8 through the THEO global hook the guard runs and refuses", r.stderr[-300:])
            r = push(hooks_path=gh, STUB_MODE="allow")
            check(r.returncode == 0, "8 and lets an allowed push through", r.stderr[-300:])
        else:
            print("skip 8 no ~/.theo/git-hooks/pre-push on this PC")

        # 9. The installer: both repos' git folders (a worktree's too), idempotent, keeps a hook that was there.
        inst = tmp / "inst"
        i_site = new_repo(inst / "isabi")
        i_app = new_repo(inst / "isabi-app")
        app_hook_before = "#!/bin/sh\necho someone else's hook\n"
        (i_app / ".git" / "hooks" / "pre-push").write_text(app_hook_before, encoding="utf-8")
        did = RL.install_push_guard(i_site, quiet=True)
        s_hook = (i_site / ".git" / "hooks" / "pre-push").read_text(encoding="utf-8")
        a_hook = (i_app / ".git" / "hooks" / "pre-push").read_text(encoding="utf-8")
        kept = (i_app / ".git" / "hooks" / RL.PUSH_GUARD_CHAINED)
        check(RL.PUSH_GUARD_MARKER in s_hook and RL.PUSH_GUARD_MARKER in a_hook and kept.is_file()
              and kept.read_text(encoding="utf-8") == app_hook_before and len(did) == 3,
              "9 installs into isabi and the isabi-app next to it, keeping a hook that was there as the chained one", f"{did}")
        check(RL.install_push_guard(i_site, quiet=True) == [], "9 a second run changes nothing")
        wt = inst / "wt-isabi"
        git(["worktree", "add", "-q", "-b", "wt/t", str(wt)], i_site)
        (i_site / ".git" / "hooks" / "pre-push").write_text(s_hook.replace("owner 2026-12-08", "an older text"), encoding="utf-8")
        did_wt = RL.install_push_guard(wt, quiet=True)
        check(any("updated" in d for d in did_wt) and (i_site / ".git" / "hooks" / "pre-push").read_text(encoding="utf-8") == s_hook,
              "9 run from a worktree it writes the repo's shared hooks folder, and brings an older hook text up to date", f"{did_wt}")
        art = new_repo(tmp / "art" / "isabi")
        (art / ".git" / "hooks" / "pre-push").write_text("#!/bin/sh\n# Installed by theo-artifacts-git.py --apply\nexit 0\n", encoding="utf-8")
        RL.install_push_guard(art, quiet=True)
        check(RL.PUSH_GUARD_MARKER in (art / ".git" / "hooks" / RL._ARTIFACTS_CHAIN).read_text(encoding="utf-8")
              and "theo-artifacts-git.py" in (art / ".git" / "hooks" / "pre-push").read_text(encoding="utf-8"),
              "9 next to theo-artifacts' own repo shim it goes where that shim chains to, leaving the shim alone")
        busy = new_repo(tmp / "busy" / "isabi")
        (busy / ".git" / "hooks" / "pre-push").write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        (busy / ".git" / "hooks" / RL.PUSH_GUARD_CHAINED).write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        did_b = RL.install_push_guard(busy, quiet=True)
        check(any("not installed" in d for d in did_b) and RL.PUSH_GUARD_MARKER not in (busy / ".git" / "hooks" / "pre-push").read_text(encoding="utf-8"),
              "9 never overwrites someone else's hook when the chained name is taken", f"{did_b}")

        # 10. Put in place by release_batch.py on every run; only for the real repos.
        rb = (BUILD / "release_batch.py").read_text(encoding="utf-8")
        i_main = rb.find("def main(argv")
        check(i_main > 0 and "RL.ensure_push_guard(cwd)" in rb[i_main:] and rb.find("RL.ensure_push_guard(cwd)", i_main) < rb.find('if args.cmd == "status":', i_main),
              "10 release_batch.py puts the guard in place before every command")
        local = new_repo(tmp / "local" / "isabi")
        git(["remote", "add", "origin", str(remote)], local)
        RL._BACKEND_CACHE.clear()
        RL.ensure_push_guard(local)
        check(not (local / ".git" / "hooks" / "pre-push").exists(), "10 not for repos whose remote is a folder on disk (the tooling's checks)")
        rl_src = (BUILD / "release_lock.py").read_text(encoding="utf-8")
        check('sub.add_parser("push-guard"' in rl_src and 'sub.add_parser("install-push-guard"' in rl_src
              and "for k in _GIT_LOCATION_ENV:" in rl_src, "10 release_lock.py has both commands, and the guard drops the git folder git exports to hooks")

        # 11. All of it for real: git runs the hook, the hook runs this release_lock.py, which asks a stand-in release
        #     room over HTTP (ISABI_RELEASE_API_URL). Git exports the pushing worktree's GIT_DIR to the hook; the guard
        #     must still find the holder's own git folder.
        import http.server  # noqa: PLC0415
        import threading  # noqa: PLC0415
        room = {"answer": {"ok": True, "lock": None, "version": ""}}

        class Room(http.server.BaseHTTPRequestHandler):
            def do_GET(self):  # noqa: N802
                body = json.dumps(room["answer"]).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *a):  # noqa: D401
                return

        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Room)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            e2e = tmp / "e2e"
            e_site = new_repo(e2e / "isabi")
            e_app = new_repo(e2e / "isabi-app")
            e_other = new_repo(tmp / "e2e-other" / "isabi-app")
            e_remote = tmp / "e2e-remote.git"
            git(["init", "-q", "--bare", str(e_remote)], tmp)
            e_wt = e2e / "isabi-wt"
            git(["worktree", "add", "-q", "-b", "wt/holder", str(e_wt)], e_site)
            hook_text = RL.push_guard_hook_text(BUILD / "release_lock.py").encode("utf-8")
            for r in (e_site, e_app, e_other):
                git(["remote", "add", "origin", str(e_remote)], r)
                (r / ".git" / "hooks" / "pre-push").write_bytes(hook_text)
                os.chmod(r / ".git" / "hooks" / "pre-push", 0o755)
            lid11 = "e" * 32
            give_token(e_wt, lid11)
            room["answer"] = {"ok": True, "version": "v7", "lock": held(lid11, worktree=str(e_wt))}
            env11 = {"ISABI_PUSH_GUARD_ANY_REMOTE": "1", "ISABI_RELEASE_API_URL": f"http://127.0.0.1:{srv.server_address[1]}/release",
                     "ISABI_RELEASE_API_TOKEN": "test", "PYTHONDONTWRITEBYTECODE": "1",
                     # whatever the shell running this check has set, these pushes see only the stand-in room
                     RL.PUSH_GUARD_ENV: "", RL.PUSH_GUARD_LOCK_ID_ENV: "", "ISABI_RELEASE_BACKEND": ""}
            k = [0]

            def push11(repo: Path, **extra) -> subprocess.CompletedProcess:
                k[0] += 1
                (repo / "f.txt").write_text(f"e{k[0]}\n", encoding="utf-8")
                git(["-c", "core.hooksPath=", "commit", "-q", "-am", f"e{k[0]}", "--no-verify"], repo)
                hp = git(["rev-parse", "--git-common-dir"], repo).stdout.strip()
                hooks_dir = (repo / hp).resolve() / "hooks" if not Path(hp).is_absolute() else Path(hp) / "hooks"
                return git(["-c", f"core.hooksPath={hooks_dir}", "push", "-f", "origin", "HEAD:main"], repo, env={**env11, **extra})

            r_o = push11(e_other)
            check(r_o.returncode != 0 and "not pushing to main" in r_o.stderr and "claude-test (release)" in r_o.stderr,
                  "11 for real: another session's push to main is refused while the lock is held", r_o.stderr[-400:])
            r_w = push11(e_wt)
            check(r_w.returncode == 0 and "this worktree holds the lock" in r_w.stderr,
                  "11 for real: the holder's own worktree pushes (git's GIT_DIR in the hook is that worktree's)", r_w.stderr[-400:])
            r_a = push11(e_app)
            check(r_a.returncode == 0 and "next to the worktree that holds the lock" in r_a.stderr,
                  "11 for real: the isabi-app next to the holder's worktree pushes", r_a.stderr[-400:])
            room["answer"] = {"ok": True, "lock": None, "version": ""}
            r_f = push11(e_other)
            check(r_f.returncode == 0 and "isabi push guard" not in r_f.stderr, "11 for real: lock free, the push goes through quietly", r_f.stderr[-300:])
            room["answer"] = {"ok": True, "version": "v7", "lock": held(lid11, worktree=str(e_wt))}
            r_d = push11(e_other, ISABI_RELEASE_API_URL="http://127.0.0.1:9/release")
            check(r_d.returncode == 0 and "did not answer" in r_d.stderr, "11 for real: no release room to ask, the push goes through and says so",
                  r_d.stderr[-300:])
        finally:
            srv.shutdown()
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    print(f"\nverify_push_guard: {PASS} passed, {FAIL} failed")
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
