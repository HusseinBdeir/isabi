#!/usr/bin/env python3
"""ISABI Release Lanes Phase 3: deterministic tier execution plans (`cosmetic | local | propagation | shared`).

Reads a Phase 1 `footprint` (`classify_diff_blobs` output) together with Phase 2
`gate_manifest.json`, and decides:
  - which `RELEASE_GATES` must run;
  - what `ISABI_GATE_INDUSTRIES` / `ISABI_GATE_VIEWS` environment filters apply;
  - which main browser suites and `verify_speed_budget.mjs` mode run.

Modes (`ISABI_TIERS`, read from `release_scope.tiers_setting()`):
  off    : byte-for-byte pre-Phase-3 pipeline; returns an unfiltered `shared` plan.
  shadow : Phase 3 default; logs the computed tier plan and detects any missed
           non-flake failure while running today's full/scoped gate set untouched.
  on     : activates tier subsetting and `ISABI_GATE_*` filters for all three narrow tiers.
  a list : (Phase 5, owner D4 2026-12-10) e.g. `cosmetic`: only the listed tiers route; a plan
           for any other narrow tier says `mode: shadow` and its batch runs everything.

Every error, unknown industry/view, empty selection, or forbidden narrow path
(schema, seed, persisted state, SW, migrations, deletions, renames) fails closed
to `shared` (`Shared core`), running the full suite unchanged.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import json
import os
import pathlib
import re
import socket
from typing import Any

import gate_manifest as GM
import release_scope as RS

BUILD_ROOT = pathlib.Path(__file__).resolve().parent
SHADOW_LOG_ENV = "ISABI_TIER_SHADOW_LOG"
DEFAULT_SHADOW_LOG = pathlib.Path.home() / ".theo" / "isabi-tier-shadow.jsonl"
BATCH_LOG_ENV = "ISABI_RELEASE_BATCH_LOG"   # release_batch.BATCH_LOG_ENV (not imported: release_batch imports this module)

TIER_DISPLAY_NAMES: dict[str, str] = {
    "cosmetic": "Cosmetic",
    "local": "One industry",
    "propagation": "Cross-industry visual",
    "shared": "Shared core",
}

ALL_INDUSTRIES: tuple[str, ...] = GM.ALL_INDUSTRIES

# Default company scope for `verify_speed_budget.mjs --fast-verify=<view>@<scope>` when
# only industry is known. Multi-company scopes ensure group/industry context loads cleanly.
_INDUSTRY_SPEED_SCOPE: dict[str, str] = {
    "mfg": "manufacturing-group",
    "hsp": "industry:Hospitality & Resorts",
    "trd": "industry:Automotive & Heavy Trading",
    "re": "industry:Real Estate & Property",
    "hld": "bdeirholding",
    "ins": "insurance",
}

# Visual / layout / i18n / CSS regression browser gates included in Cosmetic (T0) & Propagation (T2).
# Every entry must exist in `sync_app.RELEASE_GATES | sync_app.POST_SYNC_ONLY_GATES` (`main:boot` runs `verify_boot_saved_scope.mjs`).
COSMETIC_VISUAL_GATES: frozenset[str] = frozenset({
    "isabi-app/build/verify_page_proportions.mjs",
    "isabi-app/build/verify_toggle_groups.mjs",
    "isabi-app/build/verify_form_craft.mjs",
    "isabi-app/build/verify_form_proportions.mjs",
    "isabi-app/build/verify_table_craft.mjs",
    "isabi-app/build/verify_company_switch.mjs",
    "isabi-app/build/verify_mobile_popovers.mjs",
    "isabi-app/build/verify_desktop_idle_autolock.mjs",
    # sidebar rail: a CSS or i18n change is what cuts hub names beside the pills (EN/AR/FR x 6 industries)
    "isabi-app/build/verify_sidebar_subtab_opt.mjs",
    "isabi/build/verify_pwa_ios_contract.py",
})

# Static / bundle / tooling unit gates included across narrow tiers when relevant.
ALWAYS_NARROW_UNIT_GATES: frozenset[str] = frozenset({
    "isabi/build/verify_deployed_shell.py",
    "isabi/build/verify_min_shell_parity.py",
    "isabi/build/verify_bundle_minify_and_i18n.py",
    "isabi/build/verify_pwa_ios_contract.py",
    "isabi/build/verify_release_fast_track.py",
    "isabi/build/verify_release_tiers.py",
    "isabi/build/verify_gate_manifest.py",
    "isabi-app/build/verify_gate_scope.mjs",
    # Narrow batches still run their light gates through the warm Edge pool: its real-Edge isolation checks must run
    # with them (an Edge auto-update can break isolation with no code change), not wait for the next Shared core.
    "isabi/build/verify_edge_pool.py",
})

# Safety net (Plan 4.5 Rule 5): T0..T2 NEVER carry schema, seed, migrations, worker, or persisted-state paths.
_FORBIDDEN_NARROW_PATH_RE = re.compile(
    r"(?:^|/)(?:"
    r"server\.py$|data/|migrations/|functions/|sw\.js$|manifest\.json$|"
    r"(?:js/)?seed_[^/]+\.(?:json|js)$|"
    r"build/(?:sync_app|release_batch|release_lock|release_scope|release_tiers|gate_manifest|app_symbol_owners|shell_versions|stage_pages_bundle|release_data_only|pack_seed_parts|seed_parts_[^/]+|deploy_cloudflare|seed_from_[^/]+)\.(?:py|mjs|js|json)$|"
    r"build/_gate_scope\.mjs$|build/verify_(?:mfg|speed_budget|boot_saved_scope|live_parity)\.(?:mjs|py)$|"
    r"schema[^/]*\.(?:sql|py|json)$"
    r")",
    re.I,
)

# Gates that always execute regardless of tier (STATIC_GATES + audit_i18n.py); never count as tierMiss.
_ALWAYS_STATIC_GATES: frozenset[str] = frozenset({
    "isabi-app/build/audit_i18n.py",
    "isabi-app/build/verify_gate_theme_switch.py",
    "isabi-app/build/verify_form_craft.mjs",
    "isabi-app/build/verify_public_names.py",
    "isabi/build/verify_period_close_routes.py",
    "isabi/build/verify_deploy_preflight.py",
})

_VIEW_TO_IND_CACHE: dict[str, str] | None = None


def _view_industry_map() -> dict[str, str]:
    global _VIEW_TO_IND_CACHE
    if _VIEW_TO_IND_CACHE is not None:
        return _VIEW_TO_IND_CACHE
    out: dict[str, str] = {}
    gs_path = BUILD_ROOT / "_gate_scope.mjs"
    if gs_path.is_file():
        txt = gs_path.read_text(encoding="utf-8", errors="replace")
        m = re.search(r"export const VIEW_TO_INDUSTRY = Object\.freeze\(\{([\s\S]*?)\}\);", txt)
        if m:
            for k, v in re.findall(r"([a-z0-9_]+)\s*:\s*'([a-z]+)'", m.group(1)):
                out[k] = v
    _VIEW_TO_IND_CACHE = out
    return out


def _industry_for_view(view_id: str) -> str:
    clean = str(view_id or "").strip().lstrip("#").lower()
    if not clean:
        return "all"
    vmap = _view_industry_map()
    if clean in vmap:
        return vmap[clean]
    for pref, ind in (("hsp_", "hsp"), ("trd_", "trd"), ("re_", "re"), ("hld_", "hld"), ("ins_", "ins")):
        if clean.startswith(pref):
            return ind
    return "all"


def tier_display_name(kind: str) -> str:
    return TIER_DISPLAY_NAMES.get(str(kind or "").strip(), "Shared core")


def _full_release_gate_keys(release_gates: list | tuple | None = None) -> list[str]:
    if release_gates is not None:
        return [GM.normalize_gate_key(repo, rel) for repo, rel, _interp in release_gates]
    import sync_app  # local import avoids import cycles when sync_app imports release_tiers
    return [GM.normalize_gate_key(repo, rel) for repo, rel, _interp in sync_app.RELEASE_GATES]


def _post_sync_gate_keys(post_sync_only_gates: list | tuple | None = None) -> set[str]:
    if post_sync_only_gates is not None:
        return {GM.normalize_gate_key(repo, rel) for repo, rel in post_sync_only_gates}
    import sync_app
    return {GM.normalize_gate_key(repo, rel) for repo, rel in sync_app.POST_SYNC_ONLY_GATES}


def _norm_footprint(footprint: dict[str, Any] | None) -> tuple[str, list[str] | str, list[str] | str, str | None, list[str], list[dict], str]:
    """Validate and normalize footprint payload; returns `(kind, industries, views, local_ind, extra_gates, units, why)`."""
    if not isinstance(footprint, dict):
        return "shared", "all", "all", None, [], [], "no footprint available (shared by default)"
    kind = str(footprint.get("kind") or "").strip()
    if kind not in RS.FOOTPRINT_KINDS:
        return "shared", "all", "all", None, [], [], f"unknown footprint kind {kind!r}"
    why = str(footprint.get("why") or "")
    extra_gates = [
        GM.normalize_gate_key("isabi" if str(g).startswith("isabi/") else "isabi-app" if str(g).startswith("isabi-app/") else str(g).split("/", 1)[0], str(g))
        for g in (footprint.get("gates") or ())
        if isinstance(g, str) and "/" in g
    ]
    units = [u for u in (footprint.get("units") or ()) if isinstance(u, dict)]

    # Plan §9: combine multi-unit footprints conservatively, matching release_scope.py.
    if kind != "shared" and units:
        local_inds: set[str] = set()
        wide_non_cosmetic: list[Any] = []
        for u in units:
            uk = str(u.get("kind") or "shared")
            u_inds = u.get("industries")
            if uk == "shared":
                return "shared", "all", "all", None, extra_gates, units, str(u.get("why") or "shared unit forces Shared core")
            if uk == "local":
                if not isinstance(u_inds, list) or len(u_inds) != 1 or u_inds[0] not in ALL_INDUSTRIES:
                    return "shared", "all", "all", None, extra_gates, units, "local unit without single valid industry"
                local_inds.add(u_inds[0])
            elif uk not in ("cosmetic", "propagation", "neutral"):
                return "shared", "all", "all", None, extra_gates, units, f"unknown unit kind {uk!r}"
            elif uk != "neutral":
                wide_non_cosmetic.append(u_inds)
        if len(local_inds) > 1:
            return "shared", "all", "all", None, extra_gates, units, "multi-industry logic -> Shared core"
        if local_inds:
            only_local = next(iter(local_inds))
            for w_inds in wide_non_cosmetic:
                if w_inds == "all" or not isinstance(w_inds, list) or not set(w_inds) <= {only_local}:
                    return "shared", "all", "all", None, extra_gates, units, "mixed local + other-industry visual/shared -> Shared core"

    raw_inds = footprint.get("industries")
    if raw_inds == "all":
        inds: list[str] | str = "all"
    elif isinstance(raw_inds, (list, tuple, set)) and raw_inds:
        normed_inds = [str(i).strip().lower() for i in raw_inds]
        if any(i not in ALL_INDUSTRIES for i in normed_inds):
            return "shared", "all", "all", None, extra_gates, units, f"unknown industry in footprint: {raw_inds!r}"
        inds = [i for i in ALL_INDUSTRIES if i in set(normed_inds)]
        if len(inds) >= len(ALL_INDUSTRIES):
            inds = "all"
    else:
        return "shared", "all", "all", None, extra_gates, units, f"empty or invalid industries {raw_inds!r}"

    raw_views = footprint.get("views")
    if raw_views == "all":
        views: list[str] | str = "all"
    elif isinstance(raw_views, (list, tuple, set)) and raw_views:
        normed_views = sorted({str(v).strip().lstrip("#").lower() for v in raw_views if str(v).strip()})
        if not normed_views or any(v in ("all", "none") for v in normed_views):
            views = "all"
        else:
            views = normed_views
    else:
        return "shared", "all", "all", None, extra_gates, units, f"empty or invalid views {raw_views!r}"

    local_ind = footprint.get("localIndustry")
    if kind == "local":
        if not isinstance(local_ind, str) or local_ind not in ALL_INDUSTRIES:
            if isinstance(inds, list) and len(inds) == 1:
                local_ind = inds[0]
            else:
                return "shared", "all", "all", None, extra_gates, units, "local tier without valid single localIndustry"
        if inds == "all" or inds != [local_ind]:
            return "shared", "all", "all", None, extra_gates, units, "local tier industries mismatch -> Shared core"
    else:
        local_ind = None

    return kind, inds, views, local_ind, sorted(set(extra_gates)), units, why


def _has_forbidden_narrow_paths(paths: list[str] | tuple[str, ...] | None, units: list[dict]) -> str | None:
    cand: list[str] = []
    for p in (paths or ()):
        if p:
            cand.append(str(p).replace("\\", "/"))
    for u in units:
        up = str(u.get("path") or "").replace("\\", "/")
        if up:
            cand.append(up.split("#", 1)[0])
    for rel in cand:
        # Strip optional repo prefix (`isabi/` or `isabi-app/`) before checking forbidden patterns.
        bare = rel.split("/", 1)[1] if rel.startswith(("isabi/", "isabi-app/")) else rel
        if _FORBIDDEN_NARROW_PATH_RE.search(bare):
            return f"persisted/schema/seed/core path forbidden in narrow tiers: {rel}"
    return None


def compute_tier_plan(
    scope_or_footprint: dict[str, Any] | None,
    *,
    manifest: dict[str, Any] | None = None,
    release_gates: list | tuple | None = None,
    post_sync_only_gates: list | tuple | None = None,
    has_shell: bool = True,
    mode: str | None = None,
    changed_paths: list[str] | tuple[str, ...] | None = None,
    extra_entry_gates: list | tuple | None = None,
    force_full: bool = False,
) -> dict[str, Any]:
    """Build deterministic tier execution plan from a scope or footprint dict.

    `mode` (an ISABI_TIERS value: `off`, `shadow`, `on` or a list of live tiers) overrides the setting in force.
    A narrow plan routes (`mode: on`) only when its tier is live; otherwise it is the same plan with `mode: shadow`.
    Never raises: any schema error fails closed to `shared` (`runAll=True`).
    """
    eff_mode, live = RS.parse_tiers_setting(mode) if (mode or "").strip() else RS.tiers_setting()

    all_gate_keys = _full_release_gate_keys(release_gates)
    post_sync_keys = _post_sync_gate_keys(post_sync_only_gates)
    m = manifest if manifest is not None else GM.load_gate_manifest()

    if isinstance(scope_or_footprint, dict) and "footprint" in scope_or_footprint:
        fp = scope_or_footprint.get("footprint")
        entry_gates = scope_or_footprint.get("gates") or ()
    else:
        fp = scope_or_footprint
        entry_gates = ()

    full_main = ["main:desktop", "main:mobile", "main:boot"] if has_shell else []
    full_plan_base = {
        "mode": eff_mode,
        "releaseTier": "shared",
        "displayName": tier_display_name("shared"),
        "industries": "all",
        "views": "all",
        "runAll": True,
        "selectedGates": list(all_gate_keys),
        "postSyncGates": sorted(post_sync_keys),
        "skippedGates": [],
        "mainSuites": list(full_main),
        "mainFilterEnv": {},
        "gateEnv": {},
        "speedMode": "checks-only" if has_shell else "none",
        "speedTarget": "",
        "owesPostSweep": False,
        "why": "Shared core: full suite",
    }

    full_env = (os.environ.get("ISABI_FULL_GATES") or "").strip().lower() in ("1", "true", "yes", "on")
    if force_full or eff_mode == "off" or full_env:
        why = "ISABI_FULL_GATES / force_full requested" if (force_full or full_env) else "ISABI_TIERS=off"
        return {**full_plan_base, "why": why}

    kind, inds, views, local_ind, fp_gates, units, fp_why = _norm_footprint(fp)
    if kind != "shared":
        forbid = _has_forbidden_narrow_paths(changed_paths, units)
        if forbid:
            kind, inds, views, local_ind, fp_why = "shared", "all", "all", None, forbid

    if kind == "shared":
        return {**full_plan_base, "why": fp_why or "Shared core footprint"}

    # Combine footprint gates + explicit caller entry gates (normalized).
    required_extra: set[str] = set(fp_gates)
    for g in (*entry_gates, *(extra_entry_gates or ())):
        if isinstance(g, (tuple, list)) and len(g) >= 2:
            required_extra.add(GM.normalize_gate_key(str(g[0]), str(g[1])))
        elif isinstance(g, str):
            m_g = re.search(r"\b(isabi-app|isabi)\b\s*[:/]\s*(?:(?:node|python)\s+)?(build/[A-Za-z0-9_./-]+)", g)
            if m_g:
                required_extra.add(GM.normalize_gate_key(m_g.group(1), m_g.group(2)))

    selected: list[str] = []
    skipped: list[str] = []
    for gk in all_gate_keys:
        entry = GM.gate_manifest_entry(gk, m)
        g_kind = entry.get("kind", "browser")
        matches_fp = GM.gate_matches_footprint(gk, inds, views, m)
        is_post_sync = gk in post_sync_keys
        is_req_extra = gk in required_extra

        # Client Portal and Billing gates have covers="all", views="all"; include when views=="all" (Plan §9).
        is_cp_or_billing = bool(GM.CLIENT_PORTAL_OR_BILLING_RE.search(gk))
        if entry.get("implicitAll") or is_post_sync or is_req_extra:
            include = True
        elif gk in ALWAYS_NARROW_UNIT_GATES:
            include = True
        elif not matches_fp:
            include = False
        elif is_cp_or_billing:
            # Included whenever views=="all" (even if single industry), or explicitly in fp_gates/entry_gates.
            include = (views == "all")
        elif kind in ("cosmetic", "propagation"):
            # T0 & T2: static unit gates matching footprint + visual/i18n browser gates matching footprint.
            if g_kind == "unit":
                include = True
            elif gk in COSMETIC_VISUAL_GATES:
                include = True
            elif entry.get("views") != "all" and views != "all":
                # Any specialized gate covering the exact touched view(s) is included (never misses view-specific assertions).
                include = True
            elif entry.get("covers") != "all" and inds != "all":
                include = True
            else:
                include = False
        else:  # kind == "local"
            # Plan §9: localIndustry's manifest gates + the Cosmetic set over footprint's industries and views.
            if g_kind == "unit":
                include = True
            elif gk in COSMETIC_VISUAL_GATES:
                include = True
            elif entry.get("covers") != "all" and isinstance(inds, list) and local_ind in inds:
                include = True
            elif entry.get("views") != "all" and views != "all":
                include = True
            else:
                include = False

        if include:
            selected.append(gk)
        else:
            skipped.append(gk)

    # Ensure every explicitly touched gate from `fp_gates` is recorded even if outside default RELEASE_GATES.
    for extra_k in sorted(required_extra):
        if extra_k not in selected and (extra_k.endswith(".py") or extra_k.endswith(".mjs") or extra_k.endswith(".cjs")):
            selected.append(extra_k)

    # Build ISABI_GATE_INDUSTRIES / ISABI_GATE_VIEWS env filters.
    gate_env: dict[str, str] = {}
    if isinstance(inds, list) and 0 < len(inds) < len(ALL_INDUSTRIES):
        gate_env["ISABI_GATE_INDUSTRIES"] = ",".join(inds)
    if isinstance(views, list) and views:
        gate_env["ISABI_GATE_VIEWS"] = ",".join(views)

    # Determine main browser suites & verify_speed_budget mode.
    main_suites: list[str] = []
    main_filter_env: dict[str, str] = dict(gate_env)
    if has_shell:
        if kind == "local":
            if inds != "all" and "mfg" in inds:
                main_suites = ["main:desktop", "main:mobile", "main:boot"]
            else:
                # Sibling T1: filtered verify_mfg desktop acts as the sibling smoke walk + main:boot.
                main_suites = ["main:desktop", "main:boot"]
        elif kind == "propagation":
            main_suites = ["main:desktop", "main:boot"]
        else:  # cosmetic
            main_suites = ["main:boot"]
        if "isabi-app/build/verify_mfg.mjs" in required_extra and "main:desktop" not in main_suites:
            main_suites = ["main:desktop", *main_suites]

    speed_mode = "none"
    speed_target = ""
    if has_shell:
        if isinstance(views, list) and 1 <= len(views) <= 5:
            resolved_pairs: list[tuple[str, str]] = []
            compat = True
            for v in views:
                v_ind = _industry_for_view(v)
                if v_ind != "all":
                    if isinstance(inds, list) and v_ind not in inds:
                        compat = False
                        break
                    sc_key = _INDUSTRY_SPEED_SCOPE.get(v_ind, "manufacturing-group")
                elif isinstance(inds, list) and len(inds) == 1:
                    sc_key = _INDUSTRY_SPEED_SCOPE.get(inds[0], "manufacturing-group")
                else:
                    sc_key = "manufacturing-group"
                resolved_pairs.append((v, sc_key))
            if compat and resolved_pairs:
                speed_mode = "fast-verify"
                speed_target = ",".join(f"{v}@{sc}" for v, sc in resolved_pairs)
            else:
                speed_mode = "checks-only"
        else:
            speed_mode = "checks-only"

    return {
        # A tier the owner has not switched on yet stays in shadow under a partial list (Phase 5, D4).
        "mode": eff_mode if (eff_mode != "on" or kind in live) else "shadow",
        "releaseTier": kind,
        "displayName": tier_display_name(kind),
        "industries": inds,
        "views": views,
        "localIndustry": local_ind,
        "runAll": False,
        "selectedGates": selected,
        "postSyncGates": sorted(post_sync_keys & set(selected)),
        "skippedGates": skipped,
        "mainSuites": main_suites,
        "mainFilterEnv": main_filter_env,
        "gateEnv": gate_env,
        "speedMode": speed_mode,
        "speedTarget": speed_target,
        "owesPostSweep": True,
        "why": fp_why or f"{tier_display_name(kind)} tier plan",
    }


def main_suite_gate_keys(plan: dict[str, Any]) -> set[str]:
    """Map `mainSuites` entries to canonical manifest keys for miss detection."""
    out: set[str] = set()
    suites = set(plan.get("mainSuites") or ())
    if "main:desktop" in suites or "main:mobile" in suites:
        out.add("isabi-app/build/verify_mfg.mjs")
    if "main:boot" in suites:
        out.add("isabi-app/build/verify_boot_saved_scope.mjs")
    speed = str(plan.get("speedMode") or "none")
    if speed in ("checks-only", "fast-verify"):
        out.add("isabi-app/build/verify_speed_budget.mjs")
    return out


def evaluate_shadow_miss(
    plan: dict[str, Any],
    *,
    failed_gate: str | None,
    retry_passed: bool = False,
    known_gates: set[str] | frozenset[str] | None = None,
) -> tuple[bool, str | None]:
    """Return `(tierMiss, tierMissGate)` per Plan §6 Phase 3.

    A miss occurs ONLY when a non-flake failure (`failed_gate` present and `not retry_passed`)
    belongs to `RELEASE_GATES | POST_SYNC_ONLY_GATES | main_suite_gate_keys` (excluding static
    always-run checks, non-gate steps, and live-parity steps) and fell outside `plan`.
    """
    if plan.get("runAll"):
        return False, None
    fg = str(failed_gate or "").strip().replace("\\", "/")
    if not fg or retry_passed or "/" not in fg:
        return False, None
    norm = GM.normalize_gate_key(fg.split("/", 1)[0], fg)
    if norm in _ALWAYS_STATIC_GATES or norm == "isabi/build/verify_live_parity.mjs":
        return False, None
    tier_universe = (
        set(known_gates)
        if known_gates is not None
        else (set(_full_release_gate_keys()) | _post_sync_gate_keys() | {
            "isabi-app/build/verify_mfg.mjs",
            "isabi-app/build/verify_boot_saved_scope.mjs",
            "isabi-app/build/verify_speed_budget.mjs",
        })
    )
    if norm not in tier_universe:
        return False, None
    covered = set(plan.get("selectedGates") or ()) | main_suite_gate_keys(plan)
    if norm not in covered:
        return True, norm
    return False, None


def shadow_log_path(override: str | pathlib.Path | None = None) -> pathlib.Path:
    if override:
        return pathlib.Path(override)
    env_p = (os.environ.get(SHADOW_LOG_ENV) or "").strip()
    if env_p:
        return pathlib.Path(env_p)
    # A run that keeps its batch log elsewhere (every release tooling test does) keeps its shadow rows beside it, so
    # test preflights never count as batches toward the Phase 5 go/no-go bar.
    batch_p = (os.environ.get(BATCH_LOG_ENV) or "").strip()
    if batch_p:
        return pathlib.Path(batch_p).parent / DEFAULT_SHADOW_LOG.name
    return DEFAULT_SHADOW_LOG


def append_shadow_record(
    plan: dict[str, Any],
    *,
    version: str = "",
    lock_id: str = "",
    holder: str = "",
    release_scope: str = "full",
    failed_gate: str | None = None,
    retry_passed: bool = False,
    timed_out: bool = False,
    full_gate_count: int | None = None,
    lock_secs: float | None = None,
    source: str = "lead",
    log_path: str | pathlib.Path | None = None,
    tier_narrowed: bool = False,
) -> dict[str, Any]:
    """Append one shadow telemetry record to `~/.theo/isabi-tier-shadow.jsonl` and return it."""
    miss, miss_gate = evaluate_shadow_miss(plan, failed_gate=failed_gate, retry_passed=retry_passed)
    row: dict[str, Any] = {
        "at": dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "source": source,
        "mode": plan.get("mode", "shadow"),
        "version": str(version or ""),
        "lockId": str(lock_id or ""),
        "holder": str(holder or ""),
        "releaseScope": str(release_scope or "full"),
        "releaseTier": str(plan.get("releaseTier") or "shared"),
        "industries": plan.get("industries", "all"),
        "views": plan.get("views", "all"),
        "selectedGateCount": len(plan.get("selectedGates") or ()),
        "fullGateCount": full_gate_count if full_gate_count is not None else len(plan.get("selectedGates") or ()) + len(plan.get("skippedGates") or ()),
        "mainSuites": list(plan.get("mainSuites") or ()),
        "speedMode": plan.get("speedMode", "none"),
        "failedGate": failed_gate or "",
        "retryPassed": bool(retry_passed),
        "timedOut": bool(timed_out),
        "tierMiss": miss,
        "tierMissGate": miss_gate or "",
        "why": str(plan.get("why") or "")[:200],
    }
    if lock_secs is not None:
        row["lockSecs"] = round(float(lock_secs), 1)
    if tier_narrowed:   # some step of this batch ran narrowed to its tier (lead's tierNarrowed): never shadow evidence
        row["tierNarrowed"] = True
    line = json.dumps(row, ensure_ascii=False)
    try:   # telemetry only: a bad log path never stops a preflight or a lead
        p = shadow_log_path(log_path)
        p.parent.mkdir(parents=True, exist_ok=True)
        with open(p, "a", encoding="utf-8", newline="\n") as fh:
            fh.write(line + "\n")
    except (OSError, ValueError):
        return row
    mirror_shadow_row(row, line, p)
    return row


# ---- One fleet-wide count (owner 2026-12-11, "#1": the go/no-go counts every PC's batches) ---------------------------
# Each PC logs the batches it led (and the misses its preflights found) in its own shadow log. The rows the Phase 5
# report counts (every lead row, every miss) are mirrored to the release room (theo-edge-relay IsabiReleaseRoom,
# /release/tiers), and tier_shadow_report.py counts the union of every PC's rows. A row is mirrored when it is written
# (best effort, a few seconds at most) and again by every report run until the room holds it. Only the live log is
# mirrored (release_tiers.DEFAULT_SHADOW_LOG, the one a lead on this PC writes): a test's log beside its batch log, or
# a named log, never reaches the room. ISABI_TIER_FLEET=off: nothing is mirrored and the report counts this log only.
FLEET_ENV = "ISABI_TIER_FLEET"
FLEET_ROW_KEYS: tuple[str, ...] = (
    "at", "source", "mode", "version", "lockId", "holder", "releaseScope", "releaseTier", "failedGate", "retryPassed",
    "timedOut", "tierMiss", "tierMissGate", "tierNarrowed", "lockSecs",
)
FLEET_ROW_ID_RE = re.compile(r"^t-[0-9a-f]{32}$")
FLEET_TOMB_ID_RE = re.compile(r"^x-[0-9a-f]{32}$")   # the room's tombstone of a withdrawn row (POST /release/tiers/withdraw)
FLEET_PC_RE = re.compile(r"^[A-Za-z0-9._ -]{1,64}$")
FLEET_MIRROR_TIMEOUT_S = 5
FLEET_ADD_MAX_ROWS = 50      # the room takes at most this many rows per call
FLEET_PAGE_ROWS = 500        # and gives back at most this many per read
FLEET_FIELD_MAX_BYTES = 200  # per text field: a row stays well under the room's 4 KB, whatever its script


def fleet_off(env: dict | None = None) -> bool:
    return str((env if env is not None else os.environ).get(FLEET_ENV) or "").strip().lower() in ("off", "0", "false", "no")


def is_live_shadow_log(p: str | pathlib.Path) -> bool:
    """The live log a lead on this PC writes (not a test's log or a named one)."""
    try:
        return pathlib.Path(p).resolve() == DEFAULT_SHADOW_LOG.resolve()
    except (OSError, ValueError, RuntimeError):
        return False


def fleet_pc(name: str | None = None) -> str:
    """This PC as the room names it: its host name, kept to the characters the room takes."""
    raw = name if name is not None else (os.environ.get("ISABI_TIER_FLEET_PC") or socket.gethostname() or "")
    clean = re.sub(r"[^A-Za-z0-9._ -]+", "-", str(raw)).strip(" .-")[:64]
    return clean or "pc"


def fleet_row_id(line: str) -> str:
    """One id per logged line, the same whenever it is read again, so a row sent twice is kept once. The PC is not
    part of it: a PC renamed between two reads still counts its own rows once (two PCs never log the same line: it
    holds the second, the session and the lock)."""
    return "t-" + hashlib.sha256(f"isabi-tier-row-v1\n{line}".encode("utf-8")).hexdigest()[:32]


def fleet_wanted(row: dict) -> bool:
    """The rows the report counts across PCs: every lead row and every miss (a preflight that passed adds nothing)."""
    return str(row.get("source") or "lead") == "lead" or bool(row.get("tierMiss"))


def fleet_row(row: dict, *, pc: str, n: int, line: str) -> dict:
    """The room's copy of one logged row: the fields the report reads, the PC that logged it and its line number there
    (`n`, which orders two rows of one second)."""
    out: dict[str, Any] = {"id": fleet_row_id(line), "pc": pc, "n": max(0, int(n))}
    for k in FLEET_ROW_KEYS:
        if k not in row:
            continue
        v = row[k]
        if isinstance(v, str):
            v = v.encode("utf-8")[:FLEET_FIELD_MAX_BYTES].decode("utf-8", errors="ignore")
        elif isinstance(v, float) and v != v:   # NaN is no JSON the room reads
            continue
        elif not isinstance(v, (bool, int, float)) and v is not None:
            continue
        out[k] = v
    return out


class FleetRoom:
    """The release room's tier rows, through release_lock's room client (its address and this PC's pairing key)."""

    def __init__(self, timeout: float = 8.0):
        self.timeout = timeout

    @staticmethod
    def available() -> bool:
        """False on a checkout whose release backend is git (a local remote: tests and old setups), and in CI (its
        offline checks run the report, and touch nothing live)."""
        if any(str(os.environ.get(k) or "").strip().lower() in ("1", "true", "yes") for k in ("GITHUB_ACTIONS", "CI")):
            return False
        import release_lock as RL   # not at the top: release_batch and sync_app import this module
        try:
            return RL._release_backend(RL.ISABI_ROOT) == "cloudflare"
        except Exception:   # noqa: BLE001 - no backend, no room
            return False

    def base(self) -> str:
        """The room's address (a cached copy of another room's rows is never trusted for this one)."""
        import release_lock as RL
        try:
            return RL._cf_config()[0]
        except Exception:   # noqa: BLE001
            return ""

    def pull(self, after: int, limit: int = FLEET_PAGE_ROWS) -> dict:
        import release_lock as RL
        return RL._cf_request("GET", f"/tiers?after={int(after)}&limit={int(limit)}", timeout=self.timeout)

    def add(self, rows: list[dict]) -> dict:
        import release_lock as RL
        return RL._cf_request("POST", "/tiers/add", {"rows": rows}, timeout=self.timeout)

    def report(self, pc: str, unsent: int, newest: str) -> dict:
        import release_lock as RL
        return RL._cf_request("POST", "/tiers/report", {"pc": pc, "unsent": int(unsent), "newest": newest}, timeout=self.timeout)

    def withdraw(self, row_id: str, by: str, why: str = "") -> dict:
        import release_lock as RL
        return RL._cf_request("POST", "/tiers/withdraw", {"id": row_id, "by": by, "why": why[:200]}, timeout=self.timeout)


def mirror_shadow_row(row: dict, line: str, log_path: str | pathlib.Path, *, room: Any = None) -> bool:
    """Send one row just written to the live log to the release room. Best effort, never raises: the report sends any
    row the room still lacks at its next run."""
    try:
        if not fleet_wanted(row) or fleet_off() or not is_live_shadow_log(log_path):
            return False
        if room is None:
            if not FleetRoom.available():
                return False
            room = FleetRoom(timeout=FLEET_MIRROR_TIMEOUT_S)
        with open(log_path, encoding="utf-8", errors="replace") as fh:
            n = sum(1 for ln in fh if ln.strip()) - 1
        res = room.add([fleet_row(row, pc=fleet_pc(), n=max(0, n), line=line)])
        return bool(isinstance(res, dict) and res.get("ok"))
    except Exception:   # noqa: BLE001 - telemetry: a lead or a preflight never stops on it
        return False
