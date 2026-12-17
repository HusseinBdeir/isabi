/**
 * ISABI Systems: client operating aggregates, private read path.
 * One export, loadClientOperating(env, tenantSlug, access, doc). It only reads private env.BUCKET objects, never
 * writes and never throws, and returns [] unless every rule holds. Contract and operator steps: build/client_operating.md
 */

import { isValidClientSlug } from './security.js';

const POINTER_SCHEMA = 'isabi.client_operating.pointer/1';
const VERSION_SCHEMA = 'isabi.client_operating.version/1';
const POINTER_KEYS = ['schema', 'tenant_slug', 'version'];
const VERSION_KEYS = ['schema', 'tenant_slug', 'companies', 'state', 'finance_signoff', 'disclosure_review', 'supersedes', 'rows'];
const ROW_KEYS = new Set(['entity_key', 'site', 'month', 'feed', 'currency', 'metrics', 'platform']);
const FEED_METRICS = new Map([
  ['stock', ['food', 'packaging', 'waste']],
  ['pay', ['cost', 'workers', 'due', 'overtime', 'overtime_workers']],
  ['channels', ['fees', 'sales', 'orders', 'net', 'promotions', 'bank', 'base']]
]);
const MAX_POINTER_BYTES = 1024;
const MAX_VERSION_BYTES = 4 * 1024 * 1024;
const MAX_ROWS = 20000;
const MIN_PAY_GROUP = 5;
const MAX_DIFF_DEPTH = 6;
const ANCESTOR_CACHE_MAX = 32;
const SHA_RE = /^[a-f0-9]{64}$/;
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,63}$/;
const PLATFORM_RE = /^[a-z][a-z0-9_]{0,31}$/;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const READ_ROLES = /^(owner|admin|executive|controller|viewer)$/i;
const PAY_ROLES = /^(owner|admin)$/i;
const UTF8 = new TextDecoder('utf-8', { fatal: true });
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// Worker counts of verified ancestors, keyed by tenant and content hash (immutable, so safe to keep per isolate)
const ancestorCache = new Map();

export async function loadClientOperating(env, tenantSlug, access, doc) {
  try {
    return await loadScopedRows(env, tenantSlug, access, doc);
  } catch (_) {
    return [];
  }
}

async function loadScopedRows(env, tenantSlug, access, doc) {
  const slug = typeof tenantSlug === 'string' ? tenantSlug : '';
  if (!slug || slug !== slug.trim().toLowerCase() || !isValidClientSlug(slug)) return [];
  const scope = readScope(access, slug);
  const index = scope && indexDoc(doc, slug);
  const bucket = env && env.BUCKET;
  if (!index || !bucket || typeof bucket.get !== 'function') return [];

  const pointer = parseJson(await readBytes(bucket, `clients/${slug}/operating/current.json`, MAX_POINTER_BYTES));
  if (!hasExactKeys(pointer, POINTER_KEYS) || pointer.schema !== POINTER_SCHEMA || pointer.tenant_slug !== slug
      || typeof pointer.version !== 'string' || !SHA_RE.test(pointer.version)) return [];
  const version = await loadVersion(bucket, slug, pointer.version);
  if (!version) return [];
  for (const company of version.companies) if (!index.entities.has(company)) return [];
  for (const row of version.rows) if (index.siteEntity.get(row.site) !== row.entity_key || index.entities.get(row.entity_key) !== row.currency) return [];

  const visible = version.rows.filter(r => scope.all || scope.allowed.has(r.entity_key));
  let blocked = null;
  if (scope.pay && visible.some(r => r.feed === 'pay')) blocked = await differencingBlocks(bucket, slug, version);
  const out = [];
  for (const r of visible) {
    if (r.feed === 'pay') {
      const workers = r.metrics.workers;
      if (!blocked || blocked.has(r.key) || !Number.isInteger(workers) || workers < MIN_PAY_GROUP) continue;
    }
    if (!Object.keys(r.metrics).length) continue;
    const row = { entity_key: r.entity_key, site: r.site, month: r.month, feed: r.feed, currency: r.currency, metrics: { ...r.metrics } };
    if (r.platform) row.platform = r.platform;
    out.push(row);
  }
  const cmp = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
  return out.sort((a, b) => cmp(a.entity_key, b.entity_key) || cmp(a.site, b.site) || cmp(a.month, b.month)
    || cmp(a.feed, b.feed) || cmp(a.platform || '', b.platform || ''));
}

function readScope(access, slug) {
  if (!isPlainObject(access) || access.ok !== true || access.tenantSlug !== slug) return null;
  const ents = Array.isArray(access.allowedEntities) ? access.allowedEntities.filter(e => typeof e === 'string' && e) : [];
  if (!ents.length) return null;
  const all = ents.includes('*');
  const role = String(access.role || '').trim();
  let pay;
  if (access.mode === 'platform_owner') pay = all;
  else if (access.mode === 'client_seat' && READ_ROLES.test(role)) pay = all && PAY_ROLES.test(role);
  else return null;
  return { all, allowed: new Set(ents), pay };
}

function indexDoc(doc, slug) {
  if (!isPlainObject(doc) || doc.accountType !== 'client' || doc.isolatedFromOwnerApp !== true
      || String(doc.tenantSlug || '').toLowerCase() !== slug || !Array.isArray(doc.entities) || !Array.isArray(doc.stores)) return null;
  const entities = new Map();
  for (const e of doc.entities) if (e && typeof e.key === 'string' && e.key.trim()) entities.set(e.key.trim(), e.defaultCurrency);
  const siteEntity = new Map();
  for (const st of doc.stores) {
    if (!st || st.site_id == null) continue;
    const id = String(st.site_id).trim();
    const ek = String(st.entity_key || '').trim();
    if (!id || !ek) continue;
    // A site id listed under two companies is ambiguous and never matches
    siteEntity.set(id, siteEntity.has(id) && siteEntity.get(id) !== ek ? null : ek);
  }
  return { entities, siteEntity };
}

async function readBytes(bucket, key, maxBytes) {
  const obj = await bucket.get(key);
  if (!obj || typeof obj.arrayBuffer !== 'function') return null;
  if (typeof obj.size === 'number' && obj.size > maxBytes) return null;
  const bytes = new Uint8Array(await obj.arrayBuffer());
  return bytes.byteLength > maxBytes ? null : bytes;
}

function parseJson(bytes) {
  if (!bytes) return undefined;
  try {
    return JSON.parse(UTF8.decode(bytes));
  } catch (_) {
    return undefined;
  }
}

async function sha256Hex(bytes) {
  const dig = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  let hex = '';
  for (const b of dig) hex += b.toString(16).padStart(2, '0');
  return hex;
}

async function loadVersion(bucket, slug, sha) {
  if (!SHA_RE.test(sha)) return null;
  const bytes = await readBytes(bucket, `clients/${slug}/operating/versions/${sha}.json`, MAX_VERSION_BYTES);
  if (!bytes || (await sha256Hex(bytes)) !== sha) return null;
  return parseVersion(parseJson(bytes), slug);
}

function parseVersion(v, slug) {
  if (!hasExactKeys(v, VERSION_KEYS) || v.schema !== VERSION_SCHEMA || v.tenant_slug !== slug || v.state !== 'approved') return null;
  if (!isRef(v.finance_signoff) || (v.disclosure_review !== null && !isRef(v.disclosure_review))) return null;
  if (v.supersedes !== null && (typeof v.supersedes !== 'string' || !SHA_RE.test(v.supersedes))) return null;
  if (!Array.isArray(v.companies) || !v.companies.length || !v.companies.every(isKey)) return null;
  const companies = new Set(v.companies);
  if (companies.size !== v.companies.length || !Array.isArray(v.rows) || v.rows.length > MAX_ROWS) return null;
  const rows = [];
  const seen = new Set();
  for (const raw of v.rows) {
    const row = parseRow(raw, companies);
    if (!row || seen.has(row.key)) return null;
    seen.add(row.key);
    rows.push(row);
  }
  if (v.disclosure_review === null && rows.some(r => r.feed === 'pay')) return null;
  return { companies: [...companies], supersedes: v.supersedes, rows };
}

function parseRow(r, companies) {
  if (!isPlainObject(r) || !Object.keys(r).every(k => ROW_KEYS.has(k))) return null;
  const { entity_key: ek, site, month, feed, metrics } = r;
  if (!isKey(ek) || !companies.has(ek) || !isKey(site) || typeof month !== 'string' || !MONTH_RE.test(month)) return null;
  if (typeof r.currency !== 'string' || !/^[A-Z]{3}$/.test(r.currency)) return null;
  const names = typeof feed === 'string' ? FEED_METRICS.get(feed) : undefined;
  if (!names || !isPlainObject(metrics) || !Object.keys(metrics).every(k => names.includes(k))) return null;
  const hasPlatform = hasOwn(r, 'platform');
  if (feed === 'channels' ? !(typeof r.platform === 'string' && PLATFORM_RE.test(r.platform)) : hasPlatform) return null;
  const out = {};
  for (const name of names) {
    if (!hasOwn(metrics, name) || metrics[name] === null) continue;
    if (typeof metrics[name] !== 'number' || !Number.isFinite(metrics[name])) return null;
    out[name] = metrics[name];
  }
  if (feed === 'pay') {
    if (!Number.isInteger(out.overtime_workers) || out.overtime_workers < MIN_PAY_GROUP
        || out.overtime_workers > out.workers) delete out.overtime;
    delete out.overtime_workers;
  }
  const platform = feed === 'channels' ? r.platform : '';
  return { key: JSON.stringify([ek, site, month, feed, platform]), entity_key: ek, site, month, feed, currency: r.currency, platform, metrics: out };
}

// Pay keys whose worker count moved by 1 to 4 against any recent published ancestor, or null when the chain cannot be verified
async function differencingBlocks(bucket, slug, version) {
  const current = payWorkers(version.rows);
  const blocked = new Set();
  const seen = new Set();
  let next = version.supersedes;
  for (let depth = 0; next && depth < MAX_DIFF_DEPTH; depth++) {
    if (seen.has(next)) return null;
    seen.add(next);
    const prev = await loadAncestor(bucket, slug, next);
    if (!prev) return null;
    for (const [key, before] of prev.workers) {
      const now = current.get(key);
      if (now === undefined || before < MIN_PAY_GROUP) continue;
      const delta = Math.abs(now - before);
      if (delta > 0 && delta < MIN_PAY_GROUP) blocked.add(key);
    }
    next = prev.supersedes;
  }
  return next ? null : blocked;
}

async function loadAncestor(bucket, slug, sha) {
  const cacheKey = `${slug}/${sha}`;
  if (ancestorCache.has(cacheKey)) return ancestorCache.get(cacheKey);
  let version = null;
  try {
    version = await loadVersion(bucket, slug, sha);
  } catch (_) {
    return null;
  }
  if (!version) return null;
  const entry = { supersedes: version.supersedes, workers: payWorkers(version.rows) };
  if (ancestorCache.size >= ANCESTOR_CACHE_MAX) ancestorCache.delete(ancestorCache.keys().next().value);
  ancestorCache.set(cacheKey, entry);
  return entry;
}

function payWorkers(rows) {
  const out = new Map();
  for (const r of rows) if (r.feed === 'pay' && Number.isInteger(r.metrics.workers)) out.set(r.key, r.metrics.workers);
  return out;
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function hasExactKeys(obj, keys) {
  if (!isPlainObject(obj)) return false;
  const own = Object.keys(obj);
  return own.length === keys.length && keys.every(k => hasOwn(obj, k));
}

function isKey(v) {
  return typeof v === 'string' && v.length > 0 && v.length <= 64 && v === v.trim() && v !== '*';
}

function isRef(v) {
  return typeof v === 'string' && REF_RE.test(v);
}
