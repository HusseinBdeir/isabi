/**
 * Shared industry and view filter helper for ISABI browser release gates.
 *
 * Kept byte-identical between `isabi-app/build/_gate_scope.mjs` and
 * `isabi/build/_gate_scope.mjs` so GitHub Actions (`isabi`-only checkout)
 * and local/release runs resolve identically.
 *
 * Environment variables:
 *   ISABI_GATE_INDUSTRIES   Comma/space list of industries (`mfg,hsp,trd,re,hld,ins`)
 *   ISABI_GATE_VIEWS        Comma/space list of view ids (leading `#` stripped)
 *   ISABI_TIERS=off         Force unfiltered
 *   ISABI_GATE_FILTER=off   Force unfiltered
 *   ISABI_FULL_GATES=1      Force unfiltered
 *
 * Fail-closed guarantee: any unknown/malformed token, `'all'`, `'none'`, or empty
 * filter falls back cleanly to unfiltered (`allIndustries: true` / `allViews: true`),
 * never skipping assertions accidentally. When unfiltered (`!scope.isFiltered`),
 * gates run byte-for-byte the same checks and counts as before Phase 2.
 */

export const ALL_INDUSTRIES = Object.freeze(['mfg', 'hsp', 'trd', 're', 'hld', 'ins']);

const INDUSTRY_ALIASES = Object.freeze({
  mfg: 'mfg',
  manufacturing: 'mfg',
  hsp: 'hsp',
  hospitality: 'hsp',
  trd: 'trd',
  trading: 'trd',
  re: 're',
  realestate: 're',
  real_estate: 're',
  hld: 'hld',
  holding: 'hld',
  ins: 'ins',
  insurance: 'ins',
  all: 'all',
});

export const COMPANY_TO_INDUSTRY = Object.freeze({
  wtc: 'mfg',
  bbconstruction: 'mfg',
  lions: 'mfg',
  lionstransport: 'mfg',
  lions_transport: 'mfg',
  'lions-transport': 'mfg',
  blanca: 'hsp',
  launa: 'hsp',
  la_una: 'hsp',
  'la una': 'hsp',
  palms: 'hsp',
  voile: 'hsp',
  platinum: 'hsp',
  korri: 'trd',
  korriauto: 'trd',
  korri_auto: 'trd',
  'korri auto': 'trd',
  shacman: 'trd',
  properties: 're',
  c4235: 're',
  '4235': 're',
  '4235company': 're',
  '4235_company': 're',
  company4235: 're',
  '4235 company s.a.l': 're',
  '4235 company sal': 're',
  holding: 'hld',
  bdeirholding: 'hld',
  bdeir_holding: 'hld',
  'bdeir holding': 'hld',
  insurance: 'ins',
  insuranceco: 'ins',
  'insurance company': 'ins',
  ins_broker: 'ins',
  ins_brokerage: 'ins',
  bdeir_ins: 'ins',
});

const SHARED_KNOWN_VIEWS = Object.freeze([
  'alert_rules', 'alerts', 'ap', 'approvals', 'assets', 'cashflow', 'cashflow_analytics',
  'coa_classes', 'conversions', 'daily_ops', 'documents', 'entities', 'expenses',
  'expenses_analytics', 'external', 'forms', 'gl', 'gl_automation', 'kiosks', 'ledger',
  'ledger_treasury', 'loans', 'overview', 'overview_cash', 'overview_profit',
  'overview_revenue', 'overview_wc', 'owner_billing', 'payroll', 'payroll_analytics',
  'payroll_attendance', 'payroll_contracts', 'pbi', 'rate_changes', 'records',
  'recurring_expenses', 'reg_categories', 'reg_currencies', 'reg_customers', 'reg_drivers',
  'reg_equipment', 'reg_fx_rates', 'reg_items', 'reg_products', 'reg_regions',
  'reg_roles', 'reg_sites', 'reg_staff', 'reg_staff_ids', 'reg_suppliers', 'reg_vat_rates',
  'sentinels', 'statements', 'suppliers', 'tables', 'users', 'void_log',
  're_maintenance', 'trd_parts',
]);

// Derived from isabi/build/app_symbol_owners.json `viewIndustry` (non-'all' entries).
// Shared views (`daily_ops`, `ap`, `cashflow`, `payroll`, `owner_billing`, etc.) and any
// unlisted view return `'all'` so unknown views are never wrongly skipped.
export const VIEW_TO_INDUSTRY = Object.freeze({
  ar: 'mfg',
  customers: 'mfg',
  fleet: 'mfg',
  fleet_analytics: 'mfg',
  fleet_drivers: 'mfg',
  fleet_equip: 'mfg',
  fleet_maint: 'mfg',
  group_transfers: 'mfg',
  jv: 'mfg',
  payroll_allowances: 'mfg',
  pricing: 'mfg',
  raw: 'mfg',
  raw_analytics: 'mfg',
  raw_jv: 'mfg',
  raw_pricing: 'mfg',
  sales: 'mfg',
  sales_analytics: 'mfg',
  sales_vat: 'mfg',
  warehouse: 'mfg',
  warehouse_parts: 'mfg',
  workforce_map: 'mfg',
  hld_assets: 'hld',
  hld_consolidation: 'hld',
  hld_distributions: 'hld',
  hld_due_matrix: 'hld',
  hld_entities: 'hld',
  hld_extended: 'hld',
  hld_interactions: 'hld',
  hld_loans: 'hld',
  hld_open_recon: 'hld',
  hld_partners: 'hld',
  hsp_energy: 'hsp',
  hsp_floor: 'hsp',
  hsp_maint: 'hsp',
  hsp_memberships: 'hsp',
  hsp_menu: 'hsp',
  hsp_partners: 'hsp',
  hsp_pos: 'hsp',
  hsp_revenue: 'hsp',
  hsp_stock: 'hsp',
  hsp_vat: 'hsp',
  ins_agreements: 'ins',
  ins_billing: 'ins',
  ins_catalogue: 'ins',
  ins_claims: 'ins',
  ins_items: 'ins',
  ins_policies: 'ins',
  ins_remittances: 'ins',
  ins_renewals: 'ins',
  ins_statements: 'ins',
  re_instalments: 're',
  re_invoicing: 're',
  re_leases: 're',
  re_ownership: 're',
  re_properties: 're',
  re_receipts: 're',
  re_recharges: 're',
  re_sales: 're',
  re_units: 're',
  re_valuations: 're',
  re_workorders: 're',
  trd_grn: 'trd',
  trd_landed: 'trd',
  trd_movements: 'trd',
  trd_partner_soa: 'trd',
  trd_partners: 'trd',
  trd_purchases: 'trd',
  trd_receivables: 'trd',
  trd_recon: 'trd',
  trd_sales: 'trd',
  trd_stock: 'trd',
  trd_targets: 'trd',
  trd_trucks: 'trd',
  trd_warranty: 'trd',
});

const VIEW_PREFIX_TO_INDUSTRY = Object.freeze([
  ['hsp_', 'hsp'],
  ['trd_', 'trd'],
  ['re_', 're'],
  ['hld_', 'hld'],
  ['ins_', 'ins'],
]);

const KNOWN_VIEWS = new Set([
  ...SHARED_KNOWN_VIEWS,
  ...Object.keys(VIEW_TO_INDUSTRY),
]);

const VALID_VIEW_RE = /^[a-z0-9][a-z0-9_-]*$/;

export function normalizeIndustry(raw) {
  const key = String(raw ?? '').trim().toLowerCase().replace(/-/g, '_');
  if (!key) return null;
  return INDUSTRY_ALIASES[key] || null;
}

export function industryForCompanyScope(scope) {
  const key = String(scope ?? '').trim().toLowerCase();
  if (!key || key === 'all' || key === 'democompany' || key === 'demo') return 'all';
  if (key === 'manufacturing-group') return 'mfg';
  if (key.startsWith('industry:')) {
    const label = key.slice('industry:'.length).trim();
    if (label.startsWith('manufacturing')) return 'mfg';
    if (label.startsWith('hospitality')) return 'hsp';
    if (label.startsWith('automotive') || label.startsWith('trading')) return 'trd';
    if (label.startsWith('real estate') || label.startsWith('realestate')) return 're';
    if (label.startsWith('holding')) return 'hld';
    if (label.startsWith('insurance')) return 'ins';
    return 'all';
  }
  return COMPANY_TO_INDUSTRY[key] || 'all';
}

export function normalizeViewId(viewId) {
  const clean = String(viewId ?? '').trim().replace(/^#+/, '').split(/[/?]/)[0].trim().toLowerCase();
  if (!clean || !VALID_VIEW_RE.test(clean)) return '';
  return clean;
}

export function industryForView(viewId) {
  const clean = normalizeViewId(viewId);
  if (!clean) return 'all';
  if (Object.prototype.hasOwnProperty.call(VIEW_TO_INDUSTRY, clean)) {
    return VIEW_TO_INDUSTRY[clean];
  }
  for (const [prefix, ind] of VIEW_PREFIX_TO_INDUSTRY) {
    if (clean.startsWith(prefix)) return ind;
  }
  return 'all';
}

function isKillSwitchOn(env) {
  const tiers = String(env?.ISABI_TIERS ?? '').trim().toLowerCase();
  if (tiers === 'off' || tiers === '0' || tiers === 'false') return true;
  const gateFilter = String(env?.ISABI_GATE_FILTER ?? '').trim().toLowerCase();
  if (gateFilter === 'off' || gateFilter === '0' || gateFilter === 'false') return true;
  const fullGates = String(env?.ISABI_FULL_GATES ?? '').trim().toLowerCase();
  if (fullGates === '1' || fullGates === 'true' || fullGates === 'yes' || fullGates === 'on') return true;
  return false;
}

function parseIndustries(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  const tokens = text.split(/[\s,]+/).filter(Boolean);
  if (!tokens.length) return null;
  const picked = new Set();
  for (const tok of tokens) {
    const clean = tok.replace(/^#+/, '').trim();
    const norm = normalizeIndustry(clean);
    if (!norm || norm === 'all') {
      // Fail closed to unfiltered on `'all'`, `'none'`, or any unknown token.
      return null;
    }
    picked.add(norm);
  }
  if (!picked.size || picked.size >= ALL_INDUSTRIES.length) return null;
  return ALL_INDUSTRIES.filter(ind => picked.has(ind));
}

function parseViews(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  const tokens = text.split(/[\s,]+/).filter(Boolean);
  if (!tokens.length) return null;
  const picked = new Set();
  for (const tok of tokens) {
    const stripped = tok.replace(/^#+/, '').trim().toLowerCase();
    if (!stripped || stripped === 'all' || stripped === 'none' || !VALID_VIEW_RE.test(stripped) || !KNOWN_VIEWS.has(stripped)) {
      // Fail closed to all views on `'all'`, `'none'`, malformed, or unknown view tokens.
      return null;
    }
    picked.add(stripped);
  }
  return picked.size ? [...picked] : null;
}

export function readGateScope(env = process.env) {
  const kill = isKillSwitchOn(env);
  const industriesList = kill ? null : parseIndustries(env?.ISABI_GATE_INDUSTRIES);
  const viewsList = kill ? null : parseViews(env?.ISABI_GATE_VIEWS);

  const allIndustries = !industriesList;
  const allViews = !viewsList;
  const isFiltered = !allIndustries || !allViews;

  const industries = Object.freeze(allIndustries ? [...ALL_INDUSTRIES] : [...industriesList]);
  const views = allViews ? null : Object.freeze([...viewsList]);
  const industrySet = new Set(industries);
  const viewSet = views ? new Set(views) : null;

  function hasIndustry(ind) {
    if (allIndustries) return true;
    const norm = normalizeIndustry(ind);
    if (norm === 'all' || norm === null) return true; // fail closed on `'all'` or unknown
    return industrySet.has(norm);
  }

  function hasAnyIndustry(inds) {
    if (allIndustries) return true;
    if (!Array.isArray(inds) || !inds.length) return true;
    return inds.some(ind => hasIndustry(ind));
  }

  function hasCompany(coScope) {
    if (allIndustries) return true;
    return hasIndustry(industryForCompanyScope(coScope));
  }

  function hasView(viewId, coScope = null) {
    const cleanView = normalizeViewId(viewId);
    const viewInd = industryForView(cleanView || viewId);
    const scopeInd = coScope ? industryForCompanyScope(coScope) : 'all';
    if (scopeInd !== 'all' && !hasIndustry(scopeInd)) return false;
    if (viewInd !== 'all' && !hasIndustry(viewInd)) return false;
    if (scopeInd !== 'all' && viewInd !== 'all' && scopeInd !== viewInd) return false;
    if (allViews) return true;
    if (!cleanView || !KNOWN_VIEWS.has(cleanView)) return true; // fail closed on empty/unknown view identifier
    return viewSet.has(cleanView);
  }

  function filterCompanies(list, getKey = x => x) {
    if (!Array.isArray(list)) return [];
    if (allIndustries) return list;
    return list.filter(item => hasCompany(getKey(item)));
  }

  function filterViews(list, getView = x => x, getCompany = null) {
    if (!Array.isArray(list)) return [];
    if (!isFiltered) return list;
    return list.filter(item => hasView(getView(item), getCompany ? getCompany(item) : null));
  }

  function scaleMin(unfilteredMin, keptCount, fullCount, floor = 1) {
    if (!isFiltered) return unfilteredMin;
    if (unfilteredMin <= 0) return 0;
    if (!(fullCount > 0) || keptCount >= fullCount) return unfilteredMin;
    if (keptCount <= 0) return 0;
    const scaled = Math.floor((unfilteredMin * keptCount) / fullCount);
    return Math.min(unfilteredMin, Math.max(floor, scaled));
  }

  function serializable() {
    return {
      isFiltered,
      allIndustries,
      allViews,
      industries: [...industries],
      views: views ? [...views] : null,
    };
  }

  function logFilteredRun(gateName, startedAtMs = null) {
    if (!isFiltered) return;
    const indLabel = allIndustries ? 'all' : industries.join(',');
    const viewLabel = allViews ? 'all' : views.join(',');
    const elapsedPart = Number.isFinite(startedAtMs)
      ? ` elapsed=${((Date.now() - startedAtMs) / 1000).toFixed(2)}s`
      : '';
    console.log(`[gate-scope] ${gateName} industries=${indLabel} views=${viewLabel}${elapsedPart}`);
  }

  return Object.freeze({
    isFiltered,
    allIndustries,
    allViews,
    industries,
    views,
    hasIndustry,
    hasAnyIndustry,
    hasCompany,
    hasView,
    filterCompanies,
    filterViews,
    scaleMin,
    serializable,
    logFilteredRun,
  });
}

export default {
  ALL_INDUSTRIES,
  COMPANY_TO_INDUSTRY,
  VIEW_TO_INDUSTRY,
  normalizeIndustry,
  normalizeViewId,
  industryForCompanyScope,
  industryForView,
  readGateScope,
};
