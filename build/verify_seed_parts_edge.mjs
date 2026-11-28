// build/verify_seed_parts_edge.mjs - the Edge route for the records seed by year (functions/_lib/d1_store.js
// handleSeedGet, kinds `rhead` and `rpart`), called directly with a vault that records every key it is asked for.
//   - rhead?d=<hash of the whole records seed> and rpart?d=<hash of the year file> return that one object;
//   - a missing object is a 404 and nothing else is tried (no "latest": a device must never read a year of another
//     seed), and a head's hash is not a year file's;
//   - no hash, or one that is not ten lowercase hex characters, is refused before the vault is touched;
//   - a session is required, the demo sandbox is refused, a missing vault is a 503;
//   - core, records and industries answer as before (exact object first, then the latest), other kinds are refused.
// Usage: node build/verify_seed_parts_edge.mjs
import { handleSeedGet } from '../functions/_lib/d1_store.js';

let pass = 0, fail = 0;
const check = (cond, name, detail) => {
  if (cond) { pass++; console.log('ok    ' + name); }
  else { fail++; console.log('FAIL  ' + name + (detail !== undefined ? ' :: ' + JSON.stringify(detail).slice(0, 600) : '')); }
};

const HEAD_D = '0c17ea43b5', PART_D = '9be330599a';
const objects = new Map([
  [`seeds/parts/head.${HEAD_D}.json`, '{"v":1,"whole":"0c17ea43b5"}'],
  [`seeds/parts/part.${PART_D}.json`, '{"v":1,"k":"2026"}'],
  ['seeds/seed_core.json', '{"latest":"core"}'],
  ['seeds/seed_core.0123456789.json', '{"exact":"core"}'],
  ['seeds/seed_records.json', '{"latest":"records"}'],
  ['seeds/seed_industries.json', '{"latest":"industries"}'],
  // Decoys: nothing may ever fall back to these.
  ['seeds/seed_rhead.json', '{"decoy":1}'], ['seeds/seed_rpart.json', '{"decoy":1}'],
  ['seeds/parts/head.json', '{"decoy":1}'], ['seeds/parts/part.json', '{"decoy":1}']
]);
const asked = [];
const env = { BUCKET: { get: async key => { asked.push(key); return objects.has(key) ? { body: objects.get(key) } : null; } } };
const sess = { sub: 'u3', email: 'seat@example.test', role: 'Entry', companies: 'WTC' };
const req = (path, headers = {}) => new Request('https://isabisystems.com' + path, { headers });
async function get(kind, query = '', opts = {}) {
  asked.length = 0;
  const res = await handleSeedGet(req(`/app/api/seed/${kind}${query}`, opts.headers || {}), 'env' in opts ? opts.env : env, 'session' in opts ? opts.session : sess, kind);
  return { status: res.status, body: await res.text(), headers: res.headers, asked: asked.slice() };
}

let r = await get('rhead', `?d=${HEAD_D}`);
check(r.status === 200 && r.body === objects.get(`seeds/parts/head.${HEAD_D}.json`) && JSON.stringify(r.asked) === JSON.stringify([`seeds/parts/head.${HEAD_D}.json`]),
  '1a. rhead returns the head kept for that whole-seed hash, and asks the vault for that one key', r);
check(r.headers.get('Cache-Control') === 'private, no-store' && r.headers.get('X-Content-Type-Options') === 'nosniff' && /application\/json/.test(r.headers.get('Content-Type') || ''),
  '1b. answered private, no-store, as JSON');
r = await get('rpart', `?d=${PART_D}`);
check(r.status === 200 && r.body === objects.get(`seeds/parts/part.${PART_D}.json`) && JSON.stringify(r.asked) === JSON.stringify([`seeds/parts/part.${PART_D}.json`]),
  '1c. rpart returns the year file of that hash', r);
r = await get('rhead', `?d=${HEAD_D.toUpperCase()}`);
check(r.status === 200, '1d. the hash is read without regard to case, like the whole seeds', r.status);

r = await get('rhead', '?d=ffffffffff');
check(r.status === 404 && JSON.stringify(r.asked) === JSON.stringify(['seeds/parts/head.ffffffffff.json']), '2a. no head for that seed: 404, and nothing else was tried', r);
r = await get('rpart', '?d=ffffffffff');
check(r.status === 404 && JSON.stringify(r.asked) === JSON.stringify(['seeds/parts/part.ffffffffff.json']), '2b. no such year file: 404, and nothing else was tried', r);
r = await get('rpart', `?d=${HEAD_D}`);
check(r.status === 404, '2c. a head\'s hash is not a year file', r.status);
r = await get('rhead', `?d=${PART_D}`);
check(r.status === 404, '2d. a year file\'s hash is not a head', r.status);

for (const [label, q] of [['no hash', ''], ['an empty hash', '?d='], ['nine characters', '?d=0c17ea43b'], ['eleven characters', '?d=0c17ea43b55'],
  ['a path', '?d=' + encodeURIComponent('../seed_co')], ['not hex', '?d=zzzzzzzzzz'], ['a hash with a dot', '?d=0c17ea43.5']]) {
  for (const kind of ['rhead', 'rpart']) {
    r = await get(kind, q);
    check(r.status === 400 && r.asked.length === 0, `3. ${kind} with ${label}: refused before the vault is touched`, r);
  }
}

r = await get('rhead', `?d=${HEAD_D}`, { session: null });
check(r.status === 401 && r.asked.length === 0, '4a. no session: 401', r);
r = await get('rpart', `?d=${PART_D}`, { headers: { 'X-ISABI-Demo': '1' } });
check(r.status === 403 && r.asked.length === 0, '4b. the demo sandbox: 403', r);
r = await get('rhead', `?d=${HEAD_D}`, { env: {} });
check(r.status === 503, '4c. no vault: 503', r.status);

r = await get('core', '?d=0123456789');
check(r.status === 200 && r.body === '{"exact":"core"}', '5a. core with a hash the vault holds: that exact object, as before', r);
r = await get('core', '?d=fffffffff0');
check(r.status === 200 && r.body === '{"latest":"core"}' && r.asked.length === 2, '5b. core with a hash it does not hold: the latest, as before', r);
r = await get('records');
check(r.status === 200 && r.body === '{"latest":"records"}', '5c. records with no hash: the latest, as before', r);
r = await get('industries');
check(r.status === 200 && r.body === '{"latest":"industries"}', '5d. industries: as before', r);
for (const kind of ['parts', 'part', 'head', 'rheads', 'unknown', 'r']) {
  r = await get(kind, `?d=${HEAD_D}`);
  check(r.status === 400 && r.asked.length === 0, `5e. kind "${kind}" is refused`, r);
}

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
