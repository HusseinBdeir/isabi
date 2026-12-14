// Offline check of the kiosk Edge endpoint (functions/_lib/kiosk_verify.js) against an in-memory
// SQLite database standing in for D1. Covers the two tablet apps that sync through it:
//   - the resort gate till (op pos_sales -> kiosk_pos_sales -> POS till close register, bucket hsp_pos)
//   - the standalone attendance tablet (ops sync / roster / verify)
// and the Command Center write path that must never overwrite a server-totalled till close row.
// Run: node build/verify_kiosk_cloud.mjs      (Node 22.5+ for node:sqlite; touches nothing live)

import { DatabaseSync } from 'node:sqlite';
import { handleKioskPosVoidFeed, handleKioskPunchFeed, handleKioskVerify } from '../functions/_lib/kiosk_verify.js';
import { computeTotpAtStep, encodeBase32 } from '../functions/_lib/totp.js';
import {
  handleIndustryDomainStore, handleRecordsPost, handleSync, isServerOwnedCustomRow, isServerOwnedRowEditKey,
  mirrorStoreDeltaToD1Tables, stripServerOwnedCustomRows
} from '../functions/_lib/d1_store.js';
import { DEPLOYED_SHELL_VER } from '../functions/_lib/deployed_shell.js';
import { canAccessCompany, isOwnerOrFullGroupSession } from '../functions/_lib/security.js';

// ---- minimal D1 stand-in ----
class Stmt {
  constructor(db, sql, params = []) { this.db = db; this.sql = sql; this.params = params; }
  // D1 refuses a statement with more than 100 bound values; SQLite itself would not.
  bind(...p) { if (p.length > 100) throw new Error(`D1 allows 100 bound values per statement, got ${p.length}`); return new Stmt(this.db, this.sql, p); }
  // D1 binds ?1, ?2 ... by position; node:sqlite treats ?N as named, so pass them by name.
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
    // Tests can make another request land at the exact moment a stored document is about to be rewritten.
    if (this.db.beforeKvWrite && /UPDATE edge_kv_store SET payload_json/.test(this.sql)) {
      const hook = this.db.beforeKvWrite; this.db.beforeKvWrite = null; await hook();
    }
    if (this.db.beforeKvInsert && /INSERT OR IGNORE INTO edge_kv_store/.test(this.sql)) {
      const hook = this.db.beforeKvInsert; this.db.beforeKvInsert = null; await hook();
    }
    // Phase 5: another till's batch lands at the moment a depletion row is about to be written.
    if (this.db.beforeDeplWrite && /INSERT OR REPLACE INTO industry_custom_rows/.test(this.sql) && this.params[0] === 'hsp_inv_depletion') {
      const hook = this.db.beforeDeplWrite; this.db.beforeDeplWrite = null; await hook();
    }
    const r = this.db.prepare(this.sql).run(...this.args()); return { success: true, meta: { changes: r.changes } };
  }
}
class D1 {
  constructor() { this.db = new DatabaseSync(':memory:'); }
  prepare(sql) { return new Stmt(this.db, sql); }
  // Tests can make something happen (or fail) at the exact moment a batch of row writes begins.
  async batch(stmts) {
    if (this.beforeBatch) { const hook = this.beforeBatch; this.beforeBatch = null; await hook(); }
    const out = []; for (const s of stmts) out.push(await s.all()); return out;
  }
  exec(sql) { this.db.exec(sql); }
  rows(sql, ...p) { return this.db.prepare(sql).all(...p); }
}

const d1 = new D1();
// Tables that the main schema (migrations/0001_schema.sql) owns in production.
d1.exec(`CREATE TABLE industry_custom_rows (bucket TEXT NOT NULL, row_id TEXT NOT NULL, company TEXT DEFAULT '',
  rev INTEGER DEFAULT 1, voided INTEGER DEFAULT 0, updated_at TEXT DEFAULT '', payload_json TEXT DEFAULT '{}',
  PRIMARY KEY (bucket, row_id));
  CREATE TABLE industry_row_edits (edit_key TEXT PRIMARY KEY, rev INTEGER DEFAULT 1, voided INTEGER DEFAULT 0,
  updated_at TEXT DEFAULT '', payload_json TEXT DEFAULT '{}');
  CREATE TABLE staff_members (id TEXT PRIMARY KEY, name TEXT DEFAULT '', company TEXT DEFAULT '', role TEXT DEFAULT '',
  status TEXT DEFAULT 'Active', voided INTEGER DEFAULT 0);
  INSERT INTO staff_members (id, name, company, role, status, voided) VALUES
   ('stf-1', 'Register Person', 'La Una', 'Lifeguard', 'Active', 0),
   ('stf-2', 'Other Resort', 'Blanca', 'Waiter', 'Active', 0),
   ('stf-3', 'Voided Person', 'La Una', 'Waiter', 'Active', 1),
   ('stf-4', 'Plant Person', 'WTC', 'Driver', 'Active', 0);`);
const env = { DB: d1 };
const helpers = { isOwnerOrFullGroupSession, canAccessCompany };   // the same two checks the live route passes

let ipSeq = 0;
async function call(body, { key, session, ip } = {}) {
  const headers = { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip || `10.0.0.${++ipSeq % 250}` };
  if (key) headers['X-Kiosk-Key'] = key;
  const req = new Request('https://example.test/app/api/kiosk/verify', { method: 'POST', headers, body: JSON.stringify(body) });
  const res = await handleKioskVerify(req, env, session || null, body, helpers);
  return { status: res.status, json: await res.json() };
}

let pass = 0, fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (detail !== undefined ? '  -> ' + JSON.stringify(detail) : '')); }
}

const OWNER = { role: 'Owner', email: 'owner@example.test' };
const KEY_LAUNA = 'station-key-launa-0001';
const KEY_ANY = 'station-key-any-site-02';
const KEY_TILL_ONLY = 'station-key-till-only-03';
const KEY_ATT_ONLY = 'station-key-att-only-004';
const isoDay = offset => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const DAY = isoDay(0);
const DAY_PREV = isoDay(-1);
const DAY_TAG = DAY.replace(/-/g, '');

function sale(id, over = {}) {
  return Object.assign({
    id, num: `LAUNA-${DAY_TAG}-001`, seq: 1, band: 0, till: 1, resort: 'LAUNA', userId: 'user-a', userName: 'Maya',
    day: DAY, time: '10:00', ts: DAY + 'T08:00:00.000Z',
    lines: [{ sku: 'ENT-ADULT', name: 'Entrance - Adult', category: 'Entrance', qty: 1, price: 20, cur: 'USD' }],
    totalUSD: 20, totalLBP: 1800000, tender: { usd: 20, lbp: 0, changeUSD: 0, changeLBP: 0 },
    netUSD: 20, netLBP: 0, rate: 90000, voided: false, rev: 0
  }, over);
}
const tillRows = () => d1.rows("SELECT row_id, company, rev, voided, payload_json FROM industry_custom_rows WHERE bucket = 'hsp_pos' ORDER BY row_id")
  .map(r => Object.assign({ row_id: r.row_id, company: r.company, rowRev: r.rev, rowVoided: r.voided }, JSON.parse(r.payload_json)));
const tillRow = (cashier, day) => tillRows().find(x => x.cashier === cashier && (!day || x.date === day));

console.log('station keys');
{
  let r = await call({ op: 'roster', site: 'LAUNA' });
  ok('no key is refused', r.status === 401, r);
  r = await call({ op: 'provision_station_key', site: 'LAUNA', rawKey: KEY_LAUNA, label: 'La Una gate' }, { session: OWNER });
  ok('owner provisions a site-bound key', r.status === 200 && r.json.ok && r.json.site_key === 'launa', r);
  r = await call({ op: 'provision_station_key', site: '*', rawKey: KEY_ANY, id: 'any' }, { session: OWNER });
  ok('owner provisions an any-site key', r.json.ok && r.json.site_key === '*', r);
  r = await call({ op: 'provision_station_key', site: 'LAUNA', rawKey: KEY_TILL_ONLY, id: 'till-only', scope: 'pos' }, { session: OWNER });
  const r2 = await call({ op: 'provision_station_key', site: 'LAUNA', rawKey: KEY_ATT_ONLY, id: 'att-only', scope: 'attendance' }, { session: OWNER });
  ok('owner provisions keys limited to one kind of tablet', r.json.ok && r.json.scope === 'pos' && r2.json.ok && r2.json.scope === 'attendance', [r, r2]);
  r = await call({ op: 'provision_station_key', site: 'LAUNA', rawKey: 'station-key-typo-000005', id: 'typo', scope: 'till' }, { session: OWNER });
  ok('NEGATIVE: an unknown key kind is refused instead of becoming a key for everything', r.status === 400
    && !d1.rows("SELECT payload_json FROM edge_kv_store WHERE doc_key = 'kiosk_station_keys'")[0].payload_json.includes('"typo"'), r);
  r = await call({ op: 'provision_station_key', site: 'LAUNA', rawKey: 'x'.repeat(20) }, { key: KEY_LAUNA });
  ok('a station key cannot mint keys', r.status === 403, r);
  const stored = d1.rows("SELECT payload_json FROM edge_kv_store WHERE doc_key = 'kiosk_station_keys'")[0].payload_json;
  ok('only key hashes are stored', !stored.includes(KEY_LAUNA) && !stored.includes(KEY_ANY));
}

console.log('till sales');
{
  let r = await call({ op: 'pos_sales', resort: 'LAUNA', sales: [sale('sale-0001')] });
  ok('sales without a key are refused', r.status === 401, r);
  r = await call({ op: 'pos_sales', resort: 'LAUNA', sales: [sale('sale-0001')] }, { session: { role: 'Supervisor' } });
  ok('a non-owner seat cannot post sales', r.status === 403, r);
  r = await call({ op: 'pos_sales', resort: 'BLANCA', sales: [sale('sale-0001', { resort: 'BLANCA' })] }, { key: KEY_LAUNA });
  ok('a La Una key cannot post for Blanca', r.status === 403, r);
  r = await call({ op: 'pos_sales', sales: [sale('sale-0001')] }, { key: KEY_ANY });
  ok('resort is required', r.status === 400, r);
  r = await call({ op: 'pos_sales', resort: 'launa__att', sales: [sale('sale-0001')] }, { key: KEY_ANY });
  ok('the attendance namespace cannot be addressed as a site', r.status === 400, r);

  // user-a: $20 paid in USD, then $30 paid as 2,790,000 LBP with 90,000 LBP change (net 2,700,000 = $30).
  // user-b: $10 paid with a $20 note, $10 change.
  const batch = [
    sale('sale-0001'),
    sale('sale-0002', { num: `LAUNA-${DAY_TAG}-002`, totalUSD: 30, totalLBP: 2700000, tender: { usd: 0, lbp: 2790000, changeUSD: 0, changeLBP: 90000 }, netUSD: 0, netLBP: 2700000 }),
    sale('sale-0003', { userId: 'user-b', userName: 'Rami', totalUSD: 10, totalLBP: 900000, tender: { usd: 20, lbp: 0, changeUSD: 10, changeLBP: 0 }, netUSD: 10, netLBP: 0 })
  ];
  r = await call({ op: 'pos_sales', resort: 'LAUNA', sales: batch }, { key: KEY_LAUNA });
  ok('batch accepted', r.json.ok && r.json.sales.length === 3 && r.json.rejected.length === 0 && r.json.mirrored === 2, r.json);
  let rows = tillRows();
  const a = tillRow('Maya'), b = tillRow('Rami');
  ok('one till close row per cashier', rows.length === 2 && a && b, rows);
  ok('cashier A totals', a && a.bills_count === 2 && a.pos_billed_ttc === 50 && a.cash_usd === 50 && a.variance_usd === 0 && a.status === 'Balanced', a);
  ok('cashier B totals', b && b.bills_count === 1 && b.pos_billed_ttc === 10 && b.cash_usd === 10 && b.variance_usd === 0, b);
  ok('row shape matches the register', a && a.company === 'La Una' && a.date === DAY && new RegExp(`^POS-LAUNA-${DAY_TAG}-[0-9A-F]{6}$`).test(a.id)
    && a.terminal === 'La Una Gate Till' && a.card_whish_usd === 0 && a.comp_usd === 0 && a.rev === 1 && a.voided === false && a._customBucket === 'hsp_pos'
    && isServerOwnedCustomRow('hsp_pos', a.id), a);
  ok('no em dash or arrow in stored text', !/[—→]/.test(JSON.stringify(rows)));

  r = await call({ op: 'pos_sales', resort: 'LAUNA', sales: batch }, { key: KEY_LAUNA });
  rows = tillRows();
  ok('replay changes nothing', r.json.sales.length === 3 && r.json.mirrored === 0 && rows.every(x => x.rev === 1)
    && d1.rows('SELECT COUNT(*) n FROM kiosk_pos_sales')[0].n === 3, r.json);

  r = await call({ op: 'pos_sales', resort: 'LAUNA', sales: [Object.assign({}, batch[1], { voided: true, rev: 1 })] }, { key: KEY_LAUNA });
  const a2 = tillRow('Maya');
  ok('a void re-totals the cashier-day', r.json.mirrored === 1 && a2.bills_count === 1 && a2.pos_billed_ttc === 20 && a2.cash_usd === 20 && a2.rev === 2, a2);
  r = await call({ op: 'pos_sales', resort: 'LAUNA', sales: [batch[1]] }, { key: KEY_LAUNA });
  ok('a stale un-voided copy cannot undo the void', d1.rows("SELECT voided, rev FROM kiosk_pos_sales WHERE id = 'sale-0002'")[0].voided === 1
    && tillRow('Maya').bills_count === 1, r.json);
  r = await call({ op: 'pos_sales', resort: 'LAUNA', sales: [Object.assign({}, batch[1], { voided: false, rev: 5 })] }, { key: KEY_LAUNA });
  ok('a newer un-voided copy cannot undo the void either', d1.rows("SELECT voided FROM kiosk_pos_sales WHERE id = 'sale-0002'")[0].voided === 1);

  r = await call({ op: 'pos_sales', resort: 'LAUNA', sales: [Object.assign({}, batch[2], { voided: true, rev: 1 })] }, { key: KEY_LAUNA });
  const b2 = tillRow('Rami');
  ok('all sales voided leaves a zero row, never a tombstone', b2.voided === false && b2.rowVoided === 0 && b2.bills_count === 0
    && b2.pos_billed_ttc === 0 && b2.cash_usd === 0 && b2.status === 'Balanced' && b2.rev === 2, b2);
  r = await call({ op: 'pos_sales', resort: 'LAUNA', sales: [sale('sale-0003b', { userId: 'user-b', userName: 'Rami', totalUSD: 10, totalLBP: 900000, netUSD: 10 })] }, { key: KEY_LAUNA });
  const b3 = tillRow('Rami');
  ok('a new sale after that brings the row back with a higher rev', b3.voided === false && b3.rowVoided === 0 && b3.bills_count === 1
    && b3.pos_billed_ttc === 10 && b3.rev === 3 && b3.rowRev === 3 && b3.id === b2.id, b3);

  // Short-changed till: billed $20, collected $15 -> variance flagged.
  r = await call({ op: 'pos_sales', resort: 'LAUNA', sales: [sale('sale-0004', { userId: 'user-c', userName: 'Lara', netUSD: 15 })] }, { key: KEY_LAUNA });
  const c = tillRow('Lara');
  ok('a short till is flagged', c.variance_usd === -5 && c.status === 'Close Variance', c);

  // Cent rounding: three sales of $0.10 collected in LBP at 89,500.
  const cents = [1, 2, 3].map(i => sale('sale-cent-' + i, { userId: 'user-d', userName: 'Nour', day: DAY_PREV, totalUSD: 0.1, totalLBP: 9000, netUSD: 0, netLBP: 8950, rate: 89500 }));
  r = await call({ op: 'pos_sales', resort: 'LAUNA', sales: cents }, { key: KEY_LAUNA });
  const d = tillRow('Nour');
  ok('sums are rounded to cents once', d.pos_billed_ttc === 0.3 && d.cash_usd === 0.3 && d.variance_usd === 0 && d.date === DAY_PREV, d);

  r = await call({ op: 'pos_sales', resort: 'LAUNA', sales: [
    sale('sale-bad-1', { totalUSD: -1 }), sale('sale-bad-2', { rate: 0 }), sale('sale-bad-3', { day: '10/11/2026' }),
    sale('sale-bad-4', { resort: 'BLANCA' }), sale('x'), sale('sale-bad-6', { totalUSD: 'NaN' }), sale('sale-bad-7', { netLBP: Infinity }),
    sale('sale-bad-8', { lines: new Array(101).fill({}) }), sale('sale-bad-9', { note: 'y'.repeat(25000) }),
    sale('sale-bad-10', { day: '2099-12-31' }), sale('sale-bad-11', { day: isoDay(3) }), sale('sale bad"12'),
    sale('sale-bad-13', { day: '2019-01-01' })
  ] }, { key: KEY_LAUNA });
  ok('bad sales are rejected one by one (amounts, dates far ahead or years back, unsafe ids)', r.json.ok && r.json.sales.length === 0 && r.json.rejected.length === 13, r.json);
  r = await call({ op: 'pos_sales', resort: 'LAUNA', sales: [sale('sale-old-ok', { userId: 'user-old', userName: 'Backlog', day: isoDay(-120) })] }, { key: KEY_LAUNA });
  ok('a backlog sale from a past season is still accepted', r.json.sales.length === 1 && r.json.mirrored === 1, r.json);
  for (const weird of ['constructor', '__proto__', 'toString']) {
    r = await call({ op: 'pos_sales', resort: weird, sales: [sale('sale-proto-' + weird.replace(/_/g, ''), { resort: weird })] }, { key: KEY_ANY });
    ok(`NEGATIVE: a site named "${weird}" is not a company`, r.status === 200 && r.json.ok && r.json.mirrored === 0 && r.json.company === '', r);
  }
  r = await call({ op: 'pos_sales', resort: 'LAUNA', sales: [sale('sale-0001')] }, { key: KEY_ATT_ONLY });
  ok('NEGATIVE: an attendance-only key cannot post till sales', r.status === 403, r);
  r = await call({ op: 'sync_users', resort: 'LAUNA', users: [{ id: 'planted', name: 'Planted', role: 'supervisor', pinhash: 'c'.repeat(64) }] }, { key: KEY_ATT_ONLY });
  ok('NEGATIVE: an attendance-only key cannot plant a till account', r.status === 403
    && d1.rows("SELECT COUNT(*) n FROM kiosk_biometrics WHERE person_id = 'planted'")[0].n === 0, r);
  r = await call({ op: 'pos_sales', resort: 'LAUNA', sales: [sale('sale-0001')] }, { key: KEY_TILL_ONLY });
  ok('a till-only key posts sales', r.status === 200 && r.json.ok, r);
  r = await call({ op: 'pos_sales', resort: 'LAUNA', sales: new Array(101).fill(0).map((_, i) => sale('sale-many-' + i)) }, { key: KEY_LAUNA });
  ok('more than 100 sales per request is refused', r.status === 413, r.status);

  // The same sale id cannot be claimed by another site.
  r = await call({ op: 'pos_sales', resort: 'PALMS', sales: [sale('sale-0001', { resort: 'PALMS', totalUSD: 999 })] }, { key: KEY_ANY });
  ok('a sale id belongs to its first site', r.json.rejected.length === 1 && r.json.rejected[0].reason === 'other-site'
    && d1.rows("SELECT total_usd FROM kiosk_pos_sales WHERE id = 'sale-0001'")[0].total_usd === 20, r.json);
  r = await call({ op: 'pos_sales', resort: 'TESTSITE', sales: [sale('sale-unk-1', { resort: 'TESTSITE' })] }, { key: KEY_ANY });
  ok('an unknown site stores sales but posts no register row', r.json.sales.length === 1 && r.json.mirrored === 0 && r.json.company === '', r.json);

  // Moving a sale to another cashier re-totals both cashier-days.
  r = await call({ op: 'pos_sales', resort: 'LAUNA', sales: [sale('sale-0004', { userId: 'user-a', userName: 'Maya', netUSD: 20, rev: 1 })] }, { key: KEY_LAUNA });
  ok('re-keyed sale re-totals both rows', tillRow('Lara').bills_count === 0 && tillRow('Lara').voided === false
    && tillRow('Maya', DAY).pos_billed_ttc === 40, tillRows().map(x => [x.cashier, x.pos_billed_ttc, x.voided]));

  // If the register cannot be written, the till is told to send the batch again.
  d1.exec('ALTER TABLE industry_custom_rows RENAME TO industry_custom_rows_gone');
  r = await call({ op: 'pos_sales', resort: 'LAUNA', sales: [sale('sale-0005', { userId: 'user-e', userName: 'Hala' })] }, { key: KEY_LAUNA });
  ok('NEGATIVE: a failed register update is not acknowledged', r.status === 503 && r.json.ok === false && !r.json.sales, r);
  d1.exec('ALTER TABLE industry_custom_rows_gone RENAME TO industry_custom_rows');
  r = await call({ op: 'pos_sales', resort: 'LAUNA', sales: [sale('sale-0005', { userId: 'user-e', userName: 'Hala' })] }, { key: KEY_LAUNA });
  ok('the retry totals the cashier-day', r.json.ok && r.json.mirrored === 1 && tillRow('Hala').pos_billed_ttc === 20
    && d1.rows("SELECT COUNT(*) n FROM kiosk_pos_sales WHERE id = 'sale-0005'")[0].n === 1, r.json);
}

console.log('command center cannot overwrite a till close row');
{
  const before = tillRow('Rami');
  const post = async (rowsMap, session) => {
    const body = { industryCustomRows: rowsMap, industryRowEdits: {} };
    const req = new Request('https://example.test/app/api/industry_domain_store', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ISABI-Shell': DEPLOYED_SHELL_VER }, body: JSON.stringify(body) });
    const res = await handleIndustryDomainStore(req, env, session, body);
    return { status: res.status, json: await res.json() };
  };
  const ownerSeat = { id: 'u1', role: 'Owner', email: 'owner@example.test', full_name: 'Owner', companies: 'ALL', pbi_access: 'full' };
  // The client still holds the older zero copy (rev 2) and also tries a tombstone and a doctored total.
  let r = await post({ hsp_pos: [
    Object.assign({}, before, { rev: 2, bills_count: 0, pos_billed_ttc: 0, cash_usd: 0 }),
    { id: 'POS-CL-999', date: DAY, company: 'La Una', terminal: 'Hand keyed', pos_billed_ttc: 5, rev: 1 }
  ] }, ownerSeat);
  const afterStale = tillRow('Rami');
  ok('a stale client copy does not roll the row back', r.json.ok !== false && afterStale.rev === before.rev && afterStale.pos_billed_ttc === before.pos_billed_ttc, { r, afterStale });
  ok('a hand-keyed register row still saves (control)', d1.rows("SELECT COUNT(*) n FROM industry_custom_rows WHERE bucket = 'hsp_pos' AND row_id = 'POS-CL-999'")[0].n === 1, r);
  r = await post({ hsp_pos: [Object.assign({}, before, { rev: 99, voided: true })] }, ownerSeat);
  ok('NEGATIVE: a client tombstone with a higher rev does not hide the row', tillRow('Rami').rowVoided === 0 && tillRow('Rami').rev === before.rev, r);
  r = await post({ hsp_pos: [Object.assign({}, before, { rev: 100, pos_billed_ttc: 1, cash_usd: 1 })] }, ownerSeat);
  ok('NEGATIVE: a client edit with a higher rev does not change the totals', tillRow('Rami').pos_billed_ttc === before.pos_billed_ttc, r);

  // Row edits and workflow patches aimed at a till row are not stored; an ordinary one is.
  const wfKey = 'WF::hsp_pos::' + before.id;
  const body2 = { industryCustomRows: {}, industryRowEdits: {
    [wfKey]: { company: 'La Una', variance_usd: 0, status: 'Balanced', rev: 5 },
    [before.id]: { company: 'La Una', voided: true, rev: 6 },
    'WF::hsp_pos::POS-CL-999': { company: 'La Una', status: 'Balanced', rev: 1 }
  } };
  const req2 = new Request('https://example.test/app/api/industry_domain_store', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ISABI-Shell': DEPLOYED_SHELL_VER }, body: JSON.stringify(body2) });
  const res2 = await (await handleIndustryDomainStore(req2, env, ownerSeat, body2)).json();
  ok('the Command Center is told how many patches were not stored', res2.ok === true && res2.edits === 1 && res2.ignoredServerOwned === 2, res2);
  const editKeys = d1.rows('SELECT edit_key FROM industry_row_edits').map(x => x.edit_key);
  ok('NEGATIVE: a workflow patch or a void aimed at a till row is not stored, an ordinary one is',
    JSON.stringify(editKeys) === JSON.stringify(['WF::hsp_pos::POS-CL-999']) && isServerOwnedRowEditKey(wfKey) && !isServerOwnedRowEditKey('WF::hsp_pos::POS-CL-999'), editKeys);

  // The /api/sync mirror (second writer of the same table) holds the same line.
  const stats = await mirrorStoreDeltaToD1Tables(d1, {
    industryCustomRows: { hsp_pos: [
      Object.assign({}, before, { rev: 99, voided: true, pos_billed_ttc: 1 }),
      { id: 'POS-CL-950', date: DAY, company: 'La Una', terminal: 'Hand keyed 2', pos_billed_ttc: 7, rev: 1 }
    ] },
    industryRowEdits: { [wfKey]: { company: 'La Una', variance_usd: 0, status: 'Balanced', rev: 9 } }
  }, {}, ownerSeat);
  const afterMirror = tillRow('Rami');
  ok('NEGATIVE: the sync mirror does not overwrite a till row either', !(stats && stats.error) && afterMirror.rev === before.rev && afterMirror.rowVoided === 0
    && afterMirror.pos_billed_ttc === before.pos_billed_ttc && !d1.rows('SELECT edit_key FROM industry_row_edits').some(x => x.edit_key === wfKey), { stats, afterMirror });
  ok('the sync mirror still writes ordinary register rows (control)', d1.rows("SELECT COUNT(*) n FROM industry_custom_rows WHERE row_id = 'POS-CL-950'")[0].n === 1, stats);

  // And a client copy never travels to other clients inside the shared store document.
  const doc = stripServerOwnedCustomRows({
    industryCustomRows: { hsp_pos: [Object.assign({}, before, { rev: 999999, status: 'Balanced' }), { id: 'POS-CL-950' }], hsp_revenue: [{ id: before.id }] },
    industryRowEdits: { [wfKey]: { status: 'Balanced' }, 'WF::hsp_pos::POS-CL-950': { status: 'Balanced' } }
  });
  ok('NEGATIVE: till rows and their patches are stripped from the shared store document',
    JSON.stringify(doc.industryCustomRows.hsp_pos.map(x => x.id)) === JSON.stringify(['POS-CL-950']) && doc.industryCustomRows.hsp_revenue.length === 1
    && JSON.stringify(Object.keys(doc.industryRowEdits)) === JSON.stringify(['WF::hsp_pos::POS-CL-950']), doc);
}

console.log('attendance tablet');
{
  const vec = seed => Array.from({ length: 128 }, (_, i) => Math.sin(seed * 31 + i) * 0.2);
  const faces = [1, 2, 3].map(n => ({ id: `st-1:${n}`, staffId: 'st-1', staffName: 'Door Person', sample: n, descriptor: vec(1 + n * 0.001), pinhash: '', ts: DAY + 'T07:00:00Z' }));
  const evil = 'x" onfocus="alert(1)" autofocus x="';
  let r = await call({ op: 'sync', site: 'LAUNA', siteBu: 'La Una', device: 'gate',
    staff: [{ id: 'st-1', name: 'Door Person' }, { id: 'st-2', name: 'Pin Person' }, { id: evil, name: 'Evil Id' }],
    faces: faces.concat([{ id: 'st-2:0', staffId: 'st-2', sample: 0, descriptor: [], pinhash: 'a'.repeat(64), ts: DAY + 'T07:00:00Z' },
      { id: 'bad:1', staffId: evil, sample: 1, descriptor: vec(9), ts: DAY + 'T07:00:00Z' }]),
    punches: [{ id: 'p-1', staffId: 'st-1', staffName: 'Door Person', ts: DAY + 'T07:01:00Z', day: DAY, direction: 'in', method: 'face' },
      { id: 'p bad"1', staffId: 'st-1', ts: DAY + 'T07:02:00Z', day: DAY, direction: 'in', method: 'face' }] }, { key: KEY_LAUNA });
  ok('sync echoes punches, faces and staff', r.json.ok && r.json.punches.length === 1 && r.json.faces.length === 4
    && r.json.staff.length === 2 && r.json.staff.includes('st-2'), r.json);
  ok('NEGATIVE: ids that are not plain id characters are dropped everywhere',
    !JSON.stringify(r.json).includes('onfocus') && d1.rows("SELECT COUNT(*) n FROM kiosk_biometrics WHERE person_id LIKE '%onfocus%'")[0].n === 0
    && d1.rows('SELECT COUNT(*) n FROM kiosk_punches_ext')[0].n === 1);
  r = await call({ op: 'sync', site: 'LAUNA', punches: [{ id: 'p-1', staffId: 'st-1', staffName: 'Door Person', ts: DAY + 'T07:01:00Z', day: DAY, direction: 'out', method: 'face' }] }, { key: KEY_LAUNA });
  ok('a flipped punch updates in place', d1.rows("SELECT direction FROM kiosk_punches_ext WHERE id = 'p-1'")[0].direction === 'out'
    && d1.rows('SELECT COUNT(*) n FROM kiosk_punches_ext')[0].n === 1);
  r = await call({ op: 'sync', site: 'PALMS', punches: [{ id: 'p-1', staffId: 'zz', ts: DAY + 'T09:00:00Z', day: DAY, direction: 'in', method: 'pin' }] }, { key: KEY_ANY });
  ok('NEGATIVE: a punch id belongs to its first site, and the refusal is named', r.json.punches.length === 0 && r.json.rejectedPunches.includes('p-1')
    && d1.rows("SELECT site_key, staff_id FROM kiosk_punches_ext WHERE id = 'p-1'")[0].staff_id === 'st-1', r.json);

  r = await call({ op: 'roster', site: 'LAUNA', siteBu: 'La Una', restore: true }, { key: KEY_LAUNA });
  const ids = (r.json.faces || []).map(f => f.id).sort();
  ok('roster face ids match the tablet ids', JSON.stringify(ids) === JSON.stringify(['st-1:1', 'st-1:2', 'st-1:3', 'st-2:0']), ids);
  ok('restore returns usable vectors', r.json.faces.filter(f => f.descriptor.length === 128).length === 3);
  const names = r.json.staff.map(s => s.name).sort();
  ok('roster = tablet staff + this company\'s staff register', JSON.stringify(names) === JSON.stringify(['Door Person', 'Pin Person', 'Register Person']), names);

  for (const other of ['Blanca', 'WTC', '']) {
    r = await call({ op: 'roster', site: 'LAUNA', siteBu: other }, { key: KEY_LAUNA });
    const n2 = r.json.staff.map(s => s.name).sort();
    ok(`NEGATIVE: a La Una key asking for company "${other}" still gets only La Una`, JSON.stringify(n2) === JSON.stringify(names), n2);
  }
  // A signed-in seat that is not an Owner reaches only the sites of its own companies.
  const blancaSeat = { role: 'Supervisor', companies: 'Blanca' };
  const bioBefore = JSON.stringify(d1.rows('SELECT site_key, person_id, pinhash, face_samples FROM kiosk_biometrics ORDER BY site_key, person_id'));
  r = await call({ op: 'roster', site: 'LAUNA', restore: true }, { session: blancaSeat });
  ok('NEGATIVE: a Blanca seat cannot read the La Una roster', r.status === 403 && !r.json.staff && !r.json.faces, r);
  r = await call({ op: 'roster', site: 'WTC', restore: true }, { session: { role: 'Manager', companies: 'Blanca' } });
  ok('NEGATIVE: a Blanca seat cannot read the WTC roster', r.status === 403, r);
  r = await call({ op: 'sync', site: 'LAUNA', staff: [{ id: 'st-2', name: 'Pin Person', pinhash: 'd'.repeat(64) }] }, { session: blancaSeat });
  const r3 = await call({ op: 'sync_users', resort: 'LAUNA', users: [{ id: 'planted-2', name: 'Planted', role: 'supervisor', pinhash: 'd'.repeat(64) }] }, { session: blancaSeat });
  const r4 = await call({ op: 'roster', site: 'NOWHERE' }, { session: blancaSeat });
  ok('NEGATIVE: a Blanca seat cannot write La Una people or till accounts, nor reach an unknown site',
    r.status === 403 && r3.status === 403 && r4.status === 403
    && JSON.stringify(d1.rows('SELECT site_key, person_id, pinhash, face_samples FROM kiosk_biometrics ORDER BY site_key, person_id')) === bioBefore, [r.status, r3.status, r4.status]);
  r = await call({ op: 'roster', site: 'LAUNA' }, { session: { role: 'Manager', companies: 'La Una, Blanca' } });
  ok('a La Una seat reads its own site', r.status === 200 && r.json.staff.some(s => s.name === 'Register Person'), r.json.staff && r.json.staff.map(s => s.name));
  r = await call({ op: 'roster', site: 'LAUNA' }, { key: KEY_TILL_ONLY });
  ok('NEGATIVE: a till-only key cannot pull the attendance roster', r.status === 403, r);
  r = await call({ op: 'roster', site: 'LAUNA' }, { key: KEY_ATT_ONLY });
  ok('an attendance-only key reads the roster', r.status === 200 && r.json.staff.length === 3, r.json.staff && r.json.staff.map(s => s.name));
  r = await call({ op: 'roster', site: 'WTC' }, { key: KEY_ANY });
  ok('every attendance site maps to its company', JSON.stringify(r.json.staff.map(s => s.name)) === JSON.stringify(['Plant Person']), r.json.staff);

  r = await call({ op: 'roster', site: 'LAUNA', siteBu: 'La Una', redact: true }, { key: KEY_LAUNA });
  ok('redacted roster carries no vectors or PIN hashes', r.json.redacted === true && r.json.faces.every(f => f.descriptor.length === 0 && !f.pinhash)
    && r.json.staff.every(s => !s.pinhash) && JSON.stringify(r.json.faces.map(f => f.id).sort()) === JSON.stringify(ids), r.json.faces);

  r = await call({ op: 'verify', site: 'LAUNA', method: 'face', descriptor: vec(1.001) }, { key: KEY_LAUNA });
  ok('server-side face match', r.json.matched === true && r.json.staffId === 'st-1' && r.json.distance === undefined, r.json);
  r = await call({ op: 'verify', site: 'LAUNA', method: 'pin', pinhash: 'a'.repeat(64) }, { key: KEY_LAUNA });
  ok('server-side PIN match', r.json.matched === true && r.json.staffId === 'st-2', r.json);
  r = await call({ op: 'roster', site: 'BLANCA' }, { key: KEY_LAUNA });
  ok('a La Una key cannot read Blanca', r.status === 403, r);
  r = await call({ op: 'roster', site: 'PALMS', siteBu: 'Palms' }, { key: KEY_ANY });
  ok('another site sees none of La Una', r.json.staff.length === 0 && r.json.faces.length === 0, r.json);

  // People switched off, on the tablet side or in the staff register, leave the roster.
  d1.exec("INSERT INTO staff_members (id, name, company, role, status, voided) VALUES ('st-2', 'Pin Person', 'La Una', 'Waiter', 'Inactive', 0)");
  r = await call({ op: 'sync', site: 'LAUNA', staff: [{ id: 'st-9', name: 'Left Last Year', active: false }],
    faces: [1, 2, 3].map(n => ({ id: `st-9:${n}`, staffId: 'st-9', sample: n, descriptor: vec(70 + n * 0.001), ts: DAY + 'T07:00:00Z' })) }, { key: KEY_LAUNA });
  r = await call({ op: 'roster', site: 'LAUNA', restore: true }, { key: KEY_LAUNA });
  ok('NEGATIVE: a person made inactive in the staff register, or sent as inactive, is not on the roster',
    !r.json.staff.some(s => s.id === 'st-2' || s.id === 'st-9') && !r.json.faces.some(f => f.staffId === 'st-2' || f.staffId === 'st-9')
    && r.json.staff.some(s => s.id === 'st-1'), r.json.staff.map(s => s.id));
  r = await call({ op: 'verify', site: 'LAUNA', method: 'face', descriptor: vec(70.001) }, { key: KEY_LAUNA });
  ok('NEGATIVE: an inactive person does not clock in by face on the server', r.json.matched === false, r.json);
  r = await call({ op: 'verify', site: 'LAUNA', method: 'pin', pinhash: 'a'.repeat(64) }, { key: KEY_LAUNA });
  ok('NEGATIVE: a person switched off in the staff register does not clock in by PIN on the server either', r.json.matched === false, r.json);
  d1.exec("UPDATE staff_members SET status = ' active ' WHERE id = 'st-2'");
  r = await call({ op: 'roster', site: 'LAUNA' }, { key: KEY_LAUNA });
  const r5 = await call({ op: 'verify', site: 'LAUNA', method: 'pin', pinhash: 'a'.repeat(64) }, { key: KEY_LAUNA });
  ok('a register status of " active " (case, spaces) still counts as on, and the person is listed once',
    r.json.staff.filter(s => s.id === 'st-2').length === 1 && r5.json.matched === true, [r.json.staff.map(s => s.id), r5.json]);
  d1.exec("DELETE FROM staff_members WHERE id = 'st-2'");

  // Till cashiers and attendance staff at the same site are separate lists.
  r = await call({ op: 'sync_users', resort: 'LAUNA', users: [{ id: 'cash-1', name: 'Till Supervisor', role: 'supervisor', pinhash: 'b'.repeat(64), descriptors: [vec(5), vec(5.001), vec(5.002)] }] }, { key: KEY_LAUNA });
  ok('till cashiers sync', r.json.ok && r.json.users.length === 1 && r.json.users[0].id === 'cash-1', r.json);
  r = await call({ op: 'roster', site: 'LAUNA', restore: true }, { key: KEY_LAUNA });
  ok('NEGATIVE: the attendance roster never lists till cashiers or their PIN hashes',
    !r.json.staff.some(s => s.id === 'cash-1') && !JSON.stringify(r.json).includes('b'.repeat(64)), r.json.staff.map(s => s.id));
  r = await call({ op: 'verify', site: 'LAUNA', method: 'face', descriptor: vec(5) }, { key: KEY_LAUNA });
  ok('NEGATIVE: a till cashier face does not clock in on the attendance tablet', r.json.matched === false, r.json);
  r = await call({ op: 'verify_face', resort: 'LAUNA', descriptor: vec(1.001) }, { key: KEY_LAUNA });
  ok('NEGATIVE: an attendance face does not sign in on the till', r.json.matched === false, r.json);
  r = await call({ op: 'verify_face', resort: 'LAUNA', descriptor: vec(5) }, { key: KEY_LAUNA });
  ok('the till still recognises its own cashier', r.json.matched === true && r.json.userId === 'cash-1', r.json);
}

console.log('station keys made in the Command Center');
{
  const SUP = { role: 'Supervisor', companies: 'La Una' };
  const keyDoc = () => d1.rows("SELECT payload_json FROM edge_kv_store WHERE doc_key = 'kiosk_station_keys'")[0].payload_json;
  await call({ op: 'roster', site: 'LAUNA', device: 'gate', version: '0.6.0' }, { key: KEY_LAUNA });
  let r = await call({ op: 'list_station_keys' }, { session: OWNER });
  ok('the Owner lists the keys, with the site list', r.status === 200 && r.json.keys.length >= 4 && r.json.sites.length === 11
    && r.json.sites.find(s => s.code === 'LAUNA').till === true && r.json.sites.find(s => s.code === 'WTC').till === false, r.json);
  ok('NEGATIVE: the list carries no key and no hash', !/key_hash|[0-9a-f]{64}/.test(JSON.stringify(r.json)) && !JSON.stringify(r.json).includes(KEY_LAUNA), r.json);
  ok('the list shows when a tablet was last heard from', r.json.keys.some(k => k.last_seen_at && k.device === 'gate'), r.json.keys.map(k => [k.id, k.last_seen_at, k.device]));

  r = await call({ op: 'create_station_key', site: 'blanca', scope: 'pos', label: '  Blanca gate till  ' }, { session: OWNER });
  const made = r.json;
  ok('the Owner makes a till key for Blanca', r.status === 200 && made.ok && /^[A-HJ-NP-Za-km-z2-9]{24}$/.test(made.key)
    && made.site === 'BLANCA' && made.company === 'Blanca' && made.scope === 'pos' && made.label === 'Blanca gate till'
    && made.qr === `ISABIKEY1|BLANCA|pos|${made.key}`, made);
  ok('only the hash of the new key is stored', !keyDoc().includes(made.key) && keyDoc().includes(made.id));
  r = await call({ op: 'pos_sales', resort: 'BLANCA', sales: [sale('sale-blanca-1', { resort: 'BLANCA', userId: 'bl-1', userName: 'Blanca Cashier' })] }, { key: made.key });
  ok('the new key posts sales for its own resort', r.status === 200 && r.json.ok && r.json.company === 'Blanca', r);
  r = await call({ op: 'pos_sales', resort: 'LAUNA', sales: [sale('sale-blanca-2')] }, { key: made.key });
  const rr = await call({ op: 'roster', site: 'BLANCA' }, { key: made.key });
  ok('NEGATIVE: it works for no other resort and for no attendance roster', r.status === 403 && rr.status === 403, [r.status, rr.status]);
  const twin = await Promise.all([1, 2].map(n => call({ op: 'create_station_key', site: 'PALMS', scope: 'attendance', label: 'Palms door ' + n }, { session: OWNER })));
  ok('two keys made in the same instant get different ids and keys', twin[0].json.ok && twin[1].json.ok && twin[0].json.id !== twin[1].json.id && twin[0].json.key !== twin[1].json.key, twin.map(t => t.json.id));
  const twinWork = await Promise.all(twin.map(t => call({ op: 'roster', site: 'PALMS' }, { key: t.json.key })));
  ok('and neither overwrote the other: both are on file and both work', keyDoc().includes(twin[0].json.id) && keyDoc().includes(twin[1].json.id)
    && twinWork.every(w => w.status === 200), twinWork.map(w => w.status));
  const mix = await Promise.all([
    call({ op: 'revoke_station_key', id: twin[0].json.id }, { session: OWNER }),
    call({ op: 'create_station_key', site: 'VOILE', scope: 'attendance', label: 'Voile door' }, { session: OWNER }),
    call({ op: 'revoke_station_key', id: twin[1].json.id }, { session: OWNER })
  ]);
  const afterMix = (await call({ op: 'list_station_keys' }, { session: OWNER })).json.keys;
  ok('switching keys off while another is made loses none of the three changes', mix.every(m => m.json.ok)
    && afterMix.find(k => k.id === twin[0].json.id).revoked === true && afterMix.find(k => k.id === twin[1].json.id).revoked === true
    && afterMix.some(k => k.id === mix[1].json.id && !k.revoked)
    && (await call({ op: 'roster', site: 'PALMS' }, { key: twin[0].json.key })).status === 401
    && (await call({ op: 'roster', site: 'VOILE' }, { key: mix[1].json.key })).status === 200, afterMix.map(k => [k.id, k.revoked]));
  // Another Owner window switches a key off at the very moment this one is about to save a new key.
  let innerRevoke = null;
  d1.db.beforeKvWrite = async () => { innerRevoke = await call({ op: 'revoke_station_key', id: mix[1].json.id }, { session: OWNER }); };
  r = await call({ op: 'create_station_key', site: 'PLATINUM', scope: 'pos', label: 'Platinum gate till' }, { session: OWNER });
  const afterRace = (await call({ op: 'list_station_keys' }, { session: OWNER })).json.keys;
  ok('NEGATIVE: saving a new key never brings a key back that was switched off in the same moment', r.json.ok && innerRevoke && innerRevoke.json.ok
    && afterRace.find(k => k.id === mix[1].json.id).revoked === true && afterRace.some(k => k.id === r.json.id && !k.revoked)
    && (await call({ op: 'roster', site: 'VOILE' }, { key: mix[1].json.key })).status === 401, afterRace.map(k => [k.id, k.revoked]));
  // The general store route (/api/sync) can reach any stored document by name. The kiosk documents are shut to it.
  const viaSync = async (body, session) => {
    const req = new Request('https://example.test/app/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const res = await handleSync(req, env, session, body, {});
    return { status: res.status, text: await res.text() };
  };
  const groupSeat = { sub: 'u9', role: 'Group Supervisor', companies: 'ALL' };
  const docBeforeSync = keyDoc();
  const syncTries = [];
  for (const who of [groupSeat, { sub: 'u1', role: 'Owner', companies: 'ALL' }]) {
    for (const body of [
      { op: 'get_mfg', doc: 'kiosk_station_keys' },
      { op: 'patch', patch: { kiosk_station_keys: { keys: [{ id: 'planted', site_key: '*', scope: '', key_hash: 'f'.repeat(64) }] } } },
      { op: 'patch', doc: 'mfg_web_store', patch: { pos_revenue_posting: { sites: { launa: { from: '2020-01-01' } } } } },
      { op: 'get_mfg', doc: 'pos_revenue_posting' },
      { op: 'get_mfg', doc: 'kiosk_key_seen:any' }
    ]) {
      const x = await viaSync(body, who);
      syncTries.push(x.status === 403 && !/key_hash|[0-9a-f]{64}/.test(x.text));
    }
  }
  ok('NEGATIVE: the general store route neither serves nor patches the key list, the last-seen marks or the posting dates, for any seat',
    syncTries.every(Boolean) && keyDoc() === docBeforeSync && !keyDoc().includes('planted')
    && d1.rows("SELECT COUNT(*) n FROM edge_kv_store WHERE doc_key = 'pos_revenue_posting'")[0].n === 0, syncTries);
  r = await call({ op: 'provision_station_key', site: '*', rawKey: 'station-key-group-seat-06', id: 'group-seat' }, { session: { role: 'Group Supervisor', companies: 'ALL' } });
  ok('NEGATIVE: the older provisioning op also refuses a non-Owner seat that has every company', r.status === 403 && !keyDoc().includes('group-seat'), r);

  for (const [name, body] of [
    ['an unknown site', { site: 'NOWHERE', scope: 'pos', label: 'Typo site' }],
    ['no kind of tablet', { site: 'LAUNA', scope: '', label: 'No kind' }],
    ['a key for everything', { site: '*', scope: 'pos', label: 'Any site' }],
    ['a till key for a plant', { site: 'WTC', scope: 'pos', label: 'Plant till' }],
    ['a nameless tablet', { site: 'LAUNA', scope: 'attendance', label: ' ' }]
  ]) {
    r = await call(Object.assign({ op: 'create_station_key' }, body), { session: OWNER });
    ok(`NEGATIVE: ${name} is refused`, r.status === 400 && !r.json.key, r);
  }
  const before = keyDoc();
  const tries = [];
  for (const op of ['list_station_keys', 'create_station_key', 'revoke_station_key']) {
    const body = { op, site: 'LAUNA', scope: 'attendance', label: 'Sneaky', id: made.id };
    tries.push((await call(body, { key: KEY_LAUNA })).status, (await call(body, { key: KEY_ANY })).status,
      (await call(body, { session: SUP })).status, (await call(body)).status, (await call(body, { session: { role: 'Group Supervisor', companies: 'ALL' } })).status);
  }
  ok('NEGATIVE: a station key, a Supervisor seat, a stranger and a non-Owner seat with every company cannot list, make or switch off keys',
    JSON.stringify(tries) === JSON.stringify([403, 403, 403, 401, 403, 403, 403, 403, 401, 403, 403, 403, 403, 401, 403]) && keyDoc() === before, tries);

  r = await call({ op: 'revoke_station_key', id: made.id }, { session: OWNER });
  const again = await call({ op: 'revoke_station_key', id: made.id }, { session: OWNER });
  const gone = await call({ op: 'revoke_station_key', id: 'ksk-nope' }, { session: OWNER });
  ok('the Owner switches a key off (twice is harmless, an unknown id is named)', r.json.ok && again.json.ok && gone.status === 404, [r.json, again.json, gone.status]);
  r = await call({ op: 'pos_sales', resort: 'BLANCA', sales: [sale('sale-blanca-3', { resort: 'BLANCA' })] }, { key: made.key });
  ok('NEGATIVE: a switched-off key stops working', r.status === 401
    && d1.rows("SELECT COUNT(*) n FROM kiosk_pos_sales WHERE id = 'sale-blanca-3'")[0].n === 0, r);
  r = await call({ op: 'list_station_keys' }, { session: OWNER });
  const listed = r.json.keys.find(k => k.id === made.id);
  ok('the list shows it as switched off, and the older keys still work', listed && listed.revoked === true && listed.revoked_at
    && (await call({ op: 'roster', site: 'LAUNA' }, { key: KEY_LAUNA })).status === 200, listed);
}

console.log('switching a person off and on at the door');
{
  const vec = seed => Array.from({ length: 128 }, (_, i) => Math.sin(seed * 31 + i) * 0.2);
  const rosterOf = async extra => (await call(Object.assign({ op: 'roster', site: 'LAUNA', restore: true }, extra || {}), { key: KEY_LAUNA })).json;
  let r = await call({ op: 'sync', site: 'LAUNA', staff: [{ id: 'st-1', name: 'Door Person', active: false }] }, { key: KEY_LAUNA });
  let plain = await rosterOf();
  let full = await rosterOf({ includeInactive: true });
  ok('a person switched off at the door leaves the roster an older tablet gets', r.json.staff.includes('st-1') && !plain.staff.some(s => s.id === 'st-1')
    && !plain.faces.some(f => f.staffId === 'st-1'), plain.staff.map(s => s.id));
  const off = full.staff.find(s => s.id === 'st-1');
  ok('a tablet that asks sees them as switched off, without their enrolments', off && off.active === false && !off.pinhash
    && !full.faces.some(f => f.staffId === 'st-1'), off);
  r = await call({ op: 'verify', site: 'LAUNA', method: 'face', descriptor: vec(1.001) }, { key: KEY_LAUNA });
  ok('NEGATIVE: they do not clock in on the server', r.json.matched === false, r.json);
  r = await call({ op: 'sync', site: 'LAUNA', staff: [{ id: 'st-1', name: 'Door Person' }] }, { key: KEY_LAUNA });
  ok('NEGATIVE: an ordinary sync that says nothing about the switch does not switch them back on',
    !(await rosterOf()).staff.some(s => s.id === 'st-1'));
  r = await call({ op: 'sync', site: 'LAUNA', staff: [{ id: 'st-1', name: 'Door Person', active: true }] }, { key: KEY_LAUNA });
  plain = await rosterOf();
  ok('switching them back on restores the person with their enrolments', plain.staff.some(s => s.id === 'st-1' && s.active === true)
    && plain.faces.filter(f => f.staffId === 'st-1' && f.descriptor.length === 128).length === 3, plain.staff.map(s => s.id));
  r = await call({ op: 'verify', site: 'LAUNA', method: 'face', descriptor: vec(1.001) }, { key: KEY_LAUNA });
  ok('and they clock in again', r.json.matched === true && r.json.staffId === 'st-1', r.json);
  r = await call({ op: 'sync', site: 'LAUNA', staff: [{ id: 'stf-3', name: 'Voided Person', active: true }] }, { key: KEY_LAUNA });
  full = await rosterOf({ includeInactive: true });
  ok('NEGATIVE: a person voided in the staff register cannot be switched on from the tablet', !full.staff.some(s => s.id === 'stf-3'), full.staff.map(s => s.id));
  r = await call({ op: 'sync', site: 'LAUNA', staff: [{ id: 'st-1', name: 'Door Person', active: false }] }, { key: KEY_TILL_ONLY });
  ok('NEGATIVE: a till key cannot switch attendance staff', r.status === 403 && (await rosterOf()).staff.some(s => s.id === 'st-1'), r);
}

console.log('door tablet punches read by the Command Center');
{
  const feed = async (body, session, opts) => {
    const req = new Request('https://example.test/app/api/kiosk/punches', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    const res = await handleKioskPunchFeed(req, env, session || null, body || {}, Object.assign({ settleMs: 0 }, helpers, opts || {}));
    return { status: res.status, json: await res.json(), cors: res.headers.get('Access-Control-Allow-Origin') };
  };
  await call({ op: 'sync', site: 'LAUNA', punches: [
    { id: 'p-2', staffId: 'st-2', staffName: 'Pin Person', ts: DAY + 'T05:02:00.000Z', tzOffsetMin: 120, day: DAY, direction: 'in', method: 'pin', confidence: 0.4123456, snapshot: 'data:image/jpeg;base64,AAAA', note: 'weak match 0.47' }
  ] }, { key: KEY_LAUNA });
  await call({ op: 'sync', site: 'WTC', punches: [
    { id: 'p-wtc-1', staffId: 'stf-4', staffName: 'Plant Person', ts: DAY + 'T04:00:00.000Z', day: DAY, direction: 'in', method: 'face' }
  ] }, { key: KEY_ANY });
  let r = await feed({});
  ok('NEGATIVE: the punch list needs a signed-in seat', r.status === 401 && !r.json.punches, r);
  r = await feed({}, OWNER);
  const p2 = r.json.punches.find(p => p.id === 'p-2');
  ok('the Owner reads every site, each punch with its company', r.status === 200 && r.json.punches.length === 3 && p2 && p2.company === 'La Una' && p2.site === 'LAUNA'
    && p2.staffName === 'Pin Person' && p2.direction === 'in' && p2.tzOffsetMin === 120 && p2.confidence === 0.412 && p2.note === 'weak match 0.47'
    && r.json.punches.find(p => p.id === 'p-wtc-1').company === 'WTC', r.json);
  ok('NEGATIVE: the audit photo never travels in the list', !JSON.stringify(r.json).includes('data:image') && !('snapshot' in p2));
  ok('the list is same-origin only', r.cors === null, r.cors);
  const cursor = r.json.cursor;
  r = await feed({}, { role: 'Entry', companies: 'La Una' });
  ok('a La Una seat reads La Una only', r.json.punches.length === 2 && r.json.punches.every(p => p.company === 'La Una'), r.json.punches.map(p => p.id));
  r = await feed({}, { role: 'Supervisor', companies: 'Blanca' });
  ok('NEGATIVE: a Blanca seat reads none of them', r.status === 200 && r.json.punches.length === 0, r.json);
  r = await feed({ since: cursor.since, sinceId: cursor.sinceId }, OWNER);
  ok('a second pull from the cursor brings nothing', r.json.punches.length === 0 && r.json.more === false, r.json);
  await new Promise(res => setTimeout(res, 5));
  await call({ op: 'sync', site: 'LAUNA', punches: [{ id: 'p-2', staffId: 'st-2', staffName: 'Pin Person', ts: DAY + 'T05:02:00.000Z', tzOffsetMin: 120, day: DAY, direction: 'out', method: 'pin', rev: 1 }] }, { key: KEY_LAUNA });
  r = await feed({ since: cursor.since, sinceId: cursor.sinceId }, OWNER);
  ok('a punch corrected on the tablet comes again with its new direction', r.json.punches.length === 1 && r.json.punches[0].id === 'p-2'
    && r.json.punches[0].direction === 'out' && r.json.punches[0].rev === 1, r.json.punches);
  // A clock-out arrives in a later pull than its clock-in: the clock-in comes along as context.
  await call({ op: 'sync', site: 'BLANCA', punches: [{ id: 'p-bl-in', staffId: 'bl-9', staffName: 'Late Out', ts: DAY_PREV + 'T20:00:00.000Z', tzOffsetMin: 120, day: DAY_PREV, direction: 'in', method: 'face', snapshot: 'data:image/jpeg;base64,BBBB' }] }, { key: KEY_ANY });
  const afterIn = (await feed({}, OWNER)).json.cursor;
  await new Promise(res => setTimeout(res, 5));
  await call({ op: 'sync', site: 'BLANCA', punches: [{ id: 'p-bl-out', staffId: 'bl-9', staffName: 'Late Out', ts: DAY + 'T04:00:00.000Z', tzOffsetMin: 120, day: DAY, direction: 'out', method: 'face' },
    { id: 'p-bl-other', staffId: 'bl-8', staffName: 'Someone Else', ts: DAY_PREV + 'T20:05:00.000Z', day: DAY_PREV, direction: 'in', method: 'pin' }] }, { key: KEY_ANY });
  await call({ op: 'sync', site: 'PALMS', punches: [{ id: 'p-pa-in', staffId: 'bl-9', staffName: 'Same Id Other Site', ts: DAY_PREV + 'T20:00:00.000Z', day: DAY_PREV, direction: 'in', method: 'face' }] }, { key: KEY_ANY });
  r = await feed({ since: afterIn.since, sinceId: afterIn.sinceId }, { role: 'Supervisor', companies: 'Blanca' });
  ok('a later clock-out brings its earlier clock-in along, and nobody else\'s', r.json.punches.some(p => p.id === 'p-bl-out') && r.json.context.length === 1
    && r.json.context[0].id === 'p-bl-in' && r.json.context[0].direction === 'in' && r.json.context[0].company === 'Blanca'
    && !JSON.stringify(r.json).includes('data:image') && !JSON.stringify(r.json).includes('p-pa-in'), r.json);
  r = await feed({ since: afterIn.since, sinceId: afterIn.sinceId, noContext: true }, { role: 'Supervisor', companies: 'Blanca' });
  ok('a first pull that asks for no context gets none', r.json.punches.some(p => p.id === 'p-bl-out') && r.json.context.length === 0, r.json.context);
  // Context is the days around the change only, and people with no staff id are told apart by name.
  const beforeNamed = (await feed({}, OWNER)).json.cursor;
  await call({ op: 'sync', site: 'VOILE', punches: [
    { id: 'p-vo-old', staffId: 'vo-1', staffName: 'Voile One', ts: isoDay(-3) + 'T06:00:00.000Z', day: isoDay(-3), direction: 'in', method: 'face' },
    { id: 'p-vo-yday', staffId: 'vo-1', staffName: 'Voile One', ts: DAY_PREV + 'T06:00:00.000Z', day: DAY_PREV, direction: 'in', method: 'face' },
    { id: 'p-vo-2ago', staffId: 'vo-1', staffName: 'Voile One', ts: isoDay(-2) + 'T06:00:00.000Z', day: isoDay(-2), direction: 'in', method: 'face' },
    { id: 'p-vo3-5ago', staffId: 'vo-3', staffName: 'Voile Three', ts: isoDay(-5) + 'T06:00:00.000Z', day: isoDay(-5), direction: 'in', method: 'face' },
    { id: 'p-na-1', staffId: '', staffName: 'No Id Anna', ts: DAY_PREV + 'T06:00:00.000Z', day: DAY_PREV, direction: 'in', method: 'pin' },
    { id: 'p-nb-1', staffId: '', staffName: 'No Id Bassam', ts: DAY_PREV + 'T06:10:00.000Z', day: DAY_PREV, direction: 'in', method: 'pin' }] }, { key: KEY_ANY });
  const mid = (await feed({ since: beforeNamed.since, sinceId: beforeNamed.sinceId }, OWNER)).json.cursor;
  await new Promise(res => setTimeout(res, 5));
  await call({ op: 'sync', site: 'VOILE', punches: [
    { id: 'p-vo-today', staffId: 'vo-1', staffName: 'Voile One', ts: DAY + 'T06:00:00.000Z', day: DAY, direction: 'in', method: 'face' },
    { id: 'p-na-2', staffId: '', staffName: 'No Id Anna', ts: DAY + 'T06:00:00.000Z', day: DAY, direction: 'out', method: 'pin' },
    { id: 'p-void', staffId: 'vo-2', staffName: 'Voile Void', ts: DAY + 'T07:00:00.000Z', day: DAY, direction: 'in', method: 'face', void: true },
    // someone else's late punch from three days back is in the same pull: it must not widen the first person's days
    { id: 'p-vo3-late', staffId: 'vo-3', staffName: 'Voile Three', ts: isoDay(-3) + 'T08:00:00.000Z', day: isoDay(-3), direction: 'in', method: 'face' }] }, { key: KEY_ANY });
  r = await feed({ since: mid.since, sinceId: mid.sinceId }, OWNER);
  const ctxIds = r.json.context.map(p => p.id).sort();
  ok('context is two days either side of a changed punch: the edge days are sent, a punch three days back is not',
    ctxIds.includes('p-vo-yday') && ctxIds.includes('p-vo-2ago') && ctxIds.includes('p-vo3-5ago') && !ctxIds.includes('p-vo-old'), ctxIds);
  ok('NEGATIVE: two people with no staff id are told apart by name, neither gets the other\'s punches', ctxIds.includes('p-na-1') && !ctxIds.includes('p-nb-1'), ctxIds);
  ok('a punch voided on the tablet arrives marked as voided', r.json.punches.find(p => p.id === 'p-void').voided === true
    && r.json.punches.find(p => p.id === 'p-vo-today').voided === false, r.json.punches.map(p => [p.id, p.voided]));
  // A big pull: 95 people at one site, each with a punch today and one two days ago, and one person with
  // punches on 15 different days. The day list is too long for one statement and the people do not fit in
  // one either, so the range form and the chunking are both used. Everyone still gets exactly their own.
  const beforeBig = (await feed({}, OWNER)).json.cursor;
  const crowd = Array.from({ length: 95 }, (_, i) => 'pl-' + String(i).padStart(3, '0'));
  await call({ op: 'sync', site: 'PLATINUM', punches: crowd.map(id => ({ id: 'old-' + id, staffId: id, staffName: 'Crowd ' + id, ts: isoDay(-2) + 'T06:00:00.000Z', day: isoDay(-2), direction: 'in', method: 'face' }))
    .concat(crowd.slice(0, 3).map(id => ({ id: 'far-' + id, staffId: id, staffName: 'Crowd ' + id, ts: isoDay(-9) + 'T06:00:00.000Z', day: isoDay(-9), direction: 'in', method: 'face' }))) }, { key: KEY_ANY });
  const afterOld = (await feed({ since: beforeBig.since, sinceId: beforeBig.sinceId }, OWNER)).json.cursor;
  await new Promise(res => setTimeout(res, 5));
  await call({ op: 'sync', site: 'PLATINUM', punches: crowd.map(id => ({ id: 'new-' + id, staffId: id, staffName: 'Crowd ' + id, ts: DAY + 'T06:00:00.000Z', day: DAY, direction: 'out', method: 'face' })) }, { key: KEY_ANY });
  await call({ op: 'sync', site: 'PLATINUM', punches: Array.from({ length: 15 }, (_, k) => ({ id: 'span-' + k, staffId: 'pl-span', staffName: 'Many Days', ts: isoDay(-40 + k * 2) + 'T06:00:00.000Z', day: isoDay(-40 + k * 2), direction: 'in', method: 'face' })) }, { key: KEY_ANY });
  r = await feed({ since: afterOld.since, sinceId: afterOld.sinceId }, OWNER);
  const bigCtx = new Set(r.json.context.map(p => p.id));
  ok('a pull too big for one statement still gives every person their own neighbouring punches, and nothing else',
    r.json.punches.length === 110 && crowd.every(id => bigCtx.has('old-' + id)) && !r.json.context.some(p => p.id.startsWith('far-'))
    && r.json.context.length === 95 && r.json.context.every(p => p.site === 'PLATINUM'), [r.json.punches.length, r.json.context.length, [...bigCtx].filter(x => !x.startsWith('old-')).slice(0, 5)]);
  // One person entered on two tablets before either had the roster: same name, two staff ids, one site.
  const beforeTwoIds = (await feed({}, OWNER)).json.cursor;
  await call({ op: 'sync', site: 'KORRI', punches: [
    { id: 'p-2id-in', staffId: 'loc-aaa', staffName: 'Two Ids', ts: DAY_PREV + 'T06:00:00.000Z', day: DAY_PREV, direction: 'in', method: 'face' },
    { id: 'p-2id-out', staffId: 'loc-aaa', staffName: 'Two Ids', ts: DAY_PREV + 'T15:00:00.000Z', day: DAY_PREV, direction: 'out', method: 'face' },
    { id: 'p-2id-other', staffId: 'loc-ccc', staffName: 'Somebody Else', ts: DAY_PREV + 'T06:00:00.000Z', day: DAY_PREV, direction: 'in', method: 'face' }] }, { key: KEY_ANY });
  const afterTwoIds = (await feed({ since: beforeTwoIds.since, sinceId: beforeTwoIds.sinceId }, OWNER)).json.cursor;
  await new Promise(res => setTimeout(res, 5));
  await call({ op: 'sync', site: 'KORRI', punches: [
    { id: 'p-2id-next', staffId: 'loc-bbb', staffName: '  TWO   ids ', ts: DAY + 'T06:00:00.000Z', day: DAY, direction: 'in', method: 'face' }] }, { key: KEY_ANY });
  r = await feed({ since: afterTwoIds.since, sinceId: afterTwoIds.sinceId }, OWNER);
  const twoIds = r.json.context.map(p => p.id).sort();
  ok('a person under two staff ids at one site still gets all their own punches as context, by name, whatever the capitals and spaces',
    JSON.stringify(twoIds) === '["p-2id-in","p-2id-out"]', twoIds);
  // The other way round: the untidy name (double space, a tab) is on the punch stored first.
  const beforeMessy = (await feed({}, OWNER)).json.cursor;
  await call({ op: 'sync', site: 'PROPS', punches: [
    { id: 'p-messy-in', staffId: 'loc-m1', staffName: 'Rana  \t Saad', ts: DAY_PREV + 'T06:00:00.000Z', day: DAY_PREV, direction: 'in', method: 'face' }] }, { key: KEY_ANY });
  const afterMessy = (await feed({ since: beforeMessy.since, sinceId: beforeMessy.sinceId }, OWNER)).json;
  await new Promise(res => setTimeout(res, 5));
  await call({ op: 'sync', site: 'PROPS', punches: [
    { id: 'p-messy-out', staffId: 'loc-m2', staffName: 'rana saad', ts: DAY_PREV + 'T15:00:00.000Z', day: DAY_PREV, direction: 'out', method: 'face' }] }, { key: KEY_ANY });
  r = await feed({ since: afterMessy.cursor.since, sinceId: afterMessy.cursor.sinceId }, OWNER);
  ok('and the same when the untidy name was stored first: it is kept with single spaces and still found',
    afterMessy.punches.find(p => p.id === 'p-messy-in').staffName === 'Rana Saad' && JSON.stringify(r.json.context.map(p => p.id)) === '["p-messy-in"]'
    && d1.rows("SELECT staff_name FROM kiosk_punches_ext WHERE id = 'p-messy-in'")[0].staff_name === 'Rana Saad', r.json.context.map(p => p.id));
  r = await feed({ limit: 1 }, OWNER);
  const r2 = await feed({ limit: 1, since: r.json.cursor.since, sinceId: r.json.cursor.sinceId }, OWNER);
  ok('pages follow each other without repeating a punch', r.json.more === true && r.json.punches.length === 1 && r2.json.punches.length === 1
    && r.json.punches[0].id !== r2.json.punches[0].id, [r.json.punches.map(p => p.id), r2.json.punches.map(p => p.id)]);
  r = await feed({ fromDay: isoDay(1) }, OWNER);
  ok('a first pull can be limited to recent days', r.json.punches.length === 0, r.json.punches.map(p => p.id));
  r = await feed({}, OWNER, { settleMs: undefined });
  ok('a punch still inside the one-minute settling window is not handed out yet, so a cursor cannot pass a half-written upload', r.status === 200 && r.json.punches.length === 0 && r.json.more === false, r.json);
  r = await feed({ since: "' OR 1=1 --", sinceId: 'x', fromDay: "2026' OR '1'='1", limit: 'abc' }, { role: 'Supervisor', companies: 'Shacman' });
  ok('NEGATIVE: odd cursor values change nothing about what a seat may read', r.status === 200 && r.json.punches.length === 0, r.json);
}

console.log('till sales posted to venue revenue from a date the Owner sets');
{
  const revRows = () => d1.rows("SELECT row_id, company, rev, voided, payload_json FROM industry_custom_rows WHERE bucket = 'hsp_revenue' AND row_id LIKE 'HSP-REV-POS-%' ORDER BY row_id")
    .map(x => Object.assign({ row_id: x.row_id, rowCompany: x.company, rowRev: x.rev, rowVoided: x.voided }, JSON.parse(x.payload_json)));
  const live = (site, day) => revRows().filter(x => x.rowVoided === 0 && x.row_id.startsWith(`HSP-REV-POS-${site}-`) && (!day || x.date === day));
  const cents = n => Math.round(n * 100);
  const billed = (site, day) => cents(d1.rows('SELECT COALESCE(SUM(total_usd), 0) t FROM kiosk_pos_sales WHERE site_key = ? AND day = ? AND voided = 0', site.toLowerCase(), day)[0].t);
  const posted = (site, day) => live(site, day).reduce((a, x) => a + cents(x.ttc_usd), 0);
  const tillBilled = (company, day) => tillRows().filter(x => x.company === company && x.date === day && x.source === 'pos_till').reduce((a, x) => a + cents(x.pos_billed_ttc), 0);
  const setFrom = (site, from, who) => call({ op: 'set_pos_revenue_posting', site, from }, who || { session: OWNER });

  ok('nothing is posted to venue revenue until a date is set', revRows().length === 0 && billed('LAUNA', DAY) > 0);
  let r = await call({ op: 'get_pos_revenue_posting' }, { session: OWNER });
  ok('the Owner sees the five resorts, all without a date', r.status === 200 && r.json.sites.length === 5 && r.json.sites.every(s => s.from === ''), r.json);
  const sneaky = [(await setFrom('LAUNA', DAY, { key: KEY_LAUNA })).status, (await setFrom('LAUNA', DAY, { session: { role: 'Supervisor', companies: 'La Una' } })).status,
    (await setFrom('LAUNA', DAY, {})).status, (await call({ op: 'get_pos_revenue_posting' }, { key: KEY_ANY })).status,
    (await setFrom('LAUNA', DAY, { session: { role: 'Group Supervisor', companies: 'ALL' } })).status];
  ok('NEGATIVE: a station key, a Supervisor seat and a stranger cannot set or read the date', JSON.stringify(sneaky) === '[403,403,401,403,403]' && revRows().length === 0, sneaky);
  for (const [name, site, from] of [['a plant', 'WTC', DAY], ['a date in another format', 'LAUNA', '10/11/2026'], ['an impossible date', 'LAUNA', '2026-13-45'], ['an unknown site', 'NOWHERE', DAY]]) {
    r = await setFrom(site, from);
    ok(`NEGATIVE: ${name} is refused`, r.status === 400 && revRows().length === 0, r);
  }

  // Two Owner windows save the very first date at the same moment, when no dates are stored yet.
  let firstInner = null;
  d1.db.beforeKvInsert = async () => { firstInner = await setFrom('VOILE', DAY); };
  r = await setFrom('PALMS', DAY);
  const both = (await call({ op: 'get_pos_revenue_posting' }, { session: OWNER })).json.sites;
  ok('two first dates saved in the same moment are both kept', r.json.ok && firstInner && firstInner.json.ok
    && both.find(s => s.code === 'PALMS').from === DAY && both.find(s => s.code === 'VOILE').from === DAY, both);
  await setFrom('PALMS', ''); await setFrom('VOILE', '');

  r = await setFrom('LAUNA', DAY);
  let rows = live('LAUNA');
  ok('setting the date posts the stored sales of that day onward', r.json.ok && r.json.changedRows === rows.length && rows.length >= 1
    && r.json.sites.find(s => s.code === 'LAUNA').from === DAY && rows.every(x => x.date >= DAY), [r.json, rows.map(x => [x.row_id, x.ttc_usd])]);
  ok('venue revenue for the day equals the billed total of the stored sales, to the cent', posted('LAUNA', DAY) === billed('LAUNA', DAY) && posted('LAUNA', DAY) > 0, [posted('LAUNA', DAY), billed('LAUNA', DAY)]);
  ok('and equals the billed total of the till close rows', posted('LAUNA', DAY) === tillBilled('La Una', DAY), [posted('LAUNA', DAY), tillBilled('La Una', DAY)]);
  ok('days before the date are not posted', posted('LAUNA', DAY_PREV) === 0 && billed('LAUNA', DAY_PREV) > 0);
  const e = rows.find(x => x.category === 'Beach Entrance' && x.date === DAY);
  ok('row shape matches venue revenue', e && e.company === 'La Una' && e.rowCompany === 'La Una' && e.outlet === 'La Una Gate Till' && e.method === 'Gate Till'
    && e.source === 'pos_till' && e._customBucket === 'hsp_revenue' && e.voided === false && e.rooms === 0 && e.covers >= 1
    && new RegExp(`^HSP-REV-POS-LAUNA-${DAY_TAG}-[0-9A-F]{6}$`).test(e.id) && isServerOwnedCustomRow('hsp_revenue', e.id) && !isServerOwnedCustomRow('hsp_revenue', 'HSP-REV-900'), e);
  ok('the price includes 11% VAT: net plus VAT is the total', rows.every(x => cents(x.ht_usd) + cents(x.vat_usd) === cents(x.ttc_usd) && cents(x.ht_usd) === Math.round(cents(x.ttc_usd) / 1.11)), rows.map(x => [x.ht_usd, x.vat_usd, x.ttc_usd]));
  ok('Blanca, with no date, posts nothing', live('BLANCA').length === 0 && billed('BLANCA', DAY) > 0);

  // A sale with two categories, one priced in LBP: 2 x $20 entrance + 3 x 100,000 LBP snacks at 90,000 = $43.33.
  const mixed = sale('sale-mix-1', { userId: 'user-m', userName: 'Mix', totalUSD: 43.33, totalLBP: 3900000, netUSD: 43.33, lines: [
    { sku: 'ENT-ADULT', name: 'Entrance - Adult', category: 'Entrance', qty: 2, price: 20, cur: 'USD' },
    { sku: 'SNK-1', name: 'Snack', category: 'Snack Bar', qty: 3, price: 100000, cur: 'LBP' }] });
  const entBefore = cents(live('LAUNA', DAY).find(x => x.category === 'Beach Entrance').ttc_usd);
  r = await call({ op: 'pos_sales', resort: 'LAUNA', sales: [mixed] }, { key: KEY_LAUNA });
  const snack = live('LAUNA', DAY).find(x => x.category === 'Snack Bar');
  const entAfter = cents(live('LAUNA', DAY).find(x => x.category === 'Beach Entrance').ttc_usd);
  ok('a sale is split across its categories by value, and the parts add up to the sale', r.json.ok && r.json.revenueRows === 2 && snack && snack.covers === 3
    && cents(snack.ttc_usd) + (entAfter - entBefore) === 4333 && cents(snack.ttc_usd) === 333 && posted('LAUNA', DAY) === billed('LAUNA', DAY), [snack, entAfter - entBefore]);
  r = await call({ op: 'pos_sales', resort: 'LAUNA', sales: [mixed] }, { key: KEY_LAUNA });
  ok('a replay changes nothing', r.json.revenueRows === 0 && live('LAUNA', DAY).find(x => x.category === 'Snack Bar').rev === snack.rev, r.json);
  r = await call({ op: 'pos_sales', resort: 'LAUNA', sales: [Object.assign({}, mixed, { voided: true, rev: 1 })] }, { key: KEY_LAUNA });
  const snackGone = revRows().find(x => x.row_id === snack.row_id);
  ok('voiding the only sale of a category withdraws its row, and the day still ties', snackGone.rowVoided === 1 && snackGone.voided === true && snackGone.rev === snack.rev + 1
    && posted('LAUNA', DAY) === billed('LAUNA', DAY) && posted('LAUNA', DAY) === tillBilled('La Una', DAY), snackGone);
  r = await call({ op: 'pos_sales', resort: 'LAUNA', sales: [sale('sale-nolines', { userId: 'user-m', userName: 'Mix', lines: [], totalUSD: 7, netUSD: 7 })] }, { key: KEY_LAUNA });
  ok('a sale with no lines is still counted, under its own heading', live('LAUNA', DAY).some(x => x.category === 'Gate Till Sales' && cents(x.ttc_usd) === 700)
    && posted('LAUNA', DAY) === billed('LAUNA', DAY), live('LAUNA', DAY).map(x => [x.category, x.ttc_usd]));

  // The Command Center cannot restate or hide these rows, by either write path.
  const target = live('LAUNA', DAY).find(x => x.category === 'Beach Entrance');
  const ownerSeat = { id: 'u1', role: 'Owner', email: 'owner@example.test', full_name: 'Owner', companies: 'ALL', pbi_access: 'full' };
  const body = { industryCustomRows: { hsp_revenue: [
    Object.assign({}, target, { rev: 999, ttc_usd: 1, ht_usd: 1, vat_usd: 0 }),
    { id: 'HSP-REV-900', date: DAY, company: 'La Una', outlet: 'Hand keyed', category: 'Restaurant F&B', ht_usd: 9.01, vat_usd: 0.99, ttc_usd: 10, rev: 1 }
  ] }, industryRowEdits: { ['WF::hsp_revenue::' + target.id]: { company: 'La Una', ttc_usd: 1, rev: 9 }, [target.id]: { company: 'La Una', voided: true, rev: 9 } } };
  const req = new Request('https://example.test/app/api/industry_domain_store', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ISABI-Shell': DEPLOYED_SHELL_VER }, body: JSON.stringify(body) });
  const res = await (await handleIndustryDomainStore(req, env, ownerSeat, body)).json();
  const afterPost = revRows().find(x => x.row_id === target.row_id);
  ok('NEGATIVE: a Command Center copy with a higher rev does not change a posted row, a hand-keyed row still saves', afterPost.rev === target.rev && cents(afterPost.ttc_usd) === cents(target.ttc_usd)
    && res.ignoredServerOwned === 3 && d1.rows("SELECT COUNT(*) n FROM industry_custom_rows WHERE row_id = 'HSP-REV-900'")[0].n === 1
    && !d1.rows('SELECT edit_key FROM industry_row_edits').some(x => x.edit_key.includes(target.id)), [res, afterPost.rev]);
  await mirrorStoreDeltaToD1Tables(d1, { industryCustomRows: { hsp_revenue: [Object.assign({}, target, { rev: 999, voided: true })] }, industryRowEdits: {} }, {}, ownerSeat);
  const doc = stripServerOwnedCustomRows({ industryCustomRows: { hsp_revenue: [Object.assign({}, target, { rev: 999 }), { id: 'HSP-REV-900' }] }, industryRowEdits: { ['WF::hsp_revenue::' + target.id]: {}, 'WF::hsp_revenue::HSP-REV-900': {} } });
  ok('NEGATIVE: the sync mirror and the shared store document hold the same line', revRows().find(x => x.row_id === target.row_id).rowVoided === 0
    && JSON.stringify(doc.industryCustomRows.hsp_revenue.map(x => x.id)) === '["HSP-REV-900"]' && JSON.stringify(Object.keys(doc.industryRowEdits)) === '["WF::hsp_revenue::HSP-REV-900"]', doc);

  // Two tills of the same resort send at the same instant: the day's revenue rows still tie to the sales.
  const pair = await Promise.all(['a', 'b', 'c'].map(x => call({ op: 'pos_sales', resort: 'LAUNA', sales: [
    sale('sale-same-instant-' + x, { userId: 'user-' + x + x, userName: 'Twin ' + x, totalUSD: 11.11, netUSD: 11.11 })] }, { key: KEY_LAUNA })));
  ok('batches landing together leave venue revenue equal to the stored sales', pair.every(p => p.json.ok) && posted('LAUNA', DAY) === billed('LAUNA', DAY)
    && posted('LAUNA', DAY) === tillBilled('La Una', DAY), [posted('LAUNA', DAY), billed('LAUNA', DAY), tillBilled('La Una', DAY)]);

  // A second till batch lands between the moment the first one read the day's sales and the moment it
  // writes the rows: the first one must notice and total the day again.
  let nested = null;
  d1.beforeBatch = async () => {
    nested = await call({ op: 'pos_sales', resort: 'LAUNA', sales: [sale('sale-race-inner', { userId: 'user-ri', userName: 'Race In', totalUSD: 7.77, netUSD: 7.77 })] }, { key: KEY_LAUNA });
  };
  r = await call({ op: 'pos_sales', resort: 'LAUNA', sales: [sale('sale-race-outer', { userId: 'user-ro', userName: 'Race Out', totalUSD: 5.55, netUSD: 5.55 })] }, { key: KEY_LAUNA });
  ok('a batch that lands mid-write is not lost from venue revenue', r.json.ok && nested && nested.json.ok && posted('LAUNA', DAY) === billed('LAUNA', DAY)
    && posted('LAUNA', DAY) === tillBilled('La Una', DAY), [posted('LAUNA', DAY), billed('LAUNA', DAY)]);

  // The Owner clears the date at the moment a till batch is writing that day's rows.
  let cleared = null;
  d1.beforeBatch = async () => { cleared = await setFrom('LAUNA', ''); };
  r = await call({ op: 'pos_sales', resort: 'LAUNA', sales: [sale('sale-date-race', { userId: 'user-ro', userName: 'Race Out', totalUSD: 3.33, netUSD: 3.33 })] }, { key: KEY_LAUNA });
  ok('NEGATIVE: a date cleared during a till batch leaves no revenue row behind', r.json.ok && cleared && cleared.json.ok && live('LAUNA').length === 0, live('LAUNA').map(x => x.row_id));
  r = await setFrom('LAUNA', DAY);
  ok('setting the date again posts the day in full', posted('LAUNA', DAY) === billed('LAUNA', DAY) && posted('LAUNA', DAY) > 0, [posted('LAUNA', DAY), billed('LAUNA', DAY)]);

  // Sales keep landing through every attempt to total the day: the till is told to send again, never a wrong total.
  let storm = 0;
  const rearm = async () => {
    storm++;
    d1.beforeBatch = rearm;
    d1.exec(`INSERT INTO kiosk_pos_sales (id, site_key, day, num, user_id, user_name, total_usd, total_lbp, net_usd, net_lbp, rate, voided, rev, payload_json, updated_at)
      VALUES ('sale-storm-${storm}', 'launa', '${DAY}', '', 'user-st', 'Storm', 1, 90000, 1, 0, 90000, 0, 0, '{"lines":[]}', '${new Date().toISOString()}-${storm}')`);
  };
  d1.beforeBatch = rearm;
  r = await call({ op: 'pos_sales', resort: 'LAUNA', sales: [sale('sale-unsettled', { userId: 'user-ro', userName: 'Race Out', totalUSD: 2.22, netUSD: 2.22 })] }, { key: KEY_LAUNA });
  d1.beforeBatch = null;
  ok('NEGATIVE: a day that never settles is not acknowledged', r.status === 503 && r.json.ok === false && storm >= 4, [r.status, storm]);
  d1.exec("DELETE FROM kiosk_pos_sales WHERE id LIKE 'sale-storm-%'");   // the stand-in sales never went through a till
  r = await call({ op: 'pos_sales', resort: 'LAUNA', sales: [sale('sale-unsettled', { userId: 'user-ro', userName: 'Race Out', totalUSD: 2.22, netUSD: 2.22 })] }, { key: KEY_LAUNA });
  ok('and the resend settles it', r.json.ok && posted('LAUNA', DAY) === billed('LAUNA', DAY), [posted('LAUNA', DAY), billed('LAUNA', DAY)]);

  // If the revenue rows cannot be written, the till is told to send the batch again.
  d1.beforeBatch = async () => { throw new Error('rows table unavailable'); };
  r = await call({ op: 'pos_sales', resort: 'LAUNA', sales: [sale('sale-rev-fail', { userId: 'user-ro', userName: 'Race Out', totalUSD: 4.44, netUSD: 4.44 })] }, { key: KEY_LAUNA });
  ok('NEGATIVE: a failed venue revenue write is not acknowledged', r.status === 503 && r.json.ok === false && !r.json.sales && posted('LAUNA', DAY) !== billed('LAUNA', DAY), r);
  r = await call({ op: 'pos_sales', resort: 'LAUNA', sales: [sale('sale-rev-fail', { userId: 'user-ro', userName: 'Race Out', totalUSD: 4.44, netUSD: 4.44 })] }, { key: KEY_LAUNA });
  ok('the resend brings venue revenue back in line', r.json.ok && posted('LAUNA', DAY) === billed('LAUNA', DAY), [posted('LAUNA', DAY), billed('LAUNA', DAY)]);

  // A date whose re-total was cut short is repaired by saving the same date again.
  await setFrom('LAUNA', '');
  d1.beforeBatch = async () => { throw new Error('rows table unavailable'); };
  let threw = false;
  try { r = await setFrom('LAUNA', DAY); } catch (_) { threw = true; }
  const stuck = (await call({ op: 'get_pos_revenue_posting' }, { session: OWNER })).json.sites.find(s => s.code === 'LAUNA').from;
  ok('a re-total that fails is reported, not passed off as saved', !threw && r.status === 503 && r.json.ok === false && posted('LAUNA', DAY) === 0 && stuck === DAY, { threw, status: r && r.status, stuck });
  r = await setFrom('LAUNA', DAY);
  ok('saving the same date again completes it', r.json.ok && r.json.changedRows > 0 && posted('LAUNA', DAY) === billed('LAUNA', DAY) && posted('LAUNA', DAY) > 0, [r.json.changedRows, posted('LAUNA', DAY), billed('LAUNA', DAY)]);

  // Totals that are not whole cents are rounded when the sale is taken in, so the day still ties.
  r = await call({ op: 'pos_sales', resort: 'LAUNA', sales: [1, 2, 3].map(n => sale('sale-subcent-' + n, { userId: 'user-sc', userName: 'Sub Cent', totalUSD: 10.004, netUSD: 10.004 })) }, { key: KEY_LAUNA });
  ok('sub-cent totals still tie to the cent', r.json.ok && posted('LAUNA', DAY) === billed('LAUNA', DAY) && posted('LAUNA', DAY) === tillBilled('La Una', DAY)
    && cents(tillRow('Sub Cent', DAY).pos_billed_ttc) === 3000, [posted('LAUNA', DAY), billed('LAUNA', DAY), tillBilled('La Una', DAY)]);

  // Moving the date.
  const revBefore = revRows().find(x => x.row_id === target.row_id).rev;
  r = await setFrom('LAUNA', isoDay(1));
  ok('moving the date later withdraws the days before it', r.json.ok && r.json.changedRows >= 1 && live('LAUNA').length === 0
    && revRows().find(x => x.row_id === target.row_id).rev === revBefore + 1, [r.json.changedRows, live('LAUNA').length]);
  r = await call({ op: 'pos_sales', resort: 'LAUNA', sales: [sale('sale-after-move', { userId: 'user-m', userName: 'Mix' })] }, { key: KEY_LAUNA });
  ok('a sale on a day before the date posts no revenue row', r.json.ok && r.json.revenueRows === 0 && live('LAUNA').length === 0, r.json);
  r = await setFrom('LAUNA', DAY_PREV);
  ok('moving it earlier posts both days, each tying to its sales', posted('LAUNA', DAY) === billed('LAUNA', DAY) && posted('LAUNA', DAY_PREV) === billed('LAUNA', DAY_PREV)
    && posted('LAUNA', DAY_PREV) === 30 && revRows().find(x => x.row_id === target.row_id).rev === revBefore + 2, [posted('LAUNA', DAY), billed('LAUNA', DAY), posted('LAUNA', DAY_PREV)]);
  r = await setFrom('LAUNA', DAY_PREV);
  ok('saving the same date again changes nothing', r.json.ok && r.json.changedRows === 0, r.json);
  r = await call({ op: 'set_pos_revenue_posting', site: 'LAUNA', from: isoDay(1), expect: DAY }, { session: OWNER });
  ok('NEGATIVE: a window that still shows an older date cannot move it without seeing the current one', r.status === 409 && r.json.ok === false
    && r.json.sites.find(s => s.code === 'LAUNA').from === DAY_PREV
    && (await call({ op: 'get_pos_revenue_posting' }, { session: OWNER })).json.sites.find(s => s.code === 'LAUNA').from === DAY_PREV, r);
  r = await call({ op: 'set_pos_revenue_posting', site: 'LAUNA', from: DAY_PREV, expect: DAY_PREV }, { session: OWNER });
  ok('a window that shows the current date saves as before', r.json.ok === true, r.json);
  r = await setFrom('LAUNA', '');
  ok('clearing the date withdraws every posted row and stops posting', r.json.ok && live('LAUNA').length === 0 && r.json.sites.find(s => s.code === 'LAUNA').from === ''
    && (await call({ op: 'pos_sales', resort: 'LAUNA', sales: [sale('sale-after-clear', { userId: 'user-m', userName: 'Mix' })] }, { key: KEY_LAUNA })).json.revenueRows === 0
    && live('LAUNA').length === 0, r.json);
  ok('the till close register was never touched by any of this', tillBilled('La Una', DAY) === billed('LAUNA', DAY), [tillBilled('La Una', DAY), billed('LAUNA', DAY)]);
  ok('no em dash or arrow in stored text', !/[—→]/.test(JSON.stringify(revRows())));
}

console.log('door tablet same-name guard & fatherName on sync and roster');
{
  const vec = seed => Array.from({ length: 128 }, (_, i) => Math.cos(seed * 29 + i) * 0.25);

  // Seed active & switched-off door rows, active staff_members register row, and active employment row at LAUNA
  let r = await call({
    op: 'sync',
    site: 'LAUNA',
    staff: [
      { id: 'sn-door-on', name: 'Rami Edge Active', fatherName: 'Karim', active: true },
      { id: 'sn-door-off', name: 'Nader Edge Off', fatherName: 'Salim', active: true },
    ],
  }, { key: KEY_LAUNA });
  const rOff = await call({
    op: 'sync',
    site: 'LAUNA',
    staff: [{ id: 'sn-door-off', name: 'Nader Edge Off', fatherName: 'Salim', active: false }],
  }, { key: KEY_LAUNA });
  ok('seed door active & switched-off rows accepted', r.json.staff.includes('sn-door-on') && r.json.staff.includes('sn-door-off') && rOff.json.staff.includes('sn-door-off'), [r.json, rOff.json]);

  d1.exec(`CREATE TABLE IF NOT EXISTS employments (id TEXT PRIMARY KEY, staff TEXT DEFAULT '', company TEXT DEFAULT '', role TEXT DEFAULT '', type TEXT DEFAULT '', start_date TEXT DEFAULT '', end_date TEXT DEFAULT '', status TEXT DEFAULT 'Active', voided INTEGER DEFAULT 0, payload_json TEXT DEFAULT '{}');`);
  d1.exec(`INSERT OR REPLACE INTO staff_members (id, name, father_name, company, role, status, voided)
    VALUES ('sm-edge-launa', 'Tarek Edge Register', 'Fadi', 'La Una', 'Waiter', 'Active', 0)`);
  d1.exec(`INSERT OR REPLACE INTO employments (id, staff, company, role, type, start_date, end_date, status, voided)
    VALUES ('emp-edge-launa', 'Karim Edge Contract', 'La Una', 'Cook', 'Contract', '2026-01-01', '', 'Active', 0)`);

  // Attempt to sync new door staff clashing with active door, switched-off door, staff register, active contract, and 2nd batch clone
  r = await call({
    op: 'sync',
    site: 'LAUNA',
    staff: [
      { id: 'loc-dup-1', name: '  rami edge   active ', fatherName: 'Hassan' },
      { id: 'loc-dup-2', name: 'Nader Edge Off', fatherName: 'Salim' },
      { id: 'loc-dup-3', name: 'Tarek Edge Register', fatherName: 'Youssef' },
      { id: 'loc-dup-4', name: 'Karim Edge Contract', fatherName: '' },
      { id: 'loc-batch-ok', name: 'Walid Batch Unique', fatherName: 'Khoury' },
      { id: 'loc-batch-dup', name: 'walid batch unique', fatherName: 'Hadi' },
    ],
    faces: [
      { id: 'loc-dup-1:1', staffId: 'loc-dup-1', sample: 1, descriptor: vec(11) },
      { id: 'loc-dup-3:1', staffId: 'loc-dup-3', sample: 1, descriptor: vec(12) },
      { id: 'loc-batch-ok:1', staffId: 'loc-batch-ok', sample: 1, descriptor: vec(13) },
      { id: 'loc-batch-dup:1', staffId: 'loc-batch-dup', sample: 1, descriptor: vec(14) },
    ],
    punches: [
      { id: 'p-rej-1', staffId: 'loc-dup-1', staffName: 'Rami Edge Active', ts: DAY + 'T08:00:00.000Z', day: DAY, direction: 'in', method: 'pin' },
      { id: 'p-ok-batch', staffId: 'loc-batch-ok', staffName: 'Walid Batch Unique', ts: DAY + 'T08:01:00.000Z', day: DAY, direction: 'in', method: 'pin' },
    ],
  }, { key: KEY_LAUNA });

  const rejMap = new Map((r.json.rejectedStaff || []).map(x => [x.id, x]));
  ok('NEGATIVE: active door clash is rejected with father-based suggestion',
    rejMap.has('loc-dup-1') && rejMap.get('loc-dup-1').existingKind === 'door' && rejMap.get('loc-dup-1').existingActive === true
    && rejMap.get('loc-dup-1').existingName === 'Rami Edge Active'
    && rejMap.get('loc-dup-1').suggestedName === 'rami edge active (Hassan)',
    rejMap.get('loc-dup-1'));
  ok('NEGATIVE: switched-off door clash is rejected with existingActive=false',
    rejMap.has('loc-dup-2') && rejMap.get('loc-dup-2').existingActive === false
    && rejMap.get('loc-dup-2').suggestedName === 'Nader Edge Off (Salim)',
    rejMap.get('loc-dup-2'));
  ok('NEGATIVE: staff_members register clash is rejected (existingKind=staff)',
    rejMap.has('loc-dup-3') && rejMap.get('loc-dup-3').existingKind === 'staff',
    rejMap.get('loc-dup-3'));
  ok('NEGATIVE: active employment clash without father suggests "(2)"',
    rejMap.has('loc-dup-4') && rejMap.get('loc-dup-4').existingKind === 'contract'
    && rejMap.get('loc-dup-4').suggestedName === 'Karim Edge Contract (2)',
    rejMap.get('loc-dup-4'));
  ok('first new name in batch succeeds while second duplicate in same batch is rejected',
    r.json.staff.includes('loc-batch-ok') && !r.json.staff.includes('loc-batch-dup')
    && rejMap.has('loc-batch-dup') && rejMap.get('loc-batch-dup').existingKind === 'batch',
    { accepted: r.json.staff, batchDup: rejMap.get('loc-batch-dup') });
  ok('faces and punches for rejected staff are rejected and never written to D1',
    (r.json.rejectedFaces || []).includes('loc-dup-1:1') && (r.json.rejectedFaces || []).includes('loc-dup-3:1')
    && (r.json.rejectedFaces || []).includes('loc-batch-dup:1') && !(r.json.faces || []).includes('loc-dup-1:1')
    && (r.json.rejectedPunches || []).includes('p-rej-1') && !(r.json.punches || []).includes('p-rej-1')
    && (r.json.punches || []).includes('p-ok-batch')
    && d1.rows("SELECT id FROM kiosk_punches_ext WHERE id = 'p-rej-1'").length === 0,
    { rejF: r.json.rejectedFaces, rejP: r.json.rejectedPunches, okP: r.json.punches });

  // Switching an OFF row back ON fails if an active row now holds that name, and succeeds when free
  r = await call({ op: 'sync', site: 'LAUNA', staff: [{ id: 'sn-door-off', name: 'Nader Edge Off', active: true }] }, { key: KEY_LAUNA });
  ok('switching switched-off row back on succeeds when name is free', r.json.staff.includes('sn-door-off') && !(r.json.rejectedStaff || []).length, r.json);
  await call({ op: 'sync', site: 'LAUNA', staff: [{ id: 'sn-door-off', name: 'Nader Edge Off', active: false }] }, { key: KEY_LAUNA });
  await call({ op: 'sync', site: 'LAUNA', staff: [{ id: 'sn-door-off', name: 'Rami Edge Active', active: true }] }, { key: KEY_LAUNA })
    .then(resSwitch => {
      ok('NEGATIVE: switching switched-off row back on under a taken active name is rejected',
        (resSwitch.json.rejectedStaff || []).some(x => x.id === 'sn-door-off'), resSwitch.json);
    });

  // Switching sn-door-off back ON with its UNCHANGED own name fails when another active row holds that name
  d1.exec(`INSERT OR REPLACE INTO staff_members (id, name, father_name, company, role, status, voided)
    VALUES ('sm-nader-conflict', 'Nader Edge Off', 'Salim', 'La Una', 'Waiter', 'Active', 0)`);
  const resOwnSwitch = await call({ op: 'sync', site: 'LAUNA', staff: [{ id: 'sn-door-off', name: 'Nader Edge Off', active: true }] }, { key: KEY_LAUNA });
  ok('NEGATIVE: switching switched-off row back on with its unchanged own name is rejected when active homonym exists',
    (resOwnSwitch.json.rejectedStaff || []).some(x => x.id === 'sn-door-off')
    && !(resOwnSwitch.json.staff || []).includes('sn-door-off'),
    resOwnSwitch.json);

  // Active freelance_entries row at the site rejects duplicate door Add staff & punch sync
  d1.exec(`CREATE TABLE IF NOT EXISTS freelance_entries (id TEXT PRIMARY KEY, staff TEXT DEFAULT '', company TEXT DEFAULT '', date TEXT DEFAULT '', amount REAL DEFAULT 0, status TEXT DEFAULT 'Active', voided INTEGER DEFAULT 0, payload_json TEXT DEFAULT '{}');`);
  d1.exec(`INSERT OR REPLACE INTO freelance_entries (id, staff, company, date, amount, status, voided)
    VALUES ('fl-edge-launa', 'Ziad Edge Freelance', 'La Una', '2026-11-12', 80, 'Active', 0)`);
  const flSyncRes = await call({
    op: 'sync',
    site: 'LAUNA',
    staff: [{ id: 'loc-fl-dup', name: 'Ziad Edge Freelance', fatherName: 'Tarek' }],
    punches: [{ id: 'p-fl-dup', staffId: 'loc-fl-dup', staffName: 'Ziad Edge Freelance', ts: DAY + 'T08:15:00.000Z', day: DAY, direction: 'in', method: 'pin' }],
  }, { key: KEY_LAUNA });
  const flRej = (flSyncRes.json.rejectedStaff || []).find(x => x.id === 'loc-fl-dup');
  ok('NEGATIVE: active freelance_entries row rejects duplicate door staff & punch sync (existingKind=freelance)',
    flRej && flRej.existingKind === 'freelance' && flRej.suggestedName === 'Ziad Edge Freelance (Tarek)'
    && (flSyncRes.json.rejectedPunches || []).includes('p-fl-dup') && !(flSyncRes.json.punches || []).includes('p-fl-dup'),
    flSyncRes.json);

  // Roster carries fatherName from both door rows and staff_members register
  const rost = (await call({ op: 'roster', site: 'LAUNA', includeInactive: true }, { key: KEY_LAUNA })).json;
  const rDoor = (rost.staff || []).find(s => s.id === 'sn-door-on');
  const rReg = (rost.staff || []).find(s => s.id === 'sm-edge-launa');
  ok('roster includes fatherName from both door row and staff_members register',
    rDoor && rDoor.fatherName === 'Karim' && rReg && rReg.fatherName === 'Fadi',
    { rDoor, rReg });

  // Regression: unknown inactive local row (loc-*) is acked as deactivated no-op (no clash, no duplicate D1 insert) and its punches are refused;
  // staff_members register stays company-scoped; employments missing father_name falls back to staff_members.father_name; faces fatherName feeds suggestion.
  d1.exec(`INSERT OR REPLACE INTO staff_members (id, name, father_name, company, role, status, voided)
    VALUES ('sm-edge-empfb', 'Karim Edge Contract', 'Walid', 'La Una', 'Cook', 'Active', 0)`);
  const rost2 = (await call({ op: 'roster', site: 'LAUNA', includeInactive: true }, { key: KEY_LAUNA })).json;
  const rEmpFb = (rost2.staff || []).find(s => s.name === 'Karim Edge Contract');
  const rPlant = (rost2.staff || []).find(s => s.name === 'Plant Person');
  const rBlanca = (rost2.staff || []).find(s => s.name === 'Other Resort');
  ok('register company scoping excludes other companies and falls back to staff_members.father_name on employments',
    !rPlant && !rBlanca && rEmpFb && rEmpFb.fatherName === 'Walid',
    { rPlant, rBlanca, rEmpFb });

  const deadRes = await call({
    op: 'sync',
    site: 'LAUNA',
    staff: [{ id: 'loc-dead-off', name: 'Rami Edge Active', active: false }],
    punches: [{ id: 'p-dead-off', staffId: 'loc-dead-off', staffName: 'Rami Edge Active', ts: DAY + 'T09:00:00.000Z', day: DAY, direction: 'in', method: 'pin' }],
  }, { key: KEY_LAUNA });
  ok('unknown switched-off local staff acked as deactivated no-op without writing duplicate row and refuses punch',
    deadRes.status === 200 && (deadRes.json.staff || []).includes('loc-dead-off')
    && !(deadRes.json.rejectedStaff || []).some(x => x.id === 'loc-dead-off')
    && d1.rows("SELECT person_id FROM kiosk_biometrics WHERE person_id = 'loc-dead-off'").length === 0
    && (deadRes.json.rejectedPunches || []).includes('p-dead-off'),
    { status: deadRes.status, json: deadRes.json });

  const faceFatRes = await call({
    op: 'sync',
    site: 'LAUNA',
    staff: [{ id: 'loc-face-fat', name: 'Rami Edge Active' }],
    faces: [{ id: 'loc-face-fat:1', staffId: 'loc-face-fat', fatherName: 'Mahmoud', sample: 1, descriptor: vec(15) }],
  }, { key: KEY_LAUNA });
  const fRej = (faceFatRes.json.rejectedStaff || []).find(x => x.id === 'loc-face-fat');
  ok('faces payload fatherName supplies suggestedName when staff record omits fatherName',
    fRej && fRej.suggestedName === 'Rami Edge Active (Mahmoud)', fRej);

  const sneakRes = await call({
    op: 'sync',
    site: 'LAUNA',
    punches: [{ id: 'p-sneak-1', staffId: 'loc-sneak-1', staffName: 'Rami Edge Active', ts: DAY + 'T09:05:00.000Z', day: DAY, direction: 'in', method: 'pin' }],
  }, { key: KEY_LAUNA });
  ok('NEGATIVE: punch-only sync for unregistered loc- id with clashing active name is rejected and not written',
    sneakRes.status === 200
    && (sneakRes.json.rejectedPunches || []).includes('p-sneak-1')
    && !(sneakRes.json.punches || []).includes('p-sneak-1')
    && d1.rows("SELECT id FROM kiosk_punches_ext WHERE id = 'p-sneak-1'").length === 0,
    sneakRes.json);
}

console.log('pos void feed (/app/api/kiosk/pos-voids): Supervisor & Owner only + resort RLS');
{
  const posVoids = async (session, body = {}) => {
    const req = new Request('https://example.test/app/api/kiosk/pos-voids', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const res = await handleKioskPosVoidFeed(req, env, session, body, helpers);
    return { status: res.status, json: await res.json() };
  };

  // Seed one voided sale at BLANCA alongside LAUNA's voided sale-mix-1
  d1.exec(`INSERT OR REPLACE INTO kiosk_pos_sales (id, site_key, day, num, user_id, user_name, total_usd, total_lbp, net_usd, net_lbp, rate, voided, rev, payload_json, updated_at)
    VALUES ('sale-blanca-void-1', 'blanca', '${DAY}', '901', 'u-blanca', 'Blanca Till', 55, 4950000, 55, 0, 90000, 1, 2,
      '{"id":"sale-blanca-void-1","day":"${DAY}","num":"901","lines":[{"sku":"CAB","name":"Cabana Day","category":"Venue","qty":1,"price":55,"cur":"USD"}],"voided":true,"voided_by":"Nadine Till","void_reason":"Double swipe"}',
      '2026-11-17T18:30:00.000Z')`);

  const unauthed = await posVoids(null);
  ok('NEGATIVE: unauthenticated POS void feed request returns 401', unauthed.status === 401, unauthed);

  const deniedRoles = [
    ['Entry', { role: 'Entry', companies: 'La Una' }],
    ['Entry with wildcard company', { role: 'Entry', companies: 'ALL' }],
    ['Sales', { role: 'Sales', companies: 'La Una' }],
    ['Viewer', { role: 'Viewer', companies: 'La Una' }],
    ['Custom with wildcard company', { role: 'Custom', companies: 'ALL' }]
  ];
  for (const [label, sess] of deniedRoles) {
    const r = await posVoids(sess);
    ok(`NEGATIVE: ${label} refused with 403`, r.status === 403 && r.json && r.json.ok === false, [label, r]);
  }

  const supLaUna = await posVoids({ role: 'Supervisor', companies: 'La Una' });
  const idsLaUna = (supLaUna.json.voids || []).map(v => v.id);
  const mixRow = (supLaUna.json.voids || []).find(v => v.id === 'sale-mix-1');
  ok('La Una Supervisor gets 200 with La Una voided sale + line summary and zero Blanca leakage',
    supLaUna.status === 200 && idsLaUna.includes('sale-mix-1') && !idsLaUna.includes('sale-blanca-void-1')
    && mixRow && /Entrance - Adult/.test(mixRow.summary) && /Snack/.test(mixRow.summary) && mixRow.total_usd === 43.33,
    { status: supLaUna.status, idsLaUna, mixRow });

  const supWtc = await posVoids({ role: 'Supervisor', companies: 'WTC' });
  ok('WTC Supervisor (non-Hospitality) gets 200 with empty POS void list',
    supWtc.status === 200 && Array.isArray(supWtc.json.voids) && supWtc.json.voids.length === 0, supWtc);

  const ownerRes = await posVoids(OWNER);
  const ownerIds = (ownerRes.json.voids || []).map(v => v.id);
  const blancaRow = (ownerRes.json.voids || []).find(v => v.id === 'sale-blanca-void-1');
  ok('Owner sees both La Una and Blanca POS till voids with operator and reason metadata',
    ownerRes.status === 200 && ownerIds.includes('sale-mix-1') && ownerIds.includes('sale-blanca-void-1')
    && blancaRow && blancaRow.voided_by === 'Nadine Till' && blancaRow.void_reason === 'Double swipe',
    { status: ownerRes.status, ownerIds, blancaRow });

  const supEntryLaUna = await posVoids({ role: 'Supervisor + Entry', companies: 'La Una' });
  const supEntryIds = (supEntryLaUna.json.voids || []).map(v => v.id);
  ok('Supervisor + Entry sees its assigned La Una POS till voids (200) without Blanca leakage',
    supEntryLaUna.status === 200 && supEntryIds.includes('sale-mix-1') && !supEntryIds.includes('sale-blanca-void-1'),
    { status: supEntryLaUna.status, supEntryIds });

  // Printed-before-void + lower-amount rekey Sentinel enrichment on /api/kiosk/pos-voids
  d1.exec(`CREATE TABLE IF NOT EXISTS alert_rules (
    id TEXT PRIMARY KEY,
    kind TEXT DEFAULT 'override',
    payload_json TEXT DEFAULT '{}',
    updated_at TEXT DEFAULT ''
  )`);
  d1.exec(`INSERT OR REPLACE INTO kiosk_pos_sales (id, site_key, day, num, user_id, user_name, total_usd, total_lbp, net_usd, net_lbp, rate, voided, rev, payload_json, updated_at) VALUES
    ('sale-lu-rekey-v', 'launa', '${DAY}', '920', 'u-cash1', 'Cashier Rita', 60, 5400000, 60, 0, 90000, 1, 2,
      '{"id":"sale-lu-rekey-v","day":"${DAY}","num":"920","voided":true,"printed":true,"voided_by":"Cashier Rita","voided_at":"2026-11-17T11:00:00.000Z","void_reason":"Wrong items"}',
      '2026-11-17T11:00:00.000Z'),
    ('sale-lu-rekey-act', 'launa', '${DAY}', '921', 'u-cash1', 'Cashier Rita', 25, 2250000, 25, 0, 90000, 0, 1,
      '{"id":"sale-lu-rekey-act","day":"${DAY}","num":"921","ts":"2026-11-17T11:12:00.000Z"}',
      '2026-11-17T11:12:00.000Z'),
    ('sale-lu-unprinted', 'launa', '${DAY}', '922', 'u-cash2', 'Cashier Ziad', 40, 3600000, 40, 0, 90000, 1, 2,
      '{"id":"sale-lu-unprinted","day":"${DAY}","num":"922","voided":true,"printed":false,"voided_by":"Cashier Ziad","voided_at":"2026-11-17T12:00:00.000Z"}',
      '2026-11-17T12:00:00.000Z'),
    ('sale-lu-omitted', 'launa', '${DAY}', '930', 'u-cash3', 'Cashier Tarek', 50, 4500000, 50, 0, 90000, 1, 2,
      '{"id":"sale-lu-omitted","day":"${DAY}","num":"930","voided":true,"voided_by":"Cashier Tarek","voided_at":"2026-11-17T08:00:00.000Z"}',
      '2026-11-17T08:00:00.000Z'),
    ('sale-lu-late-act', 'launa', '${DAY}', '931', 'u-cash3', 'Cashier Tarek', 20, 1800000, 20, 0, 90000, 0, 1,
      '{"id":"sale-lu-late-act","day":"${DAY}","num":"931","ts":"2026-11-17T13:00:00.000Z"}',
      '2026-11-17T13:00:00.000Z')`);
  const enrRes = await posVoids({ role: 'Supervisor', companies: 'La Una' });
  const rVoid = (enrRes.json.voids || []).find(v => v.id === 'sale-lu-rekey-v');
  const uVoid = (enrRes.json.voids || []).find(v => v.id === 'sale-lu-unprinted');
  const omVoid = (enrRes.json.voids || []).find(v => v.id === 'sale-lu-omitted');
  ok('POS void feed flags printed_before_void, treats omitted printed as false, and rejects >180m lower_rekey despite close ticket #',
    rVoid && rVoid.printed_before_void === true && rVoid.lower_rekey
    && rVoid.lower_rekey.id === 'sale-lu-rekey-act' && rVoid.lower_rekey.num === '921'
    && rVoid.lower_rekey.total_usd === 25 && rVoid.lower_rekey.drop_usd === 35 && rVoid.lower_rekey.delta_min === 12
    && uVoid && uVoid.printed_before_void === false && uVoid.lower_rekey === null
    && omVoid && omVoid.printed_before_void === false && omVoid.lower_rekey === null,
    { rVoid, uVoid, omVoid });

  d1.exec(`INSERT OR REPLACE INTO alert_rules (id, kind, payload_json, updated_at) VALUES ('ind_hsp_10', 'override', '{"enabled":true,"params":{"max_shift_voids":3,"rekey_window_min":360}}', '2026-11-17T14:00:00Z')`);
  const enrTunedRes = await posVoids({ role: 'Supervisor', companies: 'La Una' });
  const omVoidTuned = (enrTunedRes.json.voids || []).find(v => v.id === 'sale-lu-omitted');
  d1.exec(`DELETE FROM alert_rules WHERE id = 'ind_hsp_10'`);
  const enrResetRes = await posVoids({ role: 'Supervisor', companies: 'La Una' });
  const omVoidReset = (enrResetRes.json.voids || []).find(v => v.id === 'sale-lu-omitted');
  ok('POS void feed reads ind_hsp_10 rekey_window_min override (+300m matches at 360m, null again when restored)',
    omVoidTuned && omVoidTuned.lower_rekey && omVoidTuned.lower_rekey.id === 'sale-lu-late-act' && omVoidTuned.lower_rekey.delta_min === 300
    && omVoidReset && omVoidReset.lower_rekey === null,
    { omVoidTuned, omVoidReset });
}

console.log('supervisor domain void snapshots & note clearing without resurrection (d1_store)');
{
  d1.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, full_name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
      pin_code TEXT DEFAULT '', role TEXT NOT NULL DEFAULT 'Entry', companies TEXT NOT NULL DEFAULT 'WTC',
      pbi_access TEXT DEFAULT 'full', statements_access TEXT DEFAULT 'full', status TEXT DEFAULT 'Active',
      custom_perms TEXT DEFAULT '{}', payload_json TEXT DEFAULT '{}'
    );
    CREATE TABLE IF NOT EXISTS expenses (
      id TEXT PRIMARY KEY, name TEXT DEFAULT '', date TEXT DEFAULT '', rep_date TEXT DEFAULT '', company TEXT DEFAULT '',
      category TEXT DEFAULT '', subcategory TEXT DEFAULT '', supplier TEXT DEFAULT '', equipment TEXT DEFAULT '', method TEXT DEFAULT '',
      qty REAL DEFAULT 0, amount REAL DEFAULT 0, reference TEXT DEFAULT '',
      for_equipment INTEGER DEFAULT 0, item_summary TEXT DEFAULT '',
      source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '',
      voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '',
      modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '',
      rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}'
    );
  `);
  const SUP_LU = { id: 'u11', email: 'sup@launa.test', full_name: 'La Una Sup', role: 'Supervisor', companies: 'La Una' };
  const OWNER_FU = { id: 'u1', email: 'owner@example.test', full_name: 'Group Owner', role: 'Owner', companies: 'ALL' };
  const postRec = async (body, sess) => {
    const req = new Request('https://example.test/app/api/records', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ISABI-Shell': DEPLOYED_SHELL_VER }, body: JSON.stringify(body) });
    const res = await handleRecordsPost(req, env, sess, body);
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  const postDom = async (body, sess) => {
    const req = new Request('https://example.test/app/api/industry_domain_store', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ISABI-Shell': DEPLOYED_SHELL_VER }, body: JSON.stringify(body) });
    const res = await handleIndustryDomainStore(req, env, sess, body);
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  const postSync = async (patchDoc, sess) => {
    const body = { op: 'patch', doc: 'mfg_web_store', patch: { mfg_web_store: Object.assign({ minShellVer: DEPLOYED_SHELL_VER }, patchDoc) } };
    const req = new Request('https://example.test/app/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ISABI-Shell': DEPLOYED_SHELL_VER }, body: JSON.stringify(body) });
    const res = await handleSync(req, env, sess, body, {});
    return { status: res.status, json: await res.json().catch(() => null) };
  };

  // Seed existing custom row + existing row edit via Owner, then void as read-only Supervisor carrying void_snapshot
  const seedDom = await postDom({
    industryCustomRows: {
      hsp_revenue: [{ id: 'HSP-RT-SNAP-1', company: 'La Una', date: DAY, outlet: 'Beach', ttc_usd: 120, rev: 1, voided: false }]
    },
    industryRowEdits: {
      'Hospitality & Resorts::Venue Close::HSP-ED-SNAP-1': {
        ind: 'Hospitality & Resorts', company: 'La Una', primaryId: 'HSP-ED-SNAP-1',
        tableTitle: 'Venue Close', domainTblKey: 'hsp_revenue', headers: ['ID', 'Amount'], cells: ['HSP-ED-SNAP-1', '$80'], rev: 1, voided: false
      }
    }
  }, OWNER_FU);
  ok('Owner seeds existing domain row & edit before Supervisor void', seedDom.status === 200, seedDom);

  const supVoidDom = await postDom({
    industryCustomRows: {
      hsp_revenue: [{
        id: 'HSP-RT-SNAP-1', company: 'La Una', date: DAY, outlet: 'Beach', ttc_usd: 120, rev: 2,
        voided: true, voided_by: 'Spoof', void_reason: 'Sup Note 1',
        void_snapshot: { date: DAY, counterparty: 'Beach', amount: '$120', domainTblKey: 'hsp_revenue', tableTitle: 'Venue Close' }
      }]
    },
    industryRowEdits: {
      'Hospitality & Resorts::Venue Close::HSP-ED-SNAP-1': {
        ind: 'Hospitality & Resorts', company: 'La Una', primaryId: 'HSP-ED-SNAP-1',
        tableTitle: 'Venue Close', domainTblKey: 'hsp_revenue', headers: ['ID', 'Amount'], cells: ['HSP-ED-SNAP-1', '$80'], rev: 2,
        voided: true, voided_by: 'Spoof', void_reason: 'Sup Edit Note 1',
        void_snapshot: { date: DAY, counterparty: 'Guest', amount: '$80', domainTblKey: 'hsp_revenue', tableTitle: 'Venue Close', headers: ['ID', 'Amount'], cells: ['HSP-ED-SNAP-1', '$80'] }
      }
    }
  }, SUP_LU);
  const storedCustomSnap = JSON.parse(d1.rows("SELECT payload_json FROM industry_custom_rows WHERE bucket='hsp_revenue' AND row_id='HSP-RT-SNAP-1'")[0].payload_json);
  const storedEditSnap = JSON.parse(d1.rows("SELECT payload_json FROM industry_row_edits WHERE edit_key='Hospitality & Resorts::Venue Close::HSP-ED-SNAP-1'")[0].payload_json);
  ok('read-only Supervisor voids existing domain row & edit with void_snapshot (200) + server actor stamped',
    supVoidDom.status === 200 && storedCustomSnap.voided === true && storedCustomSnap.voided_by === 'La Una Sup'
    && storedCustomSnap.void_snapshot && storedCustomSnap.void_snapshot.tableTitle === 'Venue Close'
    && storedEditSnap.voided === true && storedEditSnap.voided_by === 'La Una Sup' && storedEditSnap.void_snapshot,
    { status: supVoidDom.status, storedCustomSnap, storedEditSnap });

  // Note clearing via handleIndustryDomainStore (Supervisor & Owner) without resurrection
  const clrDomSup = await postDom({
    industryCustomRows: { hsp_revenue: [Object.assign({}, storedCustomSnap, { rev: 3, void_reason: '' })] },
    industryRowEdits: { 'Hospitality & Resorts::Venue Close::HSP-ED-SNAP-1': Object.assign({}, storedEditSnap, { rev: 3, void_reason: '' }) }
  }, SUP_LU);
  const afterClrCustom = JSON.parse(d1.rows("SELECT payload_json FROM industry_custom_rows WHERE bucket='hsp_revenue' AND row_id='HSP-RT-SNAP-1'")[0].payload_json);
  const afterClrEdit = JSON.parse(d1.rows("SELECT payload_json FROM industry_row_edits WHERE edit_key='Hospitality & Resorts::Venue Close::HSP-ED-SNAP-1'")[0].payload_json);
  ok('Supervisor clears void_reason to empty across industry_custom_rows & industry_row_edits without resurrecting old note',
    clrDomSup.status === 200 && !('void_reason' in afterClrCustom) && !('void_reason' in afterClrEdit),
    { clrDomSup, afterClrCustom, afterClrEdit });

  // Owner note set & clear across handleRecordsPost + handleSync (including omitted void_reason on clear)
  await postRec({ table: 'expenses', record: { id: 'exp-d1-clr-1', company: 'La Una', date: DAY, rep_date: DAY, amount_usd: 90, voided: true, void_reason: 'Temp D1 note' } }, OWNER_FU);
  const clrRec = await postRec({ table: 'expenses', record: { id: 'exp-d1-clr-1', company: 'La Una', date: DAY, rep_date: DAY, amount_usd: 90, voided: true, void_reason: '' } }, OWNER_FU);
  const storedExp = JSON.parse(d1.rows("SELECT payload_json FROM expenses WHERE id='exp-d1-clr-1'")[0].payload_json);
  ok('Owner clears void_reason on handleRecordsPost without resurrecting Temp D1 note',
    clrRec.status === 200 && !('void_reason' in storedExp), { clrRec, storedExp });

  // Mandatory void reason (400 void_reason_required) on active -> voided high-value row in D1
  await postRec({ table: 'expenses', record: { id: 'exp-d1-vr-1', company: 'La Una', date: DAY, rep_date: DAY, amount_usd: 650, voided: false } }, OWNER_FU);
  const blockNoReason = await postRec({ table: 'expenses', record: { id: 'exp-d1-vr-1', company: 'La Una', voided: true } }, OWNER_FU);
  const allowWithReason = await postRec({ table: 'expenses', record: { id: 'exp-d1-vr-1', company: 'La Una', voided: true, void_reason: 'D1 mandatory check' } }, OWNER_FU);
  ok('d1_store enforces HTTP 400 void_reason_required on active -> void >= $500 and accepts with reason',
    blockNoReason.status === 400 && blockNoReason.json && blockNoReason.json.code === 'void_reason_required' && allowWithReason.status === 200,
    { blockNoReason, allowWithReason });

  await postSync({
    customRecords: { expenses: [{ id: 'exp-sync-clr-1', company: 'La Una', date: DAY, rep_date: DAY, amount_usd: 40, voided: true, void_reason: 'Sync Old Note', rev: 1 }] },
    industryCustomRows: { hsp_revenue: [{ id: 'HSP-SYNC-CLR-1', company: 'La Una', date: DAY, ttc_usd: 60, voided: true, void_reason: 'Sync Ind Note', rev: 1 }] },
    industryRowEdits: { 'Hospitality & Resorts::Venue Close::HSP-SYNC-ED-1': { ind: 'Hospitality & Resorts', company: 'La Una', primaryId: 'HSP-SYNC-ED-1', voided: true, void_reason: 'Sync Ed Note', rev: 1 } }
  }, OWNER_FU);
  const supSyncClr = await postSync({
    customRecords: { expenses: [{ id: 'exp-sync-clr-1', company: 'La Una', date: DAY, rep_date: DAY, amount_usd: 40, voided: true, void_reason: '', rev: 2 }] },
    industryCustomRows: { hsp_revenue: [{ id: 'HSP-SYNC-CLR-1', company: 'La Una', date: DAY, ttc_usd: 60, voided: true, rev: 2 }] },
    industryRowEdits: { 'Hospitality & Resorts::Venue Close::HSP-SYNC-ED-1': { ind: 'Hospitality & Resorts', company: 'La Una', primaryId: 'HSP-SYNC-ED-1', voided: true, void_reason: '', rev: 2 } }
  }, SUP_LU);
  const syncKv = JSON.parse(d1.rows("SELECT payload_json FROM edge_kv_store WHERE doc_key='mfg_web_store'")[0].payload_json);
  const sExp = ((syncKv.customRecords || {}).expenses || []).find(x => x.id === 'exp-sync-clr-1');
  const sIcr = (((syncKv.industryCustomRows || {}).hsp_revenue) || []).find(x => x.id === 'HSP-SYNC-CLR-1');
  const sIre = (syncKv.industryRowEdits || {})['Hospitality & Resorts::Venue Close::HSP-SYNC-ED-1'];
  ok('handleSync (Supervisor & Owner) clears void_reason across customRecords, industryCustomRows & industryRowEdits without resurrection',
    supSyncClr.status === 200 && sExp && !('void_reason' in sExp) && sIcr && !('void_reason' in sIcr) && sIre && !('void_reason' in sIre),
    { supSyncClr, sExp, sIcr, sIre });
}

console.log('kiosk totp (POS & Attendance offline-sync)');
{
  const prevSecret = env.ISABI_JWT_SECRET;
  const secPos1 = encodeBase32(new Uint8Array([1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20]));
  const secPos2 = encodeBase32(new Uint8Array([21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40]));
  const secAttMgr = encodeBase32(new Uint8Array([41,42,43,44,45,46,47,48,49,50,51,52,53,54,55,56,57,58,59,60]));
  const nowStep = Math.floor(Date.now() / 30000);

  delete env.ISABI_JWT_SECRET;
  const noSec = await call({
    op: 'totp_enroll', totpScope: 'pos', site: 'LAUNA', subjectId: 'sup-1', secret: secPos1, rev: 1
  }, { key: KEY_TILL_ONLY });
  ok('NEGATIVE: totp_enroll returns 503 when ISABI_JWT_SECRET is missing', noSec.status === 503, noSec);

  env.ISABI_JWT_SECRET = 'kiosk-totp-test-secret-phase3b-32bytes!!';

  const attKeyOnPos = await call({
    op: 'totp_enroll', totpScope: 'pos', site: 'LAUNA', subjectId: 'sup-1', secret: secPos1, rev: 1
  }, { key: KEY_ATT_ONLY });
  ok('NEGATIVE: attendance station key is rejected (403) on POS TOTP ops', attKeyOnPos.status === 403, attKeyOnPos);

  const posKeyOnAtt = await call({
    op: 'totp_enroll', totpScope: 'attendance', site: 'LAUNA', subjectId: 'mgr', secret: secAttMgr, rev: 1
  }, { key: KEY_TILL_ONLY });
  ok('NEGATIVE: pos station key is rejected (403) on Attendance TOTP ops', posKeyOnAtt.status === 403, posKeyOnAtt);

  const posOnWtc = await call({
    op: 'totp_enroll', totpScope: 'pos', site: 'WTC', subjectId: 'sup-1', secret: secPos1, rev: 1
  }, { key: KEY_ANY });
  ok('NEGATIVE: pos TOTP rejects non-resort site WTC (400)', posOnWtc.status === 400, posOnWtc);

  const enrPos1 = await call({
    op: 'totp_enroll', totpScope: 'pos', site: 'LAUNA', subjectId: 'sup-1', subjectName: 'Supervisor Alpha', role: 'supervisor',
    secret: secPos1, algorithm: 'SHA-256', rev: 1, initialStep: nowStep - 2
  }, { key: KEY_TILL_ONLY });
  const enrPos2 = await call({
    op: 'totp_enroll', totpScope: 'pos', site: 'LAUNA', subjectId: 'sup-2', subjectName: 'Supervisor Beta', role: 'supervisor',
    secret: secPos2, algorithm: 'SHA-256', rev: 1
  }, { key: KEY_TILL_ONLY });
  const enrAtt = await call({
    op: 'totp_enroll', totpScope: 'attendance', site: 'WTC', subjectId: 'mgr', subjectName: 'WTC Manager', role: 'manager',
    secret: secAttMgr, algorithm: 'SHA-256', rev: 1
  }, { key: KEY_ANY });
  ok('totp_enroll succeeds for POS (La Una) and Attendance (WTC) without leaking secret',
    enrPos1.status === 200 && enrPos1.json.ok && enrPos2.json.ok && enrAtt.json.ok
    && !JSON.stringify(enrPos1.json).includes(secPos1) && !JSON.stringify(enrPos1.json).includes('kv1.'),
    [enrPos1, enrPos2, enrAtt]);

  const stRes = await call({ op: 'totp_status', totpScope: 'pos', site: 'LAUNA' }, { key: KEY_TILL_ONLY });
  const stJson = JSON.stringify(stRes.json);
  ok('totp_status returns metadata only and never leaks ciphertext or Base32 secret',
    stRes.status === 200 && stRes.json.subjects.length === 2 && !stJson.includes(secPos1) && !stJson.includes('kv1.'),
    stRes);

  // Transplant test: copy secret_enc encrypted for (launa, pos, sup-1) into (blanca, pos, sup-1) -> AAD decrypt fails
  const origEnc = d1.rows("SELECT secret_enc FROM kiosk_totp WHERE site_key='launa' AND scope='pos' AND subject_id='sup-1'")[0].secret_enc;
  d1.db.prepare(
    "INSERT OR REPLACE INTO kiosk_totp (site_key, scope, subject_id, subject_name, role, secret_enc, algorithm, digits, period, last_used_step, active, rev) VALUES ('blanca','pos','sup-1','Transplant','supervisor',?,'SHA-256',6,30,0,1,1)"
  ).run(origEnc);
  const codeNow1 = await computeTotpAtStep(secPos1, nowStep, { algorithm: 'SHA-256', digits: 6 });
  const transRes = await call({ op: 'totp_verify', totpScope: 'pos', site: 'BLANCA', subjectId: 'sup-1', code: codeNow1 }, { key: KEY_ANY });
  ok('NEGATIVE: AAD blocks ciphertext transplanted from La Una to Blanca', transRes.status === 200 && transRes.json.matched === false, transRes);

  // 1:N POS supervisor verify omitting subjectId matches sup-2, burns step, then blocks immediate replay
  const code2Now = await computeTotpAtStep(secPos2, nowStep, { algorithm: 'SHA-256', digits: 6 });
  const ver2 = await call({
    op: 'totp_verify', totpScope: 'pos', site: 'LAUNA', code: code2Now, callerId: 'c-1', callerName: 'Maya', action: 'void_sale', targetId: 'sale-99'
  }, { key: KEY_TILL_ONLY });
  const replay2 = await call({
    op: 'totp_verify', totpScope: 'pos', site: 'LAUNA', code: code2Now, callerId: 'c-1', callerName: 'Maya', action: 'void_sale', targetId: 'sale-99'
  }, { key: KEY_TILL_ONLY });
  ok('POS 1:N totp_verify matches sup-2, burns step, and blocks replay of same code',
    ver2.status === 200 && ver2.json.matched === true && ver2.json.subjectId === 'sup-2'
    && replay2.status === 200 && replay2.json.matched === false && replay2.json.replayed === true,
    [ver2, replay2]);

  const code2Next = await computeTotpAtStep(secPos2, nowStep + 1, { algorithm: 'SHA-256', digits: 6 });
  const ver2Next = await call({ op: 'totp_verify', totpScope: 'pos', site: 'LAUNA', code: code2Next }, { key: KEY_TILL_ONLY });
  ok('next step (+1) still succeeds after previous step was burned', ver2Next.status === 200 && ver2Next.json.matched === true && ver2Next.json.subjectId === 'sup-2', ver2Next);

  // 5-strike rate-limit lockout on fixed IP/subject
  let lockHit = null;
  for (let i = 0; i < 6; i++) {
    const res = await call({ op: 'totp_verify', totpScope: 'attendance', site: 'WTC', subjectId: 'mgr', code: '000000' }, { key: KEY_ANY, ip: '10.99.99.99' });
    if (res.status === 429) { lockHit = res; break; }
  }
  ok('5 wrong TOTP codes trigger 429 rate-limit lockout on Attendance', Boolean(lockHit && lockHit.status === 429 && lockHit.json.rate_limited), lockHit);

  // totp_burn monotonic step sync + future-step cap (+2 max)
  const burnOk = await call({
    op: 'totp_burn', totpScope: 'pos', site: 'LAUNA',
    burns: [
      { id: 'burn-1', subjectId: 'sup-1', subjectName: 'Supervisor Alpha', callerId: 'c-1', callerName: 'Maya', action: 'void_sale', targetId: 'sale-100', usedStep: nowStep, ts: new Date().toISOString() },
      { id: 'burn-poison', subjectId: 'sup-1', subjectName: 'Supervisor Alpha', callerId: 'c-1', callerName: 'Maya', action: 'void_sale', targetId: 'sale-101', usedStep: nowStep + 50000, ts: new Date().toISOString() }
    ]
  }, { key: KEY_TILL_ONLY });
  const sup1StepAfter = d1.rows("SELECT last_used_step FROM kiosk_totp WHERE site_key='launa' AND scope='pos' AND subject_id='sup-1'")[0].last_used_step;
  ok('totp_burn advances normal step and caps future-skewed poison step without bricking supervisor',
    burnOk.status === 200 && burnOk.json.syncedIds.length === 2 && burnOk.json.clampedIds.includes('burn-poison') && sup1StepAfter === nowStep,
    { burnOk, sup1StepAfter });

  // Revoke tombstone + stale offline enroll block (including equal-rev tombstone tie) + higher-rev re-enroll
  const revSup2 = await call({ op: 'totp_revoke', totpScope: 'pos', site: 'LAUNA', subjectId: 'sup-2', rev: 2 }, { key: KEY_TILL_ONLY });
  const staleResurrect = await call({ op: 'totp_enroll', totpScope: 'pos', site: 'LAUNA', subjectId: 'sup-2', secret: secPos2, rev: 1 }, { key: KEY_TILL_ONLY });
  const equalRevResurrect = await call({ op: 'totp_enroll', totpScope: 'pos', site: 'LAUNA', subjectId: 'sup-2', secret: secPos2, rev: 2 }, { key: KEY_TILL_ONLY });
  const stAfterRev = await call({ op: 'totp_status', totpScope: 'pos', site: 'LAUNA' }, { key: KEY_TILL_ONLY });
  const sup2State = (stAfterRev.json.subjects || []).find(s => s.subjectId === 'sup-2');
  const reEnrollSup2 = await call({ op: 'totp_enroll', totpScope: 'pos', site: 'LAUNA', subjectId: 'sup-2', secret: secPos2, rev: 3 }, { key: KEY_TILL_ONLY });
  ok('totp_revoke writes active=0 tombstone; lower/equal-rev enroll cannot resurrect it; higher-rev re-enroll succeeds',
    revSup2.status === 200 && staleResurrect.json.applied === false && staleResurrect.json.stale_rev === true
    && equalRevResurrect.json.applied === false && equalRevResurrect.json.stale_rev === true
    && sup2State && sup2State.active === false && sup2State.rev >= 2
    && reEnrollSup2.status === 200 && reEnrollSup2.json.applied === true && reEnrollSup2.json.rev === 3,
    { revSup2, staleResurrect, equalRevResurrect, sup2State, reEnrollSup2 });

  // Owner remote list_kiosk_totp & revoke_kiosk_totp (Station key & non-Owner blocked with 403/401; never leaks secret_enc)
  const listKeyBlocked = await call({ op: 'list_kiosk_totp' }, { key: KEY_ANY });
  const revKeyBlocked = await call({ op: 'revoke_kiosk_totp', site: 'LAUNA', scope: 'pos', subjectId: 'sup-2' }, { key: KEY_ANY });
  const listEntryBlocked = await call({ op: 'list_kiosk_totp' }, { session: { sub: 'u3', role: 'Entry', companies: ['La Una'] } });
  const listSupBlocked = await call({ op: 'list_kiosk_totp' }, { session: { sub: 'u4', role: 'Supervisor', companies: ['La Una'] } });
  const listOwner = await call({ op: 'list_kiosk_totp' }, { session: { sub: 'u1', role: 'Owner', companies: 'All' } });
  const listOwnerJson = JSON.stringify(listOwner.json || {});
  ok('NEGATIVE: list_kiosk_totp and revoke_kiosk_totp reject station keys & non-Owner seats (401/403); Owner list never leaks secret',
    listKeyBlocked.status === 403 && revKeyBlocked.status === 403 && listEntryBlocked.status === 401 && listSupBlocked.status === 403
    && listOwner.status === 200 && Array.isArray(listOwner.json.subjects) && listOwner.json.subjects.length >= 3
    && Array.isArray(listOwner.json.audits) && listOwner.json.audits.length >= 1
    && !listOwnerJson.includes(secPos1) && !listOwnerJson.includes('kv1.'),
    { listKeyBlocked, revKeyBlocked, listEntryBlocked, listSupBlocked, listOwner });

  const ownerRev = await call({ op: 'revoke_kiosk_totp', site: 'LAUNA', scope: 'pos', subjectId: 'sup-2' }, { session: { sub: 'u1', role: 'Owner', companies: 'All' } });
  const afterOwnerRev = await call({ op: 'totp_status', totpScope: 'pos', site: 'LAUNA' }, { key: KEY_TILL_ONLY });
  const sup2AfterOwnerRev = (afterOwnerRev.json.subjects || []).find(s => s.subjectId === 'sup-2');
  const listAfterOwnerRev = await call({ op: 'list_kiosk_totp' }, { session: { sub: 'u1', role: 'Owner', companies: 'All' } });
  const revAudit = (listAfterOwnerRev.json.audits || []).find(a => a.subjectId === 'sup-2' && a.action === 'revoke' && a.mode === 'remote_owner');
  ok('Owner revoke_kiosk_totp bumps rev tombstone, hides secret, clears active, and logs remote_owner audit row',
    ownerRev.status === 200 && ownerRev.json.revoked === true && ownerRev.json.rev === 4
    && sup2AfterOwnerRev && sup2AfterOwnerRev.active === false && sup2AfterOwnerRev.rev === 4
    && Boolean(revAudit),
    { ownerRev, sup2AfterOwnerRev, revAudit });

  if (prevSecret === undefined) delete env.ISABI_JWT_SECRET;
  else env.ISABI_JWT_SECRET = prevSecret;
}

console.log('pos_catalog_sync & multi-resort outlet routing');
{
  d1.exec(`CREATE TABLE IF NOT EXISTS fx_rates (id TEXT PRIMARY KEY, name TEXT DEFAULT '', currency TEXT DEFAULT 'LBP', start_date TEXT DEFAULT '', end_date TEXT DEFAULT '', amount REAL DEFAULT 89500, voided INTEGER DEFAULT 0);
    INSERT OR REPLACE INTO fx_rates (id, name, currency, start_date, end_date, amount, voided) VALUES ('fx-live-1', 'Market Rate', 'LBP', '2026-01-01', 'Open', 89500, 0);`);

  d1.db.prepare(
    "INSERT OR REPLACE INTO industry_custom_rows (bucket, row_id, company, rev, voided, updated_at, payload_json) VALUES (?, ?, ?, 1, 0, ?, ?)"
  ).run('hsp_menu', 'MNU-LU-901', 'La Una', new Date().toISOString(), JSON.stringify({
    id: 'MNU-LU-901',
    sku: 'BAR-MOJITO',
    company: 'La Una',
    item: 'Passionfruit Mojito — Virgin',
    ticket: 'Virgin Mojito',
    category: 'Cocktails · Bar',
    outlet: 'Pool Bar',
    price_ttc: 12.00,
    stock_mode: 'recipe_bom',
    recipe_cost: 2.15,
    prep_station: 'Pool & Main Bar',
    station_output: 'both',
    modifier_groups: ['MOD-LU-ICE'],
  }));
  d1.db.prepare(
    "INSERT OR REPLACE INTO industry_custom_rows (bucket, row_id, company, rev, voided, updated_at, payload_json) VALUES (?, ?, ?, 1, 0, ?, ?)"
  ).run('hsp_menu', 'MNU-BL-902', 'Blanca', new Date().toISOString(), JSON.stringify({
    id: 'MNU-BL-902',
    sku: 'FOOD-BURGER',
    company: 'Blanca',
    item: 'Blanca Burger',
    category: 'Main Course · Kitchen',
    outlet: 'Main Dining',
    price_ttc: 18.00,
    stock_mode: 'recipe_bom',
    recipe_cost: 5.40,
  }));
  d1.db.prepare(
    "INSERT OR REPLACE INTO industry_custom_rows (bucket, row_id, company, rev, voided, updated_at, payload_json) VALUES (?, ?, ?, 1, 0, ?, ?)"
  ).run('hsp_modifiers', 'MOD-LU-ICE', 'La Una', new Date().toISOString(), JSON.stringify({
    id: 'MOD-LU-ICE',
    company: 'La Una',
    name: 'Ice & Sweetness',
    required: false,
    min_sel: 0,
    max_sel: 2,
    options: [{ name: 'Less Ice', price_usd: 0 }, { name: 'Extra Mint', price_usd: 1.5, stock_sku: 'SKU-MINT' }],
  }));

  const attBlk = await call({ op: 'pos_catalog_sync', site: 'LAUNA' }, { key: KEY_ATT_ONLY });
  ok('NEGATIVE: attendance station key is blocked from pos_catalog_sync (403)', attBlk.status === 403, attBlk);

  const wrongSite = await call({ op: 'pos_catalog_sync', site: 'BLANCA' }, { key: KEY_LAUNA });
  ok('NEGATIVE: La Una key is blocked from Blanca pos_catalog_sync (403)', wrongSite.status === 403, wrongSite);

  const catRes = await call({ op: 'pos_catalog_sync', site: 'LAUNA' }, { key: KEY_TILL_ONLY });
  const luItem = (catRes.json.items || []).find(x => x.id === 'MNU-LU-901');
  const blLeak = (catRes.json.items || []).some(x => x.id === 'MNU-BL-902');
  ok('pos_catalog_sync returns La Una menu, ASCII-normalized dashes, both station_output, modifiers, and active FX rate with zero cross-resort leak',
    catRes.status === 200 && catRes.json.ok === true && catRes.json.company === 'La Una'
    && catRes.json.fxRate === 89500 && !blLeak && luItem
    && luItem.name === 'Passionfruit Mojito - Virgin' && luItem.vatRate === 11
    && luItem.stationOutput === 'both' && luItem.stockMode === 'recipe_bom'
    && (catRes.json.modifiers || []).length === 1 && catRes.json.unchanged === false,
    catRes.json);

  const catSame = await call({ op: 'pos_catalog_sync', site: 'LAUNA', rev: catRes.json.rev }, { key: KEY_TILL_ONLY });
  ok('pos_catalog_sync fast-paths unchanged rev',
    catSame.status === 200 && catSame.json.ok === true && catSame.json.unchanged === true && !catSame.json.items,
    catSame.json);

  const nonGate = await call({
    op: 'pos_sales',
    resort: 'LAUNA',
    sales: [sale('sale-outlet-1', {
      userId: 'user-outlet',
      userName: 'Pool Bartender',
      outlet: 'Pool Bar',
      lines: [{ sku: 'BAR-MOJITO', name: 'Passionfruit Mojito - Virgin', category: 'Cocktails · Bar', qty: 1, price: 12, cur: 'USD', modifiers: [{ name: 'Extra Mint', price: 1.5 }] }],
      totalUSD: 12, totalLBP: 1074000, tender: { usd: 12, lbp: 0, changeUSD: 0, changeLBP: 0 }, netUSD: 12, netLBP: 0, rate: 89500,
    })],
  }, { key: KEY_TILL_ONLY });
  const barTillRow = tillRow('Pool Bartender');
  ok('non-Gate outlet sale names terminal with resort + outlet while preserving Gate Till default',
    nonGate.status === 200 && nonGate.json.ok && barTillRow && barTillRow.terminal === 'La Una - Pool Bar',
    { nonGate, barTillRow });
}

console.log('Phase 2: pos_catalog_sync floorTables/qrToken & pos_floor_sync room reducer');
{
  const nowS = new Date().toISOString();
  d1.db.prepare(
    "INSERT OR REPLACE INTO industry_custom_rows (bucket, row_id, company, rev, voided, updated_at, payload_json) VALUES (?, ?, ?, 1, 0, ?, ?)"
  ).run('hsp_memberships', 'MEM-LU-VIP1', 'La Una', nowS, JSON.stringify({
    id: 'MEM-LU-VIP1', company: 'La Una', unit: 'VIP Cabana C-01', season: 'Summer 2026', status: 'Paid in Full',
    member: 'Private Member Name', notes: 'Private phone 03-000000',
  }));
  d1.db.prepare(
    "INSERT OR REPLACE INTO industry_custom_rows (bucket, row_id, company, rev, voided, updated_at, payload_json) VALUES (?, ?, ?, 1, 0, ?, ?)"
  ).run('hsp_floor', 'FLR-LAU-C01', 'La Una', nowS, JSON.stringify({
    id: 'FLR-LAU-C01', company: 'La Una', code: 'C-01', label: 'VIP Cabana 01', zone: 'Beach Cabanas',
    outlet: 'Beach Cabanas', unit_type: 'vip_cabana', capacity: 6, min_spend_usd: 300, preset: 'Weekday',
    x: 684, y: 154, w: 148, h: 86, membership_id: 'MEM-LU-VIP1', qr_token: 'qrt_lau_a1b2c3d4e5f6', active: true, status: 'Active', sort_order: 1,
  }));
  d1.db.prepare(
    "INSERT OR REPLACE INTO industry_custom_rows (bucket, row_id, company, rev, voided, updated_at, payload_json) VALUES (?, ?, ?, 1, 0, ?, ?)"
  ).run('hsp_floor', 'FLR-LAU-C02', 'La Una', nowS, JSON.stringify({
    id: 'FLR-LAU-C02', company: 'La Una', code: 'C-02', label: 'VIP Cabana 02', zone: 'Beach Cabanas',
    outlet: 'Beach Cabanas', unit_type: 'vip_cabana', capacity: 6, min_spend_usd: 300, preset: 'Weekday',
    x: 832, y: 154, w: 148, h: 86, status: 'Active', sort_order: 2,
  }));
  d1.db.prepare(
    "INSERT OR REPLACE INTO industry_custom_rows (bucket, row_id, company, rev, voided, updated_at, payload_json) VALUES (?, ?, ?, 1, 0, ?, ?)"
  ).run('hsp_floor', 'FLR-LAU-INACTIVE', 'La Una', nowS, JSON.stringify({
    id: 'FLR-LAU-INACTIVE', company: 'La Una', code: 'C-OFF', label: 'Closed Table', zone: 'Beach Cabanas',
    outlet: 'Beach Cabanas', unit_type: 'Cabana', capacity: 4, min_spend_usd: 0, x: 100, y: 200, active: false,
  }));
  d1.db.prepare(
    "INSERT OR REPLACE INTO industry_custom_rows (bucket, row_id, company, rev, voided, updated_at, payload_json) VALUES (?, ?, ?, 1, 0, ?, ?)"
  ).run('hsp_floor', 'FLR-BLA-C01', 'Blanca', nowS, JSON.stringify({
    id: 'FLR-BLA-C01', company: 'Blanca', code: 'C-01', label: 'Blanca Cabana 01', zone: 'Beach Cabanas',
    outlet: 'Beach Cabanas', unit_type: 'vip_cabana', capacity: 6, min_spend_usd: 250, x: 10, y: 10, status: 'Active',
  }));
  d1.db.prepare(
    "INSERT OR REPLACE INTO industry_custom_rows (bucket, row_id, company, rev, voided, updated_at, payload_json) VALUES (?, ?, ?, 1, 0, ?, ?)"
  ).run('hsp_floor_cfg', 'FLR-CFG-LAUNA', 'La Una', nowS, JSON.stringify({
    id: 'FLR-CFG-LAUNA', company: 'La Una', active_preset: 'Sunday Peak',
    zones: ['Beach Cabanas', 'Pool Deck'],
    landmarks: [{ id: 'lm-sea', zone: 'Beach Cabanas', kind: 'shoreline', label: 'Mediterranean Sea', x: 24, y: 12, w: 952, h: 38 }],
  }));

  const catFloor = await call({ op: 'pos_catalog_sync', site: 'LAUNA' }, { key: KEY_TILL_ONLY });
  const c01 = (catFloor.json.floorTables || []).find(t => t.id === 'FLR-LAU-C01');
  const c02 = (catFloor.json.floorTables || []).find(t => t.id === 'FLR-LAU-C02');
  const cInactive = (catFloor.json.floorTables || []).some(t => t.id === 'FLR-LAU-INACTIVE');
  const blLeakFloor = (catFloor.json.floorTables || []).some(t => t.id === 'FLR-BLA-C01');
  const memPiiLeak = JSON.stringify(catFloor.json).includes('Private Member Name') || JSON.stringify(catFloor.json).includes('03-000000');
  const lmSea = (catFloor.json.floorConfig && catFloor.json.floorConfig.landmarks || []).find(l => l.id === 'lm-sea');
  ok('pos_catalog_sync returns La Una 1000x520 floorTables, stable qrTokens, membershipId, active filter, floorConfig & zero cross-resort leak',
    catFloor.status === 200 && c01 && c01.qrToken === 'qrt_lau_a1b2c3d4e5f6'
    && c01.x === 684 && c01.w === 148 && c01.membershipId === 'MEM-LU-VIP1'
    && c01.minSpendUsd === 300 && c01.memberLockLabel === 'VIP Cabana C-01'
    && c02 && /^qrt_lau_[a-f0-9]{12}$/.test(c02.qrToken)
    && !cInactive
    && lmSea && lmSea.w === 952
    && catFloor.json.floorConfig && catFloor.json.floorConfig.activePreset === 'Sunday Peak'
    && !blLeakFloor && !memPiiLeak,
    { c01, c02, lmSea, cInactive, cfg: catFloor.json.floorConfig, blLeakFloor, memPiiLeak });

  // Update C-01 coordinates and ensure rev invalidates while qrToken stays intact
  d1.db.prepare(
    "UPDATE industry_custom_rows SET payload_json = ?, rev = 2 WHERE bucket = 'hsp_floor' AND row_id = 'FLR-LAU-C01'"
  ).run(JSON.stringify({
    id: 'FLR-LAU-C01', company: 'La Una', code: 'C-01', label: 'VIP Cabana 01', zone: 'Beach Cabanas',
    outlet: 'Beach Cabanas', unit_type: 'vip_cabana', capacity: 6, min_spend_usd: 350, preset: 'Weekday',
    x: 240, y: 180, w: 148, h: 86, membership_id: 'MEM-LU-VIP1', qr_token: 'qrt_lau_a1b2c3d4e5f6', active: true, status: 'Active', sort_order: 1,
  }));
  const catMoved = await call({ op: 'pos_catalog_sync', site: 'LAUNA', rev: catFloor.json.rev }, { key: KEY_TILL_ONLY });
  const c01Moved = (catMoved.json.floorTables || []).find(t => t.id === 'FLR-LAU-C01');
  ok('floor layout drag / minSpend update busts pos_catalog_sync rev and preserves 1000x520 coords + qrToken',
    catMoved.status === 200 && catMoved.json.unchanged === false && catMoved.json.rev !== catFloor.json.rev
    && c01Moved && c01Moved.x === 240 && c01Moved.minSpendUsd === 350 && c01Moved.qrToken === 'qrt_lau_a1b2c3d4e5f6',
    { rev1: catFloor.json.rev, rev2: catMoved.json.rev, c01Moved });

  // Auth guards on pos_floor_sync
  const floorAttBlk = await call({ op: 'pos_floor_sync', site: 'LAUNA', ops: [] }, { key: KEY_ATT_ONLY });
  const floorWrongSite = await call({ op: 'pos_floor_sync', site: 'BLANCA', ops: [] }, { key: KEY_LAUNA });
  const floorViewerBlk = await call({ op: 'pos_floor_sync', site: 'LAUNA', ops: [] }, { session: { sub: 'u9', role: 'Viewer', companies: ['La Una'] } });
  ok('NEGATIVE: pos_floor_sync blocks attendance key (403), wrong-resort key (403), and Viewer session (401)',
    floorAttBlk.status === 403 && floorWrongSite.status === 403 && floorViewerBlk.status === 401,
    { floorAttBlk, floorWrongSite, floorViewerBlk });

  // Offline concurrent merge across both upsert_lines and POS upsert_line/void_line/set_status/merge_table + state wrapper
  const s1 = await call({
    op: 'pos_floor_sync',
    site: 'LAUNA',
    ops: [
      { opId: 'op-open-c01', type: 'open_table', tableId: 'FLR-LAU-C01', covers: 4, waiterId: 'u1', waiterName: 'Nabil', minSpendUsd: 350, vip: true },
      { opId: 'op-ln-a', type: 'upsert_line', tableId: 'FLR-LAU-C01', line: { lineId: 'ln-a', sku: 'BAR-MOJITO', name: 'Virgin Mojito', qty: 2, price: 12, rev: 1 } },
    ],
  }, { key: KEY_TILL_ONLY });
  const sDup = await call({
    op: 'pos_floor_sync',
    site: 'LAUNA',
    ops: [
      { opId: 'op-ln-a', type: 'upsert_line', tableId: 'FLR-LAU-C01', line: { lineId: 'ln-a', sku: 'BAR-MOJITO', name: 'Virgin Mojito', qty: 2, price: 12, rev: 1 } },
      { opId: 'op-ln-b', type: 'upsert_lines', tableId: 'FLR-LAU-C01', lines: [{ lineId: 'ln-b', sku: 'FOOD-SALAD', name: 'Crab Salad', qty: 1, price: 24, rev: 1 }] },
      { opId: 'op-ln-v', type: 'upsert_line', tableId: 'FLR-LAU-C01', line: { lineId: 'ln-v', sku: 'BAR-WATER', name: 'Sparkling Water', qty: 1, price: 5, rev: 1 } },
      { opId: 'op-void-v', type: 'void_line', tableId: 'FLR-LAU-C01', lineId: 'ln-v', actorName: 'Nabil' },
      { opId: 'op-bill-c01', type: 'set_status', tableId: 'FLR-LAU-C01', status: 'bill_printed', actorName: 'Nabil' },
    ],
  }, { key: KEY_TILL_ONLY });
  const tblC01AfterMerge = sDup.json.state && sDup.json.state.tables['FLR-LAU-C01'];
  ok('pos_floor_sync merges concurrent POS upsert_line/void_line/set_status idempotently ($48.00) with .state wrapper',
    s1.status === 200 && sDup.status === 200
    && tblC01AfterMerge && tblC01AfterMerge.total === 48 && tblC01AfterMerge.status === 'bill_printed'
    && tblC01AfterMerge.lines.filter(l => !l.voided).length === 2,
    { s1: s1.json, tblC01AfterMerge });

  // Transfer FLR-LAU-C01 -> FLR-LAU-C02, then partial close keeping ln-b, then full close
  const sXfer = await call({
    op: 'pos_floor_sync',
    site: 'LAUNA',
    ops: [{ opId: 'op-xfer-1', type: 'transfer_table', fromTableId: 'FLR-LAU-C01', toTableId: 'FLR-LAU-C02', actorName: 'Captain' }],
  }, { key: KEY_TILL_ONLY });
  const sPartClose = await call({
    op: 'pos_floor_sync',
    site: 'LAUNA',
    ops: [{ opId: 'op-close-part', type: 'close_table', tableId: 'FLR-LAU-C02', closedLineIds: ['ln-a'], actorName: 'Nabil' }],
  }, { key: KEY_TILL_ONLY });
  const sFullClose = await call({
    op: 'pos_floor_sync',
    site: 'LAUNA',
    ops: [{ opId: 'op-close-full', type: 'close_table', tableId: 'FLR-LAU-C02', closedLineIds: ['ln-b'], actorName: 'Nabil' }],
  }, { key: KEY_TILL_ONLY });
  ok('pos_floor_sync executes transfer_table, preserves unbilled late lineIds on partial close, and resets on full close',
    sXfer.json.tables['FLR-LAU-C01'].status === 'available'
    && sXfer.json.tables['FLR-LAU-C02'].subtotalUsd === 48
    && sPartClose.json.tables['FLR-LAU-C02'].status === 'occupied'
    && sPartClose.json.tables['FLR-LAU-C02'].subtotalUsd === 24
    && sFullClose.json.tables['FLR-LAU-C02'].status === 'available'
    && sFullClose.json.tables['FLR-LAU-C02'].subtotalUsd === 0,
    { xfer: sXfer.json.tables, part: sPartClose.json.tables['FLR-LAU-C02'], full: sFullClose.json.tables['FLR-LAU-C02'] });
}

console.log('Phase 3: course firing, KDS bump, set_86 & UTF-8 KDS catalog labels');
{
  const nowP3 = new Date().toISOString();
  d1.db.prepare(
    "INSERT OR REPLACE INTO industry_custom_rows (bucket, row_id, company, rev, voided, updated_at, payload_json) VALUES (?, ?, ?, 1, 0, ?, ?)"
  ).run('hsp_menu', 'MNU-LAU-BASS', 'La Una', nowP3, JSON.stringify({
    id: 'MNU-LAU-BASS', sku: 'LAU-SEABASS', company: 'La Una', item: 'Grilled Sea Bass',
    item_ar: 'قاروص مشوي', item_fr: 'Bar grille', ticket: 'Grilled Sea Bass',
    category: 'Mains & Grill', outlet: 'Main Dining', price_ttc: 34, vat_rate: 0.11,
    stock_mode: 'recipe_bom', recipe_cost: 9.5, prep_station: 'Kitchen',
    station_output: 'both', default_course: 'Course 2', sla_min: 18,
  }));
  const catP3 = await call({ op: 'pos_catalog_sync', site: 'LAUNA' }, { key: KEY_TILL_ONLY });
  const bassItem = (catP3.json.items || []).find(i => i.sku === 'LAU-SEABASS');
  d1.db.prepare(
    "UPDATE industry_custom_rows SET payload_json = ?, rev = 2 WHERE bucket = 'hsp_menu' AND row_id = 'MNU-LAU-BASS'"
  ).run(JSON.stringify({
    id: 'MNU-LAU-BASS', sku: 'LAU-SEABASS', company: 'La Una', item: 'Grilled Sea Bass',
    item_ar: 'سمك قاروص', item_fr: 'Bar grille', ticket: 'Grilled Sea Bass',
    category: 'Mains & Grill', outlet: 'Main Dining', price_ttc: 34, vat_rate: 0.11,
    stock_mode: 'recipe_bom', recipe_cost: 9.5, prep_station: 'Kitchen',
    station_output: 'both', default_course: 'Course 2', sla_min: 18,
  }));
  const catP3Updated = await call({ op: 'pos_catalog_sync', site: 'LAUNA', rev: catP3.json.rev }, { key: KEY_TILL_ONLY });
  const bassUpdated = (catP3Updated.json.items || []).find(i => i.sku === 'LAU-SEABASS');
  ok('pos_catalog_sync preserves UTF-8 KDS nameAr/nameFr, defaultCourse/slaMin, ASCII ticket, and rev-busts on KDS label edits',
    catP3.status === 200 && bassItem && bassItem.nameAr === 'قاروص مشوي' && bassItem.nameFr === 'Bar grille'
    && bassItem.defaultCourse === 'Course 2' && bassItem.slaMin === 18
    && /^[\x20-\x7E]+$/.test(bassItem.ticket || '') && /^[\x20-\x7E]+$/.test(bassItem.name || '')
    && catP3Updated.status === 200 && catP3Updated.json.unchanged === false && bassUpdated && bassUpdated.nameAr === 'سمك قاروص',
    { bassItem, rev1: catP3.json.rev, rev2: catP3Updated.json.rev, bassUpdated });

  const sP3Hold = await call({
    op: 'pos_floor_sync',
    site: 'LAUNA',
    ops: [
      { opId: 'p3-open-1', type: 'open_table', tableId: 'FLR-LAU-C01', covers: 4, waiterName: 'Captain P3' },
      {
        opId: 'p3-line-1', type: 'upsert_line', tableId: 'FLR-LAU-C01',
        line: {
          lineId: 'ln-p3-1', sku: 'LAU-SEABASS', name: 'Grilled Sea Bass',
          basePrice: 34, mods: [{ name: 'Medium Rare', price: 0 }, { name: 'Truffle Fries', price: 4 }],
          modsIncluded: true, price: 38, qty: 2, prepStation: 'Hot Kitchen', stationOutput: 'both',
          course: 'Course 2', prepState: 'held', hold: true, seat: 1, note: 'NO NUTS', rev: 1,
        },
      },
      { opId: 'p3-86-on', type: 'set_86', sku: 'LAU-BURRATA', soldOut: true, actorName: 'Chef' },
    ],
  }, { key: KEY_TILL_ONLY });
  const sP3FireBump = await call({
    op: 'pos_floor_sync',
    site: 'LAUNA',
    ops: [
      { opId: 'p3-fire-1', type: 'fire_course', tableId: 'FLR-LAU-C01', course: 'Course 2', actorName: 'Captain P3' },
      { opId: 'p3-bump-1', type: 'kds_bump', tableId: 'FLR-LAU-C01', station: 'Kitchen', targetState: 'ready', actorName: 'Chef' },
    ],
  }, { key: KEY_TILL_ONLY });
  const sP3ServeGuard = await call({
    op: 'pos_floor_sync',
    site: 'LAUNA',
    ops: [
      { opId: 'p3-mix-bar', type: 'upsert_line', tableId: 'FLR-LAU-C01', line: { lineId: 'ln-p3-bar-1', sku: 'BAR-ESPRESSO', name: 'Espresso', price: 6, qty: 1, prepStation: 'Bar', stationOutput: 'both', course: 'Drinks', prepState: 'ready', rev: 1 } },
      { opId: 'p3-mix-kit', type: 'upsert_line', tableId: 'FLR-LAU-C01', line: { lineId: 'ln-p3-kit-1', sku: 'LAU-KNEFEH', name: 'Warm Knefeh', price: 14, qty: 1, prepStation: 'Kitchen', stationOutput: 'both', course: 'Dessert', prepState: 'fired', rev: 1 } },
      { opId: 'p3-serve-all', type: 'kds_bump', tableId: 'FLR-LAU-C01', station: 'ALL', targetState: 'served', actorName: 'Waiter' },
    ],
  }, { key: KEY_TILL_ONLY });
  const barServedLn = (sP3ServeGuard.json?.state?.tables?.['FLR-LAU-C01']?.lines || []).find(l => l.lineId === 'ln-p3-bar-1');
  const kitStillFiredLn = (sP3ServeGuard.json?.state?.tables?.['FLR-LAU-C01']?.lines || []).find(l => l.lineId === 'ln-p3-kit-1');
  const sP3RecallVoid = await call({
    op: 'pos_floor_sync',
    site: 'LAUNA',
    ops: [
      { opId: 'p3-recall-1', type: 'kds_bump', tableId: 'FLR-LAU-C01', station: 'Kitchen', targetState: 'fired', actorName: 'Chef' },
      { opId: 'p3-void-1', type: 'void_line', tableId: 'FLR-LAU-C01', lineId: 'ln-p3-1', voidReason: 'wasted', actorName: 'Supervisor' },
      { opId: 'p3-void-2', type: 'void_line', tableId: 'FLR-LAU-C01', lineId: 'ln-p3-kit-1', voidReason: 'unmade', actorName: 'Supervisor' },
    ],
  }, { key: KEY_TILL_ONLY });
  const heldLn = sP3Hold.json?.state?.tables?.['FLR-LAU-C01']?.lines?.[0];
  const firedReadyLn = sP3FireBump.json?.state?.tables?.['FLR-LAU-C01']?.lines?.[0];
  const voidedLn = (sP3RecallVoid.json?.state?.tables?.['FLR-LAU-C01']?.lines || []).find(l => l.lineId === 'ln-p3-1');
  const sP3Close = await call({
    op: 'pos_floor_sync',
    site: 'LAUNA',
    ops: [
      { opId: 'p3-close-c01', type: 'close_table', tableId: 'FLR-LAU-C01', closedLineIds: ['ln-p3-bar-1'], actorName: 'Supervisor' },
    ],
  }, { key: KEY_TILL_ONLY });
  ok('pos_floor_sync executes modsIncluded without double counting ($76), fire_course, kds_bump (ready+recall+served-only guard), voidReason & set_86',
    sP3Hold.status === 200 && sP3Hold.json.state.tables['FLR-LAU-C01'].subtotalUsd === 76
    && heldLn && heldLn.prepState === 'held' && heldLn.prepStation === 'Kitchen'
    && sP3Hold.json.state.soldOutSkus['LAU-BURRATA']?.soldOut === true
    && firedReadyLn && firedReadyLn.prepState === 'ready' && Boolean(firedReadyLn.firedAt) && Boolean(firedReadyLn.readyAt)
    && barServedLn && barServedLn.prepState === 'served'
    && kitStillFiredLn && kitStillFiredLn.prepState === 'fired'
    && voidedLn && voidedLn.voided === true && voidedLn.voidReason === 'wasted' && voidedLn.wasFired === true
    && sP3Close.json.state.tables['FLR-LAU-C01'].status === 'available'
    && sP3Close.json.state.tables['FLR-LAU-C01'].subtotalUsd === 0,
    { heldLn, firedReadyLn, barServedLn, kitStillFiredLn, voidedLn, closed: sP3Close.json?.state?.tables?.['FLR-LAU-C01'], soldOut: sP3Hold.json?.state?.soldOutSkus });
}

console.log('Phase 4: split-check partial close, multi-rail mirror, non-PII folios, 0% VAT tips & server-owned guards');
{
  const nowP4 = new Date().toISOString();
  const p4Day = '2026-12-08';
  // Ensure revenue posting date for LAUNA includes p4Day
  d1.db.prepare(
    "INSERT OR REPLACE INTO edge_kv_store (doc_key, updated_at, payload_json) VALUES ('pos_revenue_posting', ?, ?)"
  ).run(nowP4, JSON.stringify({ sites: { launa: { from: '2026-12-01', set_at: nowP4, set_by: 'Owner' } } }));

  // Seed seasonal membership with private PII fields (`member`, `notes`) + assert pos_catalog_sync strips them
  d1.db.prepare(
    "INSERT OR REPLACE INTO industry_custom_rows (bucket, row_id, company, rev, voided, updated_at, payload_json) VALUES (?, ?, ?, 1, 0, ?, ?)"
  ).run('hsp_memberships', 'MEM-LAU-P4-01', 'La Una', nowP4, JSON.stringify({
    id: 'MEM-LAU-P4-01', company: 'La Una', member: 'Private VIP Holder PII', unit: 'Royal Cabana #C-99',
    season: 'Annual 2026', start_date: '2026-01-01', end_date: '2026-12-31',
    contract_usd: 18000, paid_usd: 10000, balance_usd: 8000, due_date: '2026-09-01',
    status: 'Overdue Arrears', notes: 'Secret PII installment note'
  }));

  // 1) Multi-rail sale + Comp + 0% VAT tip -> mirrorPosTillClose (variance 0), mirrorPosFolioCharges, and 0% VAT tip in hsp_revenue & hsp_vat
  const p4Sale = {
    id: 'sale-p4-multirail-1',
    num: 'LAUNA-20261208-001',
    resort: 'LAUNA',
    outlet: 'Pool Bar',
    day: p4Day,
    userId: 'u-cash-p4',
    userName: 'Nabil P4',
    totalUSD: 100,
    totalLBP: 9000000,
    compUSD: 10,
    compReason: 'VIP Drink',
    tipUSD: 8,
    tipVatRate: 0,
    netUSD: 40,
    netLBP: 900000, // $10 equiv @ 90,000 -> total cash $50 + Card $20 + Whish $10 + Folio $18 + Comp $10 = $108 = $100 billed + $8 tip
    rate: 90000,
    voided: false,
    rev: 1,
    lines: [
      { sku: 'LAU-SEABASS', name: 'Sea Bass', category: 'Main · Kitchen', qty: 1, price: 100, cur: 'USD', vatRate: 11 }
    ],
    tender: { usd: 40, lbp: 900000, changeUSD: 0, changeLBP: 0, cardUSD: 20, whishUSD: 10, folioUSD: 18, folioId: 'MEM-LAU-P4-01', folioUnit: 'Royal Cabana #C-99' },
  };
  const s4Res = await call({ op: 'pos_sales', site: 'LAUNA', sales: [p4Sale] }, { key: KEY_TILL_ONLY });
  const catP4 = await call({ op: 'pos_catalog_sync', site: 'LAUNA' }, { key: KEY_TILL_ONLY });
  const memOut = (catP4.json?.memberships || []).find(m => m.id === 'MEM-LAU-P4-01');
  const memPiiLeak = !memOut || Object.prototype.hasOwnProperty.call(memOut, 'member') || Object.prototype.hasOwnProperty.call(memOut, 'notes')
    || JSON.stringify(catP4.json?.memberships || []).includes('Private VIP Holder PII')
    || JSON.stringify(catP4.json?.memberships || []).includes('Secret PII');

  const hspPosP4 = d1.rows("SELECT row_id, payload_json FROM industry_custom_rows WHERE bucket = 'hsp_pos' AND row_id LIKE 'POS-LAUNA-20261208-%'")
    .map(r => JSON.parse(r.payload_json))
    .find(o => o.cashier === 'Nabil P4');
  const folioChargeRow = d1.rows("SELECT row_id, payload_json FROM industry_custom_rows WHERE bucket = 'hsp_folio_charges' AND row_id = 'HSP-FOLIO-POS-LAUNA-MEM-LAU-P4-01'")[0];
  const folioChargeObj = folioChargeRow ? JSON.parse(folioChargeRow.payload_json) : null;
  const revTipsRow = d1.rows("SELECT row_id, payload_json FROM industry_custom_rows WHERE bucket = 'hsp_revenue' AND row_id LIKE 'HSP-REV-POS-LAUNA-20261208-%'")
    .map(r => JSON.parse(r.payload_json))
    .find(o => o.category === 'Staff Gratuities & Tips');
  const vatTipsRow = d1.rows("SELECT row_id, payload_json FROM industry_custom_rows WHERE bucket = 'hsp_vat' AND row_id LIKE 'HSP-VAT-POS-LAUNA-20261208-%'")
    .map(r => JSON.parse(r.payload_json))[0];

  ok('Phase 4 pos_sales mirrors multi-rail + folio + comp + 0% VAT tips cleanly and strips membership PII',
    s4Res.status === 200 && (s4Res.json?.sales || []).includes('sale-p4-multirail-1')
    && !memPiiLeak && memOut && memOut.folioChargedUsd === 18 && memOut.balanceUsd === 8000 && memOut.status === 'Overdue Arrears'
    && hspPosP4 && hspPosP4.pos_billed_ttc === 100 && hspPosP4.cash_usd === 50 && hspPosP4.card_whish_usd === 30
    && hspPosP4.folio_usd === 18 && hspPosP4.comp_usd === 10 && hspPosP4.tips_usd === 8 && hspPosP4.variance_usd === 0 && hspPosP4.status === 'Balanced'
    && folioChargeObj && folioChargeObj.folio_charged_usd === 18 && folioChargeObj.membership_id === 'MEM-LAU-P4-01'
    && revTipsRow && revTipsRow.ttc_usd === 8 && revTipsRow.vat_usd === 0 && revTipsRow.ht_usd === 8
    && vatTipsRow && vatTipsRow.ttc_usd === 8 && vatTipsRow.vat_usd === 0 && vatTipsRow.tax_rule === 'Zero-VAT Exempt',
    { memOut, memPiiLeak, hspPosP4, folioChargeObj, revTipsRow, vatTipsRow });

  // 2) Floor split-check partial close (reducedLines + paidAmountUsd) + transfer_table carrying paidUsd
  const flrSplit1 = await call({
    op: 'pos_floor_sync',
    site: 'LAUNA',
    ops: [
      { opId: 'p4-open-1', type: 'open_table', tableId: 'FLR-LAU-P4-A', covers: 2, actorName: 'Waiter' },
      { opId: 'p4-ln-1', type: 'upsert_line', tableId: 'FLR-LAU-P4-A', line: { lineId: 'ln-p4-s1', sku: 'LAU-SPRITZ', name: 'Spritz', price: 12, qty: 2, rev: 1 } },
      { opId: 'p4-ln-2', type: 'upsert_line', tableId: 'FLR-LAU-P4-A', line: { lineId: 'ln-p4-s2', sku: 'LAU-CENT', name: 'Platter', price: 76, qty: 1, rev: 1 } },
      { opId: 'p4-part-item', type: 'close_table', tableId: 'FLR-LAU-P4-A', reducedLines: [{ lineId: 'ln-p4-s1', remainingQty: 1 }], actorName: 'Cashier' },
      { opId: 'p4-part-amt', type: 'close_table', tableId: 'FLR-LAU-P4-A', paidAmountUsd: 25, splitWayCount: 4, splitsCount: 1, splitLabel: '1/4', actorName: 'Cashier' },
      { opId: 'p4-xfer', type: 'transfer_table', fromTableId: 'FLR-LAU-P4-A', toTableId: 'FLR-LAU-P4-B', actorName: 'Captain' },
    ],
  }, { key: KEY_TILL_ONLY });
  const tblB = flrSplit1.json?.state?.tables?.['FLR-LAU-P4-B'];
  ok('Phase 4 pos_floor_sync handles partial qty split + dollar partial close ($25) + transfer_table preserving paidUsd',
    flrSplit1.status === 200 && tblB && tblB.status === 'occupied' && tblB.paidUsd === 25 && tblB.subtotalUsd === 88 && tblB.remainingUsd === 63,
    { tblB });

  // 3) NEGATIVE: Server-owned protection prevents client domain-store overwrite or purge of HSP-VAT-POS-* & HSP-FOLIO-POS-*
  const OWNER_P4 = { id: 'u1', email: 'owner@example.test', full_name: 'Group Owner', role: 'Owner', companies: 'ALL' };
  const vatId = vatTipsRow.id;
  const domSpoofReq = new Request('https://example.test/app/api/industry_domain_store', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-ISABI-Shell': DEPLOYED_SHELL_VER },
    body: JSON.stringify({
      industryCustomRows: {
        hsp_folio_charges: [{ id: 'HSP-FOLIO-POS-LAUNA-MEM-LAU-P4-01', company: 'La Una', membership_id: 'MEM-LAU-P4-01', folio_charged_usd: 99999, rev: 99 }]
      },
      purgedRows: [
        { bucket: 'hsp_vat', id: vatId },
        { bucket: 'hsp_folio_charges', id: 'HSP-FOLIO-POS-LAUNA-MEM-LAU-P4-01' }
      ]
    })
  });
  await handleIndustryDomainStore(domSpoofReq, env, OWNER_P4, await domSpoofReq.clone().json());
  const afterSpoofFolio = JSON.parse(d1.rows("SELECT payload_json FROM industry_custom_rows WHERE bucket = 'hsp_folio_charges' AND row_id = 'HSP-FOLIO-POS-LAUNA-MEM-LAU-P4-01'")[0].payload_json);
  const afterSpoofVat = d1.rows("SELECT row_id FROM industry_custom_rows WHERE bucket = 'hsp_vat' AND row_id = ?", vatId);
  ok('NEGATIVE: Owner domain store cannot overwrite or purge server-owned HSP-FOLIO-POS-* or HSP-VAT-POS-* rows',
    afterSpoofFolio.folio_charged_usd === 18 && afterSpoofVat.length === 1,
    { afterSpoofFolio, afterSpoofVat });

  // 4) VOID REVERSAL: Voiding the multi-rail + folio + 0% VAT tip sale reverses folio charges, VAT tips, and hsp_pos aggregates
  const voidRes = await call({
    op: 'pos_sales',
    site: 'LAUNA',
    sales: [Object.assign({}, p4Sale, { voided: true, rev: 2, voidReason: 'Customer void test' })],
  }, { key: KEY_TILL_ONLY });
  const afterVoidFolio = JSON.parse(d1.rows("SELECT payload_json FROM industry_custom_rows WHERE bucket = 'hsp_folio_charges' AND row_id = 'HSP-FOLIO-POS-LAUNA-MEM-LAU-P4-01'")[0].payload_json);
  const afterVoidVatRow = d1.rows("SELECT voided, payload_json FROM industry_custom_rows WHERE bucket = 'hsp_vat' AND row_id = ?", vatId)[0];
  const afterVoidVat = afterVoidVatRow ? JSON.parse(afterVoidVatRow.payload_json) : null;
  const afterVoidPos = d1.rows("SELECT payload_json FROM industry_custom_rows WHERE bucket = 'hsp_pos' AND row_id LIKE 'POS-LAUNA-20261208-%'")
    .map(r => JSON.parse(r.payload_json))
    .find(o => o.cashier === 'Nabil P4');
  ok('Phase 4 voiding multi-rail folio+tip sale resets hsp_folio_charges, voids hsp_vat tip row, and zeroes hsp_pos totals',
    voidRes.status === 200 && (voidRes.json?.sales || []).includes('sale-p4-multirail-1')
    && afterVoidFolio.folio_charged_usd === 0 && afterVoidFolio.charges_count === 0
    && afterVoidVatRow && Number(afterVoidVatRow.voided) === 1 && afterVoidVat && afterVoidVat.voided === true
    && afterVoidPos && afterVoidPos.bills_count === 0 && afterVoidPos.folio_usd === 0 && afterVoidPos.tips_usd === 0 && afterVoidPos.comp_usd === 0,
    { voidRes: voidRes.json, afterVoidFolio, afterVoidVatRow, afterVoidPos });
}

console.log('Phase 5: outlet stock depletion, 2-tap waste / staff meals, blind till counts, folio settlements & server-owned guards');
{
  const nowP5 = new Date().toISOString();
  const p5Day = DAY;
  const p5Tag = DAY_TAG;
  const putRow = (bucket, id, obj) => d1.db.prepare(
    "INSERT OR REPLACE INTO industry_custom_rows (bucket, row_id, company, rev, voided, updated_at, payload_json) VALUES (?, ?, ?, 1, 0, ?, ?)"
  ).run(bucket, id, obj.company || 'La Una', nowP5, JSON.stringify(Object.assign({ id }, obj)));
  // Stock items (names, units, cost and par: the till must only ever see the names and units).
  putRow('hsp_inv_items', 'INV-LAU-GIN-700', { company: 'La Una', sku: 'GIN-700', name: 'London Dry Gin 70cl', kind: 'raw', category: 'Spirits', stock_uom: 'Bottle', recipe_uom: 'ml', recipe_per_stock: 700, partial_count: true, par_level: 6, last_cost_usd: 21.5 });
  putRow('hsp_inv_items', 'INV-LAU-LIME', { company: 'La Una', sku: 'LIME', name: 'Fresh Lime', kind: 'raw', category: 'Produce', stock_uom: 'Kg', recipe_uom: 'g', recipe_per_stock: 1000, partial_count: false, last_cost_usd: 3.2 });
  putRow('hsp_inv_items', 'INV-BLA-RUM-700', { company: 'Blanca', sku: 'RUM-700', name: 'White Rum 70cl', kind: 'raw', category: 'Spirits', stock_uom: 'Bottle', recipe_uom: 'ml', recipe_per_stock: 700, partial_count: true, last_cost_usd: 18 });
  putRow('hsp_modifiers', 'MOD-LAU-SHOT', { company: 'La Una', name: 'Extra Shot', options: [{ name: 'Double Gin', price_usd: 4, stock_sku: 'GIN-700', stock_qty: 30 }, { name: 'Lime Wedge', price_usd: 0, stock_sku: 'LIME', stock_qty: 15 }] });
  // A sale on the member folio, then a Collect Folio settlement keyed in the Command Center.
  const folioSale = Object.assign(sale('sale-p5-folio-1'), {
    outlet: 'Sunset Deck', day: p5Day, userId: 'u-cash-p5', userName: 'Rana P5', totalUSD: 30, totalLBP: 2700000, netUSD: 0, netLBP: 0, rev: 1,
    lines: [{ sku: 'LAU-NEGRONI', name: 'Negroni', category: 'Cocktails', qty: 2, price: 15, cur: 'USD', mods: [{ name: 'Double Gin', price: 0, stockSku: 'GIN-700', stockQty: 30 }, { name: 'Lime Wedge', price: 0, stockSku: 'LIME', stockQty: 15 }] }],
    tender: { usd: 0, lbp: 0, changeUSD: 0, changeLBP: 0, folioUSD: 30, folioId: 'MEM-LAU-P4-01', folioUnit: 'Royal Cabana #C-99' }
  });
  const s5 = await call({ op: 'pos_sales', site: 'LAUNA', sales: [folioSale] }, { key: KEY_TILL_ONLY });
  putRow('hsp_folio_settlements', 'FSET-LAU-P5-01', { company: 'La Una', membership_id: 'MEM-LAU-P4-01', amount_usd: 12, method: 'Card', date: p5Day });
  const cat5 = await call({ op: 'pos_catalog_sync', site: 'LAUNA' }, { key: KEY_TILL_ONLY });
  const mem5 = (cat5.json?.memberships || []).find(m => m.id === 'MEM-LAU-P4-01');
  const gin5 = (cat5.json?.stockItems || []).find(x => x.sku === 'GIN-700');
  const shotGrp = (cat5.json?.modifiers || []).find(g => g.id === 'MOD-LAU-SHOT');
  const leaksCost = JSON.stringify(cat5.json?.stockItems || []).match(/last_cost|cost|par_level|21\.5/i);
  ok('Phase 5 pos_catalog_sync sends stock items blind (names + units only), modifier stockQty, stores and the folio open balance',
    s5.status === 200 && cat5.status === 200
    && gin5 && gin5.partial === true && gin5.stockUom === 'Bottle' && !leaksCost
    && !(cat5.json?.stockItems || []).some(x => x.sku === 'RUM-700')
    && shotGrp && shotGrp.options.find(o => o.name === 'Double Gin')?.stockQty === 30
    && Array.isArray(cat5.json?.stores) && cat5.json.stores[0] === 'Main Store' && cat5.json.stores.includes('Pool Bar')
    && mem5 && mem5.folioChargedUsd === 30 && mem5.folioSettledUsd === 12 && mem5.folioOpenUsd === 18,
    { gin5, shotGrp, stores: cat5.json?.stores, mem5, leaksCost });

  const deplRows = () => d1.rows("SELECT row_id, voided, payload_json FROM industry_custom_rows WHERE bucket = 'hsp_inv_depletion' AND row_id LIKE ?", `HSP-DEPL-POS-LAUNA-${p5Tag}-%`)
    .map(r => Object.assign({ rowVoided: r.voided }, JSON.parse(r.payload_json)));
  const poolRow = () => deplRows().find(o => o.outlet === 'Sunset Deck');
  const dinRow = () => deplRows().find(o => o.outlet === 'Main Dining');
  const pool1 = poolRow();
  ok('Phase 5 a till sale re-totals one server-owned depletion row per resort, day and outlet with modifier stock lines',
    pool1 && /^HSP-DEPL-POS-LAUNA-\d{8}-[0-9A-F]{6}$/.test(pool1.id) && pool1.source === 'pos_till'
    && pool1.lines.some(l => l.kind === 'sale' && l.sku === 'LAU-NEGRONI' && l.qty === 2)
    && pool1.mod_lines.some(m => m.kind === 'sale' && m.stock_sku === 'GIN-700' && m.qty === 60)
    && pool1.mod_lines.some(m => m.kind === 'sale' && m.stock_sku === 'LIME' && m.qty === 30)
    && s5.json?.depletionRows >= 1,
    { pool1, s5: s5.json });

  // 2-tap waste, staff meal and a wasted void, plus bad events refused one by one.
  const ev = (id, over) => Object.assign({ id, day: p5Day, resort: 'LAUNA', outlet: 'Sunset Deck', kind: 'waste', sku: 'LAU-NEGRONI', name: 'Negroni', qty: 1, userId: 'u-cash-p5', userName: 'Rana P5', rev: 1 }, over);
  const e5 = await call({ op: 'pos_stock_events', site: 'LAUNA', events: [
    ev('evt-p5-waste-1', { reason: 'Dropped glass', mods: [{ stockSku: 'GIN-700', stockQty: 30 }] }),
    ev('evt-p5-meal-1', { kind: 'staff_meal', outlet: 'Main Dining', sku: 'LAU-BURGER', name: 'Staff Burger', qty: 2 }),
    ev('evt-p5-void-1', { kind: 'void_wasted', outlet: 'Main Dining', sku: 'LAU-SEABASS', name: 'Sea Bass', qty: 1, approvedBy: 'Supervisor' }),
    ev('evt-p5-bad-kind', { kind: 'theft' }),
    ev('evt-p5-bad-qty', { qty: 0 }),
    ev('evt-p5-bad-site', { resort: 'BLANCA' })
  ] }, { key: KEY_TILL_ONLY });
  const pool2 = poolRow();
  const din2 = dinRow();
  ok('Phase 5 pos_stock_events stores waste, staff meals and wasted voids per outlet and refuses bad events one by one',
    e5.status === 200 && (e5.json?.events || []).length === 3
    && (e5.json?.rejected || []).map(r => r.reason).sort().join(',') === 'bad-kind,bad-qty,other-site'
    && pool2 && pool2.lines.some(l => l.kind === 'waste' && l.sku === 'LAU-NEGRONI' && l.qty === 1)
    && pool2.mod_lines.some(m => m.kind === 'waste' && m.stock_sku === 'GIN-700' && m.qty === 30)
    && pool2.events_count === 1 && pool2.sales_count === 1
    && din2 && din2.lines.some(l => l.kind === 'staff_meal' && l.sku === 'LAU-BURGER' && l.qty === 2)
    && din2.lines.some(l => l.kind === 'void_wasted' && l.sku === 'LAU-SEABASS' && l.qty === 1),
    { e5: e5.json, pool2, din2 });

  // Replay is a no-op; a till void of the waste entry takes it back out; an older replay cannot undo the void.
  const before = JSON.stringify(poolRow().lines);
  const e5r = await call({ op: 'pos_stock_events', site: 'LAUNA', events: [ev('evt-p5-waste-1', { reason: 'Dropped glass', mods: [{ stockSku: 'GIN-700', stockQty: 30 }] })] }, { key: KEY_TILL_ONLY });
  const sameAfterReplay = JSON.stringify(poolRow().lines) === before;
  await call({ op: 'pos_stock_events', site: 'LAUNA', events: [ev('evt-p5-waste-1', { voided: true, rev: 2, mods: [{ stockSku: 'GIN-700', stockQty: 30 }] })] }, { key: KEY_TILL_ONLY });
  await call({ op: 'pos_stock_events', site: 'LAUNA', events: [ev('evt-p5-waste-1', { voided: false, rev: 2 })] }, { key: KEY_TILL_ONLY });
  const pool3 = poolRow();
  ok('Phase 5 a replayed stock event changes nothing, a voided one leaves the depletion row and a replay cannot revive it',
    e5r.status === 200 && sameAfterReplay
    && pool3 && !pool3.lines.some(l => l.kind === 'waste') && !pool3.mod_lines.some(m => m.kind === 'waste') && pool3.events_count === 0,
    { pool3 });

  // Blind count from a till: whole units plus partial bottles in tenths; stored once; nothing expected comes back.
  const cnt = {
    id: 'cnt-p5-pool-bar-0001', day: p5Day, resort: 'LAUNA', store: 'Pool Bar', countedBy: 'Rana P5', ts: nowP5,
    lines: [{ sku: 'GIN-700', name: 'London Dry Gin 70cl', full: 2, partials: [0.3, 0.7] }, { sku: 'LIME', full: 1.5, partials: [] }]
  };
  const c5 = await call({ op: 'pos_stock_count', site: 'LAUNA', counts: [cnt, Object.assign({}, cnt, { id: 'cnt-p5-bad-partial', lines: [{ sku: 'GIN-700', full: 1, partials: [1.2] }] })] }, { key: KEY_TILL_ONLY });
  const cntRow = d1.rows("SELECT row_id, company, payload_json FROM industry_custom_rows WHERE bucket = 'hsp_inv_counts' AND row_id LIKE 'HSP-CNT-POS-LAUNA-%'")
    .map(r => Object.assign({ rowCompany: r.company }, JSON.parse(r.payload_json)))[0];
  const ginLine = cntRow && cntRow.lines.find(l => l.sku === 'GIN-700');
  const c5again = await call({ op: 'pos_stock_count', site: 'LAUNA', counts: [Object.assign({}, cnt, { lines: [{ sku: 'GIN-700', full: 99 }] })] }, { key: KEY_TILL_ONLY });
  const cntAfter = JSON.parse(d1.rows("SELECT payload_json FROM industry_custom_rows WHERE bucket = 'hsp_inv_counts' AND row_id = ?", cntRow ? cntRow.id : '')[0]?.payload_json || '{}');
  ok('Phase 5 pos_stock_count stores a blind till count once (2 + 0.3 + 0.7 = 3.0 bottles), refuses a 1.2 partial, and answers nothing expected',
    c5.status === 200 && (c5.json?.counts || []).includes('cnt-p5-pool-bar-0001')
    && (c5.json?.rejected || []).some(r => r.id === 'cnt-p5-bad-partial' && r.reason === 'bad-partials')
    && !/theoretical|expected|on_hand|onHand|variance/i.test(JSON.stringify(c5.json))
    && cntRow && /^HSP-CNT-POS-LAUNA-[A-Z0-9]{6,40}$/.test(cntRow.id) && cntRow.rowCompany === 'La Una' && cntRow.blind === true && cntRow.store === 'Pool Bar'
    && ginLine && ginLine.qty === 3 && ginLine.full === 2 && ginLine.partials.join(',') === '0.3,0.7'
    && c5again.status === 200 && cntAfter.lines.find(l => l.sku === 'GIN-700').qty === 3,
    { c5: c5.json, cntRow, c5again: c5again.json });

  // Keys and seats: an attendance key and a non-owner seat cannot post till stock.
  const attStock = await call({ op: 'pos_stock_events', site: 'LAUNA', events: [ev('evt-p5-att-1', {})] }, { key: KEY_ATT_ONLY });
  const supStock = await call({ op: 'pos_stock_count', site: 'LAUNA', counts: [cnt] }, { session: { role: 'Supervisor', email: 'sup@example.test', companies: 'La Una' } });
  ok('NEGATIVE: attendance key and a supervisor seat cannot post till stock events or counts',
    attStock.status === 403 && supStock.status === 403, { attStock, supStock });

  // Owner domain store can neither overwrite nor purge the server-owned depletion and count rows.
  const OWNER_P5 = { id: 'u1', email: 'owner@example.test', full_name: 'Group Owner', role: 'Owner', companies: 'ALL' };
  const poolId = poolRow().id;
  const spoof5 = new Request('https://example.test/app/api/industry_domain_store', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-ISABI-Shell': DEPLOYED_SHELL_VER },
    body: JSON.stringify({
      industryCustomRows: {
        hsp_inv_depletion: [{ id: poolId, company: 'La Una', outlet: 'Sunset Deck', lines: [], rev: 99 }],
        hsp_inv_counts: [{ id: cntRow.id, company: 'La Una', store: 'Pool Bar', lines: [{ sku: 'GIN-700', qty: 50 }], rev: 99 }]
      },
      purgedRows: [{ bucket: 'hsp_inv_depletion', id: poolId }, { bucket: 'hsp_inv_counts', id: cntRow.id }]
    })
  });
  await handleIndustryDomainStore(spoof5, env, OWNER_P5, await spoof5.clone().json());
  const poolAfterSpoof = poolRow();
  const cntAfterSpoof = JSON.parse(d1.rows("SELECT payload_json FROM industry_custom_rows WHERE bucket = 'hsp_inv_counts' AND row_id = ?", cntRow.id)[0]?.payload_json || '{}');
  ok('NEGATIVE: Owner domain store cannot overwrite or purge server-owned HSP-DEPL-POS-* or HSP-CNT-POS-* rows',
    poolAfterSpoof && poolAfterSpoof.lines.some(l => l.kind === 'sale' && l.qty === 2) && cntAfterSpoof.lines && cntAfterSpoof.lines.find(l => l.sku === 'GIN-700').qty === 3,
    { poolAfterSpoof, cntAfterSpoof });

  // A till void of the sale zeroes the outlet row (kept, never a tombstone) and the folio charge.
  await call({ op: 'pos_sales', site: 'LAUNA', sales: [Object.assign({}, folioSale, { voided: true, rev: 2 })] }, { key: KEY_TILL_ONLY });
  const poolVoided = poolRow();
  const cat5b = await call({ op: 'pos_catalog_sync', site: 'LAUNA' }, { key: KEY_TILL_ONLY });
  const mem5b = (cat5b.json?.memberships || []).find(m => m.id === 'MEM-LAU-P4-01');
  ok('Phase 5 voiding the sale empties the outlet depletion row without a tombstone; the open folio stops at zero and the $12 shows as the member credit',
    poolVoided && Number(poolVoided.rowVoided) === 0 && poolVoided.lines.length === 0 && poolVoided.mod_lines.length === 0 && poolVoided.sales_count === 0
    && mem5b && mem5b.folioChargedUsd === 0 && mem5b.folioSettledUsd === 12 && mem5b.folioOpenUsd === 0 && mem5b.folioCreditUsd === 12,
    { poolVoided, mem5b });

  // Two tills re-total the same day at once: till B's sale lands while till A writes its (older) depletion row.
  const raceSale = (id, userId) => Object.assign(sale(id), {
    outlet: 'Race Deck', day: p5Day, userId, userName: userId, totalUSD: 15, totalLBP: 1350000, netUSD: 15, netLBP: 0, rev: 1,
    lines: [{ sku: 'LAU-NEGRONI', name: 'Negroni', category: 'Cocktails', qty: 1, price: 15, cur: 'USD' }],
    tender: { usd: 15, lbp: 0, changeUSD: 0, changeLBP: 0 }
  });
  d1.db.beforeDeplWrite = async () => { await call({ op: 'pos_sales', site: 'LAUNA', sales: [raceSale('sale-p5-race-b', 'u-race-b')] }, { key: KEY_TILL_ONLY }); };
  const raceA = await call({ op: 'pos_sales', site: 'LAUNA', sales: [raceSale('sale-p5-race-a', 'u-race-a')] }, { key: KEY_TILL_ONLY });
  d1.db.beforeDeplWrite = null;
  const raceRow = deplRows().find(o => o.outlet === 'Race Deck');
  ok('Phase 5 two tills re-totalling the same day settle on both sales (no stale overwrite of the depletion row)',
    raceA.status === 200 && raceRow && raceRow.sales_count === 2 && raceRow.lines.some(l => l.kind === 'sale' && l.sku === 'LAU-NEGRONI' && l.qty === 2),
    { raceA: raceA.json, raceRow });

  // Count point: a count taken before service is stored as such; a missing whole-units field reads as 0.
  const c5open = await call({ op: 'pos_stock_count', site: 'LAUNA', counts: [{ id: 'cnt-p5-open-0001', day: p5Day, resort: 'LAUNA', store: 'Main Store', point: 'open', lines: [{ sku: 'LIME', full: null, partials: [] }, { sku: 'GIN-700', full: 4 }] }] }, { key: KEY_TILL_ONLY });
  const openRow = d1.rows("SELECT payload_json FROM industry_custom_rows WHERE bucket = 'hsp_inv_counts' AND row_id LIKE 'HSP-CNT-POS-LAUNA-CNTP5OPEN%'").map(r => JSON.parse(r.payload_json))[0];
  ok('Phase 5 a till count keeps its point (before service / after close) and treats a missing whole-units value as 0',
    c5open.status === 200 && openRow && openRow.count_point === 'open' && openRow.lines.find(l => l.sku === 'LIME')?.qty === 0 && openRow.lines.find(l => l.sku === 'GIN-700')?.qty === 4,
    { c5open: c5open.json, openRow });

  // Only an Owner or Supervisor closes a blind count or sets opening stock (server gate, not just the button).
  const invStore = async (session, rows, purged) => {
    const body = { industryCustomRows: { hsp_inv_moves: rows }, industryRowEdits: {}, purgedRows: purged || [] };
    const req = new Request('https://example.test/app/api/industry_domain_store', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ISABI-Shell': DEPLOYED_SHELL_VER }, body: JSON.stringify(body) });
    const res = await handleIndustryDomainStore(req, env, session, body);
    return { status: res.status, json: await res.json() };
  };
  const ENTRY_P5 = { id: 'u-entry', role: 'Entry', email: 'entry@example.test', full_name: 'Entry Seat', companies: 'La Una' };
  const SUP_P5 = { id: 'u-sup', role: 'Supervisor + Entry', email: 'sup@example.test', full_name: 'Supervisor Seat', companies: 'La Una' };
  const CUSTOM_P5 = { id: 'u-cust', role: 'Custom', email: 'cust@example.test', full_name: 'Custom Seat', companies: 'La Una' };
  const adj = { id: 'MOV-LAU-ADJ-P5GATE01', company: 'La Una', date: p5Day, kind: 'count_adjust', count_id: cntRow.id, to_store: 'Pool Bar', lines: [{ sku: 'GIN-700', qty: -1 }], rev: 1 };
  const moveRow = id => d1.rows("SELECT payload_json FROM industry_custom_rows WHERE bucket = 'hsp_inv_moves' AND row_id = ?", id).map(r => JSON.parse(r.payload_json))[0];
  const g1 = await invStore(ENTRY_P5, [adj]);
  const g2 = await invStore(ENTRY_P5, [{ id: 'MOV-LAU-OPEN-P5GATE01', company: 'La Una', date: p5Day, kind: 'opening', to_store: 'Main Store', lines: [{ sku: 'GIN-700', qty: 99 }], rev: 1 }]);
  ok('NEGATIVE: an Entry seat cannot post a count variance or set opening stock through the domain store',
    g1.status === 403 && g2.status === 403 && !moveRow(adj.id) && !moveRow('MOV-LAU-OPEN-P5GATE01'), { g1, g2 });
  const g3 = await invStore(SUP_P5, [adj]);
  const g4 = await invStore(ENTRY_P5, [{ id: 'MOV-LAU-GRN-P5GATE01', company: 'La Una', date: p5Day, kind: 'grn', to_store: 'Main Store', lines: [{ sku: 'GIN-700', qty: 6, cost: 20 }], rev: 1 }]);
  ok('a Supervisor posts the count variance and an Entry seat still records a receipt (control)',
    g3.status === 200 && moveRow(adj.id)?.kind === 'count_adjust' && g4.status === 200 && moveRow('MOV-LAU-GRN-P5GATE01')?.kind === 'grn', { g3, g4 });
  const g5 = await invStore(CUSTOM_P5, [Object.assign({}, adj, { kind: 'grn', lines: [{ sku: 'GIN-700', qty: 40, cost: 1 }], rev: 2 })]);
  const g6 = await invStore(CUSTOM_P5, [], [{ bucket: 'hsp_inv_moves', id: adj.id }]);
  ok('NEGATIVE: a Custom seat with modify and void rights cannot rewrite or purge a posted count variance',
    g5.status === 403 && g6.status === 403 && moveRow(adj.id)?.kind === 'count_adjust' && moveRow(adj.id)?.lines[0].qty === -1, { g5, g6 });

  // The same gate holds for row edits: a workflow patch or a void keyed on the adjustment, and any change
  // to the count it closed, are refused; an ordinary receipt can still be voided (control).
  const invEdit = async (session, edits, extra) => {
    const body = Object.assign({ industryCustomRows: {}, industryRowEdits: edits }, extra || {});
    const req = new Request('https://example.test/app/api/industry_domain_store', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ISABI-Shell': DEPLOYED_SHELL_VER }, body: JSON.stringify(body) });
    const res = await handleIndustryDomainStore(req, env, session, body);
    return { status: res.status, json: await res.json() };
  };
  const editRow = ek => d1.rows('SELECT payload_json FROM industry_row_edits WHERE edit_key = ?', ek)[0] || null;
  const e1 = await invEdit(CUSTOM_P5, { [`WF::hsp_inv_moves::${adj.id}`]: { company: 'La Una', voided: true, rev: 1 } });
  const e2 = await invEdit(CUSTOM_P5, { [`Hospitality & Resorts::Stock Movements::${adj.id}`]: { company: 'La Una', primaryId: adj.id, voided: true, void_snapshot: { domainTblKey: 'hsp_inv_moves' }, rev: 1 } });
  const e3 = await invEdit(CUSTOM_P5, { 'WF::hsp_inv_moves::MOV-LAU-GRN-P5GATE01': { company: 'La Una', voided: true, rev: 1 } });
  ok('NEGATIVE: a Custom seat cannot void a posted count variance through a row edit (workflow key or void key); voiding a receipt still works (control)',
    e1.status === 403 && e2.status === 403 && !editRow(`WF::hsp_inv_moves::${adj.id}`) && !editRow(`Hospitality & Resorts::Stock Movements::${adj.id}`)
    && e3.status === 200 && Boolean(editRow('WF::hsp_inv_moves::MOV-LAU-GRN-P5GATE01')), { e1, e2, e3 });
  // The count the adjustment closed: a client count row closed by its adjustment cannot be changed by a Custom seat.
  const cntClient = { id: 'CNT-LAU-P5GATE01', company: 'La Una', date: p5Day, store: 'Pool Bar', count_point: 'close', lines: [{ sku: 'GIN-700', full: 2, partials: [] }], rev: 1 };
  const adj2 = { id: 'MOV-LAU-ADJ-P5GATE02', company: 'La Una', date: p5Day, kind: 'count_adjust', count_id: cntClient.id, to_store: 'Pool Bar', lines: [{ sku: 'GIN-700', qty: -0.5 }], rev: 1 };
  const cntStore = async (session, rows) => {
    const body = { industryCustomRows: { hsp_inv_counts: rows }, industryRowEdits: {} };
    const req = new Request('https://example.test/app/api/industry_domain_store', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ISABI-Shell': DEPLOYED_SHELL_VER }, body: JSON.stringify(body) });
    const res = await handleIndustryDomainStore(req, env, session, body);
    return { status: res.status, json: await res.json() };
  };
  const c1 = await cntStore(CUSTOM_P5, [cntClient]);
  const c2 = await invStore(SUP_P5, [adj2]);
  const c3 = await cntStore(CUSTOM_P5, [Object.assign({}, cntClient, { count_point: 'open', lines: [{ sku: 'GIN-700', full: 9, partials: [] }], rev: 2 })]);
  const c4 = await invEdit(CUSTOM_P5, { [`WF::hsp_inv_counts::${cntClient.id}`]: { company: 'La Una', voided: true, rev: 1 } });
  const cntRowNow = d1.rows("SELECT payload_json FROM industry_custom_rows WHERE bucket = 'hsp_inv_counts' AND row_id = ?", cntClient.id).map(r => JSON.parse(r.payload_json))[0];
  ok('NEGATIVE: once a count is posted, a Custom seat cannot change its lines or count point, or void it',
    c1.status === 200 && c2.status === 200 && c3.status === 403 && c4.status === 403 && cntRowNow && cntRowNow.count_point === 'close' && cntRowNow.lines[0].full === 2,
    { c1, c2, c3, c4, cntRowNow });

  // Case and primaryId do not get around the gate (the Command Center upper-cases ids and reads primaryId),
  // a void cannot be planted on the next adjustment ref, and till rows stay out of reach in any case.
  const lowAdj = adj.id.toLowerCase();
  const k1 = await invEdit(CUSTOM_P5, { [`WF::hsp_inv_moves::${lowAdj}`]: { company: 'La Una', voided: true, rev: 1 } });
  const k2 = await invEdit(CUSTOM_P5, { 'wf::hsp_inv_moves::MOV-LAU-GRN-P5GATE01': { company: 'La Una', primaryId: adj.id, voided_at: '2026-12-09T10:00:00Z', rev: 2 } });
  const k3 = await invEdit(CUSTOM_P5, { [`WF::hsp_inv_counts::${cntClient.id.toLowerCase()}`]: { company: 'La Una', voided: true, rev: 1 } });
  const k4 = await invEdit(ENTRY_P5, { 'WF::hsp_inv_moves::MOV-LAU-ADJ-20261209-0A1B2C3D': { company: 'La Una', voided_at: '2026-12-09T10:00:00Z', rev: 1 } });
  const k5 = await invStore(CUSTOM_P5, [{ id: 'MOV-LAU-ADJ-20261209-0A1B2C3D', company: 'La Una', date: p5Day, kind: 'grn', to_store: 'Main Store', voided: true, lines: [{ sku: 'GIN-700', qty: 1, cost: 1 }], rev: 1 }]);
  const k6 = await invStore(CUSTOM_P5, [{ id: lowAdj, company: 'La Una', date: p5Day, kind: 'grn', to_store: 'Main Store', voided: true, lines: [{ sku: 'GIN-700', qty: 1, cost: 1 }], rev: 1 }]);
  const editKeysNow = d1.rows('SELECT edit_key FROM industry_row_edits').map(x => x.edit_key);
  ok('NEGATIVE: a lowercase key, a primaryId, a planted void on the next adjustment ref, or a lowercase twin row cannot hide a posted adjustment or a closed count',
    [k1, k2, k3, k4, k5, k6].every(x => x.status === 403)
    && !editKeysNow.some(k => /hsp_inv_(moves|counts)::(mov-lau-adj|cnt-lau-p5gate01|MOV-LAU-ADJ-20261209-0A1B2C3D)/i.test(k) || k === 'wf::hsp_inv_moves::MOV-LAU-GRN-P5GATE01')
    && d1.rows("SELECT COUNT(*) n FROM industry_custom_rows WHERE bucket = 'hsp_inv_moves' AND (row_id = ? OR row_id = 'MOV-LAU-ADJ-20261209-0A1B2C3D')", lowAdj)[0].n === 0,
    { k1, k2, k3, k4, k5, k6, editKeysNow });
  // One edit can reach both buckets (the key's and the snapshot's): every id is checked against both.
  const x1 = await invEdit(CUSTOM_P5, { 'WF::hsp_inv_counts::JUNK': { company: 'La Una', voided: true, primaryId: adj.id, void_snapshot: { domainTblKey: 'hsp_inv_moves' }, rev: 1 } });
  const x2 = await invEdit(CUSTOM_P5, { [`Hospitality & Resorts::hsp_inv_counts::${cntClient.id}`]: { company: 'La Una', voided: true, void_snapshot: { domainTblKey: 'hsp_inv_moves' }, rev: 1 } });
  const x3 = await invEdit(CUSTOM_P5, { 'WF::hsp_inv_moves::JUNK': { company: 'La Una', voided: true, primaryId: cntClient.id, void_snapshot: { domainTblKey: 'hsp_inv_counts' }, rev: 1 } });
  const x4 = await invEdit(CUSTOM_P5, { 'WF::hsp_inv_moves::JUNK2': { company: 'La Una', voided: true, primaryId: [adj.id], rev: 1 } });
  ok('NEGATIVE: an edit naming one bucket in its key and the other in its snapshot, or a non-text primaryId, cannot void a posted adjustment or a closed count',
    [x1, x2, x3].every(x => x.status === 403) && (x4.status === 403 || x4.json.ignoredServerOwned === 1) && !editRow('WF::hsp_inv_counts::JUNK') && !editRow(`Hospitality & Resorts::hsp_inv_counts::${cntClient.id}`) && !editRow('WF::hsp_inv_moves::JUNK') && !editRow('WF::hsp_inv_moves::JUNK2'),
    { x1, x2, x3, x4 });
  // A lowercase twin of a till row (a custom row, not an edit) is ignored as server-owned too.
  const twinStore = async (session, bucket, rows) => {
    const body = { industryCustomRows: { [bucket]: rows }, industryRowEdits: {} };
    const req = new Request('https://example.test/app/api/industry_domain_store', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ISABI-Shell': DEPLOYED_SHELL_VER }, body: JSON.stringify(body) });
    const res = await handleIndustryDomainStore(req, env, session, body);
    return { status: res.status, json: await res.json() };
  };
  const twinId = 'hsp-depl-pos-launa-20261209-abcdef';
  const t1 = await twinStore(CUSTOM_P5, 'hsp_inv_depletion', [{ id: twinId, company: 'La Una', voided: true, void_reason: 'x', updated_at: '9999-12-31T00:00:00Z', rev: 1 }]);
  const t2 = await twinStore(CUSTOM_P5, 'hsp_pos', [{ id: ['POS-LAUNA-20261209-ABCDEF'], company: 'La Una', voided: true, rev: 1 }]);
  const t3 = await twinStore(CUSTOM_P5, 'hsp_pos', [{ id: '', code: ['POS-LAUNA-20261209-ABCDEF'], company: 'La Una', voided: true, rev: 1 }]);
  ok('NEGATIVE: a lowercase voided twin of a till depletion row (or a list id naming a till row) is ignored as server-owned and never stored',
    t1.json.ignoredServerOwned === 1 && t2.json.ignoredServerOwned === 1 && t3.json.ignoredServerOwned === 1 && d1.rows("SELECT COUNT(*) n FROM industry_custom_rows WHERE UPPER(row_id) = ?", twinId.toUpperCase())[0].n === 0
    && isServerOwnedCustomRow('hsp_pos', 'pos-launa-20261209-abcdef') && isServerOwnedCustomRow('hsp_inv_counts', 'hsp-cnt-pos-launa-cntp5open0001'), { t1, t2, t3 });
  // The stock engine reads ids from `id` only: a resave with an empty or zero id (ref in code) is refused.
  const adjStored = moveRow(adj.id);
  const r1 = await invStore(ENTRY_P5, [Object.assign({}, adjStored, { id: '', code: adj.id, rev: Number(adjStored.rev || 1) + 1 })]);
  const r2 = await invStore(ENTRY_P5, [Object.assign({}, adjStored, { id: 0, code: adj.id, rev: Number(adjStored.rev || 1) + 1 })]);
  const r3 = await invStore(ENTRY_P5, [moveRow(adj.id)]);
  ok('an Entry seat unchanged resend of the posted adjustment it holds still saves (control)', r3.status === 200 && moveRow(adj.id)?.kind === 'count_adjust', r3);
  ok('NEGATIVE: an Entry seat cannot resave a posted adjustment with an empty or zero id (the ref only in code)',
    r1.status === 403 && r2.status === 403 && moveRow(adj.id)?.id === adj.id, { r1, r2, stored: moveRow(adj.id) });
  const tillLow = 'WF::hsp_inv_depletion::hsp-depl-pos-launa-20261201-abcdef';
  const k7 = await invEdit(ENTRY_P5, {
    [tillLow]: { company: 'La Una', voided_at: '2026-12-09T10:00:00Z', rev: 1 },
    'Hospitality & Resorts::Outlet Depletion::anything': { company: 'La Una', primaryId: 'HSP-DEPL-POS-LAUNA-20261201-ABCDEF', voided: true, void_snapshot: { domainTblKey: 'hsp_inv_depletion' }, rev: 1 }
  });
  ok('NEGATIVE: a lowercase till key or a primaryId naming a till row is ignored as server-owned, not stored',
    k7.status === 200 && k7.json.ignoredServerOwned === 2 && !editRow(tillLow) && !editRow('Hospitality & Resorts::Outlet Depletion::anything')
    && isServerOwnedRowEditKey(tillLow) && isServerOwnedRowEditKey('x::y::z', { primaryId: 'hsp-cnt-pos-launa-cntp5open0001' }), k7);
}

console.log('Phase 5 idea #1: a till depletion row keeps the recipe each item had when it first reached the row');
{
  const nowF = new Date().toISOString();
  const putRowF = (bucket, id, obj) => d1.db.prepare(
    "INSERT OR REPLACE INTO industry_custom_rows (bucket, row_id, company, rev, voided, updated_at, payload_json) VALUES (?, ?, ?, 1, 0, ?, ?)"
  ).run(bucket, id, obj.company || 'La Una', nowF, JSON.stringify(Object.assign({ id }, obj)));
  // GIN-700 (Bottle, 700 ml) and LIME (Kg, 1000 g) are the Phase 5 stock items above.
  putRowF('hsp_inv_items', 'INV-LAU-SYRUP', { company: 'La Una', sku: 'SYRUP', name: 'Lime Syrup', kind: 'batch', stock_uom: 'L', recipe_uom: 'ml', recipe_per_stock: 1000, batch_yield: 1000, batch_lines: [{ sku: 'LIME', qty: 500 }] });
  putRowF('hsp_inv_items', 'INV-LAU-BEER-330', { company: 'La Una', sku: 'BEER-330', name: 'Lager 33cl', kind: 'raw', stock_uom: 'Bottle', recipe_uom: 'Bottle', recipe_per_stock: 1 });
  const gtMenu = ginMl => ({ company: 'La Una', sku: 'LAU-FRZ-GT', item: 'Frozen G&T', category: 'Cocktails', stock_mode: 'recipe_bom',
    bom_lines: [{ stock_sku: 'GIN-700', qty: ginMl, uom: 'ml' }, { stock_sku: 'LIME', qty: 15, uom: 'g' }, { ingredient: 'Ice', qty: 1, uom: 'scoop' }] });
  putRowF('hsp_menu', 'MNU-LAU-FRZGT', gtMenu(50));
  putRowF('hsp_menu', 'MNU-LAU-FRZLEM', { company: 'La Una', sku: 'LAU-FRZ-LEMO', item: 'Lime Soda', category: 'Soft Drinks', stock_mode: 'recipe_bom', bom_lines: [{ stock_sku: 'SYRUP', qty: 40, uom: 'ml' }] });
  putRowF('hsp_menu', 'MNU-LAU-FRZBEER', { company: 'La Una', sku: 'LAU-FRZ-BEER', item: 'Lager', category: 'Beer', stock_mode: 'direct_sku', stock_sku: 'BEER-330' });
  // No stock mode: read as a recipe; its line is in the stock unit (Bottle), so a quarter bottle.
  putRowF('hsp_menu', 'MNU-LAU-FRZSHOT', { company: 'La Una', sku: 'LAU-FRZ-SHOT', item: 'Gin Quarter', category: 'Spirits', bom_lines: [{ stock_sku: 'GIN-700', qty: 0.25, uom: 'Bottle' }] });
  putRowF('hsp_menu', 'MNU-LAU-FRZENTRY', { company: 'La Una', sku: 'LAU-FRZ-ENTRY', item: 'Day Pass', category: 'Entrance' });
  putRowF('hsp_menu', 'MNU-LAU-FRZMYST', { company: 'La Una', sku: 'LAU-FRZ-MYST', item: 'Mystery Punch', category: 'Cocktails', stock_mode: 'recipe_bom', bom_lines: [{ stock_sku: 'PUNCH-BASE', qty: 100, uom: 'ml' }] });
  const frzSale = (id, day, outlet, lines) => {
    const total = lines.reduce((a, l) => a + l.qty * l.price, 0);
    return Object.assign(sale(id), {
      outlet, day, num: `LAUNA-${day.replace(/-/g, '')}-77`, ts: day + 'T09:00:00.000Z', userId: 'u-frz', userName: 'Frz', rev: 1,
      lines: lines.map(l => Object.assign({ name: l.sku, category: 'Bar', cur: 'USD' }, l)),
      totalUSD: total, totalLBP: total * 90000, netUSD: total, netLBP: 0, tender: { usd: total, lbp: 0, changeUSD: 0, changeLBP: 0 }
    });
  };
  const frzRow = (day, outlet) => d1.rows("SELECT rev, payload_json FROM industry_custom_rows WHERE bucket = 'hsp_inv_depletion' AND row_id LIKE ?", `HSP-DEPL-POS-LAUNA-${day.replace(/-/g, '')}-%`)
    .map(r => Object.assign({ rowRev: r.rev }, JSON.parse(r.payload_json))).find(o => o.outlet === outlet) || null;
  const unitsOf = (row, key, sku) => { const e = ((row && row[key]) || []).find(x => x[0] === sku); return e ? e[1] : undefined; };
  const sameParts = (got, want) => Array.isArray(got) && got.length === want.length && want.every(([s, q], i) => got[i][0] === s && Math.abs(got[i][1] - q) < 1e-9);

  const f1 = await call({ op: 'pos_sales', site: 'LAUNA', sales: [frzSale('sale-frz-0001', DAY, 'Freeze Deck', [
    { sku: 'LAU-FRZ-GT', qty: 2, price: 14, mods: [{ name: 'Double Gin', price: 0, stockSku: 'GIN-700', stockQty: 30 }] },
    { sku: 'LAU-FRZ-LEMO', qty: 1, price: 6 }, { sku: 'LAU-FRZ-BEER', qty: 3, price: 5 }, { sku: 'LAU-FRZ-SHOT', qty: 1, price: 12 },
    { sku: 'LAU-FRZ-ENTRY', qty: 1, price: 20 }, { sku: 'LAU-FRZ-MYST', qty: 1, price: 9 }
  ])] }, { key: KEY_TILL_ONLY });
  const r1 = frzRow(DAY, 'Freeze Deck');
  ok('idea #1: the first re-total freezes one unit of each item through its recipe, batch sub-recipe and units (G&T, batch syrup, direct SKU, stock-unit line, non-stock) and the modifier',
    f1.status === 200 && r1
    && sameParts(unitsOf(r1, 'recipe_units', 'LAU-FRZ-GT'), [['GIN-700', 50 / 700], ['LIME', 0.015]])
    && sameParts(unitsOf(r1, 'recipe_units', 'LAU-FRZ-LEMO'), [['LIME', 0.02]])
    && sameParts(unitsOf(r1, 'recipe_units', 'LAU-FRZ-BEER'), [['BEER-330', 1]])
    && sameParts(unitsOf(r1, 'recipe_units', 'LAU-FRZ-SHOT'), [['GIN-700', 0.25]])
    && sameParts(unitsOf(r1, 'recipe_units', 'LAU-FRZ-ENTRY'), [])
    && sameParts(unitsOf(r1, 'mod_units', 'GIN-700'), [['GIN-700', 1 / 700]]),
    { f1: f1.json, recipe_units: r1 && r1.recipe_units, mod_units: r1 && r1.mod_units });
  ok('idea #1: an item whose stock item is missing is not frozen (it keeps reading today\'s setup)',
    r1 && unitsOf(r1, 'recipe_units', 'LAU-FRZ-MYST') === undefined && r1.lines.some(l => l.sku === 'LAU-FRZ-MYST'), r1 && r1.recipe_units);
  const ginEntry = ((r1 && r1.recipe_units) || []).find(e => e[0] === 'LAU-FRZ-GT');
  ok('idea #1: each frozen entry carries the time it was frozen', Boolean(ginEntry && typeof ginEntry[2] === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(ginEntry[2])), ginEntry);

  // Rows the Command Center reads differently from how they are stored are never frozen from: an out-of-range
  // figure, a void flag, a row edit (WF:: patch or void edit), a voided twin in another case, two rows on one SKU.
  putRowF('hsp_menu', 'MNU-LAU-FRZHUGE', { company: 'La Una', sku: 'LAU-FRZ-HUGE', category: 'Cocktails', stock_mode: 'recipe_bom', bom_lines: [{ stock_sku: 'GIN-700', qty: '1e400', uom: 'ml' }] });
  putRowF('hsp_inv_items', 'INV-LAU-TINY', { company: 'La Una', sku: 'TINY', kind: 'raw', stock_uom: 'Each', recipe_uom: 'Each', recipe_per_stock: 1e-300 });
  putRowF('hsp_menu', 'MNU-LAU-FRZTINY', { company: 'La Una', sku: 'LAU-FRZ-TINY', category: 'Cocktails', stock_mode: 'recipe_bom', bom_lines: [{ stock_sku: 'TINY', qty: 30, uom: 'Each' }] });
  putRowF('hsp_inv_items', 'INV-LAU-NANBATCH', { company: 'La Una', sku: 'NANBATCH', kind: 'batch', stock_uom: 'L', recipe_uom: 'ml', recipe_per_stock: 1000, batch_yield: '1e400', batch_lines: [{ sku: 'LIME', qty: '1e400' }] });
  putRowF('hsp_menu', 'MNU-LAU-FRZNAN', { company: 'La Una', sku: 'LAU-FRZ-NAN', category: 'Cocktails', stock_mode: 'recipe_bom', bom_lines: [{ stock_sku: 'NANBATCH', qty: 10, uom: 'ml' }] });
  putRowF('hsp_inv_items', 'INV-LAU-SODA-330', { company: 'La Una', sku: 'SODA-330', kind: 'raw', stock_uom: 'Can', recipe_uom: 'Can', recipe_per_stock: 1 });
  d1.db.prepare("INSERT OR REPLACE INTO industry_row_edits (edit_key, rev, voided, updated_at, payload_json) VALUES (?, 1, 0, ?, ?)")
    .run('WF::hsp_inv_items::INV-LAU-SODA-330', nowF, JSON.stringify({ company: 'La Una', recipe_per_stock: 6 }));
  putRowF('hsp_menu', 'MNU-LAU-FRZSODA', { company: 'La Una', sku: 'LAU-FRZ-SODA', category: 'Soft Drinks', stock_mode: 'direct_sku', stock_sku: 'SODA-330' });
  putRowF('hsp_inv_items', 'INV-LAU-CITRUS', { company: 'La Una', sku: 'CITRUS', kind: 'raw', stock_uom: 'Kg', recipe_uom: 'g', recipe_per_stock: 1000 });
  d1.db.prepare("INSERT OR REPLACE INTO industry_row_edits (edit_key, rev, voided, updated_at, payload_json) VALUES (?, 1, 0, ?, ?)")
    .run('Hospitality & Resorts::Stock Items::JUNK', nowF, JSON.stringify({ company: 'La Una', voided: true, primaryId: 'inv-lau-citrus', void_snapshot: { domainTblKey: 'hsp_inv_items' } }));
  putRowF('hsp_menu', 'MNU-LAU-FRZCIT', { company: 'La Una', sku: 'LAU-FRZ-CIT', category: 'Bar', stock_mode: 'recipe_bom', bom_lines: [{ stock_sku: 'CITRUS', qty: 10, uom: 'g' }] });
  putRowF('hsp_inv_items', 'INV-LAU-OLDSYRUP', { company: 'La Una', sku: 'OLDSYRUP', kind: 'raw', stock_uom: 'L', recipe_uom: 'ml', recipe_per_stock: 1000, voided_at: nowF });
  putRowF('hsp_menu', 'MNU-LAU-FRZOLDS', { company: 'La Una', sku: 'LAU-FRZ-OLDS', category: 'Soft Drinks', stock_mode: 'recipe_bom', bom_lines: [{ stock_sku: 'OLDSYRUP', qty: 20, uom: 'ml' }] });
  putRowF('hsp_menu', 'MNU-LAU-FRZSCHED', { company: 'La Una', sku: 'LAU-FRZ-SCHED', category: 'Beer', stock_mode: 'direct_sku', stock_sku: 'BEER-330', _scheduleVoided: true });
  putRowF('hsp_inv_items', 'INV-LAU-TWIN', { company: 'La Una', sku: 'TWIN', kind: 'raw', stock_uom: 'Each', recipe_uom: 'Each', recipe_per_stock: 1 });
  d1.db.prepare("INSERT OR REPLACE INTO industry_custom_rows (bucket, row_id, company, rev, voided, updated_at, payload_json) VALUES ('hsp_inv_items', 'inv-lau-twin', 'La Una', 1, 1, ?, ?)")
    .run(nowF, JSON.stringify({ id: 'inv-lau-twin', company: 'La Una', sku: 'TWIN', voided: true }));
  putRowF('hsp_menu', 'MNU-LAU-FRZTWIN', { company: 'La Una', sku: 'LAU-FRZ-TWIN', category: 'Bar', stock_mode: 'direct_sku', stock_sku: 'TWIN' });
  putRowF('hsp_inv_items', 'INV-LAU-DUP-A', { company: 'La Una', sku: 'DUP', kind: 'raw', stock_uom: 'Each', recipe_uom: 'Each', recipe_per_stock: 1 });
  putRowF('hsp_inv_items', 'INV-LAU-DUP-B', { company: 'La Una', sku: 'DUP', kind: 'raw', stock_uom: 'Each', recipe_uom: 'Each', recipe_per_stock: 12 });
  putRowF('hsp_menu', 'MNU-LAU-FRZDUP', { company: 'La Una', sku: 'LAU-FRZ-DUP', category: 'Bar', stock_mode: 'direct_sku', stock_sku: 'DUP' });
  putRowF('hsp_inv_items', 'INV-LAU-LOWCO', { company: 'la una', sku: 'LOWCO', kind: 'raw', stock_uom: 'Each', recipe_uom: 'Each', recipe_per_stock: 1 });
  putRowF('hsp_menu', 'MNU-LAU-FRZLOWCO', { company: 'La Una', sku: 'LAU-FRZ-LOWCO', category: 'Bar', stock_mode: 'direct_sku', stock_sku: 'LOWCO' });
  const oddSkus = ['LAU-FRZ-HUGE', 'LAU-FRZ-TINY', 'LAU-FRZ-NAN', 'LAU-FRZ-SODA', 'LAU-FRZ-CIT', 'LAU-FRZ-OLDS', 'LAU-FRZ-SCHED', 'LAU-FRZ-TWIN', 'LAU-FRZ-DUP', 'LAU-FRZ-LOWCO'];
  const fOdd = await call({ op: 'pos_sales', site: 'LAUNA', sales: [frzSale('sale-frz-odd-1', DAY, 'Guard Deck', oddSkus.map(sku => ({ sku, qty: 1, price: 5 })).concat([{ sku: 'LAU-FRZ-BEER', qty: 1, price: 5 }]))] }, { key: KEY_TILL_ONLY });
  const rOdd = frzRow(DAY, 'Guard Deck');
  const oddFrozen = oddSkus.filter(sku => unitsOf(rOdd, 'recipe_units', sku) !== undefined);
  ok('idea #1: an out-of-range figure, a void flag, a row edit, a voided twin or two rows on one SKU leave that item unfrozen; the sale still saves and the rest freezes',
    fOdd.status === 200 && rOdd && rOdd.lines.length === oddSkus.length + 1 && oddFrozen.length === 0
    && sameParts(unitsOf(rOdd, 'recipe_units', 'LAU-FRZ-BEER'), [['BEER-330', 1]])
    && !JSON.stringify(rOdd.recipe_units).includes('null'),
    { status: fOdd.status, oddFrozen, recipe_units: rOdd && rOdd.recipe_units });

  // The recipe changes (60 ml gin) and the missing stock item is created; another sale of the same day follows.
  putRowF('hsp_menu', 'MNU-LAU-FRZGT', gtMenu(60));
  putRowF('hsp_inv_items', 'INV-LAU-PUNCH-BASE', { company: 'La Una', sku: 'PUNCH-BASE', name: 'Punch Base', kind: 'raw', stock_uom: 'L', recipe_uom: 'ml', recipe_per_stock: 1000 });
  const f2 = await call({ op: 'pos_sales', site: 'LAUNA', sales: [frzSale('sale-frz-0002', DAY, 'Freeze Deck', [{ sku: 'LAU-FRZ-GT', qty: 1, price: 14 }, { sku: 'LAU-FRZ-MYST', qty: 1, price: 9 }])] }, { key: KEY_TILL_ONLY });
  const r2 = frzRow(DAY, 'Freeze Deck');
  ok('idea #1: a later re-total of the day keeps the frozen recipe after a recipe edit and freezes an item once it can be worked out',
    f2.status === 200 && r2 && r2.lines.find(l => l.kind === 'sale' && l.sku === 'LAU-FRZ-GT')?.qty === 3
    && sameParts(unitsOf(r2, 'recipe_units', 'LAU-FRZ-GT'), [['GIN-700', 50 / 700], ['LIME', 0.015]])
    && sameParts(unitsOf(r2, 'recipe_units', 'LAU-FRZ-MYST'), [['PUNCH-BASE', 0.1]]),
    { recipe_units: r2 && r2.recipe_units });
  const revBefore = r2 && r2.rowRev;
  await call({ op: 'pos_sales', site: 'LAUNA', sales: [frzSale('sale-frz-0002', DAY, 'Freeze Deck', [{ sku: 'LAU-FRZ-GT', qty: 1, price: 14 }, { sku: 'LAU-FRZ-MYST', qty: 1, price: 9 }])] }, { key: KEY_TILL_ONLY });
  ok('idea #1: an unchanged resend does not rewrite the depletion row', frzRow(DAY, 'Freeze Deck')?.rowRev === revBefore, { before: revBefore, after: frzRow(DAY, 'Freeze Deck')?.rowRev });

  // Another day's first sale freezes the recipe as it stands then (60 ml).
  const f3 = await call({ op: 'pos_sales', site: 'LAUNA', sales: [frzSale('sale-frz-0003', DAY_PREV, 'Freeze Deck', [{ sku: 'LAU-FRZ-GT', qty: 1, price: 14 }])] }, { key: KEY_TILL_ONLY });
  const r3 = frzRow(DAY_PREV, 'Freeze Deck');
  ok('idea #1: a day first sold after the edit freezes the new recipe; the earlier day keeps its own',
    f3.status === 200 && sameParts(unitsOf(r3, 'recipe_units', 'LAU-FRZ-GT'), [['GIN-700', 60 / 700], ['LIME', 0.015]])
    && sameParts(unitsOf(frzRow(DAY, 'Freeze Deck'), 'recipe_units', 'LAU-FRZ-GT'), [['GIN-700', 50 / 700], ['LIME', 0.015]]),
    { r3: r3 && r3.recipe_units });

  // A row written before this release (no frozen recipes) is frozen the next time its day is re-totalled.
  await call({ op: 'pos_sales', site: 'LAUNA', sales: [frzSale('sale-frz-0004', DAY_PREV, 'Legacy Deck', [{ sku: 'LAU-FRZ-GT', qty: 2, price: 14 }])] }, { key: KEY_TILL_ONLY });
  const legacyId = frzRow(DAY_PREV, 'Legacy Deck')?.id;
  const legacyObj = Object.assign({}, frzRow(DAY_PREV, 'Legacy Deck'));
  delete legacyObj.recipe_units; delete legacyObj.mod_units; delete legacyObj.rowRev;
  d1.db.prepare("UPDATE industry_custom_rows SET payload_json = ? WHERE bucket = 'hsp_inv_depletion' AND row_id = ?").run(JSON.stringify(legacyObj), legacyId);
  putRowF('hsp_menu', 'MNU-LAU-FRZGT', gtMenu(70));
  await call({ op: 'pos_stock_events', site: 'LAUNA', events: [{ id: 'evt-frz-legacy-1', day: DAY_PREV, resort: 'LAUNA', outlet: 'Freeze Deck', kind: 'waste', sku: 'LAU-FRZ-BEER', name: 'Lager', qty: 1, rev: 1, userId: 'u-frz' }] }, { key: KEY_TILL_ONLY });
  const r4 = frzRow(DAY_PREV, 'Legacy Deck');
  ok('idea #1: a depletion row stored before frozen recipes gets them at its day\'s next re-total (the recipe as it stands then)',
    r4 && sameParts(unitsOf(r4, 'recipe_units', 'LAU-FRZ-GT'), [['GIN-700', 0.1], ['LIME', 0.015]])
    && sameParts(unitsOf(frzRow(DAY_PREV, 'Freeze Deck'), 'recipe_units', 'LAU-FRZ-GT'), [['GIN-700', 60 / 700], ['LIME', 0.015]]),
    { r4: r4 && r4.recipe_units });
  putRowF('hsp_menu', 'MNU-LAU-FRZGT', gtMenu(50));
}

console.log('Phase 6 idea #2: the Owner freezes a recent till day again from today\'s recipes');
{
  const nowR = new Date().toISOString();
  const putRowR = (bucket, id, obj) => d1.db.prepare(
    "INSERT OR REPLACE INTO industry_custom_rows (bucket, row_id, company, rev, voided, updated_at, payload_json) VALUES (?, ?, ?, 1, 0, ?, ?)"
  ).run(bucket, id, obj.company || 'La Una', nowR, JSON.stringify(Object.assign({ id }, obj)));
  const gtR = ginMl => ({ company: 'La Una', sku: 'LAU-RFZ-GT', item: 'Refreeze G&T', category: 'Cocktails', stock_mode: 'recipe_bom',
    bom_lines: [{ stock_sku: 'GIN-700', qty: ginMl, uom: 'ml' }] });
  putRowR('hsp_menu', 'MNU-LAU-RFZGT', gtR(50));
  const rfzSale = (id, day, outlet, qty) => Object.assign(sale(id), {
    outlet, day, num: `LAUNA-${day.replace(/-/g, '')}-88`, ts: day + 'T10:00:00.000Z', userId: 'u-rfz', userName: 'Rfz', rev: 1,
    lines: [{ sku: 'LAU-RFZ-GT', name: 'Refreeze G&T', category: 'Bar', cur: 'USD', qty, price: 14 }],
    totalUSD: qty * 14, totalLBP: qty * 14 * 90000, netUSD: qty * 14, netLBP: 0, tender: { usd: qty * 14, lbp: 0, changeUSD: 0, changeLBP: 0 }
  });
  const rfzRow = (day, outlet) => d1.rows("SELECT row_id, rev, payload_json FROM industry_custom_rows WHERE bucket = 'hsp_inv_depletion' AND row_id LIKE ?", `HSP-DEPL-POS-LAUNA-${day.replace(/-/g, '')}-%`)
    .map(r => Object.assign({ rowRev: r.rev }, JSON.parse(r.payload_json))).find(o => o.outlet === outlet) || null;
  const ginOf = row => { const e = ((row && row.recipe_units) || []).find(x => x[0] === 'LAU-RFZ-GT'); const p = e ? e[1].find(q => q[0] === 'GIN-700') : null; return p ? p[1] : undefined; };
  const close9 = (a, b) => typeof a === 'number' && Math.abs(a - b) < 1e-9;

  await call({ op: 'pos_sales', site: 'LAUNA', sales: [rfzSale('sale-rfz-0001', DAY, 'Refreeze Bar', 2)] }, { key: KEY_TILL_ONLY });
  const row0 = rfzRow(DAY, 'Refreeze Bar');
  putRowR('hsp_menu', 'MNU-LAU-RFZGT', gtR(40));   // the recipe was wrong: 40 ml, fixed at noon
  await call({ op: 'pos_sales', site: 'LAUNA', sales: [rfzSale('sale-rfz-0002', DAY, 'Refreeze Bar', 1)] }, { key: KEY_TILL_ONLY });
  ok('idea #2 setup: the day keeps the recipe of its first sale after the fix (50 ml)', close9(ginOf(rfzRow(DAY, 'Refreeze Bar')), 50 / 700), rfzRow(DAY, 'Refreeze Bar'));

  const SUP = { role: 'Supervisor', email: 'sup@example.test', companies: 'La Una' };
  let r = await call({ op: 'pos_refreeze_day', site: 'LAUNA', rowId: row0.id }, { session: SUP });
  const rK = await call({ op: 'pos_refreeze_day', site: 'LAUNA', rowId: row0.id }, { key: KEY_TILL_ONLY });
  ok('NEGATIVE: a Supervisor seat or a station key cannot freeze a till day again', r.status === 403 && rK.status === 403
    && close9(ginOf(rfzRow(DAY, 'Refreeze Bar')), 50 / 700), { sup: r, key: rK });
  r = await call({ op: 'pos_refreeze_day', site: 'LAUNA', rowId: row0.id }, { session: OWNER });
  const row1 = rfzRow(DAY, 'Refreeze Bar');
  ok('idea #2: the Owner re-freezes the day: its items take today\'s recipe (40 ml) and the row records when and by whom',
    r.status === 200 && r.json.ok && r.json.frozen === 1 && r.json.unfrozen === 0 && close9(ginOf(row1), 40 / 700)
    && row1.refrozen_at === r.json.refrozenAt && row1.refrozen_by === 'owner@example.test'
    && (row1.recipe_units || []).every(e => e[2] === r.json.refrozenAt) && row1.lines.find(l => l.sku === 'LAU-RFZ-GT')?.qty === 3,
    { r: r.json, row1 });
  const mark = JSON.parse(d1.rows("SELECT payload_json FROM edge_kv_store WHERE doc_key = ?", 'pos_refreeze:' + row0.id)[0]?.payload_json || '{}');
  ok('idea #2: the ask is kept as a mark with a log', mark.at === r.json.refrozenAt && Array.isArray(mark.log) && mark.log.length === 1, mark);

  // A later edit is not picked up by a later sale of the same day: the re-frozen recipe is kept.
  putRowR('hsp_menu', 'MNU-LAU-RFZGT', gtR(45));
  await call({ op: 'pos_sales', site: 'LAUNA', sales: [rfzSale('sale-rfz-0003', DAY, 'Refreeze Bar', 1)] }, { key: KEY_TILL_ONLY });
  const row2 = rfzRow(DAY, 'Refreeze Bar');
  ok('idea #2: later re-totals of that day keep the re-frozen recipe and the re-freeze time',
    close9(ginOf(row2), 40 / 700) && row2.refrozen_at === row1.refrozen_at && row2.lines.find(l => l.sku === 'LAU-RFZ-GT')?.qty === 4, row2);

  // A re-total that read the row before the re-freeze and wrote after it cannot undo it: the mark is taken again.
  const stale = Object.assign({}, row2);
  delete stale.rowRev;
  stale.recipe_units = row0.recipe_units;
  delete stale.refrozen_at;
  delete stale.refrozen_by;
  d1.db.prepare("UPDATE industry_custom_rows SET payload_json = ? WHERE bucket = 'hsp_inv_depletion' AND row_id = ?").run(JSON.stringify(stale), row0.id);
  await call({ op: 'pos_stock_events', site: 'LAUNA', events: [{ id: 'evt-rfz-0001', day: DAY, resort: 'LAUNA', outlet: 'Refreeze Bar', kind: 'waste', sku: 'LAU-RFZ-GT', name: 'G&T', qty: 1, rev: 1, userId: 'u-rfz' }] }, { key: KEY_TILL_ONLY });
  const row3 = rfzRow(DAY, 'Refreeze Bar');
  ok('idea #2: a stale re-total that dropped the re-freeze is corrected by the day\'s next re-total (the mark is honoured)',
    row3.refrozen_at === mark.at && close9(ginOf(row3), 45 / 700), row3);

  // Red-team round 1: an Owner's mark landing while a till re-total of that day is writing is taken by that
  // same re-total (the mark is part of its change check), so it cannot leave the row without it.
  putRowR('hsp_menu', 'MNU-LAU-RFZGT', gtR(42));
  let raceMarkAt = '';
  d1.db.beforeDeplWrite = async () => {
    raceMarkAt = new Date(Date.now() + 5).toISOString();
    d1.db.prepare("INSERT OR REPLACE INTO edge_kv_store (doc_key, payload_json, updated_at, updated_by, rev) VALUES (?, ?, ?, 'owner', 1)")
      .run('pos_refreeze:' + row0.id, JSON.stringify({ at: raceMarkAt, by: 'Race Owner', log: [{ at: raceMarkAt, by: 'Race Owner' }] }), raceMarkAt);
  };
  await call({ op: 'pos_sales', site: 'LAUNA', sales: [rfzSale('sale-rfz-race', DAY, 'Refreeze Bar', 1)] }, { key: KEY_TILL_ONLY });
  d1.db.beforeDeplWrite = null;
  const rowRace = rfzRow(DAY, 'Refreeze Bar');
  ok('idea #2: a mark landing mid re-total is taken by that re-total (no stale row left behind)',
    raceMarkAt && rowRace.refrozen_at === raceMarkAt && rowRace.refrozen_by === 'Race Owner' && close9(ginOf(rowRace), 42 / 700), { raceMarkAt, rowRace });

  // Only recent days; never another resort's row; never a row that is not there.
  const oldDay = isoDay(-5);
  await call({ op: 'pos_sales', site: 'LAUNA', sales: [rfzSale('sale-rfz-old1', oldDay, 'Refreeze Bar', 1)] }, { key: KEY_TILL_ONLY });
  const oldRow = rfzRow(oldDay, 'Refreeze Bar');
  const rOld = await call({ op: 'pos_refreeze_day', site: 'LAUNA', rowId: oldRow.id }, { session: OWNER });
  const rOther = await call({ op: 'pos_refreeze_day', site: 'BLANCA', rowId: row0.id }, { session: OWNER });
  const rMissing = await call({ op: 'pos_refreeze_day', site: 'LAUNA', rowId: `HSP-DEPL-POS-LAUNA-${DAY_TAG}-ABCDEF` }, { session: OWNER });
  const rPrev = await call({ op: 'pos_refreeze_day', site: 'LAUNA', rowId: rfzRow(DAY_PREV, 'Freeze Deck')?.id }, { session: OWNER });
  ok('NEGATIVE: a day older than two days back, another resort\'s row and a missing row are refused; yesterday is allowed',
    rOld.status === 409 && !rfzRow(oldDay, 'Refreeze Bar').refrozen_at && rOther.status === 400 && rMissing.status === 404 && rPrev.status === 200,
    { rOld, rOther, rMissing, rPrev: rPrev.status });
  putRowR('hsp_menu', 'MNU-LAU-RFZGT', gtR(50));
}

console.log('Phase 6: guest QR menu fields, table token security, wristbands on the floor fallback, line outlets');
{
  const nowP = new Date().toISOString();
  const putRowP = (bucket, id, obj) => d1.db.prepare(
    "INSERT OR REPLACE INTO industry_custom_rows (bucket, row_id, company, rev, voided, updated_at, payload_json) VALUES (?, ?, ?, 1, 0, ?, ?)"
  ).run(bucket, id, obj.company || 'La Una', nowP, JSON.stringify(Object.assign({ id }, obj)));
  // The Command Center's own token for a row saved without a drawn one (mintHspFloorQrToken in js/app.js).
  const appDerivedToken = (tag, code) => {
    let h1 = 0x811c9dc5 >>> 0, h2 = 0x9e3779b9 >>> 0;
    const s = `${tag}:${code}`;
    for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0; h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0; }
    return `qrt_${tag}_${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
  };
  putRowP('hsp_menu', 'MNU-LAU-P6SPRITZ', { company: 'La Una', sku: 'LAU-P6-SPRITZ', item: 'Pool Spritz', category: 'Cocktails', price_ttc: 12,
    allergens: ['sulphites', 'Bogus', 'SULPHITES', 'milk'], desc: 'Aperol, prosecco, soda', desc_ar: 'أبيرول وبروسيكو وصودا', desc_fr: 'Apérol, prosecco, soda' });
  putRowP('hsp_menu', 'MNU-LAU-P6ENTRY', { company: 'La Una', sku: 'LAU-P6-ENTRY', item: 'Day Pass', category: 'Entrance & Admission', price_ttc: 20 });
  putRowP('hsp_menu', 'MNU-LAU-P6HIDE', { company: 'La Una', sku: 'LAU-P6-HIDE', item: 'Staff Juice', category: 'Soft Drinks', price_ttc: 2, guest_visible: false });
  putRowP('hsp_menu', 'MNU-LAU-P6KIDS', { company: 'La Una', sku: 'LAU-P6-KIDS', item: 'Kids Pass', category: 'Entrance & Admission', price_ttc: 10, guest_visible: true });
  putRowP('hsp_floor', 'FLR-LAUNA-P6R', { company: 'La Una', code: 'P6R', label: 'Random Token', zone: 'Pool Deck', outlet: 'Pool Bar', qr_token: 'qrt_launa_9f3a1c2b4d5e6f70', qr_drawn: true });
  // Red-team round 1: a random-looking token not marked drawn, a table renamed after a code-derived token, and a
  // "drawn" mark on a token its own code gives: none is secure.
  putRowP('hsp_floor', 'FLR-LAUNA-P6X', { company: 'La Una', code: 'P6X', label: 'Unmarked', zone: 'Pool Deck', outlet: 'Pool Bar', qr_token: 'qrt_launa_77aa66bb55cc44dd' });
  putRowP('hsp_floor', 'FLR-LAUNA-P6Y', { company: 'La Una', code: 'P6Y', label: 'Renamed', zone: 'Pool Deck', outlet: 'Pool Bar', qr_token: appDerivedToken('launa', 'OLD1') });
  putRowP('hsp_floor', 'FLR-LAUNA-P6Z', { company: 'La Una', code: 'P6Z', label: 'Marked Derived', zone: 'Pool Deck', outlet: 'Pool Bar', qr_token: appDerivedToken('launa', 'P6Z'), qr_drawn: true });
  putRowP('hsp_floor', 'FLR-LAUNA-P6D', { company: 'La Una', code: 'P6D', label: 'Code Token', zone: 'Pool Deck', outlet: 'Pool Bar', qr_token: appDerivedToken('launa', 'P6D') });
  putRowP('hsp_floor', 'FLR-LAUNA-P6N', { company: 'La Una', code: 'P6N', label: 'No Token', zone: 'Pool Deck', outlet: 'Pool Bar' });
  const cat = await call({ op: 'pos_catalog_sync', resort: 'LAUNA' }, { key: KEY_TILL_ONLY });
  const it = sku => (cat.json.items || []).find(x => x.sku === sku) || {};
  const ft = code => (cat.json.floorTables || []).find(x => x.code === code) || {};
  ok('the catalog gives each item its guest menu fields: shown or hidden (gate entries hidden unless shown), the 14 allergens only, EN/AR/FR description',
    cat.status === 200 && it('LAU-P6-SPRITZ').guestVisible === true && it('LAU-P6-ENTRY').guestVisible === false
    && it('LAU-P6-HIDE').guestVisible === false && it('LAU-P6-KIDS').guestVisible === true
    && JSON.stringify(it('LAU-P6-SPRITZ').allergens) === '["sulphites","milk"]'
    && it('LAU-P6-SPRITZ').desc === 'Aperol, prosecco, soda' && it('LAU-P6-SPRITZ').descAr === 'أبيرول وبروسيكو وصودا' && it('LAU-P6-SPRITZ').descFr === 'Apérol, prosecco, soda',
    { spritz: it('LAU-P6-SPRITZ'), entry: it('LAU-P6-ENTRY') });
  ok('NEGATIVE: a QR token worked out from the table code (or none at all) is never marked secure; a drawn one is',
    ft('P6R').qrSecure === true && ft('P6R').qrToken === 'qrt_launa_9f3a1c2b4d5e6f70'
    && ft('P6D').qrSecure === false && ft('P6N').qrSecure === false && /^qrt_[a-z]{3}_[a-f0-9]{12}$/.test(ft('P6N').qrToken || '')
    && ft('P6X').qrSecure === false && ft('P6Y').qrSecure === false && ft('P6Z').qrSecure === false,
    { r: ft('P6R'), d: ft('P6D'), n: ft('P6N'), x: ft('P6X'), y: ft('P6Y'), z: ft('P6Z') });

  // Wristbands through the HTTP fallback (pos_floor_sync), same rules as the room server.
  const bkey = 'a1b2c3d4e5f60718';
  const bid = 'WB-' + bkey.slice(0, 12).toUpperCase();
  const fsync = ops => call({ op: 'pos_floor_sync', resort: 'LAUNA', ops }, { key: KEY_TILL_ONLY });
  let f = await fsync([{ opId: 'p6-b1', type: 'band_issue', tableId: bid, bandKey: bkey, label: 'Maya', limitUsd: 80, code: 'WB-A1B2' }]);
  const band = () => (f.json.tables || {})[bid] || {};
  const reasons = () => (f.json.refused || []).map(r => r.opId + ':' + r.reason).join(',');
  ok('a band is issued as an open tab (fallback path)', f.status === 200 && band().band && band().band.status === 'active' && band().band.limitUsd === 80
    && band().status === 'occupied' && JSON.stringify(band().band.keys) === JSON.stringify([bkey]), band());
  f = await fsync([{ opId: 'p6-b2', type: 'band_issue', tableId: 'WB-000000000000', bandKey: bkey },
    { opId: 'p6-b3', type: 'upsert_line', tableId: 'WB-0123456789AB', line: { lineId: 'ln-ghost', sku: 'X', qty: 1, price: 1 } }]);
  ok('NEGATIVE: a band id that is not its key\'s, and items for a band never issued, are refused',
    reasons() === 'p6-b2:bad-band,p6-b3:band-not-issued' &&
    !(f.json.tables || {})['WB-000000000000'] && !(f.json.tables || {})['WB-0123456789AB'] && !(f.json.appliedOpIds || []).includes('p6-b3'), f.json.appliedOpIds);
  f = await fsync([{ opId: 'p6-b4', type: 'upsert_line', tableId: bid, line: { lineId: 'ln-p6-1', sku: 'LAU-P6-SPRITZ', name: 'Pool Spritz', qty: 2, price: 12, outlet: 'Pool Bar' } }]);
  ok('items charged to the band keep the outlet they were rung at', (band().lines || []).find(l => l.lineId === 'ln-p6-1')?.outlet === 'Pool Bar', band().lines);
  f = await fsync([{ opId: 'p6-b5', type: 'band_block', tableId: bid, blocked: true, actorName: 'Sup' },
    { opId: 'p6-b6', type: 'upsert_line', tableId: bid, line: { lineId: 'ln-p6-2', sku: 'LAU-P6-SPRITZ', qty: 1, price: 12 } }]);
  ok('a blocked charge alone is refused in the live room format, with no extra payload',
    band().band.status === 'blocked' && !(band().lines || []).some(l => l.lineId === 'ln-p6-2')
    && JSON.stringify(f.json.refused) === JSON.stringify([{ opId: 'p6-b6', type: 'upsert_line', tableId: bid, reqId: '', reason: 'band-blocked' }]), f.json.refused);
  f = await fsync([{ opId: 'p6-b5b', type: 'upsert_line', tableId: bid, line: { lineId: 'ln-p6-1', sku: 'LAU-P6-SPRITZ', name: 'Pool Spritz', qty: 1, price: 12, rev: 2, outlet: 'Pool Bar' } },
    { opId: 'p6-b5c', type: 'upsert_line', tableId: bid, line: { lineId: 'ln-p6-1', sku: 'LAU-P6-SPRITZ', name: 'Pool Spritz', qty: 3, price: 12, rev: 3 } }]);
  ok('a blocked band\'s existing line may still be reduced, never raised', (band().lines || []).find(l => l.lineId === 'ln-p6-1')?.qty === 1
    && (f.json.appliedOpIds || []).includes('p6-b5b') && !(f.json.appliedOpIds || []).includes('p6-b5c')
    && reasons() === 'p6-b5c:band-blocked', f.json.refused);
  f = await fsync([{ opId: 'p6-in-use', type: 'band_issue', tableId: bid, bandKey: bkey },
    { opId: 'p6-clash', type: 'band_issue', tableId: 'WB-000000000001', bandKeys: ['0000000000012345', bkey] }]);
  ok('reissue and serial collisions give distinct notices', reasons() === 'p6-in-use:band-in-use,p6-clash:serial-on-open-band', f.json.refused);
  f = await fsync([{ opId: 'p6-b7', type: 'close_table', tableId: bid, saleId: 'sale-p6-band' }, { opId: 'p6-b8', type: 'guest_ack', reqId: 'gr-x', status: 'accepted' }]);
  ok('settling a band in full closes it; a guest request answer is taken (and changes nothing here)',
    band().band.status === 'closed' && !(band().lines || []).length && (f.json.appliedOpIds || []).includes('p6-b8'), { band: band(), applied: f.json.appliedOpIds });
  // A settled band leaves the room two hours later (the next op that changes something prunes it).
  const roomDoc = () => JSON.parse(d1.rows("SELECT payload_json FROM edge_kv_store WHERE doc_key = 'pos_floor_room:launa'")[0].payload_json);
  f = await fsync([{ opId: 'p6-b4', type: 'upsert_line', tableId: bid },
    { opId: 'p6-late', type: 'upsert_line', tableId: bid, line: { lineId: 'late', qty: 1, price: 1 } },
    { opId: 'p6-update', type: 'band_update', tableId: bid, label: 'Late' }]);
  ok('settled band refuses new charges and updates, never a replay of an applied charge',
    reasons() === 'p6-late:band-settled,p6-update:band-not-open' && !(band().lines || []).length && f.json.appliedOpIds.includes('p6-b4'), f.json.refused);
  f = await fsync([]);
  ok('refusals belong only to the sending request', f.json.refused?.length === 0 && !('refused' in roomDoc()) && !('refused' in f.json.state), f.json.refused);
  const aged = roomDoc();
  aged.tables[bid].band.closedAt = new Date(Date.now() - 3 * 3600000).toISOString();
  d1.db.prepare("UPDATE edge_kv_store SET payload_json = ? WHERE doc_key = 'pos_floor_room:launa'").run(JSON.stringify(aged));
  f = await fsync([{ opId: 'p6-b9', type: 'set_status', tableId: 'FLR-LAUNA-P6R', status: 'reserved' }]);
  ok('a band settled over two hours ago leaves the room', !(f.json.tables || {})[bid] && !roomDoc().tables[bid], Object.keys(f.json.tables || {}).filter(k => /^WB-/.test(k)));

  // A band sale settled at the gate: each line's stock leaves the outlet where it was rung.
  const bandSale = Object.assign(sale('sale-p6-band'), {
    outlet: 'Gate Desk', day: DAY, num: `LAUNA-${DAY_TAG}-B1`, userId: 'u-p6', userName: 'Gate', rev: 1,
    lines: [{ sku: 'LAU-P6-SPRITZ', name: 'Pool Spritz', category: 'Bar', cur: 'USD', qty: 2, price: 12, outlet: 'P6 Pool Bar' },
            { sku: 'LAU-P6-KIDS', name: 'Kids Pass', category: 'Entrance', cur: 'USD', qty: 1, price: 10 }],
    totalUSD: 34, totalLBP: 34 * 90000, netUSD: 34, netLBP: 0, tender: { usd: 34, lbp: 0, changeUSD: 0, changeLBP: 0 }
  });
  const sb = await call({ op: 'pos_sales', site: 'LAUNA', sales: [bandSale] }, { key: KEY_TILL_ONLY });
  const deplOf = outlet => d1.rows("SELECT payload_json FROM industry_custom_rows WHERE bucket = 'hsp_inv_depletion' AND row_id LIKE ?", `HSP-DEPL-POS-LAUNA-${DAY_TAG}-%`)
    .map(rw => JSON.parse(rw.payload_json)).find(o => o.outlet === outlet) || null;
  const pool = deplOf('P6 Pool Bar');
  ok('a band sale settled at the gate depletes each line at the outlet it was rung (Pool Bar), the rest at the gate',
    sb.status === 200 && pool && pool.lines.some(l => l.sku === 'LAU-P6-SPRITZ' && l.qty === 2) && pool.sales_count === 0
    && !(deplOf('Gate Desk')?.lines || []).some(l => l.sku === 'LAU-P6-SPRITZ'), { pool, gate: deplOf('Gate Desk') });
  const bad = await call({ op: 'pos_sales', site: 'LAUNA', sales: [Object.assign({}, bandSale, { id: 'sale-p6-bad1', lines: [Object.assign({}, bandSale.lines[0], { outlet: { x: 1 } })] }),
    Object.assign({}, bandSale, { id: 'sale-p6-bad2', lines: [Object.assign({}, bandSale.lines[0], { outlet: 'x'.repeat(61) })] })] }, { key: KEY_TILL_ONLY });
  ok('NEGATIVE: a line outlet that is not short plain text is refused', bad.status === 200 && (bad.json.rejected || []).length === 2
    && bad.json.rejected.every(x => x.reason === 'bad-lines'), bad.json);
}

console.log('Phase 5 idea #2: a plain Supervisor posts or dismisses a count waiting to post, and nothing else');
{
  const nowS = new Date().toISOString();
  const putRowS = (bucket, id, obj, voided = 0) => d1.db.prepare(
    "INSERT OR REPLACE INTO industry_custom_rows (bucket, row_id, company, rev, voided, updated_at, payload_json) VALUES (?, ?, ?, 1, ?, ?, ?)"
  ).run(bucket, id, obj.company || 'La Una', voided, nowS, JSON.stringify(Object.assign({ id }, obj, voided ? { voided: true } : {})));
  const PSUP = { id: 'u-psup', role: 'Supervisor', email: 'psup@example.test', full_name: 'Plain Supervisor', companies: 'La Una' };
  const cnt = (id, store, extra = {}) => Object.assign({ company: 'La Una', date: DAY, store, count_point: 'close', counted_by: 'Bar', source: 'app', blind: true,
    lines: [{ sku: 'GIN-700', full: 2, partials: [0.5] }, { sku: 'LIME', full: 1, partials: [] }] }, extra);
  putRowS('hsp_inv_counts', 'CNT-LAU-SUP01', cnt('CNT-LAU-SUP01', 'Pool Bar'));
  putRowS('hsp_inv_counts', 'CNT-LAU-SUP02', cnt('CNT-LAU-SUP02', 'Main Store'));
  putRowS('hsp_inv_counts', 'CNT-LAU-SUP03', cnt('CNT-LAU-SUP03', 'Pool Bar'));
  putRowS('hsp_inv_counts', 'CNT-LAU-SUP05', cnt('CNT-LAU-SUP05', 'Pool Bar'), 1);
  const store = async (session, rows) => {
    const body = { industryCustomRows: { hsp_inv_moves: rows }, industryRowEdits: {} };
    const req = new Request('https://example.test/app/api/industry_domain_store', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ISABI-Shell': DEPLOYED_SHELL_VER }, body: JSON.stringify(body) });
    const res = await handleIndustryDomainStore(req, env, session, body);
    return { status: res.status, json: await res.json() };
  };
  const mv = id => d1.rows("SELECT voided, payload_json FROM industry_custom_rows WHERE bucket = 'hsp_inv_moves' AND row_id = ?", id).map(r => Object.assign({ rowVoided: r.voided }, JSON.parse(r.payload_json)))[0] || null;
  const mvStored = id => { const o = mv(id); if (o) delete o.rowVoided; return o; };
  const ref = (tag, hex, day = DAY) => `MOV-LAU-${tag}-${day.replace(/-/g, '')}-${hex}`;
  const adj = (over = {}) => Object.assign({ id: ref('ADJ', '5A5A0001'), company: 'La Una', date: DAY, kind: 'count_adjust', from_store: 'Pool Bar', to_store: 'Pool Bar',
    count_id: 'CNT-LAU-SUP01', lines: [{ sku: 'GIN-700', qty: -0.4 }], total_usd: 8.6, reason: 'Blind count CNT-LAU-SUP01 posted', notes: '1 item(s)', rev: 1 }, over);
  const bad = {
    'another store': adj({ from_store: 'Main Store', to_store: 'Main Store' }),
    'another date on the row': adj({ date: DAY_PREV }),
    'a ref dated another day': adj({ id: ref('ADJ', '5A5A0001', DAY_PREV) }),
    'a SKU the count does not hold': adj({ lines: [{ sku: 'TONIC-200', qty: -1 }] }),
    'the same SKU twice': adj({ lines: [{ sku: 'GIN-700', qty: -0.2 }, { sku: 'gin-700', qty: -0.2 }] }),
    'a line with a cost': adj({ lines: [{ sku: 'GIN-700', qty: -0.4, unit_cost_usd: 900 }] }),
    'a zero quantity': adj({ lines: [{ sku: 'GIN-700', qty: 0 }] }),
    'a text quantity': adj({ lines: [{ sku: 'GIN-700', qty: '-0.4' }] }),
    'no lines': adj({ lines: [] }),
    'a lowercase ref': adj({ id: ref('ADJ', '5A5A0001').toLowerCase() }),
    'an adjustment ref on a dismissal': adj({ kind: 'count_dismiss', lines: [] }),
    'a voided row': adj({ voided: true, void_reason: 'x' }),
    'an unknown count': adj({ count_id: 'CNT-LAU-NOPE' }),
    'a voided count': adj({ count_id: 'CNT-LAU-SUP05' }),
    'a dismissal with lines': adj({ id: ref('DIS', '5A5A0009'), kind: 'count_dismiss', lines: [{ sku: 'GIN-700', qty: -1 }] }),
    'opening stock': { id: 'MOV-LAU-OPEN-SUP1', company: 'La Una', date: DAY, kind: 'opening', to_store: 'Main Store', lines: [{ sku: 'GIN-700', qty: 50, unit_cost_usd: 20 }], rev: 1 },
    'a goods received note': { id: 'MOV-LAU-GRN-SUP1', company: 'La Una', date: DAY, kind: 'grn', to_store: 'Main Store', lines: [{ sku: 'GIN-700', qty: 5, unit_cost_usd: 20 }], rev: 1 }
  };
  bad['a schedule-voided row'] = adj({ _scheduleVoided: true });
  const badRes = {};
  for (const [label, row] of Object.entries(bad)) badRes[label] = { status: (await store(PSUP, [row])).status, stored: Boolean(mv(row.id)) };
  // The bucket named in another case or with spaces: the row would be stored where nothing reads it.
  for (const bk of ['HSP_INV_MOVES', ' hsp_inv_moves']) {
    const body = { industryCustomRows: { [bk]: [adj()] }, industryRowEdits: {} };
    const req = new Request('https://example.test/app/api/industry_domain_store', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ISABI-Shell': DEPLOYED_SHELL_VER }, body: JSON.stringify(body) });
    const res = await handleIndustryDomainStore(req, env, PSUP, body);
    badRes[`bucket "${bk}"`] = { status: res.status, stored: d1.rows('SELECT COUNT(*) n FROM industry_custom_rows WHERE row_id = ?', adj().id)[0].n > 0 };
  }
  ok('NEGATIVE: a plain Supervisor cannot create a stock movement unless it is exactly the Post Variance / Dismiss row of a live count waiting to post',
    Object.values(badRes).every(x => x.status === 403 && !x.stored), badRes);

  const p1 = await store(PSUP, [adj()]);
  const p2 = await store(PSUP, [adj({ id: ref('ADJ', '5A5A0002') })]);
  const p3 = await store(PSUP, [adj({ id: ref('DIS', '5A5A0003'), kind: 'count_dismiss', lines: [] })]);
  ok('idea #2: a plain Supervisor posts a count variance (200, stored as sent); the count is then closed to a second post or a dismissal',
    p1.status === 200 && mv(adj().id)?.kind === 'count_adjust' && mv(adj().id)?.lines[0].qty === -0.4
    && p2.status === 403 && !mv(ref('ADJ', '5A5A0002')) && p3.status === 403 && !mv(ref('DIS', '5A5A0003')), { p1, p2, p3 });

  const dis2 = { id: ref('DIS', '5A5A0021'), company: 'La Una', date: DAY, kind: 'count_dismiss', from_store: 'Main Store', to_store: 'Main Store', count_id: 'CNT-LAU-SUP02', lines: [], total_usd: 0, rev: 1 };
  const adj2 = Object.assign({}, dis2, { id: ref('ADJ', '5A5A0022'), kind: 'count_adjust', lines: [{ sku: 'LIME', qty: 0.5 }] });
  const q1 = await store(PSUP, [dis2, adj2]);
  const q2 = await store(PSUP, [dis2]);
  ok('idea #2: one request cannot close the same count twice (refused whole); a plain Supervisor dismisses a count on its own',
    q1.status === 403 && q2.status === 200 && mv(dis2.id)?.kind === 'count_dismiss' && !mv(adj2.id), { q1, q2 });

  // The plain Supervisor voids the posted adjustment (a missing receipt was found) and posts the count again.
  const v1 = await store(PSUP, [Object.assign({}, mvStored(adj().id), { voided: true, void_reason: 'Missing goods received', rev: 2 })]);
  const p4 = await store(PSUP, [adj({ id: ref('ADJ', '5A5A0004'), lines: [{ sku: 'GIN-700', qty: -0.1 }] })]);
  ok('idea #2: a plain Supervisor voids the adjustment, and the reopened count can be posted again under a new ref',
    v1.status === 200 && Number(mv(adj().id)?.rowVoided) === 1 && p4.status === 200 && mv(ref('ADJ', '5A5A0004'))?.lines[0].qty === -0.1, { v1, p4 });
  const e1 = await store(PSUP, [Object.assign({}, mvStored(ref('ADJ', '5A5A0004')), { lines: [{ sku: 'GIN-700', qty: -5 }], rev: 2 })]);
  ok('NEGATIVE: a plain Supervisor cannot change a posted adjustment (only void it)', e1.status === 403 && mv(ref('ADJ', '5A5A0004'))?.lines[0].qty === -0.1, e1);

  // Sync: the same exception holds on the stored-document path; anything else a plain Supervisor adds is dropped.
  const syncBody = { op: 'patch', doc: 'mfg_web_store', patch: { mfg_web_store: { minShellVer: DEPLOYED_SHELL_VER, industryCustomRows: { hsp_inv_moves: [
    adj({ id: ref('ADJ', '5A5A0031'), count_id: 'CNT-LAU-SUP03' }),
    { id: 'MOV-LAU-OPEN-SUP2', company: 'La Una', date: DAY, kind: 'opening', to_store: 'Main Store', lines: [{ sku: 'GIN-700', qty: 50, unit_cost_usd: 20 }], rev: 1 },
    { id: 'MOV-LAU-GRN-SUP2', company: 'La Una', date: DAY, kind: 'grn', to_store: 'Main Store', lines: [{ sku: 'GIN-700', qty: 5, unit_cost_usd: 20 }], rev: 1 },
    adj({ id: ref('ADJ', '5A5A0032'), count_id: 'CNT-LAU-SUP03' })
  ] } } } };
  const sReq = new Request('https://example.test/app/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ISABI-Shell': DEPLOYED_SHELL_VER }, body: JSON.stringify(syncBody) });
  const sRes = await handleSync(sReq, env, PSUP, syncBody, {});
  const kvMoves = (JSON.parse(d1.rows("SELECT payload_json FROM edge_kv_store WHERE doc_key='mfg_web_store'")[0]?.payload_json || '{}').industryCustomRows || {}).hsp_inv_moves || [];
  const inDoc = id => kvMoves.some(x => x && x.id === id);
  ok('idea #2: on sync a plain Supervisor\'s Post Variance row is kept; opening stock, a receipt and a second close of the same count are dropped',
    sRes.status === 200 && inDoc(ref('ADJ', '5A5A0031')) && !inDoc('MOV-LAU-OPEN-SUP2') && !inDoc('MOV-LAU-GRN-SUP2') && !inDoc(ref('ADJ', '5A5A0032')),
    { status: sRes.status, ids: kvMoves.map(x => x && x.id).filter(x => /SUP|5A5A/.test(String(x))) });
}

console.log('Opening stock is the Owner\'s and Supervisor + Entry\'s alone; a row\'s own bucket tag is not an edit');
{
  const nowT = new Date().toISOString();
  const putRowT = (bucket, id, obj, voided = 0) => d1.db.prepare(
    "INSERT OR REPLACE INTO industry_custom_rows (bucket, row_id, company, rev, voided, updated_at, payload_json) VALUES (?, ?, ?, 1, ?, ?, ?)"
  ).run(bucket, id, obj.company || 'La Una', voided, nowT, JSON.stringify(Object.assign({ id }, obj, voided ? { voided: true } : {})));
  const putEditT = (ek, obj) => d1.db.prepare(
    "INSERT OR REPLACE INTO industry_row_edits (edit_key, rev, voided, updated_at, payload_json) VALUES (?, 1, ?, ?, ?)"
  ).run(ek, obj.voided ? 1 : 0, nowT, JSON.stringify(obj));
  const PSUP = { id: 'u-psup', role: 'Supervisor', email: 'psup@example.test', full_name: 'Plain Supervisor', companies: 'La Una' };
  const SUPE = { id: 'u-supe', role: 'Supervisor + Entry', email: 'supe@example.test', full_name: 'Supervisor Entry', companies: 'La Una' };
  const ENTRY = { id: 'u-ent3', role: 'Entry', email: 'ent3@example.test', full_name: 'Entry Seat', companies: 'La Una' };
  const post = async (session, body) => {
    const full = Object.assign({ industryCustomRows: {}, industryRowEdits: {} }, body);
    const req = new Request('https://example.test/app/api/industry_domain_store', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ISABI-Shell': DEPLOYED_SHELL_VER }, body: JSON.stringify(full) });
    const res = await handleIndustryDomainStore(req, env, session, full);
    return { status: res.status, json: await res.json() };
  };
  const rowOf = (bucket, id) => d1.rows('SELECT voided, payload_json FROM industry_custom_rows WHERE bucket = ? AND row_id = ?', bucket, id)
    .map(r => ({ rowVoided: Number(r.voided || 0), raw: r.payload_json, obj: JSON.parse(r.payload_json) }))[0] || null;
  const editOf = ek => d1.rows('SELECT voided, payload_json FROM industry_row_edits WHERE edit_key = ?', ek)[0] || null;
  const OPENING_MSG = 'Owner or Supervisor + Entry permission required to set, change or void opening stock.';
  const opening = id => ({ id, company: 'La Una', date: DAY_PREV, kind: 'opening', to_store: 'Main Store', lines: [{ sku: 'GIN-700', qty: 12, unit_cost_usd: 21 }], rev: 1 });
  const grn = id => ({ id, company: 'La Una', date: DAY, kind: 'grn', to_store: 'Main Store', supplier: 'Cellar Imports', lines: [{ sku: 'GIN-700', qty: 6, unit_cost_usd: 20 }], rev: 1 });
  for (const id of ['MOV-LAU-OPEN-G3A', 'MOV-LAU-OPEN-G3B', 'MOV-LAU-OPEN-G3C']) putRowT('hsp_inv_moves', id, opening(id));
  for (const id of ['MOV-LAU-GRN-G3A', 'MOV-LAU-GRN-G3B']) putRowT('hsp_inv_moves', id, grn(id));
  const openA = opening('MOV-LAU-OPEN-G3A');
  const refused = {
    'a void of the row': await post(PSUP, { industryCustomRows: { hsp_inv_moves: [Object.assign({}, openA, { voided: true, void_reason: 'Wrong figure', rev: 2 })] } }),
    'a purge of the row': await post(PSUP, { purgedRows: [{ bucket: 'hsp_inv_moves', id: openA.id }] }),
    'a void edit on its workflow key': await post(PSUP, { industryRowEdits: { [`WF::hsp_inv_moves::${openA.id}`]: { company: 'La Una', voided: true, rev: 1 } } }),
    'a void edit keyed in lowercase': await post(PSUP, { industryRowEdits: { [`WF::hsp_inv_moves::${openA.id.toLowerCase()}`]: { company: 'La Una', voided: true, rev: 1 } } }),
    'a void edit naming it by primaryId and snapshot': await post(PSUP, { industryRowEdits: { 'Hospitality & Resorts::Stock Movements::JUNK-G3': { company: 'La Una', primaryId: openA.id, voided: true, void_snapshot: { domainTblKey: 'hsp_inv_moves' }, rev: 1 } } })
  };
  // A list primaryId never reaches the guard: the domain store drops such an edit as server-owned (stored nowhere).
  const listPid = await post(PSUP, { industryRowEdits: { 'WF::hsp_inv_moves::JUNK-G3B': { company: 'La Una', primaryId: [openA.id], voided: true, rev: 1 } } });
  const openANow = rowOf('hsp_inv_moves', openA.id);
  ok('NEGATIVE: a plain Supervisor cannot void, purge or void-by-edit an opening stock movement (403 naming the rule; row and edits untouched)',
    Object.values(refused).every(x => x.status === 403 && x.json.error === OPENING_MSG) && listPid.status === 200
    && openANow && openANow.rowVoided === 0 && !openANow.obj.voided
    && d1.rows("SELECT COUNT(*) n FROM industry_row_edits WHERE edit_key LIKE '%G3%' OR edit_key LIKE '%g3%'")[0].n === 0,
    { refused: Object.fromEntries(Object.entries(refused).map(([k, v]) => [k, [v.status, v.json.error]])), listPid, openANow });

  const ctl1 = await post(PSUP, { industryCustomRows: { hsp_inv_moves: [Object.assign({ _customBucket: 'hsp_inv_moves', voided: false }, openA)] } });
  const ctl2 = await post(PSUP, { industryCustomRows: { hsp_inv_moves: [Object.assign({}, grn('MOV-LAU-GRN-G3A'), { voided: true, void_reason: 'Entered twice', rev: 2 })] } });
  const ctl3 = await post(PSUP, { industryRowEdits: { 'WF::hsp_inv_moves::MOV-LAU-GRN-G3B': { company: 'La Una', voided: true, void_reason: 'Entered twice', rev: 1 } } });
  ok('a plain Supervisor still resends an opening movement unchanged, and still voids an ordinary receipt by row or by edit (controls)',
    ctl1.status === 200 && rowOf('hsp_inv_moves', openA.id).raw === openANow.raw && ctl2.status === 200 && rowOf('hsp_inv_moves', 'MOV-LAU-GRN-G3A').rowVoided === 1
    && ctl3.status === 200 && Boolean(editOf('WF::hsp_inv_moves::MOV-LAU-GRN-G3B')), { ctl1, ctl2, ctl3 });

  const se1 = await post(SUPE, { industryCustomRows: { hsp_inv_moves: [Object.assign({}, opening('MOV-LAU-OPEN-G3B'), { voided: true, void_reason: 'Counted again', rev: 2 })] } });
  const se2 = await post(SUPE, { industryRowEdits: { 'WF::hsp_inv_moves::MOV-LAU-OPEN-G3C': { company: 'La Una', voided: true, void_reason: 'Counted again', rev: 1 } } });
  const en1 = await post(ENTRY, { industryRowEdits: { [`WF::hsp_inv_moves::${openA.id}`]: { company: 'La Una', voided: true, rev: 1 } } });
  ok('a Supervisor + Entry seat voids opening stock by row and by edit; an Entry seat is refused as before, under the wider message',
    se1.status === 200 && rowOf('hsp_inv_moves', 'MOV-LAU-OPEN-G3B').rowVoided === 1 && se2.status === 200 && Boolean(editOf('WF::hsp_inv_moves::MOV-LAU-OPEN-G3C'))
    && en1.status === 403 && /post a count, dismiss a count or set opening stock/.test(en1.json.error), { se1, se2, en1 });

  // The void edit Supervisor + Entry just stored: a plain Supervisor can neither purge it nor overwrite it live.
  const un1 = await post(PSUP, { purgedEditKeys: ['WF::hsp_inv_moves::MOV-LAU-OPEN-G3C'] });
  const un2 = await post(PSUP, { industryRowEdits: { 'WF::hsp_inv_moves::MOV-LAU-OPEN-G3C': { company: 'La Una', voided: false, rev: 5 } } });
  const un3 = await post(PSUP, { industryCustomRows: { hsp_inv_moves: [Object.assign({}, opening('MOV-LAU-OPEN-G3B'), { rev: 5 })] } });
  ok('NEGATIVE: a plain Supervisor cannot bring voided opening stock back (purge of the void edit, an un-void edit, an un-void of the row)',
    [un1, un2, un3].every(x => x.status === 403 && x.json.error === OPENING_MSG) && Number(editOf('WF::hsp_inv_moves::MOV-LAU-OPEN-G3C')?.voided) === 1
    && rowOf('hsp_inv_moves', 'MOV-LAU-OPEN-G3B').rowVoided === 1, { un1, un2, un3 });

  // Sync (stored-document path): the void of an opening movement and a void edit on it are dropped, the stored row stands.
  const syncAs = async (session, patchDoc) => {
    const body = { op: 'patch', doc: 'mfg_web_store', patch: { mfg_web_store: Object.assign({ minShellVer: DEPLOYED_SHELL_VER }, patchDoc) } };
    const req = new Request('https://example.test/app/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ISABI-Shell': DEPLOYED_SHELL_VER }, body: JSON.stringify(body) });
    const res = await handleSync(req, env, session, body, {});
    const doc = JSON.parse(d1.rows("SELECT payload_json FROM edge_kv_store WHERE doc_key='mfg_web_store'")[0]?.payload_json || '{}');
    return { status: res.status, doc, moves: (doc.industryCustomRows || {}).hsp_inv_moves || [], edits: doc.industryRowEdits || {} };
  };
  const sy1 = await syncAs(PSUP, {
    industryCustomRows: { hsp_inv_moves: [Object.assign({}, openA, { voided: true, void_reason: 'Wrong figure', rev: 3 })] },
    industryRowEdits: { [`WF::hsp_inv_moves::${openA.id}`]: { company: 'La Una', voided: true, rev: 1 } }
  });
  const syOpen = sy1.moves.find(x => x && x.id === openA.id);
  ok('NEGATIVE: on sync a plain Supervisor\'s void of an opening movement and void edit on it are dropped',
    sy1.status === 200 && (!syOpen || !syOpen.voided) && !sy1.edits[`WF::hsp_inv_moves::${openA.id}`] && rowOf('hsp_inv_moves', openA.id).rowVoided === 0,
    { status: sy1.status, syOpen, edit: sy1.edits[`WF::hsp_inv_moves::${openA.id}`] });

  // ---- A row's own bucket tag is bookkeeping (all industries): stored rows written without it ----
  putRowT('hsp_inv_moves', 'MOV-LAU-GRN-TAG1', grn('MOV-LAU-GRN-TAG1'));
  putRowT('hsp_inv_moves', 'MOV-LAU-GRN-TAG2', grn('MOV-LAU-GRN-TAG2'));
  putRowT('hsp_inv_moves', 'MOV-LAU-GRN-TAG3', grn('MOV-LAU-GRN-TAG3'));
  putRowT('hsp_menu', 'MNU-LAU-TAG1', { sku: 'LAU-TAG1', company: 'La Una', item: 'Tag Test', category: 'Bar', stock_mode: 'non_stock', price_ttc: 5 });
  const seen = (bucket, id, over = {}) => Object.assign({ _customBucket: bucket, voided: false, updated_at: nowT }, rowOf(bucket, id).obj, over);
  const tagRaw = rowOf('hsp_inv_moves', 'MOV-LAU-GRN-TAG1').raw;
  const t1 = await post(PSUP, { industryCustomRows: { hsp_inv_moves: [seen('hsp_inv_moves', 'MOV-LAU-GRN-TAG1'), seen('hsp_inv_moves', 'MOV-LAU-GRN-TAG2')], hsp_menu: [seen('hsp_menu', 'MNU-LAU-TAG1')] } });
  const t1e = await post(ENTRY, { industryCustomRows: { hsp_inv_moves: [seen('hsp_inv_moves', 'MOV-LAU-GRN-TAG1')], hsp_menu: [seen('hsp_menu', 'MNU-LAU-TAG1')] } });
  ok('a seat that cannot edit rows saves its copy of rows stored without the bucket tag (200, nothing rewritten)',
    t1.status === 200 && t1e.status === 200 && rowOf('hsp_inv_moves', 'MOV-LAU-GRN-TAG1').raw === tagRaw && !('_customBucket' in rowOf('hsp_menu', 'MNU-LAU-TAG1').obj), { t1, t1e });
  const t2 = await post(PSUP, { industryCustomRows: { hsp_inv_moves: [seen('hsp_inv_moves', 'MOV-LAU-GRN-TAG1', { _customBucket: 'hsp_menu' })] } });
  const t3 = await post(PSUP, { industryCustomRows: { hsp_inv_moves: [seen('hsp_inv_moves', 'MOV-LAU-GRN-TAG1', { supplier: 'Someone Else' })] } });
  const t4 = await post(PSUP, { industryCustomRows: { hsp_inv_moves: [seen('hsp_inv_moves', 'MOV-LAU-GRN-TAG1', { _customBucket: ['hsp_inv_moves'] })] } });
  ok('NEGATIVE: another bucket\'s name in the tag, a list in the tag, or a real field change beside the tag is still an edit (403, row untouched)',
    [t2, t3, t4].every(x => x.status === 403) && rowOf('hsp_inv_moves', 'MOV-LAU-GRN-TAG1').raw === tagRaw, { t2, t3, t4 });
  const t5 = await post(PSUP, { industryCustomRows: { hsp_inv_moves: [seen('hsp_inv_moves', 'MOV-LAU-GRN-TAG2', { voided: true, void_reason: 'Entered twice', rev: 2 })] } });
  const tag2 = rowOf('hsp_inv_moves', 'MOV-LAU-GRN-TAG2');
  ok('a void-only seat voids a row stored without the tag (the void is kept, the row\'s figures stay as stored)',
    t5.status === 200 && tag2.rowVoided === 1 && tag2.obj.supplier === 'Cellar Imports' && tag2.obj.lines[0].qty === 6, { t5, tag2 });
  const sy2 = await syncAs(PSUP, { industryCustomRows: { hsp_inv_moves: [seen('hsp_inv_moves', 'MOV-LAU-GRN-TAG3', { voided: true, void_reason: 'Entered twice', rev: 2 })] } });
  const syTag3 = sy2.moves.find(x => x && x.id === 'MOV-LAU-GRN-TAG3');
  ok('on sync the same void of a row stored without the tag is kept instead of being dropped unseen',
    sy2.status === 200 && Boolean(syTag3 && syTag3.voided) && syTag3.supplier === 'Cellar Imports', { status: sy2.status, syTag3 });

  // ---- Red-team round 1 ----
  // An out-of-date copy is skipped, not refused: Supervisor + Entry voided MOV-LAU-OPEN-G3B (rev 2); the plain
  // Supervisor's device still holds it live at rev 1 and saves it beside a void of a receipt.
  putRowT('hsp_inv_moves', 'MOV-LAU-GRN-G3C', grn('MOV-LAU-GRN-G3C'));
  const st1 = await post(PSUP, { industryCustomRows: { hsp_inv_moves: [
    Object.assign({ _customBucket: 'hsp_inv_moves', voided: false }, opening('MOV-LAU-OPEN-G3B')),
    Object.assign({}, grn('MOV-LAU-GRN-G3C'), { voided: true, void_reason: 'Entered twice', rev: 2 })
  ] } });
  ok('a plain Supervisor holding an out-of-date live copy of voided opening stock still saves (the copy is skipped, the stored void stands)',
    st1.status === 200 && rowOf('hsp_inv_moves', 'MOV-LAU-OPEN-G3B').rowVoided === 1 && rowOf('hsp_inv_moves', 'MOV-LAU-GRN-G3C').rowVoided === 1, st1);
  const g3bNow = rowOf('hsp_inv_moves', 'MOV-LAU-OPEN-G3B');
  const vr1 = await post(PSUP, { industryCustomRows: { hsp_inv_moves: [Object.assign({}, g3bNow.obj, { void_reason: 'Rewritten by another seat', rev: 9 })] } });
  ok('NEGATIVE: a plain Supervisor cannot rewrite the reason on a void of opening stock',
    vr1.status === 403 && vr1.json.error === OPENING_MSG && rowOf('hsp_inv_moves', 'MOV-LAU-OPEN-G3B').obj.void_reason === 'Counted again', { vr1, reason: g3bNow.obj.void_reason });

  // A void date or a schedule void hides a row in the Command Center exactly as `voided` does. A Supervisor
  // given Words Only editing (may edit text) cannot hide opening stock that way, by save or by sync; an Entry
  // seat cannot hide a posted count adjustment that way either.
  const WSUP = { id: 'u-wsup', role: 'Supervisor', custom_perms: { rights: { modify_text: true } }, email: 'wsup@example.test', full_name: 'Words Supervisor', companies: 'La Una' };
  const openARaw = rowOf('hsp_inv_moves', openA.id).raw;
  const hv1 = await post(WSUP, { industryCustomRows: { hsp_inv_moves: [Object.assign({}, openA, { _scheduleVoided: true, rev: 4 })] } });
  const hv2 = await post(WSUP, { industryCustomRows: { hsp_inv_moves: [Object.assign({}, openA, { voided_at: nowT, rev: 4 })] } });
  const hv3 = await post(PSUP, { industryCustomRows: { hsp_inv_moves: [Object.assign({}, openA, { _scheduleVoided: true, rev: 4 })] } });
  const liveAdj = d1.rows("SELECT payload_json FROM industry_custom_rows WHERE bucket = 'hsp_inv_moves' AND voided = 0 AND json_extract(payload_json, '$.kind') = 'count_adjust' AND json_extract(payload_json, '$.company') = 'La Una' LIMIT 1").map(r => JSON.parse(r.payload_json))[0];
  const hv4 = liveAdj ? await post(ENTRY, { industryCustomRows: { hsp_inv_moves: [Object.assign({}, liveAdj, { _scheduleVoided: true, rev: Number(liveAdj.rev || 1) + 3 })] } }) : null;
  const hv5 = liveAdj ? await post(ENTRY, { industryCustomRows: { hsp_inv_moves: [Object.assign({}, liveAdj, { voided_at: nowT, notes: 'hidden', rev: Number(liveAdj.rev || 1) + 3 })] } }) : null;
  ok('NEGATIVE: opening stock cannot be hidden with a schedule void or a void date (Words Only Supervisor, plain Supervisor); nor a posted adjustment by an Entry seat',
    hv1.status === 403 && hv1.json.error === OPENING_MSG && hv2.status !== 500 && hv3.status === 403 && rowOf('hsp_inv_moves', openA.id).raw === openARaw
    && Boolean(liveAdj) && hv4.status === 403 && hv5.status === 403 && !rowOf('hsp_inv_moves', liveAdj.id).obj._scheduleVoided && !rowOf('hsp_inv_moves', liveAdj.id).obj.voided_at,
    { hv1, hv2, hv3, hv4, hv5, liveAdj: liveAdj && liveAdj.id });
  const sy3 = await syncAs(WSUP, { industryCustomRows: { hsp_inv_moves: [Object.assign({}, openA, { voided_at: nowT, rev: 4 })] } });
  const sy4 = await syncAs(WSUP, { industryCustomRows: { hsp_inv_moves: [Object.assign({}, openA, { _scheduleVoided: true, rev: 5 })] } });
  const syOpen4 = sy4.moves.find(x => x && x.id === openA.id);
  ok('NEGATIVE: on sync a Words Only Supervisor\'s void date or schedule void on opening stock is dropped (document and D1 keep the stored row)',
    sy3.status === 200 && sy4.status === 200 && (!syOpen4 || (!syOpen4.voided_at && !syOpen4._scheduleVoided && !syOpen4.voided))
    && !(sy3.moves.find(x => x && x.id === openA.id) || {}).voided_at && rowOf('hsp_inv_moves', openA.id).raw === openARaw, { s3: sy3.status, s4: sy4.status, syOpen4 });

  // A sync that sends the rows, the edits or the records as null (present, but not an object) must leave the
  // stored copy standing: read as missing, never as "delete everything this seat can see".
  const snap = () => {
    const doc = JSON.parse(d1.rows("SELECT payload_json FROM edge_kv_store WHERE doc_key='mfg_web_store'")[0]?.payload_json || '{}');
    // Each stored row and edit by id and void state (a sync may re-stamp a row's bookkeeping, never drop or void one).
    const idsOf = map => (map && typeof map === 'object') ? JSON.stringify(Object.keys(map).sort().map(bk => [bk, (Array.isArray(map[bk]) ? map[bk] : [])
      .map(x => `${x && (x.id || x.code)}|${Boolean(x && x.voided)}`).sort()])) : 'null';
    const editsOf = map => (map && typeof map === 'object') ? JSON.stringify(Object.keys(map).sort().map(k => `${k}|${Boolean(map[k] && map[k].voided)}`)) : 'null';
    return {
      docRows: idsOf(doc.industryCustomRows), docEdits: editsOf(doc.industryRowEdits), docRecs: idsOf(doc.customRecords),
      d1Rows: d1.rows('SELECT COUNT(*) n FROM industry_custom_rows')[0].n, d1Edits: d1.rows('SELECT COUNT(*) n FROM industry_row_edits')[0].n,
      d1Moves: d1.rows("SELECT COUNT(*) n FROM industry_custom_rows WHERE bucket = 'hsp_inv_moves'")[0].n
    };
  };
  const before = snap();
  const nu1 = await syncAs(PSUP, { industryCustomRows: null, industryRowEdits: null, customRecords: null });
  const afterPsup = snap();
  const nu2 = await syncAs(SUPE, { industryCustomRows: null, industryRowEdits: null });
  const afterSupe = snap();
  const nu3 = await syncAs(PSUP, { industryCustomRows: 'x', industryRowEdits: 0 });
  const afterText = snap();
  ok('NEGATIVE: a sync sending the rows, edits or records as null (or as text or a number) changes nothing, for a plain Supervisor and for a Supervisor + Entry limited to one resort',
    nu1.status === 200 && nu2.status === 200 && nu3.status === 200 && before.d1Moves > 5 && before.docRows !== 'null'
    && JSON.stringify(afterPsup) === JSON.stringify(before) && JSON.stringify(afterSupe) === JSON.stringify(before) && JSON.stringify(afterText) === JSON.stringify(before),
    { statuses: [nu1.status, nu2.status, nu3.status], before: { d1Rows: before.d1Rows, d1Edits: before.d1Edits, d1Moves: before.d1Moves, docRows: before.docRows.length },
      afterPsup: { d1Rows: afterPsup.d1Rows, d1Edits: afterPsup.d1Edits, d1Moves: afterPsup.d1Moves, docRows: afterPsup.docRows.length },
      afterSupe: { d1Rows: afterSupe.d1Rows, d1Edits: afterSupe.d1Edits, d1Moves: afterSupe.d1Moves, docRows: afterSupe.docRows.length },
      afterText: { d1Rows: afterText.d1Rows, d1Edits: afterText.d1Edits, d1Moves: afterText.d1Moves, docRows: afterText.docRows.length } });

  // ---- Red-team round 2 ----
  // A list in place of a map is read as missing too. (A list passes a bare typeof test, takes the stored tables as
  // properties and is then saved as an empty list: every company's records gone from the document.)
  // The Owner's sync carries the stored rows and edits again (a full-write seat's sync replaces what it sends),
  // plus records of two resorts.
  const curDoc = JSON.parse(d1.rows("SELECT payload_json FROM edge_kv_store WHERE doc_key='mfg_web_store'")[0]?.payload_json || '{}');
  const own1 = await syncAs(OWNER, Object.assign({ industryCustomRows: curDoc.industryCustomRows || {}, industryRowEdits: curDoc.industryRowEdits || {} }, { customRecords: { my_notes: [
    { id: 'NOTE-LAU-1', company: 'La Una', note: 'La Una note', rev: 1 }, { id: 'NOTE-BLA-1', company: 'Blanca', note: 'Blanca note', rev: 1 }] } }));
  const beforeList = snap();
  const lists = { customRecords: [], industryCustomRows: [], industryRowEdits: [] };
  const li1 = await syncAs(PSUP, lists);
  const afterListPsup = snap();
  const li2 = await syncAs(SUPE, lists);
  const afterListSupe = snap();
  const li3 = await syncAs(ENTRY, lists);
  const afterListEntry = snap();
  // A group-wide seat (all companies) skips the company filter: only the role locks stand between its list and the store.
  const GSUP = { id: 'u-gsup', role: 'Supervisor', email: 'gsup@example.test', full_name: 'Group Supervisor', companies: '*' };
  const li4 = await syncAs(GSUP, lists);
  const afterListGroup = snap();
  const li5 = await syncAs(GSUP, { customRecords: null, industryCustomRows: null, industryRowEdits: null });
  const afterNullGroup = snap();
  ok('NEGATIVE: a sync sending the records, rows or edits as a list changes nothing (plain Supervisor, resort-limited Supervisor + Entry, Entry, and a group-wide plain Supervisor, as a list or as null); the stored records stay a map',
    own1.status === 200 && /NOTE-BLA-1/.test(beforeList.docRecs) && /NOTE-LAU-1/.test(beforeList.docRecs) && /MOV-LAU-GRN-TAG3/.test(beforeList.docRows) && beforeList.docEdits !== 'null' && beforeList.docEdits !== '[]'
    && [li1, li2, li3, li4, li5].every(x => x.status === 200 && !Array.isArray(x.doc.customRecords) && !Array.isArray(x.doc.industryCustomRows) && !Array.isArray(x.doc.industryRowEdits))
    && JSON.stringify(afterListGroup) === JSON.stringify(beforeList) && JSON.stringify(afterNullGroup) === JSON.stringify(beforeList)
    && JSON.stringify(afterListPsup) === JSON.stringify(beforeList) && JSON.stringify(afterListSupe) === JSON.stringify(beforeList) && JSON.stringify(afterListEntry) === JSON.stringify(beforeList),
    { own1: own1.status, statuses: [li1.status, li2.status, li3.status, li4.status, li5.status], group: afterListGroup.docRecs, groupNull: afterNullGroup.docRecs, before: beforeList.docRecs, psup: afterListPsup.docRecs, supe: afterListSupe.docRecs, entry: afterListEntry.docRecs,
      differs: Object.keys(beforeList).filter(k => [afterListPsup, afterListSupe, afterListEntry, afterListGroup, afterNullGroup].some(a => a[k] !== beforeList[k])),
      arrays: [li1, li2, li3, li4, li5].map(x => [Array.isArray(x.doc.customRecords), Array.isArray(x.doc.industryCustomRows), Array.isArray(x.doc.industryRowEdits)]) });

  // Out-of-date copies the guard would refuse are left unwritten, not refused: the rest of the save goes through.
  const putRowRev = (id, obj, rev, voided = 0) => d1.db.prepare(
    "INSERT OR REPLACE INTO industry_custom_rows (bucket, row_id, company, rev, voided, updated_at, payload_json) VALUES ('hsp_inv_moves', ?, 'La Una', ?, ?, ?, ?)"
  ).run(id, rev, voided, nowT, JSON.stringify(Object.assign({}, obj, { rev }, voided ? { voided: true } : {})));
  const putEditRev = (ek, obj, rev) => d1.db.prepare(
    "INSERT OR REPLACE INTO industry_row_edits (edit_key, rev, voided, updated_at, payload_json) VALUES (?, ?, ?, ?, ?)"
  ).run(ek, rev, obj.voided ? 1 : 0, nowT, JSON.stringify(Object.assign({}, obj, { rev })));
  // (a) the row: another seat restored the opening movement (live at rev 3); this device still holds its voided rev 2.
  putRowRev('MOV-LAU-OPEN-G3D', opening('MOV-LAU-OPEN-G3D'), 3);
  putRowT('hsp_inv_moves', 'MOV-LAU-GRN-G3D', grn('MOV-LAU-GRN-G3D'));
  const od1 = await post(PSUP, { industryCustomRows: { hsp_inv_moves: [
    Object.assign({}, opening('MOV-LAU-OPEN-G3D'), { voided: true, void_reason: 'Counted again', rev: 2 }),
    Object.assign({}, grn('MOV-LAU-GRN-G3D'), { voided: true, void_reason: 'Entered twice', rev: 2 })] } });
  // (b) the edit: the stored void edit was restored at rev 2; this device still holds its rev 1 void.
  putRowT('hsp_inv_moves', 'MOV-LAU-OPEN-G3E', opening('MOV-LAU-OPEN-G3E'));
  putRowT('hsp_inv_moves', 'MOV-LAU-GRN-G3E', grn('MOV-LAU-GRN-G3E'));
  putEditRev('WF::hsp_inv_moves::MOV-LAU-OPEN-G3E', { company: 'La Una', voided: false }, 2);
  const od2 = await post(PSUP, {
    industryCustomRows: { hsp_inv_moves: [Object.assign({}, grn('MOV-LAU-GRN-G3E'), { voided: true, void_reason: 'Entered twice', rev: 2 })] },
    industryRowEdits: { 'WF::hsp_inv_moves::MOV-LAU-OPEN-G3E': { company: 'La Una', voided: true, void_reason: 'Old void', rev: 1 } } });
  // (c) the edit's reason was changed at rev 2; this device still holds the rev 1 reason.
  putRowT('hsp_inv_moves', 'MOV-LAU-OPEN-G3F', opening('MOV-LAU-OPEN-G3F'));
  putEditRev('WF::hsp_inv_moves::MOV-LAU-OPEN-G3F', { company: 'La Una', voided: true, void_reason: 'Newer reason' }, 2);
  const od3 = await post(PSUP, { industryRowEdits: { 'WF::hsp_inv_moves::MOV-LAU-OPEN-G3F': { company: 'La Una', voided: true, void_reason: 'Older reason', rev: 1 } } });
  const g3eEdit = editOf('WF::hsp_inv_moves::MOV-LAU-OPEN-G3E');
  const g3fEdit = editOf('WF::hsp_inv_moves::MOV-LAU-OPEN-G3F');
  ok('a plain Supervisor\'s out-of-date void of opening stock (row or edit, or an older reason) is left unwritten and the rest of its save goes through',
    od1.status === 200 && rowOf('hsp_inv_moves', 'MOV-LAU-OPEN-G3D').rowVoided === 0 && rowOf('hsp_inv_moves', 'MOV-LAU-GRN-G3D').rowVoided === 1
    && od2.status === 200 && Number(g3eEdit.voided) === 0 && rowOf('hsp_inv_moves', 'MOV-LAU-GRN-G3E').rowVoided === 1
    && od3.status === 200 && JSON.parse(g3fEdit.payload_json).void_reason === 'Newer reason', { od1, od2, od3, g3eEdit, g3fEdit });
  // The same three at a rev that is not out of date are still refused.
  const nd1 = await post(PSUP, { industryCustomRows: { hsp_inv_moves: [Object.assign({}, opening('MOV-LAU-OPEN-G3D'), { voided: true, void_reason: 'Counted again', rev: 4 })] } });
  const nd2 = await post(PSUP, { industryRowEdits: { 'WF::hsp_inv_moves::MOV-LAU-OPEN-G3E': { company: 'La Una', voided: true, void_reason: 'New void', rev: 3 } } });
  const nd3 = await post(PSUP, { industryRowEdits: { 'WF::hsp_inv_moves::MOV-LAU-OPEN-G3F': { company: 'La Una', voided: true, void_reason: 'Rewritten', rev: 3 } } });
  const nd4 = await post(PSUP, { industryRowEdits: { 'WF::hsp_inv_moves::MOV-LAU-OPEN-G3D': { company: 'La Una', voided: true, rev: 1 } } });
  ok('NEGATIVE: the same void of opening stock at a current rev (row, stored edit, reason, new edit) is still refused',
    [nd1, nd2, nd3, nd4].every(x => x.status === 403 && x.json.error === OPENING_MSG) && rowOf('hsp_inv_moves', 'MOV-LAU-OPEN-G3D').rowVoided === 0
    && Number(editOf('WF::hsp_inv_moves::MOV-LAU-OPEN-G3E').voided) === 0 && !editOf('WF::hsp_inv_moves::MOV-LAU-OPEN-G3D'), { nd1, nd2, nd3, nd4 });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
