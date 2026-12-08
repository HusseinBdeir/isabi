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
            *V.IDENT)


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
    v, why, info, b, a = case("site", {"build/verify_a.mjs": "// a3\n"})
    check(v == "blocked" and a == b and "isabi main gained 1 commit(s) while this batch was led" in why,
          "13 isabi: not even a gate script is carried (the deploy step runs one of isabi's checks to judge the deploy)")
    v, why, info, b, a = case("site", {"build/release_batch.py": "# tool 2\n"})
    check(v == "blocked" and a == b and "isabi main gained 1 commit(s)" in why, "13 isabi: the release tools themselves are never carried")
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
          "13 the deploy command runs isabi's build/verify_live_parity.mjs to judge a deploy: that is why isabi is never carried")


def main(native_slice: bool = False) -> int:  # noqa: PLR0915
    tmp = pathlib.Path(tempfile.mkdtemp(prefix="isabi-release-catch-up-"))
    saved = {k: os.environ.get(k) for k in ENV_KEYS}
    for k in ("ISABI_RELEASE_LOCK", "ISABI_RELEASE_BACKEND", "ISABI_RELEASE_API_URL", RB.MAX_BATCH_ENV, RB.LEAD_RESULT_ENV,
              RB.CATCH_UP_ENV, RB.MOVED_BACK_ENV):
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
                          ("functions/api.js", V.API_JS), ("build/verify_y.py", "# gate y\n"), ("build/_lanes.py", "# lanes\n")):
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
                try:   # the real deploy command exits 2 when the commit does not hold main; nothing goes live
                    quiet(RL.claim_deploy, cwd, git(cwd, "rev-parse", "HEAD"), "pages-only deploy")
                    os.environ[V.LIVE] = RB.shell_ver_of((cwd / "app" / "sw.js").read_bytes())
                except RL.LockError as exc:
                    log.write_text(f"ERROR: {exc}\n", encoding="utf-8")
                    rc = 2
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

        # ------------------------------------------------------------------ 4. isabi is never carried: before the deploy
        e4 = join("c4")
        live_before = os.environ[V.LIVE]
        hooks["before:sync"] = lambda: outside(P, {"build/verify_y.py": "# gate y, new\n"})
        state, msg, out, ks = lead(holder="driver")
        lock4 = RL.read_remote_lock(S)[1]
        check(state == "FAILED" and ks == FULL[:4] and "isabi main is never merged into a batch being led" in msg
              and "its bundle is not live" in msg and "release_batch.py abort" in msg and os.environ[V.LIVE] == live_before
              and not RL.last_deploy(lock4) and RL.held_by_me(lock4, D) and "merged into the batch" not in out,
              "4 a check pushed to isabi main before the deploy: never merged; the batch stops before the deploy, nothing live")
        quiet(RB.abort, D)
        state, msg, out, ks = lead(holder="driver")
        _a, site_tip = mains()
        check(state == "SHIPPED" and ks == FULL and shown(seed, f"{site_tip}:build/verify_y.py") == "# gate y, new\n"
              and V.entry(S, e4["id"]).get("state") == "shipped" and lock_free(),
              "4 given back to the line and led again, it ships on isabi main as it is now")

        # ------------------------------------------------------------------ 4b. both mains moved before the deploy
        e4b = join("c4b")
        hooks["before:sync"] = lambda: (outside(P, {"build/verify_y.py": "# gate y, newer\n"}),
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

        # ------------------------------------------------------------------ 5. isabi is never carried: after the deploy
        e5 = join("c5")
        hooks["after:deploy"] = lambda: outside(P, {"build/check_z.py": "# check z\n"})
        state, msg, out, ks = lead(holder="driver")
        check(state == "FAILED" and ks == FULL[:6] and "is live and not on main: do not abort" in msg
              and "lead --from deploy" in msg and "isabi main is never merged" in msg and "merged into the batch" not in out,
              "5 a check pushed to isabi main after the batch went live: never merged, the isabi push is not tried, and the "
              "message says the batch is live")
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
            outside(P, {"build/verify_y.py": f"# gate y, 15c move {moves[0]}\n"})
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
        hooks["after:deploy"] = lambda: outside(P, {"build/check_15f.py": "# check 15f\n"})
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
