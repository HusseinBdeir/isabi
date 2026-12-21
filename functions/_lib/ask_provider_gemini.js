// Ask ISABI investigations: Gemini adapter for the categorical "next check" tip.
// Sends only the metric, direction, measured driver and the allowed options: never a company, seat, period, request
// id, amount, label, record or free text. Asks for JSON {"tip": enum} under a response schema. Key goes in a header.
// Argon models are never eligible.

import { extractCandidateText } from './gemini.js';

export const GEMINI_ASK_MODELS = Object.freeze([
  'gemini-3.5-flash-lite',
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-3.8-flash',
  'gemini-4-hydrogen'
]);

export function isGeminiAskModel(model) {
  return typeof model === 'string' && !/argon/i.test(model) && GEMINI_ASK_MODELS.includes(model);
}

// 'level': gemini-4 thinks at LOW and must have a declared maxThinkTokens in the rate card to be eligible.
// 'off': thinking is switched off with thinkingBudget 0. 'none': the model does not think.
export function geminiThinkingMode(model) {
  if (/^gemini-4-/.test(model)) return 'level';
  if (/^gemini-(2\.5|3\.6|3\.8)-flash$/.test(model)) return 'off';
  return 'none';
}

export function resolveGeminiAskKey(env, sharedKey) {
  const own = String((env && env.ISABI_ASK_GEMINI_KEY) || '').trim();
  if (own) return own;
  if (!sharedKey) return '';
  return String((env && (env.GEMINI_API_KEY || env.ISABI_GEMINI_KEY)) || '').trim();
}

const SYSTEM_TEXT = 'You pick the next check in a finance variance review. Reply with JSON only: {"tip": one of the listed options}. ' +
  'Pick "unknown" when no option clearly comes next.';

export function buildGeminiTipRequest({ model, metric, direction, driver, options, maxOutputTokens }) {
  const allowed = [...options, 'unknown'];
  const generationConfig = {
    temperature: 0,
    maxOutputTokens,
    responseMimeType: 'application/json',
    responseSchema: { type: 'OBJECT', properties: { tip: { type: 'STRING', enum: allowed } }, required: ['tip'] }
  };
  const mode = geminiThinkingMode(model);
  if (mode === 'level') generationConfig.thinkingConfig = { thinkingLevel: 'LOW' };
  else if (mode === 'off') generationConfig.thinkingConfig = { thinkingBudget: 0 };
  const body = {
    systemInstruction: { parts: [{ text: SYSTEM_TEXT }] },
    contents: [{
      role: 'user',
      parts: [{ text: `metric: ${metric}\ndirection: ${direction}\nmeasured driver: ${driver}\noptions: ${allowed.join(', ')}` }]
    }],
    generationConfig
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

// One HTTP attempt. Returns { kind: 'ok' | 'http' | 'timeout' | 'network' | 'bad_body', status, json?, latencyMs }.
export async function dispatchGemini({ fetchImpl, key, model, body, timeoutMs, now }) {
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, timeoutMs);
  const t0 = now();
  const latency = () => Math.max(0, Math.round(now() - t0));
  try {
    const resp = await fetchImpl(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify(body),
        signal: ctrl.signal
      }
    );
    const status = Number(resp && resp.status) || 0;
    if (!resp || !resp.ok) return { kind: timedOut ? 'timeout' : 'http', status, latencyMs: latency() };
    try {
      const json = await resp.json();
      return { kind: 'ok', status, json, latencyMs: latency() };
    } catch {
      return { kind: timedOut ? 'timeout' : 'bad_body', status, latencyMs: latency() };
    }
  } catch {
    return { kind: timedOut ? 'timeout' : 'network', status: 0, latencyMs: latency() };
  } finally {
    clearTimeout(timer);
  }
}
