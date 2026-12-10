#!/usr/bin/env python3
"""Off-line Phase 3 Fault-Injection Drill (NOT a sync_app RELEASE_GATE).

Seeds >= 60 realistic faults across all 4 tiers (`cosmetic`, `local` across all 6 verticals,
`propagation`, and `shared` including schema/seed/migrations/SW/functions/deletions) and
runs each through `RS.compute_footprint` + `RT.compute_tier_plan(mode="on")`.

Every fault must be caught: its catching gate is included in the tier plan AND any
applied `ISABI_GATE_INDUSTRIES` / `ISABI_GATE_VIEWS` filter includes the affected target.
Usage:
  python build/run_tier_fault_drill.py [--json]
"""
from __future__ import annotations

import argparse
import json
import pathlib
import sys
from typing import Any

BUILD = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(BUILD))

import gate_manifest as GM  # noqa: E402
import release_scope as RS  # noqa: E402
import release_tiers as RT  # noqa: E402
import sync_app as SA  # noqa: E402

FIXTURE_APP = """(function () {
  'use strict';
  const STATE = {
    view: 'overview', company: 'wtc',
    mfgRows: [], hspRows: [], trdRows: [], reRows: [], hldRows: [], insRows: [],
  };
  const HUB_CATALOG = [
    { id: 'overview', title: 'Overview', group: 'exec', tabs: [{ view: 'overview', label: 'Performance' }] },
    { id: 'sales', title: 'Sales', group: 'commercial', tabs: [
      { view: 'sales', match: ['sales', 'pricing'], label: 'Sales' },
      { view: 'group_transfers', label: 'Group Transfers', mfgOnly: true }
    ] },
    { id: 'expenses', title: 'Expenses', group: 'commercial', tabs: [{ view: 'expenses', label: 'Expenses' }] },
    { id: 'hsp_revenue', title: 'Revenue', group: 'commercial', industry: 'Hospitality & Resorts', tabs: [
      { view: 'hsp_revenue', label: 'Revenue' }, { view: 'hsp_pos', label: 'POS' }
    ] },
    { id: 'trd_sales', title: 'Trading', group: 'commercial', industry: 'Automotive & Heavy Trading', tabs: [{ view: 'trd_sales', label: 'Sales' }] },
    { id: 're_leases', title: 'Leases', group: 'commercial', industry: 'Real Estate & Property', tabs: [{ view: 're_leases', label: 'Leases' }] },
    { id: 'hld_loans', title: 'Holding', group: 'commercial', industry: 'Holding & Treasury', tabs: [{ view: 'hld_loans', label: 'Loans' }] },
    { id: 'ins_policies', title: 'Policies', group: 'commercial', industry: 'Insurance & Brokerage', tabs: [{ view: 'ins_policies', label: 'Policies' }] }
  ];
  const INDUSTRY_SIDEBAR_SPEC = {
    'Manufacturing': { grp1: 'a', grp2: 'b', slots: [{ hub: 'sales', view: 'sales', label: 'Sales' }] },
    'Hospitality & Resorts': { grp1: 'a', grp2: 'b', slots: [{ hub: 'hsp_revenue', view: 'hsp_revenue', label: 'Revenue' }] },
    'Automotive & Heavy Trading': { grp1: 'a', grp2: 'b', slots: [{ hub: 'trd_sales', view: 'trd_sales', label: 'Sales' }] },
    'Real Estate & Property': { grp1: 'a', grp2: 'b', slots: [{ hub: 're_leases', view: 're_leases', label: 'Leases' }] },
    'Holding & Treasury': { grp1: 'a', grp2: 'b', slots: [{ hub: 'hld_loans', view: 'hld_loans', label: 'Loans' }] },
    'Insurance & Brokerage': { grp1: 'a', grp2: 'b', slots: [{ hub: 'ins_policies', view: 'ins_policies', label: 'Policies' }] }
  };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, c => '&#' + c.charCodeAt(0) + ';'); }
  function fmtUSD(n) { return '$' + Number(n || 0).toFixed(2); }
  function kpiCard(label, value) {
    return `<div class="kpi-card"><div class="kpi-lbl">${esc(label)}</div><div class="kpi-val">${value}</div></div>`;
  }
  function statusPill(ok) { return `<span class="pill ${ok ? 'tone-ok' : 'tone-bad'}"><b class="status-${ok ? 'on' : 'off'}">.</b></span>`; }
  function mfgTotals(rows) { return rows.reduce((a, r) => a + Number(r.total_usd || 0), 0); }
  function mfgPriceRate(n) { return Number(n || 1) * 1.0; }
  function hspTotals(rows) { return rows.reduce((a, r) => a + Number(r.ttc_usd || 0), 0); }
  function computeHspRate() { return 1.11; }
  const HSP_RATE = computeHspRate();
  const HSP_LABELS = { venue: 'Venue', till: 'Till' };
  function hspRowHasTotals(html) { return html.includes('<tr class="totals-row">') || html === '<b class="nil"></b>'; }
  function trdUnitCount() { return (STATE.trdRows || []).length; }
  function trdUnitLabel(n) { return String(n) + ' u'; }
  function reLeaseTotal(rows) { return rows.reduce((a, r) => a + Number(r.rent_usd || 0), 0); }
  function hldLoanTotal(rows) { return rows.reduce((a, r) => a + Number(r.loan_usd || 0), 0); }
  function insPolTotal(rows) { return rows.reduce((a, r) => a + Number(r.prem_usd || 0), 0); }

  function renderSales() {
    const t = mfgTotals(STATE.mfgRows || []);
    return `<div class="panel-card mfg-sales-panel"><span class="sales-chip">Deliveries</span>${kpiCard('Tickets', fmtUSD(t))}</div>`;
  }
  function renderPricing() {
    const r = mfgPriceRate(10);
    return `<div class="panel-card mfg-price-box" style="padding:10px" title="Pricing rates">${kpiCard('Rate', fmtUSD(r))}</div>`;
  }
  function renderHospitalityRevenue(mode) {
    const rows = STATE.hspRows || [];
    const hasTot = hspRowHasTotals(String(rows.length));
    const total = hspTotals(rows) * HSP_RATE;
    const lbl = HSP_LABELS.venue;
    return `<div class="panel-card hsp-rev-panel" id="hspRevRoot" style="padding:12px">
      <i class="tone-ok"></i>
      <div class="panel-title" title="Venue revenue">Venue Revenue</div>
      ${kpiCard('Total', fmtUSD(total))}
      <button type="button" class="btn hsp-pos-open" data-hsp-act="open">Open POS</button>
      <table><tbody>${rows.map(r => `<tr class="rrow"><td class="mono">${esc(r.id)}</td><td>${fmtUSD(r.ttc_usd)}</td></tr>`).join('')}</tbody></table>
      <script>window.__hspInline = 1;</script>
    </div>`;
  }
  function renderHospitalityPos() {
    return `<div class="panel-card hsp-pos-box"><span>Till Open</span></div>`;
  }
  function renderTradingSales() {
    const n = trdUnitCount();
    return `<div class="panel-card trd-sales-panel" style="gap:8px"><div class="panel-title">Trading Sales</div><b>${trdUnitLabel(n)}</b></div>`;
  }
  function renderRealEstateLeases() {
    const tot = reLeaseTotal(STATE.reRows || []);
    return `<div class="panel-card re-leases-panel"><span>Tenants</span><b>${fmtUSD(tot)}</b></div>`;
  }
  function renderHoldingLoans() {
    const tot = hldLoanTotal(STATE.hldRows || []);
    return `<div class="panel-card hld-port-panel"><span>Entities</span><b>${fmtUSD(tot)}</b></div>`;
  }
  function renderInsurancePolicies() {
    const tot = insPolTotal(STATE.insRows || []);
    return `<div class="panel-card ins-pol-panel"><span>Policies</span><b>${fmtUSD(tot)}</b></div>`;
  }
  function renderExpenses() { return `<div class="panel-card exp-panel" title="All costs">Expenses</div>`; }
  function renderOverview() { return `<div class="panel-card ov-panel" title="Summary">${kpiCard('Revenue', fmtUSD(0))}${statusPill(true)}</div>`; }
  function buildActiveWorkspaceViewHtml() {
    let wsHtml = '';
    switch (STATE.view) {
      case 'overview': wsHtml = renderOverview(); break;
      case 'sales': wsHtml = renderSales(); break;
      case 'pricing': wsHtml = renderPricing(); break;
      case 'expenses': wsHtml = renderExpenses(); break;
      case 'hsp_revenue': wsHtml = renderHospitalityRevenue('main'); break;
      case 'hsp_pos': wsHtml = renderHospitalityPos(); break;
      case 'trd_sales': wsHtml = renderTradingSales(); break;
      case 're_leases': wsHtml = renderRealEstateLeases(); break;
      case 'hld_loans': wsHtml = renderHoldingLoans(); break;
      case 'ins_policies': wsHtml = renderInsurancePolicies(); break;
      default: wsHtml = renderOverview();
    }
    return wsHtml;
  }
  function wireWorkspace(root) {
    root.addEventListener('click', (e) => {
      if (e.target.closest('.hsp-pos-open')) STATE.posOpen = true;
      const r = document.getElementById('hspRevRoot');
      if (r) r.classList.toggle('is-open', Boolean(STATE.posOpen));
      const a = document.querySelector('.kpi-val');
      const b = document.querySelector('[data-hsp-act]');
      if (a && b) b.dataset.hspAct = 'open';
    });
  }
  function unusedHelper() { return 1; }
  function renderApp() {
    const el = document.getElementById('ws');
    el.innerHTML = buildActiveWorkspaceViewHtml();
    wireWorkspace(el);
  }
  window.MFG_HOSPITALITY = { compute: () => ({ total: hspTotals(STATE.hspRows || []) }) };
  renderApp();
})();
"""

FIXTURE_GATE_SNIPPET = """
await page.locator('.kpi-val').first().textContent();
const rows = document.querySelectorAll('.rrow');
const mono = /class="mono"/.test('');
const tot = '<tr class="totals-row">';
const k = 'x'; document.querySelector(`.row-${k}`);
"""

FIXTURE_OTHER_MOD = """window.MFG_X = { render: () => `<div class="shared-banner">x</div>` };"""

FIXTURE_CSS = """
:root { --muted: #666; }
body { font-size: 14px; }
.mfg-price-box { padding: 10px; }
.hsp-rev-panel { border: 1px solid #ccc; }
.trd-sales-panel { color: red; }
.re-leases-panel { margin: 4px; }
.hsp-pos-box { color: blue; }
.shared-banner { color: darkgreen; }
.panel-card { border-radius: 6px; }
.kpi-lbl { color: green; }
button:not(.hsp-rev-panel) { margin: 0; }
@media (max-width: 600px) { .hsp-rev-panel { padding: 4px; } }
"""

KNOWN_REL = {(r, p) for r, p, _i in SA.RELEASE_GATES}
RELEASE_GATES = list(SA.RELEASE_GATES)
POST_SYNC = list(SA.POST_SYNC_ONLY_GATES)


def _make_ctx() -> RS.FootprintContext:
    app_b = FIXTURE_APP.encode("utf-8")
    return RS.FootprintContext(
        app_js=lambda _which: app_b,
        hook_sources=lambda: {"js/app.js": ("runtime", app_b), "build/gate.mjs": ("gate", FIXTURE_GATE_SNIPPET.encode("utf-8"))},
        markup_sources=lambda: {"js/other.js": FIXTURE_OTHER_MOD.encode("utf-8")},
    )


def _rep(old: str, new: str) -> bytes:
    if old not in FIXTURE_APP:
        raise AssertionError(f"fixture anchor not found: {old!r}")
    return FIXTURE_APP.replace(old, new, 1).encode("utf-8")


def _fault_caught(
    plan: dict[str, Any],
    manifest: dict[str, Any],
    expect_gates: tuple[str, ...],
    expect_ind: str | None,
    expect_view: str | None,
    expect_tier: str | None = None,
) -> tuple[bool, str]:
    import cosmetic_rule as CR
    if expect_tier == "propagation" and CR.broad():
        expect_tier = "cosmetic"   # the broad Cosmetic rule (owner 2026-12-11) names the same looks in many industries Cosmetic
    if expect_tier and plan.get("releaseTier") != expect_tier:
        return False, f"expected tier={expect_tier!r} but got {plan.get('releaseTier')!r} (why={plan.get('why')})"
    if expect_tier in ("cosmetic", "local", "propagation") and plan.get("runAll"):
        return False, f"expected narrow tier={expect_tier!r} but fell back to runAll=True"
    covered = set(plan.get("selectedGates") or ()) | RT.main_suite_gate_keys(plan)
    matched = [g for g in expect_gates if g in covered]
    if not matched:
        return False, f"none of catching gates {expect_gates} in selectedGates+mainSuites (tier={plan.get('releaseTier')})"
    if not plan.get("runAll") and expect_ind:
        inds = plan.get("industries")
        if inds != "all" and (not isinstance(inds, list) or expect_ind not in inds):
            return False, f"industry filter {inds!r} omits failing industry {expect_ind!r}"
    if not plan.get("runAll") and expect_view:
        views = plan.get("views")
        if views != "all" and (not isinstance(views, list) or expect_view not in views):
            return False, f"view filter {views!r} omits failing view {expect_view!r}"
    if not plan.get("runAll"):
        for gk in matched:
            if gk in ("isabi-app/build/verify_mfg.mjs", "isabi-app/build/verify_boot_saved_scope.mjs", "isabi-app/build/verify_speed_budget.mjs"):
                return True, f"{plan.get('releaseTier')}: caught via {gk}"
            if GM.gate_matches_footprint(gk, plan.get("industries", "all"), plan.get("views", "all"), manifest):
                return True, f"{plan.get('releaseTier')}: caught via {gk}"
        return False, f"matched gates {matched} rejected by gate_matches_footprint({plan.get('industries')}, {plan.get('views')})"
    return True, f"{plan.get('releaseTier')}: full suite covers {matched[0]}"


def build_fault_cases() -> list[dict[str, Any]]:
    """64 seeded faults covering T0 Cosmetic, T1 Local (all 6 verticals), T2 Propagation, and T3 Shared."""
    base_app = FIXTURE_APP.encode("utf-8")
    base_css = FIXTURE_CSS.encode("utf-8")
    cases: list[dict[str, Any]] = []

    def add(name: str, *, app: list | None = None, site: list | None = None, expect_gates: tuple[str, ...],
            ind: str | None = None, view: str | None = None, paths: list[str] | None = None,
            entry_gates: list[str] | None = None, expect_tier: str | None = None) -> None:
        cases.append({
            "name": name, "app": app or [], "site": site or [],
            "expect_gates": expect_gates, "ind": ind, "view": view, "paths": paths or [],
            "entry_gates": entry_gates or [], "expect_tier": expect_tier,
        })

    # --- Tier 0 (Cosmetic) & Translation UI regressions (1-14) ---
    add("01 mfg sales copy", app=[("M", "js/app.js", base_app, _rep(">Deliveries<", ">Dispatches<"))],
        expect_gates=("isabi-app/build/verify_page_proportions.mjs",), ind="mfg", view="sales")
    add("02 mfg pricing copy", app=[("M", "js/app.js", base_app, _rep("Pricing rates", "Rate card"))],
        expect_gates=("isabi-app/build/verify_company_switch.mjs",), ind="mfg", view="pricing")
    add("03 hsp revenue copy", app=[("M", "js/app.js", base_app, _rep("Venue Revenue</div>", "Venue Takings</div>"))],
        expect_gates=("isabi-app/build/verify_page_proportions.mjs",), ind="hsp", view="hsp_revenue")
    add("04 hsp pos copy", app=[("M", "js/app.js", base_app, _rep("Till Open</span>", "Register Open</span>"))],
        expect_gates=("isabi-app/build/verify_page_proportions.mjs",), ind="hsp", view="hsp_pos")
    add("05 hsp padding style", app=[("M", "js/app.js", base_app, _rep('style="padding:12px"', 'style="padding:28px"'))],
        expect_gates=("isabi-app/build/verify_page_proportions.mjs",), ind="hsp", view="hsp_revenue")
    add("06 trd spacing style", app=[("M", "js/app.js", base_app, _rep('style="gap:8px"', 'style="gap:24px"'))],
        expect_gates=("isabi-app/build/verify_page_proportions.mjs",), ind="trd", view="trd_sales")
    add("07 re leases copy", app=[("M", "js/app.js", base_app, _rep("Tenants</span>", "Occupants</span>"))],
        expect_gates=("isabi-app/build/verify_table_craft.mjs",), ind="re", view="re_leases")
    add("08 hld portfolio copy", app=[("M", "js/app.js", base_app, _rep("Entities</span>", "Subsidiaries</span>"))],
        expect_gates=("isabi-app/build/verify_table_craft.mjs",), ind="hld", view="hld_loans")
    add("09 ins policies copy", app=[("M", "js/app.js", base_app, _rep("Policies</span>", "Covers</span>"))],
        expect_gates=("isabi-app/build/verify_table_craft.mjs",), ind="ins", view="ins_policies", expect_tier="cosmetic")
    add("10 non-hook class width tweak hsp", app=[("M", "js/app.js", base_app, _rep('hsp-rev-panel"', 'hsp-rev-panel hsp-wide"'))],
        expect_gates=("isabi-app/build/verify_toggle_groups.mjs",), ind="hsp", view="hsp_revenue")
    add("11 i18n dictionary drop key", app=[("M", "build/i18n_dict.json", b'{"ar":{"Save":"a","Open":"b"}}', b'{"ar":{"Save":"a"}}')],
        expect_gates=("isabi/build/verify_bundle_minify_and_i18n.py",))
    add("12 i18n dictionary edit translation", app=[("M", "build/i18n_dict.json", b'{"ar":{"Save":"a"}}', b'{"ar":{"Save":"c"}}')],
        expect_gates=("isabi/build/verify_bundle_minify_and_i18n.py", "isabi-app/build/verify_page_proportions.mjs"))
    add("13 css border regression hsp", app=[("M", "css/app.css", base_css, FIXTURE_CSS.replace("border: 1px solid #ccc", "border: 4px solid #ccc").encode())],
        expect_gates=("isabi-app/build/verify_page_proportions.mjs",), ind="hsp")
    add("14 css media query regression hsp", app=[("M", "css/app.css", base_css, FIXTURE_CSS.replace("padding: 4px; }", "padding: 40px; }").encode())],
        expect_gates=("isabi-app/build/verify_mobile_popovers.mjs",), ind="hsp")

    # --- Tier 1 (Local): all 6 verticals & industry-specific gates (15-36) ---
    add("15 mfg helper math", app=[("M", "js/app.js", base_app, _rep("Number(r.total_usd || 0)", "Number(r.total_usd || 0) * 2"))],
        expect_gates=("isabi-app/build/verify_mfg.mjs", "isabi-app/build/verify_speed_budget.mjs"), ind="mfg")
    add("16 mfg pricing math", app=[("M", "js/app.js", base_app, _rep("Number(n || 1) * 1.0", "Number(n || 1) * 3.0"))],
        expect_gates=("isabi-app/build/verify_mfg.mjs", "isabi-app/build/verify_company_switch.mjs"), ind="mfg", view="pricing")
    add("17 hsp helper sum bug", app=[("M", "js/app.js", base_app, _rep("Number(r.ttc_usd || 0)", "Number(r.ttc_usd || 0) * 0"))],
        expect_gates=("isabi-app/build/verify_mfg.mjs", "isabi-app/build/verify_official_books_phase_b.mjs"), ind="hsp")
    add("18 hsp hook id renamed", app=[("M", "js/app.js", base_app, _rep('id="hspRevRoot"', 'id="hspRevLost"'))],
        expect_gates=("isabi-app/build/verify_mfg.mjs", "isabi-app/build/verify_official_books_phase_b.mjs"), ind="hsp", view="hsp_revenue")
    add("19 hsp hook class renamed", app=[("M", "js/app.js", base_app, _rep("btn hsp-pos-open", "btn hsp-pos-gone"))],
        expect_gates=("isabi-app/build/verify_mfg.mjs",), ind="hsp", view="hsp_revenue")
    add("20 hsp data attribute altered", app=[("M", "js/app.js", base_app, _rep('data-hsp-act="open"', 'data-hsp-act="broken"'))],
        expect_gates=("isabi-app/build/verify_mfg.mjs",), ind="hsp", view="hsp_revenue")
    add("21 hsp button submit type bug", app=[("M", "js/app.js", base_app, _rep('<button type="button"', '<button type="submit"'))],
        expect_gates=("isabi-app/build/verify_mfg.mjs",), ind="hsp", view="hsp_revenue")
    add("22 hsp runtime prefix class", app=[("M", "js/app.js", base_app, _rep('<tr class="rrow">', '<tr class="rrow row-bad">'))],
        expect_gates=("isabi-app/build/verify_mfg.mjs", "isabi-app/build/verify_table_craft.mjs"), ind="hsp", view="hsp_revenue")
    add("23 hsp inline onclick added", app=[("M", "js/app.js", base_app, _rep('data-hsp-act="open">', 'data-hsp-act="open" onclick="x()">'))],
        expect_gates=("isabi-app/build/verify_mfg.mjs",), ind="hsp", view="hsp_revenue")
    add("24 hsp script payload altered", app=[("M", "js/app.js", base_app, _rep("window.__hspInline = 1;", "window.__hspInline = 9;"))],
        expect_gates=("isabi-app/build/verify_mfg.mjs",), ind="hsp", view="hsp_revenue")
    add("25 trd count off-by-one", app=[("M", "js/app.js", base_app, _rep("STATE.trdRows || []).length;", "STATE.trdRows || []).length + 2;"))],
        expect_gates=("isabi-app/build/verify_mfg.mjs", "isabi-app/build/verify_2027_horizon.mjs"), ind="trd", view="trd_sales")
    add("26 trd label string change", app=[("M", "js/app.js", base_app, _rep("String(n) + ' u'", "String(n) + '!'"))],
        expect_gates=("isabi-app/build/verify_mfg.mjs",), ind="trd", view="trd_sales")
    add("27 re logic fault", app=[("M", "js/app.js", base_app, _rep("Number(r.rent_usd || 0)", "Number(r.rent_usd || 0) * 2"))],
        expect_gates=("isabi-app/build/verify_mfg.mjs", "isabi-app/build/verify_official_only_phase2.mjs"), ind="re", view="re_leases")
    add("28 hld logic fault", app=[("M", "js/app.js", base_app, _rep("Number(r.loan_usd || 0)", "Number(r.loan_usd || 0) * 2"))],
        expect_gates=("isabi-app/build/verify_mfg.mjs", "isabi-app/build/verify_inspector_cmd_bar.mjs"), ind="hld", view="hld_loans")
    add("29 ins logic fault", app=[("M", "js/app.js", base_app, _rep("Number(r.prem_usd || 0)", "Number(r.prem_usd || 0) * 2"))],
        expect_gates=("isabi-app/build/verify_mfg.mjs", "isabi-app/build/verify_official_books_phase_b.mjs"), ind="ins", view="ins_policies", expect_tier="local")
    add("30 hsp gate + local logic pair", app=[("M", "js/app.js", base_app, _rep("Number(r.ttc_usd || 0)", "Number(r.ttc_usd || 0) + 1")),
                                               ("M", "build/verify_hsp_pos_phase2.mjs", b"a", b"b")],
        entry_gates=["isabi-app: node build/verify_hsp_pos_phase2.mjs"],
        expect_gates=("isabi-app/build/verify_hsp_pos_phase2.mjs",), ind="hsp", expect_tier="local")
    add("31 hsp local keeps client portal on all views", app=[("M", "js/app.js", base_app, _rep("Number(r.ttc_usd || 0)", "Number(r.ttc_usd || 0) + 2"))],
        expect_gates=("isabi/build/verify_client_portal_edge.mjs",), ind="hsp", expect_tier="local")
    add("32 hsp wrapper structure breaks selector", app=[("M", "js/app.js", base_app, _rep('<td class="mono">', '<td class="mono2">'))],
        expect_gates=("isabi-app/build/verify_mfg.mjs", "isabi-app/build/verify_table_craft.mjs"), ind="hsp", view="hsp_revenue")
    add("33 hsp dynamic expression change", app=[("M", "js/app.js", base_app, _rep("fmtUSD(total)", "fmtUSD(total * 1.15)"))],
        expect_gates=("isabi-app/build/verify_mfg.mjs",), ind="hsp", view="hsp_revenue")
    add("34 trd + non-hook copy inside same ind keeps tier", app=[("M", "js/app.js", base_app, _rep("Trading Sales</div>", "Auto Sales</div>"))],
        expect_gates=("isabi-app/build/verify_company_switch.mjs",), ind="trd", view="trd_sales")
    add("35 hsp totals-row selector broken", app=[("M", "js/app.js", base_app, _rep('<tr class="totals-row">', '<tr class="totals-x">'))],
        expect_gates=("isabi-app/build/verify_mfg.mjs",), ind="hsp")
    add("36 hsp official books wrapper element", app=[("M", "js/app.js", base_app, _rep('<button type="button" class="btn hsp-pos-open" data-hsp-act="open">Open POS</button>', '<span><button type="button" class="btn hsp-pos-open" data-hsp-act="open">Open POS</button></span>'))],
        expect_gates=("isabi-app/build/verify_mfg.mjs", "isabi-app/build/verify_official_only_phase2.mjs"), ind="hsp", view="hsp_revenue")

    # --- Tier 2 (Propagation): cross-industry CSS & spine view markup (37-46) ---
    add("37 spine view expenses copy", app=[("M", "js/app.js", base_app, _rep(">Expenses</div>", ">All Expenses</div>"))],
        expect_gates=("isabi-app/build/verify_page_proportions.mjs", "isabi-app/build/verify_company_switch.mjs"), view="expenses", expect_tier="propagation")
    add("37b spine overview tooltip copy", app=[("M", "js/app.js", base_app, _rep('title="Summary"', 'title="Executive summary"'))],
        expect_gates=("isabi-app/build/verify_page_proportions.mjs",), view="overview", expect_tier="propagation")
    add("38 css body font regression", app=[("M", "css/app.css", base_css, FIXTURE_CSS.replace("font-size: 14px", "font-size: 22px").encode())],
        expect_gates=("isabi-app/build/verify_page_proportions.mjs",), expect_tier="propagation")
    add("39 css :root custom property regression", app=[("M", "css/app.css", base_css, FIXTURE_CSS.replace("--muted: #666", "--muted: #fff").encode())],
        expect_gates=("isabi-app/build/verify_table_craft.mjs", "isabi-app/build/verify_page_proportions.mjs"), expect_tier="propagation")
    add("40 css :not() selector regression", app=[("M", "css/app.css", base_css, FIXTURE_CSS.replace("margin: 0; }", "margin: 99px; }").encode())],
        expect_gates=("isabi-app/build/verify_page_proportions.mjs",), expect_tier="propagation")
    add("41 css shared .kpi-lbl color regression", app=[("M", "css/app.css", base_css, FIXTURE_CSS.replace("color: green", "color: #fffe").encode())],
        expect_gates=("isabi-app/build/verify_table_craft.mjs", "isabi-app/build/verify_page_proportions.mjs"), expect_tier="propagation")
    add("41b css shared .panel-card radius regression", app=[("M", "css/app.css", base_css, FIXTURE_CSS.replace("border-radius: 6px", "border-radius: 99px").encode())],
        expect_gates=("isabi-app/build/verify_page_proportions.mjs",), expect_tier="propagation")
    add("42 css trd color red", app=[("M", "css/app.css", base_css, FIXTURE_CSS.replace("color: red", "color: yellow").encode())],
        expect_gates=("isabi-app/build/verify_table_craft.mjs", "isabi-app/build/verify_page_proportions.mjs"), ind="trd")
    add("43 css re margin regression", app=[("M", "css/app.css", base_css, FIXTURE_CSS.replace("margin: 4px", "margin: 80px").encode())],
        expect_gates=("isabi-app/build/verify_page_proportions.mjs",), ind="re")
    add("44 index.html static p copy", app=[("M", "index.html", b"<html><body><p class=\"x\">Hi</p></body></html>", b"<html><body><p class=\"x\">Hey</p></body></html>")],
        expect_gates=("isabi/build/verify_pwa_ios_contract.py", "isabi-app/build/verify_boot_saved_scope.mjs"))
    add("45 hsp + shared banner visual css pair", app=[("M", "css/app.css", base_css, FIXTURE_CSS.replace("color: darkgreen", "color: #000").replace("border: 1px solid #ccc", "border: 5px solid #ccc").encode())],
        expect_gates=("isabi-app/build/verify_page_proportions.mjs", "isabi-app/build/verify_table_craft.mjs"))
    add("46 css mfg-price-box overflow padding", app=[("M", "css/app.css", base_css, FIXTURE_CSS.replace("padding: 10px", "padding: 120px").encode())],
        expect_gates=("isabi-app/build/verify_page_proportions.mjs",), ind="mfg")

    # --- Tier 3 (Shared Core) & Forbidden narrow path fail-closed guarantees (47-64) ---
    add("47 shared kpiCard markup structural break", app=[("M", "js/app.js", base_app, _rep('<div class="kpi-val">${value}</div>', '<span class="kpi-v2">${value}</span>'))],
        expect_gates=("isabi-app/build/verify_mfg.mjs", "isabi-app/build/verify_speed_budget.mjs"))
    add("48 shared esc function change", app=[("M", "js/app.js", base_app, _rep("String(s == null ? '' : s)", "String(s || '').trim()"))],
        expect_gates=("isabi-app/build/verify_mfg.mjs", "isabi-app/build/verify_table_craft.mjs"))
    add("49 router case branch modified", app=[("M", "js/app.js", base_app, _rep("renderHospitalityRevenue('main');", "renderHospitalityRevenue('pos');"))],
        expect_gates=("isabi-app/build/verify_mfg.mjs",))
    add("50 spine expenses logic mutation", app=[("M", "js/app.js", base_app, _rep("function renderExpenses() {", "function renderExpenses() { STATE.x = 1;"))],
        expect_gates=("isabi-app/build/verify_mfg.mjs", "isabi-app/build/verify_official_books_phase_b.mjs"))
    add("51 multi-industry logic edit (hsp + trd)", app=[("M", "js/app.js", base_app, _rep("Number(r.ttc_usd || 0)", "Number(r.ttc_usd || 0) + 1").replace(b"(STATE.trdRows || []).length;", b"(STATE.trdRows || []).length + 1;"))],
        expect_gates=("isabi-app/build/verify_mfg.mjs", "isabi-app/build/verify_official_books_phase_c.mjs"))
    add("52 startup boot code changed", app=[("M", "js/app.js", base_app, _rep("  renderApp();\n})();", "  renderApp(); renderApp();\n})();"))],
        expect_gates=("isabi-app/build/verify_boot_saved_scope.mjs", "isabi-app/build/verify_mfg.mjs"))
    add("53 sw.js logic change beyond stamp", app=[("M", "sw.js", b"const SHELL_CACHE = 'isabi-mfg-v1.0.0';\n", b"const SHELL_CACHE = 'isabi-mfg-v1.0.0';\nvar x=1;\n")],
        expect_gates=("isabi/build/verify_deployed_shell.py", "isabi-app/build/verify_mfg.mjs"))
    add("54 manifest.json mutation", app=[("M", "manifest.json", b'{"name":"ISABI"}', b'{"name":"BAD"}')],
        expect_gates=("isabi/build/verify_min_shell_parity.py", "isabi/build/verify_pwa_ios_contract.py"))
    add("55 d1_store.js Edge mutation", site=[("M", "functions/_lib/d1_store.js", b"export const X = 1;\n", b"export const X = 2;\n")],
        expect_gates=("isabi/build/verify_build_ticket.mjs", "isabi/build/verify_deployed_shell.py"))
    add("56 workers api mutation", site=[("M", "functions/api/login.js", b"export function onRequest(){}\n", b"export function onRequest(){return 1;}\n")],
        expect_gates=("isabi/build/verify_client_portal_edge.mjs",))
    add("57 seed_manifest.js mutation", app=[("M", "js/seed_manifest.js", b"{}", b'{"x":1}')],
        expect_gates=("isabi-app/build/verify_mfg.mjs", "isabi-app/build/verify_speed_budget.mjs"))
    add("58 seed_core.json mutation", app=[("M", "js/seed_core.json", b"{}", b'{"x":1}')],
        expect_gates=("isabi-app/build/verify_mfg.mjs",))
    add("59 migration sql added", site=[("A", "migrations/0099_test.sql", None, b"SELECT 1;")],
        expect_gates=("isabi/build/verify_deploy_preflight.py",))
    add("60 deleted js/css asset", app=[("D", "css/app.css", base_css, None)],
        expect_gates=("isabi-app/build/verify_page_proportions.mjs", "isabi-app/build/verify_mfg.mjs"))
    add("61 renamed css asset", app=[("R100", "css/app2.css", base_css, base_css)],
        expect_gates=("isabi/build/verify_pwa_ios_contract.py",))
    add("62 i18n engine core logic mutation", app=[("M", "build/i18n_engine.js", b"function tr(x){return x;}", b"function tr(x){return '';}")],
        expect_gates=("isabi/build/verify_bundle_minify_and_i18n.py", "isabi-app/build/verify_mfg.mjs"))
    add("63 i18n search_terms edit forces shared", app=[("M", "build/i18n_dict.json", b'{"ar":{},"search_terms":{"a":["b"]}}', b'{"ar":{},"search_terms":{"a":["z"]}}')],
        expect_gates=("isabi-app/build/verify_mfg.mjs", "isabi/build/verify_bundle_minify_and_i18n.py"))
    add("64 secondary js module mutation", app=[("M", "js/rdl_reports.js", b"var r=1;", b"var r=2;")],
        expect_gates=("isabi-app/build/verify_speed_wave2b.mjs", "isabi-app/build/verify_mfg.mjs"))
    return cases


def _drill_tiers() -> tuple[str, ...]:
    """The tiers that must each carry at least 8 faults: Cross-industry visual is folded into Cosmetic by the broad rule."""
    import cosmetic_rule as CR
    return ("cosmetic", "local", "shared") if CR.broad() else ("cosmetic", "local", "propagation", "shared")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Run offline Phase 3 >=60 fault-injection drill across all 4 release tiers.")
    ap.add_argument("--json", action="store_true", help="Print JSON summary.")
    args = ap.parse_args(argv)

    ctx = _make_ctx()
    manifest = GM.load_gate_manifest()
    cases = build_fault_cases()
    results: list[dict[str, Any]] = []
    uncaught = 0
    by_tier: dict[str, int] = {"cosmetic": 0, "local": 0, "propagation": 0, "shared": 0}

    for c in cases:
        fp = RS.compute_footprint(
            c["app"],
            c["site"],
            ctx=ctx,
            entry_gates=c["entry_gates"],
            known_release_gates=KNOWN_REL,
        )
        paths = c["paths"] or [
            *[f"isabi-app/{row[1]}" for row in c["app"]],
            *[f"isabi/{row[1]}" for row in c["site"]],
        ]
        plan = RT.compute_tier_plan(
            fp,
            manifest=manifest,
            release_gates=RELEASE_GATES,
            post_sync_only_gates=POST_SYNC,
            has_shell=True,
            mode="on",
            changed_paths=paths,
            extra_entry_gates=c["entry_gates"],
        )
        ok, detail = _fault_caught(plan, manifest, c["expect_gates"], c["ind"], c["view"], c.get("expect_tier"))
        tier = str(plan.get("releaseTier") or "shared")
        by_tier[tier] = by_tier.get(tier, 0) + 1
        if not ok:
            uncaught += 1
        results.append({
            "name": c["name"],
            "tier": tier,
            "displayName": plan.get("displayName"),
            "selectedGates": len(plan.get("selectedGates") or ()),
            "mainSuites": plan.get("mainSuites"),
            "gateEnv": plan.get("gateEnv"),
            "ok": ok,
            "detail": detail,
        })

    payload = {
        "totalFaults": len(cases),
        "caught": len(cases) - uncaught,
        "uncaught": uncaught,
        "byTier": by_tier,
        "passed": len(cases) >= 60 and uncaught == 0 and all(by_tier.get(t, 0) >= 8 for t in _drill_tiers()),
    }
    if args.json:
        print(json.dumps({**payload, "results": results}, indent=2))
    else:
        for r in results:
            tag = "OK  " if r["ok"] else "MISS"
            print(f"{tag} [{r['tier']:11s}] {r['name']} -> {r['detail']}")
        print(
            f"\nDrill summary: {payload['caught']}/{payload['totalFaults']} faults caught "
            f"(uncaught={uncaught}, tiers={by_tier})"
        )
    return 0 if payload["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
