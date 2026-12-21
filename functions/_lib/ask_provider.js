// Ask ISABI investigations: provider routing for the optional "next check" tip (op 'explain' only).
// P calls runAskProvider(env, { requestId, seat, company, metric, period, lang, facts }) after authenticating the
// session, checking the company, seat lens, rate and scope. Report math never comes here: the model only picks one
// enum tip from the options of the metric, under the owner's spending policy (see ask_budget.js for configuration).
//
// Order: validate -> policy (off by default) -> local when the metric has one possible check -> keys -> cheapest
// eligible priced model -> claim the request id (duplicates never dispatch) -> atomically reserve the worst case ->
// dispatch -> settle usage once, hold uncertain charges, release refusals -> remaining allowance and alert.
// Client model overrides are ignored: args carry no model and any extra key is dropped. Nothing here logs.
// company is the lowercase canonical name (e.g. 'wtc'); it is normalized again here so policy and ledger keys agree.
// remainingMicros is USD micros (the only currency the policy accepts).

import {
  askLedgerKey, askLedgerSecret, capsForCompany, claimAskRequest, crossesAlert, finishAskRequest, holdAskAttempt,
  isCleanLabel, normalizeAskCompany, parseAskPolicy, readAskUsage, releaseAskAttempt, remainingMicrosOf, reserveAskAttempt,
  settleAskAttempt, worstCaseMicros
} from './ask_budget.js';
import {
  buildGeminiTipRequest, dispatchGemini, isGeminiAskModel, parseGeminiTip, parseGeminiUsage, resolveGeminiAskKey,
  usageWithinBounds
} from './ask_provider_gemini.js';

export { ASK_CURRENCY, ASK_POLICY_TEMPLATE, compareAskDaily, reconcileAskAttempt, sweepStaleAskReservations } from './ask_budget.js';

export const ASK_TIPS = Object.freeze(['sales', 'cost', 'mix', 'aging', 'expenses', 'unknown']);
// Same options as P's gateway (functions/_lib/ask_investigation.js `tips`). A metric with one option is answered locally.
export const ASK_TIPS_BY_METRIC = Object.freeze({
  margin: Object.freeze(['sales', 'cost', 'mix']),
  expenses: Object.freeze(['expenses']),
  aging: Object.freeze(['aging'])
});

export const ASK_ENV_KEYS = Object.freeze(['ISABI_ASK_POLICY', 'ISABI_ASK_PAID_OFF', 'ISABI_ASK_GEMINI_KEY', 'ISABI_ASK_LEDGER_KEY']);

// Every reason runAskProvider can return. All match /^[a-z_]{1,48}$/.
export const ASK_REASONS = Object.freeze({
  ok: 'Gemini returned an allowed tip (route gemini).',
  disabled: 'No policy, policy enabled is not true, or ISABI_ASK_PAID_OFF is set.',
  config_invalid: 'ISABI_ASK_POLICY is not a valid v1 policy (bad JSON, unknown key, out-of-range number).',
  policy_unverified: 'dataPolicy is not an accepted provider data attestation (paid_no_training).',
  not_funded: 'requestMicros, dayMicros or monthMicros is 0 or missing.',
  invalid_input: 'Arguments outside the v1 contract.',
  no_choice: 'The metric has a single possible check, so no model is called.',
  key_missing: 'No provider key for this route (ISABI_ASK_GEMINI_KEY, or a shared key with sharedKey true).',
  ledger_key_missing: 'ISABI_ASK_LEDGER_KEY is missing or shorter than 32 characters.',
  no_eligible_model: 'No policy model has bounded output and thinking (Argon, gemini-4 level-only thinking and models without a numeric thinking control are never eligible).',
  price_missing: 'No eligible model has a rate card entry.',
  token_bound: 'The request bound exceeds bounds.maxInputTokens for every priced model.',
  request_cap: 'The worst case of this attempt exceeds the per-request ceiling or the attempt bound.',
  monthly_cap: 'The monthly ceiling has no room for the worst case.',
  daily_cap: 'The daily ceiling has no room for the worst case.',
  company_cap: 'The company day or month sublimit has no room.',
  seat_cap: 'The seat day or month sublimit has no room.',
  accounting_unavailable: 'The ledger could not be read or written, so nothing was dispatched.',
  duplicate: 'The request id is already in progress or has no stored outcome.',
  duplicate_mismatch: 'The request id was already used with different parameters.',
  provider_timeout: 'Deadline passed during the request or body read, or the provider returned 408 (held, no retry).',
  provider_rate_limited: 'The provider returned 429 (released, nothing owed; retried only when maxAttempts allows).',
  provider_refused: 'The provider returned 400, 401, 403 or 404 (released, nothing owed).',
  provider_error: 'Any other status, network failure or unreadable body (held for reconciliation, no retry).',
  model_unresolved: 'The model did not return an allowed tip.'
});

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const DIRECTIONS = new Set(['up', 'down', 'flat']);
const LANGS = new Set(['en', 'fr', 'ar']);

function plain(o) {
  return Boolean(o) && typeof o === 'object' && !Array.isArray(o);
}

export function validateAskProviderArgs(args) {
  if (!plain(args)) return null;
  const { requestId, seat, company, metric, period, lang, facts } = args;
  if (typeof requestId !== 'string' || !UUID_V4.test(requestId)) return null;
  const companyKey = normalizeAskCompany(company);
  if (!isCleanLabel(seat, 256) || !companyKey || company.trim() !== company) return null;
  if (!Object.hasOwn(ASK_TIPS_BY_METRIC, metric)) return null;
  if (typeof period !== 'string' || !(PERIOD_RE.test(period) || (metric === 'aging' && period === 'current'))) return null;
  if (!LANGS.has(lang)) return null;
  if (!plain(facts) || Object.keys(facts).some(k => k !== 'direction' && k !== 'driver')) return null;
  const { direction, driver } = facts;
  if (!DIRECTIONS.has(direction)) return null;
  if (driver !== 'unknown' && !ASK_TIPS_BY_METRIC[metric].includes(driver)) return null;
  return { requestId: requestId.toLowerCase(), seat, company: companyKey, metric, period, lang, direction, driver };
}

function result(route, reason, remainingMicros = null, tip = '', alert = false) {
  const safeReason = Object.hasOwn(ASK_REASONS, reason) ? reason : 'provider_error';
  const out = {
    route: route === 'gemini' && tip ? 'gemini' : 'local',
    reason: safeReason,
    remainingMicros: Number.isSafeInteger(remainingMicros) && remainingMicros >= 0 ? remainingMicros : null,
    alert: alert === true
  };
  if (out.route === 'gemini') out.tip = tip;
  return out;
}

// One plan per eligible priced model, cheapest worst case first; the escalation plan is the policy's escalateModel.
export function planAskAttempts(policy, input, options) {
  const allowed = policy.models.filter(isGeminiAskModel);
  if (!allowed.length) return { ok: false, reason: 'no_eligible_model' };
  const priced = allowed.filter(m => policy.rates.has(m));
  if (!priced.length) return { ok: false, reason: 'price_missing' };
  const planFor = model => {
    const rate = policy.rates.get(model);
    const maxOutTokens = policy.bounds.maxOutputTokens;
    const { body, inputTokenBound } = buildGeminiTipRequest({
      metric: input.metric, direction: input.direction, driver: input.driver, options, maxOutputTokens: maxOutTokens
    });
    if (inputTokenBound > policy.bounds.maxInputTokens) return null;
    return { model, rate, body, maxInTokens: inputTokenBound, maxOutTokens, cost: worstCaseMicros(rate, { maxInTokens: inputTokenBound, maxOutTokens }) };
  };
  const plans = priced.map(planFor).filter(Boolean);
  if (!plans.length) return { ok: false, reason: 'token_bound' };
  plans.sort((a, b) => a.cost - b.cost);
  const primary = plans[0];
  let escalation = null;
  const em = policy.escalateModel;
  if (em && em !== primary.model && isGeminiAskModel(em) && policy.rates.has(em)) escalation = planFor(em);
  return { ok: true, primary, escalation };
}

async function quietly(promise) {
  try {
    return await promise;
  } catch {
    return undefined;
  }
}

export async function runAskProvider(env, args, deps = {}) {
  const now = deps.now || Date.now;
  const fetchImpl = deps.fetch || ((...a) => fetch(...a));
  const newId = deps.randomUUID || (() => crypto.randomUUID());

  const input = validateAskProviderArgs(args);
  if (!input) return result('local', 'invalid_input');
  const parsed = parseAskPolicy(env);
  if (!parsed.ok) return result('local', parsed.reason);
  const policy = parsed.policy;
  const options = ASK_TIPS_BY_METRIC[input.metric];
  if (options.length < 2) return result('local', 'no_choice');
  const providerKey = resolveGeminiAskKey(env, policy.sharedKey);
  if (!providerKey) return result('local', 'key_missing');
  const secret = askLedgerSecret(env);
  if (!secret) return result('local', 'ledger_key_missing');
  const plan = planAskAttempts(policy, input, options);
  if (!plan.ok) return result('local', plan.reason);
  const caps = capsForCompany(policy, input.company);
  if (plan.primary.cost > caps.requestMicros) return result('local', 'request_cap');
  const db = env && env.DB;
  if (!db || typeof db.prepare !== 'function') return result('local', 'accounting_unavailable');

  let keys;
  let claim;
  try {
    const [seatKey, companyKey, requestKey, paramsKey] = await Promise.all([
      askLedgerKey(secret, 'seat', input.seat),
      askLedgerKey(secret, 'company', input.company),
      askLedgerKey(secret, 'request', input.seat, input.requestId),
      askLedgerKey(secret, 'params', input.company, input.metric, input.period, input.lang, input.direction, input.driver)
    ]);
    keys = { seatKey, companyKey, requestKey, paramsKey };
    claim = await claimAskRequest(db, { ...keys, metric: input.metric, nowIso: new Date(now()).toISOString() });
  } catch {
    return result('local', 'accounting_unavailable');
  }

  const allowance = async () => {
    try {
      const u = await readAskUsage(db, { seatKey: keys.seatKey, companyKey: keys.companyKey, nowMs: now() });
      return { remaining: remainingMicrosOf(u, caps), alert: crossesAlert(u, caps, policy.alertPct) };
    } catch {
      return { remaining: null, alert: true };
    }
  };

  if (!claim.claimed) {
    const prior = claim.prior;
    const a = await allowance();
    if (!prior || prior.params_key !== keys.paramsKey) {
      return result('local', prior ? 'duplicate_mismatch' : 'duplicate', a.remaining, '', a.alert);
    }
    if (prior.state !== 'done') return result('local', 'duplicate', a.remaining, '', a.alert);
    const tip = prior.route === 'gemini' && options.includes(prior.tip) ? prior.tip : '';
    return result(tip ? 'gemini' : 'local', Object.hasOwn(ASK_REASONS, prior.reason) ? prior.reason : 'duplicate', a.remaining, tip, a.alert);
  }

  let alert = false;
  let outcome;
  try {
    outcome = await dispatchAttempts({ db, policy, caps, plan, keys, options, providerKey, fetchImpl, now, newId, flag: () => { alert = true; } });
  } catch {
    outcome = { reason: 'accounting_unavailable', tip: '' };
    alert = true;
  }
  const route = outcome.tip ? 'gemini' : 'local';
  try {
    await finishAskRequest(db, { requestKey: keys.requestKey, route, reason: outcome.reason, tip: outcome.tip, nowIso: new Date(now()).toISOString() });
  } catch {
    alert = true;
  }
  const a = await allowance();
  return result(route, outcome.reason, a.remaining, outcome.tip, alert || a.alert);
}

// Statuses that refuse before generating: nothing is owed, so the reservation is released.
const RELEASE_STATUSES = new Set([400, 401, 403, 404, 429]);

// Up to bounds.maxAttempts reservations for one request. A further attempt only follows a certain outcome: a retry
// after a released 429, or one escalation after an unresolved answer whose consistent usage settled within the
// reserved bounds. Anything uncertain ends the request: 408, other statuses, timeout, network, unreadable body,
// missing or contradictory usage, cost over the reservation, thinking tokens, counts outside the reserved bounds, or
// a ledger write that failed.
async function dispatchAttempts({ db, policy, caps, plan, keys, options, providerKey, fetchImpl, now, newId, flag }) {
  let current = plan.primary;
  let kind = 'primary';
  let escalated = false;
  let last = { reason: 'provider_error', tip: '' };
  for (let i = 0; i < policy.bounds.maxAttempts; i++) {
    const nowMs = now();
    let reserved;
    try {
      reserved = await reserveAskAttempt(db, {
        attemptId: newId(), requestKey: keys.requestKey, seatKey: keys.seatKey, companyKey: keys.companyKey,
        provider: 'gemini', model: current.model, kind, rateVersion: policy.rateVersion, currency: policy.currency,
        rate: current.rate, maxInTokens: current.maxInTokens, maxOutTokens: current.maxOutTokens,
        reservedMicros: current.cost, nowMs, caps, maxAttempts: policy.bounds.maxAttempts
      });
    } catch {
      return i === 0 ? { reason: 'accounting_unavailable', tip: '' } : last;
    }
    if (!reserved.ok) return i === 0 ? { reason: reserved.reason, tip: '' } : last;

    const attemptId = reserved.attemptId;
    const dispatchedIso = new Date(now()).toISOString();
    const d = await dispatchGemini({ fetchImpl, key: providerKey, model: current.model, body: current.body, timeoutMs: policy.bounds.timeoutMs, now });
    const doneIso = new Date(now()).toISOString();
    const common = { attemptId, httpStatus: d.status, latencyMs: d.latencyMs, dispatchedIso, nowIso: doneIso };

    if (d.kind === 'ok') {
      const tip = parseGeminiTip(d.json, options) || '';
      const usage = parseGeminiUsage(d.json);
      let certain = false;
      if (usage) {
        // Priced as reported. Over the reservation, thinking despite budget 0, or counts outside the reserved bounds
        // are flagged and end the request (no escalation).
        const inBounds = usageWithinBounds(usage, current);
        const outcome = inBounds ? (tip ? 'ok' : 'model_unresolved') : 'usage_out_of_bounds';
        const s = await quietly(settleAskAttempt(db, { ...common, rate: current.rate, usage, outcome }));
        certain = Boolean(s && s.ok) && !s.overReserve && inBounds;
        if (!certain) flag();
      } else {
        // Missing, invalid or self-contradictory usage: hold the full reservation for reconciliation.
        const present = Boolean(d.json && typeof d.json === 'object' && d.json.usageMetadata !== undefined);
        await quietly(holdAskAttempt(db, { ...common, outcome: present ? 'usage_invalid' : 'usage_lost' }));
        flag();
      }
      if (tip) return { reason: 'ok', tip };
      last = { reason: 'model_unresolved', tip: '' };
      if (certain && !escalated && plan.escalation) {
        current = plan.escalation;
        kind = 'escalation';
        escalated = true;
        continue;
      }
      return last;
    }
    if (d.kind === 'http' && RELEASE_STATUSES.has(d.status)) {
      const rateLimited = d.status === 429;
      const released = await quietly(releaseAskAttempt(db, { ...common, outcome: rateLimited ? 'provider_rate_limited' : 'provider_refused' }));
      last = { reason: rateLimited ? 'provider_rate_limited' : 'provider_refused', tip: '' };
      if (!released) {
        flag();
        return last;
      }
      if (!rateLimited) return last;
      kind = 'retry';
      continue;
    }
    const timedOut = d.kind === 'timeout' || (d.kind === 'http' && d.status === 408);
    await quietly(holdAskAttempt(db, { ...common, outcome: timedOut ? 'provider_timeout' : 'provider_error' }));
    flag();
    return { reason: timedOut ? 'provider_timeout' : 'provider_error', tip: '' };
  }
  return last;
}
