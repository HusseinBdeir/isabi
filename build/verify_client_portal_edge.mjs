// build/verify_client_portal_edge.mjs - Hermetic offline Edge verification for parameterized /app/client/:tenantSlug
// Verifies static zero-hardcoding rules, _middleware.js routing/security headers, and functions/app/api/[[route]].js
// multi-tenant isolation, Owner-vs-Client JWT separation, entity scoping, presets CRUD, and ETag caching.
// Zero network calls, zero Wrangler port contention, zero writes outside memory. Run: node build/verify_client_portal_edge.mjs
import { execFileSync } from 'node:child_process';
import { createHash, createHmac, generateKeyPairSync, randomBytes, sign as cryptoSign } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { DEPLOYED_SHELL_VER } from '../functions/_lib/deployed_shell.js';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import { onRequest as onMiddlewareRequest } from '../functions/_middleware.js';
import { onRequest as onApiRequest } from '../functions/app/api/[[route]].js';
import { ensureTenantProxySecret, signEdgeSession, hashSeatPin } from '../functions/_lib/security.js';
import { computeTotpAtStep } from '../functions/_lib/totp.js';
import { findMetricConflict, normalizeActionMetric, validateActionSave } from '../functions/_lib/client_advisory.js';
import { validateAggregatorClaimUpdate } from '../functions/_lib/client_aggregators.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_SRC = [
  process.env.ISABI_APP_SRC,
  path.resolve(ROOT, '..', 'isabi-app'),
  path.resolve(ROOT, '..', 'mfg-web'),
].find(p => p && fs.existsSync(path.join(p, 'index.html')));

let failed = 0;
let passed = 0;
function check(cond, name, detail = '') {
  if (cond) {
    passed++;
    console.log(`ok    ${name}${detail ? ' - ' + detail : ''}`);
  } else {
    failed++;
    console.log(`FAIL  ${name}${detail ? ' - ' + detail : ''}`);
  }
}

// 1. Static zero-hardcoding & LF hygiene checks across shared client/Edge/deploy files
const bannedRe = new RegExp(
  'ba' + 'zooka|\\bk' + 'wd\\b|\\bs' + 'ar\\b|ku' + 'wait|sau' + 'di|quality\\s*choice',
  'i'
);
const staticTargets = [
  ['isabi/functions/_lib/client_portal.js', path.join(ROOT, 'functions', '_lib', 'client_portal.js')],
  ['isabi/functions/_lib/client_workbook.js', path.join(ROOT, 'functions', '_lib', 'client_workbook.js')],
  ['isabi/functions/_lib/client_aggregators.js', path.join(ROOT, 'functions', '_lib', 'client_aggregators.js')],
  ['isabi/functions/_lib/client_advisory.js', path.join(ROOT, 'functions', '_lib', 'client_advisory.js')],
  ['isabi/functions/_middleware.js', path.join(ROOT, 'functions', '_middleware.js')],
  ['isabi/build/deploy_cloudflare.py', path.join(ROOT, 'build', 'deploy_cloudflare.py')],
];
if (fs.existsSync(path.join(ROOT, 'app', 'js', 'client_portal.js'))) {
  staticTargets.push(['isabi/app/js/client_portal.js', path.join(ROOT, 'app', 'js', 'client_portal.js')]);
}
if (fs.existsSync(path.join(ROOT, 'app', 'css', 'client_portal.css'))) {
  staticTargets.push(['isabi/app/css/client_portal.css', path.join(ROOT, 'app', 'css', 'client_portal.css')]);
}
if (APP_SRC) {
  staticTargets.push(['isabi-app/js/client_portal.js', path.join(APP_SRC, 'js', 'client_portal.js')]);
  staticTargets.push(['isabi-app/css/client_portal.css', path.join(APP_SRC, 'css', 'client_portal.css')]);
}
for (const [label, fp] of staticTargets) {
  const bytes = fs.readFileSync(fp);
  const txt = bytes.toString('utf8');
  const hits = txt.match(bannedRe);
  check(!hits, `zero-hardcoding check: ${label}`, hits ? `matched: ${hits[0]}` : '');
  check(!bytes.includes(13), `0 CRLF check: ${label}`);
}

// 2. In-memory D1 & R2 stand-ins executing real migrations/0001_schema.sql
class Stmt {
  constructor(db, sql, params = []) { this.db = db; this.sql = sql; this.params = params; }
  bind(...p) { return new Stmt(this.db, this.sql, p); }
  args() {
    const used = new Set((this.sql.match(/\?\d+/g) || []));
    if (!used.size) return this.params;
    const o = {};
    for (const k of used) {
      const v = this.params[Number(k.slice(1)) - 1];
      o[k] = v === undefined ? null : (typeof v === 'boolean' ? (v ? 1 : 0) : v);
    }
    return [o];
  }
  async first() { return this.db.prepare(this.sql).get(...this.args()) || null; }
  async all() { return { results: this.db.prepare(this.sql).all(...this.args()) }; }
  async run() {
    const r = this.db.prepare(this.sql).run(...this.args());
    return { success: true, meta: { changes: r.changes } };
  }
  runSync() {
    if (/^\s*(SELECT|WITH)\b/i.test(this.sql)) return { results: this.db.prepare(this.sql).all(...this.args()) };
    const r = this.db.prepare(this.sql).run(...this.args());
    return { success: true, results: [], meta: { changes: r.changes } };
  }
}
class MemoryD1 {
  constructor() { this.db = new DatabaseSync(':memory:'); }
  prepare(sql) { return new Stmt(this.db, sql); }
  async batch(stmts) {
    this.db.exec('BEGIN');
    try { const out = stmts.map(s => s.runSync()); this.db.exec('COMMIT'); return out; }
    catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  exec(sql) { this.db.exec(sql); }
}
class MemoryR2 {
  constructor() { this.map = new Map(); }
  async put(key, value) {
    const body = typeof value === 'string' ? value : Buffer.from(value).toString('utf8');
    const etag = '"' + createHash('sha256').update(body, 'utf8').digest('hex').slice(0, 16) + '"';
    this.map.set(key, { body, etag });
  }
  async get(key) {
    const item = this.map.get(key);
    if (!item) return null;
    return {
      key,
      etag: item.etag,
      httpEtag: item.etag,
      async arrayBuffer() { return new TextEncoder().encode(item.body).buffer; },
      async text() { return item.body; },
      async json() { return JSON.parse(item.body); },
    };
  }
  async head(key) {
    const item = this.map.get(key);
    if (!item) return null;
    this.headCalls = (this.headCalls || 0) + 1;
    return { key, etag: item.etag, httpEtag: item.etag };
  }
  async delete(key) {
    this.map.delete(key);
  }
}

const d1 = new MemoryD1();
const schemaSql = fs.readFileSync(path.join(ROOT, 'migrations', '0001_schema.sql'), 'utf8');
d1.exec(schemaSql);
const r2 = new MemoryR2();
const jwtSecret = randomBytes(32).toString('hex');
const env = {
  DB: d1,
  BUCKET: r2,
  ISABI_JWT_SECRET: jwtSecret,
  ASSETS: {
    async fetch(req) {
      const p = new URL(req.url).pathname;
      if (p === '/404.html') return new Response('Not Found', { status: 200, headers: { 'Content-Type': 'text/html' } });
      return new Response('Not Found', { status: 404 });
    },
  },
};

// Seed owner seat (u1) and BHFIRMS staff seat (u3)
d1.db.prepare("INSERT INTO users (id, full_name, email, role, companies) VALUES ('u1', 'Owner Seat', 'owner@example.test', 'Full Access (Owner)', 'All')").run();
d1.db.prepare("INSERT INTO users (id, full_name, email, role, companies) VALUES ('u3', 'Mgr Seat', 'mgr@example.test', 'Management (Ops)', 'WTC')").run();
d1.db.prepare("INSERT INTO auth_sessions (id, user_id, email, role, companies) VALUES ('sess-u1', 'u1', 'owner@example.test', 'Full Access (Owner)', 'All')").run();
d1.db.prepare("INSERT INTO auth_sessions (id, user_id, email, role, companies, method, logged_in_at) VALUES ('sess-imp', 'u1', 'owner@example.test', 'Full Access (Owner)', 'All', 'Owner Impersonation', ?)").run(new Date().toISOString().slice(0, 19).replace('T', ' '));
d1.db.prepare("INSERT INTO auth_sessions (id, user_id, email, role, companies) VALUES ('sess-u3', 'u3', 'mgr@example.test', 'Management (Ops)', 'WTC')").run();

const OWNER_JWT = await signEdgeSession({ sid: 'sess-u1', sub: 'u1', email: 'owner@example.test', role: 'Full Access (Owner)', companies: 'All' }, env);
const IMP_JWT = await signEdgeSession({ sid: 'sess-imp', sub: 'u1', email: 'owner@example.test', role: 'Full Access (Owner)', companies: 'All' }, env);
const STAFF_JWT = await signEdgeSession({ sid: 'sess-u3', sub: 'u3', email: 'mgr@example.test', role: 'Management (Ops)', companies: 'WTC' }, env);

function buildSyntheticSeed(slug, entA, entB, currA, currB) {
  return {
    schemaVersion: 1,
    accountType: 'client',
    tenantSlug: slug,
    isolatedFromOwnerApp: true,
    clientName: `${slug.toUpperCase()} Hospitality Group`,
    vertical: 'Fast Food',
    currencyMeta: {
      USD: { code: 'USD', symbol: '$', decimals: 2, toUsd: 1.0, fromUsd: 1.0 },
      [currA]: { code: currA, symbol: currA, decimals: 2, toUsd: 2.0, fromUsd: 0.5 },
      [currB]: { code: currB, symbol: currB, decimals: 3, toUsd: 0.5, fromUsd: 2.0 },
    },
    entities: [
      { key: `${slug}_group`, name: `${slug} Group`, country: 'ALL', defaultCurrency: 'USD', allowedCurrencies: ['USD', currA, currB] },
      { key: entA, name: `${entA} Co.`, country: 'AA', defaultCurrency: currA, allowedCurrencies: [currA, 'USD'] },
      { key: entB, name: `${entB} Co.`, country: 'BB', defaultCurrency: currB, allowedCurrencies: [currB, 'USD'] },
    ],
    stores: [
      { site_id: `${slug}_s1`, entity_key: entA, name_en: 'North Plaza', format: 'InLine', status: 'Active' },
      { site_id: `${slug}_s2`, entity_key: entB, name_en: 'South Harbor', format: 'Delco', status: 'Active' },
    ],
    entityMonthlySummary: [
      { entity_key: entA, currency: currA, period: '2026-09', year: 2026, month: 9, is_ytd_rollup: false, sales: 1000, store_ebitda: 200, company_net_profit: 120 },
      { entity_key: entB, currency: currB, period: '2026-09', year: 2026, month: 9, is_ytd_rollup: false, sales: 2000, store_ebitda: 300, company_net_profit: 140 },
    ],
    monthlyStorePnl: [
      { entity_key: entA, currency: currA, period: '2026-09', year: 2026, site_id: `${slug}_s1`, store_name: 'North Plaza', sales: 1000, store_ebitda: 200, store_net_contrib: 160 },
      { entity_key: entB, currency: currB, period: '2026-09', year: 2026, site_id: `${slug}_s2`, store_name: 'South Harbor', sales: 2000, store_ebitda: 300, store_net_contrib: 220 },
    ],
    hqSummaries: [{ entity_key: entB, currency: currB, period: '2026-09', dept_breakdown: { Ops: 80 } }],
    storeBreakeven: [
      { entity_key: entA, currency: currA, period: '2026-09', site_id: `${slug}_s1`, store_name: 'North Plaza', monthly_sales: 1000, ads: 33.3, daily_bep_cash: 25, daily_bep_store: 28, daily_bep_company: 30 },
      { entity_key: entB, currency: currB, period: '2026-09', site_id: `${slug}_s2`, store_name: 'South Harbor', monthly_sales: 2000, ads: 66.6, daily_bep_cash: 50, daily_bep_store: 55, daily_bep_company: 60 },
    ],
    channelMixMonthly: [
      { entity_key: entA, currency: currA, period: '2026-09', year: 2026, site_id: `${slug}_s1`, channel: 'Dine-In', channel_group: 'Direct', sales: 600 },
      { entity_key: entB, currency: currB, period: '2026-09', year: 2026, site_id: `${slug}_s2`, channel: 'Aggregator A', channel_group: 'Aggregators', sales: 1400 },
    ],
    channelPnlSummaries: [
      { entity_key: entA, currency: currA, period: '2026-09', channel: 'Direct', sales: 600, store_ebitda: 150, company_net_profit: 100 },
    ],
    aggregatorContracts: [
      { entity_key: entA, country: 'AA', currency: currA, platform_key: 'aggregator_a', platform: 'Aggregator A', contract_cap_pct: 20.0, baseline_rate_pct: 25.0, vat_on_fee_pct: 0.0 },
      { entity_key: entB, country: 'BB', currency: currB, platform_key: 'aggregator_b', platform: 'Aggregator B', contract_cap_pct: 22.0, baseline_rate_pct: 26.0, vat_on_fee_pct: 15.0 },
    ],
    payrollRosters: [
      { entity_key: entA, currency: currA, period: '2026-09', total_headcount: 14, operations_bank: 200, operations_cash: 50, grand_total: 250, branches: [] },
    ],
    manpowerStandards: [],
    statutoryAudits: [{ entity_key: entA, currency: currA, fiscal_year: 2025, legal_name: `${entA} LLC`, auditor: 'Audit Co', income_statement: { revenue: 12000, net_profit: 1100 }, balance_sheet: { total_assets: 9000 } }],
    roadmapInitiatives: [],
    diagnosticHeadline: { as_of: '2026-09-30' },
  };
}

for (const [slug, entA, entB, cA, cB] of [
  ['tenant_alpha', 'alpha_north', 'alpha_south', 'ALP', 'BET'],
  ['tenant_beta', 'beta_east', 'beta_west', 'GAM', 'DEL'],
  ['alpha-co', 'alphaco_east', 'alphaco_west', 'ACM', 'ACN'],
]) {
  const seed = buildSyntheticSeed(slug, entA, entB, cA, cB);
  const r2Key = `clients/${slug}/seed.json`;
  await r2.put(r2Key, JSON.stringify(seed));
  d1.db.prepare(
    `INSERT INTO client_tenants (tenant_slug, client_name, vertical, schema_version, r2_key, sha256, updated_at, meta_json)
     VALUES (?, ?, 'Fast Food', 1, ?, ?, ?, ?)`
  ).run(slug, seed.clientName, r2Key, 'sha256_test', new Date().toISOString(), JSON.stringify({ entities: seed.entities }));
}

const pinHash = await hashSeatPin('4321');
d1.db.prepare(
  `INSERT INTO client_users (id, tenant_slug, full_name, email, pin_code, role, allowed_entities, status)
   VALUES ('cu_a_adm', 'tenant_alpha', 'Alpha Admin', 'admin@alpha.test', ?, 'Admin', '*', 'Active')`
).run(pinHash);
d1.db.prepare(
  `INSERT INTO client_users (id, tenant_slug, full_name, email, pin_code, role, allowed_entities, status)
   VALUES ('cu_a_exec', 'tenant_alpha', 'Alpha North Exec', 'exec@alpha.test', ?, 'Executive', 'alpha_north', 'Active')`
).run(pinHash);
d1.db.prepare(
  `INSERT INTO client_users (id, tenant_slug, full_name, email, pin_code, role, allowed_entities, status)
   VALUES ('cu_a_vw', 'tenant_alpha', 'Alpha North Viewer', 'viewer@alpha.test', ?, 'Viewer', 'alpha_north', 'Active')`
).run(pinHash);
d1.db.prepare(
  `INSERT INTO client_users (id, tenant_slug, full_name, email, pin_code, role, allowed_entities, status)
   VALUES ('cu_a_blank', 'tenant_alpha', 'Alpha Blank Scope', 'blank@alpha.test', ?, 'Admin', '', 'Active')`
).run(pinHash);
d1.db.prepare(
  `INSERT INTO client_users (id, tenant_slug, full_name, email, pin_code, role, allowed_entities, status)
   VALUES ('cu_a_punct', 'tenant_alpha', 'Alpha Punct Scope', 'punct@alpha.test', ?, 'Executive', ' , ', 'Active')`
).run(pinHash);
d1.db.prepare(
  `INSERT INTO client_users (id, tenant_slug, full_name, email, pin_code, role, allowed_entities, status)
   VALUES ('cu_b_adm', 'tenant_beta', 'Beta Admin', 'admin@beta.test', ?, 'Admin', '*', 'Active')`
).run(pinHash);
d1.db.prepare(
  `INSERT INTO client_users (id, tenant_slug, full_name, email, pin_code, role, allowed_entities, status)
   VALUES ('cu_ac_exec', 'alpha-co', 'AlphaCo Exec', 'dns@alphaco.test', ?, 'Executive', 'alphaco_east', 'Active')`
).run(pinHash);

async function callMw(urlPath, method = 'GET', headers = {}) {
  const req = new Request(`https://isabisystems.com${urlPath}`, { method, headers });
  return onMiddlewareRequest({
    request: req,
    env,
    next: async () => new Response('NOT_FOUND', { status: 404 }),
  });
}

async function callApi(routePath, { method = 'GET', body, headers = {} } = {}) {
  const clean = routePath.replace(/^\/+/, '');
  const pathOnly = clean.split('?')[0];
  const h = Object.assign({ 'CF-Connecting-IP': '10.20.30.40' }, headers);
  if (body !== undefined && !h['Content-Type']) h['Content-Type'] = 'application/json';
  const req = new Request(`https://isabisystems.com/app/api/${clean}`, {
    method,
    headers: h,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const res = await onApiRequest({ request: req, env, params: { route: pathOnly.split('/') } });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) {}
  return { status: res.status, headers: res.headers, text, json };
}

function extractCookie(setCookieHdr, namePrefix) {
  const m = String(setCookieHdr || '').match(new RegExp(`(${namePrefix}[^=]*)=([^;]+)`));
  return m ? { name: m[1], value: m[2] } : { name: '', value: '' };
}

// 3. Middleware routing & security tests
const rRedir = await callMw('/app/client');
check(rRedir.status === 301 && rRedir.headers.get('Location') === 'https://isabisystems.com/app/client/', '/app/client redirects 301 to /app/client/');

const rPicker = await callMw('/app/client/');
const pickerHtml = await rPicker.text();
check(rPicker.status === 200 && pickerHtml.includes('client_portal.js') && rPicker.headers.get('X-Robots-Tag') === 'noindex, nofollow', '/app/client/ serves isolated portal shell with noindex');

const rAlphaShell = await callMw('/app/client/tenant_alpha');
const alphaHtml = await rAlphaShell.text();
check(rAlphaShell.status === 200 && alphaHtml.includes("window.__ISABI_CLIENT_TENANT = 'tenant_alpha'"), '/app/client/:tenantSlug injects parameterized slug');

const rBadSlug = await callMw('/app/client/Bad..Slug');
check(rBadSlug.status === 404, 'invalid tenant slug returns 404');

const deploySrc = fs.readFileSync(path.join(ROOT, 'build', 'deploy_cloudflare.py'), 'utf8');
check(
  deploySrc.includes('def sync_r2_client_tenant_seeds') && !/sync_r2_client_tenant_seeds[\s\S]*--command=/.test(deploySrc.slice(deploySrc.indexOf('def sync_r2_client_tenant_seeds'), deploySrc.indexOf('def ensure_r2_record_year_files'))),
  'deploy_cloudflare.py uses --file= temp SQL file (no --command= quoting hazard)'
);

// 4. API Auth, Isolation, Scoping & Presets tests
const unauthAlpha = await callApi('client/tenant_alpha/snapshot');
const unauthMissing = await callApi('client/tenant_unknown/snapshot');
check(unauthAlpha.status === 401 && unauthMissing.status === 401 && unauthAlpha.json?.error === unauthMissing.json?.error, 'unauthenticated snapshot returns identical 401 with zero tenant enumeration');

const staffRes = await callApi('client/tenant_alpha/snapshot', { headers: { Authorization: `Bearer ${STAFF_JWT}` } });
check(staffRes.status === 403, 'non-Owner BHFIRMS staff (u3) rejected 403 on client API');

const impHdrRes = await callApi('client/tenant_alpha/snapshot', { headers: { Authorization: `Bearer ${OWNER_JWT}`, 'X-ISABI-Impersonate-Role': 'Viewer' } });
const impSessRes = await callApi('client/tenant_alpha/snapshot', { headers: { Authorization: `Bearer ${IMP_JWT}` } });
check(impHdrRes.status === 403 && impSessRes.status === 403, 'Owner Impersonation header & session rejected 403 on client API');

const ownerRes = await callApi('client/tenant_alpha/snapshot', { headers: { Authorization: `Bearer ${OWNER_JWT}` } });
check(ownerRes.status === 200 && ownerRes.json?.access?.mode === 'platform_owner' && Boolean(ownerRes.json?.etag), 'Platform Owner (u1) succeeds with platform_owner mode and ETag');

const owner304 = await callApi('client/tenant_alpha/snapshot', {
  headers: { Authorization: `Bearer ${OWNER_JWT}`, 'If-None-Match': ownerRes.json.etag },
});
check(owner304.status === 304, 'If-None-Match returns 304 Not Modified');

// Client login (Alpha Admin) - verify tenant-scoped cookie name
const loginAlpha = await callApi('client/tenant_alpha/auth/login', {
  method: 'POST',
  body: { email: 'admin@alpha.test', pin: '4321', device: 'test-harness' },
});
const alphaCk = extractCookie(loginAlpha.headers.get('Set-Cookie'), 'isabi_client_sess_');
const alphaCookie = alphaCk.value;
check(
  loginAlpha.status === 200 && alphaCk.name === 'isabi_client_sess_tenant_alpha' && Boolean(alphaCookie) && loginAlpha.json?.access?.role === 'Admin',
  'Alpha Admin login returns 200 and HttpOnly tenant-scoped cookie isabi_client_sess_tenant_alpha'
);

// Verify Owner /app/api/ping REJECTS client_sess cookie!
const clientOnOwnerApi = await callApi('ping', {
  headers: { Cookie: `isabi_sess=${alphaCookie}; isabi_client_sess=${alphaCookie}; ${alphaCk.name}=${alphaCookie}` },
});
check(clientOnOwnerApi.status === 401, 'Client session cookie rejected 401 on Owner API (/app/api/ping)');

// Cross-tenant rejection when generic cookie presented to Beta without Owner session
const crossTenant = await callApi('client/tenant_beta/snapshot', {
  headers: { Cookie: `isabi_client_sess=${alphaCookie}` },
});
check(crossTenant.status === 403, 'Alpha client session rejected 403 on tenant_beta snapshot');

// Platform Owner visiting tenant_beta with interfering Alpha cookie still succeeds
const ownerWithAlphaCookie = await callApi('client/tenant_beta/snapshot', {
  headers: { Authorization: `Bearer ${OWNER_JWT}`, Cookie: `isabi_client_sess_tenant_alpha=${alphaCookie}` },
});
check(ownerWithAlphaCookie.status === 200 && ownerWithAlphaCookie.json?.access?.mode === 'platform_owner', 'Platform Owner not locked out of tenant_beta by tenant_alpha cookie');

// Same-origin CSRF check for cookie mutations
const evilOriginPost = await callApi('client/tenant_alpha/presets', {
  method: 'POST',
  body: { name: 'Evil', scopeEntity: 'alpha_north', payload: {} },
  headers: { Cookie: `${alphaCk.name}=${alphaCookie}`, Origin: 'https://evil.example' },
});
check(evilOriginPost.status === 403, 'cross-origin cookie mutation rejected 403');

// Presets CRUD & composite (tenant_slug, id) collision safety
const createPreset = await callApi('client/tenant_alpha/presets', {
  method: 'POST',
  body: { id: 'shared_preset_id', name: 'COGS -3pp South', scopeEntity: 'alpha_south', payload: { cogsDeltaPp: -3 } },
  headers: { Cookie: `${alphaCk.name}=${alphaCookie}`, Origin: 'https://isabisystems.com' },
});
const loginBeta = await callApi('client/tenant_beta/auth/login', {
  method: 'POST',
  body: { email: 'admin@beta.test', pin: '4321' },
});
const betaCk = extractCookie(loginBeta.headers.get('Set-Cookie'), 'isabi_client_sess_');
const createBetaSameId = await callApi('client/tenant_beta/presets', {
  method: 'POST',
  body: { id: 'shared_preset_id', name: 'Beta Scenario', scopeEntity: 'beta_east', payload: { hqCutPct: 10 } },
  headers: { Cookie: `${betaCk.name}=${betaCk.value}`, Origin: 'https://isabisystems.com' },
});
check(
  createPreset.status === 200 && createBetaSameId.status === 200 && createPreset.json?.presets?.length === 1 && createBetaSameId.json?.presets?.length === 1,
  'Two tenants can hold the same preset id cleanly under composite PK (tenant_slug, id)'
);

// Entity-scoped Executive (alpha_north): cannot see/write/delete alpha_south presets
const loginExec = await callApi('client/tenant_alpha/auth/login', {
  method: 'POST',
  body: { email: 'exec@alpha.test', pin: '4321' },
});
const execCk = extractCookie(loginExec.headers.get('Set-Cookie'), 'isabi_client_sess_');
const execListPresets = await callApi('client/tenant_alpha/presets', {
  headers: { Cookie: `${execCk.name}=${execCk.value}` },
});
const execCreateSouth = await callApi('client/tenant_alpha/presets', {
  method: 'POST',
  body: { name: 'Out of Scope', scopeEntity: 'alpha_south', payload: {} },
  headers: { Cookie: `${execCk.name}=${execCk.value}`, Origin: 'https://isabisystems.com' },
});
const execDeleteSouth = await callApi('client/tenant_alpha/presets?id=shared_preset_id', {
  method: 'DELETE',
  headers: { Cookie: `${execCk.name}=${execCk.value}`, Origin: 'https://isabisystems.com' },
});
const execCreateNorth = await callApi('client/tenant_alpha/presets', {
  method: 'POST',
  body: { name: 'North Plan', scopeEntity: 'alpha_north', payload: { cogsDeltaPp: -2 } },
  headers: { Cookie: `${execCk.name}=${execCk.value}`, Origin: 'https://isabisystems.com' },
});
check(
  execListPresets.status === 200 && execListPresets.json?.presets?.length === 0
    && execCreateSouth.status === 403 && execDeleteSouth.status === 403 && execCreateNorth.status === 200,
  'Entity-scoped Executive preset isolation enforced (0 leaked presets, 403 out-of-scope write/delete, 200 in-scope write)'
);

const listPresets = await callApi('client/tenant_alpha/presets', {
  headers: { Cookie: `${alphaCk.name}=${alphaCookie}` },
});
check(listPresets.status === 200 && listPresets.json?.presets?.length === 2, 'Admin sees all tenant presets via GET /presets');

const delPreset = await callApi('client/tenant_alpha/presets?id=shared_preset_id', {
  method: 'DELETE',
  headers: { Cookie: `${alphaCk.name}=${alphaCookie}`, Origin: 'https://isabisystems.com' },
});
check(delPreset.status === 200, 'Admin can DELETE own preset');

// Entity-scoped Viewer filtering (no unscoped roadmap/manpower leakage) & read-only preset restriction
const loginViewer = await callApi('client/tenant_alpha/auth/login', {
  method: 'POST',
  body: { email: 'viewer@alpha.test', pin: '4321' },
});
const viewerCk = extractCookie(loginViewer.headers.get('Set-Cookie'), 'isabi_client_sess_');
const viewerSnap = await callApi('client/tenant_alpha/snapshot', {
  headers: { Cookie: `${viewerCk.name}=${viewerCk.value}` },
});
const vStores = (viewerSnap.json?.snapshot?.stores || []).map(s => s.entity_key);
const vEntities = (viewerSnap.json?.snapshot?.entities || []).map(e => e.key);
check(
  viewerSnap.status === 200 && vEntities.length === 1 && vEntities[0] === 'alpha_north'
    && vStores.every(k => k === 'alpha_north')
    && (viewerSnap.json?.snapshot?.roadmapInitiatives || []).length === 0
    && (viewerSnap.json?.snapshot?.manpowerStandards || []).length === 0,
  'Entity-scoped Viewer receives strictly filtered entities/stores and 0 unscoped group docs'
);

const viewerWritePreset = await callApi('client/tenant_alpha/presets', {
  method: 'POST',
  body: { name: 'Blocked', scopeEntity: 'alpha_north', payload: {} },
  headers: { Cookie: `${viewerCk.name}=${viewerCk.value}`, Origin: 'https://isabisystems.com' },
});
check(viewerWritePreset.status === 403, 'Viewer cannot mutate presets (403)');

// Phase 3: Store pin overrides (/pins) + ETag invalidation + RBAC + coordinate validation + cross-tenant isolation
const snapBeforePin = await callApi('client/tenant_alpha/snapshot', {
  headers: { Cookie: `${alphaCk.name}=${alphaCookie}` },
});
const etagBeforePin = snapBeforePin.json?.etag || '';

const pinEvilOrigin = await callApi('client/tenant_alpha/pins', {
  method: 'POST',
  body: { siteId: 'tenant_alpha_s1', lat: 29.34, lng: 48.09, note: 'Evil' },
  headers: { Cookie: `${alphaCk.name}=${alphaCookie}`, Origin: 'https://evil.example' },
});
check(pinEvilOrigin.status === 403, 'cross-origin cookie POST /pins rejected 403');

const pinBadCoords = await Promise.all([
  callApi('client/tenant_alpha/pins', {
    method: 'POST',
    body: { siteId: 'tenant_alpha_s1', lat: 95, lng: 48.09 },
    headers: { Cookie: `${alphaCk.name}=${alphaCookie}`, Origin: 'https://isabisystems.com' },
  }),
  callApi('client/tenant_alpha/pins', {
    method: 'POST',
    body: { siteId: 'tenant_alpha_s1', lat: 0, lng: 0 },
    headers: { Cookie: `${alphaCk.name}=${alphaCookie}`, Origin: 'https://isabisystems.com' },
  }),
  callApi('client/tenant_alpha/pins', {
    method: 'POST',
    body: { siteId: 'tenant_alpha_s1', lat: true, lng: 48.09 },
    headers: { Cookie: `${alphaCk.name}=${alphaCookie}`, Origin: 'https://isabisystems.com' },
  }),
]);
check(pinBadCoords.every(r => r.status === 400), 'POST /pins rejects out-of-range, (0,0), and boolean coords with 400');

const pinUnknownSite = await callApi('client/tenant_alpha/pins', {
  method: 'POST',
  body: { siteId: 'missing_site_99', lat: 29.34, lng: 48.09 },
  headers: { Cookie: `${alphaCk.name}=${alphaCookie}`, Origin: 'https://isabisystems.com' },
});
check(pinUnknownSite.status === 404, 'POST /pins rejects unknown siteId with 404');

const pinViewerPost = await callApi('client/tenant_alpha/pins', {
  method: 'POST',
  body: { siteId: 'tenant_alpha_s1', lat: 29.34, lng: 48.09 },
  headers: { Cookie: `${viewerCk.name}=${viewerCk.value}`, Origin: 'https://isabisystems.com' },
});
check(pinViewerPost.status === 403, 'Viewer cannot POST /pins (403)');

const pinCreateNorth = await callApi('client/tenant_alpha/pins', {
  method: 'POST',
  body: { siteId: 'tenant_alpha_s1', lat: 29.341234, lng: 48.091234, note: 'Main gate' },
  headers: { Cookie: `${alphaCk.name}=${alphaCookie}`, Origin: 'https://isabisystems.com' },
});
const pinCreateSouth = await callApi('client/tenant_alpha/pins', {
  method: 'POST',
  body: { siteId: 'tenant_alpha_s2', lat: 24.681111, lng: 46.729999, note: 'Drive-thru lane' },
  headers: { Cookie: `${alphaCk.name}=${alphaCookie}`, Origin: 'https://isabisystems.com' },
});
check(
  pinCreateNorth.status === 200
    && pinCreateSouth.status === 200
    && pinCreateSouth.json?.pin?.lat === 24.681111
    && pinCreateSouth.json?.pin?.note === 'Drive-thru lane',
  'Admin can POST /pins for tenant stores and persists rounded coords + note'
);

const snapAfterPin = await callApi('client/tenant_alpha/snapshot', {
  headers: { Cookie: `${alphaCk.name}=${alphaCookie}`, 'If-None-Match': etagBeforePin },
});
const snapAfterPin304 = await callApi('client/tenant_alpha/snapshot', {
  headers: { Cookie: `${alphaCk.name}=${alphaCookie}`, 'If-None-Match': snapAfterPin.json?.etag || '' },
});
check(
  snapAfterPin.status === 200
    && Boolean(snapAfterPin.json?.pinOverrides?.tenant_alpha_s1)
    && snapAfterPin.json?.etag !== etagBeforePin
    && snapAfterPin304.status === 304,
  'Snapshot ETag invalidates after /pins write and re-validates 304 with new ETag'
);

const execPinsGet = await callApi('client/tenant_alpha/pins', {
  headers: { Cookie: `${execCk.name}=${execCk.value}` },
});
const execPinSouthPost = await callApi('client/tenant_alpha/pins', {
  method: 'POST',
  body: { siteId: 'tenant_alpha_s2', lat: 24.69, lng: 46.73 },
  headers: { Cookie: `${execCk.name}=${execCk.value}`, Origin: 'https://isabisystems.com' },
});
const execPinSouthDel = await callApi('client/tenant_alpha/pins?siteId=tenant_alpha_s2', {
  method: 'DELETE',
  headers: { Cookie: `${execCk.name}=${execCk.value}`, Origin: 'https://isabisystems.com' },
});
const betaPinsGet = await callApi('client/tenant_beta/pins', {
  headers: { Cookie: `${betaCk.name}=${betaCk.value}` },
});
check(
  execPinsGet.status === 200
    && Boolean(execPinsGet.json?.pinOverrides?.tenant_alpha_s1)
    && !execPinsGet.json?.pinOverrides?.tenant_alpha_s2
    && execPinSouthPost.status === 403
    && execPinSouthDel.status === 403
    && betaPinsGet.status === 200
    && Object.keys(betaPinsGet.json?.pinOverrides || {}).length === 0,
  'Scoped Executive pin filtering, 403 out-of-scope pin write/delete, and cross-tenant pin isolation enforced'
);

const pinDeleteNorth = await callApi('client/tenant_alpha/pins?siteId=tenant_alpha_s1', {
  method: 'DELETE',
  headers: { Cookie: `${alphaCk.name}=${alphaCookie}`, Origin: 'https://isabisystems.com' },
});
const pinDeleteEvil = await callApi('client/tenant_alpha/pins?siteId=tenant_alpha_s2', {
  method: 'DELETE',
  headers: { Cookie: `${alphaCk.name}=${alphaCookie}`, Origin: 'https://evil.example' },
});
check(
  pinDeleteNorth.status === 200
    && !pinDeleteNorth.json?.pinOverrides?.tenant_alpha_s1
    && pinDeleteEvil.status === 403,
  'Admin can DELETE own pin override and cross-origin DELETE /pins is rejected 403'
);

// 4c. Drop-In Workbook Uploader (/workbook GET, POST dryRun & apply, partial Exec scoping, XXE/tie-out/formula guards, DELETE restore)
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function buildZipBase64(entries) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const rawBuf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    const compBuf = deflateRawSync(rawBuf);
    const crc = crc32(rawBuf);

    const lfh = Buffer.alloc(30 + nameBuf.length);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0, 6);
    lfh.writeUInt16LE(8, 8);
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(compBuf.length, 18);
    lfh.writeUInt32LE(rawBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);
    nameBuf.copy(lfh, 30);
    localParts.push(lfh, compBuf);

    const cdh = Buffer.alloc(46 + nameBuf.length);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0, 8);
    cdh.writeUInt16LE(8, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(compBuf.length, 20);
    cdh.writeUInt32LE(rawBuf.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(0, 38);
    cdh.writeUInt32LE(offset, 42);
    nameBuf.copy(cdh, 46);
    cdParts.push(cdh);

    offset += lfh.length + compBuf.length;
  }
  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, cdBuf, eocd]).toString('base64');
}
function xmlEsc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function colLetters(idx) {
  let n = idx + 1;
  let out = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    out = String.fromCharCode(65 + r) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}
function sheetRowsToXml(rows) {
  const rowXml = rows.map((row, rIdx) => {
    const cells = row.map((val, cIdx) => {
      if (val === null || val === undefined || val === '') return '';
      const ref = `${colLetters(cIdx)}${rIdx + 1}`;
      if (val && typeof val === 'object' && val.err) {
        return `<c r="${ref}" t="e"><v>${xmlEsc(val.err)}</v></c>`;
      }
      if (typeof val === 'number' && Number.isFinite(val)) {
        return `<c r="${ref}"><v>${val}</v></c>`;
      }
      return `<c r="${ref}" t="inlineStr"><is><t>${xmlEsc(val)}</t></is></c>`;
    }).filter(Boolean).join('');
    return `<row r="${rIdx + 1}">${cells}</row>`;
  }).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowXml}</sheetData></worksheet>`;
}
function buildTestXlsxBase64(sheetsMap, { rawXmlOverride } = {}) {
  const names = Object.keys(sheetsMap);
  const overrides = names.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('');
  const rels = names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('');
  const sheetsTag = names.map((nm, i) => `<sheet name="${xmlEsc(nm)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('');
  const wbXml = (rawXmlOverride && rawXmlOverride['xl/workbook.xml']) ||
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheetsTag}</sheets></workbook>`;
  const entries = [
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${overrides}</Types>`],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', wbXml],
    ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`],
  ];
  names.forEach((nm, i) => {
    const p = `xl/worksheets/sheet${i + 1}.xml`;
    entries.push([p, (rawXmlOverride && rawXmlOverride[p]) || sheetRowsToXml(sheetsMap[nm])]);
  });
  return buildZipBase64(entries);
}

const pnlHeaders = [
  'Country', 'Entity Key', 'Currency', 'Period', 'Year', 'Month', 'Site ID', 'Store Name',
  'Budget Sales', 'Sales', 'Food Cost', 'Packaging', 'Waste', 'Royalty', 'Gross Profit',
  'Direct Labor', 'Outsourced Labor', 'Total Staff Cost', 'Aggregator Fees', 'Delivery & Call Center',
  'Rent', 'Utilities', 'Generator Cost', 'Marketing', 'Maintenance', 'Commissary & Warehouse',
  'Other Opex', 'Other Income', 'Store EBITDA', 'Depreciation', 'Store Net Contribution',
];
function makePnlRow({ country, entityKey, currency, period, year, month, siteId, storeName, sales, food, pack, waste, roy, directLab, outLab, aggFee, deliv, rent, util, gen, mkt, maint, comm, otherOpex, otherInc, dep, gpDelta = 0 }) {
  const gp = sales - food - pack - roy + gpDelta;
  const staff = directLab + outLab;
  const opex = staff + aggFee + deliv + rent + util + gen + mkt + maint + comm + otherOpex + waste;
  const eb = gp - opex + otherInc;
  const net = eb - dep;
  return [
    country, entityKey, currency, period, year, month, siteId, storeName,
    sales, sales, food, pack, waste, roy, gp,
    directLab, outLab, staff, aggFee, deliv,
    rent, util, gen, mkt, maint, comm,
    otherOpex, otherInc, eb, dep, net,
  ];
}
const abHeaders = [
  'Country', 'Entity Key', 'Currency', 'Period', 'Department',
  'Staff Cost', 'Other Dept Cost', 'Total Dept Cost',
  'Finance & Bank Charges', 'Other Income / Expense', 'Company EBITDA', 'Company Net Profit',
];
const chHeaders = [
  'Country', 'Entity Key', 'Currency', 'Period', 'Store / Scope', 'Channel Group', 'Channel',
  'Sales', 'Share %', 'Delivery & Aggregators', 'Store EBITDA', 'Company Net Profit',
];

const rowNorthSep = makePnlRow({ country: 'AA', entityKey: 'alpha_north', currency: 'ALP', period: '2026-09', year: 2026, month: 9, siteId: 'tenant_alpha_s1', storeName: 'North Plaza', sales: 1000, food: 360, pack: 40, waste: 20, roy: 40, directLab: 120, outLab: 20, aggFee: 60, deliv: 20, rent: 60, util: 20, gen: 10, mkt: 10, maint: 10, comm: 10, otherOpex: 0, otherInc: 0, dep: 40 });
const rowNorthOct = makePnlRow({ country: 'AA', entityKey: 'alpha_north', currency: 'ALP', period: '2026-10', year: 2026, month: 10, siteId: 'tenant_alpha_s1', storeName: 'North Plaza', sales: 1250, food: 450, pack: 50, waste: 25, roy: 50, directLab: 140, outLab: 25, aggFee: 75, deliv: 25, rent: 60, util: 20, gen: 10, mkt: 10, maint: 10, comm: 10, otherOpex: 0, otherInc: 0, dep: 40 });
const rowSouthSep = makePnlRow({ country: 'BB', entityKey: 'alpha_south', currency: 'BET', period: '2026-09', year: 2026, month: 9, siteId: 'tenant_alpha_s2', storeName: 'South Harbor', sales: 2000, food: 720, pack: 80, waste: 40, roy: 80, directLab: 240, outLab: 40, aggFee: 180, deliv: 40, rent: 120, util: 40, gen: 20, mkt: 20, maint: 40, comm: 40, otherOpex: 0, otherInc: 0, dep: 80 });
const rowSouthOct = makePnlRow({ country: 'BB', entityKey: 'alpha_south', currency: 'BET', period: '2026-10', year: 2026, month: 10, siteId: 'tenant_alpha_s2', storeName: 'South Harbor', sales: 2100, food: 760, pack: 84, waste: 40, roy: 84, directLab: 250, outLab: 40, aggFee: 185, deliv: 40, rent: 120, util: 40, gen: 20, mkt: 20, maint: 40, comm: 40, otherOpex: 0, otherInc: 0, dep: 80 });

const fullOctWorkbookB64 = buildTestXlsxBase64({
  'Monthly Store P&L': [pnlHeaders, rowNorthSep, rowSouthSep, rowNorthOct, rowSouthOct],
  'Above Store & HQ': [
    abHeaders,
    ['AA', 'alpha_north', 'ALP', '2026-09', 'Head Office', 30, 10, 40, 5, 0, -40, -45],
    ['AA', 'alpha_north', 'ALP', '2026-10', 'Head Office', 30, 10, 40, 5, 0, -40, -45],
    ['BB', 'alpha_south', 'BET', '2026-09', 'Head Office', 60, 20, 80, 10, 0, -80, -90],
    ['BB', 'alpha_south', 'BET', '2026-10', 'Head Office', 60, 20, 80, 10, 0, -80, -90],
  ],
  'Channel & Aggregators': [
    chHeaders,
    ['AA', 'alpha_north', 'ALP', '2026-09', 'North Plaza', 'Direct', 'Dine-In', 600, 0.6, 0, 120, 80],
    ['AA', 'alpha_north', 'ALP', '2026-10', 'North Plaza', 'Direct', 'Dine-In', 750, 0.6, 0, 160, 110],
    ['AA', 'alpha_north', 'ALP', '2026-10', 'North Aggregate', 'Entity Channel Summary', 'Delivery', 500, 0.4, 185, 95, 55],
    ['BB', 'alpha_south', 'BET', '2026-09', 'South Harbor', 'Aggregators', 'Aggregator A', 1400, 0.7, 0, 180, 100],
  ],
});

const northOnlyOctWorkbookB64 = buildTestXlsxBase64({
  'Monthly Store P&L': [pnlHeaders, rowNorthSep, rowNorthOct],
});

const formulaErrRow = rowNorthSep.slice();
formulaErrRow[9] = { err: '#REF!' };
const refErrWorkbookB64 = buildTestXlsxBase64({
  'Monthly Store P&L': [pnlHeaders, formulaErrRow],
});

const brokenGpRow = makePnlRow({ country: 'AA', entityKey: 'alpha_north', currency: 'ALP', period: '2026-09', year: 2026, month: 9, siteId: 'tenant_alpha_s1', storeName: 'North Plaza', sales: 1000, food: 360, pack: 40, waste: 20, roy: 40, directLab: 120, outLab: 20, aggFee: 60, deliv: 20, rent: 60, util: 20, gen: 10, mkt: 10, maint: 10, comm: 10, otherOpex: 0, otherInc: 0, dep: 40, gpDelta: 50 });
const brokenGpWorkbookB64 = buildTestXlsxBase64({
  'Monthly Store P&L': [pnlHeaders, brokenGpRow],
});

const xxeWorkbookB64 = buildTestXlsxBase64(
  { 'Monthly Store P&L': [pnlHeaders, rowNorthSep] },
  { rawXmlOverride: { 'xl/workbook.xml': '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe "pwn">]><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets><sheet name="Monthly Store P&amp;L" sheetId="1" r:id="rId1"/></sheets></workbook>' } }
);

const wbGetInit = await callApi('client/tenant_alpha/workbook', {
  headers: { Cookie: `${alphaCk.name}=${alphaCookie}` },
});
check(wbGetInit.status === 200 && wbGetInit.json?.workbook?.active === false, 'GET /workbook initially reports active === false');

const wbDryRun = await callApi('client/tenant_alpha/workbook', {
  method: 'POST',
  body: { fileName: 'alpha_oct.xlsx', xlsxBase64: fullOctWorkbookB64, dryRun: true },
  headers: { Cookie: `${alphaCk.name}=${alphaCookie}`, Origin: 'https://isabisystems.com' },
});
const execDryRun = await callApi('client/tenant_alpha/workbook', {
  method: 'POST',
  body: { fileName: 'alpha_north_oct.xlsx', xlsxBase64: northOnlyOctWorkbookB64, dryRun: true },
  headers: { Cookie: `${execCk.name}=${execCk.value}`, Origin: 'https://isabisystems.com' },
});
const wbGetAfterDry = await callApi('client/tenant_alpha/workbook', {
  headers: { Cookie: `${alphaCk.name}=${alphaCookie}` },
});
const dryPrevSouth = (wbDryRun.json?.previewSnapshot?.monthlyStorePnl || []).filter(r => r.entity_key === 'alpha_south').length;
const execPrevSouth = (execDryRun.json?.previewSnapshot?.monthlyStorePnl || []).filter(r => r.entity_key === 'alpha_south').length;
const execPrevNorth = (execDryRun.json?.previewSnapshot?.monthlyStorePnl || []).filter(r => r.entity_key === 'alpha_north').length;
check(
  wbDryRun.status === 200
    && wbDryRun.json?.dryRun === true
    && wbDryRun.json?.summary?.asOf === '2026-10-31'
    && dryPrevSouth >= 1
    && execDryRun.status === 200
    && execPrevSouth === 0
    && execPrevNorth >= 1
    && wbGetAfterDry.json?.workbook?.active === false,
  'POST /workbook dryRun validates 2026-10-31, returns RBAC-scoped previewSnapshot, and does not mutate D1/R2'
);

const wbRefErr = await callApi('client/tenant_alpha/workbook', {
  method: 'POST',
  body: { fileName: 'ref_err.xlsx', xlsxBase64: refErrWorkbookB64 },
  headers: { Cookie: `${alphaCk.name}=${alphaCookie}`, Origin: 'https://isabisystems.com' },
});
const wbBrokenGp = await callApi('client/tenant_alpha/workbook', {
  method: 'POST',
  body: { fileName: 'bad_gp.xlsx', xlsxBase64: brokenGpWorkbookB64 },
  headers: { Cookie: `${alphaCk.name}=${alphaCookie}`, Origin: 'https://isabisystems.com' },
});
const wbXxe = await callApi('client/tenant_alpha/workbook', {
  method: 'POST',
  body: { fileName: 'xxe.xlsx', xlsxBase64: xxeWorkbookB64 },
  headers: { Cookie: `${alphaCk.name}=${alphaCookie}`, Origin: 'https://isabisystems.com' },
});
check(
  wbRefErr.status === 422 && wbRefErr.json?.code === 'formula_error'
    && wbBrokenGp.status === 422 && wbBrokenGp.json?.code === 'tie_out_mismatch'
    && wbXxe.status === 400 && wbXxe.json?.code === 'unsafe_xml',
  'Workbook parser rejects #REF! (422), broken GP tie-out (422), and XXE DOCTYPE/ENTITY (400)'
);

const wbVwPost = await callApi('client/tenant_alpha/workbook', {
  method: 'POST',
  body: { fileName: 'vw.xlsx', xlsxBase64: fullOctWorkbookB64, dryRun: true },
  headers: { Cookie: `${viewerCk.name}=${viewerCk.value}`, Origin: 'https://isabisystems.com' },
});
const wbExecCrossPost = await callApi('client/tenant_alpha/workbook', {
  method: 'POST',
  body: { fileName: 'cross.xlsx', xlsxBase64: fullOctWorkbookB64 },
  headers: { Cookie: `${execCk.name}=${execCk.value}`, Origin: 'https://isabisystems.com' },
});
const wbEvilOriginPost = await callApi('client/tenant_alpha/workbook', {
  method: 'POST',
  body: { fileName: 'evil.xlsx', xlsxBase64: fullOctWorkbookB64, dryRun: true },
  headers: { Cookie: `${alphaCk.name}=${alphaCookie}`, Origin: 'https://evil.example' },
});
const wbEvilOriginDel = await callApi('client/tenant_alpha/workbook', {
  method: 'DELETE',
  headers: { Cookie: `${alphaCk.name}=${alphaCookie}`, Origin: 'https://evil.example' },
});
check(
  wbVwPost.status === 403 && wbExecCrossPost.status === 403 && wbEvilOriginPost.status === 403 && wbEvilOriginDel.status === 403,
  'Workbook Viewer write, out-of-scope Exec write, and cross-origin POST/DELETE all rejected 403'
);

const etagBeforeUpload = ownerRes.json?.etag;
const wbExecPartial = await callApi('client/tenant_alpha/workbook', {
  method: 'POST',
  body: { fileName: 'north_only.xlsx', xlsxBase64: northOnlyOctWorkbookB64 },
  headers: { Cookie: `${execCk.name}=${execCk.value}`, Origin: 'https://isabisystems.com' },
});
const snapAfterPartial = await callApi('client/tenant_alpha/snapshot', {
  headers: { Cookie: `${alphaCk.name}=${alphaCookie}` },
});
const wbExecDel = await callApi('client/tenant_alpha/workbook', {
  method: 'DELETE',
  headers: { Cookie: `${execCk.name}=${execCk.value}`, Origin: 'https://isabisystems.com' },
});
const partialSouthCount = (snapAfterPartial.json?.snapshot?.monthlyStorePnl || []).filter(r => r.entity_key === 'alpha_south').length;
const partialNorthOct = (snapAfterPartial.json?.snapshot?.monthlyStorePnl || []).find(r => r.entity_key === 'alpha_north' && r.period === '2026-10');
check(
  wbExecPartial.status === 200
    && Boolean(partialNorthOct && partialNorthOct.sales === 1250)
    && partialSouthCount >= 1
    && snapAfterPartial.json?.etag !== etagBeforeUpload
    && wbExecDel.status === 403,
  'Scoped Executive partial upload preserves sibling entity rows, rotates ETag, and Exec DELETE is rejected 403'
);

const r2KeysBeforeSecondUpload = Array.from(r2.map.keys()).filter(k => k.startsWith('clients/tenant_alpha/uploaded.') || k.startsWith('clients/tenant_alpha/workbook.'));
const wbAdminApply = await callApi('client/tenant_alpha/workbook', {
  method: 'POST',
  body: { fileName: 'alpha_full_oct.xlsx', xlsxBase64: fullOctWorkbookB64 },
  headers: { Cookie: `${alphaCk.name}=${alphaCookie}`, Origin: 'https://isabisystems.com' },
});
const snapAfterFull = await callApi('client/tenant_alpha/snapshot', {
  headers: { Cookie: `${alphaCk.name}=${alphaCookie}` },
});
const execWbGet = await callApi('client/tenant_alpha/workbook', {
  headers: { Cookie: `${execCk.name}=${execCk.value}` },
});
const r2KeysAfterSecondUpload = Array.from(r2.map.keys()).filter(k => k.startsWith('clients/tenant_alpha/uploaded.') || k.startsWith('clients/tenant_alpha/workbook.'));
const oldKeysCleaned = r2KeysBeforeSecondUpload.every(k => !r2.map.has(k));
const cpnlDeliv = (snapAfterFull.json?.snapshot?.channelPnlSummaries || []).find(r => r.entity_key === 'alpha_north' && r.period === '2026-10' && r.channel === 'Delivery');
check(
  wbAdminApply.status === 200
    && snapAfterFull.json?.workbook?.active === true
    && snapAfterFull.json?.snapshot?.diagnosticHeadline?.as_of === '2026-10-31'
    && cpnlDeliv && cpnlDeliv.delivery_and_aggregators === 185
    && execWbGet.status === 200
    && execWbGet.json?.workbook?.active === true
    && execWbGet.json?.workbook?.fileName === undefined
    && execWbGet.json?.workbook?.uploadedBy === undefined
    && execWbGet.json?.workbook?.asOf === '2026-10-31'
    && r2KeysAfterSecondUpload.length === 2
    && oldKeysCleaned,
  'Admin POST /workbook updates snapshot as_of to 2026-10-31, parses Delivery & Aggregators, redacts global workbook metadata from scoped seats, and cleans superseded R2 keys'
);

const wbAdminDel = await callApi('client/tenant_alpha/workbook', {
  method: 'DELETE',
  headers: { Cookie: `${alphaCk.name}=${alphaCookie}`, Origin: 'https://isabisystems.com' },
});
const snapRestored = await callApi('client/tenant_alpha/snapshot', {
  headers: { Cookie: `${alphaCk.name}=${alphaCookie}` },
});
const r2Leftovers = Array.from(r2.map.keys()).filter(k => k.startsWith('clients/tenant_alpha/uploaded.') || k.startsWith('clients/tenant_alpha/workbook.'));
check(
  wbAdminDel.status === 200
    && wbAdminDel.json?.restoredBaseline === true
    && snapRestored.json?.workbook?.active === false
    && snapRestored.json?.snapshot?.diagnosticHeadline?.as_of === '2026-09-30'
    && r2Leftovers.length === 0,
  'Admin DELETE /workbook restores baseline 2026-09-30 and deletes uploaded R2 objects'
);

// Security boundary checks: Demo header 401, Build ticket 403, Suspended user 403, Logout invalidates session
const demoRes = await callApi('client/tenant_alpha/snapshot', {
  headers: { Authorization: `Bearer ${OWNER_JWT}`, 'X-ISABI-Demo': '1' },
});
check(demoRes.status === 401, 'X-ISABI-Demo: 1 rejected 401 on client API');

d1.db.prepare("CREATE TABLE IF NOT EXISTS build_tickets (ticket_hash TEXT PRIMARY KEY, expires_at TEXT NOT NULL, created_at TEXT NOT NULL)").run();
const btRaw = 'bt1_' + randomBytes(24).toString('base64url');
d1.db.prepare('INSERT INTO build_tickets (ticket_hash, expires_at, created_at) VALUES (?, ?, ?)').run(
  createHash('sha256').update(btRaw, 'ascii').digest('hex'),
  new Date(Date.now() + 300_000).toISOString(),
  new Date().toISOString()
);
const btRes = await callApi('client/tenant_alpha/snapshot', {
  headers: { 'X-ISABI-Session': btRaw },
});
check(btRes.status === 401 || btRes.status === 403, 'build_ticket rejected (401/403) on client API', `status=${btRes.status}`);

d1.db.prepare("UPDATE client_users SET status = 'Suspended' WHERE id = 'cu_a_vw'").run();
const suspRes = await callApi('client/tenant_alpha/snapshot', {
  headers: { Cookie: `${viewerCk.name}=${viewerCk.value}` },
});
check(suspRes.status === 403, 'Suspended client_users seat immediately rejected 403 on active session');

const logoutAlpha = await callApi('client/tenant_alpha/auth/logout', {
  method: 'POST',
  headers: { Cookie: `${alphaCk.name}=${alphaCookie}`, Origin: 'https://isabisystems.com' },
});
const afterLogout = await callApi('client/tenant_alpha/snapshot', {
  headers: { Cookie: `${alphaCk.name}=${alphaCookie}` },
});
check(logoutAlpha.status === 200 && afterLogout.status === 401, 'POST /auth/logout invalidates client_sessions row (subsequent snapshot 401)');

// Blank / whitespace-only allowed_entities fail closed to [] across login, snapshot, presets, and pins
for (const [seatLabel, email] of [['blank', 'blank@alpha.test'], ['comma-only', 'punct@alpha.test']]) {
  const seatLogin = await callApi('client/tenant_alpha/auth/login', {
    method: 'POST',
    body: { email, pin: '4321' },
  });
  const seatCk = extractCookie(seatLogin.headers.get('Set-Cookie'), 'isabi_client_sess_');
  const seatSnap = await callApi('client/tenant_alpha/snapshot', {
    headers: { Cookie: `${seatCk.name}=${seatCk.value}` },
  });
  const seatPostPreset = await callApi('client/tenant_alpha/presets', {
    method: 'POST',
    body: { name: 'Blocked Blank Scope', scopeEntity: 'alpha_north', payload: {} },
    headers: { Cookie: `${seatCk.name}=${seatCk.value}`, Origin: 'https://isabisystems.com' },
  });
  const seatPostPin = await callApi('client/tenant_alpha/pins', {
    method: 'POST',
    body: { siteId: 'tenant_alpha_s1', lat: 29.35, lng: 48.05 },
    headers: { Cookie: `${seatCk.name}=${seatCk.value}`, Origin: 'https://isabisystems.com' },
  });
  const seatPostWb = await callApi('client/tenant_alpha/workbook', {
    method: 'POST',
    body: { fileName: 'blocked.xlsx', xlsxBase64: fullOctWorkbookB64, dryRun: true },
    headers: { Cookie: `${seatCk.name}=${seatCk.value}`, Origin: 'https://isabisystems.com' },
  });
  check(
    seatLogin.status === 200
      && Array.isArray(seatLogin.json?.access?.allowedEntities)
      && seatLogin.json.access.allowedEntities.length === 0
      && seatSnap.status === 200
      && (seatSnap.json?.snapshot?.entities || []).length === 0
      && (seatSnap.json?.snapshot?.stores || []).length === 0
      && (seatSnap.json?.presets || []).length === 0
      && Object.keys(seatSnap.json?.pinOverrides || {}).length === 0
      && seatSnap.json?.workbook?.active === false
      && seatPostPreset.status === 403
      && seatPostPin.status === 403
      && seatPostWb.status === 403,
    `Blank (${seatLabel}) allowed_entities fails closed to [] (0 entities/stores/presets/pins, 403 writes)`
  );
}

// Phase 5B: Seats Provisioning + RBAC, Step-Up, TOTP Setup/Login + Replay Block, PIN Rotation
function computeTotpCode(secretB32, stepOffset = 0) {
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = String(secretB32 || '').toUpperCase().replace(/[^A-Z2-7]+/g, '');
  let bits = 0;
  let val = 0;
  const bytes = [];
  for (const ch of clean) {
    const idx = alpha.indexOf(ch);
    if (idx < 0) continue;
    val = (val << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((val >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  const counter = Math.floor(Date.now() / 1000 / 30) + stepOffset;
  const msg = Buffer.alloc(8);
  msg.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  msg.writeUInt32BE(counter >>> 0, 4);
  const digest = createHmac('sha1', Buffer.from(bytes)).update(msg).digest();
  const off = digest[digest.length - 1] & 0x0f;
  const bin = ((digest[off] & 0x7f) << 24) | (digest[off + 1] << 16) | (digest[off + 2] << 8) | digest[off + 3];
  return String(bin % 1000000).padStart(6, '0');
}

const admP5Login = await callApi('client/tenant_alpha/auth/login', {
  method: 'POST',
  body: { email: 'admin@alpha.test', pin: '4321' },
});
const admP5Ck = extractCookie(admP5Login.headers.get('Set-Cookie'), 'isabi_client_sess_');
const admSeatsNoStep = await callApi('client/tenant_alpha/seats', {
  method: 'POST',
  body: { op: 'upsert', fullName: 'North Lead', email: 'lead.north@alpha.test', role: 'Executive', pin: '5566', allowedEntities: ['alpha_north'] },
  headers: { Cookie: `${admP5Ck.name}=${admP5Ck.value}`, Origin: 'https://isabisystems.com' },
});
const admStepUp = await callApi('client/tenant_alpha/auth/step-up', {
  method: 'POST',
  body: { currentPin: '4321' },
  headers: { Cookie: `${admP5Ck.name}=${admP5Ck.value}`, Origin: 'https://isabisystems.com' },
});
const execSeatsForbidden = await callApi('client/tenant_alpha/seats', {
  headers: { Cookie: `${execCk.name}=${execCk.value}` },
});
const admUpsertLead = await callApi('client/tenant_alpha/seats', {
  method: 'POST',
  body: { op: 'upsert', fullName: 'North Lead', email: 'lead.north@alpha.test', role: 'Executive', pin: '5566', allowedEntities: ['alpha_north'] },
  headers: { Cookie: `${admP5Ck.name}=${admP5Ck.value}`, Origin: 'https://isabisystems.com' },
});
const leadSeat = (admUpsertLead.json?.seats || []).find(s => s.email === 'lead.north@alpha.test');
const admSuspendLead = await callApi('client/tenant_alpha/seats', {
  method: 'POST',
  body: { op: 'set_status', id: leadSeat?.id, status: 'Suspended' },
  headers: { Cookie: `${admP5Ck.name}=${admP5Ck.value}`, Origin: 'https://isabisystems.com' },
});
const leadSuspendedLogin = await callApi('client/tenant_alpha/auth/login', {
  method: 'POST',
  body: { email: 'lead.north@alpha.test', pin: '5566' },
});
const admActivateLead = await callApi('client/tenant_alpha/seats', {
  method: 'POST',
  body: { op: 'set_status', id: leadSeat?.id, status: 'Active' },
  headers: { Cookie: `${admP5Ck.name}=${admP5Ck.value}`, Origin: 'https://isabisystems.com' },
});
check(
  admSeatsNoStep.status === 403 && admSeatsNoStep.json?.step_up_required === true
    && admStepUp.status === 200
    && execSeatsForbidden.status === 403
    && admUpsertLead.status === 200 && Boolean(leadSeat)
    && admSuspendLead.status === 200
    && (leadSuspendedLogin.status === 401 || leadSuspendedLogin.status === 403)
    && admActivateLead.status === 200,
  'Edge /seats requires workspace Admin + step-up, blocks scoped Exec (403), and Suspend/Activate toggles login'
);

const leadLogin1 = await callApi('client/tenant_alpha/auth/login', {
  method: 'POST',
  body: { email: 'lead.north@alpha.test', pin: '5566' },
});
const leadCk1 = extractCookie(leadLogin1.headers.get('Set-Cookie'), 'isabi_client_sess_');
const leadStep = await callApi('client/tenant_alpha/auth/step-up', {
  method: 'POST',
  body: { currentPin: '5566' },
  headers: { Cookie: `${leadCk1.name}=${leadCk1.value}`, Origin: 'https://isabisystems.com' },
});
const leadTotpStart = await callApi('client/tenant_alpha/auth/totp', {
  method: 'POST',
  body: { action: 'setup_start' },
  headers: { Cookie: `${leadCk1.name}=${leadCk1.value}`, Origin: 'https://isabisystems.com' },
});
const totpCode = computeTotpCode(leadTotpStart.json?.secret, -1);
const leadTotpConfirm = await callApi('client/tenant_alpha/auth/totp', {
  method: 'POST',
  body: { action: 'setup_confirm', code: totpCode },
  headers: { Cookie: `${leadCk1.name}=${leadCk1.value}`, Origin: 'https://isabisystems.com' },
});
const leadLoginChallenge = await callApi('client/tenant_alpha/auth/login', {
  method: 'POST',
  body: { email: 'lead.north@alpha.test', pin: '5566' },
});
const totpChallenge2 = computeTotpCode(leadTotpStart.json?.secret, 0);
const leadVerify1 = await callApi('client/tenant_alpha/auth/totp/verify-login', {
  method: 'POST',
  body: {
    challengeId: leadLoginChallenge.json?.challengeId,
    challengeToken: leadLoginChallenge.json?.challengeToken,
    code: totpChallenge2,
  },
});
const leadVerifyReplay = await callApi('client/tenant_alpha/auth/totp/verify-login', {
  method: 'POST',
  body: {
    challengeId: leadLoginChallenge.json?.challengeId,
    challengeToken: leadLoginChallenge.json?.challengeToken,
    code: totpChallenge2,
  },
});
const leadLoginChallenge2 = await callApi('client/tenant_alpha/auth/login', {
  method: 'POST',
  body: { email: 'lead.north@alpha.test', pin: '5566' },
});
const leadVerifySameWindowReuse = await callApi('client/tenant_alpha/auth/totp/verify-login', {
  method: 'POST',
  body: {
    challengeId: leadLoginChallenge2.json?.challengeId,
    challengeToken: leadLoginChallenge2.json?.challengeToken,
    code: totpChallenge2,
  },
});
check(
  leadStep.status === 200
    && leadTotpStart.status === 200 && Boolean(leadTotpStart.json?.secret)
    && leadTotpConfirm.status === 200
    && leadLoginChallenge.status === 200 && leadLoginChallenge.json?.totpRequired === true
    && leadVerify1.status === 200 && leadVerify1.json?.ok === true
    && leadVerifyReplay.status !== 200
    && leadVerifySameWindowReuse.status === 401,
  'Edge TOTP setup, login challenge, verify-login & same-window replay protection pass',
  JSON.stringify({
    step: leadStep.status,
    start: [leadTotpStart.status, leadTotpStart.json?.error],
    confirm: [leadTotpConfirm.status, leadTotpConfirm.json?.error],
    chal1: [leadLoginChallenge.status, leadLoginChallenge.json?.totpRequired],
    ver1: [leadVerify1.status, leadVerify1.json?.error],
    rep: leadVerifyReplay.status,
    reuse: [leadVerifySameWindowReuse.status, leadVerifySameWindowReuse.json?.error],
  })
);
// Client Portal /billing proxy via billing_bridge_tickets + cross-tenant isolation
const portalBillingCalls = [];
env.BILLING_UPSTREAM_FETCH = async (urlStr, init = {}) => {
  const hdrs = init.headers instanceof Headers ? Object.fromEntries(init.headers.entries()) : (init.headers || {});
  const ticket = hdrs['x-isabi-billing-ticket'] || hdrs['X-ISABI-Billing-Ticket'] || '';
  portalBillingCalls.push({ url: String(urlStr), ticket });
  const th = createHash('sha256').update(`isabi-billing-bridge-v1:${ticket}`).digest('hex');
  const row = d1.db.prepare('DELETE FROM billing_bridge_tickets WHERE ticket_hash = ? AND expires_at_ms > ? RETURNING *').get(th, Date.now());
  if (!row || row.actor !== 'client_portal' || row.tenant_slug !== 'tenant_alpha') {
    return new Response(JSON.stringify({ ok: false, error: 'Unauthorized bridge ticket' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
  }
  return new Response(
    JSON.stringify({
      ok: true,
      tenantSlug: row.tenant_slug,
      summary: { totalCount: 1, openCount: 1, totalOpenMinor: 120000, totalPaidMinor: 0 },
      invoices: [{ id: 'inv_a1', invoice_number: 'ISB-2026-0099', total_minor: 120000, status: 'sent', payUrl: 'https://isabisystems.com/pay/isbpay_abc' }],
      retainers: [],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
};
const alphaAdminRelogin = await callApi('client/tenant_alpha/auth/login', {
  method: 'POST',
  body: { email: 'exec@alpha.test', pin: '4321' },
});
const alphaBillCk = extractCookie(alphaAdminRelogin.headers.get('Set-Cookie'), 'isabi_client_sess_');
const alphaBillOk = await callApi('client/tenant_alpha/billing', {
  headers: { Cookie: `${alphaBillCk.name}=${alphaBillCk.value}` },
});
const alphaBillCross = await callApi('client/tenant_beta/billing', {
  headers: { Cookie: `isabi_client_sess=${alphaBillCk.value}` },
});
const alphaBillDemo = await callApi('client/tenant_alpha/billing', {
  headers: { Cookie: `${alphaBillCk.name}=${alphaBillCk.value}`, 'X-ISABI-Demo': '1' },
});
check(
  alphaBillOk.status === 200
    && alphaBillOk.json?.tenantSlug === 'tenant_alpha'
    && alphaBillOk.json?.invoices?.length === 1
    && portalBillingCalls.length === 1
    && alphaBillCross.status === 403
    && alphaBillDemo.status === 401,
  'Client GET /client/:tenantSlug/billing uses scoped client_portal bridge ticket, enforces cross-tenant 403 and Demo 401',
  `ok=${alphaBillOk.status}, cross=${alphaBillCross.status}, demo=${alphaBillDemo.status}, calls=${portalBillingCalls.length}`
);

// Option 3: Primary Client Subdomain Door, Unified Email-First Auth & Owner Launcher
async function signSubdomainProxyHeaders(slug, method, pathAndSearch, clientIp = '198.51.100.9', overrides = {}) {
  const sec = await ensureTenantProxySecret(d1);
  const host = `${slug}.isabisystems.com`;
  const ts = String(overrides.ts !== undefined ? overrides.ts : Math.floor(Date.now() / 1000));
  const mUp = String(method || 'GET').toUpperCase();
  const canonical = `tenant-proxy-v1|${ts}|${mUp}|${host}|${pathAndSearch}|${clientIp}`;
  const sig = overrides.sig !== undefined
    ? overrides.sig
    : createHmac('sha256', `isabi-tenant-proxy:${sec}`).update(canonical).digest('base64url');
  return {
    'X-ISABI-Tenant-Proxy': '1',
    'X-ISABI-Tenant-Host': host,
    'X-ISABI-Tenant-Ts': ts,
    'X-ISABI-Tenant-Ip': clientIp,
    'X-ISABI-Tenant-Sig': sig,
  };
}

async function callSubMw(slug, urlPath, { method = 'GET', headers = {}, sign = true, overrides = {} } = {}) {
  const subHdrs = sign ? await signSubdomainProxyHeaders(slug, method, urlPath, '198.51.100.9', overrides) : {};
  const req = new Request(`https://${slug}.isabisystems.com${urlPath}`, {
    method,
    headers: Object.assign(subHdrs, headers),
  });
  return onMiddlewareRequest({
    request: req,
    env,
    next: async () => new Response('UPSTREAM_NEXT_OK', { status: 200 }),
  });
}

async function callSubApi(slug, routePath, { method = 'GET', body, headers = {}, sign = true, overrides = {} } = {}) {
  const clean = routePath.replace(/^\/+/, '');
  const pathOnly = clean.split('?')[0];
  const fullPath = `/app/api/${clean}`;
  const subHdrs = sign ? await signSubdomainProxyHeaders(slug, method, fullPath, '198.51.100.9', overrides) : {};
  const h = Object.assign({ 'CF-Connecting-IP': '198.51.100.9' }, subHdrs, headers);
  if (body !== undefined && !h['Content-Type']) h['Content-Type'] = 'application/json';
  const req = new Request(`https://${slug}.isabisystems.com${fullPath}`, {
    method,
    headers: h,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const res = await onApiRequest({ request: req, env, params: { route: pathOnly.split('/') } });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) {}
  return { status: res.status, headers: res.headers, text, json };
}

const rSignin = await callMw('/signin');
const rSigninHtml = await rSignin.text();
const rAppSignin = await callMw('/app/signin');
const rAlphaManifest = await callMw('/app/client/tenant_alpha/manifest.json');
const alphaManifestJson = await rAlphaManifest.json();
check(
  rSignin.status === 200
    && rSigninHtml.includes('cpUnifiedLoginForm')
    && rSignin.headers.get('X-Robots-Tag') === 'noindex, nofollow'
    && rAppSignin.status === 200
    && rAlphaManifest.status === 200
    && alphaManifestJson?.start_url === '/app/client/tenant_alpha/',
  '/signin, /app/signin & /app/client/:slug/manifest.json serve unified Sign In and tenant manifest'
);

const rSubOk = await callSubMw('alpha-co', '/');
const subOkHtml = await rSubOk.text();

// Use actual middleware responses so that wrong cache headers and a stale shell
// version fail even if the HTML builder alone would produce the right output.
function checkPortalShell(response, html, name, iconRoot) {
  const tags = html.replace(/<!--[\s\S]*?-->/g, '').match(/<(?:link|script)\b[^>]*>/gi) || [];
  const attr = (tag, key) => tag.match(new RegExp('\\s' + key + '\\s*=\\s*(["\'])(.*?)\\1', 'i'))?.[2];
  const expected = files => files.map(file => `/app/${file}?v=${DEPLOYED_SHELL_VER}`);
  const scripts = tags.filter(tag => /^<script\b/i.test(tag) && attr(tag, 'src'));
  const styles = tags.filter(tag => attr(tag, 'rel') === 'stylesheet');
  const exact = (actual, files) => JSON.stringify(actual) === JSON.stringify(expected(files));
  check(response.status === 200 && /(?:^|,)\s*no-store\s*(?:,|$)/i.test(response.headers.get('Cache-Control') || ''),
    name + ' forbids storing portal HTML');
  check(exact(styles.map(tag => attr(tag, 'href')),
    ['css/form_craft.css', 'css/client_portal.css', 'css/client_operating.css']), name + ' versioned styles in order');
  check(scripts.every(tag => /\sdefer(?:\s|=|>)/i.test(tag) && !/\sasync(?:\s|=|>)/i.test(tag)) &&
    exact(scripts.map(tag => attr(tag, 'src')), ['js/icons.js', 'js/i18n.js', 'js/client_diagnosis.js',
      'js/client_margin.js', 'js/client_operating.js', 'js/client_comparison.js', 'js/client_home.js',
      'js/client_branches.js', 'js/client_delivery.js', 'js/client_portal.js']), name + ' versioned deferred scripts in order');
  for (const theme of ['dark', 'light']) {
    const file = theme === 'dark' ? 'favicon-dark.ico' : 'favicon.ico';
    check(tags.some(tag => attr(tag, 'rel') === 'icon' && attr(tag, 'media') === `(prefers-color-scheme: ${theme})`
      && attr(tag, 'href') === `${iconRoot}${file}?v=${DEPLOYED_SHELL_VER}`), name + ' ' + theme + ' icon');
  }
}
checkPortalShell(rPicker, pickerHtml, 'Picker', '/app/');
checkPortalShell(rAlphaShell, alphaHtml, 'Tenant', '/app/');
checkPortalShell(rSubOk, subOkHtml, 'Subdomain', '/');

// Exercise the checked-out worker's fetch listeners. A pending response keeps
// cache contents, disk and network out of this synchronous routing probe.
function checkPortalBypass(source) {
  const handlers = [];
  const location = new URL('https://example.invalid/app/sw.js');
  const pending = () => new Promise(() => {});
  const self = { location, addEventListener(type, fn) { if (type === 'fetch') handlers.push(fn); } };
  runInNewContext(source, { self, URL, Request, caches: { open: pending, match: pending }, fetch: pending }, { timeout: 5000 });
  function intercepts(route, mode) {
    let intercepted = false;
    const request = { method: 'GET', url: new URL(route, location).href, mode, cache: 'default' };
    for (const listener of handlers) listener({ request, respondWith() { intercepted = true; } });
    return intercepted;
  }
  check(intercepts('./', 'navigate') && intercepts('./js/icons.js?v=1', 'same-origin'),
    'Worker handles ordinary navigations and versioned assets');
  for (const route of ['/app/client', '/app/client/', '/app/client/tenant_alpha?lang=ar', '/client/tenant_alpha/']) {
    check(!intercepts(route, 'navigate') && !intercepts(route + (route.includes('?') ? '&' : '?') + 'v=1', 'same-origin'),
      'Worker bypasses portal ' + route);
  }
}

// The translation catalog audit does not see literal helper arguments.
function checkPortalLabels(source) {
  const literal = /('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")/.source;
  const triple = [literal, literal, literal].join(String.raw`\s*,\s*`);
  const calls = new RegExp(String.raw`\b(?:label|deliveryText|opText|profitCashLabel|pick|t)\s*\(\s*` +
    triple + String.raw`\s*,?\s*\)`, 'g');
  const bad = [];
  function validate(match, index) {
    const [en, ar, fr] = match.slice(-3).map(value => value.slice(1, -1).trim());
    if (!en || !ar || !fr || (/[a-z]{4}/i.test(en) && !/\p{Script=Arabic}/u.test(ar))) {
      bad.push(source.slice(0, index).split('\n').length);
    }
  }
  const helpers = [...source.matchAll(calls)];
  for (const match of helpers) validate(match, match.index);

  // These tables feed their translations to the helpers indirectly. Require
  // all rows to parse, including rows with a missing argument or empty slot.
  function table(pattern, keyed, minimum) {
    const block = pattern.exec(source);
    if (!block) return false;
    const row = new RegExp(String.raw`\[\s*` + (keyed ? literal + String.raw`\s*,\s*` : '') +
      triple + String.raw`\s*,?\s*\]`, 'g');
    const rows = [...block[1].matchAll(row)];
    for (const match of rows) validate(match, block.index + block[0].indexOf(block[1]) + match.index);
    return rows.length >= minimum && rows.length === (block[1].match(/\[/g) || []).length;
  }
  const units = table(/const units\s*=\s*\{([\s\S]*?)\};/, false, 3);
  const cash = table(/const PROFIT_CASH_FIELDS\s*=\s*\[([\s\S]*?)\];/, true, 8);
  check(helpers.length >= 200 && units && cash && bad.length === 0,
    'Inline portal translations have English, Arabic and French',
    `${helpers.length} literal calls, unit table: ${units}, cash table: ${cash}, invalid lines: ${bad.slice(0, 8).join(', ')}`);
}
if (!APP_SRC) throw new Error('Portal verification requires the paired ISABI app source (ISABI_APP_SRC)');
checkPortalBypass(fs.readFileSync(path.join(APP_SRC, 'sw.js'), 'utf8'));
checkPortalLabels(fs.readFileSync(path.join(APP_SRC, 'js', 'client_portal.js'), 'utf8'));


const rSubManifest = await callSubMw('alpha-co', '/manifest.json');
const subManifestJson = await rSubManifest.json();
const rSubRedir = await callSubMw('alpha-co', '/app/client/alpha-co');
const rSubForged = await callSubMw('alpha-co', '/', { overrides: { sig: 'forged-bad-sig' } });
const rSubUnknown = await callSubMw('unknown-co', '/');
const rSubBlockedSync = await callSubMw('alpha-co', '/app/api/sync');
const rSubApiSync = await callSubApi('alpha-co', 'sync', { method: 'POST', body: {} });
const rSubApiOwnerClients = await callSubApi('alpha-co', 'owner_clients');
const rSubApiUniAuth = await callSubApi('alpha-co', 'client-auth/login', {
  method: 'POST',
  body: { email: 'dns@alphaco.test', pin: '4321' },
  headers: { Origin: 'https://alpha-co.isabisystems.com' },
});
const rSubApiCross = await callSubApi('alpha-co', 'client/tenant_beta/snapshot');
check(
  rSubOk.status === 200
    && subOkHtml.includes("window.__ISABI_CLIENT_SUBDOMAIN = true")
    && subOkHtml.includes("window.__ISABI_CLIENT_TENANT = 'alpha-co'")
    && rSubManifest.status === 200 && subManifestJson?.start_url === '/' && subManifestJson?.scope === '/'
    && rSubRedir.status === 301 && rSubRedir.headers.get('Location') === 'https://alpha-co.isabisystems.com/'
    && rSubForged.status === 403
    && rSubUnknown.status === 404
    && rSubBlockedSync.status === 404
    && rSubApiSync.status === 404
    && rSubApiOwnerClients.status === 404
    && rSubApiUniAuth.status === 404
    && rSubApiCross.status === 404,
  'Subdomain HMAC proxy, forged 403, unknown 404, subdomain manifest, 301 canonicalization & cross-surface API 404 enforced'
);

// Unified Auth: unknown -> 401; DNS-safe subdomain clh1_ + single-use replay; underscored path redirect; multi chooser; staff -> /app/; cross-origin 403
const staffPinHash = await hashSeatPin('9876');
d1.db.prepare("UPDATE users SET pin_code = ? WHERE id = 'u3'").run(staffPinHash);
d1.db.prepare(
  `INSERT INTO client_users (id, tenant_slug, full_name, email, pin_code, role, allowed_entities, status)
   VALUES ('cu_m_a', 'tenant_alpha', 'Multi User', 'multi@shared.test', ?, 'Executive', 'alpha_north', 'Active')`
).run(pinHash);
d1.db.prepare(
  `INSERT INTO client_users (id, tenant_slug, full_name, email, pin_code, role, allowed_entities, status)
   VALUES ('cu_m_b', 'tenant_beta', 'Multi User', 'multi@shared.test', ?, 'Admin', '*', 'Active')`
).run(pinHash);

const uniCrossOrigin = await callApi('client-auth/login', {
  method: 'POST',
  body: { email: 'dns@alphaco.test', pin: '4321' },
  headers: { Origin: 'https://evil.example' },
});
const uniNone = await callApi('client-auth/login', {
  method: 'POST',
  body: { email: 'nobody@missing.test', pin: '0000' },
  headers: { Origin: 'https://isabisystems.com' },
});
const uniDnsSingle = await callApi('client-auth/login', {
  method: 'POST',
  body: { email: 'dns@alphaco.test', pin: '4321' },
  headers: { Origin: 'https://isabisystems.com' },
});
const singleTicket = new URL(uniDnsSingle.json?.redirectUrl || 'https://invalid.local').searchParams.get('handoff') || '';
const handoffRedeemOk = await callSubApi('alpha-co', 'client/alpha-co/auth/handoff', {
  method: 'POST',
  body: { ticket: singleTicket, device: 'EdgeTest' },
  headers: { Origin: 'https://alpha-co.isabisystems.com' },
});
const handoffSetCookieHdr = String(handoffRedeemOk.headers.get('Set-Cookie') || '');
const handoffCk = extractCookie(handoffSetCookieHdr, 'isabi_client_sess_');
const handoffReplay = await callSubApi('alpha-co', 'client/alpha-co/auth/handoff', {
  method: 'POST',
  body: { ticket: singleTicket, device: 'EdgeTest' },
  headers: { Origin: 'https://alpha-co.isabisystems.com' },
});
const uniMultiPrompt = await callApi('client-auth/login', {
  method: 'POST',
  body: { email: 'multi@shared.test', pin: '4321' },
  headers: { Origin: 'https://isabisystems.com' },
});
const uniMultiBeta = await callApi('client-auth/login', {
  method: 'POST',
  body: { email: 'multi@shared.test', pin: '4321', tenantSlug: 'tenant_beta' },
  headers: { Origin: 'https://isabisystems.com' },
});
const uniStaff = await callApi('client-auth/login', {
  method: 'POST',
  body: { email: 'mgr@example.test', pin: '9876' },
  headers: { Origin: 'https://isabisystems.com' },
});
check(
  uniCrossOrigin.status === 403
    && uniNone.status === 401
    && uniDnsSingle.status === 200 && uniDnsSingle.json?.redirectUrl?.startsWith('https://alpha-co.isabisystems.com/?handoff=clh1_')
    && handoffRedeemOk.status === 200 && handoffCk.name === 'isabi_client_sess_alpha-co' && Boolean(handoffCk.value)
    && handoffSetCookieHdr.includes('isabi_owner_portal_alpha-co=;')
    && handoffReplay.status === 401
    && uniMultiPrompt.status === 200 && uniMultiPrompt.json?.chooseWorkspace === true && (uniMultiPrompt.json?.workspaces || []).length === 2
    && uniMultiBeta.status === 200 && uniMultiBeta.json?.redirectUrl?.startsWith('https://isabisystems.com/app/client/tenant_beta?handoff=clh1_')
    && uniStaff.status === 200 && uniStaff.json?.target === 'command_center' && uniStaff.json?.redirectUrl === '/app/',
  'Unified /api/client-auth/login enforces cross-origin 403, DNS vs underscored URLs, clh1_ single-use replay, multi chooser & staff route'
);

// Unified TOTP verify + replay protection + Passkey login_options/login_verify & RP ID / origin rejection
const uniTotpChal = await callApi('client-auth/login', {
  method: 'POST',
  body: { email: 'lead.north@alpha.test', pin: '5566' },
  headers: { Origin: 'https://isabisystems.com' },
});
const uniTotpNextCode = computeTotpCode(leadTotpStart.json?.secret, 1);
const uniTotpOk = await callApi('client-auth/totp-verify', {
  method: 'POST',
  body: {
    tenantSlug: 'tenant_alpha',
    challengeId: uniTotpChal.json?.challengeId,
    challengeToken: uniTotpChal.json?.challengeToken,
    code: uniTotpNextCode,
  },
  headers: { Origin: 'https://isabisystems.com' },
});
const uniTotpReplay = await callApi('client-auth/totp-verify', {
  method: 'POST',
  body: {
    tenantSlug: 'tenant_alpha',
    challengeId: uniTotpChal.json?.challengeId,
    challengeToken: uniTotpChal.json?.challengeToken,
    code: uniTotpNextCode,
  },
  headers: { Origin: 'https://isabisystems.com' },
});

const { publicKey: pkPub, privateKey: pkPriv } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const pkSpkiB64u = pkPub.export({ format: 'der', type: 'spki' }).toString('base64url');
const pkCredId = randomBytes(16).toString('base64url');
const pkOpt = await callApi('client-auth/passkeys', {
  method: 'POST',
  body: { action: 'login_options' },
  headers: { Origin: 'https://isabisystems.com' },
});
d1.db.prepare(
  `INSERT INTO client_user_passkeys (
     id, tenant_slug, user_id, credential_id, public_key_spki, alg, sign_count, transports, aaguid,
     device_label, backup_eligible, backup_state, uv_verified, created_at, last_used_at
   ) VALUES ('cpk_uni_1', 'alpha-co', 'cu_ac_exec', ?, ?, -7, 0, '["internal"]', '00000000-0000-0000-0000-000000000000', 'EdgeTestKey', 0, 0, 1, '2026-12-01T00:00:00Z', '')`
).run(pkCredId, pkSpkiB64u);
function buildAssertion(rpId, origin, challenge, signCount = 1) {
  const rpHash = createHash('sha256').update(rpId).digest();
  const flagsBuf = Buffer.from([0x05]);
  const cntBuf = Buffer.alloc(4);
  cntBuf.writeUInt32BE(signCount, 0);
  const authData = Buffer.concat([rpHash, flagsBuf, cntBuf]);
  const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin }), 'utf8');
  const cdHash = createHash('sha256').update(clientData).digest();
  const sig = cryptoSign('sha256', Buffer.concat([authData, cdHash]), pkPriv);
  return {
    id: pkCredId,
    rawId: pkCredId,
    type: 'public-key',
    response: {
      clientDataJSON: clientData.toString('base64url'),
      authenticatorData: authData.toString('base64url'),
      signature: sig.toString('base64url'),
      userHandle: Buffer.from('alpha-co:cu_ac_exec', 'utf8').toString('base64url'),
    },
  };
}
const pkVerifyOk = await callApi('client-auth/passkeys', {
  method: 'POST',
  body: {
    action: 'login_verify',
    challengeId: pkOpt.json?.challengeId,
    credential: buildAssertion('isabisystems.com', 'https://isabisystems.com', pkOpt.json?.options?.challenge, 1),
  },
  headers: { Origin: 'https://isabisystems.com' },
});
const pkOptBadOrigin = await callApi('client-auth/passkeys', {
  method: 'POST',
  body: { action: 'login_options' },
  headers: { Origin: 'https://isabisystems.com' },
});
const pkVerifyBadOrigin = await callApi('client-auth/passkeys', {
  method: 'POST',
  body: {
    action: 'login_verify',
    challengeId: pkOptBadOrigin.json?.challengeId,
    credential: buildAssertion('isabisystems.com', 'https://evil.example', pkOptBadOrigin.json?.options?.challenge, 2),
  },
  headers: { Origin: 'https://isabisystems.com' },
});
const pkVerifyBadRp = await callApi('client-auth/passkeys', {
  method: 'POST',
  body: {
    action: 'login_verify',
    challengeId: pkOptBadOrigin.json?.challengeId,
    credential: buildAssertion('evil.example', 'https://isabisystems.com', pkOptBadOrigin.json?.options?.challenge, 3),
  },
  headers: { Origin: 'https://isabisystems.com' },
});
check(
  uniTotpChal.status === 200 && uniTotpChal.json?.totpRequired === true
    && uniTotpOk.status === 200 && uniTotpOk.json?.redirectUrl?.includes('?handoff=clh1_')
    && uniTotpReplay.status === 401
    && pkOpt.status === 200
    && pkVerifyOk.status === 200 && pkVerifyOk.json?.redirectUrl?.startsWith('https://alpha-co.isabisystems.com/?handoff=clh1_')
    && pkVerifyBadOrigin.status === 401
    && pkVerifyBadRp.status === 401,
  'Unified /api/client-auth/totp-verify & passkeys mint clh1_, block TOTP replay, and reject WebAuthn origin/RP mismatch'
);

// Owner Launcher (/api/owner_clients), strict Owner RBAC (Supervisor/Viewer blocked 403), cookie swap & bridge precedence
d1.db.prepare("INSERT INTO users (id, full_name, email, role, companies) VALUES ('u_sup', 'Owner Sup', 'sup@example.test', 'Owner (Supervisor)', 'All')").run();
d1.db.prepare("INSERT INTO users (id, full_name, email, role, companies) VALUES ('u_vw', 'Owner Vw', 'vw@example.test', 'Owner (Viewer)', 'All')").run();
d1.db.prepare("INSERT INTO auth_sessions (id, user_id, email, role, companies) VALUES ('sess-sup', 'u_sup', 'sup@example.test', 'Owner (Supervisor)', 'All')").run();
d1.db.prepare("INSERT INTO auth_sessions (id, user_id, email, role, companies) VALUES ('sess-vw', 'u_vw', 'vw@example.test', 'Owner (Viewer)', 'All')").run();
const SUP_OWNER_JWT = await signEdgeSession({ sid: 'sess-sup', sub: 'u_sup', email: 'sup@example.test', role: 'Owner (Supervisor)', companies: 'All' }, env);
const VW_OWNER_JWT = await signEdgeSession({ sid: 'sess-vw', sub: 'u_vw', email: 'vw@example.test', role: 'Owner (Viewer)', companies: 'All' }, env);

const ownerClientsStaff = await callApi('owner_clients', { headers: { Authorization: `Bearer ${STAFF_JWT}` } });
const ownerClientsImp = await callApi('owner_clients', { headers: { Authorization: `Bearer ${IMP_JWT}` } });
const ownerClientsSup = await callApi('owner_clients', { headers: { Authorization: `Bearer ${SUP_OWNER_JWT}` } });
const ownerClientsVw = await callApi('owner_clients', { headers: { Authorization: `Bearer ${VW_OWNER_JWT}` } });
const ownerSupPortalSnap = await callApi('client/alpha-co/snapshot', { headers: { Authorization: `Bearer ${SUP_OWNER_JWT}` } });
const ownerSupLaunchMint = await callApi('owner_clients', {
  method: 'POST',
  body: { action: 'launch_ticket', tenantSlug: 'alpha-co', target: 'seats' },
  headers: { Authorization: `Bearer ${SUP_OWNER_JWT}`, Origin: 'https://isabisystems.com' },
});
const ownerClientsOk = await callApi('owner_clients', { headers: { Authorization: `Bearer ${OWNER_JWT}` } });
const alphaUnderRow = (ownerClientsOk.json?.tenants || []).find(t => t.tenantSlug === 'tenant_alpha');
const alphaDnsRow = (ownerClientsOk.json?.tenants || []).find(t => t.tenantSlug === 'alpha-co');
const launchMint = await callApi('owner_clients', {
  method: 'POST',
  body: { action: 'launch_ticket', tenantSlug: 'alpha-co', target: 'seats' },
  headers: { Authorization: `Bearer ${OWNER_JWT}`, Origin: 'https://isabisystems.com' },
});
const launchTicket = new URL(launchMint.json?.launchUrl || 'https://invalid.local').searchParams.get('owner_launch') || '';
const launchRedeem = await callSubApi('alpha-co', 'client/alpha-co/auth/owner-launch', {
  method: 'POST',
  body: { ticket: launchTicket },
  headers: {
    Origin: 'https://alpha-co.isabisystems.com',
    Cookie: `${handoffCk.name}=${handoffCk.value}`,
  },
});
const bridgeCookieHdr = String(launchRedeem.headers.get('Set-Cookie') || '');
const bridgeCk = extractCookie(bridgeCookieHdr, 'isabi_owner_portal_');
const expiredClientSessJwt = await signEdgeSession({ kind: 'client_portal', sid: 'cs_dead', sub: 'cu_ac_exec', tenantSlug: 'alpha-co' }, env);
const bridgePlusStaleClientSnap = await callSubApi('alpha-co', 'client/alpha-co/snapshot', {
  headers: { Cookie: `${handoffCk.name}=${expiredClientSessJwt}; ${bridgeCk.name}=${bridgeCk.value}` },
});
const launchReplay = await callSubApi('alpha-co', 'client/alpha-co/auth/owner-launch', {
  method: 'POST',
  body: { ticket: launchTicket },
  headers: { Origin: 'https://alpha-co.isabisystems.com' },
});
const bridgeSnapOk = await callSubApi('alpha-co', 'client/alpha-co/snapshot', {
  headers: { Cookie: `${bridgeCk.name}=${bridgeCk.value}` },
});
const bridgeOnOwnerApi = await callApi('ping', {
  headers: { Cookie: `${bridgeCk.name}=${bridgeCk.value}; isabi_edge_sess=${bridgeCk.value}` },
});
d1.db.prepare("DELETE FROM auth_sessions WHERE id = 'sess-u1'").run();
const bridgeAfterOwnerLogout = await callSubApi('alpha-co', 'client/alpha-co/snapshot', {
  headers: { Cookie: `${bridgeCk.name}=${bridgeCk.value}` },
});
d1.db.prepare("INSERT OR REPLACE INTO auth_sessions (id, user_id, email, role, companies) VALUES ('sess-u1', 'u1', 'owner@example.test', 'Full Access (Owner)', 'All')").run();
check(
  ownerClientsStaff.status === 403
    && ownerClientsImp.status === 403
    && ownerClientsSup.status === 403
    && ownerClientsVw.status === 403
    && ownerSupPortalSnap.status === 403
    && ownerSupLaunchMint.status === 403
    && ownerClientsOk.status === 200 && Array.isArray(ownerClientsOk.json?.tenants) && ownerClientsOk.json.tenants.length >= 3
    && alphaUnderRow?.subdomainUrl === ''
    && alphaDnsRow?.subdomainUrl === 'https://alpha-co.isabisystems.com/'
    && launchMint.status === 200 && launchMint.json?.launchUrl?.includes('?owner_launch=cplt1_') && launchMint.json?.launchUrl?.endsWith('#seats')
    && launchRedeem.status === 200 && bridgeCk.name === 'isabi_owner_portal_alpha-co' && Boolean(bridgeCk.value)
    && bridgeCookieHdr.includes('isabi_client_sess_alpha-co=;')
    && !/domain=/i.test(bridgeCookieHdr) && /httponly/i.test(bridgeCookieHdr)
    && bridgePlusStaleClientSnap.status === 200 && bridgePlusStaleClientSnap.json?.access?.mode === 'platform_owner'
    && launchReplay.status === 401
    && bridgeSnapOk.status === 200 && bridgeSnapOk.json?.access?.mode === 'platform_owner'
    && bridgeOnOwnerApi.status === 401
    && bridgeAfterOwnerLogout.status === 401,
  'Owner Client Workspaces enforces strict Owner RBAC (blocks Supervisor/Viewer 403), clears opposite cookie, handles stale client fallback & revokes on logout'
);

// Client Portal /aggregators payout reconciliation, 1-click saved column mapper, ETag & RBAC isolation
d1.db.prepare("UPDATE client_users SET status = 'Active' WHERE id IN ('cu_a_adm','cu_a_vw')").run();
const admAggLogin = await callApi('client/tenant_alpha/auth/login', {
  method: 'POST',
  body: { email: 'admin@alpha.test', pin: '4321' },
});
const admAggCk = extractCookie(admAggLogin.headers.get('Set-Cookie'), 'isabi_client_sess_');
const admMutHeaders = { Cookie: `${admAggCk.name}=${admAggCk.value}`, Origin: 'https://isabisystems.com' };
const snapBeforeAgg = await callApi('client/tenant_alpha/snapshot', {
  headers: { Cookie: `${admAggCk.name}=${admAggCk.value}` },
});
const etagBeforeAgg = snapBeforeAgg.headers.get('ETag') || '';
const stdAggCsv = [
  'Period,Platform,Store,Gross Sales,Base Commission,Promo Co-Funding,Net Payout',
  '2026-09,Aggregator A,North Plaza,1000,250,40,690',
].join('\n');
const stdAggB64 = Buffer.from(stdAggCsv, 'utf8').toString('base64');
const aggDry1 = await callApi('client/tenant_alpha/aggregators', {
  method: 'POST',
  body: { fileName: 'std_agg.csv', fileBase64: stdAggB64, dryRun: true },
  headers: admMutHeaders,
});
const aggApply1 = await callApi('client/tenant_alpha/aggregators', {
  method: 'POST',
  body: { fileName: 'std_agg.csv', fileBase64: stdAggB64, dryRun: false },
  headers: admMutHeaders,
});
const snapAfterAgg = await callApi('client/tenant_alpha/snapshot', {
  headers: { Cookie: `${admAggCk.name}=${admAggCk.value}` },
});
const etagAfterAgg = snapAfterAgg.headers.get('ETag') || '';
const b1 = aggDry1.json?.batches?.[0]?.summary || {};
check(
  aggDry1.status === 200
    && aggDry1.json?.needsMapping === false
    && b1.commissionOvercharge === 50
    && b1.unexplainedShortfall === 20
    && b1.recoverableClaim === 70
    && aggApply1.status === 200
    && (aggApply1.json?.statements || []).length === 1
    && etagAfterAgg !== etagBeforeAgg
    && (snapAfterAgg.json?.aggregatorStatements || []).length === 1,
  'Aggregator statement CSV calculates cap overcharge (50) + unexplained shortfall (20) = 70, saves D1 batch, and advances ETag',
  JSON.stringify({ dry: aggDry1.status, b1, apply: aggApply1.status, etagDiff: etagAfterAgg !== etagBeforeAgg, cnt: (snapAfterAgg.json?.aggregatorStatements || []).length })
);

// Replace protection (409 without replaceExisting, warning in dryRun, 200 with replaceExisting) + 2,000-row >=100KB payload + semicolon decimals + reversal + stray quotes
const updatedStdCsv = [
  'Period,Platform,Store,Gross Sales,Base Commission,Promo Co-Funding,Net Payout',
  '2026-09,Aggregator A,North Plaza,1200,260,40,900',
].join('\n');
const updatedStdB64 = Buffer.from(updatedStdCsv, 'utf8').toString('base64');
const replaceDry = await callApi('client/tenant_alpha/aggregators', {
  method: 'POST',
  body: { fileName: 'std_agg_v2.csv', fileBase64: updatedStdB64, dryRun: true },
  headers: admMutHeaders,
});
const replaceConflict409 = await callApi('client/tenant_alpha/aggregators', {
  method: 'POST',
  body: { fileName: 'std_agg_v2.csv', fileBase64: updatedStdB64, dryRun: false },
  headers: admMutHeaders,
});
const replaceOk200 = await callApi('client/tenant_alpha/aggregators', {
  method: 'POST',
  body: { fileName: 'std_agg_v2.csv', fileBase64: updatedStdB64, replaceExisting: true, dryRun: false },
  headers: admMutHeaders,
});
check(
  replaceDry.status === 200 && replaceDry.json?.willReplace === true && (replaceDry.json?.conflicts || []).length === 1
    && replaceConflict409.status === 409 && replaceConflict409.json?.code === 'replace_required'
    && replaceOk200.status === 200,
  'Second statement for same entity/period/platform flags conflict on dryRun, blocks silent overwrite with 409 replace_required, and succeeds with replaceExisting: true',
  JSON.stringify({ dryWill: replaceDry.json?.willReplace, c409: replaceConflict409.status, code: replaceConflict409.json?.code, ok200: replaceOk200.status })
);

const semiRevCsv = [
  'Period;Platform;Store;Notes;Gross Sales;Base Commission;Net Payout',
  '2026-09;Aggregator B;South Harbor;12" Kiosk Order;1000,50;250,25;750,25',
  '2026-09;Aggregator B;South Harbor;Reversal Credit;0;-25,00;25,00',
].join('\n');
const semiRevRes = await callApi('client/tenant_alpha/aggregators', {
  method: 'POST',
  body: { fileName: 'semi_fr.csv', fileBase64: Buffer.from(semiRevCsv, 'utf8').toString('base64'), dryRun: true },
  headers: admMutHeaders,
});
const semiSum = semiRevRes.json?.batches?.[0]?.summary || {};
check(
  semiRevRes.status === 200
    && semiSum.grossSales === 1000.5
    && semiSum.baseCommission === 225.25
    && semiSum.netPayout === 775.25
    && semiRevRes.json?.summary?.parsedLineCount === 2,
  'Semicolon CSV parses decimal commas (1000,50 -> 1000.5), ignores unquoted stray quote, and nets reversal credit (-25)',
  JSON.stringify({ st: semiRevRes.status, semiSum, lines: semiRevRes.json?.summary?.parsedLineCount })
);

const bigRows = ['Period,Platform,Store,OrderRef,Gross Sales,Base Commission,Net Payout'];
for (let i = 0; i < 2000; i += 1) {
  bigRows.push(`2026-08,Aggregator A,North Plaza,ORD-${String(i + 1).padStart(6, '0')}-DETAIL-REF,10,2,8`);
}
const bigCsv = bigRows.join('\n');
const bigRes = await callApi('client/tenant_alpha/aggregators', {
  method: 'POST',
  body: { fileName: 'big_2000.csv', fileBase64: Buffer.from(bigCsv, 'utf8').toString('base64'), dryRun: true },
  headers: admMutHeaders,
});
check(
  Buffer.byteLength(bigCsv, 'utf8') >= 100000
    && bigRes.status === 200
    && bigRes.json?.summary?.parsedLineCount === 2000,
  'Router accepts >=100 KB (2,000-row) aggregator statement upload (not capped by 64 KB branch)',
  JSON.stringify({ rawBytes: Buffer.byteLength(bigCsv, 'utf8'), st: bigRes.status, lines: bigRes.json?.summary?.parsedLineCount })
);

const customAggCsv = [
  'loc_code,mth,gmv_val,fee_cut',
  'North Plaza,2026-09,500,110',
].join('\n');
const customAggB64 = Buffer.from(customAggCsv, 'utf8').toString('base64');
const aggNeedMap = await callApi('client/tenant_alpha/aggregators', {
  method: 'POST',
  body: { fileName: 'custom_partner.csv', fileBase64: customAggB64, dryRun: true },
  headers: admMutHeaders,
});
const aggApplyMapped = await callApi('client/tenant_alpha/aggregators', {
  method: 'POST',
  body: {
    fileName: 'custom_partner.csv',
    fileBase64: customAggB64,
    defaultPlatform: 'Partner X',
    saveMapping: true,
    columnMap: { store: 'loc_code', period: 'mth', gross_sales: 'gmv_val', base_commission: 'fee_cut' },
    dryRun: false,
  },
  headers: admMutHeaders,
});
const aggAutoMapped2 = await callApi('client/tenant_alpha/aggregators', {
  method: 'POST',
  body: {
    fileName: 'custom_partner_2.csv',
    fileBase64: customAggB64,
    defaultPlatform: 'Partner X',
    columnMap: null,
    dryRun: true,
  },
  headers: admMutHeaders,
});
check(
  aggNeedMap.status === 200
    && aggNeedMap.json?.needsMapping === true
    && aggApplyMapped.status === 200
    && (aggApplyMapped.json?.mappings || []).length >= 1
    && aggAutoMapped2.status === 200
    && aggAutoMapped2.json?.needsMapping === false
    && (aggAutoMapped2.json?.batches || []).length === 1,
  'Unfamiliar aggregator headers prompt column mapping once, persist mapping in D1, and auto-map future uploads',
  JSON.stringify({ need: aggNeedMap.json?.needsMapping, mCnt: (aggApplyMapped.json?.mappings || []).length, auto2: aggAutoMapped2.json?.needsMapping })
);

const vwLoginAgg = await callApi('client/tenant_alpha/auth/login', {
  method: 'POST',
  body: { email: 'viewer@alpha.test', pin: '4321' },
  headers: { 'CF-Connecting-IP': '10.20.30.99' },
});
const vwAggCk = extractCookie(vwLoginAgg.headers.get('Set-Cookie'), 'isabi_client_sess_');
const vwAggPost = await callApi('client/tenant_alpha/aggregators', {
  method: 'POST',
  body: { fileName: 'std_agg.csv', fileBase64: stdAggB64, dryRun: true },
  headers: { Cookie: `${vwAggCk.name}=${vwAggCk.value}`, Origin: 'https://isabisystems.com' },
});
const vwAggDel = await callApi('client/tenant_alpha/aggregators?id=alpha_north::2026-09::aggregator_a', {
  method: 'DELETE',
  headers: { Cookie: `${vwAggCk.name}=${vwAggCk.value}`, Origin: 'https://isabisystems.com' },
});
const southCsv = [
  'Period,Platform,Store,Gross Sales,Base Commission',
  '2026-09,Aggregator B,South Harbor,800,200',
].join('\n');
const southB64 = Buffer.from(southCsv, 'utf8').toString('base64');
const scopedPostSouth = await callApi('client/tenant_alpha/aggregators', {
  method: 'POST',
  body: { fileName: 'south.csv', fileBase64: southB64, dryRun: true },
  headers: { Cookie: `${leadCk1.name}=${leadCk1.value}`, Origin: 'https://isabisystems.com' },
});
const scopedDelAll = await callApi('client/tenant_alpha/aggregators?all=1', {
  method: 'DELETE',
  headers: { Cookie: `${leadCk1.name}=${leadCk1.value}`, Origin: 'https://isabisystems.com' },
});
const scopedGet = await callApi('client/tenant_alpha/aggregators', {
  headers: { Cookie: `${leadCk1.name}=${leadCk1.value}` },
});
const crossTenantAgg = await callApi('client/tenant_beta/aggregators', {
  headers: { Cookie: `isabi_client_sess=${admAggCk.value}` },
});
const demoAgg = await callApi('client/tenant_alpha/aggregators', {
  headers: { Cookie: `${admAggCk.name}=${admAggCk.value}`, 'X-ISABI-Demo': '1' },
});
const delAgg1 = await callApi('client/tenant_alpha/aggregators?id=alpha_north::2026-09::aggregator_a', {
  method: 'DELETE',
  headers: admMutHeaders,
});
check(
  vwAggPost.status === 403
    && vwAggDel.status === 403
    && scopedPostSouth.status === 403
    && scopedDelAll.status === 403
    && scopedGet.status === 200
    && (scopedGet.json?.statements || []).every(s => s.entity_key === 'alpha_north')
    && crossTenantAgg.status === 403
    && demoAgg.status === 401
    && delAgg1.status === 200
    && !(delAgg1.json?.statements || []).some(s => s.id === 'alpha_north::2026-09::aggregator_a'),
  'Aggregator endpoints enforce Viewer 403, scoped entity 403, cross-tenant 403, Demo 401, and single-batch DELETE',
  JSON.stringify({ vwPost: vwAggPost.status, vwDel: vwAggDel.status, scSouth: scopedPostSouth.status, scAll: scopedDelAll.status, cross: crossTenantAgg.status, demo: demoAgg.status, del: delAgg1.status })
);

// Aggregator claims lifecycle: POST /aggregators/claims (fail-closed CSRF, Viewer 403, scoped Executive 403,
// cross-tenant 403, unknown statement 404, status and settlement validation, claim state in GETs, delete cascades)
const CLAIM_N = 'alpha_north::2026-09::aggregator_a'; // 1000 gross, 25% vs 20% cap + 20 payout gap = 70.00 ALP (2 dp)
const CLAIM_S = 'alpha_south::2026-09::aggregator_b'; // 1000 gross, 30% vs 22% cap = 80.000 BET (3 dp)
const admCkHdr = { Cookie: `${admAggCk.name}=${admAggCk.value}` };
const claimNorthUp = await callApi('client/tenant_alpha/aggregators', {
  method: 'POST',
  body: { fileName: 'std_agg.csv', fileBase64: stdAggB64, replaceExisting: true, dryRun: false },
  headers: admMutHeaders,
});
const claimSouthUp = await callApi('client/tenant_alpha/aggregators', {
  method: 'POST',
  body: { fileName: 'south_claim.csv', fileBase64: Buffer.from('Period,Platform,Store,Gross Sales,Base Commission\n2026-09,Aggregator B,South Harbor,1000,300', 'utf8').toString('base64'), replaceExisting: true, dryRun: false },
  headers: admMutHeaders,
});
const claimPost = (headers, body) => callApi('client/tenant_alpha/aggregators/claims', { method: 'POST', body, headers });
const snapBeforeClaims = await callApi('client/tenant_alpha/snapshot', { headers: admCkHdr });
const getBeforeClaims = await callApi('client/tenant_alpha/aggregators', { headers: admCkHdr });
const stmtById = (res, id) => (res.json?.statements || res.json?.aggregatorStatements || []).find(s => s.id === id) || null;
const okOrigin = { Origin: 'https://isabisystems.com' };
const cEvil = await claimPost({ ...admCkHdr, Origin: 'https://evil.example' }, { statementId: CLAIM_N, status: 'submitted' });
const cViewer = await claimPost({ Cookie: `${vwAggCk.name}=${vwAggCk.value}`, ...okOrigin }, { statementId: CLAIM_N, status: 'submitted' });
const cScopedSouth = await claimPost({ Cookie: `${leadCk1.name}=${leadCk1.value}`, ...okOrigin }, { statementId: CLAIM_S, status: 'submitted' });
const cCross = await callApi('client/tenant_beta/aggregators/claims', {
  method: 'POST',
  body: { statementId: CLAIM_N, status: 'submitted' },
  headers: { Cookie: `isabi_client_sess=${admAggCk.value}`, ...okOrigin },
});
const cDemo = await claimPost({ ...admMutHeaders, 'X-ISABI-Demo': '1' }, { statementId: CLAIM_N, status: 'submitted' });
const cGet = await callApi('client/tenant_alpha/aggregators/claims', { headers: admCkHdr });
const cUnknown = await claimPost(admMutHeaders, { statementId: 'alpha_north::2026-01::nobody', status: 'submitted' });
const cNoId = await claimPost(admMutHeaders, { status: 'submitted' });
const cBadStatus = await claimPost(admMutHeaders, { statementId: CLAIM_N, status: 'paid' });
const cNoRef = await claimPost(admMutHeaders, { statementId: CLAIM_N, status: 'credit_note_received', settledAmount: 50 });
const cZero = await claimPost(admMutHeaders, { statementId: CLAIM_N, status: 'credit_note_received', settledAmount: 0, creditNoteRef: 'CN-1' });
const cNeg = await claimPost(admMutHeaders, { statementId: CLAIM_N, status: 'credit_note_received', settledAmount: -5, creditNoteRef: 'CN-1' });
const cText = await claimPost(admMutHeaders, { statementId: CLAIM_N, status: 'credit_note_received', settledAmount: 'abc', creditNoteRef: 'CN-1' });
const cBool = await claimPost(admMutHeaders, { statementId: CLAIM_N, status: 'credit_note_received', settledAmount: true, creditNoteRef: 'CN-1' });
const infReq = new Request('https://isabisystems.com/app/api/client/tenant_alpha/aggregators/claims', {
  method: 'POST',
  headers: { ...admMutHeaders, 'CF-Connecting-IP': '10.20.30.40', 'Content-Type': 'application/json' },
  body: `{"statementId":"${CLAIM_N}","status":"credit_note_received","settledAmount":1e400,"creditNoteRef":"CN-1"}`,
});
const cInfRes = await onApiRequest({ request: infReq, env, params: { route: ['client', 'tenant_alpha', 'aggregators', 'claims'] } });
const cInfJson = await cInfRes.json().catch(() => ({}));
const cOver = await claimPost(admMutHeaders, { statementId: CLAIM_N, status: 'credit_note_received', settledAmount: 70.02, creditNoteRef: 'CN-1' });
const cScopedNorth = await claimPost({ Cookie: `${leadCk1.name}=${leadCk1.value}`, ...okOrigin }, { statementId: CLAIM_N, status: 'submitted' });
const cEdgeMinor = await claimPost(admMutHeaders, { statementId: CLAIM_N, status: 'credit_note_received', settledAmount: '70.01', creditNoteRef: '=CN-2026-0917', note: 'Full settlement' });
const cSouthOver = await claimPost(admMutHeaders, { statementId: CLAIM_S, status: 'credit_note_received', settledAmount: 80.002, creditNoteRef: 'CN-S-1' });
const cSouthPartial = await claimPost(admMutHeaders, { statementId: CLAIM_S, status: 'credit_note_received', settledAmount: 50.5, creditNoteRef: 'CN-S-1' });
const cNorthWriteOff = await claimPost(admMutHeaders, { statementId: CLAIM_N, status: 'written_off', note: 'Platform refused the dispute' });
const snapAfterClaims = await callApi('client/tenant_alpha/snapshot', { headers: admCkHdr });
const scopedAfterClaims = await callApi('client/tenant_alpha/aggregators', { headers: { Cookie: `${leadCk1.name}=${leadCk1.value}` } });
const nAfter = stmtById(snapAfterClaims, CLAIM_N)?.claim || {};
const sAfter = stmtById(snapAfterClaims, CLAIM_S)?.claim || {};
const errCode = (r) => r.json?.code || '';
check(
  claimNorthUp.status === 200 && claimSouthUp.status === 200
    && stmtById(getBeforeClaims, CLAIM_N) && stmtById(getBeforeClaims, CLAIM_N).claim === null
    && stmtById(getBeforeClaims, CLAIM_S) && stmtById(getBeforeClaims, CLAIM_S).claim === null
    && cEvil.status === 403 && cViewer.status === 403 && cScopedSouth.status === 403
    && cCross.status === 403 && cDemo.status === 401 && cGet.status === 405
    && cUnknown.status === 404 && cNoId.status === 400,
  'POST /aggregators/claims: unchanged batches read as Open Claim (claim null); cross-origin 403, Viewer 403, scoped Executive on a sibling entity 403, cross-tenant 403, Demo 401, GET 405, unknown statement 404, missing id 400',
  JSON.stringify({ up: [claimNorthUp.status, claimSouthUp.status], evil: cEvil.status, vw: cViewer.status, scS: cScopedSouth.status, cross: cCross.status, demo: cDemo.status, get: cGet.status, unk: cUnknown.status, noId: cNoId.status })
);
check(
  cBadStatus.status === 400 && errCode(cBadStatus) === 'invalid_status'
    && cNoRef.status === 422 && errCode(cNoRef) === 'credit_note_ref_required'
    && [cZero, cNeg, cText, cBool].every(r => r.status === 422 && errCode(r) === 'invalid_settled_amount')
    && cInfRes.status === 422 && cInfJson.code === 'invalid_settled_amount'
    && cOver.status === 422 && errCode(cOver) === 'settled_exceeds_claim'
    && cSouthOver.status === 422 && errCode(cSouthOver) === 'settled_exceeds_claim'
    && cScopedNorth.status === 200 && cScopedNorth.json?.claim?.status === 'submitted'
    && cEdgeMinor.status === 200 && cEdgeMinor.json?.claimAmount === 70 && cEdgeMinor.json?.claim?.settledAmount === 70
    && (cEdgeMinor.json?.claim?.history || []).slice(-1)[0]?.settledAmount === 70
    && cEdgeMinor.json?.claim?.creditNoteRef === 'CN-2026-0917'
    && cSouthPartial.status === 200 && cSouthPartial.json?.claimAmount === 80 && cSouthPartial.json?.claim?.settledAmount === 50.5,
  'Claim validation: unknown status 400; Credit Note Received needs a reference and a settled amount above 0 (0, negative, text, boolean, 1e400 rejected 422) and at most the claim + 1 minor unit (70.01 of 70.00 ALP accepted but stored and logged as 70.00, 70.02 and 80.002 of 80.000 BET rejected); partial settlement accepted; formula prefix stripped from the reference',
  JSON.stringify({ bad: cBadStatus.status, noRef: errCode(cNoRef), zero: cZero.status, neg: cNeg.status, txt: cText.status, bool: cBool.status, inf: cInfRes.status, over: errCode(cOver), sOver: errCode(cSouthOver), scN: cScopedNorth.status, edge: cEdgeMinor.json?.claim, sPart: cSouthPartial.json?.claim?.settledAmount })
);
check(
  cNorthWriteOff.status === 200
    && nAfter.status === 'written_off' && nAfter.settledAmount === 0 && nAfter.creditNoteRef === '' && nAfter.note === 'Platform refused the dispute'
    && Array.isArray(nAfter.history) && nAfter.history.length === 3
    && nAfter.history.map(h => h.to).join(',') === 'submitted,credit_note_received,written_off'
    && nAfter.history[0].from === 'open_claim' && nAfter.history[2].from === 'credit_note_received'
    && sAfter.status === 'credit_note_received' && sAfter.currency === 'BET' && sAfter.entityKey === 'alpha_south'
    && (snapAfterClaims.headers.get('ETag') || '') !== (snapBeforeClaims.headers.get('ETag') || '')
    && scopedAfterClaims.status === 200
    && (scopedAfterClaims.json?.statements || []).every(s => s.entity_key === 'alpha_north')
    && !scopedAfterClaims.text.includes('CN-S-1'),
  'Claim state rides on every statement in GET /snapshot and GET /aggregators (status, settlement, reference, note, transition history), advances the snapshot ETag, and a scoped seat never sees a sibling entity claim',
  JSON.stringify({ wo: cNorthWriteOff.status, nAfter: { st: nAfter.status, h: (nAfter.history || []).length }, s: sAfter.status, etagMoved: (snapAfterClaims.headers.get('ETag') || '') !== (snapBeforeClaims.headers.get('ETag') || '') })
);

// Parity: the Edge and server.py validators answer the same cases the same way
const claimCases = [
  [{ status: 'submitted' }, 70, 2],
  [{ status: 'written_off', note: 'x' }, 70, 2],
  [{ status: 'Paid' }, 70, 2],
  [{ status: 'submitted' }, 0, 2],
  [{ status: 'credit_note_received', settledAmount: 70.01, creditNoteRef: 'A' }, 70, 2],
  [{ status: 'credit_note_received', settledAmount: 70.011, creditNoteRef: 'A' }, 70, 2],
  [{ status: 'credit_note_received', settledAmount: 70.02, creditNoteRef: 'A' }, 70, 2],
  [{ status: 'credit_note_received', settledAmount: 80.001, creditNoteRef: 'B' }, 80, 3],
  [{ status: 'credit_note_received', settledAmount: 80.002, creditNoteRef: 'B' }, 80, 3],
  [{ status: 'credit_note_received', settledAmount: '12.5', creditNoteRef: ' B ' }, 80, 3],
  [{ status: 'credit_note_received', settledAmount: 0.0004, creditNoteRef: 'B' }, 80, 3],
  [{ status: 'credit_note_received', settledAmount: 10, creditNoteRef: 12 }, 80, 3],
  [{ status: 'credit_note_received', settledAmount: '1e3', creditNoteRef: 'B' }, 80, 3],
  [{ status: ['submitted'] }, 80, 3],
  [{ status: 'credit_note_received', settledAmount: '٢٥٠', creditNoteRef: 'B' }, 80, 3],
  [{ status: 'credit_note_received', settledAmount: 1e308, creditNoteRef: 'B' }, 80, 3],
  [{ status: 'credit_note_received', settledAmount: ' 12.5', creditNoteRef: 'B' }, 80, 3],
];
const edgeClaimOut = claimCases.map(([b, amt, dec]) => {
  const r = validateAggregatorClaimUpdate(b, { claimAmount: amt, decimals: dec });
  return r.ok ? { ok: true, v: r.value } : { ok: false, code: r.code, status: r.status };
});
// Parity is a real comparison or a failure: without the isabi-app source (server.py) this check fails, never passes
let claimParityOk = false;
let claimParityDetail = 'NOT COMPARED: isabi-app source with server.py not found (set ISABI_APP_SRC)';
if (APP_SRC && fs.existsSync(path.join(APP_SRC, 'server.py'))) {
  const pyBin = ['C:\\Users\\hbdei\\.local\\python312\\python.exe', 'C:\\Python314\\python.exe', 'python'].find(p => p === 'python' || fs.existsSync(p));
  const pyClaimOut = JSON.parse(execFileSync(pyBin, ['-c', `
import json, sys
sys.path.insert(0, r'${APP_SRC}')
import server as S
out = []
for b, amt, dec in json.loads(sys.argv[1]):
    r = S.MfgHandler._validate_aggregator_claim_update(b, amt, dec)
    out.append({"ok": True, "v": r["value"]} if r.get("ok") else {"ok": False, "code": r.get("code"), "status": r.get("status")})
print(json.dumps(out))
`, JSON.stringify(claimCases)], { encoding: 'utf8' }));
  const norm = (o) => JSON.stringify(o.ok ? { ok: true, v: Object.fromEntries(Object.keys(o.v).sort().map(k => [k, o.v[k]])) } : o);
  claimParityOk = pyClaimOut.length === edgeClaimOut.length && pyClaimOut.every((o, i) => norm(o) === norm(edgeClaimOut[i]));
  claimParityDetail = claimParityOk ? `${pyClaimOut.length} cases` : JSON.stringify({ py: pyClaimOut, edge: edgeClaimOut });
}
check(
  claimParityOk
    && edgeClaimOut[4].ok && edgeClaimOut[4].v.settledAmount === 70
    && edgeClaimOut[5].ok && edgeClaimOut[5].v.settledAmount === 70
    && !edgeClaimOut[6].ok && edgeClaimOut[7].ok && edgeClaimOut[7].v.settledAmount === 80 && !edgeClaimOut[8].ok
    && edgeClaimOut[9].ok && edgeClaimOut[9].v.settledAmount === 12.5 && edgeClaimOut[9].v.creditNoteRef === 'B'
    && !edgeClaimOut[10].ok && !edgeClaimOut[11].ok && !edgeClaimOut[12].ok && edgeClaimOut[3].code === 'no_recoverable_claim'
    && edgeClaimOut[13].code === 'invalid_status' && edgeClaimOut[14].code === 'invalid_settled_amount' && edgeClaimOut[15].code === 'settled_exceeds_claim'
    && edgeClaimOut[16].code === 'invalid_settled_amount',
  'Claim validator parity: Edge and server.py agree on status (string only), minor-unit ceiling with the stored settlement capped at the claim, ASCII-digit string amounts, sub-minor and overflowing amounts, non-string references and zero-claim batches',
  claimParityDetail
);

// Deleting a statement deletes its claim row; clearing all statements deletes every claim row of the tenant
const claimRowCount = (id) => d1.db.prepare('SELECT COUNT(*) AS n FROM client_aggregator_claims WHERE tenant_slug = ? AND (? = \'\' OR statement_id = ?)').get('tenant_alpha', id, id).n;
const claimRowsBeforeDel = claimRowCount('');
const delSouthStmt = await callApi(`client/tenant_alpha/aggregators?id=${encodeURIComponent(CLAIM_S)}`, { method: 'DELETE', headers: admMutHeaders });
const southRowsAfterDel = claimRowCount(CLAIM_S);
const northRowsAfterDel = claimRowCount(CLAIM_N);
const reupSouth = await callApi('client/tenant_alpha/aggregators', {
  method: 'POST',
  body: { fileName: 'south_claim.csv', fileBase64: Buffer.from('Period,Platform,Store,Gross Sales,Base Commission\n2026-09,Aggregator B,South Harbor,1000,300', 'utf8').toString('base64'), replaceExisting: true, dryRun: false },
  headers: admMutHeaders,
});
const reupSouthClaim = stmtById(reupSouth, CLAIM_S);

// Optimistic concurrency: expectedUpdatedAt must match the row the caller read ('' before any row exists)
const occFirst = await claimPost(admMutHeaders, { statementId: CLAIM_S, status: 'submitted', expectedUpdatedAt: '' });
const occStale = await claimPost(admMutHeaders, { statementId: CLAIM_S, status: 'written_off', expectedUpdatedAt: '2000-01-01T00:00:00.000Z' });
const occEmptyOnRow = await claimPost(admMutHeaders, { statementId: CLAIM_S, status: 'written_off', expectedUpdatedAt: '' });
const occFresh = await claimPost(admMutHeaders, { statementId: CLAIM_S, status: 'written_off', note: 'Dispute closed', expectedUpdatedAt: occFirst.json?.claim?.updatedAt || 'x' });
const occAfter = stmtById(occFresh, CLAIM_S)?.claim || {};
check(
  occFirst.status === 200
    && occStale.status === 409 && occStale.json?.code === 'claim_conflict' && stmtById(occStale, CLAIM_S)?.claim?.status === 'submitted'
    && occEmptyOnRow.status === 409 && occEmptyOnRow.json?.code === 'claim_conflict'
    && occFresh.status === 200 && occAfter.status === 'written_off'
    && (occAfter.history || []).map(h => h.to).join(',') === 'submitted,written_off',
  'Claim writes are optimistic: a stale or missing expectedUpdatedAt answers 409 claim_conflict with the latest statements and leaves the row and its history untouched',
  JSON.stringify({ first: occFirst.status, stale: occStale.status, empty: occEmptyOnRow.status, fresh: occFresh.status, hist: (occAfter.history || []).length })
);

// Replacing a batch with a different file restarts its claim; an identical re-upload keeps it
const sameSouth = await callApi('client/tenant_alpha/aggregators', {
  method: 'POST',
  body: { fileName: 'south_claim.csv', fileBase64: Buffer.from('Period,Platform,Store,Gross Sales,Base Commission\n2026-09,Aggregator B,South Harbor,1000,300', 'utf8').toString('base64'), replaceExisting: true, dryRun: false },
  headers: admMutHeaders,
});
const sRowsAfterSame = claimRowCount(CLAIM_S);
const northReplaced = await callApi('client/tenant_alpha/aggregators', {
  method: 'POST',
  body: { fileName: 'std_agg_v2.csv', fileBase64: updatedStdB64, replaceExisting: true, dryRun: false },
  headers: admMutHeaders,
});
const nRowsAfterReplace = claimRowCount(CLAIM_N);
// One file carrying both batches: only the batch whose claim changes (South 80.000 to 100.000 BET) restarts; North
// (20.00 ALP before and after) keeps its status and history although the whole file hash changed
const northResubmit = await claimPost(admMutHeaders, { statementId: CLAIM_N, status: 'submitted', expectedUpdatedAt: '' });
const twoBatchCsv = [
  'Period,Platform,Store,Gross Sales,Base Commission,Promo Co-Funding,Net Payout',
  '2026-09,Aggregator A,North Plaza,1200,260,40,900',
  '2026-09,Aggregator B,South Harbor,1000,320,,',
].join('\n');
const twoBatchUp = await callApi('client/tenant_alpha/aggregators', {
  method: 'POST',
  body: { fileName: 'both_entities.csv', fileBase64: Buffer.from(twoBatchCsv, 'utf8').toString('base64'), replaceExisting: true, dryRun: false },
  headers: admMutHeaders,
});
const nAfterTwo = stmtById(twoBatchUp, CLAIM_N);
const sAfterTwo = stmtById(twoBatchUp, CLAIM_S);
check(
  sameSouth.status === 200 && stmtById(sameSouth, CLAIM_S)?.claim?.status === 'written_off' && sRowsAfterSame === 1
    && northReplaced.status === 200 && stmtById(northReplaced, CLAIM_N) && stmtById(northReplaced, CLAIM_N).claim === null
    && nRowsAfterReplace === 0
    && northResubmit.status === 200
    && twoBatchUp.status === 200 && nAfterTwo?.summary?.recoverableClaim === 20 && sAfterTwo?.summary?.recoverableClaim === 100
    && nAfterTwo?.claim?.status === 'submitted' && sAfterTwo && sAfterTwo.claim === null
    && claimRowCount(CLAIM_N) === 1 && claimRowCount(CLAIM_S) === 0,
  'Replacing statements resets only batches whose recoverable claim changed (a two-batch file keeps the unchanged batch claim); re-uploading the identical file keeps every claim',
  JSON.stringify({ same: sameSouth.status, nReplaced: northReplaced.status, two: twoBatchUp.status, nClaim: nAfterTwo?.claim?.status, sClaim: sAfterTwo?.claim, nAmt: nAfterTwo?.summary?.recoverableClaim, sAmt: sAfterTwo?.summary?.recoverableClaim })
);

// Race: the claim row is deleted (statement replaced or removed) between the handler's read and its write; the guarded
// write must not resurrect it
const origD1Prepare = d1.prepare.bind(d1);
d1.prepare = (sql) => {
  if (/^\s*INSERT INTO client_aggregator_claims/.test(sql)) {
    d1.db.prepare("DELETE FROM client_aggregator_claims WHERE tenant_slug = 'tenant_alpha' AND statement_id = ?").run(CLAIM_N);
  }
  return origD1Prepare(sql);
};
const raceRes = await claimPost(admMutHeaders, { statementId: CLAIM_N, status: 'written_off', expectedUpdatedAt: nAfterTwo?.claim?.updatedAt || '' });
d1.prepare = origD1Prepare;
// Race: the same file bytes are re-mapped between the read and the write (sha256 unchanged, claim figures changed)
d1.prepare = (sql) => {
  if (/^\s*INSERT INTO client_aggregator_claims/.test(sql)) {
    d1.db.prepare("UPDATE client_aggregator_statements SET summary_json = '{\"recoverableClaim\":1}' WHERE tenant_slug = 'tenant_alpha' AND id = ?").run(CLAIM_S);
  }
  return origD1Prepare(sql);
};
const raceSummaryRes = await claimPost(admMutHeaders, { statementId: CLAIM_S, status: 'credit_note_received', settledAmount: 100, creditNoteRef: 'CN-RACE', expectedUpdatedAt: '' });
d1.prepare = origD1Prepare;
check(
  raceRes.status === 409 && raceRes.json?.code === 'claim_conflict' && claimRowCount(CLAIM_N) === 0
    && raceSummaryRes.status === 409 && raceSummaryRes.json?.code === 'claim_conflict' && claimRowCount(CLAIM_S) === 0,
  'Guarded claim write: a row deleted between read and write is not recreated, and a statement re-mapped in between (same hash, new figures) is not settled against the old claim (409, 0 rows)',
  JSON.stringify({ st: raceRes.status, rows: claimRowCount(CLAIM_N), sumSt: raceSummaryRes.status, sRows: claimRowCount(CLAIM_S) })
);
const delAllStmts = await callApi('client/tenant_alpha/aggregators?all=1', { method: 'DELETE', headers: admMutHeaders });
const claimRowsAfterAll = claimRowCount('');
const claimAfterAll = await claimPost(admMutHeaders, { statementId: CLAIM_N, status: 'submitted' });
check(
  claimRowsBeforeDel === 2
    && delSouthStmt.status === 200 && southRowsAfterDel === 0 && northRowsAfterDel === 1
    && reupSouth.status === 200 && reupSouthClaim && reupSouthClaim.claim === null
    && delAllStmts.status === 200 && claimRowsAfterAll === 0
    && claimAfterAll.status === 404,
  'Statement DELETE removes its claim row (a re-upload starts again as Open Claim); DELETE ?all=1 removes every claim row of the tenant; a claim for a removed statement is 404',
  JSON.stringify({ before: claimRowsBeforeDel, delS: delSouthStmt.status, sRows: southRowsAfterDel, nRows: northRowsAfterDel, reup: reupSouthClaim && reupSouthClaim.claim, all: claimRowsAfterAll, after: claimAfterAll.status })
);

const semi3DecCsv = [
  'Period;Platform;Store;Gross Sales;Base Commission;Net Payout',
  '2026-09;Aggregator B;South Harbor;4000,000;850,750;3149,250',
].join('\n');
const semi3DecRes = await callApi('client/tenant_alpha/aggregators', {
  method: 'POST',
  body: { fileName: 'semi_3dec.csv', fileBase64: Buffer.from(semi3DecCsv, 'utf8').toString('base64'), dryRun: true },
  headers: admMutHeaders,
});
const semi3Sum = semi3DecRes.json?.batches?.[0]?.summary || {};

const tplBlankSubCsv = [
  'Entity Key,Period,Platform,Site ID,Store,Orders,Gross Sales,Base Commission,Promo Co-Funding,CPC / Ads,Refunds & Penalties,VAT on Fees,Other Fees,Net Payout',
  'alpha_north,2026-09,Aggregator A,tenant_alpha_s1,North Plaza,100,1000,200,0,-1.1368683772161603E-13,0,0,0,',
  'alpha_north,2026-09,Aggregator A,tenant_alpha_s1,North Plaza Subtotal,100,1000,200,0,0,0,0,0,',
  'alpha_south,2026-09,Aggregator B,tenant_alpha_s2,South Harbor,0,0,0,0,0,0,0,0,',
].join('\n');
const tplBlankSubRes = await callApi('client/tenant_alpha/aggregators', {
  method: 'POST',
  body: { fileName: 'tpl_roundtrip.csv', fileBase64: Buffer.from(tplBlankSubCsv, 'utf8').toString('base64'), dryRun: true },
  headers: admMutHeaders,
});
const tplSum = tplBlankSubRes.json?.batches?.[0]?.summary || {};

const multiWk1 = 'Period,Platform,Store,Gross Sales,Base Commission,Net Payout\n2026-09,Aggregator A,North Plaza,1000,200,800';
const multiWk2 = 'Period,Platform,Store,Gross Sales,Base Commission,Net Payout\n2026-09,Aggregator A,North Plaza,500,150,';
const multiFilesRes = await callApi('client/tenant_alpha/aggregators', {
  method: 'POST',
  body: {
    files: [
      { fileName: 'wk1.csv', fileBase64: Buffer.from(multiWk1, 'utf8').toString('base64') },
      { fileName: 'wk2.csv', fileBase64: Buffer.from(multiWk2, 'utf8').toString('base64') },
    ],
    dryRun: true,
  },
  headers: admMutHeaders,
});

// Legacy client_workbooks snapshot lacking aggregatorContracts still injects contracts from seed
const seedAlpha = JSON.parse(JSON.stringify(buildSyntheticSeed('tenant_alpha', 'alpha_north', 'alpha_south', 'ALP', 'BET')));
const legacySnap = { ...seedAlpha };
delete legacySnap.aggregatorContracts;
await r2.put('clients/tenant_alpha/legacy.json', JSON.stringify(legacySnap));
d1.db.prepare(
  `INSERT OR REPLACE INTO client_workbooks (tenant_slug, file_name, r2_snapshot_key, r2_xlsx_key, snapshot_json, sha256, row_counts_json, as_of, uploaded_by, uploaded_at)
   VALUES ('tenant_alpha', 'legacy.xlsx', 'clients/tenant_alpha/legacy.json', 'k/legacy.xlsx', ?, 'sha_leg', '{}', '2026-10-31', 'admin@alpha.test', '2026-10-31T00:00:00Z')`
).run(JSON.stringify(legacySnap));
const legacySnapRes = await callApi('client/tenant_alpha/snapshot', { headers: { Cookie: `${admAggCk.name}=${admAggCk.value}` } });
d1.db.prepare("DELETE FROM client_workbooks WHERE tenant_slug = 'tenant_alpha'").run();

// Cross-runtime Edge vs server.py parity check
const canon = (obj) => JSON.stringify(obj && typeof obj === 'object' && !Array.isArray(obj) ? Object.fromEntries(Object.keys(obj).sort().map(k => [k, obj[k]])) : obj);
let pyParityOk = true;
let pyParityDetail = 'skipped (APP_SRC missing)';
if (APP_SRC && fs.existsSync(path.join(APP_SRC, 'server.py'))) {
  const pyBin = ['C:\\Users\\hbdei\\.local\\python312\\python.exe', 'C:\\Python314\\python.exe', 'python'].find(p => p === 'python' || fs.existsSync(p));
  const pyOut = execFileSync(pyBin, ['-c', `
import base64, json, sys
sys.path.insert(0, r'${APP_SRC}')
import server as S
h = S.MfgHandler.__new__(S.MfgHandler)
doc = json.loads(sys.argv[1])
raw = base64.b64decode(sys.argv[2])
res = h._parse_and_reconcile_client_aggregator_statement('semi_fr.csv', raw, doc, ['*'], [], dry_run=True)
print(json.dumps({"summary": res["batches"][0]["summary"], "entities": res["summary"]["entities"]}, sort_keys=True))
`, JSON.stringify(seedAlpha), Buffer.from(semiRevCsv, 'utf8').toString('base64')], { encoding: 'utf8' });
  const pyObj = JSON.parse(pyOut);
  const edgeObj = { summary: semiRevRes.json?.batches?.[0]?.summary, entities: semiRevRes.json?.summary?.entities };
  pyParityOk = canon(pyObj.summary) === canon(edgeObj.summary)
    && JSON.stringify(pyObj.entities) === JSON.stringify(edgeObj.entities);
  pyParityDetail = JSON.stringify({ py: pyObj.summary, edge: edgeObj.summary });
}

check(
  semi3DecRes.status === 200 && semi3Sum.grossSales === 4000 && semi3Sum.baseCommission === 850.75
    && tplBlankSubRes.status === 200 && tplBlankSubRes.json?.summary?.statementCount === 1 && tplSum.grossSales === 1000 && tplSum.unexplainedShortfall === 0
    && multiFilesRes.status === 200 && multiFilesRes.json?.batches?.[0]?.summary?.grossSales === 1500 && multiFilesRes.json?.batches?.[0]?.summary?.unexplainedShortfall === 0
    && (legacySnapRes.json?.snapshot?.aggregatorContracts || []).length === 2
    && pyParityOk,
  '3-decimal semicolon CSV, blank-template + subtotal + sci-notation guard, multi-file merge, legacy workbook contract injection, & Edge/server.py parity pass',
  JSON.stringify({ s3: semi3Sum, tpl: tplSum, multi: multiFilesRes.json?.batches?.[0]?.summary, legC: (legacySnapRes.json?.snapshot?.aggregatorContracts || []).length, pyParityDetail })
);

// Multi-tab .xlsx statement upload (ReadMe ignored, Payouts selected) + blank-net reversal credit sign parity
const xlsxAggB64 = buildTestXlsxBase64({
  ReadMe: [['Info'], ['Ignore this tab']],
  Payouts: [
    ['Period', 'Platform', 'Store', 'Gross Sales', 'Base Commission', 'Net Payout'],
    ['2026-09', 'Aggregator A', 'North Plaza', 1000, -230, 770],
    ['2026-09', 'Aggregator A', 'North Plaza', -100, 23, ''],
  ],
});
const xlsxAggDry = await callApi('client/tenant_alpha/aggregators', {
  method: 'POST',
  body: { fileName: 'payouts_sep.xlsx', fileBase64: xlsxAggB64, dryRun: true },
  headers: admMutHeaders,
});
const xlsxAggCommit = await callApi('client/tenant_alpha/aggregators', {
  method: 'POST',
  body: { fileName: 'payouts_sep.xlsx', fileBase64: xlsxAggB64, replaceExisting: true, dryRun: false },
  headers: admMutHeaders,
});
const xlsxSum = xlsxAggDry.json?.batches?.[0]?.summary || {};
let xlsxPyOk = true;
if (APP_SRC && fs.existsSync(path.join(APP_SRC, 'server.py'))) {
  const pyBin = ['C:\\Users\\hbdei\\.local\\python312\\python.exe', 'C:\\Python314\\python.exe', 'python'].find(p => p === 'python' || fs.existsSync(p));
  const pyOutX = execFileSync(pyBin, ['-c', `
import base64, json, sys
sys.path.insert(0, r'${APP_SRC}')
import server as S
h = S.MfgHandler.__new__(S.MfgHandler)
doc = json.loads(sys.argv[1])
raw = base64.b64decode(sys.argv[2])
res = h._parse_and_reconcile_client_aggregator_statement('payouts_sep.xlsx', raw, doc, ['*'], [], dry_run=True)
print(json.dumps({"selectedSheet": res.get("selectedSheet"), "summary": res["batches"][0]["summary"], "entities": res["summary"]["entities"]}, sort_keys=True))
`, JSON.stringify(seedAlpha), xlsxAggB64], { encoding: 'utf8' });
  const pyXObj = JSON.parse(pyOutX);
  xlsxPyOk = pyXObj.selectedSheet === 'Payouts'
    && canon(pyXObj.summary) === canon(xlsxSum)
    && JSON.stringify(pyXObj.entities) === JSON.stringify(xlsxAggDry.json?.summary?.entities);
}
check(
  xlsxAggDry.status === 200
    && xlsxAggDry.json?.selectedSheet === 'Payouts'
    && (xlsxAggDry.json?.batches || []).length === 1
    && xlsxSum.grossSales === 900
    && xlsxSum.baseCommission === 207
    && xlsxSum.netPayout === 693
    && xlsxSum.unexplainedShortfall === 0
    && xlsxAggCommit.status === 200
    && xlsxPyOk,
  'Multi-tab .xlsx upload (skipping ReadMe), negative-fee reversal with blank net_payout (0 gap), & Edge/server.py .xlsx parity pass',
  JSON.stringify({ st: xlsxAggDry.status, sh: xlsxAggDry.json?.selectedSheet, xlsxSum, cSt: xlsxAggCommit.status, xlsxPyOk })
);

// On-demand detail document (GET /client/:tenantSlug/snapshot/detail) & baseline reference tables
d1.db.prepare(
  `INSERT INTO client_users (id, tenant_slug, full_name, email, pin_code, role, allowed_entities, status)
   VALUES ('cu_a_dadm', 'tenant_alpha', 'Alpha Detail Admin', 'detail.admin@alpha.test', ?, 'Admin', '*', 'Active')`
).run(pinHash);
d1.db.prepare(
  `INSERT INTO client_users (id, tenant_slug, full_name, email, pin_code, role, allowed_entities, status)
   VALUES ('cu_a_dexec', 'tenant_alpha', 'Alpha Detail Exec', 'detail.exec@alpha.test', ?, 'Executive', 'alpha_north', 'Active')`
).run(pinHash);
// Each login uses its own client address so the per-address login rate limit exercised above does not apply
const dAdmLogin = await callApi('client/tenant_alpha/auth/login', { method: 'POST', body: { email: 'detail.admin@alpha.test', pin: '4321' }, headers: { 'CF-Connecting-IP': '10.60.0.1' } });
const dExecLogin = await callApi('client/tenant_alpha/auth/login', { method: 'POST', body: { email: 'detail.exec@alpha.test', pin: '4321' }, headers: { 'CF-Connecting-IP': '10.60.0.2' } });
const dBetaLogin = await callApi('client/tenant_beta/auth/login', { method: 'POST', body: { email: 'admin@beta.test', pin: '4321' }, headers: { 'CF-Connecting-IP': '10.60.0.3' } });
const dAdmCk = extractCookie(dAdmLogin.headers.get('Set-Cookie'), 'isabi_client_sess_');
const dExecCk = extractCookie(dExecLogin.headers.get('Set-Cookie'), 'isabi_client_sess_');
const dBetaCk = extractCookie(dBetaLogin.headers.get('Set-Cookie'), 'isabi_client_sess_');
const dAdmHdr = { Cookie: `${dAdmCk.name}=${dAdmCk.value}` };
const dExecHdr = { Cookie: `${dExecCk.name}=${dExecCk.value}` };

const detailMissing = await callApi('client/tenant_alpha/snapshot/detail', { headers: dAdmHdr });
check(dAdmLogin.status === 200 && dExecLogin.status === 200 && detailMissing.status === 404,
  'GET /snapshot/detail answers 404 while the tenant has no detail document',
  `login=${dAdmLogin.status}/${dExecLogin.status}, detail=${detailMissing.status}`);

const alphaDetailDoc = {
  schemaVersion: 1,
  docType: 'detail',
  accountType: 'client',
  tenantSlug: 'tenant_alpha',
  isolatedFromOwnerApp: true,
  lineValueOrder: 'actual,budget,last_year',
  lineCatalog: [
    { entity_key: 'alpha_north', key: 'staff_meals', parent: 'total_staff_cost' },
    { entity_key: 'alpha_south', key: 'staff_meals', parent: 'total_staff_cost' },
  ],
  storeLineMonthly: [
    { entity_key: 'alpha_north', currency: 'ALP', period: '2026-09', site_id: 'tenant_alpha_s1', lines: { sales: [1000, 900, 800] } },
    { entity_key: 'alpha_south', currency: 'BET', period: '2026-09', site_id: 'tenant_alpha_s2', lines: { sales: [2000, null, null] } },
  ],
  accountLinesMonthly: [
    { entity_key: 'alpha_south', currency: 'BET', period: '2026-09', accounts: [{ code: '400001', name: 'Sales', line: 'sales', by_cc: { south: 2000 } }] },
  ],
};
await r2.put('clients/tenant_alpha/detail.json', JSON.stringify(alphaDetailDoc));
const detailAdm = await callApi('client/tenant_alpha/snapshot/detail', { headers: dAdmHdr });
const r2GetSpy = { n: 0 };
const r2GetOrig = r2.get.bind(r2);
r2.get = async (key) => { if (String(key).endsWith('/detail.json')) r2GetSpy.n += 1; return r2GetOrig(key); };
const detailAdm304 = await callApi('client/tenant_alpha/snapshot/detail', { headers: { ...dAdmHdr, 'If-None-Match': detailAdm.headers.get('ETag') || '' } });
const detailGetsOn304 = r2GetSpy.n;
r2.get = r2GetOrig;
const detailStale304 = await callApi('client/tenant_alpha/snapshot/detail', { headers: { ...dAdmHdr, 'If-None-Match': '"cd1-0000000000000000-0000000000"' } });
check(
  detailAdm.status === 200
    && detailAdm.json?.detail?.storeLineMonthly?.length === 2
    && detailAdm.json?.detail?.accountLinesMonthly?.length === 1
    && detailAdm.json?.workbookActive === false
    && /^"cd1-[0-9a-f]{16}-[0-9a-f]{10}"$/.test(detailAdm.headers.get('ETag') || '')
    && detailAdm.headers.get('Cache-Control') === 'private, no-store'
    && detailAdm304.status === 304 && detailAdm304.text === ''
    && detailGetsOn304 === 0
    && detailStale304.status === 200 && detailStale304.headers.get('ETag') === detailAdm.headers.get('ETag'),
  'GET /snapshot/detail returns the whole detail document to an all-entity Admin with a private no-store ETag; a 304 is answered from the object stamp without downloading the document',
  `status=${detailAdm.status}, rows=${detailAdm.json?.detail?.storeLineMonthly?.length}, etag=${detailAdm.headers.get('ETag')}, 304=${detailAdm304.status}`
);
const detailExec = await callApi('client/tenant_alpha/snapshot/detail', { headers: dExecHdr });
const execLines = detailExec.json?.detail?.storeLineMonthly || [];
check(
  detailExec.status === 200
    && execLines.length === 1 && execLines[0].entity_key === 'alpha_north'
    && (detailExec.json?.detail?.accountLinesMonthly || []).length === 0
    && (detailExec.json?.detail?.lineCatalog || []).every(c => c.entity_key === 'alpha_north')
    && detailExec.json?.detail?.lineValueOrder === 'actual,budget,last_year'
    && !detailExec.text.includes('alpha_south') && !detailExec.text.includes('tenant_alpha_s2')
    && detailExec.headers.get('ETag') !== detailAdm.headers.get('ETag'),
  'GET /snapshot/detail scopes every array to the seat entities (0 sibling-entity rows, own ETag)',
  `status=${detailExec.status}, rows=${execLines.length}, leak=${detailExec.text.includes('alpha_south')}`
);
const detailAnon = await callApi('client/tenant_alpha/snapshot/detail');
const detailDemo = await callApi('client/tenant_alpha/snapshot/detail', { headers: { ...dAdmHdr, 'X-ISABI-Demo': '1' } });
const detailCross = await callApi('client/tenant_alpha/snapshot/detail', { headers: { Cookie: `${dBetaCk.name}=${dBetaCk.value}` } });
const detailCrossGeneric = await callApi('client/tenant_alpha/snapshot/detail', { headers: { Cookie: `isabi_client_sess=${dBetaCk.value}` } });
const detailStaff = await callApi('client/tenant_alpha/snapshot/detail', { headers: { Authorization: `Bearer ${STAFF_JWT}` } });
const detailPost = await callApi('client/tenant_alpha/snapshot/detail', { method: 'POST', body: {}, headers: { ...dAdmHdr, Origin: 'https://isabisystems.com' } });
check(
  detailAnon.status === 401 && detailDemo.status === 401
    && [401, 403].includes(detailCross.status) && [401, 403].includes(detailCrossGeneric.status)
    && [401, 403].includes(detailStaff.status)
    && detailPost.status !== 200 && !detailPost.json?.detail,
  'GET /snapshot/detail fails closed for anonymous, Demo, cross-tenant and non-owner staff callers, and accepts GET only',
  `anon=${detailAnon.status}, demo=${detailDemo.status}, cross=${detailCross.status}/${detailCrossGeneric.status}, staff=${detailStaff.status}, post=${detailPost.status}`
);
await r2.put('clients/tenant_alpha/detail.json', JSON.stringify({ ...alphaDetailDoc, tenantSlug: 'tenant_beta' }));
const detailWrongTenant = await callApi('client/tenant_alpha/snapshot/detail', { headers: dAdmHdr });
await r2.put('clients/tenant_alpha/detail.json', JSON.stringify({ ...alphaDetailDoc, docType: 'seed' }));
const detailWrongType = await callApi('client/tenant_alpha/snapshot/detail', { headers: dAdmHdr });
await r2.put('clients/tenant_alpha/detail.json', JSON.stringify({ ...alphaDetailDoc, isolatedFromOwnerApp: false }));
const detailNotIsolated = await callApi('client/tenant_alpha/snapshot/detail', { headers: dAdmHdr });
await r2.put('clients/tenant_alpha/detail.json', JSON.stringify(alphaDetailDoc));
check(
  detailWrongTenant.status === 404 && detailWrongType.status === 404 && detailNotIsolated.status === 404,
  'GET /snapshot/detail refuses a document whose tenant, type or isolation marker does not match (404, no body leak)',
  `tenant=${detailWrongTenant.status}, type=${detailWrongType.status}, isolated=${detailNotIsolated.status}`
);

// Baseline reference tables survive a workbook overlay saved before the baseline carried them
const alphaBaseObj = await r2.get('clients/tenant_alpha/seed.json');
const alphaBaseDoc = JSON.parse(await alphaBaseObj.text());
const refRows = (extra) => [{ entity_key: 'alpha_north', ...extra }, { entity_key: 'alpha_south', ...extra }];
alphaBaseDoc.diagnosticConfig = refRows({ sentinel_thresholds: { staff_cost_pct: { warning: 15.5, critical: 20 } } });
alphaBaseDoc.sourceCoverage = refRows({ doc_key: 'pnl_2026', status: 'loaded', tie_out: { status: 'tied', notes: [] } });
alphaBaseDoc.auditedStatements = refRows({ fiscal_year: 2025 });
await r2.put('clients/tenant_alpha/seed.json', JSON.stringify(alphaBaseDoc));
const reviewDate = '2026-10-01';
const reviewFixtures = { report: ['test.html', '<html>private example</html>'], register: ['test.xlsx', 'PK-synthetic-register'] };
alphaBaseDoc.reviewFiles = {};
alphaBaseDoc.reviewDate = 'unexpected-embedded-date';
alphaBaseDoc.interimReviews = refRows({ cash: 123 });
for (const [kind, [name, data]] of Object.entries(reviewFixtures)) {
  const sha = createHash('sha256').update(data).digest('hex');
  alphaBaseDoc.reviewFiles[kind] = { name, sha, date: reviewDate };
  await r2.put(`clients/tenant_alpha/reviews/${reviewDate}/${sha}/${name}`, data);
}
await r2.put('clients/tenant_alpha/seed.json', JSON.stringify(alphaBaseDoc));
await r2.put('clients/tenant_alpha/detail.json', JSON.stringify({
  ...alphaDetailDoc, reviewFiles: alphaBaseDoc.reviewFiles, reviewDate
}));
const cleanReviewDoc = doc => doc && !('reviewFiles' in doc) && !('reviewDate' in doc);
const setReviewRole = d1.db.prepare("UPDATE client_users SET role = ?, allowed_entities = ? WHERE id = 'cu_a_dexec'");
for (const [role, entities] of [['Admin', 'alpha_north'], ['Viewer', '*'], ['Executive', 'alpha_north']]) {
  setReviewRole.run(role, entities);
  const snapshot = await callApi('client/tenant_alpha/snapshot', { headers: dExecHdr });
  const detail = await callApi('client/tenant_alpha/snapshot/detail', { headers: dExecHdr });
  check(snapshot.json?.reviewDate === '' && cleanReviewDoc(snapshot.json?.snapshot) && cleanReviewDoc(detail.json?.detail)
    && snapshot.json.snapshot.interimReviews.length === (entities === '*' ? 2 : 1),
    `${role} ${entities} receives scoped data without review metadata`);
  for (const kind of Object.keys(reviewFixtures)) {
    const denied = await callApi('client/tenant_alpha/review/' + kind, { headers: dExecHdr });
    check(denied.status === 403 && denied.headers.get('Cache-Control')?.includes('no-store'),
      `${role} ${entities} cannot download ${kind}`);
  }
}
const reviewPreview = await callApi('client/tenant_alpha/workbook', {
  method: 'POST', headers: { ...dAdmHdr, Origin: 'https://isabisystems.com' },
  body: { fileName: 'alpha_oct.xlsx', xlsxBase64: fullOctWorkbookB64, dryRun: true },
});
check(cleanReviewDoc(reviewPreview.json?.previewSnapshot), 'Workbook preview omits private review coordinates', String(reviewPreview.status));
for (const [kind, [name, data]] of Object.entries(reviewFixtures)) {
  const testReview = headers => callApi('client/tenant_alpha/review/' + kind, { headers });
  const result = await testReview(dAdmHdr);
  check(result.status === 200 && result.text === data
    && result.headers.get('Content-Disposition') === `attachment; filename="${name}"`
    && result.headers.get('Cache-Control') === 'private, no-store'
    && result.headers.get('Content-Type') === 'application/octet-stream'
    && result.headers.get('Content-Security-Policy') === "default-src 'none'; sandbox"
    && result.headers.get('X-Content-Type-Options') === 'nosniff'
    && result.headers.get('Cross-Origin-Resource-Policy') === 'same-origin'
    && result.headers.get('X-Robots-Tag') === 'noindex, nofollow'
    && result.headers.get('X-Frame-Options') === 'DENY'
    && result.headers.get('Referrer-Policy') === 'no-referrer',
    `Admin receives verified private ${kind}`, String(result.status));
  const anon = await testReview({});
  check(anon.status === 401 && anon.headers.get('Cache-Control')?.includes('no-store')
    && [401, 403].includes((await testReview({ Cookie: `${dBetaCk.name}=${dBetaCk.value}` })).status),
    `Anonymous and other tenant seats cannot fetch ${kind}`);
  const entry = alphaBaseDoc.reviewFiles[kind];
  const original = entry.sha;
  await r2.delete(`clients/tenant_alpha/reviews/${reviewDate}/${original}/${name}`);
  const missing = await testReview(dAdmHdr);
  check(missing.status === 404 && missing.headers.get('Cache-Control')?.includes('no-store'),
    `${kind} fails closed when missing`);
  for (const [label, invalid] of [['wrong digest', 'different'], ['oversized', 'z'.repeat(5 * 1024 * 1024 + 1)]]) {
    if (label === 'oversized') entry.sha = createHash('sha256').update(invalid).digest('hex');
    await r2.put('clients/tenant_alpha/seed.json', JSON.stringify(alphaBaseDoc));
    await r2.put(`clients/tenant_alpha/reviews/${reviewDate}/${entry.sha}/${name}`, invalid);
    const refused = await testReview(dAdmHdr);
    check(refused.status === 404 && refused.headers.get('Cache-Control')?.includes('no-store'),
      `${kind} rejects ${label}`);
  }
  entry.sha = original;
  await r2.put('clients/tenant_alpha/seed.json', JSON.stringify(alphaBaseDoc));
  await r2.put(`clients/tenant_alpha/reviews/${reviewDate}/${original}/${name}`, data);
}
const staleOverlay = buildSyntheticSeed('tenant_alpha', 'alpha_north', 'alpha_south', 'ALP', 'BET');
staleOverlay.reviewFiles = { report: { date: '2099-01-01' } };
staleOverlay.reviewDate = '2099-01-01';
staleOverlay.monthlyStorePnl[0].sales = 4321;
d1.db.prepare('DELETE FROM client_workbooks WHERE tenant_slug = ?').run('tenant_alpha');
d1.db.prepare(
  `INSERT INTO client_workbooks (tenant_slug, file_name, r2_snapshot_key, r2_xlsx_key, snapshot_json, sha256, row_counts_json, as_of, uploaded_by, uploaded_at)
   VALUES ('tenant_alpha', 'stale.xlsx', '', '', ?, 'stale_overlay_sha', '{}', '2026-09-30', 'cu_a_dadm', ?)`
).run(JSON.stringify(staleOverlay), new Date().toISOString());
const overlayAdm = await callApi('client/tenant_alpha/snapshot', { headers: dAdmHdr });
const overlayExec = await callApi('client/tenant_alpha/snapshot', { headers: dExecHdr });
const overlayDetail = await callApi('client/tenant_alpha/snapshot/detail', { headers: dAdmHdr });
check(
  overlayAdm.status === 200
    && overlayAdm.json?.workbook?.active === true
    && (overlayAdm.json?.snapshot?.monthlyStorePnl || []).some(r => r.sales === 4321)
    && (overlayAdm.json?.snapshot?.diagnosticConfig || []).length === 2
    && (overlayAdm.json?.snapshot?.sourceCoverage || []).length === 2
    && cleanReviewDoc(overlayAdm.json?.snapshot) && cleanReviewDoc(overlayExec.json?.snapshot)
    && cleanReviewDoc(overlayDetail.json?.detail)
    && overlayAdm.json?.reviewDate === '2026-10-01' && !overlayExec.json?.reviewDate
    && overlayAdm.json?.snapshot?.interimReviews?.length === 2
    && overlayExec.json?.snapshot?.interimReviews?.length === 1
    && overlayExec.json.snapshot.interimReviews[0].entity_key === 'alpha_north'
    && (overlayAdm.json?.snapshot?.auditedStatements || []).length === 2
    && (overlayExec.json?.snapshot?.diagnosticConfig || []).length === 1
    && (overlayExec.json?.snapshot?.diagnosticConfig || [])[0]?.entity_key === 'alpha_north'
    && (overlayExec.json?.snapshot?.sourceCoverage || []).every(r => r.entity_key === 'alpha_north')
    && overlayDetail.json?.workbookActive === true
    && overlayDetail.headers.get('ETag') !== detailAdm.headers.get('ETag'),
  'Workbook overlay keeps its own P&L rows while reference tables come from the baseline seed, scoped per seat; detail reports the overlay',
  `active=${overlayAdm.json?.workbook?.active}, cfg=${(overlayAdm.json?.snapshot?.diagnosticConfig || []).length}/${(overlayExec.json?.snapshot?.diagnosticConfig || []).length}, wbActive=${overlayDetail.json?.workbookActive}`
);
d1.db.prepare('DELETE FROM client_workbooks WHERE tenant_slug = ?').run('tenant_alpha');
const detailRouteSrc = fs.readFileSync(path.join(ROOT, 'functions', '_lib', 'client_portal.js'), 'utf8');
const deploySrcDetail = fs.readFileSync(path.join(ROOT, 'build', 'deploy_cloudflare.py'), 'utf8');
check(
  /action === 'snapshot\/detail' && request\.method === 'GET'/.test(detailRouteSrc)
    && detailRouteSrc.indexOf("action === 'snapshot/detail'") > detailRouteSrc.indexOf('const access = await extractAndVerifyClientAccess(request, env, tenantSlug, ownerSession);')
    && /parsed\.docType !== 'detail'/.test(detailRouteSrc)
    && deploySrcDetail.includes('clients/{slug}/detail.json')
    && deploySrcDetail.includes('detail_doc.get("docType") != "detail"'),
  'Detail route sits behind the client access check, validates the document type, and the deploy uploads the detail document with a strict isolation check'
);

// Advisory layer (Phase 10): adviser commentary and tracked actions. A Viewer cannot write; an Executive scoped to
// one entity cannot read or write another entity's notes or actions; drafts never reach a client seat;
// cross-tenant access fails closed; owner writes that change what a client reads need a fresh step-up.
{
  const advSeed = JSON.parse((await (await r2.get('clients/tenant_alpha/seed.json')).text()));
  for (const r of advSeed.entityMonthlySummary) r.food_cost = r.entity_key === 'alpha_north' ? 400 : 700;
  for (const r of advSeed.monthlyStorePnl) r.food_cost = r.entity_key === 'alpha_north' ? 400 : 700;
  advSeed.actionPlan = [
    { id: 'rm_north_food', entity_key: 'alpha_north', origin: 'roadmap', title: 'Renegotiate the main supplier', track: 'Cost plan', owner_role: 'Operations Lead',
      due_date: '2026-06-30', due_text: '', status: 'not_started', finding_code: 'F11',
      metric: { kind: 'rate', fields: ['food_cost'], site_ids: [], baseline_period: '2026-09', baseline_value: null, target_kind: 'relative_reduction_pct', target_value: 5 },
      source: { baseline: 'Current price', target: '-5%', expected_impact: '-2% cost' } },
    { id: 'rm_south_rent', entity_key: 'alpha_south', origin: 'roadmap', title: 'Reopen the lease talks', track: 'Rent', owner_role: 'Country Lead',
      due_date: '', due_text: 'Ongoing', status: 'in_progress', finding_code: 'F10', metric: { kind: 'none' }, source: {} },
    { id: 'rm_ghost', entity_key: 'no_such_entity', origin: 'roadmap', title: 'Row of an entity the tenant does not have', status: 'done', metric: { kind: 'none' } },
  ];
  await r2.put('clients/tenant_alpha/seed.json', JSON.stringify(advSeed));

  const advIp = { 'CF-Connecting-IP': '10.77.0.9' };
  const advLogin = async (slug, email) => {
    const res = await callApi(`client/${slug}/auth/login`, { method: 'POST', body: { email, pin: '4321', device: 'adv-harness' }, headers: advIp });
    const ck = extractCookie(res.headers.get('Set-Cookie'), 'isabi_client_sess_');
    return { Cookie: `${ck.name}=${ck.value}`, Origin: 'https://isabisystems.com' };
  };
  const hAdm = await advLogin('tenant_alpha', 'admin@alpha.test');
  const hExec = await advLogin('tenant_alpha', 'exec@alpha.test');
  const hVw = await advLogin('tenant_alpha', 'viewer@alpha.test');
  const hBeta = await advLogin('tenant_beta', 'admin@beta.test');
  const hOwner = { Authorization: `Bearer ${OWNER_JWT}` };
  const notesPost = (headers, body, slug = 'tenant_alpha') => callApi(`client/${slug}/advisory/notes`, { method: 'POST', body, headers });
  const notesGet = (headers, slug = 'tenant_alpha') => callApi(`client/${slug}/advisory/notes`, { headers });
  const actPost = (headers, body, slug = 'tenant_alpha') => callApi(`client/${slug}/actions`, { method: 'POST', body, headers });
  const actGet = (headers, slug = 'tenant_alpha') => callApi(`client/${slug}/actions`, { headers });
  const snap = (headers) => callApi('client/tenant_alpha/snapshot', { headers });
  const code = (r) => r.json?.code || '';
  const stepUpOn = () => d1.db.prepare("INSERT OR REPLACE INTO edge_kv_store (doc_key, payload_json, updated_at, updated_by, rev) VALUES ('stepup_ok:sess-u1', ?, ?, 'u1', 1)")
    .run(JSON.stringify({ userId: 'u1', verifiedAtMs: Date.now(), method: 'test' }), new Date().toISOString());
  const stepUpOff = () => d1.db.prepare("DELETE FROM edge_kv_store WHERE doc_key = 'stepup_ok:sess-u1'").run();
  const count = (table, where = '') => d1.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE tenant_slug = 'tenant_alpha' ${where}`).get().n;
  stepUpOff();

  // -- Reads before anything is written
  const s0Adm = await snap(hAdm);
  const s0Exec = await snap(hExec);
  const a0 = s0Adm.json?.actions || [];
  check(
    s0Adm.status === 200 && Array.isArray(s0Adm.json?.advisoryNotes) && s0Adm.json.advisoryNotes.length === 0
      && a0.length === 2 && a0.map(a => a.id).join(',') === 'rm_north_food,rm_south_rent'
      && a0[0].origin === 'roadmap' && a0[0].rev === '' && a0[0].metric.kind === 'rate' && a0[0].metric.targetValue === 5 && a0[0].source.expectedImpact === '-2% cost'
      && a0[1].dueText === 'Ongoing' && a0[1].status === 'in_progress'
      && (s0Exec.json?.actions || []).map(a => a.id).join(',') === 'rm_north_food'
      && !('actionPlan' in (s0Adm.json?.snapshot || {})) && !('actionPlan' in (s0Exec.json?.snapshot || {})) && s0Adm.json?.actionsUnavailable === false,
    'Advisory: the snapshot carries the roadmap actions of the seed as the merged list only (rows of an unknown entity dropped, the raw seed plan never sent), scoped per seat, and no notes',
    JSON.stringify({ n: a0.length, exec: (s0Exec.json?.actions || []).map(a => a.id) })
  );

  // -- Commentary: who may write
  const letter = { op: 'save', kind: 'letter', entityKey: '*', period: '2026-09', title: 'September letter', body: 'Draft line one.\r\nLine two.', lang: 'en' };
  const nSeat = await notesPost(hAdm, letter);
  const nExec = await notesPost(hExec, letter);
  const nVw = await notesPost(hVw, letter);
  const nBetaOnAlpha = await notesPost(hBeta, letter);
  const nAlphaOnBeta = await notesPost(hAdm, letter, 'tenant_beta');
  const betaTok = hBeta.Cookie.split('=').slice(1).join('=');
  const nLegacyCross = await notesGet({ Cookie: `isabi_client_sess=${betaTok}` });
  const aLegacyCross = await actGet({ Cookie: `isabi_client_sess=${betaTok}` });
  const nDemo = await notesPost({ ...hOwner, 'X-ISABI-Demo': '1' }, letter);
  const nStaff = await notesPost({ Authorization: `Bearer ${STAFF_JWT}` }, letter);
  const nImp = await notesPost({ ...hOwner, 'X-ISABI-Impersonate-Role': 'Viewer' }, letter);
  const nOwnerCookieEvil = await notesPost({ Cookie: `isabi_edge_sess=${OWNER_JWT}`, Origin: 'https://evil.example' }, letter);
  check(
    [nSeat, nExec, nVw].every(r => r.status === 403) && [401, 403].includes(nBetaOnAlpha.status) && [401, 403].includes(nAlphaOnBeta.status)
      && nLegacyCross.status === 403 && aLegacyCross.status === 403 && !nLegacyCross.json?.notes && !aLegacyCross.json?.actions
      && nDemo.status === 401 && nStaff.status === 403 && nImp.status === 403 && nOwnerCookieEvil.status !== 200
      && count('client_advisory_notes') === 0,
    'Advisory notes: client seats (Admin, Executive, Viewer), another tenant, Demo, staff, impersonation and a cross-origin owner cookie cannot write commentary; nothing is stored',
    JSON.stringify({ seat: [nSeat.status, nExec.status, nVw.status], cross: [nBetaOnAlpha.status, nAlphaOnBeta.status], demo: nDemo.status, staff: nStaff.status, imp: nImp.status, evil: nOwnerCookieEvil.status })
  );

  // -- Validation
  const nBad = await Promise.all([
    notesPost(hOwner, { op: 'nonsense' }),
    notesPost(hOwner, { ...letter, kind: 'memo' }),
    notesPost(hOwner, { ...letter, body: '   ' }),
    notesPost(hOwner, { ...letter, period: '2026-13' }),
    notesPost(hOwner, { ...letter, entityKey: 'beta_east' }),
    notesPost(hOwner, { op: 'save', kind: 'finding', entityKey: '*', targetKey: 'F04', body: 'x' }),
    notesPost(hOwner, { op: 'save', kind: 'finding', entityKey: 'alpha_north', targetKey: 'nope', body: 'x' }),
    notesPost(hOwner, { op: 'save', kind: 'store', targetKey: 'tenant_beta_s1', body: 'x' }),
    notesPost(hOwner, { ...letter, lang: 'de' }),
    notesPost(hOwner, { op: 'delete', id: 'L.all.1999-01' }),
  ]);
  check(
    nBad[0].status === 400 && code(nBad[0]) === 'invalid_op'
      && code(nBad[1]) === 'invalid_kind' && code(nBad[2]) === 'body_required' && code(nBad[3]) === 'invalid_period'
      && code(nBad[4]) === 'invalid_entity' && code(nBad[5]) === 'invalid_entity' && code(nBad[6]) === 'invalid_target_key'
      && code(nBad[7]) === 'invalid_target_key' && code(nBad[8]) === 'invalid_lang' && nBad.slice(1, 9).every(r => r.status === 422)
      && nBad[9].status === 404 && count('client_advisory_notes') === 0,
    'Advisory notes: unknown op 400; bad kind, empty text, bad month, entity of another tenant, a finding note on the whole workspace, unknown finding, a store of another tenant and unknown language 422; unknown note 404',
    nBad.map(r => `${r.status}:${code(r)}`).join(' ')
  );

  // -- Draft, then publish behind the owner's step-up
  const etagAdm0 = s0Adm.json?.etag;
  const nSave = await notesPost(hOwner, letter);
  const ownNote = (res, id) => (res.json?.notes || []).find(n => n.id === id) || null;
  const draft = ownNote(nSave, 'L.all.2026-09');
  const sDraftAdm = await snap(hAdm);
  const nGetAdmDraft = await notesGet(hAdm);
  const nPubNoStep = await notesPost(hOwner, { ...letter, op: 'publish', expectedRev: draft?.rev });
  check(
    nSave.status === 200 && draft && draft.published === false && draft.body === 'Draft line one.\nLine two.' && Boolean(draft.rev)
      && sDraftAdm.json?.advisoryNotes?.length === 0 && sDraftAdm.json?.etag === etagAdm0
      && nGetAdmDraft.status === 200 && nGetAdmDraft.json.notes.length === 0
      && !JSON.stringify(sDraftAdm.json).includes('Draft line one') && !JSON.stringify(nGetAdmDraft.json).includes('Draft line one')
      && nPubNoStep.status === 403 && nPubNoStep.json?.step_up_required === true && code(nPubNoStep) === 'step_up_required'
      && d1.db.prepare("SELECT published_at FROM client_advisory_notes WHERE tenant_slug = 'tenant_alpha' AND id = 'L.all.2026-09'").get().published_at === '',
    'Advisory notes: a saved draft is stored once, never reaches a client seat (snapshot, GET, ETag unchanged), and publishing without a fresh step-up is refused 403 step_up_required',
    JSON.stringify({ save: nSave.status, etagSame: sDraftAdm.json?.etag === etagAdm0, pub: nPubNoStep.status })
  );

  stepUpOn();
  const nPub = await notesPost(hOwner, { ...letter, op: 'publish', expectedRev: draft?.rev });
  const pubRev = ownNote(nPub, 'L.all.2026-09')?.rev;
  const nFinding = await notesPost(hOwner, { op: 'publish', kind: 'finding', entityKey: 'alpha_north', targetKey: 'f04', title: '', body: 'North note.', lang: 'fr' });
  const nStore = await notesPost(hOwner, { op: 'publish', kind: 'store', targetKey: 'tenant_alpha_s2', entityKey: 'alpha_north', body: 'South store note.', lang: 'ar' });
  const nGetAdm = await notesGet(hAdm);
  const nGetExec = await notesGet(hExec);
  const nGetVw = await notesGet(hVw);
  const sPubAdm = await snap(hAdm);
  const admLetter = (nGetAdm.json?.notes || []).find(n => n.kind === 'letter');
  check(
    nPub.status === 200 && nFinding.status === 200 && nStore.status === 200
      && (nGetAdm.json?.notes || []).length === 3 && admLetter && admLetter.title === 'September letter' && admLetter.body === 'Draft line one.\nLine two.'
      && admLetter.authorRole === 'adviser' && Boolean(admLetter.publishedAt) && admLetter.entityKey === '*'
      && !('rev' in admLetter) && !('pubBody' in admLetter) && !('dirty' in admLetter) && !('updatedAt' in admLetter)
      && (nGetExec.json?.notes || []).map(n => n.id).join(',') === 'F.alpha_north.F04'
      && (nGetVw.json?.notes || []).map(n => n.id).join(',') === 'F.alpha_north.F04'
      && (nGetAdm.json.notes.find(n => n.kind === 'store') || {}).entityKey === 'alpha_south'
      && sPubAdm.json?.advisoryNotes?.length === 3 && sPubAdm.json?.etag !== etagAdm0,
    'Advisory notes: once published a seat reads the published copy only (no revision, no working copy); a seat scoped to one entity reads neither the whole-workspace letter nor the sibling entity\'s note; a store note takes the store\'s own entity',
    JSON.stringify({ adm: (nGetAdm.json?.notes || []).map(n => n.id), exec: (nGetExec.json?.notes || []).map(n => n.id) })
  );

  // -- Revising a published note: the client keeps reading what was published
  const nRevise = await notesPost(hOwner, { ...letter, body: 'Second draft, not published.', expectedRev: pubRev });
  const revised = ownNote(nRevise, 'L.all.2026-09');
  const nGetAdm2 = await notesGet(hAdm);
  const nStale = await notesPost(hOwner, { ...letter, body: 'Stale write.', expectedRev: pubRev });
  const nNoRev = await notesPost(hOwner, { ...letter, body: 'Third draft.' });
  stepUpOff();
  const nUnpubNoStep = await notesPost(hOwner, { op: 'unpublish', id: 'L.all.2026-09' });
  const nDelPubNoStep = await notesPost(hOwner, { op: 'delete', id: 'L.all.2026-09' });
  stepUpOn();
  const nUnpub = await notesPost(hOwner, { op: 'unpublish', id: 'L.all.2026-09' });
  const nGetAdm3 = await notesGet(hAdm);
  stepUpOff();
  const nDelDraft = await notesPost(hOwner, { op: 'delete', id: 'L.all.2026-09' });
  check(
    nRevise.status === 200 && revised.published === true && revised.dirty === true && revised.pubBody === 'Draft line one.\nLine two.' && revised.body === 'Second draft, not published.'
      && (nGetAdm2.json.notes.find(n => n.kind === 'letter') || {}).body === 'Draft line one.\nLine two.'
      && !JSON.stringify(nGetAdm2.json).includes('Second draft')
      && nStale.status === 409 && code(nStale) === 'note_conflict' && Array.isArray(nStale.json?.notes)
      && nNoRev.status === 200
      && nUnpubNoStep.status === 403 && nDelPubNoStep.status === 403 && nUnpubNoStep.json?.step_up_required === true
      && nUnpub.status === 200 && !(nGetAdm3.json.notes || []).some(n => n.kind === 'letter')
      && nDelDraft.status === 200 && count('client_advisory_notes', "AND id = 'L.all.2026-09'") === 0,
    'Advisory notes: a revised published note stays a draft for the client; a stale revision is refused 409; unpublish and deleting a published note need the step-up, deleting an unpublished draft does not',
    JSON.stringify({ rev: nRevise.status, stale: nStale.status, unpubNo: nUnpubNoStep.status, delNo: nDelPubNoStep.status, unpub: nUnpub.status, del: nDelDraft.status })
  );

  // -- Actions: who may write, and where
  const aVw = await actPost(hVw, { op: 'progress', id: 'rm_north_food', status: 'in_progress' });
  const aExecSouth = await actPost(hExec, { op: 'progress', id: 'rm_south_rent', status: 'done' });
  const aExecSave = await actPost(hExec, { op: 'save', id: 'rm_north_food', title: 'Renamed by a seat' });
  const aAdmSave = await actPost(hAdm, { op: 'save', entityKey: 'alpha_north', title: 'Added by a seat' });
  const aAdmArchive = await actPost(hAdm, { op: 'archive', id: 'rm_north_food' });
  const aBeta = await actPost(hBeta, { op: 'progress', id: 'rm_north_food', status: 'done' });
  const aAlphaOnBeta = await actPost(hAdm, { op: 'progress', id: 'rm_north_food', status: 'done' }, 'tenant_beta');
  const aEvil = await actPost({ ...hAdm, Origin: 'https://evil.example' }, { op: 'progress', id: 'rm_north_food', status: 'done' });
  const aUnknown = await actPost(hAdm, { op: 'progress', id: 'rm_nobody', status: 'done' });
  const aGhost = await actPost(hAdm, { op: 'progress', id: 'rm_ghost', status: 'in_progress' });
  const aNothing = await actPost(hAdm, { op: 'progress', id: 'rm_north_food' });
  const aBadStatus = await actPost(hAdm, { op: 'progress', id: 'rm_north_food', status: 'finished' });
  const aBadOp = await actPost(hAdm, { op: 'purge', id: 'rm_north_food' });
  check(
    aVw.status === 403 && aExecSouth.status === 403 && aExecSave.status === 403 && aAdmSave.status === 403 && aAdmArchive.status === 403
      && [401, 403].includes(aBeta.status) && [401, 403].includes(aAlphaOnBeta.status) && aEvil.status === 403
      && aUnknown.status === 404 && aGhost.status === 404
      && aNothing.status === 422 && code(aNothing) === 'nothing_to_save' && aBadStatus.status === 422 && code(aBadStatus) === 'invalid_status'
      && aBadOp.status === 400 && count('client_actions') === 0 && count('client_action_events') === 0,
    'Actions: a Viewer cannot write; an Executive cannot write a sibling entity\'s action; seats cannot add, edit or archive; cross-tenant 401/403 and cross-origin 403; unknown action 404; nothing is stored',
    JSON.stringify({ vw: aVw.status, execS: aExecSouth.status, execSave: aExecSave.status, admSave: aAdmSave.status, admArch: aAdmArchive.status, beta: aBeta.status, evil: aEvil.status, unk: aUnknown.status, ghost: aGhost.status })
  );

  // -- A seat's status change: one row, one event, in the entity it belongs to
  const aExec = await actPost(hExec, { op: 'progress', id: 'rm_north_food', status: 'in_progress', note: '  Supplier meeting booked.\r\nQuote due Friday.  ', expectedRev: '' });
  const north1 = (aExec.json?.actions || []).find(a => a.id === 'rm_north_food');
  const aStale = await actPost(hAdm, { op: 'progress', id: 'rm_north_food', status: 'done', expectedRev: '' });
  const evAfterStale = count('client_action_events');
  const aNote = await actPost(hAdm, { op: 'progress', id: 'rm_north_food', note: 'Second note, status unchanged.', expectedRev: north1?.rev });
  const north2 = (aNote.json?.actions || []).find(a => a.id === 'rm_north_food');
  const aGetExec = await actGet(hExec);
  const aGetVw = await actGet(hVw);
  const aGetOwner = await actGet(hOwner);
  const ownNorth = (aGetOwner.json?.actions || []).find(a => a.id === 'rm_north_food');
  check(
    aExec.status === 200 && north1 && north1.status === 'in_progress' && Boolean(north1.rev) && north1.origin === 'roadmap' && north1.title === 'Renegotiate the main supplier'
      && north1.events.length === 1 && north1.events[0].kind === 'status' && north1.events[0].fromStatus === 'not_started' && north1.events[0].toStatus === 'in_progress'
      && north1.events[0].note === 'Supplier meeting booked.\nQuote due Friday.' && north1.events[0].actorName === 'Alpha North Exec' && north1.events[0].actorRole === 'Executive'
      && !('actor' in north1.events[0])
      && aStale.status === 409 && code(aStale) === 'action_conflict' && Array.isArray(aStale.json?.actions) && evAfterStale === 1
      && aNote.status === 200 && north2.status === 'in_progress' && north2.events.length === 2 && north2.events[0].kind === 'note' && north2.events[0].fromStatus === ''
      && (aGetExec.json?.actions || []).length === 1 && (aGetVw.json?.actions || []).length === 1 && (aGetVw.json.actions[0].events || []).length === 2
      && ownNorth && ownNorth.events[1].actor === 'exec@alpha.test'
      && count('client_actions') === 1 && count('client_action_events') === 2,
    'Actions: a write-role seat changes status inside its entity (the roadmap action gets its row, one event per change, named by seat and role); a stale revision is refused 409 and writes no event; the actor email goes to the platform owner only',
    JSON.stringify({ exec: aExec.status, stale: aStale.status, ev: count('client_action_events'), note: aNote.status })
  );

  // -- Owner: add, edit, archive behind the step-up
  const newAct = { op: 'save', entityKey: 'alpha_south', title: 'Cut the generator hours', track: 'Power', ownerRole: 'Country Lead', dueDate: '2027-01-31', status: 'not_started', findingCode: 'f07',
    metric: { kind: 'rate', fields: ['food_cost'], siteIds: ['tenant_alpha_s2'], baselinePeriod: '2026-09', baselineValue: null, targetKind: 'value', targetValue: 30 } };
  const oNoStep = await actPost(hOwner, newAct);
  stepUpOn();
  const oBad = await Promise.all([
    actPost(hOwner, { ...newAct, title: ' ' }),
    actPost(hOwner, { ...newAct, entityKey: 'tenant_alpha_group' }),
    actPost(hOwner, { ...newAct, dueDate: '2027-02-30' }),
    actPost(hOwner, { ...newAct, metric: { ...newAct.metric, fields: ['no_such_line'] } }),
    actPost(hOwner, { ...newAct, metric: { ...newAct.metric, fields: ['sales'] } }),
    actPost(hOwner, { ...newAct, metric: { ...newAct.metric, siteIds: ['tenant_alpha_s1'] } }),
    actPost(hOwner, { ...newAct, metric: { ...newAct.metric, baselinePeriod: 'last year' } }),
    actPost(hOwner, { ...newAct, metric: { ...newAct.metric, targetValue: true } }),
    actPost(hOwner, { ...newAct, metric: { ...newAct.metric, targetKind: 'relative_reduction_pct', targetValue: 140 } }),
    actPost(hOwner, { ...newAct, findingCode: 'X1' }),
    actPost(hOwner, { ...newAct, metric: { ...newAct.metric, kind: 'amount', targetKind: 'rate_points', targetValue: 2 } }),
    actPost(hOwner, { ...newAct, metric: { ...newAct.metric, targetKind: 'rate_points', targetValue: 140 } }),
  ]);
  const ptsOk = normalizeActionMetric({ kind: 'rate', fields: ['food_cost'], siteIds: [], baselinePeriod: '2026-09', targetKind: 'rate_points', targetValue: 1.7 }, advSeed, 'alpha_north');
  const lineDocTwice = { ...advSeed, diagnosticConfig: [{ entity_key: 'alpha_north', action_line_parts: { store_ebitda: ['food_cost'] } }] };
  const twice = normalizeActionMetric({ kind: 'rate', fields: ['store_ebitda', 'food_cost'], siteIds: [], baselinePeriod: '2026-09' }, lineDocTwice, 'alpha_north');
  const sharedPart = normalizeActionMetric({ kind: 'rate', fields: ['store_ebitda', 'company_net_profit'], siteIds: [], baselinePeriod: '2026-09' },
    { ...advSeed, diagnosticConfig: [{ entity_key: 'alpha_north', action_line_parts: { store_ebitda: ['food_cost'], company_net_profit: ['food_cost'] } }] }, 'alpha_north');
  // (the same two lines with no common part are a valid metric)
  const sharedPartFree = normalizeActionMetric({ kind: 'rate', fields: ['store_ebitda', 'company_net_profit'], siteIds: [], baselinePeriod: '2026-09' },
    { ...advSeed, diagnosticConfig: [{ entity_key: 'alpha_north', action_line_parts: { store_ebitda: ['food_cost'] } }] }, 'alpha_north');
  // A title cut inside a surrogate pair keeps neither half (the local server stores the same 159 characters)
  const pairCut = validateActionSave({ entityKey: 'alpha_north', title: 'x'.repeat(159) + String.fromCodePoint(0x1F600), status: 'not_started', metric: { kind: 'none' } }, advSeed, null);
  const pairKept = validateActionSave({ entityKey: 'alpha_north', title: 'x'.repeat(158) + String.fromCodePoint(0x1F600), status: 'not_started', metric: { kind: 'none' } }, advSeed, null);
  const oAdd = await actPost(hOwner, newAct);
  const addedId = oAdd.json?.id || '';
  const added = (oAdd.json?.actions || []).find(a => a.id === addedId);
  const oEdit = await actPost(hOwner, { ...newAct, id: addedId, entityKey: 'alpha_north', title: 'Cut the generator hours by a third', status: 'in_progress', note: 'Scope agreed.', expectedRev: added?.rev });
  const edited = (oEdit.json?.actions || []).find(a => a.id === addedId);
  const oSame = await actPost(hOwner, { ...newAct, id: addedId, title: 'Cut the generator hours by a third', status: 'in_progress', expectedRev: edited?.rev });
  const execAfterAdd = await actGet(hExec);
  const oArchive = await actPost(hOwner, { op: 'archive', id: addedId, expectedRev: edited?.rev });
  const admAfterArchive = await actGet(hAdm);
  const ownAfterArchive = await actGet(hOwner);
  const seatOnArchived = await actPost(hAdm, { op: 'progress', id: addedId, status: 'done' });
  const oRestore = await actPost(hOwner, { op: 'restore', id: addedId });
  stepUpOff();
  const oArchNoStep = await actPost(hOwner, { op: 'archive', id: addedId });
  const oProgressNoStep = await actPost(hOwner, { op: 'progress', id: addedId, note: 'Owner note without a step-up.' });
  const oStatusNoStep = await actPost(hOwner, { op: 'progress', id: 'rm_south_rent', status: 'done' });
  stepUpOn();
  const oProgress = await actPost(hOwner, { op: 'progress', id: addedId, note: 'Owner note behind the step-up.' });
  stepUpOff();
  const ownerEv = ((oProgress.json?.actions || []).find(a => a.id === addedId) || {}).events || [];
  check(
    oNoStep.status === 403 && oNoStep.json?.step_up_required === true
      && oBad.map(r => code(r)).join(',') === 'title_required,invalid_entity,invalid_due_date,invalid_metric,invalid_metric,invalid_metric_store,invalid_baseline,invalid_target,invalid_target,invalid_finding,invalid_target,invalid_target'
      && ptsOk.ok === true && ptsOk.value.targetKind === 'rate_points' && twice.ok === false && twice.code === 'invalid_metric'
      && sharedPart.ok === false && sharedPart.code === 'invalid_metric' && sharedPartFree.ok === true
      && pairCut.ok === true && pairCut.value.title === 'x'.repeat(159) && pairKept.ok === true && pairKept.value.title.length === 160 && pairKept.value.title.codePointAt(158) === 0x1F600
      && oBad.every(r => r.status === 422)
      && oAdd.status === 200 && /^ca_[0-9a-f]{16}$/.test(addedId) && added && added.origin === 'adviser' && added.entityKey === 'alpha_south' && added.findingCode === 'F07'
      && added.events.length === 1 && added.events[0].kind === 'created' && added.events[0].actorRole === 'adviser' && added.events[0].actorName === ''
      && oEdit.status === 200 && edited.entityKey === 'alpha_south' && edited.status === 'in_progress' && edited.events[0].kind === 'edited'
      && edited.events[0].changes.join(',') === 'title,status' && edited.events[0].fromStatus === 'not_started' && edited.events[0].note === 'Scope agreed.'
      && oSame.status === 422 && code(oSame) === 'nothing_to_save'
      && !(execAfterAdd.json?.actions || []).some(a => a.id === addedId)
      && oArchive.status === 200 && !(admAfterArchive.json?.actions || []).some(a => a.id === addedId)
      && ((ownAfterArchive.json?.actions || []).find(a => a.id === addedId) || {}).archived === true
      && seatOnArchived.status === 404 && oRestore.status === 200
      && oArchNoStep.status === 403 && oArchNoStep.json?.step_up_required === true
      && oProgressNoStep.status === 403 && oProgressNoStep.json?.step_up_required === true && oStatusNoStep.status === 403
      && count('client_actions', "AND id = 'rm_south_rent'") === 0
      && oProgress.status === 200 && ownerEv[0]?.kind === 'note' && ownerEv[0]?.actorRole === 'adviser',
    'Actions: every change the owner makes (add, edit, archive, restore, a status or a note) needs a fresh step-up; an action never changes company; an archived action leaves every client seat; every change is one event',
    JSON.stringify({ noStep: oNoStep.status, bad: oBad.map(r => code(r)), add: oAdd.status, edit: oEdit.status, same: oSame.status, arch: oArchive.status, seatArch: seatOnArchived.status })
  );
  const evRows = d1.db.prepare("SELECT action_id, kind FROM client_action_events WHERE tenant_slug = 'tenant_alpha' ORDER BY at, id").all();
  check(
    evRows.filter(e => e.action_id === addedId).map(e => e.kind).sort().join(',') === 'archived,created,edited,note,restored'
      && evRows.filter(e => e.action_id === 'rm_north_food').length === 2 && count('client_actions') === 2,
    'Actions: the event log holds exactly one row per applied change and none for a refused one',
    evRows.map(e => `${e.action_id}:${e.kind}`).join(' ')
  );

  // -- Money is counted once only when every action on it shares one measurement: an action that would read the
  //    same line another way is refused; the same measurement with another target is welcome
  const northFood = { kind: 'rate', fields: ['food_cost'], siteIds: [], baselinePeriod: '2026-09', baselineValue: null, targetKind: 'monthly_saving', targetValue: 10 };
  const mkNorth = (title, metric) => ({ op: 'save', entityKey: 'alpha_north', title, track: '', ownerRole: '', dueDate: '', status: 'not_started', findingCode: '', metric });
  stepUpOn();
  const ovStore = await actPost(hOwner, mkNorth('Store-level food', { ...northFood, siteIds: ['tenant_alpha_s1'] }));
  const ovKind = await actPost(hOwner, mkNorth('Food as an amount', { ...northFood, kind: 'amount' }));
  const ovBase = await actPost(hOwner, mkNorth('Food from another baseline', { ...northFood, baselinePeriod: '2026' }));
  const ovTyped = await actPost(hOwner, mkNorth('Food from a stated baseline', { ...northFood, baselineValue: 40 }));
  const ovSame = await actPost(hOwner, mkNorth('Food, same measurement', northFood));
  const ovOtherLine = await actPost(hOwner, mkNorth('Margin work', { ...northFood, fields: ['store_ebitda'] }));
  stepUpOff();
  const liveNorth = [
    { id: 'a', entityKey: 'e1', archived: false, metric: { kind: 'amount', fields: ['hq_total'], siteIds: [], baselinePeriod: '2026', baselineValue: null } },
    { id: 'b', entityKey: 'e1', archived: true, metric: { kind: 'rate', fields: ['rent'], siteIds: [], baselinePeriod: '2026', baselineValue: null } },
    { id: 'c', entityKey: 'e2', archived: false, metric: { kind: 'rate', fields: ['rent'], siteIds: [], baselinePeriod: '2025', baselineValue: null } },
    { id: 'd', entityKey: 'e1', archived: false, metric: { kind: 'rate', fields: ['power'], siteIds: ['s1'], baselinePeriod: '2026', baselineValue: null } },
  ];
  const lineDoc = { diagnosticConfig: [{ entity_key: 'e1', action_line_parts: { hq_total: ['hq_staff'] } }] };
  const cand = (metric, id = 'new') => ({ id, entityKey: 'e1', metric });
  const unit = [
    findMetricConflict(lineDoc, liveNorth, cand({ kind: 'amount', fields: ['hq_staff'], siteIds: [], baselinePeriod: '2026', baselineValue: null }))?.id,
    findMetricConflict({}, liveNorth, cand({ kind: 'amount', fields: ['hq_staff'], siteIds: [], baselinePeriod: '2026', baselineValue: null })),
    findMetricConflict(lineDoc, liveNorth, cand({ kind: 'rate', fields: ['rent'], siteIds: [], baselinePeriod: '2024', baselineValue: null })),
    findMetricConflict(lineDoc, liveNorth, cand({ kind: 'rate', fields: ['power'], siteIds: ['s2'], baselinePeriod: '2026', baselineValue: null })),
    findMetricConflict(lineDoc, liveNorth, cand({ kind: 'rate', fields: ['power'], siteIds: [], baselinePeriod: '2026', baselineValue: null }))?.id,
    findMetricConflict(lineDoc, liveNorth, cand({ kind: 'amount', fields: ['hq_total'], siteIds: [], baselinePeriod: '2026', baselineValue: null }, 'a')),
    findMetricConflict(lineDoc, liveNorth, cand({ kind: 'none', fields: [], siteIds: [] })),
  ];
  check(
    [ovStore, ovKind, ovBase, ovTyped].every(r => r.status === 422 && code(r) === 'metric_overlap' && r.json?.conflictId === 'rm_north_food')
      && ovSame.status === 200 && ovOtherLine.status === 200
      && JSON.stringify(unit) === JSON.stringify(['a', null, null, null, 'd', null, null]),
    'Actions: an action that would measure a line another live action already measures in another way (other stores, kind or baseline) is refused 422 metric_overlap; the same measurement with its own target and another line are saved; a total and its part clash through the tenant line map; archived actions, other companies and other stores do not',
    JSON.stringify({ refused: [ovStore, ovKind, ovBase, ovTyped].map(r => `${r.status}:${code(r)}`), same: ovSame.status, other: ovOtherLine.status, unit })
  );

  // -- A roadmap action a seat only updated keeps reading the seed; once the owner edits it, the row is its definition
  const reseed = async (fn) => {
    const doc = JSON.parse((await (await r2.get('clients/tenant_alpha/seed.json')).text()));
    fn(doc.actionPlan.find(r => r.id === 'rm_north_food'));
    await r2.put('clients/tenant_alpha/seed.json', JSON.stringify(doc));
  };
  await reseed((r) => { r.title = 'Renegotiate the two main suppliers'; r.metric.target_value = 7; r.due_date = '2026-08-31'; });
  const afterReseed = ((await actGet(hAdm)).json?.actions || []).find(a => a.id === 'rm_north_food') || {};
  stepUpOn();
  const ownEdit = await actPost(hOwner, { op: 'save', id: 'rm_north_food', title: 'Owner wording', track: 'Cost plan', ownerRole: 'Operations Lead', dueDate: '2026-09-30', status: 'in_progress', findingCode: 'F11',
    metric: { kind: 'rate', fields: ['food_cost'], siteIds: [], baselinePeriod: '2026-09', baselineValue: null, targetKind: 'relative_reduction_pct', targetValue: 9 }, expectedRev: afterReseed.rev });
  stepUpOff();
  await reseed((r) => { r.title = 'Seed wording after the owner edit'; r.metric.target_value = 3; });
  const afterOwnEdit = ((await actGet(hAdm)).json?.actions || []).find(a => a.id === 'rm_north_food') || {};
  check(
    afterReseed.title === 'Renegotiate the two main suppliers' && afterReseed.metric?.targetValue === 7 && afterReseed.dueDate === '2026-08-31'
      && afterReseed.status === 'in_progress' && (afterReseed.events || []).length === 2
      && ownEdit.status === 200 && afterOwnEdit.title === 'Owner wording' && afterOwnEdit.metric?.targetValue === 9 && afterOwnEdit.dueDate === '2026-09-30'
      && afterOwnEdit.source?.expectedImpact === '-2% cost',
    'Actions: a roadmap action a seat only updated keeps its title, date and target from the seed (a corrected seed reaches it, its status and history stay); once the owner saves it, the stored row is its definition',
    JSON.stringify({ reseed: [afterReseed.title, afterReseed.metric?.targetValue, afterReseed.status], own: [ownEdit.status, afterOwnEdit.title, afterOwnEdit.metric?.targetValue] })
  );

  // -- An owner save that changes only the status or adds a note leaves the seed in charge; a roadmap action the
  //    seed no longer carries leaves the client unless the owner took it over; each action keeps its newest 30 events
  const reseedSouth = async (fn) => {
    const doc = JSON.parse((await (await r2.get('clients/tenant_alpha/seed.json')).text()));
    fn(doc);
    await r2.put('clients/tenant_alpha/seed.json', JSON.stringify(doc));
  };
  stepUpOn();
  const southSave = await actPost(hOwner, { op: 'save', id: 'rm_south_rent', title: 'Reopen the lease talks', track: 'Rent', ownerRole: 'Country Lead', dueDate: '', status: 'done', findingCode: 'F10', metric: { kind: 'none' }, note: 'Lease signed.' });
  stepUpOff();
  await reseedSouth((doc) => { doc.actionPlan.find(r => r.id === 'rm_south_rent').title = 'Reopen the lease talks (corrected)'; });
  const southAfter = ((await actGet(hAdm)).json?.actions || []).find(a => a.id === 'rm_south_rent') || {};
  await reseedSouth((doc) => { doc.actionPlan = doc.actionPlan.filter(r => r.id !== 'rm_south_rent' && r.id !== 'rm_north_food'); });
  const admGone = (await actGet(hAdm)).json?.actions || [];
  const ownGone = (await actGet(hOwner)).json?.actions || [];
  for (let i = 0; i < 31; i++) {
    d1.db.prepare("INSERT INTO client_action_events (tenant_slug, id, action_id, entity_key, kind, note, at) VALUES ('tenant_alpha', ?, 'rm_north_food', 'alpha_north', 'note', ?, ?)")
      .run(`ev_bulk${String(i).padStart(2, '0')}`, `bulk ${String(i).padStart(2, '0')}`, `2031-01-${String(i + 1).padStart(2, '0')}T00:00:00.000Z`);
  }
  const southEditedBefore = d1.db.prepare("SELECT edited FROM client_actions WHERE tenant_slug = 'tenant_alpha' AND id = 'rm_south_rent'").get().edited;
  // A status change on an action served archived only because the seed dropped it never stores the archive:
  // when a later seed carries the action again, it is back for the client with that status
  const droppedPlanRow = { id: 'rm_south_rent', entity_key: 'alpha_south', origin: 'roadmap', title: 'Reopen the lease talks (again)', track: 'Rent', owner_role: 'Country Lead',
    due_date: '', due_text: 'Ongoing', status: 'in_progress', finding_code: 'F10', metric: { kind: 'none' }, source: {} };
  stepUpOn();
  const goneProgress = await actPost(hOwner, { op: 'progress', id: 'rm_south_rent', status: 'stalled' });
  stepUpOff();
  const goneArchivedStored = d1.db.prepare("SELECT archived FROM client_actions WHERE tenant_slug = 'tenant_alpha' AND id = 'rm_south_rent'").get().archived;
  await reseedSouth((doc) => { doc.actionPlan.push(droppedPlanRow); });
  const backAgain = ((await actGet(hAdm)).json?.actions || []).find(a => a.id === 'rm_south_rent') || {};
  await reseedSouth((doc) => { doc.actionPlan = doc.actionPlan.filter(r => r.id !== 'rm_south_rent'); });
  // Restoring the dropped action makes it the owner's own: it comes back for the client, with one event
  const evBeforeRestore = count('client_action_events', "AND action_id = 'rm_south_rent'");
  stepUpOn();
  // An owner save would bring the dropped action back as his own: it is checked for a clash like any live action
  // (the owner's added action of this company already measures the line as a rate)
  const goneSaveClash = await actPost(hOwner, { op: 'save', id: 'rm_south_rent', title: 'Reopen the lease talks', track: 'Rent', ownerRole: 'Country Lead', dueDate: '', status: 'stalled', findingCode: 'F10',
    metric: { kind: 'amount', fields: ['food_cost'], siteIds: [], baselinePeriod: '2026-09', baselineValue: null, targetKind: 'none', targetValue: null } });
  const goneEditedAfterClash = d1.db.prepare("SELECT edited FROM client_actions WHERE tenant_slug = 'tenant_alpha' AND id = 'rm_south_rent'").get().edited;
  const goneRestore = await actPost(hOwner, { op: 'restore', id: 'rm_south_rent' });
  const goneRestoreAgain = await actPost(hOwner, { op: 'restore', id: 'rm_south_rent' });
  stepUpOff();
  const admRestored = ((await actGet(hAdm)).json?.actions || []).find(a => a.id === 'rm_south_rent') || {};
  const evAfterRestore = count('client_action_events', "AND action_id = 'rm_south_rent'");
  // A failing read of the stored actions is an error, never a list rebuilt from the seed alone
  const realPrepare = d1.prepare.bind(d1);
  d1.prepare = (sql) => { if (/FROM client_actions WHERE tenant_slug = \?1 ORDER BY/.test(sql)) throw new Error('D1 down'); return realPrepare(sql); };
  let readFail = null;
  try { readFail = await actGet(hAdm); } catch (e) { readFail = { status: 500, thrown: true }; }
  let snapFail = null;
  try { snapFail = await snap(hAdm); } catch (e) { snapFail = { status: 500 }; }
  d1.prepare = realPrepare;
  const ownBulk = (await actGet(hOwner)).json?.actions || [];
  const northBulk = ownBulk.find(a => a.id === 'rm_north_food') || { events: [] };
  const addedBulk = ownBulk.find(a => a.id === addedId) || { events: [] };
  check(
    southSave.status === 200 && southAfter.title === 'Reopen the lease talks (corrected)' && southAfter.status === 'done' && (southAfter.events || [])[0]?.note === 'Lease signed.'
      && southEditedBefore === 0
      && d1.db.prepare("SELECT edited FROM client_actions WHERE tenant_slug = 'tenant_alpha' AND id = 'rm_north_food'").get().edited === 1
      && !admGone.some(a => a.id === 'rm_south_rent') && (ownGone.find(a => a.id === 'rm_south_rent') || {}).archived === true
      && admGone.some(a => a.id === 'rm_north_food') && (ownGone.find(a => a.id === 'rm_north_food') || {}).archived === false
      && northBulk.events.length === 30 && northBulk.events[0].note === 'bulk 30' && northBulk.events[29].note === 'bulk 01'
      && addedBulk.events.length >= 5
      && goneProgress.status === 200 && goneArchivedStored === 0 && backAgain.archived === false && backAgain.status === 'stalled' && backAgain.title === 'Reopen the lease talks (again)'
      && goneSaveClash.status === 422 && code(goneSaveClash) === 'metric_overlap' && goneSaveClash.json?.conflictId === addedId && goneEditedAfterClash === 0
      && goneRestore.status === 200 && goneRestoreAgain.status === 200 && admRestored.archived === false && admRestored.title === 'Reopen the lease talks'
      && admRestored.status === 'stalled' && evAfterRestore === evBeforeRestore + 1
      && readFail.status >= 500 && !(readFail.json && readFail.json.actions)
      && snapFail.status === 200 && snapFail.json?.actions === null && snapFail.json?.actionsUnavailable === true && Boolean(snapFail.json?.snapshot?.stores),
    'Actions: an owner save that only moves the status or adds a note leaves the seed in charge; a roadmap action dropped from the seed leaves every client seat until the owner restores it (it is then his own, one event), and an owner save that would bring it back measuring a line another way is refused; each action returns its own newest 30 events; a failed read of the stored actions is an error on the actions route and an "unavailable" flag on the snapshot (the rest of the portal still loads), never the seed alone',
    JSON.stringify({ save: southSave.status, title: southAfter.title, clash: [goneSaveClash.status, code(goneSaveClash), goneEditedAfterClash], gone: [admGone.map(a => a.id), ownGone.filter(a => a.archived).map(a => a.id)], bulk: [northBulk.events.length, northBulk.events[0]?.note], added: addedBulk.events.length })
  );

  // Retrying a branch review uses the same conditional insert and revision-bound event.
  stepUpOn();
  const reviewDraft = { ...mkNorth('Check branch costs', { kind: 'amount', fields: ['store_net_contrib'], siteIds: ['tenant_alpha_s1'], baselinePeriod: '2026-09', baselineValue: 160, targetKind: 'none', targetValue: null }),
    reviewKey: '198aad3b-bacb-4feb-a428-284cf2f9a41d', expectedRev: '' };
  const beforeReview = count('client_actions');
  const beforeEvents = count('client_action_events');
  const createdReview = await actPost(hOwner, reviewDraft);
  const repeatedReview = await actPost(hOwner, reviewDraft);
  const changedReview = await actPost(hOwner, { ...reviewDraft, title: 'Changed draft' });
  stepUpOff();
  const reviewAction = createdReview.json?.actions?.find(a => a.id === createdReview.json.id);
  check(reviewAction?.reviewRevised === false && !JSON.stringify(reviewAction).includes('reviewHash')
    && createdReview.status === 200 && repeatedReview.status === 200 && repeatedReview.json.id === createdReview.json.id
    && changedReview.status === 409
    && count('client_actions') === beforeReview + 1 && count('client_action_events') === beforeEvents + 1,
    'Branch review retry writes a single action and event', [createdReview.status, repeatedReview.status].join('/'));

  // -- Owner step-up inside the portal: only an Authenticator code that verifies writes a receipt
  const suShort = await callApi('client/tenant_alpha/auth/step-up', { method: 'POST', body: { totpCode: '12' }, headers: hOwner });
  const suWrong = await callApi('client/tenant_alpha/auth/step-up', { method: 'POST', body: { totpCode: '000000' }, headers: hOwner });
  const receipt = d1.db.prepare("SELECT 1 AS ok FROM edge_kv_store WHERE doc_key = 'stepup_ok:sess-u1'").get();
  check(
    suShort.status === 400 && suWrong.status !== 200 && suWrong.json?.ok === false && !('user' in (suWrong.json || {})) && !receipt,
    'Advisory step-up: the owner verifies with an Authenticator code; a wrong code writes no receipt and the reply never carries the owner seat record',
    JSON.stringify({ short: suShort.status, wrong: suWrong.status })
  );

  // A real Authenticator: enrolled through the Command Center API, then verified from inside the portal
  stepUpOn();
  const totpApi = (body) => callApi('auth/totp', { method: 'POST', body, headers: hOwner });
  const enrBegin = await totpApi({ action: 'enroll_begin' });
  const secret = enrBegin.json?.secret || '';
  const stepNow = () => Math.floor(Date.now() / 30000);
  const enrConfirm = await totpApi({ action: 'enroll_confirm', code: await computeTotpAtStep(secret, stepNow()) });
  stepUpOff();
  const pubBefore = await notesPost(hOwner, { op: 'publish', kind: 'finding', entityKey: 'alpha_south', targetKey: 'F10', body: 'Behind a real code.', lang: 'en' });
  const goodCode = await computeTotpAtStep(secret, stepNow() + 1);
  const suGood = await callApi('client/tenant_alpha/auth/step-up', { method: 'POST', body: { totpCode: goodCode }, headers: hOwner });
  const receiptRow = d1.db.prepare("SELECT payload_json FROM edge_kv_store WHERE doc_key = 'stepup_ok:sess-u1'").get();
  const receiptDoc = receiptRow ? JSON.parse(receiptRow.payload_json) : {};
  const pubAfter = await notesPost(hOwner, { op: 'publish', kind: 'finding', entityKey: 'alpha_south', targetKey: 'F10', body: 'Behind a real code.', lang: 'en' });
  stepUpOff();
  const suReplay = await callApi('client/tenant_alpha/auth/step-up', { method: 'POST', body: { totpCode: goodCode }, headers: hOwner });
  const receiptAfterReplay = d1.db.prepare("SELECT 1 AS ok FROM edge_kv_store WHERE doc_key = 'stepup_ok:sess-u1'").get();
  const suSeat = await callApi('client/tenant_alpha/auth/step-up', { method: 'POST', body: { totpCode: goodCode }, headers: hAdm });
  check(
    enrBegin.status === 200 && Boolean(secret) && enrConfirm.status === 200
      && pubBefore.status === 403 && pubBefore.json?.step_up_required === true
      && suGood.status === 200 && suGood.json?.ok === true && Number(suGood.json?.stepUpExpiresAtMs) > Date.now()
      && JSON.stringify(Object.keys(suGood.json).sort()) === JSON.stringify(['ok', 'stepUpExpiresAtMs'])
      && receiptDoc.userId === 'u1' && pubAfter.status === 200
      && suReplay.status === 401 && suReplay.json?.ok === false && !('user' in (suReplay.json || {})) && !receiptAfterReplay
      && suSeat.status !== 200 && !d1.db.prepare("SELECT 1 AS ok FROM edge_kv_store WHERE doc_key = 'stepup_ok:sess-u1'").get(),
    'Advisory step-up: a valid Authenticator code of the owner writes the receipt of the owner session (reply carries the outcome only) and the publish then goes through; the same code replayed is refused and writes none; a seat cannot use the owner path',
    JSON.stringify({ begin: enrBegin.status, confirm: enrConfirm.status, before: pubBefore.status, good: suGood.status, keys: Object.keys(suGood.json || {}), after: pubAfter.status, replay: suReplay.status, seat: suSeat.status })
  );

  const advSrc = fs.readFileSync(path.join(ROOT, 'functions', '_lib', 'client_portal.js'), 'utf8');
  const iAccess = advSrc.indexOf('const access = await extractAndVerifyClientAccess(request, env, tenantSlug, ownerSession, ctx);\n  if (!access.ok) {');
  check(
    iAccess > 0 && advSrc.indexOf("action === 'advisory/notes'") > iAccess && advSrc.indexOf("action === 'actions'") > iAccess
      && /if \(access\.mode !== 'platform_owner'\) \{\s*return jsonResponse\(\{ ok: false, error: 'Adviser commentary is written by the platform owner only\.' \}, 403\);/.test(advSrc)
      && /await env\.DB\.batch\(\[\s*env\.DB\.prepare\(\s*`INSERT INTO client_actions/.test(advSrc),
    'Advisory routes sit behind the client access check; commentary writes are owner-only; an action change and its event are one batch'
  );
}

console.log(`\nverify_client_portal_edge: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
