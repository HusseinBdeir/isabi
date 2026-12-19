// Real in-process Edge requests with isolated synthetic D1, R2 and signed client session.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createOperatingFixture } from './client_operating_fixture.mjs';
import { signClientEdgeSession } from '../functions/_lib/security.js';
import { onRequest } from '../functions/app/api/[[route]].js';

const tenantSlug = 'sample';
const doc = {
  tenantSlug, accountType:'client', isolatedFromOwnerApp:true,
  entities:[{ key:'co', defaultCurrency:'KWD' }, { key:'west', defaultCurrency:'KWD' }],
  stores:[{ site_id:'s1', entity_key:'co' }, { site_id:'s2', entity_key:'west' }],
  monthlyStorePnl:[{ entity_key:'co', site_id:'s1', period:'2030-08', sales:210, direct_labor:5 }],
  operatingRows:[{ feed:'pay', metrics:{ cost:999 } }]
};
const encode = x => new TextEncoder().encode(JSON.stringify(x));
const key = [tenantSlug,'co','s1','2030-08','stock',null];
const policy = [{ key, currency:'KWD', scale:3, names:['waste'] }];
const f = await createOperatingFixture({ tenantSlug, doc, policy });
const { env } = f;
const db = env.DB.db;
env.ISABI_JWT_SECRET = randomBytes(32).toString('hex');
db.exec(`INSERT INTO client_users (id,tenant_slug,email,role,allowed_entities,status)
  VALUES ('synthetic','sample','synthetic@example.test','Admin','*','Active')`);
db.prepare("INSERT INTO client_sessions (id,tenant_slug,user_id,expires_at) VALUES ('test','sample','synthetic',?)")
  .run(new Date(Date.now() + 3600000).toISOString());
const token = await signClientEdgeSession({ tenantSlug, sub:'synthetic', sid:'test', role:'Admin' }, env);
await env.BUCKET.put('clients/sample/detail.json', encode({ ...doc, docType:'detail' }));

let requests = 0;
async function get(etag, detail = false, status = 200) {
  const route = 'client/sample/snapshot' + (detail ? '/detail' : '');
  const headers = { 'X-ISABI-Client-Session':token, 'CF-Connecting-IP':'192.0.2.1' };
  if (etag) headers['If-None-Match'] = etag;
  const request = new Request('https://isabisystems.com/app/api/' + route, { headers });
  const response = await onRequest({ request, env, params:{ route:route.split('/') } });
  const raw = await response.text();
  assert.equal(response.status, status, 'request ' + (requests + 1) + ': ' + raw.slice(0, 120));
  assert.match(response.headers.get('Cache-Control'), /no-store/);
  if (status === 304) assert.equal(raw, '');
  if (status === 200) assert.ok(response.headers.get('ETag'));
  assert.doesNotMatch(raw, /"feed":"pay"|source_sha256|grant_rev|decision_rev|fin1/);
  requests++;
  return { etag:response.headers.get('ETag'), ...raw ? JSON.parse(raw) : {} };
}

const roots = env.OPERATING_ROOTS;
delete env.OPERATING_ROOTS;
const initial = await get();
assert.deepEqual(initial.operatingRows, []);
assert.deepEqual(initial.snapshot.monthlyStorePnl, doc.monthlyStorePnl);
await get(initial.etag, false, 304);
env.OPERATING_ROOTS = roots;
const grant_rev = await f.grant({ reviewer:'fin1', role:'finance', scope:policy });
const h = n => String(n).repeat(64);
const source_sha256 = await f.source([key,1,[h(1)],h(2),h(3),h(4),f.seedHash]);
const fields = { entity_key:'co', site:'s1', month:'2030-08', feed:'stock', currency:'KWD' };
const decision_rev = await f.decide({ ...fields, tenant_slug:tenantSlug, reviewer:'fin1', grant_rev,
  status:'approved', units:{ waste:12345 }, source_sha256 });
const v = { schema:'isabi.client_operating.version/2', tenant_slug:tenantSlug, companies:['co'], supersedes:null,
  rows:[{ ...fields, units:{ waste:12345 }, source_sha256, decision_rev }] };
const a = await f.stage(v);
assert.ok((await f.promote(a, await f.state())).ok);
const live = await get(initial.etag);
assert.deepEqual(live.operatingRows, [{ ...fields, metrics:{ waste:12.345 } }]);
assert.deepEqual(live.snapshot, initial.snapshot);
await get(live.etag, false, 304);
const detail = await get(null, true);
assert.equal(detail.detail.operatingRows, undefined);
await get(detail.etag, true, 304);

// Reuse the same signed token and conditional request while D1 access changes.
db.exec("UPDATE client_users SET role='Viewer'");
const viewer = await get(live.etag);
assert.equal(viewer.access.role, 'Viewer');
assert.deepEqual(viewer.operatingRows, live.operatingRows);
await get(detail.etag, true);
db.exec("UPDATE client_users SET allowed_entities='west'");
const limited = await get(viewer.etag);
assert.deepEqual(limited.operatingRows, []);
assert.deepEqual(limited.snapshot.monthlyStorePnl, []);
db.exec("UPDATE client_users SET role='Admin',allowed_entities='*'");

const b = await f.stage({ ...v, supersedes:a, rows:[] });
assert.ok((await f.promote(b, await f.state())).ok);
const changed = await get(live.etag);
assert.deepEqual(changed.operatingRows, []);
assert.ok((await f.rollback(a, await f.state())).ok);
assert.deepEqual((await get(changed.etag)).operatingRows, live.operatingRows);

// A workbook, even an unreadable one, cannot use the signed baseline's decisions.
db.prepare("INSERT INTO client_workbooks (tenant_slug,snapshot_json) VALUES ('sample',?)").run(JSON.stringify(doc));
const workbook = await get(live.etag);
assert.equal(workbook.workbook.active, true);
assert.deepEqual(workbook.operatingRows, []);
assert.deepEqual(workbook.snapshot.monthlyStorePnl, doc.monthlyStorePnl);
db.exec("UPDATE client_workbooks SET snapshot_json='invalid'");
assert.deepEqual((await get(live.etag)).operatingRows, []);
db.exec('DELETE FROM client_workbooks');
const prepare = env.DB.prepare.bind(env.DB);
env.DB.prepare = sql => sql.startsWith('SELECT file_name, r2_snapshot_key')
  ? { bind:() => ({ first:async () => { throw Error('workbook metadata unavailable'); } }) } : prepare(sql);
assert.deepEqual((await get(live.etag)).operatingRows, []);
env.DB.prepare = prepare;
await env.BUCKET.put(f.seedKey, encode({ ...doc, revision:2 }));
assert.deepEqual((await get(live.etag)).operatingRows, []);
await env.BUCKET.put(f.seedKey, encode(doc));
await get(live.etag, false, 304);
await f.revoke(grant_rev);
const revoked = await get(live.etag);
assert.deepEqual(revoked.operatingRows, []);
assert.deepEqual(revoked.snapshot, live.snapshot);
db.exec("UPDATE client_users SET status='Inactive'");
await get(live.etag, false, 403);
await get(detail.etag, true, 403);
db.exec("UPDATE client_users SET status='Active'; UPDATE client_sessions SET user_id='other'");
await get(live.etag, false, 401);
db.exec("UPDATE client_sessions SET user_id='synthetic',expires_at='2000-01-01T00:00:00Z'");
await get(live.etag, false, 401);
db.exec('DELETE FROM client_sessions');
await get(live.etag, false, 401);
f.close();
console.log(`verify_client_operating_portal: ${requests} synthetic Edge requests passed`);
