"""Gate: build/release_lock.py (one release at a time) and its place in deploy_cloudflare.py, release_data_only.py and
the push-to-main workflow.

Offline: a bare repository in a temp folder stands in for GitHub; two clones play two sessions (or a session and the
workflow). Never touches the real remote, the working tree of this checkout or Cloudflare.
Run: python build/verify_release_lock.py      (exit 1 with every failed check named)
"""
from __future__ import annotations

import contextlib
import io
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile

sys.stdout.reconfigure(encoding="utf-8")
BUILD = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(BUILD))

from _wsl_fast import maybe_reexec_in_wsl  # noqa: E402

maybe_reexec_in_wsl(__file__, __name__)

import release_lock as RL  # noqa: E402

# Offline means offline: an inherited backend choice must never point this gate at the live Cloudflare coordinator.
for _k in ("ISABI_RELEASE_BACKEND", "ISABI_RELEASE_API_URL"):
    os.environ.pop(_k, None)

RESULTS: list[tuple[bool, str]] = []
NOW = "ISABI_RELEASE_LOCK_NOW"


def check(ok: bool, name: str) -> None:
    RESULTS.append((bool(ok), name))
    print(f"[{'PASS' if ok else 'FAIL'}] {name}")


def git(cwd: pathlib.Path, *args: str) -> str:
    env = dict(os.environ, GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@t", GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@t")
    return subprocess.run(["git", *args], cwd=str(cwd), input="", capture_output=True, text=True, check=True, env=env).stdout.strip()


def raises_lock(fn, *a, **k) -> str:
    try:
        with contextlib.redirect_stdout(io.StringIO()):
            fn(*a, **k)
    except RL.LockError as exc:
        return str(exc) or "LockError"
    return ""


def quiet(fn, *a, **k):
    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
        return fn(*a, **k)


def exits(fn, *a, **k):
    try:
        quiet(fn, *a, **k)
    except SystemExit as exc:
        return exc.code
    return None


def commit_file(repo: pathlib.Path, name: str) -> str:
    (repo / name).write_text(name, encoding="utf-8")
    git(repo, "add", name)
    git(repo, "commit", "-q", "-m", name)
    return git(repo, "rev-parse", "HEAD")


def main_tip(repo: pathlib.Path) -> str:
    git(repo, "fetch", "-q", "origin")
    return git(repo, "rev-parse", "origin/main")


def deployed(repo: pathlib.Path) -> list[str]:
    return [d.get("sha") for d in RL.read_remote_lock(repo)[1].get("deployed") or []]


def main() -> int:
    tmp = pathlib.Path(tempfile.mkdtemp(prefix="isabi-release-lock-"))
    for k in ("ISABI_RELEASE_LOCK", NOW):
        os.environ.pop(k, None)
    try:
        origin = tmp / "origin.git"
        git(tmp, "init", "-q", "--bare", "-b", "main", str(origin))
        seed = tmp / "seed"
        git(tmp, "clone", "-q", str(origin), str(seed))
        commit_file(seed, "a.txt")
        git(seed, "push", "-q", "origin", "HEAD:main")
        A, B = tmp / "A", tmp / "B"
        git(tmp, "clone", "-q", str(origin), str(A))
        git(tmp, "clone", "-q", str(origin), str(B))

        # 1. free lock; A takes it; B cannot
        check(RL.read_remote_lock(A) == ("", {}), "free lock reads as free")
        info = quiet(RL.acquire, A, holder="session A", version="v19.6.900")
        check(bool(info.get("lockId")) and RL.held_by_me(info, A), "A takes the free lock and holds it")
        sha_b, info_b = RL.read_remote_lock(B)
        check(bool(sha_b) and info_b.get("holder") == "session A" and not RL.held_by_me(info_b, B), "B sees A's lock and does not hold it")
        check("held by session A" in raises_lock(RL.acquire, B, holder="session B"), "B's acquire is refused while A holds it")
        check(exits(RL.require_release_lock, B, purpose="test deploy") == 2, "B's deploy is stopped (exit 2) while A holds the lock")

        # 2. CAS on the remote ref
        tree = git(B, "mktree", "--missing")
        c = git(B, "commit-tree", tree, "-m", "race")
        check(RL._push_lock(c, "", B) is False, "a create race loses when the ref already exists (server-side compare)")
        check(RL._push_lock("", "0" * 40, B) is False, "a delete with a stale lease is refused")
        # A replace must lose too when the lock moved since it was read. With "+" in the refspec git forced the push
        # and ignored the lease (found 2026-11-13): a renew or a takeover could overwrite another session's lock.
        stale = sha_b
        quiet(RL.renew, A)  # the holder renews: the lock is a new commit now
        moved = RL.read_remote_lock(B)[0]
        check(moved != stale and RL._push_lock(c, stale, B) is False and RL.read_remote_lock(A)[0] == moved,
              "a replace with a stale lease is refused and leaves the lock as it is")
        check(RL._push_lock(c, moved, B) is True and git(A, "ls-remote", "origin", RL.LOCK_REF).split()[0] == c,
              "a replace with the current value goes through")
        git(B, "push", "-q", "--force", "origin", f"{moved}:{RL.LOCK_REF}")  # put A's lock back for the checks below

        # 3. the token is per worktree
        wt = tmp / "A-wt"
        git(A, "worktree", "add", "-q", "--detach", str(wt))
        check(not RL.held_by_me(RL.read_remote_lock(wt)[1], wt), "another worktree of the same clone does not hold the lock")

        # 4. held, nothing deployed yet: the workflow does not deploy over it (review H1)
        quiet(RL.require_release_lock, A, purpose="test deploy")
        check(RL.read_remote_lock(A)[1].get("lockId") == info.get("lockId"), "the holder's deploy renews the same lock")
        ok, fail, _ = quiet(RL.ci_acquire, B, main_tip(B), wait_s=0)
        check(ok is False and fail is False, "workflow: a lock held with nothing deployed yet is not deployed over")

        # 5. claim before going live; a commit lacking the current main is refused
        dep = commit_file(A, "b.txt")
        quiet(RL.claim_deploy, A, dep, "pages-only deploy")
        check(deployed(B) == [dep], "claim_deploy writes the commit into the lock before going live")
        git(B, "pull", "-q", "--ff-only", "origin", "main")
        commit_file(B, "peer.txt")
        git(B, "push", "-q", "origin", "HEAD:main")  # a peer reaches main meanwhile (pushing main needs no lock)
        check("does not contain origin/main" in raises_lock(RL.claim_deploy, A, dep, "pages-only deploy"),
              "claim_deploy refuses a commit that lacks what reached main since the lock was taken")
        git(A, "pull", "-q", "--rebase", "origin", "main")
        dep2 = git(A, "rev-parse", "HEAD")
        quiet(RL.claim_deploy, A, dep2, "pages-only deploy")
        check(deployed(B) == [dep, dep2], "the rebased redeploy is recorded as the latest deploy")
        msg = raises_lock(RL.release, A)
        check("not on origin/main" in msg and "rebased" in msg, "release is refused until the live deploy is on main, and says what to do")
        check("does not hold it" in raises_lock(RL.release, B), "B cannot release A's lock")
        ok, fail, _ = quiet(RL.ci_acquire, B, main_tip(B), wait_s=0)
        check(ok is False and fail is False, "workflow: does not deploy main while the holder's unpushed deploy is live")

        # 6. expired with an unpushed live deploy
        os.environ[NOW] = "2099-01-01T00:00:00Z"
        check("not on origin/main" in raises_lock(RL.acquire, B, holder="session B"), "an expired lock with an unpushed deploy is not taken over")
        ok, fail, _ = quiet(RL.ci_acquire, B, main_tip(B), wait_s=0)
        check(ok is False and fail is True, "workflow: an expired lock with an unpushed live deploy fails the run")
        os.environ.pop(NOW)

        # 7. push, release; then the workflow takes the free lock, records its commit and gives it back
        git(A, "push", "-q", "origin", "HEAD:main")
        quiet(RL.release, A)
        check(RL.read_remote_lock(B) == ("", {}) and not RL._token_path(A).exists(), "after push + release the lock is free and A's token is gone")
        tip = main_tip(B)
        ok, fail, _ = quiet(RL.ci_acquire, B, tip, wait_s=0, holder="GitHub Actions test")
        _, info_ci = RL.read_remote_lock(A)
        check(ok is True and info_ci.get("holder") == "GitHub Actions test" and deployed(A) == [tip],
              "workflow: takes the free lock and records the pushed commit before going live")
        check("held by GitHub Actions test" in raises_lock(RL.acquire, A, holder="session A"), "a session waits while the workflow deploys")
        quiet(RL.renew, B, ttl_min=30)
        quiet(RL.release, B)
        check(RL.read_remote_lock(A) == ("", {}), "workflow: renews before going live and gives the lock back")

        # 8. the holder already deployed exactly this commit
        quiet(RL.acquire, A, holder="session A")
        quiet(RL.claim_deploy, A, tip, "pages-only deploy")
        ok, fail, msg = quiet(RL.ci_acquire, B, tip, wait_s=0)
        check(ok is False and fail is False and "already deployed" in msg, "workflow: nothing to do when the holder already deployed this commit")
        quiet(RL.release, A)

        # 9. expiry, grace period and takeover; the old holder cannot go live any more (review H2)
        os.environ[NOW] = "2030-01-01T00:00:00Z"
        quiet(RL.acquire, A, holder="session A", ttl_min=5)
        os.environ[NOW] = "2030-01-01T00:12:00Z"
        check("held by session A" in raises_lock(RL.acquire, B, holder="session B"), "no takeover within 10 min of expiry (clock skew)")
        os.environ[NOW] = "2030-01-01T00:20:00Z"
        info_b2 = quiet(RL.acquire, B, holder="session B")
        check(info_b2.get("holder") == "session B" and (info_b2.get("tookOverFrom") or {}).get("holder") == "session A",
              "an expired lock with nothing unpushed is taken over, and the takeover is recorded")
        check("does not hold it" in raises_lock(RL.renew, A), "the old holder cannot renew after a takeover")
        late = commit_file(A, "late.txt")
        check("no longer holds it" in raises_lock(RL.claim_deploy, A, late, "pages-only deploy") and deployed(B) == [],
              "the old holder cannot go live after a takeover, and nothing is written into the new lock")
        check(exits(RL.claim_deploy_or_exit, A, late, "pages-only deploy") == 2, "the deploy scripts stop (exit 2) instead of going live")
        os.environ.pop(NOW)
        quiet(RL.release, B)

        # 10. --takeover covers an expired lock with an unpushed deploy
        git(B, "pull", "-q", "--ff-only", "origin", "main")
        quiet(RL.acquire, B, holder="session B")
        dep3 = commit_file(B, "c.txt")
        quiet(RL.claim_deploy, B, dep3, "full deploy")
        os.environ[NOW] = "2099-01-01T03:00:00Z"
        info_a2 = quiet(RL.acquire, A, holder="session A", takeover=True)
        check(info_a2.get("holder") == "session A", "acquire --takeover takes an expired lock with an unpushed deploy")
        os.environ.pop(NOW)
        quiet(RL.release, A, force=True)

        # 11. a lock that cannot be read is never free (review M3)
        blob = subprocess.run(["git", "hash-object", "-w", "--stdin"], cwd=str(B), input=b"not json", capture_output=True).stdout.decode().strip()
        bad_tree = subprocess.run(["git", "mktree"], cwd=str(B), input=f"100644 blob {blob}\tLOCK.json\n".encode(), capture_output=True).stdout.decode().strip()
        bad = git(B, "commit-tree", bad_tree, "-m", "bad lock")
        git(B, "push", "-q", "origin", f"{bad}:{RL.LOCK_REF}")
        check("cannot be read" in raises_lock(RL.acquire, A, holder="session A"), "an unreadable lock refuses acquire")
        check("cannot be read" in raises_lock(RL.ci_acquire, A, main_tip(A), wait_s=0), "an unreadable lock stops the workflow")
        git(B, "push", "-q", "origin", f":{RL.LOCK_REF}")

        # 11b. a remote that refuses the lock push fails the workflow run loudly (round 2, M1)
        hook = origin / "hooks" / "pre-receive"
        hook.write_text("#!/bin/sh\necho refused >&2\nexit 1\n", encoding="utf-8", newline="\n")
        hook.chmod(0o755)
        git(origin, "config", "core.hooksPath", str(origin / "hooks"))  # a global hooksPath would hide it
        ok, fail, msg = quiet(RL.ci_acquire, A, main_tip(A), wait_s=0)
        check(ok is False and fail is True and "cannot take the release lock" in msg, "workflow: a lock it cannot write fails the run")
        hook.unlink()
        if not ok and RL.read_remote_lock(A)[0]:
            git(B, "push", "-q", "origin", f":{RL.LOCK_REF}")

        # 12. bypass
        os.environ["ISABI_RELEASE_LOCK"] = "off"
        check(quiet(RL.require_release_lock, B, purpose="x") is None, "ISABI_RELEASE_LOCK=off bypasses the lock")
        os.environ.pop("ISABI_RELEASE_LOCK")
        check(quiet(RL.require_release_lock, B, purpose="x", bypass=True) is None, "--no-release-lock bypasses the lock")
        check(exits(RL.claim_deploy_or_exit, B, dep3, "x", bypass=True) is None, "--no-release-lock skips the pre-deploy claim")

        # 13. unreadable remote fails closed
        git(B, "remote", "set-url", "origin", str(tmp / "missing.git"))
        check(exits(RL.require_release_lock, B, purpose="x") == 2, "an unreachable remote stops the deploy")

        # 14. live comparison: Cloudflare's analytics beacon and the dropped last newline are not a difference
        main_html = b"\xef\xbb\xbf<html><body>\n  </script>\n</body>\n</html>\n"
        live_html = (b"<html><body>\n  </script>\n<script type=\"module\" src=\"https://static.cloudflareinsights.com/beacon.min.js/v1\" "
                     b"data-cf-beacon='{\"r\":1}' crossorigin=\"anonymous\"></script>\n</body>\n</html>")
        check(RL._served_id("app/index.html", main_html) == RL._served_id("app/index.html", live_html), "live HTML with the Cloudflare beacon matches main")
        check(RL._served_id("app/index.html", main_html) != RL._served_id("app/index.html", live_html.replace(b"<body>", b"<body x>")),
              "a real HTML change still shows as a difference")
        check(RL._served_id("app/sw.js", b"a\n") != RL._served_id("app/sw.js", b"a"), "non-HTML files compare byte for byte")

        # 15. wiring
        import deploy_cloudflare as D  # noqa: PLC0415

        check(D.parse_cli_args(["--pages-only", "--no-release-lock"]).no_release_lock is True, "deploy_cloudflare.py accepts --no-release-lock")
        check(exits(D.parse_cli_args, ["--configure-domain", "--no-release-lock"]) == 2, "--configure-domain rejects --no-release-lock")
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            D.print_dry_run_plan(D.parse_cli_args(["--pages-only", "--dry"]))
        check("Hold the release lock" in buf.getvalue(), "the dry-run plan lists the release lock step")
        src = (BUILD / "deploy_cloudflare.py").read_text(encoding="utf-8")
        i_lock = src.find("release_lock.require_release_lock(")
        i_fresh = src.find("check_checkout_not_behind_origin(\n        ISABI_ROOT,")
        i_po = src.find('_claim_deploy("pages-only deploy")\n        deploy_pages(env)')
        i_full = src.find('_claim_deploy("full deploy")\n    deploy_pages(env)')
        check(0 < i_lock < i_fresh < i_po and i_full > 0, "deploy_cloudflare.py: lock, then freshness, then a claim right before each deploy_pages")
        rd = (BUILD / "release_data_only.py").read_text(encoding="utf-8")
        check('a.stage in ("upload", "r2", "pages")' in rd and "lock_mod().require_release_lock(" in rd,
              "release_data_only.py holds the lock for upload, r2 and pages")
        check(0 < rd.find("claim_deploy_or_exit(ISABI, head") < rd.find('"pages", "deploy", str(bundle)'),
              "release_data_only.py claims right before the Pages upload")
        check('_load_committed("release_lock")' in rd, "release_data_only.py runs the lock code committed at HEAD")
        wf = (BUILD.parent / ".github" / "workflows" / "deploy.yml").read_text(encoding="utf-8")
        i_acq, i_renew, i_dep, i_rel = (wf.find("release_lock.py ci-acquire"), wf.find("release_lock.py renew"),
                                        wf.find("- name: Deploy"), wf.find("release_lock.py release"))
        check(0 < i_acq < i_renew < i_dep < i_rel and wf.count("steps.lock.outputs.deploy == 'true'") >= 5,
              "workflow: takes the lock, renews it right before Deploy, gives it back; live steps gated on it")
        check("contents: write" not in wf and "contents: read" in wf and "GH_LOCK_TOKEN" not in wf and "github.token" not in wf,
              "workflow: the lock is in Cloudflare, so the run holds no GitHub write permission and no GitHub token")
        # The leader's PC deploys (owner 2026-11-26): a push to main only runs the checks. The runner takes the lock,
        # and so deploys, only on a manual dispatch with "deploy" ticked; every live step hangs on that lock step.
        lock_step = wf[wf.find("- name: Release lock\n"):i_acq]
        lock_if = next((ln.strip() for ln in lock_step.splitlines() if ln.strip().startswith("if:")), "")
        check("github.event_name == 'workflow_dispatch'" in lock_if and "&& inputs.deploy" in lock_if
              and "github.ref == 'refs/heads/main'" in lock_if and "||" not in lock_if,
              "workflow: a push to main never takes the lock (the leader's PC deploys); only a manual dispatch on main "
              "that asks for a deploy does")
        gated = [blk for blk in wf.split("\n      - name: ")[1:]
                 if any(k in blk for k in ("wrangler@4 ", "release_lock.py renew", "deploy_cloudflare.py --"))]
        check(len(gated) >= 4 and all("steps.lock.outputs.deploy == 'true'" in blk for blk in gated),
              "workflow: every step that touches Cloudflare or the live site runs only after that lock step said deploy")
        wd = wf[wf.find("\non:\n"):wf.find("\npermissions:")]
        check("workflow_dispatch:" in wd and "deploy:" in wd and "type: boolean" in wd and "default: false" in wd,
              "workflow: the manual deploy switch is off unless ticked")
        check("--pages-only" in (BUILD / "release_batch.py").read_text(encoding="utf-8").split("def _print_batch", 1)[1].split("\ndef ", 1)[0],
              "release_batch.py tells a leader to deploy from its PC (deploy_cloudflare.py --pages-only)")

        # 16. prune (--days < 0 rejected; --dry deletes nothing; deletes >=7d merged/patch-equiv/shipped, keeps <7d, waiting/left_out/locked, and >=7d unmerged)
        check(exits(RL.main, ["prune", "--days", "-1"]) == 2, "prune --days -1 exits 2")
        p_tmp = tmp / "prune-suite"
        p_tmp.mkdir()
        p_orig = p_tmp / "isabi-origin.git"
        p_app_orig = p_tmp / "app-origin.git"
        git(p_tmp, "init", "-q", "--bare", "-b", "main", str(p_orig))
        git(p_tmp, "init", "-q", "--bare", "-b", "main", str(p_app_orig))
        p_isabi = p_tmp / "isabi"
        p_app = p_tmp / "isabi-app"
        git(p_tmp, "clone", "-q", str(p_orig), str(p_isabi))
        git(p_tmp, "clone", "-q", str(p_app_orig), str(p_app))

        old_date = "2026-11-01T12:00:00Z"
        recent_date = "2026-11-18T12:00:00Z"
        os.environ[NOW] = "2026-11-20T12:00:00Z"

        def timed_commit(repo: pathlib.Path, fname: str, content: str, date_iso: str) -> str:
            (repo / fname).write_text(content, encoding="utf-8")
            git(repo, "add", fname)
            env_t = dict(os.environ, GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@t", GIT_COMMITTER_NAME="t",
                         GIT_COMMITTER_EMAIL="t@t", GIT_AUTHOR_DATE=date_iso, GIT_COMMITTER_DATE=date_iso)
            subprocess.run(["git", "commit", "-q", "-m", fname], cwd=str(repo), env=env_t, check=True)
            return git(repo, "rev-parse", "HEAD")

        base_i = timed_commit(p_isabi, "base.txt", "base\n", old_date)
        git(p_isabi, "push", "-q", "-u", "origin", "HEAD:main")
        base_a = timed_commit(p_app, "base.txt", "base\n", old_date)
        git(p_app, "push", "-q", "-u", "origin", "HEAD:main")

        # isabi branches: (a) old merged, (b) old genuinely unmerged, (c) old waiting in queue
        git(p_isabi, "checkout", "-q", "-b", "wt/old-merged", base_i)
        merged_i_sha = timed_commit(p_isabi, "m.txt", "m\n", old_date)
        git(p_isabi, "push", "-q", "origin", "wt/old-merged")
        git(p_isabi, "checkout", "-q", "main")
        git(p_isabi, "merge", "-q", "--no-ff", "wt/old-merged", "-m", "merge old")
        git(p_isabi, "push", "-q", "origin", "main")

        git(p_isabi, "checkout", "-q", "-b", "wt/old-unmerged", base_i)
        timed_commit(p_isabi, "unm.txt", "unmerged\n", old_date)
        git(p_isabi, "push", "-q", "origin", "wt/old-unmerged")

        git(p_isabi, "checkout", "-q", "-b", "wt/old-waiting", base_i)
        wait_sha = timed_commit(p_isabi, "w.txt", "waiting\n", old_date)
        git(p_isabi, "push", "-q", "origin", "wt/old-waiting")

        # isabi-app branches: (a) old patch-equivalent, (b) old batch-shipped receipt, (c) recent merged
        git(p_app, "checkout", "-q", "-b", "wt/old-cherry", base_a)
        timed_commit(p_app, "cp.txt", "cherry\n", old_date)
        git(p_app, "push", "-q", "origin", "wt/old-cherry")
        git(p_app, "checkout", "-q", "main")
        timed_commit(p_app, "cp.txt", "cherry\n", recent_date)
        git(p_app, "push", "-q", "origin", "main")

        git(p_app, "checkout", "-q", "-b", "wt/old-shipped", base_a)
        ship_sha = timed_commit(p_app, "sh.txt", "shipped\n", old_date)
        git(p_app, "push", "-q", "origin", "wt/old-shipped")

        git(p_app, "checkout", "-q", "-b", "wt/recent-merged", base_a)
        timed_commit(p_app, "rec.txt", "recent\n", recent_date)
        git(p_app, "push", "-q", "origin", "wt/recent-merged")
        git(p_app, "checkout", "-q", "main")
        git(p_app, "merge", "-q", "--no-ff", "wt/recent-merged", "-m", "merge recent")
        git(p_app, "push", "-q", "origin", "main")

        # Put queue entries on p_isabi origin: one waiting (protects wt/old-waiting) and one shipped (allows wt/old-shipped)
        import json as _json  # noqa: PLC0415
        for qname, qobj in (
            ("20261101T120000Z-wait1111", {"id": "20261101T120000Z-wait1111", "state": "waiting",
                                           "site": {"branch": "wt/old-waiting", "sha": wait_sha}}),
            ("20261101T120000Z-ship2222", {"id": "20261101T120000Z-ship2222", "state": "shipped",
                                           "app": {"branch": "wt/old-shipped", "sha": ship_sha}}),
        ):
            qb = subprocess.run(["git", "hash-object", "-w", "--stdin"], cwd=str(p_isabi),
                                input=_json.dumps(qobj).encode("utf-8"), capture_output=True, check=True).stdout.decode().strip()
            qt = subprocess.run(["git", "mktree"], cwd=str(p_isabi),
                                input=f"100644 blob {qb}\tENTRY.json\n".encode("utf-8"), capture_output=True, check=True).stdout.decode().strip()
            qc = git(p_isabi, "commit-tree", qt, "-m", qname)
            git(p_isabi, "push", "-q", "origin", f"{qc}:refs/release-queue/{qname}")
        git(p_isabi, "checkout", "-q", "main")
        git(p_app, "checkout", "-q", "main")

        rep_dry = RL.prune_stale_wt(p_isabi, days=7, dry=True)
        dry_isabi = [x["branch"] for x in rep_dry["repos"][0]["would_delete"]]
        dry_app = [x["branch"] for x in rep_dry["repos"][1]["would_delete"]]
        check(dry_isabi == ["wt/old-merged"] and set(dry_app) == {"wt/old-cherry", "wt/old-shipped"}
              and "wt/old-unmerged" in rep_dry["repos"][0]["kept_unmerged"]
              and "wt/old-waiting" in rep_dry["repos"][0]["kept_protected"]
              and "wt/recent-merged" in rep_dry["repos"][1]["kept_recent"],
              "prune --dry identifies only >=7d merged/patch-equiv/shipped branches and protects unmerged/queued/recent")
        # Confirm --dry made zero remote deletions
        rem_before = git(p_isabi, "ls-remote", "--heads", "origin", "wt/*")
        check("wt/old-merged" in rem_before, "prune --dry makes zero remote deletions")

        rep_run = RL.prune_stale_wt(p_isabi, days=7, dry=False)
        del_isabi = [x["branch"] for x in rep_run["repos"][0]["deleted"]]
        del_app = [x["branch"] for x in rep_run["repos"][1]["deleted"]]
        rem_isabi = git(p_isabi, "ls-remote", "--heads", "origin", "wt/*")
        rem_app = git(p_app, "ls-remote", "--heads", "origin", "wt/*")
        check(del_isabi == ["wt/old-merged"] and set(del_app) == {"wt/old-cherry", "wt/old-shipped"}
              and "wt/old-merged" not in rem_isabi
              and "wt/old-unmerged" in rem_isabi
              and "wt/old-waiting" in rem_isabi
              and "wt/old-cherry" not in rem_app
              and "wt/old-shipped" not in rem_app
              and "wt/recent-merged" in rem_app,
              "prune --days 7 deletes old merged/cherry/shipped branches across both repos and leaves unmerged/queued/recent")
        rep_zero = RL.prune_stale_wt(p_isabi, days=0, dry=False)
        del_zero_app = [x["branch"] for x in rep_zero["repos"][1]["deleted"]]
        rem_app_zero = git(p_app, "ls-remote", "--heads", "origin", "wt/*")
        rem_isabi_zero = git(p_isabi, "ls-remote", "--heads", "origin", "wt/*")
        check(
            del_zero_app == ["wt/recent-merged"]
            and "wt/recent-merged" not in rem_app_zero
            and "wt/old-unmerged" in rem_isabi_zero
            and "wt/old-waiting" in rem_isabi_zero,
            "prune --days 0 deletes <24h merged wt/recent-merged while protecting unmerged and queued branches",
        )
        check(
            exits(RL.main, ["prune", "--days", "0", "--include-abandoned"]) == 2,
            "CLI: prune --days 0 --include-abandoned exits 2",
        )
        check(
            "at least 1" in raises_lock(RL.prune_stale_wt, p_isabi, days=0, include_abandoned=True)
            and ">= 0" in raises_lock(RL.prune_stale_wt, p_isabi, days=-1),
            "API: prune_stale_wt enforces days>=0 and days>=1 for include_abandoned",
        )
        os.environ.pop(NOW, None)
    finally:
        for k in ("ISABI_RELEASE_LOCK", NOW):
            os.environ.pop(k, None)
        shutil.rmtree(tmp, ignore_errors=True)

    # 17. Stalled wt/* rescue radar (`stalled_wt_branches` / `stalled --hours 24 --json`) across isabi + isabi-app
    tmp2 = pathlib.Path(tempfile.mkdtemp(prefix="isabi-stalled-wt-"))
    try:
        def timed_commit_on(repo: pathlib.Path, fname: str, text: str, when: str, msg: str = "") -> str:
            target = repo / fname
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(text, encoding="utf-8")
            git(repo, "add", fname)
            env = dict(os.environ, GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@t", GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@t",
                       GIT_AUTHOR_DATE=when, GIT_COMMITTER_DATE=when)
            subprocess.run(["git", "commit", "-q", "-m", msg or fname], cwd=str(repo), input="", capture_output=True, text=True, check=True, env=env)
            return git(repo, "rev-parse", "HEAD")

        orig_i = tmp2 / "origin-isabi.git"
        orig_a = tmp2 / "origin-app.git"
        git(tmp2, "init", "-q", "--bare", "-b", "main", str(orig_i))
        git(tmp2, "init", "-q", "--bare", "-b", "main", str(orig_a))
        s_i, s_a = tmp2 / "seed-i", tmp2 / "seed-a"
        git(tmp2, "clone", "-q", str(orig_i), str(s_i))
        git(tmp2, "clone", "-q", str(orig_a), str(s_a))
        base_is = timed_commit_on(s_i, "base.txt", "base\n", "2026-11-10T10:00:00Z")
        git(s_i, "push", "-q", "origin", "HEAD:main")
        base_as = timed_commit_on(s_a, "js/app.js", "const a=1;\n", "2026-11-10T10:00:00Z")
        git(s_a, "push", "-q", "origin", "HEAD:main")

        p_is = tmp2 / "pair" / "isabi"
        p_ap = tmp2 / "pair" / "isabi-app"
        git(tmp2, "clone", "-q", str(orig_i), str(p_is))
        git(tmp2, "clone", "-q", str(orig_a), str(p_ap))

        os.environ[NOW] = "2026-11-20T12:00:00Z"
        old_36h = "2026-11-19T00:00:00Z"
        recent_2h = "2026-11-20T10:00:00Z"

        # isabi branches: (a) true stalled >24h, (b) fresh 2h, (c) old batch-shipped commit on main (must NOT false-positive!),
        # (d) old waiting queue with fresh <=180m heartbeat, (e) old waiting queue with stale >180m heartbeat, (f) old active lock branch
        git(p_is, "checkout", "-q", "-b", "wt/stalled-real", base_is)
        timed_commit_on(p_is, "feat.txt", "real work\n", old_36h, "Add real site fix")
        git(p_is, "push", "-q", "origin", "wt/stalled-real")

        git(p_is, "checkout", "-q", "-b", "wt/recent-wip", base_is)
        timed_commit_on(p_is, "wip.txt", "wip\n", recent_2h, "Active session wip")
        git(p_is, "push", "-q", "origin", "wt/recent-wip")

        git(p_is, "checkout", "-q", "-b", "wt/batch-landed", base_is)
        batch_sha = timed_commit_on(p_is, "batch.txt", "batch\n", old_36h, "Shipped via batch")
        git(p_is, "push", "-q", "origin", "wt/batch-landed")
        git(p_is, "checkout", "-q", "main")
        timed_commit_on(p_is, "batch.txt", "batch-v2\n", recent_2h, f"batch: some fix (session; wt/batch-landed {batch_sha[:7]})")
        git(p_is, "push", "-q", "origin", "main")

        git(p_is, "checkout", "-q", "-b", "wt/q-fresh", base_is)
        q_fresh_sha = timed_commit_on(p_is, "qf.txt", "qf\n", old_36h)
        git(p_is, "push", "-q", "origin", "wt/q-fresh")

        git(p_is, "checkout", "-q", "-b", "wt/q-stale", base_is)
        q_stale_sha = timed_commit_on(p_is, "qs.txt", "qs\n", old_36h, "Dead session queue entry")
        git(p_is, "push", "-q", "origin", "wt/q-stale")

        git(p_is, "checkout", "-q", "-b", "wt/active-lock", base_is)
        timed_commit_on(p_is, "lk.txt", "lk\n", old_36h)
        git(p_is, "push", "-q", "origin", "wt/active-lock")

        git(p_is, "checkout", "-q", "-b", "wt/batch-active", base_is)
        bat_site_sha = timed_commit_on(p_is, "bat.txt", "bat\n", old_36h, "Batch active site branch")
        git(p_is, "push", "-q", "origin", "wt/batch-active")

        # False-positive regressions: (g) isabi app/*-only sync branch, (h) branch named in a main commit body,
        # (i) branch whose non-shell commits already landed via rebase onto main + a local shell bump commit
        git(p_is, "checkout", "-q", "-b", "wt/app-only-site", base_is)
        timed_commit_on(p_is, "app/index.html", "<html>sync</html>\n", old_36h, "Synced app only")
        git(p_is, "push", "-q", "origin", "wt/app-only-site")

        git(p_is, "checkout", "-q", "-b", "wt/body-mentioned", base_is)
        timed_commit_on(p_is, "bm.txt", "bm1\n", old_36h, "Body trail commit")
        git(p_is, "push", "-q", "origin", "wt/body-mentioned")
        git(p_is, "checkout", "-q", "main")
        timed_commit_on(p_is, "bm.txt", "bm2\n", recent_2h, "v19.6.300: landed manually\n\nCherry-picked from wt/body-mentioned.")
        git(p_is, "push", "-q", "origin", "main")

        # isabi-app branches: (a) true stalled >24h, (b) generated-only diff, (c) rebased subjects + shell bump,
        # (d) active-lock appBranch, (e) batch-active queued branch
        git(p_ap, "checkout", "-q", "-b", "wt/app-stalled", base_as)
        timed_commit_on(p_ap, "js/app.js", "const a=2;\n", old_36h, "App stalled fix")
        git(p_ap, "push", "-q", "origin", "wt/app-stalled")

        git(p_ap, "checkout", "-q", "-b", "wt/app-active-lock", base_as)
        timed_commit_on(p_ap, "js/app.js", "const al=1;\n", old_36h, "App active lock branch")
        git(p_ap, "push", "-q", "origin", "wt/app-active-lock")

        git(p_ap, "checkout", "-q", "-b", "wt/app-batch-active", base_as)
        bat_app_sha = timed_commit_on(p_ap, "js/app.js", "const ba=1;\n", old_36h, "App batch active branch")
        git(p_ap, "push", "-q", "origin", "wt/app-batch-active")

        git(p_ap, "checkout", "-q", "-b", "wt/gen-only", base_as)
        timed_commit_on(p_ap, "js/seed_manifest.js", "// stamp v1\n", old_36h, "Generated stamp only")
        git(p_ap, "push", "-q", "origin", "wt/gen-only")

        git(p_ap, "checkout", "-q", "-b", "wt/rebased-subj", base_as)
        timed_commit_on(p_ap, "rb.txt", "rb1\n", old_36h, "Add rebased feature X")
        timed_commit_on(p_ap, "sw.js", "// v19.6.314\n", old_36h, "v19.6.314: shell version (local)")
        git(p_ap, "push", "-q", "origin", "wt/rebased-subj")
        git(p_ap, "checkout", "-q", "main")
        timed_commit_on(p_ap, "rb.txt", "rb1-conflict-edited\n", recent_2h, "Add rebased feature X")
        git(p_ap, "push", "-q", "origin", "main")

        # Put queue entries (incl. stale >180m heartbeat batch entry), take real production lock on wt/active-lock + wt/app-active-lock,
        # attach batch entry via renew(extra={"batch": [...]}), then switch back to main before inspecting.
        import json as _json  # noqa: PLC0415
        for qname, qobj in (
            ("20261120T110000Z-fres", {"id": "20261120T110000Z-fres", "state": "waiting", "seenAt": "2026-11-20T11:10:00Z",
                                       "site": {"branch": "wt/q-fresh", "sha": q_fresh_sha}}),
            ("20261120T050000Z-stal", {"id": "20261120T050000Z-stal", "state": "waiting", "seenAt": "2026-11-20T05:00:00Z",
                                       "site": {"branch": "wt/q-stale", "sha": q_stale_sha}}),
            ("20261120T050000Z-batc", {"id": "20261120T050000Z-batc", "state": "waiting", "seenAt": "2026-11-20T05:00:00Z",
                                       "site": {"branch": "wt/batch-active", "sha": bat_site_sha},
                                       "app": {"branch": "wt/app-batch-active", "sha": bat_app_sha}}),
        ):
            qb = subprocess.run(["git", "hash-object", "-w", "--stdin"], cwd=str(p_is),
                                input=_json.dumps(qobj).encode("utf-8"), capture_output=True, check=True).stdout.decode().strip()
            qt = subprocess.run(["git", "mktree"], cwd=str(p_is),
                                input=f"100644 blob {qb}\tENTRY.json\n".encode("utf-8"), capture_output=True, check=True).stdout.decode().strip()
            qc = git(p_is, "commit-tree", qt, "-m", qname)
            git(p_is, "push", "-q", "origin", f"{qc}:refs/release-queue/{qname}")

        git(p_is, "checkout", "-q", "wt/active-lock")
        git(p_ap, "checkout", "-q", "wt/app-active-lock")
        RL.acquire(p_is, holder="sess-lock", version="v19.6.999", purpose="test lock", quiet=True)
        RL.renew(p_is, quiet=True, extra={"batch": ["20261120T050000Z-batc"]})
        git(p_is, "checkout", "-q", "main")
        git(p_ap, "checkout", "-q", "main")

        st_rep = RL.stalled_wt_branches(p_is, hours=24)
        st_pairs = {(it["repo"], it["branch"]): it for it in st_rep["items"]}
        check(
            set(st_pairs.keys()) == {("isabi", "wt/stalled-real"), ("isabi", "wt/q-stale"), ("isabi-app", "wt/app-stalled")}
            and st_pairs[("isabi", "wt/stalled-real")]["ageHours"] == 36.0
            and st_pairs[("isabi", "wt/stalled-real")]["ahead"] == 1
            and st_rep["stalledCount"] == 3,
            f"stalled detects unshipped >24h across isabi & isabi-app, skips batch/recent/gen-only/fresh-queue/active-lock (got {sorted(st_pairs.keys())})"
        )
    finally:
        for k in ("ISABI_RELEASE_LOCK", NOW):
            os.environ.pop(k, None)
        shutil.rmtree(tmp2, ignore_errors=True)

    # 18. acquire / require_release_lock with wait_s & poll_s (fast lock polling for short releases)
    tmp3 = pathlib.Path(tempfile.mkdtemp(prefix="isabi-lock-wait-"))
    orig_mono, orig_sleep = RL._mono, RL._sleep
    try:
        origin3 = tmp3 / "origin.git"
        git(tmp3, "init", "-q", "--bare", "-b", "main", str(origin3))
        seed3 = tmp3 / "seed"
        git(tmp3, "clone", "-q", str(origin3), str(seed3))
        commit_file(seed3, "a.txt")
        git(seed3, "push", "-q", "origin", "HEAD:main")
        A3, B3, C3 = tmp3 / "A", tmp3 / "B", tmp3 / "C"
        for d in (A3, B3, C3):
            git(tmp3, "clone", "-q", str(origin3), str(d))

        fake_now = [0.0]
        RL._mono = lambda: fake_now[0]

        def with_sleep_step(fn):
            sleeps = []

            def step(sec: float) -> None:
                sleeps.append(sec)
                fake_now[0] += max(0.0, sec)
                fn(len(sleeps), sleeps)

            RL._sleep = step
            return sleeps

        # 18a. Polls every poll_s (12s default) while A3 holds lock, acquires as soon as A3 releases on tick 3
        quiet(RL.acquire, A3, holder="session A", version="v19.6.900")
        sleeps_a = with_sleep_step(lambda n, _: quiet(RL.release, A3) if n == 3 else None)
        got_wait = quiet(RL.acquire, B3, holder="data top-up", wait_s=120, poll_s=12)
        check(
            len(sleeps_a) == 3 and sleeps_a == [12.0, 12.0, 12.0] and got_wait.get("holder") == "data top-up" and RL.held_by_me(got_wait, B3),
            "wait-poll: polls at 12s intervals and acquires immediately once holder releases",
        )
        quiet(RL.release, B3)

        # 18b. Timeout at wait_s leaves A3's lock untouched and names --wait-lock
        fake_now[0] = 0.0
        quiet(RL.acquire, A3, holder="session A", version="v19.6.900")
        with_sleep_step(lambda _n, _s: None)
        msg_to = raises_lock(RL.acquire, B3, holder="data top-up", wait_s=30, poll_s=12)
        check(
            "Still held after waiting 30s" in msg_to and "--wait-lock" in msg_to and RL.held_by_me(RL.read_remote_lock(A3)[1], A3),
            "wait-poll: timeout raises naming --wait-lock and leaves holder intact",
        )

        # 18c. Survives lost race mid-wait (C3 grabs lock right as A3 releases, then C3 releases on next tick)
        fake_now[0] = 0.0
        orig_push = RL._push_lock
        race_step = [0]

        def raced_push(new_sha: str, expected_old: str, cwd: pathlib.Path) -> bool:
            if cwd == B3 and race_step[0] == 0:
                race_step[0] = 1
                quiet(RL.acquire, C3, holder="session C")  # C3 beats B3 to the free lock
            return orig_push(new_sha, expected_old, cwd)

        quiet(RL.release, A3)
        RL._push_lock = raced_push
        sleeps_c = with_sleep_step(lambda n, _: quiet(RL.release, C3) if n == 2 else None)
        try:
            got_race = quiet(RL.acquire, B3, holder="data top-up", wait_s=120, poll_s=12)
        finally:
            RL._push_lock = orig_push
        check(
            race_step[0] == 1 and len(sleeps_c) == 2 and got_race.get("holder") == "data top-up" and RL.held_by_me(got_race, B3),
            "wait-poll: survives lost acquire race mid-wait and acquires when C3 releases",
        )
        quiet(RL.release, B3)

        # 18d. Fails closed immediately when push fails with remote lock unchanged (no spinning on auth failure)
        fake_now[0] = 0.0
        sleeps_d = with_sleep_step(lambda _n, _s: None)
        RL._push_lock = lambda *_a, **_k: False
        try:
            msg_fail = raises_lock(RL.acquire, B3, holder="data top-up", wait_s=120, poll_s=12)
        finally:
            RL._push_lock = orig_push
        check(
            "could not write" in msg_fail and len(sleeps_d) == 0,
            "wait-poll: unchanged remote on failed push fails immediately without spinning",
        )

        # 18e. Expired lock with unpushed deploys fails immediately without waiting
        fake_now[0] = 0.0
        quiet(RL.acquire, A3, holder="session A")
        unpushed_sha = commit_file(A3, "unpushed.txt")
        quiet(RL.claim_deploy, A3, unpushed_sha, "full deploy")
        os.environ[NOW] = "2099-01-01T00:00:00Z"
        sleeps_e = with_sleep_step(lambda _n, _s: None)
        msg_unp = raises_lock(RL.acquire, B3, holder="data top-up", wait_s=120, poll_s=12)
        os.environ.pop(NOW)
        check(
            "not on origin/main" in msg_unp and len(sleeps_e) == 0,
            "wait-poll: expired lock with unpushed deploy stops immediately without polling",
        )
        quiet(RL.release, A3, force=True)

        # 18f. Rides out transient network errors during wait_s > 0, while corrupt LOCK.json still fails immediately
        fake_now[0] = 0.0
        orig_read = RL.read_remote_lock
        net_tries = [0]

        def flaky_read(cwd: pathlib.Path = origin3):
            if cwd == B3 and net_tries[0] < 2:
                net_tries[0] += 1
                raise RL.LockError("cannot read the release lock from origin (Recv failure: Connection was reset)")
            return orig_read(cwd)

        RL.read_remote_lock = flaky_read
        sleeps_f = with_sleep_step(lambda _n, _s: None)
        try:
            got_net = quiet(RL.require_release_lock, B3, purpose="data-only release (upload)", holder="data top-up", wait_s=120, poll_s=12)
        finally:
            RL.read_remote_lock = orig_read
        check(
            net_tries[0] == 2 and len(sleeps_f) == 2 and got_net is not None and RL.held_by_me(got_net, B3),
            "wait-poll: rides out transient network error and acquires via require_release_lock",
        )
        quiet(RL.release, B3)

        blob3 = subprocess.run(["git", "hash-object", "-w", "--stdin"], cwd=str(A3), input=b"bad", capture_output=True).stdout.decode().strip()
        tree3 = subprocess.run(["git", "mktree"], cwd=str(A3), input=f"100644 blob {blob3}\tLOCK.json\n".encode(), capture_output=True).stdout.decode().strip()
        bad3 = git(A3, "commit-tree", tree3, "-m", "bad lock")
        git(A3, "push", "-q", "origin", f"{bad3}:{RL.LOCK_REF}")
        fake_now[0] = 0.0
        sleeps_g = with_sleep_step(lambda _n, _s: None)
        msg_bad = raises_lock(RL.acquire, B3, holder="data top-up", wait_s=120, poll_s=12)
        git(A3, "push", "-q", "origin", f":{RL.LOCK_REF}")
        check("cannot be read" in msg_bad and len(sleeps_g) == 0, "wait-poll: corrupt LOCK.json fails closed immediately without polling")

        # 18g. CLI validation rejects out-of-range --wait and --poll
        check(exits(RL.main, ["acquire", "--holder", "x", "--wait", "-1"]) == 2, "CLI: acquire --wait -1 exits 2")
        check(exits(RL.main, ["acquire", "--holder", "x", "--wait", "4000"]) == 2, "CLI: acquire --wait 4000 exits 2")
        check(exits(RL.main, ["acquire", "--holder", "x", "--poll", "0"]) == 2, "CLI: acquire --poll 0 exits 2")
    finally:
        RL._mono, RL._sleep = orig_mono, orig_sleep
        os.environ.pop(NOW, None)
        shutil.rmtree(tmp3, ignore_errors=True)

    # 19. Batched lease-guarded remote wt/* deletion (`delete_remote_wt_branches`) + github mirror
    tmp4 = pathlib.Path(tempfile.mkdtemp(prefix="isabi-wt-batch-del-"))
    try:
        orig4 = tmp4 / "origin.git"
        gh4 = tmp4 / "github.git"
        git(tmp4, "init", "-q", "--bare", "-b", "main", str(orig4))
        git(tmp4, "init", "-q", "--bare", "-b", "main", str(gh4))
        wk4 = tmp4 / "wk"
        git(tmp4, "clone", "-q", str(orig4), str(wk4))
        git(wk4, "remote", "add", "github", str(gh4))
        sha_m1 = commit_file(wk4, "m1.txt")
        git(wk4, "push", "-q", "origin", "HEAD:main")
        git(wk4, "push", "-q", "github", "HEAD:main")

        git(wk4, "checkout", "-q", "-b", "wt/ok", sha_m1)
        sha_ok = commit_file(wk4, "ok.txt")
        git(wk4, "push", "-q", "origin", "wt/ok")
        git(wk4, "push", "-q", "github", "wt/ok")

        git(wk4, "checkout", "-q", "-b", "wt/moved", sha_m1)
        sha_moved_old = commit_file(wk4, "mv1.txt")
        git(wk4, "push", "-q", "origin", "wt/moved")
        git(wk4, "push", "-q", "github", "wt/moved")
        sha_moved_new = commit_file(wk4, "mv2.txt")
        git(wk4, "push", "-q", "origin", "wt/moved")

        git(wk4, "checkout", "-q", "-b", "wt/gh-merged-old", sha_m1)
        sha_gh_old = commit_file(wk4, "gh1.txt")
        git(wk4, "push", "-q", "github", "wt/gh-merged-old")
        sha_gh_new = commit_file(wk4, "gh2.txt")
        git(wk4, "push", "-q", "origin", "wt/gh-merged-old")
        git(wk4, "checkout", "-q", "main")
        git(wk4, "merge", "-q", "--no-ff", "wt/gh-merged-old", "-m", "merge gh-merged-old")
        git(wk4, "push", "-q", "origin", "HEAD:main")
        git(wk4, "push", "-q", "github", "HEAD:main")
        git(wk4, "fetch", "-q", "--prune", "origin")

        res4 = quiet(
            RL.delete_remote_wt_branches,
            wk4,
            [
                ("wt/ok", sha_ok),
                ("wt/moved", sha_moved_old),
                ("wt/gone", sha_m1),
                ("wt/gh-merged-old", sha_gh_new),
                ("main", sha_m1),
                ("wt/../main", sha_m1),
                ("release/batch-1", sha_m1),
            ],
        )
        rem_orig4 = git(wk4, "ls-remote", "--heads", "origin")
        rem_gh4 = git(wk4, "ls-remote", "--heads", "github")
        check(
            set(res4["deleted"]) == {"wt/ok", "wt/gone", "wt/gh-merged-old"}
            and res4["skipped_moved"] == ["wt/moved"]
            and "refs/heads/wt/ok" not in rem_orig4
            and "refs/heads/wt/gh-merged-old" not in rem_orig4
            and "refs/heads/wt/moved" in rem_orig4
            and sha_moved_new in rem_orig4
            and "refs/heads/main" in rem_orig4
            and "refs/heads/wt/ok" not in rem_gh4
            and "refs/heads/wt/gh-merged-old" not in rem_gh4
            and "refs/heads/wt/moved" in rem_gh4
            and sha_gh_old not in rem_gh4,
            "delete_remote_wt_branches deletes matching refs on origin + github, preserves moved branches via lease, and rejects non-wt refs",
        )
    finally:
        shutil.rmtree(tmp4, ignore_errors=True)

    failed = [n for ok, n in RESULTS if not ok]
    print(f"\n{len(RESULTS) - len(failed)}/{len(RESULTS)} checks passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
