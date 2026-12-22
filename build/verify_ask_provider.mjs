// Offline checks for Ask investigation provider routing (functions/_lib/ask_provider.js + ask_provider_gemini.js)
// against the real ledger on node:sqlite. Every provider call is a local mock: global fetch is trapped, there are no
// credentials (synthetic strings only), no records and no paid calls.
// Run: node build/verify_ask_provider.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ASK_REASONS, ASK_TIPS_BY_METRIC, planAskAttempts, runAskProvider, sweepStaleAskReservations, validateAskProviderArgs
} from '../functions/_lib/ask_provider.js';
import {
  GEMINI_ASK_MODELS, buildGeminiTipRequest, isGeminiAskModel, parseGeminiUsage, usageWithinBounds
} from '../functions/_lib/ask_provider_gemini.js';
import { parseAskPolicy } from '../functions/_lib/ask_budget.js';
import { freshAskDb, makeD1, testEnv } from './verify_ask_budget.mjs';

const __filename = fileURLToPath(import.meta.url);
const ISABI_ROOT = resolve(dirname(__filename), '..');

globalThis.fetch = () => {
  throw new Error('network is forbidden in verify_ask_provider');
};

const SEAT = 'u_synth_seat_9f3';
const COMPANY = 'wtc';

function args(over = {}) {
  return {
    requestId: crypto.randomUUID(), seat: SEAT, company: COMPANY, metric: 'margin', period: '2026-11', lang: 'en',
    facts: { direction: 'down', driver: 'cost' }, ...over
  };
}

function geminiBody(tip, usage) {
  const body = { candidates: [{ content: { parts: [{ text: JSON.stringify({ tip }) }] } }] };
  if (usage !== null) body.usageMetadata = usage || { promptTokenCount: 180, candidatesTokenCount: 6, totalTokenCount: 186 };
  return JSON.stringify(body);
}
const ok = (tip, usage) => () => new Response(geminiBody(tip, usage), { status: 200 });
const status = code => () => new Response('{"error":{"code":' + code + '}}', { status: code });
const hang = honorAbort => (url, init) => new Promise((_, reject) => {
  if (honorAbort) init.signal.addEventListener('abort', () => reject(new Error('AbortError')));
});
const slowBody = () => () => new Response(new ReadableStream({ start() {} }), { status: 200 });
const netFail = () => () => Promise.reject(new TypeError('fetch failed'));

function mockFetch(...handlers) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return handlers[Math.min(calls.length, handlers.length) - 1](url, init);
  };
  f.calls = calls;
  return f;
}

async function setup(policyOver = {}, extra = {}, d1Opts = {}) {
  const db = await freshAskDb();
  const d1 = makeD1(db, d1Opts);
  return { db, d1, env: { ...testEnv(policyOver, extra), DB: d1 } };
}

function rows(db, sql = 'SELECT * FROM ask_budget_ledger ORDER BY reserved_at, step') {
  return db.prepare(sql).all().map(r => ({ ...r }));
}

const CONTRACT_KEYS = new Set(['route', 'reason', 'remainingMicros', 'tip', 'alert']);
function assertContract(res, metric = 'margin') {
  for (const k of Object.keys(res)) assert.ok(CONTRACT_KEYS.has(k), `unexpected key ${k}`);
  assert.match(res.reason, /^[a-z_]{1,48}$/);
  assert.ok(Object.hasOwn(ASK_REASONS, res.reason), res.reason);
  assert.ok(res.route === 'local' || res.route === 'gemini');
  assert.ok(res.remainingMicros === null || (Number.isSafeInteger(res.remainingMicros) && res.remainingMicros >= 0));
  assert.equal(typeof res.alert, 'boolean');
  if (res.route === 'gemini') assert.ok(ASK_TIPS_BY_METRIC[metric].includes(res.tip), res.tip);
  else assert.equal(res.tip, undefined);
  return res;
}

function throwingDb() {
  return { prepare() { throw new Error('ledger must not be touched'); } };
}

function primaryPlan(env) {
  const policy = parseAskPolicy(env).policy;
  const input = validateAskProviderArgs(args());
  return planAskAttempts(policy, input, ASK_TIPS_BY_METRIC.margin).primary;
}
function primaryCost(env) {
  return primaryPlan(env).cost;
}
const usage = (inT, outT, extra = {}) => ({
  promptTokenCount: inT, candidatesTokenCount: outT,
  totalTokenCount: inT + outT + (extra.thoughtsTokenCount || 0) + (extra.toolUsePromptTokenCount || 0), ...extra
});

// A check that never settles must fail, not let Node exit 0 on an empty event loop: each check races a ref'd
// 30 s timer, and exiting before the final line is a failure.
let passed = 0;
let finished = false;
process.on('exit', code => {
  if (!finished && code === 0) {
    console.error('FAIL: exited before every check finished');
    process.exitCode = 1;
  }
});
async function check(label, fn) {
  let timer;
  await Promise.race([
    Promise.resolve().then(fn),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`check did not finish: ${label}`)), 30000); })
  ]).finally(() => clearTimeout(timer));
  passed++;
  console.log(`  PASS  ${label}`);
}

async function run() {
  console.log('verify_ask_provider.mjs');

  await check('default OFF: no policy, template, enabled false or kill switch never touch the ledger or network', async () => {
    const f = mockFetch(ok('cost'));
    const cases = [
      {},
      { DB: throwingDb() },
      { ...testEnv({ enabled: false }), DB: throwingDb() },
      { ...testEnv({}, { ISABI_ASK_PAID_OFF: '1' }), DB: throwingDb() }
    ];
    for (const env of cases) {
      assert.deepEqual(assertContract(await runAskProvider(env, args(), { fetch: f })),
        { route: 'local', reason: 'disabled', remainingMicros: null, alert: false });
    }
    assert.equal(f.calls.length, 0);
  });

  await check('configuration reason codes close the route before any ledger write or dispatch', async () => {
    const f = mockFetch(ok('cost'));
    const base = testEnv();
    const cases = [
      [{ ...base, ISABI_ASK_POLICY: '{bad' }, 'config_invalid'],
      [testEnv({ dataPolicy: 'unknown' }), 'policy_unverified'],
      [testEnv({ caps: { dayMicros: 0 } }), 'not_funded'],
      [{ ...base, ISABI_ASK_GEMINI_KEY: '' }, 'key_missing'],
      [{ ...base, ISABI_ASK_GEMINI_KEY: '', GEMINI_API_KEY: 'synthetic-shared' }, 'key_missing'],
      [{ ...base, ISABI_ASK_LEDGER_KEY: 'short' }, 'ledger_key_missing'],
      [testEnv({ models: ['gemini-4-argon'] }), 'no_eligible_model'],
      [testEnv({ models: ['gemini-4-hydrogen'] }), 'no_eligible_model'],
      [testEnv({ models: ['gemini-3.5-flash-lite'] }), 'no_eligible_model'],
      [testEnv({ models: ['gemini-3.8-flash'] }), 'price_missing'],
      [testEnv({ bounds: { maxInputTokens: 64 } }), 'token_bound'],
      [testEnv({ caps: { requestMicros: 1 } }), 'request_cap']
    ];
    for (const [env, reason] of cases) {
      const res = assertContract(await runAskProvider({ ...env, DB: throwingDb() }, args(), { fetch: f }));
      assert.equal(res.reason, reason, reason);
      assert.equal(res.route, 'local');
      assert.equal(res.remainingMicros, null);
    }
    assert.equal((await runAskProvider(base, args(), { fetch: f })).reason, 'accounting_unavailable', 'no DB binding');
    const { env: failing } = await setup({}, {}, { fail: () => true });
    assert.equal((await runAskProvider(failing, args(), { fetch: f })).reason, 'accounting_unavailable');
    const { env: noTables } = await setup();
    noTables.DB = makeD1(await (async () => { const { DatabaseSync } = await import('node:sqlite'); return new DatabaseSync(':memory:'); })());
    assert.equal((await runAskProvider(noTables, args(), { fetch: f })).reason, 'accounting_unavailable', 'migration not applied');
    assert.equal(f.calls.length, 0);
    const { env: shared } = await setup({ sharedKey: true }, { ISABI_ASK_GEMINI_KEY: '', GEMINI_API_KEY: 'synthetic-shared' });
    const fs = mockFetch(ok('cost'));
    assert.equal((await runAskProvider(shared, args(), { fetch: fs })).reason, 'ok', 'shared key only with sharedKey true');
    assert.equal(fs.calls[0].init.headers['x-goog-api-key'], 'synthetic-shared');
  });

  await check('invalid input is refused without a ledger write or dispatch; client model overrides are ignored', async () => {
    const f = mockFetch(ok('cost'));
    const env = { ...testEnv(), DB: throwingDb() };
    const bad = [
      null, { ...args(), requestId: 'not-a-uuid' }, { ...args(), requestId: '6ba7b810-9dad-11d1-80b4-00c04fd430c8' },
      { ...args(), period: '2026-13' }, { ...args(), period: 'current' }, { ...args(), period: '2026-1' },
      { ...args(), lang: 'de' }, { ...args(), metric: 'cash' }, { ...args(), facts: undefined },
      { ...args(), facts: { direction: 'down', driver: 'cost', note: 'x' } }, { ...args(), facts: { direction: 'sideways', driver: 'cost' } },
      { ...args(), facts: { direction: 'down', driver: 'aging' } }, { ...args(), company: 'wtc\n' }, { ...args(), company: ' wtc' },
      { ...args(), company: '' }, { ...args(), seat: '' }, { ...args(), seat: 7 }
    ];
    for (const a of bad) assert.equal(assertContract(await runAskProvider(env, a, { fetch: f })).reason, 'invalid_input', JSON.stringify(a));
    assert.equal(f.calls.length, 0);
    assert.ok(validateAskProviderArgs(args({ metric: 'aging', period: 'current', facts: { direction: 'up', driver: 'aging' } })));
    assert.equal(validateAskProviderArgs(args({ company: 'WTC' })).company, 'wtc');
    const { env: live, db } = await setup({ models: ['gemini-2.5-flash', 'gemini-2.5-flash-lite'] });
    const g = mockFetch(ok('mix'));
    const res = await runAskProvider(live, { ...args(), model: 'gemini-4-argon', tier: 'deep', thinkingLevel: 'HIGH' }, { fetch: g });
    assert.equal(res.tip, 'mix');
    assert.match(g.calls[0].url, /\/models\/gemini-2\.5-flash-lite:generateContent$/);
    assert.equal(rows(db)[0].model, 'gemini-2.5-flash-lite');
  });

  await check('single-option metrics (expenses, aging) answer locally with no ledger write or dispatch', async () => {
    const f = mockFetch(ok('expenses'));
    const env = { ...testEnv(), DB: throwingDb() };
    for (const a of [
      args({ metric: 'expenses', facts: { direction: 'up', driver: 'expenses' } }),
      args({ metric: 'aging', period: 'current', facts: { direction: 'up', driver: 'unknown' } })
    ]) {
      assert.deepEqual(assertContract(await runAskProvider(env, a, { fetch: f }), a.metric),
        { route: 'local', reason: 'no_choice', remainingMicros: null, alert: false });
    }
    assert.equal(f.calls.length, 0);
  });

  await check('happy path: one categorical dispatch, usage settled once, no identity in the request or the ledger', async () => {
    const { env, db } = await setup();
    const f = mockFetch(ok('cost'));
    const a = args();
    const res = assertContract(await runAskProvider(env, a, { fetch: f }));
    assert.deepEqual(res, { route: 'gemini', reason: 'ok', remainingMicros: 20000 - 21, alert: false, tip: 'cost' });
    assert.equal(f.calls.length, 1);
    const call = f.calls[0];
    assert.match(call.url, /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-2\.5-flash-lite:generateContent$/);
    assert.doesNotMatch(call.url, /key=/);
    assert.equal(call.init.headers['x-goog-api-key'], 'synthetic-provider-key');
    assert.equal(call.body.generationConfig.thinkingConfig.thinkingBudget, 0);
    assert.equal(call.body.generationConfig.maxOutputTokens, 32);
    assert.deepEqual(call.body.generationConfig.responseSchema.properties.tip.enum, ['sales', 'cost', 'mix', 'unknown']);
    const sent = call.init.body;
    for (const s of [SEAT, COMPANY, 'WTC', a.requestId, a.period, '2026']) assert.ok(!sent.includes(s), `request leaks ${s}`);
    assert.ok(!/\d{3,}/.test(sent.replace(/"maxOutputTokens":\d+/, '')), 'no amounts in the request');
    const [row] = rows(db);
    assert.equal(row.state, 'settled');
    assert.equal(row.reserved_micros, primaryCost(env));
    assert.equal(row.actual_micros, 21);
    assert.equal(row.charge_micros, 21);
    assert.equal(row.in_tokens, 180);
    assert.equal(row.out_tokens, 6);
    assert.equal(row.max_think_tokens, 0);
    assert.equal(row.kind, 'primary');
    assert.equal(row.settled_by, 'usage');
    const req = db.prepare('SELECT * FROM ask_budget_requests').get();
    assert.deepEqual([req.state, req.route, req.reason, req.tip], ['done', 'gemini', 'ok', 'cost']);
    const dump = JSON.stringify([rows(db), rows(db, 'SELECT * FROM ask_budget_requests')]);
    for (const s of [SEAT, COMPANY, a.requestId, a.period]) assert.ok(!dump.includes(s), `ledger stores ${s}`);
  });

  await check('cheapest eligible priced model wins; Argon, gemini-4 and unbounded models are never chosen', async () => {
    assert.ok(!GEMINI_ASK_MODELS.some(m => /argon|^gemini-4-|3\.5-flash-lite/.test(m)));
    for (const m of ['gemini-4-argon', 'gemini-4-hydrogen', 'gemini-3.5-flash-lite', 'gemini-2.5-pro']) assert.equal(isGeminiAskModel(m), false, m);
    const { env, db } = await setup({ models: ['gemini-4-argon', 'gemini-4-hydrogen', 'gemini-3.5-flash-lite', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'] });
    const f = mockFetch(ok('sales'));
    assert.equal((await runAskProvider(env, args(), { fetch: f })).tip, 'sales');
    assert.match(f.calls[0].url, /gemini-2\.5-flash-lite:/);
    const { env: env2 } = await setup({ models: ['gemini-4-argon', 'gemini-2.5-flash'] });
    const g = mockFetch(ok('sales'));
    await runAskProvider(env2, args(), { fetch: g });
    assert.match(g.calls[0].url, /gemini-2\.5-flash:/);
    assert.equal(rows(db).length, 1);
    const { body, inputTokenBound } = buildGeminiTipRequest({ metric: 'margin', direction: 'down', driver: 'cost', options: ['sales', 'cost', 'mix'], maxOutputTokens: 32 });
    assert.ok(inputTokenBound >= new TextEncoder().encode(JSON.stringify(body)).length);
  });

  await check('duplicate delivery never dispatches twice (sequential, concurrent, mismatched, other seat)', async () => {
    const { env, db } = await setup({}, {}, { delay: () => Math.floor(Math.random() * 3) });
    const f = mockFetch(ok('mix'));
    const a = args();
    const first = assertContract(await runAskProvider(env, a, { fetch: f }));
    const again = assertContract(await runAskProvider(env, { ...a, requestId: a.requestId.toUpperCase() }, { fetch: f }));
    assert.equal(f.calls.length, 1);
    assert.deepEqual([again.route, again.reason, again.tip], [first.route, first.reason, first.tip]);
    const mismatch = assertContract(await runAskProvider(env, { ...a, facts: { direction: 'up', driver: 'cost' } }, { fetch: f }));
    assert.deepEqual([mismatch.route, mismatch.reason], ['local', 'duplicate_mismatch']);
    const b = args();
    const both = await Promise.all([runAskProvider(env, b, { fetch: f }), runAskProvider(env, b, { fetch: f })]);
    assert.equal(f.calls.length, 2);
    assert.deepEqual(both.map(r => r.reason).sort(), ['duplicate', 'ok']);
    const otherSeat = await runAskProvider(env, { ...b, seat: 'u_synth_seat_other' }, { fetch: f });
    assert.equal(otherSeat.reason, 'ok', 'the same request id from another seat is its own request');
    assert.equal(f.calls.length, 3);
    assert.equal(rows(db).length, 3);
  });

  await check('race for the last allowance: two requests, exactly one dispatches, zero over-cap', async () => {
    const probe = await setup();
    const cost = primaryCost(probe.env);
    for (let round = 0; round < 5; round++) {
      const { env, db } = await setup({ caps: { dayMicros: cost } }, {}, { delay: () => Math.floor(Math.random() * 4) });
      const f = mockFetch(ok('cost'));
      const res = await Promise.all([runAskProvider(env, args(), { fetch: f }), runAskProvider(env, args({ seat: 'u_synth_seat_b' }), { fetch: f })]);
      res.forEach(r => assertContract(r));
      assert.equal(f.calls.length, 1, `round ${round}`);
      assert.deepEqual(res.map(r => r.reason).sort(), ['daily_cap', 'ok']);
      const total = db.prepare('SELECT SUM(reserved_micros) s, COUNT(*) n FROM ask_budget_ledger').get();
      assert.equal(total.n, 1);
      assert.ok(total.s <= cost);
    }
    // Twelve requests while three worst cases are in flight: answers are held until every reservation has run, so
    // settling (actual << worst case) cannot free headroom mid-race.
    const { env, db } = await setup({ caps: { dayMicros: cost * 3 }, bounds: { timeoutMs: 3000 } }, {}, { delay: () => Math.floor(Math.random() * 4) });
    const gate = new Promise(r => setTimeout(r, 300));
    const f = mockFetch(async () => {
      await gate;
      return ok('cost')();
    });
    const many = await Promise.all(Array.from({ length: 12 }, (_, i) => runAskProvider(env, args({ seat: 'u_synth_' + i }), { fetch: f })));
    assert.equal(f.calls.length, 3);
    assert.equal(many.filter(r => r.reason === 'ok').length, 3);
    assert.equal(many.filter(r => r.reason === 'daily_cap').length, 9);
    assert.ok(db.prepare('SELECT SUM(reserved_micros) s FROM ask_budget_ledger').get().s <= cost * 3);
    assert.ok(db.prepare('SELECT SUM(charge_micros) s FROM ask_budget_ledger').get().s <= cost * 3);
  });

  await check('timeouts (request, ignored abort, body read) and 408 are held with no retry', async () => {
    for (const handler of [hang(true), hang(false), slowBody(), status(408)]) {
      const { env, db } = await setup({ bounds: { maxAttempts: 3, timeoutMs: 120 }, escalateModel: 'gemini-2.5-flash', models: ['gemini-2.5-flash-lite'] });
      const f = mockFetch(handler);
      const t0 = Date.now();
      const res = assertContract(await runAskProvider(env, args(), { fetch: f }));
      assert.ok(Date.now() - t0 < 1500, 'deadline bounds the whole attempt');
      assert.deepEqual([res.route, res.reason, res.alert], ['local', 'provider_timeout', true]);
      assert.equal(f.calls.length, 1, 'no retry after uncertain billing');
      const [row] = rows(db);
      assert.deepEqual([row.state, row.charge_micros, row.alert], ['held', row.reserved_micros, 1]);
    }
  });

  await check('lost usage is held: tip still returned, but no escalation after it', async () => {
    const { env, db } = await setup();
    const res = assertContract(await runAskProvider(env, args(), { fetch: mockFetch(ok('sales', null)) }));
    assert.deepEqual([res.route, res.reason, res.tip, res.alert], ['gemini', 'ok', 'sales', true]);
    assert.deepEqual([rows(db)[0].state, rows(db)[0].outcome], ['held', 'usage_lost']);
    const s2 = await setup({ escalateModel: 'gemini-2.5-flash', bounds: { maxAttempts: 3 } });
    const f = mockFetch(ok('unknown', null), ok('cost'));
    const r2 = assertContract(await runAskProvider(s2.env, args(), { fetch: f }));
    assert.deepEqual([r2.route, r2.reason], ['local', 'model_unresolved']);
    assert.equal(f.calls.length, 1);
    const s3 = await setup({ bounds: { maxAttempts: 3 } });
    const g = mockFetch(() => new Response('{"candidates": [', { status: 200 }), ok('cost'));
    assert.equal((await runAskProvider(s3.env, args(), { fetch: g })).reason, 'provider_error');
    assert.equal(g.calls.length, 1, 'unreadable body is held, no retry');
    assert.equal(rows(s3.db)[0].state, 'held');
  });

  await check('provider outage: 5xx and network failures are held with no retry, then holds exhaust the cap', async () => {
    const probe = await setup();
    const cost = primaryCost(probe.env);
    const { env, db } = await setup({ bounds: { maxAttempts: 3 }, caps: { dayMicros: cost * 2 } });
    const f = mockFetch(status(503), netFail(), status(500));
    const r1 = assertContract(await runAskProvider(env, args(), { fetch: f }));
    const r2 = assertContract(await runAskProvider(env, args(), { fetch: f }));
    const r3 = assertContract(await runAskProvider(env, args(), { fetch: f }));
    assert.deepEqual([r1.reason, r2.reason, r3.reason], ['provider_error', 'provider_error', 'daily_cap']);
    assert.equal(f.calls.length, 2);
    assert.equal(r3.remainingMicros, 0);
    assert.equal(r3.alert, true);
    assert.deepEqual(rows(db).map(r => r.state), ['held', 'held']);
    assert.ok(db.prepare('SELECT SUM(charge_micros) s FROM ask_budget_ledger').get().s <= cost * 2);
  });

  await check('429 is released and retried within maxAttempts; 400 is released and never retried', async () => {
    const { env, db } = await setup({ bounds: { maxAttempts: 2 } });
    const f = mockFetch(status(429), ok('cost'));
    const res = assertContract(await runAskProvider(env, args(), { fetch: f }));
    assert.deepEqual([res.reason, res.tip], ['ok', 'cost']);
    const rs = rows(db);
    assert.deepEqual(rs.map(r => [r.state, r.kind, r.step]), [['released', 'primary', 1], ['settled', 'retry', 2]]);
    assert.notEqual(rs[0].attempt_id, rs[1].attempt_id);
    assert.equal(rs[0].charge_micros, 0);
    const s2 = await setup({ bounds: { maxAttempts: 2 } });
    const g = mockFetch(status(429), status(429), ok('cost'));
    assert.equal((await runAskProvider(s2.env, args(), { fetch: g })).reason, 'provider_rate_limited');
    assert.equal(g.calls.length, 2);
    const s3 = await setup({ bounds: { maxAttempts: 3 } });
    const h = mockFetch(status(400), ok('cost'));
    assert.equal((await runAskProvider(s3.env, args(), { fetch: h })).reason, 'provider_refused');
    assert.equal(h.calls.length, 1);
    assert.equal(rows(s3.db)[0].state, 'released');
  });

  await check('escalation: once, only after a settled unresolved answer, inside the request cap', async () => {
    const { env, db } = await setup({ escalateModel: 'gemini-2.5-flash', bounds: { maxAttempts: 2 } });
    const f = mockFetch(ok('unknown'), ok('mix'));
    const res = assertContract(await runAskProvider(env, args(), { fetch: f }));
    assert.deepEqual([res.reason, res.tip], ['ok', 'mix']);
    assert.match(f.calls[1].url, /gemini-2\.5-flash:/);
    assert.deepEqual(rows(db).map(r => [r.kind, r.model, r.state]), [['primary', 'gemini-2.5-flash-lite', 'settled'], ['escalation', 'gemini-2.5-flash', 'settled']]);
    const s1 = await setup({ escalateModel: 'gemini-2.5-flash', bounds: { maxAttempts: 1 } });
    const g = mockFetch(ok('unknown'), ok('mix'));
    assert.equal((await runAskProvider(s1.env, args(), { fetch: g })).reason, 'model_unresolved');
    assert.equal(g.calls.length, 1);
    const cost = primaryCost(s1.env);
    const s2 = await setup({ escalateModel: 'gemini-2.5-flash', bounds: { maxAttempts: 3 }, caps: { requestMicros: cost + 5 } });
    const h = mockFetch(ok('unknown'), ok('mix'));
    assert.equal((await runAskProvider(s2.env, args(), { fetch: h })).reason, 'model_unresolved', 'escalation that does not fit is skipped');
    assert.equal(h.calls.length, 1);
    const s3 = await setup({ escalateModel: 'gemini-4-hydrogen', bounds: { maxAttempts: 3 } });
    const k = mockFetch(ok('unknown'), ok('mix'));
    assert.equal((await runAskProvider(s3.env, args(), { fetch: k })).reason, 'model_unresolved', 'ineligible escalation model never used');
    assert.equal(k.calls.length, 1);
  });

  await check('exhausted credit: monthly, company and seat ceilings deny before dispatch and show 0 remaining', async () => {
    const { env, db } = await setup({ caps: { monthMicros: 5000 } });
    db.prepare(`INSERT INTO ask_budget_ledger (attempt_id, request_key, seat_key, company_key, provider, model, step, kind,
      day_key, month_key, rate_version, currency, in_rate, out_rate, think_rate, max_in_tokens, max_out_tokens, max_think_tokens,
      reserved_micros, state, charge_micros, actual_micros, reserved_at) VALUES ('00000000-0000-4000-8000-000000000000',
      'x', 'y', 'z', 'gemini', 'gemini-2.5-flash-lite', 1, 'primary', ?, ?, 'v', 'USD', 1, 1, 1, 1, 1, 0, 5000, 'settled',
      5000, 5000, ?)`).run(new Date().toISOString().slice(0, 10), new Date().toISOString().slice(0, 7), new Date().toISOString());
    const f = mockFetch(ok('cost'));
    const res = assertContract(await runAskProvider(env, args(), { fetch: f }));
    assert.deepEqual([res.route, res.reason, res.remainingMicros, res.alert], ['local', 'monthly_cap', 0, true]);
    const c = await setup({ caps: { companyDayMicros: 0, companies: { WTC: { dayMicros: 1000000 } } } });
    assert.equal((await runAskProvider(c.env, args({ company: 'WTC' }), { fetch: f })).reason, 'ok', 'policy WTC = canonical wtc');
    assert.equal((await runAskProvider(c.env, args({ company: 'acme' }), { fetch: f })).reason, 'company_cap', 'unlisted company stays closed');
    const keys = rows(c.db).map(r => r.company_key);
    const s = await setup({ caps: { seatDayMicros: 1 } });
    assert.equal((await runAskProvider(s.env, args(), { fetch: f })).reason, 'seat_cap');
    assert.equal(f.calls.length, 1);
    const w = await setup();
    await runAskProvider(w.env, args({ company: 'wtc' }), { fetch: mockFetch(ok('cost')) });
    await runAskProvider(w.env, args({ company: 'WTC' }), { fetch: mockFetch(ok('cost')) });
    const wk = rows(w.db).map(r => r.company_key);
    assert.equal(wk[0], wk[1], 'WTC and wtc share one ledger key');
    assert.equal(keys.length, 1);
  });

  await check('reported thinking, cost over reserve and a failed ledger write raise the alert', async () => {
    const { env } = await setup();
    const res = await runAskProvider(env, args(), { fetch: mockFetch(ok('cost', { promptTokenCount: 180, candidatesTokenCount: 6, thoughtsTokenCount: 40, totalTokenCount: 226 })) });
    assert.deepEqual([res.reason, res.alert], ['ok', true]);
    const s2 = await setup({}, {}, { fail: sql => /SET state = 'settled'/.test(sql) });
    const r2 = assertContract(await runAskProvider(s2.env, args(), { fetch: mockFetch(ok('mix')) }));
    assert.deepEqual([r2.reason, r2.tip, r2.alert], ['ok', 'mix', true]);
    assert.equal(rows(s2.db)[0].state, 'reserved');
    const d1 = makeD1(s2.db);
    assert.equal(await sweepStaleAskReservations(d1, { nowMs: Date.now() + 600001, staleMs: 600000 }), 1);
    assert.equal(rows(s2.db)[0].state, 'held');
  });

  await check('usage parser: only complete, self-consistent counts are accepted', () => {
    const body = u => ({ usageMetadata: u });
    assert.deepEqual(parseGeminiUsage(body(usage(180, 6))), { inTokens: 180, outTokens: 6, thinkTokens: 0 });
    assert.deepEqual(parseGeminiUsage(body(usage(180, 6, { thoughtsTokenCount: 3 }))), { inTokens: 180, outTokens: 6, thinkTokens: 3 });
    assert.ok(parseGeminiUsage(body({ ...usage(180, 6), cachedContentTokenCount: 180, promptTokensDetails: [{ modality: 'TEXT', tokenCount: 180 }] })));
    const rejected = [
      ['reviewer case: zero counts, nonzero total', { promptTokenCount: 0, candidatesTokenCount: 0, totalTokenCount: 186 }],
      ['total does not add up', { promptTokenCount: 180, candidatesTokenCount: 6, totalTokenCount: 999 }],
      ['total below the parts', { promptTokenCount: 180, candidatesTokenCount: 6, totalTokenCount: 185 }],
      ['total missing', { promptTokenCount: 180, candidatesTokenCount: 6 }],
      ['prompt zero', usage(0, 6)],
      ['candidates zero', usage(180, 0)],
      ['prompt missing', { candidatesTokenCount: 6, totalTokenCount: 6 }],
      ['negative count', { promptTokenCount: -1, candidatesTokenCount: 7, totalTokenCount: 6 }],
      ['fractional count', { promptTokenCount: 180.5, candidatesTokenCount: 6, totalTokenCount: 186.5 }],
      ['string count', { promptTokenCount: '180', candidatesTokenCount: 6, totalTokenCount: 186 }],
      ['thoughts not in total', { promptTokenCount: 180, candidatesTokenCount: 6, thoughtsTokenCount: 3, totalTokenCount: 186 }],
      ['tool-use tokens without tools', usage(180, 6, { toolUsePromptTokenCount: 5 })],
      ['cached above prompt', { ...usage(180, 6), cachedContentTokenCount: 181 }],
      ['absurd size', usage(2e7, 6)],
      ['array metadata', [180, 6, 186]],
      ['null metadata', null]
    ];
    for (const [label, u] of rejected) assert.equal(parseGeminiUsage(body(u)), null, label);
    assert.equal(parseGeminiUsage({}), null);
    assert.equal(parseGeminiUsage(null), null);
    const b = { maxInTokens: 700, maxOutTokens: 32 };
    assert.equal(usageWithinBounds({ inTokens: 700, outTokens: 32, thinkTokens: 0 }, b), true);
    assert.equal(usageWithinBounds({ inTokens: 701, outTokens: 32, thinkTokens: 0 }, b), false);
    assert.equal(usageWithinBounds({ inTokens: 700, outTokens: 33, thinkTokens: 0 }, b), false);
    assert.equal(usageWithinBounds({ inTokens: 10, outTokens: 1, thinkTokens: 1 }, b), false);
  });

  await check('contradictory or invalid usage holds the full reservation, alerts and never dispatches again', async () => {
    const reviewer = { promptTokenCount: 0, candidatesTokenCount: 0, totalTokenCount: 186 };
    const s1 = await setup({ escalateModel: 'gemini-2.5-flash', bounds: { maxAttempts: 3 } });
    const f1 = mockFetch(ok('cost', reviewer), ok('cost'));
    const r1 = assertContract(await runAskProvider(s1.env, args(), { fetch: f1 }));
    assert.deepEqual([r1.route, r1.reason, r1.tip, r1.alert], ['gemini', 'ok', 'cost', true]);
    assert.equal(f1.calls.length, 1);
    const [row1] = rows(s1.db);
    assert.deepEqual([row1.state, row1.charge_micros, row1.actual_micros, row1.outcome, row1.alert],
      ['held', row1.reserved_micros, null, 'usage_invalid', 1], 'never settled at zero');
    const invalid = [
      reviewer,
      { promptTokenCount: 180, candidatesTokenCount: 6, totalTokenCount: 999 },
      { promptTokenCount: 180, candidatesTokenCount: 6 },
      usage(0, 6),
      usage(180, 0),
      { promptTokenCount: 180, candidatesTokenCount: 6, thoughtsTokenCount: 3, totalTokenCount: 186 },
      usage(180, 6, { toolUsePromptTokenCount: 5 }),
      { ...usage(180, 6), cachedContentTokenCount: 181 },
      { promptTokenCount: '180', candidatesTokenCount: 6, totalTokenCount: 186 }
    ];
    for (const u of invalid) {
      const { env, db } = await setup({ escalateModel: 'gemini-2.5-flash', bounds: { maxAttempts: 3 } });
      const f = mockFetch(ok('unknown', u), ok('mix'));
      const res = assertContract(await runAskProvider(env, args(), { fetch: f }));
      assert.deepEqual([res.route, res.reason, res.alert], ['local', 'model_unresolved', true], JSON.stringify(u));
      assert.equal(f.calls.length, 1, `no second dispatch after ${JSON.stringify(u)}`);
      const rs = rows(db);
      assert.equal(rs.length, 1);
      assert.deepEqual([rs[0].state, rs[0].charge_micros, rs[0].outcome], ['held', rs[0].reserved_micros, 'usage_invalid']);
    }
  });

  await check('escalation stops, with an alert, after over-reserve, thinking or counts outside the reserved bounds', async () => {
    const probe = await setup({ escalateModel: 'gemini-2.5-flash', bounds: { maxAttempts: 3 } });
    const plan = primaryPlan(probe.env);
    const cases = [
      ['cost over the reservation', usage(plan.maxInTokens * 20, 6), true],
      ['thinking despite budget 0', usage(180, 6, { thoughtsTokenCount: 3 }), false],
      ['prompt count over the bound, cost under the reservation', usage(plan.maxInTokens + 1, 1), false],
      ['output count over the bound, cost under the reservation', usage(180, plan.maxOutTokens + 1), false]
    ];
    for (const [label, u, overReserve] of cases) {
      const { env, db } = await setup({ escalateModel: 'gemini-2.5-flash', bounds: { maxAttempts: 3 } });
      const f = mockFetch(ok('unknown', u), ok('mix'));
      const res = assertContract(await runAskProvider(env, args(), { fetch: f }));
      assert.deepEqual([res.route, res.reason, res.alert], ['local', 'model_unresolved', true], label);
      assert.equal(f.calls.length, 1, `no escalation: ${label}`);
      const rs = rows(db);
      assert.equal(rs.length, 1, label);
      assert.equal(rs[0].state, 'settled', label);
      assert.equal(rs[0].outcome, 'usage_out_of_bounds', label);
      assert.equal(rs[0].actual_micros > rs[0].reserved_micros, overReserve, label);
      if (overReserve) assert.equal(rs[0].alert, 1, label);
    }
    const s2 = await setup({ escalateModel: 'gemini-2.5-flash', bounds: { maxAttempts: 3 } });
    const f2 = mockFetch(ok('sales', usage(plan.maxInTokens * 20, 6)));
    const r2 = assertContract(await runAskProvider(s2.env, args(), { fetch: f2 }));
    assert.deepEqual([r2.route, r2.tip, r2.alert], ['gemini', 'sales', true], 'a resolved answer over the reservation is still flagged');
    const s3 = await setup({ escalateModel: 'gemini-2.5-flash', bounds: { maxAttempts: 3 } });
    const f3 = mockFetch(ok('unknown', usage(plan.maxInTokens, plan.maxOutTokens)), ok('mix'));
    const r3 = assertContract(await runAskProvider(s3.env, args(), { fetch: f3 }));
    assert.deepEqual([r3.reason, r3.tip, f3.calls.length], ['ok', 'mix', 2], 'usage exactly at the bounds still escalates');
  });

  await check('static: no logging, no network outside the adapter, no shared router import, no client model read', () => {
    const provider = readFileSync(join(ISABI_ROOT, 'functions/_lib/ask_provider.js'), 'utf8');
    const adapter = readFileSync(join(ISABI_ROOT, 'functions/_lib/ask_provider_gemini.js'), 'utf8');
    for (const src of [provider, adapter]) {
      assert.doesNotMatch(src, /console\.|localStorage|caches\./);
      assert.doesNotMatch(src, /from '\.\/(security|d1_store|row_store)\.js'|\[\[route\]\]/);
    }
    assert.doesNotMatch(provider, /args\.(model|tier|thinking)|input\.model/);
    assert.equal((provider.match(/\bfetch\(/g) || []).length, 1, 'only the default fetch wrapper; dispatch goes through the adapter');
    assert.doesNotMatch(adapter, /\?key=|argon['"]/);
  });

  finished = true;
  console.log(`\nALL ${passed} ASK PROVIDER CHECKS PASSED`);
}

run().catch(e => {
  console.error('FAIL', e && e.stack || e);
  process.exit(1);
});
