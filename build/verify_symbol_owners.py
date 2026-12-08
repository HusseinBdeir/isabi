"""Gate: the symbol-ownership snapshots are fresh and the builder still reads js/app.js (Release Lanes Phase 1, 4.3).

1. build/app_symbol_owners.json and build/app_markup_index.json were written by this builder: their builderVersion
   and builderHash match build/app_symbol_owners.py. After any edit of the builder, run
   `python build/app_symbol_owners.py --write` and commit both files.
2. Rebuilt from the isabi-app and isabi commits they pin, both snapshots come out byte for byte the same (the
   builder is deterministic and the files were not edited by hand). Skipped with a note when the sibling isabi-app
   checkout or a pinned commit is not here (CI checks out isabi only).
3. Fresh for HEAD: the builder reads the js/app.js of the isabi-app checkout next to this repo without a note (the
   HUB_CATALOG, INDUSTRY_SIDEBAR_SPEC and the view dispatcher still have the shape it reads), every industry owns
   at least one declaration, and every view the dispatcher renders maps to an industry. A refactor that breaks this
   is safe (everything reads as core), but it silently ends the fast lanes, so it fails here until the builder is
   taught the new shape.

Run: python build/verify_symbol_owners.py
"""
from __future__ import annotations

import json
import os
import sys
import time
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
BUILD = Path(__file__).resolve().parent
sys.path.insert(0, str(BUILD))

import app_symbol_owners as ASO  # noqa: E402

FAILS: list[str] = []
PASSES = 0


def check(ok: bool, label: str) -> None:
    global PASSES
    if ok:
        PASSES += 1
        print(f"  OK   {label}")
    else:
        FAILS.append(label)
        print(f"  FAIL {label}")


def _meta(path: Path) -> dict | None:
    try:
        return json.loads(path.read_text(encoding="utf-8")).get("meta")
    except (OSError, ValueError):
        return None


def check_snapshots_fresh(app_repo: Path) -> tuple[bool, str]:
    """(ok, message) for checks 1 and 2 (used by `app_symbol_owners.py --check` too)."""
    msgs: list[str] = []
    ok = True
    metas = {p.name: _meta(p) for p in (ASO.SNAPSHOT_OWNERS, ASO.SNAPSHOT_MARKUP)}
    for name, m in metas.items():
        if not m:
            return False, f"{name} missing or not JSON: run python build/app_symbol_owners.py --write"
        if m.get("builderVersion") != ASO.BUILDER_VERSION or m.get("builderHash") != ASO._builder_hash():
            return False, (f"{name} was written by another version of app_symbol_owners.py "
                           f"(builder {m.get('builderHash')} vs {ASO._builder_hash()}): run python build/app_symbol_owners.py --write")
    m = metas[ASO.SNAPSHOT_OWNERS.name] or {}
    if metas[ASO.SNAPSHOT_MARKUP.name] != m:
        return False, "the two snapshots pin different inputs: run python build/app_symbol_owners.py --write"
    app_c, site_c = str(m.get("appCommit") or ""), str(m.get("siteCommit") or "")
    if not app_repo.is_dir():
        return True, f"builder hash matches; rebuild skipped (no isabi-app checkout at {app_repo})"
    if not ASO.resolve_commit(app_repo, app_c) or not ASO.resolve_commit(BUILD.parent, site_c):
        return True, f"builder hash matches; rebuild skipped (pinned commits {app_c[:10]} / {site_c[:10]} not in this clone)"
    owners_doc, markup_doc, _an = ASO.build_snapshots(app_repo, app_c, BUILD.parent, site_c)
    for path, doc in ((ASO.SNAPSHOT_OWNERS, owners_doc), (ASO.SNAPSHOT_MARKUP, markup_doc)):
        if path.read_text(encoding="utf-8") != doc:
            ok = False
            msgs.append(f"{path.name} differs from a rebuild of its pinned commits: run python build/app_symbol_owners.py --write")
    if ok:
        msgs.append(f"both snapshots rebuild byte for byte from isabi-app {app_c[:10]} and isabi {site_c[:10]}")
    return ok, "; ".join(msgs)


def main() -> int:
    t0 = time.time()
    app_repo = Path(os.environ.get("ISABI_APP_SRC") or (BUILD.parent.parent / "isabi-app"))
    print("1-2. snapshots")
    ok, msg = check_snapshots_fresh(app_repo)
    check(ok, msg)

    import release_scope as RS
    strict = RS.tiers_mode() == "on"
    print(f"3. the builder reads today's js/app.js ({'must hold: ISABI_TIERS=on' if strict else 'notes only while nothing routes on it'})")

    def check3(ok: bool, label: str) -> None:
        if strict or ok:
            check(ok, label)
        else:
            print(f"  NOTE {label} (would fail once ISABI_TIERS=on: teach app_symbol_owners.py the new shape)")

    real = app_repo / "js" / "app.js"
    if not real.is_file():
        print(f"  NOTE no isabi-app checkout at {app_repo}: check 3 skipped")
    else:
        an = ASO.analyze_app_js(real.read_bytes())
        check3(bool(an.get("ok")), f"3a js/app.js reads as one IIFE of statements ({an.get('why', 'ok')})")
        if an.get("ok"):
            check3(not an["notes"], f"3b no degraded reading: {an['notes'] or 'catalog, sidebar spec and dispatcher read'}")
            owned: dict[str, int] = {}
            for v in an["symbols"].values():
                if v["owners"] != ASO.ALL and len(v["owners"]) == 1:
                    owned[v["owners"][0]] = owned.get(v["owners"][0], 0) + 1
            check3(all(owned.get(i, 0) >= 1 for i in ASO.INDUSTRIES), f"3c every industry owns a declaration ({owned})")
            dv = an["dispatchViews"]
            check3(len(dv) >= 60, f"3d the dispatcher renders {len(dv)} views")
            vi = an["viewIndustry"]
            bad = [v for v in dv if next((p for p, _i in ASO.VIEW_PREFIX_INDUSTRY if v.startswith(p)), None)
                   and ASO.views_industries([v], vi) == ASO.ALL]
            check3(not bad, f"3e every sibling-prefixed view maps to its industry ({bad[:5] or 'all do'})")
            mfg_views = sorted(v for v, i in vi.items() if i == "mfg")
            check3(len(mfg_views) >= 5, f"3f Manufacturing has its own views ({len(mfg_views)}: {', '.join(mfg_views[:8])})")
            sym = an["symbols"]
            core_render = [n for n in ("renderHospitalityRevenue", "renderTradingSales", "renderRealEstateLeases",
                                       "renderHoldingLoans", "renderInsurancePolicies", "renderSales")
                           if n in sym and sym[n]["owners"] == ASO.ALL]
            check3(not core_render, f"3g the industry screens are their industry's ({core_render or 'all six are'})")
    print(f"\n{PASSES} passed, {len(FAILS)} failed, {time.time() - t0:.1f}s")
    if FAILS:
        print("FAILED:\n  " + "\n  ".join(FAILS))
        return 1
    print("GATE: PASS")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
