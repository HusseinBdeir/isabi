// Read-only operating projection. Private mutations and synthetic simulations stay under build/.
import { readLedger, verifyHistory, confirm, project } from './client_operating_ledger.js';

const READ_ROLES = /^(owner|admin|executive|controller|viewer)$/i;
const cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0;

export async function loadClientOperating(env, tenantSlug, access, doc) {
  try {
    if (!env?.OPERATING_ROOTS || !doc || access?.ok !== true || access.tenantSlug !== tenantSlug ||
        !Array.isArray(access.allowedEntities) || !access.allowedEntities.length ||
        !access.allowedEntities.every(s => typeof s === 'string' && s && s.trim() === s) ||
        !(access.mode === 'platform_owner' || (access.mode === 'client_seat' &&
          typeof access.role === 'string' && READ_ROLES.test(access.role)))) return [];
    const allowed = new Set(access.allowedEntities);
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const log = await readLedger(env, tenantSlug);
        const { served } = log.state;
        if (!served || log.held) return [];
        const version = await verifyHistory(env, log, served, doc);
        await confirm(env, log);
        const receipt = log.publications.get(served);
        const { rows } = project(log, version, receipt.author);
        return rows.filter(r => allowed.has('*') || allowed.has(r.entity_key)).sort((a, b) =>
          cmp(a.entity_key, b.entity_key) || cmp(a.site, b.site) || cmp(a.month, b.month) ||
          cmp(a.feed, b.feed) || cmp(a.platform || '', b.platform || ''));
      } catch (error) {
        if (error.message !== 'stale') return [];
      }
    }
  } catch { /* unavailable trust or storage closes only the operating feed */ }
  return [];
}
