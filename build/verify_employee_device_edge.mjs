#!/usr/bin/env node
/**
 * Offline gate: Owner approval for employee browsers (functions/_lib/employee_device.js), Wave 1 server side.
 *
 * Runs the real /app/api router against an in-memory SQLite D1 stand-in with synthetic seats only. No network
 * (outbound push is intercepted and decrypted locally), no browser, no live data, no credentials.
 * Covers: feature off by default, non-enrolled employee by phone and by device code, two employees on one
 * tablet, wrong company, expired tickets / requests / codes, revoked phone, simultaneous code and phone decisions,
 * replay, interrupted completion and lost-response recovery, removal, opaque push, stored session identity,
 * denied Owner-only actions, pilot restriction, fail-closed policy reads, grants that never widen, multi-company.
 * Run: node build/verify_employee_device_edge.mjs
 */
import crypto from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

const SITE_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const { onRequest } = await import(pathToFileURL(path.join(SITE_ROOT, 'functions', 'app', 'api', '[[route]].js')).href);
const { signEdgeSession, signBrowserTrustToken } = await import(pathToFileURL(path.join(SITE_ROOT, 'functions', '_lib', 'security.js')).href);
const { decodeBase32 } = await import(pathToFileURL(path.join(SITE_ROOT, 'functions', '_lib', 'totp.js')).href);

let passed = 0;
let failed = 0;
function check(label, cond, extra) {
  if (cond) {
    passed += 1;
    console.log(`  ok   ${label}`);
  } else {
    failed += 1;
    console.error(`  FAIL ${label}`, extra !== undefined ? JSON.stringify(extra).slice(0, 600) : '');
  }
}
const section = t => console.log(`\n[${t}]`);

// ---- D1 stand-in with fault hooks -------------------------------------------------------------------------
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
class FailStmt {
  constructor(msg) { this.msg = msg; }
  bind() { return this; }
  async first() { throw new Error(this.msg); }
  async all() { throw new Error(this.msg); }
  async run() { throw new Error(this.msg); }
}
const CLAIM_RE = /SET status = 'completed'/;
class D1 {
  constructor() { this.db = new DatabaseSync(':memory:'); this.policyReadError = ''; this.recoveryCloseError = ''; this.beforeClaim = null; this.failNextClaimBatch = false; }
  prepare(sql) {
    if (this.policyReadError && /^\s*SELECT[\s\S]*FROM employee_device_policy\b/i.test(sql)) return new FailStmt(this.policyReadError);
    if (this.recoveryCloseError && /SET recovery_closed_at_ms/.test(sql) && !/EXISTS \(/.test(sql)) return new FailStmt(this.recoveryCloseError);
    if (this.beforeClaim && CLAIM_RE.test(sql)) { const f = this.beforeClaim; this.beforeClaim = null; f(); }
    return new Stmt(this.db, sql);
  }
  async batch(stmts) {
    if (this.failNextClaimBatch && stmts.some(s => CLAIM_RE.test(s.sql || ''))) {
      this.failNextClaimBatch = false;
      throw new Error('D1_ERROR: simulated interruption before commit');
    }
    this.db.exec('BEGIN');
    try { const out = stmts.map(s => s.runSync()); this.db.exec('COMMIT'); return out; }
    catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  exec(sql) { this.db.exec(sql); }
}

const BASE_TABLES = `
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
  CREATE TABLE companies (key TEXT PRIMARY KEY, name TEXT NOT NULL, code TEXT NOT NULL DEFAULT '', payload_json TEXT DEFAULT '{}');
  INSERT INTO companies (key, name, code) VALUES ('wtc', 'WTC', 'WTC'), ('bbconstruction', 'BBConstruction', 'BBC'),
    ('lions transport', 'Lions Transport', 'LT'), ('blanca', 'Blanca', 'BL'), ('palms', 'Palms', 'PA');
`;

// ---- crypto helpers ---------------------------------------------------------------------------------------
const b64u = buf => Buffer.from(buf).toString('base64url');
function hashTestPin(pin) {
  const salt = crypto.randomBytes(16);
  const dk = crypto.pbkdf2Sync(String(pin), salt, 100000, 32, 'sha256');
  return `pbkdf2$sha256$100000$${b64u(salt)}$${b64u(dk)}`;
}
function totpCode(secretB32, step) {
  const key = Buffer.from(decodeBase32(secretB32));
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', key).update(msg).digest();
  const off = h[h.length - 1] & 0x0f;
  const n = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(n % 1000000).padStart(6, '0');
}
const hmacHex = (secretB32, msg) => crypto.createHmac('sha256', Buffer.from(decodeBase32(secretB32))).update(msg, 'utf8').digest('hex');
function makeVapid() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pub = publicKey.export({ format: 'jwk' });
  return {
    publicKeyB64Url: b64u(Buffer.concat([Buffer.from([4]), Buffer.from(pub.x, 'base64url'), Buffer.from(pub.y, 'base64url')])),
    publicJwk: pub,
    privateJwk: privateKey.export({ format: 'jwk' }),
    subject: 'mailto:ops@isabisystems.test'
  };
}
function newUaKeys() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return { pub: ecdh.getPublicKey(), priv: ecdh.getPrivateKey(), auth: crypto.randomBytes(16) };
}
function decryptPush(body, ua) {
  const b = Buffer.from(body);
  const salt = b.subarray(0, 16);
  const idlen = b[20];
  const asPub = b.subarray(21, 21 + idlen);
  const ct = b.subarray(21 + idlen);
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.setPrivateKey(ua.priv);
  const shared = ecdh.computeSecret(asPub);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, ua.auth, Buffer.concat([Buffer.from('WebPush: info\0'), ua.pub, asPub]), 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  let end = plain.length - 1;
  while (end >= 0 && plain[end] === 0) end--;
  return JSON.parse(plain.subarray(0, end).toString('utf8'));
}
const jwtPayload = tok => JSON.parse(Buffer.from(String(tok).split('.')[1], 'base64url').toString('utf8'));

// ---- outbound push capture ----------------------------------------------------------------------------------
const pushLog = [];
const origFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const u = String(url || '');
  if (u.startsWith('https://fcm.googleapis.com/fcm/send/edev-')) {
    pushLog.push({ url: u, body: init && init.body });
    return new Response(null, { status: 201 });
  }
  throw new Error('Unexpected outbound fetch: ' + u);
};

// ---- environment ----------------------------------------------------------------------------------------
function makeEnv() {
  const d1 = new D1();
  d1.exec(BASE_TABLES);
  return { d1, env: { DB: d1, ISABI_JWT_SECRET: 'edev-test-secret-' + crypto.randomBytes(12).toString('hex') } };
}

let ipSeq = 10;
function newBrowser(ua = 'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36') {
  ipSeq += 1;
  return { jar: new Map(), ip: `198.51.100.${ipSeq}`, ua };
}
function absorbCookies(browser, headers) {
  const list = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
  for (const c of list) {
    const [pair, ...attrs] = c.split(';');
    const idx = pair.indexOf('=');
    const name = pair.slice(0, idx).trim();
    const value = pair.slice(idx + 1).trim();
    const maxAge = attrs.map(a => a.trim()).find(a => /^max-age=/i.test(a));
    if (maxAge && Number(maxAge.split('=')[1]) <= 0) browser.jar.delete(name);
    else browser.jar.set(name, value);
  }
  return list;
}

function makeApi(env) {
  return async function api(route, { body = {}, browser = null, headers = {}, method = 'POST' } = {}) {
    const h = Object.assign({ 'Content-Type': 'application/json' }, headers);
    if (browser) {
      h['CF-Connecting-IP'] = browser.ip;
      h['User-Agent'] = browser.ua;
      if (!('Sec-Fetch-Site' in h)) h['Sec-Fetch-Site'] = 'same-origin';
      if (browser.jar.size && !('Cookie' in h)) h.Cookie = Array.from(browser.jar, ([k, v]) => `${k}=${v}`).join('; ');
    } else if (!h['CF-Connecting-IP']) {
      h['CF-Connecting-IP'] = '203.0.113.200';
    }
    const init = { method, headers: h };
    if (method !== 'GET') init.body = JSON.stringify(body);
    const req = new Request('https://isabisystems.com/app/api/' + route, init);
    const res = await onRequest({ request: req, env, params: { route: route.split('/') } });
    const txt = await res.text();
    let json = null;
    try { json = JSON.parse(txt); } catch (_) {}
    const setCookies = browser ? absorbCookies(browser, res.headers) : (typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : []);
    return { status: res.status, json: json || {}, setCookies, headers: res.headers };
  };
}

// =========================================================================================================
section('A. Feature off by default (no policy table)');
{
  const { d1, env } = makeEnv();
  const api = makeApi(env);
  d1.db.prepare('INSERT INTO users (id, full_name, email, pin_code, role, companies) VALUES (?,?,?,?,?,?)')
    .run('u20', 'Off Employee', 'off.emp@isabi.test', hashTestPin('2468'), 'Entry', 'WTC');
  // isBrowserTrustRequired is true on the production host, so a trusted browser carries the general cookie.
  const trusted = newBrowser();
  trusted.jar.set('isabi_browser_trust', encodeURIComponent(await signBrowserTrustToken(env)));
  const okLogin = await api('auth/login', { browser: trusted, body: { email: 'off.emp@isabi.test', pin: '2468', method: 'PIN' } });
  const sess = trusted.jar.get('isabi_edge_sess');
  check('trusted browser PIN sign-in unchanged (200, no grant claim, no employee cookie)',
    okLogin.status === 200 && sess && !jwtPayload(decodeURIComponent(sess)).edg && !trusted.jar.has('isabi_emp_dev'), okLogin.json);
  const untrusted = newBrowser();
  const plain = await api('auth/login', { browser: untrusted, body: { email: 'off.emp@isabi.test', pin: '2468', method: 'PIN' } });
  const explicit = await api('auth/login', { browser: untrusted, body: { email: 'off.emp@isabi.test', pin: '2468', method: 'PIN', employee_device: true } });
  check('untrusted browser still answers browser_trust_required', plain.status === 403 && plain.json.browser_trust_required === true);
  check('employee_device flag with no policy gives the generic refusal and no ticket', explicit.status === 401 && !explicit.json.ticket && !untrusted.jar.has('isabi_emp_dev'), explicit.json);
  const forged = newBrowser();
  forged.jar.set('isabi_browser_trust', encodeURIComponent(await signBrowserTrustToken(env)));
  forged.jar.set('isabi_emp_dev', crypto.randomBytes(32).toString('base64url'));
  const forgedLogin = await api('auth/login', { browser: forged, body: { email: 'off.emp@isabi.test', pin: '2468', method: 'PIN' } });
  check('a stray employee key cookie changes nothing while the feature is off', forgedLogin.status === 200, forgedLogin.json);
  const tables = d1.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'employee_device_%'").all();
  check('no employee device table is created while the feature is off', tables.length === 0, tables);
  const st = await api('auth/employee-device', { browser: untrusted, body: { action: 'status' } });
  check('status on a browser without key answers request null', st.status === 200 && st.json.request === null);
}

// =========================================================================================================
const { d1, env } = makeEnv();
const api = makeApi(env);
const vapid = makeVapid();
d1.db.prepare('INSERT INTO edge_kv_store (doc_key, payload_json, updated_at) VALUES (?,?,?)').run('auth_push_vapid_v1', JSON.stringify(vapid), new Date().toISOString());

const seats = [
  { id: 'u1', name: 'Group Owner', email: 'owner@isabi.test', role: 'Full Access (Owner)', cos: 'All', pin: '4321' },
  { id: 'u5', name: 'Unpaired Owner', email: 'owner2@isabi.test', role: 'Full Access (Owner)', cos: 'All', pin: '4322' },
  { id: 'u6', name: 'BBC Owner', email: 'bbc.owner@isabi.test', role: 'Owner', cos: 'BBConstruction', pin: '4323' },
  { id: 'u20', name: 'Amal Entry', email: 'amal@isabi.test', role: 'Entry', cos: 'WTC', pin: '2468' },
  { id: 'u21', name: 'Bilal Entry', email: 'bilal@isabi.test', role: 'Entry', cos: 'WTC', pin: '1357' },
  { id: 'u22', name: 'Carla BBC', email: 'carla@isabi.test', role: 'Entry', cos: 'BBConstruction', pin: '9753' },
  { id: 'u23', name: 'Dani Two Cos', email: 'dani@isabi.test', role: 'Entry', cos: 'WTC, BBConstruction', pin: '8642' },
  { id: 'u24', name: 'Eli Both', email: 'eli@isabi.test', role: 'Supervisor', cos: 'WTC', pin: '1470', mode: 'both' },
  { id: 'u25', name: 'Fadi WTC Lions', email: 'fadi@isabi.test', role: 'Entry', cos: 'WTC, Lions Transport', pin: '2580' },
  { id: 'u26', name: 'Gina Auth', email: 'gina@isabi.test', role: 'Entry', cos: 'WTC', pin: '3690' },
  { id: 'u27', name: 'Hadi Expand', email: 'hadi@isabi.test', role: 'Entry', cos: 'WTC', pin: '1593' },
  { id: 'u28', name: 'Iman Race', email: 'iman@isabi.test', role: 'Entry', cos: 'WTC', pin: '7531' },
  { id: 'u29', name: 'Jad Code', email: 'jad@isabi.test', role: 'Entry', cos: 'WTC', pin: '8520' },
  { id: 'u30', name: 'Karim Pilot', email: 'karim@isabi.test', role: 'Entry', cos: 'Blanca', pin: '9630' },
  { id: 'u31', name: 'Lina Not Pilot', email: 'lina@isabi.test', role: 'Entry', cos: 'Blanca', pin: '7410' },
  { id: 'u32', name: 'Maya Limits', email: 'maya@isabi.test', role: 'Entry', cos: 'WTC', pin: '9517' },
  { id: 'u33', name: 'Nour Paused', email: 'nour@isabi.test', role: 'Entry', cos: 'Palms', pin: '3579' },
  { id: 'u34', name: 'Fixture34 Custom', email: 'fixture34@isabi.test', role: 'Custom', cos: 'WTC', pin: '4682' },
  { id: 'u35', name: 'Pia Earlier', email: 'pia@isabi.test', role: 'Entry', cos: 'WTC', pin: '5791' },
  { id: 'u36', name: 'Qais Switch', email: 'qais@isabi.test', role: 'Entry', cos: 'WTC', pin: '6802' },
  { id: 'u37', name: 'Rana Lost', email: 'rana@isabi.test', role: 'Entry', cos: 'WTC', pin: '7913' },
  { id: 'u38', name: 'Fixture38 Denied', email: 'fixture38@isabi.test', role: 'Entry', cos: 'WTC', pin: '8024' },
  { id: 'u40', name: 'Fixture40 First', email: 'fixture40@isabi.test', role: 'Entry', cos: 'WTC', pin: '1209' },
  { id: 'u41', name: 'Fixture41 Second', email: 'fixture41@isabi.test', role: 'Entry', cos: 'WTC', pin: '2310' },
  { id: 'u42', name: 'Fixture42 First', email: 'fixture42@isabi.test', role: 'Entry', cos: 'WTC', pin: '3421' },
  { id: 'u43', name: 'Fixture43 Returning', email: 'fixture43@isabi.test', role: 'Entry', cos: 'WTC', pin: '4532' },
  { id: 'u44', name: 'Fixture44 First', email: 'fixture44@isabi.test', role: 'Entry', cos: 'WTC', pin: '5643' },
  { id: 'u45', name: 'Fixture45 First', email: 'fixture45@isabi.test', role: 'Entry', cos: 'WTC', pin: '6754' }
];
const faceVec = i => { const v = new Array(128).fill(0.01); v[i] = 0.85; return v; };
const tokens = {};
for (const s of seats) {
  const face = s.mode === 'both' ? JSON.stringify([faceVec(24)]) : '[]';
  d1.db.prepare('INSERT INTO users (id, full_name, email, pin_code, role, companies, auth_mode, face_samples) VALUES (?,?,?,?,?,?,?,?)')
    .run(s.id, s.name, s.email, hashTestPin(s.pin), s.role, s.cos, s.mode || 'either', face);
  const sid = `sess-${s.id}-hdr`;
  d1.db.prepare('INSERT INTO auth_sessions (id, user_id, email, full_name, role, companies, logged_in_at) VALUES (?,?,?,?,?,?,?)')
    .run(sid, s.id, s.email, s.name, s.role, s.cos, new Date().toISOString().replace('T', ' ').slice(0, 19));
  tokens[s.id] = await signEdgeSession({ sid, sub: s.id, email: s.email, role: s.role, companies: s.cos, pbi: 'full' }, env);
}
const U34_PERMS = { rights: { read_ops: true, enter_dispatch: true }, forms: { staff: false } };
const U34_THUMB = 'data:image/jpeg;base64,U34THUMBMARKER';
d1.db.prepare('UPDATE users SET custom_perms = ?, face_samples = ?, face_thumbs = ?, face_updated_at = ? WHERE id = ?')
  .run(JSON.stringify(U34_PERMS), JSON.stringify([faceVec(34)]), JSON.stringify([U34_THUMB]), '2026-12-01T00:00:00.000Z', 'u34');
const hdr = id => ({ 'X-ISABI-Session': tokens[id] });
const seatPin = Object.fromEntries(seats.map(s => [s.id, s.pin]));
const seatEmail = Object.fromEntries(seats.map(s => [s.id, s.email]));
const stepUp = id => api('auth/login', { headers: hdr(id), body: { email: seatEmail[id], pin: seatPin[id], method: 'PIN', step_up: true, verify_only: true } });

// Owner Authenticators and paired phones (synthetic).
const owners = {};
let stepBump = 0;
async function enrollOwner(id, phoneCount = 1) {
  await stepUp(id);
  const beg = await api('auth/totp', { headers: hdr(id), body: { action: 'enroll_begin' } });
  const secret = beg.json.secret;
  const conf = await api('auth/totp', { headers: hdr(id), body: { action: 'enroll_confirm', code: totpCode(secret, Math.floor(Date.now() / 30000) - 1 + (stepBump++ % 1)) } });
  const phones = [];
  for (let i = 0; i < phoneCount; i += 1) {
    const ua = newUaKeys();
    const deviceId = `phone_${id}_${i}_${crypto.randomBytes(3).toString('hex')}`;
    const endpoint = `https://fcm.googleapis.com/fcm/send/edev-${id}-${i}-${crypto.randomBytes(4).toString('hex')}`;
    const ts = Date.now();
    const nonce = 'n' + crypto.randomBytes(10).toString('hex');
    const acct = seatEmail[id];
    const sig = hmacHex(secret, `bhf-push-reg-v1|isabi|${acct}|${deviceId}|${ts}|${nonce}|${endpoint}`);
    const reg = await api('auth/totp', { body: { action: 'push_register', accountEmail: acct, deviceId, ts, nonce, sig, label: 'Owner phone', subscription: { endpoint, keys: { p256dh: b64u(ua.pub), auth: b64u(ua.auth) } } } });
    if (reg.status !== 200) throw new Error('push_register failed ' + JSON.stringify(reg.json));
    phones.push({ deviceId, endpoint, ua });
  }
  owners[id] = { secret, phones, enrolled: conf.status === 200 };
  return owners[id];
}
function phoneBody(ownerId, action, fields = {}, phoneIdx = 0) {
  const o = owners[ownerId];
  const acct = seatEmail[ownerId];
  const deviceId = fields.deviceId || o.phones[phoneIdx].deviceId;
  const ts = Date.now();
  const nonce = 'n' + crypto.randomBytes(10).toString('hex');
  const head = `isabi|${acct}|${deviceId}`;
  let msg = '';
  if (action === 'emp_pending') msg = `bhf-emp-pend-v1|${head}|${ts}|${nonce}`;
  else if (action === 'emp_devices') msg = `bhf-emp-dev-v1|${head}|${ts}|${nonce}`;
  else if (action === 'emp_respond') msg = `bhf-emp-resp-v1|${head}|${fields.requestId}|${fields.decision}|${fields.choice == null ? '' : fields.choice}|${ts}|${nonce}`;
  else if (action === 'emp_rename') msg = `bhf-emp-name-v1|${head}|${fields.grantId}|${encodeURIComponent(fields.nickname || '')}|${ts}|${nonce}`;
  else msg = `bhf-emp-rm-v1|${head}|${fields.grantId}|${fields.mode || ''}|${fields.sid || ''}|${ts}|${nonce}`;
  return Object.assign({ action, accountEmail: acct, deviceId, ts, nonce, sig: hmacHex(o.secret, msg) }, fields);
}
const phone = (ownerId, action, fields, idx) => api('auth/totp', { body: phoneBody(ownerId, action, fields, idx), headers: { Origin: 'https://auth.husseinbdeir.workers.dev' } });
const pending = async (ownerId, idx) => (await phone(ownerId, 'emp_pending', {}, idx)).json.requests || [];

// Employee steps on one browser.
const login = (browser, id, extra = {}) => api('auth/login', { browser, body: Object.assign({ email: seatEmail[id], pin: seatPin[id], method: 'PIN', employee_device: true }, extra) });
const edev = (browser, body) => api('auth/employee-device', { browser, body });
async function requestOn(browser, id, extra = {}) {
  const l = await login(browser, id, extra);
  if (l.status !== 403 || !l.json.ticket) throw new Error(`login for ${id} gave ${l.status} ${JSON.stringify(l.json)}`);
  const s = await edev(browser, { action: 'start', ticket: l.json.ticket, device_type: extra.device_type });
  if (s.status !== 200) throw new Error(`start for ${id} gave ${s.status} ${JSON.stringify(s.json)}`);
  return s.json.request;
}
const reqRow = id => d1.db.prepare('SELECT * FROM employee_device_requests WHERE id = ?').get(id);
async function approveByPhone(ownerId, req) {
  return phone(ownerId, 'emp_respond', { requestId: req.id, decision: 'approve', choice: req.matchNumber });
}
async function approvedSession(browser, id, ownerId = 'u1') {
  const req = await requestOn(browser, id);
  await approveByPhone(ownerId, req);
  const c = await edev(browser, { action: 'complete' });
  if (c.status !== 200) throw new Error(`complete for ${id} gave ${c.status} ${JSON.stringify(c.json)}`);
  return { req, complete: c };
}
const me = async browser => (await api('auth/me', { browser, method: 'GET' })).json;
const grantsFor = (uid, bh) => d1.db.prepare(`SELECT * FROM employee_device_grants WHERE user_id = ?${bh ? ' AND browser_hash = ?' : ''} ORDER BY created_at_ms`).all(...(bh ? [uid, bh] : [uid]));
const setPolicy = (company, fields) => api('auth/employee-device', { headers: hdr('u1'), body: Object.assign({ action: 'policy_set', company }, fields) });

// =========================================================================================================
section('B. Owner settings');
{
  await enrollOwner('u1', 2);
  await enrollOwner('u6', 1);
  check('synthetic Owners enrolled with paired phones', owners.u1.enrolled && owners.u6.enrolled);
  const get0 = await api('auth/employee-device', { headers: hdr('u1'), body: { action: 'policy_get' } });
  check('policy_get works before any policy (empty, defaults listed)', get0.status === 200 && Array.isArray(get0.json.policy) && get0.json.policy.length === 0 &&
    get0.json.defaults.requestTtlSec === 300 && get0.json.defaults.codeTtlSec === 120 && get0.json.defaults.maxCodeAttempts === 5, get0.json);
  const emp = await api('auth/employee-device', { headers: hdr('u20'), body: { action: 'policy_get' } });
  check('an employee session cannot read the policy (Owner only)', emp.status === 403);
  d1.db.prepare("DELETE FROM edge_kv_store WHERE doc_key LIKE 'stepup_ok:%'").run();
  const noStep = await setPolicy('WTC', { enabled: true, approver_user_id: 'u1' });
  check('policy_set needs a fresh step-up', noStep.status === 403 && noStep.json.step_up_required === true);
  await stepUp('u1');
  const badAppr = await setPolicy('WTC', { enabled: true, approver_user_id: 'u5' });
  check('an Owner without a paired phone cannot be the approver', badAppr.status === 409 && badAppr.json.code === 'approver_unavailable');
  const empAppr = await setPolicy('WTC', { enabled: true, approver_user_id: 'u20' });
  check('an employee cannot be the approver', empAppr.status === 409);
  const allCo = await setPolicy('All', { enabled: true, approver_user_id: 'u1' });
  check('policy needs one named company', allCo.status === 400);
  const set = await setPolicy('WTC', { enabled: true, approver_user_id: 'u1' });
  const setB = await setPolicy('BBConstruction', { enabled: true, approver_user_id: 'u6' });
  check('WTC (approver u1) and BBConstruction (approver u6) enabled', set.status === 200 && setB.status === 200 &&
    setB.json.policy.some(p => p.company.key === 'wtc' && p.enabled && p.approver.id === 'u1' && p.approver.available), setB.json);
}

// =========================================================================================================
section('C. Non-enrolled employee, phone approval, stored identity');
const T1 = newBrowser();
let u20Grant = null;
{
  const wrong = await login(T1, 'u20', { pin: '0000' });
  check('wrong PIN: generic 401, no ticket', wrong.status === 401 && !wrong.json.ticket && !wrong.json.employee_device_required);
  const l = await login(T1, 'u20');
  const keyCookie = T1.jar.get('isabi_emp_dev');
  check('verified PIN gives employee_device_required, a ticket and the browser key cookie, no session',
    l.status === 403 && l.json.employee_device_required && /^[A-Za-z0-9_-]{43}$/.test(l.json.ticket) && keyCookie &&
    !T1.jar.has('isabi_edge_sess') && !l.json.token && l.json.employee.name === 'Amal Entry' && l.json.company.key === 'wtc', l.json);
  check('browser key cookie is HttpOnly, SameSite=Strict, Secure, scoped to /app/api',
    l.setCookies.some(c => /^isabi_emp_dev=/.test(c) && /HttpOnly/.test(c) && /SameSite=Strict/.test(c) && /Secure/.test(c) && /Path=\/app\/api/.test(c)), l.setCookies);
  const before = pushLog.length;
  const s = await edev(T1, { action: 'start', ticket: l.json.ticket, device_type: 'tablet' });
  const r = s.json.request || {};
  check('start creates one pending request with reference, match number, label and expiry',
    s.status === 200 && r.status === 'pending' && /^[A-Z2-9]{6}$/.test(r.ref) && /^\d{2}$/.test(r.matchNumber) &&
    r.label === undefined && r.device.label === `Chrome / Android Tablet #${r.ref}` && r.expiresAt - Date.now() > 290000 && r.expiresAt - Date.now() <= 300000 &&
    r.employee.email === 'amal@isabi.test', s.json);
  const pushes = pushLog.slice(before);
  const payloads = pushes.map(p => decryptPush(p.body, owners.u1.phones.find(ph => ph.endpoint === p.url).ua));
  const p0 = payloads[0] || {};
  check('approver phones are notified (both paired phones)', s.json.notified === true && pushes.length === 2);
  check('employee push holds exactly type, opaque ref and expiry',
    payloads.length === 2 && payloads.every(p => Object.keys(p).sort().join(',') === 'expiresAt,ref,type' &&
      p.type === 'bhf_emp_device_v1' && /^edn_[a-f0-9]{24}$/.test(p.ref) && p.ref === p0.ref && p.expiresAt === r.expiresAt), payloads);
  const pushText = JSON.stringify(payloads);
  const leaked = seats.filter(st => pushText.includes(`"${st.id}"`) || pushText.toLowerCase().includes(st.email) || pushText.includes(st.name));
  check('employee push carries no account identifier (no email, seat id or name of the approver or any seat)',
    leaked.length === 0 && !pushText.includes('@') && !/accountEmail|userId|email/i.test(pushText), leaked.map(st => st.id));
  check('employee push carries no employee, company, request id, reference or device label',
    !pushText.match(/amal|Amal|wtc|WTC|edr_|Tablet|Chrome/) && !pushText.includes(r.ref) && !pushText.includes(r.id), p0);
  const replay = await edev(T1, { action: 'start', ticket: l.json.ticket });
  check('ticket is single use', replay.status === 401 && replay.json.code === 'ticket_invalid');
  const early = await edev(T1, { action: 'complete' });
  check('complete before approval returns pending and no session', early.status === 200 && early.json.status === 'pending' && !T1.jar.has('isabi_edge_sess'));
  const list = await pending('u1');
  const item = list.find(x => x.requestId === r.id) || {};
  check('owner phone lists the request with employee, company, role, device and number choices',
    item.ref === r.ref && item.notifyRef === p0.ref && item.employee.name === 'Amal Entry' && item.employee.email === 'amal@isabi.test' &&
    item.employee.role === 'Entry' && item.company.name === 'WTC' && item.device.type === 'Tablet' && item.choices.includes(r.matchNumber) && item.choices.length === 3, item);
  const badSig = await api('auth/totp', { body: Object.assign(phoneBody('u1', 'emp_respond', { requestId: r.id, decision: 'approve', choice: r.matchNumber }), { sig: '0'.repeat(64) }), headers: { Origin: 'https://auth.husseinbdeir.workers.dev' } });
  check('unsigned decision is refused', badSig.status === 401 && reqRow(r.id).status === 'pending');
  const signed = phoneBody('u1', 'emp_respond', { requestId: r.id, decision: 'approve', choice: r.matchNumber });
  const ok = await api('auth/totp', { body: signed, headers: { Origin: 'https://auth.husseinbdeir.workers.dev' } });
  const replayed = await api('auth/totp', { body: signed, headers: { Origin: 'https://auth.husseinbdeir.workers.dev' } });
  check('number-matched approval recorded once; the same signed decision cannot be replayed',
    ok.status === 200 && ok.json.status === 'approved' && replayed.status === 401, [ok.json, replayed.json]);
  check('CORS answer is for the Authenticator origin only', ok.headers.get('Access-Control-Allow-Origin') === 'https://auth.husseinbdeir.workers.dev');
  const ownerSessionsBefore = d1.db.prepare("SELECT COUNT(*) AS n FROM auth_sessions WHERE user_id = 'u1'").get().n;
  const done = await edev(T1, { action: 'complete' });
  const sessTok = decodeURIComponent(T1.jar.get('isabi_edge_sess') || '');
  const claims = sessTok ? jwtPayload(sessTok) : {};
  const sessRow = d1.db.prepare('SELECT * FROM auth_sessions WHERE id = ?').get(done.json.session_id) || {};
  u20Grant = grantsFor('u20')[0] || {};
  check('completion issues only the employee session (never the Owner)',
    done.status === 200 && done.json.user.id === 'u20' && claims.sub === 'u20' && claims.email === 'amal@isabi.test' && claims.role === 'Entry' &&
    claims.edg === u20Grant.id && sessRow.user_id === 'u20' && sessRow.role === 'Entry' && sessRow.companies === 'WTC' &&
    d1.db.prepare("SELECT COUNT(*) AS n FROM auth_sessions WHERE user_id = 'u1'").get().n === ownerSessionsBefore, { done: done.json, claims, sessRow });
  check('browser confirms name and permissions', done.json.user.full_name === 'Amal Entry' && done.json.permissions.role === 'Entry' && done.json.permissions.companies === 'WTC');
  check('no general browser trust is set and no token leaks to a browser', !T1.jar.has('isabi_browser_trust') && !done.json.token);
  check('grant stores employee, company, approver and method; never the raw browser key',
    u20Grant.user_id === 'u20' && u20Grant.company_key === 'wtc' && u20Grant.approver_user_id === 'u1' && u20Grant.method === 'phone' &&
    /^[a-f0-9]{64}$/.test(u20Grant.browser_hash) && u20Grant.label.endsWith('#' + r.ref) && u20Grant.scope_fp.length === 64, u20Grant);
  const rawKey = T1.jar.get('isabi_emp_dev');
  const dump = d1.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()
    .map(t => JSON.stringify(d1.db.prepare(`SELECT * FROM "${t.name}"`).all())).join('');
  check('no table holds the raw browser key or ticket', !dump.includes(rawKey) && !dump.includes(l.json.ticket));
  const m = await me(T1);
  check('/auth/me resumes the employee on reload with the grant described', m.authenticated === true && m.user.id === 'u20' && m.browser_trusted === true &&
    m.employee_device && m.employee_device.granted && m.employee_device.company.key === 'wtc', m);
  const ownerOnly = await api('row_store', { browser: T1, method: 'GET' });
  const control = await api('sync', { browser: T1, body: { op: 'get_control' } });
  const pol = await api('auth/employee-device', { browser: T1, body: { action: 'policy_get' } });
  check('Owner-only actions stay denied to the employee session', ownerOnly.status === 403 && control.status === 403 && pol.status === 403, [ownerOnly.status, control.status, pol.status]);
  const audit = d1.db.prepare('SELECT * FROM employee_device_audit WHERE request_id = ? ORDER BY at_ms').all(r.id);
  const events = audit.map(a => a.event);
  check('audit records request, approval and completion with identity ids and label',
    ['request_started', 'phone_approved', 'request_completed'].every(e => events.includes(e)) &&
    audit.every(a => a.user_id === 'u20' && a.company_key === 'wtc' && a.approver_user_id === 'u1' && a.request_ref === r.ref), events);
  check('audit holds no ticket, key, match number or code', !JSON.stringify(audit).includes(l.json.ticket) && !JSON.stringify(audit).includes(rawKey) &&
    !audit.some(a => a.detail.includes(r.matchNumber)));
}

// =========================================================================================================
section('C1. Personal sign-in pushes are unchanged');
{
  const trusted = newBrowser();
  trusted.jar.set('isabi_browser_trust', encodeURIComponent(await signBrowserTrustToken(env)));
  const before = pushLog.length;
  const start = await api('auth/totp', { browser: trusted, body: { action: 'push_start', purpose: 'login', email: 'owner@isabi.test' } });
  const personal = pushLog.slice(before).map(p => decryptPush(p.body, owners.u1.phones.find(ph => ph.endpoint === p.url).ua));
  check('the Owner personal sign-in push still names its account for the Authenticator',
    start.status === 200 && personal.length === 2 && personal.every(p => p.type === 'bhf_auth_challenge' && p.accountEmail === 'owner@isabi.test' &&
      p.challengeId === start.json.challengeId), personal.map(p => Object.keys(p)));
  await api('auth/totp', { browser: trusted, body: { action: 'push_cancel', challengeId: start.json.challengeId, claimSecret: start.json.claimSecret } });
}

// =========================================================================================================
section('C2. Stolen session, header token, return visit, sign out');
{
  const T1b = newBrowser();
  T1b.jar.set('isabi_edge_sess', T1.jar.get('isabi_edge_sess'));
  T1b.jar.set('isabi_browser_trust', encodeURIComponent(await signBrowserTrustToken(env)));
  check('session cookie copied to another browser (even generally trusted) is refused', (await me(T1b)).authenticated === false);
  const tok = decodeURIComponent(T1.jar.get('isabi_edge_sess'));
  const viaHeader = await api('row_store', { headers: { 'X-ISABI-Session': tok }, method: 'GET' });
  const viaHeaderWithKey = await api('auth/me', { headers: { 'X-ISABI-Session': tok, Cookie: `isabi_emp_dev=${T1.jar.get('isabi_emp_dev')}` }, method: 'GET' });
  check('header token without the browser key is refused; with the key it is the same browser', viaHeader.status === 401 && viaHeaderWithKey.json.authenticated === true);
  const out = await api('auth/logout', { browser: T1 });
  check('sign out ends the session, grant stays', out.status === 200 && (await me(T1)).authenticated === false && grantsFor('u20')[0].revoked_at_ms === 0);
  const back = await api('auth/login', { browser: T1, body: { email: 'amal@isabi.test', pin: '2468', method: 'PIN' } });
  const claims = jwtPayload(decodeURIComponent(T1.jar.get('isabi_edge_sess')));
  check('return visit signs in with own PIN, no new approval, bound to the same grant',
    back.status === 200 && claims.edg === u20Grant.id && back.json.employee_device.granted && grantsFor('u20').length === 1, back.json);
  const wrongPin = await api('auth/login', { browser: T1, body: { email: 'amal@isabi.test', pin: '1111', method: 'PIN' } });
  check('a grant never replaces the employee PIN', wrongPin.status === 401 && !wrongPin.json.employee_device);
}

// =========================================================================================================
section('D. Two employees sharing one tablet');
let u21Grant = null;
{
  const l = await login(T1, 'u21');
  check('second employee on the approved tablet still needs approval', l.status === 403 && l.json.employee_device_required && l.json.ticket);
  const s = await edev(T1, { action: 'start', ticket: l.json.ticket });
  const r = s.json.request;
  const code = await phone('u1', 'emp_respond', { requestId: r.id, decision: 'code' });
  check('owner shows a fresh 6-digit device code', code.status === 200 && /^\d{6}$/.test(code.json.code) && code.json.codeExpiresAt - Date.now() <= 120000, code.json);
  const bad = await edev(T1, { action: 'complete', code: code.json.code === '000000' ? '000001' : '000000' });
  check('wrong device code refused with attempts left', bad.status === 401 && bad.json.attempts_left === 4, bad.json);
  const good = await edev(T1, { action: 'complete', code: code.json.code });
  u21Grant = grantsFor('u21')[0] || {};
  check('right code completes for the second employee with a separate grant', good.status === 200 && good.json.user.id === 'u21' &&
    u21Grant.method === 'code' && u21Grant.id !== u20Grant.id && u21Grant.browser_hash === u20Grant.browser_hash);
  const u20Again = await api('auth/login', { browser: T1, body: { email: 'amal@isabi.test', pin: '2468', method: 'PIN' } });
  check('first employee still signs in on the shared tablet', u20Again.status === 200 && jwtPayload(decodeURIComponent(T1.jar.get('isabi_edge_sess'))).edg === u20Grant.id);
  // Account switch: an open request from one employee ends when another account starts or signs in here.
  const T3 = newBrowser();
  const ra = await requestOn(T3, 'u20');
  const rb = await requestOn(T3, 'u21');
  check('starting for another account on the same browser cancels the earlier open request',
    reqRow(ra.id).status === 'cancelled' && reqRow(ra.id).cancel_reason === 'account_switch' && reqRow(rb.id).status === 'pending');
  const late = await approveByPhone('u1', ra);
  check('the cancelled request cannot be approved later', late.status === 409);
  await edev(T3, { action: 'cancel' });
  check('browser cancel ends its open request', reqRow(rb.id).status === 'cancelled' && reqRow(rb.id).cancel_reason === 'browser');
}

// =========================================================================================================
section('E. Device code rules');
{
  const T = newBrowser();
  const r = await requestOn(T, 'u29');
  const c1 = (await phone('u1', 'emp_respond', { requestId: r.id, decision: 'code' })).json.code;
  const c2 = (await phone('u1', 'emp_respond', { requestId: r.id, decision: 'code' })).json.code;
  const old = c1 === c2 ? { status: 'same' } : await edev(T, { action: 'complete', code: c1 });
  check('regenerating a code invalidates the earlier one', c1 === c2 || old.status === 401);
  const row = reqRow(r.id);
  check('only a keyed verifier of the code is stored', row.code_hash.length === 64 && !JSON.stringify(row).includes(c2) && row.code_gen === 2);
  const ownerTotp = totpCode(owners.u1.secret, Math.floor(Date.now() / 30000));
  const personal = await edev(T, { action: 'complete', code: ownerTotp });
  check('the Owner personal Authenticator code is never accepted as a device code', personal.status === 401 || ownerTotp === c2);
  const asPersonal = await api('auth/totp', { browser: T, body: { action: 'login', email: 'owner@isabi.test', code: c2 } });
  check('a device code never works as a personal sign-in code', asPersonal.status !== 200 && !asPersonal.json.token, asPersonal.status);
  // Five wrong entries cancel the request.
  let last = null;
  const wrongCode = c2 === '111111' ? '222222' : '111111';
  for (let i = 0; i < 5; i += 1) last = await edev(T, { action: 'complete', code: wrongCode });
  const after = await edev(T, { action: 'complete', code: c2 });
  check('five wrong entries cancel the request; the right code no longer works', last.status === 410 && last.json.reason === 'too_many_codes' &&
    reqRow(r.id).status === 'cancelled' && after.status === 410, [last.json, after.json]);
  // Code expiry inside the request window.
  const T2 = newBrowser();
  const r2 = await requestOn(T2, 'u29');
  const c3 = (await phone('u1', 'emp_respond', { requestId: r2.id, decision: 'code' })).json.code;
  d1.db.prepare('UPDATE employee_device_requests SET code_expires_at_ms = ? WHERE id = ?').run(Date.now() - 1, r2.id);
  const expired = await edev(T2, { action: 'complete', code: c3 });
  check('an expired code is refused', expired.status === 409 && expired.json.code === 'code_not_active');
  for (let i = 0; i < 4; i += 1) await phone('u1', 'emp_respond', { requestId: r2.id, decision: 'code' });
  const sixth = await phone('u1', 'emp_respond', { requestId: r2.id, decision: 'code' });
  check('at most five codes per request', sixth.status === 429 && sixth.json.code === 'code_limit');
  await edev(T2, { action: 'cancel' });
}

// =========================================================================================================
section('F. Simultaneous decisions, replay and interrupted completion');
{
  // Code and phone at once: one grant, one session.
  const T = newBrowser();
  const r = await requestOn(T, 'u28');
  const code = (await phone('u1', 'emp_respond', { requestId: r.id, decision: 'code' })).json.code;
  await approveByPhone('u1', r);
  const [a, b] = await Promise.all([edev(T, { action: 'complete', code }), edev(T, { action: 'complete' })]);
  const sids = new Set([a.json.session_id, b.json.session_id].filter(Boolean));
  check('code and phone completing together yield one grant and one session',
    grantsFor('u28').length === 1 && sids.size === 1 && [a, b].some(x => x.status === 200) &&
    d1.db.prepare("SELECT COUNT(*) AS n FROM employee_device_sessions WHERE user_id = 'u28'").get().n === 1, [a.json, b.json]);
  // A deny that lands just before the claim wins.
  const T2 = newBrowser();
  const r2 = await requestOn(T2, 'u28');
  await approveByPhone('u1', r2);
  d1.beforeClaim = () => d1.db.prepare("UPDATE employee_device_requests SET status = 'denied' WHERE id = ?").run(r2.id);
  const lost = await edev(T2, { action: 'complete' });
  check('a deny racing the claim prevents completion', lost.status === 403 && lost.json.status === 'denied' && grantsFor('u28').length === 1 && !T2.jar.has('isabi_edge_sess'));
  // Deny after approval but before the browser claims.
  const T3 = newBrowser();
  const r3 = await requestOn(T3, 'u28');
  await approveByPhone('u1', r3);
  const deny = await phone('u1', 'emp_respond', { requestId: r3.id, decision: 'deny' });
  const after = await edev(T3, { action: 'complete' });
  check('an approval can still be denied before it is used', deny.json.status === 'denied' && after.status === 403);
  // Wrong number denies.
  const T4 = newBrowser();
  const r4 = await requestOn(T4, 'u28');
  const wrongChoice = String((Number(r4.matchNumber) % 89) + 10 === Number(r4.matchNumber) ? 99 : (Number(r4.matchNumber) % 89) + 10);
  const wrong = await phone('u1', 'emp_respond', { requestId: r4.id, decision: 'approve', choice: wrongChoice });
  check('wrong number match denies the request', wrong.status === 401 && reqRow(r4.id).status === 'denied' && (await edev(T4, { action: 'complete' })).status === 403);
  // Interrupted completion: the transaction never commits, a retry completes once.
  const T5 = newBrowser();
  const r5 = await requestOn(T5, 'u27');
  await approveByPhone('u1', r5);
  d1.failNextClaimBatch = true;
  const broken = await edev(T5, { action: 'complete' });
  check('an interrupted completion commits nothing', broken.status === 500 && reqRow(r5.id).status === 'approved' && grantsFor('u27').length === 0 &&
    d1.db.prepare("SELECT COUNT(*) AS n FROM auth_sessions WHERE user_id = 'u27'").get().n === 1);
  const retry = await edev(T5, { action: 'complete' });
  // Lost response: the same browser retries and recovers the same session, never a second grant.
  const lostReply = await edev(T5, { action: 'complete' });
  check('retry after an interruption completes; retry after a lost answer recovers the same session',
    retry.status === 200 && lostReply.status === 200 && lostReply.json.recovered === true && lostReply.json.session_id === retry.json.session_id &&
    grantsFor('u27').length === 1, [retry.json, lostReply.json]);
  const other = newBrowser();
  other.jar.set('isabi_emp_dev', crypto.randomBytes(32).toString('base64url'));
  const stranger = await edev(other, { action: 'complete', id: r5.id });
  check('another browser cannot complete or recover the request', stranger.status === 404 && !other.jar.has('isabi_edge_sess'));
  const cross = await api('auth/employee-device', { browser: T5, headers: { Origin: 'https://evil.example' }, body: { action: 'complete' } });
  check('cross-origin browser calls are refused', cross.status === 403);
}

// =========================================================================================================
section('G. Expiry and material changes');
{
  const T = newBrowser();
  const l = await login(T, 'u32');
  d1.db.prepare('UPDATE employee_device_tickets SET expires_at_ms = ?').run(Date.now() - 1);
  const s = await edev(T, { action: 'start', ticket: l.json.ticket });
  check('an expired sign-in ticket cannot start a request', s.status === 401 && s.json.code === 'ticket_invalid');
  const otherBrowser = newBrowser();
  const l2 = await login(T, 'u32');
  otherBrowser.jar.set('isabi_emp_dev', crypto.randomBytes(32).toString('base64url'));
  const stolenTicket = await edev(otherBrowser, { action: 'start', ticket: l2.json.ticket });
  check('a ticket works only on the browser that verified the factors', stolenTicket.status === 401);
  const l3 = await login(T, 'u32');
  d1.db.prepare("UPDATE users SET pin_code = ? WHERE id = 'u32'").run(hashTestPin('9518'));
  const changed = await edev(T, { action: 'start', ticket: l3.json.ticket });
  check('a credential change after the factor check stops the start', changed.status === 409 && changed.json.code === 'material_change');
  d1.db.prepare("UPDATE users SET pin_code = ? WHERE id = 'u32'").run(hashTestPin('9517'));
  const r = await requestOn(T, 'u32');
  d1.db.prepare('UPDATE employee_device_requests SET expires_at_ms = ? WHERE id = ?').run(Date.now() - 1, r.id);
  const lateApprove = await approveByPhone('u1', r);
  const st = await edev(T, { action: 'status' });
  const lateComplete = await edev(T, { action: 'complete' });
  check('an expired request cannot be approved or completed', lateApprove.status === 410 && st.json.request.status === 'expired' && lateComplete.status === 410);
  const r2 = await requestOn(T, 'u32');
  await approveByPhone('u1', r2);
  d1.db.prepare("UPDATE users SET role = 'Supervisor' WHERE id = 'u32'").run();
  const roleChanged = await edev(T, { action: 'complete' });
  check('a role change between approval and completion cancels the request', roleChanged.status === 409 && roleChanged.json.code === 'material_change' &&
    reqRow(r2.id).status === 'cancelled' && grantsFor('u32').length === 0);
  d1.db.prepare("UPDATE users SET role = 'Entry' WHERE id = 'u32'").run();
  // Replacement request on the same browser.
  const r3 = await requestOn(T, 'u32');
  const r4 = await requestOn(T, 'u32');
  check('a replacement request cancels the earlier one', reqRow(r3.id).status === 'cancelled' && reqRow(r3.id).cancel_reason === 'replaced' && reqRow(r4.id).status === 'pending');
  await edev(T, { action: 'cancel' });
}

// =========================================================================================================
section('H. Revoked phone');
{
  const T = newBrowser();
  const r = await requestOn(T, 'u29');
  const phone0 = owners.u1.phones[0];
  await approveByPhone('u1', r);
  d1.db.prepare('DELETE FROM user_totp_push WHERE user_id = ? AND device_id = ?').run('u1', phone0.deviceId);
  const c = await edev(T, { action: 'complete' });
  check('approval from a phone unpaired before completion is not honoured', c.status === 409 && c.json.code === 'approver_unavailable' &&
    reqRow(r.id).status === 'cancelled' && grantsFor('u29').length === 0, c.json);
  const fromRevoked = await phone('u1', 'emp_pending', {}, 0);
  check('an unpaired phone cannot list or decide requests', fromRevoked.status === 403 && fromRevoked.json.code === 'not_paired');
  // Re-pair: keep phone[1] only, then test "no paired phone at all".
  const saved = d1.db.prepare("SELECT * FROM user_totp_push WHERE user_id = 'u1'").all();
  d1.db.prepare("DELETE FROM user_totp_push WHERE user_id = 'u1'").run();
  const l = await login(T, 'u29');
  const s = await edev(T, { action: 'start', ticket: l.json.ticket });
  check('no paired approver phone: denied with a retry option', s.status === 409 && s.json.code === 'approver_unavailable' && s.json.retry === true);
  for (const row of saved) {
    d1.db.prepare('INSERT INTO user_totp_push (user_id, device_id, endpoint, p256dh, auth, label, updated_at, last_push_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(row.user_id, row.device_id, row.endpoint, row.p256dh, row.auth, row.label, row.updated_at, row.last_push_at);
  }
  d1.db.prepare('INSERT INTO user_totp_push (user_id, device_id, endpoint, p256dh, auth, label, updated_at, last_push_at) VALUES (?,?,?,?,?,?,?,?)')
    .run('u1', phone0.deviceId, phone0.endpoint, b64u(phone0.ua.pub), b64u(phone0.ua.auth), 'Owner phone', new Date().toISOString(), '');
  const retry = await edev(T, { action: 'start', ticket: l.json.ticket });
  const reuse = await edev(T, { action: 'start', ticket: l.json.ticket });
  check('retry works with the same sign-in check once a phone is paired again, then the ticket is spent',
    retry.status === 200 && retry.json.request.status === 'pending' && reuse.status === 401, [retry.status, reuse.status]);
  await edev(T, { action: 'cancel' });
}

// =========================================================================================================
section('I. Wrong company and account-scoped approvers');
let u22Grant = null;
{
  const T = newBrowser();
  const r = await requestOn(T, 'u22');
  const u1List = await pending('u1');
  const u6List = await pending('u6');
  check('a BBConstruction request goes to its approver only', !u1List.some(x => x.requestId === r.id) && u6List.some(x => x.requestId === r.id));
  const byWrongOwner = await approveByPhone('u1', r);
  check('another company approver cannot decide it', byWrongOwner.status === 404 && reqRow(r.id).status === 'pending');
  const T2 = newBrowser();
  const rw = await requestOn(T2, 'u20');
  const u6OnWtc = await approveByPhone('u6', rw);
  check('the BBConstruction approver cannot decide a WTC request', u6OnWtc.status === 404);
  await edev(T2, { action: 'cancel' });
  await approveByPhone('u6', r);
  const done = await edev(T, { action: 'complete' });
  u22Grant = grantsFor('u22')[0] || {};
  check('the company approver completes its own request', done.status === 200 && u22Grant.approver_user_id === 'u6' && u22Grant.company_key === 'bbconstruction');
  const u6Devices = (await phone('u6', 'emp_devices')).json.employees || [];
  const u1Devices = (await phone('u1', 'emp_devices')).json.employees || [];
  check('device lists are scoped: company approver sees only its company, group Owner sees both',
    u6Devices.length > 0 && u6Devices.every(e => e.company.key === 'bbconstruction') &&
    u1Devices.some(e => e.company.key === 'wtc') && u1Devices.some(e => e.company.key === 'bbconstruction'), { u6Devices: u6Devices.map(e => e.company.key) });
  const u6RemovesWtc = await phone('u6', 'emp_remove', { grantId: u20Grant.id, mode: 'device' });
  check('a company approver cannot remove another company device', u6RemovesWtc.status === 404 && grantsFor('u20')[0].revoked_at_ms === 0);
  const T3 = newBrowser();
  const r3 = await requestOn(T3, 'u22');
  await approveByPhone('u6', r3);
  d1.db.prepare("UPDATE users SET companies = 'WTC' WHERE id = 'u22'").run();
  const moved = await edev(T3, { action: 'complete' });
  check('a company change before completion cancels the request', moved.status === 409 && reqRow(r3.id).status === 'cancelled');
  d1.db.prepare("UPDATE users SET companies = 'BBConstruction' WHERE id = 'u22'").run();
}

// =========================================================================================================
section('J. Removal, rename, sign-out of one session');
{
  const list = (await phone('u1', 'emp_devices')).json.employees || [];
  const amal = list.find(e => e.employee.id === 'u20');
  const dev = amal && amal.devices.find(d => d.grantId === u20Grant.id);
  check('employee devices are grouped by employee with label, approval date, method and sessions',
    amal && dev && dev.label === u20Grant.label && dev.method === 'phone' && dev.approvedBy === 'Group Owner' && dev.approvedAt > 0 &&
    dev.lastSeenAt > 0 && Array.isArray(dev.sessions) && dev.sessions.length >= 1 && /^[a-f0-9]{32}$/.test(dev.sessions[0].sid), amal);
  const ren = await phone('u1', 'emp_rename', { grantId: u20Grant.id, nickname: 'Front desk <tablet>' });
  const after = ((await phone('u1', 'emp_devices')).json.employees || []).find(e => e.employee.id === 'u20').devices.find(d => d.grantId === u20Grant.id);
  check('nickname is cleaned and the generated label stays visible', ren.status === 200 && after.nickname === 'Front desk tablet' && after.label === u20Grant.label, after);
  // End one session only.
  const T1second = newBrowser();
  T1second.jar.set('isabi_emp_dev', T1.jar.get('isabi_emp_dev'));
  await api('auth/login', { browser: T1second, body: { email: 'amal@isabi.test', pin: '2468', method: 'PIN' } });
  const sessionsNow = ((await phone('u1', 'emp_devices')).json.employees || []).find(e => e.employee.id === 'u20').devices.find(d => d.grantId === u20Grant.id).sessions;
  const endOne = await phone('u1', 'emp_remove', { grantId: u20Grant.id, mode: 'session', sid: sessionsNow[0].sid });
  const stillOne = [(await me(T1)).authenticated, (await me(T1second)).authenticated].filter(Boolean).length;
  check('one browser can hold several sessions; Sign out ends only the chosen one', sessionsNow.length >= 2 && endOne.status === 200 && stillOne === 1, { n: sessionsNow.length, stillOne });
  // Remove device access for u20: previews scope, then revokes grant, pending requests and sessions; u21 untouched.
  const pend = await requestOn(newBrowser(), 'u20');
  d1.db.prepare('UPDATE employee_device_requests SET browser_hash = ? WHERE id = ?').run(u20Grant.browser_hash, pend.id);
  const preview = await phone('u1', 'emp_remove', { grantId: u20Grant.id, mode: 'preview' });
  check('removal preview shows the account and scope first', preview.status === 200 && preview.json.preview.account.email === 'amal@isabi.test' &&
    preview.json.preview.company.key === 'wtc' && preview.json.preview.pendingRequests === 1 && /Other people/.test(preview.json.preview.scope), preview.json);
  const rm = await phone('u1', 'emp_remove', { grantId: u20Grant.id, mode: 'device' });
  const u20Sessions = d1.db.prepare('SELECT COUNT(*) AS n FROM employee_device_sessions WHERE grant_id = ?').get(u20Grant.id).n;
  check('Remove device access revokes the grant, cancels its pending request and ends its sessions',
    rm.status === 200 && rm.json.removed && grantsFor('u20')[0].revoked_at_ms > 0 && reqRow(pend.id).status === 'cancelled' && u20Sessions === 0 &&
    (await me(T1)).authenticated === false && (await me(T1second)).authenticated === false, rm.json);
  const again = await api('auth/login', { browser: T1, body: { email: 'amal@isabi.test', pin: '2468', method: 'PIN', employee_device: true } });
  check('after removal the employee needs fresh approval on that browser', again.status === 403 && again.json.employee_device_required);
  const u21Back = await api('auth/login', { browser: T1, body: { email: 'bilal@isabi.test', pin: '1357', method: 'PIN' } });
  check('the other employee on the shared tablet keeps access', u21Back.status === 200 && jwtPayload(decodeURIComponent(T1.jar.get('isabi_edge_sess'))).edg === u21Grant.id);
}

// =========================================================================================================
section('K. Other sign-in paths, factors, impersonation, owners');
{
  // Additional required factors stay required.
  const T = newBrowser();
  const pinOnly = await login(T, 'u24');
  check('a seat that needs Face ID and PIN still needs both before any ticket', pinOnly.status === 401 && pinOnly.json.two_factor_face_required && !pinOnly.json.ticket, pinOnly.json);
  const both = await login(T, 'u24', { face_descriptor: faceVec(24) });
  check('with both factors the ticket is issued', both.status === 403 && both.json.ticket);
  // Owner preview (impersonation) is not an employee sign-in.
  const imp = await api('auth/login', { headers: hdr('u1'), body: { email: 'bilal@isabi.test', method: 'Owner Impersonation' } });
  check('Owner seat preview is excluded from the employee gate', imp.status === 200 && !jwtPayload(imp.json.token).edg, imp.json);
  // Owners are never gated.
  const trusted = newBrowser();
  trusted.jar.set('isabi_browser_trust', encodeURIComponent(await signBrowserTrustToken(env)));
  const owner = await api('auth/login', { browser: trusted, body: { email: 'owner@isabi.test', pin: '4321', method: 'PIN' } });
  check('Owner signs in as before on a trusted browser', owner.status === 200 && !jwtPayload(decodeURIComponent(trusted.jar.get('isabi_edge_sess'))).edg);
  const gated = await api('auth/login', { browser: trusted, body: { email: 'bilal@isabi.test', pin: '1357', method: 'PIN' } });
  check('general browser trust never satisfies the employee gate', gated.status === 403 && gated.json.employee_device_required);
  // Authenticator paths for a gated employee: enrolment never sets general trust, TOTP login needs the grant.
  await stepUp('u26');
  const beg = await api('auth/totp', { headers: hdr('u26'), body: { action: 'enroll_begin' } });
  const conf = await api('auth/totp', { headers: hdr('u26'), body: { action: 'enroll_confirm', code: totpCode(beg.json.secret, Math.floor(Date.now() / 30000)) } });
  check('a gated employee enrolling Authenticator does not make the browser generally trusted',
    conf.status === 200 && !conf.setCookies.some(c => /isabi_browser_trust=/.test(c)), conf.setCookies);
  const trusted2 = newBrowser();
  trusted2.jar.set('isabi_browser_trust', encodeURIComponent(await signBrowserTrustToken(env)));
  const totpLogin = await api('auth/totp', { browser: trusted2, body: { action: 'login', email: 'gina@isabi.test', code: totpCode(beg.json.secret, Math.floor(Date.now() / 30000) + 1) } });
  check('TOTP sign-in of a gated employee without a grant opens no session', totpLogin.status === 403 && totpLogin.json.employee_device_required &&
    !trusted2.jar.has('isabi_edge_sess'), totpLogin.json);
}

// =========================================================================================================
section('L. Pilot restricted to named employees');
{
  await stepUp('u1');
  const unknown = await setPolicy('Blanca', { enabled: true, approver_user_id: 'u1', pilot_only: true, pilot_user_ids: ['u30', 'nobody'] });
  check('pilot list accepts only existing seat ids', unknown.status === 409 && unknown.json.code === 'unknown_seat');
  const set = await setPolicy('Blanca', { enabled: true, approver_user_id: 'u1', pilot_only: true, pilot_user_ids: ['u30'] });
  check('pilot policy saved', set.status === 200 && set.json.policy.some(p => p.company.key === 'blanca' && p.pilotOnly && p.pilotUserIds.join() === 'u30'));
  const trusted = newBrowser();
  trusted.jar.set('isabi_browser_trust', encodeURIComponent(await signBrowserTrustToken(env)));
  const outsider = await api('auth/login', { browser: trusted, body: { email: 'lina@isabi.test', pin: '7410', method: 'PIN' } });
  check('an employee outside the pilot signs in exactly as before', outsider.status === 200 && !jwtPayload(decodeURIComponent(trusted.jar.get('isabi_edge_sess'))).edg);
  const outsiderNew = await login(newBrowser(), 'u31');
  check('an employee outside the pilot cannot use the approval path', outsiderNew.status === 401 && !outsiderNew.json.ticket);
  const pilotTrusted = await api('auth/login', { browser: trusted, body: { email: 'karim@isabi.test', pin: '9630', method: 'PIN' } });
  check('the pilot employee is gated even on a generally trusted browser', pilotTrusted.status === 403 && pilotTrusted.json.employee_device_required);
  const T = newBrowser();
  await approvedSession(T, 'u30');
  check('pilot employee approved', (await me(T)).authenticated === true);
  await stepUp('u1');
  await setPolicy('Blanca', { enabled: true, approver_user_id: 'u1', pilot_only: true, pilot_user_ids: [] });
  check('removing the employee from the pilot ends the grant session (closed, never wider)', (await me(T)).authenticated === false);
  const back = await api('auth/login', { browser: T, body: { email: 'karim@isabi.test', pin: '9630', method: 'PIN' } });
  check('outside the pilot again, the old grant opens nothing on that browser', back.status === 403 && back.json.browser_trust_required);
}

// =========================================================================================================
section('M. Grants never widen (role, scope, factor, Owner rights, policy, recovery)');
{
  async function freshGrant(id) {
    const T = newBrowser();
    const res = await approvedSession(T, id);
    return { T, res };
  }
  const relogin = (T, id) => api('auth/login', { browser: T, body: { email: seatEmail[id], pin: seatPin[id], method: 'PIN' } });
  const cases = [
    ['role change', "UPDATE users SET role = 'Supervisor' WHERE id = 'u27'", "UPDATE users SET role = 'Entry' WHERE id = 'u27'"],
    ['added company scope', "UPDATE users SET companies = 'WTC, Palms' WHERE id = 'u27'", "UPDATE users SET companies = 'WTC' WHERE id = 'u27'"],
    ['custom permissions', `UPDATE users SET custom_perms = '{"rights":{"manage_users":true}}' WHERE id = 'u27'`, "UPDATE users SET custom_perms = '{}' WHERE id = 'u27'"],
    ['sign-in mode', "UPDATE users SET auth_mode = 'pin_only' WHERE id = 'u27'", "UPDATE users SET auth_mode = 'either' WHERE id = 'u27'"]
  ];
  for (const [label, change, undo] of cases) {
    const { T } = await freshGrant('u27');
    check(`${label}: session valid before`, (await me(T)).authenticated === true);
    d1.db.exec(change);
    const m = await me(T);
    const prot = await api('row_store', { browser: T, method: 'GET' });
    const again = await relogin(T, 'u27');
    check(`${label}: existing session stops, sign-in needs a fresh approval`, m.authenticated === false && prot.status === 401 &&
      again.status === 403 && again.json.employee_device_required, [m.authenticated, prot.status, again.status, again.json]);
    d1.db.exec(undo);
    // Back to exactly the approved scope: the grant admits that scope again (nothing wider), until removed.
    check(`${label}: reverting to the approved scope restores only that scope`, (await me(T)).authenticated === true &&
      (await me(T)).user.role === 'Entry' && (await me(T)).user.companies === 'WTC');
    d1.db.prepare("UPDATE employee_device_grants SET revoked_at_ms = 1, revoke_reason = 'test' WHERE user_id = 'u27' AND revoked_at_ms = 0").run();
    check(`${label}: a removed grant stays removed after the revert`, (await me(T)).authenticated === false);
  }
  // Credential (PIN reset).
  {
    const { T } = await freshGrant('u27');
    d1.db.prepare("UPDATE users SET pin_code = ? WHERE id = 'u27'").run(hashTestPin('1594'));
    const m = await me(T);
    const again = await api('auth/login', { browser: T, body: { email: 'hadi@isabi.test', pin: '1594', method: 'PIN' } });
    check('credential reset: grant stops, new PIN needs a fresh approval', m.authenticated === false && again.status === 403 && again.json.employee_device_required);
    d1.db.prepare("UPDATE users SET pin_code = ? WHERE id = 'u27'").run(hashTestPin('1593'));
    d1.db.prepare("UPDATE employee_device_grants SET revoked_at_ms = 1 WHERE user_id = 'u27' AND revoked_at_ms = 0").run();
  }
  // Employee promoted to Owner.
  {
    const { T } = await freshGrant('u27');
    d1.db.prepare("UPDATE users SET role = 'Full Access (Owner)' WHERE id = 'u27'").run();
    const m = await me(T);
    const again = await relogin(T, 'u27');
    check('promotion to Owner: the employee grant gives no Owner session (needs Owner Authenticator)',
      m.authenticated === false && again.status === 403 && again.json.browser_trust_required && !again.json.token, again.json);
    d1.db.prepare("UPDATE users SET role = 'Entry' WHERE id = 'u27'").run();
    d1.db.prepare("UPDATE employee_device_grants SET revoked_at_ms = 1 WHERE user_id = 'u27' AND revoked_at_ms = 0").run();
  }
  // Approver loses Owner rights.
  {
    const T = newBrowser();
    const r = await requestOn(T, 'u22');
    await approveByPhone('u6', r);
    await edev(T, { action: 'complete' });
    check('BBConstruction grant works', (await me(T)).authenticated === true);
    d1.db.prepare("UPDATE users SET role = 'Supervisor' WHERE id = 'u6'").run();
    check('approver loses Owner rights: grants it approved stop', (await me(T)).authenticated === false);
    d1.db.prepare("UPDATE users SET role = 'Owner' WHERE id = 'u6'").run();
    check('restoring the approver restores the untouched grant', (await me(T)).authenticated === true);
  }
  // Policy disabled.
  {
    const { T } = await freshGrant('u27');
    await stepUp('u1');
    await setPolicy('WTC', { enabled: false, approver_user_id: 'u1' });
    const m = await me(T);
    const again = await relogin(T, 'u27');
    check('policy switched off: grant sessions stop and the grant opens nothing (closed)', m.authenticated === false && again.status === 403 && again.json.browser_trust_required);
    await stepUp('u1');
    await setPolicy('WTC', { enabled: true, approver_user_id: 'u1' });
    check('policy back on: the untouched grant works again', (await me(T)).authenticated === true);
    d1.db.prepare("UPDATE employee_device_grants SET revoked_at_ms = 1 WHERE user_id = 'u27' AND revoked_at_ms = 0").run();
  }
  // Recovered session cannot widen.
  {
    const T = newBrowser();
    const r = await requestOn(T, 'u27');
    await approveByPhone('u1', r);
    const first = await edev(T, { action: 'complete' });
    d1.db.prepare("UPDATE users SET role = 'Supervisor' WHERE id = 'u27'").run();
    const rec = await edev(T, { action: 'complete' });
    check('a lost-answer retry after a role change recovers nothing', first.status === 200 && rec.status === 409 && !rec.json.token && rec.json.code === 'already_completed', rec.json);
    d1.db.prepare("UPDATE users SET role = 'Entry' WHERE id = 'u27'").run();
  }
}

// =========================================================================================================
section('N. Multiple gated companies fail closed');
{
  const T = newBrowser();
  const wrong = await login(T, 'u23', { pin: '0000' });
  const right = await login(T, 'u23');
  check('an employee in two gated companies is refused after the factors pass, with no ticket',
    wrong.status === 401 && right.status === 403 && right.json.code === 'employee_device_multi_company' && !right.json.ticket, right.json);
  // u25: WTC (gated) + Lions Transport (not gated) works; gating Lions afterwards closes it.
  const T2 = newBrowser();
  await approvedSession(T2, 'u25');
  check('one gated company plus an ungated one: the gated approval admits the employee', (await me(T2)).authenticated === true);
  await stepUp('u1');
  await setPolicy('Lions Transport', { enabled: true, approver_user_id: 'u1' });
  const m = await me(T2);
  const again = await api('auth/login', { browser: T2, body: { email: 'fadi@isabi.test', pin: '2580', method: 'PIN' } });
  check('once a second company is gated, the first company approval opens nothing', m.authenticated === false &&
    again.status === 403 && again.json.code === 'employee_device_multi_company', again.json);
  await stepUp('u1');
  await setPolicy('Lions Transport', { enabled: false, approver_user_id: 'u1' });
}

// =========================================================================================================
section('O. Policy read failure fails closed; Owners keep access');
{
  const T = newBrowser();
  await approvedSession(T, 'u29');
  d1.policyReadError = 'D1_ERROR: Network connection lost.';
  const sess = await me(T);
  const emp = await api('auth/login', { browser: T, body: { email: 'jad@isabi.test', pin: '8520', method: 'PIN' } });
  const empWrong = await api('auth/login', { browser: T, body: { email: 'jad@isabi.test', pin: '0000', method: 'PIN' } });
  const trusted = newBrowser();
  trusted.jar.set('isabi_browser_trust', encodeURIComponent(await signBrowserTrustToken(env)));
  const outsider = await api('auth/login', { browser: trusted, body: { email: 'lina@isabi.test', pin: '7410', method: 'PIN' } });
  const owner = await api('auth/login', { browser: trusted, body: { email: 'owner@isabi.test', pin: '4321', method: 'PIN' } });
  check('unreadable policy: grant sessions stop', sess.authenticated === false);
  check('unreadable policy: employee sign-in refused (503) only after the factors pass', emp.status === 503 && emp.json.code === 'employee_policy_unavailable' && empWrong.status === 401, [emp.json, empWrong.status]);
  check('unreadable policy: every employee seat fails closed, even outside any pilot', outsider.status === 503);
  check('unreadable policy: Owner sign-in still works (independent Owner recovery)', owner.status === 200);
  const pg = await api('auth/employee-device', { headers: hdr('u1'), body: { action: 'policy_get' } });
  check('unreadable policy: settings read answers 503, never an empty policy', pg.status === 503);
  d1.policyReadError = '';
  check('policy readable again: the grant session works', (await me(T)).authenticated === true);
}

// =========================================================================================================
section('P. Pause, limits, Owner web removal and rollback');
{
  await stepUp('u1');
  await setPolicy('Palms', { enabled: true, approver_user_id: 'u1' });
  const T = newBrowser();
  await approvedSession(T, 'u33');
  const T2 = newBrowser();
  const open = await requestOn(T2, 'u33');
  await stepUp('u1');
  await setPolicy('Palms', { enabled: true, approver_user_id: 'u1', paused: true });
  check('pausing cancels open requests', reqRow(open.id).status === 'cancelled' && reqRow(open.id).cancel_reason === 'policy_changed');
  const pausedLogin = await login(newBrowser(), 'u33');
  check('while paused: new browsers get no ticket (closed) with a retry hint', pausedLogin.status === 403 && pausedLogin.json.approvals_paused && !pausedLogin.json.ticket);
  check('while paused: existing approved browsers keep working until removed', (await me(T)).authenticated === true);
  // Owner web: devices, preview without step-up, removal needs step-up.
  const devs = await api('auth/employee-device', { headers: hdr('u1'), body: { action: 'devices' } });
  const g = grantsFor('u33').find(x => x.revoked_at_ms === 0);
  d1.db.prepare("DELETE FROM edge_kv_store WHERE doc_key LIKE 'stepup_ok:%'").run();
  const pv = await api('auth/employee-device', { headers: hdr('u1'), body: { action: 'revoke', grant_id: g.id, mode: 'preview' } });
  const noStep = await api('auth/employee-device', { headers: hdr('u1'), body: { action: 'revoke', grant_id: g.id, mode: 'device' } });
  check('Owner web lists devices and previews removal; removing needs step-up', devs.status === 200 && devs.json.employees.some(e => e.employee.id === 'u33') &&
    pv.status === 200 && pv.json.preview.account.email === 'nour@isabi.test' && noStep.status === 403 && noStep.json.step_up_required);
  const empTries = await api('auth/employee-device', { browser: T, body: { action: 'revoke', grant_id: g.id, mode: 'device' } });
  check('the employee cannot use Owner actions', empTries.status === 403);
  // Rollback for the company.
  await stepUp('u1');
  const auditBefore = d1.db.prepare('SELECT COUNT(*) AS n FROM employee_device_audit').get().n;
  const rb = await api('auth/employee-device', { headers: hdr('u1'), body: { action: 'revoke_all', company: 'Palms' } });
  check('rollback revokes every grant and session of the company, keeps approvals paused and the audit',
    rb.status === 200 && rb.json.paused && rb.json.grantsRevoked >= 1 && (await me(T)).authenticated === false &&
    grantsFor('u33').every(x => x.revoked_at_ms > 0) && d1.db.prepare('SELECT COUNT(*) AS n FROM employee_device_audit').get().n > auditBefore, rb.json);
  const closed = await login(newBrowser(), 'u33');
  check('after rollback employee access needing approval stays closed', closed.status === 403 && !closed.json.ticket);
  // Too many open requests across browsers.
  const opened = [];
  for (let i = 0; i < 3; i += 1) opened.push(await requestOn(newBrowser(), 'u32'));
  const l = await login(newBrowser(), 'u32');
  const noCookie = await edev(newBrowser(), { action: 'start', ticket: l.json.ticket });
  check('a browser that keeps no cookie cannot start (the request needs its key)', noCookie.status === 400 && noCookie.json.code === 'browser_cookie_required');
  const T4 = newBrowser();
  const l4 = await login(T4, 'u32');
  const fourth = await edev(T4, { action: 'start', ticket: l4.json.ticket });
  check('at most three open requests per employee across browsers', opened.length === 3 && fourth.status === 429 && fourth.json.code === 'too_many_open', fourth.json);
}

// =========================================================================================================
section('R. Completion user shape and account switch');
{
  // Same validated custom_perms as a personal sign-in; PIN, face samples and thumbnails never sent.
  const T = newBrowser();
  const r = await requestOn(T, 'u34');
  await approveByPhone('u1', r);
  const done = await edev(T, { action: 'complete' });
  const rec = await edev(T, { action: 'complete' });
  const personal = await api('auth/login', { browser: T, body: { email: 'fixture34@isabi.test', pin: '4682', method: 'PIN' } });
  const pinHash = d1.db.prepare("SELECT pin_code FROM users WHERE id = 'u34'").get().pin_code;
  const clean = res => {
    const u = res.json.user || {};
    const text = JSON.stringify(res.json);
    return !('pin_code' in u) && !('pin_hash' in u) && !('face_samples' in u) && !('face_thumbs' in u) && u.face_redacted === true &&
      !text.includes(pinHash) && !text.includes('U34THUMBMARKER') && !text.includes('0.85');
  };
  check('completion keeps validated custom_perms like a personal sign-in',
    done.status === 200 && JSON.stringify(done.json.user.custom_perms) === JSON.stringify(U34_PERMS) &&
    JSON.stringify(done.json.user.custom_perms) === JSON.stringify(personal.json.user.custom_perms), [done.json.user && done.json.user.custom_perms, personal.json.user && personal.json.user.custom_perms]);
  check('completion never sends the PIN, face samples or face thumbnails', clean(done), done.json.user);
  check('recovery keeps the same custom_perms and the same redaction', rec.status === 200 && rec.json.recovered === true &&
    JSON.stringify(rec.json.user.custom_perms) === JSON.stringify(U34_PERMS) && clean(rec), rec.json.user);
  const emptyPerms = await (async () => {
    const T0 = newBrowser();
    const r0 = await requestOn(T0, 'u36');
    await approveByPhone('u1', r0);
    const d0 = await edev(T0, { action: 'complete' });
    await api('auth/logout', { browser: T0 });
    return d0;
  })();
  check('an empty custom_perms is validated to null as on personal sign-in', emptyPerms.status === 200 && emptyPerms.json.user.custom_perms === null);

  // Account switch: Pia is signed in on TS; Qais completes there. Only Pia's session on TS ends.
  const TS = newBrowser();
  await approvedSession(TS, 'u35');
  const piaSid = jwtPayload(decodeURIComponent(TS.jar.get('isabi_edge_sess'))).sid;
  d1.db.prepare('INSERT OR REPLACE INTO edge_kv_store (doc_key, payload_json, updated_at, updated_by, rev) VALUES (?,?,?,?,1)')
    .run(`stepup_ok:${piaSid}`, JSON.stringify({ userId: 'u35', verifiedAtMs: Date.now(), method: 'PIN' }), new Date().toISOString(), 'u35');
  const sessionsBefore = d1.db.prepare('SELECT id FROM auth_sessions').all().map(x => x.id);
  const rq = await requestOn(TS, 'u36');
  await approveByPhone('u1', rq);
  const sw = await edev(TS, { action: 'complete' });
  const sessionsAfter = d1.db.prepare('SELECT id FROM auth_sessions').all().map(x => x.id);
  const removed = sessionsBefore.filter(id => !sessionsAfter.includes(id));
  const added = sessionsAfter.filter(id => !sessionsBefore.includes(id));
  check('employee completion replaces the session this browser presented',
    sw.status === 200 && removed.length === 1 && removed[0] === piaSid && added.length === 1 && added[0] === sw.json.session_id, { removed, added });
  check('its step-up receipt and grant-session link go too; the earlier employee keeps the grant and other sessions',
    !d1.db.prepare('SELECT 1 FROM edge_kv_store WHERE doc_key = ?').get(`stepup_ok:${piaSid}`) &&
    !d1.db.prepare('SELECT 1 FROM employee_device_sessions WHERE session_id = ?').get(piaSid) &&
    grantsFor('u35').some(g => g.revoked_at_ms === 0) && d1.db.prepare("SELECT 1 FROM auth_sessions WHERE id = 'sess-u35-hdr'").get() &&
    d1.db.prepare("SELECT 1 FROM auth_sessions WHERE id = 'sess-u1-hdr'").get());
  check('the browser now resumes the new employee', (await me(TS)).user.id === 'u36');
  // Retry from the browser that already holds the recovered session: kept.
  const again = await edev(TS, { action: 'complete' });
  check('recovery never deletes the session it recovers', again.status === 200 && again.json.recovered === true &&
    again.json.session_id === sw.json.session_id && d1.db.prepare('SELECT 1 FROM auth_sessions WHERE id = ?').get(sw.json.session_id) &&
    (await me(TS)).user.id === 'u36');
  // Pia signs back in on TS through her grant: her own sign-in replaces Qais's session there, nothing else.
  const piaBack = await api('auth/login', { browser: TS, body: { email: 'pia@isabi.test', pin: '5791', method: 'PIN' } });
  check('the earlier employee signs back in with her own grant', piaBack.status === 200 && (await me(TS)).user.id === 'u35' &&
    !d1.db.prepare('SELECT 1 FROM auth_sessions WHERE id = ?').get(sw.json.session_id));

  // Lost answer: the first completion replaced the caller session, the answer never arrived (old cookie kept).
  const TL = newBrowser();
  await approvedSession(TL, 'u35');
  const piaSid2 = jwtPayload(decodeURIComponent(TL.jar.get('isabi_edge_sess'))).sid;
  const rl = await requestOn(TL, 'u37');
  await approveByPhone('u1', rl);
  const jarBefore = new Map(TL.jar);
  const first = await edev(TL, { action: 'complete' });
  TL.jar = jarBefore;
  const retry = await edev(TL, { action: 'complete' });
  check('after a lost answer the retry recovers the same session; the replaced one stays gone',
    first.status === 200 && retry.status === 200 && retry.json.recovered === true && retry.json.session_id === first.json.session_id &&
    !d1.db.prepare('SELECT 1 FROM auth_sessions WHERE id = ?').get(piaSid2) &&
    d1.db.prepare('SELECT 1 FROM auth_sessions WHERE id = ?').get(first.json.session_id) && (await me(TL)).user.id === 'u37');

  // A completion that loses its claim keeps the caller signed in.
  const rd = await requestOn(TL, 'u38');
  await approveByPhone('u1', rd);
  const ranaSid = jwtPayload(decodeURIComponent(TL.jar.get('isabi_edge_sess'))).sid;
  d1.beforeClaim = () => d1.db.prepare("UPDATE employee_device_requests SET status = 'denied' WHERE id = ?").run(rd.id);
  const lost = await edev(TL, { action: 'complete' });
  check('a completion that loses its claim leaves the browser session alone', lost.status === 403 &&
    d1.db.prepare('SELECT 1 FROM auth_sessions WHERE id = ?').get(ranaSid) && (await me(TL)).user.id === 'u37');
}

// =========================================================================================================
section('S. Recovery closes for good after a later sign-in on the same browser');
{
  const sessionRow = sid => d1.db.prepare('SELECT 1 AS ok FROM auth_sessions WHERE id = ?').get(sid);
  const closedAt = id => Number(reqRow(id).recovery_closed_at_ms || 0);
  const noSession = res => res.status === 409 && res.json.code === 'already_completed' && !res.json.token &&
    !res.json.user && !res.json.session_id && !res.setCookies.some(c => /^isabi_edge_sess=/.test(c));

  // First completion on a shared tablet, then the immediate retry still recovers it.
  const TA = newBrowser();
  const TB = newBrowser();
  const ra = await requestOn(TA, 'u40');
  await approveByPhone('u1', ra);
  const umaA = await edev(TA, { action: 'complete' });
  const umaAgain = await edev(TA, { action: 'complete', id: ra.id });
  check('immediate same-request recovery still works', umaA.status === 200 && umaAgain.status === 200 && umaAgain.json.recovered === true &&
    umaAgain.json.session_id === umaA.json.session_id && closedAt(ra.id) === 0);
  // Fixture40 also completes on another browser: it must not be affected by what happens on TA.
  const rb = await requestOn(TB, 'u40');
  await approveByPhone('u1', rb);
  const umaB = await edev(TB, { action: 'complete' });

  // The first session cookie is missing when the second employee completes on the same tablet.
  TA.jar.delete('isabi_edge_sess');
  const rv = await requestOn(TA, 'u41');
  await approveByPhone('u1', rv);
  const vera = await edev(TA, { action: 'complete' });
  check('second completion works with the first session cookie missing (nothing to replace)',
    vera.status === 200 && vera.json.user.id === 'u41' && sessionRow(umaA.json.session_id));
  const replayFixture40 = await edev(TA, { action: 'complete', id: ra.id });
  check('replaying the first request id after the switch returns no session', noSession(replayUma) && closedAt(ra.id) > 0 &&
    (await me(TA)).user.id === 'u41', replayUma.json);
  const veraAgain = await edev(TA, { action: 'complete', id: rv.id });
  check('the newest completion on that browser is still recoverable right away', veraAgain.status === 200 && veraAgain.json.recovered === true &&
    veraAgain.json.session_id === vera.json.session_id && closedAt(rv.id) === 0);
  const umaOtherBrowser = await edev(TB, { action: 'complete', id: rb.id });
  check('other browsers and grants are unchanged', umaOtherBrowser.status === 200 && umaOtherBrowser.json.recovered === true &&
    umaOtherBrowser.json.session_id === umaB.json.session_id && closedAt(rb.id) === 0 &&
    grantsFor('u40').filter(g => g.revoked_at_ms === 0).length === 2 && grantsFor('u41').filter(g => g.revoked_at_ms === 0).length === 1);
  const stillClosed = await edev(TA, { action: 'complete', id: ra.id });
  check('closed recovery stays closed on later retries', noSession(stillClosed));

  // Ordinary PIN sign-in through a grant, first session cookie missing.
  const TC = newBrowser();
  await approvedSession(TC, 'u43');
  const rc = await requestOn(TC, 'u42');
  await approveByPhone('u1', rc);
  await edev(TC, { action: 'complete' });
  TC.jar.delete('isabi_edge_sess');
  const xena = await api('auth/login', { browser: TC, body: { email: 'fixture43@isabi.test', pin: '4532', method: 'PIN' } });
  const replayPin = await edev(TC, { action: 'complete', id: rc.id });
  check('PIN sign-in by another employee closes recovery of the earlier completion', xena.status === 200 && noSession(replayPin) &&
    closedAt(rc.id) > 0 && (await me(TC)).user.id === 'u43', replayPin.json);

  // Authenticator code sign-in (TOTP), first session cookie missing.
  const TD = newBrowser();
  const rd = await requestOn(TD, 'u44');
  await approveByPhone('u1', rd);
  await edev(TD, { action: 'complete' });
  TD.jar.delete('isabi_edge_sess');
  const proof = await api('auth/login', { browser: TD, body: { device_step: 'verify', email: 'owner@isabi.test', pin: '4321', method: 'PIN' } });
  check('Authenticator device check alone closes nothing (no session issued)', Boolean(proof.json.device_proof) && closedAt(rd.id) === 0);
  const totp = await api('auth/totp', { browser: TD, body: { action: 'login', email: 'owner@isabi.test', code: totpCode(owners.u1.secret, Math.floor(Date.now() / 30000)), device_proof: proof.json.device_proof } });
  const replayTotp = await edev(TD, { action: 'complete', id: rd.id });
  check('TOTP sign-in closes recovery of the earlier completion', totp.status === 200 && noSession(replayTotp) && closedAt(rd.id) > 0 &&
    (await me(TD)).user.id === 'u1', [totp.status, totp.json.error, replayTotp.json]);

  // Passkey sign-in on a generally trusted office browser, first session cookie missing.
  const TE = newBrowser();
  const re = await requestOn(TE, 'u45');
  await approveByPhone('u1', re);
  await edev(TE, { action: 'complete' });
  TE.jar.delete('isabi_edge_sess');
  TE.jar.set('isabi_browser_trust', encodeURIComponent(await signBrowserTrustToken(env)));
  const opts = await api('auth/passkeys', { browser: TE, body: { action: 'auth_options', purpose: 'login' } });
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const credId = b64u(crypto.randomBytes(16));
  d1.db.prepare('INSERT INTO user_passkeys (id, user_id, credential_id, public_key_spki, alg, sign_count, created_at) VALUES (?,?,?,?,?,?,?)')
    .run('pk_edev_owner', 'u1', credId, b64u(publicKey.export({ type: 'spki', format: 'der' })), -7, 0, new Date().toISOString());
  const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: opts.json.options.challenge, origin: 'https://isabisystems.com', crossOrigin: false }));
  const authData = Buffer.concat([crypto.createHash('sha256').update('isabisystems.com').digest(), Buffer.from([0x05, 0, 0, 0, 1])]);
  const sig = crypto.sign('sha256', Buffer.concat([authData, crypto.createHash('sha256').update(clientData).digest()]), privateKey);
  const pk = await api('auth/passkeys', { browser: TE, body: {
    action: 'auth_verify', purpose: 'login', challengeId: opts.json.challengeId, email: 'owner@isabi.test',
    credential: { id: credId, rawId: credId, type: 'public-key', response: { clientDataJSON: b64u(clientData), authenticatorData: b64u(authData), signature: b64u(sig), userHandle: b64u(Buffer.from('u1')) } }
  } });
  const replayPk = await edev(TE, { action: 'complete', id: re.id });
  check('passkey sign-in closes recovery of the earlier completion', pk.status === 200 && noSession(replayPk) && closedAt(re.id) > 0 &&
    (await me(TE)).user.id === 'u1', [pk.status, pk.json.error, replayPk.json]);

  // If the close cannot be recorded, the sign-in is refused (fail closed); a browser without a key is unaffected.
  TA.jar.delete('isabi_edge_sess');
  d1.recoveryCloseError = 'D1_ERROR: Network connection lost.';
  const blocked = await api('auth/login', { browser: TA, body: { email: 'fixture41@isabi.test', pin: '2310', method: 'PIN' } });
  const plainOwner = newBrowser();
  plainOwner.jar.set('isabi_browser_trust', encodeURIComponent(await signBrowserTrustToken(env)));
  const ownerOk = await api('auth/login', { browser: plainOwner, body: { email: 'owner@isabi.test', pin: '4321', method: 'PIN' } });
  d1.recoveryCloseError = '';
  check('an unrecorded close refuses the sign-in; Owner sign-in elsewhere is unaffected', blocked.status === 503 && blocked.json.code === 'sign_in_unavailable' &&
    !blocked.setCookies.some(c => /^isabi_edge_sess=/.test(c)) && closedAt(rv.id) === 0 && ownerOk.status === 200, blocked.json);
  const veraBack = await api('auth/login', { browser: TA, body: { email: 'fixture41@isabi.test', pin: '2310', method: 'PIN' } });
  check('once recorded, that sign-in succeeds and closes the remaining completion', veraBack.status === 200 && closedAt(rv.id) > 0 &&
    noSession(await edev(TA, { action: 'complete', id: rv.id })));
}

// =========================================================================================================
section('Q. Router and body guards');
{
  const get = await api('auth/employee-device', { method: 'GET' });
  check('GET is refused', get.status === 405);
  const demo = await api('auth/employee-device', { headers: { 'X-ISABI-Demo': '1', 'Sec-Fetch-Site': 'same-origin' }, body: { action: 'status' } });
  check('demo header is refused', demo.status === 403);
  const unknown = await api('auth/employee-device', { headers: { 'Sec-Fetch-Site': 'same-origin' }, body: { action: 'grant_myself' } });
  check('unknown actions are refused', unknown.status === 400);
  const forged = await api('auth/me', { headers: { 'X-ISABI-Session': await signEdgeSession({ sid: 'sess-u20-hdr', sub: 'u20', email: 'amal@isabi.test', role: 'Entry', companies: 'WTC', edg: 'edg_' + 'a'.repeat(32) }, env) }, method: 'GET' });
  check('a session naming a grant that does not exist is refused', forged.json.authenticated === false);
}

globalThis.fetch = origFetch;
console.log(`\nverify_employee_device_edge: ${passed}/${passed + failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
