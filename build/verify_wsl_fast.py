"""Gate: build/_wsl_fast.py (Windows-to-WSL2 runner helper & lifecycle cleanup).

Run: python build/verify_wsl_fast.py          (the live sections only when these files have not passed them on this PC)
     python build/verify_wsl_fast.py --live   (the live sections in any case)

In sync_app.py RELEASE_GATES (owner 2026-12-05, "fix the known gaps": it used to be run by hand only, after a change to
the WSL helper). Sections 1 to 3 and the stamp checks run everywhere, in a second or two. The live sections (4 to 6:
THEO-Linux itself, about 2 minutes on the THEO PC) need Windows with THEO-Linux, and they run once per content of the
files they test (LIVE_WATCHED, and the THEO-Linux ready stamp) on each PC: the first sync or hand run after any of them
changed runs them, and a pass is recorded in ~/.theo/isabi-wsl-fast-live.json (ISABI_WSL_FAST_LIVE_STAMP). Tooling
changes land on main outside the release line, so this is how each release PC tries a new helper before it relies on it.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import io
import json
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import time

sys.stdout.reconfigure(encoding="utf-8")
BUILD = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(BUILD))

import _wsl_fast as WF  # noqa: E402

RESULTS: list[tuple[bool, str]] = []

LIVE_FLAG = "--live"
LIVE_STAMP_ENV = "ISABI_WSL_FAST_LIVE_STAMP"
LIVE_KEEP = 20
# What the live sections test: the helper, this gate, and the release scripts whose WSL2 merge paths section 6 runs
# (with the modules release_batch.py imports).
LIVE_WATCHED = ("_wsl_fast.py", "verify_wsl_fast.py", "release_batch.py", "release_lock.py", "_browser_lanes.py",
                "gates_set_aside.py")


def check(ok: bool, name: str) -> None:
    RESULTS.append((bool(ok), name))
    print(f"[{'PASS' if ok else 'FAIL'}] {name}")


def live_key(build_dir: pathlib.Path = BUILD, home_dir: pathlib.Path | None = None) -> str:
    """The content the live sections vouch for: LIVE_WATCHED (line endings ignored) and the THEO-Linux ready stamp."""
    h = hashlib.sha256()
    for name in LIVE_WATCHED:
        try:
            data = (build_dir / name).read_bytes().replace(b"\r\n", b"\n")
        except OSError:
            data = b"<missing>"
        h.update(name.encode("utf-8") + b"\0" + hashlib.sha256(data).digest())
    try:
        ready = (WF._effective_home(home_dir) / ".theo" / "wsl" / "theo-linux-ready.json").read_bytes()
    except OSError:
        ready = b"<missing>"
    h.update(b"theo-linux-ready\0" + hashlib.sha256(ready).digest())
    return h.hexdigest()[:32]


def _live_stamp_path() -> pathlib.Path:
    raw = (os.environ.get(LIVE_STAMP_ENV) or "").strip()
    return pathlib.Path(raw) if raw else pathlib.Path.home() / ".theo" / "isabi-wsl-fast-live.json"


def _read_live_stamps() -> dict:
    try:
        doc = json.loads(_live_stamp_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    passes = doc.get("passes") if isinstance(doc, dict) else None
    return {k: v for k, v in passes.items() if isinstance(v, dict)} if isinstance(passes, dict) else {}


def live_passed(key: str) -> dict | None:
    """The recorded live pass of exactly this content on this PC, or None."""
    return _read_live_stamps().get(key) if key else None


def record_live_pass(key: str, checks: int) -> None:
    """Keep the newest LIVE_KEEP passes; written whole and swapped in, so a reader never sees half a file."""
    passes = _read_live_stamps()
    passes.pop(key, None)
    passes[key] = {"at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "checks": int(checks)}
    passes = dict(list(passes.items())[-LIVE_KEEP:])
    path = _live_stamp_path()
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
        tmp.write_text(json.dumps({"v": 1, "passes": passes}, indent=1) + "\n", encoding="utf-8")
        os.replace(tmp, path)
    except OSError as exc:
        print(f"WARN: the live pass could not be recorded ({exc}); the live sections run again next time")


def _test_live_stamps() -> None:
    """The once-per-content rule of the live sections (no WSL2 needed; runs everywhere)."""
    saved = os.environ.get(LIVE_STAMP_ENV)
    with tempfile.TemporaryDirectory(prefix="wsl-fast-stamp-") as td:
        tdp = pathlib.Path(td)
        bdir = tdp / "build"
        bdir.mkdir()
        for name in LIVE_WATCHED:
            (bdir / name).write_bytes(b"line one\nline two\n")
        home = tdp / "home"
        k1 = live_key(bdir, home)
        (bdir / "release_batch.py").write_bytes(b"line one\r\nline two\r\n")
        k_crlf = live_key(bdir, home)
        (bdir / "_wsl_fast.py").write_bytes(b"line one\nline 2\n")
        k2 = live_key(bdir, home)
        (home / ".theo" / "wsl").mkdir(parents=True)
        (home / ".theo" / "wsl" / "theo-linux-ready.json").write_text('{"schemaVersion": 2}', encoding="utf-8")
        k3 = live_key(bdir, home)
        check(len({k1, k2, k3}) == 3 and k_crlf == k1,
              "live key: a change to a watched file or to the THEO-Linux stamp is a new key; line endings are not")
        try:
            os.environ[LIVE_STAMP_ENV] = str(tdp / "stamps.json")
            none_before = live_passed(k1) is None
            record_live_pass(k1, 43)
            got = live_passed(k1) or {}
            check(none_before and got.get("checks") == 43 and str(got.get("at", "")).endswith("Z") and live_passed(k2) is None
                  and live_passed("") is None,
                  "a live pass is recorded for its key only, with the time and the number of checks")
            for i in range(LIVE_KEEP + 3):
                record_live_pass(f"k{i:02d}", i)
            kept = _read_live_stamps()
            check(len(kept) == LIVE_KEEP and f"k{LIVE_KEEP + 2:02d}" in kept and live_passed(k1) is None,
                  f"the record keeps the newest {LIVE_KEEP} passes")
            (tdp / "stamps.json").write_text("{not json", encoding="utf-8")
            unreadable = live_passed(f"k{LIVE_KEEP + 2:02d}") is None
            record_live_pass(k3, 7)
            check(unreadable and (live_passed(k3) or {}).get("checks") == 7,
                  "an unreadable record counts as no pass (the live sections run) and is written afresh")
        finally:
            if saved is None:
                os.environ.pop(LIVE_STAMP_ENV, None)
            else:
                os.environ[LIVE_STAMP_ENV] = saved
    ignored = subprocess.run(["git", "check-ignore", "-q", f"build/_wsl_probe_tmp_{os.getpid()}/probe_run.py"],
                             cwd=str(BUILD.parent), capture_output=True)
    check(ignored.returncode == 0 or not (BUILD.parent / ".git").exists(),
          "the live probe folder is ignored by git, so a sync running this gate never reads its trees as changed")


def main() -> int:
    # 1. Path conversion
    check(
        WF.win_to_wsl_path(r"C:\Users\hbdei\bhfirms\isabi\build\verify_release_lead.py")
        == "/mnt/c/Users/hbdei/bhfirms/isabi/build/verify_release_lead.py",
        "win_to_wsl_path converts drive path to /mnt/<drive>/...",
    )
    check(
        WF.win_to_wsl_path(r"\\?\D:\tmp\test.py") == "/mnt/d/tmp/test.py",
        "win_to_wsl_path strips extended \\\\?\\ prefix",
    )
    check(WF.win_to_wsl_path(r"\\server\share\file.py") is None, "win_to_wsl_path returns None for UNC paths")

    # 1a. _relay: text destination keeps a UTF-8 character split across two reads; no destination drains to EOF
    class _Chunks:
        def __init__(self, parts: list[bytes]) -> None:
            self.parts = list(parts)

        def read1(self, _n: int) -> bytes:
            return self.parts.pop(0) if self.parts else b""

    word = "Récapitulatif الملخص\n".encode("utf-8")
    cut = word.index("é".encode("utf-8")) + 1  # inside the two bytes of é
    text_out = io.StringIO()
    WF._relay(_Chunks([word[:cut], word[cut:]]), text_out)
    drained = _Chunks([b"x" * 70000, b"y" * 70000])
    WF._relay(drained, None)
    check(
        text_out.getvalue() == "Récapitulatif الملخص\n" and drained.parts == [],
        "_relay keeps a character split across reads whole (text stream) and drains to EOF with no stream",
    )

    class _FailsAfter(_Chunks):
        def read1(self, n: int) -> bytes:
            if not self.parts:
                raise OSError("pipe broken")
            return super().read1(n)

    err_out = io.StringIO()
    WF._relay(_FailsAfter([b"ab\xc3"]), err_out)

    class _BytesDst:
        def __init__(self) -> None:
            self.buffer = io.BytesIO()
            self.text_writes = 0

        def write(self, _s: str) -> None:
            self.text_writes += 1

        def flush(self) -> None:
            pass

    bytes_dst = _BytesDst()
    WF._relay(_Chunks([b"a\xc3", b"\xa9\r\n"]), bytes_dst)
    check(
        err_out.getvalue() == "ab�" and bytes_dst.buffer.getvalue() == b"a\xc3\xa9\r\n" and bytes_dst.text_writes == 0,
        "_relay keeps decoded text on a read error, and passes bytes through untouched to a stream with .buffer",
    )

    # 1b. Forwarded path variables (opt-in, e.g. ISABI_APP_SRC for verify_browser_lanes.py)
    fwd_keys = ("ISABI_WSLFWD_T1", "ISABI_WSLFWD_T2")
    saved_fwd = {k: os.environ.get(k) for k in fwd_keys}
    try:
        for k in fwd_keys:
            os.environ.pop(k, None)
        check(WF.forwarded_path_env(fwd_keys) == {}, "forwarded_path_env is {} when no named variable is set")
        os.environ["ISABI_WSLFWD_T1"] = r"C:\Users\x y\bhfirms\isabi-app"
        check(
            WF.forwarded_path_env(fwd_keys) == {"ISABI_WSLFWD_T1": "/mnt/c/Users/x y/bhfirms/isabi-app"},
            "forwarded_path_env translates a set drive path and skips unset names",
        )
        check(
            WF.forwarded_path_env("ISABI_WSLFWD_T1") == {"ISABI_WSLFWD_T1": "/mnt/c/Users/x y/bhfirms/isabi-app"},
            "forwarded_path_env takes a bare name like a one-name tuple",
        )
        os.environ["ISABI_WSLFWD_T2"] = r"\\server\share\isabi-app"
        check(WF.forwarded_path_env(fwd_keys) is None, "forwarded_path_env is None when a set path has no WSL form (UNC)")
    finally:
        for k, v in saved_fwd.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    # 2. No-op guards
    check(
        WF.maybe_reexec_in_wsl(__file__, "verify_release_batch") is None,
        "maybe_reexec_in_wsl is a no-op when module_name != __main__",
    )
    old_fast = os.environ.get("THEO_WSL_FAST")
    old_inner = os.environ.get("THEO_WSL_INNER")
    try:
        os.environ["THEO_WSL_FAST"] = "off"
        check(WF.maybe_reexec_in_wsl(__file__, "__main__") is None, "THEO_WSL_FAST=off skips delegation")
        os.environ.pop("THEO_WSL_FAST", None)
        os.environ["THEO_WSL_INNER"] = "1"
        check(WF.maybe_reexec_in_wsl(__file__, "__main__") is None, "THEO_WSL_INNER=1 skips recursion")
    finally:
        if old_fast is None:
            os.environ.pop("THEO_WSL_FAST", None)
        else:
            os.environ["THEO_WSL_FAST"] = old_fast
        if old_inner is None:
            os.environ.pop("THEO_WSL_INNER", None)
        else:
            os.environ["THEO_WSL_INNER"] = old_inner

    # 2b. Offline argv guard: both wsl.exe runners pass --cd /tmp before -- and cd "$RUN_TMP"
    orig_popen = WF.subprocess.Popen
    orig_which = WF.shutil.which
    orig_ready = WF.is_theo_linux_ready
    orig_platform = WF.sys.platform
    old_fast2b = os.environ.get("THEO_WSL_FAST")
    old_inner2b = os.environ.get("THEO_WSL_INNER")
    seen_argvs: list[list[str]] = []

    class _FakeProc:
        def __init__(self, cmd: list[str], **_kw) -> None:
            seen_argvs.append(list(cmd))
            self.stdin = io.BytesIO()
            is_json_worker = any("theo-wsl-merge" in str(a) or "--worker" == str(a) for a in cmd)
            self.stdout = io.BytesIO(b'{"ok": true}\n' if is_json_worker else b"")
            self.stderr = io.BytesIO(b"")
            self.returncode = 0

        def wait(self, timeout=None) -> int:  # noqa: ARG002
            return 0

        def kill(self) -> None:
            pass

    try:
        os.environ.pop("THEO_WSL_FAST", None)
        os.environ.pop("THEO_WSL_INNER", None)
        WF.subprocess.Popen = _FakeProc  # type: ignore[assignment]
        WF.shutil.which = lambda name: "C:\\Windows\\System32\\wsl.exe" if "wsl" in name else None  # type: ignore[assignment]
        WF.is_theo_linux_ready = lambda _h=None: True  # type: ignore[assignment]
        WF.sys.platform = "win32"
        fake_script = r"C:\theo\fake\verify_wsl_fast.py"
        reexec_rc = None
        try:
            WF.maybe_reexec_in_wsl(fake_script, "__main__")
        except SystemExit as exc:
            reexec_rc = exc.code
        j_mock = WF.run_python_json_in_wsl(fake_script, "--worker", {"ping": 1})
        has_reexec_cd = (
            len(seen_argvs) >= 1
            and "--cd" in seen_argvs[0]
            and "--" in seen_argvs[0]
            and seen_argvs[0].index("--cd") < seen_argvs[0].index("--")
            and seen_argvs[0][seen_argvs[0].index("--cd") + 1] == "/tmp"
            and seen_argvs[0][seen_argvs[0].index("--") + 1] == "bash"
        )
        has_json_cd = (
            len(seen_argvs) >= 2
            and "--cd" in seen_argvs[1]
            and "--" in seen_argvs[1]
            and seen_argvs[1].index("--cd") < seen_argvs[1].index("--")
            and seen_argvs[1][seen_argvs[1].index("--cd") + 1] == "/tmp"
            and seen_argvs[1][seen_argvs[1].index("--") + 1] == "bash"
        )
        check(
            reexec_rc == 0
            and j_mock == {"ok": True}
            and has_reexec_cd
            and has_json_cd
            and 'cd "$RUN_TMP" || exit 194' in WF._WRAPPER_SH
            and 'cd "$RUN_TMP" || exit 194' in WF._JSON_WRAPPER_SH
            and WF._WRAPPER_SH.index("trap cleanup EXIT") < WF._WRAPPER_SH.index('cd "$RUN_TMP" || exit 194')
            and WF._JSON_WRAPPER_SH.index("trap cleanup EXIT") < WF._JSON_WRAPPER_SH.index('cd "$RUN_TMP" || exit 194'),
            "wsl.exe runners pass --cd /tmp before -- and cd into $RUN_TMP after setting trap",
        )
    finally:
        WF.subprocess.Popen = orig_popen  # type: ignore[assignment]
        WF.shutil.which = orig_which  # type: ignore[assignment]
        WF.is_theo_linux_ready = orig_ready  # type: ignore[assignment]
        WF.sys.platform = orig_platform
        if old_fast2b is None:
            os.environ.pop("THEO_WSL_FAST", None)
        else:
            os.environ["THEO_WSL_FAST"] = old_fast2b
        if old_inner2b is None:
            os.environ.pop("THEO_WSL_INNER", None)
        else:
            os.environ["THEO_WSL_INNER"] = old_inner2b

    # 3. Missing / stale stamp behavior (graceful fallback vs require exit)
    with tempfile.TemporaryDirectory(prefix="wsl-fast-home-") as td:
        fake_home = pathlib.Path(td)
        check(not WF.is_theo_linux_ready(fake_home), "is_theo_linux_ready false on empty home")
        wsl_dir = fake_home / ".theo" / "wsl"
        (wsl_dir / WF.DISTRO_NAME).mkdir(parents=True)
        (wsl_dir / WF.DISTRO_NAME / "ext4.vhdx").write_bytes(b"vhdx")
        (wsl_dir / "theo-linux-ready.json").write_text(
            json.dumps({"schemaVersion": 1, "distro": WF.DISTRO_NAME}),
            encoding="utf-8",
        )
        check(not WF.is_theo_linux_ready(fake_home), "is_theo_linux_ready false on v1 stamp without Node")
        (wsl_dir / "theo-linux-ready.json").write_text(
            json.dumps({"schemaVersion": WF.MIN_SCHEMA_VERSION, "distro": WF.DISTRO_NAME}),
            encoding="utf-8",
        )
        check(WF.is_theo_linux_ready(fake_home), "is_theo_linux_ready true on v2 stamp")
        (wsl_dir / "theo-linux-ready.json").unlink()
        old_home = os.environ.get("THEO_WSL_HOME")
        old_fast2 = os.environ.get("THEO_WSL_FAST")
        old_inner2 = os.environ.get("THEO_WSL_INNER")
        try:
            os.environ["THEO_WSL_HOME"] = str(fake_home)
            os.environ.pop("THEO_WSL_INNER", None)
            os.environ.pop("THEO_WSL_FAST", None)
            check(
                WF.maybe_reexec_in_wsl(__file__, "__main__", home_dir=fake_home) is None,
                "missing stamp gracefully falls back when THEO_WSL_FAST is unset",
            )
            os.environ["THEO_WSL_FAST"] = "require"
            raised = False
            try:
                WF.maybe_reexec_in_wsl(__file__, "__main__", home_dir=fake_home)
            except SystemExit:
                raised = True
            check(raised == (sys.platform == "win32"), "THEO_WSL_FAST=require exits when THEO-Linux is absent on Windows")
        finally:
            if old_home is None:
                os.environ.pop("THEO_WSL_HOME", None)
            else:
                os.environ["THEO_WSL_HOME"] = old_home
            if old_fast2 is None:
                os.environ.pop("THEO_WSL_FAST", None)
            else:
                os.environ["THEO_WSL_FAST"] = old_fast2
            if old_inner2 is None:
                os.environ.pop("THEO_WSL_INNER", None)
            else:
                os.environ["THEO_WSL_INNER"] = old_inner2

    # 3b. The once-per-content rule of the live sections
    _test_live_stamps()

    # 4. Live WSL2 roundtrip + abrupt kill cleanup when THEO-Linux is present on Windows: once per content (see above)
    can_live = sys.platform == "win32" and WF.is_theo_linux_ready()
    key = live_key() if can_live else ""
    prior = live_passed(key) if (can_live and LIVE_FLAG not in sys.argv[1:]) else None
    run_live = can_live and not prior
    if prior:
        print(f"[SKIP] live sections 4 to 6: these files passed them on this PC at {prior.get('at')} "
              f"({prior.get('checks')} checks); {LIVE_FLAG} runs them again")
    if run_live:
        # Its own folder per run, ignored by git (.gitignore: /build/_wsl_probe_tmp*/): a sync runs this gate beside
        # others that read the trees, and two runs of it must not share files.
        probe_dir = BUILD / f"_wsl_probe_tmp_{os.getpid()}"
        probe_dir.mkdir(exist_ok=True)
        try:
            probe_py = probe_dir / "probe_run.py"
            probe_py.write_text(
                "import getpass, json, os, pathlib, subprocess, sys\n"
                "sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))\n"
                "from _wsl_fast import maybe_reexec_in_wsl\n"
                "maybe_reexec_in_wsl(__file__, __name__)\n"
                "node_v = subprocess.check_output(['node', '--version'], text=True).strip()\n"
                "print(json.dumps({\n"
                "  'platform': sys.platform,\n"
                "  'user': getpass.getuser(),\n"
                "  'node': node_v,\n"
                "  'path': os.environ.get('PATH', ''),\n"
                "  'tmpdir': os.environ.get('TMPDIR', ''),\n"
                "  'cwd': os.getcwd(),\n"
                "  'exists': os.path.isdir(os.environ.get('TMPDIR', '')),\n"
                "}))\n",
                encoding="utf-8",
            )
            env = dict(os.environ, THEO_WSL_FAST="require")
            env.pop("THEO_WSL_INNER", None)
            res = subprocess.run([sys.executable, str(probe_py)], env=env, capture_output=True, text=True, timeout=45)
            check(res.returncode == 0, f"live WSL probe exits 0 ({res.stderr.strip()})")
            info = json.loads(res.stdout.strip().splitlines()[-1])
            check(info["platform"] == "linux", "live probe executes on Linux")
            check(info["user"] == "theo", "live probe runs as unprivileged theo user")
            check(info["node"].startswith("v22."), f"live probe has Node 22 ({info['node']})")
            check("/mnt/" not in info["path"], "live probe excludes Windows /mnt/* from PATH")
            check(info["tmpdir"].startswith("/tmp/theo-wsl-gate.") and info["exists"], "live probe uses /tmp/theo-wsl-gate.*")
            check(info.get("cwd") == info["tmpdir"] and not str(info.get("cwd", "")).startswith("/mnt/"),
                  "live probe starts with CWD inside /tmp/theo-wsl-gate.* (never /mnt/*)")

            chk_clean = subprocess.run(
                ["wsl.exe", "-d", WF.DISTRO_NAME, "-u", "theo", "--cd", "/tmp", "--", "test", "!", "-e", info["tmpdir"]],
                capture_output=True,
                timeout=15,
            )
            check(chk_clean.returncode == 0, "temp dir is removed after normal exit")

            # 4b. forward_path_env: the named path arrives translated; every other Windows variable stays out
            fwd_py = probe_dir / "probe_fwd.py"
            fwd_py.write_text(
                "import json, os, pathlib, sys\n"
                "sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))\n"
                "from _wsl_fast import maybe_reexec_in_wsl\n"
                "maybe_reexec_in_wsl(__file__, __name__, forward_path_env=('ISABI_WSLFWD_T1',))\n"
                "print(json.dumps({'platform': sys.platform, 'fwd': os.environ.get('ISABI_WSLFWD_T1'),\n"
                "                  'other': os.environ.get('ISABI_WSLFWD_T2')}))\n",
                encoding="utf-8",
            )
            env_fwd = dict(env, ISABI_WSLFWD_T1=r"C:\Users\x y\bhfirms\isabi-app", ISABI_WSLFWD_T2=r"C:\not\forwarded")
            res_fwd = subprocess.run([sys.executable, str(fwd_py)], env=env_fwd, capture_output=True, text=True, timeout=45)
            info_fwd = json.loads((res_fwd.stdout.strip().splitlines() or ["{}"])[-1])
            check(
                res_fwd.returncode == 0
                and info_fwd.get("platform") == "linux"
                and info_fwd.get("fwd") == "/mnt/c/Users/x y/bhfirms/isabi-app"
                and info_fwd.get("other") is None,
                f"forward_path_env passes the named path translated into WSL2 and nothing else ({info_fwd})",
            )
            env_unc = dict(env, ISABI_WSLFWD_T1=r"\\server\share\isabi-app")
            env_unc.pop("THEO_WSL_FAST", None)
            res_unc = subprocess.run([sys.executable, str(fwd_py)], env=env_unc, capture_output=True, text=True, timeout=45)
            info_unc = json.loads((res_unc.stdout.strip().splitlines() or ["{}"])[-1])
            check(
                res_unc.returncode == 0 and info_unc.get("platform") == "win32" and info_unc.get("fwd") == r"\\server\share\isabi-app",
                f"a forwarded path with no WSL form runs the gate natively on Windows ({info_unc})",
            )
            env_unc_req = dict(env_unc, THEO_WSL_FAST="require")
            res_unc_req = subprocess.run([sys.executable, str(fwd_py)], env=env_unc_req, capture_output=True, text=True, timeout=45)
            check(
                res_unc_req.returncode != 0 and "no WSL path for ISABI_WSLFWD_T1" in res_unc_req.stderr,
                "THEO_WSL_FAST=require exits when a forwarded path has no WSL form",
            )

            # 4c. The child's output is relayed, never inherited: a caller that kills the gate on a timeout gets
            # its pipes back at once even while wsl.exe lives on (here: a Linux child that ignores SIGTERM).
            hang_marker = f"theo-wsl-hangtest-{os.getpid()}"
            hang_py = probe_dir / "probe_hang.py"
            hang_py.write_text(
                "import pathlib, signal, sys, time\n"
                "sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))\n"
                "from _wsl_fast import maybe_reexec_in_wsl\n"
                "maybe_reexec_in_wsl(__file__, __name__)\n"
                "signal.signal(signal.SIGTERM, signal.SIG_IGN)\n"
                "import os\n"
                "print('relayed-before-hang ' + os.environ.get('TMPDIR', ''), flush=True)\n"
                "time.sleep(25)\n",
                encoding="utf-8",
            )
            t_hang = time.monotonic()
            hang_out = ""
            timed_out = False
            try:
                subprocess.run([sys.executable, str(hang_py), hang_marker], env=env, capture_output=True, text=True, timeout=6)
            except subprocess.TimeoutExpired as exc:
                timed_out = True
                hang_out = exc.stdout.decode("utf-8", "replace") if isinstance(exc.stdout, bytes) else (exc.stdout or "")
            hang_secs = time.monotonic() - t_hang
            # Kill only the Python child: the wrapper then exits through its trap and removes its /tmp folder.
            kill_hang = subprocess.run(["wsl.exe", "-d", WF.DISTRO_NAME, "-u", "theo", "--cd", "/tmp", "--", "pkill", "-KILL", "-f",
                                        f"python3 -u .*{hang_marker}"], capture_output=True, timeout=15)
            check(
                timed_out and hang_secs < 15 and "relayed-before-hang" in hang_out,
                f"a caller's timeout returns at once while the WSL2 child lives on, with its output so far ({hang_secs:.1f}s)",
            )
            hang_tmp = next((ln.split(" ", 1)[1].strip() for ln in hang_out.splitlines()
                             if ln.startswith("relayed-before-hang ")), "")
            hang_clean = False
            end_hang = time.time() + 5
            while hang_tmp.startswith("/tmp/theo-wsl-gate.") and time.time() < end_hang:
                gone = subprocess.run(["wsl.exe", "-d", WF.DISTRO_NAME, "-u", "theo", "--cd", "/tmp", "--", "test", "!", "-e", hang_tmp],
                                      capture_output=True, timeout=10)
                if gone.returncode == 0:
                    hang_clean = True
                    break
                time.sleep(0.25)
            check(kill_hang.returncode == 0 and hang_clean,
                  f"killing the hung child lets the wrapper's trap remove its /tmp folder ({hang_tmp or 'no TMPDIR'})")

            # 4d. Exit code, stdout order (the gate's own unflushed output first) and stderr come back through the relay
            rc_py = probe_dir / "probe_rc.py"
            rc_py.write_text(
                "import pathlib, sys\n"
                "sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))\n"
                "from _wsl_fast import maybe_reexec_in_wsl\n"
                "if sys.platform == 'win32':\n"
                "    print('parent-before')\n"
                "maybe_reexec_in_wsl(__file__, __name__)\n"
                "print('child-out')\n"
                "print('child-err', file=sys.stderr)\n"
                "sys.exit(3)\n",
                encoding="utf-8",
            )
            res_rc = subprocess.run([sys.executable, str(rc_py)], env=env, capture_output=True, text=True, timeout=45)
            so = res_rc.stdout
            check(
                res_rc.returncode == 3
                and "parent-before" in so and "child-out" in so and so.index("parent-before") < so.index("child-out")
                and "child-err" in res_rc.stderr and "child-out" not in res_rc.stderr,
                f"the WSL2 exit code (3), stdout after the gate's own output, and stderr all come back ({res_rc.returncode}, {so!r})",
            )

            # 4e. A gate with no stdout (pythonw, no console) still drains the child: 300 KB of output, no hang
            quiet_py = probe_dir / "probe_quiet.py"
            quiet_py.write_text(
                "import pathlib, sys\n"
                "sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))\n"
                "from _wsl_fast import maybe_reexec_in_wsl\n"
                "if sys.platform == 'win32':\n"
                "    sys.stdout = None\n"
                "    sys.stderr = None\n"
                "maybe_reexec_in_wsl(__file__, __name__)\n"
                "for i in range(3000):\n"
                "    print('x' * 99)\n"
                "    print('y' * 99, file=sys.stderr)\n",
                encoding="utf-8",
            )
            quiet_ok = False
            try:
                res_q = subprocess.run([sys.executable, str(quiet_py)], env=env, capture_output=True, text=True, timeout=40)
                quiet_ok = res_q.returncode == 0 and res_q.stdout == ""
            except subprocess.TimeoutExpired:
                quiet_ok = False
            check(quiet_ok, "a gate without stdout/stderr drains the WSL2 child's output and exits 0 (no hang)")

            # Abrupt Windows kill cleanup test
            marker = f"theo-wsl-killtest-{os.getpid()}"
            sleep_py = probe_dir / "probe_kill.py"
            sleep_py.write_text(
                "import os, pathlib, sys, time\n"
                "sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))\n"
                "from _wsl_fast import maybe_reexec_in_wsl\n"
                "maybe_reexec_in_wsl(__file__, __name__)\n"
                "td = os.environ.get('TMPDIR', '')\n"
                "print(td, flush=True)\n"
                "time.sleep(60)\n",
                encoding="utf-8",
            )
            p = subprocess.Popen(
                [sys.executable, str(sleep_py), marker],
                env=env,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            )
            linux_tmp = ""
            deadline = time.time() + 20
            while time.time() < deadline:
                raw = p.stdout.readline()
                if not raw and p.poll() is not None:
                    break
                line = raw.strip()
                if line.startswith("/tmp/theo-wsl-gate."):
                    linux_tmp = line
                    break
            check(bool(linux_tmp), "kill-test probe printed /tmp/theo-wsl-gate.*")
            p.kill()
            p.wait(timeout=10)
            # Poll up to 3s for Linux pipe EOF watcher + trap cleanup
            cleaned = False
            proc_gone = False
            end_wait = time.time() + 3.5
            while time.time() < end_wait:
                c1 = subprocess.run(
                    ["wsl.exe", "-d", WF.DISTRO_NAME, "-u", "theo", "--cd", "/tmp", "--", "test", "!", "-e", linux_tmp],
                    capture_output=True,
                    timeout=10,
                )
                c2 = subprocess.run(
                    ["wsl.exe", "-d", WF.DISTRO_NAME, "-u", "theo", "--cd", "/tmp", "--", "pgrep", "-f", marker],
                    capture_output=True,
                    timeout=10,
                )
                cleaned = c1.returncode == 0
                proc_gone = c2.returncode != 0
                if cleaned and proc_gone:
                    break
                time.sleep(0.25)
            check(cleaned and proc_gone, "abrupt Windows kill reaps Linux child and /tmp dir within 3s")

            # 5. run_python_json_in_wsl roundtrip, fallback, require, and timeout cleanup
            json_worker = probe_dir / "json_worker.py"
            json_worker.write_text(
                "import json, os, pathlib, sys, time\n"
                "inp = pathlib.Path(sys.argv[2])\n"
                "outp = pathlib.Path(sys.argv[3])\n"
                "doc = json.loads(inp.read_text(encoding='utf-8'))\n"
                "if doc.get('sleep'):\n"
                "    print(os.environ.get('TMPDIR', ''), file=sys.stderr, flush=True)\n"
                "    time.sleep(float(doc['sleep']))\n"
                "outp.write_text(json.dumps({'echo': doc.get('val'), 'platform': sys.platform, 'tmpdir': os.environ.get('TMPDIR', ''), 'cwd': os.getcwd()}), encoding='utf-8')\n",
                encoding="utf-8",
            )
            os.environ["THEO_WSL_FAST"] = "off"
            check(
                WF.run_python_json_in_wsl(json_worker, "--worker", {"val": 1}) is None,
                "run_python_json_in_wsl returns None when THEO_WSL_FAST=off",
            )
            os.environ["THEO_WSL_FAST"] = "require"
            os.environ.pop("THEO_WSL_INNER", None)
            jres = WF.run_python_json_in_wsl(json_worker, "--worker", {"val": "ok-42"}, timeout_s=30)
            check(
                isinstance(jres, dict) and jres.get("echo") == "ok-42" and jres.get("platform") == "linux",
                "run_python_json_in_wsl round-trips JSON payload on Linux",
            )
            jtmp = str((jres or {}).get("tmpdir") or "")
            jcwd = str((jres or {}).get("cwd") or "")
            jclean = subprocess.run(
                ["wsl.exe", "-d", WF.DISTRO_NAME, "-u", "theo", "--cd", "/tmp", "--", "test", "!", "-e", jtmp],
                capture_output=True,
                timeout=15,
            )
            check(jtmp.startswith("/tmp/theo-wsl-merge.") and jclean.returncode == 0, "run_python_json_in_wsl removes /tmp/theo-wsl-merge.* on normal exit")
            check(jcwd == jtmp and not jcwd.startswith("/mnt/"), "run_python_json_in_wsl starts with CWD inside /tmp/theo-wsl-merge.* (never /mnt/*)")

            # Timeout fallback (non-require returns None; require raises SystemExit) and cleans up /tmp
            os.environ.pop("THEO_WSL_FAST", None)
            t_res = WF.run_python_json_in_wsl(json_worker, "--worker", {"sleep": 30}, timeout_s=1)
            check(t_res is None, "run_python_json_in_wsl timeout returns None when not require")
            os.environ["THEO_WSL_FAST"] = "require"
            t_req_raised = False
            try:
                WF.run_python_json_in_wsl(json_worker, "--worker", {"sleep": 30}, timeout_s=1)
            except SystemExit:
                t_req_raised = True
            check(t_req_raised, "run_python_json_in_wsl timeout raises SystemExit under THEO_WSL_FAST=require")
            os.environ.pop("THEO_WSL_FAST", None)

            # 6. release_batch WSL2 merge parity (linked worktree, i18n + sync_app + shell stamp, CLASH, culprit isolation)
            import release_batch as RB  # noqa: E402
            import release_lock as RL  # noqa: E402

            os.environ[RB.BATTERY_HOLD_ENV] = "off"   # a preflight here must never wait for AC on an unplugged laptop

            with tempfile.TemporaryDirectory(prefix="wsl-rb-parity-") as rtd:
                rtmp = pathlib.Path(rtd)
                for bname in ("isabi.git", "isabi-app.git"):
                    subprocess.run(["git", "init", "-q", "--bare", "-b", "main", str(rtmp / bname)], check=True)

                def _git(repo_dir: pathlib.Path, *args: str) -> str:
                    out = subprocess.run(
                        ["git", "-c", "core.autocrlf=false", *args],
                        cwd=str(repo_dir),
                        capture_output=True,
                        text=True,
                        encoding="utf-8",
                        errors="replace",
                        check=True,
                    )
                    return out.stdout.strip()

                def _put(path: pathlib.Path, content: str) -> None:
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_bytes(content.encode("utf-8"))

                seed_site = rtmp / "seed" / "isabi"
                seed_app = rtmp / "seed" / "isabi-app"
                subprocess.run(["git", "clone", "-q", str(rtmp / "isabi.git"), str(seed_site)], check=True)
                subprocess.run(["git", "clone", "-q", str(rtmp / "isabi-app.git"), str(seed_app)], check=True)
                for r in (seed_site, seed_app):
                    _git(r, "config", "user.name", "WSL Gate")
                    _git(r, "config", "user.email", "wsl-gate@example.invalid")

                i_comp = (
                    "import json, pathlib\n"
                    "root = pathlib.Path(__file__).resolve().parent.parent\n"
                    "d = json.loads((root / 'build' / 'i18n_dict.json').read_text(encoding='utf-8'))\n"
                    "(root / 'js' / 'i18n.js').write_text('const D=' + json.dumps(d, sort_keys=True) + ';\\n', encoding='utf-8', newline='\\n')\n"
                )
                i_aud = (
                    "import json, pathlib, sys\n"
                    "d = json.loads((pathlib.Path(__file__).resolve().parent / 'i18n_dict.json').read_text(encoding='utf-8'))\n"
                    "if set(d['ar']) != set(d['fr']): sys.exit(1)\n"
                )
                base_dict = {"ar": {"Save": "حفظ"}, "fr": {"Save": "Enregistrer"}, "noun_plurals": {}, "search_terms": {}}
                _put(seed_app / "sw.js", "const SHELL_CACHE = 'isabi-mfg-v19.6.100';\n")
                _put(seed_app / "index.html", "<script>window.__MFG_SHELL_VER = '19.6.100';</script><script src='js/app.js?v=19.6.100'></script>\n")
                _put(seed_app / "manifest.json", '{"name":"ISABI","start_url":"./?v=19.6.100"}\n')
                _put(seed_app / "js/app.js", "console.log('base');\n")
                _put(seed_app / "server.py", "MIN_SYNC_SHELL_VER = '19.6.95'\n")
                _put(seed_app / "build/build_i18n.py", i_comp)
                _put(seed_app / "build/audit_i18n.py", i_aud)
                _put(seed_app / "build/i18n_engine.js", "const ENGINE = 1;\n")
                _put(seed_app / "build/i18n_dict.json", json.dumps(base_dict, ensure_ascii=False, indent=2) + "\n")
                subprocess.run([sys.executable, str(seed_app / "build/build_i18n.py")], cwd=str(seed_app), check=True)

                _put(seed_site / "build/sync_app.py", "RELEASE_GATES = [\n    ('isabi-app', 'build/verify_a.py', 'python'),\n]\n")
                _put(seed_site / "functions/_lib/d1_store.js", "export const MIN_SYNC_SHELL_VER = '19.6.95';\n")
                _put(seed_site / "functions/_lib/deployed_shell.js", "export const DEPLOYED_SHELL_VER = '19.6.100';\n")
                _put(seed_site / "app/sw.js", "const SHELL_CACHE = 'isabi-mfg-v19.6.100';\n")
                _put(seed_site / "build/verify_iso.py", "import sys\nsys.exit(0)\n")
                for r in (seed_site, seed_app):
                    _git(r, "add", "-A")
                    _git(r, "commit", "-q", "-m", "base")
                    _git(r, "push", "-q", "origin", "HEAD:refs/heads/main")

                # Feature branch wt/feat1 (touches app + i18n + site sync_app.py)
                _git(seed_app, "checkout", "-q", "-B", "wt/feat1", "origin/main")
                _put(seed_app / "js/feature.js", "export const ok = 1;\n")
                d1 = dict(base_dict, ar={**base_dict["ar"], "Hello": "مرحبا"}, fr={**base_dict["fr"], "Hello": "Bonjour"})
                _put(seed_app / "build/i18n_dict.json", json.dumps(d1, ensure_ascii=False, indent=2) + "\n")
                subprocess.run([sys.executable, str(seed_app / "build/build_i18n.py")], cwd=str(seed_app), check=True)
                _git(seed_app, "add", "-A")
                _git(seed_app, "commit", "-q", "-m", "feat1 app")
                sha_app1 = _git(seed_app, "rev-parse", "HEAD")
                _git(seed_app, "push", "-q", "origin", "HEAD:refs/heads/wt/feat1")

                _git(seed_site, "checkout", "-q", "-B", "wt/feat1-site", "origin/main")
                _put(seed_site / "build/sync_app.py", "RELEASE_GATES = [\n    ('isabi-app', 'build/verify_a.py', 'python'),\n    ('isabi', 'build/verify_iso.py', 'python'),\n]\n")
                _git(seed_site, "add", "-A")
                _git(seed_site, "commit", "-q", "-m", "feat1 site")
                sha_site1 = _git(seed_site, "rev-parse", "HEAD")
                _git(seed_site, "push", "-q", "origin", "HEAD:refs/heads/wt/feat1-site")

                # Advance main on app + site with non-conflicting i18n + sync_app edits so auto-merge triggers
                _git(seed_app, "checkout", "-q", "-B", "main_adv", "origin/main")
                d_main = dict(base_dict, ar={**base_dict["ar"], "MainKey": "مفتاح"}, fr={**base_dict["fr"], "MainKey": "Clé"})
                _put(seed_app / "build/i18n_dict.json", json.dumps(d_main, ensure_ascii=False, indent=2) + "\n")
                subprocess.run([sys.executable, str(seed_app / "build/build_i18n.py")], cwd=str(seed_app), check=True)
                _git(seed_app, "add", "-A")
                _git(seed_app, "commit", "-q", "-m", "main i18n")
                _git(seed_app, "push", "-q", "origin", "HEAD:refs/heads/main")

                _git(seed_site, "checkout", "-q", "-B", "main_adv", "origin/main")
                _put(seed_site / "build/sync_app.py", "RELEASE_GATES = [\n    ('isabi-app', 'build/verify_a.py', 'python'),\n    ('isabi', 'build/verify_other.py', 'python'),\n]\n")
                _git(seed_site, "add", "-A")
                _git(seed_site, "commit", "-q", "-m", "main sync_app")
                _git(seed_site, "push", "-q", "origin", "HEAD:refs/heads/main")

                # Linked worktree caller (mirrors ~/.theo/release-driver/*)
                drv_site = rtmp / "driver" / "isabi"
                drv_app = rtmp / "driver" / "isabi-app"
                _git(seed_site, "worktree", "add", "--detach", "-q", str(drv_site), "origin/main")
                _git(seed_app, "worktree", "add", "--detach", "-q", str(drv_app), "origin/main")
                for r in (drv_site, drv_app):
                    _git(r, "fetch", "--no-tags", "--quiet", "origin", "main")

                entry1 = {
                    "id": "e-feat1",
                    "holder": "wsl-test",
                    "summary": "feat1",
                    "app": {"branch": "wt/feat1", "sha": sha_app1},
                    "site": {"branch": "wt/feat1-site", "sha": sha_site1},
                }

                # Parity check: WSL2 _wsl_prepare_solo_merges vs Windows _merge_entry + _bump
                os.environ["THEO_WSL_FAST"] = "require"
                wsl_res = RB._wsl_prepare_solo_merges(drv_site, drv_app, [entry1], ver="19.6.101", preflight_finalize=True)
                r0 = wsl_res["results"][0]
                check(
                    isinstance(wsl_res, dict) and len(wsl_res.get("results") or []) == 1 and r0["ok"],
                    f"WSL2 merge worker merges linked worktrees with i18n + sync_app auto-merge ({r0.get('why', '')})",
                )
                if not r0["ok"]:
                    raise RuntimeError(f"wsl merge failed: {r0}")
                wsl_site_tree = _git(drv_site, "rev-parse", f"{r0['site_sha']}^{{tree}}")
                wsl_app_tree = _git(drv_app, "rev-parse", f"{r0['app_sha']}^{{tree}}")

                # Windows reference merge on fresh detached worktrees
                ref_site = rtmp / "win_ref" / "isabi"
                ref_app = rtmp / "win_ref" / "isabi-app"
                _git(seed_site, "worktree", "add", "--detach", "-q", str(ref_site), "origin/main")
                _git(seed_app, "worktree", "add", "--detach", "-q", str(ref_app), "origin/main")
                win_notes: list[str] = []
                win_ok, _why, _br, _am = RB._merge_entry(ref_site, ref_app, entry1, "19.6.100", win_notes, target_ver="19.6.101")
                RB._bump(ref_app, "19.6.101", 1)
                RB._ensure_min_sync_shell_window(ref_site, ref_app, "19.6.101", win_notes)
                win_site_tree = _git(ref_site, "rev-parse", "HEAD^{tree}")
                win_app_tree = _git(ref_app, "rev-parse", "HEAD^{tree}")
                check(
                    win_ok and wsl_site_tree == win_site_tree and wsl_app_tree == win_app_tree,
                    "WSL2 unpacked merge trees match Windows core.autocrlf=false byte-for-byte",
                )

                # preflight CLASH in WSL2 creates zero NTFS worktrees and cleans preflight.pid
                _git(seed_app, "checkout", "-q", "-B", "wt/clash", "origin/main")
                _put(seed_app / "js/app.js", "console.log('clash-branch');\n")
                _git(seed_app, "add", "js/app.js")
                _git(seed_app, "commit", "-q", "-m", "clash branch")
                sha_clash = _git(seed_app, "rev-parse", "HEAD")
                _git(seed_app, "push", "-q", "origin", "HEAD:refs/heads/wt/clash")

                _git(seed_app, "checkout", "-q", "-B", "main_clash", "origin/main")
                _put(seed_app / "js/app.js", "console.log('clash-main');\n")
                _git(seed_app, "add", "js/app.js")
                _git(seed_app, "commit", "-q", "-m", "clash main")
                _git(seed_app, "push", "-q", "origin", "HEAD:refs/heads/main")
                _git(drv_app, "fetch", "--no-tags", "--quiet", "origin", "main")

                pf_store = rtmp / "pf_store"
                env_keys_save = (
                    RB.PREFLIGHT_DIR_ENV,
                    RB.TICKET_DIR_ENV,
                    RB.PASS_DIR_ENV,
                    "ISABI_RELEASE_LIVE_SHELL",
                    "ISABI_RELEASE_BACKEND",
                    "ISABI_RELEASE_API_URL",
                    "ISABI_TIER_SHADOW_LOG",
                )
                saved_rb_env = {k: os.environ.get(k) for k in env_keys_save}
                os.environ["ISABI_TIER_SHADOW_LOG"] = str(rtmp / "tier-shadow.jsonl")   # never the real ~/.theo log
                os.environ[RB.PREFLIGHT_DIR_ENV] = str(pf_store)
                os.environ[RB.TICKET_DIR_ENV] = str(rtmp / "tk_store")
                os.environ[RB.PASS_DIR_ENV] = str(rtmp / "ps_store")
                os.environ["ISABI_RELEASE_LIVE_SHELL"] = "19.6.100"
                os.environ.pop("ISABI_RELEASE_BACKEND", None)
                os.environ.pop("ISABI_RELEASE_API_URL", None)
                try:
                    wt_before = _git(seed_app, "worktree", "list")
                    refs_before_site = _git(seed_site, "show-ref")
                    refs_before_app = _git(seed_app, "show-ref")
                    st_cl, msg_cl = RB.preflight(drv_site, holder="wsl-clash", summary="clash", app_branch="wt/clash", quiet=True)
                    wt_after = _git(seed_app, "worktree", "list")
                    refs_after_site = _git(seed_site, "show-ref")
                    refs_after_app = _git(seed_app, "show-ref")
                    check(
                        st_cl == "CLASH"
                        and wt_before == wt_after
                        and refs_before_site == refs_after_site
                        and refs_before_app == refs_after_app
                        # the host preflight throttle keeps its (empty) slots folder in the store: no file may be left
                        and (not pf_store.exists() or not any(p.is_file() for p in pf_store.rglob("*"))),
                        f"preflight CLASH via WSL2 creates 0 NTFS worktrees, 0 stray refs, and cleans claim ({st_cl}: {msg_cl[:60]})",
                    )

                    # _isolate_sync_gate_culprit parity (3 entries: clean, clean2, culprit failx2; plus conflict entry)
                    _git(seed_site, "checkout", "-q", "-B", "wt/culprit_clean", "origin/main")
                    _put(seed_site / "notes.txt", "clean\n")
                    _git(seed_site, "add", "notes.txt")
                    _git(seed_site, "commit", "-q", "-m", "clean")
                    sha_clean = _git(seed_site, "rev-parse", "HEAD")
                    _git(seed_site, "push", "-q", "origin", "HEAD:refs/heads/wt/culprit_clean")

                    _git(seed_site, "checkout", "-q", "-B", "wt/culprit_clean2", "origin/main")
                    _put(seed_site / "notes2.txt", "clean2\n")
                    _git(seed_site, "add", "notes2.txt")
                    _git(seed_site, "commit", "-q", "-m", "clean2")
                    sha_clean2 = _git(seed_site, "rev-parse", "HEAD")
                    _git(seed_site, "push", "-q", "origin", "HEAD:refs/heads/wt/culprit_clean2")

                    _git(seed_site, "checkout", "-q", "-B", "wt/culprit_bad", "origin/main")
                    _put(seed_site / "build/verify_iso.py", "import sys\nsys.exit(1)\n")
                    _git(seed_site, "add", "build/verify_iso.py")
                    _git(seed_site, "commit", "-q", "-m", "bad gate")
                    sha_bad = _git(seed_site, "rev-parse", "HEAD")
                    _git(seed_site, "push", "-q", "origin", "HEAD:refs/heads/wt/culprit_bad")

                    cands_iso = [
                        {"id": "e-clean2", "holder": "a", "summary": "clean2", "site": {"branch": "wt/culprit_clean2", "sha": sha_clean2}},
                        {"id": "e-bad", "holder": "b", "summary": "bad", "site": {"branch": "wt/culprit_bad", "sha": sha_bad}},
                        {"id": "e-clean", "holder": "c", "summary": "clean", "site": {"branch": "wt/culprit_clean", "sha": sha_clean}},
                    ]
                    os.environ["THEO_WSL_FAST"] = "require"
                    iso_wsl = RB._isolate_sync_gate_culprit(drv_site, drv_app, cands_iso, "isabi", "build/verify_iso.py")
                    os.environ["THEO_WSL_FAST"] = "off"
                    iso_win = RB._isolate_sync_gate_culprit(drv_site, drv_app, cands_iso, "isabi", "build/verify_iso.py")
                    check(iso_wsl == "e-bad" and iso_win == "e-bad", f"_isolate_sync_gate_culprit 3-entry parity matches ({iso_wsl!r} == {iso_win!r})")

                    cands_conf = [
                        cands_iso[2],
                        {"id": "e-clash", "holder": "x", "summary": "clash", "app": {"branch": "wt/clash", "sha": sha_clash}},
                    ]
                    os.environ["THEO_WSL_FAST"] = "require"
                    conf_wsl = RB._isolate_sync_gate_culprit(drv_site, drv_app, cands_conf, "isabi", "build/verify_iso.py")
                    os.environ["THEO_WSL_FAST"] = "off"
                    conf_win = RB._isolate_sync_gate_culprit(drv_site, drv_app, cands_conf, "isabi", "build/verify_iso.py")
                    check(conf_wsl == "" and conf_win == "", f"_isolate_sync_gate_culprit conflict returns '' in both ({conf_wsl!r} == {conf_win!r})")
                finally:
                    os.environ.pop("THEO_WSL_FAST", None)
                    for k, v in saved_rb_env.items():
                        if v is None:
                            os.environ.pop(k, None)
                        else:
                            os.environ[k] = v
                    for repo, wt in ((seed_site, drv_site), (seed_app, drv_app), (seed_site, ref_site), (seed_app, ref_app)):
                        subprocess.run(["git", "worktree", "remove", "--force", str(wt)], cwd=str(repo), capture_output=True)
        finally:
            os.environ.pop("THEO_WSL_FAST", None)
            shutil.rmtree(probe_dir, ignore_errors=True)

    failed = [n for ok, n in RESULTS if not ok]
    if run_live and not failed:
        record_live_pass(key, len(RESULTS))
    print(f"\n{len(RESULTS) - len(failed)}/{len(RESULTS)} checks passed"
          + (" (live sections run)" if run_live else " (live sections skipped: passed on this PC)" if prior else ""))
    for n in failed:
        print(f"FAILED: {n}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
