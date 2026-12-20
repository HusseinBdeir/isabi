// Preserve the original operating-only API and avoid any comparison lookups.
import { loadOperatingSnapshot } from './client_operating_snapshot.js';

export async function loadClientOperating(env, tenantSlug, access, doc) {
  return (await loadOperatingSnapshot(env, tenantSlug, access, doc)).operatingRows;
}
