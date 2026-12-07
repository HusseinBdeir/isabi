// Offline check (owner 2026-11-28) of three changes made after one save dropped 66 voided Excel copies of kept pairs
// from the stored document, and devices that still held them had them refused for having no void reason:
//   [kept copy]  a void with no reason of a kept pair's Excel copy is taken only when the cloud's own data shows the
//                pair (functions/_lib/d1_store.js keptCopyEntryForEdge): the stored document no longer holds the row,
//                its D1 row is live, exactly one live stored entry names it in kept_over_workbook (an Excel expense
//                line: names its parent) and agrees on company, date and amounts. It is stored as the top-up writes it
//                (voided_by "Workbook reconciliation (ISABI entry kept)", kept_for = that entry, no seat stamp). Every
//                other reason-less void the rule covers is still refused.
//   [held rows]  a set_aside device report carries which rows it holds (cleanDeviceUnsentHeld), the Owner list shows
//                them.
//   [save log]   every save through /api/sync leaves one line in store_save_log (functions/_lib/save_log.js): seat,
//                device, shell, stamps, and the entries the save took out.
// Driven through the real router (functions/app/api/[[route]].js) against an in-memory SQLite database built from
// migrations/0001_schema.sql. Nothing live is touched.   Run: node build/verify_kept_copy_void.mjs   (Node 22.5+)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { onRequest } from '../functions/app/api/[[route]].js';
import { signEdgeSession } from '../functions/_lib/security.js';
import {
  DEVICE_UNSENT_HELD_MAX,
  KEPT_APP_VOID_BY_EDGE,
  cleanDeviceUnsentHeld,
  effectiveMinSyncShellVer,
  handleSync,
  keptCopyEntryForEdge,
  keptPairFactsDiffer
} from '../functions/_lib/d1_store.js';
import { DEPLOYED_SHELL_VER } from '../functions/_lib/deployed_shell.js';
import { removedRowIds, SAVE_LOG_REMOVED_IDS_MAX } from '../functions/_lib/save_log.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---- minimal D1 stand-in (same binding rules as build/verify_device_unsent.mjs) ----
class Stmt {
  constructor(db, sql, params = []) { this.db = db; this.sql = sql; this.params = params; }
  bind(...p) { return new Stmt(this.db, this.sql, p); }
  args() {
    const used = new Set((this.sql.match(/\?\d+/g) || []));
    if (!used.size) return this.params.map(v => (v === undefined ? null : (typeof v === 'boolean' ? (v ? 1 : 0) : v)));
    const o = {};
    for (const k of used) {
      const v = this.params[Number(k.slice(1)) - 1];
      o[k] = v === undefined ? null : (typeof v === 'boolean' ? (v ? 1 : 0) : v);
    }
    return [o];
  }
  async first() { return this.db.prepare(this.sql).get(...this.args()) || null; }
  async all() { return { results: this.db.prepare(this.sql).all(...this.args()) }; }
  async run() { const r = this.db.prepare(this.sql).run(...this.args()); return { success: true, meta: { changes: r.changes } }; }
  runSync() {
    if (/^\s*(SELECT|WITH)\b/i.test(this.sql)) return { results: this.db.prepare(this.sql).all(...this.args()) };
    const r = this.db.prepare(this.sql).run(...this.args()); return { success: true, results: [], meta: { changes: r.changes } };
  }
}
class D1 {
  constructor() { this.db = new DatabaseSync(':memory:'); }
  prepare(sql) { return new Stmt(this.db, sql); }
  async batch(stmts) {
    this.db.exec('BEGIN');
    try { const out = stmts.map(s => s.runSync()); this.db.exec('COMMIT'); return out; }
    catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  async exec(sql) { this.db.exec(sql); return { count: 0 }; }
  one(sql, ...p) { return this.db.prepare(sql).get(...p); }
  rows(sql, ...p) { return this.db.prepare(sql).all(...p); }
}

const d1 = new D1();
d1.db.exec(fs.readFileSync(path.join(ROOT, 'migrations', '0001_schema.sql'), 'utf8'));
const env = { DB: d1, ISABI_JWT_SECRET: 'kept-copy-offline-test-secret-' + Math.random().toString(36).slice(2) };
const seat = (id, name, email, role, cos) => {
  d1.db.prepare('INSERT OR REPLACE INTO users (id, full_name, email, role, companies) VALUES (?,?,?,?,?)').run(id, name, email, role, cos);
  d1.db.prepare('INSERT INTO auth_sessions (id, user_id, email, full_name, role, companies) VALUES (?,?,?,?,?,?)').run('sess-' + id, id, email, name, role, cos);
  return signEdgeSession({ sid: 'sess-' + id, sub: id, email, name, role, companies: cos }, env);
};
const OWNER = await seat('u1', 'Owner Seat', 'owner.seat@example.test', 'Full Access (Owner)', 'All');
const SUP = await seat('u3', 'Supervisor Seat', 'sup.seat@example.test', 'Supervisor + Entry', 'WTC');
const GROUP = await seat('u5', 'Group Seat', 'group.seat@example.test', 'Supervisor + Entry', 'All');

async function api(p, { method = 'GET', body, headers = {} } = {}) {
  const h = Object.assign({ 'Content-Type': 'application/json', 'CF-Connecting-IP': '10.9.0.3', 'X-ISABI-Shell': effectiveMinSyncShellVer() }, headers);
  const req = new Request(`https://example.test/app/api/${p}`, { method, headers: h, body: method === 'GET' ? undefined : JSON.stringify(body || {}) });
  const res = await onRequest({ request: req, env, params: { route: p.split('?')[0].split('/') } });
  const txt = await res.text();
  let json = null; try { json = JSON.parse(txt); } catch (_) {}
  return { status: res.status, json, txt };
}
const as = tok => ({ 'X-ISABI-Session': tok });

let pass = 0, fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (detail !== undefined ? '  -> ' + JSON.stringify(detail).slice(0, 700) : '')); }
}

const DAY = '2026-11-24';
async function getDoc(tok = OWNER) {
  const r = await api('sync', { method: 'POST', headers: as(tok), body: { op: 'get_mfg', doc: 'mfg_web_store' } });
  const doc = r.json && r.json.docs && r.json.docs.mfg_web_store;
  return { doc: doc ? JSON.parse(JSON.stringify(doc)) : null, ts: String((r.json && r.json.updatedAt) || (doc && doc.updatedAt) || '') };
}
async function save(tok, mutate, extra = {}) {
  const { doc, ts } = await getDoc(tok);
  const next = doc || {};
  next.customRecords = next.customRecords || {};
  if (!next.minShellVer) next.minShellVer = effectiveMinSyncShellVer();
  mutate(next.customRecords, next);
  delete next.updatedAt;
  const body = Object.assign({ op: 'patch', doc: 'mfg_web_store', patch: { mfg_web_store: next } }, ts ? { ifMatchUpdatedAt: ts } : {}, extra);
  const res = await api('sync', { method: 'POST', headers: as(tok), body });
  if (res.status === 200 && res.json && res.json.ok === true && !res.json.conflict) savesTaken++;
  return res;
}
let savesTaken = 0;
const storedRow = async (tbl, id) => {
  const { doc } = await getDoc();
  return ((doc && doc.customRecords && doc.customRecords[tbl]) || []).find(r => r && r.id === id) || null;
};
const refusedIds = r => ((r.json && r.json.refused) || []).map(x => `${x.table}:${x.id}`);
// A workbook row as the seed export leaves it in its D1 table (live, no edit history).
const d1Row = (table, cols) => {
  const keys = Object.keys(cols);
  d1.db.prepare(`INSERT OR REPLACE INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...keys.map(k => cols[k]));
};
const copyOf = (row, entryId) => Object.assign({}, row, { voided: true, voided_by: KEPT_APP_VOID_BY_EDGE, voided_at: '2026-11-28T15:20:00.000Z', kept_for: entryId });

// ---- the store and the D1 rows of the Excel copies ----
const ENTRY = { id: 're-zzkeep01-aaaaaa', date: DAY, rep_date: DAY, company: 'WTC', customer: 'Zz Customer One', method: 'Payment', amount: 700, source: 'app', entered_by: 'Zz Entry', kept_over_workbook: 'rc_zzwb000001' };
const WB = { id: 'rc_zzwb000001', name: 'RCPT 2026-11-24 zz customer one #1', date: DAY, company: 'WTC', customer: 'Zz Customer One', method: 'Payment', amount: 700 };
const ENTRY_DIFF = { id: 're-zzkeep02-bbbbbb', date: DAY, rep_date: DAY, company: 'WTC', customer: 'Zz Customer Two', method: 'Payment', amount: 650, source: 'app', kept_over_workbook: 'rc_zzwb000002' };
const WB_DIFF = { id: 'rc_zzwb000002', name: 'RCPT zz two', date: DAY, company: 'WTC', customer: 'Zz Customer Two', method: 'Payment', amount: 700 };
const ENTRY_DATE = { id: 're-zzkeep03-cccccc', date: '2026-11-23', company: 'WTC', customer: 'Zz Three', method: 'Payment', amount: 900, source: 'app', kept_over_workbook: 'rc_zzwb000003' };
const WB_DATE = { id: 'rc_zzwb000003', name: 'RCPT zz three', date: DAY, company: 'WTC', customer: 'Zz Three', method: 'Payment', amount: 900 };
const TWIN_A = { id: 're-zzkeep04-dddddd', date: DAY, company: 'WTC', customer: 'Zz Four', method: 'Payment', amount: 800, source: 'app', kept_over_workbook: 'rc_zzwb000004' };
const TWIN_B = Object.assign({}, TWIN_A, { id: 're-zzkeep05-eeeeee' });
const WB_TWIN = { id: 'rc_zzwb000004', name: 'RCPT zz four', date: DAY, company: 'WTC', customer: 'Zz Four', method: 'Payment', amount: 800 };
const ENTRY_NO_D1 = { id: 're-zzkeep06-ffffff', date: DAY, company: 'WTC', customer: 'Zz Six', method: 'Payment', amount: 750, source: 'app', kept_over_workbook: 'rc_zzwb000006' };
const WB_NO_D1 = { id: 'rc_zzwb000006', name: 'RCPT zz six', date: DAY, company: 'WTC', customer: 'Zz Six', method: 'Payment', amount: 750 };
const ENTRY_HELD = { id: 're-zzkeep07-gggggg', date: DAY, company: 'WTC', customer: 'Zz Seven', method: 'Payment', amount: 600, source: 'app', kept_over_workbook: 'rc_zzwb000007' };
const WB_HELD = { id: 'rc_zzwb000007', name: 'RCPT zz seven', date: DAY, company: 'WTC', customer: 'Zz Seven', method: 'Payment', amount: 600 };
const EXP = { id: 'ex-zzkeep08-hhhhhh', date: DAY, rep_date: DAY, company: 'WTC', supplier: 'Zz Supplier', category: 'Repairs and Maintenance', method: 'Cash', amount: 700, source: 'app', kept_over_workbook: 'ex_zzwb000008' };
const WB_EXP_LINE = { id: 'ex_zzwb000008-i1', name: 'zz line', expense_id: 'ex_zzwb000008', date: DAY, company: 'WTC', supplier: 'Zz Supplier', item_name: 'Zz Part', qty: 1, unit_cost: 700, line_total: 700 };
const PLAIN = { id: 're-zzplain09-iiiiii', date: DAY, company: 'WTC', customer: 'Zz Nine', method: 'Payment', amount: 900, source: 'app' };

for (const [t, r] of [['customer_receipts', WB], ['customer_receipts', WB_DIFF], ['customer_receipts', WB_DATE], ['customer_receipts', WB_TWIN], ['customer_receipts', WB_HELD]]) {
  d1Row(t, { id: r.id, name: r.name, date: r.date, rep_date: r.date, company: r.company, customer: r.customer, method: r.method, amount: r.amount, voided: 0 });
}
d1Row('expense_items', { id: WB_EXP_LINE.id, name: WB_EXP_LINE.name, expense_id: WB_EXP_LINE.expense_id, date: DAY, rep_date: DAY, company: 'WTC', supplier: 'Zz Supplier', item_name: 'Zz Part', qty: 1, unit_cost: 700, line_total: 700, voided: 0 });

const EXP2 = { id: 'ex-zzkeep10-kkkkkk', date: DAY, rep_date: DAY, company: 'WTC', supplier: 'Zz Supplier Two', method: 'Cash', amount: 650, source: 'app', kept_over_workbook: 'ex_zzwb000010' };
d1Row('expenses', { id: 'ex_zzwb000010', name: 'zz wb expense two', date: DAY, rep_date: DAY, company: 'WTC', supplier: 'Zz Supplier Two', method: 'Cash', amount: 650, voided: 0 });
d1Row('expense_items', { id: 'ex_zzwb000010-i1', name: 'zz line two', expense_id: 'ex_zzwb000010', date: DAY, rep_date: DAY, company: 'WTC', supplier: 'Zz Supplier Two', item_name: 'Zz', qty: 1, unit_cost: 650, line_total: 650, voided: 0 });
d1Row('expenses', { id: 'ex_zzwb000008', name: 'zz wb expense', date: DAY, rep_date: DAY, company: 'WTC', supplier: 'Zz Supplier', category: 'Repairs and Maintenance', method: 'Cash', amount: 700, voided: 0 });
const VICTIM = { id: 'rc_victim0001', name: 'RCPT zz victim', date: DAY, company: 'WTC', customer: 'Zz Victim', method: 'Payment', amount: 9000 };
d1Row('customer_receipts', { id: VICTIM.id, name: VICTIM.name, date: DAY, rep_date: DAY, company: 'WTC', customer: VICTIM.customer, method: 'Payment', amount: 9000, voided: 0 });
d1Row('expense_items', { id: 'ex_victim0002-i1', name: 'zz victim line', expense_id: 'ex_victim0002', date: DAY, rep_date: DAY, company: 'WTC', supplier: 'Zz S', item_name: 'Zz', qty: 1, unit_cost: 5000, line_total: 5000, voided: 0 });

console.log('\n[the stored entries, as a top-up writes them]');
{
  // A top-up writes the store directly (build ticket or Wrangler): the marks come from there only.
  const seedDoc = { minShellVer: effectiveMinSyncShellVer(), updatedAt: '2026-11-28T15:00:00.000Z',
    customRecords: { receipts: [ENTRY, ENTRY_DIFF, ENTRY_DATE, TWIN_A, TWIN_B, ENTRY_NO_D1, ENTRY_HELD, PLAIN], expenses: [EXP, EXP2] } };
  d1.db.prepare("INSERT OR REPLACE INTO edge_kv_store (doc_key, payload_json, updated_at, updated_by, rev) VALUES ('mfg_web_store', ?, ?, 'system-reconcile', 1)")
    .run(JSON.stringify(seedDoc), seedDoc.updatedAt);
  const back = await storedRow('receipts', ENTRY.id);
  ok('an entry carries its kept_over_workbook mark as the top-up stored it', back && back.kept_over_workbook === WB.id, back);
}

console.log('\n[only a top-up writes the pair marks]');
{
  let r = await save(SUP, cr => { cr.receipts.push({ id: 're-forge-0001', date: DAY, company: 'WTC', customer: 'Zz Forger', method: 'Payment', amount: 9000, source: 'app', kept_over_workbook: VICTIM.id, kept_for: 'x' }); });
  const f = await storedRow('receipts', 're-forge-0001');
  ok('a Supervisor + Entry save of a new entry with kept_over_workbook -> stored without the mark', r.status === 200 && f && !('kept_over_workbook' in f) && !('kept_for' in f), { r: r.status, f });
  r = await save(SUP, cr => { cr.receipts.push(Object.assign({}, VICTIM, { voided: true, voided_by: KEPT_APP_VOID_BY_EDGE, kept_for: 're-forge-0001' })); });
  ok('... and a reason-less void of the $9,000 Excel row it named -> 400 naming it', r.status === 400 && refusedIds(r).includes(`receipts:${VICTIM.id}`), r);
  r = await save(OWNER, cr => { const p = cr.receipts.find(x => x.id === PLAIN.id); p.kept_over_workbook = VICTIM.id; });
  const p = await storedRow('receipts', PLAIN.id);
  ok('an Owner app save cannot add the mark either', r.status === 200 && p && !p.kept_over_workbook, { r: r.status, p });
  r = await save(OWNER, cr => { const e = cr.receipts.find(x => x.id === ENTRY_HELD.id); delete e.kept_over_workbook; });
  const h = await storedRow('receipts', ENTRY_HELD.id);
  ok('a device that sends an entry without its mark (held from before the top-up) leaves the mark as stored', r.status === 200 && h && h.kept_over_workbook === WB_HELD.id, h);
  r = await save(SUP, cr => {
    cr.expenses.push({ id: 'ex-forge-0002', date: DAY, company: 'WTC', supplier: 'Zz S', amount: 1, source: 'app', kept_over_workbook: 'ex_victim0002' });
    cr.expense_items = (cr.expense_items || []).concat([{ id: 'ex_victim0002-i1', name: 'zz victim line', expense_id: 'ex_victim0002', date: DAY, company: 'WTC', line_total: 5000, voided: true }]);
  });
  ok('a $1 expense marked over a $5,000 Excel line cannot void the line without a reason -> 400', r.status === 400 && refusedIds(r).includes('expense_items:ex_victim0002-i1'), r);

  // Path A (round 2): the mark written into D1 through POST /api/records, then a sync that makes the guard read D1.
  r = await api('records', { method: 'POST', headers: as(SUP), body: { table: 'receipts', record: { id: 're-forge-0003', date: DAY, company: 'WTC', customer: 'Zz F3', method: 'Payment', amount: 9000, kept_over_workbook: VICTIM.id, kept_for: 'x' } } });
  const pa = d1.one('SELECT payload_json FROM customer_receipts WHERE id = ?', 're-forge-0003');
  ok('POST /api/records does not store kept_over_workbook / kept_for for a seat', r.status === 200 && pa && !/kept_over_workbook|kept_for/.test(String(pa.payload_json || '')), { r: r.status, pa });
  d1.db.prepare("UPDATE customer_receipts SET payload_json = json_set(COALESCE(NULLIF(payload_json,''),'{}'), '$.kept_over_workbook', ?) WHERE id = 're-forge-0003'").run(VICTIM.id);
  r = await save(SUP, cr => { cr.receipts.push({ id: 're-forge-0003', date: DAY, company: 'WTC', customer: 'Zz F3', method: 'Payment', amount: 9000, twin_of: 'zz' }); });
  const fa = await storedRow('receipts', 're-forge-0003');
  ok('a mark in the D1 row (written by any route) never reaches the stored entry', r.status === 200 && fa && !fa.kept_over_workbook, fa);
  r = await save(SUP, cr => { cr.receipts.push(Object.assign({}, VICTIM, { voided: true })); });
  ok('... and the reason-less void of the $9,000 row it names -> 400', r.status === 400 && refusedIds(r).includes(`receipts:${VICTIM.id}`), r);

  // Path B (round 2): a newer D1 row (with the mark) copied over the incoming entry after the clean-up.
  d1.db.prepare("UPDATE customer_receipts SET payload_json = json_set(COALESCE(NULLIF(payload_json,''),'{}'), '$.kept_over_workbook', ?, '$.modified_at', '2099-01-01T00:00:00.000Z'), modified_at = '2099-01-01T00:00:00.000Z' WHERE id = 're-forge-0003'").run(VICTIM.id);
  r = await save(SUP, cr => { const x = cr.receipts.find(y => y.id === 're-forge-0003'); x.client_updated_at = new Date().toISOString(); });
  const fb = await storedRow('receipts', 're-forge-0003');
  ok('a newer D1 row copied over the incoming entry does not carry the mark into the store', r.status === 200 && fb && !fb.kept_over_workbook, fb);
  r = await save(SUP, cr => { cr.receipts.push(Object.assign({}, VICTIM, { voided: true })); });
  ok('... and the reason-less void of the $9,000 row -> 400', r.status === 400 && refusedIds(r).includes(`receipts:${VICTIM.id}`), r);

  // Round 3: an entry with id 0 (no usable id) skipped the clean-up; a full-group seat could plant the mark that way.
  for (const badId of [0, '', false, '  ']) {
    r = await save(GROUP, cr => { cr.receipts.push({ id: badId, date: DAY, company: 'WTC', customer: 'Zz Zero', method: 'Payment', amount: 9000, kept_over_workbook: VICTIM.id }); });
    const { doc } = await getDoc();
    const zero = (doc.customRecords.receipts || []).find(x => x && x.customer === 'Zz Zero');
    ok(`an entry with id ${JSON.stringify(badId)} keeps no mark (full-group seat)`, !zero || !zero.kept_over_workbook, zero);
  }
  r = await save(GROUP, cr => { cr.receipts.push(Object.assign({}, VICTIM, { voided: true })); });
  ok('... and the reason-less void of the $9,000 row -> 400', r.status === 400 && refusedIds(r).includes(`receipts:${VICTIM.id}`), r);
  ok('a stored entry with id 0 never counts as a kept entry', keptCopyEntryForEdge('receipts', VICTIM.id, VICTIM, null, { receipts: [{ id: 0, date: DAY, company: 'WTC', amount: 9000, kept_over_workbook: VICTIM.id }] }) === '');
}

console.log('\n[an expense copy and its Excel line in the same save]');
{
  const r = await save(SUP, cr => {
    cr.expenses.push(copyOf({ id: 'ex_zzwb000010', date: DAY, company: 'WTC', supplier: 'Zz Supplier Two', amount: 650 }, 'x'));
    cr.expense_items = (cr.expense_items || []).concat([copyOf({ id: 'ex_zzwb000010-i1', expense_id: 'ex_zzwb000010', date: DAY, company: 'WTC', line_total: 650 }, 'x')]);
  });
  const p = await storedRow('expenses', 'ex_zzwb000010');
  const l = await storedRow('expense_items', 'ex_zzwb000010-i1');
  ok('both taken in one save -> 200', r.status === 200, r);
  ok('both stored as the top-up writes them', p && p.voided && p.kept_for === EXP2.id && l && l.voided && l.kept_for === EXP2.id && l.voided_with_parent === 'ex_zzwb000010', { p, l });
}

console.log('\n[pure rules]');
{
  ok('the facts agree for the $700 pair', keptPairFactsDiffer('receipts', ENTRY, WB) === '');
  ok('an amount off by $50 differs on amount', keptPairFactsDiffer('receipts', ENTRY_DIFF, WB_DIFF) === 'amount');
  ok('another date differs on date', keptPairFactsDiffer('receipts', ENTRY_DATE, WB_DATE) === 'date');
  ok('a D1 row with no date never agrees', keptPairFactsDiffer('receipts', ENTRY, Object.assign({}, WB, { date: '' })) === 'date');
  ok('another company differs on company', keptPairFactsDiffer('receipts', ENTRY, Object.assign({}, WB, { company: 'BBConstruction' })) === 'company');
  const parentCopy = { id: 'ex_zzwb000008', voided: true, voided_by: KEPT_APP_VOID_BY_EDGE, kept_for: EXP.id };
  const prevCr = { receipts: [ENTRY, TWIN_A, TWIN_B], expenses: [EXP, parentCopy] };
  ok('no pair for an Excel line whose parent copy the store does not hold', keptCopyEntryForEdge('expense_items', WB_EXP_LINE.id, WB_EXP_LINE, null, { expenses: [EXP] }) === '');
  ok('no pair for an Excel line whose parent copy was voided for another entry', keptCopyEntryForEdge('expense_items', WB_EXP_LINE.id, WB_EXP_LINE, null, { expenses: [EXP, Object.assign({}, parentCopy, { kept_for: 'other' })] }) === '');
  ok('pair found from the stored entry', keptCopyEntryForEdge('receipts', WB.id, WB, null, prevCr) === ENTRY.id);
  ok('no pair while the stored document still holds the row', keptCopyEntryForEdge('receipts', WB.id, WB, WB, prevCr) === '');
  ok('no pair without a D1 row', keptCopyEntryForEdge('receipts', WB.id, null, null, prevCr) === '');
  ok('no pair when the D1 row is already voided', keptCopyEntryForEdge('receipts', WB.id, Object.assign({}, WB, { voided: true }), null, prevCr) === '');
  ok('no pair when two entries name the copy', keptCopyEntryForEdge('receipts', WB_TWIN.id, WB_TWIN, null, prevCr) === '');
  ok('no pair for a table that is never kept (loans)', keptCopyEntryForEdge('loans', 'ln_zz', { id: 'ln_zz', date: DAY }, null, { loans: [{ id: 'x', kept_over_workbook: 'ln_zz', date: DAY }] }) === '');
  ok('an entry that names itself is no pair', keptCopyEntryForEdge('receipts', 're-self', { id: 're-self', date: DAY, company: 'WTC' }, null, { receipts: [{ id: 're-self', date: DAY, company: 'WTC', kept_over_workbook: 're-self' }] }) === '');
  ok('an Excel expense line pairs through its parent', keptCopyEntryForEdge('expense_items', WB_EXP_LINE.id, WB_EXP_LINE, null, prevCr) === EXP.id);
  ok('a voided entry is no pair', keptCopyEntryForEdge('receipts', WB.id, WB, null, { receipts: [Object.assign({}, ENTRY, { voided: true })] }) === '');
}

console.log('\n[kept copy sent back by a Supervisor device]');
{
  const r = await save(SUP, cr => { cr.receipts.push(copyOf(Object.assign({}, WB, { amount: 1, customer: 'Zz Changed' }), 'zz-forged-entry')); }, { device: 'zzsupdevice0001' });
  ok('a reason-less void of the $700 kept copy is taken -> 200', r.status === 200 && r.json && r.json.ok === true, r);
  const c = await storedRow('receipts', WB.id);
  ok('stored as the top-up writes it: voided, voided_by Workbook reconciliation (ISABI entry kept)', c && c.voided === true && c.voided_by === KEPT_APP_VOID_BY_EDGE, c);
  ok('kept_for names the stored entry (the device sent another id)', c && c.kept_for === ENTRY.id, c);
  ok('its figures are the server row\'s, not the device\'s ($700, not $1)', c && Number(c.amount) === 700 && c.customer === 'Zz Customer One', c);
  ok('no seat e-mail is stamped on it', c && !c.voided_by_email, c);
  const m = d1.one('SELECT voided, voided_by FROM customer_receipts WHERE id = ?', WB.id);
  ok('the D1 row is voided too', m && Number(m.voided) === 1 && m.voided_by === KEPT_APP_VOID_BY_EDGE, m);
  const e = await storedRow('receipts', ENTRY.id);
  ok('the entry is left as it was (live, mark kept)', e && !e.voided && e.kept_over_workbook === WB.id, e);
}

console.log('\n[every other reason-less void is still refused]');
{
  let r = await save(SUP, cr => { cr.receipts.push(copyOf(WB_DIFF, ENTRY_DIFF.id)); });
  ok('a copy whose entry no longer agrees ($650 vs $700) -> 400 naming it', r.status === 400 && refusedIds(r).includes(`receipts:${WB_DIFF.id}`), r);
  r = await save(SUP, cr => { cr.receipts.push(copyOf(WB_DATE, ENTRY_DATE.id)); });
  ok('a copy whose entry has another date -> 400', r.status === 400 && refusedIds(r).includes(`receipts:${WB_DATE.id}`), r);
  r = await save(SUP, cr => { cr.receipts.push(copyOf(WB_TWIN, TWIN_A.id)); });
  ok('a copy two entries name -> 400', r.status === 400 && refusedIds(r).includes(`receipts:${WB_TWIN.id}`), r);
  r = await save(SUP, cr => { cr.receipts.push(copyOf(WB_NO_D1, ENTRY_NO_D1.id)); });
  ok('a copy with no D1 row -> 400', r.status === 400 && refusedIds(r).includes(`receipts:${WB_NO_D1.id}`), r);
  r = await save(SUP, cr => { const p = cr.receipts.find(x => x.id === PLAIN.id); Object.assign(p, { voided: true, voided_by: KEPT_APP_VOID_BY_EDGE, kept_for: 're-zz-any' }); });
  ok('a plain $900 entry voided with no reason (dressed as a kept copy) -> 400', r.status === 400 && refusedIds(r).includes(`receipts:${PLAIN.id}`), r);

  // the stored document holds the Excel row live (someone restored the copy): voiding it needs a reason again
  r = await save(OWNER, cr => { cr.receipts.push(Object.assign({}, WB_HELD, { source: 'workbook' })); });
  ok('(the Owner stores the Excel row live)', r.status === 200, r);
  r = await save(SUP, cr => { const x = cr.receipts.find(y => y.id === WB_HELD.id); Object.assign(x, { voided: true, voided_by: KEPT_APP_VOID_BY_EDGE, kept_for: ENTRY_HELD.id }); });
  ok('a restored Excel row the stored document holds live -> 400', r.status === 400 && refusedIds(r).includes(`receipts:${WB_HELD.id}`), r);
}

console.log('\n[an Excel expense line of a kept expense]');
{
  let r = await save(SUP, cr => { cr.expense_items = (cr.expense_items || []).concat([copyOf(WB_EXP_LINE, 'zz-other')]); });
  ok('the line copy before its parent copy is back -> 400', r.status === 400 && refusedIds(r).includes(`expense_items:${WB_EXP_LINE.id}`), r);
  r = await save(SUP, cr => { cr.expenses.push(copyOf({ id: 'ex_zzwb000008', date: DAY, company: 'WTC', supplier: 'Zz Supplier', amount: 700 }, 'x')); });
  ok('the parent Excel expense copy is taken -> 200', r.status === 200, r);
  r = await save(SUP, cr => { cr.expense_items = (cr.expense_items || []).concat([copyOf(WB_EXP_LINE, 'zz-other')]); });
  ok('then the line copy is taken -> 200', r.status === 200, r);
  const ln = await storedRow('expense_items', WB_EXP_LINE.id);
  ok('stored with kept_for = the app expense and voided_with_parent = the Excel expense', ln && ln.voided === true && ln.voided_by === KEPT_APP_VOID_BY_EDGE && ln.kept_for === EXP.id && ln.voided_with_parent === 'ex_zzwb000008', ln);
}

console.log('\n[held rows on a set_aside report]');
{
  const junk = [{ t: 'receipts', id: 'rc_zzheld0001' }, { t: 'receipts', id: 'rc_zzheld0001' }, { t: '<b>x</b>', id: 'rc_zz"quote' }, 'str', null, { t: 'salaries' }];
  const many = Array.from({ length: 60 }, (_, i) => ({ t: 'fuel_intakes', id: `fi_zz${String(i).padStart(4, '0')}` }));
  const cleaned = cleanDeviceUnsentHeld(junk.concat(many));
  ok('cleaned: duplicates, rows without an id and non-objects dropped, markup characters removed',
    cleaned[0].id === 'rc_zzheld0001' && cleaned[1].t === 'b x /b' && cleaned[1].id === 'rc_zz quote' && cleaned.length === DEVICE_UNSENT_HELD_MAX, cleaned.slice(0, 3));
  ok('not a list -> none', cleanDeviceUnsentHeld({ t: 'x', id: 'y' }).length === 0);
  const now = Date.now();
  const base = { device_id: 'zztabletdev0001', label: 'Android Tablet', since: new Date(now - 7200000).toISOString(), shell: '19.6.480', refusal: { status: 400, code: 'void_reason_required', error: 'Void reason required (min 3 chars): amount $700 >= $500.' } };
  // (the report stays under the 2 KB report limit: the app adds held rows only while it fits)
  const short = Array.from({ length: 50 }, (_, i) => ({ t: 'fi', id: `f${i}` }));
  let r = await api('device_unsent', { method: 'POST', headers: as(SUP), body: Object.assign({}, base, { count: 30, reason: 'set_aside', held: [{ t: 'receipts', id: 'rc_zzheld0001' }].concat(short) }) });
  const row = JSON.parse((d1.one("SELECT payload_json FROM edge_kv_store WHERE doc_key = 'device_unsent:u3:zztabletdev0001'") || {}).payload_json || '{}');
  ok('a set_aside report stores at most 40 held rows', r.status === 200 && Array.isArray(row.held) && row.held.length === DEVICE_UNSENT_HELD_MAX && row.held[0].t === 'receipts', row.held && row.held.slice(0, 2));
  r = await api('device_unsent', { headers: as(OWNER) });
  const dev = (r.json.devices || []).find(x => x.device_id === 'zztabletdev0001');
  ok('the Owner list carries them', dev && Array.isArray(dev.held) && dev.held.length === DEVICE_UNSENT_HELD_MAX && dev.held[0].id === 'rc_zzheld0001', dev);
  r = await api('device_unsent', { method: 'POST', headers: as(SUP), body: Object.assign({}, base, { device_id: 'zztabletdev0002', count: 3, reason: 'blocked', held: short }) });
  const row2 = JSON.parse((d1.one("SELECT payload_json FROM edge_kv_store WHERE doc_key = 'device_unsent:u3:zztabletdev0002'") || {}).payload_json || '{}');
  ok('another reason keeps no held rows', r.status === 200 && !('held' in row2), row2);
  r = await api('device_unsent', { method: 'POST', headers: as(SUP), body: Object.assign({}, base, { device_id: 'zztabletdev0003', count: 2, reason: 'set_aside', held: 'not a list' }) });
  ok('a bad held list never refuses the report', r.status === 200, r);
}

console.log('\n[save log]');
{
  const lines = d1.rows("SELECT * FROM store_save_log WHERE doc_key = 'mfg_web_store' ORDER BY id");
  ok('one line per save the store took (refused saves leave none)', lines.length === savesTaken && savesTaken > 3, { lines: lines.length, savesTaken });
  const sup = lines.find(l => l.device_id === 'zzsupdevice0001');
  ok('a line names the seat, e-mail, role, device and shell', sup && sup.seat_id === 'u3' && sup.email === 'sup.seat@example.test' && /Supervisor/.test(sup.role) && sup.shell === effectiveMinSyncShellVer(), sup);
  ok('stamps chain: each line\'s prev_ts is the stamp the line before wrote', lines.slice(1).every((l, i) => l.prev_ts === lines[i].doc_ts), lines.map(l => [l.prev_ts, l.doc_ts]));
  const first = lines[0];
  ok('a whole save is "whole"; the first replaced the stamp the top-up wrote (a stamp no line wrote)', first.kind === 'whole' && first.prev_ts === '2026-11-28T15:00:00.000Z' && first.removed === 0, first);
  // a save that takes entries out
  const r = await save(OWNER, cr => { cr.receipts = cr.receipts.filter(x => x.id !== PLAIN.id && x.id !== TWIN_B.id); }, { device: 'NOT-A-DEVICE' });
  const last = d1.rows("SELECT * FROM store_save_log ORDER BY id DESC LIMIT 1")[0];
  const ids = JSON.parse(last.removed_ids || '[]');
  ok('a save that drops two entries logs removed 2 with their ids', r.status === 200 && last.removed === 2 && ids.includes(`receipts:${PLAIN.id}`) && ids.includes(`receipts:${TWIN_B.id}`), last);
  ok('an invalid device id is stored blank', last.device_id === '', last);
  const big = { customRecords: { fuel_intakes: Array.from({ length: 70 }, (_, i) => ({ id: 'fi_' + i })) } };
  const rem = removedRowIds(big, { customRecords: { fuel_intakes: [] } });
  ok('removedRowIds lists every removed id (the log keeps the first 40)', rem.length === 70 && SAVE_LOG_REMOVED_IDS_MAX === 40);
  ok('a table missing from the next document counts all its entries as removed', removedRowIds({ customRecords: { a: [{ id: 'x' }] } }, { customRecords: {} }).join() === 'a:x');
}

console.log('\n[server-side protection of active kept_for tombstones & dynamic minSyncShellVer]');
{
  const BT = await signEdgeSession({ sub: 'build', role: 'Owner', companies: 'ALL', email: 'build@example.test', build_ticket: true }, env);
  const { ts } = await getDoc(OWNER);
  // 1. Delta _deletedCrIds from a non-build_ticket seat cannot drop active kept_for tombstones (incl. expense_items)
  let r = await api('sync', {
    method: 'POST',
    headers: as(SUP),
    body: {
      op: 'patch',
      doc: 'mfg_web_store',
      ifMatchUpdatedAt: ts,
      patch: {
        mfg_web_store: {
          _deltaPatch: true,
          minShellVer: effectiveMinSyncShellVer(),
          _deletedCrIds: {
            receipts: [WB.id],
            expenses: ['ex_zzwb000008'],
            expense_items: [WB_EXP_LINE.id]
          }
        }
      }
    }
  });
  const wbDelta = await storedRow('receipts', WB.id);
  const expWbDelta = await storedRow('expenses', 'ex_zzwb000008');
  const eiWbDelta = await storedRow('expense_items', WB_EXP_LINE.id);
  ok('delta _deletedCrIds cannot delete active kept_for tombstones while paired app entries are live',
    r.status === 200
    && wbDelta && wbDelta.voided && wbDelta.kept_for === ENTRY.id
    && expWbDelta && expWbDelta.voided && expWbDelta.kept_for === EXP.id
    && eiWbDelta && eiWbDelta.voided && eiWbDelta.kept_for === EXP.id,
    { st: r.status, wbDelta, expWbDelta, eiWbDelta });

  // 2. Whole save omitting active kept_for tombstones & injecting forged _purgedOverrideIds preserves tombstones and rejects forged purges
  r = await save(OWNER, (cr, nxt) => {
    cr.receipts = cr.receipts.filter(x => x && x.id !== WB.id);
    cr.expense_items = (cr.expense_items || []).filter(x => x && x.id !== WB_EXP_LINE.id);
    nxt._purgedOverrideIds = (nxt._purgedOverrideIds || []).concat([`receipts:${WB.id}@2099-01-01T00:00:00.000Z`]);
  });
  const docAfterWhole = (await getDoc(OWNER)).doc;
  const wbWhole = ((docAfterWhole.customRecords || {}).receipts || []).find(x => x && x.id === WB.id);
  const eiWhole = ((docAfterWhole.customRecords || {}).expense_items || []).find(x => x && x.id === WB_EXP_LINE.id);
  const hasForgedPurge = (docAfterWhole._purgedOverrideIds || []).some(s => String(s).startsWith(`receipts:${WB.id}`));
  ok('whole save omission + forged _purgedOverrideIds preserves active kept_for tombstones',
    r.status === 200 && wbWhole && wbWhole.voided && eiWhole && eiWhole.voided && !hasForgedPurge,
    { st: r.status, wbWhole, eiWhole, purged: docAfterWhole._purgedOverrideIds });

  // 3. Once paired app entry is voided (with reason), delta _deletedCrIds CAN delete its kept_for copy
  r = await save(OWNER, cr => {
    const e = cr.receipts.find(x => x && x.id === ENTRY.id);
    e.voided = true;
    e.voided_by = 'Owner Seat';
    e.voided_at = '2026-12-01T10:00:00.000Z';
    e.void_reason = 'Duplicate entry test';
  });
  ok('voiding paired app entry succeeds', r.status === 200, r);
  const tsAfterVoid = (await getDoc(OWNER)).ts;
  r = await api('sync', {
    method: 'POST',
    headers: as(SUP),
    body: {
      op: 'patch',
      doc: 'mfg_web_store',
      ifMatchUpdatedAt: tsAfterVoid,
      patch: { mfg_web_store: { _deltaPatch: true, minShellVer: effectiveMinSyncShellVer(), _deletedCrIds: { receipts: [WB.id] } } }
    }
  });
  const wbAfterVoid = await storedRow('receipts', WB.id);
  ok('delta _deletedCrIds deletes kept_for copy once paired entry is voided', r.status === 200 && !wbAfterVoid, { st: r.status, wbAfterVoid });

  // 4. build_ticket can remove an active kept_for tombstone & raise doc.minSyncShellVer up to DEPLOYED_SHELL_VER
  const curState = await getDoc(OWNER);
  const nextDocBt = JSON.parse(JSON.stringify(curState.doc));
  nextDocBt.minSyncShellVer = DEPLOYED_SHELL_VER;
  nextDocBt.customRecords.expense_items = (nextDocBt.customRecords.expense_items || []).filter(x => x && x.id !== WB_EXP_LINE.id);
  delete nextDocBt.updatedAt;
  const btBody = { op: 'patch', doc: 'mfg_web_store', ifMatchUpdatedAt: curState.ts, patch: { mfg_web_store: nextDocBt } };
  const btResRaw = await handleSync(
    new Request('https://example.test/app/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ISABI-Shell': DEPLOYED_SHELL_VER }, body: JSON.stringify(btBody) }),
    env,
    { sub: 'build', role: 'Owner', companies: 'ALL', email: 'build@example.test', build_ticket: true },
    btBody
  );
  r = { status: btResRaw.status, json: await btResRaw.json().catch(() => null) };
  const docBtAfter = (await getDoc(OWNER)).doc;
  ok('build_ticket can update kept_for copies and raise doc.minSyncShellVer',
    r.status === 200 && docBtAfter.minSyncShellVer === DEPLOYED_SHELL_VER
    && !((docBtAfter.customRecords || {}).expense_items || []).some(x => x && x.id === WB_EXP_LINE.id),
    { st: r.status, minSyncShellVer: docBtAfter.minSyncShellVer });

  // Verify dynamic doc.minSyncShellVer 426 enforcement + non-build_ticket immutability + GET /api/device_unsent
  const tsSyncFloor = (await getDoc(OWNER)).ts;
  r = await api('sync', {
    method: 'POST',
    headers: Object.assign({}, as(OWNER), { 'X-ISABI-Shell': effectiveMinSyncShellVer() }),
    body: { op: 'patch', doc: 'mfg_web_store', ifMatchUpdatedAt: tsSyncFloor, patch: { mfg_web_store: { _deltaPatch: true, minShellVer: effectiveMinSyncShellVer() } } }
  });
  ok('PATCH below doc.minSyncShellVer is refused with 426 shell_outdated',
    r.status === 426 && r.json && r.json.code === 'shell_outdated' && r.json.minSyncShellVer === DEPLOYED_SHELL_VER, r);

  r = await api('sync', {
    method: 'POST',
    headers: Object.assign({}, as(OWNER), { 'X-ISABI-Shell': DEPLOYED_SHELL_VER }),
    body: { op: 'patch', doc: 'mfg_web_store', ifMatchUpdatedAt: tsSyncFloor, patch: { mfg_web_store: { _deltaPatch: true, minShellVer: DEPLOYED_SHELL_VER, minSyncShellVer: '19.6.1' } } }
  });
  const docPreserved = (await getDoc(OWNER)).doc;
  ok('PATCH at DEPLOYED_SHELL_VER succeeds and preserves doc.minSyncShellVer (non-build_ticket cannot lower it)',
    r.status === 200 && docPreserved.minSyncShellVer === DEPLOYED_SHELL_VER,
    { st: r.status, minSyncShellVer: docPreserved.minSyncShellVer });

  r = await api('device_unsent', { headers: Object.assign({}, as(OWNER), { 'X-ISABI-Shell': DEPLOYED_SHELL_VER }) });
  ok('GET /api/device_unsent reports raised doc.minSyncShellVer',
    r.status === 200 && r.json && r.json.minSyncShellVer === DEPLOYED_SHELL_VER, r);

  // Finding 3 check: if parent kept_for copy is purged/absent in expenses, delta _deletedCrIds on expense_items IS allowed
  const tsExpCheck = (await getDoc(OWNER)).ts;
  const { doc: curBeforeParentPurge } = await getDoc(OWNER);
  const btPurgeParent = Object.assign(JSON.parse(JSON.stringify(curBeforeParentPurge)), {
    customRecords: Object.assign({}, curBeforeParentPurge.customRecords, {
      expenses: (curBeforeParentPurge.customRecords.expenses || []).filter(x => x && x.id !== 'ex_zzwb000008'),
      expense_items: (curBeforeParentPurge.customRecords.expense_items || []).concat([
        copyOf(Object.assign({}, WB_EXP_LINE, { id: 'exi_zzorphan_child', voided_with_parent: 'ex_zzwb000008' }), EXP.id)
      ])
    })
  });
  delete btPurgeParent.updatedAt;
  const btSetParent = await handleSync(
    new Request('https://example.test/app/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ISABI-Shell': DEPLOYED_SHELL_VER }, body: JSON.stringify({ op: 'patch', doc: 'mfg_web_store', ifMatchUpdatedAt: tsExpCheck, patch: { mfg_web_store: btPurgeParent } }) }),
    env,
    { sub: 'build', role: 'Owner', companies: 'ALL', email: 'build@example.test', build_ticket: true },
    { op: 'patch', doc: 'mfg_web_store', ifMatchUpdatedAt: tsExpCheck, patch: { mfg_web_store: btPurgeParent } }
  );
  const tsAfterBtOrphan = (await getDoc(OWNER)).ts;
  const delOrphanChild = await api('sync', {
    method: 'POST',
    headers: Object.assign({}, as(SUP), { 'X-ISABI-Shell': DEPLOYED_SHELL_VER }),
    body: { op: 'patch', doc: 'mfg_web_store', ifMatchUpdatedAt: tsAfterBtOrphan, patch: { mfg_web_store: { _deltaPatch: true, minShellVer: DEPLOYED_SHELL_VER, _deletedCrIds: { expense_items: ['exi_zzorphan_child'] } } } }
  });
  ok('child expense_items kept_for without parent copy in expenses is not orphan-restored',
    btSetParent.status === 200 && delOrphanChild.status === 200 && !(await storedRow('expense_items', 'exi_zzorphan_child')),
    { btSt: btSetParent.status, delSt: delOrphanChild.status });
}

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
