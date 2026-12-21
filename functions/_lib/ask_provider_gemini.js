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
function isCount(v) {
  return Number.isSafeInteger(v) && v >= 0 && v <= MAX_USAGE_TOKENS;
}

// { inTokens, outTokens, thinkTokens } only for usage that is complete and self-consistent; otherwise null, and the
// caller holds the full reservation as lost usage. Rejected:
//   - a missing or non-integer prompt, candidates or total count (thoughts, tool-use and cached counts default to 0);
//   - impossible zeros: every request sends a prompt (promptTokenCount >= 1) and every answer has output
//     (candidatesTokenCount >= 1);
//   - tool-use prompt tokens (no tools are offered) and cached tokens above the prompt count;
//   - totalTokenCount != prompt + candidates + thoughts + tool-use.
export function parseGeminiUsage(json) {
  const u = json && json.usageMetadata;
  if (!u || typeof u !== 'object' || Array.isArray(u)) return null;
  const inTokens = u.promptTokenCount;
  const outTokens = u.candidatesTokenCount;
  const total = u.totalTokenCount;
  const thinkTokens = u.thoughtsTokenCount === undefined ? 0 : u.thoughtsTokenCount;
  const toolTokens = u.toolUsePromptTokenCount === undefined ? 0 : u.toolUsePromptTokenCount;
  const cachedTokens = u.cachedContentTokenCount === undefined ? 0 : u.cachedContentTokenCount;
  if (![inTokens, outTokens, total, thinkTokens, toolTokens, cachedTokens].every(isCount)) return null;
  if (inTokens < 1 || outTokens < 1) return null;
  if (toolTokens !== 0 || cachedTokens > inTokens) return null;
  if (total !== inTokens + outTokens + thinkTokens + toolTokens) return null;
  return { inTokens, outTokens, thinkTokens };
}

// Usage that settled but left the reserved bounds (or thought despite thinkingBudget 0) is not a certain outcome:
// it is priced and flagged, and nothing further is dispatched for the request.
export function usageWithinBounds(usage, { maxInTokens, maxOutTokens }) {
  return usage.inTokens <= maxInTokens && usage.outTokens <= maxOutTokens && usage.thinkTokens === 0;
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
