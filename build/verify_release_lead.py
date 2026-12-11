"""Gate: the release leader in one command and the driver of the line (build/release_batch.py lead / drive), and the
batch size limit that follows the line (owner 2026-11-26: "build all recommendations").

Offline, like verify_release_batch.py (whose helpers it uses): two bare repositories in a temp folder stand in for
HusseinBdeir/isabi and HusseinBdeir/isabi-app; each session is a pair of clones side by side. The commands a leader
runs (gates, the main suite, sync_app.py, the deploy) are stood in for by a function that records them and does what
verify_release_batch.release_as_leader does by hand; the pushes are real, to the bare repositories. Never touches the
real remotes, the working tree of this checkout, Cloudflare or the batch log of this PC.
Run: python build/verify_release_lead.py      (exit 1 with every failed check named)

On Windows with THEO-Linux the whole gate runs there (6 min, against 150+ on Windows MinGit), and first, here on
Windows, its native slice (owner 2026-12-05, "fix the known gaps": otherwise no gate ran release_batch.lead on Windows
any more, though every real batch on such a PC does): N1 to N5 in native_slice(), two changes (lead from take to done
through the same Windows-to-WSL2 merge hand-off a release PC uses, real commit and pushes; a failing step with the lock
held and its resume; the real step runner with its time limit, taskkill, lock renewal and a step's own variables; one
lead per worktree; the OS power probe). Either part failing fails the gate.
  python build/verify_release_lead.py --native-slice    (that slice alone, on any PC)
"""
from __future__ import annotations

import contextlib
import datetime as dt
import io
import json
import os
import pathlib
import shutil
import socket
import subprocess
import sys
import tempfile
import time

sys.stdout.reconfigure(encoding="utf-8")
BUILD = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(BUILD))

import _wsl_fast as WF  # noqa: E402
from _wsl_fast import maybe_reexec_in_wsl  # noqa: E402  (called from _run, after the native slice)
import release_batch as RB  # noqa: E402
import release_lock as RL  # noqa: E402
import verify_release_batch as V  # noqa: E402

check, git, tick, quiet, raises, put, text = V.check, V.git, V.tick, V.quiet, V.raises, V.put, V.text
ENV_KEYS = ("ISABI_RELEASE_LOCK", "ISABI_RELEASE_BACKEND", "ISABI_RELEASE_API_URL", RB.MAX_BATCH_ENV, RB.BATCH_LOG_ENV,
            RB.LEAD_RESULT_ENV, RB.SYNC_TELEMETRY_ENV, RB.RELEASE_LOG_ENV, V.NOW, V.LIVE, *V.IDENT)


def ids(batch: dict, key: str = "entries") -> list[str]:
    return [e["id"] for e in batch.get(key) or []]


def said(fn, *a, **k) -> tuple[object, str]:
    """(what fn returned, everything it printed)."""
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(buf):
        out = fn(*a, **k)
    return out, buf.getvalue()


def main() -> int:  # noqa: PLR0915
    tmp = pathlib.Path(tempfile.mkdtemp(prefix="isabi-release-lead-"))
    saved = {k: os.environ.get(k) for k in ENV_KEYS}
    for k in ("ISABI_RELEASE_LOCK", "ISABI_RELEASE_BACKEND", "ISABI_RELEASE_API_URL", RB.MAX_BATCH_ENV, RB.LEAD_RESULT_ENV):
        os.environ.pop(k, None)
    os.environ.update(V.IDENT)
    os.environ[V.LIVE] = "19.6.100"
    os.environ[RB.RELEASE_LOG_ENV] = "off"
    batch_log = tmp / "batches.log"
    os.environ[RB.BATCH_LOG_ENV] = str(batch_log)
    real_exec, real_spawn, real_sleep, real_mono = RB._lead_exec, RB._spawn_lead, RB._sleep, RB._mono
    real_poll, real_renew = RB.LEAD_POLL_S, RB.LEAD_RENEW_S
    tick()
    try:
        for name in ("isabi.git", "isabi-app.git"):
            git(tmp, "init", "-q", "--bare", "-b", "main", str(tmp / name))
        seed = V.session(tmp, "seed")
        seed_app = seed.parent / "isabi-app"
        for rel, body in (("sw.js", V.SW), ("index.html", V.INDEX), ("manifest.json", V.MANIFEST), ("js/app.js", V.APP_JS),
                          ("build/verify_a.mjs", "// gate a\n"), ("build/verify_b.mjs", "// gate b\n")):
            put(seed_app / rel, body)
        for rel, body in (("app/sw.js", V.SW), ("functions/_lib/deployed_shell.js", "export const DEPLOYED_SHELL_VER = '19.6.100';\n"),
                          ("functions/api.js", V.API_JS), ("build/verify_y.py", "# gate y\n")):
            put(seed / rel, body)
        for repo in (seed_app, seed):
            git(repo, "add", "-A")
            git(repo, "commit", "-q", "-m", "seed")
            git(repo, "push", "-q", "origin", "HEAD:main")
        S = [V.session(tmp, f"S{i}") for i in range(1, 4)]
        apps = [s.parent / "isabi-app" for s in S]
        # The driver session joins nothing itself. Its clones keep line endings as they are in the repository, whatever
        # this PC's git default is, so the check on CRLF in a synced bundle (7) reads the same everywhere.
        (tmp / "driver").mkdir()
        D, D_app = tmp / "driver" / "isabi", tmp / "driver" / "isabi-app"
        git(tmp, "clone", "-q", "-c", "core.autocrlf=false", str(tmp / "isabi.git"), str(D))
        git(tmp, "clone", "-q", "-c", "core.autocrlf=false", str(tmp / "isabi-app.git"), str(D_app))

        def join(i: int, name: str, gates: tuple[str, ...] = ()) -> dict:
            V.feature(apps[i - 1], f"wt/{name}", {f"js/{name}.js": f"{name}\n"})
            tick()
            return quiet(RB.join, S[i - 1], holder=f"session {i}", summary=f"{name} change", app_branch=f"wt/{name}", gates=gates)

        # The commands a leader runs, stood in for: recorded, failing on request, and doing what the real ones leave behind.
        calls: list[tuple[str, str, str]] = []
        gate_limits: set[str] = set()
        fail: dict[str, int] = {}
        extra: dict[str, object] = {}

        def fake_exec(unit: dict, log: pathlib.Path, env: dict, cwd: pathlib.Path) -> int:
            key = unit["key"]
            calls.append((key, env.get("ISABI_BROWSER_SLOT_PRIORITY", ""), env.get("ISABI_RELEASE_HOLDER", "")))
            gate_limits.add(env.get(RB.LEAD_GATE_TIMEOUT_ENV, ""))
            gate_limits.add("unbuffered" if env.get("PYTHONUNBUFFERED") == "1" else "buffered")
            log.write_text(f"$ {' '.join(unit['argv'])}\nfirst line\nlast line of {key}\n", encoding="utf-8")
            hook = extra.get("on_exec")
            if callable(hook):   # a test's own turn of events (the PC dropping to battery mid-step, ...)
                rc_hook = hook(key)
                if rc_hook is not None:
                    return rc_hook
            if key == "sync":
                if extra.get("tick_sync_s"):
                    tick(int(extra["tick_sync_s"]))
                tel_path = env.get(RB.SYNC_TELEMETRY_ENV)
                if tel_path:
                    if extra.get("bad_sync_telemetry"):
                        pathlib.Path(tel_path).write_text("{bad json", encoding="utf-8")
                    else:
                        pathlib.Path(tel_path).write_text(json.dumps({
                            "syncTiers": {"i18n": 1.4, "unit": 18.2, "light_browser": 420.5, "slot": 890.0, "speed": 310.3},
                            "gateSecsTop": {"isabi-app/build/verify_page_proportions.mjs": 412.6, "isabi-app/build/verify_speed_budget.mjs": 310.3},
                        }), encoding="utf-8")
            for k in list(fail):
                if k in key and fail[k] > 0:
                    fail[k] -= 1
                    return 1
            app = cwd.parent / "isabi-app"
            if key == "sync":
                ver = RB.shell_ver_of((app / "sw.js").read_bytes())
                body = text(app / "sw.js")
                (cwd / "app").mkdir(exist_ok=True)
                (cwd / "app" / "sw.js").write_bytes(body.replace("\n", "\r\n" if extra.get("crlf") else "\n").encode("utf-8"))
                put(cwd / "functions" / "_lib" / "deployed_shell.js", f"export const DEPLOYED_SHELL_VER = '{ver}';\n")
                if extra.get("stray"):
                    put(cwd / "stray.txt", "left by a gate\n")
            elif key == "deploy":
                quiet(RL.claim_deploy, cwd, git(cwd, "rev-parse", "HEAD"), "pages-only deploy")
                os.environ[V.LIVE] = RB.shell_ver_of((cwd / "app" / "sw.js").read_bytes())
            elif key.startswith("push:"):
                return real_exec(unit, log, env, cwd)
            return 0

        def spawn_here(cwd: pathlib.Path, *, holder: str, max_changes, retries: int) -> dict:
            out = tmp / "lead-result.json"
            out.unlink(missing_ok=True)
            os.environ[RB.LEAD_RESULT_ENV] = str(out)
            try:
                RB.lead(cwd, holder=holder, max_changes=max_changes, retries=retries, quiet=True)
            except RL.LockError:
                pass
            finally:
                os.environ.pop(RB.LEAD_RESULT_ENV, None)
            return json.loads(out.read_text(encoding="utf-8"))

        spawned = [0]

        def spawn_counted(cwd: pathlib.Path, **kw) -> dict:
            spawned[0] += 1
            return spawn_here(cwd, **kw)

        # Waits run on the gate's own clock: a sleep moves it 20 s on, so no check waits in real time.
        RB._lead_exec, RB._spawn_lead, RB._sleep, RB._mono = fake_exec, spawn_counted, (lambda _s: tick(20)), (lambda: float(V.CLOCK[0]))

        def keys(since: int = 0) -> list[str]:
            return [c[0] for c in calls[since:]]

        # 1. the limit follows the line
        check(RB.MAX_BATCH == 3 and RB.MAX_BATCH_LONG == 6 and RB.LONG_LINE_OVER == 6
              and [RB.batch_cap(None, n) for n in (0, 1, 6, 7, 19)] == [3, 3, 3, 6, 6],
              "a batch takes 3 changes; while more than 6 wait it takes 6")
        os.environ[RB.MAX_BATCH_ENV] = "2"
        check(RB.batch_cap(None, 19) == 2 and RB.batch_cap(4, 19) == 4 and RB.batch_cap(0, 19) == 0,
              "ISABI_BATCH_MAX and --max still fix the limit, long line or not")
        os.environ.pop(RB.MAX_BATCH_ENV)
        ga, gb = "isabi-app: node build/verify_a.mjs", "isabi-app: node build/verify_b.mjs --mobile"
        p = [join(1 + i % 3, f"p{i}", gates=((ga,) if i in (1, 2) else (gb,) if i == 4 else ())) for i in range(1, 8)]
        st, msg, _free = RB.poll_once(S[2], p[2]["id"])
        check(st == "WAITING" and "3 of 7 in line" in msg and "a batch takes the first 6" in msg,
              "a session waiting in a long line is told a batch takes the first 6")

        # 2. lead: one command from take to done
        tick()
        (state, msg), out = said(RB.lead, D, holder="driver")
        b_keys = keys()
        check(state == "SHIPPED" and "v19.6.101" in msg and "6 changes" in msg and "is live" in msg,
              "lead takes the batch and ships it: SHIPPED with the version and the number of changes")
        check(b_keys == [f"gates:{ga}", f"gates:{gb}", "main:desktop", "main:mobile", "main:boot", "sync", "deploy", "push:app", "push:site"],
              "the steps run in order: each named gate once (a gate two changes name runs once), the main suite desktop "
              "then mobile then the saved-scope boot, sync_app.py, the deploy, isabi-app main, isabi main")
        check(all(c[1] == "leader" and c[2] == "driver" for c in calls),
              "every command lead runs is marked as the release leader's, so its suites take the PC's browser slot next")
        check("buffered" not in gate_limits and "unbuffered" in gate_limits,
              "lead runs its Python steps unbuffered, so a failing step's ERROR line ends its log")
        gate_limits.discard("unbuffered")
        check(gate_limits == {str(RB.LEAD_GATE_TIMEOUT_S)} and RB.LEAD_GATE_TIMEOUT_S >= 1800,
              "lead allows each release gate of sync_app.py 30 minutes: a gate queued for the browser slot is not stopped at 600 s")
        check("the line is long (7 changes waiting, more than 6)" in out and "1 more waiting" in out,
              "the batch says why it takes 6 and that one change waits for the next batch")
        line = RB.read_line(S[0])
        check(RL.read_remote_lock(S[0]) == ("", {}) and [e["id"] for e in line if e.get("state") == "shipped"] == [e["id"] for e in p[:6]]
              and V.line_ids(S[0], "waiting") == [p[6]["id"]] and all(e.get("shippedVersion") == "19.6.101" for e in line if e.get("state") == "shipped"),
              "after lead the lock is free, the six are marked shipped in v19.6.101 and the seventh still waits")
        git(seed, "fetch", "-q", "origin")
        subj = git(seed, "log", "-1", "--format=%s", "origin/main")
        check(subj.startswith("v19.6.101: sync Command Center bundle (batch of 6: p1 change; p2 change;") and
              text(seed_app.parent / "isabi" / "app" / "sw.js") is not None and
              "isabi-mfg-v19.6.101" in git(seed, "show", "origin/main:app/sw.js"),
              "isabi main carries the synced bundle in one commit that names the batch")
        rec = [json.loads(ln) for ln in batch_log.read_text(encoding="utf-8").splitlines() if ln.strip()]
        lead_log_dir = RL.git_dir(D) / RB.LEAD_LOG_DIR
        check(len(rec) == 1 and rec[0]["version"] == "19.6.101" and rec[0]["changes"] == 6 and rec[0]["cap"] == 6
              and {"sync", "deploy", "main:desktop", "done"} <= set(rec[0]["secs"]) and rec[0]["holder"] == "driver",
              "the batch log keeps one line for the batch: version, changes, and the time of each step")
        check((rec[0].get("syncTiers") or {}).get("slot") == 890.0
              and list((rec[0].get("gateSecsTop") or {}).items()) == [
                  ("isabi-app/build/verify_page_proportions.mjs", 412.6),
                  ("isabi-app/build/verify_speed_budget.mjs", 310.3),
              ]
              and not list(lead_log_dir.glob("*-sync-telemetry.json")),
              "the batch log records syncTiers and gateSecsTop from sync_app.py and cleans up the telemetry sidecar")
        check(not (RL.git_dir(D) / RB.LEAD_FILE).exists() and RB.poll_once(S[0], p[6]["id"])[0] == "TURN",
              "nothing of the finished batch is left in the leader's worktree; the next change can lead")

        # 3. a failing step stops the batch with the lock held; lead again carries on from that step
        q = [join(1, "q1", gates=(ga,)), join(2, "q2")]
        tick()
        fail["main:mobile"] = 2   # fails, and fails again on its one retry
        n0 = len(calls)
        (state, msg), out = said(RB.lead, D, holder="driver")
        lock = RL.read_remote_lock(S[0])[1]
        check(state == "FAILED" and "stopped at step main" in msg and "verify_mfg.mjs --mobile" in msg and "lead again" in msg
              and "drop <entry>" in msg and "abort" in msg,
              "a failing step ends lead with FAILED: which step, and what the leader can do")
        check(keys(n0) == [f"gates:{ga}", "main:desktop", "main:mobile", "main:mobile"] and "running it again (1 of 1)" in out
              and "last line of main:mobile" in out,
              "a failed gate runs once more before lead gives up, nothing after it runs, and the end of its log is shown")
        check(RL.held_by_me(lock, D) and lock.get("batch") == [p[6]["id"], q[0]["id"], q[1]["id"]]
              and V.line_ids(S[0], "waiting") == [p[6]["id"], q[0]["id"], q[1]["id"]] and os.environ[V.LIVE] == "19.6.101",
              "the lock stays with the leader, the changes stay in the batch and nothing went live")
        # 3b. the real step runner (stood in for everywhere else): the time limit, the lock kept alive, a program that is missing
        RB.LEAD_POLL_S, RB.LEAD_RENEW_S = 0.3, 0
        exp0 = RL.read_remote_lock(S[0])[1]["expiresAt"]
        tick(120)
        import time as _time  # noqa: PLC0415
        t_real = _time.monotonic()
        rc_slow = real_exec({"key": "t", "argv": [sys.executable, "-c", "import time; time.sleep(120)"], "cwd": D, "timeout": 1},
                            tmp / "t-slow.log", dict(os.environ), D)
        took = _time.monotonic() - t_real
        exp1 = RL.read_remote_lock(S[0])[1]["expiresAt"]
        check(rc_slow == -9 and took < 60 and "over its limit" in text(tmp / "t-slow.log"),
              "a step over its time limit is stopped (with what it started) and counts as failed")
        check(exp1 > exp0 and RL.held_by_me(RL.read_remote_lock(S[0])[1], D),
              "while a step runs, the release lock is renewed, so a long gate never lets it expire")
        rc_ok = real_exec({"key": "t", "argv": [sys.executable, "-c", "print('gate says hi')"], "cwd": D}, tmp / "t-ok.log", dict(os.environ), D)
        rc_none = real_exec({"key": "t", "argv": ["no-such-program-isabi"], "cwd": D}, tmp / "t-none.log", dict(os.environ), D)
        check(rc_ok == 0 and "gate says hi" in text(tmp / "t-ok.log") and rc_none == -2 and "could not start" in text(tmp / "t-none.log"),
              "a step's output is kept in its log; a program that cannot start is a failed step, not a crash")
        RB.LEAD_POLL_S, RB.LEAD_RENEW_S = real_poll, real_renew
        # 3c. one lead at a time in a worktree
        pid_file = RL.git_dir(D) / RB.LEAD_PID_FILE
        pid_file.write_text(json.dumps({"pid": os.getppid(), "host": RB.socket.gethostname(), "at": "now"}), encoding="utf-8")
        n1 = len(calls)
        kind, why = raises(RB.lead, D)
        check(kind == "BatchError" and "already running in this worktree" in why and keys(n1) == [] and pid_file.exists(),
              "a second lead in the same worktree is refused while the first one runs (no step runs twice)")
        pid_file.write_text(json.dumps({"pid": 99999999, "host": RB.socket.gethostname()}), encoding="utf-8")
        (state, msg), out = said(RB.lead, D)
        check(state == "SHIPPED" and not pid_file.exists(), "a mark left by a lead that was killed does not hold the next one back")
        check(state == "SHIPPED" and "v19.6.102" in msg and keys(n1) == ["main:mobile", "main:boot", "sync", "deploy", "push:app", "push:site"],
              "lead again (no --holder needed) carries on from the step that failed: what passed is not run twice")
        check(RL.read_remote_lock(S[0]) == ("", {}) and not V.line_ids(S[0], "waiting"), "that batch shipped all three")

        # 4. a gate that fails once and passes on its second run does not stop the batch
        r = [join(1, "r1", gates=(ga,))]
        fail["gates:"] = 1
        n2 = len(calls)
        tick()
        (state, msg), out = said(RB.lead, D, holder="driver")
        check(state == "SHIPPED" and keys(n2)[:2] == [f"gates:{ga}", f"gates:{ga}"] and "on try 2" in out,
              "a gate that passes on its second run counts as passed, and the output says so")

        # 4b. sync telemetry persists across a resumed lead (deploy fails then succeeds), and corrupt JSON degrades cleanly
        r_res = [join(1, "r_res")]
        fail["deploy"] = 1
        tick()
        (st_res1, _), _ = said(RB.lead, D, holder="driver")
        (st_res2, _), _ = said(RB.lead, D)
        rec_after_res = [json.loads(ln) for ln in batch_log.read_text(encoding="utf-8").splitlines() if ln.strip()]
        check(st_res1 == "FAILED" and st_res2 == "SHIPPED"
              and (rec_after_res[-1].get("gateSecsTop") or {}).get("isabi-app/build/verify_page_proportions.mjs") == 412.6,
              "syncTiers and gateSecsTop survive a resumed lead when deploy fails and retries without re-running sync")
        r_bad = [join(1, "r_bad")]
        extra["bad_sync_telemetry"] = True
        tick()
        try:
            (st_bad, _), _ = said(RB.lead, D, holder="driver")
        finally:
            extra.pop("bad_sync_telemetry", None)
        rec_after_bad = [json.loads(ln) for ln in batch_log.read_text(encoding="utf-8").splitlines() if ln.strip()]
        check(st_bad == "SHIPPED"
              and rec_after_bad[-1].get("syncTiers") == {}
              and rec_after_bad[-1].get("gateSecsTop") == {}
              and not list((RL.git_dir(D) / RB.LEAD_LOG_DIR).glob("*-sync-telemetry.json")),
              "corrupt sync telemetry JSON degrades gracefully to empty dicts without failing lead")

        # 4b-extra. direct _read_sync_telemetry filtering/cap (<=50) and --from deploy clearing failed-sync telemetry
        tel_filter_path = tmp / "tel-filter.json"
        tel_filter_path.write_text(json.dumps({
            "syncTiers": {"unit": 4.24, "neg": -1, "flag": True, "bad": "x"},
            "gateSecsTop": {**{f"g{i:02d}": float(i) for i in range(30)}, "neg": -3, "bool": False, "nan_str": "NaN"},
        }), encoding="utf-8")
        f_tiers, f_top = RB._read_sync_telemetry(tel_filter_path)
        check(
            not tel_filter_path.exists()
            and f_tiers == {"unit": 4.2}
            and len(f_top) == 30
            and list(f_top.items())[0] == ("g29", 29.0)
            and "neg" not in f_top and "bool" not in f_top,
            "_read_sync_telemetry filters invalid types/negatives, preserves up to 50 entries, and deletes sidecar",
        )
        V.feature(S[0], "wt/s_from_dep", {"functions/s_fd.js": "// fd\n"})
        tick()
        quiet(RB.join, S[0], holder="session 1", summary="site fd", site_branch="wt/s_from_dep")
        fail["sync"] = 1
        tick()
        (st_fd1, _), _ = said(RB.lead, D, holder="driver")
        lead_mid = RB._local_json(D, RB.LEAD_FILE)
        fail.pop("sync", None)
        (st_fd2, _), _ = said(RB.lead, D, from_step="deploy")
        rec_after_fd = [json.loads(ln) for ln in batch_log.read_text(encoding="utf-8").splitlines() if ln.strip()]
        check(
            st_fd1 == "FAILED"
            and bool(lead_mid.get("gateSecsTop"))
            and st_fd2 == "SHIPPED"
            and rec_after_fd[-1].get("syncTiers") == {}
            and rec_after_fd[-1].get("gateSecsTop") == {}
            and "sync" not in (rec_after_fd[-1].get("secs") or {}),
            "lead --from deploy after a failed sync clears failed-sync telemetry and stale sync secs",
        )

        # 4c. Release Lanes Phase 5 (owner D4, 2026-12-10): with Cosmetic live, lead narrows a Cosmetic batch's checks and
        # records it (tierNarrowed); rerun to SHIPPED under another setting (shadow), the batch still owes its post-deploy
        # sweep. The footprint is stood in for (this stand-in app has no real js/app.js to classify).
        real_scope = RB._compute_batch_scope
        cos_scope = {"tier": "full", "reason": "phase 5 stand-in", "changedApp": [], "changedSite": [], "gates": [], "scopeHash": "",
                     "footprint": {"kind": "cosmetic", "industries": ["hsp"], "views": ["hsp_revenue"], "gates": [], "units": [], "why": "t"}}
        tiers_saved = os.environ.get("ISABI_TIERS")
        try:
            RB._compute_batch_scope = lambda *_a, **_k: json.loads(json.dumps(cos_scope))
            t5 = join(2, "t5_cosmetic")
            os.environ["ISABI_TIERS"] = "cosmetic"
            fail["sync"] = 1
            n5 = len(calls)
            tick()
            (st_t1, _m), _o = said(RB.lead, D, holder="driver")
            t5_run1 = keys(n5)
            t5_lead = RB._local_json(D, RB.LEAD_FILE)
            fail.pop("sync", None)
            os.environ["ISABI_TIERS"] = "shadow"
            n5b = len(calls)
            (st_t2, _m), _o = said(RB.lead, D)
            t5_run2 = keys(n5b)
            t5_entry = RB._find(RB.read_line(D), t5["id"]) or {}
            sh_log = batch_log.parent / "isabi-tier-shadow.jsonl"   # beside ISABI_RELEASE_BATCH_LOG (release_tiers)
            t5_rows = [json.loads(ln) for ln in sh_log.read_text(encoding="utf-8").splitlines() if ln.strip()] if sh_log.is_file() else []
            t5_last = t5_rows[-1] if t5_rows else {}
        finally:
            RB._compute_batch_scope = real_scope
            fail.pop("sync", None)
            if tiers_saved is None:
                os.environ.pop("ISABI_TIERS", None)
            else:
                os.environ["ISABI_TIERS"] = tiers_saved
        t5_ps = t5_entry.get("postDeploySweep") or {}
        check(st_t1 == "FAILED" and "main:boot" in t5_run1 and "main:desktop" not in t5_run1 and "main:mobile" not in t5_run1
              and t5_lead.get("tierNarrowed") == "cosmetic",
              f"Phase 5: with Cosmetic live lead runs only the tier's checks (main:boot, no desktop or mobile walk) and its "
              f"record says so (tierNarrowed) ({t5_run1}, {t5_lead.get('tierNarrowed')!r})")
        check(st_t2 == "SHIPPED" and "main:desktop" in t5_run2 and t5_entry.get("state") == "shipped"
              and t5_ps.get("state") == "pending" and t5_entry.get("releaseTier") == "cosmetic",
              f"Phase 5: rerun under shadow to SHIPPED, the batch still owes its post-deploy sweep (tierNarrowed kept "
              f"through the rerun) ({st_t2}, {t5_ps})")
        check(t5_last.get("source") == "lead" and t5_last.get("mode") == "shadow" and t5_last.get("tierNarrowed") is True
              and not t5_last.get("failedGate"),
              f"Phase 5: its shipped shadow row says it was narrowed, so the report never counts it as shadow evidence ({t5_last})")
        if t5_entry.get("id"):   # the sweep owed here is a stand-in: settle it so no later case meets a debt
            RB._set_fields(D, t5_entry["id"], {"postDeploySweep": {"state": "ok", "by": "test"}})

        # 5. the leader drops the change whose gate fails: every step runs again for the smaller batch
        x = join(1, "x1", gates=(ga,))
        y = join(2, "y1", gates=(gb,))
        fail["verify_a"] = 99
        tick()
        n3 = len(calls)
        (state, msg), out = said(RB.lead, D, holder="driver")
        check(state == "FAILED" and "stopped at step gates" in msg and x["id"] in msg and "session 1" in msg,
              "a failing named gate names the change that asked for it")
        tick()
        quiet(RB.drop, D, x["id"], reason="verify_a.mjs failed", reset=True)
        n4 = len(calls)
        (state, msg), out = said(RB.lead, D)
        check(state == "SHIPPED" and keys(n4)[0] == f"gates:{gb}" and f"gates:{ga}" not in keys(n4) and "main:desktop" in keys(n4)
              and V.entry(S[0], x["id"]).get("state") == "left_out" and V.entry(S[0], y["id"]).get("state") == "shipped",
              "after a drop, lead gates the rebuilt batch from the start and ships it; the dropped change is left out")
        fail.clear()
        quiet(RB.leave, S[0], x["id"])

        # 6. only a node or python script under build/ that is in the batch runs as a named gate
        cwd_a, argv_a = RB._gate_command("isabi-app: node build/verify_a.mjs --mobile", D, D_app)
        cwd_y, argv_y = RB._gate_command("isabi:  python build/verify_y.py", D, D_app)
        check(cwd_a == D_app and argv_a == ["node", "build/verify_a.mjs", "--mobile"] and cwd_y == D
              and argv_y == [sys.executable, "build/verify_y.py"],
              "a named gate runs in the repo it names, with its own arguments (python gates on this interpreter)")
        check(RB._gate_command("isabi-app: node build\\verify_a.mjs", D, D_app)[1] == ["node", "build/verify_a.mjs"],
              "a gate path typed with backslashes is read the same")
        put(D / "build" / "deploy_cloudflare.py", "raise SystemExit('never run as a gate')\n")
        put(D / "build" / "release_lock.py.bak", "")
        put(D / "build" / "sync_app.py", "raise SystemExit('never run as a gate')\n")
        refused = ["isabi: python build/deploy_cloudflare.py --pages-only", "isabi: python build/release_lock.py release --force",
                   "isabi: python build/sync_app.py", "isabi: python build/release_batch.py done", "isabi-app: node build/_browser_slot.mjs"]
        check(all(raises(RB._gate_command, g, D, D_app)[0] == "BatchError" for g in refused),
              "a script that deploys, releases the lock or syncs is never run as a named gate: only verify_*, audit_* and check_*")
        for f in ("deploy_cloudflare.py", "release_lock.py.bak", "sync_app.py"):
            (D / "build" / f).unlink()
        bad = ["node build/verify_a.mjs", "isabi-app: powershell -c Remove-Item x", "isabi-app: node ../outside.mjs",
               "isabi-app: node build/../../outside.mjs", "isabi-app: node build/missing.mjs", "isabi-app: node", "elsewhere: node build/verify_a.mjs",
               'isabi-app: node "build/verify_a.mjs', "isabi-app: node -e process.exit(0)"]
        check(all(raises(RB._gate_command, g, D, D_app)[0] == "BatchError" for g in bad),
              "anything else named as a gate is refused: no repo, another program, a path outside build/, a missing file")
        z = join(3, "z1", gates=("isabi-app: npx something",))
        tick()
        n5 = len(calls)
        (state, msg), out = said(RB.lead, D, holder="driver")
        check(state == "FAILED" and "run it by hand" in out and keys(n5) == [] and RL.held_by_me(RL.read_remote_lock(S[0])[1], D),
              "a gate lead will not run stops the batch before anything else, with the lock held")
        (state, msg), out = said(RB.lead, D, from_step="main")
        check(state == "SHIPPED" and keys(n5) == ["main:desktop", "main:mobile", "main:boot", "sync", "deploy", "push:app", "push:site"],
              "lead --from main: the leader ran that gate by hand, and lead does the rest")

        # 7. what sync_app.py leaves behind is checked before it is committed
        w = join(1, "w1")
        extra["stray"] = True
        tick()
        n6 = len(calls)
        (state, msg), out = said(RB.lead, D, holder="driver")
        main_before = git(seed, "ls-remote", "origin", "refs/heads/main").split()[0]
        check(state == "FAILED" and "stopped at step commit" in msg and "stray.txt" in msg and keys(n6)[-1] == "sync"
              and git(D, "log", "-1", "--format=%s").startswith("batch:") is not None and "deploy" not in keys(n6),
              "a file outside app/ after sync_app.py stops the batch at the commit: nothing is committed, deployed or pushed")
        (D / "stray.txt").unlink()
        extra.clear()
        n7 = len(calls)
        (state, msg), out = said(RB.lead, D)
        check(state == "SHIPPED" and keys(n7) == ["deploy", "push:app", "push:site"]
              and git(seed, "ls-remote", "origin", "refs/heads/main").split()[0] != main_before,
              "once it is cleared, lead carries on at the commit without running sync_app.py again")
        w2 = join(2, "w2")
        extra["crlf"] = True
        tick()
        (state, msg), out = said(RB.lead, D, holder="driver")
        check(state == "FAILED" and "CRLF" in msg and not git(D, "diff", "--cached", "--name-only"),
              "a bundle staged with CRLF line endings is not committed (live would differ from main)")
        extra.clear()
        git(D, "checkout", "--", ".")     # the leader "cleans up", and sync_app.py's output goes with it
        git(D, "clean", "-fdq")
        n_c = len(calls)
        (state, msg), out = said(RB.lead, D)
        check(state == "FAILED" and "not the batch's v" in msg and "lead --from sync" in out and "deploy" not in keys(n_c),
              "a bundle that lost sync_app.py's output is never deployed as if there were nothing to commit")
        (state, msg), out = said(RB.lead, D, from_step="sync")
        check(state == "SHIPPED" and keys(n_c) == ["sync", "deploy", "push:app", "push:site"],
              "lead --from sync runs sync_app.py again and ships the batch")

        # 8. lead when there is nothing to do, and when another session is releasing
        tick()
        (state, msg), out = said(RB.lead, D, holder="driver")
        check(state == "NOTHING" and RL.read_remote_lock(S[0]) == ("", {}), "nothing waiting: NOTHING, and the lock is not taken")
        check(raises(RB.lead, D)[0] == "BatchError", "lead without --holder in a worktree that leads no batch is refused")
        v = join(1, "v1")
        tick()
        quiet(RL.acquire, S[1], holder="another session", purpose="release")
        (state, msg), out = said(RB.lead, D, holder="driver")
        check(state == "BUSY" and "another session" in msg and V.exits(RB.main, ["lead", "--from", "commit"]) == 2,
              "another session holds the lock: BUSY, naming it (and --from only takes a step a leader can start at)")
        kind, why = raises(RB.lead, D, holder="driver", from_step="deploy")
        check(kind == "BatchError" and "--from is for a batch this worktree already leads" in why and RL.held_by_me(RL.read_remote_lock(S[0])[1], S[1]),
              "lead --from never skips the gates of a batch it would only now take")

        # 9. drive: batch after batch until the line is empty
        (state, msg), out = said(RB.drive, D, holder="driver", wait_s=0, poll_s=0)
        check(state == "WAITING" and "another session" in msg and "1 waiting" in msg,
              "drive behind another session's release: WAITING after its wait, naming who releases")
        git(S[1], "fetch", "-q", "origin")
        git(S[1], "checkout", "-q", "--detach", "origin/main")
        git(S[1], "commit", "-q", "--allow-empty", "-m", "live, never pushed")
        quiet(RL.claim_deploy, S[1], git(S[1], "rev-parse", "HEAD"), "pages-only deploy")
        tick(90 * 60)   # that session is gone: its lock is long expired, with a deploy that is not on main
        spawned[0] = 0
        try:
            (state, msg), out = said(RB.drive, D, holder="driver", wait_s=600, poll_s=0)
        except RL.LockError as exc:
            state, msg = "RAISED", str(exc)
        check(state in ("FAILED", "RAISED") and "not on origin/main" in msg and spawned[0] == 1
              and V.line_ids(S[0], "waiting") == [v["id"]],
              "an expired lock whose deploy is not on main stops drive at once, saying so: it never loops on it")
        quiet(RL.release, S[1], force=True)
        d = [join(1 + i % 3, f"d{i}") for i in range(1, 9)]
        tick()
        n8 = len(calls)
        (state, msg), out = said(RB.drive, D, holder="driver", poll_s=0)
        check(state == "EMPTY" and "2 batches shipped" in msg and keys(n8).count("deploy") == 2
              and RL.read_remote_lock(S[0]) == ("", {}) and not V.line_ids(S[0], "waiting"),
              "drive leads batch after batch until nothing waits: 9 changes go out in two batches")
        rec = [json.loads(ln) for ln in batch_log.read_text(encoding="utf-8").splitlines() if ln.strip()]
        check([r_["changes"] for r_ in rec[-2:]] == [6, 3] and [r_["cap"] for r_ in rec[-2:]] == [6, 3],
              "the first batch of a long line takes 6, the next one 3 again")
        f1 = [join(1 + i % 3, f"f{i}") for i in range(1, 5)]
        tick()
        (state, msg), out = said(RB.drive, D, holder="driver", batches=1, poll_s=0)
        check(state == "DONE" and "1 batch shipped" in msg and V.line_ids(S[0], "waiting") == [f1[3]["id"]],
              "drive --batches 1 stops after one batch; the rest stays in line")
        fail["sync"] = 1
        tick()
        (state, msg), out = said(RB.drive, D, holder="driver", poll_s=0)
        fail_lock = RL.read_remote_lock(S[0])[1]
        check(state == "FAILED" and "stopped at step sync" in msg and RL.held_by_me(fail_lock, D)
              and 0 < RL.minutes_left(fail_lock) <= RB.DRIVE_FAIL_TTL_MIN + 0.1
              and f"{RB.DRIVE_FAIL_TTL_MIN} min left; capped by drive" in msg,
              "drive stops at a failing step with the lock held and caps a long pre-deploy lock to 10 min")
        (state, msg), out = said(RB.drive, D, holder="driver", poll_s=0)
        check(state == "EMPTY" and "1 batch shipped" in msg and not V.line_ids(S[0], "waiting"),
              "drive again carries on with the batch it leads, then finds the line empty")

        # 9b. shorter lock (4 min left when sync fails) is never extended; deploy-step failure keeps full TTL
        short_e = join(1, "short_ttl")
        tick()
        quiet(RB.take, D, holder="driver")
        fail["sync"] = 1
        extra["tick_sync_s"] = 56 * 60
        (state, msg), _ = said(RB.drive, D, holder="driver", poll_s=0)
        extra.pop("tick_sync_s", None)
        short_lock = RL.read_remote_lock(S[0])[1]
        check(state == "FAILED" and RL.held_by_me(short_lock, D) and 0 < RL.minutes_left(short_lock) <= 4.1,
              "drive pre-deploy failure never extends a lock that already has <= 10 min left")
        quiet(RL.renew, D, ttl_min=60)
        fail.clear()
        fail["deploy"] = 1
        (state, msg), _ = said(RB.drive, D, holder="driver", poll_s=0)
        dep_lock = RL.read_remote_lock(S[0])[1]
        check(state == "FAILED" and "stopped at step deploy" in msg and RL.minutes_left(dep_lock) > 50,
              "drive failure on deploy keeps the full lock TTL untouched")
        fail.clear()
        (state, msg), _ = said(RB.drive, D, holder="driver", poll_s=0)
        check(state == "EMPTY" and V.entry(S[0], short_e["id"]).get("state") == "shipped",
              "resuming drive after deploy failure finishes the batch")

        # 9c. HALF_FORMED stub in drive caps a 60m lock to 10m; active WAITING forming process keeps full TTL
        half_lk = quiet(RL.acquire, D, holder="driver", purpose="forming", ttl_min=60)
        stub = {"lockId": half_lk["lockId"], "holder": "driver", "branch": RB._batch_branch(half_lk),
                "version": "", "shell": "", "entries": [], "left_out": [], "notes": [],
                "forming": True, "pid": os.getpid(), "host": socket.gethostname()}
        RB._write_local_json(D, RB.BATCH_FILE, stub)
        (state, msg), _ = said(RB.drive, D, holder="driver", poll_s=0)
        hf_lock = RL.read_remote_lock(S[0])[1]
        check(state == "FAILED" and f"lock TTL capped to {RB.DRIVE_FAIL_TTL_MIN} min" in msg
              and 0 < RL.minutes_left(hf_lock) <= RB.DRIVE_FAIL_TTL_MIN + 0.1,
              "drive HALF_FORMED stub caps an active 60m lock to 10 min")
        quiet(RL.renew, D, ttl_min=60)
        sleeper = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
        try:
            RB._write_local_json(D, RB.BATCH_FILE, dict(stub, pid=sleeper.pid))
            (state_w, msg_w), _ = said(RB.drive, D, holder="driver", poll_s=0)
            wait_lock = RL.read_remote_lock(S[0])[1]
            check(state_w == "FAILED" and "capped" not in msg_w and RL.minutes_left(wait_lock) > 50,
                  "drive WAITING forming stub leaves active 60m lock TTL untouched")
        finally:
            sleeper.terminate()
            sleeper.wait(timeout=10)
        quiet(RB.abort, D)

        (state, msg), out = said(RB.drive, D, holder="driver", idle_s=50, poll_s=0)
        check(state == "EMPTY" and "watching it" in out, "drive --idle keeps watching an empty line for that long, then ends")

        # 10. a pushed waiting entry whose session went quiet (>4h) still ships in FIFO order without --stopped-sessions
        old = join(1, "old1", gates=(ga,))
        tick(4 * 3600)
        new = join(2, "new1")
        tick()
        n9 = len(calls)
        (state, msg), out = said(RB.drive, D, holder="driver", poll_s=0)
        e_old = V.entry(S[0], old["id"])
        check(state == "EMPTY" and e_old.get("state") == "shipped" and e_old.get("holder") == "session 1"
              and e_old.get("app") == old.get("app") and f"gates:{ga}" in keys(n9)
              and V.entry(S[0], new["id"]).get("state") == "shipped",
              "drive ships quiet pushed waiting entries in FIFO order with their own gates without --stopped-sessions")
        old2 = join(1, "old2")
        tick(4 * 3600)
        (state2, _msg2), _out2 = said(RB.drive, D, holder="driver", stopped_sessions=True, poll_s=0)
        check(state2 == "EMPTY" and V.entry(S[0], old2["id"]).get("state") == "shipped"
              and not RB._is_stale(V.entry(S[0], old2["id"])),
              "drive --stopped-sessions remains accepted as a backwards-compatible flag")

        # 10b. _lead_units skips RELEASE_GATES / main suites via AST without executing sync_app.py
        put(D / "build" / "sync_app.py", (
            "raise SystemExit('never execute sync_app.py from _lead_units')\n"
            "RELEASE_GATES = [('isabi-app', 'build/verify_a.mjs', 'node')]\n"
            "SPEED_GATE = ('isabi-app', 'build/verify_speed_budget.mjs', 'node')\n"
            "POST_SYNC_ONLY_GATES = (('isabi', 'build/verify_min_shell_parity.py'),)\n"
        ))
        try:
            u_dedup = RB._lead_units(D, D_app, {
                "shell": "19.6.101",
                "entries": [{
                    "id": "e1",
                    "gates": [
                        "isabi-app: node build/verify_a.mjs",
                        "isabi-app: node build/verify_speed_budget.mjs",
                        "isabi-app: node build/verify_mfg.mjs --mobile",
                        "isabi: python build/verify_min_shell_parity.py",
                        "isabi-app: node build/verify_a.mjs --mobile",
                        "isabi-app: node build/verify_b.mjs",
                        "mfg-web: node build/verify_b.mjs",
                    ],
                }],
            })
            lead_gate_labels = [u["label"] for u in u_dedup if u["step"] == "gates"]
            check(
                lead_gate_labels == [
                    "isabi-app: node build/verify_a.mjs --mobile",
                    "isabi-app: node build/verify_b.mjs",
                ],
                "_lead_units skips RELEASE_GATES/main/post-sync duplicates via AST without executing sync_app.py",
            )
        finally:
            (D / "build" / "sync_app.py").unlink(missing_ok=True)

        # 10c. drive --auto-drop isolates and drops a single named-gate failing entry and ships the clean entry
        e_good = join(1, "ad_good")
        bad_gate = ga
        e_bad = join(2, "ad_bad", gates=(bad_gate,))
        tick()
        fail[f"gates:{bad_gate}"] = 2
        (st_def, msg_def), _ = said(RB.drive, D, holder="driver", poll_s=0)
        check(
            st_def == "FAILED" and "stopped at step gates" in msg_def
            and V.entry(S[0], e_bad["id"]).get("state") == "waiting",
            "drive without --auto-drop stops and keeps lock on gate failure",
        )
        quiet(RB.abort, D)
        fail[f"gates:{bad_gate}"] = 2
        tick()
        (st_ad, msg_ad), out_ad = said(RB.drive, D, holder="driver", poll_s=0, auto_drop=True)
        check(
            st_ad == "EMPTY"
            and f"[drive] auto-drop {e_bad['id']}:" in out_ad
            and V.entry(S[0], e_good["id"]).get("state") == "shipped"
            and V.entry(S[0], e_bad["id"]).get("state") == "left_out"
            and bad_gate in str(V.entry(S[0], e_bad["id"]).get("note") or ""),
            "drive --auto-drop isolates failing named gate, moves offender to left_out, and ships remaining batch",
        )

        # 10d. drive --auto-drop isolates entries[0] on step=='sync' gate failure; never drops on deploy failure
        put(D / "build" / "verify_iso.py", (
            "import pathlib, sys\n"
            "app = pathlib.Path(__file__).resolve().parent.parent.parent / 'isabi-app'\n"
            "sys.exit(1 if (app / 'js' / 'iso_bad.js').exists() else 0)\n"
        ))
        git(D, "add", "build/verify_iso.py")
        git(D, "commit", "-q", "-m", "add verify_iso.py on main")
        git(D, "push", "-q", "origin", "HEAD:main")
        e_iso_bad = join(1, "iso_bad")
        e_iso_ok = join(2, "iso_ok")
        tick()
        real_fake_exec = RB._lead_exec

        def sync_iso_fail_exec(unit, log, env, cwd):
            rc = real_fake_exec(unit, log, env, cwd)
            # the gate fails inside sync_app.py and when drive runs it again by itself on the batch
            if unit["key"] in ("sync", "alone:isabi/build/verify_iso.py") and (cwd.parent / "isabi-app" / "js" / "iso_bad.js").exists():
                log.write_text("ERROR: release gate isabi/build/verify_iso.py failed (exit 1) in sync_app.py!\n", encoding="utf-8")
                return 1
            return rc

        RB._lead_exec = sync_iso_fail_exec
        try:
            (st_iso, _msg_iso), out_iso = said(RB.drive, D, holder="driver", poll_s=0, auto_drop=True)
        finally:
            RB._lead_exec = real_fake_exec
        check(
            st_iso == "EMPTY"
            and f"[drive] auto-drop {e_iso_bad['id']}:" in out_iso
            and "isabi/build/verify_iso.py failed (isolated)" in str(V.entry(S[0], e_iso_bad["id"]).get("note") or "")
            and V.entry(S[0], e_iso_bad["id"]).get("state") == "left_out"
            and V.entry(S[0], e_iso_ok["id"]).get("state") == "shipped",
            "drive --auto-drop isolates failing sync_app.py gate to entries[0] (not blind last-merged) and ships entries[1]",
        )
        # A batch that stops at the deploy after every check passed (2026-12-01, v19.6.502: a server error seconds
        # after the upload left it live and unpushed for 20 minutes): drive --auto-drop runs that step once more after
        # a wait and carries on from it; a second failure stops it with the lock held, and nobody is ever dropped.
        e_dep = join(1, "ad_deploy")
        tick()
        fail["deploy"] = 1
        n_dep, l_dep = len(calls), len(batch_log.read_text(encoding="utf-8").splitlines())
        (st_dep, _msg_dep), out_dep = said(RB.drive, D, holder="driver", poll_s=0, auto_drop=True)
        fail.clear()
        dep_events = [json.loads(ln).get("event") for ln in batch_log.read_text(encoding="utf-8").splitlines()[l_dep:] if ln.strip()]
        check(
            st_dep == "EMPTY" and V.entry(S[0], e_dep["id"]).get("state") == "shipped"
            and keys(n_dep).count("deploy") == 2 and keys(n_dep).count("sync") == 1
            and "running that step again" in out_dep and dep_events == ["failed", "retry", None],
            "drive --auto-drop: a batch that stops at the deploy is run on once after a wait, from that step, and ships",
        )
        e_dep2 = join(1, "ad_deploy2")
        tick()
        fail["deploy"] = 2
        n_dep2 = len(calls)
        (st_dep2, msg_dep2), _ = said(RB.drive, D, holder="driver", poll_s=0, auto_drop=True)
        fail.clear()
        check(
            st_dep2 == "FAILED" and "stopped at step deploy" in msg_dep2 and keys(n_dep2).count("deploy") == 2
            and V.entry(S[0], e_dep2["id"]).get("state") == "waiting" and RL.held_by_me(RL.read_remote_lock(S[0])[1], D),
            "a deploy that fails a second time stops drive with the lock held; drive --auto-drop never drops a change for it",
        )
        quiet(RB.abort, D)
        quiet(RB.leave, S[0], e_dep2["id"])
        # The same for a push that fails once (a network blip): run on, and nothing before it runs again.
        e_psh = join(1, "ad_push")
        tick()
        fail["push:site"] = 1
        n_psh = len(calls)
        (st_psh, _msg_psh), _out_psh = said(RB.drive, D, holder="driver", poll_s=0, auto_drop=True)
        fail.clear()
        check(
            st_psh == "EMPTY" and V.entry(S[0], e_psh["id"]).get("state") == "shipped" and keys(n_psh).count("push:site") == 2
            and keys(n_psh).count("push:app") == 1 and keys(n_psh).count("deploy") == 1 and keys(n_psh).count("sync") == 1,
            "drive --auto-drop: a batch that stops at a push is run on once from that push: no second deploy, no second sync",
        )
        # A deploy step that failed may have uploaded before it failed: if the lock is then lost, the record is not
        # cleared as "before it deployed" (live may be ahead of main; a person looks).
        e_dl = join(1, "ad_deploy_lost")
        tick()
        fail["deploy"] = 1
        (st_dl1, _m), _o = said(RB.lead, D, holder="driver")
        fail.clear()
        quiet(RL.release, D, force=True)
        (st_dl2, msg_dl2), _o = said(RB.drive, D, holder="driver", poll_s=0, auto_drop=True, wait_s=0)
        check(st_dl1 == "FAILED" and st_dl2 == "FAILED" and "deployed from here and not pushed" in msg_dl2
              and bool(RB._local_json(D, RB.BATCH_FILE)),
              "a batch whose deploy step failed and whose lock is gone is not cleared as never deployed")
        led_dl = RB._local_json(D, RB.LEAD_FILE)
        check(bool(led_dl.get("deployStarted")) and [f.get("key") for f in led_dl.get("failed") or []] == ["deploy"],
              "lead writes down that the deploy command was started, before it starts it")
        quiet(RB.abort, D)
        RB._write_local_json(D, RB.LEAD_FILE, None)
        # ...but a deploy lead refused before starting its command (the committed bundle is not the batch's) uploaded
        # nothing: that record still clears by itself, as before, and the change ships with the next batch.
        real_synced = RB._synced_shell
        synced_calls = [0]

        def refused_at_the_deploy(cwd_s, batch_s):   # the commit step asks once and gets the real answer
            synced_calls[0] += 1
            return real_synced(cwd_s, batch_s) if synced_calls[0] == 1 else (False, "refused in this check: the bundle is not the batch's")

        RB._synced_shell = refused_at_the_deploy
        try:
            (st_dl3, _m), _o = said(RB.lead, D, holder="driver")
        finally:
            RB._synced_shell = real_synced
        led_dl3 = RB._local_json(D, RB.LEAD_FILE)
        quiet(RL.release, D, force=True)
        (st_dl4, msg_dl4), out_dl4 = said(RB.drive, D, holder="driver", poll_s=0, auto_drop=True, wait_s=0, batches=1)
        check(st_dl3 == "FAILED" and "commit" in (led_dl3.get("done") or []) and not led_dl3.get("deployStarted")
              and [f.get("key") for f in led_dl3.get("failed") or []] == ["deploy"]
              and "deployed from here and not pushed" not in msg_dl4 and "lost its release lock before it deployed" in out_dl4
              and V.entry(S[0], e_dl["id"]).get("state") == "shipped",
              "a deploy that was refused before its command started does not stop drive for a person: the record is "
              "cleared and the change ships")
        check(RB.POST_COMMIT_STEPS == ("deploy", "push") and RB.POST_COMMIT_RERUNS_PER_BATCH == 1
              and not set(RB.POST_COMMIT_STEPS) & set(RB.PRE_DEPLOY_STEPS),
              "only the deploy and the pushes are run on by drive, once: no step that judges a change is among them")

        # 12. drive --auto-drop leaves nobody out on a guess (owner 2026-11-30). A shared check that fails for the batch
        # as a whole: part of the batch is set aside quietly, the rest is tried again with that check first, and a
        # change is left out only when the check passes with that one change taken away.
        def fails_with(marker: str, key: str):
            """A step runner whose `key` fails while js/<marker> is in the isabi-app tree (so it passes on main)."""
            def run(unit, log, env, cwd):
                rc = fake_exec(unit, log, env, cwd)
                if unit["key"] == key and (cwd.parent / "isabi-app" / "js" / marker).exists():
                    return 1
                return rc
            return run

        def driven(runner=None, **kw) -> tuple[str, str, str]:
            """drive --auto-drop with `runner` standing in for the steps: (state, message, everything printed)."""
            RB._lead_exec = runner or fake_exec
            try:
                (state_d, msg_d), out_d = said(RB.drive, D, holder="driver", poll_s=0, auto_drop=True, **kw)
            finally:
                RB._lead_exec = fake_exec
            return state_d, msg_d, out_d

        def log_lines() -> list[str]:
            return batch_log.read_text(encoding="utf-8").splitlines() if batch_log.exists() else []

        def events(since: int) -> list[str]:
            return [str(json.loads(ln).get("event") or "shipped") for ln in log_lines()[since:] if ln.strip()]

        def log_len() -> int:
            return len(log_lines())

        check(V.entry(S[0], e_bad["id"]).get("gateFailed") is True and V.entry(S[0], e_iso_bad["id"]).get("gateFailed") is True,
              "a change left out for a failed gate carries gateFailed (a merge clash never does)")

        def unit_of(n: int, **kw) -> list[dict]:
            return [{"id": f"e{n}", **kw}]

        check([len(RB._pick_peel([unit_of(i) for i in range(n)])) for n in (2, 3, 4, 5, 6)] == [1, 1, 2, 2, 3]
              and RB._pick_peel([unit_of(i) for i in range(3)])[0][0]["id"] == "e2"
              and [u[0]["id"] for u in RB._pick_peel([unit_of(i) for i in range(6)])] == ["e3", "e4", "e5"],
              "set aside from the back: the last change, and the later half of a batch of four or more")
        check([u[0]["id"] for u in RB._pick_peel([unit_of(0, suspect=True), unit_of(1), unit_of(2, probeHint={"sig": "x"})])] == ["e0"]
              and [u[0]["id"] for u in RB._pick_peel([unit_of(0), unit_of(1, probeHint={"sig": "x"}), unit_of(2)])] == ["e1"],
              "a change that came back after a failed gate is set aside first, then one an earlier batch passed without")

        # 12a. three changes, the middle one breaks a suite nobody named: the last is set aside (and cleared), then
        # the middle one, and only that one is left out; the suite that failed runs first on each smaller batch
        pa, pb, pc = join(1, "pl_a"), join(2, "pl_bad"), join(3, "pl_c")
        tick()
        n_pl, l_pl = len(calls), log_len()
        st_pl, _msg, out_pl = driven(fails_with("pl_bad.js", "main:boot"))
        e_pb, e_pc = V.entry(S[0], pb["id"]), V.entry(S[0], pc["id"])
        check(st_pl == "EMPTY" and V.entry(S[0], pa["id"]).get("state") == "shipped" and e_pc.get("state") == "shipped"
              and not e_pc.get("leftOutAt") and f"setting aside {pc['id']}" in out_pl
              and f"still fails without {pc['id']}" in out_pl and "auto-drop" not in out_pl,
              "a shared suite fails for a batch of three: the last change is set aside, the batch still fails without it, "
              "so it is never left out and ships in the next batch")
        check(e_pb.get("state") == "left_out" and e_pb.get("gateFailed") is True and "main:boot" in str(e_pb.get("note"))
              and "passed without it" in str(e_pb.get("note")) and e_pb.get("leftOutBy") == "driver",
              "the change the suite passes without is the one left out, and its entry says so")
        check(keys(n_pl)[:8] == ["main:desktop", "main:mobile", "main:boot", "main:boot", "main:boot", "main:boot", "main:boot", "main:desktop"],
              "after changes are set aside the check that failed runs first, so a batch that still fails says so at once")
        ev_pl = events(l_pl)
        check(ev_pl.count("set_aside") == 2 and ev_pl.count("cleared") == 1 and ev_pl.count("left_out") == 1
              and ev_pl.count("failed") == 2 and ev_pl.count("shipped") == 2,
              "the batch log has a line for every failed step, set-aside, cleared and left-out change, beside the shipped batches")

        # 12b. the change comes back still failing: it is marked suspect and is the first one set aside, wherever it stands
        V.feature(apps[1], "wt/pl_bad", {"js/pl_bad.js": "pl_bad, joined again\n"})
        tick()
        sb = quiet(RB.join, S[1], holder="session 2", summary="pl_bad change", app_branch="wt/pl_bad")
        y1, y2 = join(1, "sp_y1"), join(3, "sp_y2")
        tick()
        st_sp, _msg, out_sp = driven(fails_with("pl_bad.js", "main:boot"))
        check(sb.get("suspect") is True and st_sp == "EMPTY" and out_sp.count("setting aside") == 1
              and f"setting aside {sb['id']} " in out_sp and V.entry(S[0], sb["id"]).get("state") == "left_out"
              and all(V.entry(S[0], y["id"]).get("state") == "shipped" for y in (y1, y2)),
              "a change that joins again after a failed gate is suspect: first in line, it is still the one set aside "
              "first, and it shares its batch with the others instead of taking one alone")
        m1 = join(1, "mc_one")
        quiet(RB._set_fields, S[0], m1["id"], {"state": "left_out", "note": "it does not merge cleanly"})
        V.feature(apps[0], "wt/mc_one", {"js/mc_one.js": "mc_one, rebased\n"})
        tick()
        m2 = quiet(RB.join, S[0], holder="session 1", summary="mc_one change", app_branch="wt/mc_one")
        check(m2.get("state") == "waiting" and not m2.get("suspect"),
              "a change left out for a merge clash joins again as an ordinary change")
        quiet(RB.leave, S[0], m2["id"])
        quiet(RB.leave, S[1], sb["id"])

        # 12c. a batch of four: the later half is set aside; the rest passes, so the cause is among two and nobody is
        # blamed yet. Next batch they go first; the one left alone is checked against main before it is left out.
        h = [join(1 + i % 3, f"hv_{i}") for i in range(1, 5)]
        tick()
        l_hv = log_len()
        st_h1, _msg, out_h1 = driven(fails_with("hv_3.js", "main:mobile"), max_changes=4, batches=1)
        eh = [V.entry(S[0], x["id"]) for x in h]
        check(st_h1 == "DONE" and [e.get("state") for e in eh] == ["shipped", "shipped", "waiting", "waiting"]
              and f"setting aside {h[2]['id']}, {h[3]['id']}" in out_h1 and all(e.get("probeHint") for e in eh[2:])
              and not any(e.get("leftOutAt") or e.get("batch") for e in eh[2:]) and "undecided" in events(l_hv),
              "of four, the later two are set aside together; the first two ship; the two stay in line unblamed, marked "
              "to be checked first")
        n_hv = len(calls)
        st_h2, _msg, out_h2 = driven(fails_with("hv_3.js", "main:mobile"), max_changes=4)
        eh = [V.entry(S[0], x["id"]) for x in h]
        check(st_h2 == "EMPTY" and eh[2].get("state") == "left_out" and "main passes it alone" in str(eh[2].get("note"))
              and eh[3].get("state") == "shipped" and not eh[3].get("leftOutAt")
              and f"setting aside {h[3]['id']} " in out_h2 and f"auto-drop {h[2]['id']}: main:mobile failed (main passes it alone)" in out_h2,
              "next batch: one of the two is set aside and cleared; the other, alone in the batch, is left out once the "
              "same suite has passed on main alone")
        check(keys(n_hv).count("main:mobile") == 6,
              "the suite ran twice on the two, twice on the one, once on main alone, and once on the batch that shipped")

        # 12d. a suite that fails on main itself: nobody is left out, the batch goes back, and drive holds off
        r1 = join(2, "red_one")
        tick()
        fail["main:desktop"] = 4  # twice in the batch, twice more on main alone
        st_r1, msg_r1, _out = driven()
        e_r1 = V.entry(S[0], r1["id"])
        red_file = RL.git_dir(D) / RB.MAIN_RED_FILE
        check(st_r1 == "FAILED" and "fails on main itself" in msg_r1 and e_r1.get("state") == "waiting" and not e_r1.get("batch")
              and not e_r1.get("leftOutAt") and RL.read_remote_lock(S[0]) == ("", {}) and red_file.exists()
              and not (RL.git_dir(D) / RB.BATCH_FILE).exists(),
              "a suite that also fails on main alone leaves nobody out: the change is back in line and the lock is free")
        n_red = spawned[0]
        st_r2, msg_r2, _out = driven()
        check(st_r2 == "FAILED" and "failed on main itself" in msg_r2 and spawned[0] == n_red,
              "while main stays where it was, drive --auto-drop leads no batch into the same failure")
        tick(RB.MAIN_RED_HOLD_MIN * 60 + 60)
        st_r3, _msg, _out = driven()
        check(st_r3 == "EMPTY" and V.entry(S[0], r1["id"]).get("state") == "shipped" and not red_file.exists(),
              "after the hold drive leads again and the change ships")

        # 12e. a sync_app.py gate that fails in the step but passes when run alone: the step is run again, nobody set aside
        f1, f2 = join(1, "fl_a"), join(2, "fl_b")
        tick()
        flaked = [0]

        def sync_fails_once(unit, log, env, cwd):
            rc = fake_exec(unit, log, env, cwd)
            if unit["key"] == "sync" and not flaked[0]:
                flaked[0] = 1
                log.write_text("ERROR: release gate isabi/build/verify_iso.py failed (exit 1) in sync_app.py!\n", encoding="utf-8")
                return 1
            return rc

        l_fl = log_len()
        st_fl, _msg, out_fl = driven(sync_fails_once)
        check(st_fl == "EMPTY" and all(V.entry(S[0], x["id"]).get("state") == "shipped" for x in (f1, f2))
              and "passes when run alone" in out_fl and "setting aside" not in out_fl and "auto-drop" not in out_fl
              and "retry" in events(l_fl),
              "a gate that fails once in sync_app.py and passes alone on the same batch is run again: nobody is set aside")

        # 12f. this PC offline: one more try, then drive stops with the batch whole
        o1 = join(3, "off_one")
        tick()

        def sync_offline(unit, log, env, cwd):
            rc = fake_exec(unit, log, env, cwd)
            if unit["key"] == "sync" and extra.get("offline"):
                log.write_text("fatal: unable to access 'https://example.invalid/': Could not resolve host: example.invalid\n",
                               encoding="utf-8")
                return 1
            return rc

        # Offline is asked of the network, never read from a gate's output (some gates go offline on purpose).
        real_offline = RB._pc_offline
        check(real_offline(D) is False, "a PC that can reach the repository is not offline, whatever a gate printed")
        RB._pc_offline = lambda _cwd: bool(extra.get("offline"))
        extra["offline"] = True
        n_off = len(calls)
        st_o1, msg_o1, out_o1 = driven(sync_offline)
        e_o1 = V.entry(S[0], o1["id"])
        check(st_o1 == "FAILED" and "offline" in msg_o1 and keys(n_off).count("sync") == 2 and e_o1.get("state") == "waiting"
              and (e_o1.get("batch") or {}).get("lockId") and RL.held_by_me(RL.read_remote_lock(S[0])[1], D)
              and "setting aside" not in out_o1 and "auto-drop" not in out_o1,
              "a step that fails with this PC offline is tried once more, then drive stops: nobody left out, the batch intact")
        extra.pop("offline")
        st_o2, _msg, _out = driven(sync_offline)
        RB._pc_offline = real_offline
        check(st_o2 == "EMPTY" and V.entry(S[0], o1["id"]).get("state") == "shipped",
              "back online, drive carries on with the same batch and ships it")

        # 12g. changes built on each other are set aside together; of the stack, the last one is left out
        g1 = join(1, "st_g")
        V.feature(apps[1], "wt/st_base", {"js/st_base.js": "st_base\n"})
        tick()
        k1 = quiet(RB.join, S[1], holder="session 2", summary="st_base change", app_branch="wt/st_base")
        V.stacked(apps[2], "wt/st_top", "wt/st_base", {"js/st_top.js": "st_top\n"})
        tick()
        k2 = quiet(RB.join, S[2], holder="session 3", summary="st_top change", app_branch="wt/st_top")
        tick()
        st_st, _msg, out_st = driven(fails_with("st_top.js", "main:boot"))
        check(st_st == "EMPTY" and f"setting aside {k1['id']}, {k2['id']}" in out_st
              and V.entry(S[0], g1["id"]).get("state") == "shipped" and V.entry(S[0], k1["id"]).get("state") == "shipped"
              and not V.entry(S[0], k1["id"]).get("leftOutAt") and V.entry(S[0], k2["id"]).get("state") == "left_out"
              and V.entry(S[0], k2["id"]).get("gateFailed") is True,
              "a change and the one built on it are set aside together; the upper one is left out, the lower one ships")

        # 12h. a command that rewrites the trees was cut off (a check of main alone, or a rebuild after a drop or a
        # set-aside): the trees are not the batch on record, so lead refuses them and drive gives the batch back
        bf = RL.git_dir(D) / RB.BATCH_FILE
        for flag, name in (("baseline", "cut_main"), ("rebuilding", "cut_build")):
            c1 = join(1, name)
            tick()
            quiet(RB.take, D, holder="driver")
            doc = json.loads(bf.read_text(encoding="utf-8"))
            doc[flag] = {"at": "2026-11-30T00:00:00Z"}
            bf.write_text(json.dumps(doc), encoding="utf-8")
            n_cut = len(calls)
            (st_cut, msg_cut), _ = said(RB.lead, D)
            ran_cut = keys(n_cut)
            st_rec, _msg, out_rec = driven()
            check(st_cut == "FAILED" and "cut off" in msg_cut and not ran_cut and st_rec == "EMPTY"
                  and "giving the batch back" in out_rec and V.entry(S[0], c1["id"]).get("state") == "shipped",
                  f"a cut-off {flag} never has the wrong trees gated or deployed: lead runs nothing, drive starts the batch afresh")
        t1 = join(2, "cut_peel")
        t2 = join(3, "cut_peel2")
        tick()
        quiet(RB.take, D, holder="driver")
        seen_flag: list[bool] = []
        real_assemble = RB._assemble

        def spying_assemble(*a, **k):
            seen_flag.append(bool(json.loads(bf.read_text(encoding="utf-8")).get("rebuilding")))
            return real_assemble(*a, **k)

        RB._assemble = spying_assemble
        try:
            quiet(RB._peel, D, [t2["id"]], probe={"sig": "main:boot", "peeled": [], "units": 0})
            flag_after_peel = bool(json.loads(bf.read_text(encoding="utf-8")).get("rebuilding"))
            t2_aside = V.entry(S[0], t2["id"])
            quiet(RB.drop, D, t1["id"], reason="spy", reset=True)  # the batch refills with the change set aside
            flag_after_drop = bool(json.loads(bf.read_text(encoding="utf-8")).get("rebuilding"))
        finally:
            RB._assemble = real_assemble
        check(seen_flag == [True, True] and not flag_after_peel and not flag_after_drop
              and t2_aside.get("state") == "waiting" and not t2_aside.get("batch") and not t2_aside.get("leftOutAt"),
              "while a set-aside or a drop rebuilds the trees the batch file says so, and no longer once the new batch is "
              "written; the change set aside is plain waiting")
        quiet(RB.leave, S[1], t1["id"])
        st_t2, _msg, _out = driven()
        check(st_t2 == "EMPTY" and V.entry(S[0], t2["id"]).get("state") == "shipped", "the change that was set aside ships next")

        # 12j. a sync_app.py gate that fails inside the step every time but passes by itself: running it alone proves
        # nothing, so it is never used to blame. Only the whole step answers, and the last change left is not blamed
        # on a check of main that cannot be made: it goes back to the line and waits for company.
        iso_line = "ERROR: release gate isabi/build/verify_iso.py failed (exit 1) in sync_app.py!\n"
        iso_alone = "alone:isabi/build/verify_iso.py"

        def sync_fails_in_step(unit, log, env, cwd):
            rc = fake_exec(unit, log, env, cwd)
            if unit["key"] == "sync" and extra.get("instep"):
                log.write_text(iso_line, encoding="utf-8")
                return 1
            return rc

        n1, n2 = join(1, "in_a"), join(2, "in_b")
        tick()
        extra["instep"] = True
        n_in, l_in = len(calls), log_len()
        real_isolate, isolated = RB._isolate_sync_gate_culprit, []

        def spying_isolate(cwd, app, entries, repo_k, rel_k, main_red=None):  # would blame the newest change, were it asked
            isolated.append(rel_k)
            return entries[-1]["id"]

        RB._isolate_sync_gate_culprit = spying_isolate
        try:
            st_in, msg_in, out_in = driven(sync_fails_in_step)
        finally:
            RB._isolate_sync_gate_culprit = real_isolate
        check(not isolated, "a gate that passes by itself on the batch is never tried on each change by itself either")
        en = [V.entry(S[0], x["id"]) for x in (n1, n2)]
        check(st_in == "HELD" and "none can be led now" in msg_in and all(e.get("state") == "waiting" for e in en)
              and not any(e.get("leftOutAt") or e.get("batch") for e in en) and RL.read_remote_lock(S[0]) == ("", {})
              and "auto-drop" not in out_in and "left_out" not in events(l_in) and not red_file.exists(),
              "a gate that only fails inside sync_app.py leaves nobody out: not the change set aside, not the last one left")
        check(keys(n_in).count("sync") == 6 and keys(n_in).count(iso_alone) == 6 and f"setting aside {n2['id']}" in out_in
              and f"still fails without {n2['id']}" in out_in and all(RB._held(e) for e in en)
              and (en[0].get("hold") or {}).get("with") == [n2["id"]] and events(l_in).count("held") == 2,
              "it is seen twice on each batch and the smaller batch is judged by the whole step, never by the gate alone; the "
              "last one left is held, the one cleared is led by itself once (not again beside the one it failed with), then held too")
        n_held = spawned[0]
        st_in2, msg_in2, _out = driven(sync_fails_in_step)
        check(st_in2 == "HELD" and "none can be led now" in msg_in2 and spawned[0] == n_held and RB.take(D, holder="driver", quiet=True)["entries"] == []
              and RL.read_remote_lock(S[0]) == ("", {}),
              "while nothing but held changes wait, nothing is led: not by drive, not by a take")
        extra.pop("instep")
        n3 = join(3, "in_c")
        tick()
        st_in3, _msg, _out = driven(sync_fails_in_step, batches=1)
        check(st_in3 == "DONE" and all(V.entry(S[0], x["id"]).get("state") == "shipped" for x in (n1, n2, n3))
              and V.entry(S[0], n3["id"]).get("shippedVersion") == V.entry(S[0], n1["id"]).get("shippedVersion"),
              "another change joins: the held ones ride in its batch, where a failure could be told apart")

        # 12k. a sync_app.py gate that fails by itself with one change in the batch: the gate alone runs first on the
        # smaller batch, and the change it passes without is left out; a change alone in its batch is checked against main
        def gate_fails_with(*markers: str):
            def run(unit, log, env, cwd):
                rc = fake_exec(unit, log, env, cwd)
                if unit["key"] in ("sync", iso_alone) and any((cwd.parent / "isabi-app" / "js" / m).exists() for m in markers):
                    if unit["key"] == "sync":
                        log.write_text(iso_line, encoding="utf-8")
                    return 1
                return rc
            return run

        q1, q2 = join(1, "pr_ok"), join(2, "pr_bad")
        tick()
        n_pr = len(calls)
        st_pr, _msg, out_pr = driven(gate_fails_with("pr_bad.js"))
        e_q2 = V.entry(S[0], q2["id"])
        k_pr = keys(n_pr)
        check(st_pr == "EMPTY" and V.entry(S[0], q1["id"]).get("state") == "shipped" and e_q2.get("state") == "left_out"
              and e_q2.get("gateFailed") is True and "isabi/build/verify_iso.py" in str(e_q2.get("note"))
              and "passed without it" in str(e_q2.get("note")) and f"setting aside {q2['id']}" in out_pr,
              "a gate that fails by itself with a change in the batch and passes by itself without it: that change is left out")
        check(k_pr.count("sync") == 2 and k_pr.index(iso_alone, k_pr.index("sync") + 2) < k_pr.index("main:desktop", k_pr.index("sync")),
              "on the smaller batch the gate that failed runs alone ahead of every other step")
        q3 = join(3, "pr_bad2")
        tick()
        st_p3, _msg, out_p3 = driven(gate_fails_with("pr_bad2.js"))
        check(st_p3 == "EMPTY" and V.entry(S[0], q3["id"]).get("state") == "left_out"
              and f"auto-drop {q3['id']}: isabi/build/verify_iso.py failed (main passes it alone)" in out_p3,
              "alone in its batch, a change is left out for a gate once the same gate has passed by itself on main")
        quiet(RB.leave, S[1], q2["id"])
        quiet(RB.leave, S[2], q3["id"])

        # 12l. a command that cannot be started is the PC, not a change; a step that names no gate cannot be checked on main
        x1 = join(1, "ns_one")
        tick()

        def no_start(unit, log, env, cwd):
            rc = fake_exec(unit, log, env, cwd)
            return -2 if unit["key"] == "main:desktop" and extra.get("nostart") else rc

        extra["nostart"] = True
        st_ns, msg_ns, out_ns = driven(no_start)
        e_x1 = V.entry(S[0], x1["id"])
        check(st_ns == "FAILED" and "could not be started" in msg_ns and e_x1.get("state") == "waiting"
              and not e_x1.get("leftOutAt") and (e_x1.get("batch") or {}).get("lockId") and "auto-drop" not in out_ns
              and RL.held_by_me(RL.read_remote_lock(S[0])[1], D),
              "a suite that cannot be started on this PC leaves nobody out: drive stops with the batch intact")
        extra.pop("nostart")
        fail["sync"] = 2  # twice, and the log names no gate
        st_ng, msg_ng, out_ng = driven(no_start)
        e_x1 = V.entry(S[0], x1["id"])
        check(st_ng == "HELD" and "none can be led now" in msg_ng and "nobody is left out" in out_ng
              and e_x1.get("state") == "waiting" and RB._held(e_x1)
              and not e_x1.get("leftOutAt") and not e_x1.get("batch") and "auto-drop" not in out_ng
              and RL.read_remote_lock(S[0]) == ("", {}),
              "a step that fails twice without naming a gate, for a change alone in its batch, leaves nobody out")
        tick(RB.ALONE_HOLD_MIN * 60 + 60)
        st_ng2, _msg, _out = driven()
        check(st_ng2 == "EMPTY" and V.entry(S[0], x1["id"]).get("state") == "shipped", "after the hold it is led again and ships")

        # 12m. a gate two changes named is neither one's own claim: the one that breaks it is found like any shared check
        w1, w2 = join(1, "tw_ok", gates=(ga,)), join(2, "tw_bad", gates=(ga,))
        tick()
        st_tw, _msg, out_tw = driven(fails_with("tw_bad.js", f"gates:{ga}"))
        check(st_tw == "EMPTY" and V.entry(S[0], w1["id"]).get("state") == "shipped" and not V.entry(S[0], w1["id"]).get("leftOutAt")
              and V.entry(S[0], w2["id"]).get("state") == "left_out" and f"auto-drop {w1['id']}" not in out_tw,
              "two changes name the same gate and the second breaks it: the first is not blamed for naming it first")
        w3, w4 = join(1, "tw2_bad", gates=(ga,)), join(3, "tw2_ok", gates=(ga,))
        tick()
        st_t2, _msg, out_t2 = driven(fails_with("tw2_bad.js", f"gates:{ga}"))
        check(st_t2 == "EMPTY" and V.entry(S[0], w4["id"]).get("state") == "shipped" and not V.entry(S[0], w4["id"]).get("leftOutAt")
              and V.entry(S[0], w3["id"]).get("state") == "left_out" and f"setting aside {w4['id']}" in out_t2
              and f"auto-drop {w3['id']}: gates:{ga} failed" in out_t2,
              "the first one breaks it: the second is set aside, and the first is left out when the gate fails with it "
              "alone in the batch (then it is the only one naming it)")
        quiet(RB.leave, S[1], w2["id"])
        quiet(RB.leave, S[0], w3["id"])

        # 12n. the smaller batch must stand on the same ground and pass cleanly, or its passing singles nobody out
        # (a) the check fails once more without the change set aside, then passes on lead's own second run
        v1, v2 = join(1, "fk_a"), join(2, "fk_b")
        tick()
        fail["main:boot"] = 3  # twice on the two, once more on the one; then it passes
        st_fk, _msg, out_fk = driven()
        e_v2 = V.entry(S[0], v2["id"])
        check(st_fk == "EMPTY" and f"setting aside {v2['id']}" in out_fk and "auto-drop" not in out_fk
              and all(V.entry(S[0], x["id"]).get("state") == "shipped" for x in (v1, v2)) and not e_v2.get("leftOutAt"),
              "the check fails again without the change set aside and passes only on a second run: nobody is left out")
        fz1 = quiet(RB._set_fields, S[0], v1["id"], {"suspect": True, "solo": True})
        V.feature(apps[0], "wt/fk_a", {"js/fk_a.js": "fk_a, a later change on the same branch\n"})
        tick()
        v1b = quiet(RB.join, S[0], holder="session 1", summary="fk_a change", app_branch="wt/fk_a")
        check(fz1 is not None and v1b.get("state") == "waiting" and not v1b.get("suspect") and not v1b.get("solo"),
              "a later change on a branch whose earlier entry shipped starts clean: neither suspect nor --solo is carried over")
        quiet(RB.leave, S[0], v1b["id"])
        # (a2) the same for the sync step, which lead does not run twice by itself
        v5, v6 = join(1, "fs_a"), join(2, "fs_b")
        tick()
        fail["sync"] = 3  # twice on the two, once more on the one; then it passes
        st_fs, _msg, out_fs = driven()
        check(st_fs == "EMPTY" and f"setting aside {v6['id']}" in out_fs and "auto-drop" not in out_fs
              and all(V.entry(S[0], x["id"]).get("state") == "shipped" for x in (v5, v6)) and not V.entry(S[0], v6["id"]).get("leftOutAt"),
              "the sync step fails once more without the change set aside, then passes: nobody is left out")
        # (b) a main moves between the failure and the smaller batch (a fix landed): its passing may be main's doing
        v3, v4 = join(1, "mv_a"), join(3, "mv_b")
        tick()
        real_peel = RB._peel

        def peel_after_main_moved(cwd, entry_ids, **kw):
            git(seed_app, "fetch", "-q", "origin")
            git(seed_app, "checkout", "-q", "--detach", "origin/main")
            git(seed_app, "commit", "-q", "--allow-empty", "-m", "a fix lands on main")
            git(seed_app, "push", "-q", "origin", "HEAD:main")
            return real_peel(cwd, entry_ids, **kw)

        fail["main:boot"] = 2  # red on the old main; green once the fix is in
        RB._peel = peel_after_main_moved
        try:
            st_mv, _msg, out_mv = driven(batches=1)
        finally:
            RB._peel = real_peel
        e_v4 = V.entry(S[0], v4["id"])
        check(st_mv == "DONE" and f"setting aside {v4['id']}" in out_mv and V.entry(S[0], v3["id"]).get("state") == "shipped"
              and e_v4.get("state") == "waiting" and not e_v4.get("leftOutAt") and e_v4.get("probeHint"),
              "main moved while the batch was being judged: the change set aside is marked, never left out")
        st_mv2, _msg, _out = driven()
        check(st_mv2 == "EMPTY" and V.entry(S[0], v4["id"]).get("state") == "shipped", "and it ships in the next batch")

        # 12o. a change's own gate that cannot be started is still the PC, not the change
        z1 = join(1, "ng_one", gates=(ga,))
        tick()

        def gate_no_start(unit, log, env, cwd):
            rc = fake_exec(unit, log, env, cwd)
            return -2 if unit["key"] == f"gates:{ga}" and extra.get("nostart") else rc

        extra["nostart"] = True
        st_ng1, msg_ng1, out_ng1 = driven(gate_no_start)
        e_z1 = V.entry(S[0], z1["id"])
        check(st_ng1 == "FAILED" and "could not be started" in msg_ng1 and e_z1.get("state") == "waiting"
              and not e_z1.get("leftOutAt") and "auto-drop" not in out_ng1 and RL.held_by_me(RL.read_remote_lock(S[0])[1], D),
              "the gate a change named cannot be started on this PC: the change is not left out for it")
        extra.pop("nostart")
        st_ng3, _msg, _out = driven(gate_no_start)
        check(st_ng3 == "EMPTY" and V.entry(S[0], z1["id"]).get("state") == "shipped", "once it starts, the same batch ships")

        # 12p. the speed gate: only its own verdict (a screen clearly slower than main) is a verdict; a crash of it is not
        slow_line = ("FAILED: 12/12 correctness checks; 40 screens and 3 company switches timed; 1 failed (clearly slower than "
                     "origin/main, or a new screen over the line), 0 over the budget as warnings, 0 not measured; 0 uncaught errors")
        check(RB._speed_verdict("x\n" + slow_line + "\n")
              and not RB._speed_verdict("FAIL  speed budget gate did not complete - browser closed")
              and not RB._speed_verdict(slow_line.replace("12/12", "11/12"))
              and not RB._speed_verdict(slow_line.replace("0 uncaught", "1 uncaught"))
              and not RB._speed_verdict(slow_line.replace("0 not measured", "2 not measured"))
              and not RB._speed_verdict(slow_line.replace("1 failed (clearly slower than origin/main, or a new screen over the line)",
                                                          "1 failed (fixed rule)")),
              "the speed gate's verdict is read from its closing line: a crash, a failed check of its own, an uncaught "
              "error, an untimed screen or a run with no baseline is not one")
        speed_err = "ERROR: release gate isabi-app/build/verify_speed_budget.mjs failed (exit {rc}) in sync_app.py!\n"

        def speed_fails(text: str):
            def run(unit, log, env, cwd):
                rc = fake_exec(unit, log, env, cwd)
                if unit["key"] == "sync" and extra.get("speed"):
                    log.write_text(text, encoding="utf-8")
                    return 1
                return rc
            return run

        sp1 = join(2, "spd_crash")
        tick()
        extra["speed"] = True
        st_sc, msg_sc, out_sc = driven(speed_fails(speed_err.format(rc=2) + "FAIL  speed budget gate did not complete - browser closed\n"))
        e_sp1 = V.entry(S[0], sp1["id"])
        check(st_sc == "HELD" and "none can be led now" in msg_sc and e_sp1.get("state") == "waiting" and RB._held(e_sp1)
              and not e_sp1.get("leftOutAt") and "auto-drop" not in out_sc,
              "a speed gate that crashed, for a change alone in its batch, leaves nobody out")
        tick(RB.ALONE_HOLD_MIN * 60 + 60)
        st_sv, _msg, out_sv = driven(speed_fails(speed_err.format(rc=1) + slow_line + "\n"))
        extra.pop("speed")
        check(st_sv == "EMPTY" and V.entry(S[0], sp1["id"]).get("state") == "left_out"
              and f"auto-drop {sp1['id']}: isabi-app/build/verify_speed_budget.mjs failed (the speed gate times main beside it)" in out_sv,
              "a screen the speed gate itself found clearly slower than main: the change alone in the batch is left out")
        quiet(RB.leave, S[1], sp1["id"])
        # two changes, the speed gate crashes while the one with the screen change is in the tree: with it set aside the
        # gate has nothing to time and passes at once, which proves nothing about the change
        sc_b, sc_a = join(1, "sc_plain"), join(2, "sc_screen")
        tick()

        def speed_crashes_with_screen(unit, log, env, cwd):
            rc = fake_exec(unit, log, env, cwd)
            if unit["key"] == "sync" and (cwd.parent / "isabi-app" / "js" / "sc_screen.js").exists():
                log.write_text(speed_err.format(rc=2) + "FAIL  speed budget gate did not complete - browser closed\n", encoding="utf-8")
                return 1
            return rc

        l_sc = log_len()
        st_s2, _msg, out_s2 = driven(speed_crashes_with_screen)
        e_sca = V.entry(S[0], sc_a["id"])
        check(st_s2 == "HELD" and V.entry(S[0], sc_b["id"]).get("state") == "shipped" and e_sca.get("state") == "waiting"
              and not e_sca.get("leftOutAt") and RB._held(e_sca) and f"setting aside {sc_a['id']}" in out_s2
              and "auto-drop" not in out_s2 and "left_out" not in events(l_sc),
              "a speed gate that crashed with two changes in the batch: the one set aside is not left out when the rest passes")
        quiet(RB.leave, S[1], sc_a["id"])

        # 12q. a held change does not stand in the way of a --solo change behind it, and is not led alone in a loop
        hd = join(1, "hold_one")
        tick()
        fail["sync"] = 2
        st_hd, _msg, _out = driven()
        V.feature(apps[1], "wt/hold_solo", {"js/hold_solo.js": "hold_solo\n"})
        tick()
        hz = quiet(RB.join, S[1], holder="session 2", summary="hold_solo change", app_branch="wt/hold_solo", solo=True)
        tick()
        n_hq = len(calls)
        st_hz, _msg, _out = driven(batches=1)
        e_hd, e_hz = V.entry(S[0], hd["id"]), V.entry(S[0], hz["id"])
        check(st_hd == "HELD" and st_hz == "DONE" and e_hz.get("state") == "shipped" and e_hd.get("state") == "waiting"
              and not e_hd.get("leftOutAt") and keys(n_hq).count("sync") == 1,
              "a --solo change behind a held change leads its own batch past it; the held change is not led alone again first")
        n_hq2 = spawned[0]
        st_poll, msg_poll, _free = RB.poll_once(S[0], hd["id"])
        check(st_poll == "WAITING" and "is held until" in msg_poll and "nobody was left out" in msg_poll,
              "the session of a held change is told it is held and why, not that it is its turn to lead")
        st_hd2, _msg, _out = driven()
        check(st_hd2 == "HELD" and spawned[0] == n_hq2 and V.entry(S[0], hd["id"]).get("state") == "waiting",
              "a main that moved does not send the held change back alone")
        tick(RB.ALONE_HOLD_MIN * 60 + 60)
        st_hd3, _msg, _out = driven()
        check(st_hd3 == "EMPTY" and V.entry(S[0], hd["id"]).get("state") == "shipped", "when the hold runs out it is led again and ships")
        # the reverse: the held change is the --solo one. No company can share its batch, so the others go past it.
        V.feature(apps[0], "wt/solo_held", {"js/solo_held.js": "solo_held\n"})
        tick()
        sh = quiet(RB.join, S[0], holder="session 1", summary="solo_held change", app_branch="wt/solo_held", solo=True)
        tick()
        fail["sync"] = 2
        st_sh, _msg, _out = driven()
        sc = join(2, "solo_company")
        tick()
        n_sh = len(calls)
        st_sh2, _msg, _out = driven()
        e_sh = V.entry(S[0], sh["id"])
        check(st_sh == "HELD" and st_sh2 == "HELD" and V.entry(S[0], sc["id"]).get("state") == "shipped"
              and e_sh.get("state") == "waiting" and not e_sh.get("leftOutAt") and keys(n_sh).count("sync") == 1,
              "a held --solo change is not led alone again when another change joins: that change ships past it")
        tick(RB.ALONE_HOLD_MIN * 60 + 60)
        st_sh3, _msg, _out = driven()
        check(st_sh3 == "EMPTY" and V.entry(S[0], sh["id"]).get("state") == "shipped", "its hold runs out: it leads its own batch and ships")

        # 12r. a drop cut off after the left-out mark: the batch on record still lists the change, so nothing runs on it
        u1, u2 = join(1, "dc_a"), join(2, "dc_b")
        tick()
        quiet(RB.take, D, holder="driver")
        real_refill = RB._refill_after_drop

        def refill_cut_off(*_a, **_k):
            raise RL.LockError("fatal: unable to access the remote: Connection was reset")

        RB._refill_after_drop = refill_cut_off
        try:
            cut_kind, _cut_msg = raises(RB.drop, D, u1["id"], reason="spy", reset=True)
        finally:
            RB._refill_after_drop = real_refill
        doc = json.loads(bf.read_text(encoding="utf-8"))
        n_dc = len(calls)
        (st_dc, msg_dc), _ = said(RB.lead, D)
        ran_dc = keys(n_dc)
        st_dc2, _msg, out_dc2 = driven()
        check(bool(cut_kind) and V.entry(S[0], u1["id"]).get("state") == "left_out" and doc.get("rebuilding")
              and u1["id"] in [e["id"] for e in doc["entries"]] and st_dc == "FAILED" and "cut off" in msg_dc and not ran_dc
              and st_dc2 == "EMPTY" and "giving the batch back" in out_dc2 and V.entry(S[0], u2["id"]).get("state") == "shipped",
              "a drop cut off right after the left-out mark: lead runs nothing on the batch that still lists the change, "
              "drive gives it back, and the other change ships without it")
        git(seed_app, "fetch", "-q", "origin")
        check(V.is_ancestor(seed_app, u2["app"]["sha"], "origin/main") and not V.is_ancestor(seed_app, u1["app"]["sha"], "origin/main"),
              "nothing of the left-out change reached main")
        quiet(RB.leave, S[0], u1["id"])
        u3, u4 = join(1, "dl_a"), join(2, "dl_b")
        tick()
        quiet(RB.take, D, holder="driver")
        real_set = RB._set_fields

        def mark_then_lose_answer(cwd, entry_id, changes, **kw):
            out_e = real_set(cwd, entry_id, changes, **kw)
            if changes.get("state") == "left_out":
                raise RL.LockError("git push did not finish (TimeoutExpired)")
            return out_e

        RB._set_fields = mark_then_lose_answer
        try:
            lost_kind, _lost = raises(RB.drop, D, u3["id"], reason="spy", reset=True)
        finally:
            RB._set_fields = real_set
        doc = json.loads(bf.read_text(encoding="utf-8"))
        st_dl, _msg, out_dl = driven()
        check(bool(lost_kind) and doc.get("rebuilding") and st_dl == "EMPTY" and "giving the batch back" in out_dl
              and V.entry(S[0], u3["id"]).get("state") == "left_out" and V.entry(S[0], u4["id"]).get("state") == "shipped",
              "the left-out mark reached the line but its answer was lost: the batch file already says the batch is being "
              "rebuilt, so nothing ships the left-out change")
        quiet(RB.leave, S[0], u3["id"])

        # 12s. the pieces that decide blame, each on its own
        i1, i2 = join(1, "pc_a"), join(2, "pc_b")
        tick()
        real_merge, real_gate = RB._merge_entry, RB._run_sync_gate
        RB._merge_entry = lambda *_a, **_k: (False, "does not merge here", [], False)
        try:
            iso_merge = RB._isolate_sync_gate_culprit(D, D_app, [i1, i2], "isabi", "build/verify_iso.py")
        finally:
            RB._merge_entry = real_merge
        verdicts = iter(["pass", "fail", "pass"])  # main passes; the newest change fails once, then passes
        RB._run_sync_gate = lambda *_a, **_k: (next(verdicts), "")
        try:
            iso_flaky = RB._isolate_sync_gate_culprit(D, D_app, [i1, i2], "isabi", "build/verify_iso.py")
        finally:
            RB._run_sync_gate = real_gate
        check(iso_merge == "" and iso_flaky == "",
              "tried by itself, a change that does not merge alone, or that fails the gate once and not again, is not blamed")

        # 12s-2. a gate that fails on unchanged main (owner 2026-12-01): isolation says so when main fails it twice; a
        # screen-layout gate on the short list is then set aside; any other gate never is; a gate set aside comes back
        # when it passes on main again.
        GSA = RB.GSA
        aside_file = pathlib.Path(os.environ[GSA.SET_ASIDE_PATH_ENV])
        aside_file.unlink(missing_ok=True)
        MAY_G, NEVER_G = "isabi-app/build/verify_table_craft.mjs", "isabi-app/build/verify_perk_values.mjs"
        red: list[str] = []
        verdicts = iter(["fail", "fail"])
        RB._run_sync_gate = lambda *_a, **_k: (next(verdicts), "")
        try:
            iso_red = RB._isolate_sync_gate_culprit(D, D_app, [i1, i2], "isabi", "build/verify_iso.py", main_red=red)
        finally:
            RB._run_sync_gate = real_gate
        once: list[str] = []
        verdicts = iter(["fail", "pass"])
        RB._run_sync_gate = lambda *_a, **_k: (next(verdicts), "")
        try:
            iso_once = RB._isolate_sync_gate_culprit(D, D_app, [i1, i2], "isabi", "build/verify_iso.py", main_red=once)
        finally:
            RB._run_sync_gate = real_gate
        check(iso_red == "" and red == ["isabi/build/verify_iso.py"] and iso_once == "" and once == [],
              "isolation blames nobody when plain main fails the gate, and reports main as failing it only when it does twice")
        fake_batch = {"holder": "driver", "shell": "19.6.999", "lockId": "lk-aside", "entries": [i1, i2],
                      "base": {"app": "appsha0", "site": "sitesha0"}}
        l_as = log_len()
        said_as: list[str] = []
        never = RB._set_gate_aside(fake_batch, NEVER_G, key="sync", sig="sync:" + NEVER_G, ids=[i1["id"]], how="test", say=said_as.append)
        check(never is False and not aside_file.exists() and not said_as and "gate_set_aside" not in events(l_as),
              "a gate that is not on the short list is never set aside: nothing is written, the line holds as before")
        did_as = RB._set_gate_aside(fake_batch, MAY_G, key="sync", sig="sync:" + MAY_G, ids=[i1["id"]], how="test", say=said_as.append)
        live_as = GSA.load()
        check(did_as is True and set(live_as) == {MAY_G} and live_as[MAY_G]["main"] == {"app": "appsha0", "site": "sitesha0"}
              and "SET ASIDE" in " ".join(said_as) and "gate_set_aside" in events(l_as),
              "a screen-layout gate that fails on main is set aside, with the main it failed on, and the batch log says so")
        _st_as, out_as = said(RB._print_status, RB.status(S[0]))
        check("GATE SET ASIDE on this PC" in out_as and MAY_G in out_as, "status names a gate that is set aside")
        ran: list[str] = []

        def gate_spy(verdict):
            def run(_site, _app, repo_k, rel_k, **_k):
                ran.append(f"{repo_k}/{rel_k}")
                return verdict, ""
            return run

        now_main = {"site": RB._out(["rev-parse", "origin/main"], D), "app": RB._out(["rev-parse", "origin/main"], D_app)}
        RB._run_sync_gate = gate_spy("fail")
        try:
            quiet(RB._recheck_gates_set_aside, D, D_app, said_as.append)
        finally:
            RB._run_sync_gate = real_gate
        still = GSA.load()
        check(ran == [MAY_G] and set(still) == {MAY_G} and still[MAY_G]["main"] == now_main
              and still[MAY_G]["since"] == live_as[MAY_G]["since"],
              "main moved since it was set aside: the gate is tried on main again; it still fails, so it stays, its 48 hours unchanged")
        ran.clear()
        RB._run_sync_gate = gate_spy("pass")
        try:
            quiet(RB._recheck_gates_set_aside, D, D_app, said_as.append)
            unmoved = list(ran)
            GSA.add(MAY_G, why="again", main={"app": "older", "site": "older"})
            l_bk = log_len()
            quiet(RB._recheck_gates_set_aside, D, D_app, said_as.append)
        finally:
            RB._run_sync_gate = real_gate
        check(unmoved == [] and ran == [MAY_G] and GSA.load() == {} and "gate_back" in events(l_bk)
              and any("passes on main again" in x for x in said_as),
              "main has not moved: nothing is run; once it has and the gate passes there, the gate is taken out and runs again")
        notes_file = pathlib.Path(D) / "sync-notes-test.json"
        notes_file.write_text(json.dumps({"syncTiers": {"unit": 1.5}, "gateSecsTop": {"isabi/build/a.py": 2},
                                          "flakyGates": ["isabi-app/build/verify_x.mjs", "rm -rf /", 7],
                                          "setAsideGates": [MAY_G]}), encoding="utf-8")
        notes = RB._read_sync_notes(notes_file)
        tiers_n, _top_n = RB._read_sync_telemetry(notes_file)
        check(notes == {"flakyGates": ["isabi-app/build/verify_x.mjs"], "setAsideGates": [MAY_G]} and tiers_n == {"unit": 1.5}
              and not notes_file.exists() and RB._read_sync_notes(notes_file) == {},
              "the sync's notes (unsteady gates, gates set aside) are read before its timings; only names of checks are kept")
        quiet(RB.take, D, holder="driver")
        i3 = join(3, "pc_c")  # waits outside the batch, like a change that was set aside
        lead_doc = json.loads(bf.read_text(encoding="utf-8"))
        quiet(RB._probe_answered, D, dict(lead_doc, probe={"sig": "sync:isabi/build/verify_gone.py", "label": "isabi/build/verify_gone.py",
                                                            "confirmed": True, "units": 1, "peeled": [RB._slim(i3)]}), print)
        e_i3 = V.entry(S[0], i3["id"])
        quiet(RB._probe_answered, D, dict(lead_doc, probe={"sig": "main:boot", "label": "main:boot", "confirmed": True, "units": 1,
                                                            "peeled": [RB._slim(i2)]}), print)
        e_i2 = V.entry(S[0], i2["id"])
        check(e_i3.get("state") == "waiting" and e_i3.get("probeHint") and not e_i3.get("leftOutAt")
              and e_i2.get("state") == "waiting" and e_i2.get("probeHint") and not e_i2.get("leftOutAt"),
              "a change is not left out when the gate it would answer for is no longer in the smaller batch, nor when its "
              "own commits are still in the batch that goes on")
        st_pc, _msg, _out = driven()
        check(st_pc == "EMPTY" and all(V.entry(S[0], x["id"]).get("state") == "shipped" for x in (i1, i2, i3)),
              "and the three ship")

        # 12s-2b. the same through drive --auto-drop: a change alone in its batch, a sync gate that fails by itself on
        # the batch and on main alone. Not on the short list: main is red, the driver stops, nobody is left out, nothing
        # is set aside. On the short list: the gate is set aside, the batch is led again and ships.
        ISO_G = "isabi/build/verify_iso.py"

        def main_fails_gate(unit, log, env, cwd):
            rc = fake_exec(unit, log, env, cwd)
            if unit["key"] == iso_alone:
                return 1
            if unit["key"] == "sync" and ISO_G not in GSA.load():   # sync_app.py leaves a gate that is set aside out
                log.write_text(iso_line, encoding="utf-8")
                return 1
            return rc

        real_may = GSA.MAY_SET_ASIDE
        sa1 = join(1, "sa_one")
        tick()
        l_nv = log_len()
        st_nv, msg_nv, out_nv = driven(main_fails_gate)
        e_sa1 = V.entry(S[0], sa1["id"])
        check(st_nv == "FAILED" and "fails on main itself" in msg_nv and red_file.exists() and GSA.load() == {}
              and "gate_set_aside" not in events(l_nv) and "main_red" in events(l_nv) and "SET ASIDE" not in out_nv
              and e_sa1.get("state") == "waiting" and not e_sa1.get("leftOutAt") and RL.read_remote_lock(S[0]) == ("", {}),
              "driven: a gate that is not on the short list and fails on main stops the line as before; it is never set aside")
        tick(RB.MAIN_RED_HOLD_MIN * 60 + 60)
        GSA.MAY_SET_ASIDE = real_may | {ISO_G}
        try:
            l_ok, n_ok = log_len(), len(calls)
            st_ok, _msg, out_ok = driven(main_fails_gate)
            live_ok = GSA.load()
            check(st_ok == "EMPTY" and V.entry(S[0], sa1["id"]).get("state") == "shipped" and set(live_ok) == {ISO_G}
                  and "gate_set_aside" in events(l_ok) and "left_out" not in events(l_ok) and "SET ASIDE" in out_ok
                  and keys(n_ok).count(iso_alone) == 3 and not red_file.exists(),
                  "driven: a gate on the short list that fails on the batch and twice on main alone is set aside; the batch "
                  "is led again without it and ships, and nobody is left out")
        finally:
            GSA.remove(ISO_G)
            GSA.MAY_SET_ASIDE = real_may

        # 12s-2c. the record of a batch whose release lock is gone (the PC stopped mid-batch and another session took
        # the line over; 2026-12-01: every start of the host driver ended on "run abort here"). Before its deploy:
        # drive clears the record and leads on. After its deploy: a person looks, nothing is cleared.
        lz = join(1, "lost_lock_one")
        tick()
        lead_f = RL.git_dir(D) / RB.LEAD_FILE
        bf.write_text(json.dumps({"lockId": "a-lock-that-is-gone", "holder": "driver", "branch": "release/batch-gone",
                                  "version": "19.6.990", "shell": "19.6.990", "base": {}, "entries": []}), encoding="utf-8")
        lead_f.write_text(json.dumps({"lockId": "a-lock-that-is-gone", "done": ["sync", "commit", "deploy"]}), encoding="utf-8")
        st_ld, msg_ld, _o = driven()
        check(st_ld == "FAILED" and "live may be ahead of main" in msg_ld and bf.exists()
              and V.entry(S[0], lz["id"]).get("state") == "waiting" and RL.read_remote_lock(S[0]) == ("", {}),
              "a batch on record that had deployed and lost its lock is never cleared by drive: it stops and says what to check")
        # another session holds the line now (the case met in production): its lock and its marks are not touched
        other_lk = quiet(RL.acquire, S[1], holder="session 2", purpose="releasing", ttl_min=60)
        lead_f.write_text(json.dumps({"lockId": "a-lock-that-is-gone", "done": ["sync"]}), encoding="utf-8")
        l_lost = log_len()
        st_lo, _m, out_lo = driven(wait_s=0)
        now_lk = RL.read_remote_lock(S[0])[1]
        check(st_lo == "WAITING" and "lost its release lock before it deployed" in out_lo and "lost_lock" in events(l_lost)
              and not bf.exists() and not lead_f.exists() and now_lk.get("lockId") == other_lk["lockId"]
              and V.entry(S[0], lz["id"]).get("state") == "waiting",
              "a batch on record that lost its lock before its deploy is cleared by drive --auto-drop; the session that "
              "holds the line now keeps its lock")
        quiet(RL.release, S[1])
        # everything was pushed and only `done` was missing: safe to clear too
        bf.write_text(json.dumps({"lockId": "a-lock-that-is-gone", "holder": "driver", "branch": "release/batch-gone",
                                  "version": "19.6.990", "shell": "19.6.990", "base": {}, "entries": []}), encoding="utf-8")
        lead_f.write_text(json.dumps({"lockId": "a-lock-that-is-gone", "done": ["sync", "commit", "deploy", "push:app", "push:site"]}),
                          encoding="utf-8")
        st_lc, _m, out_lc = driven()
        check(st_lc == "EMPTY" and "after it was pushed to main" in out_lc
              and V.entry(S[0], lz["id"]).get("state") == "shipped" and not bf.exists(),
              "a batch on record that was pushed to main before it lost its lock is cleared too, and drive then leads the line")
        # the lock is still that batch's, but this worktree lost its token: nothing is cleared
        tok_lk = quiet(RL.acquire, S[1], holder="session 2", purpose="releasing", ttl_min=60)
        bf.write_text(json.dumps({"lockId": tok_lk["lockId"], "holder": "driver", "branch": "release/batch-gone",
                                  "version": "19.6.990", "shell": "19.6.990", "base": {}, "entries": []}), encoding="utf-8")
        st_tk, msg_tk, _o = driven(wait_s=0)
        kept_tk = bf.exists()
        quiet(RL.release, S[1])
        bf.unlink()
        check(st_tk == "FAILED" and "no longer holds the lock's token" in msg_tk and kept_tk
              and RL.read_remote_lock(S[0]) == ("", {}),
              "a batch on record whose lock still stands, in a worktree that lost the lock's token, is not cleared")

        # 12s-3. entry tickets and passes kept by content (owner 2026-12-01): a change joins only after it passed the main
        # suite by itself on current main (preflight: no lock, nothing joined, nothing deployed); a batch that is that
        # same change on that same main does not run those steps again; a batch of several runs everything.
        os.environ[RB.TICKETS_ENV] = "on"
        os.environ[RB.PASSES_ENV] = "on"
        pf_root = pathlib.Path(os.environ[RB.PREFLIGHT_DIR_ENV])
        tk_dir = pathlib.Path(os.environ[RB.TICKET_DIR_ENV])
        pass_dir = pathlib.Path(os.environ[RB.PASS_DIR_ENV])
        real_takes = RB._sync_takes_gates_passed
        RB._sync_takes_gates_passed = lambda _cwd: True   # the stand-in trees hold no sync_app.py of their own

        def sync_passes() -> int:
            """How many pairs of trees have a pass of sync_app.py on record."""
            return sum(1 for p in pass_dir.glob("*.json") if "sync" in (json.loads(p.read_text(encoding="utf-8")).get("units") or {}))

        try:
            def change(i: int, name: str) -> None:
                V.feature(apps[i - 1], f"wt/{name}", {f"js/{name}.js": f"{name}\n"})
                tick()

            def pre(i: int, name: str, **kw):
                return quiet(RB.preflight, S[i - 1], holder=f"session {i}", summary=f"{name} change", app_branch=f"wt/{name}", **kw)

            def joined(i: int, name: str, **kw):
                return quiet(RB.join, S[i - 1], holder=f"session {i}", summary=f"{name} change", app_branch=f"wt/{name}", **kw)

            def last_ship() -> dict:
                return next(json.loads(ln) for ln in reversed(log_lines()) if ln.strip() and not json.loads(ln).get("event"))

            change(1, "tk_a")
            kind_no, msg_no = raises(joined, 1, "tk_a")
            check(kind_no == "BatchError" and "no entry ticket" in msg_no and "preflight --app-branch wt/tk_a" in msg_no
                  and not V.line_ids(S[0], "waiting"),
                  "a change with no preflight on record is refused at the door, with the command to run")
            n_pf = len(calls)
            st_pf, msg_pf = pre(1, "tk_a")
            pf_calls = calls[n_pf:]
            check(st_pf == "PASSED" and [c[0] for c in pf_calls] == ["main:desktop", "main:mobile", "main:boot"]
                  and all(c[1] == "" for c in pf_calls),
                  "preflight runs the main suite on main plus the one change, without a leader's turn at the browser slot")
            check(RL.read_remote_lock(S[0]) == ("", {}) and not V.line_ids(S[0], "waiting") and len(list(tk_dir.glob("*.json"))) == 1
                  and not list(pf_root.glob("*/isabi")) and not list(pf_root.glob("*/isabi-app")),
                  "it takes no lock and joins nothing; the ticket is written and its throwaway trees are gone")
            n_again = len(calls)
            st_pf2, _m = pre(1, "tk_a")
            check(st_pf2 == "PASSED" and len(calls) == n_again, "run again on the same trees, nothing is run a second time")
            tk = joined(1, "tk_a")
            check(tk.get("state") == "waiting" and bool((tk.get("ticket") or {}).get("key")) and tk["ticket"].get("level") == "suites",
                  "with its ticket the change joins the line")
            n_ld = len(calls)
            st_ld, _m, _o = driven()
            ld_keys = keys(n_ld)
            check(st_ld == "EMPTY" and V.entry(S[0], tk["id"]).get("state") == "shipped"
                  and not [k for k in ld_keys if k.startswith("main:")] and ld_keys.count("sync") == 1 and "deploy" in ld_keys
                  and sorted(last_ship().get("reused") or []) == ["main:boot", "main:desktop", "main:mobile"],
                  "a batch that is that one change on that same main does not run the main suite again; sync and deploy do run")

            change(1, "tk_b")
            change(2, "tk_c")
            pre(1, "tk_b")
            pre(2, "tk_c")
            tb, tc = joined(1, "tk_b"), joined(2, "tk_c")
            n_two = len(calls)
            st_two, _m, _o = driven()
            two_keys = keys(n_two)
            check(st_two == "EMPTY" and all(V.entry(S[0], x["id"]).get("state") == "shipped" for x in (tb, tc))
                  and two_keys.count("main:desktop") == 1 and two_keys.count("main:mobile") == 1 and not last_ship().get("reused"),
                  "a batch of two has other trees: the suite runs on the two together, the one test the line still makes")

            # a full preflight: the batch of that one change only copies, commits and deploys
            change(3, "tk_full")
            n_full = len(calls)
            st_full, _m = pre(3, "tk_full", full=True)
            check(st_full == "PASSED" and keys(n_full) == ["main:desktop", "main:mobile", "main:boot", "sync"],
                  "preflight --full also runs sync_app.py with its gates")
            tf = joined(3, "tk_full")
            seen_sync: list[list[str]] = []

            def note_sync(unit, log, env, cwd):
                if unit["key"] == "sync":
                    seen_sync.append(list(unit["argv"]))
                return fake_exec(unit, log, env, cwd)

            n_fl = len(calls)
            st_fl, _m, _o = driven(note_sync)
            check(st_fl == "EMPTY" and V.entry(S[0], tf["id"]).get("state") == "shipped" and not [k for k in keys(n_fl) if k.startswith("main:")]
                  and len(seen_sync) == 1 and seen_sync[0][2] == "--gates-passed" and len(seen_sync[0]) == 4
                  and "--skip-release-gates" not in seen_sync[0] and "sync" in (last_ship().get("reused") or []),
                  "after a full preflight the batch runs sync_app.py with --gates-passed (the copy and the gates on the bundle), "
                  "never --skip-release-gates, which would leave the deployed bundle unchecked")
            change(3, "tk_full2")
            pre(3, "tk_full2", full=True)
            tf2 = joined(3, "tk_full2")
            seen_sync.clear()
            RB._sync_takes_gates_passed = lambda _cwd: False
            try:
                st_f2, _m, _o = driven(note_sync)
            finally:
                RB._sync_takes_gates_passed = lambda _cwd: True
            check(st_f2 == "EMPTY" and V.entry(S[0], tf2["id"]).get("state") == "shipped" and len(seen_sync) == 1
                  and len(seen_sync[0]) == 2 and "sync" not in (last_ship().get("reused") or []),
                  "a batch whose sync_app.py does not know --gates-passed runs every gate again")
            src_rb = (BUILD / "release_batch.py").read_text(encoding="utf-8")
            check(real_takes(BUILD.parent) is True and src_rb.count('"--skip-release-gates"') == 0,
                  "this tree's sync_app.py knows --gates-passed, and release_batch.py never passes --skip-release-gates")

            # a pass is never kept from a run that left checks out: a gate set aside, a shell that skips gates
            def sync_notes_a_gate_aside(unit, log, env, cwd):
                rc = fake_exec(unit, log, env, cwd)
                if unit["key"] == "sync" and env.get(RB.SYNC_TELEMETRY_ENV):
                    pathlib.Path(env[RB.SYNC_TELEMETRY_ENV]).write_text(json.dumps({"syncTiers": {"unit": 1.0}, "setAsideGates": [MAY_G]}), encoding="utf-8")
                return rc

            def led(name: str, runner=None) -> tuple[int, list[str]]:
                """One change with its ticket, led alone: (passes of sync_app.py on record after, the steps that ran)."""
                change(1, name)
                pre(1, name)
                t_led = joined(1, name)
                n_led = len(calls)
                st_led, _m_led, _o_led = driven(runner)
                assert st_led == "EMPTY" and V.entry(S[0], t_led["id"]).get("state") == "shipped", (name, st_led)
                return sync_passes(), keys(n_led)

            p0 = sync_passes()
            p1, k1 = led("tk_keep")
            p2, _k = led("tk_aside", sync_notes_a_gate_aside)
            GSA.add(MAY_G, why="test", main={"site": RB._out(["rev-parse", "origin/main"], D), "app": RB._out(["rev-parse", "origin/main"], D_app)})
            try:
                p3, _k = led("tk_aside2")
            finally:
                GSA.remove(MAY_G)
            check(p1 == p0 + 1 and "main:desktop" not in k1,
                  "a sync that ran every gate is kept as a pass for its trees (a lead cut off after it carries on from there)")
            check(p2 == p1 and p3 == p1,
                  "a sync that left a gate out is never kept as a pass: not when its notes say so, not while any gate is set aside")
            os.environ["ISABI_SKIP_RELEASE_GATES"] = "1"
            try:
                clean_skip = RB._pass_env_clean(D_app)
                p4, k4 = led("tk_skipenv")
            finally:
                os.environ.pop("ISABI_SKIP_RELEASE_GATES", None)
            saved_src = os.environ.get("ISABI_APP_SRC")
            try:
                os.environ["ISABI_APP_SRC"] = str(apps[1])
                clean_other = RB._pass_env_clean(D_app)
                os.environ["ISABI_APP_SRC"] = str(D_app)
                clean_same = RB._pass_env_clean(D_app)
            finally:
                os.environ.pop("ISABI_APP_SRC", None) if saved_src is None else os.environ.update(ISABI_APP_SRC=saved_src)
            check(clean_skip is False and p4 == p1 and k4.count("main:desktop") == 1 and clean_other is False and clean_same is True,
                  "a shell that tells sync_app.py to skip gates, or points it at another isabi-app, neither reuses a pass nor leaves one")
            seen_env: list[str | None] = []

            def env_spy(unit, log, env, cwd):
                seen_env.append(env.get("ISABI_SKIP_RELEASE_GATES"))
                return fake_exec(unit, log, env, cwd)

            change(2, "tk_envpf")
            os.environ["ISABI_SKIP_RELEASE_GATES"] = "1"
            RB._lead_exec = env_spy
            try:
                st_ev, _m = pre(2, "tk_envpf", full=True)
            finally:
                RB._lead_exec = fake_exec
                os.environ.pop("ISABI_SKIP_RELEASE_GATES", None)
            check(st_ev == "PASSED" and len(seen_env) == 4 and set(seen_env) == {None},
                  "a preflight never hands this shell's skip switches to the steps it runs")
            tev = joined(2, "tk_envpf")

            # a file a check wrote into the tree: the steps after it ran on other contents, so nothing is kept for them
            def gate_writes_file(unit, log, env, cwd):
                rc = fake_exec(unit, log, env, cwd)
                if unit["key"] == "main:desktop":
                    put(cwd.parent / "isabi-app" / "js" / "left_by_a_check.js", "x\n")
                return rc

            change(3, "tk_wrote")
            RB._lead_exec = gate_writes_file
            try:
                st_wr, _m = pre(3, "tk_wrote")
            finally:
                RB._lead_exec = fake_exec
            n_wr = len(calls)
            st_wr2, _m = pre(3, "tk_wrote")
            check(st_wr == "PASSED" and st_wr2 == "PASSED" and keys(n_wr) == ["main:desktop", "main:mobile", "main:boot"],
                  "steps that ran after a check wrote a file into the tree are not kept as passes of the clean tree")
            twr = joined(3, "tk_wrote")
            put(D_app / "js" / "stray_untracked.js", "x\n")
            key_untracked = RB._trees_key(D, D_app)
            (D_app / "js" / "stray_untracked.js").unlink()
            check(key_untracked == ("", {}), "a tree holding a file git does not know has no key: sync_app.py would ship that file")
            git(D, "mv", "build/verify_iso.py", "build/\u00e9 b.py")
            dirty_mv = sorted(RB._key_dirty(D, site=True))
            key_mv = RB._trees_key(D, D_app)
            git(D, "reset", "-q", "--hard", "HEAD")
            (D / "app").mkdir(exist_ok=True)
            git(D, "mv", "build/verify_iso.py", "app/moved_in.py")
            dirty_in = RB._key_dirty(D, site=True)
            git(D, "reset", "-q", "--hard", "HEAD")
            check(dirty_mv == ["build/verify_iso.py", "build/\u00e9 b.py"] and key_mv == ("", {}) and dirty_in == ["build/verify_iso.py"]
                  and bool(RB._trees_key(D, D_app)[0]),
                  "a renamed file counts under both names (a space and an accent included), and a file moved into app/ still "
                  "counts as gone from where it was")

            # sync_app.py's own reading of the trees (the "clean" mark on a file of gate passes left by a killed
            # sync) must answer as _key_dirty does, state by state, on real trees.
            import sync_app as SA  # noqa: PLC0415
            sa_roots = (SA.APP_SRC_ROOT, SA.ISABI_ROOT)
            SA.APP_SRC_ROOT, SA.ISABI_ROOT = str(D_app), str(D)

            def touched_and_dirty() -> tuple[bool, bool]:
                return SA._trees_touched(), bool(RB._key_dirty(D_app, site=False) or RB._key_dirty(D, site=True))

            try:
                t_clean = touched_and_dirty()
                put(D / "app" / "sw.js", "// what a sync writes\n")
                put(D / "app" / "new_from_sync.js", "x\n")
                put(D / "functions" / "_lib" / "deployed_shell.js", "export const DEPLOYED_SHELL_VER = '0';\n")
                put(D / "build" / "__pycache__" / "x.cpython-312.pyc", "x")
                put(D_app / "build" / "__pycache__" / "y.cpython-312.pyc", "y")
                put(D / "build" / "loose.pyc", "x")                          # a .pyc outside any __pycache__
                put(D_app / "build" / "__pycache__" / "note.txt", "y")       # in __pycache__, not a .pyc
                t_release_only = touched_and_dirty()
                put(D_app / "app" / "x.js", "x\n")                           # app/ is a release's own only in isabi
                t_app_dir_in_app = touched_and_dirty()
                shutil.rmtree(D_app / "app", ignore_errors=True)
                put(D_app / "js" / "stray_untracked.js", "x\n")
                t_untracked = touched_and_dirty()
                (D_app / "js" / "stray_untracked.js").unlink()
                put(D_app / "js" / "app.js", V.APP_JS + "// an edit by a gate\n")
                t_edit = touched_and_dirty()
                git(D_app, "checkout", "-q", "--", "js/app.js")
                put(D / "build" / "verify_y.py", "# rewritten by a gate\n")
                t_site_edit = touched_and_dirty()
                git(D, "checkout", "-q", "--", "build/verify_y.py")
                t_back = touched_and_dirty()
                git(D, "mv", "build/verify_iso.py", "app/moved_in.py")
                t_moved = touched_and_dirty()
                git(D, "reset", "-q", "--hard", "HEAD")
                for junk in (D / "app" / "new_from_sync.js", D / "build" / "__pycache__" / "x.cpython-312.pyc",
                             D_app / "build" / "__pycache__" / "y.cpython-312.pyc", D / "build" / "loose.pyc",
                             D_app / "build" / "__pycache__" / "note.txt"):
                    junk.unlink(missing_ok=True)
                not_a_repo = tmp / "not-a-git-folder"
                not_a_repo.mkdir(exist_ok=True)
                SA.APP_SRC_ROOT = str(not_a_repo)
                t_no_git = SA._trees_touched()
                SA.APP_SRC_ROOT = str(tmp / "no-such-folder")
                t_missing = SA._trees_touched()
            finally:
                SA.APP_SRC_ROOT, SA.ISABI_ROOT = sa_roots
            check(t_clean == (False, False) and t_release_only == (False, False) and t_back == (False, False),
                  "sync_app.py reads clean trees as untouched, also with only what a release itself writes there "
                  f"(app/, deployed_shell.js, compiled Python) [{t_clean} {t_release_only} {t_back}]")
            check(t_untracked == (True, True) and t_edit == (True, True) and t_site_edit == (True, True) and t_moved == (True, True)
                  and t_app_dir_in_app == (True, True),
                  "and as touched for a file git does not know, an edit in either tree, and a file moved into app/: the same "
                  f"answer as release_batch.py in every state [{t_untracked} {t_edit} {t_site_edit} {t_moved} {t_app_dir_in_app}]")
            check(t_no_git is True and t_missing is True, "a tree git cannot read counts as touched")
            check(bool(RB._trees_key(D, D_app)[0]), "(the trees are clean again after these checks)")
            st_ew, _m, _o = driven()
            check(st_ew == "EMPTY" and all(V.entry(S[0], x["id"]).get("state") == "shipped" for x in (tev, twr)), "and both ship")

            # lead --from, and a batch that is trying a failed check with changes set aside, run every step for real
            change(1, "tk_from")
            pre(1, "tk_from")
            tfrom = joined(1, "tk_from")
            quiet(RB.take, D, holder="driver")
            n_from = len(calls)
            (st_from, _m), _o = said(RB.lead, D, from_step="main")
            check(st_from == "SHIPPED" and keys(n_from)[:3] == ["main:desktop", "main:mobile", "main:boot"] and not last_ship().get("reused")
                  and V.entry(S[0], tfrom["id"]).get("state") == "shipped",
                  "lead --from runs every step from there on, whatever passed before on the same trees")
            change(1, "tk_peel")
            change(2, "tk_peel2")
            pre(1, "tk_peel")
            pre(2, "tk_peel2")
            tpe = joined(1, "tk_peel")
            quiet(RB.take, D, holder="driver")
            tpe2 = joined(2, "tk_peel2")   # waits outside the batch, like a change that was set aside
            doc_pe = json.loads(bf.read_text(encoding="utf-8"))
            bf.write_text(json.dumps(dict(doc_pe, probe={"sig": "main:boot", "label": "main:boot", "confirmed": False, "units": 1,
                                                         "peeled": [RB._slim(tpe2)]})), encoding="utf-8")
            n_pe = len(calls)
            (st_pe, _m), _o = said(RB.lead, D)
            k_pe = keys(n_pe)
            check(st_pe == "SHIPPED" and k_pe.count("main:desktop") == 1 and k_pe.count("main:mobile") == 1 and k_pe.count("main:boot") == 1
                  and not last_ship().get("reused") and V.entry(S[0], tpe["id"]).get("state") == "shipped",
                  "a batch that is trying a failed check without the changes set aside runs it, and every other step, for real")
            st_pe2, _m, _o = driven()
            check(st_pe2 == "EMPTY" and V.entry(S[0], tpe2["id"]).get("state") == "shipped", "and the change that waited ships next")

            # a failed preflight gives no ticket
            change(1, "tk_bad")
            fail["main:mobile"] = 2
            n_bad = len(calls)
            st_bad, msg_bad = pre(1, "tk_bad")
            kind_bad, _mb = raises(joined, 1, "tk_bad")
            check(st_bad == "FAILED" and keys(n_bad) == ["main:desktop", "main:mobile", "main:mobile"] and fail.get("main:mobile") == 0,
                  "the failing suite was run twice before the preflight gave up, and nothing after it ran")
            check(st_bad == "FAILED" and "does not get its ticket" in msg_bad and kind_bad == "BatchError",
                  "a change that fails the suite by itself gets no ticket and cannot join")
            n_bad2 = len(calls)
            st_bad2, _m = pre(1, "tk_bad")
            tbad = joined(1, "tk_bad")
            check(st_bad2 == "PASSED" and tbad.get("state") == "waiting" and keys(n_bad2) == ["main:mobile", "main:boot"],
                  "run again, the suite that failed runs again (a failure is never kept as a pass), the one that passed does "
                  "not; once it passes the change gets its ticket and joins")
            # a later preflight of the same commits that fails voids the ticket: the file, and the one on the entry
            fail.clear()
            tick(RB.PASS_MAX_AGE_H * 3600 + 60)   # the passes are too old to reuse: the suites run again
            change(2, "tk_other")
            pre(2, "tk_other")
            tother = joined(2, "tk_other")
            tk_bad_file = next(p for p in tk_dir.glob("*.json") if tbad["app"]["sha"] in p.name)
            tk_bad_was = tk_bad_file.read_text(encoding="utf-8")
            # in the batch being released: its ticket is not touched (the batch is being checked as a whole right now)
            quiet(RB.take, D, holder="driver")
            in_batch = [x["id"] for x in RB.read_line(S[0]) if x.get("batch")]
            fail["main:desktop"] = 2
            st_live, msg_live = pre(1, "tk_bad")
            fail.clear()
            check(st_live == "FAILED" and tbad["id"] in in_batch and tbad["id"] not in msg_live
                  and bool(V.entry(S[0], tbad["id"]).get("ticket")) and not V.entry(S[0], tbad["id"]).get("ticketVoid"),
                  "a failed preflight of commits that are in the batch being released leaves that entry's ticket alone")
            quiet(RB.abort, D)
            tk_bad_file.write_text(tk_bad_was, encoding="utf-8")
            # the same commits under another branch name, joined on the owner's word
            git(apps[0], "push", "-q", "origin", f"{tbad['app']['sha']}:refs/heads/wt/tk_bad_twin")
            ttwin = quiet(RB.join, S[1], holder="session 2", summary="tk_bad twin", app_branch="wt/tk_bad_twin",
                          no_ticket="owner: checked by hand")
            tick()
            quiet(RB._set_fields, S[0], tbad["id"], {"batch": {"lockId": "a-batch-that-is-gone", "holder": "driver"}})
            fail["main:desktop"] = 2
            st_bad3, msg_bad3 = pre(1, "tk_bad")
            fail.clear()
            e_bad3 = V.entry(S[0], tbad["id"])
            check((e_bad3.get("batch") or {}).get("lockId") == "a-batch-that-is-gone" and not e_bad3.get("ticket"),
                  "the stamp of a batch that is no longer being released does not shield an entry from the void")
            quiet(RB._set_fields, S[0], tbad["id"], {"batch": None})
            kind_b3, msg_b3 = raises(joined, 1, "tk_bad")
            check(st_bad3 == "FAILED" and tbad["id"] in msg_bad3 and not tk_bad_file.exists()
                  and e_bad3.get("state") == "waiting" and not e_bad3.get("ticket") and not e_bad3.get("leftOutAt")
                  and (e_bad3.get("ticketVoid") or {}).get("by") == "session 1" and "verify_mfg" in str((e_bad3.get("ticketVoid") or {}).get("why"))
                  and kind_b3 == "BatchError" and "no entry ticket" in msg_b3 and V.entry(S[0], tbad["id"]).get("state") == "waiting",
                  "a preflight of the same commits that now fails voids the ticket, on this PC and on the change already in "
                  "line: it keeps its place, is not led, and cannot join again until a preflight passes")
            check(V.entry(S[0], tother["id"]).get("ticket") == tother.get("ticket") and tother["id"] not in msg_bad3
                  and (V.entry(S[0], ttwin["id"]).get("ticket") or {}).get("waived") == "owner: checked by hand"
                  and ttwin["id"] not in msg_bad3,
                  "it voids nothing else: not the ticket of a change with other commits, not the owner's word on the same commits")
            quiet(RB.leave, S[1], ttwin["id"])
            state_v, msg_v, _free = RB.poll_once(S[0], tbad["id"])
            _st_v, out_v = said(RB._print_status, RB.status(S[0]))
            tk_bad_file.write_text(tk_bad_was, encoding="utf-8")   # as on another PC, which still has the older ticket
            kind_b4, msg_b4 = raises(joined, 1, "tk_bad")
            tk_bad_file.unlink()
            check(state_v == "WAITING" and "earlier ticket is void" in msg_v and "session 1" in msg_v and "earlier ticket is void" in out_v
                  and kind_b4 == "BatchError" and "failed after the one on record here" in msg_b4
                  and not V.entry(S[0], tbad["id"]).get("ticket"),
                  "the entry says who found what; a ticket older than that failure, still on another PC, does not bring it back")
            tick()
            st_bad4, _m = pre(1, "tk_bad")
            tbad_again = joined(1, "tk_bad")
            check(not tbad_again.get("ticketVoid"), "a new preflight that passes clears the mark")
            next(p for p in tk_dir.glob("*.json") if tbad["app"]["sha"] in p.name).unlink()   # as on another PC, or a day later
            kind_b5, _m5 = raises(joined, 1, "tk_bad", gates=("isabi-app: node build/verify_a.mjs",))
            tbad_kept = joined(1, "tk_bad")
            check(st_bad4 == "PASSED" and tbad_again["id"] == tbad["id"] and bool(tbad_again.get("ticket"))
                  and kind_b5 == "BatchError" and tbad_kept["id"] == tbad["id"] and tbad_kept.get("ticket") == tbad_again.get("ticket"),
                  "a preflight that passes gives the ticket back, same place; joined again where no ticket is on record, the "
                  "change keeps its place and its ticket, but cannot name a new gate on it")

            # a ticket is for exact commits, for the gates named, and for a main that has not moved far
            change(2, "tk_new")
            pre(2, "tk_new")
            V.feature(apps[1], "wt/tk_new", {"js/tk_new.js": "tk_new, pushed again\n"})
            tick()
            kind_new, msg_new = raises(joined, 2, "tk_new")
            check(kind_new == "BatchError" and "no preflight on record" in msg_new, "a new push needs a new preflight")
            pre(2, "tk_new")
            kind_g, msg_g = raises(joined, 2, "tk_new", gates=("isabi-app: node build/verify_a.mjs",))
            check(kind_g == "BatchError" and "did not run the gate" in msg_g, "a gate named at the door must have been in the preflight")
            n_g = len(calls)
            st_g, _m = pre(2, "tk_new", gates=("isabi-app: node build/verify_a.mjs",))
            check(st_g == "PASSED" and keys(n_g) == ["gates:isabi-app: node build/verify_a.mjs"],
                  "the preflight then runs that gate, and only it (the suite already passed on these trees)")
            tk_file = next(p for p in tk_dir.glob("*.json") if json.loads(p.read_text(encoding="utf-8")).get("gates"))
            doc_old = json.loads(tk_file.read_text(encoding="utf-8"))
            now_shell = RB.shell_ver_of(RB._blob(apps[1], "origin/main:sw.js"))
            far = ".".join(now_shell.split(".")[:-1] + [str(int(now_shell.split(".")[-1]) - RB.TICKET_MAX_BEHIND - 1)])
            tk_file.write_text(json.dumps(dict(doc_old, mainShell=far)), encoding="utf-8")
            kind_far, msg_far = raises(joined, 2, "tk_new", gates=("isabi-app: node build/verify_a.mjs",))
            tk_file.write_text(json.dumps(doc_old), encoding="utf-8")
            check(kind_far == "BatchError" and "main has moved" in msg_far, "a ticket from more than five releases ago is refused")
            line_then = ".".join([now_shell.split(".")[0], str(int(now_shell.split(".")[1]) - 1), "999"])
            tk_file.write_text(json.dumps(dict(doc_old, mainShell=line_then)), encoding="utf-8")
            kind_ln, msg_ln = raises(joined, 2, "tk_new", gates=("isabi-app: node build/verify_a.mjs",))
            old_at = RL._iso(RL._now() - dt.timedelta(hours=RB.TICKET_MAX_AGE_H, minutes=5))
            tk_file.write_text(json.dumps(dict(doc_old, at=old_at)), encoding="utf-8")
            kind_ag, msg_ag = raises(joined, 2, "tk_new", gates=("isabi-app: node build/verify_a.mjs",))
            tk_file.write_text(json.dumps(dict(doc_old, v=1)), encoding="utf-8")
            kind_v1, msg_v1 = raises(joined, 2, "tk_new", gates=("isabi-app: node build/verify_a.mjs",))
            tk_file.write_text(json.dumps(doc_old), encoding="utf-8")
            check(kind_ln == "BatchError" and "another version line" in msg_ln and kind_ag == "BatchError" and "hours old" in msg_ag
                  and kind_v1 == "BatchError" and "earlier rules" in msg_v1 and doc_old.get("v") == RB.STORE_V,
                  "a ticket from another version line, older than a day, or written under earlier rules is refused at the door")
            tnew = joined(2, "tk_new", gates=("isabi-app: node build/verify_a.mjs",))
            check(tnew.get("state") == "waiting" and bool(tnew.get("ticket")), "with a ticket that still counts it joins")

            # one preflight per set of commits: a claim left by a process that is gone is cleared, a live one is
            # respected, an empty one is waited out and cleared once it is old
            change(3, "tk_claim")
            sha_cl = git(apps[2], "rev-parse", "wt/tk_claim")
            slot = pf_root / RB._preflight_slug({"app": {"sha": sha_cl}})
            claim_f = slot / RB.PREFLIGHT_CLAIM
            slot.mkdir(parents=True, exist_ok=True)
            gone = subprocess.Popen([sys.executable, "-c", "pass"])
            gone.wait()
            claim_f.write_text(json.dumps({"pid": gone.pid, "host": socket.gethostname(), "at": "then"}), encoding="utf-8")
            st_c1, _m = pre(3, "tk_claim")
            tk_cl = tk_dir / f"{sha_cl}__none.json"
            had_cl = tk_cl.read_text(encoding="utf-8") if tk_cl.exists() else ""
            slot.mkdir(parents=True, exist_ok=True)
            claim_f.write_text(json.dumps({"pid": os.getppid(), "host": socket.gethostname(), "at": "then"}), encoding="utf-8")
            n_c2 = len(calls)
            kind_c2, msg_c2 = raises(pre, 3, "tk_claim")
            check(st_c1 == "PASSED" and bool(had_cl) and kind_c2 == "BatchError" and "already running here" in msg_c2
                  and len(calls) == n_c2 and tk_cl.read_text(encoding="utf-8") == had_cl and claim_f.exists(),
                  "a claim left by a process that is gone is cleared and the preflight runs; one held by a live process stops "
                  "a second preflight of the same commits, which touches neither that claim nor the ticket")
            claim_f.write_text("", encoding="utf-8")
            kind_c3, msg_c3 = raises(pre, 3, "tk_claim")
            long_ago = time.time() - RB.PREFLIGHT_CLAIM_BLANK_S - 60
            os.utime(claim_f, (long_ago, long_ago))
            st_c4, _m = pre(3, "tk_claim")
            check(kind_c3 == "BatchError" and "cannot take the preflight folder" in msg_c3 and st_c4 == "PASSED" and not slot.exists(),
                  "an empty claim is waited out while it is fresh (another preflight is writing it) and cleared once it is old")
            other_name = RB._preflight_slug({"app": {"branch": "wt/another-name", "sha": sha_cl}})
            check(other_name == slot.name and RB._preflight_slug({"app": {"sha": sha_cl}, "site": {"sha": "0" * 40}}) != slot.name,
                  "the claim is named by the commits alone: the same commits under another branch name meet at the same claim")
            tcl = joined(3, "tk_claim")

            # a preflight that failed on another PC is answered by running the steps again here, not by older passes
            change(3, "tk_two_pcs")
            pre(3, "tk_two_pcs")
            ttwo = joined(3, "tk_two_pcs")
            os.environ[RB.PASS_DIR_ENV] = str(pass_dir.parent / "passes-of-another-pc")
            tick()
            fail["main:boot"] = 2
            st_pc2, _m = pre(3, "tk_two_pcs")
            fail.clear()
            os.environ[RB.PASS_DIR_ENV] = str(pass_dir)
            tick()
            n_pc1 = len(calls)
            st_pc1, _m = pre(3, "tk_two_pcs")
            ttwo_back = joined(3, "tk_two_pcs")
            check(st_pc2 == "FAILED" and st_pc1 == "PASSED" and keys(n_pc1) == ["main:desktop", "main:mobile", "main:boot"]
                  and ttwo_back["id"] == ttwo["id"] and bool(ttwo_back.get("ticket")) and not ttwo_back.get("ticketVoid"),
                  "after a preflight of the same commits failed on another PC, this PC's older passes do not give the ticket "
                  "back: every step runs again")

            # the owner's word
            change(3, "tk_word")
            tword = joined(3, "tk_word", no_ticket="owner: hotfix, checked by hand")
            check((tword.get("ticket") or {}).get("waived") == "owner: hotfix, checked by hand", "--no-ticket writes the owner's reason on the entry")

            # a change that waits without a ticket (joined before the rule) is never led and never left out; it keeps its
            # place and gets its ticket the usual way
            os.environ[RB.TICKETS_ENV] = "off"
            change(1, "tk_old")
            told = joined(1, "tk_old")
            os.environ[RB.TICKETS_ENV] = "on"
            _st_s, out_s = said(RB._print_status, RB.status(S[0]))
            state_w, msg_w, _free = RB.poll_once(S[0], told["id"])
            check("NO ENTRY TICKET" in out_s and state_w == "WAITING" and "no entry ticket" in msg_w and "preflight" in msg_w,
                  "status and the session's own wait both say that a change waits for its ticket, and how to get it")
            st_mix, _m, _o = driven()
            e_old = V.entry(S[0], told["id"])
            check(st_mix == "HELD" and all(V.entry(S[0], x["id"]).get("state") == "shipped" for x in (tbad, tnew, tword, tcl, ttwo))
                  and e_old.get("state") == "waiting" and not e_old.get("leftOutAt") and not e_old.get("batch"),
                  "the changes with a ticket ship; the one without stays in line, not led and not left out")
            pre(1, "tk_old")
            told2 = joined(1, "tk_old")
            st_old, _m, _o = driven()
            check(told2["id"] == told["id"] and bool(told2.get("ticket")) and st_old == "EMPTY"
                  and V.entry(S[0], told["id"]).get("state") == "shipped",
                  "its session runs preflight and joins again: same entry, same place, and it ships")

            # a change with its ticket, built on one that has none: it waits with it, or that one's commits would go
            # live through it unchecked
            os.environ[RB.TICKETS_ENV] = "off"
            change(1, "tk_base")
            tbase = joined(1, "tk_base")
            os.environ[RB.TICKETS_ENV] = "on"
            V.stacked(apps[1], "wt/tk_top", "wt/tk_base", {"js/tk_top.js": "tk_top\n"})
            tick()
            pre(2, "tk_top")
            ttop = joined(2, "tk_top")
            change(3, "tk_free")
            pre(3, "tk_free")
            tfree = joined(3, "tk_free")
            st_st, msg_st, _o = driven()
            e_base, e_top = V.entry(S[0], tbase["id"]), V.entry(S[0], ttop["id"])
            state_top, msg_top, _free = RB.poll_once(S[1], ttop["id"])
            check(state_top == "WAITING" and "built on a change that has no entry ticket yet" in msg_top and tbase["id"] in msg_top,
                  "the session of the change built on it is told why it waits")
            soon = RL._iso(RL._now() + dt.timedelta(hours=1))
            fx = {"id": "x", "state": "waiting", "app": {"branch": "wt/x", "sha": "a" * 40}}
            fy = {"id": "y", "state": "waiting", "app": {"branch": "wt/y", "sha": "a" * 40}, "ticket": {"at": "t"}}
            fh = {"id": "h", "state": "waiting", "app": {"branch": "wt/h", "sha": "b" * 40}, "ticket": {"at": "t"},
                  "hold": {"until": soon, "with": []}}
            check(RB._hold_pick(D, D_app, [fx, fy, fh], fetch=False) == []
                  and [x["id"] for x in RB._hold_pick(D, D_app, [fy, fh], fetch=False)] == ["y", "h"],
                  "a held change is not led alone when the change it would ride beside waits for a ticketless one")
            fg = {"id": "g", "state": "waiting", "app": {"branch": "wt/g", "sha": "c" * 40}, "ticket": {"at": "t"}}
            fh2 = {"id": "h2", "state": "waiting", "app": {"branch": "wt/h2", "sha": "d" * 40}, "ticket": {"at": "t"},
                   "hold": {"until": soon, "with": ["g"]}}
            real_groups = RB._share_groups

            def fake_groups(_cwd, _app, entries, *, fetch=False):   # g and h2 share unreleased commits
                ids = [x["id"] for x in entries]
                pair = [x for x in entries if x["id"] in ("g", "h2")]
                return [[x] for x in entries if x["id"] not in ("g", "h2")] + ([pair] if pair and ids else [])

            RB._share_groups = fake_groups
            try:
                pick_gh = [x["id"] for x in RB._hold_pick(D, D_app, [fx, fy, fg, fh2], fetch=False)]
                pick_gh_free = [x["id"] for x in RB._hold_pick(D, D_app, [fy, fg, fh2], fetch=False)]
            finally:
                RB._share_groups = real_groups
            check(pick_gh == [] and pick_gh_free == ["y", "g", "h2"],
                  "a held change that loses its only new company to a ticketless one stays behind whole: the change that "
                  "shares its commits is not led without it")
            check(st_st == "HELD" and "without an entry ticket" in msg_st and "built on one of those" in msg_st
                  and V.entry(S[0], tfree["id"]).get("state") == "shipped"
                  and e_base.get("state") == "waiting" and e_top.get("state") == "waiting" and bool(e_top.get("ticket"))
                  and not e_top.get("batch") and not e_top.get("leftOutAt")
                  and not RB._parts_on_main(S[0], e_base),
                  "a change built on one without a ticket is not led: neither goes live, neither is left out; the others ship")
            pre(1, "tk_base")
            joined(1, "tk_base")
            st_st2, _m, _o = driven()
            check(st_st2 == "EMPTY" and all(V.entry(S[0], x["id"]).get("state") == "shipped" for x in (tbase, ttop)),
                  "once the lower one has its ticket the two ship together")

            # the other way round: the change a ticketless one is built on carries none of its commits, and does not wait
            change(1, "tk_low")
            pre(1, "tk_low")
            tlow = joined(1, "tk_low")
            V.stacked(apps[1], "wt/tk_up", "wt/tk_low", {"js/tk_up.js": "tk_up\n"})
            tick()
            os.environ[RB.TICKETS_ENV] = "off"
            tup = joined(2, "tk_up")
            os.environ[RB.TICKETS_ENV] = "on"
            st_lo, msg_lo, _o = driven()
            e_up = V.entry(S[0], tup["id"])
            check(st_lo == "HELD" and "built on one of those" not in msg_lo and V.entry(S[0], tlow["id"]).get("state") == "shipped"
                  and e_up.get("state") == "waiting" and not e_up.get("batch") and not e_up.get("leftOutAt"),
                  "the change a ticketless one is built on ships without waiting for it; the ticketless one stays in line")
            pre(2, "tk_up")
            joined(2, "tk_up")
            st_lo2, _m, _o = driven()
            check(st_lo2 == "EMPTY" and V.entry(S[0], tup["id"]).get("state") == "shipped", "and ships once it has its ticket")

            # a pass is kept for a few hours only, and never for a tree with changes of its own
            change(1, "tk_age")
            pre(1, "tk_age")
            tick(RB.PASS_MAX_AGE_H * 3600 + 60)
            n_age = len(calls)
            pre(1, "tk_age")
            check(keys(n_age) == ["main:desktop", "main:mobile", "main:boot"], "a pass older than the limit is not reused")
            put(apps[0] / "js" / "app.js", V.APP_JS + "// an edit that is not committed\n")
            dirty_key = RB._trees_key(S[0], apps[0])
            git(apps[0], "checkout", "-q", "--", "js/app.js")
            check(dirty_key == ("", {}) and bool(RB._trees_key(S[0], apps[0])[0]), "a tree with uncommitted changes has no key: nothing is kept or reused for it")
            tage = joined(1, "tk_age")
            st_age, _m, _o = driven()
            check(st_age == "EMPTY" and V.entry(S[0], tage["id"]).get("state") == "shipped", "and the change ships")

            # Gate passes inside the sync step (owner 2026-12-01): a sync that stops keeps the gates that had passed,
            # and the next sync on the same trees is told of them. sync_app.py is stood in for: it reads the two files
            # lead names and writes the gates it "passed".
            G1, G2 = "isabi-app/build/verify_one.mjs", "isabi/build/verify_two.py"
            sync_seen: list[dict] = []
            sync_plan: list[dict] = []

            def sync_with_passes(unit, log, env, cwd):
                if unit["key"] != "sync":
                    return fake_exec(unit, log, env, cwd)
                step = sync_plan.pop(0) if sync_plan else {}
                in_p, out_p = env.get(RB.GATE_PASSES_IN_ENV), env.get(RB.GATE_PASSES_OUT_ENV)
                kept_in = sorted(RB._fresh_gate_passes(RB._read_json_file(pathlib.Path(in_p)))) if in_p else []
                sync_seen.append({"in": in_p, "out": out_p, "kept": kept_in})
                if out_p and step.get("passes"):
                    stamp = RL._iso(RL._now())
                    pathlib.Path(out_p).write_text(json.dumps({"v": 1, "gates": {
                        **{g: {"at": stamp, "secs": 12.5} for g in step["passes"]}, "not a gate": {"at": stamp, "secs": 1}}}), encoding="utf-8")
                if step.get("edit"):   # a gate that writes into a tracked file
                    put(cwd.parent / "isabi-app" / "js" / "app.js", V.APP_JS + "// written by a gate\n")
                if step.get("fail"):
                    log.write_text("ERROR: release gate isabi/build/verify_three.py failed (exit 1) in sync_app.py!\n", encoding="utf-8")
                    return 1
                rc = fake_exec(unit, log, env, cwd)
                if step.get("kept") and env.get(RB.SYNC_TELEMETRY_ENV):
                    pathlib.Path(env[RB.SYNC_TELEMETRY_ENV]).write_text(json.dumps({"syncTiers": {"unit": 1.0}, "keptGates": step["kept"]}), encoding="utf-8")
                return rc

            def gate_files() -> dict[str, list[str]]:
                return {p.name: sorted((json.loads(p.read_text(encoding="utf-8")).get("gates") or {})) for p in pass_dir.glob("*.gates.json")}

            def lead_with(runner, **kw) -> tuple[str, str]:
                RB._lead_exec = runner
                try:
                    (st_l, _msg_l), out_l = said(RB.lead, D, **kw)
                finally:
                    RB._lead_exec = fake_exec
                return st_l, out_l

            change(1, "gp_a")
            pre(1, "gp_a")
            tgp = joined(1, "gp_a")
            n_sp = sync_passes()
            sync_plan[:] = [{"passes": [G1], "fail": True}, {"passes": [G2], "kept": 1}]
            st_g1, _o = lead_with(sync_with_passes, holder="driver")
            gp_key = RB._trees_key(D, D_app)[0]
            store_gp = RB._gate_passes_path(gp_key)
            check(st_g1 == "FAILED" and bool(gp_key) and gate_files().get(store_gp.name) == [G1]
                  and sync_seen[0]["kept"] == [] and bool(sync_seen[0]["in"]) and bool(sync_seen[0]["out"])
                  and not pathlib.Path(sync_seen[0]["out"]).exists(),
                  "a sync that stops keeps the gates that had passed on these trees (only names of checks under build/), "
                  "and the file sync_app.py wrote is gone")
            # the leader died before it could take the file in (a PC stop): the next run finds it by the trees' name
            # It is taken only when sync_app.py marked it "clean" (both trees untouched at every pass it wrote): nobody
            # read the trees when that sync ended.
            left_gp = pathlib.Path(sync_seen[0]["out"])
            left_doc = json.loads(store_gp.read_text(encoding="utf-8"))
            store_gp.unlink()
            for mark in ({"clean": False}, {}):
                left_gp.write_text(json.dumps({"v": 1, **mark, "gates": left_doc["gates"]}), encoding="utf-8")
                n_left = RB._merge_gate_passes(D, D_app, gp_key, left_doc["trees"], left_gp, left_over=True)
                check(n_left == 0 and not store_gp.exists() and not left_gp.exists(),
                      f"a file left by a killed sync that is {'marked touched' if mark else 'not marked clean'} is thrown away, not kept")
            left_gp.write_text(json.dumps({"v": 1, "clean": True, "gates": {**left_doc["gates"], G2: {"at": "2026-12-01T10:00:00", "secs": 1}}}),
                               encoding="utf-8")
            check(sorted(RB._fresh_gate_passes(json.loads(left_gp.read_text(encoding="utf-8")))) == [G1],
                  "a pass dated without a zone is read as UTC (here: long ago), never an error")
            left_gp.write_text(json.dumps({"v": 1, "clean": True, "gates": left_doc["gates"]}), encoding="utf-8")
            st_g2, out_g2 = lead_with(sync_with_passes)
            check(st_g2 == "SHIPPED" and V.entry(S[0], tgp["id"]).get("state") == "shipped" and sync_seen[1]["kept"] == [G1]
                  and gate_files().get(store_gp.name) == sorted([G1, G2]) and "1 gate of sync_app.py not run again" in out_g2
                  and last_ship().get("keptGates") == 1,
                  "the next sync on the same trees is told of the gates kept (a file left by a run that was killed is taken "
                  "in first), runs the rest, and the batch log says how many were not run again")
            check(sync_passes() == n_sp,
                  "a sync that left kept gates out is not itself kept as a pass of the whole step")

            # a gate that wrote into the trees: nothing that passed in that run is kept
            change(1, "gp_b")
            pre(1, "gp_b")
            tgb = joined(1, "gp_b")
            files_before = gate_files()
            sync_seen.clear()
            sync_plan[:] = [{"passes": [G1], "edit": True, "fail": True}]
            st_gb, _o = lead_with(sync_with_passes, holder="driver")
            git(D_app, "checkout", "-q", "--", "js/app.js")
            check(st_gb == "FAILED" and gate_files() == files_before and not pathlib.Path(sync_seen[0]["out"]).exists(),
                  "when a tracked file changed during the sync, none of that run's gate passes is kept")
            # lead --from sync: the leader asked for this very step, so no kept gate is left out of it
            sync_plan[:] = [{"passes": [G1], "fail": True}, {"passes": [G2]}]
            lead_with(sync_with_passes)
            sync_seen.clear()
            st_gf, _o = lead_with(sync_with_passes, from_step="sync")
            check(st_gf == "SHIPPED" and V.entry(S[0], tgb["id"]).get("state") == "shipped"
                  and sync_seen[0]["in"] is None and bool(sync_seen[0]["out"]),
                  "lead --from sync runs every gate of the step again (nothing kept is left out), and still records what passes")

            # a step before the sync wrote into a tracked file: the trees are read again right before the sync, and it
            # is given neither file (nothing is kept from it, and nothing kept for the trees as they were is left out)
            change(1, "gp_e")
            tge = joined(1, "gp_e", no_ticket="the main suite runs in the batch in this check")

            def boot_writes_a_file(unit, log, env, cwd):
                rc = sync_with_passes(unit, log, env, cwd)
                if unit["key"] == "main:boot":
                    put(cwd.parent / "isabi-app" / "js" / "app.js", V.APP_JS + "// written by the start-up suite\n")
                return rc

            sync_seen.clear()
            sync_plan[:] = [{"passes": [G1]}]
            st_ge, _o = lead_with(boot_writes_a_file, holder="driver")
            git(D_app, "checkout", "-q", "--", "js/app.js")
            check(st_ge == "FAILED" and len(sync_seen) == 1 and sync_seen[0]["in"] is None and sync_seen[0]["out"] is None,
                  "when a step before the sync changed a tracked file, the sync is given neither file")
            quiet(RB.abort, D)
            quiet(RB.leave, S[0], tge["id"])

            # a failed check is being tried without some changes (set aside): the sync runs every gate, kept or not
            change(1, "gp_f")
            pre(1, "gp_f")
            tgf = joined(1, "gp_f")
            sync_plan[:] = [{"passes": [G1], "fail": True}, {"passes": [G2], "fail": True}]
            lead_with(sync_with_passes, holder="driver")
            bf_gf = RL.git_dir(D) / RB.BATCH_FILE
            doc_gf = json.loads(bf_gf.read_text(encoding="utf-8"))
            doc_gf["probe"] = {"sig": "sync:isabi/build/verify_three.py", "label": "isabi/build/verify_three.py", "peeled": [{"id": "set-aside-in-this-check"}]}
            bf_gf.write_text(json.dumps(doc_gf), encoding="utf-8")
            sync_seen.clear()
            st_gf2, _o = lead_with(sync_with_passes)
            check(st_gf2 == "FAILED" and bool(RB._kept_gate_count(RB._trees_key(D, D_app)[0])) and len(sync_seen) == 1
                  and sync_seen[0]["in"] is None and bool(sync_seen[0]["out"]),
                  "while a failed check is tried with changes set aside, no kept gate is left out of the sync")
            quiet(RB.abort, D)
            quiet(RB.leave, S[0], tgf["id"])

            # the shell's own environment never names the two files
            os.environ[RB.GATE_PASSES_IN_ENV], os.environ[RB.GATE_PASSES_OUT_ENV] = str(tmp / "from-the-shell-in.json"), str(tmp / "from-the-shell-out.json")
            try:
                env_gp = RB._lead_env("driver")
            finally:
                os.environ.pop(RB.GATE_PASSES_IN_ENV, None)
                os.environ.pop(RB.GATE_PASSES_OUT_ENV, None)
            check(RB.GATE_PASSES_IN_ENV not in env_gp and RB.GATE_PASSES_OUT_ENV not in env_gp,
                  "a file named in the shell that runs lead is not handed to its steps: only lead names them, per sync")

            # an old pass is not reused, and passes are off with the rest
            change(1, "gp_c")
            pre(1, "gp_c")
            tgc = joined(1, "gp_c")
            sync_seen.clear()
            sync_plan[:] = [{"passes": [G1], "fail": True}, {}]
            lead_with(sync_with_passes, holder="driver")
            store_gc = RB._gate_passes_path(RB._trees_key(D, D_app)[0])
            doc_gc = json.loads(store_gc.read_text(encoding="utf-8"))
            kept_gc = sorted(doc_gc["gates"])
            for rec_gc in doc_gc["gates"].values():
                rec_gc["at"] = RL._iso(RL._now() - dt.timedelta(hours=RB.PASS_MAX_AGE_H, minutes=5))
            store_gc.write_text(json.dumps(doc_gc), encoding="utf-8")
            st_gc, _o = lead_with(sync_with_passes)
            check(st_gc == "SHIPPED" and V.entry(S[0], tgc["id"]).get("state") == "shipped" and kept_gc == [G1]
                  and sync_seen[1]["kept"] == [],
                  "a gate pass older than the limit is not reused")
            os.environ[RB.PASSES_ENV] = "off"
            try:
                change(1, "gp_d")
                tgd = joined(1, "gp_d", no_ticket="passes are off in this check")
                sync_seen.clear()
                sync_plan[:] = [{}]
                st_gd, _o = lead_with(sync_with_passes, holder="driver")
            finally:
                os.environ[RB.PASSES_ENV] = "on"
            check(st_gd == "SHIPPED" and V.entry(S[0], tgd["id"]).get("state") == "shipped"
                  and sync_seen[0]["in"] is None and sync_seen[0]["out"] is None,
                  "with ISABI_RELEASE_PASSES=off sync_app.py is given no file: nothing is kept and nothing is left out")
            import sync_app as SA  # noqa: PLC0415
            check(SA.GATE_PASSES_IN_ENV == RB.GATE_PASSES_IN_ENV and SA.GATE_PASSES_OUT_ENV == RB.GATE_PASSES_OUT_ENV
                  and SA.GATE_PASS_MAX_AGE_H == RB.PASS_MAX_AGE_H and SA.GATE_PASSES_V == RB.GATE_PASSES_V,
                  "sync_app.py and release_batch.py agree on the two files, their format and how long a gate pass counts")

            # 12s-4. rule 7 of the tickets (owner 2026-12-10: Lions Phase 3 and Client Portal Phase 7 each met their failing
            # release gates one batch or preflight at a time): a change left out of a batch for a failed gate comes back
            # only on a ticket whose preflight ran every release gate, and its preflight turns --full on by itself
            change(1, "rj_a")
            pre(1, "rj_a")
            trj = joined(1, "rj_a")
            quiet(RB._set_fields, S[0], trj["id"], {"state": "left_out", "gateFailed": True, "batch": None,
                                                     "note": "gates failed in the batch: isabi/build/verify_rj.py"})
            V.feature(apps[0], "wt/rj_a", {"js/rj_a.js": "rj_a fixed\n"})
            tick()
            os.environ[RB.REJOIN_FULL_ENV] = "off"
            try:
                n_rj0 = len(calls)
                st_rj0, _m = pre(1, "rj_a")       # a plain ticket for the fix, as before the rule
                plain_keys = keys(n_rj0)
            finally:
                os.environ.pop(RB.REJOIN_FULL_ENV, None)
            kind_rj, msg_rj = raises(joined, 1, "rj_a")
            check(st_rj0 == "PASSED" and "sync" not in plain_keys and kind_rj == "BatchError"
                  and "every release gate (--full)" in msg_rj and "preflight --app-branch wt/rj_a --full" in msg_rj
                  and "verify_rj.py" in msg_rj and V.entry(S[0], trj["id"]).get("state") == "left_out"
                  and not [e for e in RB.read_line(S[0]) if e.get("state") == "waiting" and (e.get("app") or {}).get("branch") == "wt/rj_a"],
                  "12s-4 a change left out for a failed gate cannot rejoin on a plain ticket: join names the --full "
                  "preflight, and the left-out entry stays")
            n_rj1 = len(calls)
            st_rj1, _m = pre(1, "rj_a")
            auto_keys = keys(n_rj1)
            trj2 = joined(1, "rj_a")
            check(st_rj1 == "PASSED" and "sync" in auto_keys and trj2.get("state") == "waiting" and trj2.get("suspect") is True
                  and (trj2.get("ticket") or {}).get("level") == "full" and not V.entry(S[0], trj["id"]),
                  "12s-4 the preflight of such a change runs every release gate by itself (--full), and on that ticket it "
                  "rejoins, marked suspect, in place of the left-out entry")
            # joined again with the same commits and a plain ticket on record: it keeps its place and its full ticket
            os.environ[RB.REJOIN_FULL_ENV] = "off"
            try:
                pre(1, "rj_a")   # the same trees: every step passed already; the ticket on record is now a plain one
            finally:
                os.environ.pop(RB.REJOIN_FULL_ENV, None)
            trj3 = joined(1, "rj_a")
            check(trj3.get("id") == trj2["id"] and (V.entry(S[0], trj2["id"]).get("ticket") or {}).get("level") == "full",
                  "12s-4 a suspect change already in line keeps its place and its full ticket when a plain one turns up")
            # new commits of that waiting suspect change, on a plain ticket: refused before anything in the line changes
            sha_rj_old = (V.entry(S[0], trj2["id"]).get("app") or {}).get("sha")
            V.feature(apps[0], "wt/rj_a", {"js/rj_a.js": "rj_a fixed again\n"})
            tick()
            os.environ[RB.REJOIN_FULL_ENV] = "off"
            try:
                pre(1, "rj_a")
            finally:
                os.environ.pop(RB.REJOIN_FULL_ENV, None)
            kind_rw, msg_rw = raises(joined, 1, "rj_a")
            e_rw = V.entry(S[0], trj2["id"])
            check(kind_rw == "BatchError" and "--full" in msg_rw and "marked suspect" in msg_rw
                  and e_rw.get("state") == "waiting" and bool(sha_rj_old) and (e_rw.get("app") or {}).get("sha") == sha_rj_old
                  and (e_rw.get("ticket") or {}).get("level") == "full",
                  "12s-4 new commits of a suspect change already in line, on a plain ticket: refused, and its waiting "
                  "entry keeps its commits, its place and its full ticket")
            # the owner's word still lets one back in; a merge clash is not a failed gate
            change(2, "rj_b")
            pre(2, "rj_b")
            trb = joined(2, "rj_b")
            quiet(RB._set_fields, S[1], trb["id"], {"state": "left_out", "gateFailed": True, "batch": None,
                                                     "note": "gates failed in the batch: isabi/build/verify_rj.py"})
            V.feature(apps[1], "wt/rj_b", {"js/rj_b.js": "rj_b fixed\n"})
            tick()
            trb2 = joined(2, "rj_b", no_ticket="the owner: back in without the full run")
            change(3, "rj_c")
            pre(3, "rj_c")
            trc = joined(3, "rj_c")
            quiet(RB._set_fields, S[2], trc["id"], {"state": "left_out", "batch": None, "note": "does not merge with main"})
            V.feature(apps[2], "wt/rj_c", {"js/rj_c.js": "rj_c rebased\n"})
            tick()
            n_rc = len(calls)
            pre(3, "rj_c")
            clash_keys = keys(n_rc)
            trc2 = joined(3, "rj_c")
            check(trb2.get("suspect") is True and bool((trb2.get("ticket") or {}).get("waived"))
                  and "sync" not in clash_keys and trc2.get("state") == "waiting" and not trc2.get("suspect")
                  and (trc2.get("ticket") or {}).get("level") == "suites",
                  "12s-4 the owner's --no-ticket word still lets such a change back in; one left out for a merge clash "
                  "rejoins on a plain ticket, as before")
            parts_rj = {"app": {"branch": "wt/rj_a", "sha": "x"}}
            check(RB._preflight_hint(parts_rj, []).endswith("--app-branch wt/rj_a")
                  and RB._preflight_hint(parts_rj, [], full=True).endswith("--app-branch wt/rj_a --full")
                  and RB._ticket_full({"level": "full"}) and RB._ticket_full({"waived": "x"})
                  and not RB._ticket_full({"level": "suites"}) and not RB._ticket_full({"level": "scoped"})
                  and not RB._ticket_full(None),
                  "12s-4 only a full ticket (or the owner's word) counts, and the hint says --full")
            for sx, ex in ((S[0], trj2), (S[1], trb2), (S[2], trc2)):
                quiet(RB.leave, sx, ex["id"])
        finally:
            os.environ[RB.TICKETS_ENV] = "off"
            os.environ[RB.PASSES_ENV] = "off"
            RB._sync_takes_gates_passed = real_takes

        # 12t. a check that ran out of time singles nobody out by passing later, on main or without a change: by then
        # the PC's browser slot is free again
        tm = join(1, "slow_one")
        tick()

        def boot_runs_out_of_time(unit, log, env, cwd):
            rc = fake_exec(unit, log, env, cwd)
            return -9 if unit["key"] == "main:boot" and extra.get("slowpc") else rc

        extra["slowpc"] = True
        n_tm = len(calls)
        st_tm, _msg, out_tm = driven(boot_runs_out_of_time)
        e_tm = V.entry(S[0], tm["id"])
        check(st_tm == "HELD" and e_tm.get("state") == "waiting" and not e_tm.get("leftOutAt") and RB._held(e_tm)
              and "auto-drop" not in out_tm and keys(n_tm).count("main:boot") == 2,
              "a suite that ran out of time twice for a change alone in its batch: nobody is left out, and main is not "
              "asked, because main passing on a PC that is free again would prove nothing")
        extra.pop("slowpc")
        tick(RB.ALONE_HOLD_MIN * 60 + 60)
        st_tm2, _msg, _out = driven(boot_runs_out_of_time)
        check(st_tm2 == "EMPTY" and V.entry(S[0], tm["id"]).get("state") == "shipped", "once the PC is free it is led again and ships")
        to_a, to_b = join(1, "to_a"), join(2, "to_b")
        tick()

        def gate_runs_out_of_time(unit, log, env, cwd):
            rc = fake_exec(unit, log, env, cwd)
            if unit["key"] == "sync" and (cwd.parent / "isabi-app" / "js" / "to_b.js").exists():
                log.write_text("ERROR: release gate isabi/build/verify_iso.py did not finish within 1800 s; sync stopped.\n", encoding="utf-8")
                return 1
            return rc

        l_to = log_len()
        st_to, _msg, out_to = driven(gate_runs_out_of_time)
        e_tob = V.entry(S[0], to_b["id"])
        check(st_to == "HELD" and V.entry(S[0], to_a["id"]).get("state") == "shipped" and e_tob.get("state") == "waiting"
              and not e_tob.get("leftOutAt") and RB._held(e_tob) and f"setting aside {to_b['id']}" in out_to
              and "auto-drop" not in out_to and "left_out" not in events(l_to),
              "a sync_app.py gate that did not finish, twice, with two changes: the one set aside is not left out when the "
              "rest passes, and alone it is held, not judged")
        quiet(RB.leave, S[1], to_b["id"])

        # 12u. a change built on a held --solo change waits with it: the held change's commits never ship through another
        V.feature(apps[0], "wt/base_held", {"js/base_held.js": "base_held\n"})
        tick()
        bh = quiet(RB.join, S[0], holder="session 1", summary="base_held change", app_branch="wt/base_held", solo=True)
        tick()
        fail["sync"] = 2
        st_bh, _msg, _out = driven()
        V.stacked(apps[2], "wt/on_held", "wt/base_held", {"js/on_held.js": "on_held\n"})
        tick()
        oh = quiet(RB.join, S[2], holder="session 3", summary="on_held change", app_branch="wt/on_held")
        tick()
        n_bh = spawned[0]
        st_bh2, _msg, _out = driven()
        git(seed_app, "fetch", "-q", "origin")
        check(st_bh == "HELD" and st_bh2 == "HELD" and spawned[0] == n_bh
              and all(V.entry(S[0], x["id"]).get("state") == "waiting" for x in (bh, oh))
              and not V.is_ancestor(seed_app, bh["app"]["sha"], "origin/main"),
              "a change built on a held --solo change is not led without it: nothing of the held change reaches main")
        real_acquire, acquired = RL.acquire, []

        def counting_acquire(*a, **k):
            acquired.append(1)
            return real_acquire(*a, **k)

        RL.acquire = counting_acquire
        try:
            built_on_poll = RB.poll_once(S[2], oh["id"])
            built_on_take = quiet(RB.take, S[2], holder="session 3")
        finally:
            RL.acquire = real_acquire
        check(built_on_poll[0] == "WAITING" and "held" in built_on_poll[1] and built_on_take["entries"] == [] and not acquired
              and RL.read_remote_lock(S[0]) == ("", {}),
              "its session is told it waits with the held change, and a take finds nothing without ever taking the lock")
        tick(RB.ALONE_HOLD_MIN * 60 + 60)
        st_bh3, _msg, _out = driven()
        check(st_bh3 == "EMPTY" and all(V.entry(S[0], x["id"]).get("state") == "shipped" for x in (bh, oh)),
              "when the hold runs out the two ship together")

        # 12v. a held change is never led alone when its company falls out while the batch forms; and a left-out mark
        # that could not be written leaves the batch as it was, while one that did land keeps the batch flagged
        lh, lf = join(1, "la_held"), join(2, "la_free")
        tick()
        until_far = RL._iso(RL._now() + dt.timedelta(minutes=RB.ALONE_HOLD_MIN))
        quiet(RB._set_fields, S[0], lh["id"], {"hold": {"until": until_far, "label": "a test", "with": []}})
        real_merge2 = RB._merge_entry

        def free_one_clashes(cwd, app, entry, *a, **k):
            if entry["id"] == lf["id"]:
                return False, "it does not merge cleanly", [], False
            return real_merge2(cwd, app, entry, *a, **k)

        RB._merge_entry = free_one_clashes
        try:
            alone_batch = quiet(RB.take, D, holder="driver")
        finally:
            RB._merge_entry = real_merge2
        e_lh = V.entry(S[0], lh["id"])
        check(alone_batch["entries"] == [] and RL.read_remote_lock(S[0]) == ("", {}) and e_lh.get("state") == "waiting"
              and not e_lh.get("batch") and V.entry(S[0], lf["id"]).get("state") == "left_out",
              "the change a held one was to ride beside falls out while the batch forms: the held change is not led alone")
        quiet(RB.leave, S[1], lf["id"])
        quiet(RB._set_fields, S[0], lh["id"], {"hold": None})
        lg = join(3, "la_other")
        tick()
        quiet(RB.take, D, holder="driver")
        real_set2 = RB._set_fields
        RB._set_fields = lambda cwd, entry_id, changes, **kw: (None if changes.get("state") == "left_out"
                                                               else real_set2(cwd, entry_id, changes, **kw))
        try:
            none_kind, _m = raises(RB.drop, D, lh["id"], reason="spy", reset=True)
        finally:
            RB._set_fields = real_set2
        doc_none = json.loads(bf.read_text(encoding="utf-8"))

        def mark_lands_answer_none(cwd, entry_id, changes, **kw):
            out_e = real_set2(cwd, entry_id, changes, **kw)
            return None if changes.get("state") == "left_out" else out_e

        RB._set_fields = mark_lands_answer_none
        try:
            landed_kind, _m = raises(RB.drop, D, lh["id"], reason="spy", reset=True)
        finally:
            RB._set_fields = real_set2
        doc_landed = json.loads(bf.read_text(encoding="utf-8"))
        n_lb = len(calls)
        (st_lb, _msg_lb), _ = said(RB.lead, D)
        ran_lb = keys(n_lb)
        st_lb2, _msg, _out = driven()
        check(bool(none_kind) and not doc_none.get("rebuilding") and bool(landed_kind) and doc_landed.get("rebuilding")
              and st_lb == "FAILED" and not ran_lb and st_lb2 == "EMPTY"
              and V.entry(S[0], lh["id"]).get("state") == "left_out" and V.entry(S[0], lg["id"]).get("state") == "shipped",
              "a left-out mark that was not written leaves the batch as it was; one that did land keeps the batch flagged, "
              "so nothing is run on it and the other change ships without the left-out one")
        quiet(RB.leave, S[0], lh["id"])
        # the same after a drop: the free change is dropped and only the held one that rode beside it is left
        df, dh = join(1, "dr_free"), join(2, "dr_held")
        tick()
        quiet(RB._set_fields, S[0], dh["id"], {"hold": {"until": RL._iso(RL._now() + dt.timedelta(minutes=RB.ALONE_HOLD_MIN)),
                                                        "label": "a test", "with": []}})
        rode = quiet(RB.take, D, holder="driver")
        after_drop = quiet(RB.drop, D, df["id"], reason="spy", reset=True)
        e_dh = V.entry(S[0], dh["id"])
        check(ids(rode) == [df["id"], dh["id"]] and after_drop["entries"] == [] and RL.read_remote_lock(S[0]) == ("", {})
              and not bf.exists() and e_dh.get("state") == "waiting" and not e_dh.get("batch")
              and V.entry(S[0], df["id"]).get("state") == "left_out",
              "a held change rode beside a free one that was then dropped: the batch is given up, the held change is not led alone")
        quiet(RB.leave, S[0], df["id"])
        quiet(RB._set_fields, S[0], dh["id"], {"hold": None})
        st_dh, _msg, _out = driven()
        check(st_dh == "EMPTY" and V.entry(S[0], dh["id"]).get("state") == "shipped", "its hold over, it ships")

        # 12i. --solo: a batch of its own, and only when it is first in line
        s1 = join(1, "so_a")
        V.feature(apps[1], "wt/so_mid", {"js/so_mid.js": "so_mid\n"})
        tick()
        s2 = quiet(RB.join, S[1], holder="session 2", summary="so_mid change", app_branch="wt/so_mid", solo=True)
        s3 = join(3, "so_c")
        tick()
        (st_s1, _m), _o = said(RB.drive, D, holder="driver", poll_s=0, batches=1)
        es = [V.entry(S[0], x["id"]) for x in (s1, s2, s3)]
        check(s2.get("solo") is True and st_s1 == "DONE" and [e.get("state") for e in es] == ["shipped", "waiting", "shipped"]
              and es[0].get("shippedVersion") == es[2].get("shippedVersion"),
              "a --solo change that is not first is passed over: the changes around it ship together")
        s4 = join(1, "so_d")
        tick()
        (st_s2, _m), _o = said(RB.drive, D, holder="driver", poll_s=0, batches=1)
        es = [V.entry(S[0], x["id"]) for x in (s2, s4)]
        check(st_s2 == "DONE" and [e.get("state") for e in es] == ["shipped", "waiting"]
              and es[0].get("shippedVersion") != V.entry(S[0], s1["id"]).get("shippedVersion"),
              "first in line, the --solo change ships in a batch of its own, with a change waiting behind it")
        (st_s3, _m), _o = said(RB.drive, D, holder="driver", poll_s=0)
        check(st_s3 == "EMPTY" and V.entry(S[0], s4["id"]).get("state") == "shipped",
              "the change behind it ships in the next batch")

        # 13. battery hold (owner 2026-12-05: 3 of 8 failed batch runs of 3 and 4 Dec were on battery). The power source
        # is stood in for; sleeps move the gate's clock 20 s and may bring AC back after a number of them.
        power = {"bat": False, "ac_after": -1}
        real_on_battery, gate_sleep = RB._on_battery, RB._sleep

        def sleep_power(_s) -> None:
            tick(20)
            if power["ac_after"] > 0:
                power["ac_after"] -= 1
                if power["ac_after"] == 0:
                    power["bat"] = False

        RB._on_battery, RB._sleep = (lambda: bool(power["bat"])), sleep_power
        try:
            # 13a. no batch is taken on battery
            bt1 = join(1, "bt1")
            power["bat"] = True
            n_bt = len(calls)
            tick()
            (st_b, msg_b), _o = said(RB.lead, D, holder="driver")
            check(st_b == "BATTERY" and "no batch was taken" in msg_b and keys(n_bt) == [] and RL.read_remote_lock(S[0]) == ("", {})
                  and V.line_ids(S[0], "waiting") == [bt1["id"]] and not (RL.git_dir(D) / RB.BATCH_FILE).exists(),
                  "13a on battery, lead takes no batch (BATTERY): nothing runs, the lock stays free, the change keeps its place")
            sp0 = spawned[0]
            (st_bd, msg_bd), out_bd = said(RB.drive, D, holder="driver", poll_s=0, wait_s=60)
            check(st_bd == "WAITING" and "on battery" in msg_bd and spawned[0] == sp0
                  and "no batch is taken until it is on AC" in out_bd and RL.read_remote_lock(S[0]) == ("", {}),
                  "13a on battery, drive leads nothing: it waits for AC on its usual clock, then ends WAITING (exit 0)")
            # 13b. AC comes back while drive waits: it leads at once
            power["ac_after"] = 2
            (st_bd2, _m), _o = said(RB.drive, D, holder="driver", poll_s=0, wait_s=600, batches=1)
            check(st_bd2 == "DONE" and V.entry(S[0], bt1["id"]).get("state") == "shipped",
                  "13b once the PC is on AC again, drive leads the waiting change and ships it")
            # 13c. a browser step that failed while the PC dropped to battery is not counted: lead waits for AC and runs
            # it again (the step's own retry is not used up on battery)
            bt2 = join(1, "bt2")
            seen_bt: list[str] = []

            def drop_mid_suite(key: str):
                if key == "main:desktop" and not seen_bt:
                    seen_bt.append(key)
                    power["bat"], power["ac_after"] = True, 2
                    return 1
                return None

            extra["on_exec"] = drop_mid_suite
            n_bt2, l_bt2 = len(calls), log_len()
            tick()
            try:
                (st_c, _m), out_c = said(RB.lead, D, holder="driver")
            finally:
                extra.pop("on_exec", None)
            check(st_c == "SHIPPED" and V.entry(S[0], bt2["id"]).get("state") == "shipped" and keys(n_bt2).count("main:desktop") == 2
                  and "running it again (1 of 1)" not in out_c and "while this PC was on battery: not counted" in out_c
                  and "on AC again" in out_c and "battery_rerun" in events(l_bt2),
                  "13c a suite that failed as the PC dropped to battery is not counted (its retry is kept): lead waits for "
                  "AC, runs it again and ships; the batch log says so")
            # 13d. on battery for BATTERY_HOLD_MAX_MIN before a browser step: the batch goes back to the line
            bt3 = join(1, "bt3", gates=(ga,))

            def drop_for_good(key: str):
                if key.startswith("gates:"):
                    power["bat"], power["ac_after"] = True, -1
                return None

            extra["on_exec"] = drop_for_good
            n_bt3, l_bt3 = len(calls), log_len()
            tick()
            try:
                (st_g, msg_g), _o = said(RB.lead, D, holder="driver")
            finally:
                extra.pop("on_exec", None)
            check(st_g == "BATTERY" and "went back to the line" in msg_g and "nobody was left out" in msg_g
                  and keys(n_bt3) == [f"gates:{ga}"] and RL.read_remote_lock(S[0]) == ("", {})
                  and V.line_ids(S[0], "waiting") == [bt3["id"]] and not V.entry(S[0], bt3["id"]).get("leftOutAt")
                  and not (RL.git_dir(D) / RB.BATCH_FILE).exists() and not (RL.git_dir(D) / RB.LEAD_FILE).exists()
                  and "battery" in events(l_bt3),
                  f"13d on battery {RB.BATTERY_HOLD_MAX_MIN} min before a main suite, the batch goes back to the line: lock free, "
                  "the change still waiting (not left out), nothing of the batch left in the worktree")
            power["bat"] = False
            (st_g2, _m), _o = said(RB.drive, D, holder="driver", poll_s=0, batches=1)
            check(st_g2 == "DONE" and V.entry(S[0], bt3["id"]).get("state") == "shipped", "13d on AC again, that change ships")
            # 13e. drive --auto-drop judges no browser failure while the PC is on battery
            bt4 = join(1, "bt4")
            fail["main:desktop"] = 2
            tick()
            res_bt4 = spawn_here(D, holder="driver", max_changes=None, retries=1)
            power["bat"] = True
            did_bt4, said_bt4 = said(RB._auto_recover, D, D.parent / "isabi-app", res_bt4, retries=1, say=print, quiet=True)
            lock_bt4 = RL.read_remote_lock(S[0])[1]
            check(res_bt4.get("state") == "FAILED" and did_bt4 == ("again", "") and "not judged" in said_bt4
                  and RL.held_by_me(lock_bt4, D) and lock_bt4.get("batch") == [bt4["id"]]
                  and V.entry(S[0], bt4["id"]).get("state") == "waiting",
                  "13e a failure met by drive --auto-drop while the PC is on battery is not judged: nobody left out, the batch kept")
            power["bat"] = False
            (st_e2, _m), _o = said(RB.lead, D)
            check(st_e2 == "SHIPPED" and V.entry(S[0], bt4["id"]).get("state") == "shipped", "13e on AC, lead carries on and ships it")
            # 13f. preflight on battery stops before its first browser step: BATTERY, nothing failed, nothing run
            V.feature(apps[0], "wt/bt_pf", {"js/bt_pf.js": "bt_pf\n"})
            tick()
            power["bat"], power["ac_after"] = True, -1
            n_pf = len(calls)
            st_pfb, msg_pfb = quiet(RB.preflight, S[0], holder="session 1", summary="bt_pf change", app_branch="wt/bt_pf")
            power["bat"] = False
            check(st_pfb == "BATTERY" and keys(n_pf) == [] and "nothing failed" in msg_pfb and "Run preflight again on AC" in msg_pfb,
                  f"13f a preflight on battery waits {RB.PREFLIGHT_BATTERY_WAIT_MIN} min for AC, then stops with BATTERY (exit 5), "
                  "never FAILED: no ticket is voided for a battery")
            # 13g. the uncounted reruns stop at BATTERY_RERUNS_PER_STEP: a step that keeps failing as the PC keeps
            # dropping to battery then counts like any failure (lock held), never a loop
            bt8 = join(1, "bt8")

            def drops_every_time(key: str):
                if key == "main:desktop":
                    power["bat"], power["ac_after"] = True, 1
                    return 1
                return None

            extra["on_exec"] = drops_every_time
            n_bt8, l_bt8 = len(calls), log_len()
            tick()
            try:
                (st_8, _m), _o = said(RB.lead, D, holder="driver")
            finally:
                extra.pop("on_exec", None)
            power["bat"] = False
            check(st_8 == "FAILED" and keys(n_bt8).count("main:desktop") == 1 + RB.BATTERY_RERUNS_PER_STEP
                  and events(l_bt8).count("battery_rerun") == RB.BATTERY_RERUNS_PER_STEP
                  and RL.held_by_me(RL.read_remote_lock(S[0])[1], D),
                  f"13g a step that failed on battery runs again at most {RB.BATTERY_RERUNS_PER_STEP} times; then it counts "
                  "(FAILED, the lock held)")
            (st_8b, _m), _o = said(RB.lead, D)
            check(st_8b == "SHIPPED" and V.entry(S[0], bt8["id"]).get("state") == "shipped", "13g on AC, lead carries on and ships")
            # 13h. the two main suites side by side (2 lanes): one fails as the PC drops to battery, the other passes; only
            # the failed one runs again, on AC
            class _AliveProc:
                def poll(self):
                    return None

            @contextlib.contextmanager
            def fake_hold(*_a, lanes=2, **_kw):
                yield RB.BL.BrowserLanePool(active=True, lane_files=[str(tmp / f"lane-{i}.lock") for i in range(lanes)],
                                            holder_proc=_AliveProc())

            real_hold = RB.BL.hold_browser_lanes
            lane_env = {k: os.environ.get(k) for k in (RB.BL.BROWSER_LANES_FORCE_ENV, RB.BL.BROWSER_LANES_ENV)}
            RB.BL.hold_browser_lanes = fake_hold
            os.environ[RB.BL.BROWSER_LANES_FORCE_ENV], os.environ[RB.BL.BROWSER_LANES_ENV] = "1", "2"
            bt9 = join(1, "bt9")
            seen_pair: list[str] = []

            def desktop_drops(key: str):
                if key == "main:desktop" and not seen_pair:
                    seen_pair.append(key)
                    power["bat"], power["ac_after"] = True, 2
                    return 1
                return None

            extra["on_exec"] = desktop_drops
            n_bt9 = len(calls)
            tick()
            try:
                (st_9, _m), out_9 = said(RB.lead, D, holder="driver")
            finally:
                extra.pop("on_exec", None)
                RB.BL.hold_browser_lanes = real_hold
                for k, v in lane_env.items():
                    if v is None:
                        os.environ.pop(k, None)
                    else:
                        os.environ[k] = v
            check(st_9 == "SHIPPED" and keys(n_bt9).count("main:desktop") == 2 and keys(n_bt9).count("main:mobile") == 1
                  and "while this PC was on battery: not counted" in out_9,
                  "13h side by side, the suite that failed on battery runs again on AC; the one that passed is not run twice")
            # 13i. drive --auto-drop judges nothing on what it ran while the PC was on battery. On main (the one-change
            # case): no change left out and no main-red mark; the batch goes back to the line.
            bt10 = join(1, "bt10")

            def fails_here_drops_on_main(unit, log, env, cwd):
                rc = fake_exec(unit, log, env, cwd)
                if unit["key"] == "main:desktop":
                    if (cwd.parent / "isabi-app" / "js" / "bt10.js").exists():
                        return 1
                    power["bat"], power["ac_after"] = True, -1   # run on main to judge it: the PC drops to battery
                    return 1
                return rc

            tick()
            st_10, msg_10, out_10 = driven(fails_here_drops_on_main, wait_s=60)
            e_10 = V.entry(S[0], bt10["id"])
            check(st_10 == "WAITING" and e_10.get("state") == "waiting" and not e_10.get("leftOutAt")
                  and "while the check ran on main: not judged" in out_10 and "on battery" in msg_10
                  and not (RL.git_dir(D) / RB.MAIN_RED_FILE).exists() and RL.read_remote_lock(S[0]) == ("", {}),
                  "13i a check run on main to judge a failure, met by battery: nobody left out, no main-red hold, the batch "
                  "back in the line; drive then waits for AC")
            power["bat"] = False
            (st_10b, _m), _o = said(RB.drive, D, holder="driver", poll_s=0, batches=1)
            check(st_10b == "DONE" and V.entry(S[0], bt10["id"]).get("state") == "shipped", "13i on AC, it ships")
            # 13j. ... and on a gate run alone on the batch, and on each change tried alone on main (several changes)
            bt11a, bt11b = join(1, "bt11a"), join(2, "bt11b")
            gate_a = "isabi-app/build/verify_a.mjs"
            alone_drops = [True]

            def sync_gate_fails(unit, log, env, cwd):
                rc = fake_exec(unit, log, env, cwd)
                if unit["key"] == "sync" and (cwd.parent / "isabi-app" / "js" / "bt11b.js").exists():
                    with open(log, "a", encoding="utf-8") as fh:
                        fh.write(f"ERROR: release gate {gate_a} failed (exit 1, 1.0s) in sync_app.py!\n")
                    return 1
                if unit["key"].startswith("alone:"):
                    if alone_drops[0]:
                        power["bat"], power["ac_after"] = True, -1
                    return 1
                return rc

            RB._lead_exec = sync_gate_fails
            real_iso = RB._isolate_sync_gate_culprit
            try:
                tick()
                res_11 = spawn_here(D, holder="driver", max_changes=None, retries=1)
                did_a, out_a = said(RB._auto_recover, D, D.parent / "isabi-app", res_11, retries=1, say=print, quiet=True)
                power["bat"], alone_drops[0] = False, False

                def iso_on_battery(*_a, **_k):
                    power["bat"] = True
                    return bt11b["id"]

                RB._isolate_sync_gate_culprit = iso_on_battery
                did_b, out_b = said(RB._auto_recover, D, D.parent / "isabi-app", res_11, retries=1, say=print, quiet=True)
            finally:
                RB._lead_exec, RB._isolate_sync_gate_culprit = fake_exec, real_iso
                power["bat"] = False
            lock_11 = RL.read_remote_lock(S[0])[1]
            check(res_11.get("state") == "FAILED" and res_11.get("step") == "sync"
                  and did_a == ("again", "") and "while the gate ran alone on the batch: not judged" in out_a
                  and did_b == ("again", "") and "while each change was tried alone on main: not judged" in out_b
                  and sorted(lock_11.get("batch") or []) == sorted([bt11a["id"], bt11b["id"]])
                  and all(V.entry(S[0], x["id"]).get("state") == "waiting" for x in (bt11a, bt11b)),
                  "13j a gate run alone on the batch, or each change tried alone on main, while on battery: nobody left out, "
                  "the batch kept whole")
            (st_11, _m), _o = said(RB.lead, D)
            check(st_11 == "SHIPPED" and all(V.entry(S[0], x["id"]).get("state") == "shipped" for x in (bt11a, bt11b)),
                  "13j on AC, lead carries on and ships both")
        finally:
            RB._on_battery, RB._sleep = real_on_battery, gate_sleep
            extra.pop("on_exec", None)
        check(RB.POWER_STEPS == ("gates", "main", "sync") and RB.BATTERY_RERUNS_PER_STEP >= 1 and RB.BATTERY_HOLD_MAX_MIN <= 30,
              "13 the hold covers the browser steps only, reruns a battery failure at most a few times, and gives a batch back "
              "within half an hour")

        # 14. the static step (owner 2026-12-05: 4 of the 8 failed runs were checks that need no browser, met only after
        # 12 to 25 minutes of suites): seconds-fast checks run first, in lead and in preflight
        st_site, st_app = tmp / "st" / "isabi", tmp / "st" / "isabi-app"
        put(st_app / "build/verify_gate_theme_switch.py", "# theme\n")
        put(st_app / "build/verify_form_craft.mjs", "// an older form-craft gate\n")
        put(st_app / "build/verify_public_names.py", "# names\n")
        put(st_site / "build/verify_deploy_preflight.py", "# preflight\n")
        su = RB._static_units(st_site, st_app)
        check([u["key"] for u in su] == ["static:isabi-app/build/verify_gate_theme_switch.py", "static:isabi-app/build/verify_public_names.py",
                                         "static:isabi/build/verify_deploy_preflight.py"]
              and all(u["step"] == "static" and u["timeout"] == RB.STATIC_GATE_TIMEOUT_S for u in su)
              and su[1]["env"].get("ISABI_NAMES_REQUIRE_REPO") == "1" and su[0]["env"]["ISABI_APP_SRC"] == str(st_app)
              and su[2]["cwd"] == st_site and su[2]["argv"][1:] == ["build/verify_deploy_preflight.py"],
              "14a the static step runs the checks these trees hold, in order; one that does not know its flag (an older "
              "form-craft gate would walk every form in a browser) is left out")
        put(st_app / "build/verify_form_craft.mjs", "// knows --inventory-only\n")
        su2 = RB._static_units(st_site, st_app)
        check(len(su2) == 4 and su2[1]["key"] == "static:isabi-app/build/verify_form_craft.mjs --inventory-only"
              and su2[1]["argv"][0] == "node" and su2[1]["argv"][1:] == ["build/verify_form_craft.mjs", "--inventory-only"],
              "14a a form-craft gate that knows --inventory-only runs in the static step, with that flag")
        check(RB.LEAD_STEPS[0] == "static" and "static" in RB.PRE_DEPLOY_STEPS and "static" not in RB.POWER_STEPS
              and "static" not in RB.PASS_STEPS,
              "14a static is the first step, before the deploy, never waits for AC, and always runs in lead (a whole-step "
              "pass there covers gates, main and sync only)")
        for repo, rel in ((seed_app, "build/verify_gate_theme_switch.py"), (seed, "build/verify_deploy_preflight.py")):
            git(repo, "fetch", "-q", "origin")
            git(repo, "checkout", "-q", "-f", "-B", "main", "origin/main")
            put(repo / rel, "# a static check (stand-in)\n")
            git(repo, "add", "-A")
            git(repo, "commit", "-q", "-m", f"static check {rel}")
            git(repo, "push", "-q", "origin", "HEAD:main")
        theme, pre = "static:isabi-app/build/verify_gate_theme_switch.py", "static:isabi/build/verify_deploy_preflight.py"
        sc1 = join(1, "sc1")
        n_sc = len(calls)
        tick()
        (st_sc, _m), _o = said(RB.lead, D, holder="driver")
        check(st_sc == "SHIPPED" and V.entry(S[0], sc1["id"]).get("state") == "shipped" and keys(n_sc)[:3] == [theme, pre, "main:desktop"],
              "14b lead runs the static checks first, before any gate, suite or sync")
        # 14c. a static check that fails stops lead in seconds; drive --auto-drop leaves the change out when main passes it
        sd1 = join(1, "sd1")
        n_sd, l_sd = len(calls), log_len()
        tick()
        st_sd, _msg_sd, out_sd = driven(fails_with("sd1.js", theme))
        check(st_sd == "EMPTY" and V.entry(S[0], sd1["id"]).get("state") == "left_out" and keys(n_sd)[:2] == [theme, theme]
              and "main:desktop" not in keys(n_sd) and "left_out" in events(l_sd),
              "14c a static check that fails stops the batch before any suite runs; run on main it passes, so drive "
              "--auto-drop leaves out the one change that broke it")
        # 14d. preflight runs the static checks first too
        V.feature(apps[0], "wt/sc_pf", {"js/sc_pf.js": "sc_pf\n"})
        tick()
        n_pf2 = len(calls)
        st_pf2, _m = quiet(RB.preflight, S[0], holder="session 1", summary="sc_pf change", app_branch="wt/sc_pf")
        check(st_pf2 == "PASSED" and keys(n_pf2)[:3] == [theme, pre, "main:desktop"],
              "14d preflight runs the static checks first, before the main suite")
        # 14e. a lead record from before the static step, resumed after its commit (the upgrade seam): the static checks
        # are never run after the commit or a deploy, where a failure would stop a batch that may be live
        sc2 = join(1, "sc2")
        deploy_once: list[str] = []   # the deploy step alone, once (fail["deploy"] would also hit verify_deploy_preflight)
        extra["on_exec"] = lambda k: (deploy_once.append(k) or 1) if k == "deploy" and not deploy_once else None
        n_e0 = len(calls)
        tick()
        try:
            (st_e1, _m), _o = said(RB.lead, D, holder="driver")
        finally:
            extra.pop("on_exec", None)
        lead_rec = RL.git_dir(D) / RB.LEAD_FILE
        check(st_e1 == "FAILED" and lead_rec.exists() and keys(n_e0).count(pre) == 1 and keys(n_e0)[-1] == "deploy",
              "14e the deploy step fails once after the static checks, the main suites, the sync and the commit")
        rec_e = json.loads(lead_rec.read_text(encoding="utf-8")) if lead_rec.exists() else {}
        rec_e["done"] = [k for k in rec_e.get("done") or [] if not k.startswith("static:")]
        lead_rec.write_text(json.dumps(rec_e), encoding="utf-8")
        n_e = len(calls)
        (st_e2, _m), _o = said(RB.lead, D)
        check(st_e1 == "FAILED" and "commit" in rec_e["done"] and st_e2 == "SHIPPED"
              and keys(n_e) == ["deploy", "push:app", "push:site"] and V.entry(S[0], sc2["id"]).get("state") == "shipped",
              "14e a batch resumed after its commit from a record with no static step runs deploy and the pushes only")

        # 14f. every release gate that opens no browser is in the entry ticket (owner 2026-12-08: v19.6.554 left a change
        # out on a 2 s vm-sandbox gate no ticket ran): preflight runs `sync_app.py --browser-free-gates` as its last static
        # check when main's sync_app.py knows the flag; at the full level its gate passes go to the sync step; lead never.
        bf_unit_none = RB._browser_free_unit(st_site, st_app)
        put(st_site / "build/sync_app.py", '# knows "--browser-free-gates"\n')
        saved_jobs = os.environ.pop("ISABI_SYNC_JOBS", None)
        try:
            bf_u = RB._browser_free_unit(st_site, st_app)
        finally:
            if saved_jobs is not None:
                os.environ["ISABI_SYNC_JOBS"] = saved_jobs
        check(bf_unit_none is None and bf_u is not None and bf_u["key"] == RB.BROWSER_FREE_KEY and bf_u["step"] == "static"
              and bf_u["argv"][1:] == ["build/sync_app.py", "--browser-free-gates"] and bf_u["cwd"] == st_site
              and bf_u["env"]["ISABI_APP_SRC"] == str(st_app) and bf_u["env"]["ISABI_SYNC_IN_PROGRESS"] == "1"
              and bf_u["env"]["ISABI_SYNC_JOBS"] == RB.BROWSER_FREE_JOBS and bf_u["retry"] is False
              and bf_u["timeout"] == RB.BROWSER_FREE_TIMEOUT_S and "static:browser-free-gates" not in [u["key"] for u in RB._static_units(st_site, st_app)]
              and int(bf_u["env"]["ISABI_GATE_TIMEOUT_S"]) * 2 < RB.BROWSER_FREE_TIMEOUT_S,
              "14f the browser-free gates are one static unit when the tree's sync_app.py knows the flag (none otherwise), "
              "never part of lead's static checks")
        git(seed, "fetch", "-q", "origin")
        git(seed, "checkout", "-q", "-f", "-B", "main", "origin/main")
        seed_sa = seed / "build" / "sync_app.py"
        seed_sa_before = seed_sa.read_text(encoding="utf-8") if seed_sa.is_file() else None
        put(seed_sa, (seed_sa_before or "") + '\n# knows "--browser-free-gates"\n')
        git(seed, "add", "-A")
        git(seed, "commit", "-q", "-m", "sync_app.py knows --browser-free-gates")
        git(seed, "push", "-q", "origin", "HEAD:main")
        bf_seen: dict[str, dict] = {}
        bf_clean = {"v": True}
        BF_GATE, SYNC_GATE = "isabi-app/build/verify_typo_hygiene_unit.mjs", "isabi/build/verify_y.py"

        def bf_spy(unit, log, env, cwd):
            k = unit["key"]
            if k in (RB.BROWSER_FREE_KEY, "sync"):
                in_p = env.get(RB.GATE_PASSES_IN_ENV)
                in_doc = json.loads(pathlib.Path(in_p).read_text(encoding="utf-8")) if in_p and pathlib.Path(in_p).is_file() else {}
                bf_seen[k] = {"out": env.get(RB.GATE_PASSES_OUT_ENV), "in": in_p, "in_gates": sorted((in_doc.get("gates") or {}).keys()),
                              "src": (unit.get("env") or {}).get("ISABI_APP_SRC"), "cwd": str(unit.get("cwd"))}
            if env.get(RB.GATE_PASSES_OUT_ENV) and k in (RB.BROWSER_FREE_KEY, "sync"):
                # as sync_app.py: each gate this run passed, at the time it passed (the browser-free run: one unit gate;
                # the sync: one gate it ran itself)
                pathlib.Path(env[RB.GATE_PASSES_OUT_ENV]).write_text(json.dumps(
                    {"v": 1, "clean": bf_clean["v"] if k == RB.BROWSER_FREE_KEY else True,
                     "gates": {(BF_GATE if k == RB.BROWSER_FREE_KEY else SYNC_GATE): {"at": RL._iso(RL._now()), "secs": 2.1}}}),
                    encoding="utf-8")
            return fake_exec(unit, log, env, cwd)

        RB._lead_exec = bf_spy
        saved_passes = os.environ.get(RB.PASSES_ENV)
        try:
            V.feature(apps[0], "wt/bf_pf", {"js/bf_pf.js": "bf_pf\n"})
            tick()
            n_bf = len(calls)
            st_bf, _m = quiet(RB.preflight, S[0], holder="session 1", summary="bf_pf change", app_branch="wt/bf_pf")
            pf_seen = dict(bf_seen.get(RB.BROWSER_FREE_KEY) or {})
            check(st_bf == "PASSED" and keys(n_bf)[:4] == [theme, pre, RB.BROWSER_FREE_KEY, "main:desktop"]
                  and pf_seen.get("out") is None and str(pf_seen.get("src") or "").endswith("isabi-app")
                  and pf_seen.get("src") != str(D.parent / "isabi-app"),
                  "14f preflight runs the browser-free gates after the other static checks, before any suite, on its own "
                  f"sandbox trees (no sync step at this level: no passes file) [{keys(n_bf)} {pf_seen}]")
            bf_seen.clear()
            # with the pass store off (ISABI_RELEASE_PASSES=off, as here) nothing is handed on: the sync runs every gate
            V.feature(apps[0], "wt/bf_off", {"js/bf_off.js": "bf_off\n"})
            tick()
            os.environ[RB.PASSES_ENV] = "off"
            st_bfo, _m = quiet(RB.preflight, S[0], holder="session 1", summary="bf_off change", app_branch="wt/bf_off", full=True)
            check(st_bfo == "PASSED" and RB.BROWSER_FREE_KEY in bf_seen and (bf_seen.get(RB.BROWSER_FREE_KEY) or {}).get("out") is None
                  and "sync" in bf_seen and bf_seen["sync"].get("in") is None,
                  "14f with ISABI_RELEASE_PASSES=off no passes file is written and nothing is handed to the sync step")
            bf_seen.clear()
            os.environ[RB.PASSES_ENV] = "on"   # the hand-off cases below (put back as it was after 14f)

            def kept_steps(sha: str) -> set[str]:
                """The whole-step passes kept for the trees this change's ticket names."""
                tk = json.loads(RB._ticket_path({"app": {"sha": sha}}).read_text(encoding="utf-8")).get("key") or ""
                return set(RB._load_passes(tk).keys())

            sha_bff = V.feature(apps[0], "wt/bf_full", {"js/bf_full.js": "bf_full\n"})
            tick()
            n_bff = len(calls)
            st_bff, _m = quiet(RB.preflight, S[0], holder="session 1", summary="bf_full change", app_branch="wt/bf_full", full=True)
            out_f = (bf_seen.get(RB.BROWSER_FREE_KEY) or {}).get("out")
            in_f = (bf_seen.get("sync") or {}).get("in")
            check(st_bff == "PASSED" and keys(n_bff)[2] == RB.BROWSER_FREE_KEY and keys(n_bff)[-1] == "sync"
                  and bool(out_f) and bool(in_f) and (bf_seen.get("sync") or {}).get("in_gates") == [BF_GATE],
                  f"14f at the full level the sync step is told the browser-free gates already passed on these same trees [{keys(n_bff)} out={out_f} in={in_f} {bf_seen.get('sync')}]")
            kept_bff = kept_steps(sha_bff)
            check(RB.BROWSER_FREE_KEY in kept_bff and "sync" not in kept_bff,
                  f"14f a sync that was told of those passes is not kept as a whole-step pass (dated now it would stretch their age) [{sorted(kept_bff)}]")
            # 14g. the full preflight's release-gate passes are kept (owner 2026-12-11, "keep the full preflight's
            # release-check pass"): until then a sync told of the browser-free passes was kept neither whole nor gate by
            # gate, so lead ran every release gate again for a batch of that one change on the very trees the preflight
            # had checked (10 of 46 shipped batches, 30 to 70 min each under the lock).
            tk_bff = json.loads(RB._ticket_path({"app": {"sha": sha_bff}}).read_text(encoding="utf-8")).get("key") or ""
            kept_g = RB._fresh_gate_passes(RB._read_json_file(RB._gate_passes_path(tk_bff))) if tk_bff else {}
            check(sorted(kept_g) == sorted([BF_GATE, SYNC_GATE]) and not pathlib.Path(in_f or "x").exists()
                  and not pathlib.Path(out_f or "x").exists(),
                  f"14g a full preflight keeps each gate that passed, the browser-free ones and the sync's own, in the store "
                  f"lead reads for these trees; its hand-off files are gone [{sorted(kept_g)}]")
            bf_seen.clear()
            bf_keep = quiet(RB.join, S[0], holder="session 1", summary="bf_full change", app_branch="wt/bf_full")
            n_bfk, l_bfk = len(calls), log_len()
            tick()
            (st_bfk, _m), _o = said(RB.lead, D, holder="driver")
            bfk_keys = keys(n_bfk)
            bfk_row = next((json.loads(ln) for ln in reversed(log_lines()[l_bfk:]) if ln.strip() and not json.loads(ln).get("event")), {})
            check(st_bfk == "SHIPPED" and V.entry(S[0], bf_keep["id"]).get("state") == "shipped"
                  and not [k for k in bfk_keys if k.startswith("main:")] and bfk_keys.count("sync") == 1
                  and (bf_seen.get("sync") or {}).get("in") == str(RB._gate_passes_path(tk_bff))
                  and (bf_seen.get("sync") or {}).get("in_gates") == sorted([BF_GATE, SYNC_GATE])
                  and bfk_row.get("keptGates") == 2,
                  f"14g lead of a batch of that one change on that same main tells its sync every gate the preflight passed "
                  f"(not run again), and runs no main suite [{st_bfk} {bfk_keys} {bf_seen.get('sync')} kept={bfk_row.get('keptGates')}]")
            bf_seen.clear()
            # a gate pass older than a failed preflight of these same commits (ticketVoid) is not offered to the next
            # preflight's sync, as load_have does for whole steps
            fake_key = "f" * 40
            t_old, t_new = RL._now() - dt.timedelta(minutes=30), RL._now() - dt.timedelta(minutes=5)
            RB._write_json_atomic(RB._gate_passes_path(fake_key), {"v": 1, "key": fake_key, "gates": {
                BF_GATE: {"at": RL._iso(t_old), "secs": 1.0}, SYNC_GATE: {"at": RL._iso(t_new), "secs": 1.0}}})
            offer = tmp / "offer-in.json"
            n_all = RB._offer_gate_passes(fake_key, offer)
            all_g = sorted((json.loads(offer.read_text(encoding="utf-8")).get("gates") or {}).keys()) if offer.is_file() else []
            n_cut = RB._offer_gate_passes(fake_key, offer, after=RL._now() - dt.timedelta(minutes=10))
            cut_g = sorted((json.loads(offer.read_text(encoding="utf-8")).get("gates") or {}).keys()) if offer.is_file() else []
            store_after_cut = sorted(RB._fresh_gate_passes(RB._read_json_file(RB._gate_passes_path(fake_key))))
            n_none = RB._offer_gate_passes(fake_key, offer, after=RL._now())
            n_nokey = RB._offer_gate_passes("", offer)
            check(n_all == 2 and all_g == sorted([BF_GATE, SYNC_GATE]) and n_cut == 1 and cut_g == [SYNC_GATE]
                  and n_none == 0 and n_nokey == 0 and not offer.exists(),
                  f"14g a preflight's sync is offered only gate passes newer than a failed preflight of these commits; none "
                  f"left, no file [{n_all} {all_g} {n_cut} {cut_g} {n_none} {n_nokey}]")
            check(store_after_cut == [SYNC_GATE],
                  f"14g and those older passes leave the store, which lead reads with no such cut [{store_after_cut}]")
            RB._gate_passes_path(fake_key).unlink(missing_ok=True)
            # ...through preflight itself: P1 passes, the change joins with its ticket, P2 fails its sync (ticketVoid on
            # the entry), P3's sync is offered only what passed after that: its own browser-free gate, not P1's sync gate
            saved_tk_v = os.environ.get(RB.TICKETS_ENV)
            os.environ[RB.TICKETS_ENV] = "on"
            try:
                V.feature(apps[0], "wt/bf_void", {"js/bf_void.js": "bf_void\n"})
                tick()
                st_v1, _m = quiet(RB.preflight, S[0], holder="session 1", summary="bf_void change", app_branch="wt/bf_void", full=True)
                e_void = quiet(RB.join, S[0], holder="session 1", summary="bf_void change", app_branch="wt/bf_void")
                tick()

                def sync_fails(unit, log, env, cwd):
                    if unit["key"] == "sync":
                        log.write_text("ERROR: release gate isabi/build/verify_y.py failed (exit 1) in sync_app.py!\n", encoding="utf-8")
                        return 1
                    return bf_spy(unit, log, env, cwd)

                RB._lead_exec = sync_fails
                st_v2, _m = quiet(RB.preflight, S[0], holder="session 1", summary="bf_void change", app_branch="wt/bf_void", full=True)
                RB._lead_exec = bf_spy
                void_mark = V.entry(S[0], e_void["id"]).get("ticketVoid") or {}
                tick()
                bf_seen.clear()
                st_v3, _m = quiet(RB.preflight, S[0], holder="session 1", summary="bf_void change", app_branch="wt/bf_void", full=True)
                v3_in = (bf_seen.get("sync") or {}).get("in_gates")
                check(st_v1 == "PASSED" and st_v2 == "FAILED" and bool(void_mark) and st_v3 == "PASSED" and v3_in == [BF_GATE],
                      f"14g a preflight after a failed one of the same commits offers its sync no gate pass from before that "
                      f"failure [{st_v1} {st_v2} void={bool(void_mark)} {st_v3} in={v3_in}]")
                quiet(RB.leave, S[0], e_void["id"])
            finally:
                RB._lead_exec = bf_spy
                if saved_tk_v is None:
                    os.environ.pop(RB.TICKETS_ENV, None)
                else:
                    os.environ[RB.TICKETS_ENV] = saved_tk_v
                bf_seen.clear()
            # need_clean: a run that ended but did not vouch for its trees at every pass adds nothing
            nc_file = tmp / "nc-out.json"
            tk_now, trees_now = RB._trees_key(S[0], apps[0])
            nc_file.write_text(json.dumps({"v": 1, "clean": False, "gates": {BF_GATE: {"at": RL._iso(RL._now()), "secs": 1.0}}}), encoding="utf-8")
            n_nc = RB._merge_gate_passes(S[0], apps[0], tk_now, trees_now, nc_file, need_clean=True)
            nc_file.write_text(json.dumps({"v": 1, "clean": True, "gates": {BF_GATE: {"at": RL._iso(RL._now()), "secs": 1.0}}}), encoding="utf-8")
            n_c = RB._merge_gate_passes(S[0], apps[0], tk_now, trees_now, nc_file, need_clean=True)
            check(n_nc == 0 and n_c == 1 and not nc_file.exists(),
                  f"14g need_clean: passes a run did not vouch for are not kept; vouched for, they are [{n_nc} {n_c} key={bool(tk_now)}]")
            bf_clean["v"] = False
            sha_bfd = V.feature(apps[0], "wt/bf_dirty", {"js/bf_dirty.js": "bf_dirty\n"})
            tick()
            st_bfd, _m = quiet(RB.preflight, S[0], holder="session 1", summary="bf_dirty change", app_branch="wt/bf_dirty", full=True)
            check(st_bfd == "PASSED" and bool((bf_seen.get(RB.BROWSER_FREE_KEY) or {}).get("out")) and (bf_seen.get("sync") or {}).get("in") is None,
                  "14f passes a gate run did not vouch for (a tree written to while they ran) are not handed on: the sync runs them all")
            check("sync" in kept_steps(sha_bfd), "14f a sync that ran every gate itself is kept as a pass, as before")
            bf_seen.clear()
            bf_clean["v"] = True

            def bf_suite_writes(unit, log, env, cwd):
                if unit["key"] == "main:desktop":   # a suite writes into the trees after the browser-free gates passed
                    put(pathlib.Path(unit["cwd"]) / "js" / "left_by_a_suite.js", "x\n")
                return bf_spy(unit, log, env, cwd)

            RB._lead_exec = bf_suite_writes
            V.feature(apps[0], "wt/bf_wrote", {"js/bf_wrote.js": "bf_wrote\n"})
            tick()
            st_bfw, _m = quiet(RB.preflight, S[0], holder="session 1", summary="bf_wrote change", app_branch="wt/bf_wrote", full=True)
            RB._lead_exec = bf_spy
            check(st_bfw == "PASSED" and bool((bf_seen.get(RB.BROWSER_FREE_KEY) or {}).get("out")) and "sync" in bf_seen
                  and bf_seen["sync"].get("in") is None,
                  "14f the trees are read again right before the hand-off: after a suite wrote into them the sync runs every gate")
            bf_fail = {"n": 0}
            bf_clean["v"] = True

            def bf_fails(unit, log, env, cwd):
                if unit["key"] == RB.BROWSER_FREE_KEY:
                    bf_fail["n"] += 1
                    log.write_text("ERROR: release gate isabi-app/build/verify_typo_hygiene_unit.mjs failed (exit 1)\n", encoding="utf-8")
                    return 1
                return bf_spy(unit, log, env, cwd)

            RB._lead_exec = bf_fails
            V.feature(apps[0], "wt/bf_red", {"js/bf_red.js": "bf_red\n"})
            tick()
            n_bfr = len(calls)
            st_bfr, msg_bfr = quiet(RB.preflight, S[0], holder="session 1", summary="bf_red change", app_branch="wt/bf_red")
            check(st_bfr == "FAILED" and bf_fail["n"] == 1 and "main:desktop" not in keys(n_bfr) and "--browser-free-gates" in msg_bfr,
                  f"14f a browser-free gate that fails stops the preflight before any suite, run once (sync_app.py retries each gate itself) [{st_bfr} n={bf_fail['n']} {keys(n_bfr)} {msg_bfr[:160]}]")
            bat = {"on": False, "n": 0}
            real_on_bat_bf, real_sleep_bf = RB._on_battery, RB._sleep

            def bf_on_battery(unit, log, env, cwd):
                if unit["key"] == RB.BROWSER_FREE_KEY:
                    bat["n"] += 1
                    if bat["n"] == 1:   # the PC drops to battery while the gates run, and they time out
                        bat["on"] = True
                        log.write_text("ERROR: release gate isabi-app/build/verify_typo_hygiene_unit.mjs did not finish\n", encoding="utf-8")
                        return 1
                return bf_spy(unit, log, env, cwd)

            RB._lead_exec, RB._on_battery = bf_on_battery, (lambda: bat["on"])
            RB._sleep = lambda _s: (bat.update(on=False), tick(20))   # back on AC at the next look
            try:
                V.feature(apps[0], "wt/bf_bat", {"js/bf_bat.js": "bf_bat\n"})
                tick()
                st_bfb, msg_bfb = quiet(RB.preflight, S[0], holder="session 1", summary="bf_bat change", app_branch="wt/bf_bat")
            finally:
                RB._on_battery, RB._sleep = real_on_bat_bf, real_sleep_bf
            check(st_bfb == "PASSED" and bat["n"] == 2,
                  f"14f a browser-free gate that fails while the PC is on battery is not counted: preflight waits for AC, runs them again and passes [{st_bfb} n={bat['n']} {msg_bfb[:120]}]")
            RB._lead_exec = bf_spy
            bf_ld = join(1, "bf_ld")
            n_bfl = len(calls)
            tick()
            (st_bfl, _m), _o = said(RB.lead, D, holder="driver")
            check(st_bfl == "SHIPPED" and V.entry(S[0], bf_ld["id"]).get("state") == "shipped" and RB.BROWSER_FREE_KEY not in keys(n_bfl),
                  "14f lead does not run them as a step of its own: its sync step runs that tier first")
        finally:
            RB._lead_exec = fake_exec
            if saved_passes is None:
                os.environ.pop(RB.PASSES_ENV, None)
            else:
                os.environ[RB.PASSES_ENV] = saved_passes
            git(seed, "fetch", "-q", "origin")
            git(seed, "checkout", "-q", "-f", "-B", "main", "origin/main")
            if seed_sa_before is None:
                seed_sa.unlink(missing_ok=True)
            else:
                put(seed_sa, seed_sa_before)
            git(seed, "add", "-A")
            git(seed, "commit", "-q", "-m", "sync_app.py as before 14f")
            git(seed, "push", "-q", "origin", "HEAD:main")

        # 11. wiring
        check(V.exits(RB.main, ["drive"]) == 2 and V.exits(RB.main, ["lead", "--max", "few"]) == 2,
              "the CLI refuses drive without --holder and a limit that is not a number (exit 2)")
        wf = (BUILD.parent / ".github" / "workflows" / "deploy.yml").read_text(encoding="utf-8")
        check("python3 build/verify_release_lead.py" in wf, "the push-to-main workflow runs this gate")
        src = (BUILD / "release_batch.py").read_text(encoding="utf-8")
        check('ISABI_BROWSER_SLOT_PRIORITY="leader"' in src and "deploy_cloudflare.py\", \"--pages-only\"" in src,
              "lead marks its commands as the release leader's and deploys from this PC (--pages-only)")
        check('"BATTERY": 5' in src and '"BATTERY" else 3' in src,
              "lead and preflight end with exit 5 on BATTERY: nothing failed, try again on AC")

        # 15. Phase 0 telemetry: failedGate + retry outcome on failed events, and lockSecs / queueSecs / preflightSecs /
        #     gateQueuedSecs / browserQueuedSecs on shipped batch rows.
        _prev_tk_p0 = os.environ.get(RB.TICKETS_ENV)
        os.environ[RB.TICKETS_ENV] = "on"
        try:
            V.feature(apps[0], "wt/p0_tel", {"js/p0_tel.js": "p0\n"})
            tick(5)
            st_p0_pf, _m_p0 = quiet(RB.preflight, S[0], holder="session 1", summary="p0 tel change", app_branch="wt/p0_tel")
            t_path_p0 = RB._ticket_path({"app": {"sha": git(apps[0], "rev-parse", "wt/p0_tel")}})
            t_doc_p0 = json.loads(t_path_p0.read_text(encoding="utf-8")) if t_path_p0.is_file() else {}
            check(st_p0_pf == "PASSED" and isinstance(t_doc_p0.get("preflightSecs"), (int, float))
                  and isinstance(t_doc_p0.get("browserQueuedSecs"), (int, float)),
                  "15a preflight records preflightSecs and browserQueuedSecs on the entry ticket")
            tick(45)
            p0_e = quiet(RB.join, S[0], holder="session 1", summary="p0 tel change", app_branch="wt/p0_tel")
            tick(30)
            # First lead run fails inside sync_app.py with structured telemetry naming failedGate + gateQueuedSecs.
            p0_tel_calls: list[str] = []

            def p0_fail_sync(unit: dict, log: pathlib.Path, env: dict, cwd: pathlib.Path) -> int:
                k = unit["key"]
                p0_tel_calls.append(k)
                if k == "sync":
                    tel_path = env.get(RB.SYNC_TELEMETRY_ENV)
                    if tel_path:
                        pathlib.Path(tel_path).write_text(json.dumps({
                            "syncTiers": {"unit": 10.0, "slot": 25.0},
                            "gateSecsTop": {"isabi-app/build/verify_demo_gate.mjs": 25.0},
                            "failedGate": "isabi-app/build/verify_demo_gate.mjs",
                            "failedGateRetried": True,
                            "failedGateRetryPassed": False,
                            "flakyGates": ["isabi-app/build/verify_seat_preview_resume.mjs"],
                            "gateQueuedSecs": {"isabi-app/build/verify_demo_gate.mjs": 18.0},
                            "slotHolderQueuedSecs": 12.0,
                        }), encoding="utf-8")
                    log.write_text("ERROR: release gate isabi-app/build/verify_demo_gate.mjs failed (exit 1) in sync_app.py!\n", encoding="utf-8")
                    return 1
                return fake_exec(unit, log, env, cwd)

            RB._lead_exec = p0_fail_sync
            l_p0 = log_len()
            (st_p0_fail, _m_fail), _o_fail = said(RB.lead, D, holder="driver")
            fail_rows_p0 = [json.loads(ln) for ln in batch_log.read_text(encoding="utf-8").splitlines()[l_p0:] if ln.strip()]
            check(st_p0_fail == "FAILED" and len(fail_rows_p0) == 1
                  and fail_rows_p0[0].get("event") == "failed"
                  and fail_rows_p0[0].get("failedGate") == "isabi-app/build/verify_demo_gate.mjs"
                  and fail_rows_p0[0].get("retried") is True
                  and fail_rows_p0[0].get("retryPassed") is False
                  and (fail_rows_p0[0].get("gateQueuedSecs") or {}).get("isabi-app/build/verify_demo_gate.mjs") == 18.0
                  and fail_rows_p0[0].get("flakyGates") == ["isabi-app/build/verify_seat_preview_resume.mjs"],
                  "15b failed event row carries failedGate, retried, retryPassed=False, flakyGates and gateQueuedSecs")
            RB._lead_exec = fake_exec
            tick(90)
            l_p0_ship = log_len()
            (st_p0_ok, _m_ok), _o_ok = said(RB.lead, D)
            ship_rows_p0 = [json.loads(ln) for ln in batch_log.read_text(encoding="utf-8").splitlines()[l_p0_ship:] if ln.strip()]
            srow = ship_rows_p0[0] if ship_rows_p0 else {}
            s_ent = next((x for x in (srow.get("entries") or []) if x.get("id") == p0_e["id"]), {})
            check(st_p0_ok == "SHIPPED" and len(ship_rows_p0) == 1
                  and isinstance(srow.get("lockSecs"), (int, float)) and srow["lockSecs"] >= 90.0
                  and bool(srow.get("takenAt"))
                  and s_ent.get("queueSecs") == 30.0
                  and s_ent.get("preflightSecs") == t_doc_p0.get("preflightSecs")
                  and s_ent.get("browserQueuedSecs") == t_doc_p0.get("browserQueuedSecs"),
                  "15c shipped batch row carries lockSecs (including retry pause), takenAt, and per-entry queue/preflight timings")
        finally:
            os.environ[RB.TICKETS_ENV] = _prev_tk_p0 or "off"
    finally:
        RB._lead_exec, RB._spawn_lead, RB._sleep, RB._mono = real_exec, real_spawn, real_sleep, real_mono
        RB.LEAD_POLL_S, RB.LEAD_RENEW_S = real_poll, real_renew
        for k, v in saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        shutil.rmtree(tmp, ignore_errors=True)

    failed = [n for ok, n in V.RESULTS if not ok]
    print(f"\nverify_release_lead: {len(V.RESULTS) - len(failed)}/{len(V.RESULTS)} checks passed")
    for n in failed:
        print(f"FAILED: {n}")
    return 1 if failed else 0


NATIVE_SLICE_FLAG = "--native-slice"


def native_slice() -> int:  # noqa: PLR0915
    """N1 to N5: lead on this PC's own OS, small (two changes), with the same stand-ins as main() for the commands a
    leader runs; the git work (take, the merge hand-off, the commit, both pushes) and the step runner are real."""
    tmp = pathlib.Path(tempfile.mkdtemp(prefix="isabi-release-lead-native-"))
    saved = {k: os.environ.get(k) for k in ENV_KEYS}
    for k in ("ISABI_RELEASE_LOCK", "ISABI_RELEASE_BACKEND", "ISABI_RELEASE_API_URL", RB.MAX_BATCH_ENV, RB.LEAD_RESULT_ENV):
        os.environ.pop(k, None)
    os.environ.update(V.IDENT)
    os.environ[V.LIVE] = "19.6.100"
    os.environ[RB.RELEASE_LOG_ENV] = "off"
    os.environ[RB.BATCH_LOG_ENV] = str(tmp / "batches.log")
    real_exec, real_mono = RB._lead_exec, RB._mono
    real_poll, real_renew = RB.LEAD_POLL_S, RB.LEAD_RENEW_S
    tick()
    try:
        for name in ("isabi.git", "isabi-app.git"):
            git(tmp, "init", "-q", "--bare", "-b", "main", str(tmp / name))
        seed = V.session(tmp, "seed")
        seed_app = seed.parent / "isabi-app"
        for rel, body in (("sw.js", V.SW), ("index.html", V.INDEX), ("manifest.json", V.MANIFEST), ("js/app.js", V.APP_JS),
                          ("build/verify_a.mjs", "// gate a\n")):
            put(seed_app / rel, body)
        for rel, body in (("app/sw.js", V.SW), ("functions/_lib/deployed_shell.js", "export const DEPLOYED_SHELL_VER = '19.6.100';\n"),
                          ("functions/api.js", V.API_JS)):
            put(seed / rel, body)
        for repo in (seed_app, seed):
            git(repo, "add", "-A")
            git(repo, "commit", "-q", "-m", "seed")
            git(repo, "push", "-q", "origin", "HEAD:main")
        S1 = V.session(tmp, "S1")
        app1 = S1.parent / "isabi-app"
        (tmp / "driver").mkdir()
        D = tmp / "driver" / "isabi"
        git(tmp, "clone", "-q", "-c", "core.autocrlf=false", str(tmp / "isabi.git"), str(D))
        git(tmp, "clone", "-q", "-c", "core.autocrlf=false", str(tmp / "isabi-app.git"), str(tmp / "driver" / "isabi-app"))
        calls: list[str] = []
        fail: dict[str, int] = {}

        def fake_exec(unit: dict, log: pathlib.Path, env: dict, cwd: pathlib.Path) -> int:
            key = unit["key"]
            calls.append(key)
            log.write_text(f"$ {' '.join(unit['argv'])}\nlast line of {key}\n", encoding="utf-8")
            for k in list(fail):
                if k in key and fail[k] > 0:
                    fail[k] -= 1
                    return 1
            app = cwd.parent / "isabi-app"
            if key == "sync":
                ver = RB.shell_ver_of((app / "sw.js").read_bytes())
                (cwd / "app").mkdir(exist_ok=True)
                (cwd / "app" / "sw.js").write_bytes(text(app / "sw.js").encode("utf-8"))
                put(cwd / "functions" / "_lib" / "deployed_shell.js", f"export const DEPLOYED_SHELL_VER = '{ver}';\n")
            elif key == "deploy":
                quiet(RL.claim_deploy, cwd, git(cwd, "rev-parse", "HEAD"), "pages-only deploy")
                os.environ[V.LIVE] = RB.shell_ver_of((cwd / "app" / "sw.js").read_bytes())
            elif key.startswith("push:"):
                return real_exec(unit, log, env, cwd)   # a real git push, from this OS
            return 0

        RB._lead_exec, RB._mono = fake_exec, (lambda: float(V.CLOCK[0]))
        ga = "isabi-app: node build/verify_a.mjs"

        def join(name: str, gates: tuple[str, ...] = ()) -> dict:
            V.feature(app1, f"wt/{name}", {f"js/{name}.js": f"{name}\n"})
            tick()
            return quiet(RB.join, S1, holder="session 1", summary=f"{name} change", app_branch=f"wt/{name}", gates=gates)

        hand_off = "THEO-Linux" if RB._can_wsl_merge(D, D.parent / "isabi-app") else "this OS"
        # N1. lead from take to done on this OS
        e1 = join("n1", gates=(ga,))
        tick()
        (state, msg), _out = said(RB.lead, D, holder="driver")
        git(seed, "fetch", "-q", "origin")
        check(state == "SHIPPED" and "v19.6.101" in msg
              and calls == [f"gates:{ga}", "main:desktop", "main:mobile", "main:boot", "sync", "deploy", "push:app", "push:site"]
              and RL.read_remote_lock(S1) == ("", {}) and V.entry(S1, e1["id"]).get("state") == "shipped"
              and "isabi-mfg-v19.6.101" in git(seed, "show", "origin/main:app/sw.js"),
              f"N1 lead takes, merges (hand-off: {hand_off}), runs its steps, commits, pushes both mains and ships, on this OS")
        # N2. a failing step stops the batch with the lock held
        e2 = join("n2")
        tick()
        fail["main:mobile"] = 2
        n0 = len(calls)
        (state, msg), _out = said(RB.lead, D, holder="driver")
        lock = RL.read_remote_lock(S1)[1]
        check(state == "FAILED" and "stopped at step main" in msg and calls[n0:] == ["main:desktop", "main:mobile", "main:mobile"]
              and RL.held_by_me(lock, D) and lock.get("batch") == [e2["id"]],
              "N2 a step that fails twice stops lead with the lock held and the change still in the batch")
        # N3. the real step runner (stood in for above): its time limit and taskkill, the lock renewed while a step
        # runs, a step's own variables, a program that cannot start
        RB.LEAD_POLL_S, RB.LEAD_RENEW_S = 0.3, 0
        exp0 = lock["expiresAt"]
        tick(120)
        t_real = time.monotonic()
        rc_slow = real_exec({"key": "t", "argv": [sys.executable, "-c", "import time; time.sleep(120)"], "cwd": D, "timeout": 1},
                            tmp / "t-slow.log", dict(os.environ), D)
        took = time.monotonic() - t_real
        exp1 = RL.read_remote_lock(S1)[1]["expiresAt"]
        check(rc_slow == -9 and took < 60 and "over its limit" in text(tmp / "t-slow.log") and exp1 > exp0,
              f"N3 a step over its time limit is stopped with what it started ({took:.1f}s), and the lock was renewed meanwhile")
        rc_env = real_exec({"key": "t", "argv": [sys.executable, "-c", "import os; print('ENV=' + os.environ.get('ISABI_ZZ_UNIT', ''))"],
                            "cwd": D, "env": {"ISABI_ZZ_UNIT": "own"}}, tmp / "t-env.log", dict(os.environ), D)
        rc_none = real_exec({"key": "t", "argv": ["no-such-program-isabi"], "cwd": D}, tmp / "t-none.log", dict(os.environ), D)
        check(rc_env == 0 and "ENV=own" in text(tmp / "t-env.log") and rc_none == -2 and "could not start" in text(tmp / "t-none.log"),
              "N3 a step's own variables reach its command (the static checks' ISABI_APP_SRC); a missing program is a failed step")
        RB.LEAD_POLL_S, RB.LEAD_RENEW_S = real_poll, real_renew
        # N4. one lead per worktree (the process check of this OS), then the resume from the failed step
        pid_file = RL.git_dir(D) / RB.LEAD_PID_FILE
        pid_file.write_text(json.dumps({"pid": os.getppid(), "host": socket.gethostname(), "at": "now"}), encoding="utf-8")
        n1 = len(calls)
        kind, why = raises(RB.lead, D)
        check(kind == "BatchError" and "already running in this worktree" in why and calls[n1:] == [],
              "N4 a second lead in the same worktree is refused while the first one's process lives")
        pid_file.write_text(json.dumps({"pid": 99999999, "host": socket.gethostname()}), encoding="utf-8")
        (state, msg), _out = said(RB.lead, D)
        check(state == "SHIPPED" and "v19.6.102" in msg and not pid_file.exists()
              and calls[n1:] == ["main:mobile", "main:boot", "sync", "deploy", "push:app", "push:site"]
              and RL.read_remote_lock(S1) == ("", {}),
              "N4 a mark left by a killed lead is cleared, and lead carries on from the failed step and ships")
        # N5. the power source, read from this OS (GetSystemPowerStatus on Windows)
        saved_hold = os.environ.pop(RB.BATTERY_HOLD_ENV, None)
        try:
            probe = RB._on_battery()
            os.environ[RB.BATTERY_HOLD_ENV] = "off"
            off = RB._on_battery()
        finally:
            if saved_hold is None:
                os.environ.pop(RB.BATTERY_HOLD_ENV, None)
            else:
                os.environ[RB.BATTERY_HOLD_ENV] = saved_hold
        check(isinstance(probe, bool) and off is False,
              f"N5 the power probe answers on this PC ({'battery' if probe else 'AC'}); ISABI_BATTERY_HOLD=off switches the hold off")
    finally:
        RB._lead_exec, RB._mono = real_exec, real_mono
        RB.LEAD_POLL_S, RB.LEAD_RENEW_S = real_poll, real_renew
        for k, v in saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        shutil.rmtree(tmp, ignore_errors=True)
    failed = [n for ok, n in V.RESULTS if not ok]
    print(f"\nverify_release_lead native slice: {len(V.RESULTS) - len(failed)}/{len(V.RESULTS)} checks passed")
    for n in failed:
        print(f"FAILED: {n}")
    return 1 if failed else 0


def _gate_rc(native_rc: int, wsl_rc: int | None) -> int:
    """The gate's exit code: the native slice failing, or the whole gate failing in THEO-Linux, fails it."""
    return 1 if native_rc or wsl_rc else 0


def _run() -> int:
    if NATIVE_SLICE_FLAG in sys.argv[1:]:
        return native_slice()
    if not WF.wsl_fast_enabled():
        # Linux (the GitHub runner, inside THEO-Linux), a PC without THEO-Linux, or THEO_WSL_FAST=off: the whole gate
        # here. THEO_WSL_FAST=require without THEO-Linux still stops here, as before.
        maybe_reexec_in_wsl(__file__, "__main__")
        return main()
    rc_native = native_slice()
    del V.RESULTS[:]
    print("\n[verify_release_lead] native slice done on Windows; the whole gate now runs in THEO-Linux", flush=True)
    wsl_rc: int | None = None
    try:
        maybe_reexec_in_wsl(__file__, "__main__")
    except SystemExit as exc:
        if exc.code == 130:
            raise   # Ctrl-C while it ran in THEO-Linux
        if isinstance(exc.code, int):
            wsl_rc = exc.code
        else:
            print(f"FAILED: the gate could not run in THEO-Linux - {exc.code}")
            wsl_rc = 1
    if wsl_rc is None:   # it ran nowhere (the script was not reachable inside WSL2): the whole gate here
        return _gate_rc(rc_native, main())
    print(f"\nverify_release_lead: native slice on Windows {'passed' if rc_native == 0 else 'FAILED'}; the whole gate in "
          f"THEO-Linux {'passed' if wsl_rc == 0 else f'FAILED (exit {wsl_rc})'}")
    return _gate_rc(rc_native, wsl_rc)


if __name__ == "__main__":
    sys.exit(_run())
