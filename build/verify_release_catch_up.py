"""Gate: a main that moved while a batch was being led (build/release_batch.py: _catch_up, lead's deploy and push steps).

Nobody but the leader pushes to a main while the release lock is held, and nothing enforced it. On 2026-12-08 two
commits of check scripts reached isabi-app main during v19.6.552: the batch deployed, its push was refused, and it was
built and checked from the start again. Now `lead` reads the main before the deploy and before each push. This gate
proves both halves of the rule, on real git:
  carried   commits on isabi-app main that change checks only (gate scripts under build/ and their JavaScript helper
            modules, none of them named by another tool) are merged into the batch, which carries on with no step run
            again; the bundle committed in isabi is not touched, so what ships is byte for byte what was checked
  stopped   anything else stops the batch, before the deploy while nothing is uploaded: any commit on isabi main, a
            file that ships, a check a tool loads, a file the batch changed too, a merge commit, a symlink, a tree with
            uncommitted changes, a main that keeps moving

Offline, like verify_release_lead.py (whose stand-ins it follows): two bare repositories in a temp folder stand in for
isabi and isabi-app, each session is a pair of clones, the leader's commands are recorded stand-ins, and the pushes
are real. Never touches the real remotes, this checkout's working tree, Cloudflare or this PC's batch log.
Run: python build/verify_release_catch_up.py      (exit 1 with every failed check named)
On Windows with THEO-Linux the whole gate runs there, after its native slice here (the plan cases, 13: real git in
Windows working trees): python build/verify_release_catch_up.py --native-slice runs that slice alone, on any PC.
"""
from __future__ import annotations

import contextlib
import io
import json
import os
import pathlib
import re
import shutil
import socket
import subprocess
import sys
import tempfile

sys.stdout.reconfigure(encoding="utf-8")
BUILD = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(BUILD))

import _wsl_fast as WF  # noqa: E402
from _wsl_fast import maybe_reexec_in_wsl  # noqa: E402  (called from _run, after the native slice)
import release_batch as RB  # noqa: E402
import release_lock as RL  # noqa: E402
import verify_release_batch as V  # noqa: E402

check, git, tick, quiet, put, text = V.check, V.git, V.tick, V.quiet, V.put, V.text
ENV_KEYS = ("ISABI_RELEASE_LOCK", "ISABI_RELEASE_BACKEND", "ISABI_RELEASE_API_URL", RB.MAX_BATCH_ENV, RB.BATCH_LOG_ENV,
            RB.LEAD_RESULT_ENV, RB.RELEASE_LOG_ENV, RB.CATCH_UP_ENV, RB.MOVED_BACK_ENV, RB.BATTERY_HOLD_ENV, V.NOW, V.LIVE,
            RL.TOOLS_CARRY_ENV, RL.TOOLS_DEPLOY_ENV, *V.IDENT)


def said(fn, *a, **k) -> tuple[object, str]:
    """(what fn returned, everything it printed)."""
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(buf):
        out = fn(*a, **k)
    return out, buf.getvalue()


def parents(repo: pathlib.Path, rev: str) -> list[str]:
    return git(repo, "log", "-1", "--format=%P", rev).split()


def shown(repo: pathlib.Path, rev_path: str) -> str | None:
    r = subprocess.run(["git", "show", rev_path], cwd=str(repo), capture_output=True)
    return r.stdout.decode("utf-8").replace("\r\n", "\n") if r.returncode == 0 else None


def outside(repo: pathlib.Path, files: dict[str, str | None], msg: str = "outside the line") -> str:
    """A commit pushed straight to main from another session (None = the file is deleted)."""
    git(repo, "fetch", "-q", "origin")
    git(repo, "checkout", "-q", "-B", "outside", "origin/main")
    for rel, body in files.items():
        if body is None:
            git(repo, "rm", "-q", "--", rel)
        else:
            put(repo / rel, body)
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", msg)
    git(repo, "push", "-q", "origin", "HEAD:main")
    return git(repo, "rev-parse", "HEAD")


def plan_cases(tmp: pathlib.Path) -> None:
    """13: _catch_up on a plain pair of clones (no line, no lock): what is carried and what never is. Real git in
    real working trees, so on Windows this is the part that must run on Windows."""
    # ------------------------------------------------------------------ 13. what is never carried (the plan, on its own)
    U = tmp / "unit"
    U.mkdir()
    git(tmp, "init", "-q", "--bare", "-b", "main", str(tmp / "u.git"))
    A, B = U / "a", U / "b"
    for c in (A, B):
        git(tmp, "clone", "-q", "-c", "core.autocrlf=false", str(tmp / "u.git"), str(c))
    for rel, body in (("js/app.js", "app\n"), ("build/verify_a.mjs", "// a\n"), ("build/_help.mjs", "// h\n"),
                      ("build/i18n_dict.json", "{}\n"), ("build/release_batch.py", "# tool\n"),
                      ("build/verify_used.py", "# a check a tool loads\n"), ("build/_used.mjs", "// a helper a tool loads\n"),
                      ("build/pack_tool.py", "import verify_used  # a tool, not a check\n"),
                      ("build/driver_tool.mjs", "import { x } from './_used.mjs';\n")):
        put(A / rel, body)
    git(A, "add", "-A")
    git(A, "commit", "-q", "-m", "seed")
    git(A, "push", "-q", "origin", "HEAD:main")

    def case(kind: str, main_files: dict[str, str | None] | None, *, batch_files: dict[str, str] | None = None,
             prep=None) -> tuple[str, str, dict, str, str]:
        """A batch (clone A, one commit of its own) and a main that then moved (clone B). Returns the verdict of
        _catch_up with the batch's HEAD before and after."""
        git(A, "fetch", "-q", "origin")
        git(A, "checkout", "-q", "-B", "batch", "origin/main")
        git(A, "clean", "-q", "-fdx")
        for rel, body in {"js/app.js": f"app {V.CLOCK[0]}\n", **(batch_files or {})}.items():
            put(A / rel, body)
        git(A, "add", "-A")
        git(A, "commit", "-q", "-m", "batch")
        tick()
        if main_files is not None:
            outside(B, main_files)
        if prep:
            prep()
        before = git(A, "rev-parse", "HEAD")
        verdict, why, info = RB._catch_up(A, kind, "batch vTEST")
        after = git(A, "rev-parse", "HEAD")
        git(A, "push", "-q", "-f", "origin", "HEAD:main")   # the next case starts from one line of history
        return verdict, why, info, before, after

    v, why, info, b, a = case("app", None)
    check(v == "level" and a == b, "13 a batch that holds main: level, nothing changes")
    v, why, info, b, a = case("app", {"build/verify_a.mjs": "// a2\n", "build/_help.mjs": "// h2\n"})
    check(v == "merged" and a != b and info["from"] == b and info["to"] == a and parents(A, a)[0] == b
          and sorted(info["paths"]) == ["build/_help.mjs", "build/verify_a.mjs"],
          "13 isabi-app: a gate script and a gate helper module are carried")
    # isabi (owner 2026-12-08): commits of release tools under build/ are carried, but never into the worktree: the
    # verdict is `ahead` with the plan the push merges from, and HEAD stays where it is.
    v, why, info, b, a = case("site", {"build/verify_a.mjs": "// a3\n"})
    check(v == "ahead" and a == b and info["paths"] == ["build/verify_a.mjs"] and info["plan"]["head"] == b
          and text(A / "build" / "verify_a.mjs") != "// a3\n",
          "13 isabi: a commit of files under build/ is carried, and the worktree is not moved (the deploy step runs the "
          "batch's own tools, never main's)")
    v, why, info, b, a = case("site", {"build/release_batch.py": "# tool 2\n", "build/new_tool.py": "# new\n"})
    check(v == "ahead" and a == b and sorted(info["paths"]) == ["build/new_tool.py", "build/release_batch.py"],
          "13 isabi: the release tools themselves are carried the same way (the batch being led never reads them)")
    v, why, info, b, a = case("site", {"build/verify_a.mjs": "// a3s\n", "js/app2.js": "ships\n"})
    check(v == "blocked" and a == b and "js/app2.js" in why and "more than release tools" in why,
          "13 isabi: a commit that also changes a file outside build/ is never carried")
    v, why, info, b, a = case("site", {"build/verify_a.mjs": "// a3m\n"}, batch_files={"build/verify_a.mjs": "// the batch's own\n"})
    check(v == "blocked" and a == b and "both changed build/verify_a.mjs" in why,
          "13 isabi: a build/ file the batch changed too is never merged by content")
    os.environ[RL.TOOLS_CARRY_ENV] = "off"
    v, why, info, b, a = case("site", {"build/verify_a.mjs": "// a3o\n"})
    os.environ.pop(RL.TOOLS_CARRY_ENV)
    check(v == "blocked" and a == b and "isabi main gained 1 commit(s) while this batch was led" in why,
          f"13 isabi: {RL.TOOLS_CARRY_ENV}=off, nothing of isabi main is carried, as before")
    # a batch with no commit of its own in isabi stands on the very commit main was built from
    git(A, "fetch", "-q", "origin")
    git(A, "checkout", "-q", "-B", "batch", "origin/main")
    b0 = git(A, "rev-parse", "HEAD")
    outside(B, {"build/verify_a.mjs": "// a3n\n"})
    v, why, info = RB._catch_up(A, "site", "batch vTEST")
    check(v == "ahead" and info.get("headOnMain") is True and git(A, "rev-parse", "HEAD") == b0,
          "13 isabi: a batch that made no commit in isabi and a main ahead by release tools: `ahead` (the deploy is told, "
          "the rule is read), and main already holds the batch's commit, so nothing is pushed")
    ok_dep, what_dep = RL.tools_only_ahead(A, "HEAD", "origin/main")
    check(ok_dep and "release tools under build/" in what_dep, "13 isabi: and the deploy's own check accepts that main")
    outside(B, {"js/ships.js": "not a tool\n"})
    v, why, info = RB._catch_up(A, "site", "batch vTEST")
    check(v == "blocked" and "js/ships.js" in why,
          "13 isabi: the same batch and a main that gained a file that ships: blocked before the deploy, never `onmain` "
          "(the batch's commit being part of main proves nothing about what main gained)")
    git(A, "merge", "-q", "--ff-only", "origin/main")
    # the merge commit the push sends, and a lead that finds its own commit on main afterwards
    git(A, "fetch", "-q", "origin")
    git(A, "checkout", "-q", "-B", "batch", "origin/main")
    put(A / "js" / "app.js", f"app {V.CLOCK[0]} site\n")
    git(A, "add", "-A")
    git(A, "commit", "-q", "-m", "batch")
    tip_s = outside(B, {"build/verify_a.mjs": "// a3p\n", "build/_help.mjs": None})
    b = git(A, "rev-parse", "HEAD")
    v, why, info = RB._catch_up(A, "site", "batch vTEST")
    sha_m, why_m = RB._catch_up_commit(A, info["plan"], "batch vTEST") if v == "ahead" else ("", why)
    check(v == "ahead" and bool(sha_m) and parents(A, sha_m) == [b, tip_s] and git(A, "rev-parse", "HEAD") == b
          and sorted(git(A, "diff", "--name-only", b, sha_m).split()) == ["build/_help.mjs", "build/verify_a.mjs"]
          and shown(A, f"{sha_m}:build/verify_a.mjs") == "// a3p\n" and shown(A, f"{sha_m}:build/_help.mjs") is None
          and shown(A, f"{sha_m}:js/app.js") == shown(A, f"{b}:js/app.js") and not RB._dirty(A),
          f"13 isabi: the merge commit is the batch first, main second, and differs from the batch in main's build/ files "
          f"alone; nothing is checked out{' [' + why_m + ']' if why_m else ''}")
    check(RB._site_tip_is_deploy_plus_tools(A, b, sha_m) and not RB._site_tip_is_deploy_plus_tools(A, sha_m, b)
          and not RB._site_tip_is_deploy_plus_tools(A, b, b) and not RB._site_tip_is_deploy_plus_tools(A, "", sha_m),
          "13 isabi: done accepts a main that is the deployed commit plus files under build/, and nothing else")
    git(A, "push", "-q", "origin", f"{sha_m}:refs/heads/main")
    v, why, info = RB._catch_up(A, "site", "batch vTEST")
    check(v == "onmain" and git(A, "rev-parse", "HEAD") == b,
          "13 isabi: a lead that looks again finds its commit on main already (pushed inside the merge): nothing to push")
    git(A, "merge", "-q", "--ff-only", "origin/main")
    put(A / "build" / "_help.mjs", "// h\n")
    git(A, "add", "-A")
    git(A, "commit", "-q", "-m", "the helper back for the cases below")
    git(A, "push", "-q", "origin", "HEAD:main")
    v, why, info, b, a = case("app", {"build/verify_a.mjs": "// a3c\n"}, batch_files={"build/new_tool.py": "import verify_a\n"})
    check(v == "blocked" and a == b and "build/verify_a.mjs is named by build/new_tool.py" in why,
          "13 isabi-app: a tool the batch itself adds that loads main's check stops it (the scan reads the batch's own tree)")
    git(A, "rm", "-q", "build/new_tool.py")
    git(A, "commit", "-q", "-m", "tool gone")
    git(A, "merge", "-q", "--no-edit", "origin/main")
    git(A, "push", "-q", "origin", "HEAD:main")
    v, why, info, b, a = case("app", {"build/verify_used.py": "# changed\n"})
    check(v == "blocked" and a == b and "build/verify_used.py is named by build/pack_tool.py, which is not a check" in why,
          "13 isabi-app: a check that a tool loads (as the deploy loads the seed packer) is not carried")
    v, why, info, b, a = case("app", {"build/_used.mjs": "// changed\n", "build/verify_a.mjs": "// a3b\n"})
    check(v == "blocked" and a == b and "build/_used.mjs is named by build/driver_tool.mjs" in why,
          "13 isabi-app: a helper module that a tool imports is not carried, nor the check pushed beside it")
    v, why, info, b, a = case("app", {"build/i18n_dict.json": '{"k": 1}\n'})
    check(v == "blocked" and a == b and "build/i18n_dict.json" in why,
          "13 isabi-app: a file under build/ that feeds what ships (the translation dictionary) is never carried")
    git(B, "fetch", "-q", "origin")
    git(B, "checkout", "-q", "-B", "outside", "origin/main")
    base_app = text(B / "js" / "app.js")
    put(B / "js" / "app.js", "changed\n")
    git(B, "commit", "-q", "-am", "product")
    put(B / "js" / "app.js", base_app)
    put(B / "build" / "verify_a.mjs", "// a4\n")
    git(B, "commit", "-q", "-am", "product back, and a check")
    git(B, "push", "-q", "origin", "HEAD:main")
    git(A, "fetch", "-q", "origin")
    git(A, "checkout", "-q", "-B", "batch", "origin/main~2")
    put(A / "js" / "mine.js", "mine\n")
    git(A, "add", "-A")
    git(A, "commit", "-q", "-m", "batch")
    b = git(A, "rev-parse", "HEAD")
    v, why, info = RB._catch_up(A, "app", "batch vTEST")
    check(v == "blocked" and git(A, "rev-parse", "HEAD") == b and "js/app.js" in why
          and git(B, "diff", "--name-only", "origin/main~2", "origin/main").split() == ["build/verify_a.mjs"],
          "13 a commit that changed a file that ships and a later one that changed it back: still not checks only")
    git(A, "merge", "-q", "--no-edit", "origin/main")
    git(A, "push", "-q", "origin", "HEAD:main")
    # a merge commit on main
    git(A, "fetch", "-q", "origin")
    git(A, "checkout", "-q", "-B", "batch", "origin/main")
    put(A / "js" / "mine2.js", "mine2\n")
    git(A, "add", "-A")
    git(A, "commit", "-q", "-m", "batch")
    git(B, "fetch", "-q", "origin")
    git(B, "checkout", "-q", "-B", "side", "origin/main")
    put(B / "build" / "verify_s.mjs", "// side\n")
    git(B, "add", "-A")
    git(B, "commit", "-q", "-m", "side")
    git(B, "checkout", "-q", "-B", "outside", "origin/main")
    put(B / "build" / "verify_t.mjs", "// t\n")
    git(B, "add", "-A")
    git(B, "commit", "-q", "-m", "t")
    git(B, "merge", "-q", "--no-ff", "--no-edit", "side")
    git(B, "push", "-q", "origin", "HEAD:main")
    b = git(A, "rev-parse", "HEAD")
    v, why, info = RB._catch_up(A, "app", "batch vTEST")
    check(v == "blocked" and git(A, "rev-parse", "HEAD") == b and "merge commit" in why,
          "13 a merge commit on main is never carried, whatever it merges")
    git(A, "merge", "-q", "--no-edit", "origin/main")
    git(A, "push", "-q", "origin", "HEAD:main")
    # a symlink named like a check
    git(B, "fetch", "-q", "origin")
    git(B, "checkout", "-q", "-B", "outside", "origin/main")
    blob = subprocess.run(["git", "hash-object", "-w", "--stdin"], cwd=str(B), input=b"../js/app.js", capture_output=True,
                          check=True).stdout.decode().strip()
    git(B, "update-index", "--add", "--cacheinfo", f"120000,{blob},build/verify_link.mjs")
    git(B, "commit", "-q", "-m", "a link")
    git(B, "push", "-q", "origin", "HEAD:main")
    git(B, "reset", "-q", "--hard", "HEAD")
    git(A, "checkout", "-q", "-B", "batch", "HEAD")
    put(A / "js" / "mine3.js", "mine3\n")
    git(A, "add", "-A")
    git(A, "commit", "-q", "-m", "batch")
    b = git(A, "rev-parse", "HEAD")
    v, why, info = RB._catch_up(A, "app", "batch vTEST")
    check(v == "blocked" and git(A, "rev-parse", "HEAD") == b and "not a plain file" in why,
          "13 a symlink named like a check is never carried")
    git(A, "merge", "-q", "--no-edit", "origin/main")
    git(A, "push", "-q", "origin", "HEAD:main")
    v, why, info, b, a = case("app", {"build/verify_a.mjs": "// a5\n"},
                              prep=lambda: put(A / "js" / "app.js", "an edit nobody committed\n"))
    check(v == "blocked" and a == b and "uncommitted changes" in why and text(A / "js" / "app.js") == "an edit nobody committed\n",
          "13 a tree that holds uncommitted changes is left exactly as it is")
    git(A, "checkout", "-q", "--", "js/app.js")
    v, why, info, b, a = case("app", {"build/verify_new.mjs": "// main's\n"},
                              prep=lambda: put(A / "build" / "verify_new.mjs", "// a file git does not know, in the way\n"))
    check(v == "blocked" and a == b and "could not be moved to the merged commit" in why
          and text(A / "build" / "verify_new.mjs") == "// a file git does not know, in the way\n",
          "13 a file git does not know that stands where main's new check goes: git refuses, nothing changes")
    (A / "build" / "verify_new.mjs").unlink()
    saved_n = RB.CATCH_UP_MAX_COMMITS
    RB.CATCH_UP_MAX_COMMITS = 0
    v, why, info, b, a = case("app", {"build/verify_a.mjs": "// a6\n"})
    RB.CATCH_UP_MAX_COMMITS = saved_n
    check(v == "blocked" and a == b and "more than 0" in why, "13 more commits than the limit: a person looks")
    check(all(not RB._catch_up_carried(k, p) for k, p in (
        ("app", "js/verify_x.js"), ("app", "build/../js/verify_x.mjs"), ("app", "build/verify_x.json"), ("app", "build\\verify_x.py"),
        ("app", "build/topup_from_sharepoint.py"), ("app", "build/private_namebook.json"), ("app", "sw.js"),
        ("app", "build/pack_seed_parts.py"), ("app", "build/_helper.py"), ("app", ""), ("app", " build/verify_x.py"),
        ("site", "app/js/verify_x.js"), ("site", "functions/verify_x.js"), ("site", "build/sync_app.py"),
        ("site", "build/deploy_cloudflare.py"), ("site", "build/stage_pages_bundle.py"), ("site", "build/_browser_lanes.py"),
        ("site", ".github/workflows/deploy.yml"), ("site", "migrations/0001_schema.sql"),
        ("site", "build/verify_live_parity.mjs"), ("site", "build/verify_release_lead.py"), ("site", "build/check_x.py")))
          and all(RB._catch_up_carried(k, p) for k, p in (
              ("app", "build/verify_x.mjs"), ("app", "build/audit_i18n.py"), ("app", "build/_browser_slot.mjs"),
              ("app", "build/sub/check_x.py"))),
          "13 carried by name: isabi-app's gate scripts and their JavaScript helpers; never: a file of isabi, anything "
          "that is synced, staged or served, a Python helper, a generator, or a file outside build/")
    import re as _re  # noqa: PLC0415
    after_commit = ("deploy_cloudflare.py", "seed_parts_r2.py", "stage_pages_bundle.py", "release_lock.py", "export_d1_seed.py",
                    "row_store_read.py", "shell_versions.py", "verify_live_parity.mjs", "_http_probe.mjs")
    foreign: list[str] = []
    for fname in after_commit:
        src_f = BUILD / fname
        if not src_f.is_file():   # renamed or gone: the list above must follow, a tool not read is not a tool checked
            foreign.append(f"{fname}: missing")
            continue
        # A check by its prefix, or a helper module (_*.mjs); functions/_middleware.js and _worker.js are neither.
        for m in _re.finditer(r"\b(?:(?:verify|audit|check)_[A-Za-z0-9_]+\.(?:mjs|cjs|js|py)|_[A-Za-z0-9_]+\.(?:mjs|cjs))\b",
                              src_f.read_text(encoding="utf-8", errors="replace")):
            if not (BUILD / m.group(0)).is_file():
                foreign.append(f"{fname}: {m.group(0)}")
    check(not foreign and "pack_seed_parts.py" in (BUILD / "seed_parts_r2.py").read_text(encoding="utf-8")
          and not RB._catch_up_carried("app", "build/pack_seed_parts.py"),
          "13 the tools that run after the commit step name no check or helper but isabi's own, and the one isabi-app "
          f"file they run (build/pack_seed_parts.py) is not carried{' [' + '; '.join(foreign[:4]) + ']' if foreign else ''}")
    deploy_src = (BUILD / "deploy_cloudflare.py").read_text(encoding="utf-8")
    check("verify_live_parity.mjs" in deploy_src and not RB._catch_up_carried("site", "build/verify_live_parity.mjs"),
          "13 the deploy command runs isabi's build/verify_live_parity.mjs to judge a deploy: that is why nothing of "
          "isabi main is ever merged into the leader's worktree")
    stage_src = (BUILD / "stage_pages_bundle.py").read_text(encoding="utf-8")
    check('dest_dir / "build"' in stage_src and "_rl.deploy_carries_tools(git_env)" in deploy_src
          and "tools_only_ahead(cwd, sha" in (BUILD / "release_lock.py").read_text(encoding="utf-8"),
          "13 nothing under build/ is staged into the bundle (stage_pages_bundle.py refuses one that holds it), and both "
          "of the deploy's own checks read the tools-only rule")

    # ------------------------------------------------------------------ 18 (here too). the tools lane's own tree
    # What ship pushes for a change of release tools only is built in a throwaway worktree: the branch as it is when
    # it stands on main, its commits replayed onto main otherwise. Real git in a real working tree, like the rest.
    lane_wt = U / "lane-wt"
    # This checkout's own habits must not reshape what is replayed. rebase.autoSquash squashes fixup! commits in a plain
    # rebase on git 2.26 to 2.43 (THEO-Linux has 2.43); from 2.44 it is read by interactive rebases only, where this
    # check still holds but proves less. rebase.updateRefs moves other branches in a plain rebase on every git since 2.38.
    git(A, "config", "rebase.autoSquash", "true")
    git(A, "config", "rebase.updateRefs", "true")
    git(A, "fetch", "-q", "origin")
    git(A, "checkout", "-q", "-B", "lane", "origin/main")
    git(A, "clean", "-q", "-fdx")
    put(A / "build" / "lane_tool.py", "a = 1\n")
    git(A, "add", "-A")
    git(A, "commit", "-q", "-m", "lane tool")
    put(A / "build" / "lane_tool.py", "a = 2\n")
    git(A, "commit", "-q", "-am", "fixup! lane tool")
    git(A, "branch", "-f", "lane-mid", "HEAD~1")     # another branch on a commit that is replayed: it must stay there
    tip_l, mid_l = git(A, "rev-parse", "HEAD"), git(A, "rev-parse", "HEAD~1")
    main_l0 = git(A, "rev-parse", "origin/main")
    got_l, why_l = RB._tools_lane_tree(A, lane_wt, main_l0, tip_l)
    check(got_l == tip_l and not why_l and text(lane_wt / "build" / "lane_tool.py") == "a = 2\n",
          "18 the tools lane: a branch that stands on main is taken as it is (the commits the session tested)")
    main_l1 = outside(B, {"build/verify_a.mjs": "// main moved on\n"})
    git(A, "fetch", "-q", "origin")
    got_l, why_l = RB._tools_lane_tree(A, lane_wt, main_l1, tip_l)
    plan_l, why_pl = RB._tools_lane_plan(lane_wt, "site", main_l1, got_l) if got_l else (None, why_l)
    check(bool(got_l) and got_l != tip_l and not why_l and git(A, "rev-list", "--count", f"{main_l1}..{got_l}") == "2"
          and parents(A, f"{got_l}~1") == [main_l1] and git(A, "log", "-1", "--format=%s", got_l) == "fixup! lane tool"
          and text(lane_wt / "build" / "lane_tool.py") == "a = 2\n" and text(lane_wt / "build" / "verify_a.mjs") == "// main moved on\n"
          and git(A, "rev-parse", "lane") == tip_l and git(A, "rev-parse", "lane-mid") == mid_l,
          "18 the tools lane: a branch behind main is replayed onto it, commit for commit (a fixup! commit is not "
          "squashed, no branch is moved along), and the session's own branch stays where it was")
    check(plan_l is not None and [c["path"] for c in plan_l["changes"]] == ["build/lane_tool.py"] and plan_l["base"] == main_l1,
          f"18 the tools lane: the rule is read on the replayed commits, which stand on main{' [' + why_pl + ']' if why_pl else ''}")
    main_l2 = outside(B, {"build/lane_tool.py": "a = 'main wrote this file too'\n"})
    git(A, "fetch", "-q", "origin")
    got_c, why_c = RB._tools_lane_tree(A, lane_wt, main_l2, tip_l)
    left_c = subprocess.run(["git", "status", "--porcelain"], cwd=str(lane_wt), capture_output=True, text=True).stdout.strip()
    check(got_c == "" and bool(why_c) and not left_c and git(A, "rev-parse", "lane") == tip_l
          and not (pathlib.Path(git(lane_wt, "rev-parse", "--absolute-git-dir")) / "rebase-merge").exists(),
          "18 the tools lane: a change that does not replay onto main is a clash; the half-done replay is undone and "
          "nothing is left behind")
    got_m, why_m = RB._tools_lane_tree(A, lane_wt, main_l2, "")
    check(got_m == main_l2 and not why_m and text(lane_wt / "build" / "lane_tool.py") == "a = 'main wrote this file too'\n",
          "18 the tools lane: the same worktree is used again for the next round (here main alone, for the other repo's part)")
    check(RB._tools_lane_named(A, "site", main_l1, tip_l) == "" and "js/app.js" in RB._tools_lane_named(A, "site", f"{main_l0}~1", main_l0)
          and RB._tools_lane_named(A, "app", main_l1, tip_l).startswith("it changes build/lane_tool.py"),
          "18 the tools lane: by name, isabi takes any file under build/, isabi-app checks only, and a file that ships "
          "is never screened in")
    stray = A / "stray-lane-wt"   # left behind by a worktree removal cut off half way: a plain folder inside a checkout
    put(stray / "left.txt", "left\n")
    head_a, branch_a = git(A, "rev-parse", "HEAD"), git(A, "rev-parse", "--abbrev-ref", "HEAD")
    try:
        RB._tools_lane_tree(A, stray, main_l2, "")
        refused_stray = ""
    except RB.BatchError as exc:
        refused_stray = str(exc)
    check("is not a git worktree" in refused_stray and git(A, "rev-parse", "HEAD") == head_a
          and git(A, "rev-parse", "--abbrev-ref", "HEAD") == branch_a and text(stray / "left.txt") == "left\n",
          "18 the tools lane: a leftover folder that is no worktree is refused; git never runs in the checkout around it "
          "(no checkout, no rebase there)")
    shutil.rmtree(stray)
    git(A, "worktree", "remove", "--force", str(lane_wt))
    for key_l in ("rebase.autoSquash", "rebase.updateRefs"):
        git(A, "config", "--unset", key_l)


def main(native_slice: bool = False) -> int:  # noqa: PLR0915
    tmp = pathlib.Path(tempfile.mkdtemp(prefix="isabi-release-catch-up-"))
    saved = {k: os.environ.get(k) for k in ENV_KEYS}
    for k in ("ISABI_RELEASE_LOCK", "ISABI_RELEASE_BACKEND", "ISABI_RELEASE_API_URL", RB.MAX_BATCH_ENV, RB.LEAD_RESULT_ENV,
              RB.CATCH_UP_ENV, RB.MOVED_BACK_ENV, RL.TOOLS_CARRY_ENV, RL.TOOLS_DEPLOY_ENV):
        os.environ.pop(k, None)
    os.environ.update(V.IDENT)
    os.environ[V.LIVE] = "19.6.100"
    os.environ[RB.RELEASE_LOG_ENV] = "off"
    batch_log = tmp / "batches.log"
    os.environ[RB.BATCH_LOG_ENV] = str(batch_log)
    real_exec, real_sleep, real_mono, real_fetch = RB._lead_exec, RB._sleep, RB._mono, RB._fetch_main
    real_spawn = RB._spawn_lead
    tick()
    try:
        plan_cases(tmp)
        if native_slice:
            return _summary(" native slice")
        for name in ("isabi.git", "isabi-app.git"):
            git(tmp, "init", "-q", "--bare", "-b", "main", str(tmp / name))
        seed = V.session(tmp, "seed")
        seed_app = seed.parent / "isabi-app"
        for rel, body in (("sw.js", V.SW), ("index.html", V.INDEX), ("manifest.json", V.MANIFEST), ("js/app.js", V.APP_JS),
                          ("build/verify_a.mjs", "// gate a\n"), ("build/verify_b.mjs", "// gate b\n"),
                          ("build/_slot.mjs", "// helper\n"), ("build/i18n_dict.json", "{}\n")):
            put(seed_app / rel, body)
        for rel, body in (("app/sw.js", V.SW), ("functions/_lib/deployed_shell.js", "export const DEPLOYED_SHELL_VER = '19.6.100';\n"),
                          ("functions/api.js", V.API_JS), ("build/verify_y.py", "# gate y\n"), ("build/_lanes.py", "# lanes\n"),
                          ("build/release_lock.py", "# the push guard knows an isabi checkout by this file\n")):
            put(seed / rel, body)
        for repo in (seed_app, seed):
            git(repo, "add", "-A")
            git(repo, "commit", "-q", "-m", "seed")
            git(repo, "push", "-q", "origin", "HEAD:main")
        S = V.session(tmp, "S1")
        S_app = S.parent / "isabi-app"
        P = V.session(tmp, "P")           # the session that pushes to a main while the lock is held
        P_app = P.parent / "isabi-app"
        (tmp / "driver").mkdir()
        D, D_app = tmp / "driver" / "isabi", tmp / "driver" / "isabi-app"
        git(tmp, "clone", "-q", "-c", "core.autocrlf=false", str(tmp / "isabi.git"), str(D))
        git(tmp, "clone", "-q", "-c", "core.autocrlf=false", str(tmp / "isabi-app.git"), str(D_app))

        def join(name: str, files: dict[str, str] | None = None) -> dict:
            V.feature(S_app, f"wt/{name}", {f"js/{name}.js": f"{name}\n", **(files or {})})
            tick()
            return quiet(RB.join, S, holder="session 1", summary=f"{name} change", app_branch=f"wt/{name}")

        calls: list[str] = []
        deploy_envs: list[str] = []       # what each deploy command was told about release tools on isabi main
        fail: dict[str, int] = {}
        hooks: dict[str, object] = {}     # "before:<key>" / "after:<key>": a turn of events while that step runs

        def fake_exec(unit: dict, log: pathlib.Path, env: dict, cwd: pathlib.Path) -> int:
            key = unit["key"]
            calls.append(key)
            log.write_text(f"$ {' '.join(unit['argv'])}\nlast line of {key}\n", encoding="utf-8")
            before = hooks.pop(f"before:{key}", None)
            if callable(before):
                before()
            for k in list(fail):
                if k in key and fail[k] > 0:
                    fail[k] -= 1
                    return 1
            app = cwd.parent / "isabi-app"
            rc = 0
            if key == "sync":
                ver = RB.shell_ver_of((app / "sw.js").read_bytes())
                (cwd / "app").mkdir(exist_ok=True)
                (cwd / "app" / "sw.js").write_bytes(text(app / "sw.js").encode("utf-8"))
                put(cwd / "functions" / "_lib" / "deployed_shell.js", f"export const DEPLOYED_SHELL_VER = '{ver}';\n")
            elif key == "deploy":
                # The deploy command is a process of its own: what lead says to it, it says in that process's
                # environment (the leader's word that isabi main may be ahead by release tools only).
                deploy_envs.append(str(env.get(RL.TOOLS_DEPLOY_ENV) or ""))
                if env.get(RL.TOOLS_DEPLOY_ENV):
                    os.environ[RL.TOOLS_DEPLOY_ENV] = str(env[RL.TOOLS_DEPLOY_ENV])
                try:   # the real deploy command exits 2 when the commit does not hold main; nothing goes live
                    quiet(RL.claim_deploy, cwd, git(cwd, "rev-parse", "HEAD"), "pages-only deploy")
                    os.environ[V.LIVE] = RB.shell_ver_of((cwd / "app" / "sw.js").read_bytes())
                except RL.LockError as exc:
                    log.write_text(f"ERROR: {exc}\n", encoding="utf-8")
                    rc = 2
                finally:
                    os.environ.pop(RL.TOOLS_DEPLOY_ENV, None)
            elif key.startswith("push:"):
                rc = real_exec(unit, log, env, cwd)
            after = hooks.pop(f"after:{key}", None)
            if callable(after):
                after()
            return rc

        RB._lead_exec, RB._sleep, RB._mono = fake_exec, (lambda _s: tick(20)), (lambda: float(V.CLOCK[0]))
        FULL = ["main:desktop", "main:mobile", "main:boot", "sync", "deploy", "push:app", "push:site"]

        def lead(**kw) -> tuple[str, str, str, list[str]]:
            n0 = len(calls)
            tick()
            (state, msg), out = said(RB.lead, D, **kw)
            return state, msg, out, calls[n0:]

        def log_recs() -> list[dict]:
            return [json.loads(ln) for ln in batch_log.read_text(encoding="utf-8").splitlines() if ln.strip()] if batch_log.exists() else []

        def mains() -> tuple[str, str]:
            for repo in (seed, seed_app):
                git(repo, "fetch", "-q", "origin")
            return git(seed_app, "rev-parse", "origin/main"), git(seed, "rev-parse", "origin/main")

        def lock_free() -> bool:
            return RL.read_remote_lock(S) == ("", {})

        # ------------------------------------------------------------------ 1. nothing moved: nothing changes
        e1 = join("c1")
        state, msg, out, ks = lead(holder="driver")
        check(state == "SHIPPED" and ks == FULL and "merged into the batch" not in out and "caughtUp" not in log_recs()[-1]
              and V.entry(S, e1["id"]).get("state") == "shipped" and lock_free(),
              "1 a main that did not move: the batch ships as before, every step once, and nothing is merged or noted")

        # ------------------------------------------------------------------ 2. isabi-app: checks pushed before the deploy
        e2 = join("c2")
        pushed: list[str] = []
        hooks["before:sync"] = lambda: (pushed.append(outside(P_app, {"build/verify_a.mjs": "// gate a, new\n"}, "check a")),
                                        pushed.append(outside(P_app, {"build/_slot.mjs": "// helper, new\n",
                                                                      "build/sub/check_new.py": "# new check\n"}, "helper")))
        state, msg, out, ks = lead(holder="driver")
        app_tip, site_tip = mains()
        check(state == "SHIPPED" and ks == FULL,
              "2 two commits of checks reach isabi-app main while the batch is led: it ships, and no step runs twice")
        check("isabi-app main gained 2 commits of checks" in out and "merged into the batch" in out and "no check runs again" in out,
              "2 lead says what main gained and that the batch carried on without running a check again")
        par = parents(seed_app, app_tip)
        check(len(par) == 2 and par[1] == pushed[1] and V.is_ancestor(seed_app, pushed[0], app_tip)
              and V.is_ancestor(seed_app, e2["app"]["sha"], app_tip),
              "2 isabi-app main ends on one merge commit: the batch first, main's new commits second, the change's own "
              "commit still part of it")
        check(shown(seed_app, f"{app_tip}:build/verify_a.mjs") == "// gate a, new\n"
              and shown(seed_app, f"{app_tip}:build/_slot.mjs") == "// helper, new\n"
              and shown(seed_app, f"{app_tip}:build/sub/check_new.py") == "# new check\n"
              and shown(seed_app, f"{app_tip}:js/c2.js") == "c2\n",
              "2 main holds the pushed checks and the batch's change side by side")
        diff_names = git(seed_app, "diff", "--name-only", par[0], app_tip).split()
        check(sorted(diff_names) == ["build/_slot.mjs", "build/sub/check_new.py", "build/verify_a.mjs"],
              "2 against the batch that was checked, the merge differs in the pushed checks and in nothing else")
        rec2 = log_recs()[-1]
        cu = rec2.get("caughtUp") or []
        check(len(cu) == 1 and cu[0]["repo"] == "isabi-app" and cu[0]["before"] == "deploy" and cu[0]["to"] == app_tip
              and len(cu[0]["commits"]) == 2 and any(r.get("event") == "caught_up" for r in log_recs()),
              "2 the batch log names what was merged, into which repository and before which step")
        check(V.entry(S, e2["id"]).get("state") == "shipped" and lock_free() and os.environ[V.LIVE] == rec2["version"]
              and text(D_app / "build" / "verify_a.mjs") == "// gate a, new\n" and not RB._dirty(D_app),
              "2 the change is marked shipped, the lock is free, live serves the batch, and the leader's tree is clean")

        # ------------------------------------------------------------------ 3. isabi-app: checks pushed after the deploy
        e3 = join("c3")
        pushed.clear()
        hooks["after:deploy"] = lambda: pushed.append(outside(P_app, {"build/verify_b.mjs": None, "build/verify_c.mjs": "// gate c\n"}))
        state, msg, out, ks = lead(holder="driver")
        app_tip, site_tip = mains()
        cu = log_recs()[-1].get("caughtUp") or []
        check(state == "SHIPPED" and ks == FULL and len(cu) == 1 and cu[0]["before"] == "push:app" and cu[0]["repo"] == "isabi-app",
              "3 checks pushed to isabi-app main after the batch went live: merged before the push, one deploy, shipped")
        check(shown(seed_app, f"{app_tip}:build/verify_b.mjs") is None and shown(seed_app, f"{app_tip}:build/verify_c.mjs") == "// gate c\n"
              and shown(seed_app, f"{app_tip}:js/c3.js") == "c3\n" and not (D_app / "build" / "verify_b.mjs").exists(),
              "3 a check that main deleted is gone after the merge, one it added is there, the change is untouched")

        # ------------------------------------------------------------------ 4. isabi: a file that ships, before the deploy
        e4 = join("c4")
        live_before = os.environ[V.LIVE]
        hooks["before:sync"] = lambda: outside(P, {"functions/api.js": V.API_JS + "// another session's change\n"})
        state, msg, out, ks = lead(holder="driver")
        lock4 = RL.read_remote_lock(S)[1]
        check(state == "FAILED" and ks == FULL[:4] and "isabi main is never merged into a batch being led" in msg
              and "functions/api.js" in msg and "more than release tools" in msg
              and "its bundle is not live" in msg and "release_batch.py abort" in msg and os.environ[V.LIVE] == live_before
              and not RL.last_deploy(lock4) and RL.held_by_me(lock4, D) and "merged into the batch" not in out,
              "4 a file that ships pushed to isabi main before the deploy: never merged; the batch stops before the deploy, "
              "nothing live, and the message names the file")
        quiet(RB.abort, D)
        state, msg, out, ks = lead(holder="driver")
        _a, site_tip = mains()
        check(state == "SHIPPED" and ks == FULL and "another session's change" in (shown(seed, f"{site_tip}:functions/api.js") or "")
              and V.entry(S, e4["id"]).get("state") == "shipped" and lock_free(),
              "4 given back to the line and led again, it ships on isabi main as it is now")

        # ------------------------------------------------------------------ 4b. both mains moved before the deploy
        e4b = join("c4b")
        hooks["before:sync"] = lambda: (outside(P, {"functions/api.js": V.API_JS + "// a second change\n"}),
                                        outside(P_app, {"build/verify_a.mjs": "// gate a, 4b\n"}))
        state, msg, out, ks = lead(holder="driver")
        rec4b = json.loads((RL.git_dir(D) / RB.LEAD_FILE).read_text(encoding="utf-8"))
        check(state == "FAILED" and ks == FULL[:4] and "isabi main is never merged" in msg and "its bundle is not live" in msg
              and "merged into the batch" not in out and not rec4b.get("caughtUp")
              and (rec4b.get("heads") or {}).get("app") == git(D_app, "rev-parse", "HEAD")
              and text(D_app / "build" / "verify_a.mjs") != "// gate a, 4b\n",
              "4b isabi main and isabi-app main both moved: the batch stops on isabi first, and isabi-app is not merged "
              "into a batch that is about to be given back")
        quiet(RB.abort, D)
        state, msg, out, ks = lead(holder="driver")
        check(state == "SHIPPED" and ks == FULL and V.entry(S, e4b["id"]).get("state") == "shipped" and lock_free(),
              "4b given back and led again, it ships on both mains as they are now")

        # ------------------------------------------------------------------ 5. isabi: a file that ships, after the deploy
        e5 = join("c5")
        hooks["after:deploy"] = lambda: outside(P, {"functions/late.js": "// pushed past the lock, late\n"})
        state, msg, out, ks = lead(holder="driver")
        check(state == "FAILED" and ks == FULL[:6] and "is live and not on main: do not abort" in msg
              and "lead --from deploy" in msg and "isabi main is never merged" in msg and "merged into the batch" not in out,
              "5 a file that ships pushed to isabi main after the batch went live: never merged, the isabi push is not "
              "tried, and the message says the batch is live")
        res5 = tmp / "res5.json"
        os.environ[RB.LEAD_RESULT_ENV] = str(res5)
        state, msg, out, ks = lead(from_step="deploy")   # the deploy step, with a deploy recorded and isabi not merged yet
        os.environ.pop(RB.LEAD_RESULT_ENV, None)
        r5 = json.loads(res5.read_text(encoding="utf-8"))
        check(state == "FAILED" and ks == [] and "stopped before" in msg and "is live and not on main: do not abort" in msg
              and "lead --from deploy" in msg and "isabi main is never merged" in msg and r5.get("main_moved") is True
              and r5.get("step") == "deploy" and bool(RL.last_deploy(RL.read_remote_lock(S)[1])),
              "5 the deploy step with a deploy recorded and an isabi that moved: the deploy command (it would be refused) "
              "is not run, and the advice is to merge first")
        git(D, "merge", "-q", "--no-edit", "origin/main")   # what the message asks for, by hand
        state, msg, out, ks = lead(from_step="deploy")
        _a, site_tip = mains()
        check(state == "SHIPPED" and ks == ["deploy", "push:app", "push:site"] and site_tip == git(D, "rev-parse", "HEAD")
              and V.entry(S, e5["id"]).get("state") == "shipped" and lock_free(),
              "5 merged by hand as the message says, lead --from deploy deploys the merged commit and ships it")

        # ------------------------------------------------------------------ 6. a file that ships, before the deploy
        e6 = join("c6")
        live_before = os.environ[V.LIVE]
        hooks["before:sync"] = lambda: outside(P_app, {"js/other.js": "another session's change\n"}, "feat: pushed past the lock")
        state, msg, out, ks = lead(holder="driver")
        lock6 = RL.read_remote_lock(S)[1]
        check(state == "FAILED" and ks == ["main:desktop", "main:mobile", "main:boot", "sync"] and "deploy" not in ks,
              "6 a commit that changes a file that ships reaches isabi-app main: the batch stops before the deploy")
        check("stopped before" in msg and "change more than checks: js/other.js" in msg and "its bundle is not live" in msg
              and "release_batch.py abort" in msg and os.environ[V.LIVE] == live_before and RL.held_by_me(lock6, D)
              and not RL.last_deploy(lock6),
              "6 the message names the file and what to do; nothing went live and the lock is still the leader's")
        res_file = tmp / "res6.json"
        os.environ[RB.LEAD_RESULT_ENV] = str(res_file)
        state_again, _m, _o, ks_again = lead()
        os.environ.pop(RB.LEAD_RESULT_ENV, None)
        res6 = json.loads(res_file.read_text(encoding="utf-8"))
        check(state_again == "FAILED" and ks_again == [] and res6.get("main_moved") is True and res6.get("step") == "deploy"
              and "not started" in text(pathlib.Path(res6["log"])),
              "6 lead again stops at the same place without running anything; its result says a main moved")
        quiet(RB.abort, D)
        state, msg, out, ks = lead(holder="driver")
        app_tip, _s = mains()
        check(state == "SHIPPED" and ks == FULL and shown(seed_app, f"{app_tip}:js/other.js") == "another session's change\n"
              and shown(seed_app, f"{app_tip}:js/c6.js") == "c6\n" and V.entry(S, e6["id"]).get("state") == "shipped",
              "6 given back to the line and led again, the change ships on main as it is now, every check run on that")

        # ------------------------------------------------------------------ 7. a file that ships, after the deploy
        e7 = join("c7")
        hooks["after:deploy"] = lambda: outside(P_app, {"js/late.js": "late\n"}, "feat: pushed past the lock, late")
        state, msg, out, ks = lead(holder="driver")
        check(state == "FAILED" and ks == ["main:desktop", "main:mobile", "main:boot", "sync", "deploy"]
              and "is live and not on main: do not abort" in msg and "lead --from push" in msg and "js/late.js" in msg
              and "it goes live with the next batch" in msg,
              "7 the same after the batch went live: the push is not tried, and the message says the batch is live")
        git(D_app, "merge", "-q", "--no-edit", "origin/main")   # what the message asks for, by hand
        state, msg, out, ks = lead(from_step="push")
        check(state == "SHIPPED" and ks == ["push:app", "push:site"] and V.entry(S, e7["id"]).get("state") == "shipped" and lock_free(),
              "7 merged by hand as the message says, lead --from push ships it")

        # ------------------------------------------------------------------ 7b. a deploy that began and uploaded nothing
        e7b = join("c7b")
        live_before = os.environ[V.LIVE]
        hooks["before:deploy"] = lambda: outside(P_app, {"js/mid.js": "mid\n"}, "feat: pushed while the deploy was starting")
        fail["deploy"] = 1
        state, msg, out, ks = lead(holder="driver")
        lead_rec = json.loads((RL.git_dir(D) / RB.LEAD_FILE).read_text(encoding="utf-8"))
        check(state == "FAILED" and ks == FULL[:5] and "stopped at step deploy" in msg and lead_rec.get("deployStarted")
              and not RL.last_deploy(RL.read_remote_lock(S)[1]),
              "7b the deploy command starts and fails before its upload (nothing is recorded in the lock)")
        state, msg, out, ks = lead()
        check(state == "FAILED" and ks == [] and "stopped before" in msg and "js/mid.js" in msg and "its bundle is not live" in msg
              and os.environ[V.LIVE] == live_before,
              "7b isabi-app main gained a file that ships meanwhile: lead again stops before the deploy, not after it")
        quiet(RB.abort, D)
        state, msg, out, ks = lead(holder="driver")
        check(state == "SHIPPED" and ks == FULL and V.entry(S, e7b["id"]).get("state") == "shipped" and lock_free(),
              "7b given back and led again, it ships")

        # ------------------------------------------------------------------ 8. turned off: as before
        e8 = join("c8")
        os.environ[RB.CATCH_UP_ENV] = "off"
        hooks["before:sync"] = lambda: outside(P_app, {"build/verify_a.mjs": "// gate a, newer\n"})
        state, msg, out, ks = lead(holder="driver")
        check(state == "FAILED" and ks == FULL[:-1] and "stopped at step push" in msg and "merged into the batch" not in out,
              f"8 {RB.CATCH_UP_ENV}=off: main is not looked at, the batch deploys and its push is refused, as it used to be")
        os.environ.pop(RB.CATCH_UP_ENV)
        state, msg, out, ks = lead()
        check(state == "SHIPPED" and ks == ["push:app", "push:site"] and "merged into the batch" in out
              and V.entry(S, e8["id"]).get("state") == "shipped",
              "8 turned on again, lead again merges main's check and pushes: the deploy is not repeated for isabi-app")

        # ------------------------------------------------------------------ 9. a check the batch changed too
        e9 = join("c9", {"build/verify_a.mjs": "// gate a, the change's own\n"})
        hooks["before:sync"] = lambda: outside(P_app, {"build/verify_a.mjs": "// gate a, main's\n"})
        state, msg, out, ks = lead(holder="driver")
        check(state == "FAILED" and "deploy" not in ks and "both changed build/verify_a.mjs" in msg and "its bundle is not live" in msg,
              "9 main and the batch both changed the same check: never merged by content, the batch stops before the deploy")
        quiet(RB.abort, D)
        left9 = [e["id"] for e in RB.read_line(S) if e.get("state") == "waiting"]
        quiet(RB.leave, S, e9["id"], force=True)
        check(left9 == [e9["id"]] and lock_free(), "9 given back, the change waits in the line again and the lock is free")

        # ------------------------------------------------------------------ 10. a main that cannot be read decides nothing
        e10 = join("c10")
        offline = [False]

        def fetch_or_fail(repo: pathlib.Path) -> None:
            if offline[0]:
                raise RL.LockError("git fetch failed: Could not resolve host: example.invalid")
            real_fetch(repo)

        RB._fetch_main = fetch_or_fail
        hooks["after:sync"] = lambda: offline.__setitem__(0, True)
        hooks["before:deploy"] = lambda: offline.__setitem__(0, False)
        state, msg, out, ks = lead(holder="driver")
        RB._fetch_main = real_fetch
        check(state == "SHIPPED" and ks == FULL and out.count("is not compared with the batch before this step") == 2,
              "10 a main that cannot be read (offline) decides nothing: the step runs as it always did, and lead says so")

        # ------------------------------------------------------------------ 11. a main that keeps moving
        e11 = join("c11")
        moving = [0]

        def fetch_and_move(repo: pathlib.Path) -> None:
            if moving[0] and repo == D_app:
                moving[0] += 1
                outside(P_app, {"build/verify_m.mjs": f"// move {moving[0]}\n"})
            real_fetch(repo)

        hooks["after:sync"] = lambda: moving.__setitem__(0, 1)
        RB._fetch_main = fetch_and_move
        state, msg, out, ks = lead(holder="driver")            # deploy: one merge; push:app: a second
        moving[0] = 0
        RB._fetch_main = real_fetch
        cu11 = log_recs()[-1].get("caughtUp") or []
        check(state == "SHIPPED" and ks == FULL and [c["before"] for c in cu11] == ["deploy", "push:app"],
              "11 main moved twice, each time by a check: merged twice, shipped once")
        e11b = join("c11b")
        hooks["after:sync"] = lambda: moving.__setitem__(0, 1)
        real_catch_up = RB._catch_up
        seen_may: list[bool] = []

        def catch_up_counted(repo, kind, title, *, may_merge=True):
            seen_may.append(may_merge)
            return real_catch_up(repo, kind, title, may_merge=may_merge)

        RB._catch_up, RB._fetch_main = catch_up_counted, fetch_and_move
        saved_cap = RB.CATCH_UP_MAX_PER_BATCH
        RB.CATCH_UP_MAX_PER_BATCH = 1
        state, msg, out, ks = lead(holder="driver")
        RB.CATCH_UP_MAX_PER_BATCH, RB._catch_up, RB._fetch_main = saved_cap, real_catch_up, real_fetch
        moving[0] = 0
        check(state == "FAILED" and ks == FULL[:5] and "it keeps moving while the release lock is held" in msg
              and "is live and not on main" in msg and False in seen_may,
              "11 past the limit of merges per batch a main that moves again stops the batch, whatever moved it")
        git(D_app, "merge", "-q", "--no-edit", "origin/main")
        state, msg, out, ks = lead(from_step="push")
        check(state == "SHIPPED" and V.entry(S, e11b["id"]).get("state") == "shipped" and lock_free(),
              "11 merged by hand, that batch ships too")

        # ------------------------------------------------------------------ 12. resumed after a merge
        e12 = join("c12")
        hooks["before:sync"] = lambda: outside(P_app, {"build/verify_a.mjs": "// gate a, twelfth\n"})
        fail["deploy"] = 1
        state, msg, out, ks = lead(holder="driver")
        check(state == "FAILED" and ks == FULL[:5] and "merged into the batch" in out and "stopped at step deploy" in msg,
              "12 main's check is merged, then the deploy itself fails")
        state, msg, out, ks = lead()
        check(state == "SHIPPED" and ks == ["deploy", "push:app", "push:site"] and "every step runs again" not in out
              and len(log_recs()[-1].get("caughtUp") or []) == 1,
              "12 lead again carries on from the deploy: the merge did not make the batch look changed, no check runs again")

        # ------------------------------------------------------------------ 15. the unattended driver gives it back itself
        # After a stop before the deploy, lead's advice is "abort, then lead again". drive --auto-drop (as the host runs
        # it) does that by itself, only while nothing of the batch can be live, and MOVED_BACK_MAX batches in a row at
        # most. Each batch runs in this process (spawn_here), as in verify_release_lead.py.
        def spawn_here(cwd: pathlib.Path, *, holder: str, max_changes, retries: int) -> dict:
            out_f = tmp / "lead-result.json"
            out_f.unlink(missing_ok=True)
            os.environ[RB.LEAD_RESULT_ENV] = str(out_f)
            try:
                RB.lead(cwd, holder=holder, max_changes=max_changes, retries=retries, quiet=True)
            except RL.LockError:
                pass
            finally:
                os.environ.pop(RB.LEAD_RESULT_ENV, None)
            return json.loads(out_f.read_text(encoding="utf-8"))

        RB._spawn_lead = spawn_here
        os.environ[RB.BATTERY_HOLD_ENV] = "off"   # drive takes no batch on battery; nothing here is judged on power

        def drive() -> tuple[str, str, str, list[str], list]:
            n0, l0 = len(calls), len(log_recs())
            tick()
            (state_d, msg_d), out_d = said(RB.drive, D, holder="driver", poll_s=0, auto_drop=True, wait_s=0, batches=1)
            return state_d, msg_d, out_d, calls[n0:], [r.get("event") for r in log_recs()[l0:]]

        def held_here(deployed: bool = False) -> bool:
            lk = RL.read_remote_lock(S)[1]
            return RL.held_by_me(lk, D) and bool(RL.last_deploy(lk)) == deployed

        moved_file = RL.git_dir(D) / RB.MOVED_BACK_FILE
        check(RB.MOVED_BACK_MAX == 2 and not hasattr(RB, "MOVED_BACK_RESET_H"),
              "15 at most 2 give-backs in a row, and no clock counts them from 0 again")

        e15 = join("c15")
        live_before = os.environ[V.LIVE]
        hooks["before:sync"] = lambda: outside(P_app, {"js/pushed15.js": "pushed past the lock\n"}, "feat: pushed past the lock")
        state, msg, out, ks, ev = drive()
        app_tip, _s = mains()
        check(state == "DONE" and ks == FULL[:4] + FULL and ks.count("deploy") == 1 and ev == ["failed", "given_back", None]
              and "stopped before its deploy" in out and "js/pushed15.js" in out and "went back to the line" in out
              and f"1 of {RB.MOVED_BACK_MAX} in a row" in out,
              "15 a file that ships reaches isabi-app main before the deploy: drive gives the batch back by itself and "
              "leads the next one at once; one deploy, no step run on to no purpose, nobody waits for a person")
        check(V.entry(S, e15["id"]).get("state") == "shipped" and lock_free() and os.environ[V.LIVE] != live_before
              and shown(seed_app, f"{app_tip}:js/pushed15.js") == "pushed past the lock\n"
              and shown(seed_app, f"{app_tip}:js/c15.js") == "c15\n" and not moved_file.exists(),
              "15 the change ships on main as it is now, beside what was pushed; the lock is free and the count is cleared")

        # the limit: a main that moves under every new batch is someone pushing past the lock. Nothing is seeded: drive
        # counts its own give-backs, across one run and across the host starting it again.
        e15c = join("c15c")
        moves = [0]

        def move_under_each_batch() -> None:
            moves[0] += 1
            outside(P, {"functions/moved15c.js": f"// 15c move {moves[0]}\n"})
            if moves[0] < RB.MOVED_BACK_MAX + 1:
                hooks["before:sync"] = move_under_each_batch   # and under the next batch too

        hooks["before:sync"] = move_under_each_batch
        state, msg, out, ks, ev = drive()
        check(state == "FAILED" and moves[0] == RB.MOVED_BACK_MAX + 1 and ks == FULL[:4] * (RB.MOVED_BACK_MAX + 1)
              and ev.count("given_back") == RB.MOVED_BACK_MAX and held_here()
              and RB._local_json(D, RB.MOVED_BACK_FILE).get("count") == RB.MOVED_BACK_MAX
              and f"gave back {RB.MOVED_BACK_MAX} batches in a row already" in msg and "isabi main is never merged" in msg
              and V.entry(S, e15c["id"]).get("state") == "waiting",
              f"15 a main that moves under {RB.MOVED_BACK_MAX + 1} batches in a row: drive gives back {RB.MOVED_BACK_MAX}, "
              "counts them itself, and keeps the next for a person: the lock held, nothing live, the message says why")
        state, msg, out, ks, ev = drive()
        check(state == "FAILED" and ks == [] and "given_back" not in ev and held_here()
              and RB._local_json(D, RB.MOVED_BACK_FILE).get("count") == RB.MOVED_BACK_MAX,
              "15 the host starting drive again changes nothing: the kept batch stays kept, and no clock lets it go")
        quiet(RB.abort_by_hand, D)
        check(not moved_file.exists() and lock_free() and V.entry(S, e15c["id"]).get("state") == "waiting",
              "15 a person who runs abort gives the batch back and the count starts from 0 again")
        state, msg, out, ks, ev = drive()
        check(state == "DONE" and ks == FULL and "given_back" not in ev
              and V.entry(S, e15c["id"]).get("state") == "shipped" and lock_free() and not moved_file.exists(),
              "15 then the change ships with the next batch")
        moved_file.write_text('{"count": 1, "at": "2026-', encoding="utf-8")   # a write cut off half way
        check(RB._moved_back_count(D) == RB.MOVED_BACK_MAX, "15 a count that cannot be read counts as the limit")
        moved_file.unlink()

        # turned off: as before
        e15d = join("c15d")
        os.environ[RB.MOVED_BACK_ENV] = "off"
        hooks["before:sync"] = lambda: outside(P_app, {"js/pushed15d.js": "pushed 15d\n"}, "feat: pushed past the lock, 15d")
        state, msg, out, ks, ev = drive()
        os.environ.pop(RB.MOVED_BACK_ENV)
        check(state == "FAILED" and ks == FULL[:4] and "given_back" not in ev and held_here() and "release_batch.py abort" in msg
              and not moved_file.exists(),
              f"15 {RB.MOVED_BACK_ENV}=off: drive stops before the deploy with the lock held, as it used to")
        # Here every guard is open (stopped before the deploy, nothing deployed or started, the lock held here): each
        # one closed alone must be enough to give nothing back and count nothing.
        res_d = {"state": "FAILED", "main_moved": True, "key": "deploy", "moved": "test"}
        batch_d, st_d = RB._local_json(D, RB.BATCH_FILE), RB._local_json(D, RB.LEAD_FILE)
        guards: list[str] = []

        def closed(name: str, res: dict, batch: dict | None = None, st: dict | None = None) -> None:
            RB._write_local_json(D, RB.BATCH_FILE, batch or batch_d)
            RB._write_local_json(D, RB.LEAD_FILE, st or st_d)
            try:
                got = RB._give_back_moved(D, res, say=lambda _t: None)
            finally:
                RB._write_local_json(D, RB.BATCH_FILE, batch_d)
                RB._write_local_json(D, RB.LEAD_FILE, st_d)
            if got != (False, "") or moved_file.exists() or not held_here() or not RB._local_json(D, RB.BATCH_FILE):
                guards.append(f"{name}: {got}")

        closed("not main_moved", {**res_d, "main_moved": False})
        closed("stopped before a push", {**res_d, "key": "push:app"})
        for k in ("deploy", "push:app", "push:site", "done"):
            closed(f"{k} done", res_d, st={**st_d, "done": [*st_d.get("done", []), k]})
        closed("another lock in the lead record", res_d, st={**st_d, "lockId": "x" * 16})
        closed("the lock is another batch's", res_d, batch={**batch_d, "lockId": "y" * 16}, st={**st_d, "lockId": "y" * 16})
        other_lead = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(120)"])   # a live process of our own
        try:
            RB._write_local_json(D, RB.LEAD_PID_FILE, {"pid": other_lead.pid, "host": socket.gethostname(), "at": "now"})
            closed("a lead runs in this worktree", res_d)
        finally:
            other_lead.kill()
            other_lead.wait()
            (RL.git_dir(D) / RB.LEAD_PID_FILE).unlink(missing_ok=True)
        check(not guards and held_here() and RB._local_json(D, RB.BATCH_FILE) == batch_d,
              f"15 each guard alone gives nothing back and counts nothing{' [' + '; '.join(guards) + ']' if guards else ''}")
        state, msg, out, ks, ev = drive()
        check(state == "DONE" and ks == FULL and "given_back" in ev and V.entry(S, e15d["id"]).get("state") == "shipped",
              "15 turned on again, the next drive gives that batch back and the change ships")

        # a deploy command that was started may have uploaded before it failed: never given back unattended
        e15e = join("c15e")
        hooks["before:deploy"] = lambda: outside(P_app, {"js/mid15.js": "mid 15\n"}, "feat: pushed while the deploy was starting")
        fail["deploy"] = 1
        state, msg, out, ks, ev = drive()
        check(state == "FAILED" and ks == FULL[:5] and "given_back" not in ev and held_here()
              and bool(RB._local_json(D, RB.LEAD_FILE).get("deployStarted")) and "stopped before" in msg
              and "gives back no batch whose deploy command was started" in msg,
              "15 a deploy that started and failed, then a moved main: drive gives nothing back (it may have uploaded) "
              "and says why, the lock held")
        quiet(RB.abort, D)
        state, msg, out, ks = lead(holder="driver")
        check(state == "SHIPPED" and V.entry(S, e15e["id"]).get("state") == "shipped", "15 given back by hand, it ships")

        # ...and that stays known through a drop: lead rebuilds its record when the batch changes under the same lock
        e15g, e15h = join("c15g"), join("c15h")
        fail["deploy"] = 1
        state, msg, out, ks = lead(holder="driver")
        started_g = RB._local_json(D, RB.LEAD_FILE).get("deployStarted")
        check(state == "FAILED" and "stopped at step deploy" in msg and bool(started_g) and held_here(),
              "15 a batch of two: its deploy command starts and fails before its upload")
        quiet(RB.drop, D, e15h["id"], reason="dropped by hand after the deploy failed", reset=True)
        hooks["before:sync"] = lambda: outside(P_app, {"js/pushed15g.js": "pushed 15g\n"}, "feat: pushed past the lock, 15g")
        state, msg, out, ks, ev = drive()
        check(state == "FAILED" and "sync" in ks and "deploy" not in ks and "given_back" not in ev and held_here()
              and RB._local_json(D, RB.LEAD_FILE).get("deployStarted") == started_g
              and "gives back no batch whose deploy command was started" in msg,
              "15 a change dropped by hand, every step run again, then a moved main: the record still says the deploy "
              "was started under this lock, so drive gives nothing back")
        quiet(RL.release, D, force=True)   # ...and should that lock then be lost, the record is not cleared on its own
        state, msg, out, ks, ev = drive()
        check(state == "FAILED" and ks == [] and "deployed from here and not pushed" in msg
              and bool(RB._local_json(D, RB.BATCH_FILE)),
              "15 that batch's lock lost: drive does not clear it as never deployed (its deploy command had started)")
        quiet(RB.abort_by_hand, D)
        RB._write_local_json(D, RB.LEAD_FILE, None)
        state, msg, out, ks = lead(holder="driver")
        check(state == "SHIPPED" and V.entry(S, e15g["id"]).get("state") == "shipped", "15 given back by hand, it ships")

        # after a recorded deploy: never given back
        e15f = join("c15f")
        hooks["after:deploy"] = lambda: outside(P, {"functions/f15.js": "// 15f, a file that ships\n"})
        state, msg, out, ks, ev = drive()
        check(state == "FAILED" and ks == FULL[:6] and "given_back" not in ev and held_here(deployed=True)
              and "do not abort" in msg,
              "15 isabi main moved after the deploy: drive gives nothing back, the batch stays live and held for a person")
        st_f = RB._local_json(D, RB.LEAD_FILE)
        # Every other guard opened (no deploy among the done steps, no deploy started): only the lock's record is left.
        RB._write_local_json(D, RB.LEAD_FILE, {**{k: v for k, v in st_f.items() if k != "deployStarted"},
                                               "done": [k for k in st_f.get("done") or []
                                                        if k not in ("deploy", "push:app", "push:site")]})
        gave = RB._give_back_moved(D, {"state": "FAILED", "main_moved": True, "key": "deploy"}, say=lambda _t: None)
        check(gave == (False, "") and held_here(deployed=True) and RB._local_json(D, RB.BATCH_FILE) and not moved_file.exists(),
              "15 a deploy recorded in the lock alone is enough: nothing is given back, nothing is counted")
        RB._write_local_json(D, RB.LEAD_FILE, st_f)
        git(D, "merge", "-q", "--no-edit", "origin/main")
        state, msg, out, ks = lead(from_step="deploy")
        check(state == "SHIPPED" and V.entry(S, e15f["id"]).get("state") == "shipped" and lock_free(),
              "15 merged by hand as lead says, that batch ships")

        # ------------------------------------------------------------------ 16. isabi: release tools pushed while a batch is led
        # Owner 2026-12-08. Commits that change files under isabi's build/ and nothing else no longer stop a batch: the
        # deploy goes out from the batch's own commit (the worktree is never moved, so no step reads main's files), and
        # the push sends one merge commit: the batch as deployed plus those files.
        e16 = join("c16")
        pushed.clear()
        deploy_envs.clear()
        hooks["before:sync"] = lambda: pushed.append(outside(P, {"build/verify_y.py": "# gate y, sixteenth\n",
                                                                 "build/tool16.py": "# a new tool\n"}, "tools"))
        state, msg, out, ks = lead(holder="driver")
        app_tip, site_tip = mains()
        par = parents(seed, site_tip)
        d_head = git(D, "rev-parse", "HEAD")
        check(state == "SHIPPED" and ks == FULL and deploy_envs == ["1"],
              "16 release tools reach isabi main while the batch is led: it ships, no step runs twice, and the deploy "
              "command is told main may be ahead by release tools")
        check("isabi main gained 1 commit of release tools while this batch was led" in out
              and "deploys from its own commit" in out and "the worktree stays on the deployed commit" in out,
              "16 lead says what main gained, before the deploy and before the push")
        check(len(par) == 2 and par[0] == d_head and par[1] == pushed[0]
              and sorted(git(seed, "diff", "--name-only", par[0], site_tip).split()) == ["build/tool16.py", "build/verify_y.py"],
              "16 isabi main ends on one merge commit: the commit that was deployed first, main's tools second, and it "
              "differs from what was deployed in those build/ files alone")
        check(shown(seed, f"{site_tip}:build/verify_y.py") == "# gate y, sixteenth\n"
              and text(D / "build" / "verify_y.py") != "# gate y, sixteenth\n" and not (D / "build" / "tool16.py").exists()
              and not RB._dirty(D),
              "16 main holds the pushed tools; the leader's worktree never did (no step of the batch could read them)")
        rec16 = log_recs()[-1]
        cu = rec16.get("caughtUp") or []
        check(len(cu) == 1 and cu[0]["repo"] == "isabi" and cu[0]["before"] == "push:site" and cu[0]["to"] == site_tip
              and V.entry(S, e16["id"]).get("state") == "shipped" and lock_free() and os.environ[V.LIVE] == rec16["version"],
              "16 the batch log names the merge; the change is marked shipped (done accepts a main that is the deployed "
              "commit plus build/ files), the lock is free and live serves the batch")

        e16b = join("c16b")
        pushed.clear()
        deploy_envs.clear()
        hooks["after:deploy"] = lambda: pushed.append(outside(P, {"build/tool16.py": "# the tool, again\n"}, "tools, late"))
        state, msg, out, ks = lead(holder="driver")
        _a, site_tip = mains()
        par = parents(seed, site_tip)
        check(state == "SHIPPED" and ks == FULL and deploy_envs == ["1"] and len(par) == 2 and par[1] == pushed[0]
              and par[0] == git(D, "rev-parse", "HEAD") and shown(seed, f"{site_tip}:build/tool16.py") == "# the tool, again\n"
              and shown(seed, f"{site_tip}:build/verify_y.py") == "# gate y, sixteenth\n"
              and V.entry(S, e16b["id"]).get("state") == "shipped" and lock_free(),
              "16 the same after the batch went live (the next batch was built on the merge): merged at the push, one "
              "deploy, shipped")

        e16c = join("c16c")
        pushed.clear()
        hooks["after:deploy"] = lambda: pushed.append(outside(P, {"build/tool16.py": "# the tool, a third time\n"}, "tools 3"))
        hooks["before:push:site"] = lambda: pushed.append(outside(P, {"build/tool16c.py": "# raced the push\n"}, "tools 4"))
        state, msg, out, ks = lead(holder="driver")
        _a, site_tip = mains()
        par = parents(seed, site_tip)
        check(state == "SHIPPED" and ks == [*FULL, "push:site"] and len(par) == 2 and par[1] == pushed[1]
              and V.is_ancestor(seed, pushed[0], site_tip) and "isabi main moved again by release tools" in out
              and shown(seed, f"{site_tip}:build/tool16c.py") == "# raced the push\n"
              and V.entry(S, e16c["id"]).get("state") == "shipped" and lock_free(),
              "16 more tools land between the merge and its push: the push is refused, lead looks again and pushes a "
              "merge that holds those too")

        e16m = join("c16m")
        pushed.clear()
        deploy_envs.clear()
        hooks["before:deploy"] = lambda: pushed.append(outside(P, {"build/tool16m.py": "# landed while the deploy ran\n"}, "tools mid-deploy"))
        state, msg, out, ks = lead(holder="driver")
        _a, site_tip = mains()
        par = parents(seed, site_tip)
        check(state == "SHIPPED" and ks == FULL and deploy_envs == ["1"] and len(par) == 2 and par[1] == pushed[0]
              and par[0] == git(D, "rev-parse", "HEAD") and V.entry(S, e16m["id"]).get("state") == "shipped" and lock_free(),
              "16 release tools land while the deploy command itself runs (after lead looked at main, before the claim in "
              "the lock): every leader deploy is told it may meet them, the claim reads the rule itself, one deploy, shipped")
        os.environ[RB.CATCH_UP_ENV] = "off"
        os.environ[RL.TOOLS_DEPLOY_ENV] = "1"   # left in the shell by someone: never passed on to a step
        e16n = join("c16n")
        deploy_envs.clear()
        state, msg, out, ks = lead(holder="driver")
        os.environ.pop(RB.CATCH_UP_ENV)
        os.environ.pop(RL.TOOLS_DEPLOY_ENV, None)
        check(state == "SHIPPED" and deploy_envs == [""] and V.entry(S, e16n["id"]).get("state") == "shipped",
              f"16 {RB.CATCH_UP_ENV}=off: the deploy command is told nothing, not even when the shell itself carries the word "
              "(a main that moved fails the push, as it used to)")

        V.feature(S_app, "wt/c16d", {"js/c16d.js": "c16d\n"})
        V.feature(S, "wt/c16d-site", {"build/verify_y.py": "# gate y, the change's own\n"})
        tick()
        e16d = quiet(RB.join, S, holder="session 1", summary="c16d change", app_branch="wt/c16d", site_branch="wt/c16d-site")
        seen_carry: list = []
        hooks["before:sync"] = lambda: (seen_carry.append(RL.read_remote_lock(S)[1].get("carry")),
                                        pushed.append(outside(P, {"build/verify_y.py": "# gate y, main's\n"}, "tools 5")))
        live_before = os.environ[V.LIVE]
        state, msg, out, ks = lead(holder="driver")
        c16 = seen_carry[0] if seen_carry and isinstance(seen_carry[0], dict) else {}
        check(state == "FAILED" and "deploy" not in ks and "both changed build/verify_y.py" in msg
              and "its bundle is not live" in msg and os.environ[V.LIVE] == live_before,
              "16 a build/ file the batch changed too: never merged by content, the batch stops before the deploy")
        git(P, "fetch", "-q", "origin")
        _a, site_tip = mains()   # isabi main as it is now: the main the batch was built on, plus that one push
        refused, why_g = RL.push_guard_tools_only({"carry": c16}, P, f"refs/heads/outside {pushed[-1]} refs/heads/main {c16.get('siteBase')}\n")
        check(c16.get("v") == RL.TOOLS_CARRY_V and c16.get("sitePaths") == ["build/verify_y.py"]
              and V.is_ancestor(seed, str(c16.get("siteBase")), site_tip) and not refused and "both changed build/verify_y.py" in why_g,
              "16 the leader writes into the lock what it carries (the main the batch was built on, the build/ files the "
              "batch changed), and with that the push guard refuses exactly this push")
        quiet(RB.abort, D)
        quiet(RB.leave, S, e16d["id"], force=True)

        e16e = join("c16e")
        seen_carry.clear()
        os.environ[RL.TOOLS_CARRY_ENV] = "off"
        hooks["before:sync"] = lambda: (seen_carry.append(RL.read_remote_lock(S)[1].get("carry")),
                                        outside(P, {"build/tool16.py": "# the tool, a fourth time\n"}, "tools 6"))
        state, msg, out, ks = lead(holder="driver")
        os.environ.pop(RL.TOOLS_CARRY_ENV)
        check(state == "FAILED" and ks == FULL[:4] and "isabi main is never merged into a batch being led" in msg
              and seen_carry == [None],
              f"16 {RL.TOOLS_CARRY_ENV}=off: the leader does not say it carries tools, and isabi main moving stops the batch as before")
        quiet(RB.abort, D)
        state, msg, out, ks = lead(holder="driver")
        check(state == "SHIPPED" and V.entry(S, e16e["id"]).get("state") == "shipped" and lock_free(),
              "16 given back and led again, it ships")

        e16f = join("c16f")
        hooks["after:deploy"] = lambda: outside(P, {"build/tool16.py": "# the tool, a fifth time\n"}, "tools 7")
        real_done = RB.done

        def done_fails_once(cwd, *, quiet=False):
            RB.done = real_done
            raise RB.BatchError("a stand-in: done could not finish")

        RB.done = done_fails_once
        try:
            state, msg, out, ks = lead(holder="driver")
            raised = ""
        except RL.LockError as exc:
            raised, ks = str(exc), []
        finally:
            RB.done = real_done
        _a, tip_f = mains()
        check("done could not finish" in raised and len(parents(seed, tip_f)) == 2 and not lock_free(),
              "16 the merge is pushed, then done fails: the batch is on main inside the merge, the lock still held")
        res_f = tmp / "res16f.json"
        os.environ[RB.LEAD_RESULT_ENV] = str(res_f)
        state, msg, out, ks = lead(from_step="deploy")
        os.environ.pop(RB.LEAD_RESULT_ENV, None)
        r16f = json.loads(res_f.read_text(encoding="utf-8"))
        gave_f = RB._give_back_moved(D, r16f, say=lambda _t: None)
        check(state == "FAILED" and ks == [] and "This batch is live and on main" in msg and "lead --from push" in msg
              and r16f.get("main_moved") is True and gave_f[0] is False and not lock_free()
              and RL.held_by_me(RL.read_remote_lock(S)[1], D),
              "16 the deploy step asked for again after the merge was pushed: the deploy command is not run (it would refuse "
              "a main reached through a merge, after its seed and schema steps), the message says the batch is live and "
              "on main, and drive gives nothing back")
        state, msg, out, ks = lead(from_step="push")
        _a, tip_f2 = mains()
        check(state == "SHIPPED" and ks == ["push:app"] and tip_f2 == tip_f and "already holds this batch's commit" in out
              and V.entry(S, e16f["id"]).get("state") == "shipped" and lock_free(),
              "16 lead --from push finds its commit on isabi main already: it pushes nothing a second time, and ships")

        for label_g, switch_off in (("c16g", False), ("c16h", True)):
            e_g = join(label_g)
            RB.done = done_fails_once
            try:
                state, msg, out, ks = lead(holder="driver")
                raised = ""
            except RL.LockError as exc:
                raised = str(exc)
            finally:
                RB.done = real_done
            tip_g = outside(P, {"build/tool16.py": f"# after the push of {label_g}\n"}, "tools after the push")
            if switch_off:
                os.environ[RL.TOOLS_CARRY_ENV] = "off"
            state, msg, out, ks = lead(from_step="push")
            os.environ.pop(RL.TOOLS_CARRY_ENV, None)
            _a, tip_g2 = mains()
            check("done could not finish" in raised and state == "SHIPPED" and ks == ["push:app"] and tip_g2 == tip_g
                  and "already holds this batch's commit" in out and V.entry(S, e_g["id"]).get("state") == "shipped" and lock_free(),
                  f"16 the batch's own push went through, then release tools land before done"
                  f"{' and the switch is turned off' if switch_off else ''}: lead --from push finds its commit on main, pushes "
                  "nothing, and done accepts a main that is the deployed commit plus build/ files")

        # the lock's word while a batch is rebuilt, and when a switch is off (what the push guard trusts on every PC)
        V.feature(S_app, "wt/c16r", {"js/c16r.js": "c16r\n"})
        V.feature(S, "wt/c16r-site", {"build/verify_y.py": "# gate y, c16r's own\n"})
        tick()
        e16r = quiet(RB.join, S, holder="session 1", summary="c16r change", app_branch="wt/c16r", site_branch="wt/c16r-site")
        e16s = join("c16s")
        tick()
        quiet(RB.take, D, holder="driver")
        carry_at_take = RL.read_remote_lock(S)[1].get("carry") or {}
        real_assemble, real_renew = RB._assemble, RL.renew
        during: list = []

        def assemble_watched(*a, **k):
            during.append(RL.read_remote_lock(S)[1].get("carry", "absent"))
            return real_assemble(*a, **k)

        RB._assemble = assemble_watched
        renew_fails = [0]

        def renew_fails_once(cwd, **k):
            if k.get("extra") == {"carry": None} and renew_fails[0]:
                renew_fails[0] -= 1
                raise RL.LockError("a stand-in: the lock could not be written just now")
            return real_renew(cwd, **k)

        RL.renew = renew_fails_once
        try:
            quiet(RB._peel, D, [e16s["id"]], probe={"sig": "sync", "label": "a stand-in check"})
            carry_after_peel = RL.read_remote_lock(S)[1].get("carry") or {}
            quiet(RB.abort, D)
            tick()
            quiet(RB.take, D, holder="driver")
            carry_before_drop = RL.read_remote_lock(S)[1].get("carry")
            real_set_fields = RB._set_fields
            RB._set_fields = lambda *a, **k: None     # the line answers, and nothing is written
            try:
                err_drop = V.raises(RB.drop, D, e16r["id"], reason="a stand-in gate", reset=True)[1]
            finally:
                RB._set_fields = real_set_fields
            carry_not_rebuilt = RL.read_remote_lock(S)[1].get("carry")
            batch_not_rebuilt = RB._local_json(D, RB.BATCH_FILE)
            n_before_drop = len(during)
            quiet(RB.drop, D, e16r["id"], reason="a stand-in gate", reset=True)
            carry_after_drop = RL.read_remote_lock(S)[1].get("carry") or {}
            renew_fails[0] = 1
            RB._carry_off_while_rebuilding(D)       # the lock cannot be written just now: best effort, never raises
            carry_kept = RL.read_remote_lock(S)[1].get("carry") or {}
        finally:
            RB._assemble, RL.renew = real_assemble, real_renew
        check("Nothing was rebuilt" in err_drop and carry_not_rebuilt == carry_before_drop and isinstance(carry_before_drop, dict)
              and not batch_not_rebuilt.get("rebuilding") and len(during) - n_before_drop == 1,
              "16 a drop that could not mark the change and rebuilt nothing leaves the batch on record and puts back what "
              "the lock said it carries")
        base_now = (RB._local_json(D, RB.BATCH_FILE).get("base") or {}).get("site")
        check(carry_at_take.get("sitePaths") == ["build/verify_y.py"] and during[0] is None
              and carry_after_peel.get("sitePaths") == ["build/verify_y.py"] and carry_after_peel.get("v") == RL.TOOLS_CARRY_V,
              "16 while changes are set aside and the batch is rebuilt the lock says nothing of what it carries (the push "
              "guard refuses meanwhile); afterwards it names the rebuilt batch's build/ files again")
        # (_assemble ran three times: the rebuild after setting aside, the second take, the rebuild after the drop)
        check(len(during) == 3 and during[-1] is None and renew_fails[0] == 0 and carry_kept == carry_after_drop
              and carry_after_drop.get("sitePaths") == [] and carry_after_drop.get("siteBase") == base_now
              and [e["id"] for e in RB._local_json(D, RB.BATCH_FILE)["entries"]] == [e16s["id"]],
              "16 a drop takes the lock's word out before it rebuilds, then names the rebuilt batch: the main it stands on, "
              "and no build/ file of its own any more; taking the word out is best effort (a lock that cannot be written "
              "just then raises nothing and keeps its word)")
        os.environ[RL.TOOLS_CARRY_ENV] = "off"
        seen_carry.clear()
        hooks["before:sync"] = lambda: seen_carry.append(RL.read_remote_lock(S)[1].get("carry", "absent"))
        state, msg, out, ks = lead()
        os.environ.pop(RL.TOOLS_CARRY_ENV)
        check(state == "SHIPPED" and seen_carry == [None] and V.entry(S, e16s["id"]).get("state") == "shipped" and lock_free(),
              f"16 a lead run with {RL.TOOLS_CARRY_ENV}=off on a batch taken with it on: the lock stops saying it carries "
              "release tools before any step runs")
        quiet(RB.leave, S, e16r["id"], force=True)

        # ------------------------------------------------------------------ 17. isabi-app checks carry (push-guard + push:app race)
        V.feature(
            S_app,
            "wt/c17",
            {
                "js/app.js": "app c17\n",
                "build/i18n_dict.json": '{"c17": 1}\n',
                "build/new_tool.py": "import verify_batch_ref\n",
                "build/verify_b.mjs": "// b c17\n",
            },
        )
        tick()
        e17 = quiet(RB.join, S, holder="session 1", summary="c17 change", app_branch="wt/c17")
        quiet(RB.take, D, holder="driver")
        lk17 = RL.read_remote_lock(S)[1]
        c17 = lk17.get("carry") or {}
        app_base17, _ = mains()
        check(
            c17.get("v") == RL.TOOLS_CARRY_V
            and c17.get("appBase") == app_base17
            and "build/i18n_dict.json" in (c17.get("appPaths") or [])
            and "build/verify_b.mjs" in (c17.get("appPaths") or [])
            and "verify_batch_ref" in ((c17.get("appToolTokens") or {}).get("build/new_tool.py") or []),
            "17 take() writes appBase, appPaths (including non-check build/ files), and appToolTokens into lock carry",
        )
        git(P_app, "fetch", "-q", "origin")

        def try_app_guard(files: dict[str, str], msg: str) -> tuple[bool, str]:
            git(P_app, "checkout", "-q", "-B", "guard-try", "origin/main")
            for rel, body in files.items():
                put(P_app / rel, body)
            git(P_app, "add", "-A")
            git(P_app, "commit", "-q", "-m", msg)
            tip_try = git(P_app, "rev-parse", "HEAD")
            return RL.push_guard_tools_only(
                {"carry": c17},
                P_app,
                f"refs/heads/guard-try {tip_try} refs/heads/main {app_base17}\n",
            )

        ok_a1, why_a1 = try_app_guard({"build/verify_a.mjs": "// g1\n", "build/_gate_scope.mjs": "// gs\n"}, "ok")
        ok_ov, why_ov = try_app_guard({"build/verify_b.mjs": "// clash\n"}, "overlap")
        ok_rf, why_rf = try_app_guard({"build/verify_batch_ref.mjs": "// batch ref\n"}, "batch ref")
        ok_sv, why_sv = try_app_guard({"server.py": "# server\n"}, "server")
        ok_dc, why_dc = try_app_guard({"build/i18n_dict.json": '{"bad": 1}\n'}, "dict")
        check(
            ok_a1 and "checks only" in why_a1
            and not ok_ov and "both changed build/verify_b.mjs" in why_ov
            and not ok_rf and "verify_batch_ref.mjs is named by build/new_tool.py" in why_rf
            and not ok_sv and "server.py" in why_sv
            and not ok_dc and "build/i18n_dict.json" in why_dc,
            "17 push_guard_tools_only allows independent isabi-app checks/JS helpers and refuses overlaps, batch refs, server.py, and i18n_dict",
        )

        pushed17: list[str] = []
        lock_at_deploy: list = []
        lock_at_push_app: list = []
        lock_after_cap: list = []

        def before_deploy_17() -> None:
            lock_at_deploy.append(RL.read_remote_lock(S)[1].get("carry"))
            pushed17.append(outside(P_app, {"build/verify_a.mjs": "// p2\n"}, "p2"))

        def before_push_app_17() -> None:
            if len(pushed17) == 2:
                lock_at_push_app.append(RL.read_remote_lock(S)[1].get("carry"))
                pushed17.append(outside(P_app, {"build/verify_c.mjs": "// p3 race\n"}, "p3 race"))

        hooks["before:sync"] = lambda: pushed17.append(
            outside(P_app, {"build/verify_a.mjs": "// p1\n", "build/_gate_scope.mjs": "// scope 1\n"}, "p1")
        )
        hooks["before:deploy"] = before_deploy_17
        hooks["before:push:app"] = before_push_app_17
        hooks["before:push:site"] = lambda: lock_after_cap.append(RL.read_remote_lock(S)[1].get("carry"))
        state, msg, out, ks = lead()
        app_tip17, _s17 = mains()
        c_dep = lock_at_deploy[0] if lock_at_deploy and isinstance(lock_at_deploy[0], dict) else {}
        c_p2 = lock_at_push_app[0] if lock_at_push_app and isinstance(lock_at_push_app[0], dict) else {}
        c_cap = lock_after_cap[0] if lock_after_cap and isinstance(lock_after_cap[0], dict) else {}
        ok_4th, why_4th = RL.push_guard_tools_only(
            {"carry": c_cap},
            P_app,
            f"refs/heads/outside {pushed17[-1]} refs/heads/main {pushed17[-1]}\n",
        )
        check(
            state == "SHIPPED"
            and ks == [*FULL[:6], "push:app", "push:site"]
            and "isabi-app main moved by checks: pushing the new merge" in out
            and len(log_recs()[-1].get("caughtUp") or []) == 3
            and c_dep.get("appBase") == pushed17[0]
            and c_p2.get("appBase") == pushed17[1]
            and "appBase" not in c_cap
            and "siteBase" in c_cap
            and not ok_4th and why_4th == ""
            and shown(seed_app, f"{app_tip17}:build/verify_a.mjs") == "// p2\n"
            and shown(seed_app, f"{app_tip17}:build/_gate_scope.mjs") == "// scope 1\n"
            and shown(seed_app, f"{app_tip17}:build/verify_c.mjs") == "// p3 race\n"
            and V.entry(S, e17["id"]).get("state") == "shipped"
            and lock_free(),
            "17 sequential pushes + push:app non-fast-forward race retry update appBase and strip appBase at CATCH_UP_MAX_PER_BATCH",
        )

        # site-only batch (isabi-app HEAD == appBase): check push fast-forwards without an extra merge commit
        V.feature(S, "wt/c17s", {"functions/s17.js": "// site only 17\n"})
        tick()
        e17s = quiet(RB.join, S, holder="session 1", summary="c17s site only", site_branch="wt/c17s")
        pushed17s: list[str] = []
        hooks["before:sync"] = lambda: pushed17s.append(outside(P_app, {"build/verify_a.mjs": "// p17s\n"}, "p17s"))
        state, msg, out, ks = lead(holder="driver")
        app_tip17s, _s17s = mains()
        check(
            state == "SHIPPED"
            and len(parents(seed_app, app_tip17s)) == 1
            and app_tip17s == pushed17s[0]
            and V.entry(S, e17s["id"]).get("state") == "shipped"
            and lock_free(),
            "17 site-only batch fast-forwards isabi-app cleanly on check pushes without a redundant merge commit",
        )

        # shipping file on isabi-app during a site-only batch still blocks before deploy
        V.feature(S, "wt/c17sb", {"functions/s17b.js": "// site only 17b\n"})
        tick()
        e17sb = quiet(RB.join, S, holder="session 1", summary="c17sb site only", site_branch="wt/c17sb")
        hooks["before:sync"] = lambda: outside(P_app, {"js/ships17.js": "ships\n"}, "feat: ships during site-only")
        state, msg, out, ks = lead(holder="driver")
        check(state == "FAILED" and "deploy" not in ks and "js/ships17.js" in msg,
              "17 shipping file pushed to isabi-app during a site-only batch still stops before deploy")
        quiet(RB.abort, D)
        state, msg, out, ks = lead(holder="driver")
        check(state == "SHIPPED" and V.entry(S, e17sb["id"]).get("state") == "shipped" and lock_free(),
              "17 site-only batch ships cleanly after abort and re-lead")

        # drop clears and recomputes app* carry fields
        e17r = join("c17r", {"build/verify_b.mjs": "// c17r own\n"})
        e17t = join("c17t")
        tick()
        quiet(RB.take, D, holder="driver")
        c_before_drop = RL.read_remote_lock(S)[1].get("carry") or {}
        quiet(RB.drop, D, e17r["id"], reason="drop test", reset=True)
        c_after_drop = RL.read_remote_lock(S)[1].get("carry") or {}
        app_base_drop, _ = mains()
        check(
            c_before_drop.get("appPaths") == ["build/verify_b.mjs"]
            and c_after_drop.get("appPaths") == []
            and c_after_drop.get("appBase") == app_base_drop,
            "17 drop recomputes appBase and appPaths for the rebuilt batch",
        )
        state, msg, out, ks = lead()
        check(state == "SHIPPED" and V.entry(S, e17t["id"]).get("state") == "shipped" and lock_free(),
              "17 remaining entry ships after drop")
        quiet(RB.leave, S, e17r["id"], force=True)

        # ------------------------------------------------------------------ 18. the tools lane (ship, join, preflight)
        # A change of release tools and checks only never joins the line: checked on main plus itself, then pushed
        # to main by ship, also while a batch is led that carries such commits.
        import inspect as _inspect  # noqa: PLC0415
        pf_store = pathlib.Path(os.environ[RB.PREFLIGHT_DIR_ENV])
        GATE_Y = "isabi: python build/verify_y.py"

        def lane_ship(repo_s: pathlib.Path = S, **kw) -> tuple[str, str, str, list[str]]:
            n0 = len(calls)
            tick()
            (state, msg, _batch), out = said(RB.ship, repo_s, holder="session 1", summary="release tools", tools_lane=True, **kw)
            return state, msg, out, calls[n0:]

        def line_ids() -> set[str]:
            return {e["id"] for e in RB.read_line(S)}

        def sandboxes() -> list[str]:
            return sorted(p.name for p in pf_store.glob("tl-*")) if pf_store.is_dir() else []

        def remote_branch(repo: pathlib.Path, branch: str) -> str:
            return git(repo, "ls-remote", "origin", f"refs/heads/{branch}").split()[0]

        check(_inspect.signature(RB.ship).parameters["tools_lane"].default is False
              and _inspect.signature(RB.preflight).parameters["tools_lane"].default is False
              and "tools_lane" not in _inspect.getsource(RB.ticket_entry) and "tools_lane" not in _inspect.getsource(RB.join),
              "18 the lane is taken only when asked for: ship() and preflight() as functions, the owner's ticket button "
              "and join() itself go on as they always did")
        app0, site0 = mains()
        line0 = line_ids()
        t_a = V.feature(S, "wt/t18a", {"build/tool18.py": "x = 1\n", "build/verify_y.py": "# gate y, t18a\n"})
        state, msg, out, ks = lane_ship(site_branch="wt/t18a", gates=[GATE_Y], wait_s=0)
        app1, site1 = mains()
        rec = log_recs()[-1]
        check(state == "SHIPPED" and site1 == t_a and app1 == app0 and line_ids() == line0 and lock_free()
              and RB._LAST_SHIP_TOOLS_LANE[0] and not sandboxes(),
              f"18 nobody releases: a change of files under isabi's build/ is pushed to main as it is, with no entry in "
              f"the line, no lock taken and no throwaway tree left behind [{state}: {msg[:160]}]")
        check(ks == ["static:syntax:site", f"gates:{GATE_Y}"] and "no line, no shell number, nothing to deploy" in msg,
              f"18 its checks ran first, on main plus the change: the syntax of its scripts and the gate it names, and no "
              f"suite, sync or deploy step {ks}")
        check(rec.get("event") == "tools_lane" and rec.get("pushed") == {"site": t_a} and rec.get("under") == "free"
              and rec.get("checks") == 2 and "lockId" not in rec and "version" not in rec,
              "18 the batch log has one line for it, marked as its own kind (never counted as a release)")
        V.feature(S, "wt/t18b", {"build/tool18b.py": "y = 2\n"})
        os.environ[RB.TOOLS_LANE_ENV] = "off"
        lane_off = quiet(RB._tools_lane, S, holder="session 1", site_branch="wt/t18b", push=True)
        os.environ.pop(RB.TOOLS_LANE_ENV)
        tick()
        e_b = quiet(RB.join, S, holder="session 1", summary="t18b through the line", site_branch="wt/t18b")
        check(lane_off is None and mains()[1] == t_a and V.entry(S, e_b["id"]).get("state") == "waiting",
              f"18 {RB.TOOLS_LANE_ENV}=off: the lane is not taken, nothing is pushed, and the same change joins the line "
              "as before")
        state, msg, out, ks = lane_ship(site_branch="wt/t18b", wait_s=0)
        t_b = mains()[1]
        check(state == "SHIPPED" and t_b == remote_branch(S, "wt/t18b") and line_ids() == line0
              and f"Its entry {e_b['id']} was taken out of the line" in msg,
              "18 and when that change then takes the lane, the entry this worktree joined for the same commits is "
              "taken out of the line (nothing is left waiting for a change that is on main)")
        # what never takes the lane
        V.feature(S, "wt/t18c", {"build/tool18c.py": "z = 3\n", "functions/api.js": "a\nb\nc\nd\n"})
        mixed = quiet(RB._tools_lane, S, holder="session 1", site_branch="wt/t18c", push=True)
        V.feature(S, "wt/t18c2", {"build/tool18c2.py": "z = 4\n"})
        V.feature(S_app, "wt/t18c2", {"js/t18c2.js": "ships\n"})
        two_parts = quiet(RB._tools_lane, S, holder="session 1", site_branch="wt/t18c2", app_branch="wt/t18c2", push=True)
        V.feature(S_app, "wt/t18c3", {"build/i18n_dict.json": '{"t18": 1}\n'})
        feeds = quiet(RB._tools_lane, S, holder="session 1", app_branch="wt/t18c3", push=True)
        git(S, "fetch", "-q", "origin")
        git(S, "checkout", "-q", "-B", "wt/t18m-side", "origin/main")
        put(S / "build" / "tool18m_side.py", "s = 1\n")
        git(S, "add", "-A")
        git(S, "commit", "-q", "-m", "side")
        git(S, "checkout", "-q", "-B", "wt/t18m", "origin/main")
        put(S / "build" / "tool18m.py", "m = 1\n")
        git(S, "add", "-A")
        git(S, "commit", "-q", "-m", "m")
        git(S, "merge", "-q", "--no-ff", "--no-edit", "wt/t18m-side")
        git(S, "push", "-q", "-f", "origin", "wt/t18m")
        merged = quiet(RB._tools_lane, S, holder="session 1", site_branch="wt/t18m", push=True)
        check(mixed is None and two_parts is None and feeds is None and merged is None and mains() == (app0, t_b)
              and not sandboxes(),
              "18 never the lane, and nothing pushed: a change that also touches a file that ships, a change with one "
              "part of tools and one that ships, a file under isabi-app's build/ that feeds what ships, a merge commit")
        # a branch behind main is replayed; one that does not replay is a clash
        git(S, "fetch", "-q", "origin")
        git(S, "checkout", "-q", "-B", "wt/t18d", "origin/main")
        put(S / "build" / "tool18d.py", "d = 1\n")
        git(S, "add", "-A")
        git(S, "commit", "-q", "-m", "t18d one")
        put(S / "build" / "tool18d.py", "d = 2\n")
        git(S, "commit", "-q", "-am", "t18d two")
        git(S, "push", "-q", "-f", "origin", "wt/t18d")
        t_d = git(S, "rev-parse", "HEAD")
        m_d = outside(P, {"build/_lanes.py": "# lanes, main moved on\n"}, "main moves on")
        state, msg, out, ks = lane_ship(site_branch="wt/t18d", wait_s=0)
        _a, site_d = mains()
        check(state == "SHIPPED" and site_d != t_d and git(seed, "rev-list", "--count", f"{m_d}..{site_d}") == "2"
              and parents(seed, f"{site_d}~1") == [m_d] and shown(seed, f"{site_d}:build/tool18d.py") == "d = 2\n"
              and shown(seed, f"{site_d}:build/_lanes.py") == "# lanes, main moved on\n" and remote_branch(S, "wt/t18d") == t_d
              and "replayed onto main" in msg and log_recs()[-1].get("replayed") == ["site"] and not sandboxes(),
              f"18 a branch behind main: its two commits are replayed onto main and pushed (plain commits, main's own "
              f"file kept), and the session's branch is not moved [{state}: {msg[:160]}]")
        git(S, "fetch", "-q", "origin")
        git(S, "checkout", "-q", "-B", "wt/t18e", "origin/main")
        put(S / "build" / "_lanes.py", "# lanes, the branch's\n")
        git(S, "commit", "-q", "-am", "t18e")
        git(S, "push", "-q", "-f", "origin", "wt/t18e")
        m_e = outside(P, {"build/_lanes.py": "# lanes, main's\n"}, "main changes the same file")
        state, msg, out, ks = lane_ship(site_branch="wt/t18e", wait_s=0)
        check(state == "CLASH" and mains()[1] == m_e and ks == [] and "Rebase the branch onto origin/main" in msg
              and not sandboxes() and line_ids() == line0,
              "18 a change that does not replay onto current main: CLASH, before any check runs; nothing is pushed and "
              "nothing joins the line")
        # isabi-app: checks only, by the guard's own rule
        outside(P_app, {"build/pack_tool.py": "import verify_used  # a tool, not a check\n",
                        "build/verify_used.py": "# a check a tool loads\n"}, "a tool and the check it loads")
        t_f = V.feature(S_app, "wt/t18f", {"build/verify_a.mjs": "// gate a, t18f\n", "build/sub/check_t18.py": "ok = 1\n"})
        state, msg, out, ks = lane_ship(app_branch="wt/t18f", wait_s=0)
        app_f, site_f = mains()
        check(state == "SHIPPED" and app_f == t_f and site_f == m_e and ks == ["static:syntax:app"]
              and log_recs()[-1].get("pushed") == {"app": t_f},
              f"18 isabi-app: check scripts under build/ go the same lane, to isabi-app main [{state}: {msg[:160]}]")
        V.feature(S_app, "wt/t18g", {"build/verify_used.py": "# changed\n"})
        used, out_g = said(RB._tools_lane, S, holder="session 1", app_branch="wt/t18g", push=True)
        check(used is None and "not taken after all" in out_g and "is named by build/pack_tool.py" in out_g
              and mains()[0] == t_f and not sandboxes(),
              "18 isabi-app: a check that a tool loads is a check by its name only; the rule, read on the commits that "
              "would be pushed, refuses it, and the change goes through the line")
        t_hs = V.feature(S, "wt/t18h", {"build/tool18h.py": "h = 1\n"})
        t_ha = V.feature(S_app, "wt/t18h", {"build/verify_h18.mjs": "// a new gate, t18h\n"})
        push_order: list[tuple[str, str]] = []
        real_push_h = RB._tools_lane_push

        def push_recorded(wt, tip, *, lock_id=""):
            push_order.append(("app" if pathlib.Path(wt).name == "isabi-app" else "site", lock_id))
            return real_push_h(wt, tip, lock_id=lock_id)

        RB._tools_lane_push = push_recorded
        try:
            state, msg, out, ks = lane_ship(site_branch="wt/t18h", app_branch="wt/t18h", wait_s=0)
        finally:
            RB._tools_lane_push = real_push_h
        check(state == "SHIPPED" and mains() == (t_ha, t_hs) and ks == ["static:syntax:app", "static:syntax:site"]
              and [k for k, _l in push_order] == ["app", "site"] and log_recs()[-1].get("pushed") == {"app": t_ha, "site": t_hs},
              f"18 a change with a part in each repo, both of them tools: both are pushed, isabi-app first {push_order}")
        # a failing check stops it, with nothing pushed
        V.feature(S, "wt/t18s", {"build/tool18s.py": "def broken(:\n    pass\n"})
        RB._lead_exec = real_exec
        try:
            state, msg, out, ks = lane_ship(site_branch="wt/t18s", wait_s=0)
        finally:
            RB._lead_exec = fake_exec
        check(state == "FAILED" and "syntax of 1 changed script" in msg and "nothing was pushed" in msg
              and "SYNTAX build/tool18s.py" in out and mains()[1] == t_hs and not sandboxes(),
              f"18 a script that does not parse fails the lane's own syntax check (run for real here): nothing is pushed "
              f"[{state}: {msg[:160]}]")
        V.feature(S, "wt/t18t", {"build/tool18t.py": "t = 1\n"})
        fail[f"gates:{GATE_Y}"] = 2
        state, msg, out, ks = lane_ship(site_branch="wt/t18t", gates=[GATE_Y], wait_s=0)
        site_t0 = mains()[1]
        state2, msg2, out2, ks2 = lane_ship(site_branch="wt/t18t", gates=[GATE_Y], wait_s=0)
        check(state == "FAILED" and ks.count(f"gates:{GATE_Y}") == 2 and site_t0 == t_hs and state2 == "SHIPPED"
              and mains()[1] == remote_branch(S, "wt/t18t"),
              "18 a gate the change names that fails twice: FAILED and nothing pushed; the same command once the gate "
              "passes puts it on main")
        # preflight: the same checks, no push, no ticket
        t_p = V.feature(S, "wt/t18p", {"build/tool18p.py": "p = 1\n"})
        site_p0 = mains()[1]
        n0 = len(calls)
        (st_p, msg_p), out_p = said(RB.preflight, S, holder="session 1", site_branch="wt/t18p", tools_lane=True)
        check(st_p == "PASSED" and calls[n0:] == ["static:syntax:site"] and "No entry ticket is written" in msg_p
              and mains()[1] == site_p0 and not RB._ticket_path({"site": {"sha": t_p}}).exists() and not sandboxes(),
              f"18 preflight of such a change: its checks run, with no suite and no sync step; nothing is pushed and no "
              f"ticket is written [{st_p}: {msg_p[:120]}]")
        # while a batch is led: carried, or waited for
        V.feature(S_app, "wt/c18", {"js/c18.js": "c18\n"})
        V.feature(S, "wt/c18-site", {"build/verify_y.py": "# gate y, c18's own\n"})
        tick()
        e18 = quiet(RB.join, S, holder="session 1", summary="c18 change", app_branch="wt/c18", site_branch="wt/c18-site")
        tick()
        quiet(RB.take, D, holder="driver")
        state, msg, out, ks = lane_ship(site_branch="wt/t18p", wait_s=0)
        site_i = mains()[1]
        check(state == "SHIPPED" and site_i == t_p and "the batch being led carries it" in msg
              and log_recs()[-1].get("under") == "carried" and not lock_free(),
              f"18 a batch is being led: release tools it carries are pushed to main at once, by the push guard's own "
              f"rule, and the lock stays the leader's [{state}: {msg[:160]}]")
        V.feature(S, "wt/t18j", {"build/verify_y.py": "# gate y, the tools session's\n"})
        t_j = remote_branch(S, "wt/t18j")
        state, msg, out, ks = lane_ship(site_branch="wt/t18j", wait_s=0)
        check(state == "WAITING" and "both changed build/verify_y.py" in msg and "Nothing is held for it" in msg
              and mains()[1] == t_p and line_ids() == line0 | {e18["id"]} and not sandboxes(),
              "18 a build/ file the batch being led changed too is not carried: WAITING, with nothing pushed, nothing "
              "held and nothing in the line")
        slept: list[int] = []
        lane_sleep = RB._sleep

        def sleep_then_free(_s) -> None:
            slept.append(1)
            if len(slept) == 2:      # the release ends while this waits (here: its leader gives it back)
                quiet(RB.abort, D)
            tick(20)

        RB._sleep = sleep_then_free
        try:
            state, msg, out, ks = lane_ship(site_branch="wt/t18j", wait_s=600)
        finally:
            RB._sleep = lane_sleep
        check(state == "SHIPPED" and mains()[1] == t_j and len(slept) == 2 and ks == ["static:syntax:site"]
              and "waiting for it" in out and (log_recs()[-1].get("waitedSecs") or 0) >= 40 and lock_free(),
              f"18 ship waits for that release (no lock, no place in line) and pushes once it has ended, with its "
              f"checks run once [{state}: {msg[:160]}; slept {len(slept)}]")
        quiet(RB.leave, S, e18["id"], force=True)
        # a carried push, and the batch still ships: the leader merges it at its own push
        e19 = join("c19")
        tick()
        quiet(RB.take, D, holder="driver")
        t_k = V.feature(S, "wt/t18k", {"build/tool18k.py": "k = 1\n"})
        state, msg, out, ks = lane_ship(site_branch="wt/t18k", wait_s=0)
        state_l, msg_l, out_l, ks_l = lead()
        _a, site_k = mains()
        check(state == "SHIPPED" and state_l == "SHIPPED" and V.entry(S, e19["id"]).get("state") == "shipped" and lock_free()
              and parents(seed, site_k)[1:] == [t_k] and shown(seed, f"{site_k}:build/tool18k.py") == "k = 1\n",
              f"18 tools pushed through the lane while a batch is led: that batch ships all the same, its push to isabi "
              f"main a merge that takes them in [{state_l}: {msg_l[:160]}]")
        # a lock nobody leads a batch under (taken by hand: no word that it carries anything)
        quiet(RL.acquire, P, holder="by hand")
        V.feature(S, "wt/t18l", {"build/tool18l.py": "l = 1\n"})
        state, msg, out, ks = lane_ship(site_branch="wt/t18l", wait_s=0)
        site_l0 = mains()[1]
        t_l2 = V.feature(P, "wt/t18l2", {"build/tool18l2.py": "l = 2\n"})
        lock_id_l = str(RL.read_remote_lock(P)[1].get("lockId") or "")
        push_order.clear()
        RB._tools_lane_push = push_recorded
        try:
            state_h, msg_h, out_h, ks_h = lane_ship(P, site_branch="wt/t18l2", wait_s=0)
        finally:
            RB._tools_lane_push = real_push_h
        check(state == "WAITING" and "carries no tools pushes" in msg and site_l0 == site_k
              and state_h == "SHIPPED" and mains()[1] == t_l2 and log_recs()[-1].get("under") == "holder"
              and bool(lock_id_l) and push_order == [("site", lock_id_l)],
              f"18 a lock taken by hand says nothing of carrying tools: another session's lane waits, and the holder's "
              f"own worktree may push (the lock's id goes with its push) [{state}; {state_h}: {msg_h[:120]}]")
        quiet(RL.release, P)
        state, msg, out, ks = lane_ship(site_branch="wt/t18l", wait_s=0)
        check(state == "SHIPPED" and "replayed onto main" in msg and lock_free() and not sandboxes(),
              "18 and once that lock is released the waiting change goes to main, replayed onto what the holder pushed")

        # ---------------------------------------------- 18 (red-team round 1): a push that does not simply land
        prev_sleep, real_verdict, real_push = RB._sleep, RL.push_guard_verdict, RB._tools_lane_push
        slept_g: list[int] = []

        def sleep_counted(_s) -> None:
            slept_g.append(1)
            tick(20)

        racers: list[str] = []
        race_n = [0]   # never reset: every racing push writes a file of its own

        def verdict_racing(every: bool):
            """The guard's real answer, but another session's tools push lands on isabi main just after it (the first
            time, or every time)."""
            def wrapped(*a, **k):
                got = real_verdict(*a, **k)
                if every or not racers:
                    race_n[0] += 1
                    racers.append(outside(P, {f"build/racer18_{race_n[0]}.py": f"r = {race_n[0]}\n"}, "a racing tools push"))
                return got
            return wrapped

        t_r = V.feature(S, "wt/t18r", {"build/tool18r.py": "r = 1\n"})
        RL.push_guard_verdict = verdict_racing(False)
        try:
            state, msg, out, ks = lane_ship(site_branch="wt/t18r", wait_s=0)
        finally:
            RL.push_guard_verdict = real_verdict
        _a, site_r = mains()
        check(state == "SHIPPED" and len(racers) == 1 and parents(seed, site_r) == [racers[0]]
              and shown(seed, f"{site_r}:build/tool18r.py") == "r = 1\n" and ks.count("static:syntax:site") == 2
              and log_recs()[-1].get("replayed") == ["site"] and "moved before the push landed" in out
              and remote_branch(S, "wt/t18r") == t_r and not sandboxes(),
              f"18 main moves between the guard's answer and the push: the push is refused as behind, the change is "
              f"replayed onto the new main, checked again and pushed [{state}: {msg[:160]}]")
        racers.clear()
        V.feature(S, "wt/t18r2", {"build/tool18r2.py": "r2 = 1\n"})
        RL.push_guard_verdict = verdict_racing(True)
        try:
            state, msg, out, ks = lane_ship(site_branch="wt/t18r2", wait_s=0)
        finally:
            RL.push_guard_verdict = real_verdict
        _a, site_r2 = mains()
        check(state == "WAITING" and f"main moved {RB.TOOLS_LANE_RACES} times" in msg and "nothing is held for it" in msg
              and len(racers) == RB.TOOLS_LANE_RACES and site_r2 == racers[-1]
              and git(seed, "rev-list", "--count", f"{site_r}..{site_r2}") == str(RB.TOOLS_LANE_RACES)
              and ks.count("static:syntax:site") == RB.TOOLS_LANE_RACES and not sandboxes(),
              f"18 a main that keeps moving: after {RB.TOOLS_LANE_RACES} lost races WAITING, and main holds only the other "
              f"sessions' commits [{state}: {msg[:160]}]")
        racers.clear()
        V.feature(S, "wt/t18r3", {"build/tool18r3.py": "r3 = 1\n"})
        RL.push_guard_verdict = verdict_racing(True)
        try:
            state, msg, out, ks = lane_ship(site_branch="wt/t18r3", gates=[GATE_Y], wait_s=0)
        finally:
            RL.push_guard_verdict = real_verdict
        check(state == "WAITING" and "main moved 1 time while" in msg and len(racers) == 1
              and ks == ["static:syntax:site", f"gates:{GATE_Y}"] and mains()[1] == racers[-1] and not sandboxes(),
              f"18 a lost race with a gate the change names and no --wait left: WAITING at once, the gate not run again "
              f"[{state}: {msg[:160]}]")

        refusals: list[str] = []

        def push_refused(kinds: tuple[str, ...], n: int = 1):
            """The pre-push hook refuses the first `n` pushes to these repos' main (a release took the lock meanwhile)."""
            def wrapped(wt, tip, *, lock_id=""):
                kind = "app" if pathlib.Path(wt).name == "isabi-app" else "site"
                if kind in kinds and len(refusals) < n:
                    refusals.append(kind)
                    return "guard", "isabi push guard: not pushing to main. The release lock is held (test)."
                return real_push(wt, tip, lock_id=lock_id)
            return wrapped

        V.feature(S, "wt/t18q", {"build/tool18q.py": "q = 1\n"})
        m_q = outside(P, {"build/q_main.py": "# main moved on, so wt/t18q is replayed\n"}, "main moves on")
        site_q0 = mains()[1]
        slept_g.clear()
        push_tips: list[str] = []
        refusing = push_refused(("site",))

        def push_refused_seen(wt, tip, *, lock_id=""):
            push_tips.append(tip)
            return refusing(wt, tip, lock_id=lock_id)

        def sleep_new_date(_s) -> None:
            # The next replay of the same change is a new commit (another committer date), with the same trees.
            os.environ["GIT_COMMITTER_DATE"] = "2026-01-02T03:04:05+00:00"
            sleep_counted(_s)

        RB._tools_lane_push, RB._sleep = push_refused_seen, sleep_counted
        try:
            state, msg, out, ks = lane_ship(site_branch="wt/t18q", wait_s=0)
            site_q1, refused_q, slept_q = mains()[1], len(refusals), len(slept_g)
            refusals.clear()
            push_tips.clear()
            RB._sleep = sleep_new_date
            state2, msg2, out2, ks2 = lane_ship(site_branch="wt/t18q", wait_s=600)
        finally:
            RB._tools_lane_push, RB._sleep = real_push, prev_sleep
            os.environ.pop("GIT_COMMITTER_DATE", None)
        _a, site_q2 = mains()
        check(state == "WAITING" and "the push guard refused the push to isabi main" in msg and site_q1 == site_q0
              and refused_q == 1 and slept_q == 0 and ks == ["static:syntax:site"] and not sandboxes(),
              f"18 the hook refuses what the lock allowed a moment before (a release took it): with no --wait, WAITING at "
              f"once, nothing pushed, no sleep [{state}: {msg[:160]}]")
        check(state2 == "SHIPPED" and len(slept_g) == 1 and ks2 == ["static:syntax:site"] and len(push_tips) == 2
              and push_tips[0] != push_tips[1] and site_q2 == push_tips[1] and parents(seed, site_q2) == [m_q]
              and git(S, "rev-parse", f"{push_tips[0]}^{{tree}}") == git(seed, "rev-parse", f"{site_q2}^{{tree}}")
              and log_recs()[-1].get("replayed") == ["site"] and "refused the push to isabi main" in out2 and not sandboxes(),
              f"18 with --wait it waits one poll and pushes on the next try; replayed again (a new commit, the same "
              f"trees), its checks are not run again [{state2}: {msg2[:160]}]")

        t_vs = V.feature(S, "wt/t18v", {"build/tool18v.py": "v = 1\n"})
        t_va = V.feature(S_app, "wt/t18v", {"build/verify_v18.mjs": "// a new gate, t18v\n"})
        _a, site_v0 = mains()
        refusals.clear()
        RB._tools_lane_push = push_refused(("site",))
        try:
            state, msg, out, ks = lane_ship(site_branch="wt/t18v", app_branch="wt/t18v", wait_s=0)
        finally:
            RB._tools_lane_push = real_push
        app_v1, site_v1 = mains()
        check(state == "WAITING" and app_v1 == t_va and site_v1 == site_v0
              and f"Already on main from this command: isabi-app {t_va[:7]}." in msg
              and "Not on main yet: the isabi part; the same command again pushes it." in msg,
              f"18 a pair pushed by half (isabi-app landed, then the hook refused isabi): WAITING names the half on main "
              f"and the half still missing [{msg[-220:]}]")
        line_v = line_ids()
        state, msg, out, ks = lane_ship(site_branch="wt/t18v", app_branch="wt/t18v", wait_s=0)
        check(state == "SHIPPED" and mains() == (t_va, t_vs) and log_recs()[-1].get("pushed") == {"site": t_vs}
              and ks == ["static:syntax:site"] and lock_free() and line_ids() == line_v and not sandboxes(),
              f"18 and the same command again takes the lane once more (the half on main stands in nobody's way) and "
              f"pushes the missing half only: no line, no lock [{state}: {msg[:160]}]")
        # a failed check after half a pair landed takes away a ticket of the whole pair and of the remaining half
        t_fs = V.feature(S, "wt/t18vf", {"build/tool18vf.py": "vf = 1\n"})
        t_fa = V.feature(S_app, "wt/t18vf", {"build/verify_vf18.mjs": "// a new gate, t18vf\n"})
        refusals.clear()
        RB._tools_lane_push = push_refused(("site",))
        try:
            state, msg, out, ks = lane_ship(site_branch="wt/t18vf", app_branch="wt/t18vf", wait_s=0)
        finally:
            RB._tools_lane_push = real_push
        tickets_vf = [RB._ticket_path({"app": {"sha": t_fa}, "site": {"sha": t_fs}}), RB._ticket_path({"site": {"sha": t_fs}})]
        for tk in tickets_vf:
            tk.parent.mkdir(parents=True, exist_ok=True)
            tk.write_text('{"v": 2}\n', encoding="utf-8")
        fail["static:syntax:site"] = 1   # the syntax check runs once (a syntax error does not come and go)
        try:
            state2, msg2, out2, ks2 = lane_ship(site_branch="wt/t18vf", app_branch="wt/t18vf", wait_s=0)
        finally:
            fail.pop("static:syntax:site", None)
        check(state == "WAITING" and mains()[0] == t_fa and state2 == "FAILED" and ks2 == ["static:syntax:site"],
              f"18 after half a pair landed, a check that fails on the half still missing: FAILED [{state2}: {ks2}]")
        check(not any(tk.exists() for tk in tickets_vf),
              f"18 and it takes away a ticket of the whole pair and one of that half alone "
              f"{[tk.name for tk in tickets_vf if tk.exists()]}")

        t_w = V.feature(S, "wt/t18w", {"build/tool18w.py": "w = 1\n"})

        def push_then_error(wt, tip, *, lock_id=""):
            res = real_push(wt, tip, lock_id=lock_id)
            return ("error", "the connection dropped after the push (test)") if res[0] == "ok" else res

        RB._tools_lane_push = push_then_error
        try:
            state, msg, out, ks = lane_ship(site_branch="wt/t18w", wait_s=0)
        finally:
            RB._tools_lane_push = real_push
        site_w = mains()[1]
        check(state == "SHIPPED" and site_w == t_w and log_recs()[-1].get("pushed") == {"site": t_w} and not sandboxes(),
              f"18 a push whose answer was lost: main is read again, and a push that arrived counts [{state}: {msg[:160]}]")
        V.feature(S, "wt/t18w2", {"build/tool18w2.py": "w = 2\n"})
        RB._tools_lane_push = lambda wt, tip, *, lock_id="": ("error", "could not reach the remote (test)")
        try:
            err_w = V.raises(RB.ship, S, holder="session 1", summary="release tools", site_branch="wt/t18w2",
                             tools_lane=True, wait_s=0)
        finally:
            RB._tools_lane_push = real_push
        check(err_w[0] == "BatchError" and "the push to main failed" in err_w[1] and "could not reach the remote" in err_w[1]
              and mains()[1] == site_w and not sandboxes(),
              f"18 a push that failed and did not arrive: an error that says so, nothing on main, no throwaway tree left "
              f"[{err_w[1][:160]}]")

        # join from the command line: once, never waiting
        old_root = RB.ISABI_ROOT
        quiet(RL.acquire, P, holder="by hand")
        V.feature(S, "wt/t18x", {"build/tool18x.py": "x = 1\n"})
        site_x0, line_x0 = mains()[1], line_ids()
        slept_g.clear()
        RB.ISABI_ROOT, RB._sleep = S, sleep_counted
        try:
            n0 = len(calls)
            rc_x, out_x = said(RB.main, ["join", "--holder", "session 1", "--summary", "t18x", "--site-branch", "wt/t18x"])
            ks_x = calls[n0:]
        finally:
            RB.ISABI_ROOT, RB._sleep = old_root, prev_sleep
            quiet(RL.release, P)
        res_x = next((ln for ln in out_x.splitlines() if ln.startswith("RESULT:")), "")
        check(rc_x == 0 and res_x.startswith("RESULT: WAITING:") and "carries no tools pushes" in res_x
              and "run ship with the same branches" in out_x and not slept_g and line_ids() == line_x0
              and mains()[1] == site_x0 and ks_x == ["static:syntax:site"],
              f"18 join from the command line under a lock that carries nothing: exit 0, WAITING at once (no sleep), "
              f"nothing pushed and no entry in the line [rc {rc_x}; {res_x[:160]}]")
        V.feature(S, "wt/t18y", {"build/tool18y.py": "y = 1\n"})
        site_y0 = mains()[1]
        fail[f"gates:{GATE_Y}"] = 2
        RB.ISABI_ROOT = S
        try:
            rc_y, out_y = said(RB.main, ["join", "--holder", "session 1", "--summary", "t18y", "--site-branch", "wt/t18y",
                                         "--gate", GATE_Y])
        finally:
            RB.ISABI_ROOT = old_root
            fail.pop(f"gates:{GATE_Y}", None)
        check(rc_y == 3 and "RESULT: FAILED:" in out_y and mains()[1] == site_y0 and line_ids() == line_x0 and not sandboxes(),
              f"18 join from the command line with a named gate that fails: exit 3, FAILED, nothing pushed, nothing in the "
              f"line [rc {rc_y}]")

        # what the lane leaves in the line, and what it says of it
        t_z = V.feature(S, "wt/t18z", {"build/tool18z.py": "z = 1\n"})
        tick()
        e_z = quiet(RB.join, P, holder="session 2", summary="t18z, joined from another worktree", site_branch="wt/t18z")
        note_z = RB._tools_lane_tidy(S, {"site": {"branch": "wt/t18z", "sha": t_z}}, "session 1")
        check(V.entry(S, e_z["id"]).get("state") == "waiting"
              and (f"Entry {e_z['id']} for these same commits still stands in the line (session 2): clear it with leave "
                   f"--id {e_z['id']}.") in note_z,
              f"18 an entry another session joined for the same commits (here: while a lane run was under way) is never "
              f"cleared by the lane's tidying, only named [{note_z[-200:]}]")
        quiet(RB.leave, P, e_z["id"])
        t_nw1 = V.feature(S, "wt/t18nw", {"build/tool18nw.py": "nw = 1\n"})
        V.feature(S, "wt/t18nw", {"build/tool18nw.py": "nw = 2\n", "functions/api.js": "a\nb\nc\nd\ne\nf\ng\n"})
        tick()
        e_nw = quiet(RB.join, S, holder="session 1", summary="t18nw, newer commits", site_branch="wt/t18nw")
        note_nw = RB._tools_lane_tidy(S, {"site": {"branch": "wt/t18nw", "sha": t_nw1}}, "session 1")
        check(V.entry(S, e_nw["id"]).get("state") == "waiting"
              and f"Entry {e_nw['id']} for newer commits of the same branch keeps its place in the line." in note_nw,
              f"18 an entry this session joined for newer commits of the branch while a lane run pushed older ones keeps "
              f"its place (the branch holds its commits now) [{note_nw[-160:]}]")
        quiet(RB.leave, S, e_nw["id"])
        t_lb = V.feature(S, "wt/t18lb", {"build/tool18lb.py": "lb = 1\n"})
        tick()
        e_lb = quiet(RB.join, S, holder="session 1", summary="t18lb, then in a batch", site_branch="wt/t18lb")
        tick()
        quiet(RB.take, D, holder="driver")
        note_lb = RB._tools_lane_tidy(S, {"site": {"branch": "wt/t18lb", "sha": t_lb}}, "session 1")
        got_lb = V.entry(S, e_lb["id"])
        state, msg, out, ks = lane_ship(site_branch="wt/t18lb", wait_s=0)
        got_lb2 = V.entry(S, e_lb["id"])
        check(state == "WAITING" and not RB._LAST_SHIP_TOOLS_LANE[0] and "it ships with it" in out and ks == []
              and got_lb2.get("state") == "waiting" and (got_lb2.get("batch") or {}).get("lockId") and not sandboxes(),
              f"18 these very commits in the batch being released: the lane is not taken, and ship waits for that batch "
              f"the usual way (join kept its place) [{state}: {msg[:140]}]")
        V.feature(S, "wt/t18lb", {"build/tool18lb.py": "lb = 2\n"})   # new commits on that branch while it is released
        site_lb = mains()[1]
        state, msg, out, ks = lane_ship(site_branch="wt/t18lb", wait_s=0)
        check(state == "WAITING" and f"{e_lb['id']} (t18lb, then in a batch) is in the batch being released now" in msg
              and ks == [] and mains()[1] == site_lb and V.entry(S, e_lb["id"]).get("state") == "waiting" and not sandboxes(),
              f"18 new commits of a branch whose entry is in the batch being released: WAITING before any check, as join "
              f"refuses them; nothing pushed, the entry left to its batch [{state}: {msg[:160]}]")
        RB.ISABI_ROOT = S
        try:
            rc_hd, out_hd = said(RB.main, ["join", "--holder", "session 1", "--summary", "t18lb", "--site-branch", "wt/t18lb"])
        finally:
            RB.ISABI_ROOT = old_root
        check(rc_hd == 0 and "RESULT: WAITING:" in out_hd and "run ship with the same branches" not in out_hd,
              "18 join from the command line says the same, without telling it to wait with ship (ship would not either)")
        t_ld = V.feature(S, "wt/t18ld", {"build/tool18ld.py": "ld = 1\n"})
        site_ld0 = mains()[1]
        lane_ld = quiet(RB._tools_lane, D, holder="driver", site_branch="wt/t18ld", push=True)
        quiet(RB.abort, D)
        check(got_lb.get("state") == "waiting" and bool((got_lb.get("batch") or {}).get("lockId"))
              and f"Entry {e_lb['id']} for these same commits is in the batch " in note_lb
              and "is releasing now: that batch settles it." in note_lb and "leave --id" not in note_lb,
              f"18 an entry for the same commits in the batch being released stays there, and the note says its leader "
              f"settles it (leave refuses it) [{note_lb[:200]}]")
        check(lane_ld is None and mains()[1] == site_ld0,
              "18 join in the worktree that leads a batch never takes the lane: what that worktree pushes to main is its "
              "batch, and the lock's id never takes another push past the guard")
        quiet(RB.leave, S, e_lb["id"])
        # a branch that joined the line with a file that ships, then cut down to tools only: its old entry must go
        V.feature(S, "wt/t18am", {"build/tool18am.py": "am = 1\n", "functions/api.js": "a\nb\nc\nd\ne\n"})
        tick()
        e_am = quiet(RB.join, S, holder="session 1", summary="t18am, at first with a file that ships", site_branch="wt/t18am")
        t_am = V.feature(S, "wt/t18am", {"build/tool18am.py": "am = 2\n"})
        state, msg, out, ks = lane_ship(site_branch="wt/t18am", wait_s=0)
        check(state == "SHIPPED" and mains()[1] == t_am and e_am["id"] not in line_ids()
              and f"Its entry {e_am['id']} was taken out of the line (it was for older commits of the same branch)." in msg,
              f"18 a branch whose older commits (with a file that ships) wait in line: once its tools-only commits are on "
              f"main, that entry is taken out, so no batch ships the commits the session replaced [{msg[-200:]}]")
        # ... and so whatever the lane ends in: the older entry goes before anything is checked (join's own rule)
        V.feature(S, "wt/t18an", {"build/tool18an.py": "an = 1\n", "functions/api.js": "a\nb\nc\nd\ne\nf\n"})
        tick()
        e_an = quiet(RB.join, S, holder="session 1", summary="t18an, at first with a file that ships", site_branch="wt/t18an")
        V.feature(S, "wt/t18an", {"build/tool18an.py": "an = 2\n"})
        site_an = mains()[1]
        quiet(RL.acquire, P, holder="by hand")
        try:
            state, msg, out, ks = lane_ship(site_branch="wt/t18an", wait_s=0)
        finally:
            quiet(RL.release, P)
        check(state == "WAITING" and "carries no tools pushes" in msg and e_an["id"] not in line_ids()
              and f"Its entry {e_an['id']} was taken out of the line (it was for older commits of the same branch)." in msg
              and mains()[1] == site_an and not sandboxes(),
              f"18 the same while a release that carries nothing holds the lock: WAITING, nothing pushed, and the entry of "
              f"the replaced commits is gone all the same, so no batch takes it meanwhile [{msg[-200:]}]")
        # the branch pushed again while ship waited: the commits it no longer holds never reach main
        V.feature(S, "wt/t18bm", {"build/tool18bm.py": "bm = 1\n"})
        site_bm = mains()[1]
        quiet(RL.acquire, P, holder="by hand")

        def sleep_branch_moves(_s) -> None:
            sleep_counted(_s)
            if len(slept_g) == 1:   # the session pushes a fix to its branch, then the release ends
                V.feature(S, "wt/t18bm", {"build/tool18bm.py": "bm = 2\n"})
                quiet(RL.release, P)

        slept_g.clear()
        RB._sleep = sleep_branch_moves
        try:
            state, msg, out, ks = lane_ship(site_branch="wt/t18bm", wait_s=600)
        finally:
            RB._sleep = prev_sleep
            if not lock_free():
                quiet(RL.release, P)
        check(state == "WAITING" and "it was pushed again since this command started" in msg and "nothing of it was" in msg
              and mains()[1] == site_bm and len(slept_g) == 1 and not sandboxes(),
              f"18 a branch pushed again while ship waited: it is read again right before the push, and the commits it "
              f"replaced are not pushed [{state}: {msg[:160]}]")
        # another session's entry for the same branch: the lane is not taken, and join refuses as ever
        V.feature(S, "wt/t18ob", {"build/tool18ob.py": "ob = 1\n"})
        tick()
        e_ob = quiet(RB.join, P, holder="session 2", summary="t18ob, session 2's", site_branch="wt/t18ob")
        V.feature(S, "wt/t18ob", {"build/tool18ob.py": "ob = 2\n"})
        site_ob = mains()[1]
        n0 = len(calls)
        err_ob = V.raises(RB.ship, S, holder="session 1", summary="t18ob, session 1's", site_branch="wt/t18ob",
                          tools_lane=True, wait_s=0)
        check(err_ob[0] == "BatchError" and "belongs to session 2" in err_ob[1] and calls[n0:] == []
              and mains()[1] == site_ob and V.entry(S, e_ob["id"]).get("state") == "waiting" and not sandboxes(),
              f"18 a branch another session's entry stands for: the lane is not taken; join refuses in its own words, and "
              f"nothing is checked or pushed [{err_ob[1][:140]}]")
        quiet(RB.leave, P, e_ob["id"])
        # a change to the rule itself never takes the lane: it would be judged by the rule it brings
        V.feature(S, "wt/t18rl", {"build/release_lock.py": "# a rule changed by the change itself\n"})
        site_rl = mains()[1]
        why_rl = RB._tools_lane_named(S, "site", git(S, "rev-parse", "origin/main"), remote_branch(S, "wt/t18rl"))
        lane_rl = quiet(RB._tools_lane, S, holder="session 1", site_branch="wt/t18rl", push=True)
        check(lane_rl is None and "build/release_lock.py, whose rules decide what this lane takes" in why_rl
              and mains()[1] == site_rl and not sandboxes(),
              f"18 a change to build/release_lock.py (where the lane's rule lives) goes through the line [{why_rl}]")
        # a change the lane turns away after its screen: the branch's older entry is untouched, so join carries what it
        # holds over to the new one (here the owner's priority), exactly as before the lane
        V.feature(S_app, "wt/t18pr", {"js/t18pr.js": "pr\n"})
        tick()
        e_pr = quiet(RB.join, S, holder="session 1", summary="t18pr, first", app_branch="wt/t18pr")
        quiet(RB.prioritize, S, e_pr["id"], by="owner")
        V.feature(S_app, "wt/t18pr", {"build/verify_used.py": "# changed by t18pr\n"})   # a check a tool names
        RB.ISABI_ROOT = S
        try:
            rc_pr, out_pr = said(RB.main, ["join", "--holder", "session 1", "--summary", "t18pr, fixed", "--app-branch",
                                           "wt/t18pr", "--no-keepalive"])
        finally:
            RB.ISABI_ROOT = old_root
        new_pr = next((e for e in RB.read_line(S) if (e.get("app") or {}).get("branch") == "wt/t18pr"
                       and e.get("state") == "waiting"), {})
        check(rc_pr == 0 and "not taken after all" in out_pr and bool(new_pr) and new_pr.get("id") != e_pr["id"]
              and e_pr["id"] not in line_ids() and bool(RB._priority(new_pr)),
              f"18 the rule refuses a change by name taken for the lane (a check a tool loads): the branch's older entry "
              f"was left alone, so join replaces it as ever and the owner's priority carries over [rc {rc_pr}]")
        if new_pr:
            quiet(RB.leave, S, new_pr["id"])
        # an entry of the branch left out of a batch for a failed gate: back through a batch, entry untouched
        V.feature(S, "wt/t18su", {"build/tool18su.py": "su = 1\n"})
        tick()
        e_su = quiet(RB.join, S, holder="session 1", summary="t18su", site_branch="wt/t18su")
        RB._set_fields(S, e_su["id"], {"state": "left_out", "gateFailed": True, "note": "gates failed in the batch (test)"})
        V.feature(S, "wt/t18su", {"build/tool18su.py": "su = 2\n"})
        site_su = mains()[1]
        lane_su, out_su = said(RB._tools_lane, S, holder="session 1", site_branch="wt/t18su", push=True)
        check(lane_su is None and "left out of a batch for a failed gate" in out_su
              and V.entry(S, e_su["id"]).get("state") == "left_out" and mains()[1] == site_su and not sandboxes(),
              "18 a branch whose entry a batch left out for a failed gate is not taken by the lane (the usual way runs "
              "that gate again in a batch); the lane neither pushes it nor touches the entry")
        quiet(RB.leave, S, e_su["id"])
        V.feature(S, "wt/t18sp", {"build/tool18sp.py": "sp = 1\n"})
        tick()
        e_sp = quiet(RB.join, S, holder="session 1", summary="t18sp", site_branch="wt/t18sp")
        RB._set_fields(S, e_sp["id"], {"suspect": True})
        V.feature(S, "wt/t18sp", {"build/tool18sp.py": "sp = 2\n"})
        site_sp = mains()[1]
        lane_sp, out_sp = said(RB._tools_lane, S, holder="session 1", site_branch="wt/t18sp", push=True)
        got_sp = V.entry(S, e_sp["id"])
        check(lane_sp is None and "marked suspect" in out_sp and got_sp.get("state") == "waiting"
              and got_sp.get("suspect") is True and mains()[1] == site_sp and not sandboxes(),
              "18 and the same for a branch whose waiting entry is marked suspect: not the lane, entry untouched")
        quiet(RB.leave, S, e_sp["id"])

        # after the lane took the change (older entries gone), it never hands it back to the usual way
        V.feature(S_app, "wt/t18lr", {"js/t18lr.js": "lr\n"})
        tick()
        e_lr = quiet(RB.join, S, holder="session 1", summary="t18lr, first", app_branch="wt/t18lr")
        quiet(RB.prioritize, S, e_lr["id"], by="owner")
        V.feature(S_app, "wt/t18lr", {"build/verify_r5x.py": "# a fresh check\n"})
        racer_lr: list[str] = []

        def verdict_tool_lands(*a, **k):
            """The guard's answer; then a tool that loads this very check lands on isabi-app main (before the push)."""
            got = real_verdict(*a, **k)
            if not racer_lr:
                racer_lr.append(outside(P_app, {"build/pack_r5x.py": "import verify_r5x\n"}, "a tool that loads it"))
            return got

        RL.push_guard_verdict = verdict_tool_lands
        try:
            state, msg, out, ks = lane_ship(app_branch="wt/t18lr", wait_s=0)
        finally:
            RL.push_guard_verdict = real_verdict
        check(state == "WAITING" and "no longer counts as release tools" in msg and RB._LAST_SHIP_TOOLS_LANE[0]
              and e_lr["id"] not in line_ids()
              and not any((e.get("app") or {}).get("branch") == "wt/t18lr" and e.get("state") in ("waiting", "left_out")
                          for e in RB.read_line(S))
              and bool(racer_lr) and mains()[0] == racer_lr[0] and not sandboxes(),
              f"18 the rule refuses only in a later round (main moved, and a tool now loads the check): the lane, which "
              f"had already answered for the change, says WAITING and never hands it to join with its older entry gone "
              f"[{state}: {msg[:160]}]")
        # a batch takes the older entry in between: HELD, nothing checked, the entry left to that batch
        V.feature(S, "wt/t18tk", {"build/tool18tk.py": "tk = 1\n"})
        tick()
        e_tk = quiet(RB.join, S, holder="session 1", summary="t18tk, first", site_branch="wt/t18tk")
        # The driver knows those first commits (on one PC the worktrees share their objects), so a batch can take the
        # older entry even once the branch has moved on.
        git(D, "fetch", "-q", "origin", "+refs/heads/wt/t18tk:refs/remotes/origin/wt/t18tk")
        V.feature(S, "wt/t18tk", {"build/tool18tk.py": "tk = 2\n"})
        site_tk = mains()[1]
        real_tree = RB._tools_lane_tree
        took = [False]

        def tree_then_take(*a, **k):
            if not took[0]:
                took[0] = True
                quiet(RB.take, D, holder="driver")
            return real_tree(*a, **k)

        RB._tools_lane_tree = tree_then_take
        try:
            state, msg, out, ks = lane_ship(site_branch="wt/t18tk", wait_s=0)
        finally:
            RB._tools_lane_tree = real_tree
        got_tk = V.entry(S, e_tk["id"])
        check(state == "WAITING" and "could not be taken out of the line" in msg and ks == [] and mains()[1] == site_tk
              and got_tk.get("state") == "waiting" and bool((got_tk.get("batch") or {}).get("lockId")) and not sandboxes(),
              f"18 an older entry a batch took in after the screen read the line: HELD (shown as WAITING), nothing "
              f"checked or pushed, the entry left to that batch [{state}: {msg[:160]}]")
        quiet(RB.abort, D)
        quiet(RB.leave, S, e_tk["id"])
        # the branch pushed again before the lane took the change: its older entry stays for join to replace
        V.feature(S, "wt/t18mv", {"build/tool18mv.py": "mv = 1\n"})
        tick()
        e_mv = quiet(RB.join, S, holder="session 1", summary="t18mv, first", site_branch="wt/t18mv")
        V.feature(S, "wt/t18mv", {"build/tool18mv.py": "mv = 2\n"})
        site_mv = mains()[1]
        moved_mv = [False]

        def tree_then_branch_moves(*a, **k):
            if not moved_mv[0]:
                moved_mv[0] = True
                V.feature(S, "wt/t18mv", {"build/tool18mv.py": "mv = 3\n", "functions/api.js": "a\nb\nmv\n"})
            return real_tree(*a, **k)

        RB._tools_lane_tree = tree_then_branch_moves
        try:
            state, msg, out, ks = lane_ship(site_branch="wt/t18mv", wait_s=0)
        finally:
            RB._tools_lane_tree = real_tree
        check(state == "WAITING" and "it was pushed again since this command started" in msg and ks == []
              and V.entry(S, e_mv["id"]).get("state") == "waiting" and mains()[1] == site_mv and not sandboxes(),
              f"18 a branch pushed again (now with a file that ships) before the lane took the change: HELD, nothing "
              f"checked or pushed, and its older entry is still there for join to replace [{state}: {msg[:160]}]")
        quiet(RB.leave, S, e_mv["id"])
        # a pair whose isabi-app half clashes and whose isabi half the rule refuses: the clash waits for that rule, so
        # the change goes the usual way with its older entry (and the owner's priority) untouched
        V.feature(S_app, "wt/t18cr", {"js/t18cr.js": "cr\n"})
        V.feature(S, "wt/t18cr", {"build/t18cr_old.py": "old\n"})
        tick()
        e_cr = quiet(RB.join, S, holder="session 1", summary="t18cr, first", app_branch="wt/t18cr", site_branch="wt/t18cr")
        quiet(RB.prioritize, S, e_cr["id"], by="owner")
        V.feature(S_app, "wt/t18cr", {"build/verify_a.mjs": "// t18cr's\n"})
        outside(P_app, {"build/verify_a.mjs": "// main's, t18cr\n"}, "main changes the same check")
        git(S, "fetch", "-q", "origin")
        git(S, "checkout", "-q", "-B", "wt/t18cr", "origin/main")
        put(S / "build" / "t18cr.py", "cr = 1\n")
        git(S, "add", "-A")
        git(S, "commit", "-q", "-m", "t18cr adds a tool")
        git(S, "rm", "-q", "--", "build/t18cr.py")
        git(S, "commit", "-q", "-m", "t18cr takes it out again")   # net nothing: the rule refuses it
        git(S, "push", "-q", "-f", "origin", "wt/t18cr")
        mains_cr = mains()
        n0 = len(calls)
        lane_cr, out_cr = said(RB._tools_lane, S, holder="session 1", app_branch="wt/t18cr", site_branch="wt/t18cr",
                               push=True)
        got_cr = V.entry(S, e_cr["id"])
        check(lane_cr is None and "not taken after all" in out_cr and "holds the same files as before them" in out_cr
              and got_cr.get("state") == "waiting" and bool(RB._priority(got_cr)) and mains() == mains_cr
              and calls[n0:] == [] and not sandboxes(),
              "18 a pair whose isabi-app half does not replay and whose isabi half the rule refuses: the clash is not "
              "answered before that rule is read, so the lane is not taken and the older entry keeps its place and the "
              "owner's priority")
        quiet(RB.leave, S, e_cr["id"])
        # a gate join refuses: refused before anything in the line changes
        V.feature(S, "wt/t18ps", {"build/tool18ps.py": "ps = 1\n"})
        tick()
        e_ps = quiet(RB.join, S, holder="session 1", summary="t18ps", site_branch="wt/t18ps")
        V.feature(S, "wt/t18ps", {"build/tool18ps.py": "ps = 2\n"})
        RB.ISABI_ROOT = S
        try:
            rc_ps, out_ps = said(RB.main, ["join", "--holder", "session 1", "--summary", "t18ps", "--site-branch", "wt/t18ps",
                                           "--gate", "isabi: python build/verify_deployed_shell.py", "--no-keepalive"])
        finally:
            RB.ISABI_ROOT = old_root
        check(rc_ps != 0 and "verify_deployed_shell.py" in out_ps and V.entry(S, e_ps["id"]).get("state") == "waiting",
              f"18 join naming a gate it refuses (one that runs only after the sync): refused, and the branch's older "
              f"entry is still in line [rc {rc_ps}]")
        quiet(RB.leave, S, e_ps["id"])
        # ship from the command line: CLASH and FAILED exit 3, and nothing of the line's wording
        V.feature(S, "wt/t18cl", {"build/tool18cl.py": "cl = 1\n"})
        site_cl = mains()[1]
        fail[f"gates:{GATE_Y}"] = 2
        RB.ISABI_ROOT = S
        try:
            rc_cl, out_cl = said(RB.main, ["ship", "--holder", "session 1", "--summary", "t18cl", "--site-branch", "wt/t18cl",
                                           "--gate", GATE_Y, "--wait", "0"])
        finally:
            RB.ISABI_ROOT = old_root
            fail.pop(f"gates:{GATE_Y}", None)
        check(rc_cl == 3 and "RESULT: FAILED:" in out_cl and "a place in line is kept" not in out_cl
              and "Background heartbeat" not in out_cl and mains()[1] == site_cl and not sandboxes(),
              f"18 ship from the command line with a named gate that fails: exit 3, FAILED, none of the line's hints "
              f"[rc {rc_cl}]")

        # --no-tools-lane: the ticket it is sent for is the line's own
        parts_ld = {"site": {"branch": "wt/t18ld", "sha": t_ld}}
        hint_t = RB._preflight_hint(parts_ld, [GATE_Y], S)
        hint_m = RB._preflight_hint({"site": {"branch": "wt/t18c", "sha": remote_branch(S, "wt/t18c")}}, [], S)
        os.environ[RB.TOOLS_LANE_ENV] = "off"
        hint_off = RB._preflight_hint(parts_ld, [], S)
        os.environ.pop(RB.TOOLS_LANE_ENV)
        saved_tickets = os.environ.get(RB.TICKETS_ENV)
        os.environ[RB.TICKETS_ENV] = "on"
        try:
            err_t = V.raises(RB.join, S, holder="session 1", summary="t18ld through the line", site_branch="wt/t18ld")
        finally:
            if saved_tickets is None:
                os.environ.pop(RB.TICKETS_ENV, None)
            else:
                os.environ[RB.TICKETS_ENV] = saved_tickets
        check(hint_t.endswith(f'--gate "{GATE_Y}" --no-tools-lane') and "--no-tools-lane" not in hint_m + hint_off
              and "--no-tools-lane" not in RB._preflight_hint(parts_ld, [])
              and "preflight --site-branch wt/t18ld --no-tools-lane" in err_t[1],
              f"18 a tools change sent through the line on purpose is told to run its preflight with --no-tools-lane (a "
              f"plain one would take the lane and write no ticket); any other change is told as before [{err_t[1][:120]}]")

        # a gate the change names waits for AC (or a leader's sync) only within ship's --wait
        real_bat, real_mark = RB._on_battery, RB._inspect_leader_sync_mark
        bat = [True]

        def sleep_to_ac(_s) -> None:
            slept_g.append(1)
            bat[0] = False
            tick(20)

        t_bt = V.feature(S, "wt/t18bt", {"build/tool18bt.py": "bt = 1\n"})
        site_bt0 = mains()[1]
        slept_g.clear()
        RB._on_battery, RB._sleep = (lambda: bat[0]), sleep_to_ac
        try:
            state, msg, out, ks = lane_ship(site_branch="wt/t18bt", gates=[GATE_Y], wait_s=0)
            site_bt1, slept_bt = mains()[1], len(slept_g)
            state2, msg2, out2, ks2 = lane_ship(site_branch="wt/t18bt", gates=[GATE_Y], wait_s=600)
        finally:
            RB._on_battery, RB._sleep = real_bat, prev_sleep
        check(state == "WAITING" and f"{GATE_Y} was not started: this PC runs on battery" in msg
              and "Nothing failed and nothing was pushed" in msg and ks == ["static:syntax:site"] and slept_bt == 0
              and site_bt1 == site_bt0 and not sandboxes(),
              f"18 ship with no --wait, on battery: the gate it names is not started and nothing waits for AC (BATTERY, "
              f"shown as WAITING); nothing is pushed [{state}: {msg[:160]}]")
        check(state2 == "SHIPPED" and len(slept_g) == 1 and ks2 == ["static:syntax:site", f"gates:{GATE_Y}"]
              and mains()[1] == t_bt,
              f"18 with --wait it waits for AC within that time, then runs the gate and pushes [{state2}: {msg2[:160]}]")
        V.feature(S, "wt/t18bt2", {"build/tool18bt2.py": "bt = 2\n"})
        site_bt2 = mains()[1]
        RB._inspect_leader_sync_mark = lambda *_a, **_k: ("live", {}, 0.0)
        try:
            state, msg, out, ks = lane_ship(site_branch="wt/t18bt2", gates=[GATE_Y], wait_s=0)
        finally:
            RB._inspect_leader_sync_mark = real_mark
        check(state == "WAITING" and "a release leader is running sync_app.py on this PC" in msg
              and ks == ["static:syntax:site"] and mains()[1] == site_bt2 and not sandboxes(),
              f"18 and while a release leader runs sync_app.py on this PC the same: not started, WAITING [{msg[:160]}]")

        # STATIC_GATES are part of the lane; a failure there takes away a ticket of the same commits
        sg_key = "static:isabi/build/verify_period_close_routes.py"
        outside(P, {"build/verify_period_close_routes.py": "# stand-in of a static gate\n"}, "a static gate")
        t_sg = V.feature(S, "wt/t18sg", {"build/tool18sg.py": "sg = 1\n"})
        state, msg, out, ks = lane_ship(site_branch="wt/t18sg", wait_s=0)
        check(state == "SHIPPED" and ks == [sg_key, "static:syntax:site"] and mains()[1] == t_sg,
              f"18 the static gates run in the lane, before the syntax check [{ks}]")
        t_sf = V.feature(S, "wt/t18sf", {"build/tool18sf.py": "sf = 1\n"})
        ticket_sf = RB._ticket_path({"site": {"branch": "wt/t18sf", "sha": t_sf}})
        ticket_sf.parent.mkdir(parents=True, exist_ok=True)
        ticket_sf.write_text('{"v": 2}\n', encoding="utf-8")
        fail[sg_key] = 2
        try:
            state, msg, out, ks = lane_ship(site_branch="wt/t18sf", wait_s=0)
        finally:
            fail.pop(sg_key, None)
        check(state == "FAILED" and ks == [sg_key, sg_key] and mains()[1] == t_sg and not ticket_sf.exists()
              and not sandboxes(),
              "18 a static gate that fails twice: FAILED, nothing pushed, and a ticket these commits had is taken away "
              "(as after any failed preflight)")
        outside(P, {"build/verify_period_close_routes.py": None}, "the stand-in static gate goes")

        # The release's own checks in the lane (owner 2026-12-09, "build recommendations #1 and #2"): a change that
        # reaches what every sync runs also runs the browser-free release gates; a check the release runs by name that
        # the change edits runs by itself. Both read the sync_app.py of main plus the change: a stand-in here.
        BF = RB.BROWSER_FREE_KEY
        GATE_Y_OWN = f"gates:{GATE_Y}"
        SPEED_OWN = "gates:isabi-app: node build/verify_speed18.mjs --checks-only"
        MFG_OWN = ["gates:isabi-app: node build/verify_mfg.mjs", "gates:isabi-app: node build/verify_mfg.mjs --mobile"]
        SYNC18 = ("import _sync18  # a module every sync loads\n"
                  'BROWSER_FREE_FLAG = "--browser-free-gates"\n'
                  'SEED_RELEASE_GATES = (("isabi", "build/verify_y.py", "python"),)   # a list of its own, as in sync_app.py\n'
                  "RELEASE_GATES = [\n"
                  '    ("isabi", "build/verify_y.py", "python"),\n'
                  '    ("isabi-app", "build/verify_rg18.mjs", "node"),\n'
                  '    ("isabi", "build/verify_post18.py", "python"),\n'
                  '    ("isabi-app", "build/verify_py18.py", "python"),\n'
                  '    ("isabi-app", "build/verify_rd18.mjs", "node"),\n'
                  '    ("isabi", "build/verify_pb18.mjs", "node"),\n'
                  '    ("isabi-app", "build/verify_scan18.py", "python"),\n'
                  "]\n"
                  'SPEED_GATE = ("isabi-app", "build/verify_speed18.mjs", "node")\n'
                  'SPEED_GATE_ARGS = ("--checks-only",)\n'
                  'POST_SYNC_ONLY_GATES = (("isabi", "build/verify_post18.py"),)\n')
        SCOPE18 = ('_X18 = ("isabi-app", "build/verify_scoped18.mjs", "node")\n'
                   '_APP_SCOPED_GATES = {"js/x18.js": (_X18,)}\n')
        outside(P, {"build/sync_app.py": SYNC18, "build/release_scope.py": SCOPE18,
                    "build/_sync18.py": "def later():\n    import _sync18b\n",
                    "build/_sync18b.py": "b = 1\n", "build/verify_post18.py": "# post-sync gate\n",
                    "build/verify_y.py": "import verify_common18  # gate y loads a shared check\n",
                    "build/verify_common18.py": "c = 1\n", "build/verify_z18.py": "# gate z\n",
                    "build/verify_pb18.mjs": "const src = readFileSync(join(here, 'verify_lp18.mjs'), 'utf8');\n",
                    "build/verify_lp18.mjs": "// read by a listed gate\n"}, "a stand-in sync_app.py")
        outside(P_app, {"build/verify_speed18.mjs": "// the speed gate\n", "build/verify_rg18.mjs": "// a listed gate\n",
                        "build/verify_py18.py": ("import verify_shared18\n"
                                                 "subprocess.run([node, os.path.join(BUILD, 'verify_spawn18.mjs')])\n"),
                        "build/verify_shared18.py": "s = 1\n", "build/verify_spawn18.mjs": "// run by a listed gate\n",
                        "build/verify_rd18.mjs": "const text = fs.readFileSync('build/verify_read18.mjs', 'utf8');\n",
                        "build/verify_read18.mjs": "// read by a listed gate\n",
                        "build/verify_scoped18.mjs": "// run by name in a scoped release\n",
                        # (written in two pieces, so this file itself never reads as a gate that lists build/)
                        "build/verify_scan18.py": "for py in sorted(BUILD" + '.glob("*.py")):\n    pass\n'},
                "a stand-in speed gate and listed isabi-app gates")
        # What the stand-in browser-free run writes as passed: bf_said["gates"], plus the Python gates a real run of
        # these lists passes (main lists 3, so a change that brings an isabi tool must show 2: the floor), unless
        # bf_said["bare"] (a run that selected no gate).
        bf_said: dict[str, object] = {"gates": {}, "clean": True, "bare": False, "only": None}
        BF_FLOOR18 = {"isabi-app/build/verify_py18.py", "isabi-app/build/verify_scan18.py"}
        seen_units: dict[str, dict] = {}

        def bf_exec(unit: dict, log: pathlib.Path, env: dict, cwd: pathlib.Path) -> int:
            seen_units[unit["key"]] = {**unit, "run_env": {**env, **(unit.get("env") or {})}}
            rc = fake_exec(unit, log, env, cwd)
            out_p = env.get(RB.GATE_PASSES_OUT_ENV)
            if unit["key"] == BF and rc == 0 and out_p:   # sync_app.py writes each gate there as it passes
                wrote = (set(bf_said["only"]) if bf_said.get("only") is not None
                         else set(bf_said["gates"]) | (set() if bf_said["bare"] else BF_FLOOR18))
                pathlib.Path(out_p).write_text(json.dumps({"v": 1, "clean": bf_said["clean"], "gates": {
                    k: {"at": "2026-12-09T12:00:00Z", "secs": 1.0} for k in wrote}}), encoding="utf-8")
            return rc

        RB._lead_exec = bf_exec
        try:
            t_r1 = V.feature(S, "wt/t18r1", {"build/sync_app.py": SYNC18 + "# r1\n"})
            state, msg, out, ks = lane_ship(site_branch="wt/t18r1", wait_s=0)
            rec = log_recs()[-1]
            check(state == "SHIPPED" and ks == ["static:syntax:site", BF] and mains()[1] == t_r1
                  and "it changes build/sync_app.py" in out and rec.get("browserFree") is True and "ownGates" not in rec
                  and str(seen_units[BF]["run_env"].get(RB.GATE_PASSES_OUT_ENV) or "").endswith("-passes.json")
                  and "take minutes" in out and not sandboxes(),
                  f"18r a change to sync_app.py runs the browser-free release gates as the lane's last static check, "
                  f"then is pushed; the batch log says so [{state}: {msg[:160]} {ks}]")
            reached: dict[str, tuple[str, bool]] = {}
            for br, repo_s, files in (("wt/t18r2", S, {"build/_sync18b.py": "b = 2\n"}),
                                      ("wt/t18r3", S, {"build/release_tool18.py": "r = 1\n"}),
                                      ("wt/t18r4", S_app, {"build/_slot.mjs": "// helper, t18r4\n"}),
                                      ("wt/t18r15", S, {"build/_h18.mjs": "// an isabi helper\n"}),
                                      ("wt/t18r16", S, {"build/tool18r16.py": "t = 1\n"}),
                                      ("wt/t18r17", S, {"build/verify_common18.py": "c = 2\n"}),
                                      ("wt/t18r18", S_app, {"build/verify_shared18.py": "s = 2\n"}),
                                      ("wt/t18r20", S_app, {"build/verify_read18.mjs": "// read, changed\n"}),
                                      ("wt/t18r21", S_app, {"build/verify_spawn18.mjs": "// run, changed\n"}),
                                      ("wt/t18r22", S, {"build/verify_lp18.mjs": "// read, changed\n"}),
                                      ("wt/t18r23", S_app, {"build/verify_unlisted18b.py": "u = 1\n"}),
                                      ("wt/t18r5", S, {"build/verify_unlisted18.py": "n = 1\n"}),
                                      ("wt/t18r19", S_app, {"build/verify_unlisted18.mjs": "// n\n"})):
                V.feature(repo_s, br, files)
                st_r, _m_r, _o_r, k_r = lane_ship(wait_s=0, **({"app_branch": br} if repo_s == S_app else {"site_branch": br}))
                reached[br] = (st_r, BF in k_r)
            check(reached == {"wt/t18r2": ("SHIPPED", True), "wt/t18r3": ("SHIPPED", True), "wt/t18r4": ("SHIPPED", True),
                              "wt/t18r15": ("SHIPPED", True), "wt/t18r16": ("SHIPPED", True), "wt/t18r17": ("SHIPPED", True),
                              "wt/t18r18": ("SHIPPED", True), "wt/t18r20": ("SHIPPED", True), "wt/t18r21": ("SHIPPED", True),
                              "wt/t18r22": ("SHIPPED", True), "wt/t18r23": ("SHIPPED", True),
                              "wt/t18r5": ("SHIPPED", False), "wt/t18r19": ("SHIPPED", False)},
                  f"18r the browser-free gates also run for a module sync_app.py loads (through a lazy import of a module "
                  f"it imports), a build/release_*.py script, a check helper of either repo, any other isabi tool, a "
                  f"check that a listed gate imports, reads or runs (in isabi and in isabi-app), and a file in a build/ "
                  f"pattern a listed gate lists (BUILD.glob); not for a check nothing runs, loads, reads or lists {reached}")
            bf_said["gates"] = {}
            V.feature(S, "wt/t18r7", {"build/verify_y.py": "# gate y, t18r7\n"})
            state, msg, out, ks = lane_ship(site_branch="wt/t18r7", wait_s=0)
            own_env = seen_units.get(GATE_Y_OWN, {}).get("run_env") or {}
            check(state == "SHIPPED" and ks == ["static:syntax:site", BF, GATE_Y_OWN] and "runs as if named with --gate" in out
                  and own_env.get("ISABI_SYNC_IN_PROGRESS") == "1" and "tl-" in str(own_env.get("ISABI_ROOT") or "")
                  and seen_units[GATE_Y_OWN].get("timeout") == RB.LEAD_GATE_TIMEOUT_S
                  and seen_units[GATE_Y_OWN].get("retry") is True and log_recs()[-1].get("ownGates") == [GATE_Y],
                  f"18r a listed release gate the change edits, with no --gate named: the browser-free gates run, then the "
                  f"gate itself, as sync_app.py runs it, on the lane's trees [{state}: {msg[:120]} {ks}]")
            bf_said["gates"] = {"isabi/build/verify_y.py": 1}
            V.feature(S, "wt/t18r8", {"build/verify_y.py": "# gate y, t18r8\n"})
            state, msg, out, ks = lane_ship(site_branch="wt/t18r8", gates=[GATE_Y], wait_s=0)
            check(state == "SHIPPED" and ks == ["static:syntax:site", BF]
                  and "it passed inside the browser-free release gates just now" in out,
                  f"18r named and edited: one command, not run again once it passed inside the browser-free gates on the "
                  f"same trees {ks}")
            bf_said["clean"] = False
            V.feature(S, "wt/t18r9", {"build/verify_y.py": "# gate y, t18r9\n"})
            state, msg, out, ks = lane_ship(site_branch="wt/t18r9", wait_s=0)
            bf_said["clean"] = True
            check(state == "SHIPPED" and ks == ["static:syntax:site", BF, GATE_Y_OWN],
                  f"18r a browser-free run that found its trees touched vouches for no gate: the edited gate runs itself {ks}")
            bf_said["gates"] = {"isabi-app/build/verify_rg18.mjs": 1}
            V.feature(S_app, "wt/t18r10", {"build/verify_rg18.mjs": "// a listed gate, t18r10\n",
                                            "build/verify_speed18.mjs": "// the speed gate, t18r10\n"})
            state, msg, out, ks = lane_ship(app_branch="wt/t18r10", wait_s=0)
            check(state == "SHIPPED" and ks == ["static:syntax:app", BF, SPEED_OWN],
                  f"18r isabi-app: the speed gate runs with its listed arguments; a listed gate that passed inside the "
                  f"browser-free run is not run again [{state}: {msg[:160]} {ks} | {' / '.join(out.splitlines()[-4:])[:400]}]")
            # the speed gate alone: other gates read it, so the browser-free run too; it runs once, for its own limit
            bf_said["gates"] = {}
            V.feature(S_app, "wt/t18sp1", {"build/verify_speed18.mjs": "// the speed gate, t18sp1\n"})
            state, msg, out, ks = lane_ship(app_branch="wt/t18sp1", wait_s=0)
            check(state == "SHIPPED" and ks == ["static:syntax:app", BF, SPEED_OWN]
                  and seen_units[SPEED_OWN].get("retry") is False
                  and seen_units[SPEED_OWN].get("timeout") == RB.TOOLS_LANE_SPEED_TIMEOUT_S,
                  f"18r a change to the speed gate alone runs the browser-free gates and the speed gate, once, for its "
                  f"own limit, as sync_app.py runs it [{state}: {ks}]")
            app_sp = mains()[0]
            V.feature(S_app, "wt/t18sp2", {"build/verify_speed18.mjs": "// the speed gate, t18sp2\n"})
            fail[SPEED_OWN] = 2
            try:
                state, msg, out, ks = lane_ship(app_branch="wt/t18sp2", wait_s=0)
            finally:
                fail.pop(SPEED_OWN, None)
            check(state == "FAILED" and ks.count(SPEED_OWN) == 1 and mains()[0] == app_sp,
                  f"18r a speed gate that fails is not run a second time (a flaky one never passes on a second try) [{ks}]")
            MFG_NAMED = "isabi-app: node build/verify_mfg.mjs"
            V.feature(S_app, "wt/t18r11", {"build/verify_mfg.mjs": "// the main suite, t18r11\n"})
            state, msg, out, ks = lane_ship(app_branch="wt/t18r11", gates=[MFG_NAMED], wait_s=0)
            check(state == "SHIPPED" and ks == ["static:syntax:app", BF, *MFG_OWN] and "lead runs as a main suite" in out
                  and all(seen_units[k].get("timeout") == RB.MAIN_SUITE_TIMEOUT_S["build/verify_mfg.mjs"] for k in MFG_OWN)
                  and all(seen_units[k].get("retry") is True for k in MFG_OWN)
                  and "ISABI_SYNC_IN_PROGRESS" not in seen_units[MFG_OWN[0]]["run_env"],
                  f"18r lead's main suites the change edits run, desktop and phone, with lead's limit (the one the session "
                  f"names too), after the browser-free gates (other gates read the suite) [{state}: {msg[:160]} {ks}]")
            V.feature(S, "wt/t18r12", {"build/verify_post18.py": "# post-sync gate, t18r12\n"})
            state, msg, out, ks = lane_ship(site_branch="wt/t18r12", wait_s=0)
            check(state == "SHIPPED" and ks == ["static:syntax:site", BF] and "passes only after a sync" in out,
                  f"18r a gate that passes only after a sync is never run by itself (it would fail before one), and says so "
                  f"[{state}: {msg[:160]} {ks}]")
            # a sync_app.py that can no longer run the browser-free gates, though main's can: not the lane's at all
            site_nf, line_nf, n0 = mains()[1], line_ids(), len(calls)
            t_nf = V.feature(S, "wt/t18nf", {"build/sync_app.py": SYNC18.replace('BROWSER_FREE_FLAG = "--browser-free-gates"\n', "")})
            ticket_nf = RB._ticket_path({"site": {"branch": "wt/t18nf", "sha": t_nf}})
            ticket_nf.parent.mkdir(parents=True, exist_ok=True)
            ticket_nf.write_text('{"v": 2}\n', encoding="utf-8")
            lane_nf, out_nf = said(RB._tools_lane, S, holder="session 1", site_branch="wt/t18nf", push=True)
            check(lane_nf is None and "not taken: isabi wt/t18nf: its build/sync_app.py no longer runs --browser-free-gates" in out_nf
                  and calls[n0:] == [] and mains()[1] == site_nf and line_ids() == line_nf and ticket_nf.exists()
                  and not sandboxes(),
                  f"18r a change whose sync_app.py drops the browser-free run that main's has is not taken by the lane: "
                  f"nothing run or pushed, and its ticket and the line stay as they were (it goes the usual way) "
                  f"[{lane_nf} {out_nf[-200:]}]")
            ticket_nf.unlink(missing_ok=True)
            # one command per gate: named in another spelling and edited, it runs once, as the release runs it
            bf_said["gates"] = {}
            GATE_Y_PY = "isabi: py build/verify_y.py"
            V.feature(S, "wt/t18dd", {"build/verify_y.py": "# gate y, t18dd\n"})
            state, msg, out, ks = lane_ship(site_branch="wt/t18dd", gates=[GATE_Y_PY], wait_s=0)
            dd_env = seen_units.get(f"gates:{GATE_Y_PY}", {}).get("run_env") or {}
            check(state == "SHIPPED" and ks == ["static:syntax:site", BF, f"gates:{GATE_Y_PY}"]
                  and dd_env.get("ISABI_SYNC_IN_PROGRESS") == "1" and "tl-" in str(dd_env.get("ISABI_ROOT") or "")
                  and log_recs()[-1].get("ownGates") == [GATE_Y_PY],
                  f"18r a listed gate the change edits and the session names in another spelling runs once, under the "
                  f"name given, with the environment sync_app.py gives it [{state}: {ks}]")
            # a pass inside the browser-free run stands only for the trees it ran on
            bf_said["gates"] = {"isabi/build/verify_y.py": 1}
            GATE_Z = "isabi: python build/verify_z18.py"

            def stray_file() -> None:   # a gate that ran after the browser-free run writes into the lane's isabi tree
                for lane_root in pf_store.glob("tl-*"):
                    put(lane_root / "isabi" / "stray18.txt", "written by a gate\n")

            hooks[f"after:gates:{GATE_Z}"] = stray_file
            V.feature(S, "wt/t18tk", {"build/verify_y.py": "# gate y, t18tk\n"})
            state, msg, out, ks = lane_ship(site_branch="wt/t18tk", gates=[GATE_Z], wait_s=0)
            hooks.pop(f"after:gates:{GATE_Z}", None)
            check(state == "SHIPPED" and ks == ["static:syntax:site", BF, f"gates:{GATE_Z}", GATE_Y_OWN] and not sandboxes(),
                  f"18r a gate that passed inside the browser-free run runs again once the trees changed after it {ks}")
            # nor when the change brings an isabi tool of its own (it may be the code that writes the passes)
            V.feature(S, "wt/t18tt", {"build/verify_y.py": "# gate y, t18tt\n", "build/tool18tt.py": "t = 1\n"})
            state, msg, out, ks = lane_ship(site_branch="wt/t18tt", wait_s=0)
            check(state == "SHIPPED" and ks == ["static:syntax:site", BF, GATE_Y_OWN],
                  f"18r with an isabi tool in the change, no pass inside the browser-free run stands in for a gate {ks}")
            # a gate set aside on this PC: the release does not run it, nor does the lane
            real_gsa = RB.GSA.load
            RB.GSA.load = lambda *_a, **_k: {"isabi/build/verify_y.py": {"since": "2026-12-09T10:00:00Z"}}
            bf_said["gates"] = {}
            try:
                V.feature(S, "wt/t18sa", {"build/verify_y.py": "# gate y, t18sa\n"})
                state, msg, out, ks = lane_ship(site_branch="wt/t18sa", wait_s=0)
            finally:
                RB.GSA.load = real_gsa
            check(state == "SHIPPED" and ks == ["static:syntax:site", BF] and "set aside on this PC" in out
                  and "ownGates" not in log_recs()[-1] and log_recs()[-1].get("checks") == 2,
                  f"18r a listed gate the change edits that is set aside on this PC is not run, and says so [{state}: {ks}]")
            # a lost race: checks of minutes are not run again at once by a command that does not wait
            RB._tools_lane_push = lambda _wt, _tip, *, lock_id="": ("moved", "! [rejected] main (non-fast-forward) (test)")
            try:
                V.feature(S, "wt/t18mv", {"build/verify_y.py": "# gate y, t18mv\n"})
                site_mv = mains()[1]
                state, msg, out, ks = lane_ship(site_branch="wt/t18mv", wait_s=0)
            finally:
                RB._tools_lane_push = real_push
            check(state == "WAITING" and "main moved 1 time" in msg and ks == ["static:syntax:site", BF, GATE_Y_OWN]
                  and mains()[1] == site_mv and not sandboxes(),
                  f"18r main moved under the push: with the release's own gates among the checks, no --wait means WAITING, "
                  f"not a second run [{state}: {msg[:120]} {ks}]")
            # a gate the change newly lists, and new arguments of the speed gate: the change's own, files unchanged
            bf_said["gates"] = {}
            sync_nl = (SYNC18.replace("]\nSPEED_GATE", '    ("isabi-app", "build/verify_unlisted18.mjs", "node"),\n'
                                                      '    ("isabi-app", "build/verify_notyet18.mjs", "node"),\n]\nSPEED_GATE')
                       .replace('SPEED_GATE_ARGS = ("--checks-only",)', 'SPEED_GATE_ARGS = ("--checks-only", "--nl18")'))
            V.feature(S, "wt/t18nl", {"build/sync_app.py": sync_nl})
            state, msg, out, ks = lane_ship(site_branch="wt/t18nl", wait_s=0)
            check(sync_nl.count("verify_unlisted18.mjs") == 1 and "--nl18" in sync_nl and state == "SHIPPED"
                  and ks == ["static:syntax:site", BF, "gates:isabi-app: node build/verify_unlisted18.mjs",
                             "gates:isabi-app: node build/verify_speed18.mjs --checks-only --nl18"]
                  and "this change lists build/verify_unlisted18.mjs" in out,
                  f"18r an isabi change that newly lists a gate already on isabi-app main runs it, and one that changes "
                  f"the speed gate's arguments runs it with the new ones; a newly listed gate whose script is not in the "
                  f"trees is left to the sync, which skips it [{state}: {msg[:120]} {ks}]")
            # a change that brings an isabi tool: a browser-free run that passed (almost) no gate does not pass
            site_fl = mains()[1]
            bf_said["bare"] = True
            try:
                V.feature(S, "wt/t18fl", {"build/sync_app.py": sync_nl + "# fl\n"})
                state, msg, out, ks = lane_ship(site_branch="wt/t18fl", wait_s=0)
            finally:
                bf_said["bare"] = False
            check(state == "FAILED" and ks == ["static:syntax:site", BF] and "passed 0 gates, fewer than 2" in msg
                  and mains()[1] == site_fl and not sandboxes(),
                  f"18r a change to sync_app.py whose browser-free run exits 0 having run no gate: FAILED, nothing pushed "
                  f"[{state}: {msg[:160]}]")
            # lists the lane cannot read as plain lists, though main's can: not the lane's
            line_ur, n0 = line_ids(), len(calls)
            V.feature(S, "wt/t18ur", {"build/sync_app.py": sync_nl.replace("RELEASE_GATES = [\n", "RELEASE_GATES = [*_UNIT18,\n")})
            lane_ur, out_ur = said(RB._tools_lane, S, holder="session 1", site_branch="wt/t18ur", push=True)
            check(lane_ur is None and "RELEASE_GATES cannot be read as a plain list" in out_ur and calls[n0:] == []
                  and mains()[1] == site_fl and line_ids() == line_ur and not sandboxes(),
                  f"18r a change whose RELEASE_GATES no literal reading follows is not taken by the lane, though "
                  f"SEED_RELEASE_GATES and the speed gate still read (it would know of no listed gate): nothing run or "
                  f"pushed [{lane_ur} {out_ur[-160:]}]")
            n0 = len(calls)
            V.feature(S, "wt/t18us", {"build/release_scope.py": SCOPE18.replace(
                '_X18 = ("isabi-app", "build/verify_scoped18.mjs", "node")', '_X18 = tuple(["isabi-app", "build/verify_scoped18.mjs", "node"])')})
            lane_us, out_us = said(RB._tools_lane, S, holder="session 1", site_branch="wt/t18us", push=True)
            check(lane_us is None and "release_scope.py names no gate the lane can read" in out_us and calls[n0:] == []
                  and mains()[1] == site_fl and not sandboxes(),
                  f"18r a change whose release_scope.py names its gates in a form the lane cannot read (main's it can): "
                  f"not taken [{lane_us} {out_us[-160:]}]")
            # the floor, at its edge: one pass short fails, the floor itself passes, a change with no isabi tool has none
            bf_said["only"] = {"isabi-app/build/verify_py18.py"}
            try:
                V.feature(S, "wt/t18f1", {"build/sync_app.py": sync_nl + "# f1\n"})
                state, msg, out, ks = lane_ship(site_branch="wt/t18f1", wait_s=0)
                bf_said["only"] = set(BF_FLOOR18)
                t_f2 = V.feature(S, "wt/t18f2", {"build/sync_app.py": sync_nl + "# f2\n"})
                state2, msg2, out2, ks2 = lane_ship(site_branch="wt/t18f2", wait_s=0)
                bf_said["only"] = set()
                t_f3 = V.feature(S_app, "wt/t18f3", {"build/verify_read18.mjs": "// read, f3\n"})
                state3, msg3, out3, ks3 = lane_ship(app_branch="wt/t18f3", wait_s=0)
            finally:
                bf_said["only"] = None
            check(state == "FAILED" and "passed 1 gate, fewer than 2" in msg and state2 == "SHIPPED" and mains()[1] == t_f2
                  and state3 == "SHIPPED" and BF in ks3 and mains()[0] == t_f3,
                  f"18r the floor: one pass short of it FAILED, exactly it SHIPPED; an isabi-app change with a browser-free "
                  f"run that passed nothing SHIPPED (no isabi tool, no floor) [{state} / {state2} / {state3}]")
            # a gate lead runs by name in a scoped release (release_scope.py): edited, or newly mapped
            SCOPED_OWN = "gates:isabi-app: node build/verify_scoped18.mjs"
            V.feature(S_app, "wt/t18sc", {"build/verify_scoped18.mjs": "// run by name in a scoped release, changed\n"})
            state, msg, out, ks = lane_ship(app_branch="wt/t18sc", wait_s=0)
            check(state == "SHIPPED" and ks == ["static:syntax:app", BF, SCOPED_OWN]
                  and seen_units[SCOPED_OWN].get("timeout") == RB.TOOLS_LANE_SCOPED_TIMEOUT_S
                  and seen_units[SCOPED_OWN].get("retry") is True and not seen_units[SCOPED_OWN].get("env")
                  and "scoped release" in out and log_recs()[-1].get("ownGates") == [SCOPED_OWN.removeprefix("gates:")],
                  f"18r a check lead runs by name in a scoped release, edited: it runs, as lead runs it [{state}: {ks}]")
            V.feature(S, "wt/t18sm", {"build/release_scope.py": SCOPE18 + '_Y18 = ("isabi-app", "build/verify_unlisted18b.py", "python")\n'})
            state, msg, out, ks = lane_ship(site_branch="wt/t18sm", wait_s=0)
            check(state == "SHIPPED" and ks == ["static:syntax:site", BF, "gates:isabi-app: python build/verify_unlisted18b.py"],
                  f"18r a check release_scope.py newly maps runs, its script unchanged [{state}: {msg[:120]} {ks}]")
            # a failure, a battery, a leader's sync
            t_r13 = V.feature(S, "wt/t18r13", {"build/sync_app.py": SYNC18 + "# r13\n"})
            ticket_13 = RB._ticket_path({"site": {"branch": "wt/t18r13", "sha": t_r13}})
            ticket_13.parent.mkdir(parents=True, exist_ok=True)
            ticket_13.write_text('{"v": 2}\n', encoding="utf-8")
            site_13 = mains()[1]
            fail[BF] = 1
            try:
                state, msg, out, ks = lane_ship(site_branch="wt/t18r13", wait_s=0)
            finally:
                fail.pop(BF, None)
            check(state == "FAILED" and ks == ["static:syntax:site", BF] and "nothing was pushed" in msg
                  and mains()[1] == site_13 and not ticket_13.exists() and not sandboxes(),
                  f"18r the browser-free gates fail: FAILED after one run (sync_app.py runs a failed gate again itself), "
                  f"nothing pushed, a ticket of these commits taken away [{state}: {msg[:120]}]")
            ticket_13.write_text('{"v": 2}\n', encoding="utf-8")
            bat_now = [False]

            def bat_exec(unit: dict, log: pathlib.Path, env: dict, cwd: pathlib.Path) -> int:
                if unit["key"] == BF:   # the PC goes on battery while the gates run, and one times out
                    calls.append(unit["key"])
                    bat_now[0] = True
                    return 1
                return bf_exec(unit, log, env, cwd)

            RB._lead_exec, RB._on_battery = bat_exec, (lambda: bat_now[0])
            try:
                state, msg, out, ks = lane_ship(site_branch="wt/t18r13", wait_s=0)
            finally:
                RB._lead_exec, RB._on_battery = bf_exec, real_bat
            check(state == "WAITING" and "while this PC ran on battery, so it is not counted" in msg
                  and ks == ["static:syntax:site", BF] and mains()[1] == site_13 and ticket_13.exists() and not sandboxes(),
                  f"18r the browser-free gates fail while the PC ran on battery: not counted (BATTERY, shown as WAITING), "
                  f"nothing pushed, the ticket stays [{state}: {msg[:120]}]")
            RB._inspect_leader_sync_mark = lambda *_a, **_k: ("live", {}, 0.0)
            try:
                state, msg, out, ks = lane_ship(site_branch="wt/t18r13", wait_s=0)
            finally:
                RB._inspect_leader_sync_mark = real_mark
            check(state == "WAITING" and "a release leader is running sync_app.py on this PC" in msg
                  and ks == ["static:syntax:site"] and mains()[1] == site_13 and ticket_13.exists(),
                  f"18r while a release leader runs sync_app.py on this PC the browser-free gates are not started: WAITING "
                  f"[{msg[:120]}]")
            ticket_13.unlink(missing_ok=True)
            # preflight: the same checks, nothing pushed
            V.feature(S, "wt/t18r14", {"build/_sync18b.py": "b = 14\n", "build/verify_y.py": "# gate y, t18r14\n"})
            bf_said["gates"] = {}
            site_14, n0 = mains()[1], len(calls)
            (st_p, msg_p), out_p = said(RB.preflight, S, holder="session 1", site_branch="wt/t18r14", tools_lane=True)
            check(st_p == "PASSED" and calls[n0:] == ["static:syntax:site", BF, GATE_Y_OWN] and "passed 3 checks" in msg_p
                  and mains()[1] == site_14 and not sandboxes(),
                  f"18r preflight of such a change runs the same checks and pushes nothing [{st_p}: {msg_p[:120]}]")
            # a module deleted: its import breaks every sync, so the gates run though no script is left to parse
            git(S, "fetch", "-q", "origin")
            git(S, "checkout", "-q", "-B", "wt/t18r6", "origin/main")
            git(S, "rm", "-q", "--", "build/_sync18b.py")
            git(S, "commit", "-q", "-m", "t18r6")
            git(S, "push", "-q", "-f", "origin", "wt/t18r6")
            state, msg, out, ks = lane_ship(site_branch="wt/t18r6", wait_s=0)
            check(state == "SHIPPED" and ks == [BF]
                  and "build/_sync18b.py, which a release gate, sync_app.py or release_batch.py loads or reads" in out,
                  f"18r a module that sync_app.py loads, deleted: the browser-free gates run [{state}: {msg[:120]} {ks}]")
        finally:
            RB._lead_exec = fake_exec
        outside(P, {"build/sync_app.py": None, "build/_sync18.py": None, "build/verify_post18.py": None},
                "the stand-in sync_app.py goes")

        # ------------------------------------------------------- 18ci. the tests GitHub CI runs on a push to main
        # (owner 2026-12-10, "Have the tools lane run the tests of the code it changes"): a test a push runs that loads
        # what the change touches runs in the lane first. A stand-in workflow on main; the stand-in tests are run by
        # fake_exec like every other step here.
        CI18 = ("# the stand-in of the push-to-main checks\n"
                "name: Checks\n"
                "on:\n"
                "  push:\n"
                "    branches: [main]\n"
                "  workflow_dispatch:\n"
                "jobs:\n"
                "  checks:\n"
                "    runs-on: ubuntu-latest\n"
                "    steps:\n"
                "      - uses: actions/checkout@v4\n"
                "      - name: Offline checks\n"
                "        shell: bash\n"
                "        run: |\n"
                "          set -euo pipefail\n"
                "          node --check build/verify_ci18b.mjs\n"
                "          python3 -m py_compile build/ci18_mod.py\n"
                "          python3 build/verify_ci18a.py\n"
                '          node --no-warnings build/verify_ci18b.mjs --smoke > "$RUNNER_TEMP/b.log" || { tail -n 40 '
                '"$RUNNER_TEMP/b.log"; exit 1; }\n'
                '          python3 build/verify_ci18g.py --out "$RUNNER_TEMP/g.json"\n'
                "          python3 build/verify_ci18o.py\n"
                "          python3 build/verify_ci18p.py\n"
                "          python3 build/ci18_report.py --json >/dev/null\n"
                "          python3 build/ci18_stage.py out18\n"
                "          python3 build/verify_deploy_preflight.py\n"
                "      - name: One more\n"
                "        timeout-minutes: 10\n"
                "        run: python3 build/verify_ci18c.py   # a step of its own\n"
                "      - name: Emergency deploy only\n"
                "        if: inputs.deploy\n"
                "        run: python3 build/verify_ci18d.py\n"
                "  emergency:\n"
                "    if: inputs.deploy\n"
                "    runs-on: ubuntu-latest\n"
                "    steps:\n"
                "      - run: python3 build/verify_ci18e.py\n")
        MANUAL18 = ("on: workflow_dispatch\njobs:\n  go:\n    runs-on: ubuntu-latest\n    steps:\n"
                    "    - run: python3 build/verify_ci18f.py\n")
        outside(P, {".github/workflows/ci18.yml": CI18, ".github/workflows/manual18.yml": MANUAL18,
                    "build/verify_ci18a.py": "import ci18_mod  # the tool it tests\n",
                    "build/ci18_mod.py": ("import importlib\n\nDATA = 'ci18_data.json'  # a data file it reads\n\n\n"
                                          "def later():\n    import ci18_deep\n"
                                          '    return importlib.import_module("ci18_dyn")\n'),
                    "build/ci18_data.json": '{"v": 1}\n',
                    "build/verify_ci18o.py": "o = 1\n", "build/verify_ci18p.py": "p = 1\n",
                    "build/ci18_report.py": "import ci18_rep_dep  # a read-only report CI runs\n",
                    "build/ci18_stage.py": "import ci18_rep_dep  # a tool CI runs that writes\n",
                    "build/ci18_rep_dep.py": "r = 1\n",
                    "build/ci18_deep.py": "d = 1\n", "build/ci18_dyn.py": "y = 1\n",
                    "build/verify_ci18b.mjs": "import { x } from './_ci18.mjs';\nconst named = ['python', 'build/ci18_named.py'];\n",
                    "build/_ci18.mjs": "export { y } from './ci18_js_deep.mjs';\nexport const x = 1;\n",
                    "build/ci18_js_deep.mjs": "export const y = 2;\n", "build/ci18_named.py": "n = 1\n",
                    "build/verify_ci18c.py": "import ci18_hub\n",
                    # a hub that names other files in its text only (as release_batch.py names nearly every gate)
                    "build/ci18_hub.py": "# ci18_deep.py, ci18_only_d.py and verify_ci18a.py are named here only\nh = 1\n",
                    "build/verify_ci18d.py": "import ci18_only_d\n", "build/verify_ci18e.py": "import ci18_only_d\n",
                    "build/verify_ci18f.py": "import ci18_only_d\n", "build/ci18_only_d.py": "o = 1\n",
                    "build/verify_ci18g.py": "import ci18_deep\n"}, "a stand-in CI workflow and its tests")
        GATE_CIA = "isabi: python build/verify_ci18a.py"
        GATE_CIB = "isabi: node build/verify_ci18b.mjs --smoke"
        GATE_CIC = "isabi: python build/verify_ci18c.py"
        ci_units: dict[str, dict] = {}

        def ci_exec(unit: dict, log: pathlib.Path, env: dict, cwd: pathlib.Path) -> int:
            ci_units[unit["key"]] = {**unit, "run_env": {**env, **(unit.get("env") or {})}}
            return fake_exec(unit, log, env, cwd)

        def ci_delete(branch: str, rel: str) -> None:
            git(S, "fetch", "-q", "origin")
            git(S, "checkout", "-q", "-B", branch, "origin/main")
            git(S, "rm", "-q", "--", rel)
            git(S, "commit", "-q", "-m", branch)
            git(S, "push", "-q", "-f", "origin", branch)

        RB._lead_exec = ci_exec
        try:
            t_ci1 = V.feature(S, "wt/t18ci1", {"build/ci18_deep.py": "d = 2\n"})
            state, msg, out, ks = lane_ship(site_branch="wt/t18ci1", wait_s=0)
            u_a = ci_units.get(f"gates:{GATE_CIA}") or {}
            rec = log_recs()[-1]
            check(state == "SHIPPED" and ks == ["static:syntax:site", f"gates:{GATE_CIA}"] and mains()[1] == t_ci1
                  and "GitHub CI runs it on every push to main, and it loads isabi/build/ci18_deep.py, which this change edits" in out
                  and u_a.get("ci") is True and u_a.get("retry") is True and u_a.get("timeout") == RB.TOOLS_LANE_CI_TIMEOUT_S
                  and "tl-" in str(u_a.get("run_env", {}).get("ISABI_ROOT") or "")
                  and str(u_a.get("run_env", {}).get("ISABI_APP_SRC") or "").replace("\\", "/").endswith("/isabi-app")
                  and "ISABI_SYNC_IN_PROGRESS" not in (u_a.get("env") or {})
                  and rec.get("ciTests") == [GATE_CIA] and "CI's tests" in out and not sandboxes(),
                  f"18ci a tool that a CI test loads (through a module it imports, by a lazy import) is changed: that test "
                  f"runs in the lane before the push, from the lane's trees, for its own limit and once more after a "
                  f"failure; the batch log names it [{state}: {msg[:120]} {ks}]")
            check("verify_ci18g.py" in out and "cannot run it as written" in out
                  and not any("verify_ci18g" in k for k in ks) and not any("verify_ci18c" in k for k in ks)
                  and not any(x in k for k in ks for x in ("verify_ci18d", "verify_ci18e", "verify_ci18f")),
                  f"18ci and not: a test whose arguments are the runner's shell's (said, not run), a test whose module "
                  f"names the file in its text only, a step or job with `if:` (the emergency deploy's), a workflow that "
                  f"does not run on push {ks}")
            picked: dict[str, list[str]] = {}
            for br, repo_c, files in (("wt/t18ci2", S, {"build/_ci18.mjs": "export { y } from './ci18_js_deep.mjs';\nexport const x = 2;\n"}),
                                      ("wt/t18ci3", S, {"build/ci18_named.py": "n = 2\n"}),
                                      ("wt/t18ci4", S, {"build/verify_ci18c.py": "import ci18_hub  # edited\n"}),
                                      ("wt/t18ci5", S, {"build/ci18_hub.py": "h = 2\n"}),
                                      ("wt/t18ci6", S, {"build/tool18ci_none.py": "t = 1\n"}),
                                      ("wt/t18ci7", S, {"build/ci18_only_d.py": "o = 2\n"}),
                                      ("wt/t18ci8", S, {"build/ci18_dyn.py": "y = 2\n"}),
                                      ("wt/t18ci9", S, {"build/ci18_js_deep.mjs": "export const y = 3;\n"}),
                                      ("wt/t18ci10", S_app, {"build/_ci18.mjs": "// isabi-app's own, of the same name\n"}),
                                      ("wt/t18ci11", S, {"build/ci18_data.json": '{"v": 2}\n'})):
                V.feature(repo_c, br, files)
                st_c, _m_c, _o_c, k_c = lane_ship(wait_s=0, **({"app_branch": br} if repo_c == S_app else {"site_branch": br}))
                picked[br] = [st_c, *(k.removeprefix("gates:") for k in k_c if k.startswith("gates:"))]
            check(picked == {"wt/t18ci2": ["SHIPPED", GATE_CIB], "wt/t18ci3": ["SHIPPED", GATE_CIB],
                             "wt/t18ci4": ["SHIPPED", GATE_CIC], "wt/t18ci5": ["SHIPPED", GATE_CIC],
                             "wt/t18ci6": ["SHIPPED"], "wt/t18ci7": ["SHIPPED"], "wt/t18ci8": ["SHIPPED", GATE_CIA],
                             "wt/t18ci9": ["SHIPPED", GATE_CIB], "wt/t18ci10": ["SHIPPED"],
                             "wt/t18ci11": ["SHIPPED", GATE_CIA]},
                  f"18ci which CI test runs: the one a JavaScript helper it imports is changed in (with CI's own arguments, "
                  f"not the shell's redirection), the one whose own text names the file, the test itself, the module it "
                  f"imports, a module loaded by import_module at depth, a file a helper imports, a data file a module it "
                  f"imports names; none for a tool no CI test loads, nor for one only an emergency or manual step loads, "
                  f"nor for an isabi-app file that shares an isabi file's name (CI checks out isabi alone) {picked}")
            V.feature(S, "wt/t18cin", {"build/ci18_deep.py": "d = 3\n"})
            state, msg, out, ks = lane_ship(site_branch="wt/t18cin", gates=[GATE_CIA], wait_s=0)
            u_n = ci_units.get(f"gates:{GATE_CIA}") or {}
            check(state == "SHIPPED" and ks == ["static:syntax:site", f"gates:{GATE_CIA}"]
                  and log_recs()[-1].get("ciTests") == [GATE_CIA] and u_n.get("timeout") == 3600
                  and "tl-" in str(u_n.get("run_env", {}).get("ISABI_ROOT") or "") and not u_n.get("browser_free_key"),
                  f"18ci a CI test the session also names runs once, as named (its 3600 s), with CI's ISABI_ROOT on the "
                  f"lane's trees [{state}: {ks}]")
            # CI's commands that are no check: a read-only one the lane knows runs; any other is named, not run.
            saved_runs = RB._TOOLS_LANE_CI_TOOL_RUNS
            RB._TOOLS_LANE_CI_TOOL_RUNS = {**saved_runs, ("build/ci18_report.py", ("--json",)): ("ISABI_TIER_SHADOW_LOG",)}
            try:
                V.feature(S, "wt/t18cit", {"build/ci18_rep_dep.py": "r = 2\n"})
                state, msg, out, ks = lane_ship(site_branch="wt/t18cit", wait_s=0)
            finally:
                RB._TOOLS_LANE_CI_TOOL_RUNS = saved_runs
            u_t = ci_units.get("ci:isabi: python build/ci18_report.py --json") or {}
            shadow_t = str((u_t.get("run_env") or {}).get("ISABI_TIER_SHADOW_LOG") or "")
            check(state == "SHIPPED" and ks == ["static:syntax:site", "ci:isabi: python build/ci18_report.py --json"]
                  and u_t.get("argv", [])[1:] == ["build/ci18_report.py", "--json"] and "tl-" in str(u_t.get("cwd") or "")
                  and "ci-tool-reads-nothing-of-this-pc" in shadow_t and not pathlib.Path(shadow_t).exists()
                  and "build/ci18_stage.py out18" in out and "it is a tool, not a check" in out
                  and log_recs()[-1].get("ciTests") == ["isabi: python build/ci18_report.py --json"],
                  f"18ci a read-only tool CI runs on push runs in the lane from its own command (no stand-in --json "
                  f"redirection), what it would read of this PC pointed at a path that is not there, as on CI's runner; "
                  f"a tool that may write is named, not run [{state}: {ks}]")
            site_cf = mains()[1]
            t_cf = V.feature(S, "wt/t18cif", {"build/ci18_deep.py": "d = 4\n"})
            ticket_cf = RB._ticket_path({"site": {"branch": "wt/t18cif", "sha": t_cf}})
            ticket_cf.parent.mkdir(parents=True, exist_ok=True)
            ticket_cf.write_text('{"v": 2}\n', encoding="utf-8")
            fail["verify_ci18a"] = 2
            try:
                state, msg, out, ks = lane_ship(site_branch="wt/t18cif", wait_s=0)
            finally:
                fail.pop("verify_ci18a", None)
            check(state == "FAILED" and ks == ["static:syntax:site", f"gates:{GATE_CIA}", f"gates:{GATE_CIA}"]
                  and "nothing was pushed" in msg and mains()[1] == site_cf and not ticket_cf.exists() and not sandboxes(),
                  f"18ci a CI test that fails twice: FAILED, nothing pushed, a ticket of the same commits taken away; the "
                  f"broken tool never reaches main [{state}: {msg[:160]} {ks}]")
            site_cd = mains()[1]
            ci_delete("wt/t18cie", "build/verify_ci18c.py")
            state, msg, out, ks = lane_ship(site_branch="wt/t18cie", wait_s=0)
            check(state == "FAILED" and "is not in this batch" in msg and mains()[1] == site_cd
                  and "this change deletes it (CI would fail on main without it)" in out,
                  f"18ci a change that deletes a test CI runs: FAILED, nothing pushed [{state}: {msg[:160]}]")
            ci_delete("wt/t18cid", "build/ci18_deep.py")
            state, msg, out, ks = lane_ship(site_branch="wt/t18cid", wait_s=0)
            check(state == "SHIPPED" and ks == [f"gates:{GATE_CIA}"]
                  and "it loads isabi/build/ci18_deep.py, which this change deletes" in out,
                  f"18ci a module a CI test imports, deleted: that test runs (by the module's name), no script left to "
                  f"parse [{state}: {msg[:120]} {ks}]")
            # A CI test that is also a release gate the change edits (b.): one run. One the release runs only after a
            # sync is run as CI runs it, right after the push; the other as the release runs it, both marks kept.
            outside(P, {"build/sync_app.py": ('RELEASE_GATES = [\n    ("isabi", "build/verify_ci18o.py", "python"),\n'
                                              '    ("isabi", "build/verify_ci18p.py", "python"),\n]\n'
                                              'POST_SYNC_ONLY_GATES = (("isabi", "build/verify_ci18p.py"),)\n')},
                    "a stand-in sync_app.py that lists two of the CI tests")
            GATE_CIO, GATE_CIP = "isabi: python build/verify_ci18o.py", "isabi: python build/verify_ci18p.py"
            V.feature(S, "wt/t18cip", {"build/verify_ci18p.py": "p = 2\n"})
            state, msg, out, ks = lane_ship(site_branch="wt/t18cip", wait_s=0)
            u_p = ci_units.get(f"gates:{GATE_CIP}") or {}
            rec = log_recs()[-1]
            check(state == "SHIPPED" and ks == ["static:syntax:site", f"gates:{GATE_CIP}"]
                  and "its first run is the next release's sync" not in out
                  and "ISABI_SYNC_IN_PROGRESS" not in (u_p.get("run_env") or {})
                  and rec.get("ciTests") == [GATE_CIP] and rec.get("ownGates") == [GATE_CIP],
                  f"18ci a gate the release runs only after a sync, edited, that CI runs on every push: CI's run takes "
                  f"its place, as CI runs it (no sync flag) [{state}: {msg[:120]} {ks}]")
            site_pf = mains()[1]
            V.feature(S, "wt/t18cipf", {"build/verify_ci18p.py": "p = 3\n"})
            fail["verify_ci18p"] = 2
            try:
                state, msg, out, ks = lane_ship(site_branch="wt/t18cipf", wait_s=0)
            finally:
                fail.pop("verify_ci18p", None)
            check(state == "FAILED" and "reads app/, which only a sync writes" in msg and "--no-tools-lane" in msg
                  and mains()[1] == site_pf,
                  f"18ci such a gate failing in the lane: FAILED, nothing pushed, and the message says the line (where a "
                  f"sync runs first) is the way for a change that needs its own sync [{state}: {msg[-220:]}]")
            V.feature(S, "wt/t18cio", {"build/verify_ci18o.py": "o = 2\n"})
            state, msg, out, ks = lane_ship(site_branch="wt/t18cio", wait_s=0)
            u_o = ci_units.get(f"gates:{GATE_CIO}") or {}
            rec = log_recs()[-1]
            check(state == "SHIPPED" and ks == ["static:syntax:site", f"gates:{GATE_CIO}"]
                  and u_o.get("own") is True and u_o.get("ci") is True
                  and u_o.get("timeout") == max(RB.LEAD_GATE_TIMEOUT_S, RB.TOOLS_LANE_CI_TIMEOUT_S)
                  and (u_o.get("run_env") or {}).get("ISABI_SYNC_IN_PROGRESS") == "1"
                  and rec.get("ciTests") == [GATE_CIO] and rec.get("ownGates") == [GATE_CIO],
                  f"18ci a listed release gate, edited, that CI also runs: once, as the release runs it, the longer limit, "
                  f"counted in both lists [{state}: {ks}]")
            # A STATIC_GATES command CI also runs: not run twice while it is there; deleted, it fails (the static step
            # leaves a missing script out, and CI would fail on main without it).
            SG18 = "static:isabi/build/verify_deploy_preflight.py"
            outside(P, {"build/verify_deploy_preflight.py": "# a stand-in of a static gate CI also runs\n"},
                    "a stand-in static gate")
            V.feature(S, "wt/t18cis0", {"build/verify_deploy_preflight.py": "# edited\n"})
            state, msg, out, ks = lane_ship(site_branch="wt/t18cis0", wait_s=0)
            check(state == "SHIPPED" and ks == [SG18, "static:syntax:site"],
                  f"18ci a static gate CI also runs, edited: it runs once, in the static step [{state}: {ks}]")
            site_sg = mains()[1]
            ci_delete("wt/t18cis", "build/verify_deploy_preflight.py")
            state, msg, out, ks = lane_ship(site_branch="wt/t18cis", wait_s=0)
            check(state == "FAILED" and "is not in this batch" in msg and mains()[1] == site_sg
                  and "this change deletes it (CI would fail on main without it)" in out,
                  f"18ci a static gate CI also runs, deleted: FAILED, nothing pushed [{state}: {msg[:160]} {ks}]")
        finally:
            RB._lead_exec = fake_exec
        outside(P, {".github/workflows/ci18.yml": None, ".github/workflows/manual18.yml": None, "build/sync_app.py": None,
                    "build/verify_deploy_preflight.py": None},
                "the stand-in CI workflows, sync_app.py and static gate go")
        # How a workflow is read, layouts the stand-in above does not use; and a walk cut short.
        wf_dir = tmp / "ci18wf"
        put(wf_dir / ".github" / "workflows" / "a.yml",
            "on: [push, workflow_dispatch]\njobs:\n  a:\n    steps:\n    - name: flat list\n      run: |\n"
            "        python3 build/verify_flat18.py   # a comment\n        python3 -m py_compile build/verify_pyc18.py\n"
            "        node --check build/verify_chk18.mjs\n        python3 build/tool_not_a_check18.py\n"
            "        python3 build/verify_fd18.py 2>&1 | tee fd.log\n        python3 -X utf8 build/verify_xf18.py\n"
            "        FOO=1 python3 build/verify_env18.py\n        node --experimental-vm-modules build/verify_vm18.mjs\n"
            "        python3 ./build/verify_dot18.py\n")
        put(wf_dir / ".github" / "workflows" / "b.yaml",
            '"on":\n  push:\njobs:\n  b:\n    runs-on: x\n    steps:\n      - run: node build/verify_q18.mjs --x=1\n'
            '      - run: "python3 build/verify_qr18.py"\n')
        put(wf_dir / ".github" / "workflows" / "c.yml",
            "on:\n  pull_request:\njobs:\n  c:\n    steps:\n      - run: python3 build/verify_pr18.py\n")
        put(wf_dir / ".github" / "workflows" / "d.txt", "on: push\njobs:\n  d:\n    steps:\n      - run: python3 build/verify_txt18.py\n")
        ci_read = RB._tools_lane_ci_tests(wf_dir)
        check(ci_read == [("build/verify_flat18.py", "python", (), False, True),
                          ("build/tool_not_a_check18.py", "python", (), False, False),
                          ("build/verify_fd18.py", "python", (), False, True),
                          ("build/verify_xf18.py", "python", (), False, True),
                          ("build/verify_env18.py", "python", (), True, True),
                          ("build/verify_vm18.mjs", "node", (), True, True),
                          ("build/verify_dot18.py", "python", (), False, True),
                          ("build/verify_q18.mjs", "node", ("--x=1",), False, True),
                          ("build/verify_qr18.py", "python", (), False, True)],
              f"18ci a workflow is read with a step list at the indent of `steps:`, `on:` inline or quoted, a quoted "
              f"run; a shell comment and a file descriptor before a redirection are no arguments; a flag may take a "
              f"value (only a harmless one runs as written); a VAR=x before the command is the shell's; ./build/ is "
              f"build/; py_compile and node --check run no script; a script "
              f"that is no check is read as a tool; a pull-request-only workflow and a file that is no workflow are not "
              f"read {ci_read}")
        put(wf_dir / "build" / "verify_cap18.py", "import cap18_a\n")
        put(wf_dir / "build" / "cap18_a.py", "import cap18_b\n")
        put(wf_dir / "build" / "cap18_b.py", "b = 1\n")
        put(wf_dir / "build" / "other18.py", "o = 1\n")
        put(wf_dir / ".github" / "workflows" / "a.yml", "on: push\njobs:\n  a:\n    steps:\n      - run: python3 build/verify_cap18.py\n")
        for gone in ("b.yaml", "c.yml", "d.txt"):
            (wf_dir / ".github" / "workflows" / gone).unlink()
        git(wf_dir, "init", "-q")
        git(wf_dir, "add", "-A")
        plan_other = {"site": {"changes": [{"path": "build/other18.py", "oid": "x"}]}}
        plan_deep = {"site": {"changes": [{"path": "build/cap18_b.py", "oid": "x"}]}}
        not_cut = [u["gate"] for u in RB._tools_lane_ci_units(plan_other, wf_dir, wf_dir)]
        deep_ok = [u["gate"] for u in RB._tools_lane_ci_units(plan_deep, wf_dir, wf_dir)]
        saved_max = RB._TOOLS_LANE_REACH_MAX
        RB._TOOLS_LANE_REACH_MAX = 2
        try:
            cut = RB._tools_lane_ci_units(plan_other, wf_dir, wf_dir)
        finally:
            RB._TOOLS_LANE_REACH_MAX = saved_max
        check(not_cut == [] and deep_ok == ["isabi: python build/verify_cap18.py"]
              and [u["gate"] for u in cut] == ["isabi: python build/verify_cap18.py"]
              and "loads more files than the lane follows" in cut[0]["why"],
              f"18ci a test whose walk stops at the lane's limit counts as loading every change (it runs) "
              f"{not_cut} {deep_ok} {[u['why'][:80] for u in cut]}")
        # the lists, read from files that are not all there or do not parse
        lists_dir = tmp / "lists18"
        put(lists_dir / "build" / "sync_app.py", "RELEASE_GATES = [\n")
        git(lists_dir, "init", "-q")
        git(lists_dir, "add", "-A")
        lists_bad = RB._tools_lane_sync_lists(lists_dir)
        put(lists_dir / "build" / "sync_app.py", 'RELEASE_GATES = [("isabi", "build/verify_z.py", "python")]\n'
                                                  'RELEASE_GATES = [("isabi", "build/verify_w.py", "python"), 7]\n')
        for rel18, body18 in (("build/verify_w.py", "from . import rel18\nimport helper18, os.path as p\nopen('data18.json')\n"),
                              ("build/helper18.py", "def later():\n    from deep18 import x\n"), ("build/deep18.py", "x = 1\n"),
                              ("build/data18.json", "{}\n"), ("build/rel18.py", "r = 1\n"), ("build/verify_z.py", "# z\n")):
            put(lists_dir / rel18, body18)
        git(lists_dir, "add", "-A")
        lists_last = RB._tools_lane_sync_lists(lists_dir)
        reach18 = {rel for _repo, rel in lists_last["reached"]}
        boot18 = RB._tools_lane_own_gates({"app": {"changes": [{"path": "build/verify_boot_saved_scope.mjs", "oid": "x"}]}},
                                          lists_last, lists_dir, lists_dir)
        check([(u["gate"], u["retry"], u["timeout"]) for u in boot18]
              == [("isabi-app: node build/verify_boot_saved_scope.mjs", True, RB.MAIN_SUITE_TIMEOUT_S["build/verify_boot_saved_scope.mjs"])]
              and RB.MAIN_SUITE_TIMEOUT_S["build/verify_boot_saved_scope.mjs"] == 1800,
              f"18r the boot suite, edited, runs for lead's own limit for it and once more {boot18}")
        check(not any(RB._TOOLS_LANE_SCAN_RE.search((BUILD / f).read_bytes())
                      for f in ("release_batch.py", "sync_app.py", "verify_release_catch_up.py")),
              "18r neither the release tools nor this gate read as a gate that lists build/ files (a pattern quoted in "
              "their text would send every unlisted check of isabi through the browser-free run)")
        check(lists_bad["gates"] == [] and RB._tools_lane_reaches_sync(
                  {"site": {"changes": [{"path": "build/sync_app.py", "oid": "x"}]}}, lists_bad) == "it changes build/sync_app.py"
              and lists_last["gates"] == [("isabi", "build/verify_w.py", "python", ())]
              and {"build/verify_w.py", "build/helper18.py", "build/deep18.py", "build/data18.json"} <= reach18
              and "build/rel18.py" not in reach18
              and not RB._tools_lane_own_gates(
                  {"site": {"changes": [{"path": "build/verify_w.py", "oid": ""}]}}, lists_last, lists_dir, lists_dir),
              f"18r the lists: a sync_app.py that does not parse lists nothing (a change to it still runs the browser-free "
              f"gates by its name); the last assignment counts, as when it runs; what a gate imports (a lazy import too, "
              f"at any depth) and reads is reached, a relative import names no build/ module; a listed gate the change "
              f"deletes runs nowhere {sorted(reach18)}")

        src_rb = (BUILD / "release_batch.py").read_text(encoding="utf-8")
        check(src_rb.count("tools_lane=not args.no_tools_lane") == 2
              and "lane = None if args.no_tools_lane else _tools_lane(cwd, holder=args.holder" in src_rb
              and src_rb.count("_add_tools_lane_arg(") == 3,
              "18 the commands ask for the lane by themselves: ship, preflight and join, each with --no-tools-lane")

        # ------------------------------------------------------------------ 19. the overlap notes decide nothing
        # release_overlap.py writes down what a release reused and which tools pushes met a running preflight (owner
        # 2026-12-23). Each command here runs with the notes on, off, failing in every call, and missing: it must do the
        # same thing in the same order, and only the notice, `overlap` and `passReuse` may differ.
        RO = RB.RO
        notes = batch_log.with_name("isabi-release-overlap.jsonl")
        check(RO is not None and RO.log_path() == notes, f"19 the notes' own log stays beside the batch log a test names [{RO and RO.log_path()}]")
        slots19 = pf_store / RB.PREFLIGHT_HOST_SLOTS_DIRNAME
        slots19.mkdir(parents=True, exist_ok=True)
        slot19 = slots19 / f"{os.getpid()}-19.json"

        class _Broken:
            """Notes that are on and fail whatever is asked of them."""
            def __getattr__(self, name: str):
                if name == "on":
                    return lambda: True
                raise RuntimeError(f"broken notes: {name}")

        MODES = {"on": RO, "off": RO, "failing": _Broken(), "missing": None}
        slept: list[float] = []
        sleep19 = RB._sleep

        def counted_sleep(secs: float) -> None:
            slept.append(secs)
            sleep19(secs)

        def noted(mode: str, fn):
            """fn() with the notes in `mode`: its answer, how often it slept, and every file it left in the stores."""
            RB.RO, RB._sleep = MODES[mode], counted_sleep
            if mode == "off":
                os.environ[RO.ENV_OFF] = "off"
            del slept[:]
            try:
                return fn(), len(slept)
            finally:
                RB.RO, RB._sleep = RO, sleep19
                os.environ.pop(RO.ENV_OFF, None)

        def plain(value: str, *names: str) -> str:
            for n in names:
                value = value.replace(n, "~")
            return re.sub(r"\b[0-9a-f]{7,64}\b", "~", value)

        # the tools lane, while a preflight holds the host slot on this same main
        lanes19: dict[str, tuple] = {}
        for mode in MODES:
            app19, site19 = mains()
            run19 = RO.preflight_started({"app": app19, "site": site19})
            put(slot19, json.dumps({"token": "t19", "pid": os.getpid(), "state": "running", "committed": True}))
            br = f"wt/t19-{mode}"
            tip19 = V.feature(S, br, {f"build/tool19_{mode}.py": "x = 19\n"})
            slot_was, line_was = slot19.read_bytes(), line_ids()
            (state, msg, out, ks), naps = noted(mode, lambda: lane_ship(site_branch=br, gates=[GATE_Y], wait_s=0))
            rec = log_recs()[-1]
            lanes19[mode] = (state, plain(msg, br), ks, naps, mains() == (app19, tip19), line_ids() == line_was, lock_free(),
                             slot19.read_bytes() == slot_was, sandboxes(), sorted(set(rec) - {"overlap"}),
                             plain("\n".join(ln for ln in out.splitlines() if "note: a preflight" not in ln), br))
            if mode == "on":
                check(rec.get("overlap") == {"state": "read", "same": 1, "other": 0, "unclear": 0}
                      and out.count("a preflight is running on this same main") == 1 and "Nothing waits for it" in out
                      and out.index("a preflight is running") < out.rindex("pushed to main"),
                      f"19 a tools push while a preflight checks this main: said once, before the push, and on its row [{rec.get('overlap')}]")
            else:
                check("overlap" not in rec and "a preflight is running" not in out, f"19 notes {mode}: no notice and nothing on the row")
            RO.preflight_ended(run19, "PASSED")
        check(lanes19["on"][:9] == ("SHIPPED", lanes19["on"][1], ["static:syntax:site", f"gates:{GATE_Y}"], 0, True, True, True, True, []),
              f"19 it is pushed at once: no sleep, no place in line, no lock, and the slot as it was {lanes19['on'][:9]}")
        for mode in ("off", "failing", "missing"):
            check(lanes19[mode] == lanes19["on"], f"19 the tools lane does the same with the notes {mode} "
                  f"[{[a for a, b in zip(lanes19[mode], lanes19['on']) if a != b]}]")
        # join never waits for a preflight either
        V.feature(S, "wt/t19-join", {"build/tool19_join.py": "x = 1\n"})
        run19 = RO.preflight_started(dict(zip(("app", "site"), mains())))
        joined19, naps = noted("on", lambda: said(RB._tools_lane, S, holder="session 1", site_branch="wt/t19-join", push=True, wait_s=0))
        check(joined19[0][0] == "SHIPPED" and naps == 0, f"19 join's own way into the lane (no --wait) does not wait for it [{joined19[0]}]")
        RO.preflight_ended(run19, "PASSED")
        slot19.unlink()

        # a release: the sync that kept nothing says 0, not nothing
        real19 = RB._lead_exec

        def sync19(kept: int | None, ran: list[str]):
            def run(unit: dict, log: pathlib.Path, env: dict, cwd: pathlib.Path) -> int:
                rc = real19(unit, log, env, cwd)
                if unit["key"] == "sync":
                    if kept is not None:
                        put(pathlib.Path(env[RB.SYNC_TELEMETRY_ENV]), json.dumps({"syncTiers": {}, **({"keptGates": kept} if kept else {})}))
                    if ran and env.get(RB.GATE_PASSES_OUT_ENV):
                        put(pathlib.Path(env[RB.GATE_PASSES_OUT_ENV]), json.dumps({"v": 1, "clean": True, "gates": {
                            k: {"at": RL._iso(RL._now()), "secs": 1.0} for k in ran}}))
                return rc
            return run

        leads19: dict[str, tuple] = {}
        for mode in MODES:
            e19 = join(f"c19{mode}")
            RB._lead_exec = sync19(0, ["isabi/build/verify_y.py", "isabi-app/build/verify_a.mjs"])
            try:
                (state, msg, out, ks), naps = noted(mode, lambda: lead(holder="driver"))
            finally:
                RB._lead_exec = real19
            rec = log_recs()[-1]
            leads19[mode] = (state, ks, naps, V.entry(S, e19["id"]).get("state"), lock_free(), sorted(set(rec) - {"passReuse"}),
                             re.sub(r"\d+(\.\d+)*", "#", plain(msg, f"c19{mode}")))
            pr = rec.get("passReuse")
            if mode == "on":
                check(isinstance(pr, dict) and "keptGates" not in rec and pr["kept"] == 0 and pr["offered"] == 0 and pr["sync"] == "ran"
                      and pr["syncRuns"] == 1 and pr["steps"]["main"] == {"kept": 0, "ran": 3},
                      f"19 a release that reused nothing says so in numbers, where the row used to leave the count out [{pr}]")
                check(pr["repeated"] is None and pr["repeatedFresh"] is None and pr["reason"] in RO.REASONS,
                      f"19 with no preflight of its own on record, what ran again is unknown and not 0 [{pr}]")
                check(not any(w in json.dumps(pr) for w in ("session 1", "driver", "wt/", "c19on", str(tmp))),
                      "19 no holder, branch, title or path of this PC on it")
            else:
                check("passReuse" not in rec, f"19 notes {mode}: nothing added to the release's row")
        check(leads19["on"][0] == "SHIPPED" and leads19["on"][1] == FULL, f"19 the release itself went as ever {leads19['on'][:5]}")
        for mode in ("off", "failing", "missing"):
            check(leads19[mode] == leads19["on"], f"19 lead does the same with the notes {mode} "
                  f"[{[(a, b) for a, b in zip(leads19[mode], leads19['on']) if a != b]}]")
        join("c19unread")
        RB._lead_exec = sync19(None, [])
        try:
            state, msg, out, ks = lead(holder="driver")
        finally:
            RB._lead_exec = real19
        pr = log_recs()[-1].get("passReuse") or {}
        check(state == "SHIPPED" and "kept" in pr and pr["kept"] is None and pr["ran"] is None and pr["sync"] == "ran",
              f"19 a sync that left no telemetry: unknown, never a zero [{pr}]")

        # two runs of the sync under one lock; one the notes could not count; one that was then run by hand
        two19: dict[str, dict] = {}
        for how in ("again", "uncounted", "by hand"):
            if how == "by hand":   # the site alone: a sync run by hand leaves nothing to commit, so lead's record stays
                V.feature(S, "wt/c19-byhand", {"functions/c19hand.js": "// site only\n"})
                tick()
                quiet(RB.join, S, holder="session 1", summary="c19 by hand", site_branch="wt/c19-byhand")
            else:
                join(f"c19-{how}")
            RB._lead_exec = sync19(0, ["isabi/build/verify_y.py"])
            fail["sync"] = 1
            RB.RO = MODES["failing"] if how == "uncounted" else RO
            try:
                st1 = lead(holder="driver", retries=0)[0]
                RB.RO = RO
                state = lead(**({"from_step": "deploy"} if how == "by hand" else {}))[0]
            finally:
                RB._lead_exec, RB.RO = real19, RO
                fail.clear()
            two19[how] = {"st": (st1, state), **(log_recs()[-1].get("passReuse") or {})}
        nums = ("syncRuns", "offered", "kept", "ran", "repeated", "repeatedFresh")
        check(two19["again"]["st"] == ("FAILED", "SHIPPED") and [two19["again"].get(k) for k in nums[:3]] == [2, None, None]
              and two19["again"]["sync"] == "ran", f"19 a sync that ran twice under one lock is counted as two runs, and what "
              f"the second one kept is not called reused [{two19['again']}]")
        check(two19["uncounted"]["st"] == ("FAILED", "SHIPPED") and two19["uncounted"]["sync"] == "unknown"
              and [two19["uncounted"].get(k) for k in nums] == [None] * 6,
              f"19 one of two runs was not counted: what ran is unknown, not the other run's number [{two19['uncounted']}]")
        check(two19["by hand"]["st"] == ("FAILED", "SHIPPED") and two19["by hand"]["sync"] == "unknown"
              and [two19["by hand"].get(k) for k in nums] == [None] * 6,
              f"19 the sync that shipped was run by hand: the failed one before it is not reported in its place [{two19['by hand']}]")

        # 19.15.1 again, small: a full preflight passes three gates, then (second round) a tools push edits one of them
        G19 = ["isabi/build/verify_y.py", "isabi-app/build/verify_a.mjs", "isabi-app/build/verify_b.mjs"]

        def as_sync(unit: dict, log: pathlib.Path, env: dict, cwd: pathlib.Path) -> int:
            """The sync stand-in, keeping and running gates by the two files sync_app.py is given."""
            rc = real19(unit, log, env, cwd)
            if unit["key"] == "sync":
                have = (RB._read_json_file(pathlib.Path(env.get(RB.GATE_PASSES_IN_ENV) or tmp / "none")).get("gates") or {})
                ran = [g for g in G19 if g not in have]
                put(pathlib.Path(env[RB.SYNC_TELEMETRY_ENV]), json.dumps({
                    "syncTiers": {}, "gateSecsTop": dict.fromkeys([*ran, *sorted(RO.POST_SYNC)], 1.0),
                    **({"keptGates": 3 - len(ran)} if len(ran) < 3 else {})}))
                if ran:   # sync_app.py writes no list at all when it kept every gate
                    put(pathlib.Path(env[RB.GATE_PASSES_OUT_ENV]), json.dumps({"v": 1, "clean": True, "gates": {
                        g: {"at": RL._iso(RL._now()), "secs": 1.0} for g in ran}}))
            return rc

        env19 = {RB.TICKETS_ENV: "on", RB.PASSES_ENV: "on", RB.EXACT_FIRST_ENV: "on", RB.PREFLIGHT_FULL_ENV: None}
        was19 = {k: os.environ.get(k) for k in env19}
        whole19: list[dict] = []
        try:
            for k, v in env19.items():
                os.environ.pop(k, None) if v is None else os.environ.__setitem__(k, v)
            RB._lead_exec = as_sync
            for push19 in (False, True, "cut"):
                br = f"wt/w19-{push19}"
                V.feature(S_app, br, {f"js/w19{push19}.js": "w\n"})
                tick()
                st_p, msg_p = quiet(RB.preflight, S, holder="session 1", summary="w19", app_branch=br)
                e19 = quiet(RB.join, S, holder="session 1", summary="w19", app_branch=br)
                if push19 == "cut":   # the PC stops after the sync has passed one gate: only its own list is left behind
                    V.feature(S, "wt/w19-cut-tool", {"build/verify_y.py": "# gate y, stricter still\n"})
                    lane_ship(site_branch="wt/w19-cut-tool", wait_s=0)
                    tick()

                    def cut19(unit: dict, log: pathlib.Path, env: dict, cwd: pathlib.Path) -> int:
                        if unit["key"] != "sync":
                            return real19(unit, log, env, cwd)
                        put(pathlib.Path(env[RB.GATE_PASSES_OUT_ENV]), json.dumps({"v": 1, "clean": True, "gates": {
                            G19[0]: {"at": RL._iso(RL._now()), "secs": 1.0}}}))
                        raise KeyboardInterrupt
                    RB._lead_exec = cut19
                    try:
                        lead(holder="driver")
                        cut_how = "no interrupt"
                    except KeyboardInterrupt:
                        cut_how = "cut off"
                    finally:
                        RB._lead_exec = as_sync
                elif push19:
                    V.feature(S, "wt/w19-tool", {"build/verify_y.py": "# gate y, stricter\n"})
                    lane_ship(site_branch="wt/w19-tool", wait_s=0)
                tick()
                state, msg, out, ks = lead(holder="driver")
                rec = log_recs()[-1]
                whole19.append({"st": (st_p, state, V.entry(S, e19["id"]).get("state")), **(rec.get("passReuse") or {}), "why": msg_p[:120]})
        finally:
            RB._lead_exec = real19
            for k, v in was19.items():
                os.environ.pop(k, None) if v is None else os.environ.__setitem__(k, v)
        still, moved19, cut = whole19
        check(cut_how == "cut off" and cut["st"] == ("PASSED", "SHIPPED", "shipped") and cut.get("sync") == "unknown"
              and [cut.get(k) for k in nums] == [None] * 6 and cut["gained"]["site"]["paths"] == ["build/verify_y.py"],
              f"19 a sync cut off half way, then lead again: no count of this release is known, though the second run kept what "
              f"the first one had passed [{cut_how}: {cut}]")
        check(still["st"] == ("PASSED", "SHIPPED", "shipped") and still.get("reason") == "exact" and still.get("sync") == "ran"
              and [still.get(k) for k in ("offered", "kept", "ran", "repeated", "repeatedFresh")] == [3, 3, 0, 0, 0]
              and [still["gained"][k]["kind"] for k in ("site", "app")] == ["none", "none"] and still["steps"]["main"] == {"kept": 3, "ran": 0},
              f"19 main stood still: three passes offered, three kept, nothing ran again, each a proven number [{still}]")
        check(moved19["st"] == ("PASSED", "SHIPPED", "shipped") and moved19.get("reason") == "transferred"
              and [moved19.get(k) for k in ("offered", "kept", "ran", "repeated", "repeatedFresh")] == [2, 2, 1, 1, 1]
              and moved19["gained"]["site"] == {"kind": "build_only", "files": 1, "paths": ["build/verify_y.py"]}
              and moved19["gained"]["app"]["kind"] == "none",
              f"19 a tools push between the preflight and the lock: which file moved, and the one gate that ran again [{moved19}]")

        # a preflight: its window on this main, and the same ticket with or without the notes
        pfs19: dict[str, tuple] = {}
        for mode in MODES:
            br = f"wt/p19-{mode}"
            tip19 = V.feature(S_app, br, {f"js/p19{mode}.js": "p\n"})
            n_rows, n0 = len(RO.read_rows()["rows"]), len(calls)
            before19 = dict(zip(("app", "site"), mains()))
            tick()
            ((state, msg), out), naps = noted(mode, lambda: said(RB.preflight, S, holder="session 1", summary="p19", app_branch=br))
            tk = RB._read_json_file(RB._ticket_path({"app": {"branch": br, "sha": tip19}}))
            new = RO.read_rows()["rows"][n_rows:]
            pfs19[mode] = (state, plain(msg, br), calls[n0:], naps, sorted(tk), tk.get("main") == before19, tk.get("level"))
            if mode == "on":
                check([r["event"] for r in new] == ["preflight_started", "preflight_ended"] and new[0]["base"] == before19
                      and new[0]["run"] == new[1]["run"] and new[1]["result"] == state and new[0]["pid"] == os.getpid()
                      and set(new[0]) == {"v", "event", "run", "pid", "base", "at"} and set(new[1]) == {"v", "event", "run", "result", "at"},
                      f"19 a preflight writes the main it checks, its start, its end and its result, and nothing else [{state}: {new}]")
            else:
                check(not new, f"19 notes {mode}: a preflight writes nothing")
        for mode in ("off", "failing", "missing"):
            check(pfs19[mode] == pfs19["on"], f"19 a preflight does the same with the notes {mode} "
                  f"[{[(a, b) for a, b in zip(pfs19[mode], pfs19['on']) if a != b]}]")
        n_rows = len(RO.read_rows()["rows"])
        V.feature(S_app, "wt/p19-red", {"js/p19red.js": "p\n"})
        fail["main:desktop"] = 2
        (state, _m), _o = said(RB.preflight, S, holder="session 1", summary="p19 red", app_branch="wt/p19-red")
        fail.clear()
        new = RO.read_rows()["rows"][n_rows:]
        check(state == "FAILED" and [r.get("result") for r in new] == [None, "FAILED"],
              f"19 a preflight that fails is on record too (a replay of 22 December could not see them) [{state}: {new}]")
        n_rows = len(RO.read_rows()["rows"])
        V.feature(S_app, "wt/p19-moved", {"js/p19moved.js": "p\n"})
        real_acq19, old19 = RB._acquire_host_preflight_slot, dict(zip(("app", "site"), mains()))

        @contextlib.contextmanager
        def moved_acq19(*a, **k):
            outside(P, {"build/tool19_moved.py": "m = 1\n"}, "main moves while it waits for the slot")
            with real_acq19(*a, **k) as got:
                yield got
        RB._acquire_host_preflight_slot = moved_acq19
        try:
            (state, _m), _o = said(RB.preflight, S, holder="session 1", summary="p19 moved", app_branch="wt/p19-moved")
        finally:
            RB._acquire_host_preflight_slot = real_acq19
        new, now19 = RO.read_rows()["rows"][n_rows:], dict(zip(("app", "site"), mains()))
        check(state == "PASSED" and now19 != old19 and [r["event"] for r in new] == ["preflight_started", "preflight_ended"]
              and new[0]["base"] == now19, f"19 main moved while it waited for the host slot: the main it then checked is the one on record [{state}: {new}]")
        n_rows = len(RO.read_rows()["rows"])
        V.feature(S_app, "wt/p19-stop", {"js/p19stop.js": "p\n"})

        def stopped19(*_a, **_k):
            raise KeyboardInterrupt
        RB._lead_exec = stopped19
        try:
            said(RB.preflight, S, holder="session 1", summary="p19 stop", app_branch="wt/p19-stop")
            stop19 = "no interrupt"
        except KeyboardInterrupt:
            stop19 = "interrupted"
        finally:
            RB._lead_exec = real19
        new = RO.read_rows()["rows"][n_rows:]
        check(stop19 == "interrupted" and [r.get("result") for r in new] in ([None, "ERROR"], []),
              f"19 a preflight stopped by hand still stops, and its window ends as an error [{stop19}: {new}]")

        # the module's own rules (written from its contract by another session), and nothing that could decide
        r19 = subprocess.run([sys.executable, "-B", str(BUILD / "verify_release_overlap.py")], capture_output=True, text=True,
                             encoding="utf-8", errors="replace", timeout=600, stdin=subprocess.DEVNULL)
        check(r19.returncode == 0 and "passed" in r19.stdout, f"19 verify_release_overlap.py passes [{(r19.stdout + r19.stderr).strip()[-300:]}]")
        src_ro = (BUILD / "release_overlap.py").read_text(encoding="utf-8")
        code_rb = "\n".join(ln.split("  # ")[0] for ln in (BUILD / "release_batch.py").read_text(encoding="utf-8").splitlines())
        check("release_batch" not in re.findall(r"^\s*(?:import|from) (\w+)", src_ro, re.M)
              and len(re.findall(r"\bRO\.\w+", code_rb)) == code_rb.count("lambda: RO.") + 2
              and not re.search(r"\b(?:if|while|elif)\b[^\n]*\b(?:met|reuse_note|pf_run)\b(?! *:)", code_rb.replace("if reuse_note:", "").replace("if met else", "")),
              "19 every call goes through _overlap_note, and no test of the runner reads what the notes answer")

        # ------------------------------------------------------------------ 14. wiring
        wf = (BUILD.parent / ".github" / "workflows" / "deploy.yml").read_text(encoding="utf-8")
        check("python3 build/verify_release_catch_up.py" in wf, "14 the push-to-main workflow runs this gate")
        src = (BUILD / "release_batch.py").read_text(encoding="utf-8")
        check('if key in ("deploy", "push:app", "push:site")' in src and "main_moved(key, lock)" in src,
              "14 lead reads the main before the deploy and before each push")
        give_at = src.find("gave, moved_note = _give_back_moved(cwd, res, say=say)")
        check(0 < give_at < src.find("post_commit_reruns < POST_COMMIT_RERUNS_PER_BATCH"),
              "14 drive gives a stopped batch back before it would run the deploy step on to no purpose")
        check('elif args.cmd == "abort":\n            abort_by_hand(cwd)' in src,
              "14 release_batch.py abort is a person's abort: it clears drive's count of give-backs")
    finally:
        RB._lead_exec, RB._sleep, RB._mono, RB._fetch_main = real_exec, real_sleep, real_mono, real_fetch
        RB._spawn_lead = real_spawn
        for k, v in saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        shutil.rmtree(tmp, ignore_errors=True)

    return _summary()


def _summary(what: str = "") -> int:
    failed = [n for ok, n in V.RESULTS if not ok]
    print(f"\nverify_release_catch_up{what}: {len(V.RESULTS) - len(failed)}/{len(V.RESULTS)} checks passed")
    for n in failed:
        print(f"FAILED: {n}")
    return 1 if failed else 0


NATIVE_SLICE_FLAG = "--native-slice"


def _run() -> int:
    """On Windows with THEO-Linux: the plan cases here (real git in Windows working trees, about a minute), then the
    whole gate in THEO-Linux (ten minutes of git on Windows otherwise). Either part failing fails the gate."""
    if NATIVE_SLICE_FLAG in sys.argv[1:]:
        return main(native_slice=True)
    if not WF.wsl_fast_enabled():
        maybe_reexec_in_wsl(__file__, "__main__")
        return main()
    rc_native = main(native_slice=True)
    del V.RESULTS[:]
    print("\n[verify_release_catch_up] native slice done on Windows; the whole gate now runs in THEO-Linux", flush=True)
    wsl_rc: int | None = None
    try:
        maybe_reexec_in_wsl(__file__, "__main__")
    except SystemExit as exc:
        if exc.code == 130:   # noqa: PLR2004
            raise   # Ctrl-C while it ran in THEO-Linux
        wsl_rc = exc.code if isinstance(exc.code, int) else 1
        if not isinstance(exc.code, int):
            print(f"FAILED: the gate could not run in THEO-Linux - {exc.code}")
    if wsl_rc is None:   # it ran nowhere (the script was not reachable inside WSL2): the whole gate here
        return 1 if (rc_native or main()) else 0
    print(f"\nverify_release_catch_up: native slice on Windows {'passed' if rc_native == 0 else 'FAILED'}; the whole gate "
          f"in THEO-Linux {'passed' if wsl_rc == 0 else f'FAILED (exit {wsl_rc})'}")
    return 1 if (rc_native or wsl_rc) else 0


if __name__ == "__main__":
    sys.exit(_run())
