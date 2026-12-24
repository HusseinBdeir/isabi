"""Offline regression gate for build/release_data_only.py desktop-suite stamp and abort semantics."""
from __future__ import annotations

import argparse
import contextlib
import hashlib
import io
import json
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
import types
from pathlib import Path

HERE = Path(__file__).resolve().parent
ISABI_ROOT = HERE.parent
sys.path.insert(0, str(HERE))

import release_data_only as rdo  # noqa: E402
import release_lock as rl  # noqa: E402


def _sha10(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()[:10]


def _git_itself() -> str:
    """`git`, or the program behind it: on Windows `git` on PATH is often cmd\\git.exe, a launcher that starts
    mingw64\\bin\\git.exe beside it (83 ms a call instead of 39 ms, 2026-12-24)."""
    found = Path(shutil.which("git") or "git")
    real = found.parent.parent / "mingw64" / "bin" / "git.exe"
    return str(real) if found.parent.name.lower() == "cmd" and real.is_file() else "git"


GIT = _git_itself()   # for the throwaway repositories only; release_data_only.py and release_lock.py say `git` themselves


def _set_aside_env() -> dict[str, str | None]:
    """Take out what would move these tests off their own ground, for run_tests to put back: a switched-off or fixed
    lock, and git's variables for a repository elsewhere (a gate started from a git hook has them, and `git init` under
    an inherited GIT_DIR turns that repository bare)."""
    return {k: os.environ.pop(k, None) for k in (
        "ISABI_RELEASE_LOCK", "ISABI_RELEASE_LOCK_NOW", "GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE",
        "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE", "GIT_PREFIX")}


def _git(repo: Path, *args: str) -> str:
    r = subprocess.run([GIT, *args], cwd=str(repo), capture_output=True, text=True, check=True)
    return r.stdout.strip()


def _init_repo(repo: Path, *, pc_hooks: bool = False) -> None:
    """A throwaway repository. A PC with THEO has a global core.hooksPath whose hooks start a shell and Python for every
    commit and push (1.1 s a commit instead of 0.2 s), and git starts `git maintenance` after every fetch and commit.
    Neither is what most of these tests are about, so the repository keeps git's own hooks folder and no maintenance.
    That is written in its own .git/config and nowhere else, never in a variable or a config another repository reads,
    so no checkout, push or guard of this PC can come under it (_test_hooks_stay_on). `pc_hooks`: left as a checkout on
    this PC is, for the release commits made as real ones are."""
    repo.mkdir(parents=True, exist_ok=True)
    subprocess.run([GIT, "init", "-q"], cwd=str(repo), check=True)
    own = "" if pc_hooks else f'\thooksPath = "{(repo / ".git" / "hooks").as_posix()}"\n[maintenance]\n\tauto = false\n'
    with open(repo / ".git" / "config", "r+", encoding="utf-8", newline="\n") as fh:   # r+: it must be there already
        fh.seek(0, os.SEEK_END)
        fh.write("[user]\n\tname = Test User\n\temail = test@isabi.invalid\n[core]\n\tautocrlf = false\n" + own)


def _hook_settings(repo: Path) -> str:
    """Every core.hooksPath git would use in `repo`, with the file or variable each comes from."""
    return subprocess.run(["git", "config", "--show-origin", "--show-scope", "--get-all", "core.hooksPath"], cwd=str(repo),
                          capture_output=True, text=True, check=False).stdout


def _test_hooks_stay_on() -> None:
    """The throwaway repositories' hook setting reaches nothing else: a checkout under a global hook that refuses every
    commit and push stays refused next to them, from this process, from one it starts, in a clone of one, after an
    error, and when git's own variables point at the checkout."""
    with tempfile.TemporaryDirectory(prefix="verify-rdo-hooks-") as td:
        base, before = Path(td), dict(os.environ)
        log = base / "hook.log"
        for name in ("pre-commit", "pre-push"):
            hook = base / "hooks" / name
            hook.parent.mkdir(exist_ok=True)
            hook.write_bytes(f'#!/bin/sh\necho {name} >> "{log.as_posix()}"\nexit 1\n'.encode("utf-8"))
            hook.chmod(0o755)
        (base / "gitconfig").write_text(f'[core]\n\thooksPath = "{(base / "hooks").as_posix()}"\n', encoding="utf-8")
        env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_CONFIG")} | {"GIT_CONFIG_GLOBAL": str(base / "gitconfig")}
        real, fixture = base / "real", base / "fixture"
        _init_repo(real, pc_hooks=True)   # stands for a checkout of this PC
        subprocess.run([GIT, "init", "-q", "--bare", str(base / "origin.git")], check=True)

        def refused(repo: Path, *args: str, exe: str = "git", nested: bool = False) -> bool:
            """Did the PC's hook refuse it? (It must also have run: any other failure is not a refusal.)"""
            argv = [exe, *args]
            if nested:   # a process this one starts, which starts git itself
                argv = [sys.executable, "-c", f"import subprocess, sys; sys.exit(subprocess.run({argv!r}, capture_output=True).returncode)"]
            log.unlink(missing_ok=True)
            rc = subprocess.run(argv, cwd=str(repo), env=env, capture_output=True).returncode
            assert (rc != 0) == log.is_file(), (args, rc, "a commit or push failed for another reason, or passed its hook")
            return rc != 0

        commit = ("commit", "-q", "--allow-empty", "-m", "x")
        push = ("push", "-q", str(base / "origin.git"), "HEAD:refs/heads/x")
        assert refused(real, *commit), "the PC's hook is on in a checkout"
        subprocess.run([GIT, "-c", "core.hooksPath=", *commit], cwd=str(real), env=env, check=True)   # (something to push)
        _init_repo(fixture)
        for exe, nested in (("git", True), (GIT, False)):
            assert not refused(fixture, *commit, exe=exe) and not refused(fixture, *push, exe=exe), "no hook of this PC in a throwaway repository"
            assert refused(real, *commit, exe=exe, nested=nested) and refused(real, *push, exe=exe, nested=nested), "a checkout beside it keeps its hooks"
        subprocess.run([GIT, "clone", "-q", str(fixture), str(base / "clone")], env=env, check=True, capture_output=True)
        assert refused(base / "clone", "-c", "user.name=T", "-c", "user.email=t@isabi.invalid", *commit), "a clone of one does not take the setting along"

        # Started with git's variable naming the checkout, as from one of its hooks: the fixture is made in its own folder.
        conf = (real / ".git" / "config").read_bytes()
        r = subprocess.run([sys.executable, "-c", "import sys, pathlib; sys.path.insert(0, sys.argv[1]); import verify_release_data_only as v; "
                            "v._set_aside_env(); v._init_repo(pathlib.Path(sys.argv[2])); raise SystemExit(7)", str(HERE), str(base / "stray")],
                           env=env | {"GIT_DIR": str(real / ".git")}, capture_output=True, text=True, stdin=subprocess.DEVNULL)
        assert r.returncode == 7 and (base / "stray" / ".git" / "config").is_file() and (real / ".git" / "config").read_bytes() == conf, r.stderr[-300:]
        assert refused(real, *commit) and "GIT_DIR" not in os.environ, "still on after a process that ended in an error"
        assert dict(os.environ) == before, "no variable of this process was changed"
    print("ok   the throwaway repositories' hook setting stays in them: a checkout keeps its commit and push hooks beside them, in nested processes, in a clone, after an error and under GIT_DIR")


def _seed_pair_repos(base: Path, *, pc_hooks: bool = False) -> tuple[Path, Path, Path]:
    site = base / "isabi"
    app = base / "isabi-app"
    out_dir = base / "out"
    _init_repo(site, pc_hooks=pc_hooks)
    _init_repo(app, pc_hooks=pc_hooks)

    core_v1 = json.dumps({"generated_at": "2026-11-18T10:00:00Z", "rows": 1}).encode("utf-8")
    recs_v1 = json.dumps({"sales_tickets": [{"id": "s1"}]}).encode("utf-8")
    ind_v1 = json.dumps({"trd": []}).encode("utf-8")
    c_h, r_h, i_h = _sha10(core_v1), _sha10(recs_v1), _sha10(ind_v1)

    manifest = {
        "generated_at": "2026-11-18T10:00:00Z",
        "core": f"./js/seed_core.json?d={c_h}",
        "records": f"./js/seed_records.json?d={r_h}",
        "apiCore": f"./api/seed/core?d={c_h}",
        "apiRecords": f"./api/seed/records?d={r_h}",
        "coreHash": c_h,
        "recordsHash": r_h,
        "industriesHash": i_h,
    }
    man_bytes = (
        "// generated\n"
        + "(typeof self!=='undefined'?self:window).__MFG_SEED_MANIFEST="
        + json.dumps(manifest, separators=(",", ":"))
        + ";\n"
    ).encode("utf-8")
    idx_bytes = (
        f'<!doctype html><html><script src="js/seed_manifest.js?v=19.6.999&amp;d={c_h}"></script></html>'
    ).encode("utf-8")

    for p, content in (
        (app / "index.html", b'<html><script src="js/seed_manifest.js?v=19.6.999"></script></html>'),
        (app / "sw.js", b'const SHELL_CACHE = "isabi-mfg-v19.6.999";\n'),
        (app / "js" / "local_dev_roster.js", b'window.__ISABI_LOCAL_DEV_USERS = [{"email":"husseinbdeir@bhfirms.com"}];\n'),
        (app / "build" / "verify_mfg.mjs", b"// stub suite\n"),
        (app / "js" / "seed_core.json", core_v1),
        (app / "js" / "seed_records.json", recs_v1),
        (app / "js" / "seed_industries.json", ind_v1),
        (app / "data" / "mfg.db", b"SQLITE-V1"),
        (app / "data" / "mfg_snapshot.json", b'{"generated_at":"2026-11-18T10:00:00Z"}'),
    ):
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(content)
    _git(app, "add", "-A")
    _git(app, "commit", "-q", "-m", "init app v1")

    for p, content in (
        (site / "app" / "sw.js", b'const SHELL_CACHE = "isabi-mfg-v19.6.999";\n'),
        (site / "app" / "index.html", idx_bytes),
        (site / "app" / "js" / "seed_manifest.js", man_bytes),
        (site / "app" / "js" / "local_dev_roster.js", b'window.__ISABI_LOCAL_DEV_USERS = [];\n'),
        (site / "app" / "css" / "app.css", b"body{}\n"),
    ):
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(content)
    _git(site, "add", "-A")
    _git(site, "commit", "-q", "-m", "init site v1")
    return site, app, out_dir


def _make_tar_bytes(entries: list[tuple[str, bytes, bytes | None]]) -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:") as tf:
        for name, data, sym_target in entries:
            ti = tarfile.TarInfo(name=name)
            if sym_target is not None:
                ti.type = tarfile.SYMTYPE
                ti.linkname = sym_target.decode("utf-8")
                tf.addfile(ti)
            else:
                ti.size = len(data)
                tf.addfile(ti, io.BytesIO(data))
    return buf.getvalue()


def _test_extract_tar_security() -> None:
    with tempfile.TemporaryDirectory(prefix="verify-tar-") as td:
        dest = Path(td) / "dest"
        dest.mkdir()
        # Dotfile and exact ./ prefix must keep leading dot
        dot_tar = _make_tar_bytes([("./.well-known/security.txt", b"contact=sec", None)])
        rdo._extract_tar_bytes(dot_tar, dest)
        assert (dest / ".well-known" / "security.txt").read_bytes() == b"contact=sec", "leading dotfile must preserve dot"
        assert not (dest / "well-known").exists()

        for bad_name, sym in (("../escape.txt", None), ("/etc/passwd", None), ("sub\\win.txt", None), ("sym_link", b"/etc/passwd")):
            bad_tar = _make_tar_bytes([(bad_name, b"x", sym)])
            blocked = False
            try:
                rdo._extract_tar_bytes(bad_tar, dest)
            except SystemExit:
                blocked = True
            assert blocked, f"_extract_tar_bytes failed to reject unsafe archive entry: {bad_name!r}"
    print("ok   _extract_tar_bytes preserves dotfiles and rejects traversal/absolute/backslash/symlink entries")


def _run_wait_lock_tests(*, check_bypass_subprocess: bool = False) -> None:
    with tempfile.TemporaryDirectory(prefix="verify-rdo-wait-") as wtd:
        wbase = Path(wtd)
        orig_w = wbase / "origin.git"
        subprocess.run(["git", "init", "-q", "--bare", "-b", "main", str(orig_w)], check=True)
        seed_w = wbase / "seed"
        own = ["-c", "core.hooksPath=.git/hooks", "-c", "maintenance.auto=false"]   # as _init_repo (the lock's own push says --no-verify)
        subprocess.run(["git", "clone", "-q", *own, str(orig_w), str(seed_w)], check=True)
        for cfg in (("user.name", "T"), ("user.email", "t@t"), ("core.autocrlf", "false")):
            subprocess.run(["git", "config", *cfg], cwd=str(seed_w), check=True)
        (seed_w / "f.txt").write_text("x\n", encoding="utf-8")
        subprocess.run(["git", "add", "f.txt"], cwd=str(seed_w), check=True)
        subprocess.run(["git", "commit", "-q", "-m", "init"], cwd=str(seed_w), check=True)
        subprocess.run(["git", "push", "-q", "origin", "HEAD:main"], cwd=str(seed_w), check=True)
        peer_w = wbase / "peer"
        topup_w = wbase / "topup"
        subprocess.run(["git", "clone", "-q", *own, str(orig_w), str(peer_w)], check=True)
        subprocess.run(["git", "clone", "-q", *own, str(orig_w), str(topup_w)], check=True)

        orig_isabi = rdo.ISABI
        orig_lock_mod = rdo.lock_mod
        orig_rl_mono, orig_rl_sleep = rl._mono, rl._sleep
        orig_rdo_mono, orig_rdo_sleep = rdo._mono, rdo._sleep
        try:
            rdo.ISABI = topup_w
            rdo.lock_mod = lambda: rl
            now_v = [0.0]

            def fake_mono() -> float:
                return now_v[0]

            def make_step():
                ticks = []

                def fake_sleep(sec: float) -> None:
                    ticks.append(sec)
                    now_v[0] += max(0.0, sec)
                    if len(ticks) == 2:
                        with contextlib.redirect_stdout(io.StringIO()):
                            rl.release(peer_w)

                return ticks, fake_sleep

            # 6a. Current release_lock (accepts wait_s & poll_s)
            with contextlib.redirect_stdout(io.StringIO()):
                rl.acquire(peer_w, holder="peer batch")
            now_v[0] = 0.0
            ticks_a, sleep_a = make_step()
            rl._mono, rl._sleep = fake_mono, sleep_a
            rdo._mono, rdo._sleep = fake_mono, sleep_a
            with contextlib.redirect_stdout(io.StringIO()):
                rc_wait = rdo.main(["wait-lock", "--wait-lock", "60", "--poll-lock", "10", "--holder", "topup-new"])
            assert rc_wait == 0 and len(ticks_a) == 2 and rl.held_by_me(rl.read_remote_lock(topup_w)[1], topup_w)
            with contextlib.redirect_stdout(io.StringIO()):
                rl.release(topup_w)

            # 6b. Legacy release_lock signature (no wait_s/poll_s parameters), incl. lost race + transient network error
            def legacy_require_release_lock(cwd=topup_w, *, purpose, bypass=False):
                if bypass:
                    return None
                sha_l, info_l = rl.read_remote_lock(cwd)
                if sha_l and rl.held_by_me(info_l, cwd):
                    return rl.renew(cwd, quiet=True, _seen=(sha_l, info_l))
                return rl.acquire(cwd, holder="legacy", purpose=purpose, quiet=True)

            legacy_calls = {"req": 0, "reads": 0}
            orig_rl_read = rl.read_remote_lock

            def legacy_read(cwd=topup_w):
                legacy_calls["reads"] += 1
                if legacy_calls["reads"] == 2:
                    raise rl.LockError("cannot read the release lock from origin (Recv failure: Connection was reset)")
                return orig_rl_read(cwd)

            def legacy_req_raced(cwd=topup_w, *, purpose, bypass=False):
                legacy_calls["req"] += 1
                if legacy_calls["req"] == 1:
                    with contextlib.redirect_stdout(io.StringIO()):
                        rl.acquire(peer_w, holder="racer batch")
                    raise SystemExit(2)
                return legacy_require_release_lock(cwd, purpose=purpose, bypass=bypass)

            legacy_mod = types.SimpleNamespace(
                read_remote_lock=legacy_read,
                held_by_me=rl.held_by_me,
                is_expired=rl.is_expired,
                TAKEOVER_GRACE_MIN=rl.TAKEOVER_GRACE_MIN,
                describe=rl.describe,
                LockError=rl.LockError,
                require_release_lock=legacy_req_raced,
            )
            rdo.lock_mod = lambda: legacy_mod
            with contextlib.redirect_stdout(io.StringIO()):
                rl.acquire(peer_w, holder="peer batch 2")
            now_v[0] = 0.0
            ticks_b = []

            def sleep_b(sec: float) -> None:
                ticks_b.append(sec)
                now_v[0] += max(0.0, sec)
                if len(ticks_b) in (2, 4):
                    with contextlib.redirect_stdout(io.StringIO()):
                        rl.release(peer_w)

            rdo._mono, rdo._sleep = fake_mono, sleep_b
            with contextlib.redirect_stdout(io.StringIO()):
                rc_leg = rdo.main(["wait-lock", "--wait-lock", "120", "--poll-lock", "10"])
            assert rc_leg == 0 and legacy_calls["req"] == 2 and len(ticks_b) == 4 and rl.held_by_me(orig_rl_read(topup_w)[1], topup_w)
            with contextlib.redirect_stdout(io.StringIO()):
                rl.release(topup_w)

            # 6c. Inherited ISABI_RELEASE_LOCK=off is scrubbed so Test 6 still exercises real locking
            if check_bypass_subprocess:
                elsewhere = wbase / "elsewhere"
                _init_repo(elsewhere)
                conf = (elsewhere / ".git" / "config").read_bytes()
                sub_env = dict(os.environ, ISABI_RELEASE_LOCK="off", GIT_DIR=str(elsewhere / ".git"))
                sub_rc = subprocess.run(
                    [sys.executable, str(HERE / "verify_release_data_only.py"), "--wait-only-selftest"],
                    cwd=str(HERE),
                    env=sub_env,
                    check=False,
                )
                assert sub_rc.returncode == 0
                assert (elsewhere / ".git" / "config").read_bytes() == conf and not _git(elsewhere, "for-each-ref"), "a repository named by GIT_DIR is not touched"
                print("ok   release_data_only wait-lock handles new/legacy signatures, lost races, net hiccups, and env scrub")
        finally:
            rdo.lock_mod = orig_lock_mod
            rl._mono, rl._sleep = orig_rl_mono, orig_rl_sleep
            rdo._mono, rdo._sleep = orig_rdo_mono, orig_rdo_sleep
            rdo.ISABI = orig_isabi


def _pack_ind(tables: dict, *, cutoff: str = "2026-11-06", legacy: dict | None = None, gen: str = "2026-12-01T00:00:00Z",
              reverse_pool: bool = False) -> bytes:
    """A js/seed_industries.json in the shape isabi-app's topup_other_industries.pack_and_save writes."""
    strings = sorted({v for rows in tables.values() for r in rows for v in r.values() if isinstance(v, str)}
                     | set((legacy or {}).values()), reverse=reverse_pool)
    idx = {s: i for i, s in enumerate(strings)}
    packed = {}
    for name, rows in sorted(tables.items()):
        cols: list[str] = []
        for r in rows:
            cols += [c for c in r if c not in cols]
        sc = [1 if all(isinstance(r.get(c), str) for r in rows if r.get(c) is not None) else 0 for c in cols]
        packed[name] = {"c": cols, "sc": sc, "r": [
            [None if r.get(c) is None else (idx[r[c]] if sc[i] else r[c]) for i, c in enumerate(cols)] for r in rows
        ]}
    doc = {"generated_at": gen, "cutoff_date": cutoff, "_s": strings, "tables": packed}
    if legacy is not None:
        doc["legacy_id_map"] = {k: idx[v] for k, v in legacy.items()}
    return json.dumps(doc, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


_LANE_TABLES_V1 = {
    "hospitality.venueRows": [{"id": "HSP-1", "company": "Blanca", "amount": 10.0}, {"id": "HSP-2", "company": "La Una", "amount": 5.0}],
    "trading.salesRows": [{"id": "SH-1", "company": "Shacman", "amount": 7.0}],
    "holding.sisterExternalLegs": [{"id": "HLD-1", "company": "Bdeir Holding", "amount": 1.0},
                                   {"id": "HLD-2", "company": "Palms", "counterparty": "WTC", "amount": 2.0}],
    "spine.expenses": [{"id": "dv-trd-exp-0001", "company": "Shacman", "amount": 3.0},
                       {"id": "dv-ins-exp-001", "company": "Insurance Company", "amount": 4.0}],
}


def _lane_tables(**changes) -> dict:
    out = {k: [dict(r) for r in v] for k, v in _LANE_TABLES_V1.items()}
    for key, fn in changes.items():
        fn(out)
    return out


def _test_lane_footprints() -> None:
    env = lambda v: {rdo.DATA_LANES_ENV: v}  # noqa: E731
    sib = frozenset(rdo.SIBLING_LANES)
    assert rdo.data_lanes_setting({}) == sib and rdo.data_lanes_setting(env("siblings")) == sib
    assert rdo.data_lanes_setting(env("off")) == frozenset() and rdo.data_lanes_setting(env("0")) == frozenset()
    assert rdo.data_lanes_setting(env("on")) == frozenset(rdo.DATA_LANES)
    assert rdo.data_lanes_setting(env(" HSP, trd ")) == frozenset({"hsp", "trd"})
    assert rdo.data_lanes_setting(env("siblings mfg")) == frozenset(rdo.DATA_LANES)
    assert rdo.data_lanes_setting(env("hsp,resorts")) == frozenset(), "one unknown word must switch the lanes off"
    assert rdo.lane_industries("hsp") == ["hsp", "hld"] and rdo.lane_industries("mfg") == ["mfg"]
    assert rdo.lane_industries("hld") == ["hld"] and rdo.lane_industries("ins") == ["hld", "ins"]
    print("ok   ISABI_DATA_LANES: unset = the five sibling lanes, off, on, a list; one unknown word = off")

    v1 = _pack_ind(_LANE_TABLES_V1, legacy={"OLD-SH-1": "SH-1"})
    cmap = {"blanca": "hsp", "la una": "hsp", "palms": "hsp", "shacman": "trd", "korri auto": "trd",
            "insurance company": "ins", "bdeir holding": "hld", "wtc": "mfg", "4235 company s.a.l": "re"}
    assert rdo._company_lane("4235 Company S.A.L.", cmap) == "re" and rdo._company_lane(" La  Una ", cmap) == "hsp"
    assert rdo._company_lane("Someone Else", cmap) == "" and rdo._company_lane("Korri Auto", {"korri_auto": "trd"}) == "trd"
    real_map = rdo._company_lane_map()
    if real_map:  # HEAD readable here: every company of the gate filter's own table, and nothing else
        import re as _re
        gs = (HERE / "_gate_scope.mjs").read_text(encoding="utf-8")
        block = gs.split("COMPANY_TO_INDUSTRY = Object.freeze({", 1)[1].split("});", 1)[0]
        assert len(real_map) == len(_re.findall(r":\s*'[a-z]+'", block)) >= 20, (len(real_map), block[:200])
        assert real_map["wtc"] == "mfg" and real_map["la una"] == "hsp" and real_map["4235 company s.a.l"] == "re"

    def fp(before: bytes, after: bytes) -> dict:
        return rdo.industries_seed_footprint(before, after, cmap)

    def case(tables: dict, **kw) -> dict:
        kw.setdefault("legacy", {"OLD-SH-1": "SH-1"})
        return fp(v1, _pack_ind(tables, **kw))

    def bump(table: str, i: int = 0):
        return lambda t: t[table][i].update(amount=99.0)

    one = case(_lane_tables(a=bump("hospitality.venueRows")))
    assert one["industries"] == ["hsp"] and one["companies"] == ["Blanca"], one
    assert one["tables"] == {"hospitality.venueRows": {"added": 0, "removed": 0, "changed": 1}}, one
    two = case(_lane_tables(a=bump("hospitality.venueRows"), b=bump("trading.salesRows")))
    assert two["industries"] == ["hsp", "trd"], two
    added = case(_lane_tables(a=lambda t: t["hospitality.venueRows"].append({"id": "HSP-3", "company": "Palms", "amount": 1.0})))
    assert added["industries"] == ["hsp"] and added["tables"]["hospitality.venueRows"]["added"] == 1, added
    spine = case(_lane_tables(a=bump("spine.expenses", 0)))
    assert spine["industries"] == ["trd"] and spine["companies"] == ["Shacman"], spine
    spine2 = case(_lane_tables(a=bump("spine.expenses", 0), b=bump("spine.expenses", 1)))
    assert spine2["industries"] == ["trd", "ins"], spine2
    reorder = case(_lane_tables(a=lambda t: t["hospitality.venueRows"].reverse()))
    assert reorder["industries"] == ["hsp"] and reorder["tables"]["hospitality.venueRows"].get("reordered") == 2, reorder
    no_co = case(_lane_tables(a=lambda t: t["hospitality.venueRows"][0].update(amount=2.0, company=None)))
    assert no_co["industries"] == ["hsp"] and no_co["companies"] == "all", no_co
    # A row is also its company's and its sister counterparty's: Holding's sister legs are a resort's rows against WTC
    # (the 1,040 real ones all are), and a spine row moved to another industry's company is that industry's too.
    leg_row = case(_lane_tables(a=bump("holding.sisterExternalLegs", 1)))
    assert leg_row["industries"] == ["mfg", "hsp", "hld"] and leg_row["companies"] == ["Palms"], leg_row
    moved = case(_lane_tables(a=lambda t: t["spine.expenses"][0].update(company="Palms")))
    assert moved["industries"] == ["hsp", "trd"], moved
    own = case(_lane_tables(a=bump("holding.sisterExternalLegs", 0)))
    assert own["industries"] == ["hld"], own
    person = case(_lane_tables(a=lambda t: t["spine.expenses"][0].update(counterparty="An Outside Party", amount=8.0)))
    assert person["industries"] == ["trd"], "an outside counterparty adds no industry"
    typed = case(_lane_tables(a=lambda t: t["trading.salesRows"][0].update(amount=7)))
    assert typed["industries"] == ["trd"], "7 instead of 7.0 is a change (plain equality would miss it)"
    flagged = json.loads(v1)
    flagged["tables"]["trading.salesRows"]["p"] = 1
    assert fp(v1, json.dumps(flagged).encode("utf-8"))["industries"] == "all", "a table flag this reader does not know"
    assert rdo.industries_seed_footprint(v1, _pack_ind(_lane_tables(a=bump("hospitality.venueRows")), legacy={"OLD-SH-1": "SH-1"}), {})["industries"] == "all", \
        "with no company table every company is unknown: nothing is carried"
    for label, tables, kw in (
        ("a company the gate filter does not know", _lane_tables(a=lambda t: t["hospitality.venueRows"][0].update(company="Cedars", amount=3.0)), {}),
        ("a spine row no industry owns", _lane_tables(a=lambda t: t["spine.expenses"].append({"id": "x-1", "company": "Blanca"})), {}),
        ("a table no industry owns", _lane_tables(a=lambda t: t.update({"shared.rates": [{"id": "r1"}]})), {}),
        ("the cutoff date", _lane_tables(), {"cutoff": "2026-12-01"}),
        ("a row without an id", _lane_tables(a=lambda t: t["hospitality.venueRows"].append({"company": "Blanca", "amount": 1.0})), {}),
        ("two rows under one id", _lane_tables(a=lambda t: t["hospitality.venueRows"].append({"id": "HSP-1", "company": "Blanca", "amount": 2.0})), {}),
        ("a legacy id whose row is gone", _lane_tables(), {"legacy": {"OLD-SH-1": "SH-1", "OLD-X": "Blanca"}}),
        ("the legacy map retired", _lane_tables(), {"legacy": None}),
    ):
        got = fp(v1, _pack_ind(tables, **({"legacy": {"OLD-SH-1": "SH-1"}} | kw)))
        assert got["industries"] == "all" and got["why"], (label, got)
    leg = case(_lane_tables(), legacy={"OLD-SH-1": "SH-1", "OLD-HSP-1": "HSP-1"})
    assert leg["industries"] == ["hsp"] and leg["tables"] == {"legacy_id_map": {"changed": 1}}, leg
    for same in (_pack_ind(_LANE_TABLES_V1, legacy={"OLD-SH-1": "SH-1"}, gen="2026-12-09T00:00:00Z"),
                 _pack_ind(_LANE_TABLES_V1, legacy={"OLD-SH-1": "SH-1"}, reverse_pool=True)):
        assert same != v1
        got = fp(v1, same)
        assert got["industries"] == [] and got["why"], got
    assert fp(v1, b"not json")["industries"] == "all" and fp(b"{}", v1)["industries"] == "all"
    print("ok   industries seed footprint: a row is its table's (or spine id's), its company's and its sister counterparty's; anything unowned, unknown, shared or unreadable = all")

    import gate_manifest as GM  # noqa: E402
    import release_batch as rb  # noqa: E402
    assert tuple(rdo.DATA_LANES) == tuple(GM.ALL_INDUSTRIES), "the lanes are the gate filter's industries, in its order"
    assert (rdo.POST_SWEEP_MAX_RELEASES, rdo.POST_SWEEP_MAX_AGE_S) == (rb.POST_SWEEP_MAX_RELEASES, rb.POST_SWEEP_MAX_AGE_S)
    assert (rdo.POST_SWEEP_MAX_RELEASES_ENV, rdo.POST_SWEEP_MAX_AGE_ENV, rdo.BATCH_LOG_ENV) == (
        rb.POST_SWEEP_MAX_RELEASES_ENV, rb.POST_SWEEP_MAX_AGE_ENV, rb.BATCH_LOG_ENV)
    assert rdo.LANE_LABELS == rb._DATA_LANE_LABELS
    now = rl._now()

    def ent(i: int, state: str = "pending", *, age_s: int = 60, sha: str = "", **extra) -> dict:
        at = rl._iso(now - __import__("datetime").timedelta(seconds=age_s))
        return {"id": f"e{i}", "state": "shipped", "shippedAt": at,
                "postDeploySweep": {"state": state, "siteSha": sha or f"{i:040x}", "appSha": f"{i + 100:040x}", "queuedAt": at,
                                    **({"failedGate": "isabi-app/build/verify_x.mjs"} if state == "failed" else {})}, **extra}

    orig_lock_mod = rdo.lock_mod
    rdo.lock_mod = lambda: rl
    try:
        lines = {
            "empty": [], "three": [ent(1), ent(2), ent(3)], "cap": [ent(1), ent(2), ent(3), ent(4, "running")],
            "same release twice": [ent(1), ent(2), ent(3), dict(ent(4, sha=f"{3:040x}"), postDeploySweep=ent(3)["postDeploySweep"])],
            "failed": [ent(1, "failed"), ent(2)], "old": [ent(1, age_s=rb.POST_SWEEP_MAX_AGE_S + 5)],
            "swept": [ent(1, "ok"), ent(2, "ok")], "stopwatch": [ent(1, stopwatchClaim=True), ent(2, "failed", stopwatchClaim=True)],
            "not shipped": [dict(ent(1), state="waiting"), {"id": "w", "state": "waiting"}, {"id": "s", "state": "shipped"}],
        }
        for label, line in lines.items():
            mine, theirs = rdo.sweep_debt(line, now=now), rb._sweep_debt_status(line, now=now)
            for k in ("frozen", "unsweptReleases", "oldestAgeS", "forceFull"):
                assert mine[k] == theirs[k], (label, k, mine, theirs)
            assert bool(mine["reason"]) == bool(theirs["reason"]) == mine["forceFull"], (label, mine, theirs)
        assert rdo.sweep_debt(lines["cap"], now=now)["forceFull"] and not rdo.sweep_debt(lines["three"], now=now)["forceFull"]
        assert rdo.sweep_debt(lines["same release twice"], now=now)["unsweptReleases"] == 3
        os.environ[rdo.POST_SWEEP_MAX_RELEASES_ENV] = "2"
        try:
            assert rdo.sweep_debt(lines["three"], now=now)["forceFull"] and rb._sweep_debt_status(lines["three"], now=now)["forceFull"]
        finally:
            os.environ.pop(rdo.POST_SWEEP_MAX_RELEASES_ENV, None)
    finally:
        rdo.lock_mod = orig_lock_mod
    print("ok   sweep debt: the data lanes count it as the release line does (cap, age, a failed sweep, one release = one)")

    # The real lists at HEAD: every lane runs every seed gate the manifest does not give away, and only listed gates.
    import sync_app as sa  # noqa: E402
    known = {(g[0], g[1]) for g in (*sa.RELEASE_GATES, *sa.SEED_RELEASE_GATES)}
    man = GM.load_gate_manifest()
    for lane in rdo.DATA_LANES:
        gates = rdo.lane_gates(lane)
        if not gates:
            continue  # a HEAD that cannot be read here (the gate runs in a tree without git): nothing to compare
        assert {(g[0], g[1]) for g in gates} <= known, (lane, gates)
        walk = set(rdo.lane_industries(lane))
        for g in sa.SEED_RELEASE_GATES:
            cov = GM.gate_manifest_entry(GM.normalize_gate_key(g[0], g[1]), man).get("covers", "all")
            assert ((g[0], g[1], g[2]) in gates) == (cov == "all" or bool(walk & set(cov))), (lane, g, cov)
        extra = [g for g in gates if (g[0], g[1], g[2]) not in set(sa.SEED_RELEASE_GATES)]
        assert all(walk & set(GM.gate_manifest_entry(GM.normalize_gate_key(g[0], g[1]), man)["covers"]) for g in extra), (lane, extra)
        assert lane != "mfg" or not extra, "the Manufacturing lane keeps its seed gates and adds none"
        named = [g for g in sa.RELEASE_GATES
                 if isinstance(GM.gate_manifest_entry(GM.normalize_gate_key(g[0], g[1]), man).get("covers"), list)
                 and walk & set(GM.gate_manifest_entry(GM.normalize_gate_key(g[0], g[1]), man)["covers"])]
        assert lane == "mfg" or all((g[0], g[1], g[2]) in gates for g in named), (lane, "a gate named for a walked industry is missing")
    print("ok   lane gates at HEAD: the seed gates that cover the lane, plus every release gate the manifest names for an industry it walks")


def _write_manifest(path: Path, man: dict) -> None:
    path.write_text(
        "// generated\n(typeof self!=='undefined'?self:window).__MFG_SEED_MANIFEST=" + json.dumps(man, separators=(",", ":")) + ";\n",
        encoding="utf-8")


def _run_data_lane_tests(base: Path) -> None:
    """Release Lanes Phase 7: a sibling top-up rides its own lane; lanes off = the release as before."""
    import re as _re

    import release_batch as rb  # noqa: E402

    site, app, out_dir = _seed_pair_repos(base / "lanes")
    out_dir.mkdir(parents=True, exist_ok=True)
    leg = {"OLD-SH-1": "SH-1"}
    ind_v1 = _pack_ind(_LANE_TABLES_V1, legacy=leg)
    i1 = _sha10(ind_v1)
    man = rdo.parse_manifest((site / "app" / "js" / "seed_manifest.js").read_text(encoding="utf-8"))
    man.update(industriesHash=i1, industries=f"./js/seed_industries.json?d={i1}", apiIndustries=f"./api/seed/industries?d={i1}",
               industries_generated_at="2026-11-01T00:00:00Z")

    def app_topup(msg: str, *, ind: bytes | None = None, core: bytes | None = None, db: bytes | None = None,
                  manifest: bool = True, commit: bool = True) -> str:
        """What a top-up leaves in isabi-app: the seed files and its own manifest naming them, committed."""
        for rel, data in (("js/seed_industries.json", ind), ("js/seed_core.json", core), ("data/mfg.db", db)):
            if data is not None:
                (app / rel).write_bytes(data)
        if manifest:
            h = {k: _sha10((app / "js" / f"seed_{k}.json").read_bytes()) for k in ("core", "records", "industries")}
            _write_manifest(app / "js" / "seed_manifest.js", {
                "generated_at": "2026-11-18T10:00:00Z", "core": f"./js/seed_core.json?d={h['core']}",
                "records": f"./js/seed_records.json?d={h['records']}", "industries": f"./js/seed_industries.json?d={h['industries']}",
                "apiCore": f"./api/seed/core?d={h['core']}", "apiRecords": f"./api/seed/records?d={h['records']}",
                "apiIndustries": f"./api/seed/industries?d={h['industries']}",
                "coreHash": h["core"], "recordsHash": h["records"], "industriesHash": h["industries"]})
        if commit:
            _git(app, "add", "-A")
            _git(app, "commit", "-q", "-m", msg)
        return _git(app, "rev-parse", "HEAD")

    (app / "css").mkdir(exist_ok=True)
    (app / "css" / "app.css").write_bytes(b"body{}\n")
    for name, body in (("g_all.py", "all"), ("g_mfg.py", "mfg"), ("g_hsp.py", "hsp"), ("g_trd.py", "trd"),
                       ("g_hld.py", "hld"), ("g_wide.py", "wide")):
        (app / "build" / name).write_text(
            "import os\n"
            f"open(os.environ['TEST_LANE_LOG'], 'a', encoding='utf-8').write('{body}:' + os.environ.get('ISABI_GATE_INDUSTRIES', '-') + '\\n')\n"
            "print('PASS')\n", encoding="utf-8")
    app_topup("packed industries seed, manifest, lane gate stubs", ind=ind_v1)
    app_origin = base / "app-origin.git"
    subprocess.run(["git", "init", "-q", "--bare", str(app_origin)], check=True)
    _git(app, "remote", "add", "origin", str(app_origin))

    def app_push() -> None:   # the top-up commit reaches isabi-app's main (what the flow does after pages)
        _git(app, "push", "-q", "origin", "HEAD:refs/heads/main")
        _git(app, "fetch", "-q", "origin")

    app_push()
    _write_manifest(site / "app" / "js" / "seed_manifest.js", man)
    (site / "build").mkdir(exist_ok=True)
    (site / "build" / "_gate_scope.mjs").write_bytes((HERE / "_gate_scope.mjs").read_bytes())
    (site / "build" / "sync_app.py").write_text(
        "RELEASE_GATES = (\n"
        "    ('isabi-app', 'build/g_all.py', 'python'), ('isabi-app', 'build/g_mfg.py', 'python'),\n"
        "    ('isabi-app', 'build/g_hsp.py', 'python'), ('isabi-app', 'build/g_trd.py', 'python'),\n"
        "    ('isabi-app', 'build/g_hld.py', 'python'), ('isabi-app', 'build/g_wide.py', 'python'),\n)\n"
        "SEED_RELEASE_GATES = (('isabi-app', 'build/g_all.py', 'python'), ('isabi-app', 'build/g_mfg.py', 'python'))\n",
        encoding="utf-8")
    (site / "build" / "gate_manifest.json").write_text(json.dumps({"schemaVersion": 1, "gates": {
        "isabi-app/build/g_mfg.py": {"covers": ["mfg"]}, "isabi-app/build/g_hsp.py": {"covers": ["hsp"]},
        "isabi-app/build/g_trd.py": {"covers": ["mfg", "trd"]}, "isabi-app/build/g_hld.py": {"covers": ["mfg", "hld"]},
        "isabi-app/build/g_wide.py": {"covers": "all"},
    }}), encoding="utf-8")
    (site / "build" / "stage_pages_bundle.py").write_text(
        "import pathlib\n"
        "ISABI_ROOT = pathlib.Path(__file__).resolve().parent.parent\n"
        "def stage_pages_bundle(dest):\n"
        "    n = 0\n"
        "    for rel in ('index.html', '_headers', '_routes.json', 'app/index.html', 'app/sw.js', 'app/js/app.js', 'app/js/seed_manifest.js'):\n"
        "        p = pathlib.Path(dest) / rel\n"
        "        p.parent.mkdir(parents=True, exist_ok=True)\n"
        "        src = ISABI_ROOT / rel\n"
        "        p.write_bytes(src.read_bytes() if src.is_file() else b'x')\n"
        "        n += 1\n"
        "    return n\n", encoding="utf-8")
    _git(site, "add", "-A")
    _git(site, "commit", "-q", "-m", "manifest names the packed industries seed; gate lists")

    names = ("ISABI", "ISABI_APP", "WORKTREES", "mods", "_run_node_suite", "git", "read_release_line", "lock_mod", "live_manifest",
             "live_updated_at", "subprocess")
    saved = {k: getattr(rdo, k) for k in names}
    saved_env = {k: os.environ.pop(k, None) for k in (rdo.DATA_LANES_ENV, "ISABI_GATE_INDUSTRIES", "ISABI_GATE_VIEWS", rdo.BATCH_LOG_ENV)}
    lane_log = base / "lane_gates.log"
    os.environ["TEST_LANE_LOG"] = str(lane_log)
    os.environ[rdo.BATCH_LOG_ENV] = str(base / "lane-batches.log")
    suite_env: list[str] = []
    events: list[str] = []       # what reached the release line and the live side, in order
    room: dict[str, dict] = {}   # the release line
    line_now: list = ["room"]    # "room", a list of entries, or None (unreadable)
    live: list = [dict(man)]     # what the live site serves; None = unreadable
    try:
        rdo.ISABI, rdo.ISABI_APP, rdo.WORKTREES = site, app, base / "_wt"
        real_isabi = saved["ISABI"]
        rdo.git = lambda args, cwd=site, text=True, input_bytes=None, check=True: subprocess.run(
            [GIT, *args], cwd=str(site if cwd == real_isabi else cwd), capture_output=True,
            text=text if input_bytes is None else False, input=input_bytes, check=check)
        rdo.read_release_line = lambda: (list(room.values()) if line_now[0] == "room" else line_now[0])
        rdo.live_updated_at = lambda: "u1"

        def live_manifest() -> dict:
            if live[0] is None:
                raise OSError("offline")
            return dict(live[0])

        rdo.live_manifest = live_manifest

        versions: dict[str, str] = {}
        room_lock: list = [None]
        allow_forget: list = [False]
        cas_fail_next: list = [False]

        def cf(method, sub, payload=None, **_kw):
            if method == "GET":
                return {"lock": room_lock[0], "entries": [{"id": k, "version": versions.get(k, "v1"), "entry": v} for k, v in room.items()]}
            eid = payload["entryId"]
            if payload["entry"] is None:
                assert allow_forget[0], "automated data-lane stages never delete an entry from the line"
                if cas_fail_next[0]:
                    cas_fail_next[0] = False
                    return {"ok": True, "swapped": False, "currentVersion": versions.get(eid, ""), "currentEntry": room.get(eid)}
                if eid not in room or versions.get(eid, "v1") != payload["expectedVersion"]:
                    return {"ok": True, "swapped": False, "currentVersion": versions.get(eid, ""), "currentEntry": room.get(eid)}
                room.pop(eid, None)
                versions.pop(eid, None)
                events.append("debt-forgotten")
                return {"ok": True, "swapped": True, "version": "", "entry": None}
            if payload["expectedVersion"] == "":
                if eid in room:
                    return {"ok": True, "swapped": False, "currentVersion": versions.get(eid, "v1"), "currentEntry": room[eid]}
                room[eid], versions[eid] = payload["entry"], "v1"
                events.append("debt")
                return {"ok": True, "swapped": True, "version": "v1", "entry": payload["entry"]}
            if eid not in room or versions.get(eid, "v1") != payload["expectedVersion"]:
                return {"ok": True, "swapped": False, "currentVersion": versions.get(eid, ""), "currentEntry": room.get(eid)}
            room[eid], versions[eid] = payload["entry"], versions.get(eid, "v1") + "+"
            events.append("debt-moved")
            return {"ok": True, "swapped": True, "version": versions[eid], "entry": payload["entry"]}

        fake_lock = types.SimpleNamespace(
            _release_backend=lambda _c: "cloudflare", _cf_request=cf, _iso=rl._iso, _now=rl._now, _parse_iso=rl._parse_iso,
            is_expired=rl.is_expired, describe=rl.describe,
            claim_deploy_or_exit=lambda *_a, **_k: events.append("claim-deploy"))
        rdo.lock_mod = lambda: fake_lock
        deploy_rc = [0]
        after_deploy: list = [None]

        def fake_run(argv, **_kw):
            events.append("deploy")
            if after_deploy[0] is not None:
                after_deploy[0]()
            return subprocess.CompletedProcess(argv, deploy_rc[0], stdout="deployed" if deploy_rc[0] == 0 else "", stderr="")

        sha_of = lambda p: hashlib.sha256(Path(p).read_bytes()).hexdigest()  # noqa: E731
        (out_dir / "pending.json").write_text("{}", encoding="utf-8")
        (out_dir / "schema.sql").write_text("-- schema\n", encoding="utf-8")
        fake_e = types.SimpleNamespace(
            OUT_DIR=out_dir, file_sha256=sha_of, DB_PATH=app / "data" / "mfg.db", SNAPSHOT_JSON=app / "data" / "mfg_snapshot.json",
            PENDING_MANIFEST_JSON=out_dir / "pending.json", SCHEMA_SQL=out_dir / "schema.sql", promote_pending_manifest=lambda: False)
        edge_meta: dict = {}
        fake_d = types.SimpleNamespace(
            build_env=lambda: {}, ensure_logged_in=lambda _e: (True, "acct"), load_edge_meta=lambda: dict(edge_meta),
            save_edge_meta=lambda m: (edge_meta.clear(), edge_meta.update(m)),
            run_wrangler=lambda args, _env, check=True: (events.append("write:" + " ".join(args[:2])), subprocess.CompletedProcess(args, 0, "ok", ""))[1],
            _upload_one_batch=lambda *_a: events.append("write:batch"),
            check_checkout_not_behind_origin=lambda *_a, **_k: None, wrangler_bin=lambda _e: "wrangler",
            wrangler_retry_delays=lambda: [], wrangler_failure_is_transient=lambda _r: False, wrangler_failure_reason=lambda _r: "")
        rdo.mods = lambda: (fake_e, fake_d)

        def export_stamp() -> None:   # what the export stage leaves for upload (no D1 batch: only the schema is applied)
            (out_dir / "dataonly_export_stamp.json").write_text(json.dumps({
                "db_sha256": sha_of(fake_e.DB_PATH), "snapshot_sha256": sha_of(fake_e.SNAPSHOT_JSON),
                "industries_sha256": sha_of(app / "js" / "seed_industries.json"), "pending_sha256": sha_of(fake_e.PENDING_MANIFEST_JSON),
                "batches": {}, "live_updated_at": "u1", "head": rdo.head_sha()}), encoding="utf-8")

        def suite(cwd: Path) -> int:
            suite_env.append(os.environ.get("ISABI_GATE_INDUSTRIES", "-"))
            return 0

        rdo._run_node_suite = suite

        def quiet():
            return contextlib.redirect_stdout(io.StringIO())

        def gate_log() -> list[str]:
            return lane_log.read_text(encoding="utf-8").splitlines() if lane_log.is_file() else []

        def stopped(fn, *a, **kw) -> str:
            try:
                with quiet():
                    fn(*a, **kw)
            except SystemExit as exc:
                return str(exc) or "exit"
            return ""

        def allowed(stage: str = "upload"):
            with quiet():
                got = rdo.require_narrow_release_allowed(stage)
            return got

        assert [g[1] for g in rdo.lane_gates("hsp")] == ["build/g_all.py", "build/g_hsp.py", "build/g_hld.py"], "a lane runs the gates named for every industry it walks"
        assert [g[1] for g in rdo.lane_gates("mfg")] == ["build/g_all.py", "build/g_mfg.py"]
        assert [g[1] for g in rdo.lane_gates("trd")] == ["build/g_all.py", "build/g_trd.py", "build/g_hld.py"]
        assert [g[1] for g in rdo.lane_gates("hld")] == ["build/g_all.py", "build/g_hld.py"]

        # 1. Nothing changed, then a Hospitality-only change: committed in isabi-app (seed AND manifest), its lane, its walk, its gates, its own stamp.
        assert rdo.plan_data_release()["lane"] == "" and not rdo.plan_data_release()["note"] and rdo.release_sweep_claim() is None
        head0, app0 = rdo.head_sha(), _git(app, "rev-parse", "HEAD")
        ind_v2 = _pack_ind(_lane_tables(a=lambda t: t["hospitality.venueRows"][0].update(amount=42.0)), legacy=leg)
        i2 = _sha10(ind_v2)
        app_topup("", ind=ind_v2, commit=False)
        plan = rdo.plan_data_release()
        assert (plan["lane"], plan["narrow"], plan["carry"], plan["walk"], plan["companies"]) == ("hsp", True, True, ["hsp", "hld"], ["Blanca"]), plan
        msg = stopped(rdo.stage_commit, "hsp topup")
        assert "could not test it at isabi-app's HEAD" in msg and "uncommitted in isabi-app" in msg and rdo.head_sha() == head0 and not suite_env, msg
        _git(app, "add", "js/seed_industries.json")
        _git(app, "commit", "-q", "-m", "the seed, without the top-up's manifest")
        msg = stopped(rdo.stage_commit, "hsp topup")
        assert "own js/seed_manifest.js names industriesHash" in msg and rdo.head_sha() == head0 and not suite_env, msg
        _git(app, "reset", "-q", "--soft", app0)
        app_hsp = app_topup("hospitality top-up", ind=ind_v2)
        with quiet():
            rdo.stage_commit("hsp topup")
        assert suite_env == ["hsp,hld"] and gate_log() == ["all:hsp,hld", "hsp:hsp,hld", "hld:hsp,hld"], (suite_env, gate_log())
        assert "ISABI_GATE_INDUSTRIES" not in os.environ, "the lane's filter must not outlive its run"
        head1 = rdo.head_sha()
        hm1 = rdo.head_manifest()
        c1 = hm1["coreHash"]
        assert head1 != head0 and hm1["industriesHash"] == i2 and hm1["apiIndustries"].endswith(f"?d={i2}") and hm1["industries"].endswith(f"?d={i2}")
        assert hm1["industries_generated_at"] == "2026-12-01T00:00:00Z" and hm1["coreHash"] == man["coreHash"]
        idx1 = rdo.head_blob("app/index.html").decode("utf-8")
        assert idx1.count("seed_manifest.js") == 1 and f"seed_manifest.js?v=19.6.999&amp;d={c1}&amp;i={i2}\"" in idx1, idx1
        assert "Data-Lane: hsp narrowed" in _git(site, "log", "-1", "--format=%B")
        assert (out_dir.parent / "dataonly_lane_stamp_hsp.json").is_file() and not (out_dir / "dataonly_suite_stamp.json").exists()
        assert not list(out_dir.glob("dataonly_lane_stamp_*")), "the export stage empties the batch folder: a lane's pass is kept beside it"
        hsp_claim = {"lane": "hsp", "mode": "narrowed", "industries": ["hsp"], "carried": True}
        assert rdo.release_sweep_claim() == hsp_claim and not room and not events
        print("ok   a Hospitality-only top-up rides its lane: seed and manifest committed in isabi-app first, walks hsp + hld, runs their gates, commits the industries hash and &i=, says narrowed")

        # 1b. The claim is measured against the live site: it survives a lost trailer and a push; offline every release commit in reach counts.
        _git(site, "commit", "-q", "--amend", "-m", "x")
        assert rdo.release_sweep_claim() == {"lane": "", "mode": "narrowed", "industries": [], "carried": True}, "a new industries seed owes the sweep whatever the message says"
        msg = stopped(rdo.require_narrow_release_allowed, "upload")
        assert "no Data-Lane line" in msg and "reset to origin/main and run commit again" in msg and not room, msg
        _git(site, "reset", "-q", "--hard", head1)
        origin = base / "site-origin.git"
        subprocess.run(["git", "init", "-q", "--bare", str(origin)], check=True)
        _git(site, "remote", "add", "origin", str(origin))
        _git(site, "push", "-q", "origin", f"{head0}:refs/heads/main")
        _git(site, "fetch", "-q", "origin")
        live[0] = None
        assert rdo.release_sweep_claim() == hsp_claim, "offline: the unpushed release commit carries the claim"
        _git(site, "push", "-q", "origin", f"{head1}:refs/heads/main")
        _git(site, "fetch", "-q", "origin")
        assert rdo.release_sweep_claim() == dict(hsp_claim, carried=False), "offline and already pushed: its release commit still carries the claim"
        (site / "build" / "later.txt").write_text("x\n", encoding="utf-8")
        man_later = dict(hm1, generated_at="2026-12-02T00:00:00Z")
        _write_manifest(site / "app" / "js" / "seed_manifest.js", man_later)
        _git(site, "add", "-A")
        _git(site, "commit", "-q", "-m", "a later release commit on top (no lane line)")
        assert rdo.release_sweep_claim() == dict(hsp_claim, carried=False), "offline: a narrowed commit under a later one still counts"
        live[0] = dict(man)
        assert rdo.release_sweep_claim() == hsp_claim, "pushed before it was deployed, with a commit on top: still owed (the site serves the old seeds)"
        later_sha = rdo.head_sha()
        _git(site, "reset", "-q", "--hard", head1)
        assert rdo.release_sweep_claim() == hsp_claim
        _git(site, "push", "-q", "origin", f"{later_sha}:refs/heads/main")      # main moved on, and this commit lost its line
        _git(site, "commit", "-q", "--amend", "-m", "x")
        msg = stopped(rdo.require_narrow_release_allowed, "upload")
        assert "HEAD is behind origin/main" in msg and "reset to origin/main and run commit again" in msg and not room, msg
        _git(site, "reset", "-q", "--hard", head1)
        _git(site, "push", "-q", "--force", "origin", f"{head1}:refs/heads/main")
        _git(site, "fetch", "-q", "origin")
        live[0] = dict(hm1)
        assert rdo.release_sweep_claim() is None and allowed("pages") is None and not room, "what HEAD names is live: nothing more is owed"
        live[0] = dict(man)
        print("ok   the claim is read against the live site: an amended message, a pushed commit, a commit on top and an unreadable site all keep it; a deployed release owes nothing more")

        # 1c. Every live write stops, with nothing written and no debt recorded, while the lane is closed or the sweep could not test the release.
        export_stamp()
        now = rl._now()
        pend = lambda i: {"id": f"p{i}", "state": "shipped", "shippedAt": rl._iso(now),  # noqa: E731
                          "postDeploySweep": {"state": "pending", "siteSha": f"{i:040x}", "queuedAt": rl._iso(now)}}
        capped = [pend(i) for i in range(4)]
        failed_other = dict(pend(9), postDeploySweep={"state": "failed", "failedGate": "g"})
        own = lambda state, sha=head1: {"id": "mine", "state": "shipped", "site": {"sha": sha}, "dataLane": {"seeds": rdo._release_seeds()},  # noqa: E731
                             "postDeploySweep": {"state": state}}
        events.clear()
        stages = ((rdo.stage_upload, "Nothing was written"), (rdo.stage_r2, "seeds were not uploaded"), (rdo.stage_pages, "Nothing was deployed"))
        for label, line, want in (("cap", capped, "debt cap"), ("failed sweep", [failed_other], "FAILED"), ("unreadable line", None, "cannot be read"),
                                  ("own debt on the line, another sweep failed", [own("pending"), failed_other], "FAILED"),
                                  ("own sweep failed", capped[:1] + [own("failed")], "FAILED")):
            line_now[0] = line
            for stage_fn, state in stages:
                msg = stopped(stage_fn)
                assert want in msg and state in msg and "would owe the post-deploy sweep" in msg, (label, stage_fn.__name__, msg)
                assert events == [] and not room, (label, stage_fn.__name__, events, list(room))
            if want == "FAILED":
                assert "release it through the code line (its full run clears the failed sweep)" in msg, msg
        line_now[0] = capped + [own("pending")]
        assert allowed("pages") == dict(hsp_claim, entry=room and list(room)[0]), "its own debt on the line: the count and age caps no longer stop this release"
        room.clear()
        events.clear()
        line_now[0] = "room"

        def app_problem(want: str) -> None:
            for stage_fn, state in stages:
                msg = stopped(stage_fn)
                assert want in msg and state in msg, (want, stage_fn.__name__, msg)
                assert events == [] and not room, (want, stage_fn.__name__, events, list(room))

        _git(app, "reset", "-q", "--soft", app0)                       # the top-up is not committed at all
        app_problem("uncommitted in isabi-app")
        _git(app, "reset", "-q", "--soft", app_hsp)
        _git(app, "checkout", "-q", "-b", "peer", "refs/remotes/origin/main")   # isabi-app's main moved: HEAD is behind it
        (app / "css" / "app.css").write_bytes(b"body{margin:0}\n")
        _git(app, "commit", "-q", "-am", "a peer's code change")
        _git(app, "push", "-q", "origin", "peer:refs/heads/main")
        _git(app, "checkout", "-q", "-")
        app_problem("does not contain its origin/main")
        _git(app, "push", "-q", "--force", "origin", f"{app0}:refs/heads/main")
        (app / "build" / "g_wide.py").write_text("print('PASS')  # a code edit riding on the top-up\n", encoding="utf-8")
        _git(app, "commit", "-q", "-am", "code on top of the top-up")
        app_problem("more than top-up data over its main: build/g_wide.py")
        _git(app, "reset", "-q", "--hard", app_hsp)
        ind_peer = _pack_ind(_lane_tables(a=lambda t: t["trading.salesRows"][0].update(amount=11.0)), legacy=leg)
        app_topup("a peer's trading top-up (landed first)", ind=ind_peer)
        app_topup("this top-up, built on the older seed", ind=ind_v2)
        live[0] = dict(man, industriesHash=_sha10(ind_peer))
        app_problem("this release changes Hospitality, Trading, not Hospitality only")
        live[0] = dict(man)
        _git(app, "reset", "-q", "--hard", app_hsp)
        assert events == [] and not room, f"a stopped stage writes nothing and records no debt, got {events}"
        print("ok   upload, r2 and pages stop with nothing written: debt cap, a failed sweep (even with the own debt on the line), unreadable line, "
              "isabi-app uncommitted / behind its main / carrying code, footprint moved since the check")

        # 1d. The debt goes on the line before the first live write, once per release commit, and stays whatever happens after.
        rdo.RELEASE_HOLDER = "theo-topup"   # (--holder, as main() sets it)
        try:
            with quiet():
                rdo.stage_upload()
        finally:
            rdo.RELEASE_HOLDER = ""
        assert events == ["debt", "write:d1 execute"], events
        (entry,) = room.values()
        assert _re.fullmatch(r"\d{8}T\d{6}Z-data[0-9a-f]{8}", entry["id"]) and rb._id_time(entry["id"]) is not None and entry["state"] in rb.STATES
        assert entry["site"] == {"sha": head1} and entry["app"] == {"sha": app_hsp} and entry["holder"] == "theo-topup"
        assert entry["postDeploySweep"]["state"] == "pending" and (entry["postDeploySweep"]["siteSha"], entry["postDeploySweep"]["appSha"]) == (head1, app_hsp)
        assert entry["dataLane"] == {"lane": "hsp", "mode": "narrowed", "industries": ["hsp"],
                                     "seeds": {"coreHash": c1, "recordsHash": hm1["recordsHash"], "industriesHash": i2}} and "Hospitality" in entry["summary"]
        assert rb._is_data_lane_entry(entry) and rb._data_lane_label(entry) == "data top-up (Hospitality)"
        assert rb._sweep_debt_status([entry])["unsweptReleases"] == 1 and rdo.sweep_debt([entry])["unsweptReleases"] == 1
        events.clear()
        with quiet():
            rdo.stage_r2()
        assert events and events[0].startswith("write:r2 object") and len(room) == 1, f"r2 finds the debt there and writes: {events}"
        events.clear()
        fake_lock.claim_deploy_or_exit = lambda *_a, **_k: (_ for _ in ()).throw(SystemExit(2))
        assert stopped(rdo.stage_pages) == "2" and events == [] and len(room) == 1, "not the lock holder: the rows and seeds are written, the debt stays"
        fake_lock.claim_deploy_or_exit = lambda *_a, **_k: events.append("claim-deploy")
        rdo.subprocess = types.SimpleNamespace(run=fake_run, DEVNULL=subprocess.DEVNULL, CalledProcessError=subprocess.CalledProcessError)
        deploy_rc[0] = 1
        for site_after in (dict(hm1), None, dict(man)):   # the deploy reports a failure: live after all, unreadable, or not live
            events.clear()
            after_deploy[0] = lambda s=site_after: live.__setitem__(0, s)
            assert stopped(rdo.stage_pages) == "1" and events == ["claim-deploy", "deploy"] and len(room) == 1, (site_after, events)
            live[0] = dict(man)
        after_deploy[0] = None
        deploy_rc[0] = 0
        events.clear()
        for left in list(out_dir.iterdir()):     # what the export stage does to its folder before upload, r2 and pages run
            if left.name not in ("pending.json", "schema.sql"):   # (this test's own stand-ins for the exporter's files)
                left.unlink()
        assert not list(out_dir.glob("dataonly_*")), "nothing of the data-only release is left in the batch folder"
        with quiet():
            rdo.stage_pages(holder="theo-topup")
        assert events == ["claim-deploy", "deploy"] and len(room) == 1, events
        row = json.loads((base / "lane-batches.log").read_text(encoding="utf-8").strip())
        assert (row["event"], row["lane"], row["mode"], row["walk"], row["owesSweep"], row["site"], row["entry"]) == ("data_lane", "hsp", "narrowed", ["hsp", "hld"], True, head1, entry["id"]), row
        assert isinstance(row["checkSecs"], (int, float)) and row["gates"] == 3, row
        room.clear()
        events.clear()
        with quiet():
            rdo.stage_pages()     # pages alone (upload and r2 done elsewhere): the debt still goes on the line before the deploy
        assert events == ["debt", "claim-deploy", "deploy"], events
        room.clear()
        events.clear()
        fake_lock._cf_request = lambda *_a, **_k: (_ for _ in ()).throw(rl.LockError("room down"))
        export_stamp()   # (the upload above consumed it)
        for stage_fn, state in stages:
            msg = stopped(stage_fn)
            assert "could not be put on the release line" in msg and state in msg and events == [], (stage_fn.__name__, msg, events)
        fake_lock._cf_request = cf
        bad_idx = rdo.head_blob("app/index.html").replace(f"&amp;i={i2}".encode("ascii"), b"")
        (site / "app" / "index.html").write_bytes(bad_idx)
        _git(site, "add", "-A")
        _git(site, "commit", "-q", "-m", "index without &i=\n\nData-Lane: hsp narrowed")
        msg = stopped(rdo.stage_pages)
        assert "does not point at the industries seed" in msg and "deploy" not in events, (msg, events)
        _git(site, "reset", "-q", "--hard", head1)
        room.clear()
        events.clear()
        reg = rdo.register_sweep_debt(hsp_claim, head1, "theo-topup")
        assert reg["created"] and rdo.register_sweep_debt(hsp_claim, head1) == {"id": reg["id"], "created": False, "moved": False} and len(room) == 1
        # The release commit and the isabi-app commit are made again before they reached main (a rebase the guard
        # itself asks for when isabi-app's main moved): the same entry is moved to them, so the sweep finds its commits.
        _git(site, "push", "-q", "--force", "origin", f"{head0}:refs/heads/main")
        _git(site, "fetch", "-q", "origin")
        _git(app, "commit", "-q", "--amend", "-m", "hospitality top-up (rebased)")
        app_hsp2 = _git(app, "rev-parse", "HEAD")
        _git(site, "commit", "-q", "--amend", "-m", "hsp topup (made again)\n\nData-Lane: hsp narrowed")
        head2 = rdo.head_sha()
        events.clear()
        assert app_hsp2 != app_hsp and head2 != head1 and allowed("r2") == dict(hsp_claim, entry=reg["id"])
        moved = room[reg["id"]]
        assert events == ["debt-moved"] and len(room) == 1 and moved["site"] == {"sha": head2} and moved["app"] == {"sha": app_hsp2}, (events, moved)
        assert (moved["postDeploySweep"]["siteSha"], moved["postDeploySweep"]["appSha"], moved["postDeploySweep"]["state"]) == (head2, app_hsp2, "pending")
        assert moved["dataLane"]["mode"] == "narrowed" and moved["holder"] == "theo-topup"
        # The same seeds released again after the first release went out (its commit is on main): the earlier debt is
        # another release's, whether a sweep runs on it or not. A debt of its own, and no waiver of the cap.
        _git(site, "push", "-q", "--force", "origin", f"{head1}:refs/heads/main")
        _git(site, "fetch", "-q", "origin")
        for old_state in ("running", "pending"):
            room.clear()
            earlier = dict(moved, id="20261201T000000Z-dataearlier", site={"sha": head1},
                           postDeploySweep=dict(moved["postDeploySweep"], state=old_state, siteSha=head1))
            room[earlier["id"]] = dict(earlier)
            events.clear()
            got = allowed("pages")
            assert events == ["debt"] and len(room) == 2 and got["entry"] != earlier["id"] and room[earlier["id"]] == earlier, (old_state, events, list(room))
            assert room[got["entry"]]["site"] == {"sha": head2} and room[got["entry"]]["postDeploySweep"]["state"] == "pending"
        room.clear()
        events.clear()
        line_now[0] = capped + [own("pending", head1)]
        msg = stopped(rdo.stage_pages)
        assert "debt cap" in msg and events == [] and not room, f"an earlier release's debt for the same seeds waives nothing: {msg}"
        line_now[0] = "room"
        # ... also where origin/main is behind (a stale ref, or main really not holding it yet): the earlier release
        # is an ancestor of this one, which a commit from before a rebase never is.
        _git(site, "reset", "-q", "--hard", head1)
        _git(site, "commit", "-q", "--allow-empty", "-m", "the same seeds, released again on top of the first release")
        _git(site, "push", "-q", "--force", "origin", f"{head0}:refs/heads/main")
        _git(site, "fetch", "-q", "origin")
        earlier = dict(moved, id="20261201T000000Z-dataearlier", site={"sha": head1}, postDeploySweep=dict(moved["postDeploySweep"], siteSha=head1))
        room[earlier["id"]] = dict(earlier)
        got = allowed("pages")
        assert events == ["debt"] and len(room) == 2 and got["entry"] != earlier["id"] and room[earlier["id"]] == earlier, (events, list(room))
        room.clear()
        events.clear()
        line_now[0] = capped + [own("pending", head1)]
        assert "debt cap" in stopped(rdo.stage_pages) and events == [] and not room
        line_now[0] = "room"
        # ... and an entry whose commit this checkout does not hold (another PC's release) is never taken for this one's.
        far = dict(earlier, id="20261201T000000Z-datafaraway0", site={"sha": "f" * 40})
        room[far["id"]] = dict(far)
        got = allowed("pages")
        assert events == ["debt"] and len(room) == 2 and got["entry"] != far["id"] and room[far["id"]] == far, (events, list(room))
        room.clear()
        events.clear()
        line_now[0] = capped + [own("pending", "f" * 40)]
        assert "debt cap" in stopped(rdo.stage_pages) and events == [] and not room
        line_now[0] = "room"
        _git(site, "reset", "-q", "--hard", head1)
        _git(site, "push", "-q", "--force", "origin", f"{head1}:refs/heads/main")
        _git(site, "fetch", "-q", "origin")
        _git(app, "reset", "-q", "--hard", app_hsp)
        # A sweep that fails while the guard's checks run: the line is read once more right before the debt is written.
        export_stamp()
        reads: list[int] = []
        rdo.read_release_line = lambda: (reads.append(1), [] if len(reads) == 1 else [failed_other])[1]
        msg = stopped(rdo.stage_upload)
        assert "FAILED" in msg and "Nothing was written" in msg and len(reads) == 2 and events == [] and not room, (msg, reads, events)
        rdo.read_release_line = lambda: (list(room.values()) if line_now[0] == "room" else line_now[0])
        _git(site, "reset", "-q", "--hard", head1)
        _git(app, "reset", "-q", "--hard", app_hsp)
        fake_lock._release_backend = lambda _c: "git"
        assert "could not be put on the release line" in stopped(rdo.register_sweep_debt, hsp_claim, head1), "no release room on this checkout"
        fake_lock._release_backend = lambda _c: "cloudflare"
        room.clear()
        events.clear()
        rdo.subprocess = saved["subprocess"]
        (out_dir / "dataonly_export_stamp.json").unlink(missing_ok=True)
        print("ok   the debt goes on the line before the first live write (upload, else r2, else pages), one entry per release (it follows a rebase, never another release's), logged as data_lane, never taken back")

        # 1e. A failed sweep never stages a rollback of data; revert-culprit refuses a data entry.
        code_e = {"id": "20261212T000000Z-code0001", "state": "shipped", "shippedVersion": "19.6.600"}
        cmd, note = rb._sweep_failure_notice([entry], None, "isabi-app/build/g_hsp.py")
        assert cmd == "" and "data top-up (Hospitality)" in note and "no automatic rollback" in note and "code line" in note, (cmd, note)
        assert rb._sweep_failure_notice([code_e, entry], {"version": "", "entryIds": [entry["id"]]}, "g")[0] == "", "the release blamed is a data top-up"
        assert "--entry 20261212T000000Z-code0001 --solo" in rb._sweep_failure_notice([code_e, entry], {"version": "19.6.600", "entryIds": [code_e["id"]]}, "g")[0]
        assert rb._sweep_failure_notice([code_e, entry], None, "g") == (
            "python build/release_batch.py revert-culprit --from-failed-sweep --solo", "post-deploy sweep failed at g")
        assert rb._sweep_failure_notice([code_e], {"version": "19.6.600", "entryIds": [code_e["id"]]}, "g")[1] == "culprit v19.6.600 at g"
        failed = dict(entry, postDeploySweep=dict(entry["postDeploySweep"], state="failed", failedGate="isabi-app/build/g_hsp.py"))
        orig_rb = (rb.read_state, rb._fetch_main)
        rb.read_state = lambda _cwd=None: ("", {}, [failed])
        rb._fetch_main = lambda _repo: None
        try:
            for kw in ({"from_failed_sweep": True}, {"entry_id": failed["id"]}):
                try:
                    rb.revert_culprit(site, dry=True, **kw)
                    refusal = ""
                except rb.BatchError as exc:
                    refusal = str(exc)
                assert "never rolled back through the code line" in refusal, (kw, refusal)
        finally:
            rb.read_state, rb._fetch_main = orig_rb
        print("ok   a failed sweep blamed on a data top-up offers no rollback and says how it is put right; revert-culprit refuses a data entry")

        # 2. Independent checking: another lane's data and a release commit landing keep the pass; code voids it.
        _git(site, "reset", "-q", "--hard", head0)
        with quiet():
            rdo.run_desktop_suite_against_new_seed(plan=rdo.plan_data_release())
        assert len(suite_env) == 1, "the same lane on the same code and data must reuse its pass"
        core_b = json.dumps({"generated_at": "2026-11-21T00:00:00Z", "rows": 7}).encode("utf-8")
        app_topup("a Manufacturing top-up landed", core=core_b, db=b"SQLITE-OTHER-LANE")
        man_b = dict(man, coreHash=_sha10(core_b), core=f"./js/seed_core.json?d={_sha10(core_b)}", apiCore=f"./api/seed/core?d={_sha10(core_b)}")
        _write_manifest(site / "app" / "js" / "seed_manifest.js", man_b)
        (site / "app" / "index.html").write_bytes(
            f'<!doctype html><html><script src="js/seed_manifest.js?v=19.6.999&amp;d={_sha10(core_b)}&amp;i={i1}"></script></html>'.encode("utf-8"))
        (site / "build" / "notes.txt").write_text("a release tool moved\n", encoding="utf-8")
        _git(site, "add", "-A")
        _git(site, "commit", "-q", "-m", "its data-only release commit + a tool")
        head_b = rdo.head_sha()
        live[0] = dict(man_b)
        plan_b = rdo.plan_data_release()
        assert plan_b["lane"] == "hsp" and plan_b["narrow"], plan_b
        with quiet():
            rdo.run_desktop_suite_against_new_seed(plan=plan_b)
        assert len(suite_env) == 1, "a Manufacturing release landing must keep the Hospitality lane's pass"
        (app / "css" / "app.css").write_bytes(b"body{color:red}\n")
        _git(app, "commit", "-q", "-am", "a code change")
        stopped(rdo.run_desktop_suite_against_new_seed, plan=rdo.plan_data_release())
        assert len(suite_env) == 2, "a code change must void the lane's pass"
        _git(app, "reset", "-q", "--hard", "HEAD~1")
        print("ok   a lane's pass survives another lane's data and release commit, and a tools-only move; a code change voids it")

        # 3. What is not one sibling industry is not carried; the debt cap, a failed sweep and an unreadable line close the lane.
        def refused(want: str) -> None:
            p = rdo.plan_data_release()
            assert not p["carry"] and not p["narrow"] and want in p["note"], (want, p)
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                rdo.stage_commit("must not carry")
            assert "Nothing to commit" in buf.getvalue() and rdo.head_sha() == head_b, buf.getvalue()

        both = _pack_ind(_lane_tables(a=lambda t: t["hospitality.venueRows"][0].update(amount=1.5),
                                      b=lambda t: t["trading.salesRows"][0].update(amount=2.5)), legacy=leg)
        (app / "js" / "seed_industries.json").write_bytes(both)
        refused("more than one industry")
        (app / "js" / "seed_industries.json").write_bytes(_pack_ind(_lane_tables(a=lambda t: t["holding.sisterExternalLegs"][1].update(amount=9.0)), legacy=leg))
        refused("more than one industry")
        (app / "js" / "seed_industries.json").write_bytes(_pack_ind(_lane_tables(), legacy=leg, cutoff="2026-12-05"))
        refused("cannot be given to one industry")
        (app / "js" / "seed_industries.json").write_bytes(ind_v2)
        line_now[0] = capped
        refused("debt cap")
        line_now[0] = [failed_other]
        refused("FAILED")
        line_now[0] = None
        refused("cannot be read")
        line_now[0] = "room"
        os.environ[rdo.DATA_LANES_ENV] = "trd,re"
        refused("switched off")
        os.environ.pop(rdo.DATA_LANES_ENV, None)
        print("ok   two industries, a resort's sister leg, the cutoff date, the debt cap, a failed sweep, an unreadable line, a lane switched off: not carried, as before")

        # 3b. ISABI_DATA_LANES=off is the release as it was: plan, text, environment, index bytes, message, stamp.
        os.environ[rdo.DATA_LANES_ENV] = "off"
        p_off = rdo.plan_data_release()
        assert p_off == dict(p_off, on=False, lane="", narrow=False, carry=False, note=""), p_off
        buf_off = io.StringIO()
        with contextlib.redirect_stdout(buf_off):
            rdo.stage_commit("switch off")
        assert buf_off.getvalue().strip() == f"Nothing to commit: HEAD already names core {_sha10(core_b)} / records {man['recordsHash']}", buf_off.getvalue()
        core_off = json.dumps({"generated_at": "2026-11-21T06:00:00Z", "rows": 70}).encode("utf-8")
        app_topup("", ind=ind_v1, core=core_off, manifest=False, commit=False)   # as before the lanes: nothing asks for an isabi-app commit
        idx_before = rdo.head_blob("app/index.html")
        n_suite, n_gate = len(suite_env), len(gate_log())
        (out_dir / "dataonly_suite_stamp.json").unlink(missing_ok=True)
        os.environ["ISABI_GATE_INDUSTRIES"] = "hsp"     # inherited: with the lanes off the environment is left as it is
        buf_off = io.StringIO()
        with contextlib.redirect_stdout(buf_off):
            rdo.stage_commit("mfg topup, switch off")
        assert os.environ.pop("ISABI_GATE_INDUSTRIES") == "hsp"
        assert suite_env[n_suite:] == ["hsp"] and gate_log()[n_gate:] == ["all:hsp", "mfg:hsp"], (suite_env, gate_log())
        out_txt = buf_off.getvalue()
        assert "lane" not in out_txt.lower() and "NOTE" not in out_txt and "&i=" not in out_txt, out_txt
        assert f"[data-only] Running desktop suite (node build/verify_mfg.mjs) against candidate seed {_sha10(core_off)}/{man['recordsHash']}..." in out_txt
        assert f"app/index.html loads seed_manifest.js?v=19.6.999&d={_sha10(core_off)}\n" in out_txt, out_txt
        # (an &i= left by an earlier lanes-on release goes with the d= it belonged to: the URL names this release only)
        assert rdo.head_blob("app/index.html") == idx_before.replace(f"&amp;d={_sha10(core_b)}&amp;i={i1}".encode("ascii"), f"&amp;d={_sha10(core_off)}".encode("ascii"))
        assert _git(site, "log", "-1", "--format=%B").strip() == "mfg topup, switch off"
        stamp_off = json.loads((out_dir / "dataonly_suite_stamp.json").read_text(encoding="utf-8"))
        want_keys = {"coreHash", "recordsHash", "industriesHash", "dbSha", "snapshotSha", "isabiHead", "isabiAppHead", "shellVersion", "seedGates"}
        assert set(stamp_off) == want_keys | {"passed", "ts", "unfiltered"} and stamp_off["unfiltered"] is False, stamp_off
        export_stamp()
        events.clear()
        for stage_fn in (rdo.stage_upload, rdo.stage_r2):
            with quiet():
                stage_fn()
        assert events and "debt" not in events and not room, f"a release with no lane owes nothing and is not stopped: {events}"
        (out_dir / "dataonly_export_stamp.json").unlink(missing_ok=True)
        events.clear()
        _git(site, "reset", "-q", "--hard", head_b)
        os.environ.pop(rdo.DATA_LANES_ENV, None)
        print("ok   ISABI_DATA_LANES=off: no lane, the environment untouched, index.html with only its d= swapped, the message and the stamp as before, no debt")

        # 4. Manufacturing: every check by default (no debt); its own lane only when switched on, and a real full pass clears the claim.
        n_suite, n_gate = len(suite_env), len(gate_log())
        core_c = json.dumps({"generated_at": "2026-11-22T00:00:00Z", "rows": 8}).encode("utf-8")
        app_topup("", core=core_c, manifest=False, commit=False)   # default setting: the Manufacturing release asks for no isabi-app commit either
        p_m = rdo.plan_data_release()
        assert (p_m["lane"], p_m["narrow"], p_m["carry"]) == ("mfg", False, False), p_m
        os.environ["ISABI_GATE_INDUSTRIES"] = "hsp"   # inherited by mistake: with the lanes on a full run must not be narrowed by it
        with quiet():
            rdo.stage_commit("mfg topup, lanes at default")
        assert os.environ.pop("ISABI_GATE_INDUSTRIES") == "hsp"
        assert suite_env[n_suite:] == ["-"] and gate_log()[n_gate:] == ["all:-", "mfg:-"], (suite_env, gate_log())
        assert "Data-Lane" not in _git(site, "log", "-1", "--format=%B") and rdo.release_sweep_claim() is None and allowed("upload") is None
        assert json.loads((out_dir / "dataonly_suite_stamp.json").read_text(encoding="utf-8"))["unfiltered"] is True
        idx_m = rdo.head_blob("app/index.html").decode("utf-8")
        assert f"seed_manifest.js?v=19.6.999&amp;d={_sha10(core_c)}&amp;i={i1}\"" in idx_m, idx_m
        # 4b. The site unreadable: a lane release already on main counts only while it is recent and nothing on the line covers it.
        def lane_release_on_main(when: str = "") -> str:
            _git(site, "reset", "-q", "--hard", head_b)
            _write_manifest(site / "app" / "js" / "seed_manifest.js", dict(man_b, generated_at="2026-12-03T00:00:00Z"))
            _git(site, "add", "-A")
            if when:
                os.environ["GIT_COMMITTER_DATE"] = os.environ["GIT_AUTHOR_DATE"] = when
            try:
                _git(site, "commit", "-q", "-m", "an earlier lane release\n\nData-Lane: hsp narrowed")
            finally:
                os.environ.pop("GIT_COMMITTER_DATE", None)
                os.environ.pop("GIT_AUTHOR_DATE", None)
            x_sha = rdo.head_sha()
            _git(site, "push", "-q", "--force", "origin", f"{x_sha}:refs/heads/main")
            _git(site, "fetch", "-q", "origin")
            with quiet():
                rdo.stage_commit("mfg topup on top of it, lanes at default")
            assert rdo.head_sha() != x_sha and "Data-Lane" not in _git(site, "log", "-1", "--format=%B")
            return x_sha

        x_recent = lane_release_on_main()
        live[0] = None
        line_now[0] = [failed_other]
        assert rdo.release_sweep_claim() == dict(hsp_claim, carried=False), "recent, pushed, nothing on the line covers it: it may never have been deployed"
        line_now[0] = [failed_other, {"id": "its-debt", "state": "shipped", "site": {"sha": x_recent}, "postDeploySweep": {"state": "ok"}}]
        for setting in ("", "off"):
            os.environ[rdo.DATA_LANES_ENV] = setting or "siblings"
            assert rdo.release_sweep_claim() is None and allowed("upload") is None and not room, f"covered by its own entry ({setting or 'default'})"
        lane_release_on_main("2026-01-05T10:00:00+0000")
        line_now[0] = [failed_other]
        for setting in ("", "off"):
            os.environ[rdo.DATA_LANES_ENV] = setting or "siblings"
            assert rdo.release_sweep_claim() is None and allowed("upload") is None and not room, f"long on main ({setting or 'default'})"
        os.environ.pop(rdo.DATA_LANES_ENV, None)
        live[0] = dict(man_b)
        line_now[0] = "room"
        _git(site, "push", "-q", "--force", "origin", f"{head_b}:refs/heads/main")
        _git(site, "fetch", "-q", "origin")
        _git(site, "reset", "-q", "--hard", head_b)
        os.environ[rdo.DATA_LANES_ENV] = "on"
        app_topup("", db=b"SQLITE-C", manifest=False, commit=False)
        p_n = rdo.plan_data_release()
        assert (p_n["lane"], p_n["narrow"], p_n["carry"], p_n["walk"]) == ("mfg", True, False, ["mfg"]), p_n
        assert "uncommitted in isabi-app" in stopped(rdo.stage_commit, "mfg, not committed in isabi-app")
        app_topup("manufacturing top-up")
        with quiet():
            rdo.stage_commit("mfg topup, Manufacturing lane on")
        assert suite_env[-1] == "mfg" and gate_log()[-2:] == ["all:mfg", "mfg:mfg"]
        assert "Data-Lane: mfg narrowed" in _git(site, "log", "-1", "--format=%B")
        mfg_claim = {"lane": "mfg", "mode": "narrowed", "industries": ["mfg"], "carried": False}
        assert rdo.release_sweep_claim() == mfg_claim
        got = allowed("upload")
        assert got == dict(mfg_claim, entry=list(room)[0]) and room[got["entry"]]["dataLane"]["lane"] == "mfg", got
        room.clear()
        line_now[0] = None
        msg = stopped(rdo.require_narrow_release_allowed, "upload")
        assert "would owe the post-deploy sweep" in msg and "Nothing was written" in msg and "run `check`" in msg, msg
        os.environ["ISABI_GATE_INDUSTRIES"] = "mfg"
        os.environ[rdo.DATA_LANES_ENV] = "off"
        with quiet():
            rdo.run_desktop_suite_against_new_seed(plan=rdo.plan_data_release())   # lanes off, a filter left in the environment
        os.environ.pop("ISABI_GATE_INDUSTRIES")
        os.environ[rdo.DATA_LANES_ENV] = "on"
        assert suite_env[-1] == "mfg" and rdo.release_sweep_claim() == mfg_claim, "a filtered run is no full pass: the sweep is still owed"
        (out_dir / "dataonly_suite_stamp.json").unlink()
        with quiet():
            rdo.run_desktop_suite_against_new_seed(plan=rdo.plan_data_release())   # the line is unreadable: every check
        assert suite_env[-1] == "-" and rdo.release_sweep_claim() is None, "a full pass on the same seeds and commits owes nothing"
        (out_dir / "dataonly_suite_stamp.json").unlink()   # the export stage empties the folder: the full pass still counts
        assert rdo.release_sweep_claim() is None and allowed("upload") is None and not room
        line_now[0] = "room"
        os.environ.pop(rdo.DATA_LANES_ENV, None)
        print("ok   Manufacturing runs every check by default and owes nothing, also offline on top of an earlier lane release; its lane (on) owes the sweep until a real full pass")

        a_l = rdo.parse_cli_args(["lanes", "--rehearse", "hsp"])
        assert a_l.stage == "lanes" and a_l.rehearse == "hsp"
        a_f = rdo.parse_cli_args(["lanes", "--forget", "20261212T000001Z-data1234", "--why", "abandoned"])
        assert a_f.stage == "lanes" and a_f.forget == "20261212T000001Z-data1234" and a_f.why == "abandoned"
        a_cu = rdo.parse_cli_args(["export", "--catch-up-d1"])
        assert a_cu.stage == "export" and a_cu.catch_up_d1 is True
        assert rdo.parse_cli_args(["upload", "--catch-up-d1"]).catch_up_d1 is True
        for bad_argv in (
            ["commit", "--rehearse", "hsp"],
            ["commit", "--forget", "e1"],
            ["lanes", "--forget", "   "],
            ["lanes", "--forget", "e1", "--rehearse", "hsp"],
            ["lanes", "--why", "orphan"],
            ["commit", "--catch-up-d1"],
        ):
            with contextlib.redirect_stderr(io.StringIO()):
                try:
                    rdo.parse_cli_args(bad_argv)
                    bad = None
                except SystemExit as exc:
                    bad = exc.code
            assert bad == 2, (bad_argv, bad)

        # 5. Sibling commit stays inside sibling files; Manufacturing lane rejects sibling-only files.
        events.clear()
        room.clear()
        _git(site, "reset", "-q", "--hard", head0)
        _git(site, "push", "-q", "--force", "origin", f"{head0}:refs/heads/main")
        _git(site, "fetch", "-q", "origin")
        _git(app, "reset", "-q", "--hard", app0)
        _git(app, "push", "-q", "--force", "origin", f"{app0}:refs/heads/main")
        _git(app, "fetch", "-q", "origin")
        live[0] = dict(man)
        app_topup("hsp seed with mfg.db ride-along", ind=ind_v2, db=b"SQLITE-SNEAK")
        assert "outside the Hospitality lane over its main: data/mfg.db" in stopped(rdo.stage_commit, "sneak")
        _git(app, "reset", "-q", "--hard", app0)
        (app / "data").mkdir(exist_ok=True)
        (app / "data" / "industry_legacy_id_map.json").write_text('{"OLD-1":"NEW-1"}\n', encoding="utf-8")
        app_hsp_leg = app_topup("hsp seed + legacy map", ind=ind_v2)
        with quiet():
            rdo.stage_commit("hsp with legacy map")
        head_hsp_leg = rdo.head_sha()
        # Inject an extra mfg file on top of isabi-app before upload/r2/pages: all three stop.
        export_stamp()
        (app / "js" / "seed_demo_core.json").write_text('{"demo":1}\n', encoding="utf-8")
        _git(app, "add", "js/seed_demo_core.json")
        _git(app, "commit", "-q", "-m", "demo seed ride-along")
        app_problem("outside the Hospitality lane over its main: js/seed_demo_core.json")
        (out_dir / "dataonly_export_stamp.json").unlink(missing_ok=True)
        _git(app, "reset", "-q", "--hard", app0)
        os.environ[rdo.DATA_LANES_ENV] = "on"
        _git(site, "reset", "-q", "--hard", head0)
        live[0] = dict(man)
        (app / "data" / "industry_legacy_id_map.json").write_text('{"OLD-2":"NEW-2"}\n', encoding="utf-8")
        app_topup("mfg seed with legacy map", core=core_c)
        msg_mfg_sneak = stopped(rdo.stage_commit, "mfg sneak")
        assert "outside the Manufacturing lane over its main: data/industry_legacy_id_map.json" in msg_mfg_sneak, msg_mfg_sneak
        os.environ.pop(rdo.DATA_LANES_ENV, None)
        _git(app, "reset", "-q", "--hard", app0)
        _git(site, "reset", "-q", "--hard", head0)
        print("ok   sibling lane commits reject mfg.db/mfg_snapshot/demo seeds while allowing industry_legacy_id_map.json; mfg lane rejects legacy map")

        # 6. D1 delta classification & lane guard in stage_export and stage_upload.
        b_dir = base / "d1_unit"
        b_dir.mkdir(exist_ok=True)
        b_sql = b_dir / "batch_0001.sql"
        b_sql.write_text("\n".join([
            "INSERT OR REPLACE INTO expenses (id,company,notes,payload_json) VALUES ('dv-re-exp-01','Properties',('a''b' || char(10) || 'c'),'{\"id\":\"dv-re-exp-01\",\"company\":\"Properties\"}');",
            "INSERT OR REPLACE INTO sales_tickets (id,company,notes) VALUES ('st100','WTC','mfg row');",
            "INSERT OR REPLACE INTO companies (key,name,industry) VALUES ('blanca','Blanca','Hospitality');",
            "INSERT OR REPLACE INTO industry_custom_rows (bucket,row_id,company) VALUES ('hsp_ops','H-1','');",
            "INSERT OR REPLACE INTO industry_row_edits (edit_key,payload_json) VALUES ('WF::TRD_SALES::SH-1','{}');",
            "INSERT OR REPLACE INTO products (id,name) VALUES ('p1','Sand');",
            "INSERT OR REPLACE INTO expenses (id,company) VALUES ('x-unk','UnknownCo');",
            "INSERT OR REPLACE INTO expenses (id,company,payload_json) VALUES ('dv-hsp-exp-1','Palms','{\"counterparty\":\"WTC\"}');",
            "DELETE FROM expenses WHERE id IN ('dv-re-exp-02','st101','app_custom_99');",
            "DELETE FROM industry_custom_rows WHERE bucket = 're_leases' AND row_id = 'L-1';",
            "DELETE FROM industry_row_edits WHERE edit_key = 'WF::INS_POL::P-1';",
            "DELETE FROM companies WHERE key = 'shacman';",
            "DELETE FROM uoms WHERE id = 'u1';",
        ]) + "\n", encoding="utf-8")
        d1_sum = rdo.d1_delta_by_lane([b_sql])
        assert dict(d1_sum["upserts"]) == {"re": 1, "mfg": 3, "hsp": 3, "trd": 1, "unknown": 1}, dict(d1_sum["upserts"])
        assert dict(d1_sum["deletes"]) == {"re": 2, "mfg": 2, "ins": 1, "trd": 1, "unknown": 1}, dict(d1_sum["deletes"])

        # End-to-end stage_export + stage_upload guard with Real Estate lane commit vs stale D1 manifest.
        ind_re = _pack_ind(_lane_tables(a=lambda t: t["spine.expenses"].append({"id": "dv-re-exp-001", "company": "Properties", "amount": 12.0})), legacy=leg)
        _git(app, "reset", "-q", "--hard", app0)
        app_re = app_topup("re top-up", ind=ind_re)
        with quiet():
            rdo.stage_commit("re topup")
        head_re = rdo.head_sha()

        re_stmt = "INSERT OR REPLACE INTO expenses (id,company,payload_json) VALUES ('dv-re-exp-001','Properties','{}');\n"
        mfg_stmt = "INSERT OR REPLACE INTO sales_tickets (id,company,payload_json) VALUES ('st_1234567890','WTC','{}');\n"
        hsp_del_stmt = "DELETE FROM expenses WHERE id = 'dv-hsp-exp-001';\n"
        export_stmts: list[str] = []

        def fake_export_all(delta: bool = False):
            assert delta is True
            fake_e.LIVE_CACHE_JSON.write_text('{"updatedAt":"u1"}', encoding="utf-8")
            bf = out_dir / "batch_0001.sql"
            bf.write_text("".join(export_stmts), encoding="utf-8")
            (out_dir / "pending.json").write_text("{}", encoding="utf-8")
            return [bf], {"delta_mode": True}

        (out_dir / "committed.json").write_text("{}", encoding="utf-8")
        fake_e.COMMITTED_MANIFEST_JSON = out_dir / "committed.json"
        fake_e.LIVE_CACHE_JSON = out_dir / "live_cache.json"
        fake_e.export_all = fake_export_all

        # 6a. Mixed RE + Mfg delta fails in stage_export and cleans batches/pending/stamp.
        export_stmts[:] = [re_stmt, mfg_stmt]
        msg_exp = stopped(rdo.stage_export)
        assert "outside that lane" in msg_exp and "Manufacturing (1 upserts, 0 deletes)" in msg_exp, msg_exp
        assert not list(out_dir.glob("batch_*.sql")) and not (out_dir / "pending.json").exists() and not (out_dir / "dataonly_export_stamp.json").exists()

        # 6b. --catch-up-d1 allows stage_export and stage_upload; without it stage_upload stops BEFORE writing debt.
        buf_cu = io.StringIO()
        with contextlib.redirect_stdout(buf_cu):
            rdo.stage_export(catch_up_d1=True)
        assert "Per-lane D1 delta" in buf_cu.getvalue() and "--catch-up-d1" in buf_cu.getvalue(), buf_cu.getvalue()
        assert json.loads((out_dir / "dataonly_export_stamp.json").read_text(encoding="utf-8"))["catch_up_d1"] is True
        events.clear()
        room.clear()
        msg_up = stopped(rdo.stage_upload, catch_up_d1=False)
        assert "outside that lane" in msg_up and "Nothing was written" in msg_up and not events and not room, (msg_up, events, room)
        with quiet():
            rdo.stage_upload(catch_up_d1=True)
        assert events == ["debt", "write:batch"], events
        assert len(room) == 1
        room.clear()
        events.clear()

        # 6c. Pure RE delta passes stage_export + stage_upload with no --catch-up-d1; sibling delete is blocked.
        export_stmts[:] = [re_stmt]
        with quiet():
            rdo.stage_export(catch_up_d1=False)
        with quiet():
            rdo.stage_upload(catch_up_d1=False)
        assert events == ["debt", "write:batch"], events
        room.clear()
        events.clear()
        export_stmts[:] = [re_stmt, hsp_del_stmt]
        assert "Hospitality (0 upserts, 1 deletes)" in stopped(rdo.stage_export)

        # 6d. Non-lane Manufacturing release (claim is None) prints per-lane breakdown and is never blocked.
        _git(site, "reset", "-q", "--hard", head0)
        _git(app, "reset", "-q", "--hard", app0)
        app_topup("mfg plain topup", core=core_c, manifest=False, commit=False)
        with quiet():
            rdo.stage_commit("mfg plain")
        export_stmts[:] = [mfg_stmt, re_stmt]
        buf_mfg = io.StringIO()
        with contextlib.redirect_stdout(buf_mfg):
            rdo.stage_export(catch_up_d1=False)
        assert "Per-lane D1 delta" in buf_mfg.getvalue(), buf_mfg.getvalue()
        events.clear()
        with quiet():
            rdo.stage_upload(catch_up_d1=False)
        assert events == ["write:batch"] and not room, events
        print("ok   d1_delta_by_lane, stage_export and stage_upload classify every statement and stop cross-lane D1 rows unless --catch-up-d1")

        # 7. lanes --forget clears an abandoned pending data-lane release's debt and refuses live/main/locked/failed ones.
        _git(site, "reset", "-q", "--hard", head_re)
        _git(app, "reset", "-q", "--hard", app_re)
        live[0] = dict(man)
        allow_forget[0] = True
        room.clear()
        events.clear()
        reg_ab = rdo.register_sweep_debt({"lane": "re", "mode": "narrowed", "industries": ["re"], "carried": True}, head_re, "theo-topup")
        ab_id = reg_ab["id"]

        # Read-only `lanes` lists the unswept data entry.
        buf_ls = io.StringIO()
        with contextlib.redirect_stdout(buf_ls):
            rdo.stage_lanes()
        assert f"unswept data entry : {ab_id}  lane=re  sweep=pending" in buf_ls.getvalue(), buf_ls.getvalue()

        # Refuses while an active release lock is held.
        room_lock[0] = {"lockId": "lk-1", "holder": "other", "pc": "PC2", "purpose": "batch",
                        "acquiredAt": rl._iso(rl._now()), "expiresAt": rl._iso(rl._now() + __import__("datetime").timedelta(minutes=30))}
        assert "release lock is currently held" in stopped(rdo.stage_lanes, forget=ab_id)
        room_lock[0] = None

        # Refuses non-data, stopwatchClaim, failed, running, ok, missing, ambiguous.
        room["code-1"] = {"id": "code-1", "state": "shipped", "postDeploySweep": {"state": "pending"}}
        versions["code-1"] = "v1"
        assert "not a data-lane release" in stopped(rdo.forget_sweep_debt, "code-1")
        room.pop("code-1", None)
        versions.pop("code-1", None)
        room["watch-1"] = {"id": "watch-1", "state": "shipped", "stopwatchClaim": True, "dataLane": {"lane": "re"}, "postDeploySweep": {"state": "pending"}}
        versions["watch-1"] = "v1"
        assert "not a shipped sweep-debt entry" in stopped(rdo.forget_sweep_debt, "watch-1")
        room.pop("watch-1", None)
        versions.pop("watch-1", None)
        for bad_st, want_msg in (("failed", "FAILED"), ("running", "currently running"), ("ok", "not pending")):
            bid = f"bad-{bad_st}"
            room[bid] = {"id": bid, "state": "shipped", "dataLane": {"lane": "re", "seeds": {"industriesHash": _sha10(ind_re)}},
                         "site": {"sha": head_re}, "postDeploySweep": {"state": bad_st, "siteSha": head_re}}
            versions[bid] = "v1"
            assert want_msg in stopped(rdo.forget_sweep_debt, bid), (bad_st, want_msg)
            room.pop(bid, None)
            versions.pop(bid, None)
        assert "not on the release line" in stopped(rdo.forget_sweep_debt, "no-such-id")
        room[f"20261212T000001Z-dup1"] = dict(room[ab_id], id="20261212T000001Z-dup1")
        room[f"20261212T000002Z-dup1"] = dict(room[ab_id], id="20261212T000002Z-dup1")
        assert "matches 2 entries" in stopped(rdo.forget_sweep_debt, "dup1")
        room.pop("20261212T000001Z-dup1")
        room.pop("20261212T000002Z-dup1")

        # Refuses when site.sha or app.sha reached origin/main, when live site serves the seeds, when live_manifest unreadable, or on CAS conflict.
        _git(site, "push", "-q", "origin", f"{head_re}:refs/heads/main")
        assert "already on isabi origin/main" in stopped(rdo.forget_sweep_debt, ab_id)
        _git(site, "push", "-q", "--force", "origin", f"{head0}:refs/heads/main")
        _git(app, "push", "-q", "origin", f"{app_re}:refs/heads/main")
        assert "already on isabi-app origin/main" in stopped(rdo.forget_sweep_debt, ab_id)
        _git(app, "push", "-q", "--force", "origin", f"{app0}:refs/heads/main")
        live[0] = None
        assert "live manifest cannot be read" in stopped(rdo.forget_sweep_debt, ab_id)
        live[0] = dict(man, industriesHash=_sha10(ind_re))
        assert "live site is serving" in stopped(rdo.forget_sweep_debt, ab_id)
        # Also refuse mfg live seeds.
        mfg_ab_id = "20261212T000003Z-datamfg0001"
        room[mfg_ab_id] = {"id": mfg_ab_id, "state": "shipped",
                           "dataLane": {"lane": "mfg", "seeds": {"coreHash": man["coreHash"], "recordsHash": man["recordsHash"]}},
                           "site": {"sha": head_re}, "postDeploySweep": {"state": "pending", "siteSha": head_re}}
        versions[mfg_ab_id] = "v1"
        assert "Manufacturing seeds" in stopped(rdo.forget_sweep_debt, mfg_ab_id)
        room.pop(mfg_ab_id)
        live[0] = dict(man)
        cas_fail_next[0] = True
        assert "changed on the release line" in stopped(rdo.forget_sweep_debt, ab_id)

        # Succeeds for abandoned release (suffix match + audit log + sweep_debt drops to 0), and even when commit is absent locally.
        events.clear()
        suffix = ab_id.split("-", 1)[1]
        with quiet():
            out_fg = rdo.forget_sweep_debt(suffix, why="abandoned before pages")
        assert out_fg == {"id": ab_id, "lane": "re", "forgotten": True} and ab_id not in room and events == ["debt-forgotten"]
        assert rdo.sweep_debt(list(room.values()))["unsweptReleases"] == 0
        log_rows = [json.loads(ln) for ln in (base / "lane-batches.log").read_text(encoding="utf-8").splitlines() if ln.strip()]
        fg_rows = [r for r in log_rows if r.get("event") == "data_lane_forgotten"]
        assert len(fg_rows) == 1 and fg_rows[0]["entry"] == ab_id and fg_rows[0]["why"] == "abandoned before pages", fg_rows
        ghost_id = "20261212T000004Z-dataghost01"
        room[ghost_id] = {"id": ghost_id, "state": "shipped",
                          "dataLane": {"lane": "re", "seeds": {"industriesHash": _sha10(ind_re)}},
                          "site": {"sha": "a" * 40}, "app": {"sha": "b" * 40},
                          "postDeploySweep": {"state": "pending", "siteSha": "a" * 40, "appSha": "b" * 40}}
        versions[ghost_id] = "v1"
        with quiet():
            rdo.stage_lanes(forget=ghost_id, why="abandoned on another PC")
        assert ghost_id not in room
        print("ok   lanes --forget clears abandoned data-lane debt, logs audit row, and refuses active lock/main/live/failed/running/code entries")
    finally:
        os.environ.pop("TEST_LANE_LOG", None)
        for k, v in saved_env.items():
            os.environ.pop(k, None)
            if v is not None:
                os.environ[k] = v
        for k, v in saved.items():
            setattr(rdo, k, v)


def run_tests(*, wait_only: bool = False) -> None:
    saved_env = _set_aside_env()
    env_before, hooks_before = dict(os.environ), _hook_settings(ISABI_ROOT)
    try:
        if wait_only:
            _run_wait_lock_tests(check_bypass_subprocess=False)
            return

        src_text = (HERE / "release_data_only.py").read_text(encoding="utf-8")
        assert "sys.argv" not in src_text, "release_data_only.py must remain free of sys.argv"
        print("ok   release_data_only.py has 0 sys.argv references")
        _test_extract_tar_security()
        _test_lane_footprints()
        _test_hooks_stay_on()
        with tempfile.TemporaryDirectory(prefix="verify-rdo-lanes-") as ltd:
            _run_data_lane_tests(Path(ltd))

        orig_isabi, orig_app, orig_mods, orig_run = rdo.ISABI, rdo.ISABI_APP, rdo.mods, rdo._run_node_suite
        orig_git = rdo.git
        orig_live = rdo.live_manifest

        def _offline_live_manifest() -> dict:   # this gate is offline: the live site is never asked
            raise OSError("offline")

        rdo.live_manifest = _offline_live_manifest
        try:
            with tempfile.TemporaryDirectory(prefix="verify-rdo-") as td:
                base = Path(td)
                site, app, out_dir = _seed_pair_repos(base, pc_hooks=True)   # parts 1 to 4a: `git` and the hooks a release commit meets here
                assert _hook_settings(site) == _hook_settings(app) == _hook_settings(base), "parts 1 to 4a use this PC's own hooks"
                rdo.ISABI = site
                rdo.ISABI_APP = app
                rdo.mods = lambda: (types.SimpleNamespace(OUT_DIR=out_dir), None)
                rdo.git = lambda args, cwd=site, text=True, input_bytes=None, check=True: subprocess.run(
                    ["git", *args],
                    cwd=str(site if cwd == orig_isabi else cwd),
                    capture_output=True,
                    text=text if input_bytes is None else False,
                    input=input_bytes,
                    check=check,
                )

                # Write new top-up data in isabi-app (uncommitted)
                core_v2 = json.dumps({"generated_at": "2026-11-19T12:00:00Z", "rows": 2}).encode("utf-8")
                recs_v2 = json.dumps({"sales_tickets": [{"id": "s1"}, {"id": "s2"}]}).encode("utf-8")
                c_h2, r_h2 = _sha10(core_v2), _sha10(recs_v2)
                (app / "js" / "seed_core.json").write_bytes(core_v2)
                (app / "js" / "seed_records.json").write_bytes(recs_v2)
                (app / "data" / "mfg.db").write_bytes(b"SQLITE-V2")
                (app / "data" / "mfg_snapshot.json").write_bytes(b'{"generated_at":"2026-11-19T12:00:00Z"}')

                seen_sandboxes: list[Path] = []
                calls = 0

                def fake_suite_pass(cwd: Path) -> int:
                    nonlocal calls
                    calls += 1
                    seen_sandboxes.append(cwd)
                    assert (cwd / "build" / "verify_mfg.mjs").is_file()
                    assert (cwd / "css" / "app.css").is_file(), "site app/ overlay must populate suite root"
                    assert not (cwd / "app" / "sw.js").exists(), "app/ prefix must be stripped when overlaying onto suite sandbox"
                    roster_txt = (cwd / "js" / "local_dev_roster.js").read_text(encoding="utf-8")
                    assert "husseinbdeir@bhfirms.com" in roster_txt, f"site empty stub overwrote local_dev_roster.js: {roster_txt!r}"
                    assert (cwd / "js" / "seed_core.json").read_bytes() == core_v2
                    assert (cwd / "js" / "seed_records.json").read_bytes() == recs_v2
                    assert (cwd / "data" / "mfg.db").read_bytes() == b"SQLITE-V2"
                    idx_txt = (cwd / "index.html").read_text(encoding="utf-8")
                    assert f"seed_manifest.js?v=19.6.999&amp;d={c_h2}" in idx_txt, idx_txt
                    man_txt = (cwd / "js" / "seed_manifest.js").read_text(encoding="utf-8")
                    man_obj = rdo.parse_manifest(man_txt)
                    assert man_obj["coreHash"] == c_h2 and man_obj["recordsHash"] == r_h2
                    return 0

                # 1. check-stage suite runs cleanly against candidate seed and leaves stamp; tempdir removed
                rdo._run_node_suite = fake_suite_pass
                rdo.run_desktop_suite_against_new_seed(skip_suite=False)
                assert calls == 1, f"expected 1 suite call, got {calls}"
                assert seen_sandboxes and not seen_sandboxes[-1].exists(), "temporary sandbox must be cleaned up"
                stamp_file = out_dir / "dataonly_suite_stamp.json"
                assert stamp_file.is_file(), "stamp file must be written after pass"
                print("ok   candidate bundle stages new seed + live shell cleanly, writes stamp, cleans temp dir")

                # 2. stage_commit reuses matching stamp without re-running suite and commits updated manifest + index
                head_before = rdo.head_sha()
                rdo.stage_commit("topup v2")
                assert calls == 1, f"expected stamp reuse (calls=1), got {calls}"
                head_v2 = rdo.head_sha()
                assert head_v2 != head_before
                hm_v2 = rdo.head_manifest()
                assert hm_v2["coreHash"] == c_h2 and hm_v2["recordsHash"] == r_h2
                assert f"d={c_h2}".encode("ascii") in rdo.head_blob("app/index.html")
                print("ok   stage_commit reuses valid stamp without re-running suite and commits manifest + index")

                # 3. Changing seed invalidates stamp; suite failure aborts BEFORE git commit and leaves no stamp/tempdir
                core_v3 = json.dumps({"generated_at": "2026-11-20T08:00:00Z", "rows": 3}).encode("utf-8")
                recs_v3 = json.dumps({"sales_tickets": [{"id": "s1"}, {"id": "s2"}, {"id": "s3"}]}).encode("utf-8")
                (app / "js" / "seed_core.json").write_bytes(core_v3)
                (app / "js" / "seed_records.json").write_bytes(recs_v3)
                failed_sandboxes: list[Path] = []

                def fake_suite_fail(cwd: Path) -> int:
                    nonlocal calls
                    calls += 1
                    failed_sandboxes.append(cwd)
                    return 2

                rdo._run_node_suite = fake_suite_fail
                aborted = False
                try:
                    rdo.stage_commit("topup v3 should abort")
                except SystemExit as exc:
                    aborted = "failed with exit 2" in str(exc)
                assert aborted, "failing suite must raise SystemExit"
                assert calls == 2, f"changed seed must invalidate stamp and invoke suite (calls=2), got {calls}"
                assert failed_sandboxes and not failed_sandboxes[-1].exists(), "failing run must clean up temp dir"
                assert rdo.head_sha() == head_v2, "failing suite must abort BEFORE committing to git"
                assert not _git(site, "diff", "--cached", "--name-only"), "failing suite must leave index clean"
                print("ok   changed seed invalidates stamp, failing suite aborts before commit & cleans temp dir")

                # 4. --skip-suite bypasses suite on emergency override
                rdo.stage_commit("topup v3 skip suite", skip_suite=True)
                assert calls == 2, f"skip_suite=True must not invoke suite (calls=2), got {calls}"
                assert rdo.head_sha() != head_v2
                print("ok   --skip-suite emergency bypass allows commit without invoking suite")

                # 4a. A commit hook that refuses (this PC's hooks run the repository's own after theirs): no release commit
                refusing = site / ".git" / "hooks" / "pre-commit"
                refusing.parent.mkdir(exist_ok=True)
                refusing.write_bytes(b"#!/bin/sh\necho refused by the hook >&2\nexit 1\n")
                refusing.chmod(0o755)
                (app / "js" / "seed_core.json").write_bytes(core_v3.replace(b'"rows": 3', b'"rows": 4'))
                head_v3, said = rdo.head_sha(), io.StringIO()
                hook_abort = ""
                with contextlib.redirect_stdout(said):
                    try:
                        rdo.stage_commit("topup v4, refused", skip_suite=True)
                    except SystemExit as exc:
                        hook_abort = str(exc)
                assert "commit failed" in hook_abort and "refused by the hook" in said.getvalue(), (hook_abort, said.getvalue()[-300:])
                assert rdo.head_sha() == head_v3, "a refused commit leaves HEAD where it was"
                refusing.unlink()
                _git(site, "reset", "-q")
                rdo.stage_commit("topup v4, the hook lets it through", skip_suite=True)
                assert rdo.head_sha() != head_v3
                bare = base / "push-target.git"
                subprocess.run(["git", "init", "-q", "--bare", str(bare)], check=True)
                push = ["push", "-q", str(bare), "HEAD:refs/heads/x"]
                refusing = refusing.with_name("pre-push")
                refusing.write_bytes(b"#!/bin/sh\necho refused by the hook >&2\nexit 1\n")
                refusing.chmod(0o755)
                r = rdo.git(push, check=False)
                assert r.returncode != 0 and "refused by the hook" in r.stderr and not _git(bare, "for-each-ref"), (r.returncode, r.stderr[-300:])
                refusing.unlink()
                assert rdo.git(push, check=False).returncode == 0 and _git(bare, "rev-parse", "refs/heads/x") == rdo.head_sha()
                print("ok   a commit hook that refuses stops the release commit, HEAD unchanged, and a push hook its push; once they agree the same top-up is committed and pushed")

                # 4b. SEED_RELEASE_GATES wiring + real seed-gate execution, stamp reuse, and abort-before-commit
                import sync_app as sa  # noqa: E402
                assert len(sa.SEED_RELEASE_GATES) >= 7
                assert set(sa.SEED_RELEASE_GATES) <= set(sa.RELEASE_GATES)
                assert tuple(sa.SEED_RELEASE_GATES) == tuple(rdo.DEFAULT_SEED_RELEASE_GATES)
                assert ("isabi-app", "build/verify_insp_return_and_compound_nav.mjs", "node") in sa.SEED_RELEASE_GATES
                print("ok   sync_app.SEED_RELEASE_GATES matches release_data_only.DEFAULT_SEED_RELEASE_GATES (subset of RELEASE_GATES)")
                for rel, split in (("js/app.js", False), ("js/i18n.js", True), ("js/i18n.js", False),
                                   ("js/i18n_ar.js", True), ("js/i18n_fr.js", True), ("js/sub/x.js", False)):
                    src_b = f"// {rel} {split}\n".encode("utf-8")
                    assert rdo._synced_js_header(rel, src_b, split_i18n=split) == sa.expected_synced_js_header(
                        rel, src_b, split_i18n=split
                    ), (rel, split)
                print("ok   release_data_only._synced_js_header equals sync_app.expected_synced_js_header (6 cases)")

                sg_site, sg_app, sg_out = _seed_pair_repos(base / "sg")
                (sg_site / "build").mkdir(parents=True, exist_ok=True)
                (sg_site / "build" / "sync_app.py").write_text(
                    "SEED_RELEASE_GATES = [\n"
                    "    ('isabi-app', 'build/verify_public_names.py', 'python'),\n"
                    "    ('isabi-app', 'build/verify_insp_return_and_compound_nav.mjs', 'node'),\n"
                    "]\n",
                    encoding="utf-8",
                )
                # Since v19.6.525 the synced bundle ships minified JS (sync header + body) and a split i18n.js
                # (i18n_ar.js / i18n_fr.js); verify_mfg.mjs must test that bundle, the seed gates isabi-app's source JS.
                sg_app_src = b"(function () {\n  function normTicketNo(t) {\n    return t;\n  }\n  function ticketExists() {}\n})();\n"
                sg_i18n_src = b"(function () {\n  const DICT = {\n    en: {},\n    ar: {},\n    fr: {}\n  };\n})();\n"
                hdr = sa.expected_synced_js_header
                (sg_app / "js" / "app.js").write_bytes(sg_app_src)
                (sg_app / "js" / "i18n.js").write_bytes(sg_i18n_src)
                sg_app_shipped = hdr("js/app.js", sg_app_src) + b"function normTicketNo(t){return t}function ticketExists(){}\n"
                (sg_site / "app" / "js" / "app.js").write_bytes(sg_app_shipped)
                (sg_site / "app" / "js" / "i18n.js").write_bytes(
                    hdr("js/i18n.js", sg_i18n_src, split_i18n=True) + b"const DICT={en:{}};\n"
                )
                (sg_site / "app" / "js" / "i18n_ar.js").write_bytes(hdr("js/i18n_ar.js", sg_i18n_src) + b"registerLocale('ar',{});\n")
                # The hashed twins the shipped index.html loads (__MFG_ASSET_MAP): the app's must carry the source
                # for the seed gates (removed, the page never started: 2026-12-11 top-up), a split locale's goes.
                (sg_site / "app" / "js" / "app.abcdef0123.js").write_bytes(sg_app_shipped)
                (sg_site / "app" / "js" / "i18n_ar.abcdef0123.js").write_bytes((sg_site / "app" / "js" / "i18n_ar.js").read_bytes())
                (sg_site / "app" / "js" / "i18n_fr.js").write_bytes(hdr("js/i18n_fr.js", sg_i18n_src) + b"registerLocale('fr',{});\n")
                _git(sg_site, "add", "build/sync_app.py", "app/js")
                _git(sg_site, "commit", "-q", "-m", "commit sync_app SEED_RELEASE_GATES")
                sg_log = base / "sg_gate_calls.log"
                (sg_app / "build" / "verify_public_names.py").write_text(
                    "import hashlib, json, os, pathlib, sys\n"
                    "assert os.environ.get('ISABI_APP_SRC') == os.getcwd(), (os.environ.get('ISABI_APP_SRC'), os.getcwd())\n"
                    "assert 'ISABI_ROOT' not in os.environ and 'ISABI_NAMES_REQUIRE_REPO' not in os.environ\n"
                    "src = pathlib.Path('js/app.js').read_text(encoding='utf-8')\n"
                    "assert '\\n  function normTicketNo(' in src, 'seed gates must read isabi-app source js/app.js, not the minified bundle'\n"
                    "assert 'WT-ONLY' not in src, 'seed gates must read the committed source, not the isabi-app working tree'\n"
                    "assert 'const DICT = {' in pathlib.Path('js/i18n.js').read_text(encoding='utf-8'), 'seed gates must read source i18n.js'\n"
                    "assert not pathlib.Path('js/i18n_ar.js').exists() and not pathlib.Path('js/i18n_fr.js').exists(), 'bundle-only split locale files must be removed for seed gates'\n"
                    "tw = pathlib.Path('js/app.abcdef0123.js')\n"
                    "assert tw.is_file() and '\\n  function normTicketNo(' in tw.read_text(encoding='utf-8'), 'the hashed twin the page loads must carry the source, not vanish'\n"
                    "assert not pathlib.Path('js/i18n_ar.abcdef0123.js').exists(), 'a split locale twin is bundle-only and goes'\n"
                    "roster = pathlib.Path('js/local_dev_roster.js').read_text(encoding='utf-8')\n"
                    "assert 'wt-only-roster-marker' in roster, 'the staged working-tree dev roster must survive the source restore'\n"
                    "core_h = hashlib.sha256(pathlib.Path('js/seed_core.json').read_bytes()).hexdigest()[:10]\n"
                    "assert core_h in pathlib.Path('js/seed_manifest.js').read_text(encoding='utf-8'), 'candidate manifest must stay staged'\n"
                    "core = json.loads(pathlib.Path('js/seed_core.json').read_text(encoding='utf-8'))\n"
                    "with open(os.environ['TEST_SG_LOG'], 'a', encoding='utf-8') as fh:\n"
                    "    fh.write(f'py:{core[\"rows\"]}\\n')\n"
                    "print('PASS: stub public names')\n",
                    encoding="utf-8",
                )
                (sg_app / "build" / "verify_insp_return_and_compound_nav.mjs").write_text(
                    "import fs from 'node:fs';\n"
                    "if (process.env.ISABI_APP_SRC !== process.cwd()) process.exit(2);\n"
                    "if ('ISABI_ROOT' in process.env || 'ISABI_NAMES_REQUIRE_REPO' in process.env) process.exit(3);\n"
                    "const core = JSON.parse(fs.readFileSync('js/seed_core.json', 'utf8'));\n"
                    "fs.appendFileSync(process.env.TEST_SG_LOG, `mjs:${core.rows}\\n`);\n"
                    "if (core.rows === 99) { console.error('FAIL: row-0 shift regression'); process.exit(1); }\n"
                    "console.log('PASS: stub insp return');\n",
                    encoding="utf-8",
                )
                _git(sg_app, "add", "-A")
                _git(sg_app, "commit", "-q", "-m", "add seed gate stubs")

                sg_c2 = json.dumps({"generated_at": "2026-11-20T09:00:00Z", "rows": 2}).encode("utf-8")
                sg_r2 = json.dumps({"sales_tickets": [{"id": "s1"}, {"id": "s2"}]}).encode("utf-8")
                (sg_app / "js" / "seed_core.json").write_bytes(sg_c2)
                (sg_app / "js" / "seed_records.json").write_bytes(sg_r2)
                # Working-tree-only edits in isabi-app: the dev roster is staged from the working tree on purpose,
                # while app.js must come from the commit the stamp records, never from the working tree.
                (sg_app / "js" / "local_dev_roster.js").write_bytes(
                    b'window.__ISABI_LOCAL_DEV_USERS = [{"email":"wt-only-roster-marker@isabi.invalid"}];\n'
                )
                (sg_app / "js" / "app.js").write_bytes(b"// WT-ONLY\n")
                # A clone that converts line endings on checkout (no local core.autocrlf=false) must still match the
                # shipped headers, which hash the LF source.
                _git(sg_app, "config", "core.autocrlf", "true")
                _git(sg_site, "config", "core.autocrlf", "true")

                rdo.ISABI = sg_site
                rdo.ISABI_APP = sg_app
                rdo.mods = lambda: (types.SimpleNamespace(OUT_DIR=sg_out), None)
                rdo.git = lambda args, cwd=sg_site, text=True, input_bytes=None, check=True: subprocess.run(
                    [GIT, *args],
                    cwd=str(sg_site if cwd == orig_isabi else cwd),
                    capture_output=True,
                    text=text if input_bytes is None else False,
                    input=input_bytes,
                    check=check,
                )
                sg_suite_calls = 0

                def sg_suite_pass(cwd: Path) -> int:
                    nonlocal sg_suite_calls
                    sg_suite_calls += 1
                    shipped = (cwd / "js" / "app.js").read_text(encoding="utf-8")
                    assert shipped.startswith("/* isabi-sync sha256:"), "verify_mfg.mjs must test the shipped (synced) bundle"
                    assert (cwd / "js" / "i18n_ar.js").is_file(), "verify_mfg.mjs must see the split locale files"
                    return 0

                rdo._run_node_suite = sg_suite_pass
                os.environ["TEST_SG_LOG"] = str(sg_log)
                try:
                    rdo.run_desktop_suite_against_new_seed(skip_suite=False)
                    assert sg_suite_calls == 1
                    assert sg_log.read_text(encoding="utf-8").splitlines() == ["py:2", "mjs:2"]
                    sg_stamp = json.loads((sg_out / "dataonly_suite_stamp.json").read_text(encoding="utf-8"))
                    assert sg_stamp.get("seedGates") == [
                        "isabi-app:build/verify_public_names.py",
                        "isabi-app:build/verify_insp_return_and_compound_nav.mjs",
                    ]
                    # Stamp reuse skips both verify_mfg.mjs and seed gates
                    rdo.stage_commit("topup sg v2")
                    assert sg_suite_calls == 1
                    assert sg_log.read_text(encoding="utf-8").splitlines() == ["py:2", "mjs:2"]
                    sg_head_v2 = rdo.head_sha()

                    # Seed gate failure aborts BEFORE commit and keeps index clean
                    sg_c99 = json.dumps({"generated_at": "2026-11-20T10:00:00Z", "rows": 99}).encode("utf-8")
                    (sg_app / "js" / "seed_core.json").write_bytes(sg_c99)
                    sg_aborted = False
                    with contextlib.redirect_stderr(io.StringIO()):
                        try:
                            rdo.stage_commit("topup sg fail")
                        except SystemExit as exc:
                            sg_aborted = "verify_insp_return_and_compound_nav.mjs failed with exit 1" in str(exc)
                    assert sg_aborted, "failing seed release gate must abort stage_commit"
                    assert sg_suite_calls == 2
                    assert sg_log.read_text(encoding="utf-8").splitlines() == ["py:2", "mjs:2", "py:99", "mjs:99"]
                    assert rdo.head_sha() == sg_head_v2, "failing seed gate must abort BEFORE commit"
                    assert not _git(sg_site, "diff", "--cached", "--name-only"), "failing seed gate must leave index clean"
                    print("ok   seed release gates run inside isolated candidate sandbox, stamp-cache on pass, and abort before commit on fail")
                    print("ok   verify_mfg.mjs tests the shipped minified bundle; seed gates read isabi-app committed source JS (split locale files dropped, candidate manifest + working-tree dev roster kept)")

                    # isabi-app source that is not the shipped bundle (a JS commit not yet released): stop before the
                    # suite, run no seed gate, commit nothing.
                    (sg_app / "js" / "app.js").write_bytes(sg_app_src.replace(b"return t;", b"return String(t);"))
                    _git(sg_app, "add", "js/app.js")
                    _git(sg_app, "commit", "-q", "-m", "unreleased js change")
                    sg_c3 = json.dumps({"generated_at": "2026-11-20T11:00:00Z", "rows": 3}).encode("utf-8")
                    (sg_app / "js" / "seed_core.json").write_bytes(sg_c3)
                    sg_mismatch = ""
                    try:
                        rdo.stage_commit("topup sg unreleased js")
                    except SystemExit as exc:
                        sg_mismatch = str(exc)
                    assert "is not the source of the shipped app/js bundle" in sg_mismatch, sg_mismatch
                    assert "js/app.js (shipped from other source)" in sg_mismatch, sg_mismatch
                    assert sg_suite_calls == 2, "a bundle/source mismatch must stop before the desktop suite"
                    assert len(sg_log.read_text(encoding="utf-8").splitlines()) == 4, "a mismatch must run no seed gate"
                    assert rdo.head_sha() == sg_head_v2, "a mismatch must abort BEFORE commit"
                    assert not _git(sg_site, "diff", "--cached", "--name-only"), "a mismatch must leave the index clean"
                    (sg_app / "js" / "app.js").write_bytes(sg_app_src)
                    _git(sg_app, "add", "js/app.js")
                    _git(sg_app, "commit", "-q", "-m", "back to the shipped source")

                    # A JS file committed in isabi-app but never shipped: the sandbox holds it as a source copy, so
                    # only the isabi archive itself can show it is not live.
                    (sg_app / "js" / "extra.js").write_bytes(b"// a rule not yet released\n")
                    _git(sg_app, "add", "js/extra.js")
                    _git(sg_app, "commit", "-q", "-m", "unreleased new js file")
                    sg_extra = ""
                    try:
                        rdo.stage_commit("topup sg unshipped file")
                    except SystemExit as exc:
                        sg_extra = str(exc)
                    assert "js/extra.js (in isabi-app, not shipped)" in sg_extra, sg_extra
                    assert sg_suite_calls == 2, "an unshipped source file must stop before the desktop suite"
                    assert len(sg_log.read_text(encoding="utf-8").splitlines()) == 4, "an unshipped file must run no seed gate"
                    assert rdo.head_sha() == sg_head_v2, "an unshipped file must abort BEFORE commit"
                    _git(sg_app, "rm", "-q", "js/extra.js")
                    _git(sg_app, "commit", "-q", "-m", "drop the unreleased file")
                    # Content-hashed twins in shipped app/js/ pass when byte-equal to canonical and fail on mismatch
                    canon_body = _git(sg_site, "show", f"{sg_head_v2}:app/js/app.js")
                    rdo._check_bundle_from_app_source(
                        {
                            "js/app.js": sg_app_src,
                            "js/app.0123456789.js": sg_app_src,
                            "js/i18n.js": b"// i18n\n",
                        },
                        {"js/app.js": sg_app_src, "js/i18n.js": b"// i18n\n"},
                        "0" * 40,
                    )
                    bad_twin_msg = ""
                    try:
                        rdo._check_bundle_from_app_source(
                            {"js/app.js": sg_app_src, "js/app.0123456789.js": b"// stale\n", "js/i18n.js": b"// i18n\n"},
                            {"js/app.js": sg_app_src, "js/i18n.js": b"// i18n\n"},
                            "0" * 40,
                        )
                    except SystemExit as exc:
                        bad_twin_msg = str(exc)
                    assert "hashed twin differs from js/app.js" in bad_twin_msg, bad_twin_msg
                    print("ok   isabi-app source that is not the shipped bundle (changed or unshipped file) stops before the suite, runs no seed gate, commits nothing")
                finally:
                    os.environ.pop("TEST_SG_LOG", None)

                # 5. --wait-lock CLI validation
                a_up = rdo.parse_cli_args(["upload", "--wait-lock"])
                assert a_up.eff_wait_lock == 540 and a_up.poll_lock == 12, a_up
                a_custom = rdo.parse_cli_args(["upload", "--wait-lock", "120", "--poll-lock", "10", "--holder", "topup"])
                assert a_custom.eff_wait_lock == 120 and a_custom.poll_lock == 10 and a_custom.holder == "topup", a_custom
                a_stage = rdo.parse_cli_args(["wait-lock"])
                assert a_stage.eff_wait_lock == 540 and a_stage.poll_lock == 12, a_stage
                for bad_argv in (
                    ["status", "--wait-lock"],
                    ["commit", "--wait-lock"],
                    ["upload", "--no-release-lock", "--wait-lock"],
                    ["wait-lock", "--no-release-lock"],
                    ["upload", "--wait-lock", "-1"],
                    ["upload", "--wait-lock", "4000"],
                    ["upload", "--poll-lock", "0"],
                ):
                    got_exit = None
                    with contextlib.redirect_stderr(io.StringIO()):
                        try:
                            rdo.parse_cli_args(bad_argv)
                        except SystemExit as exc:
                            got_exit = exc.code
                    assert got_exit == 2, f"expected exit 2 for {bad_argv!r}, got {got_exit}"
                print("ok   --wait-lock CLI flags parse defaults/custom windows and reject invalid combinations")

                # 6. Offline bare-repo wait-lock polling against both current release_lock and simulated legacy signature
                _run_wait_lock_tests(check_bypass_subprocess=True)

                # 7. stage_r2 writes both immutable content-addressed keys and unversioned latest pointers across core/records/industries
                r2_puts: list[str] = []
                r2_meta_path = base / "r2_stage_meta.json"
                (sg_app / "js" / "seed_core.json").write_bytes(sg_c2)
                r2_hm = rdo.head_manifest()
                r2_ind = json.dumps({"trd": [{"id": "t1"}]}).encode("utf-8")
                (sg_app / "js" / "seed_industries.json").write_bytes(r2_ind)
                r2_hm["industriesHash"] = _sha10(r2_ind)
                r2_hm["apiIndustries"] = f"./api/seed/industries?d={r2_hm['industriesHash']}"
                (sg_site / "app" / "js" / "seed_manifest.js").write_text(
                    "(typeof self!=='undefined'?self:window).__MFG_SEED_MANIFEST=" + json.dumps(r2_hm) + ";\n",
                    encoding="utf-8",
                )
                _git(sg_site, "add", "app/js/seed_manifest.js")
                _git(sg_site, "commit", "-q", "-m", "add industriesHash to manifest")

                def _r2_load_meta():
                    if r2_meta_path.is_file():
                        return json.loads(r2_meta_path.read_text(encoding="utf-8"))
                    return {}

                def _r2_save_meta(m):
                    r2_meta_path.write_text(json.dumps(m), encoding="utf-8")

                def _r2_wrangler(args, _env, check=True):
                    if args[:3] == ["r2", "object", "put"]:
                        r2_puts.append(args[3])
                    return subprocess.CompletedProcess(["wrangler", *args], 0, stdout="ok", stderr="")

                fake_d = types.SimpleNamespace(
                    build_env=lambda: {},
                    ensure_logged_in=lambda _env: (True, "acct"),
                    load_edge_meta=_r2_load_meta,
                    save_edge_meta=_r2_save_meta,
                    run_wrangler=_r2_wrangler,
                )
                rdo.mods = lambda: (types.SimpleNamespace(OUT_DIR=out_dir), fake_d)
                rdo.live_manifest = lambda: rdo.head_manifest()   # (a hand-made commit that names a new industries seed: not a lane release)
                with contextlib.redirect_stdout(io.StringIO()):
                    rdo.stage_r2()
                expected_puts = {
                    f"isabi-vault/seeds/seed_core.{r2_hm['coreHash']}.json",
                    "isabi-vault/seeds/seed_core.json",
                    f"isabi-vault/seeds/seed_records.{r2_hm['recordsHash']}.json",
                    "isabi-vault/seeds/seed_records.json",
                    f"isabi-vault/seeds/seed_industries.{r2_hm['industriesHash']}.json",
                    "isabi-vault/seeds/seed_industries.json",
                }
                assert set(r2_puts) == expected_puts, f"expected {expected_puts}, got {r2_puts}"
                saved_meta = _r2_load_meta()
                assert (saved_meta.get("r2_versioned_seed_shas") or {}).get("core") == [r2_hm["coreHash"]], saved_meta
                r2_puts.clear()
                with contextlib.redirect_stdout(io.StringIO()):
                    rdo.stage_r2()
                assert r2_puts == [], f"second stage_r2 should be idempotent, got {r2_puts}"
                print("ok   release_data_only stage_r2 uploads both content-addressed and latest R2 keys idempotently")

                # 8. append_release_status_note sanitizes bare #ids, em-dashes, arrows, preserves CRLF, and dedupes
                ref_md = base / "ISABICommandReleasesReference.md"
                ref_md.write_bytes(
                    b"# Log\r\n\r\n## v19.6.504 onward\r\n\r\n- **v19.6.510 Test (`abc` / `def`, 2026-12-02):** Body\r\n"
                )
                assert rdo.append_release_status_note(
                    "Top-up \u2014 pushed #bareId \u2192 #keptModal:conditional",
                    log_path=ref_md,
                    date_str="2026-12-03",
                )
                assert rdo.append_release_status_note(
                    "Top-up \u2014 pushed #bareId \u2192 #keptModal:conditional",
                    log_path=ref_md,
                    date_str="2026-12-03",
                )
                raw_ref = ref_md.read_bytes()
                assert b"\r\n" in raw_ref and raw_ref.count(b"\n") == raw_ref.count(b"\r\n")
                txt_ref = raw_ref.decode("utf-8")
                assert txt_ref.count("*Status 2026-12-03:") == 1
                assert "#bareId" not in txt_ref and "bareId" in txt_ref and "#keptModal:conditional" in txt_ref
                assert "\u2014" not in txt_ref and "\u2192" not in txt_ref
                print("ok   release_data_only --log-note sanitizes, preserves CRLF, and deduplicates")
        finally:
            rdo.ISABI = orig_isabi
            rdo.ISABI_APP = orig_app
            rdo.mods = orig_mods
            rdo._run_node_suite = orig_run
            rdo.git = orig_git
            rdo.live_manifest = orig_live
        assert dict(os.environ) == env_before and _hook_settings(ISABI_ROOT) == hooks_before, "the gate leaves this checkout's hooks and the environment as they were"
    finally:
        for k, v in saved_env.items():
            if v is not None:
                os.environ[k] = v

    print("PASS: verify_release_data_only.py")


def main() -> None:
    ap = argparse.ArgumentParser(description="Verify build/release_data_only.py desktop suite gate.")
    ap.add_argument("--dry", action="store_true", help="Report planned checks without executing temp repo writes")
    ap.add_argument("--wait-only-selftest", action="store_true", help=argparse.SUPPRESS)
    a = ap.parse_args()
    if a.dry:
        print("DRY RUN: verify_release_data_only.py would verify stamp creation, reuse, invalidation, abort-before-commit, and --skip-suite.")
        return
    run_tests(wait_only=a.wait_only_selftest)


if __name__ == "__main__":
    main()
