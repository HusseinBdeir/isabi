// build/verify_perk_pay_edge.mjs
// Edge merge: perk amounts (perk_rates) survive an older app's save, only payroll-dollar seats change them, and
// posted perk months (companyPolicyDefaults[co].perk_postings) merge month by month (first posting, re-post by rev).
// Usage: node build/verify_perk_pay_edge.mjs
import { mergeWorkSchedulesDocs, keepGroupPerkPayFields, mergePerkPostings, sessionHasPayrollDollars, sessionIsOwner, guardIncomingPerkPostings } from '../functions/_lib/d1_store.js';

let fails = 0;
const check = (cond, name, detail = '') => {
  console.log(`${cond ? 'ok  ' : 'FAIL'}  ${name}${detail ? ' - ' + detail : ''}`);
  if (!cond) fails += 1;
};

const rates = [{ id: 'pkr_meal_allowance_20261101', perk: 'Meal Allowance', basis: 'day', usd: 4, lbp: 0, start_date: '2026-09-01', end_date: '' }];
const plog = [{ date: '2000-01-01', perks: ['Site Transport'], group_id: '', shift_id: '' }, { date: '2026-09-01', perks: ['Site Transport', 'Meal Allowance'], group_id: '', shift_id: '' }];
const prevWs = {
  shiftTypes: [],
  staffRules: {},
  companyPolicyDefaults: {},
  policyGroups: [{ id: 'pkg_a', name: 'A', perks: ['Site Transport', 'Meal Allowance'], perk_rates: rates, perks_log: plog, updated_at: '2026-09-29T10:00:00.000Z' }]
};

// 1. Older app saves the group (newer clock) without the fields: both are kept.
const oldSave = { policyGroups: [{ id: 'pkg_a', name: 'A renamed', perks: ['Site Transport', 'Meal Allowance'], updated_at: '2026-09-29T11:00:00.000Z' }] };
const m1 = mergeWorkSchedulesDocs(prevWs, oldSave, null, false);
const g1 = (m1.policyGroups || []).find(g => g.id === 'pkg_a') || {};
check(g1.name === 'A renamed', '1a. newer save of the group is taken');
check(JSON.stringify(g1.perk_rates) === JSON.stringify(rates), '1b. perk_rates kept when the save leaves the field out', JSON.stringify(g1.perk_rates));

// 2. Newer app sends the fields: they are taken as sent (an empty list stops the amounts).
const newSave = { policyGroups: [{ id: 'pkg_a', name: 'A', perks: ['Site Transport'], perk_rates: [], perks_log: plog, updated_at: '2026-09-29T12:00:00.000Z' }] };
const m2 = mergeWorkSchedulesDocs(prevWs, newSave, null, false);
const g2 = (m2.policyGroups || []).find(g => g.id === 'pkg_a') || {};
check(Array.isArray(g2.perk_rates) && g2.perk_rates.length === 0, '2. an explicit empty perk_rates list is taken');

// 3. Older save with an older clock is still ignored as before.
const staleSave = { policyGroups: [{ id: 'pkg_a', name: 'Stale', updated_at: '2026-09-28T10:00:00.000Z' }] };
const m3 = mergeWorkSchedulesDocs(prevWs, staleSave, null, false);
const g3 = (m3.policyGroups || []).find(g => g.id === 'pkg_a') || {};
check(g3.name === 'A' && g3.perk_rates.length === 1, '3. an older save is still ignored');

// 4. Helper leaves a group with no stored fields alone; a new group passes through.
check(keepGroupPerkPayFields(null, { id: 'x' }).id === 'x' && !('perk_rates' in keepGroupPerkPayFields({ id: 'x' }, { id: 'x' })), '4. no stored fields: nothing added');

// 5. Seat rights: a seat without payroll dollar rights never changes perk amounts or posted perk months.
const OWNER = { role: 'Full Access (Owner)', companies: '*', status: 'Active' };
const SALES = { role: 'Sales Entry', companies: '*', status: 'Active' };
check(sessionHasPayrollDollars(OWNER) && !sessionHasPayrollDollars(SALES), '5a. probe seats: Owner has payroll dollars, Sales Entry has not');
const editedRates = [{ id: 'y', perk: 'Meal Allowance', basis: 'day', usd: 40, lbp: 0, start_date: '2026-09-01', end_date: '' }];
const salesSave = { policyGroups: [{ id: 'pkg_a', name: 'A', perks: ['Site Transport', 'Meal Allowance'], perk_rates: editedRates, updated_at: '2026-09-29T13:00:00.000Z' }] };
const g5 = (mergeWorkSchedulesDocs(prevWs, salesSave, SALES, false).policyGroups || []).find(g => g.id === 'pkg_a') || {};
check(JSON.stringify(g5.perk_rates) === JSON.stringify(rates), '5b. Sales Entry seat: stored perk amounts kept', JSON.stringify(g5.perk_rates));
const g5o = (mergeWorkSchedulesDocs(prevWs, salesSave, OWNER, false).policyGroups || []).find(g => g.id === 'pkg_a') || {};
check(JSON.stringify(g5o.perk_rates) === JSON.stringify(editedRates), '5c. Owner seat: amounts changed');

// 6. Posted perk months: month by month, first posting wins, a higher rev (re-post) replaces it; rights apply.
const postA = { posted_at: '2026-10-02T08:00:00.000Z', posted_by: 'a', rev: 1, people: { x: { staff: 'X', total: 96 } } };
const postB = { posted_at: '2026-10-02T09:00:00.000Z', posted_by: 'b', rev: 1, people: { x: { staff: 'X', total: 90 } } };
const postR = { posted_at: '2026-10-05T09:00:00.000Z', posted_by: 'owner', rev: 2, people: { x: { staff: 'X', total: 100 } } };
check(mergePerkPostings({ '2026-09': postB }, { '2026-09': postA })['2026-09'] === postA, '6a. same rev: the earlier posting wins, either order');
check(mergePerkPostings({ '2026-09': postA }, { '2026-09': postR })['2026-09'] === postR, '6b. a re-post (higher rev) replaces it');
const m6 = mergePerkPostings({ '2026-08': postA }, { '2026-09': postB });
check(Boolean(m6['2026-08'] && m6['2026-09']), '6c. months from both sides are kept');
const wsPost = { shiftTypes: [], staffRules: {}, policyGroups: [], companyPolicyDefaults: { wtc: { group_id: 'pkg_a', company: 'WTC', updated_at: '2026-10-01T00:00:00.000Z', perk_postings: { '2026-09': postA } } } };
const olderClient = { companyPolicyDefaults: { wtc: { group_id: 'pkg_b', company: 'WTC', updated_at: '2026-10-03T00:00:00.000Z' } } };
const d6 = mergeWorkSchedulesDocs(wsPost, olderClient, OWNER, false).companyPolicyDefaults.wtc;
check(d6.group_id === 'pkg_b' && d6.perk_postings && d6.perk_postings['2026-09'] === postA, '6d. a newer entry without postings keeps the posted months');
const salesPost = { companyPolicyDefaults: { wtc: { group_id: 'pkg_a', company: 'WTC', updated_at: '2026-10-04T00:00:00.000Z', perk_postings: { '2026-09': postR } } } };
const d6s = mergeWorkSchedulesDocs(wsPost, salesPost, SALES, false).companyPolicyDefaults.wtc;
check(d6s.perk_postings['2026-09'] === postA, '6e. Sales Entry seat cannot re-post a month');
const d6o = mergeWorkSchedulesDocs(wsPost, salesPost, OWNER, false).companyPolicyDefaults.wtc;
check(d6o.perk_postings['2026-09'].rev === 2 && d6o.perk_postings['2026-09'].people === postR.people, '6f. Owner re-post is taken');

// 7. A posting sent from a device with an older copy of the entry (stale group, older clock) never moves the
//    default group; its new month is still taken.
const stored7 = { shiftTypes: [], staffRules: {}, policyGroups: [], companyPolicyDefaults: { wtc: { group_id: 'pkg_b', company: 'WTC', updated_at: '2026-10-03T00:00:00.000Z', perk_postings: { '2026-08': postA } } } };
const staleDevice = { companyPolicyDefaults: { wtc: { group_id: 'pkg_a', company: 'WTC', updated_at: '2026-10-01T00:00:00.000Z', perk_postings: { '2026-09': postB } } } };
const d7 = mergeWorkSchedulesDocs(stored7, staleDevice, OWNER, false).companyPolicyDefaults.wtc;
check(d7.group_id === 'pkg_b' && d7.perk_postings['2026-09'].people === postB.people && d7.perk_postings['2026-08'] === postA, '7. stale device posting: default group kept, new month taken', JSON.stringify({ g: d7.group_id }));

// 8. A payroll seat that is not the Owner posts a new month but cannot replace a posted one.
const SUPER = { role: 'Supervisor', companies: '*', status: 'Active' };
const superHasPay = sessionHasPayrollDollars(SUPER) && !sessionIsOwner(SUPER);
const superSave = { companyPolicyDefaults: { wtc: { group_id: 'pkg_a', company: 'WTC', updated_at: '2026-10-04T00:00:00.000Z', perk_postings: { '2026-09': postR, '2026-10': postB } } } };
const d8 = mergeWorkSchedulesDocs(wsPost, superSave, SUPER, false).companyPolicyDefaults.wtc;
check(superHasPay && d8.perk_postings['2026-09'] === postA && d8.perk_postings['2026-10'].people === postB.people, '8. Supervisor: new month posted, posted month not replaced', JSON.stringify({ superHasPay }));

// 9. Same-rev postings from a non-Owner follow the merge rule (the earlier one), as every device picks it.
const stored9 = { shiftTypes: [], staffRules: {}, policyGroups: [], companyPolicyDefaults: { wtc: { group_id: 'pkg_a', company: 'WTC', updated_at: '2026-10-01T00:00:00.000Z', perk_postings: { '2026-09': postB } } } };
const early9 = { companyPolicyDefaults: { wtc: { group_id: 'pkg_a', company: 'WTC', updated_at: '2026-10-01T00:00:00.000Z', perk_postings: { '2026-09': postA } } } };
const d9 = mergeWorkSchedulesDocs(stored9, early9, SUPER, false).companyPolicyDefaults.wtc;
check(d9.perk_postings['2026-09'] === postB, '9. a month the server holds is kept against a same-rev posting, whatever time it claims');

// 10. An entry sent with postings only (no clock) never moves the stored clock or default group.
const stored10 = { shiftTypes: [], staffRules: {}, policyGroups: [], companyPolicyDefaults: { wtc: { group_id: 'pkg_b', company: 'WTC', updated_at: '2026-10-03T00:00:00.000Z', holidays: { years: {}, people: {}, updated_at: '2026-10-02T00:00:00.000Z' } } } };
const bare10 = { companyPolicyDefaults: { wtc: { company: 'WTC', perk_postings: { '2026-09': postA } } } };
const d10 = mergeWorkSchedulesDocs(stored10, bare10, OWNER, false).companyPolicyDefaults.wtc;
check(d10.updated_at === '2026-10-03T00:00:00.000Z' && d10.group_id === 'pkg_b' && d10.perk_postings['2026-09'].people === postA.people, '10. postings-only entry: clock and default group unchanged, month taken', JSON.stringify({ u: d10.updated_at, g: d10.group_id }));

// 11. Forged or premature postings from a payroll seat that is not the Owner.
const stored11 = { shiftTypes: [], staffRules: {}, policyGroups: [], companyPolicyDefaults: { wtc: { group_id: 'pkg_a', company: 'WTC', updated_at: '2026-10-01T00:00:00.000Z', perk_postings: {
  '2026-08': { posted_at: '2026-09-20T09:00:00.000Z', rev: 2, people: { x: { staff: 'X', total: 100 } } },
  '2026-09': postB
} } } };
const forged = { companyPolicyDefaults: { wtc: { group_id: 'pkg_a', company: 'WTC', updated_at: '2026-10-01T00:00:00.000Z', perk_postings: {
  '2026-08': { posted_at: '2026-09-01T00:00:00.000Z', rev: 2, people: { x: { staff: 'X', total: 900 } } },
  '2026-09': { posted_at: '2000-01-01T00:00:00.000Z', rev: 1, people: { x: { staff: 'X', total: 900 } } }
} } } };
const d11 = mergeWorkSchedulesDocs(stored11, forged, SUPER, false).companyPolicyDefaults.wtc.perk_postings;
check(d11['2026-08'].people.x.total === 100, '11a. a re-posted month (rev 2) cannot be replaced by a non-Owner at the same rev with an earlier time');
check(d11['2026-09'] === postB, '11b. a first posting that claims a time before the month ended is refused');
const nowYm = new Date().toISOString().slice(0, 7);
const early = { companyPolicyDefaults: { wtc: { group_id: 'pkg_a', company: 'WTC', updated_at: '2026-10-01T00:00:00.000Z', perk_postings: { [nowYm]: postA } } } };
const d11c = mergeWorkSchedulesDocs(stored11, early, OWNER, false).companyPolicyDefaults.wtc.perk_postings;
check(!d11c[nowYm], '11c. the month in progress is never posted, even by the Owner');

// 12. Back-dated to the 1st of the next month, a first posting with a raised rev, a rev that is not a number.
const backDated = { companyPolicyDefaults: { wtc: { group_id: 'pkg_a', company: 'WTC', updated_at: '2026-10-01T00:00:00.000Z', perk_postings: {
  '2026-09': { posted_at: '2026-10-01T00:00:00.000Z', rev: 1, people: { x: { staff: 'X', total: 900 } } }
} } } };
const d12a = mergeWorkSchedulesDocs(stored11, backDated, SUPER, false).companyPolicyDefaults.wtc.perk_postings;
check(d12a['2026-09'] === postB, '12a. a first posting back-dated to the 1st of the next month does not replace the stored month');
const bumped = { companyPolicyDefaults: { wtc: { group_id: 'pkg_a', company: 'WTC', updated_at: '2026-10-01T00:00:00.000Z', perk_postings: {
  '2026-07': { posted_at: '2026-08-02T00:00:00.000Z', rev: 5, people: {} },
  '2026-06': { posted_at: '2026-07-02T00:00:00.000Z', rev: '1e400', people: {} }
} } } };
const d12b = mergeWorkSchedulesDocs(stored11, bumped, SUPER, false).companyPolicyDefaults.wtc.perk_postings;
check(d12b['2026-07'] && d12b['2026-07'].rev === 1, '12b. a non-Owner first posting is taken at rev 1');
check(!d12b['2026-06'], '12c. a rev that is not a finite number is refused');
check(guardIncomingPerkPostings({ '2026-09': postB }, { '2026-09': { posted_at: '2026-10-05T00:00:00.000Z', rev: 2, people: {} } }, true)['2026-09'].rev === 2, '12d. the Owner Post Again (higher rev) is taken');

// 13. The server stamps an accepted posting with its own clock and the signed-in seat; malformed postings are refused.
const t0 = new Date().toISOString();
const g13 = guardIncomingPerkPostings({}, { '2026-07': { posted_at: '2000-01-01T00:00:00.000Z', posted_by: 'Owner', rev: 1, people: {} } }, false, Date.now(), 'Probe Seat');
check(g13['2026-07'].posted_at >= t0 && g13['2026-07'].posted_by === 'Probe Seat', '13a. accepted posting carries the server time and the signed-in seat');
const g13b = guardIncomingPerkPostings({}, {
  '2025-13': { rev: 1, people: {} },
  '2026-05': { rev: 1, people: { x: { lines: [{ perk: 'P', basis: 'day', usd_rate: 0, lbp_rate: 1000000, fx: 0, units: 1 }] } } },
  '2026-04': { rev: 1, people: { x: { lines: [{ perk: 'P', basis: 'day', usd_rate: 5, lbp_rate: 0, units: 1, days: [2] }] } } }
}, true, Date.now(), 'Owner');
check(Object.keys(g13b).length === 0, '13b. malformed postings refused (month 13, LBP without a positive rate, a day above 1)');

const g13c = guardIncomingPerkPostings({}, {
  '2026-03': { rev: 1, people: { x: { lines: [{ perk: 'P', basis: 'day', usd_rate: 5, units: -10 }] } } },
  '2026-02': { rev: 1, people: { x: { lines: [{ perk: 'P', basis: 'month', usd_rate: 30, units: 1, day_div: 0.0001, days: [1] }] } } },
  '2026-01': { rev: 1, people: null },
  '2025-12': { rev: 1, people: { x: { lines: [{ perk: 'P', basis: 'day', usd_rate: [5], units: 1 }] } } }
}, true, Date.now(), 'Owner');
check(Object.keys(g13c).length === 0, '13c. refused: negative units, a day divisor below 1, people null, a rate that is not a number');

// 14. The sync path guards twice in one request (merged doc, then the work_schedules row): both copies carry
//     the same stamp, and the read merge of the two is that same copy.
const req = Object.assign({}, SUPER);
const base14 = { shiftTypes: [], staffRules: {}, policyGroups: [], companyPolicyDefaults: { wtc: { group_id: 'pkg_a', company: 'WTC', updated_at: '2026-10-01T00:00:00.000Z' } } };
const inc14 = { companyPolicyDefaults: { wtc: { group_id: 'pkg_a', company: 'WTC', updated_at: '2026-10-01T00:00:00.000Z', perk_postings: { '2026-10': { posted_at: '2026-11-02T00:00:00.000Z', rev: 1, people: {} } } } } };
const doc14 = mergeWorkSchedulesDocs(base14, inc14, req, false);
const spin = Date.now() + 15; while (Date.now() < spin) { /* let the clock move */ }
const kv14 = mergeWorkSchedulesDocs(base14, doc14, req, false);
const a14 = doc14.companyPolicyDefaults.wtc.perk_postings['2026-10'];
const b14 = kv14.companyPolicyDefaults.wtc.perk_postings['2026-10'];
const read14 = mergeWorkSchedulesDocs(doc14, kv14, null, false).companyPolicyDefaults.wtc.perk_postings['2026-10'];
check(JSON.stringify(a14) === JSON.stringify(b14) && JSON.stringify(read14) === JSON.stringify(b14), '14. one stamp per request: doc and work_schedules row agree', JSON.stringify({ a: a14 && a14.posted_at, b: b14 && b14.posted_at }));

// 15. /api/work_schedules and /api/sync racing on one new month: the row was written with one stamp (tY), the
//     sync request guarded the document with another (tS). The sync mirror into the row merges the server's
//     own copy by the plain rule, so the row and the sync read (document merged with the row) serve the same.
const tY = { posted_at: '2026-11-02T10:00:00.020Z', posted_by: 'Seat Y', rev: 1, people: { y: { staff: 'Y', total: 5 } } };
const tS = { posted_at: '2026-11-02T10:00:00.010Z', posted_by: 'Seat S', rev: 1, people: { s: { staff: 'S', total: 7 } } };
const row15 = { shiftTypes: [], staffRules: {}, policyGroups: [], companyPolicyDefaults: { wtc: { group_id: 'pkg_a', company: 'WTC', updated_at: '2026-10-01T00:00:00.000Z', perk_postings: { '2026-10': tY } } } };
const doc15 = { shiftTypes: [], staffRules: {}, policyGroups: [], companyPolicyDefaults: { wtc: { group_id: 'pkg_a', company: 'WTC', updated_at: '2026-10-01T00:00:00.000Z', perk_postings: { '2026-10': tS } } } };
const mirrored = mergeWorkSchedulesDocs(row15, doc15, SUPER, false, { trustedPerkPostings: true });
const syncView = mergeWorkSchedulesDocs(doc15, mirrored, null, false);
const rowPick = mirrored.companyPolicyDefaults.wtc.perk_postings['2026-10'];
const syncPick = syncView.companyPolicyDefaults.wtc.perk_postings['2026-10'];
check(JSON.stringify(rowPick) === JSON.stringify(syncPick) && rowPick.posted_by === 'Seat S', '15. racing writes: the row and the sync read serve the same posting', JSON.stringify({ row: rowPick && rowPick.posted_by, sync: syncPick && syncPick.posted_by }));

const total = 30;
console.log(`\n${fails ? 'FAIL' : 'PASS'}: ${total - fails}/${total}`);
process.exit(fails ? 1 : 0);
