/**
 * ISABI Systems - Owner approval for employee browsers (server side).
 *
 * A company can require that each employee's browser is approved by the company's authorized Owner on the
 * Owner's paired Authenticator phone before the employee can sign in there. Off by default: with no policy
 * row enabled nothing here runs beyond one policy read per sign-in, and no table is created.
 *
 *   1. The employee signs in with their own factors (PIN, Face ID, both). On a browser with no grant for that
 *      employee and company, /auth/login answers `employee_device_required` with a short single-use ticket
 *      bound to the employee, company, seat scope and this browser's key (an HttpOnly cookie).
 *   2. `start` turns the ticket into one request (5 minutes) and sends the approver's paired phones an
 *      opaque reference only. The phone fetches the details through a signed call.
 *   3. The Owner approves by number match, or shows a fresh 6-digit device code (2 minutes, 5 wrong entries
 *      cancel the request) that the employee enters. Deny cancels.
 *   4. `complete` consumes the decision in one write and issues only the employee's session and an
 *      employee-specific browser grant. A retry after a lost answer recovers the same session.
 *
 * A grant admits one employee, one company and one browser key. The general browser trust cookie never
 * satisfies it, and a session minted through it carries the grant id (`edg`), which the router checks on
 * every protected request. Removing a device revokes the grant, its pending requests and its sessions.
 */

import {
  buildSessionCookie,
  canAccessCompany,
  canWriteWorkSchedulesSession,
  canonEntityKey,
  checkD1RateLimit,
  constantTimeEqual,
  hashClientIp,
  isOwnerOrFullGroupSession,
  isSameOriginCookieMutation,
  jsonResponse,
  parseAllowedCompanies,
  parseCookieHeader,
  resolveEdgeJwtSecret,
  signEdgeSession
} from './security.js';
import { hydrateUserRow, isDemoHeader } from './d1_store.js';
import { attachUserPasskeysMeta, hasFreshStepUpReceipt } from './webauthn.js';
import {
  attachUserTotpMeta,
  ensureTotpSchema,
  isTotpEligibleSeat,
  loadAuthPushVapid,
  verifyAuthenticatorSignedRequest
} from './totp.js';
import { sendEncryptedPush } from './web_push.js';

const ENC = new TextEncoder();

export const EMPLOYEE_DEVICE_COOKIE = 'isabi_emp_dev';
const BROWSER_KEY_RE = /^[A-Za-z0-9_-]{43}$/;
const TICKET_RE = /^[A-Za-z0-9_-]{43}$/;
const REQUEST_ID_RE = /^edr_[a-f0-9]{32}$/;
const GRANT_ID_RE = /^edg_[a-f0-9]{32}$/;
const SESSION_HANDLE_RE = /^[a-f0-9]{32}$/;

export const EMPLOYEE_DEVICE_LIMITS = Object.freeze({
  requestTtlMs: 5 * 60 * 1000,
  codeTtlMs: 2 * 60 * 1000,
  maxCodeAttempts: 5,
  maxCodeGenerations: 5,
  ticketTtlMs: 5 * 60 * 1000,
  // Upper bounds kept from the current trust model: browser trust 365 days, a session 14 days.
  grantTtlMs: 365 * 86400000,
  sessionTtlSec: 14 * 86400,
  recoveryWindowMs: 5 * 60 * 1000,
  maxOpenPerEmployee: 3
});
const LAST_SEEN_THROTTLE_MS = 10 * 60 * 1000;
const REF_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
// [max, windowSec] per account, browser and network.
const START_LIMITS = { user: [10, 600], browser: [12, 600], ip: [40, 600] };
const CODE_TRY_LIMITS = { user: [15, 900], browser: [15, 900], ip: [60, 900] };
const RESEND_LIMIT = [3, 300];
const PUSH_PER_APPROVER = [30, 600];
const DB_NOW = "CAST(ROUND((julianday('now') - 2440587.5) * 86400000) AS INTEGER)";
const OPEN = "('pending', 'approved')";

export const EMPLOYEE_PHONE_ACTIONS = new Set(['emp_pending', 'emp_respond', 'emp_devices', 'emp_rename', 'emp_remove']);

// ---- schema -------------------------------------------------------------------------------------------------
// Same definitions as migrations/0003_employee_device_approval.sql. Created on first policy save (or first use
// after one), never by a sign-in while the feature is off.
const SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS employee_device_policy (
     company_key TEXT PRIMARY KEY,
     enabled INTEGER NOT NULL DEFAULT 0,
     paused INTEGER NOT NULL DEFAULT 0,
     approver_user_id TEXT NOT NULL DEFAULT '',
     pilot_only INTEGER NOT NULL DEFAULT 0,
     pilot_user_ids TEXT NOT NULL DEFAULT '[]',
     updated_at_ms INTEGER NOT NULL DEFAULT 0,
     updated_by TEXT NOT NULL DEFAULT ''
   )`,
  `CREATE TABLE IF NOT EXISTS employee_device_tickets (
     ticket_hash TEXT PRIMARY KEY,
     user_id TEXT NOT NULL,
     company_key TEXT NOT NULL,
     browser_hash TEXT NOT NULL,
     scope_fp TEXT NOT NULL,
     method TEXT NOT NULL DEFAULT '',
     created_at_ms INTEGER NOT NULL DEFAULT 0,
     expires_at_ms INTEGER NOT NULL DEFAULT 0
   )`,
  `CREATE TABLE IF NOT EXISTS employee_device_requests (
     id TEXT PRIMARY KEY,
     ref TEXT NOT NULL,
     notify_ref TEXT NOT NULL,
     user_id TEXT NOT NULL,
     company_key TEXT NOT NULL,
     approver_user_id TEXT NOT NULL,
     browser_hash TEXT NOT NULL,
     scope_fp TEXT NOT NULL,
     credential_method TEXT NOT NULL DEFAULT '',
     label TEXT NOT NULL DEFAULT '',
     browser_name TEXT NOT NULL DEFAULT '',
     platform TEXT NOT NULL DEFAULT '',
     device_type TEXT NOT NULL DEFAULT '',
     match_number TEXT NOT NULL DEFAULT '',
     choices_json TEXT NOT NULL DEFAULT '[]',
     status TEXT NOT NULL DEFAULT 'pending',
     decision_method TEXT NOT NULL DEFAULT '',
     decided_by_device TEXT NOT NULL DEFAULT '',
     decided_at_ms INTEGER NOT NULL DEFAULT 0,
     code_hash TEXT NOT NULL DEFAULT '',
     code_gen INTEGER NOT NULL DEFAULT 0,
     code_expires_at_ms INTEGER NOT NULL DEFAULT 0,
     code_device TEXT NOT NULL DEFAULT '',
     code_attempts INTEGER NOT NULL DEFAULT 0,
     resend_count INTEGER NOT NULL DEFAULT 0,
     grant_id TEXT NOT NULL DEFAULT '',
     session_id TEXT NOT NULL DEFAULT '',
     session_expires_at_ms INTEGER NOT NULL DEFAULT 0,
     completed_at_ms INTEGER NOT NULL DEFAULT 0,
     recovery_closed_at_ms INTEGER NOT NULL DEFAULT 0,
     cancel_reason TEXT NOT NULL DEFAULT '',
     ip_hash TEXT NOT NULL DEFAULT '',
     created_at_ms INTEGER NOT NULL DEFAULT 0,
     expires_at_ms INTEGER NOT NULL DEFAULT 0
   )`,
  'CREATE INDEX IF NOT EXISTS idx_edr_browser ON employee_device_requests (browser_hash, status)',
  'CREATE INDEX IF NOT EXISTS idx_edr_approver ON employee_device_requests (approver_user_id, status, expires_at_ms)',
  'CREATE INDEX IF NOT EXISTS idx_edr_user ON employee_device_requests (user_id, status)',
  `CREATE TABLE IF NOT EXISTS employee_device_grants (
     id TEXT PRIMARY KEY,
     user_id TEXT NOT NULL,
     company_key TEXT NOT NULL,
     browser_hash TEXT NOT NULL,
     scope_fp TEXT NOT NULL DEFAULT '',
     label TEXT NOT NULL DEFAULT '',
     nickname TEXT NOT NULL DEFAULT '',
     method TEXT NOT NULL DEFAULT '',
     approver_user_id TEXT NOT NULL DEFAULT '',
     approver_device_tag TEXT NOT NULL DEFAULT '',
     request_id TEXT NOT NULL DEFAULT '',
     request_ref TEXT NOT NULL DEFAULT '',
     created_at_ms INTEGER NOT NULL DEFAULT 0,
     expires_at_ms INTEGER NOT NULL DEFAULT 0,
     last_seen_at_ms INTEGER NOT NULL DEFAULT 0,
     revoked_at_ms INTEGER NOT NULL DEFAULT 0,
     revoked_by TEXT NOT NULL DEFAULT '',
     revoke_reason TEXT NOT NULL DEFAULT ''
   )`,
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_edg_active ON employee_device_grants (user_id, company_key, browser_hash) WHERE revoked_at_ms = 0',
  'CREATE INDEX IF NOT EXISTS idx_edg_browser ON employee_device_grants (browser_hash, revoked_at_ms)',
  `CREATE TABLE IF NOT EXISTS employee_device_sessions (
     session_id TEXT PRIMARY KEY,
     grant_id TEXT NOT NULL,
     user_id TEXT NOT NULL,
     created_at_ms INTEGER NOT NULL DEFAULT 0
   )`,
  'CREATE INDEX IF NOT EXISTS idx_eds_grant ON employee_device_sessions (grant_id)',
  `CREATE TABLE IF NOT EXISTS employee_device_audit (
     id TEXT PRIMARY KEY,
     at_ms INTEGER NOT NULL DEFAULT 0,
     event TEXT NOT NULL DEFAULT '',
     request_id TEXT NOT NULL DEFAULT '',
     request_ref TEXT NOT NULL DEFAULT '',
     grant_id TEXT NOT NULL DEFAULT '',
     user_id TEXT NOT NULL DEFAULT '',
     company_key TEXT NOT NULL DEFAULT '',
     approver_user_id TEXT NOT NULL DEFAULT '',
     actor_user_id TEXT NOT NULL DEFAULT '',
     label TEXT NOT NULL DEFAULT '',
     method TEXT NOT NULL DEFAULT '',
     decision TEXT NOT NULL DEFAULT '',
     detail TEXT NOT NULL DEFAULT '',
     ip_hash TEXT NOT NULL DEFAULT ''
   )`,
  'CREATE INDEX IF NOT EXISTS idx_eda_at ON employee_device_audit (at_ms)'
];
const _schemaDbs = new WeakSet();

export async function ensureEmployeeDeviceSchema(db) {
  if (!db || _schemaDbs.has(db)) return;
  await db.batch(SCHEMA_SQL.map(sql => db.prepare(sql)));
  // A requests table created before recovery closing existed gains the column (no-op otherwise).
  try {
    await db.prepare('ALTER TABLE employee_device_requests ADD COLUMN recovery_closed_at_ms INTEGER NOT NULL DEFAULT 0').run();
  } catch (_) {}
  _schemaDbs.add(db);
}

// ---- small helpers ------------------------------------------------------------------------------------------
function b64u(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const randomB64u = n => b64u(crypto.getRandomValues(new Uint8Array(n)));
const randomHex = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => b.toString(16).padStart(2, '0')).join('');
const toHex = buf => Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');

async function sha256Hex(text) {
  return toHex(await crypto.subtle.digest('SHA-256', ENC.encode(String(text || ''))));
}

// Keyed verifier: HMAC-SHA256 under a domain-separated key derived from the Edge signing secret. Browser keys,
// tickets and device codes are stored only this way.
async function keyedHex(env, domain, msg) {
  const secret = resolveEdgeJwtSecret(env);
  if (!secret) throw new Error('Edge signing secret is not configured');
  const key = await crypto.subtle.importKey('raw', ENC.encode(`isabi-emp-dev-v1:${domain}:${secret}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toHex(await crypto.subtle.sign('HMAC', key, ENC.encode(String(msg))));
}

function randomBelow(n) {
  const limit = Math.floor(0x100000000 / n) * n;
  const buf = new Uint32Array(1);
  let v = 0;
  do { crypto.getRandomValues(buf); v = buf[0]; } while (v >= limit);
  return v % n;
}
const generateCode = () => String(randomBelow(1000000)).padStart(6, '0');
function generateRef() {
  let out = '';
  for (let i = 0; i < 6; i += 1) out += REF_ALPHABET[randomBelow(REF_ALPHABET.length)];
  return out;
}
function generateMatch() {
  const picked = new Set();
  while (picked.size < 3) picked.add(String(10 + randomBelow(90)));
  const nums = Array.from(picked);
  return { matchNumber: nums[0], choices: [...nums].sort((a, b) => Number(a) - Number(b)) };
}

function cleanText(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f<>`|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function isHttpsRequest(request) {
  try { return new URL(request.url).protocol === 'https:'; } catch (_) { return true; }
}

function parseJsonSafe(raw, fallback) {
  if (raw && typeof raw === 'object') return raw;
  try { return JSON.parse(String(raw || '')); } catch (_) { return fallback; }
}

function isKioskSeat(row) {
  const id = String((row && row.id) || '').trim().toLowerCase();
  const email = String((row && row.email) || '').trim().toLowerCase();
  return !id || id.startsWith('kiosk_') || email.includes('@kiosk.') || email.endsWith('@terminal.isabi');
}

function seatAsSession(row) {
  return { sub: String(row.id || ''), role: row.role, companies: row.companies };
}

function isStrictOwnerRow(row) {
  return Boolean(row && /\bowner\b/i.test(String(row.role || '')));
}

// Owners, full-group seats and the two root seats are never gated: the feature is for employees.
function isPrivilegedSeat(row) {
  return isOwnerOrFullGroupSession(seatAsSession(row));
}

// ---- browser key --------------------------------------------------------------------------------------------
export function readEmployeeBrowserKey(request) {
  if (!request) return '';
  const cookies = parseCookieHeader(request.headers.get('Cookie') || '');
  const key = String(cookies[EMPLOYEE_DEVICE_COOKIE] || '').trim();
  return BROWSER_KEY_RE.test(key) ? key : '';
}

async function browserHashFor(env, key) {
  return keyedHex(env, 'browser', key);
}

function buildBrowserKeyCookie(key, isSecure) {
  const maxAge = Math.floor(EMPLOYEE_DEVICE_LIMITS.grantTtlMs / 1000);
  return `${EMPLOYEE_DEVICE_COOKIE}=${key}; Path=/app/api; Max-Age=${maxAge}; HttpOnly; SameSite=Strict${isSecure ? '; Secure' : ''}`;
}

// ---- policy & gate ------------------------------------------------------------------------------------------
// Before the first policy save the table does not exist: that, and only that, reads as "feature off". Any
// other read failure is reported so callers fail closed.
const MISSING_POLICY_TABLE_RE = /no such table:?\s*(main\.)?employee_device_policy\b/i;

async function readPolicyRows(db) {
  try {
    const rows = (await db.prepare(
      'SELECT company_key, enabled, paused, approver_user_id, pilot_only, pilot_user_ids, updated_at_ms, updated_by FROM employee_device_policy'
    ).all()).results || [];
    return { rows, error: false };
  } catch (err) {
    if (MISSING_POLICY_TABLE_RE.test(String((err && err.message) || err || ''))) return { rows: [], error: false };
    return { rows: [], error: true };
  }
}

function pilotIds(p) {
  const arr = parseJsonSafe(p && p.pilot_user_ids, []);
  return Array.isArray(arr) ? arr.map(v => String(v)) : [];
}

// An enabled policy covers a seat; in pilot mode only the seats named by their immutable id.
function policyCovers(p, userId) {
  if (!p || Number(p.enabled) !== 1) return false;
  return Number(p.pilot_only) !== 1 || pilotIds(p).includes(String(userId));
}

const GATE_UNAVAILABLE = Object.freeze({
  block: Object.freeze({
    status: 503,
    body: Object.freeze({ ok: false, code: 'employee_policy_unavailable', retry: true, error: 'Sign-in is temporarily unavailable. Try again in a minute.' })
  })
});

// The gate for one seat:
//   null       no enabled policy covers it (feature off, pilot excludes it, an Owner, a full-group or kiosk seat);
//   { block }  fail closed: the policy could not be read, or two or more gated companies cover the seat (one
//              company's approval must never open another gated company, and per-company sessions are not
//              supported, so such a seat cannot sign in until it belongs to one gated company only);
//   otherwise  the one covering company, its approver and whether approvals are paused.
export async function resolveEmployeeGate(env, row) {
  if (!env || !env.DB || !row || isKioskSeat(row) || isPrivilegedSeat(row)) return null;
  const cos = parseAllowedCompanies(row.companies);
  if (!cos.length || cos.includes('*')) return null;
  const { rows, error } = await readPolicyRows(env.DB);
  if (error) return GATE_UNAVAILABLE;
  const covering = [];
  for (const c of cos) {
    const p = rows.find(r => String(r.company_key) === c);
    if (policyCovers(p, row.id)) covering.push(p);
  }
  if (!covering.length) return null;
  if (covering.length > 1) {
    return {
      companies: covering.map(p => String(p.company_key)),
      block: {
        status: 403,
        body: {
          ok: false,
          employee_device_required: true,
          code: 'employee_device_multi_company',
          error: 'This account belongs to more than one company that requires device approval. Ask the owner to keep it in one of them.'
        }
      }
    };
  }
  const p = covering[0];
  return { companyKey: String(p.company_key), approverUserId: String(p.approver_user_id || ''), paused: Number(p.paused) === 1, block: null };
}

export function employeeGateBlockResponse(gate) {
  return jsonResponse(Object.assign({}, gate.block.body), gate.block.status);
}

// What an approval depends on in the employee's seat: identity, status, role, scope, permissions and factors.
async function seatScopeFp(row) {
  const pj = parseJsonSafe(row.payload_json, {}) || {};
  const locked = Boolean(row.locked || row.kioskLocked || pj.locked || pj.kioskLocked);
  return sha256Hex(JSON.stringify([
    'isabi-emp-scope-v1',
    String(row.id || ''),
    String(row.email || '').trim().toLowerCase(),
    String(row.status || 'Active'),
    String(row.role || ''),
    String(row.companies || ''),
    String(row.pbi_access || ''),
    String(row.statements_access || ''),
    typeof row.custom_perms === 'string' ? row.custom_perms : JSON.stringify(row.custom_perms || null),
    String(row.auth_mode || ''),
    await sha256Hex(String(row.pin_code || '')),
    String(row.face_updated_at || ''),
    locked
  ]));
}

async function loadSeat(db, userId) {
  return db.prepare('SELECT * FROM users WHERE id = ?1 LIMIT 1').bind(String(userId || '')).first();
}

async function companyNames(db) {
  const out = new Map();
  try {
    const rows = (await db.prepare('SELECT key, name FROM companies').all()).results || [];
    for (const r of rows) {
      const name = String(r.name || r.key || '').trim();
      if (!name) continue;
      out.set(canonEntityKey(r.key), name);
      out.set(canonEntityKey(r.name), name);
    }
  } catch (_) {}
  return out;
}

function companyView(names, key) {
  const k = String(key || '');
  return { key: k, name: names.get(k) || k.replace(/\b\w/g, ch => ch.toUpperCase()) };
}

// An approver: an active, non-kiosk Owner seat with access to the company and an Authenticator paired to at
// least one phone. `deviceId`, when given, must be one of that seat's registered phones.
async function approverState(db, approverId, companyKey, deviceId = '') {
  const row = approverId ? await loadSeat(db, approverId) : null;
  if (!row || !isTotpEligibleSeat(row) || !isStrictOwnerRow(row) || !canAccessCompany(seatAsSession(row), companyKey)) {
    return { ok: false, row };
  }
  await ensureTotpSchema(db);
  const totp = await db.prepare("SELECT 1 AS ok FROM user_totp WHERE user_id = ?1 AND secret_enc != '' LIMIT 1").bind(String(row.id)).first();
  if (!totp) return { ok: false, row };
  const phones = (await db.prepare('SELECT device_id, endpoint, p256dh, auth FROM user_totp_push WHERE user_id = ?1').bind(String(row.id)).all()).results || [];
  if (!phones.length) return { ok: false, row };
  if (deviceId && !phones.some(p => String(p.device_id) === String(deviceId))) return { ok: false, row };
  return { ok: true, row, phones };
}

async function deviceTag(deviceId) {
  return deviceId ? (await sha256Hex(`bhf-dev:${deviceId}`)).slice(0, 16) : '';
}

// ---- audit --------------------------------------------------------------------------------------------------
// Kept like the other audit tables (no pruning). Never holds a ticket, browser key, code, match number or face data.
async function audit(db, ev) {
  try {
    await db.prepare(
      `INSERT INTO employee_device_audit
         (id, at_ms, event, request_id, request_ref, grant_id, user_id, company_key, approver_user_id, actor_user_id, label, method, decision, detail, ip_hash)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)`
    ).bind(
      'eda_' + randomHex(16), Date.now(), String(ev.event || ''), String(ev.requestId || ''), String(ev.ref || ''),
      String(ev.grantId || ''), String(ev.userId || ''), String(ev.companyKey || ''), String(ev.approverId || ''),
      String(ev.actorId || ''), cleanText(ev.label, 80), cleanText(ev.method, 40), cleanText(ev.decision, 40),
      cleanText(ev.detail, 120), String(ev.ipHash || '')
    ).run();
  } catch (_) {}
}

function auditFromRequest(req, extra) {
  return Object.assign({
    requestId: req.id, ref: req.ref, userId: req.user_id, companyKey: req.company_key,
    approverId: req.approver_user_id, label: req.label
  }, extra || {});
}

// ---- grants (used by every sign-in path and the router) ------------------------------------------------------
export async function browserHasActiveEmployeeGrant(env, request) {
  const key = readEmployeeBrowserKey(request);
  if (!key || !env || !env.DB) return false;
  try {
    const bh = await browserHashFor(env, key);
    const row = await env.DB.prepare(
      'SELECT 1 AS ok FROM employee_device_grants WHERE browser_hash = ?1 AND revoked_at_ms = 0 AND expires_at_ms > ?2 LIMIT 1'
    ).bind(bh, Date.now()).first();
    return Boolean(row);
  } catch (_) {
    return false;
  }
}

// A grant admits exactly what was approved. It stops working (never widens) when the employee's role, scope,
// permissions, status or factors change, when the company policy no longer covers the employee as the one gated
// company, or when the approving Owner no longer holds Owner rights for that company. A fresh approval is then
// required. `seat` is the employee's current users row; `gate` its current resolveEmployeeGate result.
async function isGrantStillValid(env, grant, seat, gate, nowMs = Date.now()) {
  if (!grant || !seat || !gate || gate.block) return false;
  if (Number(grant.revoked_at_ms) !== 0 || Number(grant.expires_at_ms) <= nowMs) return false;
  if (String(grant.user_id) !== String(seat.id) || String(grant.company_key) !== gate.companyKey) return false;
  if (!isTotpEligibleSeat(seat) || !grant.scope_fp || (await seatScopeFp(seat)) !== String(grant.scope_fp)) return false;
  const approver = grant.approver_user_id ? await loadSeat(env.DB, grant.approver_user_id) : null;
  return Boolean(approver && isTotpEligibleSeat(approver) && isStrictOwnerRow(approver) &&
    canAccessCompany(seatAsSession(approver), String(grant.company_key)));
}

export async function findEmployeeGrant(env, request, seat, gate) {
  const key = readEmployeeBrowserKey(request);
  if (!key || !env || !env.DB || !seat || !gate || gate.block) return null;
  try {
    const bh = await browserHashFor(env, key);
    const grant = await env.DB.prepare(
      `SELECT * FROM employee_device_grants
       WHERE user_id = ?1 AND company_key = ?2 AND browser_hash = ?3 AND revoked_at_ms = 0 AND expires_at_ms > ?4 LIMIT 1`
    ).bind(String(seat.id), gate.companyKey, bh, Date.now()).first();
    const current = (await loadSeat(env.DB, seat.id)) || seat;
    return (await isGrantStillValid(env, grant, current, gate)) ? grant : null;
  } catch (_) {
    return null;
  }
}

export function grantSessionTtlSec(grant, nowMs = Date.now()) {
  const left = Math.floor((Number(grant.expires_at_ms || 0) - nowMs) / 1000);
  return Math.max(60, Math.min(EMPLOYEE_DEVICE_LIMITS.sessionTtlSec, left));
}

// A sign-in through an existing grant: link the session to it (so removal ends it) and note the activity.
export async function recordEmployeeGrantSession(env, grant, sessionId) {
  if (!env || !env.DB || !grant || !sessionId) return;
  const nowMs = Date.now();
  try {
    await env.DB.batch([
      env.DB.prepare('INSERT OR REPLACE INTO employee_device_sessions (session_id, grant_id, user_id, created_at_ms) VALUES (?1, ?2, ?3, ?4)')
        .bind(String(sessionId), String(grant.id), String(grant.user_id), nowMs),
      env.DB.prepare('UPDATE employee_device_grants SET last_seen_at_ms = ?1 WHERE id = ?2 AND revoked_at_ms = 0').bind(nowMs, String(grant.id))
    ]);
  } catch (_) {}
}

// Account switch: a successful sign-in on this browser cancels any other account's open request here.
export async function cancelOtherBrowserRequests(env, request, userId) {
  const key = readEmployeeBrowserKey(request);
  if (!key || !env || !env.DB) return;
  try {
    const bh = await browserHashFor(env, key);
    await env.DB.prepare(
      `UPDATE employee_device_requests SET status = 'cancelled', cancel_reason = 'account_switch'
       WHERE browser_hash = ?1 AND status IN ${OPEN} AND user_id != ?2`
    ).bind(bh, String(userId || '')).run();
  } catch (_) {}
}

// Lost-answer recovery of a completed request lasts only until the next sign-in on the same browser. Every
// session-issuing path calls this, keyed on the browser key alone (never on whatever session cookie the
// browser still holds), before it issues its session: on a shared tablet a later sign-in, by anyone, ends
// recovery of every earlier completion here for good. Other browsers and grants are untouched. Answers false
// only when the close could not be recorded, so the caller refuses the sign-in (fail closed).
const MISSING_REQUESTS_TABLE_RE = /no such table:?\s*(main\.)?employee_device_requests\b/i;

export async function closeBrowserRecovery(env, request) {
  const key = readEmployeeBrowserKey(request);
  if (!key || !env || !env.DB) return true; // no key: nothing on this browser can be recovered
  const close = async () => env.DB.prepare(
    `UPDATE employee_device_requests SET recovery_closed_at_ms = ?1
      WHERE browser_hash = ?2 AND status = 'completed' AND recovery_closed_at_ms = 0`
  ).bind(Date.now(), await browserHashFor(env, key)).run();
  try {
    await close();
    return true;
  } catch (err) {
    const msg = String((err && err.message) || err || '');
    if (MISSING_REQUESTS_TABLE_RE.test(msg)) return true; // feature never used: no completed request exists
    if (/no such column/i.test(msg)) {
      try {
        await ensureEmployeeDeviceSchema(env.DB);
        await close();
        return true;
      } catch (_) {}
    }
    return false;
  }
}

export function signInUnavailableResponse() {
  return jsonResponse({ ok: false, code: 'sign_in_unavailable', retry: true, error: 'Sign-in is temporarily unavailable. Try again in a minute.' }, 503);
}

export async function forgetEmployeeSession(env, sessionId) {
  if (!env || !env.DB || !sessionId) return;
  try {
    await env.DB.prepare('DELETE FROM employee_device_sessions WHERE session_id = ?1').bind(String(sessionId)).run();
  } catch (_) {}
}

// Router check for a session minted through a grant (`edg` claim): it is honoured only from the browser that
// holds the grant's key, and only while the grant is still valid for the employee exactly as approved.
export async function verifyEmployeeSessionGrant(request, env, session) {
  const gid = String((session && session.edg) || '');
  if (!GRANT_ID_RE.test(gid) || !env || !env.DB) return false;
  const key = readEmployeeBrowserKey(request);
  if (!key) return false;
  try {
    const bh = await browserHashFor(env, key);
    const g = await env.DB.prepare('SELECT * FROM employee_device_grants WHERE id = ?1 LIMIT 1').bind(gid).first();
    const nowMs = Date.now();
    if (!g || String(g.user_id) !== String(session.sub || '')) return false;
    if (!(await constantTimeEqual(String(g.browser_hash), bh))) return false;
    const seat = await loadSeat(env.DB, g.user_id);
    if (!seat || !(await isGrantStillValid(env, g, seat, await resolveEmployeeGate(env, seat), nowMs))) return false;
    if (nowMs - Number(g.last_seen_at_ms || 0) > LAST_SEEN_THROTTLE_MS) {
      await env.DB.prepare('UPDATE employee_device_grants SET last_seen_at_ms = ?1 WHERE id = ?2').bind(nowMs, gid).run();
    }
    return true;
  } catch (_) {
    return false;
  }
}

export async function describeEmployeeSessionGrant(env, session) {
  const gid = String((session && session.edg) || '');
  if (!GRANT_ID_RE.test(gid) || !env || !env.DB) return null;
  try {
    const g = await env.DB.prepare('SELECT id, company_key, label, nickname, created_at_ms, expires_at_ms FROM employee_device_grants WHERE id = ?1 LIMIT 1').bind(gid).first();
    if (!g) return null;
    const names = await companyNames(env.DB);
    return {
      granted: true,
      label: String(g.label || ''),
      nickname: String(g.nickname || ''),
      company: companyView(names, g.company_key),
      approvedAt: Number(g.created_at_ms || 0),
      expiresAt: Number(g.expires_at_ms || 0)
    };
  } catch (_) {
    return null;
  }
}

// ---- credential ticket (issued by /auth/login after the employee's own factors pass) ----------------------
export async function employeeDeviceRequiredResponse(env, request, row, gate, credentialMethod) {
  const names = await companyNames(env.DB);
  const base = {
    ok: false,
    employee_device_required: true,
    code: 'employee_device_required',
    employee: { name: String(row.full_name || ''), email: String(row.email || '').toLowerCase() },
    company: companyView(names, gate.companyKey),
    error: 'This browser needs approval from your company owner before you can sign in here.'
  };
  if (gate.paused) {
    return jsonResponse(Object.assign(base, { approvals_paused: true, retry: true, error: 'Device approvals are paused. Try again later.' }), 403);
  }
  let key = readEmployeeBrowserKey(request);
  const fresh = !key;
  if (fresh) key = randomB64u(32);
  let ticket = '';
  let expiresAt = 0;
  try {
    await ensureEmployeeDeviceSchema(env.DB);
    const seat = (await loadSeat(env.DB, row.id)) || row; // fresh: a PIN upgrade during this sign-in changed it
    const nowMs = Date.now();
    ticket = randomB64u(32);
    expiresAt = nowMs + EMPLOYEE_DEVICE_LIMITS.ticketTtlMs;
    await env.DB.batch([
      env.DB.prepare('DELETE FROM employee_device_tickets WHERE expires_at_ms <= ?1').bind(nowMs),
      env.DB.prepare(
        `INSERT INTO employee_device_tickets (ticket_hash, user_id, company_key, browser_hash, scope_fp, method, created_at_ms, expires_at_ms)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`
      ).bind(
        await keyedHex(env, 'ticket', ticket), String(seat.id), gate.companyKey, await browserHashFor(env, key),
        await seatScopeFp(seat), cleanText(credentialMethod, 40), nowMs, expiresAt
      )
    ]);
  } catch (_) {
    return jsonResponse(Object.assign(base, { retry: true, error: 'Device approval is unavailable right now. Try again.' }), 503);
  }
  const res = jsonResponse(Object.assign(base, { ticket, ticket_expires_at: expiresAt }), 403);
  res.headers.append('Set-Cookie', buildBrowserKeyCookie(key, isHttpsRequest(request)));
  return res;
}

export function employeeDeviceBlockedResponse() {
  return jsonResponse({
    ok: false,
    employee_device_required: true,
    code: 'employee_device_required',
    error: 'This browser needs approval from your company owner. Sign in with your Access PIN or Face ID to request it.'
  }, 403);
}

// ---- user agent label ---------------------------------------------------------------------------------------
function describeBrowser(request, body) {
  const ua = String(request.headers.get('User-Agent') || '');
  let browser = 'Browser';
  if (/Edg(e|A|iOS)?\//.test(ua)) browser = 'Edge';
  else if (/SamsungBrowser\//.test(ua)) browser = 'Samsung Internet';
  else if (/OPR\/|Opera/.test(ua)) browser = 'Opera';
  else if (/Firefox\/|FxiOS\//.test(ua)) browser = 'Firefox';
  else if (/Chrome\/|CriOS\//.test(ua)) browser = 'Chrome';
  else if (/Safari\//.test(ua) && /Version\//.test(ua)) browser = 'Safari';
  let platform = 'Device';
  if (/Android/i.test(ua)) platform = 'Android';
  else if (/iPad|iPhone|iPod/.test(ua)) platform = /iPad/.test(ua) ? 'iPadOS' : 'iOS';
  else if (/CrOS/.test(ua)) platform = 'ChromeOS';
  else if (/Windows/.test(ua)) platform = 'Windows';
  else if (/Macintosh|Mac OS X/.test(ua)) platform = 'macOS';
  else if (/Linux/.test(ua)) platform = 'Linux';
  let type = 'Desktop';
  if (/iPad/.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) type = 'Tablet';
  else if (/Mobile|iPhone|iPod/i.test(ua)) type = 'Phone';
  const hint = String((body && body.device_type) || '').trim().toLowerCase();
  if (hint === 'tablet' || hint === 'phone' || hint === 'desktop') type = hint[0].toUpperCase() + hint.slice(1);
  return { browser, platform, type };
}

// ---- push (opaque reference only) ---------------------------------------------------------------------------
async function notifyApprover(env, req, approver) {
  try {
    const rl = await checkD1RateLimit(env, `edev-push:${approver.row.id}`, PUSH_PER_APPROVER[0], PUSH_PER_APPROVER[1]);
    if (!rl.allowed) return false;
    const vapid = await loadAuthPushVapid(env.DB);
    if (!vapid) return false;
    // Exactly what the lock screen needs: no account, employee, company or request identifier. The phone
    // finds the request by `ref` through a signed emp_pending call after unlocking. Personal sign-in pushes
    // (totp.js) are unchanged.
    const payload = {
      type: 'bhf_emp_device_v1',
      ref: req.notify_ref,
      expiresAt: Number(req.expires_at_ms)
    };
    let delivered = 0;
    for (const dev of approver.phones) {
      try {
        const res = await sendEncryptedPush({ endpoint: dev.endpoint, keys: { p256dh: dev.p256dh, auth: dev.auth } }, payload, vapid, { ttl: 300, urgency: 'high' });
        if (res && res.ok) delivered += 1;
      } catch (_) {}
    }
    return delivered > 0;
  } catch (_) {
    return false;
  }
}

// ---- shared request checks ----------------------------------------------------------------------------------
function effectiveStatus(req, nowMs = Date.now()) {
  const st = String(req.status || '');
  if ((st === 'pending' || st === 'approved') && Number(req.expires_at_ms) <= nowMs) return 'expired';
  return st;
}

async function cancelRequest(db, req, reason, ipHash = '', actorId = '') {
  const res = await db.prepare(
    `UPDATE employee_device_requests SET status = 'cancelled', cancel_reason = ?1 WHERE id = ?2 AND status IN ${OPEN}`
  ).bind(String(reason), String(req.id)).run();
  if (res && res.meta && res.meta.changes === 1) {
    await audit(db, auditFromRequest(req, { event: 'request_cancelled', detail: reason, ipHash, actorId }));
  }
}

// Recheck at decision and completion time: the employee, their scope, the company policy and the approver
// must all still be what the request was made for. Any material change cancels the request.
async function recheckRequest(env, req, deviceId = '') {
  const db = env.DB;
  const employee = await loadSeat(db, req.user_id);
  if (!employee || !isTotpEligibleSeat(employee) || (await seatScopeFp(employee)) !== String(req.scope_fp)) {
    await cancelRequest(db, req, 'material_change');
    return { ok: false, code: 'material_change', status: 409, error: 'This account changed. Sign in again to request approval.' };
  }
  const gate = await resolveEmployeeGate(env, employee);
  if (gate === GATE_UNAVAILABLE) {
    return { ok: false, code: 'employee_policy_unavailable', status: 503, retry: true, error: GATE_UNAVAILABLE.block.body.error };
  }
  if (!gate || gate.block || gate.companyKey !== String(req.company_key) || gate.approverUserId !== String(req.approver_user_id)) {
    await cancelRequest(db, req, 'policy_changed');
    return { ok: false, code: 'material_change', status: 409, error: 'The approval policy changed. Sign in again to request approval.' };
  }
  if (gate.paused) {
    return { ok: false, code: 'approvals_paused', status: 423, error: 'Device approvals are paused. Try again later.' };
  }
  const approver = await approverState(db, req.approver_user_id, req.company_key, deviceId);
  if (!approver.ok) {
    await cancelRequest(db, req, 'approver_unavailable');
    return { ok: false, code: 'approver_unavailable', status: 409, retry: true, error: 'The approving owner is not available. Try again later.' };
  }
  return { ok: true, employee, approver, gate };
}

function browserRequestView(req, employee, names, nowMs = Date.now()) {
  const status = effectiveStatus(req, nowMs);
  const out = {
    id: String(req.id),
    ref: String(req.ref),
    status,
    expiresAt: Number(req.expires_at_ms),
    serverNowMs: nowMs,
    employee: employee ? { name: String(employee.full_name || ''), email: String(employee.email || '').toLowerCase() } : null,
    company: companyView(names, req.company_key),
    device: { label: String(req.label || '') },
    codeActive: Boolean(req.code_hash) && Number(req.code_expires_at_ms) > nowMs && (status === 'pending' || status === 'approved')
  };
  if (status === 'pending' || status === 'approved') out.matchNumber = String(req.match_number);
  if (status === 'cancelled') out.reason = String(req.cancel_reason || '');
  return out;
}

async function findBrowserRequest(db, browserHash, requestId) {
  if (requestId) {
    if (!REQUEST_ID_RE.test(requestId)) return null;
    return db.prepare('SELECT * FROM employee_device_requests WHERE id = ?1 AND browser_hash = ?2 LIMIT 1').bind(requestId, browserHash).first();
  }
  return db.prepare('SELECT * FROM employee_device_requests WHERE browser_hash = ?1 ORDER BY created_at_ms DESC LIMIT 1').bind(browserHash).first();
}

async function rateLimited(env, buckets, prefix, ids) {
  for (const [scope, id] of ids) {
    if (!id) continue;
    const [max, win] = buckets[scope];
    const rl = await checkD1RateLimit(env, `${prefix}-${scope}:${id}`, max, win, { failClosed: true });
    if (!rl.allowed) return true;
  }
  return false;
}

// ---- browser side: start / status / complete / cancel / resend ----------------------------------------------
async function startRequest(request, env, body, ipHash) {
  const db = env.DB;
  const key = readEmployeeBrowserKey(request);
  if (!key) return jsonResponse({ ok: false, code: 'browser_cookie_required', error: 'This browser must allow cookies for iSabi to request approval.' }, 400);
  const ticket = String((body && body.ticket) || '').trim();
  if (!TICKET_RE.test(ticket)) return jsonResponse({ ok: false, code: 'ticket_invalid', error: 'Sign in again to request approval.' }, 400);
  await ensureEmployeeDeviceSchema(db);
  const bh = await browserHashFor(env, key);
  const nowMs = Date.now();
  const ticketHash = await keyedHex(env, 'ticket', ticket);
  // This browser only, not expired. Consumed (single use) only once every check below passed, so a retry after
  // "approver unavailable" or "paused" works without typing the PIN again while the ticket lasts.
  const t = await db.prepare(
    'SELECT * FROM employee_device_tickets WHERE ticket_hash = ?1 AND browser_hash = ?2 AND expires_at_ms > ?3 LIMIT 1'
  ).bind(ticketHash, bh, nowMs).first();
  if (!t) return jsonResponse({ ok: false, code: 'ticket_invalid', error: 'Your sign-in check expired. Sign in again to request approval.' }, 401);

  if (await rateLimited(env, START_LIMITS, 'edev-start', [['user', t.user_id], ['browser', bh.slice(0, 32)], ['ip', ipHash]])) {
    return jsonResponse({ ok: false, rate_limited: true, retry: true, code: 'rate_limited', error: 'Too many approval requests. Wait a few minutes and try again.' }, 429, { 'Retry-After': '120' });
  }
  const employee = await loadSeat(db, t.user_id);
  if (!employee || !isTotpEligibleSeat(employee) || (await seatScopeFp(employee)) !== String(t.scope_fp)) {
    return jsonResponse({ ok: false, code: 'material_change', error: 'This account changed. Sign in again.' }, 409);
  }
  const gate = await resolveEmployeeGate(env, employee);
  if (gate && gate.block) return employeeGateBlockResponse(gate);
  if (!gate || gate.companyKey !== String(t.company_key)) {
    return jsonResponse({ ok: false, code: 'material_change', error: 'The approval policy changed. Sign in again.' }, 409);
  }
  if (gate.paused) return jsonResponse({ ok: false, code: 'approvals_paused', retry: true, error: 'Device approvals are paused. Try again later.' }, 423);
  const approver = await approverState(db, gate.approverUserId, gate.companyKey);
  if (!approver.ok) {
    return jsonResponse({ ok: false, code: 'approver_unavailable', retry: true, error: 'The approving owner has no paired phone right now. Try again later.' }, 409);
  }
  const open = await db.prepare(
    `SELECT COUNT(*) AS n FROM employee_device_requests WHERE user_id = ?1 AND browser_hash != ?2 AND status IN ${OPEN} AND expires_at_ms > ?3`
  ).bind(String(employee.id), bh, nowMs).first();
  if (Number((open && open.n) || 0) >= EMPLOYEE_DEVICE_LIMITS.maxOpenPerEmployee) {
    return jsonResponse({ ok: false, rate_limited: true, retry: true, code: 'too_many_open', error: 'Too many open approval requests for this account. Wait for them to expire.' }, 429, { 'Retry-After': '60' });
  }
  const consumed = await db.prepare('DELETE FROM employee_device_tickets WHERE ticket_hash = ?1 AND browser_hash = ?2 RETURNING ticket_hash')
    .bind(ticketHash, bh).first();
  if (!consumed) return jsonResponse({ ok: false, code: 'ticket_invalid', error: 'Your sign-in check expired. Sign in again to request approval.' }, 401);

  // Replacement or account switch on this browser: every earlier open request from it ends here.
  const prior = (await db.prepare(`SELECT * FROM employee_device_requests WHERE browser_hash = ?1 AND status IN ${OPEN}`).bind(bh).all()).results || [];
  for (const p of prior) await cancelRequest(db, p, String(p.user_id) === String(employee.id) ? 'replaced' : 'account_switch', ipHash);

  const ref = generateRef();
  const { matchNumber, choices } = generateMatch();
  const dev = describeBrowser(request, body);
  const req = {
    id: 'edr_' + randomHex(16),
    ref,
    notify_ref: 'edn_' + randomHex(12),
    user_id: String(employee.id),
    company_key: gate.companyKey,
    approver_user_id: gate.approverUserId,
    browser_hash: bh,
    scope_fp: String(t.scope_fp),
    credential_method: String(t.method || ''),
    label: `${dev.browser} / ${dev.platform} ${dev.type} #${ref}`,
    browser_name: dev.browser,
    platform: dev.platform,
    device_type: dev.type,
    match_number: matchNumber,
    choices_json: JSON.stringify(choices),
    status: 'pending',
    code_hash: '',
    code_expires_at_ms: 0,
    created_at_ms: nowMs,
    expires_at_ms: nowMs + EMPLOYEE_DEVICE_LIMITS.requestTtlMs
  };
  await db.prepare(
    `INSERT INTO employee_device_requests
       (id, ref, notify_ref, user_id, company_key, approver_user_id, browser_hash, scope_fp, credential_method, label,
        browser_name, platform, device_type, match_number, choices_json, status, ip_hash, created_at_ms, expires_at_ms)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, 'pending', ?16, ?17, ?18)`
  ).bind(req.id, req.ref, req.notify_ref, req.user_id, req.company_key, req.approver_user_id, req.browser_hash, req.scope_fp,
    req.credential_method, req.label, req.browser_name, req.platform, req.device_type, req.match_number, req.choices_json,
    ipHash, req.created_at_ms, req.expires_at_ms).run();
  await audit(db, auditFromRequest(req, { event: 'request_started', method: req.credential_method, ipHash }));
  if (Math.random() < 0.05) {
    try {
      await db.prepare(`DELETE FROM employee_device_requests WHERE status NOT IN ${OPEN} AND created_at_ms < ?1`).bind(nowMs - 30 * 86400000).run();
    } catch (_) {}
  }
  const notified = await notifyApprover(env, req, approver);
  const names = await companyNames(db);
  const res = jsonResponse({ ok: true, notified, request: browserRequestView(req, employee, names, nowMs) });
  res.headers.append('Set-Cookie', buildBrowserKeyCookie(key, isHttpsRequest(request)));
  return res;
}

async function requestStatus(request, env, body) {
  const key = readEmployeeBrowserKey(request);
  if (!key) return jsonResponse({ ok: true, request: null });
  await ensureEmployeeDeviceSchema(env.DB);
  const req = await findBrowserRequest(env.DB, await browserHashFor(env, key), String((body && body.id) || ''));
  if (!req) return jsonResponse({ ok: true, request: null });
  const employee = await loadSeat(env.DB, req.user_id);
  return jsonResponse({ ok: true, request: browserRequestView(req, employee, await companyNames(env.DB)) });
}

async function cancelFromBrowser(request, env, body, ipHash) {
  const key = readEmployeeBrowserKey(request);
  if (key) {
    await ensureEmployeeDeviceSchema(env.DB);
    const bh = await browserHashFor(env, key);
    const id = String((body && body.id) || '');
    const rows = (await env.DB.prepare(`SELECT * FROM employee_device_requests WHERE browser_hash = ?1 AND status IN ${OPEN}`).bind(bh).all()).results || [];
    for (const r of rows) {
      if (!id || r.id === id) await cancelRequest(env.DB, r, 'browser', ipHash);
    }
  }
  return jsonResponse({ ok: true });
}

async function resendFromBrowser(request, env, body) {
  const key = readEmployeeBrowserKey(request);
  if (!key) return jsonResponse({ ok: false, code: 'not_found', error: 'No open request on this browser.' }, 404);
  await ensureEmployeeDeviceSchema(env.DB);
  const req = await findBrowserRequest(env.DB, await browserHashFor(env, key), String((body && body.id) || ''));
  if (!req || effectiveStatus(req) !== 'pending') return jsonResponse({ ok: false, code: 'not_found', error: 'No open request on this browser.' }, 404);
  const rl = await checkD1RateLimit(env, `edev-resend:${req.id}`, RESEND_LIMIT[0], RESEND_LIMIT[1], { failClosed: true });
  if (!rl.allowed) return jsonResponse({ ok: false, rate_limited: true, code: 'rate_limited', error: 'Wait before sending the request again.' }, 429, { 'Retry-After': '60' });
  const chk = await recheckRequest(env, req);
  if (!chk.ok) return jsonResponse({ ok: false, code: chk.code, retry: Boolean(chk.retry), error: chk.error }, chk.status);
  return jsonResponse({ ok: true, notified: await notifyApprover(env, req, chk.approver) });
}

async function sessionResponse(env, request, employee, grantId, sessionId, sessionExpMs, extra) {
  const nowMs = Date.now();
  let cp = employee.custom_perms;
  if (typeof cp === 'string' && cp.trim()) {
    try { cp = JSON.parse(cp); } catch (_) { cp = null; }
  }
  const ttlSec = Math.max(60, Math.floor((Number(sessionExpMs) - nowMs) / 1000));
  let token = '';
  try {
    token = await signEdgeSession({
      sid: sessionId,
      sub: employee.id,
      email: employee.email,
      name: employee.full_name,
      role: employee.role,
      companies: employee.companies,
      pbi: employee.pbi_access || 'full',
      stmts: employee.statements_access || 'full',
      ws_write: canWriteWorkSchedulesSession({ sub: employee.id, id: employee.id, role: employee.role, companies: employee.companies, custom_perms: cp }),
      edg: grantId
    }, env, ttlSec);
  } catch (_) {
    return jsonResponse({ ok: false, error: 'Edge authentication secret is not configured.' }, 503);
  }
  // Same user shape as a personal sign-in (validated custom_perms kept, PIN and face samples redacted by
  // hydrateUserRow), except that face thumbnails are never sent on this path either.
  const userOut = hydrateUserRow(employee, true, false);
  delete userOut.face_thumbs;
  const sess = { sub: employee.id, role: employee.role, companies: employee.companies };
  await attachUserPasskeysMeta(env.DB, [userOut], sess);
  await attachUserTotpMeta(env.DB, [userOut], sess);
  const out = Object.assign({
    ok: true,
    edge: true,
    status: 'completed',
    user: userOut,
    session_id: sessionId,
    permissions: { role: String(employee.role || ''), companies: String(employee.companies || '') }
  }, extra || {});
  if (!request.headers.get('Sec-Fetch-Site')) out.token = token;
  const isHttps = isHttpsRequest(request);
  const res = jsonResponse(out, 200, { 'Set-Cookie': buildSessionCookie(token, ttlSec, isHttps) });
  const key = readEmployeeBrowserKey(request);
  if (key) res.headers.append('Set-Cookie', buildBrowserKeyCookie(key, isHttps));
  return res;
}

// The session this browser presented (already verified by the router). A completion replaces it the way a
// sign-in replaces the caller's session: only that one session, never other sessions of either account.
function callerSessionId(session) {
  const sid = String((session && session.sid) || '');
  return sid && !(session && session.build_ticket) ? sid : '';
}

function replaceCallerStatements(db, callerSid, guardSql = '', guardBinds = []) {
  const tail = guardSql ? ` AND EXISTS (${guardSql})` : '';
  const n = guardBinds.length;
  return [
    db.prepare(`DELETE FROM auth_sessions WHERE id = ?${n + 1}${tail}`).bind(...guardBinds, callerSid),
    db.prepare(`DELETE FROM edge_kv_store WHERE doc_key = ?${n + 1}${tail}`).bind(...guardBinds, `stepup_ok:${callerSid}`),
    db.prepare(`DELETE FROM employee_device_sessions WHERE session_id = ?${n + 1}${tail}`).bind(...guardBinds, callerSid)
  ];
}

async function completeRequest(request, env, body, ipHash, callerSession = null) {
  const db = env.DB;
  const callerSid = callerSessionId(callerSession);
  const key = readEmployeeBrowserKey(request);
  if (!key) return jsonResponse({ ok: false, code: 'not_found', error: 'No approval request on this browser.' }, 404);
  await ensureEmployeeDeviceSchema(db);
  const bh = await browserHashFor(env, key);
  const req = await findBrowserRequest(db, bh, String((body && body.id) || ''));
  if (!req) return jsonResponse({ ok: false, code: 'not_found', error: 'No approval request on this browser.' }, 404);
  const nowMs = Date.now();
  const names = await companyNames(db);

  // A retry after a lost answer: the same session, never a second grant, and only while the grant is still
  // valid for the employee exactly as approved (a changed role, scope, factor, policy or approver ends it).
  if (req.status === 'completed') {
    const grant = req.grant_id ? await db.prepare('SELECT * FROM employee_device_grants WHERE id = ?1 LIMIT 1').bind(req.grant_id).first() : null;
    const sessRow = req.session_id ? await db.prepare('SELECT id FROM auth_sessions WHERE id = ?1 LIMIT 1').bind(req.session_id).first() : null;
    const employee = await loadSeat(db, req.user_id);
    const valid = Boolean(grant && employee) && await isGrantStillValid(env, grant, employee, await resolveEmployeeGate(env, employee), nowMs);
    // Closed for good once any later sign-in or completion succeeded on this browser (closeBrowserRecovery).
    if (valid && sessRow && Number(req.recovery_closed_at_ms || 0) === 0 &&
        nowMs - Number(req.completed_at_ms) <= EMPLOYEE_DEVICE_LIMITS.recoveryWindowMs && Number(req.session_expires_at_ms) > nowMs) {
      // The browser may already hold the recovered session (it is kept) or still an earlier one (replaced).
      if (callerSid && callerSid !== String(req.session_id)) await db.batch(replaceCallerStatements(db, callerSid));
      return sessionResponse(env, request, employee, grant.id, req.session_id, req.session_expires_at_ms, {
        recovered: true, method: String(grant.method || ''), device: { label: String(grant.label || '') }
      });
    }
    return jsonResponse({ ok: false, code: 'already_completed', status: 'completed', error: 'This request was already used. Sign in again.' }, 409);
  }
  const st = effectiveStatus(req, nowMs);
  if (st === 'denied') return jsonResponse({ ok: false, code: 'denied', status: 'denied', retry: true, error: 'The owner denied this request.' }, 403);
  if (st === 'cancelled') return jsonResponse({ ok: false, code: 'cancelled', status: 'cancelled', reason: String(req.cancel_reason || ''), retry: true, error: 'This request was cancelled. Sign in again to request approval.' }, 410);
  if (st === 'expired') return jsonResponse({ ok: false, code: 'expired', status: 'expired', retry: true, error: 'This request expired. Sign in again to request approval.' }, 410);

  const codeRaw = body && body.code !== undefined && body.code !== null ? String(body.code).trim() : '';
  const viaCode = codeRaw !== '';
  let codeHash = '';
  if (viaCode) {
    if (!/^\d{6}$/.test(codeRaw)) return jsonResponse({ ok: false, code: 'code_invalid', error: 'Enter the 6-digit device code.' }, 400);
    if (await rateLimited(env, CODE_TRY_LIMITS, 'edev-code', [['user', req.user_id], ['browser', bh.slice(0, 32)], ['ip', ipHash]])) {
      return jsonResponse({ ok: false, rate_limited: true, code: 'rate_limited', error: 'Too many code attempts. Wait a few minutes.' }, 429, { 'Retry-After': '120' });
    }
    if (!req.code_hash || Number(req.code_expires_at_ms) <= nowMs) {
      return jsonResponse({ ok: false, code: 'code_not_active', status: st, error: 'Ask the owner to show a new device code.' }, 409);
    }
    codeHash = await keyedHex(env, 'code', `${req.id}|${Number(req.code_gen)}|${codeRaw}`);
    if (!(await constantTimeEqual(codeHash, String(req.code_hash)))) {
      const after = await db.prepare(
        `UPDATE employee_device_requests
            SET code_attempts = code_attempts + 1,
                status = CASE WHEN code_attempts + 1 >= ?2 THEN 'cancelled' ELSE status END,
                cancel_reason = CASE WHEN code_attempts + 1 >= ?2 THEN 'too_many_codes' ELSE cancel_reason END
          WHERE id = ?1 AND status IN ${OPEN}
          RETURNING code_attempts, status`
      ).bind(req.id, EMPLOYEE_DEVICE_LIMITS.maxCodeAttempts).first();
      await audit(db, auditFromRequest(req, { event: 'code_failed', ipHash }));
      if (after && after.status === 'cancelled') {
        await audit(db, auditFromRequest(req, { event: 'request_cancelled', detail: 'too_many_codes', ipHash }));
        return jsonResponse({ ok: false, code: 'cancelled', status: 'cancelled', reason: 'too_many_codes', retry: true, error: 'Too many wrong codes. Sign in again to request approval.' }, 410);
      }
      const left = Math.max(0, EMPLOYEE_DEVICE_LIMITS.maxCodeAttempts - Number((after && after.code_attempts) || EMPLOYEE_DEVICE_LIMITS.maxCodeAttempts));
      return jsonResponse({ ok: false, code: 'code_invalid', attempts_left: left, error: 'That device code is not correct.' }, 401);
    }
  } else if (st !== 'approved') {
    return jsonResponse({ ok: true, status: st, request: browserRequestView(req, null, names, nowMs) });
  }

  const decidingDevice = viaCode ? String(req.code_device || '') : String(req.decided_by_device || '');
  const chk = await recheckRequest(env, req, decidingDevice);
  if (!chk.ok) return jsonResponse({ ok: false, code: chk.code, retry: Boolean(chk.retry), error: chk.error }, chk.status);
  const employee = chk.employee;

  const grantId = 'edg_' + randomHex(16);
  const sessionId = `sess-${nowMs}-${randomHex(6)}`;
  const grantExp = nowMs + EMPLOYEE_DEVICE_LIMITS.grantTtlMs;
  const sessExp = nowMs + Math.min(EMPLOYEE_DEVICE_LIMITS.sessionTtlSec * 1000, EMPLOYEE_DEVICE_LIMITS.grantTtlMs);
  const path = viaCode ? 'code' : 'phone';
  const method = `${String(req.credential_method || 'Sign-in').slice(0, 16)} + Owner ${viaCode ? 'Code' : 'Phone'}`;
  const loginIso = new Date(nowMs).toISOString().replace('T', ' ').slice(0, 19);
  // Each follow-up statement runs only if this claim won: ?1 request id, ?2 the new grant id.
  const wonSql = "SELECT 1 FROM employee_device_requests WHERE id = ?1 AND status = 'completed' AND grant_id = ?2";
  // One transaction: the claim, then everything it issues, each conditional on this claim having won.
  await db.batch([
    db.prepare(
      `UPDATE employee_device_requests
          SET status = 'completed', completed_at_ms = ?1, grant_id = ?2, session_id = ?3, session_expires_at_ms = ?4,
              decision_method = CASE WHEN ?5 = 'code' THEN 'code' ELSE decision_method END,
              decided_by_device = CASE WHEN ?5 = 'code' THEN code_device ELSE decided_by_device END,
              decided_at_ms = CASE WHEN ?5 = 'code' THEN ?1 ELSE decided_at_ms END
        WHERE id = ?6 AND browser_hash = ?7 AND expires_at_ms > ${DB_NOW}
          AND ((?5 = 'phone' AND status = 'approved')
            OR (?5 = 'code' AND status IN ${OPEN} AND code_hash != '' AND code_hash = ?8 AND code_expires_at_ms > ${DB_NOW}))
          AND EXISTS (SELECT 1 FROM user_totp_push p WHERE p.user_id = employee_device_requests.approver_user_id
                      AND p.device_id = CASE WHEN ?5 = 'code' THEN employee_device_requests.code_device ELSE employee_device_requests.decided_by_device END)
          AND EXISTS (SELECT 1 FROM employee_device_policy pol WHERE pol.company_key = employee_device_requests.company_key
                      AND pol.enabled = 1 AND pol.paused = 0 AND pol.approver_user_id = employee_device_requests.approver_user_id)`
    ).bind(nowMs, grantId, sessionId, sessExp, path, req.id, bh, codeHash),
    db.prepare(
      `UPDATE employee_device_grants SET revoked_at_ms = ?3, revoked_by = 'system', revoke_reason = 'superseded'
        WHERE user_id = ?4 AND company_key = ?5 AND browser_hash = ?6 AND revoked_at_ms = 0 AND EXISTS (${wonSql})`
    ).bind(req.id, grantId, nowMs, req.user_id, req.company_key, bh),
    db.prepare(
      `INSERT INTO employee_device_grants
         (id, user_id, company_key, browser_hash, scope_fp, label, nickname, method, approver_user_id, approver_device_tag,
          request_id, request_ref, created_at_ms, expires_at_ms, last_seen_at_ms, revoked_at_ms, revoked_by, revoke_reason)
       SELECT ?2, r.user_id, r.company_key, r.browser_hash, r.scope_fp, r.label, '', r.decision_method, r.approver_user_id, ?3,
              r.id, r.ref, ?4, ?5, ?4, 0, '', ''
         FROM employee_device_requests r WHERE r.id = ?1 AND r.status = 'completed' AND r.grant_id = ?2`
    ).bind(req.id, grantId, await deviceTag(decidingDevice), nowMs, grantExp),
    db.prepare(
      `INSERT OR REPLACE INTO auth_sessions (id, user_id, email, full_name, role, companies, device, logged_in_at, method, confidence, ip_hash)
       SELECT ?3, u.id, u.email, u.full_name, u.role, u.companies, ?4, ?5, ?6, 100, ?7
         FROM users u WHERE u.id = ?8 AND EXISTS (${wonSql})`
    ).bind(req.id, grantId, sessionId, cleanText(req.label, 80), loginIso, method, ipHash, req.user_id),
    db.prepare(
      `INSERT OR REPLACE INTO employee_device_sessions (session_id, grant_id, user_id, created_at_ms)
       SELECT ?3, ?2, ?4, ?5 WHERE EXISTS (${wonSql})`
    ).bind(req.id, grantId, sessionId, req.user_id, nowMs),
    db.prepare(`UPDATE users SET last_login_at = ?3 WHERE id = ?4 AND EXISTS (${wonSql})`)
      .bind(req.id, grantId, loginIso, req.user_id),
    // Account switch: the session this browser presented ends, only if this claim won (a lost race keeps it).
    ...(callerSid && callerSid !== sessionId ? replaceCallerStatements(db, callerSid, wonSql, [req.id, grantId]) : []),
    // This completion is the newest sign-in on this browser: no earlier completion here is recoverable any more,
    // whatever session cookie the browser holds (closeBrowserRecovery does the same for every other sign-in).
    db.prepare(
      `UPDATE employee_device_requests SET recovery_closed_at_ms = ?3
        WHERE browser_hash = ?4 AND status = 'completed' AND recovery_closed_at_ms = 0 AND id != ?1 AND EXISTS (${wonSql})`
    ).bind(req.id, grantId, nowMs, bh)
  ]);
  const after = await db.prepare('SELECT * FROM employee_device_requests WHERE id = ?1 LIMIT 1').bind(req.id).first();
  if (!after || after.status !== 'completed' || after.grant_id !== grantId) {
    const st2 = after ? effectiveStatus(after) : 'expired';
    if (st2 === 'completed') return jsonResponse({ ok: false, code: 'already_completed', status: 'completed', error: 'This request was already used.' }, 409);
    if (st2 === 'denied') return jsonResponse({ ok: false, code: 'denied', status: 'denied', retry: true, error: 'The owner denied this request.' }, 403);
    if (st2 === 'cancelled') return jsonResponse({ ok: false, code: 'cancelled', status: 'cancelled', reason: String(after.cancel_reason || ''), retry: true, error: 'This request was cancelled.' }, 410);
    if (st2 === 'expired') return jsonResponse({ ok: false, code: 'expired', status: 'expired', retry: true, error: 'This request expired.' }, 410);
    return jsonResponse({ ok: false, code: 'not_approved', status: st2, error: 'The owner has not approved this request yet.' }, 409);
  }
  await audit(db, auditFromRequest(after, { event: 'request_completed', grantId, method: path, decision: 'approved', ipHash }));
  // Account switch: other accounts' open requests on this browser end now.
  await db.prepare(
    `UPDATE employee_device_requests SET status = 'cancelled', cancel_reason = 'account_switch'
      WHERE browser_hash = ?1 AND status IN ${OPEN} AND user_id != ?2`
  ).bind(bh, req.user_id).run();
  return sessionResponse(env, request, employee, grantId, sessionId, sessExp, {
    method: path, device: { label: String(after.label || '') }, company: companyView(names, after.company_key)
  });
}

// ---- phone side (signed by the approver's Authenticator) ---------------------------------------------------
async function signerScope(env, signer) {
  const { rows } = await readPolicyRows(env.DB); // a read error leaves the scope empty (closed)
  const fullGroup = isStrictOwnerRow(signer) && parseAllowedCompanies(signer.companies).includes('*');
  const companies = new Set();
  for (const p of rows) {
    const k = String(p.company_key);
    if ((String(p.approver_user_id) === String(signer.id) || fullGroup) && canAccessCompany(seatAsSession(signer), k)) companies.add(k);
  }
  return companies;
}

async function sessionHandle(grantId, sessionId) {
  return (await sha256Hex(`isabi-emp-session-v1|${grantId}|${sessionId}`)).slice(0, 32);
}

async function grantSessions(db, grant) {
  const rows = (await db.prepare(
    `SELECT s.id, s.device, s.method, s.logged_in_at FROM employee_device_sessions m
       JOIN auth_sessions s ON s.id = m.session_id
      WHERE m.grant_id = ?1 ORDER BY s.logged_in_at DESC LIMIT 50`
  ).bind(String(grant.id)).all()).results || [];
  return Promise.all(rows.map(async r => {
    const at = Date.parse(String(r.logged_in_at || '').replace(' ', 'T').replace(/Z$/, '') + 'Z') || 0;
    return {
      sid: await sessionHandle(grant.id, r.id),
      device: String(r.device || ''),
      method: String(r.method || ''),
      signedInAt: at,
      expiresAt: at ? Math.min(at + EMPLOYEE_DEVICE_LIMITS.sessionTtlSec * 1000, Number(grant.expires_at_ms)) : 0
    };
  }));
}

async function listDevices(env, companies) {
  const db = env.DB;
  if (!companies.size) return [];
  await ensureEmployeeDeviceSchema(db);
  const nowMs = Date.now();
  const keys = Array.from(companies);
  const ph = keys.map((_, i) => `?${i + 2}`).join(',');
  const grants = (await db.prepare(
    `SELECT * FROM employee_device_grants WHERE revoked_at_ms = 0 AND expires_at_ms > ?1 AND company_key IN (${ph}) ORDER BY created_at_ms DESC LIMIT 500`
  ).bind(nowMs, ...keys).all()).results || [];
  const names = await companyNames(db);
  const byEmployee = new Map();
  for (const g of grants) {
    const k = `${g.user_id}|${g.company_key}`;
    if (!byEmployee.has(k)) {
      const u = await loadSeat(db, g.user_id);
      byEmployee.set(k, {
        employee: { id: String(g.user_id), name: String((u && u.full_name) || ''), email: String((u && u.email) || '').toLowerCase(), role: String((u && u.role) || '') },
        company: companyView(names, g.company_key),
        devices: []
      });
    }
    const approver = g.approver_user_id ? await loadSeat(db, g.approver_user_id) : null;
    const sessions = await grantSessions(db, g);
    byEmployee.get(k).devices.push({
      grantId: String(g.id),
      label: String(g.label || ''),
      nickname: String(g.nickname || ''),
      approvedAt: Number(g.created_at_ms || 0),
      method: String(g.method || ''),
      approvedBy: approver ? String(approver.full_name || '') : '',
      lastSeenAt: Number(g.last_seen_at_ms || 0),
      expiresAt: Number(g.expires_at_ms || 0),
      status: sessions.length ? 'signed_in' : 'signed_out',
      sessions
    });
  }
  return Array.from(byEmployee.values());
}

async function loadScopedGrant(env, companies, grantId) {
  if (!GRANT_ID_RE.test(String(grantId || ''))) return null;
  await ensureEmployeeDeviceSchema(env.DB);
  const g = await env.DB.prepare('SELECT * FROM employee_device_grants WHERE id = ?1 AND revoked_at_ms = 0 LIMIT 1').bind(String(grantId)).first();
  return g && companies.has(String(g.company_key)) ? g : null;
}

// Remove device access: the grant, its open requests and every session minted through it. Other employees
// on the same browser keep their own grants.
async function removeGrant(env, grant, actorId, reason, ipHash = '') {
  const db = env.DB;
  const nowMs = Date.now();
  const sessions = (await db.prepare('SELECT session_id FROM employee_device_sessions WHERE grant_id = ?1').bind(String(grant.id)).all()).results || [];
  const stmts = [
    db.prepare(`UPDATE employee_device_grants SET revoked_at_ms = ?1, revoked_by = ?2, revoke_reason = ?3 WHERE id = ?4 AND revoked_at_ms = 0`)
      .bind(nowMs, String(actorId || ''), String(reason), String(grant.id)),
    db.prepare(`UPDATE employee_device_requests SET status = 'cancelled', cancel_reason = 'device_removed'
                 WHERE user_id = ?1 AND browser_hash = ?2 AND status IN ${OPEN}`).bind(String(grant.user_id), String(grant.browser_hash))
  ];
  for (const s of sessions) {
    stmts.push(db.prepare('DELETE FROM auth_sessions WHERE id = ?1 AND user_id = ?2').bind(String(s.session_id), String(grant.user_id)));
    stmts.push(db.prepare('DELETE FROM edge_kv_store WHERE doc_key = ?1').bind(`stepup_ok:${String(s.session_id)}`));
  }
  stmts.push(db.prepare('DELETE FROM employee_device_sessions WHERE grant_id = ?1').bind(String(grant.id)));
  await db.batch(stmts);
  await audit(db, { event: 'grant_revoked', grantId: grant.id, userId: grant.user_id, companyKey: grant.company_key, approverId: grant.approver_user_id, actorId, label: grant.label, detail: reason, ipHash });
  return { sessionsEnded: sessions.length };
}

async function endGrantSession(env, grant, handle, actorId, ipHash = '') {
  const db = env.DB;
  const rows = (await db.prepare('SELECT session_id FROM employee_device_sessions WHERE grant_id = ?1').bind(String(grant.id)).all()).results || [];
  for (const r of rows) {
    if ((await sessionHandle(grant.id, r.session_id)) !== handle) continue;
    await db.batch([
      db.prepare('DELETE FROM auth_sessions WHERE id = ?1 AND user_id = ?2').bind(String(r.session_id), String(grant.user_id)),
      db.prepare('DELETE FROM edge_kv_store WHERE doc_key = ?1').bind(`stepup_ok:${String(r.session_id)}`),
      db.prepare('DELETE FROM employee_device_sessions WHERE session_id = ?1').bind(String(r.session_id))
    ]);
    await audit(db, { event: 'session_ended', grantId: grant.id, userId: grant.user_id, companyKey: grant.company_key, actorId, label: grant.label, ipHash });
    return true;
  }
  return false;
}

async function removalPreview(env, grant) {
  const db = env.DB;
  const u = await loadSeat(db, grant.user_id);
  const names = await companyNames(db);
  const s = await db.prepare('SELECT COUNT(*) AS n FROM employee_device_sessions m JOIN auth_sessions a ON a.id = m.session_id WHERE m.grant_id = ?1').bind(String(grant.id)).first();
  const p = await db.prepare(`SELECT COUNT(*) AS n FROM employee_device_requests WHERE user_id = ?1 AND browser_hash = ?2 AND status IN ${OPEN} AND expires_at_ms > ?3`)
    .bind(String(grant.user_id), String(grant.browser_hash), Date.now()).first();
  return {
    account: { id: String(grant.user_id), name: String((u && u.full_name) || ''), email: String((u && u.email) || '').toLowerCase() },
    company: companyView(names, grant.company_key),
    device: { grantId: String(grant.id), label: String(grant.label || ''), nickname: String(grant.nickname || '') },
    scope: 'This employee on this browser only. Other people who use this browser keep their access.',
    sessions: Number((s && s.n) || 0),
    pendingRequests: Number((p && p.n) || 0)
  };
}

function phoneMessage(action, accountIdent, deviceId, ts, nonce, body) {
  const head = `isabi|${accountIdent}|${deviceId}`;
  if (action === 'emp_pending') return `bhf-emp-pend-v1|${head}|${ts}|${nonce}`;
  if (action === 'emp_devices') return `bhf-emp-dev-v1|${head}|${ts}|${nonce}`;
  if (action === 'emp_respond') {
    return `bhf-emp-resp-v1|${head}|${String(body.requestId || '')}|${String(body.decision || '')}|${String(body.choice == null ? '' : body.choice)}|${ts}|${nonce}`;
  }
  if (action === 'emp_rename') {
    return `bhf-emp-name-v1|${head}|${String(body.grantId || '')}|${encodeURIComponent(String(body.nickname == null ? '' : body.nickname))}|${ts}|${nonce}`;
  }
  return `bhf-emp-rm-v1|${head}|${String(body.grantId || '')}|${String(body.mode || '')}|${String(body.sid || '')}|${ts}|${nonce}`;
}

export async function handleEmployeeDevicePhoneAction(request, env, body, action, replyJson) {
  const auth = await verifyAuthenticatorSignedRequest(env, body, ({ accountIdent, deviceId, ts, nonce }) =>
    phoneMessage(action, accountIdent, deviceId, ts, nonce, body || {}));
  if (auth.errStatus) return replyJson({ ok: false, error: auth.errMsg }, auth.errStatus);
  const signer = auth.row;
  const db = env.DB;
  const ipHash = await hashClientIp(request);
  // Only an Owner seat's paired phone (registered for that seat) acts here.
  const phone = await db.prepare('SELECT 1 AS ok FROM user_totp_push WHERE user_id = ?1 AND device_id = ?2 LIMIT 1').bind(String(signer.id), auth.deviceId).first();
  if (!isStrictOwnerRow(signer) || !phone) {
    return replyJson({ ok: false, code: 'not_paired', error: 'This phone is not paired as an approving owner.' }, 403);
  }
  const companies = await signerScope(env, signer);
  const nowMs = Date.now();
  const names = await companyNames(db);

  if (action === 'emp_pending') {
    if (!companies.size) return replyJson({ ok: true, requests: [], accountEmail: String(signer.email || '').toLowerCase() });
    await ensureEmployeeDeviceSchema(db);
    const rows = (await db.prepare(
      `SELECT * FROM employee_device_requests WHERE approver_user_id = ?1 AND status IN ${OPEN} AND expires_at_ms > ?2
        ORDER BY created_at_ms DESC LIMIT 20`
    ).bind(String(signer.id), nowMs).all()).results || [];
    const out = [];
    for (const r of rows) {
      if (!companies.has(String(r.company_key))) continue;
      const chk = await recheckRequest(env, r);
      if (!chk.ok && chk.code !== 'approvals_paused') continue;
      const e = chk.employee || await loadSeat(db, r.user_id);
      out.push({
        requestId: String(r.id),
        ref: String(r.ref),
        notifyRef: String(r.notify_ref),
        kind: 'employee_device',
        status: String(r.status),
        paused: chk.code === 'approvals_paused',
        employee: { name: String((e && e.full_name) || ''), email: String((e && e.email) || '').toLowerCase(), role: String((e && e.role) || '') },
        company: companyView(names, r.company_key),
        device: { label: String(r.label), browser: String(r.browser_name), platform: String(r.platform), type: String(r.device_type) },
        credentialMethod: String(r.credential_method || ''),
        choices: parseJsonSafe(r.choices_json, []),
        codeActive: Boolean(r.code_hash) && Number(r.code_expires_at_ms) > nowMs,
        codeExpiresAt: Number(r.code_expires_at_ms) > nowMs ? Number(r.code_expires_at_ms) : 0,
        createdAt: Number(r.created_at_ms),
        expiresAt: Number(r.expires_at_ms)
      });
    }
    return replyJson({ ok: true, requests: out, accountEmail: String(signer.email || '').toLowerCase() });
  }

  if (action === 'emp_respond') {
    const requestId = String(body.requestId || '');
    const decision = String(body.decision || '').toLowerCase();
    if (!REQUEST_ID_RE.test(requestId) || !['approve', 'deny', 'code'].includes(decision)) {
      return replyJson({ ok: false, error: 'Invalid approval response.' }, 400);
    }
    await ensureEmployeeDeviceSchema(db);
    const r = await db.prepare('SELECT * FROM employee_device_requests WHERE id = ?1 AND approver_user_id = ?2 LIMIT 1').bind(requestId, String(signer.id)).first();
    if (!r || !companies.has(String(r.company_key))) return replyJson({ ok: false, code: 'not_found', error: 'Approval request not found.' }, 404);
    const st = effectiveStatus(r, nowMs);
    if (st === 'expired') return replyJson({ ok: false, status: 'expired', error: 'Approval request expired.' }, 410);
    if (st !== 'pending' && !(st === 'approved' && decision === 'deny')) {
      return replyJson({ ok: false, status: st, error: 'Approval request already completed.' }, 409);
    }
    if (decision === 'deny') {
      const upd = await db.prepare(
        `UPDATE employee_device_requests SET status = 'denied', decision_method = 'phone', decided_by_device = ?1, decided_at_ms = ?2, cancel_reason = 'denied'
          WHERE id = ?3 AND approver_user_id = ?4 AND status IN ${OPEN}`
      ).bind(auth.deviceId, nowMs, requestId, String(signer.id)).run();
      if (upd?.meta?.changes !== 1) {
        const cur = await db.prepare('SELECT status FROM employee_device_requests WHERE id = ?1').bind(requestId).first();
        return replyJson({ ok: false, status: cur ? String(cur.status) : 'expired', error: 'Approval request already completed.' }, 409);
      }
      await audit(db, auditFromRequest(r, { event: 'phone_denied', actorId: signer.id, decision: 'denied', method: 'phone', ipHash }));
      return replyJson({ ok: true, status: 'denied' });
    }
    const chk = await recheckRequest(env, r, auth.deviceId);
    if (!chk.ok) return replyJson({ ok: false, code: chk.code, status: chk.code === 'approvals_paused' ? st : 'cancelled', error: chk.error }, chk.status);
    if (decision === 'approve') {
      const choice = body.choice == null ? '' : String(body.choice).trim();
      const wrong = !(await constantTimeEqual(choice, String(r.match_number)));
      const upd = wrong
        ? await db.prepare(
          `UPDATE employee_device_requests SET status = 'denied', decision_method = 'wrong_number', decided_by_device = ?1, decided_at_ms = ?2, cancel_reason = 'wrong_number'
            WHERE id = ?3 AND approver_user_id = ?4 AND status = 'pending' AND expires_at_ms > ${DB_NOW}`
        ).bind(auth.deviceId, nowMs, requestId, String(signer.id)).run()
        : await db.prepare(
          `UPDATE employee_device_requests SET status = 'approved', decision_method = 'phone', decided_by_device = ?1, decided_at_ms = ?2
            WHERE id = ?3 AND approver_user_id = ?4 AND status = 'pending' AND expires_at_ms > ${DB_NOW}`
        ).bind(auth.deviceId, nowMs, requestId, String(signer.id)).run();
      if (upd?.meta?.changes !== 1) {
        const cur = await db.prepare('SELECT * FROM employee_device_requests WHERE id = ?1').bind(requestId).first();
        const cst = cur ? effectiveStatus(cur) : 'expired';
        return replyJson({ ok: false, status: cst, error: cst === 'expired' ? 'Approval request expired.' : 'Approval request already completed.' }, cst === 'expired' ? 410 : 409);
      }
      if (wrong) {
        await audit(db, auditFromRequest(r, { event: 'phone_wrong_number', actorId: signer.id, decision: 'denied', method: 'phone', ipHash }));
        return replyJson({ ok: false, status: 'denied', code: 'wrong_number', error: 'Wrong number selected, request denied.' }, 401);
      }
      await audit(db, auditFromRequest(r, { event: 'phone_approved', actorId: signer.id, decision: 'approved', method: 'phone', ipHash }));
      return replyJson({ ok: true, status: 'approved' });
    }
    // decision === 'code': a fresh code for this request only; any earlier code stops working.
    const gen = Number(r.code_gen || 0);
    if (gen >= EMPLOYEE_DEVICE_LIMITS.maxCodeGenerations) {
      return replyJson({ ok: false, code: 'code_limit', error: 'Too many codes for this request. Ask the employee to sign in again.' }, 429);
    }
    const code = generateCode();
    const codeExp = Math.min(nowMs + EMPLOYEE_DEVICE_LIMITS.codeTtlMs, Number(r.expires_at_ms));
    const upd = await db.prepare(
      `UPDATE employee_device_requests SET code_hash = ?1, code_gen = code_gen + 1, code_expires_at_ms = ?2, code_device = ?3
        WHERE id = ?4 AND approver_user_id = ?5 AND status = 'pending' AND code_gen = ?6 AND expires_at_ms > ${DB_NOW}`
    ).bind(await keyedHex(env, 'code', `${requestId}|${gen + 1}|${code}`), codeExp, auth.deviceId, requestId, String(signer.id), gen).run();
    if (upd?.meta?.changes !== 1) {
      const cur = await db.prepare('SELECT * FROM employee_device_requests WHERE id = ?1').bind(requestId).first();
      return replyJson({ ok: false, status: cur ? effectiveStatus(cur) : 'expired', error: 'Could not create a code for this request. Refresh and try again.' }, 409);
    }
    await audit(db, auditFromRequest(r, { event: 'code_shown', actorId: signer.id, method: 'code', ipHash }));
    return replyJson({ ok: true, status: 'pending', code, codeExpiresAt: codeExp, ref: String(r.ref) });
  }

  if (action === 'emp_devices') {
    return replyJson({ ok: true, employees: await listDevices(env, companies) });
  }

  if (action === 'emp_rename') {
    const g = await loadScopedGrant(env, companies, body.grantId);
    if (!g) return replyJson({ ok: false, code: 'not_found', error: 'Device not found.' }, 404);
    const nickname = cleanText(body.nickname, 40);
    await db.prepare('UPDATE employee_device_grants SET nickname = ?1 WHERE id = ?2 AND revoked_at_ms = 0').bind(nickname, String(g.id)).run();
    await audit(db, { event: 'grant_renamed', grantId: g.id, userId: g.user_id, companyKey: g.company_key, actorId: signer.id, label: g.label, ipHash });
    return replyJson({ ok: true, grantId: String(g.id), label: String(g.label), nickname });
  }

  // emp_remove
  const mode = String(body.mode || '').toLowerCase();
  if (!['preview', 'device', 'session'].includes(mode)) return replyJson({ ok: false, error: 'Invalid removal mode.' }, 400);
  const g = await loadScopedGrant(env, companies, body.grantId);
  if (!g) return replyJson({ ok: false, code: 'not_found', error: 'Device not found.' }, 404);
  if (mode === 'preview') return replyJson({ ok: true, preview: await removalPreview(env, g) });
  if (mode === 'session') {
    const sid = String(body.sid || '');
    if (!SESSION_HANDLE_RE.test(sid)) return replyJson({ ok: false, error: 'Invalid session.' }, 400);
    return (await endGrantSession(env, g, sid, signer.id, ipHash))
      ? replyJson({ ok: true, ended: true })
      : replyJson({ ok: false, code: 'not_found', error: 'Session already ended.' }, 404);
  }
  const preview = await removalPreview(env, g);
  const res = await removeGrant(env, g, signer.id, 'removed_by_owner', ipHash);
  return replyJson({ ok: true, removed: true, account: preview.account, company: preview.company, sessionsEnded: res.sessionsEnded, pendingCancelled: preview.pendingRequests });
}

// ---- Owner settings from a signed-in Owner session -----------------------------------------------------------
async function ownerScope(env, session) {
  const { rows } = await readPolicyRows(env.DB);
  return new Set(rows.map(p => String(p.company_key)).filter(k => canAccessCompany(session, k)));
}

async function policyView(env) {
  const db = env.DB;
  const { rows, error } = await readPolicyRows(db);
  if (error) return null;
  const names = await companyNames(db);
  const out = [];
  for (const p of rows) {
    const appr = p.approver_user_id ? await approverState(db, String(p.approver_user_id), String(p.company_key)) : { ok: false, row: null };
    out.push({
      company: companyView(names, p.company_key),
      enabled: Number(p.enabled) === 1,
      paused: Number(p.paused) === 1,
      pilotOnly: Number(p.pilot_only) === 1,
      pilotUserIds: Number(p.pilot_only) === 1 ? pilotIds(p) : [],
      approver: appr.row ? { id: String(appr.row.id), name: String(appr.row.full_name || ''), email: String(appr.row.email || '').toLowerCase(), available: appr.ok } : null,
      updatedAt: Number(p.updated_at_ms || 0),
      updatedBy: String(p.updated_by || '')
    });
  }
  return out;
}

const policyUnavailable = () => jsonResponse({ ok: false, code: 'employee_policy_unavailable', retry: true, error: 'Device approval settings could not be read. Try again.' }, 503);

function defaultsView() {
  const L = EMPLOYEE_DEVICE_LIMITS;
  return {
    requestTtlSec: L.requestTtlMs / 1000,
    codeTtlSec: L.codeTtlMs / 1000,
    maxCodeAttempts: L.maxCodeAttempts,
    maxCodeGenerations: L.maxCodeGenerations,
    ticketTtlSec: L.ticketTtlMs / 1000,
    grantTtlDays: L.grantTtlMs / 86400000,
    sessionTtlDays: L.sessionTtlSec / 86400
  };
}

async function handleOwnerAction(request, env, session, body, action, ipHash) {
  const db = env.DB;
  if (!session || !/\bowner\b/i.test(String(session.role || '')) || session.edg) {
    return jsonResponse({ ok: false, error: 'Owner permissions required.' }, 403);
  }
  const stepUp = () => hasFreshStepUpReceipt(db, session.sid, String(session.sub || ''));
  const stepUpRequired = () => jsonResponse({ ok: false, step_up_required: true, error: 'Complete fresh Step-Up verification first.' }, 403);

  if (action === 'policy_get') {
    await ensureTotpSchema(db);
    const owners = ((await db.prepare("SELECT * FROM users WHERE COALESCE(status, 'Active') != 'Suspended'").all()).results || []).filter(isStrictOwnerRow);
    const approvers = [];
    for (const o of owners) {
      if (!isTotpEligibleSeat(o)) continue;
      const st = await approverState(db, String(o.id), '*');
      approvers.push({ id: String(o.id), name: String(o.full_name || ''), email: String(o.email || '').toLowerCase(), paired: st.ok });
    }
    const policy = await policyView(env);
    if (!policy) return policyUnavailable();
    return jsonResponse({ ok: true, policy, approvers, defaults: defaultsView() });
  }

  if (action === 'policy_set') {
    if (!(await stepUp())) return stepUpRequired();
    const companyKey = canonEntityKey(cleanText(body.company, 80));
    if (!companyKey || companyKey === '*' || /^all\b/.test(companyKey) || companyKey === 'shared') {
      return jsonResponse({ ok: false, error: 'Choose one company.' }, 400);
    }
    if (!canAccessCompany(session, companyKey)) return jsonResponse({ ok: false, error: 'Not authorized for this company.' }, 403);
    const enabled = body.enabled === true;
    const paused = body.paused === true;
    const approverId = cleanText(body.approver_user_id, 80);
    // Pilot: only the employees named by their immutable seat id are gated; everyone else is untouched.
    const pilotOnly = body.pilot_only === true;
    let pilot = [];
    if (pilotOnly) {
      const raw = Array.isArray(body.pilot_user_ids) ? body.pilot_user_ids : null;
      if (!raw || raw.length > 100 || raw.some(v => typeof v !== 'string' || !/^[A-Za-z0-9_.:-]{1,80}$/.test(v))) {
        return jsonResponse({ ok: false, error: 'pilot_user_ids must list up to 100 seat ids.' }, 400);
      }
      pilot = Array.from(new Set(raw));
      for (const id of pilot) {
        if (!(await loadSeat(db, id))) return jsonResponse({ ok: false, code: 'unknown_seat', error: `Unknown seat id: ${id}` }, 409);
      }
    }
    if (enabled) {
      const appr = await approverState(db, approverId, companyKey);
      if (!appr.ok) return jsonResponse({ ok: false, code: 'approver_unavailable', error: 'The approver must be an active Owner with Authenticator paired to a phone.' }, 409);
    }
    await ensureEmployeeDeviceSchema(db);
    await db.prepare(
      `INSERT INTO employee_device_policy (company_key, enabled, paused, approver_user_id, pilot_only, pilot_user_ids, updated_at_ms, updated_by)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
       ON CONFLICT(company_key) DO UPDATE SET enabled = excluded.enabled, paused = excluded.paused,
         approver_user_id = excluded.approver_user_id, pilot_only = excluded.pilot_only, pilot_user_ids = excluded.pilot_user_ids,
         updated_at_ms = excluded.updated_at_ms, updated_by = excluded.updated_by`
    ).bind(companyKey, enabled ? 1 : 0, paused ? 1 : 0, approverId, pilotOnly ? 1 : 0, JSON.stringify(pilot), Date.now(), String(session.sub || '')).run();
    // Open requests the new policy no longer stands behind end now (grants are rechecked on every use).
    const next = { enabled: enabled ? 1 : 0, pilot_only: pilotOnly ? 1 : 0, pilot_user_ids: JSON.stringify(pilot) };
    const open = (await db.prepare(`SELECT * FROM employee_device_requests WHERE company_key = ?1 AND status IN ${OPEN}`).bind(companyKey).all()).results || [];
    for (const r of open) {
      if (paused || !policyCovers(next, r.user_id) || String(r.approver_user_id) !== approverId) {
        await cancelRequest(db, r, 'policy_changed', ipHash, String(session.sub || ''));
      }
    }
    await audit(db, {
      event: 'policy_set', companyKey, approverId, actorId: session.sub, ipHash,
      detail: `enabled=${enabled ? 1 : 0} paused=${paused ? 1 : 0} pilot=${pilotOnly ? pilot.length : 'off'}`
    });
    const policy = await policyView(env);
    if (!policy) return policyUnavailable();
    return jsonResponse({ ok: true, policy, defaults: defaultsView() });
  }

  const scope = await ownerScope(env, session);
  if (action === 'devices') {
    return jsonResponse({ ok: true, employees: await listDevices(env, scope) });
  }

  if (action === 'revoke') {
    const mode = String(body.mode || 'preview').toLowerCase();
    if (!['preview', 'device', 'session'].includes(mode)) return jsonResponse({ ok: false, error: 'Invalid removal mode.' }, 400);
    const g = await loadScopedGrant(env, scope, body.grant_id);
    if (!g) return jsonResponse({ ok: false, code: 'not_found', error: 'Device not found.' }, 404);
    if (mode === 'preview') return jsonResponse({ ok: true, preview: await removalPreview(env, g) });
    if (!(await stepUp())) return stepUpRequired();
    if (mode === 'session') {
      const sid = String(body.sid || '');
      if (!SESSION_HANDLE_RE.test(sid)) return jsonResponse({ ok: false, error: 'Invalid session.' }, 400);
      return (await endGrantSession(env, g, sid, session.sub, ipHash))
        ? jsonResponse({ ok: true, ended: true })
        : jsonResponse({ ok: false, code: 'not_found', error: 'Session already ended.' }, 404);
    }
    const preview = await removalPreview(env, g);
    const res = await removeGrant(env, g, session.sub, 'removed_by_owner', ipHash);
    return jsonResponse({ ok: true, removed: true, account: preview.account, company: preview.company, sessionsEnded: res.sessionsEnded, pendingCancelled: preview.pendingRequests });
  }

  if (action === 'revoke_all') {
    // Rollback for one company: stop new approvals (the gate stays on, so employee access that needs approval
    // stays closed), cancel open requests, revoke every grant and end their sessions. Audit rows are kept.
    if (!(await stepUp())) return stepUpRequired();
    const companyKey = canonEntityKey(cleanText(body.company, 80));
    if (!scope.has(companyKey)) return jsonResponse({ ok: false, code: 'not_found', error: 'No approval policy for this company.' }, 404);
    await db.prepare('UPDATE employee_device_policy SET paused = 1, updated_at_ms = ?1, updated_by = ?2 WHERE company_key = ?3')
      .bind(Date.now(), String(session.sub || ''), companyKey).run();
    const open = (await db.prepare(`SELECT * FROM employee_device_requests WHERE company_key = ?1 AND status IN ${OPEN}`).bind(companyKey).all()).results || [];
    for (const r of open) await cancelRequest(db, r, 'rollback', ipHash, String(session.sub || ''));
    const grants = (await db.prepare('SELECT * FROM employee_device_grants WHERE company_key = ?1 AND revoked_at_ms = 0').bind(companyKey).all()).results || [];
    let sessionsEnded = 0;
    for (const g of grants) sessionsEnded += (await removeGrant(env, g, session.sub, 'rollback', ipHash)).sessionsEnded;
    await audit(db, { event: 'revoke_all', companyKey, actorId: session.sub, detail: `grants=${grants.length} sessions=${sessionsEnded}`, ipHash });
    return jsonResponse({ ok: true, paused: true, grantsRevoked: grants.length, sessionsEnded, requestsCancelled: open.length });
  }

  return jsonResponse({ ok: false, error: 'Unknown employee device action.' }, 400);
}

// ---- POST /app/api/auth/employee-device ---------------------------------------------------------------------
const BROWSER_ACTIONS = new Set(['start', 'status', 'complete', 'cancel', 'resend']);
const OWNER_ACTIONS = new Set(['policy_get', 'policy_set', 'devices', 'revoke', 'revoke_all']);

export async function handleEmployeeDeviceApi(request, env, session, body, _url) {
  if (isDemoHeader(request)) return jsonResponse({ ok: false, error: 'Device approval is disabled in demo mode.' }, 403);
  if (!env || !env.DB) return jsonResponse({ ok: false, error: 'Edge database unavailable.' }, 503);
  if (!resolveEdgeJwtSecret(env)) return jsonResponse({ ok: false, error: 'Edge authentication secret is not configured.' }, 503);
  const action = String((body && body.action) || '').trim().toLowerCase();
  const ipHash = await hashClientIp(request);
  if (BROWSER_ACTIONS.has(action)) {
    // Browser-only flow: same-origin requests carrying this browser's own key cookie.
    if (!isSameOriginCookieMutation(request, env)) {
      return jsonResponse({ ok: false, error: 'Same-origin browser request required.' }, 403);
    }
    if (action === 'start') return startRequest(request, env, body, ipHash);
    if (action === 'status') return requestStatus(request, env, body);
    if (action === 'complete') return completeRequest(request, env, body, ipHash, session);
    if (action === 'cancel') return cancelFromBrowser(request, env, body, ipHash);
    return resendFromBrowser(request, env, body);
  }
  if (OWNER_ACTIONS.has(action)) return handleOwnerAction(request, env, session, body, action, ipHash);
  return jsonResponse({ ok: false, error: 'Unknown employee device action.' }, 400);
}
