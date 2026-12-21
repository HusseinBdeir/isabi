// v1 has no free-text prompt, provider selection, record IDs or monetary data.
// The handler must still resolve the exact display name against the live seat.
const UUID4 = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
const MONTH = /^(?!0000)\d{4}-(?:0[1-9]|1[0-2])$/;
const BASE = ['v', 'op', 'requestId', 'company', 'metric', 'period', 'lang'];
const EXPLAIN = [...BASE, 'facts'];

function exactObject(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return (proto === Object.prototype || proto === null) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

export function parseInvestigation(body) {
  const explain = body?.op === 'explain';
  if (!exactObject(body, explain ? EXPLAIN : BASE) || body.v !== 1 ||
      (!explain && body.op !== 'authorize')) return null;
  const { requestId, company, metric, period, lang, facts } = body;
  if (typeof requestId !== 'string' || !UUID4.test(requestId) ||
      !['en', 'fr', 'ar'].includes(lang) || !['margin', 'expenses', 'aging'].includes(metric) ||
      typeof period !== 'string' || (metric === 'aging' ? period !== 'current' : !MONTH.test(period))) return null;
  if (typeof company !== 'string' || !company || company.length > 120 || company !== company.trim() ||
      /[\p{C}\p{Zl}\p{Zp},;|/\\<>*]/u.test(company) ||
      /^(?:all|both|manufacturing-group|democompany|industry:.*)$/i.test(company)) return null;
  if (explain && (!exactObject(facts, ['direction', 'driver']) ||
      !['up', 'down', 'flat'].includes(facts.direction) ||
      !['sales', 'cost', 'mix', 'aging', 'expenses', 'unknown'].includes(facts.driver))) return null;
  return body;
}
