// Offline Edge gate for WhatsApp ID renewal requests (Staff IDs & Permits Vault, #reg_staff_ids):
// op init_id_renewal / list_renewals / fetch_renewal / close_renewal on /app/api/phone-scan.
// Checks: HR-write + company scope on create, the link holder never reads photos or fields back,
// one submission per link, 6 phone scans, link holder cannot clear/consume, 72 h link + 14 day review
// kept out of the 10-minute prune, HR-only company-scoped list/fetch/close with R2 purge, one open
// request per staff member, and the desktop QR flow (10 min, 3 scans) unchanged.
// Runs against functions/app/api/[[route]].js with node:sqlite + in-memory R2 (no workerd).
// Run: node build/verify_id_renewal_edge.mjs

import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { onRequest } from '../functions/app/api/[[route]].js';
import { MIN_SYNC_SHELL_VER, ID_RENEWAL_LINK_TTL_MS, ID_RENEWAL_REVIEW_KEEP_MS, ID_RENEWAL_EXPIRED_KEEP_MS } from '../functions/_lib/d1_store.js';
import { signEdgeSession } from '../functions/_lib/security.js';

class Stmt {
  constructor(db, sql, params = []) { this.db = db; this.sql = sql; this.params = params; }
  bind(...p) {
    if (p.length > 100) throw new Error(`D1 allows 100 bound values per statement, got ${p.length}`);
    return new Stmt(this.db, this.sql, p);
  }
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
    if (/^\s*(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP)/i.test(this.sql)) {
      await this.run();
      return { results: [] };
    }
    return { results: this.db.prepare(this.sql).all(...this.args()) };
  }
  async run() {
    const r = this.db.prepare(this.sql).run(...this.args());
    return { success: true, meta: { changes: r.changes } };
  }
}

class D1 {
  constructor() { this.db = new DatabaseSync(':memory:'); }
  prepare(sql) { return new Stmt(this.db, sql); }
  async batch(stmts) { const out = []; for (const s of stmts) out.push(await s.all()); return out; }
  exec(sql) { this.db.exec(sql); }
  rows(sql, ...p) { return this.db.prepare(sql).all(...p); }
}

function createMockBucket() {
  const objects = new Map();
  return {
    objects,
    async put(key, val, opts = {}) { objects.set(String(key), { val, opts }); },
    async get(key) {
      const hit = objects.get(String(key));
      if (!hit) return null;
      const str = typeof hit.val === 'string' ? hit.val : Buffer.from(hit.val).toString('utf8');
      return { body: str, async text() { return str; }, async arrayBuffer() { return Buffer.from(str, 'utf8').buffer; } };
    },
    async delete(key) { objects.delete(String(key)); }
  };
}

const SCHEMA_SQL = readFileSync(new URL('../migrations/0001_schema.sql', import.meta.url), 'utf8');
const JWT_SECRET = 'unit-test-jwt-secret-key-32-chars!!'; // secret-scan: allow
const GEMINI_KEY = 'test-dummy-gemini-key-0001'; // secret-scan: allow
const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

let pass = 0;
let fail = 0;
function ok(label, cond, detail) {
  if (cond) { pass++; console.log(`  PASS  ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail === undefined ? '' : `  ${JSON.stringify(detail)}`}`); }
}

const origFetch = globalThis.fetch;
let geminiCalls = 0;
globalThis.fetch = async (input, init = {}) => {
  const urlStr = typeof input === 'string' ? input : String((input && input.url) || '');
  if (urlStr.startsWith('https://generativelanguage.googleapis.com/')) {
    geminiCalls++;
    return new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: JSON.stringify({ docKind: 'residency_permit', fullNameLatin: 'Zz Renewal Person', residencyNumber: 'RS-1001', residencyExpiryDate: '2028-01-31' }) }] } }]
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  return origFetch(input, init);
};

const SEATS = [
  ['u1', 'owner@example.test', 'Full Access (Owner)', 'ALL', '{}'],
  ['u3', 'sup.wtc@example.test', 'Supervisor + Entry', 'WTC', '{}'],
  ['u9', 'sup.bbc@example.test', 'Supervisor + Entry', 'BBConstruction', '{}'],
  ['u4', 'sales.wtc@example.test', 'Sales', 'WTC', '{}'],
  ['u7', 'viewer.wtc@example.test', 'Viewer', 'WTC', '{}']
];

const ctxIp = { n: 1 };
const phase = n => { ctxIp.n = n; };

async function createCtx() {
  const d1 = new D1();
  d1.exec(SCHEMA_SQL);
  const bucket = createMockBucket();
  const env = { DB: d1, BUCKET: bucket, ISABI_JWT_SECRET: JWT_SECRET, GEMINI_API_KEY: GEMINI_KEY }; // secret-scan: allow
  const toks = {};
  for (const [id, email, role, companies, perms] of SEATS) {
    d1.db.prepare(
      'INSERT INTO users (id, full_name, email, role, companies, pbi_access, statements_access, custom_perms, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(id, id, email, role, companies, 'partial', 'partial', perms, 'Active');
    d1.db.prepare(
      'INSERT INTO auth_sessions (id, user_id, email, full_name, role, companies, logged_in_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run('sess_' + id, id, email, id, role, companies, '2026-11-29T10:00:00Z');
    toks[id] = await signEdgeSession({ sid: 'sess_' + id, sub: id, email, role, companies }, env);
  }
  async function call(method, pathAndQuery, body = null, seat = null, extraHeaders = {}) {
    const fullUrl = `https://isabisystems.com${pathAndQuery}`;
    const u = new URL(fullUrl);
    const routeParts = u.pathname.replace(/^\/app\/api\/?/, '').split('/').filter(Boolean);
    // Each numbered check uses its own client address so the per-IP phone-scan rate limit (45/min) is not
    // what a later check measures.
    const hdrs = new Headers(Object.assign({ Origin: 'https://isabisystems.com', 'X-ISABI-Shell': MIN_SYNC_SHELL_VER, 'CF-Connecting-IP': `10.0.${ctxIp.n}.1` }, extraHeaders));
    if (seat) hdrs.set('X-ISABI-Session', toks[seat]);
    let reqBody;
    if (body !== null) { reqBody = JSON.stringify(body); hdrs.set('Content-Type', 'application/json'); }
    const waits = [];
    const res = await onRequest({
      request: new Request(fullUrl, { method, headers: hdrs, body: reqBody }),
      env,
      params: { route: routeParts },
      waitUntil(p) { waits.push(Promise.resolve(p)); }
    });
    await Promise.all(waits);
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) {}
    return { status: res.status, json, text };
  }
  const ps = (body, seat = null, hdr = {}) => call('POST', '/app/api/phone-scan', body, seat, hdr);
  const get = (sid, k) => call('GET', `/app/api/phone-scan?sid=${encodeURIComponent(sid)}&k=${encodeURIComponent(k)}`);
  const meta = sid => {
    const r = d1.rows('SELECT meta_json FROM phone_scan_sessions WHERE sid = ?', sid)[0];
    return r ? JSON.parse(r.meta_json || '{}') : null;
  };
  return { d1, bucket, env, ps, get, call, meta };
}

const SID = n => `psr_${String(n).padStart(4, '0')}aaaabbbbccccdddd`;
const TOK = n => `tok${String(n).padStart(4, '0')}eeeeffff0000111122223333`;

try {
  const ctx = await createCtx();
  const base = { op: 'init_id_renewal', company: 'WTC', staffId: 'stf-zz-1', docKind: 'residency', lang: 'ar' };

  // 1. Create: auth, HR permission, company scope, required fields
  phase(1);
  const t0 = Date.now();
  const unauth = await ctx.ps(Object.assign({ sid: SID(1), k: TOK(1) }, base));
  const demo = await ctx.ps(Object.assign({ sid: SID(1), k: TOK(1) }, base), 'u1', { 'X-ISABI-Demo': '1' });
  const sales = await ctx.ps(Object.assign({ sid: SID(1), k: TOK(1) }, base), 'u4');
  const viewer = await ctx.ps(Object.assign({ sid: SID(1), k: TOK(1) }, base), 'u7');
  const otherCo = await ctx.ps(Object.assign({ sid: SID(1), k: TOK(1) }, base, { company: 'BBConstruction' }), 'u3');
  const blankCo = await ctx.ps(Object.assign({ sid: SID(1), k: TOK(1) }, base, { company: '' }), 'u1');
  const allCo = await ctx.ps(Object.assign({ sid: SID(1), k: TOK(1) }, base, { company: 'all' }), 'u1');
  const noStaff = await ctx.ps(Object.assign({ sid: SID(1), k: TOK(1) }, base, { staffId: '' }), 'u3');
  const shortKey = await ctx.ps(Object.assign({ sid: 'psr_short', k: 'abc' }, base), 'u3');
  const created = await ctx.ps(Object.assign({ sid: SID(1), k: TOK(1) }, base), 'u3');
  const dupSid = await ctx.ps(Object.assign({ sid: SID(1), k: TOK(1) }, base), 'u3');
  const m1 = ctx.meta(SID(1));
  ok('1. init_id_renewal: 401 unauth/demo, 403 Sales/Viewer/other company/blank/all, 400 no staff or short key, 200 for WTC HR seat, 409 on reused id',
    unauth.status === 401 && demo.status === 401 && sales.status === 403 && viewer.status === 403
    && otherCo.status === 403 && blankCo.status === 403 && allCo.status === 403
    && noStaff.status === 400 && shortKey.status === 400
    && created.status === 200 && created.json?.renewal === true && dupSid.status === 409
    && m1 && m1.renewal === true && m1.mode === 'id_card' && m1.staffId === 'stf-zz-1' && m1.company === 'WTC'
    && m1.docKind === 'residency' && m1.lang === 'ar'
    && Math.abs(m1.expiresAtMs - (t0 + ID_RENEWAL_LINK_TTL_MS)) < 60000 && m1.purgeAtMs === m1.expiresAtMs + ID_RENEWAL_EXPIRED_KEEP_MS,
    { s: [unauth.status, demo.status, sales.status, viewer.status, otherCo.status, blankCo.status, allCo.status, noStaff.status, shortKey.status, created.status, dupSid.status], m1 });

  // 2. Link holder GET: state only; wrong key finds nothing
  phase(2);
  const g1 = await ctx.get(SID(1), TOK(1));
  const gBad = await ctx.get(SID(1), 'wrong');
  ok('2. Link holder GET shows state only (renewal, waiting, no pages, no fields); wrong key finds nothing',
    g1.status === 200 && g1.json?.session?.renewal === true && g1.json?.session?.status === 'waiting'
    && Array.isArray(g1.json?.session?.pages) && g1.json.session.pages.length === 0 && g1.json?.session?.extracted === null
    && !('tok' in (g1.json?.session || {})) && !('staffId' in (g1.json?.session || {})) && !('company' in (g1.json?.session || {}))
    && gBad.json?.found === false,
    { g1: g1.json, gBad: gBad.json });

  // 3. Link holder cannot clear or consume the request
  phase(3);
  const clr = await ctx.ps({ sid: SID(1), k: TOK(1), op: 'clear' });
  const cns = await ctx.ps({ sid: SID(1), k: TOK(1), op: 'consume' });
  ok('3. clear / consume with the link key are refused (403) and the request stays',
    clr.status === 403 && cns.status === 403 && Boolean(ctx.meta(SID(1))),
    { clr: clr.status, cns: cns.status });

  // 4. Phone scans: 6 allowed on a renewal link
  phase(4);
  const conn = await ctx.ps({ sid: SID(1), k: TOK(1), status: 'connected' });
  const scanBody = { scanMode: 'id_card', phoneScanSid: SID(1), phoneScanTok: TOK(1), extractedText: 'Residency RS-1001', dataUrl: TINY_PNG, mimeType: 'image/png' };
  const scans = [];
  for (let i = 0; i < 7; i++) scans.push((await ctx.call('POST', '/app/api/smart-scan', scanBody)).status);
  ok('4. Renewal link: connected beacon 200, 6 phone scans 200, 7th 429',
    conn.status === 200 && scans.slice(0, 6).every(s => s === 200) && scans[6] === 429,
    { conn: conn.status, scans });

  // 5. Submission: needs a photo, stores pages in R2, one submission only, GET still shows nothing back
  phase(5);
  const noPhoto = await ctx.ps({ sid: SID(1), k: TOK(1), op: 'complete_id_card', extracted: { fullNameLatin: 'Zz Renewal Person' } });
  const t5 = Date.now();
  const done = await ctx.ps({
    sid: SID(1), k: TOK(1), op: 'complete_id_card',
    extracted: { fullNameLatin: 'Zz Renewal Person', residencyNumber: 'RS-1001', residencyExpiryDate: '2028-01-31' },
    pages: [{ id: 'id-card-1', side: 'front', mimeType: 'image/png', dataUrl: TINY_PNG }, { id: 'id-card-2', side: 'back', mimeType: 'image/png', dataUrl: TINY_PNG }]
  });
  const m5 = ctx.meta(SID(1));
  const r2Keys = [...ctx.bucket.objects.keys()].filter(k => k.startsWith(`phone-scan/${SID(1)}/`));
  const again = await ctx.ps({ sid: SID(1), k: TOK(1), op: 'complete_id_card', extracted: { fullNameLatin: 'Other' }, pages: [{ id: 'x', dataUrl: TINY_PNG, mimeType: 'image/png' }] });
  const connAfter = await ctx.ps({ sid: SID(1), k: TOK(1), status: 'connected' });
  const scanAfter = await ctx.call('POST', '/app/api/smart-scan', scanBody);
  const g5 = await ctx.get(SID(1), TOK(1));
  const rowPages = ctx.d1.rows('SELECT pages_json FROM phone_scan_sessions WHERE sid = ?', SID(1))[0]?.pages_json || '';
  ok('5. complete_id_card: 400 without photo, 200 with front+back in R2 (not D1), submitted + 14 d review, then 403 already_submitted on resend/connect/scan, GET shows submitted with no photos or fields',
    noPhoto.status === 400 && done.status === 200 && r2Keys.length === 2 && !rowPages.includes('base64')
    && m5.submitted === true && Math.abs(m5.purgeAtMs - (t5 + ID_RENEWAL_REVIEW_KEEP_MS)) < 60000
    && again.status === 403 && again.json?.code === 'already_submitted'
    && connAfter.status === 403 && connAfter.json?.code === 'already_submitted'
    && scanAfter.status === 403 && scanAfter.json?.code === 'already_submitted'
    && g5.json?.session?.status === 'submitted' && g5.json?.session?.pages?.length === 0 && g5.json?.session?.extracted === null,
    { noPhoto: noPhoto.status, done: done.status, r2Keys, again: again.json, connAfter: connAfter.status, scanAfter: scanAfter.status, g5: g5.json });

  // 6. HR list: company scoped, HR only
  phase(6);
  await ctx.ps({ sid: SID(2), k: TOK(2), op: 'init_id_renewal', company: 'BBConstruction', staffId: 'stf-zz-2', docKind: 'work_permit', lang: 'en' }, 'u9');
  const lOwner = await ctx.ps({ op: 'list_renewals' }, 'u1');
  const lWtc = await ctx.ps({ op: 'list_renewals' }, 'u3');
  const lBbc = await ctx.ps({ op: 'list_renewals' }, 'u9');
  const lSales = await ctx.ps({ op: 'list_renewals' }, 'u4');
  const lAnon = await ctx.ps({ op: 'list_renewals' });
  const sids = j => (j?.items || []).map(i => i.sid).sort();
  const wtcItem = (lWtc.json?.items || []).find(i => i.sid === SID(1));
  ok('6. list_renewals: Owner sees both, WTC HR sees only WTC (status submitted, no key), BBConstruction HR only its own, Sales 403, anonymous 401',
    lOwner.status === 200 && sids(lOwner.json).join() === [SID(1), SID(2)].sort().join()
    && sids(lWtc.json).join() === SID(1) && sids(lBbc.json).join() === SID(2)
    && wtcItem && wtcItem.status === 'submitted' && wtcItem.staffId === 'stf-zz-1' && !('tok' in wtcItem)
    && lSales.status === 403 && lAnon.status === 401,
    { owner: sids(lOwner.json), wtc: sids(lWtc.json), bbc: sids(lBbc.json), sales: lSales.status, anon: lAnon.status });

  // 7. HR fetch: photos and fields for the right company only
  phase(7);
  const fWtc = await ctx.ps({ op: 'fetch_renewal', sid: SID(1) }, 'u3');
  const fBbc = await ctx.ps({ op: 'fetch_renewal', sid: SID(1) }, 'u9');
  const fView = await ctx.ps({ op: 'fetch_renewal', sid: SID(1) }, 'u7');
  const fSales = await ctx.ps({ op: 'fetch_renewal', sid: SID(1) }, 'u4');
  const fAnon = await ctx.ps({ op: 'fetch_renewal', sid: SID(1) });
  const fPending = await ctx.ps({ op: 'fetch_renewal', sid: SID(2) }, 'u9');
  // A Viewer reads stored HR IDs in the vault (canSessionAccessHrIds 'read'), so it may read the photos too;
  // only HR-write seats create or close requests.
  ok('7. fetch_renewal: WTC HR + WTC Viewer get both photos + fields, other company 404, Sales 403, anonymous 401, unanswered request returns no photos',
    fWtc.status === 200 && fWtc.json?.pages?.length === 2 && fWtc.json.pages.every(p => p.dataUrl === TINY_PNG)
    && fWtc.json.pages[0].side === 'front' && fWtc.json.pages[1].side === 'back'
    && fWtc.json?.extracted?.residencyNumber === 'RS-1001'
    && fBbc.status === 404 && fView.status === 200 && fSales.status === 403 && fAnon.status === 401
    && fPending.status === 200 && fPending.json?.pages?.length === 0,
    { fWtc: fWtc.status, n: fWtc.json?.pages?.length, fBbc: fBbc.status, fView: fView.status, fSales: fSales.status, fAnon: fAnon.status, fPending: fPending.json });

  // 8. One open request per staff member: photos waiting block a new one; an unanswered one is replaced
  phase(8);
  const blocked = await ctx.ps(Object.assign({ sid: SID(3), k: TOK(3) }, base), 'u3');
  await ctx.ps({ sid: SID(4), k: TOK(4), op: 'init_id_renewal', company: 'WTC', staffId: 'stf-zz-4', docKind: 'id_card', lang: 'fr' }, 'u3');
  const repl = await ctx.ps({ sid: SID(5), k: TOK(5), op: 'init_id_renewal', company: 'WTC', staffId: 'stf-zz-4', docKind: 'id_card', lang: 'fr' }, 'u3');
  const oldGone = !ctx.meta(SID(4));
  const oldGet = await ctx.get(SID(4), TOK(4));
  ok('8. New request while photos wait: 409 renewal_pending_review; a second unanswered request replaces the first (old link dead)',
    blocked.status === 409 && blocked.json?.code === 'renewal_pending_review' && blocked.json?.sid === SID(1)
    && repl.status === 200 && oldGone && oldGet.json?.found === false,
    { blocked: blocked.json, repl: repl.status, oldGone });

  // 9. Prune: desktop QR sessions go after 10 minutes, renewal requests stay until their purgeAtMs
  phase(9);
  await ctx.ps({ sid: 'ps_qr_' + Date.now(), k: 'tok_qr_1', op: 'init_id_card', company: 'WTC' }, 'u3');
  const qrSid = ctx.d1.rows("SELECT sid FROM phone_scan_sessions WHERE sid LIKE 'ps_qr_%'")[0].sid;
  const old = Date.now() - 3600 * 1000;
  ctx.d1.db.prepare('UPDATE phone_scan_sessions SET updated_ms = ?').run(old);
  await ctx.get('nothing', 'nothing');
  const qrGone = !ctx.d1.rows('SELECT sid FROM phone_scan_sessions WHERE sid = ?', qrSid).length;
  const renewalsKept = Boolean(ctx.meta(SID(1))) && Boolean(ctx.meta(SID(2))) && Boolean(ctx.meta(SID(5)));
  const m2 = ctx.meta(SID(2));
  m2.purgeAtMs = Date.now() - 1000;
  ctx.d1.db.prepare('UPDATE phone_scan_sessions SET meta_json = ? WHERE sid = ?').run(JSON.stringify(m2), SID(2));
  await ctx.get('nothing', 'nothing');
  const purgedPast = !ctx.meta(SID(2));
  ok('9. 10-minute prune removes desktop QR sessions but keeps renewal requests; a renewal request past purgeAtMs is removed',
    qrGone && renewalsKept && purgedPast, { qrGone, renewalsKept, purgedPast });

  // 10. Expired link: holder sees expired, submission refused
  phase(10);
  const m5b = ctx.meta(SID(5));
  m5b.expiresAtMs = Date.now() - 1000;
  ctx.d1.db.prepare('UPDATE phone_scan_sessions SET meta_json = ? WHERE sid = ?').run(JSON.stringify(m5b), SID(5));
  const gExp = await ctx.get(SID(5), TOK(5));
  const cExp = await ctx.ps({ sid: SID(5), k: TOK(5), op: 'complete_id_card', extracted: { fullNameLatin: 'X' }, pages: [{ id: 'a', dataUrl: TINY_PNG, mimeType: 'image/png' }] });
  const lExp = await ctx.ps({ op: 'list_renewals' }, 'u3');
  const expItem = (lExp.json?.items || []).find(i => i.sid === SID(5));
  ok('10. Expired renewal link: GET expired, submission 403 expired, HR list shows status expired',
    gExp.json?.session?.expired === true && gExp.json?.session?.status === 'expired'
    && cExp.status === 403 && cExp.json?.code === 'expired' && expItem?.status === 'expired',
    { gExp: gExp.json?.session, cExp: cExp.json, expItem });

  // 11. Close: HR write only, purges R2 and the row
  phase(11);
  const cView = await ctx.ps({ op: 'close_renewal', sid: SID(1) }, 'u7');
  const cOther = await ctx.ps({ op: 'close_renewal', sid: SID(1) }, 'u9');
  const cOk = await ctx.ps({ op: 'close_renewal', sid: SID(1) }, 'u3');
  const r2Left = [...ctx.bucket.objects.keys()].filter(k => k.startsWith(`phone-scan/${SID(1)}/`)).length;
  const lAfter = await ctx.ps({ op: 'list_renewals' }, 'u3');
  const reqAfter = await ctx.ps(Object.assign({ sid: SID(6), k: TOK(6) }, base), 'u3');
  ok('11. close_renewal: Viewer 403, other company 404, WTC HR 200; R2 photos and row deleted; a new request is then allowed',
    cView.status === 403 && cOther.status === 404 && cOk.status === 200 && cOk.json?.closed === true
    && r2Left === 0 && !ctx.meta(SID(1)) && !(lAfter.json?.items || []).some(i => i.sid === SID(1))
    && reqAfter.status === 200,
    { cView: cView.status, cOther: cOther.status, cOk: cOk.status, r2Left, reqAfter: reqAfter.status });

  // 12. Desktop QR handoff unchanged: 10-minute link, 3 scans
  phase(12);
  const qrS = 'ps_qr2_' + Date.now();
  const qrInit = await ctx.ps({ sid: qrS, k: 'tok_qr_2', op: 'init_id_card', company: 'WTC' }, 'u3');
  const qrMeta = ctx.meta(qrS);
  const qrScans = [];
  for (let i = 0; i < 4; i++) {
    qrScans.push((await ctx.call('POST', '/app/api/smart-scan', { scanMode: 'id_card', phoneScanSid: qrS, phoneScanTok: 'tok_qr_2', extractedText: 'ID', dataUrl: TINY_PNG, mimeType: 'image/png' })).status);
  }
  const qrClear = await ctx.ps({ sid: qrS, k: 'tok_qr_2', op: 'clear' });
  ok('12. Desktop QR id_card session unchanged: 10-minute expiry, 3 scans then 429, link holder may clear it',
    qrInit.status === 200 && qrMeta && !qrMeta.renewal && (qrMeta.expiresAtMs - qrMeta.createdAtMs) === 600000
    && qrScans.join() === '200,200,200,429' && qrClear.status === 200,
    { qrInit: qrInit.status, qrScans, qrClear: qrClear.status });

  // 13. Two submissions racing on one renewal link: exactly one lands, and R2 holds exactly its photos
  phase(13);
  const raceCtx = await createCtx();
  await raceCtx.ps({ sid: SID(20), k: TOK(20), op: 'init_id_renewal', company: 'WTC', staffId: 'stf-zz-20', docKind: 'id_card', lang: 'en' }, 'u3');
  const two = [{ id: 'id-card-1', side: 'front', mimeType: 'image/png', dataUrl: TINY_PNG }, { id: 'id-card-2', side: 'back', mimeType: 'image/png', dataUrl: TINY_PNG }];
  const one = [{ id: 'id-card-1', side: 'front', mimeType: 'image/png', dataUrl: TINY_PNG }];
  const race = await Promise.all([
    raceCtx.ps({ sid: SID(20), k: TOK(20), op: 'complete_id_card', extracted: { idNumber: 'A' }, pages: two }),
    raceCtx.ps({ sid: SID(20), k: TOK(20), op: 'complete_id_card', extracted: { idNumber: 'B' }, pages: one })
  ]);
  const raceRow = raceCtx.d1.rows('SELECT pages_json, meta_json FROM phone_scan_sessions WHERE sid = ?', SID(20))[0];
  const racePages = JSON.parse(raceRow?.pages_json || '[]');
  const raceR2 = [...raceCtx.bucket.objects.keys()].filter(k => k.startsWith(`phone-scan/${SID(20)}/`));
  const statuses = race.map(r => r.status).sort();
  ok('13. Two simultaneous submissions on one link: one 200, one 403 already_submitted; R2 objects match the stored pages',
    statuses.join() === '200,403' && race.some(r => r.json?.code === 'already_submitted')
    && racePages.length > 0 && raceR2.length === racePages.length
    && racePages.every(p => raceR2.includes(p.r2Key)) && JSON.parse(raceRow.meta_json).submitted === true,
    { statuses, racePages: racePages.map(p => p.r2Key), raceR2 });

  // 14. An R2 write fails mid-submission: 503, no photo left in R2, link given back, a retry lands
  phase(14);
  const fCtx = await createCtx();
  await fCtx.ps({ sid: SID(30), k: TOK(30), op: 'init_id_renewal', company: 'WTC', staffId: 'stf-zz-30', docKind: 'id_card', lang: 'en' }, 'u3');
  const realPut = fCtx.bucket.put;
  fCtx.bucket.put = async (key, val, opts) => {
    if (String(key).endsWith('/id-card-2.txt')) throw new Error('r2 test outage');
    return realPut.call(fCtx.bucket, key, val, opts);
  };
  const r2Fail = await fCtx.ps({ sid: SID(30), k: TOK(30), op: 'complete_id_card', extracted: { idNumber: 'A' }, pages: two });
  fCtx.bucket.put = realPut;
  const leftAfterFail = [...fCtx.bucket.objects.keys()].filter(k => k.startsWith(`phone-scan/${SID(30)}/`)).length;
  const subAfterFail = fCtx.meta(SID(30)).submitted;
  const r2Retry = await fCtx.ps({ sid: SID(30), k: TOK(30), op: 'complete_id_card', extracted: { idNumber: 'A' }, pages: two });
  ok('14. R2 write failure: 503, no photo left in R2, link not consumed; the retry stores both photos (200)',
    r2Fail.status === 503 && leftAfterFail === 0 && subAfterFail === false
    && r2Retry.status === 200 && [...fCtx.bucket.objects.keys()].filter(k => k.startsWith(`phone-scan/${SID(30)}/`)).length === 2,
    { r2Fail: r2Fail.status, leftAfterFail, subAfterFail, r2Retry: r2Retry.status });

  // 15. The final D1 write fails after the photos are in R2: 503, photos deleted, link given back
  phase(15);
  await fCtx.ps({ sid: SID(31), k: TOK(31), op: 'init_id_renewal', company: 'WTC', staffId: 'stf-zz-31', docKind: 'id_card', lang: 'en' }, 'u3');
  const realPrepare = fCtx.d1.prepare.bind(fCtx.d1);
  let failFinal = true;
  fCtx.d1.prepare = sql => {
    if (failFinal && /SET status = 'id_ready'/.test(sql)) {
      failFinal = false;
      return { bind() { return { async run() { throw new Error('d1 test outage'); } }; } };
    }
    return realPrepare(sql);
  };
  const finFail = await fCtx.ps({ sid: SID(31), k: TOK(31), op: 'complete_id_card', extracted: { idNumber: 'B' }, pages: two });
  fCtx.d1.prepare = realPrepare;
  const leftFin = [...fCtx.bucket.objects.keys()].filter(k => k.startsWith(`phone-scan/${SID(31)}/`)).length;
  const subFin = fCtx.meta(SID(31)).submitted;
  const finRetry = await fCtx.ps({ sid: SID(31), k: TOK(31), op: 'complete_id_card', extracted: { idNumber: 'B' }, pages: one });
  ok('15. Final D1 write failure: 503, the photos just written are deleted, link not consumed; the retry lands (200)',
    finFail.status === 503 && leftFin === 0 && subFin === false && finRetry.status === 200,
    { finFail: finFail.status, leftFin, subFin, finRetry: finRetry.status });

  // 16. A submitted request holding no photo does not block a new request for the same person
  phase(16);
  await fCtx.ps({ sid: SID(32), k: TOK(32), op: 'init_id_renewal', company: 'WTC', staffId: 'stf-zz-32', docKind: 'id_card', lang: 'en' }, 'u3');
  const m32 = fCtx.meta(SID(32));
  m32.submitted = true;
  fCtx.d1.db.prepare("UPDATE phone_scan_sessions SET meta_json = ?, pages_json = '[]' WHERE sid = ?").run(JSON.stringify(m32), SID(32));
  const newer = await fCtx.ps({ sid: SID(33), k: TOK(33), op: 'init_id_renewal', company: 'WTC', staffId: 'stf-zz-32', docKind: 'id_card', lang: 'en' }, 'u3');
  ok('16. A submitted request with no photo is replaced by a new request (200, old row gone)',
    newer.status === 200 && !fCtx.meta(SID(32)), { newer: newer.json });

  // 17. A stored photo that cannot be read at review time is reported, and nothing is deleted
  phase(17);
  await fCtx.ps({ sid: SID(34), k: TOK(34), op: 'init_id_renewal', company: 'WTC', staffId: 'stf-zz-34', docKind: 'id_card', lang: 'en' }, 'u3');
  await fCtx.ps({ sid: SID(34), k: TOK(34), op: 'complete_id_card', extracted: { idNumber: 'C' }, pages: two });
  const realGet = fCtx.bucket.get;
  fCtx.bucket.get = async key => {
    if (String(key).endsWith('/id-card-1.txt')) throw new Error('r2 read outage');
    return realGet.call(fCtx.bucket, key);
  };
  const partial = await fCtx.ps({ op: 'fetch_renewal', sid: SID(34) }, 'u3');
  fCtx.bucket.get = realGet;
  const full = await fCtx.ps({ op: 'fetch_renewal', sid: SID(34) }, 'u3');
  const r2Kept = [...fCtx.bucket.objects.keys()].filter(k => k.startsWith(`phone-scan/${SID(34)}/`)).length;
  // A claimed submission whose photos are still being written reports writing: true.
  const m34 = fCtx.meta(SID(34));
  fCtx.d1.db.prepare("UPDATE phone_scan_sessions SET status = 'connected' WHERE sid = ?").run(SID(34));
  const midWrite = await fCtx.ps({ op: 'fetch_renewal', sid: SID(34) }, 'u3');
  fCtx.d1.db.prepare("UPDATE phone_scan_sessions SET status = 'id_ready' WHERE sid = ?").run(SID(34));
  ok('17. fetch_renewal reports storedPages and readFailed when a stored photo cannot be read, and writing while a submission is still being stored; the row and both photos stay; a later read returns both',
    Boolean(m34 && m34.submitted) && midWrite.json?.writing === true && full.json?.writing === false
    && partial.status === 200 && partial.json?.storedPages === 2 && partial.json?.readFailed === true && partial.json?.pages?.length === 1
    && r2Kept === 2 && Boolean(fCtx.meta(SID(34)))
    && full.json?.storedPages === 2 && full.json?.readFailed === false && full.json?.pages?.length === 2,
    { partial: { s: partial.status, stored: partial.json?.storedPages, rf: partial.json?.readFailed, n: partial.json?.pages?.length }, r2Kept, full: { stored: full.json?.storedPages, rf: full.json?.readFailed } });
} catch (err) {
  fail++;
  console.log('  FAIL  unexpected error', err && err.stack ? err.stack : err);
} finally {
  globalThis.fetch = origFetch;
}

console.log(`\nverify_id_renewal_edge: ${pass} passed, ${fail} failed (gemini calls ${geminiCalls})`);
process.exitCode = fail ? 1 : 0;
