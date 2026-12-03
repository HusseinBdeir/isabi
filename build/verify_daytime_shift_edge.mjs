// Company Daytime Hours work shift (companyPolicyDefaults[co].daytime_shift) keeps its own LWW clock on the Edge:
// a stale save updating policy_group_id never overwrites a newer daytime_shift choice, an older entry carrying a newer
// daytime_shift updates only daytime_shift, malformed values are stripped, Sub-clocks 1/2/3/4 move independently,
// and cross-entity RLS blocks seats outside the company from changing its daytime_shift.
// Run: node build/verify_daytime_shift_edge.mjs
import { mergeCompanyPolicyDefaultEntry, mergeWorkSchedulesDocs, handleKvDoc } from '../functions/_lib/d1_store.js';

const results = [];
const check = (ok, label, detail = '') => { results.push(ok); console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}${ok ? '' : ' - ' + detail}`); };

const dtOld = { shift_id: 'day_8_4', updated_at: '2026-12-01T08:00:00.000Z' };
const dtNew = { shift_id: 'morning_7_3', updated_at: '2026-12-02T09:00:00.000Z' };
const stored = {
  company: 'WTC',
  group_id: 'pkg_a',
  updated_at: '2026-12-02T09:00:00.000Z',
  daytime_shift: dtNew
};

// 1. Stale save changes group_id (newer entry clock) while carrying an older daytime_shift -> newer daytime_shift stays.
const staleSave = {
  company: 'WTC',
  group_id: 'pkg_b',
  updated_at: '2026-12-03T10:00:00.000Z',
  daytime_shift: dtOld
};
const m1 = mergeCompanyPolicyDefaultEntry(stored, staleSave);
check(m1.group_id === 'pkg_b', '1a. Newer entry wins for its own fields (group_id)', JSON.stringify(m1));
check(JSON.stringify(m1.daytime_shift) === JSON.stringify(dtNew), '1b. Older daytime_shift carried by stale save does not overwrite stored choice', JSON.stringify(m1.daytime_shift));
check(Date.parse(m1.updated_at) > Date.parse(staleSave.updated_at), '1c. Container updated_at bumps past stale save so older clients converge', m1.updated_at);

// 2. Legacy app saving without daytime_shift preserves stored daytime_shift.
const m2 = mergeCompanyPolicyDefaultEntry(stored, {
  company: 'WTC',
  group_id: 'pkg_c',
  updated_at: '2026-12-04T10:00:00.000Z'
});
check(m2.group_id === 'pkg_c' && JSON.stringify(m2.daytime_shift) === JSON.stringify(dtNew), '2. Save omitting daytime_shift preserves stored daytime_shift', JSON.stringify(m2));

// 3. Newer daytime_shift on an older container updates only daytime_shift while keeping newer group_id.
const olderEntryNewerDt = {
  company: 'WTC',
  group_id: 'pkg_old',
  updated_at: '2026-11-30T10:00:00.000Z',
  daytime_shift: { shift_id: 'custom_day_1', updated_at: '2026-12-05T10:00:00.000Z' }
};
const m3 = mergeCompanyPolicyDefaultEntry(stored, olderEntryNewerDt);
check(m3.group_id === 'pkg_a', '3a. Stored group_id stays intact against older entry timestamp', JSON.stringify(m3));
check(m3.daytime_shift && m3.daytime_shift.shift_id === 'custom_day_1' && m3.daytime_shift.updated_at === '2026-12-05T10:00:00.000Z',
  '3b. Newer daytime_shift wins independently', JSON.stringify(m3.daytime_shift));

// 4. First daytime_shift stored + idempotent re-send changes nothing.
const m4 = mergeCompanyPolicyDefaultEntry(
  { company: 'WTC', group_id: 'pkg_a', updated_at: '2026-12-01T00:00:00.000Z' },
  { company: 'WTC', group_id: 'pkg_a', updated_at: '2026-12-01T08:00:00.000Z', daytime_shift: dtOld }
);
check(JSON.stringify(m4.daytime_shift) === JSON.stringify(dtOld), '4a. First daytime_shift is stored', JSON.stringify(m4));
const m4b = mergeCompanyPolicyDefaultEntry(m4, m4);
check(JSON.stringify(m4b) === JSON.stringify(m4), '4b. Identical entry re-send changes nothing', JSON.stringify(m4b));

// 5. Malformed daytime_shift values are ignored and stripped from invalid entries.
const m5a = mergeCompanyPolicyDefaultEntry(stored, { company: 'WTC', updated_at: '2026-12-06T10:00:00.000Z', daytime_shift: ['bad'] });
const m5b = mergeCompanyPolicyDefaultEntry(stored, { company: 'WTC', updated_at: '2026-12-06T10:00:00.000Z', daytime_shift: { shift_id: '', updated_at: '2099-01-01T00:00:00.000Z' } });
check(JSON.stringify(m5a.daytime_shift) === JSON.stringify(dtNew) && JSON.stringify(m5b.daytime_shift) === JSON.stringify(dtNew),
  '5. Malformed daytime_shift values never displace stored selection', JSON.stringify({ a: m5a.daytime_shift, b: m5b.daytime_shift }));

// 6. Holidays (Sub-clock 2) & att_capture (Sub-clock 3) stay intact when daytime_shift (Sub-clock 4) updates.
const hol = { years: { 2026: [{ hol: 'x', cal: 'other', name: 'X', start_date: '2026-12-25', end_date: '2026-12-25' }] }, people: {}, updated_at: '2026-12-02T12:00:00.000Z' };
const cap = { mode: 'selected', people: { 'zz ali': [{ from: '2026-12-01', to: '' }] }, updated_at: '2026-12-02T12:00:00.000Z' };
const m6 = mergeCompanyPolicyDefaultEntry(
  Object.assign({}, stored, { holidays: hol, att_capture: cap }),
  { company: 'WTC', updated_at: '2026-12-07T10:00:00.000Z', daytime_shift: { shift_id: 'afternoon_2_10', updated_at: '2026-12-07T10:00:00.000Z' } }
);
check(m6.daytime_shift && m6.daytime_shift.shift_id === 'afternoon_2_10'
  && JSON.stringify(m6.holidays) === JSON.stringify(hol)
  && JSON.stringify(m6.att_capture) === JSON.stringify(cap),
  '6. Sub-clock 4 moves independently without clobbering Sub-clocks 2 & 3', JSON.stringify(m6));

// 7. Full work-schedules merge enforces company-level RLS on companyPolicyDefaults[co].daytime_shift.
const prevWs = { shiftTypes: [], policyGroups: [], staffRules: {}, companyPolicyDefaults: { wtc: stored } };
const bbcSeat = { sub: 'u-bbc', id: 'u-bbc', role: 'Supervisor', companies: ['BBConstruction'] };
const crossAttempt = mergeWorkSchedulesDocs(prevWs, {
  companyPolicyDefaults: {
    wtc: { company: 'WTC', updated_at: '2099-01-01T00:00:00.000Z', daytime_shift: { shift_id: 'night_7_3', updated_at: '2099-01-01T00:00:00.000Z' } }
  }
}, bbcSeat, true);
check(crossAttempt.companyPolicyDefaults.wtc.daytime_shift.shift_id === 'morning_7_3',
  '7a. Cross-entity seat cannot alter WTC daytime_shift', JSON.stringify(crossAttempt.companyPolicyDefaults.wtc.daytime_shift));

const wtcSup = { sub: 'u-wtc', id: 'u-wtc', role: 'Supervisor', companies: ['WTC'] };
const ownAttempt = mergeWorkSchedulesDocs(prevWs, {
  companyPolicyDefaults: {
    wtc: { company: 'WTC', updated_at: '2026-12-08T00:00:00.000Z', daytime_shift: { shift_id: 'day_8_4', updated_at: '2026-12-08T00:00:00.000Z' } }
  }
}, wtcSup, true);
check(ownAttempt.companyPolicyDefaults.wtc.daytime_shift.shift_id === 'day_8_4',
  '7b. In-scope Supervisor seat updates WTC daytime_shift', JSON.stringify(ownAttempt.companyPolicyDefaults.wtc.daytime_shift));

// 8. handleKvDoc ('work_schedules') RBAC + validation parity for op: 'set_company_daytime_shift'
const kvStore = new Map([
  ['work_schedules', JSON.stringify({
    shiftTypes: [
      { id: 'sh_void_edge', company: 'WTC', name: 'Voided Shift', start_time: '09:00', end_time: '17:00', voided: true, updated_at: '2026-12-01T00:00:00.000Z' }
    ],
    policyGroups: [],
    staffRules: {},
    companyPolicyDefaults: { wtc: stored }
  })]
]);
const mockUsers = [
  { id: 'u-entry', email: 'entry@test.local', role: 'Entry', companies: ['WTC'], status: 'Active' },
  { id: 'u-bbc', email: 'bbc@test.local', role: 'Entry & Supervisor', companies: ['BBConstruction'], status: 'Active' },
  { id: 'u-wtc', email: 'wtc@test.local', role: 'Entry & Supervisor', companies: ['WTC'], status: 'Active' }
];
const mockEnv = {
  DB: {
    prepare(sql) {
      let args = [];
      const stmt = {
        bind(...a) { args = a; return stmt; },
        async first() {
          if (/FROM users WHERE id =/i.test(sql)) return mockUsers.find(u => u.id === args[0]) || null;
          if (/FROM users WHERE lower\(email\)/i.test(sql)) return mockUsers.find(u => u.email === String(args[0] || '').toLowerCase()) || null;
          if (/FROM edge_kv_store WHERE doc_key =/i.test(sql)) {
            const key = args.length ? args[0] : (/'([^']+)'/.exec(sql) || [])[1];
            const val = kvStore.get(key);
            return val !== undefined ? { payload_json: val, updated_at: '2026-12-01T00:00:00.000Z' } : null;
          }
          return null;
        },
        async run() {
          if (/INSERT INTO edge_kv_store/i.test(sql)) {
            kvStore.set(args[0], args[1]);
          }
          return { success: true };
        },
        async all() { return { results: [] }; }
      };
      return stmt;
    }
  }
};
const postKv = (session, body) => handleKvDoc(
  new Request('https://isabisystems.com/api/work_schedules', { method: 'POST', headers: { 'Content-Type': 'application/json' } }),
  mockEnv,
  session,
  'work_schedules',
  'work_schedules',
  body
);

const entryRes = await postKv(
  { sub: 'u-entry', id: 'u-entry', email: 'entry@test.local', role: 'Entry', companies: ['WTC'] },
  {
    op: 'set_company_daytime_shift',
    company: 'WTC',
    shift_id: 'day_8_4',
    work_schedules: { companyPolicyDefaults: { wtc: { company: 'WTC', updated_at: '2026-12-09T00:00:00.000Z', daytime_shift: { shift_id: 'day_8_4', updated_at: '2026-12-09T00:00:00.000Z' } } } }
  }
);
check(entryRes.status === 403, '8a. Non-writer Entry seat rejected with 403 on set_company_daytime_shift', `status=${entryRes.status}`);

const bbcCrossRes = await postKv(
  { sub: 'u-bbc', id: 'u-bbc', email: 'bbc@test.local', role: 'Entry & Supervisor', companies: ['BBConstruction'] },
  {
    op: 'set_company_daytime_shift',
    companies: ['BBConstruction', 'WTC'],
    shift_id: 'day_8_4',
    work_schedules: { companyPolicyDefaults: { wtc: { company: 'WTC', updated_at: '2026-12-09T00:00:00.000Z', daytime_shift: { shift_id: 'day_8_4', updated_at: '2026-12-09T00:00:00.000Z' } } } }
  }
);
check(bbcCrossRes.status === 403, '8b. Cross-entity Supervisor companies[] list rejected with 403 on set_company_daytime_shift', `status=${bbcCrossRes.status}`);

const blankShiftRes = await postKv(
  { sub: 'u-wtc', id: 'u-wtc', email: 'wtc@test.local', role: 'Entry & Supervisor', companies: ['WTC'] },
  {
    op: 'set_company_daytime_shift',
    company: 'WTC',
    shift_id: '   ',
    work_schedules: { companyPolicyDefaults: { wtc: { company: 'WTC', updated_at: '2026-12-09T00:00:00.000Z' } } }
  }
);
const voidShiftRes = await postKv(
  { sub: 'u-wtc', id: 'u-wtc', email: 'wtc@test.local', role: 'Entry & Supervisor', companies: ['WTC'] },
  {
    op: 'set_company_daytime_shift',
    company: 'WTC',
    shift_id: 'sh_void_edge',
    work_schedules: { companyPolicyDefaults: { wtc: { company: 'WTC', updated_at: '2026-12-09T00:00:00.000Z', daytime_shift: { shift_id: 'sh_void_edge', updated_at: '2026-12-09T00:00:00.000Z' } } } }
  }
);
check(blankShiftRes.status === 400 && voidShiftRes.status === 400,
  '8c. Blank or voided shift_id rejected with 400 by handleKvDoc', `blank=${blankShiftRes.status}, void=${voidShiftRes.status}`);

const okWtcRes = await postKv(
  { sub: 'u-wtc', id: 'u-wtc', email: 'wtc@test.local', role: 'Entry & Supervisor', companies: ['WTC'] },
  {
    op: 'set_company_daytime_shift',
    company: 'WTC',
    shift_id: 'day_8_4',
    work_schedules: { companyPolicyDefaults: { wtc: { company: 'WTC', updated_at: '2026-12-09T00:00:00.000Z', daytime_shift: { shift_id: 'day_8_4', updated_at: '2026-12-09T00:00:00.000Z' } } } }
  }
);
const storedAfterOk = JSON.parse(kvStore.get('work_schedules'));
check(okWtcRes.status === 200 && storedAfterOk.companyPolicyDefaults.wtc.daytime_shift.shift_id === 'day_8_4',
  '8d. Valid in-scope Supervisor persists WTC daytime_shift with 200', JSON.stringify({ status: okWtcRes.status, dt: storedAfterOk.companyPolicyDefaults.wtc.daytime_shift }));

const failed = results.filter(x => !x).length;
console.log(`\n${failed ? 'FAIL' : 'PASS'}: ${results.length - failed}/${results.length} checks`);
process.exit(failed ? 1 : 0);
