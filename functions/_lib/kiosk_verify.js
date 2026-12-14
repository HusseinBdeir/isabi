// Cloudflare Pages D1 Kiosk 1:N Biometric, Salted-PIN & Offline-Sync RFC 6238 TOTP Engine
// Supports Resort Gate POS (`bhfirms\pos` v1.4.0) & Standalone Resort Attendance (`bhfirms\attendance` v0.9.0)
// Enforces <= 0.50 Euclidean threshold + >= 0.08 rival margin, D1 sliding-window rate limits, AES-GCM TOTP custody, and 0 distance oracle leakage.

import {
  computeTotpAtStep,
  createKioskBootstrapPushChallenge,
  decodeBase32,
  pollKioskBootstrapPushChallenge,
  verifySupervisorTotpCode
} from './totp.js';
import { constantTimeEqual, resolveEdgeJwtSecret } from './security.js';

const KIOSK_CORS_HEADERS = {
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Kiosk-Key, X-ISABI-Demo',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-ISABI-Edge': '1'
};

function kioskJson(obj, status = 200, extraHeaders = null) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: Object.assign({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    }, KIOSK_CORS_HEADERS, extraHeaders || {})
  });
}

export function handleKioskOptions() {
  return new Response(null, { status: 204, headers: KIOSK_CORS_HEADERS });
}

function safeParseJson(raw, fallback) {
  if (!raw || typeof raw !== 'string') return fallback;
  try { return JSON.parse(raw); } catch (_) { return fallback; }
}

function isValidVec128(v) {
  if (!Array.isArray(v) || v.length !== 128) return false;
  for (let i = 0; i < 128; i++) {
    if (v[i] === null || v[i] === '' || typeof v[i] === 'boolean') return false;
    const n = Number(v[i]);
    if (!Number.isFinite(n) || n < -4 || n > 4) return false;
  }
  return true;
}

function euclidean128(a, b) {
  if (!isValidVec128(a) || !isValidVec128(b)) return 99;
  let sum = 0;
  for (let i = 0; i < 128; i++) {
    const d = Number(a[i]) - Number(b[i]);
    sum += d * d;
  }
  const out = Math.sqrt(sum);
  return Number.isFinite(out) ? out : 99;
}

async function sha256Hex(str) {
  const bytes = new TextEncoder().encode(String(str || ''));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function constantTimeHexEqual(a, b) {
  const ha = await sha256Hex(String(a || ''));
  const hb = await sha256Hex(String(b || ''));
  let diff = 0;
  for (let i = 0; i < ha.length; i++) {
    diff |= ha.charCodeAt(i) ^ hb.charCodeAt(i);
  }
  return diff === 0 && String(a || '').length > 0 && String(a || '').length === String(b || '').length;
}

const _kioskSchemaDbs = new WeakSet();
async function ensureKioskSchema(db) {
  if (!db || _kioskSchemaDbs.has(db)) return;
  await db.batch([
    db.prepare(
      `CREATE TABLE IF NOT EXISTS kiosk_biometrics (
        site_key TEXT NOT NULL,
        person_id TEXT NOT NULL,
        name TEXT DEFAULT '',
        official_name TEXT DEFAULT '',
        role TEXT DEFAULT 'cashier',
        dept TEXT DEFAULT '',
        active INTEGER DEFAULT 1,
        pinhash TEXT DEFAULT '',
        pin_salt TEXT DEFAULT '',
        face_samples TEXT DEFAULT '[]',
        updated_at TEXT DEFAULT '',
        PRIMARY KEY (site_key, person_id)
      )`
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS kiosk_punches_ext (
        id TEXT PRIMARY KEY,
        site_key TEXT DEFAULT '',
        staff_id TEXT DEFAULT '',
        staff_name TEXT DEFAULT '',
        ts TEXT DEFAULT '',
        day TEXT DEFAULT '',
        direction TEXT DEFAULT 'in',
        method TEXT DEFAULT 'face',
        rev INTEGER DEFAULT 0,
        voided INTEGER DEFAULT 0,
        payload_json TEXT DEFAULT '{}',
        updated_at TEXT DEFAULT ''
      )`
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS kiosk_pos_sales (
        id TEXT PRIMARY KEY,
        site_key TEXT DEFAULT '',
        day TEXT DEFAULT '',
        num TEXT DEFAULT '',
        user_id TEXT DEFAULT '',
        user_name TEXT DEFAULT '',
        total_usd REAL DEFAULT 0,
        total_lbp REAL DEFAULT 0,
        net_usd REAL DEFAULT 0,
        net_lbp REAL DEFAULT 0,
        rate REAL DEFAULT 0,
        voided INTEGER DEFAULT 0,
        rev INTEGER DEFAULT 0,
        payload_json TEXT DEFAULT '{}',
        updated_at TEXT DEFAULT ''
      )`
    ),
    db.prepare(
      'CREATE INDEX IF NOT EXISTS idx_kiosk_pos_sales_site_day ON kiosk_pos_sales (site_key, day, user_id)'
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS kiosk_pos_stock_events (
        id TEXT PRIMARY KEY,
        site_key TEXT DEFAULT '',
        day TEXT DEFAULT '',
        outlet TEXT DEFAULT '',
        kind TEXT DEFAULT '',
        user_id TEXT DEFAULT '',
        voided INTEGER DEFAULT 0,
        rev INTEGER DEFAULT 0,
        payload_json TEXT DEFAULT '{}',
        updated_at TEXT DEFAULT ''
      )`
    ),
    db.prepare(
      'CREATE INDEX IF NOT EXISTS idx_kiosk_pos_stock_events_site_day ON kiosk_pos_stock_events (site_key, day)'
    ),
    db.prepare(
      'CREATE INDEX IF NOT EXISTS idx_kiosk_punches_ext_upd ON kiosk_punches_ext (updated_at, id)'
    ),
    db.prepare(
      'CREATE INDEX IF NOT EXISTS idx_kiosk_punches_ext_person ON kiosk_punches_ext (site_key, staff_id, day)'
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS kiosk_rate_limits (
        bucket_key TEXT PRIMARY KEY,
        fails INTEGER DEFAULT 0,
        window_start INTEGER DEFAULT 0,
        locked_until INTEGER DEFAULT 0
      )`
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS edge_kv_store (
        doc_key TEXT PRIMARY KEY,
        payload_json TEXT DEFAULT '{}',
        updated_at TEXT DEFAULT '',
        updated_by TEXT DEFAULT '',
        rev INTEGER DEFAULT 1
      )`
    ),
    db.prepare(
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
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS kiosk_totp_audit (
        id TEXT PRIMARY KEY,
        site_key TEXT NOT NULL DEFAULT '',
        scope TEXT NOT NULL DEFAULT '',
        subject_id TEXT NOT NULL DEFAULT '',
        subject_name TEXT NOT NULL DEFAULT '',
        caller_id TEXT NOT NULL DEFAULT '',
        caller_name TEXT NOT NULL DEFAULT '',
        action TEXT NOT NULL DEFAULT '',
        target_id TEXT NOT NULL DEFAULT '',
        used_step INTEGER NOT NULL DEFAULT 0,
        mode TEXT NOT NULL DEFAULT 'online',
        created_at TEXT NOT NULL DEFAULT ''
      )`
    ),
    db.prepare(
      'CREATE INDEX IF NOT EXISTS idx_kiosk_totp_audit_site ON kiosk_totp_audit (site_key, scope, created_at DESC)'
    )
  ]);
  for (const tbl of ['kiosk_biometrics', 'staff_members']) {
    try {
      const cols = await db.prepare(`PRAGMA table_info(${tbl})`).all();
      const names = new Set((cols.results || []).map(r => String(r.name)));
      if (names.size > 0 && !names.has('father_name')) {
        await db.prepare(`ALTER TABLE ${tbl} ADD COLUMN father_name TEXT DEFAULT ''`).run();
      }
    } catch (_) {}
  }
  _kioskSchemaDbs.add(db);
}

function normSiteKey(raw) {
  const cleaned = String(raw || 'default_kiosk').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '_').slice(0, 64);
  return cleaned || 'default_kiosk';
}

function extractClientIp(request) {
  let raw = String(
    request.headers.get('CF-Connecting-IP') ||
    request.headers.get('X-Forwarded-For') ||
    'local'
  ).split(',')[0].trim().toLowerCase();
  if (raw.startsWith('::ffff:') && raw.includes('.')) raw = raw.slice(7);
  if (raw.includes(':')) {
    const z = raw.indexOf('%');
    if (z > 0) raw = raw.slice(0, z);
    const dbl = raw.split('::');
    if (dbl.length <= 2) {
      const left = dbl[0] ? dbl[0].split(':').filter(Boolean) : [];
      const right = dbl.length === 2 && dbl[1] ? dbl[1].split(':').filter(Boolean) : [];
      const full = dbl.length === 2
        ? left.concat(Array(Math.max(0, 8 - (left.length + right.length))).fill('0'), right).slice(0, 8)
        : left;
      if (full.length >= 4) return full.slice(0, 4).map(h => h.padStart(4, '0')).join(':') + '::/64';
    }
  }
  return raw.slice(0, 80) || 'local';
}

async function checkKioskLock(db, bucketKey, nowMs) {
  const row = await db.prepare('SELECT fails, window_start, locked_until FROM kiosk_rate_limits WHERE bucket_key = ?1').bind(bucketKey).first();
  if (!row) return { locked: false, retryAfterSec: 0 };
  const lockedUntil = Number(row.locked_until || 0);
  if (lockedUntil > nowMs) {
    return { locked: true, retryAfterSec: Math.max(1, Math.ceil((lockedUntil - nowMs) / 1000)) };
  }
  return { locked: false, retryAfterSec: 0 };
}

async function recordKioskFailure(db, bucketKey, nowMs, maxFails = 5, lockMs = 30000, windowMs = 60000) {
  if (Math.random() < 0.05) {
    try {
      await db.prepare('DELETE FROM kiosk_rate_limits WHERE locked_until < ?1 AND window_start < ?2')
        .bind(nowMs, nowMs - 3600000).run();
    } catch (_) {}
  }
  const row = await db.prepare('SELECT fails, window_start, locked_until FROM kiosk_rate_limits WHERE bucket_key = ?1').bind(bucketKey).first();
  let fails = 1;
  let winStart = nowMs;
  if (row && (nowMs - Number(row.window_start || 0)) <= windowMs) {
    fails = Number(row.fails || 0) + 1;
    winStart = Number(row.window_start || nowMs);
  }
  const lockedUntil = fails >= maxFails ? (nowMs + lockMs) : 0;
  if (lockedUntil > 0) fails = 0;
  await db.prepare(
    'INSERT OR REPLACE INTO kiosk_rate_limits (bucket_key, fails, window_start, locked_until) VALUES (?1, ?2, ?3, ?4)'
  ).bind(bucketKey, fails, winStart, lockedUntil).run();
  return {
    locked: lockedUntil > nowMs,
    retryAfterSec: lockedUntil > nowMs ? Math.ceil(lockMs / 1000) : 0
  };
}

async function clearKioskFailure(db, bucketKey) {
  await db.prepare('DELETE FROM kiosk_rate_limits WHERE bucket_key = ?1').bind(bucketKey).run();
}

async function authorizeKioskRequest(request, env, body, session, isOwnerFn) {
  // 1. Active Owner / Supervisor / Admin Edge session
  if (session) {
    const roleStr = String(session.role || '');
    if ((typeof isOwnerFn === 'function' && isOwnerFn(session)) || /Owner|Supervisor|Admin|Manager/i.test(roleStr)) {
      return { ok: true, mode: 'session', isOwner: Boolean(typeof isOwnerFn === 'function' ? isOwnerFn(session) : /Owner/i.test(roleStr)) };
    }
  }

  // 2. Kiosk Station Key (`X-Kiosk-Key`, `Authorization: Bearer ...`, `body.key`, `body.stationKey`)
  const hdrKey = String(request.headers.get('X-Kiosk-Key') || '').trim();
  const authHdr = String(request.headers.get('Authorization') || '').trim();
  const bearerKey = /^Bearer\s+/i.test(authHdr) ? authHdr.replace(/^Bearer\s+/i, '').trim() : '';
  const bodyKey = String((body && (body.key || body.stationKey)) || '').trim();
  const candidate = hdrKey || bearerKey || bodyKey;

  if (!candidate) {
    return { ok: false, missing: true, status: 401, error: 'Kiosk station key or Supervisor session required.' };
  }
  if (candidate.length < 6) {
    return { ok: false, status: 401, error: 'Kiosk station key or Supervisor session required.' };
  }

  const envKey = String((env && env.KIOSK_SHARED_KEY) || '').trim();
  if (envKey && (await constantTimeHexEqual(candidate, envKey))) {
    return { ok: true, mode: 'env_key', isOwner: false };
  }

  if (env && env.DB) {
    const kvRow = await env.DB.prepare('SELECT payload_json FROM edge_kv_store WHERE doc_key = ?1').bind('kiosk_station_keys').first();
    const kvObj = kvRow ? safeParseJson(kvRow.payload_json, null) : null;
    const keysArr = (kvObj && Array.isArray(kvObj.keys)) ? kvObj.keys : [];
    const candHash = await sha256Hex(candidate);
    for (const entry of keysArr) {
      if (!entry || entry.revoked) continue;
      if (entry.key_hash && (await constantTimeHexEqual(candHash, String(entry.key_hash)))) {
        const reqSite = normSiteKey(body && (body.site || body.resort || body.station));
        if (entry.site_key && entry.site_key !== '*' && entry.site_key !== reqSite) {
          return { ok: false, status: 403, error: 'Kiosk station key is bound to a different site.' };
        }
        // A key can be limited to one kind of tablet, so a till key cannot pull the attendance roster
        // and an attendance key cannot plant a till account.
        const scope = String(entry.scope || '').toLowerCase();
        const opName = String((body && body.op) || '').trim().toLowerCase();
        const reqTotpScope = normTotpScope(body);
        if (TOTP_OPS.has(opName)) {
          if (scope === 'attendance' && reqTotpScope !== 'attendance') {
            return { ok: false, status: 403, error: 'This station key is for an attendance tablet.' };
          }
          if (scope === 'pos' && reqTotpScope !== 'pos') {
            return { ok: false, status: 403, error: 'This station key is for a till.' };
          }
        } else {
          if (scope === 'attendance' && !ATTENDANCE_OPS.has(opName)) {
            return { ok: false, status: 403, error: 'This station key is for an attendance tablet.' };
          }
          if (scope === 'pos' && ATTENDANCE_OPS.has(opName)) {
            return { ok: false, status: 403, error: 'This station key is for a till.' };
          }
        }
        return { ok: true, mode: 'station_key', isOwner: false, siteBound: entry.site_key || '*', keyScope: scope, keyId: String(entry.id || '') };
      }
    }
  }

  return { ok: false, status: 401, error: 'Invalid kiosk station key.' };
}

// ---- Resort gate till (bhfirms\pos) sales intake ----
// Each sale is stored once in kiosk_pos_sales (keyed on the till's own sale id). After every batch the
// affected cashier-days are re-totalled from that table and written as one row per resort, day and
// cashier into the Command Center's POS till close register (industry_custom_rows, bucket hsp_pos).
// All arithmetic here is plain sums rounded to cents; nothing is estimated.

const POS_SITE_COMPANY = {
  launa: 'La Una',
  blanca: 'Blanca',
  palms: 'Palms',
  voile: 'Voile',
  platinum: 'Platinum'
};
// Site code -> company in the Command Center, for every tablet site. The company is always taken from
// the site a request is authorised for, never from a field the tablet sends.
const KIOSK_SITE_COMPANY = Object.assign({}, POS_SITE_COMPANY, {
  wtc: 'WTC',
  bbco: 'BBConstruction',
  lions: 'Lions Transport',
  korri: 'Korri Auto',
  shacman: 'Shacman',
  props: 'Properties'
});
// Attendance staff and till cashiers at the same site are separate people lists with separate lockouts:
// attendance rows live under "<site>__att" in kiosk_biometrics and in the rate-limit buckets.
// Own-property lookups only: a site named "constructor" or "__proto__" is not a company.
function posCompanyOf(siteKey) {
  return Object.prototype.hasOwnProperty.call(POS_SITE_COMPANY, siteKey) ? POS_SITE_COMPANY[siteKey] : '';
}
function siteCompanyOf(siteKey) {
  return Object.prototype.hasOwnProperty.call(KIOSK_SITE_COMPANY, siteKey) ? KIOSK_SITE_COMPANY[siteKey] : '';
}
function normKioskNameKey(v) {
  return String(v === null || v === undefined ? '' : v).trim().replace(/\s+/g, ' ').toLowerCase();
}

function suggestKioskDistinctName(baseName, fatherName, usedNormNames) {
  const base = cleanText(baseName, 120);
  if (!base) return '';
  const fat = cleanText(fatherName, 60);
  const used = usedNormNames || new Set();
  if (fat) {
    const withFather = cleanText(`${base} (${fat})`, 120);
    if (!used.has(normKioskNameKey(withFather))) return withFather;
    for (let i = 2; i < 100; i++) {
      const cand = cleanText(`${base} (${fat} ${i})`, 120);
      if (!used.has(normKioskNameKey(cand))) return cand;
    }
  }
  for (let i = 2; i < 100; i++) {
    const cand = cleanText(`${base} (${i})`, 120);
    if (!used.has(normKioskNameKey(cand))) return cand;
  }
  return cleanText(`${base} (2)`, 120);
}

// The staff register of a site's company, split into people who are on (active, not voided) and ids
// that are switched off there. Someone switched off in the register is off at the door too, for the
// roster and for server-side matching alike. The register is optional: without it both lists are empty.
async function readStaffRegister(db, company) {
  const on = [];
  const offIds = new Set();
  const activeEmpNames = new Map();
  const regFatherByName = new Map();
  if (!company) return { on, offIds, activeEmpNames };
  try {
    let res;
    try {
      res = await db.prepare('SELECT id, name, father_name, role, status, voided, payload_json FROM staff_members WHERE LOWER(TRIM(company)) = LOWER(TRIM(?1)) LIMIT 4000').bind(company).all();
    } catch (_) {
      res = await db.prepare('SELECT * FROM staff_members WHERE LOWER(TRIM(company)) = LOWER(TRIM(?1)) LIMIT 4000').bind(company).all();
    }
    for (const sm of (res.results || [])) {
      const sid = String(sm.id || '').trim();
      const smPayload = sm.payload_json && typeof sm.payload_json === 'string' ? safeParseJson(sm.payload_json, null) : null;
      const smFather = cleanText(sm.father_name || (smPayload && smPayload.father_name) || '', 80);
      const smNameKey = normKioskNameKey(sm.name);
      const status = String(sm.status === null || sm.status === undefined ? '' : sm.status).trim().toLowerCase();
      if (Number(sm.voided) === 0 && (status === 'active' || status === '')) {
        if (smNameKey && smFather && !regFatherByName.has(smNameKey)) regFatherByName.set(smNameKey, smFather);
        on.push({ id: sid, name: sm.name, fatherName: smFather, role: sm.role });
      } else {
        offIds.add(sid);
      }
    }
  } catch (_) { /* no staff register in this database */ }
  try {
    const todayIso = new Date().toISOString().slice(0, 10);
    const loadActiveCompanyRows = async (tbl, isContractTbl) => {
      const res = await db.prepare(
        `SELECT * FROM ${tbl} WHERE LOWER(TRIM(company)) = LOWER(TRIM(?1)) AND COALESCE(voided, 0) = 0 LIMIT 4000`
      ).bind(company).all();
      for (const row of (res.results || [])) {
        let obj = Object.assign({}, row);
        if (row.payload_json && typeof row.payload_json === 'string') {
          const p = safeParseJson(row.payload_json, null);
          if (p && typeof p === 'object') {
            for (const [k, v] of Object.entries(p)) {
              if (obj[k] === undefined || obj[k] === null || obj[k] === '') obj[k] = v;
            }
          }
        }
        if (obj.voided || Number(obj.voided) === 1 || obj.archived) continue;
        const st = String(obj.status || 'Active').trim().toLowerCase();
        if (st === 'ended' || st === 'closed' || st === 'terminated' || st === 'inactive' || st === 'cancelled') continue;
        const ed = String(obj.end_date || '').trim().slice(0, 10);
        if (ed && ed < todayIso) continue;
        const nm = cleanText(obj.staff || obj.name, 120);
        const nk = normKioskNameKey(nm);
        if (nk && !activeEmpNames.has(nk)) {
          const kind = !isContractTbl || /freelance/i.test(String(obj.type || '')) ? 'freelance' : 'contract';
          activeEmpNames.set(nk, {
            id: String(obj.id || '').trim(),
            name: nm,
            fatherName: cleanText(obj.father_name || regFatherByName.get(nk) || '', 80),
            kind
          });
        }
      }
    };
    try {
      await loadActiveCompanyRows('employments', true);
    } catch (_) { /* employments table optional in isolated kiosk tests */ }
    try {
      await loadActiveCompanyRows('freelance_entries', false);
    } catch (_) { /* freelance_entries table optional in isolated tests */ }
  } catch (_) { /* employments table optional in isolated kiosk tests */ }
  return { on, offIds, activeEmpNames };
}
const ATTENDANCE_OPS = new Set(['sync', 'push', 'roster', 'verify']);
const TOTP_OPS = new Set(['totp_enroll', 'totp_revoke', 'totp_verify', 'totp_burn', 'totp_status']);
const ATTENDANCE_SUFFIX = '__att';

function normTotpScope(body) {
  const raw = String((body && (body.totpScope || body.totp_scope || body.scope)) || '').trim().toLowerCase();
  return (raw === 'pos' || raw === 'attendance') ? raw : '';
}

// ---- Station keys, managed from the Command Center (Kiosks, Owner only) ----
// A key is made here, shown once to the Owner (as text and as a QR the tablet scans) and only its
// SHA-256 is kept. The list never carries a key or a hash.
const KEY_ADMIN_OPS = new Set([
  'list_station_keys', 'create_station_key', 'revoke_station_key',
  'list_kiosk_totp', 'revoke_kiosk_totp'
]);
const STATION_KEY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';   // no 0 O 1 l I
const STATION_KEY_QR_PREFIX = 'ISABIKEY1';
const MAX_STATION_KEYS = 200;

function generateStationKey(len = 24) {
  const out = [];
  const limit = 256 - (256 % STATION_KEY_ALPHABET.length);   // reject the tail so every character is equally likely
  while (out.length < len) {
    const buf = crypto.getRandomValues(new Uint8Array(48));
    for (const b of buf) {
      if (b < limit && out.length < len) out.push(STATION_KEY_ALPHABET[b % STATION_KEY_ALPHABET.length]);
    }
  }
  return out.join('');
}

function cleanText(v, max) {
  return String(v === null || v === undefined ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

async function readStationKeys(db) {
  const kvRow = await db.prepare('SELECT payload_json FROM edge_kv_store WHERE doc_key = ?1').bind('kiosk_station_keys').first();
  const kvObj = kvRow ? safeParseJson(kvRow.payload_json, null) : null;
  return (kvObj && Array.isArray(kvObj.keys)) ? kvObj.keys.filter(k => k && typeof k === 'object') : [];
}

// Changes the key list without losing a change made by another request at the same moment: the new
// list is written only if the stored one is still the one that was read; otherwise it is read again.
// `change(keys)` returns the new list, or null to leave it as it is.
async function mutateKvDoc(db, docKey, nowIso, by, change) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const row = await db.prepare('SELECT payload_json FROM edge_kv_store WHERE doc_key = ?1').bind(docKey).first();
    const oldJson = row ? String(row.payload_json || '') : null;
    const obj = oldJson ? safeParseJson(oldJson, null) : null;
    const next = await change(obj);
    if (!next) return { ok: true, doc: obj, changed: false };
    const newJson = JSON.stringify(next);
    const who = String(by || 'owner').slice(0, 120);
    let res;
    if (oldJson === null) {
      res = await db.prepare(
        'INSERT OR IGNORE INTO edge_kv_store (doc_key, payload_json, updated_at, updated_by, rev) VALUES (?1, ?2, ?3, ?4, 1)'
      ).bind(docKey, newJson, nowIso, who).run();
    } else {
      res = await db.prepare(
        'UPDATE edge_kv_store SET payload_json = ?1, updated_at = ?2, updated_by = ?3 WHERE doc_key = ?4 AND payload_json = ?5'
      ).bind(newJson, nowIso, who, docKey, oldJson).run();
    }
    if (res && res.meta && Number(res.meta.changes) === 1) return { ok: true, doc: next, changed: true };
  }
  return { ok: false, doc: null, changed: false };
}

async function mutateStationKeys(db, nowIso, by, change) {
  const res = await mutateKvDoc(db, 'kiosk_station_keys', nowIso, by, async obj => {
    const keys = (obj && Array.isArray(obj.keys)) ? obj.keys.filter(k => k && typeof k === 'object') : [];
    const next = await change(keys);
    return next ? { keys: next } : null;
  });
  return { ok: res.ok, changed: res.changed, keys: (res.doc && Array.isArray(res.doc.keys)) ? res.doc.keys : [] };
}

// Managing keys and deciding what counts as revenue is for a seat whose role is Owner. A seat that merely
// has access to every company is not enough here.
function isOwnerRoleSession(session) {
  return Boolean(session && /owner/i.test(String(session.role || '')));
}

function stationSiteList() {
  return Object.keys(KIOSK_SITE_COMPANY).map(code => ({
    code: code.toUpperCase(),
    company: KIOSK_SITE_COMPANY[code],
    till: Boolean(posCompanyOf(code))
  }));
}

async function handleStationKeyAdmin(env, op, body, session, nowMs, nowIso) {
  const by = cleanText((session && (session.name || session.email || session.sub)) || 'owner', 120);
  const keys = await readStationKeys(env.DB);

  if (op === 'list_station_keys') {
    const seen = new Map();
    try {
      const res = await env.DB.prepare("SELECT doc_key, payload_json, updated_at FROM edge_kv_store WHERE doc_key LIKE 'kiosk_key_seen:%'").all();
      for (const r of (res.results || [])) {
        seen.set(String(r.doc_key).slice('kiosk_key_seen:'.length), { at: String(r.updated_at || ''), info: safeParseJson(r.payload_json, {}) || {} });
      }
    } catch (_) { /* last-seen marks are optional */ }
    const out = keys.map(k => {
      const siteKey = String(k.site_key || '');
      const s = seen.get(String(k.id || '')) || null;
      return {
        id: String(k.id || ''),
        label: cleanText(k.label, 80),
        site: siteKey === '*' ? '*' : siteKey.toUpperCase(),
        company: siteCompanyOf(siteKey),
        scope: String(k.scope || ''),
        created_at: String(k.created_at || ''),
        created_by: cleanText(k.created_by, 120),
        revoked: Boolean(k.revoked),
        revoked_at: String(k.revoked_at || ''),
        last_seen_at: s ? s.at : '',
        device: s ? cleanText(s.info.device, 60) : '',
        version: s ? cleanText(s.info.version, 20) : ''
      };
    });
    return kioskJson({ ok: true, keys: out, sites: stationSiteList() });
  }

  if (op === 'create_station_key') {
    const siteIn = normSiteKey(body && body.site);
    const company = siteCompanyOf(siteIn);
    if (!company) return kioskJson({ ok: false, error: 'Choose a site from the list.' }, 400);
    const scope = String((body && body.scope) || '').trim().toLowerCase();
    if (scope !== 'pos' && scope !== 'attendance') {
      return kioskJson({ ok: false, error: 'Choose what the tablet is: a till or an attendance tablet.' }, 400);
    }
    if (scope === 'pos' && !posCompanyOf(siteIn)) {
      return kioskJson({ ok: false, error: 'Till keys are for the resort sites only.' }, 400);
    }
    const label = cleanText(body && body.label, 80);
    if (label.length < 2) return kioskJson({ ok: false, error: 'Give the tablet a name you will recognise later.' }, 400);
    const rawKey = generateStationKey(24);
    const id = `ksk-${nowMs}-${generateStationKey(4)}`;
    const entry = {
      id,
      label,
      site_key: siteIn,
      key_hash: await sha256Hex(rawKey),
      scope,
      created_at: nowIso,
      created_by: by
    };
    let full = false;
    const saved = await mutateStationKeys(env.DB, nowIso, by, cur => {
      full = cur.filter(k => !k.revoked).length >= MAX_STATION_KEYS;
      return full ? null : cur.concat(entry);
    });
    if (full) return kioskJson({ ok: false, error: 'Too many station keys are on file. Switch off the ones no longer used.' }, 409);
    if (!saved.ok || !saved.changed) return kioskJson({ ok: false, error: 'The key could not be saved. Try again.' }, 503);
    return kioskJson({
      ok: true,
      id,
      key: rawKey,
      qr: [STATION_KEY_QR_PREFIX, siteIn.toUpperCase(), scope, rawKey].join('|'),
      site: siteIn.toUpperCase(),
      company,
      scope,
      label
    });
  }

  if (op === 'list_kiosk_totp') {
    const subRes = await env.DB.prepare(
      `SELECT site_key, scope, subject_id, subject_name, role, algorithm, digits, period,
              last_used_step, active, rev, created_at, updated_at, last_used_at
       FROM kiosk_totp
       ORDER BY active DESC, updated_at DESC, site_key ASC, scope ASC, subject_id ASC`
    ).all();
    const subjects = (subRes.results || []).map(r => {
      const sk = String(r.site_key || '');
      return {
        site: sk.toUpperCase(),
        company: siteCompanyOf(sk),
        scope: String(r.scope || ''),
        subjectId: String(r.subject_id || ''),
        subjectName: cleanText(r.subject_name, 120) || String(r.subject_id || ''),
        role: cleanText(r.role, 40) || 'supervisor',
        algorithm: String(r.algorithm || 'SHA-256'),
        digits: Number(r.digits || 6),
        period: Number(r.period || 30),
        lastUsedStep: Number(r.last_used_step || 0),
        active: Number(r.active) !== 0,
        rev: Number(r.rev || 1),
        createdAt: String(r.created_at || ''),
        updatedAt: String(r.updated_at || ''),
        lastUsedAt: String(r.last_used_at || '')
      };
    });
    const audRes = await env.DB.prepare(
      `SELECT id, site_key, scope, subject_id, subject_name, caller_id, caller_name,
              action, target_id, used_step, mode, created_at
       FROM kiosk_totp_audit
       ORDER BY created_at DESC
       LIMIT 60`
    ).all();
    const audits = (audRes.results || []).map(r => {
      const sk = String(r.site_key || '');
      return {
        id: String(r.id || ''),
        site: sk.toUpperCase(),
        company: siteCompanyOf(sk),
        scope: String(r.scope || ''),
        subjectId: String(r.subject_id || ''),
        subjectName: cleanText(r.subject_name, 120) || String(r.subject_id || ''),
        callerId: String(r.caller_id || ''),
        callerName: cleanText(r.caller_name, 120),
        action: cleanText(r.action, 60),
        targetId: cleanText(r.target_id, 80),
        usedStep: Number(r.used_step || 0),
        mode: cleanText(r.mode, 30) || 'online',
        createdAt: String(r.created_at || '')
      };
    });
    return kioskJson({ ok: true, subjects, audits });
  }

  if (op === 'revoke_kiosk_totp') {
    const siteIn = normSiteKey(body && body.site);
    const company = siteCompanyOf(siteIn);
    if (!company) return kioskJson({ ok: false, error: 'Choose a valid site.' }, 400);
    const totpScope = normTotpScope(body);
    if (totpScope !== 'pos' && totpScope !== 'attendance') {
      return kioskJson({ ok: false, error: 'Choose whether the key is for a till or an attendance tablet.' }, 400);
    }
    if (totpScope === 'pos' && !posCompanyOf(siteIn)) {
      return kioskJson({ ok: false, error: 'POS Authenticator keys are for resort sites only.' }, 400);
    }
    const rawSub = String((body && (body.subjectId || body.subject_id)) || '').trim();
    if (!rawSub || !SAFE_ID_RE.test(rawSub)) {
      return kioskJson({ ok: false, error: 'Valid subjectId is required.' }, 400);
    }
    const existing = await env.DB.prepare(
      'SELECT rev, subject_name, role, created_at, active FROM kiosk_totp WHERE site_key = ?1 AND scope = ?2 AND subject_id = ?3'
    ).bind(siteIn, totpScope, rawSub).first();
    if (!existing) {
      return kioskJson({ ok: false, error: 'No kiosk Authenticator record found for that subject.' }, 404);
    }
    const nextRev = Number(existing.rev || 0) + 1;
    const subName = cleanText(existing.subject_name, 120) || rawSub;
    const roleVal = cleanText(existing.role, 40) || (totpScope === 'attendance' ? 'manager' : 'supervisor');
    const createdAt = existing.created_at ? String(existing.created_at) : nowIso;
    await env.DB.prepare(
      `INSERT OR REPLACE INTO kiosk_totp (
         site_key, scope, subject_id, subject_name, role, secret_enc, algorithm, digits, period,
         last_used_step, active, rev, created_at, updated_at, last_used_at
       ) VALUES (?1, ?2, ?3, ?4, ?5, '', 'SHA-256', 6, 30, 0, 0, ?6, ?7, ?8, '')`
    ).bind(siteIn, totpScope, rawSub, subName, roleVal, nextRev, createdAt, nowIso).run();
    await clearKioskFailure(env.DB, `ktotp_sub:${siteIn}:${totpScope}:${rawSub}`);
    const auditId = `kta-${nowMs}-${generateStationKey(6)}`;
    await env.DB.prepare(
      `INSERT OR IGNORE INTO kiosk_totp_audit
       (id, site_key, scope, subject_id, subject_name, caller_id, caller_name, action, target_id, used_step, mode, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'revoke', '', 0, 'remote_owner', ?8)`
    ).bind(
      auditId,
      siteIn,
      totpScope,
      rawSub,
      subName,
      cleanText((session && session.sub) || 'owner', 80),
      by,
      nowIso
    ).run();
    return kioskJson({
      ok: true,
      revoked: true,
      site: siteIn.toUpperCase(),
      scope: totpScope,
      subjectId: rawSub,
      rev: nextRev
    });
  }

  // revoke_station_key
  const id = String((body && body.id) || '').trim();
  let found = false;
  const saved = await mutateStationKeys(env.DB, nowIso, by, cur => {
    const hit = id ? cur.find(k => String(k.id || '') === id) : null;
    found = Boolean(hit);
    if (!hit || hit.revoked) return null;
    return cur.map(k => (k === hit ? Object.assign({}, k, { revoked: true, revoked_at: nowIso, revoked_by: by }) : k));
  });
  if (!found) return kioskJson({ ok: false, error: 'No station key with that id.' }, 404);
  if (!saved.ok) return kioskJson({ ok: false, error: 'The key could not be switched off. Try again.' }, 503);
  return kioskJson({ ok: true, id, revoked: true });
}
// Ids arrive from tablets and are echoed back into other tablets' pages, so only plain id characters pass.
const SAFE_ID_RE = /^[A-Za-z0-9_.:-]{1,80}$/;
const SAFE_QR_TOKEN_RE = /^qrt_[a-z0-9]{2,6}_[a-f0-9]{12,24}$/;
// Phase 6 wristbands: WB-<12 hex of the band's salted key>; only key hashes are ever sent.
const POS_BAND_ID_RE = /^WB-[A-F0-9]{12}$/;
const POS_BAND_KEY_RE = /^[a-f0-9]{16}$/;
const POS_BAND_MAX_LIMIT_USD = 5000;
const POS_BAND_KEEP_MS = 24 * 3600000;

// A blocked band takes nothing new, but lines already on it may still be reduced or voided.
function posBandReductionOk(bt, type, op) {
  if (!bt || !bt.band || bt.band.status !== 'blocked' || !['upsert_line', 'upsert_lines'].includes(type)) return false;
  const have = new Map((Array.isArray(bt.lines) ? bt.lines : []).filter(l => l && l.lineId && !l.voided).map(l => [String(l.lineId), l]));
  const inLines = Array.isArray(op.lines) ? op.lines : [op.line && typeof op.line === 'object' ? op.line : op];
  return inLines.length > 0 && inLines.every(l => {
    const lid = String((l && (l.lineId || l.id)) || '').trim();
    const prev = have.get(lid);
    if (!prev) return false;
    if (l.voided) return true;
    // Same item, no higher price, no more of it: a reduction only.
    const q = Number(l.qty || 0);
    const pr = l.price != null ? Number(l.price) : Number(prev.price || 0);
    return asciiPosText(l.sku || prev.sku, 40) === prev.sku && Number.isFinite(q) && q <= Number(prev.qty || 0)
      && Number.isFinite(pr) && pr <= Number(prev.price || 0) + 0.005;
  });
}

// Settled bands leave the room two hours later (blocked bands whose tab moved away, a day later).
function prunePosRoomBands(tables, nowMs) {
  for (const [tid, t] of Object.entries(tables || {})) {
    if (!t || !t.band || (t.lines || []).some(l => l && !l.voided && Number(l.qty || 0) > 0)) continue;
    const st = t.band.status;
    const at = Date.parse(st === 'closed' ? (t.band.closedAt || '') : (st === 'blocked' ? (t.band.blockedAt || '') : ''));
    if ((st === 'closed' || st === 'blocked') && Number.isFinite(at) && nowMs - at > (st === 'closed' ? 2 * 3600000 : POS_BAND_KEEP_MS)) delete tables[tid];
  }
}
const POS_MAX_SALES_PER_REQUEST = 100;
const POS_MAX_SALE_JSON_BYTES = 20000;

function posCompanyTag3(company) {
  const c = String(company || '').trim().toLowerCase();
  if (c.includes('blanca')) return 'bla';
  if (c.includes('palms')) return 'pal';
  if (c.includes('voile')) return 'voi';
  if (c.includes('platinum')) return 'pla';
  return 'lau';
}

async function resolveFloorQrToken(company, codeOrId, rawToken) {
  const tok = String(rawToken || '').trim();
  if (SAFE_QR_TOKEN_RE.test(tok)) return tok;
  const h = await sha256Hex(`${String(company || '').trim().toLowerCase()}:${String(codeOrId || '').trim()}`);
  return `qrt_${posCompanyTag3(company)}_${h.slice(0, 12)}`;
}

// ---- Phase 6: guest QR menu ----
// A table's QR token is "secure" only when the Command Center drew it at random. A row saved without a
// drawn token carries one worked out from its company and code (mintHspFloorQrToken in js/app.js, same
// 16-hex hash below), and the endpoint's own stand-in above is worked out the same way: anyone with the
// table code could rebuild those, so a phone may read the menu on them but cannot call or order.
const HSP_FLOOR_CO_TAGS = { 'la una': 'launa', blanca: 'blanca', palms: 'palms', voile: 'voile', platinum: 'plat' };
function hspFloorCoTagOf(company) {
  const key = String(company || 'La Una').trim().toLowerCase();
  return HSP_FLOOR_CO_TAGS[key] || (key.replace(/[^a-z0-9]/g, '').slice(0, 5) || 'launa');
}
function hspHexHash16(seedStr) {
  let h1 = 0x811c9dc5 >>> 0;
  let h2 = 0x9e3779b9 >>> 0;
  const s = String(seedStr || 'unit');
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}
function isDrawnFloorQrToken(company, rawCode, storedToken) {
  const tok = String(storedToken || '').trim().toLowerCase();
  if (!SAFE_QR_TOKEN_RE.test(tok)) return false;
  const tag = hspFloorCoTagOf(company);
  const code = String(rawCode || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').toUpperCase().slice(0, 14) || 'T1';
  return tok !== `qrt_${tag}_${hspHexHash16(`${tag}:${code}`)}`.toLowerCase();
}
// The EU list of 14 allergens, as the Command Center stores them on a menu item.
const POS_GUEST_ALLERGENS = new Set(['gluten', 'crustaceans', 'eggs', 'fish', 'peanuts', 'soy', 'milk', 'nuts', 'celery', 'mustard', 'sesame', 'sulphites', 'lupin', 'molluscs']);
function posGuestAllergens(raw) {
  const src = Array.isArray(raw) ? raw : (typeof raw === 'string' ? raw.split(/[,;|]/) : []);
  const out = [];
  for (const a of src.slice(0, 20)) {
    const k = String(a === null || a === undefined ? '' : a).trim().toLowerCase();
    if (POS_GUEST_ALLERGENS.has(k) && !out.includes(k)) out.push(k);
  }
  return out;
}
// Shown on the guest menu unless the Command Center says otherwise; gate entries, tips and service
// lines stay off it by default.
function posGuestVisible(obj, category) {
  const v = obj ? obj.guest_visible : undefined;
  if (v === true || v === 'yes' || v === 1) return true;
  if (v === false || v === 'no' || v === 0) return false;
  return !/entrance|admission|gate|chair|valet|tip|gratuit|service\s*charge|diesel/i.test(String(category || ''));
}

function clampNum(v, min, max, fallback) {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function posNum(v, min, max) {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return n;
}

function asciiPosText(v, max = 80) {
  return String(v === null || v === undefined ? '' : v)
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

// ---- Phase 5 stock: depletion, 2-tap waste / staff meals and blind counts ----
// The store every resort keeps besides its outlets (the commissary / main store room).
const POS_MAIN_STORE = 'Main Store';
const POS_MAX_STOCK_ITEMS = 800;
const POS_STOCK_EVENT_KINDS = new Set(['waste', 'staff_meal', 'void_wasted']);
const POS_MAX_STOCK_EVENTS_PER_REQUEST = 200;
const POS_MAX_COUNTS_PER_REQUEST = 10;
const POS_MAX_COUNT_LINES = 800;
const POS_MAX_COUNT_PARTIALS = 20;

// A stock quantity in the item's recipe unit (ml, g, each); 4 decimals, never negative.
function posStockQty(v, fallback = 1) {
  const n = posNum(v, 0, 1e6);
  if (n === null) return fallback;
  return Math.round(n * 1e4) / 1e4;
}

function round4(n) {
  return Math.round((Number(n) || 0) * 1e4) / 1e4;
}

function posDefaultOutlets(company) {
  if (/platinum/i.test(String(company || ''))) {
    return ['Reception & Gate', 'Executive Lounge', 'Grand Ballroom', 'Room Service'];
  }
  if (/palms/i.test(String(company || ''))) {
    return ['Gate Desk', 'Main Dining', 'Pool Bar', 'Beach Cabanas', 'Wedding & Banquet'];
  }
  return ['Gate Desk', 'Main Dining', 'Pool Bar', 'Beach Cabanas', 'Shisha Lounge'];
}

function resolvePosMenuVatRate(category, rawVat) {
  if (/diesel|tip|gratuities|exempt/i.test(String(category || ''))) return 0;
  if (rawVat === 0 || rawVat === '0') return 0;
  return 11;
}

function normalizePosPrepStation(rawStation, category = '', hint = '') {
  const s = asciiPosText(rawStation, 48);
  const c = asciiPosText(category, 60);
  const h = asciiPosText(hint, 80);
  const src = s || c || h;
  if (/^none$/i.test(s)) return 'None';
  if (/gate|admission|entrance|no\s*prep|chair|valet/i.test(src)) return 'Gate';
  if (/shisha|hookah|argileh/i.test(src)) return 'Shisha';
  if (/bar|cocktail|beverage|drink|coffee|latte|tea|soda|drk-|juice|wine|spirit/i.test(src)) return 'Bar';
  return 'Kitchen';
}

function normalizePosCourse(rawCourse, prepStation = '') {
  const c = asciiPosText(rawCourse, 24).toLowerCase();
  if (c === 'drinks' || c === 'drink' || c === 'beverage') return 'Drinks';
  if (c === 'course 1' || c === 'c1') return 'Course 1';
  if (c === 'course 2' || c === 'c2') return 'Course 2';
  if (c === 'dessert' || c === 'desserts') return 'Dessert';
  const st = normalizePosPrepStation(prepStation, '');
  return (st === 'Bar' || st === 'Shisha' || st === 'Gate') ? 'Drinks' : 'Course 1';
}

function resolvePosPrepStation(category, rawStation) {
  const st = asciiPosText(rawStation, 48);
  if (st) return st;
  const c = String(category || '');
  if (/entrance|admission|gate|chair|valet/i.test(c)) return 'Gate / No Prep';
  if (/cocktail|bar|drink|beverage|coffee|juice|wine|spirit/i.test(c)) return 'Pool & Main Bar';
  if (/shisha|hookah|argileh/i.test(c)) return 'Shisha Station';
  if (/raw bar|salad|cold|carpaccio|sushi/i.test(c)) return 'Cold & Raw Kitchen';
  if (/banquet|ballroom|pastry|dessert|wedding/i.test(c)) return 'Pastry & Banquet';
  return 'Hot Kitchen';
}

function resolvePosStationOutput(prepStation, rawOutput) {
  const out = String(rawOutput || '').trim().toLowerCase();
  if (out === 'both' || out === 'kds_only' || out === 'printer_only' || out === 'gate_ticket') return out;
  if (/gate\s*\/\s*no\s*prep/i.test(String(prepStation || '')) || /^gate$/i.test(String(prepStation || '').trim())) return 'gate_ticket';
  return 'both';
}

async function handlePosCatalogSync(env, body, siteKey, nowIso) {
  const company = posCompanyOf(siteKey);
  if (!company) return kioskJson({ ok: false, error: 'Unknown resort site.' }, 400);
  const todayIso = String(nowIso || '').slice(0, 10) || new Date().toISOString().slice(0, 10);
  let customRows = [];
  try {
    const res = await env.DB.prepare(
      `SELECT bucket, row_id, updated_at, payload_json
       FROM industry_custom_rows
       WHERE bucket IN ('hsp_menu', 'hsp_modifiers', 'hsp_tariffs', 'hsp_outlets', 'hsp_floor', 'hsp_floor_cfg', 'hsp_memberships', 'hsp_folio_charges', 'hsp_folio_settlements', 'hsp_inv_items')
         AND LOWER(TRIM(company)) = LOWER(TRIM(?1))
         AND COALESCE(voided, 0) = 0
       ORDER BY bucket ASC, row_id ASC`
    ).bind(company).all();
    customRows = res.results || [];
  } catch (_) {
    customRows = [];
  }

  let fxRate = null;
  try {
    const fxRes = await env.DB.prepare(
      `SELECT start_date, end_date, amount, currency
       FROM fx_rates
       WHERE COALESCE(voided, 0) = 0
       ORDER BY start_date DESC LIMIT 25`
    ).all();
    for (const r of (fxRes.results || [])) {
      const sd = String(r.start_date || '').slice(0, 10);
      const ed = String(r.end_date || '').trim();
      const cur = String(r.currency || 'LBP').trim().toUpperCase();
      if (cur && cur !== 'LBP' && !/LBP/i.test(cur)) continue;
      if (sd && sd > todayIso) continue;
      if (ed && ed !== 'Open' && ed < todayIso) continue;
      const amt = Number(r.amount || 0);
      if (Number.isFinite(amt) && amt >= 1000) { fxRate = amt; break; }
    }
  } catch (_) {
    fxRate = null;
  }

  const rawMenu = [];
  const modifiers = [];
  const tariffs = [];
  const rawFloor = [];
  const rawFloorCfgs = [];
  const rawMemberships = [];
  const folioByMemId = new Map();
  const folioSettledByMemId = new Map();
  const stockItems = [];
  const outletSet = new Set(posDefaultOutlets(company));
  for (const r of customRows) {
    const obj = safeParseJson(r.payload_json, null);
    if (!obj || obj.voided) continue;
    const b = String(r.bucket || '');
    if (b === 'hsp_menu') {
      rawMenu.push({ rowId: String(r.row_id || ''), updatedAt: String(r.updated_at || ''), obj });
    } else if (b === 'hsp_modifiers') {
      modifiers.push({
        id: String(obj.id || r.row_id || ''),
        name: asciiPosText(obj.name || 'Modifier Group', 60),
        nameAr: cleanText(obj.name_ar || '', 80),
        nameFr: cleanText(obj.name_fr || '', 80),
        required: Boolean(obj.required),
        minSel: Math.max(0, Math.min(20, Math.round(Number(obj.min_sel != null ? obj.min_sel : (obj.required ? 1 : 0)) || 0))),
        maxSel: Math.max(1, Math.min(30, Math.round(Number(obj.max_sel != null ? obj.max_sel : 5) || 5))),
        options: Array.isArray(obj.options) ? obj.options.slice(0, 40).map(o => ({
          name: asciiPosText(o && o.name, 50),
          nameAr: cleanText(o && o.name_ar || '', 80),
          nameFr: cleanText(o && o.name_fr || '', 80),
          price: round2(Number((o && (o.price_usd != null ? o.price_usd : o.price)) || 0)),
          stockSku: asciiPosText(o && o.stock_sku, 40),
          // How much of the stock item one choice uses, in the item's recipe unit (Phase 5 depletion).
          stockQty: posStockQty(o && (o.stock_qty != null ? o.stock_qty : o.stockQty), 1),
        })).filter(o => o.name) : [],
      });
    } else if (b === 'hsp_tariffs') {
      tariffs.push({
        id: String(obj.id || r.row_id || ''),
        tier: asciiPosText(obj.tier, 60),
        menuSku: asciiPosText(obj.menu_sku || obj.sku, 40),
        season: asciiPosText(obj.season, 60),
        startDate: String(obj.start_date || '').slice(0, 10),
        endDate: String(obj.end_date || 'Open'),
        seasonalRate: round2(Number(obj.seasonal_rate_usd != null ? obj.seasonal_rate_usd : obj.season_contract_usd || 0)),
        nightlyRate: round2(Number(obj.nightly_rate_usd != null ? obj.nightly_rate_usd : obj.daily_chalet_ttc_usd || 0)),
      });
    } else if (b === 'hsp_outlets') {
      const nm = asciiPosText(obj.name || obj.outlet, 60);
      if (nm) outletSet.add(nm);
    } else if (b === 'hsp_floor') {
      rawFloor.push({ rowId: String(r.row_id || ''), updatedAt: String(r.updated_at || ''), obj });
    } else if (b === 'hsp_floor_cfg') {
      rawFloorCfgs.push(obj);
    } else if (b === 'hsp_folio_charges') {
      const mid = String(obj.membership_id || '').trim().toUpperCase();
      if (mid) folioByMemId.set(mid, round2((folioByMemId.get(mid) || 0) + Number(obj.folio_charged_usd || 0)));
    } else if (b === 'hsp_folio_settlements') {
      const mid = String(obj.membership_id || '').trim().toUpperCase();
      const amt = Number(obj.amount_usd || 0);
      if (mid && Number.isFinite(amt) && amt > 0) folioSettledByMemId.set(mid, round2((folioSettledByMemId.get(mid) || 0) + amt));
    } else if (b === 'hsp_inv_items') {
      // Names and units only: a blind count never sees what the books expect on the shelf, or what it cost.
      if (obj.active === false || stockItems.length >= POS_MAX_STOCK_ITEMS) continue;
      const sku = asciiPosText(obj.sku || '', 40);
      if (!sku) continue;
      stockItems.push({
        sku,
        name: asciiPosText(obj.name || sku, 80) || sku,
        nameAr: cleanText(obj.name_ar || '', 100),
        nameFr: cleanText(obj.name_fr || '', 100),
        kind: obj.kind === 'batch' ? 'batch' : 'raw',
        category: asciiPosText(obj.category || 'Dry Goods', 48) || 'Dry Goods',
        stockUom: asciiPosText(obj.stock_uom || 'Each', 16) || 'Each',
        partial: Boolean(obj.partial_count),
      });
    } else if (b === 'hsp_memberships') {
      rawMemberships.push({ rowId: String(r.row_id || ''), obj });
    }
  }
  const memberships = [];
  for (const { rowId, obj } of rawMemberships) {
    const st = asciiPosText(obj.status || 'Active', 32);
    if (!/expired|cancelled|void/i.test(st)) {
      const mid = String(obj.id || rowId || '');
      memberships.push({
        id: mid,
        unit: asciiPosText(obj.unit || mid, 48),
        season: asciiPosText(obj.season || '', 36),
        status: st,
        startDate: String(obj.start_date || '').slice(0, 10),
        endDate: String(obj.end_date || '').slice(0, 10),
        contractUsd: round2(Number(obj.contract_usd || 0)),
        paidUsd: round2(Number(obj.paid_usd || 0)),
        balanceUsd: round2(Number(obj.balance_usd || 0)),
        folioChargedUsd: round2(folioByMemId.get(mid.toUpperCase()) || 0),
        // Folio settlements collected in the Command Center (Collect Folio); the season contract is untouched.
        folioSettledUsd: round2(folioSettledByMemId.get(mid.toUpperCase()) || 0),
        folioOpenUsd: round2(Math.max(0, (folioByMemId.get(mid.toUpperCase()) || 0) - (folioSettledByMemId.get(mid.toUpperCase()) || 0))),
        // Collected more than the till still charges (a folio sale voided after a receipt): the member's credit.
        folioCreditUsd: round2(Math.max(0, (folioSettledByMemId.get(mid.toUpperCase()) || 0) - (folioByMemId.get(mid.toUpperCase()) || 0))),
      });
    }
  }

  const items = rawMenu.map(({ rowId, updatedAt, obj }) => {
    const sku = asciiPosText(obj.sku || obj.id || rowId, 40);
    const name = asciiPosText(obj.item || obj.name || sku, 80);
    const ticket = asciiPosText(obj.ticket || name, 48);
    const category = asciiPosText(obj.category || 'Restaurant F&B', 60);
    const outlet = asciiPosText(obj.outlet || (/entrance|admission|gate/i.test(category) ? 'Gate Desk' : 'All Outlets'), 60);
    if (outlet && outlet !== 'All Outlets') outletSet.add(outlet);
    const prepStation = resolvePosPrepStation(category, obj.prep_station);
    const canonStation = normalizePosPrepStation(prepStation, category);
    const stationOutput = resolvePosStationOutput(prepStation, obj.station_output);
    const defaultCourse = normalizePosCourse(obj.default_course, prepStation);
    const defSla = canonStation === 'Bar' ? 8 : (canonStation === 'Shisha' ? 10 : 15);
    const slaMin = Math.round(clampNum(obj.sla_min, 1, 120, defSla));
    const stockMode = (obj.stock_mode === 'recipe_bom' || obj.stock_mode === 'direct_sku' || obj.stock_mode === 'non_stock')
      ? obj.stock_mode
      : (/entrance|admission|chair|valet/i.test(category) ? 'non_stock' : (Number(obj.recipe_cost || 0) > 0 ? 'recipe_bom' : 'direct_sku'));
    return {
      id: String(obj.id || rowId),
      sku,
      name,
      ticket,
      nameAr: cleanText(obj.item_ar || obj.name_ar || '', 100),
      nameFr: cleanText(obj.item_fr || obj.name_fr || '', 100),
      category,
      outlet,
      price: round2(Number(obj.price_ttc != null ? obj.price_ttc : (obj.price || 0))),
      cur: 'USD',
      vatRate: resolvePosMenuVatRate(category, obj.vat_rate),
      stockMode,
      stockSku: asciiPosText(obj.stock_sku || '', 40),
      recipeCost: round2(Number(obj.recipe_cost || 0)),
      prepStation,
      stationOutput,
      defaultCourse,
      slaMin,
      modifierGroups: Array.isArray(obj.modifier_groups) ? obj.modifier_groups.map(x => String(x || '').trim()).filter(Boolean).slice(0, 20) : [],
      soldOut: Boolean(obj.sold_out),
      sortOrder: Number.isFinite(Number(obj.sort_order)) ? Number(obj.sort_order) : 0,
      icon: typeof obj.icon === 'string' ? obj.icon.slice(0, 8) : '',
      tint: /^#[0-9a-f]{6}$/i.test(String(obj.tint || '')) ? String(obj.tint) : '',
      // Phase 6: what the guest QR menu shows for this item.
      guestVisible: posGuestVisible(obj, category),
      allergens: posGuestAllergens(obj.allergens),
      desc: cleanText(obj.desc || '', 160),
      descAr: cleanText(obj.desc_ar || '', 160),
      descFr: cleanText(obj.desc_fr || '', 160),
      updatedAt: String(obj.updated_at || updatedAt || ''),
    };
  });

  const membershipById = new Map(memberships.map(m => [m.id, m]));
  const floorTables = [];
  for (const { rowId, updatedAt, obj } of rawFloor) {
    if (obj.active === false) continue;
    if (/hold|inactive|closed/i.test(String(obj.status || 'Active'))) continue;
    const id = String(obj.id || rowId || '');
    const code = asciiPosText(obj.code || id, 24) || id;
    const zone = asciiPosText(obj.zone || 'Main Dining', 48) || 'Main Dining';
    const outlet = asciiPosText(obj.outlet || 'Main Dining', 60) || 'Main Dining';
    if (outlet && outlet !== 'All Outlets') outletSet.add(outlet);
    const memId = String(obj.membership_id || obj.membershipId || obj.member_lock_id || obj.memberLockId || '').trim();
    const memObj = memId ? membershipById.get(memId) : null;
    const qrToken = await resolveFloorQrToken(company, code || id, obj.qr_token || obj.qrToken);
    floorTables.push({
      id,
      code,
      label: asciiPosText(obj.label || code, 48) || code,
      zone,
      outlet,
      unitType: asciiPosText(obj.unit_type || obj.unitType || 'Indoor', 24) || 'Indoor',
      capacity: Math.round(clampNum(obj.capacity, 1, 60, 4)),
      minSpendUsd: round2(clampNum(obj.min_spend_usd != null ? obj.min_spend_usd : obj.minSpendUsd, 0, 100000, 0)),
      preset: asciiPosText(obj.preset || 'weekday', 32) || 'weekday',
      x: round2(clampNum(obj.x, 0, 980, 70)),
      y: round2(clampNum(obj.y, 0, 500, 120)),
      w: round2(clampNum(obj.w, 40, 300, 100)),
      h: round2(clampNum(obj.h, 40, 240, 74)),
      rotation: Number(obj.rotation) === 90 ? 90 : 0,
      membershipId: memId,
      memberLockId: memId,
      memberLockLabel: asciiPosText(obj.member_lock_unit || obj.memberLockLabel || (memObj ? memObj.unit : ''), 48),
      qrToken,
      // Secure only when the Command Center marked the token as drawn at random (qr_drawn) and it is not the
      // one its code gives (a table renamed after a code-derived token keeps that token and stays insecure).
      qrSecure: obj.qr_drawn === true && isDrawnFloorQrToken(obj.company || company, obj.code || obj.label || id, obj.qr_token || obj.qrToken),
      active: true,
      sortOrder: Number.isFinite(Number(obj.sort_order)) ? Number(obj.sort_order) : 0,
      updatedAt: String(obj.updated_at || updatedAt || ''),
    });
  }
  const targetFloorPreset = asciiPosText((body && body.preset) || '', 32).toLowerCase() || 'weekday';
  const floorByCode = new Map();
  const presetRank = p => (String(p || 'weekday').toLowerCase() === targetFloorPreset ? 0 : (String(p || 'weekday').toLowerCase() === 'weekday' ? 1 : 2));
  for (const ft of floorTables) {
    const ck = String(ft.code || ft.id || '').trim().toUpperCase();
    const prevFt = floorByCode.get(ck);
    if (!prevFt || presetRank(ft.preset) < presetRank(prevFt.preset)) floorByCode.set(ck, ft);
  }
  const dedupedFloorTables = Array.from(floorByCode.values())
    .sort((a, b) => (a.sortOrder - b.sortOrder) || a.code.localeCompare(b.code));

  const mergedLandmarks = [];
  const mergedZones = new Set();
  let cfgPreset = 'weekday';
  for (const cfgObj of rawFloorCfgs) {
    if (!cfgObj || typeof cfgObj !== 'object') continue;
    if (cfgObj.active_preset || cfgObj.activePreset) cfgPreset = asciiPosText(cfgObj.active_preset || cfgObj.activePreset, 32) || cfgPreset;
    if (Array.isArray(cfgObj.zones)) cfgObj.zones.forEach(z => { const zs = asciiPosText(z, 48); if (zs) mergedZones.add(zs); });
    if (Array.isArray(cfgObj.landmarks)) {
      for (const lm of cfgObj.landmarks) {
        if (!lm || typeof lm !== 'object') continue;
        const lmId = asciiPosText(lm.id, 40);
        const lmZone = asciiPosText(lm.zone, 48);
        if (!lmId || !lmZone) continue;
        mergedLandmarks.push({
          id: lmId,
          zone: lmZone,
          kind: asciiPosText(lm.kind, 24) || 'Pool',
          label: asciiPosText(lm.label, 40),
          preset: asciiPosText(cfgObj.preset || lm.preset || 'weekday', 24),
          x: round2(clampNum(lm.x, 0, 980, 40)),
          y: round2(clampNum(lm.y, 0, 500, 40)),
          w: round2(clampNum(lm.w, 4, 980, 180)),
          h: round2(clampNum(lm.h, 4, 500, 84)),
        });
      }
    }
  }
  const floorConfig = rawFloorCfgs.length ? {
    activePreset: cfgPreset,
    zones: Array.from(mergedZones).slice(0, 16),
    landmarks: mergedLandmarks.slice(0, 60),
  } : null;

  const outlets = Array.from(outletSet);
  const stores = [POS_MAIN_STORE].concat(outlets.filter(o => o && o !== POS_MAIN_STORE));
  const rev = (await sha256Hex(JSON.stringify({
    company, fxRate, outlets, items, modifiers, tariffs, floorTables: dedupedFloorTables, floorConfig, memberships, stockItems
  }))).slice(0, 16);
  const clientRev = String((body && body.rev) || '').trim();
  if (clientRev && clientRev === rev) {
    return kioskJson({ ok: true, site: siteKey.toUpperCase(), company, rev, unchanged: true, fxRate });
  }
  return kioskJson({
    ok: true, site: siteKey.toUpperCase(), company, rev, unchanged: false,
    fxRate, outlets, items, modifiers, tariffs, floorTables: dedupedFloorTables, floorConfig, memberships,
    stockItems, stores,
    serverTs: nowIso
  });
}

function normFloorRoomLine(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const lineId = String(raw.lineId || raw.id || '').trim();
  const sku = asciiPosText(raw.sku || '', 40);
  if (!lineId || !SAFE_ID_RE.test(lineId) || !sku) return null;
  const qty = Math.max(1, Math.min(999, Math.round(Number(raw.qty || 1) || 1)));
  const price = round2(clampNum(raw.price, 0, 100000, 0));
  const basePrice = raw.basePrice != null ? round2(clampNum(raw.basePrice, 0, 100000, price)) : price;
  const rev = Math.max(1, Math.floor(Number(raw.rev || 1) || 1));
  const modSrc = Array.isArray(raw.mods) ? raw.mods : (Array.isArray(raw.modifiers) ? raw.modifiers : []);
  const mods = modSrc.slice(0, 20).map(m => ({
    name: asciiPosText(m && m.name, 50),
    price: round2(clampNum(m && m.price, 0, 10000, 0)),
  })).filter(m => m.name);
  const category = asciiPosText(raw.category || 'Restaurant F&B', 60) || 'Restaurant F&B';
  const prepStation = normalizePosPrepStation(raw.prepStation || '', category, [sku, raw.name].filter(Boolean).join(' '));
  const stationOutput = resolvePosStationOutput(prepStation, raw.stationOutput || '');
  const course = normalizePosCourse(raw.course || '', prepStation);
  const rawState = String(raw.prepState || '').trim().toLowerCase();
  const prepState = ['held', 'fired', 'ready', 'served'].includes(rawState)
    ? rawState
    : (raw.hold === true || raw.sentToKds === false ? 'held' : 'fired');
  const defSla = prepStation === 'Bar' ? 8 : (prepStation === 'Shisha' ? 10 : 15);
  return {
    lineId,
    sku,
    name: asciiPosText(raw.name || sku, 80) || sku,
    ticket: asciiPosText(raw.ticket || raw.name || sku, 48) || sku,
    nameAr: cleanText(raw.nameAr || '', 100),
    nameFr: cleanText(raw.nameFr || '', 100),
    category,
    qty,
    basePrice,
    price,
    cur: 'USD',
    vatRate: Number(raw.vatRate) === 0 ? 0 : 11,
    course,
    seat: Math.max(0, Math.min(40, Math.round(Number(raw.seat || 0) || 0))),
    note: asciiPosText(raw.note || '', 120),
    // Phase 6: the outlet a wristband line was rung at.
    outlet: asciiPosText(raw.outlet || '', 60),
    mods,
    modifiers: mods,
    modsIncluded: Boolean(raw.modsIncluded || raw.basePrice != null),
    prepStation,
    stationOutput,
    slaMin: Math.round(clampNum(raw.slaMin, 1, 120, defSla)),
    prepState,
    sentToKds: prepState !== 'held',
    firedAt: String(raw.firedAt || '').slice(0, 40),
    readyAt: String(raw.readyAt || '').slice(0, 40),
    servedAt: String(raw.servedAt || '').slice(0, 40),
    voidReason: asciiPosText(raw.voidReason || '', 40),
    wasFired: Boolean(raw.wasFired),
    voided: Boolean(raw.voided),
    rev,
    addedBy: asciiPosText(raw.addedBy || '', 60),
    updatedAt: String(raw.updatedAt || '').slice(0, 40),
  };
}

function recomputeRoomTableSubtotal(tbl) {
  const lines = Array.isArray(tbl.lines) ? tbl.lines : Object.values(tbl.lines || {});
  let sum = 0;
  for (const ln of lines) {
    if (!ln || ln.voided) continue;
    const modList = Array.isArray(ln.mods) ? ln.mods : (Array.isArray(ln.modifiers) ? ln.modifiers : []);
    const modSum = modList.reduce((a, m) => a + Number((m && m.price) || 0), 0);
    const unitUsd = ln.modsIncluded ? Number(ln.price || 0) : round2(Number(ln.price || 0) + modSum);
    sum += Number(ln.qty || 0) * unitUsd;
  }
  tbl.subtotalUsd = round2(sum);
  tbl.total = tbl.subtotalUsd;
  tbl.paidUsd = round2(Math.max(0, Number(tbl.paidUsd || 0)));
  tbl.settledLinesUsd = round2(Math.max(0, Number(tbl.settledLinesUsd || 0)));
  tbl.remainingUsd = round2(Math.max(0, tbl.total - tbl.paidUsd));
  tbl.splitWayCount = Math.max(0, Number(tbl.splitWayCount || 0));
  tbl.splitsPaid = Math.max(0, Number(tbl.splitsPaid || 0));
  if (!Array.isArray(tbl.splitPayments)) tbl.splitPayments = [];
  return tbl;
}

function emptyRoomTableState(tableId, nowIso) {
  return {
    tableId,
    status: 'available',
    covers: 0,
    waiterId: '',
    waiterName: '',
    guestName: '',
    membershipId: '',
    minSpendUsd: 0,
    vip: false,
    attentionFlag: '',
    reservedLabel: '',
    notes: '',
    seatedAt: '',
    lastFiredAt: '',
    lines: [],
    subtotalUsd: 0,
    total: 0,
    paidUsd: 0,
    settledLinesUsd: 0,
    remainingUsd: 0,
    splitWayCount: 0,
    splitsPaid: 0,
    splitPayments: [],
    rev: 0,
    updatedAt: nowIso,
  };
}

function mergeRoomLines(existingLines, incomingLines) {
  const map = new Map();
  for (const ln of (Array.isArray(existingLines) ? existingLines : [])) {
    if (ln && ln.lineId) map.set(ln.lineId, Object.assign({}, ln));
  }
  for (const raw of (Array.isArray(incomingLines) ? incomingLines : [])) {
    const ln = normFloorRoomLine(raw);
    if (!ln) continue;
    const prev = map.get(ln.lineId);
    if (!prev || ln.rev > prev.rev || (ln.rev === prev.rev && ln.voided && !prev.voided)) {
      map.set(ln.lineId, Object.assign({}, prev || {}, ln, { voided: Boolean((prev && prev.voided) || ln.voided) }));
    }
  }
  return Array.from(map.values());
}

function applyFloorRoomOps(docIn, incomingOps, nowIso, actorName = 'Staff') {
  const doc = (docIn && typeof docIn === 'object') ? docIn : {};
  const tables = Object.assign({}, (doc.tables && typeof doc.tables === 'object') ? doc.tables : {});
  const soldOutSkus = Object.assign({}, (doc.soldOutSkus && typeof doc.soldOutSkus === 'object') ? doc.soldOutSkus : {});
  const appliedSet = new Set(Array.isArray(doc.appliedIds) ? doc.appliedIds : []);
  const appliedList = Array.isArray(doc.appliedIds) ? doc.appliedIds.slice() : [];
  const audit = Array.isArray(doc.recentAudit) ? doc.recentAudit.slice() : [];
  let seq = Math.max(0, Math.floor(Number(doc.seq || 0) || 0));
  const touchedIds = new Set();
  const appliedOpIds = [];
  // Match the live room's per-request refusals. Never save them in the shared room.
  const refused = [];

  const ensureTbl = id => {
    if (!tables[id] || typeof tables[id] !== 'object') {
      tables[id] = emptyRoomTableState(id, nowIso);
    } else {
      tables[id] = Object.assign(emptyRoomTableState(id, nowIso), tables[id]);
    }
    return tables[id];
  };
  const pushAudit = (action, summary, by) => {
    audit.unshift({
      id: `aud-${seq}-${audit.length + 1}`,
      seq,
      action,
      summary: asciiPosText(summary, 160),
      by: asciiPosText(by || actorName, 60),
      at: nowIso,
    });
    if (audit.length > 40) audit.length = 40;
  };

  for (const op of (Array.isArray(incomingOps) ? incomingOps.slice(0, 50) : [])) {
    if (!op || typeof op !== 'object') continue;
    const opId = String(op.opId || '').trim();
    const type = String(op.type || '').trim().toLowerCase();
    if (!opId || !SAFE_ID_RE.test(opId)) continue;
    if (appliedSet.has(opId)) {
      appliedOpIds.push(opId);
      continue;
    }
    if (type === 'set_86') {
      const sku = asciiPosText(op.sku || op.itemId || '', 40);
      if (!sku) continue;
      const soldOut = Boolean(op.soldOut);
      soldOutSkus[sku] = { soldOut, by: asciiPosText(op.actorName || actorName, 60), at: nowIso };
      seq += 1;
      pushAudit('86', `${sku} ${soldOut ? '86 Sold Out' : 'In Stock'}`, op.actorName);
      appliedSet.add(opId);
      appliedList.push(opId);
      if (appliedList.length > 400) {
        const dropped = appliedList.splice(0, appliedList.length - 400);
        for (const d of dropped) appliedSet.delete(d);
      }
      appliedOpIds.push(opId);
      continue;
    }
    // Phase 6: guest QR requests live in the room server only; a till's answer that comes this way is
    // taken (so the till stops resending it) and changes nothing here.
    if (type === 'guest_ack') {
      appliedSet.add(opId);
      appliedList.push(opId);
      if (appliedList.length > 400) {
        const dropped = appliedList.splice(0, appliedList.length - 400);
        for (const d of dropped) appliedSet.delete(d);
      }
      appliedOpIds.push(opId);
      continue;
    }
    const tid = String(op.tableId || op.toTableId || '').trim();
    const refuseBand = reason => refused.push({
      opId, type, tableId: asciiPosText(tid, 48), reqId: asciiPosText(op.reqId || '', 48), reason,
    });

    // Phase 6: wristbands, same rules as the room server (pos cloudflare/resort_room.js).
    if (type === 'band_issue' || type === 'band_update' || type === 'band_block') {
      const bandId = tid.toUpperCase();
      if (!POS_BAND_ID_RE.test(bandId)) { refuseBand('bad-band'); continue; }
      const cur = tables[bandId] && typeof tables[bandId] === 'object' ? tables[bandId] : null;
      const by = asciiPosText(op.actorName || actorName, 60);
      if (type === 'band_issue') {
        const keys = Array.from(new Set((Array.isArray(op.bandKeys) ? op.bandKeys : [op.bandKey])
          .map(k => String(k === null || k === undefined ? '' : k).trim().toLowerCase()).filter(k => POS_BAND_KEY_RE.test(k)))).slice(0, 3);
        if (!keys.length || bandId !== 'WB-' + keys[0].slice(0, 12).toUpperCase()) { refuseBand('bad-band'); continue; }
        if (cur && (cur.lines || []).some(l => l && !l.voided && Number(l.qty || 0) > 0)) { refuseBand('band-in-use'); continue; }
        const clash = Object.entries(tables).some(([id, t]) => id !== bandId && t && t.band && t.band.status !== 'closed'
          && Array.isArray(t.band.keys) && t.band.keys.some(k => keys.includes(k)));
        if (clash) { refuseBand('serial-on-open-band'); continue; }
        const code = asciiPosText(op.code || '', 16) || ('WB-' + keys[0].slice(0, 4).toUpperCase());
        const t = Object.assign(emptyRoomTableState(bandId, nowIso), {
          status: 'occupied',
          covers: 1,
          waiterId: asciiPosText(op.waiterId || '', 60),
          waiterName: asciiPosText(op.waiterName || by, 60),
          seatedAt: nowIso,
          rev: ((cur && cur.rev) || 0) + 1,
          band: {
            status: 'active',
            code,
            label: asciiPosText(op.label || '', 40),
            limitUsd: round2(clampNum(op.limitUsd, 0, POS_BAND_MAX_LIMIT_USD, 0)),
            keys,
            issuedAt: nowIso,
            issuedBy: by,
          },
        });
        tables[bandId] = t;
        pushAudit('band', `Issued ${code}`, by);
      } else {
        if (!cur || !cur.band || cur.band.status === 'closed') { refuseBand('band-not-open'); continue; }
        if (type === 'band_update') {
          if (op.label !== undefined) cur.band.label = asciiPosText(op.label, 40);
          if (op.limitUsd !== undefined && op.limitUsd !== null && op.limitUsd !== '') {
            if (!Number.isFinite(Number(op.limitUsd))) continue;
            cur.band.limitUsd = round2(clampNum(op.limitUsd, 0, POS_BAND_MAX_LIMIT_USD, cur.band.limitUsd || 0));
          }
        } else {
          const block = Boolean(op.blocked);
          if (block === (cur.band.status === 'blocked')) continue;
          cur.band.status = block ? 'blocked' : 'active';
          cur.band.blockedAt = block ? nowIso : '';
          cur.band.blockedBy = block ? by : '';
        }
        cur.rev = (cur.rev || 0) + 1;
        cur.updatedAt = nowIso;
        pushAudit('band', `${type === 'band_update' ? 'Updated' : (cur.band.status === 'blocked' ? 'Blocked' : 'Unblocked')} ${cur.band.code}`, by);
      }
      seq += 1;
      touchedIds.add(bandId);
      appliedSet.add(opId);
      appliedList.push(opId);
      if (appliedList.length > 400) {
        const dropped = appliedList.splice(0, appliedList.length - 400);
        for (const d of dropped) appliedSet.delete(d);
      }
      appliedOpIds.push(opId);
      continue;
    }
    if (!['transfer_table', 'merge_table', 'merge_tables'].includes(type) && (!tid || !SAFE_ID_RE.test(tid))) continue;
    // A wristband id only names an issued band; new items go on an active band only.
    {
      const bandTid = /^WB-/i.test(tid) ? tid : ((type === 'transfer_table' || type === 'merge_table' || type === 'merge_tables') && /^WB-/i.test(String(op.toTableId || op.tableId || '')) ? String(op.toTableId || op.tableId || '').trim() : '');
      if (bandTid) {
        const bt = tables[bandTid];
        if (!bt || !bt.band) { refuseBand('band-not-issued'); continue; }
        if (bt.band.status !== 'active' && ['open_table', 'upsert_lines', 'upsert_line', 'add_line', 'fire_course', 'transfer_table', 'merge_table', 'merge_tables'].includes(type)
          && !posBandReductionOk(bt, type, op)) {
          refuseBand(bt.band.status === 'blocked' ? 'band-blocked' : 'band-settled');
          continue;
        }
      }
    }

    if (type === 'open_table') {
      const t = ensureTbl(tid);
      t.status = 'occupied';
      if (!t.seatedAt) t.seatedAt = String(op.seatedAt || nowIso).slice(0, 40);
      if (op.covers != null) t.covers = Math.max(1, Math.min(60, Math.round(Number(op.covers) || 1)));
      else if (!t.covers) t.covers = 2;
      if (op.waiterId) t.waiterId = asciiPosText(op.waiterId, 60);
      if (op.waiterName) t.waiterName = asciiPosText(op.waiterName, 60);
      if (op.guestName !== undefined) t.guestName = asciiPosText(op.guestName, 60);
      if (op.membershipId !== undefined) t.membershipId = asciiPosText(op.membershipId, 48);
      if (op.minSpendUsd != null) t.minSpendUsd = round2(clampNum(op.minSpendUsd, 0, 100000, t.minSpendUsd || 0));
      if (op.vip !== undefined) t.vip = Boolean(op.vip);
      if (Array.isArray(op.lines) && op.lines.length) t.lines = mergeRoomLines(t.lines, op.lines);
      recomputeRoomTableSubtotal(t);
      t.rev += 1;
      t.updatedAt = nowIso;
      seq += 1;
      touchedIds.add(tid);
      pushAudit('open', `${tid} opened (${t.covers}p)`, t.waiterName || op.actorName);
    } else if (type === 'upsert_lines' || type === 'upsert_line' || type === 'add_line') {
      const t = ensureTbl(tid);
      if (t.status === 'available' || t.status === 'open' || t.status === 'reserved') t.status = 'occupied';
      if (!t.seatedAt) t.seatedAt = String(op.seatedAt || nowIso).slice(0, 40);
      if (op.covers != null && (!t.covers || Number(op.covers) > 0)) t.covers = Math.max(1, Math.min(60, Math.round(Number(op.covers) || 1)));
      if (op.waiterId && !t.waiterId) t.waiterId = asciiPosText(op.waiterId, 60);
      if (op.waiterName && !t.waiterName) t.waiterName = asciiPosText(op.waiterName, 60);
      if (op.minSpendUsd != null && !t.minSpendUsd) t.minSpendUsd = round2(clampNum(op.minSpendUsd, 0, 100000, 0));
      const inLines = Array.isArray(op.lines) ? op.lines : [op.line && typeof op.line === 'object' ? op.line : op];
      t.lines = mergeRoomLines(t.lines, inLines);
      recomputeRoomTableSubtotal(t);
      if (op.firedAt) t.lastFiredAt = String(op.firedAt).slice(0, 40);
      t.rev += 1;
      t.updatedAt = nowIso;
      seq += 1;
      touchedIds.add(tid);
    } else if (type === 'void_line') {
      const t = ensureTbl(tid);
      const lid = String(op.lineId || '').trim();
      if (lid && SAFE_ID_RE.test(lid)) {
        const linesArr = Array.isArray(t.lines) ? t.lines : [];
        const hit = linesArr.find(l => l && l.lineId === lid);
        if (hit) {
          hit.voidReason = asciiPosText(op.voidReason || op.reason || 'unmade', 40);
          hit.wasFired = Boolean(hit.sentToKds || hit.prepState === 'fired' || hit.prepState === 'ready');
          hit.voided = true;
          hit.qty = 0;
          hit.rev = Number(hit.rev || 1) + 1;
          hit.updatedAt = nowIso;
          recomputeRoomTableSubtotal(t);
          t.rev += 1;
          t.updatedAt = nowIso;
          seq += 1;
          touchedIds.add(tid);
          pushAudit('void', `Voided ${hit.name || lid} (${hit.voidReason})`, op.actorName);
        }
      }
    } else if (type === 'fire_course') {
      const t = ensureTbl(tid);
      const targetCourse = asciiPosText(op.course || 'ALL', 32) || 'ALL';
      const lineIdSet = Array.isArray(op.lineIds) && op.lineIds.length ? new Set(op.lineIds.map(String)) : null;
      let firedCnt = 0;
      for (const ln of (Array.isArray(t.lines) ? t.lines : [])) {
        if (!ln || ln.voided || Number(ln.qty || 0) <= 0 || ln.prepState !== 'held') continue;
        if (lineIdSet ? !lineIdSet.has(String(ln.lineId || '')) : (targetCourse.toUpperCase() !== 'ALL' && ln.course !== targetCourse)) continue;
        ln.prepState = 'fired';
        ln.sentToKds = true;
        ln.firedAt = nowIso;
        ln.updatedAt = nowIso;
        ln.rev = Number(ln.rev || 1) + 1;
        firedCnt++;
      }
      if (firedCnt > 0) {
        t.lastFiredAt = nowIso;
        t.rev += 1;
        t.updatedAt = nowIso;
        seq += 1;
        touchedIds.add(tid);
        pushAudit('fire', `${tid} fired ${targetCourse} (${firedCnt})`, op.actorName);
      }
    } else if (type === 'kds_bump') {
      const t = ensureTbl(tid);
      const rawSt = asciiPosText(op.station || 'ALL', 40) || 'ALL';
      const canonTarget = rawSt.toUpperCase() === 'ALL' ? 'ALL' : normalizePosPrepStation(rawSt, '');
      const targetState = ['ready', 'served', 'fired'].includes(String(op.targetState || 'ready').toLowerCase())
        ? String(op.targetState || 'ready').toLowerCase()
        : 'ready';
      const lineIdSet = Array.isArray(op.lineIds) && op.lineIds.length ? new Set(op.lineIds.map(String)) : null;
      let bumpedCnt = 0;
      for (const ln of (Array.isArray(t.lines) ? t.lines : [])) {
        if (!ln || ln.voided || Number(ln.qty || 0) <= 0) continue;
        const lnSt = normalizePosPrepStation(ln.prepStation, ln.category);
        const lnOut = resolvePosStationOutput(lnSt, ln.stationOutput);
        if (lnSt === 'Gate' || lnSt === 'None') continue;
        if (lnOut !== 'both' && lnOut !== 'kds_only') continue;
        if (canonTarget !== 'ALL' && lnSt !== canonTarget) continue;
        if (lineIdSet && !lineIdSet.has(String(ln.lineId || ''))) continue;
        if (targetState === 'ready' && ln.prepState === 'fired') {
          ln.prepState = 'ready';
          ln.readyAt = nowIso;
          ln.servedAt = '';
          ln.rev = Number(ln.rev || 1) + 1;
          ln.updatedAt = nowIso;
          bumpedCnt++;
        } else if (targetState === 'served' && (ln.prepState === 'ready' || (lineIdSet && ln.prepState === 'fired'))) {
          ln.prepState = 'served';
          if (!ln.readyAt) ln.readyAt = nowIso;
          ln.servedAt = nowIso;
          ln.rev = Number(ln.rev || 1) + 1;
          ln.updatedAt = nowIso;
          bumpedCnt++;
        } else if (targetState === 'fired' && (ln.prepState === 'ready' || ln.prepState === 'served')) {
          ln.prepState = 'fired';
          ln.readyAt = '';
          ln.servedAt = '';
          if (!ln.firedAt) ln.firedAt = nowIso;
          ln.rev = Number(ln.rev || 1) + 1;
          ln.updatedAt = nowIso;
          bumpedCnt++;
        }
      }
      if (bumpedCnt > 0) {
        if (targetState === 'ready') {
          t.lastReadyStation = canonTarget;
          t.lastReadyAt = nowIso;
        }
        t.rev += 1;
        t.updatedAt = nowIso;
        seq += 1;
        touchedIds.add(tid);
        pushAudit('kds', `${tid} ${canonTarget} ${targetState.toUpperCase()} (${bumpedCnt})`, op.actorName);
      }
    } else if (type === 'update_meta' || type === 'set_status') {
      const t = ensureTbl(tid);
      if (op.status && ['available', 'open', 'occupied', 'reserved', 'bill_requested', 'bill_printed'].includes(String(op.status))) {
        const sVal = String(op.status);
        t.status = sVal === 'open' ? 'available' : sVal;
      }
      if (op.covers != null) t.covers = Math.max(0, Math.min(60, Math.round(Number(op.covers) || 0)));
      if (op.waiterId !== undefined) t.waiterId = asciiPosText(op.waiterId, 60);
      if (op.waiterName !== undefined) t.waiterName = asciiPosText(op.waiterName, 60);
      if (op.guestName !== undefined) t.guestName = asciiPosText(op.guestName, 60);
      if (op.membershipId !== undefined) t.membershipId = asciiPosText(op.membershipId, 48);
      if (op.reservedLabel !== undefined) t.reservedLabel = asciiPosText(op.reservedLabel, 48);
      if (op.minSpendUsd != null) t.minSpendUsd = round2(clampNum(op.minSpendUsd, 0, 100000, t.minSpendUsd || 0));
      if (op.vip !== undefined) t.vip = Boolean(op.vip);
      if (op.attentionFlag !== undefined) t.attentionFlag = asciiPosText(op.attentionFlag, 40);
      if (op.notes !== undefined) t.notes = asciiPosText(op.notes, 120);
      t.rev += 1;
      t.updatedAt = nowIso;
      seq += 1;
      touchedIds.add(tid);
    } else if (type === 'transfer_table' || type === 'merge_tables' || type === 'merge_table') {
      const fromId = String(op.fromTableId || '').trim();
      const toId = String(op.toTableId || op.tableId || '').trim();
      if (!fromId || !toId || fromId === toId || !SAFE_ID_RE.test(fromId) || !SAFE_ID_RE.test(toId)) continue;
      const src = ensureTbl(fromId);
      const dst = ensureTbl(toId);
      const isMerge = type === 'merge_tables' || type === 'merge_table' || (dst.status === 'occupied' && (dst.lines || []).some(l => l && !l.voided));
      dst.lines = mergeRoomLines(dst.lines, src.lines);
      dst.status = 'occupied';
      dst.covers = Math.max(1, Math.min(60, Number(dst.covers || 0) + Number(src.covers || 0)));
      if (!dst.seatedAt) dst.seatedAt = src.seatedAt || nowIso;
      if (!dst.waiterId && src.waiterId) { dst.waiterId = src.waiterId; dst.waiterName = src.waiterName; }
      if (!dst.guestName && src.guestName) dst.guestName = src.guestName;
      if (!dst.vip && src.vip) dst.vip = true;
      dst.minSpendUsd = Math.max(Number(dst.minSpendUsd || 0), Number(src.minSpendUsd || 0));
      dst.paidUsd = round2(Number(dst.paidUsd || 0) + Number(src.paidUsd || 0));
      dst.settledLinesUsd = round2(Number(dst.settledLinesUsd || 0) + Number(src.settledLinesUsd || 0));
      if (Array.isArray(src.splitPayments) && src.splitPayments.length) {
        dst.splitPayments = (Array.isArray(dst.splitPayments) ? dst.splitPayments : []).concat(src.splitPayments).slice(-24);
      }
      recomputeRoomTableSubtotal(dst);
      dst.rev += 1;
      dst.updatedAt = nowIso;

      tables[fromId] = Object.assign(emptyRoomTableState(fromId, nowIso), { rev: (src.rev || 0) + 1, updatedAt: nowIso },
        src.band ? { band: src.band } : {});
      seq += 1;
      touchedIds.add(fromId);
      touchedIds.add(toId);
      pushAudit(isMerge ? 'merge' : 'transfer', isMerge ? `Merged ${fromId} into ${toId}` : `Transferred ${fromId} to ${toId}`, op.actorName || dst.waiterName);
    } else if (type === 'close_table') {
      const t = ensureTbl(tid);
      const closedIds = Array.isArray(op.closedLineIds) ? new Set(op.closedLineIds.map(x => String(x || '').trim()).filter(Boolean)) : null;
      const reducedLines = Array.isArray(op.reducedLines) ? op.reducedLines.slice(0, 100) : [];
      const paidAmt = round2(Math.max(0, Math.min(1e6, Number(op.paidAmountUsd || 0) || 0)));
      const hasPartialSpec = Boolean((closedIds && closedIds.size > 0) || reducedLines.length > 0 || paidAmt > 0);
      const reduceMap = new Map();
      for (const rl of reducedLines) {
        if (rl && rl.lineId) reduceMap.set(String(rl.lineId).trim(), Math.max(0, Math.round(Number(rl.remainingQty || 0) * 1000) / 1000));
      }

      if (!hasPartialSpec) {
        t.lines = [];
        t.paidUsd = 0;
        t.settledLinesUsd = 0;
        t.splitWayCount = 0;
        t.splitsPaid = 0;
        t.splitPayments = [];
      } else {
        const nextLines = [];
        for (const ln of (Array.isArray(t.lines) ? t.lines : [])) {
          if (!ln || ln.voided || Number(ln.qty || 0) <= 0) continue;
          const lid = String(ln.lineId || '');
          const modList = Array.isArray(ln.mods) ? ln.mods : (Array.isArray(ln.modifiers) ? ln.modifiers : []);
          const modSum = modList.reduce((a, m) => a + Number((m && m.price) || 0), 0);
          const unitUsd = ln.modsIncluded ? Number(ln.price || 0) : round2(Number(ln.price || 0) + modSum);
          if (closedIds && closedIds.has(lid)) {
            t.settledLinesUsd = round2(Number(t.settledLinesUsd || 0) + Number(ln.qty || 0) * unitUsd);
            continue;
          }
          if (reduceMap.has(lid)) {
            const remQty = reduceMap.get(lid);
            if (remQty <= 0) {
              t.settledLinesUsd = round2(Number(t.settledLinesUsd || 0) + Number(ln.qty || 0) * unitUsd);
              continue;
            }
            if (remQty < Number(ln.qty || 0)) {
              t.settledLinesUsd = round2(Number(t.settledLinesUsd || 0) + (Number(ln.qty || 0) - remQty) * unitUsd);
              const copy = Object.assign({}, ln, { qty: remQty, rev: Number(ln.rev || 1) + 1, updatedAt: nowIso });
              nextLines.push(copy);
              continue;
            }
          }
          nextLines.push(ln);
        }
        t.lines = nextLines;
        if (paidAmt > 0) {
          const spSale = asciiPosText(op.saleId || '', 80);
          const spOp = asciiPosText(op.opId || '', 80);
          if (!Array.isArray(t.splitPayments)) t.splitPayments = [];
          const dupPay = (spSale && t.splitPayments.some(sp => sp && sp.saleId === spSale)) ||
            (spOp && t.splitPayments.some(sp => sp && sp.opId === spOp));
          if (!dupPay) {
            t.paidUsd = round2(Number(t.paidUsd || 0) + paidAmt);
            if (op.splitWayCount != null) {
              t.splitWayCount = Math.max(0, Math.min(24, Math.round(Number(op.splitWayCount) || 0)));
            }
            t.splitsPaid = Math.max(0, Number(t.splitsPaid || 0)) + Math.max(1, Math.min(24, Math.round(Number(op.splitsCount) || 1)));
            t.splitPayments.push({
              saleId: spSale,
              opId: spOp,
              amountUsd: paidAmt,
              label: asciiPosText(op.splitLabel || '', 40),
              at: nowIso,
            });
            if (t.splitPayments.length > 24) t.splitPayments.splice(0, t.splitPayments.length - 24);
          }
        }
      }
      recomputeRoomTableSubtotal(t);
      const remaining = (t.lines || []).filter(ln => ln && !ln.voided && Number(ln.qty || 0) > 0);
      if (remaining.length && t.remainingUsd > 0.005) {
        t.status = 'occupied';
        t.lastPartialSaleId = asciiPosText(op.saleId || '', 80);
        t.rev += 1;
        t.updatedAt = nowIso;
        seq += 1;
        touchedIds.add(tid);
        pushAudit('partial_close', `${tid} split paid ($${(paidAmt || t.settledLinesUsd).toFixed(2)}), $${t.remainingUsd.toFixed(2)} left`, op.actorName);
      } else {
        // A wristband settled in full is closed; the next guest gets it issued afresh.
        tables[tid] = Object.assign(emptyRoomTableState(tid, nowIso), { rev: (t.rev || 0) + 1, updatedAt: nowIso },
          t.band ? { band: Object.assign({}, t.band, { status: 'closed', closedAt: nowIso }) } : {});
        seq += 1;
        touchedIds.add(tid);
        pushAudit('close', `${tid} settled`, op.actorName);
      }
    } else {
      continue;
    }

    appliedSet.add(opId);
    appliedList.push(opId);
    if (appliedList.length > 400) {
      const dropped = appliedList.splice(0, appliedList.length - 400);
      for (const d of dropped) appliedSet.delete(d);
    }
    appliedOpIds.push(opId);
  }
  if (touchedIds.size) prunePosRoomBands(tables, Date.parse(nowIso) || Date.now());

  return {
    seq,
    tables,
    soldOutSkus,
    appliedIds: appliedList,
    recentAudit: audit,
    appliedOpIds,
    refused,
    touchedTables: Array.from(touchedIds).map(id => tables[id]).filter(Boolean),
  };
}

async function handlePosFloorSync(env, body, siteKey, nowIso, auth, session) {
  const company = posCompanyOf(siteKey);
  if (!company) return kioskJson({ ok: false, error: 'Unknown resort site.' }, 400);
  const incomingOps = Array.isArray(body && body.ops) ? body.ops : [];
  if (incomingOps.length > 50) return kioskJson({ ok: false, error: 'Send at most 50 floor ops per request.' }, 413);
  const docKey = `pos_floor_room:${siteKey}`;
  const actor = cleanText((session && (session.name || session.email)) || (body && body.actorName) || 'POS Till', 80);
  let outMeta = { seq: 0, tables: {}, soldOutSkus: {}, appliedOpIds: [], recentAudit: [] };

  if (incomingOps.length) {
    const saved = await mutateKvDoc(env.DB, docKey, nowIso, actor, cur => {
      const res = applyFloorRoomOps(cur, incomingOps, nowIso, actor);
      outMeta = res;
      return { seq: res.seq, tables: res.tables, soldOutSkus: res.soldOutSkus, appliedIds: res.appliedIds, recentAudit: res.recentAudit };
    });
    if (!saved.ok) return kioskJson({ ok: false, error: 'Floor state could not be saved. Retry.' }, 503);
  } else {
    const row = await env.DB.prepare('SELECT payload_json FROM edge_kv_store WHERE doc_key = ?1').bind(docKey).first();
    const cur = row ? safeParseJson(row.payload_json, null) : null;
    if (cur && typeof cur === 'object') {
      outMeta = {
        seq: Number(cur.seq || 0),
        tables: (cur.tables && typeof cur.tables === 'object') ? cur.tables : {},
        soldOutSkus: (cur.soldOutSkus && typeof cur.soldOutSkus === 'object') ? cur.soldOutSkus : {},
        appliedOpIds: [],
        recentAudit: Array.isArray(cur.recentAudit) ? cur.recentAudit : [],
      };
    }
  }
  return kioskJson({
    ok: true,
    site: siteKey.toUpperCase(),
    resort: siteKey.toUpperCase(),
    company,
    seq: outMeta.seq,
    rev: outMeta.seq,
    tables: outMeta.tables,
    soldOutSkus: outMeta.soldOutSkus || {},
    state: {
      site: siteKey,
      rev: outMeta.seq,
      updatedAt: nowIso,
      soldOutSkus: outMeta.soldOutSkus || {},
      tables: outMeta.tables,
    },
    appliedOpIds: outMeta.appliedOpIds,
    refused: outMeta.refused || [],
    recentAudit: outMeta.recentAudit,
  });
}

function validatePosSale(s, siteKey, maxDay, minDay) {
  if (!s || typeof s !== 'object') return { ok: false, reason: 'not-an-object' };
  const id = String(s.id || '').trim();
  if (id.length < 8 || id.length > 80 || !/^[A-Za-z0-9_.:-]+$/.test(id)) return { ok: false, reason: 'bad-id' };
  const day = String(s.day || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || (maxDay && day > maxDay) || (minDay && day < minDay)) return { ok: false, id, reason: 'bad-day' };
  if (s.resort !== undefined && s.resort !== null && normSiteKey(s.resort) !== siteKey) {
    return { ok: false, id, reason: 'other-site' };
  }
  if (s.outlet !== undefined && s.outlet !== null && typeof s.outlet !== 'string') {
    return { ok: false, id, reason: 'bad-outlet' };
  }
  if (typeof s.outlet === 'string' && s.outlet.trim().length > 60) {
    return { ok: false, id, reason: 'bad-outlet' };
  }
  const totalUsd = posNum(s.totalUSD, 0, 1e6);
  const totalLbp = posNum(s.totalLBP, 0, 1e12);
  const netUsd = posNum(s.netUSD, -1e6, 1e6);
  const netLbp = posNum(s.netLBP, -1e12, 1e12);
  const rate = posNum(s.rate, 1, 1e8);
  if (totalUsd === null || totalLbp === null || netUsd === null || netLbp === null || rate === null) {
    return { ok: false, id, reason: 'bad-amount' };
  }
  const td = s.tender && typeof s.tender === 'object' ? s.tender : {};
  if (s.compUSD !== undefined && posNum(s.compUSD, 0, round2(totalUsd + 0.01)) === null) return { ok: false, id, reason: 'bad-amount' };
  if (s.tipUSD !== undefined && posNum(s.tipUSD, 0, 1e6) === null) return { ok: false, id, reason: 'bad-amount' };
  if (td.cardUSD !== undefined && posNum(td.cardUSD, 0, 2e6) === null) return { ok: false, id, reason: 'bad-amount' };
  if (td.whishUSD !== undefined && posNum(td.whishUSD, 0, 2e6) === null) return { ok: false, id, reason: 'bad-amount' };
  if (td.folioUSD !== undefined && posNum(td.folioUSD, 0, 2e6) === null) return { ok: false, id, reason: 'bad-amount' };
  if (td.folioId !== undefined && td.folioId !== null && (typeof td.folioId !== 'string' || td.folioId.length > 64)) {
    return { ok: false, id, reason: 'bad-folio' };
  }
  if (s.lines !== undefined && (!Array.isArray(s.lines) || s.lines.length > 100)) {
    return { ok: false, id, reason: 'bad-lines' };
  }
  if (Array.isArray(s.lines)) {
    for (const ln of s.lines) {
      if (ln && ln.qty !== undefined && posNum(ln.qty, 0, 1e6) === null) {
        return { ok: false, id, reason: 'bad-lines' };
      }
      if (ln && ln.modifiers !== undefined && (!Array.isArray(ln.modifiers) || ln.modifiers.length > 20)) {
        return { ok: false, id, reason: 'bad-lines' };
      }
      // Phase 6: a wristband line names the outlet it was rung at, as plain text like the sale's own outlet.
      if (ln && ln.outlet !== undefined && ln.outlet !== null && (typeof ln.outlet !== 'string' || ln.outlet.trim().length > 60)) {
        return { ok: false, id, reason: 'bad-lines' };
      }
    }
  }
  const json = JSON.stringify(s);
  if (json.length > POS_MAX_SALE_JSON_BYTES) return { ok: false, id, reason: 'too-large' };
  return {
    ok: true,
    row: {
      id,
      day,
      num: String(s.num || '').slice(0, 60),
      userId: String(s.userId || 'anon').trim().slice(0, 80) || 'anon',
      userName: String(s.userName || '').slice(0, 120),
      totalUsd: round2(totalUsd),   // whole cents from here on, so every total built from it ties exactly
      totalLbp, netUsd, netLbp, rate,
      voided: s.voided ? 1 : 0,
      rev: Math.max(0, Math.floor(posNum(s.rev, 0, 1e9) || 0)),
      json
    }
  };
}

// Re-total one cashier-day from kiosk_pos_sales and upsert its till close row.
async function mirrorPosTillClose(db, siteKey, day, userId, nowIso) {
  const company = posCompanyOf(siteKey);
  if (!company) return false;
  const res = await db.prepare(
    `SELECT user_name, total_usd, net_usd, net_lbp, rate, payload_json FROM kiosk_pos_sales
     WHERE site_key = ?1 AND day = ?2 AND user_id = ?3 AND voided = 0 ORDER BY updated_at, id`
  ).bind(siteKey, day, userId).all();
  const rows = res.results || [];
  let billed = 0;
  let collectedUsd = 0;
  let collectedLbp = 0;
  let collectedTotal = 0;
  let cardWhishUsd = 0;
  let folioUsd = 0;
  let compUsd = 0;
  let tipsUsd = 0;
  let cashier = '';
  const nonGateOutlets = new Set();
  for (const r of rows) {
    const rate = Number(r.rate) || 0;
    billed += Number(r.total_usd) || 0;
    collectedUsd += Number(r.net_usd) || 0;
    collectedLbp += Number(r.net_lbp) || 0;
    collectedTotal += (Number(r.net_usd) || 0) + (rate > 0 ? (Number(r.net_lbp) || 0) / rate : 0);
    if (r.user_name) cashier = String(r.user_name);
    const pObj = r.payload_json ? safeParseJson(r.payload_json, null) : null;
    const td = pObj && pObj.tender && typeof pObj.tender === 'object' ? pObj.tender : {};
    cardWhishUsd += Math.max(0, Number(td.cardUSD || 0)) + Math.max(0, Number(td.whishUSD || 0));
    folioUsd += Math.max(0, Number(td.folioUSD || 0));
    compUsd += Math.max(0, Number(pObj && pObj.compUSD != null ? pObj.compUSD : (td.compUSD || 0)));
    tipsUsd += Math.max(0, Number(pObj && pObj.tipUSD != null ? pObj.tipUSD : (td.tipUSD || 0)));
    const outNm = pObj && typeof pObj.outlet === 'string' ? cleanText(pObj.outlet, 60) : '';
    if (outNm && !/^(gate desk|reception & gate)$/i.test(outNm)) {
      nonGateOutlets.add(outNm);
    }
  }
  billed = round2(billed);
  collectedTotal = round2(collectedTotal);
  cardWhishUsd = round2(cardWhishUsd);
  folioUsd = round2(folioUsd);
  compUsd = round2(compUsd);
  tipsUsd = round2(tipsUsd);
  const variance = round2((collectedTotal + cardWhishUsd + folioUsd + compUsd) - (billed + tipsUsd));
  const userTag = (await sha256Hex(`${siteKey}:${userId}`)).slice(0, 6).toUpperCase();
  const rowId = `POS-${siteKey.toUpperCase()}-${day.replace(/-/g, '')}-${userTag}`;
  const ex = await db.prepare(
    'SELECT rev, voided, payload_json FROM industry_custom_rows WHERE bucket = ?1 AND row_id = ?2'
  ).bind('hsp_pos', rowId).first();
  const exObj = ex ? safeParseJson(ex.payload_json, {}) : {};
  if (!rows.length && !ex) return false;
  const terminalName = nonGateOutlets.size === 1
    ? `${company} - ${Array.from(nonGateOutlets)[0]}`
    : (nonGateOutlets.size > 1 ? `${company} Multi-Outlet POS` : `${company} Gate Till`);
  // A cashier-day whose sales were all voided keeps its row with zero totals. It is never retired as a
  // tombstone: a tombstone held by a Command Center client could later hide the row when sales resume.
  const voided = false;
  const body = {
    id: rowId,
    date: day,
    company,
    terminal: terminalName,
    shift: 'Full Day',
    cashier: cashier || exObj.cashier || 'Cashier',
    bills_count: rows.length,
    pos_billed_ttc: billed,
    cash_usd: collectedTotal,
    card_whish_usd: cardWhishUsd,
    folio_usd: folioUsd,
    comp_usd: compUsd,
    tips_usd: tipsUsd,
    variance_usd: variance,
    status: Math.abs(variance) <= 1 ? 'Balanced' : 'Close Variance',
    notes: rows.length
      ? `POS till, ${rows.length} sales. Cash USD ${round2(collectedUsd).toFixed(2)}, LBP ${Math.round(collectedLbp)}, Card/Whish USD ${cardWhishUsd.toFixed(2)}, Folio USD ${folioUsd.toFixed(2)}, Tips 0% VAT USD ${tipsUsd.toFixed(2)}.`
      : 'Gate till, 0 sales. Every sale of this cashier on this day was voided.',
    source: 'pos_till'
  };
  const same = ex && Boolean(Number(ex.voided)) === voided &&
    ['terminal', 'cashier', 'bills_count', 'pos_billed_ttc', 'cash_usd', 'card_whish_usd', 'folio_usd', 'comp_usd', 'tips_usd', 'variance_usd', 'status', 'notes']
      .every(k => exObj[k] === body[k]);
  if (same) return false;
  const rev = (ex ? Number(ex.rev || 1) : 0) + 1;
  const payload = Object.assign({}, body, {
    _customBucket: 'hsp_pos',
    _createdAt: exObj._createdAt || nowIso,
    voided,
    rev,
    updated_at: nowIso,
    updatedAt: nowIso
  });
  await db.prepare(
    'INSERT OR REPLACE INTO industry_custom_rows (bucket, row_id, company, rev, voided, updated_at, payload_json) VALUES (?1,?2,?3,?4,?5,?6,?7)'
  ).bind('hsp_pos', rowId, company, rev, voided ? 1 : 0, nowIso, JSON.stringify(payload)).run();
  return true;
}

// ---- Gate till sales posted to venue revenue as well, from a date the Owner sets per resort ----
// Off until a date is set (Command Center, Kiosks, Owner only): while gate revenue is still keyed by
// hand, posting it here too would count it twice. From the date on, each day's till sales appear in
// venue revenue as one row per resort, day and category (industry_custom_rows, bucket hsp_revenue,
// ids HSP-REV-POS-<SITE>-<yyyymmdd>-<6 hex>). Those rows are re-totalled from kiosk_pos_sales and
// belong to the server, like the till close rows. Plain sums in whole cents; nothing is estimated.
const POS_REVENUE_DOC = 'pos_revenue_posting';
const POS_REVENUE_OPS = new Set(['get_pos_revenue_posting', 'set_pos_revenue_posting']);
const POS_DEFAULT_CATEGORY = 'Gate Till Sales';
const VENUE_VAT_RATE = 0.11;   // prices include VAT; same split the Command Center's own venue revenue form uses

function venueCategoryOf(raw) {
  const c = cleanText(raw, 60);
  if (!c) return POS_DEFAULT_CATEGORY;
  if (/entrance/i.test(c)) return 'Beach Entrance';   // the till's "Entrance" is the Command Center's "Beach Entrance"
  if (/^(?:banquet|ballroom|wedding|events?\b)/i.test(c)) return 'Events & Weddings';
  if (/^(?:chalet|cabana)\b/i.test(c)) return 'Chalet Rental';
  if (/^(?:starter|main\s*course|seafood|raw\s*bar|cocktails|soft\s*drinks|shisha)\b|·\s*(?:kitchen|bar|deck)\b/i.test(c)) return 'Restaurant F&B';
  return c;
}

async function readPosRevenuePosting(db) {
  const row = await db.prepare('SELECT payload_json FROM edge_kv_store WHERE doc_key = ?1').bind(POS_REVENUE_DOC).first();
  const obj = row ? safeParseJson(row.payload_json, null) : null;
  const sites = (obj && obj.sites && typeof obj.sites === 'object') ? obj.sites : {};
  const out = {};
  for (const code of Object.keys(POS_SITE_COMPANY)) {
    const e = Object.prototype.hasOwnProperty.call(sites, code) && sites[code] && typeof sites[code] === 'object' ? sites[code] : null;
    const from = e && /^\d{4}-\d{2}-\d{2}$/.test(String(e.from || '')) ? String(e.from) : '';
    out[code] = { from, set_at: e ? String(e.set_at || '') : '', set_by: e ? cleanText(e.set_by, 120) : '' };
  }
  return out;
}

// One sale's billed total (USD) split across the categories of its lines by value share, in whole
// cents. Each part is rounded down and the few cents left over go to the parts that lost the most,
// so the parts always add up to the sale's total exactly.
function splitSaleByCategory(totalUsd, rate, lines) {
  const totalCents = Math.round((Number(totalUsd) || 0) * 100);
  const groups = new Map();
  let units = 0;
  for (const l of (Array.isArray(lines) ? lines : [])) {
    if (!l || typeof l !== 'object') continue;
    const qty = posNum(l.qty, 0, 1e6);
    const price = posNum(l.price, 0, 1e12);
    if (qty === null || price === null) continue;
    const isLbp = String(l.cur || 'USD').toUpperCase() === 'LBP';
    const value = isLbp ? (rate > 0 ? (qty * price) / rate : 0) : qty * price;
    const cat = venueCategoryOf(l.category);
    const g = groups.get(cat) || { value: 0, qty: 0 };
    g.value += value;
    g.qty += qty;
    groups.set(cat, g);
    units += qty;
  }
  let valueSum = 0;
  for (const g of groups.values()) valueSum += g.value;
  if (!groups.size || !(valueSum > 0)) return [{ cat: POS_DEFAULT_CATEGORY, cents: totalCents, qty: units }];
  const out = Array.from(groups.entries())
    .sort((a, b) => (a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0)))
    .map(([cat, g]) => {
      const exact = (totalCents * g.value) / valueSum;
      const cents = Math.floor(exact);
      return { cat, cents, qty: g.qty, frac: exact - cents };
    });
  let left = totalCents - out.reduce((a, x) => a + x.cents, 0);
  // The cents lost to rounding down go to the parts that lost the most (ties: by category name).
  const byLoss = out.slice().sort((a, b) => (b.frac - a.frac) || (a.cat < b.cat ? -1 : 1));
  for (let i = 0; left > 0; i = (i + 1) % byLoss.length) { byLoss[i].cents += 1; left -= 1; }
  return out.map(x => ({ cat: x.cat, cents: x.cents, qty: x.qty }));
}

async function mirrorPosFolioCharges(db, siteKey, folioIds, nowIso) {
  const company = posCompanyOf(siteKey);
  if (!company) return 0;
  const targets = new Set(Array.from(folioIds || []).map(x => String(x || '').trim().toUpperCase()).filter(Boolean));
  if (!targets.size) return 0;
  const res = await db.prepare(
    'SELECT day, payload_json FROM kiosk_pos_sales WHERE site_key = ?1 AND voided = 0 ORDER BY day, id'
  ).bind(siteKey).all();
  const byMem = new Map();
  for (const r of (res.results || [])) {
    const pObj = r.payload_json ? safeParseJson(r.payload_json, null) : null;
    const td = pObj && pObj.tender && typeof pObj.tender === 'object' ? pObj.tender : null;
    const fAmt = td ? Math.max(0, Number(td.folioUSD || 0)) : 0;
    const fId = td && td.folioId ? String(td.folioId).trim() : '';
    const fKey = fId.toUpperCase();
    if (!fKey || fAmt <= 0 || !targets.has(fKey)) continue;
    const cur = byMem.get(fKey) || { id: fId, unit: '', cents: 0, count: 0, lastDay: '' };
    cur.cents += Math.round(fAmt * 100);
    cur.count += 1;
    if (td.folioUnit) cur.unit = asciiPosText(td.folioUnit, 48);
    if (r.day && String(r.day) > cur.lastDay) cur.lastDay = String(r.day);
    byMem.set(fKey, cur);
  }
  let changed = 0;
  for (const fKey of targets) {
    const safeTag = fKey.replace(/[^A-Z0-9_-]/g, '').slice(0, 48) || (await sha256Hex(fKey)).slice(0, 12).toUpperCase();
    const rowId = `HSP-FOLIO-POS-${siteKey.toUpperCase()}-${safeTag}`;
    const ex = await db.prepare(
      'SELECT rev, voided, payload_json FROM industry_custom_rows WHERE bucket = ?1 AND row_id = ?2'
    ).bind('hsp_folio_charges', rowId).first();
    const exObj = ex ? safeParseJson(ex.payload_json, {}) : {};
    const cur = byMem.get(fKey) || { id: exObj.membership_id || fKey, unit: exObj.folio_unit || '', cents: 0, count: 0, lastDay: '' };
    if (!cur.count && !ex) continue;
    const chargedUsd = round2(cur.cents / 100);
    const body = {
      id: rowId,
      company,
      membership_id: cur.id,
      folio_unit: cur.unit,
      folio_charged_usd: chargedUsd,
      charges_count: cur.count,
      last_sale_day: cur.lastDay,
      source: 'pos_till',
    };
    const same = ex && Number(ex.voided) === 0 &&
      ['membership_id', 'folio_unit', 'folio_charged_usd', 'charges_count', 'last_sale_day'].every(k => exObj[k] === body[k]);
    if (same) continue;
    const rev = (ex ? Number(ex.rev || 1) : 0) + 1;
    const payload = Object.assign({}, body, {
      _customBucket: 'hsp_folio_charges',
      _createdAt: exObj._createdAt || nowIso,
      voided: false,
      rev,
      updated_at: nowIso,
      updatedAt: nowIso,
    });
    await db.prepare(
      'INSERT OR REPLACE INTO industry_custom_rows (bucket, row_id, company, rev, voided, updated_at, payload_json) VALUES (?1,?2,?3,?4,?5,?6,?7)'
    ).bind('hsp_folio_charges', rowId, company, rev, 0, nowIso, JSON.stringify(payload)).run();
    changed++;
  }
  return changed;
}

// ---- Outlet stock depletion (Phase 5) ----
// One server-owned row per resort, day and outlet (bucket hsp_inv_depletion, id
// HSP-DEPL-POS-<SITE>-<yyyymmdd>-<6 hex of the outlet>), re-totalled from what the till sold that day
// (kiosk_pos_sales, voided sales left out) and what it recorded as waste, staff meals or wasted voids
// (kiosk_pos_stock_events). Quantities stay at menu level (menu sku x qty) plus the stock items its
// modifiers name; the Command Center explodes them through the recipe each item had when it first reached
// the row (recipe_units / mod_units, below), or today's recipe for an item never frozen. A day whose outlet
// loses all its lines keeps a zero row, never a tombstone (same rule as the till close rows).
function depletionRowPrefix(siteKey, day) {
  return `HSP-DEPL-POS-${siteKey.toUpperCase()}-${String(day || '').replace(/-/g, '')}-`;
}

function posStockMods(mods, lineQty) {
  const out = [];
  if (!Array.isArray(mods)) return out;
  for (const m of mods.slice(0, 20)) {
    if (!m || typeof m !== 'object') continue;
    const ss = asciiPosText(m.stockSku != null ? m.stockSku : m.stock_sku, 40);
    if (!ss) continue;
    const per = posStockQty(m.stockQty != null ? m.stockQty : m.stock_qty, 1);
    if (!(per > 0)) continue;
    out.push({ sku: ss, qty: round4(per * lineQty) });
  }
  return out;
}

// ---- Recipe frozen at sale time (Phase 5 idea #1) ----
// The first time a menu item, or a modifier's stock item, reaches a day's depletion row, the server works out
// what one unit of it takes from stock through the recipe, batch sub-recipes and units as they stand at that
// moment, and keeps it on the row: recipe_units / mod_units = [[sku, [[stock sku, stock units per unit], ...]], ...].
// Later re-totals of the day keep what the row already holds and only add items it has not seen, so editing a
// recipe, a batch or a stock item's units afterwards never restates a past day's usage or an old count variance.
// The arithmetic is the Command Center's explosion step for step (computeHospitalityInventory: explodeMenu,
// explodeSku, normalizeHspMenuRow, normalizeHspInvItem); server.py does the same. An item whose recipe cannot
// be worked out in full (not on the menu, no stock link, a stock item missing) is not frozen and keeps
// reading today's setup, as before, until a later re-total of that day finds it complete.
const POS_FROZEN_MAX_UNITS = 400;
const POS_FROZEN_MAX_PARTS = 60;

// Same key as hspInvSkuKey in the Command Center.
function posStockSkuKey(v) {
  return String(v === null || v === undefined ? '' : v).trim().toUpperCase().replace(/\s+/g, '-').slice(0, 40);
}

function round9(n) {
  return Math.round((Number(n) || 0) * 1e9) / 1e9;
}

// The stock fields of a stock item, defaulted as normalizeHspInvItem does.
function posNormStockItem(raw, key) {
  const kind = raw.kind === 'batch' ? 'batch' : 'raw';
  const stockUom = String(raw.stock_uom || (kind === 'batch' ? 'Kg' : 'Each')).trim().slice(0, 16) || 'Each';
  const recipeUom = String(raw.recipe_uom || stockUom).trim().slice(0, 16) || stockUom;
  const rps = Number(raw.recipe_per_stock);
  return {
    sku: key,
    kind,
    stockUom,
    recipeUom,
    rps: rps > 0 ? rps : 1,
    batchYield: Math.max(0, Number(raw.batch_yield || 0) || 0),
    produceToStock: kind === 'batch' && Boolean(raw.produce_to_stock),
    batchLines: (kind === 'batch' && Array.isArray(raw.batch_lines) ? raw.batch_lines : [])
      .map(b => ((b && typeof b === 'object') ? { sku: posStockSkuKey(b.sku || b.stock_sku), qty: Math.max(0, Number(b.qty || 0) || 0) } : null))
      .filter(b => b && b.sku && b.qty > 0 && b.sku !== key)
  };
}

// The stock fields of a menu item, defaulted as normalizeHspMenuRow does.
function posNormMenuStock(raw) {
  const cat = String(raw.category || 'Restaurant F&B').trim() || 'Restaurant F&B';
  const bom = (Array.isArray(raw.bom_lines) ? raw.bom_lines : [])
    .map(b => ((b && typeof b === 'object') ? {
      stockSku: String(b.stock_sku || '').trim(),
      ingredient: String(b.ingredient || b.name || '').trim(),
      qty: Math.max(0, Number(b.qty || 0) || 0),
      uom: String(b.uom || 'unit').trim() || 'unit'
    } : null))
    .filter(b => b && (b.ingredient || b.stockSku));
  const mode = (raw.stock_mode === 'recipe_bom' || raw.stock_mode === 'direct_sku' || raw.stock_mode === 'non_stock')
    ? raw.stock_mode
    : (/entrance|admission|gate|chair|valet|service\s*fee|tip|gratuity/i.test(cat)
        ? 'non_stock'
        : (bom.length || Number(raw.recipe_cost || 0) > 0 ? 'recipe_bom' : 'direct_sku'));
  return { mode, stockSku: String(raw.stock_sku || '').trim(), bom };
}

// A stored row the Command Center reads as voided (voided, voided_at or _scheduleVoided set).
function posRowVoidedFlag(obj) {
  return !obj || typeof obj !== 'object' || Array.isArray(obj) || Boolean(obj.voided || obj.voided_at || obj._scheduleVoided);
}

// The menu items and stock items of one resort, keyed the way the Command Center looks them up. Only rows the
// Command Center reads exactly as stored are used: a row is left out (so whatever depends on it is not frozen
// and keeps the Command Center's own reading) when it, or a twin under the same id in another case, is voided by
// any flag, when a row edit (a WF:: patch or a void edit) names it, or when another row claims the same SKU.
async function loadPosRecipeSources(db, company) {
  if (!company) return null;
  let res;
  let edits;
  try {
    res = await db.prepare(
      `SELECT bucket, row_id, voided, payload_json FROM industry_custom_rows
       WHERE bucket IN ('hsp_menu', 'hsp_inv_items') ORDER BY bucket ASC, row_id ASC`
    ).all();
    edits = await db.prepare(
      `SELECT edit_key, payload_json FROM industry_row_edits
       WHERE edit_key LIKE ?1 OR edit_key LIKE ?2 OR payload_json LIKE ?1 OR payload_json LIKE ?2`
    ).bind('%hsp_menu%', '%hsp_inv_items%').all();
  } catch (_) {
    return null;
  }
  // Ids (upper-cased) that are unsafe to read as stored, per bucket.
  const unsafe = { hsp_menu: new Set(), hsp_inv_items: new Set() };
  const seenId = { hsp_menu: new Set(), hsp_inv_items: new Set() };
  for (const r of (res.results || [])) {
    const b = r.bucket;
    const obj = safeParseJson(r.payload_json, null);
    const idsUp = [String(r.row_id || ''), (obj && typeof obj === 'object' && !Array.isArray(obj)) ? String(obj.id || obj.code || '') : '']
      .map(x => x.trim().toUpperCase()).filter(Boolean);
    for (const idUp of new Set(idsUp)) {
      if (seenId[b].has(idUp)) unsafe[b].add(idUp);   // two rows under one id (in any case)
      seenId[b].add(idUp);
      if (Number(r.voided || 0) || posRowVoidedFlag(obj)) unsafe[b].add(idUp);
    }
  }
  for (const e of (edits.results || [])) {
    const key = String(e.edit_key || '');
    const ev = safeParseJson(e.payload_json, null) || {};
    const parts = key.split('::');
    const snap = (ev.void_snapshot && typeof ev.void_snapshot === 'object') ? ev.void_snapshot.domainTblKey : ev.domainTblKey;
    for (const b of ['hsp_menu', 'hsp_inv_items']) {
      const named = parts.length >= 3 && (parts[1].trim() === b || (typeof snap === 'string' && snap.trim() === b));
      if (!named) continue;
      unsafe[b].add(parts.slice(2).join('::').trim().toUpperCase());
      if (typeof ev.primaryId === 'string' && ev.primaryId.trim()) unsafe[b].add(ev.primaryId.trim().toUpperCase());
    }
  }
  // The Command Center keys menu and stock items by the company name exactly (trimmed).
  const coOf = v => String(v === null || v === undefined ? '' : v).trim();
  const menuBySku = new Map();
  const menuById = new Map();
  const items = new Map();
  const ambiguousMenu = new Set();
  const ambiguousItems = new Set();
  for (const r of (res.results || [])) {
    const obj = safeParseJson(r.payload_json, null);
    if (posRowVoidedFlag(obj) || Number(r.voided || 0)) continue;
    if (coOf(obj.company) !== coOf(company)) continue;
    const rowId = String(r.row_id || '');
    const idUp = String(obj.id || obj.code || rowId).trim().toUpperCase();
    if (r.bucket === 'hsp_menu') {
      if (unsafe.hsp_menu.has(idUp) || unsafe.hsp_menu.has(rowId.trim().toUpperCase())) continue;
      const skuK = posStockSkuKey(obj.sku || obj.id || rowId);
      const idK = posStockSkuKey(obj.id || rowId);
      for (const k of new Set([skuK, idK])) {
        if (!k) continue;
        if (menuBySku.has(k) || menuById.has(k)) ambiguousMenu.add(k);
      }
      if (skuK) menuBySku.set(skuK, obj);
      if (idK) menuById.set(idK, obj);
    } else if (r.bucket === 'hsp_inv_items') {
      if (unsafe.hsp_inv_items.has(idUp) || unsafe.hsp_inv_items.has(rowId.trim().toUpperCase())) continue;
      if (obj.active === false) continue;
      const k = posStockSkuKey(obj.sku || obj.code || '') || posStockSkuKey(String(obj.id || rowId).replace(/^INV-[A-Z]{3}-/i, ''));
      if (!k) continue;
      if (items.has(k)) ambiguousItems.add(k);
      items.set(k, posNormStockItem(obj, k));
    }
  }
  for (const k of ambiguousMenu) { menuBySku.delete(k); menuById.delete(k); }
  for (const k of ambiguousItems) items.delete(k);
  return { menuBySku, menuById, items };
}

// A unit worked out from stored figures is frozen only when every part is a finite number of stock units in a
// sane range: a stray value (an infinite quantity, a near-zero unit size) leaves the item on the current recipe.
const POS_FROZEN_MAX_PER_UNIT = 1e6;
function posUnitPartsSane(out) {
  if (!out) return null;
  for (const q of out.values()) {
    if (typeof q !== 'number' || !Number.isFinite(q) || q < 0 || q > POS_FROZEN_MAX_PER_UNIT) return null;
  }
  return out;
}

// Recipe-unit quantity of a stock item -> stock units of raw SKUs (explodeSku). False when a stock item is missing.
function posExplodeSku(src, sku, recipeQty, out, depth, seen) {
  const it = src.items.get(posStockSkuKey(sku));
  if (!it) return false;
  if (it.kind === 'batch' && !it.produceToStock && it.batchLines.length && depth < 4 && !seen.has(it.sku)) {
    const yieldQ = it.batchYield > 0 ? it.batchYield : it.rps;
    const nextSeen = new Set(seen);
    nextSeen.add(it.sku);
    let ok = true;
    for (const bl of it.batchLines) {
      if (!posExplodeSku(src, bl.sku, (bl.qty * recipeQty) / (yieldQ || 1), out, depth + 1, nextSeen)) ok = false;
    }
    return ok;
  }
  out.set(it.sku, (out.get(it.sku) || 0) + recipeQty / (it.rps || 1));
  return true;
}

// One unit of a menu item -> stock units (explodeMenu). Null when it cannot be worked out in full.
function posExplodeMenuUnit(src, menuSku) {
  const raw = src.menuBySku.get(menuSku) || src.menuById.get(menuSku);
  if (!raw) return null;
  const m = posNormMenuStock(raw);
  const out = new Map();
  if (m.mode === 'non_stock') return out;
  if (m.mode === 'direct_sku') {
    if (!m.stockSku) return null;
    const it = src.items.get(posStockSkuKey(m.stockSku));
    if (!it) return null;
    return posExplodeSku(src, m.stockSku, it.rps, out, 1, new Set()) ? posUnitPartsSane(out) : null;
  }
  const linked = m.bom.filter(b => b.stockSku);
  if (!linked.length) return null;
  for (const b of linked) {
    const it = src.items.get(posStockSkuKey(b.stockSku));
    if (!it) return null;
    const uomL = b.uom.toLowerCase();
    let rq = b.qty;
    if (uomL && uomL === it.stockUom.toLowerCase() && uomL !== it.recipeUom.toLowerCase()) rq *= it.rps;
    if (!posExplodeSku(src, b.stockSku, rq, out, 1, new Set())) return null;
  }
  return posUnitPartsSane(out);
}

// One recipe unit of a modifier's stock item -> stock units. Null when a stock item is missing.
function posExplodeModUnit(src, stockSku) {
  const out = new Map();
  return posExplodeSku(src, stockSku, 1, out, 1, new Set()) ? posUnitPartsSane(out) : null;
}

// What the row already froze, plus the items it has not seen yet that can be worked out now (sorted by SKU).
// Each entry is [sku, parts, frozen at]: "recipe as sold" means the recipe when that item's first sale of the
// day reached the cloud. Working out one item never fails the re-total: that item just stays unfrozen.
function freezePosUnits(prev, skus, explode, nowIso) {
  const bySku = (a, c) => (a[0] < c[0] ? -1 : (a[0] > c[0] ? 1 : 0));
  const map = new Map();
  for (const e of (Array.isArray(prev) ? prev : [])) {
    if (!Array.isArray(e) || typeof e[0] !== 'string' || !e[0] || !Array.isArray(e[1]) || map.has(e[0]) || map.size >= POS_FROZEN_MAX_UNITS) continue;
    map.set(e[0], e);
  }
  for (const k of skus) {
    if (!k || map.has(k) || map.size >= POS_FROZEN_MAX_UNITS) continue;
    let out = null;
    try { out = explode(k); } catch (_) { out = null; }
    if (!out || out.size > POS_FROZEN_MAX_PARTS) continue;
    map.set(k, [k, Array.from(out.entries()).sort(bySku).map(([s, q]) => [s, round9(q)]), String(nowIso || '')]);
  }
  return Array.from(map.values()).sort(bySku);
}

// Two tills can re-total the same day at once: one could read the day's sales, the other insert and re-total,
// and the first then overwrite the rows with its older total. Same guard as recomputeVenueRevenue: re-total
// until the day's sales and stock events did not change underneath, and fail (the till resends) if they never settle.
async function mirrorPosStockDepletion(db, siteKey, day, nowIso) {
  if (!posCompanyOf(siteKey) || !/^\d{4}-\d{2}-\d{2}$/.test(String(day || ''))) return 0;
  const src = await loadPosRecipeSources(db, posCompanyOf(siteKey));
  const fingerprint = async () => {
    const a = await db.prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(voided), 0) AS v, COALESCE(SUM(rev), 0) AS r, COALESCE(MAX(updated_at), '') AS u
       FROM kiosk_pos_sales WHERE site_key = ?1 AND day = ?2`
    ).bind(siteKey, day).first();
    const b = await db.prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(voided), 0) AS v, COALESCE(SUM(rev), 0) AS r, COALESCE(MAX(updated_at), '') AS u
       FROM kiosk_pos_stock_events WHERE site_key = ?1 AND day = ?2`
    ).bind(siteKey, day).first();
    // Phase 6 idea #2: an Owner's re-freeze mark for this day landing mid-pass makes the pass run again, so a
    // re-total that read the rows before the mark cannot leave them without it.
    let m = null;
    try {
      const lo = POS_REFREEZE_DOC_PREFIX + depletionRowPrefix(siteKey, day);
      m = await db.prepare('SELECT COUNT(*) AS n, COALESCE(MAX(updated_at), \'\') AS u FROM edge_kv_store WHERE doc_key >= ?1 AND doc_key < ?2')
        .bind(lo, lo + '~').first();
    } catch (_) { m = null; }
    return JSON.stringify([a || {}, b || {}, m || {}]);
  };
  let changed = 0;
  for (let pass = 0; pass < 4; pass++) {
    const before = await fingerprint();
    changed += await mirrorPosStockDepletionOnce(db, siteKey, day, nowIso, src);
    if ((await fingerprint()) === before) return changed;
  }
  throw new Error('outlet stock depletion did not settle');
}

// ---- Phase 6 idea #2: Owner "Re-freeze this day" ----
// A till day keeps the recipe each item had at its first sale that reached the cloud, so a recipe mistake
// fixed at noon would still cost that day at the wrong recipe. The Owner may ask for one day's row (a resort,
// day and outlet) to be frozen again from the recipes as they stand now: the ask is kept as a mark
// (edge_kv_store pos_refreeze:<row id>, with a short log), and every re-total of that day honours a mark
// newer than the row's own refrozen_at. Keeping the ask outside the row means a till re-total running at the
// same moment cannot undo it: its next pass takes the mark again. Only recent days may be re-frozen.
const POS_REFREEZE_DOC_PREFIX = 'pos_refreeze:';
const POS_REFREEZE_MAX_DAYS_BACK = 2;
const POS_REFREEZE_OPS = new Set(['pos_refreeze_day']);

// The calendar day in Beirut (the tills' day) at a moment; UTC+2 when the runtime has no time zones.
function posBeirutDay(iso) {
  const ms = Date.parse(String(iso || '')) || Date.now();
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Beirut', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
  } catch (_) {
    return new Date(ms + 2 * 3600000).toISOString().slice(0, 10);
  }
}

async function readPosRefreezeMarks(db, rowPrefix) {
  const out = new Map();
  try {
    const lo = POS_REFREEZE_DOC_PREFIX + rowPrefix;
    const res = await db.prepare('SELECT doc_key, payload_json FROM edge_kv_store WHERE doc_key >= ?1 AND doc_key < ?2')
      .bind(lo, lo + '~').all();
    for (const r of (res.results || [])) {
      const obj = safeParseJson(r.payload_json, null);
      const rowId = String(r.doc_key || '').slice(POS_REFREEZE_DOC_PREFIX.length);
      if (obj && typeof obj.at === 'string' && obj.at) out.set(rowId, { at: obj.at, by: asciiPosText(obj.by || '', 80) });
    }
  } catch (_) { /* no marks table yet: nothing to honour */ }
  return out;
}

async function handlePosRefreezeDay(env, body, siteKey, session, nowIso) {
  const rowId = String((body && body.rowId) || '').trim().toUpperCase();
  const prefixRe = new RegExp(`^HSP-DEPL-POS-${siteKey.toUpperCase()}-(\\d{8})-[0-9A-F]{6}$`);
  const m = prefixRe.exec(rowId);
  if (!posCompanyOf(siteKey) || !m) return kioskJson({ ok: false, error: 'Choose a till day of this resort.' }, 400);
  const day = `${m[1].slice(0, 4)}-${m[1].slice(4, 6)}-${m[1].slice(6, 8)}`;
  // Till days are Beirut days: today in Beirut and the two days before.
  const today = posBeirutDay(nowIso);
  const todayMs = Date.parse(today + 'T00:00:00Z');
  const earliest = new Date(todayMs - POS_REFREEZE_MAX_DAYS_BACK * 86400000).toISOString().slice(0, 10);
  if (day > today || day < earliest) {
    return kioskJson({ ok: false, error: 'Only today and the two days before can be frozen again.' }, 409);
  }
  const row = await env.DB.prepare('SELECT rev, voided, payload_json FROM industry_custom_rows WHERE bucket = ?1 AND row_id = ?2')
    .bind('hsp_inv_depletion', rowId).first();
  if (!row || Number(row.voided || 0)) return kioskJson({ ok: false, error: 'That till day has no stock row.' }, 404);
  const by = cleanText((session && (session.name || session.email || session.sub)) || 'owner', 80);
  const saved = await mutateKvDoc(env.DB, POS_REFREEZE_DOC_PREFIX + rowId, nowIso, by, obj => {
    const log = (obj && Array.isArray(obj.log)) ? obj.log.filter(e => e && typeof e === 'object').slice(-9) : [];
    log.push({ at: nowIso, by });
    return { at: nowIso, by, log };
  });
  if (!saved.ok) return kioskJson({ ok: false, error: 'The day could not be frozen again. Try again.' }, 503);
  // Re-total that day now; a re-total that raced with this one is caught by reading the row back.
  let after = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await mirrorPosStockDepletion(env.DB, siteKey, day, nowIso);
    } catch (_) {
      return kioskJson({ ok: false, error: 'The mark is saved, but the day could not be re-totalled now. It is applied at the day\'s next till sync, or press again.' }, 503);
    }
    const r2 = await env.DB.prepare('SELECT payload_json FROM industry_custom_rows WHERE bucket = ?1 AND row_id = ?2')
      .bind('hsp_inv_depletion', rowId).first();
    after = r2 ? safeParseJson(r2.payload_json, {}) : null;
    if (after && after.refrozen_at === nowIso) break;
  }
  if (!after || after.refrozen_at !== nowIso) {
    return kioskJson({ ok: false, error: 'The day could not be frozen again. Try again.' }, 503);
  }
  const lines = Array.isArray(after.lines) ? after.lines : [];
  const frozenSkus = new Set((Array.isArray(after.recipe_units) ? after.recipe_units : []).map(e => Array.isArray(e) ? e[0] : '').filter(Boolean));
  const itemSkus = new Set(lines.map(l => posStockSkuKey(l && l.sku)).filter(Boolean));
  let unfrozen = 0;
  for (const k of itemSkus) if (!frozenSkus.has(k)) unfrozen += 1;
  return kioskJson({ ok: true, rowId, day, refrozenAt: nowIso, refrozenBy: by, items: itemSkus.size, frozen: itemSkus.size - unfrozen, unfrozen });
}

async function mirrorPosStockDepletionOnce(db, siteKey, day, nowIso, src = null) {
  const company = posCompanyOf(siteKey);
  if (!company || !/^\d{4}-\d{2}-\d{2}$/.test(String(day || ''))) return 0;
  const byOutlet = new Map();
  const bucketOf = outlet => {
    const key = asciiPosText(outlet, 60) || 'Gate Desk';
    if (!byOutlet.has(key)) byOutlet.set(key, { outlet: key, salesCount: 0, eventsCount: 0, lines: new Map(), mods: new Map() });
    return byOutlet.get(key);
  };
  const addLine = (b, kind, sku, name, qty) => {
    const k = `${kind}|${sku}`;
    const cur = b.lines.get(k) || { kind, sku, name: name || sku, qty: 0 };
    cur.qty = round4(cur.qty + qty);
    if (name && !cur.name) cur.name = name;
    b.lines.set(k, cur);
  };
  const addMod = (b, kind, sku, qty) => {
    const k = `${kind}|${sku}`;
    const cur = b.mods.get(k) || { kind, stock_sku: sku, qty: 0 };
    cur.qty = round4(cur.qty + qty);
    b.mods.set(k, cur);
  };
  const sres = await db.prepare(
    'SELECT payload_json FROM kiosk_pos_sales WHERE site_key = ?1 AND day = ?2 AND voided = 0 ORDER BY id'
  ).bind(siteKey, day).all();
  for (const r of (sres.results || [])) {
    const p = r.payload_json ? safeParseJson(r.payload_json, null) : null;
    if (!p) continue;
    const b = bucketOf(typeof p.outlet === 'string' ? p.outlet : '');
    b.salesCount += 1;
    for (const l of (Array.isArray(p.lines) ? p.lines.slice(0, 100) : [])) {
      if (!l || typeof l !== 'object') continue;
      const sku = asciiPosText(l.sku, 40);
      const qty = posNum(l.qty, 0, 1e6);
      if (!sku || !(qty > 0)) continue;
      // Phase 6: a wristband line rung at the pool bar and settled at the gate takes its stock from the pool bar.
      const lb = (typeof l.outlet === 'string' && asciiPosText(l.outlet, 60)) ? bucketOf(l.outlet) : b;
      addLine(lb, 'sale', sku, asciiPosText(l.name, 80), qty);
      for (const m of posStockMods(l.mods, qty)) addMod(lb, 'sale', m.sku, m.qty);
    }
  }
  const eres = await db.prepare(
    'SELECT kind, payload_json FROM kiosk_pos_stock_events WHERE site_key = ?1 AND day = ?2 AND voided = 0 ORDER BY id'
  ).bind(siteKey, day).all();
  for (const r of (eres.results || [])) {
    const p = r.payload_json ? safeParseJson(r.payload_json, null) : null;
    const kind = String(r.kind || '');
    if (!p || !POS_STOCK_EVENT_KINDS.has(kind)) continue;
    const sku = asciiPosText(p.sku, 40);
    const qty = posNum(p.qty, 0, 1e4);
    if (!sku || !(qty > 0)) continue;
    const b = bucketOf(typeof p.outlet === 'string' ? p.outlet : '');
    b.eventsCount += 1;
    addLine(b, kind, sku, asciiPosText(p.name, 80), qty);
    for (const m of posStockMods(p.mods, qty)) addMod(b, kind, m.sku, m.qty);
  }
  const prefix = depletionRowPrefix(siteKey, day);
  const exRes = await db.prepare(
    'SELECT row_id, rev, voided, payload_json FROM industry_custom_rows WHERE bucket = ?1 AND substr(row_id, 1, length(?2)) = ?2'
  ).bind('hsp_inv_depletion', prefix).all();
  const existing = new Map();
  for (const ex of (exRes.results || [])) existing.set(String(ex.row_id), ex);
  const refreeze = await readPosRefreezeMarks(db, prefix);
  const targets = new Map();
  for (const b of byOutlet.values()) {
    const tag = (await sha256Hex(b.outlet.toLowerCase())).slice(0, 6).toUpperCase();
    targets.set(prefix + tag, b);
  }
  for (const rid of existing.keys()) if (!targets.has(rid)) targets.set(rid, null);
  let changed = 0;
  for (const [rowId, b] of targets) {
    const ex = existing.get(rowId) || null;
    const exObj = ex ? safeParseJson(ex.payload_json, {}) : {};
    const sortK = (a, c) => (a.kind < c.kind ? -1 : (a.kind > c.kind ? 1 : 0)) || (a.sku < c.sku ? -1 : (a.sku > c.sku ? 1 : 0));
    const lines = b ? Array.from(b.lines.values()).sort(sortK) : [];
    const modLines = b ? Array.from(b.mods.values()).sort((a, c) => (a.kind < c.kind ? -1 : (a.kind > c.kind ? 1 : 0)) || (a.stock_sku < c.stock_sku ? -1 : (a.stock_sku > c.stock_sku ? 1 : 0))) : [];
    const outlet = b ? b.outlet : (asciiPosText(exObj.outlet, 60) || 'Gate Desk');
    // Phase 6 idea #2: an Owner's "Re-freeze this day" (a newer mark than the row has taken) starts the
    // row's frozen recipes again from the recipes as they stand now.
    const mark = refreeze.get(rowId) || null;
    const exRefrozenAt = typeof exObj.refrozen_at === 'string' ? exObj.refrozen_at : '';
    const takeMark = Boolean(mark && mark.at > exRefrozenAt);
    const freezeAt = takeMark ? mark.at : nowIso;
    const recipeUnits = freezePosUnits(takeMark ? [] : exObj.recipe_units, lines.map(l => posStockSkuKey(l.sku)), k => (src ? posExplodeMenuUnit(src, k) : null), freezeAt);
    const modUnits = freezePosUnits(takeMark ? [] : exObj.mod_units, modLines.map(m => posStockSkuKey(m.stock_sku)), k => (src ? posExplodeModUnit(src, k) : null), freezeAt);
    const body = {
      id: rowId,
      date: day,
      company,
      outlet,
      store: outlet,
      sales_count: b ? b.salesCount : 0,
      events_count: b ? b.eventsCount : 0,
      lines,
      mod_lines: modLines,
      recipe_units: recipeUnits,
      mod_units: modUnits,
      source: 'pos_till'
    };
    if (takeMark) {
      body.refrozen_at = mark.at;
      body.refrozen_by = mark.by;
    } else if (exRefrozenAt) {
      body.refrozen_at = exRefrozenAt;
      body.refrozen_by = asciiPosText(exObj.refrozen_by || '', 80);
    }
    const sig = o => JSON.stringify([o.outlet, o.sales_count, o.events_count, o.lines || [], o.mod_lines || [], o.recipe_units || [], o.mod_units || [], o.refrozen_at || '']);
    if (ex && Number(ex.voided) === 0 && sig(exObj) === sig(body)) continue;
    const rev = (ex ? Number(ex.rev || 1) : 0) + 1;
    const payload = Object.assign({}, body, {
      _customBucket: 'hsp_inv_depletion',
      _createdAt: exObj._createdAt || nowIso,
      voided: false,
      rev,
      updated_at: nowIso,
      updatedAt: nowIso
    });
    await db.prepare(
      'INSERT OR REPLACE INTO industry_custom_rows (bucket, row_id, company, rev, voided, updated_at, payload_json) VALUES (?1,?2,?3,?4,?5,?6,?7)'
    ).bind('hsp_inv_depletion', rowId, company, rev, 0, nowIso, JSON.stringify(payload)).run();
    changed++;
  }
  return changed;
}

function validatePosStockEvent(e, siteKey, maxDay, minDay) {
  if (!e || typeof e !== 'object') return { ok: false, reason: 'not-an-object' };
  const id = String(e.id || '').trim();
  if (id.length < 8 || id.length > 80 || !/^[A-Za-z0-9_.:-]+$/.test(id)) return { ok: false, reason: 'bad-id' };
  const day = String(e.day || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || (maxDay && day > maxDay) || (minDay && day < minDay)) return { ok: false, id, reason: 'bad-day' };
  if (e.resort !== undefined && e.resort !== null && normSiteKey(e.resort) !== siteKey) return { ok: false, id, reason: 'other-site' };
  const kind = String(e.kind || '').trim();
  if (!POS_STOCK_EVENT_KINDS.has(kind)) return { ok: false, id, reason: 'bad-kind' };
  if (e.outlet !== undefined && e.outlet !== null && (typeof e.outlet !== 'string' || e.outlet.trim().length > 60)) return { ok: false, id, reason: 'bad-outlet' };
  const sku = asciiPosText(e.sku, 40);
  if (!sku) return { ok: false, id, reason: 'bad-sku' };
  const qty = posNum(e.qty, 0, 1e4);
  if (qty === null || !(qty > 0)) return { ok: false, id, reason: 'bad-qty' };
  if (e.mods !== undefined && (!Array.isArray(e.mods) || e.mods.length > 20)) return { ok: false, id, reason: 'bad-mods' };
  const clean = {
    id,
    day,
    kind,
    outlet: asciiPosText(e.outlet || '', 60) || 'Gate Desk',
    sku,
    name: asciiPosText(e.name || sku, 80),
    qty: round4(qty),
    mods: (Array.isArray(e.mods) ? e.mods : []).map(m => ({
      stockSku: asciiPosText(m && (m.stockSku != null ? m.stockSku : m.stock_sku), 40),
      stockQty: posStockQty(m && (m.stockQty != null ? m.stockQty : m.stock_qty), 1)
    })).filter(m => m.stockSku),
    reason: asciiPosText(e.reason || '', 80),
    userId: String(e.userId || 'anon').trim().slice(0, 80) || 'anon',
    userName: asciiPosText(e.userName || '', 80),
    approvedBy: asciiPosText(e.approvedBy || '', 80),
    ts: String(e.ts || '').slice(0, 40),
  };
  return {
    ok: true,
    row: {
      id, day, kind, outlet: clean.outlet, userId: clean.userId,
      voided: e.voided ? 1 : 0,
      rev: Math.max(0, Math.floor(posNum(e.rev, 0, 1e9) || 0)),
      json: JSON.stringify(clean)
    }
  };
}

async function handlePosStockEvents(env, body, siteKey, nowIso) {
  const incoming = Array.isArray(body && body.events) ? body.events : null;
  if (!incoming) return kioskJson({ ok: false, error: 'events[] is required.' }, 400);
  if (incoming.length > POS_MAX_STOCK_EVENTS_PER_REQUEST) {
    return kioskJson({ ok: false, error: `Send at most ${POS_MAX_STOCK_EVENTS_PER_REQUEST} stock events per request.` }, 413);
  }
  if (!posCompanyOf(siteKey)) return kioskJson({ ok: false, error: 'Unknown resort site.' }, 400);
  const maxDay = new Date(Date.parse(nowIso) + 2 * 86400000).toISOString().slice(0, 10);
  const minDay = new Date(Date.parse(nowIso) - 400 * 86400000).toISOString().slice(0, 10);
  const accepted = [];
  const rejected = [];
  const days = new Set();
  for (const e of incoming) {
    const v = validatePosStockEvent(e, siteKey, maxDay, minDay);
    if (!v.ok) {
      rejected.push({ id: v.id || String((e && e.id) || '').slice(0, 80), reason: v.reason });
      continue;
    }
    const r = v.row;
    const ex = await env.DB.prepare(
      'SELECT site_key, day, rev, voided FROM kiosk_pos_stock_events WHERE id = ?1'
    ).bind(r.id).first();
    if (ex && ex.site_key !== siteKey) {
      rejected.push({ id: r.id, reason: 'other-site' });
      continue;
    }
    if (!ex || r.rev >= Number(ex.rev || 0)) {
      // An event voided on the till stays voided; a replayed older copy never brings it back.
      const voided = (ex && Number(ex.voided)) || r.voided ? 1 : 0;
      await env.DB.prepare(
        `INSERT OR REPLACE INTO kiosk_pos_stock_events (id, site_key, day, outlet, kind, user_id, voided, rev, payload_json, updated_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)`
      ).bind(r.id, siteKey, r.day, r.outlet, r.kind, r.userId, voided, r.rev, r.json, nowIso).run();
      days.add(r.day);
      if (ex && ex.day && ex.day !== r.day) days.add(String(ex.day));
    }
    accepted.push(r.id);
  }
  let depletionRows = 0;
  try {
    for (const d of days) depletionRows += await mirrorPosStockDepletion(env.DB, siteKey, d, nowIso);
  } catch (e) {
    return kioskJson({ ok: false, error: 'The outlet stock could not be updated. The till will retry.', mirrorError: String((e && e.message) || e).slice(0, 160), rejected }, 503);
  }
  return kioskJson({ ok: true, events: accepted, rejected, depletionRows, company: posCompanyOf(siteKey) });
}

// A blind count taken on a till: what a person found on the shelf, whole units plus partly used
// bottles read in tenths (0.1 to 1.0). Stored once as the till sent it; nothing about the expected
// quantity goes back to the till. The Command Center compares it with the books and a supervisor posts it.
function validatePosStockCount(c, siteKey, maxDay, minDay) {
  if (!c || typeof c !== 'object') return { ok: false, reason: 'not-an-object' };
  const id = String(c.id || '').trim();
  if (id.length < 8 || id.length > 80 || !/^[A-Za-z0-9_.:-]+$/.test(id)) return { ok: false, reason: 'bad-id' };
  const day = String(c.day || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || (maxDay && day > maxDay) || (minDay && day < minDay)) return { ok: false, id, reason: 'bad-day' };
  if (c.resort !== undefined && c.resort !== null && normSiteKey(c.resort) !== siteKey) return { ok: false, id, reason: 'other-site' };
  if (c.store !== undefined && c.store !== null && (typeof c.store !== 'string' || c.store.trim().length > 60)) return { ok: false, id, reason: 'bad-store' };
  if (!Array.isArray(c.lines) || !c.lines.length || c.lines.length > POS_MAX_COUNT_LINES) return { ok: false, id, reason: 'bad-lines' };
  const bySku = new Map();
  for (const ln of c.lines) {
    if (!ln || typeof ln !== 'object') return { ok: false, id, reason: 'bad-lines' };
    const sku = asciiPosText(ln.sku, 40);
    const full = posNum(ln.full == null ? 0 : ln.full, 0, 1e6);
    if (!sku || full === null) return { ok: false, id, reason: 'bad-lines' };
    const parts = ln.partials === undefined ? [] : ln.partials;
    if (!Array.isArray(parts) || parts.length > POS_MAX_COUNT_PARTIALS) return { ok: false, id, reason: 'bad-partials' };
    const partials = [];
    for (const p of parts) {
      const n = posNum(p, 0.1, 1.0);
      if (n === null) return { ok: false, id, reason: 'bad-partials' };
      partials.push(Math.round(n * 10) / 10);
    }
    const cur = bySku.get(sku) || { sku, name: asciiPosText(ln.name || sku, 80), full: 0, partials: [] };
    cur.full = round4(cur.full + full);
    cur.partials = cur.partials.concat(partials).slice(0, POS_MAX_COUNT_PARTIALS);
    bySku.set(sku, cur);
  }
  const lines = Array.from(bySku.values()).sort((a, b) => (a.sku < b.sku ? -1 : (a.sku > b.sku ? 1 : 0)))
    .map(l => Object.assign({}, l, { qty: round4(l.full + l.partials.reduce((s, x) => s + x, 0)) }));
  return {
    ok: true,
    id,
    day,
    store: asciiPosText(c.store || '', 60) || POS_MAIN_STORE,
    // Before service (open): compared with the books at the start of the day; after close: at its end.
    point: c.point === 'open' ? 'open' : 'close',
    countedBy: asciiPosText(c.countedBy || c.userName || '', 80),
    ts: String(c.ts || '').slice(0, 40),
    lines
  };
}

async function handlePosStockCount(env, body, siteKey, nowIso) {
  const incoming = Array.isArray(body && body.counts) ? body.counts : null;
  if (!incoming) return kioskJson({ ok: false, error: 'counts[] is required.' }, 400);
  if (incoming.length > POS_MAX_COUNTS_PER_REQUEST) {
    return kioskJson({ ok: false, error: `Send at most ${POS_MAX_COUNTS_PER_REQUEST} counts per request.` }, 413);
  }
  const company = posCompanyOf(siteKey);
  if (!company) return kioskJson({ ok: false, error: 'Unknown resort site.' }, 400);
  const maxDay = new Date(Date.parse(nowIso) + 2 * 86400000).toISOString().slice(0, 10);
  const minDay = new Date(Date.parse(nowIso) - 400 * 86400000).toISOString().slice(0, 10);
  const accepted = [];
  const rejected = [];
  for (const c of incoming) {
    const v = validatePosStockCount(c, siteKey, maxDay, minDay);
    if (!v.ok) {
      rejected.push({ id: v.id || String((c && c.id) || '').slice(0, 80), reason: v.reason });
      continue;
    }
    let tag = v.id.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 32);
    if (tag.length < 6) tag = (await sha256Hex(v.id)).slice(0, 16).toUpperCase();
    const rowId = `HSP-CNT-POS-${siteKey.toUpperCase()}-${tag}`;
    const ex = await env.DB.prepare(
      'SELECT company, payload_json FROM industry_custom_rows WHERE bucket = ?1 AND row_id = ?2'
    ).bind('hsp_inv_counts', rowId).first();
    if (ex) {
      // A count is final once stored: a resend is a no-op, never an edit.
      const exObj = safeParseJson(ex.payload_json, {});
      if (String(exObj.till_count_id || '') !== v.id || String(ex.company || '') !== company) {
        rejected.push({ id: v.id, reason: 'conflict' });
        continue;
      }
      accepted.push(v.id);
      continue;
    }
    const payload = {
      id: rowId,
      date: v.day,
      company,
      store: v.store,
      count_point: v.point,
      counted_by: v.countedBy,
      lines: v.lines,
      line_count: v.lines.length,
      status: 'Submitted',
      blind: true,
      till_count_id: v.id,
      submitted_at: v.ts || nowIso,
      source: 'pos_till',
      _customBucket: 'hsp_inv_counts',
      _createdAt: nowIso,
      voided: false,
      rev: 1,
      updated_at: nowIso,
      updatedAt: nowIso
    };
    await env.DB.prepare(
      'INSERT OR REPLACE INTO industry_custom_rows (bucket, row_id, company, rev, voided, updated_at, payload_json) VALUES (?1,?2,?3,?4,?5,?6,?7)'
    ).bind('hsp_inv_counts', rowId, company, 1, 0, nowIso, JSON.stringify(payload)).run();
    accepted.push(v.id);
  }
  return kioskJson({ ok: true, counts: accepted, rejected, company });
}

function venueRowPrefix(siteKey) {
  return `HSP-REV-POS-${siteKey.toUpperCase()}-`;
}

function vatRowPrefix(siteKey) {
  return `HSP-VAT-POS-${siteKey.toUpperCase()}-`;
}

// Re-total venue revenue rows for the given days of one resort. `from` is the resort's posting date:
// a day before it (or any day when no date is set) ends with its rows withdrawn.
async function recomputeVenueRevenue(db, siteKey, days, nowIso, from) {
  const company = posCompanyOf(siteKey);
  if (!company) return 0;
  const dayList = Array.from(new Set(days)).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  let changed = 0;
  const prefix = venueRowPrefix(siteKey);
  const vatPrefix = vatRowPrefix(siteKey);
  const tipsCatName = 'Staff Gratuities & Tips';
  const tipsTag = (await sha256Hex(tipsCatName)).slice(0, 6).toUpperCase();
  for (let i = 0; i < dayList.length; i += 7) {
    const chunk = dayList.slice(i, i + 7);
    const daySet = new Set(chunk);
    const minDay = chunk[0];
    const maxDay = chunk[chunk.length - 1];
    const dayMarks = chunk.map((_, k) => `?${k + 2}`).join(',');
    const fingerprint = async () => {
      const fp = await db.prepare(
        `SELECT COUNT(*) AS n, COALESCE(SUM(voided), 0) AS v, COALESCE(SUM(total_usd), 0) AS s, COALESCE(MAX(updated_at), '') AS u
         FROM kiosk_pos_sales WHERE site_key = ?1 AND day IN (${dayMarks})`
      ).bind(siteKey, ...chunk).first();
      return fp ? `${fp.n}|${fp.v}|${fp.s}|${fp.u}` : '';
    };
   let settled = false;
   for (let pass = 0; pass < 4 && !settled; pass++) {
    const before = await fingerprint();
    const want = new Map();   // row id -> { day, cat, cents, covers, sales }
    const wantVat = new Map(); // hsp_vat row id -> { day, cents, sales }
    const salesRes = await db.prepare(
      `SELECT day, total_usd, rate, payload_json FROM kiosk_pos_sales
       WHERE site_key = ?1 AND voided = 0 AND day IN (${dayMarks}) ORDER BY day, id`
    ).bind(siteKey, ...chunk).all();
    for (const s of (salesRes.results || [])) {
      const day = String(s.day || '');
      if (!daySet.has(day) || !from || day < from) continue;
      const sale = safeParseJson(s.payload_json, {}) || {};
      const td = sale.tender && typeof sale.tender === 'object' ? sale.tender : {};
      const compUsd = Math.max(0, Number(sale.compUSD != null ? sale.compUSD : (td.compUSD || 0)));
      const merchUsd = round2(Math.max(0, (Number(s.total_usd) || 0) - compUsd));
      if (merchUsd > 0) {
        for (const part of splitSaleByCategory(merchUsd, Number(s.rate) || 0, sale.lines)) {
          const tag = (await sha256Hex(part.cat)).slice(0, 6).toUpperCase();
          const rowId = `${prefix}${day.replace(/-/g, '')}-${tag}`;
          const w = want.get(rowId) || { day, cat: part.cat, cents: 0, covers: 0, sales: 0 };
          w.cents += part.cents;
          w.covers += part.qty;
          w.sales += 1;
          want.set(rowId, w);
        }
      }
      const tipUsd = round2(Math.max(0, Number(sale.tipUSD != null ? sale.tipUSD : (td.tipUSD || 0))));
      if (tipUsd > 0) {
        const tipCents = Math.round(tipUsd * 100);
        const revTipId = `${prefix}${day.replace(/-/g, '')}-${tipsTag}`;
        const wt = want.get(revTipId) || { day, cat: tipsCatName, cents: 0, covers: 0, sales: 0 };
        wt.cents += tipCents;
        wt.sales += 1;
        want.set(revTipId, wt);

        const vatTipId = `${vatPrefix}${day.replace(/-/g, '')}-${tipsTag}`;
        const wv = wantVat.get(vatTipId) || { day, cents: 0, sales: 0 };
        wv.cents += tipCents;
        wv.sales += 1;
        wantVat.set(vatTipId, wv);
      }
    }
    const exRes = await db.prepare(
      `SELECT row_id, rev, voided, payload_json FROM industry_custom_rows
       WHERE bucket = 'hsp_revenue' AND row_id >= ?1 AND row_id < ?2`
    ).bind(`${prefix}${minDay.replace(/-/g, '')}`, `${prefix}${maxDay.replace(/-/g, '')}~`).all();
    const existing = new Map();
    for (const r of (exRes.results || [])) {
      const m = /-(\d{8})-[0-9A-F]{6}$/.exec(String(r.row_id || ''));
      if (!m) continue;
      const d = `${m[1].slice(0, 4)}-${m[1].slice(4, 6)}-${m[1].slice(6, 8)}`;
      if (daySet.has(d)) existing.set(String(r.row_id), r);
    }
    const exVatRes = await db.prepare(
      `SELECT row_id, rev, voided, payload_json FROM industry_custom_rows
       WHERE bucket = 'hsp_vat' AND row_id >= ?1 AND row_id < ?2`
    ).bind(`${vatPrefix}${minDay.replace(/-/g, '')}`, `${vatPrefix}${maxDay.replace(/-/g, '')}~`).all();
    const existingVat = new Map();
    for (const r of (exVatRes.results || [])) {
      const m = /-(\d{8})-[0-9A-F]{6}$/.exec(String(r.row_id || ''));
      if (!m) continue;
      const d = `${m[1].slice(0, 4)}-${m[1].slice(4, 6)}-${m[1].slice(6, 8)}`;
      if (daySet.has(d)) existingVat.set(String(r.row_id), r);
    }
    const stmts = [];
    const put = (bucketNm, rowId, payload, rev, voided) => stmts.push(db.prepare(
      'INSERT OR REPLACE INTO industry_custom_rows (bucket, row_id, company, rev, voided, updated_at, payload_json) VALUES (?1,?2,?3,?4,?5,?6,?7)'
    ).bind(bucketNm, rowId, company, rev, voided ? 1 : 0, nowIso, JSON.stringify(payload)));
    for (const [rowId, w] of want.entries()) {
      const ex = existing.get(rowId) || null;
      const exObj = ex ? (safeParseJson(ex.payload_json, {}) || {}) : {};
      const ttc = w.cents / 100;
      const zeroVat = /diesel|tip|gratuities|gratuity|service\s*charge|exempt/i.test(w.cat);
      const ht = zeroVat ? ttc : round2(ttc / (1 + VENUE_VAT_RATE));
      const body = {
        id: rowId,
        date: w.day,
        company,
        outlet: `${company} Gate Till`,
        category: w.cat,
        rooms: 0,
        capacity: 0,
        covers: Math.round(w.covers),
        ht_usd: ht,
        vat_usd: round2(ttc - ht),
        ttc_usd: ttc,
        method: 'Gate Till',
        notes: zeroVat
          ? `Zero-VAT Enforced: ${w.sales} sales pass-through tips excluded from VAT base.`
          : `Gate till, ${w.sales} sales.`,
        source: 'pos_till'
      };
      const same = ex && Number(ex.voided) === 0 &&
        ['category', 'covers', 'ht_usd', 'vat_usd', 'ttc_usd', 'notes'].every(k => exObj[k] === body[k]);
      if (same) continue;
      const rev = (ex ? Number(ex.rev || 1) : 0) + 1;
      put('hsp_revenue', rowId, Object.assign({}, body, {
        _customBucket: 'hsp_revenue',
        _createdAt: exObj._createdAt || nowIso,
        voided: false,
        rev,
        updated_at: nowIso,
        updatedAt: nowIso
      }), rev, false);
    }
    for (const [rowId, ex] of existing.entries()) {
      if (want.has(rowId) || Number(ex.voided) !== 0) continue;
      const exObj = safeParseJson(ex.payload_json, {}) || {};
      const rev = Number(ex.rev || 1) + 1;
      put('hsp_revenue', rowId, Object.assign({}, exObj, { voided: true, rev, updated_at: nowIso, updatedAt: nowIso }), rev, true);
    }
    for (const [rowId, wv] of wantVat.entries()) {
      const ex = existingVat.get(rowId) || null;
      const exObj = ex ? (safeParseJson(ex.payload_json, {}) || {}) : {};
      const ttc = round2(wv.cents / 100);
      const body = {
        id: rowId,
        date: wv.day,
        company,
        doc_ref: `POS-TIP-${siteKey.toUpperCase()}-${wv.day.replace(/-/g, '')}`,
        category: tipsCatName,
        tax_rule: 'Zero-VAT Exempt',
        ht_usd: ttc,
        vat_usd: 0,
        ttc_usd: ttc,
        direction: 'Exempt (Zero-VAT)',
        notes: `Zero-VAT Enforced: ${wv.sales} POS sales pass-through staff tips excluded from VAT base.`,
        source: 'pos_till'
      };
      const same = ex && Number(ex.voided) === 0 &&
        ['ht_usd', 'vat_usd', 'ttc_usd', 'notes'].every(k => exObj[k] === body[k]);
      if (same) continue;
      const rev = (ex ? Number(ex.rev || 1) : 0) + 1;
      put('hsp_vat', rowId, Object.assign({}, body, {
        _customBucket: 'hsp_vat',
        _createdAt: exObj._createdAt || nowIso,
        voided: false,
        rev,
        updated_at: nowIso,
        updatedAt: nowIso
      }), rev, false);
    }
    for (const [rowId, ex] of existingVat.entries()) {
      if (wantVat.has(rowId) || Number(ex.voided) !== 0) continue;
      const exObj = safeParseJson(ex.payload_json, {}) || {};
      const rev = Number(ex.rev || 1) + 1;
      put('hsp_vat', rowId, Object.assign({}, exObj, { voided: true, rev, updated_at: nowIso, updatedAt: nowIso }), rev, true);
    }
    for (let j = 0; j < stmts.length; j += 40) await db.batch(stmts.slice(j, j + 40));
    changed += stmts.length;
    settled = (await fingerprint()) === before;
   }
   // Sales kept arriving through every pass: say so, and the till sends its batch again.
   if (!settled) throw new Error('venue revenue did not settle');
  }
  return changed;
}

async function handlePosRevenuePosting(env, op, body, session, nowIso) {
  const posting = await readPosRevenuePosting(env.DB);
  const listOut = () => Object.keys(POS_SITE_COMPANY).map(code => ({
    code: code.toUpperCase(), company: POS_SITE_COMPANY[code],
    from: posting[code].from, set_at: posting[code].set_at, set_by: posting[code].set_by
  }));
  if (op === 'get_pos_revenue_posting') return kioskJson({ ok: true, sites: listOut() });

  const siteIn = normSiteKey(body && body.site);
  if (!posCompanyOf(siteIn)) return kioskJson({ ok: false, error: 'Choose a resort from the list.' }, 400);
  const fromIn = String((body && body.from) || '').trim();
  if (fromIn && (!/^\d{4}-\d{2}-\d{2}$/.test(fromIn) || Number.isNaN(Date.parse(fromIn + 'T00:00:00Z')) || fromIn < '2020-01-01')) {
    return kioskJson({ ok: false, error: 'Give the date as YYYY-MM-DD, or leave it empty to stop posting.' }, 400);
  }
  const by = cleanText((session && (session.name || session.email || session.sub)) || 'owner', 120);
  // Written only if nobody else changed the dates in the meantime; otherwise re-read and applied again.
  let oldFrom = '';
  let same = false;
  let stale = false;
  // The window says which date it is changing from. If someone else changed it meanwhile, nothing is saved.
  const expectIn = (body && typeof body.expect === 'string') ? body.expect.trim() : null;
  const saved = await mutateKvDoc(env.DB, POS_REVENUE_DOC, nowIso, by, obj => {
    const sites = (obj && obj.sites && typeof obj.sites === 'object') ? Object.assign({}, obj.sites) : {};
    const cur = Object.prototype.hasOwnProperty.call(sites, siteIn) && sites[siteIn] && typeof sites[siteIn] === 'object' ? sites[siteIn] : null;
    oldFrom = cur && /^\d{4}-\d{2}-\d{2}$/.test(String(cur.from || '')) ? String(cur.from) : '';
    same = oldFrom === fromIn;
    stale = expectIn !== null && expectIn !== oldFrom;
    if (same || stale) return null;
    sites[siteIn] = { from: fromIn, set_at: nowIso, set_by: by };
    return { sites };
  });
  if (stale) {
    posting[siteIn] = Object.assign({}, posting[siteIn], { from: oldFrom });
    return kioskJson({ ok: false, error: 'This date was changed from another window. Check it and save again.', sites: listOut() }, 409);
  }
  if (!saved.ok) return kioskJson({ ok: false, error: 'The date could not be saved. Try again.' }, 503);
  if (!same) posting[siteIn] = { from: fromIn, set_at: nowIso, set_by: by };

  // Bring the stored rows in line with the date: every day with sales on or after it, and every day that
  // still has a posted row. This also runs when the date is unchanged, so saving the same date again
  // repairs a re-total that was cut short; when the rows already match it writes nothing.
  const days = new Set();
  if (fromIn) {
    const dRes = await env.DB.prepare('SELECT DISTINCT day FROM kiosk_pos_sales WHERE site_key = ?1 AND day >= ?2').bind(siteIn, fromIn).all();
    for (const r of (dRes.results || [])) days.add(String(r.day || ''));
  }
  const prefix = venueRowPrefix(siteIn);
  const vatPrefix = vatRowPrefix(siteIn);
  const rRes = await env.DB.prepare(
    "SELECT row_id FROM industry_custom_rows WHERE bucket IN ('hsp_revenue', 'hsp_vat') AND voided = 0 AND ((row_id >= ?1 AND row_id < ?2) OR (row_id >= ?3 AND row_id < ?4))"
  ).bind(prefix, `${prefix}~`, vatPrefix, `${vatPrefix}~`).all();
  for (const r of (rRes.results || [])) {
    const m = /-(\d{8})-[0-9A-F]{6}$/.exec(String(r.row_id || ''));
    if (m) days.add(`${m[1].slice(0, 4)}-${m[1].slice(4, 6)}-${m[1].slice(6, 8)}`);
  }
  let changedRows = 0;
  try {
    changedRows = await recomputeVenueRevenue(env.DB, siteIn, Array.from(days), nowIso, fromIn);
  } catch (_) {
    return kioskJson({ ok: false, error: 'The date is saved, but the revenue rows could not be brought in line. Save the same date again.', sites: listOut() }, 503);
  }
  return kioskJson({ ok: true, sites: listOut(), changedRows });
}

async function handlePosSales(env, body, siteKey, nowIso) {
  const incoming = Array.isArray(body && body.sales) ? body.sales : null;
  if (!incoming) return kioskJson({ ok: false, error: 'sales[] is required.' }, 400);
  if (incoming.length > POS_MAX_SALES_PER_REQUEST) {
    return kioskJson({ ok: false, error: `Send at most ${POS_MAX_SALES_PER_REQUEST} sales per request.` }, 413);
  }
  // A till's clock can run a little ahead; anything dated more than two days from now is a bad clock.
  // A till that was offline for a season may still send its backlog; anything older than 400 days is not a backlog.
  const maxDay = new Date(Date.parse(nowIso) + 2 * 86400000).toISOString().slice(0, 10);
  const minDay = new Date(Date.parse(nowIso) - 400 * 86400000).toISOString().slice(0, 10);
  const accepted = [];
  const rejected = [];
  const touched = new Map();
  const touchedFolios = new Set();
  for (const s of incoming) {
    const v = validatePosSale(s, siteKey, maxDay, minDay);
    if (!v.ok) {
      rejected.push({ id: v.id || String((s && s.id) || '').slice(0, 80), reason: v.reason });
      continue;
    }
    const r = v.row;
    const ex = await env.DB.prepare(
      'SELECT site_key, day, user_id, rev, voided, payload_json FROM kiosk_pos_sales WHERE id = ?1'
    ).bind(r.id).first();
    if (ex && ex.site_key !== siteKey) {
      rejected.push({ id: r.id, reason: 'other-site' });
      continue;
    }
    if (!ex || r.rev >= Number(ex.rev || 0)) {
      const exObj = ex && ex.payload_json ? safeParseJson(ex.payload_json, null) : null;
      const oldFolio = exObj && exObj.tender && exObj.tender.folioId ? String(exObj.tender.folioId).trim() : '';
      const newFolio = s && s.tender && s.tender.folioId ? String(s.tender.folioId).trim() : '';
      if (oldFolio) touchedFolios.add(oldFolio);
      if (newFolio) touchedFolios.add(newFolio);
      // A void is final on the till, so it is never undone by a later or replayed copy.
      const voided = (ex && Number(ex.voided)) || r.voided ? 1 : 0;
      await env.DB.prepare(
        `INSERT OR REPLACE INTO kiosk_pos_sales
         (id, site_key, day, num, user_id, user_name, total_usd, total_lbp, net_usd, net_lbp, rate, voided, rev, payload_json, updated_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15)`
      ).bind(
        r.id, siteKey, r.day, r.num, r.userId, r.userName,
        r.totalUsd, r.totalLbp, r.netUsd, r.netLbp, r.rate, voided, r.rev, r.json, nowIso
      ).run();
      touched.set(`${r.day}|${r.userId}`, { day: r.day, userId: r.userId });
      if (ex && (ex.day !== r.day || ex.user_id !== r.userId)) {
        touched.set(`${ex.day}|${ex.user_id}`, { day: ex.day, userId: ex.user_id });
      }
    }
    accepted.push(r.id);
  }
  let mirrored = 0;
  let mirrorError = '';
  for (const t of touched.values()) {
    try {
      if (await mirrorPosTillClose(env.DB, siteKey, t.day, t.userId, nowIso)) mirrored++;
    } catch (e) {
      mirrorError = String((e && e.message) || e).slice(0, 160);
    }
  }
  if (!mirrorError && touchedFolios.size) {
    try {
      await mirrorPosFolioCharges(env.DB, siteKey, touchedFolios, nowIso);
    } catch (e) {
      mirrorError = String((e && e.message) || e).slice(0, 160);
    }
  }
  // Outlet stock depletion (Phase 5): the days touched by this batch are re-totalled per outlet.
  let depletionRows = 0;
  if (!mirrorError && touched.size && posCompanyOf(siteKey)) {
    try {
      for (const d of new Set(Array.from(touched.values()).map(t => t.day))) {
        depletionRows += await mirrorPosStockDepletion(env.DB, siteKey, d, nowIso);
      }
    } catch (e) {
      mirrorError = String((e && e.message) || e).slice(0, 160);
    }
  }
  // Venue revenue, only for a resort whose posting date is set and only for days on or after it.
  let revenueRows = 0;
  if (!mirrorError && touched.size && posCompanyOf(siteKey)) {
    try {
      const allDays = Array.from(new Set(Array.from(touched.values()).map(t => t.day)));
      let from = (await readPosRevenuePosting(env.DB))[siteKey].from;
      if (from) {
        const days = allDays.filter(d => d >= from);
        if (days.length) revenueRows = await recomputeVenueRevenue(env.DB, siteKey, days, nowIso, from);
      }
      // If the Owner moved or cleared the date while this batch was being totalled, the days are brought
      // in line with the date as it is now (rows for days no longer posted are withdrawn).
      for (let i = 0; i < 3; i++) {
        const now = (await readPosRevenuePosting(env.DB))[siteKey].from;
        if (now === from) break;
        from = now;
        revenueRows += await recomputeVenueRevenue(env.DB, siteKey, allDays, nowIso, from);
      }
    } catch (e) {
      mirrorError = String((e && e.message) || e).slice(0, 160);
    }
  }
  if (mirrorError) {
    // The sales are stored, but the till must send them again so the register is re-totalled: a replay
    // changes nothing in kiosk_pos_sales and touches the same cashier-days.
    return kioskJson({ ok: false, error: 'The till close register could not be updated. The till will retry.', mirrorError, rejected }, 503);
  }
  return kioskJson({ ok: true, sales: accepted, rejected, mirrored, revenueRows, depletionRows, company: posCompanyOf(siteKey) });
}

// ---- Door tablet punches, read by the Command Center (Payroll & Attendance) ----
// Session only: a station key can never read punches back. A seat sees the sites of the companies it
// has access to. Rows come oldest change first with a cursor, so a browser pulls only what is new to it.
// The audit snapshot stays in the database and is never sent in this list.
const PUNCH_FEED_MAX = 500;
// The audit photo sits inside payload_json; only the four small fields are read out of it.
const PUNCH_FEED_COLS = `id, site_key, staff_id, staff_name, ts, day, direction, method, rev, voided, updated_at,
  json_extract(payload_json, '$.tzOffsetMin') AS tz, json_extract(payload_json, '$.confidence') AS conf,
  json_extract(payload_json, '$.note') AS note, json_extract(payload_json, '$.device') AS device`;

function feedPunchOf(r) {
  const tz = r.tz === null || r.tz === undefined ? NaN : Number(r.tz);
  const conf = r.conf === null || r.conf === undefined ? NaN : Number(r.conf);
  return {
    id: String(r.id || ''),
    site: String(r.site_key || '').toUpperCase(),
    company: siteCompanyOf(String(r.site_key || '')),
    staffId: cleanText(r.staff_id, 80),
    staffName: cleanText(r.staff_name, 120),
    ts: cleanText(r.ts, 40),
    day: cleanText(r.day, 10),
    direction: String(r.direction || '').toLowerCase() === 'out' ? 'out' : 'in',
    method: cleanText(r.method, 20),
    rev: Number(r.rev) || 0,
    voided: Number(r.voided) !== 0,
    tzOffsetMin: Number.isFinite(tz) && Math.abs(tz) <= 900 ? tz : null,
    confidence: Number.isFinite(conf) ? Math.round(conf * 1000) / 1000 : null,
    note: cleanText(r.note, 200),
    device: cleanText(r.device, 60),
    updated_at: String(r.updated_at || '')
  };
}
// A name as it is compared between punches: outer spaces off, inner runs of spaces as one, A to Z lowered.
// (ASCII letters only, on purpose: it is exactly what the database's own lower() does, so the statement
// and this code always agree.)
function punchNameKey(raw) {
  return String(raw || '').replace(/\s+/g, ' ').trim().replace(/[A-Z]/g, ch => ch.toLowerCase());
}
// The keys a punch's person is followed by: the tablet's staff id when it has one, and the name.
function punchPersonKeys(r) {
  const sid = String(r.staff_id || '');
  const name = punchNameKey(r.staff_name);
  const out = [];
  if (sid) out.push(`i:${sid}`);
  if (name) out.push(`n:${name}`);
  return out;
}
function shiftIsoDay(day, delta) {
  const [y, m, d] = String(day).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
}
const PUNCH_FEED_SETTLE_MS = 60000;
const PUNCH_CONTEXT_DAYS = 2;
const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

// Same-origin only: this list is for the signed-in Command Center, so it carries no cross-origin headers.
function feedJson(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}
export async function handleKioskPunchFeed(request, env, session, body, helpers = {}) {
  if (!session) return feedJson({ ok: false, error: 'Sign in to read attendance punches.' }, 401);
  if (!env || !env.DB) return feedJson({ ok: false, error: 'Kiosk database unavailable.' }, 503);
  await ensureKioskSchema(env.DB);
  const isOwner = typeof helpers.isOwnerOrFullGroupSession === 'function' && helpers.isOwnerOrFullGroupSession(session);
  const canAccess = typeof helpers.canAccessCompany === 'function' ? helpers.canAccessCompany : null;
  const sites = Object.keys(KIOSK_SITE_COMPANY).filter(code => isOwner || (canAccess && canAccess(session, KIOSK_SITE_COMPANY[code])));
  if (!sites.length) return feedJson({ ok: true, punches: [], more: false, cursor: { since: '', sinceId: '' } });

  const b = body || {};
  const since = cleanText(b.since, 40);
  const sinceId = cleanText(b.sinceId, 80);
  const fromDay = ISO_DAY_RE.test(String(b.fromDay || '')) ? String(b.fromDay) : '0000-00-00';
  const limit = Math.max(1, Math.min(PUNCH_FEED_MAX, Math.floor(Number(b.limit) || PUNCH_FEED_MAX)));
  // A tablet's upload stamps all its punches with one time and writes them one after another. Rows stamped
  // within the last minute may still be arriving, and a cursor that had passed them would skip the rest,
  // so only rows older than that are handed out. A punch therefore shows here about a minute after it syncs.
  const settleMs = Number.isFinite(helpers.settleMs) ? Math.max(0, helpers.settleMs) : PUNCH_FEED_SETTLE_MS;
  const settledBefore = new Date(Date.now() - settleMs).toISOString();
  // Site codes come from the fixed list above, never from the request, so they are safe to place in the statement.
  const siteList = sites.map(s => `'${s.replace(/[^a-z0-9_-]/g, '')}'`).join(',');
  const res = await env.DB.prepare(
    `SELECT ${PUNCH_FEED_COLS} FROM kiosk_punches_ext
     WHERE site_key IN (${siteList}) AND day >= ?1 AND (updated_at > ?2 OR (updated_at = ?2 AND id > ?3)) AND updated_at <= ?5
     ORDER BY updated_at ASC, id ASC LIMIT ?4`
  ).bind(fromDay, since, sinceId, limit + 1, settledBefore).all();
  const rows = res.results || [];
  const more = rows.length > limit;
  const page = more ? rows.slice(0, limit) : rows;
  const punches = page.map(feedPunchOf);

  // Each person in this page comes with all their other punches of the two days either side of the ones
  // that changed, so the Command Center pairs IN with OUT from the complete set, never from what one
  // browser happens to hold.
  // A first pull hands over every punch from its starting day on, page after page, so it asks for no
  // context (the pages themselves are the complete set). Every later pull gets it.
  const wantContext = !(b.noContext === true);
  const context = [];
  const sent = new Set(page.map(r => String(r.id)));
  const bySite = new Map();
  // A person is followed by staff id and by name: the same person can sit under two ids on one site
  // (added on two tablets before either had the roster), and the Command Center knows people by name.
  const addWho = (g, who, day) => {
    const days = g.people.get(who) || new Set();
    // Two days either side: the Command Center settles the day before, of and after a changed punch, and a
    // shift that crosses midnight has its other punch one more day out.
    for (let d = -PUNCH_CONTEXT_DAYS; d <= PUNCH_CONTEXT_DAYS; d++) days.add(shiftIsoDay(day, d));
    g.people.set(who, days);
  };
  for (const r of (wantContext ? page : [])) {
    const sk = String(r.site_key || '');
    const day = String(r.day || '');
    if (!ISO_DAY_RE.test(day)) continue;
    const g = bySite.get(sk) || { people: new Map(), min: day, max: day };
    if (day < g.min) g.min = day;
    if (day > g.max) g.max = day;
    for (const who of punchPersonKeys(r)) addWho(g, who, day);
    bySite.set(sk, g);
  }
  for (const [sk, g] of bySite.entries()) {
    const ids = [];
    const names = [];
    for (const who of g.people.keys()) (who.startsWith('i:') ? ids : names).push(who.slice(2));
    // Only the days that matter are read when they are few (the usual case: today and its neighbours);
    // a page that spans many days falls back to the range between its first and last day.
    const dayUnion = new Set();
    for (const days of g.people.values()) for (const d of days) dayUnion.add(d);
    const dayList = dayUnion.size <= 12 ? Array.from(dayUnion).sort() : null;
    const perStmt = dayList ? 70 : 80;   // D1 allows 100 bound values per statement
    for (const [col, vals] of [['staff_id', ids], ['lower(trim(staff_name))', names]]) {
      for (let i = 0; i < vals.length; i += perStmt) {
        const part = vals.slice(i, i + perStmt);
        const first = dayList ? 2 + dayList.length : 4;
        const marks = part.map((_, k) => `?${k + first}`).join(',');
        const dayCond = dayList ? `day IN (${dayList.map((_, k) => `?${k + 2}`).join(',')})` : 'day >= ?2 AND day <= ?3';
        const dayArgs = dayList || [shiftIsoDay(g.min, -PUNCH_CONTEXT_DAYS), shiftIsoDay(g.max, PUNCH_CONTEXT_DAYS)];
        const cr = await env.DB.prepare(
          `SELECT ${PUNCH_FEED_COLS} FROM kiosk_punches_ext
           WHERE site_key = ?1 AND ${dayCond} AND ${col} IN (${marks}) ORDER BY ts, id`
        ).bind(sk, ...dayArgs, ...part).all();
        for (const r of (cr.results || [])) {
          const id = String(r.id || '');
          const day = String(r.day || '');
          const wanted = punchPersonKeys(r).some(who => { const days = g.people.get(who); return Boolean(days && days.has(day)); });
          if (sent.has(id) || !wanted) continue;
          sent.add(id);
          context.push(feedPunchOf(r));
        }
      }
    }
  }  const last = page.length ? page[page.length - 1] : null;
  return feedJson({
    ok: true,
    punches,
    context,
    more,
    cursor: last ? { since: String(last.updated_at || ''), sinceId: String(last.id || '') } : { since, sinceId }
  });
}

function summarizePosSaleLines(lines) {
  if (!Array.isArray(lines) || !lines.length) return 'Gate Till Sale';
  const parts = [];
  for (const l of lines) {
    if (!l || typeof l !== 'object') continue;
    const qty = posNum(l.qty, 0, 1e6);
    const label = cleanText(l.name || l.category || l.sku || 'Item', 60);
    if (!label) continue;
    parts.push(qty !== null && qty !== 1 ? `${qty}x ${label}` : label);
  }
  return parts.length ? cleanText(parts.join(', '), 200) : 'Gate Till Sale';
}

async function loadPosVoidRekeyWindowMin(db) {
  let winMin = 180;
  let foundInSql = false;
  if (!db) return winMin;
  try {
    const res = await db.prepare(
      `SELECT id, payload_json FROM alert_rules WHERE id IN ('ind_hsp_10', 'S19')`
    ).all();
    const byId = new Map();
    for (const r of (res.results || [])) {
      const obj = safeParseJson(r.payload_json, null);
      if (obj && typeof obj === 'object') byId.set(String(r.id), obj);
    }
    const ov = byId.get('ind_hsp_10') || byId.get('S19');
    const rawW = ov && ov.params ? Number(ov.params.rekey_window_min) : NaN;
    if (Number.isFinite(rawW)) {
      winMin = Math.max(15, Math.min(720, Math.round(rawW)));
      foundInSql = true;
    }
  } catch (_) {}
  if (!foundInSql) {
    try {
      const kv = await db.prepare(
        `SELECT payload_json FROM edge_kv_store WHERE doc_key = 'mfg_web_store'`
      ).first();
      const doc = kv && kv.payload_json ? safeParseJson(kv.payload_json, null) : null;
      const overrides = doc && doc.alertRules && doc.alertRules.overrides;
      const ov = overrides && (overrides.ind_hsp_10 || overrides.S19);
      const rawW = ov && ov.params ? Number(ov.params.rekey_window_min) : NaN;
      if (Number.isFinite(rawW)) {
        winMin = Math.max(15, Math.min(720, Math.round(rawW)));
      }
    } catch (_) {}
  }
  return winMin;
}

export async function handleKioskPosVoidFeed(request, env, session, body, helpers = {}) {
  if (!session) return feedJson({ ok: false, error: 'Sign in to read POS voids.' }, 401);
  const roleStr = String((session && session.role) || '').trim();
  const canView = !/^Custom/i.test(roleStr) && /Owner|Full Access|Admin|Supervisor/i.test(roleStr);
  if (!canView) return feedJson({ ok: false, error: 'Void Log requires Supervisor or Owner access.' }, 403);
  if (!env || !env.DB) return feedJson({ ok: false, error: 'Kiosk database unavailable.' }, 503);
  await ensureKioskSchema(env.DB);
  const isOwner = typeof helpers.isOwnerOrFullGroupSession === 'function' && helpers.isOwnerOrFullGroupSession(session);
  const canAccess = typeof helpers.canAccessCompany === 'function' ? helpers.canAccessCompany : null;
  const sites = Object.keys(POS_SITE_COMPANY).filter(code => isOwner || (canAccess && canAccess(session, POS_SITE_COMPANY[code])));
  if (!sites.length) return feedJson({ ok: true, voids: [] });

  const b = body || {};
  const limit = Math.max(1, Math.min(250, Math.floor(Number(b.limit) || 200)));
  const rekeyWindowMin = await loadPosVoidRekeyWindowMin(env.DB);
  const siteMarks = sites.map((_, i) => `?${i + 1}`).join(',');
  const res = await env.DB.prepare(
    `SELECT id, site_key, day, num, user_id, user_name, total_usd, total_lbp, net_usd, rate, updated_at, payload_json
     FROM kiosk_pos_sales
     WHERE site_key IN (${siteMarks}) AND voided = 1
     ORDER BY updated_at DESC, id DESC LIMIT ?${sites.length + 1}`
  ).bind(...sites, limit).all();

  const rawRows = res.results || [];
  const days = Array.from(new Set(rawRows.map(r => cleanText(r.day, 10)).filter(Boolean)));
  const activeBySiteDay = new Map();
  if (days.length) {
    try {
      const aSiteMarks = sites.map((_, i) => `?${i + 1}`).join(',');
      const aDayMarks = days.map((_, i) => `?${sites.length + i + 1}`).join(',');
      const actRes = await env.DB.prepare(
        `SELECT id, site_key, day, num, user_id, user_name, total_usd, net_usd, updated_at, payload_json
         FROM kiosk_pos_sales
         WHERE site_key IN (${aSiteMarks}) AND day IN (${aDayMarks}) AND COALESCE(voided, 0) = 0`
      ).bind(...sites, ...days).all();
      for (const ar of (actRes.results || [])) {
        const key = `${String(ar.site_key || '').trim().toLowerCase()}::${cleanText(ar.day, 10)}`;
        if (!activeBySiteDay.has(key)) activeBySiteDay.set(key, []);
        const aSale = safeParseJson(ar.payload_json, {}) || {};
        const aRawTs = aSale.ts || aSale.created_at || aSale.createdAt || ar.updated_at || '';
        const aMs = typeof aRawTs === 'number' ? aRawTs : Date.parse(String(aRawTs || '').trim());
        const aNum = parseInt(String(ar.num || '').replace(/\D+/g, ''), 10);
        activeBySiteDay.get(key).push({
          id: cleanText(ar.id, 80),
          num: cleanText(ar.num, 60),
          numInt: Number.isFinite(aNum) ? aNum : null,
          userId: cleanText(ar.user_id, 80).toLowerCase(),
          userName: cleanText(ar.user_name || aSale.cashier || '', 120).toLowerCase(),
          totalUsd: round2(Number(ar.total_usd) || Number(ar.net_usd) || 0),
          ms: Number.isFinite(aMs) ? aMs : null
        });
      }
    } catch (_) {}
  }

  const voids = [];
  for (const r of rawRows) {
    const sk = String(r.site_key || '').trim().toLowerCase();
    const company = posCompanyOf(sk);
    if (!company) continue;
    const sale = safeParseJson(r.payload_json, {}) || {};
    const lines = Array.isArray(sale.lines)
      ? sale.lines.slice(0, 40).map(l => ({
        sku: cleanText(l && l.sku, 40),
        name: cleanText((l && (l.name || l.category)) || '', 80),
        category: cleanText(l && l.category, 60),
        qty: Number(l && l.qty) || 0,
        price: Number(l && l.price) || 0,
        cur: cleanText((l && l.cur) || 'USD', 8)
      }))
      : [];
    const voidedAt = cleanText(sale.voided_at || sale.voidedAt || r.updated_at || sale.ts || '', 40);
    const voidedBy = cleanText(sale.voided_by || sale.voidedBy || r.user_name || 'Till Cashier', 120);
    const printedBeforeVoid = Boolean(
      sale.printed === true
      || sale.printed_before_void === true
      || sale.printed_at
      || sale.last_printed_at
      || Number(sale.print_count || 0) > 0
    );
    const vUsd = round2(Number(r.total_usd) || Number(r.net_usd) || 0);
    const vMs = (() => {
      const raw = sale.voided_at || sale.voidedAt || r.updated_at || sale.ts || '';
      const ms = typeof raw === 'number' ? raw : Date.parse(String(raw || '').trim());
      return Number.isFinite(ms) ? ms : null;
    })();
    const vNumInt = (() => {
      const n = parseInt(String(r.num || '').replace(/\D+/g, ''), 10);
      return Number.isFinite(n) ? n : null;
    })();
    const vKeys = new Set([cleanText(r.user_id, 80).toLowerCase(), cleanText(r.user_name, 120).toLowerCase(), cleanText(sale.cashier, 120).toLowerCase(), voidedBy.toLowerCase()].filter(Boolean));
    let lowerRekey = null;
    if (vUsd > 0) {
      const cands = activeBySiteDay.get(`${sk}::${cleanText(r.day, 10)}`) || [];
      let bestDelta = Infinity;
      for (const act of cands) {
        if (!act || !(act.totalUsd > 0 && act.totalUsd < vUsd - 0.01)) continue;
        const aKeys = [act.userId, act.userName].filter(Boolean);
        if (vKeys.size && aKeys.length && !aKeys.some(k => vKeys.has(k))) continue;
        let deltaMin = null;
        if (vMs !== null && act.ms !== null) {
          const dm = Math.round((act.ms - vMs) / 60000);
          if (dm >= -5 && dm <= rekeyWindowMin) deltaMin = Math.max(0, dm);
        } else if (vNumInt !== null && act.numInt !== null) {
          if (act.numInt > vNumInt && act.numInt - vNumInt <= 5) deltaMin = 0;
        }
        if (deltaMin === null) continue;
        if (deltaMin < bestDelta || (deltaMin === bestDelta && (!lowerRekey || (vUsd - act.totalUsd) > lowerRekey.drop_usd))) {
          bestDelta = deltaMin;
          lowerRekey = {
            id: act.id,
            num: act.num,
            total_usd: act.totalUsd,
            drop_usd: round2(vUsd - act.totalUsd),
            delta_min: deltaMin
          };
        }
      }
    }
    voids.push({
      id: cleanText(r.id, 80),
      site: sk.toUpperCase(),
      company,
      day: cleanText(r.day, 10),
      num: cleanText(r.num, 60),
      user_id: cleanText(r.user_id, 80),
      user_name: cleanText(r.user_name, 120),
      total_usd: round2(Number(r.total_usd) || 0),
      total_lbp: Math.round(Number(r.total_lbp) || 0),
      net_usd: round2(Number(r.net_usd) || 0),
      rate: Number(r.rate) || 0,
      summary: summarizePosSaleLines(sale.lines),
      lines,
      voided_at: voidedAt,
      voided_by: voidedBy,
      void_reason: cleanText(sale.void_reason || sale.voidReason || sale.note || '', 240),
      printed_before_void: printedBeforeVoid,
      lower_rekey: lowerRekey
    });
  }
  return feedJson({ ok: true, voids });
}
function match1NDescriptors(probe, rosterRows, opts = {}) {
  const threshold = Math.max(0.32, Math.min(0.58, Number(opts.threshold || 0.50)));
  const minMargin = Math.max(0.05, Number(opts.minMargin || 0.08));
  const minSamples = Math.max(1, Number(opts.minSamples || 1));

  const perPerson = [];
  for (const r of rosterRows) {
    if (!r || Number(r.active) === 0) continue;
    const samples = safeParseJson(r.face_samples, []).filter(isValidVec128);
    if (samples.length < minSamples) continue;
    let bestD = Infinity;
    for (const s of samples) {
      const d = euclidean128(probe, s);
      if (d < bestD) bestD = d;
    }
    if (Number.isFinite(bestD)) {
      perPerson.push({ row: r, dist: bestD });
    }
  }

  if (!perPerson.length) {
    return { matched: false, reason: 'no-enrolments' };
  }
  perPerson.sort((a, b) => a.dist - b.dist);
  const best = perPerson[0];
  const runnerUp = perPerson.length > 1 ? perPerson[1] : null;
  if (best.dist > threshold) {
    return { matched: false, reason: 'far' };
  }
  if (runnerUp && (runnerUp.dist - best.dist) < minMargin) {
    return { matched: false, reason: 'ambiguous' };
  }
  return {
    matched: true,
    row: best.row,
    weak: best.dist > (threshold - 0.04)
  };
}

const KIOSK_TOTP_ENC = new TextEncoder();
const KIOSK_TOTP_DEC = new TextDecoder('utf-8', { fatal: true });
const KIOSK_DUMMY_TOTP_B32 = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const KIOSK_TOTP_MAX_FAILS = 5;
const KIOSK_TOTP_LOCK_MS = 60000;
const KIOSK_TOTP_WINDOW_MS = 60000;

function ktU8ToB64u(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  for (let i = 0; i < u8.length; i += 1) bin += String.fromCharCode(u8[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function ktB64uToU8(str) {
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

function normKioskTotpAlgorithm(raw) {
  const up = String(raw || 'SHA-256').trim().toUpperCase();
  if (up === 'SHA1' || up === 'SHA-1') return 'SHA-1';
  return 'SHA-256';
}

async function deriveKioskTotpAesKey(env, usages) {
  const master = resolveEdgeJwtSecret(env);
  if (!master) return null;
  const mat = await crypto.subtle.digest('SHA-256', KIOSK_TOTP_ENC.encode(`isabi-kiosk-totp-enc-v1:${master}`));
  return crypto.subtle.importKey('raw', mat, { name: 'AES-GCM' }, false, usages);
}

async function encryptKioskTotpSecret(env, siteKey, scope, subjectId, secretB32) {
  const key = await deriveKioskTotpAesKey(env, ['encrypt']);
  if (!key) return '';
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aad = KIOSK_TOTP_ENC.encode(`isabi-kiosk-totp-v1:${siteKey}:${scope}:${subjectId}`);
  const ctBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad },
    key,
    KIOSK_TOTP_ENC.encode(String(secretB32 || ''))
  );
  return `kv1.${ktU8ToB64u(iv)}.${ktU8ToB64u(new Uint8Array(ctBuf))}`;
}

async function decryptKioskTotpSecret(env, siteKey, scope, subjectId, secretEnc) {
  const parts = String(secretEnc || '').trim().split('.');
  if (parts.length !== 3 || parts[0] !== 'kv1') return '';
  const iv = ktB64uToU8(parts[1]);
  const ct = ktB64uToU8(parts[2]);
  if (!iv || iv.length !== 12 || !ct || ct.length < 16) return '';
  try {
    const key = await deriveKioskTotpAesKey(env, ['decrypt']);
    if (!key) return '';
    const aad = KIOSK_TOTP_ENC.encode(`isabi-kiosk-totp-v1:${siteKey}:${scope}:${subjectId}`);
    const ptBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: aad },
      key,
      ct
    );
    const dec = KIOSK_TOTP_DEC.decode(new Uint8Array(ptBuf));
    const bytes = decodeBase32(dec);
    return (bytes && bytes.length >= 16) ? dec : '';
  } catch (_) {
    return '';
  }
}

async function verifyKioskTotpWindow(secretB32, candidateRaw, opts = {}) {
  const cleanCode = String(candidateRaw || '').replace(/\s+/g, '');
  const digits = Number(opts.digits) === 8 ? 8 : 6;
  const period = Math.max(15, Math.min(120, Math.floor(Number(opts.period) || 30)));
  const alg = normKioskTotpAlgorithm(opts.algorithm || 'SHA-256');
  const nowMs = opts.nowMs !== undefined ? Number(opts.nowMs) : Date.now();
  const baseStep = Math.floor(nowMs / (period * 1000));
  const codeOk = cleanCode.length === digits && /^\d+$/.test(cleanCode);
  const probe = codeOk ? cleanCode : '0'.repeat(digits);

  let matchedStep = null;
  for (const offset of [-1, 0, 1]) {
    const step = baseStep + offset;
    if (step <= 0) continue;
    const expected = await computeTotpAtStep(secretB32, step, { algorithm: alg, digits });
    const eq = await constantTimeEqual(probe, expected || 'x'.repeat(digits));
    if (eq && codeOk && matchedStep === null) {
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

async function runDummyKioskTotpWork(codeRaw, nowMs) {
  await verifyKioskTotpWindow(KIOSK_DUMMY_TOTP_B32, codeRaw, {
    algorithm: 'SHA-256',
    digits: 6,
    period: 30,
    lastUsedStep: 0,
    nowMs
  });
}

async function handleKioskTotpOp(env, op, siteKey, totpScope, body, ipHash, nowMs, nowIso, auth) {
  if (totpScope !== 'pos' && totpScope !== 'attendance') {
    return kioskJson({ ok: false, error: 'totpScope must be pos or attendance.' }, 400);
  }
  if (auth && auth.mode === 'station_key') {
    if (auth.keyScope === 'pos' && totpScope !== 'pos') {
      return kioskJson({ ok: false, error: 'This station key is for a till.' }, 403);
    }
    if (auth.keyScope === 'attendance' && totpScope !== 'attendance') {
      return kioskJson({ ok: false, error: 'This station key is for an attendance tablet.' }, 403);
    }
  }
  if (totpScope === 'pos' && !posCompanyOf(siteKey)) {
    return kioskJson({ ok: false, error: 'POS Authenticator is for resort gate tills only.' }, 400);
  }
  if (totpScope === 'attendance' && !siteCompanyOf(siteKey)) {
    return kioskJson({ ok: false, error: 'Unknown site.' }, 400);
  }

  const serverStep = Math.floor(nowMs / 30000);
  const rawSubIn = String((body && (body.subjectId || body.subject_id || body.userId || body.user_id)) || '').trim();
  const subjectId = rawSubIn || (totpScope === 'attendance' ? 'mgr' : '');
  if (subjectId && !SAFE_ID_RE.test(subjectId)) {
    return kioskJson({ ok: false, error: 'Invalid subjectId.' }, 400);
  }

  const readScopeState = async () => {
    const res = await env.DB.prepare(
      `SELECT subject_id, subject_name, role, algorithm, digits, period, last_used_step, active, rev, created_at, updated_at, last_used_at
       FROM kiosk_totp WHERE site_key = ?1 AND scope = ?2 ORDER BY subject_id ASC`
    ).bind(siteKey, totpScope).all();
    return (res.results || []).map(r => ({
      subjectId: String(r.subject_id || ''),
      subjectName: String(r.subject_name || ''),
      role: String(r.role || ''),
      algorithm: String(r.algorithm || 'SHA-256'),
      digits: Number(r.digits || 6),
      period: Number(r.period || 30),
      lastUsedStep: Number(r.last_used_step || 0),
      active: Number(r.active) !== 0,
      rev: Number(r.rev || 1),
      createdAt: String(r.created_at || ''),
      updatedAt: String(r.updated_at || ''),
      lastUsedAt: String(r.last_used_at || '')
    }));
  };

  if (op === 'totp_status') {
    const subjects = await readScopeState();
    return kioskJson({ ok: true, site: siteKey, totpScope, serverStep, subjects });
  }

  if (op === 'totp_enroll') {
    if (!subjectId) return kioskJson({ ok: false, error: 'subjectId is required.' }, 400);
    const cleanB32 = String((body && body.secret) || '').toUpperCase().replace(/[\s-]+/g, '').replace(/=+$/g, '');
    const decoded = decodeBase32(cleanB32);
    if (!decoded || decoded.length < 16 || decoded.length > 64) {
      return kioskJson({ ok: false, error: 'Valid Base32 Authenticator secret (at least 16 bytes) is required.' }, 400);
    }
    if (!resolveEdgeJwtSecret(env)) {
      return kioskJson({ ok: false, error: 'Server authentication encryption secret is not configured.' }, 503);
    }
    const existing = await env.DB.prepare(
      'SELECT rev, active, last_used_step, created_at FROM kiosk_totp WHERE site_key = ?1 AND scope = ?2 AND subject_id = ?3'
    ).bind(siteKey, totpScope, subjectId).first();
    const inRev = Math.max(1, Math.floor(Number((body && body.rev) || 1)));
    const exRev = existing ? Number(existing.rev || 0) : 0;
    if (existing && (inRev < exRev || (Number(existing.active) === 0 && inRev <= exRev))) {
      return kioskJson({ ok: true, applied: false, stale_rev: true, rev: exRev, serverStep });
    }
    const secretEnc = await encryptKioskTotpSecret(env, siteKey, totpScope, subjectId, cleanB32);
    if (!secretEnc) {
      return kioskJson({ ok: false, error: 'Server authentication encryption secret is not configured.' }, 503);
    }
    const subjectName = cleanText(body && (body.subjectName || body.subject_name || body.name), 120) || subjectId;
    const roleVal = cleanText(body && body.role, 40) || (totpScope === 'attendance' ? 'manager' : 'supervisor');
    const alg = normKioskTotpAlgorithm(body && body.algorithm);
    const rawInitStep = Math.max(0, Math.floor(Number((body && (body.initialStep || body.lastUsedStep)) || 0)));
    const clampedInitStep = Math.min(serverStep + 2, rawInitStep);
    const nextLastStep = (existing && inRev === exRev && Number(existing.active) !== 0)
      ? Math.max(Number(existing.last_used_step || 0), clampedInitStep)
      : clampedInitStep;
    const createdAt = (existing && existing.created_at) ? String(existing.created_at) : nowIso;

    await env.DB.prepare(
      `INSERT OR REPLACE INTO kiosk_totp (
         site_key, scope, subject_id, subject_name, role, secret_enc, algorithm, digits, period,
         last_used_step, active, rev, created_at, updated_at, last_used_at
       ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 6, 30, ?8, 1, ?9, ?10, ?11, ?12)`
    ).bind(
      siteKey, totpScope, subjectId, subjectName, roleVal, secretEnc, alg,
      nextLastStep, inRev, createdAt, nowIso, nextLastStep > 0 ? nowIso : ''
    ).run();

    const auditId = `kta-${nowMs}-${generateStationKey(6)}`;
    await env.DB.prepare(
      `INSERT OR IGNORE INTO kiosk_totp_audit
       (id, site_key, scope, subject_id, subject_name, caller_id, caller_name, action, target_id, used_step, mode, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'enroll', '', ?8, 'online', ?9)`
    ).bind(
      auditId, siteKey, totpScope, subjectId, subjectName,
      cleanText(body && (body.callerId || subjectId), 80),
      cleanText(body && (body.callerName || subjectName), 120),
      nextLastStep, nowIso
    ).run();

    return kioskJson({
      ok: true,
      applied: true,
      subjectId,
      subjectName,
      role: roleVal,
      algorithm: alg,
      digits: 6,
      period: 30,
      rev: inRev,
      lastUsedStep: nextLastStep,
      serverStep
    });
  }

  if (op === 'totp_revoke') {
    if (!subjectId) return kioskJson({ ok: false, error: 'subjectId is required.' }, 400);
    const existing = await env.DB.prepare(
      'SELECT rev, subject_name, role, created_at FROM kiosk_totp WHERE site_key = ?1 AND scope = ?2 AND subject_id = ?3'
    ).bind(siteKey, totpScope, subjectId).first();
    const inRev = Math.max(0, Math.floor(Number((body && body.rev) || 0)));
    const exRev = existing ? Number(existing.rev || 0) : 0;
    if (existing && inRev > 0 && inRev < exRev) {
      return kioskJson({ ok: true, applied: false, stale_rev: true, rev: exRev, serverStep });
    }
    const nextRev = Math.max(inRev || 1, exRev + 1);
    const createdAt = (existing && existing.created_at) ? String(existing.created_at) : nowIso;
    const subName = cleanText((existing && existing.subject_name) || '', 120);
    const roleVal = cleanText((existing && existing.role) || '', 40) || (totpScope === 'attendance' ? 'manager' : 'supervisor');
    await env.DB.prepare(
      `INSERT OR REPLACE INTO kiosk_totp (
         site_key, scope, subject_id, subject_name, role, secret_enc, algorithm, digits, period,
         last_used_step, active, rev, created_at, updated_at, last_used_at
       ) VALUES (?1, ?2, ?3, ?4, ?5, '', 'SHA-256', 6, 30, 0, 0, ?6, ?7, ?8, '')`
    ).bind(siteKey, totpScope, subjectId, subName, roleVal, nextRev, createdAt, nowIso).run();
    await clearKioskFailure(env.DB, `ktotp_sub:${siteKey}:${totpScope}:${subjectId}`);
    const auditId = `kta-${nowMs}-${generateStationKey(6)}`;
    await env.DB.prepare(
      `INSERT OR IGNORE INTO kiosk_totp_audit
       (id, site_key, scope, subject_id, subject_name, caller_id, caller_name, action, target_id, used_step, mode, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'revoke', '', 0, 'online', ?8)`
    ).bind(
      auditId, siteKey, totpScope, subjectId,
      cleanText((existing && existing.subject_name) || subjectId, 120),
      cleanText(body && body.callerId, 80),
      cleanText(body && body.callerName, 120),
      nowIso
    ).run();
    return kioskJson({ ok: true, applied: true, revoked: true, subjectId, rev: nextRev, serverStep });
  }

  if (op === 'totp_burn') {
    const burnsIn = Array.isArray(body && body.burns) ? body.burns.slice(0, 100) : [];
    const maxAllowedStep = serverStep + 2;
    const syncedIds = [];
    const clampedIds = [];
    for (const b of burnsIn) {
      if (!b || typeof b !== 'object') continue;
      const rawId = String(b.id || '').trim();
      const sub = String(b.subjectId || b.subject_id || (totpScope === 'attendance' ? 'mgr' : '')).trim();
      if (!SAFE_ID_RE.test(rawId) || !SAFE_ID_RE.test(sub)) continue;
      const usedStep = Math.floor(Number(b.usedStep || b.step || 0));
      let recordedStep = 0;
      if (usedStep > 0 && usedStep <= maxAllowedStep) {
        recordedStep = usedStep;
        await env.DB.prepare(
          `UPDATE kiosk_totp
           SET last_used_step = MAX(last_used_step, ?1), last_used_at = ?2, updated_at = ?2
           WHERE site_key = ?3 AND scope = ?4 AND subject_id = ?5 AND active = 1`
        ).bind(usedStep, cleanText(b.ts, 40) || nowIso, siteKey, totpScope, sub).run();
      } else {
        clampedIds.push(rawId);
      }
      const auditId = `ktab:${siteKey}:${totpScope}:${rawId}`.slice(0, 140);
      await env.DB.prepare(
        `INSERT OR IGNORE INTO kiosk_totp_audit
         (id, site_key, scope, subject_id, subject_name, caller_id, caller_name, action, target_id, used_step, mode, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'offline', ?11)`
      ).bind(
        auditId,
        siteKey,
        totpScope,
        sub,
        cleanText(b.subjectName || sub, 120),
        cleanText(b.callerId, 80),
        cleanText(b.callerName, 120),
        cleanText(b.action || 'override', 60),
        cleanText(b.targetId, 80),
        recordedStep,
        cleanText(b.ts, 40) || nowIso
      ).run();
      syncedIds.push(rawId);
    }
    const serverState = await readScopeState();
    return kioskJson({ ok: true, syncedIds, clampedIds, serverStep, serverState });
  }

  // totp_verify
  const ipLockKey = `ktotp_ip:${siteKey}:${totpScope}:${ipHash}`;
  const subLockKey = subjectId ? `ktotp_sub:${siteKey}:${totpScope}:${subjectId}` : '';
  const lockKeys = subLockKey ? [ipLockKey, subLockKey] : [ipLockKey];
  for (const lk of lockKeys) {
    const lkSt = await checkKioskLock(env.DB, lk, nowMs);
    if (lkSt.locked) {
      return kioskJson({
        ok: false,
        matched: false,
        rate_limited: true,
        reason: 'locked',
        retryAfterSec: lkSt.retryAfterSec,
        error: `Too many wrong codes. Wait ${lkSt.retryAfterSec}s.`
      }, 429, { 'Retry-After': String(lkSt.retryAfterSec) });
    }
  }

  const code = String((body && (body.code || body.totpCode || body.totp_code)) || '').replace(/\s+/g, '');
  if (subjectId && !SAFE_ID_RE.test(subjectId)) {
    return kioskJson({ ok: false, matched: false, error: 'Invalid subjectId.' }, 400);
  }
  const candRes = subjectId
    ? await env.DB.prepare(
      `SELECT * FROM kiosk_totp
       WHERE site_key IN (?1, '*') AND scope = ?2 AND subject_id = ?3 AND active = 1
       ORDER BY CASE WHEN site_key = ?1 THEN 0 ELSE 1 END`
    ).bind(siteKey, totpScope, subjectId).all()
    : await env.DB.prepare(
      `SELECT * FROM kiosk_totp
       WHERE site_key IN (?1, '*') AND scope = ?2 AND active = 1
       ORDER BY CASE WHEN site_key = ?1 THEN 0 ELSE 1 END`
    ).bind(siteKey, totpScope).all();
  const candidates = candRes.results || [];
  if (candidates.length > 0 && !resolveEdgeJwtSecret(env)) {
    return kioskJson({ ok: false, error: 'Server authentication encryption secret is not configured.' }, 503);
  }

  const failVerify = async (reason, replayed = false) => {
    let locked = false;
    let retryAfterSec = 0;
    for (const lk of lockKeys) {
      const f = await recordKioskFailure(env.DB, lk, nowMs, KIOSK_TOTP_MAX_FAILS, KIOSK_TOTP_LOCK_MS, KIOSK_TOTP_WINDOW_MS);
      if (f.locked) {
        locked = true;
        retryAfterSec = Math.max(retryAfterSec, f.retryAfterSec || Math.ceil(KIOSK_TOTP_LOCK_MS / 1000));
      }
    }
    if (locked) {
      return kioskJson({
        ok: false,
        matched: false,
        rate_limited: true,
        reason: 'locked',
        retryAfterSec,
        error: `Too many wrong codes. Wait ${retryAfterSec}s.`
      }, 429, { 'Retry-After': String(retryAfterSec) });
    }
    return kioskJson({ ok: true, matched: false, replayed: Boolean(replayed), reason, hasServerKeys: candidates.length > 0 });
  };

  if (!candidates.length) {
    await runDummyKioskTotpWork(code, nowMs);
    return failVerify('invalid-code', false);
  }

  let matchedRow = null;
  let matchedStep = null;
  let sawReplay = false;
  for (const cand of candidates) {
    const rowSite = String(cand.site_key || siteKey);
    const secB32 = await decryptKioskTotpSecret(env, rowSite, totpScope, String(cand.subject_id), cand.secret_enc);
    if (!secB32) {
      await runDummyKioskTotpWork(code, nowMs);
      continue;
    }
    const vr = await verifyKioskTotpWindow(secB32, code, {
      algorithm: cand.algorithm || 'SHA-256',
      digits: Number(cand.digits || 6),
      period: Number(cand.period || 30),
      lastUsedStep: Number(cand.last_used_step || 0),
      nowMs
    });
    if (vr.ok && vr.matchedStep !== null && !matchedRow) {
      matchedRow = cand;
      matchedStep = vr.matchedStep;
    } else if (vr.replayed) {
      sawReplay = true;
    }
  }

  if (!matchedRow || matchedStep === null) {
    return failVerify(sawReplay ? 'replayed-code' : 'invalid-code', sawReplay);
  }

  const matchedSite = String(matchedRow.site_key || siteKey);
  const burnRes = await env.DB.prepare(
    `UPDATE kiosk_totp
     SET last_used_step = ?1, last_used_at = ?2, updated_at = ?2
     WHERE site_key = ?3 AND scope = ?4 AND subject_id = ?5 AND active = 1 AND last_used_step < ?1`
  ).bind(Number(matchedStep), nowIso, matchedSite, totpScope, String(matchedRow.subject_id)).run();
  if (!burnRes || !burnRes.meta || Number(burnRes.meta.changes) !== 1) {
    return failVerify('replayed-code', true);
  }

  for (const lk of lockKeys) {
    await clearKioskFailure(env.DB, lk);
  }
  await clearKioskFailure(env.DB, `ktotp_sub:${siteKey}:${totpScope}:${String(matchedRow.subject_id)}`);
  await clearKioskFailure(env.DB, `ktotp_sub:${matchedSite}:${totpScope}:${String(matchedRow.subject_id)}`);

  const auditId = `kta-${nowMs}-${generateStationKey(6)}`;
  await env.DB.prepare(
    `INSERT OR IGNORE INTO kiosk_totp_audit
     (id, site_key, scope, subject_id, subject_name, caller_id, caller_name, action, target_id, used_step, mode, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'online', ?11)`
  ).bind(
    auditId,
    siteKey,
    totpScope,
    String(matchedRow.subject_id),
    String(matchedRow.subject_name || matchedRow.subject_id),
    cleanText(body && body.callerId, 80),
    cleanText(body && body.callerName, 120),
    cleanText(body && (body.action || body.purpose) || 'override', 60),
    cleanText(body && body.targetId, 80),
    Number(matchedStep),
    nowIso
  ).run();

  return kioskJson({
    ok: true,
    matched: true,
    subjectId: String(matchedRow.subject_id),
    subjectName: String(matchedRow.subject_name || matchedRow.subject_id),
    role: String(matchedRow.role || 'supervisor'),
    usedStep: Number(matchedStep),
    rev: Number(matchedRow.rev || 1),
    serverStep
  });
}

export async function handleKioskVerify(request, env, session, body, helpers = {}) {
  if (request.method === 'OPTIONS') return handleKioskOptions();
  if (!env || !env.DB) return kioskJson({ ok: false, error: 'Kiosk database unavailable.' }, 503);

  await ensureKioskSchema(env.DB);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const op = String((body && body.op) || '').trim().toLowerCase();
  const reqTotpScope = normTotpScope(body);
  const siteKey = normSiteKey(body && (body.site || body.resort || body.station || 'default_kiosk'));
  const clientIp = extractClientIp(request);
  const ipHash = (await sha256Hex(clientIp)).slice(0, 24);
  if (siteKey.endsWith(ATTENDANCE_SUFFIX)) {
    return kioskJson({ ok: false, error: 'Unknown site.' }, 400);
  }
  const isAttendanceOp = ATTENDANCE_OPS.has(op) || (TOTP_OPS.has(op) && reqTotpScope === 'attendance');
  const bioSite = isAttendanceOp ? `${siteKey}${ATTENDANCE_SUFFIX}` : siteKey;
  const ipBucket = `ip:${ipHash}:${bioSite}`;
  const authIpBucket = `auth_ip:${ipHash}`;

  // Global per-IP station-key brute-force guard (independent of caller-chosen site) + per-IP+site biometric guard
  const authIpLock = await checkKioskLock(env.DB, authIpBucket, nowMs);
  if (authIpLock.locked) {
    return kioskJson({
      ok: false,
      matched: false,
      reason: 'locked',
      retryAfterSec: authIpLock.retryAfterSec,
      error: `Too many failed attempts. Wait ${authIpLock.retryAfterSec}s.`
    }, 429);
  }
  const ipLock = await checkKioskLock(env.DB, ipBucket, nowMs);
  if (ipLock.locked) {
    return kioskJson({
      ok: false,
      matched: false,
      reason: 'locked',
      retryAfterSec: ipLock.retryAfterSec,
      error: `Too many failed attempts. Wait ${ipLock.retryAfterSec}s.`
    }, 429);
  }

  if (op === 'device_bootstrap_totp' || op === 'device_bootstrap_push_start' || op === 'device_bootstrap_push_poll') {
    const bootScope = normTotpScope(body);
    if (bootScope !== 'pos' && bootScope !== 'attendance') {
      return kioskJson({ ok: false, error: 'Valid device scope (pos or attendance) is required.' }, 400);
    }
    const bootLockKey = `ktotp_boot_ip:${ipHash}`;
    const bootLock = await checkKioskLock(env.DB, bootLockKey, nowMs);
    if (bootLock.locked) {
      return kioskJson({
        ok: false,
        verified: false,
        matched: false,
        rate_limited: true,
        reason: 'locked',
        retryAfterSec: bootLock.retryAfterSec,
        error: `Too many wrong attempts. Wait ${bootLock.retryAfterSec}s.`
      }, 429, { 'Retry-After': String(bootLock.retryAfterSec) });
    }
    if (op === 'device_bootstrap_push_start') {
      const chRes = await createKioskBootstrapPushChallenge(request, env, bootScope, siteKey, nowMs);
      return kioskJson(chRes.body, chRes.status, chRes.headers || {});
    }
    if (op === 'device_bootstrap_push_poll') {
      const pollRes = await pollKioskBootstrapPushChallenge(
        env,
        body && body.challengeId,
        body && body.claimSecret,
        nowMs
      );
      return kioskJson(pollRes.body, pollRes.status);
    }

    const rawCode = String((body && (body.code || body.totpCode || body.totp_code)) || '').replace(/\s+/g, '');
    if (!/^\d{6}$/.test(rawCode)) {
      return kioskJson({ ok: false, verified: false, matched: false, error: 'Enter a 6-digit Authenticator code.' }, 400);
    }
    const candRes = await env.DB.prepare(
      `SELECT * FROM kiosk_totp
       WHERE scope = ?1 AND active = 1 AND site_key IN (?2, '*')
       ORDER BY CASE WHEN site_key = ?2 THEN 0 ELSE 1 END`
    ).bind(bootScope, siteKey).all();
    const candidates = candRes.results || [];
    let matchedRow = null;
    let matchedStep = null;
    let sawReplay = false;
    for (const cand of candidates) {
      const rowSite = String(cand.site_key || siteKey);
      const secB32 = await decryptKioskTotpSecret(env, rowSite, bootScope, String(cand.subject_id), cand.secret_enc);
      if (!secB32) {
        await runDummyKioskTotpWork(rawCode, nowMs);
        continue;
      }
      const vr = await verifyKioskTotpWindow(secB32, rawCode, {
        algorithm: cand.algorithm || 'SHA-256',
        digits: Number(cand.digits || 6),
        period: Number(cand.period || 30),
        lastUsedStep: Number(cand.last_used_step || 0),
        nowMs
      });
      if (vr.ok && vr.matchedStep !== null && !matchedRow) {
        matchedRow = cand;
        matchedStep = vr.matchedStep;
      } else if (vr.replayed) {
        sawReplay = true;
      }
    }
    if (matchedRow && matchedStep !== null) {
      const matchedSite = String(matchedRow.site_key || siteKey);
      const burnRes = await env.DB.prepare(
        `UPDATE kiosk_totp
         SET last_used_step = ?1, last_used_at = ?2, updated_at = ?2
         WHERE site_key = ?3 AND scope = ?4 AND subject_id = ?5 AND active = 1 AND last_used_step < ?1`
      ).bind(Number(matchedStep), nowIso, matchedSite, bootScope, String(matchedRow.subject_id)).run();
      if (burnRes && burnRes.meta && Number(burnRes.meta.changes) === 1) {
        await clearKioskFailure(env.DB, bootLockKey);
        return kioskJson({ ok: true, verified: true, matched: true, scope: bootScope, source: 'kiosk_totp' });
      }
      sawReplay = true;
    }

    const sup = await verifySupervisorTotpCode(env, rawCode, nowMs);
    if (sup.ok) {
      await clearKioskFailure(env.DB, bootLockKey);
      return kioskJson({ ok: true, verified: true, matched: true, scope: bootScope, source: 'supervisor_totp' });
    }
    if (sup.replayed) sawReplay = true;

    const failSt = await recordKioskFailure(env.DB, bootLockKey, nowMs, KIOSK_TOTP_MAX_FAILS, KIOSK_TOTP_LOCK_MS, KIOSK_TOTP_WINDOW_MS);
    if (failSt.locked) {
      return kioskJson({
        ok: false,
        verified: false,
        matched: false,
        rate_limited: true,
        reason: 'locked',
        retryAfterSec: failSt.retryAfterSec,
        error: `Too many wrong codes. Wait ${failSt.retryAfterSec}s.`
      }, 429, { 'Retry-After': String(failSt.retryAfterSec) });
    }
    return kioskJson({
      ok: false,
      verified: false,
      matched: false,
      replayed: Boolean(sawReplay),
      reason: sawReplay ? 'replayed-code' : 'invalid-code',
      error: sawReplay ? 'Code already used. Wait for the next 30-second code.' : 'Invalid Authenticator code.'
    }, 401);
  }

  const auth = await authorizeKioskRequest(request, env, body || {}, session, helpers.isOwnerOrFullGroupSession);
  if (!auth.ok) {
    if (!auth.missing) {
      await recordKioskFailure(env.DB, authIpBucket, nowMs, 12, 60000, 60000);
    }
    return kioskJson({ ok: false, error: auth.error }, auth.status || 401);
  }

  // Station keys are managed from the Command Center by an Owner who is signed in. A station key,
  // whatever it is bound to, can never list, make or switch off keys.
  if (KEY_ADMIN_OPS.has(op)) {
    if (auth.mode !== 'session' || !auth.isOwner || !isOwnerRoleSession(session)) {
      return kioskJson({ ok: false, error: 'Owner session required to manage station keys.' }, 403);
    }
    return handleStationKeyAdmin(env, op, body || {}, session, nowMs, nowIso);
  }
  // The date from which a resort's till sales also post to venue revenue is the Owner's to set.
  if (POS_REVENUE_OPS.has(op)) {
    if (auth.mode !== 'session' || !auth.isOwner || !isOwnerRoleSession(session)) {
      return kioskJson({ ok: false, error: 'Owner session required to change where till sales post.' }, 403);
    }
    return handlePosRevenuePosting(env, op, body || {}, session, nowIso);
  }
  // Phase 6 idea #2: freezing a till day's recipes again is the Owner's call.
  if (POS_REFREEZE_OPS.has(op)) {
    if (auth.mode !== 'session' || !auth.isOwner || !isOwnerRoleSession(session)) {
      return kioskJson({ ok: false, error: 'Owner session required to freeze a till day again.' }, 403);
    }
    return handlePosRefreezeDay(env, body || {}, siteKey, session, nowIso);
  }

  // Note when each tablet was last heard from, so the Owner can see which keys are in use.
  // Best effort: a failure here never fails the tablet's request.
  if (auth.mode === 'station_key' && auth.keyId && SAFE_ID_RE.test(auth.keyId)) {
    try {
      await env.DB.prepare(
        'INSERT OR REPLACE INTO edge_kv_store (doc_key, payload_json, updated_at, updated_by, rev) VALUES (?1, ?2, ?3, ?4, 1)'
      ).bind(
        `kiosk_key_seen:${auth.keyId}`,
        JSON.stringify({ device: cleanText(body && body.device, 60), version: cleanText(body && body.version, 20) }),
        nowIso,
        'kiosk'
      ).run();
    } catch (_) { /* optional */ }
  }

  // A signed-in seat that is not an Owner reaches a site only if it has access to that site's company.
  if (auth.mode === 'session' && !auth.isOwner) {
    const seatCompany = siteCompanyOf(siteKey);
    const canAccess = typeof helpers.canAccessCompany === 'function' ? helpers.canAccessCompany : null;
    if (!seatCompany || !canAccess || !canAccess(session, seatCompany)) {
      return kioskJson({ ok: false, error: 'This seat has no access to that site.' }, 403);
    }
  }

  // Owner-only station key provisioning / rotation
  if (op === 'provision_station_key') {
    if (auth.mode !== 'session' || !auth.isOwner || !isOwnerRoleSession(session)) {
      return kioskJson({ ok: false, error: 'Owner session required to provision kiosk station keys.' }, 403);
    }
    const rawKey = String((body && body.rawKey) || '').trim();
    if (rawKey.length < 12) {
      return kioskJson({ ok: false, error: 'Station key must be at least 12 characters.' }, 400);
    }
    const scopeIn = String((body && body.scope) || '').trim().toLowerCase();
    if (scopeIn && scopeIn !== 'pos' && scopeIn !== 'attendance') {
      return kioskJson({ ok: false, error: 'scope must be pos, attendance or empty.' }, 400);
    }
    const targetSite = (body && body.site === '*') ? '*' : siteKey;
    const keyHash = await sha256Hex(rawKey);
    const entry = {
      id: String(body.id || `ksk-${nowMs}`),
      label: String(body.label || targetSite).slice(0, 80),
      site_key: targetSite,
      key_hash: keyHash,
      scope: scopeIn,
      created_at: nowIso
    };
    const saved = await mutateStationKeys(env.DB, nowIso, String((session && session.email) || 'owner'),
      cur => cur.filter(k => k.id !== entry.id).concat(entry));
    if (!saved.ok) return kioskJson({ ok: false, error: 'The key could not be saved. Try again.' }, 503);
    return kioskJson({ ok: true, id: entry.id, site_key: targetSite, label: entry.label, scope: entry.scope });
  }

  // ---- 0a. Offline-Sync RFC 6238 Kiosk TOTP (`totp_*`) ----
  if (TOTP_OPS.has(op)) {
    return handleKioskTotpOp(env, op, siteKey, reqTotpScope, body || {}, ipHash, nowMs, nowIso, auth);
  }

  // ---- 0. Resort gate till sales intake (`pos_sales`), cloud menu sync (`pos_catalog_sync`), & floor sync (`pos_floor_sync`) ----
  if (op === 'pos_catalog_sync') {
    if (auth.mode === 'session' && !auth.isOwner && !(typeof helpers.canAccessCompany === 'function' && helpers.canAccessCompany(session, posCompanyOf(siteKey)))) {
      return kioskJson({ ok: false, error: 'This seat has no access to that resort.' }, 403);
    }
    if (!(body && (body.site || body.resort || body.station))) {
      return kioskJson({ ok: false, error: 'resort is required.' }, 400);
    }
    return handlePosCatalogSync(env, body, siteKey, nowIso);
  }

  if (op === 'pos_floor_sync') {
    if (auth.mode === 'session' && !auth.isOwner && !(typeof helpers.canAccessCompany === 'function' && helpers.canAccessCompany(session, posCompanyOf(siteKey)))) {
      return kioskJson({ ok: false, error: 'This seat has no access to that resort.' }, 403);
    }
    if (!(body && (body.site || body.resort || body.station))) {
      return kioskJson({ ok: false, error: 'resort is required.' }, 400);
    }
    return handlePosFloorSync(env, body, siteKey, nowIso, auth, session);
  }

  if (op === 'pos_sales') {
    if (auth.mode === 'session' && !auth.isOwner) {
      return kioskJson({ ok: false, error: 'Kiosk station key required to post till sales.' }, 403);
    }
    if (!(body && (body.site || body.resort || body.station))) {
      return kioskJson({ ok: false, error: 'resort is required.' }, 400);
    }
    return handlePosSales(env, body, siteKey, nowIso);
  }

  // Phase 5: 2-tap waste / staff meals / wasted voids, and blind stock counts from a till.
  if (op === 'pos_stock_events' || op === 'pos_stock_count') {
    if (auth.mode === 'session' && !auth.isOwner) {
      return kioskJson({ ok: false, error: 'Kiosk station key required to post till stock.' }, 403);
    }
    if (!(body && (body.site || body.resort || body.station))) {
      return kioskJson({ ok: false, error: 'resort is required.' }, 400);
    }
    return op === 'pos_stock_events'
      ? handlePosStockEvents(env, body, siteKey, nowIso)
      : handlePosStockCount(env, body, siteKey, nowIso);
  }

  // ---- 1. POS Cashier Roster Sync (`sync_users`) ----
  if (op === 'sync_users') {
    const incoming = Array.isArray(body && body.users) ? body.users : [];
    let upserted = 0;
    for (const u of incoming) {
      if (!u || !u.id) continue;
      const pid = String(u.id).trim();
      if (!SAFE_ID_RE.test(pid)) continue;
      const ex = await env.DB.prepare(
        'SELECT pinhash, pin_salt, face_samples FROM kiosk_biometrics WHERE site_key = ?1 AND person_id = ?2'
      ).bind(siteKey, pid).first();
      const rawVecs = Array.isArray(u.descriptors) ? u.descriptors : (Array.isArray(u.faces) ? u.faces : (Array.isArray(u.face_samples) ? u.face_samples : null));
      const inFaces = Array.isArray(rawVecs) ? rawVecs.filter(isValidVec128) : [];
      const keepExistingFaces = !inFaces.length && ex && safeParseJson(ex.face_samples, []).length > 0 && !u.facesCleared && (u.faceRedacted || rawVecs === null);
      const facesJson = keepExistingFaces ? ex.face_samples : JSON.stringify(inFaces);
      const pinHash = String(u.pinhash || (ex ? ex.pinhash : '') || '').trim();
      const pinSalt = String(u.pinSalt || u.pin_salt || (ex ? ex.pin_salt : '') || '').trim();
      await env.DB.prepare(
        `INSERT OR REPLACE INTO kiosk_biometrics
         (site_key, person_id, name, official_name, role, dept, active, pinhash, pin_salt, face_samples, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`
      ).bind(
        siteKey,
        pid,
        String(u.name || '').slice(0, 120),
        String(u.officialName || u.official_name || '').slice(0, 120),
        String(u.role || 'cashier').slice(0, 40),
        String(u.dept || '').slice(0, 80),
        u.active === false ? 0 : 1,
        pinHash,
        pinSalt,
        facesJson,
        nowIso
      ).run();
      upserted++;
    }
    const allRows = await env.DB.prepare('SELECT person_id, name, role, active, pinhash, face_samples FROM kiosk_biometrics WHERE site_key = ?1').bind(siteKey).all();
    const redactedUsers = (allRows.results || []).map(r => ({
      id: r.person_id,
      name: r.name,
      role: r.role,
      active: Number(r.active) !== 0,
      hasPin: Boolean(r.pinhash),
      faceCount: safeParseJson(r.face_samples, []).filter(isValidVec128).length,
      faceRedacted: true
    }));
    return kioskJson({ ok: true, synced: upserted, users: redactedUsers });
  }

  // ---- 2. POS Guided 3-Pose Enrolment (`enrol_user`) with < 0.58 Cross-Cashier Duplicate Block ----
  if (op === 'enrol_user') {
    const usrObj = (body && typeof body.user === 'object' && body.user) ? body.user : {};
    const pid = String(usrObj.id || (body && (body.userId || body.personId || body.id)) || '').trim().slice(0, 80);
    const samples = Array.isArray(body && (body.descriptors || body.faces || body.samples))
      ? (body.descriptors || body.faces || body.samples).filter(isValidVec128)
      : [];
    if (!pid || !SAFE_ID_RE.test(pid) || samples.length < 3) {
      return kioskJson({ ok: false, error: 'User id and 3 valid 128-d pose samples are required.' }, 400);
    }
    const peersRes = await env.DB.prepare(
      'SELECT person_id, name, active, face_samples FROM kiosk_biometrics WHERE site_key = ?1 AND person_id != ?2'
    ).bind(siteKey, pid).all();
    for (const peer of (peersRes.results || [])) {
      if (Number(peer.active) === 0) continue;
      const peerFaces = safeParseJson(peer.face_samples, []).filter(isValidVec128);
      for (const pf of peerFaces) {
        for (const sf of samples) {
          if (euclidean128(pf, sf) < 0.58) {
            return kioskJson({
              ok: false,
              reason: 'duplicate-face',
              conflictName: peer.name || peer.person_id,
              error: `Face already enrolled under ${peer.name || peer.person_id}.`
            }, 409);
          }
        }
      }
    }
    const ex = await env.DB.prepare('SELECT * FROM kiosk_biometrics WHERE site_key = ?1 AND person_id = ?2').bind(siteKey, pid).first();
    await env.DB.prepare(
      `INSERT OR REPLACE INTO kiosk_biometrics
       (site_key, person_id, name, official_name, role, dept, active, pinhash, pin_salt, face_samples, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`
    ).bind(
      siteKey,
      pid,
      String(usrObj.name || body.name || (ex && ex.name) || pid).slice(0, 120),
      String((ex && ex.official_name) || '').slice(0, 120),
      String(usrObj.role || body.role || (ex && ex.role) || 'cashier').slice(0, 40),
      String((ex && ex.dept) || '').slice(0, 80),
      1,
      String(usrObj.pinhash || body.pinhash || (ex && ex.pinhash) || ''),
      String(usrObj.pinSalt || body.pinSalt || (ex && ex.pin_salt) || ''),
      JSON.stringify(samples.slice(0, 5)),
      nowIso
    ).run();
    return kioskJson({ ok: true, userId: pid, faceCount: samples.slice(0, 5).length, faceRedacted: true });
  }

  // ---- 3. Clear Faces / Delete Cashier (`clear_faces` | `delete_user`) ----
  if (op === 'clear_faces' || op === 'delete_user') {
    const pid = String((body && (body.userId || body.personId || body.id)) || '').trim().slice(0, 80);
    if (!pid) return kioskJson({ ok: false, error: 'Missing userId.' }, 400);
    if (op === 'delete_user') {
      await env.DB.prepare('DELETE FROM kiosk_biometrics WHERE site_key = ?1 AND person_id = ?2').bind(siteKey, pid).run();
    } else {
      await env.DB.prepare('UPDATE kiosk_biometrics SET face_samples = ?1, updated_at = ?2 WHERE site_key = ?3 AND person_id = ?4')
        .bind('[]', nowIso, siteKey, pid).run();
    }
    return kioskJson({ ok: true, userId: pid });
  }

  // ---- 4. POS 1:N Face Verify (`verify_face`) ----
  if (op === 'verify_face') {
    const probe = body && body.descriptor;
    if (!isValidVec128(probe)) {
      return kioskJson({ ok: false, matched: false, reason: 'invalid_descriptor', error: '128-d descriptor required.' }, 400);
    }
    const rowsRes = await env.DB.prepare('SELECT * FROM kiosk_biometrics WHERE site_key = ?1 AND active = 1').bind(siteKey).all();
    const res = match1NDescriptors(probe, rowsRes.results || [], {
      threshold: body.threshold || 0.50,
      minMargin: 0.08,
      minSamples: 1
    });
    if (!res.matched) {
      await recordKioskFailure(env.DB, ipBucket, nowMs, 20, 30000, 60000);
      return kioskJson({ ok: true, matched: false, reason: res.reason });
    }
    await clearKioskFailure(env.DB, ipBucket);
    return kioskJson({
      ok: true,
      matched: true,
      weak: Boolean(res.weak),
      userId: res.row.person_id,
      user: {
        id: res.row.person_id,
        name: res.row.name,
        role: res.row.role
      }
    });
  }

  // ---- 5. POS Salted SHA-256 PIN Verify (`verify_pin`) ----
  if (op === 'verify_pin') {
    const checkOnly = Boolean(body && body.checkOnly);
    const pinRaw = String((body && body.pin) || '').trim();
    const pinHashIn = String((body && body.pinhash) || '').trim().toLowerCase();
    const targetId = String((body && body.userId) || '').trim();
    const pinBucket = `pin:${siteKey}:${targetId || ipHash}`;
    if (!checkOnly) {
      const pLock = await checkKioskLock(env.DB, pinBucket, nowMs);
      if (pLock.locked) {
        return kioskJson({ ok: true, matched: false, reason: 'locked', retryAfterSec: pLock.retryAfterSec }, 429);
      }
    }
    const rowsRes = await env.DB.prepare('SELECT * FROM kiosk_biometrics WHERE site_key = ?1 AND active = 1').bind(siteKey).all();
    const candidates = (rowsRes.results || []).filter(r => r.pinhash && (!targetId || r.person_id === targetId));
    let matchedRow = null;
    for (const r of candidates) {
      let candHash = pinHashIn;
      if (pinRaw) {
        candHash = r.pin_salt
          ? await sha256Hex(`${r.pin_salt}:${pinRaw}`)
          : await sha256Hex(pinRaw);
      }
      if (candHash && (await constantTimeHexEqual(candHash, String(r.pinhash).toLowerCase()))) {
        matchedRow = r;
        break;
      }
    }
    if (checkOnly) {
      if (!matchedRow) return kioskJson({ ok: true, matched: false, checkOnly: true });
      return kioskJson({
        ok: true,
        matched: true,
        checkOnly: true,
        id: matchedRow.person_id,
        userId: matchedRow.person_id,
        name: matchedRow.name || matchedRow.person_id
      });
    }
    if (!matchedRow) {
      const f = await recordKioskFailure(env.DB, pinBucket, nowMs, 5, 30000, 60000);
      await recordKioskFailure(env.DB, ipBucket, nowMs, 20, 30000, 60000);
      return kioskJson({
        ok: true,
        matched: false,
        reason: f.locked ? 'locked' : 'invalid_pin',
        retryAfterSec: f.retryAfterSec || 0
      }, f.locked ? 429 : 200);
    }
    await clearKioskFailure(env.DB, pinBucket);
    await clearKioskFailure(env.DB, ipBucket);
    return kioskJson({
      ok: true,
      matched: true,
      userId: matchedRow.person_id,
      user: {
        id: matchedRow.person_id,
        name: matchedRow.name,
        role: matchedRow.role
      }
    });
  }

  // ---- 6. Attendance Sync / Push (`sync` | `push`: punches + staff + faces/pinhashes) ----
  if (op === 'push' || op === 'sync') {
    const punches = Array.isArray(body && body.punches) ? body.punches : [];
    const staffIn = Array.isArray(body && body.staff) ? body.staff : [];
    const faces = Array.isArray(body && body.faces) ? body.faces : [];
    const syncedPunches = [];
    const rejectedPunches = [];
    const syncedFaces = [];
    const rejectedFaces = [];
    const rejectedStaff = [];
    const rejectedStaffIds = new Set();
    const acceptedStaffIds = [];

    const existingBioRes = await env.DB.prepare('SELECT * FROM kiosk_biometrics WHERE site_key = ?1').bind(bioSite).all();
    const bioById = new Map();
    for (const r of (existingBioRes.results || [])) bioById.set(String(r.person_id || '').trim(), r);
    const register = await readStaffRegister(env.DB, siteCompanyOf(siteKey));
    const regOnById = new Map(register.on.map(sm => [sm.id, sm]));

    const usedNormNames = new Set();
    for (const r of bioById.values()) {
      if (register.offIds.has(String(r.person_id || '').trim())) continue;
      const rk = normKioskNameKey(r.name);
      if (rk) usedNormNames.add(rk);
    }
    for (const sm of register.on) {
      const rk = normKioskNameKey(sm.name);
      if (rk) usedNormNames.add(rk);
    }
    for (const nk of register.activeEmpNames.keys()) usedNormNames.add(nk);

    const findKioskNameClash = (sid, candName, exRow, metaActive) => {
      const nk = normKioskNameKey(candName);
      if (!nk) return null;
      // Updating an existing door row is allowed unless renaming it or switching a switched-off row back on collides with an active row.
      const isRename = exRow && normKioskNameKey(exRow.name) !== nk;
      if (exRow && !isRename && metaActive !== true) return null;
      if (exRow && !isRename && Number(exRow.active) !== 0) return null;
      for (const r of bioById.values()) {
        const rid = String(r.person_id || '').trim();
        if (rid === sid || register.offIds.has(rid)) continue;
        if (exRow && !isRename && Number(r.active) === 0) continue;
        if (normKioskNameKey(r.name) === nk) {
          return {
            existingId: rid,
            existingName: r.name || rid,
            existingFather: cleanText(r.father_name, 80),
            existingActive: Number(r.active) !== 0,
            existingKind: 'door'
          };
        }
      }
      const regSelf = regOnById.get(sid);
      if (regSelf && normKioskNameKey(regSelf.name) === nk) return null;
      for (const sm of register.on) {
        if (sm.id === sid) continue;
        if (normKioskNameKey(sm.name) === nk) {
          return {
            existingId: sm.id,
            existingName: sm.name || sm.id,
            existingFather: cleanText(sm.fatherName, 80),
            existingActive: true,
            existingKind: 'staff'
          };
        }
      }
      const empHit = register.activeEmpNames.get(nk);
      if (empHit) {
        return {
          existingId: empHit.id || '',
          existingName: empHit.name || candName,
          existingFather: empHit.fatherName || '',
          existingActive: true,
          existingKind: empHit.kind || 'contract'
        };
      }
      return null;
    };

    // Validate staff & face-only records first so punches for rejected staff never land.
    const faceFatherBySid = new Map();
    for (const f of faces) {
      if (!f || !f.staffId) continue;
      const fSid = String(f.staffId).trim();
      const ff = cleanText(f.fatherName !== undefined ? f.fatherName : f.father_name, 80);
      if (fSid && ff && !faceFatherBySid.has(fSid)) faceFatherBySid.set(fSid, ff);
    }
    const acceptedBatchNames = new Map();
    const staffMetaById = new Map();
    const deactivatedNoOpIds = new Set();
    for (const st of staffIn) {
      if (!st || !st.id) continue;
      const sid = String(st.id).trim();
      if (!SAFE_ID_RE.test(sid)) continue;
      const ex = bioById.get(sid) || null;
      if (st.active === false && !ex) {
        deactivatedNoOpIds.add(sid);
        acceptedStaffIds.push(sid);
        continue;
      }
      const candName = cleanText(st.name || (ex ? ex.name : ''), 120);
      const hasStFather = st.fatherName !== undefined || st.father_name !== undefined;
      const rawStFather = hasStFather ? cleanText(st.fatherName !== undefined ? st.fatherName : st.father_name, 80) : '';
      const candFather = hasStFather
        ? (rawStFather || faceFatherBySid.get(sid) || '')
        : (faceFatherBySid.get(sid) || cleanText(ex ? ex.father_name : '', 80));
      const nk = normKioskNameKey(candName);
      const batchHit = nk ? acceptedBatchNames.get(nk) : null;
      const clash = (batchHit && batchHit.id !== sid)
        ? { existingId: batchHit.id, existingName: batchHit.name, existingFather: batchHit.fatherName || '', existingActive: true, existingKind: 'batch' }
        : findKioskNameClash(sid, candName, ex, st.active);
      if (clash) {
        rejectedStaffIds.add(sid);
        rejectedStaff.push({
          id: sid,
          staffId: sid,
          name: candName,
          fatherName: candFather,
          reason: 'same_name_conflict',
          existingId: clash.existingId,
          existingName: clash.existingName,
          existingFather: clash.existingFather,
          existingActive: clash.existingActive,
          existingKind: clash.existingKind,
          suggestedName: suggestKioskDistinctName(candName, candFather, usedNormNames),
          error: 'Duplicate staff name blocked by server.'
        });
        continue;
      }
      if (nk) {
        usedNormNames.add(nk);
        acceptedBatchNames.set(nk, { id: sid, name: candName, fatherName: candFather });
      }
      staffMetaById.set(sid, st);
      acceptedStaffIds.push(sid);
    }

    const byStaff = new Map();
    for (const sid of staffMetaById.keys()) {
      byStaff.set(sid, []);
    }
    for (const f of faces) {
      if (!f || !f.staffId || !f.id) continue;
      const sid = String(f.staffId).trim();
      const fid = String(f.id);
      if (!SAFE_ID_RE.test(sid) || !SAFE_ID_RE.test(fid)) continue;
      if (rejectedStaffIds.has(sid) || deactivatedNoOpIds.has(sid)) {
        rejectedFaces.push(fid);
        continue;
      }
      if (!staffMetaById.has(sid) && f.staffName) {
        const ex = bioById.get(sid) || null;
        const candName = cleanText(f.staffName, 120);
        const candFather = cleanText(f.fatherName !== undefined ? f.fatherName : (f.father_name !== undefined ? f.father_name : (ex ? ex.father_name : '')), 80);
        const nk = normKioskNameKey(candName);
        const batchHit = nk ? acceptedBatchNames.get(nk) : null;
        const clash = (batchHit && batchHit.id !== sid)
          ? { existingId: batchHit.id, existingName: batchHit.name, existingFather: batchHit.fatherName || '', existingActive: true, existingKind: 'batch' }
          : findKioskNameClash(sid, candName, ex);
        if (clash) {
          rejectedStaffIds.add(sid);
          rejectedFaces.push(fid);
          rejectedStaff.push({
            id: sid,
            staffId: sid,
            name: candName,
            fatherName: candFather,
            reason: 'same_name_conflict',
            existingId: clash.existingId,
            existingName: clash.existingName,
            existingFather: clash.existingFather,
            existingActive: clash.existingActive,
            existingKind: clash.existingKind,
            suggestedName: suggestKioskDistinctName(candName, candFather, usedNormNames),
            error: 'Duplicate staff name blocked by server.'
          });
          continue;
        }
        if (nk) {
          usedNormNames.add(nk);
          acceptedBatchNames.set(nk, { id: sid, name: candName, fatherName: candFather });
        }
      }
      if (!byStaff.has(sid)) byStaff.set(sid, []);
      byStaff.get(sid).push(f);
      syncedFaces.push(fid);
    }

    for (const p of punches) {
      if (!p || !p.id) continue;
      const pid = String(p.id).trim();
      if (!SAFE_ID_RE.test(pid)) continue;
      const pSid = String(p.staffId || '').trim();
      const isKnownPunchSid = Boolean(
        pSid && (
          bioById.has(pSid)
          || staffMetaById.has(pSid)
          || byStaff.has(pSid)
          || regOnById.has(pSid)
          || register.offIds.has(pSid)
        )
      );
      let punchNameClash = false;
      if (pSid && !isKnownPunchSid && p.staffName) {
        const pNk = normKioskNameKey(p.staffName);
        const pBatch = pNk ? acceptedBatchNames.get(pNk) : null;
        punchNameClash = Boolean((pBatch && pBatch.id !== pSid) || findKioskNameClash(pSid, p.staffName, null));
      }
      if (pSid && (rejectedStaffIds.has(pSid) || deactivatedNoOpIds.has(pSid) || punchNameClash)) {
        rejectedPunches.push(pid);
        continue;
      }
      const ex = await env.DB.prepare('SELECT rev, site_key FROM kiosk_punches_ext WHERE id = ?1').bind(pid).first();
      if (ex && ex.site_key !== siteKey) { rejectedPunches.push(pid); continue; }   // a punch id belongs to the site that first sent it
      const inRev = Number(p.rev || 0);
      if (!ex || inRev >= Number(ex.rev || 0)) {
        await env.DB.prepare(
          `INSERT OR REPLACE INTO kiosk_punches_ext
           (id, site_key, staff_id, staff_name, ts, day, direction, method, rev, voided, payload_json, updated_at)
           VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)`
        ).bind(
          pid,
          siteKey,
          pSid,
          cleanText(p.staffName, 120),   // stored with single spaces, so people are compared the same way everywhere
          String(p.ts || ''),
          String(p.day || ''),
          String(p.direction || p.dir || 'in'),
          String(p.method || 'face'),
          inRev,
          p.void ? 1 : 0,
          JSON.stringify(p),
          nowIso
        ).run();
      }
      syncedPunches.push(pid);
    }

    for (const [sid, list] of byStaff.entries()) {
      const ex = bioById.get(sid) || null;
      const meta = staffMetaById.get(sid) || {};
      const exSamples = ex ? safeParseJson(ex.face_samples, []).filter(isValidVec128) : [];
      let pinHash = String(meta.pinhash || (ex ? ex.pinhash : '') || '').trim().toLowerCase();
      let staffName = String(meta.name || (ex ? ex.name : '') || '').slice(0, 120);
      let officialName = String(meta.officialName || meta.official_name || (ex ? ex.official_name : '') || '').slice(0, 120);
      const hasMetaFather = meta.fatherName !== undefined || meta.father_name !== undefined;
      const rawMetaFather = hasMetaFather ? cleanText(meta.fatherName !== undefined ? meta.fatherName : meta.father_name, 80) : '';
      let fatherVal = hasMetaFather
        ? (rawMetaFather || faceFatherBySid.get(sid) || '')
        : (faceFatherBySid.get(sid) || cleanText(ex ? ex.father_name : '', 80));
      let roleVal = String(meta.role || (ex ? ex.role : '') || 'staff').slice(0, 40);
      let deptVal = String(meta.dept || (ex ? ex.dept : '') || '').slice(0, 80);
      // A manager switches a person off or back on at the door (the tablet sends `active` only for
      // that, once). The last switch to arrive stands; without one the stored state is kept.
      let activeVal = meta.active === false ? 0 : (meta.active === true ? 1 : (ex ? Number(ex.active) : 1));
      const sampleMap = new Map();
      if (!meta.clearFaces) {
        exSamples.forEach((vec, idx) => sampleMap.set(idx + 1, vec));
      }
      for (const item of list) {
        if (item.staffName) staffName = String(item.staffName).slice(0, 120);
        if (item.fatherName || item.father_name) fatherVal = cleanText(item.fatherName || item.father_name, 80);
        if (item.role) roleVal = String(item.role).slice(0, 40);
        if (item.dept) deptVal = String(item.dept).slice(0, 80);
        if (item.pinhash && String(item.pinhash).length === 64) pinHash = String(item.pinhash).toLowerCase();
        if (isValidVec128(item.descriptor)) {
          const rawSlot = Number(item.sample);
          const fallbackSlot = sampleMap.size + 1;
          const slot = (Number.isFinite(rawSlot) && rawSlot >= 1)
            ? Math.max(1, Math.min(5, Math.trunc(rawSlot)))
            : Math.max(1, Math.min(5, fallbackSlot));
          sampleMap.set(slot, item.descriptor);
        }
      }
      const mergedVecs = Array.from(sampleMap.entries()).sort((a, b) => a[0] - b[0]).map(e => e[1]);
      await env.DB.prepare(
        `INSERT OR REPLACE INTO kiosk_biometrics
         (site_key, person_id, name, official_name, father_name, role, dept, active, pinhash, pin_salt, face_samples, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)`
      ).bind(
        bioSite,
        sid,
        staffName || sid,
        officialName,
        fatherVal,
        roleVal,
        deptVal,
        activeVal,
        pinHash,
        '',
        JSON.stringify(mergedVecs),
        nowIso
      ).run();
    }

    return kioskJson({
      ok: true,
      punches: syncedPunches,
      faces: syncedFaces,
      staff: acceptedStaffIds,
      rejectedPunches,
      rejectedStaff,
      rejectedFaces,
      syncedPunches,
      syncedFaces,
      punchesAccepted: syncedPunches,
      facesAccepted: syncedFaces
    });
  }

  // ---- 7. Attendance Roster Pull (`roster`, supporting `redact: true` & `restore: true`) ----
  if (op === 'roster') {
    const redact = Boolean(body && (body.redact || body.redacted));
    const includeFaces = Boolean(!redact || (body && (body.restore || body.includeFaces || body.include_faces || redact)));
    // A tablet that can switch people on and off asks for the ones switched off at the door too, so a
    // manager can switch them back on from any tablet of the site. They come without enrolments, and an
    // older tablet (which would treat every listed person as on) never receives them.
    const includeInactive = Boolean(body && body.includeInactive === true);
    const rowsRes = await env.DB.prepare('SELECT * FROM kiosk_biometrics WHERE site_key = ?1').bind(bioSite).all();
    const staff = [];
    const facesOut = [];
    const kioskRows = rowsRes.results || [];
    // Staff registered in the Command Center for this site's company join the roster too, so they can
    // be enrolled at the door without being typed again. Ids are the staff register's own ids.
    // The company comes from the site this request is authorised for, never from the request body.
    const siteBu = siteCompanyOf(siteKey);
    // People voided or made inactive in the staff register drop off the roster even if they were enrolled at the door.
    const register = await readStaffRegister(env.DB, siteBu);
    const offIds = register.offIds;
    const regFatherById = new Map(register.on.map(sm => [sm.id, sm.fatherName || '']));
    {
      {
        const known = new Set(kioskRows.map(r => r.person_id));
        for (const sm of register.on) {
          const sid = sm.id;
          if (!SAFE_ID_RE.test(sid) || known.has(sid)) continue;
          known.add(sid);
          staff.push({
            id: sid, name: sm.name || sid, officialName: '', fatherName: sm.fatherName || '', role: sm.role || '', dept: '', active: true,
            hasPin: false, has_pin: false, has_face: false, faceSamples: 0, serverSamples: 0
          });
        }
      }
    }
    for (const r of kioskRows) {
      if (offIds.has(r.person_id)) continue;   // off in the staff register: not on the roster, and not for the tablet to switch back on
      const fatherName = cleanText(r.father_name || regFatherById.get(r.person_id) || '', 80);
      if (Number(r.active) === 0) {
        if (includeInactive) {
          staff.push({
            id: r.person_id, name: r.name || r.person_id, officialName: r.official_name || '', fatherName, role: r.role || '', dept: r.dept || '',
            active: false, hasPin: false, has_pin: false, has_face: false, faceSamples: 0, serverSamples: 0
          });
        }
        continue;   // switched off at the door: no enrolments are sent
      }
      const vecs = safeParseJson(r.face_samples, []).filter(isValidVec128);
      const stObj = {
        id: r.person_id,
        name: r.name || r.person_id,
        officialName: r.official_name || '',
        fatherName,
        role: r.role || '',
        dept: r.dept || '',
        active: Number(r.active) !== 0,
        hasPin: Boolean(r.pinhash),
        has_pin: Boolean(r.pinhash),
        has_face: vecs.length > 0,
        faceSamples: vecs.length,
        serverSamples: vecs.length
      };
      if (!redact && r.pinhash) stObj.pinhash = r.pinhash;
      staff.push(stObj);
      if (includeFaces) {
        if (redact) {
          vecs.forEach((_, idx) => {
            facesOut.push({
              id: `${r.person_id}:${idx + 1}`,
              staffId: r.person_id,
              sample: idx + 1,
              redacted: true,
              faceRedacted: true,
              hasPin: Boolean(r.pinhash),
              descriptor: []
            });
          });
          if (!vecs.length && r.pinhash) {
            facesOut.push({
              id: `${r.person_id}:0`,
              staffId: r.person_id,
              sample: 0,
              redacted: true,
              faceRedacted: false,
              hasPin: true,
              descriptor: []
            });
          }
        } else {
          vecs.forEach((v, idx) => {
            facesOut.push({
              id: `${r.person_id}:${idx + 1}`,
              staffId: r.person_id,
              sample: idx + 1,
              descriptor: v,
              pinhash: r.pinhash || ''
            });
          });
          if (!vecs.length && r.pinhash) {
            facesOut.push({
              id: `${r.person_id}:0`,
              staffId: r.person_id,
              sample: 0,
              descriptor: [],
              pinhash: r.pinhash
            });
          }
        }
      }
    }
    return kioskJson({ ok: true, redacted: redact, staff, faces: facesOut });
  }

  // ---- 8. Attendance 1:N Redacted Verify (`verify`, method: 'face' | 'pin') ----
  if (op === 'verify') {
    const method = String((body && body.method) || 'face').trim().toLowerCase();
    if (method === 'capability_check') {
      return kioskJson({ ok: true, capability: 'verify', supported: true });
    }
    const rowsRes = await env.DB.prepare('SELECT * FROM kiosk_biometrics WHERE site_key = ?1 AND active = 1').bind(bioSite).all();
    const offAtRegister = (await readStaffRegister(env.DB, siteCompanyOf(siteKey))).offIds;
    const rows = (rowsRes.results || []).filter(r => !offAtRegister.has(r.person_id));

    if (method === 'pin') {
      const checkOnly = Boolean(body && body.checkOnly);
      const pinHashIn = String((body && (body.pinhash || body.pin_hash)) || '').trim().toLowerCase();
      const pinBucket = `attpin:${siteKey}:${ipHash}`;
      if (!checkOnly) {
        const pLock = await checkKioskLock(env.DB, pinBucket, nowMs);
        if (pLock.locked) {
          return kioskJson({ ok: true, matched: false, reason: 'locked', retryAfterSec: pLock.retryAfterSec }, 429);
        }
      }
      let hit = null;
      for (const r of rows) {
        if (r.pinhash && (await constantTimeHexEqual(pinHashIn, String(r.pinhash).toLowerCase()))) {
          hit = r;
          break;
        }
      }
      if (checkOnly) {
        if (!hit) return kioskJson({ ok: true, matched: false, checkOnly: true });
        return kioskJson({
          ok: true,
          matched: true,
          checkOnly: true,
          id: hit.person_id,
          staffId: hit.person_id,
          name: hit.name || hit.person_id,
          staffName: hit.name || hit.person_id
        });
      }
      if (!hit) {
        const f = await recordKioskFailure(env.DB, pinBucket, nowMs, 5, 30000, 60000);
        return kioskJson({ ok: true, matched: false, reason: f.locked ? 'locked' : 'invalid-pin' }, f.locked ? 429 : 200);
      }
      await clearKioskFailure(env.DB, pinBucket);
      return kioskJson({
        ok: true,
        matched: true,
        staffId: hit.person_id,
        staffName: hit.name || hit.person_id,
        staff: { id: hit.person_id, name: hit.name || hit.person_id, role: hit.role || '', dept: hit.dept || '' }
      });
    }

    const probe = body && body.descriptor;
    if (!isValidVec128(probe)) {
      return kioskJson({ ok: false, matched: false, reason: 'invalid-descriptor' }, 400);
    }
    const res = match1NDescriptors(probe, rows, {
      threshold: body.threshold || 0.50,
      minMargin: 0.08,
      minSamples: 3
    });
    if (!res.matched) {
      await recordKioskFailure(env.DB, ipBucket, nowMs, 25, 30000, 60000);
      return kioskJson({ ok: true, matched: false, reason: res.reason });
    }
    await clearKioskFailure(env.DB, ipBucket);
    return kioskJson({
      ok: true,
      matched: true,
      staffId: res.row.person_id,
      staffName: res.row.name,
      weak: Boolean(res.weak)
    });
  }

  return kioskJson({ ok: false, error: `Unsupported kiosk op: ${op || '(empty)'}` }, 400);
}
