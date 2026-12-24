#!/usr/bin/env python3
"""Offline release gate verifying `gate_manifest.json`, `gate_manifest.py`, and `_gate_scope.mjs` parity."""
from __future__ import annotations

import os
import pathlib
import sys

BUILD_DIR = pathlib.Path(__file__).resolve().parent
ISABI_ROOT = BUILD_DIR.parent
if str(BUILD_DIR) not in sys.path:
    sys.path.insert(0, str(BUILD_DIR))

import gate_manifest as GM  # noqa: E402
import sync_app  # noqa: E402


def _resolve_app_root() -> pathlib.Path | None:
    env_app = (os.environ.get("ISABI_APP_SRC") or "").strip()
    candidates = [pathlib.Path(env_app)] if env_app else []
    candidates.append(ISABI_ROOT.parent / "isabi-app")
    for c in candidates:
        if (c / "build").is_dir() and (c / "js").is_dir():
            return c
    return None


def main(argv: list[str] | None = None) -> int:
    strict_complete = "--strict-complete" in (argv or sys.argv[1:])
    passed = 0
    failed = 0

    def check(ok: bool, name: str, detail: str = "") -> None:
        nonlocal passed, failed
        if ok:
            passed += 1
        else:
            failed += 1
            print(f"FAIL  {name}: {detail}", file=sys.stderr)

    manifest = GM.load_gate_manifest()
    app_root = _resolve_app_root()
    errors, infos = GM.validate_manifest(
        manifest,
        isabi_root=ISABI_ROOT,
        app_root=app_root,
        release_gates=sync_app.RELEASE_GATES,
    )
    for note in infos:
        print(note)
    check(not errors, "manifest validation & parity", "; ".join(errors))
    if strict_complete:
        check(not infos, "all RELEASE_GATES explicitly listed in gate_manifest.json", "; ".join(infos))

    import release_scope
    for name in ("branches", "comparison", "delivery", "explorer"):
        gate = ("isabi-app", f"build/verify_bazooka_{name}.mjs", "node")
        key = "/".join(gate[:2])
        kind = "browser" if name == "explorer" else "unit"
        check(sync_app.RELEASE_GATES.count(gate) == release_scope._CLIENT_PORTAL_GATES.count(gate) == 1
              and manifest["gates"].get(key, {}).get("kind") == kind, f"{name} in both portal routes as {kind}")

    # Site-only CI has no app source to classify. Both lists and the manifest are still checked above.
    if app_root is not None:
        check(sync_app._gate_tier("isabi-app", "build/verify_bazooka_explorer.mjs") == "light_browser",
              "Explorer uses a light browser seat")

    # Core suites must be present and support filtering cleanly
    for suite_key in (
        "isabi-app/build/verify_mfg.mjs",
        "isabi-app/build/verify_speed_budget.mjs",
        "isabi/build/verify_live_parity.mjs",
    ):
        ent = GM.gate_manifest_entry(suite_key, manifest)
        check(not ent.get("implicitAll") and ent.get("supportsFilter") is True, f"suite {suite_key} supportsFilter", repr(ent))

    # Missing/unlisted gate MUST fail closed to covers='all', views='all'
    missing = GM.gate_manifest_entry("isabi-app/build/verify_unlisted_peer_gate.mjs", manifest)
    check(
        missing.get("covers") == "all" and missing.get("views") == "all" and missing.get("implicitAll") is True,
        "unlisted gate fails closed to all/all",
        repr(missing),
    )

    # Footprint matching invariants
    check(GM.gate_matches_footprint("isabi/build/verify_client_portal_edge.mjs", ["hsp"], ["hsp_pos"], manifest), "client portal matches narrow hsp")
    check(GM.gate_matches_footprint("isabi-app/build/verify_billing_phase4.mjs", ["re"], ["re_leases"], manifest), "billing matches narrow re")
    check(GM.gate_matches_footprint("isabi-app/build/verify_hsp_pos_phase1.mjs", ["hsp"], ["hsp_pos"], manifest), "hsp_pos gate matches hsp")
    check(not GM.gate_matches_footprint("isabi-app/build/verify_hsp_pos_phase1.mjs", ["trd"], "all", manifest), "hsp_pos gate skips trd")
    check(not GM.gate_matches_footprint("isabi-app/build/verify_official_books_phase_b.mjs", ["mfg"], "all", manifest), "phase_b skips mfg-only")
    check(GM.gate_matches_footprint("isabi-app/build/verify_official_books_phase_b.mjs", ["hld"], "all", manifest), "phase_b matches hld")
    check(GM.gate_matches_footprint("isabi-app/build/verify_unlisted_peer_gate.mjs", ["ins"], ["ins_claims"], manifest), "unlisted gate always matches")
    # Empty sets, scalars, unknown tokens, and uppercase/# prefixes must fail closed (never skip a narrow gate!)
    check(GM.gate_matches_footprint("isabi-app/build/verify_hsp_pos_phase1.mjs", [], "all", manifest), "empty industries fails closed")
    check(GM.gate_matches_footprint("isabi-app/build/verify_hsp_pos_phase1.mjs", ["hsp"], [], manifest), "empty views fails closed")
    check(GM.gate_matches_footprint("isabi-app/build/verify_hsp_pos_phase1.mjs", ["bogus"], "all", manifest), "unknown industry fails closed")
    check(not GM.gate_matches_footprint("isabi-app/build/verify_hsp_pos_phase1.mjs", ["TRD"], "all", manifest), "uppercase industry normalizes")
    check(GM.gate_matches_footprint("isabi-app/build/verify_hsp_pos_phase1.mjs", ["hsp"], "#hsp_pos", manifest), "scalar #view normalizes")
    check(GM.normalize_gate_key(r"C:\tmp\isabi-app-parent\mfg-web", "build/foo.py") == "isabi-app/build/foo.py", "normalize_gate_key handles mfg-web")
    check(GM.normalize_gate_key(r"C:\tmp\isabi-app-parent\isabi", "build/foo.py") == "isabi/build/foo.py", "normalize_gate_key ignores parent folder name")

    # Verify SEED_RELEASE_GATES & POST_SYNC_ONLY_GATES are all present in manifest
    all_sec_keys = [GM.normalize_gate_key(x[0], x[1]) for x in list(sync_app.SEED_RELEASE_GATES) + list(sync_app.POST_SYNC_ONLY_GATES)]
    check(all(k in manifest["gates"] for k in all_sec_keys), "SEED_RELEASE_GATES and POST_SYNC_ONLY_GATES covered", str([k for k in all_sec_keys if k not in manifest["gates"]]))

    # Also test manifest behavior when supportsFilter invariant is validated on synthetic bad Client Portal entry
    bad_cp = {
        "schemaVersion": 1,
        "industries": list(GM.ALL_INDUSTRIES),
        "gates": {
            "isabi/build/verify_client_portal_edge.mjs": {
                "covers": ["hsp"],
                "views": "all",
                "kind": "edge",
                "costSecs": 1.0,
                "supportsFilter": False,
            }
        },
        "suites": {"isabi/build/verify_live_parity.mjs": manifest["suites"]["isabi/build/verify_live_parity.mjs"]},
    }
    bad_errs, _ = GM.validate_manifest(bad_cp, isabi_root=ISABI_ROOT, app_root=app_root)
    check(any("Plan s.9" in e for e in bad_errs), "Client Portal narrow covers rejected by validator", repr(bad_errs))

    if failed:
        print(f"FAIL  {passed}/{passed + failed} verify_gate_manifest checks passed")
        return 1
    print(f"PASS  {passed}/{passed} verify_gate_manifest checks passed ({len(manifest['gates'])} gates, {len(manifest['suites'])} suites)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
