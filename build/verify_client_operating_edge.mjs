// Offline synthetic tests. Run node build/verify_client_operating_edge.mjs.
import { createOperatingFixture, disclosureDigest, evaluateSyntheticDisclosure } from './client_operating_fixture.mjs';
import { createOperatingOperator } from './client_operating_operator.mjs';
import { eventHash, canonical } from '../functions/_lib/client_operating_ledger.js';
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
  row(N, 'n1', '2026-09', 'stock', { food: 90, waste: 4 }),
  row(S, 's1', '2026-09', 'channels', { sales: 250, orders: 20 }, 'aggregator_a'),
  row(S, 's1', '2026-09', 'stock', { food: 50 })
];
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

function legacy(version = makeVersion()) {
  const bucket = makeBucket();
  const h = publish(bucket, T, version);
  point(bucket, T, h);
  return { bucket, h, env: { BUCKET: bucket } };
}
const run = (env, access, doc = makeDoc(), slug = T) => loadClientOperating(env, slug, access, doc);

const schema = 'isabi.client_operating.version/2';
const ver = (rows, supersedes = null) => ({ schema, tenant_slug: T, companies: [N, S], supersedes, rows });
const h = n => String(n).repeat(64);
const manifest = (key, seed, rev = 1) => [key, rev, [h(1)], h(2), h(3), h(4), seed];

// Policy, source inventory, independent Finance amounts and emitted candidate values are separate inputs.
async function setup(publishNow = true) {
  const rules = [
    [N, 'n1', '2026-08', 'stock', null, ['food','packaging','waste']],
    [N, 'n1', '2026-09', 'stock', null, ['food','waste']],
    [S, 's1', '2026-09', 'stock', null, ['food']],
    [N, 'n1', '2026-09', 'channels', 'aggregator_b', ['sales']],
    [N, 'n1', '2026-09', 'channels', 'aggregator_a', ['fees','sales','orders','net','promotions','bank','base']],
    [S, 's1', '2026-09', 'channels', 'aggregator_a', ['sales','orders']]
  ];
  const policy = rules.map(([company,site,month,feed,platform,names]) =>
    ({ key: [T, company, site, month, feed, platform], currency: 'KWD', scale: 3, names }));
  const finance = [
    { food: 100500, packaging: 20000, waste: 3250 }, { food: 90000, waste: 4000 }, { food: 50000 },
    { sales: 100000 }, { fees: -12500, sales: 400000, orders: 37, net: 380000, promotions: 5000, bank: 380000, base: 400000 },
    { sales: 250000, orders: 20 }
  ];
  const f = await createOperatingFixture({ tenantSlug: T, doc: makeDoc(), policy });
  const grant_rev = await f.grant({ role: 'finance', reviewer: 'fin1', scope: policy });
  const decisions = [], rows = [];
  const submitted = baseRows().filter(r => r.feed !== 'pay' && r.site !== 'n2');
  for (const [i, rule] of policy.entries()) {
    const [, entity_key, site, month, feed, platform] = rule.key;
    const source_sha256 = await f.source(manifest(rule.key, f.seedHash));
    const d = { tenant_slug: T, entity_key, site, month, feed, currency: rule.currency, units: finance[i],
      reviewer: 'fin1', grant_rev, source_sha256, status: 'approved' };
    if (platform) d.platform = platform;
    decisions.push(d);
    const decision_rev = await f.decide(d);
    const { metrics, ...fields } = submitted[i];
    const units = Object.fromEntries(Object.entries(metrics).filter(([,v]) => v !== null)
      .map(([n, v]) => [n, n === 'orders' ? v : v * 1000]));
    rows.push({ ...fields, units, decision_rev, source_sha256 });
  }
  const hash = await f.stage(ver(rows));
  if (publishNow) assert.equal((await f.promote(hash, await f.state())).ok, true);
  return Object.assign(f, { hash, rows, decisions, policy, grant_rev });
}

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
await check('platform owner gets every approved aggregate, sorted, all pay suppressed', async () => {
  const { env } = await setup();
  const out = await run(env, OWNER);
  assert.deepEqual(out, EXPECTED_ALL);
  for (const r of out) {
    assert.deepEqual(Object.keys(r), r.feed === 'channels'
      ? ['entity_key', 'site', 'month', 'feed', 'currency', 'metrics', 'platform']
      : ['entity_key', 'site', 'month', 'feed', 'currency', 'metrics']);
  }
});
await check('Admin and Owner seats can never enable pay', async () => {
  const { env } = await setup();
  assert.deepEqual(await run(env, ADMIN), EXPECTED_ALL);
  assert.deepEqual(await run(env, OWNER_SEAT), EXPECTED_ALL);
});
await check('Admin limited to one company gets that company without pay', async () => {
  const { env } = await setup();
  assert.deepEqual(await run(env, ADMIN_NORTH), only(EXPECTED_ALL, N));
});
await check('Executive, Controller and Viewer never get pay and stay in their companies', async () => {
  const { env } = await setup();
  assert.deepEqual(await run(env, EXEC), EXPECTED_ALL);
  assert.deepEqual(await run(env, CONTROLLER_SOUTH), only(EXPECTED_ALL, S));
  assert.deepEqual(await run(env, VIEWER_NORTH), only(EXPECTED_ALL, N));
  assert.deepEqual(await run(env, acc('client_seat', 'viewer', ['alpha_east'])), []);
});

// 3. Denials
await check('denied callers get []', async () => {
  const { env } = await setup();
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
  const { env } = await setup();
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
  const { bucket, h, env } = legacy();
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
  assert.deepEqual(await run(env, OWNER), [], 'even a well-formed v1 pointer has no authority');
  const f = await setup();
  point(f.env.BUCKET, T, h);
  assert.deepEqual(await f.read(OWNER), EXPECTED_ALL, 'v1 cannot replace a ledger selection');
});

// 6. Content address
await check('checksum mismatch and tampering fail closed', async () => {
  const f = await setup();
  const bytes = f.env.BUCKET.store.get(versionKey(T, f.hash));
  const fake = sha(enc.encode('other content'));
  await f.corrupt({ store: 'r2', key: fake, bytes });
  assert.equal((await f.check(fake, await f.state())).ok, false);
  const tampered = enc.encode(new TextDecoder().decode(bytes).replace('"food":50000', '"food":51000'));
  assert.notDeepEqual(tampered, bytes);
  await f.corrupt({ store: 'r2', key: f.hash, bytes: tampered });
  assert.deepEqual(await f.read(OWNER), []);
});

// 7. Version contract
await check('every version contract violation refuses the whole version', async () => {
  const f = await setup(false);
  const state = await f.state();

  const firstStock = v => v.rows.find(r => r.feed === 'stock');
  const firstChan = v => v.rows.find(r => r.feed === 'channels');
  const cases = {
    'state review': v => { v.state = 'review'; },
    'state draft': v => { v.state = 'draft'; },
    'missing source': v => { delete firstStock(v).source_sha256; },
    'signoff null': v => { v.finance_signoff = null; },
    'signoff short': v => { v.finance_signoff = 'x'; },
    'signoff spaced': v => { v.finance_signoff = 'FS 0001'; },
    'missing decision': v => { delete firstStock(v).decision_rev; },
    'candidate disclosure review': v => { v.disclosure_review = null; },
    'candidate approval': v => { v.state = 'approved'; v.finance_signoff = 'FIN-1'; },
    'supersedes missing': v => { delete v.supersedes; },
    'supersedes malformed': v => { v.supersedes = 'abc'; },
    'source metadata key': v => { v.source_files = ['synthetic.xlsx']; },
    'reviewer key': v => { v.reviewer = 'Synthetic Reviewer'; },
    'schema': v => { v.schema = 'isabi.client_operating.version/1'; },
    'tenant': v => { v.tenant_slug = OTHER; },
    'companies empty': v => { v.companies = []; },
    'companies duplicate': v => { v.companies = [N, N, S]; },
    'company not in doc': v => { v.companies = [N, S, 'alpha_east']; },
    'company wildcard': v => { v.companies = ['*']; },
    'row outside companies': v => { v.companies = [N]; },
    'cross-company site': v => { v.rows.push({ ...firstStock(v), entity_key: S, site: 'n1', month: '2026-10', feed: 'stock', units: { food: 1 } }); },
    'unknown site': v => { v.rows.push({ ...firstStock(v), entity_key: N, site: 'shared_all', month: '2026-10', feed: 'stock', units: { food: 1 } }); },
    'padded entity key': v => { firstStock(v).entity_key = ` ${N}`; },
    'missing currency': v => { delete firstStock(v).currency; },
    'wrong currency': v => { firstStock(v).currency = 'SAR'; },
    'row extra key': v => { firstStock(v).sheet = 'Sheet1'; },
    'stock unknown metric': v => { firstStock(v).units.labour = 1; },
    'metric string': v => { firstStock(v).units.food = '12'; },
    'metric boolean': v => { firstStock(v).units.food = true; },
    'metric null': v => { firstStock(v).units.food = null; },
    'metric fractional minor unit': v => { firstStock(v).units.food = 1.25; },
    'metric unsafe integer': v => { firstStock(v).units.food = 2 ** 53; },
    'negative order count': v => { firstChan(v).units.orders = -1; },
    'metric object': v => { firstStock(v).units.food = { value: 1 }; },
    'units array': v => { firstStock(v).units = [1]; },
    'units missing': v => { delete firstStock(v).units; },
    'row array': v => { v.rows.push([N, 'n1']); },
    'month 13': v => { firstStock(v).month = '2026-13'; },
    'month short': v => { firstStock(v).month = '2026-9'; },
    'month number': v => { firstStock(v).month = 202609; },
    'feed unknown': v => { firstStock(v).feed = 'labour'; },
    'feed missing': v => { delete firstStock(v).feed; },
    'platform on stock': v => { firstStock(v).platform = 'aggregator_a'; },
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
    const v = structuredClone(ver(f.rows));
    fn(v);
    const hash = await f.stage(v);
    assert.equal((await f.promote(hash, state)).ok, false, name);
    assert.deepEqual(await f.state(), state);
    assert.deepEqual(await f.read(OWNER), [], name);
  }
});
await check('non-finite, invalid UTF-8, non-object and oversize versions fail closed', async () => {
  const f = await setup(false);
  const good = JSON.stringify(ver(f.rows));
  const raws = [
    enc.encode(good.replace('"food":50000', '"food":0,"food":50000')),
    enc.encode(good.replace('"food":50000', '"food":50000.000000000000001')),
    enc.encode(good.replace('"food":50000', '"food":5e4')),
    enc.encode(good.replace('"food":50', '"food":1e999')),
    enc.encode(good.replace('"food":50', '"food":-1e999')),
    new Uint8Array([...enc.encode(good.slice(0, -1)), 0xff, ...enc.encode('}')]),
    enc.encode('[]'),
    enc.encode('"approved"'),
    enc.encode(good + ' '.repeat(4 * 1024 * 1024))
  ];
  for (const bytes of raws) {
    assert.equal((await f.promote(await f.stage(bytes), await f.state())).ok, false);
    assert.deepEqual(await f.read(OWNER), []);
  }
});
await check('a version without pay may omit the disclosure review', async () => {
  const { env } = await setup();
  assert.deepEqual(await run(env, OWNER), EXPECTED_ALL);
});

// 8. Tenant isolation and read-only access
await check('another tenant never reads this tenant\'s objects', async () => {
  const { hash: h, env } = await setup();
  const bucket = env.BUCKET;
  bucket.reads.length = 0;
  let writes = 0;
  bucket.put = bucket.delete = () => { writes++; };
  env.DB.db.exec('PRAGMA query_only=ON');
  const oAccess = { ...OWNER, tenantSlug: OTHER };
  point(bucket, OTHER, h);
  assert.deepEqual(await run(env, oAccess, makeDoc(OTHER), OTHER), []);
  bucket.store.set(versionKey(OTHER, h), bucket.store.get(versionKey(T, h)));
  assert.deepEqual(await run(env, oAccess, makeDoc(OTHER), OTHER), []);
  assert.deepEqual(await run(env, OWNER, makeDoc(OTHER)), []);
  assert.deepEqual(await run(env, OWNER), EXPECTED_ALL);
  const reads = bucket.reads.slice();
  assert.ok(reads.length > 0);
  assert.ok(reads.every(k => k.startsWith(`clients/${OTHER}/operating/`) || k.startsWith(`clients/${T}/`)), reads.join(','));
  bucket.reads.length = 0;
  await run(env, OWNER);
  assert.ok(bucket.reads.every(k => k.startsWith(`clients/${T}/`)), bucket.reads.join(','));
  assert.equal(writes, 0);
});
await check('response carries no approval references or extra fields and is a fresh copy', async () => {
  const { env } = await setup();
  const out = await run(env, OWNER);
  const text = JSON.stringify(out);
  for (const needle of ['FS-TEST', 'DR-TEST', 'approved', 'supersedes', 'tenant_slug', 'companies', 'decision_rev', 'fin1', 'source_sha256', 'units', 'grant_rev']) assert.ok(!text.includes(needle), needle);
  out[0].metrics.food = -1;
  out.pop();
  assert.deepEqual(await run(env, OWNER), EXPECTED_ALL);
});
await check('read failures, missing pins and missing tables fail closed without auto-enrollment', async () => {
  const f = await setup();
  const { env } = f;
  const roots = env.OPERATING_ROOTS;
  for (const value of [null, '{}', '{', JSON.stringify({ [T]: h(9) })]) {
    env.OPERATING_ROOTS = value;
    assert.deepEqual(await f.read(OWNER), []);
  }
  env.OPERATING_ROOTS = roots;
  const get = env.BUCKET.get.bind(env.BUCKET);
  env.BUCKET.get = async () => { throw new Error('synthetic outage'); };
  assert.deepEqual(await f.read(OWNER), []);
  env.BUCKET.get = get;
  env.DB.db.exec('DROP TABLE client_operating_events');
  assert.deepEqual(await f.read(OWNER), []);
  assert.equal(env.DB.db.prepare("SELECT count(*) n FROM sqlite_master WHERE name='client_operating_events'").get().n, 0);
});

async function next(f, rows) {
  const expected = await f.state();
  const hash = await f.stage(ver(rows, expected.head));
  assert.equal((await f.promote(hash, expected)).code, 'ok');
  return hash;
}

await check('replacement, rollback, absence and stale predecessor after rollback', async () => {
  const f = await setup();
  const a = f.hash, before = await f.read(OWNER);
  const b = await next(f, f.rows.slice(0, 1));
  assert.deepEqual(await f.read(OWNER), before.slice(0, 1));
  const pre = await f.state();
  assert.equal((await f.rollback(a, pre)).ok, true);
  assert.deepEqual(await f.read(OWNER), before);
  const restored = await f.state();
  assert.equal(restored.head, b);
  assert.equal(restored.served, a);
  for (const parent of [null, a, h(3)]) {
    const bad = await f.stage(ver([], parent));
    assert.equal((await f.promote(bad, restored)).code, 'history');
    assert.equal((await f.rollback(bad, restored)).ok, false);
  }
  const c = await f.stage(ver([], b));
  assert.equal((await f.promote(c, pre)).code, 'stale');
  assert.equal((await f.rollback(null, restored)).ok, true);
  assert.equal((await f.state()).head, b);
  assert.deepEqual(await f.read(OWNER), []);
  assert.equal((await f.promote(c, await f.state())).ok, true);
  assert.equal((await f.rollback(a, await f.state())).ok, true);
  assert.deepEqual(await f.read(OWNER), before);
});

await check('all history is re-read on warm reads including versions after a rollback target', async () => {
  for (const kind of ['missing', 'changed', 'held', 'foreign', 'error']) {
    const f = await setup();
    const b = await next(f, []);
    assert.equal((await f.rollback(f.hash, await f.state())).ok, true);
    assert.deepEqual(await f.read(OWNER), EXPECTED_ALL);
    const path = versionKey(T, b), bucket = f.env.BUCKET;
    const bytes = bucket.store.get(path);
    const get = bucket.get.bind(bucket);
    if (kind === 'error') bucket.get = async k => { if (k === path) throw Error('synthetic'); return get(k); };
    else if (kind === 'foreign') {
      bucket.store.set(versionKey(OTHER, b), bytes);
      bucket.store.delete(path);
    } else await f.corrupt({ store: 'r2', key: b, bytes: kind === 'missing' ? null :
      kind === 'held' ? enc.encode(JSON.stringify({ ...ver([]), state: 'held' })) : new Uint8Array([...bytes, 32]) });
    assert.deepEqual(await f.read(ADMIN), [], kind);
    const expected = await f.state();
    assert.equal((await f.promote(await f.stage(ver([], b)), expected)).ok, false);
    assert.equal((await f.rollback(f.hash, expected)).ok, false);
  }
});

await check('bad genesis, missing intermediate events, held receipts and relinked publication are rejected', async () => {
  for (const kind of ['genesis', 'gap', 'held', 'first', 'link', 'body']) {
    const f = await setup();
    const a = (await f.state()).rev;
    await next(f, []);
    await f.read(OWNER);
    if (['genesis', 'gap', 'body'].includes(kind)) {
      await f.corrupt({ store:'d1', key: kind === 'genesis' ? 0 : a, bytes: kind === 'body' ? enc.encode('{}') : null });
    } else {
      // Recompute the event hash to exercise semantic validation independently of the digest.
      const db = f.env.DB.db;
      const e = db.prepare('SELECT * FROM client_operating_events ORDER BY rev DESC LIMIT 1').get();
      const body = JSON.parse(e.body);
      if (kind === 'held') body.payload.status = 'held';
      if (kind === 'first') body.payload.first = true;
      if (kind === 'link') body.payload.previous = null;
      e.body = canonical(body);
      db.exec('DROP TRIGGER operating_no_update');
      db.prepare('UPDATE client_operating_events SET body=?, event_hash=? WHERE rev=?').run(e.body, await eventHash(e), e.rev);
    }
    assert.deepEqual(await f.read(OWNER), [], kind);
  }
});

await check('two simultaneous promotions both reach the guarded insert and only one wins', async () => {
  const f = await setup(false);
  const other = await f.stage(ver(f.rows.slice(0, 1)));
  const expected = await f.state(), db = f.env.DB, prepare = db.prepare.bind(db);
  let release, entered = 0;
  const gate = new Promise(resolve => { release = resolve; });
  db.prepare = sql => {
    const stmt = prepare(sql);
    if (!sql.startsWith('INSERT INTO client_operating_events')) return stmt;
    return { bind(...args) {
      const ready = stmt.bind(...args);
      return { async run() {
        if (++entered === 2) release();
        await gate;
        return ready.run();
      } };
    } };
  };
  const outcomes = await Promise.all([f.promote(f.hash, expected), f.promote(other, expected)]);
  assert.equal(entered, 2);
  assert.deepEqual(outcomes.map(r => r.code).sort(), ['ok', 'stale']);
  const current = await f.state();
  assert.equal(current.rev, expected.rev + 1);
  assert.equal(current.head, current.served);
  assert.ok([other, f.hash].includes(current.head));
  assert.deepEqual(await f.read(OWNER), current.head === other ? EXPECTED_ALL.slice(0, 1) : EXPECTED_ALL);
});

await check('a decision withdrawal or rollback between validation and INSERT wins the race', async () => {
  for (const action of ['revoke', 'rollback']) {
    const f = await setup();
    const db = f.env.DB, prepare = db.prepare.bind(db);
    const expected = await f.state();
    const hash = await f.stage(ver(f.rows, f.hash));
    db.prepare = sql => {
      const stmt = prepare(sql);
      if (!sql.startsWith('INSERT INTO client_operating_events')) return stmt;
      db.prepare = prepare;
      return { bind(...args) {
        return { async run() {
          if (action === 'revoke') await f.revoke(f.grant_rev);
          else assert.equal((await f.rollback(null, expected)).ok, true);
          return stmt.bind(...args).run();
        } };
      } };
    };
    assert.equal((await f.promote(hash, expected)).code, 'stale');
    assert.equal((await f.state()).head, f.hash);
    assert.deepEqual(await f.read(OWNER), []);
  }
});

await check('a changed authorization during R2 reads invalidates the in-flight result', async () => {
  const f = await setup();
  const bucket = f.env.BUCKET, get = bucket.get.bind(bucket);
  bucket.get = async path => {
    if (path === versionKey(T, f.hash)) {
      bucket.get = get;
      await f.revoke(f.grant_rev);
    }
    return get(path);
  };
  assert.deepEqual(await f.read(OWNER), []);
});

await check('replacement grant, reviewer role, identity, expiry and scope enforced independently', async () => {
  for (const grant of [
    { role:'controller' }, { reviewer:'writer' }, { reviewer:'ops' }, { scope:[] }, { expiresAt:1 },
    { role:'Owner' }, { role:'disclosure' }, { role:'finance', reviewer:'fin1' }
  ]) {
    const f = await setup();
    const info = { reviewer:'fin1', role:'finance', scope:f.policy, ...grant };
    const grant_rev = await f.grant(info);
    const d = { ...f.decisions[0], reviewer:info.reviewer, grant_rev };
    const prior = f.rows[0].decision_rev;
    assert.equal((await f.read(OWNER)).some(r => r.month === '2026-08'), info.reviewer !== 'fin1');
    const decision_rev = await f.decide(d, prior);
    const hash = await f.stage(ver([{ ...f.rows[0], decision_rev }], f.hash));
    const ok = info.role === 'finance' && info.reviewer === 'fin1' && !info.expiresAt && info.scope.length > 0;
    assert.equal((await f.check(hash, await f.state())).ok, ok);
    assert.equal((await f.read(OWNER)).some(r => r.month === '2026-08'), false);
  }
});

await check('authority is exact for zero, approval scope, amount, source, month, currency, platform and revision', async () => {
  const f = await setup(false);
  const expected = await f.state();
  const stock = f.rows[1], channel = f.rows[3];
  for (const bad of [
    { ...stock, units: { waste:4000 } }, { ...stock, units:{ ...stock.units, packaging:0 } },
    { ...stock, units: { ...stock.units, waste:4001 } }, { ...stock, units: { ...stock.units, waste:0 } },
    { ...stock, source_sha256:h(8) }, { ...stock, decision_rev:99 }, { ...stock, site:'n2' },
    { ...stock, month:'2026-10' }, { ...channel, platform:'aggregator_c' }
  ]) {
    const hash = await f.stage(ver([f.rows[0], bad]));
    assert.deepEqual(await f.check(hash, expected), { ok:false, code:'decision', eligible:[f.policy[0].key] });
    assert.equal((await f.promote(hash, expected)).code, 'decision');
    assert.deepEqual(await f.state(), expected);
  }
  await assert.rejects(f.decide(f.decisions[0]));
  await assert.rejects(f.source(manifest(f.policy[0].key, f.seedHash)));
  assert.equal((await f.promote(f.hash, expected)).ok, true);
  for (const status of ['revoked','held','approved']) {
    const index = status === 'revoked' ? 1 : status === 'held' ? 2 : 3;
    await f.decide({ ...f.decisions[index], status }, f.rows[index].decision_rev);
    assert.deepEqual(await f.read(OWNER), EXPECTED_ALL.filter((_,i) => ![3,5,2].slice(0,index).includes(i)));
  }
});

await check('August zero survives September overapproval, rejection and withdrawal', async () => {
  const scope = { entity_key:N, site:'n1', feed:'stock', currency:'KWD' };
  const policy = ['2026-08','2026-09'].map(month => ({ key:[T,N,'n1',month,'stock',null], names:['waste'], scale:3, currency:'KWD' }));
  const f = await createOperatingFixture({ tenantSlug:T, doc:makeDoc(), policy });
  const grant_rev = await f.grant({ role:'finance', reviewer:'fin', scope:policy });
  const rows = [], decisions = [];
  for (const [i, rule] of policy.entries()) {
    const source_sha256 = await f.source(manifest(rule.key, f.seedHash));
    const month = rule.key[3];
    const d = { ...scope, month, tenant_slug:T, units:i ? { waste:12345, food:50000 } : { waste:0 },
      status:'approved', reviewer:'fin', grant_rev, source_sha256 };
    decisions.push(d);
    rows.push({ ...scope, month, units:{ waste:i ? 12345 : 0 }, source_sha256, decision_rev:await f.decide(d) });
  }
  const expected = await f.state();
  for (const units of [{ waste:12345 }, { waste:12345, food:50000 }, { waste:12345, packaging:0 }]) {
    const hash = await f.stage(ver([rows[0], { ...rows[1], units }]));
    assert.deepEqual((await f.check(hash, expected)).eligible, [policy[0].key]);
    assert.equal((await f.promote(hash, expected)).code, 'decision');
  }
  rows[1].decision_rev = await f.decide({ ...decisions[1], units:{ waste:12345 } }, rows[1].decision_rev);
  await next(f, rows);
  const august = row(N,'n1','2026-08','stock',{ waste:0 });
  assert.deepEqual(await f.read(OWNER), [august, row(N,'n1','2026-09','stock',{ waste:12.345 })]);
  await f.source(manifest(policy[1].key, f.seedHash, 2));
  assert.deepEqual(await f.read(OWNER), [august]);
  await f.withdraw(policy[0].key);
  assert.deepEqual(await f.read(OWNER), []);
});

await check('operator refuses missing evidence and duplicate enrollment, and protects immutable records', async () => {
  const f = await setup(false);
  const expected = await f.state();
  const denied = createOperatingOperator({ env:f.env, tenantSlug:T, author:'writer', custodian:'ops',
    evidence:async () => { throw Error('no independent evidence'); } });
  assert.equal((await denied.promote(f.hash, expected)).ok, false);
  await assert.rejects(f.operator.init(f.policy));
  await assert.rejects(f.operator.record('publish', {}, expected));
  const db = f.env.DB.db;
  assert.throws(() => db.exec("UPDATE client_operating_events SET kind='hold'"), /immutable/);
  assert.throws(() => db.exec('DELETE FROM client_operating_events'), /immutable/);
  assert.deepEqual(await f.state(), expected);
  assert.equal((await f.promote(f.hash, expected)).ok, true);
  const cold = await import('../functions/_lib/client_operating.js?cold');
  assert.deepEqual(await cold.loadClientOperating(f.env, T, OWNER, makeDoc()), EXPECTED_ALL);
  await f.revoke(f.grant_rev);
  assert.deepEqual(await cold.loadClientOperating(f.env, T, OWNER, makeDoc()), []);
  assert.deepEqual(await f.read(OWNER), []);
});

await check('exactly matching expired decisions cannot promote, including after previous approval', async () => {
  const f = await setup();
  const decision_rev = await f.decide({ ...f.decisions[0], expiresAt:1 }, f.rows[0].decision_rev);
  const hash = await f.stage(ver([{ ...f.rows[0], decision_rev }], f.hash));
  const expected = await f.state();
  assert.equal((await f.promote(hash, expected)).code, 'decision');
  assert.equal((await f.rollback(f.hash, expected)).code, 'decision');
  assert.deepEqual(await f.read(OWNER), EXPECTED_ALL.slice(1));
});

await check('seed and workbook guards cover the interval after preflight', async () => {
  for (const sql of ["UPDATE client_tenants SET sha256='changed'", "INSERT INTO client_workbooks(tenant_slug) VALUES ('alpha')"]) {
    const f = await setup(false);
    const expected = await f.state();
    const racing = createOperatingOperator({ env:f.env, tenantSlug:T, author:'writer', custodian:'ops',
      evidence:async () => { f.env.DB.db.exec(sql); return h(3); } });
    assert.equal((await racing.promote(f.hash, expected)).code, 'stale');
    assert.deepEqual(await f.state(), expected);
  }
});

await check('active workbook, baseline changes, and hold block operating access', async () => {
  const f = await setup();
  const db = f.env.DB.db, candidate = await f.stage(ver(f.rows, f.hash));
  const clear = async () => {
    assert.deepEqual(await f.read(OWNER), []);
    assert.equal((await f.promote(candidate, await f.state())).ok, false);
  };
  db.prepare('INSERT INTO client_workbooks (tenant_slug) VALUES (?)').run(T);
  await clear();
  db.exec('DELETE FROM client_workbooks');
  const bytes = f.env.BUCKET.store.get(f.seedKey);
  f.env.BUCKET.store.set(f.seedKey, new Uint8Array([...bytes, 32]));
  await clear();
  f.env.BUCKET.store.set(f.seedKey, bytes);
  db.prepare('UPDATE client_tenants SET sha256=?').run(h(6));
  await clear();
  db.prepare('UPDATE client_tenants SET sha256=?').run(f.seedHash);
  assert.deepEqual(await f.read(OWNER), EXPECTED_ALL);
  await f.hold();
  await clear();
});

await check('verified history reaches beyond six, bounded without partial publication', async () => {
  const f = await setup();
  for (let i = 1; i < 16; i++) await next(f, f.rows);
  assert.deepEqual(await f.read(OWNER), EXPECTED_ALL);
  const expected = await f.state();
  assert.equal((await f.promote(await f.stage(ver([], expected.head)), expected)).ok, false);
  await f.corrupt({ store:'r2', key:f.hash, bytes:null });
  assert.deepEqual(await f.read(OWNER), []);
});

await check('production rejects all pay and ignores attempted runtime overrides', async () => {
  const f = await setup();
  Object.assign(f.env, { ENABLE_PAYROLL:true, OPERATING_PAY:true, disclosure_review:'ok' });
  const state = await f.state();
  for (const extra of [{}, { employee:'person' }, { platform:'a' }]) {
    const pay = { ...f.rows[0], feed:'pay', units:{ workers:10, cost:10000, overtime_workers:6 }, ...extra };
    assert.equal((await f.promote(await f.stage(ver([pay], state.head)), state)).code, 'pay');
  }
  assert.deepEqual(await f.read(OWNER), EXPECTED_ALL);
});

// Disclosure runs only in build. Totals and components all require explicit synthetic membership.
const group = (n, start = 0, month = '2026-08', component = 'cost') => ({
  key:[T,N,'n1',month,'pay',null], component, units:n * 1000,
  members:Array.from({ length:n }, (_,i) => 'synthetic-' + (i + start))
});
function simulate(releases, proposed, access = OWNER, change = {}) {
  const approval = (reviewer, role) => ({ reviewer, status:'approved', evidence:disclosureDigest(releases, proposed),
    grant:{ reviewer, role, tenant:T, active:true } });
  return evaluateSyntheticDisclosure({ releases, proposed, access, finance:approval('f','finance'),
    disclosure:approval('d','disclosure'), ...change });
}
await check('separate disclosure approval, scope, minimum group and privacy', async () => {
  const small = group(4), safe = group(5, 10);
  for (const access of [OWNER, ADMIN, OWNER_SEAT]) {
    assert.deepEqual(simulate([], [small, safe], access), [{ key:safe.key, component:'cost' }]);
  }
  for (const access of [EXEC, CONTROLLER_SOUTH, VIEWER_NORTH, ADMIN_NORTH, { ...OWNER, tenantSlug:OTHER }])
    assert.deepEqual(simulate([], [safe], access), []);
  for (const change of [{ finance:null }, { disclosure:null }, { disclosure:{ status:'approved' } },
    { finance:{ status:'revoked' } }, { disclosure:{ reviewer:'f', status:'approved', evidence:disclosureDigest([], [safe]),
      grant:{ reviewer:'f', role:'disclosure', tenant:T, active:true } } }])
    assert.deepEqual(simulate([], [safe], OWNER, change), []);
});
await check('unchanged counts, revisions, small changes, totals and overlapping months suppressed', async () => {
  const prior = group(10), gap = Array.from({ length:8 }, () => []);
  for (const next of [group(10,1), group(10,1,'2026-09'), { ...prior, units:9999 }, group(9), group(6), group(11), group(14)]) {
    assert.deepEqual(simulate([[prior], ...gap], [next]), []);
    assert.deepEqual(simulate([], [prior, next]), []);
  }
  const safe = group(6,20,'2026-09');
  assert.deepEqual(simulate([[prior]], [safe]), [{ key:safe.key, component:'cost' }]);
  assert.deepEqual(simulate([[prior]], [group(12,0,'2026-09','due')]), []);
});
await check('overtime requires independent contributors and suppresses unsafe totals', async () => {
  const total = group(10);
  const workers = { ...total, component:'workers', units:10 };
  assert.deepEqual(simulate([], [workers, group(11,20,'2026-08','overtime')]), []);
  assert.deepEqual(simulate([], [{ ...workers, units:5.5 }]), []);
  for (const component of [group(4,0,'2026-08','overtime'), group(9,0,'2026-08','overtime'),
    { ...group(6), members:null }, { ...group(6), members:Array(6).fill('one') }]) {
    assert.deepEqual(simulate([], [total, component]), []);
  }
  const safe = group(5,20,'2026-09','overtime');
  assert.deepEqual(simulate([[total]], [safe]), [{ key:safe.key, component:'overtime' }]);
});

const total = passed + failures.length;
if (failures.length) {
  for (const f of failures) console.error(`FAIL ${f}`);
  console.error(`verify_client_operating_edge: ${failures.length} of ${total} checks failed`);
  process.exit(1);
}
console.log(`verify_client_operating_edge: all ${total} checks passed`);
