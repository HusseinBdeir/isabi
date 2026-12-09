"""build/_edge_pool.py: warm headless Edge pool for the light_browser tier of sync_app.py (owner 2026-12-09, "build the
lateral improvement").

Each light browser gate (isabi-app build/verify_*.mjs) starts its own headless Edge on a fresh --user-data-dir, waits
for its DevTools port, and kills it at the end: about a second of start-up per gate on a quiet PC, several on a busy
one, and a 7 MB profile written and deleted every time. In the light tier of a sync this pool keeps warm Edges started
by sync_app.py itself, about one per light worker, and gives each gate a fresh browser context in one of them:

  * sync_app.py opens the pool around the light tier (open_pool) and checks out a lease for every node gate it runs
    (EdgePool.checkout). The lease adds build/_edge_pool_shim.mjs to the gate's NODE_OPTIONS (--import) with the
    broker's address, a token and the run's id.
  * In the gate, the shim stands in for child_process.spawn of msedge.exe when it can serve that launch exactly:
    headless, a --remote-debugging-port, a fresh --user-data-dir, stdio ignored, no env of its own, only flags of
    FLAVOR_FLAGS / INERT_FLAGS, at most about:blank. It asks this broker for a warm Edge started with the same flags,
    makes a new browser context (disposed by Edge when the gate's connection ends, however the gate ends), opens a
    background window of the gate's --window-size, and serves the DevTools HTTP endpoints and page websockets of that
    context alone on the gate's own port. The gate's code is unchanged: its page measures the same sizes, focus,
    storage quota, service worker, IndexedDB, Cache, OPFS and permission answers as on a fresh profile
    (verify_edge_pool.py checks them side by side with a cold Edge).
  * Anything else (another flag, a pre-filled or reused profile, an env for Edge, a gate whose text speaks to the
    browser target itself or judges elapsed time, the broker not answering) starts the gate's own Edge as before. A
    gate opts out with the text "edge-pool: off" anywhere in it. A pooled context keeps its storage in memory: its
    IndexedDB and Cache answer in other times than a profile on disk (measured 2026-12-09: batch writes about 2x
    faster, getAll about 3x slower), so a gate that holds a page to a time limit never uses it (_TIMING_RX: the word
    budget, or an elapsed-ms variable compared with a number). _TIMING_RX is a heuristic: a new gate that times the
    page another way (a variable named ms or elapsed, a named limit, a `>` test) carries "edge-pool: off".
  * A gate whose first run was served by the pool and failed is run the second time with no pool at all
    (sync_app._exec_gate_retrying), also past the 600 s rule; a pass then is reported as unsteady in the pool
    (edgePoolFlakyGates, kept out of flakyGates so flake_quarantine.py never quarantines a gate for it). The one
    exception is a run stopped at its time limit, never run twice (it would hold the release lock again): its error
    says it ran in the pool.

The Edges are children of sync_app.py, in a Windows job that ends them should sync_app.py itself be ended (no job,
no pool), each on a DevTools port of its own (never 0: see _launch_edge) checked to be its own (pid), and are replaced
after RECYCLE_DEFAULT leases or when they stop answering. Their profile folders are mfg-edge-pool-*: the 6-hour sweep
of isabi-app build/_test_profiles.mjs, and open_pool's own, remove any left by a sync that was killed.
Off switch: ISABI_EDGE_POOL=off.
"""
from __future__ import annotations

import atexit
import contextlib
import hmac
import http.server
import json
import os
import re
import secrets
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import urllib.request
from pathlib import Path
from typing import Callable, Iterable

import _browser_lanes as BL

POOL_ENV = "ISABI_EDGE_POOL"              # off / 0 / false / no: every light gate starts its own Edge, as before
RECYCLE_ENV = "ISABI_EDGE_POOL_RECYCLE"   # leases one Edge serves before it is replaced (default RECYCLE_DEFAULT)
URL_ENV = "ISABI_EDGE_POOL_URL"
TOKEN_ENV = "ISABI_EDGE_POOL_TOKEN"
RUN_ENV = "ISABI_EDGE_POOL_RUN"
SHIM_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "_edge_pool_shim.mjs")
EDGE_CANDIDATES = (
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
)
DIR_PREFIX = "mfg-edge-pool-"          # mfg-*: swept after 6 h by isabi-app build/_test_profiles.mjs too
STALE_DIR_PREFIXES = (DIR_PREFIX, "isabi-edge-pool-")   # the second: the first builds of 2026-12-09
STALE_DIR_S = 6 * 3600
HEADLESS = "--headless=new"
# Flags an Edge of the pool is started with when a gate asks for them (the "flavor": one Edge serves one flavor).
# Kept in step with FLAVOR_FLAGS in _edge_pool_shim.mjs (verify_edge_pool.py checks the two agree).
FLAVOR_FLAGS = frozenset({
    HEADLESS, "--enable-automation", "--disable-gpu", "--disable-ipc-flooding-protection", "--hide-scrollbars",
    "--mute-audio",
})
# Given to every Edge of the pool and left out of the flavor: they change nothing a headless page can see.
INERT_FLAGS = ("--no-first-run", "--no-default-browser-check")
# Environment an Edge reads that a gate could set for its own Edge: a lease is refused when the gate's differs.
EDGE_ENV_KEYS = ("TZ", "LANG", "LANGUAGE", "LC_ALL")
RECYCLE_DEFAULT = 12
LAUNCH_TIMEOUT_S = 20.0      # DevTools port open
WARM_TIMEOUT_S = 35.0        # and settled (the shim's warm gives up after 25 s)
PING_TIMEOUT_S = 2.0
MIN_NODE_MAJOR = 22          # global WebSocket in the shim, --import in NODE_OPTIONS
MIN_POOLED_GATES = 2         # one gate gains nothing: the pool's Edge starts as slowly as the gate's own
OPT_OUT_MARK = "edge-pool: off"
# A gate whose text speaks to the browser target itself (makes targets or contexts, lists every target, closes the
# browser) cannot be served one context of a shared Edge: it starts its own.
_BROWSER_LEVEL_RX = re.compile(
    r"Target\.(?:createTarget|createBrowserContext|disposeBrowserContext|getBrowserContexts|getTargets|"
    r"setDiscoverTargets|attachToBrowserTarget|exposeDevToolsProtocol)\b|(?<![\w$])Browser\.[a-zA-Z]|"
    r"/devtools/browser|remote-debugging-pipe"
)
# A gate that holds the page to a time limit (a "budget", or an elapsed-ms variable compared with a number): it starts
# its own Edge, whose storage is on disk like a real profile's. Same patterns in _edge_pool_shim.mjs (checked).
_TIMING_RX = re.compile(r"\b(?:[Bb]udget|BUDGET)|\w*(?:Ms|_ms)\s*<=?\s*\(?[\w.]*\d{2,}")
_CREATE_NO_WINDOW = 0x08000000
# The quiet window of isabi-app build/_browser_slot.mjs (inspectQuietMark): while verify_speed_budget.mjs times screens
# it keeps `<lock>.quiet` fresh and no light suite starts. Edges started ahead are no suite's, so they wait for it too
# (not the release leader's, whose suites never wait), at most as long as a light suite waits for it.
QUIET_STALE_MS = 45_000
QUIET_MAX_AHEAD_MS = 60 * 60 * 1000
QUIET_WAIT_DEFAULT_S = 240.0


def quiet_window_live(env: dict | None = None) -> bool:
    src = env if env is not None else os.environ
    if str(src.get("ISABI_BROWSER_SLOT") or "").strip().lower() in ("off", "0", "false", "no"):
        return False
    mark = Path(f"{BL.resolve_browser_slot_path(src)}.quiet")
    try:
        st = mark.stat()
        doc = json.loads(mark.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    if not isinstance(doc, dict) or not isinstance(doc.get("token"), str) or not doc.get("token"):
        return False
    try:
        now_ms = time.time() * 1000.0
        beat_ms = max(float(st.st_mtime) * 1000.0, float(doc.get("atMs") or 0))
        until_ms = float(doc.get("untilMs") or 0)
        pid = doc.get("pid")
        return (isinstance(pid, int) and not isinstance(pid, bool) and pid > 0 and now_ms - beat_ms <= QUIET_STALE_MS
                and now_ms < until_ms <= now_ms + QUIET_MAX_AHEAD_MS and bool(BL._is_pid_alive(pid)))   # noqa: SLF001
    except (TypeError, ValueError):
        return False


def quiet_wait_s(env: dict | None = None) -> float:
    raw = str((env if env is not None else os.environ).get("ISABI_LIGHT_SUITES_WAIT_MS") or "").strip()
    try:
        return max(0.0, float(raw) / 1000.0) if raw else QUIET_WAIT_DEFAULT_S
    except ValueError:
        return QUIET_WAIT_DEFAULT_S


def pool_requested(env: dict | None = None) -> bool:
    raw = str((env if env is not None else os.environ).get(POOL_ENV) or "").strip().lower()
    return raw not in ("off", "0", "false", "no")


def recycle_after(env: dict | None = None) -> int:
    raw = str((env if env is not None else os.environ).get(RECYCLE_ENV) or "").strip()
    return int(raw) if raw.isdigit() and int(raw) >= 1 else RECYCLE_DEFAULT


def find_edge() -> str | None:
    return next((p for p in EDGE_CANDIDATES if os.path.isfile(p)), None)


def flavor_of(flags: Iterable) -> tuple[str, ...] | None:
    """The flavor (sorted, INERT_FLAGS left out) for a gate's launch flags, or None when the pool cannot serve it.
    The shim has already taken out --remote-debugging-port, --user-data-dir, --window-size and about:blank."""
    out: set[str] = set()
    if isinstance(flags, (str, bytes)) or flags is None:
        return None
    for f in flags:
        if not isinstance(f, str):
            return None
        if f == "--headless":
            f = HEADLESS
        if f in INERT_FLAGS:
            continue
        if f not in FLAVOR_FLAGS:
            return None
        out.add(f)
    if HEADLESS not in out:
        return None
    return tuple(sorted(out))


_GATE_TEXT: dict[str, str | None] = {}


def _gate_text(script: str) -> str | None:
    if script not in _GATE_TEXT:
        try:
            with open(script, "r", encoding="utf-8", errors="replace") as fh:
                _GATE_TEXT[script] = fh.read()
        except OSError:
            _GATE_TEXT[script] = None
    return _GATE_TEXT[script]


def gate_may_pool(script: str) -> tuple[bool, str]:
    """(True, "") when the gate's own text allows the pool; the shim still decides launch by launch."""
    text = _gate_text(script)
    if text is None:
        return False, "unreadable"
    if OPT_OUT_MARK in text:
        return False, "opted out (edge-pool: off)"
    if "msedge" not in text:
        return False, "starts no Edge"
    m = _BROWSER_LEVEL_RX.search(text)
    if m:
        return False, f"speaks to the browser target ({m.group(0)})"
    m = _TIMING_RX.search(text)
    if m:
        return False, f"judges elapsed time ({m.group(0)[:30]})"
    return True, ""


def sweep_stale_dirs(max_age_s: float = STALE_DIR_S, tmp: str | None = None) -> int:
    """Remove pool profile folders older than `max_age_s` (a sync that was killed leaves them; its job ended its
    Edges). A folder in use is younger, or still held open by its Edge and left for the next sweep."""
    base = tmp or tempfile.gettempdir()
    removed = 0
    now = time.time()
    try:
        entries = list(os.scandir(base))
    except OSError:
        return 0
    for ent in entries:
        if not ent.name.startswith(STALE_DIR_PREFIXES):
            continue
        try:
            if not ent.is_dir(follow_symlinks=False) or now - ent.stat(follow_symlinks=False).st_mtime < max_age_s:
                continue
        except OSError:
            continue
        shutil.rmtree(ent.path, ignore_errors=True)
        if not os.path.exists(ent.path):
            removed += 1
    return removed


def predict_flavor(script: str) -> tuple[str, ...]:
    """A guess at the flavor a gate will ask for, from its text: only to choose which Edges to start ahead."""
    text = _gate_text(script) or ""
    flags = [HEADLESS] + [f for f in sorted(FLAVOR_FLAGS - {HEADLESS}) if f"'{f}'" in text or f'"{f}"' in text]
    return tuple(sorted(flags))


def plan_prewarm(flavors: list[tuple[str, ...]], size: int) -> list[tuple[str, ...]]:
    """Which Edges to start ahead: `size` of them at most, shared out by how many gates will want each flavor."""
    counts: dict[tuple[str, ...], int] = {}
    for f in flavors:
        counts[f] = counts.get(f, 0) + 1
    given: dict[tuple[str, ...], int] = {}
    out: list[tuple[str, ...]] = []
    for _ in range(min(max(0, size), len(flavors))):
        best = max(counts, key=lambda f: (counts[f] / (given.get(f, 0) + 1), counts[f], f))
        if counts[best] <= given.get(best, 0):
            break
        given[best] = given.get(best, 0) + 1
        out.append(best)
    return out


def node_options_with_shim(existing: str | None) -> str:
    opt = f"--import={Path(SHIM_FILE).as_uri()}"   # a file URI has no spaces: no quotes needed in NODE_OPTIONS
    cur = (existing or "").strip()
    if opt in cur.split():
        return cur
    return f"{cur} {opt}".strip()


_NODE_OK: dict[str, bool] = {}


def node_supports_shim(node_exe: str | None) -> bool:
    """Node 22+ itself (not VS Code's Electron, whose NODE_OPTIONS are narrower)."""
    if not node_exe:
        return False
    if node_exe in _NODE_OK:
        return _NODE_OK[node_exe]
    ok = False
    if os.path.splitext(os.path.basename(node_exe))[0].lower() == "node":
        try:
            out = subprocess.run([node_exe, "--version"], capture_output=True, text=True, timeout=15, check=False)
            m = re.match(r"v(\d+)\.", (out.stdout or "").strip())
            ok = bool(m) and int(m.group(1)) >= MIN_NODE_MAJOR
        except (OSError, subprocess.SubprocessError):
            ok = False
    _NODE_OK[node_exe] = ok
    return ok


class _Job:
    """A Windows job object that ends its processes when its last handle closes (when this process ends, however)."""

    def __init__(self) -> None:
        self.handle = None
        if os.name != "nt":
            return
        try:
            import ctypes
            from ctypes import wintypes

            k32 = ctypes.WinDLL("kernel32", use_last_error=True)

            class _Basic(ctypes.Structure):
                _fields_ = [("PerProcessUserTimeLimit", ctypes.c_int64), ("PerJobUserTimeLimit", ctypes.c_int64),
                            ("LimitFlags", wintypes.DWORD), ("MinimumWorkingSetSize", ctypes.c_size_t),
                            ("MaximumWorkingSetSize", ctypes.c_size_t), ("ActiveProcessLimit", wintypes.DWORD),
                            ("Affinity", ctypes.c_size_t), ("PriorityClass", wintypes.DWORD),
                            ("SchedulingClass", wintypes.DWORD)]

            class _Io(ctypes.Structure):
                _fields_ = [(n, ctypes.c_uint64) for n in ("R", "W", "O", "RB", "WB", "OB")]

            class _Ext(ctypes.Structure):
                _fields_ = [("Basic", _Basic), ("Io", _Io), ("ProcessMemoryLimit", ctypes.c_size_t),
                            ("JobMemoryLimit", ctypes.c_size_t), ("PeakProcessMemoryUsed", ctypes.c_size_t),
                            ("PeakJobMemoryUsed", ctypes.c_size_t)]

            k32.CreateJobObjectW.restype = wintypes.HANDLE
            k32.CreateJobObjectW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR]
            k32.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
            k32.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
            k32.CloseHandle.argtypes = [wintypes.HANDLE]
            job = k32.CreateJobObjectW(None, None)
            if not job:
                return
            info = _Ext()
            info.Basic.LimitFlags = 0x2000   # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            if not k32.SetInformationJobObject(job, 9, ctypes.byref(info), ctypes.sizeof(info)):
                k32.CloseHandle(job)
                return
            self._k32 = k32
            self.handle = job
        except (OSError, AttributeError, ValueError):
            self.handle = None

    def add(self, proc: subprocess.Popen) -> bool:
        if not self.handle:
            return False
        try:
            return bool(self._k32.AssignProcessToJobObject(self.handle, int(proc._handle)))   # noqa: SLF001
        except (OSError, AttributeError, ValueError):
            return False

    def close(self) -> None:
        if self.handle:
            try:
                self._k32.CloseHandle(self.handle)
            except OSError:
                pass
            self.handle = None


class _Edge:
    __slots__ = ("flavor", "proc", "port", "ws", "dir", "uses", "ready", "error", "idle_since", "started_at",
                 "discarded", "first_page", "ahead")

    def __init__(self, flavor: tuple[str, ...]) -> None:
        self.flavor = flavor
        self.proc: subprocess.Popen | None = None
        self.port = 0
        self.ws = ""
        self.dir = ""
        self.uses = 0
        self.ready = threading.Event()
        self.error = ""
        self.idle_since = 0.0
        self.started_at = 0.0
        self.discarded = False   # given up on: a launch still waiting or starting stops at its next step
        self.first_page = ""   # target id of the Edge's own first page (the warm step finds it): a cold window's frame
        self.ahead = False   # started ahead (no gate's seat): gives way to a speed gate's quiet window


class LeaseEnv(dict):
    """The env a gate run gets from EdgePool.checkout; `served`: the pool gave the run at least one Edge."""

    def __init__(self, env: dict | None = None, pool: "EdgePool | None" = None, run_id: str = "") -> None:
        super().__init__(env or {})
        self._pool = pool
        self._run = run_id

    @property
    def served(self) -> bool:
        return bool(self._pool is not None and self._run and self._pool.served(self._run))


class EdgePool:
    """Warm Edges for one light tier. launcher / healthy / killer stand in for the real ones in verify_edge_pool.py."""

    def __init__(self, size: int, *, edge_exe: str, node_exe: str | None = None, recycle: int | None = None,
                 launch_timeout_s: float = LAUNCH_TIMEOUT_S, launcher: Callable[["_Edge"], None] | None = None,
                 healthy: Callable[["_Edge"], bool] | None = None, killer: Callable[["_Edge"], None] | None = None,
                 env: dict | None = None, respect_quiet: bool = False,
                 is_quiet: Callable[[], bool] | None = None) -> None:
        self.size = max(1, int(size))
        self.edge_exe = edge_exe
        self.node_exe = node_exe
        self.respect_quiet = bool(respect_quiet)   # Edges started ahead wait out a speed gate's quiet window
        self._is_quiet = is_quiet or (lambda: quiet_window_live(self._env))
        self.recycle = int(recycle) if recycle else recycle_after(env)
        self.launch_timeout_s = float(launch_timeout_s)
        self.token = secrets.token_hex(16)
        self.url = ""
        self._env = dict(os.environ if env is None else env)
        self._lock = threading.Lock()
        self._idle: list[_Edge] = []
        self._runs: dict[str, dict[tuple[str, ...], _Edge]] = {}
        self._served: set[str] = set()   # runs that ended having had an Edge
        self._all: set[_Edge] = set()
        self._closed = False
        self._server: http.server.ThreadingHTTPServer | None = None
        self._job: _Job | None = None
        self._launcher = launcher or self._launch_edge
        self._healthy = healthy or self._edge_healthy
        self._killer = killer or self._kill_edge
        self._reapers: list[threading.Thread] = []
        self.stats = {"runs": 0, "pooledRuns": 0, "leases": 0, "warm": 0, "started": 0, "startedAhead": 0,
                      "launchFailures": 0, "replaced": 0, "recycled": 0, "refused": 0, "fallbacks": 0, "notPooled": 0,
                      "quietWaitSecs": 0.0}
        self.reasons: dict[str, int] = {}

    # ---- life cycle ----------------------------------------------------------------------------------------------
    def start(self) -> None:
        self._job = _Job()
        if os.name == "nt" and not self._job.handle:
            # Without the job a sync_app.py ended from outside would leave its Edges running: no pool then.
            raise OSError("no Windows job object for the pool's Edges")
        pool = self

        class _Handler(http.server.BaseHTTPRequestHandler):
            def do_POST(self) -> None:   # noqa: N802
                if self.path not in ("/lease", "/note"):
                    self._send(404, {"ok": False, "reason": "not found"})
                    return
                try:
                    n = int(self.headers.get("Content-Length") or 0)
                except ValueError:
                    n = 0
                if n <= 0 or n > 65536:
                    self._send(400, {"ok": False, "reason": "bad request"})
                    return
                try:
                    body = json.loads(self.rfile.read(n).decode("utf-8"))
                except (ValueError, UnicodeDecodeError):
                    self._send(400, {"ok": False, "reason": "bad request"})
                    return
                if not isinstance(body, dict) or not hmac.compare_digest(str(body.get("token") or ""), pool.token):
                    self._send(403, {"ok": False, "reason": "bad token"})
                    return
                if self.path == "/note":
                    pool.note_fallback(str(body.get("run") or ""), str(body.get("reason") or "")[:120])
                    self._send(200, {"ok": True})
                    return
                self._send(200, pool.lease(str(body.get("run") or ""), body.get("flags"), body.get("env"),
                                           str(body.get("exe") or "")))

            def _send(self, code: int, obj: dict) -> None:
                data = json.dumps(obj).encode("utf-8")
                try:
                    self.send_response(code)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                except OSError:
                    pass

            def log_message(self, *_a) -> None:   # quiet
                return

        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        srv.daemon_threads = True
        self._server = srv
        threading.Thread(target=srv.serve_forever, name="edge-pool-broker", daemon=True).start()
        self.url = f"http://127.0.0.1:{srv.server_address[1]}/lease"
        atexit.register(self.close)

    def prewarm(self, flavors: list[tuple[str, ...]]) -> None:
        for flavor in flavors:
            e = _Edge(flavor)
            e.ahead = True
            with self._lock:
                if self._closed:
                    return
                self._all.add(e)
                e.idle_since = time.monotonic()
                self._idle.append(e)
                self.stats["startedAhead"] += 1
            threading.Thread(target=self._launch_counted, args=(e, True), name="edge-pool-prewarm", daemon=True).start()

    def close(self) -> None:
        with self._lock:
            if self._closed:
                return
            self._closed = True
            edges = list(self._all)
            self._all.clear()
            self._idle.clear()
            self._runs.clear()
        if self._server is not None:
            try:
                self._server.shutdown()
                self._server.server_close()
            except OSError:
                pass
        killers = [threading.Thread(target=self._killer_safe, args=(e,), daemon=True) for e in edges]
        for t in killers:
            t.start()
        for t in killers + self._reapers:
            t.join(timeout=20)
        if self._job is not None:
            self._job.close()   # anything still in the job ends here
        try:
            atexit.unregister(self.close)
        except Exception:   # noqa: BLE001
            pass

    # ---- leases --------------------------------------------------------------------------------------------------
    @contextlib.contextmanager
    def checkout(self, script: str | None = None):
        """Env for one gate run: the shim and its lease. {} (no pool) for a gate whose text does not allow it."""
        ok, why = gate_may_pool(script) if script else (True, "")
        if not ok or self._closed or not self.url:
            with self._lock:
                self.stats["notPooled"] += 1
                if why:
                    self.reasons[why] = self.reasons.get(why, 0) + 1
            yield LeaseEnv()
            return
        run_id = secrets.token_hex(8)
        with self._lock:
            self._runs[run_id] = {}
            self.stats["runs"] += 1
        try:
            yield LeaseEnv({URL_ENV: self.url, TOKEN_ENV: self.token, RUN_ENV: run_id,
                            "NODE_OPTIONS": node_options_with_shim(self._env.get("NODE_OPTIONS"))}, self, run_id)
        finally:
            self.release_run(run_id)

    def served(self, run_id: str) -> bool:
        with self._lock:
            return bool(self._runs.get(run_id)) or run_id in self._served

    def _refuse(self, reason: str) -> dict:
        with self._lock:
            self.stats["refused"] += 1
            self.reasons[reason] = self.reasons.get(reason, 0) + 1
        return {"ok": False, "reason": reason}

    def note_fallback(self, run_id: str, reason: str) -> None:
        with self._lock:
            if run_id not in self._runs:
                return
            self.stats["fallbacks"] += 1
            key = f"gate's own Edge: {reason or 'no reason'}"
            self.reasons[key] = self.reasons.get(key, 0) + 1

    def lease(self, run_id: str, flags, env_vals=None, exe: str = "") -> dict:
        flavor = flavor_of(flags)
        if flavor is None:
            return self._refuse("flags the pool does not start Edge with")
        if exe and os.path.normcase(os.path.abspath(exe)) != os.path.normcase(os.path.abspath(self.edge_exe)):
            return self._refuse("another msedge.exe")
        env_vals = env_vals if isinstance(env_vals, dict) else {}
        for k in EDGE_ENV_KEYS:
            if str(env_vals.get(k) or "") != str(self._env.get(k) or ""):
                return self._refuse(f"{k} differs for the gate's Edge")
        for _attempt in range(2):
            launch_here = False
            new_lease = False
            with self._lock:
                if self._closed:
                    return {"ok": False, "reason": "pool closed"}
                run = self._runs.get(run_id)
                if run is None:
                    return {"ok": False, "reason": "no such run"}
                e = run.get(flavor)
                if e is None:
                    e = self._take_idle(flavor)
                    if e is None:
                        e = _Edge(flavor)
                        self._all.add(e)
                        launch_here = True
                    run[flavor] = e
                    e.uses += 1
                    new_lease = True
                    self.stats["leases"] += 1
            if launch_here:
                self._launch_counted(e)
            e.ready.wait(self.launch_timeout_s + WARM_TIMEOUT_S + 5)
            if e.ready.is_set() and not e.error and self._healthy(e):
                if new_lease and not launch_here:
                    with self._lock:
                        self.stats["warm"] += 1
                return {"ok": True, "port": e.port, "ws": e.ws, **({"firstPage": e.first_page} if e.first_page else {})}
            with self._lock:   # dead, or never started: forget it, and start a fresh one once
                run = self._runs.get(run_id)
                if run is not None and run.get(flavor) is e:
                    del run[flavor]
                self.stats["replaced"] += 1
            self._discard(e)
        return self._refuse("no Edge could be started")

    def _take_idle(self, flavor: tuple[str, ...]) -> _Edge | None:
        same = [e for e in self._idle if e.flavor == flavor]
        if not same:
            return None
        # ready ones first, the one idle longest last (keeps the hottest in use)
        same.sort(key=lambda e: (e.ready.is_set() and not e.error, e.idle_since), reverse=True)
        e = same[0]
        self._idle.remove(e)
        return e

    def release_run(self, run_id: str) -> None:
        drop: list[_Edge] = []
        with self._lock:
            run = self._runs.pop(run_id, None)
            if run is None:
                return
            if run:
                self.stats["pooledRuns"] += 1
                self._served.add(run_id)
            for e in run.values():
                dead = bool(e.error) or (e.proc is not None and e.proc.poll() is not None)
                if self._closed or dead:
                    drop.append(e)
                elif e.uses >= self.recycle:
                    self.stats["recycled"] += 1
                    drop.append(e)
                else:
                    e.idle_since = time.monotonic()
                    self._idle.append(e)
            active = sum(len(r) for r in self._runs.values())
            cap = min(self.size, max(0, self.size + 1 - active))
            while len(self._idle) > cap:
                victim = min(self._idle, key=lambda x: (x.ready.is_set() and not x.error, x.idle_since))
                self._idle.remove(victim)
                drop.append(victim)
        for e in drop:
            self._discard(e)

    def _discard(self, e: _Edge) -> None:
        e.discarded = True
        with self._lock:
            self._all.discard(e)
            if e in self._idle:
                self._idle.remove(e)
        t = threading.Thread(target=self._killer_safe, args=(e,), name="edge-pool-reap", daemon=True)
        t.start()
        with self._lock:
            self._reapers = [r for r in self._reapers if r.is_alive()] + [t]

    def _killer_safe(self, e: _Edge) -> None:
        if not e.ready.wait(2.0):
            # A launch still running: end its Edge now (its thread then gives up quickly), and again once it has.
            try:
                self._killer(e)
            except Exception:   # noqa: BLE001
                pass
            e.ready.wait(self.launch_timeout_s + WARM_TIMEOUT_S + 5)
        try:
            self._killer(e)
        except Exception:   # noqa: BLE001
            pass

    # ---- real Edges ----------------------------------------------------------------------------------------------
    def _launch_counted(self, e: _Edge, ahead: bool = False) -> None:
        try:
            if ahead and self.respect_quiet:
                # No suite's Edge: it waits out a speed gate's quiet window as a light suite would. An Edge started for
                # a gate's lease does not: that gate already holds its light seat.
                t_q = time.monotonic()
                limit = t_q + quiet_wait_s(self._env)
                while not self._closed and not e.discarded and time.monotonic() < limit and self._is_quiet():
                    time.sleep(1.0)
                waited = time.monotonic() - t_q
                if waited >= 1.0:
                    with self._lock:
                        self.stats["quietWaitSecs"] = round(self.stats["quietWaitSecs"] + waited, 1)
            if self._closed or e.discarded:
                raise RuntimeError("pool closed" if self._closed else "Edge given up on before it started")
            e.started_at = time.monotonic()
            self._launcher(e)
            with self._lock:
                self.stats["started"] += 1
        except Exception as exc:   # noqa: BLE001
            e.error = str(exc)[:200] or exc.__class__.__name__
            with self._lock:
                self.stats["launchFailures"] += 1
                key = f"start failed: {e.error[:80]}"
                self.reasons[key] = self.reasons.get(key, 0) + 1
            try:   # an Edge that failed to start ends now (it may be outside the job), not at its next lease or trim
                self._killer(e)
            except Exception:   # noqa: BLE001
                pass
        finally:
            e.ready.set()

    def _launch_edge(self, e: _Edge) -> None:
        if self._closed or e.discarded:
            raise RuntimeError("pool closed" if self._closed else "Edge given up on before it started")
        e.dir = tempfile.mkdtemp(prefix=DIR_PREFIX)
        # A port of its own, never 0: Edge 158 started with --remote-debugging-port=0 sets navigator.webdriver on every
        # page, with or without --enable-automation (found 2026-12-09: verify_seat_preview_resume.mjs, which runs
        # without automation, failed 5 checks in the pool and passed cold). The gates name a port too.
        want_port = _free_port()
        cmd = [self.edge_exe, *e.flavor, *INERT_FLAGS, f"--remote-debugging-port={want_port}",
               f"--user-data-dir={e.dir}", "about:blank"]
        child_env = {k: v for k, v in self._env.items() if k not in (URL_ENV, TOKEN_ENV, RUN_ENV)}
        e.proc = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                  env=child_env, creationflags=_CREATE_NO_WINDOW if os.name == "nt" else 0)
        if os.name == "nt" and not (self._job is not None and self._job.add(e.proc)):
            raise RuntimeError("Edge could not be put in the pool's job")   # _killer_safe ends it
        # Edge writes no DevToolsActivePort for a port it was given: ask the port itself. The warm step then checks the
        # browser answering there is this process (another one could have taken the port in between).
        deadline = time.monotonic() + self.launch_timeout_s
        while time.monotonic() < deadline:
            if self._closed or e.discarded:
                raise RuntimeError("pool closed" if self._closed else "Edge given up on while starting")
            if e.proc.poll() is not None:
                raise RuntimeError(f"Edge ended during start (exit {e.proc.returncode})")
            ver = _version(want_port, timeout=1.0)
            ws = str((ver or {}).get("webSocketDebuggerUrl") or "")
            if ws.startswith(f"ws://127.0.0.1:{want_port}/devtools/browser/"):
                if e.ahead and self.respect_quiet and self._is_quiet():
                    # A speed gate began timing while this Edge started: no warm-up churn now; a gate's lease starts
                    # one under its own seat instead.
                    raise RuntimeError("a speed gate began timing while it started")
                e.port = want_port
                e.ws = ws
                self._warm(e, child_env)
                return
            time.sleep(0.05)
        raise RuntimeError(f"Edge did not open its DevTools port within {self.launch_timeout_s:.0f} s")

    def _warm(self, e: _Edge, child_env: dict) -> None:
        """Past the few seconds after start-up in which a new Edge holds up a new page once (_edge_pool_shim.mjs warm),
        after checking the browser on the port is this Edge (its pid). No Node: no pool (why_no_pool), so no Edge."""
        if not self.node_exe:
            raise RuntimeError("no Node to check and warm the Edge")
        ago_ms = int(max(0.0, time.monotonic() - e.started_at) * 1000)
        warm_env = {k: v for k, v in child_env.items() if k != "NODE_OPTIONS"}
        pid = e.proc.pid if e.proc is not None else 0
        try:
            out = subprocess.run([self.node_exe, SHIM_FILE, "--warm", e.ws, str(ago_ms), str(pid)], capture_output=True, text=True,
                                 timeout=WARM_TIMEOUT_S, env=warm_env, stdin=subprocess.DEVNULL, check=False,
                                 creationflags=_CREATE_NO_WINDOW if os.name == "nt" else 0)
        except subprocess.TimeoutExpired as exc:
            raise RuntimeError("Edge did not settle after start") from exc
        if out.returncode != 0:
            raise RuntimeError(f"Edge did not settle after start: {(out.stderr or out.stdout or '').strip()[:120]}")
        try:
            first = json.loads((out.stdout or "").strip().splitlines()[-1]).get("firstPage")
        except (ValueError, IndexError, AttributeError):
            first = None
        if not (isinstance(first, str) and re.fullmatch(r"[0-9A-Fa-f]{16,64}", first)):
            raise RuntimeError("Edge's own first page not found after warm-up")
        e.first_page = first

    def _edge_healthy(self, e: _Edge) -> bool:
        return e.proc is not None and e.proc.poll() is None and _ping(e.port)

    def _kill_edge(self, e: _Edge) -> None:
        p = e.proc
        if p is not None and p.poll() is None:
            if os.name == "nt":
                try:
                    subprocess.run(["taskkill", "/F", "/T", "/PID", str(p.pid)], capture_output=True, timeout=30,
                                   check=False)
                except (OSError, subprocess.SubprocessError):
                    pass
            if p.poll() is None:
                try:
                    p.kill()
                except OSError:
                    pass
            try:
                p.wait(timeout=10)
            except subprocess.TimeoutExpired:
                pass
        if e.dir:
            for _ in range(10):
                shutil.rmtree(e.dir, ignore_errors=True)
                if not os.path.exists(e.dir):
                    break
                time.sleep(0.3)

    # ---- report --------------------------------------------------------------------------------------------------
    def summary(self) -> str:
        s = self.stats
        line = (f"Edge pool: {s['pooledRuns']} of {s['runs']} gate run(s) in a pooled context, {s['warm']} of "
                f"{s['leases']} lease(s) on a warm Edge; {s['started']} Edge(s) started ({s['startedAhead']} ahead), "
                f"{s['recycled']} recycled, {s['replaced']} replaced; {s['fallbacks'] + s['refused']} launch(es) left "
                f"to the gate")
        if s["quietWaitSecs"]:
            line += f"; Edges started ahead waited {s['quietWaitSecs']:.0f} s for a speed gate's quiet window"
        if self.reasons:
            line += " (" + "; ".join(f"{k}: {v}" for k, v in sorted(self.reasons.items(), key=lambda kv: -kv[1])[:4]) + ")"
        return line


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _version(port: int, timeout: float = PING_TIMEOUT_S) -> dict | None:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{int(port)}/json/version", timeout=timeout) as r:
            doc = json.loads(r.read().decode("utf-8")) if r.status == 200 else None
            return doc if isinstance(doc, dict) else None
    except (OSError, ValueError):
        return None


def _ping(port: int, timeout: float = PING_TIMEOUT_S) -> bool:
    return "webSocketDebuggerUrl" in (_version(port, timeout) or {})


def why_no_pool(n_gates: int, *, node_exe: str | None, env: dict | None = None) -> str:
    """'' when a pool should be opened for `n_gates` node gates, else the reason it is not."""
    if not pool_requested(env):
        return f"{POOL_ENV}=off"
    if os.name != "nt":
        return "not Windows"
    if n_gates < MIN_POOLED_GATES:
        return f"{n_gates} node gate(s) to run"
    if not find_edge():
        return "msedge.exe not found"
    if not os.path.isfile(SHIM_FILE):
        return "build/_edge_pool_shim.mjs missing"
    if not node_supports_shim(node_exe):
        return f"needs Node {MIN_NODE_MAJOR}+ itself"
    return ""


@contextlib.contextmanager
def open_pool(size: int, scripts: list[str], *, node_exe: str | None, leader: bool = False,
              env_extra: dict | None = None, log: Callable[[str], None] = print):
    """An EdgePool for the light tier (closed, its Edges ended, on leaving), or None when it should not run.
    `scripts`: the node gates the tier will run (not kept, not set aside). `leader`: the release leader's sync, whose
    Edges started ahead do not wait for a quiet window (its suites never do). `env_extra`: the env the tier gives its
    gates (ISABI_LIGHT_SUITES_WAIT_MS among it), so Edges started ahead wait for a quiet window as long as they do."""
    eligible = [s for s in scripts if gate_may_pool(s)[0]]
    reason = why_no_pool(len(eligible), node_exe=node_exe)
    if reason:
        if pool_requested() and len(eligible) >= MIN_POOLED_GATES:
            log(f"Edge pool: not used ({reason}); each light gate starts its own Edge.")
        yield None
        return
    sweep_stale_dirs()
    edge = find_edge()
    pool = EdgePool(size, edge_exe=edge or "", node_exe=node_exe, respect_quiet=not leader,
                    env={**os.environ, **(env_extra or {})})
    try:
        pool.start()
    except OSError as exc:
        log(f"Edge pool: not used ({exc}); each light gate starts its own Edge.")
        pool.close()
        yield None
        return
    ahead = plan_prewarm([predict_flavor(s) for s in eligible], pool.size)
    pool.prewarm(ahead)
    log(f"Edge pool: {len(ahead)} warm Edge(s) for {len(eligible)} light browser gate(s) "
        f"({POOL_ENV}=off starts one Edge per gate).")
    try:
        yield pool
    finally:
        pool.close()
        log(pool.summary())
