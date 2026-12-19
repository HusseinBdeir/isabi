// Synthetic test API only. No imports from deployed code to this module.
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { loadClientOperating } from '../functions/_lib/client_operating.js';

const ddl = readFileSync(new URL('./client_operating_schema.sql', import.meta.url), 'utf8');
const base = readFileSync(new URL('../migrations/0001_schema.sql', import.meta.url), 'utf8');
const encode = value => new TextEncoder().encode(JSON.stringify(value));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

class SyntheticDB {
  db = new DatabaseSync(':memory:');
  constructor() { this.db.exec(base + '\n' + ddl); }
  prepare(sql) {
    const stmt = this.db.prepare(sql);
    function bind(...values) {
      // D1 accepts positional values for numbered SQLite placeholders.
      const args = /\?\d+/.test(sql) ? [Object.fromEntries(values.map((v, i) => ['?' + (i + 1), v]))] : values;
      return {
        bind,
        first: async () => stmt.get(...args) ?? null,
        all: async () => ({ results: stmt.all(...args) }),
        run: async () => ({ success: true, meta: stmt.run(...args) })
      };
    }
    return bind();
  }
}

class SyntheticBucket {
  store = new Map();
  reads = [];
  async get(key) {
    this.reads.push(key);
    const bytes = this.store.get(key);
    return bytes && { size: bytes.length, arrayBuffer: async () => Uint8Array.from(bytes).buffer,
      text: async () => new TextDecoder().decode(bytes) };
  }
  async put(key, bytes, options) {
    if (this.store.has(key) && options?.onlyIf?.etagDoesNotMatch === '*') return null;
    this.store.set(key, Uint8Array.from(bytes));
    return { key };
  }
}

export async function createOperatingFixture({ tenantSlug, doc, policy, author = 'writer', custodian = 'ops' }) {
  const { createOperatingOperator } = await import('./client_operating_operator.mjs');
  const DB = new SyntheticDB();
  const BUCKET = new SyntheticBucket();
  const env = { DB, BUCKET };
  const seedHash = digest(encode(doc));
  const seedKey = `clients/${tenantSlug}/seed.json`;
  await BUCKET.put(seedKey, encode(doc));
  DB.db.prepare('INSERT INTO client_tenants (tenant_slug, r2_key, sha256) VALUES (?,?,?)').run(tenantSlug, seedKey, seedHash);
  const operator = createOperatingOperator({ env, tenantSlug, author, custodian,
    evidence: async (kind, payload) => digest(encode(['synthetic', kind, payload])) });
  const root = await operator.init(policy);
  env.OPERATING_ROOTS = JSON.stringify({ [tenantSlug]: root });
  async function record(kind, payload) {
    const next = await operator.record(kind, payload, await operator.state());
    return next.rev;
  }
  return {
    env, seedHash, seedKey, operator,
    grant: grant => record('grant', grant),
    revoke: grantRev => record('revoke', { grantRev }),
    hold: () => record('hold', {}),
    withdraw: key => record('withdraw', { key }),
    async source(manifest) {
      await record('source', { manifest });
      return digest(encode(manifest));
    },
    decide: (decision, priorRev = null) => record('decision', { decision, priorRev }),
    state: operator.state,
    stage: version => operator.stage(version instanceof Uint8Array ? version : encode(version)),
    check: operator.check,
    promote: operator.promote,
    rollback: operator.rollback,
    read: access => loadClientOperating(env, tenantSlug, access, doc),
    async corrupt({ store, key, bytes }) {
      if (store === 'r2') {
        const path = `clients/${tenantSlug}/operating/versions/${key}.json`;
        if (bytes === null) BUCKET.store.delete(path);
        else BUCKET.store.set(path, Uint8Array.from(bytes));
      } else if (store === 'd1') {
        DB.db.exec('DROP TRIGGER operating_no_update; DROP TRIGGER operating_no_delete');
        try {
          if (bytes === null) DB.db.prepare('DELETE FROM client_operating_events WHERE tenant_slug=? AND rev=?').run(tenantSlug, key);
          else DB.db.prepare('UPDATE client_operating_events SET body=? WHERE tenant_slug=? AND rev=?')
            .run(new TextDecoder().decode(bytes), tenantSlug, key);
        } finally { DB.db.exec(ddl); }
      } else throw new Error('unknown synthetic store');
    },
    close: () => DB.db.close()
  };
}

// The simulation binds two independent decisions to the exact ordered evidence.
export const disclosureDigest = (releases, proposed) => digest(encode([releases, proposed]));

export function evaluateSyntheticDisclosure({ releases, proposed, finance, disclosure, access } = {}) {
  try {
    if (access?.ok !== true || !access.tenantSlug || !Array.isArray(access.allowedEntities) || !access.allowedEntities.includes('*') ||
        !(access.mode === 'platform_owner' || (access.mode === 'client_seat' && /^(owner|admin)$/i.test(access.role)))) return [];
    const sha = disclosureDigest(releases, proposed);
    const valid = (d, role) => d?.status === 'approved' && d.evidence === sha &&
      typeof d.reviewer === 'string' && d.reviewer.trim() === d.reviewer && d.reviewer.length > 0 &&
      d.grant?.active === true && d.grant.reviewer === d.reviewer && d.grant.role === role &&
      d.grant.tenant === access.tenantSlug;
    if (!valid(finance, 'finance') || !valid(disclosure, 'disclosure') || finance.reviewer === disclosure.reviewer) return [];
    if (!Array.isArray(releases) || !releases.every(Array.isArray) || !Array.isArray(proposed)) return [];
    const prior = releases.flat();
    const groups = prior.concat(proposed);
    if (!groups.every(g => Array.isArray(g.key) && g.key.length === 6 && g.key[0] === access.tenantSlug &&
        g.key.slice(0, 4).every(s => typeof s === 'string' && s.trim()) &&
        /^\d{4}-(0[1-9]|1[0-2])$/.test(g.key[3]) && g.key[4] === 'pay' && g.key[5] === null &&
        ['cost', 'workers', 'overtime', 'due'].includes(g.component) && Number.isSafeInteger(g.units) &&
        Array.isArray(g.members) && g.members.length && g.members.every(id => typeof id === 'string' && id.trim() && id.trim() === id) &&
        new Set(g.members).size === g.members.length && (g.component !== 'workers' || g.units === g.members.length))) return [];
    for (const release of [...releases, proposed]) {
      for (const workers of release.filter(g => g.component === 'workers')) {
        const roster = new Set(workers.members);
        if (release.some(g => JSON.stringify(g.key) === JSON.stringify(workers.key) &&
          g.members.some(id => !roster.has(id)))) return [];
      }
    }
    // Conservative: a group must be disjoint from every other release, component and filter,
    // except an exact repeat. Small or overlapping components can never authorize their totals.
    return proposed.filter(g => g.members.length >= 5 && groups.every(other =>
      JSON.stringify(g) === JSON.stringify(other) || !other.members.some(id => g.members.includes(id))))
      .map(({ key, component }) => ({ key, component }));
  } catch { return []; }
}
