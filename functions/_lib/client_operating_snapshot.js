// Read-only operating projection. Private mutations and synthetic simulations stay under build/.
import { readLedger, verifyHistory, confirm, project } from './client_operating_ledger.js';
import { comparisonReader } from './client_operating_reconciliation.js';

const READ_ROLES = /^(owner|admin|executive|controller|viewer)$/i;
const cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0;

export async function loadOperatingSnapshot(env, tenantSlug, access, doc, parsePermissions = null) {
  const empty = { operatingRows: [], reconciliationRows: [] };
  try {
    if (!env?.OPERATING_ROOTS || !doc || access?.ok !== true || access.tenantSlug !== tenantSlug ||
        !Array.isArray(access.allowedEntities) || !access.allowedEntities.length ||
        !access.allowedEntities.every(s => typeof s === 'string' && s && s.trim() === s) ||
        !(access.mode === 'platform_owner' || (access.mode === 'client_seat' &&
          typeof access.role === 'string' && READ_ROLES.test(access.role)))) return empty;
    const allowed = new Set(access.allowedEntities);
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const log = await readLedger(env, tenantSlug);
        const { served } = log.state;
        if (!served || log.held) return empty;
        const version = await verifyHistory(env, log, served, doc);
        const reader = parsePermissions && await comparisonReader(env, log, access, parsePermissions).catch(() => null);
        await confirm(env, log);
        const receipt = log.publications.get(served);
        const now = Date.now();
        const { rows, eligible } = project(log, version, receipt.author, now);
        const operatingRows = rows.filter(r => allowed.has('*') || allowed.has(r.entity_key)).sort((a, b) =>
          cmp(a.entity_key, b.entity_key) || cmp(a.site, b.site) || cmp(a.month, b.month) ||
          cmp(a.feed, b.feed) || cmp(a.platform || '', b.platform || ''));
        let reconciliationRows = [];
        try {
          if (reader) reconciliationRows = reader(doc, version, eligible, now);
        } catch { /* Fail closed independently of the existing operating feed. */ }
        return { operatingRows, reconciliationRows };
      } catch (error) {
        if (error.message !== 'stale') return empty;
      }
    }
  } catch { /* unavailable trust or storage closes only the operating feed */ }
  return empty;
}
