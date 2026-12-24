"""Gate: Deterministic diff-scoped fast track (release_scope.py, sync_app.py --scoped-fast-track, release_batch.py).

Offline: tests pure diff classification (positive + adversarial fail-closed cases), sync_app.py CLI/subsetting/telemetry,
and full bare-repo preflight -> join -> lead -> done + mixed-batch + pass-cache isolation + post-sweep behavior.

Run: python build/verify_release_fast_track.py
"""
from __future__ import annotations

import contextlib
import datetime as dt
import io
import json
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from unittest.mock import patch

sys.stdout.reconfigure(encoding="utf-8")
BUILD = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(BUILD))

from _wsl_fast import maybe_reexec_in_wsl  # noqa: E402

maybe_reexec_in_wsl(__file__, __name__)

import release_batch as RB  # noqa: E402
import release_lock as RL  # noqa: E402
import release_scope as RS  # noqa: E402
import sync_app as SA  # noqa: E402
import verify_release_batch as V  # noqa: E402
import _browser_lanes as BL  # noqa: E402

check, git, tick, quiet, put = V.check, V.git, V.tick, V.quiet, V.put

BASE_HTML = (
    "<html><head><link rel=\"icon\" href=\"icon.svg?v=19.6.547\"></head><body>\n"
    "<div id=\"authTotpWrap\"><button id=\"authTotpToggleBtn\">"
    "<svg viewBox=\"0 0 24 24\"><rect x=\"9\" y=\"9\" width=\"6\" height=\"6\"/></svg>"
    "<span>Sign in with Authenticator</span></button></div>\n"
    "<div id=\"pkWrap\"><button id=\"pkBtn\">Passkeys</button></div>\n"
    "<script>window.__MFG_SHELL_VER = '19.6.547';</script>\n"
    "<script src=\"js/seed_manifest.js?v=19.6.547&d=1122334455\"></script>\n"
    "<script src=\"js/app.js?v=19.6.547\"></script>\n"
    "</body></html>\n"
).encode("utf-8")

BASE_SW = (
    "const SHELL_CACHE = 'isabi-mfg-v19.6.547';\n"
    "const SHELL_ASSETS = ['./index.html?v=19.6.547', './js/app.js?v=19.6.547'];\n"
).encode("utf-8")

BASE_MANIFEST = (
    '{\n "start_url": "./index.html?v=19.6.547",\n'
    ' "icons": [{"src": "icon-180.png?v=19.6.547"}]\n}\n'
).encode("utf-8")

BASE_I18N = (
    "(function(){\n"
    "  function tr(s){ return s; }\n"
    "  const DICT = {\n"
    "    en: {},\n"
    "    ar: {\n"
    "      \"Save\": \"حفظ\"\n"
    "    },\n"
    "    fr: {\n"
    "      \"Save\": \"Enregistrer\"\n"
    "    }\n"
    "  };\n\n"
    "  window.MFG_I18N = { tr: tr };\n"
    "})();\n"
).encode("utf-8")

BASE_SYNC_SRC = (
    "RELEASE_GATES = [\n"
    "    (\"isabi-app\", \"build/verify_totp_e2e.mjs\", \"node\"),\n"
    "    (\"isabi\", \"build/verify_totp_edge.mjs\", \"node\"),\n"
    "]\n"
    "def helper():\n"
    "    return 1\n"
).encode("utf-8")


def main() -> int:  # noqa: PLR0915
    real_known = RS.parse_release_gates_from_sync_src((BUILD / "sync_app.py").read_text(encoding="utf-8"))
    saved_env = {
        k: os.environ.get(k)
        for k in (
            RS.FAST_TRACK_ENV,
            RB.FULL_GATES_ENV,
            RB.SCOPED_FIRST_ENV,
            RB._DRIVE_SCOPED_FIRST_ENV,
            RB.MICRO_LANE_MAX_BYPASS_ENV,
            RB.EXACT_FIRST_ENV,
            RB._DRIVE_EXACT_FIRST_ENV,
            RB.PREFLIGHT_FULL_ENV,
            RB.RECHECK_LOG_DIR_ENV,
            RB.POST_SWEEP_ENV,
            RB.POST_SWEEP_DIR_ENV,
            RB.TICKETS_ENV,
            RB.PASSES_ENV,
            RB.PASS_DIR_ENV,
            RB.TICKET_DIR_ENV,
            RB.PREFLIGHT_DIR_ENV,
            RB.RELEASE_LOG_ENV,
            RB.BATCH_LOG_ENV,
            RB.BATTERY_HOLD_ENV,
            RB.LEADER_SYNC_MARK_ENV,
            RB.LEADER_SYNC_THROTTLE_ENV,
            RB.PREFLIGHT_RUN_ENV,
            RB.PREFLIGHT_THROTTLE_ENV,
            RB.PREFLIGHT_MAX_ENV,
            RB.PREFLIGHT_LEADER_SYNC_MAX_ENV,
            RB.PREFLIGHT_SLOT_WAIT_MAX_ENV,
            RB.PREFLIGHT_LEADER_SYNC_WAIT_MAX_ENV,
            RB.PREFLIGHT_THROTTLE_POLL_ENV,
            BL.BATTERY_ENV,
            BL.QUIET_HOST_ENV,
            V.NOW,
            V.LIVE,
            *V.IDENT,
        )
    }

    try:
        os.environ.pop(RS.FAST_TRACK_ENV, None)
        os.environ.pop(RB.FULL_GATES_ENV, None)
        os.environ.pop(RB.SCOPED_FIRST_ENV, None)
        os.environ.pop(RB._DRIVE_SCOPED_FIRST_ENV, None)
        os.environ.pop(RB.MICRO_LANE_MAX_BYPASS_ENV, None)

        # ------------------------------------------------------------------ 0. sync_app.py's lists read as plain lists
        # The scoped classifier and the tools lane (release_batch.py _tools_lane_listed_gates) know the release gates
        # only through a literal reading of RELEASE_GATES: a rewrite that still runs (`[*_CORE, *_BROWSER]`) would
        # leave both blind without a word. This gate is in the browser-free tier, so the lane runs it on such a change.
        check(len(real_known) >= 100,
              f"0 sync_app.py RELEASE_GATES reads as a plain literal list ({len(real_known)} gates read; 100 at least)")
        # The same for the tests GitHub CI runs on a push to main (release_batch.py _tools_lane_ci_tests, c. of the
        # tools lane's own checks): a workflow rewritten so that its reading finds no test would leave the lane running
        # none of them, with no word. A change to a workflow goes through the line, where this gate runs.
        # Pinned against a plain reading of the same file: every check the workflow runs by `python3|node build/<check>`
        # (a `node --check` aside) is read, by name, so no layout the reader misses can drop one without this failing.
        # A check run only in a step with `if:` would have to be named here (none is: the emergency deploy runs
        # verify_live_parity.mjs and verify_r2_seed_parity.py with arguments of its own, and the push-time steps run them
        # too).
        import re as _re  # noqa: PLC0415
        wf_text = (BUILD.parent / ".github" / "workflows" / "deploy.yml").read_text(encoding="utf-8")
        plain = {m.group(2) for m in _re.finditer(r"\b(?:python3?|node)((?:\s+-[-\w]+)*)\s+(?:\./)?(build/(?:verify|audit|"
                                                  r"check)_[\w.-]+\.(?:py|mjs|cjs|js))", wf_text)
                 if "--check" not in m.group(1).split()}
        ci_real = RB._tools_lane_ci_tests(BUILD.parent)
        ci_checks = {rel for rel, _i, _a, _s, is_check in ci_real if is_check}
        # A check whose command the lane could only name (shell variables, quotes, an odd interpreter flag) would never
        # run before the push again: every check CI runs must be one the lane can run as written.
        ci_named_only = sorted(rel for rel, _i, _a, sh, is_check in ci_real if is_check and sh)
        check(ci_checks == plain and len(ci_checks) >= 25 and not ci_named_only
              and {"build/verify_release_batch.py", "build/verify_release_batch_cap.py", "build/verify_release_lead.py",
                   "build/verify_release_catch_up.py"} <= ci_checks
              and ("build/verify_live_parity.mjs", "node", ("--smoke-browser",), False, True) in ci_real
              and ("build/verify_live_parity.mjs", "node", (), False, True) not in ci_real
              and not any(rel == "build/verify_r2_seed_parity.py" and args for rel, _i, args, _s, _c in ci_real)
              and ("build/tier_shadow_report.py", "python", ("--json",), False, False) in ci_real
              and not any(rel == "build/release_lock.py" for rel, *_x in ci_real),
              f"0b .github/workflows/deploy.yml reads as the tests a push to main runs ({len(ci_checks)} checks read, the "
              f"same as a plain reading finds: {sorted(plain ^ ci_checks) or 'no difference'}; the four release-tool tests "
              f"among them; none the lane could only name: {ci_named_only or 'none'}), and not the emergency deploy's "
              "steps (its lock, its live parity run, its seed checks)")

        # ------------------------------------------------------------------ 1. Pure classifier: positive scoped cases
        svg_html = BASE_HTML.replace(
            b'<rect x="9" y="9" width="6" height="6"/>',
            b'<circle cx="12" cy="10" r="2"/>',
        ).replace(b"19.6.547", b"19.6.548")
        r_eef = RS.classify_diff_blobs(
            app_changes=[
                ("M", "sw.js", BASE_SW, BASE_SW.replace(b"19.6.547", b"19.6.548")),
                ("M", "manifest.json", BASE_MANIFEST, BASE_MANIFEST.replace(b"19.6.547", b"19.6.548")),
                ("M", "index.html", BASE_HTML, svg_html),
                ("M", "js/step_up_auth.js", b"a\n", b"b\n"),
                ("M", "js/totp_auth.js", b"a\n", b"b\n"),
            ],
            site_changes=[],
            entry_gates=["isabi-app: node build/verify_totp_e2e.mjs"],
            known_release_gates=real_known,
        )
        check(
            r_eef["tier"] == "scoped"
            and ("isabi-app", "build/verify_totp_e2e.mjs", "node") in r_eef["gates"]
            and ("isabi", "build/verify_totp_edge.mjs", "node") in r_eef["gates"]
            and ("isabi-app", "build/verify_step_up_auth.mjs", "node") in r_eef["gates"]
            and ("isabi-app", "build/verify_boot_saved_scope.mjs", "node") in r_eef["gates"]
            and ("isabi", "build/verify_pwa_ios_contract.py", "python") in r_eef["gates"]
            and len(r_eef["scopeHash"]) == 12,
            "1a eef4727d shape (SVG index.html + step_up_auth.js + totp_auth.js + version restamp) classifies scoped",
        )

        r_cp = RS.classify_diff_blobs(
            app_changes=[
                ("M", "js/client_portal.js", b"a\n", b"b\n"),
                ("M", "css/client_portal.css", b"a\n", b"b\n"),
                ("M", "data/clients/bazooka_seed.json", b"{}", b'{"x":1}'),
            ],
            site_changes=[("M", "functions/_lib/client_portal.js", b"a\n", b"b\n")],
            known_release_gates=real_known,
        )
        check(
            r_cp["tier"] == "scoped"
            and ("isabi", "build/verify_client_portal_edge.mjs", "node") in r_cp["gates"]
            and ("isabi-app", "build/verify_bazooka_candidate_sim.mjs", "node") in r_cp["gates"]
            and ("isabi-app", "build/verify_page_proportions.mjs", "node") not in r_cp["gates"],
            "1b Client Portal module/css/seed/edge classifies scoped with exact Client Portal gates and without page_proportions",
        )

        r_ob = RS.classify_diff_blobs(
            app_changes=[
                ("M", "js/owner_billing.js", b"a\n", b"b\n"),
                ("M", "css/owner_billing.css", b"a\n", b"b\n"),
            ],
            site_changes=[("M", "functions/_lib/owner_billing.js", b"a\n", b"b\n")],
            known_release_gates=real_known,
        )
        check(
            r_ob["tier"] == "scoped"
            and ("isabi", "build/verify_owner_billing_edge.mjs", "node") in r_ob["gates"]
            and ("isabi-app", "build/verify_billing_phase4.mjs", "node") in r_ob["gates"],
            "1c Owner Billing module/css/edge classifies scoped",
        )

        r_css = RS.classify_diff_blobs(
            app_changes=[("M", "css/app.css", b"a\n", b"b\n")],
            site_changes=[],
            known_release_gates=real_known,
        )
        check(
            r_css["tier"] == "scoped"
            and ("isabi-app", "build/verify_page_proportions.mjs", "node") in r_css["gates"]
            and ("isabi-app", "build/verify_table_craft.mjs", "node") in r_css["gates"]
            and ("isabi-app", "build/verify_mobile_popovers.mjs", "node") in r_css["gates"]
            and ("isabi-app", "build/verify_company_switch.mjs", "node") in r_css["gates"],
            "1d shared css/app.css classifies scoped and includes proportions + table_craft + mobile_popovers + company_switch",
        )
        r_dops_css = RS.classify_diff_blobs(
            app_changes=[("M", "css/daily_ops.css", b"a\n", b"b\n")],
            site_changes=[],
            known_release_gates=real_known,
        )
        check(
            r_dops_css["tier"] == "scoped"
            and ("isabi-app", "build/verify_page_proportions.mjs", "node") in r_dops_css["gates"]
            and ("isabi-app", "build/verify_form_proportions.mjs", "node") in r_dops_css["gates"]
            and ("isabi-app", "build/verify_company_switch.mjs", "node") in r_dops_css["gates"],
            "1d2 css/daily_ops.css classifies scoped and keeps the aux-CSS gates plus company_switch",
        )

        dict_i18n = BASE_I18N.replace(b'"Save": "Enregistrer"', b'"Save": "Enregistrer",\n      "Close": "Fermer"')
        r_i18n = RS.classify_diff_blobs(
            app_changes=[
                ("M", "build/i18n_dict.json", b"{}", b'{"x":1}'),
                ("M", "js/i18n.js", BASE_I18N, dict_i18n),
            ],
            site_changes=[],
            known_release_gates=real_known,
        )
        check(
            r_i18n["tier"] == "scoped"
            and ("isabi-app", "build/verify_i18n_templates.mjs", "node") in r_i18n["gates"],
            "1e i18n_dict.json + DICT-only js/i18n.js classifies scoped",
        )

        sync_added = BASE_SYNC_SRC.replace(
            b'("isabi", "build/verify_totp_edge.mjs", "node"),\n',
            b'("isabi", "build/verify_totp_edge.mjs", "node"),\n    ("isabi", "build/verify_new_thing.py", "python"),\n',
        )
        r_mech = RS.classify_diff_blobs(
            app_changes=[
                ("M", "server.py", b'MIN_SYNC_SHELL_VER = "19.6.530"\nx = 1\n', b'MIN_SYNC_SHELL_VER = "19.6.531"\nx = 1\n'),
                ("M", "js/totp_auth.js", b"a\n", b"b\n"),
            ],
            site_changes=[
                ("M", "app/sw.js", b"old", b"new"),
                ("M", "functions/_lib/deployed_shell.js", b"old", b"new"),
                ("M", "functions/_lib/d1_store.js", b"export const MIN_SYNC_SHELL_VER = '19.6.530';\nx=1;\n", b"export const MIN_SYNC_SHELL_VER = '19.6.531';\nx=1;\n"),
                ("M", "build/sync_app.py", BASE_SYNC_SRC, sync_added),
                ("A", "build/verify_new_thing.py", None, b"print('ok')\n"),
            ],
            known_release_gates=set(real_known),
        )
        check(
            r_mech["tier"] == "scoped"
            and ("isabi-app", "build/verify_min_shell_ver_local.py", "python") in r_mech["gates"]
            and ("isabi", "build/verify_min_shell_parity.py", "python") in r_mech["gates"]
            and ("isabi", "build/verify_new_thing.py", "python") in r_mech["gates"],
            "1f mechanical MIN_SYNC_SHELL_VER bump + generated app/ + additive sync_app.py RELEASE_GATES keeps scoped",
        )

        # ------------------------------------------------------------------ 2. Adversarial fail-closed -> full cases
        adv_cases: list[tuple[str, dict]] = [
            ("core js/app.js", dict(app_changes=[("M", "js/app.js", b"a", b"b")], site_changes=[])),
            ("core js/forms_engine.js", dict(app_changes=[("M", "js/forms_engine.js", b"a", b"b")], site_changes=[])),
            ("sw.js non-stamp edit", dict(app_changes=[("M", "sw.js", BASE_SW, BASE_SW + b"// cache change\n")], site_changes=[])),
            ("manifest.json non-stamp edit", dict(app_changes=[("M", "manifest.json", BASE_MANIFEST, BASE_MANIFEST + b" ")], site_changes=[])),
            ("index.html <script> src change", dict(app_changes=[("M", "index.html", BASE_HTML, BASE_HTML.replace(b"&d=1122334455", b"&d=9999999999"))], site_changes=[])),
            ("index.html self-closing <script/>", dict(app_changes=[("M", "index.html", BASE_HTML, BASE_HTML.replace(b"</body>", b'<script src="evil.js"/></body>'))], site_changes=[])),
            ("index.html <base> tag added", dict(app_changes=[("M", "index.html", BASE_HTML, BASE_HTML.replace(b"</body>", b'<base href="/evil/"></body>'))], site_changes=[])),
            ("index.html <head> change", dict(app_changes=[("M", "index.html", BASE_HTML, BASE_HTML.replace(b"</head>", b"<meta name=\"x\" content=\"1\"></head>"))], site_changes=[])),
            ("index.html removed DOM id", dict(app_changes=[("M", "index.html", BASE_HTML, BASE_HTML.replace(b'id="pkBtn"', b'data-x="1"'))], site_changes=[])),
            ("index.html added inline onclick", dict(app_changes=[("M", "index.html", BASE_HTML, BASE_HTML.replace(b'id="pkBtn">', b'id="pkBtn" onclick="alert(1)">'))], site_changes=[])),
            ("index.html <style> block added", dict(app_changes=[("M", "index.html", BASE_HTML, BASE_HTML.replace(b"</body>", b"<style>body{}</style></body>"))], site_changes=[])),
            ("js/i18n.js engine code edit", dict(app_changes=[("M", "js/i18n.js", BASE_I18N, BASE_I18N.replace(b"return s;", b"return s + '!';"))], site_changes=[])),
            ("server.py logic edit", dict(app_changes=[("M", "server.py", b'MIN_SYNC_SHELL_VER = "19.6.530"\nx=1\n', b'MIN_SYNC_SHELL_VER = "19.6.531"\nx=2\n')], site_changes=[])),
            ("d1_store.js logic edit", dict(app_changes=[], site_changes=[("M", "functions/_lib/d1_store.js", b"export const MIN_SYNC_SHELL_VER = '19.6.530';\nx=1;\n", b"export const MIN_SYNC_SHELL_VER = '19.6.531';\nx=2;\n")])),
            ("functions/_lib/row_sync.js", dict(app_changes=[], site_changes=[("M", "functions/_lib/row_sync.js", b"a", b"b")])),
            ("migrations/0001_schema.sql", dict(app_changes=[], site_changes=[("M", "migrations/0001_schema.sql", b"a", b"b")])),
            ("js/seed_core.json", dict(app_changes=[("M", "js/seed_core.json", b"{}", b'{"a":1}')], site_changes=[])),
            ("unknown js/new_module.js", dict(app_changes=[("A", "js/new_module.js", None, b"a")], site_changes=[])),
            ("sync_app.py removed gate", dict(app_changes=[], site_changes=[("M", "build/sync_app.py", BASE_SYNC_SRC, BASE_SYNC_SRC.replace(b'    ("isabi", "build/verify_totp_edge.mjs", "node"),\n', b""))])),
            ("deleted verify script", dict(app_changes=[("D", "build/verify_totp_e2e.mjs", b"a", None)], site_changes=[])),
            ("modified verify_mfg.mjs", dict(app_changes=[("M", "build/verify_mfg.mjs", b"a", b"b")], site_changes=[])),
            ("empty effective diff", dict(app_changes=[("M", "sw.js", BASE_SW, BASE_SW.replace(b"19.6.547", b"19.6.548"))], site_changes=[])),
        ]
        failed_adv = []
        for label, kw in adv_cases:
            res = RS.classify_diff_blobs(known_release_gates=set(real_known), **kw)
            if res["tier"] != "full":
                failed_adv.append((label, res))
        check(not failed_adv, f"2a all {len(adv_cases)} adversarial cases fail closed to full ({len(adv_cases) - len(failed_adv)}/{len(adv_cases)})")

        r_bs = RS.classify_diff_blobs(
            app_changes=[],
            site_changes=[
                ("A", "build\\verify_new_thing.py", None, b"print('ok')\n"),
                ("M", "build\\sync_app.py", BASE_SYNC_SRC, sync_added),
            ],
            known_release_gates=set(real_known),
        )
        check(
            r_bs["tier"] == "scoped" and ("isabi", "build/verify_new_thing.py", "python") in r_bs["gates"],
            "2c backslash path normalization sorts build\\sync_app.py ahead of new verify_*.py",
        )

        os.environ[RS.FAST_TRACK_ENV] = "off"
        r_off = RS.classify_diff_blobs(
            app_changes=[("M", "js/totp_auth.js", b"a", b"b")],
            site_changes=[],
            known_release_gates=real_known,
        )
        os.environ.pop(RS.FAST_TRACK_ENV, None)
        check(r_off["tier"] == "full" and "ISABI_FAST_TRACK=off" in r_off["reason"], "2b ISABI_FAST_TRACK=off kills fast track")

        # 2d. A client extractor edited together with what judges it (a check, or the saved output the checks read) runs
        # everything: the sums and their answers moved in one change. No mapping names the extractors today, so this holds
        # by itself; whoever maps them later has to keep it. The second check maps them in this process only, to show the
        # first one would fail.
        extractors = [f"build/extract_bazooka_{n}.py" for n in ("source", "detail", "review")]
        judges = ["build/verify_bazooka_phase6.py", "build/verify_bazooka_phase7.mjs", "data/clients/bazooka_seed.json"]

        def route_of(*paths: str) -> tuple[str, str]:
            """The tier, and the footprint kind the narrower release lanes would read (shared = never narrowed)."""
            with patch.dict(os.environ, {RS.TIERS_ENV: "shadow"}):
                res = RS.classify_diff_blobs(app_changes=[("M", rel, b"a\n", b"b\n") for rel in paths], site_changes=[],
                                             known_release_gates=set(real_known))
            return res["tier"], str((res.get("footprint") or {}).get("kind"))

        def narrowed() -> list[str]:
            return [f"{src} + {judge}" for src in extractors for judge in judges
                    if {route_of(src, judge), route_of(judge, src)} != {("full", "shared")}]

        alone, escaped = [route_of(judge)[0] for judge in judges], narrowed()
        check(alone == ["scoped"] * len(judges) and not escaped,
              f"2d a client extractor changed with its check or its saved output runs everything and stays out of the narrower "
              f"lanes, in either order, though each of those alone is scoped (escaped={escaped[:3]})")
        with patch.dict(RS._APP_SCOPED_GATES, dict.fromkeys(extractors, RS._CLIENT_PORTAL_GATES)):
            would_escape = narrowed()
        check(len(would_escape) == len(extractors) * len(judges) and not narrowed(),
              f"2d2 control: with the extractors mapped to the portal's checks, 2d reports every pair ({len(would_escape)}), and "
              f"none once the mapping is gone")
        with patch.object(RS, "compute_footprint", return_value={"kind": "local"}):
            would_narrow = narrowed()
        check(len(would_narrow) == len(extractors) * len(judges),
              f"2d3 control: a footprint narrower than shared is reported for every pair too ({len(would_narrow)})")

        # ------------------------------------------------------------------ 3. sync_app.py CLI, subsetting & telemetry
        bad_cli = False
        try:
            with contextlib.redirect_stderr(io.StringIO()):
                SA.parse_cli_args(["--scoped-gate", "isabi/build/verify_totp_edge.mjs"])
        except SystemExit:
            bad_cli = True
        check(bad_cli, "3a --scoped-gate without --scoped-fast-track is rejected")

        ns = SA.parse_cli_args([
            "--dry", "--scoped-fast-track", "totp icon",
            "--scoped-gate", "isabi/build/verify_totp_edge.mjs",
        ])
        check(ns.scoped_fast_track == "totp icon" and ns.scoped_gate == ["isabi/build/verify_totp_edge.mjs"], "3b --scoped-fast-track + --scoped-gate parse cleanly")

        dry_buf = io.StringIO()
        orig_dry = (SA.APP_SRC_ROOT, SA.verify_shell_version_parity)
        with tempfile.TemporaryDirectory() as td_dry:
            try:
                SA.APP_SRC_ROOT, SA.verify_shell_version_parity = td_dry, (lambda: "1.2.3")
                with contextlib.redirect_stdout(dry_buf):
                    SA.print_dry_run_plan(ns)
            finally:
                SA.APP_SRC_ROOT, SA.verify_shell_version_parity = orig_dry
        check("SCOPED FAST-TRACK" in dry_buf.getvalue() and "SKIP (scoped fast-track" in dry_buf.getvalue(), "3c --dry prints scoped fast-track plan")

        # Subset execution & telemetry check on temp sandbox
        orig_sa = (
            SA.APP_SRC_ROOT, SA.APP_OUT, SA.ISABI_ROOT,
            SA.verify_shell_version_parity, SA.verify_seed_manifest_parity,
            SA.rederive_deployed_shell_ver, SA.write_deployed_shell_ver,
            SA.subprocess.run, SA._node_runtime, SA.RELEASE_GATES,
        )
        ran_cmds: list[str] = []
        with tempfile.TemporaryDirectory() as td_sync:
            src_a, site_s = os.path.join(td_sync, "isabi-app"), os.path.join(td_sync, "isabi")
            tel_p = os.path.join(td_sync, "tel.json")
            os.makedirs(os.path.join(src_a, "js"))
            os.makedirs(os.path.join(src_a, "build"))
            os.makedirs(os.path.join(site_s, "build"))
            for rel in ("sw.js", "index.html", "js/app.js"):
                put(pathlib.Path(src_a) / rel, "// x\n")
            g_totp = ("isabi", "build/verify_totp_edge.mjs", "node")
            g_other = ("isabi-app", "build/verify_other_unrelated.mjs", "node")
            g_pwa = ("isabi", "build/verify_pwa_ios_contract.py", "python")
            g_bundle = [("isabi", rel, "python") for _r, rel in SA.POST_SYNC_ONLY_GATES]
            for repo_k, rel_k, _i in [g_totp, g_other, g_pwa, *g_bundle]:
                base_d = src_a if repo_k == "isabi-app" else site_s
                put(pathlib.Path(base_d) / rel_k, "// gate\n")
            put(pathlib.Path(src_a) / "build/verify_speed_budget.mjs", "// speed\n")

            def rec_run(cmd, **kw):
                ran_cmds.append(" ".join(str(x) for x in cmd))
                return subprocess.CompletedProcess(cmd, 0, "ok\n", "")

            os.environ[SA.SYNC_TELEMETRY_ENV] = tel_p
            try:
                SA.APP_SRC_ROOT, SA.APP_OUT, SA.ISABI_ROOT = src_a, os.path.join(site_s, "app"), site_s
                SA.verify_shell_version_parity = lambda: "1.2.3"
                SA.verify_seed_manifest_parity = lambda *_a, **_k: {"coreHash": "c", "recordsHash": "r", "industriesHash": "i"}
                SA.rederive_deployed_shell_ver = lambda: ("1.2.3", False)
                SA.write_deployed_shell_ver = lambda _v: False
                SA.subprocess.run = rec_run
                SA._node_runtime = lambda: ("node", dict(os.environ))
                SA.RELEASE_GATES = [g_totp, g_other, g_pwa, *g_bundle]
                with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                    SA.sync_command_app(
                        skip_i18n_audit=True,
                        scoped_fast_track="totp_auth.js",
                        scoped_gates=["isabi/build/verify_totp_edge.mjs"],
                    )
            finally:
                (
                    SA.APP_SRC_ROOT, SA.APP_OUT, SA.ISABI_ROOT,
                    SA.verify_shell_version_parity, SA.verify_seed_manifest_parity,
                    SA.rederive_deployed_shell_ver, SA.write_deployed_shell_ver,
                    SA.subprocess.run, SA._node_runtime, SA.RELEASE_GATES,
                ) = orig_sa
                os.environ.pop(SA.SYNC_TELEMETRY_ENV, None)
            tel_doc = json.loads(pathlib.Path(tel_p).read_text(encoding="utf-8"))
        joined_ran = "\n".join(ran_cmds)
        check(
            "verify_totp_edge.mjs" in joined_ran
            and "verify_pwa_ios_contract.py" in joined_ran
            and "verify_deployed_shell.py" in joined_ran
            and "verify_other_unrelated.mjs" not in joined_ran
            and "verify_speed_budget.mjs" not in joined_ran
            and tel_doc.get("releaseScope") == "scoped",
            "3d sync_command_app --scoped-fast-track runs only scoped + pwa + bundle gates, skips unrelated & speed gate, writes releaseScope=scoped",
        )

        # ------------------------------------------------------------------ 4. Full bare-repo preflight -> join -> lead -> post-sweep
        tmp = pathlib.Path(tempfile.mkdtemp(prefix="isabi-fast-track-e2e-"))
        os.environ.update(V.IDENT)
        os.environ[V.LIVE] = "19.6.100"
        os.environ[RB.RELEASE_LOG_ENV] = "off"
        os.environ[RB.BATTERY_HOLD_ENV] = "off"
        os.environ[RB.TICKETS_ENV] = "on"
        os.environ[RB.PASSES_ENV] = "on"
        os.environ[RB.PASS_DIR_ENV] = str(tmp / "passes")
        os.environ[RB.TICKET_DIR_ENV] = str(tmp / "tickets")
        os.environ[RB.PREFLIGHT_DIR_ENV] = str(tmp / "preflight")
        os.environ[RB.POST_SWEEP_DIR_ENV] = str(tmp / "post_sweep")
        os.environ[RB.BATCH_LOG_ENV] = str(tmp / "batches.log")
        V.tick()

        real_exec, real_spawn, real_sleep, real_mono = RB._lead_exec, RB._spawn_lead, RB._sleep, RB._mono
        try:
            for name in ("isabi.git", "isabi-app.git"):
                git(tmp, "init", "-q", "--bare", "-b", "main", str(tmp / name))
            seed = V.session(tmp, "seed")
            seed_app = seed.parent / "isabi-app"
            for rel, body in (
                ("sw.js", V.SW), ("index.html", V.INDEX), ("manifest.json", V.MANIFEST), ("js/app.js", V.APP_JS),
                ("js/totp_auth.js", "// totp\n"), ("js/client_portal.js", "// cp\n"), ("js/command_palette.js", "// cmd\n"), ("server.py", "MIN_SYNC_SHELL_VER = '19.6.95'\n"),
                ("build/verify_totp_e2e.mjs", "// totp e2e\n"), ("build/verify_boot_saved_scope.mjs", "// boot\n"),
                ("build/verify_bazooka_phase2.mjs", "// cp2\n"), ("build/verify_command_palette.mjs", "// cmd gate\n"),
                # css/command_palette.css also maps the company tray gate: seed it too, or a missing mapped
                # gate fails closed to full (4i) and every command_palette.css fixture stops being scoped.
                ("build/verify_company_switch.mjs", "// company switch gate\n"),
            ):
                put(seed_app / rel, body)
            for rel, body in (
                ("app/sw.js", V.SW), ("functions/_lib/deployed_shell.js", "export const DEPLOYED_SHELL_VER = '19.6.100';\n"),
                ("functions/_lib/d1_store.js", "export const MIN_SYNC_SHELL_VER = '19.6.95';\n"),
                ("functions/_lib/totp.js", "// totp edge\n"),
                ("build/sync_app.py", 'RELEASE_GATES = [("isabi", "build/verify_totp_edge.mjs", "node")]\n# "--scoped-fast-track" "--gates-passed"\n'),
                ("build/verify_totp_edge.mjs", "// totp edge\n"),
                ("build/verify_pwa_ios_contract.py", "# pwa\n"),
            ):
                put(seed / rel, body)
            for repo in (seed_app, seed):
                git(repo, "add", "-A")
                git(repo, "commit", "-q", "-m", "seed")
                git(repo, "push", "-q", "origin", "HEAD:main")

            S1 = V.session(tmp, "S1")
            S2 = V.session(tmp, "S2")
            D = V.session(tmp, "driver")
            calls: list[tuple[str, list[str]]] = []

            def fake_exec(unit: dict, log: pathlib.Path, env: dict, cwd: pathlib.Path) -> int:
                calls.append((unit["key"], list(unit.get("argv") or [])))
                log.write_text("ok\n", encoding="utf-8")
                app = cwd.parent / "isabi-app"
                if unit["key"] == "sync":
                    ver = RB.shell_ver_of((app / "sw.js").read_bytes())
                    (cwd / "app").mkdir(exist_ok=True)
                    (cwd / "app" / "sw.js").write_bytes((app / "sw.js").read_bytes())
                    put(cwd / "functions" / "_lib" / "deployed_shell.js", f"export const DEPLOYED_SHELL_VER = '{ver}';\n")
                elif unit["key"] == "deploy":
                    quiet(RL.claim_deploy, cwd, git(cwd, "rev-parse", "HEAD"), "pages-only deploy")
                    os.environ[V.LIVE] = RB.shell_ver_of((cwd / "app" / "sw.js").read_bytes())
                elif unit["key"].startswith("push:"):
                    return real_exec(unit, log, env, cwd)
                return 0

            RB._lead_exec = fake_exec
            RB._sleep = lambda _s: V.tick(5)
            RB._mono = lambda: float(V.CLOCK[0])

            # 4a. Scoped preflight for js/totp_auth.js edit
            V.feature(S1.parent / "isabi-app", "wt/totp-fix", {"js/totp_auth.js": "// totp v2\n"})
            V.tick()
            st_pf, msg_pf = quiet(
                RB.preflight, S1, holder="s1", summary="totp fix", app_branch="wt/totp-fix",
                gates=["isabi-app: node build/verify_totp_e2e.mjs"],
            )
            pf_keys = [c[0] for c in calls]
            sync_argv_pf = next(c[1] for c in calls if c[0] == "sync")
            check(
                st_pf == "PASSED" and "(scoped)" in msg_pf
                and "main:boot" in pf_keys and "main:desktop" not in pf_keys and "main:mobile" not in pf_keys
                and "--scoped-fast-track" in sync_argv_pf
                and "isabi/build/verify_totp_edge.mjs" in sync_argv_pf,
                "4a scoped preflight runs mapped gates + main:boot + scoped sync_app.py (skips verify_mfg desktop/mobile)",
            )

            # 4b. Pass-cache isolation: scoped pass must NOT satisfy preflight --full
            calls.clear()
            V.tick()
            st_full, msg_full = quiet(
                RB.preflight, S1, holder="s1", summary="totp fix", app_branch="wt/totp-fix",
                gates=["isabi-app: node build/verify_totp_e2e.mjs"], full=True,
            )
            full_keys = [c[0] for c in calls]
            full_sync_argv = next(c[1] for c in calls if c[0] == "sync")
            check(
                st_full == "PASSED" and "(full)" in msg_full
                and "main:desktop" in full_keys and "main:mobile" in full_keys
                and "--scoped-fast-track" not in full_sync_argv,
                "4b pass-cache isolation: scoped preflight pass never skips preflight --full desktop/mobile/full-sync",
            )

            # Re-run scoped preflight so ticket is scoped, then join & lead (verify lead reuses scoped sync pass!)
            calls.clear()
            V.tick()
            quiet(
                RB.preflight, S1, holder="s1", summary="totp fix", app_branch="wt/totp-fix",
                gates=["isabi-app: node build/verify_totp_e2e.mjs"],
            )
            quiet(
                RB.join, S1, holder="s1", summary="totp fix", app_branch="wt/totp-fix",
                gates=["isabi-app: node build/verify_totp_e2e.mjs"],
            )
            calls.clear()
            V.tick()
            st_ld, _msg_ld = quiet(RB.lead, D, holder="driver")
            ld_sync_argv = next(c[1] for c in calls if c[0] == "sync")
            ld_keys = [c[0] for c in calls]
            line_after = RB.read_line(S1)
            shipped_e = next(e for e in line_after if e.get("state") == "shipped")
            batch_recs = [json.loads(ln) for ln in (tmp / "batches.log").read_text(encoding="utf-8").splitlines() if ln.strip()]
            check(
                st_ld == "SHIPPED"
                and "main:desktop" not in ld_keys and "main:mobile" not in ld_keys
                and "--gates-passed" in ld_sync_argv
                and shipped_e.get("releaseScope") == "scoped"
                and (shipped_e.get("postDeploySweep") or {}).get("state") == "pending"
                and batch_recs[-1].get("releaseScope") == "scoped",
                "4c scoped lead reuses preflight sync:scoped pass via --gates-passed, ships scoped, marks postDeploySweep pending",
            )

            # 4d. post-sweep --dry & --if-idle yield when waiting entry exists, then pass when idle
            st_dry, msg_dry = quiet(RB.post_sweep, D, dry=True)
            check(st_dry == "DRY" and shipped_e["id"] in msg_dry, "4d post-sweep --dry reports pending scoped entry")

            # 4e/4f. post-sweep --if-idle yields when waiting; core js/app.js change runs full desktop + mobile + full sync
            calls.clear()
            V.feature(S2.parent / "isabi-app", "wt/core-change", {"js/app.js": V.APP_JS + "// core\n"})
            V.tick()
            quiet(RB.preflight, S2, holder="s2", summary="core change", app_branch="wt/core-change")
            pf2_keys = [c[0] for c in calls]
            quiet(RB.join, S2, holder="s2", summary="core change", app_branch="wt/core-change")
            st_busy, _ = quiet(RB.post_sweep, D, if_idle=True)
            check(st_busy == "BUSY", "4e post-sweep --if-idle yields when a waiting entry is in line")

            # Ship S2 (full batch), verify batch #2 ran full desktop+mobile (in preflight) and full sync (without --scoped-fast-track)
            calls.clear()
            V.tick()
            st_ld2, _ = quiet(RB.lead, D, holder="driver")
            ld2_sync_argv = next(c[1] for c in calls if c[0] == "sync")
            check(
                st_ld2 == "SHIPPED"
                and "main:desktop" in pf2_keys and "main:mobile" in pf2_keys
                and "--scoped-fast-track" not in ld2_sync_argv,
                "4f core js/app.js change runs full desktop + mobile + full sync",
            )

            # Under Phase 4 Rule 1, S2's full Shared core release cleared S1's ancestor sweep debt!
            s1_cleared = next(e for e in RB.read_line(S1) if e["id"] == shipped_e["id"])
            st_dry_none, _ = quiet(RB.post_sweep, D, dry=True)

            # Now ship a fresh scoped S1 entry and verify post-sweep runs sync + main:desktop + main:mobile and marks ok
            V.feature(S1.parent / "isabi-app", "wt/totp-fix-2", {"js/totp_auth.js": "// totp v2b\n"})
            V.tick()
            quiet(RB.preflight, S1, holder="s1", summary="totp ps2", app_branch="wt/totp-fix-2", gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            quiet(RB.join, S1, holder="s1", summary="totp ps2", app_branch="wt/totp-fix-2", gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            V.tick()
            st_ld_sc2, _ = quiet(RB.lead, D, holder="driver")
            shipped_ps = next(e for e in RB.read_line(S1) if e.get("state") == "shipped" and e["summary"] == "totp ps2")

            calls.clear()
            V.tick()
            st_ps, _ = quiet(RB.post_sweep, D, if_idle=True)
            ps_keys = [c[0] for c in calls]
            s1_now = next(e for e in RB.read_line(S1) if e["id"] == shipped_ps["id"])
            check(
                st_ld_sc2 == "SHIPPED"
                and (s1_cleared.get("postDeploySweep") or {}).get("state") == "ok"
                and bool((s1_cleared.get("postDeploySweep") or {}).get("clearedBy"))
                and st_dry_none == "NOTHING"
                and st_ps == "OK"
                and ps_keys == ["sync", "main:desktop", "main:mobile"]
                and (s1_now.get("postDeploySweep") or {}).get("state") == "ok",
                "4g Shared core clears ancestor sweep debt, then post-sweep runs full sync + verify_mfg desktop + mobile and marks entry ok",
            )

            # 4h. Mixed batch (scoped + full) classifies as full
            V.feature(S1.parent / "isabi-app", "wt/mix-scoped", {"js/command_palette.js": "// cmd v2\n"})
            V.feature(S2.parent / "isabi-app", "wt/mix-core", {"js/app.js": V.APP_JS + "// core2\n"})
            V.tick()
            quiet(RB.preflight, S1, holder="s1", summary="cmd", app_branch="wt/mix-scoped", gates=["isabi-app: node build/verify_command_palette.mjs"])
            quiet(RB.preflight, S2, holder="s2", summary="core", app_branch="wt/mix-core")
            quiet(RB.join, S1, holder="s1", summary="cmd", app_branch="wt/mix-scoped", gates=["isabi-app: node build/verify_command_palette.mjs"])
            quiet(RB.join, S2, holder="s2", summary="core", app_branch="wt/mix-core")
            calls.clear()
            V.tick()
            st_mix, _ = quiet(RB.lead, D, holder="driver")
            mix_keys = [c[0] for c in calls]
            check(
                st_mix == "SHIPPED" and "main:desktop" in mix_keys and "main:mobile" in mix_keys
                and "--scoped-fast-track" not in next(c[1] for c in calls if c[0] == "sync"),
                "4h mixed batch (scoped + full) runs full suite",
            )

            # 4i. Missing mapped gate on disk fails closed to full in _compute_batch_scope
            V.feature(S1.parent / "isabi-app", "wt/missing-gate", {"js/client_portal.js": "// cp v2\n"})
            V.tick()
            quiet(RB.preflight, S1, holder="s1", summary="cp missing gate", app_branch="wt/missing-gate")
            missing_scope = RB._compute_batch_scope(
                S1,
                S1.parent / "isabi-app",
                {
                    "base": {
                        "site": git(S1, "rev-parse", "origin/main"),
                        "app": git(S1.parent / "isabi-app", "rev-parse", "origin/main"),
                    },
                    "entries": [],
                },
            )
            check(
                missing_scope.get("tier") == "full"
                and "mapped gate missing on disk" in str(missing_scope.get("reason") or ""),
                "4i missing mapped gate on disk fails closed to full in _compute_batch_scope",
            )

            # 4j. _peel preserves full scope on mixed batch so failing check cannot be skipped
            V.feature(S1.parent / "isabi-app", "wt/peel-scoped", {"js/totp_auth.js": "// totp v3\n"})
            V.feature(S2.parent / "isabi-app", "wt/peel-full", {"js/app.js": V.APP_JS + "// core3\n"})
            V.tick()
            quiet(RB.preflight, S1, holder="s1", summary="totp peel", app_branch="wt/peel-scoped", gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            quiet(RB.preflight, S2, holder="s2", summary="core peel", app_branch="wt/peel-full")
            e_p1 = quiet(RB.join, S1, holder="s1", summary="totp peel", app_branch="wt/peel-scoped", gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            e_p2 = quiet(RB.join, S2, holder="s2", summary="core peel", app_branch="wt/peel-full")
            quiet(RB.take, D, holder="driver")
            peeled = quiet(RB._peel, D, [e_p2["id"]], probe={"sig": "main:desktop", "label": "verify_mfg", "peeled": [{"id": e_p2["id"]}], "units": 1, "confirmed": True})
            check((peeled.get("scope") or {}).get("tier") == "full", "4j _peel preserves full scope on peeled probe batch")
            quiet(RB.abort, D)
            quiet(RB.leave, S1, e_p1["id"], force=True)
            quiet(RB.leave, S2, e_p2["id"], force=True)

            # 4k. --full-gates, ISABI_FULL_GATES=1, and ISABI_FAST_TRACK=off (join refusal + already-taken lead override)
            V.feature(S1.parent / "isabi-app", "wt/full-override", {"js/totp_auth.js": "// totp v4\n"})
            V.tick()
            quiet(RB.preflight, S1, holder="s1", summary="totp override", app_branch="wt/full-override", gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            off_refused = False
            os.environ[RS.FAST_TRACK_ENV] = "off"
            try:
                try:
                    quiet(RB.join, S1, holder="s1", summary="totp override", app_branch="wt/full-override", gates=["isabi-app: node build/verify_totp_e2e.mjs"])
                except RB.BatchError:
                    off_refused = True
            finally:
                os.environ.pop(RS.FAST_TRACK_ENV, None)
            quiet(RB.join, S1, holder="s1", summary="totp override", app_branch="wt/full-override", gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            calls.clear()
            V.tick()
            st_fg, _ = quiet(RB.lead, D, holder="driver", full_gates=True)
            fg_keys = [c[0] for c in calls]
            fg_sync = next(c[1] for c in calls if c[0] == "sync")
            check(
                off_refused and st_fg == "SHIPPED"
                and "main:desktop" in fg_keys and "main:mobile" in fg_keys
                and "--scoped-fast-track" not in fg_sync,
                "4k ISABI_FAST_TRACK=off refuses scoped ticket at join and --full-gates forces full desktop/mobile/sync",
            )

            # Reset ISABI_FAST_TRACK=off mid-flight on an already-taken batch forces full suite
            V.feature(S1.parent / "isabi-app", "wt/taken-then-off", {"js/totp_auth.js": "// totp v5\n"})
            V.tick()
            quiet(RB.preflight, S1, holder="s1", summary="totp taken", app_branch="wt/taken-then-off", gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            quiet(RB.join, S1, holder="s1", summary="totp taken", app_branch="wt/taken-then-off", gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            taken_b = quiet(RB.take, D, holder="driver")
            os.environ[RS.FAST_TRACK_ENV] = "off"
            try:
                calls.clear()
                st_off_ld, _ = quiet(RB.lead, D, holder="driver")
            finally:
                os.environ.pop(RS.FAST_TRACK_ENV, None)
            off_ld_keys = [c[0] for c in calls]
            off_ld_sync = next(c[1] for c in calls if c[0] == "sync")
            check(
                (taken_b.get("scope") or {}).get("tier") == "scoped"
                and st_off_ld == "SHIPPED" and "main:desktop" in off_ld_keys
                and "--scoped-fast-track" not in off_ld_sync,
                "4k2 ISABI_FAST_TRACK=off after take overrides already-taken batch to full",
            )

            # 4l. isabi-only scoped release (shell == "") runs main:boot, marks postDeploySweep pending, and sweeps sync only
            V.feature(S1, "wt/site-totp-edge", {"functions/_lib/totp.js": "// totp edge v2\n"})
            V.tick()
            calls.clear()
            st_site_pf, msg_site_pf = quiet(RB.preflight, S1, holder="s1", summary="site totp", site_branch="wt/site-totp-edge")
            site_pf_keys = [c[0] for c in calls]
            e_site = quiet(RB.join, S1, holder="s1", summary="site totp", site_branch="wt/site-totp-edge")
            calls.clear()
            V.tick()
            st_site_ld, _ = quiet(RB.lead, D, holder="driver")
            site_shipped = next(e for e in RB.read_line(S1) if e["id"] == e_site["id"])
            calls.clear()
            st_site_ps, _ = quiet(RB.post_sweep, D, if_idle=True)
            site_ps_keys = [c[0] for c in calls]
            check(
                st_site_pf == "PASSED" and "(scoped)" in msg_site_pf and "main:boot" in site_pf_keys
                and st_site_ld == "SHIPPED"
                and (site_shipped.get("postDeploySweep") or {}).get("state") == "pending"
                and st_site_ps == "OK" and site_ps_keys == ["sync"],
                "4l isabi-only scoped release runs main:boot, marks postDeploySweep pending, and sweeps cleanly",
            )

            # 4m. wait() retains pending/running/orphaned sweeps, failure surfaces WARN in status, wait() clears after ok
            V.feature(S1.parent / "isabi-app", "wt/sweep-life", {"js/totp_auth.js": "// totp v6\n"})
            V.tick()
            quiet(RB.preflight, S1, holder="s1", summary="sweep life", app_branch="wt/sweep-life", gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            e_sw = quiet(RB.join, S1, holder="s1", summary="sweep life", app_branch="wt/sweep-life", gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            V.tick()
            quiet(RB.lead, D, holder="driver")
            # Simulate speedCheck settled while postDeploySweep is still pending -> wait() must retain entry
            RB._set_fields(S1, e_sw["id"], {"speedCheck": {"state": "ok", "at": RL._iso(RL._now())}})
            st_w1, _ = quiet(RB.wait, S1, e_sw["id"], wait_s=0)
            still_there_pending = any(e["id"] == e_sw["id"] for e in RB.read_line(S1))
            # Simulated orphaned running sweep with dead PID -> retained by wait() AND recovered by post_sweep --dry
            RB._set_fields(S1, e_sw["id"], {"postDeploySweep": {"state": "running", "at": RL._iso(RL._now()), "sha": "deadbeef"}})
            st_w2, _ = quiet(RB.wait, S1, e_sw["id"], wait_s=0)
            still_there_running = any(e["id"] == e_sw["id"] for e in RB.read_line(S1))
            st_dry_orphan, msg_dry_orphan = quiet(RB.post_sweep, D, dry=True)

            # Fail post_sweep once and verify status WARN output + state=="failed"
            def fail_sync_once(unit: dict, log: pathlib.Path, env: dict, cwd: pathlib.Path) -> int:
                if unit["key"] == "sync":
                    log.write_text("boom\n", encoding="utf-8")
                    return 1
                return fake_exec(unit, log, env, cwd)

            RB._lead_exec = fail_sync_once
            st_psf, _ = quiet(RB.post_sweep, D, if_idle=True)
            RB._lead_exec = fake_exec
            st_buf = io.StringIO()
            with contextlib.redirect_stdout(st_buf):
                RB._print_status(RB.status(D))
            sw_failed_entry = next(e for e in RB.read_line(S1) if e["id"] == e_sw["id"])

            # Reset to pending -> post_sweep passes -> wait() still leaves the settled entry: THEO's Live for its
            # session reads it until _prune clears it a day after the ship (2026-12-09).
            RB._set_fields(S1, e_sw["id"], {"postDeploySweep": {"state": "pending"}})
            st_ps_ok, _ = quiet(RB.post_sweep, D, if_idle=True)
            st_w3, _ = quiet(RB.wait, S1, e_sw["id"], wait_s=0)
            kept_after_ok = any(
                e["id"] == e_sw["id"] and e.get("state") == "shipped"
                and (e.get("postDeploySweep") or {}).get("state") == "ok"
                for e in RB.read_line(S1)
            )
            check(
                st_w1 == "SHIPPED" and still_there_pending
                and st_w2 == "SHIPPED" and still_there_running
                and st_dry_orphan == "DRY" and e_sw["id"] in msg_dry_orphan
                and st_psf == "FAILED"
                and (sw_failed_entry.get("postDeploySweep") or {}).get("state") == "failed"
                and (sw_failed_entry.get("postDeploySweep") or {}).get("failedGate") == "sync"
                and "WARN: post-deploy full sweep failed" in st_buf.getvalue()
                and st_ps_ok == "OK" and st_w3 == "SHIPPED" and kept_after_ok,
                "4m wait() retains pending/running sweeps, post_sweep failure surfaces WARN, orphaned running recovers, "
                "an ok sweep's entry stays after wait() until _prune",
            )

            # 4n. Real-git fail-closed cases: git rm, git mv (rename), and missing ref
            app_repo = S1.parent / "isabi-app"
            git(app_repo, "fetch", "-q", "origin")
            git(app_repo, "checkout", "-q", "-B", "wt/git-rm", "origin/main")
            git(app_repo, "rm", "-q", "js/totp_auth.js")
            git(app_repo, "commit", "-q", "-m", "rm totp")
            r_rm = RS.classify_release_scope(S1, app_repo, base_site="origin/main", head_site="origin/main", base_app="origin/main", head_app="HEAD")
            git(app_repo, "checkout", "-q", "-B", "wt/git-mv", "origin/main")
            git(app_repo, "mv", "js/totp_auth.js", "js/totp_auth2.js")
            git(app_repo, "commit", "-q", "-m", "mv totp")
            r_mv = RS.classify_release_scope(S1, app_repo, base_site="origin/main", head_site="origin/main", base_app="origin/main", head_app="HEAD")
            r_bad_ref = RS.classify_release_scope(S1, app_repo, base_site="origin/main", head_site="origin/main", base_app="refs/heads/does-not-exist", head_app="HEAD")
            check(
                r_rm["tier"] == "full" and r_mv["tier"] == "full" and r_bad_ref["tier"] == "full",
                "4n real-git classify_release_scope fails closed on git rm, git mv, and missing ref",
            )

            # 5. Phase 2: AST symbol/route subsetting + host-idle post-sweep supervision flags
            real_isabi_wt = BUILD.parent
            real_app_wt = real_isabi_wt.parent / "isabi-app"
            real_app_js = (real_app_wt / "js" / "app.js").read_bytes()
            real_d1_js = (real_isabi_wt / "functions" / "_lib" / "d1_store.js").read_bytes()
            real_route_js = (real_isabi_wt / "functions" / "app" / "api" / "[[route]].js").read_bytes()

            # 5a. js/app.js real-file AST parse + Trading / Hospitality / Staff IDs symbol subsetting
            app_trd_mod = real_app_js.replace(
                b"function normTrdVoucherKey(raw) {",
                b"function normTrdVoucherKey(raw) { const __p2 = 1;",
                1,
            )
            app_hsp_mod = real_app_js.replace(
                b"function hspFloorCoTag(company) {",
                b"function hspFloorCoTag(company) { const __p2 = 1;",
                1,
            )
            app_sid_mod = real_app_js.replace(
                b"function _idDocKindBadgeText(kind) {",
                b"function _idDocKindBadgeText(kind) { const __p2 = 1;",
                1,
            )
            assert app_trd_mod != real_app_js and app_hsp_mod != real_app_js and app_sid_mod != real_app_js
            p2_trd = RS.classify_diff_blobs(app_changes=[("M", "js/app.js", real_app_js, app_trd_mod)], site_changes=[], known_release_gates=real_known)
            p2_hsp = RS.classify_diff_blobs(app_changes=[("M", "js/app.js", real_app_js, app_hsp_mod)], site_changes=[], known_release_gates=real_known)
            p2_sid = RS.classify_diff_blobs(app_changes=[("M", "js/app.js", real_app_js, app_sid_mod)], site_changes=[], known_release_gates=real_known)
            check(
                p2_trd["tier"] == "scoped"
                and "app:normTrdVoucherKey" in p2_trd.get("scopedSymbols", [])
                and ("isabi-app", "build/verify_trading_phase2.mjs", "node") in p2_trd["gates"]
                and p2_hsp["tier"] == "scoped"
                and "app:hspFloorCoTag" in p2_hsp.get("scopedSymbols", [])
                and ("isabi-app", "build/verify_hsp_pos_phase1.mjs", "node") in p2_hsp["gates"]
                and p2_sid["tier"] == "scoped"
                and "app:_idDocKindBadgeText" in p2_sid.get("scopedSymbols", [])
                and ("isabi-app", "build/verify_staff_ids_vault.mjs", "node") in p2_sid["gates"],
                "5a js/app.js real-file AST subsetting maps Trading, Hospitality, and Staff IDs symbols",
            )

            # 5a2. js/app.js adversarial fail-closed cases
            adv_app_cases = [
                real_app_js.replace(b"function getKPI(coOverride) {", b"function getKPI(coOverride) { const __p2Core = 1;", 1),
                real_app_js.replace(b"'use strict';", b"'use strict'; var __p2Init = 1;", 1),
                real_app_js.replace(
                    b"  function hspFloorCoTag(company) {\n    const key = String(company || 'La Una').trim().toLowerCase();\n    return HSP_FLOOR_CO_TAGS[key] || (key.replace(/[^a-z0-9]/g, '').slice(0, 5) || 'launa');\n  }\n",
                    b"",
                    1,
                ),
                real_app_js.replace(b"function normTrdVoucherKey(raw) {", b"function normTrdVoucherKey(raw) { const x = eval('1');", 1),
                real_app_js.replace(b"function normTrdVoucherKey(raw) {", b"function normTrdVoucherKey(raw) { const x = window.eval('1');", 1),
                real_app_js.replace(b"function normTrdVoucherKey(raw) {", b"function normTrdVoucherKey(raw) { setTimeout('x()', 1);", 1),
                real_app_js.replace(b"function normTrdVoucherKey(raw) {", b"function normTrdVoucherKey(raw) { window.HACK_GLOBAL = 1;", 1),
                real_app_js.replace(b"function normTrdVoucherKey(raw) {", b"function normTrdVoucherKey(raw) { const s = `}${eval('1')}`;", 1),
                real_app_js.replace(b"function normTrdVoucherKey(raw) {", b"function normTrdVoucherKey(raw) { const x = \\u0065val('1');", 1),
                real_app_js + b"\nfunction broken(",
            ]
            assert all(blob != real_app_js for blob in adv_app_cases)
            adv_app_ok = all(
                RS.classify_diff_blobs(app_changes=[("M", "js/app.js", real_app_js, blob)], site_changes=[], known_release_gates=real_known)["tier"] == "full"
                for blob in adv_app_cases
            )
            check(
                adv_app_ok,
                "5a2 js/app.js AST classifier fails closed on core symbols, init, delete, eval, window.eval, string timers, globals, template spoof, syntax errors",
            )

            # 5b. functions/_lib/d1_store.js AST symbol subsetting & fail-closed
            d1_geo_mod = real_d1_js.replace(
                b"export async function handleGeoGateSuggestions(request, env, session, body, url) {",
                b"export async function handleGeoGateSuggestions(request, env, session, body, url) { const __p2 = 1;",
                1,
            )
            d1_kiosk_mod = real_d1_js.replace(
                b"export async function handleKioskOpticalDiag(request, env, session, body, bodyMeta = null) {",
                b"export async function handleKioskOpticalDiag(request, env, session, body, bodyMeta = null) { const __p2 = 1;",
                1,
            )
            assert d1_geo_mod != real_d1_js and d1_kiosk_mod != real_d1_js
            p2_d1_geo = RS.classify_diff_blobs(app_changes=[], site_changes=[("M", "functions/_lib/d1_store.js", real_d1_js, d1_geo_mod)], known_release_gates=real_known)
            p2_d1_ksk = RS.classify_diff_blobs(app_changes=[], site_changes=[("M", "functions/_lib/d1_store.js", real_d1_js, d1_kiosk_mod)], known_release_gates=real_known)
            adv_d1_cases = [
                real_d1_js.replace(b"export async function handleSync(request, env, session, body, _ctx) {", b"export async function handleSync(request, env, session, body, _ctx) { const __p2 = 1;", 1),
                real_d1_js.replace(b"export const ALLOWED_TABLES = new Set([", b"export const ALLOWED_TABLES = new Set(['__p2',", 1),
                real_d1_js.replace(b"export async function handleGeoGateSuggestions(", b"async function handleGeoGateSuggestions(", 1),
                real_d1_js.replace(b"export const DEVICE_UNSENT_HELD_MAX = 40;", b"export const DEVICE_UNSENT_HELD_MAX = 41\nALLOWED_TABLES.add('users')", 1),
                real_d1_js.replace(b"export async function handleGeoGateSuggestions(request, env, session, body, url) {", b"export async function handleGeoGateSuggestions(request, env, session, body, url) { const x = \\u0065val('1');", 1),
                b"import { foo } from './unknown_new_mod.js';\n" + real_d1_js,
            ]
            assert all(blob != real_d1_js for blob in adv_d1_cases)
            adv_d1_ok = all(
                RS.classify_diff_blobs(app_changes=[], site_changes=[("M", "functions/_lib/d1_store.js", real_d1_js, blob)], known_release_gates=real_known)["tier"] == "full"
                for blob in adv_d1_cases
            )
            check(
                p2_d1_geo["tier"] == "scoped"
                and "d1_store:handleGeoGateSuggestions" in p2_d1_geo.get("scopedSymbols", [])
                and ("isabi", "build/verify_geo_audit_gate_dwell_edge.mjs", "node") in p2_d1_geo["gates"]
                and p2_d1_ksk["tier"] == "scoped"
                and "d1_store:handleKioskOpticalDiag" in p2_d1_ksk.get("scopedSymbols", [])
                and ("isabi", "build/verify_kiosk_optical_diag_edge.mjs", "node") in p2_d1_ksk["gates"]
                and adv_d1_ok,
                "5b d1_store.js real-file AST subsetting scopes geo/kiosk handlers and fails closed on core/export/import changes",
            )

            # 5c. functions/app/api/[[route]].js AST route subsetting + parenthesized conditions + pre-auth guard
            rt_seals_mod = real_route_js.replace(
                b"if (subPath === '/statutory_seals') {\n    return handleStatutorySeals(request, env, session, url, body);\n  }",
                b"if (subPath === '/statutory_seals') {\n    const __p2 = 1;\n    return handleStatutorySeals(request, env, session, url, body);\n  }",
                1,
            )
            rt_seals_with_demo = rt_seals_mod.replace(
                b"  '/statutory_seals'\n]);",
                b"  '/statutory_seals',\n  '/saved-views'\n]);",
                1,
            ).replace(
                b"if (subPath === '/statutory_seals') return jsonResponse({ ok: true, demo: true, seals: [] });\n",
                b"if (subPath === '/statutory_seals') return jsonResponse({ ok: true, demo: true, seals: [] });\n"
                b"      if (subPath === '/saved-views') return jsonResponse({ ok: true, demo: true, views: [] });\n",
                1,
            )
            rt_ob_mod = real_route_js.replace(
                b"return handleOwnerBillingApi(request, env, session, subPath, url, rawBodyText);",
                b"const __p2 = 1;\n    return handleOwnerBillingApi(request, env, session, subPath, url, rawBodyText);",
                1,
            )
            rt_ob_auth_bad = real_route_js.replace(
                b"if (parts[0] === 'owner_billing') {\n    if (!session) {",
                b"if (parts[0] === 'owner_billing') {\n    if (!session && request.method !== 'GET') {",
                1,
            )
            rt_paren_ok = real_route_js.replace(
                b"if (subPath === '/geo/audit' && request.method === 'GET') {",
                b"if ((subPath === '/geo/audit' || subPath === '/geo/gate-suggestions') && request.method === 'POST') { return handleGeoAuditGet(request, env, session, url); }\n  if (subPath === '/geo/audit' && request.method === 'GET') {",
                1,
            )
            rt_paren_bad = real_route_js.replace(
                b"if (subPath === '/statutory_seals') {",
                b"if ((subPath === '/statutory_seals' || subPath === '/unmapped_new_route') && request.method === 'POST') {",
                1,
            )
            rt_preauth_bad = real_route_js.replace(
                b"\n  if (!session) {\n",
                b"\n  if (subPath === '/statutory_seals') { return handleStatutorySeals(request, env, session, url, body); }\n  if (!session) {\n",
                1,
            )
            rt_auth_tamper = real_route_js.replace(
                b"\n  if (!session) {\n",
                b"\n  if (!session && request.method !== 'GET') {\n",
                1,
            )
            rt_core_sync = real_route_js.replace(
                b"  if (subPath === '/sync') {",
                b"  if (subPath === '/sync') { const __p2 = 1;",
                1,
            )
            rt_else = real_route_js.replace(
                b"if (subPath === '/statutory_seals') {\n    return handleStatutorySeals(request, env, session, url, body);\n  }",
                b"if (subPath === '/statutory_seals') {\n    return handleStatutorySeals(request, env, session, url, body);\n  } else { return handleSync(request, env, session, body, context); }",
                1,
            )
            rt_cw_comma = real_route_js.replace(
                b"const isClientWorkbookRoute = parts[0] === 'client' && String(parts[2] || '').toLowerCase() === 'workbook';",
                b"const isClientWorkbookRoute = parts[0] === 'client' && String(parts[2] || '').toLowerCase() === 'workbook', __evil = eval('1');",
                1,
            )
            rt_set_add = real_route_js.replace(
                b"  '/statutory_seals'\n]);",
                b"  '/statutory_seals',\n  '/saved-views'\n]).add('/sync');",
                1,
            )
            rt_ob_pre_bypass = real_route_js.replace(
                b"if (parts[0] === 'owner_billing') {\n    if (!session) {",
                b"if (parts[0] === 'owner_billing') {\n    if (url.searchParams.get('bypass')) return jsonResponse({});\n    if (!session) {",
                1,
            )
            assert all(x != real_route_js for x in (rt_seals_with_demo, rt_ob_mod, rt_paren_ok, rt_paren_bad, rt_preauth_bad, rt_auth_tamper, rt_core_sync, rt_else, rt_cw_comma, rt_set_add, rt_ob_pre_bypass))
            p2_rt_seals = RS.classify_diff_blobs(app_changes=[], site_changes=[("M", "functions/app/api/[[route]].js", real_route_js, rt_seals_with_demo)], known_release_gates=real_known)
            p2_rt_ob = RS.classify_diff_blobs(app_changes=[], site_changes=[("M", "functions/app/api/[[route]].js", real_route_js, rt_ob_mod)], known_release_gates=real_known)
            p2_rt_paren = RS.classify_diff_blobs(app_changes=[], site_changes=[("M", "functions/app/api/[[route]].js", real_route_js, rt_paren_ok)], known_release_gates=real_known)
            check(
                p2_rt_seals["tier"] == "scoped"
                and ("isabi", "build/verify_statutory_seals_edge.mjs", "node") in p2_rt_seals["gates"]
                and ("isabi-app", "build/verify_demo_gate.mjs", "node") in p2_rt_seals["gates"]
                and p2_rt_ob["tier"] == "scoped"
                and ("isabi", "build/verify_owner_billing_edge.mjs", "node") in p2_rt_ob["gates"]
                and p2_rt_paren["tier"] == "scoped"
                and RS.classify_diff_blobs(app_changes=[], site_changes=[("M", "functions/app/api/[[route]].js", real_route_js, rt_paren_bad)], known_release_gates=real_known)["tier"] == "full"
                and RS.classify_diff_blobs(app_changes=[], site_changes=[("M", "functions/app/api/[[route]].js", real_route_js, rt_preauth_bad)], known_release_gates=real_known)["tier"] == "full"
                and RS.classify_diff_blobs(app_changes=[], site_changes=[("M", "functions/app/api/[[route]].js", real_route_js, rt_ob_auth_bad)], known_release_gates=real_known)["tier"] == "full"
                and RS.classify_diff_blobs(app_changes=[], site_changes=[("M", "functions/app/api/[[route]].js", real_route_js, rt_auth_tamper)], known_release_gates=real_known)["tier"] == "full"
                and RS.classify_diff_blobs(app_changes=[], site_changes=[("M", "functions/app/api/[[route]].js", real_route_js, rt_core_sync)], known_release_gates=real_known)["tier"] == "full"
                and RS.classify_diff_blobs(app_changes=[], site_changes=[("M", "functions/app/api/[[route]].js", real_route_js, rt_else)], known_release_gates=real_known)["tier"] == "full"
                and RS.classify_diff_blobs(app_changes=[], site_changes=[("M", "functions/app/api/[[route]].js", real_route_js, rt_cw_comma)], known_release_gates=real_known)["tier"] == "full"
                and RS.classify_diff_blobs(app_changes=[], site_changes=[("M", "functions/app/api/[[route]].js", real_route_js, rt_set_add)], known_release_gates=real_known)["tier"] == "full"
                and RS.classify_diff_blobs(app_changes=[], site_changes=[("M", "functions/app/api/[[route]].js", real_route_js, rt_ob_pre_bypass)], known_release_gates=real_known)["tier"] == "full",
                "5c [[route]].js real-file AST subsetting handles routes, demo GET additions, parenthesized conditions, else/comma/set/pre-guard/auth tamper",
            )

            # 5d. Newly mapped functions/_lib/*.js isolated modules classify scoped with existing gates
            new_lib_ok = True
            for lib_name in ("statutory_seals.js", "kiosk_verify.js", "google_maps.js", "map_link.js", "telematics.js", "web_push.js", "approval_push.js", "gemini.js"):
                r_lib = RS.classify_diff_blobs(app_changes=[], site_changes=[("M", f"functions/_lib/{lib_name}", b"// a\n", b"// b\n")], known_release_gates=real_known)
                if r_lib["tier"] != "scoped" or not r_lib["gates"]:
                    new_lib_ok = False
            check(new_lib_ok, "5d newly mapped isolated functions/_lib/*.js handlers classify scoped with real gates")

            # 5e. post_sweep --stop-file, --result JSON (including failedGate), multi-host running safety, opt-in spawn
            V.feature(S1.parent / "isabi-app", "wt/p2-sweep", {"js/totp_auth.js": "// totp p2\n"})
            V.tick()
            quiet(RB.preflight, S1, holder="s1", summary="p2 sweep", app_branch="wt/p2-sweep", gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            e_p2 = quiet(RB.join, S1, holder="s1", summary="p2 sweep", app_branch="wt/p2-sweep", gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            V.tick()
            # Default _maybe_spawn_post_sweep stays False unless ISABI_POST_SWEEP=spawn
            spawned_default = RB._maybe_spawn_post_sweep(S1)
            quiet(RB.lead, D, holder="driver")
            stop_f = tmp / "p2.stop"
            res_f = tmp / "p2.result.json"
            stop_f.write_text("1", encoding="utf-8")
            st_stop, _ = quiet(RB.post_sweep, D, if_idle=True, stop_file=stop_f, result_file=res_f)
            res_busy_doc = json.loads(res_f.read_text(encoding="utf-8"))
            stop_f.unlink(missing_ok=True)
            # Fresh running mark from another Equal Host must not be stolen
            RB._set_fields(S1, e_p2["id"], {"postDeploySweep": {"state": "running", "by": "other-pc", "at": RL._iso(RL._now()), "sha": "deadbeef"}})
            st_other, _ = quiet(RB.post_sweep, D, if_idle=True, dry=True)
            # Stale (>90m) running mark from another Equal Host IS recovered; failing gate writes failedGate into --result
            stale_iso = RL._iso(RL._now() - __import__("datetime").timedelta(seconds=RB.POST_SWEEP_STALE_S + 120))
            RB._set_fields(S1, e_p2["id"], {"postDeploySweep": {"state": "running", "by": "other-pc", "at": stale_iso, "sha": "deadbeef"}})
            def fail_p2_sync(unit: dict, log: pathlib.Path, env: dict, cwd: pathlib.Path) -> int:
                if unit["key"] == "sync":
                    log.write_text("p2 fail\n", encoding="utf-8")
                    return 1
                return fake_exec(unit, log, env, cwd)
            RB._lead_exec = fail_p2_sync
            st_p2_fail, _ = quiet(RB.post_sweep, D, if_idle=True, stop_file=stop_f, result_file=res_f)
            RB._lead_exec = fake_exec
            res_fail_doc = json.loads(res_f.read_text(encoding="utf-8"))
            # Reset and settle OK
            RB._set_fields(S1, e_p2["id"], {"postDeploySweep": {"state": "pending"}})
            st_p2_ok, _ = quiet(RB.post_sweep, D, if_idle=True, stop_file=stop_f, result_file=res_f)
            res_ok_doc = json.loads(res_f.read_text(encoding="utf-8"))
            check(
                not spawned_default
                and st_stop == "BUSY" and res_busy_doc.get("state") == "BUSY"
                and st_other == "NOTHING"
                and st_p2_fail == "FAILED" and res_fail_doc.get("state") == "FAILED" and res_fail_doc.get("failedGate") == "sync"
                and st_p2_ok == "OK" and res_ok_doc.get("state") == "OK" and res_ok_doc.get("entries") >= 1,
                "5e post_sweep --stop-file, --result (failedGate/OK), multi-host running guard, and opt-in spawn behave cleanly",
            )

            # ------------------------------------------------------------------ 6. Scoped-First Batch Micro-Lanes
            S3 = V.session(tmp, "S3")
            S4 = V.session(tmp, "S4")
            S5 = V.session(tmp, "S5")
            for repo_p in (D, D.parent / "isabi-app"):
                git(repo_p, "pull", "-q", "--ff-only", "origin", "main")
            cur_v6 = RB.shell_ver_of((D.parent / "isabi-app" / "sw.js").read_bytes()) or "19.6.109"
            put(D / "functions" / "_lib" / "d1_store.js", f"export const MIN_SYNC_SHELL_VER = '{cur_v6}';\n")
            put(D.parent / "isabi-app" / "server.py", f"MIN_SYNC_SHELL_VER = '{cur_v6}'\n")
            for repo_p in (D, D.parent / "isabi-app"):
                git(repo_p, "add", "-A")
                git(repo_p, "commit", "-q", "-m", "chore: refresh MIN_SYNC_SHELL_VER window for section 6")
                git(repo_p, "push", "-q", "origin", "HEAD:main")

            def _clear_waiting() -> None:
                try:
                    quiet(RB.abort, D)
                except Exception:
                    pass
                sess_map = {"s1": S1, "s2": S2, "s3": S3, "s4": S4, "s5": S5, "driver": D}
                for e in list(RB.read_line(S1)):
                    if e.get("state") in ("waiting", "left_out"):
                        quiet(RB.leave, sess_map.get(str(e.get("holder") or ""), S1), e["id"], force=True)

            def _ml_spawn(cwd_p: pathlib.Path, *, holder: str, max_changes: int | None, retries: int) -> dict:
                drv_sf = (os.environ.get(RB._DRIVE_SCOPED_FIRST_ENV) or "").strip().lower()
                sf_flag = True if drv_sf == "1" else (False if drv_sf in ("0", "off", "false", "no") else None)
                state, msg = quiet(RB.lead, cwd_p, holder=holder, max_changes=max_changes, retries=retries, scoped_first=sf_flag)
                return {"state": state, "message": msg}

            def _pf_join(sess: pathlib.Path, holder: str, summary: str, branch: str, files: dict[str, str],
                         *, gates: list[str] | None = None, solo: bool = False, waive_ticket: str = "",
                         suffix: str = "") -> dict:
                V.feature(sess.parent / "isabi-app", branch, files)
                V.tick()
                if not waive_ticket:
                    quiet(RB.preflight, sess, holder=holder, summary=summary, app_branch=branch, gates=gates or [])
                if waive_ticket:
                    e = quiet(RB.join, sess, holder=holder, summary=summary, app_branch=branch, no_ticket=waive_ticket, solo=solo)
                elif gates:
                    e = quiet(RB.join, sess, holder=holder, summary=summary, app_branch=branch, gates=gates, solo=solo)
                else:
                    e = quiet(RB.join, sess, holder=holder, summary=summary, app_branch=branch, solo=solo)
                V.tick()
                return e

            RB._spawn_lead = _ml_spawn

            # 6a. Overtake + scopedBypassCount + batches.log + _print_status + drive default
            _clear_waiting()
            e6a_full = _pf_join(S1, "s1", "ml 6a full", "wt/ml-6a-full", {"js/app.js": V.APP_JS + "// ml6a full\n"})
            e6a_sc = _pf_join(S2, "s2", "ml 6a totp", "wt/ml-6a-sc", {"js/totp_auth.js": "// ml6a totp\n"},
                              gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            calls.clear()
            st_6a, _ = quiet(RB.drive, D, holder="driver", batches=1, wait_s=0, poll_s=1)
            line_6a = RB.read_line(S1)
            sc_6a_done = next(e for e in line_6a if e["id"] == e6a_sc["id"])
            full_6a_wait = next(e for e in line_6a if e["id"] == e6a_full["id"])
            rec_6a = [json.loads(ln) for ln in (tmp / "batches.log").read_text(encoding="utf-8").splitlines() if ln.strip()][-1]
            status_buf = io.StringIO()
            with contextlib.redirect_stdout(status_buf):
                RB._print_status(RB.status(S1))
            status_txt_6a = status_buf.getvalue()
            check(
                st_6a == "DONE"
                and sc_6a_done.get("state") == "shipped"
                and sc_6a_done.get("releaseScope") == "scoped"
                and sc_6a_done.get("microLane") is True
                and full_6a_wait.get("state") == "waiting"
                and full_6a_wait.get("scopedBypassCount") == 1
                and bool(full_6a_wait.get("lastBypassLockId"))
                and rec_6a.get("microLane") is True
                and rec_6a.get("bypassedFull") == 1
                and "[scoped fast-track, micro-lane; sweep" in status_txt_6a
                and "[bypassed 1x]" in status_txt_6a,
                "6a drive default flushes independent scoped entry ahead of full item, logs microLane, increments scopedBypassCount",
            )
            quiet(RB.drive, D, holder="driver", batches=1, wait_s=0, poll_s=1)
            quiet(RB.post_sweep, D, if_idle=True)

            # 6b. MICRO_LANE_MAX_BATCH = 3 selective cherry-pick leaves F1 and S4 waiting
            _clear_waiting()
            e6b_f = _pf_join(S1, "s1", "ml 6b full", "wt/ml-6b-full", {"js/app.js": V.APP_JS + "// ml6b full\n"})
            e6b_s1 = _pf_join(S2, "s2", "ml 6b s1", "wt/ml-6b-s1", {"js/totp_auth.js": "// ml6b s1\n"},
                              gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            e6b_s2 = _pf_join(S3, "s3", "ml 6b s2", "wt/ml-6b-s2", {"css/command_palette.css": "/* ml6b css */\n"},
                              gates=["isabi-app: node build/verify_command_palette.mjs"])
            e6b_s3 = _pf_join(S4, "s4", "ml 6b s3", "wt/ml-6b-s3", {"js/command_palette.js": "// ml6b s3\n"},
                              gates=["isabi-app: node build/verify_command_palette.mjs"])
            V.feature(S5, "wt/ml-6b-s4", {"functions/_lib/totp.js": "// ml6b s4\n"})
            V.tick()
            quiet(RB.preflight, S5, holder="s5", summary="ml 6b s4", site_branch="wt/ml-6b-s4")
            e6b_s4 = quiet(RB.join, S5, holder="s5", summary="ml 6b s4", site_branch="wt/ml-6b-s4")
            V.tick()
            b6b = quiet(RB.take, D, holder="driver", scoped_first=True)
            b6b_eids = [e["id"] for e in b6b["entries"]]
            b6b_later_ids = [e["id"] for e in b6b.get("later") or []]
            check(
                b6b.get("microLane") is True
                and b6b.get("cap") == RB.MICRO_LANE_MAX_BATCH == 3
                and b6b_eids == [e6b_s1["id"], e6b_s2["id"], e6b_s3["id"]]
                and b6b.get("bypassedIds") == [e6b_f["id"]]
                and e6b_s4["id"] in b6b_later_ids
                and e6b_f["id"] in b6b_later_ids,
                "6b MICRO_LANE_MAX_BATCH=3 cherry-picks first 3 independent scoped entries and keeps F1 + S4 waiting",
            )
            quiet(RB.abort, D)
            _clear_waiting()

            # 6c. Stamp ignore + file overlap + coupled i18n + --solo ahead overlap
            e6c_f_st = _pf_join(S1, "s1", "ml 6c f stamp", "wt/ml-6c-fst",
                                {"js/app.js": V.APP_JS + "// ml6c fst\n", "sw.js": V.SW.replace("19.6.100", "19.6.101")})
            e6c_s_st = _pf_join(S2, "s2", "ml 6c s stamp", "wt/ml-6c-sst",
                                {"js/totp_auth.js": "// ml6c sst\n", "sw.js": V.SW.replace("19.6.100", "19.6.102")},
                                gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            b6c_st = quiet(RB.take, D, holder="driver", scoped_first=True)
            quiet(RB.abort, D)
            _clear_waiting()

            # Overlapping js/totp_auth.js between ahead full entry and scoped entry -> must NOT overtake
            _pf_join(S1, "s1", "ml 6c f ov", "wt/ml-6c-fov",
                     {"js/app.js": V.APP_JS + "// ml6c fov\n", "js/totp_auth.js": "// ov full\n"})
            _pf_join(S2, "s2", "ml 6c s ov", "wt/ml-6c-sov",
                     {"js/totp_auth.js": "// ov sc\n"}, gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            b6c_ov = quiet(RB.take, D, holder="driver", scoped_first=True)
            quiet(RB.abort, D)
            _clear_waiting()

            # Coupled i18n files detected across two entries
            e6c_i1 = _pf_join(S1, "s1", "ml 6c i1", "wt/ml-6c-i1", {"build/i18n_dict.json": "{\"x\": 1}\n"})
            e6c_i2 = _pf_join(S2, "s2", "ml 6c i2", "wt/ml-6c-i2", {"js/i18n.js": "// i18n\n"})
            RB._fetch_branches(S1.parent / "isabi-app", ["wt/ml-6c-i1", "wt/ml-6c-i2"])
            mains_6c = RB._main_shas(S1, S1.parent / "isabi-app")
            ok_i1, _c1, files_i1 = RB._entry_effective_diff_and_files(S1, S1.parent / "isabi-app", e6c_i1, mains_6c)
            ok_i2, _c2, files_i2 = RB._entry_effective_diff_and_files(S1, S1.parent / "isabi-app", e6c_i2, mains_6c)
            _clear_waiting()

            # Non-front --solo overlapping js/totp_auth.js blocks S2 behind it from overtaking via micro-lane
            _pf_join(S1, "s1", "ml 6c f0", "wt/ml-6c-f0", {"js/app.js": V.APP_JS + "// ml6c f0\n"})
            _pf_join(S2, "s2", "ml 6c solo", "wt/ml-6c-solo", {"js/totp_auth.js": "// solo totp\n"}, solo=True)
            _pf_join(S3, "s3", "ml 6c sc after solo", "wt/ml-6c-s2", {"js/totp_auth.js": "// sc2 totp\n"},
                     gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            b6c_solo = quiet(RB.take, D, holder="driver", scoped_first=True)
            quiet(RB.abort, D)
            _clear_waiting()
            check(
                b6c_st.get("microLane") is True and [e["id"] for e in b6c_st["entries"]] == [e6c_s_st["id"]]
                and not b6c_ov.get("microLane")
                and ok_i1 and ok_i2 and bool(files_i1 & files_i2)
                and ("app", RB.I18N_DICT_FILE) in files_i2 and ("app", RB.I18N_OUT_FILE) in files_i1
                and not b6c_solo.get("microLane"),
                "6c ignores version-stamp sw.js noise, couples i18n files, and blocks file overlap (including non-front --solo)",
            )

            # 6d. Commit ancestry dependency via V.stacked fails closed
            _pf_join(S1, "s1", "ml 6d anc", "wt/ml-6d-anc", {"js/app.js": V.APP_JS + "// ml6d anc\n"})
            V.stacked(S2.parent / "isabi-app", "wt/ml-6d-dep", "wt/ml-6d-anc", {"js/totp_auth.js": "// ml6d dep\n"})
            V.tick()
            quiet(RB.preflight, S2, holder="s2", summary="ml 6d dep", app_branch="wt/ml-6d-dep",
                  gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            quiet(RB.join, S2, holder="s2", summary="ml 6d dep", app_branch="wt/ml-6d-dep",
                  gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            V.tick()
            b6d = quiet(RB.take, D, holder="driver", scoped_first=True)
            quiet(RB.abort, D)
            _clear_waiting()
            check(
                not b6d.get("microLane") and len(b6d["entries"]) == 2,
                "6d stacked branch sharing unreleased commits refuses overtake and ships FIFO together",
            )

            # 6e. Anti-starvation MICRO_LANE_MAX_BYPASS=2, rebase persistence on join(), and --no-ticket 0-bypass barrier
            e6e_f = _pf_join(S1, "s1", "ml 6e starve", "wt/ml-6e-f", {"js/app.js": V.APP_JS + "// ml6e f\n"})
            _pf_join(S2, "s2", "ml 6e s1", "wt/ml-6e-s1", {"js/totp_auth.js": "// ml6e s1\n"},
                     gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            quiet(RB.drive, D, holder="driver", batches=1, wait_s=0, poll_s=1)
            f_after_1 = next(e for e in RB.read_line(S1) if e["id"] == e6e_f["id"])
            # Proactive re-join of waiting branch (simulating rebase after ship) MUST preserve scopedBypassCount
            e6e_f2 = _pf_join(S1, "s1", "ml 6e starve", "wt/ml-6e-f", {"js/app.js": V.APP_JS + "// ml6e f r2\n"})
            _pf_join(S3, "s3", "ml 6e s2", "wt/ml-6e-s2", {"css/command_palette.css": "/* ml6e css */\n"},
                     gates=["isabi-app: node build/verify_command_palette.mjs"])
            quiet(RB.drive, D, holder="driver", batches=1, wait_s=0, poll_s=1)
            f_after_2 = next(e for e in RB.read_line(S1) if e["id"] == e6e_f2["id"])
            # Now F is at scopedBypassCount == 2 == MICRO_LANE_MAX_BYPASS: S3 behind F MUST NOT overtake
            _pf_join(S4, "s4", "ml 6e s3", "wt/ml-6e-s3", {"js/command_palette.js": "// ml6e s3\n"},
                     gates=["isabi-app: node build/verify_command_palette.mjs"])
            quiet(RB.drive, D, holder="driver", batches=1, wait_s=0, poll_s=1)
            f_after_3 = next(e for e in RB.read_line(S1) if e["id"] == e6e_f2["id"])
            _clear_waiting()

            # --no-ticket waived entry ahead enforces 0-bypass barrier
            e6e_wv = _pf_join(S1, "s1", "ml 6e waived", "wt/ml-6e-wv", {"js/app.js": V.APP_JS + "// ml6e wv\n"},
                              waive_ticket="emergency no-ticket waiver")
            _pf_join(S2, "s2", "ml 6e behind wv", "wt/ml-6e-bwv", {"js/totp_auth.js": "// ml6e bwv\n"},
                     gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            b6e_wv = quiet(RB.take, D, holder="driver", scoped_first=True)
            quiet(RB.abort, D)
            _clear_waiting()
            check(
                f_after_1.get("scopedBypassCount") == 1
                and e6e_f2.get("scopedBypassCount") == 1
                and f_after_2.get("scopedBypassCount") == 2
                and f_after_3.get("state") == "shipped"
                and not f_after_3.get("microLane")
                and not b6e_wv.get("microLane") and b6e_wv["entries"][0]["id"] == e6e_wv["id"],
                "6e anti-starvation (MAX_BYPASS=2), join rebase carry-over, and --no-ticket 0-bypass barrier hold strictly",
            )

            # 6f. Front scoped isolated from trailing full + drop() never refills full into micro-lane
            e6f_s1 = _pf_join(S1, "s1", "ml 6f s1", "wt/ml-6f-s1", {"js/totp_auth.js": "// ml6f s1\n"},
                              gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            e6f_s2 = _pf_join(S2, "s2", "ml 6f s2", "wt/ml-6f-s2", {"css/command_palette.css": "/* ml6f css */\n"},
                              gates=["isabi-app: node build/verify_command_palette.mjs"])
            e6f_f = _pf_join(S3, "s3", "ml 6f full", "wt/ml-6f-f", {"js/app.js": V.APP_JS + "// ml6f f\n"})
            b6f = quiet(RB.take, D, holder="driver", scoped_first=True)
            b6f_dropped = quiet(RB.drop, D, entry_id=e6f_s2["id"], reason="split bad scoped entry")
            quiet(RB.abort, D)
            _clear_waiting()

            # Dropping trailing S3 in [F0, S1, F2, S3] narrows bypassedIds from [F0, F2] to [F0]
            e6f_b0 = _pf_join(S1, "s1", "ml 6f f0", "wt/ml-6f-f0", {"js/app.js": V.APP_JS + "// ml6f f0\n"})
            e6f_b1 = _pf_join(S2, "s2", "ml 6f b1", "wt/ml-6f-b1", {"js/totp_auth.js": "// ml6f b1\n"},
                              gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            e6f_b2 = _pf_join(S3, "s3", "ml 6f f2", "wt/ml-6f-f2", {"js/app.js": V.APP_JS + "// ml6f f2\n"})
            e6f_b3 = _pf_join(S4, "s4", "ml 6f b3", "wt/ml-6f-b3", {"css/command_palette.css": "/* ml6f b3 */\n"},
                              gates=["isabi-app: node build/verify_command_palette.mjs"])
            b6f_nb = quiet(RB.take, D, holder="driver", scoped_first=True)
            b6f_nb_drop = quiet(RB.drop, D, entry_id=e6f_b3["id"], reason="drop trailing micro-lane")
            quiet(RB.abort, D)
            _clear_waiting()
            check(
                b6f.get("microLane") is True
                and [e["id"] for e in b6f["entries"]] == [e6f_s1["id"], e6f_s2["id"]]
                and b6f.get("bypassedIds") == []
                and any("isolated 2 front scoped" in n for n in b6f.get("notes") or [])
                and b6f_dropped.get("microLane") is True
                and [e["id"] for e in b6f_dropped["entries"]] == [e6f_s1["id"]]
                and all(e["id"] != e6f_f["id"] for e in b6f_dropped["entries"])
                and b6f_nb.get("bypassedIds") == [e6f_b0["id"], e6f_b2["id"]]
                and b6f_nb_drop.get("bypassedIds") == [e6f_b0["id"]],
                "6f isolates front scoped entries from trailing full and drop() never refills full or leaks trailing bypassedIds",
            )

            # 6g. Kill switches, bad env validation, and drive --no-scoped-first / default parity
            e6g_f = _pf_join(S1, "s1", "ml 6g full", "wt/ml-6g-f", {"js/app.js": V.APP_JS + "// ml6g f\n"})
            _pf_join(S2, "s2", "ml 6g sc", "wt/ml-6g-s", {"js/totp_auth.js": "// ml6g s\n"},
                     gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            b6g_def = quiet(RB.take, D, holder="driver")
            quiet(RB.abort, D)
            b6g_no = quiet(RB.take, D, holder="driver", scoped_first=False)
            quiet(RB.abort, D)
            os.environ[RB.SCOPED_FIRST_ENV] = "off"
            b6g_env_off = quiet(RB.take, D, holder="driver", scoped_first=True)
            quiet(RB.abort, D)
            os.environ.pop(RB.SCOPED_FIRST_ENV, None)
            os.environ[RB.MICRO_LANE_MAX_BYPASS_ENV] = "-1"
            bad_byp_err = False
            try:
                quiet(RB.take, D, holder="driver", scoped_first=True)
            except RB.BatchError:
                bad_byp_err = True
            os.environ.pop(RB.MICRO_LANE_MAX_BYPASS_ENV, None)
            quiet(RB.drive, D, holder="driver", batches=1, wait_s=0, poll_s=1, scoped_first=False)
            f6g_done = next(e for e in RB.read_line(S1) if e["id"] == e6g_f["id"])
            _clear_waiting()
            quiet(RB.post_sweep, D, if_idle=True)
            check(
                not b6g_def.get("microLane") and b6g_def["entries"][0]["id"] == e6g_f["id"]
                and not b6g_no.get("microLane")
                and not b6g_env_off.get("microLane")
                and bad_byp_err
                and f6g_done.get("state") == "shipped" and not f6g_done.get("microLane"),
                "6g kill switches (take default, --no-scoped-first, ISABI_SCOPED_FIRST=off, negative MAX_BYPASS, drive --no-scoped-first) hold",
            )

            # 6h. H1 fail-closed: trailing commit overlap, reordered _held + --no-ticket waiver, _held max_bypass, and _held stacked commit
            # 1) Trailing entry stacked on front scoped entry must prevent isolating [S1] alone
            _pf_join(S1, "s1", "ml 6h s1", "wt/ml-6h-s1", {"js/totp_auth.js": "// 6h s1\n"},
                     gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            V.stacked(S2.parent / "isabi-app", "wt/ml-6h-f2", "wt/ml-6h-s1", {"js/app.js": V.APP_JS + "// 6h f2\n"})
            V.tick()
            quiet(RB.preflight, S2, holder="s2", summary="ml 6h f2", app_branch="wt/ml-6h-f2")
            quiet(RB.join, S2, holder="s2", summary="ml 6h f2", app_branch="wt/ml-6h-f2")
            V.tick()
            b6h_trail = quiet(RB.take, D, holder="driver", scoped_first=True)
            quiet(RB.abort, D)
            _clear_waiting()

            # 2) Chronologically-ahead _held entry (reordered to end by _hold_pick) with --no-ticket waiver blocks S2
            future_iso = RL._iso(RL._now() + __import__("datetime").timedelta(hours=2))
            _pf_join(S1, "s1", "ml 6h f0", "wt/ml-6h-f0", {"js/app.js": V.APP_JS + "// 6h f0\n"})
            e6h_hw = _pf_join(S2, "s2", "ml 6h hw", "wt/ml-6h-hw", {"js/app.js": V.APP_JS + "// 6h hw\n"},
                              waive_ticket="emergency held waiver")
            RB._set_fields(S2, e6h_hw["id"], {"hold": {"until": future_iso, "label": "held-waived"}})
            _pf_join(S3, "s3", "ml 6h s2", "wt/ml-6h-s2", {"js/totp_auth.js": "// 6h s2\n"},
                     gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            b6h_hw = quiet(RB.take, D, holder="driver", scoped_first=True)
            quiet(RB.abort, D)
            _clear_waiting()

            # 3) Chronologically-ahead _held entry at scopedBypassCount == 2 returns None so _held gets company
            _pf_join(S1, "s1", "ml 6h f0b", "wt/ml-6h-f0b", {"js/app.js": V.APP_JS + "// 6h f0b\n"})
            e6h_hc = _pf_join(S2, "s2", "ml 6h hc", "wt/ml-6h-hc", {"js/app.js": V.APP_JS + "// 6h hc\n"})
            RB._set_fields(S2, e6h_hc["id"], {"hold": {"until": future_iso, "label": "held-cap"}, "scopedBypassCount": 2})
            _pf_join(S3, "s3", "ml 6h s2b", "wt/ml-6h-s2b", {"js/totp_auth.js": "// 6h s2b\n"},
                     gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            b6h_hc = quiet(RB.take, D, holder="driver", scoped_first=True)
            quiet(RB.abort, D)
            _clear_waiting()

            # 4) Reordered _held entry sharing commits with S3 stacked on top of it must NOT be split by micro-lane
            e6h_hs = _pf_join(S1, "s1", "ml 6h hs", "wt/ml-6h-hs", {"js/totp_auth.js": "// 6h hs\n"},
                              gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            RB._set_fields(S1, e6h_hs["id"], {"hold": {"until": future_iso, "label": "held-stack"}})
            _pf_join(S2, "s2", "ml 6h f0c", "wt/ml-6h-f0c", {"js/app.js": V.APP_JS + "// 6h f0c\n"})
            V.stacked(S3.parent / "isabi-app", "wt/ml-6h-s_hs", "wt/ml-6h-hs", {"css/command_palette.css": "/* 6h hs */\n"})
            V.tick()
            quiet(RB.preflight, S3, holder="s3", summary="ml 6h s_hs", app_branch="wt/ml-6h-s_hs",
                  gates=["isabi-app: node build/verify_command_palette.mjs"])
            quiet(RB.join, S3, holder="s3", summary="ml 6h s_hs", app_branch="wt/ml-6h-s_hs",
                  gates=["isabi-app: node build/verify_command_palette.mjs"])
            V.tick()
            b6h_hs = quiet(RB.take, D, holder="driver", scoped_first=True)
            quiet(RB.abort, D)
            _clear_waiting()
            check(
                not b6h_trail.get("microLane") and len(b6h_trail["entries"]) == 2
                and not b6h_hw.get("microLane")
                and not b6h_hc.get("microLane")
                and not b6h_hs.get("microLane"),
                "6h blocks trailing stacked commits, reordered _held --no-ticket/cap barriers, and reordered _held commit overlap",
            )

            # 6i. _peel bypassedIds narrowing, ISABI_SCOPED_FIRST=1 / ISABI_FULL_GATES=1 / full_gates, done() idempotency, _spawn_lead argv, MIN_SYNC_SHELL lag
            e6i_f0 = _pf_join(S1, "s1", "ml 6i f0", "wt/ml-6i-f0", {"js/app.js": V.APP_JS + "// 6i f0\n"})
            e6i_s1 = _pf_join(S2, "s2", "ml 6i s1", "wt/ml-6i-s1", {"js/totp_auth.js": "// 6i s1\n"},
                              gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            e6i_f2 = _pf_join(S3, "s3", "ml 6i f2", "wt/ml-6i-f2", {"js/app.js": V.APP_JS + "// 6i f2\n"})
            e6i_s3 = _pf_join(S4, "s4", "ml 6i s3", "wt/ml-6i-s3", {"css/command_palette.css": "/* 6i s3 */\n"},
                              gates=["isabi-app: node build/verify_command_palette.mjs"])
            os.environ[RB.SCOPED_FIRST_ENV] = "1"
            b6i_env_on = quiet(RB.take, D, holder="driver")
            os.environ.pop(RB.SCOPED_FIRST_ENV, None)
            peeled_6i = quiet(RB._peel, D, [e6i_s3["id"]],
                              probe={"sig": "main:boot", "label": "boot", "peeled": [{"id": e6i_s3["id"]}], "units": 1, "confirmed": True})
            quiet(RB.abort, D)

            os.environ[RB.FULL_GATES_ENV] = "1"
            b6i_fg_env = quiet(RB.take, D, holder="driver", scoped_first=True)
            quiet(RB.abort, D)
            os.environ.pop(RB.FULL_GATES_ENV, None)
            _clear_waiting()

            # done() idempotency on lastBypassLockId + _would_advance_min_shell lag barrier + _spawn_lead CLI argv
            e6i_fa = _pf_join(S1, "s1", "ml 6i fa", "wt/ml-6i-fa", {"js/app.js": V.APP_JS + "// 6i fa\n"})
            _pf_join(S2, "s2", "ml 6i sa", "wt/ml-6i-sa", {"js/totp_auth.js": "// 6i sa\n"},
                     gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            b6i_d1 = quiet(RB.take, D, holder="driver", scoped_first=True)
            RB._set_fields(S1, e6i_fa["id"], {"scopedBypassCount": 1, "lastBypassLockId": b6i_d1["lockId"]})
            quiet(RB.lead, D, holder="driver")
            fa_after_idemp = next(e for e in RB.read_line(S1) if e["id"] == e6i_fa["id"])
            _clear_waiting()

            # MIN_SYNC_SHELL_VER window lag barrier: ahead entry touching server.py stops S1 overtaking when lag > MAX_MIN_SHELL_LAG
            for repo_p in (D, D.parent / "isabi-app"):
                git(repo_p, "pull", "-q", "--ff-only", "origin", "main")
            cur_v_i = RB.shell_ver_of((D.parent / "isabi-app" / "sw.js").read_bytes())
            vi_parts = [int(x) for x in cur_v_i.split(".")]
            m15_ver = f"{vi_parts[0]}.{vi_parts[1]}.{max(0, vi_parts[2] + 1 - RB.MAX_MIN_SHELL_LAG)}"
            put(D / "functions" / "_lib" / "d1_store.js", f"export const MIN_SYNC_SHELL_VER = '{m15_ver}';\n")
            put(D.parent / "isabi-app" / "server.py", f"MIN_SYNC_SHELL_VER = '{m15_ver}'\n")
            for repo_p in (D, D.parent / "isabi-app"):
                git(repo_p, "add", "-A")
                git(repo_p, "commit", "-q", "-m", "test: set MIN_SYNC_SHELL_VER at lag 15 boundary")
                git(repo_p, "push", "-q", "origin", "HEAD:main")
            _pf_join(S3, "s3", "ml 6i bump", "wt/ml-6i-bump", {"js/app.js": V.APP_JS + "// 6i bump\n"})
            V.feature(S1.parent / "isabi-app", "wt/ml-6i-srv", {"server.py": f"MIN_SYNC_SHELL_VER = '{m15_ver}'\n# srv note\n"})
            V.tick()
            quiet(RB.preflight, S1, holder="s1", summary="ml 6i srv", app_branch="wt/ml-6i-srv")
            V.feature(S2.parent / "isabi-app", "wt/ml-6i-s_lag", {"css/command_palette.css": "/* 6i s_lag */\n"})
            V.tick()
            quiet(RB.preflight, S2, holder="s2", summary="ml 6i s_lag", app_branch="wt/ml-6i-s_lag",
                  gates=["isabi-app: node build/verify_command_palette.mjs"])
            quiet(RB.lead, D, holder="driver")
            quiet(RB.join, S1, holder="s1", summary="ml 6i srv", app_branch="wt/ml-6i-srv")
            quiet(RB.join, S2, holder="s2", summary="ml 6i s_lag", app_branch="wt/ml-6i-s_lag",
                  gates=["isabi-app: node build/verify_command_palette.mjs"])
            b6i_lag = quiet(RB.take, D, holder="driver", scoped_first=True)
            quiet(RB.abort, D)
            _clear_waiting()

            spawn_argvs: list[list[str]] = []
            real_sp_run = RB.subprocess.run
            try:
                def _fake_sp_run(argv, *a, **kw):
                    spawn_argvs.append(list(argv))
                    out_p = RL.git_dir(D) / "isabi-release-lead-result.json"
                    out_p.write_text('{"state": "SHIPPED", "message": "ok"}\n', encoding="utf-8")
                    return __import__("subprocess").CompletedProcess(argv, 0)
                RB.subprocess.run = _fake_sp_run
                os.environ[RB._DRIVE_SCOPED_FIRST_ENV] = "1"
                real_spawn(D, holder="driver", max_changes=3, retries=1)
                os.environ[RB._DRIVE_SCOPED_FIRST_ENV] = "0"
                real_spawn(D, holder="driver", max_changes=3, retries=1)
            finally:
                RB.subprocess.run = real_sp_run
                os.environ.pop(RB._DRIVE_SCOPED_FIRST_ENV, None)
            check(
                b6i_env_on.get("microLane") is True
                and b6i_env_on.get("bypassedIds") == [e6i_f0["id"], e6i_f2["id"]]
                and peeled_6i.get("microLane") is True
                and peeled_6i.get("bypassedIds") == [e6i_f0["id"]]
                and not b6i_fg_env.get("microLane")
                and b6i_d1.get("microLane") is True
                and fa_after_idemp.get("scopedBypassCount") == 1
                and not b6i_lag.get("microLane")
                and len(spawn_argvs) == 2
                and "--scoped-first" in spawn_argvs[0]
                and "--no-scoped-first" in spawn_argvs[1],
                "6i ISABI_SCOPED_FIRST=1, _peel bypassedIds narrowing, ISABI_FULL_GATES=1, done() idempotency, MIN_SYNC_SHELL lag block, and _spawn_lead argv pass",
            )

            # ------------------------------------------------------------------ 7. Pinned take() clock, fail-closed MIN_SYNC_SHELL parity & leader preflight throttle
            _clear_waiting()
            def _sync_driver_main() -> None:
                for repo_p in (D, D.parent / "isabi-app"):
                    git(repo_p, "fetch", "-q", "origin")
                    git(repo_p, "checkout", "-q", "-B", "main", "origin/main")
            _sync_driver_main()
            cur_v7 = RB.shell_ver_of((D.parent / "isabi-app" / "sw.js").read_bytes()) or "19.6.110"
            put(D / "functions" / "_lib" / "d1_store.js", f"export const MIN_SYNC_SHELL_VER = '{cur_v7}';\n")
            put(D.parent / "isabi-app" / "server.py", f"MIN_SYNC_SHELL_VER = '{cur_v7}'\n")
            for repo_p in (D, D.parent / "isabi-app"):
                git(repo_p, "add", "-A")
                git(repo_p, "commit", "-q", "-m", "chore: align MIN_SYNC_SHELL_VER for section 7")
                git(repo_p, "push", "-q", "origin", "HEAD:main")

            # 7a. Pinned take() clock snapshot prevents hold.until boundary flip mid-take()
            e7a_h = _pf_join(S1, "s1", "7a held full", "wt/7a-held", {"js/app.js": V.APP_JS + "// 7a held\n"})
            e7a_f = _pf_join(S2, "s2", "7a front full", "wt/7a-front", {"js/client_portal.js": "// 7a front\n"})
            e7a_sc = _pf_join(S3, "s3", "7a scoped", "wt/7a-sc", {"js/totp_auth.js": "// 7a sc\n"},
                              gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            exp_7a = RL._iso(RL._now() + dt.timedelta(seconds=30))
            RB._set_fields(S1, e7a_h["id"], {"hold": {"until": exp_7a, "with": []}})

            real_sel_7a = RB._select_scoped_micro_lane
            try:
                def _advancing_sel(*a, **kw):
                    V.tick(60)  # advance RL._now() past hold.until mid-take() after take_now is pinned
                    return real_sel_7a(*a, **kw)
                RB._select_scoped_micro_lane = _advancing_sel
                b7a_byp = quiet(RB.take, D, holder="driver", scoped_first=True)
            finally:
                RB._select_scoped_micro_lane = real_sel_7a
            quiet(RB.abort, D)
            _clear_waiting()

            e7a_h2 = _pf_join(S1, "s1", "7a2 held overlap", "wt/7a2-held", {"js/totp_auth.js": "// 7a2 held totp\n"},
                              gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            e7a_f2 = _pf_join(S2, "s2", "7a2 front full", "wt/7a2-front", {"js/client_portal.js": "// 7a2 front\n"})
            e7a_sc2 = _pf_join(S3, "s3", "7a2 scoped overlap", "wt/7a2-sc", {"js/totp_auth.js": "// 7a2 sc totp\n"},
                               gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            exp_7a2 = RL._iso(RL._now() + dt.timedelta(seconds=30))
            RB._set_fields(S1, e7a_h2["id"], {"hold": {"until": exp_7a2, "with": []}})
            try:
                def _advancing_sel2(*a, **kw):
                    V.tick(60)
                    return real_sel_7a(*a, **kw)
                RB._select_scoped_micro_lane = _advancing_sel2
                b7a_ovl = quiet(RB.take, D, holder="driver", scoped_first=True)
            finally:
                RB._select_scoped_micro_lane = real_sel_7a
            quiet(RB.abort, D)
            _clear_waiting()
            ok_7a = (
                b7a_byp.get("microLane") is True
                and e7a_h["id"] in (b7a_byp.get("bypassedIds") or [])
                and e7a_f["id"] in (b7a_byp.get("bypassedIds") or [])
                and not b7a_ovl.get("microLane")
                and [e["id"] for e in b7a_ovl.get("entries") or ()] == [e7a_f2["id"], e7a_sc2["id"]]
                and any(x["id"] == e7a_h2["id"] for x in b7a_ovl.get("left_out") or ())
            )
            check(
                ok_7a,
                "7a pinned take() clock snapshot keeps hold.until classification consistent across bypass recording and overlap blocking"
                + ("" if ok_7a else f" ({json.dumps({'byp': b7a_byp.get('bypassedIds'), 'ovl_ml': b7a_ovl.get('microLane'), 'ovl_ids': [e['id'] for e in b7a_ovl.get('entries') or ()], 'ovl_left': b7a_ovl.get('left_out')})})"),
            )

            # 7b. Fail-closed MIN_SYNC_SHELL_VER parity mismatch guard prevents app & site-only scoped overtakes
            v7_parts = [int(x) for x in cur_v7.split(".")]
            prev_v7 = f"{v7_parts[0]}.{v7_parts[1]}.{max(0, v7_parts[2] - 1)}"
            _sync_driver_main()
            # Preflight the two scoped branches while origin/main is still in parity (valid entry tickets already earned)
            V.feature(S2.parent / "isabi-app", "wt/7b-sc-app", {"css/command_palette.css": "/* 7b sc app */\n"})
            V.feature(S3, "wt/7b-sc-site", {"functions/_lib/totp.js": "// 7b sc site\n"})
            V.tick()
            quiet(RB.preflight, S2, holder="s2", summary="7b sc app", app_branch="wt/7b-sc-app",
                  gates=["isabi-app: node build/verify_command_palette.mjs"])
            quiet(RB.preflight, S3, holder="s3", summary="7b sc site", site_branch="wt/7b-sc-site")
            # Introduce a MIN_SYNC_SHELL_VER parity mismatch on origin/main, then queue a parity-repair entry ahead
            put(D.parent / "isabi-app" / "server.py", f"MIN_SYNC_SHELL_VER = '{prev_v7}'\n")
            git(D.parent / "isabi-app", "add", "-A")
            git(D.parent / "isabi-app", "commit", "-q", "-m", "test: introduce MIN_SYNC_SHELL_VER mismatch")
            git(D.parent / "isabi-app", "push", "-q", "origin", "HEAD:main")

            e7b_fix = _pf_join(S1, "s1", "7b parity fix", "wt/7b-fix", {
                "js/app.js": V.APP_JS + "// 7b fix\n",
                "server.py": f"MIN_SYNC_SHELL_VER = '{cur_v7}'\n",
            })
            e7b_sc_app = quiet(RB.join, S2, holder="s2", summary="7b sc app", app_branch="wt/7b-sc-app",
                               gates=["isabi-app: node build/verify_command_palette.mjs"])
            V.tick()
            e7b_sc_site = quiet(RB.join, S3, holder="s3", summary="7b sc site", site_branch="wt/7b-sc-site")
            V.tick()
            b7b = quiet(RB.take, D, holder="driver", scoped_first=True)
            quiet(RB.abort, D)
            _clear_waiting()
            _sync_driver_main()
            put(D.parent / "isabi-app" / "server.py", f"MIN_SYNC_SHELL_VER = '{cur_v7}'\n")
            git(D.parent / "isabi-app", "add", "-A")
            git(D.parent / "isabi-app", "commit", "-q", "-m", "test: restore MIN_SYNC_SHELL_VER parity")
            git(D.parent / "isabi-app", "push", "-q", "origin", "HEAD:main")
            ok_7b = (
                not b7b.get("microLane")
                and [e["id"] for e in b7b.get("entries") or ()] == [e7b_fix["id"], e7b_sc_app["id"], e7b_sc_site["id"]]
            )
            check(
                ok_7b,
                "7b fail-closed MIN_SYNC_SHELL_VER parity guard blocks both app and site-only micro-lane overtakes when mismatched"
                + ("" if ok_7b else f" ({json.dumps({'ml': b7b.get('microLane'), 'entries': [e['id'] for e in b7b.get('entries') or ()]})})"),
            )

            # 7c. _hold_leader_sync_mark lifecycle in lead() (success + failure cleanup + ISABI_PREFLIGHT_RUN scrubbed)
            mark_7c = tmp / "test-7c.leader-sync"
            os.environ[RB.LEADER_SYNC_MARK_ENV] = str(mark_7c)
            os.environ[RB.PREFLIGHT_RUN_ENV] = "1"
            _sync_driver_main()
            _pf_join(S1, "s1", "7c mark ok", "wt/7c-ok", {"js/totp_auth.js": "// 7c ok\n"},
                     gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            seen_7c: dict[str, object] = {}

            def _exec_7c(unit: dict, log_p: pathlib.Path, env_d: dict, cwd_p: pathlib.Path) -> int:
                if unit["key"] == "sync":
                    st_m, doc_m, _mt = RB._inspect_leader_sync_mark(mark_7c)
                    seen_7c["during_state"] = st_m
                    seen_7c["during_doc"] = doc_m
                    seen_7c["pf_env_in_lead"] = RB.PREFLIGHT_RUN_ENV in env_d
                return fake_exec(unit, log_p, env_d, cwd_p)

            RB._lead_exec = _exec_7c
            st_7c_ok, _ = quiet(RB.lead, D, holder="driver")
            RB._lead_exec = fake_exec
            after_ok_7c = RB._inspect_leader_sync_mark(mark_7c)[0]

            _pf_join(S2, "s2", "7c mark fail", "wt/7c-fail", {"css/command_palette.css": "/* 7c fail */\n"},
                     gates=["isabi-app: node build/verify_command_palette.mjs"])
            def _exec_7c_fail(unit: dict, log_p: pathlib.Path, env_d: dict, cwd_p: pathlib.Path) -> int:
                if unit["key"] == "sync":
                    seen_7c["during_fail_state"] = RB._inspect_leader_sync_mark(mark_7c)[0]
                    log_p.write_text("7c sync fail\n", encoding="utf-8")
                    return 1
                return fake_exec(unit, log_p, env_d, cwd_p)

            RB._lead_exec = _exec_7c_fail
            st_7c_fail, _ = quiet(RB.lead, D, holder="driver", retries=0)
            after_fail_7c = RB._inspect_leader_sync_mark(mark_7c)[0]
            RB._lead_exec = fake_exec
            quiet(RB.abort, D)
            _clear_waiting()
            _sync_driver_main()
            os.environ.pop(RB.PREFLIGHT_RUN_ENV, None)
            ok_7c = (
                st_7c_ok == "SHIPPED"
                and seen_7c.get("during_state") == "live"
                and (seen_7c.get("during_doc") or {}).get("holder") == "driver"
                and seen_7c.get("pf_env_in_lead") is False
                and after_ok_7c == "none"
                and st_7c_fail == "FAILED"
                and seen_7c.get("during_fail_state") == "live"
                and after_fail_7c == "none"
            )
            check(
                ok_7c,
                "7c _hold_leader_sync_mark publishes live mark during sync, scrubs ISABI_PREFLIGHT_RUN, and cleans up on pass and fail"
                + ("" if ok_7c else f" ({json.dumps({'ok': st_7c_ok, 'fail': st_7c_fail, 'after_ok': after_ok_7c, 'after_fail': after_fail_7c, 'seen': seen_7c}, default=str)})"),
            )

            # 7d. Active Leader Preflight Throttle: doorway cap 1, POWER_STEPS yield, FIFO drain, steady-state cap 2, & stale/bypass
            mark_7d = tmp / "test-7d.leader-sync"
            os.environ[RB.LEADER_SYNC_MARK_ENV] = str(mark_7d)
            os.environ[BL.BATTERY_ENV] = "0"
            os.environ[BL.QUIET_HOST_ENV] = "0"
            os.environ[RB.PREFLIGHT_THROTTLE_POLL_ENV] = "0.02"
            os.environ[RB.PREFLIGHT_LEADER_SYNC_WAIT_MAX_ENV] = "30"
            os.environ[RB.PREFLIGHT_SLOT_WAIT_MAX_ENV] = "30"
            _sync_driver_main()
            # Use one static gate on disk so static step runs before POWER_STEPS yield
            put(D.parent / "isabi-app" / "build" / "verify_gate_theme_switch.py", "# ok\n")
            git(D.parent / "isabi-app", "add", "build/verify_gate_theme_switch.py")
            git(D.parent / "isabi-app", "commit", "-q", "-m", "test: add noop static gate")
            git(D.parent / "isabi-app", "push", "-q", "origin", "HEAD:main")
            V.feature(S1.parent / "isabi-app", "wt/7d-p1", {"js/totp_auth.js": "// 7d p1\n"})
            V.feature(S2.parent / "isabi-app", "wt/7d-p2", {"css/command_palette.css": "/* 7d p2 */\n"})
            V.feature(S3.parent / "isabi-app", "wt/7d-p3", {"js/command_palette.js": "// 7d p3\n"})
            V.tick()

            now_7d_ms = int(time.time() * 1000)
            RB._write_json_atomic_threadsafe(mark_7d, {
                "token": "ls-7d", "pid": os.getpid(), "holder": "driver", "shell": cur_v7,
                "label": "sync_app.py", "atMs": now_7d_ms, "untilMs": now_7d_ms + 600_000,
            })

            slots_7d_dir = pathlib.Path(os.environ[RB.PREFLIGHT_DIR_ENV]) / RB.PREFLIGHT_HOST_SLOTS_DIRNAME
            exec_events_7d: list[tuple[str, str, str, str]] = []
            exec_lock_7d = threading.Lock()
            p1_static_done = threading.Event()

            def _exec_7d(unit: dict, log_p: pathlib.Path, env_d: dict, cwd_p: pathlib.Path) -> int:
                with exec_lock_7d:
                    exec_events_7d.append((
                        str(unit.get("step") or ""),
                        str(unit.get("key") or ""),
                        str(env_d.get(RB.PREFLIGHT_RUN_ENV) or ""),
                        str(unit["cwd"]),
                    ))
                    if unit.get("step") == "static":
                        p1_static_done.set()
                return fake_exec(unit, log_p, env_d, cwd_p)

            RB._lead_exec = _exec_7d
            results_7d: dict[str, tuple[str, str]] = {}

            def _run_pf_7d(tag_k: str, sess_p: pathlib.Path, holder_k: str, br_k: str) -> None:
                results_7d[tag_k] = RB.preflight(sess_p, holder=holder_k, summary=f"7d {tag_k}", app_branch=br_k, quiet=True)

            def _wait_slots_7d(exp_run: int, exp_wait: int, timeout_s: float = 15.0) -> list[dict]:
                deadline_w = time.monotonic() + timeout_s
                latest: list[dict] = []
                while time.monotonic() < deadline_w:
                    latest = RB._list_host_preflight_slots(slots_7d_dir, prune=False)
                    r_cnt = sum(1 for s in latest if s["state"] == "running" and s.get("committed"))
                    w_cnt = sum(1 for s in latest if s["state"] == "waiting")
                    if r_cnt == exp_run and w_cnt == exp_wait and len(latest) == exp_run + exp_wait:
                        return latest
                    time.sleep(0.02)
                return latest

            t1 = threading.Thread(target=_run_pf_7d, args=("p1", S1, "s1", "wt/7d-p1"))
            t2 = threading.Thread(target=_run_pf_7d, args=("p2", S2, "s2", "wt/7d-p2"))
            t3 = threading.Thread(target=_run_pf_7d, args=("p3", S3, "s3", "wt/7d-p3"))
            t1.start()
            p1_static_done.wait(timeout=15.0)
            time.sleep(0.04)
            t2.start()
            time.sleep(0.04)
            t3.start()
            mid_slots = _wait_slots_7d(1, 2, timeout_s=15.0)
            time.sleep(0.15)  # verify no spurious 2nd running preflight or POWER_STEPS slips in once queued

            with exec_lock_7d:
                mid_events = list(exec_events_7d)
            mid_slots = RB._list_host_preflight_slots(slots_7d_dir, prune=False)
            mid_running = [s for s in mid_slots if s["state"] == "running"]
            mid_waiting = [s for s in mid_slots if s["state"] == "waiting"]
            only_one_in_run = len(mid_running) == 1 and len(mid_waiting) == 2
            # Quick part first (2026-12-09): each of the three ran its static check before it waited for the slot,
            # and none ran a POWER step while the leader synced.
            no_power_during_sync = (all(ev[0] == "static" for ev in mid_events) and len(mid_events) == 3
                                    and len({ev[3] for ev in mid_events}) == 3)

            mark_7d.unlink(missing_ok=True)
            t1.join(timeout=30.0)
            t2.join(timeout=30.0)
            t3.join(timeout=30.0)
            after_slots_7d = RB._list_host_preflight_slots(slots_7d_dir, prune=False)
            # main did not move during the waits: each preflight kept its trees and ran its quick check once
            static_runs_7d: dict[str, int] = {}
            for ev in exec_events_7d:
                if ev[0] == "static":
                    static_runs_7d[ev[3]] = static_runs_7d.get(ev[3], 0) + 1
            no_rerun_7d = len(static_runs_7d) == 3 and set(static_runs_7d.values()) == {1}

            # Verify steady-state cap 2 allows 2 concurrent preflights while holding 3rd, and stale slot/mark eviction works
            stale_slot = slots_7d_dir / "99999992-00000001-dead.json"
            RB._write_json_atomic_threadsafe(stale_slot, {
                "token": "00000001-dead", "pid": 99999992, "slug": "dead", "branch": "wt/dead",
                "holder": "dead", "state": "running", "atMs": int(time.time() * 1000), "startedMs": int(time.time() * 1000),
            })
            RB._write_json_atomic_threadsafe(mark_7d, {
                "token": "ls-7d-dead", "pid": 99999992, "holder": "dead",
                "atMs": int(time.time() * 1000) - 120_000, "untilMs": int(time.time() * 1000) + 60_000,
            })
            active_conc = [0]
            max_conc = [0]
            two_entered = threading.Event()
            release_steady = threading.Event()

            def _exec_7d_steady(unit: dict, log_p: pathlib.Path, env_d: dict, cwd_p: pathlib.Path) -> int:
                # Counted on the steps that run inside the slot: the static checks run before it (quick part first).
                if unit.get("step") != "static":
                    with exec_lock_7d:
                        active_conc[0] += 1
                        if active_conc[0] > max_conc[0]:
                            max_conc[0] = active_conc[0]
                        if active_conc[0] >= 2:
                            two_entered.set()
                    release_steady.wait(timeout=10.0)
                    with exec_lock_7d:
                        active_conc[0] -= 1
                return fake_exec(unit, log_p, env_d, cwd_p)

            RB._lead_exec = _exec_7d_steady
            V.feature(S1.parent / "isabi-app", "wt/7d-s1", {"js/totp_auth.js": "// 7d s1\n"})
            V.feature(S2.parent / "isabi-app", "wt/7d-s2", {"css/command_palette.css": "/* 7d s2 */\n"})
            V.feature(S3.parent / "isabi-app", "wt/7d-s3", {"js/command_palette.js": "// 7d s3\n"})
            V.tick()
            steady_res: dict[str, tuple[str, str]] = {}
            ts1 = threading.Thread(target=lambda: steady_res.__setitem__("s1", RB.preflight(S1, holder="s1", app_branch="wt/7d-s1", quiet=True)))
            ts2 = threading.Thread(target=lambda: steady_res.__setitem__("s2", RB.preflight(S2, holder="s2", app_branch="wt/7d-s2", quiet=True)))
            ts3 = threading.Thread(target=lambda: steady_res.__setitem__("s3", RB.preflight(S3, holder="s3", app_branch="wt/7d-s3", quiet=True)))
            ts1.start()
            time.sleep(0.03)
            ts2.start()
            two_entered.wait(timeout=15.0)
            time.sleep(0.03)
            ts3.start()
            steady_slots_mid = _wait_slots_7d(2, 1, timeout_s=15.0)
            time.sleep(0.10)
            steady_slots_mid = RB._list_host_preflight_slots(slots_7d_dir, prune=False)
            steady_cap_2_ok = (
                len([s for s in steady_slots_mid if s["state"] == "running"]) == 2
                and len([s for s in steady_slots_mid if s["state"] == "waiting"]) == 1
                and not stale_slot.exists()
                and not mark_7d.exists()
            )
            release_steady.set()
            ts1.join(timeout=30.0)
            ts2.join(timeout=30.0)
            ts3.join(timeout=30.0)
            RB._lead_exec = fake_exec

            ok_7d = (
                only_one_in_run
                and no_power_during_sync
                and no_rerun_7d
                and all(results_7d.get(k, ("", ""))[0] == "PASSED" for k in ("p1", "p2", "p3"))
                and all(ev[2] == "1" for ev in exec_events_7d)
                and not after_slots_7d
                and steady_cap_2_ok
                and max_conc[0] == 2
                and all(steady_res.get(k, ("", ""))[0] == "PASSED" for k in ("s1", "s2", "s3"))
            )
            check(
                ok_7d,
                "7d active leader preflight throttle enforces cap 1 + POWER_STEPS yield during sync, cap 2 steady-state FIFO, ISABI_PREFLIGHT_RUN=1, and stale eviction"
                + ("" if ok_7d else f" ({json.dumps({'only_one': only_one_in_run, 'no_power': no_power_during_sync, 'mid_slots': len(mid_slots), 'res': {k: v[0] for k, v in results_7d.items()}, 'after_slots': len(after_slots_7d), 'steady_cap_2': steady_cap_2_ok, 'max_conc': max_conc[0], 'steady_res': {k: v[0] for k, v in steady_res.items()}})})"),
            )

            # 7e. Quick part first (owner 2026-12-09: the Client Portal Phase 7 preflight waited ~1.5 h for the host slot,
            # then failed a static check in 8 s). With the host slot full: a static check that fails, and a change that
            # does not merge, answer without ever asking for the slot; a change that passes them waits, and when main
            # moves meanwhile it merges again inside the slot and gets its ticket on the new main.
            slot_asks_7e: list[str] = []
            real_acquire_7e = RB._acquire_host_preflight_slot

            @contextlib.contextmanager
            def _acquire_7e(store_root, *, slug, branch, holder, say, priority=False):
                slot_asks_7e.append(branch)
                with real_acquire_7e(store_root, slug=slug, branch=branch, holder=holder, say=say, priority=priority):
                    exec_7e.append("<slot>")   # what ran before this mark ran outside the slot
                    yield

            busy_7e = [slots_7d_dir / f"{os.getpid()}-7e-busy-{n_b}.json" for n_b in (1, 2)]

            def _hold_slots_7e() -> None:
                """Two live preflights hold the slot (cap 2 on AC, no leader sync); written again before each case,
                since a slot file untouched for PREFLIGHT_HOST_SLOT_STALE_MS is cleared as stale."""
                now_b = int(time.time() * 1000)
                for n_b, p_b in enumerate(busy_7e, start=1):
                    RB._write_json_atomic_threadsafe(p_b, {
                        "token": f"7e-busy-{n_b}", "pid": os.getpid(), "slug": f"busy{n_b}", "branch": f"wt/busy-{n_b}",
                        "holder": "busy", "state": "running", "committed": True, "atMs": now_b, "startedMs": now_b,
                    })
            static_red_7e = [False]
            exec_7e: list[str] = []

            def _exec_7e(unit: dict, log_p: pathlib.Path, env_d: dict, cwd_p: pathlib.Path) -> int:
                exec_7e.append(str(unit.get("key") or ""))
                if static_red_7e[0] and unit.get("step") == "static":
                    log_p.write_text("7e static check failed\n", encoding="utf-8")
                    return 1
                return fake_exec(unit, log_p, env_d, cwd_p)

            RB._lead_exec = _exec_7e
            RB._acquire_host_preflight_slot = _acquire_7e
            res_mv: dict[str, tuple[str, str]] = {}
            try:
                # (i) a static check that fails: FAILED, the slot never asked for (it would wait out 30 s)
                _hold_slots_7e()
                static_red_7e[0] = True
                V.feature(S1.parent / "isabi-app", "wt/7e-red", {"js/totp_auth.js": "// 7e red\n"})
                V.tick()
                t_red = time.monotonic()
                st_red, msg_red = RB.preflight(S1, holder="s1", summary="7e red", app_branch="wt/7e-red", quiet=True)
                red_secs = round(time.monotonic() - t_red, 1)
                static_red_7e[0] = False
                red_ok = (st_red == "FAILED" and "verify_gate_theme_switch.py" in msg_red and not slot_asks_7e
                          and any(k.startswith("static:") for k in exec_7e)
                          and not any(not k.startswith("static:") for k in exec_7e))

                # (ii) a change that does not merge with main: CLASH, the slot never asked for, nothing run
                _hold_slots_7e()
                exec_7e.clear()
                V.feature(S2.parent / "isabi-app", "wt/7e-clash", {"js/totp_auth.js": "// 7e clash (branch)\n"})
                _sync_driver_main()
                put(D.parent / "isabi-app" / "js" / "totp_auth.js", "// 7e clash (main)\n")
                git(D.parent / "isabi-app", "add", "-A")
                git(D.parent / "isabi-app", "commit", "-q", "-m", "test: 7e main edits js/totp_auth.js")
                git(D.parent / "isabi-app", "push", "-q", "origin", "HEAD:main")
                V.tick()
                st_cl, msg_cl = RB.preflight(S2, holder="s2", summary="7e clash", app_branch="wt/7e-clash", quiet=True)
                clash_ok = st_cl == "CLASH" and not slot_asks_7e and not exec_7e

                # (iii) passes the quick part, waits; main moves; inside the slot: merged again, quick checks again,
                # suites on the new main, ticket on the new main
                exec_7e.clear()
                sha_mv = V.feature(S3.parent / "isabi-app", "wt/7e-moved", {"css/command_palette.css": "/* 7e moved */\n"})
                V.tick()
                _hold_slots_7e()
                t_mv = threading.Thread(target=lambda: res_mv.__setitem__(
                    "r", RB.preflight(S3, holder="s3", summary="7e moved", app_branch="wt/7e-moved", quiet=True)))
                t_mv.start()
                deadline_mv = time.monotonic() + 20.0
                while time.monotonic() < deadline_mv and not any(
                        s["state"] == "waiting" for s in RB._list_host_preflight_slots(slots_7d_dir, prune=False)):
                    time.sleep(0.02)
                put(D.parent / "isabi-app" / "js" / "command_palette.js", "// 7e main moved on\n")
                git(D.parent / "isabi-app", "add", "-A")
                git(D.parent / "isabi-app", "commit", "-q", "-m", "test: 7e main moves during the wait")
                git(D.parent / "isabi-app", "push", "-q", "origin", "HEAD:main")
                new_main_7e = git(D.parent / "isabi-app", "rev-parse", "HEAD")
                for p_b in busy_7e:
                    p_b.unlink(missing_ok=True)
                t_mv.join(timeout=60.0)
                exec_mv = list(exec_7e)

                # (iv) kept passes are read again after the wait: the same change on the same main, all steps passed
                # once; it waits, and its passes age past PASS_MAX_AGE_H meanwhile: the steps after the slot run again
                exec_7e.clear()
                sha_pv = V.feature(S1.parent / "isabi-app", "wt/7e-passes", {"css/command_palette.css": "/* 7e passes */\n"})
                V.tick()
                st_pv1, _m = RB.preflight(S1, holder="s1", summary="7e passes", app_branch="wt/7e-passes", quiet=True)
                exec_7e.clear()
                V.tick()
                _hold_slots_7e()
                res_pv: dict[str, tuple[str, str]] = {}
                t_pv = threading.Thread(target=lambda: res_pv.__setitem__(
                    "r", RB.preflight(S1, holder="s1", summary="7e passes", app_branch="wt/7e-passes", quiet=True)))
                t_pv.start()
                deadline_pv = time.monotonic() + 20.0
                while time.monotonic() < deadline_pv and not any(
                        s["state"] == "waiting" for s in RB._list_host_preflight_slots(slots_7d_dir, prune=False)):
                    time.sleep(0.02)
                V.tick(int(RB.PASS_MAX_AGE_H * 3600) + 60)
                for p_b in busy_7e:
                    p_b.unlink(missing_ok=True)
                t_pv.join(timeout=60.0)
                exec_pv = list(exec_7e)
            finally:
                RB._acquire_host_preflight_slot = real_acquire_7e
                RB._lead_exec = fake_exec
                for p_b in busy_7e:
                    p_b.unlink(missing_ok=True)
            st_mv = res_mv.get("r", ("", ""))[0]
            tk_mv = RB._read_json_file(RB._ticket_path({"app": {"sha": sha_mv}}))
            at_mv = exec_mv.index("<slot>") if "<slot>" in exec_mv else -1
            q_before = exec_mv[:at_mv] if at_mv >= 0 else []
            in_mv = exec_mv[at_mv + 1:] if at_mv >= 0 else []
            moved_ok = (
                st_mv == "PASSED"
                and bool(q_before) and all(k.startswith("static:") for k in q_before)   # only the quick checks before the slot
                and in_mv[:len(q_before)] == q_before                                   # inside it: again, on the new main
                and any(not k.startswith("static:") for k in in_mv[len(q_before):])
                and (tk_mv.get("main") or {}).get("app") == new_main_7e
                and slot_asks_7e == ["wt-7e-moved", "wt-7e-passes", "wt-7e-passes"]
            )
            st_pv2 = res_pv.get("r", ("", ""))[0]
            at_pv = exec_pv.index("<slot>") if "<slot>" in exec_pv else -1
            passes_ok = (
                st_pv1 == "PASSED" and st_pv2 == "PASSED"
                and at_pv == 0                                                 # the quick checks: kept passes, nothing run
                and any(not k.startswith("static:") for k in exec_pv[1:])     # after the wait the aged passes are not used
            )
            ok_7e = red_ok and clash_ok and moved_ok and passes_ok
            check(
                ok_7e,
                "7e quick part first: a failing static check and a CLASH answer before the host slot; a change that waits "
                "and sees main move merges again on the new main inside the slot; kept passes are read again after the wait"
                + ("" if ok_7e else f" ({json.dumps({'red': [st_red, red_secs, msg_red[:120]], 'clash': [st_cl, msg_cl[:120]], 'moved': [st_mv, exec_mv, (tk_mv.get('main') or {}).get('app'), new_main_7e], 'passes': [st_pv1, st_pv2, sha_pv[:7], exec_pv], 'asks': slot_asks_7e})})"),
            )

            # ------------------------------------------------------------------ 8. Phase 6: checked before the lock, on the exact code
            # Owner 2026-12-12 ("exact-code checks"): a change whose full preflight ran on main as it is leads alone and
            # first; one whose main moved by checks or release tools only reuses every pass those files do not reach; one
            # whose main moved otherwise is checked again before the lock (drive), at most EXACT_RECHECK_MAX times.
            # verify_release_batch.py turns both switches off for every other section; here they are at their defaults.
            os.environ.pop(RB.EXACT_FIRST_ENV, None)
            os.environ.pop(RB.PREFLIGHT_FULL_ENV, None)
            os.environ[RB.RECHECK_LOG_DIR_ENV] = str(tmp / "ticket-runs")
            _clear_waiting()
            for repo_p in (D, D.parent / "isabi-app"):
                git(repo_p, "pull", "-q", "--ff-only", "origin", "main")
            cur_v8 = RB.shell_ver_of((D.parent / "isabi-app" / "sw.js").read_bytes()) or "19.6.109"
            put(D / "functions" / "_lib" / "d1_store.js", f"export const MIN_SYNC_SHELL_VER = '{cur_v8}';\n")
            put(D.parent / "isabi-app" / "server.py", f"MIN_SYNC_SHELL_VER = '{cur_v8}'\n")
            for repo_p in (D, D.parent / "isabi-app"):
                git(repo_p, "add", "-A")
                git(repo_p, "commit", "-q", "--allow-empty", "-m", "chore: MIN_SYNC_SHELL_VER window for section 8")
                git(repo_p, "push", "-q", "origin", "HEAD:main")

            def _e8(eid: str) -> dict:
                return next((x for x in RB.read_line(S1) if x["id"] == eid), {})

            # No re-check ever starts a real process here: each case that expects one records it; the others too.
            real_spawn_rc = RB._spawn_recheck
            spawn_log8: list[str] = []

            def _stub_spawn8(cwd_p: pathlib.Path, eid: str, *, by: str) -> tuple[bool, str]:
                spawn_log8.append(eid)
                return True, "8.log"

            RB._spawn_recheck = _stub_spawn8

            def _ready8(eid: str) -> str:
                """Whether the driver, with main fetched as it is now, reads this change as ready ('' = ready)."""
                app_d8 = D.parent / "isabi-app"
                for repo_p in (D, app_d8):
                    git(repo_p, "fetch", "-q", "origin")
                return RB._exact_ready(D, app_d8, _e8(eid), RB._main_shas(D, app_d8))

            def _ship_rec8() -> dict:
                recs = [json.loads(ln) for ln in (tmp / "batches.log").read_text(encoding="utf-8").splitlines() if ln.strip()]
                return next((r for r in reversed(recs) if "event" not in r), {})

            def _push_main8(sess: pathlib.Path, files: dict[str, str], msg: str) -> None:
                """A commit straight onto main from another session (release tools or checks, as the tools lane pushes)."""
                git(sess, "fetch", "-q", "origin")
                git(sess, "checkout", "-q", "-B", "tmp-8-main", "origin/main")
                for rel_p, body in files.items():
                    put(sess / rel_p, body)
                git(sess, "add", "-A")
                git(sess, "commit", "-q", "-m", msg)
                git(sess, "push", "-q", "origin", "HEAD:main")

            # 8a. Ready first: a full ticket on this main leads alone, ahead of a suites-only one; no suite runs again.
            os.environ[RB.PREFLIGHT_FULL_ENV] = "off"
            e8_a = _pf_join(S1, "s1", "ex 8a suites", "wt/ex-8a-suites", {"js/app.js": V.APP_JS + "// ex8a suites\n"})
            os.environ.pop(RB.PREFLIGHT_FULL_ENV, None)
            e8_b = _pf_join(S2, "s2", "ex 8a full", "wt/ex-8a-full", {"js/ex8b_module.js": "// ex8b\n"})
            lvl_a, lvl_b = (_e8(e8_a["id"]).get("ticket") or {}).get("level"), (_e8(e8_b["id"]).get("ticket") or {}).get("level")
            calls.clear()
            st_8a, msg_8a = quiet(RB.drive, D, holder="driver", batches=1, wait_s=0, poll_s=1)
            keys_8a = [k for k, _a in calls]
            rec_8a = _ship_rec8()
            ok_8a = (lvl_a == "suites" and lvl_b == "full" and st_8a == "DONE"
                     and _e8(e8_b["id"]).get("state") == "shipped" and _e8(e8_a["id"]).get("state") == "waiting"
                     and _e8(e8_a["id"]).get("scopedBypassCount") == 1
                     and rec_8a.get("exactFirst") is True and rec_8a.get("changes") == 1
                     and not any(k.startswith("main:") for k in keys_8a) and "deploy" in keys_8a)
            check(ok_8a, "8a ready first: a change whose full preflight ran on this main leads alone ahead of a suites-only "
                         "ticket (counted as passed over once), and its batch runs no suite again"
                  + ("" if ok_8a else f" ({[lvl_a, lvl_b, st_8a, msg_8a[:160], keys_8a, rec_8a.get('exactFirst'), _e8(e8_a['id']).get('scopedBypassCount'), _ready8(e8_b['id'])]})"))

            # 8b. Re-checked before the lock: main moved by a release, so drive starts the full preflight again in the
            # background and leads nothing for it; once that passes, the change leads alone and runs no suite again.
            spawned8: list[str] = []
            RB._spawn_recheck = lambda cwd_p, eid, *, by: (spawned8.append(eid), (True, "8b.log"))[1]
            try:
                V.tick()
                st_8b1, msg_8b1 = quiet(RB.drive, D, holder="driver", batches=1, wait_s=0, poll_s=1)
                rc_8b = dict(_e8(e8_a["id"]).get("recheck") or {})
                V.tick()
                st_rc, msg_rc = quiet(RB.ticket_entry, D, e8_a["id"], by="driver", recheck=True)
                lvl_rc = (_e8(e8_a["id"]).get("ticket") or {}).get("level")
                V.tick()
                calls.clear()
                st_8b2, msg_8b2 = quiet(RB.drive, D, holder="driver", batches=1, wait_s=0, poll_s=1)
                keys_8b = [k for k, _a in calls]
                rec_8b = _ship_rec8()
            finally:
                RB._spawn_recheck = _stub_spawn8
            ok_8b = (st_8b1 == "WAITING" and spawned8 == [e8_a["id"]] and rc_8b.get("n") == 1
                     and st_rc == "PASSED" and lvl_rc == "full"
                     and st_8b2 == "DONE" and _e8(e8_a["id"]).get("state") == "shipped"
                     and rec_8b.get("exactFirst") is True and rec_8b.get("rechecks") == {e8_a["id"]: 1}
                     and not any(k.startswith("main:") for k in keys_8b))
            check(ok_8b, "8b re-checked before the lock: after a release drive runs the change's full preflight again in the "
                         "background (lock free, nothing led for it), then leads it alone with no suite run again"
                  + ("" if ok_8b else f" ({[st_8b1, msg_8b1[:200], spawned8, rc_8b, st_rc, msg_rc[:160], lvl_rc, st_8b2, msg_8b2[:160], keys_8b, rec_8b.get('rechecks')]})"))

            # 8c. EXACT_RECHECK_MAX re-checks, then the line as before; a check already running is waited for, never doubled.
            _clear_waiting()
            os.environ[RB.PREFLIGHT_FULL_ENV] = "off"
            e8_c = _pf_join(S1, "s1", "ex 8c", "wt/ex-8c", {"js/app.js": V.APP_JS + "// ex8c\n"})
            os.environ.pop(RB.PREFLIGHT_FULL_ENV, None)
            spawned8c: list[str] = []
            RB._spawn_recheck = lambda cwd_p, eid, *, by: (spawned8c.append(eid), (True, "8c.log"))[1]
            try:
                app_d = D.parent / "isabi-app"
                RB._set_fields(S1, e8_c["id"], {"recheck": {"n": RB.EXACT_RECHECK_MAX, "at": RL._iso(RL._now())}})
                # Just marked, and no run on the entry yet: its process may still be starting, so drive waits...
                step_grace = RB._exact_drive_step(D, app_d, RB._waiting(RB.read_line(D)), holder="driver", say=lambda _s: None)
                old_at = RL._iso(RL._now() - __import__("datetime").timedelta(seconds=RB.EXACT_RECHECK_START_GRACE_S + 60))
                RB._set_fields(S1, e8_c["id"], {"recheck": {"n": RB.EXACT_RECHECK_MAX, "at": old_at}})
                # ...and past that, with EXACT_RECHECK_MAX used up, the change goes through the line as before.
                step_cap = RB._exact_drive_step(D, app_d, RB._waiting(RB.read_line(D)), holder="driver", say=lambda _s: None)
                long_at = RL._iso(RL._now() - __import__("datetime").timedelta(seconds=RB.EXACT_RECHECK_WAIT_MAX_S + 60))
                RB._set_fields(S1, e8_c["id"], {"recheck": None, "ticketRun": {"at": long_at, "beat": RL._iso(RL._now()),
                                                                                 "pc": "other-pc", "pid": 1, "by": "owner"}})
                step_long = RB._exact_drive_step(D, app_d, RB._waiting(RB.read_line(D)), holder="driver", say=lambda _s: None)
                now8 = RL._iso(RL._now())
                RB._set_fields(S1, e8_c["id"], {"recheck": None, "ticketRun": {"at": now8, "beat": now8, "pc": "other-pc",
                                                                                 "pid": 1, "by": "owner"}})
                step_live = RB._exact_drive_step(D, app_d, RB._waiting(RB.read_line(D)), holder="driver", say=lambda _s: None)
                RB._set_fields(S1, e8_c["id"], {"ticketRun": None})
                step_new = RB._exact_drive_step(D, app_d, RB._waiting(RB.read_line(D)), holder="driver", say=lambda _s: None)
                n_new = int((_e8(e8_c["id"]).get("recheck") or {}).get("n") or 0)
            finally:
                RB._spawn_recheck = _stub_spawn8
            ok_8c = (step_grace == "wait" and step_cap == "lead" and step_long == "lead" and step_live == "wait"
                     and step_new == "wait" and spawned8c == [e8_c["id"]] and n_new == 1)
            check(ok_8c, f"8c after {RB.EXACT_RECHECK_MAX} re-checks the change goes through the line as before (not while "
                         "the last one may still be starting); a check running on another PC is waited for and not "
                         f"started twice, but not past {RB.EXACT_RECHECK_WAIT_MAX_S // 60} min; a new one is counted"
                  + ("" if ok_8c else f" ({[step_grace, step_cap, step_long, step_live, step_new, spawned8c, n_new]})"))

            # 8d. main gained only a check nobody runs (isabi-app) and a release tool (isabi) since the preflight: the
            # change is ready, its batch is built on main as it is now, and every pass is reused.
            _clear_waiting()
            S6 = V.session(tmp, "S6")
            e8_d = _pf_join(S2, "s2", "ex 8d", "wt/ex-8d", {"js/ex8d_module.js": "// ex8d\n"},
                            gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            _push_main8(S6.parent / "isabi-app", {"build/verify_ex8d_unlisted.mjs": "// a check nothing runs yet\n"}, "check only")
            _push_main8(S6, {"build/ex8d_release_notes.py": "# a release tool\n"}, "release tool only")
            V.tick()
            ready_8d = _ready8(e8_d["id"])
            calls.clear()
            st_8d, msg_8d = quiet(RB.drive, D, holder="driver", batches=1, wait_s=0, poll_s=1)
            keys_8d = [k for k, _a in calls]
            rec_8d = _ship_rec8()
            pf_8d = rec_8d.get("passesFrom") or {}
            ok_8d = (ready_8d == "" and st_8d == "DONE" and _e8(e8_d["id"]).get("state") == "shipped"
                     and rec_8d.get("exactFirst") is True and int(pf_8d.get("units") or 0) >= 4 and not pf_8d.get("rerunCount")
                     and not any(k.startswith("main:") or k.startswith("gates:") for k in keys_8d))
            check(ok_8d, "8d main gained only a check nobody runs and a release tool since the preflight: the change is ready, "
                         "and its batch on main as it is now reuses every pass (no suite, no gate run again)"
                  + ("" if ok_8d else f" ({[ready_8d, st_8d, msg_8d[:200], keys_8d, pf_8d, _ship_rec8().get('passesSkipped')]})"))

            # 8e. ...but a gate the change names was edited on main: that one gate runs again, the suites do not; and a
            # main that changed sync_app.py is not ready at all.
            e8_e = _pf_join(S2, "s2", "ex 8e", "wt/ex-8e", {"js/ex8e_module.js": "// ex8e\n"},
                            gates=["isabi-app: node build/verify_totp_e2e.mjs"])
            _push_main8(S6.parent / "isabi-app", {"build/verify_totp_e2e.mjs": "// totp e2e, stricter\n"}, "gate edited")
            V.tick()
            calls.clear()
            st_8e, msg_8e = quiet(RB.drive, D, holder="driver", batches=1, wait_s=0, poll_s=1)
            keys_8e = [k for k, _a in calls]
            pf_8e = _ship_rec8().get("passesFrom") or {}
            e8_s = _pf_join(S2, "s2", "ex 8e sync", "wt/ex-8e-sync", {"js/ex8e_sync.js": "// ex8e sync\n"})
            sync_src = (S6 / "build" / "sync_app.py").read_text(encoding="utf-8") if (S6 / "build" / "sync_app.py").is_file() else ""
            _push_main8(S6, {"build/sync_app.py": sync_src + "# a new release gate list would go here\n"}, "sync_app.py moved")
            V.tick()
            ready_8s = _ready8(e8_s["id"])
            ok_8e = (st_8e == "DONE" and "gates:isabi-app: node build/verify_totp_e2e.mjs" in keys_8e
                     and not any(k.startswith("main:") for k in keys_8e) and int(pf_8e.get("rerunCount") or 0) >= 1
                     and "sync_app.py" in ready_8s)
            check(ok_8e, "8e a gate the change names was edited on main since its preflight: that gate runs again and the "
                         "suites do not; a main that changed sync_app.py makes no change ready"
                  + ("" if ok_8e else f" ({[st_8e, msg_8e[:160], keys_8e, pf_8e, ready_8s]})"))

            # 8f. The switches: ISABI_EXACT_FIRST=off beats everything (drive's default and an explicit on); on by default
            # only in drive, or through drive's handoff; ISABI_PREFLIGHT_FULL=off brings back suites-only preflights.
            os.environ[RB.EXACT_FIRST_ENV] = "off"
            sw_off = (not RB._exact_first_enabled(default=True) and not RB._exact_first_enabled(explicit=True)
                      and not RB._preflight_full_default())   # one switch brings back the line as it was, preflights too
            os.environ.pop(RB.EXACT_FIRST_ENV, None)
            sw_def = RB._exact_first_enabled(default=True) and not RB._exact_first_enabled(default=False)
            os.environ[RB._DRIVE_EXACT_FIRST_ENV] = "1"
            sw_hand = RB._exact_first_enabled(default=False)
            os.environ.pop(RB._DRIVE_EXACT_FIRST_ENV, None)
            os.environ[RB.PREFLIGHT_FULL_ENV] = "off"
            pf_off = not RB._preflight_full_default()
            os.environ.pop(RB.PREFLIGHT_FULL_ENV, None)
            check(sw_off and sw_def and sw_hand and pf_off and RB._preflight_full_default(),
                  "8f ISABI_EXACT_FIRST=off turns Phase 6 off whatever asks for it; on by default in drive only (and its "
                  "lead through the handoff); ISABI_PREFLIGHT_FULL=off brings back suites-only preflights")

            # 8g. A re-check that fails takes the ticket away, as any failed preflight does: that change waits for its
            # session, and nobody else waits for it.
            _clear_waiting()
            e8_g = _pf_join(S1, "s1", "ex 8g", "wt/ex-8g", {"js/ex8g_module.js": "// ex8g\n"})
            V.tick(int(RB.PASS_MAX_AGE_H * 3600) + 60)   # its passes ran out: the re-check runs the suites again

            def _fail_desktop_8g(unit: dict, log_p: pathlib.Path, env_d: dict, cwd_p: pathlib.Path) -> int:
                if unit.get("key") == "main:desktop":
                    log_p.write_text("8g desktop suite failed\n", encoding="utf-8")
                    return 1
                return fake_exec(unit, log_p, env_d, cwd_p)

            RB._lead_exec = _fail_desktop_8g
            try:
                st_8g, msg_8g = quiet(RB.ticket_entry, D, e8_g["id"], by="driver", recheck=True)
            finally:
                RB._lead_exec = fake_exec
            g8 = _e8(e8_g["id"])
            ok_8g = st_8g == "FAILED" and g8.get("state") == "waiting" and not g8.get("ticket") and bool(g8.get("ticketVoid"))
            check(ok_8g, "8g a re-check that fails takes the change's ticket away (it waits for its session, alone)"
                  + ("" if ok_8g else f" ({[st_8g, msg_8g[:200], g8.get('state'), bool(g8.get('ticket')), g8.get('ticketVoid')]})"))

            # 8h. Rule 2's own guard: trees that differ in more than the files main gained (here the shell number, asked
            # for with --version) get no pass copied, and the suites run again.
            _clear_waiting()
            e8_h = _pf_join(S2, "s2", "ex 8h", "wt/ex-8h", {"js/ex8h_module.js": "// ex8h\n"})
            _push_main8(S6.parent / "isabi-app", {"build/verify_ex8h_unlisted.mjs": "// another check nothing runs\n"}, "check only")
            V.tick()
            for repo_p in (D, D.parent / "isabi-app"):
                git(repo_p, "fetch", "-q", "origin")
            cur_8h = str(RB._version_plan(D, D.parent / "isabi-app")["floor"])
            maj, mnr, pat = (cur_8h.split(".") + ["0", "0", "0"])[:3]
            forced_8h = f"{maj}.{mnr}.{int(pat) + 7}"
            calls.clear()
            os.environ[RB._DRIVE_EXACT_FIRST_ENV] = "1"
            try:
                for repo_p in (D, D.parent / "isabi-app"):
                    git(repo_p, "fetch", "-q", "origin")
                st_8h, msg_8h = quiet(RB.lead, D, holder="driver", version=forced_8h)
            finally:
                os.environ.pop(RB._DRIVE_EXACT_FIRST_ENV, None)
            keys_8h = [k for k, _a in calls]
            rec_8h = _ship_rec8()
            ok_8h = (st_8h == "SHIPPED" and _e8(e8_h["id"]).get("state") == "shipped" and rec_8h.get("version") == forced_8h
                     and rec_8h.get("exactFirst") is True and "passesFrom" not in rec_8h and "main:desktop" in keys_8h)
            check(ok_8h, "8h trees that differ from the checked ones in more than main's new check (a shell number asked "
                         "for) get no pass copied: the suites run again"
                  + ("" if ok_8h else f" ({[st_8h, msg_8h[:200], rec_8h.get('version'), forced_8h, rec_8h.get('passesFrom'), keys_8h]})"))

            # 8i. The ready change clashes with main as it is now: it alone is left out, once, and the batch forms in line
            # order from the rest (no ready-first mark, nobody counted as passed over).
            _clear_waiting()
            os.environ[RB.PREFLIGHT_FULL_ENV] = "off"
            e8_i1 = _pf_join(S1, "s1", "ex 8i suites", "wt/ex-8i-suites", {"js/ex8i_a.js": "// ex8i a\n"})
            os.environ.pop(RB.PREFLIGHT_FULL_ENV, None)
            e8_i2 = _pf_join(S2, "s2", "ex 8i clash", "wt/ex-8i-clash",
                             {"js/ex8i_b.js": "// ex8i b\n", "build/verify_ex8i.mjs": "// the change's own check\n"})
            _push_main8(S6.parent / "isabi-app", {"build/verify_ex8i.mjs": "// main's own check of the same name\n"}, "check only")
            V.tick()
            ready_8i = _ready8(e8_i2["id"])
            st_8i, msg_8i = quiet(RB.drive, D, holder="driver", batches=1, wait_s=0, poll_s=1)
            rec_8i = _ship_rec8()
            i2 = _e8(e8_i2["id"])
            ok_8i = (ready_8i == "" and st_8i == "DONE" and i2.get("state") == "left_out" and not i2.get("gateFailed")
                     and _e8(e8_i1["id"]).get("state") == "shipped" and not rec_8i.get("exactFirst")
                     and not rec_8i.get("bypassedFull") and rec_8i.get("leftOut") == 1 and rec_8i.get("changes") == 1)
            check(ok_8i, "8i a ready change that clashes with main is left out once (a clash, not a failed gate), and the "
                         "batch forms in line order from the rest with no ready-first mark"
                  + ("" if ok_8i else f" ({[ready_8i, st_8i, msg_8i[:200], i2.get('state'), rec_8i.get('exactFirst'), rec_8i.get('bypassedFull'), rec_8i.get('leftOut')]})"))

            # 8j. Rule 1's barriers: never past a change the ready one has passed over MICRO_LANE_MAX_BYPASS times, past
            # the owner's --no-ticket change, or past one that touches a file it touches.
            _clear_waiting()
            app_d = D.parent / "isabi-app"

            def _pick8() -> str:
                for repo_p in (D, app_d):
                    git(repo_p, "fetch", "-q", "origin")
                fr = RB._hold_pick(D, app_d, RB._waiting(RB.read_line(D)))
                got = RB._select_exact_first(D, app_d, RB.read_line(D), fr, solo_ids=set(), own_ids=set())
                return got["cand"]["id"] if got else ""

            os.environ[RB.PREFLIGHT_FULL_ENV] = "off"
            e8_j1 = _pf_join(S1, "s1", "ex 8j suites", "wt/ex-8j-suites", {"js/ex8j_a.js": "// ex8j a\n"})
            os.environ.pop(RB.PREFLIGHT_FULL_ENV, None)
            e8_j2 = _pf_join(S2, "s2", "ex 8j full", "wt/ex-8j-full", {"js/ex8j_b.js": "// ex8j b\n"})
            pick_free = _pick8()
            RB._set_fields(S1, e8_j1["id"], {"scopedBypassCount": RB.MICRO_LANE_MAX_BYPASS})
            pick_starved = _pick8()
            t_j1 = dict(_e8(e8_j1["id"]).get("ticket") or {})
            RB._set_fields(S1, e8_j1["id"], {"scopedBypassCount": 0, "ticket": dict(t_j1, waived=True, why="owner's word")})
            pick_waived = _pick8()
            _clear_waiting()
            os.environ[RB.PREFLIGHT_FULL_ENV] = "off"
            _pf_join(S1, "s1", "ex 8j shared a", "wt/ex-8j-sh-a", {"js/ex8j_shared.js": "// shared a\n"})
            os.environ.pop(RB.PREFLIGHT_FULL_ENV, None)
            _pf_join(S2, "s2", "ex 8j shared b", "wt/ex-8j-sh-b", {"js/ex8j_shared.js": "// shared b\n"})
            pick_shared = _pick8()
            ok_8j = pick_free == e8_j2["id"] and pick_starved == "" and pick_waived == "" and pick_shared == ""
            check(ok_8j, "8j ready first never goes past a change passed over twice already, the owner's --no-ticket change, "
                         "or one that touches the same file"
                  + ("" if ok_8j else f" ({[pick_free, e8_j2['id'], pick_starved, pick_waived, pick_shared]})"))

            # 8k. ISABI_EXACT_FIRST=off: the line as before. A full ticket on this main behind a suites one ships with it
            # in one batch; no re-check is marked or started.
            _clear_waiting()
            os.environ[RB.EXACT_FIRST_ENV] = "off"
            spawned8k: list[str] = []
            RB._spawn_recheck = lambda cwd_p, eid, *, by: (spawned8k.append(eid), (True, "8k.log"))[1]
            try:
                e8_k1 = _pf_join(S1, "s1", "ex 8k suites", "wt/ex-8k-suites", {"js/ex8k_a.js": "// ex8k a\n"})
                V.feature(S2.parent / "isabi-app", "wt/ex-8k-full", {"js/ex8k_b.js": "// ex8k b\n"})
                V.tick()
                quiet(RB.preflight, S2, holder="s2", summary="ex 8k full", app_branch="wt/ex-8k-full", full=True)
                e8_k2 = quiet(RB.join, S2, holder="s2", summary="ex 8k full", app_branch="wt/ex-8k-full")
                V.tick()
                lvl_k1 = (_e8(e8_k1["id"]).get("ticket") or {}).get("level")
                st_8k, msg_8k = quiet(RB.drive, D, holder="driver", batches=1, wait_s=0, poll_s=1)
                rec_8k = _ship_rec8()
                k_marks = [_e8(x["id"]).get("recheck") for x in (e8_k1, e8_k2)]
            finally:
                RB._spawn_recheck = _stub_spawn8
                os.environ.pop(RB.EXACT_FIRST_ENV, None)
            ok_8k = (lvl_k1 == "suites" and st_8k == "DONE" and rec_8k.get("changes") == 2 and not rec_8k.get("exactFirst")
                     and not spawned8k and not any(k_marks))
            check(ok_8k, "8k ISABI_EXACT_FIRST=off: plain preflights run the suites only, and drive leads a full ticket and "
                         "a suites one together in line order, with no re-check marked or started"
                  + ("" if ok_8k else f" ({[lvl_k1, st_8k, msg_8k[:200], rec_8k.get('changes'), rec_8k.get('exactFirst'), spawned8k, k_marks]})"))

            # 8l. What rule 2's reach cannot see makes no change ready: a release script moved (it says how lead runs
            # each step), or a file that is not code or JSON (a check may read it without naming it).
            _clear_waiting()
            app_s2 = S2.parent / "isabi-app"
            e8_l1 = _pf_join(S2, "s2", "ex 8l script", "wt/ex-8l-script", {"js/ex8l_a.js": "// ex8l a\n"})
            _push_main8(S6, {"build/release_ex8.py": "# a release script\n"}, "release script")
            V.tick()
            ready_l1 = _ready8(e8_l1["id"])
            e8_l2 = _pf_join(S2, "s2", "ex 8l data", "wt/ex-8l-data", {"js/ex8l_b.js": "// ex8l b\n"})
            _push_main8(S6, {"build/ex8_budget.txt": "1\n"}, "a data file under build/")
            V.tick()
            ready_l2 = _ready8(e8_l2["id"])
            ok_8l = "release script" in ready_l1 and "without naming it" in ready_l2
            check(ok_8l, "8l a release script or a file that is not code or JSON moving on main makes no change ready"
                  + ("" if ok_8l else f" ({[ready_l1, ready_l2]})"))

            # 8m. A file a gate is handed as an argument is in its reach: main edits only that file, so that gate runs
            # again while the suites do not.
            _clear_waiting()
            _push_main8(S6.parent / "isabi-app", {"build/verify_ex8_other.mjs": "// handed to the runner\n"}, "check only")
            V.tick()
            gate_8m = "isabi-app: node build/verify_ex8_runner.mjs build/verify_ex8_other.mjs"
            e8_m = _pf_join(S2, "s2", "ex 8m", "wt/ex-8m",
                            {"js/ex8m_module.js": "// ex8m\n", "build/verify_ex8_runner.mjs": "// runs the file it is given\n"},
                            gates=[gate_8m])
            _push_main8(S6.parent / "isabi-app", {"build/verify_ex8_other.mjs": "// handed to the runner, stricter\n"}, "check only")
            V.tick()
            calls.clear()
            st_8m, msg_8m = quiet(RB.drive, D, holder="driver", batches=1, wait_s=0, poll_s=1)
            keys_8m = [k for k, _a in calls]
            pf_8m = _ship_rec8().get("passesFrom") or {}
            ok_8m = (st_8m == "DONE" and _e8(e8_m["id"]).get("state") == "shipped" and f"gates:{gate_8m}" in keys_8m
                     and not any(k.startswith("main:") for k in keys_8m) and int(pf_8m.get("rerunCount") or 0) >= 1)
            check(ok_8m, "8m a file a gate is handed as an argument counts as read by it: main edits only that file, the "
                         "gate runs again, the suites do not"
                  + ("" if ok_8m else f" ({[st_8m, msg_8m[:200], keys_8m, pf_8m, _ship_rec8().get('passesSkipped'), _ready8(e8_m['id']), (_e8(e8_m['id']).get('ticket') or {}).get('level')]})"))
            _clear_waiting()
            RB._spawn_recheck = real_spawn_rc
        finally:
            RB._lead_exec, RB._spawn_lead, RB._sleep, RB._mono = real_exec, real_spawn, real_sleep, real_mono
            shutil.rmtree(tmp, ignore_errors=True)
    finally:
        for k, v in saved_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    passed = sum(1 for ok, _ in V.RESULTS if ok)
    failed = sum(1 for ok, _ in V.RESULTS if not ok)
    print(f"\nverify_release_fast_track: {passed} passed, {failed} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
