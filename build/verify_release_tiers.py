"""Gate: Release Lanes Phase 1 footprint (release_scope.compute_footprint, app_symbol_owners.py).

Checks, offline:
  1. ISABI_TIERS=off gives today's classify_diff_blobs output byte for byte (no `footprint` key); shadow adds it and
     never changes `tier`.
  2. Ownership on a fixture shaped like js/app.js: view-labelled dispatch, fall-through, the Manufacturing slot,
     the shared spine, industry objects, window exports, string references, duplicates, unreferenced code.
  3. Seeded faults (plan Phase 1): small broken diffs. Each must classify at or above its true tier
     (cosmetic < propagation / local < shared); positive controls show the narrow kinds still happen.
  4. The same on the real isabi-app js/app.js and css/app.css next to this repo (a few cases; skipped with a note
     when the sibling checkout is missing, never passed silently: the count of real cases is printed).

Run: python build/verify_release_tiers.py
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
BUILD = Path(__file__).resolve().parent
sys.path.insert(0, str(BUILD))

_TMP_CACHE = tempfile.mkdtemp(prefix="isabi-fp-cache-")
os.environ["ISABI_FOOTPRINT_CACHE_DIR"] = _TMP_CACHE

import app_symbol_owners as ASO  # noqa: E402
import release_scope as RS  # noqa: E402

RANK = {"cosmetic": 0, "propagation": 1, "local": 2, "shared": 3}   # the classifier's own order (release_scope._KIND_RANK)
# The owner's yes, tier by tier (Release Lanes Phase 5, D4 2026-12-10): release_scope.TIERS_DEFAULT must equal this.
# Switching a tier on edits both lines in one change and dates the owner's yes here; build/tier_shadow_report.py
# says which tiers are ready. 2026-12-10: no tier switched on (the shadow log had no narrow lead batch yet).
OWNER_TIERS_DEFAULT = "shadow"
# The phone notice drill comes before any tier goes on (owner 2026-12-10, "#2"): `release_batch.py sweep-drill`'s
# receipt (when, how many THEO devices took it) and the owner's word that it arrived. Check 1c refuses a default with
# a live tier while this is empty.
OWNER_PHONE_DRILL = ""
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


FIXTURE_APP = """(function () {
  'use strict';
  const STATE = { view: 'overview', company: 'wtc', hspRows: [], trdRows: [] };
  const HUB_CATALOG = [
    { id: 'overview', title: 'Overview', group: 'exec', tabs: [{ view: 'overview', label: 'Performance' }] },
    { id: 'sales', title: 'Sales', group: 'commercial', tabs: [
      { view: 'sales', match: ['sales', 'sales_analytics'], label: 'Sales' },
      { view: 'group_transfers', label: 'Group Transfers', mfgOnly: true }
    ] },
    { id: 'expenses', title: 'Expenses', group: 'commercial', tabs: [{ view: 'expenses', label: 'Expenses' }] },
    { id: 'hsp_revenue', title: 'Revenue', group: 'commercial', industry: 'Hospitality & Resorts', tabs: [
      { view: 'hsp_revenue', label: 'Revenue' }, { view: 'hsp_pos', label: 'POS' }
    ] },
    { id: 'trd_sales', title: 'Trading', group: 'commercial', industry: 'Automotive & Heavy Trading', tabs: [{ view: 'trd_sales', label: 'Sales' }] }
  ];
  const INDUSTRY_SIDEBAR_SPEC = {
    'Manufacturing': { grp1: 'a', grp2: 'b', slots: [{ hub: 'sales', view: 'sales', label: 'Sales' }] },
    'Hospitality & Resorts': { grp1: 'a', grp2: 'b', slots: [{ hub: 'hsp_revenue', view: 'hsp_revenue', label: 'Revenue' }] },
    'Automotive & Heavy Trading': { grp1: 'a', grp2: 'b', slots: [{ hub: 'trd_sales', view: 'trd_sales', label: 'Sales' }] }
  };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, c => '&#' + c.charCodeAt(0) + ';'); }
  function fmtUSD(n) { return '$' + Number(n || 0).toFixed(2); }
  function kpiCard(label, value) {
    return `<div class="kpi-card"><div class="kpi-lbl">${esc(label)}</div><div class="kpi-val">${value}</div></div>`;
  }
  function hspTotals(rows) { return rows.reduce((a, r) => a + Number(r.ttc_usd || 0), 0); }
  function computeHspRate() { return 1.11; }
  const HSP_RATE = computeHspRate();
  const HSP_LABELS = { venue: 'Venue', till: 'Till' };
  function statusPill(ok) { return `<span class="pill ${ok ? 'tone-ok' : 'tone-bad'}"><b class="status-${ok ? 'on' : 'off'}">.</b></span>`; }
  function hspLabelForTrd(n) { return n > 1 ? 'Units' : 'Unit'; }
  function hspRowHasTotals(html) { return html.includes('<tr class="totals-row">') || html === '<b class="nil"></b>'; }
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
      <table class="ledger-table"><tbody>${rows.map(r => `<tr class="rrow"><td class="mono">${esc(r.id)}</td><td class="r">${fmtUSD(r.ttc_usd)}</td></tr>`).join('')}</tbody></table>
      <script>window.__hspInline = 1;</script>
    </div>`;
  }
  function trdUnitCount() { return (STATE.trdRows || []).length; }
  function renderTradingSales(mode) {
    return `<div class="panel-card trd-sales-panel"><div class="panel-title">Trading Sales</div>${kpiCard(hspLabelForTrd(trdUnitCount()), String(trdUnitCount()))}</div>`;
  }
  function renderSales() {
    return `<div class="panel-card mfg-sales-panel"><span class="sales-chip">Sales</span>${kpiCard('Tickets', '0')}</div>`;
  }
  function renderExpenses() { return `<div class="panel-card exp-panel" title="All costs">Expenses</div>`; }
  function renderOverview() { return `<div class="panel-card ov-panel">${kpiCard('Revenue', fmtUSD(0))}${statusPill(true)}</div>`; }
  function buildActiveWorkspaceViewHtml() {
    let wsHtml = '';
    switch (STATE.view) {
      case 'overview': wsHtml = renderOverview(); break;
      case 'sales':
      case 'sales_analytics': wsHtml = renderSales(); break;
      case 'expenses': wsHtml = renderExpenses(); break;
      case 'hsp_revenue':
      case 'hsp_pos': wsHtml = renderHospitalityRevenue('main'); break;
      case 'trd_sales': wsHtml = renderTradingSales('main'); break;
      default: wsHtml = renderOverview();
    }
    return wsHtml;
  }
  function openHspPos() { STATE.posOpen = true; }
  function wireWorkspace(root) {
    root.addEventListener('click', e => {
      if (e.target.closest('.hsp-pos-open')) openHspPos();
      const r = document.getElementById('hspRevRoot');
      if (r) r.classList.toggle('is-open', Boolean(STATE.posOpen));
    });
  }
  function unusedHelper() { return 1; }
  function renderApp() {
    const el = document.getElementById('ws');
    el.innerHTML = buildActiveWorkspaceViewHtml();
    wireWorkspace(el);
  }
  window.MFG_HOSPITALITY = { compute: () => ({ total: hspTotals(STATE.hspRows || []) }) };
  window.__mfgEsc = esc;
  renderApp();
})();
"""

FIXTURE_GATE = """
await page.locator('.kpi-val').first().textContent();
const rows = document.querySelectorAll('.rrow');
const act = document.querySelector('[data-hsp-act]');
const k = 'x'; document.querySelector(`.row-${k}`);
check(/class="mono"/.test(await page.content()), 'ids are mono');
"""

FIXTURE_OTHER_MODULE = """window.MFG_X = { render: () => `<div class="shared-banner">x</div>` };"""

FIXTURE_CSS = """
:root { --muted: #666; }
body { font-size: 14px; }
.kpi-card { padding: 8px; }
.hsp-rev-panel { border: 1px solid #ccc; }
.trd-sales-panel { margin: 4px; }
.shared-banner { color: red; }
.never-written { color: blue; }
@media (max-width: 600px) { .hsp-rev-panel { padding: 4px; } }
.trd-sales-panel { color: red; }
.trd-sales-panel { color: blue; }
.tone-ok { color: green; }
.status-on { color: teal; }
button:not(.hsp-rev-panel) { margin: 0; }
"""


PRE_PHASE1 = "166d96c"   # isabi main just before Release Lanes Phase 1: today's classifier, for the off-parity check


def _load_pre_phase1_scope():
    """release_scope.py as it was before Phase 1, imported from git as its own module (None when not in this clone)."""
    import importlib.util
    import subprocess
    r = subprocess.run(["git", "--no-optional-locks", "show", f"{PRE_PHASE1}:build/release_scope.py"], cwd=str(BUILD.parent),
                       capture_output=True, timeout=60, check=False)
    if r.returncode != 0 or not r.stdout:
        return None
    p = Path(_TMP_CACHE) / "release_scope_pre_phase1.py"
    p.write_bytes(r.stdout)
    spec = importlib.util.spec_from_file_location("release_scope_pre_phase1", p)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)  # type: ignore[union-attr]
    return mod


def _key(b: bytes) -> str:
    return hashlib.sha1(b).hexdigest()


def fixture_ctx(base_app: bytes, head_app: bytes, gate: str = FIXTURE_GATE) -> RS.FootprintContext:
    hook_src = {_key(base_app): ("runtime", base_app), _key(head_app): ("runtime", head_app),
                _key(gate.encode()): ("gate", gate.encode())}
    markup_src = {_key(FIXTURE_OTHER_MODULE.encode()): FIXTURE_OTHER_MODULE.encode()}
    return RS.FootprintContext(app_js=lambda which: base_app if which == "base" else head_app,
                               hook_sources=lambda: hook_src, markup_sources=lambda: markup_src)


def fp_app(head_text: str, base_text: str = FIXTURE_APP, extra_app=(), site=()) -> dict:
    b, h = base_text.encode(), head_text.encode()
    changes = [("M", "js/app.js", b, h)] if b != h else []
    changes += list(extra_app)
    return RS.compute_footprint(changes, list(site), ctx=fixture_ctx(b, h), known_release_gates=set())


def fp_files(app=(), site=(), base_app: str = FIXTURE_APP) -> dict:
    b = base_app.encode()
    return RS.compute_footprint(list(app), list(site), ctx=fixture_ctx(b, b), known_release_gates=set())


def rep(old: str, new: str, text: str = FIXTURE_APP) -> str:
    assert text.count(old) == 1, f"fixture edit not unique: {old!r} ({text.count(old)})"
    return text.replace(old, new)


def at_least(fp: dict, kind: str) -> bool:
    return RANK[fp["kind"]] >= RANK[kind]


# ---------------------------------------------------------------------------- 0. the broad Cosmetic rule
# The owner's yes (2026-12-11, "Build #1" of session 3e4d6a53): Cosmetic is any change, in any number of industries,
# display logic included, unless it touches numbers, saved data, access or a save button (cosmetic_rule.py).
# cosmetic_rule.RULE_DEFAULT must equal this; `strict` restores the Phase 1 rule exactly (check 0b).
OWNER_COSMETIC_RULE = "broad"
PRE_BROAD = "9cd11bb"   # isabi main just before the broad rule: the Phase 1 classifier, for the strict-parity check

FIXTURE_BROAD = rep("  function unusedHelper() { return 1; }\n", """  function unusedHelper() { return 1; }
  function appStoreSetRaw(k, v) { localStorage.setItem(k, v); }
  function saveLocalAuthAndRecords() { appStoreSetRaw('recs', JSON.stringify(STATE.customRecords)); }
  function saveHspRow(r) { STATE.customRecords.push(r); saveLocalAuthAndRecords(); }
  function onHspSaveClick(e) { const r = { id: 'x' }; saveHspRow(r); }
  function isOwner() { return STATE.role === 'owner'; }
  function fmtLbp(n) { return Math.round(Number(n || 0)) + ' LBP'; }
  function renderVenueNotes(note, seat) {
    const tone = note ? 'tone-ok' : 'tone-bad';
    const ownerBtn = isOwner() ? `<button type="button" class="btn venue-owner-tool">Tools</button>` : '';
    return `<div class="venue-notes ${tone}" title="Notes">${esc(note)}${ownerBtn}
      <button type="button" class="btn venue-save" onclick="onHspSaveClick(event)">Save</button>
      <input type="text" name="venue_note" class="venue-input" value="${esc(note)}">
      <span class="venue-fig">${fmtUSD(STATE.hspRows.length)}</span>
      <i class="venue-mark" data-hsp-act="${note}"></i><textarea class="venue-ta">${esc(note)}</textarea>
      <a class="venue-keep" onclick="onHspSaveClick('${note}')">keep</a><a class="venue-peek" onclick="statusPill('${note}')">peek</a>
    </div>`;
  }
""")
FIXTURE_BROAD = FIXTURE_BROAD.replace("function renderOverview() { return `<div class=\"panel-card ov-panel\">${kpiCard('Revenue', fmtUSD(0))}${statusPill(true)}</div>`; }",
                                      "function renderOverview() { return `<div class=\"panel-card ov-panel\">${kpiCard('Revenue', fmtUSD(0))}${statusPill(true)}${renderVenueNotes('n', 'u1')}</div>`; }")
FIXTURE_MODULE = """(function () {
  'use strict';
  function esc(s) { return String(s == null ? '' : s); }
  function paletteRow(item) { return `<li class="cp-row ${item.hot ? 'is-hot' : ''}">${esc(item.label)}</li>`; }
  function paletteHtml(items) { return `<ul class="cp-list">${items.map(paletteRow).join('')}</ul>`; }
  function persistRecent(items) { fetch('./api/palette', { method: 'POST', body: JSON.stringify(items) }); }
  function loadIcons(url) { return fetch(url); }
  window.MFG_PALETTE = { html: paletteHtml, save: persistRecent };
  document.addEventListener('keydown', () => {});
})();
"""


def section_broad_rule() -> None:
    """0. The broad Cosmetic rule (cosmetic_rule.py): owner pin, strict parity with the Phase 1 classifier, seeded faults
    by what a mistake would cost, positive controls, modules and the translation engine, tier plans, real js/app.js."""
    import cosmetic_rule as CR
    print("0. the broad Cosmetic rule (cosmetic_rule.py)")
    os.environ.pop(CR.RULE_ENV, None)
    check(CR.RULE_DEFAULT == OWNER_COSMETIC_RULE and CR.rule_setting() == OWNER_COSMETIC_RULE,
          f"0a with ISABI_COSMETIC_RULE unset the rule is the owner's ({CR.RULE_DEFAULT!r})")
    for word, want in (("strict", "strict"), ("off", "strict"), ("weird", "strict"), ("broad", "broad"), (" BROAD ", "broad")):
        os.environ[CR.RULE_ENV] = word
        if CR.rule_setting() != want:
            check(False, f"0a2 ISABI_COSMETIC_RULE={word!r} reads as {want} (got {CR.rule_setting()})")
    os.environ.pop(CR.RULE_ENV, None)
    check(True, "0a2 strict, off and any unknown word read as the Phase 1 rule (the narrower Cosmetic); broad reads as broad")

    # 0b. strict is byte for byte the Phase 1 classifier (release_scope.py before the broad rule).
    import importlib.util
    r = subprocess.run(["git", "--no-optional-locks", "show", f"{PRE_BROAD}:build/release_scope.py"], cwd=str(BUILD.parent),
                       capture_output=True, timeout=60, check=False)
    strict_cases = [
        ("markup", fp_inputs(rep("Venue Revenue</div>", "Venue Takings</div>"))),
        ("logic", fp_inputs(rep("n > 1 ? 'Units' : 'Unit'", "n > 1 ? 'Pieces' : 'Piece'"))),
        ("shared helper tag", fp_inputs(rep('<div class="kpi-lbl">${esc(label)}</div>', '<div class="kpi-lbl"><b>${esc(label)}</b></div>'))),
        ("css all", ([("M", "css/app.css", FIXTURE_CSS.encode(), FIXTURE_CSS.replace("font-size: 14px", "font-size: 15px").encode())], [])),
        ("index", ([("M", "index.html", b"<html><body><p class=\"x\">Hi</p></body></html>", b"<html><body><p class=\"x\">Hello</p></body></html>")], [])),
        ("module", ([("M", "js/command_palette.js", FIXTURE_MODULE.encode(), FIXTURE_MODULE.replace("is-hot", "is-warm").encode())], [])),
        ("engine", ([("M", "build/i18n_engine.js", b"function tr(s){ return s; }\n})();\n", b"function tr(s){ return s + ''; }\n})();\n")], [])),
    ]
    if r.returncode != 0 or not r.stdout:
        print(f"  NOTE release_scope.py of {PRE_BROAD} not in this clone: 0b skipped")
    else:
        p = Path(_TMP_CACHE) / "release_scope_pre_broad.py"
        p.write_bytes(r.stdout)
        spec = importlib.util.spec_from_file_location("release_scope_pre_broad", p)
        pre = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(pre)  # type: ignore[union-attr]
        os.environ[CR.RULE_ENV] = "strict"
        try:
            same = []
            for label, (app, site) in strict_cases:
                b_app = next((c[2] for c in app if c[1] == "js/app.js"), FIXTURE_APP.encode())
                h_app = next((c[3] for c in app if c[1] == "js/app.js"), FIXTURE_APP.encode())
                now = RS.compute_footprint(app, site, ctx=fixture_ctx(b_app, h_app), known_release_gates=set())
                old = pre.compute_footprint(app, site, ctx=pre.FootprintContext(app_js=lambda w, b=b_app, h=h_app: b if w == "base" else h,
                                                                                 hook_sources=fixture_ctx(b_app, h_app)._hook_sources,
                                                                                 markup_sources=fixture_ctx(b_app, h_app)._markup_sources),
                                            known_release_gates=set())
                same.append((label, json.dumps(now, sort_keys=True) == json.dumps(old, sort_keys=True)))
        finally:
            os.environ.pop(CR.RULE_ENV, None)
        check(all(ok for _l, ok in same), f"0b ISABI_COSMETIC_RULE=strict gives byte for byte the footprint of release_scope.py at {PRE_BROAD} ({same})")

    # 0c. seeded faults by cost: each must stay at or above One industry (single owner) or Shared core.
    print("0c. seeded faults (a mistake would cost money, data or access): never Cosmetic")
    bfaults: list[tuple[str, dict, str, str]] = []

    def bfault(label: str, fp: dict, true_kind: str, cat: str = "") -> None:
        bfaults.append((label, fp, true_kind, cat))
        ok = at_least(fp, true_kind) and (not cat or cat in fp.get("why", "") or any(cat in str(u.get("why", "")) for u in fp.get("units", [])))
        check(ok, f"0c fault: {label}: {fp['kind']} (true {true_kind}{', ' + cat if cat else ''}) [{fp.get('why', '')[:100]}]")

    B = FIXTURE_BROAD

    def fb(old: str, new: str, extra_app=()) -> dict:
        return fp_app(rep(old, new, B), base_text=B, extra_app=extra_app)

    bfault("arithmetic in a shared display helper", fb("const tone = note ? 'tone-ok' : 'tone-bad';", "const tone = note.length - 1 ? 'tone-ok' : 'tone-bad';"), "shared", "Numbers")
    bfault("which figure a slot shows (fmtUSD argument)", fb("${fmtUSD(STATE.hspRows.length)}", "${fmtUSD(STATE.hspRows.length + 1)}"), "shared", "Numbers")
    bfault("a figure slot moved to another place (the figure under another label)",
           fp_app(rep('<span class="venue-fig">${fmtUSD(STATE.hspRows.length)}</span>', '<span class="venue-fig"></span>',
                      rep('title="Notes">${esc(note)}', 'title="Notes">${fmtUSD(STATE.hspRows.length)}${esc(note)}', B)), base_text=B), "shared", "Numbers")
    bfault("rounding changed (toFixed precision)", fp_app(rep("Number(n || 0).toFixed(2)", "Number(n || 0).toFixed(0)", B), base_text=B), "shared", "Numbers")
    bfault("a formatter's own logic (fmtLbp)", fb("Math.round(Number(n || 0)) + ' LBP'", "Math.floor(Number(n || 0)) + ' LBP'"), "shared", "Numbers")
    bfault("a money word in a changed condition", fb("const tone = note ? 'tone-ok' : 'tone-bad';", "const tone = note && r.ttc_usd ? 'tone-ok' : 'tone-bad';"), "shared", "Numbers")
    bfault("a number API added (reduce)", fb("const tone = note ? 'tone-ok' : 'tone-bad';", "const tone = [note].reduce((a, b) => a || b, '') ? 'tone-ok' : 'tone-bad';"), "shared", "Numbers")
    bfault("a regular expression that reads digits", fb("const tone = note ? 'tone-ok' : 'tone-bad';", "const tone = /\\d+/.test(note) ? 'tone-ok' : 'tone-bad';"), "shared", "Numbers")
    bfault("a sum in one industry (hspTotals)", fp_app(rep("a + Number(r.ttc_usd || 0)", "a - Number(r.ttc_usd || 0)", B), base_text=B), "local", "Numbers")
    bfault("a storage write added to a display helper", fb("const tone = note ? 'tone-ok' : 'tone-bad';", "const tone = note ? 'tone-ok' : 'tone-bad'; localStorage.setItem('n', note);"), "shared", "Saved data")
    bfault("a call to the save path added", fb("const tone = note ? 'tone-ok' : 'tone-bad';", "const tone = note ? 'tone-ok' : 'tone-bad'; if (seat) saveLocalAuthAndRecords();"), "shared", "Saved data")
    bfault("a saved STATE field written", fb("const tone = note ? 'tone-ok' : 'tone-bad';", "const tone = note ? 'tone-ok' : 'tone-bad'; STATE.customRecords.x = 1;"), "shared", "Saved data")
    bfault("a POST added", fb("const tone = note ? 'tone-ok' : 'tone-bad';", "const tone = note ? 'tone-ok' : 'tone-bad'; fetch('./x', { method: 'POST' });"), "shared", "Saved data")
    bfault("an /api/ address", fb("title=\"Notes\"", "title=\"Notes\" data-src=\"${'./api/notes'}\""), "shared", "Saved data")
    bfault("the save handler's own logic", fb("const r = { id: 'x' };", "const r = { id: 'y' };"), "shared", "Saved data")
    bfault("a saver's own logic two calls from storage", fb("STATE.customRecords.push(r);", "STATE.customRecords.unshift(r);"), "shared", "Saved data")
    bfault("another module's save-like call", fb("const tone = note ? 'tone-ok' : 'tone-bad';", "const tone = note ? 'tone-ok' : 'tone-bad'; window.MFG_X.saveNote(note);"), "shared", "Saved data")
    bfault("an access check removed", fb("const ownerBtn = isOwner() ? ", "const ownerBtn = true ? "), "shared", "Access")
    bfault("an access word in a changed condition (seat)", fb("const tone = note ? 'tone-ok' : 'tone-bad';", "const tone = seat ? 'tone-ok' : 'tone-bad';"), "shared", "Access")
    bfault("an access check's own logic", fb("return STATE.role === 'owner';", "return STATE.role !== 'guest';"), "shared", "Access")
    bfault("a form field added", fb('<input type="text" name="venue_note"', '<input type="hidden" name="venue_id" value="x"><input type="text" name="venue_note"'), "shared", "Save button")
    bfault("a form field's name changed", fb('name="venue_note"', 'name="venue_memo"'), "shared", "Save button")
    bfault("a button becomes submit", fb('<button type="button" class="btn venue-save"', '<button type="submit" class="btn venue-save"'), "shared", "Save button")
    bfault("the save button's handler removed", fb(' onclick="onHspSaveClick(event)">Save', '>Save'), "shared", "Save button")
    bfault("an inline handler calling the save path added", fb('class="btn venue-owner-tool">Tools', 'class="btn venue-owner-tool" onclick="saveHspRow({})">Tools'), "shared", "Save button")
    bfault("an inline handler calling code this file does not declare", fb('class="btn venue-owner-tool">Tools', 'class="btn venue-owner-tool" onclick="mysteryFn()">Tools'), "shared", "Save button")
    bfault("a class a gate reads removed (kpi-val)", fp_app(rep('<div class="kpi-val">', '<div class="kpi-value">', B), base_text=B), "shared", "Save button")
    bfault("a data-* value a gate reads", fp_app(rep('data-hsp-act="open"', 'data-hsp-act="show"', B), base_text=B), "local", "Save button")
    bfault("a form field's value built from another expression", fb('value="${esc(note)}"', 'value="${esc(String(note))}"'), "shared", "Save button")
    bfault("a textarea's text built from another expression", fb('venue-ta">${esc(note)}</textarea>', 'venue-ta">${esc(String(note))}</textarea>'), "shared", "Save button")
    bfault("a data-* value a gate reads, built at run time", fb('data-hsp-act="${note}"', 'data-hsp-act="${String(note)}"'), "shared", "Save button")
    bfault("the argument an inline save handler gets", fb("onHspSaveClick('${note}')", "onHspSaveClick('${String(note)}')"), "shared", "Save button")
    bfault("a <form> added to markup", fb('<span class="venue-fig">', '<form class="venue-f"></form><span class="venue-fig">'), "shared", "Unknown")
    bfault("a <script> added to markup", fb('<span class="venue-fig">', '<script>window.__v = 1;</script><span class="venue-fig">'), "shared", "Unknown")
    bfault("start-up code (plumbing) under the broad rule", fp_app(rep("  renderApp();\n})();", "  renderApp();\n  renderApp();\n})();", B), base_text=B), "shared")
    bfault("a core declaration (dispatcher) under the broad rule", fp_app(rep("renderHospitalityRevenue('main'); break;", "renderHospitalityRevenue('pos'); break;", B), base_text=B), "shared")
    bfault("eval under the broad rule", fb("const tone = note ? 'tone-ok' : 'tone-bad';", "const tone = eval('1') ? 'tone-ok' : 'tone-bad';"), "shared")
    bfault("a new value computed at start-up under the broad rule", fp_app(rep("  const HSP_LABELS = {", "  const HSP_W = computeHspRate();\n  const HSP_LABELS = {", B), base_text=B), "shared")
    bfault("a declaration removed under the broad rule", fp_app(B.replace("  function unusedHelper() { return 1; }\n", ""), base_text=B), "shared")
    bfault("a new helper that computes a total", fb("  function isOwner() {", "  function rowsTotal(rows) { return rows.reduce((a, r) => a + r.n, 0); }\n  function isOwner() {"), "shared", "Numbers")
    bfault("an Edge function", fp_files(site=[("M", "functions/_lib/d1_store.js", b"export const A = 1;\n", b"export const A = 2;\n")], base_app=B), "shared")
    bfault("a seed file", fp_files(app=[("M", "js/seed_manifest.js", b"a", b"b")], base_app=B), "shared")
    bfault("sw.js beyond its stamp", fp_files(app=[("M", "sw.js", b"const SHELL_CACHE = 'isabi-mfg-v1.0.0';\n", b"const SHELL_CACHE = 'isabi-mfg-v1.0.0';\nself.skipWaiting();\n")], base_app=B), "shared")
    bfault("server.py", fp_files(app=[("M", "server.py", b"a = 1\n", b"a = 2\n")], base_app=B), "shared")
    bfault("release tooling (cosmetic_rule.py itself)", fp_files(site=[("M", "build/cosmetic_rule.py", b"a = 1\n", b"a = 2\n")], base_app=B), "shared")
    bfault("a sign-in module", fp_files(app=[("M", "js/totp_auth.js", b"(function () { function a() { return 1; } })();", b"(function () { function a() { return 2; } })();")], base_app=B), "shared", "Access")
    bfault("the client portal module", fp_files(app=[("M", "js/client_portal.js", b"(function () { function a() { return 1; } })();", b"(function () { function a() { return 2; } })();")], base_app=B), "shared", "Access")
    bfault("a module that is not one IIFE", fp_files(app=[("M", "js/daily_ops.js", b"var a=1;", b"var a=2;")], base_app=B), "shared")
    bfault("a module's saver", fp_files(app=[("M", "js/command_palette.js", FIXTURE_MODULE.encode(), FIXTURE_MODULE.replace("body: JSON.stringify(items)", "body: JSON.stringify(items.slice(0))").encode())], base_app=B), "shared", "Saved data")
    bfault("a module's start-up statement", fp_files(app=[("M", "js/command_palette.js", FIXTURE_MODULE.encode(), FIXTURE_MODULE.replace("'keydown', () => {}", "'keyup', () => {}").encode())], base_app=B), "shared")
    bfault("a module's read-only fetch made a POST", fp_files(app=[("M", "js/command_palette.js", FIXTURE_MODULE.encode(), FIXTURE_MODULE.replace("return fetch(url);", "return fetch(url, { method: 'PUT' });").encode())], base_app=B), "shared", "Saved data")
    bfault("the translation engine's language switch", fp_files(app=[("M", "build/i18n_engine.js", b"function setLang(l){ localStorage.setItem('lang', l); }\nfunction tr(s){ return s; }\n})();\n",
                                                                     b"function setLang(l){ localStorage.setItem('lang', l + ''); }\nfunction tr(s){ return s; }\n})();\n")], base_app=B), "shared", "Saved data")
    check(len(bfaults) >= 40, f"0c at least 40 broad seeded faults ({len(bfaults)})")

    # 0d. positive controls: display logic and the same looks in many industries are Cosmetic now.
    print("0d. positive controls (display only): Cosmetic, with the click-through when logic changed")

    def bpos(label: str, fp: dict, industries, click: bool) -> None:
        check(fp["kind"] == "cosmetic" and fp["industries"] == industries and bool(fp.get("clickThrough")) == click,
              f"0d control: {label}: {fp['kind']} {fp['industries']} click={fp.get('clickThrough')} (want cosmetic {industries} click={click}) [{fp.get('why', '')[:90]}]")

    bpos("a tone ternary in a shared helper (statusPill)", fp_app(rep("${ok ? 'tone-ok' : 'tone-bad'}", "${ok ? 'tone-ok' : 'tone-warn'}", B), base_text=B), "all", True)
    bpos("label logic in a Trading helper", fp_app(rep("n > 1 ? 'Units' : 'Unit'", "n > 1 ? 'Pieces' : 'Piece'", B), base_text=B), "all", True)
    bpos("a wrapper tag in a shared helper (kpiCard)", fp_app(rep('<div class="kpi-lbl">${esc(label)}</div>', '<div class="kpi-lbl"><b>${esc(label)}</b></div>', B), base_text=B), "all", True)
    bpos("a new display helper used by the overview", fp_app(rep("  function renderOverview() { return `<div class=\"panel-card ov-panel\">",
                                                                 "  function ovNote() { return `<p class=\"ov-note\">Hi</p>`; }\n  function renderOverview() { return `<div class=\"panel-card ov-panel\">${ovNote()}", B), base_text=B), "all", True)
    bpos("a display condition in a shared screen piece", fb("const tone = note ? 'tone-ok' : 'tone-bad';", "const tone = note && note.trim() ? 'tone-ok' : 'tone-bad';"), "all", True)
    bpos("a button whose inline handler only displays", fb('class="btn venue-owner-tool">Tools', 'class="btn venue-owner-tool" onclick="statusPill(true)">Tools'), "all", True)
    bpos("a slot of text (not a figure) changed", fb("${esc(note)}${ownerBtn}", "${esc(String(note))}${ownerBtn}"), "all", True)
    bpos("the argument a display-only inline handler gets", fb("statusPill('${note}')", "statusPill('${String(note)}')"), "all", True)
    hsp_disp = ("const lbl = HSP_LABELS.venue;", "const lbl = mode === 'pos' ? 'POS' : HSP_LABELS.venue;")
    bpos("one industry's display logic (hsp)", fp_app(rep(*hsp_disp, B), base_text=B), ["hsp"], True)
    bfault("a cash till word in one industry's condition", fp_app(rep("const lbl = HSP_LABELS.venue;", "const lbl = HSP_LABELS.till;", B), base_text=B), "local", "Numbers")
    bpos("CSS every industry runs", fp_files(app=[("M", "css/app.css", FIXTURE_CSS.encode(), FIXTURE_CSS.replace("font-size: 14px", "font-size: 15px").encode())], base_app=B), "all", True)
    bpos("index.html copy", fp_files(app=[("M", "index.html", b"<html><body><p class=\"x\">Hi</p></body></html>", b"<html><body><p class=\"x\">Hello</p></body></html>")], base_app=B), "all", True)
    bpos("copy in one industry stays as before (no click-through)", fp_app(rep("Venue Revenue</div>", "Venue Takings</div>", B), base_text=B), ["hsp"], False)
    bpos("new translations stay as before", fp_files(app=[("M", "build/i18n_dict.json", b'{"ar": {}}', b'{"ar": {"Save": "x"}}')], base_app=B), "all", False)
    mod_disp = fp_files(app=[("M", "js/command_palette.js", FIXTURE_MODULE.encode(), FIXTURE_MODULE.replace("item.hot ? 'is-hot' : ''", "item.hot ? 'is-hot' : 'is-cold'").encode())], base_app=B)
    bpos("a module's display logic", mod_disp, "all", True)
    check("isabi-app/build/verify_command_palette.mjs" in (mod_disp.get("gates") or []) or any(g.endswith("command_palette.mjs") for g in mod_disp.get("gates") or []),
          f"0d a module's display change carries the module's own gates ({mod_disp.get('gates')})")
    eng = fp_files(app=[("M", "build/i18n_engine.js", b"function setLang(l){ localStorage.setItem('lang', l); }\nfunction tr(s){ return s; }\n})();\n",
                        b"function setLang(l){ localStorage.setItem('lang', l); }\nfunction tr(s){ return s.trim(); }\n})();\n")], base_app=B)
    bpos("translation engine display logic", eng, "all", True)
    check(any(g.endswith("verify_i18n_templates.mjs") for g in eng.get("gates") or []), f"0d the engine change runs the i18n template gate ({eng.get('gates')})")
    combo = fp_app(rep("a + Number(r.ttc_usd || 0)", "a - Number(r.ttc_usd || 0)", rep("${ok ? 'tone-ok' : 'tone-bad'}", "${ok ? 'tone-ok' : 'tone-warn'}", B)), base_text=B)
    check(combo["kind"] == "shared", f"0d hsp numbers beside display logic every industry runs is Shared core ({combo['kind']}: {combo['why'][:80]})")
    os.environ[CR.RULE_ENV] = "strict"
    try:
        st_logic = fp_app(rep("${ok ? 'tone-ok' : 'tone-bad'}", "${ok ? 'tone-ok' : 'tone-warn'}", B), base_text=B)
    finally:
        os.environ.pop(CR.RULE_ENV, None)
    check(st_logic["kind"] == "shared" and "clickThrough" not in st_logic and "rule" not in st_logic,
          f"0d the same display logic under ISABI_COSMETIC_RULE=strict is Shared core, as in Phase 1 ({st_logic['kind']})")

    # 0e. the network reader: reads are not writes; anything it cannot pin to GET writes.
    tk = RS._tokenize_js_ast
    check(not CR.direct_write(tk("function a(u) { return fetch(u); }"))
          and not CR.direct_write(tk("function a(u) { return fetch(u, { cache: 'no-store' }); }"))
          and not CR.direct_write(tk("function a(u) { return fetch(u, { method: 'GET' }); }"))
          and not CR.direct_write(tk("function a(u) { const x = new XMLHttpRequest(); x.open('GET', u); x.send(); }"))
          and CR.direct_write(tk("function a(u) { return fetch(u, { method: 'POST' }); }")) == "fetch"
          and CR.direct_write(tk("function a(u, o) { return fetch(u, o); }")) == "fetch"
          and CR.direct_write(tk("function a(u, o) { return fetch(u, { ...o }); }")) == "fetch"
          and CR.direct_write(tk("function a(u, m) { return fetch(u, { method: m }); }")) == "fetch"
          and CR.direct_write(tk("function a(u) { const x = new XMLHttpRequest(); x.open('POST', u); }")) == "XMLHttpRequest"
          and CR.direct_write(tk("function a() { localStorage.setItem('k', 1); }")) == "localStorage.setItem"
          and CR.direct_write(tk("function a() { const s = localStorage; }")) == "localStorage handed on"
          and not CR.direct_write(tk("function a() { return localStorage.getItem('k'); }")),
          "0e storage and network: reads (GET, getItem) are no writes; POST, options in a variable, a spread, setItem and a handed-on storage object write")
    check(CR.money_word("hspTotalsUSD") == "totals" and CR.access_word("canEditShifts") and CR.access_word("signOutNow")
          and not CR.access_word("renderSpinner") and not CR.money_word("summaryRow") and CR.numbers_name("fmtDateDMY")
          and not CR.numbers_name("renderExpenses") and CR.numbers_name("hspTotals") and not CR.access_name("ORIGIN_PIN_SVG"),
          "0e words: camelCase parts, sign-in bigrams, screen pieces judged by their change, formatters and money helpers as a whole")

    # 0f. tier plans: Cosmetic with the click-through runs verify_mfg desktop filtered to its industries and views.
    import gate_manifest as GM
    import release_tiers as RT
    import sync_app as SA
    m_doc = GM.load_gate_manifest()
    p_click = RT.compute_tier_plan({"footprint": fp_app(rep("const lbl = HSP_LABELS.venue;", "const lbl = mode === 'pos' ? 'POS' : HSP_LABELS.venue;", B), base_text=B)},
                                   manifest=m_doc, release_gates=SA.RELEASE_GATES, post_sync_only_gates=SA.POST_SYNC_ONLY_GATES, mode="on")
    p_copy = RT.compute_tier_plan({"footprint": fp_app(rep("Venue Revenue</div>", "Venue Takings</div>", B), base_text=B)},
                                  manifest=m_doc, release_gates=SA.RELEASE_GATES, post_sync_only_gates=SA.POST_SYNC_ONLY_GATES, mode="on")
    p_all = RT.compute_tier_plan({"footprint": fp_app(rep("${ok ? 'tone-ok' : 'tone-bad'}", "${ok ? 'tone-ok' : 'tone-warn'}", B), base_text=B)},
                                 manifest=m_doc, release_gates=SA.RELEASE_GATES, post_sync_only_gates=SA.POST_SYNC_ONLY_GATES, mode="on")
    check(p_click["releaseTier"] == "cosmetic" and p_click["mainSuites"] == ["main:desktop", "main:boot"]
          and p_click["mainFilterEnv"].get("ISABI_GATE_INDUSTRIES") == "hsp" and p_click["owesPostSweep"] is True
          and p_copy["mainSuites"] == ["main:boot"] and p_all["mainSuites"] == ["main:desktop", "main:boot"]
          and "ISABI_GATE_INDUSTRIES" not in p_all["mainFilterEnv"] and not p_all["runAll"],
          f"0f Cosmetic display logic clicks through its screens (hsp filtered {p_click['mainSuites']}; every industry {p_all['mainSuites']}); copy stays boot only {p_copy['mainSuites']}")
    p_tool = RT.compute_tier_plan({"footprint": fp_app(rep("Venue Revenue</div>", "Venue Takings</div>", B), base_text=B)}, manifest=m_doc,
                                  release_gates=SA.RELEASE_GATES, post_sync_only_gates=SA.POST_SYNC_ONLY_GATES, mode="on",
                                  changed_paths=["isabi/build/cosmetic_rule.py"])
    check(p_tool["releaseTier"] == "shared" and p_tool["runAll"], "0f a change to cosmetic_rule.py itself is a forbidden narrow path (Shared core)")

    # 0g. the real js/app.js: statements injected into real declarations judged by the real index.
    app_dir = Path(os.environ.get("ISABI_APP_SRC") or (BUILD.parent.parent / "isabi-app"))
    real_js = app_dir / "js" / "app.js"
    if not real_js.is_file():
        print(f"  NOTE real checkout not found at {app_dir}: 0g skipped (0 real cases)")
        return
    src = real_js.read_bytes()
    t0 = time.time()
    ridx = CR.app_index(src)
    check(ridx is not None and len(ridx.savers) >= 100 and len(ridx.access) >= 50 and len(ridx.numbers) >= 100
          and ridx.persisted is not None and "customRecords" in ridx.persisted and "users" in ridx.persisted,
          f"0g the real index reads ({ridx.doc['counts'] if ridx else None}, {time.time() - t0:.1f}s; saved STATE fields include customRecords and users)")
    if ridx is None:
        return
    ctx = RS.git_footprint_context(BUILD.parent, app_dir, base_site="HEAD", head_site="HEAD", base_app="HEAD", head_app="HEAD")

    def body_at(name: str) -> int:
        """Offset just inside the body brace of `function name(...)` (after its parameter list), or -1."""
        start = src.find(f"function {name}(".encode())
        if start < 0:
            return -1
        i, depth = src.find(b"(", start), 0
        while 0 <= i < len(src):
            c = src[i:i + 1]
            if c == b"(":
                depth += 1
            elif c == b")":
                depth -= 1
                if depth == 0:
                    break
            i += 1
        brace = src.find(b"{", i)
        return brace + 1 if brace > 0 and src[i + 1:brace].strip() == b"" else -1

    def picks(pred, k: int) -> list[str]:
        out: list[str] = []
        for n in sorted(ridx.names):
            if len(out) >= k:
                break
            if n.startswith("window.") or RS._APP_CORE_DENY_RE.match(n) or not pred(n) or body_at(n) < 0:
                continue
            out.append(n)
        return out

    saver = picks(lambda n: n in ridx.savers and n.startswith(("save", "apply", "commit")), 1)
    fmt = picks(lambda n: n.startswith("fmt") and n in ridx.numbers, 1)
    acc = picks(lambda n: n in ridx.access and n.startswith(("can", "is")), 1)
    disp = picks(lambda n: n.startswith("render") and not ridx.kind_of(n) and n not in ridx.access, 3)
    plan = [(n, b" void 0;", "Saved data") for n in saver] + [(n, b" void 0;", "Numbers") for n in fmt] + \
           [(n, b" void 0;", "Access") for n in acc]
    if len(disp) == 3:
        plan += [(disp[0], b" const __cr = 'a' === 'b' ? 'c' : 'd';", ""), (disp[1], b" const __cr = 2 * 3;", "Numbers"),
                 (disp[2], b" saveLocalAuthAndRecords();", "Saved data")]
    # One head with every injection: one classification (about 40 s on js/app.js), one unit per declaration.
    head = src
    for name, stmt, _cat in sorted(plan, key=lambda x: -body_at(x[0])):
        at = body_at(name)
        head = head[:at] + stmt + head[at:]
    t1 = time.time()
    fp = RS.compute_footprint([("M", "js/app.js", src, head)], [], ctx=ctx, known_release_gates=set())
    by_path = {u["path"]: u for u in fp.get("units", [])}
    for name, _stmt, cat in plan:
        u = by_path.get(f"js/app.js#{name}") or {}
        if cat:
            check(u.get("kind") in ("local", "shared") and cat in str(u.get("why", "")),
                  f"0g real: a statement added to {name} is {cat} ({u.get('kind')}) [{str(u.get('why', ''))[:90]}]")
        else:
            check(u.get("kind") == "cosmetic" and u.get("clickThrough"),
                  f"0g real: display logic added to {name} is Cosmetic with the click-through ({u.get('kind')}) [{str(u.get('why', ''))[:90]}]")
    check(len(plan) >= 6, f"0g real cases run: {len(plan)} in one classification of {time.time() - t1:.1f}s (saver {saver}, formatter {fmt}, access {acc}, display {disp})")


def fp_inputs(head_text: str, base_text: str = FIXTURE_APP) -> tuple[list, list]:
    """The `(app_changes, site_changes)` of one js/app.js edit (for the strict-parity check)."""
    return [("M", "js/app.js", base_text.encode(), head_text.encode())], []


def main() -> int:
    t_start = time.time()
    os.environ.pop(RS.TIERS_ENV, None)
    section_broad_rule()
    # Sections 1-5 below pin the Phase 1 rule they were written for; section 0 above covers the broad rule.
    import cosmetic_rule as _CR
    os.environ[_CR.RULE_ENV] = "strict"

    # ---------------------------------------------------------------------------- 1. off / shadow parity
    print("1. ISABI_TIERS off / shadow")
    b, h = FIXTURE_APP.encode(), rep("Venue Revenue</div>", "Venue Takings</div>").encode()
    changes = dict(app_changes=[("M", "js/app.js", b, h), ("M", "css/app.css", FIXTURE_CSS.encode(), (FIXTURE_CSS + ".x{}").encode())],
                   site_changes=[], known_release_gates=set())
    os.environ[RS.TIERS_ENV] = "off"
    r_off = RS.classify_diff_blobs(**changes)
    os.environ[RS.TIERS_ENV] = "shadow"
    r_sh = RS.classify_diff_blobs(**changes)
    os.environ.pop(RS.TIERS_ENV, None)
    r_tier = RS._classify_tier_blobs(**changes)
    check("footprint" not in r_off and json.dumps(r_off, sort_keys=True) == json.dumps(r_tier, sort_keys=True),
          "1a ISABI_TIERS=off: classify_diff_blobs equals the tier part, no footprint key")
    pre = _load_pre_phase1_scope()
    if pre is None:
        print(f"  NOTE release_scope.py of {PRE_PHASE1} not in this clone: 1a2 skipped")
    else:
        cases = [changes,
                 dict(app_changes=[("M", "build/i18n_dict.json", b'{"ar": {}}', b'{"ar": {"Save": "x"}}')], site_changes=[], known_release_gates=set()),
                 dict(app_changes=[("M", "css/form_craft.css", b".a{x:1}", b".a{x:2}")], site_changes=[], known_release_gates=set()),
                 dict(app_changes=[], site_changes=[("M", "functions/_lib/d1_store.js", b"export const A = 1;\n", b"export const A = 2;\n")], known_release_gates=set()),
                 dict(app_changes=[("M", "js/app.js", b, rep("a + Number(r.ttc_usd || 0)", "a - Number(r.ttc_usd || 0)").encode())], site_changes=[], known_release_gates=set()),
                 dict(app_changes=[("M", "sw.js", b"const SHELL_CACHE = 'isabi-mfg-v1.0.0';", b"const SHELL_CACHE = 'isabi-mfg-v1.0.1';")], site_changes=[], known_release_gates=set())]
        real_js = Path(os.environ.get("ISABI_APP_SRC") or (BUILD.parent.parent / "isabi-app")) / "js" / "app.js"
        if real_js.is_file():
            src = real_js.read_bytes()
            cases.append(dict(app_changes=[("M", "js/app.js", src, src.replace(b"function esc(", b"function esc(__x, ", 1))], site_changes=[], known_release_gates=set()))
        os.environ[RS.TIERS_ENV] = "off"
        try:
            same = [json.dumps(pre.classify_diff_blobs(**c), sort_keys=True) == json.dumps(RS.classify_diff_blobs(**c), sort_keys=True) for c in cases]
        finally:
            os.environ.pop(RS.TIERS_ENV, None)
        check(all(same), f"1a2 ISABI_TIERS=off gives byte for byte the output of release_scope.py before Phase 1 ({PRE_PHASE1}) on {len(cases)} changes ({same})")
    r_sh_no_fp = {k: v for k, v in r_sh.items() if k != "footprint"}
    check("footprint" in r_sh and json.dumps(r_sh_no_fp, sort_keys=True) == json.dumps(r_tier, sort_keys=True),
          "1b shadow adds a footprint and leaves tier, reason, gates and scopeHash as they were")
    check(RS.TIERS_DEFAULT == OWNER_TIERS_DEFAULT and RS.tiers_setting() == RS.parse_tiers_setting(OWNER_TIERS_DEFAULT)
          and (OWNER_TIERS_DEFAULT == "shadow" or RS.parse_tiers_setting(OWNER_TIERS_DEFAULT)[1]),
          f"1c with ISABI_TIERS unset the setting is the owner's TIERS_DEFAULT ({RS.TIERS_DEFAULT!r}) and it reads as written")
    check(not RS.parse_tiers_setting(OWNER_TIERS_DEFAULT)[1] or bool(OWNER_PHONE_DRILL.strip()),
          "1c2 no tier is on by default before the phone notice drill is recorded (OWNER_PHONE_DRILL)")
    os.environ[RS.TIERS_ENV] = "on"
    check(RS.tiers_mode() == "on", "1d ISABI_TIERS=on reads as on (routes nothing in Phase 1)")
    os.environ.pop(RS.TIERS_ENV, None)
    os.environ[RS.FAST_TRACK_ENV] = "off"
    r_ft = RS.classify_diff_blobs(**changes)
    os.environ.pop(RS.FAST_TRACK_ENV, None)
    check(r_ft["tier"] == "full" and r_ft.get("footprint", {}).get("kind") in RS.FOOTPRINT_KINDS,
          "1e ISABI_FAST_TRACK=off still says full; the footprint is computed beside it")

    orig = ASO.markup_only_diff
    ASO.markup_only_diff = lambda *a, **k: (_ for _ in ()).throw(RuntimeError("boom"))
    try:
        r_err = fp_app(rep("Venue Revenue</div>", "Venue Takings</div>"))
    finally:
        ASO.markup_only_diff = orig
    check(r_err["kind"] == "shared" and r_err["industries"] == "all" and "footprint error" in r_err["why"],
          "1f an error inside the footprint gives shared / all (fail closed)")

    # ---------------------------------------------------------------------------- 2. ownership
    print("2. ownership on the fixture")
    an = ASO.analyze_app_js(FIXTURE_APP)
    sy = an["symbols"]
    check(an["ok"] and not an["notes"], f"2a fixture reads cleanly (notes: {an.get('notes')})")
    expect = {
        "renderHospitalityRevenue": (["hsp"], ["hsp_pos", "hsp_revenue"]),
        "hspTotals": (["hsp"], "all"),
        "window.MFG_HOSPITALITY": (["hsp"], "all"),
        "renderTradingSales": (["trd"], ["trd_sales"]),
        "trdUnitCount": (["trd"], ["trd_sales"]),
        "hspLabelForTrd": (["trd"], ["trd_sales"]),
        "renderSales": (["mfg"], ["sales", "sales_analytics"]),
        "renderExpenses": ("all", ["expenses"]),
        "kpiCard": ("all", "all"),
        "esc": ("all", "all"),
        "openHspPos": ("all", "all"),
        "unusedHelper": ("all", "all"),
        "renderOverview": ("all", "all"),
        "HSP_LABELS": (["hsp"], ["hsp_pos", "hsp_revenue"]),
        "HSP_RATE": ("all", "all"),
        "computeHspRate": ("all", "all"),
        "statusPill": ("all", "all"),
    }
    for nm, (owners, views) in expect.items():
        got = sy.get(nm, {})
        check(got.get("owners") == owners and got.get("views") == views, f"2b {nm}: owners {owners}, views {views} (got {got})")
    vi = an["viewIndustry"]
    check(vi.get("sales") == "mfg" and vi.get("group_transfers") == "mfg" and vi.get("expenses") == "all"
          and vi.get("hsp_pos") == "hsp" and vi.get("trd_sales") == "trd" and vi.get("overview") == "all",
          f"2c views map to industries from the catalog and the Manufacturing slot ({vi})")
    dup = FIXTURE_APP.replace("  function unusedHelper() { return 1; }\n", "  function trdUnitCount() { return 2; }\n")
    an_dup = ASO.analyze_app_js(dup)
    check(an_dup["symbols"]["trdUnitCount"]["owners"] == "all" and an_dup["symbols"]["trdUnitCount"].get("dup") is True,
          "2d a name declared twice is core")
    fall = rep("case 'hsp_pos': wsHtml = renderHospitalityRevenue('main'); break;",
               "case 'hsp_pos': wsHtml = renderHospitalityRevenue('main');")
    an_fall = ASO.analyze_app_js(fall)
    check(an_fall["symbols"]["renderTradingSales"]["owners"] == ["hsp", "trd"]
          and an_fall["symbols"]["renderTradingSales"]["views"] == ["hsp_pos", "hsp_revenue", "trd_sales"],
          f"2e a case without break falls through: the next group's code also runs for its views ({an_fall['symbols']['renderTradingSales']})")
    strref = rep("  function unusedHelper() { return 1; }\n", "  function unusedHelper() { return `<a onclick=\"hspLabelForTrd(2)\">x</a>`; }\n")
    an_str = ASO.analyze_app_js(strref)
    check(an_str["symbols"]["hspLabelForTrd"]["owners"] == "all",
          "2f a name written inside a string (an inline handler) is a reference")
    broken = ASO.analyze_app_js(FIXTURE_APP.replace("switch (STATE.view) {", "switch (STATE.view + '') {"))
    check(broken["ok"] and broken["symbols"]["renderHospitalityRevenue"]["owners"] == "all" and broken["notes"],
          "2g an unreadable dispatcher labels nothing: every render function is core, with a note")
    bad = ASO.analyze_app_js("const x = 1;")
    check(bad["ok"] is False and ASO.symbol_footprint(bad, "x") == ("all", "all"), "2h a file that is not one IIFE is all core")
    lt = lambda s: ASO.load_time_calls(RS._tokenize_js_ast(s))  # noqa: E731
    check(all(lt(s) for s in ("const A = f();", "const A = new Map();", "const A = (function () { return 1; })();",
                              "const A = (() => 1)();", "const A = tag`x`;", "const A = { b: g() };", "window.X = { a: h(1) };"))
          and not any(lt(s) for s in ("function f() { return g(); }", "const A = () => g();", "const A = { b: () => g(), c: function () { h(); } };",
                                      "const A = { m() { g(); } };", "window.X = { a: typeof f === 'function' ? f : null };",
                                      "const A = [{ v: 'x', fn: (u) => k(u) }];")),
          "2i start-up calls: a call, new, an IIFE or a tagged template run at load; function, arrow and method bodies do not")

    # The real class names a gate reads through class="..." text are hooks (red-team 2026-12-08).
    hk_gate = ASO.scan_hooks(["expect(/class=\"cf-behind-co sh-item\"/.test(html)); s.includes('class=\\'mono\\'');"], gate=True)
    hk_run = ASO.scan_hooks(["const h = `<td class=\"plain-cell\">`;\nif (h.includes('class=\"read-cell\"')) go();\n"])
    check({"cf-behind-co", "sh-item", "mono"} <= hk_gate["classes"] and "read-cell" in hk_run["classes"]
          and "plain-cell" not in hk_run["classes"],
          "2j class=\"...\" text a gate or a string comparison reads is a hook; markup a template only writes is not")

    # ---------------------------------------------------------------------------- 3. seeded faults
    print("3. seeded faults (each at or above its true tier) and positive controls")
    faults: list[tuple[str, dict, str]] = []

    def fault(label: str, fp: dict, true_kind: str) -> None:
        faults.append((label, fp, true_kind))
        check(at_least(fp, true_kind), f"3 fault: {label}: {fp['kind']} (true {true_kind}) [{fp.get('why', '')[:90]}]")

    def positive(label: str, fp: dict, kind: str, industries) -> None:
        check(fp["kind"] == kind and fp["industries"] == industries,
              f"3 control: {label}: {fp['kind']} {fp['industries']} (want {kind} {industries}) [{fp.get('why', '')[:80]}]")

    fault("rename a hook class a handler reads (.hsp-pos-open)",
          fp_app(rep('class="btn hsp-pos-open"', 'class="btn hsp-pos-go"')), "local")
    fault("rename a class a gate selects (.kpi-val) in a shared helper",
          fp_app(rep('<div class="kpi-val">', '<div class="kpi-value">')), "shared")
    fault("change an id a handler reads (hspRevRoot)", fp_app(rep('id="hspRevRoot"', 'id="hspRevenueRoot"')), "local")
    fault("edit inside ${...} (total)", fp_app(rep("${kpiCard('Total', fmtUSD(total))}", "${kpiCard('Total', fmtUSD(total * 1.11))}")), "local")
    fault("add a wrapper tag around the POS button",
          fp_app(rep('<button type="button" class="btn hsp-pos-open" data-hsp-act="open">Open POS</button>',
                     '<span><button type="button" class="btn hsp-pos-open" data-hsp-act="open">Open POS</button></span>')), "local")
    fault("alter a sum in an owned symbol (hspTotals)", fp_app(rep("a + Number(r.ttc_usd || 0)", "a - Number(r.ttc_usd || 0)")), "local")
    fault("structural edit in a shared helper (kpiCard adds a tag)",
          fp_app(rep('<div class="kpi-lbl">${esc(label)}</div>', '<div class="kpi-lbl"><b>${esc(label)}</b></div>')), "shared")
    fault("drop a DICT key", fp_files(app=[("M", "build/i18n_dict.json", b'{"ar": {"Save": "x", "Open": "y"}}', b'{"ar": {"Save": "x"}}')]), "cosmetic")
    fault("CSS rule with no class token (body)", fp_files(app=[("M", "css/app.css", FIXTURE_CSS.encode(), FIXTURE_CSS.replace("font-size: 14px", "font-size: 15px").encode())]), "propagation")
    fault("CSS custom property on :root", fp_files(app=[("M", "css/app.css", FIXTURE_CSS.encode(), FIXTURE_CSS.replace("--muted: #666", "--muted: #777").encode())]), "propagation")
    fault("CSS class written by another module", fp_files(app=[("M", "css/app.css", FIXTURE_CSS.encode(), FIXTURE_CSS.replace("color: red", "color: darkred").encode())]), "propagation")
    fault("CSS class nothing writes", fp_files(app=[("M", "css/app.css", FIXTURE_CSS.encode(), FIXTURE_CSS.replace("color: blue", "color: navy").encode())]), "propagation")
    fault("CSS braces broken", fp_files(app=[("M", "css/app.css", FIXTURE_CSS.encode(), (FIXTURE_CSS + ".a { color: red;").encode())]), "shared")
    fault("add a class a handler toggles (is-open)", fp_app(rep('class="panel-card hsp-rev-panel"', 'class="panel-card hsp-rev-panel is-open"')), "local")
    fault("add a class under a selector prefix built at run time (row-)", fp_app(rep('<tr class="rrow">', '<tr class="rrow row-total">')), "local")
    fault("change a data-* value a handler reads", fp_app(rep('data-hsp-act="open"', 'data-hsp-act="show"')), "local")
    fault("button type becomes submit", fp_app(rep('<button type="button" class="btn hsp-pos-open"', '<button type="submit" class="btn hsp-pos-open"')), "local")
    fault("add an inline onclick", fp_app(rep('data-hsp-act="open">Open POS', 'data-hsp-act="open" onclick="openHspPos()">Open POS')), "local")
    fault("add a link", fp_app(rep('<div class="panel-title" title="Venue revenue">Venue Revenue</div>',
                                   '<div class="panel-title" title="Venue revenue"><a href="#pos">Venue Revenue</a></div>')), "local")
    fault("edit a dispatcher case argument (core)", fp_app(rep("renderHospitalityRevenue('main'); break;", "renderHospitalityRevenue('pos'); break;")), "shared")
    fault("a plain string in an owned symbol (not markup)", fp_app(rep("String(trdUnitCount())", "String(trdUnitCount()) + ' units'")), "local")
    fault("the industry object's compute changes", fp_app(rep("compute: () => ({ total: hspTotals", "compute: () => ({ total: 2 * hspTotals")), "local")
    fault("eval inside an owned symbol", fp_app(rep("function trdUnitCount() { return", "function trdUnitCount() { eval('1'); return")), "shared")
    fault("an owned symbol writes a window global", fp_app(rep("function trdUnitCount() { return", "function trdUnitCount() { window.__trdX = 1; return")), "shared")
    fault("delete a declaration", fp_app(FIXTURE_APP.replace("  function unusedHelper() { return 1; }\n", "")), "shared")
    fault("start-up code changes", fp_app(rep("  renderApp();\n})();", "  renderApp();\n  renderApp();\n})();")), "shared")
    fault("<script> text inside a template", fp_app(rep("window.__hspInline = 1;", "window.__hspInline = 2;")), "local")
    fault("logic in a spine view (expenses, every industry)", fp_app(rep("function renderExpenses() { return", "function renderExpenses() { STATE.x = 1; return")), "shared")
    fault("prefix rule and graph disagree (hspLabelForTrd is Trading's)", fp_app(rep("n > 1 ? 'Units' : 'Unit'", "n > 2 ? 'Units' : 'Unit'")), "shared")
    fault("logic in two industries (hsp and trd)",
          fp_app(rep("a + Number(r.ttc_usd || 0)", "a - Number(r.ttc_usd || 0)", rep("return (STATE.trdRows || []).length;", "return (STATE.trdRows || []).length + 1;"))), "shared")
    fault("a new declaration called by core", fp_app(rep("  function renderApp() {\n    const el", "  function bootX() { return 1; }\n  function renderApp() {\n    bootX();\n    const el")), "shared")
    fault("markup in a title attribute", fp_app(rep('title="Venue revenue"', 'title="<b>Venue</b> revenue"')), "local")
    fault("sw.js beyond its stamp", fp_files(app=[("M", "sw.js", b"const SHELL_CACHE = 'isabi-mfg-v1.0.0';\n", b"const SHELL_CACHE = 'isabi-mfg-v1.0.0';\nself.skipWaiting();\n")]), "shared")
    fault("index.html script", fp_files(app=[("M", "index.html", b"<html><body><div id=a>x</div><script>a()</script></body></html>", b"<html><body><div id=a>x</div><script>b()</script></body></html>")]), "shared")
    fault("index.html id", fp_files(app=[("M", "index.html", b"<html><body><div id=\"a\">x</div></body></html>", b"<html><body><div id=\"b\">x</div></body></html>")]), "shared")
    fault("another JS module", fp_files(app=[("M", "js/daily_ops.js", b"var a=1;", b"var a=2;")]), "shared")
    fault("i18n engine code beyond rules", fp_files(app=[("M", "build/i18n_engine.js", b"function tr(s){ return s; }\n", b"function tr(s){ return s + ''; }\n")]), "shared")
    fault("an Edge function", fp_files(site=[("M", "functions/_lib/d1_store.js", b"export const A = 1;\n", b"export const A = 2;\n")]), "shared")
    fault("a deleted file", fp_files(app=[("D", "css/app.css", FIXTURE_CSS.encode(), None)]), "shared")
    fault("a renamed file", fp_files(app=[("R100", "css/app2.css", FIXTURE_CSS.encode(), FIXTURE_CSS.encode())]), "shared")
    fault("a seed file", fp_files(app=[("M", "js/seed_manifest.js", b"a", b"b")]), "shared")
    fault("an unregistered gate nobody named", fp_files(app=[("A", "build/verify_new_thing.mjs", None, b"x")]), "shared")
    fault("core suite verify_mfg.mjs", fp_files(app=[("M", "build/verify_mfg.mjs", b"a", b"b")]), "shared")
    fault("a markup string passed to includes() (logic reads it)", fp_app(rep('<tr class="totals-row">', '<tr class="totals-line">')), "local")
    fault("a markup string compared with ===", fp_app(rep('<b class="nil"></b>', '<b class="none"></b>')), "local")
    # Red-team 2026-12-08 round 1
    moved = FIXTURE_APP.replace("  renderApp();\n})();", "})();").replace("  'use strict';\n", "  'use strict';\n  renderApp();\n", 1)
    fault("the start-up call moved above const STATE (boot order)", fp_app(moved), "shared")
    swapped = rep("  const HSP_RATE = computeHspRate();\n  const HSP_LABELS = { venue: 'Venue', till: 'Till' };\n",
                  "  const HSP_LABELS = { venue: 'Venue', till: 'Till' };\n  const HSP_RATE = computeHspRate();\n")
    fault("two declarations swap places", fp_app(swapped), "shared")
    css_swap = FIXTURE_CSS.replace(".trd-sales-panel { color: red; }\n.trd-sales-panel { color: blue; }",
                                   ".trd-sales-panel { color: blue; }\n.trd-sales-panel { color: red; }")
    r_swap = fp_files(app=[("M", "css/app.css", FIXTURE_CSS.encode(), css_swap.encode())])
    fault("two CSS rules swap (the other one wins)", r_swap, "cosmetic")
    check(r_swap["industries"] == ["trd"], f"3 fault detail: the swapped rules are Trading's ({r_swap['industries']})")
    fault("rename a class a gate reads through class=\"...\" text", fp_app(rep('<td class="mono">', '<td class="mono-id">')), "local")
    r_tone = fp_files(app=[("M", "css/app.css", FIXTURE_CSS.encode(), FIXTURE_CSS.replace("color: green", "color: lime").encode())])
    fault("CSS on a class a shared helper writes through ${...}", r_tone, "propagation")
    check(r_tone["industries"] == "all", f"3 fault detail: .tone-ok reaches every industry ({r_tone['industries']})")
    r_pfx = fp_files(app=[("M", "css/app.css", FIXTURE_CSS.encode(), FIXTURE_CSS.replace("color: teal", "color: navy").encode())])
    fault("CSS on a class built from a run-time prefix (status-${...})", r_pfx, "propagation")
    check(r_pfx["industries"] == "all", f"3 fault detail: .status-on reaches every industry ({r_pfx['industries']})")
    r_not = fp_files(app=[("M", "css/app.css", FIXTURE_CSS.encode(), FIXTURE_CSS.replace("margin: 0; }", "margin: 1px; }").encode())])
    fault("CSS :not(.x) styles everything else", r_not, "propagation")
    check(r_not["industries"] == "all", f"3 fault detail: :not() is every industry ({r_not['industries']})")
    fault("edit a helper a start-up const calls", fp_app(rep("function computeHspRate() { return 1.11; }", "function computeHspRate() { return 1.12; }")), "shared")
    fault("edit a value computed at start-up", fp_app(rep("const HSP_RATE = computeHspRate();", "const HSP_RATE = computeHspRate() * 2;")), "shared")
    fault("a new value computed at start-up that only hsp reads",
          fp_app(rep("    const lbl = HSP_LABELS.venue;\n", "    const lbl = HSP_LABELS.venue + HSP_X;\n",
                     rep("  const HSP_LABELS = {", "  const HSP_X = computeHspRate();\n  const HSP_LABELS = {"))), "shared")
    fault("hsp logic beside a shared helper's markup",
          fp_app(rep("a + Number(r.ttc_usd || 0)", "a - Number(r.ttc_usd || 0)", rep('<div class="kpi-lbl">', '<div class="kpi-lbl" style="gap:2px">'))), "shared")
    fault("search terms changed", fp_files(app=[("M", "build/i18n_dict.json", b'{"ar": {}, "search_terms": {"a": ["b"]}}', b'{"ar": {}, "search_terms": {"a": ["c"]}}')]), "shared")
    fault("an existing translation edited", fp_files(app=[("M", "build/i18n_dict.json", b'{"ar": {"Save": "x"}}', b'{"ar": {"Save": "y"}}')]), "cosmetic")
    # Red-team 2026-12-08 round 2
    fault("a const that calls a function expression where it stands, used by hsp",
          fp_app(rep("    const lbl = HSP_LABELS.venue;\n", "    const lbl = HSP_LABELS.venue + HSP_Z;\n",
                     rep("  const HSP_LABELS = {", "  const HSP_Z = function () { return computeHspRate(); }();\n  const HSP_LABELS = {"))), "shared")
    fault("a const that calls with ?.() at start-up, used by hsp",
          fp_app(rep("    const lbl = HSP_LABELS.venue;\n", "    const lbl = HSP_LABELS.venue + HSP_Q;\n",
                     rep("  const HSP_LABELS = {", "  const HSP_Q = computeHspRate?.();\n  const HSP_LABELS = {"))), "shared")
    check(ASO.load_time_calls(RS._tokenize_js_ast("const A = (function () { boot(); }());"))
          and not ASO.load_time_safe(RS._tokenize_js_ast("const A = function () { boot(); }();")),
          "3 (function () {...}()) and function () {...}() are start-up calls, never a plain definition")
    many = "".join(".dup { color: red; }\n" for _ in range(1500))
    t_css = time.time()
    css_big = ASO.css_changed_selectors(many + ".dup { color: blue; }\n", ".dup { color: blue; }\n" + many)
    check(css_big == [("", ".dup")] and time.time() - t_css < 10,
          f"3 1,500 repeated CSS rules with one moved: still found, in {time.time() - t_css:.1f}s (large middles are all counted)")
    check(len(faults) >= 30, f"3 at least 30 seeded faults ({len(faults)})")
    tr_edit = fp_files(app=[("M", "build/i18n_dict.json", b'{"ar": {"Save": "x"}}', b'{"ar": {"Save": "y"}}')])
    check(tr_edit["industries"] == "all", f"3 fault detail: an edited translation can show on any screen ({tr_edit['industries']})")

    positive("copy text in an hsp render function", fp_app(rep("Venue Revenue</div>", "Venue Takings</div>")), "cosmetic", ["hsp"])
    positive("style attribute in an hsp render function", fp_app(rep('style="padding:12px"', 'style="padding:14px"')), "cosmetic", ["hsp"])
    positive("title attribute", fp_app(rep('title="Venue revenue"', 'title="Revenue by venue"')), "cosmetic", ["hsp"])
    positive("a new non-hook class", fp_app(rep('class="panel-card hsp-rev-panel"', 'class="panel-card hsp-rev-panel hsp-rev-wide"')), "cosmetic", ["hsp"])
    positive("copy in a Manufacturing slot view", fp_app(rep('<span class="sales-chip">Sales</span>', '<span class="sales-chip">Deliveries</span>')), "cosmetic", ["mfg"])
    positive("copy in a spine view is every industry, one view", fp_app(rep('title="All costs">Expenses', 'title="All costs">Costs')), "propagation", "all")
    positive("logic in an owned symbol", fp_app(rep("a + Number(r.ttc_usd || 0)", "a + Number(r.ttc_usd || 0) * 1")), "local", ["hsp"])
    positive("a new helper only hsp calls", fp_app(rep("  function renderHospitalityRevenue(mode) {\n    const rows",
                                                       "  function hspNote() { return 1; }\n  function renderHospitalityRevenue(mode) {\n    hspNote();\n    const rows")), "local", ["hsp"])
    positive("CSS on a class only hsp writes", fp_files(app=[("M", "css/app.css", FIXTURE_CSS.encode(), FIXTURE_CSS.replace("border: 1px solid #ccc", "border: 2px solid #ccc").encode())]), "cosmetic", ["hsp"])
    positive("CSS inside @media on an hsp class", fp_files(app=[("M", "css/app.css", FIXTURE_CSS.encode(), FIXTURE_CSS.replace("padding: 4px; } }", "padding: 6px; } }").encode())]), "cosmetic", ["hsp"])
    positive("new DICT strings can show on any screen (case-insensitive and composed matches)",
             fp_files(app=[("M", "build/i18n_dict.json", b'{"ar": {}}', b'{"ar": {"Save": "x"}}')]), "cosmetic", "all")
    positive("a new data const only hsp reads", fp_app(rep("    const lbl = HSP_LABELS.venue;\n", "    const lbl = HSP_LABELS.venue + HSP_Y.a;\n",
                                                           rep("  const HSP_LABELS = {", "  const HSP_Y = { a: 'x' };\n  const HSP_LABELS = {"))), "local", ["hsp"])
    positive("index.html copy", fp_files(app=[("M", "index.html", b"<html><body><p class=\"x\">Hi</p></body></html>", b"<html><body><p class=\"x\">Hello</p></body></html>")]), "propagation", "all")
    loc_dict = fp_app(rep("a + Number(r.ttc_usd || 0)", "a + Number(r.ttc_usd || 0) * 1"),
                      extra_app=[("M", "build/i18n_dict.json", b'{"ar": {}}', b'{"ar": {"Save": "x"}}')])
    check(loc_dict["kind"] == "shared",
          f"3 control: hsp logic plus new DICT strings is Shared core (a translation reaches every industry) ({loc_dict['kind']})")
    gate_only = fp_files(site=[("M", "build/verify_release_tiers.py", b"a", b"b")])
    check(gate_only["kind"] == "shared", "3 control: an unregistered isabi gate nobody named is shared (as today's tier)")
    no_ctx = RS.compute_footprint([("M", "js/app.js", FIXTURE_APP.encode(), rep('class="panel-card hsp-rev-panel"', 'class="panel-card hsp-rev-panel hsp-rev-wide"').encode())], [])
    check(no_ctx["kind"] == "local", "3 control: with no hook index every class is a hook (a class edit is not cosmetic)")

    import release_batch as RB
    check(RB._release_tier({"tier": "full", "footprint": {"kind": "local"}}) == "local"
          and RB._release_tier({"tier": "full"}) == "shared" and RB._release_tier(None) == "shared"
          and RB._release_tier({"footprint": {"kind": "weird"}}) == "shared"
          and RB._keep_footprint({"footprint": {"kind": "cosmetic"}}) == {"footprint": {"kind": "cosmetic"}}
          and RB._keep_footprint({"tier": "full"}) == {},
          "3 release_batch logs releaseTier from the footprint (shared when none) and keeps it on a full downgrade")

    # ---------------------------------------------------------------------------- 4. markup reader details
    print("4. markup-only reader")
    toks = lambda s: RS._tokenize_js_ast(s)  # noqa: E731
    a = toks("x = `<div class=\"a ${b} c\">t</div>`;")
    bb = toks("x = `<div class=\"a ${b} d\">t</div>`;")
    check(ASO.markup_only_diff(a, bb, {"classes": set(), "classPrefixes": set(), "classSubstrings": set(), "ids": set(), "idPrefixes": set(), "data": set(), "anyData": False})[0],
          "4a a class word next to a slot may change when it is no hook")
    c = toks("x = `${b}-total`;")
    d = toks("x = `${b}-sum`;")
    check(not ASO.markup_only_diff(c, d, None)[0], "4b a template with no tag (a key) is not markup")
    e = toks("x = '<td class=\"r\">' + v + '</td>';")
    f = toks("x = '<td class=\"r\" style=\"color:red\">' + v + '</td>';")
    check(ASO.markup_only_diff(e, f, None)[0], "4c an HTML string literal may gain a style")
    check(ASO.css_changed_selectors(".a{x:1}", "/* c */ .a{ x:1 }") == [], "4d CSS comments and spacing are no change")
    check(ASO.selector_classes("div > span") is None and ASO.selector_classes(".a .b, .c") == [{"a", "b"}, {"c"}],
          "4e a selector part with no class styles any element")
    hk = ASO.scan_hooks(["document.querySelector('.foo-bar'); el.classList.add('is-x'); el.dataset.rowId; $('myId'); q(`.pre-${k}`); s('[class*=\"tip\"]');"])
    check({"foo-bar", "is-x"} <= hk["classes"] and "data-row-id" in hk["data"] and "myId" in hk["ids"]
          and "pre-" in hk["classPrefixes"] and "tip" in hk["classSubstrings"] and ASO.is_hook_class("big-tipbox", hk),
          "4f hooks: selectors, classList, dataset, $() ids, run-time prefixes, [class*=] substrings")

    # ---------------------------------------------------------------------------- 4b. Phase 3 tier plans & shadow mode
    print("4b. Phase 3 release_tiers plan, shadow log, sync_app --dry, release_batch _lead_units")
    import gate_manifest as GM
    import release_tiers as RT
    import sync_app as SA
    import tier_shadow_report as TSR

    m_doc = GM.load_gate_manifest()
    known_sa = {f"{r}/{p}" for r, p, _ in SA.RELEASE_GATES} | {f"{r}/{p}" for r, p in SA.POST_SYNC_ONLY_GATES}
    check(not (RT.COSMETIC_VISUAL_GATES - known_sa) and not (RT.ALWAYS_NARROW_UNIT_GATES - known_sa),
          "4b.0 COSMETIC_VISUAL_GATES and ALWAYS_NARROW_UNIT_GATES contain only registered sync_app gates")
    p_off = RT.compute_tier_plan(
        {"footprint": fp_app(rep("Venue Revenue</div>", "Venue Takings</div>"))},
        manifest=m_doc, release_gates=SA.RELEASE_GATES, post_sync_only_gates=SA.POST_SYNC_ONLY_GATES, mode="off",
    )
    check(p_off["releaseTier"] == "shared" and p_off["runAll"] is True and p_off["mode"] == "off",
          "4b.1 ISABI_TIERS=off computes unfiltered shared plan")

    p_cos = RT.compute_tier_plan(
        {"footprint": fp_app(rep("Venue Revenue</div>", "Venue Takings</div>"))},
        manifest=m_doc, release_gates=SA.RELEASE_GATES, post_sync_only_gates=SA.POST_SYNC_ONLY_GATES, mode="on",
    )
    check(p_cos["releaseTier"] == "cosmetic" and not p_cos["runAll"]
          and p_cos["mainSuites"] == ["main:boot"]
          and "isabi-app/build/verify_page_proportions.mjs" in p_cos["selectedGates"]
          and "isabi-app/build/verify_mfg.mjs" not in p_cos["selectedGates"]
          and p_cos["gateEnv"].get("ISABI_GATE_INDUSTRIES") == "hsp"
          and "hsp_revenue" in p_cos["gateEnv"].get("ISABI_GATE_VIEWS", "")
          and p_cos["owesPostSweep"] is True,
          f"4b.2 Cosmetic tier selects visual + boot + targeted speed and owes post-sweep ({p_cos['selectedGates'][:4]})")

    p_loc_hsp_all = RT.compute_tier_plan(
        {"kind": "local", "localIndustry": "hsp", "industries": ["hsp"], "views": "all", "gates": [], "why": "hsp", "units": []},
        manifest=m_doc, release_gates=SA.RELEASE_GATES, post_sync_only_gates=SA.POST_SYNC_ONLY_GATES, mode="on",
    )
    p_loc_hsp_rev = RT.compute_tier_plan(
        {"footprint": fp_app(rep("a + Number(r.ttc_usd || 0)", "a + Number(r.ttc_usd || 0) * 1"))},
        manifest=m_doc, release_gates=SA.RELEASE_GATES, post_sync_only_gates=SA.POST_SYNC_ONLY_GATES, mode="on",
    )
    check(p_loc_hsp_all["releaseTier"] == "local" and p_loc_hsp_all["localIndustry"] == "hsp"
          and p_loc_hsp_all["mainSuites"] == ["main:desktop", "main:boot"]
          and "isabi-app/build/verify_hsp_pos_phase1.mjs" in p_loc_hsp_all["selectedGates"]
          and "isabi/build/verify_client_portal_edge.mjs" in p_loc_hsp_all["selectedGates"]
          and p_loc_hsp_rev["mainSuites"] == ["main:desktop", "main:boot"]
          and p_loc_hsp_rev["views"] == "all"
          and "isabi-app/build/verify_official_books_phase_b.mjs" in p_loc_hsp_rev["selectedGates"],
          "4b.3 One-industry sibling plan runs main:desktop + main:boot, local gates, and Client Portal on views=all")

    p_loc_mfg = RT.compute_tier_plan(
        {"footprint": {"kind": "local", "localIndustry": "mfg", "industries": ["mfg"], "views": ["daily_ops"], "gates": [], "why": "mfg", "units": []}},
        manifest=m_doc, release_gates=SA.RELEASE_GATES, post_sync_only_gates=SA.POST_SYNC_ONLY_GATES, mode="on",
    )
    check(p_loc_mfg["mainSuites"] == ["main:desktop", "main:mobile", "main:boot"]
          and "isabi/build/verify_client_portal_edge.mjs" not in p_loc_mfg["selectedGates"]
          and p_loc_mfg["speedMode"] == "fast-verify" and p_loc_mfg["speedTarget"] == "daily_ops@manufacturing-group",
          "4b.4 One-industry mfg includes mobile; single-view drops all-view billing/client edge and uses fast-verify")

    p_forbid = RT.compute_tier_plan(
        {"footprint": fp_app(rep("Venue Revenue</div>", "Venue Takings</div>"))},
        manifest=m_doc, release_gates=SA.RELEASE_GATES, post_sync_only_gates=SA.POST_SYNC_ONLY_GATES,
        mode="on", changed_paths=["isabi/migrations/0010_new.sql"],
    )
    check(p_forbid["releaseTier"] == "shared" and p_forbid["runAll"] is True,
          "4b.5 Forbidden schema/migration path fails closed to Shared core")

    p_multi = RT.compute_tier_plan(
        {"footprint": {"kind": "local", "industries": ["hsp"], "views": "all", "localIndustry": "hsp", "gates": [], "why": "x",
                       "units": [{"kind": "local", "industries": ["hsp"], "views": "all"}, {"kind": "propagation", "industries": "all", "views": ["expenses"]}]}},
        manifest=m_doc, release_gates=SA.RELEASE_GATES, post_sync_only_gates=SA.POST_SYNC_ONLY_GATES, mode="on",
    )
    check(p_multi["releaseTier"] == "shared" and p_multi["runAll"] is True,
          "4b.6 Local + wide non-cosmetic multi-unit footprint fails closed to Shared core")

    # evaluate_shadow_miss: flake pass is NOT a miss; skipped real fail IS a miss; included fail is NOT a miss
    check(RT.evaluate_shadow_miss(p_cos, failed_gate="isabi-app/build/verify_2027_horizon.mjs", retry_passed=True) == (False, None)
          and RT.evaluate_shadow_miss(p_cos, failed_gate="isabi-app/build/verify_2027_horizon.mjs", retry_passed=False) == (True, "isabi-app/build/verify_2027_horizon.mjs")
          and RT.evaluate_shadow_miss(p_cos, failed_gate="isabi-app/build/verify_page_proportions.mjs", retry_passed=False) == (False, None)
          and RT.evaluate_shadow_miss(p_cos, failed_gate="isabi-app/build/verify_boot_saved_scope.mjs", retry_passed=False) == (False, None),
          "4b.7 evaluate_shadow_miss counts non-flake misses only and credits main:boot")

    # Shadow log + tier_shadow_report plain language
    sh_tmp = Path(_TMP_CACHE) / "shadow_test.jsonl"
    RT.append_shadow_record(p_cos, version="19.6.999", lock_id="lk1", holder="s1", release_scope="full", log_path=sh_tmp)
    RT.append_shadow_record(p_cos, version="19.6.999", lock_id="lk2", holder="s1", release_scope="full",
                            failed_gate="isabi-app/build/verify_2027_horizon.mjs", retry_passed=False, log_path=sh_tmp)
    rep_sum = TSR.summarize_shadow_log(sh_tmp)
    rep_txt = TSR.format_report(rep_sum)
    check(rep_sum["totalRows"] == 2 and rep_sum["missCount"] == 1
          and "\u2014" not in rep_txt and "\u2192" not in rep_txt and "Cosmetic" in rep_txt,
          "4b.8 tier_shadow_report summarizes misses cleanly in plain language with zero em-dash/arrow")

    # sync_app --dry --tier-plan & release_batch _lead_units behavior in off/shadow vs on
    plan_json = Path(_TMP_CACHE) / "plan_cos.json"
    plan_json.write_text(json.dumps(p_cos), encoding="utf-8")
    sync_dry = subprocess.run([sys.executable, str(BUILD / "sync_app.py"), "--dry", "--tier-plan", str(plan_json)],
                              capture_output=True, text=True, check=False)
    check(sync_dry.returncode == 0 and f"TIER {p_cos['displayName']}" in sync_dry.stdout,
          f"4b.9 sync_app.py --dry --tier-plan shows selected tier ({sync_dry.returncode})")

    p3_app_dir = Path(os.environ.get("ISABI_APP_SRC") or (BUILD.parent.parent / "isabi-app"))
    fake_batch = {"lockId": "lk-test", "holder": "s", "shell": "19.6.999", "entries": [],
                  "scope": {"tier": "full", "gates": [], "footprint": fp_app(rep("Venue Revenue</div>", "Venue Takings</div>"))}}
    old_mode = os.environ.get("ISABI_TIERS")
    try:
        os.environ["ISABI_TIERS"] = "shadow"
        u_sh = RB._lead_units(BUILD.parent, p3_app_dir, fake_batch, scope=fake_batch["scope"])
        os.environ["ISABI_TIERS"] = "on"
        u_on = RB._lead_units(BUILD.parent, p3_app_dir, fake_batch, scope=fake_batch["scope"])
    finally:
        if old_mode is None:
            os.environ.pop("ISABI_TIERS", None)
        else:
            os.environ["ISABI_TIERS"] = old_mode
    check({u["key"] for u in u_sh if u["step"] == "main"} == {"main:desktop", "main:mobile", "main:boot"}
          and {u["key"] for u in u_on if u["step"] == "main"} == {"main:boot"}
          and all(bool(u.get("pass_key")) for u in u_on if u["step"] == "main")
          and any(u["key"] == "sync" and u.get("tier_plan") for u in u_on),
          "4b.10 release_batch _lead_units runs full main suite in shadow and cosmetic boot+plan in on (with scoped pass_key)")

    # 4b.11: non-RELEASE_GATES / STATIC_GATES / step keys never produce false tierMiss
    check(RT.evaluate_shadow_miss(p_cos, failed_gate="isabi-app/build/audit_i18n.py", retry_passed=False) == (False, None)
          and RT.evaluate_shadow_miss(p_cos, failed_gate="deploy", retry_passed=False) == (False, None)
          and RT.evaluate_shadow_miss(p_cos, failed_gate="isabi/build/verify_live_parity.mjs", retry_passed=False) == (False, None),
          "4b.11 audit_i18n / STATIC_GATES / deploy / verify_live_parity never record false tierMiss")

    # 4b.12: multi-view and sibling single-view --fast-verify targets
    p_sib_multi = RT.compute_tier_plan(
        {"kind": "cosmetic", "industries": ["hsp"], "views": ["hsp_pos", "hsp_revenue"], "units": []},
        manifest=m_doc, release_gates=SA.RELEASE_GATES, post_sync_only_gates=SA.POST_SYNC_ONLY_GATES, has_shell=True, mode="on",
    )
    check(p_sib_multi["speedMode"] == "fast-verify"
          and "hsp_pos@industry:Hospitality & Resorts" in p_sib_multi["speedTarget"]
          and "hsp_revenue@industry:Hospitality & Resorts" in p_sib_multi["speedTarget"],
          "4b.12 multi-view sibling plan preserves every view in comma-joined --fast-verify")

    # 4b.13: forcedFull / force_full=True forces full main suite and keeps full tier even under ISABI_TIERS=on
    try:
        os.environ["ISABI_TIERS"] = "on"
        forced_scope = dict(fake_batch["scope"], forcedFull=True)
        u_forced = RB._lead_units(BUILD.parent, p3_app_dir, fake_batch, scope=forced_scope)
        u_forced_kw = RB._lead_units(BUILD.parent, p3_app_dir, fake_batch, scope=fake_batch["scope"], force_full=True)
    finally:
        if old_mode is None:
            os.environ.pop("ISABI_TIERS", None)
        else:
            os.environ["ISABI_TIERS"] = old_mode
    check({u["key"] for u in u_forced if u["step"] == "main"} == {"main:desktop", "main:mobile", "main:boot"}
          and {u["key"] for u in u_forced_kw if u["step"] == "main"} == {"main:desktop", "main:mobile", "main:boot"}
          and not any(u.get("tier_plan") for u in u_forced if u["key"] == "sync"),
          "4b.13 forcedFull / force_full runs full main suite and disables narrow sync plan even in ISABI_TIERS=on")

    # 4b.14: server.py forbidden in narrow tiers, unlisted gate included, explicit verify_mfg entry keeps main:desktop
    p_srv = RT.compute_tier_plan(
        {"kind": "cosmetic", "industries": ["hsp"], "views": ["hsp_revenue"], "units": []},
        manifest=m_doc, release_gates=SA.RELEASE_GATES, post_sync_only_gates=SA.POST_SYNC_ONLY_GATES,
        has_shell=True, mode="on", changed_paths=["isabi-app/server.py"],
    )
    p_unlisted = RT.compute_tier_plan(
        {"kind": "cosmetic", "industries": ["hsp"], "views": ["hsp_revenue"], "units": []},
        manifest=m_doc,
        release_gates=[*SA.RELEASE_GATES, ("isabi-app", "build/verify_brand_new_unlisted.mjs", "node")],
        post_sync_only_gates=SA.POST_SYNC_ONLY_GATES, has_shell=True, mode="on",
    )
    p_explicit_mfg = RT.compute_tier_plan(
        {"kind": "cosmetic", "industries": ["hsp"], "views": ["hsp_revenue"], "units": []},
        manifest=m_doc, release_gates=SA.RELEASE_GATES, post_sync_only_gates=SA.POST_SYNC_ONLY_GATES,
        has_shell=True, mode="on", extra_entry_gates=[("isabi-app", "build/verify_mfg.mjs")],
    )
    check(p_srv["releaseTier"] == "shared" and p_srv["runAll"]
          and "isabi-app/build/verify_brand_new_unlisted.mjs" in p_unlisted["selectedGates"]
          and "main:desktop" in p_explicit_mfg["mainSuites"],
          "4b.14 server.py fails closed, unlisted (implicitAll) gate runs, explicit verify_mfg keeps main:desktop")

    # 4b.15: the warm Edge pool's own isolation gate runs in every narrow tier (narrow batches use the pool too)
    ep_key = "isabi/build/verify_edge_pool.py"
    ep_plans = [RT.compute_tier_plan(fp, manifest=m_doc, release_gates=SA.RELEASE_GATES,
                                     post_sync_only_gates=SA.POST_SYNC_ONLY_GATES, has_shell=True, mode="on")
                for fp in ({"kind": "cosmetic", "industries": ["hsp"], "views": ["hsp_revenue"], "gates": [], "units": []},
                           {"kind": "propagation", "industries": "all", "views": ["expenses"], "gates": [], "units": []},
                           {"kind": "local", "localIndustry": "trd", "industries": ["trd"], "views": "all", "gates": [],
                            "units": []})]
    check(any(g[1] == "build/verify_edge_pool.py" for g in SA.RELEASE_GATES)
          and all(not p.get("runAll") and ep_key in (p.get("selectedGates") or ()) for p in ep_plans),
          "4b.15 verify_edge_pool.py is selected in Cosmetic, Cross-industry visual and One industry plans")

    # 4b.17: shadow rows follow the batch log: a run (test) that keeps its batch log elsewhere never writes the real
    # ~/.theo shadow log that the Phase 5 go/no-go counts; the explicit ISABI_TIER_SHADOW_LOG still wins.
    sl_saved = {k: os.environ.get(k) for k in (RT.SHADOW_LOG_ENV, RT.BATCH_LOG_ENV)}
    try:
        for k in sl_saved:
            os.environ.pop(k, None)
        sl_default = RT.shadow_log_path()
        os.environ[RT.BATCH_LOG_ENV] = str(Path(tempfile.gettempdir()) / "t-batches" / "b.log")
        sl_beside = RT.shadow_log_path()
        os.environ[RT.SHADOW_LOG_ENV] = str(Path(tempfile.gettempdir()) / "explicit-shadow.jsonl")
        sl_explicit = RT.shadow_log_path()
    finally:
        for k, v in sl_saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
    check(sl_default == RT.DEFAULT_SHADOW_LOG
          and sl_beside == Path(tempfile.gettempdir()) / "t-batches" / "isabi-tier-shadow.jsonl"
          and sl_explicit == Path(tempfile.gettempdir()) / "explicit-shadow.jsonl"
          and RT.BATCH_LOG_ENV == RB.BATCH_LOG_ENV,
          "4b.17 shadow log: ~/.theo by default, beside ISABI_RELEASE_BATCH_LOG when a run moves it, explicit env wins")

    # 4b.16: run_release_gates routes the tier plan's ISABI_GATE_* to browser gates only (light, slot, quarantined
    # browser), never to unit gates; with no tier active (no plan, shadow, runAll, ISABI_FULL_GATES=1, ISABI_TIERS=off)
    # every gate's env and the call order are the same, and a parent shell's ISABI_GATE_* never leaks into a gate.
    import contextlib
    import io
    import flake_quarantine as FQ
    g_u =("isabi", "build/verify_gate_manifest.py", "python")
    g_l = ("isabi-app", "build/verify_form_craft.mjs", "node")
    g_s = ("isabi-app", "build/verify_page_proportions.mjs", "node")
    g_qu = ("isabi", "build/verify_release_tiers.py", "python")
    g_qb = ("isabi-app", "build/verify_table_craft.mjs", "node")
    g_tier = {g_u[1]: "unit", g_l[1]: "light_browser", g_s[1]: "slot", g_qu[1]: "unit", g_qb[1]: "light_browser"}
    watch = ("ISABI_GATE_INDUSTRIES", "ISABI_GATE_VIEWS", "ISABI_QUARANTINE_GATE", "ISABI_TIMEOUT_SCALE",
             "ISABI_LIGHT_SUITES_WAIT_MS", "ISABI_SYNC_IN_PROGRESS")
    sa_saved = {k: getattr(SA, k) for k in ("RELEASE_GATES", "_gate_tier", "sync_gate_jobs", "load_gate_timing_hints",
                                            "save_gate_timing_hints", "_kept_gate_passes", "_note_gate_pass",
                                            "_node_runtime")}
    aside_saved, fq_saved = SA.gates_set_aside.load, FQ.compute_quarantined_gates
    env_saved = dict(os.environ)

    def _route(plan: dict | None, env_over: dict[str, str]) -> tuple[list, dict]:
        os.environ.clear()
        os.environ.update(env_saved)
        for k in ("ISABI_TIERS", "ISABI_FULL_GATES", "ISABI_SKIP_RELEASE_GATES", "ISABI_LIGHT_SUITES_WAIT_MS",
                  "ISABI_TIMEOUT_SCALE", "ISABI_GATE_RETRIES", "ISABI_GATE_INDUSTRIES", "ISABI_GATE_VIEWS"):
            os.environ.pop(k, None)
        os.environ.update(env_over)
        os.environ[FQ.QUARANTINE_LOG_ENV] = "stand-in"
        calls: list = []

        def _fake_run(cmd, cwd=None, env=None, **_kw):
            calls.append((os.path.basename(str(cmd[1])), {k: (env or {}).get(k) for k in watch}))
            return subprocess.CompletedProcess(cmd, 0, stdout="ok", stderr="")

        tel: dict = {}
        orig_run = subprocess.run
        subprocess.run = _fake_run
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                SA.run_release_gates(sync_in_progress=True, telemetry=tel,
                                     **({"tier_plan": plan} if plan is not None else {}))
        finally:
            subprocess.run = orig_run
        return calls, tel

    try:
        SA.RELEASE_GATES = [g_u, g_l, g_s, g_qu, g_qb]
        SA._gate_tier = lambda _r, rel: g_tier[rel]
        SA.sync_gate_jobs = lambda: 1
        SA.load_gate_timing_hints = lambda: {}
        SA.save_gate_timing_hints = lambda _o: None
        SA._kept_gate_passes = lambda: {}
        SA._note_gate_pass = lambda *_a, **_k: None
        SA._node_runtime = lambda: ("node", dict(os.environ))
        SA.gates_set_aside.load = lambda: {}
        FQ.compute_quarantined_gates = lambda **_kw: {f"{g_qu[0]}/{g_qu[1]}": {}, f"{g_qb[0]}/{g_qb[1]}": {}}
        on_plan = {"mode": "on", "runAll": False, "releaseTier": "cosmetic",
                   "selectedGates": [f"{g[0]}/{g[1]}" for g in (g_u, g_l, g_s, g_qu, g_qb)],
                   "gateEnv": {"ISABI_GATE_INDUSTRIES": "hsp", "ISABI_GATE_VIEWS": "hsp_revenue"}}
        parent = {"ISABI_GATE_INDUSTRIES": "mfg"}
        no_tier = [_route(None, parent)[0], _route({**on_plan, "mode": "shadow"}, parent)[0],
                   _route({**on_plan, "runAll": True}, parent)[0], _route(on_plan, {**parent, "ISABI_FULL_GATES": "1"})[0],
                   _route(on_plan, {**parent, "ISABI_TIERS": "off"})[0]]
        on_calls, on_tel = _route(on_plan, parent)
    finally:
        for k, v in sa_saved.items():
            setattr(SA, k, v)
        SA.gates_set_aside.load, FQ.compute_quarantined_gates = aside_saved, fq_saved
        os.environ.clear()
        os.environ.update(env_saved)
    order = [g[1].split("/")[-1] for g in (g_u, g_l, g_s, g_qu, g_qb)]
    by_name = {n: e for n, e in on_calls}
    q_ok = all(by_name.get(n, {}).get("ISABI_QUARANTINE_GATE") == "1" and by_name.get(n, {}).get("ISABI_TIMEOUT_SCALE") == "2"
               for n in (order[3], order[4]))
    nt_by_name = {n: e for n, e in no_tier[0]}
    check(all(c == no_tier[0] for c in no_tier) and [n for n, _ in no_tier[0]] == order
          and not any(e["ISABI_GATE_INDUSTRIES"] or e["ISABI_GATE_VIEWS"] for c in no_tier for _n, e in c)
          and all(nt_by_name[n]["ISABI_QUARANTINE_GATE"] == "1" and nt_by_name[n]["ISABI_TIMEOUT_SCALE"] == "2"
                  for n in (order[3], order[4])),
          "4b.16a no tier active (none, shadow, runAll, ISABI_FULL_GATES=1, ISABI_TIERS=off): same env and order, no ISABI_GATE_*")
    check([n for n, _ in on_calls] == order
          and all(not by_name[n]["ISABI_GATE_INDUSTRIES"] and not by_name[n]["ISABI_GATE_VIEWS"] for n in (order[0], order[3]))
          and all(by_name[n]["ISABI_GATE_INDUSTRIES"] == "hsp" and by_name[n]["ISABI_GATE_VIEWS"] == "hsp_revenue"
                  for n in (order[1], order[2], order[4]))
          and q_ok and "quarantine" in (on_tel.get("syncTiers") or {}),
          "4b.16b ISABI_TIERS=on: unit and quarantined unit gates get no ISABI_GATE_*; light, slot and quarantined "
          "browser gates get the plan's; quarantine flags kept")

    # ---------------------------------------------------------------------------- 4c. Phase 5: tiers on one at a time
    print("4c. Phase 5 tier by tier (owner D4, 2026-12-10)")
    P = RS.parse_tiers_setting
    every = frozenset(RS.NARROW_TIERS)
    check(P("") == ("shadow", frozenset()) and P("shadow") == ("shadow", frozenset()) and P("off") == ("off", frozenset())
          and P("no") == ("off", frozenset()) and P("on") == ("on", every) and P("1") == ("on", every)
          and P("cosmetic") == ("on", frozenset({"cosmetic"}))
          and P(" Cosmetic, cross-industry ") == ("on", frozenset({"cosmetic", "propagation"}))
          and P("one-industry") == ("on", frozenset({"local"})) and P("t0+t2") == ("on", frozenset({"cosmetic", "propagation"}))
          and P("cosmetic,local,propagation") == ("on", every)
          and P("on:cosmetic,propagation") == ("on", frozenset({"cosmetic", "propagation"})) and P("on:") == ("shadow", frozenset())
          and P("cosmetic,bogus") == ("shadow", frozenset()) and P("cosmetik") == ("shadow", frozenset())
          and P("shared") == ("shadow", frozenset()) and P("cosmetic,shared") == ("on", frozenset({"cosmetic"})),
          "4c.1 ISABI_TIERS reads off, shadow, on and lists of tiers by their names; one unknown word fails closed to shadow")

    tier_saved = os.environ.get(RS.TIERS_ENV)
    try:
        os.environ[RS.TIERS_ENV] = "cosmetic"
        env_ok = RS.tiers_mode() == "on" and RS.live_tiers() == frozenset({"cosmetic"})
        os.environ[RS.TIERS_ENV] = "   "
        blank_is_default = RS.tiers_setting() == RS.parse_tiers_setting(RS.TIERS_DEFAULT)
    finally:
        if tier_saved is None:
            os.environ.pop(RS.TIERS_ENV, None)
        else:
            os.environ[RS.TIERS_ENV] = tier_saved
    check(env_ok and blank_is_default, "4c.2 ISABI_TIERS=cosmetic: tiers on, only Cosmetic live; a blank ISABI_TIERS is TIERS_DEFAULT")

    def _plan(fp: dict, mode: str) -> dict:
        return RT.compute_tier_plan(fp, manifest=m_doc, release_gates=SA.RELEASE_GATES,
                                    post_sync_only_gates=SA.POST_SYNC_ONLY_GATES, has_shell=True, mode=mode)

    def _no_mode(p: dict) -> str:
        return json.dumps({k: v for k, v in p.items() if k != "mode"}, sort_keys=True)

    fp_cos = {"footprint": fp_app(rep("Venue Revenue</div>", "Venue Takings</div>"))}
    fp_loc = {"kind": "local", "localIndustry": "hsp", "industries": ["hsp"], "views": "all", "gates": [], "why": "hsp", "units": []}
    fp_prop = {"kind": "propagation", "industries": "all", "views": ["expenses"], "gates": [], "units": []}
    fp_shared = {"kind": "shared", "industries": "all", "views": "all", "gates": [], "units": []}
    part = {n: _plan(fp, "cosmetic") for n, fp in (("cos", fp_cos), ("loc", fp_loc), ("prop", fp_prop), ("shared", fp_shared))}
    full_on = {n: _plan(fp, "on") for n, fp in (("cos", fp_cos), ("loc", fp_loc), ("prop", fp_prop), ("shared", fp_shared))}
    shadow = {n: _plan(fp, "shadow") for n, fp in (("cos", fp_cos), ("loc", fp_loc), ("prop", fp_prop))}
    check(part["cos"]["mode"] == "on" and not part["cos"]["runAll"] and json.dumps(part["cos"], sort_keys=True) == json.dumps(full_on["cos"], sort_keys=True)
          and part["loc"]["mode"] == "shadow" and part["prop"]["mode"] == "shadow"
          and _no_mode(part["loc"]) == _no_mode(full_on["loc"]) == _no_mode(shadow["loc"])
          and _no_mode(part["prop"]) == _no_mode(full_on["prop"]) == _no_mode(shadow["prop"])
          and part["shared"]["runAll"] and part["shared"]["releaseTier"] == "shared",
          "4c.3 under 'cosmetic' a Cosmetic plan is the 'on' plan; One industry and Cross-industry visual plans are the same "
          "plans marked shadow (they route nothing); Shared core runs everything")
    check(_plan(fp_loc, "one-industry")["mode"] == "on" and _plan(fp_cos, "one-industry")["mode"] == "shadow"
          and _plan(fp_prop, "cosmetic,propagation")["mode"] == "on" and _plan(fp_cos, "bogus")["mode"] == "shadow",
          "4c.4 each tier routes only when listed (One industry alone; Cosmetic + Cross-industry visual); a bad list routes nothing")

    # _lead_units and the batch record: a listed tier narrows exactly like 'on'; an unlisted one runs exactly like shadow.
    loc_batch = {"lockId": "lk-test-loc", "holder": "s", "shell": "19.6.999", "entries": [],
                 "scope": {"tier": "full", "gates": [], "footprint": fp_loc}}

    def _units(batch: dict, mode: str) -> list[str]:
        saved = os.environ.get(RS.TIERS_ENV)
        os.environ[RS.TIERS_ENV] = mode
        try:
            got = RB._lead_units(BUILD.parent, p3_app_dir, batch, scope=batch["scope"])
        finally:
            if saved is None:
                os.environ.pop(RS.TIERS_ENV, None)
            else:
                os.environ[RS.TIERS_ENV] = saved
        return [json.dumps(u, sort_keys=True, default=str) for u in got]

    def _narrows(batch: dict, mode: str) -> bool:
        saved = os.environ.get(RS.TIERS_ENV)
        os.environ[RS.TIERS_ENV] = mode
        try:
            plan = RB._compute_tier_plan(BUILD.parent, batch, batch["scope"])
            return RB._tier_narrows(plan, batch["scope"], batch, BUILD.parent)
        finally:
            if saved is None:
                os.environ.pop(RS.TIERS_ENV, None)
            else:
                os.environ[RS.TIERS_ENV] = saved

    cos_part, cos_on, cos_sh = _units(fake_batch, "cosmetic"), _units(fake_batch, "on"), _units(fake_batch, "shadow")
    loc_part, loc_on, loc_sh = _units(loc_batch, "cosmetic"), _units(loc_batch, "on"), _units(loc_batch, "shadow")
    check(cos_part == cos_on and cos_part != cos_sh and loc_part == loc_sh and loc_part != loc_on,
          "4c.5 _lead_units under 'cosmetic': a Cosmetic batch gets the 'on' units, a One industry batch the shadow units")
    check(_narrows(fake_batch, "cosmetic") and not _narrows(loc_batch, "cosmetic") and _narrows(loc_batch, "on")
          and not _narrows(fake_batch, "shadow") and not _narrows(fake_batch, "off")
          and not _narrows(dict(fake_batch, probe={"peeled": True}), "on"),
          "4c.6 lead records a narrowed run (tierNarrowed) only when its own tier is live; never in shadow, off or a probe run")

    owed = RB._tier_sweep_owed
    lk = "lk-test"
    check(owed(part["cos"], forced_full=False, lead_state={}, lock_id=lk)
          and not owed(part["loc"], forced_full=False, lead_state={}, lock_id=lk)
          and not owed(part["shared"], forced_full=False, lead_state={}, lock_id=lk)
          and not owed(None, forced_full=False, lead_state={}, lock_id=lk)
          and not owed(part["cos"], forced_full=True, lead_state={}, lock_id=lk)
          and owed(part["shared"], forced_full=True, lead_state={"lockId": lk, "tierNarrowed": "cosmetic"}, lock_id=lk)
          and owed(part["loc"], forced_full=False, lead_state={"lockId": lk, "tierNarrowed": "cosmetic"}, lock_id=lk)
          and not owed(part["loc"], forced_full=False, lead_state={"lockId": "other", "tierNarrowed": "cosmetic"}, lock_id=lk)
          and not owed(part["loc"], forced_full=False, lead_state={"lockId": "", "tierNarrowed": "x"}, lock_id=""),
          "4c.7 a batch owes the sweep when its tier was live, or when lead narrowed this very batch (even if done() later "
          "sees a debt freeze or another setting); a tier still in shadow and Shared core owe nothing")

    # tier_shadow_report: readiness per tier from full runs that shipped only, live batches apart, the switch it would
    # take after the phone notice drill (never made by itself).
    def _row(i: int, tier: str, mode: str = "shadow", **kw) -> dict:
        return {"source": "lead", "lockId": f"lk{i}", "releaseTier": tier, "mode": mode, "releaseScope": "full",
                "failedGate": "", "tierMiss": False, **kw}
    rows = [_row(i, "cosmetic") for i in range(9)] + [_row(10 + i, "local") for i in range(3)]
    rows += [_row(20, "shared"), _row(21, "shared", failedGate="isabi-app/build/verify_a.mjs"), _row(21, "shared"),
             _row(27, "shared"), _row(28, "shared")]   # lk21: a failed attempt, then the run that shipped
    rows += [_row(22, "propagation", failedGate="isabi-app/build/verify_table_craft.mjs", tierMiss=True,
                  tierMissGate="isabi-app/build/verify_table_craft.mjs")]
    rows += [_row(23 + i, "cosmetic", releaseScope="scoped") for i in range(3)]   # scoped fast track: no evidence
    rows += [_row(26, "cosmetic", failedGate="isabi-app/build/verify_form_craft.mjs")]   # failed, given up: no evidence
    rows += [{"source": "preflight", "lockId": "pf-x", "releaseTier": "cosmetic", "mode": "shadow", "releaseScope": "full"}]
    rep_p = Path(_TMP_CACHE) / "shadow_phase5.jsonl"
    rep_p.write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")
    drill_p = Path(_TMP_CACHE) / "drill-notice-receipt.json"
    tsr_saved = os.environ.get(RS.TIERS_ENV)
    try:
        os.environ.pop(RS.TIERS_ENV, None)
        r_nine = TSR.summarize_shadow_log(rep_p, drill_receipt=drill_p)
        with rep_p.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(_row(9, "cosmetic")) + "\n")
        r_wait = TSR.summarize_shadow_log(rep_p, drill_receipt=drill_p)   # no drill receipt yet
        t_wait = TSR.format_report(r_wait)
        drill_p.write_text(json.dumps({"v": 1, "key": "isabi-rel-sweep-drill-20261210T150000Z-abcdef", "sentAt": "2026-12-10T15:00:05Z",
                                       "by": "Theo", "devices": 2, "ok": 0, "error": "Push HTTP 410"}), encoding="utf-8")
        r_none = TSR.summarize_shadow_log(rep_p, drill_receipt=drill_p)   # a drill no device took
        drill_p.write_text(json.dumps({"v": 1, "key": "isabi-rel-sweep-drill-20261210T150500Z-abcdef", "sentAt": "2026-12-10T15:05:05Z",
                                       "by": "Theo", "devices": 2, "ok": 1}), encoding="utf-8")
        r_sh = TSR.summarize_shadow_log(rep_p, drill_receipt=drill_p)
        t_sh = TSR.format_report(r_sh)
        os.environ[RS.TIERS_ENV] = "cosmetic"
        with rep_p.open("a", encoding="utf-8") as fh:
            for extra_row in (_row(30, "cosmetic", "on", lockSecs=600.0), _row(31, "cosmetic", "on", lockSecs=420.0),
                              _row(32, "cosmetic", "on", releaseScope="scoped", lockSecs=60.0),
                              _row(33, "cosmetic", "on", failedGate="isabi-app/build/verify_x.mjs", lockSecs=30.0),
                              _row(34, "cosmetic", "shadow", tierNarrowed=True)):   # narrowed, then rerun under shadow
                fh.write(json.dumps(extra_row) + "\n")
        r_live = TSR.summarize_shadow_log(rep_p, drill_receipt=drill_p)
        t_live = TSR.format_report(r_live)
    finally:
        if tsr_saved is None:
            os.environ.pop(RS.TIERS_ENV, None)
        else:
            os.environ[RS.TIERS_ENV] = tsr_saved
    c9 = r_nine["tiers"]["cosmetic"]
    check(c9["shadowBatches"] == 9 and not c9["ready"] and r_nine["evidenceBatches"] == 16 and r_nine["distinctBatches"] == 21,
          "4c.8a scoped fast-track batches and attempts that failed and were given up are no evidence: 9 full Cosmetic runs "
          f"(plus 3 scoped and 1 failed) are not 10 ({c9['shadowBatches']}, evidence {r_nine['evidenceBatches']})")
    c, lo, pr = r_sh["tiers"]["cosmetic"], r_sh["tiers"]["local"], r_sh["tiers"]["propagation"]
    check(r_wait["tiers"]["cosmetic"]["ready"] and r_wait["switchSetting"] == "" and r_wait["switchWaitsForDrill"]
          and "Run the phone notice drill first" in t_wait and r_none["switchSetting"] == "" and r_none["switchWaitsForDrill"],
          "4c.8b a tier ready on the evidence is not offered for the switch until the phone notice drill has a receipt a "
          "device took")
    check(c["shadowBatches"] == 10 and c["ready"] and not c["live"]
          and lo["shadowBatches"] == 3 and not lo["ready"] and pr["misses"] == 1 and not pr["ready"]
          and r_sh["readyTiers"] == ["cosmetic"] and r_sh["switchSetting"] == "cosmetic" and not r_sh["switchWaitsForDrill"]
          and not r_sh["readyForPhase5"] and 'TIERS_DEFAULT = "cosmetic"' in t_sh and "pushed to 1 of 2" in t_sh
          and "One industry" in t_sh and not re.search("[—→]", t_sh + t_wait),
          "4c.8c with the drill done, a tier is ready at 15 full runs in all, 10 of its own in shadow and 0 misses of its "
          "own; the report prints the setting with the owner's yes and changes nothing")
    cl = r_live["tiers"]["cosmetic"]
    check(cl["live"] and cl["liveBatches"] == 2 and cl["shadowBatches"] == 10 and cl["liveLockSecsMedian"] == 510.0
          and r_live["liveTiers"] == ["cosmetic"] and r_live["switchSetting"] == "" and "Live" in t_live
          and "Live by this checkout's setting: Cosmetic" in t_live
          and "No tier is ready to switch on yet." in t_live and not re.search("[—→]", t_live),
          "4c.9 a live tier's full shipped batches count apart with their median lock time (scoped and failed ones not); "
          "a batch narrowed at some step and finished under shadow is no shadow evidence; nothing new to switch on")
    check(TSR.POST_SWEEP_DIR_ENV == RB.POST_SWEEP_DIR_ENV and TSR.DRILL_RECEIPT_FILE == RB.SWEEP_DRILL_RECEIPT_FILE,
          "4c.10 the report reads the drill receipt where release_batch.py sweep-drill waits for it")

    # ---------------------------------------------------------------------------- 5. the real js/app.js
    print("5. real isabi-app js/app.js and css/app.css")
    app_dir = Path(os.environ.get("ISABI_APP_SRC") or (BUILD.parent.parent / "isabi-app"))
    real_js = app_dir / "js" / "app.js"
    real_css = app_dir / "css" / "app.css"
    real_cases = 0
    if not (real_js.is_file() and real_css.is_file()):
        print(f"  NOTE real checkout not found at {app_dir}: section 5 skipped (0 real cases)")
    else:
        src = real_js.read_bytes()
        ctx = RS.git_footprint_context(BUILD.parent, app_dir, base_site="HEAD", head_site="HEAD", base_app="HEAD", head_app="HEAD")

        def real(label: str, old: bytes, new: bytes, kind: str, industries=None, exact: bool = False) -> None:
            nonlocal real_cases
            if src.count(old) < 1:
                print(f"  NOTE real case '{label}' not applicable (anchor not found)")
                return
            head = src.replace(old, new, 1)
            t0 = time.time()
            fp = RS.compute_footprint([("M", "js/app.js", src, head)], [], ctx=ctx, known_release_gates=set())
            real_cases += 1
            ok = (fp["kind"] == kind and (industries is None or fp["industries"] == industries)) if exact else at_least(fp, kind)
            check(ok, f"5 real: {label}: {fp['kind']} {fp['industries']} ({time.time() - t0:.1f}s) [{fp.get('why', '')[:80]}]")

        real("copy in renderHospitalityEnergy", b"Resort Diesel Tank Reserves</div>", b"Resort Diesel Tank Reserve</div>", "cosmetic", ["hsp"], exact=True)
        real("logic in renderHospitalityEnergy", b"Number(r.diesel_used_l || 1));", b"Number(r.diesel_used_l || 2));", "local", ["hsp"], exact=True)
        real("hook class kpi-card dropped in hsp", b'<div class="kpi-card">\n          <div class="kpi-lbl">Resort Diesel',
             b'<div class="kpi-tile">\n          <div class="kpi-lbl">Resort Diesel', "local")
        real("shared helper esc", b"function esc(", b"function esc(__x, ", "shared", exact=True)
        real("dispatcher (core)", b"case 'hsp_floor': wsHtml = renderHospitalityRevenue('floor'); break;",
             b"case 'hsp_floor': wsHtml = renderHospitalityRevenue('main'); break;", "shared", exact=True)
        css_src = real_css.read_bytes()
        old_css = b".kpi-lbl,\n.kpi-label {\n  display: flex;"
        if css_src.count(old_css):
            fp = RS.compute_footprint([("M", "css/app.css", css_src, css_src.replace(old_css, old_css + b" letter-spacing: .01em;", 1))], [], ctx=ctx, known_release_gates=set())
            real_cases += 1
            check(fp["kind"] == "propagation" and fp["industries"] == "all", f"5 real: CSS .kpi-lbl is Cross-industry visual for all ({fp['kind']}, {fp['industries']})")

        # Cases made from today's file itself, so they never fall away when the anchors above move.
        an_real = ASO.analyze_cached(src)
        owned = sorted(n for n, v in (an_real.get("symbols") or {}).items()
                       if v["owners"] != "all" and len(v["owners"]) == 1 and n.startswith("render"))
        dyn_copy = ""
        for nm in owned[:8]:
            ind = an_real["symbols"][nm]["owners"][0]
            start = src.find(f"function {nm}(".encode())
            if start < 0:
                continue
            end = src.find(b"\n  function ", start + 10)
            m = re.search(rb">([A-Z][a-z]{3,})</", src[start:end if end > 0 else len(src)])
            if not m:
                continue
            pos = start + m.end(1)
            fp = RS.compute_footprint([("M", "js/app.js", src, src[:pos] + b"x" + src[pos:])], [], ctx=ctx, known_release_gates=set())
            real_cases += 1
            if fp["kind"] == "cosmetic" and fp["industries"] == [ind]:
                dyn_copy = f"{nm} ({ind})"
                break
        check(bool(dyn_copy), f"5 real: a copy edit in a one-industry render function is Cosmetic for that industry ({dyn_copy or 'none found in ' + str(owned[:8])})")
        if owned:
            nm = owned[0]
            start = src.find(f"function {nm}(".encode())
            brace = src.find(b"{", start)
            if start >= 0 and brace > start:
                fp = RS.compute_footprint([("M", "js/app.js", src, src[:brace + 1] + b" void 0;" + src[brace + 1:])], [], ctx=ctx, known_release_gates=set())
                real_cases += 1
                check(at_least(fp, "local") and fp["industries"] != [], f"5 real: a statement added to {nm} is never below One industry ({fp['kind']} {fp['industries']})")
        check(real_cases >= 4, f"5 real cases run: {real_cases} (at least 4 when the isabi-app checkout is here)")

    print(f"\n{PASSES} passed, {len(FAILS)} failed, {len(faults)} seeded faults, {time.time() - t_start:.1f}s")
    if FAILS:
        print("FAILED:\n  " + "\n  ".join(FAILS))
        return 1
    print("GATE: PASS")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    finally:
        import shutil
        shutil.rmtree(_TMP_CACHE, ignore_errors=True)
