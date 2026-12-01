// Who uses the attendance machine (companyPolicyDefaults[co].att_capture) keeps its own clock on the Edge: a
// device that saves another field of the business's entry from an older copy never puts back an older choice
// of people, a newer choice is taken even when the entry itself is older, and a seat of another company cannot
// change it. The holiday selection and the policy timeline keep their own clocks beside it.
// Run: node build/verify_att_capture_edge.mjs
import { mergeCompanyPolicyDefaultEntry, mergeWorkSchedulesDocs } from '../functions/_lib/d1_store.js';

const results = [];
const check = (ok, label, detail = '') => { results.push(ok); console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}${ok ? '' : ' - ' + detail}`); };

const capOld = { mode: 'selected', people: { 'zz ali': [{ from: '2026-12-01', to: '' }] }, updated_at: '2026-12-01T08:00:00.000Z' };
const capNew = { mode: 'selected', people: { 'zz ali': [{ from: '2026-12-01', to: '' }], 'zz nour': [{ from: '2026-12-02', to: '' }] }, updated_at: '2026-12-02T09:00:00.000Z' };
const stored = { company: 'WTC', group_id: 'pkg_a', updated_at: '2026-12-02T09:00:00.000Z', att_capture: capNew };

// 1. A stale device changes the default policy group (newer entry clock) and still carries the older choice.
const staleSave = { company: 'WTC', group_id: 'pkg_b', updated_at: '2026-12-03T10:00:00.000Z', att_capture: capOld };
const m1 = mergeCompanyPolicyDefaultEntry(stored, staleSave);
check(m1.group_id === 'pkg_b', '1a. The newer entry wins for its own fields (default policy group)', JSON.stringify(m1));
check(JSON.stringify(m1.att_capture) === JSON.stringify(capNew), '1b. The older choice of people it carried does not replace the stored one', JSON.stringify(m1.att_capture));
check(Date.parse(m1.updated_at) > Date.parse(staleSave.updated_at), '1c. The entry clock moves past the stale save so devices take the kept choice', m1.updated_at);

// 2. An app that does not know the field saves the entry without it: the stored choice stays.
const m2 = mergeCompanyPolicyDefaultEntry(stored, { company: 'WTC', group_id: 'pkg_c', updated_at: '2026-12-04T10:00:00.000Z' });
check(m2.group_id === 'pkg_c' && JSON.stringify(m2.att_capture) === JSON.stringify(capNew), '2. A save without the field keeps the stored choice', JSON.stringify(m2));

// 3. A newer choice arrives on an entry whose own clock is older: the choice is taken, the rest stays.
const olderEntryNewerCap = { company: 'WTC', group_id: 'pkg_old', updated_at: '2026-11-30T10:00:00.000Z',
  att_capture: Object.assign({}, capNew, { mode: 'all', updated_at: '2026-12-05T10:00:00.000Z' }) };
const m3 = mergeCompanyPolicyDefaultEntry(stored, olderEntryNewerCap);
check(m3.group_id === 'pkg_a', '3a. The stored entry keeps its own fields against an older entry', JSON.stringify(m3));
check(m3.att_capture && m3.att_capture.mode === 'all' && m3.att_capture.updated_at === '2026-12-05T10:00:00.000Z', '3b. The newer choice is taken', JSON.stringify(m3.att_capture));

// 4. First choice on an entry that had none; and the same choice sent twice changes nothing.
const m4 = mergeCompanyPolicyDefaultEntry({ company: 'WTC', group_id: 'pkg_a', updated_at: '2026-12-01T00:00:00.000Z' },
  { company: 'WTC', group_id: 'pkg_a', updated_at: '2026-12-01T08:00:00.000Z', att_capture: capOld });
check(JSON.stringify(m4.att_capture) === JSON.stringify(capOld), '4a. A first choice is stored', JSON.stringify(m4));
const m4b = mergeCompanyPolicyDefaultEntry(m4, m4);
check(JSON.stringify(m4b) === JSON.stringify(m4), '4b. The same entry sent again changes nothing', JSON.stringify(m4b));

// 5. A malformed choice (not an object) from a device never displaces a stored one.
const m5 = mergeCompanyPolicyDefaultEntry(stored, { company: 'WTC', updated_at: '2026-12-06T10:00:00.000Z', att_capture: ['x'] });
check(JSON.stringify(m5.att_capture) === JSON.stringify(capNew), '5. A choice that is not an object does not replace the stored one', JSON.stringify(m5.att_capture));

// 6. The holiday selection and the choice of people move independently.
const hol = { years: { 2026: [{ hol: 'x', cal: 'other', name: 'X', start_date: '2026-12-25', end_date: '2026-12-25' }] }, people: {}, updated_at: '2026-12-02T12:00:00.000Z' };
const m6 = mergeCompanyPolicyDefaultEntry(Object.assign({}, stored, { holidays: hol }),
  { company: 'WTC', updated_at: '2026-12-07T10:00:00.000Z', att_capture: Object.assign({}, capNew, { updated_at: '2026-12-07T10:00:00.000Z', mode: 'all' }) });
check(m6.att_capture.mode === 'all' && JSON.stringify(m6.holidays) === JSON.stringify(hol), '6. A newer choice of people leaves the stored holiday selection alone', JSON.stringify(m6));

// 7. Through the whole work-schedules merge, a seat of another company cannot change WTC's choice.
const prevWs = { shiftTypes: [], policyGroups: [], staffRules: {}, companyPolicyDefaults: { wtc: stored } };
const bbcSeat = { sub: 'u-bbc', id: 'u-bbc', role: 'Supervisor', companies: ['BBConstruction'] };
const planted = mergeWorkSchedulesDocs(prevWs, { companyPolicyDefaults: {
  wtc: { company: 'WTC', updated_at: '2099-01-01T00:00:00.000Z', att_capture: { mode: 'all', people: {}, updated_at: '2099-01-01T00:00:00.000Z' } }
} }, bbcSeat, true);
check(JSON.stringify(planted.companyPolicyDefaults.wtc.att_capture) === JSON.stringify(capNew), '7. A seat without access to the business cannot change who uses its machine', JSON.stringify(planted.companyPolicyDefaults.wtc));
const wtcSeat = { sub: 'u-wtc', id: 'u-wtc', role: 'Supervisor', companies: ['WTC'] };
const own = mergeWorkSchedulesDocs(prevWs, { companyPolicyDefaults: {
  wtc: { company: 'WTC', updated_at: '2026-12-08T00:00:00.000Z', att_capture: { mode: 'all', people: capNew.people, updated_at: '2026-12-08T00:00:00.000Z' } }
} }, wtcSeat, true);
check(own.companyPolicyDefaults.wtc.att_capture.mode === 'all', '8. A seat of the business that may void changes it', JSON.stringify(own.companyPolicyDefaults.wtc));

// 9. The change takes machine rows out of attendance (voids) on the next device that may void, so a seat of the
// business without void rights never changes it, whatever its app sends; its other fields are still taken.
const emptyChoice = { mode: 'selected', people: {}, updated_at: '2099-01-01T00:00:00.000Z' };
const entrySeat = { sub: 'u-entry', id: 'u-entry', role: 'Entry', companies: ['WTC'] };
const customNoVoid = { sub: 'u-cust', id: 'u-cust', role: 'Custom', companies: ['WTC'],
  custom_perms: { rights: { modify_data: true, modify_text: true, enter_master: true, enter_payroll_jv: true, void_data: false } } };
for (const [label, seat] of [['an Entry seat', entrySeat], ['a Custom seat with modify rights and no void right', customNoVoid]]) {
  const r9 = mergeWorkSchedulesDocs(prevWs, { companyPolicyDefaults: {
    wtc: { company: 'WTC', group_id: 'pkg_z', updated_at: '2099-01-01T00:00:00.000Z', att_capture: emptyChoice }
  } }, seat, true);
  const e9 = r9.companyPolicyDefaults.wtc;
  check(JSON.stringify(e9.att_capture) === JSON.stringify(capNew) && e9.group_id === 'pkg_z', `9. ${label} cannot change who uses the machine (its other fields are taken)`, JSON.stringify(e9));
}
const first9 = mergeWorkSchedulesDocs({ shiftTypes: [], policyGroups: [], staffRules: {}, companyPolicyDefaults: { wtc: { company: 'WTC', group_id: 'pkg_a', updated_at: '2026-12-01T00:00:00.000Z' } } },
  { companyPolicyDefaults: { wtc: { company: 'WTC', group_id: 'pkg_a', updated_at: '2026-12-02T00:00:00.000Z', att_capture: emptyChoice } } }, entrySeat, true);
check(!first9.companyPolicyDefaults.wtc.att_capture, '10. A seat without void rights cannot store a first choice either', JSON.stringify(first9.companyPolicyDefaults.wtc));
const customVoid = Object.assign({}, customNoVoid, { sub: 'u-cust2', id: 'u-cust2', custom_perms: { rights: Object.assign({}, customNoVoid.custom_perms.rights, { void_data: true }) } });
const ok9 = mergeWorkSchedulesDocs(prevWs, { companyPolicyDefaults: {
  wtc: { company: 'WTC', updated_at: '2099-01-01T00:00:00.000Z', att_capture: emptyChoice }
} }, customVoid, true);
check(ok9.companyPolicyDefaults.wtc.att_capture.updated_at === emptyChoice.updated_at, '11. The same Custom seat with the void right changes it', JSON.stringify(ok9.companyPolicyDefaults.wtc.att_capture));
const sys9 = mergeWorkSchedulesDocs(prevWs, { companyPolicyDefaults: { wtc: { company: 'WTC', updated_at: '2099-01-01T00:00:00.000Z', att_capture: emptyChoice } } }, null, false);
check(sys9.companyPolicyDefaults.wtc.att_capture.updated_at === emptyChoice.updated_at, '12. A system merge (no session) is not held back', JSON.stringify(sys9.companyPolicyDefaults.wtc.att_capture));

const failed = results.filter(x => !x).length;
console.log(`\n${failed ? 'FAIL' : 'PASS'}: ${results.length - failed}/${results.length} checks`);
process.exit(failed ? 1 : 0);
