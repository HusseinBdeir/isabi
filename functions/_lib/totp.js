/**
 * ISABI Systems - Standalone RFC 6238 TOTP Authenticator Engine (Cloudflare D1 WebCrypto)
 * Zero third-party IdP or external relay dependency.
 * Provides AES-256-GCM seat-bound secret storage, SHA-1/SHA-256 RFC 6238 verification,
 * atomic SQL single-use time-step burn (anti-replay), and 5-strike / 15-minute lockouts.
 */

import {
  buildBrowserTrustSetCookie,
  buildSessionCookie,
  canAccessSentinelScope,
  canWriteWorkSchedulesSession,
  checkD1RateLimit,
  checkSlidingRateLimit,
  constantTimeEqual,
  hashClientIp,
  isAllowedCorsOrigin,
  isBrowserTrustRequired,
  isOwnerOrFullGroupSession,
  jsonResponse,
  resolveEdgeJwtSecret,
  signBrowserTrustToken,
  signEdgeSession,
  verifyBrowserTrustCookie
} from './security.js';
import {
  bestRowFaceDist,
  canUserRowAuthorizeOverride,
  checkAuthLockout,
  clearAuthFailure,
  ensureOverrideAuditSchema,
  hydrateUserRow,
  isDemoHeader,
  isValidFaceVec,
  readLockEntry,
  readWorkspaceFaceSettings,
  recordAuthFailure,
  resolveServerSeatAuthMode,
  shareAnyAllowedCompany
} from './d1_store.js';
import {
  attachUserPasskeysMeta,
  hasFreshStepUpReceipt,
  writeStepUpReceipt
} from './webauthn.js';
import {
  AUTH_PUSH_VAPID_KV_KEY,
  sendEncryptedPush,
  validatePushEndpoint
} from './web_push.js';

const ENC = new TextEncoder();
const DEC = new TextDecoder('utf-8', { fatal: true });

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const BASE32_LOOKUP = (() => {
  const m = Object.create(null);
  for (let i = 0; i < BASE32_ALPHABET.length; i += 1) {
    m[BASE32_ALPHABET[i]] = i;
  }
  return m;
})();

const TOTP_SETUP_TTL_MS = 10 * 60 * 1000;
const TOTP_LOCKOUT_MS = 15 * 60 * 1000;
const TOTP_LOCKOUT_STRIKES = 5;
const TOTP_PUSH_TTL_MS = 60 * 1000;
const TOTP_PUSH_CLOCK_WINDOW_MS = 60 * 1000;
const TOTP_PUSH_MAX_DEVICES = 5;
const TOTP_PUSH_MAX_ACTIVE = 3;
const TOTP_PUSH_COOLDOWN_MS = 3000;
// Unauthenticated push starts (sign-in, kiosk bootstrap) per client IP, whatever email is typed.
const TOTP_PUSH_LOGIN_IP_MAX = 60;
const TOTP_PUSH_KIOSK_IP_MAX = 12;
const TOTP_PUSH_IP_WINDOW_SEC = 600;
const AUTH_PUSH_ORIGINS = new Set([
  'https://auth.husseinbdeir.workers.dev',
  'http://127.0.0.1:4318',
  'http://localhost:4318',
  'http://127.0.0.1:8080',
  'http://localhost:8080',
  'http://127.0.0.1:8788',
  'http://localhost:8788'
]);
const CROSS_ORIGIN_PUSH_ACTIONS = new Set([
  'push_vapid',
  'push_register',
  'push_pending',
  'push_respond',
  'push_active_sessions',
  'push_revoke_session',
  'push_device_status',
  'push_device_test',
  'push_device_clear'
]);
const DUMMY_TOTP_SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

const _totpSchemaDbs = new WeakSet();

function u8ToB64Url(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  for (let i = 0; i < u8.length; i += 1) bin += String.fromCharCode(u8[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function b64UrlToU8(str) {
  const raw = String(str || '').trim();
  if (!raw || raw.length > 8192 || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  try {
    const norm = raw.replace(/-/g, '+').replace(/_/g, '/');
    const pad = norm + '==='.slice((norm.length + 3) % 4);
    const bin = atob(pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  } catch (_) {
    return null;
  }
}

export function encodeBase32(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
  if (arr.length === 0) return '';
  let bits = 0;
  let value = 0;
  let out = '';
  for (let i = 0; i < arr.length; i += 1) {
    value = (value << 8) | arr[i];
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

export function decodeBase32(rawInput) {
  const cleaned = String(rawInput || '')
    .toUpperCase()
    .replace(/[\s-]+/g, '')
    .replace(/=+$/g, '');
  if (!cleaned) return null;
  const out = new Uint8Array(Math.floor((cleaned.length * 5) / 8));
  let bits = 0;
  let value = 0;
  let idx = 0;
  for (let i = 0; i < cleaned.length; i += 1) {
    const v = BASE32_LOOKUP[cleaned[i]];
    if (v === undefined) return null;
    value = (value << 5) | v;
    bits += 5;
    if (bits >= 8) {
      out[idx++] = (value >>> (bits - 8)) & 0xff;
      bits -= 8;
    }
  }
  return idx > 0 ? out.subarray(0, idx) : null;
}

export function generateTotpSecret() {
  const raw = crypto.getRandomValues(new Uint8Array(20));
  return encodeBase32(raw);
}

function normalizeTotpAlgorithm(raw) {
  const up = String(raw || 'SHA-1').trim().toUpperCase();
  if (up === 'SHA1' || up === 'SHA-1') return 'SHA-1';
  if (up === 'SHA256' || up === 'SHA-256') return 'SHA-256';
  return 'SHA-1';
}

export async function computeTotpAtStep(secretInput, step, opts = {}) {
  const secretBytes = secretInput instanceof Uint8Array ? secretInput : decodeBase32(secretInput);
  if (!secretBytes || !secretBytes.length) return '';
  const alg = normalizeTotpAlgorithm(opts.algorithm || 'SHA-1');
  const digits = Number(opts.digits) === 8 ? 8 : 6;
  const s = Math.floor(Number(step));
  const counter = new ArrayBuffer(8);
  const view = new DataView(counter);
  view.setUint32(0, Math.floor(s / 0x100000000), false);
  view.setUint32(4, s >>> 0, false);

  const key = await crypto.subtle.importKey('raw', secretBytes, { name: 'HMAC', hash: alg }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, counter));
  const offset = sig[sig.length - 1] & 0x0f;
  const codeInt =
    ((sig[offset] & 0x7f) << 24) |
    ((sig[offset + 1] & 0xff) << 16) |
    ((sig[offset + 2] & 0xff) << 8) |
    (sig[offset + 3] & 0xff);
  const mod = digits === 8 ? 100000000 : 1000000;
  return String(codeInt % mod).padStart(digits, '0');
}

export async function verifyTotpWindow(secretB32, candidateRaw, opts = {}) {
  const cleanCode = String(candidateRaw || '').replace(/\s+/g, '');
  const digits = Number(opts.digits) === 8 ? 8 : 6;
  const period = Math.max(15, Math.min(120, Math.floor(Number(opts.period) || 30)));
  const nowMs = opts.nowMs !== undefined ? Number(opts.nowMs) : Date.now();
  const baseStep = Math.floor(nowMs / (period * 1000));
  const codeFormatOk = cleanCode.length === digits && /^\d+$/.test(cleanCode);
  const probeCode = codeFormatOk ? cleanCode : '0'.repeat(digits);

  let matchedStep = null;
  for (const offset of [-1, 0, 1]) {
    const step = baseStep + offset;
    if (step <= 0) continue;
    const expected = await computeTotpAtStep(secretB32, step, {
      algorithm: opts.algorithm || 'SHA-1',
      digits
    });
    const eq = await constantTimeEqual(probeCode, expected || 'x'.repeat(digits));
    if (eq && codeFormatOk && matchedStep === null) {
      matchedStep = step;
    }
  }
  if (matchedStep === null) return { ok: false, matchedStep: null, replayed: false };
  const lastUsed = Number(opts.lastUsedStep || 0);
  if (Number.isFinite(lastUsed) && lastUsed > 0 && matchedStep <= lastUsed) {
    return { ok: false, matchedStep, replayed: true };
  }
  return { ok: true, matchedStep, replayed: false };
}

async function runDummyTotpWork(candidateRaw) {
  await verifyTotpWindow(DUMMY_TOTP_SECRET, candidateRaw, { algorithm: 'SHA-1', digits: 6, period: 30, lastUsedStep: 0 });
}

async function deriveTotpAesKey(env, usages) {
  const master = resolveEdgeJwtSecret(env);
  if (!master) {
    throw new Error('ISABI_JWT_SECRET is not configured');
  }
  const keyMaterial = await crypto.subtle.digest('SHA-256', ENC.encode(`isabi-totp-enc-v1:${master}`));
  return crypto.subtle.importKey('raw', keyMaterial, { name: 'AES-GCM' }, false, usages);
}

async function encryptSeatTotpSecret(env, userId, secretB32) {
  const key = await deriveTotpAesKey(env, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aad = ENC.encode(`isabi-totp-seat-v1:${String(userId || '')}`);
  const ctBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad },
    key,
    ENC.encode(String(secretB32 || ''))
  );
  return `v1.${u8ToB64Url(iv)}.${u8ToB64Url(new Uint8Array(ctBuf))}`;
}

async function decryptSeatTotpSecret(env, userId, secretEnc) {
  const parts = String(secretEnc || '').trim().split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return '';
  const iv = b64UrlToU8(parts[1]);
  const ct = b64UrlToU8(parts[2]);
  if (!iv || iv.length !== 12 || !ct || ct.length < 16) return '';
  try {
    const key = await deriveTotpAesKey(env, ['decrypt']);
    const aad = ENC.encode(`isabi-totp-seat-v1:${String(userId || '')}`);
    const ptBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: aad },
      key,
      ct
    );
    const dec = DEC.decode(new Uint8Array(ptBuf));
    return decodeBase32(dec) ? dec : '';
  } catch (_) {
    return '';
  }
}

export async function ensureTotpSchema(db) {
  if (!db) return;
  if (_totpSchemaDbs.has(db)) return;
  await db.batch([
    db.prepare(
      `CREATE TABLE IF NOT EXISTS user_totp (
         user_id TEXT PRIMARY KEY,
         secret_enc TEXT NOT NULL,
         algorithm TEXT NOT NULL DEFAULT 'SHA-1',
         digits INTEGER NOT NULL DEFAULT 6,
         period INTEGER NOT NULL DEFAULT 30,
         last_used_step INTEGER NOT NULL DEFAULT 0,
         created_at TEXT NOT NULL DEFAULT '',
         last_used_at TEXT NOT NULL DEFAULT ''
       )`
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS user_totp_push (
         user_id TEXT NOT NULL,
         device_id TEXT NOT NULL,
         endpoint TEXT NOT NULL,
         p256dh TEXT NOT NULL,
         auth TEXT NOT NULL,
         label TEXT NOT NULL DEFAULT '',
         updated_at TEXT NOT NULL DEFAULT '',
         last_push_at TEXT NOT NULL DEFAULT '',
         PRIMARY KEY (user_id, device_id)
       )`
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS user_totp_challenges (
         challenge_id TEXT PRIMARY KEY,
         user_id TEXT NOT NULL DEFAULT '',
         purpose TEXT NOT NULL DEFAULT 'login',
         match_number TEXT NOT NULL DEFAULT '',
         choices_json TEXT NOT NULL DEFAULT '[]',
         claim_hash TEXT NOT NULL DEFAULT '',
         origin_url TEXT NOT NULL DEFAULT '',
         status TEXT NOT NULL DEFAULT 'pending',
         is_dummy INTEGER NOT NULL DEFAULT 0,
         approved_by_device TEXT NOT NULL DEFAULT '',
         expires_at_ms INTEGER NOT NULL DEFAULT 0,
         created_at_ms INTEGER NOT NULL DEFAULT 0
       )`
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS user_totp_push_nonces (
         nonce TEXT PRIMARY KEY,
         expires_at_ms INTEGER NOT NULL DEFAULT 0
       )`
    )
  ]);
  try {
    await db.prepare("ALTER TABLE user_totp_push ADD COLUMN last_push_at TEXT NOT NULL DEFAULT ''").run();
  } catch (_) {}
  _totpSchemaDbs.add(db);
}

export function isTotpEligibleSeat(row) {
  if (!row || typeof row !== 'object') return false;
  const st = String(row.status || 'Active').trim().toLowerCase();
  if (st === 'suspended') return false;
  let pj = null;
  if (row.payload_json) {
    if (typeof row.payload_json === 'object') pj = row.payload_json;
    else {
      try { pj = JSON.parse(String(row.payload_json)); } catch (_) { pj = null; }
    }
  }
  if (row.locked || row.kioskLocked || (pj && (pj.locked || pj.kioskLocked))) return false;
  const id = String(row.id || '').trim().toLowerCase();
  const email = String(row.email || '').trim().toLowerCase();
  if (!id || id.startsWith('kiosk_') || email.includes('@kiosk.') || email.endsWith('@terminal.isabi')) {
    return false;
  }
  return true;
}

function rowHasEnrolledFaceBio(row) {
  if (!row) return false;
  let arr = row.face_samples;
  if (typeof arr === 'string') {
    try { arr = JSON.parse(arr); } catch (_) { arr = []; }
  }
  return Array.isArray(arr) && arr.some(isValidFaceVec);
}

async function getSeatAuthMode(db, row) {
  const wsFaceSettings = await readWorkspaceFaceSettings(db);
  return resolveServerSeatAuthMode(row, wsFaceSettings, rowHasEnrolledFaceBio(row));
}

export async function attachUserTotpMeta(db, hydratedRows, callerSession) {
  if (!db || !Array.isArray(hydratedRows) || !hydratedRows.length) return hydratedRows;
  try {
    await ensureTotpSchema(db);
    const [res, pushRes] = await Promise.all([
      db.prepare('SELECT user_id, created_at, last_used_at FROM user_totp').all(),
      db.prepare(
        "SELECT user_id, COUNT(*) AS cnt, MAX(CASE WHEN last_push_at != '' THEN last_push_at ELSE NULL END) AS last_push_at FROM user_totp_push GROUP BY user_id"
      ).all()
    ]);
    const byUser = new Map();
    for (const r of (res.results || [])) {
      if (r && r.user_id) byUser.set(String(r.user_id), r);
    }
    const pushByUser = new Map();
    for (const pr of (pushRes.results || [])) {
      if (pr && pr.user_id) pushByUser.set(String(pr.user_id), pr);
    }
    const callerIsOwner = isOwnerOrFullGroupSession(callerSession);
    const callerSub = String((callerSession && callerSession.sub) || '');
    for (const u of hydratedRows) {
      if (!u || typeof u !== 'object') continue;
      const uid = String(u.id || '');
      const meta = byUser.get(uid) || null;
      const pMeta = pushByUser.get(uid) || null;
      u.totp_enrolled = Boolean(meta);
      if (meta && (callerIsOwner || uid === callerSub)) {
        u.totp_created_at = String(meta.created_at || '');
        u.totp_last_used_at = String(meta.last_used_at || '');
        u.totp_push_count = pMeta ? Number(pMeta.cnt || 0) : 0;
        u.totp_last_push_at = pMeta ? String(pMeta.last_push_at || '') : '';
      } else {
        delete u.totp_created_at;
        delete u.totp_last_used_at;
        delete u.totp_push_count;
        delete u.totp_last_push_at;
      }
    }
  } catch (_) {}
  return hydratedRows;
}

export async function clearPendingTotpSetup(db, userId) {
  if (!db || !userId) return;
  try {
    await db.prepare('DELETE FROM edge_kv_store WHERE doc_key = ?1').bind(`totp_setup:${String(userId)}`).run();
  } catch (_) {}
}

async function bumpTotpLockCounter(db, key, nowMs, nowIso) {
  const initJson = JSON.stringify({ fails: 1, windowStartMs: nowMs, lockedUntilMs: 0 });
  const row = await db.prepare(
    `INSERT INTO edge_kv_store (doc_key, payload_json, updated_at, rev)
     VALUES (?1, ?2, ?3, 1)
     ON CONFLICT(doc_key) DO UPDATE SET
       rev = CASE
         WHEN (?4 - COALESCE(CAST(json_extract(edge_kv_store.payload_json, '$.windowStartMs') AS INTEGER), 0)) > ?5 THEN 1
         ELSE edge_kv_store.rev + 1
       END,
       payload_json = json_object(
         'fails',
         CASE
           WHEN (?4 - COALESCE(CAST(json_extract(edge_kv_store.payload_json, '$.windowStartMs') AS INTEGER), 0)) > ?5 THEN 1
           ELSE edge_kv_store.rev + 1
         END,
         'windowStartMs',
         CASE
           WHEN (?4 - COALESCE(CAST(json_extract(edge_kv_store.payload_json, '$.windowStartMs') AS INTEGER), 0)) > ?5 THEN ?4
           ELSE COALESCE(CAST(json_extract(edge_kv_store.payload_json, '$.windowStartMs') AS INTEGER), ?4)
         END,
         'lockedUntilMs',
         MAX(
           COALESCE(CAST(json_extract(edge_kv_store.payload_json, '$.lockedUntilMs') AS INTEGER), 0),
           CASE
             WHEN (CASE WHEN (?4 - COALESCE(CAST(json_extract(edge_kv_store.payload_json, '$.windowStartMs') AS INTEGER), 0)) > ?5 THEN 1 ELSE edge_kv_store.rev + 1 END) >= ?6 THEN (?4 + ?5)
             ELSE 0
           END
         )
       ),
       updated_at = ?3
     RETURNING payload_json`
  ).bind(key, initJson, nowIso, nowMs, TOTP_LOCKOUT_MS, TOTP_LOCKOUT_STRIKES).first();
  if (!row || !row.payload_json) return { fails: 1, windowStartMs: nowMs, lockedUntilMs: 0 };
  try {
    const parsed = JSON.parse(String(row.payload_json));
    return (parsed && typeof parsed === 'object') ? parsed : { fails: 1, windowStartMs: nowMs, lockedUntilMs: 0 };
  } catch (_) {
    return { fails: 1, windowStartMs: nowMs, lockedUntilMs: 0 };
  }
}

async function checkTotpLocks(db, keys, nowMs = Date.now()) {
  let maxUntil = 0;
  for (const k of keys) {
    if (!k) continue;
    const entry = await readLockEntry(db, k);
    if (entry && Number(entry.lockedUntilMs || 0) > nowMs) {
      maxUntil = Math.max(maxUntil, Number(entry.lockedUntilMs));
    }
  }
  return maxUntil > nowMs
    ? { locked: true, retryAfterSec: Math.max(1, Math.ceil((maxUntil - nowMs) / 1000)) }
    : { locked: false, retryAfterSec: 0 };
}

async function clearKeys(db, keys) {
  const valid = (keys || []).filter(Boolean);
  if (!db || !valid.length) return;
  try {
    const ph = valid.map((_, i) => `?${i + 1}`).join(',');
    await db.prepare(`DELETE FROM edge_kv_store WHERE doc_key IN (${ph})`).bind(...valid).run();
  } catch (_) {}
}

async function burnTotpStepAtomic(db, userId, matchedStep, nowIso) {
  const res = await db.prepare(
    `UPDATE user_totp
     SET last_used_step = ?1, last_used_at = ?2
     WHERE user_id = ?3 AND last_used_step < ?1`
  ).bind(Number(matchedStep), String(nowIso), String(userId)).run();
  return Boolean(res && res.meta && res.meta.changes === 1);
}

function buildOtpAuthUri(email, secretB32) {
  const acct = String(email || 'seat').trim();
  const label = encodeURIComponent(`ISABI Systems:${acct}`);
  const params = new URLSearchParams({
    secret: String(secretB32 || ''),
    issuer: 'ISABI Systems',
    algorithm: 'SHA1',
    digits: '6',
    period: '30'
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

export async function verifyTotpOverrideCode(request, env, session, body) {
  if (!session) return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
  if (isDemoHeader(request)) {
    return jsonResponse({ ok: false, error: 'Supervisor override API is disabled for demo sandbox headers.' }, 403);
  }
  if (!env || !env.DB) return jsonResponse({ ok: false, error: 'Edge database unavailable.' }, 503);
  await ensureTotpSchema(env.DB);

  const email = String((body && body.email) || '').trim().toLowerCase();
  const code = String((body && body.totp_code) || '').trim();
  const company = String((body && body.company) || '').trim().slice(0, 80);
  const formKey = String((body && body.form_key) || '').trim().slice(0, 60);
  const fieldId = String((body && body.field_id) || '').trim().slice(0, 80);
  const fieldLabel = String((body && body.field_label) || '').trim().slice(0, 120);
  const unlockAll = Boolean(body && body.unlock_all === true);
  const recordId = String((body && body.record_id) || '').trim().slice(0, 80);

  const ipHash = await hashClientIp(request);
  const callerKey = String(session.sub || session.email || 'anon').trim().toLowerCase();
  const callerLockKey = `rl:lock_ov_caller:${callerKey}`;
  const pairLockKey = email ? `rl:lock_ov_pair:${ipHash}:${email}` : '';
  const ovLockKeys = pairLockKey ? [callerLockKey, pairLockKey] : [callerLockKey];

  const nowCheckMs = Date.now();
  const lockSt = await checkTotpLocks(env.DB, ovLockKeys, nowCheckMs);
  if (lockSt.locked) {
    return jsonResponse({
      ok: false,
      rate_limited: true,
      retry_after_sec: lockSt.retryAfterSec,
      error: `Too many failed override attempts. Please wait ${Math.max(1, Math.ceil(lockSt.retryAfterSec / 60))} minute(s).`
    }, 429, { 'Retry-After': String(lockSt.retryAfterSec) });
  }

  if (!email || !code) {
    return jsonResponse({ ok: false, error: 'Supervisor email and 6-digit Authenticator code are required.' }, 400);
  }

  const failOverride = async (errMsg, status = 401) => {
    const memCaller = checkSlidingRateLimit(`ov_fail_caller:${callerKey}`, TOTP_LOCKOUT_STRIKES, TOTP_LOCKOUT_MS);
    const memPair = email ? checkSlidingRateLimit(`ov_fail_pair:${ipHash}:${email}`, TOTP_LOCKOUT_STRIKES, TOTP_LOCKOUT_MS) : { allowed: true };
    let throttled = !memCaller.allowed || !memPair.allowed;
    let retrySec = throttled ? Math.ceil(TOTP_LOCKOUT_MS / 1000) : 0;
    try {
      const fMs = Date.now();
      const fIso = new Date(fMs).toISOString();
      for (const lk of ovLockKeys) {
        const lState = await bumpTotpLockCounter(env.DB, lk, fMs, fIso);
        if (Number(lState.lockedUntilMs || 0) > fMs) {
          throttled = true;
          retrySec = Math.max(retrySec, Math.ceil((Number(lState.lockedUntilMs) - fMs) / 1000));
        }
      }
    } catch (_) {}
    if (throttled) {
      const waitSec = Math.max(1, retrySec);
      return jsonResponse({
        ok: false,
        rate_limited: true,
        retry_after_sec: waitSec,
        error: `Too many failed override attempts. Please wait ${Math.max(1, Math.ceil(waitSec / 60))} minute(s).`
      }, 429, { 'Retry-After': String(waitSec) });
    }
    return jsonResponse({ ok: false, error: errMsg }, status);
  };

  const row = await env.DB.prepare('SELECT * FROM users WHERE lower(email) = ?1 LIMIT 1').bind(email).first();
  if (!row || !isTotpEligibleSeat(row)) {
    await runDummyTotpWork(code);
    return failOverride('Invalid Supervisor email or Authenticator code.', 401);
  }

  const totpRow = await env.DB.prepare('SELECT * FROM user_totp WHERE user_id = ?1 LIMIT 1').bind(String(row.id)).first();
  let verRes = { ok: false, matchedStep: null };
  if (totpRow && totpRow.secret_enc) {
    const secB32 = await decryptSeatTotpSecret(env, row.id, totpRow.secret_enc);
    if (secB32) {
      verRes = await verifyTotpWindow(secB32, code, {
        algorithm: totpRow.algorithm || 'SHA-1',
        digits: Number(totpRow.digits || 6),
        period: Number(totpRow.period || 30),
        lastUsedStep: Number(totpRow.last_used_step || 0)
      });
    } else {
      await runDummyTotpWork(code);
    }
  } else {
    await runDummyTotpWork(code);
  }

  // Check role, auth_mode & company RLS BEFORE returning code validity so unauthorized/cross-BU targets
  // never leak a 401-vs-403 oracle.
  if (!canUserRowAuthorizeOverride(row, fieldId, unlockAll)) {
    return failOverride('Supervisor or Owner privileges are required to authorize field overrides.', 403);
  }
  const supAuthMode = await getSeatAuthMode(env.DB, row);
  if (supAuthMode === 'pin_only') {
    return failOverride('Authenticator overrides are disabled while PIN-only verification is active for this seat.', 403);
  }

  const supSessionLike = {
    sub: row.id,
    email: row.email,
    role: row.role,
    companies: row.companies,
    pbi: row.pbi_access || 'partial'
  };
  const normCo = company.toLowerCase().replace(/\s+/g, ' ');
  if (normCo && normCo !== 'all' && normCo !== 'all bus' && normCo !== 'shared') {
    if (!canAccessSentinelScope(session, company)) {
      return failOverride('Caller session is not authorized for this company scope.', 403);
    }
    if (!canAccessSentinelScope(supSessionLike, company)) {
      return failOverride('Authorizing Supervisor does not have access to this company.', 403);
    }
  } else if (normCo === 'all' || normCo === 'all bus') {
    if (!isOwnerOrFullGroupSession(session) || !isOwnerOrFullGroupSession(supSessionLike)) {
      return failOverride('Group-wide override requires full-group Owner authorization.', 403);
    }
  } else if (!shareAnyAllowedCompany(session, supSessionLike)) {
    return failOverride('Authorizing Supervisor does not share an assigned company with this session.', 403);
  }

  if (!verRes.ok || verRes.matchedStep === null) {
    return failOverride('Invalid Supervisor email or Authenticator code.', 401);
  }

  const createdAt = new Date().toISOString();
  const burned = await burnTotpStepAtomic(env.DB, row.id, verRes.matchedStep, createdAt);
  if (!burned) {
    return failOverride('Invalid Supervisor email or Authenticator code.', 401);
  }

  await ensureOverrideAuditSchema(env.DB);
  const randHex = Array.from(crypto.getRandomValues(new Uint8Array(4)), b => b.toString(16).padStart(2, '0')).join('');
  const auditId = `ova-${Date.now()}-${randHex}`;

  await Promise.all([
    env.DB.prepare(
      `INSERT INTO override_audit (
         id, created_at, caller_user_id, caller_email, caller_role,
         supervisor_user_id, supervisor_email, supervisor_name, supervisor_role,
         company, form_key, field_id, field_label, unlock_all, record_id, ip_hash
       ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)`
    ).bind(
      auditId,
      createdAt,
      String(session.sub || ''),
      String(session.email || ''),
      String(session.role || ''),
      String(row.id || ''),
      String(row.email || ''),
      String(row.full_name || ''),
      String(row.role || ''),
      company,
      formKey,
      fieldId || (unlockAll ? '__all' : ''),
      fieldLabel,
      unlockAll ? 1 : 0,
      recordId,
      ipHash
    ).run(),
    clearKeys(env.DB, ovLockKeys)
  ]);

  return jsonResponse({
    ok: true,
    audit_id: auditId,
    created_at: createdAt,
    company,
    field_id: fieldId || (unlockAll ? '__all' : ''),
    unlock_all: unlockAll,
    method: 'Authenticator (TOTP)',
    authorized_by: {
      id: row.id,
      full_name: row.full_name || '',
      email: row.email || '',
      role: row.role || ''
    }
  });
}

async function signIsabiHmacHex(secretBytes, msg) {
  const k = await crypto.subtle.importKey('raw', secretBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k, ENC.encode(String(msg || ''))));
  return Array.from(sig, b => b.toString(16).padStart(2, '0')).join('');
}

async function sha256HexIsabi(text) {
  const dig = new Uint8Array(await crypto.subtle.digest('SHA-256', ENC.encode(String(text || ''))));
  return Array.from(dig, b => b.toString(16).padStart(2, '0')).join('');
}

function generateIsabiMatchChoices() {
  const span = 90;
  const limit = Math.floor(0x100000000 / span) * span;
  const buf = new Uint32Array(1);
  const picked = new Set();
  while (picked.size < 3) {
    let val = 0;
    do {
      crypto.getRandomValues(buf);
      val = buf[0];
    } while (val >= limit);
    picked.add(String(10 + (val % span)));
  }
  const nums = Array.from(picked);
  return {
    matchNumber: nums[0],
    choices: [...nums].sort((a, b) => Number(a) - Number(b))
  };
}

async function consumeIsabiPushNonce(db, nonce, nowMs) {
  const clean = String(nonce || '').trim();
  if (!/^[A-Za-z0-9_.:-]{12,80}$/.test(clean)) return false;
  await db.prepare('DELETE FROM user_totp_push_nonces WHERE expires_at_ms <= ?1').bind(nowMs).run();
  const ins = await db.prepare(
    'INSERT OR IGNORE INTO user_totp_push_nonces (nonce, expires_at_ms) VALUES (?1, ?2)'
  ).bind(clean, nowMs + TOTP_PUSH_CLOCK_WINDOW_MS * 2).run();
  return Boolean(ins && ins.meta && ins.meta.changes === 1);
}

async function loadIsabiAuthPushVapid(db) {
  const r = await db.prepare('SELECT payload_json FROM edge_kv_store WHERE doc_key = ?1 LIMIT 1')
    .bind(AUTH_PUSH_VAPID_KV_KEY).first();
  if (!r || !r.payload_json) return null;
  try {
    const p = JSON.parse(String(r.payload_json));
    if (p && p.publicKeyB64Url && p.privateJwk && p.privateJwk.d) return p;
  } catch (_) {}
  return null;
}

async function verifyIsabiCrossOriginPushDevice(env, body, msgBuilder) {
  const accountIdent = String((body && (body.accountEmail || body.email || body.userId)) || '').trim().toLowerCase();
  const deviceId = String((body && body.deviceId) || '').trim();
  const ts = Number((body && body.ts) || 0);
  const nonce = String((body && body.nonce) || '').trim();
  const sig = String((body && body.sig) || '').trim().toLowerCase();
  const nowMs = Date.now();
  if (!accountIdent || !/^[A-Za-z0-9_.:-]{6,80}$/.test(deviceId) || !/^[a-f0-9]{64}$/.test(sig)) {
    return { errStatus: 400, errMsg: 'Invalid push device request.' };
  }
  if (!Number.isFinite(ts) || Math.abs(nowMs - ts) > TOTP_PUSH_CLOCK_WINDOW_MS) {
    return { errStatus: 401, errMsg: 'Signature timestamp expired.' };
  }
  const row = await env.DB.prepare('SELECT * FROM users WHERE lower(email) = ?1 OR lower(id) = ?1 LIMIT 1')
    .bind(accountIdent).first();
  const totpRow = row
    ? await env.DB.prepare('SELECT * FROM user_totp WHERE user_id = ?1 LIMIT 1').bind(String(row.id)).first()
    : null;
  const secB32 = row && isTotpEligibleSeat(row) && totpRow && totpRow.secret_enc
    ? await decryptSeatTotpSecret(env, row.id, totpRow.secret_enc)
    : '';
  const secBytes = secB32 ? decodeBase32(secB32) : null;
  if (!secBytes) {
    return { errStatus: 401, errMsg: 'Unauthorized device.' };
  }
  const expected = await signIsabiHmacHex(secBytes, msgBuilder({ accountIdent, deviceId, ts, nonce }));
  if (!(await constantTimeEqual(sig, expected)) || !(await consumeIsabiPushNonce(env.DB, nonce, nowMs))) {
    return { errStatus: 401, errMsg: 'Unauthorized device signature.' };
  }
  return { row, accountIdent, deviceId, nowMs };
}

async function sendTestPushToSeatDevices(env, row, nowMs) {
  const uid = String(row.id);
  const cdKey = `rl:totp_push_test:${uid}`;
  const cdRow = await env.DB.prepare('SELECT payload_json FROM edge_kv_store WHERE doc_key = ?1 LIMIT 1')
    .bind(cdKey).first();
  if (cdRow && cdRow.payload_json) {
    try {
      const cdObj = JSON.parse(String(cdRow.payload_json));
      const lastMs = Number(cdObj && cdObj.lastMs);
      if (Number.isFinite(lastMs) && lastMs > 0 && nowMs - lastMs < TOTP_PUSH_COOLDOWN_MS) {
        return { errStatus: 429, errMsg: 'Wait a moment before sending another test notification.', retryAfter: '3' };
      }
    } catch (_) {}
  }
  const devices = (await env.DB.prepare(
    'SELECT device_id, endpoint, p256dh, auth, last_push_at FROM user_totp_push WHERE user_id = ?1'
  ).bind(uid).all()).results || [];
  if (devices.length === 0) {
    return { errStatus: 404, noPushDevice: true, errMsg: 'No push-enabled Authenticator registered for this account.' };
  }
  const vapid = await loadIsabiAuthPushVapid(env.DB);
  if (!vapid) {
    return { errStatus: 503, errMsg: 'Authenticator Push VAPID key is not configured.' };
  }
  const nowIso = new Date(nowMs).toISOString();
  await env.DB.prepare(
    `INSERT INTO edge_kv_store (doc_key, payload_json, updated_at, updated_by, rev)
     VALUES (?1, ?2, ?3, ?4, 1)
     ON CONFLICT(doc_key) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at, rev = edge_kv_store.rev + 1`
  ).bind(cdKey, JSON.stringify({ lastMs: nowMs }), nowIso, uid).run();

  const pushPayload = {
    type: 'bhf_auth_test',
    backend: 'isabi',
    app: 'isabi',
    appLabel: 'ISABI Systems',
    accountEmail: String(row.email || row.id).toLowerCase(),
    title: 'Authenticator Push Verified',
    body: 'Test notification from ISABI Systems delivered to this paired phone.',
    tag: 'bhf-auth-test-isabi',
    sentAt: nowMs,
    url: './'
  };
  let delivered = 0;
  let pruned = 0;
  let prevLastPushIso = '';
  let prevLastPushMs = 0;
  for (const dev of devices) {
    const prevIso = String(dev.last_push_at || '');
    const prevMs = prevIso ? Date.parse(prevIso) : 0;
    let wasPruned = false;
    try {
      const res = await sendEncryptedPush(
        { endpoint: dev.endpoint, keys: { p256dh: dev.p256dh, auth: dev.auth } },
        pushPayload,
        vapid,
        { ttl: 60, urgency: 'high' }
      );
      if (res && res.ok) {
        delivered += 1;
        await env.DB.prepare('UPDATE user_totp_push SET last_push_at = ?1 WHERE user_id = ?2 AND device_id = ?3')
          .bind(nowIso, uid, String(dev.device_id)).run();
      } else if (res && res.expired) {
        pruned += 1;
        wasPruned = true;
        await env.DB.prepare('DELETE FROM user_totp_push WHERE user_id = ?1 AND device_id = ?2')
          .bind(uid, String(dev.device_id)).run();
      }
    } catch (_) {}
    if (!wasPruned && Number.isFinite(prevMs) && prevMs > prevLastPushMs) {
      prevLastPushMs = prevMs;
      prevLastPushIso = prevIso;
    }
  }
  const endMs = Math.max(nowMs, Date.now());
  const endIso = new Date(endMs).toISOString();
  await env.DB.prepare(
    `INSERT INTO edge_kv_store (doc_key, payload_json, updated_at, updated_by, rev)
     VALUES (?1, ?2, ?3, ?4, 1)
     ON CONFLICT(doc_key) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at, rev = edge_kv_store.rev + 1`
  ).bind(cdKey, JSON.stringify({ lastMs: endMs }), endIso, uid).run();
  const remRow = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM user_totp_push WHERE user_id = ?1')
    .bind(uid).first();
  const remaining = remRow ? Number(remRow.cnt || 0) : 0;
  const lastPushAt = delivered > 0 ? nowIso : prevLastPushIso;
  const lastPushAtMs = delivered > 0 ? nowMs : prevLastPushMs;
  return {
    ok: true,
    attempted: devices.length,
    delivered,
    pruned,
    push_device_count: remaining,
    last_push_at: lastPushAt,
    last_push_at_ms: lastPushAtMs
  };
}

async function completeTotpSessionLogin(env, request, url, session, row, usedMethod, confidenceVal, device, ipHash, extraClearKeys, nowMs, extraFields = {}) {
  const nowIsoFull = new Date(nowMs).toISOString();
  const nowIso = nowIsoFull.replace('T', ' ').slice(0, 19);
  const randSess = Array.from(crypto.getRandomValues(new Uint8Array(6)), b => b.toString(16).padStart(2, '0')).join('');
  const sessId = `sess-${nowMs}-${randSess}`;

  let cpParsed = row.custom_perms;
  if (typeof cpParsed === 'string' && cpParsed.trim()) {
    try { cpParsed = JSON.parse(cpParsed); } catch (_) { cpParsed = null; }
  }
  let edgeToken = '';
  try {
    edgeToken = await signEdgeSession({
      sid: sessId,
      sub: row.id,
      email: row.email,
      name: row.full_name,
      role: row.role,
      companies: row.companies,
      pbi: row.pbi_access || 'full',
      stmts: row.statements_access || 'full',
      ws_write: canWriteWorkSchedulesSession({
        sub: row.id,
        id: row.id,
        role: row.role,
        companies: row.companies,
        custom_perms: cpParsed
      })
    }, env);
  } catch (_) {
    return jsonResponse({ ok: false, error: 'Edge authentication secret is not configured.' }, 503);
  }

  const cleanupOps = [];
  if (session && session.sid && String(session.sid) !== sessId) {
    cleanupOps.push(
      env.DB.prepare('DELETE FROM auth_sessions WHERE id = ?1').bind(String(session.sid)).run(),
      env.DB.prepare('DELETE FROM edge_kv_store WHERE doc_key = ?1').bind(`stepup_ok:${String(session.sid)}`).run()
    );
  }

  await Promise.all([
    env.DB.prepare('UPDATE users SET last_login_at = ?1 WHERE id = ?2').bind(nowIso, row.id).run(),
    env.DB.prepare(
      `INSERT OR REPLACE INTO auth_sessions (id, user_id, email, full_name, role, companies, device, logged_in_at, method, confidence, ip_hash)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`
    ).bind(sessId, row.id, row.email, row.full_name, row.role, row.companies, device, nowIso, usedMethod, confidenceVal, ipHash).run(),
    clearAuthFailure(env.DB, ipHash, row.email, {}),
    clearKeys(env.DB, extraClearKeys || []),
    ...cleanupOps
  ]);

  const userOut = hydrateUserRow(Object.assign({}, row, { last_login_at: nowIso }), true, false);
  await attachUserPasskeysMeta(env.DB, [userOut], { sub: row.id, role: row.role, companies: row.companies });
  await attachUserTotpMeta(env.DB, [userOut], { sub: row.id, role: row.role, companies: row.companies });

  const reqOriginUrl = url || (() => { try { return new URL(request.url); } catch (_) { return null; } })();
  const isHttps = Boolean(reqOriginUrl && reqOriginUrl.protocol === 'https:');
  const headers = { 'Set-Cookie': buildSessionCookie(edgeToken, 60 * 60 * 24 * 14, isHttps) };
  const isBrowser = Boolean(request.headers.get('Sec-Fetch-Site'));
  const respObj = Object.assign({
    ok: true,
    edge: true,
    user: userOut,
    session_id: sessId,
    method: usedMethod
  }, extraFields || {});
  if (!isBrowser) respObj.token = edgeToken;
  const outRes = jsonResponse(respObj, 200, headers);
  try {
    const trustTok = await signBrowserTrustToken(env);
    outRes.headers.append('Set-Cookie', buildBrowserTrustSetCookie(trustTok, isHttps));
  } catch (_) {}
  return outRes;
}

function bootstrapU8ToB64u(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  for (let i = 0; i < u8.length; i += 1) bin += String.fromCharCode(u8[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function bootstrapB64uToU8(str) {
  const raw = String(str || '').trim();
  if (!raw || raw.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  try {
    const norm = raw.replace(/-/g, '+').replace(/_/g, '/');
    const pad = norm + '==='.slice((norm.length + 3) % 4);
    const bin = atob(pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  } catch (_) {
    return null;
  }
}

async function deriveBootstrapKioskAesKey(env, usages) {
  const master = resolveEdgeJwtSecret(env);
  if (!master) return null;
  const mat = await crypto.subtle.digest('SHA-256', ENC.encode(`isabi-kiosk-totp-enc-v1:${master}`));
  return crypto.subtle.importKey('raw', mat, { name: 'AES-GCM' }, false, usages);
}

async function encryptBootstrapKioskSecret(env, siteKey, scope, subjectId, secretB32) {
  const key = await deriveBootstrapKioskAesKey(env, ['encrypt']);
  if (!key) return '';
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aad = ENC.encode(`isabi-kiosk-totp-v1:${siteKey}:${scope}:${subjectId}`);
  const ctBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad },
    key,
    ENC.encode(String(secretB32 || ''))
  );
  return `kv1.${bootstrapU8ToB64u(iv)}.${bootstrapU8ToB64u(new Uint8Array(ctBuf))}`;
}

async function decryptBootstrapKioskSecret(env, siteKey, scope, subjectId, secretEnc) {
  const parts = String(secretEnc || '').trim().split('.');
  if (parts.length !== 3 || parts[0] !== 'kv1') return '';
  const iv = bootstrapB64uToU8(parts[1]);
  const ct = bootstrapB64uToU8(parts[2]);
  if (!iv || iv.length !== 12 || !ct || ct.length < 16) return '';
  try {
    const key = await deriveBootstrapKioskAesKey(env, ['decrypt']);
    if (!key) return '';
    const aad = ENC.encode(`isabi-kiosk-totp-v1:${siteKey}:${scope}:${subjectId}`);
    const ptBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, ct);
    const dec = DEC.decode(new Uint8Array(ptBuf));
    const bytes = decodeBase32(dec);
    return (bytes && bytes.length >= 16) ? dec : '';
  } catch (_) {
    return '';
  }
}

export async function verifySupervisorTotpCode(env, codeRaw, nowMs = Date.now()) {
  if (!env || !env.DB) return { ok: false, replayed: false };
  await ensureTotpSchema(env.DB);
  const code = String(codeRaw || '').replace(/\s+/g, '');
  const rows = (await env.DB.prepare(
    `SELECT u.id, u.email, u.full_name, u.role, u.status, u.payload_json,
            ut.secret_enc, ut.algorithm, ut.digits, ut.period, ut.last_used_step
     FROM user_totp ut
     JOIN users u ON u.id = ut.user_id
     WHERE COALESCE(u.status, 'Active') != 'Suspended' AND ut.secret_enc != ''`
  ).all()).results || [];
  let sawReplay = false;
  for (const cand of rows) {
    if (!isTotpEligibleSeat(cand)) continue;
    const roleStr = String(cand.role || '');
    if (!canUserRowAuthorizeOverride(cand) && !/owner|supervisor|manager/i.test(roleStr)) continue;
    const secB32 = await decryptSeatTotpSecret(env, cand.id, cand.secret_enc);
    if (!secB32) continue;
    const vr = await verifyTotpWindow(secB32, code, {
      algorithm: cand.algorithm || 'SHA-1',
      digits: Number(cand.digits || 6),
      period: Number(cand.period || 30),
      lastUsedStep: Number(cand.last_used_step || 0),
      nowMs
    });
    if (vr.ok && vr.matchedStep !== null) {
      const burned = await burnTotpStepAtomic(env.DB, cand.id, vr.matchedStep, new Date(nowMs).toISOString());
      if (burned) {
        return {
          ok: true,
          replayed: false,
          userId: String(cand.id),
          email: String(cand.email || ''),
          fullName: String(cand.full_name || cand.email || cand.id)
        };
      }
      sawReplay = true;
    } else if (vr.replayed) {
      sawReplay = true;
    }
  }
  return { ok: false, replayed: sawReplay };
}

// Unauthenticated starts (sign-in, kiosk bootstrap) never answer with a per-seat 429. A seat's
// open requests are shared by every entry point (email-less sign-in, kiosk bootstrap, typed email),
// so any per-seat refusal would tell a real seat, and its email, from an unknown one. Instead the
// oldest open request of the same purpose is retired so at most TOTP_PUSH_MAX_ACTIVE stay open for
// it, and a start that the old cooldown or cap would have refused is "quiet": its challenge is real
// and listed in the Bell drawer, but no push is sent. Wrong-number taps stay locked at push_respond.
// Retiring HIDES a request (is_dummy = 1) rather than expiring it: the Bell stops listing it and
// push_respond refuses it, while push_poll keeps answering 'pending' until its own expiry, exactly
// like an untouched request. Expiring it early would let whoever holds its claim secret see the
// retirement and so learn that a typed email belongs to the same seat.
async function admitUnauthPushStart(db, subject, purpose, nowMs) {
  const rows = (await db.prepare(
    "SELECT challenge_id, purpose, created_at_ms FROM user_totp_challenges WHERE user_id = ?1 AND is_dummy = 0 AND status = 'pending' AND expires_at_ms > ?2 ORDER BY created_at_ms DESC"
  ).bind(String(subject), nowMs).all()).results || [];
  const quiet = rows.length >= TOTP_PUSH_MAX_ACTIVE ||
    (rows.length > 0 && nowMs - Number(rows[0].created_at_ms || 0) < TOTP_PUSH_COOLDOWN_MS);
  const retire = rows
    .filter(r => String(r.purpose || '') === purpose)
    .slice(TOTP_PUSH_MAX_ACTIVE - 1)
    .map(r => String(r.challenge_id));
  if (retire.length > 0) {
    const ph = retire.map((_, i) => `?${i + 2}`).join(',');
    await db.prepare(
      `UPDATE user_totp_challenges SET is_dummy = 1 WHERE status = 'pending' AND expires_at_ms > ?1 AND challenge_id IN (${ph})`
    ).bind(nowMs, ...retire).run();
  }
  return { quiet };
}

export async function createKioskBootstrapPushChallenge(request, env, scope, siteKey, nowMs = Date.now()) {
  if (!env || !env.DB) {
    return { status: 503, body: { ok: false, error: 'Database unavailable.' } };
  }
  await ensureTotpSchema(env.DB);
  const cleanScope = scope === 'attendance' ? 'attendance' : 'pos';
  const reqOriginUrl = (() => { try { return new URL(request.url); } catch (_) { return null; } })();
  const selfOrigin = reqOriginUrl ? reqOriginUrl.origin : 'https://isabisystems.com';
  const ipRl = await checkD1RateLimit(env, `kboot-push:${await hashClientIp(request)}`, TOTP_PUSH_KIOSK_IP_MAX, TOTP_PUSH_IP_WINDOW_SEC);
  if (!ipRl.allowed) {
    return {
      status: 429,
      headers: { 'Retry-After': '60' },
      body: { ok: false, rate_limited: true, retry_after_sec: 60, error: 'Too many phone approval requests from this network. Please wait a few minutes.' }
    };
  }
  await env.DB.prepare('DELETE FROM user_totp_challenges WHERE expires_at_ms <= ?1').bind(nowMs - 300000).run();

  // Every Authenticator-enrolled seat, push-enabled ones flagged. An approver with a
  // push-enabled phone is preferred (unchanged); when none has one, the first enrolled
  // approver still gets a real challenge, which their phone's Bell drawer lists on Refresh.
  const seats = (await env.DB.prepare(
    `SELECT u.*, (SELECT COUNT(*) FROM user_totp_push up WHERE up.user_id = u.id) AS _push_cnt
     FROM users u
     JOIN user_totp ut ON ut.user_id = u.id
     WHERE COALESCE(u.status, 'Active') != 'Suspended' AND ut.secret_enc != ''
     ORDER BY CASE WHEN u.id = 'u1' THEN 0 ELSE 1 END, u.id ASC`
  ).all()).results || [];

  const isBootstrapApprover = (s) => isTotpEligibleSeat(s) &&
    (String(s.id || '') === 'u1' || /owner|supervisor|manager/i.test(String(s.role || '')) || canUserRowAuthorizeOverride(s));
  const ownerRow = seats.find(s => Number(s._push_cnt || 0) > 0 && isBootstrapApprover(s)) ||
    seats.find(isBootstrapApprover) ||
    null;
  const devices = ownerRow
    ? ((await env.DB.prepare('SELECT device_id, endpoint, p256dh, auth FROM user_totp_push WHERE user_id = ?1')
        .bind(String(ownerRow.id)).all()).results || [])
    : [];
  const vapid = devices.length > 0 ? await loadIsabiAuthPushVapid(env.DB) : null;

  const challengeId = `ich_${crypto.randomUUID()}`;
  const claimSecret = u8ToB64Url(crypto.getRandomValues(new Uint8Array(32)));
  const claimHash = await sha256HexIsabi(claimSecret);
  const { matchNumber, choices } = generateIsabiMatchChoices();
  const expiresAt = nowMs + TOTP_PUSH_TTL_MS;

  if (!ownerRow) {
    await runDummyTotpWork('000000');
    await env.DB.prepare(
      `INSERT INTO user_totp_challenges
       (challenge_id, user_id, purpose, match_number, choices_json, claim_hash, origin_url, status, is_dummy, approved_by_device, expires_at_ms, created_at_ms)
       VALUES (?1, '', 'kiosk_bootstrap', ?2, ?3, ?4, ?5, 'pending', 1, '', ?6, ?7)`
    ).bind(challengeId, matchNumber, JSON.stringify(choices), claimHash, selfOrigin, expiresAt, nowMs).run();
    return { status: 200, body: { ok: true, challengeId, claimSecret, matchNumber, expiresAt, pushedDevices: 1 } };
  }

  // No per-approver 429 here (see admitUnauthPushStart): a kiosk answer must not reveal the
  // approver's open requests, which a typed-email sign-in shares.
  const { quiet } = await admitUnauthPushStart(env.DB, String(ownerRow.id), 'kiosk_bootstrap', nowMs);

  await env.DB.prepare(
    `INSERT INTO user_totp_challenges
     (challenge_id, user_id, purpose, match_number, choices_json, claim_hash, origin_url, status, is_dummy, approved_by_device, expires_at_ms, created_at_ms)
     VALUES (?1, ?2, 'kiosk_bootstrap', ?3, ?4, ?5, ?6, 'pending', 0, '', ?7, ?8)`
  ).bind(challengeId, String(ownerRow.id), matchNumber, JSON.stringify(choices), claimHash, selfOrigin, expiresAt, nowMs).run();

  const pushPayload = {
    type: 'bhf_auth_challenge',
    challengeId,
    backend: 'isabi',
    app: 'isabi',
    appLabel: cleanScope === 'attendance' ? `ISABI Attendance (${siteKey || 'Tablet'})` : `ISABI POS (${siteKey || 'Till'})`,
    accountEmail: String(ownerRow.email || ownerRow.id).toLowerCase(),
    purpose: 'kiosk_bootstrap',
    originUrl: selfOrigin,
    choices,
    expiresAt
  };
  const sentIso = new Date(nowMs).toISOString();
  for (const dev of (vapid && !quiet ? devices : [])) {
    try {
      const res = await sendEncryptedPush(
        { endpoint: dev.endpoint, keys: { p256dh: dev.p256dh, auth: dev.auth } },
        pushPayload,
        vapid,
        { ttl: 60, urgency: 'high' }
      );
      if (res && res.ok) {
        await env.DB.prepare('UPDATE user_totp_push SET last_push_at = ?1 WHERE user_id = ?2 AND device_id = ?3')
          .bind(sentIso, String(ownerRow.id), String(dev.device_id)).run();
      } else if (res && res.expired) {
        await env.DB.prepare('DELETE FROM user_totp_push WHERE user_id = ?1 AND device_id = ?2')
          .bind(String(ownerRow.id), String(dev.device_id)).run();
      }
    } catch (_) {}
  }
  // pushedDevices is always 1, as on the no-approver dummy, so the answer says nothing about
  // whether the approver has a push-enabled phone.
  return { status: 200, body: { ok: true, challengeId, claimSecret, matchNumber, expiresAt, pushedDevices: 1 } };
}

export async function pollKioskBootstrapPushChallenge(env, challengeIdRaw, claimSecretRaw, nowMs = Date.now()) {
  if (!env || !env.DB) {
    return { status: 503, body: { ok: false, error: 'Database unavailable.' } };
  }
  await ensureTotpSchema(env.DB);
  const challengeId = String(challengeIdRaw || '').trim();
  const claimSecret = String(claimSecretRaw || '').trim();
  if (!challengeId || claimSecret.length < 16) {
    return { status: 400, body: { ok: false, error: 'Invalid poll request.' } };
  }
  const cRow = await env.DB.prepare('SELECT * FROM user_totp_challenges WHERE challenge_id = ?1 LIMIT 1')
    .bind(challengeId).first();
  if (!cRow) {
    return { status: 404, body: { ok: false, status: 'expired', error: 'Challenge not found.' } };
  }
  const candHash = await sha256HexIsabi(claimSecret);
  if (!(await constantTimeEqual(candHash, String(cRow.claim_hash || '')))) {
    return { status: 401, body: { ok: false, error: 'Invalid claim secret.' } };
  }
  if (String(cRow.purpose || '') !== 'kiosk_bootstrap') {
    return { status: 403, body: { ok: false, error: 'Challenge purpose mismatch.' } };
  }
  if (Number(cRow.is_dummy) === 1) {
    return { status: 200, body: { ok: true, status: Number(cRow.expires_at_ms || 0) <= nowMs ? 'expired' : 'pending' } };
  }
  if (cRow.status === 'claimed') {
    return { status: 409, body: { ok: false, status: 'claimed', error: 'Challenge already claimed.' } };
  }
  if (cRow.status === 'denied') {
    return { status: 200, body: { ok: true, status: 'denied' } };
  }
  if (Number(cRow.expires_at_ms || 0) <= nowMs) {
    return { status: 200, body: { ok: true, status: 'expired' } };
  }
  if (cRow.status === 'pending') {
    return { status: 200, body: { ok: true, status: 'pending' } };
  }
  const claimed = await env.DB.prepare(
    "UPDATE user_totp_challenges SET status = 'claimed' WHERE challenge_id = ?1 AND status = 'approved' AND purpose = 'kiosk_bootstrap'"
  ).bind(challengeId).run();
  if (!claimed || !claimed.meta || claimed.meta.changes !== 1) {
    return { status: 409, body: { ok: false, status: 'claimed', error: 'Challenge already claimed.' } };
  }
  return { status: 200, body: { ok: true, status: 'approved', verified: true } };
}

export async function handleTotpApi(request, env, session, body, url) {
  if (isDemoHeader(request)) {
    return jsonResponse({ ok: false, error: 'Authenticator API is disabled in demo mode.' }, 403);
  }
  if (!env || !env.DB) return jsonResponse({ ok: false, error: 'Edge database unavailable.' }, 503);
  if (request.method !== 'POST') return jsonResponse({ ok: false, error: 'POST required.' }, 405);

  const reqOrigin = String(request.headers.get('Origin') || '').trim();
  const selfOrigin = url ? url.origin : (() => { try { return new URL(request.url).origin; } catch (_) { return ''; } })();
  const action = String((body && body.action) || '').trim().toLowerCase();
  const isCrossOriginPushAct = CROSS_ORIGIN_PUSH_ACTIONS.has(action);
  const corsExtraHeaders = {};
  if (reqOrigin && reqOrigin !== selfOrigin) {
    if (isCrossOriginPushAct && AUTH_PUSH_ORIGINS.has(reqOrigin)) {
      corsExtraHeaders['Access-Control-Allow-Origin'] = reqOrigin;
      corsExtraHeaders.Vary = 'Origin';
    } else if (!isAllowedCorsOrigin(reqOrigin, request, env)) {
      return jsonResponse({ ok: false, error: 'Cross-origin Authenticator request rejected.' }, 403);
    }
  }
  const replyJson = (data, status = 200, extraHeaders = {}) =>
    jsonResponse(data, status, Object.assign({}, corsExtraHeaders, extraHeaders));

  await ensureTotpSchema(env.DB);
  const ipHash = await hashClientIp(request);

  if (action === 'status') {
    if (!session) return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
    const reqUid = String((body && body.user_id) || session.sub || '').trim();
    if (reqUid !== String(session.sub || '') && !isOwnerOrFullGroupSession(session)) {
      return jsonResponse({ ok: false, error: 'Cannot view Authenticator status for another user seat.' }, 403);
    }
    const targetRow = await env.DB.prepare('SELECT * FROM users WHERE id = ?1 LIMIT 1').bind(reqUid).first();
    if (!targetRow) return jsonResponse({ ok: false, error: 'Seat not found.' }, 404);
    const tRow = await env.DB.prepare('SELECT algorithm, digits, period, created_at, last_used_at FROM user_totp WHERE user_id = ?1 LIMIT 1')
      .bind(reqUid).first();
    const pushAgg = await env.DB.prepare(
      "SELECT COUNT(*) AS cnt, MAX(CASE WHEN last_push_at != '' THEN last_push_at ELSE NULL END) AS last_push_at FROM user_totp_push WHERE user_id = ?1"
    ).bind(reqUid).first();
    const authMode = await getSeatAuthMode(env.DB, targetRow);
    return jsonResponse({
      ok: true,
      eligible: Boolean(isTotpEligibleSeat(targetRow)),
      pin_only: authMode === 'pin_only',
      enrolled: Boolean(tRow),
      algorithm: tRow ? String(tRow.algorithm || 'SHA-1') : 'SHA-1',
      digits: tRow ? Number(tRow.digits || 6) : 6,
      period: tRow ? Number(tRow.period || 30) : 30,
      created_at: tRow ? String(tRow.created_at || '') : '',
      last_used_at: tRow ? String(tRow.last_used_at || '') : '',
      push_device_count: pushAgg ? Number(pushAgg.cnt || 0) : 0,
      last_push_at: pushAgg ? String(pushAgg.last_push_at || '') : ''
    });
  }

  if (action === 'enroll_begin') {
    if (!session) return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
    const reqUid = String((body && body.user_id) || '').trim();
    if (reqUid && reqUid !== String(session.sub || '')) {
      return jsonResponse({ ok: false, error: 'Authenticator may only be enrolled for your own signed-in seat.' }, 403);
    }
    const callerRow = await env.DB.prepare('SELECT * FROM users WHERE id = ?1 LIMIT 1').bind(String(session.sub || '')).first();
    if (!callerRow || !isTotpEligibleSeat(callerRow)) {
      return jsonResponse({ ok: false, error: 'This account seat is inactive or not eligible for Authenticator enrollment.' }, 403);
    }
    if ((await getSeatAuthMode(env.DB, callerRow)) === 'pin_only') {
      return jsonResponse({ ok: false, error: 'Authenticator enrollment is disabled while PIN-only verification is active for this seat.' }, 403);
    }
    if (!(await hasFreshStepUpReceipt(env.DB, session.sid, callerRow.id))) {
      return jsonResponse({
        ok: false,
        step_up_required: true,
        error: 'Complete fresh Step-Up verification before setting up Authenticator.'
      }, 403);
    }
    const rl = await checkD1RateLimit(env, `totp-enr-beg:${String(callerRow.id)}`, 15, 300, { failClosed: true });
    if (!rl.allowed) return jsonResponse({ ok: false, error: 'Too many Authenticator setup requests. Please wait.' }, 429);

    const secretB32 = generateTotpSecret();
    let secretEnc = '';
    try {
      secretEnc = await encryptSeatTotpSecret(env, callerRow.id, secretB32);
    } catch (_) {
      return jsonResponse({ ok: false, error: 'Server authentication encryption secret is not configured.' }, 503);
    }
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const expiresAtMs = nowMs + TOTP_SETUP_TTL_MS;
    const setupDoc = JSON.stringify({
      secret_enc: secretEnc,
      algorithm: 'SHA-1',
      digits: 6,
      period: 30,
      caller_sid: String(session.sid || ''),
      expires_at_ms: expiresAtMs,
      created_at: nowIso
    });
    await env.DB.prepare(
      `INSERT OR REPLACE INTO edge_kv_store (doc_key, payload_json, updated_at, updated_by, rev)
       VALUES (?1, ?2, ?3, ?4, 1)`
    ).bind(`totp_setup:${String(callerRow.id)}`, setupDoc, nowIso, String(callerRow.id)).run();

    return jsonResponse({
      ok: true,
      secret: secretB32,
      otpauth_uri: buildOtpAuthUri(callerRow.email || callerRow.id, secretB32),
      issuer: 'ISABI Systems',
      account: String(callerRow.email || callerRow.id),
      algorithm: 'SHA-1',
      digits: 6,
      period: 30,
      expires_at_ms: expiresAtMs
    });
  }

  if (action === 'enroll_confirm') {
    if (!session) return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
    const callerRow = await env.DB.prepare('SELECT * FROM users WHERE id = ?1 LIMIT 1').bind(String(session.sub || '')).first();
    if (!callerRow || !isTotpEligibleSeat(callerRow)) {
      return jsonResponse({ ok: false, error: 'This account seat is inactive or not eligible for Authenticator enrollment.' }, 403);
    }
    if ((await getSeatAuthMode(env.DB, callerRow)) === 'pin_only') {
      return jsonResponse({ ok: false, error: 'Authenticator enrollment is disabled while PIN-only verification is active for this seat.' }, 403);
    }
    const enrollLockKey = `rl:totp_enroll:${String(callerRow.id)}`;
    const nowMs = Date.now();
    const lockSt = await checkTotpLocks(env.DB, [enrollLockKey], nowMs);
    if (lockSt.locked) {
      return jsonResponse({
        ok: false,
        rate_limited: true,
        retry_after_sec: lockSt.retryAfterSec,
        error: `Too many failed Authenticator attempts. Wait ${Math.max(1, Math.ceil(lockSt.retryAfterSec / 60))} minute(s).`
      }, 429, { 'Retry-After': String(lockSt.retryAfterSec) });
    }

    const code = String((body && body.code) || '').trim();
    const setupRow = await env.DB.prepare('SELECT payload_json FROM edge_kv_store WHERE doc_key = ?1 LIMIT 1')
      .bind(`totp_setup:${String(callerRow.id)}`).first();
    let setup = null;
    if (setupRow && setupRow.payload_json) {
      try { setup = JSON.parse(String(setupRow.payload_json)); } catch (_) { setup = null; }
    }
    if (!setup || !setup.secret_enc || Number(setup.expires_at_ms || 0) < nowMs || String(setup.caller_sid || '') !== String(session.sid || '')) {
      return jsonResponse({ ok: false, code: 'setup_expired', error: 'Authenticator setup expired. Generate a new QR code and try again.' }, 400);
    }

    const secretB32 = await decryptSeatTotpSecret(env, callerRow.id, setup.secret_enc);
    if (!secretB32) {
      return jsonResponse({ ok: false, error: 'Authenticator setup secret could not be verified. Start setup again.' }, 400);
    }
    const vr = await verifyTotpWindow(secretB32, code, {
      algorithm: setup.algorithm || 'SHA-1',
      digits: Number(setup.digits || 6),
      period: Number(setup.period || 30),
      lastUsedStep: 0,
      nowMs
    });
    if (!vr.ok || vr.matchedStep === null) {
      const fIso = new Date(nowMs).toISOString();
      const lState = await bumpTotpLockCounter(env.DB, enrollLockKey, nowMs, fIso);
      if (Number(lState.lockedUntilMs || 0) > nowMs) {
        const waitSec = Math.max(1, Math.ceil((Number(lState.lockedUntilMs) - nowMs) / 1000));
        return jsonResponse({
          ok: false,
          rate_limited: true,
          retry_after_sec: waitSec,
          error: `Too many failed Authenticator attempts. Wait ${Math.max(1, Math.ceil(waitSec / 60))} minute(s).`
        }, 429, { 'Retry-After': String(waitSec) });
      }
      return jsonResponse({ ok: false, error: 'Invalid 6-digit verification code. Check your device clock and try again.' }, 401);
    }

    const nowIso = new Date(nowMs).toISOString();
    await Promise.all([
      env.DB.prepare(
        `INSERT OR REPLACE INTO user_totp (
           user_id, secret_enc, algorithm, digits, period, last_used_step, created_at, last_used_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)`
      ).bind(
        String(callerRow.id),
        String(setup.secret_enc),
        normalizeTotpAlgorithm(setup.algorithm || 'SHA-1'),
        Number(setup.digits || 6),
        Number(setup.period || 30),
        Number(vr.matchedStep),
        nowIso
      ).run(),
      clearPendingTotpSetup(env.DB, callerRow.id),
      clearKeys(env.DB, [enrollLockKey]),
      env.DB.prepare('DELETE FROM user_totp_push WHERE user_id = ?1').bind(String(callerRow.id)).run(),
      env.DB.prepare('DELETE FROM user_totp_challenges WHERE user_id = ?1').bind(String(callerRow.id)).run()
    ]);

    const userOut = hydrateUserRow(callerRow, true, false);
    await attachUserPasskeysMeta(env.DB, [userOut], session);
    await attachUserTotpMeta(env.DB, [userOut], session);
    const reqOriginUrl = url || (() => { try { return new URL(request.url); } catch (_) { return null; } })();
    const isHttps = Boolean(reqOriginUrl && reqOriginUrl.protocol === 'https:');
    const outRes = jsonResponse({
      ok: true,
      totp_enrolled: true,
      totp_created_at: nowIso,
      user: userOut
    });
    try {
      const trustTok = await signBrowserTrustToken(env);
      outRes.headers.append('Set-Cookie', buildBrowserTrustSetCookie(trustTok, isHttps));
    } catch (_) {}
    return outRes;
  }

  if (action === 'revoke') {
    if (!session) return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
    const targetUid = String((body && body.user_id) || session.sub || '').trim();
    if (!targetUid) return jsonResponse({ ok: false, error: 'Seat user_id is required.' }, 400);
    if (targetUid !== String(session.sub || '') && !isOwnerOrFullGroupSession(session)) {
      return jsonResponse({ ok: false, error: 'Not authorized to revoke Authenticator for another user seat.' }, 403);
    }
    if (!(await hasFreshStepUpReceipt(env.DB, session.sid, String(session.sub || '')))) {
      return jsonResponse({
        ok: false,
        step_up_required: true,
        error: 'Complete fresh Step-Up verification before revoking Authenticator.'
      }, 403);
    }
    await Promise.all([
      env.DB.prepare('DELETE FROM user_totp WHERE user_id = ?1').bind(targetUid).run(),
      env.DB.prepare('DELETE FROM user_totp_push WHERE user_id = ?1').bind(targetUid).run(),
      env.DB.prepare('DELETE FROM user_totp_challenges WHERE user_id = ?1').bind(targetUid).run(),
      clearPendingTotpSetup(env.DB, targetUid),
      clearKeys(env.DB, [`rl:totp_stepup:${targetUid}`, `rl:totp_enroll:${targetUid}`])
    ]);
    return jsonResponse({ ok: true, revoked_user_id: targetUid });
  }

  if (action === 'step_up') {
    if (!session) return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
    const callerRow = await env.DB.prepare('SELECT * FROM users WHERE id = ?1 LIMIT 1').bind(String(session.sub || '')).first();
    if (!callerRow || !isTotpEligibleSeat(callerRow)) {
      return jsonResponse({ ok: false, error: 'This account seat is inactive or not eligible for Authenticator verification.' }, 403);
    }
    const authMode = await getSeatAuthMode(env.DB, callerRow);
    const hasBio = rowHasEnrolledFaceBio(callerRow);
    if (authMode === 'pin_only') {
      return jsonResponse({ ok: false, error: 'Authenticator is disabled while PIN-only verification is active for this seat.' }, 403);
    }
    if (authMode === 'face_only' && hasBio) {
      return jsonResponse({ ok: false, error: 'This seat requires live Face ID verification.' }, 403);
    }

    const stepLockKey = `rl:totp_stepup:${String(callerRow.id)}`;
    const nowMs = Date.now();
    const lockSt = await checkTotpLocks(env.DB, [stepLockKey], nowMs);
    if (lockSt.locked) {
      return jsonResponse({
        ok: false,
        rate_limited: true,
        retry_after_sec: lockSt.retryAfterSec,
        error: `Too many failed step-up attempts. Please wait ${Math.max(1, Math.ceil(lockSt.retryAfterSec / 60))} minute(s).`
      }, 429, { 'Retry-After': String(lockSt.retryAfterSec) });
    }

    const code = String((body && body.code) || '').trim();
    const totpRow = await env.DB.prepare('SELECT * FROM user_totp WHERE user_id = ?1 LIMIT 1').bind(String(callerRow.id)).first();
    let vr = { ok: false, matchedStep: null };
    if (totpRow && totpRow.secret_enc) {
      const secB32 = await decryptSeatTotpSecret(env, callerRow.id, totpRow.secret_enc);
      if (secB32) {
        vr = await verifyTotpWindow(secB32, code, {
          algorithm: totpRow.algorithm || 'SHA-1',
          digits: Number(totpRow.digits || 6),
          period: Number(totpRow.period || 30),
          lastUsedStep: Number(totpRow.last_used_step || 0),
          nowMs
        });
      } else {
        await runDummyTotpWork(code);
      }
    } else {
      await runDummyTotpWork(code);
    }

    const failStepUp = async (msg = 'Invalid Authenticator code.', status = 401) => {
      const fIso = new Date(nowMs).toISOString();
      const lState = await bumpTotpLockCounter(env.DB, stepLockKey, nowMs, fIso);
      if (Number(lState.lockedUntilMs || 0) > nowMs) {
        const waitSec = Math.max(1, Math.ceil((Number(lState.lockedUntilMs) - nowMs) / 1000));
        return jsonResponse({
          ok: false,
          rate_limited: true,
          retry_after_sec: waitSec,
          error: `Too many failed step-up attempts. Please wait ${Math.max(1, Math.ceil(waitSec / 60))} minute(s).`
        }, 429, { 'Retry-After': String(waitSec) });
      }
      return jsonResponse({ ok: false, error: msg }, status);
    };

    if (!vr.ok || vr.matchedStep === null) {
      return failStepUp('Invalid Authenticator code.', 401);
    }

    let usedMethod = 'Authenticator (TOTP)';
    if (authMode === 'both' && hasBio) {
      const faceDesc = body && body.face_descriptor;
      if (!isValidFaceVec(faceDesc)) {
        return jsonResponse({
          ok: false,
          two_factor_face_required: true,
          error: 'Two-factor Face ID biometric verification is required.'
        }, 403);
      }
      const targetDist = bestRowFaceDist(faceDesc, callerRow.face_samples);
      if (!(targetDist <= 0.50)) {
        return failStepUp('Face ID biometric verification failed.', 401);
      }
      const allActive = (await env.DB.prepare("SELECT id, face_samples FROM users WHERE COALESCE(status, 'Active') != 'Suspended'").all()).results || [];
      for (const cand of allActive) {
        if (String(cand.id) === String(callerRow.id)) continue;
        const otherDist = bestRowFaceDist(faceDesc, cand.face_samples);
        if (otherDist < targetDist + 0.08) {
          return jsonResponse({ ok: false, error: 'Step-up verification must match the currently signed-in account.' }, 403);
        }
      }
      usedMethod = 'Face ID + Authenticator 2FA';
    }

    const nowIso = new Date(nowMs).toISOString();
    const burned = await burnTotpStepAtomic(env.DB, callerRow.id, vr.matchedStep, nowIso);
    if (!burned) {
      return failStepUp('Invalid Authenticator code.', 401);
    }

    await Promise.all([
      clearKeys(env.DB, [stepLockKey]),
      writeStepUpReceipt(env.DB, session.sid, callerRow.id, usedMethod)
    ]);

    const stepUpUser = hydrateUserRow(callerRow, true, true);
    await attachUserPasskeysMeta(env.DB, [stepUpUser], session);
    await attachUserTotpMeta(env.DB, [stepUpUser], session);
    return jsonResponse({
      ok: true,
      step_up: true,
      verify_only: true,
      method: usedMethod,
      user: stepUpUser
    });
  }

  if (action === 'login') {
    const email = String((body && body.email) || '').trim().toLowerCase();
    const code = String((body && body.code) || '').trim();
    const device = String((body && body.device) || 'Authenticator Sign-In').replace(/[\u0000-\u001f\u007f<>`]/g, ' ').trim().slice(0, 60) || 'Authenticator Sign-In';
    if (!code) {
      return jsonResponse({ ok: false, error: '6-digit Authenticator code is required.' }, 400);
    }

    const nowMs = Date.now();
    const totpIpKey = `rl:totp_ip:${ipHash}`;
    const totpEmIpKey = email ? `rl:totp_em_ip:${ipHash}:${email}` : '';
    const lockKeysTotp = totpEmIpKey ? [totpIpKey, totpEmIpKey] : [totpIpKey];
    const [totpLock, authLock] = await Promise.all([
      checkTotpLocks(env.DB, lockKeysTotp, nowMs),
      checkAuthLockout(env.DB, ipHash, email, false)
    ]);
    if (totpLock.locked || authLock.locked) {
      const waitSec = Math.max(totpLock.retryAfterSec || 0, authLock.retryAfterSec || 0, 1);
      return jsonResponse({
        ok: false,
        rate_limited: true,
        retry_after_sec: waitSec,
        error: `Too many failed sign-in attempts. Please wait ${Math.max(1, Math.ceil(waitSec / 60))} minute(s).`
      }, 429, { 'Retry-After': String(waitSec) });
    }

    const failLogin = async (errMsg = 'Invalid email or Authenticator code.', status = 401) => {
      const fIso = new Date(nowMs).toISOString();
      const bumpTasks = [
        bumpTotpLockCounter(env.DB, totpIpKey, nowMs, fIso),
        recordAuthFailure(env.DB, ipHash, email)
      ];
      if (totpEmIpKey) bumpTasks.push(bumpTotpLockCounter(env.DB, totpEmIpKey, nowMs, fIso));
      const [ipSt, authRes, emSt] = await Promise.all(bumpTasks);
      const maxTotpUntil = Math.max(Number(ipSt.lockedUntilMs || 0), Number((emSt && emSt.lockedUntilMs) || 0));
      const totpWait = maxTotpUntil > nowMs ? Math.ceil((maxTotpUntil - nowMs) / 1000) : 0;
      const authWait = authRes && authRes.throttled ? Number(authRes.retryAfterSec || 300) : 0;
      const waitSec = Math.max(totpWait, authWait);
      if (waitSec > 0) {
        return jsonResponse({
          ok: false,
          rate_limited: true,
          retry_after_sec: waitSec,
          error: `Too many failed sign-in attempts. Please wait ${Math.max(1, Math.ceil(waitSec / 60))} minute(s).`
        }, 429, { 'Retry-After': String(waitSec) });
      }
      return jsonResponse({ ok: false, error: errMsg }, status);
    };

    let row = null;
    let totpRow = null;
    let preVr = null;
    if (email) {
      row = await env.DB.prepare('SELECT * FROM users WHERE lower(email) = ?1 LIMIT 1').bind(email).first();
      totpRow = row
        ? await env.DB.prepare('SELECT * FROM user_totp WHERE user_id = ?1 LIMIT 1').bind(String(row.id)).first()
        : null;
    } else {
      const enrolledRows = (await env.DB.prepare(
        `SELECT u.*, ut.secret_enc AS _ut_secret_enc, ut.algorithm AS _ut_algorithm,
                ut.digits AS _ut_digits, ut.period AS _ut_period, ut.last_used_step AS _ut_last_used_step
         FROM user_totp ut
         JOIN users u ON u.id = ut.user_id
         WHERE COALESCE(u.status, 'Active') != 'Suspended' AND ut.secret_enc != ''`
      ).all()).results || [];
      const matches = [];
      for (const cand of enrolledRows) {
        if (!isTotpEligibleSeat(cand)) continue;
        const cSec = await decryptSeatTotpSecret(env, cand.id, cand._ut_secret_enc);
        if (!cSec) continue;
        const vr = await verifyTotpWindow(cSec, code, {
          algorithm: cand._ut_algorithm || 'SHA-1',
          digits: Number(cand._ut_digits || 6),
          period: Number(cand._ut_period || 30),
          lastUsedStep: Number(cand._ut_last_used_step || 0),
          nowMs
        });
        if (vr.ok && vr.matchedStep !== null) {
          matches.push({ cand, vr });
        }
      }
      if (matches.length > 1) {
        return jsonResponse({
          ok: false,
          email_required: true,
          error: 'Enter your work email to choose which account matches this code.'
        }, 400);
      }
      if (matches.length === 1) {
        const hit = matches[0].cand;
        preVr = matches[0].vr;
        row = hit;
        totpRow = {
          user_id: hit.id,
          secret_enc: hit._ut_secret_enc,
          algorithm: hit._ut_algorithm,
          digits: hit._ut_digits,
          period: hit._ut_period,
          last_used_step: hit._ut_last_used_step
        };
      }
    }

    if (!row || !isTotpEligibleSeat(row) || !totpRow || !totpRow.secret_enc) {
      await runDummyTotpWork(code);
      return failLogin(email ? 'Invalid email or Authenticator code.' : 'Invalid Authenticator code.', 401);
    }

    let vr = preVr;
    if (!vr) {
      const secB32 = await decryptSeatTotpSecret(env, row.id, totpRow.secret_enc);
      if (!secB32) {
        await runDummyTotpWork(code);
        return failLogin(email ? 'Invalid email or Authenticator code.' : 'Invalid Authenticator code.', 401);
      }
      vr = await verifyTotpWindow(secB32, code, {
        algorithm: totpRow.algorithm || 'SHA-1',
        digits: Number(totpRow.digits || 6),
        period: Number(totpRow.period || 30),
        lastUsedStep: Number(totpRow.last_used_step || 0),
        nowMs
      });
    }
    if (!vr.ok || vr.matchedStep === null) {
      return failLogin(email ? 'Invalid email or Authenticator code.' : 'Invalid Authenticator code.', 401);
    }

    // Check authMode ONLY after a valid TOTP code so unauthenticated callers cannot probe seat auth_mode.
    const hasBio = rowHasEnrolledFaceBio(row);
    const authMode = await getSeatAuthMode(env.DB, row);
    const browserUntrustedNow = (await isBrowserTrustRequired(request, env)) && !(await verifyBrowserTrustCookie(request, env));
    if (authMode === 'pin_only' || (authMode === 'face_only' && hasBio)) {
      if (!browserUntrustedNow) {
        return failLogin(authMode === 'pin_only' ? 'PIN sign-in active for this seat.' : 'This seat requires Face ID sign-in.', 401);
      }
      const nowIsoTrust = new Date(nowMs).toISOString();
      const burnedTrust = await burnTotpStepAtomic(env.DB, row.id, vr.matchedStep, nowIsoTrust);
      if (!burnedTrust) {
        return failLogin(email ? 'Invalid email or Authenticator code.' : 'Invalid Authenticator code.', 401);
      }
      await Promise.all([
        clearAuthFailure(env.DB, ipHash, row.email, {}),
        clearKeys(env.DB, lockKeysTotp)
      ]);
      const trustMsg = authMode === 'pin_only'
        ? 'Browser verified. Enter your Access PIN to sign in.'
        : 'Browser verified. Look at the camera for Face ID sign-in.';
      const trustOut = jsonResponse({
        ok: false,
        browser_trusted_now: true,
        second_factor_mode: authMode,
        email: row.email,
        error: trustMsg
      }, 401);
      try {
        const reqOriginUrl = url || (() => { try { return new URL(request.url); } catch (_) { return null; } })();
        const isHttps = Boolean(reqOriginUrl && reqOriginUrl.protocol === 'https:');
        const trustTok = await signBrowserTrustToken(env);
        trustOut.headers.append('Set-Cookie', buildBrowserTrustSetCookie(trustTok, isHttps));
      } catch (_) {}
      return trustOut;
    }

    let usedMethod = 'Authenticator (TOTP)';
    let confidenceVal = 100;
    if (authMode === 'both' && hasBio) {
      const faceDesc = body && body.face_descriptor;
      if (!isValidFaceVec(faceDesc)) {
        return jsonResponse({
          ok: false,
          two_factor_face_required: true,
          email: row.email,
          error: 'Two-factor Face ID biometric verification is required.'
        }, 401);
      }
      const targetDist = bestRowFaceDist(faceDesc, row.face_samples);
      if (!(targetDist <= 0.50)) {
        return failLogin('Face ID biometric verification failed.', 401);
      }
      const allActive = (await env.DB.prepare("SELECT id, face_samples FROM users WHERE COALESCE(status, 'Active') != 'Suspended'").all()).results || [];
      for (const cand of allActive) {
        if (String(cand.id) === String(row.id)) continue;
        const otherDist = bestRowFaceDist(faceDesc, cand.face_samples);
        if (otherDist + 1e-6 < targetDist) {
          return failLogin('Face ID matched a different enrolled seat.', 401);
        }
      }
      usedMethod = 'Face ID + Authenticator 2FA';
      confidenceVal = Math.max(55, Math.min(99.8, Math.round((1 - Number(targetDist) * 0.85) * 1000) / 10));
    }

    const nowIsoFull = new Date(nowMs).toISOString();
    const burned = await burnTotpStepAtomic(env.DB, row.id, vr.matchedStep, nowIsoFull);
    if (!burned) {
      return failLogin('Invalid email or Authenticator code.', 401);
    }
    return completeTotpSessionLogin(
      env,
      request,
      url,
      session,
      row,
      usedMethod,
      confidenceVal,
      device,
      ipHash,
      lockKeysTotp,
      nowMs
    );
  }

  if (action === 'push_vapid') {
    const vapid = await loadIsabiAuthPushVapid(env.DB);
    if (!vapid) {
      return replyJson({ ok: false, error: 'Authenticator Push VAPID key is not configured.' }, 503);
    }
    return replyJson({ ok: true, vapidPublicKey: String(vapid.publicKeyB64Url) });
  }

  if (action === 'push_register') {
    const accountIdent = String((body && (body.accountEmail || body.email || body.userId)) || '').trim().toLowerCase();
    const deviceId = String((body && body.deviceId) || '').trim();
    const enabled = !(body && body.enabled === false);
    const ts = Number((body && body.ts) || 0);
    const nonce = String((body && body.nonce) || '').trim();
    const sig = String((body && body.sig) || '').trim().toLowerCase();
    const sub = body && body.subscription && typeof body.subscription === 'object' ? body.subscription : {};
    const endpoint = String(sub.endpoint || (body && body.endpoint) || '').trim();
    const nowMs = Date.now();
    if (!accountIdent || !/^[A-Za-z0-9_.:-]{6,80}$/.test(deviceId) || !/^[a-f0-9]{64}$/.test(sig)) {
      return replyJson({ ok: false, error: 'Invalid push registration payload.' }, 400);
    }
    if (!Number.isFinite(ts) || Math.abs(nowMs - ts) > TOTP_PUSH_CLOCK_WINDOW_MS) {
      return replyJson({ ok: false, error: 'Registration signature expired.' }, 401);
    }
    const row = await env.DB.prepare('SELECT * FROM users WHERE lower(email) = ?1 OR lower(id) = ?1 LIMIT 1')
      .bind(accountIdent).first();
    const totpRow = row
      ? await env.DB.prepare('SELECT * FROM user_totp WHERE user_id = ?1 LIMIT 1').bind(String(row.id)).first()
      : null;
    if (!row || !isTotpEligibleSeat(row) || !totpRow || !totpRow.secret_enc) {
      return replyJson({ ok: false, error: 'Unauthorized device registration.' }, 401);
    }
    const secB32 = await decryptSeatTotpSecret(env, row.id, totpRow.secret_enc);
    const secBytes = secB32 ? decodeBase32(secB32) : null;
    if (!secBytes) {
      return replyJson({ ok: false, error: 'Unauthorized device registration.' }, 401);
    }
    const expected = await signIsabiHmacHex(
      secBytes,
      `bhf-push-reg-v1|isabi|${accountIdent}|${deviceId}|${ts}|${nonce}|${endpoint}`
    );
    if (!(await constantTimeEqual(sig, expected)) || !(await consumeIsabiPushNonce(env.DB, nonce, nowMs))) {
      return replyJson({ ok: false, error: 'Unauthorized device signature.' }, 401);
    }
    if (!enabled) {
      await env.DB.prepare('DELETE FROM user_totp_push WHERE user_id = ?1 AND device_id = ?2')
        .bind(String(row.id), deviceId).run();
      return replyJson({ ok: true, enabled: false, deviceId });
    }
    const epChk = validatePushEndpoint(endpoint);
    const p256dh = String((sub.keys && sub.keys.p256dh) || '').trim();
    const authSec = String((sub.keys && sub.keys.auth) || '').trim();
    if (!epChk.ok || p256dh.length < 40 || authSec.length < 12) {
      return replyJson({ ok: false, error: 'Invalid Web Push subscription.' }, 400);
    }
    const existing = (await env.DB.prepare(
      'SELECT device_id, updated_at FROM user_totp_push WHERE user_id = ?1 ORDER BY updated_at ASC'
    ).bind(String(row.id)).all()).results || [];
    if (!existing.some(d => d.device_id === deviceId) && existing.length >= TOTP_PUSH_MAX_DEVICES) {
      const dropN = existing.length - TOTP_PUSH_MAX_DEVICES + 1;
      for (let i = 0; i < dropN; i += 1) {
        await env.DB.prepare('DELETE FROM user_totp_push WHERE user_id = ?1 AND device_id = ?2')
          .bind(String(row.id), String(existing[i].device_id)).run();
      }
    }
    const label = String((body && body.label) || '').replace(/[\u0000-\u001f\u007f<>`]/g, '').trim().slice(0, 80);
    await env.DB.prepare(
      `INSERT INTO user_totp_push (user_id, device_id, endpoint, p256dh, auth, label, updated_at, last_push_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, '')
       ON CONFLICT(user_id, device_id) DO UPDATE SET
         last_push_at = CASE WHEN user_totp_push.endpoint = excluded.endpoint THEN user_totp_push.last_push_at ELSE '' END,
         endpoint = excluded.endpoint,
         p256dh = excluded.p256dh,
         auth = excluded.auth,
         label = excluded.label,
         updated_at = excluded.updated_at`
    ).bind(String(row.id), deviceId, epChk.url, p256dh, authSec, label, new Date(nowMs).toISOString()).run();
    return replyJson({ ok: true, enabled: true, deviceId });
  }

  if (action === 'push_start') {
    const purpose = String((body && body.purpose) || 'login').trim().toLowerCase();
    if (purpose !== 'login' && purpose !== 'step_up' && purpose !== 'seat_unlock') {
      return replyJson({ ok: false, error: 'Invalid challenge purpose.' }, 400);
    }
    const nowMs = Date.now();
    await env.DB.prepare('DELETE FROM user_totp_challenges WHERE expires_at_ms <= ?1').bind(nowMs - 300000).run();
    let row = null;
    let loginEmail = '';
    if (purpose === 'login') {
      let email = String((body && body.email) || '').trim().toLowerCase();
      const totpIpKey = `rl:totp_ip:${ipHash}`;
      const ipTotpLock = await checkTotpLocks(env.DB, [totpIpKey], nowMs);
      if (ipTotpLock.locked) {
        return replyJson({
          ok: false,
          rate_limited: true,
          retry_after_sec: ipTotpLock.retryAfterSec,
          error: `Too many failed sign-in attempts. Please wait ${Math.max(1, Math.ceil(ipTotpLock.retryAfterSec / 60))} minute(s).`
        }, 429, { 'Retry-After': String(ipTotpLock.retryAfterSec) });
      }
      // Per client IP, before any seat is looked up: the answer is the same for every email.
      const ipPushRl = await checkD1RateLimit(env, `push-start:${ipHash}`, TOTP_PUSH_LOGIN_IP_MAX, TOTP_PUSH_IP_WINDOW_SEC);
      if (!ipPushRl.allowed) {
        return replyJson({
          ok: false,
          rate_limited: true,
          retry_after_sec: 60,
          error: 'Too many phone approval requests from this network. Please wait a few minutes.'
        }, 429, { 'Retry-After': '60' });
      }
      if (!email) {
        // Seats with a push-enabled phone come first (unchanged). When no seat has one,
        // fall back to Authenticator-enrolled seats so a phone with Web Push off can still
        // approve from the Bell drawer (push_pending lists the real challenge).
        const pushSeats = (await env.DB.prepare(
          `SELECT u.* FROM users u
           JOIN user_totp ut ON ut.user_id = u.id
           JOIN user_totp_push up ON up.user_id = u.id
           WHERE COALESCE(u.status, 'Active') != 'Suspended' AND ut.secret_enc != ''
           GROUP BY u.id
           ORDER BY CASE WHEN u.id = 'u1' THEN 0 ELSE 1 END, u.id ASC
           LIMIT 5`
        ).all()).results || [];
        let eligSeats = pushSeats.filter(isTotpEligibleSeat);
        if (eligSeats.length === 0) {
          const totpSeats = (await env.DB.prepare(
            `SELECT u.* FROM users u
             JOIN user_totp ut ON ut.user_id = u.id
             WHERE COALESCE(u.status, 'Active') != 'Suspended' AND ut.secret_enc != ''
             ORDER BY CASE WHEN u.id = 'u1' THEN 0 ELSE 1 END, u.id ASC
             LIMIT 50`
          ).all()).results || [];
          eligSeats = totpSeats.filter(isTotpEligibleSeat);
        }
        if (eligSeats.length === 1) {
          row = eligSeats[0];
          email = String(row.email || '').trim().toLowerCase();
        } else if (eligSeats.length > 1) {
          return replyJson({ ok: false, email_required: true, error: 'Work email is required.' }, 400);
        }
      }
      if (email) {
        const totpEmIpKey = `rl:totp_em_ip:${ipHash}:${email}`;
        const [totpLock, authLock] = await Promise.all([
          checkTotpLocks(env.DB, [totpIpKey, totpEmIpKey], nowMs),
          checkAuthLockout(env.DB, ipHash, email, false)
        ]);
        if (totpLock.locked || authLock.locked) {
          const waitSec = Math.max(totpLock.retryAfterSec || 0, authLock.retryAfterSec || 0, 1);
          return replyJson({
            ok: false,
            rate_limited: true,
            retry_after_sec: waitSec,
            error: `Too many failed sign-in attempts. Please wait ${Math.max(1, Math.ceil(waitSec / 60))} minute(s).`
          }, 429, { 'Retry-After': String(waitSec) });
        }
        if (!row) {
          row = await env.DB.prepare('SELECT * FROM users WHERE lower(email) = ?1 LIMIT 1').bind(email).first();
        }
      }
      loginEmail = email;
    } else {
      if (!session || !session.sub) {
        return replyJson({ ok: false, error: 'Authentication required.' }, 401);
      }
      row = await env.DB.prepare('SELECT * FROM users WHERE id = ?1 LIMIT 1').bind(String(session.sub)).first();
    }

    const totpRow = row
      ? await env.DB.prepare('SELECT * FROM user_totp WHERE user_id = ?1 LIMIT 1').bind(String(row.id)).first()
      : null;
    let eligibleReal = Boolean(row && isTotpEligibleSeat(row) && totpRow && totpRow.secret_enc);
    const browserUntrustedPushStart = purpose === 'login' && (await isBrowserTrustRequired(request, env)) && !(await verifyBrowserTrustCookie(request, env));
    if (eligibleReal) {
      const hasBio = rowHasEnrolledFaceBio(row);
      const authMode = await getSeatAuthMode(env.DB, row);
      if ((authMode === 'pin_only' || (authMode === 'face_only' && hasBio)) && !browserUntrustedPushStart) {
        eligibleReal = false;
      }
    }
    const devices = eligibleReal
      ? ((await env.DB.prepare('SELECT device_id, endpoint, p256dh, auth FROM user_totp_push WHERE user_id = ?1')
          .bind(String(row.id)).all()).results || [])
      : [];
    const vapid = devices.length > 0 ? await loadIsabiAuthPushVapid(env.DB) : null;

    if (purpose !== 'login' && (!eligibleReal || devices.length === 0 || !vapid)) {
      if (!vapid && devices.length > 0) {
        return replyJson({ ok: false, error: 'Authenticator Push VAPID key is not configured.' }, 503);
      }
      return replyJson({ ok: false, noPushDevice: true, error: 'No push-enabled Authenticator registered for this account.' }, 404);
    }

    // A display hint only. Keep the full random challenge and number matching.
    const browser = /^[A-Z0-9]{6}$/.test(String(body.browserRef || '')) ? String(body.browserRef) : '';
    const challengeId = `ich_${crypto.randomUUID()}${browser ? '_' + browser : ''}`;
    const claimSecret = u8ToB64Url(crypto.getRandomValues(new Uint8Array(32)));
    const claimHash = await sha256HexIsabi(claimSecret);
    const { matchNumber, choices } = generateIsabiMatchChoices();
    const expiresAt = nowMs + TOTP_PUSH_TTL_MS;

    // Sign-in ('login'): an Authenticator-enrolled seat always gets a real challenge, even with no
    // push device or no VAPID key, so the phone's Bell drawer (push_pending) lists it after a
    // Refresh. Anything else gets a dummy keyed to '~d:' + a hash of the typed email (no real seat
    // id carries that prefix; dummies stay is_dummy = 1 everywhere). Both answer 200 with the same
    // fields and pushedDevices 1, and neither answers a per-seat 429 (admitUnauthPushStart): a busy
    // seat's start is quiet instead. Signed-in step_up / seat_unlock keep their 429s below: the
    // caller is that seat, so they reveal nothing to anyone else.
    let quiet = false;
    if (purpose === 'login') {
      const throttleSubject = eligibleReal
        ? String(row.id)
        : `~d:${(await sha256HexIsabi(`isabi-push-dummy-v1|${loginEmail}`)).slice(0, 32)}`;
      ({ quiet } = await admitUnauthPushStart(env.DB, throttleSubject, 'login', nowMs));
      if (!eligibleReal) {
        await runDummyTotpWork('000000');
        await env.DB.prepare(
          `INSERT INTO user_totp_challenges
           (challenge_id, user_id, purpose, match_number, choices_json, claim_hash, origin_url, status, is_dummy, approved_by_device, expires_at_ms, created_at_ms)
           VALUES (?1, ?2, 'login', ?3, ?4, ?5, ?6, 'pending', 1, '', ?7, ?8)`
        ).bind(challengeId, throttleSubject, matchNumber, JSON.stringify(choices), claimHash, selfOrigin, expiresAt, nowMs).run();
        return replyJson({ ok: true, challengeId, claimSecret, matchNumber, expiresAt, serverNowMs: Date.now(), pushedDevices: 1 });
      }
    } else {
      const subLock = await checkTotpLocks(env.DB, [`rl:totp_sub:${String(row.id)}`, `rl:totp_stepup:${String(row.id)}`], nowMs);
      if (subLock.locked) {
        return replyJson({
          ok: false,
          rate_limited: true,
          retry_after_sec: subLock.retryAfterSec,
          error: `Too many wrong attempts. Please wait ${Math.max(1, Math.ceil(subLock.retryAfterSec / 60))} minute(s).`
        }, 429, { 'Retry-After': String(subLock.retryAfterSec) });
      }
      const activeRows = (await env.DB.prepare(
        "SELECT created_at_ms FROM user_totp_challenges WHERE user_id = ?1 AND is_dummy = 0 AND purpose IN ('step_up', 'seat_unlock') AND status = 'pending' AND expires_at_ms > ?2 ORDER BY created_at_ms DESC"
      ).bind(String(row.id), nowMs).all()).results || [];
      if (activeRows.length > 0 && nowMs - Number(activeRows[0].created_at_ms || 0) < TOTP_PUSH_COOLDOWN_MS) {
        return replyJson({ ok: false, error: 'Wait a moment before sending another phone approval request.' }, 429, { 'Retry-After': '3' });
      }
      if (activeRows.length >= TOTP_PUSH_MAX_ACTIVE) {
        return replyJson({ ok: false, error: 'Too many open approval requests. Respond to an open prompt first.' }, 429, { 'Retry-After': '10' });
      }
    }

    await env.DB.prepare(
      `INSERT INTO user_totp_challenges
       (challenge_id, user_id, purpose, match_number, choices_json, claim_hash, origin_url, status, is_dummy, approved_by_device, expires_at_ms, created_at_ms)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'pending', 0, '', ?8, ?9)`
    ).bind(challengeId, String(row.id), purpose, matchNumber, JSON.stringify(choices), claimHash, selfOrigin, expiresAt, nowMs).run();

    const pushPayload = {
      type: 'bhf_auth_challenge',
      challengeId,
      backend: 'isabi',
      app: 'isabi',
      appLabel: browser ? `iSabi #${browser}` : 'ISABI Systems',
      accountEmail: String(row.email || row.id).toLowerCase(),
      purpose,
      originUrl: selfOrigin,
      choices,
      expiresAt
    };
    let pushedDevices = 0;
    const sentIso = new Date(nowMs).toISOString();
    for (const dev of (vapid && !quiet ? devices : [])) {
      try {
        const res = await sendEncryptedPush(
          { endpoint: dev.endpoint, keys: { p256dh: dev.p256dh, auth: dev.auth } },
          pushPayload,
          vapid,
          { ttl: 60, urgency: 'high' }
        );
        if (res && res.ok) {
          pushedDevices += 1;
          await env.DB.prepare('UPDATE user_totp_push SET last_push_at = ?1 WHERE user_id = ?2 AND device_id = ?3')
            .bind(sentIso, String(row.id), String(dev.device_id)).run();
        } else if (res && res.expired) {
          await env.DB.prepare('DELETE FROM user_totp_push WHERE user_id = ?1 AND device_id = ?2')
            .bind(String(row.id), String(dev.device_id)).run();
        }
      } catch (_) {}
    }
    return replyJson({
      ok: true,
      challengeId,
      claimSecret,
      matchNumber,
      expiresAt,
      serverNowMs: Date.now(),
      pushedDevices: purpose === 'login' ? 1 : pushedDevices
    });
  }

  if (action === 'push_pending') {
    const accountIdent = String((body && (body.accountEmail || body.email || body.userId)) || '').trim().toLowerCase();
    const deviceId = String((body && body.deviceId) || '').trim();
    const ts = Number((body && body.ts) || 0);
    const nonce = String((body && body.nonce) || '').trim();
    const sig = String((body && body.sig) || '').trim().toLowerCase();
    const nowMs = Date.now();
    if (!accountIdent || !/^[A-Za-z0-9_.:-]{6,80}$/.test(deviceId) || !/^[a-f0-9]{64}$/.test(sig)) {
      return replyJson({ ok: false, error: 'Invalid pending request.' }, 400);
    }
    if (!Number.isFinite(ts) || Math.abs(nowMs - ts) > TOTP_PUSH_CLOCK_WINDOW_MS) {
      return replyJson({ ok: false, error: 'Signature timestamp expired.' }, 401);
    }
    const row = await env.DB.prepare('SELECT * FROM users WHERE lower(email) = ?1 OR lower(id) = ?1 LIMIT 1')
      .bind(accountIdent).first();
    const totpRow = row
      ? await env.DB.prepare('SELECT * FROM user_totp WHERE user_id = ?1 LIMIT 1').bind(String(row.id)).first()
      : null;
    const secB32 = row && totpRow ? await decryptSeatTotpSecret(env, row.id, totpRow.secret_enc) : '';
    const secBytes = secB32 ? decodeBase32(secB32) : null;
    if (!secBytes) {
      return replyJson({ ok: false, error: 'Unauthorized device.' }, 401);
    }
    const expected = await signIsabiHmacHex(
      secBytes,
      `bhf-push-pend-v1|isabi|${accountIdent}|${deviceId}|${ts}|${nonce}`
    );
    if (!(await constantTimeEqual(sig, expected)) || !(await consumeIsabiPushNonce(env.DB, nonce, nowMs))) {
      return replyJson({ ok: false, error: 'Unauthorized device signature.' }, 401);
    }
    const rows = (await env.DB.prepare(
      `SELECT challenge_id, purpose, choices_json, origin_url, expires_at_ms, created_at_ms
       FROM user_totp_challenges
       WHERE user_id = ?1 AND is_dummy = 0 AND status = 'pending' AND expires_at_ms > ?2
       ORDER BY created_at_ms DESC LIMIT 10`
    ).bind(String(row.id), nowMs).all()).results || [];
    const challenges = rows.map(r => {
      let choices = [];
      try { choices = JSON.parse(String(r.choices_json || '[]')); } catch (_) {}
      return {
        challengeId: String(r.challenge_id),
        backend: 'isabi',
        app: 'isabi',
        appLabel: /_[A-Z0-9]{6}$/.test(r.challenge_id) ? `iSabi #${r.challenge_id.slice(-6)}` : 'ISABI Systems',
        accountEmail: String(row.email || row.id).toLowerCase(),
        purpose: String(r.purpose || 'login'),
        originUrl: String(r.origin_url || selfOrigin),
        choices,
        expiresAt: Number(r.expires_at_ms),
        createdAt: Number(r.created_at_ms)
      };
    });
    return replyJson({ ok: true, activeSessions: true, challenges });
  }

  if (action === 'push_respond') {
    const challengeId = String((body && body.challengeId) || '').trim();
    const decision = String((body && (body.decision || body.action)) || '').trim().toLowerCase();
    const choice = body && body.choice !== undefined && body.choice !== null ? String(body.choice).trim() : '';
    const deviceId = String((body && body.deviceId) || '').trim();
    const ts = Number((body && body.ts) || 0);
    const sig = String((body && body.sig) || '').trim().toLowerCase();
    const nowMs = Date.now();
    if (!challengeId || (decision !== 'approve' && decision !== 'deny') || !/^[A-Za-z0-9_.:-]{6,80}$/.test(deviceId) || !/^[a-f0-9]{64}$/.test(sig)) {
      return replyJson({ ok: false, error: 'Invalid approval response.' }, 400);
    }
    if (!Number.isFinite(ts) || Math.abs(nowMs - ts) > TOTP_PUSH_CLOCK_WINDOW_MS) {
      return replyJson({ ok: false, error: 'Signature timestamp expired.' }, 401);
    }
    const cRow = await env.DB.prepare('SELECT * FROM user_totp_challenges WHERE challenge_id = ?1 LIMIT 1')
      .bind(challengeId).first();
    if (!cRow || Number(cRow.is_dummy) === 1 || !cRow.user_id) {
      return replyJson({ ok: false, error: 'Approval request not found.' }, 404);
    }
    const row = await env.DB.prepare('SELECT * FROM users WHERE id = ?1 LIMIT 1').bind(String(cRow.user_id)).first();
    const totpRow = row
      ? await env.DB.prepare('SELECT * FROM user_totp WHERE user_id = ?1 LIMIT 1').bind(String(row.id)).first()
      : null;
    const secB32 = row && totpRow ? await decryptSeatTotpSecret(env, row.id, totpRow.secret_enc) : '';
    const secBytes = secB32 ? decodeBase32(secB32) : null;
    if (!secBytes) {
      return replyJson({ ok: false, error: 'Unauthorized device.' }, 401);
    }
    const expected = await signIsabiHmacHex(
      secBytes,
      `bhf-push-resp-v1|isabi|${challengeId}|${decision}|${choice}|${deviceId}|${ts}`
    );
    if (!(await constantTimeEqual(sig, expected))) {
      return replyJson({ ok: false, error: 'Unauthorized device signature.' }, 401);
    }
    const decisionConflict = current => {
      if (!current || Number(current.is_dummy) !== 0 || current.user_id !== cRow.user_id) {
        return replyJson({ ok: false, error: 'Approval request not found.' }, 404);
      }
      if (current.status !== 'pending') {
        return replyJson({ ok: false, status: current.status, error: 'Approval request already completed.' }, 409);
      }
      if (Number(current.expires_at_ms || 0) <= Date.now() || current.expired) {
        return replyJson({ ok: false, status: 'expired', error: 'Approval request expired.' }, 410);
      }
      return null;
    };
    const conflict = decisionConflict(cRow);
    if (conflict) return conflict;
    const subLockKey = `rl:totp_sub:${String(row.id)}`;
    const lockSt = await checkTotpLocks(env.DB, [subLockKey], nowMs);
    if (lockSt.locked) {
      return replyJson({ ok: false, rate_limited: true, retry_after_sec: lockSt.retryAfterSec, error: 'Locked due to wrong attempts.' }, 429);
    }
    const wrongNumber = decision === 'approve' && !(await constantTimeEqual(choice, String(cRow.match_number || '')));
    const status = decision === 'deny' || wrongNumber ? 'denied' : 'approved';
    // Check expiry on the database clock at mutation time, including time spent queued.
    // Only the winning decision may acknowledge success or affect the attempt counter.
    const dbNowMs = "ROUND((julianday('now') - 2440587.5) * 86400000)";
    const upd = await env.DB.prepare(
      `UPDATE user_totp_challenges SET status = ?1, approved_by_device = ?2
       WHERE challenge_id = ?3 AND user_id = ?4 AND status = 'pending' AND is_dummy = 0
         AND expires_at_ms > ${dbNowMs}`
    ).bind(status, deviceId, challengeId, cRow.user_id).run();
    if (upd?.meta?.changes !== 1) {
      const current = await env.DB.prepare(
        `SELECT user_id, is_dummy, status, expires_at_ms, expires_at_ms <= ${dbNowMs} AS expired
         FROM user_totp_challenges WHERE challenge_id = ?1`
      ).bind(challengeId).first();
      return decisionConflict(current) || replyJson({ ok: false, error: 'Could not confirm approval response.' }, 503);
    }
    if (decision === 'deny') return replyJson({ ok: true, status });
    if (wrongNumber) {
      const lState = await bumpTotpLockCounter(env.DB, subLockKey, nowMs, new Date(nowMs).toISOString());
      if (Number(lState.lockedUntilMs || 0) > nowMs) {
        const w = Math.max(1, Math.ceil((Number(lState.lockedUntilMs) - nowMs) / 1000));
        return replyJson({ ok: false, status, rate_limited: true, retry_after_sec: w, error: 'Too many wrong attempts.' }, 429);
      }
      return replyJson({ ok: false, status, error: 'Wrong number selected, approval denied.' }, 401);
    }
    await Promise.all([
      env.DB.prepare('UPDATE user_totp SET last_used_at = ?1 WHERE user_id = ?2')
        .bind(new Date(nowMs).toISOString(), String(row.id)).run(),
      clearKeys(env.DB, [subLockKey])
    ]);
    return replyJson({ ok: true, status: 'approved' });
  }

  if (action === 'push_poll' || action === 'push_cancel') {
    const challengeId = String((body && body.challengeId) || '').trim();
    const claimSecret = String((body && body.claimSecret) || '').trim();
    if (!challengeId || claimSecret.length < 16) {
      return jsonResponse({ ok: false, error: 'Invalid poll request.' }, 400);
    }
    const cRow = await env.DB.prepare('SELECT * FROM user_totp_challenges WHERE challenge_id = ?1 LIMIT 1')
      .bind(challengeId).first();
    if (!cRow) {
      return jsonResponse({ ok: false, status: 'expired', error: 'Challenge not found.' }, 404);
    }
    const candHash = await sha256HexIsabi(claimSecret);
    if (!(await constantTimeEqual(candHash, String(cRow.claim_hash || '')))) {
      return jsonResponse({ ok: false, error: 'Invalid claim secret.' }, 401);
    }
    const nowMs = Date.now();
    if (action === 'push_poll' && Number(cRow.is_dummy) === 1) {
      return jsonResponse({ ok: true, status: Number(cRow.expires_at_ms || 0) <= nowMs ? 'expired' : 'pending' });
    }
    if (action === 'push_cancel' && cRow.purpose !== 'login' && cRow.purpose !== 'step_up') {
      return jsonResponse({ ok: false, error: 'Invalid approval purpose.' }, 400);
    }
    const purpose = String(cRow.purpose || 'login');
    if (purpose !== 'login' && (!session || String(session.sub || '') !== String(cRow.user_id || ''))) {
      return jsonResponse({ ok: false, error: 'Authentication required for this approval.' }, 401);
    }
    if (action === 'push_cancel') {
      // Race both phone approval and browser claim in one write. Hide retired
      // requests like dummies and never reveal whether the write won.
      await env.DB.prepare(
        `UPDATE user_totp_challenges SET status = 'denied', is_dummy = 1
         WHERE challenge_id = ?1 AND claim_hash = ?2 AND purpose = ?3 AND user_id = ?4
           AND status IN ('pending', 'approved')`
      ).bind(challengeId, candHash, purpose, cRow.user_id).run();
      return jsonResponse({ ok: true });
    }
    if (cRow.status === 'claimed') {
      return jsonResponse({ ok: false, status: 'claimed', error: 'Challenge already claimed.' }, 409);
    }
    if (cRow.status === 'denied') {
      return jsonResponse({ ok: true, status: 'denied' });
    }
    if (Number(cRow.expires_at_ms || 0) <= nowMs) {
      return jsonResponse({ ok: true, status: 'expired' });
    }
    if (cRow.status === 'pending') {
      return jsonResponse({ ok: true, status: 'pending' });
    }
    const row = await env.DB.prepare('SELECT * FROM users WHERE id = ?1 LIMIT 1').bind(String(cRow.user_id)).first();
    if (!row || !isTotpEligibleSeat(row)) {
      return jsonResponse({ ok: true, status: 'denied' });
    }
    const hasBio = rowHasEnrolledFaceBio(row);
    const authMode = await getSeatAuthMode(env.DB, row);
    const browserUntrustedPushPoll = purpose === 'login' && (await isBrowserTrustRequired(request, env)) && !(await verifyBrowserTrustCookie(request, env));
    if (authMode === 'pin_only' || (authMode === 'face_only' && hasBio)) {
      if (browserUntrustedPushPoll) {
        const claimedTrust = await env.DB.prepare(
          "UPDATE user_totp_challenges SET status = 'claimed' WHERE challenge_id = ?1 AND status = 'approved'"
        ).bind(challengeId).run();
        if (!claimedTrust || !claimedTrust.meta || claimedTrust.meta.changes !== 1) {
          return jsonResponse({ ok: false, status: 'claimed', error: 'Challenge already claimed.' }, 409);
        }
        const pollEmail = String(row.email || '').trim().toLowerCase();
        await Promise.all([
          clearAuthFailure(env.DB, ipHash, pollEmail, {}),
          clearKeys(env.DB, [`rl:totp_ip:${ipHash}`, ...(pollEmail ? [`rl:totp_em_ip:${ipHash}:${pollEmail}`] : [])])
        ]);
        const trustMsg = authMode === 'pin_only'
          ? 'Browser verified. Enter your Access PIN to sign in.'
          : 'Browser verified. Look at the camera for Face ID sign-in.';
        const trustOut = jsonResponse({
          ok: false,
          browser_trusted_now: true,
          second_factor_mode: authMode,
          email: row.email,
          error: trustMsg
        }, 401);
        try {
          const reqOriginUrl = url || (() => { try { return new URL(request.url); } catch (_) { return null; } })();
          const isHttps = Boolean(reqOriginUrl && reqOriginUrl.protocol === 'https:');
          const trustTok = await signBrowserTrustToken(env);
          trustOut.headers.append('Set-Cookie', buildBrowserTrustSetCookie(trustTok, isHttps));
        } catch (_) {}
        return trustOut;
      }
      await env.DB.prepare(
        "UPDATE user_totp_challenges SET status = 'denied' WHERE challenge_id = ?1 AND status = 'approved'"
      ).bind(challengeId).run();
      return jsonResponse({ ok: true, status: 'denied' });
    }
    let usedMethod = 'Authenticator Push (Number Match)';
    let confidenceVal = 100;
    if (authMode === 'both' && hasBio && (purpose === 'login' || purpose === 'step_up')) {
      const faceDesc = body && body.face_descriptor;
      if (!isValidFaceVec(faceDesc)) {
        return jsonResponse({
          ok: false,
          two_factor_face_required: true,
          email: row.email,
          error: 'Two-factor Face ID biometric verification is required.'
        }, purpose === 'login' ? 401 : 403);
      }
      const targetDist = bestRowFaceDist(faceDesc, row.face_samples);
      if (!(targetDist <= 0.50)) {
        await env.DB.prepare(
          "UPDATE user_totp_challenges SET status = 'denied' WHERE challenge_id = ?1 AND status = 'approved'"
        ).bind(challengeId).run();
        const em = String(row.email || '').trim().toLowerCase();
        if (em) await recordAuthFailure(env.DB, ipHash, em);
        return jsonResponse({ ok: false, error: 'Face ID biometric verification failed.' }, 401);
      }
      const allActive = (await env.DB.prepare("SELECT id, face_samples FROM users WHERE COALESCE(status, 'Active') != 'Suspended'").all()).results || [];
      for (const cand of allActive) {
        if (String(cand.id) === String(row.id)) continue;
        const otherDist = bestRowFaceDist(faceDesc, cand.face_samples);
        if (otherDist + (purpose === 'login' ? 1e-6 : 0.08) < targetDist) {
          await env.DB.prepare(
            "UPDATE user_totp_challenges SET status = 'denied' WHERE challenge_id = ?1 AND status = 'approved'"
          ).bind(challengeId).run();
          return jsonResponse({
            ok: false,
            error: purpose === 'login' ? 'Face ID matched a different enrolled seat.' : 'Step-up verification must match the currently signed-in account.'
          }, purpose === 'login' ? 401 : 403);
        }
      }
      usedMethod = 'Face ID + Authenticator Push 2FA';
      confidenceVal = Math.max(55, Math.min(99.8, Math.round((1 - Number(targetDist) * 0.85) * 1000) / 10));
    }
    const claimed = await env.DB.prepare(
      "UPDATE user_totp_challenges SET status = 'claimed' WHERE challenge_id = ?1 AND status = 'approved'"
    ).bind(challengeId).run();
    if (!claimed || !claimed.meta || claimed.meta.changes !== 1) {
      return jsonResponse({ ok: false, status: 'claimed', error: 'Challenge already claimed.' }, 409);
    }
    if (purpose === 'login') {
      const device = String((body && body.device) || 'Authenticator Push Sign-In').replace(/[\u0000-\u001f\u007f<>`]/g, ' ').trim().slice(0, 60) || 'Authenticator Push Sign-In';
      const email = String(row.email || '').trim().toLowerCase();
      return completeTotpSessionLogin(
        env,
        request,
        url,
        session,
        row,
        usedMethod,
        confidenceVal,
        device,
        ipHash,
        [`rl:totp_ip:${ipHash}`, `rl:totp_em_ip:${ipHash}:${email}`],
        nowMs,
        { status: 'approved' }
      );
    }
    if (purpose === 'step_up') {
      await writeStepUpReceipt(env.DB, session.sid, row.id, usedMethod);
      const stepUpUser = hydrateUserRow(row, true, true);
      await attachUserPasskeysMeta(env.DB, [stepUpUser], session);
      await attachUserTotpMeta(env.DB, [stepUpUser], session);
      return jsonResponse({
        ok: true,
        status: 'approved',
        step_up: true,
        verify_only: true,
        method: usedMethod,
        user: stepUpUser
      });
    }
    return jsonResponse({ ok: true, status: 'approved', seat_unlocked: true });
  }

  if (action === 'push_test') {
    if (!session) return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
    const reqUid = String((body && body.user_id) || '').trim();
    if (reqUid && reqUid !== String(session.sub || '')) {
      return jsonResponse({ ok: false, error: 'Test push notifications may only be sent for your own seat.' }, 403);
    }
    if (!(await hasFreshStepUpReceipt(env.DB, session.sid, String(session.sub || '')))) {
      return jsonResponse({
        ok: false,
        step_up_required: true,
        error: 'Complete fresh Step-Up verification before sending a test push.'
      }, 403);
    }
    const callerRow = await env.DB.prepare('SELECT * FROM users WHERE id = ?1 LIMIT 1').bind(String(session.sub || '')).first();
    const totpRow = callerRow
      ? await env.DB.prepare('SELECT * FROM user_totp WHERE user_id = ?1 LIMIT 1').bind(String(callerRow.id)).first()
      : null;
    if (!callerRow || !isTotpEligibleSeat(callerRow) || !totpRow || !totpRow.secret_enc) {
      return jsonResponse({ ok: false, error: 'Authenticator is not enrolled for this seat.' }, 403);
    }
    const testRes = await sendTestPushToSeatDevices(env, callerRow, Date.now());
    if (testRes.errStatus) {
      const errObj = { ok: false, error: testRes.errMsg };
      if (testRes.noPushDevice) errObj.noPushDevice = true;
      return jsonResponse(errObj, testRes.errStatus, testRes.retryAfter ? { 'Retry-After': testRes.retryAfter } : {});
    }
    const userOut = hydrateUserRow(callerRow, true, false);
    await attachUserPasskeysMeta(env.DB, [userOut], session);
    await attachUserTotpMeta(env.DB, [userOut], session);
    return jsonResponse({
      ok: true,
      attempted: testRes.attempted,
      delivered: testRes.delivered,
      pruned: testRes.pruned,
      push_device_count: testRes.push_device_count,
      last_push_at: testRes.last_push_at,
      user: userOut
    });
  }

  if (action === 'push_clear') {
    if (!session) return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
    const targetUid = String((body && body.user_id) || session.sub || '').trim();
    if (!targetUid) return jsonResponse({ ok: false, error: 'Seat user_id is required.' }, 400);
    if (targetUid !== String(session.sub || '') && !isOwnerOrFullGroupSession(session)) {
      return jsonResponse({ ok: false, error: 'Not authorized to clear paired phones for another user seat.' }, 403);
    }
    if (!(await hasFreshStepUpReceipt(env.DB, session.sid, String(session.sub || '')))) {
      return jsonResponse({
        ok: false,
        step_up_required: true,
        error: 'Complete fresh Step-Up verification before clearing paired phones.'
      }, 403);
    }
    const delRes = await env.DB.prepare('DELETE FROM user_totp_push WHERE user_id = ?1').bind(targetUid).run();
    await env.DB.prepare("DELETE FROM user_totp_challenges WHERE user_id = ?1 AND status = 'pending'").bind(targetUid).run();
    const cleared = Number((delRes && delRes.meta && delRes.meta.changes) || 0);
    let userOut = null;
    if (targetUid === String(session.sub || '')) {
      const selfRow = await env.DB.prepare('SELECT * FROM users WHERE id = ?1 LIMIT 1').bind(targetUid).first();
      if (selfRow) {
        userOut = hydrateUserRow(selfRow, true, false);
        await attachUserPasskeysMeta(env.DB, [userOut], session);
        await attachUserTotpMeta(env.DB, [userOut], session);
      }
    }
    return jsonResponse({
      ok: true,
      cleared,
      revoked_push_user_id: targetUid,
      push_device_count: 0,
      last_push_at: '',
      user: userOut
    });
  }

  if (action === 'push_active_sessions' || action === 'push_revoke_session') {
    const revoke = action === 'push_revoke_session';
    const sid = String(body.sid || '');
    if (revoke && (!/^[a-f0-9]{32}$/.test(sid) || body.untrust !== false)) {
      return replyJson({ ok: false, error: 'Invalid session request.' }, 400);
    }
    const auth = await verifyIsabiCrossOriginPushDevice(env, body, ({ accountIdent, deviceId, ts, nonce }) =>
      revoke
        ? `bhf-revoke-sess-v1|isabi|${accountIdent}|${deviceId}|${sid}|0|${ts}|${nonce}`
        : `bhf-conn-dev-v1|isabi|${accountIdent}|${deviceId}|${ts}|${nonce}`);
    if (auth.errStatus) return replyJson({ ok: false, error: auth.errMsg }, auth.errStatus);
    const uid = String(auth.row.id);
    // Only this enrolled account's browser sessions. Never return a raw session id, IP or token.
    const rows = (await env.DB.prepare(
      `SELECT id, device, method, logged_in_at FROM auth_sessions
       WHERE user_id = ?1 AND id LIKE 'sess-%' AND method != 'Owner Impersonation'
         AND datetime(logged_in_at) > datetime(?2, 'unixepoch', '-14 days')
       ORDER BY logged_in_at DESC LIMIT 101`
    ).bind(uid, Math.floor(auth.nowMs / 1000)).all()).results || [];
    const handles = await Promise.all(rows.map(r => sha256HexIsabi(`isabi-session-v1|${uid}|${r.id}`).then(h => h.slice(0, 32))));
    if (revoke) {
      const selected = rows[handles.indexOf(sid)];
      if (!selected) return replyJson({ ok: false, error: 'Session no longer available.' }, 404);
      const result = await env.DB.prepare('DELETE FROM auth_sessions WHERE id = ?1 AND user_id = ?2')
        .bind(selected.id, uid).run();
      if (!result.meta?.changes) return replyJson({ ok: false, error: 'Session already ended.' }, 404);
      await env.DB.prepare('DELETE FROM edge_kv_store WHERE doc_key = ?1').bind(`stepup_ok:${selected.id}`).run();
      return replyJson({ ok: true });
    }
    const sessions = rows.slice(0, 100).map((r, i) => {
      const createdAt = Date.parse(r.logged_in_at.replace(' ', 'T').replace(/Z$/, '') + 'Z');
      return {
        sid: handles[i], seatEmail: auth.row.email, appLabel: 'iSabi',
        device: String(r.device || 'Browser').slice(0, 58) + ' / ' + handles[i].slice(0, 6).toUpperCase(),
        methodLabel: r.method, createdAt, expiresAt: createdAt + 14 * 86400000
      };
    });
    const paired = (await env.DB.prepare(
      'SELECT device_id, label, updated_at, last_push_at FROM user_totp_push WHERE user_id = ?1'
    ).bind(uid).all()).results || [];
    const phones = await Promise.all(paired.map(async p => ({
      deviceTag: (await sha256HexIsabi(`bhf-dev:${p.device_id}`)).slice(0, 16),
      label: p.label, appLabels: ['iSabi'], isCurrentDevice: p.device_id === auth.deviceId,
      updatedAt: Date.parse(p.updated_at) || 0, lastPushAt: Date.parse(p.last_push_at) || 0
    })));
    return replyJson({ ok: true, sessions, phones, partial: rows.length > 100 });
  }

  if (action === 'push_device_status') {
    const auth = await verifyIsabiCrossOriginPushDevice(
      env,
      body,
      ({ accountIdent, deviceId, ts, nonce }) => `bhf-push-stat-v1|isabi|${accountIdent}|${deviceId}|${ts}|${nonce}`
    );
    if (auth.errStatus) return replyJson({ ok: false, error: auth.errMsg }, auth.errStatus);
    const rows = (await env.DB.prepare(
      'SELECT device_id, updated_at, last_push_at FROM user_totp_push WHERE user_id = ?1'
    ).bind(String(auth.row.id)).all()).results || [];
    const deviceTags = await Promise.all(
      rows.map(r => sha256HexIsabi(`bhf-dev:${String(r.device_id)}`).then(h => h.slice(0, 16)))
    );
    let lastPushAtMs = 0;
    let lastUpdatedAtMs = 0;
    for (const r of rows) {
      const lp = r.last_push_at ? Date.parse(String(r.last_push_at)) : 0;
      const lu = r.updated_at ? Date.parse(String(r.updated_at)) : 0;
      if (Number.isFinite(lp) && lp > lastPushAtMs) lastPushAtMs = lp;
      if (Number.isFinite(lu) && lu > lastUpdatedAtMs) lastUpdatedAtMs = lu;
    }
    return replyJson({
      ok: true,
      activeSessions: true,
      deviceCount: rows.length,
      deviceTags,
      currentRegistered: rows.some(r => String(r.device_id) === auth.deviceId),
      lastPushAtMs,
      lastUpdatedAtMs
    });
  }

  if (action === 'push_device_test') {
    const auth = await verifyIsabiCrossOriginPushDevice(
      env,
      body,
      ({ accountIdent, deviceId, ts, nonce }) => `bhf-push-test-v1|isabi|${accountIdent}|${deviceId}|${ts}|${nonce}`
    );
    if (auth.errStatus) return replyJson({ ok: false, error: auth.errMsg }, auth.errStatus);
    const testRes = await sendTestPushToSeatDevices(env, auth.row, auth.nowMs);
    if (testRes.errStatus) {
      const errObj = { ok: false, error: testRes.errMsg };
      if (testRes.noPushDevice) errObj.noPushDevice = true;
      return replyJson(errObj, testRes.errStatus, testRes.retryAfter ? { 'Retry-After': testRes.retryAfter } : {});
    }
    return replyJson({
      ok: true,
      attempted: testRes.attempted,
      delivered: testRes.delivered,
      pruned: testRes.pruned,
      deviceCount: testRes.push_device_count,
      lastPushAtMs: testRes.last_push_at_ms
    });
  }

  if (action === 'push_device_clear') {
    const mode = String((body && body.mode) || 'all').trim().toLowerCase();
    if (mode !== 'all' && mode !== 'others') {
      return replyJson({ ok: false, error: 'Invalid clear mode.' }, 400);
    }
    const auth = await verifyIsabiCrossOriginPushDevice(
      env,
      body,
      ({ accountIdent, deviceId, ts, nonce }) => `bhf-push-clr-v1|isabi|${accountIdent}|${deviceId}|${mode}|${ts}|${nonce}`
    );
    if (auth.errStatus) return replyJson({ ok: false, error: auth.errMsg }, auth.errStatus);
    const uid = String(auth.row.id);
    const delRes = mode === 'all'
      ? await env.DB.prepare('DELETE FROM user_totp_push WHERE user_id = ?1').bind(uid).run()
      : await env.DB.prepare('DELETE FROM user_totp_push WHERE user_id = ?1 AND device_id != ?2').bind(uid, auth.deviceId).run();
    if (mode === 'all') {
      await env.DB.prepare("DELETE FROM user_totp_challenges WHERE user_id = ?1 AND status = 'pending'").bind(uid).run();
    }
    const remRow = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM user_totp_push WHERE user_id = ?1').bind(uid).first();
    return replyJson({
      ok: true,
      mode,
      cleared: Number((delRes && delRes.meta && delRes.meta.changes) || 0),
      deviceCount: remRow ? Number(remRow.cnt || 0) : 0
    });
  }

  if (action === 'build_bootstrap_enroll') {
    const hasOrigOrCookie = Boolean(request.headers.get('Origin') || request.headers.get('Cookie'));
    if (!session || session.build_ticket !== true || String(session.sid || '') !== 'build-ticket' || String(session.sub || '') !== 'u1' || hasOrigOrCookie) {
      return jsonResponse({ ok: false, error: 'Build ticket required.' }, 403);
    }
    const forceRotate = Boolean(body && body.force === true);
    const nowIso = new Date().toISOString();
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS kiosk_totp (
         site_key TEXT NOT NULL,
         scope TEXT NOT NULL,
         subject_id TEXT NOT NULL,
         subject_name TEXT NOT NULL DEFAULT '',
         role TEXT NOT NULL DEFAULT 'supervisor',
         secret_enc TEXT NOT NULL DEFAULT '',
         algorithm TEXT NOT NULL DEFAULT 'SHA-256',
         digits INTEGER NOT NULL DEFAULT 6,
         period INTEGER NOT NULL DEFAULT 30,
         last_used_step INTEGER NOT NULL DEFAULT 0,
         active INTEGER NOT NULL DEFAULT 1,
         rev INTEGER NOT NULL DEFAULT 1,
         created_at TEXT NOT NULL DEFAULT '',
         updated_at TEXT NOT NULL DEFAULT '',
         last_used_at TEXT NOT NULL DEFAULT '',
         PRIMARY KEY (site_key, scope, subject_id)
       )`
    ).run();

    const u1Row = await env.DB.prepare('SELECT * FROM users WHERE id = ?1 LIMIT 1').bind('u1').first();
    if (!u1Row || !isTotpEligibleSeat(u1Row)) {
      return jsonResponse({ ok: false, error: 'Owner seat u1 not found.' }, 404);
    }
    const exU1 = await env.DB.prepare('SELECT * FROM user_totp WHERE user_id = ?1 LIMIT 1').bind('u1').first();
    let u1Secret = (!forceRotate && exU1 && exU1.secret_enc) ? await decryptSeatTotpSecret(env, 'u1', exU1.secret_enc) : '';
    let u1Alg = (!forceRotate && exU1 && exU1.algorithm) ? String(exU1.algorithm) : 'SHA-256';
    let u1Digits = (!forceRotate && exU1 && exU1.digits) ? Number(exU1.digits) : 6;
    let u1Period = (!forceRotate && exU1 && exU1.period) ? Number(exU1.period) : 30;
    if (!u1Secret) {
      u1Secret = generateTotpSecret();
      u1Alg = 'SHA-256';
      u1Digits = 6;
      u1Period = 30;
      const u1Enc = await encryptSeatTotpSecret(env, 'u1', u1Secret);
      await env.DB.prepare(
        `INSERT OR REPLACE INTO user_totp
         (user_id, secret_enc, algorithm, digits, period, last_used_step, created_at, last_used_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6, '')`
      ).bind('u1', u1Enc, u1Alg, u1Digits, u1Period, nowIso).run();
    }

    const ensureKioskWildcard = async (scope, subjectId, subjectName, roleName) => {
      const ex = await env.DB.prepare(
        'SELECT * FROM kiosk_totp WHERE site_key = ?1 AND scope = ?2 AND subject_id = ?3 LIMIT 1'
      ).bind('*', scope, subjectId).first();
      let secB32 = (!forceRotate && ex && Number(ex.active) !== 0 && ex.secret_enc)
        ? await decryptBootstrapKioskSecret(env, '*', scope, subjectId, ex.secret_enc)
        : '';
      const alg = (!forceRotate && ex && ex.algorithm && secB32) ? String(ex.algorithm) : 'SHA-256';
      const digits = (!forceRotate && ex && ex.digits && secB32) ? Number(ex.digits) : 6;
      const period = (!forceRotate && ex && ex.period && secB32) ? Number(ex.period) : 30;
      if (!secB32) {
        secB32 = generateTotpSecret();
        const enc = await encryptBootstrapKioskSecret(env, '*', scope, subjectId, secB32);
        const nextRev = ex ? (Number(ex.rev || 1) + 1) : 1;
        await env.DB.prepare(
          `INSERT OR REPLACE INTO kiosk_totp (
             site_key, scope, subject_id, subject_name, role, secret_enc, algorithm, digits, period,
             last_used_step, active, rev, created_at, updated_at, last_used_at
           ) VALUES ('*', ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, 1, ?9, ?10, ?10, '')`
        ).bind(scope, subjectId, subjectName, roleName, enc, alg, digits, period, nextRev, nowIso).run();
      }
      return { secret: secB32, algorithm: alg, digits, period, subjectId, subjectName, siteKey: '*' };
    };

    const posItem = await ensureKioskWildcard('pos', 'fleet_pos', 'ISABI POS Fleet', 'supervisor');
    const attItem = await ensureKioskWildcard('attendance', 'fleet_attendance', 'ISABI Attendance Fleet', 'manager');
    return jsonResponse({
      ok: true,
      items: {
        isabi: {
          email: String(u1Row.email || '').trim().toLowerCase(),
          userId: 'u1',
          secret: u1Secret,
          algorithm: u1Alg,
          digits: u1Digits,
          period: u1Period
        },
        pos: posItem,
        attendance: attItem
      }
    });
  }

  return jsonResponse({ ok: false, error: 'Unknown Authenticator action.' }, 400);
}
