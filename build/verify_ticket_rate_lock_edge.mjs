// build/verify_ticket_rate_lock_edge.mjs - Edge gate (owner 2026-11-29: Sales and Raw Material ticket rates come only
// from the price agreement or list price). keepTicketRateOverridesAsStored in functions/_lib/d1_store.js must never let a
// save freeze a rate the stored row did not already freeze, and must sit on the sync pre-pass and both /records routes.
// Runs the function itself (lifted out of d1_store.js) on plain rows; no network, no database.
// Usage: node build/verify_ticket_rate_lock_edge.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = fs.readFileSync(path.join(ROOT, 'functions', '_lib', 'd1_store.js'), 'utf8');
let passed = 0, failed = 0;
const J = v => JSON.stringify(v);
const check = (cond, name, detail = '') => {
  if (cond) { passed++; console.log(`ok    ${name}`); } else { failed++; console.log(`FAIL  ${name}${detail ? ' - ' + detail : ''}`); }
};

const start = src.indexOf('const TICKET_RATE_OV_TABLES = ');
const fnStart = src.indexOf('function keepTicketRateOverridesAsStored(');
const fnEnd = fnStart >= 0 ? src.indexOf('\n}\n', fnStart) : -1;
check(start >= 0 && fnStart > start && fnEnd > fnStart, '1. d1_store.js defines keepTicketRateOverridesAsStored with its tables and keys');
let keep = null;
try {
  keep = new Function(`${src.slice(start, fnEnd + 2)}\nreturn keepTicketRateOverridesAsStored;`)();
} catch (e) {
  check(false, '2. the function evaluates', String(e && e.message || e));
}
if (keep) {
  const run = (t, b, r) => keep(t, b, JSON.parse(J(r)));
  check(J(run('sales_tickets', null, { admin_overrides: ['f_unitprice', 'f_qty'] }).admin_overrides) === J(['f_qty']),
    '2. a new sales ticket cannot carry a material rate override (other overrides stay)');
  check(J(run('raw_purchases', { admin_overrides: ['f_transunitprice'] }, { admin_overrides: ['f_transunitprice', 'f_unitprice'] }).admin_overrides) === J(['f_transunitprice']),
    '3. a stored rate override is kept; a new one beside it is dropped');
  check(J(run('raw_purchases', { admin_overrides: ['f_unitprice'] }, { admin_overrides: [] }).admin_overrides) === J([]),
    '4. handing a rate back to the agreement (empty list) is allowed');
  const strRow = run('sales_tickets', {}, { admin_overrides: '["f_unitprice"]' });
  check(J(strRow.admin_overrides) === J([]), '5. a list sent as JSON text is read and filtered, and stored as a list', J(strRow));
  check(J(run('expenses', null, { admin_overrides: ['f_unitprice'] }).admin_overrides) === J(['f_unitprice']),
    '6. other tables are untouched');
  check(run('raw_purchases', { price_entered_manually: false }, { price_entered_manually: true }).price_entered_manually === false
    && run('raw_purchases', { price_pending: true }, { price_entered_manually: true }).price_entered_manually === true
    && run('raw_purchases', { price_entered_manually: true }, { price_entered_manually: true }).price_entered_manually === true
    && run('raw_purchases', null, { price_entered_manually: true }).price_entered_manually === true,
    '7. price_entered_manually: refused on a stored raw ticket, allowed for a Price Pending completion, kept when stored, a new row (schedule notes) unchanged');
  check(run('sales_tickets', null, { price_rule: 'Manual', sale_type: 'Delivery', _is_statement_adj: true }).price_rule === 'Manual'
    && J(run('sales_tickets', { price_rule: 'ZZ Rule' }, { price_rule: 'Manual', sale_type: 'Delivery', _is_statement_adj: true, admin_overrides: ['f_unitprice'] })) === J({ price_rule: 'ZZ Rule', sale_type: 'Delivery', _is_statement_adj: true, admin_overrides: [] })
    && run('sales_tickets', { price_rule: '' }, { price_rule: 'Manual', sale_type: 'Delivery' }).price_rule === '',
    '7b. a new statement adjustment row keeps its Manual price; a flag added to an existing ticket does not exempt it; a refused Manual restores the stored (empty) rule');
  check(run('sales_tickets', { price_rule: 'ZZ Rule' }, { price_rule: 'Manual', sale_type: 'Delivery' }).price_rule === 'ZZ Rule'
    && run('sales_tickets', null, { price_rule: 'Manual', sale_type: 'Pickup' }).price_rule === 'List Price'
    && run('sales_tickets', null, { price_rule: 'Manual', sale_type: 'Unregistered' }).price_rule === 'Manual'
    && run('sales_tickets', { price_rule: 'Manual' }, { price_rule: 'Manual', sale_type: 'Delivery' }).price_rule === 'Manual',
    "8. price_rule 'Manual': refused on a sale that is not Unregistered unless stored");
}
const hooks = (src.match(/keepTicketRateOverridesAsStored\(canonTable, /g) || []).length;
check(hooks >= 3, '9. called on the sync pre-pass and on both /records routes (new and edited)', `calls=${hooks}`);
check(/needsRateBase = !pr && TICKET_RATE_OV_TABLES\.has\(canonTable\)/.test(src), '10. the sync pre-pass reads the stored row of a ticket that freezes a rate');
console.log(`\n${passed}/${passed + failed} passed`);
process.exit(failed ? 1 : 0);
