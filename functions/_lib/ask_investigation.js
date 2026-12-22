// This route authorizes local report reads. Only categorical comparisons can
// reach a provider. It deliberately does not share the general chat fallback.
import { reportCompanyKey, canAccessCompany, checkSlidingRateLimit, getSessionSeatLens,
  isSameOriginBrowserRequest, jsonResponse } from './security.js';
import { askConnectionStatus } from './ask_connection.js';
import { parseInvestigation } from './investigation.js';
import { runAskProvider } from './ask_provider.js';

import { compareAskDaily } from './ask_budget.js';
import { isStrictPlatformOwnerSession } from './owner_billing.js';

// Import a closed UTC day's invoice total. Never change individual charges
// from a project total: the same project may serve other workloads.
export async function handleAskComparison(request, env, body, session, compare = compareAskDaily) {
  if (!isStrictPlatformOwnerSession(session) || !session.sub || session.build_ticket ||
      session.locked || session.kioskLocked || session.demoVisitor || request.headers.get('X-ISABI-Demo') === '1' ||
      request.headers.get('Origin') !== new URL(request.url).origin ||
      !request.headers.get('Content-Type')?.toLowerCase().startsWith('application/json')) {
    return jsonResponse({ ok: false, code: 'restricted' }, 403);
  }
  const { day, providerMicros, currency, shared } = body || {};
  const date = new Date(typeof day === 'string' ? day + 'T00:00:00Z' : NaN);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0,10) !== day ||
      day >= new Date().toISOString().slice(0,10) || currency !== 'USD' ||
      !Number.isSafeInteger(providerMicros) || providerMicros < 0 || providerMicros > 1e12 ||
      typeof shared !== 'boolean' || Object.keys(body).length !== 4) {
    return jsonResponse({ ok: false, code: 'invalid_invoice' }, 400);
  }
  try {
    const report = await compare(env, { day, providerMicros, currency, shared });
    return jsonResponse(report, report.ok ? 200 : 503);
  } catch {
    return jsonResponse({ ok: false, code: 'accounting_unavailable' }, 503);
  }
}

const rights = { margin: 'profit', expenses: 'expenses', aging: 'books' };
const tips = {
  margin: ['sales', 'cost', 'mix'],
  expenses: ['expenses'],
  aging: ['aging']
};

export async function handleAskInvestigation(request, env, body, session, run = runAskProvider) {
  const deny = () => jsonResponse({ ok: false, code: 'restricted' }, 403);
  if (!session?.sub || session.build_ticket || session.demo || session.demoVisitor || session.clientSlug ||
      /^kiosk_/i.test(session.sub) || session.kioskLocked || session.locked ||
      /^(suspended|locked)$/i.test(session.status) || request.headers.get('X-ISABI-Demo') === '1' ||
      !isSameOriginBrowserRequest(request, new URL(request.url), env)) return deny();

  const input = parseInvestigation(body);
  if (!input || !Object.hasOwn(rights, input.metric)) return jsonResponse({ ok: false, code: 'invalid_request' }, 400);
  const { requestId, metric, period, lang, facts } = input;
  const company = reportCompanyKey(input.company);
  if (!company || !canAccessCompany(session, company) ||
      !getSessionSeatLens(session)[rights[metric]]) return deny();
  if (!checkSlidingRateLimit('investigate:' + session.sub, 90, 60000).allowed) {
    return jsonResponse({ ok: false, code: 'rate_limited' }, 429);
  }

  const local = { ok: true, v: 1, requestId, route: 'local', reason: 'computed', remainingMicros: null };
  if (input.op === 'authorize') return jsonResponse({ ...local, connection: askConnectionStatus() });
  if (!facts || ![...tips[metric], 'unknown'].includes(facts.driver)) {
    return jsonResponse({ ok: false, code: 'invalid_driver' }, 400);
  }
  try {
    const result = await run(env, {
      requestId, seat: session.sub, company, metric, period, lang,
      facts: { direction: facts.direction, driver: facts.driver }
    });
    const approved = result.route === 'gemini' && tips[metric].includes(result.tip);
    return jsonResponse({
      ...local,
      ...(approved ? { route: 'gemini', tip: result.tip } : {}),
      reason: /^[a-z_]{1,48}$/.test(result.reason) ? result.reason : 'unavailable',
      remainingMicros: Number.isSafeInteger(result.remainingMicros) && result.remainingMicros >= 0
        ? result.remainingMicros : null,
      alert: result.alert === true
    });
  } catch {
    return jsonResponse({ ...local, reason: 'unavailable' });
  }
}
