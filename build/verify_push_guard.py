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
    saved = {k: os.environ.get(k) for k in ("GIT_DIR", RL.PUSH_GUARD_ENV, RL.PUSH_GUARD_LOCK_ID_ENV, RL.TOOLS_CARRY_ENV)}
    err = io.StringIO()
    try:
        os.chdir(cwd)
        os.environ["GIT_DIR"] = str(RL.git_dir(cwd))
        RL._GIT_DIRS.clear()   # every git folder is looked up again, with the pushing repo's GIT_DIR in the env
        os.environ.pop(RL.PUSH_GUARD_ENV, None)
        os.environ.pop(RL.PUSH_GUARD_LOCK_ID_ENV, None)
        os.environ.pop(RL.TOOLS_CARRY_ENV, None)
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


def tools_cases(tmp: Path) -> None:  # noqa: PLR0915
    """12-15: release tools pushed to isabi main while a batch is led (release_lock.py tools_only_plan and its three
    users: the push guard, the lock's claim before an upload, the deploy command's stale-checkout check). Real git."""
    ZERO = "0" * 40
    remote = tmp / "tools-remote.git"
    git(["init", "-q", "--bare", "-b", "main", str(remote)], tmp)
    seed = tmp / "tools" / "seed" / "isabi"
    seed.mkdir(parents=True)
    git(["init", "-q", "-b", "main"], seed)
    git(["config", "core.autocrlf", "false"], seed)
    git(["remote", "add", "origin", str(remote)], seed)
    for rel, body in (("build/release_lock.py", "# lock\n"), ("build/release_batch.py", "# batch\n"),
                      ("build/sync_app.py", "# sync\n"), ("build/verify_x.py", "# x\n"), ("functions/api.js", "// api\n"),
                      ("app/sw.js", "// sw\n"), (".github/workflows/deploy.yml", "name: x\n"), ("wrangler.toml", "name = 'x'\n")):
        (seed / rel).parent.mkdir(parents=True, exist_ok=True)
        (seed / rel).write_bytes(body.encode("utf-8"))   # bytes: no "\r\n" on Windows, so a file put back is the same file
    git(["add", "-A"], seed)
    git(["-c", "core.hooksPath=", "commit", "-q", "--no-verify", "-m", "seed"], seed)
    git(["-c", "core.hooksPath=", "push", "-q", "--no-verify", "origin", "main"], seed)
    base = git(["rev-parse", "HEAD"], seed).stdout.strip()

    def clone(name: str) -> Path:
        dest = tmp / "tools" / name / "isabi"
        dest.parent.mkdir(parents=True, exist_ok=True)
        git(["clone", "-q", "-c", "core.autocrlf=false", str(remote), str(dest)], tmp)
        return dest

    P = clone("pusher")            # the session that works on the release tools

    def commit(repo: Path, files: dict, msg: str = "tools") -> str:
        for rel, body in files.items():
            if body is None:
                git(["rm", "-q", "--", rel], repo)
            else:
                (repo / rel).parent.mkdir(parents=True, exist_ok=True)
                (repo / rel).write_bytes(body.encode("utf-8"))
        git(["add", "-A"], repo)
        git(["-c", "core.hooksPath=", "commit", "-q", "--no-verify", "-m", msg], repo)
        return git(["rev-parse", "HEAD"], repo).stdout.strip()

    def fresh(repo: Path, at: str = "") -> None:
        git(["checkout", "-q", "-B", "work", at or base], repo)
        git(["clean", "-q", "-fdx"], repo)

    def line(local: str, remote_sha: str = "") -> str:
        return f"refs/heads/work {local} refs/heads/main {remote_sha or base}\n"

    def carry(paths: list | None = None, **more) -> dict:
        return {"v": RL.TOOLS_CARRY_V, "siteBase": base, "sitePaths": paths or [], **more}

    lid = "f" * 32

    def info(c: dict | None) -> dict:
        d = held(lid, worktree=str(tmp / "tools" / "leader" / "isabi"), pc="another-pc")
        if c is not None:
            d["carry"] = c
        return d

    # 12. The rule by name.
    check(all(RL.is_tools_path(p) for p in ("build/release_batch.py", "build/verify_x.mjs", "build/sub/check_y.py",
                                            "build/version_levels.json", "build/_browser_lanes.py"))
          and not any(RL.is_tools_path(p) for p in (
              "", "build", "build/", "app/js/app.js", "functions/api.js", "wrangler.toml", ".github/workflows/deploy.yml",
              "migrations/0001_schema.sql", "index.html", "sw.js", "build/../functions/api.js", "build\\x.py", " build/x.py",
              "build/x.py ", "build/.hidden", "build/sub/../x.py", "Build/x.py", "xbuild/x.py", "build//x.py",
              "build/x.py.", "build/con.py", "build/sub/NUL", "build/aux.d/x.py", "build/COM1.mjs", "build/lpt9")),
          "12 release tools by name: a file under build/ and nothing else (no way out of the folder, no other folder, no name a "
          "Windows checkout cannot hold)")

    # 13. The push guard.
    fresh(P)
    t1 = commit(P, {"build/release_batch.py": "# batch 2\n", "build/scope_replay.py": "# new tool\n"})
    ok, why = RL.push_guard_tools_only(info(carry()), P, line(t1))
    check(ok and "release tools only" in why and "1 commit(s), 2 file(s)" in why,
          "13 a commit that changes files under build/ only, while the leader says it carries them: let through", why)
    rc, err, _ = guard(P, line(t1), info(carry()))
    check(rc == 0 and "release tools only" in err and "push allowed" in err,
          "13 and the guard git runs says so and lets the push through", err[:300])
    rc, err, _ = guard(P, line(t1), info(None))
    check(rc == RL.PUSH_GUARD_REFUSE_RC and "do go through while a batch is" not in err,
          "13 a lock that does not say it carries release tools (an older leader, a data-only release): refused as before", err[:300])
    rc, err, _ = guard(P, line(t1), info(carry()), env={RL.TOOLS_CARRY_ENV: "off"})
    check(rc == RL.PUSH_GUARD_REFUSE_RC, f"13 {RL.TOOLS_CARRY_ENV}=off: refused as before")
    for bad, label in ((carry(v=2), "another version of the field"), ({"v": 1, "siteBase": "abc", "sitePaths": []}, "no commit named"),
                       ({"v": 1, "siteBase": base}, "no list of files"), ({"v": 1, "siteBase": base, "sitePaths": [3]}, "a list that is not names"),
                       ("yes", "not a record"), (carry(siteBase="1" * 40), "a commit this checkout does not know")):
        ok, why = RL.push_guard_tools_only(info(bad), P, line(t1))
        check(not ok and why == "", f"13 a carry field the guard cannot use ({label}): the rule does not apply, refused as before")
    t2 = commit(P, {"build/verify_x.py": None, "build/sync_app.py": "# sync 2\n"}, "more tools")
    ok, why = RL.push_guard_tools_only(info(carry()), P, line(t2, t1))
    check(ok and "2 commit(s), 4 file(s)" in why,
          "13 a second push on top of the first: judged against the main the batch was built on, everything since", why)
    ok, why = RL.push_guard_tools_only(info(carry(["build/sync_app.py"])), P, line(t2, t1))
    check(not ok and "both changed build/sync_app.py" in why,
          "13 a file the batch being led changed too (the leader's list): refused, the leader could not carry it", why)
    rc, err, _ = guard(P, line(t2, t1), info(carry(["build/sync_app.py"])))
    check(rc == RL.PUSH_GUARD_REFUSE_RC and "both changed build/sync_app.py" in err and "do go through while a batch is" in err,
          "13 the refusal says that tools do go through, and why this push does not count as one", err[:500])
    fresh(P)
    p1 = commit(P, {"functions/api.js": "// api 2\n", "build/release_batch.py": "# batch 3\n"})
    ok, why = RL.push_guard_tools_only(info(carry()), P, line(p1))
    check(not ok and "functions/api.js" in why and "more than release tools" in why, "13 a commit that also changes a file that ships: refused", why)
    fresh(P)
    w1 = commit(P, {".github/workflows/deploy.yml": "name: y\n", "build/release_batch.py": "# batch 4\n"})
    ok, why = RL.push_guard_tools_only(info(carry()), P, line(w1))
    check(not ok and ".github/workflows/deploy.yml" in why, "13 a workflow file is not a release tool under build/: refused", why)
    fresh(P)
    commit(P, {"app/sw.js": "// sw 2\n"}, "product")
    r2 = commit(P, {"app/sw.js": "// sw\n", "build/release_batch.py": "# batch 5\n"}, "product back, and a tool")
    ok, why = RL.push_guard_tools_only(info(carry()), P, line(r2))
    check(not ok and "app/sw.js" in why
          and git(["diff", "--name-only", base, r2], P).stdout.split() == ["build/release_batch.py"],
          "13 a commit that changed a file that ships and a later one that changed it back: still not tools only", why)
    fresh(P)
    commit(P, {"build/side.py": "# side\n"}, "side")
    side = git(["rev-parse", "HEAD"], P).stdout.strip()
    fresh(P)
    commit(P, {"build/t.py": "# t\n"}, "t")
    git(["-c", "core.hooksPath=", "merge", "-q", "--no-ff", "--no-edit", side], P)
    m1 = git(["rev-parse", "HEAD"], P).stdout.strip()
    ok, why = RL.push_guard_tools_only(info(carry()), P, line(m1))
    check(not ok and "merge commit" in why, "13 a merge commit is never let through, whatever it merges", why)
    fresh(P)
    blob = subprocess.run(["git", "hash-object", "-w", "--stdin"], cwd=str(P), input=b"../functions/api.js", capture_output=True,
                          check=True).stdout.decode().strip()
    git(["update-index", "--add", "--cacheinfo", f"120000,{blob},build/link.py"], P)
    git(["-c", "core.hooksPath=", "commit", "-q", "--no-verify", "-m", "a link"], P)
    l1 = git(["rev-parse", "HEAD"], P).stdout.strip()
    git(["reset", "-q", "--hard", "HEAD"], P)
    ok, why = RL.push_guard_tools_only(info(carry()), P, line(l1))
    check(not ok and "not a plain file" in why, "13 a symlink under build/ is never let through", why)
    fresh(P)
    blob_c = subprocess.run(["git", "hash-object", "-w", "--stdin"], cwd=str(P), input=b"# the same name, another case\n",
                            capture_output=True, check=True).stdout.decode().strip()
    git(["update-index", "--add", "--cacheinfo", f"100644,{blob_c},build/Sync_App.py"], P)   # by index: Windows has one such file
    git(["-c", "core.hooksPath=", "commit", "-q", "--no-verify", "-m", "a name that differs only in case"], P)
    k1 = git(["rev-parse", "HEAD"], P).stdout.strip()
    git(["reset", "-q", "--hard", base], P)
    ok, why = RL.push_guard_tools_only(info(carry()), P, line(k1))
    check(not ok and "differs only in the case of its name from build/sync_app.py" in why,
          "13 a file whose name differs only in case from one that is there: refused (one file on a Windows checkout)", why)
    ok, why = RL.push_guard_tools_only(info(carry()), P, f"refs/heads/work {ZERO} refs/heads/main {base}\n")
    check(not ok and "deletes main" in why, "13 a push that deletes main: refused", why)
    ok, why = RL.push_guard_tools_only(info(carry()), P, line(t1, t2))
    check(not ok and "forced push" in why, "13 a forced push that drops what main holds: refused", why)
    git(["checkout", "-q", "--orphan", "elsewhere"], P)
    o1 = commit(P, {"build/release_batch.py": "# unrelated history\n"}, "elsewhere")
    ok, why = RL.push_guard_tools_only(info(carry()), P, line(o1, ZERO.replace("0", "1")))
    check(not ok, "13 a push that is not built on the main the batch was built on: refused", why)
    fresh(P)
    saved_n = RL.TOOLS_MAX_COMMITS
    RL.TOOLS_MAX_COMMITS = 1
    try:
        ok, why = RL.push_guard_tools_only(info(carry()), P, line(t2, t1))
    finally:
        RL.TOOLS_MAX_COMMITS = saved_n
    check(not ok and "more than 1" in why, "13 more commits than the limit: refused, a person looks", why)
    app_like = tmp / "tools" / "app" / "isabi-app"
    app_like.parent.mkdir(parents=True, exist_ok=True)
    git(["clone", "-q", str(remote), str(app_like)], tmp)
    (app_like / "build" / "release_lock.py").unlink()
    ok, why = RL.push_guard_tools_only(info(carry()), app_like, line(t1))
    check(not ok and why == "", "13 only isabi's build/ is carried: from a checkout with no build/release_lock.py the rule does not apply")
    try:
        ok, why = RL.push_guard_tools_only({"carry": carry()}, tmp / "no-such-folder", "garbage\n\x00")
    except Exception as exc:  # noqa: BLE001
        ok, why = True, f"raised {type(exc).__name__}"
    check(not ok, "13 never raises: a folder that is not there, a push it cannot read", why)

    # 14. The plan the leader merges from, on the batch's own tree (no list of files: the tree itself is compared).
    L = clone("leader")
    git(["checkout", "-q", "-B", "batch", base], L)
    b1 = commit(L, {"app/sw.js": "// sw of the batch\n", "build/sync_app.py": "# sync, the batch's own gate\n"}, "batch")
    git(["-c", "core.hooksPath=", "push", "-q", "--no-verify", "-f", "origin", f"{t1}:main"], P)
    git(["fetch", "-q", "origin"], L)
    plan, why = RL.tools_only_plan(L, b1, t1)
    check(plan is not None and plan["base"] == base and plan["head"] == b1 and plan["tip"] == t1
          and sorted(c["path"] for c in plan["changes"]) == ["build/release_batch.py", "build/scope_replay.py"]
          and all(c["oid"] and c["mode"] == "100644" for c in plan["changes"]),
          "14 the leader's plan: main's version of exactly the files main changed, the batch's own tree compared", why)
    ok, what = RL.tools_only_ahead(L, "HEAD", "origin/main")
    check(ok and "1 commit(s) of release tools under build/" in what, "14 tools_only_ahead says yes, and what main gained", what)
    git(["-c", "core.hooksPath=", "push", "-q", "--no-verify", "-f", "origin", f"{t2}:main"], P)
    git(["fetch", "-q", "origin"], L)
    plan, why = RL.tools_only_plan(L, b1, t2)
    check(plan is None and "both changed build/sync_app.py" in why,
          "14 a file the batch changed too: no plan (never a merge by content)", why)
    plan, why = RL.tools_only_plan(L, b1, "not-a-sha")
    check(plan is None and why, "14 commits that cannot be read: no plan, a reason, no exception")
    plan, why = RL.tools_only_plan(L, b1, b1)
    check(plan is None, "14 a main that gained nothing: no plan (nothing to carry)")

    # 15. The lock's claim right before an upload, and the deploy command's stale-checkout check.
    saved_env = {k: os.environ.get(k) for k in (RL.TOOLS_DEPLOY_ENV, RL.TOOLS_CARRY_ENV, "ISABI_RELEASE_BACKEND", "ISABI_RELEASE_LOCK")}
    for k in saved_env:
        os.environ.pop(k, None)
    RL._BACKEND_CACHE.clear()
    RL._GIT_DIRS.clear()
    quiet_out = io.StringIO()
    try:
        git(["-c", "core.hooksPath=", "push", "-q", "--no-verify", "-f", "origin", f"{t1}:main"], P)
        from contextlib import redirect_stdout  # noqa: PLC0415
        with redirect_stdout(quiet_out), redirect_stderr(quiet_out):
            RL.acquire(L, holder="claude-test (tools)", quiet=True)

        def claim() -> str:
            try:
                with redirect_stdout(quiet_out), redirect_stderr(quiet_out):
                    RL.claim_deploy(L, b1, "pages-only deploy")
                return "claimed"
            except RL.LockError as exc:
                return str(exc)

        got = claim()
        check("does not contain origin/main" in got and not RL.last_deploy(RL.read_remote_lock(L)[1]),
              "15 main ahead by release tools, the leader did not ask: the claim refuses as it always did", got[:200])
        os.environ[RL.TOOLS_DEPLOY_ENV] = "1"
        os.environ[RL.TOOLS_CARRY_ENV] = "off"
        got = claim()
        check("does not contain origin/main" in got, f"15 {RL.TOOLS_CARRY_ENV}=off: refused although the leader asked", got[:200])
        os.environ.pop(RL.TOOLS_CARRY_ENV)
        import deploy_cloudflare as dc  # noqa: PLC0415
        env_dc = {**os.environ}
        with redirect_stdout(quiet_out), redirect_stderr(quiet_out):
            rc_dc = dc._check_checkout_not_behind_origin_impl(L, fetch=True, env=env_dc)
        check(rc_dc == 0 and "release tools under build/" in quiet_out.getvalue(),
              "15 the deploy command's stale-checkout check passes for a leader's deploy when main is ahead by release tools only")
        try:
            with redirect_stdout(quiet_out), redirect_stderr(quiet_out):
                rc_dc2 = dc._check_checkout_not_behind_origin_impl(L, fetch=True, env={k: v for k, v in env_dc.items() if k != RL.TOOLS_DEPLOY_ENV})
        except SystemExit as exc:
            rc_dc2 = exc.code
        check(rc_dc2 == 2, "15 the same check without the leader's word: refused (exit 2), as it always was", f"{rc_dc2}")
        got = claim()
        dep = RL.last_deploy(RL.read_remote_lock(L)[1]) or {}
        check(got == "claimed" and dep.get("sha") == b1,
              "15 the leader asked: the batch's own commit is recorded as the live deploy although main is ahead by tools", got[:200])
        git(["fetch", "-q", "origin"], P)
        git(["checkout", "-q", "-B", "work", "origin/main"], P)
        x1 = commit(P, {"functions/api.js": "// pushed past the guard\n"}, "feat: not a tool")
        git(["-c", "core.hooksPath=", "push", "-q", "--no-verify", "origin", f"{x1}:main"], P)
        got = claim()
        check("does not contain origin/main" in got and "functions/api.js" in got,
              "15 main then gains a file that ships: the next claim refuses, and names it (the rule is read at every upload)", got[:300])
        try:
            with redirect_stdout(quiet_out), redirect_stderr(quiet_out):
                rc_dc3 = dc._check_checkout_not_behind_origin_impl(L, fetch=True, env=env_dc)
        except SystemExit as exc:
            rc_dc3 = exc.code
        check(rc_dc3 == 2, "15 and so does the deploy command's own check", f"{rc_dc3}")
        with redirect_stdout(quiet_out), redirect_stderr(quiet_out):
            RL.release(L, force=True, quiet=True)
    finally:
        for k, v in saved_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        RL._BACKEND_CACHE.clear()
        RL._GIT_DIRS.clear()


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

        tools_cases(tmp)
        app_tools_cases(tmp)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    print(f"\nverify_push_guard: {PASS} passed, {FAIL} failed")
    return 1 if FAIL else 0


def app_tools_cases(tmp: Path) -> None:  # noqa: PLR0915
    """16: isabi-app checks & check JS helpers pushed to isabi-app main while a batch is led."""
    ZERO = "0" * 40
    remote = tmp / "app-tools-remote.git"
    git(["init", "-q", "--bare", "-b", "main", str(remote)], tmp)
    seed = tmp / "app-tools" / "seed" / "isabi-app"
    seed.mkdir(parents=True)
    git(["init", "-q", "-b", "main"], seed)
    git(["config", "core.autocrlf", "false"], seed)
    git(["remote", "add", "origin", str(remote)], seed)
    for rel, body in (
        ("sw.js", "// sw\n"),
        ("js/app.js", "// app\n"),
        ("server.py", "# server\n"),
        ("build/i18n_dict.json", "{}\n"),
        ("build/pack_tool.py", "import verify_used\n"),
        ("build/verify_x.mjs", "// x\n"),
        ("build/verify_used.mjs", "// used\n"),
        ("build/_browser_slot.mjs", "// slot\n"),
        ("build/_helper.py", "# py helper\n"),
    ):
        (seed / rel).parent.mkdir(parents=True, exist_ok=True)
        (seed / rel).write_bytes(body.encode("utf-8"))
    git(["add", "-A"], seed)
    git(["-c", "core.hooksPath=", "commit", "-q", "--no-verify", "-m", "seed"], seed)
    git(["-c", "core.hooksPath=", "push", "-q", "--no-verify", "origin", "main"], seed)
    base = git(["rev-parse", "HEAD"], seed).stdout.strip()

    P = tmp / "app-tools" / "pusher" / "isabi-app"
    P.parent.mkdir(parents=True, exist_ok=True)
    git(["clone", "-q", "-c", "core.autocrlf=false", str(remote), str(P)], tmp)

    def commit(files: dict, msg: str = "checks") -> str:
        for rel, body in files.items():
            if body is None:
                git(["rm", "-q", "--", rel], P)
            else:
                (P / rel).parent.mkdir(parents=True, exist_ok=True)
                (P / rel).write_bytes(body.encode("utf-8"))
        git(["add", "-A"], P)
        git(["-c", "core.hooksPath=", "commit", "-q", "--no-verify", "-m", msg], P)
        return git(["rev-parse", "HEAD"], P).stdout.strip()

    def fresh(at: str = "") -> None:
        git(["checkout", "-q", "-B", "work", at or base], P)
        git(["clean", "-q", "-fdx"], P)

    def line(local: str, remote_sha: str = "") -> str:
        return f"refs/heads/work {local} refs/heads/main {remote_sha or base}\n"

    def carry(paths: list | None = None, tokens: dict | None = None, **more) -> dict:
        return {"v": RL.TOOLS_CARRY_V, "appBase": base, "appPaths": paths or [], "appToolTokens": tokens or {}, **more}

    lid = "a" * 32

    def info(c: dict | None) -> dict:
        d = held(lid, worktree=str(tmp / "app-tools" / "leader" / "isabi"), pc="another-pc")
        if c is not None:
            d["carry"] = c
        return d

    check(
        all(RL.is_app_check_path(p) for p in (
            "build/verify_x.mjs", "build/sub/check_y.py", "build/audit_i18n.py",
            "build/_browser_slot.mjs", "build/_gate_scope.mjs",
        ))
        and not any(RL.is_app_check_path(p) for p in (
            "server.py", "build/i18n_dict.json", "build/i18n_engine.js", "build/pack_seed_parts.py",
            "build/_helper.py", "build/release_batch.py", "js/app.js", "sw.js",
            "build/../js/verify_x.mjs", "build\\verify_x.py", "build/verify_x.mjs.", "build/con.py",
        )),
        "16 isabi-app checks and JS check helpers by name (never server.py, i18n, seed packers, or Python helpers)",
    )

    fresh()
    t1 = commit({"build/verify_x.mjs": "// x2\n", "build/_gate_scope.mjs": "// scope\n", "build/sub/check_z.py": "# z\n"})
    c_ok = carry(["build/i18n_dict.json", "build/verify_other.mjs"])
    ok, why = RL.push_guard_tools_only(info(c_ok), P, line(t1))
    check(ok and "checks only" in why and "1 commit(s), 3 file(s)" in why,
          "16 isabi-app checks + check JS helpers pass push-guard even when batch touched build/i18n_dict.json", why)
    rc, err, _ = guard(P, line(t1), info(c_ok))
    check(rc == 0 and "checks only" in err and "push allowed" in err,
          "16 and cmd_push_guard says so and lets the push through", err[:300])
    rc, _, _ = guard(P, line(t1), info(carry()), env={RL.TOOLS_CARRY_ENV: "off"})
    check(rc == RL.PUSH_GUARD_REFUSE_RC, f"16 {RL.TOOLS_CARRY_ENV}=off: refused")
    for bad, lbl in (
        ({"v": 1, "siteBase": base, "sitePaths": []}, "site fields only"),
        ({"v": 1, "appBase": base, "appPaths": []}, "missing appToolTokens"),
        ({"v": 1, "appBase": base, "appPaths": [], "appToolTokens": {"a.py": "bad"}}, "bad appToolTokens"),
        (carry(appBase="1" * 40), "unknown appBase"),
    ):
        ok, why = RL.push_guard_tools_only(info(bad), P, line(t1))
        check(not ok and why == "", f"16 invalid app carry ({lbl}): rule does not apply", why)

    t2 = commit({"build/verify_x.mjs": None, "build/_browser_slot.mjs": "// slot 2\n"}, "more checks")
    ok, why = RL.push_guard_tools_only(info(c_ok), P, line(t2, t1))
    check(ok and "2 commit(s)" in why, "16 chained isabi-app check push passes against appBase", why)

    rc, err, _ = guard(P, line(t2, t1), info(carry(["build/_browser_slot.mjs"])))
    check(rc == RL.PUSH_GUARD_REFUSE_RC and "both changed build/_browser_slot.mjs" in err and "isabi-app" in err,
          "16 overlap with batch appPaths is refused naming isabi-app", err[:400])

    fresh()
    u1 = commit({"build/verify_used.mjs": "// used 2\n"})
    ok, why = RL.push_guard_tools_only(info(carry()), P, line(u1))
    check(not ok and "verify_used.mjs is named by build/pack_tool.py" in why,
          "16 check named by a non-check tool at appBase: refused", why)

    fresh()
    u2 = commit({"build/verify_batch_ref.mjs": "// batch ref\n"})
    ok, why = RL.push_guard_tools_only(info(carry([], {"build/new_tool.py": ["verify_batch_ref"]})), P, line(u2))
    check(not ok and "verify_batch_ref.mjs is named by build/new_tool.py" in why,
          "16 check newly named by a batch tool in appToolTokens: refused", why)

    for rel, body, lbl in (
        ("server.py", "# server 2\n", "server.py"),
        ("build/i18n_dict.json", '{"k": 1}\n', "build/i18n_dict.json"),
        ("build/pack_seed_parts.py", "# packer\n", "build/pack_seed_parts.py"),
        ("build/_helper.py", "# py helper 2\n", "build/_helper.py"),
        ("build/release_batch.py", "# not an app check\n", "build/release_batch.py"),
        ("js/app.js", "// app 2\n", "js/app.js"),
    ):
        fresh()
        b_sha = commit({rel: body})
        ok, why = RL.push_guard_tools_only(info(carry()), P, line(b_sha))
        check(not ok and rel in why and "change more than checks" in why, f"16 {lbl}: refused", why)

    fresh()
    commit({"js/app.js": "// temp\n"}, "temp")
    rev_sha = commit({"js/app.js": "// app\n", "build/verify_x.mjs": "// x3\n"}, "revert")
    ok, why = RL.push_guard_tools_only(info(carry()), P, line(rev_sha))
    check(not ok and "js/app.js" in why, "16 touch-and-revert of js/app.js: refused", why)

    fresh()
    commit({"build/verify_side.mjs": "// s\n"}, "side")
    side = git(["rev-parse", "HEAD"], P).stdout.strip()
    fresh()
    commit({"build/verify_t.mjs": "// t\n"}, "t")
    git(["-c", "core.hooksPath=", "merge", "-q", "--no-ff", "--no-edit", side], P)
    m_sha = git(["rev-parse", "HEAD"], P).stdout.strip()
    ok, why = RL.push_guard_tools_only(info(carry()), P, line(m_sha))
    check(not ok and "merge commit" in why, "16 merge commit in isabi-app: refused", why)

    fresh()
    blob = subprocess.run(["git", "hash-object", "-w", "--stdin"], cwd=str(P), input=b"../js/app.js", capture_output=True,
                          check=True).stdout.decode().strip()
    git(["update-index", "--add", "--cacheinfo", f"120000,{blob},build/verify_link.mjs"], P)
    git(["-c", "core.hooksPath=", "commit", "-q", "--no-verify", "-m", "link"], P)
    l_sha = git(["rev-parse", "HEAD"], P).stdout.strip()
    git(["reset", "-q", "--hard", "HEAD"], P)
    ok, why = RL.push_guard_tools_only(info(carry()), P, line(l_sha))
    check(not ok and "not a plain file" in why, "16 symlink in isabi-app: refused", why)

    fresh()
    blob_c = subprocess.run(["git", "hash-object", "-w", "--stdin"], cwd=str(P), input=b"// twin\n",
                            capture_output=True, check=True).stdout.decode().strip()
    git(["update-index", "--add", "--cacheinfo", f"100644,{blob_c},build/verify_X.mjs"], P)
    git(["-c", "core.hooksPath=", "commit", "-q", "--no-verify", "-m", "case twin"], P)
    k_sha = git(["rev-parse", "HEAD"], P).stdout.strip()
    git(["reset", "-q", "--hard", base], P)
    ok, why = RL.push_guard_tools_only(info(carry()), P, line(k_sha))
    check(not ok and "differs only in the case of its name from build/verify_x.mjs" in why,
          "16 Windows case-only twin in isabi-app: refused", why)

    ok, why = RL.push_guard_tools_only(info(carry()), P, f"refs/heads/work {ZERO} refs/heads/main {base}\n")
    check(not ok and "deletes main" in why, "16 delete main in isabi-app: refused", why)
    ok, why = RL.push_guard_tools_only(info(carry()), P, line(t1, t2))
    check(not ok and "forced push" in why, "16 forced push in isabi-app: refused", why)
    fresh()
    saved_n = RL.TOOLS_MAX_COMMITS
    RL.TOOLS_MAX_COMMITS = 1
    try:
        ok, why = RL.push_guard_tools_only(info(carry()), P, line(t2, t1))
    finally:
        RL.TOOLS_MAX_COMMITS = saved_n
    check(not ok and "more than 1" in why, "16 > TOOLS_MAX_COMMITS in isabi-app: refused", why)


if __name__ == "__main__":
    sys.exit(main())
