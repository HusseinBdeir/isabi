"""verify_parity_retry.py - a server error right after a deploy does not stop the release (owner 2026-12-01).

v19.6.502 went live, then the check of the live site failed because the host answered one file with HTTP 500 seconds
after the upload: the batch stopped deployed and unpushed and the line stood still for 20 minutes. Now
  - each probe of build/verify_live_parity.mjs is asked again when the answer is a 5xx or there is none
    (build/_http_probe.mjs), and a run that still fails after meeting one exits 75, not 1;
  - build/deploy_cloudflare.py run_live_parity_gate runs the check once more after a wait when it exits 75.
Offline: the probe is given a fetch of its own, the deploy step a stand-in for the check. Nothing reaches the network.

  1. a probe answered 200 the first time is asked once
  2. a 500 then a 200: asked twice, the 200 is the answer, the server error is reported
  3. 5xx on every try: the last answer is returned after the waits; a 4xx or 3xx is never asked again
  4. no answer (fetch throws) then an answer: asked again; no answer on every try: the error is raised
  5. the waits come from ISABI_PARITY_HTTP_WAITS_MS; "none" switches asking again off
  6. verify_live_parity.mjs uses the probe, counts the page's own 5xx answers, and exits 75 only for a failed run
     that met a server error
  7. the deploy step: exit 75 then 0 passes after one wait; 75 then 75 (or 1) fails; exit 1 is never run again;
     exit 0 runs once
  8. the wait is ISABI_PARITY_RETRY_WAIT_S, 45 s by default, never more than 10 minutes

Usage: python build/verify_parity_retry.py
"""
from __future__ import annotations

import contextlib
import io
import json
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile

BUILD = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, BUILD)
import deploy_cloudflare as dc  # noqa: E402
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


PROBE_JS = r"""
import { probeWithRetry, retryWaitsFromEnv, probeTimeoutFromEnv, isServerErrorStatus, EXIT_SERVER_ERROR, DEFAULT_RETRY_WAITS_MS, DEFAULT_PROBE_TIMEOUT_MS } from './_http_probe.mjs';

function fakeFetch(plan) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, method: init.method, redirect: init.redirect, hasSignal: Boolean(init && init.signal) });
    const step = plan.length > 1 ? plan.shift() : plan[0];
    if (step === 'throw') throw new Error('socket hang up');
    if (step === 'hang-fetch') {
      return await new Promise((_resolve, reject) => {
        if (init && init.signal) {
          init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        }
      });
    }
    if (step === 'hang-body') {
      return {
        status: 200,
        headers: new Map([['X-Frame-Options', 'DENY']]),
        arrayBuffer: () => new Promise(() => {})
      };
    }
    return { status: step, headers: new Map([['X-Frame-Options', 'DENY']]), arrayBuffer: async () => new TextEncoder().encode(`body ${step}`).buffer };
  };
  fn.calls = calls;
  return fn;
}

async function run(plan, waitsMs, timeoutMs) {
  const f = fakeFetch(plan.slice());
  const slept = [];
  const met = [];
  let out = null, thrown = '';
  try {
    out = await probeWithRetry('https://example.invalid/app/sw.js?t=1', 'GET', {
      fetchImpl: f, waitsMs, timeoutMs, sleepFn: async ms => { slept.push(ms); }, onServerError: (what, attempt, left) => met.push([what, attempt, left])
    });
  } catch (e) { thrown = e.message; }
  return { calls: f.calls.length, slept, met, thrown, status: out && out.status, tries: out && out.tries, text: out && out.text,
           xfo: out && out.headers['x-frame-options'], redirect: f.calls[0] && f.calls[0].redirect, hasSignal: Boolean(f.calls[0] && f.calls[0].hasSignal) };
}

const res = {
  ok200: await run([200], [5, 9]),
  then200: await run([500, 200], [5, 9]),
  always503: await run([503], [5, 9]),
  s404: await run([404], [5, 9]),
  s302: await run([302], [5, 9]),
  throwThen200: await run(['throw', 200], [5, 9]),
  alwaysThrow: await run(['throw'], [5, 9]),
  noRetry: await run([500, 200], []),
  hangFetchThen200: await run(['hang-fetch', 200], [5, 9], 60),
  hangBodyThen200: await run(['hang-body', 200], [5, 9], 60),
  alwaysHangFetch: await run(['hang-fetch'], [5, 9], 60),
  envDefault: retryWaitsFromEnv({}),
  envSet: retryWaitsFromEnv({ ISABI_PARITY_HTTP_WAITS_MS: '0, 250' }),
  envNone: retryWaitsFromEnv({ ISABI_PARITY_HTTP_WAITS_MS: 'none' }),
  envBad: retryWaitsFromEnv({ ISABI_PARITY_HTTP_WAITS_MS: 'soon,-1,999999999' }),
  toDefault: probeTimeoutFromEnv({}),
  toSet: probeTimeoutFromEnv({ ISABI_PARITY_HTTP_TIMEOUT_MS: '12000' }),
  toNone: probeTimeoutFromEnv({ ISABI_PARITY_HTTP_TIMEOUT_MS: 'none' }),
  toBad: probeTimeoutFromEnv({ ISABI_PARITY_HTTP_TIMEOUT_MS: '999999999' }),
  defaultTimeout: DEFAULT_PROBE_TIMEOUT_MS,
  defaults: DEFAULT_RETRY_WAITS_MS,
  exitCode: EXIT_SERVER_ERROR,
  is5xx: [499, 500, 503, 599, 600, '500', null].map(isServerErrorStatus),
};
console.log(JSON.stringify(res));
"""


def run_probe_checks() -> dict | None:
    rt = sa._node_runtime()
    if rt is None:
        return None
    exe, env = rt
    # In the PC's temp folder, never in build/: a file git does not know there would change what the release leader
    # reads as "these trees" while a sync is running.
    tmp_dir = tempfile.mkdtemp(prefix="isabi-parity-retry-")
    script = os.path.join(tmp_dir, "probe_checks.mjs")
    probe_url = pathlib.Path(BUILD, "_http_probe.mjs").resolve().as_uri()
    try:
        with open(script, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(PROBE_JS.replace("'./_http_probe.mjs'", json.dumps(probe_url)))
        r = subprocess.run([exe, script], capture_output=True, text=True, encoding="utf-8", errors="replace", cwd=tmp_dir,
                           env=env, timeout=120, stdin=subprocess.DEVNULL)
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)
    if r.returncode != 0:
        print((r.stdout or "")[-2000:], (r.stderr or "")[-3000:])
        return None
    return json.loads(r.stdout.strip().splitlines()[-1])


def main() -> int:  # noqa: PLR0915
    p = run_probe_checks()
    check(p is not None, "build/_http_probe.mjs loads and runs under Node")
    if p is not None:
        check(p["ok200"]["calls"] == 1 and p["ok200"]["status"] == 200 and p["ok200"]["tries"] == 1 and not p["ok200"]["met"]
              and p["ok200"]["text"] == "body 200" and p["ok200"]["xfo"] == "DENY" and p["ok200"]["redirect"] == "manual",
              "a probe answered 200 is asked once: status, body and lower-case headers come back, redirects are not followed")
        t = p["then200"]
        check(t["calls"] == 2 and t["status"] == 200 and t["tries"] == 2 and t["slept"] == [5] and len(t["met"]) == 1
              and t["met"][0][0] == "HTTP 500 for GET https://example.invalid/app/sw.js" and t["met"][0][1:] == [1, 2],
              "HTTP 500 then 200: asked again after the first wait, the 200 is the answer, and the server error is reported once")
        a = p["always503"]
        check(a["calls"] == 3 and a["status"] == 503 and a["slept"] == [5, 9] and [m[2] for m in a["met"]] == [2, 1, 0] and not a["thrown"],
              "a 5xx on every try: asked three times in all, and the last answer is returned for the check to fail on")
        check(p["s404"]["calls"] == 1 and p["s404"]["status"] == 404 and not p["s404"]["met"]
              and p["s302"]["calls"] == 1 and p["s302"]["status"] == 302 and not p["s302"]["met"],
              "a 4xx or a redirect is the release's own answer: never asked again, never counted as a server error")
        check(p["throwThen200"]["calls"] == 2 and p["throwThen200"]["status"] == 200
              and "no answer for GET https://example.invalid/app/sw.js (socket hang up)" == p["throwThen200"]["met"][0][0],
              "no answer at all, then an answer: asked again")
        check(p["alwaysThrow"]["calls"] == 3 and p["alwaysThrow"]["thrown"] == "socket hang up" and len(p["alwaysThrow"]["met"]) == 3,
              "no answer on every try: the error is raised after the waits, and each miss was reported")
        check(p["noRetry"]["calls"] == 1 and p["noRetry"]["status"] == 500 and len(p["noRetry"]["met"]) == 1,
              "with no waits given a server error is reported but not asked again")
        check(p["envDefault"] == p["defaults"] == [4000, 10000] and p["envSet"] == [0, 250] and p["envNone"] == []
              and p["envBad"] == [4000, 10000],
              "the waits are 4 s and 10 s unless ISABI_PARITY_HTTP_WAITS_MS says otherwise (a value with nothing readable "
              "in it changes nothing); none = never ask again")
        check(p["is5xx"] == [False, True, True, True, False, True, False], "only 500 to 599 count as a server error")
        check(p["exitCode"] == dc.PARITY_EXIT_SERVER_ERROR == 75,
              "the check's exit code for a failed run that met a server error is the one the deploy step waits for (75)")
        check(p["hangFetchThen200"]["calls"] == 2 and p["hangFetchThen200"]["status"] == 200 and p["hangFetchThen200"]["hasSignal"]
              and "timed out" in p["hangFetchThen200"]["met"][0][0],
              "a hung fetch triggers AbortSignal timeout and retries to 200")
        check(p["hangBodyThen200"]["calls"] == 2 and p["hangBodyThen200"]["status"] == 200
              and "timed out" in p["hangBodyThen200"]["met"][0][0],
              "a hung res.arrayBuffer() body read triggers timeout and retries to 200")
        check(p["alwaysHangFetch"]["calls"] == 3 and "timed out" in p["alwaysHangFetch"]["thrown"],
              "a probe that times out on every try raises the timeout error after 3 tries")
        check(p["toDefault"] == p["defaultTimeout"] == 30000 and p["toSet"] == 12000 and p["toNone"] == 0 and p["toBad"] == 30000,
              "probe timeout defaults to 30000 ms, reads ISABI_PARITY_HTTP_TIMEOUT_MS, and clamps out-of-range values")

    # 6. the check itself
    src = open(os.path.join(BUILD, "verify_live_parity.mjs"), encoding="utf-8").read()
    check("from './_http_probe.mjs'" in src and src.count("probeWithRetry(") == 1 and "await fetch(" not in src,
          "verify_live_parity.mjs makes every probe through the shared probe (no fetch of its own)")
    check("'Network.responseReceived'" in src and "cdpSend('Network.enable')" in src and "isServerErrorStatus(r.status)" in src
          and "startsWith(ORIGIN)" in src,
          "it also counts a 5xx answer the page itself got from this site during the walk")
    end = src[src.index("Live Parity Summary: ${passCount}/${checks.length} passed (${failCount} failed)`);\n  if (failCount > 0 && serverErrors"):]
    check("if (failCount > 0 && serverErrors.count > 0)" in end and "process.exit(EXIT_SERVER_ERROR)" in end
          and "process.exit(failCount > 0 ? 1 : 0)" in end and "process.exit(serverErrors.count > 0 ? EXIT_SERVER_ERROR : 1)" in end,
          "it exits 75 only when it failed and a server error was met; a pass exits 0 whatever was met, any other failure 1")

    # 7. the deploy step
    runs: list[list[str]] = []
    run_envs: list[dict] = []
    run_timeouts: list[object] = []
    naps: list[float] = []
    plan: list[object] = []

    def fake_run(cmd, **kw):
        runs.append([str(c) for c in cmd])
        run_envs.append(dict(kw.get("env") or {}))
        run_timeouts.append(kw.get("timeout"))
        nxt = plan.pop(0) if len(plan) > 1 else plan[0]
        if nxt == "timeout":
            raise subprocess.TimeoutExpired(cmd, kw.get("timeout") or 0)
        return subprocess.CompletedProcess(cmd, int(nxt))

    class _Down:
        def __call__(self, *_a, **_k):
            raise OSError("offline in this check")

    real_run, real_sleep, real_open = dc.subprocess.run, dc.time.sleep, dc.urllib.request.urlopen
    saved_wait = os.environ.pop(dc.PARITY_RETRY_WAIT_ENV, None)
    saved_to = os.environ.pop(dc.PARITY_TIMEOUT_ENV, None)
    dc.subprocess.run, dc.time.sleep, dc.urllib.request.urlopen = fake_run, (lambda s: naps.append(s)), _Down()

    def gate(codes: list[object]) -> tuple[bool, int, list[float], str]:
        runs.clear()
        run_envs.clear()
        run_timeouts.clear()
        naps.clear()
        plan[:] = codes
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            ok = dc.run_live_parity_gate(sync_release_log=True)
        return ok, len(runs), [n for n in naps if n != 5], buf.getvalue()   # 5 s naps: the wait for sw.js to show

    try:
        ok, n, waits, out = gate([0])
        check(ok and n == 1 and not waits and "PASSED" in out, "a check that passes runs once")
        check("--dns-result-order=ipv4first" in str(run_envs[0].get("NODE_OPTIONS") or "") and run_timeouts == [dc.PARITY_TIMEOUT_S],
              "live parity subprocess receives build_env() IPv4-first NODE_OPTIONS and bounded timeout",
              str((run_envs[0].get("NODE_OPTIONS"), run_timeouts)))
        ok, n, waits, out = gate([75, 0])
        check(ok and n == 2 and waits == [45] and "running it once more in 45 s" in out and "PASSED on its second run" in out
              and runs[0] == runs[1] and runs[0][-1] == "--sync-release-log",
              "exit 75 then 0: one wait of 45 s, the same command again, and the deploy step passes")
        ok, n, waits, out = gate(["timeout", 0])
        check(ok and n == 2 and waits == [45] and "timed out" in out and "PASSED on its second run (the first timed out)" in out,
              "first-run subprocess TimeoutExpired retries once after 45 s and passes on 0")
        ok, n, waits, out = gate(["timeout", "timeout"])
        check(not ok and n == 2 and waits == [45] and "FAILED (exit code 124)" in out,
              "two subprocess timeouts fail after one retry (exit code 124)")
        ok, n, waits, out = gate([75, 75])
        check(not ok and n == 2 and waits == [45] and "FAILED (exit code 75)" in out, "exit 75 twice: failed after one more run, never a third")
        ok, n, waits, out = gate([75, 1])
        check(not ok and n == 2 and "FAILED (exit code 1)" in out, "exit 75 then 1: the second run's answer stands")
        ok, n, waits, out = gate([1, 0])
        check(not ok and n == 1 and not waits and "FAILED (exit code 1)" in out,
              "exit 1 (a failure with no server error in sight) is never run again")
        os.environ[dc.PARITY_RETRY_WAIT_ENV] = "3"
        ok, n, waits, _o = gate([75, 0])
        check(ok and waits == [3], "the wait before the second run is ISABI_PARITY_RETRY_WAIT_S")
        os.environ[dc.PARITY_RETRY_WAIT_ENV] = "99999"
        w_max = dc.parity_retry_wait_s()
        os.environ[dc.PARITY_RETRY_WAIT_ENV] = "soon"
        w_bad = dc.parity_retry_wait_s()
        check(w_max == 600 and w_bad == 45 == dc.PARITY_RETRY_WAIT_S, "never more than 10 minutes; a value that is not a number means 45 s")
        os.environ[dc.PARITY_TIMEOUT_ENV] = "99999"
        t_max = dc.live_parity_timeout_s()
        os.environ[dc.PARITY_TIMEOUT_ENV] = "2"
        t_min = dc.live_parity_timeout_s()
        os.environ[dc.PARITY_TIMEOUT_ENV] = "soon"
        t_bad = dc.live_parity_timeout_s()
        check(t_max == 1200 and t_min == 5 and t_bad == 480 == dc.PARITY_TIMEOUT_S,
              "live_parity_timeout_s clamps to [5, 1200] and invalid falls back to 480 s")
    finally:
        dc.subprocess.run, dc.time.sleep, dc.urllib.request.urlopen = real_run, real_sleep, real_open
        if saved_wait is None:
            os.environ.pop(dc.PARITY_RETRY_WAIT_ENV, None)
        else:
            os.environ[dc.PARITY_RETRY_WAIT_ENV] = saved_wait
        if saved_to is None:
            os.environ.pop(dc.PARITY_TIMEOUT_ENV, None)
        else:
            os.environ[dc.PARITY_TIMEOUT_ENV] = saved_to

    print(f"\nverify_parity_retry: {passed} passed, {failed} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
