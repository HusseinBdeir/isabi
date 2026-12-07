"""Gate: Deterministic diff-scoped fast track (release_scope.py, sync_app.py --scoped-fast-track, release_batch.py).

Offline: tests pure diff classification (positive + adversarial fail-closed cases), sync_app.py CLI/subsetting/telemetry,
and full bare-repo preflight -> join -> lead -> done + mixed-batch + pass-cache isolation + post-sweep behavior.

Run: python build/verify_release_fast_track.py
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
            V.NOW,
            V.LIVE,
            *V.IDENT,
        )
    }

    try:
        os.environ.pop(RS.FAST_TRACK_ENV, None)
        os.environ.pop(RB.FULL_GATES_ENV, None)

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
            and ("isabi-app", "build/verify_mobile_popovers.mjs", "node") in r_css["gates"],
            "1d shared css/app.css classifies scoped and includes proportions + table_craft + mobile_popovers",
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

            # Now line is idle -> run post-sweep for S1's pending entry
            calls.clear()
            V.tick()
            st_ps, _ = quiet(RB.post_sweep, D, if_idle=True)
            ps_keys = [c[0] for c in calls]
            s1_now = next(e for e in RB.read_line(S1) if e["id"] == shipped_e["id"])
            check(
                st_ps == "OK"
                and ps_keys == ["sync", "main:desktop", "main:mobile"]
                and (s1_now.get("postDeploySweep") or {}).get("state") == "ok",
                "4g post-sweep runs full sync + verify_mfg desktop + mobile when idle and marks entry ok",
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

            # Reset to pending -> post_sweep passes -> wait() now deletes settled entry
            RB._set_fields(S1, e_sw["id"], {"postDeploySweep": {"state": "pending"}})
            st_ps_ok, _ = quiet(RB.post_sweep, D, if_idle=True)
            st_w3, _ = quiet(RB.wait, S1, e_sw["id"], wait_s=0)
            cleared_after_ok = all(e["id"] != e_sw["id"] for e in RB.read_line(S1))
            check(
                st_w1 == "SHIPPED" and still_there_pending
                and st_w2 == "SHIPPED" and still_there_running
                and st_dry_orphan == "DRY" and e_sw["id"] in msg_dry_orphan
                and st_psf == "FAILED"
                and (sw_failed_entry.get("postDeploySweep") or {}).get("state") == "failed"
                and (sw_failed_entry.get("postDeploySweep") or {}).get("failedGate") == "sync"
                and "WARN: post-deploy full sweep failed" in st_buf.getvalue()
                and st_ps_ok == "OK" and st_w3 == "SHIPPED" and cleared_after_ok,
                "4m wait() retains pending/running sweeps, post_sweep failure surfaces WARN, orphaned running recovers, ok clears on wait()",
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
