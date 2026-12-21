// In-process Edge requests, signed fictional seats and in-memory SQLite/R2 only.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createOperatingFixture } from './client_operating_fixture.mjs';
import { canonical, digest } from '../functions/_lib/client_operating_ledger.js';
import { signClientEdgeSession } from '../functions/_lib/security.js';
import { onRequest } from '../functions/app/api/[[route]].js';

globalThis.fetch = async () => { throw Error('offline fixture'); };
const tenant = 'sample', user = 'seat1', period = '2024-02', role = 'Admin';
const hex = n => String(n).repeat(64);
const encode = obj => new TextEncoder().encode(JSON.stringify(obj));
const leaked = { reconciliationRows: [{ journal: 'NEVER_SEND' }], reconciliation_count: 9001 };
const expected = {
  status: 'Discrepancy', reason: 'amount_mismatch', owner: 'Operations', branch: 'A',
  period, metric: 'sales', difference: '+5.221', currency: 'KWD',
  coverage: { covered_days: 29, expected_days: 29 }, source_date: '2024-03-02'
};
const zero = { ...expected, owner: 'Inventory', metric: 'waste', status: 'Verified',
  reason: 'exact_match', difference: '0' };
const base = {
  tenantSlug: tenant, accountType: 'client', isolatedFromOwnerApp: true,
  entities: [{ key: 'co', defaultCurrency: 'KWD' }, { key: 'west', defaultCurrency: 'KWD' }],
  stores: [{ site_id: 'A', entity_key: 'co', ...leaked }, { site_id: 'B', entity_key: 'west' }],
  monthlyStorePnl: [
    { site_id: 'A', entity_key: 'co', period, sales: 100, waste: 0, orders: 7, food_cost: 5, settlement: 4.5 },
    { site_id: 'B', entity_key: 'west', period, waste: 1 }
  ],
  ...leaked, operatingRows: [{ feed: 'pay' }], comparisonJournal: 'NEVER_SEND'
};
let calls = 0;

function daily(sales, exactSales = false) {
  const source_type = sales ? 'micros.daily.v1' : 'completed_orders.daily.v1';
  const days = Array.from({ length: 29 }, (_, i) => ({
    day: period + '-' + String(i + 1).padStart(2, '0'),
    type: i === 28 ? 'signed_closure' : source_type,
    sha256: String(i + (sales ? 100 : 200)).padStart(64, '0'),
    units: i === 28 ? 0 : sales ? (i ? 3700 : exactSales ? 100 : 5321) : (i < 7 ? 1 : 0)
  }));
  return { source_type, basis: sales ? 'net_sales' : 'completed_orders', scope: 'all_centers_all_shifts',
    timezone: 'Asia/Kuwait', cutoff: '04:00', source_date: '2024-03-02', days };
}

async function fixture(doc = base, branchEnabled = true, exactSales = false) {
  const keys = [
    [tenant, 'co', 'A', period, 'branch_sales', null],
    [tenant, 'co', 'A', period, 'stock', null],
    [tenant, 'west', 'B', period, 'stock', null],
    [tenant, 'co', 'A', period, 'branch_orders', null],
    [tenant, 'co', 'A', period, 'channels', 'delivery']
  ];
  const policy = keys.map((key, i) => ({ key, names: [['sales'], ['waste', 'food', 'packaging'], ['waste'],
    ['orders'], ['sales', 'orders', 'bank']][i], currency: 'KWD', scale: i === 3 ? 0 : 3 }));
  const f = await createOperatingFixture({ tenantSlug: tenant, doc, policy });
  const { env } = f, db = env.DB.db;
  env.ISABI_JWT_SECRET = randomBytes(32).toString('hex');
  db.exec(`CREATE TABLE client_reconciliation_releases (
      tenant_slug TEXT, user_id TEXT, role TEXT, revision INTEGER, body TEXT,
      PRIMARY KEY(tenant_slug,user_id,role,revision));
    INSERT INTO client_users (id,tenant_slug,email,role,allowed_entities,status)
      VALUES ('seat1','sample','seat1@example.test','Admin','co','Active')`);
  db.prepare("INSERT INTO client_sessions(id,tenant_slug,user_id,expires_at) VALUES ('sid','sample','seat1',?)")
    .run(new Date(Date.now() + 3600000).toISOString());
  const token = await signClientEdgeSession({ tenantSlug: tenant, sub: user, sid: 'sid', role }, env);
  const finance = await f.grant({ reviewer: 'finance1', role: 'finance', scope: policy });
  const scope = policy.filter(p => p.key[4] !== 'channels');
  const grantRev = await f.grant({ reviewer: 'reviewer1', role: 'reconciliation', scope });
  const authorizerRev = await f.grant({ reviewer: 'authorizer1', role: 'reconciliation_countersign',
    forGrant: grantRev, scope });
  const hashes = [], revs = [], rows = [];
  for (const [i, key] of keys.entries()) {
    const branch = i === 0 || i === 3;
    const files = branch ? daily(i === 0).days.map(d => d.sha256) : [hex(i + 1)];
    hashes.push(await f.source([key, 1, files, hex(4), hex(5), hex(6), f.seedHash]));
    const fields = { entity_key: key[1], site: key[2], month: period, feed: key[4], currency: 'KWD',
      ...(key[5] ? { platform: key[5] } : {}), source_sha256: hashes[i] };
    const decision = { ...fields, tenant_slug: tenant, reviewer: 'finance1', grant_rev: finance,
      status: 'approved', ...(branch ? { evidence: daily(i === 0, exactSales) } : {}),
      units: [{ sales: exactSales ? 100000 : 105221 }, { waste: 0, food: 5500, packaging: 0 }, { waste: 1000 },
        { orders: 7 }, { sales: 100000, orders: 7, bank: 4500 }][i] };
    revs.push(await f.decide(decision));
    if ((branch && !branchEnabled) || (exactSales && i !== 0)) continue;
    rows.push({ ...fields, decision_rev: revs[i], ...(branch ? { evidence: daily(i === 0, exactSales) } : {}), units: [
      { sales: exactSales ? 100000 : 105221 }, { waste: 0, food: 5500, packaging: 0 }, { waste: 1000 },
      { orders: 7 }, { sales: 100000, orders: 7, bank: 4500 }
    ][i] });
  }
  const version = { schema: 'isabi.client_operating.version/2', tenant_slug: tenant, companies: ['co', 'west'],
    supersedes: null, rows };
  const publication = await f.stage(version);
  assert.ok((await f.promote(publication, await f.state())).ok);
  const servedRev = (await f.state()).rev;
  // Independent expected values and scope, never derived from a candidate's units or flags.
  const sales = { entity: 'co', platform: null, sourceHash: hashes[0], sourceRevision: 1,
    decisionRev: revs[0], field: 'sales', booked: 100, proof: hex(7), row: expected };
  const orders = { ...sales, field: 'orders', booked: 7, sourceHash: hashes[3], decisionRev: revs[3],
    row: { ...zero, owner: 'Operations', metric: 'orders', currency: null } };
  const channel = { ...sales, sourceHash: hashes[4], decisionRev: revs[4], platform: 'delivery' };
  const waste = { entity: 'co', platform: null, sourceHash: hashes[1], sourceRevision: 1,
    decisionRev: revs[1], field: 'waste', booked: 0, proof: hex(8), row: zero };
  const west = { ...waste, entity: 'west', sourceHash: hashes[2], decisionRev: revs[2], booked: 1,
    row: { ...zero, branch: 'B' } };
  const rootKey = await digest(JSON.stringify([tenant, user, role]));
  let revision = 0;
  async function release(items = [sales], overrides = {}, pin = true) {
    revision++;
    const body = canonical({ schema: 'isabi.reconciliation/1', tenant, user, role, revision,
      expiresAt: Date.now() + 3600000, publication, servedRev, seed: f.seedHash,
      reviewer: 'reviewer1', grantRev, authorizer: 'authorizer1', authorizerRev, items, ...overrides });
    db.prepare('INSERT INTO client_reconciliation_releases VALUES (?,?,?,?,?)').run(tenant, user, role, revision, body);
    if (pin) env.RECONCILIATION_ROOTS = JSON.stringify({ [tenant]: { [rootKey]: await digest(body) } });
    return body;
  }
  async function get(etag, status = 200, detail = false) {
    const route = 'client/sample/snapshot' + (detail ? '/detail' : '');
    const headers = { 'X-ISABI-Client-Session': token, 'CF-Connecting-IP': '192.0.2.12' };
    if (etag) headers['If-None-Match'] = etag;
    const request = new Request('https://example.test/app/api/' + route, { headers });
    const res = await onRequest({ request, env, params: { route: route.split('/') } });
    const raw = await res.text();
    assert.equal(res.status, status, 'Edge request ' + (++calls));
    assert.doesNotMatch(raw, /NEVER_SEND|reconciliation_count|comparisonJournal|review_only|decision_rev|source_sha256|sourceHash|sourceRevision|grantRev|reviewer1|finance1|"feed":"pay"|777777777777777777/);
    assert.doesNotMatch(raw, /authorizer1|branch_sales|branch_orders|micros\.daily|completed_orders|signed_closure|105221|105\.221/);
    assert.match(res.headers.get('Cache-Control'), /no-store/);
    if (status === 304) return assert.equal(raw, '');
    const response = JSON.parse(raw);
    if (status === 200) {
      assert.equal(res.headers.get('ETag'), response.etag);
      assert.equal((response.snapshot || response.detail).reconciliationRows, undefined);
      if (detail) assert.equal(response.reconciliationRows, undefined);
      else assert.ok(Array.isArray(response.reconciliationRows));
    }
    return response;
  }
  return { f, db, env, keys, sales, orders, channel, waste, west, release, get, version, publication,
    grantRev, authorizerRev, scope, finance, servedRev };
}

async function run(test, doc, branchEnabled, exactSales) {
  const ctx = await fixture(doc, branchEnabled, exactSales);
  try { await test(ctx); } finally { ctx.f.close(); }
}

await run(async ({ db, get, release, sales, env }) => {
  const before = await get();
  assert.deepEqual(before.operatingRows, []);
  const match = { ...sales, row: { ...expected, status: 'Verified', reason: 'exact_match', difference: '0' } };
  const body = await release([match]);
  const live = await get(before.etag);
  assert.deepEqual(live.reconciliationRows, [match.row]);
  assert.deepEqual(live.operatingRows, []);
  assert.deepEqual(live.snapshot, before.snapshot);
  const reported = { ...sales, row: { ...expected, status: 'CFO reported', reason: 'same_source', difference: null } };
  // Even valid alternate fields in exactly the same record must fail without a fresh independent pin.
  db.prepare('UPDATE client_reconciliation_releases SET body=?').run(canonical({ ...JSON.parse(body), items: [reported] }));
  await get(before.etag, 304);
  await release([reported]);
  const changed = await get(live.etag);
  assert.deepEqual(changed.reconciliationRows, [reported.row]);
  assert.deepEqual(changed.snapshot, live.snapshot);
  // Permission loss after initial session validation, before release confirmation.
  const prepare = env.DB.prepare.bind(env.DB);
  let lookups = 0;
  env.DB.prepare = sql => {
    if (sql.includes('FROM client_reconciliation_releases') && ++lookups === 2) {
      db.exec("UPDATE client_users SET allowed_entities='west'");
    }
    return prepare(sql);
  };
  assert.deepEqual((await get(changed.etag)).reconciliationRows, []);
  env.DB.prepare = prepare;
  db.exec("UPDATE client_users SET allowed_entities='co'; DROP TABLE client_reconciliation_releases");
  assert.deepEqual((await get(changed.etag)).reconciliationRows, []);
}, base, true, true);

await run(async ({ get, release, sales, waste, west, env, db, f, version, publication }) => {
  const inactive = await get();
  assert.deepEqual(inactive.reconciliationRows, []);
  assert.equal(inactive.operatingRows.length, 2);
  assert.deepEqual(inactive.operatingRows.find(r => r.feed === 'channels').metrics, { sales: 100, orders: 7, bank: 4.5 });
  env.RECONCILIATION_ROOTS = 'true';
  await get(inactive.etag, 304);
  await env.BUCKET.put('clients/sample/reconciliation.json', encode({ approved: true, items: [sales] }));
  await env.BUCKET.put('clients/sample/detail.json', encode({ ...base, docType: 'detail' }));
  const detailTag = (await get(null, 200, true)).etag;
  const prepare = env.DB.prepare;
  try {
    env.DB.prepare = sql => sql.includes('FROM client_workbooks')
      ? { bind: () => ({ first: async () => { throw Error('offline'); } }) }
      : prepare.call(env.DB, sql);
    await get(detailTag, 503, true);
    await get(null, 503, true);
  } finally {
    env.DB.prepare = prepare;
  }
  await release([sales], {}, false);
  await get(inactive.etag, 304);
  await release([sales, west]);
  const live = await get(inactive.etag);
  assert.deepEqual(live.reconciliationRows, [expected]);
  assert.deepEqual(live.snapshot, inactive.snapshot);
  assert.deepEqual(live.operatingRows, inactive.operatingRows);
  await get(live.etag, 304);
  // Hidden decisions, release revisions and private proofs alone never move the validator.
  await release([{ ...sales, proof: hex(9) }]);
  await get(live.etag, 304);
  await release([sales, waste, west]);
  const more = await get(live.etag);
  assert.deepEqual(more.reconciliationRows, [expected, zero]);
  db.exec("UPDATE client_users SET role='Viewer'");
  const viewer = await get(more.etag);
  assert.deepEqual(viewer.reconciliationRows, []);
  assert.deepEqual(viewer.operatingRows, more.operatingRows);
  await get(viewer.etag, 304);
  db.exec("UPDATE client_users SET role='Admin', allowed_entities='west'");
  const limited = await get(viewer.etag);
  assert.deepEqual(limited.reconciliationRows, [west.row]);
  db.exec("UPDATE client_users SET allowed_entities='co'");
  await get(more.etag, 304);
  db.prepare("INSERT INTO client_workbooks(tenant_slug,snapshot_json) VALUES ('sample',?)").run(JSON.stringify(base));
  const workbook = await get(more.etag);
  assert.deepEqual(workbook.reconciliationRows, []);
  assert.deepEqual(workbook.operatingRows, []);
  db.exec("UPDATE client_workbooks SET snapshot_json='invalid'");
  assert.deepEqual((await get(more.etag)).reconciliationRows, []);
  db.exec('DELETE FROM client_workbooks');
  await get(more.etag, 304);
  // A second publication of identical values invalidates the old approval. Rollback needs fresh authorization.
  const next = await f.stage({ ...version, supersedes: publication });
  assert.ok((await f.promote(next, await f.state())).ok);
  const replaced = await get(more.etag);
  assert.deepEqual(replaced.reconciliationRows, []);
  assert.deepEqual(replaced.operatingRows, more.operatingRows);
  assert.ok((await f.rollback(publication, await f.state())).ok);
  await get(replaced.etag, 304);
  await release([sales], { servedRev: (await f.state()).rev });
  const restored = await get(replaced.etag);
  assert.deepEqual(restored.reconciliationRows, [expected]);
  await f.corrupt({ store: 'r2', key: next, bytes: encode({ ...version, approved: true }) });
  const tamper = await get(restored.etag);
  assert.deepEqual(tamper.reconciliationRows, []);
  assert.deepEqual(tamper.operatingRows, []);
});

await run(async ({ get, release, sales, orders, waste, db, f, publication, version }) => {
  const missing = { ...waste, field: 'packaging', booked: null, row: { ...zero, metric: 'packaging',
    status: 'Unavailable', reason: 'missing_official', difference: null, source_date: null,
    coverage: { covered_days: null, expected_days: 29 } } };
  const copied = { ...waste, field: 'food_cost', booked: 5, row: { ...zero, metric: 'food',
    status: 'CFO reported', reason: 'same_source', difference: null } };
  await release([sales, orders, missing, copied]);
  const approved = await get();
  assert.deepEqual(approved.reconciliationRows, [copied.row, orders.row, missing.row, expected]);
  // A substituted body cannot grant a different valid status, even if internally consistent.
  db.prepare('UPDATE client_reconciliation_releases SET body=?').run(canonical({ approved: true, items: [waste] }));
  const denied = await get(approved.etag);
  assert.deepEqual(denied.reconciliationRows, []);
  assert.deepEqual(denied.operatingRows, approved.operatingRows);
  const injected = await f.stage({ ...version, supersedes: publication, reconciliationRows: [expected] });
  assert.equal((await f.promote(injected, await f.state())).ok, false);
  for (const changes of [
    { tenant: 'other' }, { user: 'other' }, { role: 'Viewer' }, { reviewer: 'writer' },
    { reviewer: 'finance1' }, { reviewer: 'ops' }, { grantRev: 999 }, { servedRev: 1 },
    { publication: hex(2) }, { seed: hex(4) }, { expiresAt: 1 }, { approved: true }
  ]) {
    await release([sales], changes);
    await get(denied.etag, 304);
  }
  for (const item of [
    { entity: 'west' }, { sourceRevision: 2 }, { decisionRev: 99 }, { sourceHash: hex(2) },
    { platform: 'other' }, { booked: 101 }, { field: 'orders' }, { proof: '' }, { approved: true }
  ]) {
    await release([{ ...sales, ...item }]);
    await get(denied.etag, 304);
  }
  for (const bad of [
    { status: 'Verified', reason: 'exact_match' }, { status: 'review_only' }, { difference: '-5.221' },
    { difference: '+5.2201' }, { difference: 5.221 }, { difference: '5.221' }, { branch: 'B' },
    { period: '2024-01' }, { owner: 'Finance' }, { currency: 'SAR' }, { reason: 'text' },
    { metric: 'payroll' }, { reason: 'payroll_mismatch' }, { metric: 'orders' },
    { coverage: { covered_days: 28, expected_days: 29 } }, { source_date: '2024-02-31' },
    { coverage: { ...expected.coverage, total: 1 } }, { journal: 'NEVER_SEND' }
  ]) {
    await release([{ ...sales, row: { ...expected, ...bad } }]);
    await get(denied.etag, 304);
  }
  await release([sales, sales, waste]);
  assert.deepEqual((await get()).reconciliationRows, [zero]);
  await release([sales]);
  const live = await get();
  await release([], {}, false);
  assert.deepEqual((await get(live.etag)).reconciliationRows, []);
  db.exec("UPDATE client_users SET status='Inactive'");
  await get(live.etag, 403);
});

// Fully approved delivery figures tie every official number. There is no
// approved branch population in this publication. The bank row is also local.
await run(async ({ release, get, channel, orders, sales, f, scope }) => {
  const tie = { ...channel, row: { ...expected, status: 'Verified', reason: 'exact_match', difference: '0' } };
  const orderTie = { ...orders, platform: 'delivery', sourceHash: channel.sourceHash, decisionRev: channel.decisionRev };
  const bank = { ...channel, field: 'settlement', booked: 4.5, row: { ...zero, owner: 'Finance', metric: 'settlement' } };
  const initial = await get();
  assert.deepEqual(initial.operatingRows.find(r => r.feed === 'channels').metrics, { sales: 100, orders: 7, bank: 4.5 });
  for (const items of [[tie, orderTie, bank], [sales, orders], [{ ...tie, platform: null }]]) {
    await release(items);
    await get(initial.etag, 304);
  }
  await assert.rejects(f.grant({ reviewer: 'improper', role: 'reconciliation',
    scope: [...scope, { key: [tenant, 'co', 'A', period, 'channels', 'delivery'],
      names: ['sales', 'orders', 'bank'], currency: 'KWD', scale: 3 }] }));
}, base, false);

await run(async ({ f, get, release, version, publication, orders, sales, scope, grantRev }) => {
  await release([sales, orders]);
  const live = await get();
  assert.deepEqual(live.reconciliationRows, [orders.row, expected]);
  const prior = await f.state();
  for (const edit of [
    rows => { delete rows[0].evidence; },
    rows => { rows[0].evidence.source_type = 'channels'; },
    rows => { rows[0].evidence.scope = 'one_center'; },
    rows => { rows[0].evidence.days.pop(); },
    rows => { rows[0].evidence.days[0].units++; },
    rows => { rows[0].evidence.days[0].day = period + '-02'; },
    rows => { rows[0].evidence.days.at(-1).units = 1; },
    rows => { rows[0].evidence.days[0].sha256 = hex(8); },
    rows => { rows[0].evidence.cutoff = '03:00'; },
    rows => { rows[0].evidence.approved = true; },
    rows => { rows[3].evidence.days[0].type = 'micros.daily.v1'; },
    rows => { rows[3].evidence.source_type = 'micros.daily.v1'; },
    rows => { rows[3].evidence.basis = 'checks_closed'; },
    rows => { rows[3].evidence.basis = 'guests'; },
    rows => { rows[3].evidence.days[0].type = 'checks_opened'; }
  ]) {
    const changed = structuredClone(version);
    changed.supersedes = publication;
    edit(changed.rows);
    const hash = await f.stage(changed);
    assert.equal((await f.promote(hash, prior)).ok, false);
    assert.deepEqual(await f.state(), prior);
  }
  await assert.rejects(f.grant({ reviewer: 'reviewer1', role: 'reconciliation_countersign', scope, forGrant: grantRev }));
  await assert.rejects(f.grant({ reviewer: 'ops', role: 'reconciliation', scope }));
  await assert.rejects(f.grant({ reviewer: 'other', role: 'reconciliation_countersign', scope: scope.slice(1), forGrant: grantRev }));
  await get(live.etag, 304);
  // A genuine independent grant and countersign cannot authorize the package author or recipient as reviewer.
  for (const reviewer of ['writer', user]) {
    const grant = await f.grant({ reviewer, role: 'reconciliation', scope });
    await release([sales], { reviewer, grantRev: grant });
    assert.deepEqual((await get()).reconciliationRows, []);
    const signature = await f.grant({ reviewer: 'other', role: 'reconciliation_countersign', scope, forGrant: grant });
    await release([sales], { reviewer, grantRev: grant, authorizer: 'other', authorizerRev: signature });
    assert.deepEqual((await get()).reconciliationRows, []);
  }
});

for (const action of ['withdraw', 'source', 'finance', 'comparison', 'countersign', 'hold', 'seed', 'decision', 'history']) {
  await run(async ({ f, env, release, get, keys, sales, finance, grantRev, authorizerRev }) => {
    await release();
    const live = await get();
    assert.deepEqual(live.reconciliationRows, [expected]);
    if (action === 'withdraw') await f.withdraw(keys[0]);
    if (action === 'source') await f.source([keys[0], 2, daily(true).days.map(d => d.sha256),
      hex(4), hex(5), hex(6), f.seedHash]);
    if (action === 'finance') await f.revoke(finance);
    if (action === 'comparison') await f.revoke(grantRev);
    if (action === 'countersign') await f.revoke(authorizerRev);
    if (action === 'hold') await f.hold();
    if (action === 'seed') await env.BUCKET.put(f.seedKey, encode({ ...base, changed: true }));
    if (action === 'decision') await f.decide({ tenant_slug: tenant, entity_key: 'co', site: 'A',
      feed: 'branch_sales', month: period, status: 'withdrawn' }, sales.decisionRev);
    if (action === 'history') await f.corrupt({ store: 'd1', key: finance, bytes: encode({}) });
    const hidden = await get(live.etag);
    assert.deepEqual(hidden.reconciliationRows, [], action);
    if (action === 'comparison') assert.deepEqual(hidden.operatingRows, live.operatingRows);
    await get(hidden.etag, 304);
  });
}

for (const doc of [
  { ...base, stores: [...base.stores, { site_id: 'a', entity_key: 'west' }] },
  { ...base, monthlyStorePnl: [...base.monthlyStorePnl, base.monthlyStorePnl[0]] },
  { ...base, monthlyStorePnl: [{ ...base.monthlyStorePnl[0], sales: 101 }] }
]) {
  await run(async ({ get, release }) => {
    await release();
    assert.deepEqual((await get()).reconciliationRows, []);
  }, doc);
}
// A report registered against a different scope stays ineligible after replacement.
await run(async ({ f, keys, get, sales, release }) => {
  await release([sales]);
  assert.deepEqual((await get()).reconciliationRows, [expected]);
  const shared = daily(true).days[0].sha256;
  const other = [...keys[4]];
  other[3] = '2024-01';
  await f.source([other, 1, [shared], hex(4), hex(5), hex(6), f.seedHash]);
  assert.deepEqual((await get()).reconciliationRows, []);
  await f.source([other, 2, [hex(8)], hex(4), hex(5), hex(6), f.seedHash]);
  assert.deepEqual((await get()).reconciliationRows, []);
});
console.log('verify_client_reconciliation:', calls, 'in-process Edge requests passed');
