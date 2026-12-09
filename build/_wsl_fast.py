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
import codecs
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import threading

DISTRO_NAME = "THEO-Linux"
WSL_START_DIR = "/tmp"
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
    '  cd /tmp 2>/dev/null || true\n'
    '  rm -rf "$RUN_TMP"\n'
    "}\n"
    "trap cleanup EXIT INT TERM HUP\n"
    'cd "$RUN_TMP" || exit 194\n'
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

_JSON_WRAPPER_SH = (
    'SCRIPT="$1"\n'
    'WORKER_FLAG="$2"\n'
    'if [ ! -f "$SCRIPT" ] || ! command -v node >/dev/null 2>&1; then exit 194; fi\n'
    'RUN_TMP="$(mktemp -d /tmp/theo-wsl-merge.XXXXXX)"\n'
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
    '  cd /tmp 2>/dev/null || true\n'
    '  rm -rf "$RUN_TMP"\n'
    "}\n"
    "trap cleanup EXIT INT TERM HUP\n"
    'cd "$RUN_TMP" || exit 194\n'
    "IFS= read -r PAYLOAD_B64 <&3 || exit 194\n"
    'printf "%s" "$PAYLOAD_B64" | base64 -d > "$RUN_TMP/in.json" || exit 194\n'
    'TMPDIR="$RUN_TMP" TEMP="$RUN_TMP" TMP="$RUN_TMP" '
    'PYTHONDONTWRITEBYTECODE=1 PYTHONIOENCODING=utf-8 THEO_WSL_INNER=1 '
    'PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" '
    'python3 -u "$SCRIPT" "$WORKER_FLAG" "$RUN_TMP/in.json" "$RUN_TMP/out.json" </dev/null >&2 &\n'
    "CHILD_PID=$!\n"
    '( cat <&3 >/dev/null 2>&1 || true; kill -TERM "$CHILD_PID" 2>/dev/null || true ) &\n'
    "WATCH_PID=$!\n"
    "set +e\n"
    'wait "$CHILD_PID"\n'
    "RC=$?\n"
    'CHILD_PID=""\n'
    "set -e\n"
    'if [ "$RC" -eq 0 ] && [ -f "$RUN_TMP/out.json" ]; then\n'
    '  cat "$RUN_TMP/out.json"\n'
    "fi\n"
    'exit "$RC"\n'
)

_JSON_WRAPPER_B64 = base64.b64encode(_JSON_WRAPPER_SH.encode("utf-8")).decode("ascii")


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


def forwarded_path_env(names: str | tuple[str, ...] | list[str]) -> dict[str, str] | None:
    """Map each set Windows path variable in `names` to its /mnt/<drive> form for WSLENV.

    Returns {} when none is set, and None when one is set but has no WSL form (UNC, relative to
    another drive): the caller then runs natively. A drive WSL2 does not mount (a mapped network or
    `subst` drive) still gets a /mnt/<drive> form that is not there inside: forward only paths the gate
    compares, or that live on a local fixed drive.
    """
    if isinstance(names, str):
        names = (names,)
    out: dict[str, str] = {}
    for name in names:
        raw = (os.environ.get(name) or "").strip()
        if not raw:
            continue
        wsl_path = win_to_wsl_path(raw)
        if not wsl_path:
            return None
        out[name] = wsl_path
    return out


def _relay(src, dst) -> None:
    """Copy a child pipe to this process's stream as bytes arrive, until the child closes it.

    The child (wsl.exe) never holds the caller's own pipes, so a caller that kills this process on a
    timeout reads EOF at once even when wsl.exe hangs. When `dst` is missing (pythonw, no console) or
    breaks, the rest is drained and dropped, so the child never blocks on a full pipe.
    """
    sink = None
    text_dst = None
    try:
        sink = getattr(dst, "buffer", None) if dst is not None else None
        text_dst = dst if sink is None else None
    except Exception:  # noqa: BLE001 - a detached stream raises ValueError; anything else: drop output
        sink = text_dst = None
    read = getattr(src, "read1", None) or src.read
    decoder = codecs.getincrementaldecoder("utf-8")("replace")  # a character split across two reads stays whole
    while True:
        try:
            chunk = read(65536)
        except (OSError, ValueError):
            chunk = b""
        try:
            if sink is not None and chunk:
                sink.write(chunk)
                sink.flush()
            elif text_dst is not None:
                text = decoder.decode(chunk, final=not chunk)
                if text:
                    text_dst.write(text)
                    text_dst.flush()
        except Exception:  # noqa: BLE001 - our stream is gone: keep draining
            sink = text_dst = None
        if not chunk:
            return


def maybe_reexec_in_wsl(
    script_file: str | os.PathLike[str],
    module_name: str,
    *,
    home_dir: pathlib.Path | None = None,
    forward_path_env: str | tuple[str, ...] = (),
) -> None:
    """Re-run the calling gate inside THEO-Linux and exit with its code (no-op off Windows or when unready).

    No Windows variable reaches WSL2 (WSLENV is cleared) except the path variables named in
    `forward_path_env`, which pass translated to /mnt/<drive>/... The child's output is relayed
    through this process (never inherited handles), flushed in order after anything printed before.
    """
    if isinstance(forward_path_env, str):
        forward_path_env = (forward_path_env,)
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
    fwd = forwarded_path_env(forward_path_env)
    if fwd is None:
        if require:
            raise SystemExit(f"THEO-Linux WSL2 runner unavailable (no WSL path for {', '.join(forward_path_env)})")
        return

    env = dict(os.environ)
    env["WSL_UTF8"] = "1"
    env.pop("WSLENV", None)
    if fwd:
        env.update(fwd)
        env["WSLENV"] = ":".join(fwd)

    for stream in (sys.stdout, sys.stderr):
        try:
            stream.flush()
        except (AttributeError, OSError, ValueError):
            pass
    proc = subprocess.Popen(
        [
            wsl_exe,
            "-d",
            DISTRO_NAME,
            "-u",
            "theo",
            "--cd",
            WSL_START_DIR,
            "--",
            "bash",
            "-c",
            f"source <(printf %s {_WRAPPER_B64} | base64 -d)",
            "_",
            wsl_script,
            *sys.argv[1:],
        ],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=env,
    )
    relays = [
        threading.Thread(target=_relay, args=(proc.stdout, sys.stdout), daemon=True),
        threading.Thread(target=_relay, args=(proc.stderr, sys.stderr), daemon=True),
    ]
    for t in relays:
        t.start()
    rc: int | None = None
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
        # After a normal exit the relays end with wsl.exe's pipes: wait for them, so every relayed byte lands
        # before anything the caller prints next. A pipe whose relay is still reading is left open (closing it
        # would block on that read); the daemon thread ends with the process.
        for t in relays:
            t.join(timeout=60 if rc is not None else 2)
        for t, stream in zip(relays, (proc.stdout, proc.stderr)):
            if t.is_alive() or stream is None:
                continue
            try:
                stream.close()
            except OSError:
                pass

    if rc == FALLBACK_RC:
        if require:
            raise SystemExit("THEO-Linux WSL2 runner unavailable (script unreachable inside WSL2)")
        return
    raise SystemExit(rc)


def wsl_fast_enabled(home_dir: pathlib.Path | None = None) -> bool:
    """True when on Windows outside WSL2, THEO_WSL_FAST is not off, and THEO-Linux + wsl.exe are ready."""
    if sys.platform != "win32" or os.environ.get("THEO_WSL_INNER") == "1":
        return False
    mode = (os.environ.get("THEO_WSL_FAST") or "").strip().lower()
    if mode in ("0", "false", "off", "no"):
        return False
    wsl_exe = shutil.which("wsl.exe") or shutil.which("wsl")
    return bool(wsl_exe and is_theo_linux_ready(home_dir))


def run_python_json_in_wsl(
    script_file: str | os.PathLike[str],
    worker_flag: str,
    payload: dict,
    *,
    timeout_s: int = 300,
    home_dir: pathlib.Path | None = None,
) -> dict | None:
    """Invoke a Python JSON worker inside THEO-Linux /tmp, returning parsed dict or None on fallback."""
    if sys.platform != "win32" or os.environ.get("THEO_WSL_INNER") == "1":
        return None
    mode = (os.environ.get("THEO_WSL_FAST") or "").strip().lower()
    if mode in ("0", "false", "off", "no"):
        return None
    require = mode == "require"

    wsl_exe = shutil.which("wsl.exe") or shutil.which("wsl")
    wsl_script = win_to_wsl_path(script_file)
    if not is_theo_linux_ready(home_dir) or not wsl_exe or not wsl_script:
        if require:
            raise SystemExit("THEO-Linux WSL2 runner unavailable")
        return None

    env = dict(os.environ)
    env["WSL_UTF8"] = "1"
    env.pop("WSLENV", None)
    payload_b64 = base64.b64encode(json.dumps(payload, ensure_ascii=False).encode("utf-8")) + b"\n"

    proc = subprocess.Popen(
        [
            wsl_exe,
            "-d",
            DISTRO_NAME,
            "-u",
            "theo",
            "--cd",
            WSL_START_DIR,
            "--",
            "bash",
            "-c",
            f"source <(printf %s {_JSON_WRAPPER_B64} | base64 -d)",
            "_",
            wsl_script,
            worker_flag,
        ],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=env,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )

    out_chunks: list[bytes] = []
    err_chunks: list[bytes] = []

    def _drain(stream, bucket: list[bytes]) -> None:
        try:
            data = stream.read()
            if data:
                bucket.append(data)
        except OSError:
            pass

    t_out = threading.Thread(target=_drain, args=(proc.stdout, out_chunks), daemon=True)
    t_err = threading.Thread(target=_drain, args=(proc.stderr, err_chunks), daemon=True)
    t_out.start()
    t_err.start()

    rc: int | None = None
    timed_out = False
    try:
        if proc.stdin is not None:
            try:
                proc.stdin.write(payload_b64)
                proc.stdin.flush()
            except OSError:
                pass
        rc = proc.wait(timeout=timeout_s)
    except subprocess.TimeoutExpired:
        timed_out = True
        try:
            if proc.stdin:
                proc.stdin.close()
        except OSError:
            pass
        try:
            proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=3)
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
        t_out.join(timeout=2)
        t_err.join(timeout=2)
        for st in (proc.stdout, proc.stderr):
            try:
                if st:
                    st.close()
            except OSError:
                pass

    if timed_out:
        if require:
            raise SystemExit(f"THEO-Linux WSL2 JSON worker timed out after {timeout_s}s")
        return None
    if rc != 0:
        if require:
            err_tail = b"".join(err_chunks).decode("utf-8", errors="replace").strip()[-300:]
            raise SystemExit(f"THEO-Linux WSL2 JSON worker failed (rc={rc}): {err_tail}")
        return None

    raw_out = b"".join(out_chunks).decode("utf-8", errors="replace").strip()
    if not raw_out:
        if require:
            raise SystemExit("THEO-Linux WSL2 JSON worker returned empty output")
        return None
    try:
        doc = json.loads(raw_out)
    except ValueError as exc:
        if require:
            raise SystemExit(f"THEO-Linux WSL2 JSON worker returned invalid JSON: {exc}") from None
        return None
    return doc if isinstance(doc, dict) else None
