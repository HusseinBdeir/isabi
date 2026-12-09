"""_browser_lanes.py — 2-lane browser-slot pool for ISABI release gates and main suites.

Acquires the PC's single browser-suite slot (~/.theo/isabi-browser-suite.lock) once via
isabi-app/build/_browser_slot.mjs in a tiny Node holder process, then hands isolated lane lockfiles
(lane-0.lock, lane-1.lock) to up to two concurrent browser-gate child processes via
ISABI_BROWSER_SLOT_FILE.
"""
from __future__ import annotations

import contextlib
import ctypes
import json
import os
import queue
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Callable, Iterator, Mapping

BROWSER_LANES_ENV = "ISABI_BROWSER_LANES"
BROWSER_LANES_FORCE_ENV = "ISABI_BROWSER_LANES_FORCE"
BATTERY_ENV = "ISABI_ON_BATTERY"
QUIET_HOST_ENV = "ISABI_QUIET_HOST"
QUIET_HOST_FILE_ENV = "ISABI_QUIET_HOST_FILE"
FREE_RAM_MB_ENV = "ISABI_FREE_RAM_MB"
POWER_CACHE_ENV = "ISABI_POWER_CACHE_FILE"
LEADER_ACTIVE_ENV = "ISABI_LEADER_ACTIVE"
LEADER_SYNC_MARK_ENV = "ISABI_LEADER_SYNC_MARK_FILE"
LEADER_SYNC_THROTTLE_ENV = "ISABI_LEADER_SYNC_THROTTLE"
LIGHT_SUITES_MAX_ENV = "ISABI_LIGHT_SUITES_MAX"
DEFAULT_BROWSER_LANES = 2
MAX_BROWSER_LANES = 2
MIN_DUAL_LANE_FREE_RAM_MB = 4608
MIN_QUAD_LIGHT_FREE_RAM_MB = 7680
DEFAULT_LEADER_LIGHT_WORKERS = 3
QUAD_LEADER_LIGHT_WORKERS = 4
DEFAULT_NON_LEADER_LIGHT_WORKERS = 2
MAX_LIGHT_BROWSER_WORKERS = 4
LEADER_SYNC_STALE_S = 45.0
LEADER_SYNC_MAX_HORIZON_MS = 120 * 60 * 1000
LEADER_MARK_STALE_S = 30.0
LEADER_LINGER_MAX_MS = 10 * 60 * 1000
HEAVY_SLOT_STALE_S = 180.0
DEFAULT_HOLDER_WAIT_MS = 45 * 60 * 1000
BATTERY_CACHE_TTL_S = 15.0
QUIET_CACHE_TTL_S = 5.0
RAM_CACHE_TTL_S = 10.0

_battery_cache: dict[str, object] = {"file": "", "at": 0.0, "val": False}
_quiet_cache: dict[str, object] = {"file": "", "at": 0.0, "val": False}
_leader_active_cache: dict[str, object] = {"key": "", "at": 0.0, "val": False}
_ram_cache: dict[str, object] = {"at": 0.0, "val": None}


class _SystemPowerStatus(ctypes.Structure):
    _fields_ = [
        ("ACLineStatus", ctypes.c_ubyte),
        ("BatteryFlag", ctypes.c_ubyte),
        ("BatteryLifePercent", ctypes.c_ubyte),
        ("SystemStatusFlag", ctypes.c_ubyte),
        ("BatteryLifeTime", ctypes.c_ulong),
        ("BatteryFullLifeTime", ctypes.c_ulong),
    ]


class _MemoryStatusEx(ctypes.Structure):
    _fields_ = [
        ("dwLength", ctypes.c_uint32),
        ("dwMemoryLoad", ctypes.c_uint32),
        ("ullTotalPhys", ctypes.c_uint64),
        ("ullAvailPhys", ctypes.c_uint64),
        ("ullTotalPageFile", ctypes.c_uint64),
        ("ullAvailPageFile", ctypes.c_uint64),
        ("ullTotalVirtual", ctypes.c_uint64),
        ("ullAvailVirtual", ctypes.c_uint64),
        ("ullAvailExtendedVirtual", ctypes.c_uint64),
    ]


def resolve_browser_slot_path(env: Mapping[str, str] | None = None, custom_path: str = "") -> Path:
    if custom_path and str(custom_path).strip():
        return Path(str(custom_path).strip()).expanduser().resolve()
    src = env if env is not None else os.environ
    from_env = str(src.get("ISABI_BROWSER_SLOT_FILE") or "").strip()
    if from_env:
        return Path(from_env).expanduser().resolve()
    return Path.home() / ".theo" / "isabi-browser-suite.lock"


def resolve_leader_sync_mark_path(
    env: Mapping[str, str] | None = None,
    *,
    lock_file: str | os.PathLike | None = None,
    custom_path: str = "",
) -> Path:
    if custom_path and str(custom_path).strip():
        return Path(str(custom_path).strip()).expanduser().resolve()
    src = env if env is not None else os.environ
    from_env = str(src.get(LEADER_SYNC_MARK_ENV) or "").strip()
    if from_env:
        return Path(from_env).expanduser().resolve()
    base_lock = resolve_browser_slot_path(src, custom_path=str(lock_file) if lock_file else "")
    return Path(f"{base_lock}.leader-sync")


def resolve_power_cache_path(env: Mapping[str, str] | None = None, custom_path: str = "") -> Path:
    if custom_path and str(custom_path).strip():
        return Path(str(custom_path).strip()).expanduser().resolve()
    src = env if env is not None else os.environ
    from_env = str(src.get(POWER_CACHE_ENV) or "").strip()
    if from_env:
        return Path(from_env).expanduser().resolve()
    return Path.home() / ".theo" / "isabi-browser-suite.lock.power"


def resolve_quiet_host_path(
    env: Mapping[str, str] | None = None,
    *,
    lock_file: str | os.PathLike | None = None,
    custom_path: str = "",
) -> Path:
    if custom_path and str(custom_path).strip():
        return Path(str(custom_path).strip()).expanduser().resolve()
    src = env if env is not None else os.environ
    from_env = str(src.get(QUIET_HOST_FILE_ENV) or "").strip()
    if from_env:
        return Path(from_env).expanduser().resolve()
    base_lock = str(lock_file or src.get("ISABI_BROWSER_SLOT_FILE") or "").strip()
    if base_lock:
        return Path(f"{Path(base_lock).expanduser().resolve()}.quiet-host")
    return Path.home() / ".theo" / "isabi-browser-suite.lock.quiet-host"


def _probe_os_on_battery() -> bool:
    """Return True when the OS reports running on battery power (AC disconnected)."""
    try:
        if sys.platform == "win32":
            status = _SystemPowerStatus()
            if ctypes.windll.kernel32.GetSystemPowerStatus(ctypes.byref(status)):
                # ACLineStatus: 0 = offline (battery), 1 = online (AC), 255 = unknown.
                # BatteryFlag: 128 = no system battery, 255 = unknown.
                return bool(status.ACLineStatus == 0 and (status.BatteryFlag & 128) == 0 and status.BatteryFlag != 255)
            return False
        ps_dir = Path("/sys/class/power_supply")
        if ps_dir.is_dir():
            saw_discharging = False
            for entry in ps_dir.iterdir():
                try:
                    kind = (entry / "type").read_text(encoding="utf-8").strip().lower()
                    if kind in ("mains", "usb"):
                        try:
                            if (entry / "online").read_text(encoding="utf-8").strip() == "1":
                                return False
                        except OSError:
                            pass
                        continue
                    if kind != "battery":
                        continue
                    try:
                        if (entry / "scope").read_text(encoding="utf-8").strip().lower() == "device":
                            continue
                    except OSError:
                        pass
                    if (entry / "status").read_text(encoding="utf-8").strip().lower() == "discharging":
                        saw_discharging = True
                except OSError:
                    continue
            return saw_discharging
    except Exception:
        return False
    return False


def _atomic_write_json(path_obj: Path, doc: dict) -> None:
    try:
        path_obj.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = path_obj.with_name(f"{path_obj.name}.{os.getpid()}.tmp")
        tmp_path.write_text(json.dumps(doc) + "\n", encoding="utf-8")
        os.replace(tmp_path, path_obj)
    except OSError:
        pass


def is_on_battery_power(env: Mapping[str, str] | None = None, *, probe_os: bool | None = None) -> bool:
    """True when ISABI_ON_BATTERY is truthy, or (when env is None / probe_os=True) OS is on battery."""
    src = env if env is not None else os.environ
    raw = str(src.get(BATTERY_ENV) or "").strip().lower()
    if raw in ("1", "true", "yes", "on", "battery"):
        return True
    if raw in ("0", "false", "no", "off", "ac"):
        return False
    if probe_os is False:
        return False
    if env is not None and probe_os is None:
        return False

    cache_file = resolve_power_cache_path(src)
    cache_key = str(cache_file)
    now_mono = time.monotonic()
    if _battery_cache.get("file") == cache_key:
        cached_at = float(_battery_cache.get("at") or 0.0)
        if cached_at > 0.0 and now_mono - cached_at < BATTERY_CACHE_TTL_S:
            return bool(_battery_cache.get("val"))

    now_ms = int(time.time() * 1000)
    try:
        disk = json.loads(cache_file.read_text(encoding="utf-8"))
        if isinstance(disk, dict) and isinstance(disk.get("onBattery"), bool):
            at_ms = float(disk.get("atMs"))
            age_ms = now_ms - at_ms
            if -2000 <= age_ms < BATTERY_CACHE_TTL_S * 1000:
                val = bool(disk["onBattery"])
                _battery_cache.update({"file": cache_key, "at": now_mono, "val": val})
                return val
    except (OSError, ValueError, TypeError):
        pass

    val = _probe_os_on_battery()
    _battery_cache.update({"file": cache_key, "at": now_mono, "val": val})
    _atomic_write_json(cache_file, {"onBattery": val, "atMs": now_ms, "pid": os.getpid()})
    return val


def is_quiet_host_active(
    env: Mapping[str, str] | None = None,
    *,
    probe_disk: bool | None = None,
    lock_file: str | os.PathLike | None = None,
) -> bool:
    """True when ISABI_QUIET_HOST is truthy or the shared .quiet-host file has quiet=true."""
    src = env if env is not None else os.environ
    raw = str(src.get(QUIET_HOST_ENV) or "").strip().lower()
    if raw in ("1", "true", "yes", "on", "quiet"):
        return True
    if raw in ("0", "false", "no", "off"):
        return False
    if probe_disk is False:
        return False
    if env is not None and probe_disk is None:
        return False

    quiet_file = resolve_quiet_host_path(src, lock_file=lock_file)
    cache_key = str(quiet_file)
    now_mono = time.monotonic()
    if _quiet_cache.get("file") == cache_key:
        cached_at = float(_quiet_cache.get("at") or 0.0)
        if cached_at > 0.0 and now_mono - cached_at < QUIET_CACHE_TTL_S:
            return bool(_quiet_cache.get("val"))

    val = False
    try:
        disk = json.loads(quiet_file.read_text(encoding="utf-8"))
        if isinstance(disk, dict) and (disk.get("quiet") is True or disk.get("enabled") is True):
            val = True
    except (OSError, ValueError):
        val = False
    _quiet_cache.update({"file": cache_key, "at": now_mono, "val": val})
    return val


def _probe_os_free_ram_mb() -> int | None:
    try:
        if sys.platform == "win32":
            mem = _MemoryStatusEx()
            mem.dwLength = ctypes.sizeof(_MemoryStatusEx)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(mem)):
                return int(mem.ullAvailPhys // (1024 * 1024))
            return None
        meminfo = Path("/proc/meminfo")
        if meminfo.is_file():
            for ln in meminfo.read_text(encoding="utf-8", errors="replace").splitlines():
                if ln.startswith("MemAvailable:"):
                    parts = ln.split()
                    if len(parts) >= 2 and parts[1].isdigit():
                        return int(parts[1]) // 1024
    except Exception:
        return None
    return None


def probe_free_ram_mb(env: Mapping[str, str] | None = None, *, probe_os: bool | None = None) -> int | None:
    """Return available physical RAM in MiB, or None if unavailable/skipped."""
    src = env if env is not None else os.environ
    raw = str(src.get(FREE_RAM_MB_ENV) or "").strip()
    if raw.isdigit():
        return max(0, int(raw))
    if probe_os is False:
        return None
    if env is not None and probe_os is None:
        return None
    now_mono = time.monotonic()
    cached_at = float(_ram_cache.get("at") or 0.0)
    if cached_at > 0.0 and now_mono - cached_at < RAM_CACHE_TTL_S:
        cached_val = _ram_cache.get("val")
        return int(cached_val) if isinstance(cached_val, int) else None
    val = _probe_os_free_ram_mb()
    _ram_cache.update({"at": now_mono, "val": val})
    return val


def with_battery_env(base_env: Mapping[str, str] | None = None, *, on_battery: bool | None = None) -> dict[str, str]:
    """Return an env copy carrying ISABI_ON_BATTERY=1|0 unless already explicitly set."""
    out = dict(base_env if base_env is not None else os.environ)
    if not str(out.get(BATTERY_ENV) or "").strip():
        bat = is_on_battery_power() if on_battery is None else bool(on_battery)
        out[BATTERY_ENV] = "1" if bat else "0"
    return out

_HOLDER_SCRIPT = (
    "const { acquireBrowserSlot } = await import(process.env.ISABI_LANE_HOLDER_MOD);\n"
    "const opts = {\n"
    "  label: process.env.ISABI_LANE_HOLDER_LABEL || 'browser-lanes',\n"
    "  log: m => process.stdout.write(String(m) + '\\n')\n"
    "};\n"
    "if (process.env.ISABI_LANE_HOLDER_WAIT_MS) {\n"
    "  const w = Number(process.env.ISABI_LANE_HOLDER_WAIT_MS);\n"
    "  if (Number.isFinite(w) && w >= 0) opts.waitMs = w;\n"
    "}\n"
    "let slot;\n"
    "try {\n"
    "  slot = await acquireBrowserSlot(opts);\n"
    "} catch (err) {\n"
    "  process.stderr.write(String((err && err.stack) || err) + '\\n');\n"
    "  process.exit(1);\n"
    "}\n"
    "const done = () => {\n"
    "  try { slot.releaseSync(); } catch (_) {}\n"
    "  process.exit(0);\n"
    "};\n"
    "process.on('SIGINT', done);\n"
    "process.on('SIGTERM', done);\n"
    "process.stdin.resume();\n"
    "process.stdin.on('end', done);\n"
    "process.stdin.on('close', done);\n"
    "process.stdin.on('error', done);\n"
    "process.stdout.write('ISABI_LANE_HOLDER_READY ' + JSON.stringify({\n"
    "  acquired: Boolean(slot.acquired),\n"
    "  bypassed: Boolean(slot.bypassed),\n"
    "  waitedMs: Number(slot.waitedMs || 0),\n"
    "  lockFile: String(slot.lockFile || '')\n"
    "}) + '\\n');\n"
)


class BrowserSlotError(RuntimeError):
    """Raised when the outer PC browser slot could not be acquired for the lane pool."""


def is_slot_bypassed(env: Mapping[str, str] | None = None) -> bool:
    """True when ISABI_BROWSER_SLOT disables slot serialization."""
    src = env if env is not None else os.environ
    raw = str(src.get("ISABI_BROWSER_SLOT") or "").strip().lower()
    return raw in ("off", "0", "false")


def _read_json_dict(path_obj: Path) -> tuple[os.stat_result | None, dict | None]:
    try:
        st = path_obj.stat()
        raw = path_obj.read_text(encoding="utf-8")
        doc = json.loads(raw) if raw.strip() else None
        return st, (doc if isinstance(doc, dict) else None)
    except (OSError, ValueError, TypeError):
        return None, None


def is_leader_active_on_host(
    env: Mapping[str, str] | None = None,
    *,
    probe_disk: bool | None = None,
    lock_file: str | os.PathLike | None = None,
) -> bool:
    """True when ISABI_LEADER_ACTIVE is truthy or a live leader mark exists beside the browser slot."""
    src = env if env is not None else os.environ
    raw = str(src.get(LEADER_ACTIVE_ENV) or "").strip().lower()
    if raw in ("1", "true", "yes", "on"):
        return True
    if raw in ("0", "false", "no", "off"):
        return False
    raw_throttle = str(src.get(LEADER_SYNC_THROTTLE_ENV) or "").strip().lower()
    if raw_throttle in ("0", "false", "no", "off"):
        return False
    if probe_disk is False:
        return False
    if env is not None and probe_disk is None:
        return False

    base_lock = resolve_browser_slot_path(src, custom_path=str(lock_file) if lock_file else "")
    sync_mark = resolve_leader_sync_mark_path(src, lock_file=base_lock)
    cache_key = f"{base_lock}|{sync_mark}"
    now_mono = time.monotonic()
    if _leader_active_cache.get("key") == cache_key:
        cached_at = float(_leader_active_cache.get("at") or 0.0)
        if cached_at > 0.0 and now_mono - cached_at < QUIET_CACHE_TTL_S:
            return bool(_leader_active_cache.get("val"))

    now_s = time.time()
    now_ms = int(now_s * 1000)
    val = False

    st_sync, doc_sync = _read_json_dict(sync_mark)
    if st_sync is not None and doc_sync is not None:
        try:
            pid = doc_sync.get("pid")
            until_ms = float(doc_sync.get("untilMs") or 0)
            beat_s = max(float(st_sync.st_mtime), float(doc_sync.get("atMs") or 0) / 1000.0)
            if (
                isinstance(pid, int) and not isinstance(pid, bool) and pid > 0
                and (now_s - beat_s) <= LEADER_SYNC_STALE_S
                and now_ms < until_ms <= now_ms + LEADER_SYNC_MAX_HORIZON_MS
                and _is_pid_alive(pid)
            ):
                val = True
        except (ValueError, TypeError):
            pass

    if not val:
        st_ldr, doc_ldr = _read_json_dict(Path(f"{base_lock}.leader"))
        if st_ldr is not None and doc_ldr is not None and isinstance(doc_ldr.get("token"), str) and doc_ldr.get("token"):
            try:
                if doc_ldr.get("kind") == "reserved":
                    until_ms = float(doc_ldr.get("untilMs") or 0)
                    if now_ms < until_ms <= now_ms + LEADER_LINGER_MAX_MS:
                        val = True
                else:
                    pid = doc_ldr.get("pid")
                    beat_s = max(float(st_ldr.st_mtime), float(doc_ldr.get("atMs") or 0) / 1000.0)
                    if (
                        isinstance(pid, int) and not isinstance(pid, bool) and pid > 0
                        and (now_s - beat_s) <= LEADER_MARK_STALE_S
                        and _is_pid_alive(pid)
                    ):
                        val = True
            except (ValueError, TypeError):
                pass

    if not val:
        st_slot, doc_slot = _read_json_dict(base_lock)
        if st_slot is not None and doc_slot is not None and doc_slot.get("leader") is True:
            try:
                pid = doc_slot.get("pid")
                beat_s = max(float(st_slot.st_mtime), float(doc_slot.get("heartbeatMs") or 0) / 1000.0)
                if (
                    isinstance(pid, int) and not isinstance(pid, bool) and pid > 0
                    and (now_s - beat_s) <= HEAVY_SLOT_STALE_S
                    and _is_pid_alive(pid)
                ):
                    val = True
            except (ValueError, TypeError):
                pass

    _leader_active_cache.update({"key": cache_key, "at": now_mono, "val": val})
    return val


def browser_lanes(
    max_jobs: int | None = None,
    env: Mapping[str, str] | None = None,
    *,
    on_battery: bool | None = None,
    quiet_host: bool | None = None,
    leader: bool = True,
    leader_active: bool | None = None,
    free_ram_mb: int | None = None,
    probe_os: bool | None = None,
) -> int:
    """Effective heavy browser-lane count (1 on battery/quiet/<4.5 GiB RAM or non-leader while a leader is active; 2 otherwise; ISABI_BROWSER_LANES overrides)."""
    src = env if env is not None else os.environ
    raw = str(src.get(BROWSER_LANES_ENV) or "").strip().lower()
    if raw in ("1", "0", "off", "false", "no", "serial"):
        lanes = 1
    elif raw.isdigit() and int(raw) >= 1:
        lanes = min(int(raw), MAX_BROWSER_LANES)
    else:
        bat = is_on_battery_power(env, probe_os=probe_os) if on_battery is None else bool(on_battery)
        qh = is_quiet_host_active(env, probe_disk=probe_os) if quiet_host is None else bool(quiet_host)
        avail_mb = probe_free_ram_mb(env, probe_os=probe_os) if free_ram_mb is None else free_ram_mb
        low_ram = avail_mb is not None and avail_mb < MIN_DUAL_LANE_FREE_RAM_MB
        other_leader = False
        if not leader:
            other_leader = (
                is_leader_active_on_host(env, probe_disk=probe_os)
                if leader_active is None
                else bool(leader_active)
            )
        lanes = 1 if (bat or qh or low_ram or other_leader) else DEFAULT_BROWSER_LANES
    if max_jobs is not None:
        lanes = min(lanes, max(1, int(max_jobs)))
    return lanes


def light_browser_workers(
    max_jobs: int | None = None,
    env: Mapping[str, str] | None = None,
    *,
    on_battery: bool | None = None,
    quiet_host: bool | None = None,
    leader: bool = True,
    leader_active: bool | None = None,
    free_ram_mb: int | None = None,
    probe_os: bool | None = None,
) -> int:
    """Effective light_browser worker count (4 for leader >=7.5 GiB/unprobed, 3 for leader >=4.5 GiB, 2 for non-leader when leader idle, 1 on battery/quiet/<4.5 GiB/active leader)."""
    src = env if env is not None else os.environ
    raw_light = str(src.get(LIGHT_SUITES_MAX_ENV) or "").strip().lower()
    if raw_light.isdigit() and int(raw_light) >= 1:
        workers = min(int(raw_light), MAX_LIGHT_BROWSER_WORKERS)
    else:
        bat = is_on_battery_power(env, probe_os=probe_os) if on_battery is None else bool(on_battery)
        qh = is_quiet_host_active(env, probe_disk=probe_os) if quiet_host is None else bool(quiet_host)
        avail_mb = probe_free_ram_mb(env, probe_os=probe_os) if free_ram_mb is None else free_ram_mb
        low_ram = avail_mb is not None and avail_mb < MIN_DUAL_LANE_FREE_RAM_MB
        if bat or qh or low_ram:
            workers = 1
        elif leader:
            workers = (
                QUAD_LEADER_LIGHT_WORKERS
                if (avail_mb is None or avail_mb >= MIN_QUAD_LIGHT_FREE_RAM_MB)
                else DEFAULT_LEADER_LIGHT_WORKERS
            )
        else:
            other_leader = (
                is_leader_active_on_host(env, probe_disk=probe_os)
                if leader_active is None
                else bool(leader_active)
            )
            workers = 1 if other_leader else DEFAULT_NON_LEADER_LIGHT_WORKERS
    if max_jobs is not None:
        workers = min(workers, max(1, int(max_jobs)))
    return workers


def find_node_runtime(base_env: Mapping[str, str] | None = None) -> tuple[str, dict[str, str]] | None:
    """Locate Node.js (or VS Code Electron as Node), mirroring sync_app._node_runtime."""
    env = dict(base_env if base_env is not None else os.environ)
    found = shutil.which("node", path=env.get("PATH"))
    if found:
        return found, env
    local_app_data = env.get("LOCALAPPDATA") or os.environ.get("LOCALAPPDATA", "")
    for cand in (
        os.path.join(os.path.expanduser("~"), ".local", "node", "node.exe"),
        r"C:\Program Files\nodejs\node.exe",
        os.path.join(local_app_data, "Programs", "Microsoft VS Code", "Code.exe") if local_app_data else "",
        r"C:\Program Files\Microsoft VS Code\Code.exe",
    ):
        if cand and os.path.isfile(cand):
            if os.path.basename(cand).lower() == "code.exe":
                env["ELECTRON_RUN_AS_NODE"] = "1"
            return cand, env
    return None


def _is_pid_alive(pid: int) -> bool:
    """Best-effort check whether `pid` is still a running process."""
    if not isinstance(pid, int) or pid <= 0:
        return False
    if sys.platform == "win32":
        try:
            import ctypes  # noqa: PLC0415

            kernel32 = ctypes.windll.kernel32
            process_query_limited_info = 0x1000
            handle = kernel32.OpenProcess(process_query_limited_info, False, int(pid))
            if not handle:
                # ERROR_ACCESS_DENIED (5) means the process exists under another token.
                return ctypes.GetLastError() == 5
            try:
                exit_code = ctypes.c_ulong(0)
                if kernel32.GetExitCodeProcess(handle, ctypes.byref(exit_code)):
                    return exit_code.value == 259  # STILL_ACTIVE
                return True
            finally:
                kernel32.CloseHandle(handle)
        except OSError:
            return True
    try:
        os.kill(pid, 0)
        return True
    except PermissionError:
        return True
    except OSError:
        return False


def prune_stale_lane_dirs(max_age_s: float = 6 * 3600) -> int:
    """Remove leftover isabi-browser-lanes-* temp folders whose owner PID died or aged out."""
    removed = 0
    tmp_root = Path(tempfile.gettempdir())
    now = time.time()
    try:
        entries = list(tmp_root.glob("isabi-browser-lanes-*"))
    except OSError:
        return 0
    for d in entries:
        if not d.is_dir():
            continue
        stale = False
        owner_file = d / "owner.json"
        try:
            owner = json.loads(owner_file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            owner = None
        if isinstance(owner, dict) and isinstance(owner.get("pid"), int) and not isinstance(owner.get("pid"), bool):
            pid = int(owner["pid"])
            if not _is_pid_alive(pid):
                stale = True
        if not stale:
            try:
                if now - d.stat().st_mtime > max_age_s:
                    stale = True
            except OSError:
                continue
        if stale:
            try:
                shutil.rmtree(d)
                removed += 1
            except OSError:
                pass
    return removed


def _unlink_quiet(path_str: str) -> None:
    try:
        os.unlink(path_str)
    except OSError:
        pass


def _kill_proc_tree(proc: subprocess.Popen) -> None:
    try:
        if sys.platform == "win32":
            subprocess.run(
                ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                capture_output=True,
                timeout=20,
                check=False,
                stdin=subprocess.DEVNULL,
            )
        else:
            proc.kill()
        proc.wait(timeout=10)
    except (OSError, subprocess.SubprocessError):
        pass


class BrowserLanePool:
    """Pool of isolated child browser-slot lockfiles backed by one held outer PC slot."""

    def __init__(
        self,
        *,
        active: bool = False,
        lane_files: list[str] | tuple[str, ...] = (),
        holder_proc: subprocess.Popen | None = None,
        outer_waited_s: float = 0.0,
    ) -> None:
        self.active = bool(active)
        self._holder_proc = holder_proc
        self.outer_waited_s = round(max(0.0, float(outer_waited_s or 0.0)), 2)
        self._queue: queue.Queue[str] | None = None
        if self.active and lane_files:
            q: queue.Queue[str] = queue.Queue()
            for lf in lane_files:
                q.put(lf)
            self._queue = q

    @contextlib.contextmanager
    def checkout(self) -> Iterator[dict[str, str]]:
        """Borrow one isolated lane lockfile env overlay for a child browser gate."""
        if not self.active or self._queue is None:
            yield {}
            return
        if self._holder_proc is None or self._holder_proc.poll() is not None:
            # Fail-safe: if the outer slot holder died unexpectedly, never run unserialized;
            # returning {} causes the child gate to queue on the real PC browser lock directly.
            yield {}
            return
        lane_file = self._queue.get()
        try:
            yield {
                "ISABI_BROWSER_SLOT_FILE": lane_file,
                "ISABI_BROWSER_SLOT_LEADER_LINGER_MS": "0",
            }
        finally:
            _unlink_quiet(lane_file)
            _unlink_quiet(f"{lane_file}.leader")
            _unlink_quiet(f"{lane_file}.break")
            self._queue.put(lane_file)


@contextlib.contextmanager
def hold_browser_lanes(
    app_root: str | os.PathLike,
    *,
    lanes: int = DEFAULT_BROWSER_LANES,
    label: str = "browser-lanes",
    base_env: Mapping[str, str] | None = None,
    wait_ms: int | None = None,
    on_wait_tick: Callable[[], None] | None = None,
    log_fn: Callable[[str], None] | None = print,
    node_runtime_fn: Callable[[], tuple[str, dict] | None] | None = None,
    slot_mjs_override: str | os.PathLike | None = None,
) -> Iterator[BrowserLanePool]:
    """Acquire the PC's global browser slot once and expose up to 2 isolated child lanes."""
    prune_stale_lane_dirs()
    eff_lanes = min(max(1, int(lanes)), MAX_BROWSER_LANES)
    merged_base = dict(base_env if base_env is not None else os.environ)
    if eff_lanes <= 1 or is_slot_bypassed(merged_base):
        yield BrowserLanePool(active=False)
        return

    slot_mjs = Path(slot_mjs_override) if slot_mjs_override else (Path(app_root) / "build" / "_browser_slot.mjs")
    if not slot_mjs.is_file():
        yield BrowserLanePool(active=False)
        return

    rt = node_runtime_fn() if node_runtime_fn is not None else find_node_runtime(merged_base)
    if rt is None:
        yield BrowserLanePool(active=False)
        return
    node_exe, rt_env = rt
    holder_env = {**rt_env, **merged_base}
    holder_env["ISABI_LANE_HOLDER_LABEL"] = str(label or "browser-lanes")
    holder_env["ISABI_LANE_HOLDER_MOD"] = slot_mjs.resolve().as_uri()
    if wait_ms is not None:
        holder_env["ISABI_LANE_HOLDER_WAIT_MS"] = str(max(0, int(wait_ms)))
    else:
        holder_env.pop("ISABI_LANE_HOLDER_WAIT_MS", None)

    raw_env_wait = str(holder_env.get("ISABI_BROWSER_SLOT_WAIT_MS") or "").strip()
    if wait_ms is not None:
        eff_wait_ms = max(0, int(wait_ms))
    elif raw_env_wait.isdigit():
        eff_wait_ms = int(raw_env_wait)
    else:
        eff_wait_ms = DEFAULT_HOLDER_WAIT_MS
    wait_deadline = time.monotonic() + (eff_wait_ms / 1000.0) + 60.0

    popen_kw: dict = {
        "cwd": str(app_root),
        "env": holder_env,
        "stdin": subprocess.PIPE,
        "stdout": subprocess.PIPE,
        "stderr": subprocess.PIPE,
        "text": True,
        "encoding": "utf-8",
        "errors": "replace",
    }
    if sys.platform == "win32":
        popen_kw["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)

    proc = subprocess.Popen([node_exe, "--input-type=module", "-e", _HOLDER_SCRIPT], **popen_kw)
    stdout_q: queue.Queue[str | None] = queue.Queue()
    stderr_lines: list[str] = []

    def _read_stdout() -> None:
        try:
            assert proc.stdout is not None
            for line in proc.stdout:
                stdout_q.put(line.rstrip("\r\n"))
        except OSError:
            pass
        finally:
            stdout_q.put(None)

    def _read_stderr() -> None:
        try:
            assert proc.stderr is not None
            for line in proc.stderr:
                stderr_lines.append(line.rstrip("\r\n"))
        except OSError:
            pass

    t_out = threading.Thread(target=_read_stdout, daemon=True)
    t_err = threading.Thread(target=_read_stderr, daemon=True)
    t_out.start()
    t_err.start()

    lane_dir = ""

    def _close_holder() -> None:
        try:
            if proc.stdin is not None:
                proc.stdin.close()
        except OSError:
            pass
        try:
            proc.wait(timeout=5)
        except (OSError, subprocess.TimeoutExpired):
            _kill_proc_tree(proc)
        for stream in (proc.stdout, proc.stderr):
            if stream is not None:
                try:
                    stream.close()
                except OSError:
                    pass
        t_out.join(timeout=1.0)
        t_err.join(timeout=1.0)
        if lane_dir:
            shutil.rmtree(lane_dir, ignore_errors=True)

    ready_info: dict | None = None
    try:
        while True:
            if on_wait_tick is not None:
                on_wait_tick()
            if time.monotonic() > wait_deadline:
                _close_holder()
                raise BrowserSlotError(f"Timed out waiting for outer browser slot ({label})")
            try:
                item = stdout_q.get(timeout=0.5)
            except queue.Empty:
                if proc.poll() is not None and stdout_q.empty():
                    break
                continue
            if item is None:
                break
            if item.startswith("ISABI_LANE_HOLDER_READY "):
                payload = item[len("ISABI_LANE_HOLDER_READY "):].strip()
                try:
                    parsed = json.loads(payload)
                except ValueError as exc:
                    raise BrowserSlotError(f"Invalid browser-slot holder handshake: {payload}") from exc
                if not isinstance(parsed, dict):
                    raise BrowserSlotError(f"Unexpected browser-slot holder handshake: {payload}")
                ready_info = parsed
                break
            if item and log_fn is not None:
                if log_fn is print:
                    print(item, flush=True)
                else:
                    log_fn(item)

        if ready_info is None:
            _close_holder()
            err_tail = "; ".join(ln for ln in stderr_lines[-6:] if ln.strip())
            raise BrowserSlotError(err_tail or f"Outer browser-slot holder exited early ({proc.returncode})")

        if ready_info.get("bypassed"):
            _close_holder()
            yield BrowserLanePool(active=False)
            return

        lane_dir = tempfile.mkdtemp(prefix="isabi-browser-lanes-")
        owner_doc = {"pid": os.getpid(), "holderPid": proc.pid, "at": time.time()}
        Path(lane_dir, "owner.json").write_text(json.dumps(owner_doc) + "\n", encoding="utf-8")
        lane_files = [str(Path(lane_dir) / f"lane-{idx}.lock") for idx in range(eff_lanes)]
        outer_waited_s = round(max(0.0, float((ready_info or {}).get("waitedMs") or 0.0) / 1000.0), 2)
        yield BrowserLanePool(active=True, lane_files=lane_files, holder_proc=proc, outer_waited_s=outer_waited_s)
    finally:
        _close_holder()
