"""Gate: Release Lanes Phase 1 footprint (release_scope.compute_footprint, app_symbol_owners.py).

Checks, offline:
  1. ISABI_TIERS=off gives today's classify_diff_blobs output byte for byte (no `footprint` key); shadow adds it and
     never changes `tier`. 1a2 holds that output to release_scope.py before Phase 1 with today's gate lists put into
     its tables: a scope rule's gate list may grow or shrink (1a3) while the logic stays pinned (1a4).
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


# 1a2 compares logic, not gate lists (2026-12-10: the hub badge fix could not add a gate to the Hospitality rule).
# Before comparing, every gate list in the old module's tables is swapped for today's list at the same place. A place
# is a dict key or a rule name; everything else stays the old module's: keys, rule names, patterns, window names, the
# order and count of rules, and gates written inside function bodies. So a list may grow or shrink, while a new or
# changed key, rule or pattern, or a change in how gates are put together, still fails 1a2 when a sample reaches it.
_GATE_REPOS = ("isabi", "isabi-app")


def _is_gate(v) -> bool:
    """One gate: (repo, path, runner)."""
    return isinstance(v, tuple) and len(v) == 3 and all(isinstance(x, str) for x in v) and v[0] in _GATE_REPOS


def _gate_shape(v) -> str | None:
    """"one" for a lone gate, "list" for a tuple of gates (an empty tuple counts: a rule with no gates yet may gain
    one), else None. Only same shapes swap, so a lost trailing comma (a lone gate where a list was) still fails 1a2."""
    if _is_gate(v):
        return "one"
    if isinstance(v, tuple) and all(_is_gate(g) for g in v):
        return "list"
    return None


def _holds_gate(v, depth: int = 0) -> bool:
    if depth > 6:
        return False
    if _is_gate(v):
        return True
    if isinstance(v, tuple):
        return any(_holds_gate(x, depth + 1) for x in v)
    if isinstance(v, dict):
        return any(_holds_gate(x, depth + 1) for x in v.values())
    return False


def _rule_names(t: tuple) -> list[str] | None:
    """A rule table's names (each rule a tuple whose first item is its unique name), else None."""
    if not t or not all(isinstance(r, tuple) and len(r) >= 2 and isinstance(r[0], str) for r in t):
        return None
    names = [r[0] for r in t]
    return names if len(set(names)) == len(names) else None


def _graft_gates(old, new):
    """`old` with each gate list swapped for `new`'s at the same place (see above); no other value is taken from `new`."""
    shape = _gate_shape(old)
    if shape is not None and shape == _gate_shape(new):
        return new
    if isinstance(old, dict) and isinstance(new, dict):
        return {k: (_graft_gates(v, new[k]) if k in new else v) for k, v in old.items()}
    if isinstance(old, tuple) and isinstance(new, tuple):
        names_old, names_new = _rule_names(old), _rule_names(new)
        if names_old is not None and names_new is not None:
            by_name = dict(zip(names_new, new))
            return tuple(_graft_gates(r, by_name[n]) if n in by_name else r for n, r in zip(names_old, old))
        if len(old) == len(new):
            return tuple(_graft_gates(a, b) for a, b in zip(old, new))
    return old


def _with_todays_gate_lists(pre, now=None) -> list[str]:
    """Put `now`'s (default: today's release_scope) gate lists into the old module `pre`, in place. Returns the
    tables that changed."""
    now = RS if now is None else now
    changed = []
    for name, old in list(vars(pre).items()):
        if not name.startswith("_") or not _holds_gate(old) or not hasattr(now, name):
            continue
        grafted = _graft_gates(old, getattr(now, name))
        if grafted != old:
            setattr(pre, name, grafted)
            changed.append(name)
    return changed


def _off_parity(pre, cases: list[dict]) -> list[bool]:
    """Per case: ISABI_TIERS=off output of today's classifier equals the old module's, byte for byte."""
    os.environ[RS.TIERS_ENV] = "off"
    try:
        return [json.dumps(pre.classify_diff_blobs(**c), sort_keys=True) == json.dumps(RS.classify_diff_blobs(**c), sort_keys=True)
                for c in cases]
    finally:
        os.environ.pop(RS.TIERS_ENV, None)


def _off_gates(case: dict) -> list:
    os.environ[RS.TIERS_ENV] = "off"
    try:
        return RS.classify_diff_blobs(**case)["gates"]
    finally:
        os.environ.pop(RS.TIERS_ENV, None)


_PROBE_GATE = ("isabi-app", "build/verify_tiers_probe_1a3.mjs", "node")   # never on disk: only 1a3 puts it in a list


def _with_rs_tables(edits: dict, fn):
    """Run fn() with today's release_scope tables replaced as `edits` says ({name: new value}), then put them back."""
    saved = {n: getattr(RS, n) for n in edits}
    try:
        for n, v in edits.items():
            setattr(RS, n, v)
        return fn()
    finally:
        for n, v in saved.items():
            setattr(RS, n, v)


def _gate_list_controls(cases: list[dict]) -> None:
    """1a3 / 1a4 on the fixture cases of 1a2 (cases[2] edits css/form_craft.css, cases[4] the logic of a Hospitality
    helper), each against a fresh old module, with today's tables edited for the moment."""
    rules = RS._APP_SYMBOL_RULES
    hsp_at = [i for i, r in enumerate(rules) if r[0] == "hospitality"]
    if len(hsp_at) != 1 or len(RS._APP_SCOPED_GATES.get("css/form_craft.css", ())) < 1 or len(cases) < 5:
        check(False, "1a3 the 1a2 controls find the Hospitality rule, the css/form_craft.css list and 5 fixture cases")
        return
    i = hsp_at[0]
    name, pat, gates, wins = rules[i]
    app_scoped = dict(RS._APP_SCOPED_GATES)
    dropped = app_scoped["css/form_craft.css"][-1]
    app_scoped["css/form_craft.css"] = app_scoped["css/form_craft.css"][:-1]
    grown = {"_APP_SYMBOL_RULES": rules[:i] + ((name, pat, gates + (_PROBE_GATE,), wins),) + rules[i + 1:],
             "_APP_SCOPED_GATES": app_scoped}

    def parity_run(graft: bool = True):
        pre = _load_pre_phase1_scope()
        if graft:
            _with_todays_gate_lists(pre)
        return _off_parity(pre, cases)

    def grow_run():
        return parity_run(), parity_run(graft=False), _off_gates(cases[2]), _off_gates(cases[4])

    same, same_ungrafted, g2, g4 = _with_rs_tables(grown, grow_run)
    as_lists = lambda gs: [list(g) for g in gs]  # noqa: E731
    reached = list(_PROBE_GATE) in as_lists(g4) and bool(g2) and list(dropped) not in as_lists(g2)
    check(all(same) and reached and not same_ungrafted[2] and not same_ungrafted[4],
          f"1a3 a gate added to the Hospitality rule and one taken off css/form_craft.css: 1a2 passes, while the "
          f"old byte-for-byte compare fails on both (as on 2026-12-10) ({same}, old {same_ungrafted}, reached={reached})")

    never = re.compile(r"^(?!)")
    no_form_craft = {k: v for k, v in RS._APP_SCOPED_GATES.items() if k != "css/form_craft.css"}
    i18n_list = RS._APP_SCOPED_GATES.get("build/i18n_dict.json", ())
    lone_i18n = dict(RS._APP_SCOPED_GATES, **{"build/i18n_dict.json": i18n_list[0]}) if i18n_list else None
    caught = {
        "Hospitality rule pattern": _with_rs_tables(
            {"_APP_SYMBOL_RULES": rules[:i] + ((name, never, gates, wins),) + rules[i + 1:]}, parity_run),
        "css/form_craft.css key gone": _with_rs_tables({"_APP_SCOPED_GATES": no_form_craft}, parity_run),
        "lone gate where a list was (lost trailing comma)":
            _with_rs_tables({"_APP_SCOPED_GATES": lone_i18n}, parity_run) if lone_i18n else [True] * len(cases),
    }
    check(not caught["Hospitality rule pattern"][4] and not caught["css/form_craft.css key gone"][2]
          and not caught["lone gate where a list was (lost trailing comma)"][1],
          f"1a4 NEGATIVE: a logic change in today's tables (a rule's pattern, a table's key, a lone gate where a list "
          f"was) still fails 1a2 ({caught})")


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


def _switch_checks(room_cls, frow, write_log) -> None:
    """4s. The owner's yes as one command (owner 2026-12-12, "#1"): tier_shadow_report.py --switch <tier> --live <tiers>
    counts again with ISABI_TIERS unset, on the live log through the release room, and writes both pins dated only when
    the tier reads ready, the drill has a receipt a phone took, the live tiers are as named and main reads the same
    setting; OWNER_PHONE_DRILL only from the owner's word. Run on copies of this checkout's two files."""
    import release_tiers as RT
    import tier_shadow_report as TSR

    print("4s. the owner's yes as one command (tier_shadow_report.py --switch)")
    s_dir = Path(tempfile.mkdtemp(prefix="isabi-tier-switch-"))
    b_dir = s_dir / "build"
    b_dir.mkdir()
    scope_src, pin_src = (BUILD / "release_scope.py").read_bytes(), (BUILD / "verify_release_tiers.py").read_bytes()
    # The pins as they read before any yes (this checkout's may hold one already): shadow, no drill recorded.
    pin_shadow = re.sub(rb'(?m)^OWNER_TIERS_DEFAULT = "[^"\r\n]*"', b'OWNER_TIERS_DEFAULT = "shadow"', pin_src, count=1)
    pin_shadow = re.sub(rb"(?m)^OWNER_PHONE_DRILL = [^\r\n]*", b'OWNER_PHONE_DRILL = ""', pin_shadow, count=1)
    scope_shadow = re.sub(rb'(?m)^TIERS_DEFAULT = "[^"\r\n]*"', b'TIERS_DEFAULT = "shadow"', scope_src, count=1)

    def reset(scope: bytes = scope_shadow, pin: bytes = pin_shadow) -> None:
        (b_dir / "release_scope.py").write_bytes(scope)
        (b_dir / "verify_release_tiers.py").write_bytes(pin)

    def files() -> tuple[bytes, bytes]:
        return (b_dir / "release_scope.py").read_bytes(), (b_dir / "verify_release_tiers.py").read_bytes()

    def pins() -> tuple[str | None, str | None, str | None]:
        s_l = TSR._read_lines(b_dir / "release_scope.py")
        p_l = TSR._read_lines(b_dir / "verify_release_tiers.py")
        return (TSR._pin_value(s_l[TSR._pin_line(s_l, "TIERS_DEFAULT")]),
                TSR._pin_value(p_l[TSR._pin_line(p_l, "OWNER_TIERS_DEFAULT")]),
                TSR._pin_value(p_l[TSR._pin_line(p_l, "OWNER_PHONE_DRILL")]))

    live_log = s_dir / "live.jsonl"
    rows = [frow(300 + i, "cosmetic", f"2026-12-12T01:{i:02d}:00Z") for i in range(10)]
    rows += [frow(320 + i, "shared", f"2026-12-12T02:{i:02d}:00Z") for i in range(5)]
    write_log(live_log, rows)
    sweep = s_dir / "sweep"
    sweep.mkdir()
    receipt = sweep / TSR.DRILL_RECEIPT_FILE
    dkey = "isabi-rel-sweep-drill-20261212T030000Z-abcdef"

    def git_ok(main_now: str = "shadow"):
        return lambda _b: {"main": main_now, "note": "", "dirty": []}   # main reads as given, the pin files clean
    main_ok = git_ok()
    saved_env = {k: os.environ.get(k) for k in (RS.TIERS_ENV, TSR.POST_SWEEP_DIR_ENV, RT.FLEET_ENV)}
    saved_live = RT.DEFAULT_SHADOW_LOG
    try:
        RT.DEFAULT_SHADOW_LOG = live_log
        os.environ[TSR.POST_SWEEP_DIR_ENV] = str(sweep)
        os.environ.pop(RT.FLEET_ENV, None)
        os.environ.pop(RS.TIERS_ENV, None)
        n_cache = [0]

        def sw(tier: str, live: str, *, word: str = "", key: str = dkey, room=None, log=None, main=main_ok):
            n_cache[0] += 1
            return TSR.switch_tier(tier, live, drill_word=word, drill_key=key if word else "", build_dir=b_dir,
                                   today="2026-12-12", log_path=log or live_log,
                                   fleet=room or room_cls(room_id=f"room-s{n_cache[0]}"),
                                   fleet_cache=s_dir / f"cache-{n_cache[0]}.json", pc="PcS", git_state=main)

        reset()
        before = files()
        bad = [sw("shared", "none")[0], sw("bogus", "none")[0], sw("cosmetic", "cosmetic,nope")[0]]
        check(bad == [2, 2, 2] and files() == before,
              f"4s.1 a word that names no tier that can go on (Shared core, a typo, a bad --live) writes nothing ({bad})")
        c_nod, t_nod = sw("cosmetic", "none")
        check(c_nod == 3 and "drill" in " ".join(t_nod) and files() == before,
              f"4s.2 no drill receipt a phone took: refused, nothing written ({c_nod}: {t_nod[-1:]})")
        receipt.write_text(json.dumps({"v": 1, "key": "isabi-rel-sweep-drill-20261212T030000Z-abcdef",
                                       "sentAt": "2026-12-12T03:00:05Z", "devices": 2, "ok": 2}), encoding="utf-8")
        c_ask, t_ask = sw("cosmetic", "none")
        c_ph, _t_ph = sw("cosmetic", "none", word="<the owner's words>")
        check(c_ask == 4 and "Ask the owner whether the phone notice drill reached their phone" in " ".join(t_ask)
              and f"Only if they say it did, run: python build/tier_shadow_report.py --switch cosmetic --live none "
                  f"--drill-key {dkey} --drill-word" in " ".join(t_ask)
              and "sweep-drill runs again first" in " ".join(t_ask) and c_ph == 2 and files() == before,
              f"4s.3 OWNER_PHONE_DRILL empty: without the owner's word (or with the placeholder) nothing is written, and "
              f"it says what to ask and the exact run for a yes ({c_ask}, {c_ph})")
        # Red-team 2026-12-12 (High): the owner's no or maybe never fills the drill pin.
        nos = [sw("cosmetic", "none", word=w)[0] for w in ("No, nothing came through", "no", "nope", "It didn't come",
                                                            "It didn’t come", "didnt arrive", "not sure", "maybe",
                                                            "pas reçu", "لا", "لم يصل", "I never got it")]
        c_nokey, _ = sw("cosmetic", "none", word="Yes, it came", key="")
        c_oldkey, t_oldkey = sw("cosmetic", "none", word="Yes, it came", key="isabi-rel-sweep-drill-20261211T030000Z-abcdef")
        check(nos == [2] * 12 and c_nokey == 2 and c_oldkey == 3 and "Ask the owner about that one" in " ".join(t_oldkey)
              and files() == before,
              f"4s.3b a drill word that reads as a no or a maybe (English, French, Arabic), one without --drill-key, or "
              f"one about another drill fills nothing ({nos}, {c_nokey}, {c_oldkey})")
        # Red-team round 2: Arabizi noes and non-answers are no yes either; a plain yes in each language is.
        not_yes = [w for w in ("ma wosel", "Ma wosel", "la2", "mesh wasel", "idk", "let me check", "I will check later",
                               "Which drill?", "hmm", "Negative", "Did it?", "eh?", "اي تمرين؟")
                   if not TSR._drill_word_refusal(w)]
        yes_ok = [w for w in ("eh wosel", "Oui, reçu", "نعم وصل", "Yes, it reached my phone", "It arrived", "Got it")
                  if TSR._drill_word_refusal(w)]
        check(not not_yes and not yes_ok,
              f"4s.3c Arabizi noes and non-answers are refused, a plain yes in English, French, Arabic or Arabizi is taken "
              f"(taken wrongly: {not_yes}; refused wrongly: {yes_ok})")
        c_live, t_live = sw("cosmetic", "cosmetic", word="it came through")
        c_main, t_main = sw("cosmetic", "none", word="it came through", main=git_ok("cosmetic"))
        c_nofetch, t_nofetch = sw("cosmetic", "none", word="it came through",
                                  main=lambda _b: {"main": None, "note": "origin/main could not be fetched", "dirty": []})
        c_nogit, _ = sw("cosmetic", "none", word="it came through", main=lambda _b: {"main": None, "note": "git could not be run", "dirty": None})
        c_dirty, t_dirty = sw("cosmetic", "none", word="it came through",
                              main=lambda _b: {"main": "shadow", "note": "", "dirty": [" M build/release_scope.py"]})
        check(c_live == 3 and "the yes was given with Cosmetic live" in " ".join(t_live) and c_main == 3
              and "main reads TIERS_DEFAULT = 'cosmetic'" in " ".join(t_main) and c_nofetch == 3
              and "could not be read fresh" in " ".join(t_nofetch) and c_nogit == 3 and c_dirty == 3
              and "uncommitted edits" in " ".join(t_dirty) and files() == before,
              "4s.4 a yes given with other tiers live, a checkout behind main's setting, main not readable fresh, git "
              "silent, or pin files with uncommitted edits: refused, nothing written")
        other_log = s_dir / "named.jsonl"
        write_log(other_log, rows)
        c_named, _ = sw("cosmetic", "none", word="it came through", log=other_log)
        down = room_cls(room_id="room-down")
        down.fail_pull = True
        c_down, t_down = sw("cosmetic", "none", word="it came through", room=down)
        check(c_named == 3 and c_down == 3 and "not one every PC is in" in " ".join(t_down) and files() == before,
              "4s.5 only the live log counted through the release room can say yes: a named log, or a room not read, "
              "writes nothing")
        os.environ[RS.TIERS_ENV] = "cosmetic"   # this shell's own setting: never the owner's default
        c_ok, t_ok = sw("Cosmetic", "None", word="  Yes, it reached my phone  ")
        env_after = os.environ.get(RS.TIERS_ENV)
        os.environ.pop(RS.TIERS_ENV, None)
        s_after, p_after = files()
        vs, vo, vd = pins()
        lines_s = s_after.decode("utf-8").splitlines()
        lines_p = p_after.decode("utf-8").splitlines()
        i_s, i_o = lines_s.index('TIERS_DEFAULT = "cosmetic"'), lines_p.index('OWNER_TIERS_DEFAULT = "cosmetic"')
        check(c_ok == 0 and vs == vo == "cosmetic" and env_after == "cosmetic" and "ISABI_TIERS='cosmetic'" in " ".join(t_ok)
              and vd == ("2026-12-12: drill isabi-rel-sweep-drill-20261212T030000Z-abcdef sent 2026-12-12T03:00:05Z from PcS, "
                         "pushed to 2 of 2 THEO device(s); the owner's word: \"Yes, it reached my phone\"")
              and lines_s[i_s - 1].startswith("# 2026-12-12: Cosmetic on, on the owner's yes")
              and lines_p[i_o - 1].startswith("# 2026-12-12: the owner's yes for Cosmetic (10 Cosmetic batches in shadow, 15 full")
              and len(lines_s) == len(before[0].decode("utf-8").splitlines()) + 1
              and len(lines_p) == len(before[1].decode("utf-8").splitlines()) + 2
              and RS.parse_tiers_setting(vs) == ("on", frozenset({"cosmetic"})),
              f"4s.6 with the owner's word: both pins read \"cosmetic\", each dated, OWNER_PHONE_DRILL holds the drill and "
              f"the word as said; this shell's ISABI_TIERS is left out of the count and as it was ({c_ok}: {t_ok[-3:-2]})")
        after_yes = files()
        c_again, t_again = sw("cosmetic", "none", word="again")
        c_two, _ = sw("one-industry", "none")
        c_loc, t_loc = sw("One industry", "cosmetic", main=git_ok("cosmetic"))
        check(c_again == 3 and "live already" in " ".join(t_again) and c_two == 3 and c_loc == 3
              and "One industry does not read ready" in " ".join(t_loc) and files() == after_yes,
              "4s.7 a second yes for a live tier, a yes given before Cosmetic went live, and a tier not ready are each "
              "refused: the first yes stays as written")
        # A tier switched on beside a live one keeps it; the drill already recorded needs no new word.
        rows_l = rows + [frow(340 + i, "local", f"2026-12-12T04:{i:02d}:00Z") for i in range(10)]
        write_log(live_log, rows_l)
        c_l2, t_l2 = sw("one-industry", "cosmetic", word="unused", main=git_ok("cosmetic"))
        vs2, vo2, vd2 = pins()
        check(c_l2 == 0 and vs2 == vo2 == "cosmetic,local" and vd2 == vd and "kept as recorded" in " ".join(t_l2)
              and "--drill-word was not used" in " ".join(t_l2),
              f"4s.8 the next tier's yes keeps the live one (\"cosmetic,local\") and the drill as recorded ({c_l2})")
        write_log(live_log, rows)
        # The pins disagree (edited by hand): refused. CRLF files keep their line endings.
        reset(pin=pin_shadow.replace(b'OWNER_TIERS_DEFAULT = "shadow"', b'OWNER_TIERS_DEFAULT = "cosmetic"', 1))
        hand = files()
        c_dis, _ = sw("cosmetic", "none", word="it came through")
        check(c_dis == 3 and files() == hand, "4s.9 pins that disagree (one edited by hand) are refused: nothing written")
        crlf = lambda b: re.sub(rb"\r?\n", b"\r\n", b)   # noqa: E731
        reset(crlf(scope_shadow), crlf(pin_shadow))
        c_cr, _ = sw("cosmetic", "none", word="it came through")
        cr_s, cr_p = files()
        check(c_cr == 0 and b"\r\n" in cr_s and not re.search(rb"(?<!\r)\n", cr_s + cr_p) and pins()[0] == "cosmetic",
              "4s.10 a checkout with CRLF line endings keeps them on every line it writes")
        reset()
        argv_codes = [TSR.main(["--switch", "cosmetic"]), TSR.main(["--live", "none"]),
                      TSR.main(["--switch", "cosmetic", "--live", "none", "--local"]),
                      TSR.main(["--switch", "cosmetic", "--live", "none", "--log-path", str(other_log)])]
        check(argv_codes == [2, 2, 2, 2] and files() == before,
              f"4s.11 --switch needs --live and takes no --local / --log-path: the yes counts the live log only ({argv_codes})")
        # The real git reading (red-team round 2): a repo with no origin cannot read main fresh (refused); pin files
        # with changes git has not committed are listed.
        g_dir = s_dir / "repo"
        (g_dir / "build").mkdir(parents=True)
        (g_dir / "build" / "release_scope.py").write_text('TIERS_DEFAULT = "shadow"\n', encoding="utf-8")
        (g_dir / "build" / "verify_release_tiers.py").write_text('OWNER_TIERS_DEFAULT = "shadow"\n', encoding="utf-8")
        init = subprocess.run(["git", "-C", str(g_dir), "init", "-q"], capture_output=True, text=True)
        subprocess.run(["git", "-C", str(g_dir), "add", "-A"], capture_output=True, text=True)
        gs = TSR._git_state(g_dir / "build")
        check(init.returncode == 0 and gs["main"] is None and gs["note"] == "origin/main could not be fetched"
              and isinstance(gs["dirty"], list) and len(gs["dirty"]) == 2
              and any("release_scope.py" in ln for ln in gs["dirty"]),
              f"4s.12 the real git reading: no origin to fetch is a refusal note, uncommitted pin files are listed ({gs})")
    finally:
        RT.DEFAULT_SHADOW_LOG = saved_live
        for k, v in saved_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


def main() -> int:
    t_start = time.time()
    os.environ.pop(RS.TIERS_ENV, None)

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
        fixture_cases = list(cases)
        real_js = Path(os.environ.get("ISABI_APP_SRC") or (BUILD.parent.parent / "isabi-app")) / "js" / "app.js"
        if real_js.is_file():
            src = real_js.read_bytes()
            cases.append(dict(app_changes=[("M", "js/app.js", src, src.replace(b"function esc(", b"function esc(__x, ", 1))], site_changes=[], known_release_gates=set()))
        grafted = _with_todays_gate_lists(pre)
        same = _off_parity(pre, cases)
        check(all(same), f"1a2 ISABI_TIERS=off gives byte for byte the output of release_scope.py before Phase 1 ({PRE_PHASE1}) "
                         f"on {len(cases)} changes, gate lists taken from today's tables "
                         f"({', '.join(grafted) or 'none differ'}): the logic is the same ({same})")
        _gate_list_controls(fixture_cases)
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
          and p_loc_mfg["speedMode"] == "checks-only" and p_loc_mfg["speedTarget"] == "",
          "4b.4 One-industry mfg includes mobile; single-view drops all-view billing/client edge; the speed gate runs its "
          "checks only (the timed --fast-verify was retired 2026-12-18)")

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
    # The site-only Actions checkout has no paired app. Supply only the
    # inputs needed to exercise the dry-run CLI and mocked gate dispatch.
    # Never replace a real or explicitly selected checkout.
    dry_env = dict(os.environ)
    fixture_app = None
    if not dry_env.get("ISABI_APP_SRC") and not Path(SA.APP_SRC_ROOT).exists():
        fixture_app = Path(_TMP_CACHE) / "tier-input"
        (fixture_app / "js").mkdir(parents=True)
        (fixture_app / "build").mkdir()
        for name in ("sw.js", "index.html", "manifest.json"):
            (fixture_app / name).write_bytes((BUILD.parent / "app" / name).read_bytes())
        d1 = (BUILD.parent / "functions/_lib/d1_store.js").read_text(encoding="utf-8")
        floor = re.search(r"""export const MIN_SYNC_SHELL_VER\s*=\s*['"]([0-9.]+)""", d1).group(1)
        (fixture_app / "server.py").write_text(f"MIN_SYNC_SHELL_VER = '{floor}'\n", encoding="utf-8")
        (fixture_app / "js/app.js").write_text(f"const MIN_SYNC_SHELL_FALLBACK = '{floor}';\n", encoding="utf-8")
        dry_env["ISABI_APP_SRC"] = str(fixture_app)
        print("  Site-only checkout: 4b.9 and 4b.16 use isolated app inputs")
    sync_dry = subprocess.run([sys.executable, str(BUILD / "sync_app.py"), "--dry", "--tier-plan", str(plan_json)],
                              env=dry_env, capture_output=True, text=True, check=False)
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

    # 4b.12: a narrow plan (multi-view sibling, single view, no shell) never times anything: per-release timing was
    # retired 2026-12-18, so the speed gate runs its correctness checks only, and the gate key stays covered.
    p_sib_multi = RT.compute_tier_plan(
        {"kind": "cosmetic", "industries": ["hsp"], "views": ["hsp_pos", "hsp_revenue"], "units": []},
        manifest=m_doc, release_gates=SA.RELEASE_GATES, post_sync_only_gates=SA.POST_SYNC_ONLY_GATES, has_shell=True, mode="on",
    )
    p_no_shell = RT.compute_tier_plan(
        {"kind": "cosmetic", "industries": ["hsp"], "views": ["hsp_pos"], "units": []},
        manifest=m_doc, release_gates=SA.RELEASE_GATES, post_sync_only_gates=SA.POST_SYNC_ONLY_GATES, has_shell=False, mode="on",
    )
    check(p_sib_multi["speedMode"] == "checks-only" and p_sib_multi["speedTarget"] == ""
          and "isabi-app/build/verify_speed_budget.mjs" in RT.main_suite_gate_keys(p_sib_multi)
          and p_no_shell["speedMode"] == "none"
          and all(p.get("speedMode") != "fast-verify" for p in (p_loc_mfg, p_sib_multi, p_no_shell)),
          "4b.12 narrow plans run the speed gate's checks only (no timed --fast-verify), and none without a shell")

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
        if fixture_app:
            sa_saved["APP_SRC_ROOT"] = SA.APP_SRC_ROOT
            SA.APP_SRC_ROOT = str(fixture_app)
            for _, rel, _ in (g_l, g_s, g_qb):
                (fixture_app / rel).touch()  # _fake_run needs a discoverable file for each mocked browser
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
        # No tier live, said outright: once the owner's yes puts one on by default, these checks still read shadow.
        os.environ[RS.TIERS_ENV] = "shadow"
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
    check(r_sh["fleet"]["mode"] == "local" and r_sh["fleet"]["checked"] and "Counted from this log only" in t_sh,
          "4c.11 a test's log (not the live one) is counted alone, as before: no release room, the switch offered on it")

    # ---------------------------------------------------------------------------- 4d. one fleet-wide count
    # Owner 2026-12-11 ("#1"): each PC logs only the batches it led and its own preflights' misses, so the live log's
    # report sends this PC's rows to the release room, reads every PC's back and counts them all; it offers the switch
    # only when that read worked and the room holds every row of this PC.
    print("4d. one fleet-wide count through the release room")

    room_now = TSR._parse_iso_ms("2026-12-11T12:00:00Z")

    class FakeRoom:
        """The room's /release/tiers as release.js keeps it: seq order, a known or withdrawn id kept as first written,
        pages, each PC's last word (report), tombstones (withdraw), one room id, the room's clock."""

        def __init__(self, room_id: str = "room-1", base: str = "https://room.test/release") -> None:
            self.rows: list[dict] = []
            self.next_seq = 1
            self.page = TSR.RT.FLEET_PAGE_ROWS
            self.fail_pull = self.fail_add = self.fail_report = False
            self.calls: list[tuple[str, int]] = []
            self.pcs: dict[str, dict] = {}
            self.room_id, self.base_url, self.now_ms = room_id, base, room_now

        def base(self) -> str:
            return self.base_url

        def pull(self, after: int, limit: int = 500) -> dict:
            self.calls.append(("pull", after))
            if self.fail_pull:
                raise RuntimeError("room down")
            newer = [r for r in self.rows if r["seq"] > after]
            page = newer[: min(limit, self.page)]
            return {"ok": True, "roomId": self.room_id,
                    "rows": [{"seq": r["seq"], "id": r["id"], "pc": r["pc"], "row": r["row"]} for r in page],
                    "lastSeq": page[-1]["seq"] if page else after, "more": len(newer) > len(page),
                    "rev": str(max((r["seq"] for r in self.rows), default=0)), "pcs": list(self.pcs.values()),
                    "serverTime": self.now_ms}

        def _insert(self, rid: str, pc: str, row: dict) -> None:
            self.rows.append({"seq": self.next_seq, "id": rid, "pc": pc, "row": json.loads(json.dumps(row))})
            self.next_seq += 1

        def add(self, rows: list[dict]) -> dict:
            self.calls.append(("add", len(rows)))
            if self.fail_add:
                raise RuntimeError("room refused")
            assert len(rows) <= TSR.RT.FLEET_ADD_MAX_ROWS
            assert all(len(json.dumps(r).encode("utf-8")) <= 4096 for r in rows), "a row past the room's 4 KB"
            known = {r["id"] for r in self.rows}
            for r in rows:
                if r["id"] not in known and "x-" + r["id"][2:] not in known:
                    known.add(r["id"])
                    self._insert(r["id"], r["pc"], r)
            return {"ok": True}

        def report(self, pc: str, unsent: int, newest: str) -> dict:
            self.calls.append(("report", unsent))
            if self.fail_report:
                raise RuntimeError("report refused")
            self.pcs[pc] = {"pc": pc, "unsent": unsent, "newest": newest, "reportedAt": self.now_ms}
            return {"ok": True}

        def withdraw(self, row_id: str, by: str, why: str = "") -> dict:
            tomb = "x-" + row_id[2:]
            if any(r["id"] == tomb for r in self.rows):
                return {"ok": True, "withdrawn": False, "already": True}
            self._insert(tomb, by, {"id": tomb, "pc": by, "withdraws": row_id, "why": why})
            self.rows = [r for r in self.rows if r["id"] != row_id]
            return {"ok": True, "withdrawn": True}

    fl_dir = Path(_TMP_CACHE) / "fleet"
    fl_dir.mkdir(parents=True, exist_ok=True)
    log_a, log_b = fl_dir / "a.jsonl", fl_dir / "b.jsonl"
    cache_a, cache_b = fl_dir / "a-cache.json", fl_dir / "b-cache.json"
    drill_ok_p = fl_dir / "drill.json"
    drill_ok_p.write_text(json.dumps({"v": 1, "key": "isabi-rel-sweep-drill-20261211T080000Z-abcdef",
                                      "sentAt": "2026-12-11T08:00:05Z", "devices": 2, "ok": 2}), encoding="utf-8")

    def _frow(i: int, tier: str, at: str, **kw) -> dict:
        return {**_row(i, tier), "at": at, "holder": f"s{i}", "version": f"19.6.{600 + i}", **kw}

    def _write_log(p: Path, rows_w: list[dict]) -> None:
        p.write_text("".join(json.dumps(r) + "\n" for r in rows_w), encoding="utf-8")

    def _logged(rm) -> list[dict]:
        """A stand-in room's logged rows: its drill rows (4e) left out."""
        return [r for r in rm.rows if r["row"].get("source") != TSR.DRILL_SOURCE]

    rows_a = [_frow(40 + i, "cosmetic", f"2026-12-11T01:0{i}:00Z") for i in range(9)]
    rows_a += [_frow(50 + i, "shared", f"2026-12-11T02:0{i}:00Z") for i in range(5)]
    rows_a += [{"source": "preflight", "lockId": "pf-a", "releaseTier": "cosmetic", "mode": "shadow", "releaseScope": "full",
                "at": "2026-12-11T02:30:00Z", "tierMiss": False}]   # a preflight that passed: never sent
    # lk60: a failed attempt and the run that shipped, logged in the same second: the line order decides the last row.
    rows_a += [_frow(60, "shared", "2026-12-11T03:00:00Z", failedGate="isabi-app/build/verify_a.mjs"),
               _frow(60, "shared", "2026-12-11T03:00:00Z")]
    _write_log(log_a, rows_a)
    _write_log(log_b, [_frow(70, "cosmetic", "2026-12-11T04:00:00Z")])
    room = FakeRoom()
    fl_saved = {k: os.environ.get(k) for k in (RS.TIERS_ENV, TSR.RT.FLEET_ENV, "ISABI_RELEASE_BACKEND")}
    try:
        os.environ[RS.TIERS_ENV] = "shadow"   # no tier live, as before any yes (4c above)
        os.environ.pop(TSR.RT.FLEET_ENV, None)
        # No row written here may reach the real room: with no stand-in, the room client sees a git backend (none).
        os.environ["ISABI_RELEASE_BACKEND"] = "git"

        def rep_on(p: Path, cache: Path, pc: str, rm=None) -> dict:
            return TSR.summarize_shadow_log(p, drill_receipt=drill_ok_p, fleet=rm or room, fleet_cache=cache, pc=pc)

        f_a1 = rep_on(log_a, cache_a, "PcA")             # A alone so far: 9 of its own, plus 6 Shared core
        sent_a = [r["row"].get("lockId") for r in room.rows]
        n_room_a = len(_logged(room))
        f_b1 = rep_on(log_b, cache_b, "PcB")             # B sends its one row and reads A's
        f_a2 = rep_on(log_a, cache_a, "PcA")             # A now reads B's
        t_a2 = TSR.format_report(f_a2)
        adds_before = sum(1 for c in room.calls if c[0] == "add")
        f_a3 = rep_on(log_a, cache_a, "PcA")             # nothing new: nothing sent again
        adds_after = sum(1 for c in room.calls if c[0] == "add")
        check(f_a1["fleet"]["checked"] and f_a1["tiers"]["cosmetic"]["shadowBatches"] == 9 and not f_a1["tiers"]["cosmetic"]["ready"]
              and f_a1["evidenceBatches"] == 15 and "pf-a" not in sent_a and n_room_a == len(rows_a) - 1
              and f_a1["switchSetting"] == "",
              "4d.1 A's own rows go to the room (every lead row, not a preflight that passed); 9 Cosmetic runs are not 10 "
              f"({f_a1['tiers']['cosmetic']['shadowBatches']}, evidence {f_a1['evidenceBatches']}, room {n_room_a})")
        c_a2 = f_a2["tiers"]["cosmetic"]
        check(f_b1["fleet"]["checked"] and f_b1["tiers"]["cosmetic"]["ready"] and f_b1["switchSetting"] == "cosmetic"
              and c_a2["shadowBatches"] == 10 and c_a2["ready"] and f_a2["switchSetting"] == "cosmetic"
              and f_a2["evidenceBatches"] == 16 and f_a2["distinctBatches"] == 16
              and [d["pc"] for d in f_a2["fleet"]["pcs"]] == ["PcA", "PcB"] and f_a2["fleet"]["pcs"][1]["batches"] == 1
              and "Counted on every PC through the release room: PcA 15 batches, PcB 1 batch" in t_a2,
              "4d.2 a batch led on another PC counts on this one: A's 9 plus B's 1 make Cosmetic ready on both PCs, "
              f"each row once (A {c_a2['shadowBatches']}, evidence {f_a2['evidenceBatches']}, pcs {f_a2['fleet']['pcs']})")
        check(adds_after == adds_before and f_a3["evidenceBatches"] == 16 and f_a3["totalRows"] == f_a2["totalRows"],
              "4d.3 a row the room already holds is never sent again, and is counted once though both the log and the room hold it")
        lk60 = [b for b in TSR._lead_batches(sorted(
            ({**r["row"], "pc": r["pc"]} for r in room.rows), key=lambda r: (str(r.get("pc") or ""), int(r.get("n") or 0))))
            if b.get("lockId") == "lk60"]
        check(len(lk60) == 1 and not lk60[0].get("failedGate") and f_b1["evidenceBatches"] == 16,
              "4d.4 on another PC, two rows of one lock logged in the same second keep their order (line number): the run "
              "that shipped is that lock's last row there too")

        # A preflight on B finds a miss in Cosmetic: A's tier is held back and the switch is gone, with B named.
        with log_b.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps({"source": "preflight", "lockId": "pf-b", "releaseTier": "cosmetic", "mode": "shadow",
                                 "releaseScope": "full", "at": "2026-12-11T05:00:00Z", "version": "19.6.700",
                                 "failedGate": "isabi-app/build/verify_table_craft.mjs", "tierMiss": True,
                                 "tierMissGate": "isabi-app/build/verify_table_craft.mjs"}) + "\n")
        f_b2 = rep_on(log_b, cache_b, "PcB")
        f_a4 = rep_on(log_a, cache_a, "PcA")
        t_a4 = TSR.format_report(f_a4)
        c_a4 = f_a4["tiers"]["cosmetic"]
        check(c_a4["misses"] == 1 and c_a4["ownMisses"] == 0 and not c_a4["ready"] and f_a4["switchSetting"] == ""
              and f_a4["missCount"] == 1 and f_a4["ownMissCount"] == 0
              and [{k: v for k, v in m.items() if k != "id"} for m in f_a4["misses"]]
              == [{"at": "2026-12-11T05:00:00Z", "version": "19.6.700", "releaseTier": "cosmetic",
                   "tierMissGate": "isabi-app/build/verify_table_craft.mjs", "pc": "PcB", "own": False}]
              and TSR.RT.FLEET_ROW_ID_RE.match(f_a4["misses"][0]["id"]) and f"[{f_a4['misses'][0]['id']}]" in t_a4
              and f_b2["tiers"]["cosmetic"]["ownMisses"] == 1 and f_b2["misses"][0]["own"] is True
              and "MISS 2026-12-11T05:00:00Z v19.6.700 (Cosmetic) on PcB" in t_a4,
              "4d.5 a miss a preflight logged on another PC holds the tier back on this PC's report too, named with its PC "
              f"(misses {c_a4['misses']}, own {c_a4['ownMisses']}, switch {f_a4['switchSetting']!r})")

        # The room cannot be read: the last read rows still count, but nothing is offered.
        log_c, cache_c = fl_dir / "c.jsonl", fl_dir / "c-cache.json"
        _write_log(log_c, [_frow(80 + i, "propagation", f"2026-12-11T06:0{i}:00Z") for i in range(10)])
        room_c = FakeRoom()
        for i in range(15):
            room_c.add([TSR.RT.fleet_row(_frow(90 + i, "shared", f"2026-12-11T00:{10 + i}:00Z"), pc="PcD", n=i,
                                         line=json.dumps(_frow(90 + i, "shared", f"2026-12-11T00:{10 + i}:00Z")))])
        room_c.report("PcD", 0, room_c.rows[-1]["id"])
        f_c1 = rep_on(log_c, cache_c, "PcC", room_c)
        room_c.fail_pull = True
        f_c2 = rep_on(log_c, cache_c, "PcC", room_c)
        t_c2 = TSR.format_report(f_c2)
        check(f_c1["switchSetting"] == "propagation" and f_c1["fleet"]["checked"]
              and not f_c2["fleet"]["checked"] and "room down" in f_c2["fleet"]["error"]
              and f_c2["tiers"]["propagation"]["ready"] and f_c2["evidenceBatches"] == 25
              and f_c2["switchSetting"] == "" and f_c2["switchWaitsForFleet"] and not f_c2["switchWaitsForDrill"]
              and "Fleet count NOT checked (RuntimeError: room down)" in t_c2 and "no tier is offered until it is" in t_c2,
              "4d.6 a room that cannot be read leaves the count unchecked: the rows read before still count, but no tier is "
              f"offered ({f_c2['switchSetting']!r}, waits for fleet {f_c2['switchWaitsForFleet']})")
        room_c.fail_pull = False
        room_c.fail_add = True
        with log_c.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(_frow(99, "shared", "2026-12-11T07:00:00Z")) + "\n")
        f_c3 = rep_on(log_c, cache_c, "PcC", room_c)
        room_c.fail_add = False
        f_c4 = rep_on(log_c, cache_c, "PcC", room_c)
        check(not f_c3["fleet"]["checked"] and f_c3["fleet"]["unsent"] == 1 and f_c3["switchSetting"] == ""
              and f_c4["fleet"]["checked"] and f_c4["fleet"]["unsent"] == 0 and f_c4["switchSetting"] == "propagation",
              "4d.7 a row of this PC the room did not take keeps the count unchecked until a later run sends it")

        # The room was cleared (its newest seq went back): everything is read again and this PC's rows sent again.
        room_c.rows, room_c.pcs = [], {}
        f_c5 = rep_on(log_c, cache_c, "PcC", room_c)
        check(f_c5["fleet"]["checked"] and len(_logged(room_c)) == 11 and f_c5["evidenceBatches"] == 11
              and [d["pc"] for d in f_c5["fleet"]["pcs"]] == ["PcC"],
              f"4d.8 a cleared room is read again from its start and this PC's rows sent again ({len(room_c.rows)} rows)")

        # Pages: a room that gives 3 rows per read is read to its end.
        room_p = FakeRoom()
        room_p.page = 3
        for r in room.rows:
            room_p.add([r["row"]])
        room_p.pcs = dict(room.pcs)
        f_p = rep_on(log_b, fl_dir / "p-cache.json", "PcB", room_p)
        check(f_p["fleet"]["checked"] and f_p["evidenceBatches"] == f_a4["evidenceBatches"]
              and sum(1 for c in room_p.calls if c[0] == "pull") >= len(room.rows) // 3,
              "4d.9 the room is read page by page to its end")

        # Red-team 2026-12-11 (round 1, Medium): "checked" also needs every other PC's word that the room holds all of
        # its rows, said within a day; a PC silent 14 days counts as retired (named, not waited for).
        b_said = dict(room.pcs["PcB"])
        room.pcs["PcB"] = {**b_said, "reportedAt": room_now - 25 * 3600 * 1000}
        f_stale = rep_on(log_a, cache_a, "PcA")
        room.pcs["PcB"] = {**b_said, "unsent": 2}
        f_unsent = rep_on(log_a, cache_a, "PcA")
        room.pcs["PcB"] = {**b_said, "newest": "t-" + "f" * 32}
        f_behind = rep_on(log_a, cache_a, "PcA")
        # B's rows end 2026-12-11T05:00Z; a word from 03:00Z is older than them (by more than the hour of drift allowed).
        room.pcs["PcB"] = {**b_said, "reportedAt": TSR._parse_iso_ms("2026-12-11T03:00:00Z")}
        f_newer = rep_on(log_a, cache_a, "PcA")
        room.pcs["PcB"] = {**b_said, "reportedAt": room_now - 15 * 24 * 3600 * 1000}
        f_word_old = rep_on(log_a, cache_a, "PcA")   # word 15 days old, rows from today: still adding rows, not retired
        room.pcs["PcB"] = b_said
        room.now_ms = room_now + 15 * 24 * 3600 * 1000   # 15 days on: B's word and B's rows both 15 days old
        f_retired = rep_on(log_a, cache_a, "PcA")
        room.now_ms = room_now
        room.pcs["PcA"]["reportedAt"] = room_now
        del room.pcs["PcB"]
        f_silent = rep_on(log_a, cache_a, "PcA")
        room.pcs["PcB"] = b_said
        f_back = rep_on(log_a, cache_a, "PcA")
        check(not f_stale["fleet"]["checked"] and "PcB last said it sent its rows 25 h ago" in f_stale["fleet"]["error"]
              and not f_unsent["fleet"]["checked"] and "PcB has 2 rows not in the release room yet" in f_unsent["fleet"]["error"]
              and not f_behind["fleet"]["checked"] and "PcB's newest row is not in the release room" in f_behind["fleet"]["error"]
              and not f_newer["fleet"]["checked"] and "PcB has rows newer than its last word" in f_newer["fleet"]["error"]
              and not f_word_old["fleet"]["checked"] and "PcB last said it sent its rows 360 h ago" in f_word_old["fleet"]["error"]
              and f_retired["fleet"]["checked"] and "PcB silent 14 days: counted as retired" in TSR.format_report(f_retired)
              and not f_silent["fleet"]["checked"] and "PcB has rows here but never said it sent them all" in f_silent["fleet"]["error"]
              and f_back["fleet"]["checked"] and room.pcs["PcA"]["unsent"] == 0,
              "4d.13 another PC's word: silent a day, rows unsent, newest row missing, rows newer than its word, or never "
              "said: unchecked; retired only when its word and its rows are both 14 days old; this PC says its own word on "
              f"every run ({f_word_old['fleet']['error'][:80]})")

        # Red-team round 1 (Medium): a cached copy is only trusted for the room it was read from.
        room2 = FakeRoom(room_id="room-2")   # same address, made again: A's rows are re-sent
        f_r2 = rep_on(log_a, cache_a, "PcA", room2)
        room3 = FakeRoom(room_id="room-3", base="https://other.test/release")   # another address
        f_r3 = rep_on(log_a, cache_a, "PcA", room3)
        check(f_r2["fleet"]["checked"] and len(_logged(room2)) == len(rows_a) - 1 and f_r2["evidenceBatches"] == 15
              and f_r3["fleet"]["checked"] and len(_logged(room3)) == len(rows_a) - 1 and f_r3["fleet"]["roomId"] == "room-3",
              f"4d.14 a room made again, or another room's address, is read from its start and this PC's rows sent to it "
              f"({len(room2.rows)}, {len(room3.rows)})")

        # Red-team round 1 (Medium): a false miss is withdrawn on the owner's word, on every PC, its own log's copy too.
        miss_id = f_a4["misses"][0]["id"]
        ok_w, msg_w = TSR.withdraw_row(miss_id, "a flaky gate outside the tier", room=room, by="PcA")
        f_a5 = rep_on(log_a, cache_a, "PcA")
        f_b3 = rep_on(log_b, cache_b, "PcB")
        adds_b = [c for c in room.calls if c[0] == "add"]
        ok_w2, msg_w2 = TSR.withdraw_row(miss_id, "again", room=room)
        bad_w = TSR.withdraw_row("pf-b", "x", room=room)
        t_a5 = TSR.format_report(f_a5)
        check(ok_w and "withdrawn" in msg_w and f_a5["missCount"] == 0 and f_a5["tiers"]["cosmetic"]["ready"]
              and f_a5["switchSetting"] == "cosmetic" and f_b3["missCount"] == 0 and f_b3["tiers"]["cosmetic"]["ownMisses"] == 0
              and f_b3["fleet"]["checked"] and not any(r["id"] == miss_id for r in room.rows)
              and f_a5["fleet"]["withdrawnCount"] == 1 and f_a5["fleet"]["withdrawn"][0]["id"] == miss_id
              and f_a5["fleet"]["withdrawn"][0]["by"] == "PcA" and f_b3["fleet"]["withdrawnCount"] == 1
              and "Withdrawn on the owner's word: 1 row not counted on any PC" in t_a5 and "a flaky gate outside the tier" in t_a5
              and ok_w2 and "already" in msg_w2 and bad_w[0] is False,
              "4d.15 a withdrawn row counts on no PC (the PC that logged it neither counts nor sends it again), and every "
              "report names it with who withdrew it and why")

        # Red-team round 1 (Medium): the live log offers the switch only from a count every PC is in.
        live_ready = fl_dir / "live-ready.jsonl"
        _write_log(live_ready, rows_a + [_frow(70, "cosmetic", "2026-12-11T04:00:00Z")])
        saved_default0 = TSR.RT.DEFAULT_SHADOW_LOG
        try:
            TSR.RT.DEFAULT_SHADOW_LOG = live_ready
            f_lv_local = TSR.summarize_shadow_log(live_ready, drill_receipt=drill_ok_p, fleet=False, pc="PcA")
            os.environ[TSR.RT.FLEET_ENV] = "off"
            f_lv_off = TSR.summarize_shadow_log(live_ready, drill_receipt=drill_ok_p, pc="PcA")
            os.environ.pop(TSR.RT.FLEET_ENV, None)
            f_lv_git = TSR.summarize_shadow_log(live_ready, drill_receipt=drill_ok_p, pc="PcA",
                                                fleet_cache=fl_dir / "lv-cache.json")   # git backend: no room
        finally:
            TSR.RT.DEFAULT_SHADOW_LOG = saved_default0
        check(all(f["tiers"]["cosmetic"]["ready"] and f["switchSetting"] == "" and f["switchWaitsForFleet"]
                  for f in (f_lv_local, f_lv_off, f_lv_git))
              and "no tier is offered from one PC's count of the live log" in TSR.format_report(f_lv_off)
              and not f_lv_git["fleet"]["checked"],
              "4d.16 on the live log, --local, ISABI_TIER_FLEET=off and no room each count one PC: no tier is offered")

        # Red-team round 1 (Low): a malformed row from the room never stops a report; a row stays under 4 KB whatever
        # its script; CI never reads the room.
        room_m = FakeRoom()
        room_m._insert("t-" + "a" * 32, "PcZ", {"id": "t-" + "a" * 32, "pc": "PcZ", "n": "x", "at": "2026-12-11T01:00:00Z",
                                               "source": "lead", "lockId": "lk-z", "releaseScope": "full", "releaseTier": "shared"})
        room_m.report("PcZ", 0, "t-" + "a" * 32)
        f_m = rep_on(log_b, fl_dir / "m-cache.json", "PcB", room_m)
        wide = TSR.RT.fleet_row({"source": "lead", "holder": "م" * 500, "failedGate": "\U0001F600" * 300, "lockSecs": float("nan")},
                                pc="PcA", n=3, line="x")
        gha_saved = os.environ.get("GITHUB_ACTIONS")
        os.environ["GITHUB_ACTIONS"] = "true"
        try:
            ci_room = TSR.RT.FleetRoom.available()
        finally:
            if gha_saved is None:
                os.environ.pop("GITHUB_ACTIONS", None)
            else:
                os.environ["GITHUB_ACTIONS"] = gha_saved
        check(f_m["fleet"]["checked"] and f_m["distinctBatches"] >= 2
              and len(json.dumps(wide).encode("utf-8")) < 4096 and len(wide["holder"].encode("utf-8")) <= 200
              and "lockSecs" not in wide and ci_room is False,
              "4d.17 a room row with a bad line number is read, not a crash; a row's text is capped in bytes; CI never "
              "reads the room")

        # This PC's live log only: a test's log beside its batch log is counted alone; ISABI_TIER_FLEET=off as well.
        f_off_local = TSR.summarize_shadow_log(log_a, drill_receipt=drill_ok_p, pc="PcA")
        os.environ[TSR.RT.FLEET_ENV] = "off"
        f_off = TSR.summarize_shadow_log(None, drill_receipt=drill_ok_p, pc="PcA")
        os.environ.pop(TSR.RT.FLEET_ENV, None)
        check(f_off_local["fleet"]["mode"] == "local" and f_off_local["evidenceBatches"] == 15
              and f_off["fleet"]["mode"] == "off" and f_off["fleet"]["checked"]
              and "ISABI_TIER_FLEET=off" in TSR.format_report(f_off),
              "4d.10 only the live log reaches the room: a named or test log counts itself alone, and ISABI_TIER_FLEET=off "
              "keeps the live log to this PC")

        # Writing a row: only a lead row or a miss, only on the live log, never with the fleet off; the room's copy holds
        # the report's fields, the PC and the line number.
        class Recorder:
            def __init__(self) -> None:
                self.sent: list[dict] = []

            def add(self, rows_s: list[dict]) -> dict:
                self.sent.extend(rows_s)
                return {"ok": True}

        rec = Recorder()
        live_tmp = fl_dir / "live.jsonl"
        saved_default = TSR.RT.DEFAULT_SHADOW_LOG
        try:
            TSR.RT.DEFAULT_SHADOW_LOG = live_tmp
            r1 = TSR.RT.append_shadow_record(p_cos, version="19.6.801", lock_id="lk-m1", holder="s", release_scope="full",
                                             log_path=live_tmp)
            line1 = live_tmp.read_text(encoding="utf-8").splitlines()[-1]
            m_live = TSR.RT.mirror_shadow_row(r1, line1, live_tmp, room=rec)
            r2 = TSR.RT.append_shadow_record(p_cos, version="19.6.801", lock_id="lk-m1", holder="s", release_scope="full",
                                             source="preflight", log_path=live_tmp)
            line2 = live_tmp.read_text(encoding="utf-8").splitlines()[-1]
            m_pf = TSR.RT.mirror_shadow_row(r2, line2, live_tmp, room=rec)
            m_test = TSR.RT.mirror_shadow_row(r1, line1, sh_tmp, room=rec)
            os.environ[TSR.RT.FLEET_ENV] = "off"
            m_off = TSR.RT.mirror_shadow_row(r1, line1, live_tmp, room=rec)
            os.environ.pop(TSR.RT.FLEET_ENV, None)

            class BadRoom:
                def add(self, rows_s: list[dict]) -> dict:
                    raise OSError("net down")

            m_bad = TSR.RT.mirror_shadow_row(r1, line1, live_tmp, room=BadRoom())
            m_nobackend = TSR.RT.mirror_shadow_row(r1, line1, live_tmp)   # git backend: no room, nothing sent
        finally:
            TSR.RT.DEFAULT_SHADOW_LOG = saved_default
        sent1 = rec.sent[0] if rec.sent else {}
        check(m_live and not m_pf and not m_test and not m_off and not m_bad and not m_nobackend and len(rec.sent) == 1
              and sent1.get("id") == TSR.RT.fleet_row_id(line1) and sent1.get("n") == 0 and sent1.get("lockId") == "lk-m1"
              and sent1.get("releaseTier") == "cosmetic" and sent1.get("releaseScope") == "full" and sent1.get("tierMiss") is False
              and set(sent1) <= {"id", "pc", "n", *TSR.RT.FLEET_ROW_KEYS} and "industries" not in sent1,
              "4d.11 a lead row written to the live log goes to the room at once with the report's fields; a preflight that "
              "passed, a test's log, ISABI_TIER_FLEET=off and a room that fails send nothing and never raise")
        check(TSR.RT.fleet_row_id('{"a": 1}') == TSR.RT.fleet_row_id('{"a": 1}') != TSR.RT.fleet_row_id('{"a": 2}')
              and TSR.RT.FLEET_ROW_ID_RE.match(TSR.RT.fleet_row_id("x"))
              and TSR.RT.fleet_pc("Theo") == "Theo" and TSR.RT.fleet_pc("PC/ä:x") == "PC-x" and TSR.RT.fleet_pc("") == "pc",
              "4d.12 a row's id is its line's (the same on every read, never the PC's name); a PC name keeps to what the room takes")

        # Owner 2026-12-11 ("#2"): THEO's card says why no tier reads ready, from the report's own reasons (fleet.held,
        # one entry per reason, the PC it waits for and since when).
        def _kinds(f: dict) -> list[tuple[str, str]]:
            return [(h["kind"], h["pc"]) for h in f["fleet"]["held"]]

        check(_kinds(f_c2) == [("room", "")] and _kinds(f_c3) == [("own", "PcC")] and f_c3["fleet"]["held"][0]["n"] == 1
              and _kinds(f_stale) == [("stale", "PcB")]
              and f_stale["fleet"]["held"][0]["at"] == TSR._iso_of_ms(room_now - 25 * 3600 * 1000)
              and _kinds(f_unsent) == [("unsent", "PcB")] and f_unsent["fleet"]["held"][0]["n"] == 2
              and _kinds(f_behind) == [("behind", "PcB")]
              and _kinds(f_newer) == [("newer", "PcB")] and f_newer["fleet"]["held"][0]["at"] == "2026-12-11T05:00:00Z"
              and _kinds(f_silent) == [("silent", "PcB")] and f_silent["fleet"]["held"][0]["at"] == "2026-12-11T05:00:00Z"
              and f_back["fleet"]["held"] == [] and f_a2["fleet"]["held"] == [] and f_off_local["fleet"]["held"] == []
              and all(_kinds(f) == [("one-pc", "")] for f in (f_lv_local, f_lv_off, f_lv_git))
              and all(set(h) == {"kind", "pc", "at", "n"} for f in (f_c2, f_c3, f_stale, f_newer) for h in f["fleet"]["held"]),
              "4d.18 every reason a count is not one every PC is in goes out as fleet.held (the room not read, this PC's "
              "rows or word, another PC's stale word since its time, its unsent or missing rows, rows newer than its "
              f"word, a PC that never said a word, one PC's count of the live log); none when checked ({_kinds(f_stale)})")

        # ------------------------------------------------------------------ 4e. the phone notice drill counts fleet-wide
        # Owner 2026-12-11 ("#1"): each PC's report sends its own drill receipt to the room as a drill row; every PC
        # counts the newest drill a phone took, and a PC's newest drill stands for that PC.
        print("4e. the phone notice drill counts fleet-wide")
        e_dir = fl_dir / "drill"
        e_dir.mkdir(parents=True, exist_ok=True)
        log_ea, log_eb = e_dir / "a.jsonl", e_dir / "b.jsonl"
        cache_ea, cache_eb = e_dir / "a-cache.json", e_dir / "b-cache.json"
        _write_log(log_ea, [_frow(200 + i, "cosmetic", f"2026-12-11T01:{10 + i}:00Z") for i in range(10)]
                   + [_frow(220 + i, "shared", f"2026-12-11T02:{10 + i}:00Z") for i in range(5)])
        _write_log(log_eb, [_frow(230, "shared", "2026-12-11T04:00:00Z")])
        rec_a, rec_b = e_dir / "a-receipt.json", e_dir / "b-receipt.json"

        def _receipt(p: Path, stamp: str, sent: str, ok: int, devices: int = 2) -> None:
            p.write_text(json.dumps({"v": 1, "key": f"isabi-rel-sweep-drill-{stamp}", "sentAt": sent, "by": p.stem,
                                     "devices": devices, "ok": ok}), encoding="utf-8")

        room_e = FakeRoom(room_id="room-e")

        def rep_e(log: Path, cache: Path, pc: str, receipt: Path) -> dict:
            return TSR.summarize_shadow_log(log, drill_receipt=receipt, fleet=room_e, fleet_cache=cache, pc=pc)

        def _drill_rows() -> list[dict]:
            return [r for r in room_e.rows if r["row"].get("source") == TSR.DRILL_SOURCE]

        _receipt(rec_a, "20261211T090000Z-aaaaaa", "2026-12-11T09:00:05Z", 2)
        e_a1 = rep_e(log_ea, cache_ea, "PcA", rec_a)
        e_b1 = rep_e(log_eb, cache_eb, "PcB", rec_b)          # B has run no drill
        t_b1 = TSR.format_report(e_b1)
        e_b1_local = TSR.summarize_shadow_log(log_eb, drill_receipt=rec_b, fleet=False, pc="PcB")
        d_e1 = _drill_rows()
        check(len(d_e1) == 1 and d_e1[0]["pc"] == "PcA" and d_e1[0]["row"]["ok"] == 2 and d_e1[0]["row"]["devices"] == 2
              and e_a1["phoneDrill"]["own"] is True and e_a1["switchSetting"] == "cosmetic"
              and e_b1["phoneDrill"]["pc"] == "PcA" and e_b1["phoneDrill"]["own"] is False and e_b1["phoneDrill"]["ok"] == 2
              and e_b1["tiers"]["cosmetic"]["ready"] and e_b1["switchSetting"] == "cosmetic" and not e_b1["switchWaitsForDrill"]
              and "pushed to 2 of 2 THEO device(s) at 2026-12-11T09:00:05Z on PcA" in t_b1
              and e_b1_local["phoneDrill"] is None and "not run on this PC" in TSR.format_report(e_b1_local),
              "4e.1 a drill a phone took on one PC counts on every PC: its report sends the receipt to the room as a drill "
              "row, and another PC's report offers the switch on it, naming that PC (a test's log still reads its own only)")
        check(e_b1["distinctBatches"] == 16 and e_b1["totalRows"] == 16 and e_b1["missCount"] == 0
              and e_b1["evidenceBatches"] == 16 and e_b1["fleet"]["newestAt"] == "2026-12-11T04:00:00Z"
              and [(d["pc"], d["batches"]) for d in e_b1["fleet"]["pcs"]] == [("PcA", 15), ("PcB", 1)]
              and room_e.pcs["PcA"]["newest"] == TSR.RT.fleet_row_id(log_ea.read_text(encoding="utf-8").splitlines()[-1])
              and room_e.pcs["PcA"]["unsent"] == 0 and e_b1["fleet"]["checked"],
              "4e.2 a drill row is no batch, no row of the log and no miss, and dates nothing; it goes with its PC's rows "
              "(counted in its word's unsent), while the word's newest stays its log's last row")
        _receipt(rec_b, "20261211T100000Z-bbbbbb", "2026-12-11T10:00:05Z", 0, devices=1)
        e_b2 = rep_e(log_eb, cache_eb, "PcB", rec_b)
        e_a2e = rep_e(log_ea, cache_ea, "PcA", rec_a)
        t_a2e = TSR.format_report(e_a2e)
        check(e_b2["phoneDrill"]["pc"] == "PcA" and e_b2["switchSetting"] == "cosmetic"
              and [(d["pc"], d["ok"]) for d in e_a2e["phoneDrills"]] == [("PcB", 0), ("PcA", 2)]
              and e_a2e["switchSetting"] == "cosmetic" and len(_drill_rows()) == 2
              and "PcB's newest drill reached no device (2026-12-11T10:00:05Z); run it again there" in t_a2e,
              "4e.3 a newer drill no device took on another PC leaves a drill a phone took counted, and that PC is named")
        _receipt(rec_a, "20261211T110000Z-cccccc", "2026-12-11T11:00:05Z", 0)
        e_a3e = rep_e(log_ea, cache_ea, "PcA", rec_a)
        e_b3 = rep_e(log_eb, cache_eb, "PcB", rec_b)
        t_b3 = TSR.format_report(e_b3)
        check(e_a3e["phoneDrill"]["ok"] == 0 and e_a3e["phoneDrill"]["pc"] == "PcA" and e_a3e["switchSetting"] == ""
              and e_a3e["switchWaitsForDrill"] and e_b3["switchSetting"] == "" and e_b3["switchWaitsForDrill"]
              and len(_drill_rows()) == 3 and "no device took it (2026-12-11T11:00:05Z on PcA)" in t_b3
              and "Run the phone notice drill first" in t_b3,
              "4e.4 a PC's newest drill stands for that PC: one no device took replaces its older one, so with every PC's "
              "newest unreceived no PC offers the switch")
        ok_wd, _msg_wd = TSR.withdraw_row(e_a3e["phoneDrill"]["id"], "the phone was off", room=room_e, by="PcA")
        adds_e = sum(1 for c in room_e.calls if c[0] == "add")
        e_a4e = rep_e(log_ea, cache_ea, "PcA", rec_a)
        e_b4 = rep_e(log_eb, cache_eb, "PcB", rec_b)
        check(ok_wd and e_a4e["phoneDrill"]["ok"] == 2 and e_a4e["phoneDrill"]["sentAt"] == "2026-12-11T09:00:05Z"
              and e_a4e["switchSetting"] == "cosmetic" and e_b4["switchSetting"] == "cosmetic"
              and sum(1 for c in room_e.calls if c[0] == "add") == adds_e and e_b4["fleet"]["withdrawnCount"] == 1,
              "4e.5 a drill row is withdrawn like any row, on the owner's word: no PC counts it, its PC never sends it again, "
              "and that PC's older drill stands again")
        dr1 = TSR.drill_row({"key": "isabi-rel-sweep-drill-20261211T090000Z-aaaaaa", "sentAt": "2026-12-11T09:00:05Z",
                             "ok": 1, "devices": 1}, pc="PcA")
        dr2 = TSR.drill_row({"key": "isabi-rel-sweep-drill-20261211T090000Z-aaaaaa", "sentAt": "2026-12-11T09:00:05Z",
                             "ok": 1, "devices": 1}, pc="PcB")
        check(dr1 and dr2 and dr1["id"] == dr2["id"] and TSR.RT.FLEET_ROW_ID_RE.match(dr1["id"]) and "n" not in dr1
              and dr1["source"] == TSR.DRILL_SOURCE and not TSR.RT.fleet_wanted({"source": TSR.DRILL_SOURCE})
              and TSR.drill_row({"key": "isabi-rel-sweep-0123456789ab", "ok": 1}, pc="PcA") is None
              and TSR.drill_row(None, pc="PcA") is None and len(json.dumps(dr1).encode("utf-8")) < 4096,
              "4e.6 a drill row's id is its receipt's (key and send time, never the PC's name); only a drill key makes one")

        # Red-team round 1 (High): only the receipt sweep-drill waits for reaches the room. A file named with
        # --drill-receipt on the live log counts in that run's answer only, never on another PC.
        room_n = FakeRoom(room_id="room-n")
        live_n = e_dir / "live-n.jsonl"
        _write_log(live_n, [_frow(240, "shared", "2026-12-11T05:00:00Z")])
        sweep_dir = e_dir / "sweep"
        sweep_dir.mkdir(parents=True, exist_ok=True)
        _receipt(sweep_dir / TSR.DRILL_RECEIPT_FILE, "20261211T120000Z-dddddd", "2026-12-11T12:00:05Z", 1, devices=1)
        named = e_dir / "named-receipt.json"
        _receipt(named, "20261211T080000Z-eeeeee", "2026-12-11T08:00:05Z", 2)

        class _RoomN:
            @staticmethod
            def available() -> bool:
                return True

            def __new__(cls, *a, **k):
                return room_n

        saved_room_cls, saved_live = TSR.RT.FleetRoom, TSR.RT.DEFAULT_SHADOW_LOG
        saved_sweep = os.environ.get(TSR.POST_SWEEP_DIR_ENV)
        saved_backend = os.environ.pop("ISABI_RELEASE_BACKEND", None)
        try:
            TSR.RT.FleetRoom, TSR.RT.DEFAULT_SHADOW_LOG = _RoomN, live_n
            os.environ[TSR.POST_SWEEP_DIR_ENV] = str(sweep_dir)
            n_named = TSR.summarize_shadow_log(live_n, drill_receipt=named, fleet_cache=e_dir / "n-cache.json", pc="PcN")
            drills_after_named = [r for r in room_n.rows if r["row"].get("source") == TSR.DRILL_SOURCE]
            n_default = TSR.summarize_shadow_log(live_n, fleet_cache=e_dir / "n-cache.json", pc="PcN")
            drills_after_default = [r["row"].get("drillKey") for r in room_n.rows if r["row"].get("source") == TSR.DRILL_SOURCE]
        finally:
            TSR.RT.FleetRoom, TSR.RT.DEFAULT_SHADOW_LOG = saved_room_cls, saved_live
            if saved_sweep is None:
                os.environ.pop(TSR.POST_SWEEP_DIR_ENV, None)
            else:
                os.environ[TSR.POST_SWEEP_DIR_ENV] = saved_sweep
            if saved_backend is not None:
                os.environ["ISABI_RELEASE_BACKEND"] = saved_backend
        check(n_named["fleet"]["mode"] == "room" and n_named["phoneDrill"]["ok"] == 2 and drills_after_named == []
              and drills_after_default == ["isabi-rel-sweep-drill-20261211T120000Z-dddddd"]
              and n_default["phoneDrill"]["key"] == "isabi-rel-sweep-drill-20261211T120000Z-dddddd",
              "4e.7 only this PC's own receipt (the one sweep-drill waits for) reaches the room: a receipt named with "
              f"--drill-receipt counts in that run alone ({len(drills_after_named)} drill rows sent for it)")

        # Red-team round 1 (Low): a room row marked drill that carries a miss, or has no drill's key, is no drill (a
        # miss on it still counts); a phone count above the devices pushed to is held to them.
        room_f = FakeRoom(room_id="room-f")
        room_f._insert("t-" + "b" * 32, "PcZ", {"id": "t-" + "b" * 32, "pc": "PcZ", "source": TSR.DRILL_SOURCE, "at": "2026-12-11T06:00:00Z",
                                               "drillKey": "isabi-rel-sweep-drill-20261211T060000Z-ffffff", "tierMiss": True,
                                               "releaseTier": "cosmetic", "tierMissGate": "isabi-app/build/verify_q.mjs", "ok": 3, "devices": 1})
        room_f._insert("t-" + "c" * 32, "PcY", {"id": "t-" + "c" * 32, "pc": "PcY", "source": TSR.DRILL_SOURCE, "at": "2026-12-11T07:00:00Z",
                                               "drillKey": "not-a-drill", "ok": 1, "devices": 1})
        room_f._insert("t-" + "d" * 32, "PcX", {"id": "t-" + "d" * 32, "pc": "PcX", "source": TSR.DRILL_SOURCE, "at": "2026-12-11T05:00:00Z",
                                               "drillKey": "isabi-rel-sweep-drill-20261211T050000Z-aaaaaa", "ok": 9, "devices": 2})
        for z in ("PcZ", "PcY", "PcX"):
            room_f.report(z, 0, "")
        f_forged = TSR.summarize_shadow_log(log_eb, drill_receipt=e_dir / "none.json", fleet=room_f,
                                            fleet_cache=e_dir / "f-cache.json", pc="PcB")
        check(f_forged["missCount"] == 1 and f_forged["tiers"]["cosmetic"]["misses"] == 1
              and [(d["pc"], d["ok"]) for d in f_forged["phoneDrills"]] == [("PcX", 2)]
              and f_forged["phoneDrill"]["ok"] == 2,
              "4e.8 a row marked drill that carries a miss or no drill's key is no drill (its miss still counts); a phone "
              "count above the devices pushed to is held to them")

        # ------------------------------------------------------------- 4f. every PC THEO pairs is in the count
        # Owner 2026-12-12 ("#1"): a PC with no row in the room and no word was not counted at all, while the report
        # said "counted on every PC". THEO's list of the PCs it pairs makes each of them say its word too.
        print("4f. every PC THEO pairs is in the fleet count")
        k_dir = fl_dir / "known"
        k_dir.mkdir(parents=True, exist_ok=True)
        log_ka = k_dir / "a.jsonl"
        _write_log(log_ka, [_frow(300 + i, "cosmetic", f"2026-12-11T01:{10 + i}:00Z") for i in range(10)]
                   + [_frow(320 + i, "shared", f"2026-12-11T02:{10 + i}:00Z") for i in range(5)])
        room_k = FakeRoom(room_id="room-k")
        hour = 3600 * 1000

        def rep_k(known, cache: str = "a-cache.json", rm=None) -> dict:
            return TSR.summarize_shadow_log(log_ka, drill_receipt=drill_ok_p, fleet=rm or room_k,
                                            fleet_cache=k_dir / cache, pc="PcA", known_pcs=known)

        def _ks(f: dict) -> list[tuple[str, str]]:
            return [(h["kind"], h["pc"]) for h in f["fleet"]["held"]]

        k_none = rep_k([])
        k_q = rep_k([{"pc": "PcQ", "seenAt": room_now - hour}])
        t_kq = TSR.format_report(k_q)
        room_k.report("PcQ", 0, "")
        k_q_said = rep_k([{"pc": "PcQ", "seenAt": room_now - hour}])
        check(k_none["fleet"]["checked"] and k_none["switchSetting"] == "cosmetic" and k_none["fleet"]["known"] == []
              and "THEO pairs no other PC" in TSR.format_report(k_none)
              and not k_q["fleet"]["checked"] and k_q["switchSetting"] == "" and k_q["switchWaitsForFleet"]
              and _ks(k_q) == [("unheard", "PcQ")] and k_q["fleet"]["held"][0]["at"] == ""
              and {"pc": "PcQ", "state": "unheard", "hoursAgo": None, "unsent": 0} in k_q["fleet"]["reports"]
              and "PcQ is paired with THEO but never said a word to the release room" in t_kq
              and k_q_said["fleet"]["checked"] and k_q_said["switchSetting"] == "cosmetic" and _ks(k_q_said) == []
              and "THEO's other paired PCs said their word: PcQ" in TSR.format_report(k_q_said),
              "4f.1 a PC THEO pairs with no row and no word holds the count (unheard, named, no tier offered) until it "
              f"says its word, rows or none ({_ks(k_q)})")
        del room_k.pcs["PcQ"]
        k_old_seen = rep_k([{"pc": "PcQ", "seenAt": room_now - 15 * 24 * hour}])
        k_self = rep_k([{"pc": "PcA", "seenAt": room_now}])
        k_dup = rep_k([{"pc": "PcQ", "seenAt": room_now - 15 * 24 * hour}, {"pc": "PcQ", "seenAt": room_now - hour},
                       {"pc": "bad/name", "seenAt": room_now}, {"pc": "PcU"}, "x"])
        check(k_old_seen["fleet"]["checked"] and k_old_seen["fleet"]["known"] == []
              and k_self["fleet"]["checked"] and k_self["fleet"]["known"] == []
              and _ks(k_dup) == [("unheard", "PcQ")] and k_dup["fleet"]["known"] == ["PcQ"],
              "4f.2 a PC THEO has not seen for 14 days is not waited for, this PC's own name is not another PC, and a "
              "name the room would not take or a PC with no time seen is no paired PC (the newest sighting counts)")

        # A PC THEO still sees is never retired: its old word is stale, its old rows with no word are silent.
        room_k.report("PcQ", 0, "")
        room_k._insert("t-" + "e" * 32, "PcR", {"id": "t-" + "e" * 32, "pc": "PcR", "n": 0, "at": "2026-12-11T06:00:00Z",
                                               "source": "lead", "lockId": "lk-r", "releaseScope": "full", "releaseTier": "shared"})
        room_k.now_ms = room_now + 15 * 24 * hour   # 15 days on: Q's word and R's row are both 15 days old
        seen_now = [{"pc": "PcQ", "seenAt": room_k.now_ms - hour}, {"pc": "PcR", "seenAt": room_k.now_ms - hour}]
        k_unknown = rep_k([])
        k_known = rep_k(seen_now)
        room_k.now_ms = room_now
        check(k_unknown["fleet"]["checked"] and "PcQ, PcR silent 14 days: counted as retired" in TSR.format_report(k_unknown)
              and not k_known["fleet"]["checked"] and _ks(k_known) == [("stale", "PcQ"), ("silent", "PcR")]
              and not any(r["state"] == "retired" for r in k_known["fleet"]["reports"]),
              "4f.3 a PC THEO still sees is never counted as retired: its 15-day-old word reads stale and its 15-day-old "
              f"rows with no word read silent ({_ks(k_known)})")

        # THEO's file: read for the live log's own count; none, an old one or a bad one holds it (paired).
        kf = k_dir / "known-pcs.json"

        def _kfile(at_ms: int, pcs: list, v: int = 1) -> None:
            kf.write_text(json.dumps({"v": v, "at": TSR._iso_of_ms(at_ms), "pcs": pcs}), encoding="utf-8")

        real_now = int(time.time() * 1000)
        _kfile(real_now - hour, [{"pc": "PcS", "seenAt": TSR._iso_of_ms(room_now - hour)}])
        kf_fresh = TSR.read_known_pcs(kf)
        _kfile(real_now - 30 * hour, [{"pc": "PcS", "seenAt": TSR._iso_of_ms(room_now - hour)}])
        kf_old = TSR.read_known_pcs(kf)
        _kfile(real_now, [], v=2)
        kf_shape = TSR.read_known_pcs(kf)
        kf_missing = TSR.read_known_pcs(k_dir / "none.json")
        kf.write_text("{not json", encoding="utf-8")
        kf_bad = TSR.read_known_pcs(kf)
        check(kf_fresh == ([{"pc": "PcS", "seenAt": room_now - hour}], "") and kf_old[0] is None and "30 h old" in kf_old[1]
              and kf_shape[0] is None and kf_missing[0] is None and "has not written" in kf_missing[1]
              and kf_bad[0] is None and "could not be read" in kf_bad[1],
              "4f.4 THEO's list is read only in its own shape, renewed within a day: an old, missing, unreadable or "
              f"other-shaped list is no list ({kf_old[1][:60]})")
        k_live = k_dir / "live.jsonl"
        _write_log(k_live, [_frow(340 + i, "cosmetic", f"2026-12-11T01:{10 + i}:00Z") for i in range(10)]
                   + [_frow(360 + i, "shared", f"2026-12-11T02:{10 + i}:00Z") for i in range(5)])
        room_l = FakeRoom(room_id="room-l")

        class _RoomL:
            @staticmethod
            def available() -> bool:
                return True

            def __new__(cls, *a, **k):
                return room_l

        saved_room_cls_k, saved_live_k = TSR.RT.FleetRoom, TSR.RT.DEFAULT_SHADOW_LOG
        saved_known_env = os.environ.get(TSR.FLEET_KNOWN_ENV)
        saved_backend_k = os.environ.pop("ISABI_RELEASE_BACKEND", None)
        try:
            TSR.RT.FleetRoom, TSR.RT.DEFAULT_SHADOW_LOG = _RoomL, k_live
            os.environ[TSR.FLEET_KNOWN_ENV] = str(k_dir / "none.json")
            l_missing = TSR.summarize_shadow_log(k_live, drill_receipt=drill_ok_p, fleet_cache=k_dir / "l-cache.json", pc="PcA")
            _kfile(real_now - 30 * hour, [])
            os.environ[TSR.FLEET_KNOWN_ENV] = str(kf)
            l_old = TSR.summarize_shadow_log(k_live, drill_receipt=drill_ok_p, fleet_cache=k_dir / "l-cache.json", pc="PcA")
            _kfile(real_now, [{"pc": "PcS", "seenAt": TSR._iso_of_ms(room_now - hour)}])
            l_unheard = TSR.summarize_shadow_log(k_live, drill_receipt=drill_ok_p, fleet_cache=k_dir / "l-cache.json", pc="PcA")
            room_l.report("PcS", 0, "")
            l_ok = TSR.summarize_shadow_log(k_live, drill_receipt=drill_ok_p, fleet_cache=k_dir / "l-cache.json", pc="PcA")
            l_named = TSR.summarize_shadow_log(log_ka, drill_receipt=drill_ok_p, fleet_cache=k_dir / "n-cache.json", pc="PcA")
            del room_l.pcs["PcS"]
            l_stand_in = TSR.summarize_shadow_log(k_live, drill_receipt=drill_ok_p, fleet=room_l,
                                                  fleet_cache=k_dir / "s-cache.json", pc="PcA")
        finally:
            TSR.RT.FleetRoom, TSR.RT.DEFAULT_SHADOW_LOG = saved_room_cls_k, saved_live_k
            if saved_known_env is None:
                os.environ.pop(TSR.FLEET_KNOWN_ENV, None)
            else:
                os.environ[TSR.FLEET_KNOWN_ENV] = saved_known_env
            if saved_backend_k is not None:
                os.environ["ISABI_RELEASE_BACKEND"] = saved_backend_k
        check(_ks(l_missing) == [("paired", "")] and not l_missing["fleet"]["checked"] and l_missing["switchSetting"] == ""
              and "has not written its list of paired PCs" in l_missing["fleet"]["error"]
              and _ks(l_old) == [("paired", "")] and "30 h old" in l_old["fleet"]["error"]
              and _ks(l_unheard) == [("unheard", "PcS")] and l_unheard["switchSetting"] == ""
              and l_ok["fleet"]["checked"] and l_ok["switchSetting"] == "cosmetic" and l_ok["fleet"]["known"] == ["PcS"]
              and l_named["fleet"]["mode"] == "local" and l_named["switchSetting"] == "cosmetic"
              and l_stand_in["fleet"]["checked"] and "known" not in l_stand_in["fleet"],
              "4f.5 the live log's own count reads THEO's list (ISABI_TIER_FLEET_KNOWN or ~/.theo): none or a day-old one "
              "holds it (paired), a paired PC with no word holds it (unheard); a named log and a caller's own room read "
              f"no list ({_ks(l_missing)}, {_ks(l_old)})")
    finally:
        for k, v in fl_saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    _switch_checks(FakeRoom, _frow, _write_log)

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
