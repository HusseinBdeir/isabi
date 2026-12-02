"""Gate: build/_wsl_fast.py (Windows-to-WSL2 runner helper & lifecycle cleanup).

Run: python build/verify_wsl_fast.py
"""
from __future__ import annotations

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


def check(ok: bool, name: str) -> None:
    RESULTS.append((bool(ok), name))
    print(f"[{'PASS' if ok else 'FAIL'}] {name}")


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

    # 4. Live WSL2 roundtrip + abrupt kill cleanup when THEO-Linux is present on Windows
    if sys.platform == "win32" and WF.is_theo_linux_ready():
        probe_dir = BUILD / "_wsl_probe_tmp"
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

            chk_clean = subprocess.run(
                ["wsl.exe", "-d", WF.DISTRO_NAME, "-u", "theo", "--", "test", "!", "-e", info["tmpdir"]],
                capture_output=True,
                timeout=15,
            )
            check(chk_clean.returncode == 0, "temp dir is removed after normal exit")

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
                    ["wsl.exe", "-d", WF.DISTRO_NAME, "-u", "theo", "--", "test", "!", "-e", linux_tmp],
                    capture_output=True,
                    timeout=10,
                )
                c2 = subprocess.run(
                    ["wsl.exe", "-d", WF.DISTRO_NAME, "-u", "theo", "--", "pgrep", "-f", marker],
                    capture_output=True,
                    timeout=10,
                )
                cleaned = c1.returncode == 0
                proc_gone = c2.returncode != 0
                if cleaned and proc_gone:
                    break
                time.sleep(0.25)
            check(cleaned and proc_gone, "abrupt Windows kill reaps Linux child and /tmp dir within 3s")
        finally:
            shutil.rmtree(probe_dir, ignore_errors=True)

    failed = [n for ok, n in RESULTS if not ok]
    print(f"\n{len(RESULTS) - len(failed)}/{len(RESULTS)} checks passed")
    for n in failed:
        print(f"FAILED: {n}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
