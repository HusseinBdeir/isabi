// Private library for a custodian with exclusive writer credentials. No HTTP/CLI entry point.
// evidence(kind, payload) must verify independent records and return their private receipt digest.
import {
  applyEvent, canAppend, canonical, confirm, digest, emptyLedger, eventHash, project, readLedger,
  referenceHash, requireValid, validateTenant, verifyHistory, versionAt, versionPath
} from '../functions/_lib/client_operating_ledger.js';

const mutations = new Set(['grant', 'revoke', 'source', 'withdraw', 'decision', 'hold']);
const errors = new Set(['schema', 'pay', 'decision', 'history', 'unavailable', 'stale']);
const matches = (a, b) => b && a.rev === b.rev && a.eventHash === b.eventHash &&
  a.head === b.head && a.served === b.served;

const columns = '(tenant_slug,rev,prev_hash,kind,head,served,body,event_hash)';
const appendSQL = `INSERT INTO client_operating_events ${columns}
  SELECT tenant_slug,rev+1,event_hash,?5,?6,?7,?8,?9 FROM client_operating_events
  WHERE tenant_slug=?1 AND rev=?2 AND event_hash=?3 AND head IS ?4
    AND rev=(SELECT max(rev) FROM client_operating_events WHERE tenant_slug=?1)`;
const seedGuard = ` AND EXISTS (SELECT 1 FROM client_tenants WHERE tenant_slug=?1 AND sha256=?10 AND r2_key=?11)
  AND NOT EXISTS (SELECT 1 FROM client_workbooks WHERE tenant_slug=?1)`;

export function createOperatingOperator({ env, tenantSlug, author, custodian, evidence }) {
  validateTenant(tenantSlug);
  requireValid(typeof evidence === 'function' && author && author !== custodian);
  const state = async () => (await readLedger(env, tenantSlug)).state;

  async function append(log, kind, payload, head, served, recheck) {
    const before = log.state;
    const proof = await evidence(kind, structuredClone(payload), { tenantSlug, custodian, before: { ...before } });
    const body = canonical({ actor: custodian, at: Date.now(), evidence: proof, payload });
    const event = { tenant_slug: tenantSlug, rev: before.rev + 1, prev_hash: before.eventHash, kind, head, served, body };
    event.event_hash = await eventHash(event);
    await applyEvent(log, event);
    // Leave capacity for a terminal hold even at the pilot limits.
    requireValid(kind === 'hold' || (event.rev < 255 && log.length <= 1024 * 1024 - 1024));
    if (recheck) recheck();
    // The receipt and both pointers are one immutable row. No follow-up writes on a lost race.
    let result;
    if (kind === 'init') {
      result = await env.DB.prepare(`INSERT INTO client_operating_events ${columns}
        SELECT ?1,0,NULL,'init',NULL,NULL,?2,?3
        WHERE NOT EXISTS (SELECT 1 FROM client_operating_events WHERE tenant_slug=?1)`)
        .bind(tenantSlug, body, event.event_hash).run();
    } else {
      const args = [tenantSlug, before.rev, before.eventHash, before.head, kind, head, served, body, event.event_hash];
      if (log.seed) args.push(log.seed, `clients/${tenantSlug}/seed.json`);
      result = await env.DB.prepare(appendSQL + (log.seed ? seedGuard : '')).bind(...args).run();
    }
    requireValid(result?.success && result.meta?.changes === 1, 'stale');
    return log.state;
  }

  async function init(policy) {
    requireValid(!await env.BUCKET.get(`clients/${tenantSlug}/operating/current.json`));
    return (await append(emptyLedger(tenantSlug), 'init', { policy: structuredClone(policy), absent: true }, null, null)).eventHash;
  }

  async function record(kind, payload, expected) {
    requireValid(mutations.has(kind));
    const log = await readLedger(env, tenantSlug);
    requireValid(matches(log.state, expected), 'stale');
    return append(log, kind, structuredClone(payload), log.state.head, log.state.served);
  }

  async function stage(input) {
    requireValid(input instanceof Uint8Array, 'schema');
    const bytes = Uint8Array.from(input);
    const hash = await digest(bytes);
    const path = versionPath(tenantSlug, hash);
    await env.BUCKET.put(path, bytes, { onlyIf: { etagDoesNotMatch: '*' } });
    const object = await env.BUCKET.get(path);
    requireValid(object && await digest(new Uint8Array(await object.arrayBuffer())) === hash);
    return hash;
  }

  async function validate(action, hash, expected) {
    try {
      const log = await readLedger(env, tenantSlug);
      requireValid(matches(log.state, expected), 'stale');
      const rollback = action === 'rollback';
      const target = await verifyHistory(env, log, rollback ? hash : null);
      let version = target;
      if (!rollback) {
        const candidate = await versionAt(env, tenantSlug, hash);
        canAppend(log, candidate.size);
        version = candidate.version;
        requireValid(version.supersedes === log.state.head && !log.publications.has(hash), 'history');
      }
      const writer = rollback && hash ? log.publications.get(hash).author : author;
      const evaluate = () => version ? project(log, version, writer) : { ok: true, eligible: [] };
      await confirm(env, log);
      const { ok, eligible } = evaluate();
      if (action === 'check') return { ok, code: ok ? 'ok' : 'decision', eligible };
      requireValid(ok, 'decision');
      const head = rollback ? log.state.head : hash;
      const payload = rollback ? { target: hash } : {
        author, status: 'approved', first: log.state.head === null, previous: log.state.head,
        seed: log.seed, refs: await referenceHash(version), hash
      };
      const next = await append(log, action, payload, head, hash, () => requireValid(evaluate().ok, 'decision'));
      return { ok: true, code: 'ok', state: next };
    } catch (error) {
      const code = errors.has(error?.message) ? error.message : 'unavailable';
      if (action === 'check') return { ok: false, code, eligible: [] };
      return { ok: false, code, state: await state().catch(() => null) };
    }
  }

  return {
    init, record, state, stage,
    check: (hash, expected) => validate('check', hash, expected),
    promote: (hash, expected) => validate('publish', hash, expected),
    rollback: (hash, expected) => validate('rollback', hash, expected)
  };
}
