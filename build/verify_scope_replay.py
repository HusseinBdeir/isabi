"""Gate: build/scope_replay.py (Phase 0 replay, hook-token & failure-cause reporting).

Offline: builds temporary bare/working git clones and synthetic log files in a temp folder.
Never reads or writes the live repositories or `~/.theo/*.log`.
Run: python build/verify_scope_replay.py
"""
from __future__ import annotations

import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile

sys.stdout.reconfigure(encoding="utf-8")
BUILD = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(BUILD))

from _fixture_git import fixture_command, configure_fixture  # noqa: E402

import scope_replay as SR  # noqa: E402

_FAILED = 0


def check(ok: bool, label: str, detail: str = "") -> None:
    global _FAILED
    if ok:
        print(f"[PASS] {label}")
    else:
        _FAILED += 1
        msg = f"[FAIL] {label}" + (f": {detail}" if detail else "")
        print(msg)


def _git(cwd: pathlib.Path, *args: str) -> str:
    proc = subprocess.run(
        ["git", "-C", str(cwd), *args],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=True,
    )
    return proc.stdout.strip()


def _write_lf(path: pathlib.Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(text.replace("\r\n", "\n").encode("utf-8"))


def _commit_branch_merge(
    repo: pathlib.Path,
    branch: str,
    files: dict[str, str],
    merge_subject: str,
    ts_iso: str,
) -> None:
    env = {
        **os.environ,
        "GIT_AUTHOR_DATE": ts_iso,
        "GIT_COMMITTER_DATE": ts_iso,
    }
    subprocess.run(["git", "-C", str(repo), "checkout", "-b", branch], check=True, capture_output=True)
    for rel, body in files.items():
        _write_lf(repo / rel, body)
    subprocess.run(["git", "-C", str(repo), "add", "-A"], check=True, capture_output=True)
    subprocess.run(
        ["git", "-C", str(repo), "commit", "-m", f"work on {branch}"],
        check=True,
        capture_output=True,
        env=env,
    )
    subprocess.run(["git", "-C", str(repo), "checkout", "main"], check=True, capture_output=True)
    subprocess.run(
        ["git", "-C", str(repo), "merge", "--no-ff", branch, "-m", merge_subject],
        check=True,
        capture_output=True,
        env=env,
    )
    subprocess.run(["git", "-C", str(repo), "branch", "-D", branch], check=True, capture_output=True)


def main() -> int:
    # 1. CLI --help check
    help_proc = subprocess.run(
        [sys.executable, str(BUILD / "scope_replay.py"), "--help"],
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    check(
        help_proc.returncode == 0
        and "--app-repo" in help_proc.stdout
        and "--site-repo" in help_proc.stdout
        and "--limit" in help_proc.stdout
        and "--dry" in help_proc.stdout,
        "1 scope_replay.py --help exits 0 with expected flags",
        help_proc.stderr,
    )

    tmp = pathlib.Path(tempfile.mkdtemp(prefix="isabi-scope-replay-test-"))
    try:
        app_repo = tmp / "isabi-app"
        site_repo = tmp / "isabi"
        app_repo.mkdir()
        site_repo.mkdir()
        for r in (app_repo, site_repo):
            _git(r, *fixture_command("init", r), "-b", "main")
            configure_fixture(r)
            _git(r, "config", "user.name", "Test")
            _git(r, "config", "user.email", "test@isabi.local")
            _git(r, "config", "core.autocrlf", "false")

        base_app_js = (
            "(function(){\n"
            "function _trd_calc_margin(cost, price) {\n"
            "  return price - cost;\n"
            "}\n"
            "function _render_banner(label) {\n"
            "  return `<div class=\"banner-card\"><span class=\"btn-save\" data-action=\"save\">${label}</span></div>`;\n"
            "}\n"
            "function _sync_bootstrap() {\n"
            "  return true;\n"
            "}\n"
            "})();\n"
        )
        base_hooks_js = (
            "document.querySelector('.btn-save');\n"
            "document.getElementById('panel-main');\n"
            "el.classList.toggle('is-active');\n"
            "btn.dataset.rowId = '1';\n"
            "document.querySelector('[data-action=\"save\"]');\n"
            "document.getElementById(`row-${id}`);\n"
        )
        _write_lf(app_repo / "js/app.js", base_app_js)
        _write_lf(app_repo / "js/ui_hooks.js", base_hooks_js)
        _write_lf(app_repo / "css/app.css", ".banner-card { color: #111; }\n")
        _write_lf(app_repo / "index.html", "<html><body><div id=\"panel-main\"></div><script src=\"js/app.js?v=1.0.0\"></script></body></html>\n")
        _git(app_repo, "add", "-A")
        _git(app_repo, "commit", "-m", "init app", "--date", "2026-12-01T00:00:00Z")

        _write_lf(site_repo / "build/sync_app.py", 'RELEASE_GATES = [\n    ("isabi-app", "build/verify_trd.mjs", "node"),\n    ("isabi", "build/verify_scope_replay.py", "python"),\n]\n')
        _write_lf(site_repo / "functions/_lib/d1_store.js", "export function queryRows() { return 1; }\n")
        _write_lf(site_repo / "app/sw.js", "const APP_VERSION = '19.6.500';\n")
        _write_lf(site_repo / "app/index.html", "<html><body><div id=\"panel-main\"></div></body></html>\n")
        _write_lf(site_repo / "app/js/app.aaa111.js", "console.log(1);\n")
        _git(site_repo, "add", "-A")
        _git(site_repo, "commit", "-m", "init site", "--date", "2026-12-01T00:00:00Z")

        # Case A: Strict Cosmetic (paired app + site): non-hooked class 'shadow-soft' added + CSS tweak + sw bump
        _commit_branch_merge(
            app_repo, "wt/cosmetic-a",
            {
                "css/app.css": ".banner-card { color: #222; border-radius: 6px; }\n",
                "js/app.js": base_app_js.replace('class="banner-card"', 'class="banner-card shadow-soft"'),
            },
            "batch: Cosmetic shadow card polish (agy-aaa111 (cosmetic-a); wt/cosmetic-a 1111111)",
            "2026-12-02T10:00:00Z",
        )
        _commit_branch_merge(
            site_repo, "wt/cosmetic-a-site",
            {
                "app/sw.js": "const APP_VERSION = '19.6.501';\n",
                "app/css/app.222bbb.css": ".banner-card{color:#222}\n",
            },
            "batch: Cosmetic shadow card polish (agy-aaa111 (cosmetic-a); wt/cosmetic-a-site 2222222)",
            "2026-12-02T10:00:05Z",
        )

        # Case B: Visual edit blocked by hook/tag (Cross-industry visual) - touches hooked class .btn-save + tag change
        cur_app = (app_repo / "js/app.js").read_text(encoding="utf-8")
        _commit_branch_merge(
            app_repo, "wt/cross-vis-b",
            {
                "js/app.js": cur_app.replace('<span class="btn-save"', '<button class="btn-save-v2"'),
            },
            "batch: Cross visual button chrome swap (agy-bbb222 (cross-vis-b); wt/cross-vis-b 3333333)",
            "2026-12-03T10:00:00Z",
        )

        # Case C: One industry (Trading function logic edit)
        cur_app = (app_repo / "js/app.js").read_text(encoding="utf-8")
        _commit_branch_merge(
            app_repo, "wt/trd-c",
            {
                "js/app.js": cur_app.replace("return price - cost;", "return (price - cost) * 1.11;"),
            },
            "batch: Trading margin VAT factor (agy-ccc333 (trd-c); wt/trd-c 4444444)",
            "2026-12-04T10:00:00Z",
        )

        # Case D: Shared core (d1_store + core symbol)
        _commit_branch_merge(
            site_repo, "wt/core-d",
            {
                "functions/_lib/d1_store.js": "export function queryRows() { return 2; }\n",
                "app/sw.js": "const APP_VERSION = '19.6.502';\n",
                "app/js/app.ccc333.js": "console.log(2);\n",
            },
            "batch: Core D1 query fix (agy-ddd444 (core-d); wt/core-d 5555555)",
            "2026-12-05T10:00:00Z",
        )

        # Synthetic batches, driver, and lead logs covering all 4 failure causes
        batch_log = tmp / "batches.log"
        driver_log = tmp / "driver.log"
        lead_dir = site_repo / ".git" / "isabi-release-lead-logs"
        lead_dir.mkdir(parents=True, exist_ok=True)
        (lead_dir / "lead-1.log").write_text("lockId=L-single\nentry failed own gate\n", encoding="utf-8")

        log_rows = [
            {"at": "2026-12-02T09:50:00Z", "event": "failed", "of": "19.6.501", "lockId": "L-time", "step": "sync", "key": "sync", "note": "exit -9 (over its time limit)", "secs": 605.0, "inBatch": 2, "ids": ["E1", "E2"]},
            {"at": "2026-12-02T10:00:00Z", "atDay": "2026-12-02", "version": "19.6.501", "secs": {"sync": 800.0}, "totalSecs": 900.0, "changes": 2, "ids": ["E1", "E2"]},
            {"at": "2026-12-03T09:50:00Z", "event": "failed", "of": "19.6.502", "lockId": "L-flake", "step": "main", "key": "main:desktop", "note": "exit 1", "secs": 300.0, "inBatch": 2, "ids": ["E3", "E4"]},
            {"at": "2026-12-03T10:05:00Z", "version": "19.6.502", "lockId": "L-flake", "secs": {"sync": 400.0}, "totalSecs": 500.0, "changes": 2, "ids": ["E3", "E4"]},
            {"at": "2026-12-04T09:50:00Z", "event": "failed", "of": "19.6.503", "lockId": "L-single", "step": "sync", "key": "sync", "note": "exit 1", "secs": 180.0, "inBatch": 1, "ids": ["E5"]},
            {"at": "2026-12-05T09:50:00Z", "event": "failed", "of": "19.6.504", "lockId": "L-pair", "step": "main", "key": "main:desktop", "note": "exit 1", "secs": 400.0, "inBatch": 2, "ids": ["E6", "E7"]},
            {"at": "2026-12-05T09:52:00Z", "event": "set_aside", "of": "19.6.504", "lockId": "L-pair", "ids": ["E7"]},
            {"at": "2026-12-05T09:55:00Z", "event": "cleared", "of": "19.6.504", "lockId": "L-pair", "ids": ["E7"]},
            {"at": "2026-12-05T10:05:00Z", "version": "19.6.505", "secs": {"sync": 500.0}, "totalSecs": 650.0, "changes": 1, "ids": ["E6"]},
        ]
        _write_lf(batch_log, "\n".join(json.dumps(r) for r in log_rows) + "\n")
        _write_lf(driver_log, "2026-12-02T09:49:00Z gate sync timed out\n2026-12-04T09:49:00Z L-single failed\n")

        # 2. Hook index check
        hidx = SR.build_hook_token_index(app_repo, site_repo, "main")
        check(
            "btn-save" in hidx["classes"]
            and "is-active" in hidx["classes"]
            and "panel-main" in hidx["ids"]
            and "data-row-id" in hidx["dataAttrs"]
            and "data-action" in hidx["dataAttrs"]
            and "row-" in hidx["prefixes"],
            "2 build_hook_token_index captures class, id, dataset, selector, and dynamic prefix",
            str(hidx),
        )

        # 3. Pair + replay + buckets
        summary = SR.run_replay(app_repo, site_repo, "main", 20, batch_log, driver_log, workers=1)
        rep = summary["replay"]
        check(
            rep["totalUnits"] == 4 and rep["pairCounts"].get("app+site") == 1,
            "3 walk_and_pair_batch_merges returns all 4 units and pairs app+site",
            str(rep["pairCounts"]),
        )

        by_title = {u["title"]: u for u in rep["units"]}
        u_cos = by_title["batch: Cosmetic shadow card polish"]
        u_vis = by_title["batch: Cross visual button chrome swap"]
        u_trd = by_title["batch: Trading margin VAT factor"]
        u_core = by_title["batch: Core D1 query fix"]
        check(
            u_cos["bucket"] == SR.BUCKET_COSMETIC and u_cos["strictCosmetic"] is True,
            "4a strict Revision 2 markup + CSS classifies as Cosmetic",
            str(u_cos),
        )
        check(
            u_vis["bucket"] == SR.BUCKET_CROSS_VISUAL and u_vis["strictCosmetic"] is False and u_vis["blockedFromCosmetic"] is True,
            "4b hooked/tag markup change is blocked from Cosmetic -> Cross-industry visual",
            str(u_vis),
        )
        check(
            u_trd["bucket"] == SR.BUCKET_ONE_INDUSTRY and u_trd["industries"] == ["Trading"],
            "4c isolated Trading js/app.js edit classifies as One industry",
            str(u_trd),
        )
        check(
            u_core["bucket"] == SR.BUCKET_SHARED_CORE and len(rep["topFullReasons"]) >= 1,
            "4d core D1 store change classifies as Shared core and populates topFullReasons",
            str(u_core),
        )

        # 5. Failure causes
        causes = summary["failures"]["byCause"]
        check(
            causes[SR.CAUSE_TIMEOUT]["count"] == 1
            and causes[SR.CAUSE_FLAKE]["count"] == 1
            and causes[SR.CAUSE_SINGLE]["count"] == 1
            and causes[SR.CAUSE_PAIR]["count"] == 1
            and summary["failures"]["totalFailedEvents"] == 4,
            "5 analyze_failed_events classifies Time limit, Flake, Single fault, and Pair interaction",
            str(causes),
        )

        # 6. Releases per day + wire bytes
        rel = summary["releases"]
        check(
            rel["shippedTotal"] == 3 and len(rel["wireSamples"]) >= 2 and rel["wireSamples"][0]["totalGzBytes"] > 0,
            "6 analyze_releases_and_wire_bytes counts daily shipped releases and gzip wire bytes",
            str(rel),
        )

        # 7. --dry creates no output files + clean Markdown lint
        dry_md = tmp / "should_not_exist.md"
        rc_dry = SR.main([
            "--app-repo", str(app_repo), "--site-repo", str(site_repo),
            "--ref", "main", "--batch-log", str(batch_log), "--driver-log", str(driver_log),
            "--workers", "1", "--report-out", str(dry_md), "--dry",
        ])
        check(rc_dry == 0 and not dry_md.exists(), "7a --dry prints JSON without writing report file")

        out_md = tmp / "report.md"
        out_json = tmp / "report.json"
        rc_real = SR.main([
            "--app-repo", str(app_repo), "--site-repo", str(site_repo),
            "--ref", "main", "--batch-log", str(batch_log), "--driver-log", str(driver_log),
            "--workers", "1", "--report-out", str(out_md), "--json-out", str(out_json),
        ])
        md_txt = out_md.read_text(encoding="utf-8") if out_md.exists() else ""
        check(
            rc_real == 0
            and out_json.exists()
            and "\u2014" not in md_txt
            and "\u2192" not in md_txt
            and not re.search(r"\bT[0-3]\b", md_txt)
            and all(len(ln.encode("utf-8")) < 2500 for ln in md_txt.splitlines()),
            "7b generated Markdown & JSON have 0 em-dashes, 0 arrows, 0 T0..T3, all lines < 2500 B",
        )
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

    print(f"\nverify_scope_replay: {'OK' if _FAILED == 0 else str(_FAILED) + ' FAILED'}")
    return 1 if _FAILED else 0


if __name__ == "__main__":
    raise SystemExit(main())
