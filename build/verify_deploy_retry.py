"""verify_deploy_retry.py: offline gate for deploy_cloudflare.py riding out Cloudflare API blips.

Fakes wrangler (no network, no Cloudflare calls) and checks:
  * an idempotent command (pages deploy, pages project list, whoami, read-only d1 SELECT) is retried on a
    Cloudflare-side failure (503, "no healthy upstream", Functions "Unknown internal error") and succeeds;
  * a D1 write (--file, or a non-SELECT --command) is never retried by run_wrangler;
  * a permanent failure (auth, project not found) is not retried;
  * retries stop after the configured count (ISABI_WRANGLER_RETRIES) and check=True then raises;
  * a failed `pages project list` / `d1 list` / `r2 bucket list` stops the run and never creates anything,
    and never downgrades wrangler.toml to the no-R2 fallback;
  * an answered list that lacks the project still creates it, and "already exists" on create is accepted.

Usage: python build/verify_deploy_retry.py
"""
import os
import pathlib
import subprocess
import sys
import urllib.parse

for _s in (sys.stdout, sys.stderr):
    try:
        _s.reconfigure(errors="replace")
    except Exception:  # noqa: BLE001
        pass

BUILD_DIR = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(BUILD_DIR))
os.environ["ISABI_WRANGLER_RETRIES"] = "3"

import deploy_cloudflare as dc  # noqa: E402

results: list[tuple[bool, str, str]] = []


def check(cond: bool, name: str, detail: str = "") -> None:
    results.append((bool(cond), name, detail))
    print(f"{'ok   ' if cond else 'FAIL '} {name}{(' - ' + detail) if detail and not cond else ''}")


class Fake:
    """Scripted wrangler: each call pops the next (returncode, stdout, stderr) for its command head."""

    def __init__(self, script: dict[str, list[tuple[int, str, str]]]):
        self.script = {k: list(v) for k, v in script.items()}
        self.calls: list[list[str]] = []

    def __call__(self, cmd, env, input_text):
        args = [str(x) for x in cmd[1:]]
        self.calls.append(args)
        key = " ".join(args[:3])
        for k, queue in self.script.items():
            if key.startswith(k):
                rc, out, err = queue.pop(0) if len(queue) > 1 else queue[0]
                return subprocess.CompletedProcess(cmd, rc, out, err)
        return subprocess.CompletedProcess(cmd, 0, "", "")

    def count(self, prefix: str) -> int:
        return sum(1 for a in self.calls if " ".join(a).startswith(prefix))


sleeps: list[float] = []
dc.time.sleep = lambda s: sleeps.append(s)
ENV: dict = {}
orig_once = dc._run_wrangler_once


def use(fake: Fake) -> Fake:
    dc._run_wrangler_once = fake
    sleeps.clear()
    return fake


E503 = (1, "", "✘ [ERROR] A request to the Cloudflare API (/accounts/x/pages/projects) failed.\n  Service Unavailable [code: 503]")
UPSTREAM = (1, "", "✘ [ERROR] no healthy upstream")
FN_ERR = (1, "Uploading... (12/12)", "✘ [ERROR] Deployment failed!\n  Unknown internal error occurred. [code: 8000000]")
OK = (0, "Success", "")

try:
    # 1. Idempotent commands ride out blips
    f = use(Fake({"pages deploy": [FN_ERR, UPSTREAM, OK]}))
    r = dc.run_wrangler(["pages", "deploy", "x", "--project-name=isabi-systems"], ENV, check=True)
    check(r.returncode == 0 and f.count("pages deploy") == 3, "pages deploy retried through 'Unknown internal error' and 'no healthy upstream'", str(f.calls))
    check(sleeps == [10.0, 30.0], "Back-off waits 10 s then 30 s", str(sleeps))
    check("Unknown internal error" in dc.wrangler_failure_reason(subprocess.CompletedProcess([], *FN_ERR)),
          "Retry notice quotes the error line, not upload progress", dc.wrangler_failure_reason(subprocess.CompletedProcess([], *FN_ERR)))

    f = use(Fake({"pages project list": [E503, OK]}))
    r = dc.run_wrangler(["pages", "project", "list"], ENV, check=False)
    check(r.returncode == 0 and f.count("pages project list") == 2, "pages project list retried after a 503", str(f.calls))

    f = use(Fake({"d1 execute isabi-ledger": [E503, OK]}))
    r = dc.run_wrangler(["d1", "execute", "isabi-ledger", "--remote", "--json", "--command=SELECT 1"], ENV, check=False)
    check(r.returncode == 0 and len(f.calls) == 2, "Read-only d1 SELECT is retried", str(f.calls))

    # 2. Writes and permanent failures are not retried
    f = use(Fake({"d1 execute isabi-ledger": [E503, OK]}))
    r = dc.run_wrangler(["d1", "execute", "isabi-ledger", "--remote", "--file=x.sql"], ENV, check=False)
    check(r.returncode == 1 and len(f.calls) == 1, "D1 --file write is never retried by run_wrangler", str(f.calls))
    f = use(Fake({"d1 execute isabi-ledger": [E503, OK]}))
    r = dc.run_wrangler(["d1", "execute", "isabi-ledger", "--remote", "--command=DELETE FROM t"], ENV, check=False)
    check(r.returncode == 1 and len(f.calls) == 1, "D1 non-SELECT --command is never retried", str(f.calls))
    f = use(Fake({"d1 execute isabi-ledger": [E503, OK]}))
    r = dc.run_wrangler(["d1", "execute", "isabi-ledger", "--remote", "--command=SELECT 1; DELETE FROM t"], ENV, check=False)
    check(r.returncode == 1 and len(f.calls) == 1, "A SELECT followed by a write is not treated as read-only", str(f.calls))
    f = use(Fake({"pages deploy": [(1, "", "✘ [ERROR] Authentication error [code: 10000]"), OK]}))
    r = dc.run_wrangler(["pages", "deploy", "x"], ENV, check=False)
    check(r.returncode == 1 and len(f.calls) == 1, "Authentication error is not retried", str(f.calls))
    f = use(Fake({"pages deploy": [(1, "", "✘ [ERROR] Project not found. The specified project name does not match any of your existing projects. [code: 8000007]"), OK]}))
    r = dc.run_wrangler(["pages", "deploy", "x"], ENV, check=False)
    check(r.returncode == 1 and len(f.calls) == 1, "Project not found is not retried", str(f.calls))

    # 2b. Red-team round 1 lows: progress numbers are not status codes, whole-token heads, log footer, D1 blip
    compile_err = subprocess.CompletedProcess([], 1, "Uploading... (523/523)", "✘ [ERROR] Build failed with 1 error:\n  functions/app/api/[[route]].js:12:3: ERROR: Unexpected \"}\"")
    check(not dc.wrangler_failure_is_transient(compile_err), "Upload progress '(523/523)' beside a compile error is not an outage")
    check(dc.wrangler_failure_is_transient(subprocess.CompletedProcess([], 1, "", "status code: 502 Bad Gateway")), "'status code: 502' counts as an outage")
    check(not dc.wrangler_is_idempotent(["pages", "deployment", "delete", "abc"]), "`pages deployment delete` is not treated as `pages deploy`")
    check(dc.wrangler_is_idempotent(["pages", "deployment", "list", "--project-name=isabi-systems"]), "`pages deployment list` stays retryable")
    with_footer = subprocess.CompletedProcess([], 1, "", "✘ [ERROR] Service Unavailable [code: 503]\n\n🪵  Logs were written to \"C:\\Users\\x\\wrangler-2026.log\"")
    check("Service Unavailable" in dc.wrangler_failure_reason(with_footer), "Retry notice skips wrangler's log-file footer", dc.wrangler_failure_reason(with_footer))
    f = use(Fake({"d1 execute isabi-ledger": [(1, "", "✘ [ERROR] D1_ERROR: Network connection lost."), OK]}))
    r = dc.run_wrangler(["d1", "execute", "isabi-ledger", "--remote", "--json", "--command=SELECT 1"], ENV, check=False)
    check(r.returncode == 0 and len(f.calls) == 2, "D1 'Network connection lost' on a read-only SELECT is retried", str(f.calls))

    # 2c. Upload timeouts and generic 'Failed to upload files' wrapper from wrangler pages deploy
    old_node_opts = os.environ.get("NODE_OPTIONS")
    try:
        os.environ["NODE_OPTIONS"] = "--max-old-space-size=4096"
        built_env = dc.build_env()
        node_opts_val = built_env.get("NODE_OPTIONS", "")
        decoded_opts = urllib.parse.unquote(node_opts_val)
        check(
            "--dns-result-order=ipv4first" in node_opts_val
            and "--no-network-family-autoselection" in node_opts_val
            and "--max-old-space-size=4096" in node_opts_val
            and "undici.globalDispatcher" in decoded_opts
            and "headersTimeout:180000" in decoded_opts
            and "bodyTimeout:300000" in decoded_opts,
            "build_env preserves existing NODE_OPTIONS and sets IPv4-first + 180s/300s Undici upload timeouts",
            node_opts_val,
        )
    finally:
        if old_node_opts is None:
            os.environ.pop("NODE_OPTIONS", None)
        else:
            os.environ["NODE_OPTIONS"] = old_node_opts

    upload_drop = (
        1,
        "Uploading... (72/103)",
        'X [ERROR] Failed to upload files. Please try again. Error: {})\n\n🪵  Logs were written to "C:\\Users\\x\\wrangler.log"',
    )
    upload_cp = subprocess.CompletedProcess([], *upload_drop)
    check(dc.wrangler_failure_is_transient(upload_cp), "'Failed to upload files' from pages deploy is treated as transient")
    check(
        "Failed to upload files. Please try again. Error: {})" in dc.wrangler_failure_reason(upload_cp),
        "Retry notice extracts 'Failed to upload files' line and skips upload progress/log footer",
        dc.wrangler_failure_reason(upload_cp),
    )
    f = use(Fake({"pages deploy": [upload_drop, upload_drop, OK]}))
    r = dc.run_wrangler(["pages", "deploy", "x", "--project-name=isabi-systems"], ENV, check=True)
    check(r.returncode == 0 and f.count("pages deploy") == 3, "pages deploy retries after 'Failed to upload files' drops", str(f.calls))
    check(sleeps == [10.0, 30.0], "Upload-drop retries back off 10 s then 30 s", str(sleeps))

    auth_upload_err = subprocess.CompletedProcess([], 1, "", "X [ERROR] Failed to upload files: Authentication error [code: 10000]")
    check(not dc.wrangler_failure_is_transient(auth_upload_err), "Authentication error inside 'Failed to upload files' is not retried")

    api_upload_err = subprocess.CompletedProcess(
        [], 1, "",
        'X [ERROR] Failed to upload files. Please try again. Error: {"name":"APIError","text":"Request entity too large [code: 8000123]"}'
    )
    check(not dc.wrangler_failure_is_transient(api_upload_err), "Non-transient APIError JSON inside 'Failed to upload files' is not retried")

    # Wall-clock retry budget stops retries cleanly before overrun
    old_monotonic = dc.time.monotonic
    old_once = dc._run_wrangler_once
    tick = [0.0]
    dc.time.monotonic = lambda: tick[0]
    try:
        f_b = Fake({"pages deploy": [upload_drop]})
        dc._run_wrangler_once = lambda cmd, env, input_text: (tick.__setitem__(0, tick[0] + 800.0) or f_b(cmd, env, input_text))
        raised_b = False
        try:
            dc.run_wrangler(["pages", "deploy", "x"], ENV, check=True)
        except subprocess.CalledProcessError:
            raised_b = True
        check(raised_b and f_b.count("pages deploy") == 2, "Wall-clock retry budget stops after 1 retry (2 attempts total) when elapsed+delay > 1500s", str(f_b.count("pages deploy")))
    finally:
        dc.time.monotonic = old_monotonic
        dc._run_wrangler_once = old_once

    f = use(Fake({"d1 execute isabi-ledger": [upload_drop, OK]}))
    r = dc.run_wrangler(["d1", "execute", "isabi-ledger", "--remote", "--file=x.sql"], ENV, check=False)
    check(r.returncode == 1 and len(f.calls) == 1, "D1 --file write is still never retried even with 'Failed to upload files' stderr", str(f.calls))

    # 3. Retry budget, then check=True raises
    f = use(Fake({"pages deploy": [E503]}))
    raised = False
    try:
        dc.run_wrangler(["pages", "deploy", "x"], ENV, check=True)
    except subprocess.CalledProcessError:
        raised = True
    check(raised and f.count("pages deploy") == 4, "Stops after 3 retries (4 attempts) and raises with check=True", str(len(f.calls)))
    os.environ["ISABI_WRANGLER_RETRIES"] = "0"
    f = use(Fake({"pages deploy": [E503, OK]}))
    r = dc.run_wrangler(["pages", "deploy", "x"], ENV, check=False)
    check(r.returncode == 1 and len(f.calls) == 1, "ISABI_WRANGLER_RETRIES=0 turns retries off", str(f.calls))
    os.environ["ISABI_WRANGLER_RETRIES"] = "3"

    # 4. A failed listing never creates or downgrades
    f = use(Fake({"pages project list": [E503], "pages project create": [OK]}))
    raised = False
    try:
        dc.ensure_pages_project(ENV)
    except dc.CloudflareListUnavailable:
        raised = True
    check(raised and f.count("pages project create") == 0, "Failed `pages project list` stops the run and never creates the project", str(f.calls))

    f = use(Fake({"d1 list --json": [E503], "d1 create isabi-ledger": [OK]}))
    raised = False
    try:
        dc.ensure_d1_database(ENV)
    except dc.CloudflareListUnavailable:
        raised = True
    check(raised and f.count("d1 create") == 0, "Failed `d1 list` stops the run and never creates the database", str(f.calls))

    f = use(Fake({"r2 bucket list": [E503], "r2 bucket create": [E503]}))
    raised = False
    out = None
    try:
        out = dc.ensure_r2_bucket(ENV)
    except dc.CloudflareListUnavailable:
        raised = True
    check(raised and out is None and f.count("r2 bucket create") == 0, "Failed `r2 bucket list` stops the run instead of dropping the R2 binding", str(f.calls))

    f = use(Fake({"r2 bucket list": [(1, "", "✘ [ERROR] Please enable R2 through the Cloudflare Dashboard. [code: 10042]")], "r2 bucket create": [(1, "", "✘ [ERROR] Please enable R2 through the Cloudflare Dashboard. [code: 10042]")]}))
    out = dc.ensure_r2_bucket(ENV)
    check(out is False, "Account that says R2 is not enabled still takes the D1 fallback", str(f.calls))

    f = use(Fake({"r2 bucket list": [(0, "name: other-bucket", "")], "r2 bucket create": [(1, "", "✘ [ERROR] The bucket you tried to create already exists, and you own it. [code: 10004]")]}))
    check(dc.ensure_r2_bucket(ENV) is True, "R2 create answering 'already exists' counts as present", str(f.calls))

    f = use(Fake({"pages project list": [(0, "┌ Project Name ┐\n│ other │", "")], "pages project create": [OK]}))
    dc.ensure_pages_project(ENV)
    check(f.count("pages project create") == 1, "An answered list without the project still creates it", str(f.calls))

    f = use(Fake({"pages project list": [(0, "│ other │", "")], "pages project create": [(1, "", "✘ [ERROR] A project with this name already exists. [code: 8000002]")]}))
    ok_exists = True
    try:
        dc.ensure_pages_project(ENV)
    except Exception as exc:  # noqa: BLE001
        ok_exists = False
        detail = str(exc)
    check(ok_exists, "Pages create answering 'already exists' counts as verified")

    f = use(Fake({"pages project list": [(0, "│ isabi-systems │ isabisystems.com │", "")]}))
    dc.ensure_pages_project(ENV)
    check(f.count("pages project create") == 0, "Listed project is verified with no create call", str(f.calls))

    # 5. Hung wrangler process timeout + child-tree kill (idempotent retries, D1 --file never retried)
    timeout_tuple = (124, "", "ERROR: wrangler command timed out after 420s")
    timeout_cp = subprocess.CompletedProcess([], *timeout_tuple)
    check(dc.wrangler_failure_is_transient(timeout_cp), "Wrangler timeout (rc=124) is classified as transient")
    f = use(Fake({"pages deploy": [timeout_tuple, OK]}))
    r = dc.run_wrangler(["pages", "deploy", "x", "--project-name=isabi-systems"], ENV, check=True)
    check(r.returncode == 0 and f.count("pages deploy") == 2, "Idempotent `pages deploy` retries after rc=124 timeout", str(f.calls))
    f = use(Fake({"d1 execute isabi-ledger": [timeout_tuple, OK]}))
    r = dc.run_wrangler(["d1", "execute", "isabi-ledger", "--remote", "--file=x.sql"], ENV, check=False)
    check(r.returncode == 124 and len(f.calls) == 1, "D1 --file write is never retried after rc=124 timeout", str(f.calls))

    dc._run_wrangler_once = orig_once
    old_call_to = os.environ.get(dc.WRANGLER_CALL_TIMEOUT_ENV)
    os.environ[dc.WRANGLER_CALL_TIMEOUT_ENV] = "1.0"
    try:
        import time as _real_time
        t_start = _real_time.monotonic()
        r_hung = dc._run_wrangler_once([sys.executable, "-c", "import time; time.sleep(30)"], os.environ.copy(), None)
        dt_hung = _real_time.monotonic() - t_start
        check(
            r_hung.returncode == 124
            and "timed out" in (r_hung.stderr or "").lower()
            and dc.wrangler_failure_is_transient(r_hung)
            and dt_hung < 12.0,
            "Real hung subprocess is killed by _run_wrangler_once within timeout (rc=124)",
            f"rc={r_hung.returncode} dt={dt_hung:.2f}s err={r_hung.stderr!r}",
        )
        os.environ[dc.WRANGLER_CALL_TIMEOUT_ENV] = "bad"
        check(dc.wrangler_call_timeout_s() == dc.WRANGLER_CALL_TIMEOUT_S == 420.0, "Invalid WRANGLER_CALL_TIMEOUT_S falls back to 420s")
        os.environ[dc.WRANGLER_CALL_TIMEOUT_ENV] = "99999"
        check(dc.wrangler_call_timeout_s() == 1800.0, "WRANGLER_CALL_TIMEOUT_S is capped at 1800s")
    finally:
        if old_call_to is None:
            os.environ.pop(dc.WRANGLER_CALL_TIMEOUT_ENV, None)
        else:
            os.environ[dc.WRANGLER_CALL_TIMEOUT_ENV] = old_call_to
finally:
    dc._run_wrangler_once = orig_once

passed = sum(1 for ok, _, _ in results if ok)
print(f"\nSUMMARY: {passed}/{len(results)} passed")
sys.exit(0 if passed == len(results) else 1)
