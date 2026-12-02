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
  prepare(sql) { return new Stmt(this.db, sql); }
  async batch(stmts) {
    this.db.exec('BEGIN');
    try { const out = stmts.map(s => s.runSync()); this.db.exec('COMMIT'); return out; }
    catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  exec(sql) { this.db.exec(sql); }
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

  async function api(routePath, { method = 'POST', body = {}, headers = {}, baseUrl = 'https://isabisystems.com/app/api/' } = {}) {
    const h = Object.assign({ 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.19' }, headers);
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
  const replayLoginU1 = await api('auth/totp', { body: { action: 'login', email: 'owner@isabi.test', code: codeU1Step0 } });
  check('Immediate replay of enrollment code blocked (401)', replayLoginU1.status === 401);

  const nextLoginU1 = await api('auth/totp', { body: { action: 'login', email: 'owner@isabi.test', code: codeU1Step1 }, headers: { 'Sec-Fetch-Site': 'same-origin' } });
  const cookieU1 = nextLoginU1.headers.get('set-cookie') || '';
  check('Next-step TOTP login succeeds (200) & mints HttpOnly cookie + totp_enrolled',
    nextLoginU1.status === 200 &&
    nextLoginU1.json.user.totp_enrolled === true &&
    nextLoginU1.json.token === undefined &&
    /isabi_edge_sess=/.test(cookieU1)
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
  const eFaceOnlyValid = await api('auth/totp', { body: { action: 'login', email: 'bbc.sup@isabi.test', code: nodeComputeTotp(begU4.json.secret, sU3) }, headers: { 'CF-Connecting-IP': '198.51.100.81' } });
  const ePinOnlyValid = await api('auth/totp', { body: { action: 'login', email: 'pinonly@isabi.test', code: nodeComputeTotp(begU11.json.secret, sU3) }, headers: { 'CF-Connecting-IP': '198.51.100.82' } });
  check('Anti-enumeration returns identical 401 on wrong/missing/unenrolled/pin_only and 401 on valid face_only/pin_only TOTP login',
    eUnknown.status === 401 && eUnenr.status === 401 && ePinOnlyBad.status === 401 &&
    eUnknown.json.error === eUnenr.json.error && eUnenr.json.error === ePinOnlyBad.json.error &&
    eFaceOnlyValid.status === 401 && ePinOnlyValid.status === 401
  );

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

  const ownerFreshLogin = await api('auth/login', { body: { email: 'owner@isabi.test', pin: '4321', method: 'PIN' } });
  const freshOwnerTok = ownerFreshLogin.json.token;
  await api('auth/login', { body: { email: 'owner@isabi.test', pin: '4321', method: 'PIN', step_up: true, verify_only: true }, headers: { 'X-ISABI-Session': freshOwnerTok } });
  const revokeOk = await api('auth/totp', { body: { action: 'revoke', user_id: 'u10' }, headers: { 'X-ISABI-Session': freshOwnerTok } });
  check('Owner revokes u10 Authenticator with fresh Step-Up (200)', revokeOk.status === 200 && !d1.db.prepare('SELECT 1 FROM user_totp WHERE user_id = ?').get('u10'));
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
  const srv = spawn(fs.existsSync(pyExe) ? pyExe : 'python', ['server.py', String(port)], {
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

    const replayLocal = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'login', email: 'owner@isabi.local', code: nodeComputeTotp(bU1.json.secret, sNow) }, originHdr);
    check('local immediate replay blocked (401)', replayLocal.status === 401);

    const loginLocal = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'login', email: 'owner@isabi.local', code: nodeComputeTotp(bU1.json.secret, sNow + 1) }, originHdr);
    check('local next-step TOTP login succeeds & sets session', loginLocal.status === 200 && loginLocal.json.user.totp_enrolled === true && Boolean(loginLocal.json.token));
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

    // local lv1. ciphertext seat-binding check (u1 -> u10 transplant rejected 401)
    const locDbCheck = new DatabaseSync(dbPath);
    const u1SecRow = locDbCheck.prepare("SELECT secret_enc FROM user_totp WHERE user_id = 'u1'").get();
    locDbCheck.prepare("UPDATE user_totp SET secret_enc = ? WHERE user_id = 'u10'").run(u1SecRow.secret_enc);
    locDbCheck.close();
    const locTransplant = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'login', email: 'entry@isabi.local', code: nodeComputeTotp(bU1.json.secret, sNow) }, originHdr);
    check('local lv1. ciphertext transplanted to u10 fails HMAC/AAD verification (401)', locTransplant.status === 401);

    // local anti-enumeration 401 & 5-strike 429 lockout
    const locUnknown = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'login', email: 'nobody@isabi.local', code: '123456' }, originHdr);
    const locPinOnly = await httpReq(`${base}/api/auth/totp`, 'POST', { action: 'login', email: 'pinonly@isabi.local', code: '123456' }, originHdr);
    check('local anti-enumeration returns identical 401 on unknown/pin_only/bad', locUnknown.status === 401 && locPinOnly.status === 401 && locUnknown.json.error === locPinOnly.json.error);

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
