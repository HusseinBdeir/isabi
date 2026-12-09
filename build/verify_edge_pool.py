"""build/verify_edge_pool.py: checks of the warm Edge pool of the light_browser tier (build/_edge_pool.py,
build/_edge_pool_shim.mjs, sync_app.py wiring).

  1. Pool logic with stand-in Edges (no browser): flavors, which gates may use the pool, the Edges started ahead,
     leases (warm, started for the lease, replaced when dead, refused), release, idle cap, recycling, closing, the
     broker's token, and the two flag lists (Python and shim) agreeing.
  2. The shim's launch parser (node): which spawns it serves and which it leaves to the gate's own Edge.
  3. sync_app.py wiring: the light tier opens the pool; a gate's second run never uses it.
  4. With a real Edge (Windows, Edge and Node 22+ present; otherwise said and skipped): a stand-in gate that starts Edge
     the way the gates do sees the same page in a pooled context as in its own cold Edge (sizes, position, focus,
     webdriver, storage quota, service worker, Cache, IndexedDB, OPFS, notification and permission answers), nothing of
     the run before it, an empty profile folder, kill() and 'exit' as from a child process; a gate that ends without
     kill() leaves no page behind; a flag the pool does not know, a restart on one profile and the browser target are
     left to (or refused for) the gate's own Edge; closing the pool ends its Edges.
Exit 0 when all pass, 1 otherwise.
"""
from __future__ import annotations

import http.server
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import _edge_pool as EP  # noqa: E402

RESULTS: list[bool] = []


def check(ok: bool, name: str, detail=None) -> None:
    RESULTS.append(bool(ok))
    extra = "" if detail is None else f" :: {json.dumps(detail, default=str)[:600]}"
    print(f"{'ok   ' if ok else 'FAIL '} {name}{extra}", flush=True)


# ---------------------------------------------------------------------------------------------------------------------
# 1. Pool logic with stand-in Edges
# ---------------------------------------------------------------------------------------------------------------------
A = ("--disable-gpu", "--disable-ipc-flooding-protection", "--enable-automation", "--headless=new")
B = ("--disable-gpu", "--enable-automation", "--headless=new")
C = ("--disable-gpu", "--headless=new")


class FakeProc:
    def __init__(self) -> None:
        self.rc = None

    def poll(self):
        return self.rc


class Fakes:
    def __init__(self) -> None:
        self.launched: list = []
        self.killed: list = []
        self.fail_next = 0
        self.unhealthy: set = set()
        self.port = 40000

    def launcher(self, e) -> None:
        if self.fail_next > 0:
            self.fail_next -= 1
            raise RuntimeError("stand-in start failed")
        self.port += 1
        e.port = self.port
        e.ws = f"ws://127.0.0.1:{self.port}/devtools/browser/x"
        e.proc = FakeProc()
        self.launched.append(e)

    def healthy(self, e) -> bool:
        return e.port not in self.unhealthy and e.proc is not None and e.proc.poll() is None

    def killer(self, e) -> None:
        if e.proc is not None:
            e.proc.rc = 1
        self.killed.append(e)


def make_pool(size: int = 2, recycle: int = 12, env: dict | None = None):
    f = Fakes()
    pool = EP.EdgePool(size, edge_exe=r"C:\Edge\msedge.exe", recycle=recycle, launcher=f.launcher, healthy=f.healthy,
                       killer=f.killer, env=env if env is not None else {"TZ": ""})
    pool.url = "http://127.0.0.1:1/lease"   # no broker needed for direct lease() calls
    return pool, f


def wait_reapers(pool) -> None:
    for t in list(pool._reapers):   # noqa: SLF001
        t.join(timeout=10)


def section_1() -> None:
    # 1a flavors
    check(EP.flavor_of(["--headless=new", "--enable-automation", "--disable-gpu", "--no-first-run"]) == B
          and EP.flavor_of(["--headless", "--disable-gpu", "--no-default-browser-check"]) == C
          and EP.flavor_of(["--disable-ipc-flooding-protection", "--headless=new", "--enable-automation", "--disable-gpu",
                            "--disable-gpu"]) == A,
          "1a flavor: sorted, --headless read as --headless=new, the two inert flags left out, repeats folded")
    check(EP.flavor_of(["--headless=new", "--lang=fr"]) is None and EP.flavor_of(["--enable-automation"]) is None
          and EP.flavor_of("--headless=new") is None and EP.flavor_of(None) is None
          and EP.flavor_of(["--headless=new", 3]) is None,
          "1a flavor: an unknown flag, no headless, or a list that is not a list of text cannot be served")

    # 1b which gate texts may use the pool
    tmp = tempfile.mkdtemp(prefix="verify-edge-pool-")
    try:
        def gate(name: str, text: str) -> str:
            p = os.path.join(tmp, name)
            with open(p, "w", encoding="utf-8") as fh:
                fh.write(text)
            return p
        plain = gate("plain.mjs", "const EDGE = 'msedge.exe'; spawn(EDGE, ['--headless=new', '--enable-automation', "
                                  "'--disable-gpu']);")
        opted = gate("opted.mjs", "// edge-pool: off\nconst EDGE = 'msedge.exe';")
        browser1 = gate("b1.mjs", "msedge; await send('Target.createTarget', { url });")
        browser2 = gate("b2.mjs", "msedge; await send('Browser.close');")
        browser3 = gate("b3.mjs", "msedge; ws = new WebSocket(v.webSocketDebuggerUrl.replace('/devtools/browser/', 'x'));")
        page_level = gate("p.mjs", "msedge; await send('Target.setAutoAttach', {}); launchParityBrowser.x();")
        no_edge = gate("n.mjs", "console.log(1)")
        check(EP.gate_may_pool(plain) == (True, "") and EP.gate_may_pool(page_level) == (True, ""),
              "1b a gate that starts Edge and speaks to its page (Target.setAutoAttach included) may use the pool")
        check(not EP.gate_may_pool(opted)[0] and not EP.gate_may_pool(browser1)[0] and not EP.gate_may_pool(browser2)[0]
              and not EP.gate_may_pool(browser3)[0] and not EP.gate_may_pool(no_edge)[0]
              and not EP.gate_may_pool(os.path.join(tmp, "missing.mjs"))[0],
              "1b 'edge-pool: off', browser-target calls (Target.createTarget, Browser.*, /devtools/browser), no Edge, "
              "no file: not pooled",
              [EP.gate_may_pool(p)[1] for p in (opted, browser1, browser2, browser3, no_edge)])
        check(EP.predict_flavor(plain) == B, "1b the flavor a gate will ask for is guessed from its text",
              EP.predict_flavor(plain))
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

    # 1c Edges started ahead
    big = EP.plan_prewarm([A] * 24 + [B] * 10 + [C], 4)
    check(sorted(big) == sorted([A, A, A, B]) and sorted(EP.plan_prewarm([A, B], 4)) == sorted([A, B])
          and EP.plan_prewarm([A] * 5, 1) == [A] and EP.plan_prewarm([], 3) == [],
          "1c Edges started ahead: at most one per worker and per gate, shared out by how many gates want each flavor",
          {"24A+10B+1C, 4 workers": ["A" if f == A else "B" if f == B else "C" for f in big]})

    # 1d NODE_OPTIONS
    opt = EP.node_options_with_shim("")
    check(opt.startswith("--import=file:///") and opt.endswith("_edge_pool_shim.mjs") and " " not in opt
          and EP.node_options_with_shim("--max-old-space-size=4096") == f"--max-old-space-size=4096 {opt}"
          and EP.node_options_with_shim(opt) == opt,
          "1d NODE_OPTIONS gets --import=<shim file URI> once, after what was there", opt)

    # 1e leases
    pool, f = make_pool(2)
    pool.prewarm([A, A])
    for e in list(pool._all):   # noqa: SLF001
        e.ready.wait(5)
    r1, r2, r3 = "run1", "run2", "run3"
    for r in (r1, r2, r3):
        pool._runs[r] = {}   # noqa: SLF001
    a1 = pool.lease(r1, list(A))
    a2 = pool.lease(r2, list(A))
    b3 = pool.lease(r3, list(B) + ["--no-first-run"])
    again = pool.lease(r1, list(A))
    check(a1["ok"] and a2["ok"] and a1["port"] != a2["port"] and b3["ok"] and again == a1
          and pool.stats["warm"] == 2 and pool.stats["leases"] == 3 and len(f.launched) == 3,
          "1e two gates get the two Edges started ahead, a third flavor gets an Edge started for it, a second launch "
          "by one gate shares its Edge", pool.stats)
    for r in (r1, r2, r3):
        pool.release_run(r)
    wait_reapers(pool)
    check(len(pool._idle) == 2 and len(f.killed) == 1,   # noqa: SLF001
          "1e released Edges wait idle, at most one per worker (the oldest beyond that is ended)",
          {"idle": len(pool._idle), "killed": len(f.killed)})   # noqa: SLF001

    # dead Edge replaced; start failures refused; recycling
    pool._runs["r4"] = {}   # noqa: SLF001
    idle_a = [e for e in pool._idle if e.flavor == A]   # noqa: SLF001
    for e in idle_a:
        f.unhealthy.add(e.port)
    a4 = pool.lease("r4", list(A))
    check(a4["ok"] and a4["port"] not in f.unhealthy and pool.stats["replaced"] >= 1,
          "1e an Edge that stopped answering is ended and replaced by a fresh one", pool.stats)
    pool.release_run("r4")
    f.fail_next = 2
    pool._runs["r5"] = {}   # noqa: SLF001
    c5 = pool.lease("r5", list(C))
    check(not c5["ok"] and pool.stats["launchFailures"] >= 2,
          "1e an Edge that cannot be started (twice) is refused: the gate starts its own", c5)
    pool.release_run("r5")
    pool.close()
    wait_reapers(pool)
    check(all(e.proc is None or e.proc.poll() is not None for e in f.launched) and not pool._all,   # noqa: SLF001
          "1e closing the pool ends every Edge it started")

    pool, f = make_pool(1, recycle=2)
    ports = []
    for i in range(3):
        pool._runs[f"q{i}"] = {}   # noqa: SLF001
        ports.append(pool.lease(f"q{i}", list(A))["port"])
        pool.release_run(f"q{i}")
    check(ports[0] == ports[1] != ports[2] and pool.stats["recycled"] == 1,
          "1e an Edge is replaced after its recycle count of leases", {"ports": ports, "stats": pool.stats})
    pool.close()

    # refusals
    pool, f = make_pool(1, env={"TZ": "Asia/Beirut"})
    pool._runs["z"] = {}   # noqa: SLF001
    refusals = [
        pool.lease("z", ["--headless=new", "--lang=fr"]),
        pool.lease("z", list(A), {"TZ": "UTC"}),
        pool.lease("z", list(A), {"TZ": "Asia/Beirut"}, exe=r"C:\Other\msedge.exe"),
        pool.lease("nope", list(A), {"TZ": "Asia/Beirut"}),
    ]
    ok_tz = pool.lease("z", list(A), {"TZ": "Asia/Beirut"},
                       exe=r"c:\edge\MSEDGE.exe" if os.name == "nt" else r"C:\Edge\msedge.exe")
    check(not any(r["ok"] for r in refusals) and ok_tz["ok"],
          "1e refused: a flag the pool does not know, a TZ that differs, another msedge.exe, an unknown run; the same "
          "msedge.exe in other letter case is served", [r.get("reason") for r in refusals])
    pool.close()

    # checkout env
    pool, f = make_pool(1)
    tmpd = tempfile.mkdtemp(prefix="verify-edge-pool-")
    try:
        ok_gate = os.path.join(tmpd, "g.mjs")
        no_gate = os.path.join(tmpd, "h.mjs")
        with open(ok_gate, "w", encoding="utf-8") as fh:
            fh.write("spawn('msedge.exe', [])")
        with open(no_gate, "w", encoding="utf-8") as fh:
            fh.write("// edge-pool: off\nspawn('msedge.exe', [])")
        with pool.checkout(ok_gate) as env_ok, pool.checkout(no_gate) as env_no:
            run_id = env_ok.get(EP.RUN_ENV)
            check(env_no == {} and env_ok.get(EP.TOKEN_ENV) == pool.token and run_id in pool._runs   # noqa: SLF001
                  and "_edge_pool_shim.mjs" in env_ok.get("NODE_OPTIONS", ""),
                  "1e a checkout gives the gate the shim, the broker, the token and its own run; an opted-out gate gets nothing")
        check(run_id not in pool._runs, "1e the run ends with the gate's checkout")   # noqa: SLF001
    finally:
        shutil.rmtree(tmpd, ignore_errors=True)
        pool.close()

    # broker token
    pool, f = make_pool(1)
    pool.start()
    try:
        def post(body: dict) -> tuple[int, dict]:
            req = urllib.request.Request(pool.url, data=json.dumps(body).encode(), method="POST",
                                         headers={"Content-Type": "application/json"})
            try:
                with urllib.request.urlopen(req, timeout=10) as r:
                    return r.status, json.loads(r.read())
            except urllib.error.HTTPError as exc:
                return exc.code, {}
        pool._runs["t"] = {}   # noqa: SLF001
        bad = post({"token": "x" * 32, "run": "t", "flags": list(A)})
        good = post({"token": pool.token, "run": "t", "flags": list(A), "env": {"TZ": ""}})
        check(bad[0] == 403 and good[0] == 200 and good[1].get("ok") and good[1].get("port"),
              "1e the broker answers only with the pool's token, on 127.0.0.1", {"bad": bad[0], "good": good})
    finally:
        pool.close()

    # gates that judge elapsed time keep their own Edge (in-memory storage times differently)
    tmpt = tempfile.mkdtemp(prefix="verify-edge-pool-")
    try:
        def tgate(name: str, text: str) -> tuple[bool, str]:
            p = os.path.join(tmpt, name)
            with open(p, "w", encoding="utf-8") as fh:
                fh.write("const EDGE = 'msedge.exe';\n" + text)
            return EP.gate_may_pool(p)
        timed = [tgate("t1.mjs", "check(mfgSalesMs < 2500, 'x');"), tgate("t2.mjs", "// 27k-row <500ms budget"),
                 tgate("t3.mjs", "const Budget = 300;"), tgate("t4.mjs", "if (elapsed_ms <= (LIMIT_60)) {}")]
        untimed = [tgate("u1.mjs", "for (let i = 0; i < 100; i++) {}"), tgate("u2.mjs", "if (items < 100) {}"),
                   tgate("u3.mjs", "const readyMs = Date.now() - t0;")]
        check(all(not ok and why.startswith("judges elapsed time") for ok, why in timed) and all(ok for ok, _ in untimed),
              "1h a gate that holds the page to a time limit starts its own Edge; ordinary comparisons do not count",
              {"timed": timed, "untimed": untimed})
    finally:
        shutil.rmtree(tmpt, ignore_errors=True)

    # pool profile folders a killed sync left behind are swept after 6 hours
    tmps = tempfile.mkdtemp(prefix="verify-edge-pool-")
    try:
        old = time.time() - 7 * 3600
        made = {}
        for name in ("mfg-edge-pool-old", "isabi-edge-pool-old", "mfg-edge-pool-new", "mfg-other-old"):
            d = os.path.join(tmps, name)
            os.makedirs(os.path.join(d, "Default"))
            if name.endswith("-old"):
                os.utime(d, (old, old))
            made[name] = d
        swept = EP.sweep_stale_dirs(tmp=tmps)
        left = sorted(n for n, d in made.items() if os.path.exists(d))
        check(swept == 2 and left == ["mfg-edge-pool-new", "mfg-other-old"] and EP.DIR_PREFIX.startswith("mfg-"),
              "1i pool profile folders older than 6 h are swept (a sync killed mid-tier leaves them); new ones and other "
              "gates' folders stay; the prefix is one isabi-app's _test_profiles.mjs sweeps too", {"left": left})
    finally:
        shutil.rmtree(tmps, ignore_errors=True)

    # served: the pool gave the run an Edge (not only offered one)
    pool_s, f_s = make_pool(1)
    tmpg = tempfile.mkdtemp(prefix="verify-edge-pool-")
    try:
        g = os.path.join(tmpg, "g.mjs")
        with open(g, "w", encoding="utf-8") as fh:
            fh.write("spawn('msedge.exe', [])")
        with pool_s.checkout(g) as env_a:
            pool_s.lease(env_a[EP.RUN_ENV], list(A))
            served_during = env_a.served
        with pool_s.checkout(g) as env_b:
            pass
        check(served_during and env_a.served and not env_b.served and not EP.LeaseEnv().served,
              "1j a run counts as served by the pool only when it got an Edge (during the run and after it)")
    finally:
        shutil.rmtree(tmpg, ignore_errors=True)
        pool_s.close()

    # no Windows job, no pool; an Edge given up on while it waits is never started
    if os.name == "nt":
        real_job = EP._Job   # noqa: SLF001

        class _NoJob:
            handle = None

            def add(self, _p) -> bool:
                return False

            def close(self) -> None:
                return None
        EP._Job = _NoJob   # noqa: SLF001
        try:
            pool_j, _f = make_pool(1)
            try:
                pool_j.start()
                refused_nojob = False
            except OSError:
                refused_nojob = True
            pool_j.close()
        finally:
            EP._Job = real_job   # noqa: SLF001
        check(refused_nojob, "1k without a Windows job to end its Edges with sync_app.py, the pool does not start")
    f_d = Fakes()
    pool_d = EP.EdgePool(1, edge_exe="msedge.exe", launcher=f_d.launcher, healthy=f_d.healthy, killer=f_d.killer,
                         env={"ISABI_LIGHT_SUITES_WAIT_MS": "20000"}, respect_quiet=True, is_quiet=lambda: True)
    pool_d.prewarm([A])
    e_d = next(iter(pool_d._all))   # noqa: SLF001
    time.sleep(0.3)
    pool_d._discard(e_d)   # noqa: SLF001
    gave_up = e_d.ready.wait(5.0)
    pool_d.close()
    check(gave_up and not f_d.launched and e_d.error,
          "1k an Edge started ahead that is given up on while it waits for a quiet window is never started",
          {"error": e_d.error, "launched": len(f_d.launched)})

    # quiet window of a timing speed gate (_browser_slot.mjs inspectQuietMark)
    tmpq = tempfile.mkdtemp(prefix="verify-edge-pool-")
    try:
        lock = os.path.join(tmpq, "slot.lock")
        qenv = {"ISABI_BROWSER_SLOT_FILE": lock}
        now_ms = time.time() * 1000

        def mark(doc: dict | None) -> bool:
            if doc is None:
                if os.path.exists(lock + ".quiet"):
                    os.remove(lock + ".quiet")
            else:
                with open(lock + ".quiet", "w", encoding="utf-8") as fh:
                    json.dump(doc, fh)
            return EP.quiet_window_live(qenv)
        gone = subprocess.run([sys.executable, "-c", "import os; print(os.getpid())"], capture_output=True, text=True,
                              check=False)
        dead_pid = int(gone.stdout.strip() or 0)
        live_doc = {"token": "t", "pid": os.getpid(), "atMs": now_ms, "untilMs": now_ms + 60_000}
        states = {
            "live": mark(live_doc),
            "past": mark({**live_doc, "untilMs": now_ms - 1000}),
            "deadPid": mark({**live_doc, "pid": dead_pid}),
            "noToken": mark({**live_doc, "token": ""}),
            "tooFar": mark({**live_doc, "untilMs": now_ms + 2 * 3600 * 1000}),
            "none": mark(None),
        }
        mark(live_doc)
        states["slotOff"] = EP.quiet_window_live({**qenv, "ISABI_BROWSER_SLOT": "off"})
        check(states == {"live": True, "past": False, "deadPid": False, "noToken": False, "tooFar": False, "none": False,
                         "slotOff": False},
              "1g a speed gate's quiet mark is read as _browser_slot.mjs reads it (live, ended, dead process, no token, "
              "too far ahead, none, ISABI_BROWSER_SLOT=off)", states)
    finally:
        shutil.rmtree(tmpq, ignore_errors=True)

    quiet = {"on": True}
    f_q = Fakes()
    pool_q = EP.EdgePool(2, edge_exe="msedge.exe", launcher=f_q.launcher, healthy=f_q.healthy, killer=f_q.killer,
                         env={"ISABI_LIGHT_SUITES_WAIT_MS": "8000"}, respect_quiet=True, is_quiet=lambda: quiet["on"])
    pool_q.url = "http://127.0.0.1:1/lease"
    pool_q._runs["g"] = {}   # noqa: SLF001
    pool_q.prewarm([A])
    t_l = time.monotonic()
    leased_b = pool_q.lease("g", list(B))   # started for a gate holding its light seat: does not wait
    lease_secs = time.monotonic() - t_l
    time.sleep(1.2)
    ahead_waiting = len(f_q.launched) == 1
    quiet["on"] = False
    for e in list(pool_q._all):   # noqa: SLF001
        e.ready.wait(5)
    check(leased_b["ok"] and lease_secs < 1.0 and ahead_waiting and len(f_q.launched) == 2
          and pool_q.stats["quietWaitSecs"] >= 1.0,
          "1g an Edge started ahead waits while a speed gate times; one started for a gate's lease does not",
          {"leaseSecs": round(lease_secs, 2), "stats": pool_q.stats})
    pool_q.close()
    f_l = Fakes()
    pool_l = EP.EdgePool(1, edge_exe="msedge.exe", launcher=f_l.launcher, healthy=f_l.healthy, killer=f_l.killer,
                         env={"ISABI_LIGHT_SUITES_WAIT_MS": "2000"}, respect_quiet=False, is_quiet=lambda: True)
    pool_l.prewarm([A])
    leader_ready = all(e.ready.wait(1.0) for e in list(pool_l._all))   # noqa: SLF001
    pool_l.close()
    f_b = Fakes()
    pool_b = EP.EdgePool(1, edge_exe="msedge.exe", launcher=f_b.launcher, healthy=f_b.healthy, killer=f_b.killer,
                         env={"ISABI_LIGHT_SUITES_WAIT_MS": "1500"}, respect_quiet=True, is_quiet=lambda: True)
    t_b = time.monotonic()
    pool_b.prewarm([A])
    bounded = all(e.ready.wait(6.0) for e in list(pool_b._all)) and time.monotonic() - t_b < 5.0   # noqa: SLF001
    pool_b.close()
    check(leader_ready and bounded,
          "1g the release leader's Edges never wait for a quiet window; anyone else's wait at most "
          "ISABI_LIGHT_SUITES_WAIT_MS", {"leader": leader_ready, "bounded": bounded})

    # Python and shim agree on the flags
    shim = open(EP.SHIM_FILE, encoding="utf-8").read()

    def js_set(name: str) -> set[str]:
        m = re.search(rf"export const {name} = new Set\(\[(.*?)\]\)", shim, re.S)
        return set(re.findall(r"'([^']+)'", m.group(1))) if m else set()
    m_env = re.search(r"export const EDGE_ENV_KEYS = \[(.*?)\]", shim, re.S)
    check(js_set("FLAVOR_FLAGS") == set(EP.FLAVOR_FLAGS) and js_set("INERT_FLAGS") == set(EP.INERT_FLAGS)
          and m_env is not None and tuple(re.findall(r"'([^']+)'", m_env.group(1))) == EP.EDGE_ENV_KEYS,
          "1f _edge_pool.py and _edge_pool_shim.mjs name the same flags and env keys")


# ---------------------------------------------------------------------------------------------------------------------
# 2. The shim's launch parser
# ---------------------------------------------------------------------------------------------------------------------
PARSE_JS = r"""
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const { parseEdgeLaunch, scriptMayPool, BROWSER_LEVEL_RX, TIMING_RX, OPT_OUT_MARK } = await import(process.argv[2]);
const E = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'mfg-verify-edge-pool-'));
const used = fs.mkdtempSync(path.join(os.tmpdir(), 'mfg-verify-edge-pool-'));
fs.writeFileSync(path.join(used, 'Local State'), '{}');
const base = ['--headless=new', '--enable-automation', '--remote-debugging-port=9333', `--user-data-dir=${fresh}`, '--no-first-run', '--disable-gpu', '--window-size=1366,768', 'about:blank'];
const ig = { stdio: 'ignore', windowsHide: true };
const out = {
  typical: parseEdgeLaunch(E, base, ig),
  plainHeadless: parseEdgeLaunch(E, base.map(a => a === '--headless=new' ? '--headless' : a), { stdio: ['ignore', 'ignore', 'ignore'] }),
  noSize: parseEdgeLaunch(E, base.filter(a => !a.startsWith('--window-size')), ig),
  unknownFlag: parseEdgeLaunch(E, [...base, '--lang=fr'], ig),
  stdioPipe: parseEdgeLaunch(E, base, { stdio: 'pipe' }),
  stdioDefault: parseEdgeLaunch(E, base, {}),
  ownEnv: parseEdgeLaunch(E, base, { ...ig, env: process.env }),
  detached: parseEdgeLaunch(E, base, { ...ig, detached: true }),
  startPage: parseEdgeLaunch(E, base.map(a => a === 'about:blank' ? 'http://127.0.0.1:1/' : a), ig),
  noPort: parseEdgeLaunch(E, base.filter(a => !a.startsWith('--remote-debugging-port')), ig),
  port0: parseEdgeLaunch(E, base.map(a => a.startsWith('--remote-debugging-port') ? '--remote-debugging-port=0' : a), ig),
  notHeadless: parseEdgeLaunch(E, base.filter(a => a !== '--headless=new'), ig),
  usedProfile: parseEdgeLaunch(E, base.map(a => a.startsWith('--user-data-dir') ? `--user-data-dir=${used}` : a), ig),
  python: parseEdgeLaunch('python', ['server.py'], ig),
  rules: { browser: BROWSER_LEVEL_RX.source, timing: TIMING_RX.source, mark: OPT_OUT_MARK,
           may: ['spawn(msedge)', '// edge-pool: off', "send('Browser.close')", 'mfgSalesMs < 2500', 'if (items < 100) {}', null].map(t => scriptMayPool(t)) },
};
fs.rmSync(fresh, { recursive: true, force: true }); fs.rmSync(used, { recursive: true, force: true });
console.log(JSON.stringify(out));
"""


def node_exe() -> str | None:
    found = shutil.which("node")
    return found if found and EP.node_supports_shim(found) else None


def section_2(node: str | None) -> None:
    if not node:
        print("SKIP 2 shim launch parser: no Node 22+ on PATH")
        return
    tmp = tempfile.mkdtemp(prefix="verify-edge-pool-")
    try:
        script = os.path.join(tmp, "parse.mjs")
        with open(script, "w", encoding="utf-8") as fh:
            fh.write(PARSE_JS)
        env = {k: v for k, v in os.environ.items() if k not in (EP.URL_ENV, EP.TOKEN_ENV, EP.RUN_ENV, "NODE_OPTIONS")}
        out = subprocess.run([node, script, "file:///" + EP.SHIM_FILE.replace("\\", "/")], capture_output=True,
                             text=True, timeout=60, env=env, check=False)
        try:
            r = json.loads(out.stdout.strip().splitlines()[-1])
        except (ValueError, IndexError):
            check(False, "2 shim launch parser ran", (out.stdout + out.stderr)[-800:])
            return
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    t = r["typical"]
    check(t["ok"] and t["port"] == 9333 and t["size"] == [1366, 768] and t["flags"] == sorted(B)
          and r["plainHeadless"]["ok"] and r["plainHeadless"]["flags"] == sorted(B) and r["noSize"]["ok"]
          and r["noSize"]["size"] is None,
          "2 a gate's usual launch is served (port, window size, flavor without the inert flags; --headless read as new; "
          "stdio 'ignore' or three 'ignore')", {k: r[k] for k in ("typical", "plainHeadless", "noSize")})
    refused = ("unknownFlag", "stdioPipe", "stdioDefault", "ownEnv", "detached", "startPage", "noPort", "port0",
               "notHeadless", "usedProfile")
    check(all(not r[k]["ok"] and r[k]["reason"] for k in refused) and not r["python"]["ok"] and r["python"]["reason"] == "",
          "2 left to the gate's own Edge: another flag, stdio not ignored, an env of its own, detached, a start page, no "
          "or port-0 DevTools port, not headless, a profile already used; other programs untouched",
          {k: r[k].get("reason") for k in refused})
    rules = r.get("rules") or {}
    check(rules.get("browser", "").replace("\\/", "/") == EP._BROWSER_LEVEL_RX.pattern   # noqa: SLF001
          and rules.get("timing") == EP._TIMING_RX.pattern and rules.get("mark") == EP.OPT_OUT_MARK   # noqa: SLF001
          and rules.get("may") == [True, False, False, False, True, False],
          "2 the shim applies gate_may_pool's rules (same patterns) to the script it is loaded into, a gate's child "
          "script included", rules)


# ---------------------------------------------------------------------------------------------------------------------
# 3. sync_app.py wiring
# ---------------------------------------------------------------------------------------------------------------------
def section_3() -> None:
    src = open(os.path.join(HERE, "sync_app.py"), encoding="utf-8").read()
    retry_body = src[src.index("def _exec_gate_retrying("):src.index("def _record_gate_res(")]
    first = re.search(r"res = _exec_gate\((.*?)\)\n", retry_body, re.S)
    again = re.search(r"again = _exec_gate\((.*?)\)\n", retry_body, re.S)
    check(bool(first) and "edge_pool=edge_pool" in first.group(1) and bool(again) and "edge_pool" not in again.group(1)
          and "gate_retries() <= 0" in retry_body,
          "3 a gate's first run may use the pool, its second run never does; no second run (ISABI_GATE_RETRIES=0, "
          "arguments) means no pool")
    check("EP.open_pool(light_workers, runnable_browser_scripts(light_items)" in src
          and "leader=is_leader_sync" in src
          and 'run_tier("light_browser", light_items, light_workers' in src and "edge_pool=edge_pool)" in src
          and "edge_pool.checkout(script) if (edge_pool is not None and interp != \"python\")" in src,
          "3 the light tier opens the pool (the leader's Edges do not wait for a quiet window) and node gates check out "
          "a lease; python gates never do")
    check('("isabi", "build/verify_edge_pool.py", "python")' in src, "3 verify_edge_pool.py is in RELEASE_GATES")
    check("env_extra=light_env" in src and 'tel_payload["edgePoolFlakyGates"]' in src and 'tel_payload["edgePool"]' in src,
          "3 the pool waits for a quiet window as long as the tier's gates (their env), and its counts and pool-only "
          "failures reach the sync telemetry")
    rb = open(os.path.join(HERE, "release_batch.py"), encoding="utf-8").read()
    check(rb.count('"edgePoolFlakyGates"') >= 3,
          "3 release_batch.py carries edgePoolFlakyGates from the sync notes into the batch log")

    # the retry rules, with a stand-in _exec_gate
    import sync_app as SA   # noqa: E402  (imported here: section 1 and 2 do not need it)
    real_exec = SA._exec_gate   # noqa: SLF001
    calls: list[dict] = []

    def fake(first: dict, second: dict):
        def _f(*_a, **k):
            calls.append(k)
            return dict(first) if len(calls) == 1 else dict(second)
        return _f
    fail_pooled = {"ok": False, "rc": 1, "gate": "isabi-app/build/verify_x.mjs", "secs": 700.0, "waited_secs": 0.0,
                   "skipped": False, "stdout_lines": [], "stderr_lines": ["ERROR: release gate x failed"], "edge_pooled": True}
    fail_cold = {**fail_pooled, "edge_pooled": False}
    passed = {"ok": True, "rc": 0, "gate": "isabi-app/build/verify_x.mjs", "secs": 20.0, "skipped": False,
              "stdout_lines": ["OK"], "stderr_lines": []}
    # The retry rules read these; a PC or sync that sets them must not change what this checks.
    saved_env = {k: os.environ.pop(k, None) for k in (SA.GATE_RETRY_ENV, SA.GATE_RETRY_MAX_FIRST_ENV)}
    try:
        SA._exec_gate = fake(fail_pooled, passed)   # noqa: SLF001
        r1 = SA._exec_gate_retrying("isabi-app", "build/verify_x.mjs", "node", 1800, "--skip", edge_pool=object())
        kw1 = list(calls)
        calls.clear()
        SA._exec_gate = fake(fail_cold, passed)   # noqa: SLF001
        r2 = SA._exec_gate_retrying("isabi-app", "build/verify_x.mjs", "node", 1800, "--skip", edge_pool=object())
        calls.clear()
        SA._exec_gate = fake({**fail_pooled, "secs": 30.0}, passed)   # noqa: SLF001
        r3 = SA._exec_gate_retrying("isabi-app", "build/verify_x.mjs", "node", 600, "--skip", edge_pool=object())
    finally:
        SA._exec_gate = real_exec   # noqa: SLF001
        for k, v in saved_env.items():
            if v is not None:
                os.environ[k] = v
    tel: dict = {}
    SA._record_gate_res(tel, r3)   # noqa: SLF001
    check(r1.get("ok") and len(kw1) == 2 and kw1[0].get("edge_pool") is not None and kw1[1].get("edge_pool") is None
          and not r2.get("ok"),
          "3 a first run the pool served gets its second run (without the pool) even past the 600 s rule; a cold first "
          "run past it does not, as before", {"pooled": r1.get("ok"), "cold": r2.get("ok")})
    check(r3.get("ok") and r3.get("edge_pool_first") and not r3.get("flaky")
          and tel.get("edgePoolFlakyGates") == ["isabi-app/build/verify_x.mjs"] and not tel.get("flakyGates")
          and any("warm Edge pool" in ln for ln in r3.get("stdout_lines") or []),
          "3 failed in the pool and passed on its own Edge: reported, counted in edgePoolFlakyGates and never in "
          "flakyGates (flake_quarantine.py reads those)", tel)


# ---------------------------------------------------------------------------------------------------------------------
# 4. With a real Edge
# ---------------------------------------------------------------------------------------------------------------------
PROBE_GATE = r"""
// A stand-in light gate: starts Edge the way build/verify_*.mjs do. Env: PROBE_ORIGIN, PROBE_MODE, PROBE_SIZE, PROBE_EXTRA.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import net from 'node:net'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http';
const EDGE = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find(p => fs.existsSync(p));
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const getJson = url => new Promise((res, rej) => http.get(url, r => { let b = ''; r.on('data', c => b += c); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }).on('error', rej));
async function waitHttp(url, proc) { for (let i = 0; i < 160; i++) { if (proc && proc.exitCode !== null) throw new Error('Edge exited'); try { await getJson(url); return true; } catch { await sleep(250); } } return false; }
const MODE = process.env.PROBE_MODE || 'kill';
// A light seat like every light suite (isabi-app build/_test_profiles.mjs), when that file is at hand.
const TP = process.env.PROBE_PROFILES ? await import(process.env.PROBE_PROFILES) : null;
const DBG = await freePort();
const udd = TP ? TP.makeTestProfileDir('mfg-verify-edge-pool-') : fs.mkdtempSync(path.join(os.tmpdir(), 'mfg-verify-edge-pool-'));
const badHost = () => new Promise(res => { const q = http.request({ host: '127.0.0.1', port: DBG, path: '/json/version', headers: { Host: 'rebind.example' } }, r => { r.resume(); res(r.statusCode); }); q.on('error', () => res('error')); q.end(); });
const args = ['--headless=new', ...(process.env.PROBE_NOAUTO ? [] : ['--enable-automation', '--disable-ipc-flooding-protection']), `--remote-debugging-port=${DBG}`, `--user-data-dir=${udd}`, '--no-first-run', '--disable-gpu', ...(process.env.PROBE_SIZE ? [`--window-size=${process.env.PROBE_SIZE}`] : []), ...JSON.parse(process.env.PROBE_EXTRA || '[]'), 'about:blank'];
const t0 = Date.now();
const edge = spawn(EDGE, args, { stdio: 'ignore', windowsHide: true });
let exitEv = null; edge.on('exit', (c, s) => { exitEv = { c, s }; });
let ws, id = 0; const pend = new Map();
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pend.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async expr => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval'); return r.result.value; };
const out = { mode: MODE };
try {
  if (!(await waitHttp(`http://127.0.0.1:${DBG}/json/version`, edge))) throw new Error('Edge devtools did not start');
  const version = await getJson(`http://127.0.0.1:${DBG}/json/version`);
  const list = await getJson(`http://127.0.0.1:${DBG}/json`);
  const page = list.find(t => t.type === 'page');
  out.readyMs = Date.now() - t0;
  out.pid = typeof edge.pid;
  out.pages = list.filter(t => t.type === 'page').length;
  out.wsOnGatePort = new URL(page.webSocketDebuggerUrl).port === String(DBG);
  out.badHost = await badHost();
  if (MODE === 'browser-ws') {
    out.browserWs = await new Promise(res => { const b = new WebSocket(version.webSocketDebuggerUrl); b.onopen = () => { b.close(); res('open'); }; b.onerror = () => res('refused'); });
  }
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { const p = pend.get(m.id); pend.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); } };
  await send('Runtime.enable'); await send('Page.enable');
  const BLANK = `JSON.stringify({ w: innerWidth, h: innerHeight, ow: outerWidth, oh: outerHeight, sx: screenX, sy: screenY, f: document.hasFocus(), wd: navigator.webdriver, vis: document.visibilityState })`;
  out.blank = JSON.parse(await ev(BLANK));
  if (process.env.PROBE_LATE) {   // a cold window's frame changes a few seconds into a run (a bar appears without automation)
    while (Date.now() - t0 < 12000) await sleep(250);
    out.blankLate = JSON.parse(await ev(BLANK));
  }
  await send('Page.navigate', { url: process.env.PROBE_ORIGIN });
  for (let i = 0; i < 100; i++) { try { if (await ev(`document.readyState === 'complete' && !!document.getElementById('x')`)) break; } catch {} await sleep(50); }
  out.page = JSON.parse(await ev(`(async () => { const o = {};
    o.before = { ls: localStorage.getItem('mark'), cookie: document.cookie, idb: (await indexedDB.databases()).map(d => d.name).sort(), caches: (await caches.keys()).sort(), sw: (await navigator.serviceWorker.getRegistrations()).length };
    const e = await navigator.storage.estimate(); o.quotaMB = Math.round(e.quota / 1e6); o.persisted = await navigator.storage.persisted();
    o.notif = Notification.permission; o.notifPerm = (await navigator.permissions.query({ name: 'notifications' })).state; o.geo = (await navigator.permissions.query({ name: 'geolocation' })).state;
    try { await navigator.serviceWorker.register('/sw.js'); await navigator.serviceWorker.ready; o.sw = 'ok'; } catch (err) { o.sw = 'ERR ' + err.message; }
    try { const c = await caches.open('markc'); await c.put('/k', new Response('v')); o.cache = 'ok'; } catch (err) { o.cache = 'ERR'; }
    try { o.idb = await new Promise((res, rej) => { const q = indexedDB.open('markdb', 1); q.onupgradeneeded = () => q.result.createObjectStore('s'); q.onsuccess = () => { q.result.close(); res('ok'); }; q.onerror = () => rej(q.error); }); } catch (err) { o.idb = 'ERR'; }
    try { await (await navigator.storage.getDirectory()).getFileHandle('f', { create: true }); o.opfs = 'ok'; } catch (err) { o.opfs = 'ERR'; }
    localStorage.setItem('mark', '1'); document.cookie = 'mark=1; max-age=600';
    o.uvpa = await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
    o.langs = navigator.languages.join(','); o.tz = Intl.DateTimeFormat().resolvedOptions().timeZone; o.mem = navigator.deviceMemory; o.hc = navigator.hardwareConcurrency;
    o.wd = navigator.webdriver;
    return JSON.stringify(o); })()`));
  out.size = JSON.parse(await ev(`JSON.stringify({ w: innerWidth, h: innerHeight })`));
  if (MODE === 'exit-only') { ws.close(); if (TP) TP.removeTestProfileDir(udd); process.stdout.write('PROBE ' + JSON.stringify(out) + '\n'); process.exit(0); }
  if (MODE === 'relaunch') {
    edge.kill(); await sleep(400);
    const DBG2 = await freePort();
    const edge2 = spawn(EDGE, args.map(a => a.startsWith('--remote-debugging-port') ? `--remote-debugging-port=${DBG2}` : a), { stdio: 'ignore', windowsHide: true });
    out.relaunchPid = typeof edge2.pid;
    await waitHttp(`http://127.0.0.1:${DBG2}/json/version`, edge2);
    try { execFileSync('taskkill', ['/F', '/T', '/PID', String(edge2.pid)], { stdio: 'ignore' }); } catch {}
  }
} catch (e) {
  out.error = String(e && e.message || e);
} finally {
  try { ws && ws.close(); } catch {}
  out.killReturned = edge.kill();
  await sleep(600);
  out.exitEvent = exitEv; out.exitCode = edge.exitCode; out.signalCode = edge.signalCode;
  try { execFileSync('taskkill', ['/F', '/T', '/PID', String(edge.pid)], { stdio: 'ignore' }); } catch {}
  await sleep(200);
  out.profileFiles = fs.readdirSync(udd).length;
  if (TP) TP.removeTestProfileDir(udd); else fs.rmSync(udd, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  out.totalMs = Date.now() - t0;
  process.stdout.write('PROBE ' + JSON.stringify(out) + '\n');
  process.exit(0);
}
"""


class _Site(http.server.BaseHTTPRequestHandler):
    def do_GET(self) -> None:   # noqa: N802
        if self.path.startswith("/sw.js"):
            body, ctype = b"self.addEventListener('fetch', () => {});", "text/javascript"
        else:
            body, ctype = b"<!doctype html><title>probe</title><p id=x>probe</p>", "text/html"
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_a) -> None:
        return


def run_probe(node: str, script: str, env_extra: dict, mode: str = "kill", size: str = "1366,768",
              extra_flags: list | None = None, automation: bool = True) -> tuple[dict, str]:
    """The probe's result (with "rc", its exit code) and its stderr."""
    env = {k: v for k, v in os.environ.items()
           if k not in (EP.URL_ENV, EP.TOKEN_ENV, EP.RUN_ENV, "NODE_OPTIONS", "PROBE_NOAUTO")}
    env.update(env_extra)
    env.update({"PROBE_MODE": mode, "PROBE_SIZE": size, "PROBE_EXTRA": json.dumps(extra_flags or [])})
    if not automation:
        env["PROBE_NOAUTO"] = "1"
    out = subprocess.run([node, script], capture_output=True, text=True, timeout=600, env=env, check=False)
    line = next((ln for ln in out.stdout.splitlines() if ln.startswith("PROBE ")), "")
    try:
        return {**json.loads(line[6:]), "rc": out.returncode}, out.stderr
    except ValueError:
        return {"error": f"no probe: {(out.stdout + out.stderr)[-500:]}", "rc": out.returncode}, out.stderr


def test_profiles_url() -> str:
    """isabi-app build/_test_profiles.mjs as a file URL (the light seat), or '' when that tree is not at hand."""
    app = os.environ.get("ISABI_APP_SRC") or os.path.join(os.path.dirname(os.path.dirname(HERE)), "isabi-app")
    p = os.path.join(app, "build", "_test_profiles.mjs")
    return Path(p).as_uri() if os.path.isfile(p) else ""


def pages_in(port: int) -> list[str]:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/json/list", timeout=5) as r:
            return [str(t.get("url")) for t in json.loads(r.read()) if t.get("type") == "page"]
    except (OSError, ValueError):
        return ["?"]


def section_4(node: str | None) -> None:
    why = "" if os.name == "nt" else "not Windows"
    why = why or ("" if EP.find_edge() else "msedge.exe not found")
    why = why or ("" if node else "no Node 22+ on PATH")
    if why:
        print(f"SKIP 4 real Edge: {why}")
        return
    # Each probe run takes a light seat as a light suite does (it waits for a speed gate's quiet window and for a seat,
    # and the speed gate's drain sees it); the test's own pool starts its Edges ahead only outside a quiet window.
    profiles = test_profiles_url()
    if not profiles:
        print("note  isabi-app build/_test_profiles.mjs not found: the probe runs take no light seat", flush=True)
    leader = str(os.environ.get("ISABI_BROWSER_SLOT_PRIORITY") or "").strip().lower() == "leader"
    tmp = tempfile.mkdtemp(prefix="verify-edge-pool-")
    site = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Site)
    site.daemon_threads = True
    threading.Thread(target=site.serve_forever, daemon=True).start()
    origin = f"http://127.0.0.1:{site.server_address[1]}/"
    pool = None
    try:
        script = os.path.join(tmp, "probe_gate.mjs")
        with open(script, "w", encoding="utf-8") as fh:
            fh.write(PROBE_GATE)
        opted = os.path.join(tmp, "probe_child_opted_out.mjs")   # a script a gate starts, carrying the opt-out text
        with open(opted, "w", encoding="utf-8") as fh:
            fh.write(PROBE_GATE + "\n// edge-pool: off\n")
        base_env = {"PROBE_ORIGIN": origin, **({"PROBE_PROFILES": profiles} if profiles else {})}
        cold, _ = run_probe(node, script, base_env)
        cold_small, _ = run_probe(node, script, base_env, size="390,844")
        cold_none, _ = run_probe(node, script, base_env, size="")
        check(not cold.get("error") and cold.get("pid") == "number" and cold.get("page", {}).get("sw") == "ok",
              "4 the stand-in gate runs on its own cold Edge", cold)

        pool = EP.EdgePool(2, edge_exe=EP.find_edge() or "", node_exe=node, respect_quiet=not leader)
        pool.start()
        pool.prewarm([A, A])

        def pooled(**kw) -> tuple[dict, str]:
            with pool.checkout(script) as env:
                return run_probe(node, script, {**base_env, **env}, **kw)

        p1, _ = pooled()
        for e in list(pool._all):   # noqa: SLF001
            e.ready.wait(60)
        started = [e for e in list(pool._all) if e.ready.is_set() and not e.error]   # noqa: SLF001
        check(len(started) == 2 and pool.stats["launchFailures"] == 0
              and all(e.proc is not None and EP._version(e.port).get("webSocketDebuggerUrl") == e.ws   # noqa: SLF001
                      for e in started),
              "4 the pool starts its Edges on DevTools ports of their own and warms them",
              {"stats": pool.stats, "reasons": pool.reasons})
        if started:
            wrong = subprocess.run([node, EP.SHIM_FILE, "--warm", started[0].ws, "60000", str(os.getpid())],
                                   capture_output=True, text=True, timeout=60, check=False,
                                   env={k: v for k, v in os.environ.items() if k != "NODE_OPTIONS"})
            check(wrong.returncode != 0 and "not the Edge started" in wrong.stderr,
                  "4 an Edge on the port that is not the one the pool started is refused (its pid is checked)",
                  wrong.stderr.strip()[-200:])
        p2, _ = pooled()
        p_small, _ = pooled(size="390,844")
        p_none, _ = pooled(size="")
        check(not p1.get("error") and p1.get("pid") == "undefined" and not p2.get("error") and p2.get("pid") == "undefined"
              and pool.stats["pooledRuns"] >= 2,
              "4 the same gate runs in a pooled context (no process of its own)", {"p1": p1, "stats": pool.stats})
        same_keys = ("w", "h", "ow", "oh", "sx", "sy", "f", "wd", "vis")
        check(all(p1.get("blank", {}).get(k) == cold.get("blank", {}).get(k) for k in same_keys)
              and p_small.get("blank") == cold_small.get("blank") and p_none.get("blank") == cold_none.get("blank")
              and p_small.get("size") == cold_small.get("size"),
              "4 the page measures the same window as a cold Edge's (1366x768, 390x844, no --window-size): sizes, "
              "position, focus, webdriver, visibility",
              {"cold": [cold.get("blank"), cold_small.get("blank"), cold_none.get("blank")],
               "pooled": [p1.get("blank"), p_small.get("blank"), p_none.get("blank")]})
        # Without --enable-automation (verify_seat_preview_resume.mjs runs so): navigator.webdriver stays false, on the
        # blank page and after a navigation. An Edge started with --remote-debugging-port=0 turns it on everywhere.
        cold_na, _ = run_probe(node, script, {**base_env, "PROBE_LATE": "1"}, automation=False)
        p_na, _ = pooled(automation=False)
        p_na2, _ = pooled(automation=False)
        wds = [(r.get("blank", {}).get("wd"), r.get("page", {}).get("wd")) for r in (cold_na, p_na, p_na2)]
        check(not p_na.get("error") and p_na.get("pid") == "undefined" and wds == [(False, False)] * 3,
              "4 without --enable-automation a pooled page is no more automated than a cold one: navigator.webdriver "
              "false before and after navigating (the pool never starts Edge on DevTools port 0)",
              {"webdriver cold, pooled, pooled again": wds, "pid": p_na.get("pid"), "error": p_na.get("error")})
        # A cold window without automation shows one frame for its first seconds and another later (a bar appears):
        # a pooled window shows the one a cold window shows at that point of its Edge's life, never a third.
        cold_states = [cold_na.get("blank") or {}, cold_na.get("blankLate") or {}]
        check(all(any(all(p.get("blank", {}).get(k) == st.get(k) for k in same_keys) for st in cold_states)
                  for p in (p_na, p_na2)),
              "4 without automation the pooled window measures as a cold window does, early or late in its run",
              {"cold early": cold_states[0], "cold late": cold_states[1],
               "pooled": [p_na.get("blank"), p_na2.get("blank")]})
        page_keys = ("quotaMB", "persisted", "notif", "notifPerm", "geo", "sw", "cache", "idb", "opfs", "uvpa", "langs",
                     "tz", "mem", "hc", "wd")
        cp, pp = cold.get("page", {}), p1.get("page", {})
        check(all(cp.get(k) == pp.get(k) for k in page_keys),
              "4 storage quota, persisted, notifications, permissions, service worker, Cache, IndexedDB, OPFS, passkey "
              "platform, languages, time zone: as on a fresh profile",
              {k: [cp.get(k), pp.get(k)] for k in page_keys if cp.get(k) != pp.get(k)} or "same")
        empty = {"ls": None, "cookie": "", "idb": [], "caches": [], "sw": 0}
        check(cold.get("page", {}).get("before") == empty and p1.get("page", {}).get("before") == empty
              and p2.get("page", {}).get("before") == empty,
              "4 nothing of the run before (localStorage, cookie, IndexedDB, Cache, service worker) reaches the next",
              {"p2": p2.get("page", {}).get("before")})
        check(p1.get("pages") == 1 and p1.get("wsOnGatePort") is True and p1.get("profileFiles") == 0
              and cold.get("profileFiles", 0) > 0,
              "4 /json lists the gate's one page on the gate's own port; Edge writes nothing to the gate's profile folder",
              {"pages": p1.get("pages"), "profileFiles": [cold.get("profileFiles"), p1.get("profileFiles")]})
        check(p1.get("killReturned") is True and p1.get("exitEvent") == {"c": None, "s": "SIGTERM"}
              and p1.get("exitCode") is None and p1.get("signalCode") == "SIGTERM" and p1.get("rc") == 0,
              "4 kill() closes the context and 'exit' follows as for a child process", p1.get("exitEvent"))
        check(p1.get("badHost") == cold.get("badHost") == 500,
              "4 a request whose Host is not an IP address or localhost is refused as Edge itself refuses it",
              {"cold": cold.get("badHost"), "pooled": p1.get("badHost")})

        # a gate that ends without kill(): Edge disposes of its context when its connection ends. Edge's own pages
        # (edge://..., e.g. a sync dialog of the default profile) are not the gate's.
        edge_ports = [e.port for e in list(pool._all) if e.port]   # noqa: SLF001

        def web_pages(port: int) -> list[str]:
            return [u for u in pages_in(port) if not u.startswith(("edge://", "chrome://"))]
        p_exit, _ = pooled(mode="exit-only")
        pages: list = []
        for _ in range(40):   # Edge disposes of the context once it sees the connection gone: allow it a few seconds
            pages = [web_pages(port) for port in edge_ports]
            if pages and all(p == ["about:blank"] for p in pages):
                break
            time.sleep(0.2)
        check(not p_exit.get("error") and p_exit.get("pid") == "undefined" and pages
              and all(p == ["about:blank"] for p in pages),
              "4 a gate that ends without kill() leaves no page behind (only each Edge's own blank page)",
              {"pages per Edge": pages})

        fb_before = pool.stats["fallbacks"]
        p_flag, _ = pooled(extra_flags=["--lang=fr"])
        time.sleep(0.5)
        check(not p_flag.get("error") and p_flag.get("pid") == "number" and pool.stats["fallbacks"] == fb_before + 1,
              "4 a flag the pool does not know: the gate's own Edge, and the broker hears why", pool.reasons)
        with pool.checkout(script) as env:   # a child script of a gate (NODE_OPTIONS inherited) that opts out
            p_opt, _ = run_probe(node, opted, {**base_env, **env})
        check(not p_opt.get("error") and p_opt.get("pid") == "number" and p_opt.get("rc") == 0,
              "4 a script with 'edge-pool: off' that inherits the shim (a gate's child) starts its own Edge",
              {"pid": p_opt.get("pid"), "error": p_opt.get("error")})
        p_re, err_re = pooled(mode="relaunch")
        check(not p_re.get("error") and p_re.get("pid") == "undefined" and p_re.get("relaunchPid") == "number"
              and "edge-pool: off" in err_re and p_re.get("rc") == 1,
              "4 Edge started again on one profile gets its own Edge and the run fails (so the second run, without the "
              "pool, decides), with a note to opt the gate out", {"rc": p_re.get("rc"), "err": err_re[-200:]})
        p_bw, err_bw = pooled(mode="browser-ws")
        check(p_bw.get("browserWs") == "refused" and "edge-pool: off" in err_bw,
              "4 the browser target is not served from a pooled context (the gate is told how to opt out)",
              {"browserWs": p_bw.get("browserWs")})
        print(f"     timings: cold Edge ready {cold.get('readyMs')} ms, whole run {cold.get('totalMs')} ms; pooled ready "
              f"{p2.get('readyMs')} ms, whole run {p2.get('totalMs')} ms")
        procs = [e.proc for e in list(pool._all) if e.proc is not None]   # noqa: SLF001
        dirs = [e.dir for e in list(pool._all) if e.dir]   # noqa: SLF001
        pool.close()
        time.sleep(0.5)
        check(procs and all(p.poll() is not None for p in procs) and not any(os.path.exists(d) for d in dirs),
              "4 closing the pool ends its Edges and removes their profile folders",
              {"alive": [p.pid for p in procs if p.poll() is None], "dirs": [d for d in dirs if os.path.exists(d)]})
        print(f"     {pool.summary()}")
    finally:
        if pool is not None:
            pool.close()
        site.shutdown()
        shutil.rmtree(tmp, ignore_errors=True)


def main() -> int:
    node = node_exe()
    section_1()
    section_2(node)
    section_3()
    section_4(node)
    failed = RESULTS.count(False)
    print(f"\nSummary: {len(RESULTS) - failed}/{len(RESULTS)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
