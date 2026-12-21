// Ask ISABI investigations: owner spending policy, versioned rate card and the reservation ledger (D1 / SQLite).
// Schema: migrations/0001_schema.sql section "-- Ask ISABI investigation accounting." (proposal: build/ask_budget.sql).
//
// Nothing here logs. The ledger keeps HMAC keys, enums, token counts, micros and timing: never a prompt, model text,
// record amount, label, name or a plaintext seat, company or request id.
//
// OWNER POLICY (env). Paid routes stay closed unless every part below is present and valid.
//   ISABI_ASK_PAID_OFF   '1' | 'true' | 'on' closes every paid route at once (wins over the policy).
//   ISABI_ASK_POLICY     JSON (string or object), v1, unknown keys rejected:
//     { "v": 1, "enabled": false, "provider": "gemini", "dataPolicy": "paid_no_training", "sharedKey": false,
//       "models": ["gemini-2.5-flash-lite"], "escalateModel": "",
//       "rateCard": { "version": "<billing evidence date>", "currency": "USD",
//         "models": { "gemini-2.5-flash-lite": { "inMicrosPerMTok": <from billing>, "outMicrosPerMTok": <from billing> } } },
//       "caps": { "requestMicros": 0, "dayMicros": 0, "monthMicros": 0, "companyDayMicros": 0, "companyMonthMicros": 0,
//         "seatDayMicros": 0, "seatMonthMicros": 0, "companies": { "wtc": { "dayMicros": 0, "monthMicros": 0 } } },
//       "bounds": { "maxInputTokens": 1024, "maxOutputTokens": 32, "maxAttempts": 1, "timeoutMs": 8000, "staleMs": 600000 },
//       "alertPct": 80 }
//     Rates are integer micros per 1M tokens. Only models with bounded output and thinking are eligible (see
//     ask_provider_gemini.js); thinking is pinned to 0 and any reported thinking is priced at the output rate.
//     currency must be "USD": every rate, cap and remaining allowance is USD micros.
//     Every cap is integer micros; a missing cap is 0 (closed). caps.companies overrides the company day/month cap for
//     one canonical company, so a pilot is "company caps 0, one company override". Company keys are normalized to
//     lowercase ('WTC' = 'wtc'); two keys that normalize alike make the policy invalid.
//   ISABI_ASK_GEMINI_KEY  provider key for this route only (or, with "sharedKey": true, GEMINI_API_KEY / ISABI_GEMINI_KEY;
//                         the daily compare then treats provider totals as covering other workloads too).
//   ISABI_ASK_LEDGER_KEY  HMAC key (>= 32 chars) for seat, company and request keys in the ledger.

export const ASK_POLICY_VERSION = 1;
export const ASK_DATA_POLICIES = Object.freeze(['paid_no_training']);
export const ASK_PROVIDERS = Object.freeze(['gemini']);
// Every rate, cap, reservation, remaining allowance and compare is USD micros; the UI labels remaining as USD.
export const ASK_CURRENCY = 'USD';

export const ASK_POLICY_TEMPLATE = Object.freeze({
  v: 1,
  enabled: false,
  provider: 'gemini',
  dataPolicy: 'paid_no_training',
  sharedKey: false,
  models: ['gemini-2.5-flash-lite'],
  escalateModel: '',
  rateCard: { version: 'set-from-billing-evidence', currency: 'USD', models: {} },
  caps: {
    requestMicros: 0, dayMicros: 0, monthMicros: 0,
    companyDayMicros: 0, companyMonthMicros: 0, seatDayMicros: 0, seatMonthMicros: 0, companies: {}
  },
  bounds: { maxInputTokens: 1024, maxOutputTokens: 32, maxAttempts: 1, timeoutMs: 8000, staleMs: 600000 },
  alertPct: 80
});

const MAX_MICROS = 1e12;
const MAX_RATE = 1e9;
const MAX_TOKENS = 1e7;
const POLICY_KEYS = new Set(['v', 'enabled', 'provider', 'dataPolicy', 'sharedKey', 'models', 'escalateModel',
  'rateCard', 'caps', 'bounds', 'alertPct']);
const RATE_CARD_KEYS = new Set(['version', 'currency', 'models']);
const RATE_KEYS = new Set(['inMicrosPerMTok', 'outMicrosPerMTok']);
export const ASK_CAP_KEYS = Object.freeze(['requestMicros', 'dayMicros', 'monthMicros', 'companyDayMicros',
  'companyMonthMicros', 'seatDayMicros', 'seatMonthMicros']);
const CAPS_KEYS = new Set([...ASK_CAP_KEYS, 'companies']);
const COMPANY_CAP_KEYS = new Set(['dayMicros', 'monthMicros']);
const BOUND_LIMITS = {
  maxInputTokens: [64, 8192, 1024],
  maxOutputTokens: [8, 4096, 32],
  maxAttempts: [1, 3, 1],
  timeoutMs: [50, 15000, 8000],
  staleMs: [60000, 86400000, 600000]
};
const MODEL_RE = /^[a-z0-9][a-z0-9.-]{2,63}$/;
const VERSION_RE = /^[A-Za-z0-9._:-]{1,40}$/;
const DAY_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

function isInt(n, lo, hi) {
  return Number.isSafeInteger(n) && n >= lo && n <= hi;
}
function plain(o) {
  return Boolean(o) && typeof o === 'object' && !Array.isArray(o);
}
function onlyKeys(o, allowed) {
  return Object.keys(o).every(k => allowed.has(k));
}
export function isCleanLabel(s, max) {
  return typeof s === 'string' && s.length >= 1 && s.length <= max && !/[\u0000-\u001f\u007f]/.test(s) && s.trim() === s;
}

// Canonical company key: P passes the lowercase canonical name (e.g. 'wtc'). Policy keys and ledger keys use the same
// form, so 'WTC' and 'wtc' are one company. Returns '' for anything that is not a clean label.
export function normalizeAskCompany(name) {
  if (typeof name !== 'string') return '';
  const key = name.trim().toLowerCase();
  return isCleanLabel(key, 80) ? key : '';
}

export function isAskPaidOff(env) {
  return /^(1|true|on|yes)$/i.test(String((env && env.ISABI_ASK_PAID_OFF) || '').trim());
}

// Parses the owner policy. Returns { ok: true, policy } or { ok: false, reason } with a reason code.
export function parseAskPolicy(env) {
  if (isAskPaidOff(env)) return { ok: false, reason: 'disabled' };
  const raw = env ? env.ISABI_ASK_POLICY : undefined;
  if (raw == null || raw === '') return { ok: false, reason: 'disabled' };
  let p = raw;
  if (typeof raw === 'string') {
    try {
      p = JSON.parse(raw);
    } catch {
      return { ok: false, reason: 'config_invalid' };
    }
  }
  const bad = { ok: false, reason: 'config_invalid' };
  if (!plain(p) || p.v !== ASK_POLICY_VERSION || !onlyKeys(p, POLICY_KEYS)) return bad;
  if (p.enabled !== true) return { ok: false, reason: 'disabled' };
  if (!ASK_PROVIDERS.includes(p.provider)) return bad;
  if (p.sharedKey !== undefined && typeof p.sharedKey !== 'boolean') return bad;

  if (!Array.isArray(p.models) || p.models.length < 1 || p.models.length > 8 ||
      !p.models.every(m => typeof m === 'string' && MODEL_RE.test(m))) return bad;
  const escalateModel = p.escalateModel === undefined ? '' : p.escalateModel;
  if (typeof escalateModel !== 'string' || (escalateModel && !MODEL_RE.test(escalateModel))) return bad;

  const rc = p.rateCard;
  if (!plain(rc) || !onlyKeys(rc, RATE_CARD_KEYS) || !VERSION_RE.test(String(rc.version || '')) ||
      rc.currency !== ASK_CURRENCY || !plain(rc.models)) return bad;
  const rates = new Map();
  for (const [model, r] of Object.entries(rc.models)) {
    if (!MODEL_RE.test(model) || !plain(r) || !onlyKeys(r, RATE_KEYS)) return bad;
    if (!isInt(r.inMicrosPerMTok, 1, MAX_RATE) || !isInt(r.outMicrosPerMTok, 1, MAX_RATE)) return bad;
    // Thinking is pinned to 0 by the request (thinkingBudget 0), so the reservation allows none; any reported thinking
    // is priced at the output rate and flagged. There is deliberately no configurable thinking allowance.
    rates.set(model, Object.freeze({ inRate: r.inMicrosPerMTok, outRate: r.outMicrosPerMTok, thinkRate: r.outMicrosPerMTok, maxThinkTokens: 0 }));
  }

  const c = p.caps;
  if (!plain(c) || !onlyKeys(c, CAPS_KEYS)) return bad;
  const caps = {};
  for (const k of ASK_CAP_KEYS) {
    const v = c[k] === undefined ? 0 : c[k];
    if (!isInt(v, 0, MAX_MICROS)) return bad;
    caps[k] = v;
  }
  const companies = new Map();
  if (c.companies !== undefined) {
    if (!plain(c.companies)) return bad;
    for (const [name, o] of Object.entries(c.companies)) {
      const key = normalizeAskCompany(name);
      if (!key || companies.has(key) || !plain(o) || !onlyKeys(o, COMPANY_CAP_KEYS)) return bad;
      if (o.dayMicros !== undefined && !isInt(o.dayMicros, 0, MAX_MICROS)) return bad;
      if (o.monthMicros !== undefined && !isInt(o.monthMicros, 0, MAX_MICROS)) return bad;
      companies.set(key, Object.freeze({ dayMicros: o.dayMicros, monthMicros: o.monthMicros }));
    }
  }

  const b = p.bounds === undefined ? {} : p.bounds;
  if (!plain(b) || !onlyKeys(b, new Set(Object.keys(BOUND_LIMITS)))) return bad;
  const bounds = {};
  for (const [k, [lo, hi, dflt]] of Object.entries(BOUND_LIMITS)) {
    const v = b[k] === undefined ? dflt : b[k];
    if (!isInt(v, lo, hi)) return bad;
    bounds[k] = v;
  }
  const alertPct = p.alertPct === undefined ? 80 : p.alertPct;
  if (!isInt(alertPct, 1, 100)) return bad;

  if (!ASK_DATA_POLICIES.includes(p.dataPolicy)) return { ok: false, reason: 'policy_unverified' };
  if (caps.requestMicros <= 0 || caps.dayMicros <= 0 || caps.monthMicros <= 0) return { ok: false, reason: 'not_funded' };

  return {
    ok: true,
    policy: Object.freeze({
      provider: p.provider,
      sharedKey: p.sharedKey === true,
      models: Object.freeze([...new Set(p.models)]),
      escalateModel,
      rateVersion: rc.version,
      currency: rc.currency,
      rates,
      caps: Object.freeze(caps),
      companies,
      bounds: Object.freeze(bounds),
      alertPct
    })
  };
}

// The ceilings that apply to one company (its override replaces only the company day/month caps).
export function capsForCompany(policy, company) {
  const o = policy.companies.get(normalizeAskCompany(company));
  return {
    ...policy.caps,
    companyDayMicros: o && o.dayMicros !== undefined ? o.dayMicros : policy.caps.companyDayMicros,
    companyMonthMicros: o && o.monthMicros !== undefined ? o.monthMicros : policy.caps.companyMonthMicros
  };
}

// ceil(tokens * microsPerMTok / 1e6) in exact integer arithmetic.
export function tokenCostMicros(tokens, microsPerMTok) {
  if (!isInt(tokens, 0, MAX_TOKENS) || !isInt(microsPerMTok, 0, MAX_RATE)) throw new RangeError('ask cost input out of range');
  return Number((BigInt(tokens) * BigInt(microsPerMTok) + 999999n) / 1000000n);
}

// Priced per component and rounded up per component, so any usage within the bounds costs <= the worst case.
// The worst case allows no thinking: eligible models are sent thinkingBudget 0.
export function attemptCostMicros(rate, { inTokens, outTokens, thinkTokens = 0 }) {
  return tokenCostMicros(inTokens, rate.inRate) + tokenCostMicros(outTokens, rate.outRate) +
    tokenCostMicros(thinkTokens, rate.thinkRate);
}

export function worstCaseMicros(rate, { maxInTokens, maxOutTokens }) {
  return attemptCostMicros(rate, { inTokens: maxInTokens, outTokens: maxOutTokens, thinkTokens: 0 });
}

export function dayKeyOf(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}
export function monthKeyOf(ms) {
  return new Date(ms).toISOString().slice(0, 7);
}

const hmacKeys = new Map();
async function hmacKeyFor(secret) {
  let k = hmacKeys.get(secret);
  if (!k) {
    k = crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    hmacKeys.set(secret, k);
    if (hmacKeys.size > 8) hmacKeys.delete(hmacKeys.keys().next().value);
  }
  return k;
}

export function askLedgerSecret(env) {
  const s = String((env && env.ISABI_ASK_LEDGER_KEY) || '');
  return s.length >= 32 ? s : '';
}

// 32 hex chars of HMAC-SHA256(secret, JSON [kind, ...parts]). Ops can derive a company key the same way to look it up.
export async function askLedgerKey(secret, kind, ...parts) {
  const sig = await crypto.subtle.sign('HMAC', await hmacKeyFor(secret), new TextEncoder().encode(JSON.stringify([kind, ...parts])));
  return [...new Uint8Array(sig).slice(0, 16)].map(x => x.toString(16).padStart(2, '0')).join('');
}

// ---- Requests: one row per (seat, requestId). Duplicate delivery never dispatches twice. ----

export async function claimAskRequest(db, { requestKey, paramsKey, seatKey, companyKey, metric, nowIso }) {
  const row = await db.prepare(
    `INSERT INTO ask_budget_requests (request_key, params_key, seat_key, company_key, metric, state, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, 'pending', ?6)
     ON CONFLICT(request_key) DO NOTHING
     RETURNING request_key`
  ).bind(requestKey, paramsKey, seatKey, companyKey, metric, nowIso).first();
  if (row) return { claimed: true };
  const prior = await db.prepare(
    'SELECT params_key, state, route, reason, tip FROM ask_budget_requests WHERE request_key = ?1'
  ).bind(requestKey).first();
  return { claimed: false, prior: prior || null };
}

export async function finishAskRequest(db, { requestKey, route, reason, tip, nowIso }) {
  await db.prepare(
    `UPDATE ask_budget_requests SET state = 'done', route = ?2, reason = ?3, tip = ?4, finished_at = ?5
     WHERE request_key = ?1 AND state = 'pending'`
  ).bind(requestKey, route, reason, tip || '', nowIso).run();
}

// ---- Ledger ----

// One aggregate row over the reservation month: request, day, month, company and seat usage.
const USAGE_SELECT = `SELECT
    (SELECT COUNT(*) FROM ask_budget_ledger WHERE request_key = ?1) AS req_n,
    (SELECT COALESCE(SUM(charge_micros), 0) FROM ask_budget_ledger WHERE request_key = ?1) AS req_used,
    COALESCE(SUM(CASE WHEN day_key = ?4 THEN charge_micros END), 0) AS day_used,
    COALESCE(SUM(charge_micros), 0) AS month_used,
    COALESCE(SUM(CASE WHEN company_key = ?3 AND day_key = ?4 THEN charge_micros END), 0) AS co_day,
    COALESCE(SUM(CASE WHEN company_key = ?3 THEN charge_micros END), 0) AS co_month,
    COALESCE(SUM(CASE WHEN seat_key = ?2 AND day_key = ?4 THEN charge_micros END), 0) AS seat_day,
    COALESCE(SUM(CASE WHEN seat_key = ?2 THEN charge_micros END), 0) AS seat_month
  FROM ask_budget_ledger WHERE month_key = ?5`;

// Parameters ?1..?5 of USAGE_SELECT are shared with RESERVE_SQL.
const RESERVE_SQL = `INSERT INTO ask_budget_ledger (attempt_id, request_key, seat_key, company_key, provider, model, step, kind,
    day_key, month_key, rate_version, currency, in_rate, out_rate, think_rate, max_in_tokens, max_out_tokens,
    max_think_tokens, reserved_micros, state, charge_micros, reserved_at)
  SELECT ?6, ?1, ?2, ?3, ?7, ?8, u.req_n + 1, ?9, ?4, ?5, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, 'reserved', ?18, ?19
  FROM (${USAGE_SELECT}) AS u
  WHERE u.req_n < ?20 AND u.req_used + ?18 <= ?21 AND u.month_used + ?18 <= ?22 AND u.day_used + ?18 <= ?23
    AND u.co_month + ?18 <= ?24 AND u.co_day + ?18 <= ?25 AND u.seat_month + ?18 <= ?26 AND u.seat_day + ?18 <= ?27
  RETURNING attempt_id, step`;

function usageNumbers(row) {
  const n = k => Number((row && row[k]) || 0);
  return {
    reqN: n('req_n'), reqUsed: n('req_used'), dayUsed: n('day_used'), monthUsed: n('month_used'),
    companyDayUsed: n('co_day'), companyMonthUsed: n('co_month'), seatDayUsed: n('seat_day'), seatMonthUsed: n('seat_month')
  };
}

export async function readAskUsage(db, { requestKey = '', seatKey, companyKey, nowMs }) {
  const row = await db.prepare(USAGE_SELECT)
    .bind(requestKey, seatKey, companyKey, dayKeyOf(nowMs), monthKeyOf(nowMs)).first();
  return usageNumbers(row);
}

// The first ceiling the next cost would cross, in reporting order; '' when it fits.
export function blockingReason(u, caps, cost, maxAttempts) {
  if (u.reqN >= maxAttempts || u.reqUsed + cost > caps.requestMicros) return 'request_cap';
  if (u.monthUsed + cost > caps.monthMicros) return 'monthly_cap';
  if (u.dayUsed + cost > caps.dayMicros) return 'daily_cap';
  if (u.companyMonthUsed + cost > caps.companyMonthMicros || u.companyDayUsed + cost > caps.companyDayMicros) return 'company_cap';
  if (u.seatMonthUsed + cost > caps.seatMonthMicros || u.seatDayUsed + cost > caps.seatDayMicros) return 'seat_cap';
  return '';
}

// Smallest headroom across the day, month, company and seat ceilings (the per-request cap is not an allowance).
export function remainingMicrosOf(u, caps) {
  return Math.max(0, Math.min(
    caps.dayMicros - u.dayUsed, caps.monthMicros - u.monthUsed,
    caps.companyDayMicros - u.companyDayUsed, caps.companyMonthMicros - u.companyMonthUsed,
    caps.seatDayMicros - u.seatDayUsed, caps.seatMonthMicros - u.seatMonthUsed
  ));
}

export function crossesAlert(u, caps, alertPct) {
  const pairs = [
    [u.dayUsed, caps.dayMicros], [u.monthUsed, caps.monthMicros],
    [u.companyDayUsed, caps.companyDayMicros], [u.companyMonthUsed, caps.companyMonthMicros],
    [u.seatDayUsed, caps.seatDayMicros], [u.seatMonthUsed, caps.seatMonthMicros]
  ];
  return pairs.some(([used, cap]) => cap > 0 && used * 100 >= cap * alertPct);
}

// Atomically reserves the worst-case cost of one dispatch under a unique attempt id.
// Returns { ok: true, attemptId, step } or { ok: false, reason }.
export async function reserveAskAttempt(db, a) {
  const cost = a.reservedMicros;
  if (!isInt(cost, 1, MAX_MICROS)) return { ok: false, reason: 'price_missing' };
  const dayKey = dayKeyOf(a.nowMs);
  const monthKey = monthKeyOf(a.nowMs);
  const c = a.caps;
  for (let tries = 0; tries < 2; tries++) {
    const row = await db.prepare(RESERVE_SQL).bind(
      a.requestKey, a.seatKey, a.companyKey, dayKey, monthKey,
      a.attemptId, a.provider, a.model, a.kind, a.rateVersion, a.currency,
      a.rate.inRate, a.rate.outRate, a.rate.thinkRate, a.maxInTokens, a.maxOutTokens, 0,
      cost, new Date(a.nowMs).toISOString(),
      a.maxAttempts, c.requestMicros, c.monthMicros, c.dayMicros, c.companyMonthMicros, c.companyDayMicros,
      c.seatMonthMicros, c.seatDayMicros
    ).first();
    if (row) return { ok: true, attemptId: row.attempt_id, step: Number(row.step) };
    const u = await readAskUsage(db, { requestKey: a.requestKey, seatKey: a.seatKey, companyKey: a.companyKey, nowMs: a.nowMs });
    const reason = blockingReason(u, c, cost, a.maxAttempts);
    if (reason) return { ok: false, reason };
  }
  return { ok: false, reason: 'daily_cap' };
}

// Usage arrived: price it with the rates snapshotted at reservation. Applies once (only from 'reserved').
export async function settleAskAttempt(db, { attemptId, rate, usage, outcome, httpStatus, latencyMs, dispatchedIso, nowIso }) {
  const actual = attemptCostMicros(rate, usage);
  const row = await db.prepare(
    `UPDATE ask_budget_ledger SET state = 'settled', charge_micros = ?2, actual_micros = ?2, in_tokens = ?3,
       out_tokens = ?4, think_tokens = ?5, outcome = ?6, http_status = ?7, latency_ms = ?8,
       alert = CASE WHEN ?2 > reserved_micros THEN 1 ELSE alert END, dispatched_at = ?9, settled_at = ?10, settled_by = 'usage'
     WHERE attempt_id = ?1 AND state = 'reserved'
     RETURNING reserved_micros`
  ).bind(attemptId, actual, usage.inTokens, usage.outTokens, usage.thinkTokens || 0, outcome, httpStatus | 0,
    latencyMs | 0, dispatchedIso, nowIso).first();
  if (!row) return { ok: false, actualMicros: actual, overReserve: false };
  return { ok: true, actualMicros: actual, overReserve: actual > Number(row.reserved_micros) };
}

// Uncertain charge (timeout, lost usage, 5xx, unreadable body): keep the reservation counted until reconciled.
export async function holdAskAttempt(db, { attemptId, outcome, httpStatus, latencyMs, dispatchedIso }) {
  const row = await db.prepare(
    `UPDATE ask_budget_ledger SET state = 'held', outcome = ?2, http_status = ?3, latency_ms = ?4, alert = 1, dispatched_at = ?5
     WHERE attempt_id = ?1 AND state = 'reserved' RETURNING attempt_id`
  ).bind(attemptId, outcome, httpStatus | 0, latencyMs | 0, dispatchedIso).first();
  return Boolean(row);
}

// The provider refused before generating (4xx, 429): nothing is owed.
export async function releaseAskAttempt(db, { attemptId, outcome, httpStatus, latencyMs, dispatchedIso, nowIso }) {
  const row = await db.prepare(
    `UPDATE ask_budget_ledger SET state = 'released', charge_micros = 0, actual_micros = 0, outcome = ?2, http_status = ?3,
       latency_ms = ?4, dispatched_at = ?5, settled_at = ?6, settled_by = 'release'
     WHERE attempt_id = ?1 AND state = 'reserved' RETURNING attempt_id`
  ).bind(attemptId, outcome, httpStatus | 0, latencyMs | 0, dispatchedIso, nowIso).first();
  return Boolean(row);
}

// Ops: a reservation still 'reserved' after staleMs lost its worker. Hold it for reconciliation.
export async function sweepStaleAskReservations(db, { nowMs, staleMs = BOUND_LIMITS.staleMs[2] }) {
  const cutoff = new Date(nowMs - staleMs).toISOString();
  const res = await db.prepare(
    `UPDATE ask_budget_ledger SET state = 'held', outcome = 'stale_reservation', alert = 1
     WHERE state = 'reserved' AND reserved_at < ?1`
  ).bind(cutoff).run();
  return Number((res && res.meta && res.meta.changes) || 0);
}

// Ops: resolve one held attempt exactly once with the provider-confirmed cost (0 when nothing was billed).
export async function reconcileAskAttempt(env, { attemptId, actualMicros }, deps = {}) {
  const db = env && env.DB;
  if (!db) return { ok: false, reason: 'accounting_unavailable' };
  if (typeof attemptId !== 'string' || !/^[0-9a-f-]{36}$/i.test(attemptId) || !isInt(actualMicros, 0, MAX_MICROS)) {
    return { ok: false, reason: 'invalid_input' };
  }
  const nowIso = new Date((deps.now || Date.now)()).toISOString();
  const row = await db.prepare(
    `UPDATE ask_budget_ledger SET state = 'settled', charge_micros = ?2, actual_micros = ?2,
       alert = CASE WHEN ?2 > reserved_micros THEN 1 ELSE alert END, settled_at = ?3, settled_by = 'reconcile'
     WHERE attempt_id = ?1 AND state = 'held' RETURNING reserved_micros`
  ).bind(attemptId, actualMicros, nowIso).first();
  if (!row) return { ok: false, reason: 'not_held' };
  return { ok: true, overReserve: actualMicros > Number(row.reserved_micros) };
}

// Ops, daily: compare the ledger for one UTC day with the provider's billed total for the same day and account.
// providerMicros: integer USD micros from the provider's billing view (null/undefined = not available).
// currency: must be 'USD' when given. shared: the provider account also bills other workloads (default: policy sharedKey).
// Statuses:
//   match              dedicated account, provider = settled (within tolerance), nothing held
//   held_pending       provider - settled lies within [0, held]: holds explain the gap, reconcile them
//   match_shared       shared account, provider covers settled + held, no excess beyond tolerance
//   unattributed_review shared account, provider exceeds settled + held: the excess (unattributedMicros) is spend
//                      the ledger cannot attribute to Ask and needs owner review
//   discrepancy        anything else (ledger above provider, or dedicated gap not explained by holds)
//   provider_missing   no provider total supplied
//   currency_mismatch  a ledger row or the supplied total is not USD
// flag (and needsReview) is true for every status except match, held_pending and match_shared, or when any attempt
// cost more than its reservation.
export async function compareAskDaily(env, opts = {}, deps = {}) {
  const db = env && env.DB;
  const day = String(opts.day || '');
  const provider = opts.provider || 'gemini';
  if (!db) return { ok: false, reason: 'accounting_unavailable' };
  if (!DAY_RE.test(day) || !ASK_PROVIDERS.includes(provider)) return { ok: false, reason: 'invalid_input' };
  const tolerance = opts.toleranceMicros === undefined ? 0 : opts.toleranceMicros;
  if (!isInt(tolerance, 0, MAX_MICROS)) return { ok: false, reason: 'invalid_input' };
  const parsed = parseAskPolicy({ ...env, ISABI_ASK_PAID_OFF: '' });
  const shared = opts.shared === undefined ? Boolean(parsed.ok && parsed.policy.sharedKey) : opts.shared === true;
  const nowMs = (deps.now || Date.now)();
  const staleMs = parsed.ok ? parsed.policy.bounds.staleMs : BOUND_LIMITS.staleMs[2];
  const swept = await sweepStaleAskReservations(db, { nowMs, staleMs });

  const agg = await db.prepare(
    `SELECT COUNT(*) AS attempts,
       COALESCE(SUM(CASE WHEN state = 'settled' THEN charge_micros END), 0) AS settled,
       COALESCE(SUM(CASE WHEN state IN ('held', 'reserved') THEN charge_micros END), 0) AS held,
       COALESCE(SUM(CASE WHEN state IN ('held', 'reserved') THEN 1 ELSE 0 END), 0) AS held_n,
       COALESCE(SUM(CASE WHEN actual_micros > reserved_micros THEN 1 ELSE 0 END), 0) AS over_n,
       COUNT(DISTINCT currency) AS currencies, MIN(currency) AS currency
     FROM ask_budget_ledger WHERE day_key = ?1 AND provider = ?2`
  ).bind(day, provider).first();
  const heldRows = await db.prepare(
    `SELECT attempt_id FROM ask_budget_ledger WHERE day_key = ?1 AND provider = ?2 AND state IN ('held', 'reserved')
     ORDER BY reserved_at LIMIT 100`
  ).bind(day, provider).all();

  const attempts = Number(agg.attempts || 0);
  const settled = Number(agg.settled || 0);
  const held = Number(agg.held || 0);
  const heldN = Number(agg.held_n || 0);
  const overReserve = Number(agg.over_n || 0);
  const ledgerCurrency = attempts ? String(agg.currency || '') : '';
  const pm = opts.providerMicros;
  let status;
  let diff = null;
  let unattributed = 0;
  if ((opts.currency !== undefined && opts.currency !== ASK_CURRENCY) ||
      (attempts && (Number(agg.currencies) > 1 || ledgerCurrency !== ASK_CURRENCY))) {
    status = 'currency_mismatch';
  } else if (!isInt(pm, 0, MAX_MICROS)) {
    status = 'provider_missing';
  } else {
    diff = pm - settled;
    if (shared) {
      unattributed = Math.max(0, diff - held);
      if (diff < -tolerance) status = 'discrepancy';
      else status = unattributed > tolerance ? 'unattributed_review' : 'match_shared';
    } else if (heldN > 0) {
      status = diff >= -tolerance && diff <= held + tolerance ? 'held_pending' : 'discrepancy';
    } else {
      status = Math.abs(diff) <= tolerance ? 'match' : 'discrepancy';
    }
  }
  const flag = !['match', 'held_pending', 'match_shared'].includes(status) || overReserve > 0;
  const comparedAt = new Date(nowMs).toISOString();
  await db.prepare(
    `INSERT INTO ask_budget_daily (day_key, provider, currency, settled_micros, held_micros, provider_micros, diff_micros,
       attempts, held_attempts, over_reserve, shared, status, compared_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
     ON CONFLICT(day_key, provider) DO UPDATE SET currency = excluded.currency, settled_micros = excluded.settled_micros,
       held_micros = excluded.held_micros, provider_micros = excluded.provider_micros, diff_micros = excluded.diff_micros,
       attempts = excluded.attempts, held_attempts = excluded.held_attempts, over_reserve = excluded.over_reserve,
       shared = excluded.shared, status = excluded.status, compared_at = excluded.compared_at`
  ).bind(day, provider, ledgerCurrency, settled, held, isInt(pm, 0, MAX_MICROS) ? pm : null, diff, attempts, heldN,
    overReserve, shared ? 1 : 0, status, comparedAt).run();
  return {
    ok: true, day, provider, currency: ASK_CURRENCY, shared, status, flag, needsReview: flag,
    settledMicros: settled, heldMicros: held, providerMicros: isInt(pm, 0, MAX_MICROS) ? pm : null, diffMicros: diff,
    unattributedMicros: unattributed,
    attempts, heldAttempts: heldN, overReserve, sweptStale: swept,
    heldAttemptIds: ((heldRows && heldRows.results) || []).map(r => r.attempt_id)
  };
}
