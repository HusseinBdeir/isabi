"""Transparent Windows-to-WSL2 (THEO-Linux) runner for git-heavy offline release gates.

When a release gate script invokes `maybe_reexec_in_wsl(__file__, __name__)` as `__main__` on Windows
and THEO-Linux (`~/.theo/wsl/theo-linux-ready.json` + `ext4.vhdx`) is provisioned, this helper re-runs
the exact script inside WSL2 `/tmp` so thousands of temp `git` subprocesses run on Linux ext4/tmpfs
instead of Windows NTFS/MinGit.

Environment overrides:
  THEO_WSL_FAST=off|0|false|no  Run natively on Windows Python without WSL2 delegation.
  THEO_WSL_FAST=require         Fail with SystemExit if THEO-Linux is unavailable.
  THEO_WSL_HOME=<path>          Override home folder when checking THEO-Linux readiness (tests).
"""
from __future__ import annotations

import base64
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys

DISTRO_NAME = "THEO-Linux"
MIN_SCHEMA_VERSION = 2
FALLBACK_RC = 194
_WIN_DRIVE_RE = re.compile(r"^([A-Za-z]):(?:[\\/](.*))?$")

_WRAPPER_SH = (
    'SCRIPT="$1"\n'
    "shift\n"
    'if [ ! -f "$SCRIPT" ] || ! command -v node >/dev/null 2>&1; then exit 194; fi\n'
    'RUN_TMP="$(mktemp -d /tmp/theo-wsl-gate.XXXXXX)"\n'
    'CHILD_PID=""\n'
    'WATCH_PID=""\n'
    "exec 3<&0\n"
    "cleanup() {\n"
    '  if [ -n "$WATCH_PID" ]; then kill "$WATCH_PID" 2>/dev/null || true; fi\n'
    '  if [ -n "$CHILD_PID" ]; then\n'
    '    kill -TERM "$CHILD_PID" 2>/dev/null || true\n'
    "    sleep 0.2\n"
    '    kill -KILL "$CHILD_PID" 2>/dev/null || true\n'
    "  fi\n"
    '  exec 3<&- 2>/dev/null || true\n'
    '  rm -rf "$RUN_TMP"\n'
    "}\n"
    "trap cleanup EXIT INT TERM HUP\n"
    'TMPDIR="$RUN_TMP" TEMP="$RUN_TMP" TMP="$RUN_TMP" '
    'PYTHONDONTWRITEBYTECODE=1 PYTHONIOENCODING=utf-8 THEO_WSL_INNER=1 '
    'PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" '
    'python3 -u "$SCRIPT" "$@" </dev/null &\n'
    "CHILD_PID=$!\n"
    '( cat <&3 >/dev/null 2>&1 || true; kill -TERM "$CHILD_PID" 2>/dev/null || true ) &\n'
    "WATCH_PID=$!\n"
    "set +e\n"
    'wait "$CHILD_PID"\n'
    "RC=$?\n"
    'CHILD_PID=""\n'
    "set -e\n"
    'exit "$RC"\n'
)


_WRAPPER_B64 = base64.b64encode(_WRAPPER_SH.encode("utf-8")).decode("ascii")


def win_to_wsl_path(raw: str | os.PathLike[str]) -> str | None:
    s = os.fspath(raw).strip()
    if not s:
        return None
    if s.startswith(("\\\\?\\UNC\\", "//?/UNC/")):
        return None
    if s.startswith(("\\\\?\\", "//?/")):
        s = s[4:]
    if s.startswith(("\\\\", "//")):
        return None
    if sys.platform == "win32" and not _WIN_DRIVE_RE.match(s):
        s = str(pathlib.Path(s).resolve())
        if s.startswith(("\\\\?\\UNC\\", "//?/UNC/")):
            return None
        if s.startswith(("\\\\?\\", "//?/")):
            s = s[4:]
        if s.startswith(("\\\\", "//")):
            return None
    m = _WIN_DRIVE_RE.match(s)
    if not m:
        return None
    drive = m.group(1).lower()
    rest = (m.group(2) or "").replace("\\", "/").lstrip("/")
    return f"/mnt/{drive}/{rest}" if rest else f"/mnt/{drive}"


def _effective_home(home_dir: pathlib.Path | None = None) -> pathlib.Path:
    if home_dir is not None:
        return home_dir
    override = (os.environ.get("THEO_WSL_HOME") or "").strip()
    if override:
        return pathlib.Path(override)
    return pathlib.Path.home()


def is_theo_linux_ready(home_dir: pathlib.Path | None = None) -> bool:
    base = _effective_home(home_dir) / ".theo" / "wsl"
    stamp = base / "theo-linux-ready.json"
    vhdx = base / DISTRO_NAME / "ext4.vhdx"
    try:
        if not stamp.is_file() or not vhdx.is_file() or vhdx.stat().st_size <= 0:
            return False
        data = json.loads(stamp.read_text(encoding="utf-8"))
        sv = data.get("schemaVersion") if isinstance(data, dict) else None
        return (
            isinstance(sv, int)
            and not isinstance(sv, bool)
            and sv >= MIN_SCHEMA_VERSION
            and data.get("distro") == DISTRO_NAME
        )
    except OSError:
        return False
    except ValueError:
        return False


def maybe_reexec_in_wsl(
    script_file: str | os.PathLike[str],
    module_name: str,
    *,
    home_dir: pathlib.Path | None = None,
) -> None:
    if module_name != "__main__":
        return
    if sys.platform != "win32":
        return
    if os.environ.get("THEO_WSL_INNER") == "1":
        return

    mode = (os.environ.get("THEO_WSL_FAST") or "").strip().lower()
    if mode in ("0", "false", "off", "no"):
        return
    require = mode == "require"

    wsl_exe = shutil.which("wsl.exe") or shutil.which("wsl")
    wsl_script = win_to_wsl_path(script_file)
    if not is_theo_linux_ready(home_dir) or not wsl_exe or not wsl_script:
        if require:
            raise SystemExit("THEO-Linux WSL2 runner unavailable")
        return

    env = dict(os.environ)
    env["WSL_UTF8"] = "1"
    env.pop("WSLENV", None)

    proc = subprocess.Popen(
        [
            wsl_exe,
            "-d",
            DISTRO_NAME,
            "-u",
            "theo",
            "--",
            "bash",
            "-c",
            f"source <(printf %s {_WRAPPER_B64} | base64 -d)",
            "_",
            wsl_script,
            *sys.argv[1:],
        ],
        stdin=subprocess.PIPE,
        env=env,
    )
    try:
        rc = proc.wait()
    except KeyboardInterrupt:
        try:
            if proc.stdin:
                proc.stdin.close()
        except OSError:
            pass
        try:
            proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            proc.kill()
        raise SystemExit(130)
    finally:
        try:
            if proc.stdin:
                proc.stdin.close()
        except OSError:
            pass

    if rc == FALLBACK_RC:
        if require:
            raise SystemExit("THEO-Linux WSL2 runner unavailable (script unreachable inside WSL2)")
        return
    raise SystemExit(rc)
