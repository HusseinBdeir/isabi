// Offline checks for the Ask investigation spending ledger (functions/_lib/ask_budget.js) on real SQLite (node:sqlite),
// through a D1-shaped shim. Zero network calls, no credentials, synthetic keys only.
// Schema: migrations/0001_schema.sql section "-- Ask ISABI investigation accounting." when present, else the proposal
// build/ask_budget.sql; when both exist they must define the same statements.
// Run: node build/verify_ask_budget.mjs

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import {
  ASK_POLICY_TEMPLATE, askLedgerKey, attemptCostMicros, capsForCompany, compareAskDaily, holdAskAttempt,
  parseAskPolicy, readAskUsage, reconcileAskAttempt, releaseAskAttempt, remainingMicrosOf, reserveAskAttempt,
  settleAskAttempt, sweepStaleAskReservations, tokenCostMicros, worstCaseMicros
} from '../functions/_lib/ask_budget.js';

const __filename = fileURLToPath(import.meta.url);
const ISABI_ROOT = resolve(dirname(__filename), '..');
const MIGRATION = join(ISABI_ROOT, 'migrations', '0001_schema.sql');
const PROPOSAL = join(ISABI_ROOT, 'build', 'ask_budget.sql');
const MARKER = '-- Ask ISABI investigation accounting.';

let sqliteMod = null;
async function sqlite() {
  if (!sqliteMod) {
    const origEmit = process.emitWarning;
    process.emitWarning = (w, ...rest) => (String(w).includes('SQLite') ? undefined : origEmit.call(process, w, ...rest));
    sqliteMod = await import('node:sqlite');
    process.emitWarning = origEmit;
  }
  return sqliteMod;
}

function statementsOf(sqlText) {
  return sqlText.split(/\r?\n/).map(l => l.replace(/--.*$/, '')).join('\n')
    .split(';').map(s => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

// The ask_budget_* statements of the schema, and where they came from.
export function askSchemaStatements() {
  let fromMigration = null;
  if (existsSync(MIGRATION)) {
    const text = readFileSync(MIGRATION, 'utf8');
    const at = text.indexOf(MARKER);
    if (at >= 0) {
      const out = [];
      for (const s of statementsOf(text.slice(at))) {
        if (!/^CREATE (TABLE|INDEX) IF NOT EXISTS \w*ask_budget_/i.test(s)) break;
        out.push(s);
      }
      fromMigration = out;
    }
  }
  const fromProposal = existsSync(PROPOSAL) ? statementsOf(readFileSync(PROPOSAL, 'utf8')) : null;
  if (fromMigration && fromProposal) {
    assert.deepEqual(fromMigration, fromProposal, 'migrations/0001_schema.sql Ask section drifted from build/ask_budget.sql');
  }
  const statements = fromMigration || fromProposal;
  if (!statements || !statements.length) throw new Error('no Ask budget schema found');
  return { statements, source: fromMigration ? 'migrations/0001_schema.sql' : 'build/ask_budget.sql' };
}

export async function freshAskDb(file = ':memory:') {
  const { DatabaseSync } = await sqlite();
  const db = new DatabaseSync(file);
  for (const s of askSchemaStatements().statements) db.exec(s);
  return db;
}

// D1-shaped wrapper: prepare(sql).bind(...).first()/all()/run(). Optional per-statement delay (to interleave
// concurrent callers at every await) and a failure hook (sql) => boolean that throws instead of running.
// D1 binds ?NNN by position; node:sqlite only binds them by name, so bind(a, b) becomes { 1: a, 2: b }.
export function makeD1(db, { delay = 0, fail = null } = {}) {
  const stats = { statements: 0 };
  const params = args => [Object.fromEntries(args.map((v, i) => [String(i + 1), v]))];
  const pause = async () => {
    const ms = typeof delay === 'function' ? delay() : delay;
    await new Promise(r => (ms ? setTimeout(r, ms) : setImmediate(r)));
  };
  const stmt = (sql, args) => ({
    bind: (...a) => stmt(sql, a),
    async first() {
      await pause();
      stats.statements++;
      if (fail && fail(sql)) throw new Error('D1_ERROR: simulated');
      const r = db.prepare(sql).get(...params(args));
      return r ? { ...r } : null;
    },
    async all() {
      await pause();
      stats.statements++;
      if (fail && fail(sql)) throw new Error('D1_ERROR: simulated');
      return { success: true, results: db.prepare(sql).all(...params(args)).map(r => ({ ...r })) };
    },
    async run() {
      await pause();
      stats.statements++;
      if (fail && fail(sql)) throw new Error('D1_ERROR: simulated');
      const r = db.prepare(sql).run(...params(args));
      return { success: true, meta: { changes: Number(r.changes) } };
    }
  });
  return { prepare: sql => stmt(sql, []), stats };
}

export const LEDGER_SECRET = 'test-ledger-key-0123456789abcdef-synthetic';
export const RATE_CARD = {
  version: 'test-2026-12-21',
  currency: 'USD',
  // Synthetic rates. Only the 2.5 flash models are eligible; the others are priced to prove they are never chosen.
  models: {
    'gemini-2.5-flash-lite': { inMicrosPerMTok: 100000, outMicrosPerMTok: 400000 },
    'gemini-2.5-flash': { inMicrosPerMTok: 300000, outMicrosPerMTok: 2500000 },
    'gemini-3.5-flash-lite': { inMicrosPerMTok: 1, outMicrosPerMTok: 1 },
    'gemini-4-hydrogen': { inMicrosPerMTok: 1, outMicrosPerMTok: 1 },
    'gemini-4-argon': { inMicrosPerMTok: 1, outMicrosPerMTok: 1 }
  }
};

export function testPolicy(over = {}) {
  const p = {
    v: 1, enabled: true, provider: 'gemini', dataPolicy: 'paid_no_training',
    models: ['gemini-2.5-flash-lite'], escalateModel: '',
    rateCard: RATE_CARD,
    caps: {
      requestMicros: 5000, dayMicros: 100000, monthMicros: 1000000,
      companyDayMicros: 50000, companyMonthMicros: 500000, seatDayMicros: 20000, seatMonthMicros: 200000
    },
    bounds: { maxInputTokens: 2048, maxOutputTokens: 32, maxAttempts: 1, timeoutMs: 200 },
    alertPct: 80
  };
  for (const [k, v] of Object.entries(over)) {
    p[k] = v && typeof v === 'object' && !Array.isArray(v) && p[k] && typeof p[k] === 'object' && !Array.isArray(p[k])
      ? { ...p[k], ...v } : v;
  }
  return p;
}

export function testEnv(policyOver = {}, extra = {}) {
  return {
    ISABI_ASK_POLICY: JSON.stringify(testPolicy(policyOver)),
    ISABI_ASK_GEMINI_KEY: 'synthetic-provider-key',
    ISABI_ASK_LEDGER_KEY: LEDGER_SECRET,
    ...extra
  };
}

const RATE = { inRate: 100000, outRate: 400000, thinkRate: 400000, maxThinkTokens: 0 };

function attemptArgs(over = {}) {
  return {
    attemptId: over.attemptId || crypto.randomUUID(),
    requestKey: 'r'.repeat(32), seatKey: 's'.repeat(32), companyKey: 'c'.repeat(32),
    provider: 'gemini', model: 'gemini-2.5-flash-lite', kind: 'primary', rateVersion: 'test-2026-12-21', currency: 'USD',
    rate: RATE, maxInTokens: 1000, maxOutTokens: 100, reservedMicros: 1000,
    nowMs: Date.parse('2026-12-21T10:00:00.000Z'),
    caps: {
      requestMicros: 1e9, dayMicros: 1e9, monthMicros: 1e9, companyDayMicros: 1e9, companyMonthMicros: 1e9,
      seatDayMicros: 1e9, seatMonthMicros: 1e9
    },
    maxAttempts: 3,
    ...over
  };
}

// ---- worker side of the multi-connection race ----
if (!isMainThread && workerData && workerData.role === 'ask-budget-race') {
  const { DatabaseSync } = await sqlite();
  const db = new DatabaseSync(workerData.file);
  db.exec('PRAGMA busy_timeout = 15000');
  const gate = new Int32Array(workerData.gate);
  parentPort.postMessage({ ready: true });
  Atomics.wait(gate, 0, 0);
  let res;
  try {
    res = await reserveAskAttempt(makeD1(db), workerData.args);
  } catch (e) {
    res = { ok: false, reason: 'error:' + String(e && e.code || e && e.message || e).slice(0, 60) };
  }
  db.close();
  parentPort.postMessage({ done: true, res });
}

async function raceWorkers(file, argsList) {
  const gate = new SharedArrayBuffer(4);
  const results = [];
  let ready = 0;
  await new Promise((resolveAll, rejectAll) => {
    let done = 0;
    for (const args of argsList) {
      const w = new Worker(new URL(import.meta.url), { workerData: { role: 'ask-budget-race', file, gate, args } });
      w.on('message', m => {
        if (m.ready && ++ready === argsList.length) {
          Atomics.store(new Int32Array(gate), 0, 1);
          Atomics.notify(new Int32Array(gate), 0);
        }
        if (m.done) {
          results.push(m.res);
          if (++done === argsList.length) resolveAll();
        }
      });
      w.on('error', rejectAll);
    }
  });
  return results;
}

let passed = 0;
async function check(label, fn) {
  await fn();
  passed++;
  console.log(`  PASS  ${label}`);
}

async function run() {
  console.log('verify_ask_budget.mjs');

  await check('schema loads from the migration section (or the proposal) and applies twice', async () => {
    const { statements, source } = askSchemaStatements();
    console.log(`        schema source: ${source} (${statements.length} statements)`);
    const db = await freshAskDb();
    for (const s of statements) db.exec(s);
    const names = db.prepare("SELECT name FROM sqlite_master WHERE name LIKE '%ask_budget_%' ORDER BY name").all().map(r => r.name);
    for (const t of ['ask_budget_requests', 'ask_budget_ledger', 'ask_budget_daily']) assert.ok(names.includes(t), t);
    assert.ok(names.filter(n => n.startsWith('idx_')).length >= 5);
    assert.throws(() => db.prepare(`INSERT INTO ask_budget_ledger (attempt_id, request_key, seat_key, company_key, provider, model,
      step, kind, day_key, month_key, rate_version, currency, in_rate, out_rate, think_rate, max_in_tokens, max_out_tokens,
      max_think_tokens, reserved_micros, state, charge_micros, reserved_at) VALUES ('a','r','s','c','gemini','m',1,'primary',
      '2026-12-21','2026-12','v','USD',1,1,1,1,1,0,0,'reserved',0,'t')`).run(), /CHECK/);
  });

  await check('policy: off by default, kill switch, strict v1 parsing, USD only, funding and data attestation', () => {
    assert.deepEqual(parseAskPolicy({}), { ok: false, reason: 'disabled' });
    assert.deepEqual(parseAskPolicy(undefined), { ok: false, reason: 'disabled' });
    assert.equal(parseAskPolicy({ ISABI_ASK_POLICY: JSON.stringify(ASK_POLICY_TEMPLATE) }).reason, 'disabled');
    assert.equal(parseAskPolicy(testEnv()).ok, true);
    assert.equal(parseAskPolicy({ ...testEnv(), ISABI_ASK_POLICY: testPolicy() }).ok, true, 'object env accepted');
    for (const off of ['1', 'true', 'ON']) assert.equal(parseAskPolicy(testEnv({}, { ISABI_ASK_PAID_OFF: off })).reason, 'disabled');
    assert.equal(parseAskPolicy({ ISABI_ASK_POLICY: '{not json' }).reason, 'config_invalid');
    assert.equal(parseAskPolicy(testEnv({ v: 2 })).reason, 'config_invalid');
    assert.equal(parseAskPolicy(testEnv({ enabled: false })).reason, 'disabled');
    assert.equal(parseAskPolicy(testEnv({ enabled: 'true' })).reason, 'disabled');
    assert.equal(parseAskPolicy(testEnv({ extra: 1 })).reason, 'config_invalid');
    assert.equal(parseAskPolicy(testEnv({ caps: { dayMicro: 5 } })).reason, 'config_invalid');
    assert.equal(parseAskPolicy(testEnv({ provider: 'openai' })).reason, 'config_invalid');
    assert.equal(parseAskPolicy(testEnv({ rateCard: { ...RATE_CARD, currency: 'EUR' } })).reason, 'config_invalid');
    assert.equal(parseAskPolicy(testEnv({ rateCard: { ...RATE_CARD, currency: 'usd' } })).reason, 'config_invalid');
    const badRate = r => testEnv({ rateCard: { ...RATE_CARD, models: { 'gemini-2.5-flash-lite': r } } });
    assert.equal(parseAskPolicy(badRate({ inMicrosPerMTok: 0.5, outMicrosPerMTok: 1 })).reason, 'config_invalid');
    assert.equal(parseAskPolicy(badRate({ inMicrosPerMTok: 0, outMicrosPerMTok: 1 })).reason, 'config_invalid');
    assert.equal(parseAskPolicy(badRate({ inMicrosPerMTok: 1 })).reason, 'config_invalid');
    assert.equal(parseAskPolicy(badRate({ inMicrosPerMTok: 1, outMicrosPerMTok: 1, cached: 1 })).reason, 'config_invalid');
    // No configurable thinking allowance: a configured number is never accepted as a bound.
    assert.equal(parseAskPolicy(badRate({ inMicrosPerMTok: 1, outMicrosPerMTok: 1, maxThinkTokens: 512 })).reason, 'config_invalid');
    assert.equal(parseAskPolicy(badRate({ inMicrosPerMTok: 1, outMicrosPerMTok: 1, thinkMicrosPerMTok: 1 })).reason, 'config_invalid');
    const r0 = parseAskPolicy(testEnv()).policy.rates.get('gemini-2.5-flash-lite');
    assert.deepEqual({ ...r0 }, { inRate: 100000, outRate: 400000, thinkRate: 400000, maxThinkTokens: 0 });
    assert.equal(parseAskPolicy(testEnv({ bounds: { maxAttempts: 4 } })).reason, 'config_invalid');
    assert.equal(parseAskPolicy(testEnv({ bounds: { timeoutMs: 60000 } })).reason, 'config_invalid');
    assert.equal(parseAskPolicy(testEnv({ caps: { dayMicros: -1 } })).reason, 'config_invalid');
    assert.equal(parseAskPolicy(testEnv({ dataPolicy: undefined })).reason, 'policy_unverified');
    assert.equal(parseAskPolicy(testEnv({ dataPolicy: 'free_tier' })).reason, 'policy_unverified');
    assert.equal(parseAskPolicy(testEnv({ caps: { dayMicros: 0 } })).reason, 'not_funded');
    assert.equal(parseAskPolicy(testEnv({ caps: { requestMicros: 0 } })).reason, 'not_funded');
    assert.equal(parseAskPolicy(testEnv({ caps: { monthMicros: undefined } })).reason, 'not_funded');
    const p = parseAskPolicy(testEnv()).policy;
    assert.equal(p.currency, 'USD');
    assert.equal(p.bounds.staleMs, 600000);
  });

  await check('policy: company caps use lowercase canonical keys and reject duplicates', () => {
    const p = parseAskPolicy(testEnv({ caps: { companyDayMicros: 0, companies: { WTC: { dayMicros: 7000 } } } })).policy;
    assert.equal(capsForCompany(p, 'wtc').companyDayMicros, 7000);
    assert.equal(capsForCompany(p, 'WTC').companyDayMicros, 7000);
    assert.equal(capsForCompany(p, 'wtc').companyMonthMicros, 500000, 'month falls back to the default');
    assert.equal(capsForCompany(p, 'other').companyDayMicros, 0, 'unlisted company keeps the closed default');
    assert.equal(parseAskPolicy(testEnv({ caps: { companies: { WTC: { dayMicros: 1 }, wtc: { dayMicros: 2 } } } })).reason, 'config_invalid');
    assert.equal(parseAskPolicy(testEnv({ caps: { companies: { ' wtc ': { dayMicros: 1 }, wtc: { dayMicros: 2 } } } })).reason, 'config_invalid');
    assert.equal(parseAskPolicy(testEnv({ caps: { companies: { '': { dayMicros: 1 } } } })).reason, 'config_invalid');
    assert.equal(parseAskPolicy(testEnv({ caps: { companies: { wtc: { dayMicros: 1, seatMicros: 1 } } } })).reason, 'config_invalid');
  });

  await check('cost math: exact integer ceilings, worst case bounds every usage within the bounds', () => {
    assert.equal(tokenCostMicros(1, 1), 1);
    assert.equal(tokenCostMicros(0, 999999), 0);
    assert.equal(tokenCostMicros(1000000, 100000), 100000);
    assert.equal(tokenCostMicros(3, 333333), 1);
    assert.equal(tokenCostMicros(10000000, 1000000000), 10000000000);
    assert.throws(() => tokenCostMicros(1.5, 1), RangeError);
    assert.throws(() => tokenCostMicros(-1, 1), RangeError);
    const rate = { inRate: 300000, outRate: 2500000, thinkRate: 2500000, maxThinkTokens: 512 };
    const worst = worstCaseMicros(rate, { maxInTokens: 700, maxOutTokens: 32 });
    assert.equal(worst, tokenCostMicros(700, 300000) + tokenCostMicros(32, 2500000), 'worst case allows no thinking');
    let seed = 7;
    const rnd = n => (seed = (seed * 1103515245 + 12345) % 2147483648) % (n + 1);
    for (let i = 0; i < 3000; i++) {
      const used = attemptCostMicros(rate, { inTokens: rnd(700), outTokens: rnd(32), thinkTokens: 0 });
      assert.ok(used <= worst, `usage ${used} > worst ${worst}`);
    }
    assert.ok(attemptCostMicros(rate, { inTokens: 700, outTokens: 32, thinkTokens: 1 }) > worst, 'reported thinking exceeds the reservation');
  });

  await check('ledger keys: 32 hex HMAC, stable per secret, distinct per kind and secret', async () => {
    const a = await askLedgerKey(LEDGER_SECRET, 'seat', 'u_synthetic_1');
    assert.match(a, /^[0-9a-f]{32}$/);
    assert.equal(a, await askLedgerKey(LEDGER_SECRET, 'seat', 'u_synthetic_1'));
    assert.notEqual(a, await askLedgerKey(LEDGER_SECRET, 'company', 'u_synthetic_1'));
    assert.notEqual(a, await askLedgerKey(LEDGER_SECRET + 'x', 'seat', 'u_synthetic_1'));
    assert.notEqual(await askLedgerKey(LEDGER_SECRET, 'request', 'a', 'bc'), await askLedgerKey(LEDGER_SECRET, 'request', 'ab', 'c'));
  });

  await check('reserve: snapshot row, then each ceiling blocks with its own reason and nothing is inserted', async () => {
    const db = await freshAskDb();
    const d1 = makeD1(db);
    const ok = await reserveAskAttempt(d1, attemptArgs({ attemptId: '11111111-1111-4111-8111-111111111111' }));
    assert.deepEqual(ok, { ok: true, attemptId: '11111111-1111-4111-8111-111111111111', step: 1 });
    const row = db.prepare('SELECT * FROM ask_budget_ledger').get();
    assert.equal(row.state, 'reserved');
    assert.equal(row.charge_micros, 1000);
    assert.equal(row.reserved_micros, 1000);
    assert.equal(row.day_key, '2026-12-21');
    assert.equal(row.month_key, '2026-12');
    assert.equal(row.in_rate, 100000);
    assert.equal(row.currency, 'USD');
    const base = attemptArgs().caps;
    const cases = [
      [{ requestMicros: 1999 }, 'request_cap'],
      [{ monthMicros: 1999 }, 'monthly_cap'],
      [{ dayMicros: 1999 }, 'daily_cap'],
      [{ companyDayMicros: 1999 }, 'company_cap'],
      [{ companyMonthMicros: 1999 }, 'company_cap'],
      [{ seatDayMicros: 1999 }, 'seat_cap'],
      [{ seatMonthMicros: 1999 }, 'seat_cap']
    ];
    for (const [capOver, reason] of cases) {
      const res = await reserveAskAttempt(d1, attemptArgs({ caps: { ...base, ...capOver } }));
      assert.deepEqual(res, { ok: false, reason }, JSON.stringify(capOver));
    }
    assert.deepEqual(await reserveAskAttempt(d1, attemptArgs({ maxAttempts: 1 })), { ok: false, reason: 'request_cap' });
    assert.equal(db.prepare('SELECT COUNT(*) n FROM ask_budget_ledger').get().n, 1);
    const other = await reserveAskAttempt(d1, attemptArgs({ requestKey: 'q'.repeat(32), seatKey: 't'.repeat(32), caps: { ...base, seatDayMicros: 1000 } }));
    assert.equal(other.ok, true, 'another seat has its own sublimit');
    assert.equal((await reserveAskAttempt(d1, attemptArgs({ reservedMicros: 0 }))).reason, 'price_missing');
    const u = await readAskUsage(d1, { seatKey: 's'.repeat(32), companyKey: 'c'.repeat(32), nowMs: attemptArgs().nowMs });
    assert.equal(u.dayUsed, 2000);
    assert.equal(u.seatDayUsed, 1000);
    assert.equal(remainingMicrosOf(u, { ...base, seatDayMicros: 1500 }), 500);
  });

  await check('race in one isolate: 25 interleaved requests for 3 allowances, exactly 3 reserve', async () => {
    const db = await freshAskDb();
    let n = 0;
    const d1 = makeD1(db, { delay: () => (n++ % 3) });
    const caps = { ...attemptArgs().caps, dayMicros: 3000 };
    const results = await Promise.all(Array.from({ length: 25 }, (_, i) => reserveAskAttempt(d1, attemptArgs({
      requestKey: String(i).padStart(32, '0'), caps
    }))));
    assert.equal(results.filter(r => r.ok).length, 3);
    assert.ok(results.filter(r => !r.ok).every(r => r.reason === 'daily_cap'));
    assert.equal(db.prepare('SELECT SUM(charge_micros) s FROM ask_budget_ledger').get().s, 3000);
  });

  await check('race across SQLite connections (worker threads): last allowance goes to exactly one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ask-budget-race-'));
    try {
      const file = join(dir, 'ledger.sqlite');
      const db = await freshAskDb(file);
      db.exec('PRAGMA journal_mode = WAL');
      const capsOne = { ...attemptArgs().caps, dayMicros: 1000 };
      const r1 = await raceWorkers(file, Array.from({ length: 8 }, (_, i) => attemptArgs({ requestKey: 'a' + String(i).padStart(31, '0'), caps: capsOne })));
      assert.equal(r1.filter(r => r.ok).length, 1, JSON.stringify(r1));
      assert.ok(r1.filter(r => !r.ok).every(r => r.reason === 'daily_cap'), JSON.stringify(r1));
      const capsFour = { ...attemptArgs().caps, dayMicros: 4000 };
      const r2 = await raceWorkers(file, Array.from({ length: 8 }, (_, i) => attemptArgs({ requestKey: 'b' + String(i).padStart(31, '0'), caps: capsFour })));
      assert.equal(r2.filter(r => r.ok).length, 3, JSON.stringify(r2));
      assert.equal(db.prepare('SELECT SUM(charge_micros) s FROM ask_budget_ledger').get().s, 4000);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('reset boundaries: UTC day and month roll over, month cap spans days', async () => {
    const db = await freshAskDb();
    const d1 = makeD1(db);
    const caps = { ...attemptArgs().caps, dayMicros: 1000, monthMicros: 2000 };
    const at = iso => attemptArgs({ requestKey: iso.replace(/\D/g, '').padEnd(32, '0'), nowMs: Date.parse(iso), caps });
    assert.equal((await reserveAskAttempt(d1, at('2026-12-30T12:00:00.000Z'))).ok, true);
    assert.equal((await reserveAskAttempt(d1, at('2026-12-31T00:00:00.000Z'))).ok, true);
    assert.equal((await reserveAskAttempt(d1, at('2026-12-31T23:59:59.999Z'))).reason, 'monthly_cap');
    assert.equal((await reserveAskAttempt(d1, at('2027-01-01T00:00:00.000Z'))).ok, true);
    assert.equal((await reserveAskAttempt(d1, at('2027-01-01T23:59:59.999Z'))).reason, 'daily_cap');
    assert.equal((await reserveAskAttempt(d1, at('2027-01-02T00:00:00.000Z'))).ok, true);
    assert.equal((await reserveAskAttempt(d1, at('2027-01-03T00:00:00.000Z'))).reason, 'monthly_cap');
  });

  await check('settle once, hold, release, sweep stale, reconcile held exactly once, flag cost over reserve', async () => {
    const db = await freshAskDb();
    const d1 = makeD1(db);
    const env = { DB: d1 };
    const ids = Array.from({ length: 5 }, (_, i) => `2222222${i}-2222-4222-8222-222222222222`);
    for (const id of ids) assert.equal((await reserveAskAttempt(d1, attemptArgs({ attemptId: id, requestKey: id.replace(/-/g, '') }))).ok, true);
    const common = { httpStatus: 200, latencyMs: 12, dispatchedIso: '2026-12-21T10:00:00.010Z', nowIso: '2026-12-21T10:00:00.020Z' };
    const s1 = await settleAskAttempt(d1, { ...common, attemptId: ids[0], rate: RATE, usage: { inTokens: 300, outTokens: 6, thinkTokens: 0 }, outcome: 'ok' });
    assert.deepEqual(s1, { ok: true, actualMicros: 33, overReserve: false });
    const s2 = await settleAskAttempt(d1, { ...common, attemptId: ids[0], rate: RATE, usage: { inTokens: 900, outTokens: 90 }, outcome: 'ok' });
    assert.equal(s2.ok, false, 'second usage report does not settle again');
    assert.equal(db.prepare('SELECT charge_micros c FROM ask_budget_ledger WHERE attempt_id = ?').get(ids[0]).c, 33);
    assert.equal(await releaseAskAttempt(d1, { ...common, attemptId: ids[1], outcome: 'provider_rate_limited', httpStatus: 429 }), true);
    assert.equal(await releaseAskAttempt(d1, { ...common, attemptId: ids[1], outcome: 'provider_rate_limited', httpStatus: 429 }), false);
    assert.equal(await holdAskAttempt(d1, { ...common, attemptId: ids[2], outcome: 'provider_timeout', httpStatus: 0 }), true);
    assert.equal((await settleAskAttempt(d1, { ...common, attemptId: ids[2], rate: RATE, usage: { inTokens: 1, outTokens: 1 }, outcome: 'ok' })).ok, false, 'late usage cannot settle a hold');
    const over = await settleAskAttempt(d1, { ...common, attemptId: ids[3], rate: RATE, usage: { inTokens: 9000, outTokens: 500 }, outcome: 'ok' });
    assert.deepEqual(over, { ok: true, actualMicros: 1100, overReserve: true });
    assert.equal(db.prepare('SELECT alert FROM ask_budget_ledger WHERE attempt_id = ?').get(ids[3]).alert, 1);
    assert.equal(await sweepStaleAskReservations(d1, { nowMs: Date.parse('2026-12-21T10:05:00.000Z'), staleMs: 600000 }), 0);
    assert.equal(await sweepStaleAskReservations(d1, { nowMs: Date.parse('2026-12-21T10:10:00.001Z'), staleMs: 600000 }), 1);
    assert.equal(db.prepare('SELECT state FROM ask_budget_ledger WHERE attempt_id = ?').get(ids[4]).state, 'held');
    const states = Object.fromEntries(db.prepare('SELECT attempt_id, state, charge_micros FROM ask_budget_ledger').all().map(r => [r.attempt_id, [r.state, r.charge_micros]]));
    assert.deepEqual(states[ids[1]], ['released', 0]);
    assert.deepEqual(states[ids[2]], ['held', 1000]);
    assert.deepEqual(await reconcileAskAttempt(env, { attemptId: ids[2], actualMicros: 40 }), { ok: true, overReserve: false });
    assert.deepEqual(await reconcileAskAttempt(env, { attemptId: ids[2], actualMicros: 0 }), { ok: false, reason: 'not_held' });
    assert.deepEqual(await reconcileAskAttempt(env, { attemptId: ids[0], actualMicros: 0 }), { ok: false, reason: 'not_held' });
    assert.deepEqual(await reconcileAskAttempt(env, { attemptId: ids[4], actualMicros: 1.5 }), { ok: false, reason: 'invalid_input' });
    assert.deepEqual(await reconcileAskAttempt({}, { attemptId: ids[4], actualMicros: 1 }), { ok: false, reason: 'accounting_unavailable' });
    const last = db.prepare('SELECT state, charge_micros, settled_by FROM ask_budget_ledger WHERE attempt_id = ?').get(ids[2]);
    assert.deepEqual({ ...last }, { state: 'settled', charge_micros: 40, settled_by: 'reconcile' });
  });

  await check('daily compare: match, held pending, discrepancy, missing, USD only, shared excess needs review', async () => {
    const db = await freshAskDb();
    const d1 = makeD1(db);
    const nowMs = Date.parse('2026-12-21T10:00:00.000Z');
    const env = { DB: d1, ...testEnv() };
    const deps = { now: () => Date.parse('2026-12-22T01:00:00.000Z') };
    const mk = async (id, settleTo) => {
      await reserveAskAttempt(d1, attemptArgs({ attemptId: id, requestKey: id.replace(/-/g, ''), nowMs }));
      if (settleTo !== undefined) {
        await settleAskAttempt(d1, { attemptId: id, rate: RATE, usage: settleTo, outcome: 'ok', httpStatus: 200, latencyMs: 5, dispatchedIso: 'x', nowIso: 'y' });
      }
    };
    await mk('33333333-3333-4333-8333-333333333331', { inTokens: 300, outTokens: 6 });
    await mk('33333333-3333-4333-8333-333333333332', { inTokens: 300, outTokens: 6 });
    const day = '2026-12-21';
    let r = await compareAskDaily(env, { day, providerMicros: 66 }, deps);
    assert.equal(r.status, 'match');
    assert.equal(r.flag, false);
    assert.equal(r.currency, 'USD');
    r = await compareAskDaily(env, { day, providerMicros: 70 }, deps);
    assert.equal(r.status, 'discrepancy');
    assert.equal(r.flag, true);
    assert.equal((await compareAskDaily(env, { day, providerMicros: 70, toleranceMicros: 5 }, deps)).status, 'match');
    assert.equal((await compareAskDaily(env, { day, providerMicros: 60 }, deps)).status, 'discrepancy');
    assert.equal((await compareAskDaily(env, { day }, deps)).status, 'provider_missing');
    assert.equal((await compareAskDaily(env, { day, providerMicros: 66, currency: 'EUR' }, deps)).status, 'currency_mismatch');
    assert.equal((await compareAskDaily(env, { day: '2026-13-01', providerMicros: 0 }, deps)).reason, 'invalid_input');
    await mk('33333333-3333-4333-8333-333333333333');
    r = await compareAskDaily(env, { day, providerMicros: 500 }, deps);
    assert.equal(r.sweptStale, 1, 'stale reservation swept to held before comparing');
    assert.equal(r.status, 'held_pending');
    assert.equal(r.heldMicros, 1000);
    assert.deepEqual(r.heldAttemptIds, ['33333333-3333-4333-8333-333333333333']);
    assert.equal((await compareAskDaily(env, { day, providerMicros: 1100 }, deps)).status, 'discrepancy');
    r = await compareAskDaily(env, { day, providerMicros: 900, shared: true }, deps);
    assert.equal(r.status, 'match_shared');
    assert.equal(r.unattributedMicros, 0);
    r = await compareAskDaily(env, { day, providerMicros: 5066, shared: true }, deps);
    assert.equal(r.status, 'unattributed_review');
    assert.equal(r.unattributedMicros, 4000);
    assert.equal(r.needsReview, true);
    assert.equal((await compareAskDaily(env, { day, providerMicros: 10, shared: true }, deps)).status, 'discrepancy');
    const sharedEnv = { DB: d1, ...testEnv({ sharedKey: true }) };
    assert.equal((await compareAskDaily(sharedEnv, { day, providerMicros: 5066 }, deps)).shared, true, 'shared follows the policy');
    const rows = db.prepare('SELECT * FROM ask_budget_daily').all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'unattributed_review');
    assert.equal(rows[0].provider_micros, 5066);
    const empty = await compareAskDaily(env, { day: '2026-12-20', providerMicros: 0 }, deps);
    assert.equal(empty.status, 'match');
  });

  await check('static: ledger module never logs or fetches, and no column can hold a plaintext identity or text', async () => {
    const src = readFileSync(join(ISABI_ROOT, 'functions/_lib/ask_budget.js'), 'utf8');
    assert.doesNotMatch(src, /console\.|\bfetch\(/);
    const db = await freshAskDb();
    const cols = ['ask_budget_requests', 'ask_budget_ledger', 'ask_budget_daily']
      .flatMap(t => db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name));
    assert.ok(cols.length > 40);
    for (const c of cols) assert.doesNotMatch(c, /prompt|email|user|name|label|answer|text|query|amount|record|^seat$|^company$|request_id/i, c);
  });

  console.log(`\nALL ${passed} ASK BUDGET CHECKS PASSED`);
}

if (isMainThread && process.argv[1] && resolve(process.argv[1]) === __filename) {
  run().catch(e => {
    console.error('FAIL', e && e.stack || e);
    process.exit(1);
  });
}
