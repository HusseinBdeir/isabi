// Offline Edge test for functions/_lib/statutory_seals.js + functions/app/api/[[route]].js
// Covers: 401 unauth, Demo 200/403, Entry/Words-Only/untaxed Supervisor 403, company RLS isolation,
// R2 AES-256-GCM sfp1. encryption (ciphertext != ZIP PK header), tampered zipSha256 400 rejection,
// GET ?download decrypt round-trip, unseal 403 step_up_required, unseal 200 with stepup_ok:<sid> receipt & R2 cleanup.
// Run: node build/verify_statutory_seals_edge.mjs

import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import { onRequest } from '../functions/app/api/[[route]].js';
import { signEdgeSession } from '../functions/_lib/security.js';
import { DEPLOYED_SHELL_VER } from '../functions/_lib/deployed_shell.js';
import { handleStatutorySeals } from '../functions/_lib/statutory_seals.js';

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
  async all() {
    if (/^\s*(INSERT|UPDATE|DELETE|CREATE)/i.test(this.sql)) { await this.run(); return { results: [] }; }
    return { results: this.db.prepare(this.sql).all(...this.args()) };
  }
  async run() { const r = this.db.prepare(this.sql).run(...this.args()); return { success: true, meta: { changes: r.changes } }; }
}

class D1 {
  constructor() { this.db = new DatabaseSync(':memory:'); }
  prepare(sql) { return new Stmt(this.db, sql); }
  async batch(stmts) { const out = []; for (const s of stmts) out.push(await s.all()); return out; }
  exec(sql) { this.db.exec(sql); }
}

function makeR2() {
  const store = new Map();
  return {
    store,
    async put(key, val) {
      const u8 = val instanceof Uint8Array ? val : new Uint8Array(await new Response(val).arrayBuffer());
      store.set(String(key), u8);
    },
    async get(key) {
      const u8 = store.get(String(key));
      if (!u8) return null;
      return {
        async arrayBuffer() { return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength); }
      };
    },
    async delete(key) {
      store.delete(String(key));
    }
  };
}

function makeSampleZipBytes(tag = 'zz-sample') {
  const name = Buffer.from('00_test.txt', 'utf8');
  const data = Buffer.from(`ISABI Statutory Sample ${tag}`, 'utf8');
  const lfh = Buffer.alloc(30 + name.length);
  lfh.writeUInt32LE(0x04034b50, 0);
  lfh.writeUInt16LE(20, 4);
  lfh.writeUInt16LE(0x0800, 6);
  lfh.writeUInt32LE(data.length, 18);
  lfh.writeUInt32LE(data.length, 22);
  lfh.writeUInt16LE(name.length, 26);
  name.copy(lfh, 30);

  const cdh = Buffer.alloc(46 + name.length);
  cdh.writeUInt32LE(0x02014b50, 0);
  cdh.writeUInt16LE(20, 4);
  cdh.writeUInt16LE(20, 6);
  cdh.writeUInt16LE(0x0800, 8);
  cdh.writeUInt32LE(data.length, 20);
  cdh.writeUInt32LE(data.length, 24);
  cdh.writeUInt16LE(name.length, 28);
  name.copy(cdh, 46);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cdh.length, 12);
  eocd.writeUInt32LE(lfh.length + data.length, 16);

  return Buffer.concat([lfh, data, cdh, eocd]);
}

let pass = 0, fail = 0;
function check(label, cond, detail) {
  if (cond) { pass++; console.log(`  PASS  ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail === undefined ? '' : `  ${JSON.stringify(detail)}`}`); }
}

const d1 = new D1();
d1.exec(readFileSync(new URL('../migrations/0001_schema.sql', import.meta.url), 'utf8'));
const bucket = makeR2();
const env = { DB: d1, BUCKET: bucket, ISABI_JWT_SECRET: 'test-jwt-secret-statutory-phase-c-123456' };

const seats = [
  { id: 'u1', email: 'zzowner@example.test', full_name: 'ZZ Owner', role: 'Full Access (Owner)', companies: 'All', pbi: 'full', stmts: 'full', custom: '{}', sid: 'sid-owner' },
  { id: 'u-wtc-sup', email: 'zzwtcsup@example.test', full_name: 'ZZ WTC Finance', role: 'Supervisor', companies: 'WTC', pbi: 'full', stmts: 'full', custom: '{}', sid: 'sid-wtc' },
  { id: 'u-wtc-notax', email: 'zznotax@example.test', full_name: 'ZZ NoTax Sup', role: 'Custom', companies: 'WTC', pbi: 'custom', stmts: 'partial', custom: JSON.stringify({ rights: { read_ops: true, read_fin: false, modify_data: true, void_data: true }, dashboards: { dash_financial_gl: false, dash_plant_fleet: true } }), sid: 'sid-notax' },
  { id: 'u-words', email: 'zzwords@example.test', full_name: 'ZZ Words Only', role: 'Custom', companies: 'WTC', pbi: 'partial', stmts: 'partial', custom: JSON.stringify({ rights: { enter_dispatch: true, modify_text: true, modify_data: false, void_data: false, read_fin: false } }), sid: 'sid-words' },
  { id: 'u-auditor-ro', email: 'zzauditor@example.test', full_name: 'ZZ Read Auditor', role: 'Custom', companies: 'WTC', pbi: 'full', stmts: 'full', custom: JSON.stringify({ rights: { enter_dispatch: true, modify_text: true, modify_data: false, void_data: false, read_fin: true } }), sid: 'sid-auditor' },
  { id: 'u-wtc-nopay', email: 'zznopay@example.test', full_name: 'ZZ NoPay Sup', role: 'Custom', companies: 'WTC', pbi: 'full', stmts: 'full', custom: JSON.stringify({ rights: { read_ops: true, read_fin: true, modify_data: true, void_data: true }, tables: { salaries: false } }), sid: 'sid-nopay' },
  { id: 'u-entry', email: 'zzentry@example.test', full_name: 'ZZ Entry Desk', role: 'Entry', companies: 'WTC', pbi: 'partial', stmts: 'partial', custom: '{}', sid: 'sid-entry' }
];

const tokens = {};
for (const s of seats) {
  d1.db.prepare(
    `INSERT INTO users (id, email, full_name, role, companies, pbi_access, statements_access, custom_perms, status, pin_code)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Active', '')`
  ).run(s.id, s.email, s.full_name, s.role, s.companies, s.pbi, s.stmts, s.custom);
  d1.db.prepare(
    `INSERT INTO auth_sessions (id, user_id, email, full_name, role, companies, method, logged_in_at)
     VALUES (?, ?, ?, ?, ?, ?, 'pin', ?)`
  ).run(s.sid, s.id, s.email, s.full_name, s.role, s.companies, new Date().toISOString());
  tokens[s.id] = await signEdgeSession({
    sub: s.id, sid: s.sid, email: s.email, full_name: s.full_name, role: s.role, companies: s.companies
  }, env);
}

async function callEdge(pathAndQuery, { method = 'GET', token = '', headers = {}, body = null } = {}) {
  const hdrs = Object.assign({ 'X-ISABI-Shell': DEPLOYED_SHELL_VER }, headers);
  if (token) hdrs['X-ISABI-Session'] = token;
  if (body !== null && !hdrs['Content-Type']) hdrs['Content-Type'] = 'application/json';
  const reqUrl = new URL(`https://example.test/app/api${pathAndQuery}`);
  const routeParts = reqUrl.pathname.replace(/^\/app\/api\/?/, '').split('/').filter(Boolean);
  const req = new Request(reqUrl.toString(), {
    method,
    headers: hdrs,
    body: body === null ? undefined : (typeof body === 'string' ? body : JSON.stringify(body))
  });
  return onRequest({ request: req, env, params: { route: routeParts }, waitUntil: () => {} });
}

console.log('Edge Statutory Filing Seals gate');

// 1. Unauthenticated -> 401
{
  const r1 = await callEdge('/statutory_seals');
  const r2 = await callEdge('/statutory_seals', { method: 'POST', body: { action: 'seal', sealId: 'wtc::month::2026-10-01::2026-10-31' } });
  check('1. Unauthenticated GET & POST return 401', r1.status === 401 && r2.status === 401, { g: r1.status, p: r2.status });
}

// 2. Demo sandbox -> GET 200 empty, POST 403 read-only (unauth & authed header check)
{
  const gDemo = await callEdge('/statutory_seals', { headers: { 'X-ISABI-Demo': '1' } });
  const gBody = await gDemo.json();
  const pDemo = await callEdge('/statutory_seals', { method: 'POST', headers: { 'X-ISABI-Demo': '1' }, body: { action: 'seal', sealId: 'wtc::month::2026-10-01::2026-10-31' } });
  const directDemo = await handleStatutorySeals(
    new Request('https://example.test/app/api/statutory_seals', { method: 'POST', headers: { 'X-ISABI-Demo': '1' } }),
    env, { sub: 'u1', role: 'Full Access (Owner)' }, new URL('https://example.test/app/api/statutory_seals'), { action: 'seal', sealId: 'x' }
  );
  check('2. Demo X-ISABI-Demo GET -> 200 seals:[], POST -> 403 read-only',
    gDemo.status === 200 && Array.isArray(gBody.seals) && gBody.seals.length === 0 && pDemo.status === 403 && directDemo.status === 403,
    { g: gDemo.status, p: pDemo.status, direct: directDemo.status });
}

// 3. RBAC: Entry, untaxed, payroll-less & Words-Only GET/POST -> 403; read-only full-fin Finance+Tax GET -> 200 & POST -> 403
{
  const rEntry = await callEdge('/statutory_seals', { token: tokens['u-entry'] });
  const rWords = await callEdge('/statutory_seals', { token: tokens['u-words'] });
  const rNoTax = await callEdge('/statutory_seals', { token: tokens['u-wtc-notax'] });
  const rNoPayGet = await callEdge('/statutory_seals', { token: tokens['u-wtc-nopay'] });
  const rNoPayPost = await callEdge('/statutory_seals', { method: 'POST', token: tokens['u-wtc-nopay'], body: { action: 'seal', sealId: 'wtc::month::2026-10-01::2026-10-31', entityKey: 'wtc', company: 'WTC', industry: 'Manufacturing', periodKind: 'month', fromDate: '2026-10-01', cutoffDate: '2026-10-31', manifestSha256: 'a'.repeat(64), zipSha256: 'b'.repeat(64), zipBase64: 'UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==' } });
  const rAudGet = await callEdge('/statutory_seals', { token: tokens['u-auditor-ro'] });
  const rAudPost = await callEdge('/statutory_seals', { method: 'POST', token: tokens['u-auditor-ro'], body: { action: 'seal', sealId: 'wtc::month::2026-10-01::2026-10-31' } });
  check('3. Entry, Words-Only, untaxed & payroll-less GET/POST -> 403; Read-only Full-Fin Tax GET -> 200 & POST -> 403',
    rEntry.status === 403 && rWords.status === 403 && rNoTax.status === 403
    && rNoPayGet.status === 403 && rNoPayPost.status === 403
    && rAudGet.status === 200 && rAudPost.status === 403,
    { entry: rEntry.status, words: rWords.status, notax: rNoTax.status, noPayGet: rNoPayGet.status, noPayPost: rNoPayPost.status, audGet: rAudGet.status, audPost: rAudPost.status });
}

// 4. Seal -> Encrypted sfp1. R2 object + tampered zipSha256 400 + GET decrypt round-trip
const zipBuf = makeSampleZipBytes('wtc-oct');
const zipSha = crypto.createHash('sha256').update(zipBuf).digest('hex');
const manifestSha = crypto.createHash('sha256').update('manifest-wtc-2026-10').digest('hex');
const wtcSealId = 'wtc::month::2026-10-01::2026-10-31';
const shacmanZip = makeSampleZipBytes('shacman-oct');
const shacmanZipSha = crypto.createHash('sha256').update(shacmanZip).digest('hex');
const shacmanManSha = crypto.createHash('sha256').update('manifest-shacman-2026-10').digest('hex');
const shacmanSealId = 'shacman::month::2026-10-01::2026-10-31';

{
  const badShaRes = await callEdge('/statutory_seals', {
    method: 'POST',
    token: tokens['u1'],
    body: {
      action: 'seal',
      sealId: wtcSealId,
      entityKey: 'wtc',
      company: 'WTC',
      industry: 'Manufacturing',
      periodKind: 'month',
      fromDate: '2026-10-01',
      cutoffDate: '2026-10-31',
      manifestSha256: manifestSha,
      zipSha256: '0'.repeat(64),
      zipBase64: zipBuf.toString('base64'),
      summary: { tbDr: 1000, netVatPayableUsd: 55, actual121NetCrUsd: 0 }
    }
  });
  check('4a. Tampered zipSha256 rejected with 400', badShaRes.status === 400, { status: badShaRes.status });

  const okSeal = await callEdge('/statutory_seals', {
    method: 'POST',
    token: tokens['u-wtc-sup'],
    body: {
      action: 'seal',
      sealId: wtcSealId,
      entityKey: 'wtc',
      company: 'WTC',
      industry: 'Manufacturing',
      periodKind: 'month',
      fromDate: '2026-10-01',
      cutoffDate: '2026-10-31',
      manifestSha256: manifestSha,
      zipSha256: zipSha,
      zipBase64: zipBuf.toString('base64'),
      summary: { tbDr: 1000, netVatPayableUsd: 55, actual121NetCrUsd: 0 }
    }
  });
  const okSealJson = await okSeal.json();
  const r2Row = d1.db.prepare('SELECT r2_key, enc_b64 FROM statutory_filing_seals WHERE seal_id = ?').get(wtcSealId);
  const rawR2Bytes = r2Row && r2Row.r2_key ? bucket.store.get(r2Row.r2_key) : null;
  const rawR2Txt = rawR2Bytes ? Buffer.from(rawR2Bytes).toString('utf8') : '';
  const startsPk = rawR2Bytes && rawR2Bytes[0] === 0x50 && rawR2Bytes[1] === 0x4b;
  check('4b. R2 stores sfp1. AES-GCM ciphertext (never plaintext PK ZIP or inline enc_b64)',
    okSeal.status === 200 && okSealJson.ok && r2Row && r2Row.r2_key && !r2Row.enc_b64 && rawR2Txt.startsWith('sfp1.') && !startsPk,
    { status: okSeal.status, r2Key: r2Row && r2Row.r2_key, startsSfp1: rawR2Txt.startsWith('sfp1.'), startsPk });

  const dlRes = await callEdge(`/statutory_seals?download=${encodeURIComponent(wtcSealId)}&format=json`, { token: tokens['u-wtc-sup'] });
  const dlJson = await dlRes.json();
  const dlBuf = dlJson && dlJson.zipBase64 ? Buffer.from(dlJson.zipBase64, 'base64') : Buffer.alloc(0);
  check('4c. GET ?download decrypts and returns exact SHA-256 ZIP bytes',
    dlRes.status === 200 && dlJson.ok && dlBuf.equals(zipBuf) && dlJson.zipSha256 === zipSha,
    { status: dlRes.status, bytesEq: dlBuf.equals(zipBuf) });
}

// 5. Company RLS Isolation
{
  const ownerShac = await callEdge('/statutory_seals', {
    method: 'POST',
    token: tokens['u1'],
    body: {
      action: 'seal',
      sealId: shacmanSealId,
      entityKey: 'shacman',
      company: 'Shacman',
      industry: 'Automotive & Heavy Trading',
      periodKind: 'month',
      fromDate: '2026-10-01',
      cutoffDate: '2026-10-31',
      manifestSha256: shacmanManSha,
      zipSha256: shacmanZipSha,
      zipBase64: shacmanZip.toString('base64'),
      summary: { tbDr: 500, netVatPayableUsd: 11, actual121NetCrUsd: 0 }
    }
  });
  const listWtc = await (await callEdge('/statutory_seals', { token: tokens['u-wtc-sup'] })).json();
  const dlOther = await callEdge(`/statutory_seals?download=${encodeURIComponent(shacmanSealId)}`, { token: tokens['u-wtc-sup'] });
  const unsealOther = await callEdge('/statutory_seals', {
    method: 'POST',
    token: tokens['u-wtc-sup'],
    body: { action: 'unseal', sealId: shacmanSealId }
  });
  check('5. WTC-only supervisor cannot list, download, or unseal Shacman pack (RLS)',
    ownerShac.status === 200
    && (listWtc.seals || []).every(s => s.entityKey === 'wtc')
    && (listWtc.seals || []).length === 1
    && dlOther.status === 403 && unsealOther.status === 403,
    { ownerShac: ownerShac.status, listLen: (listWtc.seals || []).length, dlOther: dlOther.status, unsealOther: unsealOther.status });

  const shacRowBefore = d1.db.prepare('SELECT entity_key, r2_key FROM statutory_filing_seals WHERE seal_id = ?').get(shacmanSealId);
  const crossOverwriteRes = await callEdge('/statutory_seals', {
    method: 'POST',
    token: tokens['u-wtc-sup'],
    body: {
      action: 'seal',
      sealId: shacmanSealId,
      entityKey: 'wtc',
      company: 'WTC',
      industry: 'Manufacturing',
      periodKind: 'month',
      fromDate: '2026-10-01',
      cutoffDate: '2026-10-31',
      manifestSha256: manifestSha,
      zipSha256: zipSha,
      zipBase64: zipBuf.toString('base64'),
      summary: { tbDr: 1000, netVatPayableUsd: 55, actual121NetCrUsd: 0 }
    }
  });
  const shacRowAfter = d1.db.prepare('SELECT entity_key, r2_key FROM statutory_filing_seals WHERE seal_id = ?').get(shacmanSealId);
  const shacR2Intact = Boolean(shacRowBefore && shacRowBefore.r2_key && bucket.store.has(shacRowBefore.r2_key));
  check('5b. WTC-only supervisor cannot overwrite Shacman sealId by spoofing entityKey=wtc',
    (crossOverwriteRes.status === 400 || crossOverwriteRes.status === 403)
    && shacRowAfter && shacRowAfter.entity_key === 'shacman'
    && shacR2Intact,
    { status: crossOverwriteRes.status, entityAfter: shacRowAfter && shacRowAfter.entity_key, shacR2Intact });
}

// 6. Step-Up gate on Re-Seal AND Unseal + R2 cleanup
{
  const wtcRowV1 = d1.db.prepare('SELECT r2_key, rev FROM statutory_filing_seals WHERE seal_id = ?').get(wtcSealId);
  const zipBufV2 = makeSampleZipBytes('wtc-oct-rev2');
  const zipShaV2 = crypto.createHash('sha256').update(zipBufV2).digest('hex');
  const manShaV2 = crypto.createHash('sha256').update('manifest-wtc-2026-10-rev2').digest('hex');
  const resealNoStep = await callEdge('/statutory_seals', {
    method: 'POST',
    token: tokens['u-wtc-sup'],
    body: {
      action: 'seal',
      sealId: wtcSealId,
      entityKey: 'wtc',
      company: 'WTC',
      industry: 'Manufacturing',
      periodKind: 'month',
      fromDate: '2026-10-01',
      cutoffDate: '2026-10-31',
      manifestSha256: manShaV2,
      zipSha256: zipShaV2,
      zipBase64: zipBufV2.toString('base64'),
      summary: { tbDr: 1200, netVatPayableUsd: 66, actual121NetCrUsd: 0 }
    }
  });
  const resealNoStepJson = await resealNoStep.json();
  const r2V1Intact = Boolean(wtcRowV1 && wtcRowV1.r2_key && bucket.store.has(wtcRowV1.r2_key));

  const noStep = await callEdge('/statutory_seals', {
    method: 'POST',
    token: tokens['u-wtc-sup'],
    body: { action: 'unseal', sealId: wtcSealId }
  });
  const noStepJson = await noStep.json();

  d1.db.prepare('INSERT OR REPLACE INTO edge_kv_store (doc_key, payload_json) VALUES (?, ?)').run(
    'stepup_ok:sid-wtc',
    JSON.stringify({ userId: 'u-wtc-sup', verifiedAtMs: Date.now(), method: 'pin' })
  );

  const okReseal = await callEdge('/statutory_seals', {
    method: 'POST',
    token: tokens['u-wtc-sup'],
    body: {
      action: 'seal',
      sealId: wtcSealId,
      entityKey: 'wtc',
      company: 'WTC',
      industry: 'Manufacturing',
      periodKind: 'month',
      fromDate: '2026-10-01',
      cutoffDate: '2026-10-31',
      manifestSha256: manShaV2,
      zipSha256: zipShaV2,
      zipBase64: zipBufV2.toString('base64'),
      summary: { tbDr: 1200, netVatPayableUsd: 66, actual121NetCrUsd: 0 }
    }
  });
  const okResealJson = await okReseal.json();
  const wtcRowV2 = d1.db.prepare('SELECT r2_key, rev FROM statutory_filing_seals WHERE seal_id = ?').get(wtcSealId);
  const oldR2Removed = Boolean(wtcRowV1 && wtcRowV1.r2_key && !bucket.store.has(wtcRowV1.r2_key));
  const newR2Present = Boolean(wtcRowV2 && wtcRowV2.r2_key && bucket.store.has(wtcRowV2.r2_key));

  const okUnseal = await callEdge('/statutory_seals', {
    method: 'POST',
    token: tokens['u-wtc-sup'],
    body: { action: 'unseal', sealId: wtcSealId }
  });
  const rowAfter = d1.db.prepare('SELECT seal_id FROM statutory_filing_seals WHERE seal_id = ?').get(wtcSealId);
  const r2ExistsAfter = wtcRowV2 && wtcRowV2.r2_key ? bucket.store.has(wtcRowV2.r2_key) : true;
  check('6. Re-Seal & Unseal require stepup_ok:<sid> receipt (403 -> 200) and rotate/purge D1 + R2 objects safely',
    resealNoStep.status === 403 && Boolean(resealNoStepJson.step_up_required) && r2V1Intact
    && noStep.status === 403 && Boolean(noStepJson.step_up_required)
    && okReseal.status === 200 && okResealJson.seal && okResealJson.seal.rev === 2 && oldR2Removed && newR2Present
    && okUnseal.status === 200 && !rowAfter && !r2ExistsAfter,
    { resealNoStep: resealNoStep.status, r2V1Intact, noStep: noStep.status, okReseal: okReseal.status, revV2: wtcRowV2 && wtcRowV2.rev, oldR2Removed, newR2Present, okUnseal: okUnseal.status, r2ExistsAfter });
}

console.log(`verify_statutory_seals_edge: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
