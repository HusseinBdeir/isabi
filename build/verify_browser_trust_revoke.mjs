#!/usr/bin/env node
/**
 * Comprehensive verification gate for epoch-bound trusted browser revocation across:
 *   Part A: Cloudflare Edge D1 (seat-scoped + workspace fleet revoke, cross-origin push_revoke_browsers,
 *           session + isabi_browser_trust cookie invalidation, kiosk ikt1.* device_trust_status,
 *           ISABIKiosk/ & build_ticket immunity)
 *   Part B: Local server.py SQLite 1:1 parity
 *   Part C: ISABI Command Center UI & i18n wiring checks (totp_auth.js, app.js, build/i18n_dict.json)
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

const SITE_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const APP_ROOT = path.resolve(
  process.env.ISABI_APP_SRC || process.env.ISABI_APP_DIR || path.join(SITE_ROOT, '..', 'isabi-app')
);

const { onRequest } = await import(pathToFileURL(path.join(SITE_ROOT, 'functions', 'app', 'api', '[[route]].js')).href);
const { signEdgeSession } = await import(pathToFileURL(path.join(SITE_ROOT, 'functions', '_lib', 'security.js')).href);
const { encodeBase32, decodeBase32, computeTotpAtStep } = await import(
  pathToFileURL(path.join(SITE_ROOT, 'functions', '_lib', 'totp.js')).href
);

let passed = 0;
let failed = 0;
function check(label, cond, extra) {
  if (cond) {
    passed += 1;
    console.log(`  ok   ${label}`);
  } else {
    failed += 1;
    console.error(`  FAIL ${label}`, extra !== undefined ? extra : '');
  }
}

const b64u = buf => Buffer.from(buf).toString('base64url');
function hashTestPin(pin) {
  const salt = crypto.randomBytes(16);
  const dk = crypto.pbkdf2Sync(String(pin), salt, 100000, 32, 'sha256');
  return `pbkdf2$sha256$100000$${b64u(salt)}$${b64u(dk)}`;
}

function nodeComputeTotp(secretB32, step, alg = 'SHA-1', digits = 6) {
  const key = Buffer.from(decodeBase32(secretB32));
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const macAlg = alg.toUpperCase().replace(/[^A-Z0-9]/g, '') === 'SHA256' ? 'sha256' : 'sha1';
  const hmac = crypto.createHmac(macAlg, key).update(msg).digest();
  const off = hmac[hmac.length - 1] & 0x0f;
  const codeInt =
    ((hmac[off] & 0x7f) << 24) |
    ((hmac[off + 1] & 0xff) << 16) |
    ((hmac[off + 2] & 0xff) << 8) |
    (hmac[off + 3] & 0xff);
  return String(codeInt % 10 ** digits).padStart(digits, '0');
}

function nodeHmacHex(secretB32, message) {
  const key = Buffer.from(decodeBase32(secretB32));
  return crypto.createHmac('sha256', key).update(String(message || ''), 'utf8').digest('hex');
}

function extractCookies(res) {
  const raw = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);
  const map = {};
  for (const line of raw) {
    const first = String(line || '').split(';')[0].trim();
    const eq = first.indexOf('=');
    if (eq > 0) map[first.slice(0, eq)] = first.slice(eq + 1);
  }
  return map;
}

class Stmt {
  constructor(db, sql, params = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }
  bind(...p) {
    return new Stmt(this.db, this.sql, p);
  }
  args() {
    const used = new Set(this.sql.match(/\?\d+/g) || []);
    if (!used.size) return this.params;
    const o = {};
    for (const k of used) {
      const v = this.params[Number(k.slice(1)) - 1];
      o[k] = v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v;
    }
    return [o];
  }
  async first() {
    return this.db.prepare(this.sql).get(...this.args()) || null;
  }
  async all() {
    return { results: this.db.prepare(this.sql).all(...this.args()) };
  }
  async run() {
    const r = this.db.prepare(this.sql).run(...this.args());
    return { success: true, meta: { changes: r.changes } };
  }
  runSync() {
    if (/^\s*(SELECT|WITH)\b/i.test(this.sql)) return { results: this.db.prepare(this.sql).all(...this.args()) };
    const r = this.db.prepare(this.sql).run(...this.args());
    return { success: true, results: [], meta: { changes: r.changes } };
  }
}

class D1 {
  constructor() {
    this.db = new DatabaseSync(':memory:');
  }
  prepare(sql) {
    return new Stmt(this.db, sql);
  }
  async batch(stmts) {
    this.db.exec('BEGIN');
    try {
      const out = stmts.map(s => s.runSync());
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  exec(sql) {
    this.db.exec(sql);
  }
}

async function runPartAEdge() {
  console.log('\n--- Part A: Cloudflare Edge Browser Trust Revocation Tests ---');
  const d1 = new D1();
  d1.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY, full_name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, pin_code TEXT DEFAULT '',
      role TEXT NOT NULL DEFAULT 'Entry', companies TEXT NOT NULL DEFAULT 'WTC', pbi_access TEXT DEFAULT 'full',
      statements_access TEXT DEFAULT 'full', status TEXT DEFAULT 'Active', last_login_at TEXT DEFAULT '',
      face_samples TEXT DEFAULT '[]', face_thumbs TEXT DEFAULT '[]', face_required INTEGER DEFAULT 0,
      face_updated_at TEXT DEFAULT '', seat_updated_at TEXT DEFAULT '', custom_perms TEXT DEFAULT '{}',
      auth_mode TEXT DEFAULT '', payload_json TEXT DEFAULT '{}'
    );
    CREATE TABLE auth_sessions (
      id TEXT PRIMARY KEY, user_id TEXT DEFAULT '', email TEXT DEFAULT '', full_name TEXT DEFAULT '',
      role TEXT DEFAULT '', companies TEXT DEFAULT '', device TEXT DEFAULT '', logged_in_at TEXT DEFAULT '',
      method TEXT DEFAULT 'PIN', confidence REAL, ip_hash TEXT DEFAULT ''
    );
    CREATE TABLE edge_kv_store (
      doc_key TEXT PRIMARY KEY, payload_json TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL DEFAULT '',
      updated_by TEXT DEFAULT '', rev INTEGER DEFAULT 1
    );
    CREATE TABLE build_tickets (
      ticket_hash TEXT PRIMARY KEY, expires_at TEXT NOT NULL, created_at TEXT DEFAULT '', used_count INTEGER DEFAULT 0
    );
  `);

  const env = { DB: d1, ISABI_JWT_SECRET: 'browser-trust-secret-' + crypto.randomBytes(12).toString('hex') };
  const seats = [
    { id: 'u1', name: 'Audit Owner', email: 'owner@isabi.test', role: 'Full Access (Owner)', cos: 'All', pin: '4321' },
    { id: 'u3', name: 'WTC Supervisor', email: 'wtc.sup@isabi.test', role: 'Supervisor', cos: 'WTC', pin: '5678' }
  ];
  const initTok = {};
  for (const s of seats) {
    d1.db.prepare('INSERT INTO users (id, full_name, email, pin_code, role, companies, auth_mode) VALUES (?,?,?,?,?,?,?)')
      .run(s.id, s.name, s.email, hashTestPin(s.pin), s.role, s.cos, 'either');
    const sid = `sess-${s.id}-0`;
    d1.db.prepare('INSERT INTO auth_sessions (id, user_id, email, full_name, role, companies) VALUES (?,?,?,?,?,?)')
      .run(sid, s.id, s.email, s.name, s.role, s.cos);
    initTok[s.id] = await signEdgeSession({ sid, sub: s.id, email: s.email, role: s.role, companies: s.cos, pbi: 'full' }, env);
  }

  async function api(routePath, { method = 'POST', body = {}, headers = {}, baseUrl = 'https://isabisystems.com/app/api/' } = {}) {
    const h = Object.assign({ 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.55' }, headers);
    const init = { method, headers: h };
    if (method !== 'GET' && method !== 'HEAD') {
      init.body = typeof body === 'string' ? body : JSON.stringify(body);
    }
    const req = new Request(baseUrl + routePath, init);
    const res = await onRequest({ request: req, env, params: { route: routePath.split('/') } });
    const txt = await res.text();
    let json = null;
    try { json = JSON.parse(txt); } catch (_) {}
    return { status: res.status, headers: res.headers, cookies: extractCookies(res), json, text: txt };
  }

  // Step-up & enroll u1 and u3
  await api('auth/login', { body: { email: 'owner@isabi.test', pin: '4321', method: 'PIN', step_up: true, verify_only: true }, headers: { 'X-ISABI-Session': initTok.u1 } });
  const begU1 = await api('auth/totp', { body: { action: 'enroll_begin' }, headers: { 'X-ISABI-Session': initTok.u1 } });
  const secU1 = begU1.json.secret;
  const baseStep = Math.floor(Date.now() / 30000);
  await api('auth/totp', { body: { action: 'enroll_confirm', code: nodeComputeTotp(secU1, baseStep - 1) }, headers: { 'X-ISABI-Session': initTok.u1 } });

  await api('auth/login', { body: { email: 'wtc.sup@isabi.test', pin: '5678', method: 'PIN', step_up: true, verify_only: true }, headers: { 'X-ISABI-Session': initTok.u3 } });
  const begU3 = await api('auth/totp', { body: { action: 'enroll_begin' }, headers: { 'X-ISABI-Session': initTok.u3 } });
  const secU3 = begU3.json.secret;
  await api('auth/totp', { body: { action: 'enroll_confirm', code: nodeComputeTotp(secU3, baseStep - 1) }, headers: { 'X-ISABI-Session': initTok.u3 } });

  // Mint browser sessions + isabi_browser_trust cookies via TOTP login (same-origin cookie mode)
  const loginU1 = await api('auth/totp', {
    body: { action: 'login', email: 'owner@isabi.test', code: nodeComputeTotp(secU1, baseStep) },
    headers: { 'Sec-Fetch-Site': 'same-origin' }
  });
  const loginU3 = await api('auth/totp', {
    body: { action: 'login', email: 'wtc.sup@isabi.test', code: nodeComputeTotp(secU3, baseStep) },
    headers: { 'Sec-Fetch-Site': 'same-origin' }
  });
  const u1Sess = `isabi_edge_sess=${loginU1.cookies.isabi_edge_sess}`;
  const u1Trust = `isabi_browser_trust=${loginU1.cookies.isabi_browser_trust}`;
  const u3Sess = `isabi_edge_sess=${loginU3.cookies.isabi_edge_sess}`;
  const u3Trust = `isabi_browser_trust=${loginU3.cookies.isabi_browser_trust}`;
  check('Edge TOTP logins mint session & isabi_browser_trust cookies for u1 + u3',
    Boolean(loginU1.cookies.isabi_edge_sess && loginU1.cookies.isabi_browser_trust && loginU3.cookies.isabi_edge_sess && loginU3.cookies.isabi_browser_trust)
  );

  // Enroll wildcard kiosk TOTP via build_ticket so kiosk device_bootstrap_totp can issue ikt1.* tokens + test build_ticket immunity
  const btRaw = 'bt1_' + crypto.randomBytes(32).toString('base64url');
  const btHash = crypto.createHash('sha256').update(btRaw, 'utf8').digest('hex');
  d1.db.prepare('INSERT INTO build_tickets (ticket_hash, expires_at, created_at, used_count) VALUES (?,?,?,0)')
    .run(btHash, new Date(Date.now() + 600000).toISOString(), new Date().toISOString());
  const btEnroll = await api('auth/totp', { body: { action: 'build_bootstrap_enroll' }, headers: { 'X-ISABI-Session': btRaw } });
  check('Edge build_bootstrap_enroll returns secrets', btEnroll.status === 200 && Boolean(btEnroll.json.items?.pos?.secret), JSON.stringify(btEnroll.json));

  // Issue ikt1.* for u3 (via supervisor step) and u1
  d1.db.prepare("UPDATE user_totp SET last_used_step = ? WHERE user_id IN ('u1','u3')").run(baseStep - 3);
  const posBootU3 = await api('kiosk/verify', {
    body: { op: 'device_bootstrap_totp', scope: 'pos', site: 'LAUNA', code: nodeComputeTotp(secU3, baseStep + 1) }
  });
  const attBootU1 = await api('kiosk/verify', {
    body: { op: 'device_bootstrap_totp', scope: 'attendance', site: 'PLMS', code: nodeComputeTotp(secU1, baseStep + 1) }
  });
  const iktU3 = posBootU3.json?.browserTrustToken || '';
  const iktU1 = attBootU1.json?.browserTrustToken || '';
  check('Edge device_bootstrap_totp returns ikt1.* tokens for u3 and u1',
    iktU3.startsWith('ikt1.') && iktU1.startsWith('ikt1.'),
    JSON.stringify({ posBootU3: posBootU3.json, attBootU1: attBootU1.json })
  );

  // Guard checks on revoke_trusted_browsers
  const noStepRevoke = await api('auth/totp', {
    body: { action: 'revoke_trusted_browsers', scope: 'seat', user_id: 'u3' },
    headers: { Cookie: `${u1Sess}; ${u1Trust}`, 'Sec-Fetch-Site': 'same-origin' }
  });
  check('Edge revoke_trusted_browsers without Step-Up returns 403 step_up_required',
    noStepRevoke.status === 403 && noStepRevoke.json?.step_up_required === true,
    JSON.stringify(noStepRevoke.json)
  );

  // Step-up u3 and verify non-Owner cannot invoke fleet scope
  await api('auth/login', {
    body: { email: 'wtc.sup@isabi.test', pin: '5678', method: 'PIN', step_up: true, verify_only: true },
    headers: { Cookie: `${u3Sess}; ${u3Trust}`, 'Sec-Fetch-Site': 'same-origin' }
  });
  const nonOwnerFleet = await api('auth/totp', {
    body: { action: 'revoke_trusted_browsers', scope: 'fleet' },
    headers: { Cookie: `${u3Sess}; ${u3Trust}`, 'Sec-Fetch-Site': 'same-origin' }
  });
  check('Edge non-Owner cannot revoke fleet browsers (403)', nonOwnerFleet.status === 403);

  // Step-up Owner and revoke u3 seat browsers ONLY
  await api('auth/login', {
    body: { email: 'owner@isabi.test', pin: '4321', method: 'PIN', step_up: true, verify_only: true },
    headers: { Cookie: `${u1Sess}; ${u1Trust}`, 'Sec-Fetch-Site': 'same-origin' }
  });
  const seatRevoke = await api('auth/totp', {
    body: { action: 'revoke_trusted_browsers', scope: 'seat', user_id: 'u3' },
    headers: { Cookie: `${u1Sess}; ${u1Trust}`, 'Sec-Fetch-Site': 'same-origin' }
  });
  check('Edge Owner seat-scoped revoke succeeds with seat_browser_epoch=2 & browser_epoch=1',
    seatRevoke.status === 200 && seatRevoke.json?.ok === true &&
    seatRevoke.json.seat_browser_epoch === 2 && seatRevoke.json.browser_epoch === 1 &&
    seatRevoke.json.self_revoked === false,
    JSON.stringify(seatRevoke.json)
  );

  const meU3AfterSeat = await api('auth/me', { method: 'GET', headers: { Cookie: `${u3Sess}; ${u3Trust}` } });
  const usersU3AfterSeat = await api('users', { method: 'GET', headers: { Cookie: `${u3Sess}; ${u3Trust}` } });
  const meU1AfterSeat = await api('auth/me', { method: 'GET', headers: { Cookie: `${u1Sess}; ${u1Trust}` } });
  const pinU3StaleCookie = await api('auth/login', {
    body: { email: 'wtc.sup@isabi.test', pin: '5678', method: 'PIN' },
    headers: { Cookie: u3Trust, 'Sec-Fetch-Site': 'same-origin' }
  });
  const pinU1ValidCookie = await api('auth/login', {
    body: { email: 'owner@isabi.test', pin: '4321', method: 'PIN' },
    headers: { Cookie: u1Trust, 'Sec-Fetch-Site': 'same-origin', 'CF-Connecting-IP': '198.51.100.77' }
  });
  const statusIktU3Seat = await api('kiosk/verify', { body: { op: 'device_trust_status', browserTrustToken: iktU3 } });
  const statusIktU1Seat = await api('kiosk/verify', { body: { op: 'device_trust_status', browserTrustToken: iktU1 } });
  const statusPreEpoch = await api('kiosk/verify', { body: { op: 'device_trust_status' } });
  check('Seat revoke invalidates u3 session (401 on /users, authenticated=false on /auth/me), u3 trust cookie (403 browser_trust_required), and u3 ikt1.* while u1 & pre-epoch empty token remain trusted',
    usersU3AfterSeat.status === 401 &&
    meU3AfterSeat.status === 200 && meU3AfterSeat.json?.authenticated === false && meU3AfterSeat.json?.browser_trusted === false &&
    meU1AfterSeat.status === 200 && meU1AfterSeat.json?.authenticated === true &&
    pinU3StaleCookie.status === 403 && pinU3StaleCookie.json?.browser_trust_required === true &&
    pinU1ValidCookie.status === 200 &&
    statusIktU3Seat.status === 200 && statusIktU3Seat.json?.trusted === false &&
    statusIktU1Seat.status === 200 && statusIktU1Seat.json?.trusted === true &&
    statusPreEpoch.status === 200 && statusPreEpoch.json?.trusted === true,
    JSON.stringify({
      usersU3: usersU3AfterSeat.json, meU3: meU3AfterSeat.json, meU1Status: meU1AfterSeat.status,
      pinU3: pinU3StaleCookie.json, pinU1Status: pinU1ValidCookie.status,
      iktU3: statusIktU3Seat.json, iktU1: statusIktU1Seat.json, preEpoch: statusPreEpoch.json
    })
  );

  // Re-mint u3 session + verify ISABIKiosk/ UA immunity before fleet wipe
  d1.db.prepare("UPDATE user_totp SET last_used_step = ? WHERE user_id = 'u3'").run(baseStep - 3);
  const reLoginU3 = await api('auth/totp', {
    body: { action: 'login', email: 'wtc.sup@isabi.test', code: nodeComputeTotp(secU3, baseStep + 1) },
    headers: { 'Sec-Fetch-Site': 'same-origin' }
  });
  const u3NewSess = `isabi_edge_sess=${reLoginU3.cookies.isabi_edge_sess}`;

  // Cross-origin push_revoke_browsers signed by non-Owner u3 -> bumps ONLY u3 seat_browser_epoch (2 -> 3), workspace browser_epoch stays 1
  const ts1 = Date.now();
  const nonce1 = crypto.randomBytes(8).toString('hex');
  const sigU3 = nodeHmacHex(secU3, `bhf-revoke-browsers-v1|isabi|wtc.sup@isabi.test|auth-dev-1|${ts1}|${nonce1}`);
  const pushSeat = await api('auth/totp', {
    body: { action: 'push_revoke_browsers', accountEmail: 'wtc.sup@isabi.test', deviceId: 'auth-dev-1', ts: ts1, nonce: nonce1, sig: sigU3 },
    headers: { Origin: 'https://auth.husseinbdeir.workers.dev' }
  });
  check('Cross-origin push_revoke_browsers by non-Owner bumps seat epoch only (scope=seat)',
    pushSeat.status === 200 && pushSeat.json?.scope === 'seat' &&
    pushSeat.json.seatBrowserEpoch === 3 && pushSeat.json.browserEpoch === 1 &&
    pushSeat.headers.get('Access-Control-Allow-Origin') === 'https://auth.husseinbdeir.workers.dev',
    JSON.stringify(pushSeat.json)
  );

  // Replay of nonce blocked
  const pushReplay = await api('auth/totp', {
    body: { action: 'push_revoke_browsers', accountEmail: 'wtc.sup@isabi.test', deviceId: 'auth-dev-1', ts: ts1, nonce: nonce1, sig: sigU3 },
    headers: { Origin: 'https://auth.husseinbdeir.workers.dev' }
  });
  check('Cross-origin push_revoke_browsers blocks nonce replay (401)', pushReplay.status === 401);

  // Cross-origin push_revoke_browsers signed by Owner u1 -> bumps workspace browser_epoch (1 -> 2)!
  const ts2 = Date.now();
  const nonce2 = crypto.randomBytes(8).toString('hex');
  const sigU1 = nodeHmacHex(secU1, `bhf-revoke-browsers-v1|isabi|owner@isabi.test|auth-dev-1|${ts2}|${nonce2}`);
  const pushFleet = await api('auth/totp', {
    body: { action: 'push_revoke_browsers', accountEmail: 'owner@isabi.test', deviceId: 'auth-dev-1', ts: ts2, nonce: nonce2, sig: sigU1 },
    headers: { Origin: 'https://auth.husseinbdeir.workers.dev' }
  });
  check('Cross-origin push_revoke_browsers by Owner bumps workspace browser_epoch to 2 (scope=fleet)',
    pushFleet.status === 200 && pushFleet.json?.scope === 'fleet' && pushFleet.json.browserEpoch === 2,
    JSON.stringify(pushFleet.json)
  );

  // Verify u1 session, u1 trust cookie, u3 session, u1 ikt1.*, AND empty pre-epoch device_trust_status are now revoked,
  // while ISABIKiosk/1.0 and build_ticket remain immune!
  const meU1AfterFleet = await api('auth/me', { method: 'GET', headers: { Cookie: `${u1Sess}; ${u1Trust}` } });
  const usersU1AfterFleet = await api('users', { method: 'GET', headers: { Cookie: `${u1Sess}; ${u1Trust}` } });
  const usersU3AfterFleet = await api('users', { method: 'GET', headers: { Cookie: u3NewSess } });
  const pinU1AfterFleet = await api('auth/login', {
    body: { email: 'owner@isabi.test', pin: '4321', method: 'PIN' },
    headers: { Cookie: u1Trust, 'Sec-Fetch-Site': 'same-origin', 'CF-Connecting-IP': '198.51.100.78' }
  });
  const statusIktU1Fleet = await api('kiosk/verify', { body: { op: 'device_trust_status', browserTrustToken: iktU1 } });
  const statusEmptyFleet = await api('kiosk/verify', { body: { op: 'device_trust_status' } });
  const pinKioskImmune = await api('auth/login', {
    body: { email: 'owner@isabi.test', pin: '4321', method: 'PIN' },
    headers: { 'User-Agent': 'Mozilla/5.0 ISABIKiosk/1.0', 'CF-Connecting-IP': '198.51.100.79' }
  });
  const usersBuildTicketImmune = await api('users', { method: 'GET', headers: { 'X-ISABI-Session': btRaw } });
  const passkeyStaleTrust = await api('auth/passkeys', {
    body: { action: 'auth_verify', purpose: 'login', challengeId: 'stale-pk-ch', credential: { id: 'pk-1' }, email: 'owner@isabi.test' },
    headers: { Cookie: u1Trust, 'Sec-Fetch-Site': 'same-origin' }
  });
  check('Fleet revoke evicts Owner + Supervisor sessions/cookies/ikt1.*/pre-epoch tokens and blocks Passkey login (403) while ISABIKiosk PIN login & build_ticket stay 200 immune',
    usersU1AfterFleet.status === 401 &&
    meU1AfterFleet.status === 200 && meU1AfterFleet.json?.authenticated === false && meU1AfterFleet.json?.browser_trusted === false &&
    usersU3AfterFleet.status === 401 &&
    pinU1AfterFleet.status === 403 && pinU1AfterFleet.json?.browser_trust_required === true &&
    passkeyStaleTrust.status === 403 && passkeyStaleTrust.json?.browser_trust_required === true &&
    statusIktU1Fleet.status === 200 && statusIktU1Fleet.json?.trusted === false &&
    statusEmptyFleet.status === 200 && statusEmptyFleet.json?.trusted === false && statusEmptyFleet.json?.browserEpoch === 2 &&
    pinKioskImmune.status === 200 && Boolean(pinKioskImmune.json?.token) &&
    usersBuildTicketImmune.status === 200,
    JSON.stringify({
      usersU1: usersU1AfterFleet.status, meU1: meU1AfterFleet.json?.authenticated,
      usersU3: usersU3AfterFleet.status, pinU1: pinU1AfterFleet.status,
      passkeyStale: passkeyStaleTrust.json,
      iktU1: statusIktU1Fleet.json, emptyFleet: statusEmptyFleet.json,
      kioskPin: pinKioskImmune.status, btUsers: usersBuildTicketImmune.status
    })
  );
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
    srv.on('error', reject);
  });
}

function httpReq(url, method = 'GET', bodyObj = null, extraHdrs = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const data = bodyObj !== null ? Buffer.from(JSON.stringify(bodyObj), 'utf8') : null;
    const headers = Object.assign({}, extraHdrs);
    if (data !== null) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = data.length;
    }
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (_) {}
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (data !== null) req.write(data);
    req.end();
  });
}

async function runPartBLocalServer() {
  console.log('\n--- Part B: Local server.py SQLite Parity Tests ---');
  const port = await freePort();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isabi-bt-local-'));
  const dbPath = path.join(tmpDir, 'mfg.db');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY, full_name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, pin_code TEXT DEFAULT '',
      role TEXT NOT NULL DEFAULT 'Entry', companies TEXT NOT NULL DEFAULT 'WTC', pbi_access TEXT DEFAULT 'full',
      statements_access TEXT DEFAULT 'full', status TEXT DEFAULT 'Active', last_login_at TEXT DEFAULT '',
      face_samples TEXT DEFAULT '[]', face_thumbs TEXT DEFAULT '[]', face_required INTEGER DEFAULT 0,
      face_updated_at TEXT DEFAULT '', seat_updated_at TEXT DEFAULT '', custom_perms TEXT DEFAULT '{}',
      auth_mode TEXT DEFAULT '', payload_json TEXT DEFAULT '{}'
    );
    CREATE TABLE auth_sessions (
      id TEXT PRIMARY KEY, user_id TEXT, email TEXT, full_name TEXT, role TEXT, companies TEXT,
      device TEXT, logged_in_at TEXT, method TEXT DEFAULT 'PIN', confidence REAL, ip_hash TEXT DEFAULT ''
    );
    CREATE TABLE edge_kv_store (doc_key TEXT PRIMARY KEY, updated_at TEXT DEFAULT '', payload_json TEXT DEFAULT '{}');
  `);
  db.prepare('INSERT INTO users (id, full_name, email, pin_code, role, companies, auth_mode) VALUES (?,?,?,?,?,?,?)')
    .run('u1', 'Audit Owner', 'owner@isabi.local', hashTestPin('4321'), 'Full Access (Owner)', 'All', 'either');
  db.prepare('INSERT INTO users (id, full_name, email, pin_code, role, companies, auth_mode) VALUES (?,?,?,?,?,?,?)')
    .run('u3', 'WTC Supervisor', 'wtc.sup@isabi.local', hashTestPin('5678'), 'Supervisor', 'WTC', 'either');
  db.close();

  const pyExe = process.env.PYTHON || 'C:\\Users\\hbdei\\.local\\python312\\python.exe';
  const srv = spawn(fs.existsSync(pyExe) ? pyExe : 'python', ['server.py', String(port)], {
    cwd: APP_ROOT,
    env: Object.assign({}, process.env, { MFG_DB_PATH: dbPath }),
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true
  });
  let srvErr = '';
  srv.stderr.on('data', d => { srvErr += d.toString(); });

  try {
    let up = false;
    for (let i = 0; i < 60; i += 1) {
      try {
        const st = await httpReq(`http://localhost:${port}/api/status`, 'GET');
        if (st.status === 200) { up = true; break; }
      } catch (_) {}
      await new Promise(r => setTimeout(r, 150));
    }
    check('local server.py booted', up);
    if (!up) throw new Error('local server.py failed to start');

    const base = `http://localhost:${port}`;
    const originHdr = { Origin: base };
    const lU1 = await httpReq(`${base}/api/auth/login`, 'POST', { email: 'owner@isabi.local', pin: '4321', method: 'PIN' });
    const lU3 = await httpReq(`${base}/api/auth/login`, 'POST', { email: 'wtc.sup@isabi.local', pin: '5678', method: 'PIN' });
    const tokU1 = lU1.json.token;
    const tokU3 = lU3.json.token;

    await httpReq(`${base}/api/auth/login`, 'POST', { email: 'owner@isabi.local', pin: '4321', method: 'PIN', step_up: true, verify_only: true }, { 'X-ISABI-Session': tokU1 });
    const bU1 = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'enroll_begin' }, Object.assign({ 'X-ISABI-Session': tokU1 }, originHdr));
    const secU1 = bU1.json.secret;
    const sNow = Math.floor(Date.now() / 30000);
    await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'enroll_confirm', code: nodeComputeTotp(secU1, sNow - 1) }, Object.assign({ 'X-ISABI-Session': tokU1 }, originHdr));

    await httpReq(`${base}/api/auth/login`, 'POST', { email: 'wtc.sup@isabi.local', pin: '5678', method: 'PIN', step_up: true, verify_only: true }, { 'X-ISABI-Session': tokU3 });
    const bU3 = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'enroll_begin' }, Object.assign({ 'X-ISABI-Session': tokU3 }, originHdr));
    const secU3 = bU3.json.secret;
    await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'enroll_confirm', code: nodeComputeTotp(secU3, sNow - 1) }, Object.assign({ 'X-ISABI-Session': tokU3 }, originHdr));

    const totpU1 = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'login', email: 'owner@isabi.local', code: nodeComputeTotp(secU1, sNow) }, originHdr);
    const totpU3 = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'login', email: 'wtc.sup@isabi.local', code: nodeComputeTotp(secU3, sNow) }, originHdr);
    const cookieOf = r => {
      const arr = Array.isArray(r.headers['set-cookie']) ? r.headers['set-cookie'] : [r.headers['set-cookie'] || ''];
      return arr.map(s => String(s).split(';')[0]).filter(s => s.startsWith('isabi_browser_trust='))[0] || '';
    };
    const trustU1 = cookieOf(totpU1);
    const trustU3 = cookieOf(totpU3);
    const sessTokU1 = totpU1.json.token;
    const sessTokU3 = totpU3.json.token;
    check('local TOTP logins mint tokens & isabi_browser_trust cookies', Boolean(sessTokU1 && sessTokU3 && trustU1 && trustU3));

    // Issue ikt1.* for u3 via device_bootstrap_totp
    const kBootU3 = await httpReq(`${base}/api/kiosk/verify`, 'POST', {
      op: 'device_bootstrap_totp',
      scope: 'pos',
      site: 'LAUNA',
      code: nodeComputeTotp(secU3, sNow + 1)
    });
    const localIktU3 = kBootU3.json?.browserTrustToken || '';
    check('local device_bootstrap_totp issues ikt1.* token', localIktU3.startsWith('ikt1.'));

    // Seat-scoped revoke without step-up -> 403
    const noStepLoc = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'revoke_trusted_browsers', scope: 'seat', user_id: 'u3' }, Object.assign({ 'X-ISABI-Session': sessTokU1 }, originHdr));
    check('local revoke_trusted_browsers requires step-up (403)', noStepLoc.status === 403 && noStepLoc.json?.step_up_required === true);

    await httpReq(`${base}/api/auth/login`, 'POST', { email: 'owner@isabi.local', pin: '4321', method: 'PIN', step_up: true, verify_only: true }, { 'X-ISABI-Session': sessTokU1 });
    const locSeatRev = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'revoke_trusted_browsers', scope: 'seat', user_id: 'u3' }, Object.assign({ 'X-ISABI-Session': sessTokU1 }, originHdr));
    const locUsersU3 = await httpReq(`${base}/api/users`, 'GET', null, { 'X-ISABI-Session': sessTokU3 });
    const locMeU3 = await httpReq(`${base}/api/auth/me`, 'GET', null, { 'X-ISABI-Session': sessTokU3 });
    const locMeU1 = await httpReq(`${base}/api/auth/me`, 'GET', null, { 'X-ISABI-Session': sessTokU1 });
    const locPinU3 = await httpReq(`${base}/api/auth/login`, 'POST', { email: 'wtc.sup@isabi.local', pin: '5678', method: 'PIN' }, { Cookie: trustU3 });
    const locIktU3 = await httpReq(`${base}/api/kiosk/verify`, 'POST', { op: 'device_trust_status', browserTrustToken: localIktU3 });
    const locEmptyPre = await httpReq(`${base}/api/kiosk/verify`, 'POST', { op: 'device_trust_status' });
    check('local seat revoke invalidates u3 session/cookie/ikt1.* while u1 & empty pre-epoch stay valid',
      locSeatRev.status === 200 && locSeatRev.json?.seat_browser_epoch === 2 &&
      locUsersU3.status === 401 &&
      locMeU3.status === 200 && locMeU3.json?.authenticated === false && locMeU3.json?.browser_trusted === false &&
      locMeU1.status === 200 && locMeU1.json?.authenticated === true &&
      locPinU3.status === 403 && locPinU3.json?.browser_trust_required === true &&
      locIktU3.status === 200 && locIktU3.json?.trusted === false &&
      locEmptyPre.status === 200 && locEmptyPre.json?.trusted === true,
      JSON.stringify({ locUsersU3: locUsersU3.status, locMeU3: locMeU3.json, locMeU1Auth: locMeU1.json?.authenticated, locPinU3: locPinU3.json, locIktU3: locIktU3.json, locEmptyPre: locEmptyPre.json })
    );

    // Owner cross-origin push_revoke_browsers -> fleet epoch 2
    const ts = Date.now();
    const nonce = crypto.randomBytes(8).toString('hex');
    const sig = nodeHmacHex(secU1, `bhf-revoke-browsers-v1|isabi|owner@isabi.local|auth-local-1|${ts}|${nonce}`);
    const locPushFleet = await httpReq(`${base}/api/auth/totp`, 'POST', {
      action: 'push_revoke_browsers',
      accountEmail: 'owner@isabi.local',
      deviceId: 'auth-local-1',
      ts,
      nonce,
      sig
    }, { Origin: 'https://auth.husseinbdeir.workers.dev' });
    const locUsersU1Fleet = await httpReq(`${base}/api/users`, 'GET', null, { 'X-ISABI-Session': sessTokU1 });
    const locMeU1Fleet = await httpReq(`${base}/api/auth/me`, 'GET', null, { 'X-ISABI-Session': sessTokU1 });
    const locEmptyPost = await httpReq(`${base}/api/kiosk/verify`, 'POST', { op: 'device_trust_status' });
    const locKioskPin = await httpReq(`${base}/api/auth/login`, 'POST', { email: 'owner@isabi.local', pin: '4321', method: 'PIN' }, { 'User-Agent': 'Mozilla/5.0 ISABIKiosk/1.0' });
    check('local Owner push_revoke_browsers bumps browserEpoch=2 & blocks stale sessions + empty token while ISABIKiosk PIN stays 200',
      locPushFleet.status === 200 && locPushFleet.json?.browserEpoch === 2 &&
      locUsersU1Fleet.status === 401 &&
      locMeU1Fleet.status === 200 && locMeU1Fleet.json?.authenticated === false && locMeU1Fleet.json?.browser_trusted === false &&
      locEmptyPost.status === 200 && locEmptyPost.json?.trusted === false &&
      locKioskPin.status === 200 && Boolean(locKioskPin.json?.token),
      JSON.stringify({ locPushFleet: locPushFleet.json, locUsersU1Fleet: locUsersU1Fleet.status, locMeU1Fleet: locMeU1Fleet.json, locEmptyPost: locEmptyPost.json, locKioskPin: locKioskPin.status })
    );
  } finally {
    if (srvErr && failed) console.error('server.py stderr tail:\n' + srvErr.slice(-1200));
    try { srv.kill('SIGKILL'); } catch (_) {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  }
}

async function runPartCUiCheck() {
  console.log('\n--- Part C: ISABI Command Center UI & i18n Wiring Checks ---');
  const totpJs = fs.readFileSync(path.join(APP_ROOT, 'js', 'totp_auth.js'), 'utf8');
  const appJs = fs.readFileSync(path.join(APP_ROOT, 'js', 'app.js'), 'utf8');
  const dict = JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'build', 'i18n_dict.json'), 'utf8'));

  check('totp_auth.js exposes #totpBrowserTrustBar + per-seat & fleet revoke buttons',
    totpJs.includes('totpBrowserTrustBar') &&
    totpJs.includes('totpRevokeSeatBrowsersBtn') &&
    totpJs.includes('totpRevokeFleetBrowsersBtn') &&
    totpJs.includes('data-totp-revoke-seat-browsers') &&
    totpJs.includes("action: 'revoke_trusted_browsers'")
  );
  check('app.js probes /api/auth/me on 401 and opens #authTotpPane on browser_trust_required / !browser_trusted',
    appJs.includes('setBrowserUntrustedGateMode(Boolean(d.browser_trust_required && !d.browser_trusted))') &&
    appJs.includes('STATE.browserEpoch') &&
    appJs.includes('onSelfBrowserRevoked')
  );
  check('Hard Rule 1: totp_auth.js contains zero em-dashes, arrows, or internal branding',
    !totpJs.includes('\u2014') && !totpJs.includes('\u2192') && !/\bTHEO\b/i.test(totpJs)
  );
  const reqKeys = [
    'Could not revoke trusted browsers.',
    'Revoke All Workspace Browsers',
    'Revoke Browsers',
    'Revoke Seat Browsers',
    'Seat epoch',
    'Trusted Browsers',
    'Trusted browsers revoked.',
    'Workspace epoch',
    'Workspace trusted browsers revoked.'
  ];
  check('i18n_dict.json contains curated EN/AR/FR entries for all 9 browser trust keys',
    reqKeys.every(k => Boolean(dict.ar && dict.ar[k] && dict.fr && dict.fr[k]))
  );

  // Execute performLogin from app.js in vm to verify both bypass2FA + cached-PIN handle 403 browser_trust_required before Face ID sample scrub
  const plStart = appJs.indexOf('async function performLogin(');
  const plEnd = appJs.indexOf('  // ============================================================================\n  // MORNING POCKET BRIEF');
  const plSrc = plStart >= 0 && plEnd > plStart ? appJs.slice(plStart, plEnd) : '';
  check('Extracted performLogin source for vm execution', plSrc.includes('setBrowserUntrustedGateMode(true)'));
  if (plSrc) {
    const faceVec = new Array(128).fill(0.1);
    const fakeUser = {
      id: 'u-face',
      email: 'face@isabi.test',
      full_name: 'Face Seat',
      role: 'Supervisor',
      companies: 'WTC',
      status: 'Active',
      pin_code: '5678',
      face_samples: [faceVec.slice()],
      auth_mode: 'either'
    };
    let untrustedGateSet = false;
    let lastAuthErr = '';
    let lastAuthErrOpts = null;
    const sandbox = {
      Date, Array, Object, String, Number, Boolean, Math, Promise,
      document: { documentElement: { dataset: {} }, getElementById: () => null },
      navigator: { userAgent: 'Mozilla/5.0', webdriver: true },
      window: { matchMedia: () => ({ matches: false }), navigator: {}, ISABI_HAS_EDGE_API: true },
      localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
      $: () => null,
      norm: s => String(s || '').trim().toLowerCase(),
      rosterIsServerHeld: () => false,
      isDemoSandboxSession: () => false,
      flushPendingSignOutBeforeLogin: async () => {},
      hasServerApi: () => true,
      setBrowserUntrustedGateMode: v => { untrustedGateSet = Boolean(v); },
      authError: (msg, o) => { lastAuthErr = msg; lastAuthErrOpts = o || {}; },
      edgeApiFetch: async () => ({
        ok: false,
        status: 403,
        json: async () => ({ ok: false, browser_trust_required: true, error: 'Browser trust revoked' })
      }),
      setEdgeSessionToken: () => {},
      effectiveSeatAuthMode: () => 'either',
      userRequiresFace2FA: () => false,
      userFaceSamples: u => (Array.isArray(u?.face_samples) ? u.face_samples : []),
      mergeUserRow: (a, b) => Object.assign({}, a, b),
      nowStamp: () => '2026-12-06 00:00:00',
      loginLockUntil: 0,
      loginAttempts: 0,
      _edgeCookieAuthed: false,
      DEFAULT_USERS: [],
      MULTI_INDUSTRY_ROLE_SEATS: [],
      DEMO_SEAT_PINS: {},
      DEMO_FALLBACK_PIN: '0000',
      STATE: { users: [fakeUser] },
      FACE_STATE: {
        lastLiveGateDescriptor: faceVec.slice(),
        lastLiveGateAt: Date.now(),
        lastVerifiedDescriptor: faceVec.slice()
      }
    };
    const { default: vm } = await import('node:vm');
    const ctx = vm.createContext(sandbox);
    vm.runInContext(plSrc + '\nthis.__performLogin = performLogin;', ctx);
    const plRes = await ctx.__performLogin('face@isabi.test', '', {
      bypass2FA: true,
      method: 'Face ID',
      confidence: 95,
      faceDescriptor: faceVec.slice()
    });
    check('performLogin 2nd /auth/login 403 browser_trust_required opens gate and preserves face_samples',
      plRes === false &&
      untrustedGateSet === true &&
      fakeUser.face_samples.length === 1 &&
      !fakeUser.face_redacted &&
      lastAuthErrOpts?.noShake === true &&
      lastAuthErrOpts?.keepPin === true,
      JSON.stringify({ plRes, untrustedGateSet, faceLen: fakeUser.face_samples.length, redacted: fakeUser.face_redacted, lastAuthErrOpts, lastAuthErr })
    );
  }
}

await runPartAEdge();
await runPartBLocalServer();
await runPartCUiCheck();

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
assert.equal(failed, 0, `${failed} check(s) failed`);
console.log('ALL_ISABI_BROWSER_TRUST_REVOCATION_CHECKS_PASSED');
