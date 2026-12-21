// Shared by the read-only edge and the private operator. No write capability or fixture imports.
import { isValidClientSlug } from './security.js';

const MAX_VERSION = 4 * 1024 * 1024;
const MAX_HISTORY = 2 * MAX_VERSION;
const MAX_EVENTS = 256;
const MAX_LEDGER = 1024 * 1024;
const METRICS = new Map([
  ['stock', ['food', 'packaging', 'waste']],
  ['channels', ['fees', 'sales', 'orders', 'net', 'promotions', 'bank', 'base']],
  // These keys participate in the full private history, never in operatingRows.
  ['branch_sales', ['sales']],
  ['branch_orders', ['orders']]
]);
const branchFeed = feed => feed === 'branch_sales' || feed === 'branch_orders';
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const json = JSON.stringify;
const own = (obj, k) => Object.prototype.hasOwnProperty.call(obj, k);
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const exact = (obj, keys) => object(obj) && Object.keys(obj).length === keys.length && keys.every(k => own(obj, k));
const id = s => typeof s === 'string' && s.length > 0 && s.length <= 64 && s.trim() === s && s !== '*';
const sha = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const positive = n => Number.isSafeInteger(n) && n > 0;
const unique = a => Array.isArray(a) && a.length > 0 && new Set(a).size === a.length;
const equalNames = (a, b) => a.length === b.length && a.every(n => b.includes(n));
const validUntil = (obj, time) => !own(obj, 'expiresAt') || (positive(obj.expiresAt) && obj.expiresAt > time);

export function requireValid(condition, code = 'history') {
  if (!condition) throw new Error(code);
}

export function validateTenant(slug) {
  requireValid(typeof slug === 'string' && slug === slug.trim().toLowerCase() && isValidClientSlug(slug), 'schema');
}

export function rootFor(env, tenant) {
  validateTenant(tenant);
  const roots = JSON.parse(env.OPERATING_ROOTS);
  requireValid(object(roots) && own(roots, tenant) && sha(roots[tenant]), 'unavailable');
  return roots[tenant];
}

export async function digest(data) {
  const input = typeof data === 'string' ? encoder.encode(data) : data;
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', input));
  return Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
}

export function canonical(value) {
  // Arrays retain order, object keys sort by code unit. No caller-supplied toJSON.
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (object(value)) return '{' + Object.keys(value).sort().map(k => json(k) + ':' + canonical(value[k])).join(',') + '}';
  return json(value);
}

export function eventHash(e) {
  return digest(canonical([e.tenant_slug, e.rev, e.prev_hash, e.kind, e.head, e.served, JSON.parse(e.body)]));
}

const keyOf = (tenant, r) => [tenant, r.entity_key, r.site, r.month, r.feed, r.platform ?? null];
function validKey(tenant, key) {
  return Array.isArray(key) && key.length === 6 && key[0] === tenant && id(key[1]) && id(key[2]) &&
    typeof key[3] === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(key[3]) && METRICS.has(key[4]) &&
    (key[4] === 'channels' ? typeof key[5] === 'string' && /^[a-z][a-z0-9_]{0,31}$/.test(key[5]) : key[5] === null);
}

function validRule(tenant, r) {
  return exact(r, ['key', 'currency', 'scale', 'names']) && validKey(tenant, r.key) &&
    typeof r.currency === 'string' && /^[A-Z]{3}$/.test(r.currency) && [0, 2, 3].includes(r.scale) &&
    unique(r.names) && r.names.every(n => METRICS.get(r.key[4]).includes(n)) &&
    (!branchFeed(r.key[4]) || (['KWD', 'SAR'].includes(r.currency) &&
      r.scale === (r.key[4] === 'branch_orders' ? 0 : r.currency === 'KWD' ? 3 : 2)));
}

// A reviewed branch month has one evidence reference for every local business
// date. An explicit signed closure contributes zero. No inferred trading days.
function validBranchEvidence(r) {
  const e = r.evidence, sales = r.feed === 'branch_sales';
  const type = sales ? 'micros.daily.v1' : 'completed_orders.daily.v1';
  const count = new Date(Date.UTC(+r.month.slice(0, 4), +r.month.slice(5), 0)).getUTCDate();
  if (!exact(e, ['source_type', 'basis', 'scope', 'timezone', 'cutoff', 'source_date', 'days']) ||
      e.source_type !== type || e.basis !== (sales ? 'net_sales' : 'completed_orders') ||
      e.scope !== 'all_centers_all_shifts' || !id(e.timezone) || typeof e.cutoff !== 'string' ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(e.cutoff) || typeof e.source_date !== 'string' ||
      !/^\d{4}-\d\d-\d\d$/.test(e.source_date) || !Number.isFinite(Date.parse(e.source_date)) ||
      new Date(e.source_date).toISOString().slice(0, 10) !== e.source_date ||
      e.source_date < r.month + '-' + count || Date.parse(e.source_date) > Date.now() ||
      !Array.isArray(e.days) || e.days.length !== count) return false;
  let sum = 0n, reports = 0;
  const files = new Set();
  for (const [i, d] of e.days.entries()) {
    if (!exact(d, ['day', 'type', 'sha256', 'units']) || d.day !== r.month + '-' + String(i + 1).padStart(2, '0') ||
        !sha(d.sha256) || files.has(d.sha256) || !Number.isSafeInteger(d.units) || (!sales && d.units < 0)) return false;
    if (d.type === type) reports++;
    else if (d.type !== 'signed_closure' || d.units !== 0) return false;
    files.add(d.sha256);
    sum += BigInt(d.units);
  }
  return reports > 0 && sum === BigInt(r.units[sales ? 'sales' : 'orders']);
}

function indexSeed(tenant, doc) {
  requireValid(doc?.tenantSlug === tenant && doc.accountType === 'client' && doc.isolatedFromOwnerApp === true &&
    Array.isArray(doc.entities) && Array.isArray(doc.stores), 'unavailable');
  const entities = new Map(), stores = new Map();
  for (const e of doc.entities) {
    requireValid(id(e?.key) && !entities.has(e.key), 'unavailable');
    entities.set(e.key, e.defaultCurrency);
  }
  for (const st of doc.stores) {
    const site = String(st?.site_id ?? '');
    if (id(site)) stores.set(site, stores.has(site) ? null : st.entity_key);
  }
  return { entities, stores };
}

async function readBytes(bucket, path, limit) {
  const obj = await bucket.get(path);
  requireValid(obj && !(obj.size > limit), 'unavailable');
  const bytes = new Uint8Array(await obj.arrayBuffer());
  requireValid(bytes.length > 0 && bytes.length <= limit, 'unavailable');
  return bytes;
}

export function versionPath(tenant, hash) {
  validateTenant(tenant);
  requireValid(sha(hash), 'schema');
  return `clients/${tenant}/operating/versions/${hash}.json`;
}

export async function versionAt(env, tenant, hash, remaining = MAX_VERSION) {
  const bytes = await readBytes(env.BUCKET, versionPath(tenant, hash), Math.min(remaining, MAX_VERSION));
  requireValid(await digest(bytes) === hash);
  let text, v;
  try {
    text = decoder.decode(bytes);
    v = JSON.parse(text);
    // Wire format is compact JSON.stringify output. Reject duplicate keys and rounded tokens.
    requireValid(json(v) === text, 'schema');
  } catch { throw new Error('schema'); }
  requireValid(exact(v, ['schema', 'tenant_slug', 'companies', 'supersedes', 'rows']) &&
    v.schema === 'isabi.client_operating.version/2' && v.tenant_slug === tenant &&
    unique(v.companies) && v.companies.every(id) && (v.supersedes === null || sha(v.supersedes)) &&
    Array.isArray(v.rows) && v.rows.length <= 20000, 'schema');
  const seen = new Set(), companies = new Set(v.companies);
  for (const r of v.rows) {
    requireValid(r?.feed !== 'pay', 'pay');
    const fields = ['entity_key', 'site', 'month', 'feed', 'currency', 'units', 'source_sha256', 'decision_rev'];
    if (r?.feed === 'channels') fields.push('platform');
    if (branchFeed(r?.feed)) fields.push('evidence');
    requireValid(exact(r, fields), 'schema');
    const key = keyOf(tenant, r);
    requireValid(validKey(tenant, key) && companies.has(r.entity_key) && !seen.has(json(key)) &&
      typeof r.currency === 'string' && /^[A-Z]{3}$/.test(r.currency) && sha(r.source_sha256) && positive(r.decision_rev) &&
      object(r.units) && Object.keys(r.units).length && Object.entries(r.units).every(([n, u]) =>
        METRICS.get(r.feed).includes(n) && Number.isSafeInteger(u) && (n !== 'orders' || u >= 0)), 'schema');
    if (branchFeed(r.feed)) requireValid(validBranchEvidence(r), 'schema');
    seen.add(json(key));
  }
  return { version: v, size: bytes.length };
}

export function emptyLedger(tenant) {
  return { tenant, rules: new Map(), grants: new Map(), sources: new Map(), decisions: new Map(),
    publications: new Map(), sourceScopes: new Map(), held: false, length: 0, bytes: 0, lastTime: 0,
    state: { rev: -1, eventHash: null, head: null, served: null } };
}

// Replay the same transition rules when appending privately and on every fresh request.
export async function applyEvent(log, e) {
  const { state, tenant } = log;
  requireValid(e.tenant_slug === tenant && e.rev === state.rev + 1 && e.prev_hash === state.eventHash &&
    e.rev < MAX_EVENTS && sha(e.event_hash) && await eventHash(e) === e.event_hash);
  const body = JSON.parse(e.body);
  log.length += encoder.encode(e.body).length;
  requireValid(log.length <= MAX_LEDGER && canonical(body) === e.body &&
    exact(body, ['actor', 'at', 'evidence', 'payload']) && id(body.actor) && sha(body.evidence) &&
    positive(body.at) && body.at >= log.lastTime && body.at <= Date.now() && object(body.payload));
  const p = body.payload;
  let { head, served } = state;
  if (e.rev === 0) {
    requireValid(e.kind === 'init' && exact(p, ['policy', 'absent']) && p.absent === true &&
      Array.isArray(p.policy) && p.policy.length);
    log.custodian = body.actor;
    for (const rule of p.policy) {
      requireValid(validRule(tenant, rule) && !log.rules.has(json(rule.key)));
      log.rules.set(json(rule.key), rule);
    }
  } else {
    requireValid(body.actor === log.custodian);
    switch (e.kind) {
      case 'grant': {
        const fields = ['reviewer', 'role', 'scope'];
        if (own(p, 'expiresAt')) fields.push('expiresAt');
        if (p.role === 'reconciliation_countersign') fields.push('forGrant');
        requireValid(exact(p, fields) &&
          id(p.reviewer) && id(p.role) && Array.isArray(p.scope) && p.scope.every(r => validRule(tenant, r)));
        if (p.role === 'reconciliation' || p.role === 'reconciliation_countersign') {
          requireValid(p.reviewer !== log.custodian && p.scope.length > 0 &&
            p.scope.every(rule => rule.key[4] !== 'channels' &&
              canonical(log.rules.get(json(rule.key))) === canonical(rule)));
        }
        if (p.role === 'reconciliation_countersign') {
          const reviewed = [...log.grants.values()].find(g => g.rev === p.forGrant);
          requireValid(reviewed?.active && reviewed.role === 'reconciliation' &&
            reviewed.reviewer !== p.reviewer && canonical(reviewed.scope) === canonical(p.scope));
        }
        log.grants.set(p.reviewer, { ...p, rev: e.rev, active: true });
        break;
      }
      case 'revoke': {
        const grant = [...log.grants.values()].find(g => g.rev === p.grantRev);
        requireValid(grant?.active);
        log.grants.set(grant.reviewer, { ...grant, active: false });
        break;
      }
      case 'source': {
        const m = p.manifest;
        requireValid(Array.isArray(m) && m.length === 7 && validKey(tenant, m[0]) && positive(m[1]) &&
          unique(m[2]) && m[2].every(sha) && json([...m[2]].sort()) === json(m[2]) && m.slice(3).every(sha));
        const key = json(m[0]);
        requireValid(m[1] > (log.sources.get(key)?.revision ?? 0));
        // Retain file provenance even if a later manifest replaces or withdraws a source.
        for (const file of m[2]) {
          if (!log.sourceScopes.has(file)) log.sourceScopes.set(file, key);
          else if (log.sourceScopes.get(file) !== key) log.sourceScopes.set(file, null);
        }
        log.sources.set(key, { revision: m[1], hash: await digest(json(m)), seed: m[6], files: m[2], rev: e.rev, active: true });
        break;
      }
      case 'withdraw': {
        const source = log.sources.get(json(p.key));
        requireValid(source?.active);
        log.sources.set(json(p.key), { ...source, active: false });
        break;
      }
      case 'decision': {
        const d = p.decision;
        requireValid(object(d) && d.tenant_slug === tenant && validKey(tenant, keyOf(tenant, d)));
        const key = json(keyOf(d.tenant_slug, d));
        requireValid((log.decisions.get(key)?.rev ?? null) === p.priorRev);
        log.decisions.set(key, { decision: d, rev: e.rev, at: body.at });
        break;
      }
      case 'hold':
        log.held = true;
        break;
      case 'publish':
        requireValid(!log.held && p.status === 'approved' && p.first === (head === null) && p.previous === head &&
          id(p.author) && p.author !== log.custodian && sha(e.head) && p.hash === e.head && !log.publications.has(e.head) &&
          sha(p.seed) && sha(p.refs) && log.publications.size < 16);
        head = served = e.head;
        log.servedRev = e.rev;
        // Snapshot the grants and decisions as they stood at publication. Transitions
        // replace entries instead of mutating them. Withdrawal still applies at read time.
        log.publications.set(head, {
          ...p, at: body.at,
          authority: {
            tenant, seed: p.seed, custodian: log.custodian, rules: log.rules,
            sources: new Map(log.sources), grants: new Map(log.grants), decisions: new Map(log.decisions)
          }
        });
        break;
      case 'rollback':
        requireValid(!log.held && (p.target === null || log.publications.has(p.target)));
        served = p.target;
        log.servedRev = e.rev;
        break;
      default: throw new Error('history');
    }
  }
  requireValid(e.head === head && e.served === served);
  log.lastTime = body.at;
  log.state = { rev: e.rev, eventHash: e.event_hash, head, served };
}

export async function readLedger(env, tenant) {
  const root = rootFor(env, tenant);
  const result = await env.DB.prepare(
    'SELECT tenant_slug,rev,prev_hash,kind,head,served,body,event_hash FROM client_operating_events WHERE tenant_slug=?1 ORDER BY rev LIMIT 257'
  ).bind(tenant).all();
  requireValid(result.results?.length && result.results.length <= MAX_EVENTS && result.results[0].event_hash === root);
  const log = emptyLedger(tenant);
  for (const e of result.results) await applyEvent(log, e);
  return log;
}

export function referenceHash(v) {
  return digest(json(v.rows.map(r => [r.decision_rev, r.source_sha256])));
}

async function latest(env, tenant) {
  const row = await env.DB.prepare(
    'SELECT e.rev,e.event_hash,e.head,e.served,t.sha256,t.r2_key,' +
    ' EXISTS(SELECT 1 FROM client_workbooks WHERE tenant_slug=?1) AS workbook' +
    ' FROM client_operating_events e JOIN client_tenants t ON t.tenant_slug=e.tenant_slug' +
    ' WHERE e.tenant_slug=?1 ORDER BY e.rev DESC LIMIT 1'
  ).bind(tenant).first();
  requireValid(row && row.workbook === 0 && sha(row.sha256) && row.r2_key === `clients/${tenant}/seed.json`, 'unavailable');
  return row;
}

export async function confirm(env, log) {
  const row = await latest(env, log.tenant);
  requireValid(row.rev === log.state.rev && row.event_hash === log.state.eventHash &&
    row.head === log.state.head && row.served === log.state.served && (!log.seed || log.seed === row.sha256), 'stale');
  return row;
}

export async function verifyHistory(env, log, target, doc) {
  requireValid(!log.held);
  const row = await confirm(env, log);
  // Only the registered private baseline is eligible. A workbook, fallback seed or
  // in-flight metadata change must never inherit decisions for another snapshot.
  const bytes = await readBytes(env.BUCKET, row.r2_key, 32 * 1024 * 1024);
  log.seed = await digest(bytes);
  requireValid(log.seed === row.sha256, 'unavailable');
  const parsed = JSON.parse(decoder.decode(bytes));
  requireValid(doc === undefined || json(doc) === json(parsed), 'unavailable');
  log.index = indexSeed(log.tenant, parsed);
  let selected;
  for (const [hash, receipt] of log.publications) {
    const { version, size } = await versionAt(env, log.tenant, hash, MAX_HISTORY - log.bytes);
    log.bytes += size;
    requireValid(version.supersedes === receipt.previous && await referenceHash(version) === receipt.refs);
    requireValid(version.rows.every(r => authorized(receipt.authority, r, receipt.author, receipt.at)));
    if (hash === target) selected = version;
  }
  requireValid(target === null || selected);
  return selected;
}

export function canAppend(log, size) {
  requireValid(log.bytes + size <= MAX_HISTORY && log.publications.size < 16);
}

function authorized(log, r, author, now) {
  const key = json(keyOf(log.tenant, r));
  const rule = log.rules.get(key);
  const record = log.decisions.get(key);
  const d = record?.decision;
  const src = log.sources.get(key);
  const grant = log.grants.get(d?.reviewer);
  if (!rule || !src?.active || !grant?.active || !d || d.status !== 'approved' ||
      record.rev !== r.decision_rev || src.hash !== r.source_sha256 || src.seed !== log.seed ||
      src.rev >= record.rev || grant.rev >= record.rev || grant.rev !== d.grant_rev ||
      grant.role !== 'finance' || new Set([d.reviewer, author, log.custodian].map(p => p.toLowerCase())).size !== 3 ||
      !validUntil(grant, now) || !validUntil(d, now) || rule.currency !== r.currency ||
      !equalNames(rule.names, Object.keys(r.units))) return false;
  if (branchFeed(r.feed)) {
    const files = r.evidence.days.map(day => day.sha256).sort();
    if (json(files) !== json(src.files) || files.includes(log.seed)) return false;
  }
  const scopes = grant.scope.filter(s => json(s.key) === key);
  if (scopes.length !== 1 || scopes[0].currency !== rule.currency || scopes[0].scale !== rule.scale ||
      !equalNames(scopes[0].names, rule.names)) return false;
  const { decision_rev, ...fields } = r;
  const expected = { ...fields, tenant_slug: log.tenant, reviewer: grant.reviewer, grant_rev: grant.rev, status: 'approved' };
  if (own(d, 'expiresAt')) expected.expiresAt = d.expiresAt;
  return canonical(d) === canonical(expected);
}

// Structural errors close the envelope. A row decision cannot authorize even a subset
// of a mismatched row, nor invalidate a separate, properly authorized row.
export function project(log, version, author, now = Date.now()) {
  const { entities, stores } = log.index;
  requireValid(version.companies.every(c => entities.has(c)), 'schema');
  const rows = [], eligible = [];
  for (const r of version.rows) {
    requireValid(stores.get(r.site) === r.entity_key && entities.get(r.entity_key) === r.currency, 'schema');
    if (!authorized(log, r, author, now)) continue;
    const key = keyOf(log.tenant, r);
    if (branchFeed(r.feed)) {
      eligible.push(key);
      continue;
    }
    const rule = log.rules.get(json(key));
    const { entity_key, site, month, feed, currency } = r;
    const metrics = {};
    for (const name of METRICS.get(feed)) {
      if (!own(r.units, name)) continue;
      const scale = name === 'orders' ? 0 : rule.scale;
      const value = r.units[name] / 10 ** scale;
      requireValid(Number(value.toFixed(scale).replace('.', '')) === r.units[name], 'schema');
      metrics[name] = value;
    }
    const row = { entity_key, site, month, feed, currency, metrics };
    if (r.platform) row.platform = r.platform;
    rows.push(row);
    eligible.push(key);
  }
  return { rows, eligible, ok: eligible.length === version.rows.length };
}
