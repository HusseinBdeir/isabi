// Offline gate for "nothing changed" answered without loading the store (functions/_lib/d1_store.js,
// answerMfgUnchanged; the device half is the <unchanged-key-glue> block of isabi-app js/app.js).
//   Server half   handleSync in functions/_lib/d1_store.js, row_store.js, row_sync.js (the real code, run here)
//   Device half   the <unchanged-key-glue>, <row-sync-client> and <row-sync-glue> blocks of isabi-app js/app.js
//                 (the real code, cut out of the file and run here in node)
// The rule under test: the short answer is given only where the whole read would give the very same answer. Every
// ask a device makes here is made twice, once as the device sends it and once without its key (the whole read), and
// the two answers are compared field for field.
// What it proves:
//   1. While a document is at the head (before the switch-over) no key is issued and none is honoured.
//   2. Once the rows are the master: every answer carries a key; an ask that sends the etag and the key is answered
//      "nothing changed" from six small statements, without reading one entry, and equals the whole read's answer.
//   3. A device that sends no key (an older shell) is answered exactly as before.
//   4. Anything a whole read's answer depends on ends the key: a save (any entry, any top-level part), another
//      company's save (the seat's document is the same, the key is a new one), each of the overlay's three inputs
//      changed under the same stamp, the seat's own rights, the role policies, the index line's switch.
//   5. A key holds only for the etag it was issued with, the seat it was issued to, the shape of the request, and
//      for less than MFG_UNCHANGED_KEY_MAX_AGE_MIN minutes; the short answer never hands out a newer key and
//      carries no field the whole read's answer does not. A seat's record changing where no answer shows it
//      (a face enrolled, a PIN re-hashed) ends no key, so no other seat can tell it happened.
//   6. Never the short way: a build ticket, the demo header, an ask that carries a comparison result, a document at
//      the head again (restore_document), a malformed key.
//   7. A read the short way cannot make (the index tables gone) falls through to the whole read.
//   8. The limit that is documented: lines damaged under an untouched head row are not noticed by the short answer;
//      the whole read reports them once the key's age has run out.
//   9. The whole read checks the short one: a key that still holds for a document that changed is logged.
//  10. A randomised run: saves of every kind between asks from three seats in three request shapes; every short
//      answer equals the whole read's, and once a seat has read after a change every later ask is a short one.
// Uses in-memory node:sqlite (Node 22.5+). Touches nothing live.
// Run: node build/verify_sync_unchanged_edge.mjs

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { onRequest } from '../functions/app/api/[[route]].js';
import { signEdgeSession } from '../functions/_lib/security.js';
import {
  MFG_UNCHANGED_KEY_MAX_AGE_MIN, MFG_UNCHANGED_KEY_VER, effectiveMinSyncShellVer, handleRowStore, handleSync, mfgUnchangedKeyFor, noteUnchangedKeyMiss
} from '../functions/_lib/d1_store.js';
import { DEPLOYED_SHELL_VER } from '../functions/_lib/deployed_shell.js';
import { forgetRowStoreMemo, isRowsHead } from '../functions/_lib/row_store.js';

// ---- the device code, cut out of app.js -----------------------------------------------------------------------------
const APP_JS_CANDIDATES = [
  process.env.ISABI_APP_SRC ? join(process.env.ISABI_APP_SRC, 'js', 'app.js') : '',
  fileURLToPath(new URL('../../isabi-app/js/app.js', import.meta.url)),
  fileURLToPath(new URL('../app/js/app.js', import.meta.url))
].filter(p => p && existsSync(p));
let APP_JS = '';
let APP_SRC = '';
for (const p of APP_JS_CANDIDATES) {
  const src = readFileSync(p, 'utf8');
  if (src.includes('// <unchanged-key-glue>') && src.includes('// <row-sync-client>') && src.includes('// <row-sync-glue>')) { APP_JS = p; APP_SRC = src; break; }
}
if (!APP_JS) {
  console.error(`No app.js with the "nothing changed" key block found (looked in: ${APP_JS_CANDIDATES.join(', ') || 'nowhere'}).`);
  process.exit(2);
}
function cutBlock(openTag, closeTag) {
  const a = APP_SRC.indexOf(openTag);
  const b = APP_SRC.indexOf(closeTag);
  if (a < 0 || b <= a) { console.error(`${openTag} block not found in ${APP_JS}`); process.exit(2); }
  return APP_SRC.slice(a, b);
}
const RowSyncClient = new Function(`${cutBlock('// <row-sync-client>', '// </row-sync-client>')}\nreturn RowSyncClient;`)();
const ROW_GLUE_SRC = cutBlock('// <row-sync-glue>', '// </row-sync-glue>');
const KEY_GLUE_SRC = cutBlock('// <unchanged-key-glue>', '// </unchanged-key-glue>');
const DOC_KEY = 'mfg_web_store';
function makeRowGlue() {
  return new Function('RowSyncClient', 'CLOUD_DOC_KEY', `
    const ROW_SYNC_CLIENT_ON = true;
    const ROW_MIRROR_MAX_AGE_MS = 12 * 60 * 60 * 1000;
    const ROW_MIRROR_MAX_DELTAS = 400;
    const ROW_SYNC_MAX_STRIKES = 2;
    let _rowMirror = null;
    let _rowAuditReport = null;
    let _rowSyncStrikes = 0;
    let _cloudTrailsOnDemand = false;
    ${ROW_GLUE_SRC}
    return { attach: attachRowSyncRequest, settle: settleRowSyncAnswer, mirror: () => _rowMirror };
  `)(RowSyncClient, DOC_KEY);
}
function makeKeyGlue() {
  return new Function(`
    let _lastSyncedMfgEtag = '';
    let _lastSyncedMfgUnchangedKey = '';
    ${KEY_GLUE_SRC}
    return {
      attach: attachUnchangedKeyRequest,
      note: noteUnchangedKeyAnswer,
      takeEtag: e => { _lastSyncedMfgEtag = String(e || ''); },
      reset: () => { _lastSyncedMfgEtag = ''; _lastSyncedMfgUnchangedKey = ''; },
      etag: () => _lastSyncedMfgEtag,
      key: () => _lastSyncedMfgUnchangedKey
    };
  `)();
}

// ---- D1 over node:sqlite, with a log of what was run and how much was read -------------------------------------------
class Stmt {
  constructor(d1, sql, params = []) { this.d1 = d1; this.sql = sql; this.params = params; }
  bind(...p) {
    if (p.length > 100) throw new Error(`D1 allows 100 bound values per statement, got ${p.length}`);
    return new Stmt(this.d1, this.sql, p);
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
  note(rows) {
    let chars = 0;
    for (const r of rows) for (const v of Object.values(r || {})) if (typeof v === 'string') chars += v.length;
    this.d1.log.push({ sql: this.sql.replace(/\s+/g, ' ').trim(), rows: rows.length, chars });
  }
  async first() {
    if (this.d1.failOn && this.d1.failOn.test(this.sql)) throw new Error('gate: statement refused');
    const r = this.d1.db.prepare(this.sql).get(...this.args()) || null;
    this.note(r ? [r] : []);
    return r;
  }
  async all() {
    if (this.d1.failOn && this.d1.failOn.test(this.sql)) throw new Error('gate: statement refused');
    if (/^\s*(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP)/i.test(this.sql)) {
      const r = await this.run();
      return { results: [], meta: r.meta };
    }
    const rows = this.d1.db.prepare(this.sql).all(...this.args());
    this.note(rows);
    return { results: rows };
  }
  async run() {
    const r = this.d1.db.prepare(this.sql).run(...this.args());
    this.d1.log.push({ sql: this.sql.replace(/\s+/g, ' ').trim(), rows: 0, chars: 0, write: true });
    return { success: true, meta: { changes: Number(r.changes) } };
  }
}
class D1 {
  constructor() { this.db = new DatabaseSync(':memory:'); this.log = []; this.failOn = null; }
  prepare(sql) { return new Stmt(this, sql); }
  async batch(stmts) {
    this.db.exec('BEGIN');
    try {
      const out = [];
      for (const s of stmts) out.push(await s.all());
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  exec(sql) { this.db.exec(sql); }
  one(sql, ...p) { return this.db.prepare(sql).get(...p) || null; }
  rows(sql, ...p) { return this.db.prepare(sql).all(...p); }
  run(sql, ...p) { return this.db.prepare(sql).run(...p); }
}

// The time only moves when the gate says so: a key's age is part of what is tested.
const RealDate = Date;
let fakeNow = RealDate.parse('2026-11-30T08:00:10.000Z');
class GateDate extends RealDate {
  constructor(...a) { if (a.length) super(...a); else super(fakeNow); }
  static now() { return fakeNow; }
}
globalThis.Date = GateDate;
const tick = (ms = 1000) => { fakeNow += ms; };
const MIN = 60000;

const errors = [];
const realError = console.error;
console.error = (...a) => { errors.push(a.map(String).join(' ')); };

const SCHEMA_SQL = readFileSync(new URL('../migrations/0001_schema.sql', import.meta.url), 'utf8');
const SHELL = effectiveMinSyncShellVer() || DEPLOYED_SHELL_VER || '19.6.440';
let clock = RealDate.parse('2026-11-30T08:00:00.000Z');
const nextTs = () => { clock += 1000; return new RealDate(clock).toISOString(); };
const TICKET = { sub: 'u1', role: 'Full Access (Owner)', companies: 'All', email: 'owner@example.test', build_ticket: true };

async function makeWorld() {
  const d1 = new D1();
  d1.exec(SCHEMA_SQL);
  const env = { DB: d1, ISABI_JWT_SECRET: 'sync-unchanged-edge-offline-test-secret-' + Math.random().toString(36).slice(2) };
  const seat = async (id, name, email, role, cos) => {
    d1.run('INSERT INTO users (id, full_name, email, role, companies) VALUES (?,?,?,?,?)', id, name, email, role, cos);
    d1.run('INSERT INTO auth_sessions (id, user_id, email, full_name, role, companies) VALUES (?,?,?,?,?,?)', 'sess-' + id, id, email, name, role, cos);
    return signEdgeSession({ sid: 'sess-' + id, sub: id, email, name, role, companies: cos }, env);
  };
  const tok = {
    owner: await seat('u1', 'Owner Seat', 'owner@example.test', 'Full Access (Owner)', 'All'),
    wtc: await seat('u7', 'WTC Entry', 'wtc.entry@example.test', 'Entry', 'WTC'),
    bbc: await seat('u8', 'BBC Entry', 'bbc.entry@example.test', 'Entry', 'BBConstruction')
  };
  async function api(routePath, { method = 'POST', body, token = tok.owner, headers = {} } = {}) {
    const tasks = [];
    const raw = body !== undefined ? JSON.stringify(body) : undefined;
    const req = new Request(`https://example.test/app/api/${routePath}`, {
      method,
      headers: Object.assign({ 'Content-Type': 'application/json', 'CF-Connecting-IP': '10.9.0.5', 'X-ISABI-Shell': SHELL, 'X-ISABI-Session': token }, headers),
      body: method === 'GET' ? undefined : raw
    });
    const from = d1.log.length;
    const res = await onRequest({ request: req, env, params: { route: routePath.split('?')[0].split('/') }, waitUntil: p => tasks.push(p) });
    await Promise.all(tasks);
    const txt = await res.text();
    let json = null;
    try { json = JSON.parse(txt); } catch (_) {}
    return { status: res.status, json, txt, ran: d1.log.slice(from) };
  }
  async function ticketAction(action) {
    const body = { action };
    const raw = JSON.stringify(body);
    const res = await handleRowStore(
      new Request('https://example.test/app/api/row_store', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: raw }),
      env, TICKET, body, raw.length, { parseError: false, emptyBody: false }
    );
    return { status: res.status, json: await res.json() };
  }
  async function ticketRead(body) {
    const from = d1.log.length;
    const res = await handleSync(
      new Request('https://example.test/app/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ISABI-Shell': SHELL }, body: JSON.stringify(body) }),
      env, TICKET, body, { waitUntil() {} }
    );
    return { status: res.status, json: await res.json(), ran: d1.log.slice(from) };
  }
  const head = () => d1.one("SELECT payload_json, updated_at, rev FROM edge_kv_store WHERE doc_key = 'mfg_web_store'");
  // A save as an older device sends it (changed entries only, or the whole document).
  async function save(docPatch, { token = tok.owner, delta = true } = {}) {
    tick(1000);
    const doc = Object.assign({ minShellVer: SHELL, updatedAt: nextTs(), updatedBy: 'gate@example.test' }, delta ? { _deltaPatch: 1 } : {}, docPatch);
    const res = await api('sync', { token, body: { op: 'patch', key: '', ackOnly: true, ifMatchUpdatedAt: head() ? head().updated_at : '', patch: { [DOC_KEY]: doc } } });
    if (!res.json || res.json.ok !== true || res.json.conflict) throw new Error(`gate: a save did not land: ${res.txt.slice(0, 300)}`);
    return res;
  }
  return { d1, env, tok, api, ticketAction, ticketRead, head, save };
}

// ---- a device, as the app asks ---------------------------------------------------------------------------------------
// shape 'row': row sync and lighter entries (today's shell); 'trails': lighter entries only (a page that stopped
// asking for partial answers); 'plain': neither (`?rowsync=0`).
// An answer without its key: the short answer and the whole read must agree on every other field, in order.
const strip = j => {
  const c = Object.assign({}, j);
  delete c.unchangedKey;
  return JSON.stringify(c);
};
const isEntryRead = e => /FROM store_rows WHERE doc_key = \?1$/.test(e.sql) || /doc_key LIKE/.test(e.sql) || /FROM store_row_index/.test(e.sql);
// The short answer is told from the whole read by what was run for it, not by anything in it (the two answers carry
// the same fields): the whole read always reads the stored document's rows, the short answer never does.
const shortWay = (json, ran, sentKey) => Boolean(json && json.notModified === true && sentKey && ran.filter(isEntryRead).length === 0);
const isShort = r => shortWay(r.json, r.ran, true);
const SHORT_STATEMENTS = 6;

let pass = 0;
let fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${detail !== undefined ? '  -> ' + JSON.stringify(detail).slice(0, 1600) : ''}`); }
}

const tally = { asks: 0, short: 0, twinDiff: [], shortEntryReads: 0, shortChars: 0, longChars: 0, longAsks: 0 };

class Device {
  constructor(world, token, shape, name) {
    this.w = world; this.token = token; this.shape = shape; this.name = name;
    this.rg = makeRowGlue();
    this.kg = makeKeyGlue();
    this.scopeKey = `scope-${name}`;
    this.doc = null;
  }
  body({ sendEtag = true } = {}) {
    const body = { op: 'get_mfg', doc: DOC_KEY };
    if (sendEtag) this.kg.attach(body);
    let sent = null;
    if (this.shape === 'row') sent = this.rg.attach(body, this.scopeKey, { cursor: true, audit: false, report: false });
    else if (this.shape === 'trails') body.noTrails = true;
    return { body, sent };
  }
  // One ask as the app makes it. `twin`: the same ask is made again without the key, and the two answers compared.
  async ask({ twin = true, mutate = null, headers = {} } = {}) {
    const { body, sent } = this.body();
    if (mutate) mutate(body);
    const res = await this.w.api('sync', { token: this.token, body, headers });
    const j = res.json || {};
    const short = shortWay(j, res.ran, body.ifUnchangedKey);
    tally.asks += 1;
    const entryReads = res.ran.filter(isEntryRead).length;
    const chars = res.ran.reduce((n, e) => n + e.chars, 0);
    let twinJson = null;
    let twinCold = false;
    if (twin && body.ifUnchangedKey) {
      const tBody = JSON.parse(JSON.stringify(body));
      delete tBody.ifUnchangedKey;
      // The twin reads the store from the database, never from the copy this process holds in memory: that copy is
      // matched on the head row alone, as the key is, and would agree with the short answer whatever the rows held.
      forgetRowStoreMemo();
      const tRes = await this.w.api('sync', { token: this.token, body: tBody, headers });
      twinJson = tRes.json || {};
      twinCold = tRes.ran.some(e => /FROM store_rows WHERE doc_key = \?1$/.test(e.sql));
      tally.longAsks += 1;
      tally.longChars += tRes.ran.reduce((n, e) => n + e.chars, 0);
      if (short) {
        tally.short += 1;
        tally.shortEntryReads += entryReads;
        tally.shortChars += chars;
        if (!twinCold || strip(j) !== strip(twinJson)) tally.twinDiff.push({ dev: this.name, twinCold, short: strip(j), long: strip(twinJson) });
      } else if (strip(j) !== strip(twinJson) && !j.rowDelta && !twinJson.rowDelta) {
        // Not the short way: the key changed nothing about the answer. (An answer with changed entries is settled
        // into the device's copy below and cannot be asked for twice; its twin is compared by etag.)
        tally.twinDiff.push({ dev: this.name, notShort: true, got: strip(j).slice(0, 300), long: strip(twinJson).slice(0, 300) });
      } else if ((j.rowDelta || twinJson.rowDelta) && String(j.etag) !== String(twinJson.etag)) {
        tally.twinDiff.push({ dev: this.name, notShort: true, etag: j.etag, long: twinJson.etag });
      }
    } else if (short) {
      tally.short += 1;
      tally.shortEntryReads += entryReads;
      tally.shortChars += chars;
    }
    // The device's side of the answer, as doSync does it.
    if (this.shape === 'row' && sent !== undefined && !this.rg.settle(j, this.scopeKey, sent)) {
      this.kg.reset();
      return this.ask({ twin: false });
    }
    if (j.notModified === true) {
      this.kg.note(j);
    } else if (j.etag) {
      if (j.docs && j.docs[DOC_KEY]) this.doc = j.docs[DOC_KEY];
      this.kg.takeEtag(j.etag);
      this.kg.note(j);
    }
    return { json: j, short, kind: j.notModified ? 'notModified' : (j.rowDelta ? 'partial' : 'whole'), ran: res.ran, entryReads, chars, twin: twinJson, twinCold, req: body };
  }
}

function seedDoc() {
  const pad = 'Ready-mix delivery, pump on site, slump checked at the gate. '.repeat(3);
  const sales = [];
  for (let i = 0; i < 240; i++) sales.push({ id: `st-wtc-${i}`, company: 'WTC', date: '2026-11-20', customer: `ZzCust ${i % 17}`, total: 100 + i, notes: pad, source: 'app' });
  for (let i = 0; i < 60; i++) sales.push({ id: `st-bbc-${i}`, company: 'BBConstruction', date: '2026-11-20', customer: `ZzBbcCust ${i % 7}`, total: 300 + i, notes: 'BBC-ONLY-MARKER ' + pad, source: 'app' });
  return {
    minShellVer: SHELL,
    updatedAt: nextTs(),
    updatedBy: 'build@example.test',
    lbpFxRate: 89500,
    users: [
      { id: 'u1', email: 'owner@example.test', name: 'Owner Seat', role: 'Full Access (Owner)', companies: 'All' },
      { id: 'u7', email: 'wtc.entry@example.test', name: 'WTC Entry', role: 'Entry', companies: 'WTC' },
      { id: 'u8', email: 'bbc.entry@example.test', name: 'BBC Entry', role: 'Entry', companies: 'BBConstruction' }
    ],
    customRecords: {
      sales_tickets: sales,
      expenses: [
        { id: 'ex-live-trail', company: 'WTC', date: '2026-11-21', supplier: 'ZzSupplier One', amount: 80, source: 'app', modified_at: '2026-11-22T09:00:00.000Z',
          _pre_void_orig: { supplier: 'ZzSupplier One', amount: 75 },
          _pre_void_edits: [{ at: '2026-11-22T09:00:00.000Z', by: 'Owner Seat', changes: { amount: { from: 75, to: 80 } } }] },
        { id: 'ex-bbc', company: 'BBConstruction', date: '2026-11-21', supplier: 'ZzBbcSupplier', amount: 66, notes: 'BBC-ONLY-MARKER', source: 'app' }
      ]
    },
    kioskPunches: [
      { id: 'kp-1', company: 'WTC', staff: 'ZzStaff One', date: '2026-11-25', direction: 'IN', time: '08:00', punched_at: '2026-11-25T08:00:00Z' },
      { id: 'kp-bbc-1', company: 'BBConstruction', staff: 'ZzBbcStaff', date: '2026-11-25', direction: 'IN', time: '08:05', punched_at: '2026-11-25T08:05:00Z' }
    ],
    workSchedules: { shiftTypes: [{ id: 'sh-day', company: 'WTC', shift_code: 'DAY', updated_at: '2026-11-01T00:00:00.000Z' }], policyGroups: [], companyPolicyDefaults: {}, staffRules: {} }
  };
}

const W = await makeWorld();
await W.save(seedDoc(), { delta: false });
await W.save({ lbpFxRate: 89510 });

// ---------------------------------------------------------------------------------------------------------------------
console.log('\n[1. A document at the head: no key issued, none honoured]');
{
  const dev = new Device(W, W.tok.owner, 'row', 'pre-owner');
  const first = await dev.ask();
  const second = await dev.ask();
  ok('1a. the rows are not the master yet', !isRowsHead(W.head().payload_json));
  ok('1b. a whole read carries no key', first.kind === 'whole' && first.json.unchangedKey === undefined, Object.keys(first.json));
  ok('1c. "nothing changed" the long way, and still no key', second.kind === 'notModified' && second.json.unchangedKey === undefined && second.short === false && dev.kg.key() === '');
  const made = `${MFG_UNCHANGED_KEY_VER}.${Math.floor(Date.now() / MIN).toString(36)}.${'0'.repeat(32)}`;
  const forged = await dev.ask({ twin: false, mutate: b => { b.ifUnchangedKey = made; } });
  ok('1d. a key sent anyway is not honoured', forged.kind === 'notModified' && forged.short === false && forged.entryReads > 0);
}

const cut = await W.ticketAction('reset').then(() => W.ticketAction('cutover'));
if (!cut.json || cut.json.ok !== true || !isRowsHead(W.head().payload_json)) {
  realError('The gate could not switch its store over to rows:', JSON.stringify(cut.json).slice(0, 400));
  process.exit(2);
}

console.log('\n[2. The rows are the master: the short answer]');
const owner = new Device(W, W.tok.owner, 'row', 'owner');
const wtc = new Device(W, W.tok.wtc, 'row', 'wtc');
const bbc = new Device(W, W.tok.bbc, 'row', 'bbc');
const wtcTrails = new Device(W, W.tok.wtc, 'trails', 'wtc-trails');
const wtcPlain = new Device(W, W.tok.wtc, 'plain', 'wtc-plain');
const ALL = [owner, wtc, bbc, wtcTrails, wtcPlain];
{
  const first = await owner.ask();
  ok('2a. the first read is whole and carries a key', first.kind === 'whole' && /^u1\.[0-9a-z]+\.[0-9a-f]{32}$/.test(String(first.json.unchangedKey)) && owner.kg.key() === first.json.unchangedKey, first.json.unchangedKey);
  const second = await owner.ask();
  ok('2b. the next ask sends the etag and the key', second.req.ifNoneMatchEtag === first.json.etag && second.req.ifUnchangedKey === first.json.unchangedKey);
  ok('2c. it is answered "nothing changed" the short way', second.kind === 'notModified' && second.short === true, second.json);
  ok('2d. from six statements in one batch, none of them reading an entry or the index',
    second.ran.filter(e => !/auth_sessions|FROM users WHERE id|role_tab_policies|doc_key = 'mfg_web_store' LIMIT 1|SELECT 1 AS ok/.test(e.sql)).length === SHORT_STATEMENTS && second.entryReads === 0,
    second.ran.map(e => e.sql.slice(0, 90)));
  ok('2e. the same ask without the key reads every entry from the database (the whole read)', second.twin && second.twin.notModified === true && second.twinCold === true);
  ok('2f. the two answers are the same, field for field', strip(second.json) === strip(second.twin), { s: strip(second.json), l: strip(second.twin) });
  ok('2g. the short answer carries what a device needs: etag, the document\'s updatedAt, where the index stands',
    second.json.etag === first.json.etag && second.json.updatedAt === first.json.docs[DOC_KEY].updatedAt && second.json.rowSyncV1 === true
    && second.json.rowSync && second.json.rowSync.rev === first.json.rowSync.rev && second.json.rowSync.epoch === first.json.rowSync.epoch && second.json.trailsOnDemand === true,
    second.json);
  ok('2h. the short answer hands back the same key, never a newer one', second.json.unchangedKey === first.json.unchangedKey && owner.kg.key() === first.json.unchangedKey);
  for (const d of [wtc, bbc, wtcTrails, wtcPlain]) await d.ask();
  const again = [];
  for (const d of ALL) again.push(await d.ask());
  ok('2i. every seat in every request shape gets the short answer on its second ask', again.every(a => a.short && a.entryReads === 0), again.map(a => [a.kind, a.short]));
  ok('2j. a seat limited to one company and a page that asks nothing of the index are answered as their whole reads are',
    again[3].json.rowSync === undefined && again[3].json.trailsOnDemand === true && again[4].json.rowSync === undefined && again[4].json.trailsOnDemand === undefined, [again[3].json, again[4].json]);
  // The whole read in a Worker that has not read the store yet (no copy in memory), against the short answer.
  forgetRowStoreMemo();
  const coldBody = JSON.parse(JSON.stringify(again[0].req));
  delete coldBody.ifUnchangedKey;
  const cold = await W.api('sync', { token: W.tok.owner, body: coldBody });
  const shortChars = again[0].ran.reduce((n, e) => n + e.chars, 0);
  const coldChars = cold.ran.reduce((n, e) => n + e.chars, 0);
  ok('2k. the short answer reads a fraction of what a whole read from the database does', cold.json.notModified === true && shortChars * 20 < coldChars, { short: shortChars, whole: coldChars });
}

console.log('\n[3. A device that sends no key]');
{
  const old = new Device(W, W.tok.wtc, 'row', 'old-shell');
  await old.ask();
  const body = { op: 'get_mfg', doc: DOC_KEY, ifNoneMatchEtag: old.kg.etag(), noTrails: true };
  const res = await W.api('sync', { token: W.tok.wtc, body });
  ok('3a. an etag alone is answered the long way, as before', res.json.notModified === true && res.ran.filter(isEntryRead).length > 0 && res.json.etag === old.kg.etag());
  ok('3b. the long answer offers a key', typeof res.json.unchangedKey === 'string');
  const legacy = await W.api('sync', { token: W.tok.wtc, body: { op: 'get_mfg', doc: DOC_KEY } });
  ok('3c. an ask with nothing gets the whole document', Boolean(legacy.json.docs && legacy.json.docs[DOC_KEY]) && legacy.json.notModified === undefined);
  ok('3d. no answer carries a field the whole read did not have before, beyond the key itself', !('viaUnchangedKey' in res.json) && !('viaUnchangedKey' in legacy.json));
}

console.log('\n[4. What ends a key]');
{
  const settle = async () => { for (const d of ALL) { await d.ask(); await d.ask(); } };
  const allShort = async () => { const r = []; for (const d of ALL) r.push(await d.ask()); return r; };
  await settle();
  ok('4a. settled: every device is on the short answer', (await allShort()).every(a => a.short));

  // A save of the seat's own company.
  await W.save({ customRecords: { sales_tickets: [{ id: 'st-wtc-3', company: 'WTC', date: '2026-11-20', customer: 'ZzCust 3', total: 4321, source: 'app' }] } });
  let r = await allShort();
  ok('4b. after a WTC save no device is answered the short way', r.every(a => !a.short), r.map(a => [a.kind, a.short]));
  ok('4c. the WTC seats and the Owner are handed the change', r[0].kind !== 'notModified' && r[1].kind !== 'notModified' && r[3].kind !== 'notModified' && r[4].kind !== 'notModified');
  // Every save restamps the document (`updatedAt`), so every seat's document is another one after any save.
  ok('4d. the other company\'s seat is handed the new stamp and none of the WTC entry, with a new key',
    r[2].kind === 'partial' && !JSON.stringify(r[2].json).includes('4321') && typeof r[2].json.unchangedKey === 'string' && r[2].json.unchangedKey !== r[2].req.ifUnchangedKey,
    { kind: r[2].kind, keys: Object.keys(r[2].json) });
  r = await allShort();
  ok('4e. and the ask after that is short again for all', r.every(a => a.short), r.map(a => [a.kind, a.short]));

  // A top-level part.
  await W.save({ lbpFxRate: 90000 });
  r = await allShort();
  ok('4f. a top-level part saved: no short answer, every seat handed the change', r.every(a => !a.short && a.kind !== 'notModified'), r.map(a => [a.kind, a.short]));
  await settle();

  // The overlay's inputs, each changed with no stamp of its own moving.
  const wsBefore = W.d1.one("SELECT updated_at, rev FROM edge_kv_store WHERE doc_key = 'work_schedules'");
  W.d1.run("INSERT INTO edge_kv_store (doc_key, payload_json, updated_at, updated_by, rev) VALUES ('work_schedules', ?, '2026-11-30T00:00:00.000Z', 'gate', 1) ON CONFLICT(doc_key) DO UPDATE SET payload_json = excluded.payload_json",
    JSON.stringify({ shiftTypes: [{ id: 'sh-day', company: 'WTC', shift_code: 'DAY', updated_at: '2026-12-02T00:00:00.000Z', start: '07:00' }], policyGroups: [], companyPolicyDefaults: {}, staffRules: {} }));
  r = await allShort();
  ok('4g. the work schedules document rewritten: no short answer; the seats that see the shift are handed it', r.every(a => !a.short) && r[0].kind !== 'notModified' && r[1].kind !== 'notModified' && JSON.stringify(wtc.doc || {}).length > 0, r.map(a => [a.kind, a.short]));
  await settle();
  W.d1.run("UPDATE edge_kv_store SET payload_json = replace(payload_json, '07:00', '06:30') WHERE doc_key = 'work_schedules'");
  r = await allShort();
  const wsAfter = W.d1.one("SELECT updated_at, rev FROM edge_kv_store WHERE doc_key = 'work_schedules'");
  ok('4h. its text changed under the same stamp and revision: no short answer', r.every(a => !a.short) && r[1].kind !== 'notModified'
    && (!wsBefore || (wsBefore.updated_at === wsAfter.updated_at && wsBefore.rev === wsAfter.rev)), { r: r.map(a => [a.kind, a.short]), wsBefore, wsAfter });
  await settle();
  W.d1.run("UPDATE users SET payload_json = ? WHERE id = 'u7'", JSON.stringify({ idle_lock_min: 15 }));
  r = await allShort();
  ok('4i. a seat\'s lock setting changed: no short answer', r.every(a => !a.short), r.map(a => [a.kind, a.short]));
  await settle();
  // A seat's record changed in a way no answer shows (a face enrolled, a PIN re-hashed at sign-in): such a write does
  // not restamp the store, and before keys no other seat could tell it had happened. It must not end anyone's key.
  W.d1.run("UPDATE users SET payload_json = ? WHERE id = 'u8'", JSON.stringify({ face_enrolled_at: '2026-11-30T09:00:00Z', pin_hash: 'p'.repeat(64) }));
  r = await allShort();
  ok('4i2. another seat\'s record changed where no answer shows it: every key stands, so no seat can tell', r.every(a => a.short), r.map(a => [a.kind, a.short]));
  W.d1.run("INSERT INTO alert_rules (id, kind, payload_json, updated_at) VALUES ('ar-gate-1', 'custom', ?, '2026-11-30T00:00:00.000Z')", JSON.stringify({ id: 'ar-gate-1', company: 'WTC', metric: 'till', updated_at: '2026-11-30T00:00:00.000Z' }));
  r = await allShort();
  ok('4j. an alert rule added: no short answer; the seats that see it are handed it', r.every(a => !a.short) && r[0].kind !== 'notModified' && r[1].kind !== 'notModified', r.map(a => [a.kind, a.short]));
  await settle();

  // The seat itself.
  W.d1.run("UPDATE users SET companies = 'WTC, BBConstruction' WHERE id = 'u7'");
  r = await allShort();
  ok('4k. the seat\'s companies changed: its devices are not answered the short way and are handed the wider document',
    !r[1].short && !r[3].short && !r[4].short && r[1].kind === 'whole' && JSON.stringify(wtc.doc).includes('BBC-ONLY-MARKER'), r.map(a => [a.kind, a.short]));
  ok('4l. the seats whose rights did not change stay on the short answer', r[0].short && r[2].short);
  W.d1.run("UPDATE users SET companies = 'WTC' WHERE id = 'u7'");
  r = await allShort();
  ok('4m. narrowed again: the whole document, without the other company', !r[1].short && r[1].kind === 'whole' && !JSON.stringify(wtc.doc).includes('BBC-ONLY-MARKER'));
  await settle();
  W.d1.run("INSERT INTO edge_kv_store (doc_key, payload_json, updated_at, updated_by, rev) VALUES ('role_tab_policies', ?, '2026-11-30T00:00:00.000Z', 'gate', 1) ON CONFLICT(doc_key) DO UPDATE SET payload_json = excluded.payload_json", JSON.stringify({ Entry: { tabs: ['sales'] } }));
  r = await allShort();
  ok('4n. the role policies changed (part of every session): no short answer for anyone', r.every(a => !a.short), r.map(a => [a.kind, a.short]));
  await settle();

  // The index line's switch.
  W.d1.run("UPDATE store_row_meta SET mode = 0 WHERE doc_key = 'mfg_web_store'");
  r = await allShort();
  ok('4o. the index switched off (history travels again): devices that asked for lighter entries are not answered the short way',
    !r[0].short && !r[1].short && !r[3].short && r[4].short, r.map(a => [a.kind, a.short]));
  W.d1.run("UPDATE store_row_meta SET mode = 2 WHERE doc_key = 'mfg_web_store'");
  await settle();
  W.d1.run("UPDATE store_row_meta SET audit_bad = 1 WHERE doc_key = 'mfg_web_store'");
  r = await allShort();
  ok('4p. partial answers stopped by a failed comparison: the short answer stands and, like the whole read, names no place in the index',
    r.every(a => a.short) && r[0].json.rowSync === undefined && r[0].twin.rowSync === undefined, r[0].json);
  W.d1.run("UPDATE store_row_meta SET audit_bad = 0 WHERE doc_key = 'mfg_web_store'");
  r = await allShort();
  ok('4q. and names it again once they are back', r[0].short && r[0].json.rowSyncV1 === true);

  // A writer that does not know the index.
  const wr = await W.ticketRead({ op: 'get_mfg', doc: DOC_KEY });
  ok('4r. a build ticket read is whole, never short, and carries no key', Boolean(wr.json.docs) && wr.json.unchangedKey === undefined);
}

console.log('\n[5. What a key is bound to]');
{
  for (const d of ALL) { await d.ask(); await d.ask(); }
  const base = (await wtc.ask()).req;
  const send = async (token, mut) => {
    const b = JSON.parse(JSON.stringify(base));
    mut(b);
    return W.api('sync', { token, body: b });
  };
  const same = await send(W.tok.wtc, () => {});
  ok('5a. the ask repeated as it was: the short answer', isShort(same));
  const otherEtag = await send(W.tok.wtc, b => { b.ifNoneMatchEtag = b.ifNoneMatchEtag.replace(/.$/, c => (c === '0' ? '1' : '0')); });
  ok('5b. the key with another etag: the whole read, and the document', !isShort(otherEtag) && otherEtag.json.notModified === undefined);
  const otherSeat = await send(W.tok.bbc, () => {});
  ok('5c. the key and etag of one seat sent by another: the whole read of that seat\'s own document',
    !isShort(otherSeat) && otherSeat.json.notModified === undefined && !JSON.stringify(otherSeat.json).includes('ZzCust 3'));
  const otherShape = await send(W.tok.wtc, b => { delete b.rowSync; });
  ok('5d. the key under another request shape: the long way', !isShort(otherShape));
  const noTrailsOff = await send(W.tok.wtc, b => { delete b.noTrails; });
  ok('5e. the key without "lighter entries": the long way (the document then carries history)', !isShort(noTrailsOff) && noTrailsOff.json.notModified === undefined);
  const bad = [];
  for (const k of ['', 'u1', 'u1..', 'u2.' + base.ifUnchangedKey.slice(3), base.ifUnchangedKey + '0', base.ifUnchangedKey.toUpperCase(), 12345, null, { a: 1 }, ['u1']]) {
    const r = await send(W.tok.wtc, b => { b.ifUnchangedKey = k; });
    bad.push(r.status === 200 && r.json.notModified === true && !isShort(r));
  }
  ok('5f. a malformed key is simply not a key: the long way, the same answer', bad.every(Boolean), bad);
  const flipped = await send(W.tok.wtc, b => { b.ifUnchangedKey = b.ifUnchangedKey.replace(/.$/, c => (c === '0' ? '1' : '0')); });
  ok('5g. one character of the key changed: the long way', flipped.json.notModified === true && !isShort(flipped));

  // Age.
  const issuedAt = Date.now();
  const k0 = wtc.kg.key();
  tick((MFG_UNCHANGED_KEY_MAX_AGE_MIN - 1) * MIN);
  const young = await wtc.ask();
  ok(`5h. ${MFG_UNCHANGED_KEY_MAX_AGE_MIN - 1} minutes on, the key is still honoured and still the same key`, young.short && wtc.kg.key() === k0);
  tick(1 * MIN);
  const aged = await wtc.ask();
  ok(`5i. at ${MFG_UNCHANGED_KEY_MAX_AGE_MIN} minutes it is not: the whole read answers, with a key of the new minute`,
    !aged.short && aged.kind === 'notModified' && wtc.kg.key() !== k0 && Date.now() - issuedAt === MFG_UNCHANGED_KEY_MAX_AGE_MIN * MIN, { k0, k1: wtc.kg.key() });
  const fresh = await wtc.ask();
  ok('5j. the new key is honoured', fresh.short);
  const future = `${MFG_UNCHANGED_KEY_VER}.${(Math.floor(Date.now() / MIN) + 30).toString(36)}.${wtc.kg.key().split('.')[2]}`;
  const fut = await send(W.tok.wtc, b => { b.ifNoneMatchEtag = wtc.kg.etag(); b.ifUnchangedKey = future; });
  ok('5k. a key dated ahead of the clock is not honoured', !isShort(fut));
}

console.log('\n[6. Never the short way]');
{
  for (const d of ALL) { await d.ask(); await d.ask(); }
  const req = (await owner.ask()).req;
  const tk = await W.ticketRead(JSON.parse(JSON.stringify(req)));
  ok('6a. a build ticket sending a seat\'s etag and key: the whole read', !isShort(tk));
  const demo = await W.api('sync', { token: W.tok.owner, body: JSON.parse(JSON.stringify(req)), headers: { 'X-ISABI-Demo': '1' } });
  ok('6b. the demo header: never short, and no key issued', !isShort(demo) && demo.json.unchangedKey === undefined, Object.keys(demo.json));
  const audit = JSON.parse(JSON.stringify(req));
  audit.rowSync = Object.assign({}, audit.rowSync, { auditResult: { epoch: audit.rowSync.epoch, rev: audit.rowSync.rev, ok: true, rows: 1, bad: 0, sample: '' } });
  const withAudit = await W.api('sync', { token: W.tok.owner, body: audit });
  ok('6c. an ask that carries a comparison result is read whole, and the result is noted', !isShort(withAudit) && withAudit.json.rowAuditNoted === true && withAudit.json.notModified === true);
  const get = await W.api('sync', { token: W.tok.owner, method: 'GET' });
  ok('6d. a GET (no body, so no key) reads whole', Boolean(get.json.docs) && !isShort(get));

  // A document at the head again.
  const restored = await W.ticketAction('restore_document');
  const afterRestore = [];
  for (const d of ALL) afterRestore.push(await d.ask());
  ok('6e. the document made the master again: no short answer, no key', restored.json.ok === true && !isRowsHead(W.head().payload_json)
    && afterRestore.every(a => !a.short && a.json.unchangedKey === undefined) && ALL.every(d => d.kg.key() === ''), afterRestore.map(a => [a.kind, a.short, a.json.unchangedKey]));
  const kept = afterRestore.map(a => a.req.ifUnchangedKey);
  await W.save({ lbpFxRate: 90100 });
  const cut2 = await W.ticketAction('reset').then(() => W.ticketAction('cutover'));
  let stale = 0;
  for (let i = 0; i < ALL.length; i++) {
    const b = ALL[i].body().body;
    b.ifUnchangedKey = kept[i];
    const r = await W.api('sync', { token: ALL[i].token, body: b });
    if (isShort(r)) stale += 1;
  }
  ok('6f. switched over again: keys from before the document came back are worth nothing', cut2.json.ok === true && isRowsHead(W.head().payload_json) && stale === 0, { stale });
  for (const d of ALL) { await d.ask(); await d.ask(); }
  const back = [];
  for (const d of ALL) back.push(await d.ask());
  ok('6g. and the short answer is back for everyone', back.every(a => a.short), back.map(a => [a.kind, a.short]));
}

console.log('\n[7. A read the short way cannot make]');
{
  for (const d of ALL) { await d.ask(); await d.ask(); }
  const errBefore = errors.length;
  W.d1.failOn = /FROM store_row_meta WHERE doc_key = \?1$/;
  const r = await wtcPlain.ask({ twin: false });
  W.d1.failOn = null;
  ok('7a. the batch fails: the whole read answers (a page that asks nothing of the index needs none of it)', !r.short && r.kind === 'notModified' && r.json.etag === wtcPlain.kg.etag(), r.json);
  ok('7b. and it is logged', errors.slice(errBefore).some(e => /could not be answered the short way/.test(e)), errors.slice(errBefore));
  const r2 = await wtcPlain.ask();
  ok('7c. the next ask is short again', r2.short);
}

console.log('\n[8. The documented limit: lines damaged under an untouched head row]');
{
  for (const d of ALL) { await d.ask(); await d.ask(); }
  W.d1.run("UPDATE store_rows SET json = replace(json, 'ZzCust 5', 'ZzCust 5 DAMAGED') WHERE doc_key = 'mfg_web_store' AND bucket = 'cr:sales_tickets' AND row_id = 'st-wtc-5'");
  forgetRowStoreMemo();
  const within = await owner.ask({ twin: false });
  ok('8a. inside the key\'s age the short answer still stands', within.short);
  tick((MFG_UNCHANGED_KEY_MAX_AGE_MIN + 1) * MIN);
  forgetRowStoreMemo();
  const after = await owner.ask({ twin: false });
  ok('8b. past it the whole read reports the store unreadable, and issues no key', !after.short && after.json.storeUnreadable === true && after.json.unchangedKey === undefined, Object.keys(after.json));
  W.d1.run("UPDATE store_rows SET json = replace(json, 'ZzCust 5 DAMAGED', 'ZzCust 5') WHERE doc_key = 'mfg_web_store' AND bucket = 'cr:sales_tickets' AND row_id = 'st-wtc-5'");
  forgetRowStoreMemo();
  for (const d of ALL) { d.kg.reset(); await d.ask({ twin: false }); }
  const healed = await owner.ask();
  ok('8c. the lines put right: reads and short answers as before', healed.short);
}

console.log('\n[9. The whole read checks the short one]');
{
  const minute = Math.floor(Date.now() / MIN).toString(36);
  const issued = { base: 'a'.repeat(64), key: await mfgUnchangedKeyFor('a'.repeat(64), 'etag-now', minute) };
  const heldKey = await mfgUnchangedKeyFor('a'.repeat(64), 'etag-device', minute);
  const errBefore = errors.length;
  const miss = await noteUnchangedKeyMiss({ ifNoneMatchEtag: 'etag-device', ifUnchangedKey: heldKey }, issued, 'etag-now');
  ok('9a. a key that holds for these inputs while the document\'s etag is another: logged', miss === true && errors.slice(errBefore).some(e => /held for a document that changed/.test(e)));
  const fine = await noteUnchangedKeyMiss({ ifNoneMatchEtag: 'etag-device', ifUnchangedKey: await mfgUnchangedKeyFor('b'.repeat(64), 'etag-device', minute) }, issued, 'etag-now');
  ok('9b. a key from other inputs (the usual case after a save): nothing to log', fine === false);
  const sameEtag = await noteUnchangedKeyMiss({ ifNoneMatchEtag: 'etag-now', ifUnchangedKey: issued.key }, issued, 'etag-now');
  ok('9c. the same etag: nothing to log', sameEtag === false);
}

console.log('\n[10. A randomised run]');
{
  // A small generator with a fixed seed: the run is the same every time.
  let s = 0x2f6e2b1;
  const rnd = n => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return s % n; };
  for (const d of ALL) { d.kg.reset(); await d.ask({ twin: false }); await d.ask(); }
  const t0 = { asks: tally.asks, short: tally.short, diff: tally.twinDiff.length };
  let steps = 0;
  let quietAsks = 0;
  let quietShort = 0;
  const changes = [
    async i => W.save({ customRecords: { sales_tickets: [{ id: `st-wtc-${rnd(240)}`, company: 'WTC', date: '2026-11-20', customer: 'ZzCust r', total: 1000 + i, source: 'app' }] } }),
    async i => W.save({ customRecords: { sales_tickets: [{ id: `st-bbc-${rnd(60)}`, company: 'BBConstruction', date: '2026-11-20', customer: 'ZzBbcCust r', total: 2000 + i, source: 'app' }] } }),
    async i => W.save({ customRecords: { expenses: [{ id: `ex-new-${i}`, company: rnd(2) ? 'WTC' : 'BBConstruction', date: '2026-11-22', supplier: 'ZzSupplier r', amount: i, source: 'app' }] } }),
    async i => W.save({ lbpFxRate: 90000 + i }),
    async i => W.save({ kioskPunches: [{ id: `kp-r-${i}`, company: rnd(2) ? 'WTC' : 'BBConstruction', staff: 'ZzStaff r', date: '2026-11-26', direction: 'IN', time: '08:00', punched_at: `2026-11-26T08:${String(i % 60).padStart(2, '0')}:00Z` }] }),
    async i => W.save({ customRecords: { sales_tickets: [{ id: 'st-wtc-9', company: 'WTC', date: '2026-11-20', customer: 'ZzCust 9', total: 9, source: 'app', voided: true, void_reason: 'Entered twice by mistake', voided_by: 'Owner Seat', voided_at: nextTs() }] } }, { token: W.tok.owner }),
    async i => { W.d1.run("UPDATE edge_kv_store SET payload_json = replace(payload_json, 'DAY', 'DAY') || ' ' WHERE doc_key = 'work_schedules'"); return i; },
    async i => { W.d1.run("UPDATE users SET payload_json = ? WHERE id = ?", JSON.stringify({ idle_lock_min: rnd(2) ? 15 : 30, n: i }), rnd(2) ? 'u7' : 'u8'); },
    async () => { tick(rnd(4) * MIN); },
    async () => { tick((MFG_UNCHANGED_KEY_MAX_AGE_MIN + 1) * MIN); },
    async () => {}
  ];
  for (let i = 0; i < 160; i++) {
    const c = rnd(changes.length);
    await changes[c](i);
    steps += 1;
    // Each device asks once (it may be handed the change), then a few more times with nothing happening.
    for (const d of ALL) await d.ask();
    const quiet = 1 + rnd(3);
    for (let q = 0; q < quiet; q++) {
      for (const d of ALL) {
        const a = await d.ask();
        quietAsks += 1;
        if (a.short) quietShort += 1;
      }
    }
  }
  const ran = { steps, asks: tally.asks - t0.asks, short: tally.short - t0.short, quietAsks, quietShort };
  ok(`10a. ${ran.steps} changes, ${ran.asks} asks: every answer equal to the whole read's`, tally.twinDiff.length === t0.diff, tally.twinDiff.slice(0, 2));
  ok('10b. once a device has read after a change, every later ask is a short one', quietAsks > 1000 && quietShort === quietAsks, ran);
  ok('10c. no short answer read an entry, the index or the stored document', tally.shortEntryReads === 0, tally.shortEntryReads);
}

console.log('\n[Totals]');
{
  ok('T1. over the whole gate: no short answer differed from the whole read made beside it', tally.twinDiff.length === 0, tally.twinDiff.slice(0, 3));
  const perShort = Math.round(tally.shortChars / Math.max(1, tally.short));
  const perLong = Math.round(tally.longChars / Math.max(1, tally.longAsks));
  console.log(`  ${tally.asks} asks, ${tally.short} answered the short way; characters read from the database per ask: ${perShort} short, ${perLong} whole (each whole read beside a short answer read the store from the database)`);
  const unexpected = errors.filter(e => !/could not be answered the short way|held for a document that changed|at odds with their commit record|is unreadable/.test(e));
  ok('T2. nothing unexpected was logged as an error', unexpected.length === 0, unexpected.slice(0, 5));
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'}: ${pass} passed, ${fail} failed (verify_sync_unchanged_edge)`);
process.exit(fail === 0 ? 0 : 1);
