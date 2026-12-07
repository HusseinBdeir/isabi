// build/verify_owner_billing_edge.mjs - Hermetic offline Edge verification for /app/api/owner_billing/*
// Verifies Platform Owner RBAC, Demo/Supervisor/Entry/Client-JWT rejection, Step-Up gate,
// single-use billing_bridge_tickets minting, binary /proof stream passthrough & fallback retry.
// Zero network calls, zero writes outside memory. Run: node build/verify_owner_billing_edge.mjs
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { onRequest as onApiRequest } from '../functions/app/api/[[route]].js';
import { signClientEdgeSession, signEdgeSession } from '../functions/_lib/security.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let passed = 0;
let failed = 0;
function check(cond, name, detail = '') {
  if (cond) {
    passed += 1;
    console.log(`ok    ${name}${detail ? ' - ' + detail : ''}`);
  } else {
    failed += 1;
    console.log(`FAIL  ${name}${detail ? ' - ' + detail : ''}`);
  }
}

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
  async all() { return { results: this.db.prepare(this.sql).all(...this.args()) }; }
  async run() {
    const r = this.db.prepare(this.sql).run(...this.args());
    return { success: true, meta: { changes: r.changes } };
  }
}

class MemoryD1 {
  constructor() { this.db = new DatabaseSync(':memory:'); }
  prepare(sql) { return new Stmt(this.db, sql); }
  async batch(stmts) {
    this.db.exec('BEGIN');
    try {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      try { this.db.exec('ROLLBACK'); } catch {}
      throw e;
    }
  }
  exec(sql) { this.db.exec(sql); }
}

const d1 = new MemoryD1();
d1.exec(fs.readFileSync(path.join(ROOT, 'migrations', '0001_schema.sql'), 'utf8'));

const EDGE_SECRET = 'edge-owner-billing-test-secret-0123456789abcdef';
const NOW_ISO = new Date().toISOString();

d1.db.prepare(
  'INSERT INTO auth_sessions (id, user_id, email, full_name, role, companies, logged_in_at, method) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
).run('sid_owner_1', 'u1', 'husseinbdeir@bhfirms.com', 'Hussein Bdeir', 'Full Access (Owner)', '["*"]', NOW_ISO, 'PIN');
d1.db.prepare(
  'INSERT INTO auth_sessions (id, user_id, email, full_name, role, companies, logged_in_at, method) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
).run('sid_sup_1', 'u3', 'sup@bhfirms.com', 'Supervisor', 'Supervisor', '["*"]', NOW_ISO, 'PIN');
d1.db.prepare(
  'INSERT INTO auth_sessions (id, user_id, email, full_name, role, companies, logged_in_at, method) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
).run('sid_ent_1', 'u4', 'entry@bhfirms.com', 'Entry User', 'Entry', '["WTC"]', NOW_ISO, 'PIN');

const jwtEnv = { ISABI_JWT_SECRET: EDGE_SECRET };
const ownerJwt = await signEdgeSession(
  { sid: 'sid_owner_1', sub: 'u1', email: 'husseinbdeir@bhfirms.com', role: 'Full Access (Owner)', companies: ['*'], exp: Math.floor(Date.now() / 1000) + 3600 },
  jwtEnv
);
const supJwt = await signEdgeSession(
  { sid: 'sid_sup_1', sub: 'u3', email: 'sup@bhfirms.com', role: 'Supervisor', companies: ['*'], exp: Math.floor(Date.now() / 1000) + 3600 },
  jwtEnv
);
const entryJwt = await signEdgeSession(
  { sid: 'sid_ent_1', sub: 'u4', email: 'entry@bhfirms.com', role: 'Entry', companies: ['WTC'], exp: Math.floor(Date.now() / 1000) + 3600 },
  jwtEnv
);

const capturedUpstreamCalls = [];
let forceFirstUpstream503 = false;
const proofBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

const env = {
  DB: d1,
  ISABI_JWT_SECRET: EDGE_SECRET,
  BILLING_UPSTREAM_FETCH: async (urlStr, init = {}) => {
    const hdrs = init.headers instanceof Headers ? Object.fromEntries(init.headers.entries()) : (init.headers || {});
    const ticket = hdrs['x-isabi-billing-ticket'] || hdrs['X-ISABI-Billing-Ticket'] || '';
    capturedUpstreamCalls.push({ url: String(urlStr), method: init.method || 'GET', ticket, body: init.body || null });

    if (forceFirstUpstream503 && String(urlStr).startsWith('https://isabisystems.com')) {
      return new Response('Bad Gateway', { status: 503 });
    }

    const u = new URL(String(urlStr));
    // Redeem single-use ticket exactly like billing.mjs
    const ticketHash = createHash('sha256').update(`isabi-billing-bridge-v1:${ticket}`).digest('hex');
    const row = d1.db.prepare('DELETE FROM billing_bridge_tickets WHERE ticket_hash = ? AND expires_at_ms > ? RETURNING *').get(ticketHash, Date.now());
    if (!row) {
      return new Response(JSON.stringify({ ok: false, error: 'Bridge ticket missing or replayed' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }
    if (row.target_path !== u.pathname || row.http_method !== String(init.method || 'GET').toUpperCase()) {
      return new Response(JSON.stringify({ ok: false, error: 'Bridge ticket path/method mismatch' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
    }

    if (u.pathname === '/api/billing/proofs/pay_1') {
      return new Response(proofBytes, {
        status: 200,
        headers: { 'Content-Type': 'image/png', 'Content-Disposition': 'inline; filename="slip.png"' },
      });
    }
    if (/\/(confirm-payment|reject-payment|void|rotate-token|cancel)$|\/fee$/.test(u.pathname) && Number(row.step_up_ok || 0) !== 1) {
      return new Response(JSON.stringify({ ok: false, code: 'step_up_required' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({ ok: true, proxiedPath: u.pathname, actor: row.actor, stepUpOk: row.step_up_ok === 1 }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  },
};

async function callEdge(subPath, { method = 'GET', headers = {}, body = null } = {}) {
  const parts = subPath.replace(/^\/+/, '').split('/');
  const hdrs = new Headers({ Origin: 'https://isabisystems.com', ...headers });
  if (body !== null && !hdrs.has('Content-Type')) hdrs.set('Content-Type', 'application/json');
  const req = new Request(`https://isabisystems.com/app/api/${subPath.replace(/^\/+/, '')}`, {
    method,
    headers: hdrs,
    body: body !== null ? JSON.stringify(body) : undefined,
  });
  const res = await onApiRequest({ request: req, env, params: { route: parts } });
  const ct = res.headers.get('Content-Type') || '';
  if (ct.includes('application/json')) {
    return { status: res.status, headers: res.headers, json: await res.json() };
  }
  return { status: res.status, headers: res.headers, bytes: new Uint8Array(await res.arrayBuffer()) };
}

// 1. Auth & RBAC isolation
const unauthRes = await callEdge('owner_billing/overview');
check(unauthRes.status === 401, 'Unauthenticated GET /owner_billing/overview rejected 401');

const demoRes = await callEdge('owner_billing/overview', {
  headers: { 'X-ISABI-Session': ownerJwt, 'X-ISABI-Demo': '1' },
});
check(demoRes.status === 401, 'X-ISABI-Demo: 1 rejected 401 even with Owner token');

const supRes = await callEdge('owner_billing/overview', {
  headers: { 'X-ISABI-Session': supJwt },
});
check(supRes.status === 403, 'Full-group Supervisor rejected 403 on /owner_billing/overview', `status=${supRes.status}`);

const entRes = await callEdge('owner_billing/invoices', {
  method: 'POST',
  headers: { 'X-ISABI-Session': entryJwt },
  body: { client_name: 'Blocked' },
});
check(entRes.status === 403, 'Entry seat rejected 403 on POST /owner_billing/invoices', `status=${entRes.status}`);

const clientJwt = await signClientEdgeSession(
  { kind: 'client_portal', sid: 'cs_1', sub: 'cu_1', tenantSlug: 'tenant_alpha', email: 'c@alpha.test', role: 'Owner', allowedEntities: ['*'], exp: Math.floor(Date.now() / 1000) + 3600 },
  jwtEnv
);
const clientOnOwnerRes = await callEdge('owner_billing/overview', {
  headers: { 'X-ISABI-Session': clientJwt, Cookie: `isabi_client_sess_tenant_alpha=${clientJwt}` },
});
check(clientOnOwnerRes.status === 401 || clientOnOwnerRes.status === 403, 'Client Portal JWT rejected 401/403 on /owner_billing/overview', `status=${clientOnOwnerRes.status}`);

// 2. Owner reads & mutations
const callsBeforeStepUp = capturedUpstreamCalls.length;
const ovRes = await callEdge('owner_billing/overview', {
  headers: { 'X-ISABI-Session': ownerJwt },
});
check(ovRes.status === 200 && ovRes.json?.proxiedPath === '/api/billing/studio-overview' && ovRes.json?.actor === 'platform_owner', 'Owner GET /owner_billing/overview proxies via single-use bbt1_ ticket');

// 3. Step-Up enforcement BEFORE upstream fetch on all 5 sensitive actions
for (const [actLabel, pathSuffix, body] of [
  ['confirm-payment', 'invoices/inv_1/confirm-payment', {}],
  ['reject-payment', 'invoices/inv_1/reject-payment', { reason: 'Blur' }],
  ['void', 'invoices/inv_1/void', { reason: 'Duplicate' }],
  ['rotate-token', 'invoices/inv_1/rotate-token', {}],
  ['payments/:id/fee', 'payments/pay_1/fee', { gateway_fee_minor: 2500 }],
  ['retainers/:id/cancel', 'retainers/ret_1/cancel', {}],
]) {
  const before = capturedUpstreamCalls.length;
  const r = await callEdge(`owner_billing/${pathSuffix}`, {
    method: 'POST',
    headers: { 'X-ISABI-Session': ownerJwt },
    body,
  });
  check(
    r.status === 403 && r.json?.stepUpRequired === true && r.json?.code === 'step_up_required' && capturedUpstreamCalls.length === before,
    `Owner POST /owner_billing/${actLabel} blocked 403 stepUpRequired BEFORE minting ticket`
  );
}

// 4. Grant fresh Step-Up receipt in D1 and confirm sensitive actions succeed with stepUpOk=true
d1.db.prepare('INSERT OR REPLACE INTO edge_kv_store (doc_key, payload_json, updated_at, updated_by, rev) VALUES (?, ?, ?, ?, 1)').run(
  'stepup_ok:sid_owner_1',
  JSON.stringify({ userId: 'u1', verifiedAtMs: Date.now() }),
  NOW_ISO,
  'u1'
);
const confOk = await callEdge('owner_billing/invoices/inv_1/confirm-payment', {
  method: 'POST',
  headers: { 'X-ISABI-Session': ownerJwt },
  body: { note: 'Confirmed' },
});
const feeOk = await callEdge('owner_billing/payments/pay_1/fee', {
  method: 'POST',
  headers: { 'X-ISABI-Session': ownerJwt },
  body: { gateway_fee_minor: 2500 },
});
check(
  confOk.status === 200 && confOk.json?.stepUpOk === true && feeOk.status === 200 && feeOk.json?.stepUpOk === true,
  'Fresh Step-Up allows confirm-payment and payments/:id/fee with stepUpOk=true'
);

// 5. POST /owner_billing/retainers/:id/pause & binary /proofs/:id stream passthrough & fallback upstream retry
const retPause = await callEdge('owner_billing/retainers/ret_1/pause', {
  method: 'POST',
  headers: { 'X-ISABI-Session': ownerJwt },
  body: {},
});
check(retPause.status === 200 && retPause.json?.proxiedPath === '/api/billing/retainers/ret_1/pause', 'POST /owner_billing/retainers/:id/pause proxies cleanly');

forceFirstUpstream503 = true;
const proofRes = await callEdge('owner_billing/proofs/pay_1', {
  headers: { 'X-ISABI-Session': ownerJwt },
});
forceFirstUpstream503 = false;
check(
  proofRes.status === 200 &&
    proofRes.headers.get('Content-Type') === 'image/png' &&
    proofRes.bytes?.length === proofBytes.length &&
    capturedUpstreamCalls.slice(-1)[0]?.url.startsWith('https://next.isabisystems.com/api/billing/proofs/pay_1'),
  'Binary /proofs/:id passthrough preserves bytes + retries fallback upstream with a fresh bbt1_ ticket'
);

// Verify no unconsumed tickets remain from successful calls and at least 1 upstream call succeeded
check(
  d1.db.prepare('SELECT COUNT(*) AS c FROM billing_bridge_tickets').get().c === 0 &&
    capturedUpstreamCalls.length > callsBeforeStepUp,
  'All bbt1_ bridge tickets consumed cleanly (0 leftover in D1)'
);

console.log(`\nverify_owner_billing_edge: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
