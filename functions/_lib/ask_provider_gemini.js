// Ask ISABI investigations: Gemini adapter for the categorical "next check" tip.
// Sends only the metric, direction, measured driver and the allowed options: never a company, seat, period, request
// id, amount, label, record or free text. Asks for JSON {"tip": enum} under a response schema. Key goes in a header.
//
// Eligible models are only those whose billable output and thinking are both bounded by numbers in the request:
// maxOutputTokens bounds the answer and thinkingConfig.thinkingBudget = 0 pins thinking to zero. Excluded:
//   - every Argon model;
//   - gemini-4-* (thinking is set by level only, so no number bounds it; a configured estimate is not a bound);
//   - models this repo sends no numeric thinking control to (gemini-3.5-flash-lite), until evidence shows one.
// Any usage that reports thinking tokens anyway is flagged (alert) and priced at the output rate.

import { extractCandidateText } from './gemini.js';

export const GEMINI_ASK_MODELS = Object.freeze([
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-3.8-flash'
]);

export function isGeminiAskModel(model) {
  return typeof model === 'string' && !/argon/i.test(model) && !/^gemini-4-/.test(model) && GEMINI_ASK_MODELS.includes(model);
}

export function resolveGeminiAskKey(env, sharedKey) {
  const own = String((env && env.ISABI_ASK_GEMINI_KEY) || '').trim();
  if (own) return own;
  if (!sharedKey) return '';
  return String((env && (env.GEMINI_API_KEY || env.ISABI_GEMINI_KEY)) || '').trim();
}

const SYSTEM_TEXT = 'You pick the next check in a finance variance review. Reply with JSON only: {"tip": one of the listed options}. ' +
  'Pick "unknown" when no option clearly comes next.';
const MAX_BODY_CHARS = 65536;

export function buildGeminiTipRequest({ metric, direction, driver, options, maxOutputTokens }) {
  const allowed = [...options, 'unknown'];
  const body = {
    systemInstruction: { parts: [{ text: SYSTEM_TEXT }] },
    contents: [{
      role: 'user',
      parts: [{ text: `metric: ${metric}\ndirection: ${direction}\nmeasured driver: ${driver}\noptions: ${allowed.join(', ')}` }]
    }],
    generationConfig: {
      temperature: 0,
      maxOutputTokens,
      thinkingConfig: { thinkingBudget: 0 },
      responseMimeType: 'application/json',
      responseSchema: { type: 'OBJECT', properties: { tip: { type: 'STRING', enum: allowed } }, required: ['tip'] }
    }
  };
  // Upper bound on billed input tokens: every byte of the request (schema included) plus per-turn overhead.
  const inputTokenBound = new TextEncoder().encode(JSON.stringify(body)).length + 64;
  return { body, inputTokenBound };
}

export function parseGeminiTip(json, options) {
  let text = '';
  try {
    text = extractCandidateText(json).replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  } catch {
    return null;
  }
  if (!text || text.length > 200) return null;
  let obj;
  try {
    obj = JSON.parse(text);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  return typeof obj.tip === 'string' && options.includes(obj.tip) ? obj.tip : null;
}

const MAX_USAGE_TOKENS = 1e7;
function tokenCount(v, optional) {
  if (v === undefined && optional) return 0;
  return Number.isSafeInteger(v) && v >= 0 && v <= MAX_USAGE_TOKENS ? v : null;
}

// { inTokens, outTokens, thinkTokens } or null when usage is missing or unreadable (the attempt is then held).
export function parseGeminiUsage(json) {
  const u = json && json.usageMetadata;
  if (!u || typeof u !== 'object') return null;
  const inTokens = tokenCount(u.promptTokenCount, false);
  const outTokens = tokenCount(u.candidatesTokenCount, false);
  const thinkTokens = tokenCount(u.thoughtsTokenCount, true);
  if (inTokens === null || outTokens === null || thinkTokens === null) return null;
  return { inTokens, outTokens, thinkTokens };
}

// One HTTP attempt under one deadline that covers the request and the body read (raced, so a fetch or body that
// ignores the abort signal still ends on time). Returns
// { kind: 'ok' | 'http' | 'timeout' | 'network' | 'bad_body', status, json?, latencyMs }.
export async function dispatchGemini({ fetchImpl, key, model, body, timeoutMs, now }) {
  const ctrl = new AbortController();
  let timedOut = false;
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      try {
        ctrl.abort();
      } catch {}
      reject(new Error('deadline'));
    }, timeoutMs);
  });
  deadline.catch(() => {});
  const t0 = now();
  const latency = () => Math.max(0, Math.round(now() - t0));
  let status = 0;
  try {
    const resp = await Promise.race([
      Promise.resolve().then(() => fetchImpl(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify(body),
          signal: ctrl.signal
        }
      )),
      deadline
    ]);
    status = Number(resp && resp.status) || 0;
    if (!resp || !resp.ok) {
      if (resp && resp.body && typeof resp.body.cancel === 'function') resp.body.cancel().catch(() => {});
      return { kind: 'http', status, latencyMs: latency() };
    }
    let text;
    try {
      text = await Promise.race([resp.text(), deadline]);
    } catch {
      return { kind: timedOut ? 'timeout' : 'bad_body', status, latencyMs: latency() };
    }
    if (typeof text !== 'string' || text.length > MAX_BODY_CHARS) return { kind: 'bad_body', status, latencyMs: latency() };
    try {
      return { kind: 'ok', status, json: JSON.parse(text), latencyMs: latency() };
    } catch {
      return { kind: 'bad_body', status, latencyMs: latency() };
    }
  } catch {
    return { kind: timedOut ? 'timeout' : 'network', status, latencyMs: latency() };
  } finally {
    clearTimeout(timer);
  }
}
