// Offline test for functions/_lib/client_operating.js (contract: build/client_operating.md). Synthetic fixtures only.
// Covers: single export, default [], role and entity grants and denials, tenant/company/site isolation, malformed
// pointer and version objects, checksum mismatch, approval and sign-off gates, unknown fields, finite metrics, safe
// platforms, pay group >= 5, version differencing over the supersedes chain, rollback via the pointer, read-only access.
// Run: node build/verify_client_operating_edge.mjs

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as mod from '../functions/_lib/client_operating.js';

const { loadClientOperating } = mod;
const T = 'alpha';
const OTHER = 'omega';
const N = 'alpha_north';
const S = 'alpha_south';
const enc = new TextEncoder();
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

let passed = 0;
const failures = [];
async function check(name, fn) {
  try {
    await fn();
    passed++;
  } catch (e) {
    failures.push(`${name}: ${e && e.message ? e.message : e}`);
  }
}

function makeBucket() {
  const store = new Map();
  const reads = [];
  let writes = 0;
  return {
    store,
    reads,
    failKeys: new Set(),
    writeCount: () => writes,
    async get(key) {
      reads.push(String(key));
      if (this.failKeys.has(String(key))) throw new Error('synthetic read failure');
      const u8 = store.get(String(key));
      if (!u8) return null;
      return { size: u8.byteLength, async arrayBuffer() { return u8.slice().buffer; } };
    },
    async put() { writes++; },
    async delete() { writes++; }
  };
}

const versionKey = (slug, h) => `clients/${slug}/operating/versions/${h}.json`;
function putRaw(bucket, slug, bytes) {
  const h = sha(bytes);
  bucket.store.set(versionKey(slug, h), bytes);
  return h;
}
const publish = (bucket, slug, version) => putRaw(bucket, slug, enc.encode(JSON.stringify(version)));
function pointRaw(bucket, slug, text) {
  bucket.store.set(`clients/${slug}/operating/current.json`, enc.encode(text));
}
const point = (bucket, slug, h, over = {}) =>
  pointRaw(bucket, slug, JSON.stringify({ schema: 'isabi.client_operating.pointer/1', tenant_slug: slug, version: h, ...over }));

function makeDoc(slug = T) {
  return {
    accountType: 'client',
    tenantSlug: slug,
    isolatedFromOwnerApp: true,
    entities: [{ key: `${slug}_group` }, { key: N, defaultCurrency: 'KWD' }, { key: S, defaultCurrency: 'KWD' }],
    stores: [
      { site_id: 'n1', entity_key: N },
      { site_id: 'n2', entity_key: N },
      { site_id: 's1', entity_key: S }
    ]
  };
}

const baseRows = () => [
  { entity_key: N, site: 'n1', currency: 'KWD', month: '2026-08', feed: 'stock', metrics: { food: 100.5, packaging: 20, waste: 3.25 } },
  { entity_key: N, site: 'n1', currency: 'KWD', month: '2026-09', feed: 'stock', metrics: { food: 90, packaging: null, waste: 4 } },
  { entity_key: N, site: 'n2', currency: 'KWD', month: '2026-09', feed: 'stock', metrics: { food: null } },
  { entity_key: S, site: 's1', currency: 'KWD', month: '2026-09', feed: 'stock', metrics: { food: 50 } },
  { entity_key: N, site: 'n1', currency: 'KWD', month: '2026-09', feed: 'pay', metrics: { cost: 1000, workers: 10, due: 900, overtime: 50, overtime_workers: 5 } },
  { entity_key: N, site: 'n2', currency: 'KWD', month: '2026-09', feed: 'pay', metrics: { cost: 300, workers: 4, due: 280, overtime: 0 } },
  { entity_key: S, site: 's1', currency: 'KWD', month: '2026-09', feed: 'pay', metrics: { cost: 500, workers: 5 } },
  { entity_key: N, site: 'n1', currency: 'KWD', month: '2026-09', feed: 'channels', platform: 'aggregator_b', metrics: { sales: 100 } },
  { entity_key: N, site: 'n1', currency: 'KWD', month: '2026-09', feed: 'channels', platform: 'aggregator_a', metrics: { fees: -12.5, sales: 400, orders: 37, net: 380, promotions: 5, bank: 380, base: 400 } },
  { entity_key: S, site: 's1', currency: 'KWD', month: '2026-09', feed: 'channels', platform: 'aggregator_a', metrics: { sales: 250, orders: 20 } }
];

const makeVersion = (over = {}) => ({
  schema: 'isabi.client_operating.version/1',
  tenant_slug: T,
  companies: [N, S],
  state: 'approved',
  finance_signoff: 'FS-TEST-0001',
  disclosure_review: 'DR-TEST-0001',
  supersedes: null,
  rows: baseRows(),
  ...over
});

const row = (entity_key, site, month, feed, metrics, platform) =>
  (platform ? { entity_key, site, month, feed, currency: 'KWD', metrics, platform } : { entity_key, site, month, feed, currency: 'KWD', metrics });
const EXPECTED_ALL = [
  row(N, 'n1', '2026-08', 'stock', { food: 100.5, packaging: 20, waste: 3.25 }),
  row(N, 'n1', '2026-09', 'channels', { fees: -12.5, sales: 400, orders: 37, net: 380, promotions: 5, bank: 380, base: 400 }, 'aggregator_a'),
  row(N, 'n1', '2026-09', 'channels', { sales: 100 }, 'aggregator_b'),
  row(N, 'n1', '2026-09', 'pay', { cost: 1000, workers: 10, due: 900, overtime: 50 }),
  row(N, 'n1', '2026-09', 'stock', { food: 90, waste: 4 }),
  row(S, 's1', '2026-09', 'channels', { sales: 250, orders: 20 }, 'aggregator_a'),
  row(S, 's1', '2026-09', 'pay', { cost: 500, workers: 5 }),
  row(S, 's1', '2026-09', 'stock', { food: 50 })
];
const noPay = rows => rows.filter(r => r.feed !== 'pay');
const only = (rows, ek) => rows.filter(r => r.entity_key === ek);

const acc = (mode, role, allowedEntities, over = {}) => ({
  ok: true, mode, tenantSlug: T, sessionId: 'sid-test', userId: 'user-test', email: 'seat@example.test',
  fullName: 'Synthetic Seat', role, allowedEntities, canWritePresets: false, ...over
});
const OWNER = acc('platform_owner', 'Platform Owner', ['*']);
const ADMIN = acc('client_seat', 'Admin', ['*']);
const OWNER_SEAT = acc('client_seat', 'Owner', ['*']);
const ADMIN_NORTH = acc('client_seat', 'Admin', [N]);
const EXEC = acc('client_seat', 'Executive', ['*']);
const CONTROLLER_SOUTH = acc('client_seat', 'Controller', [S]);
const VIEWER_NORTH = acc('client_seat', 'Viewer', [N]);

function setup(version = makeVersion()) {
  const bucket = makeBucket();
  const h = publish(bucket, T, version);
  point(bucket, T, h);
  return { bucket, h, env: { BUCKET: bucket } };
}
const run = (env, access, doc = makeDoc(), slug = T) => loadClientOperating(env, slug, access, doc);

// 1. Surface
await check('only loadClientOperating is exported', async () => {
  assert.deepEqual(Object.keys(mod), ['loadClientOperating']);
});
await check('defaults to [] without configuration', async () => {
  assert.deepEqual(await loadClientOperating(), []);
  assert.deepEqual(await run({}, OWNER), []);
  assert.deepEqual(await run(null, OWNER), []);
  assert.deepEqual(await run({ BUCKET: makeBucket() }, OWNER), []);
  const b = makeBucket();
  point(b, T, sha(enc.encode('never published')));
  assert.deepEqual(await run({ BUCKET: b }, OWNER), []);
});

// 2. Grants
await check('platform owner gets every approved aggregate, sorted, small pay group suppressed', async () => {
  const { env } = setup();
  const out = await run(env, OWNER);
  assert.deepEqual(out, EXPECTED_ALL);
  for (const r of out) {
    assert.deepEqual(Object.keys(r), r.feed === 'channels'
      ? ['entity_key', 'site', 'month', 'feed', 'currency', 'metrics', 'platform']
      : ['entity_key', 'site', 'month', 'feed', 'currency', 'metrics']);
  }
});
await check('Admin and Owner seats with all companies get pay', async () => {
  const { env } = setup();
  assert.deepEqual(await run(env, ADMIN), EXPECTED_ALL);
  assert.deepEqual(await run(env, OWNER_SEAT), EXPECTED_ALL);
});
await check('Admin limited to one company gets that company without pay', async () => {
  const { env } = setup();
  assert.deepEqual(await run(env, ADMIN_NORTH), noPay(only(EXPECTED_ALL, N)));
});
await check('Executive, Controller and Viewer never get pay and stay in their companies', async () => {
  const { env } = setup();
  assert.deepEqual(await run(env, EXEC), noPay(EXPECTED_ALL));
  assert.deepEqual(await run(env, CONTROLLER_SOUTH), noPay(only(EXPECTED_ALL, S)));
  assert.deepEqual(await run(env, VIEWER_NORTH), noPay(only(EXPECTED_ALL, N)));
  assert.deepEqual(await run(env, acc('client_seat', 'viewer', ['alpha_east'])), []);
});

// 3. Denials
await check('denied callers get []', async () => {
  const { env } = setup();
  const denied = [
    null, undefined, {}, 'ok', { ...OWNER, ok: false }, { ...ADMIN, ok: 'true' },
    { ...ADMIN, tenantSlug: OTHER }, { ...ADMIN, tenantSlug: undefined }, { ...ADMIN, tenantSlug: 'ALPHA' },
    { ...ADMIN, role: 'Supervisor' }, { ...ADMIN, role: 'Custom' }, { ...ADMIN, role: '' }, { ...ADMIN, role: 'Admin Viewer' },
    { ...ADMIN, mode: 'owner_session' }, { ...ADMIN, mode: undefined },
    { ...ADMIN, allowedEntities: [] }, { ...ADMIN, allowedEntities: '*' }, { ...ADMIN, allowedEntities: undefined }
  ];
  for (const a of denied) assert.deepEqual(await run(env, a), [], JSON.stringify(a));
  for (const slug of ['ALPHA', ' alpha', 'app', '', 'a', '../alpha', null]) {
    assert.deepEqual(await loadClientOperating(env, slug, { ...OWNER, tenantSlug: slug }, makeDoc()), [], String(slug));
  }
});

// 4. Snapshot document binding
await check('doc tenant, isolation markers and store map are enforced', async () => {
  const { env } = setup();
  const docs = [
    null, [], { ...makeDoc(), tenantSlug: OTHER }, { ...makeDoc(), accountType: 'owner' },
    { ...makeDoc(), isolatedFromOwnerApp: undefined }, { ...makeDoc(), entities: undefined }, { ...makeDoc(), stores: undefined },
    // a scoped doc (other company's stores removed) fails the site check: the parent must pass the unscoped doc
    { ...makeDoc(), stores: makeDoc().stores.filter(s => s.entity_key === N) },
    // site reassigned to the other company, and a site listed under two companies
    { ...makeDoc(), stores: [{ site_id: 'n1', entity_key: S }, { site_id: 'n2', entity_key: N }, { site_id: 's1', entity_key: S }] },
    { ...makeDoc(), stores: [...makeDoc().stores, { site_id: 'n1', entity_key: S }] },
    { ...makeDoc(), entities: [{ key: N }] }
  ];
  for (const d of docs) assert.deepEqual(await run(env, OWNER, d), []);
});

// 5. Pointer
await check('malformed pointers fail closed', async () => {
  const { bucket, h, env } = setup();
  const variants = [
    'not json', '[]', 'null', JSON.stringify({ schema: 'isabi.client_operating.pointer/1', tenant_slug: T }),
    JSON.stringify({ schema: 'isabi.client_operating.pointer/1', tenant_slug: T, version: h, note: 'x' }),
    JSON.stringify({ schema: 'isabi.client_operating.pointer/2', tenant_slug: T, version: h }),
    JSON.stringify({ schema: 'isabi.client_operating.pointer/1', tenant_slug: OTHER, version: h }),
    JSON.stringify({ schema: 'isabi.client_operating.pointer/1', tenant_slug: T, version: h.toUpperCase() }),
    JSON.stringify({ schema: 'isabi.client_operating.pointer/1', tenant_slug: T, version: h.slice(0, 40) }),
    JSON.stringify({ schema: 'isabi.client_operating.pointer/1', tenant_slug: T, version: `../${h}` }),
    JSON.stringify({ schema: 'isabi.client_operating.pointer/1', tenant_slug: T, version: h }) + ' '.repeat(2048)
  ];
  for (const text of variants) {
    pointRaw(bucket, T, text);
    assert.deepEqual(await run(env, OWNER), [], text.slice(0, 80));
  }
  point(bucket, T, h);
  assert.deepEqual(await run(env, OWNER), EXPECTED_ALL);
});

// 6. Content address
await check('checksum mismatch and tampering fail closed', async () => {
  const { bucket, h, env } = setup();
  const bytes = bucket.store.get(versionKey(T, h));
  const fake = sha(enc.encode('other content'));
  bucket.store.set(versionKey(T, fake), bytes);
  point(bucket, T, fake);
  assert.deepEqual(await run(env, OWNER), []);
  const tampered = enc.encode(new TextDecoder().decode(bytes).replace('"food":50', '"food":51'));
  assert.notDeepEqual(tampered, bytes);
  bucket.store.set(versionKey(T, h), tampered);
  point(bucket, T, h);
  assert.deepEqual(await run(env, OWNER), []);
});

// 7. Version contract
await check('every version contract violation refuses the whole version', async () => {
  const mutate = (fn) => { const v = makeVersion(); fn(v); return v; };
  const firstPay = v => v.rows.find(r => r.feed === 'pay');
  const firstStock = v => v.rows.find(r => r.feed === 'stock');
  const firstChan = v => v.rows.find(r => r.feed === 'channels');
  const cases = {
    'state review': v => { v.state = 'review'; },
    'state draft': v => { v.state = 'draft'; },
    'state missing': v => { delete v.state; },
    'signoff null': v => { v.finance_signoff = null; },
    'signoff short': v => { v.finance_signoff = 'x'; },
    'signoff spaced': v => { v.finance_signoff = 'FS 0001'; },
    'disclosure key missing': v => { delete v.disclosure_review; },
    'pay without disclosure review': v => { v.disclosure_review = null; },
    'supersedes missing': v => { delete v.supersedes; },
    'supersedes malformed': v => { v.supersedes = 'abc'; },
    'source metadata key': v => { v.source_files = ['synthetic.xlsx']; },
    'reviewer key': v => { v.reviewer = 'Synthetic Reviewer'; },
    'schema': v => { v.schema = 'isabi.client_operating.version/2'; },
    'tenant': v => { v.tenant_slug = OTHER; },
    'companies empty': v => { v.companies = []; },
    'companies duplicate': v => { v.companies = [N, N, S]; },
    'company not in doc': v => { v.companies = [N, S, 'alpha_east']; },
    'company wildcard': v => { v.companies = ['*']; },
    'row outside companies': v => { v.companies = [N]; },
    'cross-company site': v => { v.rows.push({ entity_key: S, site: 'n1', month: '2026-10', feed: 'stock', metrics: { food: 1 } }); },
    'unknown site': v => { v.rows.push({ entity_key: N, site: 'shared_all', month: '2026-10', feed: 'stock', metrics: { food: 1 } }); },
    'padded entity key': v => { firstStock(v).entity_key = ` ${N}`; },
    'missing currency': v => { delete firstStock(v).currency; },
    'wrong currency': v => { firstStock(v).currency = 'SAR'; },
    'row extra key': v => { firstStock(v).sheet = 'Sheet1'; },
    'row staff key': v => { firstPay(v).employee = 'Synthetic Person'; },
    'pay staff metric': v => { firstPay(v).metrics.employee_name = 1; },
    'stock unknown metric': v => { firstStock(v).metrics.labour = 1; },
    'metric string': v => { firstStock(v).metrics.food = '12'; },
    'metric boolean': v => { firstStock(v).metrics.food = true; },
    'metric object': v => { firstStock(v).metrics.food = { value: 1 }; },
    'metrics array': v => { firstStock(v).metrics = [1]; },
    'metrics missing': v => { delete firstStock(v).metrics; },
    'row array': v => { v.rows.push([N, 'n1']); },
    'month 13': v => { firstStock(v).month = '2026-13'; },
    'month short': v => { firstStock(v).month = '2026-9'; },
    'month number': v => { firstStock(v).month = 202609; },
    'feed unknown': v => { firstStock(v).feed = 'labour'; },
    'feed missing': v => { delete firstStock(v).feed; },
    'platform on stock': v => { firstStock(v).platform = 'aggregator_a'; },
    'platform on pay': v => { firstPay(v).platform = 'aggregator_a'; },
    'channels without platform': v => { delete firstChan(v).platform; },
    'platform spaces': v => { firstChan(v).platform = 'Aggregator A'; },
    'platform path': v => { firstChan(v).platform = '../x'; },
    'platform markup': v => { firstChan(v).platform = '<b>'; },
    'platform long': v => { firstChan(v).platform = 'a'.repeat(40); },
    'platform empty': v => { firstChan(v).platform = ''; },
    'duplicate row': v => { v.rows.push(JSON.parse(JSON.stringify(firstStock(v)))); },
    'rows object': v => { v.rows = {}; },
    'rows null': v => { v.rows = null; }
  };
  for (const [name, fn] of Object.entries(cases)) {
    const { env } = setup(mutate(fn));
    assert.deepEqual(await run(env, OWNER), [], name);
  }
});
await check('non-finite, invalid UTF-8, non-object and oversize versions fail closed', async () => {
  const good = JSON.stringify(makeVersion());
  const raws = [
    enc.encode(good.replace('"food":50', '"food":1e999')),
    enc.encode(good.replace('"food":50', '"food":-1e999')),
    new Uint8Array([...enc.encode(good.slice(0, -1)), 0xff, ...enc.encode('}')]),
    enc.encode('[]'),
    enc.encode('"approved"'),
    enc.encode(good + ' '.repeat(4 * 1024 * 1024))
  ];
  for (const bytes of raws) {
    const bucket = makeBucket();
    point(bucket, T, putRaw(bucket, T, bytes));
    assert.deepEqual(await run({ BUCKET: bucket }, OWNER), []);
  }
});
await check('a version without pay may omit the disclosure review', async () => {
  const { env } = setup(makeVersion({ disclosure_review: null, rows: baseRows().filter(r => r.feed !== 'pay') }));
  assert.deepEqual(await run(env, OWNER), noPay(EXPECTED_ALL));
});

// 8. Tenant isolation and read-only access
await check('another tenant never reads this tenant\'s objects', async () => {
  const { bucket, h, env } = setup();
  const oAccess = { ...OWNER, tenantSlug: OTHER };
  point(bucket, OTHER, h);
  assert.deepEqual(await run(env, oAccess, makeDoc(OTHER), OTHER), []);
  bucket.store.set(versionKey(OTHER, h), bucket.store.get(versionKey(T, h)));
  assert.deepEqual(await run(env, oAccess, makeDoc(OTHER), OTHER), []);
  assert.deepEqual(await run(env, OWNER, makeDoc(OTHER)), []);
  const reads = bucket.reads.slice();
  assert.ok(reads.length > 0);
  assert.ok(reads.every(k => k.startsWith(`clients/${OTHER}/operating/`) || k.startsWith(`clients/${T}/operating/`)), reads.join(','));
  bucket.reads.length = 0;
  await run(env, OWNER);
  assert.ok(bucket.reads.every(k => k.startsWith(`clients/${T}/operating/`)), bucket.reads.join(','));
  assert.equal(bucket.writeCount(), 0);
});
await check('response carries no approval references or extra fields and is a fresh copy', async () => {
  const { env } = setup();
  const out = await run(env, OWNER);
  const text = JSON.stringify(out);
  for (const needle of ['FS-TEST', 'DR-TEST', 'approved', 'supersedes', 'tenant_slug', 'companies']) assert.ok(!text.includes(needle), needle);
  out[0].metrics.food = -1;
  out.pop();
  assert.deepEqual(await run(env, OWNER), EXPECTED_ALL);
});
await check('read failures fail closed', async () => {
  const { bucket, env } = setup();
  bucket.failKeys.add(`clients/${T}/operating/current.json`);
  assert.deepEqual(await run(env, OWNER), []);
});

// 9. Rollback
await check('rollback via the pointer restores the earlier approved output exactly', async () => {
  const { bucket, h, env } = setup();
  const before = await run(env, OWNER);
  const rows2 = baseRows();
  rows2.find(r => r.feed === 'stock' && r.site === 'n1' && r.month === '2026-09').metrics.food = 95;
  const h2 = publish(bucket, T, makeVersion({ supersedes: h, rows: rows2 }));
  point(bucket, T, h2);
  const after = await run(env, OWNER);
  assert.equal(after.find(r => r.feed === 'stock' && r.site === 'n1' && r.month === '2026-09').metrics.food, 95);
  point(bucket, T, h);
  assert.deepEqual(await run(env, OWNER), before);
  point(bucket, T, sha(enc.encode('rolled to a missing version')));
  assert.deepEqual(await run(env, OWNER), []);
});

// 10. Pay disclosure: version differencing
const pay = (ek, site, month, workers, cost) => ({ entity_key: ek, site, currency: 'KWD', month, feed: 'pay', metrics: { cost, workers } });
const stockRow = { entity_key: N, site: 'n1', currency: 'KWD', month: '2026-09', feed: 'stock', metrics: { food: 90 } };
const payKeys = rows => rows.filter(r => r.feed === 'pay').map(r => `${r.site}:${r.month}:${r.metrics.workers}`).sort();

await check('worker changes of 1 to 4 against published ancestors are suppressed', async () => {
  const bucket = makeBucket();
  const env = { BUCKET: bucket };
  const d1 = publish(bucket, T, makeVersion({ rows: [
    pay(N, 'n1', '2026-09', 10, 1000), pay(N, 'n2', '2026-09', 4, 300), pay(S, 's1', '2026-09', 5, 500),
    pay(N, 'n1', '2026-08', 7, 700), stockRow
  ] }));
  point(bucket, T, d1);
  assert.deepEqual(payKeys(await run(env, OWNER)), ['n1:2026-08:7', 'n1:2026-09:10', 's1:2026-09:5']);
  const d2 = publish(bucket, T, makeVersion({ supersedes: d1, rows: [
    pay(N, 'n1', '2026-09', 8, 820), pay(N, 'n2', '2026-09', 6, 450), pay(S, 's1', '2026-09', 10, 900),
    pay(N, 'n1', '2026-08', 7, 720), pay(N, 'n1', '2026-10', 6, 610), stockRow
  ] }));
  point(bucket, T, d2);
  // n1 09 moved 10 -> 8 (suppressed); n2 was never published at 4; s1 moved by 5; n1 08 kept its count; n1 10 is new
  assert.deepEqual(payKeys(await run(env, OWNER)), ['n1:2026-08:7', 'n1:2026-10:6', 'n2:2026-09:6', 's1:2026-09:10']);
  assert.deepEqual(payKeys(await run(env, EXEC)), []);
  const d3 = publish(bucket, T, makeVersion({ supersedes: d2, rows: [
    pay(N, 'n1', '2026-09', 8, 820), pay(S, 's1', '2026-09', 10, 900), pay(N, 'n1', '2026-08', 9, 900), stockRow
  ] }));
  point(bucket, T, d3);
  // n1 09 still differs from d1 by 2; n1 08 moved 7 -> 9 against d2
  assert.deepEqual(payKeys(await run(env, OWNER)), ['s1:2026-09:10']);
  point(bucket, T, d1);
  assert.deepEqual(payKeys(await run(env, OWNER)), ['n1:2026-08:7', 'n1:2026-09:10', 's1:2026-09:5']);
});
await check('an unverifiable supersedes chain drops pay but keeps other feeds', async () => {
  const rows = [pay(N, 'n1', '2026-09', 10, 1000), stockRow];
  const expectStockOnly = [row(N, 'n1', '2026-09', 'stock', { food: 90 })];
  // missing ancestor
  let b = makeBucket();
  point(b, T, publish(b, T, makeVersion({ supersedes: sha(enc.encode('missing ancestor')), rows })));
  assert.deepEqual(await run({ BUCKET: b }, OWNER), expectStockOnly);
  // unapproved ancestor
  b = makeBucket();
  const draft = publish(b, T, makeVersion({ state: 'review', rows: [pay(N, 'n1', '2026-09', 12, 1100)] }));
  point(b, T, publish(b, T, makeVersion({ supersedes: draft, rows })));
  assert.deepEqual(await run({ BUCKET: b }, OWNER), expectStockOnly);
  // ancestor that exists only under another tenant
  b = makeBucket();
  const foreign = publish(b, OTHER, makeVersion({ tenant_slug: OTHER, rows: [pay(N, 'n1', '2026-09', 13, 1200)] }));
  point(b, T, publish(b, T, makeVersion({ supersedes: foreign, rows })));
  assert.deepEqual(await run({ BUCKET: b }, OWNER), expectStockOnly);
  // ancestor read throws
  b = makeBucket();
  const anc = publish(b, T, makeVersion({ rows: [pay(N, 'n1', '2026-09', 14, 1300)] }));
  b.failKeys.add(versionKey(T, anc));
  point(b, T, publish(b, T, makeVersion({ supersedes: anc, rows })));
  assert.deepEqual(await run({ BUCKET: b }, OWNER), expectStockOnly);
});
await check('overtime requires enough contributors and the contributor count stays private', async () => {
  for (const count of [null, 0, 4, 5.5, 11]) {
    const b = makeBucket();
    const r = pay(N, 'n2', '2026-07', 10, 2000);
    Object.assign(r.metrics, { overtime: 73, overtime_workers: count });
    point(b, T, publish(b, T, makeVersion({ rows: [r] })));
    const [out] = await run({ BUCKET: b }, OWNER);
    assert.equal(out.metrics.workers, 10);
    assert.ok(!('overtime' in out.metrics) && !('overtime_workers' in out.metrics));
  }
});
await check('differencing reaches 6 ancestors and fails closed beyond', async () => {
  const chain = (gap) => {
    const b = makeBucket();
    let prev = publish(b, T, makeVersion({ rows: [pay(N, 'n2', '2026-07', 20, 2000)] }));
    for (let i = 0; i < gap; i++) {
      prev = publish(b, T, makeVersion({ supersedes: prev, disclosure_review: null, rows: [{ ...stockRow, month: `2026-0${i + 1}` }] }));
    }
    point(b, T, publish(b, T, makeVersion({ supersedes: prev, rows: [pay(N, 'n2', '2026-07', 18, 1800)] })));
    return { BUCKET: b };
  };
  assert.deepEqual(payKeys(await run(chain(5), OWNER)), []);
  assert.deepEqual(payKeys(await run(chain(6), OWNER)), []);
});

const total = passed + failures.length;
if (failures.length) {
  for (const f of failures) console.error(`FAIL ${f}`);
  console.error(`verify_client_operating_edge: ${failures.length} of ${total} checks failed`);
  process.exit(1);
}
console.log(`verify_client_operating_edge: all ${total} checks passed`);
