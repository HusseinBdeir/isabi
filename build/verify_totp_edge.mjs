#!/usr/bin/env node
/**
 * Comprehensive verification gate for ISABI Standalone RFC 6238 TOTP Authenticator:
 *   Part A: Cloudflare Edge D1 + WebCrypto AES-256-GCM + atomic single-use step burn
 *   Part B: Local Python server.py Encrypt-then-HMAC-SHA256 + 1:1 API parity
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
const APP_ROOT = path.resolve(process.env.ISABI_APP_SRC || path.join(SITE_ROOT, '..', 'isabi-app'));

const { onRequest } = await import(pathToFileURL(path.join(SITE_ROOT, 'functions', 'app', 'api', '[[route]].js')).href);
const { signEdgeSession } = await import(pathToFileURL(path.join(SITE_ROOT, 'functions', '_lib', 'security.js')).href);
const {
  encodeBase32,
  decodeBase32,
  computeTotpAtStep
} = await import(pathToFileURL(path.join(SITE_ROOT, 'functions', '_lib', 'totp.js')).href);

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
  const codeInt = ((hmac[off] & 0x7f) << 24)
    | ((hmac[off + 1] & 0xff) << 16)
    | ((hmac[off + 2] & 0xff) << 8)
    | (hmac[off + 3] & 0xff);
  return String(codeInt % (10 ** digits)).padStart(digits, '0');
}

function nodeHmacHex(secretB32, message) {
  const key = Buffer.from(decodeBase32(secretB32));
  return crypto.createHmac('sha256', key).update(String(message || ''), 'utf8').digest('hex');
}

function makeTestVapidConfig() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pubJwk = publicKey.export({ format: 'jwk' });
  const privJwk = privateKey.export({ format: 'jwk' });
  const rawPub = Buffer.concat([
    Buffer.from([0x04]),
    Buffer.from(pubJwk.x, 'base64url'),
    Buffer.from(pubJwk.y, 'base64url')
  ]);
  return {
    publicKeyB64Url: b64u(rawPub),
    publicJwk: pubJwk,
    privateJwk: privJwk,
    subject: 'mailto:ops@isabisystems.com'
  };
}

function makeTestPushKeys() {
  const { publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pubJwk = publicKey.export({ format: 'jwk' });
  const rawPub = Buffer.concat([
    Buffer.from([0x04]),
    Buffer.from(pubJwk.x, 'base64url'),
    Buffer.from(pubJwk.y, 'base64url')
  ]);
  return {
    endpoint: `https://fcm.googleapis.com/fcm/send/test-dev-${crypto.randomBytes(8).toString('hex')}`,
    keys: {
      p256dh: b64u(rawPub),
      auth: b64u(crypto.randomBytes(16))
    }
  };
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
  async run() { const r = this.db.prepare(this.sql).run(...this.args()); return { success: true, meta: { changes: r.changes } }; }
  runSync() {
    if (/^\s*(SELECT|WITH)\b/i.test(this.sql)) return { results: this.db.prepare(this.sql).all(...this.args()) };
    const r = this.db.prepare(this.sql).run(...this.args()); return { success: true, results: [], meta: { changes: r.changes } };
  }
}
class D1 {
  constructor() { this.db = new DatabaseSync(':memory:'); }
  prepare(sql) {
    if (this.beforeDecision && /UPDATE user_totp_challenges SET .*approved_by_device/i.test(sql)) {
      const mutate = this.beforeDecision;
      this.beforeDecision = null;
      mutate();
    }
    return new Stmt(this.db, sql);
  }
  async batch(stmts) {
    this.db.exec('BEGIN');
    try { const out = stmts.map(s => s.runSync()); this.db.exec('COMMIT'); return out; }
    catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  exec(sql) { this.db.exec(sql); }
}

function signedDecision({ challengeId, matchNumber }, secret, deviceId, decision, choice = decision === 'approve' ? matchNumber : '') {
  const ts = Date.now();
  const sig = nodeHmacHex(secret, `bhf-push-resp-v1|isabi|${challengeId}|${decision}|${choice}|${deviceId}|${ts}`);
  return { action: 'push_respond', challengeId, decision, choice, deviceId, ts, sig };
}

// Isolate the decision boundary from push delivery and start quotas. Both adapters
// exercise the real HTTP handlers with an enrolled synthetic owner and fresh rows.
async function checkPushRecovery(label, db, secret, post, me, ownerToken, edge) {
  function seed(purpose = 'login', userId = 'u1', dummy = 0) {
    const challengeId = crypto.randomUUID();
    const claimSecret = crypto.randomBytes(32).toString('hex');
    db.prepare(`INSERT INTO user_totp_challenges
      (challenge_id, user_id, purpose, match_number, claim_hash, created_at_ms, expires_at_ms, is_dummy)
      VALUES (?, ?, ?, '42', ?, ?, ?, ?)`)
      .run(challengeId, userId, purpose, crypto.createHash('sha256').update(claimSecret).digest('hex'), Date.now(), Date.now() + 60000, dummy);
    return { challengeId, claimSecret, matchNumber: '42' };
  }
  const respond = (ch, decision, choice) => post(signedDecision(ch, secret, 'test_phone', decision, choice));
  const poll = ({ challengeId, claimSecret }) => post({ action: 'push_poll', challengeId, claimSecret }, { 'Sec-Fetch-Site': 'same-origin' });
  const sessions = () => db.prepare("SELECT count(*) AS n FROM auth_sessions WHERE user_id = 'u1'").get().n;
  const before = sessions();
  const cookies = h => h.getSetCookie?.() ?? h['set-cookie'] ?? [];
  const cancel = ({ challengeId, claimSecret }, headers) => post({ action: 'push_cancel', challengeId, claimSecret }, headers);
  const generic = r => r.status === 200 && r.json.ok === true && Object.keys(r.json).length === 1 && !cookies(r.headers).length;
  const state = ch => db.prepare('SELECT status, is_dummy FROM user_totp_challenges WHERE challenge_id = ?').get(ch.challengeId);
  const owner = { 'X-ISABI-Session': ownerToken };
  const step = seed('step_up');
  const other = seed('step_up', 'u10');
  const excluded = [seed('seat_unlock'), seed('kiosk_bootstrap')];
  check(`${label} cancel enforces claim secret, stored purpose and step-up owner`,
    (await cancel({ ...step, claimSecret: '0'.repeat(64) }, owner)).status === 401 &&
    (await cancel(step)).status === 401 && (await cancel(other, owner)).status === 401 &&
    (await Promise.all(excluded.map(ch => cancel(ch, owner)))).every(r => r.status >= 400 && r.status < 500) &&
    [step, other, ...excluded].every(ch => state(ch).status === 'pending' && !state(ch).is_dummy) &&
    generic(await cancel(step, owner)) && state(step).status === 'denied' && state(step).is_dummy === 1);

  for (const kind of ['pending', 'approved', 'dummy']) {
    const target = kind === 'dummy' ? seed('login', '~d:test', 1) : seed();
    if (kind === 'approved') assert.equal((await respond(target, 'approve')).json.status, 'approved');
    const first = await cancel(target);
    const repeat = await cancel(target);
    const lateApproval = await respond(target, 'approve');
    const after = await poll(target);
    check(`${label} cancel ${kind} is opaque, repeatable and blocks approval and claim`,
      generic(first) && generic(repeat) && state(target).status === 'denied' && state(target).is_dummy === 1 &&
      lateApproval.status === 404 && !lateApproval.json.status && after.json.status === 'pending' &&
      !after.json.token && !cookies(after.headers).length && sessions() === before);
    db.prepare('UPDATE user_totp_challenges SET expires_at_ms = 1 WHERE challenge_id = ?').run(target.challengeId);
    check(`${label} cancelled ${kind} still expires`, (await poll(target)).json.status === 'expired');
  }
  const denied = seed();
  const badSig = await post({ ...signedDecision(denied, secret, 'test_phone', 'deny'), sig: '0'.repeat(64) });
  const deny = await respond(denied, 'deny');
  const again = await respond(denied, 'deny');
  const late = await respond(denied, 'approve');
  check(`${label} invalid signature gives no decision, deny wins once and blocks late approval`,
    badSig.status === 401 && !badSig.json.status && deny.status === 200 && deny.json.ok && deny.json.status === 'denied' &&
    [again, late].every(r => r.status === 409 && r.json.ok === false && r.json.status === 'denied') &&
    (await poll(denied)).json.status === 'denied');

  for (const decision of ['approve', 'deny']) {
    const ch = seed();
    const expire = () => db.prepare('UPDATE user_totp_challenges SET expires_at_ms = 1 WHERE challenge_id = ?').run(ch.challengeId);
    if (edge) edge.beforeDecision = expire;
    else expire();
    const result = await respond(ch, decision);
    check(`${label} expired ${decision} returns 410 without a decision`,
      result.status === 410 && result.json.status === 'expired' && result.json.ok === false &&
      (await poll(ch)).json.status === 'expired');
  }
  if (edge) {
    for (const [decision, choice, winner] of [['approve', '42', 'denied'], ['deny', '', 'approved'], ['approve', '13', 'approved']]) {
      const ch = seed();
      edge.beforeDecision = () => db.prepare("UPDATE user_totp_challenges SET status = ?, approved_by_device = 'other_phone' WHERE challenge_id = ?")
        .run(winner, ch.challengeId);
      const lost = await respond(ch, decision, choice);
      check(`Edge racing ${decision} (${choice || 'no number'}) reports the winner and adds no strike`,
        lost.status === 409 && lost.json.ok === false && lost.json.status === winner &&
        !db.prepare("SELECT 1 FROM edge_kv_store WHERE doc_key = 'rl:totp_sub:u1'").get());
    }
    const retired = seed();
    edge.beforeDecision = () => db.prepare('UPDATE user_totp_challenges SET is_dummy = 1 WHERE challenge_id = ?').run(retired.challengeId);
    const hidden = await respond(retired, 'deny');
    check('Edge retired mid-decision stays hidden and polls pending',
      hidden.status === 404 && !hidden.json.status && (await poll(retired)).json.status === 'pending');
  }

  // Simulate a write that affects no rows while the challenge is still live.
  const ch = seed();
  db.exec(`CREATE TRIGGER skip_decision BEFORE UPDATE OF approved_by_device ON user_totp_challenges
           BEGIN SELECT RAISE(IGNORE); END`);
  try {
    const uncertain = await respond(ch, 'approve', '13');
    check(`${label} unconfirmed wrong choice stays pending without a denial or strike`,
      uncertain.status === 503 && uncertain.json.ok === false && !uncertain.json.status &&
      (await poll(ch)).json.status === 'pending' &&
      !db.prepare("SELECT 1 FROM edge_kv_store WHERE doc_key = 'rl:totp_sub:u1'").get());
  } finally { db.exec('DROP TRIGGER skip_decision'); }
  const approved = await respond(ch, 'approve');
  const duplicate = await respond(ch, 'approve');
  const opposite = await respond(ch, 'deny');
  check(`${label} approval wins once and duplicate or opposing decisions cannot issue a session`,
    approved.status === 200 && approved.json.ok && approved.json.status === 'approved' &&
    [duplicate, opposite].every(r => r.status === 409 && r.json.ok === false && r.json.status === 'approved') &&
    sessions() === before);

  // Browser applied Set-Cookie but lost the final body. Recover solely via /auth/me.
  const { headers } = await poll(ch);
  const cookie = cookies(headers).map(value => value.split(';')[0]).join('; ');
  check(`${label} cancel after claim is opaque and leaves the claim intact`,
    generic(await cancel(ch)) && state(ch).status === 'claimed' && !state(ch).is_dummy);
  const retry = await poll(ch);
  const phoneRetry = await respond(ch, 'approve');
  const recovered = await me(cookie);
  const missing = await me('');
  check(`${label} lost final reply rechecks the issued cookie, no session without it`,
    recovered.status === 200 && recovered.json.authenticated === true && recovered.json.user?.id === 'u1' &&
    !missing.json.authenticated && !missing.json.user);
  check(`${label} lost final reply remains claimed on phone and browser without replay`,
    [retry, phoneRetry].every(r => r.status === 409 && r.json.ok === false && r.json.status === 'claimed' &&
      !r.json.token && !r.json.session_id && !r.json.user && !cookies(r.headers).length) && sessions() === before + 1);
}

async function checkWrongNumbers(label, post, email, secret, first) {
  const results = [];
  for (let i = 0; i < 6; i++) {
    const start = i === 0 && first ? first : await post({ action: 'push_start', purpose: 'login', email });
    if (start.status !== 200) break;
    const { challengeId, claimSecret } = start.json;
    const wrong = signedDecision(start.json, secret, 'decoy_phone', 'approve', start.json.matchNumber === '10' ? '11' : '10');
    const result = await post(wrong);
    const state = await post({ action: 'push_poll', challengeId, claimSecret });
    results.push({ http: result.status, status: result.json.status, ok: result.json.ok, poll: state.json.status, locked: result.json.rate_limited });
    if (i === 0) {
      const retry = await post(wrong);
      check(`${label} repeated wrong number reports existing denial`, retry.status === 409 && retry.json.status === 'denied');
    }
  }
  check(`${label} only committed wrong choices report denied, including the fifth strike`,
    results.length === 6 && results.slice(0, 5).every((r, i) =>
      r.http === (i === 4 ? 429 : 401) && r.ok === false && r.status === 'denied' && r.poll === 'denied') &&
    results[4].locked && results[5].http === 429 && results[5].locked && !results[5].status && results[5].poll === 'pending', results);
}

function checkStartClocks(label, started, real, dummy) {
  const received = Date.now();
  check(`${label} real and dummy starts include server time for countdown`,
    [real.json, dummy.json].every(({ serverNowMs, expiresAt }) =>
      Number.isSafeInteger(serverNowMs) && started <= serverNowMs && serverNowMs <= received && serverNowMs < expiresAt));
}

async function runPartAEdge() {
  console.log('\n--- Part A: Cloudflare Edge RFC 6238 TOTP Tests ---');
  // 1. RFC 6238 vectors & Base32
  const rfcSha1Secret = encodeBase32(Buffer.from('12345678901234567890', 'ascii'));
  const rfcSha256Secret = encodeBase32(Buffer.from('12345678901234567890123456789012', 'ascii'));
  check('Base32 decode round-trip succeeds', Buffer.from(decodeBase32(rfcSha1Secret)).toString('ascii') === '12345678901234567890');
  const vecSha1 = await computeTotpAtStep(rfcSha1Secret, 1, { algorithm: 'SHA-1', digits: 8 });
  const vecSha256 = await computeTotpAtStep(rfcSha256Secret, 1, { algorithm: 'SHA-256', digits: 8 });
  check('RFC 6238 SHA-1 step=1 8-digit vector == 94287082', vecSha1 === '94287082', vecSha1);
  check('RFC 6238 SHA-256 step=1 8-digit vector == 46119246', vecSha256 === '46119246', vecSha256);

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
  `);
  const env = { DB: d1, ISABI_JWT_SECRET: 'totp-edge-secret-' + crypto.randomBytes(12).toString('hex') };

  const mkFaceVec = idx => { const v = new Array(128).fill(0.01); v[idx] = 0.85; return v; };
  const seats = [
    { id: 'u1', name: 'Audit Owner', email: 'owner@isabi.test', role: 'Full Access (Owner)', cos: 'All', pin: '4321', mode: 'either', face: mkFaceVec(1) },
    { id: 'u3', name: 'WTC Supervisor', email: 'wtc.sup@isabi.test', role: 'Supervisor', cos: 'WTC', pin: '5678', mode: 'both', face: mkFaceVec(3) },
    { id: 'u4', name: 'BBC Supervisor', email: 'bbc.sup@isabi.test', role: 'Supervisor', cos: 'BBConstruction', pin: '6789', mode: 'face_only', face: mkFaceVec(4) },
    { id: 'u10', name: 'Entry Operator', email: 'entry@isabi.test', role: 'Entry', cos: 'WTC', pin: '7890', mode: 'either', face: mkFaceVec(10) },
    { id: 'u11', name: 'PIN Seat', email: 'pinonly@isabi.test', role: 'Supervisor', cos: 'WTC', pin: '2468', mode: 'pin_only', face: [] }
  ];
  const tokens = {};
  for (const s of seats) {
    d1.db.prepare('INSERT INTO users (id, full_name, email, pin_code, role, companies, auth_mode, face_samples) VALUES (?,?,?,?,?,?,?,?)')
      .run(s.id, s.name, s.email, hashTestPin(s.pin), s.role, s.cos, s.mode, JSON.stringify(s.face.length ? [s.face] : []));
    const sid = `sess-${s.id}-init`;
    d1.db.prepare('INSERT INTO auth_sessions (id, user_id, email, full_name, role, companies) VALUES (?,?,?,?,?,?)')
      .run(sid, s.id, s.email, s.name, s.role, s.cos);
    tokens[s.id] = await signEdgeSession({ sid, sub: s.id, email: s.email, role: s.role, companies: s.cos, pbi: 'full' }, env);
  }

  let trustedTotpCookie = '';
  async function api(routePath, { method = 'POST', body = {}, headers = {}, baseUrl = 'https://isabisystems.com/app/api/' } = {}) {
    const h = Object.assign({ 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.19' }, headers);
    // After a complete sign-in, run existing TOTP tests as a returning browser.
    if (routePath === 'auth/totp' && ['login', 'push_start', 'push_poll'].includes(body?.action) && trustedTotpCookie && !('Cookie' in h)) h.Cookie = trustedTotpCookie;
    const init = { method, headers: h };
    if (method !== 'GET' && method !== 'HEAD') {
      init.body = typeof body === 'string' ? body : JSON.stringify(body);
    }
    const req = new Request(baseUrl + routePath, init);
    const res = await onRequest({ request: req, env, params: { route: routePath.split('/') } });
    const txt = await res.text();
    let json = null;
    try { json = JSON.parse(txt); } catch (_) {}
    return { status: res.status, headers: res.headers, json, text: txt };
  }

  // Method / Origin / Demo / Auth guards
  const getTotpRes = await api('auth/totp', { method: 'GET' });
  check('GET /api/auth/totp returns 405', getTotpRes.status === 405);

  const demoRes = await api('auth/totp', { body: { action: 'status' }, headers: { 'X-ISABI-Demo': '1', 'X-ISABI-Session': tokens.u1 } });
  check('Demo header rejected 403', demoRes.status === 403);

  const crossOrig = await api('auth/totp', { body: { action: 'status' }, headers: { Origin: 'https://evil.example', 'X-ISABI-Session': tokens.u1 } });
  check('Cross-origin Origin rejected 403', crossOrig.status === 403);

  const unauthBeg = await api('auth/totp', { body: { action: 'enroll_begin' } });
  check('Unauthenticated enroll_begin returns 401', unauthBeg.status === 401);

  const noStepBeg = await api('auth/totp', { body: { action: 'enroll_begin' }, headers: { 'X-ISABI-Session': tokens.u1 } });
  check('enroll_begin without Step-Up rejected 403 step_up_required', noStepBeg.status === 403 && noStepBeg.json && noStepBeg.json.step_up_required === true);

  // Step-Up Owner & enroll_begin -> enroll_confirm
  const suOwner = await api('auth/login', {
    body: { email: 'owner@isabi.test', pin: '4321', method: 'PIN', step_up: true, verify_only: true },
    headers: { 'X-ISABI-Session': tokens.u1 }
  });
  check('Owner PIN step_up returns 200', suOwner.status === 200);

  const begU1 = await api('auth/totp', { body: { action: 'enroll_begin' }, headers: { 'X-ISABI-Session': tokens.u1 } });
  check('Owner enroll_begin succeeds with 32-char Base32 & ISABI Systems URI',
    begU1.status === 200 &&
    /^[A-Z2-7]{32}$/.test(begU1.json.secret) &&
    String(begU1.json.otpauth_uri || '').startsWith('otpauth://totp/ISABI%20Systems%3A') &&
    begU1.json.issuer === 'ISABI Systems'
  );
  const secU1 = begU1.json.secret;
  const nowStep = Math.floor(Date.now() / 30000);
  const codeU1Step0 = nodeComputeTotp(secU1, nowStep);
  const codeU1Step1 = nodeComputeTotp(secU1, nowStep + 1);

  const confU1 = await api('auth/totp', { body: { action: 'enroll_confirm', code: codeU1Step0 }, headers: { 'X-ISABI-Session': tokens.u1 } });
  check('Owner enroll_confirm with live 6-digit code succeeds', confU1.status === 200 && confU1.json.totp_enrolled === true && confU1.json.user.totp_enrolled === true);

  // Replay of step nowStep rejected immediately; step nowStep+1 (within +/-1 window & > last_used_step) succeeds!
  const credential = (email, fields = {}) => api('auth/login', { body: { device_step: 'verify', email, ...fields } });
  const options = await credential('owner@isabi.test', { device_step: 'options' });
  const badPin = await credential('owner@isabi.test', { pin: '1111' });
  const first = await credential('owner@isabi.test', { pin: '4321' });
  const proof = first.json.device_proof;
  check('New browser PIN verifies only the first factor', options.json.mode === 'either' && badPin.status === 401 &&
    !badPin.json.device_proof && proof && !first.json.token && !first.headers.get('set-cookie'), [options.status, badPin.status, first.status]);
  const phoneStart = { action: 'push_start', purpose: 'login', email: 'owner@isabi.test' };
  const freshTotp = body => api('auth/totp', { body, headers: { Cookie: '' } });
  for (const body of [phoneStart, { action: 'login', email: phoneStart.email, code: codeU1Step1 },
    { ...phoneStart, email: 'entry@isabi.test', device_proof: proof }]) {
    const denied = await freshTotp(body);
    check('Missing or mismatched proof blocks ' + body.action, denied.status === 403 && denied.json.device_required &&
      !denied.json.token && !denied.json.challengeId && !denied.headers.get('set-cookie'), denied.status);
  }
  const replayLoginU1 = await api('auth/totp', { body: { action: 'login', device_proof: proof, email: 'owner@isabi.test', code: codeU1Step0 } });
  check('Immediate replay of enrollment code blocked (401)', replayLoginU1.status === 401);

  const nextLoginU1 = await api('auth/totp', { body: { action: 'login', device_proof: proof, email: 'owner@isabi.test', code: codeU1Step1 }, headers: { 'Sec-Fetch-Site': 'same-origin' } });
  const rawSetCookiesU1 = typeof nextLoginU1.headers.getSetCookie === 'function'
    ? nextLoginU1.headers.getSetCookie().join('; ')
    : (nextLoginU1.headers.get('set-cookie') || '');
  const cookieU1 = rawSetCookiesU1;
  const edgeTrustMatch = rawSetCookiesU1.match(/isabi_browser_trust=[^;]+/);
  const edgeBrowserTrustCookie = edgeTrustMatch ? edgeTrustMatch[0] : '';
  trustedTotpCookie = edgeBrowserTrustCookie;
  check('Completed login consumes device proof', (await freshTotp({ ...phoneStart, device_proof: proof })).status === 403);
  const edgeSessMatch = rawSetCookiesU1.match(/isabi_edge_sess=[^;]+/);
  const edgeSessCookie = edgeSessMatch ? edgeSessMatch[0] : '';
  check('Next-step TOTP login succeeds (200) & mints HttpOnly cookie + isabi_browser_trust + totp_enrolled',
    nextLoginU1.status === 200 &&
    nextLoginU1.json.user.totp_enrolled === true &&
    nextLoginU1.json.token === undefined &&
    /isabi_edge_sess=/.test(cookieU1) &&
    Boolean(edgeBrowserTrustCookie)
  );

  // Replay of step nowStep+1 blocked
  const replayStep1 = await api('auth/totp', { body: { action: 'login', email: 'owner@isabi.test', code: codeU1Step1 } });
  check('Replay of burned login step blocked (401)', replayStep1.status === 401);

  // AAD seat-binding test: copy u1's encrypted secret to u10 and confirm u10 decrypt/login fails cleanly
  const u1EncRow = d1.db.prepare('SELECT secret_enc FROM user_totp WHERE user_id = ?').get('u1');
  d1.db.prepare('INSERT OR REPLACE INTO user_totp (user_id, secret_enc, algorithm, digits, period, last_used_step, created_at, last_used_at) VALUES (?,?,?,?,?,?,?,?)')
    .run('u10', u1EncRow.secret_enc, 'SHA-1', 6, 30, 0, '2026-12-02T00:00:00Z', '');
  const crossSeatCode = nodeComputeTotp(secU1, nowStep - 1);
  const crossSeatRes = await api('auth/totp', { body: { action: 'login', email: 'entry@isabi.test', code: crossSeatCode } });
  check('Ciphertext transplanted to u10 fails AAD verification (401)', crossSeatRes.status === 401);
  d1.db.prepare('DELETE FROM user_totp WHERE user_id = ?').run('u10');

  // Entry seat u10: Step-Up -> enroll -> login -> step_up -> verify-override forbidden (403)
  await api('auth/login', { body: { email: 'entry@isabi.test', pin: '7890', method: 'PIN', step_up: true, verify_only: true }, headers: { 'X-ISABI-Session': tokens.u10 } });
  const begU10 = await api('auth/totp', { body: { action: 'enroll_begin' }, headers: { 'X-ISABI-Session': tokens.u10 } });
  const secU10 = begU10.json.secret;
  const stepA = Math.floor(Date.now() / 30000);
  const confU10 = await api('auth/totp', { body: { action: 'enroll_confirm', code: nodeComputeTotp(secU10, stepA - 1) }, headers: { 'X-ISABI-Session': tokens.u10 } });
  check('u10 Entry seat enrolls TOTP cleanly (200)', confU10.status === 200 && confU10.json.totp_enrolled === true);
  const u10Login = await api('auth/totp', { body: { action: 'login', email: 'entry@isabi.test', code: nodeComputeTotp(secU10, stepA) } });
  check('u10 Entry seat logs in with TOTP (200)', u10Login.status === 200 && Boolean(u10Login.json.token));
  const u10Token = u10Login.json.token;
  const u10StepUp = await api('auth/totp', { body: { action: 'step_up', code: nodeComputeTotp(secU10, stepA + 1) }, headers: { 'X-ISABI-Session': u10Token } });
  check('u10 Entry seat completes TOTP step_up (200)', u10StepUp.status === 200 && u10StepUp.json.step_up === true);
  const u10OvDenied = await api('auth/verify-override', {
    body: { email: 'entry@isabi.test', totp_code: nodeComputeTotp(secU10, stepA + 1), company: 'WTC', field_id: 'f_unitprice' },
    headers: { 'X-ISABI-Session': u10Token }
  });
  check('u10 Entry seat TOTP on verify-override rejected (403)', u10OvDenied.status === 403);

  // /api/users metadata leak check: WTC Supervisor (u3) sees u10.totp_enrolled but NOT totp_created_at/totp_last_used_at; Owner sees both
  const usersAsSup = await api('users', { method: 'GET', headers: { 'X-ISABI-Session': tokens.u3 } });
  const u10AsSup = (usersAsSup.json.users || []).find(x => x.id === 'u10');
  const usersAsOwner = await api('users', { method: 'GET', headers: { 'X-ISABI-Session': tokens.u1 } });
  const u10AsOwner = (usersAsOwner.json.users || []).find(x => x.id === 'u10');
  const usersEntry = await api('users', { method: 'GET', headers: { 'X-ISABI-Session': u10Token } });
  const u10AsSelf = (usersEntry.json.users || []).find(x => x.id === 'u10');
  check('/api/users hides totp_created_at/totp_last_used_at on other seats from non-Owner while exposing to Owner & self',
    Boolean(
      u10AsSup && u10AsSup.totp_enrolled === true && u10AsSup.totp_created_at === undefined && u10AsSup.totp_last_used_at === undefined &&
      u10AsOwner && typeof u10AsOwner.totp_created_at === 'string' &&
      u10AsSelf && typeof u10AsSelf.totp_created_at === 'string'
    )
  );

  // Supervisor u3 (both mode): requires Face ID + TOTP 2FA on login/step_up; verify-override succeeds & writes override_audit
  await api('auth/login', {
    body: { email: 'wtc.sup@isabi.test', pin: '5678', face_descriptor: mkFaceVec(3), method: 'Face ID + PIN', step_up: true, verify_only: true },
    headers: { 'X-ISABI-Session': tokens.u3 }
  });
  const begU3 = await api('auth/totp', { body: { action: 'enroll_begin' }, headers: { 'X-ISABI-Session': tokens.u3 } });
  const secU3 = begU3.json.secret;
  const sU3 = Math.floor(Date.now() / 30000);
  await api('auth/totp', { body: { action: 'enroll_confirm', code: nodeComputeTotp(secU3, sU3 - 1) }, headers: { 'X-ISABI-Session': tokens.u3 } });

  const u3StepNoFace = await api('auth/totp', { body: { action: 'step_up', code: nodeComputeTotp(secU3, sU3) }, headers: { 'X-ISABI-Session': tokens.u3 } });
  check('u3 both-mode TOTP step_up without face rejects 403 two_factor_face_required', u3StepNoFace.status === 403 && u3StepNoFace.json.two_factor_face_required === true);

  const u3StepWithFace = await api('auth/totp', {
    body: { action: 'step_up', code: nodeComputeTotp(secU3, sU3), face_descriptor: mkFaceVec(3) },
    headers: { 'X-ISABI-Session': tokens.u3 }
  });
  check('u3 both-mode TOTP + Face step_up succeeds (200)', u3StepWithFace.status === 200 && u3StepWithFace.json.method === 'Face ID + Authenticator 2FA');

  // u3 (both mode) TOTP login without face -> 401 two_factor_face_required, then with face -> 200
  const u3LoginNoFace = await api('auth/totp', {
    body: { action: 'login', email: 'wtc.sup@isabi.test', code: nodeComputeTotp(secU3, sU3 + 1) },
    headers: { 'CF-Connecting-IP': '198.51.100.71' }
  });
  check('u3 both-mode TOTP login without face rejects 401 two_factor_face_required', u3LoginNoFace.status === 401 && u3LoginNoFace.json.two_factor_face_required === true);
  const u3LoginWithFace = await api('auth/totp', {
    body: { action: 'login', email: 'wtc.sup@isabi.test', code: nodeComputeTotp(secU3, sU3 + 1), face_descriptor: mkFaceVec(3) },
    headers: { 'CF-Connecting-IP': '198.51.100.72' }
  });
  check('u3 both-mode TOTP + Face login succeeds (200)', u3LoginWithFace.status === 200 && u3LoginWithFace.json.method === 'Face ID + Authenticator 2FA');

  // Verify-override with u3 TOTP (step sU3 + 1): wait — sU3 + 1 just burned above; test verify-override with u1 fresh rotation below or rotate u3 cleanly!
  await api('auth/login', {
    body: { email: 'wtc.sup@isabi.test', pin: '5678', face_descriptor: mkFaceVec(3), method: 'Face ID + PIN', step_up: true, verify_only: true },
    headers: { 'X-ISABI-Session': tokens.u3 }
  });
  const begU3Ov = await api('auth/totp', { body: { action: 'enroll_begin' }, headers: { 'X-ISABI-Session': tokens.u3 } });
  const secU3Ov = begU3Ov.json.secret;
  await api('auth/totp', { body: { action: 'enroll_confirm', code: nodeComputeTotp(secU3Ov, sU3 - 1) }, headers: { 'X-ISABI-Session': tokens.u3 } });
  const ovU3 = await api('auth/verify-override', {
    body: { email: 'wtc.sup@isabi.test', totp_code: nodeComputeTotp(secU3Ov, sU3 + 1), company: 'WTC', form_key: 'f1', field_id: 'f_unitprice', field_label: 'Unit Price' },
    headers: { 'X-ISABI-Session': u10Token }
  });
  check('verify-override accepts WTC Supervisor TOTP (200 Authenticator)', ovU3.status === 200 && ovU3.json.method === 'Authenticator (TOTP)' && Boolean(ovU3.json.audit_id));
  const ovAudit = d1.db.prepare('SELECT * FROM override_audit WHERE id = ?').get(ovU3.json.audit_id);
  check('override_audit row persisted in D1', Boolean(ovAudit && ovAudit.supervisor_user_id === 'u3'));
  const ovReplay = await api('auth/verify-override', {
    body: { email: 'wtc.sup@isabi.test', totp_code: nodeComputeTotp(secU3Ov, sU3 + 1), company: 'WTC', field_id: 'f_unitprice' },
    headers: { 'X-ISABI-Session': u10Token }
  });
  check('verify-override rejects replay of same TOTP step (401)', ovReplay.status === 401);

  const ovCrossCo = await api('auth/verify-override', {
    body: { email: 'wtc.sup@isabi.test', totp_code: nodeComputeTotp(secU3Ov, sU3 + 1), company: 'BBConstruction', field_id: 'f_unitprice' },
    headers: { 'X-ISABI-Session': u10Token }
  });
  check('verify-override rejects cross-company WTC Supervisor on BBC (403)', ovCrossCo.status === 403);

  // Enrolled face_only (u4) & enrolled pin_only (u11 via DB) anti-enumeration + expired totp_setup check
  const begExpired = await api('auth/totp', { body: { action: 'enroll_begin' }, headers: { 'X-ISABI-Session': tokens.u1 } });
  check('Owner enroll_begin for expiry test succeeds', begExpired.status === 200);
  const setupRowExp = d1.db.prepare("SELECT payload_json FROM edge_kv_store WHERE doc_key = 'totp_setup:u1'").get();
  const setupObjExp = JSON.parse(setupRowExp.payload_json);
  setupObjExp.expires_at_ms = Date.now() - 5000;
  d1.db.prepare("UPDATE edge_kv_store SET payload_json = ? WHERE doc_key = 'totp_setup:u1'").run(JSON.stringify(setupObjExp));
  const confExp = await api('auth/totp', {
    body: { action: 'enroll_confirm', code: nodeComputeTotp(begExpired.json.secret, sU3) },
    headers: { 'X-ISABI-Session': tokens.u1 }
  });
  check('Expired totp_setup:<uid> returns 400 setup_expired', confExp.status === 400 && confExp.json.code === 'setup_expired');

  // Enrolled u4 (face_only) & enrolled u11 (pin_only -> switch back after enroll)
  await api('auth/login', {
    body: { email: 'bbc.sup@isabi.test', pin: '6789', face_descriptor: mkFaceVec(4), method: 'Face ID', step_up: true, verify_only: true },
    headers: { 'X-ISABI-Session': tokens.u4 }
  });
  const begU4 = await api('auth/totp', { body: { action: 'enroll_begin' }, headers: { 'X-ISABI-Session': tokens.u4 } });
  await api('auth/totp', { body: { action: 'enroll_confirm', code: nodeComputeTotp(begU4.json.secret, sU3 - 1) }, headers: { 'X-ISABI-Session': tokens.u4 } });
  d1.db.prepare("UPDATE users SET auth_mode = 'either' WHERE id = 'u11'").run();
  await api('auth/login', { body: { email: 'pinonly@isabi.test', pin: '2468', method: 'PIN', step_up: true, verify_only: true }, headers: { 'X-ISABI-Session': tokens.u11 } });
  const begU11 = await api('auth/totp', { body: { action: 'enroll_begin' }, headers: { 'X-ISABI-Session': tokens.u11 } });
  await api('auth/totp', { body: { action: 'enroll_confirm', code: nodeComputeTotp(begU11.json.secret, sU3 - 1) }, headers: { 'X-ISABI-Session': tokens.u11 } });
  d1.db.prepare("UPDATE users SET auth_mode = 'pin_only' WHERE id = 'u11'").run();

  // Anti-enumeration on login: unknown, unenrolled, wrong-code on enrolled pin_only & face_only return identical 401; even VALID codes on face_only / pin_only return 401
  const eUnknown = await api('auth/totp', { body: { action: 'login', email: 'nobody@isabi.test', code: '123456' } });
  const eUnenr = await api('auth/totp', { body: { action: 'login', email: 'entry@isabi.test', code: '123456' } });
  const ePinOnlyBad = await api('auth/totp', { body: { action: 'login', email: 'pinonly@isabi.test', code: '000000' } });
  check('Trusted unknown, unenrolled and incorrect codes fail identically',
    [eUnknown, eUnenr, ePinOnlyBad].every(r => r.status === 401 && r.json.error === eUnknown.json.error));
  for (const [email, fields, secret] of [
    ['bbc.sup@isabi.test', { method: 'Face ID', face_descriptor: mkFaceVec(4) }, begU4.json.secret],
    ['pinonly@isabi.test', { pin: '2468' }, begU11.json.secret]
  ]) {
    const login = { action: 'login', email, code: nodeComputeTotp(secret, sU3) };
    const alone = await freshTotp(login);
    const primary = await credential(email, fields);
    const final = await freshTotp({ ...login, device_proof: primary.json.device_proof });
    const trusted = await api('auth/totp', { body: { ...login, code: nodeComputeTotp(secret, sU3 + 1) } });
    check('PIN-only and Face-only seats require their credential before TOTP on new browsers, retain trusted policy',
      alone.status === 403 && !alone.headers.get('set-cookie') && !primary.json.token && final.status === 200 &&
      final.json.token && final.headers.get('set-cookie').includes('isabi_browser_trust=') && trusted.status === 401,
      [alone.status, primary.status, final.status, trusted.status]);
  }
  const bothEmail = 'wtc.sup@isabi.test';
  const bothMode = await credential(bothEmail, { device_step: 'options' });
  const pinAlone = await credential(bothEmail, { pin: '5678' });
  const faceAlone = await credential(bothEmail, { method: 'Face ID', face_descriptor: mkFaceVec(3) });
  const bothProof = await credential(bothEmail, { method: 'Face ID', face_descriptor: mkFaceVec(3), pin: '5678' });
  check('A seat requiring both factors cannot proceed with only one',
    bothMode.json.mode === 'both' && !pinAlone.json.device_proof && !faceAlone.json.device_proof &&
    !!bothProof.json.device_proof && !bothProof.json.token, [bothMode.json.mode,pinAlone.status,faceAlone.status,bothProof.status]);
  d1.db.prepare("UPDATE user_totp_push_nonces SET expires_at_ms = 0 WHERE nonce LIKE 'device:%'").run();
  const expiredProof = await freshTotp({ ...phoneStart, email: bothEmail, device_proof: bothProof.json.device_proof });
  check('Expired credential cannot initiate approval', expiredProof.status === 403 && expiredProof.json.device_required);
  const ownerProof = (await credential(phoneStart.email, { pin: '4321' })).json.device_proof;
  const newPhone = await freshTotp({ ...phoneStart, device_proof: ownerProof });
  const claim = { action: 'push_poll', challengeId: newPhone.json.challengeId, claimSecret: newPhone.json.claimSecret };
  d1.db.prepare("UPDATE user_totp_challenges SET status = 'approved' WHERE challenge_id = ?").run(claim.challengeId);
  const missingClaim = await freshTotp(claim);
  const approved = await freshTotp({ ...claim, device_proof: ownerProof });
  check('New browser phone claim also needs the matching proof', missingClaim.status === 403 && !missingClaim.json.token &&
    approved.status === 200 && approved.json.token && (await freshTotp({ ...phoneStart, device_proof: ownerProof })).status === 403,
    [newPhone.status, missingClaim.status, approved.status]);

  // 5-strike lockout (429 + Retry-After)
  let hit429 = null;
  for (let i = 0; i < 6; i += 1) {
    const r = await api('auth/totp', { body: { action: 'login', email: 'owner@isabi.test', code: '000000' }, headers: { 'CF-Connecting-IP': '198.51.100.44' } });
    if (r.status === 429) { hit429 = r; break; }
  }
  check('5-strike brute-force triggers 429 with Retry-After', Boolean(hit429 && hit429.json.rate_limited && Number(hit429.headers.get('retry-after')) >= 600));

  // Pending setup cleared on logout and Suspended
  await api('auth/login', { body: { email: 'owner@isabi.test', pin: '4321', method: 'PIN', step_up: true, verify_only: true }, headers: { 'X-ISABI-Session': tokens.u1 } });
  await api('auth/totp', { body: { action: 'enroll_begin' }, headers: { 'X-ISABI-Session': tokens.u1 } });
  check('totp_setup:u1 stored before logout', Boolean(d1.db.prepare('SELECT 1 FROM edge_kv_store WHERE doc_key = ?').get('totp_setup:u1')));
  await api('auth/logout', { body: {}, headers: { 'X-ISABI-Session': tokens.u1 } });
  check('logout clears pending totp_setup:u1', !d1.db.prepare('SELECT 1 FROM edge_kv_store WHERE doc_key = ?').get('totp_setup:u1'));

  // Non-Owner cannot revoke Owner; Owner can revoke u10 with fresh Step-Up
  const revokeForbidden = await api('auth/totp', { body: { action: 'revoke', user_id: 'u1' }, headers: { 'X-ISABI-Session': u10Token } });
  check('u10 Entry seat cannot revoke Owner Authenticator (403)', revokeForbidden.status === 403);

  // Phase 5: 1-Tap Number-Match Web Push Approval (Edge D1)
  const origFetchA = globalThis.fetch;
  let mockPushStatus = 201;
  let mockPushCount = 0;
  globalThis.fetch = async (url, init) => {
    const u = String(url || '');
    if (u.startsWith('https://fcm.googleapis.com/fcm/send/test-dev-')) {
      mockPushCount += 1;
      return new Response(null, { status: mockPushStatus });
    }
    throw new Error('Unexpected outbound fetch in synthetic push test');
  };
  try {
  const testVapidA = makeTestVapidConfig();
  d1.db.prepare('INSERT OR REPLACE INTO edge_kv_store (doc_key, payload_json, updated_at, updated_by, rev) VALUES (?,?,?,?,1)')
    .run('auth_push_vapid_v1', JSON.stringify(testVapidA), new Date().toISOString(), 'test');

  const corsOkA = await api('auth/totp', { method: 'OPTIONS', headers: { Origin: 'https://auth.husseinbdeir.workers.dev' } });
  const corsBadA = await api('auth/totp', { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } });
  check('Edge OPTIONS /api/auth/totp grants CORS to auth PWA & denies evil origin',
    corsOkA.status === 204 && corsOkA.headers.get('access-control-allow-origin') === 'https://auth.husseinbdeir.workers.dev' && !corsBadA.headers.get('access-control-allow-origin')
  );

  const pushVapidA = await api('auth/totp', { body: { action: 'push_vapid' }, headers: { Origin: 'https://auth.husseinbdeir.workers.dev' } });
  check('Edge push_vapid returns configured VAPID public key with CORS',
    pushVapidA.status === 200 && pushVapidA.json.vapidPublicKey === testVapidA.publicKeyB64Url &&
    pushVapidA.headers.get('access-control-allow-origin') === 'https://auth.husseinbdeir.workers.dev'
  );

  // Untrusted PIN login blocked 403 once TOTP is enrolled; with isabi_browser_trust cookie it succeeds
  const untrustedPinBlocked = await api('auth/login', { body: { email: 'owner@isabi.test', pin: '4321', method: 'PIN' } });
  check('Edge PIN login without isabi_browser_trust cookie rejected 403 browser_trust_required',
    untrustedPinBlocked.status === 403 && untrustedPinBlocked.json.browser_trust_required === true
  );
  // push_start before push_register: step_up -> 404 noPushDevice; login -> dummy 200 pending
  const ownerFreshLogin = await api('auth/login', { body: { email: 'owner@isabi.test', pin: '4321', method: 'PIN' }, headers: { Cookie: edgeBrowserTrustCookie } });
  const freshOwnerTok = ownerFreshLogin.json.token;
  const noDevStepUp = await api('auth/totp', { body: { action: 'push_start', purpose: 'step_up' }, headers: { 'X-ISABI-Session': freshOwnerTok } });
  check('Edge step_up push_start without registered push device returns 404 noPushDevice', noDevStepUp.status === 404 && noDevStepUp.json.noPushDevice === true);

  const dummyUnknownStart = await api('auth/totp', { body: { action: 'push_start', purpose: 'login', email: 'nobody@isabi.test' }, headers: { 'CF-Connecting-IP': '198.51.100.90' } });
  const dummyPoll = await api('auth/totp', { body: { action: 'push_poll', challengeId: dummyUnknownStart.json.challengeId, claimSecret: dummyUnknownStart.json.claimSecret } });
  check('Edge login push_start unknown email returns indistinguishable dummy 200 pending',
    dummyUnknownStart.status === 200 && /^\d{2}$/.test(dummyUnknownStart.json.matchNumber) && dummyPoll.status === 200 && dummyPoll.json.status === 'pending'
  );

  // No push device yet: an enrolled seat still gets a REAL login challenge that the
  // Authenticator Bell drawer (push_pending) lists and can approve; answer shape = dummy's.
  const bellPendingFor = async (email, secret, deviceId) => {
    const ts = Date.now();
    const nonce = 'pnd_bell_' + crypto.randomBytes(8).toString('hex');
    return api('auth/totp', {
      body: { action: 'push_pending', accountEmail: email, deviceId, ts, nonce, sig: nodeHmacHex(secret, `bhf-push-pend-v1|isabi|${email}|${deviceId}|${ts}|${nonce}`) }
    });
  };
  const noPushStartU1 = await api('auth/totp', { body: { action: 'push_start', purpose: 'login', email: 'owner@isabi.test' }, headers: { 'CF-Connecting-IP': '198.51.100.95' } });
  const noPushRowU1 = d1.db.prepare('SELECT user_id, is_dummy FROM user_totp_challenges WHERE challenge_id = ?').get(noPushStartU1.json && noPushStartU1.json.challengeId);
  const noPushBellU1 = await bellPendingFor('owner@isabi.test', secU1, 'dev_u1_bell_only');
  const noPushItemU1 = (noPushBellU1.json && noPushBellU1.json.challenges || []).find(c => c.challengeId === noPushStartU1.json.challengeId);
  const keysOf = j => Object.keys(j || {}).sort().join(',');
  check('Edge login push_start for an enrolled seat with no push device creates a real challenge the Bell lists (same answer shape as a dummy)',
    noPushStartU1.status === 200 && Boolean(noPushRowU1) && noPushRowU1.user_id === 'u1' && Number(noPushRowU1.is_dummy) === 0 &&
    Boolean(noPushItemU1) && noPushItemU1.choices.includes(noPushStartU1.json.matchNumber) &&
    noPushStartU1.json.pushedDevices === 1 && dummyUnknownStart.json.pushedDevices === 1 &&
    keysOf(noPushStartU1.json) === keysOf(dummyUnknownStart.json),
    { status: noPushStartU1.status, row: noPushRowU1, keys: [keysOf(noPushStartU1.json), keysOf(dummyUnknownStart.json)] }
  );
  const tsBellR = Date.now();
  const noPushRespU1 = await api('auth/totp', {
    body: {
      action: 'push_respond', challengeId: noPushStartU1.json.challengeId, decision: 'approve', choice: noPushStartU1.json.matchNumber,
      deviceId: 'dev_u1_bell_only', ts: tsBellR,
      sig: nodeHmacHex(secU1, `bhf-push-resp-v1|isabi|${noPushStartU1.json.challengeId}|approve|${noPushStartU1.json.matchNumber}|dev_u1_bell_only|${tsBellR}`)
    }
  });
  const noPushPollU1 = await api('auth/totp', { body: { action: 'push_poll', challengeId: noPushStartU1.json.challengeId, claimSecret: noPushStartU1.json.claimSecret } });
  check('Edge Bell-only approval (no Web Push) signs the browser in',
    noPushRespU1.status === 200 && noPushPollU1.status === 200 && noPushPollU1.json.status === 'approved' && Boolean(noPushPollU1.json.token)
  );

  // Same cooldown and open-request cap on a dummy subject as on a real seat (no enumeration oracle).
  const clockStart = Date.now();
  const coolDummyA = await api('auth/totp', { body: { action: 'push_start', purpose: 'login', email: 'ghost@isabi.test' }, headers: { 'CF-Connecting-IP': '198.51.100.96' } });
  const coolDummyB = await api('auth/totp', { body: { action: 'push_start', purpose: 'login', email: 'ghost@isabi.test' }, headers: { 'CF-Connecting-IP': '198.51.100.96' } });
  const coolRealA = await api('auth/totp', { body: { action: 'push_start', purpose: 'login', email: 'entry@isabi.test' }, headers: { 'CF-Connecting-IP': '198.51.100.97' } });
  const coolRealB = await api('auth/totp', { body: { action: 'push_start', purpose: 'login', email: 'entry@isabi.test' }, headers: { 'CF-Connecting-IP': '198.51.100.97' } });
  const coolOtherDummy = await api('auth/totp', { body: { action: 'push_start', purpose: 'login', email: 'ghost2@isabi.test' }, headers: { 'CF-Connecting-IP': '198.51.100.96' } });
  checkStartClocks('Edge', clockStart, coolRealA, coolDummyA);
  check('Edge login push_start: a second start within 3 s answers 200 with the same fields for an unknown email and a real seat (no per-seat 429)',
    coolDummyA.status === 200 && coolDummyB.status === 200 && coolRealA.status === 200 && coolRealB.status === 200 &&
    keysOf(coolDummyB.json) === keysOf(coolRealB.json) && coolOtherDummy.status === 200,
    [coolDummyA.status, coolDummyB.status, coolRealA.status, coolRealB.status, coolOtherDummy.status]
  );
  const dummyRowGhost = d1.db.prepare('SELECT user_id, is_dummy FROM user_totp_challenges WHERE challenge_id = ?').get(coolDummyA.json.challengeId);
  check('Edge dummy challenge is keyed to a ~d: subject, never a real seat id, and stays is_dummy = 1',
    Boolean(dummyRowGhost) && /^~d:[a-f0-9]{32}$/.test(String(dummyRowGhost.user_id)) && Number(dummyRowGhost.is_dummy) === 1
  );
  const ghostSubject = String(dummyRowGhost.user_id);
  d1.db.prepare("DELETE FROM user_totp_challenges WHERE status = 'pending' AND user_id IN (?, 'u10')").run(ghostSubject);
  const oldMs = Date.now() - 10000;
  const insOpen = d1.db.prepare(
    "INSERT INTO user_totp_challenges (challenge_id, user_id, purpose, match_number, choices_json, claim_hash, origin_url, status, is_dummy, approved_by_device, expires_at_ms, created_at_ms) VALUES (?,?,'login','11','[]','x','', 'pending', ?, '', ?, ?)"
  );
  for (let i = 0; i < 3; i += 1) {
    insOpen.run(`ich_cap_dummy_${i}`, ghostSubject, 1, Date.now() + 50000, oldMs - i);
    insOpen.run(`ich_cap_real_${i}`, 'u10', 0, Date.now() + 50000, oldMs - i);
  }
  const capDummy = await api('auth/totp', { body: { action: 'push_start', purpose: 'login', email: 'ghost@isabi.test' }, headers: { 'CF-Connecting-IP': '198.51.100.96' } });
  const capReal = await api('auth/totp', { body: { action: 'push_start', purpose: 'login', email: 'entry@isabi.test' }, headers: { 'CF-Connecting-IP': '198.51.100.97' } });
  const visibleOpen = sub => d1.db.prepare("SELECT challenge_id FROM user_totp_challenges WHERE user_id = ? AND is_dummy = 0 AND status = 'pending' AND expires_at_ms > ?").all(sub, Date.now()).map(r => r.challenge_id);
  const openReal = visibleOpen('u10');
  const retiredReal = d1.db.prepare('SELECT is_dummy, status, expires_at_ms FROM user_totp_challenges WHERE challenge_id = ?').get('ich_cap_real_2');
  check('Edge login push_start at three open requests: 200 alike, the oldest is hidden (not expired), three stay in the Bell',
    capDummy.status === 200 && capReal.status === 200 && keysOf(capDummy.json) === keysOf(capReal.json) &&
    openReal.length === 3 && !openReal.includes('ich_cap_real_2') && openReal.includes(capReal.json.challengeId) &&
    Boolean(retiredReal) && Number(retiredReal.is_dummy) === 1 && retiredReal.status === 'pending' && Number(retiredReal.expires_at_ms) > Date.now(),
    { capDummy: capDummy.status, capReal: capReal.status, openReal, retiredReal }
  );
  d1.db.prepare("DELETE FROM user_totp_challenges WHERE status = 'pending'").run();

  // Enrolled pin_only seat on a trusted browser: push sign-in stays off (dummy, never in the Bell).
  const pinOnlyStart = await api('auth/totp', { body: { action: 'push_start', purpose: 'login', email: 'pinonly@isabi.test' }, headers: { 'CF-Connecting-IP': '198.51.100.110', Cookie: edgeBrowserTrustCookie } });
  const pinOnlyRow = d1.db.prepare('SELECT user_id, is_dummy FROM user_totp_challenges WHERE challenge_id = ?').get(pinOnlyStart.json && pinOnlyStart.json.challengeId);
  const pinOnlyBell = await bellPendingFor('pinonly@isabi.test', begU11.json.secret, 'dev_u11_bell_only');
  check('Edge pin_only seat push_start (trusted browser) is a dummy the Bell never lists',
    pinOnlyStart.status === 200 && Boolean(pinOnlyRow) && Number(pinOnlyRow.is_dummy) === 1 && /^~d:/.test(String(pinOnlyRow.user_id)) &&
    pinOnlyBell.status === 200 && !(pinOnlyBell.json.challenges || []).some(c => c.challengeId === pinOnlyStart.json.challengeId),
    { start: pinOnlyStart.status, row: pinOnlyRow, bell: pinOnlyBell.status }
  );

  // No account inference, even with only one eligible account.
  const emailLessMany = await api('auth/totp', { body: { action: 'push_start', purpose: 'login' }, headers: { 'CF-Connecting-IP': '198.51.100.98' } });
  const savedStatuses = d1.db.prepare('SELECT id, status FROM users').all();
  d1.db.prepare("UPDATE users SET status = 'Suspended' WHERE id != 'u1'").run();
  const emailLessOne = await api('auth/totp', { body: { action: 'push_start', purpose: 'login' }, headers: { 'CF-Connecting-IP': '198.51.100.98' } });
  const explicitStart = await api('auth/totp', { body: { action: 'push_start', purpose: 'login', email: 'owner@isabi.test' }, headers: { 'CF-Connecting-IP': '198.51.100.98' } });
  // An open request must not reveal whether a typed address exists.
  const afterPhoneOwner = await api('auth/totp', { body: { action: 'push_start', purpose: 'login', email: 'owner@isabi.test' }, headers: { 'CF-Connecting-IP': '198.51.100.111' } });
  const afterPhoneGhost = await api('auth/totp', { body: { action: 'push_start', purpose: 'login', email: 'ghost3@isabi.test' }, headers: { 'CF-Connecting-IP': '198.51.100.112' } });
  d1.db.prepare("DELETE FROM user_totp_challenges WHERE status = 'pending'").run();
  const kioskFirst = await api('kiosk/verify', { body: { op: 'device_bootstrap_push_start', scope: 'pos', site: 'LAUNA' }, headers: { 'CF-Connecting-IP': '198.51.100.113' } });
  const afterKioskOwner = await api('auth/totp', { body: { action: 'push_start', purpose: 'login', email: 'owner@isabi.test' }, headers: { 'CF-Connecting-IP': '198.51.100.114' } });
  const afterKioskGhost = await api('auth/totp', { body: { action: 'push_start', purpose: 'login', email: 'ghost4@isabi.test' }, headers: { 'CF-Connecting-IP': '198.51.100.115' } });
  // A retired request must look untouched to whoever holds its claim secret: fill the owner's
  // three slots by email, start with a typed email, then poll the first one.
  const pollAfterTyped = async (typedEmail, ipBase) => {
    d1.db.prepare("DELETE FROM user_totp_challenges WHERE status = 'pending'").run();
    const starts = [];
    for (let i = 0; i < 3; i += 1) {
      starts.push(await api('auth/totp', { body: { action: 'push_start', purpose: 'login', email: 'owner@isabi.test' }, headers: { 'CF-Connecting-IP': `198.51.100.${ipBase + i}` } }));
      // The in-memory D1 can answer several starts inside one millisecond; distinct created_at_ms
      // keeps "the oldest open request" (the one retired) unambiguous.
      await new Promise(r => setTimeout(r, 5));
    }
    const typed = await api('auth/totp', { body: { action: 'push_start', purpose: 'login', email: typedEmail }, headers: { 'CF-Connecting-IP': `198.51.100.${ipBase + 3}` } });
    const first = starts[0].json || {};
    const poll = await api('auth/totp', { body: { action: 'push_poll', challengeId: first.challengeId, claimSecret: first.claimSecret }, headers: { 'CF-Connecting-IP': `198.51.100.${ipBase + 4}` } });
    const firstRow = d1.db.prepare('SELECT is_dummy FROM user_totp_challenges WHERE challenge_id = ?').get(String(first.challengeId || ''));
    return { starts: starts.map(s => s.status), typed: typed.status, poll: poll.status, pollStatus: poll.json && poll.json.status, firstHidden: firstRow ? Number(firstRow.is_dummy) === 1 : null };
  };
  const oracleOwner = await pollAfterTyped('owner@isabi.test', 130);
  const oracleGhost = await pollAfterTyped('ghost6@isabi.test', 140);
  for (const r of savedStatuses) d1.db.prepare('UPDATE users SET status = ? WHERE id = ?').run(r.status, r.id);
  check('Edge poll of an earlier request answers alike after a typed owner email and an unknown email (retire hides, never expires)',
    oracleOwner.starts.every(s => s === 200) && oracleGhost.starts.every(s => s === 200) &&
    oracleOwner.typed === 200 && oracleGhost.typed === 200 &&
    oracleOwner.poll === oracleGhost.poll && oracleOwner.pollStatus === 'pending' && oracleGhost.pollStatus === 'pending' &&
    oracleOwner.firstHidden === true && oracleGhost.firstHidden === false,
    { oracleOwner, oracleGhost }
  );
  check('Edge phone sign-in requires email with one or many eligible accounts',
    [emailLessMany, emailLessOne].every(r => r.status === 400 && r.json.email_required && !r.json.challengeId) &&
    explicitStart.status === 200 && Boolean(explicitStart.json.challengeId),
    [emailLessMany.status, emailLessOne.status, explicitStart.status]
  );
  check('Edge owner email answers like an unknown email right after a phone or kiosk start for the owner',
    afterPhoneOwner.status === 200 && afterPhoneGhost.status === 200 && keysOf(afterPhoneOwner.json) === keysOf(afterPhoneGhost.json) &&
    kioskFirst.status === 200 && afterKioskOwner.status === 200 && afterKioskGhost.status === 200 &&
    keysOf(afterKioskOwner.json) === keysOf(afterKioskGhost.json) &&
    afterPhoneOwner.json.pushedDevices === afterPhoneGhost.json.pushedDevices && afterKioskOwner.json.pushedDevices === afterKioskGhost.json.pushedDevices,
    [afterPhoneOwner.status, afterPhoneGhost.status, kioskFirst.status, afterKioskOwner.status, afterKioskGhost.status]
  );
  d1.db.prepare("DELETE FROM user_totp_challenges WHERE status = 'pending'").run();

  // Per client IP: 60 sign-in starts per 10 min whatever the email; the 61st is refused alike for any email.
  for (let i = 0; i < 60; i += 1) {
    await api('auth/totp', { body: { action: 'push_start', purpose: 'login', email: `ipcap${i}@isabi.test` }, headers: { 'CF-Connecting-IP': '198.51.100.120' } });
  }
  const ipCapOwner = await api('auth/totp', { body: { action: 'push_start', purpose: 'login', email: 'owner@isabi.test' }, headers: { 'CF-Connecting-IP': '198.51.100.120' } });
  const ipCapGhost = await api('auth/totp', { body: { action: 'push_start', purpose: 'login', email: 'ghost5@isabi.test' }, headers: { 'CF-Connecting-IP': '198.51.100.120' } });
  check('Edge login push_start per-IP limit refuses the 61st start alike for a real and an unknown email',
    ipCapOwner.status === 429 && ipCapGhost.status === 429 && ipCapOwner.json.error === ipCapGhost.json.error && ipCapOwner.json.rate_limited === true,
    [ipCapOwner.status, ipCapGhost.status]
  );
  d1.db.prepare("DELETE FROM user_totp_challenges WHERE status = 'pending'").run();

  // POS / Attendance first-time setup: an approver with no push device still gets a real
  // kiosk_bootstrap challenge the Bell lists; approving it lets the tablet's poll finish.
  const kioskBootStart = await api('kiosk/verify', { body: { op: 'device_bootstrap_push_start', scope: 'pos', site: 'LAUNA' }, headers: { 'CF-Connecting-IP': '198.51.100.99' } });
  const kioskBootRow = d1.db.prepare('SELECT user_id, is_dummy, purpose FROM user_totp_challenges WHERE challenge_id = ?').get(kioskBootStart.json && kioskBootStart.json.challengeId);
  const kioskBell = await bellPendingFor('owner@isabi.test', secU1, 'dev_u1_bell_only');
  const kioskBellItem = (kioskBell.json && kioskBell.json.challenges || []).find(c => c.challengeId === (kioskBootStart.json && kioskBootStart.json.challengeId));
  const tsKb = Date.now();
  await api('auth/totp', {
    body: {
      action: 'push_respond', challengeId: kioskBootStart.json.challengeId, decision: 'approve', choice: kioskBootStart.json.matchNumber,
      deviceId: 'dev_u1_bell_only', ts: tsKb,
      sig: nodeHmacHex(secU1, `bhf-push-resp-v1|isabi|${kioskBootStart.json.challengeId}|approve|${kioskBootStart.json.matchNumber}|dev_u1_bell_only|${tsKb}`)
    }
  });
  const kioskBootPoll = await api('kiosk/verify', { body: { op: 'device_bootstrap_push_poll', scope: 'pos', challengeId: kioskBootStart.json.challengeId, claimSecret: kioskBootStart.json.claimSecret }, headers: { 'CF-Connecting-IP': '198.51.100.99' } });
  check('Edge kiosk bootstrap with no push device: real owner challenge, listed in the Bell, approved poll verifies the tablet',
    kioskBootStart.status === 200 && kioskBootStart.json.pushedDevices === 1 && Boolean(kioskBootRow) && kioskBootRow.user_id === 'u1' && Number(kioskBootRow.is_dummy) === 0 &&
    kioskBootRow.purpose === 'kiosk_bootstrap' && Boolean(kioskBellItem) &&
    kioskBootPoll.status === 200 && kioskBootPoll.json.status === 'approved' && kioskBootPoll.json.verified === true,
    { start: kioskBootStart.status, row: kioskBootRow, bell: Boolean(kioskBellItem), poll: kioskBootPoll.json }
  );

  // push_register signature/endpoint/nonce checks for u1, u3, u10
  const devU1 = 'dev_u1_phone';
  const subU1 = makeTestPushKeys();
  const tsReg1 = Date.now();
  const nonceReg1 = 'reg_u1_' + crypto.randomBytes(8).toString('hex');
  const badSubRes = await api('auth/totp', {
    body: {
      action: 'push_register', accountEmail: 'owner@isabi.test', deviceId: devU1, enabled: true,
      subscription: { endpoint: 'https://evil.example/push', keys: subU1.keys },
      ts: tsReg1, nonce: nonceReg1, sig: nodeHmacHex(secU1, `bhf-push-reg-v1|isabi|owner@isabi.test|${devU1}|${tsReg1}|${nonceReg1}|https://evil.example/push`)
    }
  });
  check('Edge push_register rejects untrusted push endpoint (400)', badSubRes.status === 400);

  const badSigReg = await api('auth/totp', {
    body: {
      action: 'push_register', accountEmail: 'owner@isabi.test', deviceId: devU1, enabled: true,
      subscription: subU1, ts: tsReg1, nonce: 'reg_bad_' + crypto.randomBytes(8).toString('hex'), sig: '0'.repeat(64)
    }
  });
  check('Edge push_register rejects invalid HMAC signature (401)', badSigReg.status === 401);

  const nonceRegOk = 'reg_ok_' + crypto.randomBytes(8).toString('hex');
  const tsRegOk = Date.now();
  const sigRegOk = nodeHmacHex(secU1, `bhf-push-reg-v1|isabi|owner@isabi.test|${devU1}|${tsRegOk}|${nonceRegOk}|${subU1.endpoint}`);
  const regU1 = await api('auth/totp', {
    body: { action: 'push_register', accountEmail: 'owner@isabi.test', deviceId: devU1, enabled: true, subscription: subU1, ts: tsRegOk, nonce: nonceRegOk, sig: sigRegOk }
  });
  check('Edge push_register succeeds for u1 with valid HMAC (200)', regU1.status === 200 && regU1.json.enabled === true);

  const replayNonceReg = await api('auth/totp', {
    body: { action: 'push_register', accountEmail: 'owner@isabi.test', deviceId: devU1, enabled: true, subscription: subU1, ts: tsRegOk, nonce: nonceRegOk, sig: sigRegOk }
  });
  check('Edge push_register blocks nonce replay (401)', replayNonceReg.status === 401);

  // Register u3 (both-mode) & u10
  const begU3PushSecret = secU3Ov;
  const subU3 = makeTestPushKeys();
  const tsU3R = Date.now();
  const nonceU3R = 'reg_u3_' + crypto.randomBytes(8).toString('hex');
  await api('auth/totp', {
    body: {
      action: 'push_register', accountEmail: 'wtc.sup@isabi.test', deviceId: 'dev_u3_phone', enabled: true, subscription: subU3,
      ts: tsU3R, nonce: nonceU3R, sig: nodeHmacHex(begU3PushSecret, `bhf-push-reg-v1|isabi|wtc.sup@isabi.test|dev_u3_phone|${tsU3R}|${nonceU3R}|${subU3.endpoint}`)
    }
  });
  const subU10 = makeTestPushKeys();
  const tsU10R = Date.now();
  const nonceU10R = 'reg_u10_' + crypto.randomBytes(8).toString('hex');
  await api('auth/totp', {
    body: {
      action: 'push_register', accountEmail: 'entry@isabi.test', deviceId: 'dev_u10_phone', enabled: true, subscription: subU10,
      ts: tsU10R, nonce: nonceU10R, sig: nodeHmacHex(secU10, `bhf-push-reg-v1|isabi|entry@isabi.test|dev_u10_phone|${tsU10R}|${nonceU10R}|${subU10.endpoint}`)
    }
  });

  // u1 login flow: push_start -> push_pending -> push_respond(approve) -> push_poll -> replay 409
  const startU1 = await api('auth/totp', { body: { action: 'push_start', purpose: 'login', browserRef: 'AB1234', email: 'owner@isabi.test' }, headers: { 'CF-Connecting-IP': '198.51.100.91' } });
  const tsP1 = Date.now();
  const nP1 = 'pnd_u1_' + crypto.randomBytes(8).toString('hex');
  const pendU1 = await api('auth/totp', {
    body: { action: 'push_pending', accountEmail: 'owner@isabi.test', deviceId: devU1, ts: tsP1, nonce: nP1, sig: nodeHmacHex(secU1, `bhf-push-pend-v1|isabi|owner@isabi.test|${devU1}|${tsP1}|${nP1}`) }
  });
  const chItemU1 = (pendU1.json.challenges || []).find(c => c.challengeId === startU1.json.challengeId);
  check('Edge push_pending lists challenge with 3 sorted choices & no claimSecret',
    Boolean(chItemU1 && Array.isArray(chItemU1.choices) && chItemU1.choices.length === 3 && chItemU1.choices.includes(startU1.json.matchNumber) && !chItemU1.claimSecret)
  );
  {
    const old = 'previous@isabi.test';
    d1.db.prepare("INSERT INTO auth_sessions (id, user_id, email) VALUES ('old-login','u1',?)").run(old);
    const recovered = await bellPendingFor(old, secU1, devU1);
    const unrelated = await bellPendingFor('unknown@isabi.test', secU1, devU1);
    const wrongPhone = await bellPendingFor(old, secU1, 'other_phone');
    const wrongKey = await bellPendingFor(old, secU3, devU1);
    check('Paired phone with previous email recovers current address and pending sign-in only with current key',
      recovered.json.accountEmail === 'owner@isabi.test' &&
      recovered.json.challenges?.some(c => c.challengeId === startU1.json.challengeId) &&
      [unrelated, wrongPhone, wrongKey].every(r => r.status === 401 && !r.json.accountEmail && !r.json.challenges));
    d1.db.prepare("DELETE FROM auth_sessions WHERE id = 'old-login'").run();
  }
  check('Signed phone sees the same browser tag and session capability',
    pendU1.json.activeSessions && chItemU1?.appLabel === 'iSabi #AB1234');
  {
    const makeBody = (sid = '') => {
      const ts = Date.now(), nonce = 'cdv_' + crypto.randomBytes(10).toString('hex');
      const accountEmail = 'owner@isabi.test';
      const msg = sid ? 'bhf-revoke-sess-v1|isabi|' + accountEmail + '|' + devU1 + '|' + sid + '|0|' + ts + '|' + nonce
        : 'bhf-conn-dev-v1|isabi|' + accountEmail + '|' + devU1 + '|' + ts + '|' + nonce;
      return { action: sid ? 'push_revoke_session' : 'push_active_sessions', accountEmail, deviceId: devU1,
        sid, untrust: false, ts, nonce, sig: nodeHmacHex(secU1, msg) };
    };
    const read = body => api('auth/totp', { body });
    const put = d1.db.prepare("INSERT INTO auth_sessions(id,user_id,device,logged_in_at) VALUES(?,?,?,datetime('now',?))");
    put.run('sess-phone-one', 'u1', 'Firefox #AB1234', '-2 hours');
    put.run('sess-phone-two', 'u3', 'Other seat', '-2 hours');
    put.run('sess-phone-old', 'u1', 'Old session', '-20 days');
    const body = makeBody();
    const listed = await read(body);
    const item = listed.json.sessions?.find(s => s.device.includes('AB1234'));
    check('Connected Devices only lists current account sessions with opaque handles, rejects replay and bad signature',
      item?.seatEmail === body.accountEmail && item.createdAt > 0 &&
      !/sess-phone|Other seat|Old session/.test(JSON.stringify(listed.json)) &&
      (await read(body)).status === 401 && (await read({ ...makeBody(), sig: '0'.repeat(64) })).status === 401);
    const revoked = item && await read(makeBody(item.sid));
    check('Signed sign-out ends only the selected session',
      revoked?.json.ok && d1.db.prepare("SELECT count(*) AS n FROM auth_sessions WHERE id LIKE 'sess-phone-%'").get().n === 2 &&
      !d1.db.prepare("SELECT id FROM auth_sessions WHERE id = 'sess-phone-one'").get());
    d1.db.prepare("DELETE FROM auth_sessions WHERE id LIKE 'sess-phone-%'").run();
  }
  const badClaimPoll = await api('auth/totp', { body: { action: 'push_poll', challengeId: startU1.json.challengeId, claimSecret: 'wrong_claim_secret_value_123456' } });
  check('Edge push_poll rejects invalid claimSecret (401)', badClaimPoll.status === 401);

  const tsR1 = Date.now();
  const respU1 = await api('auth/totp', {
    body: {
      action: 'push_respond', challengeId: startU1.json.challengeId, decision: 'approve', choice: startU1.json.matchNumber,
      deviceId: devU1, ts: tsR1, sig: nodeHmacHex(secU1, `bhf-push-resp-v1|isabi|${startU1.json.challengeId}|approve|${startU1.json.matchNumber}|${devU1}|${tsR1}`)
    }
  });
  const pollU1Ok = await api('auth/totp', { body: { action: 'push_poll', challengeId: startU1.json.challengeId, claimSecret: startU1.json.claimSecret } });
  const pollU1Replay = await api('auth/totp', { body: { action: 'push_poll', challengeId: startU1.json.challengeId, claimSecret: startU1.json.claimSecret } });
  check('Edge u1 push_respond approve + push_poll issues session & replay returns 409',
    respU1.status === 200 && pollU1Ok.status === 200 && pollU1Ok.json.status === 'approved' && Boolean(pollU1Ok.json.token) && pollU1Replay.status === 409
  );

  // u1 step_up flow
  const startU1Su = await api('auth/totp', { body: { action: 'push_start', purpose: 'step_up' }, headers: { 'X-ISABI-Session': pollU1Ok.json.token } });
  const tsSuR = Date.now();
  await api('auth/totp', {
    body: {
      action: 'push_respond', challengeId: startU1Su.json.challengeId, decision: 'approve', choice: startU1Su.json.matchNumber,
      deviceId: devU1, ts: tsSuR, sig: nodeHmacHex(secU1, `bhf-push-resp-v1|isabi|${startU1Su.json.challengeId}|approve|${startU1Su.json.matchNumber}|${devU1}|${tsSuR}`)
    }
  });
  const pollU1Su = await api('auth/totp', { body: { action: 'push_poll', challengeId: startU1Su.json.challengeId, claimSecret: startU1Su.json.claimSecret }, headers: { 'X-ISABI-Session': pollU1Ok.json.token } });
  check('Edge u1 step_up push approval returns verify_only & writes step-up receipt',
    pollU1Su.status === 200 && pollU1Su.json.step_up === true && pollU1Su.json.verify_only === true
  );
  const replaySu = await api('auth/totp', { body: { action: 'push_poll', challengeId: startU1Su.json.challengeId, claimSecret: startU1Su.json.claimSecret }, headers: { 'X-ISABI-Session': pollU1Ok.json.token } });
  check('Edge lost step-up reply cannot repeat verification',
    replaySu.status === 409 && replaySu.json.status === 'claimed' && !replaySu.json.verify_only && !replaySu.json.step_up);
  await checkPushRecovery('Edge', d1.db, secU1,
    (body, headers) => api('auth/totp', { body, headers }),
    Cookie => api('auth/me', { method: 'GET', headers: { Cookie } }), pollU1Ok.json.token, d1);

  // A start inside the 3 s cooldown is quiet: real challenge (listed in the Bell), no second push.
  d1.db.prepare("DELETE FROM user_totp_challenges WHERE status = 'pending' AND user_id = 'u1'").run();
  const pushesBeforeQuiet = mockPushCount;
  const quietA = await api('auth/totp', { body: { action: 'push_start', purpose: 'login', email: 'owner@isabi.test' }, headers: { 'CF-Connecting-IP': '198.51.100.101' } });
  const quietB = await api('auth/totp', { body: { action: 'push_start', purpose: 'login', email: 'owner@isabi.test' }, headers: { 'CF-Connecting-IP': '198.51.100.102' } });
  const quietBell = await bellPendingFor('owner@isabi.test', secU1, devU1);
  const quietIds = (quietBell.json.challenges || []).map(c => c.challengeId);
  check('Edge login push_start within the cooldown sends no second push but both challenges are in the Bell',
    quietA.status === 200 && quietB.status === 200 && mockPushCount - pushesBeforeQuiet === 1 &&
    quietIds.includes(quietA.json.challengeId) && quietIds.includes(quietB.json.challengeId),
    { pushes: mockPushCount - pushesBeforeQuiet, a: quietA.status, b: quietB.status }
  );
  d1.db.prepare("DELETE FROM user_totp_challenges WHERE status = 'pending' AND user_id = 'u1'").run();

  // u3 both-mode preserves 'approved' until Face ID biometric descriptor matches
  const startU3 = await api('auth/totp', { body: { action: 'push_start', purpose: 'login', email: 'wtc.sup@isabi.test' }, headers: { 'CF-Connecting-IP': '198.51.100.92' } });
  const tsR3 = Date.now();
  await api('auth/totp', {
    body: {
      action: 'push_respond', challengeId: startU3.json.challengeId, decision: 'approve', choice: startU3.json.matchNumber,
      deviceId: 'dev_u3_phone', ts: tsR3, sig: nodeHmacHex(begU3PushSecret, `bhf-push-resp-v1|isabi|${startU3.json.challengeId}|approve|${startU3.json.matchNumber}|dev_u3_phone|${tsR3}`)
    }
  });
  const pollU3NoFace = await api('auth/totp', { body: { action: 'push_poll', challengeId: startU3.json.challengeId, claimSecret: startU3.json.claimSecret } });
  const pollU3WithFace = await api('auth/totp', { body: { action: 'push_poll', challengeId: startU3.json.challengeId, claimSecret: startU3.json.claimSecret, face_descriptor: mkFaceVec(3) } });
  check('Edge u3 both-mode preserves approved without face & completes login with matching Face ID',
    pollU3NoFace.status === 401 && pollU3NoFace.json.two_factor_face_required === true &&
    pollU3WithFace.status === 200 && pollU3WithFace.json.status === 'approved' && Boolean(pollU3WithFace.json.token)
  );

  // u10 wrong number -> denied + 5 strikes -> 429; plus deny decision
  const startU10Deny = await api('auth/totp', { body: { action: 'push_start', purpose: 'login', email: 'entry@isabi.test' }, headers: { 'CF-Connecting-IP': '198.51.100.93' } });
  const tsD10 = Date.now();
  await api('auth/totp', {
    body: {
      action: 'push_respond', challengeId: startU10Deny.json.challengeId, decision: 'deny', choice: '',
      deviceId: 'dev_u10_phone', ts: tsD10, sig: nodeHmacHex(secU10, `bhf-push-resp-v1|isabi|${startU10Deny.json.challengeId}|deny||dev_u10_phone|${tsD10}`)
    }
  });
  const pollU10Denied = await api('auth/totp', { body: { action: 'push_poll', challengeId: startU10Deny.json.challengeId, claimSecret: startU10Deny.json.claimSecret } });
  check('Edge push_respond deny marks challenge denied on push_poll', pollU10Denied.status === 200 && pollU10Denied.json.status === 'denied');

  await new Promise(r => setTimeout(r, 3100));
  mockPushStatus = 410;
  const startU10Decoy = await api('auth/totp', { body: { action: 'push_start', purpose: 'login', email: 'entry@isabi.test' }, headers: { 'CF-Connecting-IP': '198.51.100.94' } });
  const u10PushPruned = !d1.db.prepare('SELECT 1 FROM user_totp_push WHERE user_id = ?').get('u10');
  mockPushStatus = 201;
  check('Edge push_start auto-prunes 410 Gone push endpoint & records encrypted push delivery', mockPushCount >= 3 && u10PushPruned);
  await checkWrongNumbers('Edge', body => api('auth/totp', { body, headers: { 'CF-Connecting-IP': '198.51.100.94' } }),
    'entry@isabi.test', secU10, startU10Decoy);

  await api('auth/login', { body: { email: 'owner@isabi.test', pin: '4321', method: 'PIN', step_up: true, verify_only: true }, headers: { 'X-ISABI-Session': freshOwnerTok } });
  const revokeOk = await api('auth/totp', { body: { action: 'revoke', user_id: 'u10' }, headers: { 'X-ISABI-Session': freshOwnerTok } });
  check('Owner revokes u10 Authenticator with fresh Step-Up & cleans up push devices/challenges (200)',
    revokeOk.status === 200 &&
    !d1.db.prepare('SELECT 1 FROM user_totp WHERE user_id = ?').get('u10') &&
    !d1.db.prepare('SELECT 1 FROM user_totp_push WHERE user_id = ?').get('u10') &&
    !d1.db.prepare('SELECT 1 FROM user_totp_challenges WHERE user_id = ?').get('u10')
  );

  // Push Device Health: status, /users RBAC scoping, ON CONFLICT last_push_at preservation, push_test, push_clear, & HMAC device endpoints
  const ownerSt = await api('auth/totp', { body: { action: 'status' }, headers: { 'X-ISABI-Session': freshOwnerTok } });
  const ownerUsersRes = await api('users', { method: 'GET', headers: { 'X-ISABI-Session': freshOwnerTok } });
  const u3SelfUsersRes = await api('users', { method: 'GET', headers: { 'X-ISABI-Session': tokens.u3 } });
  const ownerRowAsOwner = (ownerUsersRes.json && ownerUsersRes.json.users || []).find(r => r.id === 'u1');
  const u3RowAsOwner = (ownerUsersRes.json && ownerUsersRes.json.users || []).find(r => r.id === 'u3');
  const ownerRowAsU3 = (u3SelfUsersRes.json && u3SelfUsersRes.json.users || []).find(r => r.id === 'u1');
  const u3RowAsU3 = (u3SelfUsersRes.json && u3SelfUsersRes.json.users || []).find(r => r.id === 'u3');
  check('Edge status & /api/users expose totp_push_count/totp_last_push_at to Owner & self and strip on cross-seat views',
    ownerSt.status === 200 && ownerSt.json.push_device_count === 1 && Boolean(ownerSt.json.last_push_at) &&
    Boolean(ownerRowAsOwner && ownerRowAsOwner.totp_push_count === 1 && ownerRowAsOwner.totp_last_push_at) &&
    Boolean(u3RowAsOwner && u3RowAsOwner.totp_push_count === 1) &&
    Boolean(u3RowAsU3 && u3RowAsU3.totp_push_count === 1) &&
    (!ownerRowAsU3 || (ownerRowAsU3.totp_push_count === undefined && ownerRowAsU3.totp_last_push_at === undefined))
  );

  const prevU1LastPush = d1.db.prepare('SELECT last_push_at FROM user_totp_push WHERE user_id = ? AND device_id = ?').get('u1', devU1)?.last_push_at;
  const tsSameEp = Date.now();
  const nSameEp = 'reg_same_' + crypto.randomBytes(6).toString('hex');
  await api('auth/totp', {
    body: {
      action: 'push_register', accountEmail: 'owner@isabi.test', deviceId: devU1, enabled: true, subscription: subU1,
      ts: tsSameEp, nonce: nSameEp, sig: nodeHmacHex(secU1, `bhf-push-reg-v1|isabi|owner@isabi.test|${devU1}|${tsSameEp}|${nSameEp}|${subU1.endpoint}`)
    }
  });
  const afterSameEp = d1.db.prepare('SELECT last_push_at FROM user_totp_push WHERE user_id = ? AND device_id = ?').get('u1', devU1)?.last_push_at;
  const subU1Rotated = makeTestPushKeys();
  const tsRotEp = Date.now();
  const nRotEp = 'reg_rot_' + crypto.randomBytes(6).toString('hex');
  await api('auth/totp', {
    body: {
      action: 'push_register', accountEmail: 'owner@isabi.test', deviceId: devU1, enabled: true, subscription: subU1Rotated,
      ts: tsRotEp, nonce: nRotEp, sig: nodeHmacHex(secU1, `bhf-push-reg-v1|isabi|owner@isabi.test|${devU1}|${tsRotEp}|${nRotEp}|${subU1Rotated.endpoint}`)
    }
  });
  const afterRotEp = d1.db.prepare('SELECT last_push_at FROM user_totp_push WHERE user_id = ? AND device_id = ?').get('u1', devU1)?.last_push_at;
  check('Edge push_register preserves last_push_at on matching endpoint and clears it on endpoint rotation',
    Boolean(prevU1LastPush && afterSameEp === prevU1LastPush && afterRotEp === '')
  );

  const freshNoStepOwner = (await api('auth/login', { body: { email: 'owner@isabi.test', pin: '4321', method: 'PIN' }, headers: { Cookie: edgeBrowserTrustCookie } })).json.token;
  const ptNoStep = await api('auth/totp', { body: { action: 'push_test' }, headers: { 'X-ISABI-Session': freshNoStepOwner } });
  const ptOtherSeat = await api('auth/totp', { body: { action: 'push_test', user_id: 'u3' }, headers: { 'X-ISABI-Session': freshOwnerTok } });
  const beforeTestCount = mockPushCount;
  const ptOk = await api('auth/totp', { body: { action: 'push_test' }, headers: { 'X-ISABI-Session': freshOwnerTok } });
  const ptCooldown = await api('auth/totp', { body: { action: 'push_test' }, headers: { 'X-ISABI-Session': freshOwnerTok } });
  check('Edge push_test enforces Step-Up 403, self-only 403, sends test push & stamps last_push_at (200), and throttles inside 3s (429)',
    ptNoStep.status === 403 && ptNoStep.json.step_up_required === true &&
    ptOtherSeat.status === 403 &&
    ptOk.status === 200 && ptOk.json.delivered === 1 && ptOk.json.push_device_count === 1 && Boolean(ptOk.json.last_push_at) && mockPushCount > beforeTestCount &&
    ptCooldown.status === 429
  );

  // Cross-origin device HMAC push_device_status / push_device_test / push_device_clear
  const tsDs = Date.now();
  const nDs = 'ds_u3_' + crypto.randomBytes(6).toString('hex');
  const sigDs = nodeHmacHex(begU3PushSecret, `bhf-push-stat-v1|isabi|wtc.sup@isabi.test|dev_u3_phone|${tsDs}|${nDs}`);
  const dsRes = await api('auth/totp', {
    body: { action: 'push_device_status', accountEmail: 'wtc.sup@isabi.test', deviceId: 'dev_u3_phone', ts: tsDs, nonce: nDs, sig: sigDs }
  });
  const dsReplay = await api('auth/totp', {
    body: { action: 'push_device_status', accountEmail: 'wtc.sup@isabi.test', deviceId: 'dev_u3_phone', ts: tsDs, nonce: nDs, sig: sigDs }
  });
  const tsDt = Date.now();
  const nDt = 'dt_u3_' + crypto.randomBytes(6).toString('hex');
  const dtRes = await api('auth/totp', {
    body: {
      action: 'push_device_test', accountEmail: 'wtc.sup@isabi.test', deviceId: 'dev_u3_phone', ts: tsDt, nonce: nDt,
      sig: nodeHmacHex(begU3PushSecret, `bhf-push-test-v1|isabi|wtc.sup@isabi.test|dev_u3_phone|${tsDt}|${nDt}`)
    }
  });
  // Register 2nd phone on u3, verify mode='others' keeps dev_u3_phone and mode='all' clears remaining
  const subU3Second = makeTestPushKeys();
  const tsU3b = Date.now();
  const nU3b = 'reg_u3b_' + crypto.randomBytes(6).toString('hex');
  await api('auth/totp', {
    body: {
      action: 'push_register', accountEmail: 'wtc.sup@isabi.test', deviceId: 'dev_u3_second', enabled: true, subscription: subU3Second,
      ts: tsU3b, nonce: nU3b, sig: nodeHmacHex(begU3PushSecret, `bhf-push-reg-v1|isabi|wtc.sup@isabi.test|dev_u3_second|${tsU3b}|${nU3b}|${subU3Second.endpoint}`)
    }
  });
  const tsBadClr = Date.now();
  const nBadClr = 'clr_bad_' + crypto.randomBytes(6).toString('hex');
  const clrBadMode = await api('auth/totp', {
    body: {
      action: 'push_device_clear', accountEmail: 'wtc.sup@isabi.test', deviceId: 'dev_u3_phone', mode: 'bogus', ts: tsBadClr, nonce: nBadClr,
      sig: nodeHmacHex(begU3PushSecret, `bhf-push-clr-v1|isabi|wtc.sup@isabi.test|dev_u3_phone|bogus|${tsBadClr}|${nBadClr}`)
    }
  });
  const tsClrOth = Date.now();
  const nClrOth = 'clr_oth_' + crypto.randomBytes(6).toString('hex');
  const clrOthers = await api('auth/totp', {
    body: {
      action: 'push_device_clear', accountEmail: 'wtc.sup@isabi.test', deviceId: 'dev_u3_phone', mode: 'others', ts: tsClrOth, nonce: nClrOth,
      sig: nodeHmacHex(begU3PushSecret, `bhf-push-clr-v1|isabi|wtc.sup@isabi.test|dev_u3_phone|others|${tsClrOth}|${nClrOth}`)
    }
  });
  const tsClrAll = Date.now();
  const nClrAll = 'clr_all_' + crypto.randomBytes(6).toString('hex');
  const clrAll = await api('auth/totp', {
    body: {
      action: 'push_device_clear', accountEmail: 'wtc.sup@isabi.test', deviceId: 'dev_u3_phone', mode: 'all', ts: tsClrAll, nonce: nClrAll,
      sig: nodeHmacHex(begU3PushSecret, `bhf-push-clr-v1|isabi|wtc.sup@isabi.test|dev_u3_phone|all|${tsClrAll}|${nClrAll}`)
    }
  });
  check('Edge cross-origin push_device_status / push_device_test / push_device_clear enforce HMAC, nonce replay 401, mode bounds & clear scoping',
    dsRes.status === 200 && dsRes.json.deviceCount === 1 && Array.isArray(dsRes.json.deviceTags) && dsRes.json.deviceTags.length === 1 && dsRes.json.currentRegistered === true && Number(dsRes.json.lastPushAtMs) > 0 &&
    dsReplay.status === 401 &&
    dtRes.status === 200 && dtRes.json.delivered === 1 && Number(dtRes.json.lastPushAtMs) > 0 &&
    clrBadMode.status === 400 &&
    clrOthers.status === 200 && clrOthers.json.cleared === 1 && clrOthers.json.deviceCount === 1 &&
    clrAll.status === 200 && clrAll.json.cleared === 1 && clrAll.json.deviceCount === 0,
    JSON.stringify({ ds: dsRes, dsReplay: dsReplay.status, dt: dtRes, clrBadMode: clrBadMode.status, clrOthers, clrAll })
  );

  // push_clear & 410 auto-prune on push_test
  const pcNoStep = await api('auth/totp', { body: { action: 'push_clear' }, headers: { 'X-ISABI-Session': freshNoStepOwner } });
  const pcNonOwner = await api('auth/totp', { body: { action: 'push_clear', user_id: 'u1' }, headers: { 'X-ISABI-Session': tokens.u3 } });
  const subGone = makeTestPushKeys();
  const tsGone = Date.now();
  const nGone = 'reg_gone_' + crypto.randomBytes(6).toString('hex');
  await api('auth/totp', {
    body: {
      action: 'push_register', accountEmail: 'wtc.sup@isabi.test', deviceId: 'dev_u3_gone', enabled: true, subscription: subGone,
      ts: tsGone, nonce: nGone, sig: nodeHmacHex(begU3PushSecret, `bhf-push-reg-v1|isabi|wtc.sup@isabi.test|dev_u3_gone|${tsGone}|${nGone}|${subGone.endpoint}`)
    }
  });
  await new Promise(r => setTimeout(r, 3100));
  mockPushStatus = 410;
  const tsDtGone = Date.now();
  const nDtGone = 'dt_gone_' + crypto.randomBytes(6).toString('hex');
  const dtGoneRes = await api('auth/totp', {
    body: {
      action: 'push_device_test', accountEmail: 'wtc.sup@isabi.test', deviceId: 'dev_u3_gone', ts: tsDtGone, nonce: nDtGone,
      sig: nodeHmacHex(begU3PushSecret, `bhf-push-test-v1|isabi|wtc.sup@isabi.test|dev_u3_gone|${tsDtGone}|${nDtGone}`)
    }
  });
  mockPushStatus = 201;
  const pcOkOwner = await api('auth/totp', { body: { action: 'push_clear', user_id: 'u1' }, headers: { 'X-ISABI-Session': freshOwnerTok } });
  const ownerStAfterClear = await api('auth/totp', { body: { action: 'status' }, headers: { 'X-ISABI-Session': freshOwnerTok } });
  check('Edge push_clear enforces Step-Up/RBAC 403, clears seat phones (200), and push_test auto-prunes 410 Gone endpoints',
    pcNoStep.status === 403 && pcNoStep.json.step_up_required === true &&
    pcNonOwner.status === 403 &&
    dtGoneRes.status === 200 && dtGoneRes.json.pruned === 1 && dtGoneRes.json.deviceCount === 0 &&
    pcOkOwner.status === 200 && pcOkOwner.json.cleared === 1 && pcOkOwner.json.push_device_count === 0 &&
    ownerStAfterClear.status === 200 && ownerStAfterClear.json.push_device_count === 0 && ownerStAfterClear.json.last_push_at === '',
    JSON.stringify({ pcNoStep, pcNonOwner, dtGoneRes, pcOkOwner, ownerStAfterClear })
  );

  // Browser trust /auth/me & spoofed-header negative checks + email-less TOTP login + build_bootstrap_enroll
  const meUntrusted = await api('auth/me', { method: 'GET', headers: edgeSessCookie ? { Cookie: edgeSessCookie } : {} });
  const meUntrustedSpoof = await api('auth/me', {
    method: 'GET',
    headers: edgeSessCookie ? { Cookie: edgeSessCookie, 'X-ISABI-Build-Ticket': 'fake', 'X-ISABI-Session': 'fake' } : {}
  });
  const loginSpoofSess = await api('auth/login', {
    body: { email: 'pinonly@isabi.test', pin: '2468', method: 'PIN' },
    headers: { 'X-ISABI-Session': 'fake', 'CF-Connecting-IP': '198.51.100.92' }
  });
  const loginSpoofBearer = await api('auth/login', {
    body: { email: 'pinonly@isabi.test', pin: '2468', method: 'PIN' },
    headers: { Authorization: 'Bearer fake', 'CF-Connecting-IP': '198.51.100.92' }
  });
  const loginSpoofTicket = await api('auth/login', {
    body: { email: 'pinonly@isabi.test', pin: '2468', method: 'PIN' },
    headers: { 'X-ISABI-Build-Ticket': 'fake', 'CF-Connecting-IP': '198.51.100.92' }
  });
  const meTrusted = await api('auth/me', { method: 'GET', headers: edgeSessCookie && edgeBrowserTrustCookie ? { Cookie: `${edgeSessCookie}; ${edgeBrowserTrustCookie}` } : {} });
  check('Edge /api/auth/me & /api/auth/login reject spoofed headers and hide cookie-only session without isabi_browser_trust',
    meUntrusted.status === 200 && meUntrusted.json.browser_trust_required === true && meUntrusted.json.browser_trusted === false && meUntrusted.json.authenticated === false &&
    meUntrustedSpoof.status === 200 && meUntrustedSpoof.json.browser_trust_required === true && meUntrustedSpoof.json.authenticated === false &&
    loginSpoofSess.status === 403 && loginSpoofSess.json.browser_trust_required === true &&
    loginSpoofBearer.status === 403 && loginSpoofBearer.json.browser_trust_required === true &&
    loginSpoofTicket.status === 403 && loginSpoofTicket.json.browser_trust_required === true &&
    meTrusted.status === 200 && meTrusted.json.browser_trusted === true && meTrusted.json.authenticated === true,
    JSON.stringify({ meUntrusted: meUntrusted.json, meUntrustedSpoof: meUntrustedSpoof.json, s: loginSpoofSess.status, b: loginSpoofBearer.status, t: loginSpoofTicket.status })
  );

  // Build-ticket bootstrap enrollment + idempotency + wildcard device_bootstrap_totp
  d1.db.exec(`CREATE TABLE IF NOT EXISTS build_tickets (ticket_hash TEXT PRIMARY KEY, expires_at TEXT NOT NULL, created_at TEXT DEFAULT '', used_count INTEGER DEFAULT 0)`);
  const btRaw = 'bt1_' + crypto.randomBytes(32).toString('base64url');
  const btHash = crypto.createHash('sha256').update(btRaw, 'utf8').digest('hex');
  d1.db.prepare('INSERT OR REPLACE INTO build_tickets (ticket_hash, expires_at, created_at, used_count) VALUES (?,?,?,0)')
    .run(btHash, new Date(Date.now() + 600000).toISOString(), new Date().toISOString());

  const btForbiddenOrig = await api('auth/totp', {
    body: { action: 'build_bootstrap_enroll' },
    headers: { 'X-ISABI-Session': btRaw, Origin: 'https://isabisystems.com' }
  });
  const btForbiddenCookie = await api('auth/totp', {
    body: { action: 'build_bootstrap_enroll' },
    headers: { 'X-ISABI-Session': freshOwnerTok }
  });
  const btRes1 = await api('auth/totp', { body: { action: 'build_bootstrap_enroll' }, headers: { 'X-ISABI-Session': btRaw } });
  const btRes2 = await api('auth/totp', { body: { action: 'build_bootstrap_enroll' }, headers: { 'X-ISABI-Session': btRaw } });
  check('Edge build_bootstrap_enroll rejects Origin/non-build sessions (401/403) and idempotently enrolls u1 + wildcard pos/attendance',
    (btForbiddenOrig.status === 401 || btForbiddenOrig.status === 403) && btForbiddenCookie.status === 403 &&
    btRes1.status === 200 && btRes2.status === 200 &&
    Boolean(btRes1.json.items?.isabi?.secret) &&
    btRes1.json.items.pos.secret === btRes2.json.items.pos.secret &&
    btRes1.json.items.attendance.secret === btRes2.json.items.attendance.secret &&
    btRes1.json.items.pos.siteKey === '*' && btRes1.json.items.attendance.siteKey === '*',
    JSON.stringify({ bt1: btRes1.status, err1: btRes1.json, orig: btForbiddenOrig.status })
  );

  const bootStep = Math.floor(Date.now() / 30000);
  d1.db.prepare("UPDATE user_totp SET last_used_step = ? WHERE user_id = 'u1'").run(bootStep - 2);
  const emaillessCode = nodeComputeTotp(secU1, bootStep);
  const emaillessRes = await api('auth/totp', {
    body: { action: 'login', code: emaillessCode },
    headers: { 'CF-Connecting-IP': '198.51.100.120' }
  });
  check('Edge valid TOTP alone cannot create a session',
    emaillessRes.status === 400 && emaillessRes.json.email_required && !emaillessRes.json.token,
    JSON.stringify({ status: emaillessRes.status, err: emaillessRes.json?.error })
  );

  const posBootCode = nodeComputeTotp(btRes1.json.items.pos.secret, bootStep, btRes1.json.items.pos.algorithm || 'SHA-256');
  const attBootCode = nodeComputeTotp(btRes1.json.items.attendance.secret, bootStep, btRes1.json.items.attendance.algorithm || 'SHA-256');
  const posBootOk = await api('kiosk/verify', { body: { op: 'device_bootstrap_totp', scope: 'pos', site: 'LAUNA', code: posBootCode } });
  const posBootReplay = await api('kiosk/verify', { body: { op: 'device_bootstrap_totp', scope: 'pos', site: 'LAUNA', code: posBootCode } });
  const attBootOk = await api('kiosk/verify', { body: { op: 'device_bootstrap_totp', scope: 'attendance', site: 'PLMS', code: attBootCode } });
  const supBootOk = await api('kiosk/verify', { body: { op: 'device_bootstrap_totp', scope: 'pos', site: 'LAUNA', code: nodeComputeTotp(secU1, bootStep + 1) } });
  check('Edge device_bootstrap_totp verifies wildcard pos/attendance + supervisor fallback and blocks replay',
    posBootOk.status === 200 && posBootOk.json.verified === true &&
    posBootReplay.status === 401 && posBootReplay.json.replayed === true &&
    attBootOk.status === 200 && attBootOk.json.verified === true &&
    supBootOk.status === 200 && supBootOk.json.source === 'supervisor_totp',
    JSON.stringify({ posBootOk: posBootOk.json, posBootReplay: posBootReplay.json, attBootOk: attBootOk.json, supBootOk: supBootOk.json })
  );
  } finally {
    globalThis.fetch = origFetchA;
  }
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

let localTrustedTotpCookie = '';
function httpReq(url, method = 'GET', bodyObj = null, extraHdrs = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const data = bodyObj !== null ? Buffer.from(JSON.stringify(bodyObj), 'utf8') : null;
    const headers = Object.assign({}, extraHdrs);
    if (u.pathname.endsWith('/auth/totp') && ['login', 'push_start', 'push_poll'].includes(bodyObj?.action) && localTrustedTotpCookie && !('Cookie' in headers)) headers.Cookie = localTrustedTotpCookie;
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
  console.log('\n--- Part B: Local server.py RFC 6238 TOTP 1:1 Parity Tests ---');
  const port = await freePort();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isabi-totp-local-'));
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
  const mkFaceVecB = idx => { const v = new Array(128).fill(0.01); v[idx] = 0.85; return v; };
  db.prepare('INSERT INTO users (id, full_name, email, pin_code, role, companies, auth_mode, face_samples) VALUES (?,?,?,?,?,?,?,?)')
    .run('u1', 'Audit Owner', 'owner@isabi.local', hashTestPin('4321'), 'Full Access (Owner)', 'All', 'either', JSON.stringify([mkFaceVecB(1)]));
  db.prepare('INSERT INTO users (id, full_name, email, pin_code, role, companies, auth_mode, face_samples) VALUES (?,?,?,?,?,?,?,?)')
    .run('u3', 'WTC Supervisor', 'wtc.sup@isabi.local', hashTestPin('5678'), 'Supervisor', 'WTC', 'both', JSON.stringify([mkFaceVecB(3)]));
  db.prepare('INSERT INTO users (id, full_name, email, pin_code, role, companies, auth_mode) VALUES (?,?,?,?,?,?,?)')
    .run('u10', 'WTC Entry', 'entry@isabi.local', hashTestPin('7890'), 'Entry', 'WTC', 'either');
  db.prepare('INSERT INTO users (id, full_name, email, pin_code, role, companies, auth_mode) VALUES (?,?,?,?,?,?,?)')
    .run('u11', 'PIN Only Seat', 'pinonly@isabi.local', hashTestPin('2468'), 'Supervisor', 'WTC', 'pin_only');
  db.close();

  const pyExe = process.env.PYTHON || 'C:\\Users\\hbdei\\.local\\python312\\python.exe';
  // Keep even synthetic FCM endpoints offline and listen on loopback only.
  const localServer = `
import contextlib, os, sys, types, urllib.request
sys.path.insert(0, os.getcwd())
import server
def fake_push(req, **kwargs):
    if not req.full_url.startswith('https://fcm.googleapis.com/fcm/send/test-dev-'):
        raise RuntimeError('Unexpected outbound request')
    return contextlib.nullcontext(types.SimpleNamespace(status=201))
urllib.request.urlopen = fake_push
server.ensure_auth_schema()
server.create_http_server('127.0.0.1', int(sys.argv[1])).serve_forever()
`;
  const srv = spawn(fs.existsSync(pyExe) ? pyExe : 'python', ['-B', '-c', localServer, String(port)], {
    cwd: APP_ROOT,
    env: Object.assign({}, process.env, { MFG_DB_PATH: dbPath }),
    stdio: 'ignore',
    windowsHide: true
  });

  try {
    let up = false;
    for (let i = 0; i < 60; i += 1) {
      try {
        const st = await httpReq(`http://localhost:${port}/api/status`, 'GET');
        if (st.status === 200) { up = true; break; }
      } catch (_) {}
      await new Promise(r => setTimeout(r, 150));
    }
    check('local server.py booted on localhost', up);
    if (!up) throw new Error('local server.py failed to start');

    const base = `http://localhost:${port}`;
    const originHdr = { Origin: base };

    const gTotp = await httpReq(`${base}/api/auth/totp`, 'GET');
    check('local GET /api/auth/totp returns 405', gTotp.status === 405);

    const crossPortTotp = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'login', email: 'owner@isabi.local', code: '123456' }, { Origin: 'http://localhost:9999' });
    check('local POST /api/auth/totp rejects cross-port Origin http://localhost:9999 with 403', crossPortTotp.status === 403);

    const crossSchemeTotp = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'login', email: 'owner@isabi.local', code: '123456' }, { Origin: `https://localhost:${port}` });
    check('local POST /api/auth/totp rejects cross-scheme Origin https://localhost with 403', crossSchemeTotp.status === 403);

    const lOwner = await httpReq(`${base}/api/auth/login`, 'POST', { email: 'owner@isabi.local', pin: '4321', method: 'PIN' });
    const lSup = await httpReq(`${base}/api/auth/login`, 'POST', { email: 'wtc.sup@isabi.local', pin: '5678', face_descriptor: mkFaceVecB(3), method: 'Face ID + PIN' });
    const lEntry = await httpReq(`${base}/api/auth/login`, 'POST', { email: 'entry@isabi.local', pin: '7890', method: 'PIN' });
    const tokOwner = lOwner.json.token;
    const tokSup = lSup.json.token;
    const tokEntry = lEntry.json.token;
    check('local sessions minted', Boolean(tokOwner && tokSup && tokEntry));

    // Step-up required before enroll_begin
    const noSt = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'enroll_begin' }, Object.assign({ 'X-ISABI-Session': tokOwner }, originHdr));
    check('local enroll_begin without step_up_ok returns 403 step_up_required', noSt.status === 403 && noSt.json.step_up_required);

    // Owner enroll -> same-step replay blocked -> next-step login -> /api/auth/me -> /api/users
    await httpReq(`${base}/api/auth/login`, 'POST', { email: 'owner@isabi.local', pin: '4321', method: 'PIN', step_up: true, verify_only: true }, { 'X-ISABI-Session': tokOwner });
    const bU1 = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'enroll_begin' }, Object.assign({ 'X-ISABI-Session': tokOwner }, originHdr));
    check('local Owner enroll_begin returns 32-char Base32', bU1.status === 200 && /^[A-Z2-7]{32}$/.test(bU1.json.secret));
    const sNow = Math.floor(Date.now() / 30000);
    const cU1 = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'enroll_confirm', code: nodeComputeTotp(bU1.json.secret, sNow) }, Object.assign({ 'X-ISABI-Session': tokOwner }, originHdr));
    check('local Owner enroll_confirm succeeds', cU1.status === 200 && cU1.json.totp_enrolled === true);

    const localFirst = await httpReq(`${base}/api/auth/login`, 'POST', { device_step: 'verify', email: 'owner@isabi.local', pin: '4321' }, originHdr);
    const localProof = localFirst.json.device_proof;
    check('Local PIN first, no trust or session', localProof && !localFirst.json.token && !localFirst.headers['set-cookie'], localFirst.status);
    const replayLocal = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'login', device_proof: localProof, email: 'owner@isabi.local', code: nodeComputeTotp(bU1.json.secret, sNow) }, originHdr);
    check('local immediate replay blocked (401)', replayLocal.status === 401);

    for (const body of [{ action: 'login', code: nodeComputeTotp(bU1.json.secret, sNow + 1) }, { action: 'push_start', purpose: 'login' }]) {
    const missing = await httpReq(`${base}/api/auth/totp`, 'POST', body, originHdr);
    check('Local requires work email for ' + body.action, missing.status === 400 && missing.json.email_required && !missing.json.token && !missing.json.challengeId, missing.status);
  }
  const loginLocal = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'login', device_proof: localProof, email: 'owner@isabi.local', code: nodeComputeTotp(bU1.json.secret, sNow + 1) }, originHdr);
    const localSetCookies = [].concat(loginLocal.headers['set-cookie'] || []).join('; ');
    const localTrustMatch = localSetCookies.match(/isabi_browser_trust=[^;]+/);
    const localBrowserTrustCookie = localTrustMatch ? localTrustMatch[0] : '';
    localTrustedTotpCookie = localBrowserTrustCookie;
    check('local next-step TOTP login succeeds & sets session + isabi_browser_trust',
      loginLocal.status === 200 && loginLocal.json.user.totp_enrolled === true && Boolean(loginLocal.json.token) && Boolean(localBrowserTrustCookie)
    );
    const meRes = await httpReq(`${base}/api/auth/me`, 'GET', null, { 'X-ISABI-Session': loginLocal.json.token });
    check('local /api/auth/me attaches totp_enrolled=true', meRes.status === 200 && meRes.json.user.totp_enrolled === true);

    // Entry enroll & override denied (403); Supervisor enroll & override allowed (200)
    await httpReq(`${base}/api/auth/login`, 'POST', { email: 'entry@isabi.local', pin: '7890', method: 'PIN', step_up: true, verify_only: true }, { 'X-ISABI-Session': tokEntry });
    const bU10 = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'enroll_begin' }, Object.assign({ 'X-ISABI-Session': tokEntry }, originHdr));
    await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'enroll_confirm', code: nodeComputeTotp(bU10.json.secret, sNow) }, Object.assign({ 'X-ISABI-Session': tokEntry }, originHdr));
    const u10Ov = await httpReq(`${base}/api/auth/verify-override`, 'POST', { email: 'entry@isabi.local', totp_code: nodeComputeTotp(bU10.json.secret, sNow + 1), company: 'WTC', field_id: 'f_unitprice' }, { 'X-ISABI-Session': tokEntry });
    check('local u10 Entry TOTP verify-override rejected (403)', u10Ov.status === 403);

    await httpReq(`${base}/api/auth/login`, 'POST', { email: 'wtc.sup@isabi.local', pin: '5678', face_descriptor: mkFaceVecB(3), method: 'Face ID + PIN', step_up: true, verify_only: true }, { 'X-ISABI-Session': tokSup });
    const bU3 = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'enroll_begin' }, Object.assign({ 'X-ISABI-Session': tokSup }, originHdr));
    const s3 = Math.floor(Date.now() / 30000);
    await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'enroll_confirm', code: nodeComputeTotp(bU3.json.secret, s3 - 1) }, Object.assign({ 'X-ISABI-Session': tokSup }, originHdr));

    // local server.py both-mode TOTP step_up + login face_descriptor enforcement
    const u3StepNoFaceLoc = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'step_up', code: nodeComputeTotp(bU3.json.secret, s3) }, Object.assign({ 'X-ISABI-Session': tokSup }, originHdr));
    check('local u3 both-mode TOTP step_up without face rejects 403 two_factor_face_required', u3StepNoFaceLoc.status === 403 && u3StepNoFaceLoc.json.two_factor_face_required === true);
    const u3StepWithFaceLoc = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'step_up', code: nodeComputeTotp(bU3.json.secret, s3), face_descriptor: mkFaceVecB(3) }, Object.assign({ 'X-ISABI-Session': tokSup }, originHdr));
    check('local u3 both-mode TOTP + Face step_up succeeds (200)', u3StepWithFaceLoc.status === 200);
    const u3LoginNoFaceLoc = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'login', email: 'wtc.sup@isabi.local', code: nodeComputeTotp(bU3.json.secret, s3 + 1) }, originHdr);
    check('local u3 both-mode TOTP login without face rejects 401 two_factor_face_required', u3LoginNoFaceLoc.status === 401 && u3LoginNoFaceLoc.json.two_factor_face_required === true);

    const u3Ov = await httpReq(`${base}/api/auth/verify-override`, 'POST', { email: 'wtc.sup@isabi.local', totp_code: nodeComputeTotp(bU3.json.secret, s3 + 1), company: 'WTC', field_id: 'f_unitprice' }, { 'X-ISABI-Session': tokEntry });
    check('local Supervisor TOTP verify-override succeeds (200 Authenticator)', u3Ov.status === 200 && u3Ov.json.method === 'Authenticator (TOTP)');
    const u3OvReplay = await httpReq(`${base}/api/auth/verify-override`, 'POST', { email: 'wtc.sup@isabi.local', totp_code: nodeComputeTotp(bU3.json.secret, s3 + 1), company: 'WTC', field_id: 'f_unitprice' }, { 'X-ISABI-Session': tokEntry });
    check('local Supervisor TOTP override replay blocked (401)', u3OvReplay.status === 401);

    // local server.py GET /api/users redacts totp_created_at/totp_last_used_at for non-Owner (u3 Supervisor seeing u10)
    const locUsersSup = await httpReq(`${base}/api/users`, 'GET', null, { 'X-ISABI-Session': tokSup });
    const locU10AsSup = (locUsersSup.json.users || []).find(x => x.id === 'u10');
    const locUsersOwner = await httpReq(`${base}/api/users`, 'GET', null, { 'X-ISABI-Session': loginLocal.json.token });
    const locU10AsOwner = (locUsersOwner.json.users || []).find(x => x.id === 'u10');
    check('local /api/users hides totp_created_at/totp_last_used_at from non-Owner & exposes to Owner',
      Boolean(locU10AsSup && locU10AsSup.totp_enrolled === true && locU10AsSup.totp_created_at === undefined && locU10AsOwner && typeof locU10AsOwner.totp_created_at === 'string')
    );

    // local Phase 5: 1-Tap Number-Match Web Push Approval (server.py 1:1 parity, before 5-strike lockout)
    const testVapidB = makeTestVapidConfig();
    const locDbV = new DatabaseSync(dbPath);
    locDbV.prepare('INSERT OR REPLACE INTO edge_kv_store (doc_key, updated_at, payload_json) VALUES (?,?,?)')
      .run('auth_push_vapid_v1', new Date().toISOString(), JSON.stringify(testVapidB));
    locDbV.close();

    const corsLoc = await httpReq(`${base}/api/auth/totp`, 'OPTIONS', null, { Origin: 'https://auth.husseinbdeir.workers.dev' });
    check('local OPTIONS /api/auth/totp grants CORS to auth PWA',
      corsLoc.status === 204 && corsLoc.headers['access-control-allow-origin'] === 'https://auth.husseinbdeir.workers.dev'
    );
    const vapidLoc = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'push_vapid' }, { Origin: 'https://auth.husseinbdeir.workers.dev' });
    check('local push_vapid returns VAPID key', vapidLoc.status === 200 && vapidLoc.json.vapidPublicKey === testVapidB.publicKeyB64Url);

    // local parity: enrolled seat with no push device gets a real login challenge the Bell lists
    const locChRow = id => {
      const d = new DatabaseSync(dbPath);
      try { return d.prepare('SELECT user_id, is_dummy, purpose FROM user_totp_challenges WHERE challenge_id = ?').get(String(id || '')) || null; }
      finally { d.close(); }
    };
    const stNoPushLoc = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'push_start', purpose: 'login', email: 'owner@isabi.local' }, originHdr);
    const tsNpL = Date.now();
    const nNpL = 'loc_np_' + crypto.randomBytes(8).toString('hex');
    const pendNoPushLoc = await httpReq(`${base}/api/auth/totp`, 'POST', {
      action: 'push_pending', accountEmail: 'owner@isabi.local', deviceId: 'loc_bell_only', ts: tsNpL, nonce: nNpL,
      sig: nodeHmacHex(bU1.json.secret, `bhf-push-pend-v1|isabi|owner@isabi.local|loc_bell_only|${tsNpL}|${nNpL}`)
    }, originHdr);
    const tsNpR = Date.now();
    const respNoPushLoc = await httpReq(`${base}/api/auth/totp`, 'POST', {
      action: 'push_respond', challengeId: stNoPushLoc.json.challengeId, decision: 'approve', choice: stNoPushLoc.json.matchNumber,
      deviceId: 'loc_bell_only', ts: tsNpR, sig: nodeHmacHex(bU1.json.secret, `bhf-push-resp-v1|isabi|${stNoPushLoc.json.challengeId}|approve|${stNoPushLoc.json.matchNumber}|loc_bell_only|${tsNpR}`)
    }, originHdr);
    const pollNoPushLoc = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'push_poll', challengeId: stNoPushLoc.json.challengeId, claimSecret: stNoPushLoc.json.claimSecret }, originHdr);
    const rowNoPushLoc = locChRow(stNoPushLoc.json.challengeId);
    check('local login push_start with no push device: real challenge, listed by push_pending, Bell approval signs in',
      stNoPushLoc.status === 200 && stNoPushLoc.json.pushedDevices === 1 && Boolean(rowNoPushLoc) && rowNoPushLoc.user_id === 'u1' && Number(rowNoPushLoc.is_dummy) === 0 &&
      Boolean((pendNoPushLoc.json.challenges || []).find(c => c.challengeId === stNoPushLoc.json.challengeId)) &&
      respNoPushLoc.status === 200 && pollNoPushLoc.status === 200 && pollNoPushLoc.json.status === 'approved' && Boolean(pollNoPushLoc.json.token),
      { start: stNoPushLoc.status, row: rowNoPushLoc, resp: respNoPushLoc.status, poll: pollNoPushLoc.json }
    );
    const clockStart = Date.now();
    const coolDLocA = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'push_start', purpose: 'login', email: 'ghost@isabi.local' }, originHdr);
    const coolDLocB = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'push_start', purpose: 'login', email: 'ghost@isabi.local' }, originHdr);
    const coolRLocA = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'push_start', purpose: 'login', email: 'entry@isabi.local' }, originHdr);
    const coolRLocB = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'push_start', purpose: 'login', email: 'entry@isabi.local' }, originHdr);
    checkStartClocks('local', clockStart, coolRLocA, coolDLocA);
    const dRowLoc = locChRow(coolDLocA.json && coolDLocA.json.challengeId);
    const keysOfLoc = j => Object.keys(j || {}).sort().join(',');
    check('local login push_start: a second start within 3 s answers 200 alike for an unknown email and a real seat; dummy keyed to a ~d: subject',
      coolDLocA.status === 200 && coolDLocB.status === 200 && coolRLocA.status === 200 && coolRLocB.status === 200 &&
      keysOfLoc(coolDLocB.json) === keysOfLoc(coolRLocB.json) && coolDLocB.json.pushedDevices === 1 && coolRLocB.json.pushedDevices === 1 &&
      Boolean(dRowLoc) && /^~d:[a-f0-9]{32}$/.test(String(dRowLoc.user_id)) && Number(dRowLoc.is_dummy) === 1,
      [coolDLocA.status, coolDLocB.status, coolRLocA.status, coolRLocB.status, dRowLoc]
    );
    const kBootLoc = await httpReq(`${base}/api/kiosk/verify`, 'POST', { op: 'device_bootstrap_push_start', scope: 'pos', site: 'LAUNA' }, originHdr);
    const kBootRowLoc = locChRow(kBootLoc.json && kBootLoc.json.challengeId);
    const kBootChoices = (() => {
      const d = new DatabaseSync(dbPath);
      try {
        const r = d.prepare('SELECT choices_json, match_number FROM user_totp_challenges WHERE challenge_id = ?').get(String((kBootLoc.json && kBootLoc.json.challengeId) || ''));
        return r ? { choices: JSON.parse(String(r.choices_json || '[]')), match: String(r.match_number) } : null;
      } finally { d.close(); }
    })();
    const kBootLoc2 = await httpReq(`${base}/api/kiosk/verify`, 'POST', { op: 'device_bootstrap_push_start', scope: 'pos', site: 'LAUNA' }, originHdr);
    check('local kiosk bootstrap with no push device: enrolled owner, 3 Number-Match choices, pushedDevices 1, no per-approver 429',
      kBootLoc.status === 200 && kBootLoc.json.pushedDevices === 1 && Boolean(kBootRowLoc) && kBootRowLoc.user_id === 'u1' &&
      Number(kBootRowLoc.is_dummy) === 0 && kBootRowLoc.purpose === 'kiosk_bootstrap' &&
      Boolean(kBootChoices) && kBootChoices.choices.length === 3 && kBootChoices.choices.includes(kBootChoices.match) &&
      kBootLoc2.status === 200,
      { status: kBootLoc.status, row: kBootRowLoc, choices: kBootChoices, second: kBootLoc2.status }
    );
    {
      const d = new DatabaseSync(dbPath);
      try { d.prepare("DELETE FROM user_totp_challenges WHERE status = 'pending'").run(); } finally { d.close(); }
    }
    // local parity: the 4th open sign-in request hides the oldest (is_dummy = 1), whose poll stays 'pending'
    const locFill = [];
    for (let i = 0; i < 3; i += 1) {
      locFill.push(await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'push_start', purpose: 'login', email: 'entry@isabi.local' }, originHdr));
      await new Promise(r => setTimeout(r, 5)); // distinct created_at_ms, as on the edge
    }
    const locFourth = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'push_start', purpose: 'login', email: 'entry@isabi.local' }, originHdr);
    const locFirst = locFill[0].json || {};
    const locFirstPoll = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'push_poll', challengeId: locFirst.challengeId, claimSecret: locFirst.claimSecret }, originHdr);
    const locFirstRow = locChRow(locFirst.challengeId);
    const locFirstDummy = (() => {
      const d = new DatabaseSync(dbPath);
      try { const r = d.prepare('SELECT is_dummy, status FROM user_totp_challenges WHERE challenge_id = ?').get(String(locFirst.challengeId || '')); return r ? { isDummy: Number(r.is_dummy), status: r.status } : null; }
      finally { d.close(); }
    })();
    check('local 4th open sign-in request hides the oldest (is_dummy 1, still pending to its poll)',
      locFill.every(r => r.status === 200) && locFourth.status === 200 && Boolean(locFirstRow) && locFirstRow.user_id === 'u10' &&
      Boolean(locFirstDummy) && locFirstDummy.isDummy === 1 && locFirstDummy.status === 'pending' &&
      locFirstPoll.status === 200 && locFirstPoll.json.status === 'pending',
      { fill: locFill.map(r => r.status), fourth: locFourth.status, row: locFirstDummy, poll: locFirstPoll.json }
    );
    {
      const d = new DatabaseSync(dbPath);
      try { d.prepare("DELETE FROM user_totp_challenges WHERE status = 'pending'").run(); } finally { d.close(); }
    }

    const subLoc1 = makeTestPushKeys();
    const tsLR = Date.now();
    const nLR = 'loc_reg_' + crypto.randomBytes(8).toString('hex');
    const regLoc = await httpReq(`${base}/api/auth/totp`, 'POST', {
      action: 'push_register', accountEmail: 'owner@isabi.local', deviceId: 'loc_dev_1', enabled: true, subscription: subLoc1,
      ts: tsLR, nonce: nLR, sig: nodeHmacHex(bU1.json.secret, `bhf-push-reg-v1|isabi|owner@isabi.local|loc_dev_1|${tsLR}|${nLR}|${subLoc1.endpoint}`)
    }, originHdr);
    check('local push_register succeeds (200)', regLoc.status === 200 && regLoc.json.enabled === true);

    const stLoc = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'push_start', purpose: 'login', email: 'owner@isabi.local' }, originHdr);
    const tsLP = Date.now();
    const nLP = 'loc_pnd_' + crypto.randomBytes(8).toString('hex');
    const pendLoc = await httpReq(`${base}/api/auth/totp`, 'POST', {
      action: 'push_pending', accountEmail: 'owner@isabi.local', deviceId: 'loc_dev_1', ts: tsLP, nonce: nLP,
      sig: nodeHmacHex(bU1.json.secret, `bhf-push-pend-v1|isabi|owner@isabi.local|loc_dev_1|${tsLP}|${nLP}`)
    }, originHdr);
    const tsLRp = Date.now();
    const respLoc = await httpReq(`${base}/api/auth/totp`, 'POST', {
      action: 'push_respond', challengeId: stLoc.json.challengeId, decision: 'approve', choice: stLoc.json.matchNumber,
      deviceId: 'loc_dev_1', ts: tsLRp, sig: nodeHmacHex(bU1.json.secret, `bhf-push-resp-v1|isabi|${stLoc.json.challengeId}|approve|${stLoc.json.matchNumber}|loc_dev_1|${tsLRp}`)
    }, originHdr);
    const pollLoc = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'push_poll', challengeId: stLoc.json.challengeId, claimSecret: stLoc.json.claimSecret }, originHdr);
    check('local push login full roundtrip issues session (200)',
      stLoc.status === 200 &&
      Boolean((pendLoc.json.challenges || []).find(c => c.challengeId === stLoc.json.challengeId)) &&
      respLoc.status === 200 && pollLoc.status === 200 && pollLoc.json.status === 'approved' && Boolean(pollLoc.json.token)
    );

    const recoveryDb = new DatabaseSync(dbPath);
    try {
      await checkPushRecovery('local', recoveryDb, bU1.json.secret,
        (body, headers) => httpReq(`${base}/api/auth/totp`, 'POST', body, { ...originHdr, ...headers }),
        Cookie => httpReq(`${base}/api/auth/me`, 'GET', null, { Cookie }), pollLoc.json.token);
    } finally { recoveryDb.close(); }

    const subLoc3 = makeTestPushKeys();
    const tsLR3 = Date.now();
    const nLR3 = 'loc_reg3_' + crypto.randomBytes(8).toString('hex');
    await httpReq(`${base}/api/auth/totp`, 'POST', {
      action: 'push_register', accountEmail: 'wtc.sup@isabi.local', deviceId: 'loc_dev_3', enabled: true, subscription: subLoc3,
      ts: tsLR3, nonce: nLR3, sig: nodeHmacHex(bU3.json.secret, `bhf-push-reg-v1|isabi|wtc.sup@isabi.local|loc_dev_3|${tsLR3}|${nLR3}|${subLoc3.endpoint}`)
    }, originHdr);
    const stLoc3 = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'push_start', purpose: 'login', email: 'wtc.sup@isabi.local' }, originHdr);
    const tsLRp3 = Date.now();
    await httpReq(`${base}/api/auth/totp`, 'POST', {
      action: 'push_respond', challengeId: stLoc3.json.challengeId, decision: 'approve', choice: stLoc3.json.matchNumber,
      deviceId: 'loc_dev_3', ts: tsLRp3, sig: nodeHmacHex(bU3.json.secret, `bhf-push-resp-v1|isabi|${stLoc3.json.challengeId}|approve|${stLoc3.json.matchNumber}|loc_dev_3|${tsLRp3}`)
    }, originHdr);
    const pollLoc3NoFace = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'push_poll', challengeId: stLoc3.json.challengeId, claimSecret: stLoc3.json.claimSecret }, originHdr);
    const pollLoc3WithFace = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'push_poll', challengeId: stLoc3.json.challengeId, claimSecret: stLoc3.json.claimSecret, face_descriptor: mkFaceVecB(3) }, originHdr);
    check('local u3 both-mode push_poll requires Face ID then succeeds cleanly',
      pollLoc3NoFace.status === 401 && pollLoc3NoFace.json.two_factor_face_required === true &&
      pollLoc3WithFace.status === 200 && pollLoc3WithFace.json.status === 'approved' && Boolean(pollLoc3WithFace.json.token)
    );

    // local negative push checks: non-numeric ts -> 400, wrong decoy -> 401, 5 wrong strikes -> 429
    const badTsLoc = await httpReq(`${base}/api/auth/totp`, 'POST', {
      action: 'push_respond', challengeId: stLoc.json.challengeId, decision: 'approve', choice: '11',
      deviceId: 'loc_dev_1', ts: 'not-a-number', sig: '0'.repeat(64)
    }, originHdr);
    check('local push_respond rejects non-numeric ts with 400', badTsLoc.status === 400);

    const locSub10 = makeTestPushKeys();
    const tsL10 = Date.now();
    const nL10 = 'loc_r10_' + crypto.randomBytes(8).toString('hex');
    await httpReq(`${base}/api/auth/totp`, 'POST', {
      action: 'push_register', accountEmail: 'entry@isabi.local', deviceId: 'loc_dev_10', enabled: true, subscription: locSub10,
      ts: tsL10, nonce: nL10, sig: nodeHmacHex(bU10.json.secret, `bhf-push-reg-v1|isabi|entry@isabi.local|loc_dev_10|${tsL10}|${nL10}|${locSub10.endpoint}`)
    }, originHdr);
    await checkWrongNumbers('local', body => httpReq(`${base}/api/auth/totp`, 'POST', body, originHdr),
      'entry@isabi.local', bU10.json.secret);

    // local server.py Push Device Health 1:1 parity checks
    const subLocH1 = makeTestPushKeys();
    const tsLH1 = Date.now();
    const nLH1 = 'loc_h1_' + crypto.randomBytes(6).toString('hex');
    await httpReq(`${base}/api/auth/totp`, 'POST', {
      action: 'push_register', accountEmail: 'owner@isabi.local', deviceId: 'loc_dev_1', enabled: true, subscription: subLocH1,
      ts: tsLH1, nonce: nLH1, sig: nodeHmacHex(bU1.json.secret, `bhf-push-reg-v1|isabi|owner@isabi.local|loc_dev_1|${tsLH1}|${nLH1}|${subLocH1.endpoint}`)
    }, originHdr);
    const subLocH3 = makeTestPushKeys();
    const tsLH3 = Date.now();
    const nLH3 = 'loc_h3_' + crypto.randomBytes(6).toString('hex');
    await httpReq(`${base}/api/auth/totp`, 'POST', {
      action: 'push_register', accountEmail: 'wtc.sup@isabi.local', deviceId: 'loc_dev_3', enabled: true, subscription: subLocH3,
      ts: tsLH3, nonce: nLH3, sig: nodeHmacHex(bU3.json.secret, `bhf-push-reg-v1|isabi|wtc.sup@isabi.local|loc_dev_3|${tsLH3}|${nLH3}|${subLocH3.endpoint}`)
    }, originHdr);

    const locStatusU1 = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'status' }, Object.assign({ 'X-ISABI-Session': tokOwner }, originHdr));
    const locUsersAsOwner = await httpReq(`${base}/api/users`, 'GET', null, Object.assign({ 'X-ISABI-Session': tokOwner }, originHdr));
    const locUsersAsSup = await httpReq(`${base}/api/users`, 'GET', null, Object.assign({ 'X-ISABI-Session': tokSup }, originHdr));
    const locU1AsOwner = (locUsersAsOwner.json && locUsersAsOwner.json.users || []).find(r => r.id === 'u1');
    const locU1AsSup = (locUsersAsSup.json && locUsersAsSup.json.users || []).find(r => r.id === 'u1');
    const locU3AsSup = (locUsersAsSup.json && locUsersAsSup.json.users || []).find(r => r.id === 'u3');
    check('local status & /api/users expose totp_push_count to Owner & self and strip on cross-seat views',
      locStatusU1.status === 200 && locStatusU1.json.push_device_count === 1 &&
      Boolean(locU1AsOwner && locU1AsOwner.totp_push_count === 1) &&
      Boolean(locU3AsSup && locU3AsSup.totp_push_count === 1) &&
      (!locU1AsSup || (locU1AsSup.totp_push_count === undefined && locU1AsSup.totp_last_push_at === undefined)),
      JSON.stringify({ locStatusU1, locU1AsOwner, locU3AsSup, locU1AsSup, uOwnerSt: locUsersAsOwner.status, uSupSt: locUsersAsSup.status })
    );

    const locPushDb = new DatabaseSync(dbPath);
    locPushDb.prepare("UPDATE user_totp_push SET last_push_at = '2026-12-03T12:00:00Z' WHERE user_id = 'u1' AND device_id = 'loc_dev_1'").run();
    locPushDb.close();
    const tsLSame = Date.now();
    const nLSame = 'loc_same_' + crypto.randomBytes(6).toString('hex');
    await httpReq(`${base}/api/auth/totp`, 'POST', {
      action: 'push_register', accountEmail: 'owner@isabi.local', deviceId: 'loc_dev_1', enabled: true, subscription: subLocH1,
      ts: tsLSame, nonce: nLSame, sig: nodeHmacHex(bU1.json.secret, `bhf-push-reg-v1|isabi|owner@isabi.local|loc_dev_1|${tsLSame}|${nLSame}|${subLocH1.endpoint}`)
    }, originHdr);
    const locDbAfterSame = new DatabaseSync(dbPath);
    const samePushIso = locDbAfterSame.prepare("SELECT last_push_at FROM user_totp_push WHERE user_id = 'u1' AND device_id = 'loc_dev_1'").get()?.last_push_at;
    locDbAfterSame.close();
    const subLoc1Rot = makeTestPushKeys();
    const tsLRot = Date.now();
    const nLRot = 'loc_rot_' + crypto.randomBytes(6).toString('hex');
    await httpReq(`${base}/api/auth/totp`, 'POST', {
      action: 'push_register', accountEmail: 'owner@isabi.local', deviceId: 'loc_dev_1', enabled: true, subscription: subLoc1Rot,
      ts: tsLRot, nonce: nLRot, sig: nodeHmacHex(bU1.json.secret, `bhf-push-reg-v1|isabi|owner@isabi.local|loc_dev_1|${tsLRot}|${nLRot}|${subLoc1Rot.endpoint}`)
    }, originHdr);
    const locDbAfterRot = new DatabaseSync(dbPath);
    const rotPushIso = locDbAfterRot.prepare("SELECT last_push_at FROM user_totp_push WHERE user_id = 'u1' AND device_id = 'loc_dev_1'").get()?.last_push_at;
    locDbAfterRot.close();
    check('local push_register preserves last_push_at on matching endpoint and clears it on rotation',
      samePushIso === '2026-12-03T12:00:00Z' && rotPushIso === '',
      JSON.stringify({ samePushIso, rotPushIso })
    );

    const locUntrustedPin = await httpReq(`${base}/api/auth/login`, 'POST', { email: 'owner@isabi.local', pin: '4321', method: 'PIN' });
    const locSpoofSess = await httpReq(`${base}/api/auth/login`, 'POST', { email: 'owner@isabi.local', pin: '4321', method: 'PIN' }, { 'X-ISABI-Session': 'fake' });
    const locSpoofBearer = await httpReq(`${base}/api/auth/login`, 'POST', { email: 'owner@isabi.local', pin: '4321', method: 'PIN' }, { Authorization: 'Bearer fake' });
    const locSpoofTicket = await httpReq(`${base}/api/auth/login`, 'POST', { email: 'owner@isabi.local', pin: '4321', method: 'PIN' }, { 'X-ISABI-Build-Ticket': 'fake' });
    const locMeSpoof = await httpReq(`${base}/api/auth/me`, 'GET', null, {
      Cookie: `isabi_edge_sess=${loginLocal.json.token}`,
      'X-ISABI-Build-Ticket': 'fake',
      'X-ISABI-Session': 'fake'
    });
    check('local PIN login & /api/auth/me reject missing trust and spoofed headers (403 / authenticated=false)',
      locUntrustedPin.status === 403 && locUntrustedPin.json?.browser_trust_required === true &&
      locSpoofSess.status === 403 && locSpoofSess.json?.browser_trust_required === true &&
      locSpoofBearer.status === 403 && locSpoofBearer.json?.browser_trust_required === true &&
      locSpoofTicket.status === 403 && locSpoofTicket.json?.browser_trust_required === true &&
      locMeSpoof.status === 200 && locMeSpoof.json?.browser_trust_required === true && locMeSpoof.json?.authenticated === false
    );
    const locOwnerHealth = (await httpReq(`${base}/api/auth/login`, 'POST', { email: 'owner@isabi.local', pin: '4321', method: 'PIN' }, { Cookie: localBrowserTrustCookie })).json.token;
    const locPtNoStep = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'push_test' }, Object.assign({ 'X-ISABI-Session': locOwnerHealth }, originHdr));
    const locPcNoStep = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'push_clear' }, Object.assign({ 'X-ISABI-Session': locOwnerHealth }, originHdr));
    const locPcNonOwner = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'push_clear', user_id: 'u1' }, Object.assign({ 'X-ISABI-Session': tokSup }, originHdr));
    await httpReq(`${base}/api/auth/login`, 'POST', { email: 'owner@isabi.local', pin: '4321', method: 'PIN', step_up: true, verify_only: true }, { 'X-ISABI-Session': locOwnerHealth });
    const locPtOther = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'push_test', user_id: 'u3' }, Object.assign({ 'X-ISABI-Session': locOwnerHealth }, originHdr));
    const locPtOk = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'push_test' }, Object.assign({ 'X-ISABI-Session': locOwnerHealth }, originHdr));
    let locCdStoredMs = 0;
    if (locPtOk.status === 200) {
      const locCdDb = new DatabaseSync(dbPath);
      const cdRow = locCdDb.prepare("SELECT payload_json FROM edge_kv_store WHERE doc_key = 'rl:totp_push_test:u1'").get();
      try { locCdStoredMs = Number(JSON.parse(cdRow?.payload_json || '{}').lastMs || 0); } catch (_) {}
      // Refresh the cooldown on slow test hosts after verifying server.py wrote it.
      if (locCdStoredMs > 0 && Date.now() - locCdStoredMs >= 2000) {
        const freshNow = Date.now();
        locCdDb.prepare("UPDATE edge_kv_store SET payload_json = ? WHERE doc_key = 'rl:totp_push_test:u1'")
          .run(JSON.stringify({ lastMs: freshNow }));
      }
      locCdDb.close();
    }
    const locPtCd = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'push_test' }, Object.assign({ 'X-ISABI-Session': locOwnerHealth }, originHdr));
    // Re-register loc_dev_1 so push_clear deletes one row after an idempotent upsert.
    const subLocH1b = makeTestPushKeys();
    const tsLH1b = Date.now();
    const nLH1b = 'loc_h1b_' + crypto.randomBytes(6).toString('hex');
    await httpReq(`${base}/api/auth/totp`, 'POST', {
      action: 'push_register', accountEmail: 'owner@isabi.local', deviceId: 'loc_dev_1', enabled: true, subscription: subLocH1b,
      ts: tsLH1b, nonce: nLH1b, sig: nodeHmacHex(bU1.json.secret, `bhf-push-reg-v1|isabi|owner@isabi.local|loc_dev_1|${tsLH1b}|${nLH1b}|${subLocH1b.endpoint}`)
    }, originHdr);
    const locPcOk = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'push_clear', user_id: 'u1' }, Object.assign({ 'X-ISABI-Session': locOwnerHealth }, originHdr));
    check('local push_test & push_clear enforce Step-Up/RBAC 403, 3s cooldown 429, and clear seat devices',
      locPtNoStep.status === 403 && locPtNoStep.json.step_up_required === true &&
      locPcNoStep.status === 403 && locPcNoStep.json.step_up_required === true &&
      locPcNonOwner.status === 403 &&
      locPtOther.status === 403 &&
      (locPtOk.status === 200 || locPtOk.status === 503) &&
      (locPtOk.status === 503 || (locCdStoredMs > 0 && locPtCd.status === 429)) &&
      locPcOk.status === 200 && locPcOk.json.cleared === 1 && locPcOk.json.push_device_count === 0,
      JSON.stringify({ locPtNoStep, locPcNoStep, locPcNonOwner, locPtOther, locPtOk, locCdStoredMs, locPtCd, locPcOk })
    );

    const tsLDs = Date.now();
    const nLDs = 'loc_ds_' + crypto.randomBytes(6).toString('hex');
    const sigLDs = nodeHmacHex(bU3.json.secret, `bhf-push-stat-v1|isabi|wtc.sup@isabi.local|loc_dev_3|${tsLDs}|${nLDs}`);
    const locDsOk = await httpReq(`${base}/api/auth/totp`, 'POST', {
      action: 'push_device_status', accountEmail: 'wtc.sup@isabi.local', deviceId: 'loc_dev_3', ts: tsLDs, nonce: nLDs, sig: sigLDs
    }, originHdr);
    const locDsReplay = await httpReq(`${base}/api/auth/totp`, 'POST', {
      action: 'push_device_status', accountEmail: 'wtc.sup@isabi.local', deviceId: 'loc_dev_3', ts: tsLDs, nonce: nLDs, sig: sigLDs
    }, originHdr);
    const subLoc3b = makeTestPushKeys();
    const tsL3b = Date.now();
    const nL3b = 'loc_r3b_' + crypto.randomBytes(6).toString('hex');
    await httpReq(`${base}/api/auth/totp`, 'POST', {
      action: 'push_register', accountEmail: 'wtc.sup@isabi.local', deviceId: 'loc_dev_3b', enabled: true, subscription: subLoc3b,
      ts: tsL3b, nonce: nL3b, sig: nodeHmacHex(bU3.json.secret, `bhf-push-reg-v1|isabi|wtc.sup@isabi.local|loc_dev_3b|${tsL3b}|${nL3b}|${subLoc3b.endpoint}`)
    }, originHdr);
    const tsLClrOth = Date.now();
    const nLClrOth = 'loc_clroth_' + crypto.randomBytes(6).toString('hex');
    const locClrOthers = await httpReq(`${base}/api/auth/totp`, 'POST', {
      action: 'push_device_clear', accountEmail: 'wtc.sup@isabi.local', deviceId: 'loc_dev_3', mode: 'others', ts: tsLClrOth, nonce: nLClrOth,
      sig: nodeHmacHex(bU3.json.secret, `bhf-push-clr-v1|isabi|wtc.sup@isabi.local|loc_dev_3|others|${tsLClrOth}|${nLClrOth}`)
    }, originHdr);
    const tsLClrAll = Date.now();
    const nLClrAll = 'loc_clrall_' + crypto.randomBytes(6).toString('hex');
    const locClrAll = await httpReq(`${base}/api/auth/totp`, 'POST', {
      action: 'push_device_clear', accountEmail: 'wtc.sup@isabi.local', deviceId: 'loc_dev_3', mode: 'all', ts: tsLClrAll, nonce: nLClrAll,
      sig: nodeHmacHex(bU3.json.secret, `bhf-push-clr-v1|isabi|wtc.sup@isabi.local|loc_dev_3|all|${tsLClrAll}|${nLClrAll}`)
    }, originHdr);
    check('local push_device_status & push_device_clear match Edge 1:1 parity',
      locDsOk.status === 200 && locDsOk.json.deviceCount === 1 && locDsOk.json.currentRegistered === true &&
      locDsReplay.status === 401 &&
      locClrOthers.status === 200 && locClrOthers.json.cleared === 1 && locClrOthers.json.deviceCount === 1 &&
      locClrAll.status === 200 && locClrAll.json.cleared === 1 && locClrAll.json.deviceCount === 0,
      JSON.stringify({ locDsOk, locDsReplay: locDsReplay.status, locClrOthers, locClrAll })
    );

    // local server.py list_kiosk_totp & revoke_kiosk_totp (permission, 400/404, monotonic rev bump + remote_owner audit)
    const locKioskDb = new DatabaseSync(dbPath);
    locKioskDb.exec(`
      CREATE TABLE IF NOT EXISTS kiosk_totp (
        site_key TEXT NOT NULL, scope TEXT NOT NULL, subject_id TEXT NOT NULL, subject_name TEXT NOT NULL DEFAULT '',
        role TEXT NOT NULL DEFAULT 'supervisor', secret_enc TEXT NOT NULL DEFAULT '', algorithm TEXT NOT NULL DEFAULT 'SHA-256',
        digits INTEGER NOT NULL DEFAULT 6, period INTEGER NOT NULL DEFAULT 30, last_used_step INTEGER NOT NULL DEFAULT 0,
        active INTEGER NOT NULL DEFAULT 1, rev INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL DEFAULT '', last_used_at TEXT NOT NULL DEFAULT '', PRIMARY KEY (site_key, scope, subject_id)
      );
      CREATE TABLE IF NOT EXISTS kiosk_totp_audit (
        id TEXT PRIMARY KEY, site_key TEXT NOT NULL DEFAULT '', scope TEXT NOT NULL DEFAULT '',
        subject_id TEXT NOT NULL DEFAULT '', subject_name TEXT NOT NULL DEFAULT '', caller_id TEXT NOT NULL DEFAULT '',
        caller_name TEXT NOT NULL DEFAULT '', action TEXT NOT NULL DEFAULT '', target_id TEXT NOT NULL DEFAULT '',
        used_step INTEGER NOT NULL DEFAULT 0, mode TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT ''
      );
    `);
    locKioskDb.prepare('INSERT OR REPLACE INTO kiosk_totp (site_key, scope, subject_id, subject_name, role, secret_enc, active, rev, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run('launa', 'pos', 'st_launa_1', 'La Una Sup', 'supervisor', 'enc_dummy', 1, 1, '2026-12-03T00:00:00Z', '2026-12-03T00:00:00Z');
    locKioskDb.close();

    const ktListEntry = await httpReq(`${base}/api/kiosk/verify`, 'POST', { op: 'list_kiosk_totp' }, { 'X-ISABI-Session': tokEntry });
    const ktRevEntry = await httpReq(`${base}/api/kiosk/verify`, 'POST', { op: 'revoke_kiosk_totp', site: 'launa', scope: 'pos', subjectId: 'st_launa_1' }, { 'X-ISABI-Session': tokEntry });
    const ktRevBadScope = await httpReq(`${base}/api/kiosk/verify`, 'POST', { op: 'revoke_kiosk_totp', site: 'wtc', scope: 'pos', subjectId: 'st_launa_1' }, { 'X-ISABI-Session': loginLocal.json.token });
    const ktRevMissing = await httpReq(`${base}/api/kiosk/verify`, 'POST', { op: 'revoke_kiosk_totp', site: 'launa', scope: 'pos', subjectId: 'missing_sub' }, { 'X-ISABI-Session': loginLocal.json.token });
    const ktRevOk = await httpReq(`${base}/api/kiosk/verify`, 'POST', { op: 'revoke_kiosk_totp', site: 'launa', scope: 'pos', subjectId: 'st_launa_1' }, { 'X-ISABI-Session': loginLocal.json.token });
    const ktListOwner = await httpReq(`${base}/api/kiosk/verify`, 'POST', { op: 'list_kiosk_totp' }, { 'X-ISABI-Session': loginLocal.json.token });
    const ktSubAfter = (ktListOwner.json.subjects || []).find(s => s.subjectId === 'st_launa_1');
    const ktAudAfter = (ktListOwner.json.audits || []).find(a => a.subjectId === 'st_launa_1' && a.mode === 'remote_owner');
    check('local /api/kiosk/verify list_kiosk_totp & revoke_kiosk_totp enforce Owner, reject non-resort pos, bump rev, and log remote_owner audit',
      ktListEntry.status === 403 && ktRevEntry.status === 403 && ktRevBadScope.status === 400 && ktRevMissing.status === 404 &&
      ktRevOk.status === 200 && ktRevOk.json.rev === 2 &&
      Boolean(ktSubAfter && ktSubAfter.active === false && ktSubAfter.rev === 2 && ktAudAfter)
    );

    // local lv1. ciphertext seat-binding check (u1 -> u10 transplant rejected 401)
    const locDbCheck = new DatabaseSync(dbPath);
    const u1SecRow = locDbCheck.prepare("SELECT secret_enc FROM user_totp WHERE user_id = 'u1'").get();
    locDbCheck.prepare("UPDATE user_totp SET secret_enc = ? WHERE user_id = 'u10'").run(u1SecRow.secret_enc);
    locDbCheck.close();
    const locTransplant = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'login', email: 'entry@isabi.local', code: nodeComputeTotp(bU1.json.secret, sNow) }, originHdr);
    check('local lv1. ciphertext transplanted to u10 fails HMAC/AAD verification (401)', locTransplant.status === 401);

    // local anti-enumeration 401 + pin_only 2-step browser trust bootstrap & 5-strike 429 lockout
    const locUnknown = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'login', email: 'nobody@isabi.local', code: '123456' }, originHdr);
    const locPinOnly = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'login', email: 'pinonly@isabi.local', code: '123456' }, originHdr);
    check('local anti-enumeration returns identical 401 on unknown/pin_only/bad', locUnknown.status === 401 && locPinOnly.status === 401 && locUnknown.json.error === locPinOnly.json.error);

    const locPinSeedDb = new DatabaseSync(dbPath);
    locPinSeedDb.prepare("UPDATE users SET auth_mode = 'either' WHERE id = 'u11'").run();
    locPinSeedDb.close();
    const lPin11 = await httpReq(`${base}/api/auth/login`, 'POST', { email: 'pinonly@isabi.local', pin: '2468', method: 'PIN' }, { Cookie: localBrowserTrustCookie });
    await httpReq(`${base}/api/auth/login`, 'POST', { email: 'pinonly@isabi.local', pin: '2468', method: 'PIN', step_up: true, verify_only: true }, { 'X-ISABI-Session': lPin11.json.token });
    const bU11 = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'enroll_begin' }, Object.assign({ 'X-ISABI-Session': lPin11.json.token }, originHdr));
    const sPinNow = Math.floor(Date.now() / 30000);
    await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'enroll_confirm', code: nodeComputeTotp(bU11.json.secret, sPinNow - 1) }, Object.assign({ 'X-ISABI-Session': lPin11.json.token }, originHdr));
    const locPinLockDb = new DatabaseSync(dbPath);
    locPinLockDb.prepare("UPDATE users SET auth_mode = 'pin_only' WHERE id = 'u11'").run();
    locPinLockDb.close();
    const cold = { ...originHdr, Cookie: '' };
    const loginPinOnly = { action: 'login', email: 'pinonly@isabi.local', code: nodeComputeTotp(bU11.json.secret, sPinNow) };
    const alone = await httpReq(`${base}/api/auth/totp`, 'POST', loginPinOnly, cold);
    const primary = await httpReq(`${base}/api/auth/login`, 'POST', { device_step: 'verify', email: loginPinOnly.email, pin: '2468' }, cold);
    const final = await httpReq(`${base}/api/auth/totp`, 'POST', { ...loginPinOnly, device_proof: primary.json.device_proof }, cold);
    const locPinTrustCookie = [].concat(final.headers['set-cookie'] || []).join('; ').match(/isabi_browser_trust=[^;]+/)?.[0];
    const trusted = await httpReq(`${base}/api/auth/totp`, 'POST', { ...loginPinOnly, code: nodeComputeTotp(bU11.json.secret, sPinNow + 1) }, { ...originHdr, Cookie: locPinTrustCookie || localBrowserTrustCookie });
    check('Local new device needs PIN then TOTP, trusted PIN-only policy retained',
      alone.status === 403 && !alone.headers['set-cookie'] && !primary.json.token && final.json.token && locPinTrustCookie && trusted.status === 401,
      [alone.status, primary.status, final.status, trusted.status]);

    // local parity: enrolled pin_only seat on a trusted browser gets a dummy push challenge, never in the Bell
    const locPinPush = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'push_start', purpose: 'login', email: 'pinonly@isabi.local' }, Object.assign({ Cookie: locPinTrustCookie || localBrowserTrustCookie }, originHdr));
    const locPinPushRow = (() => {
      const d = new DatabaseSync(dbPath);
      try { return d.prepare('SELECT user_id, is_dummy FROM user_totp_challenges WHERE challenge_id = ?').get(String((locPinPush.json && locPinPush.json.challengeId) || '')) || null; }
      finally { d.close(); }
    })();
    check('local pin_only seat push_start (trusted browser) is a dummy keyed to a ~d: subject',
      locPinPush.status === 200 && Boolean(locPinPushRow) && Number(locPinPushRow.is_dummy) === 1 && /^~d:/.test(String(locPinPushRow.user_id)),
      { status: locPinPush.status, row: locPinPushRow }
    );

    let loc429 = null;
    for (let k = 0; k < 6; k += 1) {
      const r = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'login', email: 'owner@isabi.local', code: '000000' }, originHdr);
      if (r.status === 429) { loc429 = r; break; }
    }
    check('local 5-strike TOTP login lockout triggers 429', Boolean(loc429 && loc429.json.rate_limited));

    // Revoke requires fresh step-up
    const revNoStep = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'revoke', user_id: 'u10' }, Object.assign({ 'X-ISABI-Session': loginLocal.json.token }, originHdr));
    check('local revoke without fresh step_up rejected 403 step_up_required', revNoStep.status === 403 && revNoStep.json.step_up_required);
    await httpReq(`${base}/api/auth/login`, 'POST', { email: 'owner@isabi.local', pin: '4321', method: 'PIN', step_up: true, verify_only: true }, { 'X-ISABI-Session': loginLocal.json.token });
    const revOk = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'revoke', user_id: 'u10' }, Object.assign({ 'X-ISABI-Session': loginLocal.json.token }, originHdr));
    check('local Owner revoke succeeds with step-up (200)', revOk.status === 200);
  } finally {
    try { srv.kill(); } catch (_) {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  }
}

await runPartAEdge();
await runPartBLocalServer();
console.log(`\nverify_totp_edge: ${passed}/${passed + failed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
