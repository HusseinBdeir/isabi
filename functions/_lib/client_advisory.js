/**
 * ISABI Systems: client portal advisory layer (adviser commentary and tracked actions).
 * Pure validation and shaping shared by the Edge routes; isabi-app/server.py mirrors each rule.
 * Zero hardcoded tenant, currency, store, platform or line name: every key is checked against the tenant snapshot.
 */

export const ADVISORY_NOTE_KINDS = ['letter', 'finding', 'store'];
export const ACTION_STATUSES = ['not_started', 'in_progress', 'done', 'stalled'];
export const ACTION_METRIC_KINDS = ['none', 'rate', 'amount'];
// value: where the line should stand. The others are an action's own part of the line: a cut in % of the line,
// a cut in points of net sales (a rate only), or a saving a month
export const ACTION_TARGET_KINDS = ['none', 'value', 'relative_reduction_pct', 'rate_points', 'monthly_saving'];
export const ADVISER_ROLE = 'adviser';
export const ALL_ENTITIES = '*';

export const MAX_NOTES_PER_TENANT = 300;
export const MAX_ACTIONS_PER_TENANT = 200;
export const MAX_ACTION_EVENTS_RETURNED = 30;
export const MAX_NOTE_TITLE_CHARS = 160;
export const MAX_NOTE_BODY_CHARS = 8000;
export const MAX_ACTION_TITLE_CHARS = 160;
export const MAX_ACTION_LABEL_CHARS = 80;
export const MAX_ACTION_NOTE_CHARS = 1000;
export const MAX_METRIC_FIELDS = 6;
export const MAX_METRIC_SITES = 40;
export const MAX_METRIC_NUMBER = 1e12;

const PERIOD_MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const PERIOD_YEAR_RE = /^\d{4}$/;
const DATE_RE = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const FIELD_KEY_RE = /^[a-z][a-z0-9_]{1,40}$/;
const FINDING_CODE_RE = /^F\d{2}$/;
const ACTION_ID_RE = /^[A-Za-z0-9_-]{2,64}$/;
const LANG_RE = /^(en|ar|fr)$/;
// Summary fields a metric can never read: identifiers, flags and converted copies
const NON_METRIC_FIELDS = new Set(['year', 'month', 'is_ytd_rollup', 'period']);

/** s.slice(0, max), except that a surrogate pair cut in half is dropped whole (half a pair cannot be stored). */
function cut(s, max) {
  const t = s.slice(0, max);
  if (s.length <= max) return t;
  const last = t.charCodeAt(t.length - 1);
  const next = s.charCodeAt(max);
  return last >= 0xD800 && last <= 0xDBFF && next >= 0xDC00 && next <= 0xDFFF ? t.slice(0, -1) : t;
}

function str(v, max) {
  return cut(String(v == null ? '' : v).replace(/\u0000/g, '').trim(), max);
}

/** Free text keeps its line breaks; control characters other than tab and newline are dropped. */
function freeText(v, max) {
  const s = String(v == null ? '' : v)
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim();
  return cut(s, max);
}

function fail(code, error, status = 422) {
  return { ok: false, code, error, status };
}

function isValidDate(s) {
  const m = DATE_RE.exec(String(s || ''));
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

function finiteOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'boolean') return NaN;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
}

/** Companies of the workspace (the combined entity, country ALL, is a view and never owns a row). */
export function tenantCompanyKeys(doc) {
  const out = [];
  for (const e of (doc && Array.isArray(doc.entities) ? doc.entities : [])) {
    if (e && e.key && e.country !== 'ALL') out.push(String(e.key));
  }
  return out;
}

function storeEntityMap(doc) {
  const map = new Map();
  for (const s of (doc && Array.isArray(doc.stores) ? doc.stores : [])) {
    if (s && s.site_id && s.entity_key) map.set(String(s.site_id), String(s.entity_key));
  }
  return map;
}

/** Numeric line keys the monthly rows of one company carry (entity level, or store level when stores are named). */
export function metricFieldsFor(doc, entityKey, storeLevel) {
  const rows = (doc && Array.isArray(storeLevel ? doc.monthlyStorePnl : doc.entityMonthlySummary))
    ? (storeLevel ? doc.monthlyStorePnl : doc.entityMonthlySummary)
    : [];
  const out = new Set();
  let seen = 0;
  for (const r of rows) {
    if (!r || String(r.entity_key || '') !== entityKey) continue;
    for (const [k, v] of Object.entries(r)) {
      if (typeof v === 'number' && Number.isFinite(v) && FIELD_KEY_RE.test(k) && !NON_METRIC_FIELDS.has(k) && !/_usd$/.test(k)) out.add(k);
    }
    seen += 1;
    if (seen >= 60) break;
  }
  return out;
}

/** A metric in the stored shape, or a failure. `raw` may be camelCase (API) or snake_case (seed). */
export function normalizeActionMetric(raw, doc, entityKey) {
  const m = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  const kind = str(m.kind || 'none', 20).toLowerCase();
  if (!ACTION_METRIC_KINDS.includes(kind)) return fail('invalid_metric', 'Unknown metric kind.');
  if (kind === 'none') {
    return { ok: true, value: { kind: 'none', fields: [], siteIds: [], baselinePeriod: '', baselineValue: null, targetKind: 'none', targetValue: null } };
  }
  const rawFields = Array.isArray(m.fields) ? m.fields : [];
  const fields = [];
  for (const f of rawFields) {
    const k = str(f, 48);
    if (!FIELD_KEY_RE.test(k)) return fail('invalid_metric', 'Unknown metric line.');
    if (!fields.includes(k)) fields.push(k);
  }
  if (!fields.length || fields.length > MAX_METRIC_FIELDS) return fail('invalid_metric', 'Choose the line this action is measured on.');
  const rawSites = Array.isArray(m.siteIds) ? m.siteIds : (Array.isArray(m.site_ids) ? m.site_ids : []);
  const siteIds = [];
  const storeEnt = storeEntityMap(doc);
  for (const s of rawSites) {
    const id = str(s, 80);
    if (!id || storeEnt.get(id) !== entityKey) return fail('invalid_metric_store', 'A store of this metric does not belong to the company.');
    if (!siteIds.includes(id)) siteIds.push(id);
  }
  if (siteIds.length > MAX_METRIC_SITES) return fail('invalid_metric_store', 'Too many stores on one metric.');
  const known = metricFieldsFor(doc, entityKey, siteIds.length > 0);
  if (!known.has('sales')) return fail('invalid_metric', 'This company has no monthly figures to measure against.');
  for (const f of fields) {
    if (!known.has(f) || f === 'sales') return fail('invalid_metric', 'Unknown metric line.');
  }
  // Two lines of one metric that hold the same money (a total and its part, or two totals with a common part)
  // would add it twice
  for (let i = 0; i < fields.length; i++) {
    const a = actionLineSet(doc, entityKey, [fields[i]]);
    for (let j = i + 1; j < fields.length; j++) {
      const b = actionLineSet(doc, entityKey, [fields[j]]);
      for (const f of a) {
        if (b.has(f)) return fail('invalid_metric', 'Two lines of this metric hold the same money.');
      }
    }
  }
  const baselinePeriod = str(m.baselinePeriod !== undefined ? m.baselinePeriod : m.baseline_period, 10);
  if (!PERIOD_MONTH_RE.test(baselinePeriod) && !PERIOD_YEAR_RE.test(baselinePeriod)) {
    return fail('invalid_baseline', 'Enter the baseline as a month (YYYY-MM) or a year (YYYY).');
  }
  const baselineValue = finiteOrNull(m.baselineValue !== undefined ? m.baselineValue : m.baseline_value);
  if (Number.isNaN(baselineValue) || (baselineValue !== null && (baselineValue < 0 || baselineValue > MAX_METRIC_NUMBER))) {
    return fail('invalid_baseline', 'Enter a valid baseline value.');
  }
  if (kind === 'rate' && baselineValue !== null && baselineValue > 1000) return fail('invalid_baseline', 'Enter a valid baseline value.');
  const targetKind = str((m.targetKind !== undefined ? m.targetKind : m.target_kind) || 'none', 30).toLowerCase();
  if (!ACTION_TARGET_KINDS.includes(targetKind)) return fail('invalid_target', 'Unknown target kind.');
  let targetValue = finiteOrNull(m.targetValue !== undefined ? m.targetValue : m.target_value);
  if (targetKind === 'none') {
    targetValue = null;
  } else {
    if (targetValue === null || Number.isNaN(targetValue) || targetValue < 0 || targetValue > MAX_METRIC_NUMBER) {
      return fail('invalid_target', 'Enter a valid target value.');
    }
    if (targetKind === 'relative_reduction_pct' && targetValue > 100) return fail('invalid_target', 'A reduction cannot exceed 100%.');
    if (targetKind === 'rate_points' && (kind !== 'rate' || targetValue > 100)) return fail('invalid_target', 'A cut in points of net sales needs a line measured as a share of sales.');
    if (targetKind === 'value' && kind === 'rate' && targetValue > 1000) return fail('invalid_target', 'Enter a valid target value.');
  }
  return { ok: true, value: { kind, fields, siteIds, baselinePeriod, baselineValue, targetKind, targetValue } };
}

/** The lines a metric reads, with the lines each of them contains (tenant data: diagnosticConfig.action_line_parts). */
export function actionLineSet(doc, entityKey, fields) {
  const cfg = (doc && Array.isArray(doc.diagnosticConfig) ? doc.diagnosticConfig : []).find(c => c && String(c.entity_key || '') === entityKey);
  const parts = (cfg && cfg.action_line_parts && typeof cfg.action_line_parts === 'object' && !Array.isArray(cfg.action_line_parts)) ? cfg.action_line_parts : {};
  const out = new Set();
  const stack = (Array.isArray(fields) ? fields : []).map(String);
  while (stack.length) {
    const f = stack.pop();
    if (out.has(f)) continue;
    out.add(f);
    for (const p of (Array.isArray(parts[f]) ? parts[f] : [])) stack.push(String(p));
  }
  return out;
}

/** How an action is measured: two actions with the same key share one measured outcome (their targets may differ). */
export function actionMeasurementKey(entityKey, metric) {
  const m = metric || {};
  return [
    entityKey, m.kind,
    (Array.isArray(m.fields) ? m.fields.map(String) : []).slice().sort().join('+'),
    (Array.isArray(m.siteIds) ? m.siteIds.map(String) : []).slice().sort().join('+'),
    String(m.baselinePeriod || ''),
    (typeof m.baselineValue === 'number' && Number.isFinite(m.baselineValue)) ? String(m.baselineValue) : ''
  ].join('|');
}

/**
 * The first live action that reads the same money as the candidate in another way (a shared line, in stores that
 * intersect, but another kind, line set, store set or baseline), or null. Money is counted once only when every
 * action on it shares one measurement, so such an action is refused at save.
 */
export function findMetricConflict(doc, actions, candidate) {
  const cm = candidate && candidate.metric;
  if (!cm || (cm.kind !== 'rate' && cm.kind !== 'amount')) return null;
  const cKey = actionMeasurementKey(candidate.entityKey, cm);
  const cLines = actionLineSet(doc, candidate.entityKey, cm.fields);
  const cSites = Array.isArray(cm.siteIds) ? cm.siteIds.map(String) : [];
  for (const a of (actions || [])) {
    if (!a || a.id === candidate.id || a.archived || a.entityKey !== candidate.entityKey) continue;
    const m = a.metric;
    if (!m || (m.kind !== 'rate' && m.kind !== 'amount')) continue;
    if (actionMeasurementKey(a.entityKey, m) === cKey) continue;
    const lines = actionLineSet(doc, a.entityKey, m.fields);
    let shared = false;
    for (const f of cLines) { if (lines.has(f)) { shared = true; break; } }
    if (!shared) continue;
    const sites = Array.isArray(m.siteIds) ? m.siteIds.map(String) : [];
    if (cSites.length && sites.length && !cSites.some(x => sites.includes(x))) continue;
    return a;
  }
  return null;
}

/** The roadmap actions the baseline seed carries, in the API shape. Rows that fail validation are skipped. */
export function seedActionPlan(doc) {
  const companies = new Set(tenantCompanyKeys(doc));
  const out = [];
  const seen = new Set();
  for (const r of (doc && Array.isArray(doc.actionPlan) ? doc.actionPlan : [])) {
    if (!r || typeof r !== 'object') continue;
    const id = str(r.id, 64);
    const entityKey = str(r.entity_key, 64);
    if (!ACTION_ID_RE.test(id) || seen.has(id) || !companies.has(entityKey)) continue;
    const metric = normalizeActionMetric(r.metric, doc, entityKey);
    const status = ACTION_STATUSES.includes(String(r.status || '')) ? String(r.status) : 'not_started';
    const dueDate = isValidDate(r.due_date) ? String(r.due_date) : '';
    const src = (r.source && typeof r.source === 'object') ? r.source : {};
    seen.add(id);
    out.push({
      id,
      entityKey,
      origin: 'roadmap',
      title: str(r.title, MAX_ACTION_TITLE_CHARS),
      track: str(r.track, MAX_ACTION_LABEL_CHARS),
      ownerRole: str(r.owner_role, MAX_ACTION_LABEL_CHARS),
      dueDate,
      dueText: dueDate ? '' : str(r.due_text, 40),
      status,
      findingCode: FINDING_CODE_RE.test(String(r.finding_code || '')) ? String(r.finding_code) : '',
      metric: metric.ok ? metric.value : normalizeActionMetric(null, doc, entityKey).value,
      source: {
        baseline: str(src.baseline, 120),
        target: str(src.target, 120),
        expectedImpact: str(src.expected_impact, 160)
      },
      archived: false,
      rev: '',
      updatedAt: '',
      events: []
    });
  }
  return out;
}

function parseJsonObject(raw, fallback) {
  try {
    const v = JSON.parse(String(raw || ''));
    return (v && typeof v === 'object') ? v : fallback;
  } catch (_) {
    return fallback;
  }
}

/** A stored client_actions row in the API shape (events attached by the caller). */
export function actionFromRow(row, seedById) {
  const id = String(row.id || '');
  const seed = seedById && seedById.get(id);
  const metricRaw = parseJsonObject(row.metric_json, {});
  const metric = {
    kind: ACTION_METRIC_KINDS.includes(metricRaw.kind) ? metricRaw.kind : 'none',
    fields: Array.isArray(metricRaw.fields) ? metricRaw.fields.map(String) : [],
    siteIds: Array.isArray(metricRaw.siteIds) ? metricRaw.siteIds.map(String) : [],
    baselinePeriod: String(metricRaw.baselinePeriod || ''),
    baselineValue: (typeof metricRaw.baselineValue === 'number' && Number.isFinite(metricRaw.baselineValue)) ? metricRaw.baselineValue : null,
    targetKind: ACTION_TARGET_KINDS.includes(metricRaw.targetKind) ? metricRaw.targetKind : 'none',
    targetValue: (typeof metricRaw.targetValue === 'number' && Number.isFinite(metricRaw.targetValue)) ? metricRaw.targetValue : null
  };
  const dueDate = String(row.due_date || '');
  const status = ACTION_STATUSES.includes(String(row.status || '')) ? String(row.status) : 'not_started';
  // A roadmap action the owner never edited keeps reading the seed: a seat's status change stores a row, but a
  // corrected title, date or target in a later seed still reaches it
  const edited = Number(row.edited || 0) === 1;
  // The seed speaks for a row only while it names the same company: an action never changes company
  const seedLive = Boolean(seed) && seed.entityKey === String(row.entity_key || '');
  if (seedLive && !edited) {
    return Object.assign({}, seed, {
      status,
      archived: Number(row.archived || 0) === 1,
      rev: String(row.rev || ''),
      updatedAt: String(row.updated_at || ''),
      events: []
    });
  }
  return {
    id,
    entityKey: String(row.entity_key || ''),
    origin: String(row.origin || 'adviser') === 'roadmap' ? 'roadmap' : 'adviser',
    title: String(row.title || ''),
    track: String(row.track || ''),
    ownerRole: String(row.owner_role || ''),
    dueDate,
    // The roadmap's own wording of the date ("Ongoing") stays until a real date is set
    dueText: (!dueDate && seed) ? seed.dueText : '',
    status,
    findingCode: String(row.finding_code || ''),
    metric,
    source: seed ? seed.source : { baseline: '', target: '', expectedImpact: '' },
    // A roadmap action the seed no longer carries (or carries for another company), never taken over by the
    // owner, leaves the client with the seed: served archived, with its stored copy, until the owner restores it
    archived: Number(row.archived || 0) === 1 || (!seedLive && !edited && String(row.origin || 'adviser') === 'roadmap'),
    rev: String(row.rev || ''),
    updatedAt: String(row.updated_at || ''),
    events: []
  };
}

/** One client_action_events row in the API shape. The actor's email is for the platform owner only. */
export function publicActionEvent(ev, forOwner) {
  let changes = [];
  try { changes = JSON.parse(String(ev.changes_json || '[]')); } catch (_) { changes = []; }
  const out = {
    id: String(ev.id || ''),
    kind: String(ev.kind || ''),
    fromStatus: String(ev.from_status || ''),
    toStatus: String(ev.to_status || ''),
    note: String(ev.note || ''),
    changes: Array.isArray(changes) ? changes.map(String).slice(0, 20) : [],
    actorName: String(ev.actor_role || '') === ADVISER_ROLE ? '' : String(ev.actor_name || ''),
    actorRole: String(ev.actor_role || ''),
    at: String(ev.at || '')
  };
  if (forOwner) out.actor = String(ev.actor || '');
  return out;
}

/**
 * Seed actions overlaid by stored rows, then rows the adviser added. Scoped to the caller's entities; archived
 * actions reach the platform owner only. `eventRows` are newest first.
 */
export function mergeActions(doc, rows, eventRows, { allowAll, allowedSet, forOwner }) {
  const seed = seedActionPlan(doc);
  const seedById = new Map(seed.map(a => [a.id, a]));
  const rowById = new Map();
  for (const r of (rows || [])) rowById.set(String(r.id || ''), r);
  const list = [];
  for (const a of seed) {
    const r = rowById.get(a.id);
    list.push(r ? actionFromRow(r, seedById) : a);
  }
  for (const r of (rows || [])) {
    if (!seedById.has(String(r.id || ''))) list.push(actionFromRow(r, seedById));
  }
  const inScope = (ek) => Boolean(ek) && (allowAll || allowedSet.has(ek));
  const visible = list.filter(a => inScope(a.entityKey) && (forOwner || !a.archived));
  const byId = new Map(visible.map(a => [a.id, a]));
  for (const ev of (eventRows || [])) {
    const a = byId.get(String(ev.action_id || ''));
    // An event is shown only inside the entity it was written in (an action never changes company)
    if (!a || String(ev.entity_key || '') !== a.entityKey) continue;
    if (a.events.length < MAX_ACTION_EVENTS_RETURNED) a.events.push(publicActionEvent(ev, forOwner));
  }
  return visible;
}

/** The fields of an action the platform owner may set, checked against the tenant snapshot. */
export function validateActionSave(body, doc, existing) {
  const b = (body && typeof body === 'object' && !Array.isArray(body)) ? body : {};
  const companies = tenantCompanyKeys(doc);
  const entityKey = existing ? existing.entityKey : str(b.entityKey, 64);
  if (!entityKey || !companies.includes(entityKey)) return fail('invalid_entity', 'Choose the company this action belongs to.');
  const title = str(b.title, MAX_ACTION_TITLE_CHARS);
  if (!title) return fail('title_required', 'Enter what is to be done.');
  const dueDate = str(b.dueDate, 10);
  if (dueDate && !isValidDate(dueDate)) return fail('invalid_due_date', 'Enter a valid due date.');
  const status = str(b.status || (existing ? existing.status : 'not_started'), 20);
  if (!ACTION_STATUSES.includes(status)) return fail('invalid_status', 'Choose a valid status.');
  const findingCode = str(b.findingCode, 8).toUpperCase();
  if (findingCode && !FINDING_CODE_RE.test(findingCode)) return fail('invalid_finding', 'Unknown finding.');
  const metric = normalizeActionMetric(b.metric, doc, entityKey);
  if (!metric.ok) return metric;
  return {
    ok: true,
    value: {
      entityKey,
      title,
      track: str(b.track, MAX_ACTION_LABEL_CHARS),
      ownerRole: str(b.ownerRole, MAX_ACTION_LABEL_CHARS),
      dueDate,
      status,
      findingCode,
      metric: metric.value,
      note: freeText(b.note, MAX_ACTION_NOTE_CHARS)
    }
  };
}

/** A status change and/or a progress note on one action (client seats with a write role, and the owner). */
export function validateActionProgress(body, current) {
  const b = (body && typeof body === 'object' && !Array.isArray(body)) ? body : {};
  const hasStatus = b.status !== undefined && b.status !== null && String(b.status) !== '';
  const status = hasStatus ? str(b.status, 20) : current.status;
  if (!ACTION_STATUSES.includes(status)) return fail('invalid_status', 'Choose a valid status.');
  const note = freeText(b.note, MAX_ACTION_NOTE_CHARS);
  if (status === current.status && !note) return fail('nothing_to_save', 'Change the status or add a note.');
  return { ok: true, value: { status, note } };
}

/** Field keys that differ between two actions in the API shape (for the edit event). */
export function changedActionFields(before, after) {
  const out = [];
  for (const k of ['title', 'track', 'ownerRole', 'dueDate', 'status', 'findingCode']) {
    if (String(before[k] || '') !== String(after[k] || '')) out.push(k);
  }
  if (JSON.stringify(before.metric || {}) !== JSON.stringify(after.metric || {})) out.push('metric');
  return out;
}

/** The id a note is stored under: one letter per scope and month, one note per finding and company, one per store. */
export function advisoryNoteId(kind, entityKey, period, targetKey) {
  const scope = entityKey === ALL_ENTITIES ? 'all' : entityKey;
  if (kind === 'letter') return `L.${scope}.${period}`;
  if (kind === 'finding') return `F.${scope}.${targetKey}`;
  return `S.${targetKey}`;
}

/** What the platform owner may write into a note, checked against the tenant snapshot. */
export function validateNoteSave(body, doc) {
  const b = (body && typeof body === 'object' && !Array.isArray(body)) ? body : {};
  const kind = str(b.kind, 12).toLowerCase();
  if (!ADVISORY_NOTE_KINDS.includes(kind)) return fail('invalid_kind', 'Unknown note kind.');
  const companies = tenantCompanyKeys(doc);
  let entityKey = str(b.entityKey, 64);
  let period = '';
  let targetKey = '';
  if (kind === 'letter') {
    if (entityKey !== ALL_ENTITIES && !companies.includes(entityKey)) return fail('invalid_entity', 'Choose who the letter is for.');
    period = str(b.period, 7);
    if (!PERIOD_MONTH_RE.test(period)) return fail('invalid_period', 'Choose the month the letter covers.');
  } else if (kind === 'finding') {
    if (!companies.includes(entityKey)) return fail('invalid_entity', 'A finding note belongs to one company.');
    targetKey = str(b.targetKey, 8).toUpperCase();
    if (!FINDING_CODE_RE.test(targetKey)) return fail('invalid_target_key', 'Unknown finding.');
  } else {
    targetKey = str(b.targetKey, 80);
    const ent = storeEntityMap(doc).get(targetKey);
    if (!targetKey || !ent || !companies.includes(ent)) return fail('invalid_target_key', 'Unknown store.');
    entityKey = ent;
  }
  const title = str(b.title, MAX_NOTE_TITLE_CHARS);
  const text = freeText(b.body, MAX_NOTE_BODY_CHARS);
  if (!text) return fail('body_required', 'Write the note before saving it.');
  const lang = str(b.lang || 'en', 2).toLowerCase();
  if (!LANG_RE.test(lang)) return fail('invalid_lang', 'Unknown language.');
  return {
    ok: true,
    value: { id: advisoryNoteId(kind, entityKey, period, targetKey), kind, entityKey, period, targetKey, title, body: text, lang }
  };
}

/**
 * One client_advisory_notes row in the API shape. A client seat gets the published copy only (never the working
 * copy, its revision or who edited it); null when nothing is published.
 */
export function publicAdvisoryNote(row, forOwner) {
  const published = Boolean(String(row.published_at || ''));
  if (!forOwner) {
    if (!published) return null;
    return {
      id: String(row.id || ''),
      kind: String(row.kind || ''),
      entityKey: String(row.entity_key || ''),
      period: String(row.period || ''),
      targetKey: String(row.target_key || ''),
      title: String(row.pub_title || ''),
      body: String(row.pub_body || ''),
      lang: String(row.pub_lang || 'en'),
      publishedAt: String(row.published_at || ''),
      authorRole: String(row.author_role || ADVISER_ROLE)
    };
  }
  const title = String(row.title || '');
  const body = String(row.body || '');
  const lang = String(row.lang || 'en');
  return {
    id: String(row.id || ''),
    kind: String(row.kind || ''),
    entityKey: String(row.entity_key || ''),
    period: String(row.period || ''),
    targetKey: String(row.target_key || ''),
    title,
    body,
    lang,
    published,
    publishedAt: String(row.published_at || ''),
    pubTitle: String(row.pub_title || ''),
    pubBody: String(row.pub_body || ''),
    pubLang: String(row.pub_lang || ''),
    // The working copy differs from what the client reads
    dirty: published && (title !== String(row.pub_title || '') || body !== String(row.pub_body || '') || lang !== String(row.pub_lang || '')),
    authorRole: String(row.author_role || ADVISER_ROLE),
    rev: String(row.rev || ''),
    updatedAt: String(row.updated_at || '')
  };
}

/** Notes the caller may read: the owner reads all; a seat reads published notes of its entities ('*' needs every entity). */
export function scopeAdvisoryNotes(rows, { allowAll, allowedSet, forOwner }) {
  const out = [];
  for (const r of (rows || [])) {
    const ek = String(r.entity_key || '');
    if (!ek) continue;
    if (!allowAll && (ek === ALL_ENTITIES || !allowedSet.has(ek))) continue;
    const n = publicAdvisoryNote(r, forOwner);
    if (n) out.push(n);
  }
  return out;
}
