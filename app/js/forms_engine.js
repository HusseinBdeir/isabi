/* ============================================================================
   ISABI Systems — Power Apps Form Automation & 24-Table Data Entry Engine (v4.0)
   100% Parity with m12_forms.py + bhf_manufacturing.js + m14_sitemap.py:
   - Embedded 4-Card Executive Cockpit (bhf_mfgCockpit.htm m283)
   - Live Contextual Intelligence Banner (bhf_live_banner m281)
   - Cascading Truck Owner -> Truck -> Driver locks & single-match auto-fill (m125/m126b/m130/m131)
   - Locked Truck Quick-View strip (qv_truck m99: Plate No · Type · Ownership · Capacity m³ · Default Driver)
   - Site -> Default Site Owner & Truck Owner auto-fill on Raw Material Ticket (m84/m125)
   - Sale Type (Delivery / Pickup / Unregistered) & Transport (Third-party / Company fleet) gating
   - Price Agreement engine with Tier 1 / Tier 2 truck capacity adjustments & List Price fallback (m70/m73/m103/m125/m136)
   - Unit override & per-load (Truck = 1) rules + Capacity Learn & Driver Owner Learn (m128/m222/m228/m229)
   - Customer Method lock (Cash/Credit m50/m58) + Customer-declared Qty & External Invoice flag gating (m60)
   - Diesel Tank balance guard (m207/m212) + Odometer/Hours rollback & spike guard (m277) + Burn rate L/100km
   - Duplicate Ticket No guard & Discount/60-Day Reporting Date guard (m277)
   - Dual-Currency (USD Amount + LBP Amount -> locked USD Value at 90,000 FX rate, bhf_usdPreview.js)
   - Category -> Subcategory strict cascade (bhf_subcatFilter.js) + Cash/Credit Expense scope (m140)
   - Live Open-Ticket / 3-Leg AP FIFO Allocation Preview on Customer & Supplier Settlements (step236/step240/step241)
   - All 24 Operational, Setup, HQ Master Data, Payroll, Logistics, Treasury & JV Forms
   ============================================================================ */

(function () {
  'use strict';

  const DEFAULT_FX_RATE = 89500;
  const DEFAULT_VAT_PCT = 11;
  const getActiveFxRate = (dateStr, currency) => (typeof window !== 'undefined' && window.MFG_FX && typeof window.MFG_FX.getRate === 'function')
    ? Number(window.MFG_FX.getRate(dateStr, currency) || DEFAULT_FX_RATE)
    : DEFAULT_FX_RATE;
  const fmtFxRateLbl = r => Number(r || DEFAULT_FX_RATE).toLocaleString('en-US');
  const getActiveVatPct = dateStr => (typeof window !== 'undefined' && window.MFG_VAT && typeof window.MFG_VAT.getPct === 'function')
    ? Number(window.MFG_VAT.getPct(dateStr) ?? DEFAULT_VAT_PCT)
    : DEFAULT_VAT_PCT;
  const getActiveVatFraction = dateStr => getActiveVatPct(dateStr) / 100;
  const fmtVatPctLbl = p => {
    const n = Number(p ?? DEFAULT_VAT_PCT);
    return (Number.isInteger(n) ? String(n) : n.toFixed(1).replace(/\.0$/, '')) + '%';
  };
  const MIN_DATE = '2024-01-01';
  const ic = (name, cls) => (typeof window !== 'undefined' && window.MFG_ICONS ? window.MFG_ICONS.svg(name, cls) : '');

  // STANDING RULES FOR ALL PRESENT & FUTURE TABLES / FORMS (enforced by build/verify_mfg.mjs 7z-33, 7z-freq & 7z-chrono):
  // A. New-Entry Tab Parity (7z-33): Every + New Entry tab added to FORM_GROUPS MUST declare:
  //   1. crKey   -> record table key registered in window.MFG_PBI.TABLE_CATALOG (#tables + hub subgrid)
  //   2. hubView -> operational hub or Universal Registry view hosting its record table, + New button & charts
  //   3. pbiPage -> native Dashboard page (p01..p20) or hub analytics row covering its metrics
  //   4. (optional) inspectorActions -> declarative 360° Inspector Tier 1/2 actions [{ id, tier: 1|2, icon, label, tip, form, view, scrollSubgrid, when, onClick }]
  //      also accepted on TABLE_CATALOG entries, INDUSTRY_DOMAIN_FORMS_BY_IND specs, or via MFG_ENTERPRISE.registerInspectorActions(tableKey, specs).
  // B. Universal Frequency-First Search & Comboboxes (7z-freq — ZERO alphabetical ordering):
  //   Every combobox (dl / .pa-suggest), filterable <select> (.pa-select-filter), catalog lookup, and search box
  //   for any present or future table MUST rank options by operational usage frequency descending via uniqSorted(..., fIdx.<domain>)
  //   or fIdx.forCol(colKey), preserving exact.concat(freqOrdered) on typed queries (never localeCompare / never startsWith override).
  // C. Chronological Effective-Date Logs, Gap Fallback & Universal Edit Backfill (7z-chrono / window.MFG_CHRONO):
  //   Every effective-dated log, agreement, schedule, rate, or assignment form/subgrid (start_date + end_date/effective_to)
  //   MUST support in-place editing, block Start Date <= prior entry's Start Date (or explicit End Date), auto-close Open
  //   predecessors at prevDayISO(S_new) while preserving intentional gaps (_explicitEnd), fall back to baseline/List Price
  //   during intentional gaps, and retroactively backfill affected historical records on add/edit/void/restore.
  const FORM_GROUPS = [
    {
      id: 'sales',
      icon: 'sales',
      label: 'Sales & Receivables',
      forms: [
        { id: 'sales', label: 'Sales Ticket', badge: 'bhf_salesticket', crKey: 'sales_tickets', hubView: 'sales', pbiPage: 'p02_sales', title: 'New Sales Ticket' },
        { id: 'receipt', label: 'Customer Receipt', badge: 'bhf_customerreceipt', crKey: 'receipts', hubView: 'customers', pbiPage: 'p06_ar', title: 'New Customer Settlement' },
        { id: 'vatinvoice', label: 'VAT Invoice', badge: 'bhf_vatinvoice', crKey: 'vat_invoices', hubView: 'customers', pbiPage: 'p06_ar', title: 'New VAT Invoice' },
        { id: 'pricerule', label: 'Customer Price Agreement', badge: 'bhf_pricerule', crKey: 'price_rules', hubView: 'pricing', pbiPage: 'p03_pricing', title: 'New Price Agreement' },
        { id: 'creditterm', label: 'Credit Terms', badge: 'bhf_creditterm', crKey: 'credit_terms', hubView: 'customers', pbiPage: 'p06_ar', title: 'New Customer Credit Terms' },
        // One entry for a cost passed to another company of the group: posts the sender's recharge ticket (not a sale)
        // and, when the receiver is a Manufacturing company, the receiver's expense. Register = Sales & Receivables,
        // Group Transfers (one row per transfer with the receiver's status); also the Sales Tickets catalog view
        // "Group Transfers & Recharges".
        { id: 'grouptransfer', label: 'Group Transfer', badge: 'bhf_grouptransfer', crKey: 'sales_tickets', hubView: 'group_transfers', pbiPage: 'p16_financial', title: 'New Group Transfer (Cost Passed to Another Company)' }
      ]
    },
    {
      id: 'raw',
      icon: 'raw',
      label: 'Material & Transport',
      forms: [
        { id: 'raw', label: 'Material Ticket', badge: 'bhf_rawpurchase', crKey: 'raw_purchases', hubView: 'raw', pbiPage: 'p04_quarry', title: 'New Raw Material Ticket' },
        { id: 'jv', label: 'JV & Partnership', badge: 'bhf_jvdistribution', crKey: 'jv_distributions', hubView: 'raw_jv', pbiPage: 'p04_quarry', title: 'New Joint-Venture Entry' }
      ]
    },
    {
      id: 'expenses',
      icon: 'expenses',
      label: 'Expenses & Payables',
      forms: [
        { id: 'expense', label: 'Expense', badge: 'bhf_expense', crKey: 'expenses', hubView: 'expenses', pbiPage: 'p07_ap', title: 'New Expense' },
        { id: 'settlement', label: 'Supplier Settlement', badge: 'bhf_supplierpayment', crKey: 'settlements', hubView: 'suppliers', pbiPage: 'p07_ap', title: 'New Supplier Settlement' },
        { id: 'recurringexpense', label: 'Recurring Schedule', badge: 'bhf_recurringexpense', crKey: 'recurring_expenses', hubView: 'recurring_expenses', pbiPage: 'p07_ap', title: 'New Recurring Expense Schedule' },
        { id: 'document', label: 'Document & Receipt', badge: 'bhf_document', crKey: 'documents', hubView: 'documents', pbiPage: 'p07_ap', title: 'Save Document, Invoice or Receipt' }
      ]
    },
    {
      id: 'fleet',
      icon: 'fleet',
      label: 'Fleet & Warehouse',
      forms: [
        { id: 'fuel', label: 'Diesel & Lubricant', badge: 'bhf_fuelintake', crKey: 'fuel_intakes', hubView: 'fleet', pbiPage: 'p08_fleet', title: 'New Fuel & Lubricant Intake' },
        { id: 'repair', label: 'Equipment Repair', badge: 'bhf_equipmentrepair', crKey: 'equipment_repairs', hubView: 'fleet_maint', pbiPage: 'p08_fleet', title: 'New Equipment Repair' },
        { id: 'defect', label: 'Equipment Defect', badge: 'bhf_equipmentdefect', crKey: 'equipment_defects', hubView: 'fleet_maint', pbiPage: 'p08_fleet', title: 'Report Equipment Defect' },
        { id: 'oillog', label: 'Oil & Service Log', badge: 'bhf_equipmentoillog', crKey: 'equipment_oil_logs', hubView: 'fleet_maint', pbiPage: 'p08_fleet', title: 'New Equipment Oil & Service Log' },
        { id: 'warehousestock', label: 'Warehouse Stock', badge: 'bhf_warehousemovement', crKey: 'warehouse_movements', hubView: 'warehouse', pbiPage: 'p07_ap', title: 'Warehouse Shelf Stock & Adjustment' },
        { id: 'partlog', label: 'Part & Custody', badge: 'bhf_partmovement', crKey: 'part_movements', hubView: 'fleet_maint', pbiPage: 'p08_fleet', title: 'Part Change, Removal & Disposition' },
        { id: 'triprate', label: 'Overtime Trip Rate', badge: 'bhf_triprate', crKey: 'overtime_rates', hubView: 'fleet_drivers', pbiPage: 'p08_fleet', title: 'New Overtime Trip Rate' },
        { id: 'malfunction', label: 'Stock Discrepancy', badge: 'bhf_fuelmalfunction', crKey: 'fuel_malfunctions', hubView: 'fleet', pbiPage: 'p08_fleet', title: 'New Stock Discrepancy' },
        { id: 'companyequipment', label: 'Company Fleet Unit', badge: 'bhf_companyequipment', crKey: 'company_equipment', hubView: 'fleet_equip', pbiPage: 'p08_fleet', title: 'New Company Fleet Unit' }
      ]
    },
    {
      id: 'payroll',
      icon: 'payroll',
      label: 'Payroll & Workforce',
      forms: [
        { id: 'salary', label: 'Salary & Bonus', badge: 'bhf_salarypayment', crKey: 'salaries', hubView: 'payroll', pbiPage: 'p12_payroll', title: 'New Salary Payment or Bonus' },
        { id: 'attendance', label: 'Attendance', badge: 'bhf_attendance', crKey: 'attendance', hubView: 'payroll_attendance', pbiPage: 'p12_payroll', title: 'New Staff Attendance' },
        { id: 'employment', label: 'Employment Contract', badge: 'bhf_employment', crKey: 'employments', hubView: 'payroll_contracts', pbiPage: 'p12_payroll', title: 'New Employment Contract' },
        { id: 'freelance', label: 'Freelance Work', badge: 'bhf_freelancework', crKey: 'employments', hubView: 'payroll_contracts', pbiPage: 'p12_payroll', title: 'New Freelance Work' },
        { id: 'staffassignment', label: 'Role & Equipment Log', badge: 'bhf_staffassignment', crKey: 'staff_assignments', hubView: 'payroll_contracts', pbiPage: 'p12_payroll', title: 'New Staff Role & Equipment Assignment' },
        { id: 'workshift', label: 'Shift & Clock Timing', badge: 'bhf_workshift', crKey: 'work_shifts', hubView: 'payroll_attendance', pbiPage: 'p12_payroll', title: 'New Shift & Clock Timing' },
        { id: 'logistics', label: 'Site Transport', badge: 'bhf_logistics', crKey: 'logistics_allowances', hubView: 'payroll_allowances', pbiPage: 'p12_payroll', title: 'New Site Transport' }
      ]
    },
    {
      id: 'treasury',
      icon: 'cashflow',
      label: 'Cash Flow & Treasury',
      forms: [
        { id: 'external', label: 'External Cash', badge: 'bhf_external', crKey: 'external_movements', hubView: 'external', pbiPage: 'p11_cash', title: 'New External Cash Entry' },
        { id: 'treasury', label: 'Loan & Settlement', badge: 'bhf_loan', crKey: 'loans', hubView: 'ledger_treasury', pbiPage: 'p11_cash', title: 'New Loan or Settlement' },
        { id: 'conversion', label: 'FX Conversion', badge: 'bhf_conversion', crKey: 'conversions', hubView: 'conversions', pbiPage: 'p11_cash', title: 'New FX Conversion (USD to LBP)' }
      ]
    },
    {
      id: 'universal',
      icon: 'universal',
      label: 'Shared · All Entities',
      universalGroup: true,
      forms: [
        { id: 'customer', univBucket: 'parties', label: 'Customer', badge: 'bhf_customer', crKey: 'customers', hubView: 'reg_customers', pbiPage: 'p06_ar', title: 'New Customer (Universal Registry)', universal: true },
        { id: 'supplier', univBucket: 'parties', label: 'Supplier', badge: 'bhf_supplier', crKey: 'suppliers', hubView: 'reg_customers', pbiPage: 'p07_ap', title: 'New Supplier (Universal Registry)', universal: true },
        { id: 'site', univBucket: 'parties', label: 'Site', badge: 'bhf_site', crKey: 'sites', hubView: 'reg_sites', pbiPage: 'p04_quarry', title: 'New Site (Universal Registry)', universal: true },
        { id: 'region', univBucket: 'parties', label: 'Region', badge: 'bhf_region', crKey: 'regions', hubView: 'reg_sites', pbiPage: 'p04_quarry', title: 'New Region (Universal Registry)', universal: true },
        { id: 'staff', univBucket: 'staff', label: 'Staff', badge: 'bhf_staffmember', crKey: 'staff_members', hubView: 'reg_staff', pbiPage: 'p12_payroll', title: 'New Staff Member (Universal Registry)', universal: true },
        { id: 'staffrole', univBucket: 'staff', label: 'Staff Role', badge: 'bhf_staffrole', crKey: 'staff_roles', hubView: 'reg_roles', pbiPage: 'p12_payroll', title: 'New Staff Role (Universal Registry)', universal: true },
        { id: 'equipment', univBucket: 'staff', label: 'Equipment', badge: 'bhf_equipment', crKey: 'equipment', hubView: 'reg_equipment', pbiPage: 'p08_fleet', title: 'New Equipment (Universal Registry)', universal: true },
        { id: 'driver', univBucket: 'staff', label: 'Driver', badge: 'bhf_driver', crKey: 'drivers', hubView: 'reg_drivers', pbiPage: 'p08_fleet', title: 'New Driver (Universal Registry)', universal: true },
        { id: 'product', univBucket: 'catalog', label: 'Product', badge: 'bhf_product', crKey: 'products', hubView: 'reg_products', pbiPage: 'p02_sales', title: 'New Product (Universal Registry)', universal: true },
        { id: 'item', univBucket: 'catalog', label: 'Item', badge: 'bhf_item', crKey: 'items', hubView: 'reg_items', pbiPage: 'p07_ap', title: 'New Catalog Item (Universal Registry)', universal: true },
        { id: 'expensecategory', univBucket: 'catalog', label: 'Expense Category', badge: 'bhf_expensecategory', crKey: 'expense_categories', hubView: 'reg_categories', pbiPage: 'p07_ap', title: 'New Expense Category (Universal Registry)', universal: true },
        { id: 'fxrate', univBucket: 'catalog', label: 'FX Rate', badge: 'bhf_fxrate', crKey: 'fx_rates', hubView: 'reg_fx_rates', pbiPage: 'p11_cash', title: 'New FX Rate (Universal Registry)', universal: true },
        { id: 'vatrate', univBucket: 'catalog', label: 'VAT Rate', badge: 'bhf_vatrate', crKey: 'vat_rates', hubView: 'reg_vat_rates', pbiPage: 'p06_ar', title: 'New VAT Rate (Universal Registry)', universal: true },
        { id: 'currency', univBucket: 'catalog', label: 'Currency', badge: 'bhf_currency', crKey: 'currencies', hubView: 'reg_fx_rates', pbiPage: 'p11_cash', title: 'New Currency (Universal Registry)', universal: true }
      ]
    }
  ];

  const FORM_MAP = {};
  const FORM_TITLES = {};
  const FORM_CR_KEY = {};
  FORM_GROUPS.forEach(g => {
    g.forms.forEach(f => {
      FORM_MAP[f.id] = { ...f, univBucket: f.univBucket || '', groupId: g.id, groupLabel: g.label };
      FORM_TITLES[f.id] = f.title;
      FORM_CR_KEY[f.id] = f.crKey;
    });
  });

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function norm(s) { return String(s == null ? '' : s).trim().toLowerCase(); }
  function round2(n) { return Math.round(Number(n || 0) * 100) / 100; }

  function fmtUsd(n, dec = 2) {
    const v = Number(n || 0);
    const sign = v < 0 ? '−' : '';
    return sign + '$' + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
  }

  function fmtNum(n, dec = 0) {
    const v = Number(n || 0);
    return v.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
  }

  function todayISO() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function nowHHMM() {
    const d = new Date();
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  function parseTime(raw) {
    if (raw === null || raw === undefined) return null;
    const s = String(raw).trim().toLowerCase().replace(/\s+/g, '');
    if (!s) return null;
    const m = s.match(/^(\d{1,2})[:.h](\d{1,2})(am|pm|a|p)?$/) ||
              s.match(/^(\d{1,2})(\d{2})(am|pm|a|p)?$/) ||
              s.match(/^(\d{1,2})()(am|pm|a|p)?$/);
    if (!m) return undefined;
    let h = parseInt(m[1], 10);
    const mi = m[2] ? parseInt(m[2], 10) : 0;
    const ap = m[3];
    if (ap) {
      if (h < 1 || h > 12) return undefined;
      if (ap.charAt(0) === 'p' && h < 12) h += 12;
      if (ap.charAt(0) === 'a' && h === 12) h = 0;
    }
    if (h > 23 || mi > 59) return undefined;
    return (h < 10 ? '0' : '') + h + ':' + (mi < 10 ? '0' : '') + mi;
  }

  function isOvertimeTime(hhmm, companyOpt = '', isoDateOpt = '') {
    if (typeof window !== 'undefined' && window.MFG_DAYTIME && typeof window.MFG_DAYTIME.isNight === 'function') {
      return window.MFG_DAYTIME.isNight(hhmm, companyOpt, isoDateOpt);
    }
    const p = parseTime(hhmm) || hhmm;
    const m = /^(\d{1,2}):(\d{2})/.exec(String(p || ''));
    if (!m) return false;
    const mins = Number(m[1]) * 60 + Number(m[2]);
    return mins < 8 * 60 || mins >= 16 * 60;
  }

  function getRecords(ctx) {
    return (ctx && ctx.SEED && ctx.SEED.records) ? ctx.SEED.records : (window.MFG_SEED && window.MFG_SEED.records) || {};
  }

  function uniqSorted(arr, freqMap) {
    const seen = new Set();
    const localCounts = new Map();
    const out = [];
    for (const x of (arr || [])) {
      const s = String(x || '').trim();
      const k = norm(s);
      if (!k) continue;
      localCounts.set(k, (localCounts.get(k) || 0) + 1);
      if (!seen.has(k)) {
        seen.add(k);
        out.push(s);
      }
    }
    const fMap = freqMap || (typeof window !== 'undefined' && typeof window.MFG_FREQ === 'function' ? window.MFG_FREQ().any : null);
    return out.sort((a, b) => {
      const ka = norm(a), kb = norm(b);
      const fa = fMap ? (fMap.get(ka) || 0) : 0;
      const fb = fMap ? (fMap.get(kb) || 0) : 0;
      if (fb !== fa) return fb - fa;
      const la = localCounts.get(ka) || 0;
      const lb = localCounts.get(kb) || 0;
      if (lb !== la) return lb - la;
      return 0;
    });
  }

  // ==================== EMBEDDED EXECUTIVE COCKPIT (bhf_mfgCockpit.htm m283) ====================
  function renderExecutiveCockpit() {
    // Removed from New Entry forms (2026-10-21): neither the Power Apps Executive Cockpit nor the
    // Power Apps form rules banner is needed when creating new entries.
    return '';
  }

  // ==================== DIESEL TANK BALANCE ENGINE (m207 / m212) ====================
  function computeDieselTank(ctx, companyName, excludeId) {
    const coKey = companyName === 'BBConstruction' ? 'bbconstruction' : (companyName === 'Lions Transport' ? 'lionstransport' : 'wtc');
    const rec = getRecords(ctx);
    if (typeof window !== 'undefined' && typeof window.MFG_DIESEL_TANK === 'function') {
      const dt = window.MFG_DIESEL_TANK(coKey, null);
      if (dt && dt.perCo && dt.perCo[companyName]) {
        const pc = dt.perCo[companyName];
        let bought = pc.boughtL, issued = pc.consumedL, discrepancy = pc.discrepancyL || 0, sold = pc.soldL;
        if (excludeId) {
          (rec.fuel_intakes || []).forEach(f => {
            if (f && f.id === excludeId && !f.voided && f.company === companyName) {
              if (f.record_type === 'Bulk Purchase') bought -= Number(f.litres || 0);
              else issued -= Number(f.litres || 0);
            }
          });
          (rec.fuel_malfunctions || []).forEach(m => {
            if (m && m.id === excludeId && !m.voided && m.company === companyName) {
              discrepancy -= Number(m.litres || 0);
            }
          });
          (rec.sales_tickets || []).forEach(t => {
            if (t && t.id === excludeId && !t.voided && t.company === companyName) {
              sold -= Number(t.qty || 0);
            }
          });
        }
        const balance = Math.round((bought - issued - discrepancy - sold) * 100) / 100;
        return { bought, issued, discrepancy, sold, balance };
      }
    }
    const seed = (ctx && ctx.SEED) || window.MFG_SEED || {};
    const sn = (((seed.sentinels || {}).fleet_fuel_overtime_auditor || {}).by_model || {})[companyName] || {};
    const model = (seed.models && seed.models[coKey]) || {};
    const allKpi = (model.periods && model.periods.all) || {};

    let bought = sn.diesel_purchased_l != null ? Number(sn.diesel_purchased_l) : Number(allKpi.diesel_purchased || 0);
    let issued = sn.diesel_issued_l != null ? Number(sn.diesel_issued_l) : Number(allKpi.diesel_litres || 0);
    let discrepancy = sn.diesel_discrepancy_l != null ? Number(sn.diesel_discrepancy_l) : 0;
    let sold = sn.diesel_sold_l != null ? Number(sn.diesel_sold_l) : Number(allKpi.diesel_sold || 0);

    (rec.expenses || []).forEach(e => {
      if (!e || e.source !== 'app' || e.voided || e.company !== companyName) return;
      const sub = String(e.subcategory || '').trim();
      const cat = String(e.category || '').trim();
      if (/^fuel$/i.test(cat) && (!sub || /^diesel$|^mazout$/i.test(sub)) && Number(e.qty || 0) > 0) {
        bought += Number(e.qty || 0);
      }
    });
    (rec.fuel_intakes || []).forEach(f => {
      if (f && f.source === 'app' && !f.voided && f.company === companyName && f.id !== excludeId && String(f.fuel_type || 'Diesel') === 'Diesel') {
        if (f.record_type === 'Bulk Purchase') bought += Number(f.litres || 0);
        else issued += Number(f.litres || 0);
      }
    });
    (rec.fuel_malfunctions || []).forEach(m => {
      if (m && m.source === 'app' && !m.voided && m.company === companyName && m.id !== excludeId) {
        discrepancy += Number(m.litres || 0);
      }
    });
    (rec.sales_tickets || []).forEach(t => {
      if (t && t.source === 'app' && !t.voided && t.company === companyName && t.id !== excludeId &&
          ['diesel', 'diesel trans'].includes(String(t.product || '').toLowerCase())) {
        sold += Number(t.qty || 0);
      }
    });

    const balance = Math.round((bought - issued - discrepancy - sold) * 100) / 100;
    return { bought, issued, discrepancy, sold, balance };
  }

  // ==================== PRICE AGREEMENT & TIER 1/2 ENGINE (m70 / m73 / m103 / m106 / m125 / m136) ====================
  // A tier's Adjustment is a PER-LOAD amount (bhf_total1 = Price × Truck Size 1 + Adjustment 1) that rides into the
  // ticket's Material Total (bhf_price = qty × unit price + adjustment − discount) — the unit price itself never changes.
  function matchTier(rule, truckCap) {
    if (!rule) return { tier: 0, qty: truckCap, adj: 0, transAdj: 0 };
    const q1 = rule.qty1 != null && rule.qty1 !== '' ? Number(rule.qty1) : null;
    const q2 = rule.qty2 != null && rule.qty2 !== '' ? Number(rule.qty2) : null;
    let q3 = rule.qty3 != null && rule.qty3 !== '' ? Number(rule.qty3) : null;
    let adj3Val = rule.adj3 != null && rule.adj3 !== '' ? Number(rule.adj3) : 0;
    if (q3 === null && rule.notes) {
      const m3 = String(rule.notes).match(/Tier\s*3:\s*qty\s*([\d.]+)\s*adj\s*([+-]?[\d.]+)/i);
      if (m3) {
        q3 = Number(m3[1]);
        adj3Val = Number(m3[2]);
      }
    }
    const overrideCap = rule.truck_size != null && rule.truck_size !== '' && Number(rule.truck_size) > 0 ? Number(rule.truck_size) : null;
    const effCap = (truckCap != null && truckCap > 0) ? truckCap : overrideCap;
    let t = 0;
    if (effCap != null && effCap > 0) {
      if (q2 !== null && Math.abs(q2 - effCap) < 0.01) t = 2;
      else if (q1 !== null && Math.abs(q1 - effCap) < 0.01) t = 1;
      else if (q3 !== null && Math.abs(q3 - effCap) < 0.01) t = 3;
    } else if (q1 !== null) {
      t = 1;
    }
    const adj = t === 3 ? adj3Val : (t === 2 ? Number(rule.adj2 || 0) : (t === 1 ? Number(rule.adj1 || 0) : 0));
    const transAdj = t === 2 ? Number(rule.trans_adj2 || 0) : (t === 1 ? Number(rule.trans_adj1 || 0) : 0);
    const resolvedQty = (effCap != null && effCap > 0) ? effCap : (t === 3 ? q3 : (t === 2 ? q2 : (t === 1 ? q1 : null)));
    return { tier: t, qty: resolvedQty, adj, transAdj, truckSizeOverride: overrideCap };
  }

  // ==================== TRUCK QUICK-VIEW STRIP (RETIRED) ====================
  function renderTruckQuickView() {
    // Removed (2026-10-22): Truck / Equipment, Truck Owner, Driver, and Quantity/Capacity already display on the form columns.
    return '';
  }

  // ==================== OPEN-TICKET & 3-LEG AP FIFO SUBGRID PREVIEWS ====================
  function renderCustomerOpenTicketsSubgrid(ctx, company, customerName, payAmount, method) {
    const rec = getRecords(ctx);
    const cNorm = norm(customerName);
    if (!cNorm) {
      return `<div class="pa-subgrid-empty">Select a <b>Customer</b> to inspect open Credit Tickets &amp; live FIFO receipt allocation.</div>`;
    }
    const tickets = (rec.sales_tickets || []).filter(t =>
      t && !t.voided && (!company || !t.company || t.company === company) &&
      norm(t.customer) === cNorm && String(t.method || 'Credit') === 'Credit'
    ).slice().sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));

    if (!tickets.length) {
      return `<div class="pa-subgrid-empty">No open Credit Sales Tickets in the current sample for <b>${esc(customerName)}</b> — receipt posts against prior book balance / customer advance.</div>`;
    }

    const vatOnly = method === 'VAT' || method === 'VATRent';
    const priorReceipts = (rec.receipts || []).reduce((sum, r) => {
      if (!r || r.voided || (company && r.company && r.company !== company) || norm(r.customer) !== cNorm) return sum;
      const m = String(r.method || '').trim();
      if (m === 'JV Adjusted' || m === 'Remove' || m === 'Adjusted' || m === 'Free' || m === 'Cash Return' || m === 'Cash Discount' || m === 'IVA' || m === 'RentConfig' || m === 'Rent' || m === 'VATRent') return sum;
      if (vatOnly && !(m === 'VAT' || m === 'VATConfig' || m === 'VAT Dis' || m === 'Cash VAT Dis')) return sum;
      return sum + Number(r.amount || 0) + Number(r.discount || 0);
    }, 0);
    const priorCrReturns = (rec.sales_tickets || []).reduce((sum, t) => {
      if (!t || t.voided || (company && t.company && t.company !== company) || norm(t.customer) !== cNorm) return sum;
      if (String(t.method || '') !== 'CR Return' && String(t.method || '') !== 'Credit Return') return sum;
      return sum + (vatOnly ? Number(t.vat || 0) : Number(t.total_ttc || t.total || 0));
    }, 0);
    let priorPool = Math.max(0, round2(priorReceipts + priorCrReturns));
    const afterPrior = tickets.map(t => {
      const origDue = vatOnly ? Number(t.vat || 0) : Number(t.total_ttc || t.total || 0);
      const priorUsed = Math.min(priorPool, Math.max(0, origDue));
      priorPool = round2(priorPool - priorUsed);
      const openDue = round2(Math.max(0, origDue - priorUsed));
      return { t, origDue, openDue };
    });
    const openTickets = afterPrior.filter(x => x.openDue > 0.005);
    const displayTickets = openTickets.length ? openTickets.slice(0, 12) : afterPrior.slice(-12);

    let pool = Math.max(0, Number(payAmount || 0));
    const rowsHtml = displayTickets.map(({ t, openDue }) => {
      const due = openDue;
      const alloc = Math.min(pool, Math.max(0, due));
      pool = round2(pool - alloc);
      const rem = round2(Math.max(0, due - alloc));
      const status = rem <= 0.005 ? 'SETTLED' : (alloc > 0 ? 'PARTIAL' : 'OPEN');
      const badgeCls = status === 'SETTLED' ? 'badge-ok' : (status === 'PARTIAL' ? 'badge-warn' : 'badge-info');
      return `
        <tr>
          <td class="mono">${esc(String(t.date || '').slice(0, 10))}</td>
          <td class="mono"><b>#${esc(t.ticket_no || '—')}</b></td>
          <td>${esc(t.product || '—')}</td>
          <td>${esc(t.site || '—')}</td>
          <td class="r">${fmtUsd(due)}</td>
          <td class="r"><b>${alloc > 0 ? fmtUsd(alloc) : '—'}</b></td>
          <td class="r">${fmtUsd(rem)}</td>
          <td><span class="badge ${badgeCls}">${status}</span></td>
        </tr>
      `;
    }).join('');

    return `
      <div class="pa-subgrid">
        <div class="pa-subgrid-hdr">
          <span>OPEN CUSTOMER TICKETS · LIVE FIFO ALLOCATION PREVIEW (Oldest First)</span>
          <span>${openTickets.length} Open of ${tickets.length} Credit Tickets${pool > 0 ? ` · Unallocated Advance: ${fmtUsd(pool)}` : ''}</span>
        </div>
        <div class="table-wrap" style="max-height:190px;overflow:auto">
          <table class="ledger-table">
            <thead>
              <tr><th>Date</th><th>Ticket #</th><th>Product</th><th>Site</th><th class="r">${vatOnly ? 'VAT Due ($)' : 'Ticket TTC ($)'}</th><th class="r">Allocated Now</th><th class="r">Remaining</th><th>Status</th></tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      </div>
    `;
  }

  function renderSupplierOpenLegsSubgrid(ctx, company, supplierName, payAmount, legFilter, opts) {
    const rec = getRecords(ctx);
    const sNorm = norm(supplierName);
    const theyPay = Boolean(opts && opts.theyPay);
    // A payment made for one site (opts.site): only that site's loads on the chosen leg. What is open there is the
    // caller's own figure when given (opts.siteOpen: the Sites table's, returns and the site's share of no-site
    // payments included), so the preview and the table never disagree.
    const siteKeyFn = (ctx && typeof ctx.siteKeyOf === 'function') ? ctx.siteKeyOf : (s => norm(String(s == null ? '' : s).replace(/\s+/g, ' ').trim()));
    const siteOfFn = (ctx && typeof ctx.siteOf === 'function') ? ctx.siteOf : (() => '');
    const siteFilter = (opts && opts.site) ? String(opts.site) : '';
    const siteKey = (!theyPay && siteFilter && (legFilter === 'material' || legFilter === 'haulage')) ? siteKeyFn(siteFilter) : '';
    if (!sNorm) {
      return `<div class="pa-subgrid-empty">Select a <b>Supplier / Hauler</b> to inspect open 3-Leg Payables (Material Leg · Transport Leg · Credit Expense Leg) &amp; live FIFO settlement allocation.</div>`;
    }
    const allLegs = [];
    const sitePaysLegs = [];
    const sitePaysReturns = [];
    let priorCreditReturns = 0;
    (rec.raw_purchases || []).forEach(r => {
      if (!r || r.voided || r.removed_slip || norm(r.product) === 'remove' || (company && r.company && r.company !== company)) return;
      const isRetR = Boolean(r.return_to_wtc || /return/i.test(String(r.method || '')));
      const matOwner = r.site_owner || r.truck_owner;
      if (norm(matOwner) === sNorm) {
        const c = Number(r.cost || 0);
        if (c > 0) {
          if (!isRetR) allLegs.push({ date: r.date, ref: `RAW #${r.ticket_no || '-'}`, legType: 'material', leg: 'Leg 1 · Raw Material', detail: `${r.product || ''} @ ${r.site || ''}`, amount: c, site: r.site });
        } else if (c < 0) {
          if (isRetR && Number(r.unit_cost || 0) < 0) {
            sitePaysReturns.push({ date: r.date, legType: 'material', amount: Math.abs(c) });
          } else {
            priorCreditReturns += Math.abs(c);
            if (!isRetR) sitePaysLegs.push({ date: r.date, ref: `RAW #${r.ticket_no || '-'}`, legType: 'material', leg: 'Leg 1 · Site Pays Us', detail: `${r.product || ''} @ ${r.site || ''}`, amount: Math.abs(c) });
          }
        }
      }
      if (norm(r.truck_owner) === sNorm) {
        const hc = Number(r.trans_cost || 0);
        if (hc > 0) {
          if (!isRetR) allLegs.push({ date: r.date, ref: `RAW #${r.ticket_no || '-'}`, legType: 'haulage', leg: 'Leg 2 · Raw Transport', detail: `${r.truck || ''} · ${r.product || ''}`, amount: hc, site: r.site });
        } else if (hc < 0) {
          if (isRetR && Number(r.trans_unit_cost || 0) < 0) {
            sitePaysReturns.push({ date: r.date, legType: 'haulage', amount: Math.abs(hc) });
          } else {
            priorCreditReturns += Math.abs(hc);
            if (!isRetR) sitePaysLegs.push({ date: r.date, ref: `RAW #${r.ticket_no || '-'}`, legType: 'haulage', leg: 'Leg 2 · Site Pays Us', detail: `${r.truck || ''} · ${r.product || ''}`, amount: Math.abs(hc) });
          }
        }
      }
    });
    (rec.sales_tickets || []).forEach(st => {
      if (!st || st.voided || st.is_internal_sale || (company && st.company && st.company !== company)) return;
      if (st.transport_by !== 'Third-party truck' || norm(st.truck_owner) !== sNorm) return;
      const m = String(st.method || 'Credit').trim();
      if (m !== 'Credit' && m !== 'CR Return' && m !== 'Credit Return') return;
      const hc = Number(st.trans_price || 0);
      if (m === 'Credit' && hc > 0) {
        allLegs.push({ date: st.date, ref: `SALE #${st.ticket_no || '-'}`, legType: 'haulage', leg: 'Leg 2 · Sales Transport', detail: `${st.truck || ''} · ${st.customer || ''}`, amount: hc, site: st.site });
      } else if (hc !== 0) {
        priorCreditReturns += Math.abs(hc);
      }
    });
    (rec.expenses || []).forEach(e => {
      if (!e || e.voided || (company && e.company && e.company !== company) || norm(e.supplier) !== sNorm) return;
      const m = String(e.method || '').trim();
      const amt = Number(e.amount || 0);
      if (m === 'Credit' || m === 'IVA' || m === 'VAT' || m === 'VAT Dis') {
        if (amt > 0) {
          allLegs.push({ date: e.date, ref: e.reference || `EXP ${String(e.date || '').slice(5, 10)}`, legType: 'expense', leg: 'Leg 3 · Credit Expense', detail: `${e.category || ''} · ${e.subcategory || ''}`, amount: amt });
        } else if (amt < 0) {
          priorCreditReturns += Math.abs(amt);
        }
      } else if (m === 'CR Return' && amt !== 0) {
        priorCreditReturns += Math.abs(amt);
      }
    });

    if (theyPay) {
      sitePaysLegs.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
      if (!sitePaysLegs.length) {
        return `<div class="pa-subgrid-empty">No open Site Pays Us rows in the current sample for <b>${esc(supplierName)}</b> - collection posts against prior book balance / supplier credit.</div>`;
      }
      const targetLegCode = legFilter === 'material' ? 'quarry' : (legFilter === 'haulage' ? 'transportation' : (legFilter === 'expense' ? 'expense' : ''));
      const scopedSitePaysLegs = (!legFilter || legFilter === 'all') ? sitePaysLegs : sitePaysLegs.filter(l => l.legType === legFilter);
      if (!scopedSitePaysLegs.length) {
        return `<div class="pa-subgrid-empty">No open Site Pays Us rows in the current sample for <b>${esc(supplierName)}</b> - collection posts against prior book balance / supplier credit.</div>`;
      }
      const spBase = scopedSitePaysLegs;
      const retByType = (!legFilter || legFilter === 'all')
        ? sitePaysReturns.reduce((s, rt) => s + Number(rt.amount || 0), 0)
        : sitePaysReturns.filter(rt => rt.legType === legFilter).reduce((s, rt) => s + Number(rt.amount || 0), 0);
      const priorCollected = (rec.settlements || []).reduce((sum, sp) => {
        if (!sp || sp.voided || (company && sp.company && sp.company !== company) || norm(sp.supplier) !== sNorm) return sum;
        const m = String(sp.method || '').trim();
        if (m === 'JV Adjusted' || m === 'Remove' || m === 'Adjusted' || m === 'Free' || m === 'Cash Return' || m === 'Cash Discount' || m === 'Cash VAT Dis' || m === 'IVA' || m === 'Commission' || m === 'RentConfig' || m === 'Rent' || m === 'VATRent') return sum;
        if (targetLegCode && sp.payable_leg && String(sp.payable_leg).trim() !== targetLegCode) return sum;
        const netSp = Number(sp.amount || 0) + Number(sp.discount || 0);
        return netSp < 0 ? sum + Math.abs(netSp) : sum;
      }, 0);
      let spPool = Math.max(0, round2(priorCollected + retByType));
      const spScoped = spBase.map(l => {
        const origDue = Number(l.amount || 0);
        const priorUsed = Math.min(spPool, Math.max(0, origDue));
        spPool = round2(spPool - priorUsed);
        const openDue = round2(Math.max(0, origDue - priorUsed));
        return { ...l, origDue, openDue };
      });
      const spOpen = spScoped.filter(l => l.openDue > 0.005);
      const spDisp = spOpen.length ? spOpen.slice(0, 12) : spScoped.slice(-12);
      let colPool = Math.max(0, Math.abs(Number(payAmount || 0)));
      const spRowsHtml = spDisp.map(l => {
        const due = l.openDue;
        const alloc = Math.min(colPool, Math.max(0, due));
        colPool = round2(colPool - alloc);
        const rem = round2(Math.max(0, due - alloc));
        const status = rem <= 0.005 ? 'COLLECTED' : (alloc > 0 ? 'PARTIAL' : 'OPEN');
        const badgeCls = status === 'COLLECTED' ? 'badge-ok' : (status === 'PARTIAL' ? 'badge-warn' : 'badge-brass');
        return `
          <tr>
            <td class="mono">${esc(String(l.date || '').slice(0, 10))}</td>
            <td class="mono"><b>${esc(l.ref)}</b></td>
            <td><span class="badge badge-ok">${esc(l.leg)}</span></td>
            <td>${esc(l.detail)}</td>
            <td class="r">${fmtUsd(due)}</td>
            <td class="r"><b>${alloc > 0 ? fmtUsd(alloc) : '-'}</b></td>
            <td class="r">${fmtUsd(rem)}</td>
            <td><span class="badge ${badgeCls}">${status}</span></td>
          </tr>
        `;
      }).join('');
      return `
        <div class="pa-subgrid">
          <div class="pa-subgrid-hdr">
            <span>OPEN SITE-PAYS-US RECEIVABLES · LIVE FIFO COLLECTION PREVIEW (Oldest First)</span>
            <span>${spOpen.length} Open of ${spScoped.length} Rows${colPool > 0 ? ` · Excess Above Due: ${fmtUsd(colPool)}` : ''}</span>
          </div>
          <div class="table-wrap" style="max-height:190px;overflow:auto">
            <table class="ledger-table">
              <thead>
                <tr><th>Date</th><th>Voucher</th><th>Leg</th><th>Description</th><th class="r">Due From Site ($)</th><th class="r">Collected Now</th><th class="r">Remaining</th><th>Status</th></tr>
              </thead>
              <tbody>${spRowsHtml}</tbody>
            </table>
          </div>
        </div>
      `;
    }

    allLegs.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
    if (!allLegs.length) {
      return `<div class="pa-subgrid-empty">No open payable rows in the current sample for <b>${esc(supplierName)}</b> — settlement posts against prior book AP balance / supplier advance.</div>`;
    }

    const siteLegs = siteKey ? allLegs.filter(l => l.legType === legFilter && siteKeyFn(l.site) === siteKey) : [];
    const bySite = siteLegs.length > 0;
    const priorSettled = (rec.settlements || []).reduce((sum, sp) => {
      if (!sp || sp.voided || (company && sp.company && sp.company !== company) || norm(sp.supplier) !== sNorm) return sum;
      const m = String(sp.method || '').trim();
      if (m === 'JV Adjusted' || m === 'Remove' || m === 'Adjusted' || m === 'Free' || m === 'Cash Return' || m === 'Cash Discount' || m === 'Cash VAT Dis' || m === 'IVA' || m === 'Commission' || m === 'RentConfig' || m === 'Rent' || m === 'VATRent') return sum;
      if (bySite && (String(sp.payable_leg || '') !== (legFilter === 'material' ? 'quarry' : 'transportation') || siteKeyFn(siteOfFn(sp)) !== siteKey)) return sum;
      return sum + Number(sp.amount || 0) + Number(sp.discount || 0);
    }, 0);

    const siteOpenCtx = (bySite && opts && typeof opts.siteOpen === 'number' && isFinite(opts.siteOpen)) ? Math.max(0, opts.siteOpen) : null;
    let priorPool = siteOpenCtx != null
      ? Math.max(0, round2(siteLegs.reduce((s, l) => s + Number(l.amount || 0), 0) - siteOpenCtx))
      : Math.max(0, round2(priorSettled + (bySite ? 0 : priorCreditReturns)));
    const afterPriorAll = (bySite ? siteLegs : allLegs).map(l => {
      const origDue = Number(l.amount || 0);
      const priorUsed = Math.min(priorPool, Math.max(0, origDue));
      priorPool = round2(priorPool - priorUsed);
      const openDue = round2(Math.max(0, origDue - priorUsed));
      return { ...l, origDue, openDue };
    });

    const filteredByLeg = (!legFilter || legFilter === 'all')
      ? afterPriorAll
      : afterPriorAll.filter(l => l.legType === legFilter);
    const scopedAfterPrior = filteredByLeg.length ? filteredByLeg : afterPriorAll;
    const openLegs = scopedAfterPrior.filter(l => l.openDue > 0.005);
    const displayLegs = openLegs.length ? openLegs.slice(0, 12) : scopedAfterPrior.slice(-12);

    let pool = Math.max(0, Number(payAmount || 0));
    const rowsHtml = displayLegs.map(l => {
      const due = l.openDue;
      const alloc = Math.min(pool, Math.max(0, due));
      pool = round2(pool - alloc);
      const rem = round2(Math.max(0, due - alloc));
      const status = rem <= 0.005 ? 'SETTLED' : (alloc > 0 ? 'PARTIAL' : 'OPEN');
      const badgeCls = status === 'SETTLED' ? 'badge-ok' : (status === 'PARTIAL' ? 'badge-warn' : 'badge-brass');
      return `
        <tr>
          <td class="mono">${esc(String(l.date || '').slice(0, 10))}</td>
          <td class="mono"><b>${esc(l.ref)}</b></td>
          <td><span class="badge badge-info">${esc(l.leg)}</span></td>
          <td>${esc(l.detail)}</td>
          <td class="r">${fmtUsd(due)}</td>
          <td class="r"><b>${alloc > 0 ? fmtUsd(alloc) : '—'}</b></td>
          <td class="r">${fmtUsd(rem)}</td>
          <td><span class="badge ${badgeCls}">${status}</span></td>
        </tr>
      `;
    }).join('');

    return `
      <div class="pa-subgrid">
        <div class="pa-subgrid-hdr">
          <span><span>OPEN 3-LEG SUPPLIER PAYABLES · LIVE FIFO ALLOCATION PREVIEW (Oldest First)</span>${bySite ? ` <span class="badge badge-brass" data-no-i18n="1" data-settle-preview-site="1">${esc(siteFilter)}</span>` : ''}</span>
          <span>${openLegs.length} Open of ${scopedAfterPrior.length} Payable Legs${pool > 0 ? ` · Prepayment / Balance Relief: ${fmtUsd(pool)}` : ''}</span>
        </div>
        <div class="table-wrap" style="max-height:190px;overflow:auto">
          <table class="ledger-table">
            <thead>
              <tr><th>Date</th><th>Voucher</th><th>AP Leg</th><th>Description</th><th class="r">Open Leg ($)</th><th class="r">Allocated Now</th><th class="r">Remaining</th><th>Status</th></tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      </div>
    `;
  }

  // ==================== OPEN LOANS CLOSING SUBGRID (BOTH SIDES: COMPANY LENDS & COMPANY BORROWS) ====================
  function renderOpenLoansSubgrid(ctx, company, counterparty, trType, loanSide, settleUsd, targetLoanName, sideTab, searchQuery) {
    const rec = getRecords(ctx);
    const coNorm = norm(company || 'WTC');
    const cpNorm = norm(counterparty || '');
    const qNorm = norm(searchQuery || '');
    const fx = getActiveFxRate();
    const isSettling = trType === 'loan_settlement';
    const activeTab = sideTab || (isSettling ? (/borrow/i.test(String(loanSide || '')) ? 'borrows' : 'lends') : 'all');

    const appSettledByLoan = new Map();
    (rec.loan_settlements || []).forEach(s => {
      if (!s || s.voided) return;
      if (!(s.source === 'app' || s.is_app || /^LSET|^LOAN_SETTLEMENT/i.test(String(s.name || '')))) return;
      if (coNorm && norm(s.company || 'WTC') !== coNorm) return;
      const lKey = norm(s.loan || '');
      if (!lKey) return;
      const amt = round2(Number(s.amount != null ? s.amount : s.usd_amount || 0) || (Number(s.lbp_amount || 0) / fx));
      if (amt > 0) appSettledByLoan.set(lKey, round2((appSettledByLoan.get(lKey) || 0) + amt));
    });

    const openAll = [];
    let openLentCount = 0, openLentUsd = 0;
    let openBorrowedCount = 0, openBorrowedUsd = 0;

    (rec.loans || []).forEach(l => {
      if (!l || l.voided) return;
      if (coNorm && norm(l.company || 'WTC') !== coNorm) return;
      const principal = round2(Number(l.principal != null ? l.principal : (l.amount || l.usd_amount || 0)) || (Number(l.lbp_amount || 0) / fx));
      if (!(principal > 0.01)) return;
      const baseSettled = round2(Number(l.settled_amount || 0));
      const extraAppSettled = l._app_settled_applied ? 0 : (appSettledByLoan.get(norm(l.name || '')) || 0);
      const settled = round2(Math.min(principal, baseSettled + extraAppSettled));
      const openAmt = round2(Math.max(0, principal - settled));
      if (!(openAmt > 0.01)) return;
      const rawDir = String(l.direction || '');
      const side = /borrow|inflow/i.test(rawDir) ? 'Company borrows' : 'Company lends';
      const party = l.counterparty || (norm(l.lender) !== coNorm ? l.lender : '') || l.name || 'Counterparty';
      const item = {
        id: l.id || l.name,
        name: l.name || 'Loan',
        date: l.start_date || l.date || '',
        party,
        side,
        principal,
        settled,
        openAmt,
        lbp_amount: Number(l.lbp_amount || 0)
      };
      openAll.push(item);
      if (side === 'Company borrows') {
        openBorrowedCount++;
        openBorrowedUsd = round2(openBorrowedUsd + openAmt);
      } else {
        openLentCount++;
        openLentUsd = round2(openLentUsd + openAmt);
      }
    });

    openAll.sort((a, b) => String(b.date).localeCompare(String(a.date)) || b.openAmt - a.openAmt);

    const byTab = openAll.filter(item => {
      if (activeTab === 'borrows') return item.side === 'Company borrows';
      if (activeTab === 'lends') return item.side === 'Company lends';
      return true;
    });

    const cpFiltered = cpNorm
      ? byTab.filter(item => norm(item.party).includes(cpNorm) || norm(item.name).includes(cpNorm))
      : byTab;
    const searchFiltered = qNorm
      ? cpFiltered.filter(item => norm(item.party).includes(qNorm) || norm(item.name).includes(qNorm) || norm(item.date).includes(qNorm))
      : cpFiltered;
    const displayRows = searchFiltered.slice(0, 40);

    let remAlloc = isSettling ? Math.max(0, Number(settleUsd) || 0) : 0;
    const tgtNorm = norm(targetLoanName || '');

    const rowsHtml = displayRows.length ? displayRows.map(item => {
      const isTarget = Boolean(tgtNorm && norm(item.name) === tgtNorm);
      const partyMatches = Boolean(cpNorm && norm(item.party) === cpNorm && (!tgtNorm || isTarget));
      let allocNow = 0;
      if (isSettling && (isTarget || (!tgtNorm && partyMatches)) && remAlloc > 0) {
        allocNow = round2(Math.min(item.openAmt, remAlloc));
        remAlloc = round2(Math.max(0, remAlloc - allocNow));
      }
      const remAfter = round2(Math.max(0, item.openAmt - allocNow));
      const isClosingFull = allocNow > 0 && remAfter <= 0.01;
      const paidPct = item.principal > 0 ? Math.min(100, Math.round(((item.settled + allocNow) / item.principal) * 100)) : 0;
      const basePaidPct = item.principal > 0 ? Math.min(100, Math.round((item.settled / item.principal) * 100)) : 0;
      const sideBadge = item.side === 'Company borrows'
        ? `<span class="loan-side-tag is-borrow" title="Company borrowed from lender · Cash Outflow when settling">We Borrow · We Owe</span>`
        : `<span class="loan-side-tag is-lend" title="Company lent to borrower · Cash Inflow when settling">We Lend · Owed to Us</span>`;
      const statusHtml = allocNow > 0
        ? (isClosingFull
            ? `<span class="badge badge-ok">✓ Closes in Full ($0.00)</span>`
            : `<span class="badge badge-brass">-${fmtUsd(allocNow)} · ${fmtUsd(remAfter)} Left</span>`)
        : `<span class="loan-open-cap">Open · ${100 - basePaidPct}% unpaid</span>`;
      return `
        <tr class="loan-subgrid-row ${isTarget ? 'subgrid-row-active is-selected-loan' : (allocNow > 0 ? 'subgrid-row-active' : '')}" data-pick-open-loan="${esc(item.id)}" data-loan-name="${esc(item.name)}" data-loan-party="${esc(item.party)}" data-loan-side="${esc(item.side)}" data-loan-open="${item.openAmt.toFixed(2)}" data-loan-principal="${item.principal.toFixed(2)}" data-loan-settled="${item.settled.toFixed(2)}">
          <td>
            <div class="loan-cell-date">${esc(item.date || 'N/A')}</div>
            <div class="loan-cell-ref mono" title="${esc(item.name)}">${esc(item.name)}</div>
          </td>
          <td>
            <div class="loan-cell-party">${esc(item.party)}</div>
          </td>
          <td>${sideBadge}</td>
          <td class="r">
            <div class="loan-cell-princ mono">${fmtUsd(item.principal)}</div>
            <div class="loan-cell-paid">${item.settled > 0.01 ? `Paid ${fmtUsd(item.settled)}` : 'No prior payments'}</div>
            <div class="loan-mini-bar"><span style="width:${paidPct}%"></span></div>
          </td>
          <td class="r">
            <div class="loan-cell-open mono">${fmtUsd(item.openAmt)}</div>
            <div class="loan-cell-status">${statusHtml}</div>
          </td>
          <td class="r">
            <button type="button" class="loan-pick-btn ${isTarget ? 'is-active' : ''}" data-pick-open-loan="${esc(item.id)}" data-loan-name="${esc(item.name)}" data-loan-party="${esc(item.party)}" data-loan-side="${esc(item.side)}" data-loan-open="${item.openAmt.toFixed(2)}" data-loan-principal="${item.principal.toFixed(2)}" data-loan-settled="${item.settled.toFixed(2)}">
              ${isTarget ? '✓ Settling (' + fmtUsd(item.openAmt) + ')' : 'Settle ' + fmtUsd(item.openAmt)}
            </button>
          </td>
        </tr>
      `;
    }).join('') : `<tr><td colspan="6" style="text-align:center;padding:18px;color:var(--ink-soft)">No open loans match the current filter${counterparty ? ` for "${esc(counterparty)}"` : ''}${searchQuery ? ` matching "${esc(searchQuery)}"` : ''}.</td></tr>`;

    return `
      <div class="pa-subgrid loan-open-subgrid" id="openLoansCloseSubgrid" data-open-total-count="${openAll.length}" data-open-lent-count="${openLentCount}" data-open-lent-usd="${openLentUsd.toFixed(2)}" data-open-borrowed-count="${openBorrowedCount}" data-open-borrowed-usd="${openBorrowedUsd.toFixed(2)}">
        <div class="loan-subgrid-toolbar">
          <div class="loan-subgrid-head-left">
            <div class="loan-subgrid-title-row">
              <span class="loan-subgrid-kicker">1. PICK AN OPEN LOAN TO SETTLE</span>
              ${counterparty ? `<button type="button" class="att-preset-pill" data-clear-loan-cp="1">Filtered: ${esc(counterparty)} · × Show All</button>` : `<span class="loan-subgrid-count">Showing ${displayRows.length} of ${searchFiltered.length} open loans</span>`}
            </div>
            <div class="loan-subgrid-tabs" role="tablist">
              <button type="button" class="filter-chip loan-subgrid-tab ${activeTab === 'lends' ? 'active' : ''}" data-open-loan-tab="lends">
                <span>Loans Owed to Us (We Lent)</span>
                <b>${openLentCount} · ${fmtUsd(openLentUsd)}</b>
              </button>
              <button type="button" class="filter-chip loan-subgrid-tab ${activeTab === 'borrows' ? 'active' : ''}" data-open-loan-tab="borrows">
                <span>Loans We Owe (We Borrowed)</span>
                <b>${openBorrowedCount} · ${fmtUsd(openBorrowedUsd)}</b>
              </button>
              <button type="button" class="filter-chip loan-subgrid-tab ${activeTab === 'all' ? 'active' : ''}" data-open-loan-tab="all">
                <span>All Open</span>
                <b>${openAll.length} · ${fmtUsd(openLentUsd + openBorrowedUsd)}</b>
              </button>
            </div>
          </div>
          <div class="loan-subgrid-search-wrap">
            <input type="search" id="openLoansSearchInput" class="loan-subgrid-search" value="${esc(searchQuery || '')}" placeholder="Search borrower, lender, or loan ref..." autocomplete="off">
          </div>
        </div>
        <div class="table-wrap loan-subgrid-table-wrap">
          <table class="ledger-table loan-subgrid-table">
            <thead>
              <tr>
                <th>Date &amp; Loan Ref</th>
                <th>Borrower / Lender</th>
                <th>Loan Side</th>
                <th class="r">Principal &amp; Paid</th>
                <th class="r">Open Balance</th>
                <th class="r">Quick Action</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      </div>
    `;
  }

  // Frequency-first tab order (hard rule 11, owner 2026-12-01: "let the forms that show first be based on frequency &
  // priority"). Priority: the module's main form (pinnedId) stays first. Frequency: the rest go by how many entries
  // each form made in the last 12 months (usage[id], counted in js/app.js getEntryFormUsage), most first; equal or
  // unknown counts keep the declared order, so a company with no entries yet sees the order as written.
  function rankTabsByUsage(items, usage, pinnedId) {
    const list = Array.isArray(items) ? items.slice() : [];
    if (!usage || list.length < 2) return list;
    const pinIdx = pinnedId ? list.findIndex(it => it && it.id === pinnedId) : -1;
    const pinned = pinIdx >= 0 ? list.splice(pinIdx, 1) : [];
    const cnt = it => {
      const n = Number(usage[it && it.id]);
      return Number.isFinite(n) && n > 0 ? n : 0;
    };
    const ranked = list
      .map((it, idx) => ({ it, idx, n: cnt(it) }))
      .sort((a, b) => (b.n - a.n) || (a.idx - b.idx))
      .map(x => x.it);
    return pinned.concat(ranked);
  }

  // ==================== MODAL GROUP & TAB BAR RENDERER ====================
  function renderModalTabsHtml(activeForm, canEnterFn, groupOverride, opts) {
    const info = FORM_MAP[activeForm] || FORM_MAP.sales;
    const isUnivScopeOverride = ['universal', 'univ_parties', 'univ_staff', 'univ_catalog'].includes(groupOverride);
    const effectiveGroupId = groupOverride === 'comm'
      ? 'sales'
      : (groupOverride === 'extended'
        ? 'treasury'
        : (isUnivScopeOverride ? 'universal' : groupOverride));
    const activeGroup = (effectiveGroupId && FORM_GROUPS.find(g => g.id === effectiveGroupId)) || FORM_GROUPS.find(g => g.id === info.groupId) || FORM_GROUPS[0];
    const domainGroups = (opts && Array.isArray(opts.domainGroups)) ? opts.domainGroups : [];
    const isFleetIndustry = !(opts && opts.isFleetIndustry === false);
    const univGroupObj = FORM_GROUPS.find(g => g.id === 'universal');
    const univVis = univGroupObj ? univGroupObj.forms.filter(f => !canEnterFn || canEnterFn(f.id)) : [];
    const univBuckets = [
      { id: 'parties', label: 'Counterparties & Sites', icon: 'univ_parties' },
      { id: 'staff', label: isFleetIndustry ? 'Staff & Fleet' : 'Staff & Roles', icon: isFleetIndustry ? 'univ_fleet' : 'univ_staff' },
      { id: 'catalog', label: 'Catalog, Categories & Tax', icon: 'univ_catalog' }
    ];
    let univBucketScope = (activeGroup.universalGroup && typeof groupOverride === 'string' && groupOverride.startsWith('univ_'))
      ? groupOverride.slice(5)
      : '';
    if (univBucketScope && !univVis.some(f => f.univBucket === univBucketScope)) {
      univBucketScope = '';
    }
    const activeBucketMeta = univBucketScope ? univBuckets.find(b => b.id === univBucketScope) : null;
    const activeModuleLabel = activeBucketMeta ? activeBucketMeta.label : activeGroup.label;
    const activeModuleIcon = activeBucketMeta ? activeBucketMeta.icon : activeGroup.icon;

    const domGroupHtml = domainGroups.map(dg =>
      `<button type="button" class="pa-group-btn pa-dom-group-btn" data-dom-group="${esc(dg.id)}">${dg.icon ? ic(dg.icon) : ''}<span>${esc(dg.label)}</span></button>`
    ).join('');
    const sharedGroupHtml = FORM_GROUPS.map(g => {
      const visibleForms = g.forms.filter(f => !canEnterFn || canEnterFn(f.id));
      if (!visibleForms.length) return '';
      const isAct = g.id === activeGroup.id && !univBucketScope;
      return `<button type="button" class="pa-group-btn${g.universalGroup ? ' is-universal-group' : ''} ${isAct ? 'active' : ''}" data-pa-group="${esc(g.id)}">${g.icon ? ic(g.icon) : ''}<span>${esc(g.label)}</span></button>`;
    }).join('');
    const univSubHubBtnsHtml = univVis.length
      ? univBuckets.map(b => {
          if (!univVis.some(f => f.univBucket === b.id)) return '';
          const isAct = Boolean(activeGroup.universalGroup && univBucketScope === b.id);
          return `<button type="button" class="pa-group-btn pa-univ-hub-btn ${isAct ? 'active' : ''}" data-pa-univ-hub="${esc(b.id)}">${ic(b.icon)}<span>${esc(b.label)}</span></button>`;
        }).join('')
      : '';

    const subtabsHtml = (() => {
      const vis = activeGroup.forms.filter(f => !canEnterFn || canEnterFn(f.id));
      if (activeGroup.universalGroup && univBucketScope) {
        return vis.filter(f => f.univBucket === univBucketScope).map(f => `
          <button type="button" class="modal-tab ${f.id === activeForm ? 'active' : ''}" data-form="${esc(f.id)}">
            <span>${esc(f.label)}</span>
          </button>`).join('');
      }
      if (activeGroup.universalGroup) {
        const renderTab = f => `<button type="button" class="modal-tab ${!groupOverride || groupOverride === 'universal' ? (f.id === activeForm ? 'active' : '') : ''}" data-form="${esc(f.id)}"><span>${esc(f.label)}</span></button>`;
        const bucketed = univBuckets.map(b => {
          const items = vis.filter(f => f.univBucket === b.id);
          if (!items.length) return '';
          return `<div class="pa-univ-bucket" data-univ-bucket="${esc(b.id)}"><span class="pa-univ-bucket-lbl">${esc(b.label)}</span><div class="pa-univ-bucket-tabs">${items.map(renderTab).join('')}</div></div>`;
        }).join('');
        const leftovers = vis.filter(f => !univBuckets.some(b => b.id === f.univBucket)).map(renderTab).join('');
        return bucketed + leftovers;
      }
      const showRawPr = activeGroup.id === 'raw' && (!canEnterFn || canEnterFn('pricerule_raw'));
      const isHoldingScope = groupOverride === 'extended' || (typeof window !== 'undefined' && typeof window.__mfgGetActiveIndustry === 'function' && window.__mfgGetActiveIndustry() === 'Holding & Treasury');
      const rawPrTab = showRawPr ? `
          <button type="button" class="modal-tab ${groupOverride === 'raw' && activeForm === 'pricerule' ? 'active' : ''}" data-form="pricerule_raw" data-ui-tip="Add or update a Material &amp; Transport rate agreement">
            <span>Material &amp; Transport Rate</span>
          </button>` : '';
      const rawAnchorObj = showRawPr ? (['raw', 'jv'].map(id => vis.find(f => f.id === id)).find(Boolean) || null) : null;
      // Each tab is one item; companion tabs (Commission Rule, Material & Transport Rate) are items of their own so
      // they rank on their own usage. Extended Entry stays glued to External Cash (Holding only).
      const items = [];
      if (showRawPr && !rawAnchorObj) items.push({ id: 'pricerule_raw', html: rawPrTab });
      vis.forEach(f => {
        let baseTab = `
          <button type="button" class="modal-tab ${!groupOverride && f.id === activeForm ? 'active' : ''}" data-form="${esc(f.id)}">
            <span>${esc(f.label)}</span>${f.universal && !activeGroup.universalGroup ? '<span class="tbl-univ-tag">All Entities</span>' : ''}
          </button>`;
        if (activeGroup.id === 'treasury' && f.id === 'external' && isHoldingScope && (!canEnterFn || canEnterFn('external'))) {
          baseTab += `
          <button type="button" class="modal-tab ${groupOverride === 'extended' && activeForm === 'external' ? 'active' : ''}" data-form="extended" data-ui-tip="Record a Holding Extended Stakeholder Ledger cash inflow, outflow, or opening balance">
            <span>Extended Entry</span>
          </button>`;
        }
        items.push({ id: f.id, html: baseTab });
        if (activeGroup.id === 'sales' && f.id === 'pricerule') {
          items.push({ id: 'pricerule_comm', html: `
          <button type="button" class="modal-tab ${groupOverride === 'comm' && activeForm === 'pricerule' ? 'active' : ''}" data-form="pricerule_comm" data-ui-tip="Add or step a per-unit Sales Commission rule by Product, Date Window &amp; Unit (m³ / Ton)">
            <span>Commission Rule</span>
          </button>` });
        }
        if (rawAnchorObj && f.id === rawAnchorObj.id) items.push({ id: 'pricerule_raw', html: rawPrTab });
      });
      let usage = null;
      try {
        if (opts && typeof opts.formUsage === 'function') usage = opts.formUsage(items.map(it => it.id));
        else if (opts && opts.formUsage && typeof opts.formUsage === 'object') usage = opts.formUsage;
      } catch (_) { usage = null; }
      const pinnedId = activeGroup.forms[0] ? activeGroup.forms[0].id : '';
      return rankTabsByUsage(items, usage, pinnedId).map(it => it.html).join('');
    })();

    return `
      <div class="pa-modal-hub-row">
        <div class="pa-module-switch-wrap" id="entryModuleSwitchWrap">
          <button type="button" class="pa-module-switch-btn${activeGroup.universalGroup ? ' is-universal-module' : ''}" id="entryModuleSwitchBtn" aria-haspopup="true" aria-expanded="false">
            ${activeModuleIcon ? ic(activeModuleIcon) : ''}<span class="pa-mod-kicker">Module:</span><span class="pa-mod-name">${esc(activeModuleLabel)}</span><span class="pa-mod-caret" aria-hidden="true">${ic('chevron_down')}</span>
          </button>
          <div class="pa-modal-groups pa-module-popover" id="entryModulePopover" hidden>
            ${domGroupHtml}${sharedGroupHtml}${univSubHubBtnsHtml}
          </div>
        </div>
        <div class="pa-modal-subtabs${(activeGroup.universalGroup && !univBucketScope) ? ' is-universal-subtabs' : ''}" role="tablist">
          ${subtabsHtml}
        </div>
      </div>
    `;
  }

  // ==================== SECONDARY FORMS (GROUPS 2, 3, 4 — 18 FORMS) ====================
  function secHdr(title, sub) {
    return `<div class="pa-form-sec-hdr"><span>${title}</span>${sub ? `<small>${sub}</small>` : ''}</div>`;
  }
  function fld(label, inner, opts = {}) {
    const lockAttr = opts.lockField ? ` data-policy-lock="${esc(opts.lockField)}" data-lock-reason="${esc(opts.lockReason || 'Locked by business rule')}"` : '';
    const lockPill = opts.lockField ? `<span class="pa-lock-pill locked" data-lock-pill="${esc(opts.lockField)}" data-toggle-field-lock="${esc(opts.lockField)}" title="${esc(opts.lockReason || 'Locked by policy')}">${ic('lock')} <span class="lp-short">Locked</span><span class="sr-only"> LOCKED</span></span>` : '';
    return `<div class="form-field${opts.span ? ' span-3' : ''}${opts.span2 ? ' span-2' : ''}${opts.cls ? ' ' + opts.cls : ''}${opts.lockField ? ' is-policy-locked' : ''}"${opts.id ? ` id="${opts.id}"` : ''}${lockAttr}${opts.hidden ? ' hidden' : ''}><label><span class="pa-fld-lbl">${label}</span>${lockPill}${opts.labelRightHtml || ''}</label>${inner}${opts.afterHtml || ''}${opts.hint != null ? `<span class="hint"${opts.hintId ? ` id="${opts.hintId}"` : ''}>${opts.hint}</span>` : ''}</div>`;
  }
  function inp(id, type, value, attrs = '') {
    if (type === 'time') {
      return `<input type="text" data-time24="1" inputmode="numeric" maxlength="5" placeholder="HH:MM" class="pa-time24-input mono" id="${id}" value="${esc(value == null ? '' : value)}" autocomplete="off" ${attrs}>`;
    }
    return `<input type="${type}" id="${id}" value="${esc(value == null ? '' : value)}" autocomplete="off" ${attrs}>`;
  }
  function sel(id, options, value, attrs = '') {
    return `<select id="${id}" ${attrs}>${options.map(o => {
      const [v, l] = Array.isArray(o) ? o : [o, o];
      return `<option value="${esc(v)}" ${String(v) === String(value) ? 'selected' : ''}>${esc(l)}</option>`;
    }).join('')}</select>`;
  }
  function dl(id, values) {
    return `<datalist id="${id}">${values.map(v => `<option value="${esc(v)}">`).join('')}</datalist>`;
  }
  function dlMeta(id, items) {
    return `<datalist id="${id}">${items.map(it => {
      const [v, m] = Array.isArray(it) ? it : [it, ''];
      return `<option value="${esc(v)}"${m ? ` data-meta="${esc(m)}"` : ''}>`;
    }).join('')}</datalist>`;
  }

  function renderExtendedFormBody(fType, ctx, helpers) {
    const rec = getRecords(ctx);
    const isFleetInd = !(helpers && helpers.isFleetIndustry === false);
    const isMfgInd = !(helpers && helpers.isMfgIndustry === false);
    const comps = helpers.allowedCompanyNames();
    const company = (ctx && ctx.STATE && ctx.STATE.modalGroupOverride === 'extended' && comps.includes('Bdeir Holding')) ? 'Bdeir Holding' : helpers.defaultEntryCompany();
    const today = todayISO();
    const dateAttrs = `min="${MIN_DATE}" max="${today}" required`;
    const stCo = String((ctx && ctx.STATE && ctx.STATE.company) || '').trim();
    const isSingleBuScope = Boolean((stCo && stCo !== 'manufacturing-group' && !stCo.startsWith('industry:')) || comps.length <= 1);
    const companyField = fld('Company (BU) *', sel('f_company', comps, company), { id: 'wrap_f_company', hidden: isSingleBuScope });
    const lockedDateField = (lbl = 'Transaction Date *') => fld(lbl, inp('f_date', 'date', today, `${dateAttrs} readonly`), {
      id: 'wrap_f_date',
      lockField: 'f_date',
      lockReason: 'Locked to entry date for Cash Flow accuracy — use Reporting Date for report adjustments',
      afterHtml: `<div class="repdate-bar"><button type="button" class="repdate-toggle-btn" id="toggleRepDateBtn">${ic('calendar')} Different Reporting Date?</button><span class="hint" id="hint_date"></span></div>`
    });
    const collapsibleRepDateField = () => fld('Reporting Date *', inp('f_repdate', 'date', today, dateAttrs), {
      id: 'wrap_f_repdate',
      hidden: true,
      afterHtml: `<div class="repdate-bar"><div class="repdate-actions"><button type="button" class="repdate-reset-btn" id="resetRepDateBtn">× Same as Transaction Date</button><button type="button" class="repdate-pin-btn" id="pinBatchRepDateBtn" aria-pressed="false" data-ui-tip="Keep this Reporting Date pinned across consecutive new entries until cleared">${ic('calendar')} Pin for Batch</button></div><span class="hint" id="hint_repdate"></span></div>`
    });
    const fIdx = (helpers && typeof helpers.getFreqIndex === 'function')
      ? helpers.getFreqIndex()
      : (typeof window !== 'undefined' && typeof window.MFG_FREQ === 'function' ? window.MFG_FREQ() : null);
    const uoms = uniqSorted((rec.uoms || []).map(u => u.name).concat(['m³', 'Ton', 'Truck', 'Piece', 'Bag', 'Litre', 'kg']), fIdx && fIdx.uom);
    const prodByName = {};
    (rec.products || []).forEach(p => { if (p && p.name && !prodByName[p.name]) prodByName[p.name] = p; });
    const buildFallbackProdMetaItems = (sideKey) => {
      const fMap = sideKey === 'raw' ? (fIdx && fIdx.productRaw) : (sideKey === 'sales' || sideKey === 'comm' ? (fIdx && fIdx.productSales) : (fIdx && fIdx.product));
      return uniqSorted((rec.products || []).map(p => p.name), fMap).map(n => {
        const p = prodByName[n];
        const u = (p && p.uom) || 'm³';
        const tf = p && Number(p.ton_factor) ? Number(p.ton_factor) : 0;
        return [n, u + (tf && tf !== 1 ? ` · 1 m³ = ${tf} t` : '')];
      });
    };
    const custNames = helpers.customerNames();
    const supNames = helpers.supplierNames();
    const truckOwnerPool = uniqSorted(supNames.concat(custNames), fIdx && fIdx.truckOwner);
    const siteNames = helpers.siteNames();
    const equipNames = helpers.equipmentNames();
    const driverNames = helpers.driverNames();
    const staffNames = uniqSorted(
      (rec.staff_members || []).filter(s => s && !s.voided).map(s => s.name || s.staff)
        .concat((rec.employments || []).filter(e => e && !e.voided).map(e => e.staff || e.name))
        .concat((rec.salaries || []).filter(s => s && !s.voided).map(s => s.staff))
        .concat((rec.attendance || []).filter(a => a && !a.voided).map(a => a.staff))
        .concat((rec.freelance_entries || []).filter(f => f && !f.voided).map(f => f.staff))
        .concat((rec.logistics_allowances || []).filter(l => l && !l.voided).map(l => l.staff)),
      fIdx && fIdx.staff
    );
    const inferRoleCatLocal = rn => {
      const s = String(rn || '').trim();
      if (!s) return '';
      if (/driver|chauffeur|mixer|tipper|dispatch/i.test(s)) return 'Fleet & Drivers';
      if (/crusher|loader|excavat|bulldozer|plant|weighbridge|quality|batch/i.test(s)) return 'Plant & Production';
      if (/mechanic|electric|weld|workshop|lubric|repair|garage/i.test(s)) return 'Maintenance & Workshop';
      if (/manager|accountant|cashier|admin|hr|director|clerk\b.*office/i.test(s)) return 'Management & Admin';
      if (/freelance|subcontract/i.test(s)) return 'Freelance & Subcontract';
      return 'Site & Operations';
    };
    const roleCatByNorm = {};
    (rec.staff_roles || []).forEach(sr => {
      if (!sr || sr.voided) return;
      const rk = norm(sr.name || sr.role);
      if (rk && sr.category) roleCatByNorm[rk] = sr.category;
    });
    const resolveRoleCat = rn => {
      const rk = norm(rn);
      if (!rk) return '';
      return roleCatByNorm[rk] || inferRoleCatLocal(rn);
    };
    const roleNames = uniqSorted(
      (rec.staff_roles || []).filter(r => r && !r.voided).map(r => r.name || r.role)
        .concat(['Driver', 'Plant Operator', 'Crusher Operator', 'Loader Operator', 'Excavator Operator', 'Mechanic', 'Electrician', 'Weighbridge Clerk', 'Site Supervisor', 'Guard', 'General Labour', 'Accountant', 'Operations Manager'])
        .concat((rec.staff_assignments || []).filter(a => a && !a.voided).map(a => a.role))
        .concat((rec.employments || []).filter(e => e && !e.voided).map(e => e.role))
        .concat((rec.staff_members || []).filter(s => s && !s.voided).map(s => s.role)),
      fIdx && fIdx.role
    );
    const roleMetaItems = roleNames.map(rn => [rn, resolveRoleCat(rn)]);
    const roleCatNames = uniqSorted(
      ['Fleet & Drivers', 'Plant & Production', 'Maintenance & Workshop', 'Site & Operations', 'Management & Admin', 'Guest Service', 'Freelance & Subcontract']
        .concat((rec.staff_roles || []).filter(r => r && !r.voided).map(r => r.category)),
      (fIdx && fIdx.forCol ? fIdx.forCol('role_category') : undefined)
    );
    const frozenRoleCatField = (valStr = '') => fld('Role Category', inp('f_emp_cat', 'text', valStr, 'readonly tabindex="-1" aria-readonly="true" class="pa-locked-input" placeholder="Auto-filled from selected Role"'), {
      id: 'wrap_role_cat',
      cls: 'is-policy-locked is-role-cat-frozen',
      labelRightHtml: `<span class="pa-lock-pill locked" data-role-cat-frozen="1" data-ui-tip="Automatically linked to the selected Role" style="pointer-events:none;cursor:default">${ic('lock')} <span class="lp-short">Locked</span><span class="sr-only"> LOCKED</span></span>`
    });
    const counterpartyNames = uniqSorted(['Bdeir Holding', 'WTC', 'BBConstruction', 'Lions Transport', 'Cash Till', 'Bank Audi', 'Blom Bank'].concat((rec.loans || []).map(l => l.lender || l.counterparty || l.name)).concat((rec.external_movements || []).map(x => x.counterparty || x.name)).concat(supNames), fIdx && fIdx.counterparty);
    const activeFormInd = (typeof window !== 'undefined' && typeof window.__mfgGetActiveIndustry === 'function')
      ? (window.__mfgGetActiveIndustry() || 'Manufacturing')
      : 'Manufacturing';
    const isMfgForm = activeFormInd === 'Manufacturing';
    const isRowInFormInd = r => r && !r.voided && (isMfgForm
      ? (!r._multiIndustrySeed && (!r._industry || r._industry === 'Manufacturing'))
      : r._industry === activeFormInd);
    const regNames = uniqSorted((rec.regions || []).filter(isRowInFormInd).map(r => r.name).concat([
      'Beirut', 'Mount Lebanon', 'South Lebanon', 'Bekaa', 'North Lebanon', 'Nabatieh',
      'Metn', 'Keserwan', 'Baabda', 'Aley', 'Chouf', 'Saida', 'Tyre', 'Jbeil', 'Batroun', 'Chekka',
      'Tripoli', 'Koura', 'Zgharta', 'Akkar', 'Zahle', 'Chtaura', 'West Bekaa', 'Rachaiya',
      'Baalbek', 'Hermel', 'Jezzine', 'Bint Jbeil', 'Marjayoun', 'Hasbaya', 'Jounieh', 'Zouk Mosbeh',
      'Dbayeh', 'Antelias', 'Zalka', 'Broummana', 'Choueifat', 'Khaldeh', 'Damour', 'Sin El Fil',
      'Hazmieh', 'Hadath', 'Ghaziyeh', 'Sarafand', 'Dekwaneh', 'Jiyeh', 'Sibline', 'Borj Hammoud', 'Aawkar', 'Halat'
    ]), fIdx && fIdx.region);
    const adminHeaderHtml = `<div id="paAdminUnlockBox" hidden></div>`;
    const normFormCo = co => {
      const s = String(co || '').trim();
      if (!s || /^all$/i.test(s) || /^manufacturing-group$/i.test(s) || /^industry:/i.test(s)) return '';
      const cc = (typeof window !== 'undefined' && typeof window.__mfgCanonCompany === 'function') ? window.__mfgCanonCompany(s) : s;
      return norm(cc);
    };
    const activeFormCo = normFormCo(company);
    const empByStaff = {};
    const empByStaffCo = {};
    const empCosByStaff = {};
    (rec.employments || []).forEach(e => {
      if (!e || e.voided) return;
      const sn = norm(e.staff || e.name);
      if (!sn) return;
      const isCur = String(e.status || '').toLowerCase() === 'current';
      const pickBetter = prev => {
        const prevCur = prev && String(prev.status || '').toLowerCase() === 'current';
        return !prev || (isCur && !prevCur) || (isCur === prevCur && String(e.start_date || '') > String(prev.start_date || ''));
      };
      if (pickBetter(empByStaff[sn])) empByStaff[sn] = e;
      const ec = normFormCo(e.company);
      if (ec) {
        if (!empCosByStaff[sn]) empCosByStaff[sn] = new Set();
        empCosByStaff[sn].add(ec);
        const ck = `${ec}|${sn}`;
        if (pickBetter(empByStaffCo[ck])) empByStaffCo[ck] = e;
      }
    });
    const staffMasterByNorm = {};
    const staffMasterByCo = {};
    const staffMasterUnscopedAmbig = new Set();
    const staffMasterAnyAmbig = new Set();
    const staffMasterCos = {};
    (rec.staff_members || []).forEach(sm => {
      if (!sm || sm.voided) return;
      const sk = norm(sm.name || sm.staff);
      if (!sk) return;
      const sc = normFormCo(sm.company);
      if (sc) {
        const ck = `${sc}|${sk}`;
        if (!staffMasterByCo[ck]) staffMasterByCo[ck] = sm;
        if (!staffMasterCos[sk]) staffMasterCos[sk] = new Set();
        staffMasterCos[sk].add(sc);
        if (staffMasterCos[sk].size > 1) staffMasterAnyAmbig.add(sk);
      } else {
        if (staffMasterByNorm[sk]) staffMasterUnscopedAmbig.add(sk);
        else staffMasterByNorm[sk] = sm;
      }
    });
    const staffMetaItems = staffNames.map(n => {
      const nk = norm(n);
      const singleCoEmp = !(empCosByStaff[nk] && empCosByStaff[nk].size > 1);
      const e = activeFormCo
        ? (empByStaffCo[`${activeFormCo}|${nk}`] || null)
        : (singleCoEmp ? (empByStaff[nk] || null) : null);
      const sm = activeFormCo
        ? (staffMasterByCo[`${activeFormCo}|${nk}`] || (!staffMasterUnscopedAmbig.has(nk) ? staffMasterByNorm[nk] : null))
        : (!staffMasterUnscopedAmbig.has(nk) && staffMasterByNorm[nk]
            ? staffMasterByNorm[nk]
            : (!staffMasterAnyAmbig.has(nk) && staffMasterCos[nk] && staffMasterCos[nk].size === 1
                ? staffMasterByCo[`${Array.from(staffMasterCos[nk])[0]}|${nk}`]
                : null));
      const coForShift = (e && e.company) || (sm && sm.company) || company;
      const sh = (fType === 'attendance' && helpers && typeof helpers.resolveStaffShiftForDate === 'function')
        ? helpers.resolveStaffShiftForDate(n, coForShift, today)
        : null;
      const parts = [];
      if (sh && sh.badgeLabel && sh.id !== 'off') parts.push(sh.badgeLabel);
      const fatherName = String((sm && sm.father_name) || (e && e.father_name) || '').trim();
      if (fatherName) parts.push(`Father: ${fatherName}`);
      if (e) {
        if (e.role || e.position || (sm && sm.role)) parts.push(e.role || e.position || sm.role);
        const fxHelper = (typeof window !== 'undefined' && window.MFG_FX) ? window.MFG_FX : null;
        const baseNet = (fxHelper && typeof fxHelper.contractPackageUsd === 'function')
          ? round2(fxHelper.contractPackageUsd(e))
          : round2(Number(e.salary_usd || e.amount || 0) + Number(e.reimbursement || 0));
        if (e.salary_pending && fType !== 'attendance') parts.push('Salary Pending ($0)');
        else if (baseNet > 0 && fType !== 'attendance') parts.push(`${fmtUsd(baseNet)}/mo`);
        if (e.company) parts.push(e.company);
      } else if (sm) {
        if (sm.role) parts.push(sm.role);
        else if (sm.worker_category) parts.push(sm.worker_category);
        parts.push('Universal Staff');
      }
      return [n, parts.join(' · ')];
    });

    if (fType === 'pricerule') {
      const grpOverride = (ctx && ctx.STATE && ctx.STATE.modalGroupOverride) || '';
      const isCommForm = grpOverride === 'comm';
      const isRawForm = grpOverride === 'raw';
      const prSide = isRawForm ? 'raw' : (isCommForm ? 'comm' : 'sales');
      const prProdMetaItems = (helpers && typeof helpers.domainProductMetaItems === 'function')
        ? helpers.domainProductMetaItems(prSide, company)
        : buildFallbackProdMetaItems(prSide);
      const prSiteItems = (helpers && typeof helpers.siteMetaItems === 'function')
        ? helpers.siteMetaItems(isRawForm ? 'raw' : 'sales')
        : helpers.siteNames(isRawForm ? 'raw' : 'sales').map(n => [n, '']);
      const prSupNames = helpers.supplierNames(isRawForm ? 'raw_owner' : 'all');
      const prUomOpts = [
        ['m³', 'Per m³'],
        ['Ton', 'Per Ton'],
        ['Truck', 'Per Truck Load']
      ];
      const ruleTypeOpts = isRawForm
        ? ['Purchase Price (Site)', 'Transport Price (Site)']
        : ['Sales (Delivery)', 'Sales (Pickup)', 'List Price'];
      const defRuleType = isRawForm ? 'Purchase Price (Site)' : 'Sales (Delivery)';
      return `
        ${adminHeaderHtml}
        <div class="form-grid-3">
          <div class="pa-form-sec-hdr"><span id="pr_sec1_hdr">${isCommForm ? '1. Commission Product, Plant Owner &amp; Effective Date Window' : (isRawForm ? '1. Raw Material Site, Supplier / Hauler &amp; Effective Window' : '1. Sales Agreement Scope &amp; Customer')}</span></div>
          ${companyField}
          ${fld(isCommForm ? 'Effective Start Date *' : 'Start Date *', inp('f_date', 'date', today), { id: 'wrap_pr_startdate' })}
          ${fld(isCommForm ? 'Effective End Date (Optional · blank = Open)' : 'End Date (Optional)', inp('f_enddate', 'date', ''), { id: 'wrap_pr_enddate' })}
          ${isCommForm
            ? `<input type="hidden" id="f_ruletype" value="Commission">`
            : fld('Rule Type *', sel('f_ruletype', ruleTypeOpts, defRuleType), { id: 'wrap_pr_ruletype' })}
          ${fld(isRawForm ? 'Raw Material / Grade *' : 'Product / Grade *', inp('f_product', 'text', '', 'list="dl_pr_prods" placeholder="Select or type grade..."') + dlMeta('dl_pr_prods', prProdMetaItems), { id: 'wrap_pr_product' })}
          ${fld('Customer *', inp('f_customer', 'text', '', 'list="dl_customers" placeholder="Select or type customer..."') + dl('dl_customers', custNames), { id: 'wrap_pr_customer', hidden: isCommForm || isRawForm })}
          ${fld(isCommForm ? 'Plant Owner / Beneficiary *' : (isRawForm ? 'Site Owner / Material Supplier *' : 'Supplier / Hauler *'), inp('f_supplier', 'text', '', 'list="dl_suppliers" placeholder="Select or type supplier..."') + dl('dl_suppliers', prSupNames), { id: 'wrap_pr_supplier', hidden: !isCommForm && !isRawForm })}
          ${fld(isRawForm ? 'Source Site *' : 'Delivery Site', inp('f_site', 'text', '', 'list="dl_sites" placeholder="Select or type site..."') + dlMeta('dl_sites', prSiteItems), { id: 'wrap_pr_site', hidden: isCommForm, hintId: 'hint_pr_site', hint: '' })}
          ${fld('Site Region *', inp('f_site_region', 'text', '', 'list="dl_pr_regions" placeholder="Select region for site transport..."') + dl('dl_pr_regions', regNames), { id: 'wrap_pr_site_region', hidden: true, hintId: 'hint_pr_site_region', hint: 'Region and Site are both required when adding transportation with our trucks or associated 3rd-party haulers.' })}
          <div class="form-field span-3 pr-unpriced-grades-bar" id="prUnpricedGradesBar" hidden></div>
          <div class="form-field span-3" id="prAreaSiteWrap" hidden></div>
          <div class="form-field span-3 quarry-landed-callout" id="wrap_pr_incl_transport" hidden>
            <input type="checkbox" id="f_pr_incl_transport" hidden>
            <div><b>Supplier Delivers (Delivery Included):</b> Rate includes supplier delivery to plant; no separate transport charge ($0 transport · Region optional)</div>
          </div>
          <div id="pr_comm_history_box" class="form-field span-3" ${isCommForm ? '' : 'hidden'} style="background:var(--surface-2);border:1px solid var(--line);border-left:3px solid var(--brass);border-radius:6px;padding:8px 12px;font-size:12px;line-height:1.45"></div>
          <div class="pa-form-sec-hdr"><span id="pr_sec2_hdr">${isCommForm ? '2. Commission Unit &amp; Rate' : '2. Pricing &amp; Volume Tiers'}</span></div>
          ${fld(isCommForm ? 'Commission Unit *' : 'Material Pricing Unit *', sel('f_uom', prUomOpts, 'm³'), { id: 'wrap_pr_uom', hintId: 'hint_pr_uom', hint: '' })}
          ${isRawForm ? `<div class="form-field" id="wrap_pr_paydir" hidden>
            <label><span class="pa-fld-lbl">Who Pays *</span></label>
            <input type="hidden" id="f_pr_paydir" value="we_pay">
            <div class="exp-price-mode-bar wh-dir-bar pr-paydir-bar" id="prPayDirBar" role="group" aria-label="Who pays for the material">
              <button type="button" class="uom-qpill is-pr-we-pay active" data-pr-paydir="we_pay" aria-pressed="true">We Pay the Site</button>
              <button type="button" class="uom-qpill is-pr-site-pays" data-pr-paydir="site_pays" aria-pressed="false">The Site Pays Us</button>
            </div>
            <span class="hint" id="hint_pr_paydir"></span>
          </div>` : ''}
          ${fld(isCommForm ? 'Commission Rate ($ / m³) *' : 'Material Unit Price ($ / m³) *', inp('f_unitprice', 'number', '0.00', isRawForm ? 'step="0.01"' : 'step="0.01" min="0"'), { id: 'wrap_pr_matprice', hintId: 'hint_pr_matprice', hint: '' })}
          <div class="form-field check-field" id="wrap_pr_nomatcharge" ${isCommForm || isRawForm ? 'hidden' : ''}><input type="checkbox" id="f_pr_nomatcharge"><label for="f_pr_nomatcharge">No material charge</label></div>
          ${fld('Transportation Pricing Unit', sel('f_rateper', prUomOpts, 'm³'), { id: 'wrap_pr_transrate', hidden: isCommForm || isRawForm, hintId: 'hint_pr_transrate', hint: '' })}
          ${fld('Transportation Unit Price ($ / m³)', inp('f_transunitprice', 'number', '0.00', isRawForm ? 'step="0.01"' : 'step="0.01" min="0"'), { id: 'wrap_pr_transprice', hidden: isCommForm || isRawForm, hintId: 'hint_pr_transprice', hint: '' })}
          ${fld('Target Truck Plate (Optional)', inp('f_pr_truck', 'text', '', 'list="dl_equip" placeholder="Select specific truck to adjust its m³..."') + dl('dl_equip', equipNames), { id: 'wrap_pr_truck', hidden: isCommForm, hintId: 'hint_pr_truck', hint: 'Select a specific truck first to override its m³ capacity for this client or site.' })}
          ${fld('Client / Site Truck Size (m³)', inp('f_trucksize', 'number', '', 'step="0.5" min="0" placeholder="Overrides selected truck m³..."'), { id: 'wrap_pr_trucksize', hidden: true, hintId: 'hint_pr_trucksize', hint: 'Overrides the selected truck capacity (m³) on matching m³ tickets.' })}
          ${fld('Tier 1 Truck Size (m³)', inp('f_qty1', 'number', '', 'step="0.5" min="0" placeholder="e.g. 14 or 20 m³"'), { id: 'wrap_pr_tier1', hidden: isCommForm })}
          ${fld('Tier 1 Material Adj ($)', inp('f_adj1', 'number', '0.00', 'step="0.01"'), { id: 'wrap_pr_adj1', hidden: isCommForm })}
          ${fld('Tier 1 Transportation Adj ($)', inp('f_transadj1', 'number', '0.00', 'step="0.01"'), { id: 'wrap_pr_transadj1', hidden: isCommForm || isRawForm })}
          ${fld('Tier 2 Truck Size (m³)', inp('f_qty2', 'number', '', 'step="0.5" min="0" placeholder="e.g. 22 or 25 m³"'), { id: 'wrap_pr_tier2', hidden: true })}
          ${fld('Tier 2 Material Adj ($)', inp('f_adj2', 'number', '0.00', 'step="0.01"'), { id: 'wrap_pr_adj2', hidden: true })}
          ${fld('Tier 2 Transportation Adj ($)', inp('f_transadj2', 'number', '0.00', 'step="0.01"'), { id: 'wrap_pr_transadj2', hidden: true })}
          ${fld('Ex-Works Floor ($ / m³)', inp('f_floorprice', 'number', '', 'step="0.01" min="0" placeholder="Blank = lowest pickup price"'), { id: 'wrap_pr_floorprice', hidden: true, hintId: 'hint_pr_floorprice', hint: '' })}
          <div class="pa-form-sec-hdr" id="wrap_pr_fuel_hdr" hidden><span>3. Fuel Surcharge Clause (Optional)</span></div>
          ${fld('Diesel Price at Signing ($ / L)', inp('f_fuelbase', 'number', '', 'step="0.0001" min="0"'), { id: 'wrap_pr_fuelbase', hidden: true, hintId: 'hint_pr_fuelbase', hint: '' })}
          ${fld('Diesel Price Step ($ / L)', inp('f_fuelstep', 'number', '', 'step="0.01" min="0" placeholder="e.g. 0.05"'), { id: 'wrap_pr_fuelstep', hidden: true, hintId: 'hint_pr_fuelstep', hint: '' })}
          ${fld('Surcharge per Step ($ / m³)', inp('f_fuelsur', 'number', '', 'step="0.01" min="0" placeholder="e.g. 0.10"'), { id: 'wrap_pr_fuelsur', hidden: true, hintId: 'hint_pr_fuelsur', hint: '' })}
          <div id="prFloorStrip" class="form-field span-3 pr-floor-strip" hidden></div>
          ${fld('Notes', inp('f_notes', 'text', ''), { span: true })}
        </div>
        <div class="live-calc">
          <div><small id="lbl_calc_mat">${isCommForm ? 'Commission Rate' : 'Base Material + Trans'}</small><b id="calc_mat">$0.00 / u</b></div>
          <div><small id="lbl_calc_tr">${isCommForm ? 'Unit Equivalence' : 'Tier 1 Total per Load'}</small><b id="calc_tr">—</b></div>
          <div><small id="lbl_calc_vat">${isCommForm ? 'Effective Window' : 'Tier 2 Total per Load'}</small><b id="calc_vat">—</b></div>
          <div><small id="lbl_calc_total">${isCommForm ? 'Accrual Rate (GL 6222)' : 'Delivered Unit Price Total'}</small><b id="calc_total">$0.00</b></div>
        </div>
      `;
    }

    if (fType === 'vatinvoice') {
      const vPctLbl = fmtVatPctLbl(getActiveVatPct(today));
      return `
        ${adminHeaderHtml}
        <div class="form-grid-3">
          ${companyField}
          ${lockedDateField('Transaction Date *')}
          ${collapsibleRepDateField()}
          <div id="vatInvContextStrip" class="att-contract-strip" hidden></div>
          ${fld('Invoice Serial No. *', inp('f_ticketno', 'text', '', 'placeholder="e.g. VAT-2026-0412"'))}
          ${fld('Customer *', inp('f_customer', 'text', '', 'list="dl_customers" placeholder="Select or type customer..."') + dl('dl_customers', custNames), { hintId: 'hint_vat_cust', hint: '' })}
          ${fld('Net Amount Ex-VAT ($) *', inp('f_amount', 'number', '', 'step="0.01" min="0"'))}
          ${fld(`VAT ${vPctLbl} ($)`, inp('f_vat', 'number', '', 'step="0.01" min="0" readonly'), { id: 'wrap_f_vat', lockField: 'f_vat', lockReason: `Locked to ${vPctLbl} Statutory Tax formula (Net HT × ${vPctLbl})` })}
          ${fld('Payment Status', sel('f_status', [['Open', 'Open'], ['Settled', 'Settled'], ['Partial', 'Partial']], 'Open'))}
          ${(helpers && typeof helpers.renderBookScopeFieldHtml === 'function') ? helpers.renderBookScopeFieldHtml({ isMfg: isMfgInd }) : ''}
          ${fld('Notes', inp('f_notes', 'text', ''))}
        </div>
        <div class="live-calc">
          <div><small>Net HT</small><b id="calc_mat">$0.00</b></div>
          <div><small id="lbl_vatinv_pct">${vPctLbl} VAT</small><b id="calc_vat">$0.00</b></div>
          <div><small>Total TTC</small><b id="calc_total">$0.00</b></div>
          <div><small>Customer VAT Status</small><b id="calc_vat_status">${vPctLbl} Statutory VAT</b></div>
        </div>
      `;
    }

    if (fType === 'creditterm') {
      return `
        <div class="form-grid-3">
          ${companyField}
          ${fld('Effective Date *', inp('f_date', 'date', today))}
          ${fld('Customer *', inp('f_customer', 'text', '', 'list="dl_customers" placeholder="Select or type customer..."') + dl('dl_customers', custNames), { hintId: 'hint_ct_cust', hint: '' })}
          <div id="credTermContextStrip" class="att-contract-strip" hidden></div>
          ${fld('Payment Days (Net Days) *', inp('f_days', 'number', '30', 'step="1" min="0"'))}
          ${fld('Credit Limit ($)', inp('f_amount', 'number', '25000', 'step="100" min="0"'))}
          ${fld('Notes', inp('f_notes', 'text', ''))}
        </div>
        <div class="live-calc" id="credTermLiveCalc">
          <div><small>Current Open AR</small><b id="calc_ct_ar">$0.00</b></div>
          <div><small>Credit Limit</small><b id="calc_ct_lim">$25,000</b></div>
          <div><small>Available Headroom</small><b id="calc_ct_head">$25,000</b></div>
          <div><small>Account Status</small><b id="calc_ct_status">Within Limit</b></div>
        </div>
      `;
    }

    if (fType === 'customer') {
      return `
        <div class="form-grid-3">
          ${fld('Customer Name *', inp('f_customer', 'text', '', 'placeholder="Full legal / trade name"'))}
          ${fld('Official / Legal Invoice Name', inp('f_official_name', 'text', '', 'placeholder="Optional trade / MoF invoice name"'))}
          ${fld('Default Payment Method *', sel('f_method', [['Credit', 'Credit'], ['Cash', 'Cash']], 'Credit'))}
          ${fld('VAT Registered (11%)', sel('f_vatreg', [['No', 'No'], ['Yes', 'Yes — 11% VAT Applies']], 'No'))}
          ${fld('MOF Tax Number', inp('f_mof', 'text', '', 'placeholder="Ministry of Finance #"'), {
            id: 'wrap_cust_mof',
            afterHtml: '<span class="hint warn univ-mof-dup-hint" id="hint_cust_mof" hidden></span><label class="mof-shared-check" id="wrap_f_mof_shared" hidden style="display:flex;align-items:center;gap:6px;margin-top:5px;font-size:12px"><input type="checkbox" id="f_mof_shared_ok"><span>Authorized branch / shared legal taxpayer registration</span></label>'
          })}
          ${fld('Phone', inp('f_phone', 'tel', '', 'placeholder="+961 ..."'))}
          ${fld('Region', inp('f_region', 'text', '', 'list="dl_regions" placeholder="Select or type region..."') + dl('dl_regions', regNames))}
          <div class="form-field check-field"><input type="checkbox" id="f_declqty"><label for="f_declqty">Uses Customer-declared Qty on tickets</label></div>
          <div class="form-field check-field"><input type="checkbox" id="f_extinv"><label for="f_extinv">Requires External Invoice # on tickets</label></div>
          ${fld('Notes', inp('f_notes', 'text', ''), { span: true })}
        </div>
      `;
    }

    if (fType === 'supplier') {
      const defSupCat = isFleetInd ? 'Hauler / Truck Owner' : 'Supplies & Services';
      return `
        <div class="form-grid-3">
          ${secHdr('1. Supplier Identity (Universal Registry · All BUs)')}
          ${fld('Supplier Name *', inp('f_supplier', 'text', '', `list="dl_suppliers" placeholder="${isMfgInd ? 'Select or type supplier, hauler, or vendor name...' : 'Select or type supplier...'}"`) + dl('dl_suppliers', supNames))}
          <div class="form-field" id="wrap_f_category">
            <label for="supCategoryTrigger"><span class="pa-fld-lbl">Category *</span></label>
            <div class="pa-suggest-wrap pa-multiselect-wrap" id="supCategoryMultiWrap">
              <input type="hidden" id="f_category" value="${esc(defSupCat)}">
              <button type="button" class="pa-multiselect-trigger" id="supCategoryTrigger" aria-haspopup="listbox" aria-expanded="false">
                <div class="pa-ms-chips" id="supCategoryChips">
                  <span class="pa-ms-chip${isFleetInd ? ' is-hauler-chip' : ''}" data-ms-val="${esc(defSupCat)}">${esc(defSupCat)}</span>
                </div>
                <span class="pa-ms-count" id="supCategoryCount" hidden>1</span>
                <span class="pa-suggest-caret" aria-hidden="true">▾</span>
              </button>
              <div class="pa-suggest-menu pa-multiselect-menu" id="supCategoryMenu" role="listbox" aria-multiselectable="true" hidden></div>
            </div>
            <span class="hint" id="hint_sup_category">${isFleetInd ? 'Hauler / Truck Owner opens Fleet &amp; Drivers below' : ''}</span>
          </div>
          ${fld('Phone', inp('f_phone', 'tel', '', 'placeholder="+961 ..."'))}
          ${fld('Region', inp('f_region', 'text', '', 'list="dl_regions" placeholder="Select or type region..."') + dl('dl_regions', regNames))}
          ${fld('Default Payment Method', sel('f_method', [['Credit', 'Credit'], ['Cash', 'Cash']], 'Credit'))}
          ${fld('Standing Discount (%)', inp('f_standing_disc', 'number', '', 'step="0.1" min="0" max="100" inputmode="decimal" placeholder="0 (optional)"'), { hint: 'Optional agreed supplier discount % · flags $0 invoices & offers 1-tap apply' })}
          ${fld('MOF Tax Number', inp('f_mof', 'text', '', 'placeholder="Tax / MOF registration #"'), {
            id: 'wrap_sup_mof',
            afterHtml: '<span class="hint warn univ-mof-dup-hint" id="hint_sup_mof" hidden></span><label class="mof-shared-check" id="wrap_f_mof_shared" hidden style="display:flex;align-items:center;gap:6px;margin-top:5px;font-size:12px"><input type="checkbox" id="f_mof_shared_ok"><span>Authorized branch / shared legal taxpayer registration</span></label>'
          })}
          <div class="form-field check-field"><input type="checkbox" id="f_iva"><label for="f_iva">VAT Registered (11% Input VAT)</label></div>
          <div class="form-field span-3" id="wrap_sup_drivers"${isFleetInd ? '' : ' hidden'}>
            ${secHdr('2. Hauler Fleet & Drivers (Auto-Enabled when Hauler / Truck Owner is Selected)')}
            <div class="pa-owner-drivers-panel">
              <div class="pa-owner-drivers-add">
                <div class="form-field">
                  <label for="f_sup_drv_name"><span class="pa-fld-lbl">Driver</span></label>
                  <input type="text" id="f_sup_drv_name" list="dl_drivers" placeholder="Enter driver name to link or add..." autocomplete="off">
                  ${dl('dl_drivers', driverNames)}
                </div>
                <div class="form-field">
                  <label for="f_sup_drv_phone"><span class="pa-fld-lbl">Phone</span></label>
                  <input type="text" id="f_sup_drv_phone" placeholder="+961 ..." autocomplete="off">
                </div>
                <div class="form-field">
                  <label for="f_sup_drv_truck"><span class="pa-fld-lbl">Default Truck</span></label>
                  <input type="text" id="f_sup_drv_truck" list="dl_equip" placeholder="Assign default truck..." autocomplete="off">
                  ${dl('dl_equip', equipNames)}
                </div>
                <div class="form-field pa-owner-drivers-btn-wrap">
                  <label><span class="pa-fld-lbl">&nbsp;</span></label>
                  <button type="button" class="btn btn-brass" id="btnAddSupDriver">+ Add Driver to Owner</button>
                </div>
              </div>
              <div id="supOwnerDriversList" class="pa-owner-drivers-list"></div>
            </div>
          </div>
          ${fld('Notes', inp('f_notes', 'text', ''), { span: true })}
        </div>
      `;
    }

    if (fType === 'item') {
      const mfgWhSeeds = isMfgInd ? ['WTC Main Warehouse', 'BBConstruction Spare Store', 'Lions Garage Store', 'Crusher Site Store'] : [];
      const whLocations = uniqSorted(
        mfgWhSeeds
          .concat((rec.warehouse_movements || []).map(r => r && r.location))
          .concat((rec.expense_items || []).map(r => r && r.warehouse_location))
          .concat((rec.items || []).map(r => r && (r.default_location || r.warehouse_location))),
        fIdx && fIdx.warehouseLoc
      );
      const itemSubcats = uniqSorted(
        [
          'Filters (Oil, Fuel, Air, Hydraulic)',
          'Tires, Tubes & Rims',
          'Electrical, Batteries & Motors',
          'Brakes, Clutch & Drivetrain',
          'Hydraulic Hoses, Pumps & Cylinders',
          'Conveyor Belts, Rollers & Pulleys',
          'Bearings & Bushings',
          'Crusher & Screen Wear Parts',
          'Bolts, Nuts, Pins & Fasteners',
          'Engine, Cooling & Mechanical Parts',
          'Engine Oil (15W-40)',
          'Hydraulic Oil (68)',
          'Gear & Transmission Oil (90 / ATF)',
          'Grease & Lubrication',
          'Diesel',
          'Gasoline (Benzine)',
          'Fuel Additives & AdBlue',
          'Hand & Power Tools',
          'Welding & Cutting Consumables',
          'Safety Gear, PPE & Workshop Supplies'
        ]
          .concat((rec.expense_subcategories || []).map(r => r && r.name))
          .concat((rec.items || []).map(r => r && r.subcategory)),
        fIdx && fIdx.subcategory
      );
      const itemCatOpts = isMfgInd
        ? [['Spare Parts', 'Spare Parts'], ['Oils & Lubricants', 'Oils & Lubricants'], ['Tools & Garage', 'Tools & Garage'], ['Plant Consumables', 'Plant Consumables'], ['Fuel', 'Fuel']]
        : [['Spare Parts', 'Spare Parts'], ['Oils & Lubricants', 'Oils & Lubricants'], ['Tools & Garage', 'Tools & Garage'], ['Fuel', 'Fuel']];
      return `
        <div class="form-grid-3">
          ${secHdr('1. Catalog Item Identity & Locked Unit (Universal Catalog · All BUs)')}
          ${fld('Item Name *', inp('f_item_name', 'text', '', 'placeholder="e.g. Fuel Filter, Hydraulic Oil 68, Drive Belt..."'), { id: 'wrap_f_item_name', hintId: 'hint_item_name', hint: 'Canonical item name shared across Expenses, Warehouse & Equipment Repairs.' })}
          ${fld('Item Category *', sel('f_item_cat', itemCatOpts, 'Spare Parts'), { id: 'wrap_f_item_cat' })}
          ${fld('Subcategory *', inp('f_item_subcat', 'text', '', 'list="dl_item_subcats" placeholder="Select or type subcategory..."') + dl('dl_item_subcats', itemSubcats), { id: 'wrap_f_item_subcat', hint: 'Links item to its Expense Subcategory across Equipment & Warehouse.' })}
          ${fld('Frozen Unit (UoM) *', sel('f_uom', [
            ['Piece', 'Piece (pcs)'],
            ['Set', 'Set'],
            ['Litre', 'Litre (L)'],
            ['kg', 'Kilogram (kg)'],
            ['Box', 'Box'],
            ['m', 'Meter (m)']
          ], 'Piece'), { id: 'wrap_f_uom', hintId: 'hint_item_uom', hint: 'Locks Unit permanently whenever this item is selected on Expense, Warehouse, or Repair entries.' })}
          ${fld('Reference Unit Price ($)', inp('f_default_cost', 'number', '', 'step="0.01" min="0" inputmode="decimal" placeholder="0.00"'), { id: 'wrap_f_default_cost' })}
          ${fld('Default Warehouse Store', inp('f_wh_loc', 'text', isMfgInd ? 'WTC Main Warehouse' : '', 'list="dl_item_wh_locs" placeholder="Default store or shelf..."') + dl('dl_item_wh_locs', whLocations), { id: 'wrap_f_wh_loc' })}
          ${fld('Min Reorder Alert Qty', inp('f_min_stock', 'number', '0', 'step="1" min="0" placeholder="0"'), { id: 'wrap_f_min_stock' })}
          ${fld('Notes', inp('f_notes', 'text', '', 'placeholder="Optional OEM part code, storage shelf, or supplier note..."'), { span: 2 })}
        </div>
        <div class="live-calc" id="itemCatalogLiveCalc">
          <div><small>Catalog Scope</small><b id="calc_item_scope">All Entities (Shared)</b></div>
          <div><small>Subcategory</small><b id="calc_item_subcat">All Subcategories</b></div>
          <div><small>Frozen Unit</small><b id="calc_item_uom">Piece</b></div>
          <div><small>Reference Price</small><b id="calc_item_cost">$0.00</b></div>
        </div>
      `;
    }

    if (fType === 'product') {
      const prodTypesOpts = isMfgInd
        ? [['Material', 'Material (Aggregate / Concrete / Block)'], ['Fuel', 'Fuel (Diesel)'], ['Lubricant', 'Lubricant / Oil'], ['Service', 'Service / Transport'], ['Part', 'Spare Part']]
        : [['Service', 'Service'], ['Material', 'Material'], ['Part', 'Spare Part'], ['Fuel', 'Fuel (Diesel)'], ['Lubricant', 'Lubricant / Oil']];
      return `
        <div class="form-grid-3">
          ${fld('Product Name *', inp('f_product', 'text', '', `placeholder="${isMfgInd ? 'e.g. Sand 0-4mm, Gravel 10-20mm' : 'Select or type product...'}"`))}
          ${fld('Default Unit (UoM) *', sel('f_uom', uoms, isMfgInd ? 'm³' : 'Piece'))}
          ${fld('Product Type *', sel('f_prodtype', prodTypesOpts, isMfgInd ? 'Material' : 'Service'))}
          ${fld('Ton Conversion Factor (1 m³ = X Tons) *', inp('f_tonfactor', 'number', isMfgInd ? '1.50' : '1', 'step="0.01" min="0.1"'), { id: 'wrap_f_tonfactor', hidden: !isMfgInd })}
          ${fld('Standard List Price ($)', inp('f_unitprice', 'number', '', 'step="0.01" min="0"'))}
          ${fld('On an Unregistered Ticket', sel('f_unreg_class', [['', 'Automatic (By Product Type)'], ['recharge', 'Cost Passed On (Not a Sale)'], ['sale', 'Sale'], ['other_income', 'Other Income (Scrap)']], ''), { id: 'wrap_f_unreg_class', hidden: !isMfgInd })}
          <div class="form-field check-field"${isMfgInd ? '' : ' hidden'}><input type="checkbox" id="f_ticketprod"${isMfgInd ? ' checked' : ''}><label for="f_ticketprod">Show on Sales / Raw Material tickets</label></div>
          <div class="form-field check-field"${isMfgInd ? '' : ' hidden'}><input type="checkbox" id="f_fuelitem"><label for="f_fuelitem">Show on Fuel & Lubricant Intake</label></div>
          <div class="form-field check-field"${isMfgInd ? '' : ' hidden'}><input type="checkbox" id="f_inputprod"><label for="f_inputprod">Raw Input Material</label></div>
          ${fld('Notes', inp('f_notes', 'text', ''), { span: true })}
        </div>
      `;
    }

    if (fType === 'expensecategory') {
      const expCatNames = uniqSorted(
        (rec.expense_categories || []).map(c => c && c.name).concat((rec.expenses || []).map(x => x && x.category)),
        fIdx && fIdx.category
      );
      const defaultSubcat = Boolean(ctx && ctx.STATE && (
        (ctx.STATE.view === 'reg_categories' && ctx.STATE.activeUnivRegKey === 'expense_subcategories') ||
        (ctx.STATE.view === 'tables' && ctx.STATE.activeTableKey === 'expense_subcategories')
      ));
      const defLvl = defaultSubcat ? 'subcategory' : 'category';
      return `
        <div class="form-grid-3">
          ${secHdr('1. Expense Taxonomy Identity (Universal Registry · All BUs)')}
          ${fld('Registry Level *', sel('f_cat_level', [
            ['category', 'Main Expense Category (Parent)'],
            ['subcategory', 'Expense Subcategory (Under Parent Category)']
          ], defLvl), { id: 'wrap_expcat_level' })}
          ${fld('Expense Category Name *', inp('f_category', 'text', '', `placeholder="${isMfgInd ? 'e.g. Plant Maintenance, Crusher Consumables...' : 'Select or type category...'}"`), { id: 'wrap_expcat_name', hidden: defaultSubcat })}
          ${fld('Accounting Cost Class *', sel('f_cost_class', [
            ['Operating Expense', 'Operating Expense'],
            ['Production Cost', 'Production Cost'],
            ['Capital Expenditure', 'Capital Expenditure']
          ], 'Operating Expense'), { id: 'wrap_expcat_class', hidden: defaultSubcat })}
          ${fld('Parent Expense Category *', inp('f_parent_cat', 'text', '', 'list="dl_exp_cats" placeholder="Select parent expense category..."') + dl('dl_exp_cats', expCatNames), { id: 'wrap_expcat_parent', hidden: !defaultSubcat })}
          ${fld('Expense Subcategory Name *', inp('f_subcategory', 'text', '', `placeholder="${isMfgInd ? 'e.g. Hydraulic Hoses, Jaw Plates, Generator Filters...' : 'Select or type subcategory...'}"`), { id: 'wrap_expcat_sub', hidden: !defaultSubcat })}
          ${fld('Notes', inp('f_notes', 'text', '', 'placeholder="Optional accounting classification or usage guidance..."'), { span: true })}
        </div>
      `;
    }

    const buildJvPartnerMetaItems = (excludeOwner = '') => {
      const seen = new Set();
      const exKey = String(excludeOwner || '').trim().toLowerCase();
      const isBu = v => /^(wtc|bbconstruction|bbc|lions\s*transport|lions)$/i.test(String(v || '').trim());
      const jvSitesByPartner = new Map();
      const addJvSiteRef = (pRaw, siteName, pct) => {
        const p = String(pRaw || '').trim();
        if (!p || isBu(p)) return;
        const k = p.toLowerCase();
        if (exKey && k === exKey) return;
        if (!jvSitesByPartner.has(k)) jvSitesByPartner.set(k, { name: p, sites: new Set(), pct: Number(pct) || 50 });
        const entry = jvSitesByPartner.get(k);
        if (siteName) entry.sites.add(String(siteName).trim());
        if (Number(pct) > 0) entry.pct = Number(pct);
      };
      // The JV partner's name and its sites come from the private name book (signed-in seats only).
      const nbBook = (window.MFG_NAMEBOOK && typeof window.MFG_NAMEBOOK.get === 'function') ? window.MFG_NAMEBOOK.get() : {};
      const nbJvPartner = String(nbBook.jv_partner || '').trim();
      if (nbJvPartner) (Array.isArray(nbBook.jv_sites) ? nbBook.jv_sites : []).forEach(sn => addJvSiteRef(nbJvPartner, sn, 50));
      ((rec.jv_partnerships || [])).forEach(j => {
        if (j && !j.voided) addJvSiteRef(j.partner || j.counterparty, j.site, j.percentage ?? j.share_pct);
      });
      ((rec.jv_distributions || [])).forEach(j => {
        if (j && !j.voided) addJvSiteRef(j.partner || j.counterparty, j.site, 50);
      });
      ((rec.sites || [])).forEach(s => {
        if (s && !s.voided && s.jv_partner) addJvSiteRef(s.jv_partner, s.name, s.jv_share || 50);
      });
      const tier1 = [];
      jvSitesByPartner.forEach((info, k) => {
        seen.add(k);
        const siteList = Array.from(info.sites).slice(0, 2).join(', ');
        tier1.push([info.name, `Active JV Partner${siteList ? ' · ' + siteList : ''} (${info.pct}%)`]);
      });
      const rawSupSet = new Set();
      ((rec.suppliers || [])).forEach(s => {
        if (!s || s.voided || !s.name) return;
        const catStr = [s.category, s.category1, s.category2, s.category3].filter(Boolean).join(' ');
        const nbJvLow = nbJvPartner.toLowerCase();
        if (/raw\s*material|quarry|site/i.test(catStr) || (nbJvLow && (catStr.toLowerCase().includes(nbJvLow) || String(s.name).toLowerCase().includes(nbJvLow)))) {
          rawSupSet.add(String(s.name).trim().toLowerCase());
        }
      });
      ((rec.raw_purchases || [])).forEach(r => {
        if (r && r.site_owner) rawSupSet.add(String(r.site_owner).trim().toLowerCase());
      });
      const tier2 = [];
      const tier3 = [];
      (supNames || []).forEach(v => {
        const s = String(v || '').trim();
        const k = s.toLowerCase();
        if (!s || seen.has(k) || isBu(s) || (exKey && k === exKey)) return;
        seen.add(k);
        if (rawSupSet.has(k)) tier2.push([s, 'Material / Transport Counterparty']);
        else tier3.push([s, 'Registered Counterparty']);
      });
      return tier1.concat(tier2, tier3);
    };

    if (fType === 'site') {
      const st = (ctx && ctx.STATE) || {};
      const activeSitesTblVw = (st.tableViews && st.tableViews.sites) || '';
      const activeSites = (rec.sites || []).filter(isRowInFormInd);
      const bundledSiteCount = activeSites.filter(s => !s.is_jv && !s.jv && Boolean(s.includes_transport || s.haulage_mode === 'supplier_delivered')).length;
      const separateSiteCount = Math.max(0, activeSites.length - bundledSiteCount);
      const defBundled = isMfgForm && activeSitesTblVw === 'bundled';
      const haulDeckHtml = isMfgForm ? `
          <div class="form-field span-3" id="quarryHaulageModeDeck">
            <label><span class="pa-fld-lbl">Site Location &amp; Transportation Basis *</span></label>
            <div class="quarry-mode-deck" role="radiogroup" aria-label="Material Transportation Mode">
              <button type="button" class="quarry-mode-card site-cat-card quarry-mode-separate${!defBundled ? ' active' : ''}" data-quarry-bundled="0" aria-pressed="${!defBundled ? 'true' : 'false'}">
                <span class="quarry-mode-icon">${ic('truck')}</span>
                <span class="quarry-mode-body">
                  <span class="quarry-mode-title-row">
                    <span class="quarry-mode-title">Standard Site · Known Region (Delivery &amp; Separate Transport)</span>
                    <span class="quarry-mode-count" id="quarryModeCountSep">${separateSiteCount} Sites</span>
                  </span>
                  <span class="quarry-mode-sub">Customer delivery destination or material source transported by our fleet or paid 3rd-party haulers</span>
                  <span class="quarry-mode-tags">
                    <span class="quarry-mode-tag">Region * Required</span>
                    <span class="quarry-mode-tag">Material + Transport Tracked Separately</span>
                  </span>
                </span>
                <span class="quarry-mode-check site-cat-check" aria-hidden="true">${!defBundled ? '✓ Selected' : 'Select'}</span>
              </button>
              <button type="button" class="quarry-mode-card site-cat-card quarry-mode-bundled${defBundled ? ' active' : ''}" data-quarry-bundled="1" aria-pressed="${defBundled ? 'true' : 'false'}">
                <span class="quarry-mode-icon">${ic('box')}</span>
                <span class="quarry-mode-body">
                  <span class="quarry-mode-title-row">
                    <span class="quarry-mode-title">Delivery Included · Supplier Price Covers Transport</span>
                    <span class="quarry-mode-count" id="quarryModeCountBundled">${bundledSiteCount} Sites</span>
                  </span>
                  <span class="quarry-mode-sub">Supplier delivers material to plant inside unit price ($0 separate transport · Region optional)</span>
                  <span class="quarry-mode-tags">
                    <span class="quarry-mode-tag is-opt">Region Optional</span>
                    <span class="quarry-mode-tag is-brass">Delivery Included</span>
                  </span>
                </span>
                <span class="quarry-mode-check site-cat-check" aria-hidden="true">${defBundled ? '✓ Selected' : 'Select'}</span>
              </button>
            </div>
            <input type="hidden" id="f_includes_transport" value="${defBundled ? '1' : '0'}">
          </div>` : `<input type="hidden" id="f_includes_transport" value="0">`;
      return `
        <div class="form-grid-3">
          ${haulDeckHtml}
          ${fld('Paste Map or WhatsApp Link', `<div class="geo-link-paste-row"><span class="geo-link-paste-ic" aria-hidden="true">${ic('pin')}</span>${inp('f_site_coord_paste', 'text', '', 'inputmode="search" spellcheck="false" enterkeyhint="done" placeholder="Search Google Maps, or paste link, Plus Code or coordinates"')}</div>`, {
            id: 'wrap_site_map_link',
            span: true,
            cls: 'geo-link-paste-field',
            afterHtml: '<div class="geo-link-status" id="siteMapLinkStatus" role="status" aria-live="polite" hidden></div>'
          })}
          ${fld(defBundled ? 'Region (Optional · Supplier Delivers)' : 'Region *', inp('f_region', 'text', '', `list="dl_regions" placeholder="${defBundled ? 'Optional region (required only if we/3P transport)...' : 'Select region or click map zone...'}"`) + dl('dl_regions', regNames), {
            id: 'wrap_site_region',
            hint: defBundled
              ? 'Optional while supplier delivers both material & transport. Required if our trucks or paid 3rd-party haulers ever transport from this site.'
              : 'Select the geographic Region first or click inside a zone on the map.',
            hintId: 'hint_site_region'
          })}
          ${fld(defBundled ? 'Source / Supplier Site Name *' : 'Site Name (Inside Region) *', inp('f_site', 'text', '', `placeholder="${defBundled ? 'Supplier delivery source or site name...' : 'Site name inside selected region...'}"`), {
            id: 'wrap_site_name',
            cls: 'span-2',
            hint: defBundled ? 'Delivery-included source site (material + transport included in supplier price).' : 'Must be located inside the selected Region.',
            hintId: 'hint_site_name'
          })}
          ${fld('Latitude (GPS)', inp('f_lat', 'number', '', 'step="0.00001" placeholder="Auto from map / region"'))}
          ${fld('Longitude (GPS)', inp('f_lng', 'number', '', 'step="0.00001" placeholder="Auto from map / region"'))}
          <div class="form-field span-3" id="siteRegionConsistencyBanner" hidden></div>
          <div class="geo-modal-map-wrap" id="modalSiteMapWrap">
            <div class="geo-modal-map-bar">
              <span id="modalSiteMapPrompt"><b>Site Location:</b> Click on the map, drag the pin, or select a Region above to set or modify where this site is</span>
              <span style="display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap">
                <span id="modalSiteKmReadout" style="font-weight:700;color:var(--accent,#1D4ED8)">${isMfgForm ? 'Click map or select Region to estimate KM' : 'Click map or select Region'}</span>
                <button type="button" class="geo-mini-btn" id="modalClearSitePinBtn" hidden>Clear Pin</button>
                <button type="button" class="geo-mini-btn geo-fullwin-btn geo-picker-bar-fullwin-btn" id="modalSiteToggleFullWinBtn" aria-pressed="false" aria-label="Full Window" data-ui-tip="Full Window"><svg class="geo-fullwin-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg><span>Full Window</span></button>
              </span>
            </div>
            <div class="geo-modal-map-canvas" id="modalSiteMapCanvas"></div>
          </div>
          <div class="form-field span-3" id="sitePriceAgreementsWrap" hidden></div>
          ${isMfgForm ? fld('Transport Road Surface (Tyre Wear)', sel('f_site_surface', [
            ['', 'Auto-Detect (Unpaved for Source / Raw Sites)'],
            ['unpaved', 'Unpaved / Loose Gravel (High Tyre Wear)'],
            ['paved', 'Paved Asphalt / Concrete Road']
          ], ''), {
            id: 'wrap_site_surface',
            hint: 'Auto-detects unpaved material source sites for drive-axle tyre wear weighting.',
            hintId: 'hint_site_surface'
          }) : ''}
          ${fld('Site Status', sel('f_site_status', [['open', 'Open'], ['closed', 'Closed']], 'open'), {
            id: 'wrap_site_status',
            hidden: true,
            hint: 'Closing a site ends its open price agreements on the end date. Reopening restores them.',
            hintId: 'hint_site_status'
          })}
          ${fld('End Date (Last Open Day)', inp('f_site_end_date', 'date', ''), { id: 'wrap_site_end_date', hidden: true })}
          <div class="form-field span-3 site-life-impact" id="siteLifecycleImpact" hidden></div>
          ${fld('Notes', inp('f_notes', 'text', ''), { span: true })}
        </div>
      `;
    }

    if (fType === 'region') {
      const distLbl = isMfgForm ? 'Reference Transport Distance (km)' : 'Reference Distance (km)';
      const distPh = isMfgForm ? 'Auto-estimated from WTC Hub' : 'Optional reference km';
      return `
        <div class="form-grid-3">
          ${secHdr('1. Geographic Region & Map Zone (Universal Registry · All BUs)')}
          ${fld('Region *', inp('f_region', 'text', '', 'placeholder="Locked to Search Map Region..." readonly tabindex="-1" aria-readonly="true" autocomplete="off"'), {
            id: 'wrap_f_region_name',
            cls: 'is-policy-locked is-geo-frozen-field',
            labelRightHtml: `<span class="pa-lock-pill locked" id="f_region_lock_pill" data-region-frozen="1" style="pointer-events:none;cursor:default">${ic('lock')} <span class="lp-short">Locked</span><span class="sr-only"> LOCKED</span></span>`
          })}
          ${fld('Search Zone Shape', sel('f_zone_type', [
            ['boundary', 'Search Map Region (Boundary)'],
            ['circle', 'Circle Radius on Map'],
            ['polygon', 'Custom Polygon Boundary']
          ], 'boundary'), { id: 'wrap_f_zone_type' })}
          ${fld('Search Map Region', inp('f_map_region_search', 'text', '', 'placeholder="Search Beirut, Saida, Tripoli, Metn, Zahle..." autocomplete="off"'), { id: 'wrap_f_map_region_search' })}
          ${fld('Governorate', inp('f_corridor_display', 'text', '', 'placeholder="Auto-detected from map..." readonly tabindex="-1" aria-readonly="true"') + '<input type="hidden" id="f_corridor" value="">', {
            id: 'wrap_f_corridor',
            cls: 'is-policy-locked is-geo-frozen-field',
            labelRightHtml: `<span class="pa-lock-pill locked" data-corridor-frozen="1" style="pointer-events:none;cursor:default">${ic('lock')} <span class="lp-short">Locked</span><span class="sr-only"> LOCKED</span></span>`
          })}
          ${fld('Circle Radius (km)', inp('f_radius_km', 'number', '1.5', 'step="0.1" min="0.2" max="50"'), { id: 'wrap_f_radius_km', hidden: true })}
          ${fld(distLbl, inp('f_distance_km', 'number', '', `step="0.5" min="0" placeholder="${distPh}"`), { id: 'wrap_f_distance_km' })}
          <input type="hidden" id="f_auto_code" value="">
          <input type="hidden" id="f_center_lat" value="">
          <input type="hidden" id="f_center_lng" value="">
          <input type="hidden" id="f_zone_geojson" value="">
          <div class="geo-modal-map-wrap" id="modalRegionMapWrap">
            <div class="geo-modal-map-bar" id="modalRegionMapBar">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0">
                <span id="modalRegionZoneHint">Type a city or district above (e.g. Beirut, Saida, Metn) or pick a quick region:</span>
                <span class="geo-live-inside-pill" id="modalRegionLiveInsidePill" hidden>0 Sites inside</span>
              </div>
              <div class="geo-poly-toolbar" id="modalRegionToolbar">
                <div class="geo-quick-region-strip" id="modalRegionQuickStrip">
                  <button type="button" class="geo-quick-reg-chip" data-pick-map-region="Beirut">Beirut</button>
                  <button type="button" class="geo-quick-reg-chip" data-pick-map-region="Saida">Saida</button>
                  <button type="button" class="geo-quick-reg-chip" data-pick-map-region="Metn">Metn</button>
                  <button type="button" class="geo-quick-reg-chip" data-pick-map-region="Keserwan">Keserwan</button>
                  <button type="button" class="geo-quick-reg-chip" data-pick-map-region="Chouf">Chouf</button>
                  <button type="button" class="geo-quick-reg-chip" data-pick-map-region="Tripoli">Tripoli</button>
                  <button type="button" class="geo-quick-reg-chip" data-pick-map-region="Zahle">Zahle</button>
                  <button type="button" class="geo-quick-reg-chip" data-pick-map-region="Tyre">Tyre</button>
                </div>
                <input type="range" id="modalCircleRadiusSlider" class="geo-radius-slider" min="0.3" max="25" step="0.1" value="1.5" aria-label="Circle Radius Slider" hidden>
                <button type="button" class="geo-mini-btn" id="modalRegionEditCornersBtn" hidden>Adjust Corners</button>
                <button type="button" class="geo-mini-btn" id="modalPolyUndoBtn" hidden>Undo Corner</button>
                <button type="button" class="geo-mini-btn primary" id="modalPolyFinishBtn" hidden>Finish Shape</button>
                <button type="button" class="geo-mini-btn" id="modalRegionClearPtsBtn">Clear Zone</button>
                <button type="button" class="geo-mini-btn geo-fullwin-btn geo-picker-bar-fullwin-btn" id="modalRegionToggleFullWinBtn" aria-pressed="false" aria-label="Full Window" data-ui-tip="Full Window"><svg class="geo-fullwin-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg><span>Full Window</span></button>
              </div>
            </div>
            <div class="geo-modal-map-canvas" id="modalRegionMapCanvas"></div>
          </div>
          ${fld('Notes', inp('f_notes', 'text', '', 'placeholder="Optional corridor notes, toll/checkpoint info, or zone scope..."'), { span: true })}
        </div>
      `;
    }

    if (fType === 'fxrate') {
      const currList = ((rec.currencies || []).filter(c => c && !c.voided && !c.is_base && String(c.code || '').toUpperCase() !== 'USD'));
      const currOpts = currList.length
        ? currList.map(c => [c.code, `${c.code} · ${c.name || c.code}`])
        : [['LBP', 'LBP · Lebanese Pound']];
      return `
        <div class="form-grid-3">
          ${secHdr('1. Global Currency Exchange Rate Window (Universal Registry · All BUs)')}
          ${fld('Currency *', sel('f_currency', currOpts, 'LBP'), { id: 'wrap_fx_currency', hintId: 'hint_fx_currency', hint: 'Evaluated against $1.00 USD base currency across all Business Units.' })}
          ${fld('Effective Start Date *', inp('f_date', 'date', today), { id: 'wrap_fx_startdate', hintId: 'hint_fx_startdate', hint: 'Open-ended window; prior rate closes automatically on Start Date minus 1 day.' })}
          ${fld('Exchange Rate (per $1.00 USD) *', inp('f_fxrate', 'number', String(getActiveFxRate()), 'step="10" min="0.0001" placeholder="e.g. 89500"'), { id: 'wrap_fx_rate', hintId: 'hint_fx_rate', hint: '' })}
          <div id="fxRateContextStrip" class="att-contract-strip" hidden></div>
          ${fld('Notes', inp('f_notes', 'text', '', 'placeholder="Optional central bank circular, board resolution, or rate note..."'), { span: true })}
        </div>
        <div class="live-calc" id="fxRateLiveCalc">
          <div><small>Currency Pair</small><b id="calc_fx_pair">LBP / USD</b></div>
          <div><small>Effective Window</small><b id="calc_fx_window">Open</b></div>
          <div><small>Prior Window</small><b id="calc_fx_prior">Auto-closed</b></div>
          <div><small>1,000,000 Units in USD</small><b id="calc_fx_sample">$11.17</b></div>
        </div>
      `;
    }

    if (fType === 'vatrate') {
      return `
        <div class="form-grid-3">
          ${secHdr('1. Statutory VAT Rate & Ministry of Finance LBP Rate (Universal Registry · All BUs)')}
          ${fld('Effective Start Date *', inp('f_date', 'date', today), { id: 'wrap_vat_startdate', hintId: 'hint_vat_startdate', hint: 'Open-ended statutory window; prior VAT window closes automatically on Start Date minus 1 day.' })}
          ${fld('Statutory VAT Rate (%) *', inp('f_vat_pct', 'number', String(getActiveVatPct(today)), 'step="0.1" min="0" max="100" placeholder="e.g. 11.0"'), { id: 'wrap_vat_pct', hintId: 'hint_vat_pct', hint: '' })}
          ${fld('Official MoF LBP VAT Rate (LL / $) *', inp('f_fxrate', 'number', String(getActiveFxRate(today, 'LBP')), 'step="10" min="1" placeholder="e.g. 89500"'), { id: 'wrap_vat_fxrate', hintId: 'hint_vat_fxrate', hint: 'Official Ministry of Finance LBP/$ exchange rate for VAT declarations.' })}
          <div id="vatRateContextStrip" class="att-contract-strip" hidden></div>
          ${fld('Notes', inp('f_notes', 'text', '', 'placeholder="Optional statutory law or MoF circular reference..."'), { span: true })}
        </div>
        <div class="live-calc" id="vatRateLiveCalc">
          <div><small>Statutory VAT %</small><b id="calc_vatr_pct">11.0%</b></div>
          <div><small>MoF LBP VAT Rate</small><b id="calc_vatr_fx">89,500 LL/$</b></div>
          <div><small>$100.00 Net HT Sample</small><b id="calc_vatr_sample">$11.00 VAT · $111.00 TTC</b></div>
          <div><small>Prior Window</small><b id="calc_vatr_prior">Auto-closed</b></div>
        </div>
      `;
    }

    if (fType === 'currency') {
      return `
        <div class="form-grid-3">
          ${secHdr('1. Currency Definition (Universal Registry · All BUs)')}
          ${fld('ISO Currency Code *', inp('f_code', 'text', '', 'maxlength="6" placeholder="e.g. EUR, GBP, AED"'), { id: 'wrap_curr_code', hintId: 'hint_curr_code', hint: '3-letter ISO 4217 currency code.' })}
          ${fld('Currency Name *', inp('f_name', 'text', '', 'placeholder="e.g. Euro, Pound Sterling, UAE Dirham"'))}
          ${fld('Symbol *', inp('f_symbol', 'text', '', 'maxlength="6" placeholder="e.g. €, £, AED"'))}
          ${fld('Decimal Precision', sel('f_precision', [
            ['2', '2 Decimals (0.01)'],
            ['0', '0 Decimals (Whole Units)'],
            ['3', '3 Decimals (0.001)']
          ], '2'))}
          ${fld('Operational Role', inp('f_role', 'text', 'Foreign Settlement Currency', 'placeholder="e.g. Foreign Trade & Settlement Currency"'), { span2: true })}
          ${fld('Notes', inp('f_notes', 'text', '', 'placeholder="Optional settlement or rounding notes..."'), { span: true })}
        </div>
      `;
    }

    if (fType === 'equipment' || fType === 'companyequipment') {
      const isCo = fType === 'companyequipment';
      return `
        <div class="form-grid-3">
          ${secHdr(isCo ? '1. Company Fleet Unit Assignment (BU-Specific)' : '1. Equipment Identity & Capacity (Universal Registry · All BUs)')}
          ${isCo ? companyField : ''}
          ${fld('Unit Code *', inp('f_truck', 'text', '', 'list="dl_equip" placeholder="e.g. TB1 or 353387"') + dl('dl_equip', equipNames))}
          ${fld('Plate Number', inp('f_plateno', 'text', '', 'placeholder="e.g. 360676 (optional if entered above)"'))}
          ${fld('Equipment Category *', sel('f_category', [['Truck', 'Dump Truck / Tipper'], ['Mixer', 'Transit Mixer'], ['Loader', 'Wheel Loader'], ['Excavator', 'Excavator'], ['Bulldozer', 'Bulldozer'], ['Generator', 'Generator / Crusher'], ['Service Vehicle', 'Pickup / Service Vehicle']], 'Truck'))}
          ${fld('Capacity (m³) *', inp('f_capacity', 'number', '18', 'step="0.5" min="0"'), { id: 'wrap_eq_capacity' })}
          ${fld('Model', inp('f_model', 'text', '', 'placeholder="Mercedes, Volvo, Shacman, CAT"'))}
          ${fld('Chassis / 17-Char VIN', inp('f_vin', 'text', '', 'maxlength="17" class="mono" placeholder="ISO 3779 17-char VIN (no I, O, Q)"'), { id: 'wrap_eq_vin', hintId: 'hint_eq_vin', hint: '' })}
          ${secHdr('2. Owner & Active Driver Assignment')}
          ${fld('Ownership *', sel('f_ownership', isCo ? [['Owned', 'Company Owned Fleet'], ['Rented', 'Long-Term Rented']] : [['Subcontractor', 'Third-Party Hauler / Subcontractor'], ['Owned', 'Company Owned Fleet'], ['Customer', 'Customer Truck']], isCo ? 'Owned' : 'Subcontractor'))}
          ${fld('Truck Owner *', inp('f_supplier', 'text', isCo ? company : '', 'list="dl_suppliers" placeholder="Select or type truck owner..."') + dl('dl_suppliers', truckOwnerPool), { id: 'wrap_eq_supplier', hidden: isCo, hintId: 'hint_eq_supplier', hint: '' })}
          ${fld('Active Driver *', inp('f_driver', 'text', '', 'list="dl_drivers" placeholder="Select active driver..."') + dl('dl_drivers', driverNames), { id: 'wrap_eq_driver', hintId: 'hint_eq_driver', hint: 'Strictly auto-populated and locked on Sales, Raw Material, Lubricant & Diesel tickets unless changed in the Equipment Log.' })}
          ${fld('Effective From Date *', inp('f_effdate', 'date', today), { id: 'wrap_eq_effdate' })}
          ${fld('Effective To Date', inp('f_effend', 'date', ''), { id: 'wrap_eq_effend' })}
        </div>
        <div id="wrap_eq_driver_log" hidden style="margin-top:12px"></div>
      `;
    }

    if (fType === 'defect' || fType === 'partlog') {
      const subsystems = [
        ['Engine & Powertrain', 'Engine & Powertrain'],
        ['Brakes & Suspension', 'Brakes & Suspension'],
        ['Hydraulics & Hoist', 'Hydraulics & Hoist'],
        ['Tyres & Wheels', 'Tyres & Wheels'],
        ['Electrical & Battery', 'Electrical & Battery'],
        ['Transmission & Gearbox', 'Transmission & Gearbox'],
        ['Body, Chassis & Bucket', 'Body, Chassis & Bucket'],
        ['Crusher / Plant Screen', 'Crusher / Plant Screen'],
        ['Cooling & Exhaust', 'Cooling & Exhaust'],
        ['Other', 'Other']
      ];
      const staffAndDrivers = uniqSorted(driverNames.concat(staffNames));
      const partNames = uniqSorted(
        (rec.products || []).filter(p => p && String(p.product_type || '').toLowerCase() === 'part').map(p => p.name)
          .concat((rec.items || []).filter(x => x && !x.voided).map(x => x.name || x.item_name))
          .concat((rec.part_movements || []).map(p => p && p.part_name))
          .concat((rec.equipment_defects || []).map(d => d && d.part_name))
          .concat(['Dynamo / Alternator', 'Starter Motor (March)', 'Hydraulic Pump', 'Brake Pads & Drum', 'Tyre 315/80R22.5', 'Oil Filter', 'Air Filter', 'Fuel Filter', 'Water Pump / Radiator', 'Battery 180Ah', 'Clutch Plate & Disc', 'Gearbox Bearing', 'Crusher Jaw Plate', 'Screen Mesh', 'Hydraulic Hose']),
        fIdx && fIdx.item
      );
      const partLocations = uniqSorted(
        ['WTC Main Warehouse', 'BBConstruction Spare Store', 'Lions Garage Store', 'Crusher Site Store']
          .concat((rec.part_movements || []).map(p => p && p.storage_location))
          .concat(siteNames)
          .concat(equipNames),
        fIdx && fIdx.warehouseLoc
      );
      const vendorsAndBuyers = uniqSorted(supNames.concat(custNames));

      if (fType === 'defect') {
        return `
          ${adminHeaderHtml}
          <div class="form-grid-3">
            ${secHdr('1. Equipment Unit & Warning Notice', 'Flag Grave or Mild equipment issues and specify the affected part before failure')}
            ${companyField}
            ${lockedDateField('Reported Date *')}
            ${collapsibleRepDateField()}
            ${fld('Equipment *', inp('f_truck', 'text', '', 'list="dl_equip" placeholder="Select truck, mixer, loader, crusher..."') + dl('dl_equip', equipNames), { id: 'wrap_f_truck', hintId: 'hint_truck', hint: '' })}
            ${fld('Reported By', inp('f_reported_by', 'text', '', 'list="dl_staff_drivers" placeholder="Select driver, operator, or mechanic..."') + dl('dl_staff_drivers', staffAndDrivers))}
            ${fld('Meter Reading (km or h)', inp('f_meter', 'number', '', 'step="1" min="0" placeholder="Optional km or hours"'))}
            <div id="qv_truck_defect" class="span-3" style="grid-column:1 / -1"></div>
            ${secHdr('2. Affected Part, Warning Level & Status')}
            ${fld('Affected Subsystem *', sel('f_subsystem', subsystems, 'Engine & Powertrain'))}
            ${fld('Affected Equipment Part *', inp('f_part_name', 'text', '', 'list="dl_part_names" placeholder="e.g. Hydraulic Pump, Alternator, Brake Drum..."') + dl('dl_part_names', partNames), { id: 'wrap_f_part_name' })}
            ${fld('Warning Level *', sel('f_severity', [
              ['Mild - Monitor & Schedule Repair', 'Mild - Monitor & Schedule Repair'],
              ['Grave - Serious Issue / Do Not Dispatch', 'Grave - Serious Issue / Do Not Dispatch']
            ], 'Mild - Monitor & Schedule Repair'), {
              id: 'wrap_f_severity',
              afterHtml: `<div class="exp-price-mode-bar" id="defSeverityPills" role="group" aria-label="Warning severity" style="margin-top:5px"><button type="button" class="uom-qpill active" data-def-sev-pill="Mild - Monitor & Schedule Repair">Mild Warning</button><button type="button" class="uom-qpill" data-def-sev-pill="Grave - Serious Issue / Do Not Dispatch">Grave Warning</button></div>`
            })}
            ${fld('Warning Status *', sel('f_status', [
              ['Open - Warning Active', 'Open - Warning Active'],
              ['Part Ordered / Scheduled', 'Part Ordered / Scheduled'],
              ['In Maintenance / Workshop', 'In Maintenance / Workshop'],
              ['Resolved - Repaired / Part Changed', 'Resolved - Repaired / Part Changed'],
              ['Closed - Inspected OK', 'Closed - Inspected OK']
            ], 'Open - Warning Active'))}
            <div class="form-field check-field span-2"><input type="checkbox" id="f_sync_unit_status"><label for="f_sync_unit_status">Flag unit Fleet Status as "Under repair" until resolved</label></div>
            ${fld('Issue Description *', inp('f_description', 'text', '', 'placeholder="Describe symptom, leak, noise, warning light, or worn component..."'), { span: true })}
            ${fld('Action Plan & Notes', inp('f_notes', 'text', '', 'placeholder="Parts to check in warehouse, vendor inspection, or target repair date..."'), { span: true })}
          </div>
          <div class="live-calc">
            <div><small>Warning Level</small><b id="calc_def_health">Mild Warning</b></div>
            <div><small>Prior Open Issues</small><b id="calc_def_open">0 open</b></div>
            <div><small>Subsystem / Part</small><b id="calc_def_sub">Engine &amp; Powertrain</b></div>
            <div><small>Pre-Notification</small><b id="calc_def_notif">Logged Before Repair</b></div>
          </div>
        `;
      }

      return `
        ${adminHeaderHtml}
        <div id="partPreDefectBanner" class="pa-rec-banner info" style="margin-bottom:12px">
          ${ic('info')} Select an <b>Equipment</b> unit below to check whether a defect was reported beforehand.
        </div>
        <div class="form-grid-3">
          ${secHdr('1. Unit, Pre-Defect Verification & Part Piece Identity')}
          ${companyField}
          ${lockedDateField('Action Date *')}
          ${collapsibleRepDateField()}
          ${fld('Equipment *', inp('f_truck', 'text', '', 'list="dl_equip" placeholder="Select truck, mixer, loader, crusher..."') + dl('dl_equip', equipNames), { id: 'wrap_f_truck', hintId: 'hint_truck', hint: '' })}
          ${fld('Prior Reported Defect (Pre-Notification)', sel('f_defect_ref', [['', 'No Prior Defect Report (Emergency / Unnotified Change)']], ''), { id: 'wrap_f_defect_ref', hintId: 'hint_defect_ref', hint: '' })}
          ${fld('Action Type *', sel('f_action_type', [
            ['Part Replaced (Old Removed + New Installed)', 'Part Replaced (Old Removed + New Installed)'],
            ['Part Removed Only', 'Part Removed Only'],
            ['Part Sent to Maintenance / Rebuild', 'Part Sent to Maintenance / Rebuild'],
            ['Part Installed from Stock', 'Part Installed from Stock'],
            ['Used / Scrap Part Sold', 'Used / Scrap Part Sold'],
            ['Part Scrapped / Discarded', 'Part Scrapped / Discarded']
          ], 'Part Replaced (Old Removed + New Installed)'))}
          ${fld('Part Name *', inp('f_part_name', 'text', '', 'list="dl_part_names" placeholder="e.g. Dynamo, Starter Motor, Hydraulic Pump..."') + dl('dl_part_names', partNames))}
          ${fld('Part Code or Brand', inp('f_part_serial', 'text', '', 'placeholder="Optional OEM code, serial, or brand"'))}
          ${fld('Subsystem *', sel('f_subsystem', subsystems, 'Engine & Powertrain'))}
          ${secHdr('2. Piece Custody, Disposition & Financials')}
          ${fld('Quantity *', inp('f_qty', 'number', '1', 'step="1" min="1"'))}
          ${fld('Piece Condition *', sel('f_condition', [
            ['Repairable / Rebuildable', 'Repairable / Rebuildable'],
            ['Reusable Spare (Working)', 'Reusable Spare (Working)'],
            ['New / Reconditioned', 'New / Reconditioned'],
            ['Worn / Scrap Metal', 'Worn / Scrap Metal'],
            ['Damaged / Burnt Out', 'Damaged / Burnt Out']
          ], 'Repairable / Rebuildable'))}
          ${fld('Custody Disposition *', sel('f_disposition', [
            ['Stored in Warehouse / Spare Stock', 'Stored in Warehouse / Spare Stock'],
            ['In Maintenance / At Workshop', 'In Maintenance / At Workshop'],
            ['Sold (Used / Scrap)', 'Sold (Used / Scrap)'],
            ['Installed / Mounted on Unit', 'Installed / Mounted on Unit'],
            ['Scrapped / Discarded', 'Scrapped / Discarded']
          ], 'Stored in Warehouse / Spare Stock'))}
          ${fld('Target Store or Unit', inp('f_location', 'text', 'WTC Main Warehouse', 'list="dl_part_locations" placeholder="Select store, site, or target truck..."') + dl('dl_part_locations', partLocations), { id: 'wrap_part_loc', hintId: 'hint_part_loc', hint: '' })}
          ${fld('Workshop or Buyer', inp('f_vendor_buyer', 'text', '', 'list="dl_suppliers_buyers" placeholder="Select workshop vendor or scrap buyer..."') + dl('dl_suppliers_buyers', vendorsAndBuyers), { id: 'wrap_part_party', hintId: 'hint_part_party', hint: '' })}
          ${fld('Approved By', inp('f_approved_by', 'text', '', 'list="dl_staff" placeholder="Select supervisor or approver..."') + dl('dl_staff', staffNames))}
          ${fld('New Replacement Part Cost ($)', inp('f_new_cost', 'number', '', 'step="0.01" min="0" placeholder="0.00"'), { id: 'wrap_part_newcost' })}
          ${fld('Workshop Rebuild Cost ($)', inp('f_repair_cost', 'number', '', 'step="0.01" min="0" placeholder="0.00"'), { id: 'wrap_part_repcost' })}
          ${fld('Scrap Sale Proceeds ($)', inp('f_sale_proceeds', 'number', '', 'step="0.01" min="0" placeholder="0.00"'), { id: 'wrap_part_sale' })}
          <div class="form-field check-field span-3" id="wrap_resolve_defect" hidden><input type="checkbox" id="f_resolve_defect" checked><label for="f_resolve_defect">Mark linked prior defect report as "Resolved - Part Changed"</label></div>
          ${fld('Notes & Custody Details', inp('f_notes', 'text', '', 'placeholder="Shelf bin, workshop job card #, buyer receipt #, or mounting notes..."'), { span: true })}
        </div>
        <div class="live-calc">
          <div><small>Pre-Notification</small><b id="calc_part_notif">Pending Unit</b></div>
          <div><small>Piece Custody</small><b id="calc_part_disp">Stored in Warehouse</b></div>
          <div><small>Outlay (New + Repair)</small><b id="calc_part_cost">$0.00</b></div>
          <div><small>Net Cash Impact</small><b id="calc_part_net">$0.00</b></div>
        </div>
      `;
    }

    const buildWhCatalogMeta = coName => {
      const balByKey = {};
      const matchCo = r => !r.company || !coName || norm(r.company) === norm(coName);
      const touch = (nmRaw, uomRaw) => {
        const nm = String(nmRaw || '').trim();
        const k = norm(nm);
        if (!k) return null;
        if (!balByKey[k]) balByKey[k] = { name: nm, uom: uomRaw || 'Piece', inQty: 0, inVal: 0, outQty: 0 };
        return balByKey[k];
      };
      (rec.items || []).forEach(r => {
        if (!r || r.voided) return;
        const b = touch(r.name || r.item_name, r.uom || 'Piece');
        if (b && r.uom) b.uom = r.uom;
      });
      (rec.expense_items || []).forEach(r => {
        if (!r || r.voided || Number(r.historical_consumed) === 1 || !matchCo(r)) return;
        if (!/^warehouse$/i.test(String(r.allocation_mode || '').trim())) return;
        const b = touch(r.item_name, r.uom);
        const q = Math.abs(Number(r.qty != null ? r.qty : 1));
        if (b && q > 0) {
          b.inQty = round2(b.inQty + q);
          b.inVal = round2(b.inVal + Number(r.line_total != null ? r.line_total : q * Number(r.unit_cost || 0)));
        }
      });
      (rec.warehouse_movements || []).forEach(r => {
        if (!r || r.voided || !matchCo(r)) return;
        const b = touch(r.item_name, r.uom);
        const q = Math.abs(Number(r.qty != null ? r.qty : 1));
        if (!b || !(q > 0)) return;
        const isOut = /^OUT$/i.test(String(r.direction || '').trim()) || /Damaged|Lost|Shortage|Consumable|Adjustment \(-\)|Direct|Issued/i.test(String(r.movement_type || r.move_type || ''));
        if (isOut) b.outQty = round2(b.outQty + q);
        else {
          b.inQty = round2(b.inQty + q);
          b.inVal = round2(b.inVal + Number(r.total_cost != null ? r.total_cost : q * Number(r.unit_cost || 0)));
        }
      });
      (rec.repair_items || []).forEach(r => {
        if (!r || r.voided || !matchCo(r) || !/^warehouse$/i.test(String(r.source || '').trim())) return;
        const b = touch(r.item_name, r.uom);
        const q = Math.abs(Number(r.qty != null ? r.qty : 1));
        if (b && q > 0) b.outQty = round2(b.outQty + q);
      });
      (rec.equipment_oil_logs || []).forEach(r => {
        if (!r || r.voided || !matchCo(r) || !/^warehouse$/i.test(String(r.source || '').trim())) return;
        const b = touch(r.oil_type || 'Engine Oil 15W-40', r.uom || 'Litre');
        const q = Math.abs(Number(r.qty != null ? r.qty : 1));
        if (b && q > 0) b.outQty = round2(b.outQty + q);
      });
      const itemFreqMap = (fIdx && fIdx.item) || null;
      const baseCatalog = uniqSorted(
        Object.values(balByKey).map(x => x.name)
          .concat((rec.items || []).filter(x => x && !x.voided).map(x => x.name || x.item_name))
          .concat((rec.expense_items || []).map(x => x && x.item_name))
          .concat(['Engine Oil 15W-40', 'Hydraulic Oil 68', 'Gear / Transmission Oil 90', 'Fuel Filter', 'Engine Oil Filter', 'Air Filter', 'Bearing (Roulement)', 'Conveyor / Drive Belt', 'High-Pressure Hydraulic Hose', 'Heavy-Duty Truck Battery', 'Heavy Truck / Loader Tire', 'Alternator (Dynamo)', 'Starter Motor (March)']),
        itemFreqMap
      );
      return baseCatalog
        .map(nm => {
          const k = norm(nm);
          const b = balByKey[k];
          const onHand = b ? round2(b.inQty - b.outQty) : 0;
          const avg = b && b.inQty > 0 ? round2(b.inVal / b.inQty) : 0;
          const meta = onHand > 0.0001
            ? `${onHand} ${b.uom} on shelf${avg > 0 ? ' · ' + fmtUsd(avg) : ''}`
            : (b ? `0 ${b.uom} on shelf` : '');
          const freq = (itemFreqMap ? (itemFreqMap.get(k) || 0) : 0) + (b && (b.inQty > 0 || b.outQty > 0) ? 1 : 0);
          return { name: nm, onHand, freq, meta };
        })
        .sort((a, b) => b.freq - a.freq)
        .map(x => [x.name, x.meta]);
    };

    if (fType === 'warehousestock') {
      const whItemMeta = buildWhCatalogMeta(company);
      const whLocations = uniqSorted(
        ['WTC Main Warehouse', 'BBConstruction Spare Store', 'Lions Garage Store', 'Crusher Site Store']
          .concat((rec.warehouse_movements || []).map(r => r && r.location))
          .concat((rec.expense_items || []).map(r => r && r.warehouse_location))
          .concat((rec.items || []).map(r => r && r.warehouse_location)),
        fIdx && fIdx.warehouseLoc
      );
      const defWhLoc = /bbconstruction|bbc/i.test(company || '')
        ? 'BBConstruction Spare Store'
        : (/lions/i.test(company || '') ? 'Lions Garage Store' : 'WTC Main Warehouse');
      return `
        ${adminHeaderHtml}
        <div class="wh-adjust-guide" id="whAdjustGuideStrip">
          <div class="wh-adjust-guide-copy">
            <strong>Physical Shelf Stock &amp; Adjustments</strong>
            <span>Use this for existing shelf stock, returned spares, or damaged/missing counts (no supplier bill).</span>
          </div>
          <div class="wh-adjust-guide-actions">
            <button type="button" class="btn btn-ghost-bar wh-guide-btn" data-wh-switch-form="expense_store">+ Buy &amp; Store (Expense)</button>
            <button type="button" class="btn btn-ghost-bar wh-guide-btn" data-wh-switch-form="repair">+ Use on Machine (Repair)</button>
          </div>
        </div>
        <input type="hidden" id="f_wh_dir" value="IN">
        <div class="form-grid-3">
          ${companyField}
          ${lockedDateField('Adjustment Date *')}
          ${collapsibleRepDateField()}
          <div class="form-field span-2" id="wrap_f_wh_dir">
            <label><span class="pa-fld-lbl">Shelf Action *</span></label>
            <div class="exp-price-mode-bar wh-dir-bar" id="whDirectionBar" role="group" aria-label="Shelf stock direction">
              <button type="button" class="uom-qpill is-wh-in active" data-wh-dir="IN">+ Add to Shelf (+Stock)</button>
              <button type="button" class="uom-qpill is-wh-out" data-wh-dir="OUT">- Remove from Shelf (-Stock)</button>
            </div>
            <span class="hint" id="hint_wh_dir">Adds items onto your Warehouse shelf without creating a supplier bill</span>
          </div>
          ${fld('Reason *', sel('f_wh_move_type', [
            ['Existing / Opening Stock', 'Existing / Opening Stock (Already on Shelf)'],
            ['Spare Part Returned', 'Unused / Salvaged Spare Returned (Back to Shelf)'],
            ['Count Surplus (+)', 'Physical Count Surplus (+Found on Shelf)']
          ], 'Existing / Opening Stock'), { id: 'wrap_f_wh_move_type', hintId: 'hint_wh_reason', hint: 'Items already owned on your shelves before or outside supplier bills' })}
          ${fld('Item Name *', inp('f_item_name', 'text', '', 'list="dl_wh_items_modal" placeholder="Select or type spare part, filter, belt, oil..."') + dlMeta('dl_wh_items_modal', whItemMeta), { id: 'wrap_f_item_name', hintId: 'hint_wh_item', hint: '' })}
          ${fld('Quantity *', inp('f_qty', 'number', '1', 'step="0.01" min="0.01" inputmode="decimal"'), { id: 'wrap_f_qty', hintId: 'hint_qty', hint: 'Defaults to 1' })}
          ${fld('Unit *', sel('f_uom', [['Piece', 'Piece'], ['Set', 'Set'], ['Litre', 'Litre'], ['kg', 'kg'], ['Box', 'Box'], ['m', 'm']], 'Piece'), { id: 'wrap_f_uom', lockField: 'f_uom', lockReason: 'Locked to Unit (UoM) defined on the Items table', hintId: 'hint_wh_uom', hint: 'Locked to Items table when an existing catalog item is selected' })}
          ${fld('Item Category *', sel('f_category', [
            ['Spare Parts', 'Spare Parts'],
            ['Oils & Lubricants', 'Oils & Lubricants'],
            ['Tools & Garage', 'Tools & Garage']
          ], 'Spare Parts'), { id: 'wrap_f_category' })}
          ${fld('Unit Cost ($)', inp('f_unitprice', 'number', '', 'step="0.01" min="0" placeholder="0.00"'), { id: 'wrap_f_unitprice', hintId: 'hint_wh_cost', hint: '' })}
          ${fld('Warehouse Location', inp('f_location', 'text', defWhLoc, 'list="dl_wh_locs" placeholder="Warehouse or store shelf..."') + dl('dl_wh_locs', whLocations), { id: 'wrap_f_location' })}
          ${fld('Min Stock Reorder Alert', inp('f_min_stock', 'number', '0', 'step="1" min="0" placeholder="0"'), { id: 'wrap_f_min_stock', hint: 'Alert when shelf drops to or below this qty' })}
          ${fld('Notes', inp('f_notes', 'text', '', 'placeholder="Shelf bin, physical stocktake reference, or return note..."'), { id: 'wrap_f_notes', span2: true })}
        </div>
        <div class="live-calc">
          <div><small>Shelf Action</small><b id="calc_wh_dir">+Add to Shelf</b></div>
          <div><small>Current On Shelf</small><b id="calc_wh_before">0 Piece</b></div>
          <div><small>New Shelf Balance</small><b id="calc_wh_after">1 Piece (+1)</b></div>
          <div><small>Shelf Value (No Bill)</small><b id="calc_wh_val">+$0.00</b></div>
        </div>
      `;
    }

    if (fType === 'repair') {
      const subsystems = [
        ['Engine & Powertrain', 'Engine & Powertrain'],
        ['Brakes & Suspension', 'Brakes & Suspension'],
        ['Hydraulics & Hoist', 'Hydraulics & Hoist'],
        ['Tyres & Wheels', 'Tyres & Wheels'],
        ['Electrical & Battery', 'Electrical & Battery'],
        ['Transmission & Gearbox', 'Transmission & Gearbox'],
        ['Body, Chassis & Bucket', 'Body, Chassis & Bucket'],
        ['Crusher / Plant Screen', 'Crusher / Plant Screen'],
        ['Cooling & Exhaust', 'Cooling & Exhaust'],
        ['Other', 'Other']
      ];
      const whItemMeta = buildWhCatalogMeta(company);
      return `
        ${adminHeaderHtml}
        <div id="qv_truck_repair" style="margin-bottom:8px"></div>
        <div class="form-grid-3">
          ${secHdr('1. Equipment Unit, Linked Warning & Repair Source', 'Select whether items came from Warehouse (-Stock), Outside, or Partially Both')}
          ${companyField}
          ${lockedDateField('Repair Date *')}
          ${collapsibleRepDateField()}
          ${fld('Equipment *', inp('f_truck', 'text', '', 'list="dl_equip" placeholder="Select truck, mixer, loader, crusher..."') + dl('dl_equip', equipNames), { id: 'wrap_f_truck', hintId: 'hint_truck', hint: '' })}
          ${fld('Subsystem *', sel('f_subsystem', subsystems, 'Engine & Powertrain'))}
          ${fld('Meter Reading (hrs or km)', inp('f_meter', 'number', '', 'step="1" min="0" placeholder="Optional hours or km"'))}
          ${fld('Repair Source *', sel('f_repair_source', [
            ['Warehouse Only', 'Warehouse Only (Deducts Stored Stock)'],
            ['Outside Only', 'Outside Only (External Parts / Workshop)'],
            ['Partially Warehouse + Outside', 'Partially Warehouse + Outside']
          ], 'Warehouse Only'), {
            id: 'wrap_f_repair_source',
            span2: true,
            afterHtml: `<div class="exp-price-mode-bar" id="repairSourcePills" role="group" aria-label="Repair parts source" style="margin-top:5px"><button type="button" class="uom-qpill active" data-rep-src-pill="Warehouse Only">Warehouse Only</button><button type="button" class="uom-qpill" data-rep-src-pill="Outside Only">Outside Only</button><button type="button" class="uom-qpill" data-rep-src-pill="Partially Warehouse + Outside">Partially Warehouse + Outside</button></div>`
          })}
          ${fld('Linked Equipment Warning', sel('f_defect_ref', [['', 'None (Routine / Unlinked Repair)']], ''), { id: 'wrap_f_defect_ref' })}
          <div class="form-field check-field span-3" id="wrap_resolve_defect" hidden><input type="checkbox" id="f_resolve_defect" checked><label for="f_resolve_defect">Mark linked Equipment Warning as Resolved and restore Fleet Status to Active</label></div>
        </div>
        ${dlMeta('dl_repair_items_catalog', whItemMeta)}
        <div class="line-items-builder" id="repairItemsPanel" style="margin-top:10px">
          <div class="line-items-head">
            <div>
              <strong>2. Items Used in Repair</strong>
              <span>Warehouse items decrease stored inventory automatically; Qty defaults to 1</span>
            </div>
            <button type="button" class="btn btn-ghost-bar" id="addRepairItemLineBtn">+ Add Item Used</button>
          </div>
          <div id="repairItemsRowsWrap"></div>
        </div>
        <div class="form-grid-3" style="margin-top:10px">
          ${secHdr('3. External Labor & Notes')}
          ${fld('External Labor Cost ($)', inp('f_labor_cost', 'number', '0', 'step="0.01" min="0" placeholder="0.00"'), { id: 'wrap_f_labor_cost' })}
          ${fld('External Workshop', inp('f_supplier', 'text', '', 'list="dl_suppliers" placeholder="Optional outside workshop or parts vendor..."') + dl('dl_suppliers', supNames), { id: 'wrap_f_supplier' })}
          ${fld('Repair Status *', sel('f_status', [['Completed', 'Completed'], ['In Progress', 'In Progress / Awaiting Part']], 'Completed'))}
          ${fld('Work Performed', inp('f_notes', 'text', '', 'placeholder="Describe repair work performed, mechanic name, or warranty note..."'), { span: true })}
        </div>
        <div class="live-calc">
          <div><small>Repair Source</small><b id="calc_rep_src">Warehouse Only</b></div>
          <div><small>Warehouse Stock Used</small><b id="calc_rep_wh">0 pcs ($0.00)</b></div>
          <div><small>Outside Parts + Labor</small><b id="calc_rep_out">$0.00</b></div>
          <div><small>Total Repair Cost</small><b id="calc_rep_total">$0.00</b></div>
        </div>
      `;
    }

    if (fType === 'oillog') {
      const oilTypes = [
        ['Engine Oil 15W-40', 'Engine Oil 15W-40'],
        ['Hydraulic Oil 68', 'Hydraulic Oil 68'],
        ['Gear / Transmission Oil 90', 'Gear / Transmission Oil 90'],
        ['ATF / Torque Converter Oil', 'ATF / Torque Converter Oil'],
        ['Differential / Axle Oil 85W-140', 'Differential / Axle Oil 85W-140'],
        ['Brake Lining & Shoe Set', 'Brake Lining & Shoe Set'],
        ['Retarder & Drivetrain Inspection', 'Retarder & Drivetrain Inspection'],
        ['Tyre Rotation & Alignment', 'Tyre Rotation & Alignment'],
        ['Drive-Axle Tyre Replacement', 'Drive-Axle Tyre Replacement'],
        ['Oil & Fuel Filter Service', 'Oil & Fuel Filter Service']
      ];
      return `
        ${adminHeaderHtml}
        <div id="qv_truck_oil" style="margin-bottom:8px"></div>
        <div class="form-grid-3">
          ${secHdr('1. Equipment & Preventive Oil Service', 'Track oil changes and next service thresholds by Hours worked, Km driven, or Days elapsed')}
          ${companyField}
          ${lockedDateField('Service Date *')}
          ${collapsibleRepDateField()}
          ${fld('Equipment *', inp('f_truck', 'text', '', 'list="dl_equip" placeholder="Select truck, mixer, loader, generator..."') + dl('dl_equip', equipNames), { id: 'wrap_f_truck', hintId: 'hint_truck', hint: '' })}
          ${fld('Service Type *', sel('f_oil_type', oilTypes, 'Engine Oil 15W-40'), { id: 'wrap_f_oil_type' })}
          ${fld('Service Action *', sel('f_service_action', [
            ['Full Change', 'Full Oil Change (Resets Schedule)'],
            ['Top-Up', 'Top-Up Only (Keep Schedule)']
          ], 'Full Change'))}
          ${fld('Quantity *', inp('f_qty', 'number', '1', 'step="0.5" min="0.5" inputmode="decimal"'), {
            id: 'wrap_f_qty',
            afterHtml: `<div class="exp-price-mode-bar" style="margin-top:5px"><button type="button" class="uom-qpill" data-oil-qty-preset="20">20 L</button><button type="button" class="uom-qpill" data-oil-qty-preset="36">36 L</button><button type="button" class="uom-qpill" data-oil-qty-preset="40">40 L</button><button type="button" class="uom-qpill" data-oil-qty-preset="54">54 L</button></div>`
          })}
          ${fld('Unit *', sel('f_uom', [['Litre', 'Litre'], ['Piece', 'Piece'], ['Set', 'Set'], ['kg', 'kg']], 'Litre'), { id: 'wrap_f_uom', lockField: 'f_uom', lockReason: 'Locked to Unit (UoM) defined on the Items table', hintId: 'hint_oil_uom', hint: 'Locked to Items table' })}
          ${fld('Oil Source *', sel('f_oil_source', [
            ['Plant Lube Bay', 'Plant Lube Bay (Bulk Drum)'],
            ['Warehouse', 'Warehouse Stock (Deducts Stored Oil)'],
            ['Outside Workshop', 'Outside Service Station']
          ], 'Plant Lube Bay'), { id: 'wrap_f_oil_source', hintId: 'hint_oil_src', hint: '' })}
          ${secHdr('2. Meter Readings at Service & Next Change Intervals (Hours / Km / Days)')}
          ${fld('Hours Worked Reading (h)', inp('f_hours', 'number', '', 'step="1" min="0" placeholder="Current engine hours"'), { id: 'wrap_f_hours' })}
          ${fld('Odometer Reading (km)', inp('f_odometer', 'number', '', 'step="1" min="0" placeholder="Current km reading"'), { id: 'wrap_f_odometer' })}
          ${fld('Service Cost ($)', inp('f_amount', 'number', '0', 'step="0.01" min="0" placeholder="0.00"'))}
          ${fld('Change Every Hours (h)', inp('f_int_hours', 'number', '250', 'step="10" min="0" placeholder="e.g. 250"'))}
          ${fld('Change Every Distance (km)', inp('f_int_km', 'number', '15000', 'step="500" min="0" placeholder="e.g. 15000"'))}
          ${fld('Change Every Time (Days)', inp('f_int_days', 'number', '90', 'step="5" min="0" placeholder="e.g. 90"'))}
          ${fld('Notes', inp('f_notes', 'text', '', 'placeholder="Filter brand, oil grade note, or mechanic..."'), { span: true })}
        </div>
        <div class="live-calc">
          <div><small>Next Due (Hours)</small><b id="calc_oil_hrs">+250 h</b></div>
          <div><small>Next Due (Km)</small><b id="calc_oil_km">+15,000 km</b></div>
          <div><small>Next Due (Date)</small><b id="calc_oil_days">In 90 days</b></div>
          <div><small>Warehouse Impact</small><b id="calc_oil_wh">Plant Lube Bay</b></div>
        </div>
      `;
    }

    if (fType === 'driver') {
      return `
        <div class="form-grid-3">
          ${secHdr('1. Driver Identity & Truck Assignment (Universal Registry · All BUs)')}
          ${fld('Driver *', inp('f_driver', 'text', '', 'placeholder="Driver name"'))}
          ${fld('Default Truck Plate', inp('f_truck', 'text', '', 'list="dl_equip" placeholder="Select or type truck plate..."') + dl('dl_equip', equipNames))}
          ${fld('Truck Owner *', inp('f_supplier', 'text', '', 'list="dl_suppliers" placeholder="Auto-filled from Truck Plate (or select truck owner)..."') + dl('dl_suppliers', truckOwnerPool), { id: 'wrap_drv_supplier' })}
          ${fld('Phone', inp('f_phone', 'text', '', 'placeholder="+961 ..."'))}
          <div class="form-field check-field"><input type="checkbox" id="f_iscompanydriver"><label for="f_iscompanydriver">Company Fleet Driver (WTC, BBC &amp; Lions Payroll)</label></div>
          ${fld('Notes', inp('f_notes', 'text', ''), { span: true })}
        </div>
      `;
    }

    if (fType === 'staff') {
      const natFreqMap = new Map();
      (rec.staff_members || []).forEach(sm => {
        if (!sm || sm.voided || !sm.nationality) return;
        const k = norm(sm.nationality);
        if (k) natFreqMap.set(k, (natFreqMap.get(k) || 0) + 1);
      });
      const natPool = uniqSorted(
        (rec.staff_members || []).filter(s => s && !s.voided && s.nationality).map(s => s.nationality)
          .concat(['Lebanese', 'Syrian', 'Palestinian', 'Egyptian', 'Ethiopian', 'Bangladeshi', 'Indian', 'Filipino', 'Sudanese', 'Jordanian', 'Iraqi', 'Sri Lankan', 'Pakistani', 'Nepalese', 'French']),
        natFreqMap
      );
      return `
        <div class="staff-id-scan-bar" id="staffIdScanBar">
          <div class="staff-id-scan-bar-copy">
            <strong>${ic('camera')} Lebanese ID or NSSF Card Auto-Fill</strong>
            <small>1-tap bilingual extraction (Arabic + Latin name, father's name, DOB &amp; nationality)</small>
          </div>
          <div class="staff-id-scan-bar-actions">
            <button type="button" class="btn btn-primary btn-sm" id="staffIdCameraScanBtn">${ic('camera')} Scan Lebanese ID or NSSF Card</button>
            <button type="button" class="btn btn-ghost-bar btn-sm" id="staffIdUploadBtn">${ic('upload')} Upload Card</button>
            <button type="button" class="btn btn-ghost-bar btn-sm" id="staffIdPhoneQrBtn">${ic('qr')} Scan from Phone</button>
            <button type="button" class="btn btn-ghost-bar btn-sm" id="staffIdSampleBtn">${ic('sparkles')} Sample ID</button>
            <button type="button" class="btn btn-ghost-bar btn-sm" id="staffIdArSampleBtn">${ic('sparkles')} Sample Arabic-Only ID</button>
            <input type="file" id="staffIdFileInput" accept="image/*,.pdf,.svg" hidden>
          </div>
        </div>
        <div class="staff-id-scan-strip" id="staffIdScanResultStrip" hidden></div>
        <div class="form-grid-3">
          ${secHdr('1. Staff Identity & Role (Universal Registry · All BUs)', 'Core profile, ID / Passport details, and initial role assignment')}
          ${fld('Business Unit *', sel('f_staff_company', comps, company), { id: 'wrap_f_staff_company', hidden: Array.isArray(comps) && comps.length <= 1 })}
          ${fld('Staff Name *', inp('f_staff', 'text', '', 'placeholder="Full staff member name"'))}
          ${fld("Father's Name", inp('f_father_name', 'text', '', 'placeholder="Optional father\'s name"'))}
          ${fld('Effective Start Date *', inp('f_assign_start', 'date', today), { id: 'wrap_staff_assign_start' })}
          ${fld('Role *', inp('f_role', 'text', '', 'list="dl_roles" placeholder="Select or type staff role..."') + dlMeta('dl_roles', roleMetaItems), { id: 'wrap_staff_role', hintId: 'hint_staff_role', hint: '' })}
          ${frozenRoleCatField('')}
          ${fld('Nationality', inp('f_nationality', 'text', '', 'list="dl_staff_nat" placeholder="Select or type nationality..."') + dl('dl_staff_nat', natPool), { id: 'wrap_staff_nationality' })}
          ${fld('Date of Birth', inp('f_dob', 'date', '', 'min="1930-01-01" max="' + today + '"'), { id: 'wrap_staff_dob' })}
          ${fld('ID Type', sel('f_id_doc_kind', [
            ['', 'Standard ID (No Expiry)'],
            ['lebanese_id', 'Lebanese ID Card'],
            ['civil_extract', 'Civil Extract'],
            ['passport', 'Passport'],
            ['residency', 'Residency Permit'],
            ['foreign_id', 'Foreign ID / Card']
          ], ''), { id: 'wrap_staff_id_doc_kind' })}
          ${fld('ID / Passport #', inp('f_reference', 'text', '', 'placeholder="ID, passport or extract #..."'), { id: 'wrap_staff_reference' })}
          ${fld('ID Expiry Date', inp('f_id_expiry_date', 'date', '', 'min="2000-01-01" max="2060-12-31"'), { id: 'wrap_staff_id_expiry', hidden: true })}
          ${fld('Phone', inp('f_phone', 'text', '', 'placeholder="+961 ..."'), { id: 'wrap_staff_phone' })}
          <div class="form-field span-3 staff-cond-toggles-bar" id="staffCondTogglesBar">
            <label class="staff-cond-chk" id="wrap_toggle_staff_equip"${!isFleetInd ? ' hidden' : ''}><input type="checkbox" id="f_toggle_staff_equip"> <span>Assign equipment or vehicle</span></label>
            <label class="staff-cond-chk" id="wrap_toggle_staff_nssf"><input type="checkbox" id="f_toggle_staff_nssf"> <span>Official NSSF / Arabic Contract details</span></label>
            <label class="staff-cond-chk" id="wrap_toggle_staff_renewal" hidden><input type="checkbox" id="f_toggle_staff_renewal"> <span>Renewal submitted (receipt on file)</span></label>
          </div>
          ${fld('Assigned Equipment', inp('f_truck', 'text', '', 'list="dl_equip" placeholder="Optional assigned truck or machine..."') + dl('dl_equip', equipNames), { id: 'wrap_staff_truck', hidden: true })}
          ${fld('Driving Licence Category', sel('f_driving_licence_category', (typeof window !== 'undefined' && typeof window.__mfgStaffDrivingLicenceCategoryOptions === 'function')
            ? window.__mfgStaffDrivingLicenceCategoryOptions()
            : [['', 'Not Specified']], ''), { id: 'wrap_staff_dl_cat', hidden: true })}
          ${fld('Driving Licence #', inp('f_driving_licence_no', 'text', '', 'maxlength="40" placeholder="Licence number..."'), { id: 'wrap_staff_dl_no', hidden: true })}
          ${fld('Driving Licence Expiry', inp('f_driving_licence_expiry', 'date', '', 'min="2000-01-01" max="2060-12-31"'), { id: 'wrap_staff_dl_exp', hidden: true })}
          ${fld('Health Card #', inp('f_health_card_no', 'text', '', 'maxlength="40" placeholder="Municipal health card number..."'), { id: 'wrap_staff_hc_no', hidden: true })}
          ${fld('Health Card Expiry', inp('f_health_card_expiry', 'date', '', 'min="2000-01-01" max="2060-12-31"'), { id: 'wrap_staff_hc_exp', hidden: true })}
          ${fld('Work Permit #', inp('f_work_permit_no', 'text', '', 'placeholder="MoL Work Permit # (foreign staff)..."'), { id: 'wrap_staff_wp_no', hidden: true })}
          ${fld('Work Permit Expiry', inp('f_work_permit_expiry', 'date', '', 'min="2000-01-01" max="2060-12-31"'), { id: 'wrap_staff_wp_exp', hidden: true })}
          ${fld('Residency #', inp('f_residency_no', 'text', '', 'placeholder="General Security Residency #..."'), { id: 'wrap_staff_res_no', hidden: true })}
          ${fld('Residency Expiry', inp('f_residency_expiry', 'date', '', 'min="2000-01-01" max="2060-12-31"'), { id: 'wrap_staff_res_exp', hidden: true })}
          ${fld('NSSF Reg #', inp('f_nssf_no', 'text', '', 'placeholder="CNSS / NSSF registration #..."'), { id: 'wrap_staff_nssf_no', hidden: true })}
          ${fld('Full Name (Arabic)', inp('f_staff_ar', 'text', '', 'dir="rtl" placeholder="الاسم والشهرة بالعربية"'), { id: 'wrap_staff_name_ar', hidden: true })}
          ${fld("Father's Name (Arabic)", inp('f_father_name_ar', 'text', '', 'dir="rtl" placeholder="اسم الأب بالعربية"'), { id: 'wrap_staff_father_ar', hidden: true })}
          ${fld("Mother's Name", inp('f_mother_name', 'text', '', 'placeholder="Mother\'s full name (NSSF / MoL)"'), { id: 'wrap_staff_mother', hidden: true })}
          ${fld("Mother's Name (Arabic)", inp('f_mother_name_ar', 'text', '', 'dir="rtl" placeholder="اسم الأم بالعربية"'), { id: 'wrap_staff_mother_ar', hidden: true })}
          ${fld('Renewal Receipt #', inp('f_renewal_receipt_no', 'text', '', 'maxlength="80" placeholder="General Security / MoL receipt no."'), { id: 'wrap_staff_ren_rcpt', hidden: true })}
          ${fld('Renewal Submitted Date', inp('f_renewal_submitted_date', 'date', '', 'min="2000-01-01" max="2060-12-31"'), { id: 'wrap_staff_ren_date', hidden: true })}
          <input type="hidden" id="f_renewal_status" value="">
          <input type="hidden" id="f_nationality_ar" value="">
          <input type="hidden" id="f_birth_year" value="">
          <input type="hidden" id="f_civil_registry_no" value="">
          <input type="hidden" id="f_civil_registry_place" value="">
          <input type="hidden" id="f_marital_status" value="">
          ${fld('Notes', inp('f_notes', 'text', '', 'placeholder="Skills, shift notes or emergency contact..."'), { span: true })}
        </div>
        <div class="staff-same-name-box" id="staffSameNameBox" hidden></div>
        <div class="calc-strip" id="staffUnivContextStrip" hidden></div>
      `;
    }

    if (fType === 'staffrole') {
      return `
        <div class="form-grid-3">
          ${secHdr('1. Staff Role & Linked Category (Universal Registry · All BUs)', 'Shared across all entities; selecting this Role automatically locks Role Category on staff profiles, logs, and contracts')}
          ${fld('Role Name *', inp('f_role_name', 'text', '', 'placeholder="e.g. Crusher Operator, Fleet Driver, Mechanic..."'), { id: 'wrap_role_name', hintId: 'hint_role_name', hint: '' })}
          ${fld('Role Category *', inp('f_role_cat', 'text', '', 'list="dl_role_cats" placeholder="Select or type category..."') + dl('dl_role_cats', roleCatNames), { id: 'wrap_role_cat_master', hintId: 'hint_role_cat', hint: 'Automatically fills and locks Role Category whenever this Role is selected' })}
          ${fld('Default Pay Basis *', sel('f_role_pay_basis', [['Monthly', 'Monthly Salary'], ['Daily', 'Daily Rate']], 'Monthly'), { id: 'wrap_role_pay_basis' })}
          ${fld('Operates Equipment', sel('f_role_uses_equip', [['No', 'No'], ['Yes', 'Yes (Truck or Machine)']], 'No'), { id: 'wrap_role_uses_equip' })}
          ${fld('Notes', inp('f_notes', 'text', '', 'placeholder="Responsibilities, shift scope, or licensing notes..."'), { span2: true })}
        </div>
        <div class="calc-strip" id="staffRoleUnivContextStrip" hidden></div>
        <div class="live-calc" id="staffRoleLiveCalc">
          <div><small>Registry Scope</small><b id="calc_srole_scope">All BUs (Universal)</b></div>
          <div><small>Linked Category</small><b id="calc_srole_cat">—</b></div>
          <div><small>Default Pay Basis</small><b id="calc_srole_pay">Monthly</b></div>
          <div><small>Operates Equipment</small><b id="calc_srole_eq">No</b></div>
        </div>
      `;
    }

    if (fType === 'staffassignment') {
      return `
        ${adminHeaderHtml}
        <div class="form-grid-3">
          ${secHdr('1. Effective-Dated Role & Equipment Assignment', 'Logs role and machine changes over time; prior Open assignment closes automatically on Start Date minus 1 day')}
          ${companyField}
          ${fld('Start Date *', inp('f_date', 'date', today), { id: 'wrap_sa_startdate', hintId: 'hint_sa_dates', hint: '' })}
          ${fld('End Date (Blank = Open)', inp('f_enddate', 'date', ''), { id: 'wrap_sa_enddate' })}
          ${fld('Staff *', inp('f_staff', 'text', '', 'list="dl_staff" placeholder="Select or type staff..."') + dlMeta('dl_staff', staffMetaItems), { id: 'wrap_sa_staff', hintId: 'hint_sa_staff', hint: '' })}
          ${fld('Role *', inp('f_role', 'text', '', 'list="dl_roles" placeholder="Select or type role..."') + dlMeta('dl_roles', roleMetaItems), { id: 'wrap_sa_role', hintId: 'hint_sa_role', hint: '' })}
          ${frozenRoleCatField('')}
          <div id="staffAssignContextStrip" class="att-contract-strip" hidden></div>
          <div class="form-field span-3 staff-cond-toggles-bar" id="saCondTogglesBar"${!isFleetInd ? ' hidden' : ''}>
            <label class="staff-cond-chk" id="wrap_toggle_sa_equip"><input type="checkbox" id="f_toggle_sa_equip"> <span>Assign equipment or vehicle</span></label>
          </div>
          ${fld('Assigned Equipment', inp('f_truck', 'text', '', 'list="dl_equip" placeholder="Optional assigned truck, loader, crusher..."') + dl('dl_equip', equipNames), { id: 'wrap_sa_equip', hidden: true })}
          ${fld('Notes', inp('f_notes', 'text', '', 'placeholder="Reason for role or machine transfer, shift change, or site note..."'), { id: 'wrap_sa_notes', span: true })}
        </div>
        <div class="live-calc" id="staffAssignLiveCalc">
          <div><small>Prior Assignment</small><b id="calc_sa_prior">Select Staff</b></div>
          <div><small>Role Category</small><b id="calc_sa_cat">-</b></div>
          <div id="wrap_calc_sa_equip"${!isFleetInd ? ' hidden' : ''}><small>Assigned Equipment</small><b id="calc_sa_equip">Unassigned</b></div>
          <div><small>Effective Window</small><b id="calc_sa_win">Open</b></div>
        </div>
      `;
    }

    if (fType === 'workshift') {
      return `
        ${adminHeaderHtml}
        <div class="form-grid-3">
          ${secHdr('1. Regular Shift, BU Default & Effective Window', 'Configure regular clock timings, set the default shift for the selected BU, or log a new effective-dated shift timing change')}
          ${companyField}
          ${fld('Shift Name *', inp('f_shift_name', 'text', '', 'list="dl_work_shifts" placeholder="e.g. Day Shift, Office Mon-Fri, Split Shift, Night Shift..."') + dl('dl_work_shifts', ['Day Shift', 'Office Mon-Fri', 'Extended Day', 'Split Shift', 'Night Shift', 'Morning Shift', 'Afternoon Shift']), { id: 'wrap_ws_name', hintId: 'hint_ws_name', hint: '' })}
          ${fld('Short Tag', inp('f_shift_short', 'text', '', 'placeholder="e.g. Day, Mon-Fri, Split, Night"'), { id: 'wrap_ws_short' })}
          ${fld('Company Default Shift *', sel('f_is_bu_default', [
            ['No', 'No (Additional / Optional Company Shift)'],
            ['Yes', 'Yes (Default Shift for Selected Company)']
          ], 'No'), { id: 'wrap_ws_budef', hintId: 'hint_ws_budef', hint: 'Default shift automatically applies to all staff in this company unless overridden' })}
          ${fld('Effective Start Date *', inp('f_date', 'date', today), { id: 'wrap_ws_startdate', hintId: 'hint_ws_dates', hint: '' })}
          ${fld('Effective End Date (Blank = Open)', inp('f_enddate', 'date', ''), { id: 'wrap_ws_enddate' })}
          <div id="workShiftContextStrip" class="att-contract-strip" hidden></div>
          ${fld('Shift Structure', sel('f_split_shift', [
            ['No', 'Single Continuous Window (Regular / Overnight)'],
            ['Yes', 'Split Shift (Two Daily Windows, e.g. Morning + Evening)']
          ], 'No'), { id: 'wrap_ws_split_mode' })}
          ${fld('Regular Start Time (IN) *', inp('f_in_time', 'time', '08:00'), { id: 'wrap_ws_in' })}
          ${fld('Regular End Time (OUT) *', inp('f_out_time', 'time', '16:00'), { id: 'wrap_ws_out' })}
          ${fld('Window 2 Start (Split IN)', inp('f_split_s2', 'time', '19:00'), { id: 'wrap_ws_split_s2' })}
          ${fld('Window 2 End (Split OUT)', inp('f_split_e2', 'time', '23:00'), { id: 'wrap_ws_split_e2' })}
          ${fld('Scheduled Workdays', sel('f_working_days', [
            ['Mon,Tue,Wed,Thu,Fri,Sat', 'Mon to Sat (6 Days)'],
            ['Mon,Tue,Wed,Thu,Fri', 'Mon to Fri (5 Days)'],
            ['Mon,Tue,Wed,Thu,Fri,Sat,Sun', 'Mon to Sun (7 Days)']
          ], 'Mon,Tue,Wed,Thu,Fri,Sat'), { id: 'wrap_ws_days' })}
          ${fld('Overtime Eligibility Default', sel('f_ot_mode', [
            ['none', 'No Overtime (0h)'],
            ['after_end', 'After Shift End'],
            ['after_hours', 'After Scheduled Shift Hours'],
            ['early_and_late', 'Early Arrival + Late Stay']
          ], 'none'), { id: 'wrap_ws_otmode' })}
          ${secHdr('2. Shift Timing Exceptions (Selected Weekdays or Specific Dates)', 'Configure different start and leave hours for specific weekdays or calendar dates / ranges (e.g. Friday schedule, Ramadan, holidays)')}
          ${fld('Different Timing on Specific Weekdays or Dates', sel('f_sat_diff', [
            ['No', 'No (Same Timing Every Scheduled Workday)'],
            ['Yes', 'Yes (Selected Weekdays and/or Specific Dates)']
          ], 'No'), { id: 'wrap_ws_sat_diff', span: true })}
          <div class="form-field span-3" id="wrap_ws_day_matrix">
            <label>Workdays With Different Hours (Leave blank to use Regular Start/End Time)</label>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(135px,1fr));gap:6px;padding:8px;border:1px solid var(--line);border-radius:8px;background:var(--bg-elev-2)">
              ${[
                { idx: '1', lbl: 'Monday' },
                { idx: '2', lbl: 'Tuesday' },
                { idx: '3', lbl: 'Wednesday' },
                { idx: '4', lbl: 'Thursday' },
                { idx: '5', lbl: 'Friday' },
                { idx: '6', lbl: 'Saturday' },
                { idx: '0', lbl: 'Sunday' }
              ].map(d => `
                <div data-ws-day-cell="${d.idx}" style="display:flex;flex-direction:column;gap:3px;padding:5px 7px;border:1px solid var(--line);border-radius:6px;background:var(--bg-card)">
                  <span style="font-size:10px;font-weight:700;color:var(--muted);text-transform:uppercase">${d.lbl}</span>
                  <div style="display:flex;align-items:center;gap:4px">
                    <input type="text" data-time24="1" data-optional-time="1" inputmode="numeric" maxlength="5" placeholder="HH:MM" class="pa-time24-input mono" id="f_day_in_${d.idx}" data-ws-day-in="${d.idx}" style="font-size:11px;padding:3px 4px;width:100%" title="${d.lbl} Start Time (24h)">
                    <span style="font-size:10px;color:var(--muted)">to</span>
                    <input type="text" data-time24="1" data-optional-time="1" inputmode="numeric" maxlength="5" placeholder="HH:MM" class="pa-time24-input mono" id="f_day_out_${d.idx}" data-ws-day-out="${d.idx}" style="font-size:11px;padding:3px 4px;width:100%" title="${d.lbl} End Time (24h)">
                  </div>
                </div>
              `).join('')}
            </div>
            <div id="wrap_ws_date_timings" style="margin-top:8px;padding:8px;border:1px solid var(--line);border-radius:8px;background:var(--bg-elev-2)">
              <label style="display:block;margin-bottom:6px">Specific Calendar Date / Date Range Exceptions</label>
              <div class="stm-date-grid">
                <div class="ssm-field">
                  <label for="ws_dt_from">From Date</label>
                  <input type="date" id="ws_dt_from" value="">
                </div>
                <div class="ssm-field">
                  <label for="ws_dt_to">To Date</label>
                  <input type="date" id="ws_dt_to" value="">
                </div>
                <div class="ssm-field">
                  <label for="ws_dt_start">Start (24h)</label>
                  <input type="text" data-time24="1" inputmode="numeric" maxlength="5" placeholder="HH:MM" class="pa-time24-input mono" id="ws_dt_start" value="09:00">
                </div>
                <div class="ssm-field">
                  <label for="ws_dt_end">End (24h)</label>
                  <input type="text" data-time24="1" inputmode="numeric" maxlength="5" placeholder="HH:MM" class="pa-time24-input mono" id="ws_dt_end" value="15:00">
                </div>
              </div>
              <div style="display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap;margin-top:6px">
                <div class="ssm-field" style="flex:1;min-width:160px">
                  <label for="ws_dt_note">Reason / Label (Optional)</label>
                  <input type="text" id="ws_dt_note" maxlength="60" placeholder="e.g. Ramadan / Holiday Eve">
                </div>
                <button type="button" class="btn kiosk-mini-btn btn-primary" id="wsAddDateExcBtn">+ Add Date</button>
              </div>
              <div class="stm-exc-chips" id="ws_date_timings_list" style="margin-top:8px"></div>
            </div>
            <input type="hidden" id="f_day_timings_json" value="">
            <input type="hidden" id="f_date_timings_json" value="[]">
          </div>
          ${secHdr('3. Retroactive Backfill & Notes', 'When shift timings change, associated staff schedules and attendance records from Effective Start Date onward are automatically updated')}
          <div class="form-field check-field span-3" id="wrap_ws_backfill">
            <input type="checkbox" id="f_backfill_shift" checked>
            <label for="f_backfill_shift" id="lbl_backfill_shift">Backfill all staff associated with this shift (and BU default staff) plus attendance records from the Effective Start Date</label>
          </div>
          ${fld('Notes', inp('f_notes', 'text', '', 'placeholder="e.g. Standard plant & delivery shift, holiday or seasonal hours..."'), { id: 'wrap_ws_notes', span: true })}
        </div>
        <div class="live-calc" id="workShiftLiveCalc">
          <div><small>Regular Window</small><b id="calc_ws_window">08:00 - 16:00 (8.0h)</b></div>
          <div><small>Timing Exceptions</small><b id="calc_ws_day_diff">Same Every Workday</b></div>
          <div><small>BU Default &amp; Staff</small><b id="calc_ws_staff_cnt">Custom Shift</b></div>
          <div><small>Effective Window</small><b id="calc_ws_eff_win">Open</b></div>
        </div>
      `;
    }

    if (fType === 'salary') {
      return `
        ${adminHeaderHtml}
        <div class="form-grid-3 att-compact-grid">
          ${companyField}
          ${lockedDateField('Transaction Date *')}
          ${collapsibleRepDateField()}
          ${fld('Entry Type *', sel('f_sal_type', [
            ['payment', 'Salary Payment'],
            ['bonus', 'Bonus / Extra Pay']
          ], 'payment'), { id: 'wrap_sal_type' })}
          ${fld('Payroll Month *', inp('f_paymonth', 'month', today.slice(0, 7)), { id: 'wrap_sal_month' })}
          ${fld('Staff *', inp('f_staff', 'text', '', 'list="dl_staff" placeholder="Select or type staff..."') + dlMeta('dl_staff', staffMetaItems), { id: 'wrap_sal_staff', hintId: 'hint_sal_staff', hint: '' })}
          ${fld('Payment Method *', sel('f_method', [['Cash', 'Cash'], ['Bank', 'Bank Transfer']], 'Cash'), { id: 'wrap_sal_method' })}
          <div id="salStaffMonthCard" class="att-contract-strip is-muted">Select a <b>Staff</b> and <b>Payroll Month</b> above to view their monthly contract salary, attendance overtime/deductions, amount already paid, and remaining balance or advance status.</div>
          <div id="salQuickFillBar" class="att-preset-bar" hidden></div>
          <div id="salBackpayStrip" class="att-contract-strip is-warn" hidden></div>
          ${fld('USD Amount ($)', inp('f_usd', 'number', '', 'step="0.01" min="0" placeholder="0.00"'), { hintId: 'hint_sal_usd', hint: '' })}
          ${fld('LBP Amount (L.L.)', inp('f_lbp', 'number', '', 'step="1000" min="0" placeholder="0"'))}
          ${fld(`Total USD Value (${fmtFxRateLbl(getActiveFxRate())} LL/$) *`, inp('f_amount', 'number', '', 'step="0.01" readonly class="pa-locked-input"'), { id: 'wrap_f_amount', lockField: 'f_amount', lockReason: `Locked to Dual-Currency FX formula (USD + LBP ÷ ${fmtFxRateLbl(getActiveFxRate())} LL/$)` })}
          ${(typeof window !== 'undefined' && typeof window.nearCopyAmtJumpHtml === 'function') ? window.nearCopyAmtJumpHtml() : ''}
          ${(isMfgInd && helpers && typeof helpers.renderBookScopeFieldHtml === 'function') ? helpers.renderBookScopeFieldHtml({ isMfg: true }) : ''}
          ${fld('Notes', inp('f_notes', 'text', '', 'placeholder="Optional payroll note, bonus reason, or voucher ref..."'), { span: true })}
          <div class="form-field check-field span-3" id="wrap_dupok" hidden><input type="checkbox" id="f_dupok"><label for="f_dupok" id="lbl_dupok">Confirm intentional second entry on the same date</label></div>
          <div class="form-field check-field span-3 near-copy-field" id="wrap_nearcopyok" hidden><input type="checkbox" id="f_nearcopyok"><label for="f_nearcopyok">Post anyway: this is a different entry from the one below</label><span class="hint warn" id="hint_nearcopy"></span></div>
        </div>
        <div id="paSalSubgridWrap"></div>
        <div class="live-calc att-live-calc-compact" id="salLiveCalc">
          <div><small id="lbl_sal_earned">Month Net Earned</small><b id="calc_sal_earned">Select Staff</b></div>
          <div><small id="lbl_sal_paid">Already Paid (Month)</small><b id="calc_sal_paid">$0.00</b></div>
          <div><small id="lbl_sal_rem">Remaining After Payment</small><b id="calc_sal_rem">—</b></div>
          <div><small id="lbl_sal_status">Payment Classification</small><b id="calc_sal_status">Pending Staff</b></div>
        </div>
      `;
    }

    if (fType === 'attendance') {
      const attStepBtns = `<span class="att-step-pills"><button type="button" class="att-step-btn" data-att-step-day="-1" title="Step Reporting Date back 1 day">-1d</button><button type="button" class="att-step-btn" data-att-step-day="1" title="Step Reporting Date forward 1 day">+1d</button></span>`;
      return `
        <div class="form-grid-3 att-compact-grid">
          <div class="att-top-row">
            ${companyField}
            ${fld('Transaction Date *', inp('f_date', 'date', today, `${dateAttrs} readonly`), {
              id: 'wrap_f_date',
              lockField: 'f_date',
              lockReason: 'Locked to entry date for audit trail accuracy; set the actual shift or absence day in Reporting Date (Set Date)',
              hintId: 'hint_date',
              hint: ''
            })}
            ${fld('Reporting Date (Set Date) *', inp('f_repdate', 'date', today, dateAttrs), {
              id: 'wrap_f_repdate',
              labelRightHtml: attStepBtns,
              afterHtml: `<div class="repdate-bar"><div class="repdate-actions"><button type="button" class="repdate-pin-btn" id="pinBatchRepDateBtn" aria-pressed="false" data-ui-tip="Keep this Reporting Date pinned across consecutive new entries until cleared">${ic('calendar')} Pin for Batch</button></div></div>`,
              hintId: 'hint_att_date',
              hint: ''
            })}
            ${fld('Staff *', inp('f_staff', 'text', '', 'list="dl_staff" placeholder="Select or type staff..."') + dlMeta('dl_staff', staffMetaItems), { id: 'wrap_att_staff' })}
          </div>
          <div id="attStaffContractCard" class="att-contract-strip" hidden></div>

          <input type="hidden" id="f_att_mode" value="shift">
          <input type="hidden" id="f_status" value="Present">
          <input type="hidden" id="f_sched_hours" value="8">
          <div class="att-preset-bar" id="attModeDeck" role="tablist" aria-label="Attendance Entry Mode">
            <span class="att-preset-lbl">Entry:</span>
            <button type="button" class="att-preset-pill active" id="attPresetRegularBtn" data-att-mode="shift" data-att-preset="regular">Regular Shift (Contract)</button>
            <button type="button" class="att-preset-pill" data-att-mode="shift" data-att-preset="callout">Sunday / Call-Out (100% OT)</button>
            <button type="button" class="att-preset-pill" data-att-mode="shift" data-att-preset="noclock">Hours Only</button>
            <button type="button" class="att-preset-pill" data-att-mode="leave">Leave / Absence / Half Day</button>
          </div>

          <div class="att-subpanel" id="attShiftPanel">
            ${fld('Time In', inp('f_in', 'time', '08:00'), { id: 'wrap_f_in' })}
            ${fld('Time Out', inp('f_out', 'time', '16:00'), { id: 'wrap_f_out', hintId: 'hint_att_out', hint: '' })}
            ${fld('Work Hours', inp('f_worked_hours', 'number', '8', 'step="any" min="0" readonly class="pa-locked-input"'), { id: 'wrap_f_worked_hours' })}
            ${fld('Overtime Hours (+)', inp('f_hours', 'number', '0', 'step="any" min="0"'), { id: 'wrap_f_hours' })}
            ${fld('Late Hours (−)', inp('f_late_hours', 'number', '0', 'step="any" min="0"'), { id: 'wrap_f_late_hours' })}
          </div>

          <div class="att-subpanel" id="attLeavePanel" hidden>
            <div class="att-preset-bar" id="attLeavePresetBar">
              <span class="att-preset-lbl">Leave Type:</span>
              <button type="button" class="att-preset-pill active" data-att-leave="Half Day">Half Day (0.5d)</button>
              <button type="button" class="att-preset-pill" data-att-leave="Absence">Full Absence (1.0d)</button>
              <button type="button" class="att-preset-pill" data-att-leave="VacAbsence">Paid Vacation</button>
              <button type="button" class="att-preset-pill" data-att-leave="Sick Leave">Sick Leave</button>
            </div>
            <input type="hidden" id="f_leave_type" value="Half Day">
            ${fld('Leave Days *', inp('f_leave_days', 'number', '0.5', 'step="0.5" min="0.5"'))}
            ${fld('Pay Treatment *', sel('f_leave_pay', [
              ['unpaid', 'Unpaid (Deduct from Salary)'],
              ['paid', 'Paid (Keep Full Salary)']
            ], 'unpaid'), { hintId: 'hint_att_leave_pay', hint: '' })}
            <div class="att-leave-cov-preview" id="attLeaveCoveragePreview" hidden></div>
          </div>

          ${fld('Notes', inp('f_notes', 'text', '', 'placeholder="Optional remark..."'), { id: 'wrap_att_notes' })}
        </div>
        <div class="live-calc att-live-calc-compact" id="attLiveCalc">
          <div><small>Classification</small><b id="calc_att_type">Full Shift (On Time)</b></div>
          <div><small>Shift / Duration</small><b id="calc_att_math">08:00 to 16:00 = 8.0h</b></div>
          <div><small>Rate Basis</small><b id="calc_att_rate">Contract Basis</b></div>
          <div><small>Payroll Impact</small><b id="calc_att_impact">$0.00 (Standard Shift)</b></div>
        </div>
      `;
    }

    if (fType === 'freelance' || fType === 'employment') {
      const isContract = fType === 'employment';
      const pendSalId = String((ctx && ctx.STATE && ctx.STATE.editingPendingSalaryId) || '').trim();
      const allEmpsPool = (((ctx && ctx.STATE && ctx.STATE.customRecords && ctx.STATE.customRecords.employments) || []).concat(rec.employments || []));
      const pendSalRow = pendSalId ? (allEmpsPool.find(r => r && !r.voided && String(r.id) === pendSalId) || null) : null;
      const empCoVal = pendSalRow ? (pendSalRow.company || company) : company;
      const empCoOpts = comps.includes(empCoVal) ? comps : [empCoVal].concat(comps);
      const empCompanyField = pendSalRow
        ? fld('Company (BU) *', sel('f_company', empCoOpts, empCoVal), { id: 'wrap_f_company', hidden: isSingleBuScope, lockField: 'f_company', lockReason: 'Locked to the company recorded on onboarding' })
        : companyField;
      const empStartVal = pendSalRow ? String(pendSalRow.start_date || pendSalRow.date || today).slice(0, 10) : today;
      const empEndVal = pendSalRow ? String(pendSalRow.end_date || '').slice(0, 10) : '';
      const empStaffVal = pendSalRow ? String(pendSalRow.staff || '') : '';
      const empFatherVal = pendSalRow ? String(pendSalRow.father_name || '') : '';
      const empRoleVal = pendSalRow ? String(pendSalRow.role || '') : '';
      const empPayVal = pendSalRow
        ? (pendSalRow.pay_type || (/Daily/i.test(String(pendSalRow.type || '')) ? 'Daily' : (isContract ? 'Monthly' : 'Daily')))
        : (isContract ? 'Monthly' : 'Daily');
      const empWorkDaysVal = pendSalRow ? String(pendSalRow.working_days || (/Daily/i.test(empPayVal) ? 26 : 30)) : '30';
      const empWorkHoursVal = pendSalRow ? String(pendSalRow.working_hours || 8) : '8';
      const empVacDaysVal = pendSalRow
        ? String(pendSalRow.vacation_days != null ? pendSalRow.vacation_days : 0)
        : '0';
      const empAmtVal = (pendSalRow && Number(pendSalRow.base_salary || pendSalRow.salary_usd || pendSalRow.daily_rate || pendSalRow.amount || 0) > 0)
        ? String(pendSalRow.base_salary || pendSalRow.salary_usd || pendSalRow.daily_rate || pendSalRow.amount)
        : '';
      const empReimbVal = (pendSalRow && Number(pendSalRow.reimbursement || 0) > 0) ? String(pendSalRow.reimbursement) : '';
      const empDedVal = (pendSalRow && Number(pendSalRow.deduction || 0) > 0) ? String(pendSalRow.deduction) : '';
      const empNotesVal = pendSalRow ? String(pendSalRow.notes || '') : '';
      const amtLbl = isContract
        ? `<span id="lbl_emp_amount">${/Daily/i.test(empPayVal) ? 'Daily Rate ($) *' : 'Base Salary ($) *'}</span>`
        : '<span id="lbl_emp_amount">Amount ($) *</span>';
      const amtInputHtml = `<div class="exp-amt-input-wrap" id="empAmtInputWrap">${inp('f_amount', 'number', empAmtVal, `step="0.01" min="0" inputmode="decimal" placeholder="${pendSalRow ? 'Enter final agreed amount...' : '0.00'}"`)}<button type="button" class="exp-switch-priced-btn" id="empSwitchToPricedBtn" data-emp-salary-mode="priced" hidden>${ic('dollar')} Enter ${isContract ? 'Salary' : 'Rate'}</button></div>`;
      const salaryModePillsHtml = pendSalRow ? '' : `<div class="exp-price-mode-bar" id="empSalaryModePills" role="group" aria-label="Salary availability"><button type="button" class="uom-qpill active" data-emp-salary-mode="priced">${isContract ? 'Enter Salary ($)' : 'Enter Rate ($)'}</button><button type="button" class="uom-qpill" data-emp-salary-mode="pending">Salary Pending ($0)</button></div>`;
      const sameNameBoxHtml = pendSalRow ? '' : `
            <div id="empSameNameBox" class="emp-same-name-box" role="group" aria-label="Same name check" hidden>
              <input type="hidden" id="f_same_name_choice" value="">
              <div class="emp-same-name-copy"><span>Someone with this name already has an active contract in this company:</span> <b id="empSameNameWho" data-no-i18n="1"></b> <span class="emp-same-name-meta" id="empSameNameMeta" data-no-i18n="1"></span></div>
              <div class="emp-same-name-ask">
                <span class="emp-same-name-q">Is this the same person?</span>
                <span class="exp-price-mode-bar emp-same-name-pills">
                  <button type="button" class="uom-qpill" data-emp-same-name="same" aria-pressed="false">Same Person</button>
                  <button type="button" class="uom-qpill" data-emp-same-name="different" aria-pressed="false">Different Person</button>
                </span>
              </div>
              <div class="emp-same-name-diff" id="empSameNameDiff" hidden>
                <span>Two people cannot share a name in one company. Add something to the name to tell them apart, such as the father's name.</span>
                <button type="button" class="btn btn-primary" id="empSameNameSuggestBtn"><span>Use Suggested Name</span> <b id="empSameNameSuggest" data-no-i18n="1"></b></button>
              </div>
            </div>`;
      const pendingBannerHtml = pendSalRow
        ? `<div class="exp-complete-pending-banner" id="empCompletePendingBanner"><span>${ic('lock')} Onboarding &amp; schedule fields on <b>${esc(empStaffVal || pendSalRow.name || pendSalRow.id)}</b> (${esc(pendSalRow.name || pendSalRow.id)}) are locked. Enter the final agreed <b>${isContract ? (/Daily/i.test(empPayVal) ? 'Daily Rate ($)' : 'Base Salary ($)') : 'Amount ($)'}</b> below.</span></div>`
        : '';
      if (isContract) {
        return `
          ${adminHeaderHtml}
          ${pendingBannerHtml}
          <input type="hidden" id="f_salary_pending" value="0">
          <div class="form-grid-3">
            ${empCompanyField}
            ${fld('Start Date *', inp('f_date', 'date', empStartVal, pendSalRow ? 'readonly' : ''), pendSalRow ? { id: 'wrap_f_date', lockField: 'f_date', lockReason: 'Locked to the start date recorded on onboarding' } : { id: 'wrap_f_date' })}
            ${fld('End Date', inp('f_enddate', 'date', empEndVal, pendSalRow ? 'readonly' : ''), pendSalRow ? { id: 'wrap_emp_enddate', lockField: 'f_enddate', lockReason: 'Locked to the end date recorded on onboarding' } : { id: 'wrap_emp_enddate' })}
            ${fld('Staff *', inp('f_staff', 'text', empStaffVal, `list="dl_staff" placeholder="Select or type staff..."${pendSalRow ? ' readonly' : ''}`) + dlMeta('dl_staff', staffMetaItems), pendSalRow ? { id: 'wrap_emp_staff', lockField: 'f_staff', lockReason: 'Locked to the onboarded staff member', hintId: 'hint_emp_staff', hint: '' } : { id: 'wrap_emp_staff', hintId: 'hint_emp_staff', hint: '' })}
            ${fld("Father's Name", inp('f_father_name', 'text', empFatherVal, `placeholder="Optional father's name"${pendSalRow ? ' readonly' : ''}`), pendSalRow ? { id: 'wrap_emp_father', lockField: 'f_father_name', lockReason: "Locked to the father's name recorded on onboarding" } : { id: 'wrap_emp_father' })}
            ${fld('Role *', inp('f_role', 'text', empRoleVal, `list="dl_roles" placeholder="Select or type role..."${pendSalRow ? ' readonly' : ''}`) + dlMeta('dl_roles', roleMetaItems), pendSalRow ? { id: 'wrap_emp_role', lockField: 'f_role', lockReason: 'Locked to the role recorded on onboarding' } : { id: 'wrap_emp_role' })}
            ${frozenRoleCatField(resolveRoleCat(empRoleVal))}
            ${fld('Pay Basis *', sel('f_paytype', [['Monthly', 'Monthly'], ['Daily', 'Daily']], empPayVal), pendSalRow ? { id: 'wrap_emp_paytype', lockField: 'f_paytype', lockReason: 'Locked to the pay basis recorded on onboarding' } : { id: 'wrap_emp_paytype' })}
            <div id="empStaffContextStrip" class="att-contract-strip" hidden></div>${sameNameBoxHtml}
            <div id="empEquipSiteBox" class="equip-site-readonly-box" role="region" aria-label="Connected Equipment and Sites Log" hidden></div>
            ${fld(amtLbl, amtInputHtml, { id: 'wrap_emp_amount', hintId: 'hint_emp_salary', hint: '', afterHtml: salaryModePillsHtml })}
            ${fld('Transp. / Reimb. ($/mo)', inp('f_reimb', 'number', empReimbVal, 'step="0.01" min="0" inputmode="decimal" placeholder="0.00"'), { id: 'wrap_emp_reimb' })}
            ${fld('Absent Reimb. Ded. ($/day)', inp('f_ded', 'number', empDedVal, 'step="0.01" min="0" inputmode="decimal" placeholder="0.00"'), { id: 'wrap_emp_ded' })}
            ${(ctx && ctx.STATE && ctx.STATE._canSeeTaxBreakdown && ctx.STATE._canViewPayrollDollars) ? fld('Declared Official Salary ($)', inp('f_declared_salary', 'number', (pendSalRow && pendSalRow.declared_salary_usd != null) ? pendSalRow.declared_salary_usd : '', 'step="0.01" min="0" inputmode="decimal" placeholder="Follows NSSF / base salary"'), { id: 'wrap_emp_declared_salary' }) : ''}
            ${(ctx && ctx.STATE && ctx.STATE._canSeeTaxBreakdown) ? fld('NSSF / Official Books Status', sel('f_official_nssf', [['auto', 'Auto (From Staff NSSF #)'], ['yes', 'Registered (Official Books)'], ['no', 'Not Registered (Operational Only)']], (pendSalRow && pendSalRow.official_nssf === true) ? 'yes' : ((pendSalRow && pendSalRow.official_nssf === false) ? 'no' : 'auto')), { id: 'wrap_emp_official_nssf' }) : ''}
            ${fld('Work Days per Month', inp('f_workdays', 'number', empWorkDaysVal, `step="1" min="1" max="31"${pendSalRow ? ' readonly' : ''}`), pendSalRow ? { id: 'wrap_emp_workdays', lockField: 'f_workdays', lockReason: 'Locked to the contracted schedule recorded on onboarding' } : { id: 'wrap_emp_workdays' })}
            ${fld('Hours per Day', inp('f_workhours', 'number', empWorkHoursVal, `step="0.5" min="1" max="24"${pendSalRow ? ' readonly' : ''}`), pendSalRow ? { id: 'wrap_emp_workhours', lockField: 'f_workhours', lockReason: 'Locked to the contracted daily hours recorded on onboarding' } : { id: 'wrap_emp_workhours' })}
            ${fld('Vacation Days per Year', inp('f_vacdays', 'number', empVacDaysVal, `step="0.5" min="0" max="60"${pendSalRow ? ' readonly' : ''}`), pendSalRow ? { id: 'wrap_emp_vacdays', lockField: 'f_vacdays', lockReason: 'Locked to the annual vacation allowance recorded on onboarding' } : { id: 'wrap_emp_vacdays' })}
            ${fld('Notes', inp('f_notes', 'text', empNotesVal, pendSalRow ? 'placeholder="Optional salary agreement note..."' : ''), { span: true })}
          </div>
          <div class="live-calc" id="empLiveCalc">
            <div><small>Contract</small><b id="calc_emp_prior">Select Staff</b></div>
            <div><small>Pay Basis</small><b id="calc_emp_basis">${esc(empPayVal)}</b></div>
            <div><small>Daily &amp; Hourly</small><b id="calc_emp_rates">-</b></div>
            <div><small>Monthly Package</small><b id="calc_emp_total">$0.00</b></div>
          </div>
        `;
      }
      // Freelance Work records a dated piece of work (freelance_entries) by default. "Ongoing Arrangement" keeps the
      // open-ended freelance row in employments. Editing a row, or pricing a pending one, keeps the kind it already is
      // (owner 2026-11-30: the form used to save only the arrangement, so work done never reached the work ledger).
      const flEditRec = ctx && ctx.STATE && ctx.STATE.editingRecord;
      const flMode = (pendSalRow || (flEditRec && flEditRec.crKey === 'employments'))
        ? 'arrangement'
        : ((flEditRec && flEditRec.crKey === 'freelance_entries')
          ? 'work'
          : ((ctx && ctx.STATE && ctx.STATE.freelanceFormMode === 'arrangement') ? 'arrangement' : 'work'));
      const flModeBarHtml = (pendSalRow || flEditRec)
        ? ''
        : `<div class="exp-price-mode-bar fl-mode-bar" id="flModeBar" role="group" aria-label="Freelance entry type"><button type="button" class="uom-qpill${flMode === 'work' ? ' active' : ''}" data-fl-mode="work" aria-pressed="${flMode === 'work' ? 'true' : 'false'}">Work Done</button><button type="button" class="uom-qpill${flMode === 'arrangement' ? ' active' : ''}" data-fl-mode="arrangement" aria-pressed="${flMode === 'arrangement' ? 'true' : 'false'}">Ongoing Arrangement</button></div>`;
      if (flMode === 'work') {
        return `
        ${adminHeaderHtml}
        ${flModeBarHtml}
        <input type="hidden" id="f_fl_mode" value="work">
        <div class="form-grid-3">
          ${companyField}
          ${fld('Work Date *', inp('f_date', 'date', today, dateAttrs), { id: 'wrap_f_date' })}
          ${fld('Staff *', inp('f_staff', 'text', '', 'list="dl_staff" placeholder="Select or type staff..."') + dlMeta('dl_staff', staffMetaItems), { id: 'wrap_emp_staff', hintId: 'hint_emp_staff', hint: '' })}
          ${fld('Site', inp('f_site', 'text', '', 'list="dl_sites" placeholder="Optional site..."') + dl('dl_sites', siteNames), { id: 'wrap_fl_site' })}
          ${fld('Pay Basis *', sel('f_paytype', [['Daily', 'Daily'], ['Lump Sum', 'Lump Sum']], 'Daily'), { id: 'wrap_emp_paytype' })}
          ${fld('Days Worked', inp('f_fl_days', 'number', '1', 'step="0.5" min="0.5" inputmode="decimal"'), { id: 'wrap_fl_days' })}
          ${fld('<span id="lbl_emp_amount">Day Rate ($) *</span>', inp('f_amount', 'number', '', 'step="0.01" min="0" inputmode="decimal" placeholder="0.00"'), { id: 'wrap_emp_amount' })}
          ${fld('Notes', inp('f_notes', 'text', '', 'placeholder="What was done..."'), { span: true })}
        </div>
        <div class="live-calc" id="empLiveCalc">
          <div><small>Pay Basis</small><b id="calc_emp_basis">Daily</b></div>
          <div><small>Days</small><b id="calc_fl_days">1</b></div>
          <div><small>Total</small><b id="calc_emp_total">$0.00</b></div>
        </div>
      `;
      }
      return `
        ${adminHeaderHtml}
        ${pendingBannerHtml}
        ${flModeBarHtml}
        <input type="hidden" id="f_fl_mode" value="arrangement">
        <input type="hidden" id="f_salary_pending" value="0">
        <div class="form-grid-3">
          ${empCompanyField}
          ${fld('Work Date *', inp('f_date', 'date', empStartVal, pendSalRow ? 'readonly' : ''), pendSalRow ? { id: 'wrap_f_date', lockField: 'f_date', lockReason: 'Locked to the work date recorded on onboarding' } : { id: 'wrap_f_date' })}
          ${fld('Staff *', inp('f_staff', 'text', empStaffVal, `list="dl_staff" placeholder="Select or type staff..."${pendSalRow ? ' readonly' : ''}`) + dlMeta('dl_staff', staffMetaItems), pendSalRow ? { id: 'wrap_emp_staff', lockField: 'f_staff', lockReason: 'Locked to the onboarded worker', hintId: 'hint_emp_staff', hint: '' } : { id: 'wrap_emp_staff', hintId: 'hint_emp_staff', hint: '' })}
          ${fld("Father's Name", inp('f_father_name', 'text', empFatherVal, `placeholder="Optional father's name"${pendSalRow ? ' readonly' : ''}`), pendSalRow ? { id: 'wrap_emp_father', lockField: 'f_father_name', lockReason: "Locked to the father's name recorded on onboarding" } : { id: 'wrap_emp_father' })}
          <div id="empStaffContextStrip" class="att-contract-strip" hidden></div>${sameNameBoxHtml}
          <div id="empEquipSiteBox" class="equip-site-readonly-box" role="region" aria-label="Connected Equipment and Sites Log" hidden></div>
          ${fld('Role *', inp('f_role', 'text', empRoleVal, `list="dl_roles" placeholder="Select or type role..."${pendSalRow ? ' readonly' : ''}`) + dlMeta('dl_roles', roleMetaItems), pendSalRow ? { id: 'wrap_emp_role', lockField: 'f_role', lockReason: 'Locked to the role recorded on onboarding' } : { id: 'wrap_emp_role' })}
          ${frozenRoleCatField(resolveRoleCat(empRoleVal))}
          ${fld('Pay Basis *', sel('f_paytype', [['Daily', 'Daily'], ['Lump Sum', 'Lump Sum']], empPayVal), pendSalRow ? { id: 'wrap_emp_paytype', lockField: 'f_paytype', lockReason: 'Locked to the pay basis recorded on onboarding' } : { id: 'wrap_emp_paytype' })}
          ${fld(amtLbl, amtInputHtml, { id: 'wrap_emp_amount', hintId: 'hint_emp_salary', hint: '', afterHtml: salaryModePillsHtml })}
          ${fld('Notes', inp('f_notes', 'text', empNotesVal, pendSalRow ? 'placeholder="Optional rate agreement note..."' : ''), { span: true })}
        </div>
        <div class="live-calc" id="empLiveCalc">
          <div><small>Status</small><b id="calc_emp_prior">Select Staff</b></div>
          <div><small>Pay Basis</small><b id="calc_emp_basis">${esc(empPayVal)}</b></div>
          <div><small>Daily &amp; Hourly</small><b id="calc_emp_rates">-</b></div>
          <div><small>Amount</small><b id="calc_emp_total">$0.00</b></div>
        </div>
      `;
    }

    if (fType === 'logistics') {
      return `
        ${adminHeaderHtml}
        <div class="form-grid-3 att-compact-grid log-compact-grid">
          <input type="hidden" id="f_log_mode" value="range">
          <div class="att-preset-bar log-mode-bar" id="logModeDeck" role="tablist" aria-label="Site Transport Mode">
            <span class="att-preset-lbl">Posting:</span>
            <button type="button" class="att-preset-pill active" data-log-mode="range">Date Range / Schedule</button>
            <button type="button" class="att-preset-pill" data-log-mode="single">Single Day on Site</button>
            <span class="log-mode-sep" aria-hidden="true"></span>
            <button type="button" class="att-preset-pill log-win-pill" data-log-win="week">This Week</button>
            <button type="button" class="att-preset-pill log-win-pill" data-log-win="month">This Month</button>
            <button type="button" class="att-preset-pill log-win-pill" data-log-win="open">Open-Ended</button>
          </div>
          ${companyField}
          ${fld('Start Date *', inp('f_date', 'date', today), { id: 'wrap_log_start', hintId: 'hint_log_dates', hint: '' })}
          ${fld('End Date (Blank = Open)', inp('f_enddate', 'date', today), { id: 'wrap_log_end' })}
          ${fld('Staff *', inp('f_staff', 'text', '', 'list="dl_staff" placeholder="Select or type staff..."') + dlMeta('dl_staff', staffMetaItems), { id: 'wrap_log_staff', hintId: 'hint_log_staff', hint: '' })}
          ${fld('Site *', inp('f_site', 'text', '', 'list="dl_sites" placeholder="Select or type site..."') + dl('dl_sites', siteNames), { id: 'wrap_log_site' })}
          ${fld('Equipment', inp('f_truck', 'text', '', 'list="dl_equip" placeholder="Optional excavator, loader, truck..."') + dl('dl_equip', equipNames), { id: 'wrap_log_equip' })}
          <div id="logStaffContextStrip" class="att-contract-strip" hidden></div>
          ${fld('Daily USD ($ / day)', inp('f_usd', 'number', '', 'step="0.50" min="0" placeholder="0.00"'))}
          ${fld('Daily LBP (L.L. / day)', inp('f_lbp', 'number', '', 'step="50000" min="0" placeholder="e.g. 500000"'))}
          ${fld(`Daily Rate USD (${fmtFxRateLbl(getActiveFxRate())} LL/$) *`, inp('f_amount', 'number', '', 'step="0.01" readonly class="pa-locked-input"'), { id: 'wrap_f_amount', lockField: 'f_amount', lockReason: `Locked to Dual-Currency FX formula (USD + LBP ÷ ${fmtFxRateLbl(getActiveFxRate())} LL/$)` })}
          <div class="form-field check-field log-dow-field span-2" id="logDowBar" role="group" aria-label="Scheduled Working Days">
            <div class="log-dow-lbl-row">
              <span class="pa-fld-lbl">Scheduled Days *</span>
              <span class="log-dow-presets">
                <button type="button" class="log-dow-preset is-active" data-log-dow-preset="mon_sat">Mon–Sat</button>
                <button type="button" class="log-dow-preset" data-log-dow-preset="mon_fri">Mon–Fri</button>
                <button type="button" class="log-dow-preset" data-log-dow-preset="all_7">7d</button>
              </span>
            </div>
            <div class="log-dow-pills">
              ${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d, i) => `
                <label class="log-dow-pill${i < 6 ? ' is-on' : ''}${i === 6 ? ' is-sun' : ''}">
                  <input type="checkbox" id="f_day_${d.toLowerCase()}" ${i < 6 ? 'checked' : ''}>
                  <span class="log-dow-dot" aria-hidden="true"></span>
                  <span class="log-dow-txt">${d}</span>
                </label>`).join('')}
            </div>
          </div>
          ${fld('Notes', inp('f_notes', 'text', '', 'placeholder="Optional site task or note..."'), { id: 'wrap_log_notes' })}
        </div>
        <div class="live-calc att-live-calc-compact" id="logLiveCalc">
          <div><small id="lbl_log_days">Scheduled Window</small><b id="calc_log_days">1 day</b></div>
          <div><small>Transport / Day</small><b id="calc_log_daily">$0.00 / day</b></div>
          <div><small>Work Proof in Window</small><b id="calc_log_month">Select Staff</b></div>
          <div><small id="lbl_log_total">Max Window (Tallied)</small><b id="calc_log_total">$0.00</b></div>
        </div>
      `;
    }

    if (fType === 'triprate') {
      const otRegNames = uniqSorted(['Beirut', 'Sibline', 'Dekwaneh', 'Jnoub', 'Excluded'].concat((rec.overtime_rates || []).map(o => o && o.region)).concat(regNames), fIdx && fIdx.region);
      return `
        <div class="form-grid-3">
          ${companyField}
          ${fld('Start Date *', inp('f_date', 'date', today))}
          ${fld('End Date', inp('f_enddate', 'date', ''), { id: 'wrap_ot_enddate' })}
          ${fld('Region *', inp('f_region', 'text', '', 'list="dl_ot_regions" placeholder="e.g. Beirut, Sibline, Excluded..."') + dl('dl_ot_regions', otRegNames), { id: 'wrap_ot_region', hintId: 'hint_ot_region', hint: '' })}
          ${fld('Site (Optional)', inp('f_site', 'text', '', 'list="dl_sites" placeholder="Auto-fills Region from site..."') + dl('dl_sites', siteNames), { id: 'wrap_ot_site' })}
          ${fld('Rate / Trip ($) *', inp('f_amount', 'number', '10.00', 'step="0.50" min="0"'))}
          <div id="otRateContextStrip" class="att-contract-strip" hidden></div>
          ${fld('Rate Name', inp('f_name', 'text', '', 'placeholder="Auto-generated if left blank..."'))}
          ${fld('Equipment Category', sel('f_category', [['Truck', 'Dump Truck'], ['Mixer', 'Mixer'], ['All', 'All Fleet Units']], 'Truck'))}
          ${fld('Notes', inp('f_notes', 'text', ''))}
        </div>
      `;
    }

    if (fType === 'external') {
      const isExtdMode = Boolean(ctx && ctx.STATE && ctx.STATE.modalGroupOverride === 'extended');
      const baseParties = isExtdMode
        ? ((window.MFG_NAMEBOOK && typeof window.MFG_NAMEBOOK.list === 'function') ? window.MFG_NAMEBOOK.list('extended_parties') : []).concat(['Blanca', 'Palms', 'WTC', 'BBConstruction', 'Lions Transport', 'La Una', 'Voile', 'Bdeir Holding'])
        : ((window.MFG_NAMEBOOK && typeof window.MFG_NAMEBOOK.list === 'function') ? window.MFG_NAMEBOOK.list('extended_parties') : []).concat(['WTC', 'BBConstruction', 'Lions Transport', 'La Una', 'Blanca', 'Palms', 'Voile', 'Bdeir Holding']);
      let cpFreqMap = fIdx && fIdx.counterparty;
      if (isExtdMode) {
        cpFreqMap = new Map();
        ((rec.external_movements || []).filter(x => /^extended$/i.test(String(x.kind || '')))).forEach(x => {
          const k = String(x.counterparty || x.name || '').trim().toLowerCase();
          if (k) cpFreqMap.set(k, (cpFreqMap.get(k) || 0) + 1);
        });
      }
      const externalPartyNames = uniqSorted(baseParties.concat((rec.external_movements || []).filter(x => !isExtdMode || /^extended$/i.test(String(x.kind || ''))).map(x => x.counterparty || x.name)), cpFreqMap);
      const showExtKindField = isExtdMode || /^bdeir\s*holding$/i.test(String(company || '').trim());
      const editOrigExt = ctx && ctx.STATE && ctx.STATE.editingRecord && ctx.STATE.editingRecord.orig;
      const isCfgEdit = Boolean(editOrigExt && /^config$/i.test(String(editOrigExt.flow || editOrigExt.direction || editOrigExt.method || '').trim()));
      const dirOpts = isExtdMode
        ? [['Outflow', 'Took / Received from Holding (Owes +)'], ['Inflow', 'Gave / Paid In to Holding (Owes -)'], ...(isCfgEdit ? [['Config', 'Opening Balance (Config)']] : [])]
        : [['Inflow', 'Cash Inflow (Received)'], ['Outflow', 'Cash Outflow (Paid)'], ...(isCfgEdit ? [['Config', 'Opening Balance (Config)']] : [])];
      return `
        ${adminHeaderHtml}
        <div class="form-grid-3">
          ${companyField}
          ${lockedDateField('Transaction Date *')}
          ${collapsibleRepDateField()}
          ${fld('Counterparty *', inp('f_counterparty', 'text', '', 'list="dl_ext_parties" placeholder="Select or type stakeholder or entity..."') + dl('dl_ext_parties', externalPartyNames), { id: 'wrap_tr_cp', hintId: 'hint_tr_cp', hint: '' })}
          <div id="trLiveContextStrip" class="att-contract-strip" hidden></div>
          ${fld('Cash Direction *', sel('f_direction', dirOpts, isCfgEdit ? 'Config' : (isExtdMode ? 'Outflow' : 'Inflow')), { id: 'wrap_tr_dir' })}
          ${fld('Entry Kind *', sel('f_ext_kind', [['External', 'External (Partner / Sister Co.)'], ['Extended', 'Extended (Stakeholder Ledger)']], isExtdMode ? 'Extended' : 'External'), { id: 'wrap_ext_kind', hidden: !showExtKindField })}
          ${fld('USD Amount ($)', inp('f_usd', 'number', '', isCfgEdit ? 'step="0.01"' : 'step="0.01" min="0"'), { id: 'wrap_tr_usd', hintId: 'hint_tr_usd', hint: '' })}
          ${fld('LBP Amount (L.L.)', inp('f_lbp', 'number', '', isCfgEdit ? 'step="1000"' : 'step="1000" min="0"'), { id: 'wrap_tr_lbp' })}
          ${fld(`Total USD Value (${fmtFxRateLbl(getActiveFxRate())} LL/$) *`, inp('f_amount', 'number', '', 'step="0.01" readonly class="pa-locked-input"'), { id: 'wrap_f_amount', lockField: 'f_amount', lockReason: `Locked to Dual-Currency FX formula (USD + LBP ÷ ${fmtFxRateLbl(getActiveFxRate())} LL/$)` })}
          ${(typeof window !== 'undefined' && typeof window.nearCopyAmtJumpHtml === 'function') ? window.nearCopyAmtJumpHtml() : ''}
          ${fld('Reference', inp('f_reference', 'text', ''))}
          ${(helpers && typeof helpers.renderBookScopeFieldHtml === 'function') ? helpers.renderBookScopeFieldHtml({ isMfg: isMfgInd }) : (ctx && ctx.STATE && ctx.STATE._canSeeTaxBreakdown ? fld('Book Scope', sel('f_book_scope', [['auto', 'Auto (Follow Counterparty & VAT Rule)'], ['official', 'Official Books'], ['operational', 'Operational Only']], 'auto'), { id: 'wrap_f_book_scope' }) : '')}
          ${fld('Notes', inp('f_notes', 'text', ''), { span: true })}
          <div class="form-field check-field span-3 near-copy-field" id="wrap_nearcopyok" hidden><input type="checkbox" id="f_nearcopyok"><label for="f_nearcopyok">Post anyway: this is a different entry from the one below</label><span class="hint warn" id="hint_nearcopy"></span></div>
        </div>
        <div class="live-calc" id="trLiveCalc">
          <div><small id="lbl_tr_c1">Prior Net Position</small><b id="calc_tr_c1">—</b></div>
          <div><small id="lbl_tr_c2">Inflow Now</small><b id="calc_tr_c2">$0.00</b></div>
          <div><small id="lbl_tr_c3">Net Position After</small><b id="calc_tr_c3">—</b></div>
          <div><small id="lbl_tr_c4">Treasury Leg</small><b id="calc_tr_c4">${isExtdMode ? 'Extended Inflow' : 'External Inflow'}</b></div>
        </div>
      `;
    }

    if (fType === 'treasury') {
      const loanBorrowerNames = uniqSorted((rec.loans || []).map(l => l.counterparty || l.lender || l.name).concat((rec.loan_settlements || []).map(s => s.counterparty || s.loan)).concat(staffNames), fIdx && fIdx.counterparty);
      const initSubgridHtml = renderOpenLoansSubgrid(ctx, company, '', 'loan', 'Company lends', 0, '', 'all', '');
      return `
        ${adminHeaderHtml}
        <div class="form-grid-3">
          <div class="loan-cockpit-deck" id="loanModeBar" style="grid-column:1 / -1">
            <div class="loan-mode-switcher" id="loanActionPills" role="tablist">
              <button type="button" class="loan-action-card active" data-loan-action="loan" aria-selected="true">
                <span class="loan-card-icon is-open" aria-hidden="true">+</span>
                <span class="loan-card-copy">
                  <span class="loan-card-title-row">
                    <strong class="loan-card-title">Open New Loan</strong>
                  </span>
                  <span class="loan-card-sub">Record a new loan given or borrowed</span>
                </span>
              </button>
              <button type="button" class="loan-action-card" data-loan-action="loan_settlement" aria-selected="false">
                <span class="loan-card-icon is-settle" aria-hidden="true">✓</span>
                <span class="loan-card-copy">
                  <span class="loan-card-title-row">
                    <strong class="loan-card-title">Settle Open Loan</strong>
                    <span class="loan-card-pill" id="loanSettleOpenCountBadge">Open Loans</span>
                  </span>
                  <span class="loan-card-sub">Pick an existing open loan to collect or pay back</span>
                </span>
              </button>
            </div>
            <div class="loan-new-side-deck" id="loanNewSideDeck">
              <div class="loan-side-section-lbl">Which type of new loan are you recording?</div>
              <div class="loan-side-grid" id="loanSidePills" role="tablist">
                <button type="button" class="loan-side-card active" data-loan-side="Company lends" aria-selected="true">
                  <div class="loan-side-top">
                    <strong class="loan-card-title">We Lend Money</strong>
                    <span class="loan-flow-pill is-out" id="loanSideFlowLends">Cash Out (-$)</span>
                  </div>
                  <div class="loan-card-sub" id="loanSideSubLends">Company gives a loan or advance to a Borrower (They owe us)</div>
                </button>
                <button type="button" class="loan-side-card" data-loan-side="Company borrows" aria-selected="false">
                  <div class="loan-side-top">
                    <strong class="loan-card-title">We Borrow Money</strong>
                    <span class="loan-flow-pill is-in" id="loanSideFlowBorrows">Cash In (+$)</span>
                  </div>
                  <div class="loan-card-sub" id="loanSideSubBorrows">Company receives a loan from a Lender (We owe them)</div>
                </button>
              </div>
            </div>
          </div>
          <select id="f_trtype" data-native-select="1" hidden>
            <option value="loan" selected>Open New Loan</option>
            <option value="loan_settlement">Close / Settle Open Loan</option>
          </select>
          <select id="f_loan_side" data-native-select="1" hidden>
            <option value="Company lends" selected>Company Lends (We Lend)</option>
            <option value="Company borrows">Company Borrows (We Borrow)</option>
          </select>
          <input type="hidden" id="f_direction" value="Outflow">
          <input type="hidden" id="f_target_loan" value="">
          <div id="paLoanSubgridWrap" hidden style="grid-column:1 / -1">${initSubgridHtml}</div>
          <div id="selectedLoanSettleCard" class="loan-settle-workbench" hidden style="grid-column:1 / -1"></div>
          <div id="trLiveContextStrip" class="att-contract-strip" hidden style="grid-column:1 / -1"></div>
          ${companyField}
          ${lockedDateField('Transaction Date *')}
          ${collapsibleRepDateField()}
          ${fld('<span id="lbl_tr_cp">Borrower (Receiving Loan) *</span>', inp('f_counterparty', 'text', '', 'list="dl_loan_parties" placeholder="Select or type borrower receiving the loan..."') + dl('dl_loan_parties', loanBorrowerNames), { id: 'wrap_tr_cp', hintId: 'hint_tr_cp', hint: '' })}
          ${fld('USD Amount ($)', inp('f_usd', 'number', '', 'step="0.01" min="0" placeholder="0.00"'), { id: 'wrap_tr_usd', hintId: 'hint_tr_usd', hint: '', afterHtml: '<div class="loan-usd-quick-bar" id="loanUsdQuickBar"></div>' })}
          ${fld('LBP Amount (L.L.)', inp('f_lbp', 'number', '', 'step="1000" min="0" placeholder="0"'), { id: 'wrap_tr_lbp' })}
          ${fld(`Total USD Value (${fmtFxRateLbl(getActiveFxRate())} LL/$) *`, inp('f_amount', 'number', '', 'step="0.01" readonly class="pa-locked-input"'), { id: 'wrap_f_amount', lockField: 'f_amount', lockReason: `Locked to Dual-Currency FX formula (USD + LBP ÷ ${fmtFxRateLbl(getActiveFxRate())} LL/$)` })}
          ${fld('Reference', inp('f_reference', 'text', '', 'placeholder="Optional voucher or loan ref..."'))}
          ${(ctx && ctx.STATE && ctx.STATE._canSeeTaxBreakdown) ? '<div class="form-field check-field" id="wrap_f_official_facility"><input type="checkbox" id="f_official_facility"><label for="f_official_facility">Official / Bank Facility (Include in Official Books · CoA 164)</label></div>' : ''}
          ${fld('Notes', inp('f_notes', 'text', '', 'placeholder="Optional settlement or loan remarks..."'), { span: true })}
        </div>
        <div class="live-calc" id="trLiveCalc">
          <div><small id="lbl_tr_c1">Open Loan Before</small><b id="calc_tr_c1">—</b></div>
          <div><small id="lbl_tr_c2">Loan Given Now</small><b id="calc_tr_c2">$0.00</b></div>
          <div><small id="lbl_tr_c3">Loan Balance After</small><b id="calc_tr_c3">—</b></div>
          <div><small id="lbl_tr_c4">Treasury Leg</small><b id="calc_tr_c4">Company Lends (Outflow)</b></div>
        </div>
      `;
    }

    if (fType === 'grouptransfer') {
      const gt = (helpers && typeof helpers.groupTransferOptions === 'function')
        ? helpers.groupTransferOptions()
        : { senders: comps, buyers: [], items: [], methods: ['Cash', 'Credit'], categories: [], subcategories: [] };
      const senders = (gt.senders && gt.senders.length) ? gt.senders : comps;
      const fromCo = senders.includes(company) ? company : (senders[0] || company);
      const methodLabel = { Cash: 'Cash (Paid Now)', Credit: 'On Account (Settle Later)' };
      const methodOpts = (gt.methods && gt.methods.length ? gt.methods : ['Cash', 'Credit']).map(m => [m, methodLabel[m] || m]);
      return `
        ${adminHeaderHtml}
        <div class="form-grid-3">
          ${fld('From Company *', sel('f_company', senders, fromCo), { id: 'wrap_f_company', hidden: isSingleBuScope && senders.includes(company) })}
          ${lockedDateField('Transaction Date *')}
          ${collapsibleRepDateField()}
          ${fld('To Company *', sel('f_gt_to', [['', 'Select receiving company...']].concat((gt.buyers || []).map(b => [b.name, b.name])), ''), { id: 'wrap_gt_to', hintId: 'hint_gt_to', hint: '' })}
          ${fld('What Is Passed On *', inp('f_product', 'text', '', 'list="dl_gt_items" placeholder="Diesel, oil or the cost passed on..."') + dlMeta('dl_gt_items', (gt.items || []).map(i => [i.name, i.meta || ''])), { id: 'wrap_gt_item', hintId: 'hint_gt_item', hint: '' })}
          ${fld('Quantity', inp('f_qty', 'number', '', 'step="0.01" min="0" placeholder="Litres or pieces (optional)"'), { id: 'wrap_gt_qty' })}
          ${fld('Amount (USD) *', inp('f_amount', 'number', '', 'step="0.01" min="0" placeholder="0.00"'), { id: 'wrap_gt_amount', hintId: 'hint_gt_amount', hint: '' })}
          ${fld('Settlement *', sel('f_method', methodOpts, methodOpts[0][0]), { id: 'wrap_gt_method' })}
          ${fld('Reference', inp('f_reference', 'text', '', 'placeholder="Tanker ticket or invoice number"'), { id: 'wrap_gt_ref' })}
          ${fld('Receiver Expense Category *', inp('f_category', 'text', '', 'list="dl_gt_categories" placeholder="Select category..."') + dl('dl_gt_categories', gt.categories || []), { id: 'wrap_gt_category', hidden: true })}
          ${fld('Receiver Expense Subcategory *', inp('f_subcategory', 'text', '', 'list="dl_gt_subcats" placeholder="Select subcategory..."') + dl('dl_gt_subcats', gt.subcategories || []), { id: 'wrap_gt_subcategory', hidden: true })}
          ${fld('Notes', inp('f_notes', 'text', '', 'placeholder="Optional remark"'), { span: true })}
          <div id="gtLiveContextStrip" class="att-contract-strip" hidden style="grid-column:1 / -1"></div>
        </div>
        <div class="live-calc" id="gtLiveCalc">
          <div><small>Sender Sales</small><b id="calc_gt_sales">No Change</b></div>
          <div><small>Sender Expenses</small><b id="calc_gt_sender">$0.00</b></div>
          <div><small>Receiver Expenses</small><b id="calc_gt_receiver">$0.00</b></div>
          <div><small>Group Expenses</small><b id="calc_gt_group">$0.00</b></div>
        </div>
      `;
    }

    if (fType === 'conversion') {
      const initFx = getActiveFxRate(today);
      const freqPresets = (helpers && typeof helpers.getFrequentFxConversionPresets === 'function')
        ? helpers.getFrequentFxConversionPresets(company, 'USD to LBP', 5)
        : ((typeof window !== 'undefined' && typeof window.__mfgGetFrequentFxConversionPresets === 'function')
            ? window.__mfgGetFrequentFxConversionPresets(company, 'USD to LBP', 5)
            : [{ amount: 2, label: '$2', count: 0, freqRank: 4 }, { amount: 5, label: '$5', count: 0, freqRank: 2 }, { amount: 10, label: '$10', count: 0, freqRank: 3 }, { amount: 20, label: '$20', count: 0, freqRank: 1 }, { amount: 100, label: '$100', count: 0, freqRank: 5 }]);
      const quickBtnsHtml = freqPresets.map(p => `<button type="button" class="att-preset-pill" data-conv-usd-preset="${esc(p.amount)}" data-conv-freq="${esc(p.count || 0)}" data-conv-freq-rank="${esc(p.freqRank || 0)}">${esc(p.label)}</button>`).join('');
      return `
        ${adminHeaderHtml}
        <div class="form-grid-3">
          ${companyField}
          ${lockedDateField('Transaction Date *')}
          ${collapsibleRepDateField()}
          ${fld('Conversion Direction *', sel('f_conv_dir', [
            ['USD to LBP', 'USD → LBP (USD Decreases · LBP Increases)'],
            ['LBP to USD', 'LBP → USD (LBP Decreases · USD Increases)']
          ], 'USD to LBP'), { id: 'wrap_conv_dir', hintId: 'hint_conv_dir', hint: '' })}
          ${fld('USD Decreased ($) *', inp('f_usd', 'number', '', 'step="0.01" min="0" placeholder="Enter USD or pick frequent amount..."'), {
            id: 'wrap_tr_usd',
            hintId: 'hint_tr_usd',
            hint: '',
            afterHtml: `<div class="conv-quick-bar" id="convUsdQuickBar">${quickBtnsHtml}</div>`
          })}
          ${fld('LBP Increased (LL) *', inp('f_lbp', 'number', '', 'step="1000" min="0" placeholder="Auto-calculates from USD × Rate..."'), {
            id: 'wrap_tr_lbp',
            hintId: 'hint_tr_lbp',
            hint: ''
          })}
          ${fld('Exchange Rate (LL / $)', inp('f_fxrate', 'number', String(initFx), 'step="10" min="1"'), {
            id: 'wrap_conv_rate',
            lockField: 'f_fxrate',
            lockReason: `FX Rate Corridor Guard (System Rate ${fmtFxRateLbl(initFx)} LL/$: >5% warning, >10% locked for Supervisor, >50% frozen)`,
            hintId: 'hint_conv_rate',
            hint: ''
          })}
          ${fld('Reference', inp('f_reference', 'text', ''))}
          ${fld('Notes', inp('f_notes', 'text', ''), { span2: true })}
          <div id="convLiveCorridorStrip" class="att-contract-strip span-3" style="grid-column:1 / -1"></div>
        </div>
        <div class="live-calc" id="trLiveCalc">
          <div><small id="lbl_tr_c1">USD Drawer Delta</small><b id="calc_tr_c1">-$0.00</b></div>
          <div><small id="lbl_tr_c2">LBP Drawer Delta</small><b id="calc_tr_c2">+0 LL</b></div>
          <div><small id="lbl_tr_c3">Effective FX Rate</small><b id="calc_tr_c3">${fmtFxRateLbl(initFx)} LL / $</b></div>
          <div><small id="lbl_tr_c4">Conversion Leg</small><b id="calc_tr_c4">USD to LBP</b></div>
        </div>
      `;
    }

    if (fType === 'recurringexpense') {
      const expCats = uniqSorted(
        (rec.expense_categories || []).map(c => c && c.name)
          .concat((rec.expenses || []).map(e => e && e.category))
          .concat((rec.recurring_expenses || []).map(r => r && r.category)),
        fIdx && fIdx.category
      );
      const expSubcats = uniqSorted(
        (rec.expense_subcategories || []).map(s => s && s.name)
          .concat((rec.expenses || []).map(e => e && e.subcategory))
          .concat((rec.recurring_expenses || []).map(r => r && r.subcategory)),
        fIdx && fIdx.subcategory
      );
      const purposeHints = uniqSorted(
        (rec.recurring_expenses || []).map(r => r && r.item)
          .concat(['Rent', 'Internet', 'Telephone', 'Security', 'Tips', 'Retainer', 'Subscription', 'Lease', 'Insurance']),
        fIdx && fIdx.forCol ? fIdx.forCol('item') : undefined
      );
      return `
        ${adminHeaderHtml}
        <div class="form-grid-3">
          ${companyField}
          ${fld('Start Date *', inp('f_date', 'date', today), { id: 'wrap_recur_start', hintId: 'hint_recur_dates', hint: '' })}
          ${fld('End Date (Blank = Open)', inp('f_enddate', 'date', ''), { id: 'wrap_recur_end' })}
          ${fld('Supplier *', inp('f_supplier', 'text', '', 'list="dl_suppliers" placeholder="Select or type supplier..."') + dl('dl_suppliers', supNames), { id: 'wrap_f_supplier', hintId: 'hint_supplier', hint: '' })}
          ${fld('Category *', inp('f_category', 'text', '', 'list="dl_categories" placeholder="Select or type category..."') + dl('dl_categories', expCats), { id: 'wrap_f_category' })}
          ${fld('Subcategory', inp('f_subcategory', 'text', '', 'list="dl_subcats" placeholder="Select or type subcategory..."') + dl('dl_subcats', expSubcats), { id: 'wrap_f_subcategory', hintId: 'hint_subcat', hint: '' })}
          <div id="recurContextStrip" class="att-contract-strip" hidden></div>
          ${fld('Recurring Item *', inp('f_item_purpose', 'text', '', 'list="dl_recur_purposes" placeholder="e.g. Rent, Internet, Security, Tips, Telephone..."') + dl('dl_recur_purposes', purposeHints), { id: 'wrap_f_item_purpose' })}
          ${fld('Billing Cycle *', sel('f_frequency', [['Monthly', 'Monthly'], ['Quarterly', 'Quarterly'], ['Annual', 'Annual'], ['Weekly', 'Weekly']], 'Monthly'), { id: 'wrap_f_frequency' })}
          ${fld('Equipment (Optional)', inp('f_truck', 'text', '', `list="dl_equip" placeholder="${isFleetInd ? 'None (Plant / General Overhead)' : 'Optional'}"`) + dl('dl_equip', equipNames), { id: 'wrap_f_truck', hidden: !isFleetInd })}
          ${fld('USD Amount ($ / cycle)', inp('f_usd', 'number', '', 'step="0.01" min="0" placeholder="0.00"'), { id: 'wrap_recur_usd' })}
          ${fld('LBP Amount (L.L. / cycle)', inp('f_lbp', 'number', '', 'step="1000" min="0" placeholder="0"'), { id: 'wrap_recur_lbp' })}
          ${fld(`Cycle Rate USD (${fmtFxRateLbl(getActiveFxRate())} LL/$) *`, inp('f_amount', 'number', '', 'step="0.01" readonly class="pa-locked-input"'), { id: 'wrap_f_amount', lockField: 'f_amount', lockReason: `Locked to Dual-Currency FX formula (USD + LBP / ${fmtFxRateLbl(getActiveFxRate())} LL/$)` })}
          ${fld('Notes', inp('f_notes', 'text', '', 'placeholder="Optional contract reference, landlord, or billing note..."'), { span: true })}
        </div>
        <div class="live-calc" id="recurLiveCalc">
          <div><small>Cycle Rate</small><b id="calc_recur_rate">$0.00 / mo</b></div>
          <div><small>Schedule Status</small><b id="calc_recur_status">In Force · Open</b></div>
          <div><small>Elapsed Cycles</small><b id="calc_recur_cycles">1 cycle</b></div>
          <div><small>Total Accrued</small><b id="calc_recur_accrued">$0.00</b></div>
        </div>
      `;
    }

    if (fType === 'malfunction') {
      const malfMetaItems = (helpers && typeof helpers.malfunctionItemMeta === 'function')
        ? helpers.malfunctionItemMeta(company, 'all')
        : [['Diesel', 'L · Bulk Plant Tank'], ['Oil 68', 'L · Hydraulic Oil'], ['Oil 15W40', 'L · Engine Oil'], ['Grease', 'kg · Chassis & Pins'], ['Oil 90', 'L · Gear Oil'], ['Petrol / Gasoline', 'L · Vehicles']];
      const malfQuickItems = (helpers && typeof helpers.getMalfunctionQuickItems === 'function')
        ? helpers.getMalfunctionQuickItems(company, 'all', 6)
        : [['Diesel', 'L'], ['Oil 68', 'L'], ['Oil 15W40', 'L'], ['Grease', 'kg'], ['Oil 90', 'L'], ['Petrol / Gasoline', 'L']];
      return `
        ${adminHeaderHtml}
        <div class="form-grid-3">
          ${secHdr('1. Item, Dates & Discrepancy Classification')}
          <div class="malf-scope-box" id="wrap_malf_scope">
            <div class="malf-scope-row">
              <span class="malf-scope-lbl">Domain</span>
              <div class="malf-cat-pills" id="malfCategoryBar" role="tablist" aria-label="Malfunction domain">
                <button type="button" class="uom-qpill active" data-malf-cat="all">All Items</button>
                <button type="button" class="uom-qpill" data-malf-cat="fuel">${ic('fuel')} Fuel &amp; Diesel</button>
                <button type="button" class="uom-qpill" data-malf-cat="lubricants">${ic('droplet')} Lubricants &amp; Grease</button>
                <button type="button" class="uom-qpill" data-malf-cat="warehouse">${ic('warehouse')} Spare Parts &amp; Warehouse</button>
                <button type="button" class="uom-qpill" data-malf-cat="materials">${ic('raw')} Materials &amp; Aggregates</button>
              </div>
            </div>
            <div class="malf-scope-row" id="malfQuickRow">
              <span class="malf-scope-lbl">Frequent</span>
              <div class="malf-quick-pills" id="malfQuickItemsBar">
                ${malfQuickItems.map(([nm, u], idx) => `<button type="button" class="malf-quick-chip ${idx === 0 ? 'active' : ''}" data-malf-quick-item="${esc(nm)}">${esc(nm)} <small>${esc(u)}</small></button>`).join('')}
              </div>
            </div>
          </div>
          ${companyField}
          ${lockedDateField('Transaction Date *')}
          ${collapsibleRepDateField()}
          ${fld('Material or Item *', inp('f_malf_item', 'text', 'Diesel', 'list="dl_malf_items" placeholder="Select fuel, lubricant, grease, part, or aggregate..."') + dlMeta('dl_malf_items', malfMetaItems), { id: 'wrap_malf_item', hintId: 'hint_malf_item', hint: 'Fuel & Diesel · Bulk Plant Tank (L)' })}
          ${fld('Discrepancy Type *', sel('f_disctype', [
            ['Malfunction', 'Malfunction (Meter / Physical Variance)'],
            ['Leakage / Spill', 'Leakage / Spill (Hose, Seal or Drum Loss)'],
            ['Configuration', 'Configuration (Dip / Count Calibration)'],
            ['Damaged / Expired', 'Damaged / Expired / Spoiled Stock'],
            ['Wash', 'Wash (Equipment Cleaning)'],
            ['Ghassanieh', 'Ghassanieh (House / Generator Supply)']
          ], 'Malfunction'), { id: 'wrap_malf_type' })}
          ${fld('<span id="lbl_malf_qty">Quantity (Litres L) *</span>', inp('f_qty', 'number', '', 'step="0.05" placeholder="e.g. 50 or -50"'), { id: 'wrap_malf_qty', hintId: 'hint_malf_qty', hint: '+ deducts from tank (used / shortage) · − adds to tank (surplus)' })}
          ${fld('Unit (UoM) *', sel('f_malf_uom', [
            ['L', 'Litres (L)'],
            ['kg', 'Kilograms (kg)'],
            ['Piece', 'Pieces (Piece)'],
            ['Set', 'Sets (Set)'],
            ['Box', 'Boxes (Box)'],
            ['m', 'Metres (m)'],
            ['m³', 'Cubic Metres (m³)'],
            ['Ton', 'Metric Tons (Ton)'],
            ['Bag', 'Bags (Bag)'],
            ['Truck', 'Truck Loads (Truck)']
          ], 'L'), { id: 'wrap_malf_uom', lockField: 'f_malf_uom', lockReason: 'Locked to catalog item UoM; unlocks automatically for custom items', hintId: 'hint_malf_uom', hint: 'Locked to item UoM' })}
          <div class="pa-form-sec-hdr" id="sec_malf_wash" hidden><span id="lbl_sec_malf_wash">2. Reference, Equipment &amp; Operator</span></div>
          ${fld('Ticket No.', inp('f_ticketno', 'text', '', 'placeholder="Optional slip, voucher, or ticket #..."'), { id: 'wrap_malf_ticketno', hidden: true })}
          ${fld('Equipment', inp('f_truck', 'text', '', 'list="dl_equip" placeholder="Optional leaking or serviced unit..."') + dl('dl_equip', equipNames), { id: 'wrap_malf_truck', hidden: true })}
          ${fld('Driver', inp('f_driver', 'text', '', 'list="dl_drivers" placeholder="Optional driver or mechanic..."') + dl('dl_drivers', driverNames), { id: 'wrap_malf_driver', hidden: true })}
          ${fld('Notes', inp('f_notes', 'text', '', 'placeholder="Explain variance, leak source, dip calibration, or count note..."'), { id: 'wrap_malf_notes', span: true })}
        </div>
        <div id="malfLiveAlertBanner" class="att-contract-strip" hidden></div>
        <div class="live-calc" id="malfLiveCalc">
          <div><small id="lbl_malf_c1">Tank Before Entry</small><b id="calc_malf_before">0.0 L</b></div>
          <div><small id="lbl_malf_c2">Tank Impact</small><b id="calc_malf_delta">0.0 L</b></div>
          <div><small id="lbl_malf_c3">Tank After Entry</small><b id="calc_malf_after">0.0 L</b></div>
          <div><small id="lbl_malf_c4">Month Malfunction % (5% Watchdog)</small><b id="calc_malf_pct">0.0%</b></div>
        </div>
      `;
    }

    if (fType === 'document') {
      const docPartyNames = uniqSorted(supNames.concat(custNames), fIdx && fIdx.supplier);
      const fmtParentRef = (r, tblLbl) => {
        if (!r || r.voided) return '';
        const token = r.ticket_no ? `#${r.ticket_no}` : (r.invoice_no || r.name || '');
        if (!token) return '';
        const who = r.supplier || r.customer || r.site_owner || r.truck_owner || r.equipment || '';
        return who ? `${token} · ${who} (${tblLbl})` : `${token} · ${tblLbl}`;
      };
      const lowCo = String(company || '').toLowerCase();
      const docInd = stCo.startsWith('industry:') ? stCo.slice(9)
        : (['bdeirholding', 'bdeir-holding'].includes(stCo) || lowCo.includes('holding') ? 'Holding & Treasury'
        : (['blanca', 'launa', 'la-una', 'palms', 'voile', 'platinum'].includes(stCo) || ['blanca', 'la una', 'palms', 'voile', 'platinum'].includes(lowCo) ? 'Hospitality & Resorts'
        : (['korriauto', 'korri-auto', 'shacman'].includes(stCo) || ['korri auto', 'shacman'].includes(lowCo) ? 'Automotive & Heavy Trading'
        : (['properties', '4235company', 'company4235'].includes(stCo) || lowCo.includes('4235') || lowCo === 'properties' ? 'Real Estate & Property'
        : (['insurance', 'insurance-co'].includes(stCo) || lowCo.includes('insurance') ? 'Insurance & Brokerage' : 'Manufacturing')))));
      const domainParentTableOptsByInd = {
        'Holding & Treasury': [
          ['expenses', 'Capital Asset Outlay & Corporate Expense'],
          ['loans', 'Group Credit Facility & Partner Loan']
        ],
        'Hospitality & Resorts': [
          ['hsp_memberships', 'Seasonal Chalet & Cabana Contract'],
          ['hsp_stock', 'Commissary, Kitchen & Cellar Delivery Note']
        ],
        'Automotive & Heavy Trading': [
          ['trd_imports', 'Import File & Ocean Bill of Lading (B/L)'],
          ['trd_landed', 'Customs Declaration & Landed Cost Voucher'],
          ['trd_grn', 'Warehouse Goods Receipt Note (GRN)'],
          ['trd_trucks', 'Serial Chassis / VIN Unit Sheet'],
          ['trd_warranty', 'PDI & Workshop Warranty Job']
        ],
        'Real Estate & Property': [
          ['re_leases', 'Registered Lease Contract & Municipal Tax'],
          ['re_invoicing', 'Official Rent & 4235 VAT Invoice'],
          ['re_receipts', 'Tenant Rent & Deposit Settlement']
        ],
        'Insurance & Brokerage': [
          ['ins_remittances', 'Insurer Net Premium Bordereau'],
          ['ins_statements', 'Carrier Commission Statement'],
          ['ins_claims', 'FNOL Claim & Surveyor Photo Pack']
        ]
      };
      const baseParentOpts = [
        ['expenses', 'Operating Expense'],
        ['raw_purchases', 'Raw Material Ticket'],
        ['sales_tickets', 'Sales Ticket'],
        ['settlements', 'Supplier Settlement'],
        ['receipts', 'Customer Receipt'],
        ['vat_invoices', 'Statutory VAT Invoice'],
        ['fuel_intakes', 'Fuel & Lubricant Intake'],
        ['equipment_repairs', 'Equipment Repair'],
        ['external_movements', 'External Cash / Bank Movement'],
        ['loans', 'Partner / Shareholder Loan'],
        ['loan_settlements', 'Loan Repayment / Settlement'],
        ['conversions', 'FX Currency Conversion'],
        ['employments', 'Staff Employment / Contract']
      ];
      const domOpts = domainParentTableOptsByInd[docInd] || [];
      const domKeys = new Set(domOpts.map(o => o[0]));
      const parentTableOptions = [['', 'Standalone Document (No Linked Transaction)']]
        .concat(domOpts)
        .concat(baseParentOpts.filter(o => !domKeys.has(o[0])));
      const fullDocsPool = (typeof window !== 'undefined' && window.MFG_SEED && window.MFG_SEED.records && Array.isArray(window.MFG_SEED.records.documents))
        ? window.MFG_SEED.records.documents
        : (rec.documents || []);
      const domainDocRefs = fullDocsPool
        .filter(d => d && !d.voided && d.parent_label && (!docInd || docInd === 'Manufacturing' || !d._industry || d._industry === docInd))
        .map(d => d.counterparty ? `${d.parent_label} · ${d.counterparty}` : String(d.parent_label));
      const docRecordRefs = uniqSorted(
        domainDocRefs
          .concat((rec.expenses || []).filter(r => r && !r.voided).slice(-80).reverse().map(r => fmtParentRef(r, 'Expense')))
          .concat((rec.raw_purchases || []).filter(r => r && !r.voided).slice(-60).reverse().map(r => fmtParentRef(r, 'Raw Ticket')))
          .concat((rec.sales_tickets || []).filter(r => r && !r.voided).slice(-60).reverse().map(r => fmtParentRef(r, 'Sales Ticket')))
          .concat((rec.settlements || []).filter(r => r && !r.voided).slice(-50).reverse().map(r => fmtParentRef(r, 'Settlement')))
          .concat((rec.receipts || []).filter(r => r && !r.voided).slice(-50).reverse().map(r => fmtParentRef(r, 'Receipt')))
          .concat((rec.vat_invoices || []).filter(r => r && !r.voided).slice(-40).reverse().map(r => fmtParentRef(r, 'VAT Invoice')))
          .concat((rec.fuel_intakes || []).filter(r => r && !r.voided).slice(-40).reverse().map(r => fmtParentRef(r, 'Fuel Intake')))
          .concat((rec.equipment_repairs || []).filter(r => r && !r.voided).slice(-40).reverse().map(r => fmtParentRef(r, 'Repair')))
          .filter(Boolean),
        fIdx && typeof fIdx.forCol === 'function' ? fIdx.forCol('parent_label') : undefined
      );
      return `
        ${adminHeaderHtml}
        <div class="form-grid-3">
          ${secHdr('1. Document Classification, Entity & Counterparty', 'Save standalone invoices, receipts, tax filings, contracts, or link supporting scans directly to any operational record')}
          ${companyField}
          ${lockedDateField('Document Date *')}
          ${collapsibleRepDateField()}
          ${fld('Document Category *', sel('f_doc_type', [
            ['Invoice & Bill', 'Invoice & Bill'],
            ['Receipt & Payment Voucher', 'Receipt & Payment Voucher'],
            ['Tax & MoF Filing', 'Tax & MoF Filing'],
            ['Contract & Agreement', 'Contract & Agreement'],
            ['Bank & Transfer Slip', 'Bank & Transfer Slip'],
            ['Delivery & Weighbridge Slip', 'Delivery & Weighbridge Slip'],
            ['Equipment & Permit Document', 'Equipment & Permit Document'],
            ['General Document', 'General Document']
          ], 'Invoice & Bill'), { id: 'wrap_f_doc_type' })}
          ${fld('Document Title / Subject *', inp('f_doc_title', 'text', '', 'placeholder="e.g. Supplier Invoice #4812, Signed Lease PDF, Ocean B/L, FNOL Claim..."'), { id: 'wrap_f_doc_title', cls: 'span-2' })}
          ${fld('Counterparty (Supplier / Customer / Authority)', inp('f_counterparty', 'text', '', 'list="dl_doc_parties" placeholder="Select or type vendor, client, bank, or authority..."') + dl('dl_doc_parties', docPartyNames), { id: 'wrap_f_doc_party' })}
          ${fld('External Invoice / Receipt Ref #', inp('f_reference', 'text', '', 'placeholder="Paper invoice #, voucher #, B/L #, or slip ref..."'), { id: 'wrap_f_doc_ref' })}
          ${fld('Document Amount ($ · Optional)', inp('f_amount', 'number', '', 'step="0.01" min="0" inputmode="decimal" placeholder="0.00"'), { id: 'wrap_f_doc_amount' })}
          ${secHdr('2. Linked Record & Filing Status (Optional)', 'Link this document to any operational transaction, contract, import dossier, lease, or claim, or keep it standalone')}
          ${fld('Linked Record Module', sel('f_parent_table', parentTableOptions, ''), { id: 'wrap_f_parent_table' })}
          ${fld('Linked Ticket / Voucher #', inp('f_parent_label', 'text', '', 'list="dl_doc_parent_records" placeholder="Optional ticket, contract, B/L, lease, or claim #..."') + dl('dl_doc_parent_records', docRecordRefs), { id: 'wrap_f_parent_label' })}
          ${fld('Filing Status *', sel('f_status', [
            ['Verified & Filed', 'Verified & Filed'],
            ['Pending Review', 'Pending Review'],
            ['Archived', 'Archived']
          ], 'Verified & Filed'), { id: 'wrap_f_doc_status' })}
          ${fld('Notes & Filing Tags', inp('f_notes', 'text', '', 'placeholder="Optional notes, folder tag, audit remark, or physical binder location..."'), { span: true })}
        </div>
        <div class="live-calc" id="documentLiveCalc">
          <div><small>Document Category</small><b id="calc_doc_type">Invoice &amp; Bill</b></div>
          <div><small>Attached Files</small><b id="calc_doc_files">0 files</b></div>
          <div><small>Linked Record</small><b id="calc_doc_link">Standalone Vault</b></div>
          <div><small>Document Amount</small><b id="calc_doc_amt">$0.00</b></div>
        </div>
      `;
    }

    // jv
    const jvSiteItems = (helpers && typeof helpers.siteMetaItems === 'function')
      ? helpers.siteMetaItems('jv')
      : helpers.siteNames('jv').map(n => [n, '']);
    const jvPartnerMetaItems = buildJvPartnerMetaItems();
    return `
      ${adminHeaderHtml}
      <div class="form-grid-3">
        ${companyField}
        ${lockedDateField('Transaction Date *')}
        ${collapsibleRepDateField()}
        ${fld('JV Entry Type *', sel('f_jvtype', [['distribution', 'JV Profit / Cash Distribution'], ['partnership', 'New JV Site Partnership Setup']], 'distribution'))}
        ${fld('JV Site *', inp('f_site', 'text', '', 'list="dl_sites" placeholder="Select or type JV site..."') + dlMeta('dl_sites', jvSiteItems), { hintId: 'hint_jv_site', hint: '' })}
        ${fld('JV Partner *', inp('f_counterparty', 'text', '', 'list="dl_jv_partners" placeholder="Select or type JV partner..."') + dlMeta('dl_jv_partners', jvPartnerMetaItems))}
        <div id="jvLiveContextStrip" class="att-contract-strip" hidden></div>
        ${fld('Partner Share (%)', inp('f_share', 'number', '50', 'step="0.5" min="0" max="100"'), { id: 'wrap_jv_share', hidden: true })}
        ${fld('Distribution Amount ($) *', inp('f_amount', 'number', '', 'step="0.01" min="0"'), { id: 'wrap_jv_amount', hintId: 'hint_jv_amount', hint: '' })}
        ${fld('Notes', inp('f_notes', 'text', ''), { span: true })}
      </div>
      <div class="live-calc" id="jvLiveCalc">
        <div><small>50% Accrued Share</small><b id="calc_jv_accrued">—</b></div>
        <div><small>Already Distributed</small><b id="calc_jv_paid">—</b></div>
        <div><small>Remaining After Entry</small><b id="calc_jv_rem">—</b></div>
        <div><small>JV Status</small><b id="calc_jv_status">Select JV Site</b></div>
      </div>
    `;
  }

  // ==================== PUBLIC API MOUNT ====================
  window.MFG_FORMS = {
    get FX_RATE() { return getActiveFxRate(); },
    get VAT_RATE() { return getActiveVatFraction(); },
    get VAT_PCT() { return getActiveVatPct(); },
    MIN_DATE,
    FORM_GROUPS,
    FORM_MAP,
    FORM_TITLES,
    FORM_CR_KEY,
    parseTime,
    isOvertimeTime,
    renderExecutiveCockpit,
    computeDieselTank,
    matchTier,
    renderTruckQuickView,
    renderCustomerOpenTicketsSubgrid,
    renderSupplierOpenLegsSubgrid,
    renderOpenLoansSubgrid,
    renderModalTabsHtml,
    rankTabsByUsage,
    renderExtendedFormBody
  };
})();
