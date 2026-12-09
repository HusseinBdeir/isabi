"""verify_sync_gate_passes.py - sync_app.py keeps each release gate that passed, for the release leader (owner 2026-12-01).

The sync step was 29 of a batch's 49 minutes, and a sync that stopped at one gate ran every gate that had already
passed all over again on its next run. The leader (release_batch.py lead) now names two files; sync_app.py leaves out
the gates the first lists and writes each gate that passes into the second. Nothing real is run here: subprocess is
replaced by a recorder. The leader's side (which trees a pass is for, when it is added) is in verify_release_lead.py.

  1. with neither file named (every run by hand) every gate runs and nothing is written
  2. a gate that passes is written at once, with its time; a gate that fails is not
  3. a gate listed as kept is not run: "KEPT", counted in the telemetry, and it costs no time there
  4. a kept pass older than the limit, dated ahead of the clock, or in a file of another shape is not used
  5. the gates on the synced bundle, and any gate run without keep_pass, always run and are never written
  6. a gate that is set aside is reported as set aside, kept or not, and never written
  7. the speed gate is kept under its own name (with its arguments), apart from a plain run of the same script
  8. the two files are not handed down to the gates themselves
  9. run through the pool: kept gates are left out, the others run, and all of them end up in the file
 10. a gate that failed once and passed its second run is kept; one that failed for good is not

Usage: python build/verify_sync_gate_passes.py
"""
from __future__ import annotations

import contextlib
import datetime as dt
import io
import json
import os
import subprocess
import sys
import tempfile

BUILD = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, BUILD)
import gates_set_aside as gsa  # noqa: E402
import sync_app as sa  # noqa: E402

passed = 0
failed = 0


def check(ok: bool, name: str, detail: str = "") -> None:
    global passed, failed
    if ok:
        passed += 1
        print(f"ok   {name}")
    else:
        failed += 1
        print(f"FAIL {name}{' - ' + detail if detail else ''}")


# Scripts that exist in this tree (sync_app.py skips a gate whose file is missing); none is ever really run.
G_A = ("isabi", "build/verify_sync_gate_passes.py", "python")
G_B = ("isabi", "build/verify_sync_gate_retry.py", "python")
G_C = ("isabi", "build/verify_gates_set_aside.py", "python")
ID_A, ID_B, ID_C = (f"{g[0]}/{g[1]}" for g in (G_A, G_B, G_C))

calls: list[str] = []
child_envs: list[dict] = []
outcomes: dict[str, list[int]] = {}   # per script name: exit codes, the last one repeats


def fake_run(cmd, **kw):
    name = os.path.basename(str(cmd[1]))
    calls.append(name + ("".join(" " + str(a) for a in cmd[2:])))
    child_envs.append(dict(kw.get("env") or {}))
    seq = outcomes.get(name) or [0]
    rc = seq.pop(0) if len(seq) > 1 else seq[0]
    return subprocess.CompletedProcess(cmd, rc, stdout=("FAIL something\n" if rc else "all: 3 passed, 0 failed\n"), stderr="")


def iso(t: dt.datetime) -> str:
    return t.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


NOW = dt.datetime.now(dt.timezone.utc)


def run(fn, *a, in_file: str = "", out_file: str = "", **kw):
    """fn(*a, **kw) inside a fresh run of sync_app's gate-pass state: (result or None, stopped, stdout, stderr)."""
    calls.clear()
    child_envs.clear()
    for k, v in ((sa.GATE_PASSES_IN_ENV, in_file), (sa.GATE_PASSES_OUT_ENV, out_file)):
        if v:
            os.environ[k] = v
        else:
            os.environ.pop(k, None)
    sa._reset_gate_passes()
    out, err = io.StringIO(), io.StringIO()
    res, stopped = None, False
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        try:
            res = fn(*a, **kw)
        except SystemExit:
            stopped = True
    return res, stopped, out.getvalue(), err.getvalue()


def written(path: str) -> dict:
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh).get("gates") or {}
    except (OSError, ValueError):
        return {}


def main() -> int:  # noqa: PLR0915
    tmp = tempfile.mkdtemp(prefix="isabi-gate-passes-")
    in_f, out_f = os.path.join(tmp, "kept.json"), os.path.join(tmp, "new.json")
    aside_f = os.path.join(tmp, "aside.json")
    saved_env = {k: os.environ.get(k) for k in (sa.GATE_PASSES_IN_ENV, sa.GATE_PASSES_OUT_ENV, gsa.SET_ASIDE_PATH_ENV,
                                                sa.GATE_TIMINGS_CACHE_ENV, sa.SYNC_JOBS_ENV)}
    os.environ[gsa.SET_ASIDE_PATH_ENV] = aside_f
    os.environ[sa.GATE_TIMINGS_CACHE_ENV] = os.path.join(tmp, "timings.json")
    real_run, real_gates = subprocess.run, sa.RELEASE_GATES
    sa.subprocess.run = fake_run
    try:
        # 1. by hand: nothing kept, nothing written
        tel: dict = {"syncTiers": {}, "gateSecs": {}}
        res, stopped, out, _err = run(sa._run_gate, *G_A, 600, "--skip-release-gates", telemetry=tel, keep_pass=True)
        check(res is not None and res["ok"] and not res.get("skipped") and len(calls) == 1 and not os.path.exists(out_f)
              and "KEPT" not in out,
              "with neither file named a gate runs as always and nothing is written")

        # 2. a pass is written at once; a failure is not
        outcomes.clear()
        res, _s, _o, _e = run(sa._run_gate, *G_A, 600, "--skip-release-gates", out_file=out_f, keep_pass=True)
        w = written(out_f)
        check(list(w) == [ID_A] and isinstance(w[ID_A].get("secs"), (int, float)) and str(w[ID_A].get("at", "")).endswith("Z"),
              "a gate that passes is written to the file the leader named, with when and how long")
        os.remove(out_f)
        outcomes["verify_sync_gate_passes.py"] = [1]
        _r, stopped, _o, err = run(sa._run_gate, *G_A, 600, "--skip-release-gates", out_file=out_f, keep_pass=True)
        check(stopped and "ERROR: release gate isabi/build/verify_sync_gate_passes.py failed" in err and not os.path.exists(out_f)
              and len(calls) == 2,
              "a gate that fails (both runs) stops the sync and is not written")
        outcomes.clear()

        # 3. a kept gate is not run
        with open(in_f, "w", encoding="utf-8") as fh:
            json.dump({"v": 1, "key": "k", "gates": {ID_A: {"at": iso(NOW - dt.timedelta(minutes=30)), "secs": 41.5}}}, fh)
        tel = {"syncTiers": {}, "gateSecs": {}}
        res, stopped, out, _e = run(sa._run_gate, *G_A, 600, "--skip-release-gates", telemetry=tel, in_file=in_f, out_file=out_f,
                                    keep_pass=True)
        check(res is not None and res["ok"] and res.get("kept") and res.get("skipped") and not calls and not stopped
              and f"KEPT: release gate {ID_A} passed on these same trees" in out and "41.5s then" in out,
              "a gate the leader lists as passed on these same trees is not run, and the log says KEPT with when it passed")
        check(tel.get("keptGates") == [ID_A] and ID_A not in tel["gateSecs"] and not os.path.exists(out_f),
              "it is counted in the telemetry, adds no time there, and is not written a second time")
        res, _s, _o, _e = run(sa._run_gate, *G_B, 600, "--skip-release-gates", in_file=in_f, out_file=out_f, keep_pass=True)
        check(res is not None and not res.get("kept") and len(calls) == 1 and list(written(out_f)) == [ID_B],
              "a gate that is not in the list runs and is written")
        os.remove(out_f)

        # 4. what does not count as kept
        cases = {
            "older than the limit": {"v": 1, "gates": {ID_A: {"at": iso(NOW - dt.timedelta(hours=sa.GATE_PASS_MAX_AGE_H, minutes=2)), "secs": 1}}},
            "dated ahead of the clock": {"v": 1, "gates": {ID_A: {"at": iso(NOW + dt.timedelta(minutes=30)), "secs": 1}}},
            "another version of the file": {"v": 2, "gates": {ID_A: {"at": iso(NOW), "secs": 1}}},
            "no date": {"v": 1, "gates": {ID_A: {"secs": 1}}},
            "not a list of gates": {"v": 1, "gates": [ID_A]},
        }
        not_used = []
        for label, doc in cases.items():
            with open(in_f, "w", encoding="utf-8") as fh:
                json.dump(doc, fh)
            res, _s, _o, _e = run(sa._run_gate, *G_A, 600, "--skip-release-gates", in_file=in_f, keep_pass=True)
            if res is None or res.get("kept") or len(calls) != 1:
                not_used.append(label)
        with open(in_f, "w", encoding="utf-8") as fh:
            fh.write("{not json")
        res, _s, _o, _e = run(sa._run_gate, *G_A, 600, "--skip-release-gates", in_file=in_f, keep_pass=True)
        res2, _s, _o, _e = run(sa._run_gate, *G_A, 600, "--skip-release-gates", in_file=os.path.join(tmp, "missing.json"), keep_pass=True)
        check(not not_used and res is not None and not res.get("kept") and res2 is not None and not res2.get("kept"),
              "a pass that is too old, dated ahead, undated, or in a file that is missing, broken or of another shape is not used",
              ", ".join(not_used))
        check(sa.GATE_PASS_MAX_AGE_H == 6, "a kept gate pass counts for 6 hours (release_batch.py PASS_MAX_AGE_H)")

        # 5. never kept: a gate run without keep_pass (the gates on the synced bundle)
        with open(in_f, "w", encoding="utf-8") as fh:
            json.dump({"v": 1, "gates": {g: {"at": iso(NOW), "secs": 2.0} for g in (
                ID_A, ID_B, "isabi/build/verify_deployed_shell.py", "isabi/build/verify_min_shell_parity.py",
                "isabi/build/verify_bundle_minify_and_i18n.py")}}, fh)
        res, _s, _o, _e = run(sa._run_gate, *G_A, 600, "--skip-release-gates", in_file=in_f, out_file=out_f)
        check(res is not None and not res.get("kept") and len(calls) == 1 and not os.path.exists(out_f),
              "a gate run without keep_pass runs whatever the list says, and is not written")
        src = open(os.path.join(BUILD, "sync_app.py"), encoding="utf-8").read()
        post = src[src.index("t_post = time.monotonic()"):src.index('telemetry["syncTiers"]["post_sync"]')]
        check(post.count("_run_gate(") == 3 and "keep_pass" not in post and "verify_deployed_shell.py" in post
              and "verify_min_shell_parity.py" in post and "verify_bundle_minify_and_i18n.py" in post,
              "the three gates on the synced bundle are run without keep_pass: they read what this very run wrote")
        check(src.count("keep_pass=True") == 1 and src.count("keep_pass=keeps(repo, rel)") == 2,
              "keep_pass is asked for in three places only: the gates run one by one, the gates run in the pool, the speed gate")
        # ...and the same three gates' earlier runs, among RELEASE_GATES before the copy, are never kept either
        bundle = [(r, rel, "python") for r, rel in sa.POST_SYNC_ONLY_GATES]
        check(len(bundle) == 3 and all(g in real_gates for g in bundle),
              "the three gates on the bundle are also in RELEASE_GATES (they run before the copy too)")
        sa.RELEASE_GATES = [G_B, *bundle]
        with open(in_f, "w", encoding="utf-8") as fh:
            json.dump({"v": 1, "gates": {f"{r}/{rel}": {"at": iso(NOW), "secs": 2.0} for r, rel, _i in [G_B, *bundle]}}, fh)
        os.environ[sa.SYNC_JOBS_ENV] = "1"
        tel = {"syncTiers": {}, "gateSecs": {}}
        _r, stopped, _o, _e = run(sa.run_release_gates, sync_in_progress=True, telemetry=tel, in_file=in_f, out_file=out_f)
        ran_serial = sorted(c.split()[0] for c in calls)
        os.environ[sa.SYNC_JOBS_ENV] = "4"
        _r, stopped4, _o, _e = run(sa.run_release_gates, sync_in_progress=True, telemetry=tel, in_file=in_f, out_file=out_f)
        ran_pool = sorted(c.split()[0] for c in calls)
        sa.RELEASE_GATES = real_gates
        want_ran = sorted(os.path.basename(rel) for _r2, rel, _i in bundle)
        check(not stopped and not stopped4 and ran_serial == want_ran and ran_pool == want_ran and tel.get("keptGates") == [ID_B]
              and not os.path.exists(out_f),
              "run before the copy, one by one or in the pool, they run whatever is kept for them and are not written")

        # 6. set aside wins over kept
        may = sorted(gsa.MAY_SET_ASIDE)[0]
        repo_m, rel_m = may.split("/", 1)
        real_isfile = sa.os.path.isfile
        sa.os.path.isfile = lambda p: True if str(p).replace("\\", "/").endswith(rel_m) else real_isfile(p)
        try:
            gsa.add(may, why="fails on main in this check", by="test")
            with open(in_f, "w", encoding="utf-8") as fh:
                json.dump({"v": 1, "gates": {may: {"at": iso(NOW), "secs": 2.0}}}, fh)
            tel = {"syncTiers": {}, "gateSecs": {}}
            res, _s, out, _e = run(sa._run_gate, repo_m, rel_m, "node", 600, "--skip-release-gates", telemetry=tel,
                                   in_file=in_f, out_file=out_f, keep_pass=True)
        finally:
            sa.os.path.isfile = real_isfile
            gsa.remove(may)
        check(res is not None and res.get("set_aside") and not res.get("kept") and "SET ASIDE" in out and not calls
              and tel.get("setAsideGates") == [may] and not tel.get("keptGates") and not os.path.exists(out_f),
              "a gate that is set aside is reported as set aside even when a pass is kept for it, and is never written")

        # 7. the speed gate: its own name
        with open(in_f, "w", encoding="utf-8") as fh:
            json.dump({"v": 1, "gates": {ID_A: {"at": iso(NOW), "secs": 2.0}}}, fh)
        res, _s, _o, _e = run(sa._run_gate, *G_A, 600, "--skip-release-gates", in_file=in_f, out_file=out_f,
                              args=("--checks-only",), retry=False, keep_pass=True)
        key_args = sa.gate_pass_key(G_A[0], G_A[1], ("--checks-only",))
        check(res is not None and not res.get("kept") and calls == ["verify_sync_gate_passes.py --checks-only"]
              and list(written(out_f)) == [key_args] and key_args == ID_A + " --checks-only",
              "a gate run with arguments is kept under its own name: a pass of the plain script does not stand for it")
        with open(in_f, "w", encoding="utf-8") as fh:
            json.dump({"v": 1, "gates": written(out_f)}, fh)
        os.remove(out_f)
        res, _s, _o, _e = run(sa._run_gate, *G_A, 600, "--skip-release-gates", in_file=in_f, out_file=out_f,
                              args=("--checks-only",), retry=False, keep_pass=True)
        check(res is not None and res.get("kept") and not calls, "and with its own pass kept it is not run again")
        speed_call = src[src.index("def run_speed_gate"):src.index("_SEED_HEX10_RE")]
        check("tuple(speed_args) if speed_args else SPEED_GATE_ARGS" in speed_call and "args=eff_args" in speed_call and "keep_pass=True" in speed_call,
              "the speed gate's checks are kept the same way")

        # 8. the gates themselves never see the two files
        res, _s, _o, _e = run(sa._run_gate, *G_B, 600, "--skip-release-gates", in_file=in_f, out_file=out_f, keep_pass=True)
        check(len(child_envs) == 1 and sa.GATE_PASSES_IN_ENV not in child_envs[0] and sa.GATE_PASSES_OUT_ENV not in child_envs[0]
              and child_envs[0].get("ISABI_ROOT") == sa.ISABI_ROOT,
              "a gate is started without the two file names: a check that itself imports sync_app.py cannot write into them")
        os.remove(out_f)

        # 9. through the pool
        os.environ[sa.SYNC_JOBS_ENV] = "4"
        sa.RELEASE_GATES = [G_A, G_B, G_C]
        with open(in_f, "w", encoding="utf-8") as fh:
            json.dump({"v": 1, "gates": {ID_B: {"at": iso(NOW - dt.timedelta(hours=1)), "secs": 77.0}}}, fh)
        tel = {"syncTiers": {}, "gateSecs": {}}
        _r, stopped, out, _e = run(sa.run_release_gates, sync_in_progress=True, telemetry=tel, in_file=in_f, out_file=out_f)
        ran = sorted(c.split()[0] for c in calls)
        check(not stopped and ran == ["verify_gates_set_aside.py", "verify_sync_gate_passes.py"] and tel.get("keptGates") == [ID_B]
              and sorted(written(out_f)) == sorted([ID_A, ID_C]) and out.count("KEPT: release gate") == 1
              and out.count("OK: release gate") == 2,
              "run through the pool: the kept gate is left out, the other two run and both are written")
        check(all(e.get("ISABI_SYNC_IN_PROGRESS") == "1" for e in child_envs), "the gates that ran were told a sync is in progress, as always")
        os.remove(out_f)

        # 10. a second run that passes is kept; a failure for good is not
        outcomes["verify_sync_gate_passes.py"] = [1, 0]
        outcomes["verify_gates_set_aside.py"] = [1]
        tel = {"syncTiers": {}, "gateSecs": {}}
        _r, stopped, _o, err = run(sa.run_release_gates, sync_in_progress=True, telemetry=tel, out_file=out_f)
        w = written(out_f)
        check(stopped and ID_C not in w and ID_B in w and "verify_gates_set_aside.py failed" in err,
              "a gate that fails for good stops the sync and is not written; the gates that passed beside it are")
        check((ID_A in w) == (ID_A in (tel.get("flakyGates") or [])),
              "a gate that failed once is written only if its second run passed")
        outcomes.clear()
        os.remove(out_f)
        outcomes["verify_sync_gate_passes.py"] = [1, 0]
        tel = {"syncTiers": {}, "gateSecs": {}}
        res, stopped, out, _e = run(sa._run_gate, *G_A, 600, "--skip-release-gates", telemetry=tel, out_file=out_f, keep_pass=True)
        check(res is not None and res.get("flaky") and not stopped and len(calls) == 2 and list(written(out_f)) == [ID_A]
              and tel.get("flakyGates") == [ID_A],
              "by itself: a gate that fails once and passes its second run is written once, as passed")
        outcomes.clear()
        os.remove(out_f)

        # 11. the file says whether both trees were untouched at every pass (for a file left by a killed sync)
        def doc_of(path: str) -> dict:
            with open(path, encoding="utf-8") as fh:
                return json.load(fh)

        real_touched = sa._trees_touched
        seen_touched: list[bool] = []
        answers = [False, True, False]

        def fake_touched() -> bool:
            seen_touched.append(True)
            return answers.pop(0)

        sa._trees_touched = fake_touched
        try:
            sa.RELEASE_GATES = [G_A, G_B, G_C]
            os.environ[sa.SYNC_JOBS_ENV] = "1"
            marks: list[object] = []
            real_note = sa._note_gate_pass

            def noting(key: str, secs: float) -> None:
                real_note(key, secs)
                marks.append(doc_of(out_f).get("clean"))

            sa._note_gate_pass = noting
            try:
                _r, stopped, _o, _e = run(sa.run_release_gates, sync_in_progress=True, telemetry={"syncTiers": {}, "gateSecs": {}}, out_file=out_f)
            finally:
                sa._note_gate_pass = real_note
        finally:
            sa._trees_touched = real_touched
            sa.RELEASE_GATES = real_gates
        check(not stopped and marks == [True, False, False] and len(seen_touched) == 2 and len(written(out_f)) == 3,
              "the file is marked clean while both trees are untouched, and not clean from the first pass that finds one "
              "touched (it is not asked again after that)")
        os.remove(out_f)
        src_t = src[src.index("def _trees_touched"):src.index("_GATE_PASSES_CLEAN = ")]
        check('"--no-optional-locks"' in src_t and "_ORIG_SUBPROCESS_RUN(" in src_t and '"--untracked-files=all"' in src_t
              and 'startswith("app/")' in src_t and "deployed_shell.js" in src_t and "__pycache__/" in src_t,
              "the trees are read as release_batch.py reads them (unknown files count; app/, deployed_shell.js and compiled "
              "Python do not), without taking git's lock")
        check(real_touched() in (True, False), "and the real read answers on this checkout")
    finally:
        sa.subprocess.run = real_run
        sa.RELEASE_GATES = real_gates
        for k, v in saved_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        sa._reset_gate_passes()
        import shutil  # noqa: PLC0415
        shutil.rmtree(tmp, ignore_errors=True)

    print(f"\nverify_sync_gate_passes: {passed} passed, {failed} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
