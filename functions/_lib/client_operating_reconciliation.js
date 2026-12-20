// Read-only. A separately pinned, seat-specific release is necessary in addition
// to the operating publication. Nothing in a candidate or snapshot grants access.
import { canonical, digest } from './client_operating_ledger.js';

const fields = new Map([
  ['sales', ['Operations', 'branch_sales', 'sales', 'sales']],
  ['orders', ['Operations', 'branch_orders', 'orders', 'orders']],
  ['food', ['Inventory', 'stock', 'food', 'food_cost']],
  ['packaging', ['Inventory', 'stock', 'packaging', 'packaging']],
  ['waste', ['Inventory', 'stock', 'waste', 'waste']]
]);
const reasons = new Map([
  ['CFO reported', new Set([
    'official_revision_conflict', 'evidence_revision_conflict', 'missing_evidence',
    'unknown_lineage', 'same_source', 'missing_source_date', 'unknown_coverage', 'missing_days',
    'basis_mismatch', 'missing_reference', 'parent_check_required', 'stale_review',
    'invalid_daily', 'invalid_stock', 'invalid_settlement', 'invalid_adjustment'
  ])],
  ['Verified', new Set(['exact_match', 'documented_rule', 'documented_adjustment'])],
  ['Discrepancy', new Set(['amount_mismatch', 'outside_rule', 'settlement_mismatch'])],
  ['Unavailable', new Set(['missing_official'])]
]);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const exact = (o, names) => o && typeof o === 'object' && !Array.isArray(o) &&
  Object.keys(o).length === names.length && names.every(k => own(o, k));
const sha = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const live = (t, now) => Number.isSafeInteger(t) && t > now;
const json = JSON.stringify;
const cellKey = (branch, period, metric) => json([branch, period, metric]);
const validDate = day => typeof day === 'string' && /^[1-9]\d{3}-\d\d-\d\d$/.test(day) &&
  Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day;

// Parse decimal text to exact minor units without subtraction of binary floats.
function units(text, scale) {
  const match = /^([+-]?)(0|[1-9]\d{0,17})(?:\.(\d{1,12}))?$/.exec(text);
  if (!match) return null;
  const fraction = match[3] || '';
  if (/[1-9]/.test(fraction.slice(scale))) return null;
  return BigInt(match[1] + match[2] + fraction.slice(0, scale).padEnd(scale, '0'));
}

function publicRow(row, owner, currency, scale, actual, booked, now) {
  if (!exact(row, ['status', 'reason', 'owner', 'branch', 'period', 'metric', 'difference',
    'currency', 'coverage', 'source_date']) || !exact(row.coverage, ['covered_days', 'expected_days'])) return null;
  const { status, reason, branch, period, metric, difference, source_date } = row;
  const { covered_days, expected_days } = row.coverage;
  if (!reasons.get(status)?.has(reason) || row.owner !== owner || typeof branch !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(branch) || /^[a-f0-9]{64}$/i.test(branch) ||
      typeof period !== 'string' || !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(period) ||
      row.currency !== (metric === 'orders' ? null : currency)) return null;
  const days = new Date(Date.UTC(+period.slice(0, 4), +period.slice(5), 0)).getUTCDate();
  if (expected_days !== days || (covered_days !== null && (!Number.isInteger(covered_days) ||
      covered_days < 0 || covered_days > days)) || (source_date !== null &&
      (!validDate(source_date) || Date.parse(source_date) > now))) return null;
  if (status === 'Unavailable') {
    if (booked !== null || difference !== null || source_date !== null || covered_days !== null) return null;
  } else {
    if (booked === null) return null;
    if (status === 'CFO reported') {
      if (difference !== null || (reason === 'missing_days' && (covered_days === null || covered_days === days)) ||
          (reason === 'unknown_coverage' && covered_days !== null)) return null;
    } else {
      if (!source_date || source_date < period + '-' + days || covered_days !== days ||
          typeof difference !== 'string' || (difference !== '0' && !/^[+-]/.test(difference)) ||
          (metric === 'orders' && difference.includes('.'))) return null;
      const delta = BigInt(actual) - booked;
      if (units(difference, scale) !== delta || (delta === 0n) !== (difference === '0')) return null;
      if (reason === 'exact_match' && delta !== 0n) return null;
      if (reason === 'amount_mismatch' && delta === 0n) return null;
      if (reason === 'settlement_mismatch' && metric !== 'settlement') return null;
      if (reason === 'documented_adjustment' && !['food', 'packaging'].includes(metric)) return null;
      if (metric === 'orders' && !['exact_match', 'amount_mismatch'].includes(reason)) return null;
    }
  }
  // Construct fresh values. Never spread a private object into the response.
  return { status, reason, owner, branch, period, metric, difference, currency: row.currency,
    coverage: { covered_days, expected_days }, source_date };
}

function projectComparisons(log, access, release, doc, version, eligible, now) {
  const { tenant, state, grants, sources, decisions, rules } = log;
  const grant = grants.get(release.reviewer);
  const countersign = grants.get(release.authorizer);
  const receipt = log.publications.get(state.served);
  if (!live(release.expiresAt, now) || !grant?.active || grant.role !== 'reconciliation' ||
      grant.rev !== release.grantRev || (own(grant, 'expiresAt') && !live(grant.expiresAt, now)) ||
      !countersign?.active || countersign.role !== 'reconciliation_countersign' ||
      countersign.rev !== release.authorizerRev || countersign.forGrant !== grant.rev ||
      (own(countersign, 'expiresAt') && !live(countersign.expiresAt, now)) ||
      receipt.seed !== log.seed || release.seed !== log.seed || release.publication !== state.served ||
      release.servedRev !== log.servedRev || !Array.isArray(doc.monthlyStorePnl)) return [];
  const active = new Set(eligible.map(k => json(k)));
  const allowed = new Set(access.allowedEntities);
  const byCell = new Map();
  for (const r of version.rows) {
    if (!allowed.has('*') && !allowed.has(r.entity_key)) continue;
    for (const [metric, [, feed, unit]] of fields) {
      if (feed !== r.feed || !own(r.units, unit)) continue;
      const id = cellKey(r.site, r.month, metric);
      // The public key cannot disambiguate multiple platforms.
      byCell.set(id, byCell.has(id) ? null : r);
    }
  }
  const seen = new Set(), result = new Map();
  for (const item of release.items) {
    const row = item?.row;
    if (!fields.has(row?.metric) || typeof row.branch !== 'string' || typeof row.period !== 'string') continue;
    const { branch, period, metric } = row;
    const id = cellKey(branch, period, metric);
    const r = byCell.get(id);
    if (!r || r.entity_key !== item.entity) continue;
    if (seen.has(id)) { result.delete(id); continue; }
    seen.add(id);
    if (!exact(item, ['entity', 'platform', 'sourceHash', 'sourceRevision', 'decisionRev', 'field',
      'booked', 'proof', 'row']) || !sha(item.proof) || item.platform !== (r.platform ?? null) ||
      item.sourceHash !== r.source_sha256 || item.decisionRev !== r.decision_rev) continue;
    const key = json([tenant, r.entity_key, branch, period, r.feed, item.platform]);
    if (!active.has(key) || sources.get(key)?.revision !== item.sourceRevision) continue;
    const finance = decisions.get(key).decision.reviewer;
    const principals = [receipt.author, log.custodian, finance, grant.reviewer, countersign.reviewer, access.userId];
    if (new Set(principals.map(p => p.toLowerCase())).size !== principals.length) continue;
    const compared = row.status === 'Verified' || row.status === 'Discrepancy';
    if (compared && sources.get(key).files.includes(log.seed)) continue;
    if (r.evidence) {
      if (compared && (row.coverage?.covered_days !== r.evidence.days.length ||
          row.source_date !== r.evidence.source_date)) continue;
      // Reject an attempt to re-label a known platform file or a MICROS file
      // as an independent completed-order source, even with identical totals.
      const reports = new Set(r.evidence.days.filter(d => d.type !== 'signed_closure').map(d => d.sha256));
      if (version.rows.some(other => {
        if (other === r || other.site !== r.site || other.month !== r.month ||
            !(other.feed === 'channels' || other.evidence)) return false;
        const k = json([tenant, other.entity_key, other.site, other.month, other.feed, other.platform ?? null]);
        return receipt.authority.sources.get(k)?.files.some(file => reports.has(file)) ||
          sources.get(k)?.files.some(file => reports.has(file));
      })) continue;
    }
    const rule = rules.get(key);
    const scope = grant.scope.filter(s => json(s.key) === key);
    if (scope.length !== 1 || canonical(scope[0]) !== canonical(rule)) continue;
    const [owner, , unit, field] = fields.get(metric);
    const scale = metric === 'orders' ? 0 : rule.scale;
    if (item.field !== field || !['KWD', 'SAR'].includes(r.currency) ||
        (metric !== 'orders' && scale !== (r.currency === 'KWD' ? 3 : 2))) continue;

    const sameSite = s => String(s?.site_id ?? '').trim().toLowerCase() === branch.toLowerCase();
    const stores = doc.stores.filter(sameSite);
    const cells = doc.monthlyStorePnl.filter(c => sameSite(c) && c.period === period && !c.is_ytd_rollup);
    const cell = cells[0];
    if (stores.length !== 1 || stores[0].site_id !== branch || stores[0].entity_key !== item.entity ||
        cells.length !== 1 || cell.site_id !== branch || cell.entity_key !== item.entity ||
        (own(cell, 'currency') && cell.currency !== r.currency)) continue;
    const value = own(cell, field) ? cell[field] : null;
    if (value !== item.booked) continue;
    const booked = value === null ? null : units(String(value), scale);
    if (value !== null && (!Number.isFinite(value) || booked === null ||
        !Number.isSafeInteger(Number(booked)) || (metric === 'orders' && booked < 0n))) continue;
    const out = publicRow(row, owner, r.currency, scale, r.units[unit], booked, now);
    if (out) result.set(id, out);
  }
  return [...result.keys()].sort().map(id => result.get(id));
}

// A release is a full replacement for one authenticated seat. The independent
// deployment pin binds every field, including revisions, role and expiry. No
// fallback to an earlier release on withdrawal, a missing pin or parse failure.
export async function comparisonReader(env, log, access, parsePermissions) {
  if (!env.RECONCILIATION_ROOTS || access.mode !== 'client_seat' ||
      !['Admin', 'Controller', 'Executive', 'Viewer'].includes(access.role) ||
      !access.userId || !access.sessionId) return null;
  const { tenant } = log;
  const roots = JSON.parse(env.RECONCILIATION_ROOTS);
  if (!roots || !own(roots, tenant)) return null;
  const pin = roots[tenant]?.[await digest(json([tenant, access.userId, access.role]))];
  if (!sha(pin)) return null;
  const current = () => env.DB.prepare(
    'SELECT r.revision,r.body,u.allowed_entities,s.expires_at FROM client_reconciliation_releases r ' +
    'JOIN client_users u ON u.tenant_slug=r.tenant_slug AND u.id=r.user_id AND u.role=r.role ' +
    'JOIN client_sessions s ON s.tenant_slug=u.tenant_slug AND s.user_id=u.id ' +
    "WHERE r.tenant_slug=?1 AND r.user_id=?2 AND r.role=?3 AND s.id=?4 AND u.status='Active' " +
    'ORDER BY r.revision DESC LIMIT 1'
  ).bind(tenant, access.userId, access.role, access.sessionId).first();
  const record = await current();
  if (typeof record?.body !== 'string' || record.body.length > 262144 || await digest(record.body) !== pin) return null;
  const release = JSON.parse(record.body);
  if (canonical(release) !== record.body || !exact(release, ['schema', 'tenant', 'user', 'role',
      'revision', 'expiresAt', 'publication', 'servedRev', 'seed', 'reviewer', 'grantRev',
      'authorizer', 'authorizerRev', 'items']) ||
      release.schema !== 'isabi.reconciliation/1' || release.tenant !== tenant ||
      release.user !== access.userId || release.role !== access.role ||
      !Number.isSafeInteger(record.revision) || record.revision < 1 || release.revision !== record.revision ||
      !Array.isArray(release.items) || release.items.length > 256) return null;
  const latest = await current();
  if (latest?.revision !== record.revision || latest.body !== record.body ||
      json(parsePermissions(latest.allowed_entities)) !== json(access.allowedEntities)) return null;
  return (doc, version, eligible, now) => Date.parse(latest.expires_at) > now
    ? projectComparisons(log, access, release, doc, version, eligible, now) : [];
}
