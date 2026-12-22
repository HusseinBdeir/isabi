// Run from isabi/build. All requests use synthetic seats and no external service.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { onRequest } from '../functions/app/api/[[route]].js';
import { signEdgeSession } from '../functions/_lib/security.js';
import { handleAskInvestigation, handleAskComparison } from '../functions/_lib/ask_investigation.js';

const origin = 'https://example.invalid';
const req = (headers = {}) => new Request(origin + '/app/api/ask-investigation',
  { method: 'POST', headers: { Origin: origin, ...headers } });
const owner = { sub: 'owner', id: 'owner', role: 'Full Access (Owner)', companies: '*', status: 'Active' };
const entry = { sub: 'entry', id: 'entry', role: 'Entry', companies: 'WTC', pbi_access: 'partial' };
const body = { v: 1, op: 'authorize', requestId: crypto.randomUUID(), company: 'WTC',
  metric: 'margin', period: '2026-11', lang: 'en' };
const explain = { ...body, op: 'explain', facts: { direction: 'down', driver: 'cost' } };
const invoice = { day:'2025-01-01', currency:'USD', providerMicros:800000, shared:false };
const json = { 'Content-Type':'application/json' };
let imports = 0;
async function submit(user, changes = {}, headers = {}) {
  return handleAskComparison(req({ ...json, ...headers }), {}, { ...invoice, ...changes }, user,
    async (_, values) => { imports++; assert.deepEqual(values, invoice); return { ok:true }; });
}
assert.equal((await submit(entry)).status, 403);
assert.equal((await submit(owner, {}, { Origin:'https://other.invalid' })).status, 403);
assert.equal((await submit(owner, {}, { 'X-ISABI-Demo':'1' })).status, 403);
for (const invalid of [{ day:'2025-02-30' }, { day:'2999-12-01' }, { currency:'EUR' },
  { providerMicros:-1 }, { shared:'false' }, { attemptId:'other' }]) {
  assert.equal((await submit(owner, invalid)).status, 400);
}
assert.equal((await submit(owner)).status, 200);
assert.equal(imports, 1);
const cases = [];
function add(user, change, allow, headers = {}) {
  cases.push({ user, input: { ...body, ...change }, allow, headers });
}
for (const company of ['WTC', 'Bdeir Holding', 'La Una', 'Shacman', 'Properties', 'Insurance Company']) {
  for (const lang of ['en','ar','fr']) add(owner, { company, lang }, true);
}
for (const user of [null, { ...owner, build_ticket: true }, { ...owner, locked: true }, entry]) {
  add(user, {}, false);
  add(user, explain, false);
}
add(owner, {}, false, { 'X-ISABI-Demo': '1' });
add(owner, {}, false, { Origin: 'https://other.invalid' });
add(entry, { metric: 'expenses' }, true);
add(entry, { metric: 'expenses', company: 'Blanca' }, false);
add(owner, { metric: 'aging', period: 'current' }, true);
for (const change of [{ company: 'all' }, { company: 'unknown' }, { model: 'override' },
  { userPrompt: 'query' }, { period: '2026-13' }, { metric: 'toString' }, { v: 2 },
  { ...explain, facts: { ...explain.facts, amount: 123 } }, { ...explain, facts: { driver: 'aging', direction: 'down' } }
]) add(owner, change, false);
add(owner, explain, true);
for (const { user, input, allow, headers } of cases) {
  const res = await handleAskInvestigation(req(headers), {}, input, user);
  const out = await res.json();
  assert.equal(res.ok, allow, JSON.stringify({ user, input, out }));
  assert.equal(out.ok, allow);
  assert.match(res.headers.get('cache-control'), /no-store/);
  if (allow) {
    assert.equal(out.requestId, input.requestId);
    if (input.op === 'authorize') assert.deepEqual(out.connection, { state: 'unavailable', visible: false, payer: null });
    assert.equal(out.route, 'local');
    assert.equal(out.tip, undefined);
  }
}
let calls = 0;
const provider = async (_, values) => {
  calls++;
  assert.deepEqual(values, { requestId: body.requestId, seat: owner.sub, company: 'wtc',
    metric: body.metric, period: body.period, lang: body.lang, facts: explain.facts });
  return { route: 'gemini', reason: 'ok', remainingMicros: 100, tip: 'cost', prompt: 'never expose' };
};
for (const [input, user] of [[body, owner], [explain, entry], [{ ...explain, model: 'override' }, owner]]) {
  await handleAskInvestigation(req(), {}, input, user, provider);
}
assert.equal(calls, 0);
const result = await (await handleAskInvestigation(req(), {}, explain, owner, provider)).json();
assert.equal(calls, 1);
assert.equal(result.tip, 'cost');
assert.equal(result.prompt, undefined);
for (const failed of [async () => { throw Error('offline'); },
  async () => ({ route:'gemini', tip:'unsupported 55%', reason:'sensitive 55%' })]) {
  const out = await (await handleAskInvestigation(req(), {}, explain, owner, failed)).json();
  assert.equal(out.route, 'local');
  assert.doesNotMatch(JSON.stringify(out), /55%/);
}


// Exercise the same routing and fresh role checks as the browser.
let userRow = { ...entry };
let active = true;
const env = {
  ISABI_JWT_SECRET: crypto.randomUUID(),
  DB: {
    prepare(sql) {
      assert.match(sql, /^SELECT /i);
      return {
        bind() { return this; },
        async first() {
          if (sql.includes('FROM auth_sessions')) return active ? { id: 'fixture' } : null;
          if (sql.includes('FROM users')) return userRow;
          return null;
        }
      };
    }
  }
};
const token = await signEdgeSession({ sid: 'fixture', sub: entry.sub, role: entry.role, companies: entry.companies }, env);
async function post(payload, headers = {}) {
  return onRequest({
    env, params: { route: ['ask-investigation'] },
    request: new Request(origin + '/app/api/ask-investigation', {
      method: 'POST', body: JSON.stringify(payload),
      headers: { 'Content-Type':'application/json', Origin: origin, ...headers }
    })
  });
}
const signed = { 'X-ISABI-Session': token };
const expense = { ...body, metric: 'expenses' };
assert.equal((await post(body)).status, 401);
assert.equal((await post(body, { 'X-ISABI-Demo':'1' })).status, 401);
assert.equal((await post(expense, signed)).status, 200);
assert.equal((await post(body, signed)).status, 403);
assert.equal((await post({ ...expense, data:'x'.repeat(4096) }, signed)).status, 413);
userRow = { ...entry, companies:'Blanca' };
assert.equal((await post(expense, signed)).status, 403);
active = false;
assert.equal((await post({ ...expense, company:'Blanca' }, signed)).status, 401);

const py = spawnSync('python', ['-c', `
import json, os, sys
sys.path.insert(0, os.getcwd())
import server
h = object.__new__(server.MfgHandler)
h._send_json = lambda output, status=200: output
for case in json.load(sys.stdin):
    h.headers = case['headers']
    h._get_caller_user = lambda: case['user']
    h._is_same_origin_browser_request = lambda: 'Origin' not in h.headers
    output = h._ask_investigation(case['input'])
    assert output['ok'] == case['allow'], (case, output)
    if case['allow']:
        assert output['route'] == 'local'
        assert output['connection'] == dict(state='unavailable', visible=False, payer=None)
`], { cwd: process.env.ISABI_APP_DIR || fileURLToPath(new URL('../../isabi-app/', import.meta.url)),
  env: { ...process.env, PYTHONUTF8: '1' }, input: JSON.stringify(cases), encoding: 'utf8' });
assert.equal(py.status, 0, py.stderr);
console.log('PASS', cases.length, 'Edge + local cases, routing, no implicit billing, malformed tip and outage');

// The same handler and SQLite ledger together, with only the network replaced.
const { testEnv, makeD1, freshAskDb } = await import('./verify_ask_budget.mjs');
const db = await freshAskDb();
const dbEnv = testEnv({ bounds: { maxAttempts: 2, timeoutMs: 60 } }, { DB: makeD1(db) });
const realFetch = globalThis.fetch;
let sent = 0;
let mode = 'ok';
try {
  globalThis.fetch = async (url, init) => {
    sent++;
    assert.match(url, /gemini-2\.5-flash-lite:generateContent$/);
    assert.doesNotMatch(init.body, /fixture|WTC|owner|2026-11|requestId|amount/i);
    if (mode === 'timeout') return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(Error('timeout'))));
    if (mode === 'down') return new Response(null, { status: 503 });
    const payload = { candidates:[{ content:{ parts:[{ text:'{"tip":"cost"}' }] } }] };
    if (mode === 'ok') payload.usageMetadata = { promptTokenCount: 50, candidatesTokenCount: 10, totalTokenCount: 60 };
    if (mode === 'contradictory') payload.usageMetadata = { promptTokenCount: 0, candidatesTokenCount: 0, totalTokenCount: 60 };
    return Response.json(payload);
  };
  const run = async (input, env = dbEnv) => (await handleAskInvestigation(req(), env, input, owner)).json();
  for (const env of [{}, { ...dbEnv, ISABI_ASK_PAID_OFF:'1' }, { ...dbEnv, DB:null },
    testEnv({ caps: { dayMicros:1 } }, { DB:dbEnv.DB })]) {
    const reply = await run({ ...explain, requestId:crypto.randomUUID() }, env);
    assert.equal(reply.route, 'local');
  }
  assert.equal(sent, 0);
  const good = await run(explain);
  assert.equal(good.tip, 'cost');
  assert.equal((await run(explain)).tip, good.tip);
  assert.equal(sent, 1);
  for (mode of ['missing', 'contradictory', 'timeout', 'down']) {
    const before = sent;
    const reply = await run({ ...explain, requestId:crypto.randomUUID() });
    assert.equal(sent, before + 1);
    assert.equal(reply.alert, true);
    if (mode === 'timeout' || mode === 'down') assert.equal(reply.route, 'local');
  }
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ask_budget_ledger WHERE state='held'").get().n, 4);
  assert.equal(db.prepare("SELECT SUM(charge_micros) AS cost FROM ask_budget_ledger WHERE state='settled'").get().cost, 9);
  console.log('PASS invoice access, provider accounting, duplicate, outage, timeout, missing or contradictory usage and exhausted allowance');
} finally {
  globalThis.fetch = realFetch;
  db.close();
}
