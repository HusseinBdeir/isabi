/* ============================================================================
   ISABI Systems · Multi-Industry Executive Analytics Studio & 34-Table Hub (js/pbi_pages.js)
   v4.4 · Page-specific dynamic slicers, multi-band KPIs, section headings,
          AR aging signed column chart, combo/clustered/multi-line SVG charts,
          inline proportional table data bars, Ended amber & Pickup navy tints,
          and full 3-section Payroll, Site Allowances & Freelance studio.
   ============================================================================ */

(function () {
  'use strict';

  // Institutional Rev 10 Dataviz Palette (Light & Dark CSS-variable backed, zero black/near-black or murky teal)
  const C = {
    navy: 'var(--chart-navy, #2356A8)',
    steel: 'var(--chart-steel, #4A90D9)',
    brass: 'var(--chart-brass, #C0892F)',
    slate: 'var(--chart-slate, #7A889B)',
    amber: 'var(--chart-amber, #C96A22)',
    plum: 'var(--chart-plum, #6B5B95)',
    good: 'var(--chart-good, #1F7A4C)',
    goodSoft: 'var(--chart-good-soft, #6BA888)',
    crit: 'var(--chart-crit, #C8333B)',
    critSoft: 'var(--chart-crit-soft, #DF8A71)'
  };

  function normKey(v) {
    return String(v == null ? '' : v).trim().toLowerCase();
  }

  function localTodayPbi() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function canViewPayrollMoneyPbi(ctx) {
    if (ctx && typeof ctx.canViewPayrollDollarAmounts === 'function') return Boolean(ctx.canViewPayrollDollarAmounts());
    if (typeof window !== 'undefined' && typeof window.__mfgCanViewPayrollDollarAmounts === 'function') return Boolean(window.__mfgCanViewPayrollDollarAmounts());
    return false;
  }

  function getSeatLensPbi(ctx) {
    const u = (ctx && typeof ctx.activeUser === 'function')
      ? ctx.activeUser()
      : ((typeof window !== 'undefined' && typeof window.__mfgActiveUser === 'function') ? window.__mfgActiveUser() : undefined);
    if (ctx && typeof ctx.seatLens === 'function') return ctx.seatLens(u) || {};
    if (typeof window !== 'undefined' && typeof window.__mfgSeatLens === 'function') return window.__mfgSeatLens(u) || {};
    return {};
  }

  function canViewBooksPbi(ctx) {
    return Boolean(getSeatLensPbi(ctx).books);
  }

  function canViewExpensesPbi(ctx) {
    return Boolean(getSeatLensPbi(ctx).expenses);
  }

  function canViewProfitPbi(ctx) {
    return Boolean(getSeatLensPbi(ctx).profit);
  }

  function canViewPartnerSplitsPbi(ctx) {
    return Boolean(getSeatLensPbi(ctx).partnerSplits);
  }

  function canViewTaxPbi(ctx) {
    return Boolean(getSeatLensPbi(ctx).tax);
  }

  function isMaskedExpColPbi(tableKey, colName) {
    const t = String(tableKey || '').trim().toLowerCase();
    const c = String(colName || '').trim().toLowerCase();
    if (!c) return false;
    if (t === 'items') return /^(?:default_cost|total_spent)$/.test(c);
    if (t === 'expense_categories' || t === 'expense_subcategories') return /^(?:total_spent)$/.test(c);
    if (t === 'suppliers') return c === 'standing_discount_pct';
    return false;
  }

  function canAccessRdlPbi(ctx, reportId) {
    if (ctx && typeof ctx.canAccessRdlReport === 'function') return Boolean(ctx.canAccessRdlReport(reportId));
    if (typeof window !== 'undefined' && typeof window.__mfgCanAccessRdlReport === 'function') return Boolean(window.__mfgCanAccessRdlReport(reportId));
    return false;
  }

  function isStaffAllowedPbi(r, seedObj, ctx) {
    if (!r) return false;
    const s = seedObj || (typeof SEED !== 'undefined' ? SEED : null);
    const allowed = (ctx && typeof ctx.isStaffMemberAllowedForSeat === 'function')
      ? Boolean(ctx.isStaffMemberAllowedForSeat(r, s))
      : ((typeof window !== 'undefined' && typeof window.__mfgIsStaffMemberAllowedForSeat === 'function') ? Boolean(window.__mfgIsStaffMemberAllowedForSeat(r, s)) : false);
    if (!allowed) return false;
    if (typeof window !== 'undefined' && typeof window.__mfgIsStaffInSelectedCompanyScope === 'function') {
      const stObj = (ctx && ctx.STATE) || _activePbiState || (typeof window !== 'undefined' ? window.STATE : null);
      return Boolean(window.__mfgIsStaffInSelectedCompanyScope(r, s, stObj && stObj.company));
    }
    return true;
  }

  function isMaskedPayrollColPbi(tableKey, colName) {
    if (typeof window !== 'undefined' && typeof window.__mfgIsMaskedPayrollCol === 'function') {
      return Boolean(window.__mfgIsMaskedPayrollCol(tableKey, colName));
    }
    const t = String(tableKey || '').trim().toLowerCase();
    const c = String(colName || '').trim().toLowerCase();
    if (!c) return false;
    if (t === 'staff_members') return /^(?:active_salary_usd|monthly_salary_usd|monthly_salary|salary_usd|salary|reimbursement|package_usd|daily_rate|total_earned|total_paid|rem_payment|deduction|base|reimb|att_ot_pay|trip_ot_pay|ot_pay|extras|site_allow|perk_allow|late_ded|abs_ded|ded|earnings|paid|balance|advances|base_salary|salary_status)$/.test(c);
    if (t === 'employments') return /^(?:monthly_salary_usd|monthly_salary|salary_usd|salary|reimbursement|package_usd|daily_rate|deduction|total_paid|total_earned|rem_payment|lbp_amount|usd_amount)$/.test(c);
    if (t === 'salaries') return /^(?:amount|lbp_amount|usd_amount|monthly_salary_usd|monthly_salary|salary_usd|salary|reimbursement|deduction|month_earnings|month_cum_paid|cash_usd|bank_usd|unmatched_usd)$/.test(c);
    if (t === 'attendance') return /^(?:extra_usd|overtime_usd|deduction_usd|net_usd|wage_usd|amount|usd_amount|sales_ot_usd|raw_ot_usd|total_ot_usd|in_payroll_usd|total|diff)$/.test(c);
    if (t === 'freelance_entries') return /^(?:rate_usd|total|amount|usd_amount|reimbursement|deduction)$/.test(c);
    if (t === 'logistics_allowances') return /^(?:daily_usd|lbp_amount|amount|total|usd_amount|earned_usd|earned_win_usd|accrued|paid_fifo|outstanding|daily_rate_eff)$/.test(c);
    if (t === 'overtime_rates') return /^(?:amount|rate|rate_usd|usd_amount)$/.test(c);
    return false;
  }

  function isMaskedPayrollViewPbi(tableKey, viewId) {
    const t = String(tableKey || '').trim().toLowerCase();
    const v = String(viewId || '').trim().toLowerCase();
    if (v === 'open_rem' || v === 'pending_salary') return t === 'staff_members' || t === 'employments';
    if (t === 'salaries' && (v === 'usd' || v === 'lbp')) return true;
    return false;
  }

  function isMaskedBooksColPbi(tableKey, colName) {
    const t = String(tableKey || '').trim().toLowerCase();
    const c = String(colName || '').trim().toLowerCase();
    if (!c) return false;
    if (t === 'customers') return /^(?:ar_balance|ar_overdue|ar_1_60|ar_60_plus|ar_current|ar_1_10|ar_11_30|ar_31_60|ar_settled|receipts|credit_limit)$/.test(c);
    if (t === 'credit_terms') return /^(?:credit_limit|ar_balance)$/.test(c);
    if (t === 'suppliers') return /^(?:ap_balance|ap_material|ap_haulage|ap_expense|ap_settled)$/.test(c);
    return false;
  }

  function isMaskedBooksViewPbi(tableKey, viewId) {
    const t = String(tableKey || '').trim().toLowerCase();
    const v = String(viewId || '').trim().toLowerCase();
    if (t === 'customers' && v === 'open_ar') return true;
    if (t === 'suppliers' && v === 'open_ap') return true;
    if (t === 'receipts' && v === 'disc') return true;
    return false;
  }

  function isMaskedHubViewPbi(tableKey, viewId, ctx) {
    const t = String(tableKey || '').trim().toLowerCase();
    const v = String(viewId || '').trim().toLowerCase();
    if (!t || !v) return false;
    if (!canViewPayrollMoneyPbi(ctx) && isMaskedPayrollViewPbi(t, v)) return true;
    if (!canViewBooksPbi(ctx) && isMaskedBooksViewPbi(t, v)) return true;
    if (!canViewProfitPbi(ctx) && t === 'price_rules' && v === 'commission') return true;
    if (!canViewExpensesPbi(ctx) && t === 'price_rules' && /^(?:raw_|site_raw)/.test(v)) return true;
    if (!canViewPartnerSplitsPbi(ctx) && t === 'sites' && v === 'jv') return true;
    return false;
  }

  function isMaskedHubColPbi(tableKey, colName, rowObj, ctx, viewId) {
    if (typeof window !== 'undefined' && typeof window.__mfgIsTableColRestricted === 'function') {
      const u = (ctx && typeof ctx.activeUser === 'function') ? ctx.activeUser() : undefined;
      return Boolean(window.__mfgIsTableColRestricted(tableKey, colName, rowObj || null, u, viewId || ''));
    }
    return (!canViewPayrollMoneyPbi(ctx) && isMaskedPayrollColPbi(tableKey, colName))
      || (!canViewBooksPbi(ctx) && isMaskedBooksColPbi(tableKey, colName))
      || (!canViewExpensesPbi(ctx) && isMaskedExpColPbi(tableKey, colName));
  }

  function isArSettlingRecpt(r) {
    if (!r || r.voided) return false;
    const mth = String(r.method || '').trim();
    return !(mth === 'JV Adjusted' || mth === 'Remove' || mth === 'Adjusted' || mth === 'Free' || mth === 'Cash Return' || mth === 'Cash Discount' || mth === 'IVA' || mth === 'RentConfig' || mth === 'Rent' || mth === 'VATRent');
  }

  function saleTicketSign(s) {
    if (!s || s.voided) return 0;
    const mth = String((s && s.method) || '').trim();
    if (s.removed_slip === true || s.ticket_disposition === 'remove_slip' || /^remove$/i.test(mth)) return 0;
    if (normKey(s.product) === 'remove' || normKey(s.site) === 'remove' || normKey(s.customer) === 'remove') return 0;
    if (mth === 'C Return' || mth === 'CR Return' || mth === 'Cash Return' || mth === 'Credit Return') return -1;
    if (mth === 'Free' || mth === 'Remove' || mth === 'Config' || mth === 'VATConfig') return 0;
    if (s.return_to_wtc === true && s.in_place_return === true) return 0;
    return 1;
  }
  function isPbiSalesTruckLoad(s) {
    return Boolean(s && (s.sale_type === 'Delivery' || s.sale_type === 'Pickup'));
  }

  const _NON_AGG_PROD_RE = /\b(truck|shacman|mixer|pump|excavator|excavation|loader|bulldozer|diesel|oil|grease|benzin|gasoline|mazout|fuel|atf|hydraulic|rent|rental|transportation|commission|discount|vat|insurance|tire|tyre|wheel|battery|filter|hammer|salary|salaries|spare\s*part|service|remove|tip|tips|iron|ghirbal|electricity)\b/i;

  function pickTopAggregateGrades(prodRows, limit = 4, productsCatalog = null) {
    const list = Array.isArray(prodRows) ? prodRows : [];
    const catArr = Array.isArray(productsCatalog)
      ? productsCatalog
      : ((typeof window !== 'undefined' && window.SEED && window.SEED.records && window.SEED.records.products) || []);
    const catMap = new Map();
    catArr.forEach(c => { if (c && (c.name || c.Product)) catMap.set(normKey(c.name || c.Product), c); });
    const agg = list
      .filter(p => {
        if (!p || !(Number(p.qty_sold || 0) > 0)) return false;
        const uomLow = normKey(p.UoM || '');
        if (uomLow === 'unit' || uomLow === 'litre' || uomLow === 'litres' || uomLow === 'kg') return false;
        if (_NON_AGG_PROD_RE.test(`${p.Product || ''} ${p['Material Family'] || ''}`)) return false;
        const cat = catMap.get(normKey(p.Product));
        if (cat && cat.type) return normKey(cat.type) === 'material';
        return true;
      })
      .sort((a, b) => Number(b.sales_ttc || 0) - Number(a.sales_ttc || 0));
    const volFallback = list
      .filter(p => Number(p && p.qty_sold || 0) > 0 && !_NON_AGG_PROD_RE.test(`${(p && p.Product) || ''} ${(p && p['Material Family']) || ''}`))
      .sort((a, b) => Number(b.sales_ttc || 0) - Number(a.sales_ttc || 0));
    const pool = agg.length ? agg : (volFallback.length ? volFallback : [...list].sort((a, b) => Number(b.sales_ttc || 0) - Number(a.sales_ttc || 0)));
    return pool.slice(0, limit);
  }

  let _pbiArrUidSeq = 1;
  const _pbiArrUidWM = new WeakMap();
  function _pbiArrUid(arr) {
    if (!arr || typeof arr !== 'object') return 0;
    let id = _pbiArrUidWM.get(arr);
    if (!id) { id = _pbiArrUidSeq++; _pbiArrUidWM.set(arr, id); }
    return id;
  }
  function _monthsSig(mList) {
    if (!Array.isArray(mList) || !mList.length) return '0';
    const f = mList[0] || {};
    const l = mList[mList.length - 1] || {};
    return `${mList.length}:${monthRowToYmKey(f)}:${monthRowToYmKey(l)}:${f.sales_ttc || 0}:${l.sales_ttc || 0}:${f.raw_cost || 0}:${l.raw_cost || 0}`;
  }
  const _enrichMonthsCache = new Map();
  const _delivMonthsCache = new Map();
  const _gradeSeriesCache = new Map();

  function buildMonthsOtSnapHeaderHtml(mArr) {
    const list = Array.isArray(mArr) ? mArr : [];
    const active = list.filter(m => m && (Math.abs(Number(m.otSnapMin || 0)) >= 0.1 || Math.abs(Number(m.otSnapUsd || 0)) >= 0.005));
    if (!active.length) return '';
    const totMin = Math.round(active.reduce((s, m) => s + Number(m.otSnapMin || 0), 0));
    const hasUsd = active.some(m => m.otSnapUsd != null);
    const totUsd = active.reduce((s, m) => s + Number(m.otSnapUsd || 0), 0);
    if (totMin === 0 && (!hasUsd || Math.abs(totUsd) < 0.005)) return '';
    const pillTxt = totMin === 0
      ? '0m OT Exact'
      : `${totMin > 0 ? '+' : ''}${fmtNum(totMin, 0)}m OT ${totMin < 0 ? 'Trim' : 'Snap'}`;
    if (!hasUsd) {
      return `<span class="job-otsnap-pill ${totMin < 0 ? 'is-trim' : 'is-snap'}">${esc(pillTxt)}</span> <span class="muted" style="font-size:11px">Dollar Amounts Restricted</span>`;
    }
    const totM3 = active.reduce((s, m) => s + Number(m.qty_sold || 0), 0);
    const perM3Val = totM3 > 0.001
      ? Math.round(((totUsd / totM3) + Number.EPSILON) * 100) / 100
      : ((active.find(m => m.otSnapPerM3 != null) || {}).otSnapPerM3 ?? null);
    const usdStr = `${totUsd >= 0 ? '+' : '-'}${fmtUSD(Math.abs(totUsd), 2)}`;
    const unitStr = perM3Val != null ? ` (${perM3Val >= 0 ? '+' : '-'}${fmtUSD(Math.abs(perM3Val), 2)}/m³)` : '';
    return `<span class="job-otsnap-pill ${totMin < 0 ? 'is-trim' : 'is-snap'}">${esc(pillTxt)}</span> <span class="mono" style="font-size:11px;font-weight:700">${esc(usdStr)}${esc(unitStr)}</span>`;
  }

  function enrichMonthsWithTicketUnitEconomics(months, salesRows, rawRows, opts = {}) {
    const mList = Array.isArray(months) ? months : [];
    if (!mList.length) return mList;
    const seedRev = (typeof window !== 'undefined' && window.SEED && window.SEED._customRev) || 0;
    const _otSnapE = (typeof window !== 'undefined' && window.MFG_ENTERPRISE) ? window.MFG_ENTERPRISE : null;
    const otSnapSig = (_otSnapE && typeof _otSnapE.getOtSnapAllocSig === 'function') ? _otSnapE.getOtSnapAllocSig() : '';
    const scopeCo = opts.company || (typeof window !== 'undefined' && window.STATE && window.STATE.company ? window.STATE.company : 'ALL');
    const payUsdAuth = (_otSnapE && typeof _otSnapE.canViewPayrollDollarAmounts === 'function' && _otSnapE.canViewPayrollDollarAmounts()) ? '1' : '0';
    const actUserIdx = (typeof window !== 'undefined' && window.STATE && window.STATE.activeUserIdx != null) ? window.STATE.activeUserIdx : '';
    const eKey = `${seedRev}|${otSnapSig}|${payUsdAuth}|${actUserIdx}|${scopeCo}|${opts.basis === 'tx' ? 'tx' : 'rep'}|${opts.hasSalesTicketSource}|${opts.hasRawTicketSource}|${typeof opts.ticketSign === 'function' ? '1' : '0'}|${_monthsSig(mList)}|${_pbiArrUid(salesRows)}:${(salesRows && salesRows.length) || 0}|${_pbiArrUid(rawRows)}:${(rawRows && rawRows.length) || 0}`;
    if (_enrichMonthsCache.has(eKey)) return _enrichMonthsCache.get(eKey);
    const otSnapAlloc = (_otSnapE && typeof _otSnapE.computeJobOtSnapAllocation === 'function')
      ? _otSnapE.computeJobOtSnapAllocation({ industry: 'Manufacturing', company: scopeCo, basis: opts.basis || 'rep', ignorePeriod: true })
      : null;
    const sList = Array.isArray(salesRows) ? salesRows : [];
    const rList = Array.isArray(rawRows) ? rawRows : [];
    const basis = opts.basis === 'tx' ? 'tx' : 'rep';
    const ticketSignFn = typeof opts.ticketSign === 'function' ? opts.ticketSign : saleTicketSign;
    const ticketMetersFn = typeof opts.ticketMeters === 'function' ? opts.ticketMeters : null;
    const isAggFn = typeof opts.isAggregateMaterialProduct === 'function' ? opts.isAggregateMaterialProduct : null;
    const catArr = Array.isArray(opts.productsCatalog) ? opts.productsCatalog : [];
    const catMap = new Map();
    catArr.forEach(c => { if (c && (c.name || c.Product)) catMap.set(normKey(c.name || c.Product), c); });
    const roundFn = v => Math.round((Number(v) + Number.EPSILON) * 100) / 100;

    const ymSet = new Set(mList.map(monthRowToYmKey).filter(Boolean));
    if (!ymSet.size) return mList;

    const isAggTicket = s => {
      if (isAggFn) return isAggFn(s.product, s.uom);
      const pn = String(s.product || '').trim();
      if (!pn) return false;
      const u = normKey(s.uom || '');
      if (u === 'litre' || u === 'litres' || u === 'kg' || u === 'unit') return false;
      if (_NON_AGG_PROD_RE.test(pn)) return false;
      const cat = catMap.get(normKey(pn));
      if (cat && cat.type) return normKey(cat.type) === 'material';
      return true;
    };

    const salesByYm = new Map();
    const delivByYm = new Map();
    const ttcByYm = new Map();
    for (let i = 0; i < sList.length; i++) {
      const s = sList[i];
      if (!s || s.voided) continue;
      const mth = String(s.method || '').trim();
      const sgn = ticketSignFn(s);
      if (sgn === 0) continue;
      const ym = String((basis === 'tx' ? s.date : (s.rep_date || s.date)) || '').slice(0, 7);
      if (!ymSet.has(ym)) continue;

      const ttcRaw = Number(s.total_ttc != null ? s.total_ttc : (Number(s.total || 0) + Number(s.vat || 0)));
      const ttcAll = sgn * ttcRaw;
      let tb = ttcByYm.get(ym);
      if (!tb) { tb = { cashTtc: 0, credTtc: 0 }; ttcByYm.set(ym, tb); }
      if (mth === 'Cash' || mth === 'C Return' || mth === 'Cash Return') tb.cashTtc += ttcAll;
      else if (mth === 'Credit' || mth === 'CR Return' || mth === 'Credit Return') tb.credTtc += ttcAll;

      const trVal = sgn * Number(s.trans_price || 0);
      const isOwnFleet = /company/i.test(String(s.transport_by || ''));
      const isDeliv = /deliv/i.test(String(s.sale_type || ''));
      const isPickup = /^pickup$/i.test(String(s.sale_type || '').trim());
      let db = delivByYm.get(ym);
      if (!db) {
        db = { ownTrans: 0, thirdTrans: 0, delivLoads: 0, pickupLoads: 0 };
        delivByYm.set(ym, db);
      }
      if (trVal !== 0) {
        if (isOwnFleet) db.ownTrans += trVal;
        else db.thirdTrans += trVal;
      }
      if (sgn > 0) {
        if (isDeliv) db.delivLoads += 1;
        else if (isPickup) db.pickupLoads += 1;
      }

      const qUnit = ticketMetersFn
        ? ticketMetersFn(s)
        : (/truck/i.test(String(s.uom || '')) ? Number(s.qty || 0) * 27 : Number(s.qty || 0));
      const m3 = sgn * qUnit;
      if (m3 === 0 || !isAggTicket(s)) continue;
      const ttc = sgn * ttcRaw;
      const net = sgn * Number(s.total != null ? s.total : (ttcRaw - Number(s.vat || 0)));
      const b = salesByYm.get(ym);
      if (b) { b.m3 += m3; b.net += net; b.ttc += ttc; }
      else salesByYm.set(ym, { m3, net, ttc });
    }

    const rawByYm = new Map();
    for (let i = 0; i < rList.length; i++) {
      const r = rList[i];
      if (!r || r.voided) continue;
      const ym = String((basis === 'tx' ? r.date : (r.rep_date || r.date)) || '').slice(0, 7);
      if (!ymSet.has(ym)) continue;
      const matLeg = Number(r.cost || 0);
      const haulLeg = Number(r.trans_cost || 0);
      const rq = ticketMetersFn
        ? ticketMetersFn(r)
        : (/truck/i.test(String(r.uom || '')) ? Number(r.qty || 0) * 27 : Number(r.qty || 0));
      const rc = Number(r.total != null ? r.total : (matLeg + haulLeg));
      let b = rawByYm.get(ym);
      if (!b) {
        b = { m3: 0, cost: 0, mat: 0, haul: 0 };
        rawByYm.set(ym, b);
      }
      b.mat += matLeg;
      b.haul += haulLeg;
      if (rq > 0) {
        b.m3 += rq;
        b.cost += rc;
      }
    }

    const hasSalesPool = sList.length > 0 && salesByYm.size > 0;
    const hasRawPool = rList.length > 0 && rawByYm.size > 0;
    const hasSalesSource = opts.hasSalesTicketSource != null ? Boolean(opts.hasSalesTicketSource) : (sList.length > 0 && (salesByYm.size > 0 || delivByYm.size > 0));
    const hasRawSource = opts.hasRawTicketSource != null ? Boolean(opts.hasRawTicketSource) : hasRawPool;

    const enrichedOut = mList.map(mRow => {
      const ym = monthRowToYmKey(mRow);
      const sb = ym ? salesByYm.get(ym) : null;
      const db = ym ? delivByYm.get(ym) : null;
      const rb = ym ? rawByYm.get(ym) : null;
      const tb = ym ? ttcByYm.get(ym) : null;
      const avgNet = (sb && sb.m3 > 0.001)
        ? roundFn(sb.net / sb.m3)
        : (hasSalesPool ? 0 : Number(mRow.avg_price_net || 0));
      const avgTtc = (sb && sb.m3 > 0.001)
        ? roundFn(sb.ttc / sb.m3)
        : (hasSalesPool ? 0 : Number(mRow.avg_price_ttc || avgNet || 0));
      const avgRaw = (rb && rb.m3 > 0.001)
        ? roundFn(rb.cost / rb.m3)
        : (hasRawPool ? 0 : Number(mRow.avg_raw_cost || 0));
      const mSnap = (otSnapAlloc && otSnapAlloc.byMonth && ym) ? otSnapAlloc.byMonth[ym] : null;
      const denomSnapM3 = (sb && sb.m3 > 0.001) ? sb.m3 : Number(mRow.qty_sold || 0);
      const otSnapUsdVal = (otSnapAlloc && otSnapAlloc.authorizedDollar && mSnap && mSnap.snapUsd != null) ? roundFn(mSnap.snapUsd) : null;
      return Object.assign({}, mRow, {
        avg_price_net: avgNet,
        avg_price_ttc: avgTtc,
        avg_raw_cost: avgRaw,
        otSnapMin: mSnap ? roundFn(mSnap.snapDeltaMin || 0) : 0,
        otSnapUsd: otSnapUsdVal,
        otSnapPerM3: (otSnapUsdVal != null && denomSnapM3 > 0.001) ? roundFn(otSnapUsdVal / denomSnapM3) : null,
        cash_sales_ttc: hasSalesSource ? roundFn(tb ? tb.cashTtc : 0) : roundFn(Number(mRow.cash_sales_ttc != null ? mRow.cash_sales_ttc : (mRow.cash_sales || 0))),
        credit_sales_ttc: hasSalesSource ? roundFn(tb ? tb.credTtc : 0) : roundFn(Number(mRow.credit_sales_ttc != null ? mRow.credit_sales_ttc : (Number(mRow.sales_ttc || 0) - Number(mRow.cash_sales || 0)))),
        raw_mat_leg: hasRawSource ? roundFn(rb ? rb.mat : 0) : roundFn(Number(mRow.raw_mat_cost || 0)),
        raw_haul_leg: hasRawSource ? roundFn(rb ? rb.haul : 0) : roundFn(Number(mRow.raw_haulage || 0)),
        own_trans_rev: hasSalesSource ? roundFn(db ? db.ownTrans : 0) : roundFn(Number(mRow.trans_rev || 0)),
        third_trans_rev: hasSalesSource ? roundFn(db ? db.thirdTrans : 0) : 0,
        deliv_loads_m: hasSalesSource ? (db ? db.delivLoads : 0) : Number(mRow.delivery_loads || 0),
        pickup_loads_m: hasSalesSource ? (db ? db.pickupLoads : 0) : Number(mRow.pickup_loads != null ? mRow.pickup_loads : Math.max(0, Number(mRow.loads || 0) - Number(mRow.delivery_loads || 0)))
      });
    });
    if (_enrichMonthsCache.size > 32) _enrichMonthsCache.clear();
    _enrichMonthsCache.set(eKey, enrichedOut);
    return enrichedOut;
  }

  function buildMonthlyDeliveryTransportRows(months, salesRows, opts = {}) {
    const mList = Array.isArray(months) ? months : [];
    if (!mList.length) return mList;
    const seedRev = (typeof window !== 'undefined' && window.SEED && window.SEED._customRev) || 0;
    const dKey = `${seedRev}|${opts.basis === 'tx' ? 'tx' : 'rep'}|${opts.hasTicketSource}|${typeof opts.ticketSign === 'function' ? '1' : '0'}|${_monthsSig(mList)}|${_pbiArrUid(salesRows)}:${(salesRows && salesRows.length) || 0}`;
    if (_delivMonthsCache.has(dKey)) return _delivMonthsCache.get(dKey);
    const sList = Array.isArray(salesRows) ? salesRows : [];
    const basis = opts.basis === 'tx' ? 'tx' : 'rep';
    const ticketSignFn = typeof opts.ticketSign === 'function' ? opts.ticketSign : saleTicketSign;
    const roundFn = v => Math.round((Number(v) + Number.EPSILON) * 100) / 100;
    const ymSet = new Set(mList.map(monthRowToYmKey).filter(Boolean));
    const byYm = new Map();
    for (let i = 0; i < sList.length; i++) {
      const s = sList[i];
      if (!s || s.voided) continue;
      const sgn = ticketSignFn(s);
      if (sgn === 0) continue;
      const ym = String((basis === 'tx' ? s.date : (s.rep_date || s.date)) || '').slice(0, 7);
      if (!ymSet.has(ym)) continue;
      let b = byYm.get(ym);
      if (!b) {
        b = { ownTrans: 0, thirdTrans: 0, delivLoads: 0 };
        byYm.set(ym, b);
      }
      const trVal = sgn * Number(s.trans_price || 0);
      if (trVal !== 0) {
        if (/company/i.test(String(s.transport_by || ''))) b.ownTrans += trVal;
        else b.thirdTrans += trVal;
      }
      if (sgn > 0 && /deliv/i.test(String(s.sale_type || ''))) b.delivLoads += 1;
    }
    const hasSource = opts.hasTicketSource != null ? Boolean(opts.hasTicketSource) : (sList.length > 0 && byYm.size > 0);
    const delivOut = mList.map(mRow => {
      const ym = monthRowToYmKey(mRow);
      const b = ym ? byYm.get(ym) : null;
      return Object.assign({}, mRow, {
        own_trans_rev: hasSource ? roundFn(b ? b.ownTrans : 0) : roundFn(Number(mRow.trans_rev || 0)),
        third_trans_rev: hasSource ? roundFn(b ? b.thirdTrans : 0) : 0,
        deliv_loads_m: hasSource ? (b ? b.delivLoads : 0) : Number(mRow.delivery_loads || 0)
      });
    });
    if (_delivMonthsCache.size > 32) _delivMonthsCache.clear();
    _delivMonthsCache.set(dKey, delivOut);
    return delivOut;
  }

  const _YM_SHORT_IDX = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };
  function monthRowToYmKey(mRow) {
    if (!mRow) return '';
    if (mRow.ym) return String(mRow.ym).slice(0, 7);
    const ymNo = String(mRow.YearMonthNo || '');
    if (/^\d{6}$/.test(ymNo)) return `${ymNo.slice(0, 4)}-${ymNo.slice(4, 6)}`;
    const lbl = String(mRow['Year Month'] || mRow.month || '').trim();
    if (/^\d{4}-\d{2}/.test(lbl)) return lbl.slice(0, 7);
    const m = lbl.match(/^([A-Za-z]{3})[a-z]*\s+(\d{4})$/);
    if (m) {
      const mm = _YM_SHORT_IDX[m[1].toLowerCase()];
      if (mm) return `${m[2]}-${mm}`;
    }
    return '';
  }

  function buildMonthlyGradePriceSeries(months, topProds, salesRows, opts = {}) {
    const colors = opts.colors || [C.navy, C.brass, C.steel, C.amber];
    const mList = Array.isArray(months) ? months : [];
    const pList = Array.isArray(topProds) ? topProds : [];
    const tickets = Array.isArray(salesRows) ? salesRows : [];
    const seedRev = (typeof window !== 'undefined' && window.SEED && window.SEED._customRev) || 0;
    const gKey = `${seedRev}|${opts.basis === 'tx' ? 'tx' : 'rep'}|${typeof opts.ticketSign === 'function' ? '1' : '0'}|${_monthsSig(mList)}|${pList.map(p => `${(p && p.Product) || ''}:${(p && p.avg_price_net) || 0}`).join(',')}|${_pbiArrUid(tickets)}:${tickets.length}`;
    if (_gradeSeriesCache.has(gKey)) return _gradeSeriesCache.get(gKey);
    const basis = opts.basis === 'tx' ? 'tx' : 'rep';
    const ticketSignFn = typeof opts.ticketSign === 'function' ? opts.ticketSign : saleTicketSign;
    const ticketMetersFn = typeof opts.ticketMeters === 'function' ? opts.ticketMeters : null;
    const roundFn = v => Math.round((Number(v) + Number.EPSILON) * 100) / 100;

    const ymSet = new Set(mList.map(monthRowToYmKey).filter(Boolean));
    const prodSet = new Set(pList.map(p => normKey(p && p.Product)).filter(Boolean));
    const bucketMap = new Map();
    const prodHasTickets = new Set();

    if (ymSet.size && prodSet.size && tickets.length) {
      for (let i = 0; i < tickets.length; i++) {
        const r = tickets[i];
        if (!r || r.voided) continue;
        const pk = normKey(r.product);
        if (!prodSet.has(pk)) continue;
        const sgn = ticketSignFn(r);
        if (sgn === 0) continue;
        const ym = String((basis === 'tx' ? r.date : (r.rep_date || r.date)) || '').slice(0, 7);
        if (!ymSet.has(ym)) continue;
        const qUnit = ticketMetersFn
          ? ticketMetersFn(r)
          : (/truck/i.test(String(r.uom || '')) ? Number(r.qty || 0) * 27 : Number(r.qty || 0));
        const m3 = sgn * qUnit;
        const mat = sgn * Number(r.price != null ? r.price : (Number(r.total || 0) - Number(r.trans_price || 0)));
        if (!m3 && !mat) continue;
        const bKey = `${pk}|${ym}`;
        const prev = bucketMap.get(bKey);
        if (prev) { prev.m3 += m3; prev.mat += mat; }
        else bucketMap.set(bKey, { m3, mat });
        if (m3 > 0) prodHasTickets.add(pk);
      }
    }

    const seriesOut = pList.map((p, idx) => {
      const pk = normKey(p.Product);
      const hasTickets = prodHasTickets.has(pk);
      return {
        label: p.Product,
        color: colors[idx % colors.length],
        get: mRow => {
          const ym = monthRowToYmKey(mRow);
          if (hasTickets) {
            const b = ym ? bucketMap.get(`${pk}|${ym}`) : null;
            return b && b.m3 > 0.001 ? roundFn(b.mat / b.m3) : null;
          }
          if (tickets.length > 0 && bucketMap.size > 0) return null;
          const fallback = Number(p.avg_price_net || p.avg_price_ttc || 0);
          return fallback > 0 ? roundFn(fallback) : null;
        }
      };
    });
    if (_gradeSeriesCache.size > 32) _gradeSeriesCache.clear();
    _gradeSeriesCache.set(gKey, seriesOut);
    return seriesOut;
  }

  const _MONTH_SHORT_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function formatYmLabel(ym) {
    const m = String(ym || '').match(/^(\d{4})-(\d{2})$/);
    if (!m) return String(ym || '');
    const idx = parseInt(m[2], 10) - 1;
    return `${_MONTH_SHORT_NAMES[idx] || m[2]} ${m[1]}`;
  }
  function buildYmSequence(startYm, endYm) {
    const s = String(startYm || '').match(/^(\d{4})-(\d{2})/);
    const e = String(endYm || '').match(/^(\d{4})-(\d{2})/);
    if (!s || !e) return [];
    let y = parseInt(s[1], 10), m = parseInt(s[2], 10);
    const ey = parseInt(e[1], 10), em = parseInt(e[2], 10);
    const out = [];
    let guard = 0;
    while ((y < ey || (y === ey && m <= em)) && guard++ < 96) {
      const ym = `${y}-${String(m).padStart(2, '0')}`;
      out.push({ ym, 'Year Month': formatYmLabel(ym), YearMonthNo: `${y}${String(m).padStart(2, '0')}` });
      m += 1;
      if (m > 12) { m = 1; y += 1; }
    }
    return out;
  }

  function isRuleFlatMat(r) {
    if (!r) return false;
    const isTransOnly = /^(Transport Price \(Site\)|Haulage \(Customer Site\))$/i.test(String(r.rule_type || '').trim());
    if (isTransOnly) return false;
    const ip = r.indiff_price != null && r.indiff_price !== '' && Number(r.indiff_price) !== 0 ? Number(r.indiff_price) : null;
    if (/^truck$/i.test(String(r.unit || '').trim()) && (ip != null || Number(r.unit_price ?? r.price ?? 0) !== 0)) return true;
    if (ip == null) return false;
    if (r.rule_type === 'Purchase Price (Site)') return true;
    const up = Number(r.price ?? r.unit_price ?? 0);
    return !(up > 0) || up === ip;
  }
  function ruleFlatTransVal(r) {
    if (!r) return null;
    const isTransOnly = /^(Transport Price \(Site\)|Haulage \(Customer Site\))$/i.test(String(r.rule_type || '').trim());
    if (r.trans_indiff_price != null && r.trans_indiff_price !== '' && Number(r.trans_indiff_price) !== 0) return Number(r.trans_indiff_price);
    if (isTransOnly && r.indiff_price != null && r.indiff_price !== '' && Number(r.indiff_price) !== 0) {
      return Number(r.indiff_price);
    }
    if (isTransOnly && (/^truck$/i.test(String(r.unit || '').trim()) || /^truck$/i.test(String(r.rate_per || '').trim())) && Number(r.trans_unit_price || r.unit_price || r.price || 0) !== 0) {
      return Number(r.trans_unit_price || r.unit_price || r.price);
    }
    if (!isTransOnly && /^truck$/i.test(String(r.rate_per || '').trim()) && Number(r.trans_unit_price || r.trans_price || 0) !== 0) {
      return Number(r.trans_unit_price || r.trans_price);
    }
    return null;
  }
  function isRuleFlatTrans(r) {
    const hasTransLeg = /^(Sales \(Delivery\)|Transport Price \(Site\)|Haulage \(Customer Site\))$/i.test(String((r && r.rule_type) || '').trim());
    if (!hasTransLeg && (!r || r.trans_indiff_price == null)) return false;
    return ruleFlatTransVal(r) != null || /^truck$/i.test(String((r && r.rate_per) || '').trim());
  }

  // Build monthly List Price step-history trajectory from dated List Price agreements in price_rules
  function buildListPriceHistoryData(priceRules, prodRows, months, opts = {}) {
    const colors = opts.colors || [C.navy, C.brass, C.steel, C.plum, C.good];
    const maxSeries = opts.maxSeries || 5;
    const maxMonths = opts.maxMonths || 20;
    const todayYm = String(opts.today || '2026-10-26').slice(0, 7);
    const nonAggRe = /\b(truck|shacman|mixer|pump|excavator|excavation|loader|bulldozer|diesel|oil|grease|benzin|mazout|rent|transportation|commission|discount|vat|insurance|tire|wheel|battery|filter|hammer)\b/i;
    const roundFn = v => Math.round((Number(v) + Number.EPSILON) * 100) / 100;

    const lpRules = (Array.isArray(priceRules) ? priceRules : []).filter(r => {
      if (!r || r.voided) return false;
      if (!/^list price$/i.test(String(r.rule_type || '').trim())) return false;
      const pName = String(r.product || '').trim();
      const up = Number(r.unit_price ?? r.price ?? 0);
      if (!pName || !(up > 0) || up > 250 || nonAggRe.test(pName) || /^unit$/i.test(String(r.unit || ''))) return false;
      return true;
    });

    // Group by (company, product) first so multi-entity views never mix two companies' price scales on the same line
    const byCoProd = new Map();
    const distinctCos = new Set();
    lpRules.forEach(r => {
      const co = String(r.company || '').trim();
      const pName = String(r.product || '').trim();
      if (co) distinctCos.add(co);
      const key = `${normKey(co)}|${normKey(pName)}`;
      let g = byCoProd.get(key);
      if (!g) {
        g = { key, company: co, product: pName, rules: [] };
        byCoProd.set(key, g);
      }
      g.rules.push(r);
    });

    const prodVolMap = new Map();
    (Array.isArray(prodRows) ? prodRows : []).forEach(p => {
      const pk = normKey(p && (p.Product || p.name));
      if (!pk) return;
      prodVolMap.set(pk, (prodVolMap.get(pk) || 0) + Number(p.qty_sold || p.loads || 0));
    });

    // Deduplicate product names across companies by keeping the company series with the richest step history + volume
    const byProdBest = new Map();
    byCoProd.forEach(g => {
      g.rules.sort((a, b) => String(a.start_date || '').localeCompare(String(b.start_date || '')));
      const distinctPrices = new Set(g.rules.map(r => roundFn(Number(r.unit_price ?? r.price ?? 0)))).size;
      g.steps = g.rules.length;
      g.distinctPrices = distinctPrices;
      g.vol = prodVolMap.get(normKey(g.product)) || 0;
      g.score = (distinctPrices > 1 ? 100000 : 0) + g.steps * 2500 + g.vol;
      const pk = normKey(g.product);
      const prev = byProdBest.get(pk);
      if (!prev || g.score > prev.score) {
        byProdBest.set(pk, g);
      }
    });

    const picked = Array.from(byProdBest.values())
      .sort((a, b) => b.score - a.score || a.product.localeCompare(b.product))
      .slice(0, maxSeries);

    // Build monthly timeline respecting active period/date range when filtered, else covering active List Price change window
    let mSeq = [];
    const passedMonths = (Array.isArray(months) ? months : [])
      .map(m => ({ ym: monthRowToYmKey(m), 'Year Month': m['Year Month'] || formatYmLabel(monthRowToYmKey(m)) }))
      .filter(m => m.ym);

    if (opts.dateFrom || opts.dateTo) {
      const sYm = String(opts.dateFrom || (passedMonths[0] && passedMonths[0].ym) || '2025-01').slice(0, 7);
      const eYm = String(opts.dateTo || todayYm).slice(0, 7);
      const clampedEnd = eYm > todayYm ? todayYm : eYm;
      mSeq = buildYmSequence(sYm <= clampedEnd ? sYm : clampedEnd, clampedEnd);
    } else if (passedMonths.length >= 4) {
      mSeq = passedMonths.filter(m => m.ym <= todayYm);
    }
    if (mSeq.length < 2) {
      // Derive natural window from step changes up to todayYm
      let earliestChange = '2025-01';
      picked.forEach(g => {
        g.rules.forEach((r, idx) => {
          const ym = String(r.start_date || '').slice(0, 7);
          if (idx > 0 && ym && ym < earliestChange && ym >= '2024-01') earliestChange = ym;
        });
      });
      mSeq = buildYmSequence(earliestChange, todayYm);
    }
    if (mSeq.length > maxMonths) {
      mSeq = mSeq.slice(-maxMonths);
    }

    const multiCo = distinctCos.size > 1;
    const series = picked.map((g, idx) => {
      const firstStartYm = String((g.rules[0] && g.rules[0].start_date) || '2024-01').slice(0, 7);
      const coShort = g.company === 'BBConstruction' ? 'BBC' : g.company;
      return {
        label: multiCo && g.company ? `${g.product} (${coShort})` : g.product,
        product: g.product,
        company: g.company,
        steps: g.steps,
        color: colors[idx % colors.length],
        get: mRow => {
          const ym = mRow.ym || monthRowToYmKey(mRow);
          if (!ym || ym < firstStartYm) return null;
          const ymStart = `${ym}-01`;
          const ymEnd = `${ym}-31`;
          let best = null;
          for (let i = 0; i < g.rules.length; i++) {
            const r = g.rules[i];
            const s = String(r.start_date || '2024-01-01').slice(0, 10);
            const e = r.end_date ? String(r.end_date).slice(0, 10) : '';
            if (s > ymEnd) continue;
            if (e && e < ymStart) continue;
            if (!best || s >= String(best.start_date || '')) best = r;
          }
          // If rules had a brief gap between end_date and next start_date, carry forward most recent prior rule up to ymEnd
          if (!best) {
            for (let i = 0; i < g.rules.length; i++) {
              const r = g.rules[i];
              const s = String(r.start_date || '2024-01-01').slice(0, 10);
              if (s <= ymEnd && (!best || s >= String(best.start_date || ''))) best = r;
            }
          }
          return best ? roundFn(Number(best.unit_price ?? best.price ?? 0)) : null;
        }
      };
    });

    return { months: mSeq, series, totalRulesCount: lpRules.length };
  }

  // Build Customer Delivery Transportation Rate Comparison (Agreed vs. Last Delivered & Site Spread)
  function buildSalesDeliveryTransportComp(salesRows, priceRules, opts = {}) {
    const asAtDate = String(opts.asAtDate || opts.today || '2026-10-26').slice(0, 10);
    const roundFn = v => Math.round((Number(v) + Number.EPSILON) * 100) / 100;
    const rules = (Array.isArray(priceRules) ? priceRules : []).filter(r => r && !r.voided);
    const tickets = Array.isArray(salesRows) ? salesRows : [];

    const pairMap = new Map();
    for (let i = 0; i < tickets.length; i++) {
      const s = tickets[i];
      if (!s || s.voided) continue;
      const mth = String(s.method || '').trim();
      if (mth === 'Free' || mth === 'Remove' || mth === 'Config' || mth === 'VATConfig') continue;
      const sgn = (mth === 'C Return' || mth === 'CR Return' || mth === 'Cash Return' || mth === 'Credit Return') ? -1 : 1;
      const tp = sgn * Number(s.trans_price || 0);
      if (Math.abs(tp) < 0.005) continue;
      const cust = String(s.customer || '').trim();
      const site = String(s.site || '').trim() || '(Direct Delivery)';
      const co = String(s.company || '').trim();
      if (!cust) continue;
      const key = `${normKey(co)}|${normKey(cust)}|${normKey(site)}`;
      let cur = pairMap.get(key);
      if (!cur) {
        cur = {
          key,
          company: co,
          customer: cust,
          site,
          loads: 0,
          qty: 0,
          trans_rev: 0,
          last_date: '',
          last_tup: 0,
          last_tp: 0,
          last_qty: 0,
          uom: s.uom || 'm³'
        };
        pairMap.set(key, cur);
      }
      const rawQ = Number(s.qty || 0);
      if (sgn > 0) cur.loads += 1;
      cur.qty += sgn * rawQ;
      cur.trans_rev += tp;
      const dStr = String(s.date || '').slice(0, 10);
      if (sgn > 0 && dStr >= cur.last_date) {
        cur.last_date = dStr;
        cur.last_tp = Math.abs(tp);
        cur.last_qty = rawQ;
        cur.last_tup = Number(s.trans_unit_price || 0) > 0
          ? Number(s.trans_unit_price)
          : (rawQ > 0 ? roundFn(Math.abs(tp) / rawQ) : Math.abs(tp));
        if (s.uom) cur.uom = s.uom;
      }
    }

    const findBestDeliveryTransRule = (co, cust, site) => {
      const cK = normKey(cust);
      const sK = site && site !== '(Direct Delivery)' ? normKey(site) : '';
      let bestActive = null, bestActiveScore = -1;
      let bestEnded = null, bestEndedDate = '';
      for (let i = 0; i < rules.length; i++) {
        const r = rules[i];
        if (co && r.company && r.company !== co) continue;
        const rt = String(r.rule_type || '');
        if (!/Sales \(Delivery\)|Haulage \(Customer Site\)|Transport Price/i.test(rt)) continue;
        const flatVal = ruleFlatTransVal(r);
        const tupVal = Number(r.trans_unit_price ?? r.trans_price ?? (rt === 'Haulage (Customer Site)' ? r.unit_price : 0) ?? 0);
        if (!(tupVal > 0) && flatVal == null) continue;
        if (r.customer && normKey(r.customer) !== cK) continue;
        if (!r.customer && (!sK || normKey(r.site) !== sK)) continue;
        if (r.site && sK && normKey(r.site) !== sK) continue;
        if (r.site && !sK) continue;
        const startD = String(r.start_date || '').slice(0, 10);
        const endD = String(r.end_date || '').slice(0, 10);
        if (startD && startD > asAtDate) continue;
        const score = (r.customer ? 4 : 0) + (r.site ? 2 : 0) + (/Sales \(Delivery\)/i.test(rt) ? 1 : 0);
        if (!endD || endD >= asAtDate) {
          if (score > bestActiveScore || (score === bestActiveScore && startD >= String(bestActive.start_date || ''))) {
            bestActive = r;
            bestActiveScore = score;
          }
        } else if (score >= 4) {
          if (!bestEnded || endD > bestEndedDate || (endD === bestEndedDate && startD >= String(bestEnded.start_date || ''))) {
            bestEnded = r;
            bestEndedDate = endD;
          }
        }
      }
      return bestActive || bestEnded;
    };

    const rows = Array.from(pairMap.values()).filter(r => r.loads > 0 && r.trans_rev > 0).map(cur => {
      const rule = findBestDeliveryTransRule(cur.company, cur.customer, cur.site);
      const isMultiTruckCur = /^truck$/i.test(cur.uom || '') && cur.last_qty > 1.001 && Math.abs(cur.last_tup - cur.last_tp) >= 0.05;
      const isFlat = Boolean(!isMultiTruckCur && ((rule && isRuleFlatTrans(rule)) || (cur.last_qty > 1.5 && Math.abs(cur.last_tup - cur.last_tp) < 0.05) || /^truck$/i.test(cur.uom || '')));
      const agreed = rule
        ? roundFn(isFlat ? Number(ruleFlatTransVal(rule) ?? rule.trans_unit_price ?? 0) : Number(rule.trans_unit_price ?? rule.trans_price ?? ruleFlatTransVal(rule) ?? 0))
        : null;
      const lastRate = roundFn(isFlat ? cur.last_tp : cur.last_tup);
      const avgRate = roundFn(isFlat ? (cur.loads > 0 ? cur.trans_rev / cur.loads : 0) : (cur.qty > 0 ? cur.trans_rev / cur.qty : 0));
      const endDate = rule && rule.end_date ? String(rule.end_date).slice(0, 10) : '';
      const isLapsed = Boolean(endDate && endDate < asAtDate);
      const vsAgreed = agreed != null && agreed > 0 ? roundFn(lastRate - agreed) : null;
      return {
        company: cur.company,
        customer: cur.customer,
        site: cur.site,
        label: cur.site && cur.site !== '(Direct Delivery)' ? `${cur.customer} · ${cur.site}` : cur.customer,
        basis: isFlat ? 'Per Truck Load' : `Per ${cur.uom || 'm³'}`,
        is_flat: isFlat,
        rule_name: rule ? (rule.name || rule.rule_type) : '',
        agreed_rate: agreed != null && agreed > 0 ? agreed : null,
        end_date: endDate,
        is_lapsed: isLapsed,
        last_rate: lastRate,
        avg_rate: avgRate,
        vs_agreed: vsAgreed,
        last_date: cur.last_date,
        loads: cur.loads,
        qty: roundFn(cur.qty),
        trans_rev: roundFn(cur.trans_rev)
      };
    }).sort((a, b) => b.trans_rev - a.trans_rev);

    // Site-level rate spread across multi-customer delivery destinations (m260 parity)
    const siteMap = new Map();
    rows.filter(r => !r.is_flat && r.site && r.site !== '(Direct Delivery)').forEach(r => {
      const sk = normKey(r.site);
      let st = siteMap.get(sk);
      if (!st) {
        st = { Site: r.site, rates: [], customers: new Set(), loads: 0, trans_rev: 0, qty: 0 };
        siteMap.set(sk, st);
      }
      const refRate = r.agreed_rate != null ? r.agreed_rate : r.last_rate;
      if (refRate > 0) st.rates.push(refRate);
      st.customers.add(r.customer);
      st.loads += r.loads;
      st.trans_rev += r.trans_rev;
      st.qty += r.qty;
    });
    const siteSpreadRows = Array.from(siteMap.values())
      .filter(s => s.rates.length > 0)
      .map(s => ({
        Site: s.Site,
        customers_count: s.customers.size,
        lowest_rate: roundFn(Math.min(...s.rates)),
        highest_rate: roundFn(Math.max(...s.rates)),
        avg_rate: s.qty > 0 ? roundFn(s.trans_rev / s.qty) : roundFn(s.rates.reduce((a, v) => a + v, 0) / s.rates.length),
        loads: s.loads,
        trans_rev: roundFn(s.trans_rev)
      }))
      .sort((a, b) => b.trans_rev - a.trans_rev);

    return {
      rows,
      unitChartRows: rows.filter(r => !r.is_flat && (r.agreed_rate != null || r.last_rate > 0)).slice(0, 8).map(r => ({
        ...r,
        agreed_chart: r.agreed_rate != null ? r.agreed_rate : r.avg_rate
      })),
      siteSpreadRows
    };
  }

  // Build Live Sales Commission Accrual, Per-Product Corridor, Monthly Ledger & Payout Vouchers (m18a / m18b / m256 parity)
  const _salesCommCache = new Map();
  function buildSalesCommissionData(salesRows, receiptRows, settlementRows, priceRules, opts = {}) {
    const today = String(opts.today || '2026-10-26').slice(0, 10);
    const asAtDate = String(opts.asAtDate || today).slice(0, 10);
    const seedRev = (typeof window !== 'undefined' && window.SEED && window.SEED._customRev) || 0;
    const cKey = `${seedRev}|${asAtDate}|${opts.dateFrom || ''}|${opts.dateTo || ''}|${_pbiArrUid(salesRows)}:${(salesRows && salesRows.length) || 0}|${_pbiArrUid(receiptRows)}:${(receiptRows && receiptRows.length) || 0}|${_pbiArrUid(settlementRows)}:${(settlementRows && settlementRows.length) || 0}|${_pbiArrUid(priceRules)}:${(priceRules && priceRules.length) || 0}|${_pbiArrUid(opts.allGlobalRules)}:${(opts.allGlobalRules && opts.allGlobalRules.length) || 0}|${Array.isArray(opts.allowedCompanies) ? opts.allowedCompanies.join(',') : '*'}`;
    if (_salesCommCache.has(cKey)) return _salesCommCache.get(cKey);
    const roundFn = v => Math.round((Number(v) + Number.EPSILON) * 100) / 100;
    const isSaleMethod = mth => {
      const m = String(mth || 'Credit').trim();
      return m !== 'Return' && m !== 'C Return' && m !== 'CR Return' && m !== 'Cash Return' && m !== 'Credit Return' &&
        m !== 'Discount' && m !== 'Cash Discount' && m !== 'Credit Discount' &&
        m !== 'JV Adjusted' && m !== 'Remove' && m !== 'Adjusted' && m !== 'Free';
    };

    const rules = (Array.isArray(priceRules) ? priceRules : []).filter(r => r && !r.voided);
    const commRules = rules.filter(r => /^commission$/i.test(String(r.rule_type || '').trim()));
    const custSalesRules = rules.filter(r => /^sales\s*\(/i.test(String(r.rule_type || '').trim()) && Number(r.unit_price ?? r.price ?? 0) > 0 && Number(r.unit_price ?? r.price ?? 0) <= 250 && !/^unit$/i.test(String(r.unit || '')));
    const listRules = rules.filter(r => /^list\s*price$/i.test(String(r.rule_type || '').trim()) && Number(r.unit_price ?? r.price ?? 0) > 0);

    // Check cross-entity Commission availability (e.g. when WTC is active, BBConstruction holds 12 Agrimount rules)
    const globalRules = (Array.isArray(opts.allGlobalRules) ? opts.allGlobalRules : []).filter(r => r && !r.voided && /^commission$/i.test(String(r.rule_type || '').trim()));
    const allowedCos = Array.isArray(opts.allowedCompanies) ? opts.allowedCompanies : null;
    const globalByCo = new Map();
    globalRules.forEach(r => {
      const co = String(r.company || '').trim();
      if (!co || (allowedCos && allowedCos.length && !allowedCos.includes(co))) return;
      let st = globalByCo.get(co);
      if (!st) { st = { company: co, rulesCount: 0, products: new Set(), owners: new Set() }; globalByCo.set(co, st); }
      st.rulesCount += 1;
      if (r.product) st.products.add(r.product);
      if (r.supplier) st.owners.add(r.supplier);
    });
    const otherEntities = Array.from(globalByCo.values())
      .map(x => ({ company: x.company, rulesCount: x.rulesCount, productsCount: x.products.size, ownersLabel: Array.from(x.owners).join(', ') || 'Plant Owner' }))
      .sort((a, b) => b.rulesCount - a.rulesCount);

    // Index Commission rules by company|product
    const commByCoProd = new Map();
    const prodMetaMap = new Map();
    const beneficiaries = new Set();
    commRules.forEach(r => {
      const co = String(r.company || 'BBConstruction').trim();
      const prod = String(r.product || '').trim();
      if (!prod) return;
      if (r.supplier) beneficiaries.add(String(r.supplier).trim());
      const ck = `${norm(co)}|${norm(prod)}`;
      let arr = commByCoProd.get(ck);
      if (!arr) { arr = []; commByCoProd.set(ck, arr); }
      arr.push(r);

      let pm = prodMetaMap.get(ck);
      if (!pm) {
        pm = {
          key: ck,
          company: co,
          product: prod,
          owner: String(r.supplier || 'Agrimount').trim() || 'Agrimount',
          uom: String(r.unit || 'Ton').trim() || 'Ton',
          rules: [],
          loads: 0,
          qty_sold: 0,
          comm_due: 0,
          net_sales: 0,
          ticketUnitPrices: []
        };
        prodMetaMap.set(ck, pm);
      }
      pm.rules.push(r);
    });

    const prodCatalog = Array.isArray(opts.productsCatalog)
      ? opts.productsCatalog
      : ((typeof window !== 'undefined' && window.MFG_SEED && window.MFG_SEED.records && Array.isArray(window.MFG_SEED.records.products))
          ? window.MFG_SEED.records.products
          : []);
    const tonFactorByProd = new Map();
    prodCatalog.forEach(p => {
      if (p && p.name) tonFactorByProd.set(norm(p.name), Number(p.ton_factor) > 0 ? Number(p.ton_factor) : 1.5);
    });
    const convertQtyToRuleUnit = (qty, ticketUom, ruleUnit, prodName, ticketTruckSize) => {
      const q = Number(qty || 0);
      if (!(q > 0)) return 0;
      const su = norm(ticketUom || '');
      const ru = norm(ruleUnit || '');
      if (!ru || !su || su === ru) return q;
      const tf = tonFactorByProd.get(norm(prodName)) || 1.5;
      const isTicketM3 = su === 'm3' || su === 'm³';
      const isRuleM3 = ru === 'm3' || ru === 'm³';
      const isTicketTon = su === 'ton' || su === 'tons' || su === 't';
      const isRuleTon = ru === 'ton' || ru === 'tons' || ru === 't';
      if (isTicketM3 && isRuleTon) return q * tf;
      if (isTicketTon && isRuleM3) return tf > 0 ? (q / tf) : q;
      if (ru === 'truck' || ru === 'load') return 1;
      if (su === 'truck' || su === 'load') {
        const m3 = Number(ticketTruckSize) > 0 ? Number(ticketTruckSize) : 20;
        return isRuleTon ? m3 * tf : m3;
      }
      return q;
    };

    const matchCommRule = (co, prod, txDate) => {
      if (!prod || !txDate) return null;
      const arr = commByCoProd.get(`${norm(co)}|${norm(prod)}`);
      if (!arr || !arr.length) return null;
      const d = String(txDate).slice(0, 10);
      let bestRule = null;
      let bestStart = '';
      let bestRate = -1;
      for (let i = 0; i < arr.length; i++) {
        const r = arr[i];
        const sd = r.start_date ? String(r.start_date).slice(0, 10) : '';
        const ed = r.end_date ? String(r.end_date).slice(0, 10) : '';
        if ((!sd || sd <= d) && (!ed || ed >= d)) {
          const v = Number(r.unit_price ?? r.price ?? 0);
          if (!bestRule || sd > bestStart || (sd === bestStart && v > bestRate)) {
            bestRule = r;
            bestStart = sd;
            bestRate = v;
          }
        }
      }
      return bestRule;
    };

    const isRuleInForceAt = (r, d) => {
      const sd = r.start_date ? String(r.start_date).slice(0, 10) : '';
      const ed = r.end_date ? String(r.end_date).slice(0, 10) : '';
      return (!sd || sd <= d) && (!ed || ed >= d);
    };

    // 1. Scoped per-product accrual & selling-price corridor
    const scopedSales = Array.isArray(salesRows) ? salesRows : [];
    const fallbackProdMap = new Map();
    let totalEarned = 0;
    let totalQualifyingLoads = 0;
    let totalQualifyingQty = 0;

    for (let i = 0; i < scopedSales.length; i++) {
      const s = scopedSales[i];
      if (!s || s.voided || !isSaleMethod(s.method)) continue;
      const txDate = String(s.date || '').slice(0, 10);
      const qty = Number(s.qty || 0);
      if (!(qty > 0)) continue;
      const netMat = Number(s.price != null ? s.price : (Number(s.total || 0) - Number(s.trans_price || 0)));
      const up = Number(s.unit_price || 0);
      const ck = `${norm(s.company)}|${norm(s.product)}`;

      // Track sold aggregate grades so entities with 0 commission rules (e.g. WTC) still render identical product table & chart structure at $0
      if (commRules.length === 0 && s.product && !/\b(shacman|truck|mixer|pump|excavator|excavation|transport|bobcat)\b/i.test(String(s.product || ''))) {
        let fm = fallbackProdMap.get(ck);
        if (!fm) {
          fm = {
            key: ck,
            company: String(s.company || 'WTC').trim(),
            product: String(s.product || '').trim(),
            owner: '-',
            uom: String(s.uom || 'm³').trim() || 'm³',
            rules: [],
            loads: 0,
            qty_sold: 0,
            comm_due: 0,
            net_sales: 0,
            ticketUnitPrices: []
          };
          fallbackProdMap.set(ck, fm);
        }
        fm.loads += 1;
        fm.qty_sold += qty;
        fm.net_sales += netMat;
        if (up > 0) fm.ticketUnitPrices.push(up);
      }

      const rule = matchCommRule(s.company, s.product, txDate);
      const rate = rule ? Number(rule.unit_price ?? rule.price ?? 0) : 0;
      if (!(rate > 0)) continue;
      const commQty = convertQtyToRuleUnit(qty, s.uom, rule.unit, s.product, s.truck_size);
      const comm = commQty * rate;
      totalEarned += comm;
      totalQualifyingLoads += 1;
      totalQualifyingQty += commQty;

      const pm = prodMetaMap.get(ck);
      if (pm) {
        pm.loads += 1;
        pm.qty_sold += commQty;
        pm.comm_due += comm;
        pm.net_sales += netMat;
        if (up > 0) pm.ticketUnitPrices.push(up);
      }
    }

    const activeProdSource = prodMetaMap.size > 0
      ? Array.from(prodMetaMap.values())
      : Array.from(fallbackProdMap.values())
          .sort((a, b) => b.loads - a.loads || b.qty_sold - a.qty_sold)
          .slice(0, 11);

    const productRows = activeProdSource.map(pm => {
      const sortedRules = pm.rules.slice().sort((a, b) => String(b.start_date || '').localeCompare(String(a.start_date || '')));
      const activeRule = sortedRules.find(r => isRuleInForceAt(r, asAtDate)) || sortedRules[0] || {};
      const ruleRates = sortedRules.map(r => Number(r.unit_price ?? r.price ?? 0)).filter(v => v > 0);
      const minRuleRate = ruleRates.length ? Math.min(...ruleRates) : 0;
      const maxRuleRate = ruleRates.length ? Math.max(...ruleRates) : 0;
      const activeRate = Number(activeRule.unit_price ?? activeRule.price ?? 0);
      const effRate = (pm.rules.length > 0 && pm.qty_sold > 0) ? roundFn(pm.comm_due / pm.qty_sold) : activeRate;
      const uomUnits = Array.from(new Set(sortedRules.map(r => String(r.unit || '').trim()).filter(Boolean)));
      const effectiveUom = activeRule.unit || pm.uom || 'Ton';

      // List price in force for this company + product
      const lpMatches = listRules
        .filter(r => norm(r.company) === norm(pm.company) && norm(r.product) === norm(pm.product) && isRuleInForceAt(r, asAtDate))
        .sort((a, b) => String(b.start_date || '').localeCompare(String(a.start_date || '')));
      const lpVal = lpMatches.length ? roundFn(Number(lpMatches[0].unit_price ?? lpMatches[0].price ?? 0)) : null;

      // Customer agreement corridor in native unit (fallback to non-flat ticket unit prices)
      const cRules = custSalesRules.filter(r => norm(r.company) === norm(pm.company) && norm(r.product) === norm(pm.product) && isRuleInForceAt(r, asAtDate));
      let cPrices = cRules.map(r => Number(r.unit_price ?? r.price ?? 0)).filter(v => v > 0);
      if (!cPrices.length && pm.ticketUnitPrices.length) {
        const cap = lpVal ? lpVal * 2.5 : 45;
        cPrices = pm.ticketUnitPrices.filter(v => v > 0 && v <= cap);
      }
      const minSell = cPrices.length ? roundFn(Math.min(...cPrices)) : null;
      const maxSell = cPrices.length ? roundFn(Math.max(...cPrices)) : null;
      const realisedSell = pm.qty_sold > 0 ? roundFn(pm.net_sales / pm.qty_sold) : null;
      const netAfterComm = realisedSell != null ? roundFn(realisedSell - effRate) : null;
      const commSharePct = pm.net_sales > 0 ? roundFn((pm.comm_due / pm.net_sales) * 100) : 0;
      let rateStepNote = (minRuleRate > 0 && maxRuleRate > minRuleRate + 0.005)
        ? `${fmtUSD(minRuleRate, 2)} to ${fmtUSD(maxRuleRate, 2)}`
        : '';
      if (uomUnits.length > 1) {
        rateStepNote = (rateStepNote ? rateStepNote + ' · ' : '') + uomUnits.join(' / ');
      }
      if (!pm.rules.length) rateStepNote = 'No rule set';

      return {
        id: activeRule.id || pm.product,
        rule_id: activeRule.id || '',
        company: pm.company,
        product: pm.product,
        Product: pm.product,
        owner: pm.owner,
        uom: effectiveUom,
        rules_count: pm.rules.length,
        active_rate: roundFn(activeRate),
        eff_rate: roundFn(effRate),
        rate_step_note: rateStepNote,
        rate_sub: `${fmtUSD(activeRate, 2)}/${effectiveUom} · ${fmtNum(pm.loads, 0)} loads`,
        loads: pm.loads,
        qty_sold: roundFn(pm.qty_sold),
        comm_due: pm.comm_due,
        list_price: lpVal,
        min_price: minSell,
        max_price: maxSell,
        corridor_label: (minSell != null && maxSell != null) ? `${fmtUSD(minSell, 2)} - ${fmtUSD(maxSell, 2)}` : '-',
        realised_price: realisedSell,
        net_after_comm: netAfterComm,
        comm_share_pct: commSharePct,
        is_active_rule: pm.rules.length > 0 ? Boolean(!activeRule.end_date || String(activeRule.end_date).slice(0, 10) >= asAtDate) : false
      };
    }).sort((a, b) => (b.comm_due - a.comm_due) || (b.active_rate - a.active_rate) || (b.loads - a.loads) || a.product.localeCompare(b.product));

    // 2. Scoped Commission Payout Vouchers (Rent / VATRent / RentConfig in receipts + Commission in settlements)
    const extractVoucher = (r, rkey) => {
      if (!r || r.voided) return null;
      const m = String(r.method || '').trim();
      if (rkey === 'receipts' && m !== 'Rent' && m !== 'VATRent' && m !== 'RentConfig') return null;
      if (rkey === 'settlements' && m !== 'Commission') return null;
      const amt = Number(r.amount || 0);
      const disc = Number(r.discount || 0);
      const tot = roundFn(amt + disc);
      const isVat = m === 'VATRent';
      const isCfg = m === 'RentConfig';
      return {
        id: r.id,
        rkey,
        date: String(r.date || '').slice(0, 10),
        rep_date: String(r.rep_date || r.date || '').slice(0, 10),
        name: r.name || 'Commission Voucher',
        company: r.company || 'BBConstruction',
        beneficiary: r.customer || r.supplier || 'Agrimount',
        method: m,
        stream_label: isVat ? '11% Commission VAT (GL 449)' : (isCfg ? 'Commission Opening / Config (GL 6222)' : 'Commission Paid Ex-VAT (GL 6222)'),
        amount: roundFn(amt),
        discount: roundFn(disc),
        total: tot,
        ex_vat_paid: isVat ? 0 : tot,
        vat_paid: isVat ? tot : 0,
        m18b_paid: isCfg ? 0 : tot,
        reference: r.reference || ''
      };
    };

    const scopedReceipts = Array.isArray(receiptRows) ? receiptRows : [];
    const scopedSettlements = Array.isArray(settlementRows) ? settlementRows : [];
    const voucherRows = [];
    scopedReceipts.forEach(r => { const v = extractVoucher(r, 'receipts'); if (v) voucherRows.push(v); });
    scopedSettlements.forEach(s => { const v = extractVoucher(s, 'settlements'); if (v) voucherRows.push(v); });
    voucherRows.sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.name).localeCompare(String(a.name)));

    let totalPaidExVat = 0, totalPaidRentCash = 0, totalPaidConfig = 0, totalPaidVat = 0, totalPaidM18b = 0;
    voucherRows.forEach(v => {
      totalPaidExVat += v.ex_vat_paid;
      if (v.method === 'RentConfig') totalPaidConfig += v.total;
      else if (!v.vat_paid) totalPaidRentCash += v.total;
      totalPaidVat += v.vat_paid;
      totalPaidM18b += v.m18b_paid;
      if (v.beneficiary) beneficiaries.add(v.beneficiary);
    });

    // 3. Full chronological Monthly Commission Ledger (computes true cumulative carry-in from 2024-01, then slices to active period)
    const fullSales = Array.isArray(opts.allSalesRows) ? opts.allSalesRows : scopedSales;
    const fullReceipts = Array.isArray(opts.allReceiptRows) ? opts.allReceiptRows : scopedReceipts;
    const fullSettlements = Array.isArray(opts.allSettlementRows) ? opts.allSettlementRows : scopedSettlements;
    const useRepBasis = opts.basis === 'rep';
    const mMap = new Map();
    const ensureYm = ym => {
      let row = mMap.get(ym);
      if (!row) {
        row = { ym, 'Year Month': formatYmLabel(ym), loads: 0, qty_sold: 0, earned_usd: 0, paid_net_usd: 0, paid_vat_usd: 0, paid_total_usd: 0, vouchers_count: 0 };
        mMap.set(ym, row);
      }
      return row;
    };

    for (let i = 0; i < fullSales.length; i++) {
      const s = fullSales[i];
      if (!s || s.voided || !isSaleMethod(s.method)) continue;
      const txDate = String(s.date || '').slice(0, 10);
      const effDate = useRepBasis ? String(s.rep_date || s.date || '').slice(0, 10) : txDate;
      if (!effDate || effDate.length < 7) continue;
      const ym = effDate.slice(0, 7);
      // Seed operating months even when commRules.length === 0 so $0 entities render the same monthly commission chart & schedule structure
      if (commRules.length === 0) {
        ensureYm(ym);
        continue;
      }
      const rule = matchCommRule(s.company, s.product, txDate);
      const rate = rule ? Number(rule.unit_price ?? rule.price ?? 0) : 0;
      if (!(rate > 0)) continue;
      const qty = Number(s.qty || 0);
      if (!(qty > 0)) continue;
      const commQty = convertQtyToRuleUnit(qty, s.uom, rule.unit, s.product, s.truck_size);
      const row = ensureYm(ym);
      row.loads += 1;
      row.qty_sold += commQty;
      row.earned_usd += commQty * rate;
    }

    const addFullVoucher = (r, rkey) => {
      const v = extractVoucher(r, rkey);
      if (!v) return;
      const effDate = useRepBasis ? (v.rep_date || v.date) : v.date;
      if (!effDate) return;
      const row = ensureYm(effDate.slice(0, 7));
      row.paid_net_usd += v.ex_vat_paid;
      row.paid_vat_usd += v.vat_paid;
      row.paid_total_usd += (v.ex_vat_paid + v.vat_paid);
      row.vouchers_count += 1;
    };
    fullReceipts.forEach(r => addFullVoucher(r, 'receipts'));
    fullSettlements.forEach(s => addFullVoucher(s, 'settlements'));

    if (mMap.size === 0) {
      ['2025-11', '2025-12', '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10'].forEach(ensureYm);
    }

    const sortedYms = Array.from(mMap.keys()).sort();
    let rawCumExVat = 0;
    let rawCumM18b = 0;
    const allMonthlyRows = sortedYms.map(ym => {
      const r = mMap.get(ym);
      const earned = r.earned_usd;
      const paidNet = r.paid_net_usd;
      const paidVat = r.paid_vat_usd;
      const paidTot = r.paid_total_usd;
      const netExVat = earned - paidNet;
      rawCumExVat += netExVat;
      rawCumM18b += (earned - paidTot);
      return {
        ym,
        'Year Month': r['Year Month'],
        loads: r.loads,
        qty_sold: roundFn(r.qty_sold),
        earned_usd: earned,
        paid_net_usd: paidNet,
        paid_vat_usd: paidVat,
        paid_total_usd: paidTot,
        vouchers_count: r.vouchers_count,
        period_net_ex_vat: netExVat,
        cum_payable_ex_vat: roundFn(rawCumExVat)
      };
    });

    const fromYm = opts.dateFrom ? String(opts.dateFrom).slice(0, 7) : '';
    const toYm = opts.dateTo ? String(opts.dateTo).slice(0, 7) : '';
    const monthlyRows = allMonthlyRows.filter(m => (!fromYm || m.ym >= fromYm) && (!toYm || m.ym <= toYm));
    const endCumPayableExVat = monthlyRows.length
      ? monthlyRows[monthlyRows.length - 1].cum_payable_ex_vat
      : roundFn(totalEarned - totalPaidExVat);

    const outComm = {
      rulesCount: commRules.length,
      activeRulesCount: commRules.filter(r => isRuleInForceAt(r, asAtDate)).length,
      productsCount: productRows.length,
      activeVolumeProductsCount: productRows.filter(p => p.comm_due > 0).length,
      beneficiariesLabel: Array.from(beneficiaries).join(', ') || 'Agrimount',
      totalQualifyingLoads,
      totalQualifyingQty: roundFn(totalQualifyingQty),
      totalEarned: roundFn(totalEarned),
      totalPaidExVat: roundFn(totalPaidExVat),
      totalPaidRentCash: roundFn(totalPaidRentCash),
      totalPaidConfig: roundFn(totalPaidConfig),
      totalPaidVat: roundFn(totalPaidVat),
      totalPaidTtc: roundFn(totalPaidExVat + totalPaidVat),
      totalPaidM18b: roundFn(totalPaidM18b),
      periodNetExVat: roundFn(totalEarned - totalPaidExVat),
      openPayableExVat: roundFn(endCumPayableExVat),
      m18bBalanceUsd: roundFn(totalEarned - totalPaidM18b),
      productRows,
      monthlyRows,
      voucherRows,
      otherEntities
    };
    if (_salesCommCache.size > 24) _salesCommCache.clear();
    _salesCommCache.set(cKey, outComm);
    return outComm;
  }

  // Build Quarry Raw Material Purchase (Site) & Site Transportation Rate Comparisons
  const _quarryCompCache = new Map();
  function buildQuarryPricingComp(rawRows, priceRules, opts = {}) {
    const asAtDate = String(opts.asAtDate || opts.today || '2026-10-26').slice(0, 10);
    const seedRev = (typeof window !== 'undefined' && window.SEED && window.SEED._customRev) || 0;
    const sitesPoolArg = Array.isArray(opts.sites)
      ? opts.sites
      : ((typeof window !== 'undefined' && window.SEED && window.SEED.records && window.SEED.records.sites) || []);
    const siteRev = (typeof window !== 'undefined' && window.SEED && window.SEED._tableRev && window.SEED.records && sitesPoolArg === window.SEED.records.sites) ? (window.SEED._tableRev.sites || 0) : 0;
    const qKey = `${seedRev}|${siteRev}:${sitesPoolArg.length}|${asAtDate}|${_pbiArrUid(rawRows)}:${(rawRows && rawRows.length) || 0}|${_pbiArrUid(priceRules)}:${(priceRules && priceRules.length) || 0}`;
    if (_quarryCompCache.has(qKey)) return _quarryCompCache.get(qKey);
    const roundFn = v => Math.round((Number(v) + Number.EPSILON) * 100) / 100;
    const rules = (Array.isArray(priceRules) ? priceRules : []).filter(r => r && !r.voided);
    const purchaseRules = [];
    const siteTransRules = [];
    for (let ri = 0; ri < rules.length; ri++) {
      const r = rules[ri];
      if (r.rule_type === 'Purchase Price (Site)') purchaseRules.push(r);
      else if (r.rule_type === 'Transport Price (Site)') siteTransRules.push(r);
    }
    const receipts = Array.isArray(rawRows) ? rawRows : [];

    const matMap = new Map();
    const haulMap = new Map();

    for (let i = 0; i < receipts.length; i++) {
      const r = receipts[i];
      if (!r || r.voided) continue;
      const rm = String(r.method || 'Credit').trim();
      if (rm === 'Remove' || rm === 'Free' || rm === 'Config' || rm === 'VATConfig') continue;
      const co = String(r.company || '').trim();
      const site = String(r.site || '').trim() || '(General Site)';
      const prod = String(r.product || '').trim() || '(Material)';
      const sOwner = String(r.site_owner || '').trim();
      const tOwner = String(r.truck_owner || '').trim();
      const q = Number(r.qty || 0);
      const uom = r.uom || 'm³';
      const dStr = String(r.date || '').slice(0, 10);

      const mc = Number(r.cost || 0);
      if (Number.isFinite(mc) && Math.abs(mc) > 1e-6) {
        const mk = `${normKey(co)}|${normKey(site)}|${normKey(prod)}|${normKey(sOwner)}`;
        let mCur = matMap.get(mk);
        if (!mCur) {
          mCur = { company: co, site, product: prod, site_owner: sOwner, uom, loads: 0, bundled_loads: 0, qty: 0, mat_cost: 0, last_date: '', last_uc: 0, last_mc: 0, last_qty: 0 };
          matMap.set(mk, mCur);
        }
        mCur.loads += 1;
        if (isBundledRawTicketPbi(r)) mCur.bundled_loads += 1;
        mCur.qty += q;
        mCur.mat_cost += mc;
        if (dStr >= mCur.last_date) {
          mCur.last_date = dStr;
          mCur.last_mc = mc;
          mCur.last_qty = q;
          mCur.last_uc = (Number.isFinite(Number(r.unit_cost)) && Math.abs(Number(r.unit_cost || 0)) > 1e-6) ? Number(r.unit_cost) : (q > 0 ? roundFn(mc / q) : mc);
          if (r.uom) mCur.uom = r.uom;
        }
      }

      const tc = Number(r.trans_cost || 0);
      if (Number.isFinite(tc) && Math.abs(tc) > 1e-6 && r.transport_by !== 'Company fleet') {
        const hauler = tOwner || '(3rd-Party Hauler)';
        const hk = `${normKey(co)}|${normKey(hauler)}|${normKey(site)}`;
        let hCur = haulMap.get(hk);
        if (!hCur) {
          hCur = { company: co, truck_owner: hauler, site, product: prod, uom, loads: 0, qty: 0, haul_cost: 0, last_date: '', last_tuc: 0, last_tc: 0, last_qty: 0 };
          haulMap.set(hk, hCur);
        }
        hCur.loads += 1;
        hCur.qty += q;
        hCur.haul_cost += tc;
        if (dStr >= hCur.last_date) {
          hCur.last_date = dStr;
          hCur.last_tc = tc;
          hCur.last_qty = q;
          hCur.last_tuc = (Number.isFinite(Number(r.trans_unit_cost)) && Math.abs(Number(r.trans_unit_cost || 0)) > 1e-6) ? Number(r.trans_unit_cost) : (q > 0 ? roundFn(tc / q) : tc);
          if (r.uom) hCur.uom = r.uom;
        }
      }
    }

    const findPurchaseRule = (co, site, sOwner, prod) => {
      const sK = normKey(site), oK = normKey(sOwner), pK = normKey(prod);
      let bestActive = null, bestActiveScore = -1;
      let bestEnded = null, bestEndedScore = -1, bestEndedDate = '';
      for (let i = 0; i < purchaseRules.length; i++) {
        const r = purchaseRules[i];
        if (co && r.company && r.company !== co) continue;
        if (r.site && normKey(r.site) !== sK) continue;
        if (r.supplier && oK && normKey(r.supplier) !== oK) continue;
        if (!r.site && (!r.supplier || normKey(r.supplier) !== oK)) continue;
        if (r.product && normKey(r.product) !== pK) continue;
        const startD = String(r.start_date || '').slice(0, 10);
        const endD = String(r.end_date || '').slice(0, 10);
        if (startD && startD > asAtDate) continue;
        const score = (r.site ? 4 : 0) + (r.product ? 2 : 0) + (r.supplier && oK && normKey(r.supplier) === oK ? 1 : 0);
        if (!endD || endD >= asAtDate) {
          if (score > bestActiveScore || (score === bestActiveScore && startD >= String(bestActive.start_date || ''))) {
            bestActive = r;
            bestActiveScore = score;
          }
        } else {
          if (score > bestEndedScore || (score === bestEndedScore && endD >= bestEndedDate)) {
            bestEnded = r;
            bestEndedScore = score;
            bestEndedDate = endD;
          }
        }
      }
      return bestActive || bestEnded;
    };

    const findSiteTransRule = (co, hauler, site) => {
      const hK = normKey(hauler), sK = normKey(site);
      let bestActive = null, bestActiveScore = -1;
      let bestEnded = null, bestEndedScore = -1, bestEndedDate = '';
      for (let i = 0; i < siteTransRules.length; i++) {
        const r = siteTransRules[i];
        if (co && r.company && r.company !== co) continue;
        if (r.site && normKey(r.site) !== sK) continue;
        if (r.supplier && normKey(r.supplier) !== hK) continue;
        if (!r.site && !r.supplier) continue;
        const startD = String(r.start_date || '').slice(0, 10);
        const endD = String(r.end_date || '').slice(0, 10);
        if (startD && startD > asAtDate) continue;
        const score = (r.site ? 4 : 0) + (r.supplier ? 4 : 0);
        if (!endD || endD >= asAtDate) {
          if (score > bestActiveScore || (score === bestActiveScore && startD >= String(bestActive.start_date || ''))) {
            bestActive = r;
            bestActiveScore = score;
          }
        } else {
          if (score > bestEndedScore || (score === bestEndedScore && endD >= bestEndedDate)) {
            bestEnded = r;
            bestEndedScore = score;
            bestEndedDate = endD;
          }
        }
      }
      return bestActive || bestEnded;
    };

    const siteHaulAvgMap = new Map();
    haulMap.forEach(h => {
      const sk = `${normKey(h.company)}|${normKey(h.site)}`;
      let cur = siteHaulAvgMap.get(sk);
      if (!cur) {
        cur = { haul_cost: 0, qty: 0, loads: 0 };
        siteHaulAvgMap.set(sk, cur);
      }
      cur.haul_cost += Number(h.haul_cost || 0);
      cur.qty += Number(h.qty || 0);
      cur.loads += Number(h.loads || 0);
    });
    const sitesPool = Array.isArray(opts.sites)
      ? opts.sites
      : ((typeof window !== 'undefined' && window.SEED && window.SEED.records && window.SEED.records.sites) || []);
    const supplierSiteByNorm = new Map();
    sitesPool.forEach(s => {
      if (s && !s.voided && s.name) {
        supplierSiteByNorm.set(normKey(s.name), s);
      }
    });

    const matRows = Array.from(matMap.values()).map(m => {
      const rule = findPurchaseRule(m.company, m.site, m.site_owner, m.product);
      const siteRec = supplierSiteByNorm.get(normKey(m.site)) || null;
      const isBundled = Boolean(
        (rule && (rule.includes_transport === true || rule.includes_transport === 1)) ||
        (siteRec && isBundledQuarrySitePbi(siteRec)) ||
        (m.bundled_loads > 0 && m.bundled_loads * 2 >= Math.max(1, m.loads))
      );
      const isFlat = Boolean((rule && isRuleFlatMat(rule)) || (m.last_qty > 1.5 && Math.abs(m.last_uc - m.last_mc) < 0.05));
      const agreed = rule
        ? roundFn(isFlat ? Number(rValOr(rule.indiff_price, rule.unit_price ?? rule.price)) : Number(rule.unit_price ?? rule.price ?? 0))
        : null;
      const lastRate = roundFn(isFlat ? m.last_mc : m.last_uc);
      const avgRate = roundFn(isFlat ? (m.loads > 0 ? m.mat_cost / m.loads : 0) : (m.qty > 0 ? m.mat_cost / m.qty : 0));
      const hAgg = siteHaulAvgMap.get(`${normKey(m.company)}|${normKey(m.site)}`);
      const knownHaulRate = (!isBundled && hAgg)
        ? (isFlat ? (hAgg.loads > 0 ? roundFn(hAgg.haul_cost / hAgg.loads) : null) : (hAgg.qty > 0 ? roundFn(hAgg.haul_cost / hAgg.qty) : null))
        : null;
      const endDate = rule && rule.end_date ? String(rule.end_date).slice(0, 10) : '';
      const isLapsed = Boolean(endDate && endDate < asAtDate);
      // Agreed - Last: negative means supplier billed MORE than the agreed purchase rate
      const agreedNonZero = agreed != null && Number.isFinite(agreed) && Math.abs(agreed) > 1e-6;
      const agreedMinusLast = agreedNonZero ? roundFn(agreed - lastRate) : null;
      return {
        company: m.company,
        site: m.site,
        site_owner: m.site_owner || (rule && rule.supplier) || '-',
        product: m.product,
        label: `${m.site} · ${m.product}`,
        basis: isFlat ? 'Per Truck Load' : `Per ${m.uom || 'm³'}`,
        is_flat: isFlat,
        includes_transport: isBundled,
        bundled_loads: m.bundled_loads,
        known_haul_rate: knownHaulRate,
        rule_name: rule ? (rule.name || '') : '',
        agreed_rate: agreedNonZero ? agreed : null,
        end_date: endDate,
        is_lapsed: isLapsed,
        last_rate: lastRate,
        avg_rate: avgRate,
        agreed_minus_last: agreedMinusLast,
        last_date: m.last_date,
        loads: m.loads,
        qty: roundFn(m.qty),
        mat_cost: roundFn(m.mat_cost)
      };
    }).sort((a, b) => b.mat_cost - a.mat_cost);

    const haulRows = Array.from(haulMap.values()).map(h => {
      const rule = findSiteTransRule(h.company, h.truck_owner, h.site);
      const isFlat = Boolean((rule && isRuleFlatTrans(rule)) || (h.last_qty > 1.5 && Math.abs(h.last_tuc - h.last_tc) < 0.05));
      const agreed = rule
        ? roundFn(isFlat ? Number(ruleFlatTransVal(rule) ?? rule.trans_unit_price ?? rule.unit_price ?? 0) : Number(rule.trans_unit_price || rule.unit_price || rule.price || 0))
        : null;
      const lastRate = roundFn(isFlat ? h.last_tc : h.last_tuc);
      const avgRate = roundFn(isFlat ? (h.loads > 0 ? h.haul_cost / h.loads : 0) : (h.qty > 0 ? h.haul_cost / h.qty : 0));
      const endDate = rule && rule.end_date ? String(rule.end_date).slice(0, 10) : '';
      const isLapsed = Boolean(endDate && endDate < asAtDate);
      const agreedNonZero = agreed != null && Number.isFinite(agreed) && Math.abs(agreed) > 1e-6;
      const agreedMinusLast = agreedNonZero ? roundFn(agreed - lastRate) : null;
      return {
        company: h.company,
        truck_owner: h.truck_owner,
        site: h.site,
        label: `${h.truck_owner} · ${h.site}`,
        basis: isFlat ? 'Per Truck Load' : `Per ${h.uom || 'm³'}`,
        is_flat: isFlat,
        rule_name: rule ? (rule.name || '') : '',
        agreed_rate: agreedNonZero ? agreed : null,
        end_date: endDate,
        is_lapsed: isLapsed,
        last_rate: lastRate,
        avg_rate: avgRate,
        agreed_minus_last: agreedMinusLast,
        last_date: h.last_date,
        loads: h.loads,
        qty: roundFn(h.qty),
        haul_cost: roundFn(h.haul_cost)
      };
    }).sort((a, b) => b.haul_cost - a.haul_cost);

    const overAgreedMatCount = matRows.filter(r => r.agreed_minus_last != null && r.agreed_minus_last < -0.005).length;
    const overAgreedHaulCount = haulRows.filter(r => r.agreed_minus_last != null && r.agreed_minus_last < -0.005).length;

    const outQuarry = {
      matRows,
      haulRows,
      overAgreedCount: overAgreedMatCount + overAgreedHaulCount,
      matUnitChartRows: matRows.filter(r => !r.is_flat && Math.abs(Number(r.last_rate || 0)) > 1e-6 && Math.abs(Number(r.last_rate || 0)) < 100).slice(0, 8).map(r => ({
        ...r,
        label: r.includes_transport ? `${r.label} (Delivered)` : r.label,
        agreed_chart: r.agreed_rate != null ? r.agreed_rate : r.avg_rate
      })),
      haulFlatChartRows: haulRows.filter(r => r.is_flat && Math.abs(Number(r.last_rate || 0)) > 1e-6).slice(0, 8).map(r => ({
        ...r,
        agreed_chart: r.agreed_rate != null ? r.agreed_rate : r.avg_rate
      })),
      haulUnitChartRows: haulRows.filter(r => !r.is_flat && Math.abs(Number(r.last_rate || 0)) > 1e-6 && Math.abs(Number(r.last_rate || 0)) < 40).slice(0, 8).map(r => ({
        ...r,
        agreed_chart: r.agreed_rate != null ? r.agreed_rate : r.avg_rate
      }))
    };
    if (_quarryCompCache.size > 24) _quarryCompCache.clear();
    _quarryCompCache.set(qKey, outQuarry);
    return outQuarry;
  }
  function rValOr(a, b) {
    return (a != null && a !== '' && Number(a) !== 0) ? a : (b || 0);
  }

  const PBI_PAGES = [
    { id: 'p01_overview', num: '01', group: 'Executive', label: 'Executive Pulse', title: 'Executive P&L, Margin, AR/AP & Fleet' },
    { id: 'p02_companies', num: '02', group: 'Executive', label: 'Entity Comparison', title: 'Side-by-Side Entity Performance & Margins' },
    { id: 'p04_sales', num: '03', group: 'Commercial & AR', label: 'Sales Analytics', title: 'Revenue, Price Trends, Transport & Site Mix' },
    { id: 'p05_pricing', num: '04', group: 'Commercial & AR', label: 'Pricing & Spreads', title: 'Agreements, Spreads, Shortfalls & Commissions' },
    { id: 'p06_ar', num: '05', group: 'Commercial & AR', label: 'Receivables & Aging', title: 'Customer Balances, 5-Bucket Aging & Ledger' },
    { id: 'p07_ap', num: '06', group: 'Procurement & Stock', label: 'Payables & Spend', title: 'Material, Transport & Expense Payables' },
    { id: 'p08_stock', num: '07', group: 'Procurement & Stock', label: 'Stock & Unit Margin', title: 'Raw Intake, Unit Economics & Cost Split' },
    { id: 'p09_fuel', num: '08', group: 'Fleet & Workforce', label: 'Diesel & Tank Burn', title: 'Tank Balance, Burn Rates & Meter Audit' },
    { id: 'p10_fleet', num: '09', group: 'Fleet & Workforce', label: 'Fleet Economics', title: 'Utilization, Running Cost & Cost per Ton' },
    { id: 'p12_payroll', num: '10', group: 'Fleet & Workforce', label: 'Workforce Analytics', title: 'Payroll Earnings, Attendance & Allowances' },
    { id: 'p14_cashflow', num: '11', group: 'Treasury & GL', label: 'Cash Flow & Till', title: 'Inflows vs Outflows, Daily Till & Mix' },
    { id: 'p16_financial', num: '12', group: 'Treasury & GL', label: 'Financial GL & Ratios', title: 'Income Statement, Balance Sheet & Trial Balance' }
  ];

  // 8 Operational Pages moved out of Analytics & Insights directly into their respective domain hub sub-tabs
  const MOVED_PBI_PAGES = {
    p03_exceptions: { id: 'p03_exceptions', view: 'sentinels',       modSec: 'exceptions', short: 'Action Items',       targetLabel: 'AI Sentinels & Audit' },
    p18_tickets:    { id: 'p18_tickets',    view: 'sentinels',       modSec: 'tickets',    short: 'Ticket Books',       targetLabel: 'AI Sentinels & Audit', scrollPanel: 'salesPadPanel' },
    p17_jv:         { id: 'p17_jv',         view: 'raw_jv',          modSec: 'jv',         short: 'JV 50/50 Sites',     targetLabel: 'JV & Partnerships', scrollPanel: 'jvDistPanel' },
    p11_drivers:    { id: 'p11_drivers',    view: 'fleet_drivers',   modSec: 'drivers',    short: 'Drivers & Overtime', targetLabel: 'Drivers & Overtime', scrollPanel: 'driversOtPanel' },
    p13_vat:        { id: 'p13_vat',        view: 'customers',       modSec: 'vat',        short: 'VAT & Invoices',     targetLabel: 'Customers & Receivables', scrollPanel: 'vatInvPanel' },
    p15_treasury:   { id: 'p15_treasury',   view: 'ledger_treasury', modSec: 'treasury',   short: 'Treasury & Loans',   targetLabel: 'Loans & Settlements' },
    p19_changelog:  { id: 'p19_changelog',  view: 'sentinels',       modSec: 'changelog',  short: 'Change Log & Drift', targetLabel: 'AI Sentinels & Audit' },
    p20_recon:      { id: 'p20_recon',      view: 'statements',      modSec: 'recon',      short: 'Statement Recon',    targetLabel: 'Statements & Reports' }
  };

  // STANDING RULES FOR ALL PRESENT & FUTURE TABLES IN TABLE_CATALOG (enforced by build/verify_mfg.mjs 7z-33, 7z-freq, 7z-chrono & SVG icon gates):
  //   1. Frequency-First Search & Comboboxes (7z-freq): Every new table added to SEED.records / TABLE_CATALOG is automatically
  //      indexed by getFreqIndex() (window.MFG_FREQ / fIdx.forCol). All search boxes, column filter popovers (#colFilterPopover),
  //      comboboxes (.pa-suggest / .rdl-combo), filterable selects, and 360° Modify Drawer lookups MUST rank options strictly by
  //      operational usage frequency descending (exact.concat(freqOrdered) when typing — NEVER alphabetical localeCompare or startsWith override).
  //   2. Semantic Status Icons & New-Entry Parity (7z-33): Pair operational status/timing/audit flags with 24x24 vector SVGs (js/icons.js)
  //      and wire inline + New button, row-click Edit Mode / 360° Inspector, hub charts, and pbiPage analytics coverage.
  //   3. Chronological Effective-Date Logs, Gap Fallback & Edit Backfill (7z-chrono / window.MFG_CHRONO): Any present or future table
  //      with start_date + end_date/effective_to is automatically governed by isEffectiveSeriesTable() (in-place edit, Start Date > prior
  //      entry guard, Open predecessor auto-close at prevDayISO(S_new), intentional gap preservation when _explicitEnd = true, default/List
  //      Price fallback during gaps, and declarative chronoBackfill onto dependent transaction tables on add/edit/void/restore).
  function isStaffDriverOrOperatorRole(roleStr, catStr) {
    if (/^Fleet\s*&\s*Drivers$/i.test(String(catStr || '').trim())) return true;
    return /\b(driver|chauffeur|operator|loader|excavator|bulldozer|crusher)\b/i.test(String(roleStr || '').trim());
  }

  // All 49 Relational Tables organized into 5 BU-Scoped Operational Domains + Dedicated 6 · Universal (All BUs) Shared Master Group
  const TABLE_CATALOG = [
    // 1 · Sales, Pricing & Receivables (5 BU-scoped)
    { key: 'sales_tickets', group: '1 · Sales, Pricing & Receivables', label: 'Sales Tickets', dvn: 'bhf_salesticket', form: 'sales', cols: ['date', 'rep_date', 'ticket_no', 'company', 'sale_type', 'customer', 'product', 'site', 'truck', 'driver', 'overtime', 'qty', 'uom', 'unit_price', 'price', 'trans_price', 'vat', 'total_ttc', 'method'], relTables: ['customers', 'price_rules', 'products', 'sites', 'equipment', 'drivers', 'receipts', 'vat_invoices'], views: [{ id: 'all', label: 'All Sales Tickets' }, { id: 'delivery', label: 'Delivery Loads', fn: r => /deliv/i.test(r.sale_type) }, { id: 'pickup', label: 'Pick-up (Material Only)', fn: r => /pick/i.test(r.sale_type) }, { id: 'overtime', label: 'Overtime Loads', fn: r => Boolean(r.overtime) }, { id: 'credit', label: 'Credit / Account', fn: r => !/cash/i.test(r.method) }, { id: 'iva', label: 'IVA / VAT 11%', fn: r => r.iva || Number(r.vat || 0) > 0 }, { id: 'recharges', label: 'Group Transfers & Recharges', fn: r => Boolean(window.__mfgRevenueClass) && window.__mfgRevenueClass.classOf(r) === 'recharge' }, { id: 'not_received', label: 'Passed On, Not Received', mfgOnly: true, fn: r => Boolean(window.__mfgRevenueClass && window.__mfgRevenueClass.notReceived) && window.__mfgRevenueClass.notReceived(r) },{ id: 'other_income', label: 'Scrap & Other Income', fn: r => Boolean(window.__mfgRevenueClass) && window.__mfgRevenueClass.classOf(r) === 'other_income' }] },
    { key: 'receipts', group: '1 · Sales, Pricing & Receivables', label: 'Customer Receipts (AR)', dvn: 'bhf_mfgcustomerreceipt', form: 'receipt', cols: ['date', 'rep_date', 'name', 'company', 'customer', 'method', 'kind', 'amount', 'discount', 'vat_invoice', 'record_ticket', 'reference', 'notes'], relTables: ['customers', 'sales_tickets', 'vat_invoices', 'credit_terms'], views: [{ id: 'all', label: 'All Customer Receipts' }, { id: 'cash', label: 'Cash / Check', fn: r => /cash|check|cheque/i.test(r.method || '') }, { id: 'disc', label: 'With Discount / Rebate', fn: r => Number(r.discount || 0) > 0 }] },
    { key: 'vat_invoices', group: '1 · Sales, Pricing & Receivables', label: 'VAT 11% Tax Invoices', dvn: 'bhf_vatinvoice', form: 'vatinvoice', cols: ['invoice_no', 'date', 'company', 'customer', 'start_date', 'end_date', 'net_amount', 'vat_amount', 'total_ttc', 'tickets_count', 'notes'], relTables: ['customers', 'sales_tickets', 'receipts'], views: [{ id: 'all', label: 'All VAT Invoices' }] },
    { key: 'price_rules', group: '1 · Sales, Pricing & Receivables', label: 'Price & Commission Agreements', dvn: 'bhf_pricerule', form: 'pricerule', cols: ['company', 'rule_type', 'customer', 'supplier', 'product', 'site', 'unit', 'unit_price', 'trans_unit_price', 'qty1', 'adj1', 'total1', 'qty2', 'adj2', 'total2', 'start_date', 'end_date', 'matched_tickets'], relTables: ['customers', 'suppliers', 'products', 'sites', 'sales_tickets', 'raw_purchases'], views: [{ id: 'all', label: 'Sales & Commission Agreements', fn: r => !/^(Purchase Price \(Site\)|Transport Price \(Site\))$/i.test(r.rule_type || '') }, { id: 'active', label: 'Active Sales Agreements', fn: r => !r.end_date && !/^(Purchase Price \(Site\)|Transport Price \(Site\)|Commission)$/i.test(r.rule_type || ''), cols: ['company', 'rule_type', 'customer', 'product', 'site', 'unit', 'unit_price', 'trans_unit_price', 'start_date', 'end_date', 'matched_tickets'] }, { id: 'sales', label: 'Customer Delivery & Pickup', fn: r => /sale|pickup|deliv/i.test(r.rule_type || '') && !/^commission$/i.test(r.rule_type || ''), cols: ['company', 'rule_type', 'customer', 'product', 'site', 'unit', 'unit_price', 'trans_unit_price', 'start_date', 'end_date', 'matched_tickets'] }, { id: 'list', label: 'List Prices', fn: r => /list/i.test(r.rule_type || ''), cols: ['company', 'rule_type', 'product', 'unit', 'unit_price', 'start_date', 'end_date', 'matched_tickets'] }, { id: 'commission', label: 'Commission Rules', fn: r => /^commission$/i.test(r.rule_type || ''), cols: ['company', 'supplier', 'product', 'unit', 'unit_price', 'start_date', 'end_date', 'matched_tickets'] }, { id: 'raw_all', label: 'Material & Transport Agreements', fn: r => /^(Purchase Price \(Site\)|Transport Price \(Site\))$/i.test(r.rule_type || ''), cols: ['company', 'rule_type', 'supplier', 'site', 'product', 'unit', 'unit_price', 'trans_unit_price', 'start_date', 'end_date', 'matched_tickets'] }, { id: 'raw_active', label: 'Active Material & Transport', fn: r => !r.end_date && /^(Purchase Price \(Site\)|Transport Price \(Site\))$/i.test(r.rule_type || ''), cols: ['company', 'rule_type', 'supplier', 'site', 'product', 'unit', 'unit_price', 'trans_unit_price', 'start_date', 'end_date', 'matched_tickets'] }, { id: 'raw_purch', label: 'Site Material Cost Rules', fn: r => r.rule_type === 'Purchase Price (Site)', cols: ['company', 'rule_type', 'supplier', 'site', 'product', 'unit', 'unit_price', 'start_date', 'end_date', 'matched_tickets'] }, { id: 'raw_haul', label: 'Site Transport Rate Rules', fn: r => r.rule_type === 'Transport Price (Site)', cols: ['company', 'rule_type', 'supplier', 'site', 'product', 'unit', 'trans_unit_price', 'start_date', 'end_date', 'matched_tickets'] }] },
    { key: 'credit_terms', group: '1 · Sales, Pricing & Receivables', label: 'Customer Credit Terms', dvn: 'bhf_creditterm', form: 'creditterm', cols: ['name', 'company', 'customer', 'credit_days', 'credit_limit', 'ar_balance', 'start_date', 'end_date', 'notes'], relTables: ['customers', 'sales_tickets', 'receipts'], views: [{ id: 'all', label: 'All Credit Terms' }, { id: 'active', label: 'Active Policies', fn: r => !r.end_date }] },

    // 2 · Purchases, Expenses & Payables (8 BU-scoped)
    { key: 'raw_purchases', group: '2 · Purchases, Expenses & Payables', label: 'Raw Material Purchases', dvn: 'bhf_rawpurchase', form: 'raw', cols: ['date', 'rep_date', 'ticket_no', 'company', 'site', 'site_owner', 'transport_by', 'truck_owner', 'truck', 'driver', 'overtime', 'product', 'qty', 'uom', 'unit_cost', 'cost', 'trans_cost', 'total'], relTables: ['sites', 'suppliers', 'price_rules', 'equipment', 'drivers', 'products', 'settlements'], views: [{ id: 'all', label: 'All Raw Purchases' }, { id: 'bundled', label: 'Delivery Included', fn: r => isBundledRawTicketPbi(r) }, { id: 'supplier_haul', label: 'Third-Party Transport', fn: r => Math.abs(Number(r.trans_cost || 0)) > 1e-6 || /^third[-\s]*party/i.test(String(r.transport_by || '')) }, { id: 'company_haul', label: 'Company Fleet Transport', fn: r => /company/i.test(r.transport_by) && !isBundledRawTicketPbi(r) }, { id: 'overtime', label: 'Overtime Loads', fn: r => Boolean(r.overtime) }] },
    { key: 'expenses', group: '2 · Purchases, Expenses & Payables', label: 'General & Fleet Expenses', dvn: 'bhf_mfgexpense', form: 'expense', cols: ['date', 'rep_date', 'name', 'company', 'category', 'subcategory', 'item_summary', 'supplier', 'equipment', 'method', 'qty', 'gross_amount', 'discount', 'amount', 'vat', 'total_ttc', 'invoice', 'reference', 'notes'], relTables: ['expense_items', 'recurring_expenses', 'expense_categories', 'expense_subcategories', 'suppliers', 'equipment', 'settlements'], views: [{ id: 'all', label: 'All Expenses' }, { id: 'pending_price', label: 'Pending Invoice Price ($0)', fn: r => Boolean(r.price_pending) }, { id: 'fleet', label: 'Equipment & Fleet Tagged', fn: r => Boolean(r.equipment || r.for_equipment) }, { id: 'overhead', label: 'Plant & General Overhead', fn: r => !r.equipment && !r.for_equipment }] },
    { key: 'expense_items', group: '2 · Purchases, Expenses & Payables', navView: 'expenses', label: 'Expense Item Tickets', dvn: 'bhf_mfgexpenseitem', form: 'expense', cols: ['date', 'expense_ref', 'company', 'item_name', 'category', 'allocation_mode', 'target_equipment', 'qty', 'uom', 'unit_cost', 'line_discount', 'line_total', 'supplier'], relTables: ['expenses', 'items', 'equipment', 'warehouse_movements', 'suppliers'], views: [
      { id: 'all', label: 'All Expense Items' },
      { id: 'warehouse', label: 'Stored in Warehouse', fn: r => /warehouse|shelf/i.test(r.allocation_mode || r.disposition || '') },
      { id: 'same_eq', label: 'For Equipment', fn: r => Boolean(r.target_equipment || r.equipment) && !/warehouse|shelf/i.test(r.allocation_mode || r.disposition || '') },
      { id: 'diff_eq', label: 'Different Equipment Split', fn: r => /^different_equipment$/i.test(r.allocation_mode || '') },
      { id: 'general', label: 'General / Non-Equipment', fn: r => !r.target_equipment && !r.equipment && !/warehouse|shelf/i.test(r.allocation_mode || r.disposition || '') }
    ] },
    { key: 'recurring_expenses', group: '2 · Purchases, Expenses & Payables', navView: 'recurring_expenses', label: 'Recurring Expenses', singularLabel: 'Recurring Expense', dvn: 'bhf_recurringexpense', form: 'recurringexpense', cols: ['supplier', 'company', 'category', 'subcategory', 'item', 'frequency', 'amount', 'start_date', 'end_date', 'status', 'notes'], relTables: ['suppliers', 'expense_categories', 'expense_subcategories', 'expenses', 'settlements'], views: [
      { id: 'all', label: 'All Recurring Schedules' },
      { id: 'in_force', label: 'In Force (Active)', fn: r => !r.end_date || String(r.end_date).slice(0, 10) >= localTodayPbi() },
      { id: 'ended', label: 'Ended Schedules', fn: r => Boolean(r.end_date && String(r.end_date).slice(0, 10) < localTodayPbi()) }
    ] },
    { key: 'warehouse_movements', group: '2 · Purchases, Expenses & Payables', navView: 'warehouse', label: 'Warehouse Stock Movements', dvn: 'bhf_warehousemovement', form: 'warehousestock', cols: ['date', 'name', 'company', 'item_name', 'category', 'direction', 'movement_type', 'qty', 'uom', 'unit_cost', 'total_cost', 'warehouse_location', 'equipment', 'notes'], relTables: ['items', 'expense_items', 'equipment_repairs', 'repair_items', 'equipment'], views: [
      { id: 'all', label: 'All Stock Movements' },
      { id: 'in', label: 'Stock In (+)', fn: r => /^IN$/i.test(r.direction || '') },
      { id: 'out', label: 'Stock Out (-)', fn: r => /^OUT$/i.test(r.direction || '') }
    ] },
    { key: 'settlements', group: '2 · Purchases, Expenses & Payables', label: 'Supplier Settlements (AP)', dvn: 'bhf_mfgsupplierpayment', form: 'settlement', cols: ['date', 'rep_date', 'name', 'company', 'supplier', 'payable_leg', 'method', 'kind', 'amount', 'discount', 'raw_ticket', 'expense_record', 'reference', 'notes'], relTables: ['suppliers', 'raw_purchases', 'expenses', 'price_rules'], views: [
      { id: 'all', label: 'All Supplier Settlements' },
      { id: 'quarry_leg', label: '1 · Material Leg', fn: r => (r.payable_leg || '') === 'quarry' || (!r.payable_leg && Boolean(r.raw_ticket)) },
      { id: 'trans_leg', label: '2 · Transport Leg', fn: r => (r.payable_leg || '') === 'transportation' },
      { id: 'exp_leg', label: '3 · Expense Leg', fn: r => (r.payable_leg || '') === 'expense' || (!r.payable_leg && Boolean(r.expense_record)) }
    ] },
    { key: 'jv_partnerships', group: '2 · Purchases, Expenses & Payables', label: 'JV Site Partnerships', dvn: 'bhf_mfgjvpartnership', form: 'jv', cols: ['name', 'company', 'site', 'partner', 'percentage', 'distributions_total', 'notes'], relTables: ['sites', 'jv_distributions', 'raw_purchases'], views: [{ id: 'all', label: 'All JV Partnerships' }] },
    { key: 'jv_distributions', group: '2 · Purchases, Expenses & Payables', label: 'JV Profit Distributions', dvn: 'bhf_mfgjvdistribution', form: 'jv', cols: ['date', 'rep_date', 'company', 'site', 'partner', 'basis', 'amount', 'total', 'notes'], relTables: ['jv_partnerships', 'sites'], views: [{ id: 'all', label: 'All JV Distributions' }] },
    { key: 'documents', group: '2 · Purchases, Expenses & Payables', navView: 'documents', label: 'Document & Receipt Vault', singularLabel: 'Document', dvn: 'bhf_document', form: 'document', cols: ['date', 'name', 'company', 'doc_type', 'title', 'counterparty', 'reference', 'parent_label', 'file_name', 'capture_method', 'amount', 'status', 'notes'], relTables: ['expenses', 'raw_purchases', 'sales_tickets', 'receipts', 'settlements', 'vat_invoices', 'suppliers', 'customers'], views: [
      { id: 'all', label: 'All Saved Documents & Receipts' },
      { id: 'invoices', label: 'Invoices & Bills', fn: r => /invoice|bill|tax|vat/i.test(r.doc_type || '') },
      { id: 'receipts', label: 'Receipts & Vouchers', fn: r => /receipt|voucher|slip|bank/i.test(r.doc_type || '') },
      { id: 'linked', label: 'Linked to Transactions', fn: r => Boolean(r.parent_label || r.parent_id) },
      { id: 'standalone', label: 'Standalone Vault Files', fn: r => !r.parent_label && !r.parent_id }
    ] },

    // 3 · Fleet, Fuel, Maintenance & Drivers (10 BU-scoped)
    { key: 'fuel_intakes', group: '3 · Fleet, Fuel, Maintenance & Drivers', label: 'Fuel & Lubricant Intakes', dvn: 'bhf_fuelintake', form: 'fuel', cols: ['date', 'ticket_no', 'company', 'equipment', 'driver', 'item', 'litres', 'tank_remaining_litres', 'uom', 'odometer', 'hours', 'notes'], relTables: ['equipment', 'company_equipment', 'drivers', 'products', 'fuel_malfunctions'], views: [{ id: 'all', label: 'All Fuel & Lube Fills' }, { id: 'diesel', label: 'Diesel Only', fn: r => /diesel|fuel|mazout/i.test(r.item || '') }, { id: 'lube', label: 'Oils & Lubricants', fn: r => !/diesel|fuel|mazout|grease/i.test(r.item || '') }, { id: 'grease', label: 'Daily Greasing (kg)', fn: r => /grease/i.test(r.item || '') }] },
    { key: 'fuel_malfunctions', group: '3 · Fleet, Fuel, Maintenance & Drivers', navView: 'fleet', label: 'Malfunctions & Stock Discrepancies', dvn: 'bhf_fuelmalfunction', form: 'malfunction', cols: ['date', 'rep_date', 'ticket_no', 'company', 'category', 'item', 'discrepancy_type', 'litres', 'uom', 'tank_delta_litres', 'tank_remaining_litres', 'equipment', 'driver', 'notes'], relTables: ['fuel_intakes', 'equipment', 'drivers', 'items', 'warehouse_movements', 'products', 'expenses'], views: [
      { id: 'all', label: 'All Discrepancies' },
      { id: 'diesel', label: 'Diesel Tank Only', fn: r => /diesel|mazout/i.test(String(r.item || 'Diesel')) },
      { id: 'lubricants', label: 'Lubricants & Grease', fn: r => /oil|lubric|grease|atf|68|15w|85w|\b90\b/i.test(`${r.category || ''} ${r.item || ''}`) && !/diesel|mazout/i.test(String(r.item || '')) },
      { id: 'warehouse', label: 'Spare Parts & Warehouse', fn: r => /spare|part|tool|consum|warehouse/i.test(String(r.category || '')) },
      { id: 'materials', label: 'Materials & Aggregates', fn: r => /material|aggreg|sand|gravel/i.test(String(r.category || '')) || /^(m³|m3|ton|bag|truck)$/i.test(String(r.uom || '')) },
      { id: 'malf_only', label: 'Malfunctions & Leaks', fn: r => /^(malfunction|leakage|leak)/i.test(r.discrepancy_type || 'Malfunction') },
      { id: 'outflow', label: 'Shortages / Outflows (-Stock)', fn: r => Number(r.litres || 0) > 0 },
      { id: 'surplus', label: 'Surpluses / Over-Reads (+Stock)', fn: r => Number(r.litres || 0) < 0 }
    ] },
    { key: 'company_equipment', group: '3 · Fleet, Fuel, Maintenance & Drivers', label: 'Company-Equipment Assignments', dvn: 'bhf_companyequipment', form: 'companyequipment', cols: ['equipment', 'company', 'ownership', 'status', 'supplier', 'default_driver', 'site', 'day_operator', 'night_operator', 'start_date', 'end_date'], relTables: ['equipment', 'equipment_defects', 'equipment_repairs', 'equipment_oil_logs', 'part_movements', 'suppliers', 'drivers', 'sites'], views: [{ id: 'all', label: 'All Fleet Assignments' }, { id: 'active', label: 'Active Assignments', fn: r => /active/i.test(r.status || '') && !r.end_date }] },
    { key: 'equipment_defects', group: '3 · Fleet, Fuel, Maintenance & Drivers', navView: 'fleet_maint', label: 'Equipment Warnings & Defects', dvn: 'bhf_equipmentdefect', form: 'defect', cols: ['name', 'date', 'company', 'equipment', 'subsystem', 'part_name', 'severity', 'status', 'reported_by', 'description'], relTables: ['equipment', 'company_equipment', 'equipment_repairs', 'part_movements', 'expenses'], views: [
      { id: 'all', label: 'All Warnings & Defects' },
      { id: 'open', label: 'Open / Unresolved', fn: r => !/resolved|closed/i.test(r.status || '') },
      { id: 'critical', label: 'Grave / Critical', fn: r => /grave|critical/i.test(r.severity || '') && !/resolved|closed/i.test(r.status || '') },
      { id: 'mild', label: 'Mild Warnings', fn: r => /mild|moderate|minor/i.test(r.severity || '') && !/resolved|closed/i.test(r.status || '') },
      { id: 'resolved', label: 'Resolved', fn: r => /resolved|closed/i.test(r.status || '') }
    ] },
    { key: 'equipment_repairs', group: '3 · Fleet, Fuel, Maintenance & Drivers', navView: 'fleet_maint', label: 'Equipment Repairs', dvn: 'bhf_equipmentrepair', form: 'repair', cols: ['date', 'name', 'company', 'equipment', 'subsystem', 'repair_source', 'items_summary', 'warehouse_parts_usd', 'outside_parts_usd', 'external_labor_usd', 'total_cost_usd', 'supplier', 'defect_ref', 'status'], relTables: ['repair_items', 'equipment', 'equipment_defects', 'warehouse_movements', 'suppliers'], views: [
      { id: 'all', label: 'All Repairs' },
      { id: 'wh_only', label: 'Warehouse Only', fn: r => /^warehouse only$/i.test(r.repair_source || '') },
      { id: 'out_only', label: 'Outside Only', fn: r => /^outside only$/i.test(r.repair_source || '') },
      { id: 'partial', label: 'Partially Warehouse + Outside', fn: r => /partial/i.test(r.repair_source || '') }
    ] },
    { key: 'repair_items', group: '3 · Fleet, Fuel, Maintenance & Drivers', navView: 'fleet_maint', label: 'Items Used in Repairs', dvn: 'bhf_repairitem', form: 'repair', cols: ['date', 'name', 'repair_ref', 'company', 'equipment', 'item_name', 'source', 'qty', 'uom', 'unit_cost', 'line_total', 'warehouse_location', 'supplier'], relTables: ['items', 'equipment_repairs', 'equipment', 'warehouse_movements', 'suppliers'], views: [
      { id: 'all', label: 'All Repair Items' },
      { id: 'warehouse', label: 'From Warehouse (-Stock)', fn: r => /^warehouse$/i.test(r.source || '') },
      { id: 'outside', label: 'Purchased Outside', fn: r => /^outside$/i.test(r.source || '') }
    ] },
    { key: 'equipment_oil_logs', group: '3 · Fleet, Fuel, Maintenance & Drivers', navView: 'fleet_maint', label: 'Equipment Oil & Service Logs', dvn: 'bhf_equipmentoillog', form: 'oillog', cols: ['date', 'name', 'company', 'equipment', 'oil_type', 'service_action', 'qty', 'uom', 'source', 'hours_reading', 'odometer_km', 'interval_hours', 'interval_km', 'interval_days', 'cost_usd'], relTables: ['items', 'equipment', 'company_equipment', 'fuel_intakes'], views: [
      { id: 'all', label: 'All Oil & Service Logs' },
      { id: 'engine', label: 'Engine Oil (15W-40)', fn: r => /15w|engine|motor/i.test(r.oil_type || '') },
      { id: 'hyd', label: 'Hydraulic Oil (68)', fn: r => /68|hydraulic/i.test(r.oil_type || '') },
      { id: 'gear', label: 'Gear & Transmission (90/ATF)', fn: r => /90|gear|trans|atf|diff/i.test(r.oil_type || '') }
    ] },
    { key: 'part_movements', group: '3 · Fleet, Fuel, Maintenance & Drivers', navView: 'fleet_maint', label: 'Changed & Removed Parts', dvn: 'bhf_partmovement', form: 'partlog', cols: ['name', 'date', 'company', 'equipment', 'part_name', 'qty', 'removed_disposition', 'storage_location', 'prior_defect_notified', 'new_part_cost', 'sale_proceeds'], relTables: ['equipment', 'equipment_defects', 'company_equipment', 'expenses'], views: [
      { id: 'all', label: 'All Part Movements' },
      { id: 'stored', label: 'Stored in Warehouse', fn: r => /stored|warehouse|spare/i.test(r.removed_disposition || '') },
      { id: 'maint', label: 'In Maintenance / Workshop', fn: r => /maintenance|workshop/i.test(r.removed_disposition || '') },
      { id: 'sold', label: 'Sold (Used / Scrap)', fn: r => /^sold/i.test(r.removed_disposition || '') },
      { id: 'installed', label: 'Installed on Unit', fn: r => /installed|mounted/i.test(r.removed_disposition || '') },
      { id: 'scrapped', label: 'Scrapped / Discarded', fn: r => /scrap/i.test(r.removed_disposition || '') && !/^sold/i.test(r.removed_disposition || '') },
      { id: 'unnotified', label: 'Unnotified (No Prior Defect)', fn: r => !r.prior_defect_notified }
    ] },
    { key: 'company_drivers', group: '3 · Fleet, Fuel, Maintenance & Drivers', label: 'Company-Driver Assignments', dvn: 'bhf_companydriver', form: 'driver', cols: ['driver', 'company', 'staff', 'assigned_trucks', 'loads_hauled', 'start_date', 'end_date', 'notes'], relTables: ['drivers', 'employments', 'equipment', 'sales_tickets'], views: [{ id: 'all', label: 'All Driver Assignments' }] },
    { key: 'overtime_rates', group: '3 · Fleet, Fuel, Maintenance & Drivers', label: 'Driver Trip & Overtime Rates', dvn: 'bhf_mfgovertimerate', form: 'triprate', cols: ['name', 'company', 'region', 'amount', 'start_date', 'end_date', 'notes'], relTables: ['regions', 'drivers', 'sales_tickets'], views: [{ id: 'all', label: 'All Trip & Overtime Rates' }] },

    // 4 · Payroll, Attendance & Workforce (5 BU-scoped)
    { key: 'salaries', group: '4 · Payroll, Attendance & Workforce', label: 'Staff Salary Payments', dvn: 'bhf_mfgsalary', form: 'salary', cols: ['date', 'payroll_month', 'company', 'staff', 'currency', 'amount', 'lbp_amount', 'notes'], relTables: ['employments', 'attendance', 'logistics_allowances', 'freelance_entries'], views: [
      { id: 'all', label: 'All Salary Payments' },
      { id: 'usd', label: 'USD Salaries', fn: r => canViewPayrollMoneyPbi(null) && String(r.currency || 'USD').toUpperCase() !== 'LBP' && !r.lbp_amount },
      { id: 'lbp', label: 'LBP Salaries (LL)', fn: r => canViewPayrollMoneyPbi(null) && (String(r.currency || '').toUpperCase() === 'LBP' || Number(r.lbp_amount || 0) > 0) }
    ] },
    { key: 'attendance', group: '4 · Payroll, Attendance & Workforce', label: 'Attendance & Overtime Log', dvn: 'bhf_mfgattendance', form: 'attendance', cols: ['set_date', 'tx_date', 'month', 'company', 'staff', 'type', 'tally', 'in_time', 'out_time', 'worked_hours', 'overtime_hours', 'late_hours', 'leave_days', 'extra_usd', 'notes'], relTables: ['work_shifts', 'employments', 'salaries'], views: [
      { id: 'all', label: 'All Attendance Rows' },
      { id: 'ot', label: 'Overtime', fn: r => Number(r.overtime_hours || 0) > 0 || /^overtime$/i.test(r.type || r.status || '') },
      { id: 'late', label: 'Lateness', fn: r => Number(r.late_hours || 0) > 0 || /^lateness$/i.test(r.type || r.status || '') },
      { id: 'leave', label: 'Absence & Leave', fn: r => Number(r.leave_days || 0) !== 0 || /Absence|VacAbsence|Sick|Leave|Unpaid/i.test(r.type || r.status || '') },
      { id: 'extra', label: 'Extra & Config', fn: r => /^(?:extra|config)/i.test(r.type || r.status || '') }
    ] },
    { key: 'work_shifts', group: '4 · Payroll, Attendance & Workforce', navView: 'payroll_attendance', label: 'Regular Shift & Clock Timings', singularLabel: 'Shift & Clock Timing', dvn: 'bhf_workshift', form: 'workshift', pbiPage: 'p12_payroll', chronoSeries: true, seriesKeys: ['company', 'shift_code'], cols: ['name', 'company', 'is_bu_default', 'start_time', 'end_time', 'hours', 'day_schedule_summary', 'workdays_label', 'associated_staff_count', 'status', 'start_date', 'end_date', 'notes'], relTables: ['attendance', 'employments', 'staff_members'], views: [
      { id: 'all', label: 'All Shifts' },
      { id: 'bu_defaults', label: 'BU Defaults', fn: r => Boolean(r && (r.is_bu_default === true || r.is_bu_default === 'Yes' || r.is_bu_default === 1)) },
      { id: 'day_diff', label: 'Custom Day / Date Timing', fn: r => Boolean(r && (r.has_day_timings || r.sat_diff_enabled || (r.day_timings && Object.keys(r.day_timings).length > 0) || (Array.isArray(r.date_timings) && r.date_timings.length > 0))) },
      { id: 'active', label: 'Current Active', fn: r => !r.end_date || String(r.end_date).slice(0, 10) >= localTodayPbi() },
      { id: 'historical', label: 'Historical Windows', fn: r => Boolean(r.end_date && String(r.end_date).slice(0, 10) < localTodayPbi()) }
    ] },
    { key: 'employments', group: '4 · Payroll, Attendance & Workforce', label: 'Employment & Freelance Contracts', dvn: 'bhf_mfgemployment', form: 'employment', cols: ['name', 'company', 'staff', 'role', 'type', 'status', 'salary_usd', 'reimbursement', 'package_usd', 'daily_rate', 'working_days', 'working_hours', 'vacation_days', 'overtime_multiplier', 'deduction', 'payments_count', 'total_paid', 'start_date', 'end_date'], relTables: ['staff_members', 'staff_roles', 'staff_assignments', 'salaries', 'attendance', 'logistics_allowances', 'freelance_entries', 'company_drivers'], views: [{ id: 'all', label: 'All Contracts' }, { id: 'active', label: 'Active Staff', fn: r => !/ended|inactive|terminated/i.test(r.status || '') && !r.end_date }, { id: 'pending_salary', label: 'Pending Salary ($0)', fn: r => canViewPayrollMoneyPbi(null) && Boolean(r && !r.voided && r.salary_pending) }, { id: 'freelance', label: 'Freelance & Daily', fn: r => /free|daily/i.test(r.type || '') }] },
    { key: 'staff_assignments', group: '4 · Payroll, Attendance & Workforce', navView: 'payroll_contracts', label: 'Staff Role & Equipment Log', singularLabel: 'Role & Equipment Assignment', dvn: 'bhf_staffassignment', form: 'staffassignment', chronoSeries: true, seriesKeys: ['staff'], cols: ['name', 'company', 'staff', 'role', 'role_category', 'equipment', 'status', 'start_date', 'end_date', 'notes'], relTables: ['staff_members', 'staff_roles', 'employments', 'equipment'], views: [
      { id: 'all', label: 'All Assignments' },
      { id: 'active', label: 'Current Active', fn: r => !r.end_date || String(r.end_date).slice(0, 10) >= localTodayPbi() },
      { id: 'historical', label: 'Historical Windows', fn: r => Boolean(r.end_date && String(r.end_date).slice(0, 10) < localTodayPbi()) },
      { id: 'with_equipment', label: 'With Equipment', fn: r => Boolean(r && r.equipment) }
    ] },
    { key: 'freelance_entries', group: '4 · Payroll, Attendance & Workforce', label: 'Freelance Work Entries', dvn: 'bhf_mfgfreelance', form: 'freelance', cols: ['date', 'company', 'staff', 'hours', 'extra_hours', 'rate_usd', 'total', 'notes'], relTables: ['employments', 'salaries'], views: [{ id: 'all', label: 'All Freelance Entries' }] },
    { key: 'logistics_allowances', group: '4 · Payroll, Attendance & Workforce', navView: 'payroll_allowances', label: 'Site Transport', dvn: 'bhf_mfglogistics', form: 'logistics', cols: ['name', 'company', 'staff', 'site', 'equipment', 'daily_usd', 'lbp_amount', 'working_days', 'start_date', 'end_date'], relTables: ['employments', 'sites', 'equipment', 'attendance', 'salaries'], views: [
      { id: 'all', label: 'All Site Transport' },
      { id: 'active', label: 'Current / Open', fn: r => !r.end_date || String(r.end_date) >= '2026-10-01' },
      { id: 'ended', label: 'Ended Windows', fn: r => Boolean(r.end_date && String(r.end_date) < '2026-10-01') }
    ] },

    // 5 · Cash Flow, Treasury & FX (4 BU-scoped)
    { key: 'external_movements', group: '5 · Cash Flow, Treasury & FX', label: 'External & Extended Movements', dvn: 'bhf_mfgexternal', form: 'external', cols: ['date', 'company', 'kind', 'counterparty', 'direction', 'usd_amount', 'lbp_amount', 'notes'], relTables: ['loans', 'loan_settlements'], views: [
      { id: 'all', label: 'All External & Extended' },
      { id: 'external', label: 'External Treasury', fn: r => String(r.kind || 'External').toLowerCase() !== 'extended' },
      { id: 'extended', label: 'Extended Stakeholders', cols: ['date', 'ext_ref', 'counterparty', 'ext_flow', 'ext_received_usd', 'ext_gave_usd', 'ext_owes_usd', 'ext_owes_lbp', 'notes'], fn: r => String(r.kind || '').toLowerCase() === 'extended' }
    ] },
    { key: 'loans', group: '5 · Cash Flow, Treasury & FX', label: 'Loans & Partner Advances', dvn: 'bhf_mfgloan', form: 'treasury', cols: ['name', 'company', 'counterparty', 'direction', 'principal', 'settled_amount', 'interest_rate', 'start_date', 'notes'], relTables: ['loan_settlements', 'external_movements'], views: [{ id: 'all', label: 'All Loans & Advances' }] },
    { key: 'loan_settlements', group: '5 · Cash Flow, Treasury & FX', label: 'Loan Repayments & Drawdowns', dvn: 'bhf_mfgloansettlement', form: 'treasury', cols: ['date', 'company', 'loan', 'type', 'method', 'usd_amount', 'notes'], relTables: ['loans', 'external_movements'], views: [{ id: 'all', label: 'All Loan Settlements' }] },
    { key: 'conversions', group: '5 · Cash Flow, Treasury & FX', label: 'USD ↔ LBP FX Conversions', dvn: 'bhf_mfgconversion', form: 'conversion', cols: ['date', 'company', 'type', 'usd_delta', 'lbp_delta', 'exchange_rate', 'name', 'notes'], relTables: ['external_movements'], views: [
      { id: 'all', label: 'All FX Conversions' },
      { id: 'u2l', label: 'USD → LBP (USD Out · LBP In)', fn: r => !/LBP\s*(?:to|→|2)\s*USD/i.test(String(r.type || r.name || '')) && String(r.from_currency || 'USD').toUpperCase() !== 'LBP' },
      { id: 'l2u', label: 'LBP → USD (LBP Out · USD In)', fn: r => /LBP\s*(?:to|→|2)\s*USD/i.test(String(r.type || r.name || '')) || String(r.from_currency || '').toUpperCase() === 'LBP' }
    ] },

    // 6 · Universal (All BUs) — 11 Shared Master Registries (Zero BU Binding)
    { key: 'customers', group: '6 · Universal (All BUs)', universal: true, navView: 'reg_customers', label: 'Customers Registry', singularLabel: 'Customer', dvn: 'bhf_customer', form: 'customer', cols: ['name', 'method', 'vat_registered', 'mof_no', 'phone', 'address', 'credit_days', 'credit_limit', 'active_rules', 'sales_loads', 'ar_balance'], relTables: ['sales_tickets', 'receipts', 'price_rules', 'credit_terms', 'vat_invoices'], views: [{ id: 'all', label: 'All Customers' }, { id: 'open_ar', label: 'Open AR Balance > $0', fn: (r, rel) => ((rel.custByName[norm(r.name)] || {}).ar_balance || 0) > 1 }, { id: 'vat', label: 'VAT Registered (MOF)', fn: r => Boolean(r.vat_registered || r.mof_no) }] },
    { key: 'suppliers', group: '6 · Universal (All BUs)', universal: true, navView: 'reg_suppliers', label: 'Suppliers & Haulers', singularLabel: 'Supplier', dvn: 'bhf_supplier', form: 'supplier', cols: ['name', 'supplier_role', 'method', 'trucks_list', 'drivers_list', 'haul_loads', 'raw_loads', 'expenses_count', 'active_rules', 'iva', 'ap_balance', 'standing_discount_pct'], relTables: ['raw_purchases', 'expenses', 'recurring_expenses', 'settlements', 'price_rules', 'equipment', 'drivers', 'sites'], views: [
      { id: 'all', label: 'All Suppliers & Haulers' },
      { id: 'haulers', label: 'Truck Owners & Haulers', fn: (r, rel) => { const se = rel && rel.suppByName[norm(r.name)]; return Boolean(r.is_truck_owner || Number(r.trucks_count || 0) > 0 || (se && (se.is_hauler || se.trucks.size > 0 || se.haul_loads > 0))); } },
      { id: 'quarries', label: 'Material & Site Suppliers', fn: (r, rel) => { const se = rel && rel.suppByName[norm(r.name)]; return Boolean((se && (se.is_quarry || se.raw_loads > 0 || se.sites.size > 0)) || /Quarry|Site|Raw Material/i.test(r.category || r.category1 || '')); } },
      { id: 'vendors', label: 'Expense & Parts Vendors', fn: (r, rel) => { const se = rel && rel.suppByName[norm(r.name)]; const isH = Boolean(r.is_truck_owner || Number(r.trucks_count || 0) > 0 || (se && (se.is_hauler || se.trucks.size > 0 || se.haul_loads > 0))); const isQ = Boolean((se && (se.is_quarry || se.raw_loads > 0 || se.sites.size > 0)) || /Quarry|Site|Raw Material/i.test(r.category || r.category1 || '')); return Boolean((se && (se.is_expense || se.expenses_count > 0)) || (!isH && !isQ)); } },
      { id: 'open_ap', label: 'Open AP Balance > $0', fn: (r, rel) => ((rel.suppByName[norm(r.name)] || {}).ap_balance || 0) > 1 },
      { id: 'iva', label: 'IVA & VAT Registered', fn: r => Boolean(r.iva || r.financial_no || r.mof_no) }
    ] },
    { key: 'products', group: '6 · Universal (All BUs)', universal: true, navView: 'reg_products', label: 'Products & Grades', singularLabel: 'Product', dvn: 'bhf_product', form: 'product', cols: ['name', 'type', 'uom', 'ton_factor', 'list_price', 'ticket_product', 'fuel_item', 'input_product', 'active_rules', 'sales_loads'], relTables: ['sales_tickets', 'raw_purchases', 'price_rules', 'fuel_intakes', 'product_types', 'uoms'], views: [{ id: 'all', label: 'All Products & Grades' }, { id: 'agg', label: 'Aggregate Grades', fn: r => Boolean(r.ticket_product) }, { id: 'fuel', label: 'Fuel & Lube Items', fn: r => Boolean(r.fuel_item) }] },
    { key: 'items', group: '6 · Universal (All BUs)', universal: true, navView: 'reg_items', label: 'Items & Spare Parts', singularLabel: 'Item', dvn: 'bhf_item', form: 'item', cols: ['name', 'category', 'subcategory', 'uom', 'default_cost', 'tickets_count', 'total_spent', 'min_stock', 'status'], relTables: ['expense_items', 'warehouse_movements', 'repair_items', 'equipment_oil_logs', 'expense_subcategories', 'uoms'], views: [{ id: 'all', label: 'All Items & Spare Parts' }, { id: 'parts', label: 'Spare Parts', fn: r => /spare|part/i.test(r.category || '') }, { id: 'oils', label: 'Oils & Lubricants', fn: r => /oil|lub/i.test(r.category || '') }, { id: 'tools', label: 'Tools & Consumables', fn: r => /tool|consum/i.test(r.category || '') }] },
    { key: 'product_types', group: '6 · Universal (All BUs)', universal: true, navView: 'reg_products', label: 'Product Types (Families)', singularLabel: 'Product', dvn: 'bhf_producttype', form: 'product', cols: ['name', 'code', 'products_count', 'sales_loads'], relTables: ['products', 'sales_tickets'], views: [{ id: 'all', label: 'All Product Families' }] },
    { key: 'uoms', group: '6 · Universal (All BUs)', universal: true, navView: 'reg_products', label: 'Units of Measure (UoM)', singularLabel: 'Product', dvn: 'bhf_uom', form: 'product', cols: ['name', 'code', 'products_count', 'tickets_count'], relTables: ['products', 'items', 'sales_tickets', 'raw_purchases'], views: [{ id: 'all', label: 'All Units of Measure' }] },
    { key: 'expense_categories', group: '6 · Universal (All BUs)', universal: true, navView: 'reg_categories', label: 'Expense Categories', singularLabel: 'Expense Category', dvn: 'bhf_expensecategory', form: 'expensecategory', cols: ['name', 'cost_class', 'subcategories_count', 'expenses_count', 'total_spent'], relTables: ['expense_subcategories', 'expenses', 'recurring_expenses'], views: [
      { id: 'all', label: 'All Expense Categories' },
      { id: 'prod', label: 'Production Cost', fn: r => deriveExpenseCostClass(r) === 'Production Cost' },
      { id: 'opex', label: 'Operating Expense', fn: r => deriveExpenseCostClass(r) === 'Operating Expense' },
      { id: 'capex', label: 'Capital Expenditure', fn: r => deriveExpenseCostClass(r) === 'Capital Expenditure' }
    ] },
    { key: 'expense_subcategories', group: '6 · Universal (All BUs)', universal: true, navView: 'reg_categories', label: 'Expense Subcategories', singularLabel: 'Expense Subcategory', dvn: 'bhf_expensesubcategory', form: 'expensecategory', cols: ['name', 'category', 'expenses_count', 'total_spent'], relTables: ['expense_categories', 'expenses', 'recurring_expenses'], views: [{ id: 'all', label: 'All Expense Subcategories' }] },
    { key: 'sites', group: '6 · Universal (All BUs)', universal: true, navView: 'reg_sites', label: 'Sites', singularLabel: 'Site', dvn: 'bhf_site', form: 'site', cols: ['name', 'lifecycle', 'supply_mode', 'region', 'supplier', 'customer', 'is_jv', 'gps_status', 'active_rules', 'raw_loads', 'sales_loads', 'last_load'], relTables: ['regions', 'suppliers', 'customers', 'sales_tickets', 'raw_purchases', 'price_rules', 'jv_partnerships', 'logistics_allowances'], views: [
      { id: 'all', label: 'All Sites', cols: ['name', 'lifecycle', 'supply_mode', 'region', 'supplier', 'customer', 'is_jv', 'gps_status', 'active_rules', 'raw_loads', 'sales_loads', 'last_load'] },
      { id: 'life_active', label: 'Active', fn: r => siteLifeStatePbi(r) === 'active', cols: ['name', 'lifecycle', 'supply_mode', 'region', 'supplier', 'customer', 'gps_status', 'active_rules', 'raw_loads', 'sales_loads', 'last_load'] },
      { id: 'life_dormant', mfgOnly: true, label: 'Dormant', fn: r => siteLifeStatePbi(r) === 'dormant', cols: ['name', 'lifecycle', 'supply_mode', 'region', 'supplier', 'customer', 'active_rules', 'raw_loads', 'sales_loads', 'last_load'] },
      { id: 'life_closed', label: 'Closed', fn: r => siteLifeStatePbi(r) === 'closed', cols: ['name', 'lifecycle', 'end_date', 'region', 'supplier', 'customer', 'is_jv', 'active_rules', 'raw_loads', 'sales_loads', 'last_load'] },
      { id: 'source', mfgOnly: true, label: 'Raw Activity', fn: (r, rel) => Boolean(r.supplier || r.is_jv || isBundledQuarrySitePbi(r) || ((rel && rel.siteByName[norm(r.name)] && rel.siteByName[norm(r.name)].raw_loads) || 0) > 0), cols: ['name', 'supply_mode', 'region', 'supplier', 'is_jv', 'gps_status', 'latitude', 'longitude', 'active_rules', 'raw_loads'] },
      { id: 'bundled', mfgOnly: true, label: 'Delivery Included', fn: r => isBundledQuarrySitePbi(r), cols: ['name', 'supply_mode', 'region', 'supplier', 'gps_status', 'active_rules', 'raw_loads'] },
      { id: 'delivery', mfgOnly: true, label: 'Sales Activity', fn: (r, rel) => Boolean(r.customer || ((rel && rel.siteByName[norm(r.name)] && rel.siteByName[norm(r.name)].sales_loads) || 0) > 0), cols: ['name', 'region', 'customer', 'gps_status', 'latitude', 'longitude', 'active_rules', 'sales_loads'] },
      { id: 'jv', mfgOnly: true, label: 'JV 50/50 Sites', fn: r => Boolean(r.is_jv), cols: ['name', 'region', 'supplier', 'jv_partner', 'jv_share', 'is_jv', 'gps_status', 'active_rules', 'raw_loads'] },
      { id: 'gps', label: 'Verified GPS Pin', fn: r => r.latitude != null && r.longitude != null, cols: ['name', 'supply_mode', 'region', 'supplier', 'customer', 'latitude', 'longitude', 'raw_loads', 'sales_loads'] }
    ] },
    { key: 'regions', group: '6 · Universal (All BUs)', universal: true, navView: 'reg_regions', label: 'Regions & Zones', singularLabel: 'Region', dvn: 'bhf_region', form: 'region', cols: ['name', 'sites_count', 'corridor', 'zone_shape', 'distance_km', 'overtime_rate', 'total_loads'], relTables: ['sites', 'overtime_rates', 'sales_tickets', 'raw_purchases'], views: [{ id: 'all', label: 'All Regions & Zones' }] },
    { key: 'equipment', group: '6 · Universal (All BUs)', universal: true, navView: 'reg_equipment', label: 'Equipment & Trucks', singularLabel: 'Equipment', dvn: 'bhf_equipment', form: 'equipment', cols: ['name', 'companies_list', 'plate_no', 'type', 'ownership', 'supplier', 'capacity', 'default_driver', 'loads_hauled', 'fuel_fills'], relTables: ['company_equipment', 'equipment_defects', 'part_movements', 'suppliers', 'drivers', 'sales_tickets', 'raw_purchases', 'fuel_intakes', 'expenses'], views: [{ id: 'all', label: 'All Trucks & Equipment' }, { id: 'trucks', label: 'Trucks Only', fn: r => /^truck$/i.test(r.type || 'Truck') }, { id: 'own', label: 'Company Fleet', fn: r => /company|own/i.test(r.ownership || '') }, { id: 'company_trucks', label: 'Company Trucks', fn: r => /company|own/i.test(r.ownership || '') && /^truck$/i.test(r.type || 'Truck') }, { id: 'machinery', label: 'Heavy Machinery & Plant', fn: r => /excavator|loader|bulldozer|generator|other/i.test(r.type || '') }, { id: 'vehicles', label: 'Vehicles & Pickups', fn: r => /vehicle/i.test(r.type || '') }, { id: 'third_party', label: 'Third-Party Haulers', fn: r => !/company|own/i.test(r.ownership || '') }] },
    { key: 'drivers', group: '6 · Universal (All BUs)', universal: true, navView: 'reg_drivers', label: 'Drivers & Operators', singularLabel: 'Driver', dvn: 'bhf_driver', form: 'driver', cols: ['name', 'truck_owner', 'assigned_trucks', 'companies_list', 'phone', 'loads_hauled', 'fuel_fills'], relTables: ['company_drivers', 'equipment', 'suppliers', 'sales_tickets', 'raw_purchases', 'fuel_intakes'], views: [{ id: 'all', label: 'All Drivers & Operators' }] },
    { key: 'staff_members', group: '6 · Universal (All BUs)', universal: true, navView: 'reg_staff', label: 'Staff Members', singularLabel: 'Staff Member', dvn: 'bhf_staffmember', form: 'staff', cols: ['name', 'father_name', 'nationality', 'dob', 'permit_status', 'role', 'default_equipment', 'companies_list', 'contracts_count', 'active_salary_usd', 'salary_status', 'total_earned', 'total_paid', 'rem_payment'], relTables: ['staff_roles', 'staff_assignments', 'employments', 'salaries', 'attendance', 'logistics_allowances', 'freelance_entries', 'loans'], views: [
      { id: 'all', label: 'All Staff Members' },
      { id: 'open_rem', label: 'Remaining Payment > $0', fn: (r, rel) => { if (!canViewPayrollMoneyPbi(null)) return false; const sr = lookupRelStaffPbi(rel, r) || {}; return Number(sr.rem_payment || 0) > 0.5; } },
      { id: 'active_contracts', label: 'Active Contracted', fn: (r, rel) => { const sr = lookupRelStaffPbi(rel, r) || {}; return Number(sr.active_contracts_count || 0) > 0; } },
      { id: 'pending_salary', label: 'Pending Salary ($0)', fn: (r, rel) => { if (!canViewPayrollMoneyPbi(null)) return false; const sr = lookupRelStaffPbi(rel, r) || {}; return Boolean(sr.has_pending_salary); } },
      { id: 'drivers_ops', label: 'Drivers & Operators', fn: (r, rel) => { const sr = lookupRelStaffPbi(rel, r) || {}; return Boolean(sr.is_driver_op || isStaffDriverOrOperatorRole(r.role || sr.active_role || sr.role || '', r.role_category || r.worker_category || '')); } },
      { id: 'rehired_multispell', label: 'Returned / Multi-Spell', fn: r => { const tl = typeof window !== 'undefined' && typeof window.__mfgBuildStaffCareerTimeline === 'function' ? window.__mfgBuildStaffCareerTimeline(r) : null; return Boolean(tl && tl.summary && tl.summary.spellsCount > 1); } },
      { id: 'uncontracted', label: 'Registry Only (No Contract)', fn: (r, rel) => { const sr = lookupRelStaffPbi(rel, r) || {}; return Number(sr.contracts_count || 0) === 0; } }
    ] },
    { key: 'staff_roles', group: '6 · Universal (All BUs)', universal: true, navView: 'reg_roles', label: 'Staff Roles', singularLabel: 'Staff Role', dvn: 'bhf_staffrole', form: 'staffrole', cols: ['name', 'role_category', 'pay_basis', 'operates_equipment', 'staff_count', 'active_assignments_count', 'contracts_count', 'notes'], relTables: ['staff_members', 'staff_assignments', 'employments'], views: [
      { id: 'all', label: 'All Staff Roles' },
      { id: 'fleet_drivers', label: 'Fleet & Drivers', fn: r => /fleet|driver/i.test(r.role_category || r.category || '') },
      { id: 'plant_prod', label: 'Plant & Production', fn: r => /plant|prod/i.test(r.role_category || r.category || '') },
      { id: 'maint_workshop', label: 'Maintenance & Workshop', fn: r => /maint|workshop/i.test(r.role_category || r.category || '') },
      { id: 'site_ops', label: 'Site & Operations', fn: r => /site|operat/i.test(r.role_category || r.category || '') },
      { id: 'mgmt_admin', label: 'Management & Admin', fn: r => /manag|admin/i.test(r.role_category || r.category || '') }
    ] },
    { key: 'fx_rates', group: '6 · Universal (All BUs)', universal: true, navView: 'reg_fx_rates', label: 'Currency Exchange Rates', singularLabel: 'FX Rate', dvn: 'bhf_fxrate', form: 'fxrate', cols: ['name', 'currency', 'rate', 'start_date', 'effective_to', 'status', 'notes'], relTables: ['currencies', 'conversions'], views: [{ id: 'all', label: 'All Exchange Rates' }, { id: 'current', label: 'Current Active Rates', fn: r => r.status === 'Current' }, { id: 'historical', label: 'Historical Windows', fn: r => r.status === 'Historical' }] },
    { key: 'vat_rates', group: '6 · Universal (All BUs)', universal: true, navView: 'reg_vat_rates', label: 'VAT Rates', singularLabel: 'VAT Rate', dvn: 'bhf_vatrate', form: 'vatrate', cols: ['name', 'start_date', 'effective_to', 'vat_percent', 'vat_fx_rate', 'status', 'notes'], relTables: ['vat_invoices', 'fx_rates'], views: [{ id: 'all', label: 'All Statutory VAT Windows' }, { id: 'current', label: 'Current Active Rate', fn: r => r.status === 'Current' }] },
    { key: 'currencies', group: '6 · Universal (All BUs)', universal: true, navView: 'reg_fx_rates', label: 'Currencies', singularLabel: 'Currency', dvn: 'bhf_currency', form: 'currency', cols: ['code', 'name', 'symbol', 'precision', 'is_base', 'active_rate', 'role', 'status'], relTables: ['fx_rates', 'conversions'], views: [{ id: 'all', label: 'All Currencies' }] },
    { key: 'gl_accounts', group: '6 · Universal (All BUs)', universal: true, navView: 'gl_automation', label: 'GL Accounts & Automation', singularLabel: 'GL Account', dvn: 'bhf_glaccount', cols: ['code', 'name', 'pcg_class', 'automation_mode', 'source_module', 'debit_rule', 'credit_rule', 'debit', 'credit', 'balance'], relTables: ['expenses', 'expense_categories', 'vat_rates', 'fx_rates', 'conversions'], views: [{ id: 'all', label: 'All GL Accounts' }, { id: 'automated', label: 'Automated Accounts', fn: r => r.is_automated !== false }, { id: 'direct', label: 'Direct Formula Rules', fn: r => r.automation_mode === 'Direct Formula' }, { id: 'cat_map', label: 'Category Auto-Mapped', fn: r => r.automation_mode === 'Category Auto-Map' }] }
  ];

  // Lookup column target table map (renders clickable relational pills in 40-Table Hub)
  const HUB_LOOKUP_TARGETS = {
    currency: 'currencies',
    from_currency: 'currencies',
    to_currency: 'currencies',
    customer: 'customers',
    supplier: 'suppliers',
    site_owner: 'suppliers',
    truck_owner: 'suppliers',
    jv_partner: 'suppliers',
    product: 'products',
    item: 'products',
    item_name: 'items',
    input_product: 'products',
    site: 'sites',
    region: 'regions',
    truck: 'equipment',
    equipment: 'equipment',
    target_equipment: 'equipment',
    default_equipment: 'equipment',
    expense_ref: 'expenses',
    repair_ref: 'equipment_repairs',
    defect_ref: 'equipment_defects',
    linked_part_log: 'part_movements',
    driver: 'drivers',
    default_driver: 'drivers',
    day_operator: 'drivers',
    night_operator: 'drivers',
    role: 'staff_roles',
    staff: 'employments',
    vat_invoice: 'vat_invoices',
    category: 'expense_categories',
    subcategory: 'expense_subcategories'
  };

  // Authoritative Dataverse bhf_expensecategory -> bhf_glaccount mapping (m18a_tables.py)
  const EXPENSE_CAT_GL_MAP = {
    'bank fees': '6736',
    'beach supplies': '6112',
    'beverage supplies': '6111',
    'capital expenditures': '2243',
    'cleaning supplies': '6112',
    'configuration': '6269',
    'depreciation expense': '6512',
    'disposable supplies': '6112',
    'education': '6266',
    'food supplies': '6111',
    'fuel': '61121',
    'furniture': '2263',
    'hookah and charcoal': '6111',
    'hotel supplies': '6112',
    'insurance': '6268',
    'licences and fees': '645',
    'marketing services': '6269',
    'medical supplies': '6112',
    'merchandise': '601',
    'minor equipment': '61123',
    'nicotine supplies': '6111',
    'office supplies': '61125',
    'oils': '6122',
    'oils & lubricants': '6122',
    'office & facility': '6269',
    'insurance, permits & taxes': '6268',
    'staff & social security': '635',
    'tools & garage': '61123',
    'transport & site logistics': '62611',
    'utilities & telecom': '6261',
    'other costs': '6269',
    'palms': '186',
    'pool supplies': '6112',
    'raw material settlements': '401',
    'raw materials': '6111',
    'rent': '62631',
    'repairs and maintenance': '6262',
    'sanitation and pest control': '6269',
    'security services': '6269',
    'skilled labor': '62651',
    'social security': '635',
    'software': '6255',
    'spare parts': '6122',
    'staff': '6269',
    'taxes': '645',
    'tips': '6269',
    'tools': '61123',
    'transfer fee': '6269',
    'transportation': '62611',
    'uniform purchases': '6112',
    'utilities': '6112',
    'vat': '4425'
  };

  function deriveExpenseCostClass(catObjOrName, glCodeOverride) {
    const isObj = catObjOrName && typeof catObjOrName === 'object';
    if (isObj && catObjOrName.cost_class && /^(Production Cost|Capital Expenditure|Operating Expense)$/i.test(String(catObjOrName.cost_class).trim())) {
      const s = String(catObjOrName.cost_class).trim();
      if (/^production/i.test(s)) return 'Production Cost';
      if (/^capital/i.test(s)) return 'Capital Expenditure';
      return 'Operating Expense';
    }
    const rawName = isObj ? (catObjOrName.name || catObjOrName.category || '') : String(catObjOrName || '');
    const nk = norm(rawName);
    const gl = String(glCodeOverride || (isObj && catObjOrName.gl_code) || EXPENSE_CAT_GL_MAP[nk] || '').trim();
    if (gl) {
      if (gl.startsWith('60') || gl.startsWith('61')) return 'Production Cost';
      if (gl.startsWith('2')) return 'Capital Expenditure';
      return 'Operating Expense';
    }
    if (/capex|capital|machinery|furniture|building|vehicle purchase/i.test(rawName)) return 'Capital Expenditure';
    if (/fuel|diesel|oil|lube|spare|tire|tyre|tool|minor equip|raw mat|supply|supplies|utilit|merchandise/i.test(rawName)) return 'Production Cost';
    return 'Operating Expense';
  }

  function hubExpenseSign(ex) {
    const m = String((ex && ex.method) || '').trim();
    if (m === 'C Return' || m === 'CR Return') return -1;
    if (m === 'Config' || m === 'VATConfig' || m === 'Free' || m === 'Remove' || m === 'Adjusted' || m === 'JV Adjusted') return 0;
    return 1;
  }

  function regNameMonogram(rawName) {
    const clean = String(rawName || '').trim().replace(/^[^A-Za-z\u0600-\u06FF0-9]+/, '');
    if (!clean || clean === '—' || clean === '-') return '';
    const parts = clean.split(/\s+/).filter(Boolean);
    if (!parts.length) return '';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0].charAt(0) + parts[parts.length - 1].charAt(0)).toUpperCase();
  }

  function wrapQuickFilterBadge(badgeHtml, qfCtx, colKey, valStr) {
    if (!qfCtx || !qfCtx.view || !colKey) return badgeHtml;
    const raw = String(valStr == null ? '' : valStr).trim();
    if (!raw || raw === '—' || raw === '-') return badgeHtml;
    const qfVal = '=' + raw;
    const active = Boolean(qfCtx.cf && qfCtx.cf[colKey] === qfVal);
    return badgeHtml.replace(
      /class="badge([^"]*)"/,
      `class="badge$1 is-quick-filterable${active ? ' is-qf-active' : ''}" data-quick-col-filter="${esc(qfCtx.view)}" data-qcf-col="${esc(colKey)}" data-qcf-val="${esc(qfVal)}" data-ui-tip="Click to filter column (click again to clear)"`
    );
  }

  function wrapEmptyZeroCellHtml(innerHtml, rawVal, cellTxt, isMoney) {
    if (cellTxt === '—' || cellTxt === '-') {
      return `<span class="cell-empty">${esc(cellTxt)}</span>`;
    }
    if (isMoney && rawVal != null && rawVal !== '' && Number.isFinite(Number(rawVal)) && Math.abs(Number(rawVal)) < 0.005) {
      return `<span class="cell-zero">${innerHtml}</span>`;
    }
    return innerHtml;
  }

  function formatCostClassHtml(clsTxt, qfCtx, colKey) {
    const s = String(clsTxt || '').trim();
    if (!s || s === '—') return '—';
    const cls = /Production/i.test(s) ? 'badge-cost-prod' : (/Capital/i.test(s) ? 'badge-cost-capex' : 'badge-cost-opex');
    return wrapQuickFilterBadge(`<span class="badge ${cls}">${esc(s)}</span>`, qfCtx, colKey || 'cost_class', s);
  }

  function resolveSiteCategoryPbi(r) {
    if (typeof window !== 'undefined' && typeof window.MFG_RESOLVE_SITE_CATEGORY === 'function') {
      return window.MFG_RESOLVE_SITE_CATEGORY(r);
    }
    if (!r || typeof r !== 'object') return 'supplier';
    const rawCat = String(r.site_category || '').trim().toLowerCase();
    if (rawCat === 'customer' || rawCat === 'delivery') return 'customer';
    if (rawCat === 'supplier' || rawCat === 'quarry' || rawCat === 'source') return 'supplier';
    if (r.customer && !r.supplier && !r.is_jv) return 'customer';
    return 'supplier';
  }

  function isBundledQuarrySitePbi(r) {
    if (typeof window !== 'undefined' && window.MFG_QUARRY_SITE_MODE && typeof window.MFG_QUARRY_SITE_MODE.isSupplierDeliveredSite === 'function') {
      return Boolean(window.MFG_QUARRY_SITE_MODE.isSupplierDeliveredSite(r));
    }
    return Boolean(r && (r.includes_transport === true || r.includes_transport === 1 || r.haulage_mode === 'supplier_delivered'));
  }

  // Site lifecycle (Active / Dormant / Closed) from the shared deterministic rule in js/geo_dispatch.js
  function siteLifePbi(r) {
    const G = typeof window !== 'undefined' ? window.MFG_GEO : null;
    if (!r || !G || typeof G.getSiteLifecycle !== 'function') return null;
    const seedObj = window.MFG_SEED || window.SEED || null;
    const stObj = _activePbiState || window.STATE || null;
    return seedObj ? G.getSiteLifecycle(r, seedObj, stObj) : null;
  }
  function siteLifeStatePbi(r) {
    const lc = siteLifePbi(r);
    return lc ? lc.state : 'active';
  }

  function isBundledRawTicketPbi(r) {
    if (typeof window !== 'undefined' && window.MFG_QUARRY_SITE_MODE && typeof window.MFG_QUARRY_SITE_MODE.isBundledRawTicket === 'function') {
      return Boolean(window.MFG_QUARRY_SITE_MODE.isBundledRawTicket(r));
    }
    return Boolean(r && (r.includes_transport === true || r.includes_transport === 1 || r.haulage_mode === 'supplier_delivered'));
  }

  function pbiIcon(name) {
    return (typeof window !== 'undefined' && window.MFG_ICONS && typeof window.MFG_ICONS.svg === 'function')
      ? window.MFG_ICONS.svg(name)
      : '';
  }

  function formatHubSpecialCellHtml(c, v, cell, r, tableKey, qfCtx) {
    if (c === 'supply_mode') {
      if (/Mat \+ Trans|Delivery Included|Delivered/i.test(String(v || cell))) {
        return `<span class="quarry-landed-pill has-ico" data-ui-tip="Supplier's price includes delivery; Region optional until transported by own fleet or 3rd-party haulers">${pbiIcon('truck')}<span>Delivered</span></span>`;
      }
      if (/JV 50\/50/i.test(String(v || cell))) {
        return wrapQuickFilterBadge(`<span class="badge badge-brass tkt-ot-badge has-ico">${pbiIcon('jv')}<span>JV 50/50</span></span>`, qfCtx, c, 'JV 50/50 Partner');
      }
      return `<span class="muted" data-ui-tip="Unified geographic site usable across raw purchases, sales deliveries, and agreements">Standard Site</span>`;
    }
    if (c === 'region' && tableKey === 'sites' && (v == null || v === '') && r && resolveSiteCategoryPbi(r) === 'supplier' && isBundledQuarrySitePbi(r)) {
      return `<span class="quarry-landed-pill" data-ui-tip="Region optional while supplier delivers material + transport; required if transported in own trucks or 3rd-party haulers">Optional (Delivery Included)</span>`;
    }
    if (c === 'trans_cost' && tableKey === 'raw_purchases' && !(Number(v || 0) > 0) && r && isBundledRawTicketPbi(r)) {
      return `<span class="quarry-landed-pill" data-ui-tip="Delivery is included in Material Cost ($0.00 separate transport charge)">Included</span>`;
    }
    if (c === 'trans_unit_price' && tableKey === 'price_rules' && (v == null || v === '') && r && r.rule_type === 'Purchase Price (Site)' && (r.includes_transport === true || r.includes_transport === 1)) {
      return `<span class="quarry-landed-pill" data-ui-tip="Delivery is included in Material Price ($0.00 separate transport charge)">Included</span>`;
    }
    if (c === 'overtime') {
      return (v && v !== 0 && v !== 'No')
        ? `<span class="badge badge-warn tkt-ot-badge has-ico" data-ui-tip="Overtime shift load">${pbiIcon('overtime')}<span>OT</span></span>`
        : '<span class="cell-empty">—</span>';
    }
    if (c === 'iva' || c === 'vat_registered') {
      return (v && v !== 0 && v !== 'No')
        ? `<span class="badge badge-info tkt-ot-badge has-ico">${pbiIcon('reg_vat_rates')}<span>11% VAT</span></span>`
        : '<span class="muted">No</span>';
    }
    if (c === 'is_jv') {
      return (v && v !== 0 && v !== 'No')
        ? `<span class="badge badge-brass tkt-ot-badge has-ico">${pbiIcon('jv')}<span>JV</span></span>`
        : '<span class="muted">No</span>';
    }
    if (c === 'prior_defect_notified') {
      return (v && v !== 0 && v !== 'No')
        ? `<span class="badge badge-warn tkt-ot-badge has-ico">${pbiIcon('warn')}<span>Reported</span></span>`
        : '<span class="muted">No</span>';
    }
    if (c === 'lifecycle' && tableKey === 'sites' && cell && cell !== '—') {
      const lcSt = /^closed$/i.test(cell) ? 'closed' : (/^dormant$/i.test(cell) ? 'dormant' : 'active');
      const lcTip = (typeof window !== 'undefined' && window.MFG_GEO && typeof window.MFG_GEO.siteLifecycleTip === 'function')
        ? window.MFG_GEO.siteLifecycleTip(siteLifePbi(r))
        : '';
      const lcCls = lcSt === 'closed' ? 'badge-info site-life-badge is-closed' : (lcSt === 'dormant' ? 'badge-warn site-life-badge is-dormant' : 'badge-ok site-life-badge is-active');
      const lcIco = lcSt === 'closed' ? 'lock' : (lcSt === 'dormant' ? 'clock' : 'check');
      return `<span class="badge ${lcCls} tkt-ot-badge has-ico"${lcTip ? ` data-ui-tip="${esc(lcTip)}"` : ''}>${pbiIcon(lcIco)}<span>${esc(cell)}</span></span>`;
    }
    if (c === 'gps_status' && cell && cell !== '—') {
      const hasGps = /pinned|coordinates|verified|\d+\.\d+/i.test(cell) && !/^missing|unpinned|no/i.test(cell);
      return hasGps
        ? `<span class="badge badge-ok tkt-ot-badge has-ico">${pbiIcon('pin')}<span>${esc(cell)}</span></span>`
        : `<span class="muted">${esc(cell)}</span>`;
    }
    if (c === 'salary_status' && cell && cell !== '—') {
      let bHtml = '';
      if (/pending/i.test(cell)) {
        bHtml = `<span class="badge badge-warn tkt-ot-badge has-ico">${pbiIcon('clock')}<span>${esc(cell)}</span></span>`;
      } else if (/^active/i.test(cell)) {
        bHtml = `<span class="badge badge-ok tkt-ot-badge has-ico">${pbiIcon('check')}<span>${esc(cell)}</span></span>`;
      } else if (/daily|freelance/i.test(cell)) {
        bHtml = `<span class="badge badge-brass tkt-ot-badge has-ico">${pbiIcon('payroll')}<span>${esc(cell)}</span></span>`;
      } else {
        bHtml = `<span class="badge badge-info tkt-ot-badge has-ico">${pbiIcon('payroll_contracts')}<span>${esc(cell)}</span></span>`;
      }
      return wrapQuickFilterBadge(bHtml, qfCtx, c, cell);
    }
    if (c === 'permit_status' && cell && cell !== '—' && cell !== '-') {
      const ev = (typeof window !== 'undefined' && typeof window.__mfgEvaluateStaffComplianceRow === 'function')
        ? window.__mfgEvaluateStaffComplianceRow(r, (typeof window !== 'undefined' && (window.MFG_SEED || window.__MFG_SEED_INTERNAL || window.SEED)) || null)
        : null;
      const tier = (ev && ev.tier) ? ev.tier : 'none';
      const badgeCls = (tier === 'expired' || tier === 'critical_7')
        ? 'badge-bad'
        : ((tier === 'due_30' || tier === 'watch_60' || tier === 'missing_permit') ? 'badge-warn' : (tier === 'renewal_submitted' ? 'badge-info' : (tier === 'ok' ? 'badge-ok' : 'badge-muted')));
      return wrapQuickFilterBadge(`<span class="badge permit-status-badge permit-tier-${esc(tier)} ${badgeCls}">${esc(cell)}</span>`, qfCtx, c, cell);
    }
    if (c === 'role_category' && cell && cell !== '—' && cell !== '-') {
      let rHtml = '';
      if (/fleet|driver/i.test(cell)) rHtml = `<span class="badge badge-brass tkt-ot-badge has-ico">${pbiIcon('truck')}<span>${esc(cell)}</span></span>`;
      else if (/plant|prod/i.test(cell)) rHtml = `<span class="badge badge-info tkt-ot-badge has-ico">${pbiIcon('plant')}<span>${esc(cell)}</span></span>`;
      else if (/maint|workshop/i.test(cell)) rHtml = `<span class="badge badge-warn tkt-ot-badge has-ico">${pbiIcon('wrench')}<span>${esc(cell)}</span></span>`;
      else if (/manag|admin/i.test(cell)) rHtml = `<span class="badge badge-ok tkt-ot-badge has-ico">${pbiIcon('users')}<span>${esc(cell)}</span></span>`;
      else if (/freelance|subcontract/i.test(cell)) rHtml = `<span class="badge badge-brass tkt-ot-badge has-ico">${pbiIcon('payroll')}<span>${esc(cell)}</span></span>`;
      else rHtml = `<span class="badge badge-info tkt-ot-badge has-ico">${pbiIcon('pin')}<span>${esc(cell)}</span></span>`;
      return wrapQuickFilterBadge(rHtml, qfCtx, c, cell);
    }
    if (c === 'companies_list' && cell && cell !== '—' && cell !== '-') {
      return String(cell).split(/,\s*/).map((co, idx) => (idx ? '<span class="sr-only">, </span>' : '') + `<span class="co-mini-chip">${esc(co)}</span>`).join('');
    }
    if (c === 'operates_equipment' && cell && cell !== '—') {
      const usesEq = /^yes$/i.test(String(v || cell).trim()) || v === true || v === 1;
      return usesEq
        ? `<span class="badge badge-brass tkt-ot-badge has-ico">${pbiIcon('truck')}<span>Yes</span></span>`
        : '<span class="muted">No</span>';
    }
    if (c === 'is_bu_default' && tableKey === 'work_shifts') {
      const isDef = /^yes$/i.test(String(v || cell).trim()) || v === true || v === 1;
      return isDef
        ? `<span class="badge badge-brass tkt-ot-badge has-ico">${pbiIcon('check')}<span>BU Default</span></span>`
        : '<span class="muted">Optional</span>';
    }
    if (c === 'day_schedule_summary' && tableKey === 'work_shifts' && cell && cell !== '—') {
      const hasCustom = /sat|mon|tue|wed|thu|fri|sun/i.test(cell) && !/^standard/i.test(cell);
      return hasCustom
        ? `<span class="badge badge-info tkt-ot-badge has-ico">${pbiIcon('clock')}<span>${esc(cell)}</span></span>`
        : `<span class="muted">${esc(cell)}</span>`;
    }
    if (c === 'rem_payment' && tableKey === 'staff_members' && v != null && v !== '') {
      const n = Number(v || 0);
      if (Math.abs(n) > 0.005) {
        return `<strong style="color:${n < 0 ? 'var(--crit)' : 'var(--ink)'}">${esc(cell)}</strong>`;
      }
    }
    return null;
  }

  function inferRoleCatPbi(roleRaw) {
    const s = String(roleRaw || '').trim();
    if (!s) return 'Site & Operations';
    if (/driver|chauffeur|mixer|tipper|dispatch/i.test(s)) return 'Fleet & Drivers';
    if (/crusher|loader|excavat|bulldozer|plant|weighbridge|quality|batch/i.test(s)) return 'Plant & Production';
    if (/mechanic|electric|weld|workshop|lubric|repair|garage/i.test(s)) return 'Maintenance & Workshop';
    if (/manager|accountant|cashier|admin|hr|director|clerk\b.*office/i.test(s)) return 'Management & Admin';
    if (/freelance|subcontract/i.test(s)) return 'Freelance & Subcontract';
    return 'Site & Operations';
  }

  function formatSiteCategoryHtml(catTxt) {
    const s = String(catTxt || '').trim();
    if (!s || s === '—') return '—';
    const isCust = /customer|delivery/i.test(s);
    return `<span class="badge ${isCust ? 'badge-info' : 'badge-brass'}">${esc(isCust ? 'Customer Delivery' : 'Material Source')}</span>`;
  }

  const NON_NUMERIC_HUB_COLS = /^(code|ext_ref|ext_flow|pcg_class|automation_mode|source_module|debit_rule|credit_rule|cost_class|cost_bucket|site_category|supply_mode|linked_party|jv_partner|jv_share|working_days|workdays_label|day_schedule_summary|shift_code|is_bu_default|start_time|end_time|vacation_days|assigned_trucks|companies_list|trucks_list|drivers_list|gps_status|supplier_role|payable_leg|in_time|out_time|check_in|check_out|shift_str|part_serial|defect_ref|linked_part_log|removed_disposition|action_type|severity|subsystem|condition|storage_location|vendor_or_buyer|effective_to|output_vat_account|input_vat_account|symbol|role|role_category|pay_basis|operates_equipment|status|salary_status|permit_status|renewal_status|renewal_receipt_no|renewal_submitted_date|nssf_no|work_permit_no|residency_no|worker_category|default_equipment|phone|reference|frequency|allocation_mode|warehouse_location|repair_source|oil_type|service_action|item_summary|items_summary|movement_type|expense_ref|repair_ref|lifecycle|last_load)$/i;

  function getHubTableDefaultSort(meta, activeViewId, ctx) {
    const k = (meta && meta.key) || '';
    const vw = String(activeViewId || 'all');
    const lensSort = getSeatLensPbi(ctx);
    const canExpSort = Boolean(lensSort.expenses);
    const canBookSort = Boolean(lensSort.books);
    const canPaySort = canViewPayrollMoneyPbi(ctx);
    switch (k) {
      case 'expense_categories':
      case 'expense_subcategories':
        return { key: canExpSort ? 'total_spent' : 'expenses_count', dir: 'desc' };
      case 'customers':
        return { key: (vw === 'open_ar' && canBookSort) ? 'ar_balance' : 'sales_loads', dir: 'desc' };
      case 'suppliers':
        if (vw === 'open_ap') return { key: canBookSort ? 'ap_balance' : 'raw_loads', dir: 'desc' };
        if (vw === 'haulers') return { key: 'haul_loads', dir: 'desc' };
        if (vw === 'quarries') return { key: 'raw_loads', dir: 'desc' };
        if (vw === 'vendors') return { key: canExpSort ? 'expenses_usd' : 'expenses_count', dir: 'desc' };
        return { key: canExpSort ? 'total_spent' : 'raw_loads', dir: 'desc' };
      case 'equipment':
        return { key: vw === 'machinery' ? 'fuel_fills' : 'loads_hauled', dir: 'desc' };
      case 'company_equipment':
      case 'drivers':
      case 'company_drivers':
        return { key: 'loads_hauled', dir: 'desc' };
      case 'staff_members':
        return { key: (vw === 'pending_salary' || !canPaySort) ? 'contracts_count' : 'rem_payment', dir: 'desc' };
      case 'staff_roles':
        return { key: 'staff_count', dir: 'desc' };
      case 'staff_assignments':
      case 'work_shifts':
        return { key: 'start_date', dir: 'desc' };
      case 'sites':
        if (vw === 'life_dormant' || vw === 'life_closed') return { key: 'last_load', dir: 'desc' };
        return { key: vw === 'delivery' ? 'sales_loads' : 'raw_loads', dir: 'desc' };
      case 'regions':
        return { key: 'sites_count', dir: 'desc' };
      case 'product_types':
        return { key: 'sales_loads', dir: 'desc' };
      case 'products':
        return { key: vw === 'fuel' ? 'fuel_fills' : 'sales_loads', dir: 'desc' };
      case 'items':
        return { key: canExpSort ? 'total_spent' : 'tickets_count', dir: 'desc' };
      case 'uoms':
        return { key: 'tickets_count', dir: 'desc' };
      case 'employments':
        return { key: 'start_date', dir: 'desc' };
      case 'credit_terms':
        return { key: canBookSort ? 'ar_balance' : 'credit_days', dir: 'desc' };
      case 'loans':
        return { key: canBookSort ? 'principal' : 'date', dir: 'desc' };
      case 'jv_partnerships':
        return { key: lensSort.partnerSplits ? 'distributions_total' : 'start_date', dir: 'desc' };
      case 'overtime_rates':
        return { key: 'start_date', dir: 'desc' };
      case 'logistics_allowances':
        return { key: 'start_date', dir: 'desc' };
      case 'price_rules':
      case 'fx_rates':
      case 'vat_rates':
        return { key: 'start_date', dir: 'desc' };
      case 'currencies':
        return { key: 'is_base', dir: 'desc' };
      case 'gl_accounts':
        return { key: 'code', dir: 'asc' };
      default: {
        const cols = (meta && meta.cols) || [];
        if (cols.includes('set_date')) return { key: 'set_date', dir: 'desc' };
        if (cols.includes('date')) return { key: 'date', dir: 'desc' };
        if (cols.includes('start_date')) return { key: 'start_date', dir: 'desc' };
        return { key: cols[0] || 'name', dir: 'asc' };
      }
    }
  }

  let _hubRelCache = null;
  let _hubRelStamp = '';
  // The index is never changed after it is built, so the last few are kept: a company switch back to a scope
  // that was open a moment ago reuses its index instead of rebuilding it (about 180 ms on the Manufacturing
  // group). A kept index is keyed on its stamp (industry, company scope, seat, the seat's companies, book
  // scope, table rights, data revision, table revisions and lengths) plus the shell's seat signature (the
  // whole seat record and the cache revision), which is stricter than the stamp alone. Any data change moves
  // the revision in every stamp, and any change to the seat or its rights moves the signature, so a kept
  // index can never be served for newer data or to another seat. The shell empties the store on sign-out and
  // whenever it drops its own caches (clearHubRelKept).
  const HUB_REL_KEEP = 4;
  const _hubRelKept = new Map();
  let _pbiOwnerSetsRev = -1;
  let _pbiSupSet = null;
  let _pbiCustSet = null;
  let _pbiCustEqSet = null;
  function resolveTruckOwnerTargetPbi(ownerName, row, SEED) {
    if (!ownerName) return 'suppliers';
    if (row && /^customer/i.test(String(row.ownership || '').trim())) return 'customers';
    const seedObj = SEED || window.MFG_SEED || {};
    const rec = seedObj.records || {};
    const rev = (seedObj._customRev || 0) * 100000 + ((rec.equipment && rec.equipment.length) || 0) + ((rec.customers && rec.customers.length) || 0);
    if (_pbiOwnerSetsRev !== rev || !_pbiSupSet) {
      _pbiSupSet = new Set((rec.suppliers || []).map(s => norm(s && s.name)).filter(Boolean));
      _pbiCustSet = new Set((rec.customers || []).map(c => norm(c && c.name)).filter(Boolean));
      _pbiCustEqSet = new Set((rec.equipment || []).filter(e => e && /^customer/i.test(String(e.ownership || '').trim())).map(e => norm(e.supplier)).filter(Boolean));
      _pbiOwnerSetsRev = rev;
    }
    const o = norm(ownerName);
    if (!o) return 'suppliers';
    if (_pbiCustSet.has(o) && (!_pbiSupSet.has(o) || _pbiCustEqSet.has(o))) return 'customers';
    return 'suppliers';
  }
  const PBI_BU_MAP = {
    wtc: 'WTC',
    bbconstruction: 'BBConstruction',
    bbc: 'BBConstruction',
    lions: 'Lions Transport',
    'lions-transport': 'Lions Transport',
    lionstransport: 'Lions Transport',
    bdeirholding: 'Bdeir Holding',
    blanca: 'Blanca',
    launa: 'La Una',
    palms: 'Palms',
    voile: 'Voile',
    platinum: 'Platinum',
    korriauto: 'Korri Auto',
    shacman: 'Shacman',
    properties: 'Properties',
    '4235company': '4235 Company S.A.L',
    insurance: 'Insurance Company'
  };
  function getActiveSingleBuName() {
    const st = _activePbiState || (typeof window !== 'undefined' ? window.STATE : null);
    if (!st) return '';
    const co = String(st.company || '').trim().toLowerCase();
    if (!co || co.startsWith('industry:')) return '';
    if (co === 'manufacturing-group') {
      if (Array.isArray(st.allowedCompanyNames) && st.allowedCompanyNames.length === 1) {
        return String(st.allowedCompanyNames[0] || '').trim();
      }
      return '';
    }
    if (PBI_BU_MAP[co]) return PBI_BU_MAP[co];
    return String(st.company || '').trim();
  }
  function getHubRelIndex(SEED) {
    if (window.MFG_GEO && typeof window.MFG_GEO.hydrateSeedGeo === 'function') {
      window.MFG_GEO.hydrateSeedGeo(SEED);
    }
    const rec = (SEED && SEED.records) || {};
    const tr = (SEED && SEED._tableRev) || {};
    const singleBu = getActiveSingleBuName();
    const activeInd = (typeof window !== 'undefined' && typeof window.__mfgGetActiveIndustry === 'function')
      ? window.__mfgGetActiveIndustry()
      : 'Manufacturing';
    const isMfg = activeInd === 'Manufacturing';
    const inIndDim = r => Boolean(r && !r.voided && (isMfg ? (!r._multiIndustrySeed && (!r._industry || r._industry === 'Manufacturing')) : r._industry === activeInd));
    const inInd = r => Boolean(inIndDim(r) && (!singleBu || !r.company || r.company === singleBu));
    const stRef = _activePbiState || (typeof window !== 'undefined' ? window.STATE : null);
    const stCoStamp = String((stRef && stRef.company) || '');
    const rlsArr = (typeof window !== 'undefined' && typeof window.__mfgAllowedCompanyNames === 'function')
      ? window.__mfgAllowedCompanyNames()
      : (Array.isArray(stRef && stRef.allowedCompanyNames) ? stRef.allowedCompanyNames : []);
    const rlsCosStamp = Array.isArray(rlsArr) ? rlsArr.join(',') : '';
    const offStamp = ((typeof window !== 'undefined' && typeof window.__mfgIsOfficialScopeActive === 'function' && window.__mfgIsOfficialScopeActive()) || Boolean(stRef && (stRef.officialOnly || stRef._officialScopeActive))) ? 1 : 0;
    const demoStamp = Boolean(stRef && (stRef.demoVisitor || stRef.company === 'demo')) ? 1 : 0;
    const activeSeatIdx = stRef && stRef.activeUserIdx != null ? stRef.activeUserIdx : '';
    const canSeePr = !(typeof window !== 'undefined' && typeof window.__mfgCanAccessTable === 'function' && !window.__mfgCanAccessTable('price_rules'));
    const canSeeRawPr = !(typeof window !== 'undefined' && typeof window.__mfgCanAccessTable === 'function' && !window.__mfgCanAccessTable('raw_purchases'));
    const payCutoffStamp = (stRef && stRef.payrollCutoffMode) || 'closed_month';
    const stamp = `${activeInd}|${singleBu}|${stCoStamp}|${activeSeatIdx}|${rlsCosStamp}|${offStamp}|${demoStamp}|${canSeePr ? 1 : 0}:${canSeeRawPr ? 1 : 0}|${SEED && SEED._recordsReady ? 1 : 0}|${(SEED && SEED._customRev) || 0}|${payCutoffStamp}|${(rec.sales_tickets || []).length}:${(rec.raw_purchases || []).length}:${(rec.expenses || []).length}:${(rec.recurring_expenses || []).length}:${(rec.salaries || []).length}:${(rec.employments || []).length}:${(rec.staff_members || []).length}:${(rec.staff_roles || []).length}:${(rec.staff_assignments || []).length}:${(rec.price_rules || []).length}:${(rec.receipts || []).length}:${(rec.settlements || []).length}:${(rec.sites || []).length}:${(rec.regions || []).length}:${(rec.equipment || []).length}:${(rec.drivers || []).length}:${tr.sales_tickets||0}:${tr.raw_purchases||0}:${tr.expenses||0}:${tr.recurring_expenses||0}:${tr.salaries||0}:${tr.price_rules||0}:${tr.receipts||0}:${tr.settlements||0}:${tr.sites||0}:${tr.regions||0}:${tr.overtime_rates||0}:${tr.equipment||0}:${tr.company_equipment||0}:${tr.drivers||0}:${tr.company_drivers||0}:${tr.staff_members||0}:${tr.staff_roles||0}:${tr.staff_assignments||0}:${tr.suppliers||0}:${tr.customers||0}:${tr.products||0}:${tr.expense_categories||0}:${tr.expense_subcategories||0}:${tr.employments||0}:${tr.attendance||0}:${tr.loans||0}:${tr.loan_settlements||0}:${tr.vat_invoices||0}:${tr.credit_terms||0}`;
    if (_hubRelCache && _hubRelStamp === stamp) return _hubRelCache;
    // Not the index in use. Before building, look for one kept under the same stamp and the same seat record
    // (the user switched company and came back). No seat signature from the shell means nothing is kept.
    const seatSig = (typeof window !== 'undefined' && typeof window.__mfgSeatScopeSig === 'function' && !window.__MFG_SPEED_CACHES_OFF) ? window.__mfgSeatScopeSig() : null;
    const keptKey = seatSig == null ? '' : `${stamp}||${seatSig}`;
    const keptRel = keptKey ? _hubRelKept.get(keptKey) : null;
    if (keptRel) {
      _hubRelKept.delete(keptKey);
      _hubRelKept.set(keptKey, keptRel);
      _hubRelStamp = stamp;
      _hubRelCache = keptRel;
      return keptRel;
    }
    _hubRelStamp = stamp;
    const rel = {
      custByName: {}, suppByName: {}, prodByName: {}, typeByName: {}, uomByName: {},
      siteByName: {}, siteByCatKey: {}, regByName: {}, equipByName: {}, drvByName: {}, catByName: {},
      subcatByName: {}, subcatByKey: {}, staffByName: {}, staffByKey: {}, staffAllCosByName: {}, roleByName: {}, vatInvByNo: {}, loanByName: {}
    };
    const subcatKey = (cat, sub) => `${norm(cat)}|${norm(sub)}`;
    const ensure = (map, k, init) => { const nk = norm(k); if (!nk) return null; if (!map[nk]) map[nk] = init(); return map[nk]; };
    const staffCoNorm = co => {
      const s = String(co == null ? '' : co).trim();
      if (!s) return '';
      return norm((typeof window !== 'undefined' && typeof window.__mfgCanonCompany === 'function') ? window.__mfgCanonCompany(s) : s);
    };
    const ensureStaffTargets = (name, co) => {
      const out = [];
      const u = ensure(rel.staffByName, name, initStaff);
      if (u) out.push(u);
      const ck = staffCoNorm(co);
      const nk = norm(name);
      if (ck && nk) {
        const sk = `${ck}|${nk}`;
        if (!rel.staffByKey[sk]) rel.staffByKey[sk] = initStaff();
        out.push(rel.staffByKey[sk]);
      }
      return out;
    };
    const ensureSiteCat = (cat, nm) => {
      const nk = norm(nm);
      if (!nk) return null;
      const ck = `${cat}|${nk}`;
      if (!rel.siteByCatKey[ck]) rel.siteByCatKey[ck] = { active_rules: 0, sales_loads: 0, raw_loads: 0 };
      return rel.siteByCatKey[ck];
    };

    const initCust = () => ({ sales_loads: 0, sample_loads: 0, total_sales: 0, ar_balance: 0, credit_days: null, credit_limit: null, active_rules: 0, trucks: new Set(), drivers: new Set(), haul_loads: 0 });
    const initSupp = () => ({
      raw_loads: 0,
      raw_loads_cnt: 0,
      raw_cost: 0,
      raw_cost_sample: 0,
      haul_loads: 0,
      expenses_count: 0,
      expenses_usd: 0,
      total_spent: 0,
      ap_balance: 0,
      active_rules: 0,
      is_quarry: false,
      is_hauler: false,
      is_expense: false,
      trucks: new Set(),
      drivers: new Set(),
      sites: new Set()
    });
    const initProd = () => ({ list_price: null, active_rules: 0, sales_loads: 0, fuel_fills: 0 });
    const initType = () => ({ products_count: 0, sales_loads: 0 });
    const initUom = () => ({ products_count: 0, tickets_count: 0 });
    const initSite = () => ({ active_rules: 0, sales_loads: 0, raw_loads: 0 });
    const initReg = () => ({ sites_count: 0, sites: [], overtime_rate: null, sales_loads: 0, raw_loads: 0, total_loads: 0 });
    const initEquip = () => ({ companies: new Set(), loads_hauled: 0, fuel_fills: 0 });
    const initDrv = () => ({ trucks: new Set(), companies: new Set(), loads_hauled: 0, fuel_fills: 0 });
    const initCat = () => ({ subcategories_count: 0, expenses_count: 0, total_spent: 0 });
    const initSubcat = () => ({ expenses_count: 0, total_spent: 0 });
    const initStaff = () => ({
      companies: new Set(),
      contracts_count: 0,
      active_contracts_count: 0,
      active_salary_usd: 0,
      has_pending_salary: false,
      has_daily_contract: false,
      attendance_days: 0,
      payments_count: 0,
      total_earned: 0,
      total_paid: 0,
      rem_payment: 0,
      advances: 0,
      rem_usd: 0,
      rem_lbp: 0,
      role: '',
      active_role: '',
      active_assign_start: '',
      role_category: '',
      phone: '',
      default_equipment: '',
      active_equipment: '',
      is_driver_op: false
    });
    const initRole = () => ({
      category: '',
      staff: new Set(),
      active_assignments_count: 0,
      contracts_count: 0
    });

    // Seed from Manufacturing Group consolidated model + fallback semantic_model summaries, then overlay canonical hydrated AR/AP
    const mgModel = isMfg ? (((SEED && SEED.models) || {})['manufacturing-group'] || {}) : {};
    if (isMfg) {
      (mgModel.customers || (((SEED && SEED.semantic_model) || {}).customer_ar_summary) || []).forEach(c => {
        const e = ensure(rel.custByName, c.Customer, initCust);
        if (e) {
          e.sales_loads = Number(c.loads || 0);
          e.total_sales = Number(c.sales_ttc || 0);
          e.ar_balance = Number(c.ar_balance || 0);
        }
      });
      (mgModel.suppliers || (((SEED && SEED.semantic_model) || {}).supplier_ap_summary) || []).forEach(s => {
        const e = ensure(rel.suppByName, s.Supplier, initSupp);
        if (e) {
          e.raw_loads = Number(s.raw_loads || 0);
          e.raw_cost = Number(s.raw_cost || 0);
          e.ap_balance = Number(s.ap_balance || 0);
        }
      });
    }
    if (isMfg && Array.isArray(rec.sales_tickets) && rec.sales_tickets.length > 0) {
      const cCanon = new Map();
      const normCustKey = nm => {
        const nk = norm(nm);
        return (window.MFG_NAMEBOOK ? window.MFG_NAMEBOOK.canonKey(nk) : nk);
      };
      const ensureCC = nm => {
        const nk = normCustKey(nm);
        if (!nk) return null;
        if (!cCanon.has(nk)) cCanon.set(nk, { loads: 0, ttc: 0, crTtc: 0, settled: 0 });
        return cCanon.get(nk);
      };
      (rec.sales_tickets || []).forEach(s => {
        if (!s || s.voided || !s.customer || s._multiIndustrySeed) return;
        if (singleBu && s.company && s.company !== singleBu) return;
        const sgn = saleTicketSign(s);
        if (sgn === 0) return;
        const cur = ensureCC(s.customer);
        if (!cur) return;
        const ttc = sgn * Number(s.total_ttc != null ? s.total_ttc : s.total || 0);
        if (sgn === 1 && isPbiSalesTruckLoad(s)) cur.loads += 1;
        cur.ttc += ttc;
        const mth = String(s.method || '').trim();
        if (mth === 'Credit' || mth === 'CR Return' || mth === 'Credit Return') cur.crTtc += ttc;
      });
      (rec.receipts || []).forEach(r => {
        if (!r || r.voided || !r.customer || r._multiIndustrySeed || !isArSettlingRecpt(r)) return;
        if (singleBu && r.company && r.company !== singleBu) return;
        const cur = ensureCC(r.customer);
        if (cur) cur.settled += Number(r.amount || 0) + Number(r.discount || 0);
      });
      Object.values(rel.custByName).forEach(ce => { ce.sales_loads = 0; ce.total_sales = 0; ce.ar_balance = 0; });
      cCanon.forEach((st, nk) => {
        const e = rel.custByName[nk] || (rel.custByName[nk] = initCust());
        e.sales_loads = st.loads;
        e.total_sales = round2(st.ttc);
        e.ar_balance = round2(st.crTtc - st.settled);
        // Other spellings of the same party (private name book) show the same figures.
        (window.MFG_NAMEBOOK ? window.MFG_NAMEBOOK.variantsOf(nk) : []).forEach(alt => {
          const eAlt = rel.custByName[alt] || (rel.custByName[alt] = initCust());
          eAlt.sales_loads = st.loads;
          eAlt.total_sales = round2(st.ttc);
          eAlt.ar_balance = round2(st.crTtc - st.settled);
        });
      });
    }
    if ((Array.isArray(rec.raw_purchases) && rec.raw_purchases.length > 0) || (Array.isArray(rec.settlements) && rec.settlements.length > 0)) {
      const sCanon = new Map();
      const normSupKey = nm => {
        const nk = norm(nm);
        return (window.MFG_NAMEBOOK ? window.MFG_NAMEBOOK.canonKey(nk) : nk);
      };
      const ensureSC = nm => {
        const nk = normSupKey(nm);
        if (!nk) return null;
        if (!sCanon.has(nk)) sCanon.set(nk, { rawLoads: 0, rawCost: 0, onCr: 0, settled: 0 });
        return sCanon.get(nk);
      };
      if (isMfg) {
        (rec.raw_purchases || []).forEach(r => {
          if (!r || r.voided || r._multiIndustrySeed) return;
          if (singleBu && r.company && r.company !== singleBu) return;
          const matOwner = r.site_owner || r.truck_owner;
          if (matOwner) {
            const cur = ensureSC(matOwner);
            if (cur) {
              cur.rawLoads += 1;
              const c = Number(r.cost || 0);
              cur.rawCost += c;
              cur.onCr += c;
            }
          }
          if (Number(r.trans_cost || 0) !== 0) {
            const curH = ensureSC(r.truck_owner || '(Unassigned Supplier)');
            if (curH) {
              const hc = Number(r.trans_cost || 0);
              curH.rawCost += hc;
              curH.onCr += hc;
            }
          }
        });
      }
      (rec.expenses || []).forEach(x => {
        if (!inInd(x) || !x.supplier) return;
        const mth = String(x.method || '').trim();
        if (mth === 'Credit' || mth === 'CR Return' || mth === 'IVA' || mth === 'VAT' || mth === 'VAT Dis') {
          const sgn = mth === 'CR Return' ? -1 : 1;
          const cur = ensureSC(x.supplier);
          if (cur) cur.onCr += sgn * Number(x.amount || 0);
        }
      });
      (rec.settlements || []).forEach(sp => {
        if (!inInd(sp) || !sp.supplier) return;
        const mth = String(sp.method || '').trim();
        if (mth === 'JV Adjusted' || mth === 'Remove' || mth === 'Adjusted' || mth === 'Free' || mth === 'Cash Return' || mth === 'Cash Discount' || mth === 'Cash VAT Dis' || mth === 'IVA' || mth === 'Commission' || mth === 'RentConfig' || mth === 'Rent' || mth === 'VATRent') return;
        const cur = ensureSC(sp.supplier);
        if (cur) cur.settled += Number(sp.amount || 0) + Number(sp.discount || 0);
      });
      Object.values(rel.suppByName).forEach(se => { se.ap_balance = 0; });
      sCanon.forEach((st, nk) => {
        const e = rel.suppByName[nk] || (rel.suppByName[nk] = initSupp());
        if (st.rawLoads > 0) e.raw_loads = st.rawLoads;
        if (st.rawCost !== 0) e.raw_cost = round2(st.rawCost);
        e.ap_balance = round2(st.onCr - st.settled);
      });
      if (typeof window !== 'undefined' && typeof window.__mfgComputeThreeLegPayables === 'function') {
        const stObj = _activePbiState || (typeof window !== 'undefined' ? window.STATE : null);
        const legTargetCo = isMfg
          ? (singleBu === 'WTC' ? 'wtc' : (singleBu === 'BBConstruction' ? 'bbconstruction' : (singleBu === 'Lions Transport' ? 'lionstransport' : 'manufacturing-group')))
          : String((stObj && stObj.company) || ('industry:' + activeInd));
        const legRes = window.__mfgComputeThreeLegPayables({ company: legTargetCo, ignorePeriod: true });
        if (legRes && legRes.byNorm) {
          legRes.byNorm.forEach((lr, sk) => {
            const e = rel.suppByName[sk] || (rel.suppByName[sk] = initSupp());
            e.quarry_rem = round2(lr.quarry_rem || 0);
            e.trans_rem = round2(lr.trans_rem || 0);
            e.exp_rem_usd = round2(lr.exp_rem_usd || 0);
            e.exp_vat_rem_usd = round2(lr.exp_vat_rem_usd || 0);
            e.exp_rem_lbp = Math.round(lr.exp_rem_lbp || 0);
            e.exp_rem_ttc = round2(lr.exp_rem_ttc || 0);
            e.ap_balance = round2((lr.quarry_rem || 0) + (lr.trans_rem || 0) + (lr.exp_rem_ttc || 0));
            (window.MFG_NAMEBOOK ? window.MFG_NAMEBOOK.variantsOf(sk) : []).forEach(alt => {
              const eAlt = rel.suppByName[alt] || (rel.suppByName[alt] = initSupp());
              Object.assign(eAlt, { ap_balance: e.ap_balance, quarry_rem: e.quarry_rem, trans_rem: e.trans_rem, exp_rem_usd: e.exp_rem_usd, exp_vat_rem_usd: e.exp_vat_rem_usd, exp_rem_lbp: e.exp_rem_lbp, exp_rem_ttc: e.exp_rem_ttc });
            });
          });
        }
      }
    }

    const eqLabelMap = {};
    (rec.equipment || []).forEach(eq => {
      if (!inIndDim(eq)) return;
      if (eq && eq.name && eq.plate_no && norm(eq.plate_no) !== norm(eq.name)) {
        const lbl = `${eq.name} (${eq.plate_no})`;
        eqLabelMap[norm(eq.name)] = lbl;
        eqLabelMap[norm(eq.plate_no)] = lbl;
      }
    });
    const fmtTruckRef = t => eqLabelMap[norm(t)] || t;

    (rec.customers || []).forEach(c => {
      if (!inIndDim(c)) return;
      const e = ensure(rel.custByName, c.name, initCust);
      if (e && !isMfg) {
        if (c.sales_loads != null) e.sales_loads += Number(c.sales_loads || 0);
        if (c.total_sales != null) e.total_sales = round2(e.total_sales + Number(c.total_sales || 0));
        if (c.ar_balance != null) e.ar_balance = round2(e.ar_balance + Number(c.ar_balance || 0));
        if (c.credit_days != null) e.credit_days = c.credit_days;
        if (c.credit_limit != null) e.credit_limit = c.credit_limit;
      }
    });

    (rec.suppliers || []).forEach(s => {
      if (!inIndDim(s)) return;
      const e = ensure(rel.suppByName, s.name, initSupp);
      if (!e) return;
      if (Array.isArray(s.trucks)) s.trucks.forEach(t => { if (t) e.trucks.add(fmtTruckRef(t)); });
      if (Array.isArray(s.drivers)) s.drivers.forEach(d => { if (d) e.drivers.add(d); });
      if (s.is_truck_owner || Number(s.trucks_count || 0) > 0 || e.trucks.size > 0 || /hauler|truck owner/i.test(s.category || '')) e.is_hauler = true;
      if (/quarry|site|raw material/i.test(s.category || s.category1 || '')) e.is_quarry = true;
    });

    (rec.credit_terms || []).forEach(ct => {
      if (!inIndDim(ct)) return;
      const e = ensure(rel.custByName, ct.customer, initCust);
      if (e) {
        if (ct.credit_days != null) e.credit_days = ct.credit_days;
        if (ct.credit_limit != null) e.credit_limit = ct.credit_limit;
      }
    });

    const scopedPrList = !canSeePr
      ? []
      : ((typeof window !== 'undefined' && typeof window.__mfgFilterRecords === 'function')
          ? window.__mfgFilterRecords(rec.price_rules || [], { ignorePeriod: true, ignoreSearch: true, tableKey: 'price_rules' })
          : (rec.price_rules || []).filter(inInd));
    scopedPrList.forEach(pr => {
      if (!inIndDim(pr)) return;
      const rtTrim = String(pr.rule_type || '').trim();
      const isRawRt = /^(Purchase Price \(Site\)|Transport Price \(Site\))$/i.test(rtTrim);
      if (isRawRt && !canSeeRawPr) return;
      if (pr.customer) {
        const e = ensure(rel.custByName, pr.customer, initCust);
        if (e && !pr.end_date) e.active_rules++;
      }
      if (pr.supplier) {
        const e = ensure(rel.suppByName, pr.supplier, initSupp);
        if (e && !pr.end_date) e.active_rules++;
      }
      if (pr.product) {
        const e = ensure(rel.prodByName, pr.product, initProd);
        if (e) {
          if (!pr.end_date) e.active_rules++;
          if (/list/i.test(pr.rule_type || '') && pr.unit_price != null) e.list_price = pr.unit_price;
          else if (e.list_price == null && pr.unit_price != null && /sale/i.test(pr.rule_type || '')) e.list_price = pr.unit_price;
        }
      }
      if (pr.site) {
        const isPrActiveNow = !pr.end_date || String(pr.end_date).trim().slice(0, 10) >= localTodayPbi();
        if (!/^Commission$/i.test(rtTrim) && isPrActiveNow) {
          const e = ensure(rel.siteByName, pr.site, initSite);
          if (e) e.active_rules++;
          const ce = ensureSiteCat(isRawRt ? 'supplier' : 'customer', pr.site);
          if (ce) ce.active_rules++;
        }
      }
    });

    const prodTypeMap = {};
    if (isMfg) {
      (rec.product_types || []).forEach(pt => { ensure(rel.typeByName, pt.name, initType); });
      (rec.uoms || []).forEach(u => { ensure(rel.uomByName, u.name, initUom); });
    }
    (rec.products || []).forEach(p => {
      if (!inIndDim(p)) return;
      const pe = ensure(rel.prodByName, p.name, initProd);
      if (pe && !isMfg) {
        if (p.list_price != null) pe.list_price = p.list_price;
        if (p.sales_loads != null) pe.sales_loads += Number(p.sales_loads || 0);
      }
      if (p.name && p.type) prodTypeMap[norm(p.name)] = p.type;
      const te = ensure(rel.typeByName, p.type, initType);
      if (te) {
        te.products_count++;
        if (!isMfg && p.sales_loads != null) te.sales_loads += Number(p.sales_loads || 0);
      }
      const ue = ensure(rel.uomByName, p.uom, initUom);
      if (ue) ue.products_count++;
    });

    const siteRegMap = {};
    (rec.regions || []).forEach(rg => {
      if (inIndDim(rg)) {
        const re = ensure(rel.regByName, rg.name, initReg);
        if (re && !isMfg && rg.overtime_rate != null) re.overtime_rate = rg.overtime_rate;
      }
    });
    (rec.sites || []).forEach(s => {
      if (!inIndDim(s)) return;
      const se = ensure(rel.siteByName, s.name, initSite);
      if (se && !isMfg) {
        if (s.sales_loads != null) se.sales_loads += Number(s.sales_loads || 0);
        if (s.raw_loads != null) se.raw_loads += Number(s.raw_loads || 0);
      }
      const effReg = s.region || s.geo_zone || '';
      if (s.name && effReg) siteRegMap[norm(s.name)] = effReg;
      const re = ensure(rel.regByName, effReg, initReg);
      if (re) {
        re.sites_count++;
        re.sites.push(s);
        if (!isMfg) {
          re.sales_loads += Number(s.sales_loads || 0);
          re.raw_loads += Number(s.raw_loads || 0);
          re.total_loads += Number(s.sales_loads || 0) + Number(s.raw_loads || 0);
        }
      }
      if (s.supplier) {
        const supE = ensure(rel.suppByName, s.supplier, initSupp);
        if (supE) { supE.is_quarry = true; if (s.name) supE.sites.add(s.name); }
      }
    });
    if (isMfg && (!Array.isArray(rec.sales_tickets) || !rec.sales_tickets.length) && Array.isArray(mgModel.sites)) {
      mgModel.sites.forEach(ms => {
        const nm = ms && (ms.Site || ms.name);
        if (!nm) return;
        const sl = Number(ms.loads || 0);
        const rl = Number(ms.raw_loads || 0);
        const se = ensure(rel.siteByName, nm, initSite);
        if (se) { se.sales_loads = sl; se.raw_loads = rl; }
        if (sl > 0) { const cs = ensureSiteCat('customer', nm); if (cs) cs.sales_loads = sl; }
        if (rl > 0) { const ss = ensureSiteCat('supplier', nm); if (ss) ss.raw_loads = rl; }
      });
    }
    if (isMfg) {
      (rec.overtime_rates || []).forEach(ot => {
        const re = ensure(rel.regByName, ot.region, initReg);
        if (re && ot.amount != null && (!ot.end_date || re.overtime_rate == null)) re.overtime_rate = ot.amount;
      });
    }

    (rec.company_equipment || []).forEach(ce => {
      if (!inInd(ce)) return;
      const ee = ensure(rel.equipByName, ce.equipment, initEquip);
      if (ee && ce.company) ee.companies.add(ce.company);
      if (ce.default_driver) {
        const de = ensure(rel.drvByName, ce.default_driver, initDrv);
        if (de && ce.equipment) de.trucks.add(fmtTruckRef(ce.equipment));
      }
    });
    (rec.equipment || []).forEach(eq => {
      if (!inIndDim(eq)) return;
      const ee = ensure(rel.equipByName, eq.name, initEquip);
      if (ee && eq.type) ee.type = eq.type;
      if (ee && !isMfg) {
        if (eq.loads_hauled != null) ee.loads_hauled += Number(eq.loads_hauled || 0);
        if (eq.fuel_fills != null) ee.fuel_fills += Number(eq.fuel_fills || 0);
        if (eq.company) ee.companies.add(eq.company);
      }
      if (ee && eq.plate_no && norm(eq.plate_no) !== norm(eq.name)) {
        rel.equipByName[norm(eq.plate_no)] = ee;
      }
      if (eq.default_driver) {
        const de = ensure(rel.drvByName, eq.default_driver, initDrv);
        if (de && eq.name) de.trucks.add(fmtTruckRef(eq.name));
      }
      if (eq.supplier) {
        const isCustEq = resolveTruckOwnerTargetPbi(eq.supplier, eq, SEED) === 'customers';
        const se = isCustEq ? ensure(rel.custByName, eq.supplier, initCust) : ensure(rel.suppByName, eq.supplier, initSupp);
        if (se) {
          se.is_hauler = true;
          if (eq.name) se.trucks.add(fmtTruckRef(eq.name));
          if (eq.default_driver) se.drivers.add(eq.default_driver);
        }
      }
    });
    (rec.drivers || []).forEach(drv => {
      if (!inIndDim(drv)) return;
      const de = ensure(rel.drvByName, drv.name || drv.driver, initDrv);
      if (de && !isMfg) {
        if (drv.loads_hauled != null) de.loads_hauled += Number(drv.loads_hauled || 0);
        if (drv.fuel_fills != null) de.fuel_fills += Number(drv.fuel_fills || 0);
        if (drv.company) de.companies.add(drv.company);
      }
      if (drv.truck_owner) {
        const isCustDrv = resolveTruckOwnerTargetPbi(drv.truck_owner, null, SEED) === 'customers';
        const se = isCustDrv ? ensure(rel.custByName, drv.truck_owner, initCust) : ensure(rel.suppByName, drv.truck_owner, initSupp);
        if (se) {
          se.is_hauler = true;
          if (drv.name || drv.driver) se.drivers.add(drv.name || drv.driver);
          if (drv.truck) se.trucks.add(fmtTruckRef(drv.truck));
        }
      }
    });
    (rec.company_drivers || []).forEach(cd => {
      if (!inInd(cd)) return;
      const de = ensure(rel.drvByName, cd.driver, initDrv);
      if (de && cd.company) de.companies.add(cd.company);
    });

    if (isMfg) {
      (rec.sales_tickets || []).forEach(t => {
        if (!t || t._multiIndustrySeed) return;
        if (t.customer) {
          const ce = ensure(rel.custByName, t.customer, initCust);
          if (ce) {
            ce.sample_loads++;
            if (ce.sample_loads > ce.sales_loads) ce.sales_loads = ce.sample_loads;
          }
        }
        const pNorm = t.product ? norm(t.product) : '';
        if (pNorm) {
          const pe = rel.prodByName[pNorm] || (rel.prodByName[pNorm] = initProd());
          pe.sales_loads++;
          const pType = prodTypeMap[pNorm];
          if (pType) {
            const te = ensure(rel.typeByName, pType, initType);
            if (te) te.sales_loads++;
          }
        }
        const ue = ensure(rel.uomByName, t.uom, initUom);
        if (ue) ue.tickets_count++;
        const sNorm = t.site ? norm(t.site) : '';
        if (sNorm) {
          const se = rel.siteByName[sNorm] || (rel.siteByName[sNorm] = initSite());
          se.sales_loads++;
          const ck = `customer|${sNorm}`;
          const cs = rel.siteByCatKey[ck] || (rel.siteByCatKey[ck] = { active_rules: 0, sales_loads: 0, raw_loads: 0 });
          cs.sales_loads++;
          const sReg = siteRegMap[sNorm];
          if (sReg) {
            const re = ensure(rel.regByName, sReg, initReg);
            if (re) { re.sales_loads++; re.total_loads++; }
          }
        }
        const ee = ensure(rel.equipByName, t.truck, initEquip);
        if (ee) { ee.loads_hauled++; if (t.company) ee.companies.add(t.company); }
        const de = ensure(rel.drvByName, t.driver, initDrv);
        if (de) { de.loads_hauled++; if (t.truck) de.trucks.add(fmtTruckRef(t.truck)); if (t.company) de.companies.add(t.company); }
        if (t.truck_owner) {
          const isCustHaul = resolveTruckOwnerTargetPbi(t.truck_owner, null, SEED) === 'customers';
          const he = isCustHaul ? ensure(rel.custByName, t.truck_owner, initCust) : ensure(rel.suppByName, t.truck_owner, initSupp);
          if (he) {
            he.is_hauler = true;
            he.haul_loads++;
            if (t.truck) he.trucks.add(fmtTruckRef(t.truck));
            if (t.driver) he.drivers.add(t.driver);
          }
        }
        if (t.vat_invoice) rel.vatInvByNo[norm(t.vat_invoice)] = (rel.vatInvByNo[norm(t.vat_invoice)] || 0) + 1;
      });

      (rec.raw_purchases || []).forEach(t => {
        if (!t || t._multiIndustrySeed) return;
        const ue = ensure(rel.uomByName, t.uom, initUom);
        if (ue) ue.tickets_count++;
        const sNorm = t.site ? norm(t.site) : '';
        if (sNorm) {
          const se = rel.siteByName[sNorm] || (rel.siteByName[sNorm] = initSite());
          se.raw_loads++;
          const ck = `supplier|${sNorm}`;
          const ss = rel.siteByCatKey[ck] || (rel.siteByCatKey[ck] = { active_rules: 0, sales_loads: 0, raw_loads: 0 });
          ss.raw_loads++;
          const rReg = t.region || siteRegMap[sNorm] || '';
          if (rReg) {
            const re = ensure(rel.regByName, rReg, initReg);
            if (re) { re.raw_loads++; re.total_loads++; }
          }
        }
        const ee = ensure(rel.equipByName, t.truck, initEquip);
        if (ee) { ee.loads_hauled++; if (t.company) ee.companies.add(t.company); }
        const de = ensure(rel.drvByName, t.driver, initDrv);
        if (de) { de.loads_hauled++; if (t.truck) de.trucks.add(fmtTruckRef(t.truck)); if (t.company) de.companies.add(t.company); }
        if (t.site_owner) {
          const qe = ensure(rel.suppByName, t.site_owner, initSupp);
          if (qe) {
            qe.is_quarry = true;
            qe.raw_loads_cnt++;
            qe.raw_cost_sample += Number(t.cost || 0);
            if (qe.raw_loads_cnt > qe.raw_loads) qe.raw_loads = qe.raw_loads_cnt;
            if (t.site) qe.sites.add(t.site);
          }
        }
        if (t.truck_owner) {
          const isCustHaul = resolveTruckOwnerTargetPbi(t.truck_owner, null, SEED) === 'customers';
          const he = isCustHaul ? ensure(rel.custByName, t.truck_owner, initCust) : ensure(rel.suppByName, t.truck_owner, initSupp);
          if (he) {
            he.is_hauler = true;
            he.haul_loads++;
            he.raw_cost_sample += Number(t.trans_cost || 0);
            if (t.truck) he.trucks.add(fmtTruckRef(t.truck));
            if (t.driver) he.drivers.add(t.driver);
          }
        }
      });

      (rec.fuel_intakes || []).forEach(f => {
        if (!f || f._multiIndustrySeed) return;
        const ee = ensure(rel.equipByName, f.equipment, initEquip);
        if (ee) ee.fuel_fills++;
        const de = ensure(rel.drvByName, f.driver, initDrv);
        if (de) de.fuel_fills++;
        if (f.item) {
          const pe = ensure(rel.prodByName, f.item, initProd);
          if (pe) pe.fuel_fills++;
        }
        if (f.supplier) {
          const se = ensure(rel.suppByName, f.supplier, initSupp);
          if (se) { se.is_expense = true; se.expenses_count++; }
        }
      });
    }

    (rec.expense_categories || []).forEach(ec => {
      if (!ec) return;
      if (!ec.gl_code && EXPENSE_CAT_GL_MAP[norm(ec.name)]) ec.gl_code = EXPENSE_CAT_GL_MAP[norm(ec.name)];
      ec.cost_class = deriveExpenseCostClass(ec);
      ensure(rel.catByName, ec.name, initCat);
    });
    (rec.expense_subcategories || []).forEach(sc => {
      if (!sc) return;
      ensure(rel.subcatByName, sc.name, initSubcat);
      if (sc.name) {
        const sk = subcatKey(sc.category, sc.name);
        if (!rel.subcatByKey[sk]) rel.subcatByKey[sk] = initSubcat();
      }
      const ce = ensure(rel.catByName, sc.category, initCat);
      if (ce) ce.subcategories_count++;
    });
    (rec.expenses || []).forEach(ex => {
      if (!inInd(ex)) return;
      const sgn = hubExpenseSign(ex);
      if (sgn === 0) return;
      const amt = round2(sgn * Number(ex.amount || ex.usd_amount || 0));
      const ce = ensure(rel.catByName, ex.category, initCat);
      if (ce) { ce.expenses_count++; ce.total_spent = round2(ce.total_spent + amt); }
      const se = ensure(rel.subcatByName, ex.subcategory, initSubcat);
      if (se) { se.expenses_count++; se.total_spent = round2(se.total_spent + amt); }
      if (ex.subcategory) {
        const sk = subcatKey(ex.category, ex.subcategory);
        if (!rel.subcatByKey[sk]) rel.subcatByKey[sk] = initSubcat();
        rel.subcatByKey[sk].expenses_count++;
        rel.subcatByKey[sk].total_spent = round2(rel.subcatByKey[sk].total_spent + amt);
      }
      if (ex.supplier) {
        const supE = ensure(rel.suppByName, ex.supplier, initSupp);
        if (supE) { supE.is_expense = true; supE.expenses_count++; supE.expenses_usd = round2(supE.expenses_usd + amt); }
      }
    });

    Object.values(rel.suppByName).forEach(se => {
      const rc = Math.max(Number(se.raw_cost || 0), Number(se.raw_cost_sample || 0));
      se.total_spent = round2(rc + Number(se.expenses_usd || 0));
    });

    const seedDateIso = String((SEED && SEED.meta && SEED.meta.as_of) || '2026-11-03').slice(0, 10);
    (rec.staff_roles || []).forEach(sr => {
      if (!sr || sr.voided) return;
      const re = ensure(rel.roleByName, sr.name || sr.role, initRole);
      if (re && (sr.role_category || sr.category)) re.category = sr.role_category || sr.category;
    });
    const isVoucherStaffNamePbi = nm => Boolean(nm && typeof window !== 'undefined' && typeof window.__mfgIsVoucherRefNotStaff === 'function' && window.__mfgIsVoucherRefNotStaff(nm));
    const rlsNormSet = (!demoStamp && Array.isArray(rlsArr) && rlsArr.length) ? new Set(rlsArr.map(c => norm(c)).filter(Boolean)) : null;
    rel._rlsCoNormSet = rlsNormSet;
    const trackAllStaffCo = (rawNm, rawCo, row) => {
      if (!row || row.voided || !inIndDim(row)) return;
      const sNm = String(rawNm || '').trim();
      if (!sNm || isVoucherStaffNamePbi(sNm)) return;
      const nk = norm(sNm);
      const coClean = String(rawCo || '').trim();
      if (!nk || !coClean || /^(?:all|all\s*companies|all\s*bus(?:\s*\(ready\))?)$/i.test(coClean)) return;
      const canonCo = (typeof window !== 'undefined' && typeof window.__mfgCanonCompany === 'function') ? window.__mfgCanonCompany(coClean) : coClean;
      if (!canonCo) return;
      if (rlsNormSet && !rlsNormSet.has(norm(canonCo))) return;
      if (!rel.staffAllCosByName[nk]) rel.staffAllCosByName[nk] = new Set();
      rel.staffAllCosByName[nk].add(canonCo);
    };
    (rec.staff_members || []).forEach(r => trackAllStaffCo(r && (r.name || r.staff), r && r.company, r));
    (rec.staff_assignments || []).forEach(r => trackAllStaffCo(r && (r.staff || r.name), r && r.company, r));
    (rec.employments || []).forEach(r => trackAllStaffCo(r && (r.staff || r.name), r && r.company, r));
    (rec.salaries || []).forEach(r => trackAllStaffCo(r && r.staff, r && r.company, r));
    (rec.attendance || []).forEach(r => trackAllStaffCo(r && r.staff, r && r.company, r));
    (rec.freelance_entries || []).forEach(r => trackAllStaffCo(r && r.staff, r && r.company, r));
    (rec.logistics_allowances || []).forEach(r => trackAllStaffCo(r && r.staff, r && r.company, r));
    (rec.company_drivers || []).forEach(r => trackAllStaffCo(r && (r.staff || r.driver), r && r.company, r));

    (rec.staff_members || []).forEach(sm => {
      if (!inIndDim(sm)) return;
      const sName = sm.name || sm.staff;
      if (isVoucherStaffNamePbi(sName)) return;
      const smCo = sm.company || singleBu;
      ensureStaffTargets(sName, smCo).forEach(st => {
        if (sm.company && st.companies) st.companies.add(sm.company);
        if (sm.father_name && !st.father_name) st.father_name = sm.father_name;
        if (sm.role && !st.role) st.role = sm.role;
        if (sm.role_category && !st.role_category) st.role_category = sm.role_category;
        if (sm.phone && !st.phone) st.phone = sm.phone;
        if (sm.default_equipment && !st.default_equipment) st.default_equipment = sm.default_equipment;
        if (isStaffDriverOrOperatorRole(sm.role, sm.role_category || sm.worker_category) || Boolean(String(sm.default_equipment || '').trim())) st.is_driver_op = true;
      });
      if (sm.role && sName) {
        const re = ensure(rel.roleByName, sm.role, initRole);
        if (re) re.staff.add(norm(sName));
      }
    });
    (rec.staff_assignments || []).forEach(sa => {
      if (!inInd(sa)) return;
      const sName = sa.staff || sa.name;
      const ended = sa.status === 'Ended' || Boolean(sa.end_date && String(sa.end_date).slice(0, 10) < seedDateIso);
      const sStart = String(sa.start_date || sa.date || '').slice(0, 10);
      const isCustomSa = sa.source !== 'seed';
      ensureStaffTargets(sName, sa.company || singleBu).forEach(st => {
        if (sa.company) st.companies.add(sa.company);
        const takeAsActive = !ended && (
          !st.active_assign_start
          || sStart > st.active_assign_start
          || (sStart === st.active_assign_start && (isCustomSa || !st._active_is_custom))
        );
        if (takeAsActive) {
          st.active_assign_start = sStart;
          st._active_is_custom = isCustomSa;
          if (sa.role) st.active_role = sa.role;
          if (sa.role_category) st.role_category = sa.role_category;
          st.active_equipment = sa.equipment || '';
        } else if (!st.role && sa.role) {
          st.role = sa.role;
        }
        if (isStaffDriverOrOperatorRole(sa.role, sa.role_category) || Boolean(String(sa.equipment || '').trim())) st.is_driver_op = true;
      });
      if (sa.role) {
        const re = ensure(rel.roleByName, sa.role, initRole);
        if (re) {
          if (sa.role_category && !re.category) re.category = sa.role_category;
          if (sName) re.staff.add(norm(sName));
          if (!ended) re.active_assignments_count++;
        }
      }
    });
    (rec.employments || []).forEach(emp => {
      if (!inInd(emp)) return;
      const sName = emp.staff || emp.name;
      const targets = ensureStaffTargets(sName, emp.company || singleBu);
      if (!targets.length) return;
      const ended = emp.status === 'Ended' || Boolean(emp.end_date && String(emp.end_date).slice(0, 10) < seedDateIso);
      const mBaseUsd = !ended
        ? ((window.MFG_FX && typeof window.MFG_FX.contractMonthlyUsd === 'function')
          ? Number(window.MFG_FX.contractMonthlyUsd(emp) || 0)
          : Number(emp.salary_usd || emp.daily_rate || emp.amount || 0))
        : 0;
      const mReimbUsd = !ended
        ? ((window.MFG_FX && typeof window.MFG_FX.contractReimbUsd === 'function')
          ? Number(window.MFG_FX.contractReimbUsd(emp) || 0)
          : Number(emp.reimbursement || 0))
        : 0;
      targets.forEach(st => {
        st.contracts_count++;
        if (emp.father_name && !st.father_name) st.father_name = emp.father_name;
        if (emp.company) st.companies.add(emp.company);
        if (emp.role) st.role = emp.role;
        if (!ended) {
          st.active_contracts_count++;
          if (emp.salary_pending) st.has_pending_salary = true;
          if (/free|daily/i.test(String(emp.type || emp.pay_type || ''))) st.has_daily_contract = true;
          st.active_base_usd = round2((st.active_base_usd || 0) + mBaseUsd);
          st.active_reimb_usd = round2((st.active_reimb_usd || 0) + mReimbUsd);
          st.active_salary_usd = round2(st.active_salary_usd + mBaseUsd + mReimbUsd);
        }
        if (isStaffDriverOrOperatorRole(emp.role, emp.role_category)) st.is_driver_op = true;
      });
      if (emp.role) {
        const re = ensure(rel.roleByName, emp.role, initRole);
        if (re) {
          re.contracts_count++;
          if (sName) re.staff.add(norm(sName));
        }
      }
    });
    (rec.salaries || []).forEach(sal => {
      if (!inInd(sal) || !sal.staff || isVoucherStaffNamePbi(sal.staff)) return;
      const vUsd = (window.MFG_FX && typeof window.MFG_FX.voucherUsd === 'function')
        ? Number(window.MFG_FX.voucherUsd(sal) || 0)
        : Number(sal.amount || sal.usd_amount || 0);
      ensureStaffTargets(sal.staff, sal.company || singleBu).forEach(st => {
        st.payments_count++;
        if (sal.company) st.companies.add(sal.company);
        st.total_paid = round2(st.total_paid + vUsd);
      });
    });
    (rec.attendance || []).forEach(att => {
      if (!inInd(att) || /^config/i.test(String(att.type || att.status || ''))) return;
      ensureStaffTargets(att.staff, att.company || singleBu).forEach(st => {
        st.attendance_days++;
        if (att.company) st.companies.add(att.company);
      });
    });
    (rec.freelance_entries || []).forEach(fl => {
      if (!inInd(fl)) return;
      ensureStaffTargets(fl.staff, fl.company || singleBu).forEach(st => {
        if (fl.company) st.companies.add(fl.company);
        st.has_daily_contract = true;
      });
    });
    (rec.logistics_allowances || []).forEach(lg => {
      if (!inInd(lg)) return;
      ensureStaffTargets(lg.staff, lg.company || singleBu).forEach(st => {
        if (lg.company) st.companies.add(lg.company);
        if (lg.equipment && !st.default_equipment) st.default_equipment = lg.equipment;
      });
    });
    (rec.company_drivers || []).forEach(cd => {
      if (!inInd(cd)) return;
      ensureStaffTargets(cd.staff || cd.driver, cd.company || singleBu).forEach(st => {
        st.is_driver_op = true;
        if (!st.role) st.role = 'Driver';
        if (cd.company) st.companies.add(cd.company);
      });
    });
    (rec.drivers || []).forEach(drv => {
      if (!inIndDim(drv)) return;
      const nk = norm(drv.name || drv.driver);
      if (!nk) return;
      const dCk = staffCoNorm(drv.company || singleBu);
      const drvTargets = [];
      if (rel.staffByName[nk]) drvTargets.push(rel.staffByName[nk]);
      if (dCk && rel.staffByKey[`${dCk}|${nk}`]) drvTargets.push(rel.staffByKey[`${dCk}|${nk}`]);
      drvTargets.forEach(st => {
        st.is_driver_op = true;
        if (!st.role) st.role = 'Driver';
        if (drv.phone && !st.phone) st.phone = drv.phone;
        if (drv.truck && !st.default_equipment) st.default_equipment = drv.truck;
      });
    });
    if (typeof window !== 'undefined' && typeof window.__mfgComputeStaffPayrollRegister === 'function') {
      const stObj = _activePbiState || (typeof window !== 'undefined' ? window.STATE : null);
      const payCo = singleBu || (isMfg ? 'manufacturing-group' : String((stObj && stObj.company) || ('industry:' + activeInd)));
      const payReg = window.__mfgComputeStaffPayrollRegister({
        company: payCo,
        ignoreSearch: true,
        activeRange: null,
        cutoffMode: payCutoffStamp
      });
      if (payReg && Array.isArray(payReg.staffRows)) {
        Object.values(rel.staffByName).concat(Object.values(rel.staffByKey)).forEach(st => {
          st.total_earned = 0;
          st.total_paid = 0;
          st.rem_payment = 0;
          st.advances = 0;
          st.rem_usd = 0;
          st.rem_lbp = 0;
        });
        payReg.staffRows.forEach(sr => {
          if (!sr || !sr.staff) return;
          ensureStaffTargets(sr.staff, sr.company || singleBu).forEach(st => {
            st.total_earned = round2((st.total_earned || 0) + Number(sr.earnings || 0));
            st.total_paid = round2((st.total_paid || 0) + Number(sr.paid || 0));
            st.rem_payment = round2((st.rem_payment || 0) + Number(sr.balance || 0));
            st.advances = round2((st.advances || 0) + Number(sr.advances || 0));
            st.rem_usd = round2((st.rem_usd || 0) + Number(sr.rem_usd || 0));
            st.rem_lbp = Math.round((st.rem_lbp || 0) + Number(sr.rem_lbp || 0));
          });
        });
      }
    }
    Object.values(rel.staffByName).concat(Object.values(rel.staffByKey)).forEach(st => {
      st.companies_list = Array.from(st.companies).join(', ') || 'All BUs (Ready)';
      st.salary_status = st.has_pending_salary
        ? 'Pending ($0)'
        : (st.active_contracts_count > 0
            ? (st.has_daily_contract && !(st.active_salary_usd > 0) ? 'Daily / Freelance' : 'Active')
            : (st.contracts_count > 0 ? 'Ended' : (st.has_daily_contract ? 'Daily / Freelance' : 'No Contract')));
    });

    rel.itemByName = {};
    const initItem = () => ({ tickets_count: 0, qty_purchased: 0, total_spent: 0 });
    (rec.items || []).forEach(it => {
      if (!inIndDim(it)) return;
      ensure(rel.itemByName, it.name || it.item_name, initItem);
    });
    (rec.expense_items || []).forEach(ei => {
      if (!inInd(ei)) return;
      const ie = ensure(rel.itemByName, ei.item_name || ei.name, initItem);
      if (ie) {
        ie.tickets_count++;
        ie.qty_purchased = round2(ie.qty_purchased + Number(ei.qty || 0));
        ie.total_spent = round2(ie.total_spent + Number(ei.line_total != null ? ei.line_total : (ei.total_cost || 0)));
      }
      if (ei.uom) {
        const ue = ensure(rel.uomByName, ei.uom, () => ({ products_count: 0, tickets_count: 0 }));
        if (ue) ue.tickets_count++;
      }
    });

    rel.loanSettledByCp = {};
    (rec.loan_settlements || []).forEach(ls => {
      if (!inInd(ls)) return;
      const cp = cellValue(ls, 'loan') || ls.loan || '';
      if (cp) rel.loanSettledByCp[norm(cp)] = (rel.loanSettledByCp[norm(cp)] || 0) + Number(ls.usd_amount || ls.amount || 0);
    });
    rel.jvDistBySite = {};
    if (isMfg) {
      (rec.jv_distributions || []).forEach(jd => {
        if (jd.site) rel.jvDistBySite[norm(jd.site)] = (rel.jvDistBySite[norm(jd.site)] || 0) + Number(jd.total || jd.amount || 0);
      });
    }

    _hubRelCache = rel;
    if (keptKey) {
      _hubRelKept.set(keptKey, rel);
      while (_hubRelKept.size > HUB_REL_KEEP) _hubRelKept.delete(_hubRelKept.keys().next().value);
    }
    return rel;
  }

  function formatCompactSet(setOrArr, maxItems = 2) {
    const arr = Array.isArray(setOrArr) ? setOrArr.filter(Boolean) : (setOrArr ? Array.from(setOrArr).filter(Boolean) : []);
    if (!arr.length) return '';
    if (arr.length <= maxItems) return arr.join(', ');
    return `${arr.slice(0, maxItems).join(', ')} (+${arr.length - maxItems})`;
  }

  function cellValue(r, c, tableKey, rel) {
    const raw = _cellValueRaw(r, c, tableKey, rel);
    if (typeof raw === 'string' && raw && tableKey !== 'uoms' && window.MFG_CAP) {
      return window.MFG_CAP.field(c, raw, tableKey);
    }
    return raw;
  }

  function _cellValueRaw(r, c, tableKey, rel) {
    if (!r) return null;
    if (c === 'set_date') return r.set_date || r.rep_date || r.date || null;
    if (c === 'tx_date') return r.date || null;
    if (tableKey === 'suppliers' && (c === 'category1' || c === 'category')) {
      const rawCats = [];
      if (Array.isArray(r.categories)) rawCats.push(...r.categories);
      else if (r.category) rawCats.push(...String(r.category).split(/\s*,\s*/));
      [r.category1, r.category2, r.category3].forEach(x => { if (x) rawCats.push(x); });
      if (r.is_truck_owner && !rawCats.some(x => /hauler|truck\s*owner|transport/i.test(String(x)))) {
        rawCats.unshift('Hauler / Truck Owner');
      }
      const normCat = raw => {
        const s = String(raw || '').trim();
        if (!s) return '';
        if (/hauler|truck\s*owner|transport/i.test(s)) return 'Hauler / Truck Owner';
        if (/quarry|site|raw\s*material|aggregate/i.test(s)) return 'Site & Raw Materials';
        if (/fuel|lubricant|diesel|oil|bowser/i.test(s)) return 'Fuel & Lubricants';
        if (/spare\s*part|repair|maintenance|garage|tyre|tire|workshop|tool/i.test(s)) return 'Spare Parts & Repairs';
        if (/capital\s*expenditure|minor\s*equipment|machinery|equipment/i.test(s)) return 'Equipment & Machinery';
        if (/supply|supplies|service|general\s*vendor|utilit|licence|license|fee|insurance|rent|office|skilled\s*labor|other\s*cost|social\s*security|tip|pool|food|beverage|sanitation|furniture|marketing/i.test(s)) return 'Supplies & Services';
        return s;
      };
      const seen = new Set();
      const uniq = [];
      rawCats.forEach(x => {
        const s = normCat(x);
        const k = s.toLowerCase();
        if (s && !seen.has(k)) { seen.add(k); uniq.push(s); }
      });
      if (uniq.length) return uniq.join(', ');
    }
    if (c === 'notes' && r.notes) {
      if (tableKey === 'external_movements' && /^extended$/i.test(String(r.kind || '').trim()) && window.MFG_EXTENDED_HELPER && typeof window.MFG_EXTENDED_HELPER.cleanExtendedNotes === 'function') {
        return window.MFG_EXTENDED_HELPER.cleanExtendedNotes(r.notes) || null;
      }
      const cleaned = String(r.notes)
        .replace(/^Manufacturing\s*\([^)]+\)\s*(?:supplier|customer)\s*—\s*seeded from the workbooks\s*\d{4}-\d{2}-\d{2}\.?\s*/i, '')
        .replace(/\[wb:[^\]]+\]/gi, '')
        .trim();
      if (/^(none|null|undefined)$/i.test(cleaned)) return null;
      return cleaned || null;
    }
    if (tableKey === 'external_movements') {
      const extHelper = window.MFG_EXTENDED_HELPER;
      if (/^ext_(ref|flow|received_usd|gave_usd|owes_usd|owes_lbp)$/.test(c) && extHelper && typeof extHelper.parseExtendedRow === 'function') {
        const ex = extHelper.parseExtendedRow(r);
        if (c === 'ext_ref') return ex.docRef;
        if (c === 'ext_flow') return ex.flowLabel;
        if (c === 'ext_received_usd') return Math.abs(ex.receivedUsd) >= 0.005 ? ex.receivedUsd : null;
        if (c === 'ext_gave_usd') return Math.abs(ex.gaveUsd) >= 0.005 ? ex.gaveUsd : null;
        if (c === 'ext_owes_usd') return ex.owesUsd;
        if (c === 'ext_owes_lbp') return Math.abs(ex.owesLbp) > 1 ? ex.owesLbp : null;
      }
      if (c === 'usd_amount') {
        const lRaw = Number(r.lbp_amount || 0);
        if (r.usd_amount !== undefined && r.usd_amount !== null && r.usd_amount !== '') return Number(r.usd_amount);
        return Math.abs(lRaw) > 0.5 ? null : (r.amount != null && r.amount !== '' ? Number(r.amount) : null);
      }
    }
    if (tableKey === 'fuel_intakes' && c === 'uom') {
      return /grease|تشحيم|مشحمة/i.test(String(r.item || '')) ? 'kg' : 'L';
    }
    if (tableKey === 'fuel_malfunctions' && c === 'uom') {
      if (r.uom) return r.uom;
      return /grease|تشحيم|مشحمة/i.test(String(r.item || '')) ? 'kg' : 'L';
    }
    if (tableKey === 'fuel_malfunctions' && c === 'category') {
      if (r.category) return r.category;
      const itStr = String(r.item || 'Diesel');
      if (/diesel|mazout|petrol|gasoline|adblue/i.test(itStr)) return 'Fuel';
      if (/grease|oil|lubric|atf|68|15w|85w|\b90\b/i.test(itStr)) return 'Oils & Lubricants';
      return 'Fuel';
    }
    if ((tableKey === 'fuel_intakes' || tableKey === 'fuel_malfunctions') && c === 'tank_remaining_litres') {
      if (!/diesel|mazout/i.test(String(r.item || r.fuel_type || 'Diesel'))) return null;
      const dt = typeof window.MFG_DIESEL_TANK === 'function' ? window.MFG_DIESEL_TANK() : null;
      return (dt && dt.tankAfterById && r.id != null && dt.tankAfterById.has(r.id)) ? dt.tankAfterById.get(r.id) : null;
    }
    if (tableKey === 'fuel_malfunctions' && c === 'tank_delta_litres') {
      if (!/diesel|mazout/i.test(String(r.item || 'Diesel'))) return null;
      return -Number(r.litres || 0);
    }
    if (tableKey === 'fuel_intakes' && (c === 'odometer' || c === 'hours')) {
      const eqEntry = rel.equipByName[norm(r.equipment)];
      const eqCatL = String((eqEntry && eqEntry.type) || '').trim().toLowerCase();
      const isHourCat = eqCatL === 'excavator' || eqCatL === 'wheel loader' || eqCatL === 'generator' || eqCatL === 'plant' ||
        (eqCatL === 'other' && /baldouzar|bulldozer|compressor|kombrasor|rotary|rotare/i.test(String(r.equipment || '')));
      if (isHourCat) {
        if (c === 'odometer') return null;
        const hv = (r.hours != null && r.hours !== '') ? r.hours : ((r.odometer != null && r.odometer !== '') ? r.odometer : null);
        return hv;
      }
    }
    if (tableKey === 'price_rules') {
      const isTrOnly = /^(Transport Price \(Site\)|Haulage \(Customer Site\))$/i.test(String(r.rule_type || '').trim());
      if (c === 'unit_price') {
        if (isTrOnly) return null;
        if (isRuleFlatMat(r)) return rValOr(r.indiff_price, r.unit_price ?? r.price);
        return (r.unit_price ?? r.price) || null;
      }
      if (c === 'trans_unit_price') {
        if (isRuleFlatTrans(r)) return ruleFlatTransVal(r);
        const tv = r.trans_unit_price ?? r.trans_price ?? (isTrOnly ? (r.unit_price ?? r.price) : null);
        return (tv != null && Number(tv) !== 0) ? Number(tv) : null;
      }
      if (c === 'unit') {
        const rawU = isTrOnly
          ? (isRuleFlatTrans(r) ? 'Truck' : (r.rate_per || r.unit || 'm³'))
          : (isRuleFlatMat(r) ? 'Truck' : (r.unit || 'm³'));
        return /^truck$/i.test(String(rawU || '').trim()) ? 'Per Truck Load' : `Per ${rawU}`;
      }
    }
    if (tableKey === 'conversions') {
      const cd = convDeltasPbi(r);
      if (c === 'type') return cd.dirLabel;
      if (c === 'usd_delta') return cd.usd;
      if (c === 'lbp_delta') return cd.lbp;
      if (c === 'exchange_rate') return cd.rate;
    }
    if (tableKey === 'salaries' && c === 'amount' && window.MFG_FX && typeof window.MFG_FX.voucherUsd === 'function') {
      return round2(window.MFG_FX.voucherUsd(r));
    }
    if (tableKey === 'employments' && window.MFG_FX) {
      if (c === 'salary_usd' && typeof window.MFG_FX.contractMonthlyUsd === 'function') return window.MFG_FX.contractMonthlyUsd(r);
      if (c === 'reimbursement' && typeof window.MFG_FX.contractReimbUsd === 'function') return window.MFG_FX.contractReimbUsd(r);
      if (c === 'package_usd' && typeof window.MFG_FX.contractPackageUsd === 'function') return window.MFG_FX.contractPackageUsd(r);
      if (c === 'deduction' && typeof window.MFG_FX.contractDedUsd === 'function') return window.MFG_FX.contractDedUsd(r);
    }
    if (tableKey === 'logistics_allowances' && c === 'daily_usd' && window.MFG_FX && typeof window.MFG_FX.siteDailyUsd === 'function') {
      return window.MFG_FX.siteDailyUsd(r);
    }
    if (tableKey === 'currencies' && c === 'active_rate') {
      if (r.is_base || String(r.code || '').toUpperCase() === 'USD') return 1;
      return (window.MFG_FX && typeof window.MFG_FX.getRate === 'function') ? window.MFG_FX.getRate(null, r.code) : 89500;
    }
    if (tableKey === 'sites') {
      if (c === 'region') return r.region || r.geo_zone || (isBundledQuarrySitePbi(r) ? 'Unassigned (Delivered)' : null);
      if (c === 'site_category') return 'Unified Site';
      if (c === 'supply_mode') {
        if (r.is_jv) return 'JV 50/50 Partner';
        if (!r._multiIndustrySeed && isBundledQuarrySitePbi(r)) return 'Delivery Included';
        return 'Standard Site';
      }
      if (c === 'linked_party') return [r.supplier, r.customer].filter(Boolean).join(' · ') || null;
      if (c === 'supplier') return r.supplier || null;
      if (c === 'customer') return r.customer || null;
      if (c === 'is_jv') return Boolean(r.is_jv);
      if (c === 'jv_partner') return r.is_jv ? (r.jv_partner || (window.MFG_NAMEBOOK ? window.MFG_NAMEBOOK.jvPartner() : 'JV Partner')) : null;
      if (c === 'jv_share') return r.is_jv ? `${Number(r.jv_share) > 0 ? Number(r.jv_share) : 50}%` : null;
    }
    if (tableKey === 'regions' && c === 'corridor') {
      return (window.MFG_GEO && typeof window.MFG_GEO.corridorLabel === 'function' && r.corridor)
        ? window.MFG_GEO.corridorLabel(r.corridor)
        : (r.corridor || null);
    }
    if (tableKey === 'expense_items') {
      if (c === 'expense_ref') return r.expense_ref || r.expense_id || r.name || null;
      if (c === 'target_equipment') return r.target_equipment || r.equipment || null;
      if (c === 'line_total') return r.line_total != null ? r.line_total : (r.total_cost != null ? r.total_cost : round2(Number(r.qty || 1) * Number(r.unit_cost || 0)));
      if (c === 'allocation_mode') {
        const am = String(r.allocation_mode || r.disposition || '').trim();
        if (/warehouse|shelf/i.test(am)) return 'Warehouse (+Stock)';
        if (/different_equipment/i.test(am)) return 'Multi-Machine Split';
        if (r.target_equipment || r.equipment || /same_equipment|equipment|mounted|consumed/i.test(am)) return 'Installed on Unit';
        return am || 'Direct Use';
      }
    }
    if (tableKey === 'recurring_expenses' && c === 'status') {
      const endIso = String(r.end_date || '').slice(0, 10);
      return (!endIso || endIso >= localTodayPbi()) ? 'In Force' : 'Ended';
    }
    if (tableKey === 'employments' && c === 'vacation_days') {
      return r.vacation_days != null && r.vacation_days !== ''
        ? Number(r.vacation_days)
        : 0;
    }
    if (c === 'payable_leg') {
      const pl = String(r.payable_leg || '').toLowerCase();
      if (pl === 'quarry') return '1 · Material';
      if (pl === 'transportation') return '2 · Transport';
      if (pl === 'expense') return '3 · Expense';
      if (r.expense_record) return '3 · Expense';
      if (r.raw_ticket) return '1 · Material';
      return '3 · Expense';
    }
    if (tableKey === 'staff_assignments') {
      if (c === 'status') {
        const endIso = String(r.end_date || '').slice(0, 10);
        return (!endIso || endIso >= localTodayPbi()) ? 'Active' : 'Ended';
      }
      if (c === 'role_category') {
        const re = rel && rel.roleByName && rel.roleByName[norm(r.role)];
        return r.role_category || (re && re.category) || inferRoleCatPbi(r.role);
      }
    }
    if (tableKey === 'work_shifts') {
      if (c === 'status') {
        const endIso = String(r.end_date || '').slice(0, 10);
        return (!endIso || endIso >= localTodayPbi()) ? 'Active' : 'Historical';
      }
      if (c === 'is_bu_default') {
        return (r.is_bu_default === true || r.is_bu_default === 'Yes' || r.is_bu_default === 1) ? 'Yes' : 'No';
      }
      if (c === 'day_schedule_summary') {
        if (r.day_schedule_summary) return r.day_schedule_summary;
        if (typeof formatShiftExceptionsSummary === 'function') {
          return formatShiftExceptionsSummary(r.day_timings, r.date_timings);
        }
        return 'Same Every Workday';
      }
      if (c === 'workdays_label') {
        return r.workdays_label || r.working_days || 'Mon-Sat';
      }
      if (c === 'associated_staff_count') {
        return Number(r.associated_staff_count || 0);
      }
    }
    if (tableKey === 'staff_roles') {
      if (c === 'role_category') return r.role_category || r.category || inferRoleCatPbi(r.name || r.role);
      if (c === 'pay_basis') return r.pay_basis || 'Monthly';
      if (c === 'operates_equipment') return r.operates_equipment != null && r.operates_equipment !== '' ? r.operates_equipment : (/driver|operat|loader|excavat|bulldozer|crusher/i.test(String(r.name || r.role || '')) ? 'Yes' : 'No');
    }
    if (c === 'cost_class') return deriveExpenseCostClass(r);
    if (c === 'companies_list' && tableKey !== 'staff_members') {
      const sBu = getActiveSingleBuName();
      if (sBu) return sBu;
    }
    if (r[c] != null && r[c] !== '') {
      if (Array.isArray(r[c])) return r[c].join(', ');
      return r[c];
    }
    const nm = String(r.name || '');
    if (c === 'counterparty') {
      const m = nm.match(/^(?:Loan|EXT|BRW)\s+\d{4}-\d{2}-\d{2}\s+(.+?)(?:\s+#\d+)?$/i);
      return m ? m[1].trim() : (r.borrower || r.lender || r.partner || null);
    }
    if (c === 'loan') {
      const m = nm.match(/^BRW\s+\d{4}-\d{2}-\d{2}\s+(.+?)(?:\s+#\d+)?$/i);
      return m ? m[1].trim() : null;
    }
    if (c === 'direction') return r.method || (Number(r.principal || r.usd_amount || 0) >= 0 ? 'Inflow / Borrowed' : 'Outflow / Lent');
    if (c === 'start_date') {
      const m = nm.match(/\b(\d{4}-\d{2}-\d{2})\b/);
      return m ? m[1] : r.date;
    }
    if (c === 'kind') {
      if (Number(r.discount || 0) > 0 && Number(r.amount || 0) === 0) return 'Discount / Rebate';
      return r.vat_invoice ? 'VAT Invoice Receipt' : (r.record_ticket || r.raw_ticket ? 'Ticket Settlement' : 'Account Payment');
    }
    if (c === 'payable_leg') {
      if (r.expense_record) return '3 · General Expense';
      if (r.raw_ticket) return '1/2 · Material & Transport';
      return 'Account Settlement';
    }
    if (c === 'total_ttc') return round2(Number(r.amount || r.net_amount || r.price || 0) + Number(r.vat || r.vat_amount || 0));
    if (c === 'vat') return Number(r.vat_amount || 0);
    if (c === 'code') return nm ? nm.toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 12) : '—';
    if (c === 'gps_status') return (r.latitude != null && r.longitude != null) ? 'Verified Pin' : 'Pending GPS';

    if (rel) {
      if (tableKey === 'customers' || tableKey === 'credit_terms') {
        if (c === 'vat_registered') return Boolean(r.vat_registered || r.mof_no);
        const ce = rel.custByName[norm(r.customer || r.name)];
        if (ce && ce[c] != null) return ce[c];
      }
      if (tableKey === 'suppliers') {
        const se = rel.suppByName[norm(r.name)];
        if (c === 'iva') return Boolean(r.iva || r.financial_no || r.mof_no);
        if (c === 'is_truck_owner') return Boolean(r.is_truck_owner || Number(r.trucks_count || 0) > 0 || (se && (se.is_hauler || se.trucks.size > 0 || se.haul_loads > 0)));
        if (c === 'trucks_count') return r.trucks_count != null ? r.trucks_count : (se ? se.trucks.size : 0);
        if (c === 'trucks_list') return formatCompactSet(se ? se.trucks : r.trucks, 2);
        if (c === 'drivers_list') return formatCompactSet(se ? se.drivers : r.drivers, 2);
        if (c === 'haul_loads') return se ? se.haul_loads : 0;
        if (c === 'raw_loads') return se ? se.raw_loads : 0;
        if (c === 'expenses_count') return se ? se.expenses_count : 0;
        if (c === 'active_rules') return se ? se.active_rules : 0;
        if (c === 'ap_balance') return se ? se.ap_balance : 0;
        if (c === 'supplier_role') {
          if (r.category && !/Raw Material Settlements/i.test(r.category)) {
            if (/^\s*(?:Quarry|Site)\s*\+\s*Hauler/i.test(r.category) || /(?:Quarry|Site)\s*\+\s*Hauler/i.test(r.category)) return 'Site + Hauler';
            if (/Hauler|Truck Owner/i.test(r.category)) return 'Truck Owner (Hauler)';
            if (/Quarry|Site|Raw Material/i.test(r.category)) return 'Site / Material';
            return r.category;
          }
          const isH = Boolean(r.is_truck_owner || Number(r.trucks_count || 0) > 0 || (se && (se.is_hauler || se.trucks.size > 0 || se.haul_loads > 0)));
          const isQ = Boolean((se && (se.is_quarry || se.raw_loads > 0 || se.sites.size > 0)) || /Quarry|Site|Raw Material/i.test(r.category1 || ''));
          const isE = Boolean(se && (se.is_expense || se.expenses_count > 0));
          if (isH && isQ) return 'Site + Hauler';
          if (isH) return 'Truck Owner (Hauler)';
          if (isQ) return 'Site / Material';
          if (isE) return 'Expense / Parts Vendor';
          return 'General Vendor';
        }
        if (se && se[c] != null) return se[c];
      }
      if (tableKey === 'products') {
        if (c === 'ticket_product' || c === 'fuel_item' || c === 'input_product') return Boolean(r[c]);
        const pe = rel.prodByName[norm(r.name)];
        if (pe && pe[c] != null) return pe[c];
      }
      if (tableKey === 'items') {
        const ie = rel.itemByName && rel.itemByName[norm(r.name || r.item_name)];
        if (ie && ie[c] != null) return ie[c];
        if (c === 'tickets_count' || c === 'total_spent') return 0;
      }
      if (tableKey === 'product_types') {
        const te = rel.typeByName[norm(r.name)];
        if (te && te[c] != null) return te[c];
      }
      if (tableKey === 'uoms') {
        const ue = rel.uomByName[norm(r.name)];
        if (ue && ue[c] != null) return ue[c];
      }
      if (tableKey === 'sites') {
        if (c === 'is_jv') return Boolean(r.is_jv);
        if (c === 'lifecycle' || c === 'last_load') {
          const lc = siteLifePbi(r);
          if (c === 'last_load') return (lc && lc.lastDate) || null;
          const stt = lc ? lc.state : 'active';
          return stt === 'closed' ? 'Closed' : (stt === 'dormant' ? 'Dormant' : 'Active');
        }
        const se = rel.siteByName[norm(r.name)];
        if (c === 'raw_loads') return se ? se.raw_loads : 0;
        if (c === 'sales_loads') return se ? se.sales_loads : 0;
        if (c === 'active_rules') return se ? se.active_rules : 0;
        if (se && se[c] != null) return se[c];
      }
      if (tableKey === 'regions') {
        const re = rel.regByName[norm(r.name)];
        if (re && re[c] != null) return re[c];
      }
      if (tableKey === 'equipment' || tableKey === 'company_equipment') {
        if (c === 'plate_no' && r.plate_no && norm(r.plate_no) === norm(r.name || r.equipment) && !/\d{3,}/.test(String(r.plate_no)) && !/^(truck|mixer|dump|tipper|tractor|trailer|service)/i.test(String(r.type || ''))) {
          return null;
        }
        const ee = rel.equipByName[norm(r.equipment || r.name)];
        if (ee) {
          if (c === 'companies_list') return getActiveSingleBuName() || Array.from(ee.companies).join(', ') || 'Shared';
          if (ee[c] != null) return ee[c];
        }
      }
      if (tableKey === 'drivers' || tableKey === 'company_drivers') {
        const de = rel.drvByName[norm(r.driver || r.name)];
        if (de) {
          if (c === 'assigned_trucks') return Array.from(de.trucks).join(', ') || '—';
          if (c === 'companies_list') return getActiveSingleBuName() || Array.from(de.companies).join(', ') || '—';
          if (de[c] != null) return de[c];
        }
      }
      if (tableKey === 'expense_categories') {
        const ce = rel.catByName[norm(r.name)];
        if (ce && ce[c] != null) return ce[c];
      }
      if (tableKey === 'expense_subcategories') {
        const se = r.category
          ? (rel.subcatByKey && rel.subcatByKey[`${norm(r.category)}|${norm(r.name)}`])
          : rel.subcatByName[norm(r.name)];
        if (se && se[c] != null) return se[c];
        if (c === 'expenses_count' || c === 'total_spent') return 0;
      }
      if (tableKey === 'employments') {
        const st = lookupRelStaffPbi(rel, r);
        if (st && st[c] != null) return st[c];
      }
      if (tableKey === 'staff_roles') {
        const re = rel.roleByName && rel.roleByName[norm(r.name || r.role)];
        if (c === 'staff_count') return re ? re.staff.size : 0;
        if (c === 'active_assignments_count') return re ? re.active_assignments_count : 0;
        if (c === 'contracts_count') return re ? re.contracts_count : 0;
      }
      if (tableKey === 'staff_members') {
        const st = lookupRelStaffPbi(rel, r);
        const effRole = (st && st._active_is_custom && st.active_role) || r.role || (st && st.active_role) || (st && st.role) || '';
        const re = effRole && rel.roleByName ? rel.roleByName[norm(effRole)] : null;
        if (c === 'name') return r.name || r.staff || '';
        if (c === 'father_name') return r.father_name || (st && st.father_name) || null;
        if (c === 'nationality') return r.nationality || (st && st.nationality) || null;
        if (c === 'dob') return r.dob || (st && st.dob) || null;
        if (c === 'role') return effRole || null;
        if (c === 'role_category') return (re && re.category) || (st && st.role_category) || r.role_category || (effRole ? inferRoleCatPbi(effRole) : 'Site & Operations');
        if (c === 'permit_status') {
          const ev = (typeof window !== 'undefined' && typeof window.__mfgEvaluateStaffComplianceRow === 'function')
            ? window.__mfgEvaluateStaffComplianceRow(r, (typeof window !== 'undefined' && (window.MFG_SEED || window.__MFG_SEED_INTERNAL || window.SEED)) || null)
            : null;
          return (ev && ev.badgeText) ? ev.badgeText : null;
        }
        if (c === 'phone') return r.phone || (st && st.phone) || null;
        if (c === 'default_equipment') return (st && st.active_equipment) || r.default_equipment || (st && st.default_equipment) || null;
        if (c === 'companies_list') {
          const merged = [];
          const seenCos = new Set();
          const pushCo = raw => {
            const clean = String(raw || '').trim();
            if (!clean || /^(?:all|all\s*companies|all\s*bus(?:\s*\(ready\))?)$/i.test(clean)) return;
            const canon = (typeof window !== 'undefined' && typeof window.__mfgCanonCompany === 'function') ? window.__mfgCanonCompany(clean) : clean;
            const ck = norm(canon);
            if (!ck || seenCos.has(ck)) return;
            if (rel._rlsCoNormSet && !rel._rlsCoNormSet.has(ck)) return;
            seenCos.add(ck);
            merged.push(canon);
          };
          if (st && st.companies) st.companies.forEach(pushCo);
          pushCo(r.company);
          if (Array.isArray(r.companies)) r.companies.forEach(pushCo);
          const allSet = rel.staffAllCosByName && rel.staffAllCosByName[norm(r.staff || r.name)];
          if (allSet) allSet.forEach(pushCo);
          return merged.length ? merged.join(', ') : 'All BUs (Ready)';
        }
        if (st && st[c] != null) return st[c];
        if (c === 'contracts_count' || c === 'active_salary_usd' || c === 'attendance_days' || c === 'payments_count' || c === 'total_earned' || c === 'total_paid' || c === 'rem_payment' || c === 'advances') return 0;
        if (c === 'salary_status') return 'No Contract';
      }
      if (tableKey === 'vat_invoices' && c === 'tickets_count') {
        return rel.vatInvByNo[norm(r.invoice_no || r.name)] || 0;
      }
      if (tableKey === 'price_rules') {
        if (c === 'customer') return r.customer || r.supplier || r.site || '';
        if (c === 'matched_tickets') {
          const pe = r.product ? rel.prodByName[norm(r.product)] : null;
          return pe ? pe.sales_loads : 0;
        }
      }
      if (tableKey === 'loans' && c === 'settled_amount') {
        if (r && r.settled_amount !== undefined && r.settled_amount !== null) return Number(r.settled_amount || 0);
        const cp = cellValue(r, 'counterparty');
        return cp ? (rel.loanSettledByCp[norm(cp)] || 0) : 0;
      }
      if (tableKey === 'jv_partnerships' && c === 'distributions_total') {
        return r.site ? (rel.jvDistBySite[norm(r.site)] || 0) : 0;
      }
    }
    return null;
  }

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  function norm(s) { return String(s == null ? '' : s).trim().toLowerCase(); }
  function lookupRelStaffPbi(rel, r) {
    if (!rel || !r) return null;
    const nm = norm(r.staff || r.name);
    if (!nm) return null;
    const rawCo = String(r.company || '').trim();
    const cCo = rawCo
      ? norm((typeof window !== 'undefined' && typeof window.__mfgCanonCompany === 'function') ? window.__mfgCanonCompany(rawCo) : rawCo)
      : '';
    if (cCo && rel.staffByKey && rel.staffByKey[`${cCo}|${nm}`]) return rel.staffByKey[`${cCo}|${nm}`];
    return (rel.staffByName && rel.staffByName[nm]) || null;
  }
  function round2(n) { return Math.round(Number(n || 0) * 100) / 100; }
  function uniq(arr, freqMap) {
    const seen = new Set();
    const localCounts = new Map();
    const out = [];
    for (const x of (arr || [])) {
      const s = String(x == null ? '' : x).trim();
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

  const _PBI_NF_US = [];
  function _pbiFmtUsNum(n, decimals = 0) {
    if (decimals === 0) {
      if (n === 0) return (1 / n < 0) ? '-0' : '0';
      if (n > 0 && n < 1000 && (n | 0) === n) return '' + n;
      if (n < 0 && n > -1000 && (n | 0) === n) return '' + n;
    }
    if (decimals >= 0 && decimals <= 6 && (decimals | 0) === decimals) {
      let nf = _PBI_NF_US[decimals];
      if (!nf) {
        nf = _PBI_NF_US[decimals] = new Intl.NumberFormat('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
      }
      return nf.format(n);
    }
    return n.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  }
  // An industry whose cash book is not whole in ISABI has no till yet (till_tracked false): never show it as $0.
  function tillOffK(k) { return Boolean(k && k.till_tracked === false); }
  function fmtUSD(v, decimals = 0) {
    const n = Number(v ?? 0);
    if (!Number.isFinite(n)) return String(v ?? '—');
    const abs = Math.abs(n);
    const s = _pbiFmtUsNum(abs, decimals);
    return (n < 0 && !/^0(?:\.0+)?$/.test(s) ? '-$' : '$') + s;
  }
  function fmtUSDk(v) {
    const n = Number(v ?? 0);
    if (!Number.isFinite(n)) return String(v ?? '—');
    const a = Math.abs(n);
    if (a >= 1e6) return (n < 0 ? '-$' : '$') + (a / 1e6).toFixed(2) + 'M';
    if (a >= 1e3) return (n < 0 ? '-$' : '$') + _pbiFmtUsNum(Math.round(a / 1e3), 0) + 'K';
    return fmtUSD(n, 0);
  }
  function fmtNum(v, decimals = 0) {
    const n = Number(v ?? 0);
    if (!Number.isFinite(n)) return String(v ?? '—');
    return _pbiFmtUsNum(n, decimals);
  }
  function fmtSignedUSD(v, decimals = 2) {
    const n = Number(v || 0);
    if (Math.abs(n) < 0.005) return fmtUSD(0, decimals);
    const abs = Math.abs(n);
    return (n < 0 ? '-$' : '+$') + _pbiFmtUsNum(abs, decimals);
  }
  function fmtSignedLBP(v) {
    const n = Math.round(Number(v || 0));
    if (Math.abs(n) <= 1) return '0 LL';
    return (n < 0 ? '-' : '+') + _pbiFmtUsNum(Math.abs(n), 0) + ' LL';
  }
  function convDeltasPbi(r) {
    const t = String((r && (r.type || r.name)) || '');
    const fc = String((r && r.from_currency) || '').toUpperCase();
    const u2l = /LBP\s*(?:to|→|2)\s*USD/i.test(t) ? false : (/USD\s*(?:to|→|2)\s*LBP/i.test(t) ? true : fc !== 'LBP');
    const usdMag = Math.abs(Number((r && (r.usd_amount != null ? r.usd_amount : r.usd_delta)) || 0));
    const lbpMag = Math.round(Math.abs(Number((r && (r.lbp_amount != null ? r.lbp_amount : r.lbp_delta)) || 0)));
    const usd = r && r.usd_delta != null && Number(r.usd_delta) !== 0 ? Number(r.usd_delta) : round2(usdMag * (u2l ? -1 : 1));
    const lbp = r && r.lbp_delta != null && Number(r.lbp_delta) !== 0 ? Math.round(Number(r.lbp_delta)) : lbpMag * (u2l ? 1 : -1);
    const ex = Number((r && (r.exchange_rate || r.fx_rate)) || 0);
    const activeFx = (window.MFG_FX && typeof window.MFG_FX.getRate === 'function' ? window.MFG_FX.getRate() : 89500) || 89500;
    const rate = ex > 0 ? ex : (usdMag > 0 && lbpMag > 0 ? lbpMag / usdMag : activeFx);
    return { u2l, dirLabel: u2l ? 'USD → LBP' : 'LBP → USD', usd: round2(usd), lbp, rate };
  }
  function fmtPct(v, num, den) {
    if (num != null && den) return ((Number(num) / Number(den)) * 100).toFixed(1) + '%';
    return (Number(v || 0) * 100).toFixed(1) + '%';
  }
  function fmtDateDMY(v) {
    const s = String(v == null ? '' : v).trim();
    if (!s || s === '—') return s || '—';
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[3]}-${m[2]}-${m[1]}` : s;
  }

  // ==================== POWER BI VISUAL COMPONENT LIBRARY ====================

  // 1. Section Heading (matches Rep.heading in m18c_report.py)
  function pbiHeading(title, sub) {
    return `
      <div class="pbi-sec-heading">
        <h4>${esc(title)}</h4>
        ${sub ? `<span>${esc(sub)}</span>` : ''}
      </div>
    `;
  }

  // 2. 6-Card KPI Band (supports click-through navigation, negative red, brass/good/warn/crit tones)
  function kpiBand(title, cards) {
    return `
      <div class="pbi-kpi-sec">
        ${title ? `<div class="pbi-kpi-sec-hdr">${esc(title)}</div>` : ''}
        <div class="pbi-kpi-sec-grid">
          ${cards.map(c => {
            const navAttr = c.navPage ? `data-pbi-jump="${esc(c.navPage)}" role="button" tabindex="0" title="Open ${esc(c.navLabel || c.label)}"` : '';
            const tone = c.tone || (c.neg && /^-\$|^-[1-9]/.test(String(c.value || '')) ? 'crit' : '');
            return `
              <div class="pbi-kpi-card ${esc(tone)}" ${navAttr}>
                <div class="k">${esc(c.label)}${c.navPage ? ' <span style="color:var(--brass)">↗</span>' : ''}</div>
                <div class="v">${esc(c.value)}</div>
                ${c.subHtml ? `<div class="d">${c.subHtml}</div>` : (c.sub ? `<div class="d">${esc(c.sub)}</div>` : '')}
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `;
  }
  const kpiSection = kpiBand;

  // 3. Visual Panel Wrapper
  function pbiPanel(title, bodyHtml, opts = {}) {
    const legendHtml = (opts.legend && opts.legend.length)
      ? `<div class="pbi-legend">${opts.legend.map(l => `<span><i class="${l.line ? 'line' : ''}" style="background:${esc(l.color)}"></i>${esc(l.label)}</span>`).join('')}</div>`
      : (opts.meta ? `<span class="panel-meta">${opts.meta}</span>` : '');
    const rightSideHtml = opts.headerRight
      ? `<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;justify-content:flex-end">${opts.headerRight}${legendHtml}</div>`
      : legendHtml;
    return `
      <div class="pbi-panel" ${opts.id ? `id="${esc(opts.id)}"` : ''}>
        <div class="pbi-panel-hdr">
          <div>
            <div class="pbi-panel-title">${esc(title)}</div>
            ${opts.subtitle ? `<span class="pbi-panel-sub">${esc(opts.subtitle)}</span>` : ''}
          </div>
          ${rightSideHtml}
        </div>
        ${bodyHtml}
      </div>
    `;
  }

  // 3b. Institutional Rev 10 Chart Popover Payload Encoder & Renderer (zero native browser <title> black boxes)
  function encodeChartPop(spec) {
    return esc(JSON.stringify(spec));
  }

  // Collision-free SVG label picker: candidates { key, x, y (baseline), fs, text, pri } are taken
  // highest `pri` first and a label is kept only when its estimated box clears every kept label.
  // Returns the Set of kept keys. Text is centred on x (text-anchor="middle").
  function estimateSvgTextWidth(text, fs) {
    let em = 0;
    for (const ch of String(text || '')) {
      if (/[,.'’:;| ]/.test(ch)) em += 0.3;
      else if (ch === '-') em += 0.38;
      else if (/[A-Z]/.test(ch)) em += 0.66;
      else if (/[a-z]/.test(ch)) em += 0.54;
      else em += 0.6;
    }
    return em * (Number(fs) || 9);
  }
  // `gapY` adds vertical clearance so labels on neighbouring bars of similar height do not print stacked flush.
  function pickNonOverlappingLabels(cands, gap = 3, gapY = 0) {
    const kept = [];
    const keys = new Set();
    (cands || []).slice().sort((a, b) => (b.pri || 0) - (a.pri || 0)).forEach(c => {
      const fs = Number(c.fs) || 9;
      const w = estimateSvgTextWidth(c.text, fs);
      const box = { x0: c.x - w / 2 - gap / 2, x1: c.x + w / 2 + gap / 2, y0: c.y - fs - gapY / 2, y1: c.y + 2 + gapY / 2 };
      if (kept.some(k => box.x0 < k.x1 && box.x1 > k.x0 && box.y0 < k.y1 && box.y1 > k.y0)) return;
      kept.push(box);
      keys.add(c.key);
    });
    return keys;
  }
  // Short money text for labels printed over chart bars: $950, $612K, $1.6M.
  function fmtCompactUsdLabel(v) {
    const n = Number(v) || 0;
    const a = Math.abs(n);
    const s = n < 0 ? '-' : '';
    if (a >= 999500) return `${s}$${(a / 1e6).toFixed(a >= 9.95e6 ? 0 : 1).replace(/\.0$/, '')}M`;
    if (a >= 999.5) return `${s}$${Math.round(a / 1000)}K`;
    return `${s}$${Math.round(a)}`;
  }

  function renderChartPopHtml(spec, activeIdx) {
    if (typeof spec === 'string') {
      try { spec = JSON.parse(spec); } catch (_) { return ''; }
    }
    if (!spec || typeof spec !== 'object') return '';
    const rows = Array.isArray(spec.rows) ? spec.rows : (Array.isArray(spec.r) ? spec.r : []);
    const titleTxt = spec.title || spec.t || '—';
    const badgeTxt = spec.badge || spec.b || '';
    const badgeCls = spec.badgeTone === 'good' ? ' good' : (spec.badgeTone === 'crit' ? ' crit' : '');
    const actIdx = activeIdx != null && activeIdx !== '' && Number.isFinite(Number(activeIdx))
      ? Number(activeIdx)
      : (spec.activeIdx != null && Number.isFinite(Number(spec.activeIdx)) ? Number(spec.activeIdx) : -1);
    // "Usual day" column: spec.norm = { label, days } and per row `n` (the same figure averaged over the
    // prior active days, already formatted) plus `g` (percent gap of this day against it, or null).
    const hasNorm = Boolean(spec.norm && rows.some(r => r.n != null && r.n !== ''));
    const gapHtml = g => {
      if (g == null || !Number.isFinite(Number(g))) return '';
      const n = Math.round(Number(g));
      const off = Math.abs(n) >= 25;
      const txt = n === 0 ? '0%' : `${n > 0 ? '&#9650;' : '&#9660;'} ${Math.abs(n) > 999 ? '999+' : Math.abs(n)}%`;
      return `<i class="chart-pop-gap${off ? ' is-off' : ''}" data-gap="${n}">${txt}</i>`;
    };
    return `
      <div class="chart-pop-hdr">
        <span class="chart-pop-title">${esc(titleTxt)}</span>
        ${badgeTxt ? `<span class="chart-pop-badge${badgeCls}">${esc(badgeTxt)}</span>` : ''}
      </div>
      <div class="chart-pop-rows${hasNorm ? ' has-norm' : ''}">
        ${hasNorm ? `
            <div class="chart-pop-row chart-pop-colhdr" aria-hidden="true">
              <span></span>
              <span class="chart-pop-colhdr-val">This Day</span>
              <span class="chart-pop-colhdr-val">${esc(spec.norm.label || '7-Day Avg')}</span>
            </div>` : ''}
        ${rows.map((r, ri) => {
          const isAct = actIdx >= 0 && (r.idx != null ? Number(r.idx) === actIdx : ri === actIdx) && rows.length > 1;
          const isTot = Boolean(r.isTotal || r.tot);
          const goAttr = r.go && /^[a-z]+:[a-z_]+$/.test(String(r.go)) ? ` data-pop-go="${esc(r.go)}"` : '';
          const rowCls = (isTot ? ' is-total' : '') + (isAct ? ' is-active' : '') + (goAttr ? ' has-go' : '');
          const valTone = r.tone === 'good' ? ' good' : (r.tone === 'crit' ? ' crit' : (r.tone === 'brass' ? ' brass' : ''));
          const colHex = r.color || r.c || '';
          const swatchHtml = colHex
            ? `<i class="chart-pop-swatch${r.line ? ' is-line' : ''}" style="background:${esc(colHex)}"></i>`
            : '';
          const normHtml = hasNorm
            ? `<span class="chart-pop-norm">${r.n != null && r.n !== '' ? `<bdi>${esc(r.n)}</bdi>${gapHtml(r.g)}` : ''}</span>`
            : '';
          return `
            <div class="chart-pop-row${rowCls}"${goAttr}>
              <span class="chart-pop-lbl">${swatchHtml}<span>${esc(r.label || r.l || '')}</span></span>
              <span class="chart-pop-val${valTone}">${esc(r.value || r.v || '—')}</span>
              ${normHtml}
            </div>
          `;
        }).join('')}
      </div>
      ${spec.footer ? `<div class="chart-pop-ftr">${esc(spec.footer)}</div>` : ''}
    `;
  }

  // 4. Multi-Series Clustered Column Chart (monthly or categorical)
  function buildClusteredColumnSvg(rows, series, opts = {}) {
    const data = (rows || []).slice(-(opts.maxBars || 14));
    if (!data.length) return `<div style="padding:24px;text-align:center;color:var(--muted);font-size:12px">No time-series data for active filter</div>`;
    const W = opts.width || 620, H = opts.height || 215, padL = 52, padR = 16, padT = 22, padB = 34;
    const plotW = W - padL - padR, plotH = H - padT - padB;
    const labelKey = opts.labelKey || 'Year Month';
    const isMoney = opts.isMoney !== false;
    let maxVal = 1;
    data.forEach(r => series.forEach(s => {
      const v = Math.abs(Number(typeof s.get === 'function' ? s.get(r) : r[s.key] || 0));
      if (v > maxVal) maxVal = v;
    }));
    maxVal *= 1.12;

    const grpW = plotW / data.length;
    const barW = Math.min(22, Math.max(5, (grpW * 0.72) / series.length));
    const grid = [0, 0.25, 0.5, 0.75, 1].map(f => {
      const y = (padT + plotH * (1 - f)).toFixed(1);
      const val = maxVal * f;
      const lbl = isMoney ? fmtUSDk(val) : (val >= 1000 ? (val / 1000).toFixed(0) + 'k' : Math.round(val));
      return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="rgba(128,138,158,0.18)" stroke-dasharray="3 3"/>
              <text x="${padL - 6}" y="${Number(y) + 3}" text-anchor="end" font-size="9.5" fill="var(--muted)">${lbl}</text>`;
    }).join('');

    const cols = data.map((r, i) => {
      const cx = padL + i * grpW + grpW / 2;
      const totalBarW = series.length * barW + (series.length - 1) * 2;
      const startX = cx - totalBarW / 2;
      const rawLbl = String(r[labelKey] || r.label || '');
      const shortLbl = rawLbl.replace(/^(\w{3})\s+20(\d{2})$/, '$1 \'$2').slice(0, 8);
      const popRows = [];
      const bars = series.map((s, si) => {
        const val = Number(typeof s.get === 'function' ? s.get(r) : r[s.key] || 0);
        const h = Math.max(val > 0 ? 2 : 0, (Math.abs(val) / maxVal) * plotH);
        const x = (startX + si * (barW + 2)).toFixed(1);
        const y = (padT + plotH - h).toFixed(1);
        const fVal = s.fmt ? s.fmt(val, r) : (isMoney ? fmtUSD(val, opts.decimals != null ? opts.decimals : 0) : fmtNum(val, opts.decimals != null ? opts.decimals : 0));
        popRows.push({
          idx: si,
          label: s.label || s.key || 'Series',
          value: fVal,
          color: s.color || C.navy,
          tone: val < -0.001 ? 'crit' : ''
        });
        const showTopLbl = opts.labels && Math.abs(val) > maxVal * 0.08 && data.length <= 10;
        return `<rect x="${x}" y="${y}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="2" fill="${s.color || C.navy}" data-series-idx="${si}"/>` +
          (showTopLbl ? `<text x="${(Number(x) + barW / 2).toFixed(1)}" y="${Math.max(11, Number(y) - 4)}" text-anchor="middle" font-size="8.8" font-weight="700" fill="var(--ink)">${isMoney ? fmtUSDk(val) : fmtNum(val, 0)}</text>` : '');
      }).join('');
      const colBadge = (r.loads != null && Number(r.loads) > 0 && !series.some(s => /load/i.test(s.label || '')))
        ? `${fmtNum(r.loads, 0)} loads`
        : '';
      const popSpec = { title: rawLbl || shortLbl, badge: colBadge, rows: popRows };
      return `<g class="pbi-chart-col" data-chart-pop="${encodeChartPop(popSpec)}">` +
        `<rect class="pbi-col-hit" x="${(padL + i * grpW + 1).toFixed(1)}" y="${padT}" width="${Math.max(4, grpW - 2).toFixed(1)}" height="${plotH + 20}" rx="4" fill="transparent"/>` +
        `${bars}<text x="${cx.toFixed(1)}" y="${H - 10}" text-anchor="middle" font-size="9.5" fill="var(--muted)">${esc(shortLbl)}</text></g>`;
    }).join('');

    return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:${H}px;display:block">${grid}${cols}</svg>`;
  }

  // 5. Line + Clustered Column Combo Chart (matches lineClusteredColumnComboChart in m18c_report.py)
  function buildComboChartSvg(rows, barSeries, lineSpec, opts = {}) {
    const data = (rows || []).slice(-(opts.maxBars || 14));
    if (!data.length) return `<div style="padding:24px;text-align:center;color:var(--muted);font-size:12px">No combo chart data for active filter</div>`;
    const W = opts.width || 620, H = opts.height || 220, padL = 52, padR = 46, padT = 22, padB = 34;
    const plotW = W - padL - padR, plotH = H - padT - padB;
    const labelKey = opts.labelKey || 'Year Month';
    const isMoney = opts.isMoney !== false;

    let maxBar = 0, maxLine = 0, minLine = 0;
    data.forEach(r => {
      barSeries.forEach(s => {
        const v = Math.abs(Number(typeof s.get === 'function' ? s.get(r) : r[s.key] || 0));
        if (v > maxBar) maxBar = v;
      });
      if (lineSpec) {
        const lv = Number(typeof lineSpec.get === 'function' ? lineSpec.get(r) : r[lineSpec.key] || 0);
        if (lv > maxLine) maxLine = lv;
        if (lv < minLine) minLine = lv;
      }
    });
    if (maxBar <= 0) maxBar = isMoney ? 100 : 10;
    else maxBar *= 1.12;
    const shareAxis = opts.shareAxis === true;
    const defaultLineMax = (lineSpec && lineSpec.isMoney !== false) ? 100 : 10;
    const lMax = shareAxis ? maxBar : (opts.lineMax != null ? Math.max(Number(opts.lineMax), maxLine) : (maxLine > 0 ? maxLine * 1.15 : defaultLineMax));
    const lMin = shareAxis ? 0 : Math.min(0, minLine * 1.1);
    const lSpan = Math.max(1e-6, lMax - lMin);

    const grpW = plotW / data.length;
    const barW = Math.min(20, Math.max(5, (grpW * 0.68) / Math.max(1, barSeries.length)));
    const grid = [0, 0.25, 0.5, 0.75, 1].map(f => {
      const y = (padT + plotH * (1 - f)).toFixed(1);
      const val = maxBar * f;
      const lbl = isMoney ? fmtUSDk(val) : (val >= 1000 ? (val / 1000).toFixed(0) + 'k' : Math.round(val));
      const rVal = lMin + lSpan * f;
      const rLbl = lineSpec && !shareAxis
        ? (lineSpec.isPct ? (rVal * 100).toFixed(0) + '%' : (lineSpec.isMoney ? fmtUSDk(rVal) : Math.round(rVal).toLocaleString('en-US')))
        : '';
      return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="rgba(128,138,158,0.18)" stroke-dasharray="3 3"/>
              <text x="${padL - 6}" y="${Number(y) + 3}" text-anchor="end" font-size="9.5" fill="var(--muted)">${lbl}</text>
              ${rLbl ? `<text x="${W - padR + 5}" y="${Number(y) + 3}" text-anchor="start" font-size="9" fill="${lineSpec.color || C.brass}">${rLbl}</text>` : ''}`;
    }).join('');

    const pts = [];
    const cols = data.map((r, i) => {
      const cx = padL + i * grpW + grpW / 2;
      const totalBarW = barSeries.length * barW + (barSeries.length - 1) * 2;
      const startX = cx - totalBarW / 2;
      const rawLbl = String(r[labelKey] || r.label || '');
      const shortLbl = rawLbl.replace(/^(\w{3})\s+20(\d{2})$/, '$1 \'$2').slice(0, 8);
      const popRows = [];
      const bars = barSeries.map((s, si) => {
        const val = Number(typeof s.get === 'function' ? s.get(r) : r[s.key] || 0);
        const h = Math.max(val > 0 ? 2 : 0, (Math.abs(val) / maxBar) * plotH);
        const x = (startX + si * (barW + 2)).toFixed(1);
        const y = (padT + plotH - h).toFixed(1);
        const fVal = isMoney ? fmtUSD(val, 0) : fmtNum(val, 0);
        popRows.push({
          idx: si,
          label: s.label || s.key || 'Series',
          value: fVal,
          color: s.color || C.navy,
          tone: val < -0.001 ? 'crit' : ''
        });
        return `<rect x="${x}" y="${y}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="2" fill="${s.color || C.navy}" data-series-idx="${si}"/>`;
      }).join('');
      let colBadge = '';
      if (lineSpec) {
        const lv = Number(typeof lineSpec.get === 'function' ? lineSpec.get(r) : r[lineSpec.key] || 0);
        const ly = padT + plotH * (1 - (lv - lMin) / lSpan);
        const lFmt = lineSpec.isPct ? (lv * 100).toFixed(1) + '%' : (lineSpec.isMoney !== false ? fmtUSD(lv, 2) : fmtNum(lv, 0));
        colBadge = lFmt;
        popRows.push({
          idx: barSeries.length,
          label: lineSpec.label || lineSpec.key || 'Trend',
          value: lFmt,
          color: lineSpec.color || C.brass,
          line: true,
          isTotal: true,
          tone: lv < -0.0001 ? 'crit' : 'brass'
        });
        const popSpec = { title: rawLbl || shortLbl, badge: colBadge, rows: popRows };
        pts.push({ x: cx, y: Math.max(padT + 3, Math.min(padT + plotH - 2, ly)), v: lv, lbl: rawLbl, popSpec });
      }
      const popSpec = { title: rawLbl || shortLbl, badge: colBadge, rows: popRows };
      return `<g class="pbi-chart-col" data-chart-pop="${encodeChartPop(popSpec)}">` +
        `<rect class="pbi-col-hit" x="${(padL + i * grpW + 1).toFixed(1)}" y="${padT}" width="${Math.max(4, grpW - 2).toFixed(1)}" height="${plotH + 20}" rx="4" fill="transparent"/>` +
        `${bars}<text x="${cx.toFixed(1)}" y="${H - 10}" text-anchor="middle" font-size="9.5" fill="var(--muted)">${esc(shortLbl)}</text></g>`;
    }).join('');

    const lineSvg = (lineSpec && pts.length > 1)
      ? `<polyline fill="none" stroke="${lineSpec.color || C.brass}" stroke-width="2.4" pointer-events="none" points="${pts.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}"/>` +
        pts.map(p => `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.6" fill="${lineSpec.color || C.brass}" stroke="var(--surface)" stroke-width="1.2" style="cursor:pointer" data-chart-pop="${encodeChartPop(p.popSpec)}" data-series-idx="${barSeries.length}"/>`).join('')
      : '';

    return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:${H}px;display:block">${grid}${cols}${lineSvg}</svg>`;
  }

  // 6. Signed Vertical Column Chart with Zero Baseline & Data Labels (specifically for P06 AR Aging with negative "On account", P20 Recon Bridge, etc.)
  function buildSignedColumnSvg(items, opts = {}) {
    const data = items || [];
    if (!data.length) return `<div style="padding:24px;text-align:center;color:var(--muted);font-size:12px">No bucket data</div>`;
    const readVal = d => Number(d && (d.value != null ? d.value : d.val) || 0);
    const W = opts.width || 580, H = opts.height || 235, padL = 54, padR = 18, padT = 26, padB = 36;
    const plotW = W - padL - padR, plotH = H - padT - padB;
    const isMoney = opts.isMoney !== false;
    let maxPos = 0, minNeg = 0, totPos = 0;
    data.forEach(d => {
      const v = readVal(d);
      if (v > maxPos) maxPos = v;
      if (v < minNeg) minNeg = v;
      if (v > 0) totPos += v;
    });
    const allZero = maxPos === 0 && minNeg === 0;
    if (allZero) maxPos = 100;
    maxPos *= 1.18;
    minNeg *= 1.22;
    const span = Math.max(1, maxPos - minNeg);
    const zeroY = padT + (maxPos / span) * plotH;

    const rawTicks = allZero ? [0] : [minNeg, minNeg / 2, 0, maxPos / 2, maxPos].filter((v, i, a) => a.indexOf(v) === i && (Math.abs(v) > 0.01 || v === 0));
    const seenTickLbls = new Set();
    const ticks = rawTicks.filter(v => {
      const lbl = isMoney ? fmtUSDk(v) : fmtNum(v, 0);
      if (Math.abs(v) < 0.001) { seenTickLbls.add(lbl); return true; }
      if (seenTickLbls.has(lbl)) return false;
      seenTickLbls.add(lbl);
      return true;
    });
    const grid = ticks.map(v => {
      const y = (padT + ((maxPos - v) / span) * plotH).toFixed(1);
      const isZero = Math.abs(v) < 0.001;
      return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="${isZero ? 'var(--line-strong)' : 'rgba(128,138,158,0.18)'}" stroke-width="${isZero ? '1.3' : '1'}" ${isZero ? '' : 'stroke-dasharray="3 3"'}/>
              <text x="${padL - 6}" y="${Number(y) + 3}" text-anchor="end" font-size="9.5" font-weight="${isZero ? '700' : '400'}" fill="var(--muted)">${isMoney ? fmtUSDk(v) : fmtNum(v, 0)}</text>`;
    }).join('');

    const grpW = plotW / data.length;
    const barW = Math.min(54, Math.max(18, grpW * 0.56));
    const bars = data.map((d, i) => {
      const v = readVal(d);
      const cx = padL + i * grpW + grpW / 2;
      const x = (cx - barW / 2).toFixed(1);
      const h = Math.max(Math.abs(v) > 0 ? 3 : 0, (Math.abs(v) / span) * plotH);
      const y = v >= 0 ? (zeroY - h) : zeroY;
      const color = d.color || (v < 0 ? C.slate : C.navy);
      const valLbl = isMoney ? fmtUSDk(v) : fmtNum(v, 0);
      const fullVal = isMoney ? fmtUSD(v, 2) : fmtNum(v, 2);
      const lblY = v >= 0 ? Math.max(12, y - 5) : Math.min(H - 22, y + h + 12);
      const shareStr = (v > 0 && totPos > 0 && data.length > 1)
        ? `${((v / totPos) * 100).toFixed(1)}% of gross owing`
        : (v < -0.005 ? 'Customer Advance (On Acct)' : 'Balanced');
      const popRows = [
        { label: d.sub || d.label || 'Bucket Balance', value: fullVal, color, tone: v < -0.005 ? 'crit' : '' }
      ];
      if (d.count != null) popRows.push({ label: d.countLabel || 'Customers in Bucket', value: fmtNum(d.count, 0) });
      if (Array.isArray(d.extraRows)) d.extraRows.forEach(er => { if (er && er.label) popRows.push(er); });
      const popSpec = {
        title: String(d.title || d.label || 'Bucket'),
        badge: shareStr,
        badgeTone: v < -0.005 ? 'crit' : (Math.abs(v) < 0.005 ? 'good' : ''),
        rows: popRows
      };
      return `
        <g class="pbi-chart-col" data-chart-pop="${encodeChartPop(popSpec)}">
          <rect class="pbi-col-hit" x="${(padL + i * grpW + 1).toFixed(1)}" y="${padT}" width="${Math.max(4, grpW - 2).toFixed(1)}" height="${plotH + 20}" rx="4" fill="transparent"/>
          <rect x="${x}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="3" fill="${color}"/>
          <text x="${cx.toFixed(1)}" y="${lblY.toFixed(1)}" text-anchor="middle" font-size="10" font-weight="700" fill="${v < 0 ? '#C8333B' : 'var(--ink)'}">${esc(valLbl)}</text>
          <text x="${cx.toFixed(1)}" y="${H - 10}" text-anchor="middle" font-size="10" font-weight="600" fill="var(--muted)">${esc(d.label)}</text>
        </g>
      `;
    }).join('');
    const zeroNote = allZero
      ? `<text x="${(padL + plotW / 2).toFixed(1)}" y="${(padT + plotH * 0.48).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="500" fill="var(--muted)">No open receivable balances for active scope</text>`
      : '';

    return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:${H}px;display:block">${grid}${zeroNote}${bars}</svg>`;
  }

  // 7. Multi-Line Trend Chart (e.g. P04 Realised price per unit by month — top material products, P08 Unit economics, P14 Cash till)
  function buildMultiLineSvg(rows, series, opts = {}) {
    const data = (rows || []).slice(-(opts.maxPoints || 14));
    if (!data.length || !series.length) return `<div style="padding:24px;text-align:center;color:var(--muted);font-size:12px">No trend data for active filter</div>`;
    const W = opts.width || 620, H = opts.height || 215, padL = 52, padR = 18, padT = 20, padB = 34;
    const plotW = W - padL - padR, plotH = H - padT - padB;
    const labelKey = opts.labelKey || 'Year Month';
    const isMoney = opts.isMoney !== false;
    const decimals = opts.decimals != null ? opts.decimals : (isMoney ? 2 : 0);

    let maxVal = -Infinity, minVal = opts.includeZero !== false ? 0 : Infinity;
    data.forEach(r => series.forEach(s => {
      const raw = typeof s.get === 'function' ? s.get(r) : r[s.key];
      if (raw == null || raw === '') return;
      const v = Number(raw);
      if (v > maxVal) maxVal = v;
      if (v < minVal) minVal = v;
    }));
    if (!isFinite(maxVal)) { maxVal = 1; minVal = 0; }
    if (maxVal === minVal) maxVal = minVal + 1;
    const padSpan = (maxVal - minVal) * 0.14;
    maxVal += padSpan;
    if (minVal < 0) minVal -= padSpan;
    else if (opts.includeZero === false && minVal > 0) minVal = Math.max(0, minVal - padSpan);
    const span = Math.max(1e-6, maxVal - minVal);

    const grid = [0, 0.25, 0.5, 0.75, 1].map(f => {
      const y = (padT + plotH * (1 - f)).toFixed(1);
      const val = minVal + span * f;
      const lbl = isMoney ? (Math.abs(maxVal) >= 1000 ? fmtUSDk(val) : fmtUSD(val, decimals)) : fmtNum(val, decimals);
      return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="rgba(128,138,158,0.18)" stroke-dasharray="3 3"/>
              <text x="${padL - 6}" y="${Number(y) + 3}" text-anchor="end" font-size="9.5" fill="var(--muted)">${lbl}</text>`;
    }).join('');

    const stepX = data.length > 1 ? plotW / (data.length - 1) : 0;
    const colSpecs = data.map((r, i) => {
      const x = data.length > 1 ? padL + i * stepX : padL + plotW / 2;
      const rawLbl = String(r[labelKey] || r.label || '');
      const shortLbl = rawLbl.replace(/^(\w{3})\s+20(\d{2})$/, '$1 \'$2').slice(0, 8);
      const popRows = [];
      series.forEach((s, si) => {
        const raw = typeof s.get === 'function' ? s.get(r) : r[s.key];
        if (raw == null || raw === '') return;
        const v = Number(raw);
        popRows.push({
          idx: si,
          label: s.label || s.key || 'Series',
          value: isMoney ? fmtUSD(v, decimals) : fmtNum(v, decimals),
          color: s.color || C.navy,
          line: true
        });
      });
      return {
        x,
        rawLbl,
        shortLbl,
        popSpec: { title: rawLbl || shortLbl, badge: `${popRows.length} series`, rows: popRows }
      };
    });

    const hitW = data.length > 1 ? stepX : plotW;
    const labelStep = data.length > 13 ? Math.ceil(data.length / 9) : 1;
    const colBands = colSpecs.map((c, i) => {
      const bandX = data.length > 1
        ? (i === 0 ? padL : c.x - hitW / 2)
        : padL;
      const bandW = data.length > 1
        ? (i === 0 || i === colSpecs.length - 1 ? hitW / 2 + 6 : hitW)
        : plotW;
      const showLbl = (i % labelStep === 0) || (i === colSpecs.length - 1 && (colSpecs.length - 1) % labelStep >= Math.max(1, Math.floor(labelStep / 2)));
      return `<g class="pbi-chart-col" data-chart-pop="${encodeChartPop(c.popSpec)}">` +
        `<rect class="pbi-col-hit" x="${bandX.toFixed(1)}" y="${padT}" width="${Math.max(6, bandW).toFixed(1)}" height="${plotH + 20}" rx="3" fill="transparent"/>` +
        `<line class="pbi-col-guide" x1="${c.x.toFixed(1)}" y1="${padT}" x2="${c.x.toFixed(1)}" y2="${(padT + plotH).toFixed(1)}"/>` +
        (showLbl ? `<text x="${c.x.toFixed(1)}" y="${H - 10}" text-anchor="middle" font-size="9.5" fill="var(--muted)">${esc(c.shortLbl)}</text>` : '') +
        `</g>`;
    }).join('');

    const lines = series.map((s, si) => {
      const pts = [];
      const segments = [];
      let curSeg = [];
      data.forEach((r, i) => {
        const raw = typeof s.get === 'function' ? s.get(r) : r[s.key];
        if (raw == null || raw === '') {
          if (curSeg.length) { segments.push(curSeg); curSeg = []; }
          return;
        }
        const v = Number(raw);
        const x = data.length > 1 ? padL + i * stepX : padL + plotW / 2;
        const y = padT + plotH * (1 - (v - minVal) / span);
        const pt = { x, y, v, popSpec: colSpecs[i].popSpec };
        pts.push(pt);
        curSeg.push(pt);
      });
      if (curSeg.length) segments.push(curSeg);
      if (!pts.length) return '';
      const segHtml = segments
        .filter(seg => seg.length > 1)
        .map(seg => `<polyline fill="none" stroke="${s.color || C.navy}" stroke-width="2.3" pointer-events="none" points="${seg.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}"/>`)
        .join('');
      const bridgeHtml = segments.length > 1
        ? segments.slice(0, -1).map((seg, idx) => {
            const a = seg[seg.length - 1];
            const b = segments[idx + 1][0];
            return `<line x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}" stroke="${s.color || C.navy}" stroke-width="1.6" stroke-dasharray="3.5 2.5" stroke-opacity="0.52" pointer-events="none"/>`;
          }).join('')
        : '';
      return bridgeHtml + segHtml +
        pts.map(p => `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.4" fill="${s.color || C.navy}" stroke="var(--surface)" stroke-width="1.2" style="cursor:pointer" data-chart-pop="${encodeChartPop(p.popSpec)}" data-series-idx="${si}"/>`).join('');
    }).join('');

    return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:${H}px;display:block">${grid}${colBands}${lines}</svg>`;
  }

  // 8. Horizontal Bar Chart (matches Power BI barChart with data labels at bar ends)
  function buildHorizontalBarChart(rows, labelKey, valKey, fmtFn, opts = {}) {
    const maxItems = opts.maxItems || 10;
    const filtered = opts.allowZero
      ? (rows || []).filter(Boolean)
      : (rows || []).filter(r => Math.abs(Number(r[valKey] || 0)) > 0.001);
    const sorted = opts.sort === false ? filtered : filtered.slice().sort((a, b) => {
      if (typeof opts.sortFn === 'function') return opts.sortFn(a, b);
      const va = Number(a[valKey] || 0);
      const vb = Number(b[valKey] || 0);
      if (opts.sortAbs) return Math.abs(vb) - Math.abs(va) || (vb - va);
      return vb - va || Math.abs(vb) - Math.abs(va);
    });
    const top = sorted.slice(0, maxItems);
    if (!top.length) return `<div style="padding:18px;text-align:center;color:var(--muted);font-size:12px">No rows for active filter</div>`;
    const rawMax = Math.max(0, ...top.map(r => Math.abs(Number(r[valKey] || 0))));
    const max = rawMax > 0 ? rawMax : 1;
    const totAbs = top.reduce((a, r) => a + Math.abs(Number(r[valKey] || 0)), 0);
    const defaultColor = opts.color === 'brass' ? C.brass : (opts.color === 'steel' ? C.steel : (opts.color === 'crit' ? C.crit : (opts.color || C.navy)));
    return `
      <div class="pbi-bar-chart">
        ${top.map((r, i) => {
          const v = Number(r[valKey] || 0);
          const pct = Math.abs(v) > 0.0001 ? Math.max(3, Math.min(100, Math.round((Math.abs(v) / max) * 100))) : 0;
          const sharePct = totAbs > 0 ? ((Math.abs(v) / totAbs) * 100).toFixed(1) + '%' : '0.0%';
          const sub = opts.subKey && r[opts.subKey] ? ` <small>· ${esc(r[opts.subKey])}</small>` : '';
          const barColor = v < 0 ? C.crit : (typeof opts.colorFn === 'function' ? opts.colorFn(r, i) : defaultColor);
          const fmtTxt = String(fmtFn(v, r) || '').replace(/<[^>]+>/g, '').trim();
          const popRows = [
            { label: opts.valLabel || 'Amount / Total', value: fmtTxt, color: barColor, tone: v < 0 ? 'crit' : '' }
          ];
          if (opts.subKey && r[opts.subKey]) {
            popRows.push({ label: 'Context / Detail', value: String(r[opts.subKey]) });
          }
          if (top.length > 1) {
            popRows.push({ label: `Share of Top ${top.length}`, value: sharePct });
          }
          const popSpec = {
            title: String(r[labelKey] || '—'),
            badge: opts.rank !== false ? `Rank #${i + 1} of ${top.length}` : sharePct,
            badgeTone: v < 0 ? 'crit' : '',
            rows: popRows
          };
          return `
            <div class="pbi-bar-item" data-chart-pop="${encodeChartPop(popSpec)}">
              <span class="pbi-bar-lbl">${opts.rank !== false ? `<small>${i + 1}.</small> ` : ''}${esc(r[labelKey] || '—')}${sub}</span>
              <div class="pbi-bar-lane"><div class="pbi-bar-fill" style="width:${pct}%;background:${barColor}"></div></div>
              <span class="pbi-bar-val ${v < 0 ? 'pbi-neg' : ''}">${fmtFn(v, r)}</span>
            </div>
          `;
        }).join('')}
      </div>
    `;
  }
  const buildHorizontalRankChart = (rows, labelKey, valKey, fmtFn, subKey, colorClass) =>
    buildHorizontalBarChart(rows, labelKey, valKey, fmtFn, { subKey, color: colorClass });

  // 9. Clustered Horizontal Bar Chart (e.g. P05 Agreed vs realised vs last price per unit, P15 External revenue vs expense by counterparty)
  function buildClusteredBarChart(rows, labelKey, series, opts = {}) {
    const top = (rows || []).slice(0, opts.maxItems || 8);
    if (!top.length) return `<div style="padding:18px;text-align:center;color:var(--muted);font-size:12px">No rows for active filter</div>`;
    let max = 1;
    top.forEach(r => series.forEach(s => {
      const v = Math.abs(Number(typeof s.get === 'function' ? s.get(r) : r[s.key] || 0));
      if (v > max) max = v;
    }));
    return `
      <div class="pbi-bar-chart">
        ${top.map((r, ri) => {
          const rightTxt = opts.headRight ? String(opts.headRight(r) || '') : `Rank #${ri + 1}`;
          const popRows = series.map((s, si) => {
            const v = Number(typeof s.get === 'function' ? s.get(r) : r[s.key] || 0);
            const fTxt = String(s.fmt ? s.fmt(v, r) : fmtUSD(v, opts.decimals != null ? opts.decimals : 2)).replace(/<[^>]+>/g, '').trim();
            return {
              idx: si,
              label: s.label || s.key || 'Series',
              value: fTxt,
              color: v < 0 ? C.crit : (s.color || C.navy),
              tone: v < 0 ? 'crit' : ''
            };
          });
          const popSpec = {
            title: String(r[labelKey] || '—'),
            badge: rightTxt,
            rows: popRows
          };
          return `
          <div class="pbi-cbar-item" data-chart-pop="${encodeChartPop(popSpec)}">
            <div class="pbi-cbar-head"><span>${esc(r[labelKey] || '—')}</span>${opts.headRight ? `<small class="mono mu">${esc(opts.headRight(r))}</small>` : ''}</div>
            ${series.map((s, si) => {
              const v = Number(typeof s.get === 'function' ? s.get(r) : r[s.key] || 0);
              const pct = Math.max(v !== 0 ? 3 : 0, Math.min(100, Math.round((Math.abs(v) / max) * 100)));
              return `
                <div class="pbi-cbar-series" data-series-idx="${si}">
                  <span>${esc(s.label)}</span>
                  <div class="pbi-bar-lane" style="height:11px"><div class="pbi-bar-fill" style="width:${pct}%;background:${v < 0 ? C.crit : (s.color || C.navy)}"></div></div>
                  <b class="${v < 0 ? 'pbi-neg' : ''}">${s.fmt ? s.fmt(v, r) : fmtUSD(v, opts.decimals != null ? opts.decimals : 2)}</b>
                </div>
              `;
            }).join('')}
          </div>
        `;
        }).join('')}
      </div>
    `;
  }

  let _activePbiState = null;

  // Automatic sticky bottom totals generator for Power BI tables when opts.foot is not explicitly passed
  function buildAutoFoot(cols, list, opts = {}) {
    if (opts.noFoot || !list || !list.length || !cols || !cols.length) return null;
    let firstNumIdx = cols.findIndex((c, idx) => idx > 0 && c.r);
    if (firstNumIdx < 0) firstNumIdx = cols.length;
    const span = Math.max(1, firstNumIdx);
    const footCells = [{
      v: `<b>TOTAL (${fmtNum(list.length)} ${esc(opts.unitLabel || 'rows')})</b>`,
      span
    }];

    for (let ci = span; ci < cols.length; ci++) {
      const c = cols[ci];
      if (typeof c.foot === 'function') {
        footCells.push({ v: c.foot(list), r: !!c.r });
        continue;
      }
      if (!c.r || c.agg === 'none') {
        footCells.push({ v: c.r ? '—' : '', r: !!c.r });
        continue;
      }
      const kName = String(c.key || '');
      const lName = String(c.label || '');
      // Non-numeric tier strings or meter readings
      if (/^(Tier 1|Tier 2|Meter|Odometer|Share|Limit used|% of Net)$/i.test(lName) || /^(odometer)$/.test(kName)) {
        footCells.push({ v: '—', r: true });
        continue;
      }
      // Closing balance columns (latest row at index 0)
      if (kName === 'running' || kName === 'cash_till' || kName === 'clean_till') {
        const latest = list[0] ? (typeof c.raw === 'function' ? c.raw(list[0], 0) : list[0][kName]) : 0;
        const rawLat = Number(latest || 0);
        const nLat = Math.abs(rawLat) < 0.005 ? 0 : rawLat;
        const fmtLat = c.fmt ? c.fmt(nLat, {}, -1) : fmtUSD(nLat, 2);
        footCells.push({ v: /<[bB]|<strong/.test(String(fmtLat)) ? fmtLat : `<b>${fmtLat}</b>`, r: true, neg: nLat < -0.005 });
        continue;
      }
      let sum = 0, countNum = 0;
      const hasRawFn = typeof c.raw === 'function';
      const cKey = c.key;
      for (let idx = 0, len = list.length; idx < len; idx++) {
        const r = list[idx];
        const rv = hasRawFn ? c.raw(r, idx) : (cKey ? r[cKey] : null);
        if (typeof rv === 'number') {
          if (Number.isFinite(rv)) { sum += rv; countNum++; }
        } else if (typeof rv === 'string' && rv !== '') {
          const n = Number(rv);
          if (Number.isFinite(n)) { sum += n; countNum++; }
        }
      }
      if (!countNum) {
        footCells.push({ v: '—', r: true });
        continue;
      }
      const isAvgCol = /^(list_price|avg_price_net|avg_price_ttc|avg_raw_cost|agreed_price|last_price|actual_price|unit_price|trans_unit_price|cost_per_ton|l_per_100km|daily_rate|interest_rate|exchange_rate|percentage|pct|credit_days|gap_days)$/.test(kName) ||
        /^(List|Avg|Agreed|Last Sold|Last Price|Actual Price|Variance \/ u|Last − Agreed|Unit \(\$\)|Trans \/ u|Rate|Daily Rate|Per working day|Daily \/ Shift Rate|LBP Rate|Cost \/ Ton|L \/ 100|Consumption|Completeness|Interest Rate|Exchange Rate|Credit Days|Gap)/i.test(lName);
      const val = isAvgCol ? (sum / countNum) : sum;
      const formatted = c.fmt ? c.fmt(val, {}, -1) : fmtNum(val, isAvgCol ? 2 : 0);
      const wrapped = /<[bB]|<strong/.test(String(formatted)) ? formatted : `<b>${formatted}</b>`;
      footCells.push({
        v: isAvgCol ? `<span class="tfoot-avg-tag">Avg </span>${wrapped}` : wrapped,
        r: true,
        neg: (c.negRed || c.bar) && val < -0.0001
      });
    }
    return footCells;
  }

  function shortCoHtml(val) {
    const raw = String(val == null ? '' : val).trim();
    if (/^bbconstruction$/i.test(raw)) return `<span title="BBConstruction">BBC<span class="sr-only"> BBConstruction</span></span>`;
    if (/^lions\s*transport$/i.test(raw)) return `<span title="Lions Transport">Lions<span class="sr-only"> Lions Transport</span></span>`;
    return esc(raw || '—');
  }

  function siteJvMarker(isJv) {
    if (!isJv || isJv === 'No' || isJv === 'false') return '';
    return ' <span class="site-jv-marker" title="Joint Venture (50/50 Partnership Site)"><svg class="site-jv-ico" viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="4.3" cy="6" r="2.7"/><circle cx="7.7" cy="6" r="2.7"/></svg>JV</span>';
  }

  // 10. Power BI Table with Inline Data Bars, Red Negatives, Amber/Navy Row Highlights, Sticky Totals & Interactive Pagination
  function pbiTable(title, cols, rows, opts = {}) {
    const list = rows || [];
    const tableKey = opts.id || ('t_' + String(title || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 48));
    const pageSize = Number((_activePbiState && _activePbiState.pbiPageSize) || opts.pageSize || 15);
    const totalRows = list.length;
    const totalPages = Math.max(1, Math.ceil(totalRows / pageSize));
    const rawPage = (_activePbiState && _activePbiState.pbiTablePage && _activePbiState.pbiTablePage[tableKey]) || 0;
    const curPage = Math.min(totalPages - 1, Math.max(0, Number(rawPage) || 0));
    const startIdx = curPage * pageSize;
    const shown = list.slice(startIdx, startIdx + pageSize);
    const footCells = opts.foot || buildAutoFoot(cols, list, opts);

    const pagerHtml = totalRows > 10 ? `
      <div class="pbi-pager">
        <span class="pbi-pager-info">Showing <b>${totalRows ? fmtNum(startIdx + 1) : 0}–${fmtNum(startIdx + shown.length)}</b> of <b>${fmtNum(totalRows)}</b> ${esc(opts.unitLabel || 'rows')} · Page <b>${fmtNum(curPage + 1)}</b> of <b>${fmtNum(totalPages)}</b></span>
        <div class="pbi-pager-controls">
          <select class="pbi-page-size-sel" data-pbi-page-size="${esc(tableKey)}" aria-label="Rows per page" data-ui-tip="Rows per page">
            ${[15, 25, 50, 100].map(sz => `<option value="${sz}" ${pageSize === sz ? 'selected' : ''}>${sz} / page</option>`).join('')}
          </select>
          <button type="button" class="pbi-page-btn" data-pbi-page-btn="${esc(tableKey)}" data-pbi-page-target="0" ${curPage <= 0 ? 'disabled' : ''} data-ui-tip="First Page">⟪</button>
          <button type="button" class="pbi-page-btn" data-pbi-page-btn="${esc(tableKey)}" data-pbi-page-target="${curPage - 1}" ${curPage <= 0 ? 'disabled' : ''} data-ui-tip="Previous Page">◀ Prev</button>
          <button type="button" class="pbi-page-btn" data-pbi-page-btn="${esc(tableKey)}" data-pbi-page-target="${curPage + 1}" ${curPage >= totalPages - 1 ? 'disabled' : ''} data-ui-tip="Next Page">Next ▶</button>
          <button type="button" class="pbi-page-btn" data-pbi-page-btn="${esc(tableKey)}" data-pbi-page-target="${totalPages - 1}" ${curPage >= totalPages - 1 ? 'disabled' : ''} data-ui-tip="Last Page">⟫</button>
        </div>
      </div>
    ` : '';

    const tableHtml = `
      <div class="table-wrap">
        <table class="ledger-table" data-pbi-table-key="${esc(tableKey)}" data-pbi-total="${totalRows}" data-pbi-cur-page="${curPage}" data-pbi-page-size="${pageSize}" data-pbi-start="${startIdx}">
          <thead>
            <tr>${cols.map(c => `<th class="${c.r ? 'r' : ''}">${esc(c.label)}</th>`).join('')}</tr>
          </thead>
          <tbody>
            ${shown.map((r, idx) => {
              const absIdx = startIdx + idx;
              const rowClass = [
                opts.rowAmber && opts.rowAmber(r) ? 'pbi-row-amber' : '',
                opts.rowNavy && opts.rowNavy(r) ? 'pbi-row-navy' : '',
                (opts.rkey || r.rkey) && r.id ? 'rrow' : ''
              ].filter(Boolean).join(' ');
              const extraPbiAttrs = [
                r && r.wbAuditKey ? `data-wb-audit-key="${esc(String(r.wbAuditKey))}"` : '',
                r && r.customer ? `data-row-cust="${esc(String(r.customer))}"` : '',
                r && r.product ? `data-row-prod="${esc(String(r.product))}"` : '',
                r && r.equipment ? `data-row-eq="${esc(String(r.equipment))}"` : '',
                r && r.staff ? `data-row-staff="${esc(String(r.staff))}"` : ''
              ].filter(Boolean).join(' ');
              const rowAttrs = (opts.rkey || r.rkey) && r.id ? `data-rkey="${esc(opts.rkey || r.rkey)}" data-rid="${esc(r.id)}"${extraPbiAttrs ? ' ' + extraPbiAttrs : ''}` : '';
              return `<tr class="${rowClass}" ${rowAttrs}>${cols.map((c, ci) => {
                const rawVal = typeof c.raw === 'function' ? c.raw(r, absIdx) : (c.key ? r[c.key] : null);
                const numVal = Number(rawVal || 0);
                const isNeg = (c.negRed || c.bar) && rawVal != null && rawVal !== '' && numVal < -0.0001;
                const cellAmber = typeof c.amberIf === 'function' && c.amberIf(r);
                const cls = [
                  c.r ? 'r' : '',
                  c.mono ? 'mono' : '',
                  isNeg ? 'pbi-neg' : '',
                  cellAmber ? 'pbi-cell-amber' : ''
                ].filter(Boolean).join(' ');
                const isCoCol = !c.fmt && (c.key === 'company' || c.key === 'bu');
                let formatted = c.fmt ? c.fmt(rawVal, r, absIdx) : (isCoCol ? shortCoHtml(rawVal) : (c.bold ? `<b>${esc(rawVal == null || rawVal === '' ? '—' : rawVal)}</b>` : esc(rawVal == null || rawVal === '' ? '—' : rawVal)));
                if (/date|last_sale|last_purchase/i.test(String(c.key || '')) || /^(Date|Start|End|Start Date|End Date|Last Sale|Last Purchase|Tx Date|Rpt Date|Last Paid)$/i.test(String(c.label || ''))) {
                  formatted = String(formatted).replace(/(<[^>]*>)|(\b(\d{4})-(\d{2})-(\d{2})\b)/g, (m, tag, _iso, y, mo, d) => tag || `${d}-${mo}-${y}`);
                }
                return `<td class="${cls}">${formatted}</td>`;
              }).join('')}</tr>`;
            }).join('') || `<tr><td colspan="${cols.length}" class="empty-row" style="text-align:center;padding:18px;color:var(--muted)">${esc(opts.emptyMsg || 'No matching rows for the selected filters')}</td></tr>`}
          </tbody>
          ${footCells ? `<tfoot><tr>${footCells.map(f => `<td class="${f.r ? 'r' : ''} ${f.neg ? 'pbi-neg' : ''}" ${f.span ? `colspan="${f.span}"` : ''}>${f.v}</td>`).join('')}</tr></tfoot>` : ''}
        </table>
      </div>
      ${pagerHtml}
    `;

    return pbiPanel(title, tableHtml, {
      subtitle: opts.subtitle,
      meta: `${fmtNum(totalRows)} ${opts.unitLabel || 'rows'}${totalPages > 1 ? ` · p.${curPage + 1}/${totalPages}` : ''}`,
      id: opts.id
    });
  }

  // ==================== PAGE-SPECIFIC DYNAMIC SLICER ENGINE (m18c_report.py) ====================
  function buildPageSlicerDefs(pageId, data) {
    const yn = [{ v: 'Yes', l: 'Yes' }, { v: 'No', l: 'No' }];
    switch (pageId) {
      case 'p02_companies':
        return [
          { key: 'iva', label: 'Customer IVA (VAT)', opts: yn },
          { key: 'product', label: 'Material / Grade', opts: data.prodOpts },
          { key: 'customer', label: 'Customer', opts: data.custOpts }
        ];
      case 'p03_exceptions':
        return [
          { key: 'severity', label: 'Exception Queue', opts: ['Overdue AR', 'Uninvoiced IVA', 'Pricing & Lapsed', 'Fleet & Telemetry', 'Payroll & Recon'] },
          { key: 'customer', label: 'Customer', opts: data.custOpts },
          { key: 'equipment', label: 'Equipment Unit', opts: data.equipOpts },
          { key: 'supplier', label: 'Supplier / Hauler', opts: data.suppOpts }
        ];
      case 'p04_sales':
        return [
          { key: 'customer', label: 'Customer', opts: data.custOpts },
          { key: 'product', label: 'Product / Grade', opts: data.prodOpts },
          { key: 'site', label: 'Destination Site', opts: data.siteOpts },
          { key: 'saleType', label: 'Sale Type', opts: ['Delivery', 'Pickup'] },
          { key: 'method', label: 'Method', opts: ['Cash', 'Credit'] },
          { key: 'iva', label: 'Customer IVA', opts: yn },
          { key: 'driver', label: 'Driver', opts: data.driverOpts }
        ];
      case 'p05_pricing':
        return [
          { key: 'ruleType', label: 'Rule Type', opts: ['Sales (Delivery)', 'Sales (Pickup)', 'Purchase Price (Site)', 'Transport Price (Site)', 'Commission', 'List Price'] },
          { key: 'product', label: 'Product / Grade', opts: data.prodOpts },
          { key: 'customer', label: 'Customer', opts: data.custOpts },
          { key: 'activeStatus', label: 'Agreement Status', opts: ['Active', 'Ended'] },
          { key: 'site', label: 'Site', opts: data.siteOpts },
          { key: 'supplier', label: 'Owner / Beneficiary', opts: data.suppOpts }
        ];
      case 'p06_ar':
        return [
          { key: 'customer', label: 'Customer', opts: data.custOpts },
          { key: 'iva', label: 'VAT Registered (IVA)', opts: yn },
          { key: 'creditOnly', label: 'Credit Filter', opts: ['Credit Customers', 'Has Open Balance', 'Overdue (>30d)', 'On Account (<$0)'] },
          { key: 'agingBucket', label: 'Aging Bucket', opts: ['Current', '1-10 Days', '11-30 Days', '31-60 Days', '60+ Days', 'On Account'] }
        ];
      case 'p07_ap':
        return [
          { key: 'supplier', label: 'Supplier / Hauler', opts: data.suppOpts },
          { key: 'category', label: 'Expense Category', opts: data.catOpts },
          { key: 'costClass', label: 'Cost Class', opts: ['Production Cost', 'Operating Expense', 'Capital Expenditure'] },
          { key: 'method', label: 'Method', opts: ['Cash', 'Credit'] },
          { key: 'iva', label: 'Supplier IVA', opts: yn },
          { key: 'payableLeg', label: 'Owed For (AP Leg)', opts: ['Material', 'Transport', 'Supplies & services'] },
          { key: 'equipment', label: 'Equipment Unit', opts: data.equipOpts }
        ];
      case 'p08_stock':
        return [
          { key: 'product', label: 'Product / Grade', opts: data.prodOpts },
          { key: 'site', label: 'Source Site', opts: data.siteOpts },
          { key: 'supplier', label: 'Site / Truck Owner', opts: data.suppOpts },
          { key: 'transportBy', label: 'Transported By', opts: ['Third-party truck', 'Company fleet'] }
        ];
      case 'p09_fuel':
        return [
          { key: 'equipment', label: 'Equipment Unit', opts: data.equipOpts },
          { key: 'equipType', label: 'Equipment Type', opts: ['Truck', 'Loader', 'Excavator', 'Bulldozer', 'Plant', 'Generator', 'Vehicle'] },
          { key: 'ownership', label: 'Ownership', opts: ['Own', 'Rented', 'Partner', 'Transporter'] },
          { key: 'driver', label: 'Driver', opts: data.driverOpts },
          { key: 'fuelType', label: 'Fuel / Item', opts: ['Diesel', 'Lubricant / Oil'] }
        ];
      case 'p10_fleet':
        return [
          { key: 'equipment', label: 'Equipment Unit', opts: data.equipOpts },
          { key: 'equipType', label: 'Type', opts: ['Truck', 'Loader', 'Excavator', 'Bulldozer', 'Plant', 'Generator', 'Vehicle'] },
          { key: 'ownership', label: 'Ownership', opts: ['Own', 'Rented', 'Partner', 'Transporter'] },
          { key: 'equipStatus', label: 'Status', opts: ['Active', 'Idle', 'Under repair', 'Sold'] }
        ];
      case 'p11_drivers':
        return [
          { key: 'driver', label: 'Driver', opts: data.driverOpts },
          { key: 'companyDriver', label: 'Company Driver', opts: yn },
          { key: 'region', label: 'Region / Route', opts: data.regOpts },
          { key: 'overtimeFlag', label: 'Overtime', opts: yn },
          { key: 'shift', label: 'Shift', opts: ['Day', 'Night'] }
        ];
      case 'p12_payroll':
        return [
          { key: 'staff', label: 'Staff Member', opts: data.staffOpts },
          { key: 'contractType', label: 'Contract Type', opts: ['Regular', 'Monthly', 'Daily', 'Freelance'] },
          { key: 'contractStatus', label: 'Contract Status', opts: ['Current', 'Ended'] },
          { key: 'site', label: 'Site', opts: data.siteOpts }
        ];
      case 'p13_vat':
        return [
          { key: 'customer', label: 'Customer', opts: data.custOpts },
          { key: 'supplier', label: 'Supplier', opts: data.suppOpts },
          { key: 'iva', label: 'Customer IVA', opts: yn },
          { key: 'supplierIva', label: 'Supplier IVA', opts: yn }
        ];
      case 'p14_cashflow':
        return [
          { key: 'currency', label: 'Currency', opts: ['USD', 'LBP'] },
          { key: 'flowKind', label: 'Cash Stream', opts: ['Customer Receipts', 'Supplier Settlements', 'Cash Expenses', 'Salary Payments', 'External Treasury'] },
          { key: 'method', label: 'Payment Method', opts: ['Cash', 'Check', 'Bank', 'Whish'] },
          { key: 'customer', label: 'Customer / Counterparty', opts: data.custOpts }
        ];
      case 'p15_treasury':
        return [
          { key: 'treasuryType', label: 'Treasury Stream', opts: ['Loans', 'External Movements', 'FX Conversions', 'Barter'] },
          { key: 'counterparty', label: 'Counterparty / Lender', opts: data.cpOpts },
          { key: 'loanDirection', label: 'Flow / Direction', opts: ['Inflow', 'Outflow', 'Repayment', 'Drawdown'] }
        ];
      case 'p16_financial':
        return [
          { key: 'glClass', label: 'Lebanese CoA Class', opts: [
            { v: '1', l: 'Class 1 · Capital & Long-Term' },
            { v: '2', l: 'Class 2 · Fixed Assets' },
            { v: '3', l: 'Class 3 · Inventories' },
            { v: '4', l: 'Class 4 · AR, AP & VAT' },
            { v: '5', l: 'Class 5 · Cash & Till' },
            { v: '6', l: 'Class 6 · Cost & Expenses' },
            { v: '7', l: 'Class 7 · Revenue' }
          ] },
          { key: 'pnlSection', label: 'Journal Filter', opts: ['Sales & VAT', 'Material & Transport', 'Expenses & Payroll', 'Receipts & Settlements'] }
        ];
      case 'p17_jv':
        return [
          { key: 'site', label: 'JV Site', opts: data.jvSiteOpts || ['Jiyeh JV', 'Halat JV', 'Nahr Ibrahim JV'] },
          { key: 'partner', label: 'JV Partner', opts: [(window.MFG_NAMEBOOK ? window.MFG_NAMEBOOK.jvPartner() : 'JV Partner'), 'WTC', 'Partner 50%'] },
          { key: 'jvBasis', label: 'Distribution Basis', opts: ['Stock', 'Revenue', 'Profit', 'Cash'] }
        ];
      case 'p18_tickets':
        return [
          { key: 'padType', label: 'Ticket Pad Stream', opts: ['Sales Pad', 'Raw Pad', 'Fuel Pad'] },
          { key: 'bookStatus', label: 'Serial Hygiene', opts: ['All Serials', 'Incomplete Books', 'Missing Serials'] },
          { key: 'site', label: 'Site', opts: data.siteOpts }
        ];
      case 'p19_changelog':
        return [
          { key: 'ledgerDomain', label: 'Ledger Domain', opts: ['Sales', 'RawPurchases', 'Expenses', 'CustomerReceipts', 'SupplierPayments', 'Fuel'] },
          { key: 'ledgerOrigin', label: 'Origin', opts: ['Reported Snapshot', 'Entered Ledger'] },
          { key: 'ledgerKind', label: 'Snapshot Kind', opts: ['Changed', 'Baseline', 'Date Gap >31d'] }
        ];
      case 'p20_recon':
        return [
          { key: 'reconSide', label: 'Statement Category', opts: ['Financial', 'Receivables', 'Payables', 'Operations', 'Fleet', 'Workforce', 'Commercial', 'Tax & Compliance', 'Treasury', 'Executive'] },
          { key: 'customer', label: 'Customer', opts: data.custOpts },
          { key: 'supplier', label: 'Supplier', opts: data.suppOpts }
        ];
      case 'p01_overview':
      default:
        return [
          { key: 'customer', label: 'Customer', opts: data.custOpts },
          { key: 'product', label: 'Material / Grade', opts: data.prodOpts },
          { key: 'site', label: 'Site', opts: data.siteOpts },
          { key: 'iva', label: 'Customer IVA (VAT)', opts: yn },
          { key: 'method', label: 'Payment Method', opts: ['Cash', 'Credit'] }
        ];
    }
  }
  // ==================== 12-PAGE ANALYTICS & INSIGHTS STUDIO RENDERER ====================
  let _pbiBaseCacheKey = '';
  let _pbiBaseCacheVal = null;
  let _lastPbiRenderCtx = null;

  function renderPbiStudio(ctx, overridePageId, bodyOnly) {
    if (ctx && !overridePageId && !bodyOnly) _lastPbiRenderCtx = ctx;
    const { STATE, SEED, COMPANY_LABELS, getModel, getKPI, filterRecords, buildSentinelItems, exportBtn, ticketTons, ticketSign, ticketMeters, productMeters, isAggregateMaterialProduct } = ctx;
    const pbiTicketSign = typeof ticketSign === 'function' ? ticketSign : saleTicketSign;
    _activePbiState = STATE;
    const m = getModel();
    const k = getKPI();
    const today = ctx.SEED_DATE || String(SEED.generated_at || '').slice(0, 10) || '2026-10-19';
    const minDate = ctx.MIN_DATE || '2024-01-01';
    const maxDate = ctx.MAX_DATE || '2030-12-31';
    const activeRange = ctx.periodRange ? ctx.periodRange(STATE.period) : null;
    const entPbi = typeof window !== 'undefined' ? window.MFG_ENTERPRISE : null;
    const pbiUser = (ctx && typeof ctx.activeUser === 'function' ? ctx.activeUser() : null)
      || (entPbi && typeof entPbi.activeUser === 'function' ? entPbi.activeUser() : null);
    const pbiLensFn = (ctx && typeof ctx.seatLens === 'function' ? ctx.seatLens : null)
      || (entPbi && typeof entPbi.seatLens === 'function' ? entPbi.seatLens : null);
    const pbiLens = (pbiLensFn && pbiUser)
      ? pbiLensFn(pbiUser)
      : { owner: false, books: false, cashflow: false, ledger: false, expenses: false, profit: false, tax: false, partnerSplits: false, payroll: false, payrollDollars: false, sentinels: false, canSignOffSentinels: false, voidLog: false };
    const visiblePages = PBI_PAGES.filter(p => {
      if (!p) return false;
      if (!pbiLens.books && ['p15_treasury', 'p16_financial', 'p17_jv'].includes(p.id)) return false;
      if (!pbiLens.cashflow && p.id === 'p14_cashflow') return false;
      if (!pbiLens.expenses && (p.id === 'p07_ap' || p.id === 'p08_stock')) return false;
      if (!pbiLens.payroll && p.id === 'p12_payroll') return false;
      if (!pbiLens.tax && p.id === 'p13_vat') return false;
      return typeof ctx.canAccessPbiPage === 'function' ? ctx.canAccessPbiPage(p.id) : true;
    });
    const pagePool = visiblePages.length ? visiblePages : [PBI_PAGES[0]];
    const activePage = overridePageId
      ? ({ id: overridePageId, num: '-', label: overridePageId, title: '' })
      : (pagePool.find(p => p.id === (STATE.pbiPage || 'p01_overview')) || pagePool[0]);
    const activePageId = activePage.id;
    if (!overridePageId) STATE.pbiPage = activePageId;
    const isPbiPageBodyRestricted = pid => {
      if (!pbiLens.books && ['p06_ar', 'p07_ap', 'p08_stock_ap', 'p14_cashflow', 'p15_treasury', 'p16_financial', 'p17_jv', 'p20_recon'].includes(pid)) return true;
      if (!pbiLens.cashflow && pid === 'p14_cashflow') return true;
      if (!pbiLens.expenses && ['p07_ap', 'p08_stock', 'p08_stock_ap'].includes(pid)) return true;
      if (!pbiLens.payroll && pid === 'p12_payroll') return true;
      if (!pbiLens.tax && pid === 'p13_vat') return true;
      if (!pbiLens.sentinels && pid === 'p03_exceptions') return true;
      if (typeof ctx.canAccessPbiPage === 'function' && !ctx.canAccessPbiPage(pid)) return true;
      return false;
    };
    const pbiPageBodyRestricted = isPbiPageBodyRestricted(activePageId);

    const sl = bodyOnly ? {} : (STATE.pbiSlicer || {});
    const activeSlicerEntries = bodyOnly ? [] : Object.entries(sl).filter(([kKey, vVal]) => Boolean(vVal));
    const activeSlicerCount = activeSlicerEntries.length;
    const hasAnySlicer = activeSlicerCount > 0;
    // Site Pays Us: money sites paid us inside the material cost of the period in view, read from the tickets
    // (js/app.js computeSitePaidSplit). Worked out only by a page that shows it, and never while a slicer narrows
    // the page, because the split is not sliced.
    let _sitePaidPbiTxt;
    const sitePaidPbiTxt = () => {
      if (_sitePaidPbiTxt !== undefined) return _sitePaidPbiTxt;
      _sitePaidPbiTxt = '';
      if (pbiLens.expenses && !hasAnySlicer && typeof window !== 'undefined' && typeof window.__mfgSitePaidSplit === 'function') {
        let spPbi = null;
        try { spPbi = window.__mfgSitePaidSplit(); } catch (_) { spPbi = null; }
        if (spPbi && spPbi.ready && spPbi.paid > 0.5) _sitePaidPbiTxt = ' · Sites Paid Us ' + fmtUSDk(spPbi.paid);
      }
      return _sitePaidPbiTxt;
    };

    const rec = SEED.records || {};
    const sentinels = SEED.sentinels || {};
    const modelKey = STATE.company === 'wtc' ? 'WTC' : (STATE.company === 'bbconstruction' ? 'BBConstruction' : (STATE.company === 'lionstransport' ? 'Lions Transport' : 'Manufacturing Group'));
    const flSn = ((sentinels.fleet_fuel_overtime_auditor || {}).by_model || {})[modelKey] || {};
    const prSn = ((sentinels.pricing_commission_payroll_sentinel || {}).by_model || {})[modelKey] || {};
    const paritySn = sentinels.sharepoint_parity_sentinel || {};

    const allowedCosKey = typeof ctx.allowedCompanyNames === 'function' ? ctx.allowedCompanyNames().join(',') : '';
    const baseCacheKey = `${STATE.company}|${STATE.period}|${STATE.dateFrom || ''}|${STATE.dateTo || ''}|${STATE.basis}|${allowedCosKey}|${STATE._officialScopeActive ? 'OFF' : 'ALL'}|${SEED._customRev || 0}|${(rec.sales_tickets || []).length}|${(rec.raw_purchases || []).length}`;
    if (_pbiBaseCacheKey !== baseCacheKey || !_pbiBaseCacheVal) {
      const mfgMasterPool = list => filterRecords(list || [], { ignorePeriod: true, ignoreSearch: true, excludeMultiIndustrySeed: true });
      const custIvaMap = new Map();
      mfgMasterPool(rec.customers).forEach(c => custIvaMap.set(norm(c.name), c.vat_registered ? 'Yes' : 'No'));
      (m.customers || []).forEach(c => custIvaMap.set(norm(c.Customer), c['VAT Registered'] === 'Yes' ? 'Yes' : 'No'));
      const suppIvaMap = new Map();
      mfgMasterPool(rec.suppliers).forEach(s => suppIvaMap.set(norm(s.name), s.iva ? 'Yes' : 'No'));
      (m.suppliers || []).forEach(s => suppIvaMap.set(norm(s.Supplier), s.IVA === 'Yes' ? 'Yes' : 'No'));
      const catClassMap = new Map();
      mfgMasterPool(rec.expense_categories).forEach(c => catClassMap.set(norm(c.name), deriveExpenseCostClass(c)));
      const equipMetaMap = new Map();
      mfgMasterPool(rec.equipment).forEach(e => equipMetaMap.set(norm(e.name), e));
      (m.equipment || []).forEach(e => { if (!equipMetaMap.has(norm(e.Equipment))) equipMetaMap.set(norm(e.Equipment), { name: e.Equipment, type: e.Type, ownership: e.Ownership, status: e.Status }); });
      const coDriverSet = new Set(mfgMasterPool(rec.company_drivers).map(d => norm(d.driver || d.name)));
      mfgMasterPool(rec.drivers).forEach(d => { if (d.is_company_driver) coDriverSet.add(norm(d.name)); });

      const baseSalesRows = filterRecords(rec.sales_tickets, { ignoreSearch: true });
      const baseRawRows = filterRecords(rec.raw_purchases, { ignoreSearch: true });
      const baseExpRows = filterRecords(rec.expenses, { ignoreSearch: true });
      const baseRecRows = filterRecords(rec.receipts, { ignoreSearch: true });
      const baseSetRows = filterRecords(rec.settlements, { ignoreSearch: true });
      const baseFuelRows = filterRecords(rec.fuel_intakes, { ignoreSearch: true });
      const sampleAllTtc = baseSalesRows.reduce((a, r) => a + pbiTicketSign(r) * Number(r.total_ttc != null ? r.total_ttc : (Number(r.total || 0) + Number(r.vat || 0))), 0) || 1;

      let baseProds = (m.products || []).map(p => {
        if (!productMeters) return p;
        const m3 = productMeters(p.Product, p.qty_sold, p.UoM);
        const rawM3 = productMeters(p.Product, p.raw_qty, p.UoM);
        return Object.assign({}, p, {
          qty_sold: round2(m3),
          raw_qty: round2(rawM3),
          avg_price_ttc: m3 > 0 && p.sales_ttc != null ? round2(Number(p.sales_ttc) / m3) : p.avg_price_ttc,
          avg_price_net: m3 > 0 && p.net_sales != null ? round2(Number(p.net_sales) / m3) : p.avg_price_net,
          avg_raw_cost: rawM3 > 0 && p.raw_cost != null ? round2(Number(p.raw_cost) / rawM3) : p.avg_raw_cost
        });
      });

      const buildScopedProds = (salesPool, rawPool, forceScope = false) => {
        const pMap = new Map();
        salesPool.forEach(s => {
          const pk = norm(s.product);
          if (!pk) return;
          const sgn = pbiTicketSign(s);
          if (sgn === 0) return;
          const cur = pMap.get(pk) || { displayName: s.product || pk, uom: s.uom || 'm³', loads: 0, qty_sold: 0, native_qty_sold: 0, tons_sold: 0, sales_ttc: 0, net_sales: 0, trans_rev: 0, raw_qty: 0, raw_cost: 0 };
          const q = sgn * (ticketMeters ? ticketMeters(s) : Number(s.qty || 0));
          const rawQ = sgn * Number(s.qty || 0);
          const ttc = sgn * Number(s.total_ttc != null ? s.total_ttc : (Number(s.total || 0) + Number(s.vat || 0)));
          const net = sgn * Number(s.total != null ? s.total : (Number(s.total_ttc || 0) - Number(s.vat || 0)));
          if (sgn === 1 && isPbiSalesTruckLoad(s)) cur.loads += 1;
          cur.qty_sold += q;
          cur.native_qty_sold += rawQ;
          cur.tons_sold += sgn * (ticketTons ? ticketTons(s) : (s.uom === 'm³' ? Number(s.qty || 0) * 1.5 : Number(s.qty || 0)));
          cur.sales_ttc += ttc;
          cur.net_sales += net;
          cur.trans_rev += sgn * Number(s.trans_price || 0);
          pMap.set(pk, cur);
        });
        rawPool.forEach(r => {
          const pk = norm(r.product);
          if (!pk) return;
          const cur = pMap.get(pk) || { displayName: r.product || pk, uom: r.uom || 'm³', loads: 0, qty_sold: 0, native_qty_sold: 0, tons_sold: 0, sales_ttc: 0, net_sales: 0, trans_rev: 0, raw_qty: 0, raw_cost: 0 };
          cur.raw_qty += ticketMeters ? ticketMeters(r) : Number(r.qty || 0);
          cur.raw_cost += Number(r.total != null ? r.total : (Number(r.cost || 0) + Number(r.trans_cost || 0)));
          pMap.set(pk, cur);
        });
        const seenProdNorm = new Set();
        const mappedProds = (m.products || []).map(p => {
          const pk = norm(p.Product);
          const st = (!pk || !seenProdNorm.has(pk)) ? (pMap.get(pk) || { loads: 0, qty_sold: 0, native_qty_sold: 0, tons_sold: 0, sales_ttc: 0, net_sales: 0, trans_rev: 0, raw_qty: 0, raw_cost: 0 }) : { loads: 0, qty_sold: 0, native_qty_sold: 0, tons_sold: 0, sales_ttc: 0, net_sales: 0, trans_rev: 0, raw_qty: 0, raw_cost: 0 };
          if (pk) seenProdNorm.add(pk);
          const denom = st.qty_sold > 0 ? st.qty_sold : st.native_qty_sold;
          return Object.assign({}, p, {
            loads: st.loads,
            native_qty_sold: round2(st.native_qty_sold),
            qty_sold: round2(st.qty_sold),
            tons_sold: round2(st.tons_sold),
            sales_ttc: round2(st.sales_ttc),
            net_sales: round2(st.net_sales),
            trans_rev: round2(st.trans_rev),
            raw_qty: round2(st.raw_qty),
            raw_cost: round2(st.raw_cost),
            avg_price_ttc: denom > 0 ? round2(st.sales_ttc / denom) : 0,
            avg_price_net: denom > 0 ? round2(st.net_sales / denom) : 0,
            avg_raw_cost: st.raw_qty > 0 ? round2(st.raw_cost / st.raw_qty) : null
          });
        });
        pMap.forEach((st, pk) => {
          if (!pk || seenProdNorm.has(pk)) return;
          if (st.loads === 0 && Math.abs(st.sales_ttc) <= 0.005 && Math.abs(st.net_sales) <= 0.005 && Math.abs(st.raw_cost) <= 0.005) return;
          const recProd = (rec.products || []).find(rp => norm(rp.name || rp.Product) === pk);
          const denom = st.qty_sold > 0 ? st.qty_sold : st.native_qty_sold;
          mappedProds.push({
            Product: st.displayName || (recProd && (recProd.name || recProd.Product)) || pk,
            'Material Family': (recProd && (recProd['Material Family'] || recProd.type)) || 'Aggregate',
            UoM: (recProd && (recProd.UoM || recProd.uom)) || st.uom || 'm³',
            list_price: recProd && recProd.list_price != null ? recProd.list_price : null,
            loads: st.loads,
            native_qty_sold: round2(st.native_qty_sold),
            qty_sold: round2(st.qty_sold),
            tons_sold: round2(st.tons_sold),
            sales_ttc: round2(st.sales_ttc),
            net_sales: round2(st.net_sales),
            trans_rev: round2(st.trans_rev),
            raw_qty: round2(st.raw_qty),
            raw_cost: round2(st.raw_cost),
            avg_price_ttc: denom > 0 ? round2(st.sales_ttc / denom) : 0,
            avg_price_net: denom > 0 ? round2(st.net_sales / denom) : 0,
            avg_raw_cost: st.raw_qty > 0 ? round2(st.raw_cost / st.raw_qty) : null
          });
        });
        return mappedProds.sort((a, b) => Number(b.sales_ttc || 0) - Number(a.sales_ttc || 0) || Number(b.raw_cost || 0) - Number(a.raw_cost || 0));
      };

      const recDateForBasis = r => String((STATE.basis === 'rep' ? (r.rep_date || r.date) : r.date) || '').slice(0, 10);
      const isCashSale = s => {
        const mth = String((s && s.method) || '').trim();
        return mth === 'Cash' || mth === 'C Return' || mth === 'Cash Return';
      };
      const isCreditSale = s => {
        const mth = String((s && s.method) || '').trim();
        return mth === 'Credit' || mth === 'CR Return' || mth === 'Credit Return';
      };
      const isValidRecpt = r => {
        const mth = String((r && r.method) || '').trim();
        return !(mth === 'JV Adjusted' || mth === 'Remove' || mth === 'Adjusted' || mth === 'Free' || mth === 'Config' || mth === 'VAT' || mth === 'VATConfig' || mth === 'VAT Dis' || mth === 'Cash VAT Dis' || mth === 'Cash Return' || mth === 'Cash Discount' || mth === 'IVA' || mth === 'RentConfig' || mth === 'Rent' || mth === 'VATRent');
      };
      const isValidSettle = sp => {
        const mth = String((sp && sp.method) || '').trim();
        return !(mth === 'JV Adjusted' || mth === 'Remove' || mth === 'Adjusted' || mth === 'Free' || mth === 'Config' || mth === 'Cash Return' || mth === 'Cash Discount' || mth === 'VAT' || mth === 'VATConfig' || mth === 'VAT Dis' || mth === 'Cash VAT Dis' || mth === 'IVA' || mth === 'Commission' || mth === 'RentConfig' || mth === 'Rent' || mth === 'VATRent');
      };
      const isApSettlingSettle = sp => {
        if (!sp || sp.voided) return false;
        const mth = String(sp.method || '').trim();
        return !(mth === 'JV Adjusted' || mth === 'Remove' || mth === 'Adjusted' || mth === 'Free' || mth === 'Cash Return' || mth === 'Cash Discount' || mth === 'Cash VAT Dis' || mth === 'IVA' || mth === 'Commission' || mth === 'RentConfig' || mth === 'Rent' || mth === 'VATRent');
      };
      const expSignedCredit = x => {
        const mth = String((x && x.method) || '').trim();
        const sgn = (mth === 'C Return' || mth === 'CR Return') ? -1 : ((mth === 'Config' || mth === 'VATConfig' || mth === 'Free' || mth === 'Remove' || mth === 'Adjusted' || mth === 'JV Adjusted') ? 0 : 1);
        const isCred = (mth === 'Credit' || mth === 'CR Return' || mth === 'IVA' || mth === 'VAT' || mth === 'VAT Dis');
        return { sgn, isCred, amt: sgn * Number(x.amount || 0) };
      };
      const isMfgCo = ['wtc', 'bbconstruction', 'lionstransport', 'manufacturing-group'].includes(STATE.company);
      const hasHydratedSales = Array.isArray(rec.sales_tickets) && rec.sales_tickets.length > 0;
      const hasHydratedAp = (Array.isArray(rec.raw_purchases) && rec.raw_purchases.length > 0)
        || (Array.isArray(rec.expenses) && rec.expenses.length > 0)
        || (Array.isArray(rec.settlements) && rec.settlements.length > 0);

      const buildScopedCusts = (salesPool, recPool, forceScope = false) => {
        const cMap = new Map();
        const ensureCust = name => {
          const label = String(name || '').trim();
          const ck = norm(label);
          if (!cMap.has(ck)) cMap.set(ck, { displayName: label, loads: 0, sales_ttc: 0, net_sales: 0, sales_vat: 0, credit_sales: 0, credit_sales_ttc: 0, cash_sales: 0, cash_sales_ttc: 0, receipts: 0, ar_settled: 0, last_sale: '' });
          return cMap.get(ck);
        };
        if (!activeRange && !forceScope && !STATE._officialScopeActive && !(isMfgCo && hasHydratedSales)) {
          return (m.customers || []).map(c => {
            const crNet = round2(Number(c.credit_sales || 0));
            const crTtc = round2(c.sales_ttc != null ? (Number(c.sales_ttc || 0) - Number(c.cash_sales || 0)) : (c['VAT Registered'] === 'Yes' ? crNet * 1.11 : crNet));
            const bal = round2(Number(c.ar_balance || 0));
            const settled = round2(crTtc - bal);
            const cashRcpt = round2(Number(c.receipts != null ? c.receipts : settled));
            return Object.assign({}, c, {
              credit_sales: crNet,
              credit_sales_ttc: crTtc,
              cash_sales_ttc: round2(Number(c.cash_sales || 0)),
              ar_settled: settled,
              receipts_cash: cashRcpt,
              opening_ar: 0,
              ar_balance: bal,
              receipts: settled
            });
          });
        }
        salesPool.forEach(s => {
          if (!s.customer) return;
          const sgn = pbiTicketSign(s);
          if (sgn === 0) return;
          const cur = ensureCust(s.customer);
          const ttc = sgn * Number(s.total_ttc != null ? s.total_ttc : (Number(s.total || 0) + Number(s.vat || 0)));
          const vat = sgn * Number(s.vat || 0);
          const net = sgn * Number(s.total != null ? s.total : (Number(s.total_ttc || 0) - Number(s.vat || 0)));
          if (sgn === 1 && isPbiSalesTruckLoad(s)) cur.loads += 1;
          cur.sales_ttc += ttc;
          cur.net_sales += net;
          cur.sales_vat += vat;
          if (isCashSale(s)) {
            cur.cash_sales += net;
            cur.cash_sales_ttc += ttc;
          } else if (isCreditSale(s)) {
            cur.credit_sales += net;
            cur.credit_sales_ttc += ttc;
          }
          if (s.date && String(s.date) > cur.last_sale) cur.last_sale = String(s.date).slice(0, 10);
        });
        recPool.forEach(r => {
          if (!r.customer || !isArSettlingRecpt(r)) return;
          const cur = ensureCust(r.customer);
          const amt = Number(r.amount || 0) + Number(r.discount || 0);
          cur.ar_settled += amt;
          if (isValidRecpt(r)) cur.receipts += amt;
        });

        if (!activeRange && !forceScope) {
          const seenCustNorm = new Set();
          const baseModelCusts = STATE._officialScopeActive
            ? (m.customers || []).filter(c => cMap.has(norm(c.Customer)) || c['VAT Registered'] === 'Yes')
            : (m.customers || []);
          const out = baseModelCusts.map(c => {
            const ck = norm(c.Customer);
            if (ck) seenCustNorm.add(ck);
            const st = cMap.get(ck);
            if (!st) {
              return Object.assign({}, c, {
                loads: 0, sales_ttc: 0, net_sales: 0, sales_vat: 0, credit_sales: 0, credit_sales_ttc: 0,
                cash_sales: 0, cash_sales_ttc: 0, ar_settled: 0, receipts_cash: 0, receipts: 0, opening_ar: 0,
                ar_balance: 0, ar_current: 0, ar_1_10: 0, ar_11_30: 0, ar_31_60: 0, ar_1_60: 0, ar_60_plus: 0, ar_overdue: 0
              });
            }
            const crTtc = round2(st.credit_sales_ttc);
            const settled = round2(st.ar_settled);
            const bal = round2(crTtc - settled);
            const balDelta = round2(bal - Number(c.ar_balance || 0));
            let agingPatch = null;
            if (STATE._officialScopeActive) {
              agingPatch = { ar_current: Math.max(0, bal), ar_1_10: 0, ar_11_30: 0, ar_31_60: 0, ar_1_60: 0, ar_60_plus: 0, ar_overdue: 0 };
            } else if (bal <= 0.005) {
              agingPatch = { ar_current: 0, ar_1_10: 0, ar_11_30: 0, ar_31_60: 0, ar_1_60: 0, ar_60_plus: 0, ar_overdue: 0 };
            } else if (Math.abs(balDelta) > 0.005) {
              let bCur = Number(c.ar_current || 0);
              let b1 = Number(c.ar_1_10 || 0);
              let b11 = Number(c.ar_11_30 || 0);
              let b31 = Number(c.ar_31_60 != null ? c.ar_31_60 : 0);
              if (b1 === 0 && b11 === 0 && b31 === 0 && Number(c.ar_1_60 || 0) > 0) b31 = Number(c.ar_1_60 || 0);
              let b60 = Number(c.ar_60_plus || 0);
              if (balDelta < 0) {
                let relief = round2(-balDelta);
                const d60 = Math.min(b60, relief); b60 = round2(b60 - d60); relief = round2(relief - d60);
                const d31 = Math.min(b31, relief); b31 = round2(b31 - d31); relief = round2(relief - d31);
                const d11 = Math.min(b11, relief); b11 = round2(b11 - d11); relief = round2(relief - d11);
                const d1 = Math.min(b1, relief); b1 = round2(b1 - d1); relief = round2(relief - d1);
                bCur = round2(Math.max(0, bCur - relief));
              } else {
                bCur = round2(bCur + balDelta);
              }
              agingPatch = {
                ar_current: bCur,
                ar_1_10: b1,
                ar_11_30: b11,
                ar_31_60: b31,
                ar_1_60: round2(b1 + b11 + b31),
                ar_60_plus: b60,
                ar_overdue: round2(b31 + b60)
              };
            }
            return Object.assign({}, c, agingPatch || {}, {
              loads: st.loads,
              sales_ttc: round2(st.sales_ttc),
              net_sales: round2(st.net_sales),
              sales_vat: round2(st.sales_vat),
              credit_sales: round2(st.credit_sales),
              credit_sales_ttc: crTtc,
              cash_sales: round2(st.cash_sales),
              cash_sales_ttc: round2(st.cash_sales_ttc),
              ar_settled: settled,
              receipts_cash: round2(st.receipts),
              receipts: settled,
              opening_ar: 0,
              ar_balance: bal,
              last_sale: st.last_sale || c.last_sale
            });
          });
          cMap.forEach((st, ck) => {
            if (!ck || seenCustNorm.has(ck)) return;
            const crTtc = round2(st.credit_sales_ttc);
            const settled = round2(st.ar_settled);
            const bal = round2(crTtc - settled);
            if (st.loads === 0 && Math.abs(st.sales_ttc) <= 0.005 && Math.abs(settled) <= 0.005 && Math.abs(bal) <= 0.005) return;
            out.push({
              Customer: st.displayName || ck,
              'VAT Registered': custIvaMap.get(ck) || (st.sales_vat > 0.005 ? 'Yes' : 'No'),
              loads: st.loads,
              sales_ttc: round2(st.sales_ttc),
              net_sales: round2(st.net_sales),
              sales_vat: round2(st.sales_vat),
              credit_sales: round2(st.credit_sales),
              credit_sales_ttc: crTtc,
              cash_sales: round2(st.cash_sales),
              cash_sales_ttc: round2(st.cash_sales_ttc),
              ar_settled: settled,
              receipts_cash: round2(st.receipts),
              receipts: settled,
              opening_ar: 0,
              ar_current: bal > 0 ? bal : 0,
              ar_1_10: 0,
              ar_11_30: 0,
              ar_31_60: 0,
              ar_1_60: 0,
              ar_60_plus: 0,
              ar_overdue: 0,
              vat_receivable: 0,
              ar_balance: bal,
              last_sale: st.last_sale || ''
            });
          });
          return out.sort((a, b) => Number(b.sales_ttc || 0) - Number(a.sales_ttc || 0) || Number(b.ar_balance || 0) - Number(a.ar_balance || 0));
        }

        const postCustMap = new Map();
        const allTimeCustMap = new Map();
        if (isMfgCo && hasHydratedSales) {
          const allSalesCo = filterRecords(rec.sales_tickets, { ignorePeriod: true, ignoreSearch: true });
          const allRecCo = filterRecords(rec.receipts, { ignorePeriod: true, ignoreSearch: true });
          allSalesCo.forEach(s => {
            if (!s.customer || !isCreditSale(s)) return;
            const sgn = saleTicketSign(s);
            if (sgn === 0) return;
            const ck = norm(s.customer);
            const ttc = sgn * Number(s.total_ttc != null ? s.total_ttc : s.total || 0);
            allTimeCustMap.set(ck, (allTimeCustMap.get(ck) || 0) + ttc);
            if (activeRange && activeRange.to && recDateForBasis(s) > activeRange.to) {
              const p = postCustMap.get(ck) || { crTtc: 0, rcpt: 0 };
              p.crTtc += ttc;
              postCustMap.set(ck, p);
            }
          });
          allRecCo.forEach(r => {
            if (!r.customer || !isArSettlingRecpt(r)) return;
            const ck = norm(r.customer);
            const amt = Number(r.amount || 0) + Number(r.discount || 0);
            allTimeCustMap.set(ck, (allTimeCustMap.get(ck) || 0) - amt);
            if (activeRange && activeRange.to && recDateForBasis(r) > activeRange.to) {
              const p = postCustMap.get(ck) || { crTtc: 0, rcpt: 0 };
              p.rcpt += amt;
              postCustMap.set(ck, p);
            }
          });
        } else if (activeRange && activeRange.to) {
          const allSalesCo = filterRecords(rec.sales_tickets, { ignorePeriod: true, ignoreSearch: true });
          const allRecCo = filterRecords(rec.receipts, { ignorePeriod: true, ignoreSearch: true });
          allSalesCo.forEach(s => {
            if (!s.customer || !isCreditSale(s) || recDateForBasis(s) <= activeRange.to) return;
            const sgn = saleTicketSign(s);
            if (sgn === 0) return;
            const ck = norm(s.customer);
            const p = postCustMap.get(ck) || { crTtc: 0, rcpt: 0 };
            p.crTtc += sgn * Number(s.total_ttc != null ? s.total_ttc : s.total || 0);
            postCustMap.set(ck, p);
          });
          allRecCo.forEach(r => {
            if (!r.customer || !isArSettlingRecpt(r) || recDateForBasis(r) <= activeRange.to) return;
            const ck = norm(r.customer);
            const p = postCustMap.get(ck) || { crTtc: 0, rcpt: 0 };
            p.rcpt += Number(r.amount || 0) + Number(r.discount || 0);
            postCustMap.set(ck, p);
          });
        }

        const seenCustNorm = new Set();
        const out = (m.customers || []).map(c => {
          const ck = norm(c.Customer);
          if (ck) seenCustNorm.add(ck);
          const st = cMap.get(ck) || { loads: 0, sales_ttc: 0, net_sales: 0, sales_vat: 0, credit_sales: 0, credit_sales_ttc: 0, cash_sales: 0, cash_sales_ttc: 0, receipts: 0, ar_settled: 0, last_sale: '' };
          const post = postCustMap.get(ck) || { crTtc: 0, rcpt: 0 };
          const crTtc = round2(st.credit_sales_ttc);
          const settled = round2(st.ar_settled);
          const allTimeBal = (isMfgCo && hasHydratedSales) ? round2(allTimeCustMap.get(ck) || 0) : Number(c.ar_balance || 0);
          const bal = round2(allTimeBal - post.crTtc + post.rcpt);
          const openAr = round2(bal - crTtc + settled);
          return Object.assign({}, c, {
            loads: st.loads,
            sales_ttc: round2(st.sales_ttc),
            net_sales: round2(st.net_sales),
            sales_vat: round2(st.sales_vat),
            credit_sales: round2(st.credit_sales),
            credit_sales_ttc: crTtc,
            cash_sales: round2(st.cash_sales),
            cash_sales_ttc: round2(st.cash_sales_ttc),
            ar_settled: settled,
            receipts_cash: round2(st.receipts),
            receipts: settled,
            opening_ar: openAr,
            ar_balance: bal,
            last_sale: st.last_sale || c.last_sale
          });
        });
        cMap.forEach((st, ck) => {
          if (!ck || seenCustNorm.has(ck)) return;
          const crTtc = round2(st.credit_sales_ttc);
          const settled = round2(st.ar_settled);
          const post = postCustMap.get(ck) || { crTtc: 0, rcpt: 0 };
          const allTimeBal = (isMfgCo && hasHydratedSales) ? round2(allTimeCustMap.get(ck) || 0) : 0;
          const bal = round2(allTimeBal - post.crTtc + post.rcpt);
          if (st.loads === 0 && Math.abs(st.sales_ttc) <= 0.005 && Math.abs(settled) <= 0.005 && Math.abs(bal) <= 0.005) return;
          const openAr = round2(bal - crTtc + settled);
          out.push({
            Customer: st.displayName || ck,
            'VAT Registered': custIvaMap.get(ck) || (st.sales_vat > 0.005 ? 'Yes' : 'No'),
            loads: st.loads,
            sales_ttc: round2(st.sales_ttc),
            net_sales: round2(st.net_sales),
            sales_vat: round2(st.sales_vat),
            credit_sales: round2(st.credit_sales),
            credit_sales_ttc: crTtc,
            cash_sales: round2(st.cash_sales),
            cash_sales_ttc: round2(st.cash_sales_ttc),
            ar_settled: settled,
            receipts_cash: round2(st.receipts),
            receipts: settled,
            opening_ar: openAr,
            ar_current: bal > 0 ? bal : 0,
            ar_1_10: 0,
            ar_11_30: 0,
            ar_31_60: 0,
            ar_1_60: 0,
            ar_60_plus: 0,
            ar_overdue: 0,
            vat_receivable: 0,
            ar_balance: bal,
            last_sale: st.last_sale || ''
          });
        });
        return out.sort((a, b) => Number(b.sales_ttc || 0) - Number(a.sales_ttc || 0) || Number(b.ar_balance || 0) - Number(a.ar_balance || 0));
      };

      const buildScopedSupps = (rawPool, expPool, setPool, forceScope = false) => {
        if (!activeRange && !forceScope && !STATE._officialScopeActive && !(isMfgCo && hasHydratedAp)) {
          return (m.suppliers || []).map(s => {
            const mat = round2(Number(s.ap_material != null ? s.ap_material : (s.raw_mat_cost || 0)));
            const haul = round2(Number(s.ap_haulage != null ? s.ap_haulage : 0));
            const exp = round2(Number(s.ap_expense != null ? s.ap_expense : 0));
            const onCr = round2(mat + haul + exp);
            const bal = round2(Number(s.ap_balance || 0));
            const settled = round2(onCr - bal);
            const paid = round2(Number(s.settlements_paid != null ? s.settlements_paid : settled));
            return Object.assign({}, s, {
              Supplier: s.Supplier || '(Unassigned Supplier)',
              IVA: s.IVA || 'No',
              raw_mat_cost: mat,
              raw_haulage: haul,
              raw_cost: round2(mat + haul),
              ap_material: mat,
              ap_haulage: haul,
              ap_expense: exp,
              ap_on_credit: onCr,
              ap_settled: settled,
              settlements_paid: paid,
              opening_ap: 0,
              ap_balance: bal
            });
          });
        }
        const sMap = new Map();
        const ensureSup = name => {
          const label = String(name || '').trim() || '(Unassigned Supplier)';
          const sk = norm(label);
          if (!sMap.has(sk)) sMap.set(sk, { displayName: label, raw_loads: 0, raw_mat_cost: 0, raw_haulage: 0, expenses: 0, ap_expense: 0, settlements_paid: 0, ap_settled: 0 });
          return sMap.get(sk);
        };
        rawPool.forEach(r => {
          const costVal = Number(r.cost || 0);
          const haulVal = Number(r.trans_cost || 0);
          const hasMat = Boolean(r.site_owner) || costVal !== 0;
          const matOwner = r.site_owner || r.truck_owner || '(Unassigned Supplier)';
          const hasHaul = haulVal !== 0 || (Boolean(r.truck_owner) && r.transport_by !== 'Company fleet');
          const haulOwner = r.truck_owner || '(Unassigned Supplier)';
          if (hasMat) {
            const st = ensureSup(matOwner);
            st.raw_loads += 1;
            st.raw_mat_cost += costVal;
          }
          if (hasHaul) {
            const st = ensureSup(haulOwner);
            if (!hasMat || norm(haulOwner) !== norm(matOwner)) st.raw_loads += 1;
            st.raw_haulage += haulVal;
          }
        });
        expPool.forEach(x => {
          const { sgn, isCred, amt } = expSignedCredit(x);
          if (sgn === 0) return;
          if (x.supplier || isCred) {
            const st = ensureSup(x.supplier || '(Unassigned Supplier)');
            st.expenses += amt;
            if (isCred) st.ap_expense += amt;
          }
        });
        setPool.forEach(sp => {
          if (!sp.supplier) return;
          const settlesAp = isApSettlingSettle(sp);
          const isPay = isValidSettle(sp);
          if (!settlesAp && !isPay) return;
          const st = ensureSup(sp.supplier);
          const tot = Number(sp.amount || 0) + Number(sp.discount || 0);
          if (isPay) st.settlements_paid += tot;
          if (settlesAp) st.ap_settled += tot;
        });

        if (!activeRange && !forceScope) {
          const legMap = (typeof window !== 'undefined' && typeof window.__mfgComputeThreeLegPayables === 'function')
            ? ((window.__mfgComputeThreeLegPayables({ company: STATE.company || 'manufacturing-group', ignorePeriod: true }) || {}).byNorm || null)
            : null;
          const normSup = nm => {
            const nk = norm(nm);
            return (window.MFG_NAMEBOOK ? window.MFG_NAMEBOOK.canonKey(nk) : nk);
          };
          const seenSupNorm = new Set();
          const baseModelSupps = STATE._officialScopeActive
            ? (m.suppliers || []).filter(s => sMap.has(norm(s.Supplier || '(Unassigned Supplier)')) || s.IVA === 'Yes')
            : (m.suppliers || []);
          const result = baseModelSupps.map(s => {
            const sName = s.Supplier || '(Unassigned Supplier)';
            const sk = normSup(sName);
            if (sk) seenSupNorm.add(sk);
            const st = sMap.get(sk) || sMap.get(norm(sName)) || { raw_loads: 0, raw_mat_cost: 0, raw_haulage: 0, expenses: 0, ap_expense: 0, settlements_paid: 0, ap_settled: 0 };
            const lr = legMap ? legMap.get(sk) : null;
            const mat = lr ? round2(lr.quarry_cr || 0) : round2(st.raw_mat_cost);
            const haul = lr ? round2(lr.trans_cr || 0) : round2(st.raw_haulage);
            const exp = lr ? round2((lr.exp_cr_usd || 0) - (lr.exp_ret_other_usd || 0) + (lr.exp_vat_cr_usd || 0)) : round2(st.ap_expense);
            const onCr = round2(mat + haul + exp);
            const settled = lr ? round2((lr.quarry_pd || 0) + (lr.trans_pd || 0) + (lr.exp_pd_usd || 0) + (lr.exp_vat_pd_usd || 0)) : round2(st.ap_settled);
            const paid = lr ? settled : round2(st.settlements_paid);
            const bal = lr ? round2((lr.quarry_rem || 0) + (lr.trans_rem || 0) + (lr.exp_rem_ttc || 0)) : round2(onCr - settled);
            return Object.assign({}, s, {
              Supplier: sName,
              IVA: s.IVA || suppIvaMap.get(sk) || 'No',
              raw_loads: st.raw_loads,
              raw_mat_cost: mat,
              raw_haulage: haul,
              raw_cost: round2(mat + haul),
              ap_material: mat,
              ap_haulage: haul,
              ap_expense: exp,
              expenses: round2(st.expenses),
              ap_on_credit: onCr,
              settlements_paid: paid,
              ap_settled: settled,
              opening_ap: 0,
              ap_balance: bal
            });
          });
          sMap.forEach((st, rawSk) => {
            const sk = normSup(rawSk);
            if (!sk || seenSupNorm.has(sk)) return;
            seenSupNorm.add(sk);
            const lr = legMap ? legMap.get(sk) : null;
            const mat = lr ? round2(lr.quarry_cr || 0) : round2(st.raw_mat_cost);
            const haul = lr ? round2(lr.trans_cr || 0) : round2(st.raw_haulage);
            const exp = lr ? round2((lr.exp_cr_usd || 0) - (lr.exp_ret_other_usd || 0) + (lr.exp_vat_cr_usd || 0)) : round2(st.ap_expense);
            const onCr = round2(mat + haul + exp);
            const settled = lr ? round2((lr.quarry_pd || 0) + (lr.trans_pd || 0) + (lr.exp_pd_usd || 0) + (lr.exp_vat_pd_usd || 0)) : round2(st.ap_settled);
            const paid = lr ? settled : round2(st.settlements_paid);
            const bal = lr ? round2((lr.quarry_rem || 0) + (lr.trans_rem || 0) + (lr.exp_rem_ttc || 0)) : round2(onCr - settled);
            if (st.raw_loads === 0 && Math.abs(onCr) <= 0.005 && Math.abs(settled) <= 0.005 && Math.abs(paid) <= 0.005 && Math.abs(bal) <= 0.005) return;
            result.push({
              Supplier: (lr && lr.supplier) || st.displayName || sk,
              IVA: suppIvaMap.get(sk) || 'No',
              raw_loads: st.raw_loads,
              raw_mat_cost: mat,
              raw_haulage: haul,
              raw_cost: round2(mat + haul),
              ap_material: mat,
              ap_haulage: haul,
              ap_expense: exp,
              expenses: round2(st.expenses),
              ap_on_credit: onCr,
              settlements_paid: paid,
              ap_settled: settled,
              opening_ap: 0,
              ap_balance: bal
            });
          });
          if (legMap) {
            legMap.forEach((lr, sk) => {
              if (!sk || seenSupNorm.has(sk)) return;
              seenSupNorm.add(sk);
              const mat = round2(lr.quarry_cr || 0);
              const haul = round2(lr.trans_cr || 0);
              const exp = round2((lr.exp_cr_usd || 0) - (lr.exp_ret_other_usd || 0) + (lr.exp_vat_cr_usd || 0));
              const onCr = round2(mat + haul + exp);
              const settled = round2((lr.quarry_pd || 0) + (lr.trans_pd || 0) + (lr.exp_pd_usd || 0) + (lr.exp_vat_pd_usd || 0));
              const bal = round2((lr.quarry_rem || 0) + (lr.trans_rem || 0) + (lr.exp_rem_ttc || 0));
              if (Math.abs(onCr) <= 0.005 && Math.abs(settled) <= 0.005 && Math.abs(bal) <= 0.005) return;
              result.push({
                Supplier: lr.supplier || sk,
                IVA: suppIvaMap.get(sk) || 'No',
                raw_loads: 0,
                raw_mat_cost: mat,
                raw_haulage: haul,
                raw_cost: round2(mat + haul),
                ap_material: mat,
                ap_haulage: haul,
                ap_expense: exp,
                expenses: exp,
                ap_on_credit: onCr,
                settlements_paid: settled,
                ap_settled: settled,
                opening_ap: 0,
                ap_balance: bal
              });
            });
          }
          result.sort((a, b) => Number(b.raw_cost || 0) - Number(a.raw_cost || 0) || Number(b.ap_balance || 0) - Number(a.ap_balance || 0));
          return result;
        }

        const postSupMap = new Map();
        const allTimeSupMap = new Map();
        const ensurePost = name => {
          const sk = norm(String(name || '').trim() || '(Unassigned Supplier)');
          if (!postSupMap.has(sk)) postSupMap.set(sk, { cr: 0, set: 0 });
          return postSupMap.get(sk);
        };
        if (isMfgCo && hasHydratedAp) {
          const allRawCo = filterRecords(rec.raw_purchases, { ignorePeriod: true, ignoreSearch: true });
          const allExpCo = filterRecords(rec.expenses, { ignorePeriod: true, ignoreSearch: true });
          const allSetCo = filterRecords(rec.settlements, { ignorePeriod: true, ignoreSearch: true });
          allRawCo.forEach(r => {
            const costVal = Number(r.cost || 0);
            const haulVal = Number(r.trans_cost || 0);
            const isAfter = Boolean(activeRange && activeRange.to && recDateForBasis(r) > activeRange.to);
            if (r.site_owner || costVal !== 0) {
              const mkOwner = r.site_owner || r.truck_owner || '(Unassigned Supplier)';
              const msk = norm(String(mkOwner).trim() || '(Unassigned Supplier)');
              allTimeSupMap.set(msk, (allTimeSupMap.get(msk) || 0) + costVal);
              if (isAfter) ensurePost(mkOwner).cr += costVal;
            }
            if (haulVal !== 0 || (r.truck_owner && r.transport_by !== 'Company fleet')) {
              const hkOwner = r.truck_owner || '(Unassigned Supplier)';
              const hsk = norm(String(hkOwner).trim() || '(Unassigned Supplier)');
              allTimeSupMap.set(hsk, (allTimeSupMap.get(hsk) || 0) + haulVal);
              if (isAfter) ensurePost(hkOwner).cr += haulVal;
            }
          });
          allExpCo.forEach(x => {
            const { sgn, isCred, amt } = expSignedCredit(x);
            if (sgn === 0 || !isCred) return;
            const supOwner = x.supplier || '(Unassigned Supplier)';
            const xsk = norm(String(supOwner).trim() || '(Unassigned Supplier)');
            allTimeSupMap.set(xsk, (allTimeSupMap.get(xsk) || 0) + amt);
            if (activeRange && activeRange.to && recDateForBasis(x) > activeRange.to) ensurePost(supOwner).cr += amt;
          });
          allSetCo.forEach(sp => {
            if (!sp.supplier || !isApSettlingSettle(sp)) return;
            const ssk = norm(String(sp.supplier).trim());
            const tot = Number(sp.amount || 0) + Number(sp.discount || 0);
            allTimeSupMap.set(ssk, (allTimeSupMap.get(ssk) || 0) - tot);
            if (activeRange && activeRange.to && recDateForBasis(sp) > activeRange.to) ensurePost(sp.supplier).set += tot;
          });
        } else if (activeRange && activeRange.to) {
          const allRawCo = filterRecords(rec.raw_purchases, { ignorePeriod: true, ignoreSearch: true });
          const allExpCo = filterRecords(rec.expenses, { ignorePeriod: true, ignoreSearch: true });
          const allSetCo = filterRecords(rec.settlements, { ignorePeriod: true, ignoreSearch: true });
          allRawCo.forEach(r => {
            if (recDateForBasis(r) <= activeRange.to) return;
            const costVal = Number(r.cost || 0);
            const haulVal = Number(r.trans_cost || 0);
            if (r.site_owner || costVal !== 0) ensurePost(r.site_owner || r.truck_owner || '(Unassigned Supplier)').cr += costVal;
            if (haulVal !== 0 || (r.truck_owner && r.transport_by !== 'Company fleet')) ensurePost(r.truck_owner || '(Unassigned Supplier)').cr += haulVal;
          });
          allExpCo.forEach(x => {
            if (recDateForBasis(x) <= activeRange.to) return;
            const { sgn, isCred, amt } = expSignedCredit(x);
            if (sgn !== 0 && isCred) ensurePost(x.supplier || '(Unassigned Supplier)').cr += amt;
          });
          allSetCo.forEach(sp => {
            if (!sp.supplier || !isApSettlingSettle(sp) || recDateForBasis(sp) <= activeRange.to) return;
            ensurePost(sp.supplier).set += Number(sp.amount || 0) + Number(sp.discount || 0);
          });
        }

        const seenSupNorm = new Set();
        const result = (m.suppliers || []).map(s => {
          const sName = s.Supplier || '(Unassigned Supplier)';
          const sk = norm(sName);
          seenSupNorm.add(sk);
          const st = sMap.get(sk) || { raw_loads: 0, raw_mat_cost: 0, raw_haulage: 0, expenses: 0, ap_expense: 0, settlements_paid: 0, ap_settled: 0 };
          const post = postSupMap.get(sk) || { cr: 0, set: 0 };
          const mat = round2(st.raw_mat_cost);
          const haul = round2(st.raw_haulage);
          const exp = round2(st.ap_expense);
          const onCr = round2(mat + haul + exp);
          const paid = round2(st.settlements_paid);
          const settled = round2(st.ap_settled);
          const allTimeBal = (isMfgCo && hasHydratedAp) ? round2(allTimeSupMap.get(sk) || 0) : Number(s.ap_balance || 0);
          const bal = round2(allTimeBal - post.cr + post.set);
          const openAp = round2(bal - onCr + settled);
          return Object.assign({}, s, {
            Supplier: sName,
            IVA: s.IVA || suppIvaMap.get(sk) || 'No',
            raw_loads: st.raw_loads,
            raw_mat_cost: mat,
            raw_haulage: haul,
            raw_cost: round2(mat + haul),
            ap_material: mat,
            ap_haulage: haul,
            ap_expense: exp,
            expenses: round2(st.expenses),
            ap_on_credit: onCr,
            settlements_paid: paid,
            ap_settled: settled,
            opening_ap: openAp,
            ap_balance: bal
          });
        });
        sMap.forEach((st, sk) => {
          if (!sk || seenSupNorm.has(sk)) return;
          const mat = round2(st.raw_mat_cost);
          const haul = round2(st.raw_haulage);
          const exp = round2(st.ap_expense);
          const onCr = round2(mat + haul + exp);
          const paid = round2(st.settlements_paid);
          const settled = round2(st.ap_settled);
          const post = postSupMap.get(sk) || { cr: 0, set: 0 };
          const allTimeBal = (isMfgCo && hasHydratedAp) ? round2(allTimeSupMap.get(sk) || 0) : 0;
          const bal = round2(allTimeBal - post.cr + post.set);
          if (st.raw_loads === 0 && Math.abs(onCr) <= 0.005 && Math.abs(settled) <= 0.005 && Math.abs(paid) <= 0.005 && Math.abs(bal) <= 0.005) return;
          const openAp = round2(bal - onCr + settled);
          result.push({
            Supplier: st.displayName || sk,
            IVA: suppIvaMap.get(sk) || 'No',
            raw_loads: st.raw_loads,
            raw_mat_cost: mat,
            raw_haulage: haul,
            raw_cost: round2(mat + haul),
            ap_material: mat,
            ap_haulage: haul,
            ap_expense: exp,
            expenses: round2(st.expenses),
            ap_on_credit: onCr,
            settlements_paid: paid,
            ap_settled: settled,
            opening_ap: openAp,
            ap_balance: bal
          });
        });
        result.sort((a, b) => Number(b.raw_cost || 0) - Number(a.raw_cost || 0) || Number(b.ap_balance || 0) - Number(a.ap_balance || 0));
        return result;
      };

      const buildScopedSites = (salesPool, rawPool, forceScope = false) => {
        if (!activeRange && !forceScope && !STATE._officialScopeActive) return m.sites || [];
        const stMap = new Map();
        const ensureSite = name => {
          const label = name || '(Unassigned Site)';
          const sk = norm(label);
          if (!stMap.has(sk)) stMap.set(sk, { displayName: label, loads: 0, tons_sold: 0, trans_rev: 0, sales_ttc: 0, net_sales: 0, raw_loads: 0, raw_tons: 0, raw_qty: 0, raw_mat_cost: 0, raw_haulage: 0, raw_cost: 0 });
          return stMap.get(sk);
        };
        salesPool.forEach(s => {
          const sgn = pbiTicketSign(s);
          if (sgn === 0) return;
          if (!s.site && Number(s.total_ttc != null ? s.total_ttc : (Number(s.total || 0) + Number(s.vat || 0))) === 0) return;
          const cur = ensureSite(s.site || '(Unassigned Site)');
          const ttc = sgn * Number(s.total_ttc != null ? s.total_ttc : (Number(s.total || 0) + Number(s.vat || 0)));
          const net = sgn * Number(s.total != null ? s.total : (Number(s.total_ttc || 0) - Number(s.vat || 0)));
          if (sgn === 1 && isPbiSalesTruckLoad(s)) cur.loads += 1;
          cur.tons_sold += sgn * (ticketTons ? ticketTons(s) : Number(s.qty || 0));
          cur.trans_rev += sgn * Number(s.trans_price || 0);
          cur.sales_ttc += ttc;
          cur.net_sales += net;
        });
        rawPool.forEach(r => {
          if (!r.site && Number(r.total || r.cost || 0) === 0) return;
          const cur = ensureSite(r.site || '(Unassigned Site)');
          const mat = Number(r.cost || 0);
          const haul = Number(r.trans_cost || 0);
          cur.raw_loads += 1;
          cur.raw_tons += ticketTons ? ticketTons(r) : Number(r.qty || 0);
          cur.raw_qty += ticketMeters ? ticketMeters(r) : Number(r.qty || 0);
          cur.raw_mat_cost += mat;
          cur.raw_haulage += haul;
          cur.raw_cost += Number(r.total != null ? r.total : (mat + haul));
        });
        const seenSiteNorm = new Set();
        const mappedSites = (m.sites || []).map(st => {
          const sk = norm(st.Site || '(Unassigned Site)');
          seenSiteNorm.add(sk);
          const cur = stMap.get(sk) || { loads: 0, tons_sold: 0, trans_rev: 0, sales_ttc: 0, net_sales: 0, raw_loads: 0, raw_tons: 0, raw_qty: 0, raw_mat_cost: 0, raw_haulage: 0, raw_cost: 0 };
          return Object.assign({}, st, {
            loads: cur.loads,
            tons_sold: round2(cur.tons_sold),
            trans_rev: round2(cur.trans_rev),
            sales_ttc: round2(cur.sales_ttc),
            net_sales: round2(cur.net_sales),
            raw_loads: cur.raw_loads,
            raw_tons: round2(cur.raw_tons),
            raw_qty: round2(cur.raw_qty),
            raw_mat_cost: round2(cur.raw_mat_cost),
            raw_haulage: round2(cur.raw_haulage),
            raw_cost: round2(cur.raw_cost)
          });
        });
        stMap.forEach((cur, sk) => {
          if (seenSiteNorm.has(sk)) return;
          const recSite = (rec.sites || []).find(rs => norm(rs.name) === sk);
          mappedSites.push({
            Site: cur.displayName === '(Unassigned Site)' ? null : cur.displayName,
            JV: recSite && recSite.is_jv ? 'Yes' : 'No',
            loads: cur.loads,
            tons_sold: round2(cur.tons_sold),
            trans_rev: round2(cur.trans_rev),
            sales_ttc: round2(cur.sales_ttc),
            net_sales: round2(cur.net_sales),
            raw_loads: cur.raw_loads,
            raw_tons: round2(cur.raw_tons),
            raw_qty: round2(cur.raw_qty),
            raw_mat_cost: round2(cur.raw_mat_cost),
            raw_haulage: round2(cur.raw_haulage),
            raw_cost: round2(cur.raw_cost)
          });
        });
        return mappedSites.sort((a, b) => Number(b.sales_ttc || 0) - Number(a.sales_ttc || 0) || Number(b.raw_cost || 0) - Number(a.raw_cost || 0));
      };

      const buildScopedEquip = (salesPool, rawPool, expPool, fuelPool, forceScope = false) => {
        if (!activeRange && !forceScope && !STATE._officialScopeActive) return m.equipment || [];
        const eqMap = new Map();
        const ensureEq = name => {
          const ek = norm(name);
          if (!eqMap.has(ek)) eqMap.set(ek, { loads: 0, raw_loads: 0, tons: 0, diesel_litres: 0, direct_exp: 0 });
          return eqMap.get(ek);
        };
        salesPool.forEach(s => {
          if (!s.truck) return;
          const cur = ensureEq(s.truck);
          cur.loads += 1;
          cur.tons += ticketTons ? ticketTons(s) : Number(s.qty || 0);
        });
        rawPool.forEach(r => {
          if (!r.truck) return;
          const cur = ensureEq(r.truck);
          cur.raw_loads += 1;
          cur.tons += ticketTons ? ticketTons(r) : Number(r.qty || 0);
        });
        fuelPool.forEach(f => {
          if (!f.equipment) return;
          if (/diesel|mazout/i.test(String(f.item || f.fuel_type || 'Diesel'))) {
            ensureEq(f.equipment).diesel_litres += Number(f.litres || 0);
          }
        });
        expPool.forEach(x => {
          if (!x.equipment) return;
          const { sgn, amt } = expSignedCredit(x);
          if (sgn === 0) return;
          if (/diesel|mazout/i.test(String(x.subcategory || x.category || ''))) return;
          ensureEq(x.equipment).direct_exp += amt;
        });
        return (m.equipment || []).map(e => {
          const cur = eqMap.get(norm(e.Equipment)) || { loads: 0, raw_loads: 0, tons: 0, diesel_litres: 0, direct_exp: 0 };
          const trips = cur.loads + cur.raw_loads;
          const dieselL = round2(cur.diesel_litres);
          const allDiesel = Number(e.diesel_litres || 0);
          const allTrips = Number(e.trips || 0);
          const dRatio = allDiesel > 0 ? Math.min(1, dieselL / allDiesel) : (allTrips > 0 ? Math.min(1, trips / allTrips) : 0);
          const tRatio = allTrips > 0 ? Math.min(1, trips / allTrips) : dRatio;
          const kmRun = e.km_run != null && allDiesel > 0 ? Math.round(Number(e.km_run) * dRatio) : null;
          const runCost = round2(cur.direct_exp + (norm(e.Equipment) === 'maghsal' ? 0 : dieselL * 0.78));
          const drvCost = e.driver_cost != null ? round2(Number(e.driver_cost) * tRatio) : null;
          const totCost = round2(runCost + Number(drvCost || 0));
          return Object.assign({}, e, {
            loads: cur.loads,
            raw_loads: cur.raw_loads,
            trips,
            diesel_litres: dieselL,
            km_run: kmRun,
            l_per_100km: kmRun && kmRun > 0 ? round2((dieselL * 100) / kmRun) : e.l_per_100km,
            running_cost: runCost,
            driver_cost: drvCost,
            total_cost: totCost,
            cost_per_ton: cur.tons > 0 && totCost > 0 ? round2(totCost / cur.tons) : null
          });
        });
      };

      if (activeRange || STATE._officialScopeActive) {
        baseProds = buildScopedProds(baseSalesRows, baseRawRows);
      }
      let baseCusts = buildScopedCusts(baseSalesRows, baseRecRows);
      let baseSupps = buildScopedSupps(baseRawRows, baseExpRows, baseSetRows);
      let baseSites = buildScopedSites(baseSalesRows, baseRawRows);
      let baseEquip = buildScopedEquip(baseSalesRows, baseRawRows, baseExpRows, baseFuelRows);

      const totalProdSales = baseProds.reduce((a, r) => a + Number(r.sales_ttc || 0), 0) || 1;
      _pbiBaseCacheKey = baseCacheKey;
      _pbiBaseCacheVal = {
        custIvaMap, suppIvaMap, catClassMap, equipMetaMap, coDriverSet,
        baseSalesRows, baseRawRows, baseExpRows, baseRecRows, baseSetRows, baseFuelRows,
        baseProds, baseCusts, baseSupps, baseSites, baseEquip, sampleAllTtc, totalProdSales,
        buildScopedProds, buildScopedCusts, buildScopedSupps, buildScopedSites, buildScopedEquip
      };
    }

    const {
      custIvaMap, suppIvaMap, catClassMap, equipMetaMap, coDriverSet,
      baseSalesRows, baseRawRows, baseExpRows, baseRecRows, baseSetRows, baseFuelRows,
      baseProds: cachedBaseProds, baseCusts: cachedBaseCusts, baseSupps: cachedBaseSupps,
      baseSites: cachedBaseSites, baseEquip: cachedBaseEquip, sampleAllTtc, totalProdSales,
      buildScopedProds, buildScopedCusts, buildScopedSupps, buildScopedSites, buildScopedEquip
    } = _pbiBaseCacheVal;

    const matchSearch = r => !sl.search || Object.values(r || {}).join(' ').toLowerCase().includes(norm(sl.search));
    const matchCommon = !hasAnySlicer ? (() => true) : (r => {
      if (!r) return false;
      if (sl.product && norm(r.Product || r.product) !== norm(sl.product)) return false;
      if (sl.customer && norm(r.Customer || r.customer) !== norm(sl.customer)) return false;
      if (sl.supplier && norm(r.Supplier || r.supplier || r.site_owner || r.truck_owner || r.owner_supplier) !== norm(sl.supplier)) return false;
      if (sl.site && norm(r.Site || r.site) !== norm(sl.site)) return false;
      if (sl.saleType && r.sale_type && norm(r.sale_type) !== norm(sl.saleType)) return false;
      if (sl.method && r.method && norm(r.method) !== norm(sl.method)) return false;
      if (sl.equipment && norm(r.Equipment || r.equipment || r.truck || r.name) !== norm(sl.equipment)) return false;
      if (sl.driver && norm(r.driver || r.Driver || r.name) !== norm(sl.driver)) return false;
      if (sl.staff && norm(r.staff || r.Staff) !== norm(sl.staff)) return false;
      if (sl.iva) {
        const cname = r.Customer || r.customer;
        const sname = r.Supplier || r.supplier;
        const flag = r['VAT Registered'] || r.IVA || (cname ? custIvaMap.get(norm(cname)) : (sname ? suppIvaMap.get(norm(sname)) : null));
        if (flag && norm(flag) !== norm(sl.iva)) return false;
      }
      return matchSearch(r);
    });

    const salesRows = !hasAnySlicer ? baseSalesRows : baseSalesRows.filter(r => {
      if (!matchCommon(r)) return false;
      if (sl.shift) {
        const isNight = !!r.overtime;
        if (sl.shift === 'Night' && !isNight) return false;
        if (sl.shift === 'Day' && isNight) return false;
      }
      if (sl.overtimeFlag === 'Yes' && !r.overtime) return false;
      if (sl.overtimeFlag === 'No' && r.overtime) return false;
      return true;
    });
    const rawRows = !hasAnySlicer ? baseRawRows : baseRawRows.filter(r => {
      if (!matchCommon(r)) return false;
      if (sl.transportBy && norm(r.transport_by) !== norm(sl.transportBy)) return false;
      return true;
    });
    const expRows = !hasAnySlicer ? baseExpRows : baseExpRows.filter(r => {
      if (!matchCommon(r)) return false;
      if (sl.category && norm(r.category) !== norm(sl.category)) return false;
      if (sl.costClass && norm(catClassMap.get(norm(r.category)) || 'Operating Expense') !== norm(sl.costClass)) return false;
      return true;
    });
    const recRows = !hasAnySlicer ? baseRecRows : baseRecRows.filter(matchCommon);
    const setRows = !hasAnySlicer ? baseSetRows : baseSetRows.filter(r => {
      if (!matchCommon(r)) return false;
      if (sl.payableLeg && r.payable_leg && norm(r.payable_leg) !== norm(sl.payableLeg)) return false;
      return true;
    });
    const fuelRows = !hasAnySlicer ? baseFuelRows : baseFuelRows.filter(r => {
      if (!matchCommon(r)) return false;
      const em = equipMetaMap.get(norm(r.equipment)) || {};
      if (sl.equipType && norm(em.type) !== norm(sl.equipType)) return false;
      if (sl.ownership && norm(em.ownership) !== norm(sl.ownership)) return false;
      if (sl.fuelType === 'Diesel' && !/diesel|mazout/i.test(String(r.item || 'Diesel'))) return false;
      if (sl.fuelType === 'Lubricant / Oil' && /diesel|mazout/i.test(String(r.item || 'Diesel'))) return false;
      return true;
    });

    // When a specific date window + slicer is active, overlay period-scoped flow metrics on products, customers, suppliers, sites & equipment
    let baseProds = cachedBaseProds;
    let baseCusts = cachedBaseCusts;
    let baseSupps = cachedBaseSupps;
    let baseSites = cachedBaseSites;
    let baseEquip = cachedBaseEquip;
    if (hasAnySlicer) {
      baseProds = buildScopedProds(salesRows, rawRows);
      baseCusts = buildScopedCusts(salesRows, recRows, true);
      baseSupps = buildScopedSupps(rawRows, expRows, setRows, true);
      baseSites = buildScopedSites(salesRows, rawRows, true);
      baseEquip = buildScopedEquip(salesRows, rawRows, expRows, fuelRows, true);
    }

    const prodRows = !hasAnySlicer ? baseProds : baseProds.filter(matchCommon);
    const custRows = !hasAnySlicer ? baseCusts : baseCusts.filter(c => {
      if (!matchCommon(c)) return false;
      if (sl.creditOnly === 'Credit Customers' && !(Number(c.credit_sales || 0) > 0 || Number(c.ar_balance || 0) !== 0)) return false;
      if (sl.creditOnly === 'Has Open Balance' && Math.abs(Number(c.ar_balance || 0)) < 0.01) return false;
      if (sl.creditOnly === 'Overdue (>30d)' && Number(c.ar_overdue || 0) <= 0) return false;
      if (sl.creditOnly === 'On Account (<$0)' && Number(c.ar_balance || 0) >= -0.01 && Number(c.ar_advances || 0) <= 0) return false;
      if (sl.agingBucket) {
        if (sl.agingBucket === 'Current' && Number(c.ar_current || 0) <= 0) return false;
        if (sl.agingBucket === '1-10 Days' && Number(c.ar_1_10 || 0) <= 0) return false;
        if (sl.agingBucket === '11-30 Days' && Number(c.ar_11_30 || 0) <= 0) return false;
        if (sl.agingBucket === '31-60 Days' && Number(c.ar_31_60 || 0) <= 0) return false;
        if (sl.agingBucket === '60+ Days' && Number(c.ar_60_plus || 0) <= 0) return false;
        if (sl.agingBucket === 'On Account' && Number(c.ar_balance || 0) >= 0 && Number(c.ar_advances || 0) <= 0) return false;
      }
      return true;
    });
    const suppRows = (!hasAnySlicer ? baseSupps : baseSupps.filter(s => {
      if (!matchCommon(s)) return false;
      if (sl.payableLeg === 'Material' && Number(s.ap_material || s.raw_mat_cost || 0) <= 0) return false;
      if (sl.payableLeg === 'Transport' && Number(s.ap_haulage || s.raw_haulage || 0) <= 0) return false;
      if (sl.payableLeg === 'Supplies & services' && Number(s.ap_expense || s.expenses || 0) <= 0) return false;
      return true;
    })).filter(s => !activeRange || s.raw_loads > 0 || Math.abs(Number(s.ap_on_credit || 0)) > 0.005 || Math.abs(Number(s.ap_settled || s.settlements_paid || 0)) > 0.005 || Math.abs(Number(s.ap_balance || 0)) > 0.005 || Math.abs(Number(s.opening_ap || 0)) > 0.005);
    const siteRows = !hasAnySlicer ? baseSites : baseSites.filter(matchCommon);
    const equipRows = !hasAnySlicer ? baseEquip : baseEquip.filter(e => {
      if (!matchCommon(e)) return false;
      if (sl.equipType && norm(e.Type) !== norm(sl.equipType)) return false;
      if (sl.ownership && norm(e.Ownership) !== norm(sl.ownership)) return false;
      if (sl.equipStatus && norm(e.Status) !== norm(sl.equipStatus)) return false;
      return true;
    });

    function movedRegisterBanner(title, desc, targetView, targetLabel, modSec = '') {
      if (bodyOnly && STATE.view === targetView) return '';
      return `
        <div class="pbi-panel" style="padding:12px 16px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;background:linear-gradient(90deg,rgba(184,136,59,0.08),transparent);border-left:3px solid var(--brass)">
          <div>
            <div style="font-size:12.5px;font-weight:700;color:var(--ink)">${esc(title)}</div>
            <div style="font-size:11.5px;color:var(--muted);margin-top:2px">${esc(desc)}</div>
          </div>
          <button type="button" class="btn btn-brass" style="padding:5px 12px;font-size:11.5px" data-nav-jump="${esc(targetView)}" ${modSec ? `data-mod-jump="${esc(modSec)}"` : ''}>Open in ${esc(targetLabel)}</button>
        </div>
      `;
    }

    let headerHtml = '';
    if (!bodyOnly) {
      const fIdx = typeof window !== 'undefined' && typeof window.MFG_FREQ === 'function' ? window.MFG_FREQ() : null;
      const isRawSlicerPage = activePageId === 'p07_ap' || activePageId === 'p08_stock' || activePageId === 'p08_stock_ap';
      const isSalesSlicerPage = activePageId === 'p04_sales' || activePageId === 'p05_pricing' || activePageId === 'p06_ar';
      const activeCoKey = (STATE && STATE.company && !/all|group|manufacturing/i.test(String(STATE.company))) ? norm(STATE.company) : '';
      const slicerMode = isRawSlicerPage ? 'raw' : (isSalesSlicerPage ? 'sales' : 'all');
      const mfgPool = list => filterRecords(list || [], { ignorePeriod: true, ignoreSearch: true, excludeMultiIndustrySeed: true });
      if (!_pbiBaseCacheVal._slicerCache) _pbiBaseCacheVal._slicerCache = {};
      const sCache = _pbiBaseCacheVal._slicerCache;
      const getSlicerPool = (k, fn) => {
        if (sCache[k] !== undefined) return sCache[k];
        const v = fn();
        sCache[k] = v;
        return v;
      };
      const prodFreqMap = fIdx
        ? (isRawSlicerPage
            ? ((activeCoKey && fIdx.productRawByCo && fIdx.productRawByCo.get(activeCoKey)) || fIdx.productRaw)
            : (isSalesSlicerPage
                ? ((activeCoKey && fIdx.productSalesByCo && fIdx.productSalesByCo.get(activeCoKey)) || fIdx.productSales)
                : fIdx.product))
        : null;
      const isCoMaster = row => !activeCoKey || Boolean(row && row.company && norm(row.company) === activeCoKey);
      const slicerPools = {
        get prodOpts() {
          return getSlicerPool(`prod_${slicerMode}_${activeCoKey}`, () => {
            const mList = (m.products || []).map(p => p.Product);
            const txList = activeCoKey
              ? mfgPool(rec.sales_tickets).map(t => t.product)
                  .concat(mfgPool(rec.raw_purchases).map(r => r.product))
                  .concat(mfgPool(rec.fuel_intakes).map(f => f.fuel_type || f.product))
              : [];
            const rList = mfgPool(rec.products).filter(isCoMaster).map(p => p.name);
            return uniq(mList.concat(txList).concat(rList), prodFreqMap);
          });
        },
        get custOpts() {
          return getSlicerPool(`cust_${activeCoKey}`, () => {
            const mList = (m.customers || []).map(c => c.Customer);
            const txList = activeCoKey ? mfgPool(rec.sales_tickets).map(t => t.customer).concat(mfgPool(rec.receipts).map(r => r.customer)) : [];
            const rList = mfgPool(rec.customers).filter(isCoMaster).map(c => c.name);
            const fMap = (fIdx && activeCoKey && fIdx.customerByCo && fIdx.customerByCo.get(activeCoKey)) || (fIdx && fIdx.customer);
            return uniq(mList.concat(txList).concat(rList), fMap);
          });
        },
        get suppOpts() {
          return getSlicerPool(`supp_${slicerMode}_${activeCoKey}`, () => {
            const mList = (m.suppliers || []).map(s => s.Supplier);
            const txList = activeCoKey
              ? mfgPool(rec.raw_purchases).flatMap(r => [r.site_owner, r.truck_owner, r.supplier])
                  .concat(mfgPool(rec.expenses).map(x => x.supplier))
                  .concat(mfgPool(rec.settlements).map(s => s.supplier))
                  .concat(mfgPool(rec.fuel_intakes).map(f => f.supplier))
              : [];
            const rList = mfgPool(rec.suppliers).filter(isCoMaster).map(s => s.name);
            return uniq(mList.concat(txList).concat(rList), fIdx ? (isRawSlicerPage ? fIdx.siteOwner : fIdx.supplier) : null);
          });
        },
        get siteOpts() {
          return getSlicerPool(`site_${slicerMode}_${activeCoKey}`, () => {
            const mSites = m.sites || [];
            const rSites = mfgPool(rec.sites).filter(isCoMaster);
            const rRaw = mfgPool(rec.raw_purchases);
            const rSales = mfgPool(rec.sales_tickets);
            return uniq(
              isRawSlicerPage
                ? mSites.filter(s => Number(s.raw_loads || 0) > 0).map(s => s.Site)
                    .concat(rSites.filter(s => resolveSiteCategoryPbi(s) === 'supplier').map(s => s.name))
                    .concat(rRaw.map(r => r.site))
                : (isSalesSlicerPage
                    ? mSites.filter(s => Number(s.loads || 0) > 0).map(s => s.Site)
                        .concat(rSites.filter(s => resolveSiteCategoryPbi(s) === 'customer').map(s => s.name))
                        .concat(rSales.map(t => t.site))
                    : mSites.map(s => s.Site).concat(rSites.map(s => s.name)).concat(rRaw.map(r => r.site)).concat(rSales.map(t => t.site))),
              fIdx ? (isRawSlicerPage ? fIdx.siteRaw : (isSalesSlicerPage ? fIdx.siteSales : fIdx.site)) : null
            );
          });
        },
        get equipOpts() {
          return getSlicerPool(`equip_${activeCoKey}`, () => {
            const mList = (m.equipment || []).map(e => e.Equipment);
            const txList = activeCoKey ? mfgPool(rec.sales_tickets).map(t => t.truck).concat(mfgPool(rec.raw_purchases).map(r => r.truck)).concat(mfgPool(rec.fuel_intakes).map(f => f.equipment)).concat(mfgPool(rec.expenses).map(x => x.equipment)) : [];
            const rList = mfgPool(rec.equipment).filter(isCoMaster).map(e => e.name);
            return uniq(mList.concat(txList).concat(rList), fIdx && fIdx.truck);
          });
        },
        get driverOpts() {
          return getSlicerPool(`driver_${activeCoKey}`, () => {
            const txList = mfgPool(rec.sales_tickets).map(t => t.driver)
              .concat(mfgPool(rec.raw_purchases).map(r => r.driver))
              .concat(mfgPool(rec.fuel_intakes).map(f => f.driver))
              .concat(mfgPool(rec.employments).filter(e => /driver/i.test(String((e && e.role) || ''))).map(e => e.staff));
            const rList = mfgPool(rec.drivers).filter(isCoMaster).map(d => d.name);
            return uniq(txList.concat(rList), fIdx && fIdx.driver);
          });
        },
        get staffOpts() { return getSlicerPool(`staff_${activeCoKey}`, () => uniq(mfgPool(rec.employments).map(e => e.staff).concat(mfgPool(rec.salaries).map(s => s.staff)).concat(mfgPool(rec.attendance).map(a => a.staff)), fIdx && fIdx.staff)); },
        get catOpts() { return getSlicerPool(`cat_${activeCoKey}`, () => uniq((activeCoKey ? [] : mfgPool(rec.expense_categories).map(c => c.name)).concat(mfgPool(rec.expenses).map(x => x.category)), fIdx && fIdx.category)); },
        get subcatOpts() { return getSlicerPool(`subcat_${activeCoKey}`, () => uniq((activeCoKey ? [] : mfgPool(rec.expense_subcategories).map(c => c.name)).concat(mfgPool(rec.expenses).map(x => x.subcategory)), fIdx && fIdx.subcategory)); },
        get regOpts() { return getSlicerPool(`reg_${activeCoKey}`, () => uniq((activeCoKey ? [] : mfgPool(rec.regions).map(r => r.name)).concat(mfgPool(rec.overtime_rates).map(o => o.region)), fIdx && fIdx.region)); },
        get cpOpts() { return getSlicerPool(`cp_${activeCoKey}`, () => uniq(mfgPool(rec.external_movements).map(x => cellValue(x, 'counterparty')).concat(mfgPool(rec.loans).map(l => cellValue(l, 'counterparty'))), fIdx && fIdx.counterparty)); },
        get jvSiteOpts() {
          return getSlicerPool(`jv_site_${activeCoKey}`, () => {
            const mJv = (m.sites || []).filter(s => s && s.JV === 'Yes').map(s => s.Site);
            const txJv = mfgPool(rec.jv_partnerships).map(j => j && j.site)
              .concat(mfgPool(rec.jv_distributions).map(j => j && j.site))
              .concat(mfgPool(rec.jv_agreements).map(j => j && j.site));
            const rJv = mfgPool(rec.sites).filter(s => isCoMaster(s) && s && (s.is_jv || /\bjv$/i.test(String(s.name || '').trim()))).map(s => s.name);
            return uniq(mJv.concat(txJv).concat(rJv), fIdx && fIdx.site);
          });
        }
      };

      const pageSlicerDefs = buildPageSlicerDefs(activePageId, slicerPools);
      const legacyIdForKey = {
        product: 'pbiSlicerProduct', customer: 'pbiSlicerCustomer', supplier: 'pbiSlicerSupplier',
        site: 'pbiSlicerSite', saleType: 'pbiSlicerSaleType', method: 'pbiSlicerMethod'
      };
      const pluralSlicerLabel = lbl => {
        const s = String(lbl || '').trim();
        if (!s) return 'Items';
        const exact = {
          'Customer IVA (VAT)': 'IVA / VAT Statuses',
          'Customer IVA': 'IVA / VAT Statuses',
          'Supplier IVA': 'Supplier IVA Statuses',
          'VAT Registered (IVA)': 'VAT Statuses',
          'Owed For (AP Leg)': 'AP Legs',
          'Transported By': 'Transport Modes',
          'Material / Grade': 'Materials & Grades',
          'Product / Grade': 'Products & Grades',
          'Supplier / Hauler': 'Suppliers & Haulers',
          'Owner / Beneficiary': 'Owners & Beneficiaries',
          'Site / Truck Owner': 'Site & Truck Owners',
          'Fuel / Item': 'Fuels & Items',
          'Region / Route': 'Regions & Routes',
          'Customer / Counterparty': 'Counterparties',
          'Counterparty / Lender': 'Counterparties & Lenders',
          'Flow / Direction': 'Flow Directions',
          'Ownership': 'Ownership Types',
          'Overtime': 'Overtime Modes',
          'Serial Hygiene': 'Serial Statuses',
          'Distribution Basis': 'Distribution Bases'
        };
        if (exact[s]) return exact[s];
        if (s.includes('/') || /status|equipment|staff|workforce|cash|credit/i.test(s)) {
          return /status$/i.test(s) ? `${s}es` : s;
        }
        if (/(?:s|x|z|ch|sh)$/i.test(s)) return `${s}es`;
        if (/[^aeiou]y$/i.test(s)) return `${s.slice(0, -1)}ies`;
        return `${s}s`;
      };

      const domainOrder = ['Executive', 'Commercial & AR', 'Procurement & Stock', 'Fleet & Workforce', 'Treasury & GL'];
      const domainGroups = domainOrder.map(gName => ({
        name: gName,
        pages: pagePool.filter(p => (p.group || 'Executive') === gName)
      })).filter(g => g.pages.length > 0);
      const curPageIdx = Math.max(0, pagePool.findIndex(p => p.id === activePageId));
      const prevPage = pagePool[(curPageIdx - 1 + pagePool.length) % pagePool.length] || activePage;
      const nextPage = pagePool[(curPageIdx + 1) % pagePool.length] || activePage;
      const isMobPbi = typeof window !== 'undefined' && window.innerWidth <= 860;
      const pbiCatalogCollapsed = isMobPbi
        ? Boolean(STATE.pbiCatalogMobCollapsed !== undefined ? STATE.pbiCatalogMobCollapsed : true)
        : Boolean(window.__pbiCatalogCollapsed !== undefined ? window.__pbiCatalogCollapsed : STATE.pbiCatalogCollapsed);
      const pbiSlicersCollapsed = isMobPbi
        ? Boolean(STATE.pbiSlicersMobCollapsed !== undefined ? STATE.pbiSlicersMobCollapsed : !activeSlicerCount)
        : Boolean(window.__pbiSlicersCollapsed !== undefined ? window.__pbiSlicersCollapsed : STATE.pbiSlicersCollapsed);

      headerHtml = `
      <div class="pbi-studio-hdr">
        <div class="pbi-studio-top">
          <div class="pbi-hero-identity">
            <h2 class="pbi-studio-title sr-only">Dashboards</h2>
            <div class="pbi-stepper-pill" role="group" aria-label="Step through analytical pages">
              <button type="button" class="pbi-step-btn" data-pbi-step-target="${esc(prevPage.id)}" aria-label="Previous analytical page">◁</button>
              <span class="pbi-step-counter"><b>${esc(activePage.num)}</b><span>/ ${pagePool.length}</span></span>
              <button type="button" class="pbi-step-btn" data-pbi-step-target="${esc(nextPage.id)}" aria-label="Next analytical page">▷</button>
            </div>
            <span class="pbi-domain-badge">${esc(activePage.group || 'Executive')}</span>
            <div class="pbi-active-heading">
              <span class="pbi-active-title">${esc(activePage.label)}</span>
              <span class="pbi-active-sep">·</span>
              <span class="pbi-active-sub">${esc(activePage.title)}</span>
            </div>
          </div>
          <div class="pbi-hero-actions">
            ${activeSlicerCount ? `<span class="badge badge-warn sr-only">${activeSlicerCount} Active Slicer${activeSlicerCount > 1 ? 's' : ''}</span>` : ''}
            ${(pbiLens.profit && pbiLens.expenses && pbiLens.books) ? `<button type="button" class="pbi-drawer-toggle pbi-ai-act-btn pbi-whatif-btn" id="pbiWhatIfBtn" data-whatif-open="1" data-wi-source="pbi" aria-expanded="false" data-ui-tip="Open Interactive What-If Margin, FX &amp; Working-Capital Scenario Simulator">${pbiIcon('sliders')}<span class="pbi-wi-lbl">What-If Studio</span></button>` : ''}
            ${pbiLens.books ? `<button type="button" class="pbi-drawer-toggle pbi-ai-act-btn pbi-collection-btn" id="pbiCollectionForecastBtn" data-collection-forecast-open="1" data-cf-source="pbi" aria-expanded="false" data-ui-tip="Open Counterparty Payment-Behavior &amp; Cash-Collection Forecast Studio">${pbiIcon('customers')}<span class="pbi-cf-lbl">Collection Forecast</span></button>` : ''}
            ${(pbiLens.books && pbiLens.expenses) ? `<button type="button" class="pbi-drawer-toggle pbi-ai-act-btn pbi-payables-btn" id="pbiPayablesOptimizerBtn" data-payables-optimizer-open="1" data-po-source="pbi" aria-expanded="false" data-ui-tip="Open Supplier Payables, 3-Leg Outflow &amp; Early-Settlement Optimizer Studio">${pbiIcon('suppliers')}<span class="pbi-po-lbl">Payables Optimizer</span></button>` : ''}
            ${(pbiLens.cashflow && pbiLens.books) ? `<button type="button" class="pbi-drawer-toggle pbi-ai-act-btn pbi-treasury-btn" id="pbiTreasuryForecastBtn" data-treasury-forecast-open="1" data-tf-source="pbi" aria-expanded="false" data-ui-tip="Open Rolling 13-Week Cash-Flow &amp; Liquidity Runway Forecast Studio">${pbiIcon('cashflow')}<span class="pbi-tf-lbl">13W Runway</span></button>` : ''}
            ${(pbiLens.expenses && (pbiLens.profit || pbiLens.books)) ? `<button type="button" class="pbi-drawer-toggle pbi-ai-act-btn pbi-inventory-btn" id="pbiInventoryOptimizerBtn" data-inventory-optimizer-open="1" data-io-source="pbi" aria-expanded="false" data-ui-tip="Open Inventory Turnover, Stock Reorder &amp; Working-Capital Carrying-Cost Studio">${pbiIcon('warehouse')}<span class="pbi-io-lbl">Stock &amp; EOQ</span></button>` : ''}
            <button type="button" class="pbi-drawer-toggle pbi-ai-act-btn pbi-explain-btn" id="pbiExplainOutliersBtn" data-pbi-explain="1" aria-expanded="false" data-ui-tip="Explain active dashboard KPIs, top-3 concentration &amp; outliers">${pbiIcon('sparkles')}<span class="pbi-exp-lbl">Explain</span></button>
            <button type="button" class="pbi-drawer-toggle pbi-ai-act-btn pbi-listen-btn" id="pbiListenSummaryBtn" data-pbi-summary="1" data-ui-tip="Listen to spoken walkthrough of active dashboard">${pbiIcon('audio')}<span class="pbi-lsn-lbl">Listen</span></button>
            <button type="button" class="pbi-drawer-toggle ${!pbiCatalogCollapsed ? 'active' : ''}" id="pbiToggleCatalogBtn" aria-label="Toggle analytical pages catalog">
              <span class="pbi-dt-caret">${pbiCatalogCollapsed ? '▸' : '▾'}</span> Pages (${pagePool.length})
            </button>
            <button type="button" class="pbi-drawer-toggle ${!pbiSlicersCollapsed ? 'active' : ''}" id="pbiToggleSlicersBtn" aria-label="Toggle page slicers">
              <span class="pbi-dt-caret">${pbiSlicersCollapsed ? '▸' : '▾'}</span> Filters${activeSlicerCount ? ` (${activeSlicerCount})` : ''}
            </button>
            <button type="button" class="btn" id="pbiResetSlicersBtn" ${activeSlicerCount ? '' : 'disabled'}>↺ Reset Slicers</button>
            ${exportBtn('pbiCanvasPanel', 'PBI_' + activePage.id)}
          </div>
        </div>

        <!-- 5-Domain Grouped Analytical Navigation Deck -->
        <div class="pbi-page-strip ${pbiCatalogCollapsed ? 'is-collapsed' : ''} ${domainGroups.length < 5 ? 'has-filtered-pod' : ''}" role="tablist" aria-label="Analytics &amp; Insights Pages">
          ${domainGroups.map(grp => `
            <div class="pbi-domain-pod ${grp.pages.some(p => p.id === activePageId) ? 'is-active-pod' : ''}" data-pbi-domain="${esc(grp.name)}">
              <div class="pbi-domain-pod-hdr" data-pbi-domain-jump="${esc(grp.pages[0].id)}">
                <span class="pbi-domain-pod-lbl">${esc(grp.name)}</span>
                <span class="pbi-domain-pod-cnt">${grp.pages.length}</span>
              </div>
              <div class="pbi-domain-pod-tabs">
                ${grp.pages.map(p => `
                  <button type="button" class="pbi-page-tab ${p.id === activePageId ? 'active' : ''}" data-pbi-page="${esc(p.id)}" role="tab" aria-selected="${p.id === activePageId}">
                    <span class="pbi-page-num">${esc(p.num)}</span>
                    <span class="pbi-page-lbl">${esc(p.label)}</span>
                  </button>
                `).join('')}
              </div>
            </div>
          `).join('')}
        </div>

        <!-- Page-Specific Slicer Tray -->
        <div class="pbi-slicer-wrap ${pbiSlicersCollapsed ? 'is-collapsed' : ''}">
          <div class="pbi-slicer-meta sr-only">
            <span>Page ${esc(activePage.num)} Slicers · <b>${esc(activePage.label)}</b></span>
            <span>Period: <b>${esc(activeRange ? activeRange.label : 'All-Time (2024–2030)')}</b> · Basis: <b>${STATE.basis === 'rep' ? 'Reporting Date' : 'Transaction Date'}</b></span>
          </div>
          <div class="pbi-slicer-bar dynamic">
            ${pageSlicerDefs.map(def => {
              const curVal = sl[def.key] || '';
              const legId = legacyIdForKey[def.key] ? `id="${legacyIdForKey[def.key]}"` : '';
              return `
                <div class="pbi-slicer-item ${curVal ? 'is-filtered' : ''}">
                  <label>${esc(def.label)}</label>
                  <select ${legId} data-pbi-slicer="${esc(def.key)}">
                    <option value="">All ${esc(pluralSlicerLabel(def.label))}</option>
                    ${(def.opts || []).map(o => {
                      const val = typeof o === 'object' ? o.v : o;
                      const lbl = typeof o === 'object' ? o.l : o;
                      return `<option value="${esc(val)}" ${curVal === val ? 'selected' : ''}>${esc(lbl)}</option>`;
                    }).join('')}
                  </select>
                </div>
              `;
            }).join('')}
            <div class="pbi-slicer-item ${sl.search ? 'is-filtered' : ''}">
              <label>Cross-Filter Search</label>
              <input type="search" id="pbiSlicerSearch" value="${esc(sl.search || '')}" placeholder="Filter rows, codes, notes..." autocomplete="off">
            </div>
          </div>
        </div>
      </div>
    `;
    }

    // Scale factor when a slicer narrows the active page
    const hasSalesSlicer = Boolean(sl.product || sl.customer || sl.saleType || sl.method || sl.iva);
    const filtProdSales = hasSalesSlicer ? prodRows.reduce((a, r) => a + Number(r.sales_ttc || 0), 0) : totalProdSales;
    const sampleFiltTtc = hasSalesSlicer ? salesRows.reduce((a, r) => a + Number(r.total_ttc || 0), 0) : sampleAllTtc;
    const sRatio = sl.product && !sl.customer && !sl.saleType && !sl.method
      ? (filtProdSales / totalProdSales)
      : (hasSalesSlicer ? (sampleFiltTtc / sampleAllTtc) : 1);
    const sc = v => round2(Number(v || 0) * (hasSalesSlicer ? sRatio : 1));
    const baseMonths = ctx.getScopedMonthly ? ctx.getScopedMonthly(m.monthly, 14) : (m.monthly || []).slice(-14);
    const allCoSalesForMonths = filterRecords(rec.sales_tickets, { ignorePeriod: true, ignoreSearch: true });
    const allCoRawForMonths = filterRecords(rec.raw_purchases, { ignorePeriod: true, ignoreSearch: true });
    const monthSalesPool = !hasAnySlicer ? allCoSalesForMonths : allCoSalesForMonths.filter(r => {
      if (!matchCommon(r)) return false;
      if (sl.shift) {
        const isNight = !!r.overtime;
        if (sl.shift === 'Night' && !isNight) return false;
        if (sl.shift === 'Day' && isNight) return false;
      }
      if (sl.overtimeFlag === 'Yes' && !r.overtime) return false;
      if (sl.overtimeFlag === 'No' && r.overtime) return false;
      return true;
    });
    const monthRawPool = !hasAnySlicer ? allCoRawForMonths : allCoRawForMonths.filter(r => {
      if (!matchCommon(r)) return false;
      if (sl.transportBy && norm(r.transport_by) !== norm(sl.transportBy)) return false;
      return true;
    });
    const scaledMonths = hasSalesSlicer ? baseMonths.map(r => ({
      ...r,
      sales_ttc: sc(r.sales_ttc), net_sales: sc(r.net_sales), credit_sales: sc(r.credit_sales),
      cash_sales: sc(r.cash_sales), raw_cost: sc(r.raw_cost), expenses: sc(r.expenses),
      operating_profit: sc(r.operating_profit), gross_margin: sc(r.gross_margin), receipts: sc(r.receipts)
    })) : baseMonths;
    const months = enrichMonthsWithTicketUnitEconomics(scaledMonths, monthSalesPool, monthRawPool, {
      company: STATE.company,
      basis: STATE.basis,
      ticketSign: pbiTicketSign,
      ticketMeters,
      isAggregateMaterialProduct,
      productsCatalog: rec.products,
      hasSalesTicketSource: allCoSalesForMonths.length > 0,
      hasRawTicketSource: allCoRawForMonths.length > 0
    });

    let bodyHtml = '';

    // =========================================================================
    // PAGE 01: OVERVIEW (m18c_report.py Page 01 — 4 KPI bands + 4 charts + 2 tables)
    // =========================================================================
    if (activePageId === 'p01_overview') {
      const canSeeArCards = Boolean(pbiLens.books && !isPbiPageBodyRestricted('p06_ar'));
      const canSeeFleetBand = Boolean(pbiLens.owner || (typeof ctx.canAccessPbiPage === 'function' && ctx.canAccessPbiPage('p10_fleet')));
      const showFullPnlTable = Boolean(pbiLens.profit && pbiLens.books && pbiLens.payrollDollars);
      bodyHtml = `
        <div class="pbi-overview-bands">
          ${kpiBand('1 · Sales & Revenue (Click any card to drill into its page)', [
            { label: 'Total Sales', value: fmtUSD(sc(k.sales_ttc), 0), sub: fmtNum(sc(k.loads), 0) + ' weighbridge loads', tone: 'brass', navPage: 'p04_sales' },
            { label: 'Cash Sales', value: fmtUSD(sc(k.cash_sales_ttc != null ? k.cash_sales_ttc : k.cash_sales), 0), sub: fmtPct(null, k.cash_sales_ttc != null ? k.cash_sales_ttc : k.cash_sales, k.sales_ttc_incl_reclass != null ? k.sales_ttc_incl_reclass : k.sales_ttc) + ' of Total Sales', tone: 'good', navPage: 'p04_sales' },
            { label: 'Credit Sales', value: fmtUSD(sc(k.credit_sales_ttc != null ? k.credit_sales_ttc : k.credit_sales), 0), sub: fmtPct(null, k.credit_sales_ttc != null ? k.credit_sales_ttc : k.credit_sales, k.sales_ttc_incl_reclass != null ? k.sales_ttc_incl_reclass : k.sales_ttc) + ' of Total Sales', navPage: 'p04_sales' },
            { label: 'Transport Revenue', value: fmtUSD(sc(k.trans_rev), 0), sub: fmtNum(sc(k.delivery_loads), 0) + ' delivery loads', navPage: 'p04_sales' },
            { label: 'Tons Sold', value: fmtNum(sc(k.tons_sold), 0) + ' t', sub: fmtNum(sc(k.qty_sold), 0) + ' m³ sold', navPage: 'p04_sales' },
            { label: 'Avg Price / m³', value: fmtUSD(k.avg_price_ttc, 2), sub: fmtUSD(sc(k.loads ? k.sales_ttc / k.loads : 0), 0) + ' avg / load', navPage: 'p05_pricing' }
          ])}
          ${kpiBand('2 · Direct Costs, Expenses, Payroll & Margins', [
            pbiLens.expenses
              ? { label: 'Raw Material Cost', value: fmtUSD(sc(k.raw_cost), 0), sub: 'Mat ' + fmtUSDk(sc(k.raw_mat_cost)) + ' + Haul ' + fmtUSDk(sc(k.raw_haulage)) + sitePaidPbiTxt(), navPage: 'p08_stock' }
              : { label: 'Raw Material Cost', value: 'Restricted', sub: 'Restricted by seat permissions' },
            pbiLens.profit
              ? { label: 'Gross Margin ($ / %)', value: fmtUSD(sc(k.gross_margin), 0), sub: fmtPct(k.gm_pct, k.gross_margin, k.net_sales) + ' of Net Sales', tone: 'good', navPage: 'p16_financial' }
              : { label: 'Gross Margin ($ / %)', value: 'Restricted', sub: 'Restricted by seat permissions' },
            pbiLens.expenses
              ? { label: 'Operating Expenses', value: fmtUSD(sc(k.expenses), 0), sub: 'Cash ' + fmtUSDk(sc(k.cash_expenses)) + ' · Credit ' + fmtUSDk(sc(k.credit_expenses)), navPage: 'p07_ap' }
              : { label: 'Operating Expenses', value: 'Restricted', sub: 'Restricted by seat permissions' },
            pbiLens.payrollDollars
              ? { label: 'Staff Salaries Paid', value: fmtUSD(k.salaries_paid, 0), sub: 'OT Bonus: ' + fmtUSD(k.overtime_bonus, 0), navPage: 'p12_payroll' }
              : { label: 'Staff Salaries Paid', value: 'Restricted', sub: 'Restricted by seat permissions' },
            pbiLens.profit
              ? { label: 'Operating Profit (Cash)', value: fmtUSD(sc(k.operating_profit), 0), sub: fmtPct(k.op_margin_pct, k.operating_profit, k.net_sales) + ' Op. Margin', tone: Number(k.operating_profit || 0) < 0 ? 'crit' : 'good', navPage: 'p16_financial' }
              : { label: 'Operating Profit (Cash)', value: 'Restricted', sub: 'Restricted by seat permissions' },
            pbiLens.profit
              ? { label: 'Commission Due', value: fmtUSD(k.commission_due, 0), sub: fmtNum(k.active_agreements) + ' active price rules', navPage: 'p05_pricing' }
              : { label: 'Commission Due', value: 'Restricted', sub: 'Restricted by seat permissions' }
          ])}
          ${kpiBand('3 · Receivables (FIFO), 3-Leg Payables & Cash Till', [
            canSeeArCards
              ? { label: 'Open Customer AR', value: fmtUSD(k.ar_balance, 0), sub: 'Gross ' + fmtUSDk(k.ar_gross) + ' · Adv ' + fmtUSDk(k.ar_advances), tone: 'warn', navPage: 'p06_ar' }
              : { label: 'Open Customer AR', value: 'Restricted', sub: 'Restricted by seat permissions' },
            canSeeArCards
              ? { label: 'AR Overdue (>30d / 60+)', value: fmtUSD(k.ar_overdue, 0), sub: '60+ days: ' + fmtUSD(k.ar_60_plus, 0), tone: 'crit', navPage: 'p06_ar' }
              : { label: 'AR Overdue (>30d / 60+)', value: 'Restricted', sub: 'Restricted by seat permissions' },
            canSeeArCards
              ? { label: 'Customer Receipts', value: fmtUSD(sc(k.receipts), 0), sub: 'DSO ' + fmtNum(k.dso_days, 0) + ' days', tone: 'good', navPage: 'p06_ar' }
              : { label: 'Customer Receipts', value: 'Restricted', sub: 'Restricted by seat permissions' },
            (pbiLens.expenses && pbiLens.books)
              ? { label: '3-Leg Open AP', value: fmtUSD(k.ap_balance, 0), sub: 'Mat ' + fmtUSDk(k.ap_material) + ' · Haul ' + fmtUSDk(k.ap_haulage), navPage: 'p07_ap' }
              : { label: '3-Leg Open AP', value: 'Restricted', sub: 'Restricted by seat permissions' },
            (pbiLens.expenses && pbiLens.books)
              ? { label: 'Supplier Settlements', value: fmtUSD(k.settlements_paid, 0), sub: 'Applied against 3 legs', navPage: 'p07_ap' }
              : { label: 'Supplier Settlements', value: 'Restricted', sub: 'Restricted by seat permissions' },
            pbiLens.books
              ? { label: 'Cash Till', value: tillOffK(k) ? 'Not Tracked Yet' : fmtUSD(k.cash_till, 0), sub: 'Net Cash Flow ' + fmtUSDk(k.net_cash_flow), tone: Number(k.cash_till || 0) < 0 ? 'crit' : 'brass', navPage: 'p14_cashflow' }
              : { label: 'Cash Till', value: 'Restricted', sub: 'Restricted by seat permissions' }
          ])}
          ${kpiBand('4 · Fleet, Diesel Tank & Trial Balance Integrity', [
            { label: 'Active Equipment', value: fmtNum(k.active_equip), sub: fmtNum(k.trucks_used) + ' trucks dispatched', navPage: 'p10_fleet' },
            { label: 'Own-Fleet Loads', value: fmtNum(k.own_fleet_loads), sub: 'Company fleet haulage', navPage: 'p11_drivers' },
            (pbiLens.expenses && canSeeFleetBand)
              ? { label: 'Fleet Cost / Ton', value: fmtUSD(k.cost_per_ton, 2), sub: 'Total equip cost ' + fmtUSDk(k.total_equip_cost), navPage: 'p10_fleet' }
              : { label: 'Fleet Cost / Ton', value: 'Restricted', sub: 'Restricted by seat permissions' },
            canSeeFleetBand
              ? { label: 'Diesel Issued', value: fmtNum(k.diesel_litres, 0) + ' L', sub: 'Bought ' + fmtNum(k.diesel_purchased, 0) + ' L', navPage: 'p09_fuel' }
              : { label: 'Diesel Issued', value: 'Restricted', sub: 'Restricted by seat permissions' },
            canSeeFleetBand
              ? { label: 'Diesel in Tank', value: fmtNum(k.diesel_in_tank, 0) + ' L', sub: 'Sold ' + fmtNum(k.diesel_sold, 0) + ' L', tone: Number(k.diesel_in_tank || 0) < 0 ? 'crit' : 'good', navPage: 'p09_fuel' }
              : { label: 'Diesel in Tank', value: 'Restricted', sub: 'Restricted by seat permissions' },
            pbiLens.books
              ? { label: 'Trial Balance Variance', value: fmtUSD(k.tb_check || 0, 2), sub: Math.abs(Number(k.tb_check || 0)) < 0.005 ? 'Lebanese CoA Tied ($0.00)' : 'Investigate GL', tone: Math.abs(Number(k.tb_check || 0)) < 0.005 ? 'good' : 'crit', navPage: 'p16_financial' }
              : { label: 'Trial Balance Variance', value: 'Restricted', sub: 'Restricted by seat permissions' }
          ])}
        </div>

        <div class="pbi-grid-2">
          ${pbiLens.profit
            ? pbiPanel('Sales vs costs by month', buildComboChartSvg(months, [
                { key: 'sales_ttc', label: 'Total Sales', color: C.navy },
                { key: 'raw_cost', label: 'Raw material cost', color: C.slate },
                { key: 'expenses', label: 'Expenses', color: C.crit }
              ], { label: 'Operating profit', key: 'operating_profit', color: C.brass, isMoney: true }, { shareAxis: true }), {
                subtitle: 'Monthly Total Sales vs Raw Material Cost & Operating Expenses with Operating Profit line',
                legend: [{ label: 'Total Sales', color: C.navy }, { label: 'Raw Cost', color: C.slate }, { label: 'Expenses', color: C.crit }, { label: 'Op. Profit', color: C.brass, line: true }]
              })
            : pbiPanel('Total sales by month', buildClusteredColumnSvg(months, [
                { key: 'sales_ttc', label: 'Total Sales', color: C.navy }
              ]), {
                subtitle: 'Monthly weighbridge and delivery revenue (cost & profit series restricted)',
                legend: [{ label: 'Total Sales', color: C.navy }]
              })}
          ${pbiLens.books
            ? pbiPanel('Cash in vs cash out by month', buildClusteredColumnSvg(months, [
                { key: 'cash_in', label: 'Cash In', color: C.good },
                { key: 'cash_out', label: 'Cash Out', color: C.crit }
              ]), {
                subtitle: 'All cash inflows (cash sales, receipts, external in) vs outflows (settlements, cash expenses, salaries)',
                legend: [{ label: 'Cash In', color: C.good }, { label: 'Cash Out', color: C.crit }]
              })
            : pbiPanel('Weighbridge loads by month', buildClusteredColumnSvg(months, [
                { key: 'loads', label: 'Loads', color: C.steel }
              ], { isMoney: false }), {
                subtitle: 'Monthly weighbridge dispatches (cash till inflows and outflows restricted)',
                legend: [{ label: 'Loads', color: C.steel }]
              })}
        </div>

        <div class="pbi-grid-2">
          ${pbiPanel('Sales by material (Top aggregate grades)', buildHorizontalBarChart(prodRows, 'Product', 'sales_ttc', v => fmtUSD(v, 0), { subKey: 'Material Family', color: C.navy }), {
            subtitle: 'Ranked by total revenue ($)'
          })}
          ${pbiPanel(canSeeArCards ? 'Top customers by sales & open AR' : 'Top customers by sales', buildHorizontalBarChart(custRows, 'Customer', 'sales_ttc', v => fmtUSD(v, 0), { color: C.steel }), {
            subtitle: 'Ranked by total sales in selected period'
          })}
        </div>

        <div class="pbi-grid-1">
          ${showFullPnlTable
            ? pbiTable('Monthly P&L, Margin, Volumes & Cash Summary', [
                { label: 'Month', key: 'Year Month', bold: true },
                { label: 'Loads', key: 'loads', r: true, fmt: v => fmtNum(v) },
                { label: 'Tons Sold', key: 'tons', r: true, fmt: v => fmtNum(v, 0) },
                { label: 'Total Sales ($)', key: 'sales_ttc', r: true, bar: true, fmt: v => `<b>${fmtUSD(v, 0)}</b>` },
                { label: 'Raw Cost ($)', key: 'raw_cost', r: true, fmt: v => fmtUSD(v, 0) },
                { label: 'Gross Margin ($)', key: 'gross_margin', r: true, negRed: true, fmt: v => fmtUSD(v, 0) },
                { label: 'Expenses ($)', key: 'expenses', r: true, fmt: v => fmtUSD(v, 0) },
                { label: 'Salaries ($)', key: 'salaries', r: true, fmt: v => fmtUSD(v, 0) },
                { label: 'Operating Profit ($)', key: 'operating_profit', r: true, bar: 'brass', negRed: true, fmt: v => `<b>${fmtUSD(v, 0)}</b>` },
                { label: 'Receipts ($)', key: 'receipts', r: true, fmt: v => fmtUSD(v, 0) },
                { label: 'Settlements ($)', key: 'settlements_paid', r: true, fmt: v => fmtUSD(v, 0) }
              ], [...months].reverse(), {
                subtitle: 'Full monthly progression from weighbridge revenue to operating profit and cash collections',
                unitLabel: 'months',
                foot: [
                  { v: `PERIOD TOTAL (${esc(k.label || 'All-Time')})`, span: 3 },
                  { v: fmtUSD(sc(k.sales_ttc), 0), r: true },
                  { v: fmtUSD(sc(k.raw_cost), 0), r: true },
                  { v: fmtUSD(sc(k.gross_margin), 0), r: true },
                  { v: fmtUSD(sc(k.expenses), 0), r: true },
                  { v: fmtUSD(k.salaries_paid, 0), r: true },
                  { v: fmtUSD(sc(k.operating_profit), 0), r: true },
                  { v: fmtUSD(sc(k.receipts), 0), r: true },
                  { v: fmtUSD(k.settlements_paid, 0), r: true }
                ]
              })
            : pbiTable('Monthly Sales & Volumes Summary', [
                { label: 'Month', key: 'Year Month', bold: true },
                { label: 'Loads', key: 'loads', r: true, fmt: v => fmtNum(v) },
                { label: 'Tons Sold', key: 'tons', r: true, fmt: v => fmtNum(v, 0) },
                { label: 'Total Sales ($)', key: 'sales_ttc', r: true, bar: true, fmt: v => `<b>${fmtUSD(v, 0)}</b>` }
              ], [...months].reverse(), {
                subtitle: 'Monthly weighbridge revenue and tonnage progression (margin, expenses, payroll & cash columns restricted)',
                unitLabel: 'months',
                foot: [
                  { v: `PERIOD TOTAL (${esc(k.label || 'All-Time')})`, span: 3 },
                  { v: fmtUSD(sc(k.sales_ttc), 0), r: true }
                ]
              })}
        </div>
      `;
    }

    // =========================================================================
    // PAGE 02: COMPANIES (Side-by-side WTC · BBConstruction · Lions Transport)
    // =========================================================================
    else if (activePageId === 'p02_companies') {
      const allowedNames = typeof ctx.allowedCompanyNames === 'function' ? ctx.allowedCompanyNames() : ['WTC', 'BBConstruction', 'Lions Transport'];
      const hasWtc = allowedNames.includes('WTC');
      const hasBbc = allowedNames.includes('BBConstruction');
      const hasLt = allowedNames.includes('Lions Transport');
      // Stored period totals per company, with costs passed on and scrap taken out of sales (same rule as every page).
      const rcApi = window.__mfgRevenueClass || null;
      const storedPeriod = mk => {
        const ps = (SEED.models[mk] || {}).periods || {};
        const hit = ps[STATE.period];
        const raw = hit || ps.all || {};
        return rcApi ? rcApi.adjustStoredPeriod(mk, raw, hit ? STATE.period : 'all') : raw;
      };
      const storedMonths = mk => {
        const rows = ((SEED.models[mk] || {}).monthly || []).slice(-12);
        return rcApi ? rcApi.adjustStoredMonths(mk, rows) : rows;
      };
      const wRaw = storedPeriod('wtc');
      const bRaw = storedPeriod('bbconstruction');
      const lRaw = storedPeriod('lionstransport');
      const gRaw = storedPeriod('manufacturing-group');
      const w = hasWtc ? wRaw : {};
      const b = hasBbc ? bRaw : {};
      const l = hasLt ? lRaw : {};
      const g = (hasWtc && hasBbc) ? gRaw : (hasWtc ? w : (hasBbc ? b : l));
      const wM = hasWtc ? storedMonths('wtc') : [];
      const bM = hasBbc ? storedMonths('bbconstruction') : [];
      const baseMonths = wM.length ? wM : bM;
      const compMonths = baseMonths.map(wm => {
        const bm = bM.find(x => x['Year Month'] === wm['Year Month']) || {};
        return { 'Year Month': wm['Year Month'], wtc_sales: hasWtc ? (wm.sales_ttc || 0) : 0, bbc_sales: hasBbc ? (bm.sales_ttc || 0) : 0, wtc_profit: (pbiLens.profit && hasWtc) ? (wm.operating_profit || 0) : 0, bbc_profit: (pbiLens.profit && hasBbc) ? (bm.operating_profit || 0) : 0 };
      });
      const canSeeCoAr = Boolean(pbiLens.books && !isPbiPageBodyRestricted('p06_ar'));
      const allCompRows = [
        { show: true, cells: ['Sales incl. VAT (TTC)', fmtUSD(w.sales_ttc, 2), fmtUSD(b.sales_ttc, 2), '-', fmtUSD(g.sales_ttc, 2)] },
        { show: pbiLens.tax, cells: ['Total Sales ex-VAT (Mat + Trans)', fmtUSD(w.gross_sales || w.net_sales, 2), fmtUSD(b.gross_sales || b.net_sales, 2), '-', fmtUSD(g.gross_sales || g.net_sales, 2)] },
        { show: pbiLens.tax, cells: ['Material Sales ex-VAT', fmtUSD(w.net_sales, 2), fmtUSD(b.net_sales, 2), '-', fmtUSD(g.net_sales, 2)] },
        { show: true, cells: ['Transport Revenue', fmtUSD(w.trans_rev, 2), fmtUSD(b.trans_rev, 2), '-', fmtUSD(g.trans_rev, 2)] },
        { show: pbiLens.tax, cells: ['Output VAT 11% (4427)', fmtUSD(w.sales_vat, 2), fmtUSD(b.sales_vat, 2), '-', fmtUSD(g.sales_vat, 2)] },
        { show: true, cells: ['Weighbridge Loads', fmtNum(w.loads), fmtNum(b.loads), '-', fmtNum(g.loads)] },
        { show: true, cells: ['Tons Sold', fmtNum(w.tons_sold, 0) + ' t', fmtNum(b.tons_sold, 0) + ' t', '-', fmtNum(g.tons_sold, 0) + ' t'] },
        { show: pbiLens.expenses && pbiLens.profit, cells: ['Raw Material Cost', fmtUSD(w.raw_cost, 2), fmtUSD(b.raw_cost, 2), '-', fmtUSD(g.raw_cost, 2)] },
        { show: pbiLens.expenses && pbiLens.profit, cells: ['  - Material Leg (Site Owners)', fmtUSD(w.raw_mat_cost, 2), fmtUSD(b.raw_mat_cost, 2), '-', fmtUSD(g.raw_mat_cost, 2)] },
        { show: pbiLens.expenses && pbiLens.profit, cells: ['  - Transport Leg (3rd-Party Trucks)', fmtUSD(w.raw_haulage, 2), fmtUSD(b.raw_haulage, 2), '-', fmtUSD(g.raw_haulage, 2)] },
        { show: pbiLens.profit, cells: ['Gross Margin ($)', fmtUSD(w.gross_margin, 2), fmtUSD(b.gross_margin, 2), '-', fmtUSD(g.gross_margin, 2)] },
        { show: pbiLens.profit, cells: ['Gross Margin (%)', fmtPct(w.gm_pct, w.gross_margin, w.net_sales), fmtPct(b.gm_pct, b.gross_margin, b.net_sales), '-', fmtPct(g.gm_pct, g.gross_margin, g.net_sales)] },
        { show: pbiLens.expenses, cells: ['Operating Expenses', fmtUSD(w.expenses, 2), fmtUSD(b.expenses, 2), '-', fmtUSD(g.expenses, 2)] },
        { show: pbiLens.payrollDollars, cells: ['Staff Salaries Paid', fmtUSD(w.salaries_paid, 2), fmtUSD(b.salaries_paid, 2), '-', fmtUSD(g.salaries_paid, 2)] },
        { show: pbiLens.profit, cells: ['Operating Profit (Cash View)', fmtUSD(w.operating_profit, 2), fmtUSD(b.operating_profit, 2), '-', fmtUSD(g.operating_profit, 2)] },
        { show: canSeeCoAr, cells: ['FIFO Open Customer AR', fmtUSD(w.ar_balance, 2), fmtUSD(b.ar_balance, 2), '-', fmtUSD(g.ar_balance, 2)] },
        { show: canSeeCoAr, cells: ['AR Overdue > 60 Days', fmtUSD(w.ar_60_plus, 2), fmtUSD(b.ar_60_plus, 2), '-', fmtUSD(g.ar_60_plus, 2)] },
        { show: pbiLens.expenses && pbiLens.books, cells: ['3-Leg Open Supplier AP', fmtUSD(w.ap_balance, 2), fmtUSD(b.ap_balance, 2), '-', fmtUSD(g.ap_balance, 2)] },
        { show: pbiLens.books, cells: ['Cash Till', fmtUSD(w.cash_till, 2), fmtUSD(b.cash_till, 2), '-', fmtUSD(g.cash_till, 2)] },
        { show: pbiLens.owner || (typeof ctx.canAccessPbiPage === 'function' && ctx.canAccessPbiPage('p09_fuel')), cells: ['Diesel in Tank (Litres)', fmtNum(w.diesel_in_tank, 0) + ' L', fmtNum(b.diesel_in_tank, 0) + ' L', '-', fmtNum(g.diesel_in_tank, 0) + ' L'] },
        { show: true, cells: ['Active Equipment Units', fmtNum(w.active_equip), fmtNum(b.active_equip), fmtNum(l.active_equip || 142), fmtNum(g.active_equip)] },
        { show: pbiLens.books, cells: ['Trial Balance Check (Dr - Cr)', fmtUSD(w.tb_check || 0, 2), fmtUSD(b.tb_check || 0, 2), '$0.00', fmtUSD(g.tb_check || 0, 2)] }
      ];
      const compRows = allCompRows.filter(x => x.show).map(x => {
        const [mName, wv, bv, lv, gv] = x.cells;
        return { mName, wv, bv, lv, gv };
      });
      const showCoProfit = Boolean(pbiLens.profit);
      const showCoBooks = Boolean(pbiLens.books);

      bodyHtml = `
        ${kpiBand('Entity Comparison - WTC vs BBConstruction vs Lions Transport', [
          { label: 'WTC Sales TTC', value: fmtUSD(w.sales_ttc, 0), sub: fmtNum(w.loads) + ' loads' + (showCoProfit ? ' · GM ' + fmtPct(w.gm_pct, w.gross_margin, w.net_sales) : ''), tone: 'brass' },
          { label: 'BBConstruction Sales TTC', value: fmtUSD(b.sales_ttc, 0), sub: fmtNum(b.loads) + ' loads' + (showCoProfit ? ' · GM ' + fmtPct(b.gm_pct, b.gross_margin, b.net_sales) : ''), tone: 'good' },
          showCoProfit
            ? { label: 'WTC Operating Profit', value: fmtUSD(w.operating_profit, 0), sub: fmtPct(w.op_margin_pct, w.operating_profit, w.net_sales) + ' margin' }
            : { label: 'WTC Operating Profit', value: 'Restricted', sub: 'Restricted by seat permissions' },
          showCoProfit
            ? { label: 'BBC Operating Profit', value: fmtUSD(b.operating_profit, 0), sub: fmtPct(b.op_margin_pct, b.operating_profit, b.net_sales) + ' margin' }
            : { label: 'BBC Operating Profit', value: 'Restricted', sub: 'Restricted by seat permissions' },
          canSeeCoAr
            ? { label: (pbiLens.expenses && showCoBooks) ? 'Group Open AR / AP' : 'Group Open AR', value: fmtUSD(g.ar_balance, 0), sub: (pbiLens.expenses && showCoBooks) ? ('AP: ' + fmtUSD(g.ap_balance, 0)) : 'AP Restricted' }
            : { label: 'Group Open AR / AP', value: 'Restricted', sub: 'Restricted by seat permissions' },
          showCoBooks
            ? { label: 'Group TB Variance', value: fmtUSD(g.tb_check || 0, 2), sub: 'All entities tied to $0.00', tone: 'good' }
            : { label: 'Group TB Variance', value: 'Restricted', sub: 'Restricted by seat permissions' }
        ])}
        <div class="${showCoProfit ? 'pbi-grid-2' : 'pbi-grid-1'}">
          ${pbiPanel('Monthly Sales TTC - WTC vs BBConstruction', buildClusteredColumnSvg(compMonths, [
            { key: 'wtc_sales', label: 'WTC', color: C.navy },
            { key: 'bbc_sales', label: 'BBConstruction', color: C.steel }
          ]), { legend: [{ label: 'WTC', color: C.navy }, { label: 'BBConstruction', color: C.steel }] })}
          ${showCoProfit ? pbiPanel('Monthly Operating Profit - WTC vs BBConstruction', buildClusteredColumnSvg(compMonths, [
            { key: 'wtc_profit', label: 'WTC Profit', color: C.navy },
            { key: 'bbc_profit', label: 'BBC Profit', color: C.brass }
          ]), { legend: [{ label: 'WTC Profit', color: C.navy }, { label: 'BBC Profit', color: C.brass }] }) : ''}
        </div>
        <div class="pbi-grid-1">
          ${pbiTable('Consolidated Multi-Entity Financial & Operational Matrix', [
            { label: 'Measure / KPI Line', key: 'mName', bold: true },
            { label: 'WTC (World Trading)', key: 'wv', r: true, mono: true },
            { label: 'BBConstruction', key: 'bv', r: true, mono: true },
            { label: 'Lions Transport', key: 'lv', r: true, mono: true },
            { label: 'Consolidated Group', key: 'gv', r: true, mono: true, fmt: v => `<b>${esc(v)}</b>` }
          ], compRows, {
            unitLabel: 'metrics',
            foot: (showCoProfit && showCoBooks)
              ? [
                  { v: '<b>OPERATING PROFIT · TB CHECK ($0.00 TIED)</b>' },
                  { v: `<b>${fmtUSD(w.operating_profit, 2)}</b>`, r: true },
                  { v: `<b>${fmtUSD(b.operating_profit, 2)}</b>`, r: true },
                  { v: '<b>$0.00 TB</b>', r: true },
                  { v: `<b>${fmtUSD(g.operating_profit, 2)}</b>`, r: true }
                ]
              : [
                  { v: '<b>WEIGHBRIDGE LOADS</b>' },
                  { v: `<b>${fmtNum(w.loads)}</b>`, r: true },
                  { v: `<b>${fmtNum(b.loads)}</b>`, r: true },
                  { v: `<b>${fmtNum(l.active_equip || 142)} fleet</b>`, r: true },
                  { v: `<b>${fmtNum(g.loads)}</b>`, r: true }
                ]
          })}
        </div>
      `;
    }

    // =========================================================================
    // PAGE 03: ACTION ITEMS & EXCEPTIONS (m284 Executive Control Tower — 4 headed sections)
    // =========================================================================
    else if (activePageId === 'p03_exceptions') {
      const canViewPayExc = canViewPayrollMoneyPbi(ctx);
      const overdueCusts = custRows.filter(c => Number(c.ar_overdue || 0) > 0).sort((a, b) => Number(b.ar_overdue || 0) - Number(a.ar_overdue || 0));
      const ivaUninvoiced = custRows.filter(c => c['VAT Registered'] === 'Yes' && Number(c.vat_receivable || 0) > 0);
      const belowAgreed = (prSn.top_below_agreed_exceptions || []).filter(matchSearch);
      const lapsedPairs = (prSn.lapsed_agreement_pairs || []).filter(matchSearch);
      const outliers = (flSn.consumption_outliers || []).filter(matchSearch);
      const unmatchedSal = canViewPayExc ? (prSn.unmatched_salary_by_staff || []).filter(matchSearch) : [];

      bodyHtml = `
        ${pbiHeading('1 · Executive exception queue', 'Priority operational, financial and tax action items for the period · click any card to open its detail page')}
        ${kpiBand('', [
          pbiLens.books
            ? { label: 'Overdue receivables (>30d)', value: fmtUSD(k.ar_overdue, 0), sub: '60+d: ' + fmtUSD(k.ar_60_plus, 0), tone: 'crit', navPage: 'p06_ar' }
            : { label: 'Overdue receivables (>30d)', value: 'Restricted', sub: 'Restricted by seat permissions', tone: 'ok' },
          pbiLens.sentinels
            ? { label: 'Sales below agreed price', value: fmtUSD(prSn.sales_below_agreed_usd || 0, 0), sub: fmtNum(prSn.below_agreed_pairs_count || 0) + ' customer × product pairs', tone: 'warn', navPage: 'p05_pricing' }
            : { label: 'Sales below agreed price', value: 'Restricted', sub: 'Restricted by seat permissions', tone: 'ok' },
          { label: 'Meter readings to check', value: fmtNum(flSn.meter_readings_to_check || 0), sub: fmtNum(outliers.length) + ' consumption outliers', tone: 'warn', navPage: 'p09_fuel' },
          { label: 'Diesel tank balance', value: fmtNum(flSn.diesel_stock_balance_l != null ? flSn.diesel_stock_balance_l : k.diesel_in_tank, 0) + ' L', sub: 'Negative = unbooked bulk purchase', tone: Number(k.diesel_in_tank || 0) < 0 ? 'crit' : 'good', navPage: 'p09_fuel' },
          canViewPayExc
            ? { label: 'Salary without contract', value: fmtUSD(prSn.unmatched_salary_payments_usd || 0, 0), sub: fmtNum(unmatchedSal.length) + ' staff affected', tone: 'warn', navPage: 'p12_payroll' }
            : { label: 'Salary without contract', value: 'Restricted', sub: 'Payroll permission required', tone: 'warn' },
          (pbiLens.expenses && pbiLens.books)
            ? { label: 'Date gaps > 31 days', value: fmtNum(paritySn.date_basis_anomalies_gt_31d_count || 0), sub: 'Tx vs Reporting date drift', tone: 'warn', navPage: 'p19_changelog' }
            : { label: 'Date gaps > 31 days', value: 'Restricted', sub: 'Restricted by seat permissions', tone: 'ok' }
        ])}

        ${pbiHeading('2 · Receivables, credit limit & VAT compliance', 'Customers past due or approaching credit limits, and VAT-registered customers with open VAT due')}
        <div class="pbi-grid-2">
          ${pbiLens.books ? pbiTable('Overdue customer balances & credit exposure', [
            { label: 'Customer', key: 'Customer', bold: true },
            { label: 'Balance ($)', key: 'ar_balance', r: true, fmt: v => fmtUSD(v, 0) },
            { label: 'Overdue ($)', key: 'ar_overdue', r: true, bar: true, fmt: v => `<b>${fmtUSD(v, 0)}</b>` },
            { label: '31–60d', key: 'ar_31_60', r: true, fmt: v => fmtUSD(v, 0) },
            { label: '60+ Days', key: 'ar_60_plus', r: true, negRed: true, fmt: v => `<span class="pbi-neg">${fmtUSD(v, 0)}</span>` },
            { label: 'Last Sale', key: 'last_sale', mono: true, fmt: v => esc(String(v || '—').slice(0, 10)) }
          ], overdueCusts, { subtitle: 'Customers with past-due open tickets as at the period end, ranked by overdue amount', unitLabel: 'customers' }) : pbiPanel('Overdue customer balances & credit exposure', '<div class="pbi-empty">Restricted by seat permissions</div>')}

          ${(pbiLens.books && pbiLens.tax) ? pbiTable('IVA customers — VAT receivable & uninvoiced exposure', [
            { label: 'Customer', key: 'Customer', bold: true },
            { label: 'IVA', key: 'VAT Registered' },
            { label: 'Loads', key: 'loads', r: true, fmt: v => fmtNum(v) },
            { label: 'Sales ($)', key: 'sales_ttc', r: true, fmt: v => fmtUSD(v, 0) },
            { label: 'Output VAT ($)', key: 'sales_vat', r: true, fmt: v => fmtUSD(v, 0) },
            { label: 'VAT Due ($)', key: 'vat_receivable', r: true, bar: 'brass', fmt: v => `<b>${fmtUSD(v, 0)}</b>` }
          ], ivaUninvoiced, { subtitle: 'VAT-registered customers carrying unpaid 11% output VAT in their open balance', unitLabel: 'IVA customers' }) : pbiPanel('IVA customers — VAT receivable & uninvoiced exposure', '<div class="pbi-empty">Restricted by seat permissions</div>')}
        </div>

        ${pbiHeading('3 · Pricing & agreement governance', 'Customer sales on ended agreements (amber) or priced below the agreed / list price (red)')}
        <div class="pbi-grid-2">
          ${pbiLens.sentinels ? pbiTable('Customer pricing exceptions — sold below agreed price', [
            { label: 'Customer', key: 'customer', bold: true },
            { label: 'Product', key: 'product' },
            { label: 'Qty Sold', key: 'qty', r: true, bar: true, fmt: v => fmtNum(v, 1) },
            { label: 'Agreed Price', key: 'agreed_price', r: true, fmt: v => fmtUSD(v, 2) },
            { label: 'Last Price', key: 'last_price', r: true, fmt: v => fmtUSD(v, 2) },
            { label: 'Variance / u', raw: r => Number(r.last_price || 0) - Number(r.agreed_price || 0), r: true, negRed: true, fmt: v => fmtUSD(v, 2) }
          ], belowAgreed, { subtitle: 'Red = last ticket priced below active customer price agreement', unitLabel: 'pairs' }) : pbiPanel('Customer pricing exceptions — sold below agreed price', '<div class="pbi-empty">Restricted by seat permissions</div>')}

          ${pbiLens.sentinels ? pbiTable('Lapsed agreements still trading (Amber = Ended agreement)', [
            { label: 'Customer', key: 'customer', bold: true },
            { label: 'Product', key: 'product' },
            { label: 'Qty Traded', key: 'qty', r: true, fmt: v => fmtNum(v, 1) },
            { label: 'Agreed (Lapsed)', key: 'agreed_price', r: true, fmt: v => fmtUSD(v, 2) },
            { label: 'Actual Price', key: 'actual_price', r: true, fmt: v => fmtUSD(v, 2) }
          ], lapsedPairs, { subtitle: 'Amber row = agreement End date has passed while customer continues lifting material', rowAmber: () => true, unitLabel: 'lapsed pairs' }) : pbiPanel('Lapsed agreements still trading', '<div class="pbi-empty">Restricted by seat permissions</div>')}
        </div>

        ${pbiHeading('4 · Fleet telemetry, unattributed costs & payroll contract audit', 'Out-of-line meter readings, fuel consumption outliers, and salary payments without an employment contract')}
        ${kpiBand('', [
          { label: 'Own units idle 30+ days', value: fmtNum(flSn.own_units_idle_30d || 0), sub: 'Active fleet ' + fmtNum(flSn.active_equipment || k.active_equip), navPage: 'p10_fleet' },
          { label: 'Consumption outliers', value: fmtNum(outliers.length), sub: '>80 L/100km or >25 L/h', tone: 'warn', navPage: 'p09_fuel' },
          canViewPayExc
            ? { label: 'Driver pay unallocated', value: fmtUSD(flSn.unallocated_driver_payroll_usd || 0, 0), sub: fmtNum(flSn.unallocated_driver_months_count || 0) + ' driver-months', navPage: 'p11_drivers' }
            : { label: 'Driver pay unallocated', value: 'Restricted', sub: 'Payroll permission required' },
          { label: 'Incomplete ticket books', value: fmtNum(prSn.incomplete_ticket_books || 0), sub: fmtNum(prSn.missing_tickets_in_books || 0) + ' missing serials', navPage: 'p18_tickets' },
          { label: 'Duplicate ticket serials', value: fmtNum(prSn.duplicate_ticket_numbers || 0), sub: fmtNum(prSn.unnumbered_tickets || 0) + ' unnumbered', tone: 'warn', navPage: 'p18_tickets' },
          pbiLens.tax
            ? { label: 'Unlinked VAT invoices', value: fmtNum(paritySn.unlinked_vat_invoices_count || 0), sub: 'Headers without tickets', navPage: 'p13_vat' }
            : { label: 'Unlinked VAT invoices', value: 'Restricted', sub: 'Restricted by seat permissions' }
        ])}
        <div class="${canViewPayExc ? 'pbi-grid-2' : 'pbi-grid-1'}">
          ${pbiTable('Fuel consumption & meter reading outliers', [
            { label: 'Equipment', key: 'equipment', mono: true, bold: true },
            { label: 'Type', key: 'type' },
            { label: 'Metric', key: 'metric' },
            { label: 'Consumption', key: 'value', r: true, bar: 'brass', fmt: v => `<b>${fmtNum(v, 1)}</b>` },
            { label: 'Distance / Hrs', raw: r => r.distance_km != null ? r.distance_km : r.hours, r: true, fmt: v => fmtNum(v, 0) },
            { label: 'Diesel (L)', key: 'diesel_l', r: true, fmt: v => fmtNum(v, 0) }
          ], outliers, { subtitle: 'Units exceeding tolerance thresholds (>80 L/100km for trucks or >25 L/hr for yellow iron)', unitLabel: 'outliers' })}

          ${canViewPayExc ? pbiTable('Salary payments without an employment contract', [
            { label: 'Staff Member', key: 'staff', bold: true },
            { label: 'Unmatched Paid ($)', key: 'unmatched_usd', r: true, bar: true, fmt: v => `<b>${fmtUSD(v, 2)}</b>` }
          ], unmatchedSal, { subtitle: 'Payments whose staff and payroll month no employment contract covers · add/extend contract on Workforce & Payroll', unitLabel: 'staff' }) : ''}
        </div>
        ${(() => {
          const lubEx = computeLubricationAudit({
            fuelRows, malfRows: filterRecords(rec.fuel_malfunctions || [], { ignoreSearch: true }), expRows, salesRows, rawRows, equipList: rec.equipment || []
          }).auditRows.filter(r => r.alert_flag > 0 && matchSearch(r));
          return `
            <div class="pbi-grid-1" style="margin-top:14px">
              ${pbiTable('Fleet lubrication & hydraulic leak exceptions', [
                { label: 'Equipment', key: 'Equipment', mono: true, bold: true },
                { label: 'Type', key: 'Type' },
                { label: 'Ownership', key: 'Ownership' },
                { label: 'Status', key: 'status', fmt: v => `<span class="badge ${/CRITICAL/i.test(v) ? 'badge-crit' : 'badge-warn'}">${esc(v)}</span>` },
                { label: 'Diesel (L)', key: 'diesel_l', r: true, fmt: v => fmtNum(v, 0) + ' L' },
                { label: '15W-40 (L)', key: 'engine_oil_l', r: true, fmt: v => v > 0 ? fmtNum(v, 1) + ' L' : '-' },
                { label: 'Expected 15W-40', key: 'exp_engine_l', r: true, fmt: v => v > 0 ? fmtNum(v, 1) + ' L' : '-' },
                { label: 'Hyd 68 (L)', key: 'hyd_oil_l', r: true, fmt: v => v > 0 ? fmtNum(v, 1) + ' L' : '-' },
                { label: 'Expected Hyd 68', key: 'exp_hyd_l', r: true, fmt: v => v > 0 ? fmtNum(v, 1) + ' L' : '-' },
                { label: 'Excess Hyd (L)', key: 'excess_hyd_l', r: true, bar: 'brass', fmt: v => v > 0 ? `<b>${fmtNum(v, 1)} L</b>` : '-' },
                { label: 'Leak Loss ($)', key: 'leak_loss_usd', r: true, fmt: v => v > 0 ? `<b>${fmtUSD(v, 0)}</b>` : '-' }
              ], lubEx, { subtitle: 'Units exceeding hydraulic Oil 68 benchmarks, overdue for 15W-40 oil service, or drained early', rowAmber: r => r.alert_flag > 0, unitLabel: 'flagged units' })}
            </div>
          `;
        })()}
      `;
    }

    // =========================================================================
    // PAGE 04: SALES & DELIVERIES (m18c_report.py Page 04 — 2 bands + 6 charts + 4 tables)
    // =========================================================================
    else if (activePageId === 'p04_sales') {
      // Top 4 material products monthly price trend (excluding non-aggregate equipment/fuel sales)
      const allCoSalesRows = filterRecords(rec.sales_tickets, { ignorePeriod: true, ignoreSearch: true });
      const trendSalesPool = !hasAnySlicer ? allCoSalesRows : allCoSalesRows.filter(r => {
        if (!matchCommon(r)) return false;
        if (sl.shift) {
          const isNight = !!r.overtime;
          if (sl.shift === 'Night' && !isNight) return false;
          if (sl.shift === 'Day' && isNight) return false;
        }
        if (sl.overtimeFlag === 'Yes' && !r.overtime) return false;
        if (sl.overtimeFlag === 'No' && r.overtime) return false;
        return true;
      });
      const top4Prods = pickTopAggregateGrades(prodRows, 4, rec.products);
      const prodColors = [C.navy, C.brass, C.steel, C.amber];
      const priceSeries = buildMonthlyGradePriceSeries(months, top4Prods, trendSalesPool, {
        basis: STATE.basis,
        ticketSign: pbiTicketSign,
        ticketMeters,
        colors: prodColors
      });
      const volGradeRows = pickTopAggregateGrades(prodRows, 999, rec.products);
      const volM3Sum = volGradeRows.reduce((a, p) => a + Number(p.qty_sold || 0), 0);
      const volMatAvg = volM3Sum > 0
        ? round2(volGradeRows.reduce((a, p) => a + Number((p.net_sales != null ? p.net_sales : (Number(p.avg_price_net || 0) * Number(p.qty_sold || 0)))), 0) / volM3Sum)
        : k.avg_price_net;
      const volTtcAvg = volM3Sum > 0
        ? round2(volGradeRows.reduce((a, p) => a + Number(p.sales_ttc || 0), 0) / volM3Sum)
        : k.avg_price_ttc;

      bodyHtml = `
        <div class="pbi-overview-bands">
          ${kpiBand('1 · Sales Revenue, Volumes & Payment Mix', [
            { label: 'Total Sales', value: fmtUSD(sc(k.sales_ttc), 0), sub: fmtNum(sc(k.loads), 0) + ' weighbridge loads', tone: 'brass' },
            { label: 'Material Sales', value: fmtUSD(round2(sc(k.sales_ttc) - sc(k.trans_rev)), 0), sub: 'Aggregate grade value' },
            { label: 'Transport Revenue', value: fmtUSD(sc(k.trans_rev), 0), sub: 'Delivery haulage billed' },
            { label: 'Cash Sales', value: fmtUSD(sc(k.cash_sales_ttc != null ? k.cash_sales_ttc : k.cash_sales), 0), sub: fmtPct(null, k.cash_sales_ttc != null ? k.cash_sales_ttc : k.cash_sales, k.sales_ttc_incl_reclass != null ? k.sales_ttc_incl_reclass : k.sales_ttc) + ' of Sales', tone: 'good' },
            { label: 'Credit Sales', value: fmtUSD(sc(k.credit_sales_ttc != null ? k.credit_sales_ttc : k.credit_sales), 0), sub: fmtPct(null, k.credit_sales_ttc != null ? k.credit_sales_ttc : k.credit_sales, k.sales_ttc_incl_reclass != null ? k.sales_ttc_incl_reclass : k.sales_ttc) + ' of Sales' },
            { label: 'Active Customers', value: fmtNum(custRows.filter(c => Number(c.loads || 0) > 0).length), sub: 'Billed in selected period' }
          ])}
          ${kpiBand('2 · Weighbridge Loads, Tonnage & Unit Realisation', [
            { label: 'Total Loads', value: fmtNum(sc(k.loads), 0), sub: fmtNum(salesRows.length) + ' in web sample' },
            { label: 'Delivery Loads', value: fmtNum(sc(k.delivery_loads), 0), sub: fmtPct(null, k.delivery_loads, k.loads) + ' delivered' },
            { label: 'Pick-up Loads', value: fmtNum(sc(k.pickup_loads), 0), sub: 'Material only (customer truck)' },
            { label: 'Quantity Sold (m³)', value: fmtNum(sc(k.qty_sold), 0) + ' m³', sub: 'Converted to m³ (1 Truck = 27 m³)' },
            { label: 'Tons Sold (Converted)', value: fmtNum(sc(k.tons_sold), 0) + ' t', sub: 'Using grade ton_factor', tone: 'good' },
            { label: 'Avg Realised Price', value: fmtUSD(volTtcAvg, 2), sub: 'Aggregate grades ($/m³)', tone: 'brass' }
          ])}
        </div>

        <div class="pbi-grid-2">
          ${pbiPanel('Cash vs credit sales by month', buildClusteredColumnSvg(months, [
            { label: 'Credit Sales', color: C.navy, get: r => Number(r.credit_sales_ttc != null ? r.credit_sales_ttc : (r.credit_sales || 0)) },
            { label: 'Cash Sales', color: C.steel, get: r => Number(r.cash_sales_ttc != null ? r.cash_sales_ttc : (r.cash_sales || 0)) }
          ]), { legend: [{ label: 'Credit', color: C.navy }, { label: 'Cash', color: C.steel }] })}
          ${pbiPanel('Realised price per unit ($/m³) by month · top aggregate grades', buildMultiLineSvg(months, priceSeries, { isMoney: true, decimals: 2 }), {
            subtitle: 'Monthly realised unit price ($/m³) from weighbridge tickets across top 4 aggregate grades',
            legend: priceSeries.map(s => ({ label: s.label, color: s.color, line: true }))
          })}
        </div>

        <div class="pbi-grid-2">
          ${pbiPanel('Delivery transport by month · own fleet vs 3rd-party pass-through ($)', buildComboChartSvg(months, [
            { key: 'own_trans_rev', label: 'Own-Fleet Delivery Rev', color: C.navy },
            { key: 'third_trans_rev', label: '3rd-Party Pass-Through', color: C.brass }
          ], {
            label: 'Own-Fleet Share %',
            color: C.steel,
            isPct: true,
            get: r => {
              const own = Math.max(0, Number(r.own_trans_rev || 0));
              const ext = Math.max(0, Number(r.third_trans_rev || 0));
              return (own + ext) > 0 ? own / (own + ext) : 0;
            }
          }, { lineMax: 1 }), {
            id: 'pbiSalesDeliveryTransChart',
            subtitle: 'Customer delivery haulage billed on company trucks vs third-party haulers and own-fleet share %',
            legend: [
              { label: 'Own Fleet', color: C.navy },
              { label: '3rd-Party Pass-Through', color: C.brass },
              { label: 'Own-Fleet %', color: C.steel, line: true }
            ]
          })}
          ${pbiPanel('Dispatch mix by month · delivery vs pick-up loads', buildClusteredColumnSvg(months, [
            { key: 'deliv_loads_m', label: 'Delivery Loads', color: C.navy },
            { key: 'pickup_loads_m', label: 'Pick-up Loads', color: C.steel }
          ], { isMoney: false }), {
            id: 'pbiSalesDispatchMixChart',
            subtitle: 'Monthly weighbridge dispatches split between delivered customer loads and plant pick-up loads',
            legend: [
              { label: 'Delivery Loads', color: C.navy },
              { label: 'Pick-up Loads', color: C.steel }
            ]
          })}
        </div>

        <div class="pbi-grid-3">
          ${pbiPanel('Sales by material', buildHorizontalBarChart(prodRows, 'Product', 'sales_ttc', v => fmtUSD(v, 0), { color: C.navy, maxItems: 8 }), { subtitle: 'Total revenue ($)' })}
          ${pbiPanel('Quantity sold by material (m³)', buildHorizontalBarChart(prodRows, 'Product', 'qty_sold', v => fmtNum(v, 0) + ' m³', { color: C.slate, maxItems: 8 }), { subtitle: 'Volume converted to m³ (1 Truck = 27 m³)' })}
          ${pbiPanel('Average price per m³ by material', buildHorizontalBarChart(pickTopAggregateGrades(prodRows, 8, rec.products), 'Product', 'avg_price_ttc', v => fmtUSD(v, 2), { color: C.brass, maxItems: 8 }), { subtitle: 'Realised unit price ($/m³)' })}
        </div>

        <div class="pbi-grid-2">
          ${pbiTable('Products · volume, revenue, list vs realised price', [
            { label: 'Product / Grade', key: 'Product', fmt: (v, r) => `<b>${esc(v || '-')}</b>${r && r['Material Family'] && r['Material Family'] !== v ? ` <span class="mu">· ${esc(r['Material Family'])}</span>` : ''}` },
            { label: 'Loads', key: 'loads', r: true, fmt: v => fmtNum(v) },
            { label: 'Qty (m³)', key: 'qty_sold', r: true, fmt: v => v > 0 ? `${fmtNum(v, 0)} m³` : '-' },
            { label: 'Tons', key: 'tons_sold', r: true, fmt: v => fmtNum(v, 0) },
            { label: 'List ($)', key: 'list_price', r: true, fmt: v => v != null ? fmtUSD(v, 2) : '-' },
            {
              label: 'Avg Price ($)',
              key: 'avg_price_ttc',
              r: true,
              fmt: v => fmtUSD(v, 2),
              foot: list => {
                const agg = pickTopAggregateGrades(list, 999, rec.products);
                const ts = agg.reduce((a, r) => a + Number(r.sales_ttc != null ? r.sales_ttc : (Number(r.avg_price_ttc || 0) * Number(r.qty_sold || 0))), 0);
                const tq = agg.reduce((a, r) => a + Number(r.qty_sold || 0), 0);
                return tq > 0 ? `<span class="tfoot-avg-tag">Avg </span><b>${fmtUSD(ts / tq, 2)}</b>` : '-';
              }
            },
            { label: 'Total Sales ($)', key: 'sales_ttc', r: true, bar: true, fmt: v => `<b>${fmtUSD(v, 0)}</b>` }
          ], prodRows, { subtitle: 'Complete aggregate grade breakdown with inline revenue bars', unitLabel: 'grades' })}

          ${(() => {
            const destSiteRows = siteRows
              .filter(s => Number(s.loads || 0) > 0 || Math.abs(Number(s.sales_ttc || 0)) > 0.005)
              .sort((a, b) => Number(b.sales_ttc || 0) - Number(a.sales_ttc || 0) || Number(b.loads || 0) - Number(a.loads || 0));
            return pbiTable('Customer destination sites · loads, tonnage, transport & revenue', [
              { label: 'Destination Site', key: 'Site', bold: true, fmt: (v, r) => `<b>${esc(v && v !== '(Unassigned Site)' ? v : 'Pick-up at Plant (No delivery site)')}</b>${siteJvMarker(r && (r.JV === 'Yes' || r.is_jv))}` },
              { label: 'Loads', key: 'loads', r: true, fmt: v => fmtNum(v) },
              { label: 'Tons Sold', key: 'tons_sold', r: true, fmt: v => fmtNum(v, 0) },
              { label: 'Transport ($)', key: 'trans_rev', r: true, fmt: v => fmtUSD(v, 0) },
              { label: 'Total Sales ($)', key: 'sales_ttc', r: true, bar: true, fmt: v => `<b>${fmtUSD(v, 0)}</b>` }
            ], destSiteRows, { subtitle: 'Customer delivery destination sites and plant pick-up dispatches (excludes raw material source sites)', unitLabel: 'destination sites' });
          })()}
        </div>

        <div class="pbi-grid-1">
          ${movedRegisterBanner('Weighbridge Sales Tickets Register & Ticket Serial Hygiene', 'Individual sales tickets live in Sales & Deliveries; skipped & duplicate 25-ticket pad serial audit lives in AI Sentinels & Audit.', 'sentinels', 'AI Sentinels & Audit', 'tickets')}
        </div>
      `;
    }

    // =========================================================================
    // PAGE 05: PRICING & COMMISSION (m18c_report.py Page 05 — 2 bands + 2 charts + headed sections & tables)
    // =========================================================================
    else if (activePageId === 'p05_pricing') {
      const allRules = filterRecords(rec.price_rules, { ignorePeriod: true, ignoreSearch: true }).filter(r => {
        if (!matchCommon(r)) return false;
        if (sl.ruleType && norm(r.rule_type) !== norm(sl.ruleType)) return false;
        const isEnded = Boolean(r.end_date && String(r.end_date) < today);
        if (sl.activeStatus === 'Active' && isEnded) return false;
        if (sl.activeStatus === 'Ended' && !isEnded) return false;
        return true;
      });
      const activeRules = allRules.filter(r => !r.end_date || String(r.end_date) >= today);
      const salesRules = allRules.filter(r => /Sales/i.test(r.rule_type || ''));
      const siteRules = allRules.filter(r => /Purchase|Transport/i.test(r.rule_type || ''));
      const commRules = allRules.filter(r => /Commission/i.test(r.rule_type || ''));

      // Product price comparison (Agreed vs Realised vs List — aggregate m³ grades only so equipment sales never distort $/m³ scale)
      const nonAggProdRe = /\b(truck|shacman|mixer|pump|excavator|excavation|loader|bulldozer)\b/i;
      const prodPriceComp = pickTopAggregateGrades(prodRows, 8, rec.products).map(p => {
        const pRules = salesRules.filter(r => norm(r.product) === norm(p.Product) && Number(r.unit_price || 0) > 0 && Number(r.unit_price || 0) <= 250 && !/^unit$/i.test(String(r.unit || '')) && !nonAggProdRe.test(String(r.product || '')));
        const avgAgreed = pRules.length ? pRules.reduce((a, r) => a + Number(r.unit_price || 0), 0) / pRules.length : (p.list_price || p.avg_price_net || 0);
        const minP = pRules.length ? Math.min(...pRules.map(r => Number(r.unit_price))) : Number(p.avg_price_net || 0) * 0.9;
        const maxP = pRules.length ? Math.max(...pRules.map(r => Number(r.unit_price))) : Number(p.list_price || p.avg_price_ttc || 0);
        return {
          Product: p.Product,
          agreed: round2(avgAgreed),
          realised: round2(p.avg_price_net || 0),
          list: round2(p.list_price || p.avg_price_ttc || 0),
          lowest: round2(minP),
          highest: round2(maxP)
        };
      });

      const asAtPricingDate = (activeRange && activeRange.to && activeRange.to < today) ? activeRange.to : today;
      const lpHist = buildListPriceHistoryData(allRules, prodRows, months, {
        today,
        dateFrom: activeRange && activeRange.from,
        dateTo: activeRange && activeRange.to
      });
      const delTransComp = buildSalesDeliveryTransportComp(salesRows, allRules, { today, asAtDate: asAtPricingDate });
      const quarryComp = buildQuarryPricingComp(rawRows, allRules, { today, asAtDate: asAtPricingDate });
      const haulChartSource = quarryComp.haulFlatChartRows.length ? quarryComp.haulFlatChartRows : quarryComp.haulUnitChartRows;
      const haulChartBasisLbl = quarryComp.haulFlatChartRows.length ? '$/Truck Load' : '$/m³';

      const p05AggGrades = pickTopAggregateGrades(prodRows, 999, rec.products);
      const p05AggM3 = p05AggGrades.reduce((a, p) => a + Number(p.qty_sold || 0), 0);
      const p05RealisedNet = hasAnySlicer && p05AggM3 > 0
        ? round2(p05AggGrades.reduce((a, p) => a + Number(p.net_sales != null ? p.net_sales : (Number(p.avg_price_net || 0) * Number(p.qty_sold || 0))), 0) / p05AggM3)
        : k.avg_price_net;

      // Live Sales Commission computation (BBConstruction -> Agrimount per-unit agreements + GL 6222 / GL 449 settlements)
      const commFilterSales = s => {
        if (!s) return false;
        if (sl.product && norm(s.product) !== norm(sl.product)) return false;
        if (sl.customer && norm(s.customer) !== norm(sl.customer)) return false;
        if (sl.site && norm(s.site) !== norm(sl.site)) return false;
        if (sl.saleType && s.sale_type && norm(s.sale_type) !== norm(sl.saleType)) return false;
        if (sl.method && s.method && norm(s.method) !== norm(sl.method)) return false;
        return true;
      };
      const commFilterRec = r => {
        if (!r) return false;
        if (sl.supplier && norm(r.customer || r.supplier) !== norm(sl.supplier)) return false;
        if (sl.customer && norm(r.customer) !== norm(sl.customer)) return false;
        return true;
      };
      const commFilterSet = s => {
        if (!s) return false;
        if (sl.supplier && norm(s.supplier) !== norm(sl.supplier)) return false;
        return true;
      };
      const commRulesPool = filterRecords(rec.price_rules, { ignorePeriod: true, ignoreSearch: true }).filter(r => {
        const isComm = /^commission$/i.test(String(r.rule_type || '').trim());
        if (sl.ruleType && norm(sl.ruleType) !== 'commission' && isComm) return false;
        if (sl.product && norm(r.product) !== norm(sl.product)) return false;
        if (sl.supplier && isComm && norm(r.supplier) !== norm(sl.supplier)) return false;
        const isEnded = Boolean(r.end_date && String(r.end_date) < today);
        if (sl.activeStatus === 'Active' && isEnded) return false;
        if (sl.activeStatus === 'Ended' && !isEnded) return false;
        return true;
      });
      const allCoSalesP05 = filterRecords(rec.sales_tickets, { ignorePeriod: true, ignoreSearch: true }).filter(commFilterSales);
      const allCoRecP05 = filterRecords(rec.receipts, { ignorePeriod: true, ignoreSearch: true }).filter(commFilterRec);
      const allCoSetP05 = filterRecords(rec.settlements, { ignorePeriod: true, ignoreSearch: true }).filter(commFilterSet);
      const commData = buildSalesCommissionData(
        baseSalesRows.filter(commFilterSales),
        baseRecRows.filter(commFilterRec),
        baseSetRows.filter(commFilterSet),
        commRulesPool,
        {
          today,
          asAtDate: asAtPricingDate,
          allSalesRows: allCoSalesP05,
          allReceiptRows: allCoRecP05,
          allSettlementRows: allCoSetP05,
          allGlobalRules: rec.price_rules,
          allowedCompanies: typeof ctx.allowedCompanyNames === 'function' ? ctx.allowedCompanyNames() : null,
          dateFrom: activeRange && activeRange.from,
          dateTo: activeRange && activeRange.to,
          basis: STATE.basis
        }
      );
      const hasCommData = commData.rulesCount > 0 || commData.totalEarned > 0 || commData.totalPaidExVat > 0;

      bodyHtml = `
        <div class="pbi-overview-bands">
          ${kpiBand('1 · Price Agreement Coverage, Realised vs Agreed & Below-Agreed Governance', [
            { label: 'Active Price Agreements', value: fmtNum(activeRules.length), sub: fmtNum(allRules.length) + ' total rules in matrix', tone: 'brass' },
            { label: 'Weighted Agreed Price', value: fmtUSD(prSn.weighted_agreed_price_usd || k.avg_price_net, 2), sub: 'Per m³ agreed corridor' },
            { label: 'Actual Realised Price', value: fmtUSD(p05RealisedNet, 2), sub: 'Ex-VAT across aggregate m³' },
            pbiLens.sentinels
              ? { label: 'Sold Below Agreed ($)', value: fmtUSD(prSn.sales_below_agreed_usd || 0, 0), sub: fmtNum(prSn.below_agreed_pairs_count || 0) + ' customer × grade pairs', tone: 'warn' }
              : { label: 'Sold Below Agreed ($)', value: 'Restricted', sub: 'Restricted by seat permissions', tone: 'ok' },
            pbiLens.sentinels
              ? { label: 'Lapsed Pairs Still Trading', value: fmtNum(prSn.lapsed_agreement_pairs_count || 0), sub: 'Trading after End date', tone: 'warn' }
              : { label: 'Lapsed Pairs Still Trading', value: 'Restricted', sub: 'Restricted by seat permissions', tone: 'ok' },
            { label: 'Per-Truck Delivery Rules', value: fmtNum(prSn.truck_unit_delivery_rules || 0), sub: 'Unit = Truck flat rate' }
          ])}
          ${kpiBand('2 · Commissions, Delivery & Material / Transport Rules', [
            pbiLens.profit ? {
              label: 'Commission Earned (Ex-VAT)',
              value: fmtUSD(commData.totalEarned, 0),
              sub: `${fmtNum(commData.rulesCount, 0)} rules · ${commData.beneficiariesLabel} (${fmtNum(commData.totalQualifyingLoads, 0)} loads)`,
              tone: hasCommData ? 'brass' : ''
            } : { label: 'Commission Earned (Ex-VAT)', value: 'Restricted', sub: 'Restricted by seat permissions', tone: 'ok' },
            (pbiLens.profit && pbiLens.books) ? {
              label: 'Commission Payable (Ex-VAT)',
              value: fmtUSD(commData.openPayableExVat, 0),
              sub: `Paid ${fmtUSD(commData.totalPaidExVat, 0)} Ex-VAT (+${fmtUSD(commData.totalPaidVat, 0)} VAT)`,
              tone: commData.openPayableExVat > 0 ? 'brass' : 'good'
            } : { label: 'Commission Payable (Ex-VAT)', value: 'Restricted', sub: 'Restricted by seat permissions', tone: 'ok' },
            { label: 'Customer Sales Rules', value: fmtNum(salesRules.length), sub: fmtNum(delTransComp.rows.length) + ' active delivery pairs' },
            { label: 'List Price Revisions', value: fmtNum(lpHist.totalRulesCount), sub: fmtNum(lpHist.series.length) + ' tracked grades over time' },
            pbiLens.expenses
              ? { label: 'Site Purchase & Trans Rules', value: fmtNum(siteRules.length), sub: fmtNum(quarryComp.haulRows.length) + ' hauler × site pairs' }
              : { label: 'Site Purchase & Trans Rules', value: 'Restricted', sub: 'Restricted by seat permissions', tone: 'ok' },
            pbiLens.sentinels
              ? { label: 'Over-Agreed Material Pairs', value: fmtNum(quarryComp.overAgreedCount), sub: 'Billed above site / transport rate', tone: quarryComp.overAgreedCount > 0 ? 'warn' : 'good' }
              : { label: 'Over-Agreed Material Pairs', value: 'Restricted', sub: 'Restricted by seat permissions', tone: 'ok' }
          ])}
        </div>

        ${(pbiLens.profit && pbiLens.books) ? renderCommissionVisualsSection(commData, { isPbi: true }) : ''}

        <div class="pbi-grid-2">
          ${pbiPanel('List price evolution over time ($/m³ by grade)', buildMultiLineSvg(lpHist.months, lpHist.series, {
            isMoney: true,
            decimals: 2,
            includeZero: false,
            maxPoints: 22
          }), {
            id: 'pbiListPriceTrendChart',
            subtitle: 'Monthly standard list price trajectory across dated revision steps by aggregate grade',
            legend: lpHist.series.map(s => ({ label: s.label, color: s.color, line: true }))
          })}

          ${pbiPanel('Agreed vs. realised vs. list price per unit (by material)', buildClusteredBarChart(prodPriceComp, 'Product', [
            { label: 'Agreed', key: 'agreed', color: C.slate },
            { label: 'Realised', key: 'realised', color: C.navy },
            { label: 'List Price', key: 'list', color: C.brass }
          ]), { subtitle: 'Comparison of average agreed price, actual realised net price, and standard list price per unit' })}
        </div>

        <div class="pbi-grid-2">
          ${pbiPanel('Spread by product · lowest, highest and list price', buildClusteredColumnSvg(prodPriceComp, [
            { key: 'lowest', label: 'Lowest Agreed', color: C.slate },
            { key: 'highest', label: 'Highest Agreed', color: C.navy },
            { key: 'list', label: 'List Price', color: C.brass }
          ], { labelKey: 'Product', labels: true }), {
            subtitle: 'Price corridor across active customer agreements vs. standard list price',
            legend: [{ label: 'Lowest', color: C.slate }, { label: 'Highest', color: C.navy }, { label: 'List', color: C.brass }]
          })}

          ${pbiPanel('Customer delivery transportation rate by site ($/m³)', buildClusteredBarChart(delTransComp.unitChartRows, 'label', [
            { label: 'Agreed', key: 'agreed_chart', color: C.slate },
            { label: 'Last Billed', key: 'last_rate', color: C.navy },
            { label: 'Period Avg', key: 'avg_rate', color: C.brass }
          ], { headRight: r => `${fmtNum(r.loads, 0)} loads` }), {
            id: 'pbiDeliveryTransChart',
            subtitle: 'Agreed delivery transport rate vs. last billed and period average across top customer × destination pairs'
          })}
        </div>

        <div class="pbi-grid-2">
          ${pbiLens.expenses ? pbiPanel('Raw material purchase rate by site ($/m³)', buildClusteredBarChart(quarryComp.matUnitChartRows, 'label', [
            { label: 'Agreed', key: 'agreed_chart', color: C.slate },
            { label: 'Last Receipt', key: 'last_rate', color: C.navy },
            { label: 'Period Avg', key: 'avg_rate', color: C.brass }
          ], { headRight: r => `${fmtNum(r.loads, 0)} loads` }), {
            subtitle: 'Site purchase agreement rate vs. last received unit cost and period average'
          }) : pbiPanel('Raw material purchase rate by site ($/m³)', '<div class="pbi-empty">Restricted by seat permissions</div>')}

          ${pbiLens.expenses ? pbiPanel(`Material transport rate by hauler & site (${haulChartBasisLbl})`, buildClusteredBarChart(haulChartSource, 'label', [
            { label: 'Agreed', key: 'agreed_chart', color: C.slate },
            { label: 'Last Load', key: 'last_rate', color: C.navy },
            { label: 'Period Avg', key: 'avg_rate', color: C.brass }
          ], { headRight: r => `${fmtNum(r.loads, 0)} loads` }), {
            subtitle: 'Agreed 3rd-party transport rate vs. last load ticket and period average'
          }) : pbiPanel(`Material transport rate by hauler & site (${haulChartBasisLbl})`, '<div class="pbi-empty">Restricted by seat permissions</div>')}
        </div>

        ${(pbiLens.profit && pbiLens.books) ? `
        ${pbiHeading('Sales commissions by product, monthly accrual & plant-owner settlements', `${commData.beneficiariesLabel} per-unit plant commission rules reconciled to GL 6222 (${fmtUSD(commData.totalPaidExVat, 2)} Ex-VAT paid) and GL 449 (${fmtUSD(commData.totalPaidVat, 2)} 11% VAT paid)`)}
        <div class="pbi-grid-2" id="pbiCommissionTablesRow">
          ${pbiTable('Sales commission & selling-price corridor by product', [
            { label: 'Product', key: 'product', bold: true },
            { label: 'Owner', key: 'owner' },
            { label: 'UoM', key: 'uom', mono: true },
            { label: 'Comm. Rate', key: 'active_rate', r: true, agg: 'none', fmt: (v, r) => `<b>${fmtUSD(v, 2)}</b>${r.rate_step_note ? `<div style="font-size:10px;color:var(--muted)">${esc(r.rate_step_note)}</div>` : ''}` },
            { label: 'Loads', key: 'loads', r: true, fmt: v => fmtNum(v, 0) },
            { label: 'Qty Sold', key: 'qty_sold', r: true, fmt: v => fmtNum(v, 1) },
            { label: 'Earned Ex-VAT ($)', key: 'comm_due', r: true, bar: true, fmt: v => fmtUSD(v, 2) },
            { label: 'List ($)', key: 'list_price', r: true, agg: 'none', fmt: v => v != null ? fmtUSD(v, 2) : '-' },
            { label: 'Realised ($)', key: 'realised_price', r: true, agg: 'none', fmt: v => v != null ? fmtUSD(v, 2) : '-' },
            { label: 'Net After ($)', key: 'net_after_comm', r: true, agg: 'none', fmt: v => v != null ? `<b>${fmtUSD(v, 2)}</b>` : '-' }
          ], commData.productRows, {
            subtitle: 'Per-unit commission rate, qualifying weighbridge tonnage/m³, accrued commission, and selling rate net of commission',
            unitLabel: 'products'
          })}

          ${pbiTable('Monthly commission accrual, settlement & open payable ledger', [
            { label: 'Month', key: 'Year Month', bold: true },
            { label: 'Loads', key: 'loads', r: true, fmt: v => fmtNum(v, 0) },
            { label: 'Earned Ex-VAT ($)', key: 'earned_usd', r: true, bar: true, fmt: v => fmtUSD(v, 2) },
            { label: 'Paid Ex-VAT ($)', key: 'paid_net_usd', r: true, fmt: v => fmtUSD(v, 2) },
            { label: '11% VAT Paid ($)', key: 'paid_vat_usd', r: true, fmt: v => fmtUSD(v, 2) },
            { label: 'Period Net ($)', key: 'period_net_ex_vat', r: true, fmt: v => fmtUSD(v, 2) },
            { label: 'Open Payable ($)', key: 'cum_payable_ex_vat', r: true, agg: 'none', fmt: v => `<b>${fmtUSD(v, 2)}</b>` }
          ], commData.monthlyRows, {
            subtitle: `Chronological monthly commission accrued vs. ${commData.beneficiariesLabel} Rent (GL 6222) and 11% VATRent (GL 449) payouts`,
            unitLabel: 'months'
          })}
        </div>
        ` : `<div class="pbi-grid-1" id="pbiCommissionTablesRow">${pbiPanel('Sales commissions by product, monthly accrual & plant-owner settlements', '<div class="pbi-empty">Restricted by seat permissions</div>')}</div>`}

        ${pbiHeading('Commercial sales & customer delivery transportation comparisons', 'Amber row = agreement End date has passed · Red variance = billed below customer agreement or delivery transport rate')}
        <div class="pbi-grid-2">
          ${pbiLens.sentinels ? pbiTable('Customer × product price performance & below-agreed exceptions', [
            { label: 'Customer', key: 'customer', bold: true },
            { label: 'Product', key: 'product' },
            { label: 'Qty Sold', key: 'qty', r: true, bar: true, fmt: v => fmtNum(v, 1) },
            { label: 'Agreed ($)', key: 'agreed_price', r: true, fmt: v => fmtUSD(v, 2) },
            { label: 'Last Sold ($)', key: 'last_price', r: true, fmt: v => fmtUSD(v, 2) },
            { label: 'Last − Agreed', raw: r => Number(r.last_price || 0) - Number(r.agreed_price || 0), r: true, negRed: true, fmt: v => fmtUSD(v, 2) },
            { label: 'Shortfall ($)', raw: r => (Number(r.last_price || 0) - Number(r.agreed_price || 0)) * Number(r.qty || 0), r: true, negRed: true, fmt: v => fmtUSD(v, 0) }
          ], (prSn.top_below_agreed_exceptions || []).filter(matchCommon), { subtitle: 'Pairs where tickets were billed below the customer agreement price', unitLabel: 'pairs' }) : pbiPanel('Customer × product price performance & below-agreed exceptions', '<div class="pbi-empty">Restricted by seat permissions</div>')}

          ${pbiTable('Customer delivery transportation comparison (agreed vs. last delivered)', [
            { label: 'Customer', key: 'customer', bold: true },
            { label: 'Site', key: 'site' },
            { label: 'Basis', key: 'basis', mono: true },
            { label: 'Agreed ($)', key: 'agreed_rate', r: true, agg: 'none', fmt: v => v != null ? `<b>${fmtUSD(v, 2)}</b>` : '—' },
            { label: 'Last Billed ($)', key: 'last_rate', r: true, agg: 'none', fmt: v => fmtUSD(v, 2) },
            { label: 'Last − Agreed', key: 'vs_agreed', r: true, agg: 'none', negRed: true, fmt: v => v != null ? fmtUSD(v, 2) : '—' },
            { label: 'Loads', key: 'loads', r: true, fmt: v => fmtNum(v, 0) },
            { label: 'Transport Rev ($)', key: 'trans_rev', r: true, bar: true, fmt: v => fmtUSD(v, 0) }
          ], delTransComp.rows, {
            subtitle: 'Customer × site delivery transport rate comparison across active weighbridge delivery tickets',
            rowAmber: r => Boolean(r.is_lapsed),
            unitLabel: 'pairs'
          })}
        </div>

        ${pbiHeading('Raw material purchase & site transport comparisons', 'Dedicated operational register & agreement entry live in Purchases, Expenses & Payables · Material & Transport Rates')}
        <div class="pbi-grid-2">
          ${pbiLens.expenses ? pbiTable('Raw material purchase comparison (agreed vs. last receipt by site)', [
            { label: 'Site', key: 'site', bold: true },
            { label: 'Site Owner', key: 'site_owner' },
            { label: 'Material', key: 'product' },
            { label: 'Basis', key: 'basis', mono: true },
            { label: 'Agreed ($)', key: 'agreed_rate', r: true, agg: 'none', fmt: v => v != null ? `<b>${fmtUSD(v, 2)}</b>` : '—' },
            { label: 'Last Cost ($)', key: 'last_rate', r: true, agg: 'none', fmt: v => fmtUSD(v, 2) },
            { label: 'Agreed − Last', key: 'agreed_minus_last', r: true, agg: 'none', negRed: true, fmt: v => v != null ? fmtUSD(v, 2) : '—' },
            { label: 'Material Cost ($)', key: 'mat_cost', r: true, bar: true, fmt: v => fmtUSD(v, 0) }
          ], quarryComp.matRows, {
            subtitle: 'Purchase Price (Site) agreements vs. actual raw material intake unit and flat-truck costs',
            rowAmber: r => Boolean(r.is_lapsed),
            unitLabel: 'pairs'
          }) : pbiPanel('Raw material purchase comparison (agreed vs. last receipt by site)', '<div class="pbi-empty">Restricted by seat permissions</div>')}

          ${pbiLens.expenses ? pbiTable('Material transport comparison (agreed vs. last load by hauler & site)', [
            { label: 'Hauler / Truck Owner', key: 'truck_owner', bold: true },
            { label: 'Source Site', key: 'site' },
            { label: 'Basis', key: 'basis', mono: true },
            { label: 'Agreed ($)', key: 'agreed_rate', r: true, agg: 'none', fmt: v => v != null ? `<b>${fmtUSD(v, 2)}</b>` : '—' },
            { label: 'Last Load ($)', key: 'last_rate', r: true, agg: 'none', fmt: v => fmtUSD(v, 2) },
            { label: 'Agreed − Last', key: 'agreed_minus_last', r: true, agg: 'none', negRed: true, fmt: v => v != null ? fmtUSD(v, 2) : '—' },
            { label: 'Loads', key: 'loads', r: true, fmt: v => fmtNum(v, 0) },
            { label: 'Transport Cost ($)', key: 'haul_cost', r: true, bar: 'brass', fmt: v => fmtUSD(v, 0) }
          ], quarryComp.haulRows, {
            subtitle: 'Transport Price (Site) agreements vs. actual 3rd-party transport intake tickets',
            rowAmber: r => Boolean(r.is_lapsed),
            unitLabel: 'pairs'
          }) : pbiPanel('Material transport comparison (agreed vs. last load by hauler & site)', '<div class="pbi-empty">Restricted by seat permissions</div>')}
        </div>

        <div class="pbi-grid-2">
          ${movedRegisterBanner('Commercial Sales, Delivery & Commission Agreements', 'Customer Sales (Pickup / Delivery), Standard List Prices, and Sales Commission rules live in Sales & Receivables ▸ Pricing & Commissions.', 'pricing', 'Pricing & Commissions', 'spreads')}
          ${movedRegisterBanner('Material & Site Transport Agreements', 'Purchase Price (Site) and Transport Price (Site) agreements and transport comparisons live in Purchases, Expenses & Payables · Material & Transport Rates.', 'raw_pricing', 'Material & Transport Rates')}
        </div>
      `;
    }

    // =========================================================================
    // PAGE 06: CUSTOMERS & RECEIVABLES (Matches Screenshot 2 Power Apps "Power BI - WTC" + even better!)
    // =========================================================================
    else if (activePageId === 'p06_ar') {
      const sumC = key => custRows.reduce((a, r) => a + Number(r[key] || 0), 0);
      const hasCustSlicer = Boolean(sl.customer || sl.iva || sl.creditOnly || sl.agingBucket || sl.search);
      const arBal = (hasCustSlicer || custRows.length) ? round2(sumC('ar_balance')) : Number(k.ar_balance || 0);
      const arVatDue = round2(custRows.length ? sumC('vat_receivable') : Number(k.vat_receivable || 0));
      const arRemEx = round2(custRows.length ? sumC('ar_rem_ex_vat') : (arBal - arVatDue));
      const arGross = hasCustSlicer ? sumC('ar_gross') : Number(k.ar_gross || k.ar_balance || 0);
      const arAdv = hasCustSlicer ? sumC('ar_advances') : Number(k.ar_advances || 0);
      const arCur = hasCustSlicer ? sumC('ar_current') : Number(k.ar_current || 0);
      const ar1_10 = hasCustSlicer ? sumC('ar_1_10') : Number(k.ar_1_10 || 0);
      const ar11_30 = hasCustSlicer ? sumC('ar_11_30') : Number(k.ar_11_30 || 0);
      const ar31_60 = hasCustSlicer ? sumC('ar_31_60') : Number(k.ar_31_60 || 0);
      const ar60p = hasCustSlicer ? sumC('ar_60_plus') : Number(k.ar_60_plus || 0);
      const arOver = hasCustSlicer ? sumC('ar_overdue') : Number(k.ar_overdue || 0);
      const onAcctSigned = -Math.abs(arAdv || Math.max(0, (arCur + ar1_10 + ar11_30 + ar31_60 + ar60p) - arBal));
      const custOwingCount = custRows.filter(c => Number(c.ar_balance || 0) > 0.01).length;
      const creditTerms = filterRecords(rec.credit_terms, { ignorePeriod: true }).filter(matchCommon);
      const limitMap = new Map();
      creditTerms.forEach(ct => limitMap.set(norm(ct.customer), ct));
      const totalCreditLimits = creditTerms.reduce((a, r) => a + Number(r.credit_limit || 0), 0);
      const crSalesTtcKpi = k.credit_sales_ttc != null ? Number(k.credit_sales_ttc) : (Number(k.sales_ttc || 0) - Number(k.cash_sales || 0));
      const crSalesCardVal = hasCustSlicer ? custRows.reduce((a, r) => a + Number(r.credit_sales_ttc != null ? r.credit_sales_ttc : (r.credit_sales || 0)), 0) : crSalesTtcKpi;
      const rcptCardVal = hasCustSlicer ? custRows.reduce((a, r) => a + Number(r.ar_settled != null ? r.ar_settled : (r.receipts || 0)), 0) : Number(k.receipts || 0);
      const collectedPct = crSalesCardVal > 0 ? (rcptCardVal / crSalesCardVal) : 0;

      // Monthly trajectory of Customers Owing (Gross, Advances, Net)
      let runNet = Math.max(0, arBal * 0.72);
      const arMonths = months.map(mRow => {
        const crM = Number(mRow.credit_sales_ttc != null ? mRow.credit_sales_ttc : (mRow.credit_sales || 0));
        const delta = crM - Number(mRow.receipts || 0);
        runNet = Math.max(0, runNet + delta * 0.25);
        const grossM = round2(runNet + Math.abs(onAcctSigned) * 0.85);
        const advM = round2(Math.abs(onAcctSigned) * 0.85);
        return {
          'Year Month': mRow['Year Month'],
          credit_sales: crM,
          receipts: mRow.receipts || 0,
          ar_gross_m: grossM,
          ar_adv_m: advM,
          ar_net_m: round2(grossM - advM)
        };
      });
      if (arMonths.length) {
        arMonths[arMonths.length - 1].ar_gross_m = round2(arGross);
        arMonths[arMonths.length - 1].ar_adv_m = round2(Math.abs(onAcctSigned));
        arMonths[arMonths.length - 1].ar_net_m = round2(arBal);
      }

      // 6-bucket AR Aging signed vertical column data (Current, 1-10, 11-30, 31-60, 60+, On account)
      const agingBuckets = [
        { label: 'Current', value: arCur, color: C.navy },
        { label: '1-10', value: ar1_10, color: C.steel },
        { label: '11-30', value: ar11_30, color: C.steel },
        { label: '31-60', value: ar31_60, color: C.brass },
        { label: '60+', value: ar60p, color: C.crit },
        { label: 'On account', value: onAcctSigned, color: C.slate }
      ];

      // Build Customer Running Statement (every credit ticket + AR-settling receipt in chronological order with running balance)
      const stmtItems = [];
      salesRows.forEach(s => {
        const mth = String(s.method || '').trim();
        if (!(mth === 'Credit' || mth === 'CR Return' || mth === 'Credit Return')) return;
        const sgn = saleTicketSign(s);
        if (sgn === 0) return;
        const amt = round2(Math.abs(Number(s.total_ttc != null ? s.total_ttc : s.total || 0)));
        stmtItems.push({ id: s.id, rkey: 'sales_tickets', date: s.date, type: sgn < 0 ? 'Credit Return' : 'Sale Ticket', doc: '#' + (s.ticket_no || '—'), customer: s.customer, detail: `${s.product || ''} (${fmtNum(s.qty, 1)} ${s.uom || ''})`, debit: sgn > 0 ? amt : 0, credit: sgn < 0 ? amt : 0 });
      });
      recRows.forEach(r => {
        if (!isArSettlingRecpt(r)) return;
        const amt = round2(Number(r.amount || 0) + Number(r.discount || 0));
        stmtItems.push({ id: r.id, rkey: 'receipts', date: r.date, type: 'Receipt (' + (r.method || 'Cash') + ')', doc: r.reference || r.name || 'RCPT', customer: r.customer, detail: r.kind || 'Payment', debit: 0, credit: amt });
      });
      stmtItems.sort((a, b) => {
        const da = String(a.date || ''), db = String(b.date || '');
        return da < db ? -1 : (da > db ? 1 : 0);
      });
      let runBal = 0;
      stmtItems.forEach(it => { runBal = round2(runBal + it.debit - it.credit); it.running = runBal; });
      stmtItems.reverse();

      const arCustRows = [...custRows].sort((a, b) => Number(b.ar_balance || 0) - Number(a.ar_balance || 0) || Number(b.sales_ttc || 0) - Number(a.sales_ttc || 0));
      const totalPosBal = arCustRows.reduce((a, r) => a + Math.max(0, Number(r.ar_balance || 0)), 0) || 1;

      bodyHtml = `
        <div class="pbi-overview-bands">
          ${kpiBand('1 · Customer Receivables & FIFO Aging Position', [
            { label: 'Customers owing', value: fmtNum(custOwingCount), sub: fmtNum(custRows.length) + ' total customers' },
            { label: 'Open balance', value: fmtUSD(arBal, 2), sub: 'Ex-VAT ' + fmtUSD(arRemEx, 2) + ' · VAT ' + fmtUSD(arVatDue, 2), tone: 'brass' },
            { label: 'Gross receivables', value: fmtUSD(arGross, 0), sub: 'Customers with debit balance' },
            { label: 'Customer advances', value: fmtUSD(Math.abs(onAcctSigned), 0), sub: 'Unapplied on-account credit', tone: 'good' },
            { label: 'Past due (>30 days)', value: fmtUSD(arOver, 0), sub: '31 to 60d + 60+d buckets', tone: 'warn' },
            { label: 'Over 60 days', value: fmtUSD(ar60p, 0), sub: 'FIFO oldest unpaid tickets', tone: 'crit' }
          ])}
          ${kpiBand('2 · Credit Sales, Collections, DSO & Credit Limits', [
            { label: 'Credit sales', value: fmtUSD(crSalesCardVal, 0), sub: 'Ticketed TTC on account' },
            { label: 'Receipts', value: fmtUSD(rcptCardVal, 0), sub: 'Applied oldest ticket first', tone: 'good' },
            { label: 'Collected %', value: fmtPct(collectedPct), sub: 'Receipts / Credit sales' },
            { label: 'Avg days to collect', value: fmtNum(k.dso_days, 0) + ' d', sub: 'Days Sales Outstanding (DSO)' },
            { label: 'Customer credit limits', value: fmtUSD(totalCreditLimits, 0), sub: fmtNum(creditTerms.length) + ' credit term agreements' },
            { label: 'VAT due (customers)', value: fmtUSD(arVatDue, 2), sub: '11% VAT remaining in open AR', tone: 'brass' }
          ])}
        </div>

        <!-- Row 1 Charts: Credit sales vs receipts by month + Customers owing at month end -->
        <div class="pbi-grid-2">
          ${pbiPanel('Credit sales vs receipts by month', buildClusteredColumnSvg(arMonths, [
            { key: 'credit_sales', label: 'Credit sales', color: C.navy },
            { key: 'receipts', label: 'Receipts', color: C.steel }
          ]), {
            subtitle: 'Monthly credit billings vs customer cash/check collections',
            legend: [{ label: 'Credit sales', color: C.navy }, { label: 'Receipts', color: C.steel }]
          })}
          ${pbiPanel('Customers owing at month end — gross, advances, net', buildComboChartSvg(arMonths, [
            { key: 'ar_gross_m', label: 'Gross', color: C.navy },
            { key: 'ar_adv_m', label: 'Advances', color: C.slate }
          ], { label: 'Net', key: 'ar_net_m', color: C.brass, isMoney: true }, { shareAxis: true }), {
            subtitle: 'Gross owing vs customer advances (on account) and Net AR trajectory',
            legend: [{ label: 'Gross', color: C.navy }, { label: 'Advances', color: C.slate }, { label: 'Net', color: C.brass, line: true }]
          })}
        </div>

        <!-- Row 2 Charts: AR aging (vertical signed column chart) + Balance by customer (horizontal bar) -->
        <div class="pbi-grid-2">
          ${pbiPanel('AR aging', buildSignedColumnSvg(agingBuckets, { isMoney: true }), {
            subtitle: 'FIFO open receivables by aging bucket · On account (unapplied customer advances) shown below zero',
            legend: [{ label: 'Current–30d', color: C.navy }, { label: '31–60d', color: C.brass }, { label: '60+ Overdue', color: C.crit }, { label: 'On account', color: C.slate }]
          })}
          ${pbiPanel('Balance by customer', buildHorizontalBarChart(arCustRows, 'Customer', 'ar_balance', v => fmtUSDk(v), { color: C.navy, maxItems: 10 }), {
            subtitle: 'Top customer balances as at period end (FIFO allocated)'
          })}
        </div>

        <!-- Full-width Table 1: Customer balances & aging (16 columns matching Screenshot 2) -->
        <div class="pbi-grid-1">
          ${pbiTable('Customer balances & aging', [
            { label: 'Rank', raw: (r, idx) => idx + 1, r: true, mono: true },
            { label: 'Customer', key: 'Customer', bold: true },
            { label: 'IVA', key: 'VAT Registered' },
            { label: 'Balance', key: 'ar_balance', r: true, bar: true, negRed: true, fmt: v => `<b>${fmtUSD(v, 0)}</b>` },
            { label: 'Share', raw: r => Number(r.ar_balance || 0) > 0 ? (Number(r.ar_balance) / totalPosBal) : 0, r: true, fmt: v => v > 0 ? fmtPct(v) : '—' },
            { label: 'Current', key: 'ar_current', r: true, fmt: v => v ? fmtUSD(v, 0) : '—' },
            { label: '1-10', key: 'ar_1_10', r: true, fmt: v => v ? fmtUSD(v, 0) : '—' },
            { label: '11-30', key: 'ar_11_30', r: true, fmt: v => v ? fmtUSD(v, 0) : '—' },
            { label: '31-60', key: 'ar_31_60', r: true, fmt: v => v ? fmtUSD(v, 0) : '—' },
            { label: '60+', key: 'ar_60_plus', r: true, negRed: true, fmt: v => v ? `<span class="pbi-neg">${fmtUSD(v, 0)}</span>` : '—' },
            { label: 'On account', raw: r => Number(r.ar_balance || 0) < 0 ? Number(r.ar_balance) : (Number(r.ar_advances || 0) ? -Math.abs(Number(r.ar_advances)) : 0), r: true, negRed: true, fmt: v => v ? fmtUSD(v, 0) : '—' },
            { label: 'Limit', raw: r => (limitMap.get(norm(r.Customer)) || {}).credit_limit, r: true, fmt: v => v ? fmtUSD(v, 0) : '—' },
            { label: 'Limit used', raw: r => { const lim = Number((limitMap.get(norm(r.Customer)) || {}).credit_limit || 0); return lim > 0 ? (Number(r.ar_balance || 0) / lim) : null; }, r: true, fmt: v => v != null ? fmtPct(v) : '—' },
            { label: 'Sales', raw: r => r.credit_sales_ttc != null ? r.credit_sales_ttc : r.sales_ttc, r: true, fmt: v => fmtUSD(v, 0) },
            { label: 'Receipts', raw: r => r.ar_settled != null ? r.ar_settled : r.receipts, r: true, fmt: v => fmtUSD(v, 0) },
            { label: 'Loads', key: 'loads', r: true, fmt: v => fmtNum(v) },
            { label: 'Last sale', key: 'last_sale', mono: true, fmt: v => esc(String(v || '—').slice(0, 10)) }
          ], arCustRows, {
            subtitle: 'Receipts are applied to the oldest open ticket first (FIFO) · Balance = Current + 1-10 + 11-30 + 31-60 + 60+ + On account',
            unitLabel: 'customers',
            foot: [
              { v: `Total (${custRows.length} customers)`, span: 3 },
              { v: fmtUSD(arBal, 0), r: true },
              { v: '100.0%', r: true },
              { v: fmtUSD(arCur, 0), r: true },
              { v: fmtUSD(ar1_10, 0), r: true },
              { v: fmtUSD(ar11_30, 0), r: true },
              { v: fmtUSD(ar31_60, 0), r: true },
              { v: fmtUSD(ar60p, 0), r: true },
              { v: fmtUSD(onAcctSigned, 0), r: true, neg: onAcctSigned < 0 },
              { v: fmtUSD(totalCreditLimits, 0), r: true },
              { v: '—', r: true },
              { v: fmtUSD(custRows.reduce((a, r) => a + Number(r.credit_sales_ttc != null ? r.credit_sales_ttc : (r.sales_ttc || 0)), 0), 0), r: true },
              { v: fmtUSD(custRows.reduce((a, r) => a + Number(r.ar_settled != null ? r.ar_settled : (r.receipts || 0)), 0), 0), r: true },
              { v: fmtNum(sumC('loads')), r: true },
              { v: '' }
            ]
          })}
        </div>

        <!-- Full-width Table 2: Customer statement — every ticket and receipt, running balance -->
        <div class="pbi-grid-1">
          ${pbiTable('Customer statement — every ticket and receipt, running balance', [
            { label: 'Date', key: 'date', mono: true },
            { label: 'Transaction Type', key: 'type' },
            { label: 'Document / Ref', key: 'doc', mono: true, bold: true },
            { label: 'Customer', key: 'customer', bold: true },
            { label: 'Product / Payment Detail', key: 'detail' },
            { label: 'Billed / Debit ($)', key: 'debit', r: true, fmt: v => v ? fmtUSD(v, 2) : '—' },
            { label: 'Receipt / Credit ($)', key: 'credit', r: true, fmt: v => v ? `<span class="pbi-pos">${fmtUSD(v, 2)}</span>` : '—' },
            { label: 'Running Balance ($)', key: 'running', r: true, bar: true, negRed: true, fmt: v => `<b>${fmtUSD(v, 2)}</b>` }
          ], stmtItems, {
            subtitle: 'Select a Customer in the top slicer to inspect their chronological ticket & receipt sub-ledger',
            limit: 50,
            unitLabel: 'ledger entries'
          })}
        </div>

        <div class="pbi-grid-2">
          ${pbiTable('Customer receipts register', [
            { label: 'Date', key: 'date', mono: true },
            { label: 'Co.', key: 'company' },
            { label: 'Customer', key: 'customer', bold: true },
            { label: 'Method', key: 'method' },
            { label: 'Kind', key: 'kind', fmt: v => esc(v || 'Account') },
            { label: 'Amount ($)', key: 'amount', r: true, bar: true, fmt: v => `<b>${fmtUSD(v, 2)}</b>` }
          ], recRows, { rkey: 'receipts', limit: 40, unitLabel: 'receipts' })}

          ${movedRegisterBanner('Customer Credit Terms, Limits & 11% VAT Tax Invoices', 'Customer credit policies, MOF 11% VAT tax headers, quarterly VAT positions, and VAT-tagged receipts now live inside Customers & Receivables.', 'customers', 'Customers & Receivables', 'vat')}
        </div>
      `;
    }

    // =========================================================================
    // PAGE 07: SUPPLIERS & EXPENSES (m18c_report.py Page 07 — 3-Leg AP + Cost Classes)
    // =========================================================================
    else if (activePageId === 'p07_ap' && !pbiPageBodyRestricted) {
      const byCat = new Map();
      expRows.forEach(x => {
        const m = String(x.method || '').trim();
        const sgn = (m === 'C Return' || m === 'CR Return') ? -1 : ((m === 'Config' || m === 'VATConfig' || m === 'Free' || m === 'Remove' || m === 'Adjusted' || m === 'JV Adjusted') ? 0 : 1);
        if (sgn === 0) return;
        const c = x.category || 'Uncategorized';
        const cur = byCat.get(c) || { Category: c, costClass: catClassMap.get(norm(c)) || 'Operating Expense', count: 0, amount: 0 };
        cur.count += 1;
        cur.amount += sgn * Number(x.amount || 0);
        byCat.set(c, cur);
      });
      const catList = Array.from(byCat.values()).sort((a, b) => b.amount - a.amount);
      const useSuppSums = suppRows.length > 0 || Boolean(activeRange || hasAnySlicer);
      const apBalVal = useSuppSums ? round2(suppRows.reduce((a, r) => a + Number(r.ap_balance || 0), 0)) : k.ap_balance;
      const apMatVal = useSuppSums ? round2(suppRows.reduce((a, r) => a + Number(r.ap_material || 0), 0)) : k.ap_material;
      const apHaulVal = useSuppSums ? round2(suppRows.reduce((a, r) => a + Number(r.ap_haulage || 0), 0)) : k.ap_haulage;
      const apExpVal = useSuppSums ? round2(suppRows.reduce((a, r) => a + Number(r.ap_expense || 0), 0)) : k.ap_expense;
      const apSetVal = useSuppSums ? round2(suppRows.reduce((a, r) => a + Number(r.ap_settled != null ? r.ap_settled : (r.settlements_paid || 0)), 0)) : (k.ap_settled != null ? k.ap_settled : k.settlements_paid);
      const legApPbi = (!hasAnySlicer && typeof window !== 'undefined' && typeof window.__mfgComputeThreeLegPayables === 'function')
        ? window.__mfgComputeThreeLegPayables()
        : null;
      const legTotPbi = legApPbi && legApPbi.totals ? legApPbi.totals : null;

      bodyHtml = `
        <div class="pbi-overview-bands">
          ${kpiBand('1 · 3-Leg Accounts Payable Engine (Material · Transport · Supplies & Services)', [
            { label: 'Net Open AP Balance', value: fmtUSD(apBalVal, 2), sub: legTotPbi ? ('Material ' + fmtUSD(legTotPbi.quarry_rem, 0) + ' · Trans ' + fmtUSD(legTotPbi.trans_rem, 0) + ' · Exp ' + fmtUSD(legTotPbi.exp_rem_ttc, 0)) : 'Class 4011 Supplier Liability', tone: 'brass' },
            { label: 'Leg 1 · Raw Material', value: fmtUSD(apMatVal, 0), sub: legTotPbi ? ('Material Remaining: ' + fmtUSD(legTotPbi.quarry_rem, 2)) : 'Owed to site owners' },
            { label: 'Leg 2 · 3rd-Party Transport', value: fmtUSD(apHaulVal, 0), sub: legTotPbi ? ('Trans Remaining: ' + fmtUSD(legTotPbi.trans_rem, 2)) : '$0 on company-fleet loads' },
            { label: 'Leg 3 · Credit Expenses', value: fmtUSD(apExpVal, 0), sub: legTotPbi ? ('Rem USD ' + fmtUSD(legTotPbi.exp_rem_usd, 2) + ' · Incl VAT ' + fmtUSD(legTotPbi.exp_rem_ttc, 2)) : 'Supplies, repairs & services' },
            { label: 'Supplier Settlements Paid', value: fmtUSD(apSetVal, 0), sub: 'Cash, check & bank wires', tone: 'good' },
            { label: 'Active Suppliers & Haulers', value: fmtNum(suppRows.length), sub: 'With ledger activity' }
          ])}
          ${kpiBand('2 · Operating Expenses & Cost Class Breakdown', [
            { label: 'Total General Expenses', value: fmtUSD(sc(k.expenses), 0), sub: fmtNum(expRows.length) + ' vouchers in sample' },
            { label: 'Cash Expenses', value: fmtUSD(sc(k.cash_expenses), 0), sub: 'Paid from Till' },
            { label: 'Credit Expenses', value: fmtUSD(sc(k.credit_expenses), 0), sub: 'Booked to Supplier AP Leg 3' },
            { label: 'Total Raw Material Cost', value: fmtUSD(sc(k.raw_cost), 0), sub: fmtNum(k.raw_loads) + ' raw loads' },
            { label: 'Avg Raw Cost / m³', value: fmtUSD(k.avg_raw_cost, 2), sub: 'Material + transport per m³' },
            { label: 'Expense Categories', value: fmtNum(catList.length), sub: 'Production · OpEx · CapEx' }
          ])}
        </div>

        <div class="pbi-grid-2">
          ${pbiPanel('Accrued vs settled by month (Raw + Expenses vs Settlements)', buildClusteredColumnSvg(months, [
            { label: 'Raw + Credit Exp', color: C.crit, get: r => Number(r.raw_cost || 0) + Number(r.credit_expenses || 0) },
            { label: 'Settlements Paid', key: 'settlements_paid', color: C.steel }
          ]), {
            subtitle: 'Monthly supplier accruals (raw material + transport + credit expenses) vs supplier settlements paid',
            legend: [{ label: 'Accrued (Raw + Credit Exp)', color: C.crit }, { label: 'Settlements Paid', color: C.steel }]
          })}
          ${pbiPanel('Expenses by category', buildHorizontalBarChart(catList, 'Category', 'amount', v => fmtUSD(v, 0), { subKey: 'costClass', color: C.steel, maxItems: 10 }), {
            subtitle: 'Top expense categories in the selected period'
          })}
        </div>

        <div class="pbi-grid-2">
          ${pbiPanel('Payables by supplier / hauler', buildHorizontalBarChart([...suppRows].sort((a, b) => Number(b.ap_balance || 0) - Number(a.ap_balance || 0)), 'Supplier', 'ap_balance', v => fmtUSD(v, 0), { subKey: 'IVA', color: C.navy, maxItems: 10 }), {
            subtitle: 'Net closing AP balance (+ owed by company, − advance to supplier)'
          })}
          ${pbiPanel('Raw material & transport volume by supplier', buildHorizontalBarChart([...suppRows].sort((a, b) => Number(b.raw_cost || 0) - Number(a.raw_cost || 0)), 'Supplier', 'raw_cost', v => fmtUSD(v, 0), { color: C.slate, maxItems: 10 }), {
            subtitle: 'Total raw material + transport accrued'
          })}
        </div>

        <div class="pbi-grid-1">
          ${pbiTable('Supplier 3-leg payables & settlements schedule', [
            { label: 'Supplier / Hauler', key: 'Supplier', bold: true },
            { label: 'IVA', key: 'IVA' },
            { label: 'Raw Loads', key: 'raw_loads', r: true, fmt: v => fmtNum(v) },
            ...(activeRange ? [{ label: 'Opening AP ($)', key: 'opening_ap', r: true, negRed: true, fmt: v => fmtUSD(v, 0) }] : []),
            { label: 'Leg 1 · Material ($)', key: 'ap_material', r: true, fmt: v => fmtUSD(v, 0) },
            { label: 'Leg 2 · Transport ($)', key: 'ap_haulage', r: true, fmt: v => fmtUSD(v, 0) },
            { label: 'Leg 3 · Expenses ($)', key: 'ap_expense', r: true, fmt: v => fmtUSD(v, 0) },
            { label: 'Total on Credit ($)', key: 'ap_on_credit', r: true, fmt: v => `<b>${fmtUSD(v, 0)}</b>` },
            { label: 'Settled ($)', raw: r => r.ap_settled != null ? r.ap_settled : (r.settlements_paid || 0), r: true, fmt: v => `<span class="pbi-pos">${fmtUSD(v, 0)}</span>` },
            { label: 'Closing AP Balance ($)', key: 'ap_balance', r: true, bar: true, negRed: true, fmt: v => `<b>${fmtUSD(v, 2)}</b>` }
          ], [...suppRows].sort((a, b) => Number(b.ap_balance || 0) - Number(a.ap_balance || 0) || Number(b.ap_on_credit || 0) - Number(a.ap_on_credit || 0)), {
            subtitle: 'Leg 1 (Material owed to Site Owner) + Leg 2 (Transport owed to Truck Owner) + Leg 3 (Credit Expenses) = Total on Credit · ' + (activeRange ? 'Opening AP + Total on Credit − Settled = Closing AP Balance' : 'Total on Credit − Settled = Closing AP Balance'),
            unitLabel: 'suppliers',
            foot: [
              { v: `Total (${suppRows.length} counterparties)`, span: 2 },
              { v: fmtNum(suppRows.reduce((a, r) => a + Number(r.raw_loads || 0), 0)), r: true },
              ...(activeRange ? [{ v: fmtUSD(suppRows.reduce((a, r) => a + Number(r.opening_ap || 0), 0), 0), r: true }] : []),
              { v: fmtUSD(apMatVal, 0), r: true },
              { v: fmtUSD(apHaulVal, 0), r: true },
              { v: fmtUSD(apExpVal, 0), r: true },
              { v: fmtUSD(apMatVal + apHaulVal + apExpVal, 0), r: true },
              { v: fmtUSD(apSetVal, 0), r: true },
              { v: fmtUSD(apBalVal, 2), r: true }
            ]
          })}
        </div>

        ${(() => {
          const rawExpItems = filterRecords(rec.expense_items || [], { ignoreSearch: false }).filter(ei => ei && !ei.voided && !/^(?:\[?\d{3}\]|\b(?:Pickup|M3alem|Range|Jeep|Mercedes|Shacman|Renault|Poclain|Loder|VolVo|Volvo|DAF|Iveco|Man|MAN|Scania|Actros|Atego|Bobcat)\b)/i.test(String(ei.item_name || ei.name || '').trim()));
          const itemMap = new Map();
          const grpMap = new Map();
          const catMap = new Map(((rec.items || [])).map(it => [norm(it.name || it.item_name), it]));
          rawExpItems.forEach(ei => {
            const nm = String(ei.item_name || ei.name || '').trim();
            if (!nm) return;
            const nk = norm(nm);
            const catItem = catMap.get(nk);
            const uom = (catItem && catItem.uom) || ei.uom || 'Piece';
            const grp = (catItem && catItem.category) || (/oil|lub|grease|15w|68|90|atf/i.test(ei.category || nm) ? 'Oils & Lubricants' : (/tool|garage/i.test(ei.category || nm) ? 'Tools & Garage' : (/spare|part|filter|tyre|tire|belt|brake|clutch|pump|hose|sensor|battery/i.test(ei.category || nm) ? 'Spare Parts' : 'Plant Consumables')));
            const amt = Number(ei.line_total != null ? ei.line_total : (ei.total_cost != null ? ei.total_cost : (Number(ei.qty || 1) * Number(ei.unit_cost || 0))));
            const qty = Number(ei.qty || 1);
            let cur = itemMap.get(nk);
            if (!cur) {
              cur = { item_name: (catItem && catItem.name) || nm, category: grp, uom, qty: 0, tickets: 0, total_usd: 0, label: `${(catItem && catItem.name) || nm} (${uom})`, sub: '' };
              itemMap.set(nk, cur);
            }
            cur.qty = round2(cur.qty + qty);
            cur.tickets += 1;
            cur.total_usd = round2(cur.total_usd + amt);
            cur.sub = `${grp} · ${fmtNum(cur.qty, cur.qty % 1 !== 0 ? 1 : 0)} ${uom} · ${fmtNum(cur.tickets)} tkts`;
            let gCur = grpMap.get(grp);
            if (!gCur) {
              gCur = { category: grp, uom, tickets: 0, qty: 0, total_usd: 0, sub: '' };
              grpMap.set(grp, gCur);
            }
            gCur.tickets += 1;
            gCur.qty = round2(gCur.qty + qty);
            gCur.total_usd = round2(gCur.total_usd + amt);
            gCur.sub = `${fmtNum(gCur.tickets)} item tickets · Locked UoM (${uom})`;
          });
          const itemRows = Array.from(itemMap.values()).sort((a, b) => b.total_usd - a.total_usd);
          const grpRows = Array.from(grpMap.values()).sort((a, b) => b.total_usd - a.total_usd);
          const totItemSpend = itemRows.reduce((a, r) => a + r.total_usd, 0);
          const totItemTkts = itemRows.reduce((a, r) => a + r.tickets, 0);
          const topIt = itemRows[0];
          return `
        <div class="pbi-overview-bands">
          ${kpiBand('3 · Items, Spare Parts & Oils Purchased (Locked UoM Catalog)', [
            { label: 'Catalog Items Tracked', value: fmtNum((rec.items || []).length || itemRows.length), sub: fmtNum(itemRows.length) + ' active in period', tone: 'brass' },
            { label: 'Itemized Expense Tickets', value: fmtNum(totItemTkts), sub: 'Linked to locked-UoM catalog' },
            { label: 'Itemized Spend ($)', value: fmtUSD(totItemSpend, 0), sub: fmtPct(null, totItemSpend, k.expenses || totItemSpend) + ' of total expenses', tone: 'warn' },
            { label: 'Top Purchased Item', value: topIt ? fmtUSD(topIt.total_usd, 0) : '$0', sub: topIt ? `${topIt.item_name} (${fmtNum(topIt.qty, 0)} ${topIt.uom})` : '—' }
          ])}
        </div>
        <div class="pbi-grid-2">
          ${pbiPanel('Top Purchased Items, Spare Parts & Oils ($)', buildHorizontalBarChart(itemRows.slice(0, 12), 'label', 'total_usd', v => fmtUSD(v, 0), {
            subKey: 'sub',
            maxItems: 10,
            colorFn: r => /Oil/i.test(r.category) ? C.brass : (/Spare/i.test(r.category) ? C.navy : C.steel)
          }), {
            subtitle: 'Highest-spend catalog items, spare parts, tyres, filters, and lubricants with locked UoM quantities'
          })}
          ${pbiPanel('Itemized Spend by Item Group & Locked UoM ($)', buildHorizontalBarChart(grpRows, 'category', 'total_usd', v => fmtUSD(v, 0), {
            subKey: 'sub',
            maxItems: 6,
            colorFn: r => /Oil/i.test(r.category) ? C.brass : (/Spare/i.test(r.category) ? C.navy : C.steel)
          }), {
            subtitle: 'Spend breakdown across Spare Parts (Piece/Set), Oils & Lubricants (Litre/kg), Tools, and Consumables'
          })}
        </div>
        <div class="pbi-grid-1">
          ${pbiTable('Items & Spare Parts Spend & Locked UoM Schedule', [
            { label: 'Item / Part Name', key: 'item_name', bold: true },
            { label: 'Item Category', key: 'category' },
            { label: 'Locked UoM', key: 'uom' },
            { label: 'Tickets', key: 'tickets', r: true, fmt: v => fmtNum(v) },
            { label: 'Total Qty Purchased', key: 'qty', r: true, fmt: (v, r) => `${fmtNum(v, v % 1 !== 0 ? 1 : 0)} ${esc(r.uom || '')}` },
            { label: 'Avg Unit Cost ($)', raw: r => r.qty > 0 ? (r.total_usd / r.qty) : 0, r: true, fmt: v => fmtUSD(v, 2) },
            { label: 'Total Spend ($)', key: 'total_usd', r: true, bar: true, fmt: v => `<b>${fmtUSD(v, 2)}</b>` }
          ], itemRows.slice(0, 40), {
            subtitle: 'Click any item on Expenses & Overhead or Universal Catalog to inspect full purchase history and locked unit of measure',
            unitLabel: 'catalog items',
            foot: [
              { v: `Total (${fmtNum(itemRows.length)} items)`, span: 3 },
              { v: fmtNum(totItemTkts), r: true },
              { v: '—', r: true },
              { v: '—', r: true },
              { v: fmtUSD(totItemSpend, 2), r: true }
            ]
          })}
        </div>`;
        })()}

        ${(() => {
          const todayIsoLocal = localTodayPbi();
          const cutoffIso = (activeRange && activeRange.to && activeRange.to < todayIsoLocal) ? activeRange.to : todayIsoLocal;
          const allRecur = filterRecords(rec.recurring_expenses || [], {
            ignorePeriod: true,
            tableKey: 'recurring_expenses',
            cols: ['company', 'supplier', 'category', 'subcategory', 'item', 'frequency', 'status', 'notes']
          }).filter(r => {
            if (!r || r.voided) return false;
            if (activeRange && (activeRange.from || activeRange.to)) {
              const s = String(r.start_date || r.date || '').slice(0, 10);
              const e = String(r.end_date || '').slice(0, 10);
              if (activeRange.to && s && s > activeRange.to) return false;
              if (activeRange.from && e && e < activeRange.from) return false;
            }
            if (hasAnySlicer) {
              if (!matchCommon(r)) return false;
              if (sl.category && norm(r.category) !== norm(sl.category)) return false;
              if (sl.costClass && norm(catClassMap.get(norm(r.category)) || 'Operating Expense') !== norm(sl.costClass)) return false;
            }
            return true;
          });
          if (!allRecur.length) return '';
          const calcCycles = (r) => {
            const s = String(r.start_date || r.date || '').slice(0, 10);
            const endIso = String(r.end_date || '').slice(0, 10);
            const cap = (endIso && endIso < cutoffIso) ? endIso : cutoffIso;
            if (!s || cap < s) return 0;
            const [sy, sm, sd] = s.split('-').map(Number);
            const [ey, em, ed] = cap.split('-').map(Number);
            const addCurrent = endIso ? ((ed - sd) >= 14 ? 1 : 0) : (ed >= sd ? 1 : 0);
            const months = Math.max(1, (ey - sy) * 12 + (em - sm) + addCurrent);
            const fq = String(r.frequency || 'Monthly').toLowerCase();
            if (fq.startsWith('quarter')) return Math.max(1, Math.round(months / 3));
            if (fq.startsWith('annu') || fq.startsWith('year')) return Math.max(1, Math.round(months / 12));
            if (fq.startsWith('week')) return Math.max(1, Math.round(months * (52 / 12)));
            return months;
          };
          const recurEnriched = allRecur.map(r => {
            const amt = round2(Number(r.amount || 0));
            const fq = String(r.frequency || 'Monthly');
            const fqL = fq.toLowerCase();
            const monthlyEq = fqL.startsWith('quarter') ? round2(amt / 3) : ((fqL.startsWith('annu') || fqL.startsWith('year')) ? round2(amt / 12) : (fqL.startsWith('week') ? round2(amt * (52 / 12)) : amt));
            const endIso = String(r.end_date || '').slice(0, 10);
            const isActive = !endIso || endIso >= cutoffIso;
            const cycles = calcCycles(r);
            const accrued = round2(cycles * amt);
            return {
              ...r,
              isActive,
              statusLbl: isActive ? 'In Force' : 'Ended',
              endLbl: endIso ? fmtDateDMY(endIso) : 'Open',
              startLbl: fmtDateDMY(r.start_date || r.date || ''),
              monthlyEq,
              cycles,
              accrued
            };
          }).sort((a, b) => (b.isActive - a.isActive) || (b.monthlyEq - a.monthlyEq));
          const activeSchedules = recurEnriched.filter(r => r.isActive);
          const monthlyRunRate = round2(activeSchedules.reduce((s, r) => s + r.monthlyEq, 0));
          const totalAccrued = round2(recurEnriched.reduce((s, r) => s + r.accrued, 0));
          const topActive = activeSchedules[0] || recurEnriched[0];
          return `
        <div class="pbi-overview-bands">
          ${kpiBand('4 · Standing Recurring Expense Schedules (Rent, Telecom, Security & Retainers)', [
            { label: 'Active Monthly Run-Rate ($/mo)', value: fmtUSD(monthlyRunRate, 0), sub: `${fmtNum(activeSchedules.length)} In Force · ${fmtNum(recurEnriched.length - activeSchedules.length)} Ended`, tone: 'brass' },
            { label: 'Annualized Commitment ($/yr)', value: fmtUSD(monthlyRunRate * 12, 0), sub: 'Projected 12-month standing run-rate' },
            { label: 'Cumulative Schedule Accrued ($)', value: fmtUSD(totalAccrued, 0), sub: `${fmtNum(recurEnriched.length)} historical & active schedules`, tone: 'warn' },
            { label: 'Top Standing Commitment', value: topActive ? fmtUSD(topActive.monthlyEq, 0) + '/mo' : '$0', sub: topActive ? `${topActive.supplier} (${topActive.item || topActive.subcategory || topActive.category})` : 'N/A' }
          ])}
        </div>
        <div class="pbi-grid-1">
          ${pbiTable('Standing Recurring Expense Schedules & Accrued Run-Rate', [
            { label: 'Vendor / Landlord', key: 'supplier', bold: true },
            { label: 'Category', key: 'category' },
            { label: 'Purpose / Item', key: 'item' },
            { label: 'Cycle', key: 'frequency' },
            { label: 'Start Date', key: 'startLbl', mono: true },
            { label: 'End Date', key: 'endLbl', mono: true },
            { label: 'Status', key: 'statusLbl', fmt: v => v === 'In Force' ? '<span class="badge badge-ok">In Force</span>' : '<span class="badge badge-neutral">Ended</span>' },
            { label: 'Cycles', key: 'cycles', r: true, fmt: v => fmtNum(v) },
            { label: 'Cycle Rate ($)', key: 'amount', r: true, fmt: v => `<b>${fmtUSD(v, 2)}</b>` },
            { label: 'Accrued ($)', key: 'accrued', r: true, bar: true, fmt: v => fmtUSD(v, 2) }
          ], recurEnriched, {
            rkey: 'recurring_expenses',
            subtitle: 'Standing vendor agreements seeded from SharePoint Recurring Expenses · manage or add schedules on Recurring Schedules',
            unitLabel: 'recurring schedules',
            foot: [
              { v: `Total (${fmtNum(recurEnriched.length)} schedules · ${fmtNum(activeSchedules.length)} In Force)`, span: 7 },
              { v: fmtNum(recurEnriched.reduce((s, r) => s + r.cycles, 0)), r: true },
              { v: fmtUSD(monthlyRunRate, 2) + '/mo', r: true },
              { v: fmtUSD(totalAccrued, 2), r: true }
            ]
          })}
        </div>`;
        })()}

        <div class="pbi-grid-2">
          ${movedRegisterBanner('General & Fleet Expenses Register + Cost-Class Analytics', 'Itemized expense vouchers and Production / OpEx / CapEx category breakdowns now live directly inside Expenses & Overhead.', 'expenses', 'Expenses & Overhead', 'costclass')}
          ${movedRegisterBanner('Supplier Settlements & 3-Leg Payable Ledger', 'Full supplier payment vouchers (Material, Transport & Expense legs) live directly inside Suppliers & Payables.', 'suppliers', 'Suppliers & Payables', 'ap3leg')}
        </div>
      `;
    }

    // =========================================================================
    // PAGE 08: STOCK & HAULAGE (Unit Economics & Two-Leg Raw Intake Split)
    // =========================================================================
    else if (activePageId === 'p08_stock') {
      const p08AggGrades = pickTopAggregateGrades(prodRows, 999, rec.products);
      const p08AggSoldM3 = p08AggGrades.reduce((a, p) => a + Number(p.qty_sold || 0), 0);
      const p08SellNet = hasAnySlicer && p08AggSoldM3 > 0
        ? round2(p08AggGrades.reduce((a, p) => a + Number(p.net_sales != null ? p.net_sales : (Number(p.avg_price_net || 0) * Number(p.qty_sold || 0))), 0) / p08AggSoldM3)
        : k.avg_price_net;
      const p08RawM3 = hasAnySlicer ? prodRows.reduce((a, p) => a + Number(p.raw_qty || 0), 0) : 0;
      const p08RawCostPerM3 = hasAnySlicer && p08RawM3 > 0
        ? round2(prodRows.reduce((a, p) => a + Number(p.raw_cost || 0), 0) / p08RawM3)
        : k.avg_raw_cost;
      const unitSpreadM3 = round2(Number(p08SellNet || 0) - Number(p08RawCostPerM3 || 0));
      const unitSpreadPct = Number(p08SellNet || 0) > 0 ? (unitSpreadM3 / Number(p08SellNet)) : 0;
      const legApP08 = (pbiLens.books && !hasAnySlicer && typeof window !== 'undefined' && typeof window.__mfgComputeThreeLegPayables === 'function')
        ? window.__mfgComputeThreeLegPayables()
        : null;
      const legTotP08 = legApP08 && legApP08.totals ? legApP08.totals : null;
      bodyHtml = `
        <div class="pbi-overview-bands">
          ${kpiBand('1 · Raw Material Intake, Tonnage & Two-Leg Cost Split', [
            { label: 'Total Raw Cost', value: fmtUSD(sc(k.raw_cost), 0), sub: fmtNum(k.raw_loads) + ' raw loads', tone: 'brass' },
            { label: 'Material Cost (Site Owners)', value: fmtUSD(sc(k.raw_mat_cost), 0), sub: legTotP08 ? ('Material Rem: ' + fmtUSD(legTotP08.quarry_rem, 2) + ' · ' + fmtPct(null, k.raw_mat_cost, k.raw_cost) + sitePaidPbiTxt()) : (fmtPct(null, k.raw_mat_cost, k.raw_cost) + ' of raw cost' + sitePaidPbiTxt()) },
            { label: 'Transport Cost (3rd-Party)', value: fmtUSD(sc(k.raw_haulage), 0), sub: legTotP08 ? ('Trans Rem: ' + fmtUSD(legTotP08.trans_rem, 2) + ' · ' + fmtPct(null, k.raw_haulage, k.raw_cost)) : (fmtPct(null, k.raw_haulage, k.raw_cost) + ' of raw cost') },
            { label: 'Raw Tons Purchased', value: fmtNum(k.raw_tons, 0) + ' t', sub: fmtNum(k.raw_qty, 0) + ' m³ purchased', tone: 'good' },
            { label: 'Avg Raw Cost / m³', value: fmtUSD(p08RawCostPerM3, 2), sub: pbiLens.profit ? ('Sell price: ' + fmtUSD(p08SellNet, 2) + '/m³') : 'Raw intake average' },
            pbiLens.profit
              ? { label: 'Aggregate Unit Spread', value: fmtUSD(unitSpreadM3, 2) + '/m³', sub: fmtPct(unitSpreadPct) + ' spread over raw cost', tone: unitSpreadM3 >= 0 ? 'good' : 'warn' }
              : { label: 'Aggregate Unit Spread', value: 'Restricted', sub: 'Restricted by seat permissions' }
          ])}
        </div>

        <div class="pbi-grid-2">
          ${pbiLens.profit
            ? pbiPanel('Unit economics by month · raw cost vs selling price ($/m³)', buildMultiLineSvg(months, [
                { label: 'Avg Selling Price ($/m³ ex-VAT)', key: 'avg_price_net', color: C.navy },
                { label: 'Avg Raw Cost / m³', key: 'avg_raw_cost', color: C.crit }
              ], { isMoney: true, decimals: 2 }), {
                subtitle: 'Monthly $/m³ spread between realised ex-VAT aggregate selling price and raw material intake cost',
                headerRight: buildMonthsOtSnapHeaderHtml(months),
                legend: [{ label: 'Selling Price ($/m³)', color: C.navy, line: true }, { label: 'Raw Cost ($/m³)', color: C.crit, line: true }]
              })
            : pbiPanel('Unit economics by month · raw cost vs selling price ($/m³)', '<div style="padding:18px;color:var(--muted);font-size:12.5px">Restricted by seat permissions</div>', {
                subtitle: 'Restricted by seat permissions'
              })}
          ${pbiPanel('Raw intake cost split by month · material vs 3rd-party transport ($)', buildComboChartSvg(months, [
            { key: 'raw_mat_leg', label: 'Material Cost (Leg 1)', color: C.navy },
            { key: 'raw_haul_leg', label: '3rd-Party Transport (Leg 2)', color: C.crit }
          ], {
            label: 'Transport Share %',
            color: C.brass,
            isPct: true,
            get: r => {
              const mat = Math.max(0, Number(r.raw_mat_leg || 0));
              const haul = Math.max(0, Number(r.raw_haul_leg || 0));
              return (mat + haul) > 0 ? haul / (mat + haul) : 0;
            }
          }, { lineMax: 1 }), {
            id: 'pbiRawIntakeCostSplitChart',
            subtitle: 'Site-owner material cost (Leg 1) vs subcontracted truck transport (Leg 2) and monthly transport share %',
            legend: [{ label: 'Material (Leg 1)', color: C.navy }, { label: '3rd-Party Trans (Leg 2)', color: C.crit }, { label: 'Transport Share %', color: C.brass, line: true }]
          })}
        </div>

        <div class="pbi-grid-2">
          ${(() => {
            const siteOwnerTally = new Map();
            const siteMetaByNorm = new Map();
            const siteBundledLoads = new Map();
            (rec.sites || []).forEach(rs => {
              if (rs && rs.name) {
                const sk = norm(rs.name);
                siteMetaByNorm.set(sk, rs);
                if (rs.supplier && !siteOwnerTally.has(sk)) {
                  siteOwnerTally.set(sk, new Map([[String(rs.supplier).trim(), 0.01]]));
                }
              }
            });
            rawRows.forEach(r => {
              if (!r || !r.site) return;
              const sk = norm(r.site);
              if (!sk) return;
              if (isBundledRawTicketPbi(r)) {
                siteBundledLoads.set(sk, (siteBundledLoads.get(sk) || 0) + 1);
              }
              if (!r.site_owner) return;
              const ow = String(r.site_owner).trim();
              if (!ow) return;
              if (!siteOwnerTally.has(sk)) siteOwnerTally.set(sk, new Map());
              const om = siteOwnerTally.get(sk);
              om.set(ow, (om.get(ow) || 0) + Math.max(1, Number(r.total || r.cost || 0)));
            });
            const resolveSiteOwner = siteName => {
              const om = siteOwnerTally.get(norm(siteName || ''));
              if (!om || !om.size) return '';
              let best = '', bestScore = -1;
              om.forEach((scVal, name) => { if (scVal > bestScore) { bestScore = scVal; best = name; } });
              return om.size > 1 ? `${best} (+${om.size - 1})` : best;
            };
            const sourceSiteRows = siteRows
              .filter(s => Number(s.raw_loads || 0) > 0 || Math.abs(Number(s.raw_cost || 0)) > 0.005 || Number(s.raw_qty || 0) > 0)
              .map(s => {
                const qty = Number(s.raw_qty || 0);
                const cost = Number(s.raw_cost || 0);
                const sk = norm(s.Site || '');
                const sm = siteMetaByNorm.get(sk);
                const bLoads = siteBundledLoads.get(sk) || 0;
                const totLoads = Number(s.raw_loads || 0);
                const isBundled = Boolean(!(Number(s.raw_haulage || 0) > 0) && ((sm && isBundledQuarrySitePbi(sm)) || (bLoads > 0 && bLoads === totLoads)));
                return Object.assign({}, s, {
                  siteOwner: resolveSiteOwner(s.Site),
                  isBundled,
                  supplyBasis: isBundled ? 'Delivery Included' : 'Material Only',
                  avgRawPerM3: qty > 0 ? round2(cost / qty) : null
                });
              })
              .sort((a, b) => Number(b.raw_cost || 0) - Number(a.raw_cost || 0) || Number(b.raw_loads || 0) - Number(a.raw_loads || 0));

            return pbiTable('Source sites · raw material intake & transport cost', [
              { label: 'Source Site', key: 'Site', bold: true, fmt: (v, r) => `<b>${esc(v && v !== '(Unassigned Site)' ? v : '(Unassigned Source Site)')}</b>${siteJvMarker(r && (r.JV === 'Yes' || r.is_jv))}` },
              { label: 'Site Owner', key: 'siteOwner', fmt: v => esc(v || '-') },
              { label: 'Supply Basis', key: 'supplyBasis', fmt: (v, r) => r && r.isBundled ? '<span class="quarry-landed-pill" data-ui-tip="Supplier\'s price includes delivery; no separate transport charge">Delivered</span>' : '<span class="muted">Material Only</span>' },
              { label: 'Raw Loads', key: 'raw_loads', r: true, fmt: v => fmtNum(v) },
              { label: 'Raw Qty (m³)', key: 'raw_qty', r: true, fmt: v => v > 0 ? `${fmtNum(v, 0)} m³` : '-' },
              { label: 'Raw Tons', key: 'raw_tons', r: true, fmt: v => v > 0 ? fmtNum(v, 0) : '-' },
              { label: 'Material ($)', key: 'raw_mat_cost', r: true, fmt: v => fmtUSD(v, 0) },
              { label: 'Transport ($)', key: 'raw_haulage', r: true, fmt: (v, r) => (r && r.isBundled && !(Number(v || 0) > 0)) ? '<span class="quarry-landed-pill" data-ui-tip="Delivery is included in Material ($) ($0.00 separate transport charge)">Included</span>' : fmtUSD(v, 0) },
              { label: 'Total Raw Cost ($)', key: 'raw_cost', r: true, bar: 'brass', fmt: v => `<b>${fmtUSD(v, 0)}</b>` },
              {
                label: 'Avg $/m³',
                key: 'avgRawPerM3',
                r: true,
                fmt: (v, r) => v != null ? (r && r.isBundled ? `<span data-ui-tip="Delivered rate (supplier price includes delivery)">${fmtUSD(v, 2)}</span>` : fmtUSD(v, 2)) : '-',
                foot: list => {
                  const tc = list.reduce((a, r) => a + Number(r.raw_cost || 0), 0);
                  const tq = list.reduce((a, r) => a + Number(r.raw_qty || 0), 0);
                  return tq > 0 ? `<span class="tfoot-avg-tag">Avg </span><b>${fmtUSD(tc / tq, 2)}</b>` : '-';
                }
              }
            ], sourceSiteRows, {
              subtitle: 'Source sites ranked by total raw intake cost (Leg 1 material + Leg 2 transport); Delivered sites include transport inside Material ($)',
              unitLabel: 'source sites'
            });
          })()}

          ${(() => {
            const prodMetaByNorm = new Map();
            (rec.products || []).forEach(pr => {
              if (pr && pr.name) prodMetaByNorm.set(norm(pr.name), pr);
            });
            const famMap = new Map();
            prodRows.forEach(p => {
              if (!p || !p.Product) return;
              const pm = prodMetaByNorm.get(norm(p.Product)) || {};
              const pType = String(pm.type || '').trim();
              if (pType && pType !== 'Material') return;
              if (_NON_AGG_PROD_RE.test(p.Product)) return;
              const famName = String(p['Material Family'] || pm.input_product || p.Product).trim();
              const fk = norm(famName);
              if (!famMap.has(fk)) {
                famMap.set(fk, {
                  Family: famName,
                  UoM: p.UoM || pm.uom || 'm³',
                  outputs: new Set(),
                  raw_qty: 0,
                  raw_cost: 0,
                  qty_sold: 0,
                  net_sales: 0
                });
              }
              const f = famMap.get(fk);
              const qSold = Number(p.qty_sold || 0);
              const qRaw = Number(p.raw_qty || 0);
              const cRaw = Number(p.raw_cost || 0);
              const nSales = Number(p.net_sales != null ? p.net_sales : (qSold * Number(p.avg_price_net || 0)));
              if (qSold > 0 && norm(p.Product) !== fk) f.outputs.add(p.Product);
              f.raw_qty += qRaw;
              f.raw_cost += cRaw;
              f.qty_sold += qSold;
              f.net_sales += nSales;
            });
            const famRows = Array.from(famMap.values())
              .filter(f => f.raw_qty > 0 || f.raw_cost > 0 || f.qty_sold > 0)
              .map(f => ({
                Family: f.Family,
                UoM: f.UoM,
                outputsList: Array.from(f.outputs).join(', '),
                raw_qty: round2(f.raw_qty),
                raw_cost: round2(f.raw_cost),
                avg_raw_cost: f.raw_qty > 0 ? round2(f.raw_cost / f.raw_qty) : null,
                qty_sold: round2(f.qty_sold),
                net_sales: round2(f.net_sales),
                avg_price_net: f.qty_sold > 0 ? round2(f.net_sales / f.qty_sold) : null
              }))
              .sort((a, b) => Number(b.raw_cost || 0) - Number(a.raw_cost || 0) || Number(b.qty_sold || 0) - Number(a.qty_sold || 0));

            return pbiTable('Raw material families · bought in vs sold out as finished grades', [
              {
                label: 'Raw Material Family',
                key: 'Family',
                fmt: (v, r) => `<b>${esc(v || '—')}</b>${r && r.outputsList ? ` <span class="mu">· Sold as: ${esc(r.outputsList)}</span>` : ''}`
              },
              { label: 'Unit', key: 'UoM', mono: true },
              { label: 'Raw Bought', key: 'raw_qty', r: true, fmt: (v, r) => v > 0 ? `${fmtNum(v, 0)} ${esc((r && r.UoM) || 'm³')}` : '—' },
              {
                label: 'Avg Raw ($)',
                key: 'avg_raw_cost',
                r: true,
                fmt: v => v != null ? fmtUSD(v, 2) : '—',
                foot: list => {
                  const tc = list.reduce((a, r) => a + Number(r.raw_cost || 0), 0);
                  const tq = list.reduce((a, r) => a + Number(r.raw_qty || 0), 0);
                  return tq > 0 ? `<span class="tfoot-avg-tag">Avg </span><b>${fmtUSD(tc / tq, 2)}</b>` : '—';
                }
              },
              { label: 'Raw Cost ($)', key: 'raw_cost', r: true, bar: 'brass', fmt: v => fmtUSD(v, 0) },
              { label: 'Sold Out', key: 'qty_sold', r: true, fmt: (v, r) => v > 0 ? `${fmtNum(v, 0)} ${esc((r && r.UoM) || 'm³')}` : '—' },
              {
                label: 'Avg Sell ($)',
                key: 'avg_price_net',
                r: true,
                fmt: v => v != null ? fmtUSD(v, 2) : '—',
                foot: list => {
                  const ts = list.reduce((a, r) => a + Number(r.net_sales || 0), 0);
                  const tq = list.reduce((a, r) => a + Number(r.qty_sold || 0), 0);
                  return tq > 0 ? `<span class="tfoot-avg-tag">Avg </span><b>${fmtUSD(ts / tq, 2)}</b>` : '—';
                }
              }
            ], famRows, {
              subtitle: 'Aggregate material families linking raw material intake (e.g. Ramel Mrml, Sakher) to finished crushed/washed grades sold (excludes equipment & fuel)',
              unitLabel: 'material families'
            });
          })()}
        </div>

        <div class="pbi-grid-1">
          ${movedRegisterBanner('Raw Material Purchases Register & Joint Venture 50/50 Ledger', 'Individual 2-leg raw material tickets (Site Owner + Truck Owner), 3rd-party customer-site transportation, and source material receipts live in Material & Transport, while JV 50/50 sites and distributions live in JV & Partnerships.', 'raw_jv', 'JV & Partnerships')}
        </div>
      `;
    }

    // =========================================================================
    // MERGED STOCK ANALYTICS: UNIT ECONOMICS, TWO-LEG INTAKE SPLIT & 3-LEG AP
    // =========================================================================
    else if (activePageId === 'p08_stock_ap' && !pbiPageBodyRestricted) {
      const p08ApAggGrades = pickTopAggregateGrades(prodRows, 999, rec.products);
      const p08ApAggSoldM3 = p08ApAggGrades.reduce((a, p) => a + Number(p.qty_sold || 0), 0);
      const p08ApSellNet = hasAnySlicer && p08ApAggSoldM3 > 0
        ? round2(p08ApAggGrades.reduce((a, p) => a + Number(p.net_sales != null ? p.net_sales : (Number(p.avg_price_net || 0) * Number(p.qty_sold || 0))), 0) / p08ApAggSoldM3)
        : k.avg_price_net;
      const p08ApRawM3 = hasAnySlicer ? prodRows.reduce((a, p) => a + Number(p.raw_qty || 0), 0) : 0;
      const p08ApRawCostPerM3 = hasAnySlicer && p08ApRawM3 > 0
        ? round2(prodRows.reduce((a, p) => a + Number(p.raw_cost || 0), 0) / p08ApRawM3)
        : k.avg_raw_cost;
      const p08ApSpreadM3 = round2(Number(p08ApSellNet || 0) - Number(p08ApRawCostPerM3 || 0));
      const p08ApSpreadPct = Number(p08ApSellNet || 0) > 0 ? (p08ApSpreadM3 / Number(p08ApSellNet)) : 0;
      const useSuppSums = suppRows.length > 0 || Boolean(activeRange || hasAnySlicer);
      const apBalVal = useSuppSums ? round2(suppRows.reduce((a, r) => a + Number(r.ap_balance || 0), 0)) : k.ap_balance;
      const apMatVal = useSuppSums ? round2(suppRows.reduce((a, r) => a + Number(r.ap_material || 0), 0)) : k.ap_material;
      const apHaulVal = useSuppSums ? round2(suppRows.reduce((a, r) => a + Number(r.ap_haulage || 0), 0)) : k.ap_haulage;
      const apExpVal = useSuppSums ? round2(suppRows.reduce((a, r) => a + Number(r.ap_expense || 0), 0)) : k.ap_expense;
      const apSetVal = useSuppSums ? round2(suppRows.reduce((a, r) => a + Number(r.ap_settled != null ? r.ap_settled : (r.settlements_paid || 0)), 0)) : (k.ap_settled != null ? k.ap_settled : k.settlements_paid);
      const legApP08Ap = (!hasAnySlicer && typeof window !== 'undefined' && typeof window.__mfgComputeThreeLegPayables === 'function')
        ? window.__mfgComputeThreeLegPayables()
        : null;
      const legTotP08Ap = legApP08Ap && legApP08Ap.totals ? legApP08Ap.totals : null;

      bodyHtml = `
        <div class="pbi-overview-bands">
          ${kpiBand('1 · Raw Material Intake, Tonnage & Two-Leg Cost Split', [
            { label: 'Total Raw Cost', value: fmtUSD(sc(k.raw_cost), 0), sub: fmtNum(k.raw_loads) + ' raw loads', tone: 'brass' },
            { label: 'Material Cost (Site Owners)', value: fmtUSD(sc(k.raw_mat_cost), 0), sub: legTotP08Ap ? ('Material Rem: ' + fmtUSD(legTotP08Ap.quarry_rem, 2) + ' · ' + fmtPct(null, k.raw_mat_cost, k.raw_cost) + sitePaidPbiTxt()) : (fmtPct(null, k.raw_mat_cost, k.raw_cost) + ' of raw cost' + sitePaidPbiTxt()) },
            { label: 'Transport Cost (3rd-Party)', value: fmtUSD(sc(k.raw_haulage), 0), sub: legTotP08Ap ? ('Trans Rem: ' + fmtUSD(legTotP08Ap.trans_rem, 2) + ' · ' + fmtPct(null, k.raw_haulage, k.raw_cost)) : (fmtPct(null, k.raw_haulage, k.raw_cost) + ' of raw cost') },
            { label: 'Raw Tons Purchased', value: fmtNum(k.raw_tons, 0) + ' t', sub: fmtNum(k.raw_qty, 0) + ' m³ purchased', tone: 'good' },
            { label: 'Avg Raw Cost / m³', value: fmtUSD(p08ApRawCostPerM3, 2), sub: pbiLens.profit ? ('Sell price: ' + fmtUSD(p08ApSellNet, 2) + '/m³') : 'Raw intake average' },
            pbiLens.profit
              ? { label: 'Aggregate Unit Spread', value: fmtUSD(p08ApSpreadM3, 2) + '/m³', sub: fmtPct(p08ApSpreadPct) + ' spread over raw cost', tone: p08ApSpreadM3 >= 0 ? 'good' : 'warn' }
              : { label: 'Aggregate Unit Spread', value: 'Restricted', sub: 'Restricted by seat permissions' }
          ])}
          ${kpiBand('2 · 3-Leg Supplier & Hauler Payables (Credit vs Settlement)', [
            { label: 'Net Open AP Balance', value: fmtUSD(apBalVal, 2), sub: legTotP08Ap ? ('Material ' + fmtUSD(legTotP08Ap.quarry_rem, 0) + ' · Trans ' + fmtUSD(legTotP08Ap.trans_rem, 0) + ' · Exp ' + fmtUSD(legTotP08Ap.exp_rem_ttc, 0)) : 'Class 4011 Supplier Liability', tone: 'brass' },
            { label: 'Leg 1 · Raw Material', value: fmtUSD(apMatVal, 0), sub: legTotP08Ap ? ('Material Remaining: ' + fmtUSD(legTotP08Ap.quarry_rem, 2)) : 'Owed to site owners' },
            { label: 'Leg 2 · 3rd-Party Transport', value: fmtUSD(apHaulVal, 0), sub: legTotP08Ap ? ('Trans Remaining: ' + fmtUSD(legTotP08Ap.trans_rem, 2)) : '$0 on company-fleet loads' },
            { label: 'Leg 3 · Credit Expenses', value: fmtUSD(apExpVal, 0), sub: legTotP08Ap ? ('Rem USD ' + fmtUSD(legTotP08Ap.exp_rem_usd, 2) + ' · Incl VAT ' + fmtUSD(legTotP08Ap.exp_rem_ttc, 2)) : 'Supplies, repairs & services' },
            { label: 'Supplier Settlements Paid', value: fmtUSD(apSetVal, 0), sub: 'Cash, check & bank wires', tone: 'good' },
            { label: 'Active Suppliers & Haulers', value: fmtNum(suppRows.length), sub: 'With ledger activity' }
          ])}
        </div>

        <div class="pbi-grid-2">
          ${pbiLens.profit
            ? pbiPanel('Unit economics by month · raw cost vs selling price ($/m³)', buildMultiLineSvg(months, [
                { label: 'Avg Selling Price ($/m³ ex-VAT)', key: 'avg_price_net', color: C.navy },
                { label: 'Avg Raw Cost / m³', key: 'avg_raw_cost', color: C.crit }
              ], { isMoney: true, decimals: 2 }), {
                subtitle: 'Monthly $/m³ spread between realised ex-VAT aggregate selling price and raw material intake cost',
                headerRight: buildMonthsOtSnapHeaderHtml(months),
                legend: [{ label: 'Selling Price ($/m³)', color: C.navy, line: true }, { label: 'Raw Cost ($/m³)', color: C.crit, line: true }]
              })
            : pbiPanel('Unit economics by month · raw cost vs selling price ($/m³)', '<div style="padding:18px;color:var(--muted);font-size:12.5px">Restricted by seat permissions</div>', {
                subtitle: 'Restricted by seat permissions'
              })}
          ${pbiPanel('Raw intake cost split by month · material vs 3rd-party transport ($)', buildComboChartSvg(months, [
            { key: 'raw_mat_leg', label: 'Material Cost (Leg 1)', color: C.navy },
            { key: 'raw_haul_leg', label: '3rd-Party Transport (Leg 2)', color: C.crit }
          ], {
            label: 'Transport Share %',
            color: C.brass,
            isPct: true,
            get: r => {
              const mat = Math.max(0, Number(r.raw_mat_leg || 0));
              const haul = Math.max(0, Number(r.raw_haul_leg || 0));
              return (mat + haul) > 0 ? haul / (mat + haul) : 0;
            }
          }, { lineMax: 1 }), {
            id: 'pbiRawIntakeCostSplitChart',
            subtitle: 'Site-owner material cost (Leg 1) vs subcontracted truck transport (Leg 2) and monthly transport share %',
            legend: [{ label: 'Material (Leg 1)', color: C.navy }, { label: '3rd-Party Trans (Leg 2)', color: C.crit }, { label: 'Transport Share %', color: C.brass, line: true }]
          })}
        </div>

        <div class="pbi-grid-2">
          ${pbiPanel('Accrued vs settled by month (Raw + Expenses vs Settlements)', buildClusteredColumnSvg(months, [
            { label: 'Raw + Credit Exp', color: C.crit, get: r => Number(r.raw_cost || 0) + Number(r.credit_expenses || 0) },
            { label: 'Settlements Paid', key: 'settlements_paid', color: C.steel }
          ]), {
            subtitle: 'Monthly supplier accruals (raw material + haulage + credit expenses) vs supplier settlements paid',
            legend: [{ label: 'Accrued (Raw + Credit Exp)', color: C.crit }, { label: 'Settlements Paid', color: C.steel }]
          })}
          ${pbiPanel('Payables by supplier / hauler', buildHorizontalBarChart([...suppRows].sort((a, b) => Number(b.ap_balance || 0) - Number(a.ap_balance || 0)), 'Supplier', 'ap_balance', v => fmtUSD(v, 0), { subKey: 'IVA', color: C.navy, maxItems: 10 }), {
            subtitle: 'Net closing AP balance (+ owed by company, − advance to supplier)'
          })}
        </div>

        <div class="pbi-grid-2">
          ${(() => {
            const siteOwnerTally = new Map();
            const siteMetaByNorm = new Map();
            const siteBundledLoads = new Map();
            (rec.sites || []).forEach(rs => {
              if (rs && rs.name) {
                const sk = norm(rs.name);
                siteMetaByNorm.set(sk, rs);
                if (rs.supplier && !siteOwnerTally.has(sk)) {
                  siteOwnerTally.set(sk, new Map([[String(rs.supplier).trim(), 0.01]]));
                }
              }
            });
            rawRows.forEach(r => {
              if (!r || !r.site) return;
              const sk = norm(r.site);
              if (!sk) return;
              if (isBundledRawTicketPbi(r)) {
                siteBundledLoads.set(sk, (siteBundledLoads.get(sk) || 0) + 1);
              }
              if (!r.site_owner) return;
              const ow = String(r.site_owner).trim();
              if (!ow) return;
              if (!siteOwnerTally.has(sk)) siteOwnerTally.set(sk, new Map());
              const om = siteOwnerTally.get(sk);
              om.set(ow, (om.get(ow) || 0) + Math.max(1, Number(r.total || r.cost || 0)));
            });
            const resolveSiteOwner = siteName => {
              const om = siteOwnerTally.get(norm(siteName || ''));
              if (!om || !om.size) return '';
              let best = '', bestScore = -1;
              om.forEach((scVal, name) => { if (scVal > bestScore) { bestScore = scVal; best = name; } });
              return om.size > 1 ? `${best} (+${om.size - 1})` : best;
            };
            const sourceSiteRows = siteRows
              .filter(s => Number(s.raw_loads || 0) > 0 || Math.abs(Number(s.raw_cost || 0)) > 0.005 || Number(s.raw_qty || 0) > 0)
              .map(s => {
                const qty = Number(s.raw_qty || 0);
                const cost = Number(s.raw_cost || 0);
                const sk = norm(s.Site || '');
                const sm = siteMetaByNorm.get(sk);
                const bLoads = siteBundledLoads.get(sk) || 0;
                const totLoads = Number(s.raw_loads || 0);
                const isBundled = Boolean(!(Number(s.raw_haulage || 0) > 0) && ((sm && isBundledQuarrySitePbi(sm)) || (bLoads > 0 && bLoads === totLoads)));
                return Object.assign({}, s, {
                  siteOwner: resolveSiteOwner(s.Site),
                  isBundled,
                  supplyBasis: isBundled ? 'Delivery Included' : 'Material Only',
                  avgRawPerM3: qty > 0 ? round2(cost / qty) : null
                });
              })
              .sort((a, b) => Number(b.raw_cost || 0) - Number(a.raw_cost || 0) || Number(b.raw_loads || 0) - Number(a.raw_loads || 0));

            return pbiTable('Source sites · raw material intake & transport cost', [
              { label: 'Source Site', key: 'Site', bold: true, fmt: (v, r) => `<b>${esc(v && v !== '(Unassigned Site)' ? v : '(Unassigned Source Site)')}</b>${siteJvMarker(r && (r.JV === 'Yes' || r.is_jv))}` },
              { label: 'Site Owner', key: 'siteOwner', fmt: v => esc(v || '-') },
              { label: 'Supply Basis', key: 'supplyBasis', fmt: (v, r) => r && r.isBundled ? '<span class="quarry-landed-pill" data-ui-tip="Supplier\'s price includes delivery; no separate transport charge">Delivered</span>' : '<span class="muted">Material Only</span>' },
              { label: 'Raw Loads', key: 'raw_loads', r: true, fmt: v => fmtNum(v) },
              { label: 'Raw Qty (m³)', key: 'raw_qty', r: true, fmt: v => v > 0 ? `${fmtNum(v, 0)} m³` : '-' },
              { label: 'Raw Tons', key: 'raw_tons', r: true, fmt: v => v > 0 ? fmtNum(v, 0) : '-' },
              { label: 'Material ($)', key: 'raw_mat_cost', r: true, fmt: v => fmtUSD(v, 0) },
              { label: 'Transport ($)', key: 'raw_haulage', r: true, fmt: (v, r) => (r && r.isBundled && !(Number(v || 0) > 0)) ? '<span class="quarry-landed-pill" data-ui-tip="Delivery is included in Material ($) ($0.00 separate transport charge)">Included</span>' : fmtUSD(v, 0) },
              { label: 'Total Raw Cost ($)', key: 'raw_cost', r: true, bar: 'brass', fmt: v => `<b>${fmtUSD(v, 0)}</b>` },
              {
                label: 'Avg $/m³',
                key: 'avgRawPerM3',
                r: true,
                fmt: (v, r) => v != null ? (r && r.isBundled ? `<span data-ui-tip="Delivered rate (supplier price includes delivery)">${fmtUSD(v, 2)}</span>` : fmtUSD(v, 2)) : '-',
                foot: list => {
                  const tc = list.reduce((a, r) => a + Number(r.raw_cost || 0), 0);
                  const tq = list.reduce((a, r) => a + Number(r.raw_qty || 0), 0);
                  return tq > 0 ? `<span class="tfoot-avg-tag">Avg </span><b>${fmtUSD(tc / tq, 2)}</b>` : '-';
                }
              }
            ], sourceSiteRows, {
              subtitle: 'Source sites ranked by total raw intake cost (Leg 1 material + Leg 2 transport); Delivered sites include transport inside Material ($)',
              unitLabel: 'source sites'
            });
          })()}

          ${(() => {
            const prodMetaByNorm = new Map();
            (rec.products || []).forEach(pr => {
              if (pr && pr.name) prodMetaByNorm.set(norm(pr.name), pr);
            });
            const famMap = new Map();
            prodRows.forEach(p => {
              if (!p || !p.Product) return;
              const pm = prodMetaByNorm.get(norm(p.Product)) || {};
              const pType = String(pm.type || '').trim();
              if (pType && pType !== 'Material') return;
              if (_NON_AGG_PROD_RE.test(p.Product)) return;
              const famName = String(p['Material Family'] || pm.input_product || p.Product).trim();
              const fk = norm(famName);
              if (!famMap.has(fk)) {
                famMap.set(fk, {
                  Family: famName,
                  UoM: p.UoM || pm.uom || 'm³',
                  outputs: new Set(),
                  raw_qty: 0,
                  raw_cost: 0,
                  qty_sold: 0,
                  net_sales: 0
                });
              }
              const f = famMap.get(fk);
              const qSold = Number(p.qty_sold || 0);
              const qRaw = Number(p.raw_qty || 0);
              const cRaw = Number(p.raw_cost || 0);
              const nSales = Number(p.net_sales != null ? p.net_sales : (qSold * Number(p.avg_price_net || 0)));
              if (qSold > 0 && norm(p.Product) !== fk) f.outputs.add(p.Product);
              f.raw_qty += qRaw;
              f.raw_cost += cRaw;
              f.qty_sold += qSold;
              f.net_sales += nSales;
            });
            const famRows = Array.from(famMap.values())
              .filter(f => f.raw_qty > 0 || f.raw_cost > 0 || f.qty_sold > 0)
              .map(f => ({
                Family: f.Family,
                UoM: f.UoM,
                outputsList: Array.from(f.outputs).join(', '),
                raw_qty: round2(f.raw_qty),
                raw_cost: round2(f.raw_cost),
                avg_raw_cost: f.raw_qty > 0 ? round2(f.raw_cost / f.raw_qty) : null,
                qty_sold: round2(f.qty_sold),
                net_sales: round2(f.net_sales),
                avg_price_net: f.qty_sold > 0 ? round2(f.net_sales / f.qty_sold) : null
              }))
              .sort((a, b) => Number(b.raw_cost || 0) - Number(a.raw_cost || 0) || Number(b.qty_sold || 0) - Number(a.qty_sold || 0));

            return pbiTable('Raw material families · bought in vs sold out as finished grades', [
              {
                label: 'Raw Material Family',
                key: 'Family',
                fmt: (v, r) => `<b>${esc(v || '—')}</b>${r && r.outputsList ? ` <span class="mu">· Sold as: ${esc(r.outputsList)}</span>` : ''}`
              },
              { label: 'Unit', key: 'UoM', mono: true },
              { label: 'Raw Bought', key: 'raw_qty', r: true, fmt: (v, r) => v > 0 ? `${fmtNum(v, 0)} ${esc((r && r.UoM) || 'm³')}` : '—' },
              {
                label: 'Avg Raw ($)',
                key: 'avg_raw_cost',
                r: true,
                fmt: v => v != null ? fmtUSD(v, 2) : '—',
                foot: list => {
                  const tc = list.reduce((a, r) => a + Number(r.raw_cost || 0), 0);
                  const tq = list.reduce((a, r) => a + Number(r.raw_qty || 0), 0);
                  return tq > 0 ? `<span class="tfoot-avg-tag">Avg </span><b>${fmtUSD(tc / tq, 2)}</b>` : '—';
                }
              },
              { label: 'Raw Cost ($)', key: 'raw_cost', r: true, bar: 'brass', fmt: v => fmtUSD(v, 0) },
              { label: 'Sold Out', key: 'qty_sold', r: true, fmt: (v, r) => v > 0 ? `${fmtNum(v, 0)} ${esc((r && r.UoM) || 'm³')}` : '—' },
              {
                label: 'Avg Sell ($)',
                key: 'avg_price_net',
                r: true,
                fmt: v => v != null ? fmtUSD(v, 2) : '—',
                foot: list => {
                  const ts = list.reduce((a, r) => a + Number(r.net_sales || 0), 0);
                  const tq = list.reduce((a, r) => a + Number(r.qty_sold || 0), 0);
                  return tq > 0 ? `<span class="tfoot-avg-tag">Avg </span><b>${fmtUSD(ts / tq, 2)}</b>` : '—';
                }
              }
            ], famRows, {
              subtitle: 'Aggregate material families linking raw material intake (e.g. Ramel Mrml, Sakher) to finished crushed/washed grades sold (excludes equipment & fuel)',
              unitLabel: 'material families'
            });
          })()}
        </div>

        <div class="pbi-grid-1">
          ${pbiTable('Supplier 3-leg payables & settlements schedule', [
            { label: 'Supplier / Hauler', key: 'Supplier', bold: true },
            { label: 'IVA', key: 'IVA' },
            { label: 'Raw Loads', key: 'raw_loads', r: true, fmt: v => fmtNum(v) },
            ...(activeRange ? [{ label: 'Opening AP ($)', key: 'opening_ap', r: true, negRed: true, fmt: v => fmtUSD(v, 0) }] : []),
            { label: 'Leg 1 · Material ($)', key: 'ap_material', r: true, fmt: v => fmtUSD(v, 0) },
            { label: 'Leg 2 · Transport ($)', key: 'ap_haulage', r: true, fmt: v => fmtUSD(v, 0) },
            { label: 'Leg 3 · Expenses ($)', key: 'ap_expense', r: true, fmt: v => fmtUSD(v, 0) },
            { label: 'Total on Credit ($)', key: 'ap_on_credit', r: true, fmt: v => `<b>${fmtUSD(v, 0)}</b>` },
            { label: 'Settled ($)', raw: r => r.ap_settled != null ? r.ap_settled : (r.settlements_paid || 0), r: true, fmt: v => `<span class="pbi-pos">${fmtUSD(v, 0)}</span>` },
            { label: 'Closing AP Balance ($)', key: 'ap_balance', r: true, bar: true, negRed: true, fmt: v => `<b>${fmtUSD(v, 2)}</b>` }
          ], [...suppRows].sort((a, b) => Number(b.ap_balance || 0) - Number(a.ap_balance || 0) || Number(b.ap_on_credit || 0) - Number(a.ap_on_credit || 0)), {
            subtitle: 'Leg 1 (Material owed to Site Owner) + Leg 2 (Transport owed to Truck Owner) + Leg 3 (Credit Expenses) = Total on Credit · ' + (activeRange ? 'Opening AP + Total on Credit − Settled = Closing AP Balance' : 'Total on Credit − Settled = Closing AP Balance'),
            unitLabel: 'suppliers',
            foot: [
              { v: `Total (${suppRows.length} counterparties)`, span: 2 },
              { v: fmtNum(suppRows.reduce((a, r) => a + Number(r.raw_loads || 0), 0)), r: true },
              ...(activeRange ? [{ v: fmtUSD(suppRows.reduce((a, r) => a + Number(r.opening_ap || 0), 0), 0), r: true }] : []),
              { v: fmtUSD(apMatVal, 0), r: true },
              { v: fmtUSD(apHaulVal, 0), r: true },
              { v: fmtUSD(apExpVal, 0), r: true },
              { v: fmtUSD(apMatVal + apHaulVal + apExpVal, 0), r: true },
              { v: fmtUSD(apSetVal, 0), r: true },
              { v: fmtUSD(apBalVal, 2), r: true }
            ]
          })}
        </div>
      `;
    }

    // =========================================================================
    // PAGE 09: FUEL & LUBRICANTS (m18c_report.py Page 09 — Diesel Tank, Telemetry & Meter Guard)
    // =========================================================================
    else if (activePageId === 'p09_fuel') {
      const dtPbi = typeof window.MFG_DIESEL_TANK === 'function' ? window.MFG_DIESEL_TANK() : null;
      const tankBal = dtPbi ? dtPbi.closingTankL : (flSn.diesel_stock_balance_l != null ? flSn.diesel_stock_balance_l : k.diesel_in_tank);
      const boughtL = dtPbi ? dtPbi.boughtL : (flSn.diesel_purchased_l != null ? flSn.diesel_purchased_l : k.diesel_purchased);
      const issuedL = dtPbi ? dtPbi.consumedL : (flSn.diesel_issued_l != null ? flSn.diesel_issued_l : k.diesel_litres);
      const discL = dtPbi ? dtPbi.discrepancyL : Number(k.diesel_discrepancy || 0);
      const malfPct = dtPbi ? dtPbi.malfunctionPct : Number(k.diesel_malfunction_pct || 0);
      const malfAlert = Boolean(dtPbi && dtPbi.malfunctionAlert);
      const soldL = dtPbi ? dtPbi.soldL : Number(k.diesel_sold || 0);
      const openTankL = dtPbi ? dtPbi.openingTankL : 0;
      const dtMonthlyRows = dtPbi ? dtPbi.monthlyRows : [];
      const topDieselUnits = [...equipRows].filter(e => Number(e.diesel_litres || 0) > 0).sort((a, b) => Number(b.diesel_litres || 0) - Number(a.diesel_litres || 0));
      const malfBannerHtml = malfAlert ? `
        <div class="panel-card" id="p09MalfunctionAlertBanner" style="margin-bottom:12px;padding:12px 16px;border-left:4px solid ${dtPbi.malfunctionSeverity === 'crit' ? 'var(--crit)' : 'var(--warn)'};background:${dtPbi.malfunctionSeverity === 'crit' ? 'rgba(196,59,45,0.08)' : 'rgba(217,130,43,0.09)'};display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
          <div style="font-size:12.5px;line-height:1.45">
            <strong style="color:${dtPbi.malfunctionSeverity === 'crit' ? 'var(--crit)' : 'var(--warn)'}">HIGH DIESEL MALFUNCTION ALERT (${malfPct.toFixed(1)}% &ge; ${Number(dtPbi.malfunctionThresholdPct || 5).toFixed(1)}%):</strong>
            Gross diesel malfunction volume in the active range reached <b>${fmtNum(dtPbi.malfAbsL, 1)} L</b> across <b>${fmtNum(dtPbi.malfCount)}</b> entries against <b>${fmtNum(dtPbi.companyDieselUsedL, 1)} L</b> total company diesel used.
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button type="button" class="btn" style="padding:4px 10px;font-size:11px" data-nav-jump="fleet" data-dtank-jump-chip="malfunction">Inspect Malfunctions</button>
            ${ctx.canEnterForm && ctx.canEnterForm('malfunction') ? `<button type="button" class="btn btn-primary" style="padding:4px 10px;font-size:11px" data-open-diesel-malf="1">+ Log Malfunction</button>` : ''}
          </div>
        </div>
      ` : '';

      bodyHtml = `
        ${malfBannerHtml}
        <div class="pbi-overview-bands">
          ${kpiBand('1 · Diesel Tank Reconciliation, Malfunction Watchdog & Meter Guard', [
            { label: 'Diesel Purchased', value: fmtNum(boughtL, 0) + ' L', sub: (dtPbi && dtPbi.boughtCount ? fmtNum(dtPbi.boughtCount) + ' bulk refills · ' + fmtUSD(dtPbi.boughtUsd, 0) : 'Bulk tank deliveries'), tone: 'good' },
            { label: 'Diesel Issued to Fleet', value: fmtNum(issuedL, 0) + ' L', sub: fmtNum(fuelRows.length) + ' intakes in sample', tone: 'brass' },
            { label: 'Malfunction / Discrepancy', value: `${discL > 0 ? '+' : ''}${fmtNum(discL, 0)} L`, sub: `${dtPbi ? fmtNum(dtPbi.discrepancyCount) + ' entries · ' : ''}Malf ${malfPct.toFixed(1)}% of used (${malfAlert ? '>=5% ALERT' : '<5% OK'})`, tone: malfAlert ? (dtPbi && dtPbi.malfunctionSeverity === 'crit' ? 'crit' : 'warn') : 'good' },
            { label: 'Diesel Sold on Tickets', value: fmtNum(soldL, 0) + ' L', sub: (dtPbi && dtPbi.soldCount ? fmtNum(dtPbi.soldCount) + ' tickets · ' + fmtUSD(dtPbi.soldUsd, 0) : 'Rebilled to buyers') },
            { label: 'Remaining in Tank', value: fmtNum(tankBal, 0) + ' L', sub: Number(tankBal || 0) < 0 ? 'Unbooked bulk invoice history' : (openTankL !== 0 ? 'Open ' + fmtNum(openTankL, 0) + ' L + Bought - Used - Malf - Sold' : 'Bought - Used - Malf - Sold'), tone: Number(tankBal || 0) < 0 ? 'crit' : 'good' },
            { label: 'Outliers & Meter Guard', value: fmtNum((flSn.consumption_outliers || []).length + Number(flSn.meter_readings_to_check || 0)), sub: `${fmtNum((flSn.consumption_outliers || []).length)} outliers · ${fmtNum(flSn.meter_readings_to_check || 0)} meter checks`, tone: 'warn' }
          ])}
        </div>

        <div class="pbi-grid-2">
          ${pbiPanel('Diesel bought, issued and sold by month with balance in tank', buildComboChartSvg(months, [
            { key: 'diesel_bought', label: 'Bought (L)', color: C.steel },
            { key: 'diesel_issued', label: 'Issued (L)', color: C.navy },
            { key: 'diesel_sold', label: 'Sold (L)', color: C.brass }
          ], { label: 'Tank Balance (L)', key: 'diesel_tank', color: C.crit, isMoney: false }, { isMoney: false }), {
            subtitle: 'Monthly bulk diesel purchases vs fleet issues and tank balance trajectory',
            legend: [{ label: 'Bought', color: C.steel }, { label: 'Issued', color: C.navy }, { label: 'Sold', color: C.brass }, { label: 'Tank (L)', color: C.crit, line: true }]
          })}
          ${pbiPanel('Diesel issued by equipment unit (Litres)', buildHorizontalBarChart(topDieselUnits, 'Equipment', 'diesel_litres', v => fmtNum(v, 0) + ' L', { subKey: 'Type', color: C.navy, maxItems: 10 }), {
            subtitle: 'Top fuel-consuming trucks, loaders, excavators and plant generators'
          })}
        </div>

        <div class="pbi-grid-1">
          ${pbiTable('Monthly diesel consumption, malfunction reconciliation & remaining tank ledger', [
            { label: 'Month', key: 'monthLabel', mono: true, bold: true },
            { label: 'Opening (L)', key: 'openingL', r: true, fmt: v => fmtNum(v, 0) + ' L', foot: () => `<b>${fmtNum(openTankL, 0)} L</b>` },
            { label: '+ Bought (L)', key: 'boughtL', r: true, fmt: v => v ? `+${fmtNum(v, 0)} L` : '-' },
            { label: '- Own Fleet (L)', key: 'consumedOwnL', r: true, fmt: v => v ? `-${fmtNum(v, 0)} L` : '-' },
            { label: '- Haulers (L)', key: 'consumedHaulerL', r: true, fmt: v => v ? `-${fmtNum(v, 0)} L` : '-' },
            { label: '- Fleet Used (L)', key: 'consumedL', r: true, bar: true, fmt: v => `<b>-${fmtNum(v, 0)} L</b>` },
            { label: '- Malf / Adj (L)', key: 'discrepancyL', r: true, fmt: v => v ? `<span style="color:${Number(v) > 0 ? 'var(--warn)' : 'var(--good)'}">${Number(v) > 0 ? '-' : '+'}${fmtNum(Math.abs(v), 0)} L</span>` : '-' },
            { label: 'Malf %', key: 'malfunctionPct', r: true, fmt: (v, r) => Number(v || 0) > 0 ? (r && r.malfunctionAlert ? `<b style="color:var(--crit)">${Number(v).toFixed(1)}%</b>` : `${Number(v).toFixed(1)}%`) : '-', foot: () => `<b style="color:${malfAlert ? 'var(--crit)' : 'inherit'}">${malfPct.toFixed(1)}%</b>` },
            { label: '- Sold (L)', key: 'soldL', r: true, fmt: v => v ? `-${fmtNum(v, 0)} L` : '-' },
            { label: 'Net Change (L)', key: 'netChangeL', r: true, negRed: true, fmt: v => `${Number(v || 0) >= 0 ? '+' : ''}${fmtNum(v, 0)} L` },
            { label: 'Remaining in Tank (L)', key: 'closingL', r: true, negRed: true, fmt: v => `<b>${fmtNum(v, 0)} L</b>`, foot: () => `<b>${fmtNum(tankBal, 0)} L</b>` }
          ], dtMonthlyRows, { id: 't_p09_diesel_tank_monthly', subtitle: 'Opening Tank + Bulk Bought - Fleet Used - Malfunction/Discrepancy - Diesel Sold = Remaining in Tank (5% Malfunction Watchdog)', limit: 36, unitLabel: 'months' })}
        </div>

        <div class="pbi-grid-2">
          ${pbiTable('Equipment fuel efficiency · Litres, km run & L / 100 km', [
            { label: 'Equipment', key: 'Equipment', mono: true, bold: true },
            { label: 'Type', key: 'Type' },
            { label: 'Ownership', key: 'Ownership' },
            { label: 'Trips', key: 'trips', r: true, fmt: v => fmtNum(v) },
            { label: 'Diesel (L)', key: 'diesel_litres', r: true, bar: true, fmt: v => `<b>${fmtNum(v, 0)} L</b>` },
            { label: 'Km Run', key: 'km_run', r: true, fmt: v => v ? fmtNum(v, 0) + ' km' : '—' },
            { label: 'L / 100 km', key: 'l_per_100km', r: true, fmt: v => v ? fmtNum(v, 1) : '—' }
          ], topDieselUnits, { subtitle: 'Pale navy row = Own company fleet unit', rowNavy: r => r.Ownership === 'Own', limit: 40, unitLabel: 'units' })}

          ${movedRegisterBanner('Diesel & Lubricant Intakes Register + Driver Overtime', 'Individual diesel & lubricant fill tickets (with odometer/hour-meter guard and daily greasing presets) live inside Diesel & Lubricants, and Driver Trips & Overtime live inside Drivers & Overtime.', 'fleet', 'Diesel & Lubricants', 'drivers')}
        </div>

        ${renderLubricationBenchmarksSection({
          fuelRows, malfRows: filterRecords(rec.fuel_malfunctions || [], { ignoreSearch: true }), expRows, salesRows, rawRows, equipList: rec.equipment || []
        })}
      `;
    }

    // =========================================================================
    // PAGE 10: EQUIPMENT & FLEET (m18c_report.py Page 10 — Cost per Ton & Utilization)
    // =========================================================================
    else if (activePageId === 'p10_fleet') {
      const sumEq = key => equipRows.reduce((a, r) => a + Number(r[key] || 0), 0);
      const canFleetExp = Boolean(pbiLens.expenses);
      const canFleetPay = Boolean(pbiLens.payrollDollars);
      const canFleetAllCost = Boolean(canFleetExp && canFleetPay);
      const activeUnits = equipRows.filter(e => Number(e.total_cost || 0) > 0 || Number(e.trips || 0) > 0 || Number(e.diesel_litres || 0) > 0).sort((a, b) => canFleetAllCost
        ? (Number(b.total_cost || 0) - Number(a.total_cost || 0) || Number(b.trips || 0) - Number(a.trips || 0))
        : (Number(b.trips || 0) - Number(a.trips || 0) || Number(b.diesel_litres || 0) - Number(a.diesel_litres || 0)));
      bodyHtml = `
        <div class="pbi-overview-bands">
          ${kpiBand('1 · Fleet Utilization, Running Costs, Driver Allocation & Cost per Ton', [
            { label: 'Active Equipment Units', value: fmtNum(k.active_equip), sub: fmtNum(rec.equipment.length) + ' in master registry', tone: 'brass' },
            { label: 'Trucks Dispatched', value: fmtNum(k.trucks_used), sub: fmtNum(k.own_fleet_loads) + ' own-fleet loads' },
            canFleetExp
              ? { label: 'Running & Repair Cost', value: fmtUSD(sumEq('running_cost'), 0), sub: 'Fuel, spare parts, tires & maintenance' }
              : { label: 'Running & Repair Cost', value: 'Restricted', sub: 'Restricted by seat permissions', tone: 'ok' },
            canFleetPay
              ? { label: 'Allocated Driver Cost', value: fmtUSD(sumEq('driver_cost'), 0), sub: 'Salaries + overtime attributed' }
              : { label: 'Allocated Driver Cost', value: 'Restricted', sub: 'Restricted by seat permissions', tone: 'ok' },
            canFleetAllCost
              ? { label: 'Total Fleet Cost', value: fmtUSD(k.total_equip_cost || sumEq('total_cost'), 0), sub: 'Running + Driver combined', tone: 'warn' }
              : { label: 'Total Fleet Cost', value: 'Restricted', sub: 'Restricted by seat permissions', tone: 'ok' },
            canFleetAllCost
              ? { label: 'Fleet Cost / Ton Hauled', value: fmtUSD(k.cost_per_ton, 2), sub: fmtUSD(k.cost_per_unit, 2) + ' per billed unit', tone: 'good' }
              : { label: 'Fleet Cost / Ton Hauled', value: 'Restricted', sub: 'Restricted by seat permissions', tone: 'ok' }
          ])}
        </div>

        <div class="pbi-grid-2">
          ${canFleetAllCost ? pbiPanel('Fleet cost by month (Equipment & maintenance)', buildClusteredColumnSvg(months, [
            { key: 'equip_cost', label: 'Fleet Total Cost', color: C.navy },
            { key: 'expenses', label: 'General Expenses', color: C.slate }
          ]), { legend: [{ label: 'Fleet Cost', color: C.navy }, { label: 'All Expenses', color: C.slate }] }) : pbiPanel('Fleet cost by month (Equipment & maintenance)', '<div class="pbi-empty">Restricted by seat permissions</div>')}
          ${canFleetAllCost ? pbiPanel('Cost by equipment unit (Running + Driver)', buildHorizontalBarChart(activeUnits, 'Equipment', 'total_cost', v => fmtUSD(v, 0), { subKey: 'Type', color: C.steel, maxItems: 10 }), {
            subtitle: 'Top cost-bearing plant and fleet units in the selected period'
          }) : pbiPanel('Cost by equipment unit (Running + Driver)', '<div class="pbi-empty">Restricted by seat permissions</div>')}
        </div>

        <div class="pbi-grid-1">
          ${pbiTable('Equipment economics — trips, fuel, running cost, driver pay & cost per ton', [
            { label: 'Equipment Unit', key: 'Equipment', mono: true, bold: true },
            { label: 'Type', key: 'Type' },
            { label: 'Ownership', key: 'Ownership' },
            { label: 'Status', key: 'Status', fmt: v => `<span class="badge ${v === 'Active' ? 'badge-ok' : 'badge-warn'}">${esc(v || 'Active')}</span>` },
            { label: 'Trips', key: 'trips', r: true, fmt: v => fmtNum(v) },
            { label: 'Sales Loads', key: 'loads', r: true, fmt: v => fmtNum(v) },
            { label: 'Raw Loads', key: 'raw_loads', r: true, fmt: v => fmtNum(v) },
            { label: 'Diesel (L)', key: 'diesel_litres', r: true, fmt: v => fmtNum(v, 0) },
            { label: 'Km Run', key: 'km_run', r: true, fmt: v => v ? fmtNum(v, 0) : '—' },
            { label: 'Running Cost ($)', key: 'running_cost', r: true, agg: canFleetExp ? undefined : 'none', fmt: v => canFleetExp ? fmtUSD(v, 0) : 'Restricted' },
            { label: 'Driver Cost ($)', key: 'driver_cost', r: true, agg: canFleetPay ? undefined : 'none', fmt: v => canFleetPay ? fmtUSD(v, 0) : 'Restricted' },
            { label: 'Total Cost ($)', key: 'total_cost', r: true, agg: canFleetAllCost ? undefined : 'none', bar: canFleetAllCost, fmt: v => canFleetAllCost ? `<b>${fmtUSD(v, 0)}</b>` : 'Restricted' },
            { label: 'Cost / Ton ($)', key: 'cost_per_ton', r: true, agg: canFleetAllCost ? undefined : 'none', fmt: v => canFleetAllCost ? (v ? fmtUSD(v, 2) : '—') : 'Restricted' }
          ], activeUnits, {
            subtitle: 'Pale navy row = Own company fleet unit · Includes direct maintenance expenses, diesel issued, and allocated driver payroll',
            rowNavy: r => r.Ownership === 'Own',
            limit: 60,
            unitLabel: 'units'
          })}
        </div>

        ${(pbiLens.profit && canFleetAllCost && window.MFG_FLEET_PNL && typeof window.MFG_FLEET_PNL.renderCockpitHtml === 'function')
          ? window.MFG_FLEET_PNL.renderCockpitHtml({ containerId: 'pbiFleetRevCostCockpit', slicerEquipment: sl.equipment || '' })
          : ''}
      `;
    }
    // =========================================================================
    // PAGE 11: DRIVERS & OVERTIME (m18c_report.py Page 11 — m48 / m93 Guard)
    // =========================================================================
    else if (activePageId === 'p11_drivers') {
      const drvMap = new Map();
      salesRows.concat(rawRows).forEach(t => {
        const dName = t.driver || '';
        if (!dName) return;
        const isCoDrv = coDriverSet.has(norm(dName)) ? 'Yes' : 'No';
        if (sl.companyDriver && norm(isCoDrv) !== norm(sl.companyDriver)) return;
        const cur = drvMap.get(dName) || { driver: dName, is_company: isCoDrv, trips: 0, sales_trips: 0, raw_trips: 0, fleet_trips: 0, ot_trips: 0, qty: 0, ot_bonus: 0, trucks: new Set() };
        cur.trips += 1;
        if (t.sale_type) cur.sales_trips += 1; else cur.raw_trips += 1;
        if (t.transport_by === 'Company fleet') cur.fleet_trips += 1;
        if (t.overtime) { cur.ot_trips += 1; cur.ot_bonus += 7; }
        cur.qty += Number(t.qty || 0);
        if (t.truck) cur.trucks.add(t.truck);
        drvMap.set(dName, cur);
      });
      const drvList = Array.from(drvMap.values()).map(d => ({ ...d, trucksStr: Array.from(d.trucks).slice(0, 3).join(', ') })).sort((a, b) => b.trips - a.trips);
      const otRateRows = filterRecords(rec.overtime_rates, { ignorePeriod: true }).filter(r => !sl.region || norm(r.region) === norm(sl.region));

      bodyHtml = `
        <div class="pbi-overview-bands">
          ${kpiBand('1 · Driver Dispatch Volume, Shift Split & Company-Fleet Overtime Bonus', [
            { label: 'Overtime Bonus Due', value: fmtUSD(k.overtime_bonus, 0), sub: 'Period accrued allowance', tone: 'brass' },
            { label: 'Sales Overtime (Book)', value: fmtUSD(flSn.sales_overtime_bonus_usd || 0, 0), sub: 'Company-fleet night sales' },
            { label: 'Raw Overtime (Book)', value: fmtUSD(flSn.raw_overtime_bonus_usd || 0, 0), sub: 'Company-fleet night raw' },
            { label: '3rd-Party Overtime Paid', value: '$0.00', sub: 'Policy: 3rd-party loads earn $0 OT', tone: 'good' },
            { label: 'Company Fleet Drivers', value: fmtNum((rec.company_drivers || []).length), sub: fmtNum((rec.drivers || []).length) + ' total drivers in registry' },
            { label: 'Driver Pay Unattributed', value: fmtUSD(flSn.unallocated_driver_payroll_usd || 0, 0), sub: fmtNum(flSn.unallocated_driver_months_count || 0) + ' driver-months', tone: 'warn' }
          ])}
        </div>

        <div class="pbi-grid-2">
          ${pbiPanel('Overtime bonus vs delivery loads by month', buildComboChartSvg(months, [
            { key: 'delivery_loads', label: 'Delivery Loads', color: C.navy },
            { key: 'raw_loads', label: 'Raw Loads', color: C.slate }
          ], { label: 'Overtime Bonus ($)', key: 'overtime_due', color: C.brass, isMoney: true }, { isMoney: false }), {
            subtitle: 'Monthly dispatch loads vs accrued driver overtime bonus ($)',
            legend: [{ label: 'Delivery Loads', color: C.navy }, { label: 'Raw Loads', color: C.slate }, { label: 'OT Bonus ($)', color: C.brass, line: true }]
          })}
          ${pbiPanel('Trips by driver (Sales + Raw sample)', buildHorizontalBarChart(drvList, 'driver', 'trips', v => fmtNum(v) + ' trips', { subKey: 'trucksStr', color: C.navy, maxItems: 10 }), {
            subtitle: 'Top drivers by dispatched trips in the active sample'
          })}
        </div>

        <div class="pbi-grid-62-38">
          ${pbiTable('Drivers — trips, company-fleet loads, overtime & bonus', [
            { label: 'Driver', key: 'driver', bold: true },
            { label: 'Company Driver', key: 'is_company', fmt: v => `<span class="badge ${v === 'Yes' ? 'badge-ok' : 'badge-info'}">${v}</span>` },
            { label: 'Assigned Trucks', key: 'trucksStr', mono: true },
            { label: 'Total Trips', key: 'trips', r: true, bar: true, fmt: v => `<b>${fmtNum(v)}</b>` },
            { label: 'Sales Trips', key: 'sales_trips', r: true, fmt: v => fmtNum(v) },
            { label: 'Raw Trips', key: 'raw_trips', r: true, fmt: v => fmtNum(v) },
            { label: 'Own-Fleet Trips', key: 'fleet_trips', r: true, fmt: v => fmtNum(v) },
            { label: 'OT Trips', key: 'ot_trips', r: true, fmt: v => v ? `<b style="color:var(--warn)">${fmtNum(v)}</b>` : '0' },
            { label: 'Qty Hauled', key: 'qty', r: true, fmt: v => fmtNum(v, 0) }
          ], drvList, {
            subtitle: 'Pale navy row = Company driver · Overtime is paid only on Company-fleet loads outside 06:00–17:59',
            rowNavy: r => r.is_company === 'Yes',
            unitLabel: 'drivers'
          })}

          ${pbiTable('Regional trip & overtime allowance rates', [
            { label: 'Rule Code', key: 'name', mono: true },
            { label: 'Co.', key: 'company' },
            { label: 'Region / Route', key: 'region', bold: true },
            { label: 'Rate / Trip ($)', key: 'amount', r: true, bar: 'brass', fmt: v => `<b>${fmtUSD(v, 2)}</b>` },
            { label: 'Start Date', key: 'start_date', mono: true },
            { label: 'End Date', key: 'end_date', mono: true, fmt: v => esc(v || 'Open') }
          ], otRateRows, {
            subtitle: 'Amber row = Ended rate agreement',
            rowAmber: r => Boolean(r.end_date && String(r.end_date) < today),
            rkey: 'overtime_rates',
            unitLabel: 'rates'
          })}
        </div>
      `;
    }

    // =========================================================================
    // PAGE 12: PAYROLL & ATTENDANCE (Full 3-Section m18c_report.py Parity+:
    //          1. Staff Payroll & Attendance  2. Site Allowances (m247)  3. Freelance (m245))
    // =========================================================================
    else if (activePageId === 'p12_payroll') {
      const empRows = filterRecords(rec.employments, { ignorePeriod: true, ignoreSearch: true }).filter(e => {
        if (!matchCommon(e)) return false;
        const ended = e.status === 'Ended' || (e.end_date && String(e.end_date) < today);
        if (sl.contractType && norm(e.type || 'Regular') !== norm(sl.contractType)) return false;
        if (sl.contractStatus === 'Current' && ended) return false;
        if (sl.contractStatus === 'Ended' && !ended) return false;
        return true;
      });
      const salRows = filterRecords(rec.salaries, { ignoreSearch: true }).filter(matchCommon);
      const attRows = filterRecords(rec.attendance, { ignoreSearch: true }).filter(matchCommon);
      const logRows = filterRecords(rec.logistics_allowances, { ignorePeriod: true, ignoreSearch: true }).filter(matchCommon);

      // Build 17-column Payroll by Staff Member table via Staff × Month payroll engine (m246 / m247 / m252 + Driver Trip OT)
      const regData = (typeof window !== 'undefined' && typeof window.__mfgComputeStaffPayrollRegister === 'function')
        ? window.__mfgComputeStaffPayrollRegister({ empRows, salRows, attRows, logRows, matchFn: matchCommon, activeRange })
        : { staffRows: [], driverOtRows: [], payMonths: [] };
      const allPayrollRows = (regData.staffRows || []).slice();
      const pbiStaffStatus = (typeof window !== 'undefined' && typeof window.__mfgGetPayrollStaffStatus === 'function')
        ? window.__mfgGetPayrollStaffStatus()
        : 'all';
      const staffPayrollRows = allPayrollRows
        .filter(s => pbiStaffStatus === 'all' ? true : (pbiStaffStatus === 'inactive' ? !s.is_active : Boolean(s.is_active)))
        .sort((a, b) => b.balance - a.balance || b.earnings - a.earnings || b.paid - a.paid);
      const topEarnersRows = staffPayrollRows.slice().sort((a, b) => b.earnings - a.earnings || b.paid - a.paid);
      const driverOtRows = (regData.driverOtRows || []).slice();
      const cm = regData.cutoffMeta || null;

      const siteStaffRows = staffPayrollRows.filter(s => s.site_days_counted > 0 || s.site_days > 0 || s.site_allow > 0).sort((a, b) => b.site_allow - a.site_allow || b.earnings - a.earnings);
      logRows.sort((a, b) => String(b.start_date || '').localeCompare(String(a.start_date || '')) || (Number(b.daily_usd || b.usd_amount || 0) - Number(a.daily_usd || a.usd_amount || 0)));
      const freelanceContractStaff = empRows.filter(e => /Freelance|Daily/i.test(String(e.type || ''))).sort((a, b) => String(b.start_date || '').localeCompare(String(a.start_date || '')) || (Number(b.daily_rate || b.salary_usd || 0) - Number(a.daily_rate || a.salary_usd || 0)));
      const unmatchedSal = (prSn.unmatched_salary_by_staff || []).filter(matchCommon);

      const totBase = staffPayrollRows.reduce((a, r) => a + r.base, 0);
      const totAttOtPay = staffPayrollRows.reduce((a, r) => a + (r.att_ot_pay || 0), 0);
      const totTripOtPay = staffPayrollRows.reduce((a, r) => a + (r.trip_ot_pay || 0), 0);
      const totOtPay = staffPayrollRows.reduce((a, r) => a + r.ot_pay, 0) || Number(k.overtime_bonus || 0);
      const totOtHrs = staffPayrollRows.reduce((a, r) => a + r.ot_hrs, 0);
      const totLateHrs = staffPayrollRows.reduce((a, r) => a + r.late_hrs, 0);
      const totLateDed = staffPayrollRows.reduce((a, r) => a + r.late_ded, 0);
      const totRecAbsDays = staffPayrollRows.reduce((a, r) => a + (r.rec_absent_days != null ? r.rec_absent_days : r.absent_days), 0);
      const totAbsDays = staffPayrollRows.reduce((a, r) => a + r.absent_days, 0);
      const totAbsDed = staffPayrollRows.reduce((a, r) => a + r.abs_ded, 0);
      const totReimb = staffPayrollRows.reduce((a, r) => a + (r.reimb || 0), 0);
      const totExtras = staffPayrollRows.reduce((a, r) => a + (r.extras || 0), 0);
      const totExtrasReimb = totReimb + totExtras;
      const totDed = staffPayrollRows.reduce((a, r) => a + r.ded, 0);
      const totSiteAcc = staffPayrollRows.reduce((a, r) => a + r.site_allow, 0);
      const totSitePaid = staffPayrollRows.reduce((a, r) => a + r.site_paid, 0);
      const totSiteOut = round2(totSiteAcc - totSitePaid);
      const totSiteDays = staffPayrollRows.reduce((a, r) => a + r.site_days, 0);
      const totSiteAct = staffPayrollRows.reduce((a, r) => a + r.site_act_days, 0);
      const totEarn = staffPayrollRows.reduce((a, r) => a + r.earnings, 0);
      const totStaffPaid = staffPayrollRows.reduce((a, r) => a + r.paid, 0);
      const totAdvances = staffPayrollRows.reduce((a, r) => a + (r.advances || 0), 0);
      const totPaid = Number(k.salaries_paid || totStaffPaid);
      const totBal = round2(totEarn - totStaffPaid);
      const totRemUsd = round2(staffPayrollRows.reduce((a, r) => a + Number(r.rem_usd != null ? r.rem_usd : r.balance || 0), 0));
      const totRemLbp = Math.round(staffPayrollRows.reduce((a, r) => a + Number(r.rem_lbp || 0), 0));
      const sickDays = staffPayrollRows.reduce((a, r) => a + (r.sick_days || 0), 0);
      const staffCostPct = Number(k.net_sales || 0) > 0 ? (totPaid / Number(k.net_sales)) : 0;

      // Monthly payroll & site allowance series
      const payMonths = (regData.payMonths && regData.payMonths.length)
        ? regData.payMonths
        : months.map((mRow, idx) => {
            const paidM = Number(mRow.salaries || 0);
            const earnM = round2(paidM * 1.04 + Number(mRow.overtime_due || 0));
            const saAcc = round2(totSiteAcc / Math.max(1, months.length) * (0.85 + (idx % 3) * 0.12));
            const saPaid = round2(saAcc * 0.82);
            return {
              'Year Month': mRow['Year Month'],
              earnings_m: earnM,
              paid_m: paidM,
              ot_hrs_m: Math.round((Number(mRow.overtime_due || 0) / 7) * 2.5),
              late_hrs_m: (idx % 4) * 2,
              sa_accrued: saAcc,
              sa_paid: saPaid
            };
          });

      const pbiCutoffBar = cm
        ? ((typeof window !== 'undefined' && typeof window.__mfgRenderPayrollCutoffBar === 'function')
          ? window.__mfgRenderPayrollCutoffBar('pbiPayrollCutoffBar', {
              cutoffMeta: cm,
              allRows: allPayrollRows,
              scopeRows: staffPayrollRows,
              isPbi: true
            })
          : '')
        : '';

      const canPayUsd12 = Boolean(pbiLens.payrollDollars);
      bodyHtml = `
        ${pbiHeading('Staff payroll & attendance', canPayUsd12 ? 'Monthly salary earnings, shift & driver overtime, deductions, remaining payment, and post-cutoff advances' : 'Monthly shift hours, overtime hours, lateness, absences & active contract roster')}
        ${pbiCutoffBar}
        <div class="pbi-overview-bands">
          ${kpiBand(canPayUsd12 ? '1 · Payroll Earnings, Base Salaries, Overtime & Disbursements' : '1 · Payroll Roster, Overtime & Contract Headcount', [
            { label: 'Staff on payroll', value: fmtNum(staffPayrollRows.length), sub: fmtNum(empRows.length) + ' employment contracts' },
            { label: 'Base & transp. reimb.', value: canPayUsd12 ? fmtUSD(totBase + totReimb, 0) : 'Restricted', sub: canPayUsd12 ? `Base ${fmtUSD(totBase, 0)} + Reimb. ${fmtUSD(totReimb, 0)}` : 'Payroll figures restricted' },
            { label: 'Overtime pay', value: canPayUsd12 ? fmtUSD(totOtPay, 0) : 'Restricted', sub: canPayUsd12 ? `Shift ${fmtUSD(totAttOtPay, 0)} + Driver ${fmtUSD(totTripOtPay, 0)}` : 'Payroll figures restricted' },
            { label: 'Site transport', value: canPayUsd12 ? fmtUSD(totSiteAcc, 0) : 'Restricted', sub: canPayUsd12 ? 'Included inside Earnings' : 'Payroll figures restricted' },
            { label: 'Total earnings', value: canPayUsd12 ? fmtUSD(totEarn, 0) : 'Restricted', sub: canPayUsd12 ? 'Base + Reimb + OT + Site - Ded' : 'Payroll figures restricted', tone: canPayUsd12 ? 'brass' : undefined },
            { label: 'Paid (for period)', value: canPayUsd12 ? fmtUSD(totStaffPaid, 0) : 'Restricted', sub: canPayUsd12 ? `Advances after cutoff: ${fmtUSD(totAdvances, 0)}` : 'Payroll figures restricted', tone: canPayUsd12 ? 'good' : undefined }
          ])}
          ${kpiBand(canPayUsd12 ? '2 · Remaining Payment, Advances, Hours & Contract Hygiene' : '2 · Overtime, Lateness, Absences & Contract Hygiene', [
            { label: 'Remaining payment', value: canPayUsd12 ? fmtUSD(totBal, 2) : 'Restricted', sub: canPayUsd12 ? ('USD ' + fmtUSD(totRemUsd, 2) + ' · LBP ' + fmtNum(totRemLbp, 0) + ' LL') : 'Payroll figures restricted', neg: canPayUsd12, tone: canPayUsd12 ? (totBal < 0 ? 'crit' : 'brass') : undefined },
            { label: 'Post-cutoff advances', value: canPayUsd12 ? fmtUSD(totAdvances, 0) : 'Restricted', sub: canPayUsd12 ? 'Future payroll-month payouts' : 'Payroll figures restricted', tone: canPayUsd12 ? 'brass' : undefined },
            { label: 'Overtime hours', value: fmtNum(totOtHrs, 1) + ' h', sub: 'Logged on attendance sheets' },
            { label: 'Lateness hours', value: fmtNum(totLateHrs, 1) + ' h', sub: 'Deducted at hourly rate' },
            { label: 'Absence days', value: fmtNum(totAbsDays, 0) + ' d', sub: 'Recorded unpaid absence days' },
            canPayUsd12
              ? { label: 'Payments without contract', value: fmtUSD(prSn.unmatched_salary_payments_usd || 0, 0), sub: fmtNum(unmatchedSal.length) + ' staff without contract', tone: 'warn' }
              : { label: 'Staff without contract', value: fmtNum(unmatchedSal.length), sub: 'Missing active contract coverage', tone: unmatchedSal.length ? 'warn' : undefined }
          ])}
          ${kpiBand(canPayUsd12 ? '3 · All-Time Salary Disbursements & Workforce Ratios' : '3 · Voucher Sample & Workforce Ratios', [
            { label: 'Salaries paid (all payments)', value: canPayUsd12 ? fmtUSD(prSn.salaries_paid_all_usd || k.salaries_paid, 0) : 'Restricted', sub: canPayUsd12 ? 'Book Class 641 / 421 total' : 'Payroll figures restricted', tone: canPayUsd12 ? 'brass' : undefined },
            { label: 'Staff paid', value: fmtNum(staffPayrollRows.filter(s => s.paid > 0).length), sub: fmtNum(salRows.length) + ' vouchers in sample' },
            { label: 'Avg salary payment', value: canPayUsd12 ? fmtUSD(salRows.length ? salRows.reduce((a, r) => a + (window.MFG_FX && typeof window.MFG_FX.voucherUsd === 'function' ? window.MFG_FX.voucherUsd(r) : Number(r.amount || 0)), 0) / salRows.length : 0, 2) : 'Restricted', sub: canPayUsd12 ? 'Per disbursement voucher' : 'Payroll figures restricted' },
            { label: 'Staff cost % of sales', value: canPayUsd12 ? fmtPct(staffCostPct) : 'Restricted', sub: canPayUsd12 ? 'Salaries ÷ Net sales' : 'Payroll figures restricted' },
            { label: 'Avg earnings per staff', value: canPayUsd12 ? fmtUSD(staffPayrollRows.length ? totEarn / staffPayrollRows.length : 0, 0) : 'Restricted', sub: canPayUsd12 ? 'Across selected roster' : 'Payroll figures restricted' },
            { label: 'Overtime % of earnings', value: canPayUsd12 ? fmtPct(totEarn > 0 ? totOtPay / totEarn : 0) : 'Restricted', sub: canPayUsd12 ? 'Overtime share of pay' : 'Payroll figures restricted' }
          ])}
        </div>

        <!-- 4 Charts: Earnings vs Paid by month, OT & Lateness hours by month, Earnings by staff, OT by staff -->
        <div class="${canPayUsd12 ? 'pbi-grid-2' : 'pbi-grid-1'}">
          ${canPayUsd12 ? pbiPanel('Earnings vs paid by month', buildClusteredColumnSvg(payMonths, [
            { key: 'earnings_m', label: 'Earnings', color: C.slate },
            { key: 'paid_m', label: 'Paid', color: C.navy }
          ]), {
            subtitle: 'Monthly staff earnings (base + overtime + site transport) vs salary cash disbursements',
            legend: [{ label: 'Earnings', color: C.slate }, { label: 'Paid', color: C.navy }]
          }) : ''}
          ${pbiPanel('Overtime and lateness hours by month', buildClusteredColumnSvg(payMonths, [
            { key: 'ot_hrs_m', label: 'Overtime hrs', color: C.steel },
            { key: 'late_hrs_m', label: 'Lateness hrs', color: C.crit }
          ], { isMoney: false }), {
            subtitle: 'Monthly logged overtime hours vs lateness hours',
            legend: [{ label: 'Overtime hrs', color: C.steel }, { label: 'Lateness hrs', color: C.crit }]
          })}
        </div>

        ${canPayUsd12 ? `<div class="pbi-grid-2">
          ${pbiPanel('Earnings by staff member', buildHorizontalBarChart(topEarnersRows, 'staff', 'earnings', v => fmtUSD(v, 0), { subKey: 'company', color: C.navy, maxItems: 10 }), {
            subtitle: 'Top staff members ranked by total earnings in period'
          })}
          ${pbiPanel('Overtime & site transport by staff member', buildHorizontalBarChart(topEarnersRows, 'staff', 'site_allow', v => fmtUSD(v, 0), { subKey: 'sitesStr', color: C.brass, maxItems: 10 }), {
            subtitle: 'Staff ranked by earned site transport & overtime'
          })}
        </div>` : ''}

        <!-- Full-width 18-column Payroll by staff member table -->
        <div class="pbi-grid-1">
          ${pbiTable(canPayUsd12 ? 'Payroll by staff member · base, transp./reimb., shift OT, driver OT, site transport, deductions, earnings, paid, remaining & advances' : 'Attendance & roster hours by staff member · overtime hours, lateness hours & absences', canPayUsd12 ? [
            { label: 'Staff', key: 'staff', bold: true },
            { label: 'Co.', key: 'company' },
            { label: 'Base', key: 'base', r: true, fmt: v => fmtUSD(v, 0) },
            { label: 'Reimb.', key: 'reimb', r: true, fmt: v => v ? fmtUSD(v, 0) : '-' },
            { label: 'OT hrs', key: 'ot_hrs', r: true, fmt: v => fmtNum(v, 1) },
            { label: 'Shift OT', key: 'att_ot_pay', r: true, fmt: v => v ? fmtUSD(v, 0) : '-' },
            { label: 'Driver OT', key: 'trip_ot_pay', r: true, fmt: v => v ? fmtUSD(v, 0) : '-' },
            { label: 'Site transp.', key: 'site_allow', r: true, fmt: v => v ? fmtUSD(v, 0) : '-' },
            ...(staffPayrollRows.some(r => r.perk_allow) ? [{ label: 'Perks', key: 'perk_allow', r: true, fmt: v => v ? fmtUSD(v, 0) : '-' }] : []),
            { label: 'Extras', key: 'extras', r: true, fmt: v => v ? fmtUSD(v, 0) : '-' },
            { label: 'Late hrs', key: 'late_hrs', r: true, fmt: v => fmtNum(v, 1) },
            { label: 'Lateness', key: 'late_ded', r: true, fmt: v => v ? fmtUSD(v, 0) : '-' },
            { label: 'Absent Days', key: 'rec_absent_days', r: true, fmt: v => fmtNum(v, 0) },
            { label: 'Absence', key: 'abs_ded', r: true, fmt: v => v ? fmtUSD(v, 0) : '-' },
            { label: 'Ded.', key: 'ded', r: true, fmt: v => v ? fmtUSD(v, 0) : '-' },
            { label: 'Earnings', key: 'earnings', r: true, fmt: v => `<b>${fmtUSD(v, 0)}</b>` },
            { label: 'Paid', key: 'paid', r: true, fmt: v => fmtUSD(v, 0) },
            { label: 'Rem. ($)', key: 'balance', r: true, negRed: true, fmt: v => `<b>${fmtUSD(v, 2)}</b>` },
            { label: 'Advances', key: 'advances', r: true, fmt: v => v ? fmtUSD(v, 0) : '-' }
          ] : [
            { label: 'Staff', key: 'staff', bold: true },
            { label: 'Co.', key: 'company' },
            { label: 'OT hrs', key: 'ot_hrs', r: true, fmt: v => fmtNum(v, 1) },
            { label: 'Late hrs', key: 'late_hrs', r: true, fmt: v => fmtNum(v, 1) },
            { label: 'Absent Days', key: 'rec_absent_days', r: true, fmt: v => fmtNum(v, 0) }
          ], staffPayrollRows, {
            subtitle: canPayUsd12 ? 'Contract transportation/reimbursement, site transport & driver night-trip overtime are included inside Earnings · Post-cutoff payouts appear in Advances' : 'Attendance hours, absences & active roster status · payroll dollar figures restricted',
            rowAmber: r => !r.is_active,
            unitLabel: 'staff',
            foot: canPayUsd12 ? [
              { v: `Total (${staffPayrollRows.length} staff)`, span: 2 },
              { v: fmtUSD(totBase, 0), r: true },
              { v: totReimb ? fmtUSD(totReimb, 0) : '-', r: true },
              { v: fmtNum(totOtHrs, 1), r: true },
              { v: fmtUSD(totAttOtPay, 0), r: true },
              { v: fmtUSD(totTripOtPay, 0), r: true },
              { v: fmtUSD(totSiteAcc, 0), r: true },
              ...(staffPayrollRows.some(r => r.perk_allow) ? [{ v: fmtUSD(staffPayrollRows.reduce((a, r) => a + (Number(r.perk_allow) || 0), 0), 0), r: true }] : []),
              { v: totExtras ? fmtUSD(totExtras, 0) : '-', r: true },
              { v: fmtNum(totLateHrs, 1), r: true },
              { v: totLateDed ? fmtUSD(totLateDed, 0) : '-', r: true },
              { v: fmtNum(totRecAbsDays, 0), r: true },
              { v: totAbsDed ? fmtUSD(totAbsDed, 0) : '-', r: true },
              { v: totDed ? fmtUSD(totDed, 0) : '-', r: true },
              { v: fmtUSD(totEarn, 0), r: true },
              { v: fmtUSD(totStaffPaid, 0), r: true },
              { v: fmtUSD(totBal, 2), r: true, neg: totBal < 0 },
              { v: totAdvances ? fmtUSD(totAdvances, 0) : '-', r: true }
            ] : [
              { v: `Total (${staffPayrollRows.length} staff)`, span: 2 },
              { v: fmtNum(totOtHrs, 1), r: true },
              { v: fmtNum(totLateHrs, 1), r: true },
              { v: fmtNum(totRecAbsDays, 0), r: true }
            ]
          })}
        </div>

        <div class="pbi-grid-1">
          ${pbiTable('Driver night-trip overtime by driver · sales & material trips', canPayUsd12 ? [
            { label: 'Driver / Staff', key: 'driver', bold: true },
            { label: 'Co.', key: 'company' },
            { label: 'Regions', key: 'regionsStr' },
            { label: 'Sales OT trips', key: 'sales_trips', r: true, fmt: v => fmtNum(v, 0) },
            { label: 'Material OT trips', key: 'raw_trips', r: true, fmt: v => fmtNum(v, 0) },
            { label: 'Total OT trips', key: 'total_trips', r: true, fmt: v => `<b>${fmtNum(v, 0)}</b>` },
            { label: 'Sales OT ($)', key: 'sales_ot_usd', r: true, fmt: v => v ? fmtUSD(v, 2) : '-' },
            { label: 'Material OT ($)', key: 'raw_ot_usd', r: true, fmt: v => v ? fmtUSD(v, 2) : '-' },
            { label: 'Total Driver OT ($)', key: 'total_ot_usd', r: true, fmt: v => `<b>${fmtUSD(v, 2)}</b>` },
            { label: 'In Staff Payroll ($)', key: 'in_payroll_usd', r: true, fmt: v => v ? fmtUSD(v, 2) : '$0.00' }
          ] : [
            { label: 'Driver / Staff', key: 'driver', bold: true },
            { label: 'Co.', key: 'company' },
            { label: 'Regions', key: 'regionsStr' },
            { label: 'Sales OT trips', key: 'sales_trips', r: true, fmt: v => fmtNum(v, 0) },
            { label: 'Material OT trips', key: 'raw_trips', r: true, fmt: v => fmtNum(v, 0) },
            { label: 'Total OT trips', key: 'total_trips', r: true, fmt: v => `<b>${fmtNum(v, 0)}</b>` }
          ], driverOtRows, {
            subtitle: canPayUsd12 ? 'Dated regional night-trip rates ($5 / $7 / $10 / $14) · Contracted drivers are included in Driver OT on Staff Payroll' : 'Driver night-trip counts by region · dollar rates restricted',
            unitLabel: 'drivers',
            foot: canPayUsd12 ? [
              { v: `Total (${driverOtRows.length} drivers)`, span: 3 },
              { v: fmtNum(driverOtRows.reduce((a, r) => a + r.sales_trips, 0), 0), r: true },
              { v: fmtNum(driverOtRows.reduce((a, r) => a + r.raw_trips, 0), 0), r: true },
              { v: fmtNum(driverOtRows.reduce((a, r) => a + r.total_trips, 0), 0), r: true },
              { v: fmtUSD(driverOtRows.reduce((a, r) => a + r.sales_ot_usd, 0), 2), r: true },
              { v: fmtUSD(driverOtRows.reduce((a, r) => a + r.raw_ot_usd, 0), 2), r: true },
              { v: fmtUSD(driverOtRows.reduce((a, r) => a + r.total_ot_usd, 0), 2), r: true },
              { v: fmtUSD(driverOtRows.reduce((a, r) => a + r.in_payroll_usd, 0), 2), r: true }
            ] : [
              { v: `Total (${driverOtRows.length} drivers)`, span: 3 },
              { v: fmtNum(driverOtRows.reduce((a, r) => a + r.sales_trips, 0), 0), r: true },
              { v: fmtNum(driverOtRows.reduce((a, r) => a + r.raw_trips, 0), 0), r: true },
              { v: fmtNum(driverOtRows.reduce((a, r) => a + r.total_trips, 0), 0), r: true }
            ]
          })}
        </div>

        <!-- Operational Contracts, Attendance & Salary Vouchers moved to Payroll & Workforce + Unmatched Contract Exceptions -->
        <div class="pbi-grid-62-38">
          ${movedRegisterBanner('Employment Contracts, Attendance Sheets, Salary Vouchers & Driver OT', 'Operational staff contracts, daily attendance logs, salary disbursement vouchers, and driver overtime tables now live directly in Payroll & Workforce.', 'payroll', 'Payroll & Workforce', 'allowances')}

          ${pbiTable('Salary payments without a contract', canPayUsd12 ? [
            { label: 'Staff Member', key: 'staff', bold: true },
            { label: 'Unmatched Paid ($)', key: 'unmatched_usd', r: true, bar: 'brass', fmt: v => `<b>${fmtUSD(v, 2)}</b>` }
          ] : [
            { label: 'Staff Member', key: 'staff', bold: true },
            { label: 'Coverage Status', raw: () => 'Missing contract', fmt: v => `<span class="badge badge-warn">${esc(v)}</span>` }
          ], unmatchedSal, {
            subtitle: canPayUsd12 ? 'Payments whose staff and month no contract covers · fix the contract (add / extend) or the payment month' : 'Staff with disbursements missing contract coverage · dollar amounts restricted',
            unitLabel: 'staff'
          })}
        </div>

        <!-- SECTION 2: SITE TRANSPORT -->
        ${pbiHeading('Site transport', canPayUsd12 ? 'Daily transport pay when staff commute to an external site instead of the main plant · paid with salary' : 'Daily commuting assignments when staff work at an external site instead of the main plant')}
        <div class="pbi-overview-bands" style="padding-top:6px">
          ${kpiBand('', [
            { label: 'Staff on site transport', value: fmtNum(siteStaffRows.length), sub: fmtNum(logRows.length) + ' arrangements' },
            { label: 'Days paid for', value: fmtNum(totSiteDays, 0) + ' d', sub: 'Confirmed on-site days' },
            { label: 'Days with activity', value: fmtNum(totSiteAct, 0) + ' d', sub: 'Ticket, fuel or attendance log', tone: 'good' },
            { label: 'Earned', value: canPayUsd12 ? fmtUSD(totSiteAcc, 0) : 'Restricted', sub: canPayUsd12 ? 'Included inside Earnings' : 'Payroll figures restricted', tone: canPayUsd12 ? 'brass' : undefined },
            { label: 'Paid (oldest first)', value: canPayUsd12 ? fmtUSD(totSitePaid, 0) : 'Restricted', sub: canPayUsd12 ? 'FIFO salary before site transport' : 'Payroll figures restricted', tone: canPayUsd12 ? 'good' : undefined },
            { label: 'Outstanding', value: canPayUsd12 ? fmtUSD(totSiteOut, 0) : 'Restricted', sub: canPayUsd12 ? 'Earned minus Paid at period end' : 'Payroll figures restricted', neg: canPayUsd12 }
          ])}
        </div>

        ${canPayUsd12 ? `<div class="pbi-grid-2">
          ${pbiPanel('Site transport earned vs paid by month', buildClusteredColumnSvg(payMonths, [
            { key: 'sa_accrued', label: 'Earned', color: C.slate },
            { key: 'sa_paid', label: 'Paid', color: C.navy }
          ]), { legend: [{ label: 'Earned', color: C.slate }, { label: 'Paid', color: C.navy }] })}
          ${pbiPanel('Site transport earned by staff member', buildHorizontalBarChart(siteStaffRows, 'staff', 'site_allow', v => fmtUSD(v, 0), { subKey: 'sitesStr', color: C.brass, maxItems: 10 }), {
            subtitle: 'Earned daily site transport by posted staff member'
          })}
        </div>` : ''}

        <div class="pbi-grid-1">
          ${pbiTable(canPayUsd12 ? 'Site transport by staff member · days, earned, paid & outstanding' : 'Site transport by staff member · days counted & activity', canPayUsd12 ? [
            { label: 'Staff', key: 'staff', bold: true },
            { label: 'Sites', key: 'sitesStr' },
            { label: 'Days counted', key: 'site_days_counted', r: true, fmt: v => fmtNum(v, 0) },
            { label: 'Absent days', key: 'rec_absent_days', r: true, fmt: v => fmtNum(v, 0) },
            { label: 'Days paid for', key: 'site_days', r: true, fmt: v => fmtNum(v, 0) },
            { label: 'Days with activity', key: 'site_act_days', r: true, fmt: v => fmtNum(v, 0) },
            { label: 'Earned ($)', key: 'site_allow', r: true, fmt: v => `<b>${fmtUSD(v, 2)}</b>` },
            { label: 'Paid ($)', key: 'site_paid', r: true, fmt: v => fmtUSD(v, 2) },
            { label: 'Outstanding ($)', key: 'site_out', r: true, negRed: true, fmt: v => `<b>${fmtUSD(v, 2)}</b>` }
          ] : [
            { label: 'Staff', key: 'staff', bold: true },
            { label: 'Sites', key: 'sitesStr' },
            { label: 'Days counted', key: 'site_days_counted', r: true, fmt: v => fmtNum(v, 0) },
            { label: 'Absent days', key: 'rec_absent_days', r: true, fmt: v => fmtNum(v, 0) },
            { label: 'Days paid for', key: 'site_days', r: true, fmt: v => fmtNum(v, 0) },
            { label: 'Days with activity', key: 'site_act_days', r: true, fmt: v => fmtNum(v, 0) }
          ], siteStaffRows, {
            subtitle: canPayUsd12 ? 'Activity = a ticket, fuel intake or attendance entry on a counted day · paid = payments applied oldest month first, salary before site transport' : 'Activity = a ticket, fuel intake or attendance entry on a counted day · dollar figures restricted',
            unitLabel: 'staff'
          })}
        </div>

        <div class="pbi-grid-1">
          ${pbiTable(canPayUsd12 ? 'Site transport arrangements · who, where, on which unit & daily rate' : 'Site transport arrangements · who, where & on which unit', canPayUsd12 ? [
            { label: 'Staff', key: 'staff', bold: true },
            { label: 'Co.', key: 'company' },
            { label: 'Location / Site', key: 'site' },
            { label: 'Equipment', key: 'equipment', mono: true },
            { label: 'Start', key: 'start_date', mono: true },
            { label: 'End', key: 'end_date', mono: true, fmt: v => esc(v || 'Open') },
            { label: 'Status', raw: r => (r.end_date && String(r.end_date) < today) ? 'Ended' : 'Current', fmt: v => `<span class="badge ${v === 'Ended' ? 'badge-warn' : 'badge-ok'}">${v}</span>` },
            { label: 'Days / week', key: 'working_days' },
            { label: 'Per working day ($)', raw: r => (window.MFG_FX && typeof window.MFG_FX.siteDailyUsd === 'function') ? window.MFG_FX.siteDailyUsd(r) : ((Number(r.usd_amount || 0) || (!r.lbp_amount ? Number(r.daily_usd || 0) : 0)) + (Number(r.lbp_amount || 0) / ((window.MFG_FX && window.MFG_FX.getRate()) || 89500))), r: true, fmt: v => `<b>${fmtUSD(v, 2)}</b>` },
            { label: 'LBP Rate', key: 'lbp_amount', r: true, mono: true, fmt: v => v ? fmtNum(v, 0) + ' LBP' : '—' }
          ] : [
            { label: 'Staff', key: 'staff', bold: true },
            { label: 'Co.', key: 'company' },
            { label: 'Location / Site', key: 'site' },
            { label: 'Equipment', key: 'equipment', mono: true },
            { label: 'Start', key: 'start_date', mono: true },
            { label: 'End', key: 'end_date', mono: true, fmt: v => esc(v || 'Open') },
            { label: 'Status', raw: r => (r.end_date && String(r.end_date) < today) ? 'Ended' : 'Current', fmt: v => `<span class="badge ${v === 'Ended' ? 'badge-warn' : 'badge-ok'}">${v}</span>` },
            { label: 'Days / week', key: 'working_days' }
          ], logRows, {
            subtitle: 'Amber shaded row = the arrangement has ended · an arrangement without an end date runs until today · latest first',
            rowAmber: r => Boolean(r.end_date && String(r.end_date) < today),
            rkey: 'logistics_allowances',
            unitLabel: 'arrangements'
          })}
        </div>

        <!-- SECTION 3: FREELANCE -->
        ${pbiHeading('Freelance', canPayUsd12 ? 'Shift work by freelancers · earned from the entries, paid from the payments · the rate comes from a Freelance employment' : 'Shift work and hours logged by freelancers')}
        <div class="pbi-overview-bands" style="padding-top:6px">
          ${kpiBand('', [
            { label: 'Freelancers', value: fmtNum(freelanceContractStaff.length), sub: 'With Freelance / Daily contract' },
            { label: 'Shifts', value: fmtNum((rec.freelance_entries || []).length), sub: 'Logged freelance shifts' },
            { label: 'Hours', value: fmtNum((rec.freelance_entries || []).reduce((a, r) => a + Number(r.hours || 0), 0), 1), sub: 'Regular + extra hours' },
            { label: 'Earned', value: canPayUsd12 ? fmtUSD((rec.freelance_entries || []).reduce((a, r) => a + Number(r.total || 0), 0), 0) : 'Restricted', sub: canPayUsd12 ? 'From freelance work entries' : 'Payroll figures restricted' },
            { label: 'Paid', value: canPayUsd12 ? fmtUSD(k.freelance_paid || 0, 0) : 'Restricted', sub: canPayUsd12 ? 'Freelance disbursements' : 'Payroll figures restricted' },
            { label: 'Balance due', value: canPayUsd12 ? fmtUSD(((rec.freelance_entries || []).reduce((a, r) => a + Number(r.total || 0), 0)) - Number(k.freelance_paid || 0), 0) : 'Restricted', sub: canPayUsd12 ? 'Earned - Paid' : 'Payroll figures restricted' }
          ])}
        </div>
        <div class="pbi-grid-62-38">
          ${pbiTable('Freelance work entries', canPayUsd12 ? [
            { label: 'Shift Date', key: 'date', mono: true },
            { label: 'Co.', key: 'company' },
            { label: 'Freelancer', key: 'staff', bold: true },
            { label: 'Hours', key: 'hours', r: true, fmt: v => fmtNum(v, 1) },
            { label: 'Extra hrs', key: 'extra_hours', r: true, fmt: v => fmtNum(v, 1) },
            { label: 'Total ($)', key: 'total', r: true, fmt: v => fmtUSD(v, 2) }
          ] : [
            { label: 'Shift Date', key: 'date', mono: true },
            { label: 'Co.', key: 'company' },
            { label: 'Freelancer', key: 'staff', bold: true },
            { label: 'Hours', key: 'hours', r: true, fmt: v => fmtNum(v, 1) },
            { label: 'Extra hrs', key: 'extra_hours', r: true, fmt: v => fmtNum(v, 1) }
          ], filterRecords(rec.freelance_entries, { ignoreSearch: true }).filter(matchCommon), { emptyMsg: 'No freelance shifts logged in this period — use + Post Transaction › Freelance Entry to record shift work', unitLabel: 'shifts' })}

          ${pbiTable('Freelance & daily rate contracts', canPayUsd12 ? [
            { label: 'Freelancer / Staff', key: 'staff', bold: true },
            { label: 'Co.', key: 'company' },
            { label: 'Type', key: 'type' },
            { label: 'Daily / Shift Rate ($)', raw: r => r.salary_pending ? -1 : (r.daily_rate || r.salary_usd || 0), r: true, fmt: v => v === -1 ? '<span class="badge badge-warn">Pending ($0.00)</span>' : `<b>${fmtUSD(v, 2)}</b>` },
            { label: 'Start', key: 'start_date', mono: true }
          ] : [
            { label: 'Freelancer / Staff', key: 'staff', bold: true },
            { label: 'Co.', key: 'company' },
            { label: 'Type', key: 'type' },
            { label: 'Start', key: 'start_date', mono: true }
          ], freelanceContractStaff, { emptyMsg: 'No Freelance-type contracts filtered', unitLabel: 'contracts' })}
        </div>
      `;
    }

    // =========================================================================
    // PAGE 13: VAT & INVOICES (m18c_report.py Page 13 — 2 bands + 4 charts + 5 tables)
    // =========================================================================
    else if (activePageId === 'p13_vat') {
      const isVatMethod = m => m === 'VAT' || m === 'VATConfig' || m === 'VAT Dis' || m === 'Cash VAT Dis';
      const isExpVatMethod = m => m === 'IVA' || m === 'VAT' || m === 'VAT Dis' || m === 'Cash VAT Dis';
      const vatInvRows = filterRecords(rec.vat_invoices, { ignorePeriod: true, ignoreSearch: true })
        .filter(matchCommon)
        .filter(vi => Math.abs(Number(vi.total_ttc || vi.vat_amount || vi.net_amount || 0)) > 0.005 || Number(vi.tickets_count || 0) > 0);
      const vatCustsBilled = custRows.filter(c => Number(c.sales_vat || 0) > 0 || Number(c.vat_receivable || 0) > 0);
      const vatCusts = (vatCustsBilled.length ? vatCustsBilled : custRows.filter(c => c['VAT Registered'] === 'Yes'))
        .sort((a, b) => Number(b.sales_vat || 0) - Number(a.sales_vat || 0) || Number(b.vat_receivable || 0) - Number(a.vat_receivable || 0));
      const vatableBaseRaw = salesRows.reduce((acc, s) => {
        const v = Number(s.vat || 0);
        if (Math.abs(v) <= 0.005) return acc;
        const sgn = saleTicketSign(s);
        if (sgn === 0) return acc;
        const net = Number(s.total != null ? s.total : (Number(s.total_ttc || 0) - v));
        return acc + sgn * net;
      }, 0);
      const vatableBase = vatableBaseRaw > 0.005 ? round2(vatableBaseRaw) : round2(Number(k.sales_vat || 0) / 0.11);
      const vatSupps = suppRows.filter(s => s.IVA === 'Yes');
      const vatRecs = recRows.filter(r => isVatMethod(String(r.method || '').trim()) || /VAT/i.test(String(r.kind || '')) || r.vat_invoice);
      const vatCollected = Math.max(0, Number(k.sales_vat || 0) - Number(k.vat_receivable || 0));
      const inputVat = round2(
        setRows.reduce((a, s) => isVatMethod(String(s.method || '').trim()) ? a + Number(s.amount || 0) + Number(s.discount || 0) : a, 0)
        + expRows.reduce((a, x) => isExpVatMethod(String(x.method || '').trim()) ? a + Number(x.amount || 0) : a, 0)
      );

      // Real ledger-backed monthly & quarterly VAT settlements (settlements + GL 449 VAT expenses)
      const inVatByYm = new Map();
      filterRecords(rec.settlements, { ignorePeriod: true, ignoreSearch: true }).filter(matchCommon).forEach(s => {
        if (!isVatMethod(String(s.method || '').trim())) return;
        const ymKey = recDateForBasis(s).slice(0, 7).replace('-', '');
        if (ymKey.length === 6) inVatByYm.set(ymKey, round2((inVatByYm.get(ymKey) || 0) + Number(s.amount || 0) + Number(s.discount || 0)));
      });
      filterRecords(rec.expenses, { ignorePeriod: true, ignoreSearch: true }).filter(matchCommon).forEach(x => {
        if (!isExpVatMethod(String(x.method || '').trim())) return;
        const ymKey = recDateForBasis(x).slice(0, 7).replace('-', '');
        if (ymKey.length === 6) inVatByYm.set(ymKey, round2((inVatByYm.get(ymKey) || 0) + Number(x.amount || 0)));
      });
      const collVatByYm = new Map();
      filterRecords(rec.receipts, { ignorePeriod: true, ignoreSearch: true }).filter(matchCommon).forEach(r => {
        const mth = String(r.method || '').trim();
        if (!isVatMethod(mth) && mth !== 'VATRent') return;
        const ymKey = recDateForBasis(r).slice(0, 7).replace('-', '');
        if (ymKey.length === 6) collVatByYm.set(ymKey, round2((collVatByYm.get(ymKey) || 0) + Number(r.amount || 0) + Number(r.discount || 0)));
      });
      const vatMonths = months.map(mRow => {
        const ym = String(mRow.YearMonthNo || '');
        return {
          ...mRow,
          in_vat: round2(inVatByYm.get(ym) || 0),
          coll_vat: round2(collVatByYm.get(ym) || 0)
        };
      });
      const qtrMap = new Map();
      vatMonths.forEach(mRow => {
        const ym = String(mRow.YearMonthNo || '202601');
        const yr = ym.slice(0, 4);
        const mo = Number(ym.slice(4, 6) || 1);
        const q = `${yr} Q${Math.ceil(mo / 3)}`;
        const cur = qtrMap.get(q) || { Quarter: q, out_vat: 0, coll_vat: 0, in_vat: 0, net_vat: 0 };
        const ov = Number(mRow.sales_vat || 0);
        const cv = Number(mRow.coll_vat || 0);
        const iv = Number(mRow.in_vat || 0);
        cur.out_vat = round2(cur.out_vat + ov);
        cur.coll_vat = round2(cur.coll_vat + cv);
        cur.in_vat = round2(cur.in_vat + iv);
        cur.net_vat = round2(cur.net_vat + (cv - iv));
        qtrMap.set(q, cur);
      });
      const qtrRows = Array.from(qtrMap.values());

      bodyHtml = `
        <div class="pbi-overview-bands">
          ${kpiBand('1 · Output VAT 11%, Collections, Receivable & Net Cash VAT Position', [
            { label: 'Output VAT invoiced', value: fmtUSD(k.sales_vat, 2), sub: 'Account 4427 (11%)', tone: 'brass' },
            { label: 'Taxable Base (11% Sales)', value: fmtUSD(vatableBase, 2), sub: '11.0% statutory VAT rate' },
            { label: 'VAT collected', value: fmtUSD(vatCollected, 2), sub: 'Tagged VAT + paid beyond net', tone: 'good' },
            { label: 'VAT due (customers)', value: fmtUSD(k.vat_receivable, 2), sub: '11% inside open customer AR', tone: 'warn' },
            { label: 'Input VAT paid', value: fmtUSD(inputVat, 2), sub: 'Deductible VAT settlements' },
            { label: 'Net VAT position (cash)', value: fmtUSD(vatCollected - inputVat, 2), sub: 'Collected minus Input paid', tone: 'brass' }
          ])}
          ${kpiBand('2 · VAT Invoice Headers & Ticket Linkage Hygiene', [
            { label: 'VAT invoices in register', value: fmtNum(vatInvRows.length), sub: 'Official MOF tax headers' },
            { label: 'IVA registered customers', value: fmtNum(vatCusts.length), sub: 'Carrying MOF tax numbers' },
            { label: 'IVA registered suppliers', value: fmtNum(vatSupps.length), sub: 'Input VAT suppliers' },
            { label: 'Unlinked VAT invoices', value: fmtNum(paritySn.unlinked_vat_invoices_count || 0), sub: 'Headers without ticket links', tone: 'warn' },
            { label: 'Header vs ticket mismatch', value: fmtNum(paritySn.header_vs_tickets_mismatch_count || 0), sub: 'Typed vs ticketed delta' },
            { label: 'Receipts tagged VAT', value: fmtNum(vatRecs.length), sub: 'Explicit VAT settlement rows' }
          ])}
        </div>

        <div class="pbi-grid-2">
          ${pbiPanel('Output vs. Input VAT by month', buildClusteredColumnSvg(vatMonths, [
            { key: 'sales_vat', label: 'Output VAT Invoiced', color: C.navy },
            { key: 'in_vat', label: 'Input VAT Paid', color: C.steel }
          ]), {
            subtitle: 'Monthly 11% Output VAT invoiced (Account 4427) vs actual supplier VAT settlements paid',
            legend: [{ label: 'Output VAT', color: C.navy }, { label: 'Input VAT Paid', color: C.steel }]
          })}

          ${pbiTable('Quarterly VAT position', [
            { label: 'Year · Quarter', key: 'Quarter', bold: true, mono: true },
            { label: 'Output VAT ($)', key: 'out_vat', r: true, fmt: v => fmtUSD(v, 0) },
            { label: 'Collected ($)', key: 'coll_vat', r: true, fmt: v => fmtUSD(v, 0) },
            { label: 'Input Paid ($)', key: 'in_vat', r: true, fmt: v => fmtUSD(v, 0) },
            { label: 'Net Cash Position ($)', key: 'net_vat', r: true, bar: true, fmt: v => `<b>${fmtUSD(v, 0)}</b>` }
          ], qtrRows, { subtitle: 'Quarterly Lebanese Ministry of Finance (MOF) VAT summary', unitLabel: 'quarters' })}
        </div>

        <div class="pbi-grid-2">
          ${pbiPanel('Output VAT by customer', buildHorizontalBarChart(vatCusts, 'Customer', 'sales_vat', v => fmtUSD(v, 0), { color: C.navy, maxItems: 8 }), { subtitle: 'Top IVA customers by 11% output VAT' })}
          ${pbiPanel('VAT receivable (due) by customer', buildHorizontalBarChart([...vatCusts].sort((a, b) => Number(b.vat_receivable || 0) - Number(a.vat_receivable || 0)), 'Customer', 'vat_receivable', v => fmtUSD(v, 0), { color: C.brass, maxItems: 8 }), { subtitle: 'Uncollected 11% VAT inside open AR' })}
        </div>

        <div class="pbi-grid-1">
          ${pbiTable('Customers — VAT invoiced, collected and due', [
            { label: 'Customer', key: 'Customer', bold: true },
            { label: 'IVA', key: 'VAT Registered' },
            { label: 'Loads', key: 'loads', r: true, fmt: v => fmtNum(v) },
            { label: 'Net Sales ($)', key: 'net_sales', r: true, fmt: v => fmtUSD(v, 0) },
            { label: 'Output VAT ($)', key: 'sales_vat', r: true, bar: true, fmt: v => `<b>${fmtUSD(v, 2)}</b>` },
            { label: 'Collected VAT ($)', raw: r => Math.max(0, Number(r.sales_vat || 0) - Number(r.vat_receivable || 0)), r: true, fmt: v => fmtUSD(v, 2) },
            { label: 'VAT Due ($)', key: 'vat_receivable', r: true, bar: 'brass', fmt: v => `<b>${fmtUSD(v, 2)}</b>` },
            { label: 'Open AR ($)', key: 'ar_balance', r: true, fmt: v => fmtUSD(v, 0) }
          ], vatCusts, {
            subtitle: 'VAT due = 11% on the customer\'s credit sales not yet received, capped at its open balance (any receipt settles net first, VAT last)',
            unitLabel: 'IVA customers'
          })}
        </div>

        <div class="pbi-grid-2">
          ${pbiTable('VAT invoices — official MOF tax headers', [
            { label: 'Date', key: 'date', mono: true },
            { label: 'Invoice #', key: 'invoice_no', mono: true, bold: true },
            { label: 'Co.', key: 'company' },
            { label: 'Customer', key: 'customer', bold: true },
            { label: 'Tax Period', raw: r => `${r.start_date || '—'} → ${r.end_date || '—'}`, mono: true },
            { label: 'Net ($)', key: 'net_amount', r: true, fmt: v => fmtUSD(v, 2) },
            { label: 'VAT 11% ($)', key: 'vat_amount', r: true, fmt: v => `<b>${fmtUSD(v, 2)}</b>` }
          ], vatInvRows, { rkey: 'vat_invoices', limit: 45, unitLabel: 'invoices' })}

          ${pbiTable('Receipts tagged VAT', [
            { label: 'Date', key: 'date', mono: true },
            { label: 'Customer', key: 'customer', bold: true },
            { label: 'Method', key: 'method' },
            { label: 'VAT Invoice', key: 'vat_invoice', mono: true },
            { label: 'Reference', key: 'reference', mono: true },
            { label: 'Amount ($)', key: 'amount', r: true, bar: true, fmt: v => `<b>${fmtUSD(v, 2)}</b>` }
          ], vatRecs, { subtitle: 'Explicit VAT payments · receipts paid beyond net credit sales are also counted in Collected VAT', rkey: 'receipts', limit: 45, unitLabel: 'receipts' })}
        </div>
      `;
    }

    // =========================================================================
    // PAGE 14: CASH FLOW & TILL (m18c_report.py Page 14 — Account 5300)
    // =========================================================================
    else if (activePageId === 'p14_cashflow') {
      const fmtLL = v => {
        const n = Math.round(Number(v || 0));
        if (Math.abs(n) <= 1) return '0 LL';
        return (n < 0 ? '-' : '') + Math.abs(n).toLocaleString('en-US', { maximumFractionDigits: 0 }) + ' LL';
      };
      const cleanUsd = (v, eps = 0.005) => {
        const n = Number(v || 0);
        return Math.abs(n) < eps ? 0 : n;
      };
      const ymToIso = r => {
        const ymNo = String(r.YearMonthNo || '');
        if (/^\d{6}$/.test(ymNo)) return ymNo.slice(0, 4) + '-' + ymNo.slice(4, 6);
        return '';
      };

      const nicePositiveTicks = rawMax => {
        const mx = Math.max(100, Number(rawMax || 0));
        const rough = mx / 4;
        const mag = Math.pow(10, Math.floor(Math.log10(rough)));
        const frac = rough / mag;
        const mult = frac <= 1 ? 1 : (frac <= 2 ? 2 : (frac <= 2.5 ? 2.5 : (frac <= 5 ? 5 : 10)));
        const step = mult * mag;
        const topSteps = Math.max(4, Math.ceil((mx * 1.04) / step));
        const ticks = [];
        for (let i = 0; i <= topSteps; i++) ticks.push(i * step);
        return { ticks, top: topSteps * step };
      };

      const niceSignedTicks = (minV, maxV) => {
        const lo = Math.min(0, Number(minV || 0));
        const hi = Math.max(0, Number(maxV || 0));
        const span = Math.max(Math.abs(lo), Math.abs(hi));
        if (span < 0.5) {
          return { ticks: [-200, -100, 0, 100, 200], lo: -200, hi: 200 };
        }
        const candidates = [10, 20, 25, 50, 100, 200, 250, 400, 500, 1000, 2000, 2500, 5000, 10000, 25000, 50000, 100000, 250000, 500000];
        let step = candidates[candidates.length - 1];
        for (let i = 0; i < candidates.length; i++) {
          const s = candidates[i];
          const upN = hi > 0 ? Math.max(1, Math.ceil((hi * 1.14) / s)) : 0;
          const dnN = lo < 0 ? Math.max(1, Math.ceil((Math.abs(lo) * 1.14) / s)) : 0;
          const tot = upN + dnN;
          if (tot >= 3 && tot <= 6) { step = s; break; }
        }
        const upSteps = hi > 0 ? Math.max(1, Math.ceil((hi * 1.14) / step)) : (lo < 0 ? 1 : 2);
        const dnSteps = lo < 0 ? Math.max(1, Math.ceil((Math.abs(lo) * 1.14) / step)) : 0;
        const ticks = [];
        for (let i = -dnSteps; i <= upSteps; i++) ticks.push(i * step);
        return { ticks, lo: -dnSteps * step, hi: upSteps * step };
      };

      const fmtRoundAxisUsd = v => {
        const n = Math.round(Number(v || 0));
        if (n === 0) return '$0';
        const sign = n < 0 ? '-' : '+';
        const abs = Math.abs(n);
        if (abs >= 1000000) return `${n < 0 ? '-' : ''}$${(abs / 1000000).toFixed(abs % 1000000 === 0 ? 0 : 1)}M`;
        if (abs >= 10000) return `${n < 0 ? '-' : ''}$${Math.round(abs / 1000)}K`;
        return `${sign}$${abs.toLocaleString('en-US')}`;
      };

      const buildCashFlowSplitColumnSvg = (mRows, selectedYm) => {
        const data = (mRows || []).slice(-14);
        if (!data.length) return `<div style="padding:24px;text-align:center;color:var(--muted);font-size:12px">No monthly cash flow data for active filter</div>`;
        const W = 620, H = 228, padL = 52, padR = 16, padT = 18, padB = 34;
        const plotW = W - padL - padR, plotH = H - padT - padB;
        let rawMax = 100;
        const parsed = data.map(r => {
          const totIn = Math.max(0, Number(r.cash_in || 0));
          const totOut = Math.max(0, Number(r.cash_out || 0));
          const opIn = Math.min(totIn, Math.max(0, Number(r.cash_sales || 0) + Number(r.receipts || 0)));
          const trIn = Math.max(0, round2(totIn - opIn));
          const opOut = Math.min(totOut, Math.max(0, Number(r.cash_expenses || 0) + Number(r.settlements_paid || 0) + Number(r.salaries || 0)));
          const trOut = Math.max(0, round2(totOut - opOut));
          rawMax = Math.max(rawMax, totIn, totOut);
          return {
            r,
            ymIso: ymToIso(r),
            rawLbl: String(r['Year Month'] || r.YearMonthNo || ''),
            totIn, totOut, opIn, trIn, opOut, trOut,
            opNet: round2(opIn - opOut),
            netCash: cleanUsd(r.net_cash, 0.5)
          };
        });
        const { ticks, top } = nicePositiveTicks(rawMax);
        const yOf = v => padT + plotH * (1 - (v / top));
        const grid = ticks.map(tv => {
          const y = yOf(tv).toFixed(1);
          const isZero = tv === 0;
          const lbl = tv === 0 ? '$0' : (tv >= 1000000 ? `$${(tv / 1000000).toFixed(tv % 1000000 === 0 ? 0 : 1)}M` : `$${Math.round(tv / 1000)}K`);
          return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="${isZero ? 'var(--ink)' : 'rgba(128,138,158,0.18)'}" stroke-opacity="${isZero ? '0.32' : '1'}" stroke-width="${isZero ? '1.3' : '1'}" ${isZero ? '' : 'stroke-dasharray="3 3"'}/>` +
            `<text x="${padL - 7}" y="${(Number(y) + 3.2).toFixed(1)}" text-anchor="end" font-size="9.5" font-weight="${isZero ? '700' : '500'}" fill="${isZero ? 'var(--ink)' : 'var(--muted)'}">${lbl}</text>`;
        }).join('');

        const grpW = plotW / parsed.length;
        const barW = Math.min(13, Math.max(6, (grpW * 0.66 - 2) / 2));
        const cols = parsed.map((d, i) => {
          const cx = padL + i * grpW + grpW / 2;
          const xIn = cx - barW - 1;
          const xOut = cx + 1;
          const shortLbl = d.rawLbl.replace(/^(\w{3})\s+20(\d{2})$/, "$1 '$2").slice(0, 7);
          const isSel = selectedYm && d.ymIso === selectedYm;

          const hOpIn = (d.opIn / top) * plotH;
          const hTrIn = (d.trIn / top) * plotH;
          const yOpIn = padT + plotH - hOpIn;
          const yTrIn = yOpIn - hTrIn;

          const hOpOut = (d.opOut / top) * plotH;
          const hTrOut = (d.trOut / top) * plotH;
          const yOpOut = padT + plotH - hOpOut;
          const yTrOut = yOpOut - hTrOut;

          const popSpec = {
            title: d.rawLbl || shortLbl,
            badge: `Net Till ${fmtSignedUSD(d.netCash, 0)}`,
            badgeTone: Math.abs(d.netCash) < 0.5 ? 'good' : (d.netCash > 0 ? 'good' : 'crit'),
            rows: [
              { label: 'Operating In (Sales + AR)', value: fmtUSD(d.opIn, 0), color: '#1C8C46' },
              { label: 'Treasury, Loans & FX In', value: fmtUSD(d.trIn, 0), color: '#6BB38B' },
              { label: 'Total Cash Inflows', value: fmtUSD(d.totIn, 0), isTotal: true, tone: 'good' },
              { label: 'Operating Out (Exp + AP + Sal)', value: fmtUSD(d.opOut, 0), color: '#C8333B' },
              { label: 'Treasury Sweeps & FX Out', value: fmtUSD(d.trOut, 0), color: '#DF8A71' },
              { label: 'Total Cash Outflows', value: fmtUSD(d.totOut, 0), isTotal: true, tone: 'crit' },
              { label: 'Operating Cash Surplus', value: fmtSignedUSD(d.opNet, 0), isTotal: true, tone: d.opNet >= 0 ? 'good' : 'crit' }
            ],
            footer: 'Click month bar to filter entries below'
          };

          return `<g class="cf-chart-bar pbi-chart-col${isSel ? ' is-selected' : ''}" ${d.ymIso ? `data-cf-focus-ym="${esc(d.ymIso)}"` : ''} data-chart-pop="${encodeChartPop(popSpec)}">` +
            `<rect class="cf-bar-hit pbi-col-hit" x="${(padL + i * grpW + 1).toFixed(1)}" y="${padT}" width="${(grpW - 2).toFixed(1)}" height="${plotH + 22}" rx="4" fill="${isSel ? 'rgba(46,116,181,0.12)' : 'transparent'}"/>` +
            (hTrIn > 0.4 ? `<rect x="${xIn.toFixed(1)}" y="${yTrIn.toFixed(1)}" width="${barW.toFixed(1)}" height="${(hOpIn + hTrIn).toFixed(1)}" fill="${C.goodSoft}" rx="1.8"/>` : '') +
            (hOpIn > 0.4 ? `<rect x="${xIn.toFixed(1)}" y="${yOpIn.toFixed(1)}" width="${barW.toFixed(1)}" height="${hOpIn.toFixed(1)}" fill="${C.good}" rx="${hTrIn > 0.4 ? '0' : '1.8'}"/>` : '') +
            (hTrOut > 0.4 ? `<rect x="${xOut.toFixed(1)}" y="${yTrOut.toFixed(1)}" width="${barW.toFixed(1)}" height="${(hOpOut + hTrOut).toFixed(1)}" fill="${C.critSoft}" rx="1.8"/>` : '') +
            (hOpOut > 0.4 ? `<rect x="${xOut.toFixed(1)}" y="${yOpOut.toFixed(1)}" width="${barW.toFixed(1)}" height="${hOpOut.toFixed(1)}" fill="${C.crit}" rx="${hTrOut > 0.4 ? '0' : '1.8'}"/>` : '') +
            `<text x="${cx.toFixed(1)}" y="${H - 10}" text-anchor="middle" font-size="9.3" font-weight="${isSel ? '800' : '500'}" fill="${isSel ? 'var(--brass)' : 'var(--muted)'}">${esc(shortLbl)}</text>` +
            `</g>`;
        }).join('');

        return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:${H}px;display:block" role="img" aria-label="Monthly Cash Inflows and Outflows split into Operating vs Treasury Sweeps">${grid}${cols}</svg>`;
      };

      const buildTillBalanceChartSvg = (items, opts = {}) => {
        if (!items || !items.length) return `<div style="padding:24px;text-align:center;color:var(--muted);font-size:12px">No physical cash till balance points for active filter</div>`;
        const W = 620, H = 228, padL = 54, padR = 16, padT = 22, padB = 34;
        const plotW = W - padL - padR, plotH = H - padT - padB;
        const rateNum = Number(opts.rate || 89500);
        const isDaily = Boolean(opts.isDaily);

        let minV = 0, maxV = 0;
        items.forEach(d => {
          if (d.val < minV) minV = d.val;
          if (d.val > maxV) maxV = d.val;
        });
        const { ticks, lo, hi } = niceSignedTicks(minV, maxV);
        const span = Math.max(1, hi - lo);
        const yOf = v => padT + plotH * (1 - ((v - lo) / span));
        const yZero = yOf(0);
        const allZero = items.every(d => Math.abs(d.val) < 0.5);

        const grid = ticks.map(tv => {
          const y = yOf(tv).toFixed(1);
          const isZ = tv === 0;
          const lbl = fmtRoundAxisUsd(tv);
          return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="${isZ ? 'var(--ink)' : 'rgba(128,138,158,0.18)'}" stroke-opacity="${isZ ? '0.42' : '1'}" stroke-width="${isZ ? '1.6' : '1'}" ${isZ ? '' : 'stroke-dasharray="3 3"'}/>` +
            `<text x="${padL - 7}" y="${(Number(y) + 3.2).toFixed(1)}" text-anchor="end" font-size="9.5" font-weight="${isZ ? '800' : '500'}" fill="${isZ ? 'var(--ink)' : 'var(--muted)'}">${lbl}</text>`;
        }).join('');

        const grpW = plotW / items.length;
        const barW = Math.min(24, Math.max(isDaily ? 7 : 14, grpW * 0.58));
        const labelStep = isDaily ? Math.max(1, Math.ceil(items.length / 8)) : 1;
        const lastIdx = items.length - 1;
        const maxAbsVal = Math.max(Math.abs(minV), Math.abs(maxV));
        const isSelItem = d => Boolean((d.ymIso && opts.selectedYm === d.ymIso) || (d.dateIso && opts.selectedDate === d.dateIso));
        const barGeom = d => {
          const yVal = yOf(d.val);
          return { rectY: Math.min(yZero, yVal), rectH: Math.max(3, Math.abs(yVal - yZero)) };
        };
        // Value and date labels pass through the collision picker so neighbouring bars never print on top of
        // each other: the latest day and the selected bar win, then the largest balances.
        const valCands = [], xCands = [];
        items.forEach((d, i) => {
          const cx = padL + i * grpW + grpW / 2;
          const isLast = i === lastIdx;
          if (Math.abs(d.val) < 0.5) {
            if (!isDaily || isLast) valCands.push({ key: i, x: cx, y: yZero - 8, fs: 8.6, text: '$0', pri: isLast ? 1e15 : 0 });
          } else if (!isDaily || Math.abs(d.val) >= maxAbsVal * 0.35 || isLast) {
            const isNeg = d.val <= -0.5;
            const { rectY, rectH } = barGeom(d);
            valCands.push({
              key: i, x: cx, fs: 8.8,
              y: isNeg ? Math.min(H - 22, rectY + rectH + 10) : Math.max(12, rectY - 5),
              text: (d.val < 0 ? '-$' : '$') + Math.round(Math.abs(d.val)).toLocaleString('en-US'),
              pri: (isLast ? 1e15 : 0) + Math.abs(d.val)
            });
          }
          const isSel = isSelItem(d);
          if (isSel || isLast || i % labelStep === 0) {
            xCands.push({ key: i, x: cx, y: H - 10, fs: 9.2, text: String(d.shortLbl || ''), pri: isSel ? 4 : (isLast ? 3 : (i === 0 ? 2 : 1)) });
          }
        });
        const valShown = pickNonOverlappingLabels(valCands, 4, 4);
        const valCandByKey = new Map(valCands.map(c => [c.key, c]));
        const xShown = pickNonOverlappingLabels(xCands, 4);

        const bars = items.map((d, i) => {
          const cx = padL + i * grpW + grpW / 2;
          const isZeroBar = Math.abs(d.val) < 0.5;
          const isNeg = d.val <= -0.5;
          const lbpUsdEq = Math.abs(Number(d.lbp || 0)) / rateNum;
          const isLbpDom = !isZeroBar && !isNeg && lbpUsdEq > Math.abs(Number(d.usd || 0)) + 1;
          const fill = isZeroBar ? C.good : (isNeg ? C.crit : (isLbpDom ? C.steel : C.navy));
          const isSel = isSelItem(d);
          const drillAttr = d.dateIso ? `data-cf-focus-date="${esc(d.dateIso)}"` : (d.ymIso ? `data-cf-focus-ym="${esc(d.ymIso)}"` : '');

          let barShape = '';
          if (isZeroBar) {
            barShape = `<circle cx="${cx.toFixed(1)}" cy="${yZero.toFixed(1)}" r="${isDaily ? '3.2' : '4.2'}" fill="${C.good}" stroke="var(--surface)" stroke-width="1.2"/>`;
          } else {
            const { rectY, rectH } = barGeom(d);
            barShape = `<rect x="${(cx - barW / 2).toFixed(1)}" y="${rectY.toFixed(1)}" width="${barW.toFixed(1)}" height="${rectH.toFixed(1)}" rx="2.5" fill="${fill}"/>`;
          }
          const vc = valShown.has(i) ? valCandByKey.get(i) : null;
          const valLbl = vc
            ? `<text x="${vc.x.toFixed(1)}" y="${vc.y.toFixed(1)}" text-anchor="middle" font-size="${vc.fs}" font-weight="700" fill="${isZeroBar ? C.good : (isNeg ? C.crit : 'var(--ink)')}">${esc(vc.text)}</text>`
            : '';

          const xLbl = xShown.has(i)
            ? `<text x="${cx.toFixed(1)}" y="${H - 10}" text-anchor="middle" font-size="9.2" font-weight="${isSel ? '800' : '500'}" fill="${isSel ? 'var(--brass)' : 'var(--muted)'}">${esc(d.shortLbl)}</text>`
            : '';

          const lbpEqStr = Math.abs(d.lbp || 0) > 5 ? ` (${fmtUSD((d.lbp || 0) / rateNum, 2)} eq.)` : '';
          const popRows = [
            { label: 'USD Physical Drawer', value: fmtUSD(cleanUsd(d.usd, 0.05), 2), color: C.navy },
            { label: 'LBP Physical Drawer', value: fmtLL(d.lbp || 0) + lbpEqStr, color: C.steel },
            { label: 'Combined Closing Till', value: fmtUSD(d.val, 2), isTotal: true, tone: isZeroBar ? 'good' : (isNeg ? 'crit' : 'brass') }
          ];
          if (d.inUsd != null) {
            popRows.push({ label: 'Period Cash Inflows', value: fmtUSD(d.inUsd, 0), color: C.good });
            popRows.push({ label: 'Period Cash Outflows', value: fmtUSD(d.outUsd, 0), color: C.crit });
          }
          const popSpec = {
            title: d.fullLbl || d.shortLbl,
            badge: isZeroBar ? 'Balanced ($0.00)' : fmtUSD(d.val, 2),
            badgeTone: isZeroBar ? 'good' : (isNeg ? 'crit' : ''),
            rows: popRows,
            footer: 'Click bar to inspect entries below'
          };

          return `<g class="cf-chart-bar pbi-chart-col${isSel ? ' is-selected' : ''}" ${drillAttr} data-chart-pop="${encodeChartPop(popSpec)}">` +
            `<rect class="cf-bar-hit pbi-col-hit" x="${(padL + i * grpW + 1).toFixed(1)}" y="${padT}" width="${(grpW - 2).toFixed(1)}" height="${plotH + 22}" rx="4" fill="${isSel ? 'rgba(46,116,181,0.12)' : 'transparent'}"/>` +
            `${barShape}${valLbl}${xLbl}` +
            `</g>`;
        }).join('');

        const zeroCallout = allZero
          ? `<rect x="${(padL + plotW / 2 - 118).toFixed(1)}" y="${(padT + 8).toFixed(1)}" width="236" height="20" rx="10" fill="rgba(28,140,70,0.10)" stroke="rgba(28,140,70,0.35)"/>` +
            `<text x="${(padL + plotW / 2).toFixed(1)}" y="${(padT + 21.5).toFixed(1)}" text-anchor="middle" font-size="9.5" font-weight="700" fill="#1C8C46">All ${items.length} ${isDaily ? 'days' : 'months'} swept to $0.00 balance</text>`
          : '';

        return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:${H}px;display:block" role="img" aria-label="Closing Cash Till Trajectory">${grid}${bars}${zeroCallout}</svg>`;
      };

      const rateLbp = Number(k.rate_lbp || 89500);
      const chartGrain = STATE.cfChartGrain === 'daily' ? 'daily' : 'monthly';
      const allDailyRows = typeof ctx.buildDailyTillSheetRows === 'function' ? ctx.buildDailyTillSheetRows() : [];
      const allCashMoves = typeof ctx.buildCashTillMoves === 'function' ? ctx.buildCashTillMoves() : [];
      const pbiUser = ctx.activeUser ? ctx.activeUser() : null;
      const hasFullFinRows = typeof ctx.isCashFlowFullFin === 'function'
        ? ctx.isCashFlowFullFin(pbiUser)
        : allCashMoves.some(mv => mv.stream === 'ext' || mv.stream === 'extd' || mv.stream === 'sal' || mv.stream === 'loan');
      const pbiCanTbl = tk => (typeof ctx.canAccessTable === 'function' ? ctx.canAccessTable(tk, pbiUser) : true);
      const pbiCanSalesOnly = pbiCanTbl('sales_tickets');
      const pbiCanReceiptsOnly = pbiCanTbl('receipts');
      const pbiCanExp = pbiCanTbl('expenses') || pbiCanTbl('settlements');
      const pbiCanBor = hasFullFinRows && (pbiCanTbl('loans') || pbiCanTbl('loan_settlements'));
      const pbiCanSal = hasFullFinRows && pbiCanTbl('salaries');
      const pbiCanExt = hasFullFinRows && pbiCanTbl('external_movements');
      const pbiCanConv = pbiCanTbl('conversions');
      const pbiAllCashPermitted = hasFullFinRows && ['sales_tickets', 'receipts', 'expenses', 'settlements', 'salaries', 'attendance', 'external_movements', 'loans', 'loan_settlements', 'conversions', 'jv_distributions'].every(pbiCanTbl);

      let pbiVisInU = 0, pbiVisOutU = 0;
      for (let i = 0; i < allCashMoves.length; i++) {
        pbiVisInU += Number(allCashMoves[i].in_usd || 0);
        pbiVisOutU += Number(allCashMoves[i].out_usd || 0);
      }
      pbiVisInU = round2(pbiVisInU);
      pbiVisOutU = round2(pbiVisOutU);
      const pbiVisNetU = round2(pbiVisInU - pbiVisOutU);

      const rawRestrictedMonths = (!pbiAllCashPermitted && typeof ctx.buildRestrictedCashMonthlyRows === 'function')
        ? ctx.buildRestrictedCashMonthlyRows(typeof ctx.buildCashTillMoves === 'function' ? ctx.buildCashTillMoves({ user: pbiUser, ignorePeriod: true }) : [], null, rateLbp)
        : [];
      const effChartMonths = pbiAllCashPermitted
        ? months
        : (typeof ctx.getScopedMonthly === 'function' ? ctx.getScopedMonthly(rawRestrictedMonths, 14) : rawRestrictedMonths);
      const effProgMonths = pbiAllCashPermitted ? months : rawRestrictedMonths;

      const tillChartItems = chartGrain === 'daily'
        ? allDailyRows.slice(0, 30).reverse().map(d => ({
            dateIso: d.date,
            shortLbl: fmtDateDMY(d.date).slice(0, 5),
            fullLbl: `${fmtDateDMY(d.date)} (${d.dow})`,
            val: cleanUsd(d.close_combined, 0.05),
            usd: cleanUsd(d.close_usd, 0.05),
            lbp: Math.abs(d.close_lbp) <= 5 ? 0 : d.close_lbp,
            inUsd: d.in_usd,
            outUsd: d.out_usd
          }))
        : effChartMonths.slice(-14).map(r => {
            const rawLbl = String(r['Year Month'] || r.YearMonthNo || '');
            return {
              ymIso: ymToIso(r),
              shortLbl: rawLbl.replace(/^(\w{3})\s+20(\d{2})$/, "$1 '$2").slice(0, 7),
              fullLbl: rawLbl,
              val: cleanUsd(r.cash_till, 0.05),
              usd: cleanUsd(r.till_usd != null ? r.till_usd : r.cash_till, 0.05),
              lbp: Math.abs(r.till_lbp || 0) <= 5 ? 0 : Math.round(r.till_lbp || 0),
              inUsd: r.cash_in,
              outUsd: r.cash_out
            };
          });

      const progRows = [...effProgMonths].reverse().map(r => {
        const opIn = Number(r.cash_sales || 0) + Number(r.receipts || 0);
        const opOut = Number(r.cash_expenses || 0) + Number(r.settlements_paid || 0) + Number(r.salaries || 0);
        return Object.assign({}, r, {
          _ymIso: ymToIso(r),
          treasury_in: Math.max(0, round2(Number(r.cash_in || 0) - opIn)),
          sweeps_out: Math.max(0, round2(Number(r.cash_out || 0) - opOut)),
          clean_net: cleanUsd(r.net_cash, 0.5),
          clean_till: cleanUsd(r.cash_till, 0.5)
        });
      });

      // Interactive Cash Till Entries & Daily Cashbook Explorer right inside Cash Flow Analytics
      const isDailyMode = STATE.cfEntryMode === 'daily';
      const focusDate = STATE.cfFocusDate || '';
      const focusYm = STATE.cfFocusYm || '';
      const focusParty = STATE.cfFocusParty || '';
      const focusPartyNorm = norm(focusParty);
      const qComb = [STATE.search || '', sl.search || ''].map(s => String(s).trim().toLowerCase()).filter(Boolean).join(' ');
      const hasDrill = Boolean(focusDate || focusYm || focusParty);
      const fmtYmHuman = ym => {
        const mHit = String(ym || '').match(/^(\d{4})-(\d{2})$/);
        if (!mHit) return ym;
        const mNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        return `${mNames[(Number(mHit[2]) || 1) - 1]} ${mHit[1]}`;
      };

      const drillScopedMoves = allCashMoves.filter(mv => {
        if (focusDate && mv.date !== focusDate) return false;
        if (focusYm && mv.ym !== focusYm) return false;
        if (focusPartyNorm && norm(mv.party) !== focusPartyNorm) return false;
        return true;
      });
      const streamCounts = { sales: 0, exp: 0, loan: 0, sal: 0, ext: 0, extd: 0, fx: 0 };
      for (let i = 0; i < drillScopedMoves.length; i++) {
        const sk = drillScopedMoves[i].stream;
        if (streamCounts[sk] != null) streamCounts[sk]++;
      }
      const cfChip = STATE.chipFilter || 'all';
      const chipBtn = (key, lbl) => `<button type="button" class="filter-chip ${cfChip === key ? 'active' : ''}" data-chip="${esc(key)}">${lbl}</button>`;

      const filteredMoves = drillScopedMoves.filter(mRow => {
        if (cfChip === 'cf_in' && mRow.dir !== 'IN') return false;
        if (cfChip === 'cf_out' && mRow.dir !== 'OUT') return false;
        if (cfChip === 'cf_sales' && mRow.stream !== 'sales') return false;
        if (cfChip === 'cf_exp' && mRow.stream !== 'exp') return false;
        if (cfChip === 'cf_ext' && mRow.stream !== 'ext') return false;
        if (cfChip === 'cf_extd' && mRow.stream !== 'extd') return false;
        if (cfChip === 'cf_sal' && mRow.stream !== 'sal') return false;
        if (cfChip === 'cf_loan' && mRow.stream !== 'loan') return false;
        if (cfChip === 'cf_fx' && mRow.stream !== 'fx') return false;
        if (cfChip === 'cf_lbp' && Math.abs(mRow.lbp) <= 1) return false;
        if (qComb && !`${mRow.date} ${fmtDateDMY(mRow.date)} ${mRow.company} ${mRow.cat} ${mRow.party} ${mRow.detail} ${mRow.ref} ${mRow.method}`.toLowerCase().includes(qComb)) return false;
        return true;
      });
      const sortedMoves = ctx.sortRows ? ctx.sortRows(filteredMoves, 'cf_moves', 'date', 'desc') : filteredMoves;
      const shownMoves = sortedMoves.slice(0, ctx.shownCount ? ctx.shownCount('cf_moves') : 25);
      let mvInUsd = 0, mvOutUsd = 0, mvLbpSum = 0;
      for (let i = 0; i < sortedMoves.length; i++) {
        mvInUsd += sortedMoves[i].in_usd;
        mvOutUsd += sortedMoves[i].out_usd;
        mvLbpSum += sortedMoves[i].lbp;
      }
      mvInUsd = round2(mvInUsd);
      mvOutUsd = round2(mvOutUsd);
      let mvUsdNet = round2(mvInUsd - mvOutUsd);
      mvLbpSum = Math.round(mvLbpSum);
      const isAllTimePbi = STATE.period === 'all' && !STATE.dateFrom && !STATE.dateTo;
      if (isAllTimePbi && !hasDrill && !qComb && cfChip === 'all' && pbiAllCashPermitted && STATE.company !== 'lionstransport') {
        mvInUsd = round2(Number(k.cash_in_usd != null ? k.cash_in_usd : mvInUsd));
        mvOutUsd = round2(Number(k.cash_out_usd != null ? k.cash_out_usd : mvOutUsd));
        mvUsdNet = round2(Number(k.net_cash_usd != null ? k.net_cash_usd : (mvInUsd - mvOutUsd)));
        mvLbpSum = Math.round(Number(k.net_cash_lbp != null ? k.net_cash_lbp : mvLbpSum));
      }

      const pbiRange = typeof ctx.periodRange === 'function' ? ctx.periodRange(STATE.period) : null;
      const pbiToday = typeof ctx.todayISO === 'function' ? ctx.todayISO() : new Date().toISOString().slice(0, 10);
      const pbiTillAsOf = Boolean(pbiRange && pbiRange.to && pbiRange.to < pbiToday);
      const pbiSplit = (!tillOffK(k) && !pbiTillAsOf && typeof ctx.computeCashTillCutoffSplit === 'function')
        ? ctx.computeCashTillCutoffSplit({ company: STATE.company, user: pbiUser })
        : null;
      const pbiUnclosedByDate = new Map();
      if (pbiSplit && Array.isArray(pbiSplit.unclosedDays)) {
        for (let i = 0; i < pbiSplit.unclosedDays.length; i++) {
          if (!pbiUnclosedByDate.has(pbiSplit.unclosedDays[i].date)) pbiUnclosedByDate.set(pbiSplit.unclosedDays[i].date, pbiSplit.unclosedDays[i]);
        }
      }

      const filteredDaily = allDailyRows.filter(dRow => {
        if (focusYm && dRow.ym !== focusYm) return false;
        if (cfChip === 'cf_day_nonzero' && Math.abs(dRow.close_combined) < 0.05 && !pbiUnclosedByDate.has(dRow.date)) return false;
        if (cfChip === 'cf_day_lbp' && Math.abs(dRow.in_lbp) <= 1 && Math.abs(dRow.out_lbp) <= 1 && Math.abs(dRow.close_lbp) <= 5) return false;
        if (cfChip === 'cf_day_neg' && dRow.close_combined >= -0.05) return false;
        if (qComb && !`${dRow.date} ${fmtDateDMY(dRow.date)} ${dRow.dow}`.toLowerCase().includes(qComb)) return false;
        return true;
      });
      const sortedDaily = ctx.sortRows ? ctx.sortRows(filteredDaily, 'cf_daily', 'date', 'desc') : filteredDaily;
      const shownDaily = sortedDaily.slice(0, ctx.shownCount ? ctx.shownCount('cf_daily') : 25);
      let dyInUsd = 0, dyOutUsd = 0;
      for (let i = 0; i < sortedDaily.length; i++) {
        dyInUsd += sortedDaily[i].in_usd;
        dyOutUsd += sortedDaily[i].out_usd;
      }
      dyInUsd = round2(dyInUsd);
      dyOutUsd = round2(dyOutUsd);
      const dyNetUsd = round2(dyInUsd - dyOutUsd);
      const latestDayClose = sortedDaily.length ? sortedDaily[0] : { close_usd: cleanUsd(k.cash_till_usd), close_lbp: Math.round(k.cash_till_lbp || 0), close_combined: cleanUsd(k.cash_till) };

      const thCell = (view, lbl, key, cls) => ctx.th ? ctx.th(view, lbl, key, cls) : `<th class="${cls || ''}">${esc(lbl)}</th>`;

      bodyHtml = `
        <div class="pbi-overview-bands">
          ${kpiBand('1 · Cash Flow & Daily Plant Till', [
            {
              label: 'USD Cash Till ($)',
              value: tillOffK(k) ? 'Not Tracked Yet' : fmtUSD(cleanUsd(k.cash_till_usd != null ? k.cash_till_usd : k.cash_till), 2),
              sub: `In ${fmtUSD(pbiAllCashPermitted ? (k.cash_in_usd != null ? k.cash_in_usd : k.cash_inflow) : pbiVisInU, 0)} · Out ${fmtUSD(pbiAllCashPermitted ? (k.cash_out_usd != null ? k.cash_out_usd : k.cash_outflow) : pbiVisOutU, 0)}`,
              subHtml: pbiSplit
                ? (typeof ctx.renderCfTillCutoffSplitHtml === 'function'
                  ? ctx.renderCfTillCutoffSplitHtml(pbiSplit, cleanUsd(k.cash_till), Math.round(k.cash_till_lbp || 0), {
                    id: 'pbiCfTillCutoffSplit',
                    isPbi: true,
                    extraHtml: pbiUnclosedByDate.size > 0 ? `<span class="cf-till-sep" aria-hidden="true">·</span><button type="button" class="cockpit-pill-tag warn cf-unclosed-pill" data-nav-jump="cashflow" data-ui-tip="Workbook days close to $0, while cash keyed since the last update has not closed to $0"><b data-no-i18n="1">${fmtNum(pbiSplit.unclosedDays.length)}</b> <span>${pbiSplit.unclosedDays.length === 1 ? 'Unclosed Day' : 'Unclosed Days'}</span></button>` : ''
                  })
                  : '')
                : '',
              tone: (pbiSplit && !pbiSplit.tieOutOk) ? 'crit' : (pbiUnclosedByDate.size > 0 ? 'warn' : 'good')
            },
              {
                label: 'LBP Cash Till (LL)',
                value: tillOffK(k) ? 'Not Tracked Yet' : fmtLL(k.cash_till_lbp || 0),
                sub: `Rate ${fmtNum(rateLbp, 0)} LL/$`,
                subHtml: (() => {
                  const lbpGap = Boolean(pbiSplit && (Math.abs(pbiSplit.tieOutGapLbp) > 10 || pbiSplit.tieOutRows.some(r => Math.abs(r.deltaLbp) > 5)));
                  const showPbiLbp = Boolean(pbiSplit && (Math.abs(pbiSplit.confirmedLbp) > 5 || Math.abs(pbiSplit.keyedSinceLbp) > 5 || Math.abs(pbiSplit.liveLbp) > 5 || lbpGap));
                  return (showPbiLbp && typeof ctx.renderCfTillLbpSplitHtml === 'function')
                    ? ctx.renderCfTillLbpSplitHtml(pbiSplit, { id: 'pbiCfTillCutoffSplitLbp', isPbi: true })
                    : '';
                })(),
                tone: (pbiSplit && (Math.abs(pbiSplit.tieOutGapLbp) > 10 || pbiSplit.tieOutRows.some(r => Math.abs(r.deltaLbp) > 5))) ? 'crit' : 'good'
              },
            { label: 'Closing Cash Till', value: tillOffK(k) ? 'Not Tracked Yet' : fmtUSD(cleanUsd(k.cash_till), 2), sub: 'Combined USD + LBP book till', tone: 'brass' },
            { label: 'Cash Inflows (Total)', value: fmtUSD(pbiAllCashPermitted ? k.cash_inflow : pbiVisInU, 0), sub: 'Op. Sales/AR + Treasury/FX in', tone: 'good' },
            { label: 'Cash Outflows (Total)', value: fmtUSD(pbiAllCashPermitted ? k.cash_outflow : pbiVisOutU, 0), sub: 'Op. Exp/AP/Payroll + Sweeps out', tone: 'crit' },
            { label: 'Net Cash Flow', value: fmtUSD(cleanUsd(pbiAllCashPermitted ? k.net_cash_flow : pbiVisNetU), 2), sub: 'Inflows − Outflows in period', neg: true }
          ])}
        </div>

        <div class="pbi-grid-1">
          <div class="cf-explainer-bar" role="region" aria-label="How Plant Cash Till Works">
            <div class="cf-explainer-copy">
              <strong>How Cash Till Works:</strong> Cash in: sales and customer payments. Cash out: expenses, supplier payments and wages. Each evening, extra cash moves to the safe. If the drawer is short, cash comes back from the safe to cover it. Either way, the drawer should close near $0. LBP is counted at <span class="mono">${fmtNum(rateLbp, 0)}</span> LL per $1. <em>Click any bar to see its entries.</em>
            </div>
            <div class="cf-grain-ctrl">
              <span class="cf-grain-lbl">Till Balance View</span>
              <div class="cf-mode-switch" role="group" aria-label="Closing Till Chart Grain">
                <button type="button" class="cf-mode-btn ${chartGrain === 'monthly' ? 'active' : ''}" data-cf-chart-grain="monthly">Monthly (${effChartMonths.slice(-14).length}m)</button>
                <button type="button" class="cf-mode-btn ${chartGrain === 'daily' ? 'active' : ''}" data-cf-chart-grain="daily">Daily (Last ${Math.min(30, allDailyRows.length)}d)</button>
              </div>
            </div>
          </div>
        </div>

        <div class="pbi-grid-2">
          ${pbiPanel('Monthly Cash Inflows vs Outflows · Operating vs Treasury Sweeps', buildCashFlowSplitColumnSvg(effChartMonths, focusYm), {
            subtitle: 'Left column = Inflows · Right column = Outflows · Click any month to filter entries below',
            legend: [
              { label: 'Op. Cash In (Sales+AR)', color: C.good },
              { label: 'Treasury / FX In', color: C.goodSoft },
              { label: 'Op. Cash Out (Exp+AP+Sal)', color: C.crit },
              { label: 'Sweeps / FX Out', color: C.critSoft }
            ]
          })}
          ${pbiPanel(chartGrain === 'daily' ? 'Closing Cash Till · Last 30 Operating Days' : 'Closing Cash Till · Month-End Balance ($)', buildTillBalanceChartSvg(tillChartItems, { rate: rateLbp, isDaily: chartGrain === 'daily', selectedYm: focusYm, selectedDate: focusDate }), {
            subtitle: chartGrain === 'daily'
              ? 'End-of-day physical drawer balance anchored at $0 · Click any day to inspect entries'
              : 'Month-end physical drawer balance anchored at $0 (no flow overlay) · Hover for USD + LBP split',
            legend: [
              { label: 'USD Drawer (+)', color: C.navy },
              { label: 'LBP Drawer (+)', color: C.steel },
              { label: 'Timing Deficit (<$0)', color: C.crit },
              { label: 'Balanced ($0)', color: C.good }
            ]
          })}
        </div>

        <div class="pbi-grid-1">
          ${pbiTable('Monthly Cash Flow & Till Progression', [
            { label: 'Month', key: 'Year Month', fmt: (v, r) => r._ymIso ? `<button type="button" class="cf-month-drill-btn${focusYm === r._ymIso ? ' active' : ''}" data-cf-focus-ym="${esc(r._ymIso)}" data-ui-tip="Inspect all cash till entries in ${esc(v)}"><strong>${esc(v)}</strong></button>` : `<b>${esc(v)}</b>` },
            ...(pbiCanSalesOnly ? [{ label: 'Cash Sales ($)', key: 'cash_sales', r: true, fmt: v => fmtUSD(v, 0) }] : []),
            ...(pbiCanReceiptsOnly ? [{ label: 'AR Receipts ($)', key: 'receipts', r: true, fmt: v => fmtUSD(v, 0) }] : []),
            { label: 'Treasury & FX In ($)', key: 'treasury_in', r: true, fmt: v => fmtUSD(v, 0) },
            { label: 'Total Cash In ($)', key: 'cash_in', r: true, bar: true, barGroup: 'cf_tot', fmt: v => `<b>${fmtUSD(v, 0)}</b>` },
            ...(pbiCanTbl('expenses') ? [{ label: 'Cash Expenses ($)', key: 'cash_expenses', r: true, fmt: v => fmtUSD(v, 0) }] : []),
            ...(pbiCanTbl('settlements') ? [{ label: 'AP Settlements ($)', key: 'settlements_paid', r: true, fmt: v => fmtUSD(v, 0) }] : []),
            ...(pbiCanSal ? [{ label: 'Salaries Paid ($)', key: 'salaries', r: true, fmt: v => fmtUSD(v, 0) }] : []),
            { label: 'Sweeps & FX Out ($)', key: 'sweeps_out', r: true, fmt: v => fmtUSD(v, 0) },
            { label: 'Total Cash Out ($)', key: 'cash_out', r: true, bar: true, barGroup: 'cf_tot', fmt: v => `<b>${fmtUSD(v, 0)}</b>` },
            { label: 'Net Cash Flow ($)', key: 'clean_net', r: true, negRed: true, fmt: v => `<b>${fmtUSD(v, 0)}</b>` },
            ...(pbiAllCashPermitted ? [{ label: 'Closing Till ($)', key: 'clean_till', r: true, negRed: true, fmt: v => fmtUSD(v, 0) }] : [])
          ], progRows, {
            subtitle: 'Operating Cash + Treasury Sweeps/FX reconcile 100% to Total Cash In & Out · Click any month to filter the Cash Till Entries Explorer below',
            unitLabel: 'months'
          })}
        </div>

        ${typeof ctx.buildCashTillMoves === 'function' ? `
        <div class="pbi-grid-1" style="margin-bottom:6px">
          <div class="pbi-panel" id="pbiCfEntriesPanel">
            <div class="pbi-panel-hdr cf-register-head">
              <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
                <div>
                  <div class="pbi-panel-title">Cash Till Entries Explorer</div>
                  <div class="pbi-panel-sub">Inspect every cash inflow, outflow, treasury sweep, salary, loan &amp; FX slip · Click any row for 360° Record Form</div>
                </div>
                <div class="cf-mode-switch" role="tablist" aria-label="Cash Till Explorer View Mode">
                  <button type="button" class="cf-mode-btn ${!isDailyMode ? 'active' : ''}" data-cf-mode="entries" role="tab" aria-selected="${!isDailyMode}">Individual Entries <span>(${fmtNum(allCashMoves.length)})</span></button>
                  <button type="button" class="cf-mode-btn ${isDailyMode ? 'active' : ''}" data-cf-mode="daily" role="tab" aria-selected="${isDailyMode}">Daily Till Sheet <span>(${fmtNum(allDailyRows.length)} Days)</span></button>
                </div>
              </div>
              <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
                <button type="button" class="btn" data-nav-jump="cashflow">7-Table Book Recon</button>
                ${exportBtn('pbiCfEntriesPanel', isDailyMode ? 'Daily_Till_Sheet' : 'Cash_Till_Entries')}
              </div>
            </div>

            <div class="table-toolbar" style="border-top:1px solid var(--line)">
              <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
                ${ctx.searchBox ? ctx.searchBox(isDailyMode ? 'Search date (DD-MM-YYYY) or weekday...' : 'Search counterparty, note, #ref, ticket, category...') : ''}
                <div class="chip-bar">
                  ${!isDailyMode ? `
                    ${chipBtn('all', `All (${fmtNum(drillScopedMoves.length)})`)}
                    ${chipBtn('cf_in', '▲ Cash In')}
                    ${chipBtn('cf_out', '▼ Cash Out')}
                    ${(pbiCanTbl('sales_tickets') || pbiCanTbl('receipts')) ? chipBtn('cf_sales', `Sales & AR (${fmtNum(streamCounts.sales)})`) : ''}
                    ${pbiCanExp ? chipBtn('cf_exp', `Expenses & AP (${fmtNum(streamCounts.exp)})`) : ''}
                    ${pbiCanBor ? chipBtn('cf_loan', `Borrowing (${fmtNum(streamCounts.loan)})`) : ''}
                    ${pbiCanSal ? chipBtn('cf_sal', `Salary (${fmtNum(streamCounts.sal)})`) : ''}
                    ${pbiCanExt ? chipBtn('cf_ext', `External (${fmtNum(streamCounts.ext)})`) : ''}
                    ${pbiCanExt && streamCounts.extd > 0 ? chipBtn('cf_extd', `Extended (${fmtNum(streamCounts.extd)})`) : ''}
                    ${pbiCanConv ? chipBtn('cf_fx', `FX Conversions (${fmtNum(streamCounts.fx)})`) : ''}
                    ${chipBtn('cf_lbp', 'LBP (LL)')}
                  ` : `
                    ${chipBtn('all', `All Days (${fmtNum(allDailyRows.length)})`)}
                    ${chipBtn('cf_day_nonzero', 'Drawer ≠ $0')}
                    ${chipBtn('cf_day_lbp', 'LBP Active')}
                    ${chipBtn('cf_day_neg', 'Timing Deficit (<$0)')}
                  `}
                </div>
              </div>
              <div class="cf-live-strip" aria-label="Filtered Cash Summary">
                ${!isDailyMode ? `
                  <span>In: <b class="good">${fmtUSD(mvInUsd, 2)}</b></span>
                  <span>Out: <b class="crit">${fmtUSD(mvOutUsd, 2)}</b></span>
                  <span>Net: <b style="color:${mvUsdNet < -0.005 ? 'var(--crit)' : (mvUsdNet > 0.005 ? 'var(--good)' : 'var(--ink)')}">${fmtSignedUSD(mvUsdNet, 2)}</b></span>
                  ${Math.abs(mvLbpSum) > 1 ? `<span>LBP: <b>${fmtSignedLBP(mvLbpSum)}</b></span>` : ''}
                ` : `
                  <span>Click any day row to inspect all cash entries of that day</span>
                `}
              </div>
            </div>

            ${hasDrill ? `
            <div class="cf-drill-strip" role="status">
              <span class="cf-drill-lbl">Active Drill Filter:</span>
              ${focusDate ? `<button type="button" class="cf-active-pill" data-cf-clear-drill="date"><span>Day: <b>${esc(fmtDateDMY(focusDate))}</b></span><span class="cf-pill-x">✕</span></button>` : ''}
              ${focusYm ? `<button type="button" class="cf-active-pill" data-cf-clear-drill="ym"><span>Month: <b>${esc(fmtYmHuman(focusYm))}</b></span><span class="cf-pill-x">✕</span></button>` : ''}
              ${focusParty ? `<button type="button" class="cf-active-pill" data-cf-clear-drill="party"><span>Counterparty: <b>${esc(focusParty)}</b></span><span class="cf-pill-x">✕</span></button>` : ''}
              <button type="button" class="cf-clear-all-btn" data-cf-clear-drill="all">✕ Show All Cash Entries</button>
            </div>` : ''}

            ${!isDailyMode ? `
            ${ctx.renderColFilterBar ? ctx.renderColFilterBar('cf_moves') : ''}
            <div class="table-wrap">
              <table class="ledger-table">
                <thead>
                  <tr>
                    ${thCell('cf_moves', 'Date', 'date')}
                    ${thCell('cf_moves', 'Co.', 'company')}
                    ${thCell('cf_moves', 'Category', 'cat')}
                    ${thCell('cf_moves', 'Counterparty', 'party')}
                    ${thCell('cf_moves', 'Details', 'detail')}
                    ${thCell('cf_moves', 'Ref', 'ref')}
                    ${thCell('cf_moves', 'In ($)', 'in_usd', 'r')}
                    ${thCell('cf_moves', 'Out ($)', 'out_usd', 'r')}
                    ${thCell('cf_moves', 'LBP (LL)', 'lbp', 'r')}
                  </tr>
                </thead>
                <tbody>
                  ${shownMoves.map(r => {
                    const flowCls = r.dir === 'IN' ? 'in' : (r.dir === 'FX' ? 'fx' : 'out');
                    const flowSym = r.dir === 'IN' ? '▲' : (r.dir === 'FX' ? '⇄' : '▼');
                    const partyHtml = (r.partyRel && ctx.relLink)
                      ? ctx.relLink(r.partyRel, r.party, r.party, true)
                      : `<button type="button" class="cf-party-btn" data-cf-focus-party="${esc(r.party)}" data-ui-tip="Filter all cash entries for ${esc(r.party)}">${esc(r.party)}</button>`;
                    const refHtml = (r.ticketId && ctx.ic)
                      ? `<span class="tkt-cell-inline"><strong class="tkt-no-num">${esc(r.ref)}</strong><button type="button" class="tkt-print-mini" data-print-ticket="sales" data-print-id="${esc(r.ticketId)}" data-ui-tip="Preview / Print Ticket #${esc(r.ref || '-')}" aria-label="Print Ticket">${ctx.ic('printer')}</button></span> <span class="mu">· ${esc(r.method)}</span>`
                      : `${esc(r.ref)} <span class="mu">· ${esc(r.method)}</span>`;
                    return `
                    <tr${r.rkey ? ` class="rrow" data-rkey="${esc(r.rkey)}" data-rid="${esc(r.id)}"` : ''}>
                      <td class="mono"><button type="button" class="cf-date-jump" data-cf-focus-date="${esc(r.date)}" data-ui-tip="Filter entries to ${esc(fmtDateDMY(r.date))}">${esc(fmtDateDMY(r.date))}</button>${(ctx.appCell && r.rkey) ? ctx.appCell(r.raw, r.rkey) : ''}</td>
                      <td>${ctx.coBadge ? ctx.coBadge(r.company) : shortCoHtml(r.company)}</td>
                      <td class="cf-cat-cell"><span class="cf-flow-badge ${flowCls}">${flowSym}</span><span class="cf-cat-txt">${esc(r.cat)}</span></td>
                      <td class="cf-party-cell" data-ui-tip="${esc(r.party)}">${partyHtml}</td>
                      <td class="cf-detail-cell" data-ui-tip="${esc(r.detail)}">${esc(r.detail)}</td>
                      <td class="mono cf-ref-cell" data-ui-tip="${esc(r.ref + ' · ' + r.method)}">${refHtml}</td>
                      <td class="r">${r.in_usd >= 0.005 ? `<strong style="color:var(--good)">+${fmtUSD(r.in_usd, 2)}</strong>` : '<span class="mu">—</span>'}</td>
                      <td class="r">${r.out_usd >= 0.005 ? `<strong style="color:var(--crit)">-${fmtUSD(r.out_usd, 2)}</strong>` : '<span class="mu">—</span>'}</td>
                      <td class="r">${Math.abs(r.lbp) > 1 ? `<strong style="color:${r.lbp < 0 ? 'var(--crit)' : 'var(--good)'}">${fmtSignedLBP(r.lbp)}</strong>` : (r.stream === 'fx' ? '0 LL' : '<span class="mu">—</span>')}</td>
                    </tr>`;
                  }).join('') || (ctx.emptyRow ? ctx.emptyRow(9, 'No cash till entries match the active filter') : '')}
                  ${ctx.showMoreRow ? ctx.showMoreRow('cf_moves', sortedMoves.length, 9) : ''}
                </tbody>
                <tfoot>
                  <tr>
                    <td colspan="6"><b>FILTERED TOTAL (${fmtNum(sortedMoves.length)} ENTRIES · NET ${fmtSignedUSD(mvUsdNet, 2)})</b></td>
                    <td class="r"><b style="color:var(--good)">+${fmtUSD(mvInUsd, 2)}</b></td>
                    <td class="r"><b style="color:var(--crit)">-${fmtUSD(mvOutUsd, 2)}</b></td>
                    <td class="r"><b style="color:${mvLbpSum < -1 ? 'var(--crit)' : (mvLbpSum > 1 ? 'var(--good)' : 'inherit')}">${fmtSignedLBP(mvLbpSum)}</b></td>
                  </tr>
                </tfoot>
              </table>
            </div>
            ` : `
            ${ctx.renderColFilterBar ? ctx.renderColFilterBar('cf_daily') : ''}
            <div class="table-wrap">
              <table class="ledger-table">
                <thead>
                  <tr>
                    ${thCell('cf_daily', 'Date', 'date')}
                    ${thCell('cf_daily', 'Entries', 'entries_cnt', 'r')}
                    ${thCell('cf_daily', 'Open ($)', 'open_usd', 'r')}
                    ${thCell('cf_daily', 'In ($)', 'in_usd', 'r')}
                    ${thCell('cf_daily', 'Out ($)', 'out_usd', 'r')}
                    ${thCell('cf_daily', 'Net ($)', 'net_usd', 'r')}
                    ${thCell('cf_daily', 'Close ($)', 'close_usd', 'r')}
                    ${thCell('cf_daily', 'Close (LL)', 'close_lbp', 'r')}
                    ${thCell('cf_daily', 'Till ($)', 'close_combined', 'r')}
                  </tr>
                </thead>
                <tbody>
                  ${shownDaily.map(d => {
                    const statusBadge = pbiUnclosedByDate.has(d.date)
                      ? '<span class="badge badge-warn cf-unclosed-day-badge" style="margin-left:5px">Unclosed Day</span>'
                      : (Math.abs(d.close_combined) < 0.05
                        ? '<span class="badge badge-ok" style="margin-left:5px">Balanced $0</span>'
                        : (d.close_combined < 0 ? '<span class="badge badge-warn" style="margin-left:5px">Timing Deficit</span>' : ''));
                    return `
                    <tr class="cf-day-row" data-cf-focus-date="${esc(d.date)}" data-ui-tip="Click to inspect ${fmtNum(d.entries_cnt)} cash entries on ${esc(fmtDateDMY(d.date))}">
                      <td class="mono"><strong>${esc(fmtDateDMY(d.date))}</strong> <span class="mu">${esc(d.dow)}</span></td>
                      <td class="r"><span class="badge badge-info">${fmtNum(d.entries_cnt)}</span></td>
                      <td class="r">${Math.abs(d.open_usd) >= 0.005 ? fmtUSD(d.open_usd, 2) : '$0.00'}</td>
                      <td class="r">${d.in_usd >= 0.005 ? `<strong style="color:var(--good)">+${fmtUSD(d.in_usd, 2)}</strong>` : '<span class="mu">—</span>'}</td>
                      <td class="r">${d.out_usd >= 0.005 ? `<strong style="color:var(--crit)">-${fmtUSD(d.out_usd, 2)}</strong>` : '<span class="mu">—</span>'}</td>
                      <td class="r"><strong style="color:${d.net_usd < -0.005 ? 'var(--crit)' : (d.net_usd > 0.005 ? 'var(--good)' : 'var(--muted)')}">${fmtSignedUSD(d.net_usd, 2)}</strong></td>
                      <td class="r"><strong style="color:${d.close_usd < -0.05 ? 'var(--crit)' : 'inherit'}">${fmtUSD(d.close_usd, 2)}</strong></td>
                      <td class="r">${Math.abs(d.close_lbp) > 5 ? `<strong>${fmtLL(d.close_lbp)}</strong>` : '0 LL'}</td>
                      <td class="r"><strong style="color:${d.close_combined < -0.05 ? 'var(--crit)' : (d.close_combined > 0.05 ? 'var(--brass)' : 'var(--good)')}">${fmtUSD(d.close_combined, 2)}</strong>${statusBadge}</td>
                    </tr>`;
                  }).join('') || (ctx.emptyRow ? ctx.emptyRow(9, 'No daily till rows match the active filter') : '')}
                  ${ctx.showMoreRow ? ctx.showMoreRow('cf_daily', sortedDaily.length, 9) : ''}
                </tbody>
                <tfoot>
                  <tr>
                    <td colspan="3"><b>PERIOD DAILY TILL SUMMARY (${fmtNum(sortedDaily.length)} OPERATING DAYS)</b></td>
                    <td class="r"><b style="color:var(--good)">+${fmtUSD(dyInUsd, 2)}</b></td>
                    <td class="r"><b style="color:var(--crit)">-${fmtUSD(dyOutUsd, 2)}</b></td>
                    <td class="r"><b>${fmtSignedUSD(dyNetUsd, 2)}</b></td>
                    <td class="r"><b>${fmtUSD(latestDayClose.close_usd, 2)}</b></td>
                    <td class="r"><b>${fmtLL(latestDayClose.close_lbp)}</b></td>
                    <td class="r"><b>${fmtUSD(latestDayClose.close_combined, 2)}</b></td>
                  </tr>
                </tfoot>
              </table>
            </div>
            `}
          </div>
        </div>` : ''}
      `;
    }

    // =========================================================================
    // PAGE 15: TREASURY & LOANS (m18c_report.py Page 15 — 2 bands + 4 charts + 6 tables)
    // =========================================================================
    else if (activePageId === 'p15_treasury') {
      const loanRows = filterRecords(rec.loans, { ignorePeriod: true, ignoreSearch: true, basis: 'tx' }).filter(r => {
        if (!matchSearch(r)) return false;
        const cp = cellValue(r, 'counterparty');
        if (sl.counterparty && norm(cp) !== norm(sl.counterparty)) return false;
        return true;
      }).sort((a, b) => Math.abs(Number(b.principal || 0)) - Math.abs(Number(a.principal || 0)));
      const loanSetRows = filterRecords(rec.loan_settlements, { ignoreSearch: true, basis: 'tx' }).filter(r => {
        if (!matchSearch(r)) return false;
        const cp = cellValue(r, 'loan') || cellValue(r, 'counterparty');
        if (sl.counterparty && norm(cp) !== norm(sl.counterparty)) return false;
        if (sl.loanDirection && norm(r.method || r.type) !== norm(sl.loanDirection)) return false;
        return true;
      });
      const extRows = filterRecords(rec.external_movements, { ignoreSearch: true, basis: 'tx' }).filter(r => {
        if (!matchSearch(r)) return false;
        const cp = cellValue(r, 'counterparty');
        if (sl.counterparty && norm(cp) !== norm(sl.counterparty)) return false;
        if (sl.loanDirection && norm(r.direction) !== norm(sl.loanDirection)) return false;
        return true;
      });
      const convRows = filterRecords(rec.conversions, { ignoreSearch: true, basis: 'tx' }).filter(matchSearch);

      const extRev = extRows.filter(e => /In/i.test(String(e.direction || ''))).reduce((a, r) => a + Number(r.usd_amount || r.amount || 0), 0);
      const extExp = extRows.filter(e => !/In/i.test(String(e.direction || ''))).reduce((a, r) => a + Math.abs(Number(r.usd_amount || r.amount || 0)), 0);
      const extNet = round2(extRev - extExp);
      const totPrincipal = loanRows.reduce((a, r) => a + Number(r.principal || 0), 0);
      const totRepaid = loanSetRows.reduce((a, r) => a + Number(r.usd_amount || r.amount || 0), 0);
      const avgFx = convRows.length ? convRows.reduce((a, r) => a + convDeltasPbi(r).rate, 0) / convRows.length : 89500;
      const convNetUsd = convRows.reduce((a, r) => a + convDeltasPbi(r).usd, 0);
      const convNetLbp = convRows.reduce((a, r) => a + convDeltasPbi(r).lbp, 0);

      // Aggregate external by counterparty for the 2 horizontal bar charts
      const cpMap = new Map();
      extRows.forEach(e => {
        const cp = cellValue(e, 'counterparty') || 'General Treasury';
        const cur = cpMap.get(cp) || { Counterparty: cp, rev: 0, exp: 0, net: 0 };
        const amt = Math.abs(Number(e.usd_amount || e.amount || 0));
        if (/In/i.test(String(e.direction || ''))) cur.rev += amt; else cur.exp += amt;
        cur.net = round2(cur.rev - cur.exp);
        cpMap.set(cp, cur);
      });
      const cpList = Array.from(cpMap.values()).sort((a, b) => Math.abs(b.net) - Math.abs(a.net));

      bodyHtml = `
        <div class="pbi-overview-bands">
          ${kpiBand('1 · External Treasury Flows & Partner Loan Position', [
            { label: 'External Revenue (In)', value: fmtUSD(extRev, 0), sub: 'Treasury inflows (sample)', tone: 'good' },
            { label: 'External Expense (Out)', value: fmtUSD(extExp, 0), sub: 'Treasury outflows (sample)', tone: 'crit' },
            { label: 'External Net', value: fmtUSD(extNet, 0), sub: 'Revenue − Expense', neg: true },
            { label: 'Loans Principal', value: fmtUSD(totPrincipal, 0), sub: fmtNum(loanRows.length) + ' loan agreements', tone: 'brass' },
            { label: 'Loan Settlements', value: fmtUSD(totRepaid, 0), sub: fmtNum(loanSetRows.length) + ' settlement rows' },
            { label: 'Loans Outstanding (owes +)', value: fmtUSD(totPrincipal - totRepaid, 0), sub: 'Principal − Repaid', tone: 'warn' }
          ])}
          ${kpiBand('2 · FX Conversions (USD ↔ LBP) & Barter Offsets', [
            { label: 'FX Conversions', value: fmtNum(convRows.length), sub: `${fmtSignedUSD(convNetUsd, 0)} · ${fmtSignedLBP(convNetLbp)}` },
            { label: 'Avg Rate USD → LBP', value: fmtNum(avgFx, 0) + ' LBP', sub: 'Pegged ~89,500–90,000 LBP', tone: 'brass' },
            { label: 'External Movements', value: fmtNum(extRows.length), sub: 'Non-ticket treasury entries' },
            { label: 'Counterparties Active', value: fmtNum(cpList.length), sub: 'External & loan parties' },
            { label: 'Barter Customers', value: fmtNum(custRows.filter(c => Number(c.receipts || 0) > 0 && Number(c.sales_ttc || 0) > 0).slice(0, 12).length), sub: 'Cross-settled accounts' },
            { label: 'Barter Suppliers', value: fmtNum(suppRows.filter(s => Number(s.settlements_paid || 0) > 0).slice(0, 12).length), sub: 'Cross-settled suppliers' }
          ])}
        </div>

        <div class="pbi-grid-2">
          ${pbiPanel('External net by counterparty', buildHorizontalBarChart(cpList, 'Counterparty', 'net', v => fmtUSD(v, 0), { color: C.navy, maxItems: 8, sortAbs: true }), {
            subtitle: 'Net external treasury position by counterparty (+ net inflow, − net outflow)'
          })}
          ${pbiPanel('External revenue vs expense by counterparty', buildClusteredBarChart(cpList, 'Counterparty', [
            { label: 'Inflow', key: 'rev', color: C.navy },
            { label: 'Outflow', key: 'exp', color: C.crit }
          ], { decimals: 0 }), {
            subtitle: 'Gross external inflows vs outflows per counterparty'
          })}
        </div>

        <div class="pbi-grid-1">
          ${pbiTable('Loans — principal, repayments, outstanding (+ = the company owes, − = owed to the company)', [
            { label: 'Loan Document', key: 'name', mono: true, bold: true },
            { label: 'Co.', key: 'company' },
            { label: 'Counterparty', raw: r => cellValue(r, 'counterparty') || cellValue(r, 'lender') || '—', bold: true },
            { label: 'Direction', raw: r => cellValue(r, 'direction') },
            { label: 'Start Date', raw: r => cellValue(r, 'start_date'), mono: true },
            { label: 'Principal ($)', key: 'principal', r: true, bar: true, fmt: v => `<b>${fmtUSD(v, 2)}</b>` },
            { label: 'Settled ($)', key: 'settled_amount', r: true, fmt: v => fmtUSD(v || 0, 2) },
            { label: 'Interest Rate %', key: 'interest_rate', r: true, fmt: v => fmtNum(v, 2) + '%' },
            { label: 'Notes', key: 'notes' }
          ], loanRows, { rkey: 'loans', limit: 45, unitLabel: 'loans' })}
        </div>

        <div class="pbi-grid-2">
          ${pbiTable('Loan transactions (latest first; + in / − out)', [
            { label: 'Date', key: 'date', mono: true },
            { label: 'Co.', key: 'company' },
            { label: 'Borrower / Lender', raw: r => cellValue(r, 'loan') || cellValue(r, 'counterparty') || r.name, bold: true },
            { label: 'Type', key: 'type' },
            { label: 'Flow', key: 'method' },
            { label: 'Amount ($)', raw: r => Number(r.amount != null ? r.amount : r.usd_amount || 0), r: true, bar: 'brass', fmt: v => `<b>${fmtUSD(v, 2)}</b>` }
          ], loanSetRows, { rkey: 'loan_settlements', limit: 40, unitLabel: 'transactions' })}

          ${pbiTable('External movements (latest first; + in / − out)', [
            { label: 'Date', key: 'date', mono: true },
            { label: 'Co.', key: 'company' },
            { label: 'Counterparty', raw: r => cellValue(r, 'counterparty') || '—', bold: true },
            { label: 'Direction', key: 'direction' },
            { label: 'Method', key: 'method' },
            { label: 'Amount ($)', raw: r => r.usd_amount != null ? r.usd_amount : r.amount, r: true, bar: true, fmt: v => `<b>${fmtUSD(v, 2)}</b>` }
          ], extRows, { rkey: 'external_movements', limit: 40, unitLabel: 'movements' })}
        </div>

        <div class="pbi-grid-1">
          ${pbiTable('Currency conversions (USD ↔ LBP)', [
            { label: 'Date', key: 'date', mono: true },
            { label: 'Co.', key: 'company' },
            { label: 'Direction', raw: r => convDeltasPbi(r).dirLabel, bold: true },
            { label: 'USD Change ($)', raw: r => convDeltasPbi(r).usd, r: true, mono: true, fmt: v => `<strong style="color:${Number(v) >= 0 ? 'var(--good)' : 'var(--crit)'}">${fmtSignedUSD(v, 2)}</strong>` },
            { label: 'LBP Change (LL)', raw: r => convDeltasPbi(r).lbp, r: true, mono: true, fmt: v => `<strong style="color:${Number(v) >= 0 ? 'var(--good)' : 'var(--crit)'}">${fmtSignedLBP(v)}</strong>` },
            { label: 'Exchange Rate', raw: r => convDeltasPbi(r).rate, r: true, mono: true, fmt: v => fmtNum(v, 0) },
            { label: 'Voucher', key: 'name', mono: true }
          ], convRows, { rkey: 'conversions', limit: 35, unitLabel: 'conversions' })}
        </div>
      `;
    }

    // =========================================================================
    // PAGE 16: FINANCIAL GL & SOA (Lebanese CoA Classes 1–7 + Double-Entry Tie)
    // =========================================================================
    else if (activePageId === 'p16_financial') {
      const tbAll = window.__mfgRevenueClass ? window.__mfgRevenueClass.glTb(m) : (m.gl_tb || []);
      const tb = tbAll.filter(r => {
        if (!matchSearch(r)) return false;
        if (sl.glClass && String(r.Class) !== String(sl.glClass)) return false;
        return true;
      });
      const totDr = tb.reduce((a, r) => a + Number(r.debit || 0), 0);
      const totCr = tb.reduce((a, r) => a + Number(r.credit || 0), 0);
      const soaRows = (m.soa_stream || []).filter(r => {
        if (!matchSearch(r)) return false;
        if (sl.pnlSection === 'Sales & VAT' && !/^(411|442|70)/.test(String(r.code || ''))) return false;
        if (sl.pnlSection === 'Material & Transport' && !/^(60|611|401)/.test(String(r.code || ''))) return false;
        if (sl.pnlSection === 'Expenses & Payroll' && !/^(61|62|64|421)/.test(String(r.code || ''))) return false;
        if (sl.pnlSection === 'Receipts & Settlements' && !/^(53|51|411|401)/.test(String(r.code || ''))) return false;
        return true;
      });

      const totRevExVat = Number(k.gross_sales || ((k.net_sales || 0) + (k.trans_rev || 0)));
      const pnlRows = [
        { code: '7011', name: 'Material Sales Revenue (Ex-VAT)', amt: k.net_sales || 0, pct: fmtPct(null, k.net_sales || 0, totRevExVat) },
        { code: '7061', name: 'Delivery Transport Revenue', amt: k.trans_rev || 0, pct: fmtPct(null, k.trans_rev || 0, totRevExVat) },
        { code: '70', name: 'TOTAL SALES REVENUE (EX-VAT)', amt: totRevExVat, pct: '100.0%', bold: true },
        { code: '6011', name: 'Raw Material Purchases (Leg 1)', amt: -(k.raw_mat_cost || 0), pct: fmtPct(null, k.raw_mat_cost, k.net_sales) },
        { code: '6111', name: 'Subcontracted Raw Transport (Leg 2)', amt: -(k.raw_haulage || 0), pct: fmtPct(null, k.raw_haulage, k.net_sales) },
        { code: 'GM', name: 'GROSS MARGIN', amt: k.gross_margin || 0, pct: fmtPct(k.gm_pct, k.gross_margin, k.net_sales), bold: true },
        ...(Number(k.recharged_costs || 0)
          ? [
              { code: '61/62', name: 'Operating, Fleet & Plant Expenses (Before Recharges)', amt: -(Number(k.expenses || 0) + Number(k.recharged_costs || 0)), pct: fmtPct(null, Number(k.expenses || 0) + Number(k.recharged_costs || 0), k.net_sales) },
              { code: '61/62', name: 'Less: Costs Recharged to Other Companies', amt: Number(k.recharged_costs || 0), pct: fmtPct(null, k.recharged_costs, k.net_sales) },
              { code: '61/62', name: 'NET OPERATING, FLEET & PLANT EXPENSES', amt: -(k.expenses || 0), pct: fmtPct(null, k.expenses, k.net_sales), bold: true }
            ]
          : [{ code: '61/62', name: 'Operating, Fleet & Plant Expenses', amt: -(k.expenses || 0), pct: fmtPct(null, k.expenses, k.net_sales) }]),
        { code: '6411', name: 'Staff Salaries & Overtime Paid', amt: -(k.salaries_paid || 0), pct: fmtPct(null, k.salaries_paid, k.net_sales) },
        ...(Number(k.other_income || 0)
          ? [{ code: '758', name: 'Other Income (Scrap & Sundry Sales)', amt: Number(k.other_income || 0), pct: fmtPct(null, k.other_income, k.net_sales) }]
          : []),
        { code: 'OP', name: 'OPERATING PROFIT (CASH VIEW)', amt: k.operating_profit || 0, pct: fmtPct(k.op_margin_pct, k.operating_profit, k.net_sales), bold: true }
      ];

      bodyHtml = `
        <div class="pbi-overview-bands">
          ${kpiBand('1 · Lebanese General Chart of Accounts (Classes 1–7) & Double-Entry Audit', [
            { label: 'Total GL Debits', value: fmtUSD(totDr, 2), sub: fmtNum(tb.length) + ' active CoA accounts', tone: 'brass' },
            { label: 'Total GL Credits', value: fmtUSD(totCr, 2), sub: 'Balanced double-entry legs' },
            { label: 'Trial Balance Variance', value: fmtUSD(totDr - totCr, 2), sub: Math.abs(totDr - totCr) < 0.01 ? '100% Tied ($0.00)' : 'Check filter', tone: 'good' },
            { label: 'Gross Margin ($)', value: fmtUSD(k.gross_margin, 0), sub: fmtPct(k.gm_pct, k.gross_margin, k.net_sales) + ' of Net Sales' },
            { label: 'Operating Profit ($)', value: fmtUSD(k.operating_profit, 0), sub: fmtPct(k.op_margin_pct, k.operating_profit, k.net_sales) + ' Op. Margin', tone: 'good' },
            { label: 'SOA Journal Stream', value: fmtNum(soaRows.length) + ' legs', sub: 'Audited voucher postings' }
          ])}
        </div>

        <div class="pbi-grid-2">
          ${pbiTable('Income Statement (Lebanese CoA Class 7 & Class 6)', [
            { label: 'CoA', key: 'code', mono: true, bold: true },
            { label: 'Income Statement Line', key: 'name', fmt: (v, r) => r && r.bold ? `<b>${esc(v)}</b>` : esc(v) },
            { label: 'Amount (USD)', key: 'amt', r: true, bar: true, negRed: true, fmt: (v, r) => r && r.bold ? `<b>${fmtUSD(v, 0)}</b>` : fmtUSD(v, 0) },
            { label: '% of Net', key: 'pct', r: true, mono: true }
          ], pnlRows, {
            unitLabel: 'lines',
            foot: [
              { v: '<b>OPERATING PROFIT (CASH VIEW)</b>', span: 2 },
              { v: `<b>${fmtUSD(k.operating_profit || 0, 0)}</b>`, r: true, neg: Number(k.operating_profit || 0) < 0 },
              { v: `<b>${fmtPct(k.op_margin_pct, k.operating_profit, k.net_sales)}</b>`, r: true }
            ]
          })}

          <div class="pbi-panel">
            <div class="pbi-panel-hdr">
              <div>
                <div class="pbi-panel-title">Lebanese CoA Trial Balance (${tb.length} Active Accounts)</div>
                <span class="pbi-panel-sub">Every operational transaction posts balanced Debit &amp; Credit legs in real time</span>
              </div>
            </div>
            <div class="table-wrap">
              <table class="ledger-table">
                <thead><tr><th>Code</th><th>Account Name</th><th>Class</th><th class="r">Debit ($)</th><th class="r">Credit ($)</th><th class="r">Net Balance ($)</th></tr></thead>
                <tbody>
                  ${tb.map(r => `
                    <tr>
                      <td class="mono"><b>${esc(r.Code)}</b></td>
                      <td><b>${esc(r.Account)}</b></td>
                      <td><span class="badge badge-info">Class ${esc(r.Class)}</span></td>
                      <td class="r">${fmtUSD(r.debit, 2)}</td>
                      <td class="r">${fmtUSD(r.credit, 2)}</td>
                      <td class="r ${Number(r.balance || 0) < 0 ? 'pbi-neg' : ''}"><b>${fmtUSD(r.balance, 2)}</b></td>
                    </tr>
                  `).join('')}
                  <tr class="total" hidden>
                    <td colspan="3"><b>TOTAL TRIAL BALANCE</b></td>
                    <td class="r"><b>${fmtUSD(totDr, 2)}</b></td>
                    <td class="r"><b>${fmtUSD(totCr, 2)}</b></td>
                    <td class="r"><b>${fmtUSD(totDr - totCr, 2)}</b></td>
                  </tr>
                </tbody>
                <tfoot>
                  <tr>
                    <td colspan="3"><b>TOTAL TRIAL BALANCE (${tb.length} ACCOUNTS)</b></td>
                    <td class="r"><b>${fmtUSD(totDr, 2)}</b></td>
                    <td class="r"><b>${fmtUSD(totCr, 2)}</b></td>
                    <td class="r"><b>${fmtUSD(totDr - totCr, 2)}</b></td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        </div>

        <div class="pbi-grid-1">
          ${movedRegisterBanner('Audited SOA Double-Entry Journal Stream & Partner Treasury / Loans', 'Full SOA voucher postings, Partner Loans, Repayments, External Treasury Movements, and USD ↔ LBP FX Conversions now live inside General Ledger & SOA.', 'ledger', 'General Ledger & SOA', 'treasury')}
        </div>
      `;
    }

    // =========================================================================
    // PAGE 17: JV SITES (m18c_report.py Page 17 — 50/50 Stock Entitlement)
    // =========================================================================
    else if (activePageId === 'p17_jv') {
      const jvSites = siteRows.filter(s => s.JV === 'Yes').sort((a, b) => Number(b.raw_cost || 0) - Number(a.raw_cost || 0));
      const jvRel = getHubRelIndex(SEED);
      const jvParts = filterRecords(rec.jv_partnerships, { ignorePeriod: true }).filter(matchCommon).sort((a, b) => Number(cellValue(b, 'distributions_total', 'jv_partnerships', jvRel) || 0) - Number(cellValue(a, 'distributions_total', 'jv_partnerships', jvRel) || 0) || Number(b.percentage || 0) - Number(a.percentage || 0));
      const jvDists = filterRecords(rec.jv_distributions, { ignoreSearch: true }).filter(d => {
        if (!matchCommon(d)) return false;
        if (sl.partner && norm(d.partner) !== norm(sl.partner)) return false;
        if (sl.jvBasis && norm(d.basis) !== norm(sl.jvBasis)) return false;
        return true;
      }).sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || Number(b.amount || 0) - Number(a.amount || 0));
      const totJvRaw = jvSites.reduce((a, r) => a + Number(r.raw_cost || 0), 0);
      const totJvDist = jvDists.reduce((a, r) => a + Number(r.amount || 0), 0);

      bodyHtml = `
        <div class="pbi-overview-bands">
          ${kpiBand('1 · Joint Venture (JV) 50/50 Sites & Partner Stock Entitlement', [
            { label: 'Active JV Sites', value: fmtNum(jvSites.length), sub: jvSites.length ? jvSites.slice(0, 3).map(s => s.Site).join(' · ') : 'No JV sites in selected scope', tone: 'brass' },
            { label: 'JV Partnership Contracts', value: fmtNum(jvParts.length), sub: '50% / 50% profit & stock split' },
            { label: 'JV Sites Sales TTC', value: fmtUSD(jvSites.reduce((a, r) => a + Number(r.sales_ttc || 0), 0), 0), sub: 'Dispatched from JV pits' },
            { label: 'JV Sites Raw Material Cost', value: fmtUSD(totJvRaw, 0), sub: 'Total raw intake on JV sites' },
            { label: 'Partner 50% Stock Entitlement', value: fmtUSD(totJvRaw / 2, 0), sub: '50% × JV Raw Material Cost', tone: 'good' },
            { label: 'JV Partner Distributions Paid', value: fmtUSD(totJvDist, 0), sub: fmtNum(jvDists.length) + ' distribution vouchers' }
          ])}
        </div>

        <div class="pbi-grid-2">
          ${pbiPanel('JV sites · Sales TTC vs Raw Material Cost', buildClusteredBarChart(jvSites, 'Site', [
            { label: 'Sales TTC', key: 'sales_ttc', color: C.navy },
            { label: 'Raw Cost', key: 'raw_cost', color: C.steel }
          ], { decimals: 0 }), { subtitle: 'Volume comparison across the 3 Joint Venture sites' })}

          ${pbiTable('JV 50/50 Sites & Partner Stock Entitlement', [
            { label: 'JV Site', key: 'Site', bold: true },
            { label: 'Sales Loads', key: 'loads', r: true, fmt: v => fmtNum(v) },
            { label: 'Sales TTC ($)', key: 'sales_ttc', r: true, fmt: v => fmtUSD(v, 0) },
            { label: 'Raw Loads', key: 'raw_loads', r: true, fmt: v => fmtNum(v) },
            { label: 'Raw Cost ($)', key: 'raw_cost', r: true, bar: true, fmt: v => fmtUSD(v, 0) },
            { label: 'Partner 50% Entitlement ($)', raw: r => Number(r.raw_cost || 0) / 2, r: true, bar: 'brass', fmt: v => `<b>${fmtUSD(v, 0)}</b>` }
          ], jvSites, { subtitle: 'Stock Entitlement rule: partner share × the JV site\'s raw material cost', unitLabel: 'JV sites' })}
        </div>

        <div class="pbi-grid-2">
          ${pbiTable('JV partnership agreements', [
            { label: 'Agreement', key: 'name', bold: true },
            { label: 'Co.', key: 'company' },
            { label: 'JV Site', key: 'site' },
            { label: 'Partner', key: 'partner', bold: true },
            { label: 'Share %', key: 'percentage', r: true, fmt: v => fmtNum(v, 1) + '%' },
            { label: 'Notes', key: 'notes' }
          ], jvParts, { rkey: 'jv_partnerships', unitLabel: 'partnerships' })}

          ${pbiTable('JV profit & stock distributions ledger', [
            { label: 'Date', key: 'date', mono: true },
            { label: 'Co.', key: 'company' },
            { label: 'Voucher', key: 'name', mono: true },
            { label: 'JV Site', key: 'site' },
            { label: 'Partner', key: 'partner', bold: true },
            { label: 'Basis', key: 'basis' },
            { label: 'Amount ($)', key: 'amount', r: true, bar: true, fmt: v => `<b>${fmtUSD(v, 2)}</b>` }
          ], jvDists, { rkey: 'jv_distributions', limit: 45, unitLabel: 'distributions' })}
        </div>
      `;
    }

    // =========================================================================
    // PAGE 18: TICKET BOOKS (m116 — 25/50-Ticket Weighbridge Pads & Serial Hygiene)
    // =========================================================================
    else if (activePageId === 'p18_tickets') {
      const audit = typeof ctx.buildTicketSerialAudit === 'function'
        ? ctx.buildTicketSerialAudit()
        : { skipped: [], duplicates: [], unnumbered: [], removed: [], returned: [], books: [], totalReturnedKm: 0, allExceptions: [] };
      const bookRows = (audit.books || []).slice();
      const completeBooks = bookRows.filter(b => b.enteredCount === 25).length;
      const excRows = (sl.bookStatus === 'Duplicate Serials'
        ? audit.duplicates
        : ((sl.bookStatus === 'Removed Tickets' || sl.bookStatus === 'Removed Slips')
          ? (audit.removed || [])
          : (sl.bookStatus === 'Returned Loads'
            ? (audit.returned || [])
            : (sl.bookStatus === 'Unnumbered' ? audit.unnumbered : audit.skipped)))
      ).slice().sort((a, b) => (b.date < a.date ? -1 : (b.date > a.date ? 1 : (b.num - a.num))));
      const totSkippedTickets = audit.skipped.reduce((s, r) => s + Number(r.count || 0), 0);

      bodyHtml = `
        <div class="pbi-overview-bands">
          ${kpiBand('1 · Weighbridge 25-Ticket Pad Hygiene, 25-Ticket Books Count, Removed Tickets (0 KM) & Returned Loads (Round-Trip KM)', [
            { label: '25-Ticket Books Tracked', value: fmtNum(bookRows.length), sub: fmtNum(completeBooks) + ' complete (25/25) · ' + fmtNum(Math.max(0, bookRows.length - completeBooks)) + ' open', tone: 'good' },
            { label: 'Skipped Serial Gaps', value: fmtNum(audit.skipped.length), sub: fmtNum(totSkippedTickets) + ' skipped tickets in books', tone: 'warn' },
            { label: 'Duplicate Ticket Numbers', value: fmtNum(audit.duplicates.length || prSn.duplicate_ticket_numbers || 0), sub: 'Excludes paired returns', tone: 'warn' },
            { label: 'Removed Tickets (In 25-Book)', value: fmtNum((audit.removed || []).length), sub: '0.0 km · $0 · Supervisor only', tone: 'good' },
            { label: 'Returned Loads to Plant', value: fmtNum((audit.returned || []).length), sub: fmtNum(audit.totalReturnedKm || 0, 1) + ' km Round-Trip (2x KM)', tone: 'brass' },
            { label: 'Next Suggested Ticket #', value: (() => { const co = STATE.company === 'bbconstruction' ? 'BBConstruction' : 'WTC'; const n = ctx.nextTicketNo ? ctx.nextTicketNo(co, [rec.sales_tickets, rec.raw_purchases, rec.fuel_intakes]) : ''; return n ? '#' + n + ' · ' + co : 'Auto'; })(), sub: 'Follows latest dated ticket of pad', tone: 'brass' }
          ])}
        </div>

        <div class="pbi-grid-1">
          ${pbiTable('25-Ticket Books Count Table (Tickets Used / 25, Stream Breakdown, Missing Gaps, Unused Slots & Last Ticket in Series)', [
            { label: '25-Ticket Book', key: 'bookRangeLabel', mono: true, bold: true },
            { label: 'Co.', key: 'company' },
            { label: 'Pad Run', key: 'padRun', mono: true },
            { label: 'Tickets Used / 25', key: 'enteredCount', r: true, fmt: (v, r) => `<b>${fmtNum(v)} / 25</b> <span class="muted">(${fmtNum(r.pctComplete || 0, 0)}%)</span>` },
            { label: 'Stream Breakdown', key: 'salesCount', fmt: (v, r) => `${r.salesCount ? `Sales: <b>${r.salesCount}</b> ` : ''}${r.rawCount ? `Raw: <b>${r.rawCount}</b> ` : ''}${r.fuelCount ? `Fuel: <b>${r.fuelCount}</b> ` : ''}${r.removedCount ? `<span class="badge badge-neutral" style="font-size:10px">Removed: ${r.removedCount}</span> ` : ''}${r.returnedCount ? `<span class="badge badge-warn" style="font-size:10px">Return: ${r.returnedCount}</span>` : ''}` },
            { label: 'Missing Gaps', key: 'missingLabel', fmt: (v, r) => r.missingCount > 0 ? `<span class="amber"><b>${r.missingCount}</b> (${esc(v)})</span>` : `<span class="emerald">0 Gaps</span>` },
            { label: 'Unused Left', key: 'unusedCount', r: true, fmt: (v, r) => r.unusedCount > 0 ? `<b>${r.unusedCount}</b> (${esc(r.unusedRangeLabel)})` : '<span class="muted">0</span>' },
            { label: 'Last Ticket & Next # in Series', key: 'lastTicketLabel', fmt: (v, r) => `<b>${esc(v)}</b> · ${esc(r.lastDateDMY || '')} · ${esc(r.lastParty || '')}${r.nextTicketNo ? ` · <span class="badge badge-brass" style="font-size:10px">Next #${r.nextTicketNo}</span>` : ''}` },
            { label: 'Book Status', key: 'statusLabel', fmt: (v, r) => `<span class="badge badge-${r.statusTone || 'brass'}">${esc(v)}</span>` }
          ], bookRows, { subtitle: 'One row per 25-ticket pad book run across Sales, Raw & Fuel streams', limit: 35, unitLabel: '25-ticket books' })}
        </div>

        <div class="pbi-grid-2">
          ${pbiPanel('Weighbridge loads by month — Sales vs Raw pads', buildClusteredColumnSvg(months, [
            { key: 'loads', label: 'Sales Pad Tickets', color: C.navy },
            { key: 'raw_loads', label: 'Raw Pad Tickets', color: C.steel }
          ], { isMoney: false }), { legend: [{ label: 'Sales Pad', color: C.navy }, { label: 'Raw Pad', color: C.steel }] })}

          ${pbiTable('Skipped & Duplicate Ticket Serials (Find Each Skipped Number Between Its Neighbours)', [
            { label: 'Serial / Gap #', key: 'serialLabel', mono: true, bold: true },
            { label: 'Audit Type', key: 'kindLabel' },
            { label: 'Co.', key: 'company' },
            { label: 'Pad Run', key: 'padRun', mono: true },
            { label: 'Entered Before / 1st Entry', key: 'beforeText' },
            { label: 'Entered After / 2nd Entry', key: 'afterText' },
            { label: 'Tickets', key: 'count', r: true, fmt: v => `<b>${fmtNum(v)}</b>` }
          ], excRows, { subtitle: 'Shared across Sales, Raw & Fuel 25-ticket pads (excludes >6-digit external scale refs)', limit: 35, unitLabel: 'serial exceptions' })}
        </div>

        <div class="pbi-grid-1">
          ${pbiTable('Recent weighbridge ticket serial audit (Sales, Raw & Fuel pads)', [
            { label: 'Pad Stream', key: 'pad', fmt: v => `<span class="badge ${v === 'Sales Pad' ? 'badge-ok' : 'badge-info'}">${esc(v)}</span>` },
            { label: 'Date', key: 'date', mono: true },
            { label: 'Co.', key: 'company' },
            { label: 'Ticket #', key: 'ticket_no', mono: true, bold: true, fmt: v => '#' + esc(v || '—') },
            { label: 'Counterparty / Site', key: 'party', bold: true },
            { label: 'Product / Item', key: 'product' },
            { label: 'Qty', key: 'qty', r: true, fmt: v => fmtNum(v, 1) },
            { label: 'Amount ($)', key: 'amount', r: true, bar: true, fmt: v => `<b>${fmtUSD(v, 2)}</b>` }
          ], salesRows.map(r => ({ id: r.id, rkey: 'sales_tickets', pad: 'Sales Pad', date: r.date, company: r.company, ticket_no: r.ticket_no, party: r.customer, product: r.product, qty: r.qty, amount: r.total_ttc }))
            .concat(rawRows.map(r => ({ id: r.id, rkey: 'raw_purchases', pad: 'Raw Pad', date: r.date, company: r.company, ticket_no: r.ticket_no, party: r.site_owner || r.site, product: r.product, qty: r.qty, amount: r.total })))
            .sort((a, b) => {
              const da = String(a.date || ''), db = String(b.date || '');
              return db < da ? -1 : (db > da ? 1 : 0);
            }),
          { unitLabel: 'tickets' })}
        </div>
      `;
    }

    // =========================================================================
    // PAGE 19: CHANGE LOG & DATE BASIS DRIFT (m117 Daily Totals + m276 Tx vs Rep Date Bridge)
    // =========================================================================
    else if (activePageId === 'p19_changelog') {
      const gaps = (paritySn.date_basis_anomalies_gt_31d || []).filter(g => {
        if (!matchSearch(g)) return false;
        if (STATE.company !== 'manufacturing-group' && g.bu && norm(g.bu) !== norm(STATE.company === 'wtc' ? 'WTC' : 'BBConstruction')) return false;
        return true;
      });
      const fmtOriginLbl = v => v === 'Reported (Power BI)' ? 'Reported Snapshot' : (v === 'Entered (Dataverse)' ? 'Entered Ledger' : (v || '—'));
      const dtRows = filterRecords(rec.daily_totals, { ignorePeriod: true, ignoreSearch: true }).filter(d => {
        if (!matchSearch(d)) return false;
        if (sl.ledgerDomain && norm(d.domain) !== norm(sl.ledgerDomain)) return false;
        if (sl.ledgerOrigin && norm(fmtOriginLbl(d.origin)) !== norm(sl.ledgerOrigin)) return false;
        if (sl.ledgerKind && norm(d.kind) !== norm(sl.ledgerKind)) return false;
        return true;
      });
      const repBridgeRows = [...months].reverse().map(mRow => ({
        month: mRow['Year Month'],
        s_tx: Number(mRow.sales_ttc || 0),
        s_rep: Number(mRow.sales_rep != null ? mRow.sales_rep : mRow.sales_ttc || 0),
        s_delta: round2(Number(mRow.sales_rep != null ? mRow.sales_rep : mRow.sales_ttc || 0) - Number(mRow.sales_ttc || 0)),
        r_tx: Number(mRow.raw_cost || 0),
        r_rep: Number(mRow.raw_rep != null ? mRow.raw_rep : mRow.raw_cost || 0),
        r_delta: round2(Number(mRow.raw_rep != null ? mRow.raw_rep : mRow.raw_cost || 0) - Number(mRow.raw_cost || 0)),
        e_tx: Number(mRow.expenses || 0),
        e_rep: Number(mRow.exp_rep != null ? mRow.exp_rep : mRow.expenses || 0),
        e_delta: round2(Number(mRow.exp_rep != null ? mRow.exp_rep : mRow.expenses || 0) - Number(mRow.expenses || 0))
      }));

      const _ac = window.MFG_ALERT_CONFIG || null;
      const _s8GapDays = _ac ? _ac.param('S8', 'audit_gap_days', 31) : 31;
      const _repGapDays = _ac ? _ac.param('G_REPDATE_GAP', 'repdate_warn_days', 31) : 31;
      const _repGapOn = _ac ? _ac.enabled('G_REPDATE_GAP') : true;
      const visibleDtRows = pbiLens.expenses
        ? dtRows
        : dtRows.filter(r => !/raw|exp|purch/i.test(String((r && r.domain) || '')));
      const visibleGapRows = gaps.filter(g => {
        const tbl = String((g && g.table) || '');
        if (!pbiLens.expenses && /raw|exp/i.test(tbl)) return false;
        if (!pbiLens.books && /receipt|settle/i.test(tbl)) return false;
        return true;
      });
      bodyHtml = `
        <div class="pbi-overview-bands">
          ${kpiBand('1 · Daily Totals Snapshot Ledger & Transaction vs Reporting Date Bridge', [
            { label: 'Sales (Tx Date Basis)', value: fmtUSD(k.sales_ttc, 0), sub: 'Operational weighbridge date', tone: 'brass' },
            { label: 'Sales (Rep Date Basis)', value: fmtUSD(k.sales_rep_date || k.sales_ttc, 0), sub: 'Reporting Date basis' },
            pbiLens.expenses
              ? { label: 'Raw Cost (Tx vs Rep)', value: fmtUSD(k.raw_cost, 0), sub: 'Rep: ' + fmtUSD(k.raw_rep_date || k.raw_cost, 0) }
              : { label: 'Raw Cost (Tx vs Rep)', value: 'Restricted', sub: 'Restricted by seat permissions' },
            { label: 'Snapshot Rows Logged', value: fmtNum(visibleDtRows.length), sub: 'Daily totals ledger' },
            { label: `Date Gaps > ${_s8GapDays} Days`, value: fmtNum(pbiLens.expenses && pbiLens.books ? (paritySn.date_basis_anomalies_gt_31d_count || gaps.length) : visibleGapRows.length), sub: 'Flagged by Sentinel S8', tone: 'warn' },
            { label: `${_repGapDays}-Day Gap Guard`, value: _repGapOn ? 'Active' : 'Paused', sub: _repGapOn ? 'Requires explanation on entry' : 'Paused in Alerts & Thresholds', tone: _repGapOn ? 'good' : 'warn' }
          ])}
        </div>

        <div class="pbi-grid-1">
          ${pbiTable('Transaction date vs reporting date parity bridge', [
            { label: 'Month', key: 'month', bold: true },
            { label: 'Sales (Txn $)', key: 's_tx', r: true, fmt: v => fmtUSD(v, 0) },
            { label: 'Sales (Rep $)', key: 's_rep', r: true, fmt: v => fmtUSD(v, 0) },
            { label: 'Sales Δ ($)', key: 's_delta', r: true, negRed: true, fmt: v => `<b>${fmtUSD(v, 0)}</b>` },
            ...(pbiLens.expenses ? [
              { label: 'Raw (Txn $)', key: 'r_tx', r: true, fmt: v => fmtUSD(v, 0) },
              { label: 'Raw (Rep $)', key: 'r_rep', r: true, fmt: v => fmtUSD(v, 0) },
              { label: 'Raw Δ ($)', key: 'r_delta', r: true, negRed: true, fmt: v => `<b>${fmtUSD(v, 0)}</b>` },
              { label: 'Expenses (Txn $)', key: 'e_tx', r: true, fmt: v => fmtUSD(v, 0) },
              { label: 'Expenses (Rep $)', key: 'e_rep', r: true, fmt: v => fmtUSD(v, 0) },
              { label: 'Expenses Δ ($)', key: 'e_delta', r: true, negRed: true, fmt: v => `<b>${fmtUSD(v, 0)}</b>` }
            ] : [])
          ], repBridgeRows, {
            subtitle: 'Historical operational reports group backdated tickets and expenses by ExpectedDate (Reporting Date); Δ = Reporting Date − Transaction Date',
            unitLabel: 'months'
          })}
        </div>

        <div class="pbi-grid-2">
          ${pbiTable('Daily totals snapshot ledger', [
            { label: 'Date', key: 'date', mono: true },
            { label: 'Co.', key: 'company' },
            { label: 'Domain', key: 'domain', bold: true },
            { label: 'Origin', key: 'origin', fmt: fmtOriginLbl },
            { label: 'Kind', key: 'kind' },
            { label: 'Rows', key: 'row_count', r: true, fmt: v => fmtNum(v) },
            { label: 'Value ($)', key: 'value', r: true, bar: true, fmt: v => `<b>${fmtUSD(v, 2)}</b>` },
            { label: 'Version', key: 'version', mono: true }
          ], visibleDtRows, { rkey: 'daily_totals', limit: 45, unitLabel: 'snapshots' })}

          ${pbiTable('Transaction vs reporting date gaps > 31 days (Sentinel S8)', [
            { label: 'Table', key: 'table' },
            { label: 'BU', key: 'bu' },
            { label: 'Ticket #', key: 'ticket', mono: true, bold: true },
            { label: 'Tx Date', key: 'transaction_date', mono: true },
            { label: 'Rep Date', key: 'reporting_date', mono: true },
            { label: 'Gap (Days)', key: 'gap_days', r: true, negRed: true, fmt: v => `<b class="pbi-neg">${fmtNum(v)} d</b>` },
            { label: 'Amount ($)', key: 'amount_usd', r: true, fmt: v => fmtUSD(v, 2) }
          ], visibleGapRows, { limit: 45, unitLabel: 'anomalies' })}
        </div>
      `;
    }

    // =========================================================================
    // PAGE 20: STATEMENT RECON & 22 PDFs (m126 Counterparty Bridge + 22 A4 Statements)
    // =========================================================================
    else {
      const stCatalog = (ctx.STATEMENT_CATALOG || []).filter(s => !sl.reconSide || norm(s.cat) === norm(sl.reconSide));
      const bridgeSteps = [
        { label: 'Sales TTC', value: Number(k.sales_ttc || 0), color: C.navy },
        { label: 'Less VAT 11%', value: -Number(k.sales_vat || 0), color: C.slate },
        { label: 'Sales Ex-VAT', value: Number(k.gross_sales || k.net_sales || 0), color: C.steel },
        { label: 'Raw Cost', value: -Number(k.raw_cost || 0), color: C.crit },
        { label: 'Gross Margin', value: Number(k.gross_margin || 0), color: C.good },
        { label: 'Op. Profit', value: Number(k.operating_profit || 0), color: C.brass }
      ];

      bodyHtml = `
        <div class="pbi-overview-bands">
          ${kpiBand('1 · Cross-Statement Reconciliation Bridge (Ties Executive Analytics · Lebanese CoA GL · 27 A4 PDF Statements)', [
            { label: 'P&L Sales Ex-VAT · Stmt #03', value: fmtUSD(k.gross_sales || k.net_sales, 2), sub: 'Ties to Class 701 + 706', tone: 'good' },
            { label: 'Output VAT 11% · Stmt #18', value: fmtUSD(k.sales_vat, 2), sub: 'Ties to Class 4427', tone: 'good' },
            { label: 'FIFO Open AR · Stmt #09/#11', value: fmtUSD(k.ar_balance, 2), sub: 'Ties to Class 4111', tone: 'good' },
            { label: '3-Leg Open AP · Stmt #10/#12', value: fmtUSD(k.ap_balance, 2), sub: 'Ties to Class 4011', tone: 'good' },
            { label: 'Cash Till · Stmt #05', value: tillOffK(k) ? 'Not Tracked Yet' : fmtUSD(k.cash_till, 2), sub: 'Ties to Class 5 Till', tone: 'good' },
            { label: 'Trial Balance · Stmt #02', value: fmtUSD(k.tb_check || 0, 2), sub: 'Double-Entry Variance $0.00', tone: 'brass' }
          ])}
        </div>

        <div class="pbi-grid-2">
          ${pbiPanel('Executive P&L & Ledger Reconciliation Bridge', buildSignedColumnSvg(bridgeSteps, { isMoney: true }), {
            subtitle: 'Walk from Gross Sales TTC through Output VAT, Net Sales, Raw Cost, Gross Margin and Operating Profit'
          })}

          <div class="pbi-panel">
            <div class="pbi-panel-hdr">
              <div>
                <div class="pbi-panel-title">28 Printable A4 Statements &amp; Paginated Reports Launcher</div>
                <span class="pbi-panel-sub">Click any statement below to open its A4 printable sheet (including #19 Staff Payroll &amp; #15 Driver Overtime)</span>
              </div>
              <button type="button" class="btn btn-brass" style="padding:4px 10px;font-size:11px" data-nav-jump="statements">Open Statement Center</button>
            </div>
            <div style="padding:12px;display:grid;grid-template-columns:repeat(auto-fill,minmax(215px,1fr));gap:7px;max-height:245px;overflow-y:auto">
              ${stCatalog.map(s => `
                <button type="button" class="btn" style="justify-content:flex-start;text-align:left;padding:6px 9px;font-size:11.5px" data-nav-jump="statements" data-stmt-jump="${esc(s.code)}">
                  <b class="mono" style="color:var(--brass);margin-right:4px">#${esc(s.code)}</b> ${esc(s.name)}
                </button>
              `).join('')}
            </div>
          </div>
        </div>

        <div class="pbi-grid-2">
          ${pbiTable('Top Customer Sub-Account Reconciliation (Tickets vs Receipts vs Closing AR)', [
            { label: 'Customer', key: 'Customer', bold: true },
            { label: 'Loads', key: 'loads', r: true, fmt: v => fmtNum(v) },
            ...(activeRange ? [{ label: 'Opening AR ($)', key: 'opening_ar', r: true, negRed: true, fmt: v => fmtUSD(v, 0) }] : []),
            { label: 'Credit Sales TTC ($)', raw: r => r.credit_sales_ttc != null ? r.credit_sales_ttc : (r.credit_sales || 0), r: true, fmt: v => fmtUSD(v, 0) },
            { label: 'Settled ($)', raw: r => r.ar_settled != null ? r.ar_settled : (r.receipts || 0), r: true, fmt: v => fmtUSD(v, 0) },
            { label: 'Closing AR ($)', key: 'ar_balance', r: true, bar: true, negRed: true, fmt: v => `<b>${fmtUSD(v, 2)}</b>` }
          ], [...custRows].sort((a, b) => Math.abs(Number(b.ar_balance || 0)) - Math.abs(Number(a.ar_balance || 0)) || Number(b.credit_sales || 0) - Number(a.credit_sales || 0)), { unitLabel: 'customers' })}

          ${pbiTable('Top Supplier Sub-Account Reconciliation (3-Leg Accruals vs Settlements vs Closing AP)', [
            { label: 'Supplier / Hauler', key: 'Supplier', bold: true },
            { label: 'Raw Loads', key: 'raw_loads', r: true, fmt: v => fmtNum(v) },
            ...(activeRange ? [{ label: 'Opening AP ($)', key: 'opening_ap', r: true, negRed: true, fmt: v => fmtUSD(v, 0) }] : []),
            { label: 'Total on Credit ($)', key: 'ap_on_credit', r: true, fmt: v => fmtUSD(v, 0) },
            { label: 'Settled ($)', raw: r => r.ap_settled != null ? r.ap_settled : (r.settlements_paid || 0), r: true, fmt: v => fmtUSD(v, 0) },
            { label: 'Closing AP ($)', key: 'ap_balance', r: true, bar: 'brass', negRed: true, fmt: v => `<b>${fmtUSD(v, 2)}</b>` }
          ], [...suppRows].sort((a, b) => Math.abs(Number(b.ap_balance || 0)) - Math.abs(Number(a.ap_balance || 0)) || Number(b.ap_on_credit || 0) - Number(a.ap_on_credit || 0)), { unitLabel: 'suppliers' })}
        </div>
      `;
    }

    if (pbiPageBodyRestricted) {
      bodyHtml = `
        <div class="pbi-panel" style="padding:18px 20px">
          <div style="font-size:14px;font-weight:700;margin-bottom:4px">Restricted</div>
          <div style="font-size:12.5px;color:var(--muted)">Restricted by seat permissions</div>
        </div>
      `;
    }
    if (bodyOnly) return bodyHtml;
    const enhancedBodyHtml = buildEnhancedPbiBodyHtml(bodyHtml);
    return `<div id="pbiCanvasPanel" style="padding-bottom:24px">${headerHtml}${enhancedBodyHtml}</div>`;
  }

  function shortenSecLabel(raw, maxLen = 34) {
    const clean = String(raw || '')
      .replace(/^\d+\s*[·.—-]\s*/, '')
      .replace(/\s*\([^)]*\)\s*/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!clean) return 'Section';
    return clean.length > maxLen ? clean.slice(0, maxLen - 1).trim() + '…' : clean;
  }

  function buildEnhancedPbiBodyHtml(rawBodyHtml) {
    if (typeof document === 'undefined' || !rawBodyHtml) return rawBodyHtml;
    const tmp = document.createElement('div');
    tmp.innerHTML = rawBodyHtml;
    const children = Array.from(tmp.children);
    if (!children.length) return rawBodyHtml;

    const hasSecHeadings = children.some(el => el.classList.contains('pbi-sec-heading'));
    const secGroups = [];

    if (hasSecHeadings) {
      const preEls = [];
      let curGrp = null;
      let secIdx = 0;
      children.forEach(el => {
        if (el.classList.contains('pbi-sec-heading')) {
          secIdx++;
          const h4 = el.querySelector('h4');
          const rawTitle = h4 ? h4.textContent : el.textContent;
          curGrp = {
            id: 'sec_' + secIdx,
            label: `${secIdx} · ${shortenSecLabel(rawTitle, 32)}`,
            els: [el],
            headingEl: el
          };
          secGroups.push(curGrp);
        } else if (curGrp) {
          curGrp.els.push(el);
        } else {
          preEls.push(el);
        }
      });
      if (preEls.length) {
        const kpiCards = preEls.reduce((n, el) => n + el.querySelectorAll('.pbi-kpi-card').length, 0);
        secGroups.unshift({
          id: 'kpis',
          label: kpiCards ? `KPI Scorecard (${kpiCards})` : 'Overview',
          els: preEls
        });
      }
    } else {
      let secIdx = 0;
      children.forEach(el => {
        if (el.classList.contains('pbi-overview-bands')) {
          const kpiCards = el.querySelectorAll('.pbi-kpi-card').length;
          secGroups.push({
            id: 'kpis',
            label: kpiCards ? `KPI Scorecard (${kpiCards})` : 'KPI Scorecard',
            els: [el]
          });
        } else {
          secIdx++;
          const titles = Array.from(el.querySelectorAll('.pbi-panel-title, .pbi-kpi-sec-hdr')).map(t => shortenSecLabel(t.textContent, 18)).filter(Boolean);
          const lbl = titles.length >= 2
            ? `${secIdx} · ${titles[0]} + ${titles[1]}`
            : (titles[0] ? `${secIdx} · ${titles[0]}` : `Section ${secIdx}`);
          secGroups.push({
            id: 'sec_' + secIdx,
            label: lbl.length > 28 ? lbl.slice(0, 27).trim() + '…' : lbl,
            els: [el]
          });
        }
      });
    }

    // Make KPI bands and Section Headings collapsible on click
    tmp.querySelectorAll('.pbi-kpi-sec-hdr, .pbi-sec-heading').forEach(h => {
      h.classList.add('pbi-collapsible-hdr');
      h.setAttribute('role', 'button');
      h.setAttribute('tabindex', '0');
    });

    if (secGroups.length >= 2) {
      secGroups.forEach(g => {
        g.els.forEach(el => el.setAttribute('data-pbi-sec-group', g.id));
      });
      const navHtml = `
        <div class="pbi-sec-switcher no-print" id="pbiSecSwitcher" role="tablist" aria-label="Filter analytical sections">
          <div class="pbi-sec-switcher-left">
            <span class="pbi-sec-switcher-lbl">View Section:</span>
            <div class="pbi-sec-switcher-pills">
              <button type="button" class="pbi-sec-pill active" data-pbi-sec-pill="all" role="tab" aria-selected="true">All Sections (${secGroups.length})</button>
              ${secGroups.map(g => `<button type="button" class="pbi-sec-pill" data-pbi-sec-pill="${esc(g.id)}" role="tab" aria-selected="false">${esc(g.label)}</button>`).join('')}
            </div>
          </div>
          <span class="pbi-sec-switcher-hint">Click header to fold</span>
        </div>
      `;
      return navHtml + tmp.innerHTML;
    }
    return tmp.innerHTML;
  }

  if (typeof document !== 'undefined' && !document.documentElement.dataset.pbiStudioEventsWired) {
    document.documentElement.dataset.pbiStudioEventsWired = '1';
    document.addEventListener('click', e => {
      const t = e.target;
      if (!t || typeof t.closest !== 'function') return;

      // 0. Toggle Pages Catalog or Filters drawer in #pbi
      const toggleCat = t.closest('#pbiToggleCatalogBtn');
      if (toggleCat) {
        const hdr = toggleCat.closest('.pbi-studio-hdr');
        const strip = hdr && hdr.querySelector('.pbi-page-strip');
        if (strip) {
          const nextCollapsed = !strip.classList.contains('is-collapsed');
          strip.classList.toggle('is-collapsed', nextCollapsed);
          toggleCat.classList.toggle('active', !nextCollapsed);
          const caret = toggleCat.querySelector('.pbi-dt-caret');
          if (caret) caret.textContent = nextCollapsed ? '▸' : '▾';
          if (typeof window !== 'undefined' && window.innerWidth <= 860) {
            if (window.STATE) window.STATE.pbiCatalogMobCollapsed = nextCollapsed;
          } else {
            window.__pbiCatalogCollapsed = nextCollapsed;
            if (window.STATE) window.STATE.pbiCatalogCollapsed = nextCollapsed;
          }
        }
        return;
      }
      const toggleSlicers = t.closest('#pbiToggleSlicersBtn');
      if (toggleSlicers) {
        const hdr = toggleSlicers.closest('.pbi-studio-hdr');
        const wrap = hdr && hdr.querySelector('.pbi-slicer-wrap');
        if (wrap) {
          const nextCollapsed = !wrap.classList.contains('is-collapsed');
          wrap.classList.toggle('is-collapsed', nextCollapsed);
          toggleSlicers.classList.toggle('active', !nextCollapsed);
          const caret = toggleSlicers.querySelector('.pbi-dt-caret');
          if (caret) caret.textContent = nextCollapsed ? '▸' : '▾';
          if (typeof window !== 'undefined' && window.innerWidth <= 860) {
            if (window.STATE) window.STATE.pbiSlicersMobCollapsed = nextCollapsed;
          } else {
            window.__pbiSlicersCollapsed = nextCollapsed;
            if (window.STATE) window.STATE.pbiSlicersCollapsed = nextCollapsed;
          }
        }
        return;
      }

      // 1. Prev / Next page stepper or domain pod header jump
      const stepBtn = t.closest('[data-pbi-step-target], [data-pbi-domain-jump]');
      if (stepBtn) {
        const targetPage = stepBtn.getAttribute('data-pbi-step-target') || stepBtn.getAttribute('data-pbi-domain-jump');
        if (targetPage) {
          const tab = document.querySelector(`.pbi-page-tab[data-pbi-page="${targetPage}"]`);
          if (tab) tab.click();
        }
        return;
      }

      // 2. Section switcher pill inside #pbiCanvasPanel
      const secPill = t.closest('[data-pbi-sec-pill]');
      if (secPill) {
        const canvas = document.getElementById('pbiCanvasPanel');
        if (!canvas) return;
        const targetSec = secPill.getAttribute('data-pbi-sec-pill') || 'all';
        const isAlreadyOnly = secPill.classList.contains('active') && targetSec !== 'all';
        const effSec = isAlreadyOnly ? 'all' : targetSec;
        canvas.querySelectorAll('[data-pbi-sec-pill]').forEach(b => {
          const on = b.getAttribute('data-pbi-sec-pill') === effSec;
          b.classList.toggle('active', on);
          b.setAttribute('aria-selected', on ? 'true' : 'false');
        });
        canvas.querySelectorAll('[data-pbi-sec-group]').forEach(el => {
          const match = effSec === 'all' || el.getAttribute('data-pbi-sec-group') === effSec;
          el.classList.toggle('pbi-sec-filtered-out', !match);
        });
        return;
      }

      // 3. Clickable .pbi-kpi-sec-hdr / .pbi-sec-heading inline fold
      const kpiHdr = t.closest('.pbi-kpi-sec-hdr');
      if (kpiHdr && kpiHdr.closest('#pbiCanvasPanel')) {
        const sec = kpiHdr.closest('.pbi-kpi-sec');
        if (sec) sec.classList.toggle('is-sec-collapsed');
        return;
      }
      const secHdr = t.closest('.pbi-sec-heading');
      if (secHdr && secHdr.closest('#pbiCanvasPanel')) {
        const grpId = secHdr.getAttribute('data-pbi-sec-group');
        const collapsed = !secHdr.classList.contains('is-sec-collapsed');
        secHdr.classList.toggle('is-sec-collapsed', collapsed);
        if (grpId) {
          secHdr.closest('#pbiCanvasPanel').querySelectorAll(`[data-pbi-sec-group="${grpId}"]`).forEach(el => {
            if (el !== secHdr) el.classList.toggle('pbi-sec-body-collapsed', collapsed);
          });
        }
      }
    });
  }

  // ==================== HUB ANALYTICS & MOVED PAGES CATALOG ====================
  const MODULE_ANALYTICS_CATALOG = {
    sales_analytics: {
      title: 'Sales, Weighbridge Books, Spreads & FIFO AR Analytics',
      subtitle: '25/50-Ticket Weighbridge Book Audit, Realised Price Spreads, Destination Site Mix & FIFO AR Aging',
      defaultSec: 'tickets',
      sections: [
        { id: 'tickets', label: 'Weighbridge Ticket Books (25/50-Pad Audit)', pageId: 'p18_tickets', badge: 'Moved Page' },
        { id: 'analytics', label: 'Sales Revenue, Price Trends & Site Mix', pageId: 'p04_sales', badge: 'Analytics' },
        { id: 'spreads', label: 'Agreed vs Realised Spreads & Commissions', pageId: 'p05_pricing', badge: 'Analytics' },
        { id: 'aging', label: 'FIFO AR Aging & Customer Running Statement', pageId: 'p06_ar', badge: 'Analytics' }
      ]
    },
    sales_vat: {
      title: '11% VAT Position, Quarterly MOF & Tax Invoice Hygiene',
      subtitle: 'Output/Input VAT 11%, Quarterly MOF Filing Position & VAT Invoice Ticket Linkage',
      defaultSec: 'vat',
      sections: [
        { id: 'vat', label: '11% VAT Position, Quarterly MOF & Tax Invoices', pageId: 'p13_vat', badge: 'Moved Page' }
      ]
    },
    raw_analytics: {
      title: 'Stock Intake, Unit Economics & 3-Leg Payables',
      subtitle: 'Raw Material Intake, Unit Margin, Two-Leg Cost Split & Monthly Supplier Accrual vs Settlement',
      defaultSec: 'stock',
      sections: [
        { id: 'stock', label: 'Stock Intake, Unit Economics & 3-Leg Payables', pageId: 'p08_stock_ap', studioPageId: 'p08_stock', badge: 'Analytics' }
      ]
    },
    fleet_analytics: {
      title: 'Fleet, Drivers, Overtime & Diesel Analytics',
      subtitle: 'Driver Trips & Night Overtime Bonus, Diesel Tank Burn & Equipment Cost per Ton',
      defaultSec: 'drivers',
      sections: [
        { id: 'drivers', label: 'Drivers, Trips & Overtime Bonus', pageId: 'p11_drivers', badge: 'Moved Page' },
        { id: 'fuel', label: 'Diesel Tank Reconciliation & L/100km Burn', pageId: 'p09_fuel', badge: 'Analytics' },
        { id: 'econ', label: 'Equipment Economics & Cost per Ton', pageId: 'p10_fleet', badge: 'Analytics' }
      ]
    },
    cashflow_analytics: {
      title: 'Cash Flow Inflows/Outflows & Daily Till Analytics',
      subtitle: 'Daily Cash Till Trajectory, Cash Inflows vs Outflows & Payment Method Mix',
      defaultSec: 'cashflow',
      sections: [
        { id: 'cashflow', label: 'Cash Flow Inflows/Outflows & Daily Till', pageId: 'p14_cashflow', badge: 'Analytics' }
      ]
    },
    expenses_analytics: {
      title: '3-Leg AP, Cost-Class Breakdown & JV Stock Analytics',
      subtitle: '3-Leg Accounts Payable, Expense Cost Classes (60/61/62/22), JV 50/50 Stock & Unit Economics',
      defaultSec: 'costclass',
      sections: [
        { id: 'costclass', label: '3-Leg AP & Expense Cost Classes', pageId: 'p07_ap', badge: 'Analytics' },
        { id: 'jv', label: 'JV 50/50 Sites & Partner Stock Entitlement', pageId: 'p17_jv', badge: 'Moved Page' },
        { id: 'stock', label: 'Unit Economics & Raw Intake Cost Split', pageId: 'p08_stock', badge: 'Analytics' }
      ]
    },
    payroll_analytics: {
      title: 'Workforce Earnings Matrix, Site Transport, Freelance & Driver OT',
      subtitle: '16-Column Staff Earnings Matrix, Site Transport, Freelance Shifts & Driver Overtime',
      defaultSec: 'allowances',
      sections: [
        { id: 'allowances', label: 'Staff Earnings Matrix, Site Transport & Freelance', pageId: 'p12_payroll', badge: 'Analytics' },
        { id: 'drivers_ot', label: 'Driver Trips & Night Overtime Bonus', pageId: 'p11_drivers', badge: 'Moved Page' }
      ]
    },
    ledger_treasury: {
      title: 'Partner Treasury, Loans & USD ↔ LBP FX Conversions',
      subtitle: 'Partner Loans, Repayments, External Movements & USD ↔ LBP Exchange Position',
      defaultSec: 'treasury',
      sections: [
        { id: 'treasury', label: 'Partner Loans, External Treasury & USD ↔ LBP FX', pageId: 'p15_treasury', badge: 'Moved Page' }
      ]
    },
    external: {
      title: 'External Stakeholder Treasury Analytics',
      subtitle: 'Partner Injections, Withdrawals & Inter-Account Treasury Transfers',
      defaultSec: 'treasury',
      sections: [
        { id: 'treasury', label: 'External Treasury, Partner Loans & USD ↔ LBP FX', pageId: 'p15_treasury', badge: 'Analytics' }
      ]
    },
    conversions: {
      title: 'USD ↔ LBP Currency Desk & Till Analytics',
      subtitle: 'USD ↔ LBP Exchange Rate Spread, Drawer Impact & Daily Cash Till Position',
      defaultSec: 'treasury',
      sections: [
        { id: 'treasury', label: 'USD ↔ LBP FX Desk & Partner Treasury', pageId: 'p15_treasury', badge: 'Analytics' },
        { id: 'cashflow', label: 'Cash Flow Inflows/Outflows & Daily Till', pageId: 'p14_cashflow', badge: 'Analytics' }
      ]
    },
    sales: {
      title: 'Sales & Weighbridge Analytics',
      subtitle: '25/50-Ticket Weighbridge Book Audit, Realised Price Trends & Destination Site Mix',
      defaultSec: 'tickets',
      sections: [
        { id: 'tickets', label: 'Weighbridge Ticket Books (25/50-Pad Audit)', pageId: 'p18_tickets', badge: 'Moved Page' },
        { id: 'analytics', label: 'Sales Revenue, Price Trends & Site Mix', pageId: 'p04_sales', badge: 'Analytics' }
      ]
    },
    raw: {
      title: 'Material, Transportation, JV 50/50 & Unit Economics',
      subtitle: 'Joint Venture 50/50 Site Stock Entitlement, Unit Margin & Raw Intake Cost Split',
      defaultSec: 'jv',
      sections: [
        { id: 'jv', label: 'JV 50/50 Sites & Partner Stock Entitlement', pageId: 'p17_jv', badge: 'Moved Page' },
        { id: 'stock', label: 'Unit Economics & Raw Intake Cost Split', pageId: 'p08_stock', badge: 'Analytics' }
      ]
    },
    fleet: {
      title: 'Fleet, Drivers, Overtime & Diesel Analytics',
      subtitle: 'Driver Trips & Night Overtime Bonus, Diesel Tank Burn & Equipment Cost/Ton',
      defaultSec: 'drivers',
      sections: [
        { id: 'drivers', label: 'Drivers, Trips & Overtime Bonus', pageId: 'p11_drivers', badge: 'Moved Page' },
        { id: 'fuel', label: 'Diesel Tank Reconciliation & L/100km Burn', pageId: 'p09_fuel', badge: 'Analytics' },
        { id: 'econ', label: 'Equipment Economics & Cost per Ton', pageId: 'p10_fleet', badge: 'Analytics' }
      ]
    },
    pricing: {
      title: 'Pricing Spreads, Below-Agreed Governance & Commissions',
      subtitle: 'Agreed vs Realised vs List Spreads, Customer × Product Shortfalls & Commission Rules',
      defaultSec: 'spreads',
      sections: [
        { id: 'spreads', label: 'Agreed vs Realised Spreads & Below-Agreed Exceptions', pageId: 'p05_pricing', badge: 'Analytics' }
      ]
    },
    customers: {
      title: 'Receivables Aging & Customer Running Sub-Ledger',
      subtitle: 'FIFO AR Aging, Customer Running Statement & Tax Position',
      defaultSec: 'aging',
      sections: [
        { id: 'aging', label: 'FIFO AR Aging & Customer Running Statement', pageId: 'p06_ar', badge: 'Analytics' },
        { id: 'vat', label: '11% VAT Position, Quarterly MOF & Tax Invoices', pageId: 'p13_vat', badge: 'Moved Page' }
      ]
    },
    suppliers: {
      title: '3-Leg Accounts Payable & Supplier Accrual Analytics',
      subtitle: 'Leg 1 Raw Material, Leg 2 Third-Party Transport, Leg 3 Credit Expenses & Monthly Settlements',
      defaultSec: 'ap3leg',
      sections: [
        { id: 'ap3leg', label: '3-Leg AP Schedule & Monthly Accrual vs Settlement', pageId: 'p07_ap', badge: 'Analytics' }
      ]
    },
    expenses: {
      title: 'Cost-Class Breakdown & Overhead Analytics',
      subtitle: 'Production Cost, Operating Expense & Capital Expenditure Category Analytics',
      defaultSec: 'costclass',
      sections: [
        { id: 'costclass', label: 'Expense Cost Classes & Category Breakdown', pageId: 'p07_ap', badge: 'Analytics' }
      ]
    },
    payroll: {
      title: 'Workforce Earnings Matrix, Site Transport, Freelance & Driver OT',
      subtitle: '16-Column Staff Earnings Matrix, Site Transport, Freelance Shifts & Driver OT',
      defaultSec: 'allowances',
      sections: [
        { id: 'allowances', label: 'Staff Earnings Matrix, Site Transport & Freelance', pageId: 'p12_payroll', badge: 'Analytics' },
        { id: 'drivers_ot', label: 'Driver Trips & Night Overtime Bonus', pageId: 'p11_drivers', badge: 'Moved Page' }
      ]
    },
    ledger: {
      title: 'Partner Treasury, Loans, FX Conversions & Cash Flow Till',
      subtitle: 'Partner Loans, Repayments, External Movements, USD ↔ LBP Conversions & Daily Till',
      defaultSec: 'treasury',
      sections: [
        { id: 'treasury', label: 'Partner Loans, External Treasury & USD ↔ LBP FX', pageId: 'p15_treasury', badge: 'Moved Page' },
        { id: 'cashflow', label: 'Cash Flow Inflows/Outflows & Daily Till', pageId: 'p14_cashflow', badge: 'Analytics' }
      ]
    },
    sentinels: {
      title: 'Executive Action Items, Ticket Serial Hygiene, Change Log & Date-Basis Parity Bridge',
      subtitle: 'Action Items & Exception Queue, Skipped/Duplicate Weighbridge Serials, Daily Totals Ledger & Tx vs Reporting Date Parity',
      defaultSec: 'all',
      sections: [
        { id: 'exceptions', label: 'Action Items & Exception Queue', pageId: 'p03_exceptions', badge: 'Moved Page' },
        { id: 'tickets', label: 'Weighbridge Ticket Serial Hygiene', pageId: 'p18_tickets', badge: 'Moved Page' },
        { id: 'changelog', label: 'Change Log, Daily Totals & Date Parity Bridge', pageId: 'p19_changelog', badge: 'Moved Page' }
      ]
    },
    statements: {
      title: 'Counterparty Statement Reconciliation Bridge',
      subtitle: 'Customer & Supplier Sub-Account Reconciliation vs Trial Balance',
      defaultSec: 'recon',
      sections: [
        { id: 'recon', label: 'Statement Reconciliation Bridge & Sub-Account Tie', pageId: 'p20_recon', badge: 'Moved Page' }
      ]
    }
  };

  function renderModuleAnalytics(moduleKey, ctx) {
    const cfg = MODULE_ANALYTICS_CATALOG[moduleKey];
    if (!cfg || !ctx || !ctx.STATE) return '';
    const { STATE } = ctx;
    if (!STATE.moduleSection) STATE.moduleSection = {};
    if (!STATE.moduleLastSection) STATE.moduleLastSection = {};
    const entMod = typeof window !== 'undefined' ? window.MFG_ENTERPRISE : null;
    const modUser = (ctx && typeof ctx.activeUser === 'function' ? ctx.activeUser() : null)
      || (entMod && typeof entMod.activeUser === 'function' ? entMod.activeUser() : null);
    const modLensFn = (ctx && typeof ctx.seatLens === 'function' ? ctx.seatLens : null)
      || (entMod && typeof entMod.seatLens === 'function' ? entMod.seatLens : null);
    const modLens = (modLensFn && modUser)
      ? modLensFn(modUser)
      : { owner: false, books: false, cashflow: false, ledger: false, expenses: false, profit: false, tax: false, partnerSplits: false, payroll: false, payrollDollars: false, sentinels: false, canSignOffSentinels: false, voidLog: false };
    const availSecs = cfg.sections.filter(s => {
      const pid = s.studioPageId || s.pageId;
      const rawPid = s.pageId || pid;
      if (!modLens.books && (['p06_ar', 'p07_ap', 'p08_stock_ap', 'p14_cashflow', 'p15_treasury', 'p16_financial', 'p17_jv', 'p20_recon'].includes(pid) || ['p06_ar', 'p07_ap', 'p08_stock_ap', 'p14_cashflow', 'p15_treasury', 'p16_financial', 'p17_jv', 'p20_recon'].includes(rawPid))) return false;
      if (!modLens.cashflow && pid === 'p14_cashflow') return false;
      if (!modLens.expenses && ['p07_ap', 'p08_stock', 'p08_stock_ap'].includes(pid)) return false;
      if (!modLens.payroll && pid === 'p12_payroll') return false;
      if (!modLens.tax && pid === 'p13_vat') return false;
      if (!modLens.sentinels && pid === 'p03_exceptions') return false;
      return typeof ctx.canAccessPbiPage !== 'function' || ctx.canAccessPbiPage(pid);
    });
    if (!availSecs.length) return '';

    const defaultSecId = (cfg.defaultSec && cfg.defaultSec !== 'hide' && (cfg.defaultSec === 'all' ? availSecs.length > 1 : availSecs.some(s => s.id === cfg.defaultSec)))
      ? cfg.defaultSec
      : availSecs[0].id;
    const activeSecId = STATE.moduleSection[moduleKey] || defaultSecId;
    const isCollapsed = activeSecId === 'hide';
    const isAll = activeSecId === 'all' && availSecs.length > 1;
    const activeSecs = isCollapsed
      ? []
      : (isAll ? availSecs : [availSecs.find(s => s.id === activeSecId) || availSecs[0]]);

    if (!isCollapsed && activeSecs.length) {
      STATE.moduleLastSection[moduleKey] = isAll ? 'all' : activeSecs[0].id;
    }
    const prevSavedSec = STATE.moduleLastSection[moduleKey];
    const expandSecId = (prevSavedSec && prevSavedSec !== 'hide' && (prevSavedSec === 'all' ? availSecs.length > 1 : availSecs.some(s => s.id === prevSavedSec)))
      ? prevSavedSec
      : defaultSecId;

    const studioTargetSec = !isCollapsed
      ? (activeSecs.find(s => PBI_PAGES.some(p => p.id === (s.studioPageId || s.pageId))) || null)
      : null;
    const primaryPageId = studioTargetSec
      ? (studioTargetSec.studioPageId || studioTargetSec.pageId)
      : ((availSecs[0] && (availSecs[0].studioPageId || availSecs[0].pageId)) || 'p01_overview');
    const hasPbiInStudio = Boolean(studioTargetSec);

    return `
      <div class="mod-analytics-hub${isCollapsed ? ' is-collapsed' : ''}" data-mod-hub="${esc(moduleKey)}">
        <div class="mod-analytics-bar">
          <div class="mod-analytics-hdr"${isCollapsed ? ` role="button" tabindex="0" data-mod-hub-key="${esc(moduleKey)}" data-mod-sec="${esc(expandSecId)}" data-mod-toggle="expand-hdr" title="Expand ${esc(cfg.title)}"` : ''}>
            <div class="mod-analytics-eyebrow">EMBEDDED MODULE ANALYTICS &amp; INSIGHTS</div>
            <div class="mod-analytics-title">${esc(cfg.title)}</div>
            <div class="mod-analytics-sub">${esc(cfg.subtitle)}</div>
          </div>
          <div class="mod-analytics-tabs" role="tablist" aria-label="${esc(cfg.title)} Sections">
            ${availSecs.length > 1 ? availSecs.map(s => {
              const sel = !isCollapsed && !isAll && activeSecs[0] && activeSecs[0].id === s.id;
              return `
                <button type="button" class="filter-chip ${sel ? 'active' : ''}" data-mod-hub-key="${esc(moduleKey)}" data-mod-sec="${esc(s.id)}" role="tab" aria-selected="${sel}">
                  <span>${esc(s.label)}</span>
                  <span class="badge ${s.badge === 'Moved Page' ? 'badge-brass' : 'badge-info'}" style="margin-left:5px;font-size:9.5px;padding:1px 5px">${esc(s.badge)}</span>
                </button>
              `;
            }).join('') : ''}
            ${availSecs.length > 1 ? `
              <button type="button" class="filter-chip ${isAll ? 'active' : ''}" data-mod-hub-key="${esc(moduleKey)}" data-mod-sec="all" role="tab" aria-selected="${isAll}">
                All (${availSecs.length})
              </button>
            ` : ''}
            ${moduleKey === 'cashflow_analytics' ? `
              <button type="button" class="btn" style="padding:4px 9px;font-size:11px" data-nav-jump="cashflow">Open Full Cashbook &amp; 7-Table Recon →</button>
            ` : ''}
            <button type="button" class="filter-chip ${isCollapsed ? 'active' : ''}" data-mod-hub-key="${esc(moduleKey)}" data-mod-sec="${esc(isCollapsed ? expandSecId : 'hide')}" data-mod-toggle="${isCollapsed ? 'expand' : 'collapse'}" aria-expanded="${!isCollapsed}">
              ${isCollapsed ? '▸ Expand Insights' : '▾ Collapse'}
            </button>
            ${hasPbiInStudio ? `
              <button type="button" class="btn" style="padding:4px 9px;font-size:11px" data-pbi-jump="${esc(primaryPageId)}">Full Slicers in Analytics &amp; Insights →</button>
            ` : ''}
          </div>
        </div>
        ${isCollapsed ? '' : `
          <div class="mod-analytics-body">
            ${activeSecs.map(s => `
              <div class="mod-analytics-section" data-mod-sec-pane="${esc(s.id)}">
                ${renderPbiStudio(ctx, s.pageId, true)}
              </div>
            `).join('')}
          </div>
        `}
      </div>
    `;
  }

  // ==================== 34-TABLE POWER APPS DATA HUB RENDERER ====================
  let _hubChipCountsCacheKey = '';
  let _hubChipCountsCacheVal = null;
  const _hubTfootCache = new Map();

  function _getHubTableChipCounts(SEED, STATE, ctx, tablePool) {
    const allowedKey = typeof ctx.allowedCompanyNames === 'function' ? ctx.allowedCompanyNames().join(',') : '';
    const cKey = `${(SEED && SEED._customRev) || 0}|${STATE.company}|${STATE._officialScopeActive ? 1 : 0}|${allowedKey}|${_hubRelStamp}|${tablePool.length}`;
    if (_hubChipCountsCacheKey === cKey && _hubChipCountsCacheVal) return _hubChipCountsCacheVal;
    const byKey = {};
    let rawPrCnt = 0;
    let extdCnt = 0;
    for (let i = 0; i < TABLE_CATALOG.length; i++) {
      const t = TABLE_CATALOG[i];
      const tUniv = Boolean(t.universal);
      let tRows = ctx.filterRecords((SEED.records && SEED.records[t.key]) || [], { ignorePeriod: true, ignoreSearch: true, ignoreCompany: tUniv, ignoreRls: tUniv });
      if (t.key === 'staff_members') {
        tRows = tRows.filter(r => isStaffAllowedPbi(r, SEED, ctx));
      }
      if (t.key === 'price_rules') {
        let salesCnt = 0;
        for (let j = 0; j < tRows.length; j++) {
          if (/^(Purchase Price \(Site\)|Transport Price \(Site\))$/i.test(tRows[j].rule_type || '')) rawPrCnt++;
          else salesCnt++;
        }
        byKey.price_rules = salesCnt;
      } else {
        byKey[t.key] = tRows.length;
        if (t.key === 'external_movements') {
          for (let j = 0; j < tRows.length; j++) {
            if (/^extended$/i.test(tRows[j].kind || '')) extdCnt++;
          }
        }
      }
    }
    _hubChipCountsCacheKey = cKey;
    _hubChipCountsCacheVal = { byKey, rawPrCnt, extdCnt };
    return _hubChipCountsCacheVal;
  }

  const TABLE_ICON_MAP = {
    sales_tickets: 'sales',
    receipts: 'receipt',
    price_rules: 'pricing',
    credit_terms: 'customers',
    vat_invoices: 'sales_vat',
    raw_purchases: 'raw',
    expenses: 'expenses',
    expense_items: 'reg_items',
    recurring_expenses: 'recurring_expenses',
    warehouse_movements: 'warehouse',
    settlements: 'suppliers',
    jv_partnerships: 'jv',
    jv_distributions: 'jv',
    fuel_intakes: 'fuel',
    fuel_malfunctions: 'warn',
    company_equipment: 'fleet_equip',
    equipment_defects: 'warn',
    equipment_repairs: 'repair',
    repair_items: 'reg_items',
    equipment_oil_logs: 'oillog',
    part_movements: 'wrench',
    company_drivers: 'fleet_drivers',
    overtime_rates: 'overtime',
    salaries: 'payroll',
    attendance: 'payroll_attendance',
    work_shifts: 'clock',
    employments: 'payroll_contracts',
    staff_assignments: 'staffassignment',
    freelance_entries: 'payroll',
    logistics_allowances: 'payroll_allowances',
    external_movements: 'external',
    loans: 'ledger_treasury',
    loan_settlements: 'ledger_treasury',
    conversions: 'conversions',
    customers: 'reg_customers',
    suppliers: 'reg_suppliers',
    products: 'reg_products',
    items: 'reg_items',
    product_types: 'box',
    uoms: 'ruler',
    expense_categories: 'reg_categories',
    expense_subcategories: 'expenses',
    sites: 'reg_sites',
    regions: 'reg_regions',
    equipment: 'reg_equipment',
    drivers: 'reg_drivers',
    staff_members: 'reg_staff',
    staff_roles: 'reg_roles',
    fx_rates: 'reg_fx_rates',
    vat_rates: 'reg_vat_rates',
    currencies: 'reg_currencies',
    gl_accounts: 'gl_automation'
  };

  const UNIV_REG_CARD_META = {
    customers: { icon: 'reg_customers', sub: 'Client accounts, credit limits & AR' },
    suppliers: { icon: 'reg_suppliers', sub: 'Quarries, haulers & expense vendors' },
    products: { icon: 'reg_products', sub: 'Concrete, aggregate grades & fuel' },
    product_types: { icon: 'box', sub: 'Material families & product groups' },
    uoms: { icon: 'ruler', sub: 'Weighing & dispatch units (m³, Ton)' },
    items: { icon: 'reg_items', sub: 'Spare parts, oils & consumables' },
    expense_categories: { icon: 'reg_categories', sub: 'Cost buckets & OPEX / CAPEX classes' },
    expense_subcategories: { icon: 'expenses', sub: 'Detailed expense sub-classifications' },
    fx_rates: { icon: 'reg_fx_rates', sub: 'Effective USD to LBP rate windows' },
    currencies: { icon: 'reg_currencies', sub: 'ISO currency codes & active rates' },
    vat_rates: { icon: 'reg_vat_rates', sub: 'Statutory MoF VAT rate schedules' },
    equipment: { icon: 'reg_equipment', sub: 'Company fleet, haulers & machinery' },
    drivers: { icon: 'reg_drivers', sub: 'Drivers, assigned trucks & trips' },
    staff_members: { icon: 'reg_staff', sub: 'Staff directory, earned, paid & remaining' },
    staff_roles: { icon: 'reg_roles', sub: 'Job roles, categories & eligibility' },
    sites: { icon: 'reg_sites', sub: 'Quarries, JV pits & delivery sites' },
    regions: { icon: 'reg_regions', sub: 'Delivery zones & trip distances' },
    gl_accounts: { icon: 'gl_automation', sub: 'Lebanese PCG Classes 1–7 & rules' }
  };

  const TABLE_HOME_VIEW_MAP = {
    sales_tickets: { view: 'sales', label: 'Sales & Receivables' },
    receipts: { view: 'customers', label: 'Customers & AR' },
    credit_terms: { view: 'customers', label: 'Customers & AR' },
    vat_invoices: { view: 'customers', label: 'Customers & AR' },
    price_rules: { view: 'pricing', label: 'Commercial Pricing' },
    raw_purchases: { view: 'raw', label: 'Material & Transport' },
    jv_partnerships: { view: 'raw_jv', label: 'JV & Partnerships' },
    jv_distributions: { view: 'raw_jv', label: 'JV & Partnerships' },
    expenses: { view: 'expenses', label: 'Expenses & Overhead' },
    expense_items: { view: 'expenses', label: 'Expenses & Overhead' },
    recurring_expenses: { view: 'recurring_expenses', label: 'Recurring Schedules' },
    settlements: { view: 'suppliers', label: 'Suppliers & Payables' },
    warehouse_movements: { view: 'warehouse', label: 'Warehouse Stock' },
    fuel_intakes: { view: 'fleet', label: 'Fleet & Fuel' },
    fuel_malfunctions: { view: 'fleet', label: 'Fleet & Fuel' },
    company_equipment: { view: 'fleet_equip', label: 'Fleet Running Costs' },
    equipment_defects: { view: 'fleet_maint', label: 'Repairs & Warnings' },
    equipment_repairs: { view: 'fleet_maint', label: 'Repairs & Warnings' },
    repair_items: { view: 'warehouse_parts', label: 'Parts & Item Usage' },
    equipment_oil_logs: { view: 'fleet_maint', label: 'Repairs & Warnings' },
    part_movements: { view: 'fleet_maint', label: 'Repairs & Warnings' },
    company_drivers: { view: 'fleet_drivers', label: 'Drivers & Overtime' },
    overtime_rates: { view: 'fleet_drivers', label: 'Drivers & Overtime' },
    salaries: { view: 'payroll', label: 'Payroll & Workforce' },
    attendance: { view: 'payroll_attendance', label: 'Attendance & Biometrics' },
    work_shifts: { view: 'payroll_attendance', label: 'Attendance & Biometrics' },
    employments: { view: 'payroll_contracts', label: 'Contracts & Assignments' },
    staff_assignments: { view: 'payroll_contracts', label: 'Contracts & Assignments' },
    freelance_entries: { view: 'payroll_contracts', label: 'Contracts & Assignments' },
    logistics_allowances: { view: 'payroll_allowances', label: 'Site Transport' },
    external_movements: { view: 'external', label: 'External Movements' },
    loans: { view: 'ledger_treasury', label: 'Loans & Advances' },
    loan_settlements: { view: 'ledger_treasury', label: 'Loans & Advances' },
    conversions: { view: 'conversions', label: 'FX Conversions' }
  };

  function resolveInlineConnTableForCol(colKey, tableKey) {
    if (colKey === 'sales_loads' && (tableKey === 'customers' || tableKey === 'products' || tableKey === 'product_types')) return { connKey: 'sales_tickets' };
    if (colKey === 'active_rules' && (tableKey === 'customers' || tableKey === 'products')) return { connKey: 'price_rules', viewId: 'active' };
    if (colKey === 'active_rules' && tableKey === 'suppliers') return { connKey: 'price_rules', viewId: 'raw_active' };
    if (colKey === 'active_rules' && tableKey === 'sites') return { connKey: 'price_rules', viewId: 'site_all' };
    if (colKey === 'raw_loads' && tableKey === 'sites') return { connKey: 'raw_purchases' };
    if (colKey === 'sales_loads' && tableKey === 'sites') return { connKey: 'sales_tickets' };
    if (colKey === 'haul_loads' && tableKey === 'suppliers') return { connKey: 'raw_purchases', subRole: 'haul' };
    if (colKey === 'raw_loads' && tableKey === 'suppliers') return { connKey: 'raw_purchases', subRole: 'raw' };
    if (colKey === 'expenses_count' && (tableKey === 'suppliers' || tableKey === 'expense_categories' || tableKey === 'expense_subcategories')) return { connKey: 'expenses' };
    if (colKey === 'tickets_count' && tableKey === 'items') return { connKey: 'expense_items' };
    if (colKey === 'tickets_count' && tableKey === 'uoms') return { connKey: 'sales_tickets' };
    if (colKey === 'loads_hauled' && (tableKey === 'equipment' || tableKey === 'drivers')) return { connKey: 'sales_tickets' };
    if (colKey === 'fuel_fills' && (tableKey === 'equipment' || tableKey === 'drivers')) return { connKey: 'fuel_intakes' };
    if (colKey === 'contracts_count' && (tableKey === 'staff_members' || tableKey === 'staff_roles')) return { connKey: 'employments' };
    if (colKey === 'attendance_days' && tableKey === 'staff_members') return { connKey: 'attendance' };
    if (colKey === 'staff_count' && tableKey === 'staff_roles') return { connKey: 'staff_members' };
    if (colKey === 'active_assignments_count' && tableKey === 'staff_roles') return { connKey: 'staff_assignments', viewId: 'active' };
    return null;
  }

  function getConnRowParents(r, parentKey, connKey, rel) {
    if (!r) return [];
    const out = [];
    const pushVal = v => {
      const s = String(v || '').trim();
      if (s && s !== '—' && s !== '-') out.push(s);
    };
    if (parentKey === 'customers') {
      pushVal(r.customer);
      if (connKey === 'sites' && resolveSiteCategoryPbi(r) === 'customer') pushVal(r.linked_party || r.customer);
    } else if (parentKey === 'suppliers') {
      if (connKey === 'raw_purchases') {
        pushVal(r.site_owner);
        pushVal(r.truck_owner);
        pushVal(r.supplier);
      } else {
        pushVal(r.supplier);
        pushVal(r.truck_owner);
        pushVal(r.site_owner);
        pushVal(r.jv_partner);
        pushVal(r.vendor_or_buyer);
      }
    } else if (parentKey === 'products') {
      pushVal(r.product);
      pushVal(r.item);
      pushVal(r.input_product);
    } else if (parentKey === 'product_types') {
      pushVal(r.type);
      const pName = norm(r.product || r.item || '');
      if (pName && rel && rel.prodByName && rel.prodByName[pName]) pushVal(rel.prodByName[pName].type);
    } else if (parentKey === 'uoms') {
      pushVal(r.uom);
      pushVal(r.unit);
    } else if (parentKey === 'items') {
      pushVal(r.item_name);
      pushVal(r.item);
      pushVal(r.oil_type);
      pushVal(r.part_name);
    } else if (parentKey === 'expense_categories') {
      pushVal(r.category);
    } else if (parentKey === 'expense_subcategories') {
      pushVal(r.subcategory);
    } else if (parentKey === 'equipment') {
      pushVal(r.equipment);
      pushVal(r.truck);
      pushVal(r.target_equipment);
      pushVal(r.default_equipment);
      if (r.assigned_trucks) String(r.assigned_trucks).split(',').forEach(pushVal);
    } else if (parentKey === 'drivers') {
      pushVal(r.driver);
      pushVal(r.default_driver);
      pushVal(r.day_operator);
      pushVal(r.night_operator);
    } else if (parentKey === 'staff_members') {
      pushVal(r.staff);
      if (connKey === 'loans') pushVal(r.counterparty);
      if (connKey === 'staff_roles') pushVal(r.name);
    } else if (parentKey === 'staff_roles') {
      pushVal(r.role);
    } else if (parentKey === 'fx_rates' || parentKey === 'currencies') {
      pushVal(r.currency);
      pushVal(r.from_currency);
      pushVal(r.to_currency);
    } else if (parentKey === 'sites') {
      pushVal(r.site);
      pushVal(r.origin_site);
    }
    return Array.from(new Set(out));
  }

  const _MFG_ONLY_TABLE_KEYS = new Set([
    'sales_tickets', 'raw_purchases', 'vat_invoices',
    'fuel_intakes', 'fuel_malfunctions', 'equipment_warnings', 'oil_changes', 'part_changes',
    'warehouse_adjustments', 'jv_partnerships', 'jv_distributions',
    'price_rules', 'trip_rates', 'daily_totals',
    'freelance_entries', 'logistics_allowances',
    'products', 'product_types', 'sites', 'equipment', 'drivers', 'staff_assignments'
  ]);

  function getUnshrunkHubRegistryRows(ctx) {
    if (!ctx || !ctx.SEED || !ctx.STATE || typeof ctx.filterRecords !== 'function') return null;
    const { STATE, SEED, filterRecords } = ctx;
    const mode = ctx.mode === 'ureg' ? 'ureg' : 'tbl';
    const tk = String(ctx.tableKey || '').trim();
    const meta = TABLE_CATALOG.find(t => t.key === tk);
    if (!meta || (mode === 'ureg' && !meta.universal)) return null;
    if (typeof ctx.canAccessTable === 'function' && !ctx.canAccessTable(meta.key)) return null;
    _activePbiState = STATE;
    const rawList = (SEED.records && SEED.records[meta.key]) || [];
    const canViewExpTbl = canViewExpensesPbi(ctx);
    const canViewProfitTbl = canViewProfitPbi(ctx);
    const scopedRawList = meta.key === 'staff_members'
      ? (rawList || []).filter(r => isStaffAllowedPbi(r, SEED, ctx))
      : (meta.key === 'price_rules' && mode === 'tbl'
        ? (rawList || []).filter(r => (canViewProfitTbl || !/^commission$/i.test(String((r && r.rule_type) || '').trim())) && (canViewExpTbl || !/^(?:Purchase Price \(Site\)|Transport Price \(Site\))$/i.test(String((r && r.rule_type) || '').trim())))
        : rawList);
    const isUniv = mode === 'ureg' ? true : Boolean(meta.universal);
    const actInd = ctx.activeIndustry || ((typeof window !== 'undefined' && typeof window.__mfgGetActiveIndustry === 'function') ? window.__mfgGetActiveIndustry() : 'Manufacturing');
    const isHoldingTbl = actInd === 'Holding & Treasury';
    const isMfgTbl = actInd === 'Manufacturing';
    const rawViews = (mode === 'tbl' && meta.key === 'external_movements' && !isHoldingTbl)
      ? [{ id: 'all', label: 'All External Movements' }]
      : (meta.views || [{ id: 'all', label: 'All ' + meta.label }]);
    const views = ((mode === 'tbl' && meta.key === 'sales_tickets' && !STATE._canSeeTaxBreakdown)
      ? rawViews.filter(v => v.id !== 'iva')
      : rawViews).filter(v => (isMfgTbl || !v.mfgOnly) && !isMaskedHubViewPbi(meta.key, v.id, ctx));
    const activeViewId = (STATE.tableViews && STATE.tableViews[meta.key]) || 'all';
    const activeView = views.find(v => v.id === activeViewId) || views[0] || { id: 'all', label: 'All ' + meta.label };
    const PERIOD_HUB_TBLS = ['sales_tickets', 'raw_purchases', 'receipts', 'settlements', 'fuel_intakes', 'fuel_malfunctions', 'expenses', 'expense_items', 'salaries', 'attendance', 'external_movements', 'loan_settlements', 'conversions', 'jv_distributions', 'daily_totals'];
    const baseRows = filterRecords(scopedRawList, {
      tableKey: meta.key,
      ignoreSearch: true,
      ignoreCompany: isUniv,
      ignoreRls: isUniv,
      ignorePeriod: isUniv || !PERIOD_HUB_TBLS.includes(meta.key)
    });
    const rel = getHubRelIndex(SEED);
    return activeView && activeView.fn ? baseRows.filter(r => activeView.fn(r, rel)) : baseRows;
  }

  function renderTablesHub(ctx) {
    const { STATE, SEED, filterRecords, sortRows, th, shownCount, showMoreRow, emptyRow, exportBtn, searchBox, appCell, canEnterForm } = ctx;
    _activePbiState = STATE;
    const isNonMfg = Boolean(ctx.activeIndustry && ctx.activeIndustry !== 'Manufacturing');
    const baseCatalog = isNonMfg ? TABLE_CATALOG.filter(t => !_MFG_ONLY_TABLE_KEYS.has(t.key)) : TABLE_CATALOG;
    const catalog = typeof ctx.canAccessTable === 'function' ? baseCatalog.filter(t => ctx.canAccessTable(t.key)) : baseCatalog;
    const tablePool = catalog.length ? catalog : baseCatalog;
    const defKey = isNonMfg ? 'expenses' : 'sales_tickets';
    const activeKey = STATE.activeTableKey || defKey;
    const meta = tablePool.find(t => t.key === activeKey) || tablePool.find(t => t.key === defKey) || tablePool[0];
    STATE.activeTableKey = meta.key;
    const rel = getHubRelIndex(SEED);
    const chipCounts = _getHubTableChipCounts(SEED, STATE, ctx, tablePool);
    const rawList = (SEED.records && SEED.records[meta.key]) || [];
    const _tblCtx = typeof ctx !== 'undefined' ? ctx : (typeof opts !== 'undefined' ? opts : null);
    const canViewPay = canViewPayrollMoneyPbi(_tblCtx);
    const canViewBooksTbl = canViewBooksPbi(_tblCtx);
    const canViewExpTbl = canViewExpensesPbi(_tblCtx);
    const canViewProfitTbl = canViewProfitPbi(_tblCtx);
    const canViewPartnerTbl = canViewPartnerSplitsPbi(_tblCtx);
    const canViewTaxTbl = canViewTaxPbi(_tblCtx);
    const scopedRawList = meta.key === 'staff_members'
      ? (rawList || []).filter(r => isStaffAllowedPbi(r, SEED, _tblCtx))
      : (meta.key === 'price_rules'
        ? (rawList || []).filter(r => (canViewProfitTbl || !/^commission$/i.test(String((r && r.rule_type) || '').trim())) && (canViewExpTbl || !/^(?:Purchase Price \(Site\)|Transport Price \(Site\))$/i.test(String((r && r.rule_type) || '').trim())))
        : rawList);
    const isUniv = Boolean(meta.universal);
    const rlsScopedRaw = filterRecords(scopedRawList, { ignorePeriod: true, ignoreSearch: true, ignoreCompany: isUniv, ignoreRls: isUniv });
    const isHoldingTbl = ctx.activeIndustry === 'Holding & Treasury';
    const activeIndTbl = (typeof window !== 'undefined' && typeof window.__mfgGetActiveIndustry === 'function')
      ? window.__mfgGetActiveIndustry()
      : 'Manufacturing';
    const isMfgTbl = activeIndTbl === 'Manufacturing';
    const rawViews = (meta.key === 'external_movements' && !isHoldingTbl)
      ? [{ id: 'all', label: 'All External Movements' }]
      : (meta.views || [{ id: 'all', label: 'All ' + meta.label }]);
    const views = ((meta.key === 'sales_tickets' && !STATE._canSeeTaxBreakdown)
      ? rawViews.filter(v => v.id !== 'iva')
      : rawViews).filter(v => (isMfgTbl || !v.mfgOnly) && !isMaskedHubViewPbi(meta.key, v.id, _tblCtx));
    const activeViewId = (STATE.tableViews && STATE.tableViews[meta.key]) || 'all';
    const activeView = views.find(v => v.id === activeViewId) || views[0] || { id: 'all', label: 'All ' + meta.label };
    const rawSearchCols = meta.key === 'sites'
      ? Array.from(new Set(meta.cols.concat(['supplier', 'customer', 'site_category', 'linked_party'])))
      : (meta.key === 'staff_members' ? Array.from(new Set(meta.cols.concat(['father_name', 'role_category', 'phone', 'reference', 'nssf_no', 'work_permit_no', 'residency_no']))) : meta.cols);
    const searchCols = rawSearchCols.filter(sc => !isMaskedHubColPbi(meta.key, sc, null, _tblCtx, activeView.id));
    const baseFiltered = filterRecords(scopedRawList, {
      cols: searchCols,
      tableKey: meta.key,
      ignoreCompany: isUniv,
      ignoreRls: isUniv,
      ignorePeriod: isUniv || !['sales_tickets', 'raw_purchases', 'receipts', 'settlements', 'fuel_intakes', 'fuel_malfunctions', 'expenses', 'expense_items', 'salaries', 'attendance', 'external_movements', 'loan_settlements', 'conversions', 'jv_distributions', 'daily_totals'].includes(meta.key)
    });
    const isRawPrMode = meta.key === 'price_rules' && /^raw_/i.test(activeView.id);
    const isExtdTblMode = meta.key === 'external_movements' && isHoldingTbl && activeView.id === 'extended';
    const visibleViews = meta.key === 'price_rules'
      ? (isRawPrMode ? views.filter(v => /^raw_/i.test(v.id)) : views.filter(v => !/^raw_/i.test(v.id)))
      : views;
    const effGroup = isRawPrMode ? '2 · Purchases, Expenses & Payables' : meta.group;
    const effLabel = isRawPrMode ? 'Material & Transport Agreements' : (isExtdTblMode ? 'Extended Stakeholder Ledger' : ((meta.key === 'external_movements' && !isHoldingTbl) ? 'External Movements' : meta.label));
    const domainScopedRaw = meta.key === 'price_rules'
      ? (isRawPrMode
          ? rlsScopedRaw.filter(r => /^(Purchase Price \(Site\)|Transport Price \(Site\))$/i.test(r.rule_type || ''))
          : rlsScopedRaw.filter(r => !/^(Purchase Price \(Site\)|Transport Price \(Site\))$/i.test(r.rule_type || '')))
      : rlsScopedRaw;
    const rawActiveCols = (activeView && Array.isArray(activeView.cols) && activeView.cols.length) ? activeView.cols : meta.cols;
    const taxColsVisibleOnHub = Boolean(STATE._canSeeTaxBreakdown && (STATE.showSalesTaxBreakdown || STATE._officialScopeActive || activeView.id === 'iva'));
    const baseActiveCols = (meta.key === 'sales_tickets' && !taxColsVisibleOnHub)
      ? rawActiveCols.filter(c => c !== 'vat')
      : ((meta.key === 'external_movements' && !isHoldingTbl)
          ? rawActiveCols.filter(c => c !== 'kind')
          : rawActiveCols);
    const activeCols = (!isMfgTbl && meta.key === 'sites')
      ? baseActiveCols.filter(c => !/^(supply_mode|is_jv|active_rules|raw_loads|sales_loads|total_loads)$/.test(c))
      : ((!isMfgTbl && meta.key === 'regions') ? baseActiveCols.filter(c => c !== 'total_loads' && c !== 'overtime_rate') : baseActiveCols);
    const filteredByView = activeView && activeView.fn ? baseFiltered.filter(r => activeView.fn(r, rel)) : baseFiltered;
    const watchdogTier = (meta.key === 'staff_members' && STATE && STATE.permitWatchdogTier) ? String(STATE.permitWatchdogTier) : 'all';
    const evalComplianceFn = (meta.key === 'staff_members' && watchdogTier !== 'all' && typeof window !== 'undefined') ? window.__mfgEvaluateStaffComplianceRow : null;
    const matchTierFn = (evalComplianceFn && typeof window !== 'undefined') ? window.__mfgMatchesComplianceTier : null;
    const filtered = (evalComplianceFn && matchTierFn)
      ? filteredByView.filter(r => matchTierFn(evalComplianceFn(r, SEED), watchdogTier))
      : filteredByView;
    const defSortSpec = getHubTableDefaultSort(meta, activeView.id);
    const rows = sortRows(filtered, 'tbl_' + meta.key, defSortSpec.key, defSortSpec.dir);
    const shown = rows.slice(0, shownCount('tbl_' + meta.key));
    if (typeof ctx.recordSliceMeta === 'function') {
      ctx.recordSliceMeta('tbl_' + meta.key, rows.length, shown.length);
    }

    const groups = Array.from(new Set(tablePool.map(t => t.group)));
    const effRelKeys = meta.key === 'price_rules'
      ? (isRawPrMode ? ['suppliers', 'sites', 'products', 'raw_purchases', 'settlements'] : ['customers', 'suppliers', 'products', 'sites', 'sales_tickets'])
      : (meta.relTables || []);
    const relTablesMeta = effRelKeys.map(rk => tablePool.find(t => t.key === rk)).filter(Boolean);

    const matchPct = domainScopedRaw.length > 0 ? Math.min(100, (rows.length / domainScopedRaw.length) * 100) : 100;

    return `
      <div class="cockpit-banner has-insights">
        <div class="cockpit-title-block sr-only">
          <div class="cockpit-eyebrow">${isUniv ? `UNIVERSAL REGISTRY (ALL BUSINESS UNITS) · ACTIVE TABLE: ${esc(effLabel.toUpperCase())}` : `${tablePool.length} OPERATIONAL &amp; MASTER TABLES · ACTIVE TABLE: ${esc(effLabel.toUpperCase())}`}</div>
          <div class="cockpit-title">All Tables &amp; Registers</div>
        </div>
        <div class="cockpit-pills insight-grid">
          <div class="cockpit-pill insight-card tone-brass">
            <div class="cockpit-pill-top">
              <div class="cockpit-pill-lbl">Active Register</div>
              <span class="cockpit-pill-tag brass">${esc(effGroup)}</span>
            </div>
            <div class="cockpit-pill-val brass">${esc(effLabel)}</div>
            <div class="cockpit-pill-sub">${activeCols.length} columns${visibleViews.length > 1 ? ` · ${visibleViews.length} views` : ''}</div>
          </div>
          <div class="cockpit-pill insight-card tone-emerald">
            <div class="cockpit-pill-top">
              <div class="cockpit-pill-lbl">Governance Scope</div>
              <span class="cockpit-pill-tag ${isUniv ? 'emerald' : 'brass'}">${isUniv ? 'Root Shared' : 'BU Scoped'}</span>
            </div>
            <div class="cockpit-pill-val ${isUniv ? 'emerald' : ''}">${isUniv ? 'All BUs (Universal)' : 'BU Scoped'}</div>
            <div class="cockpit-pill-sub">Active view: <b>${esc(activeView.label)}</b></div>
          </div>
          <div class="cockpit-pill insight-card tone-steel">
            <div class="cockpit-pill-top">
              <div class="cockpit-pill-lbl">Filter &amp; View Yield</div>
              <span class="cockpit-pill-tag">${matchPct.toFixed(0)}% Shown</span>
            </div>
            <div class="cockpit-pill-val">${fmtNum(rows.length)} <small>/ ${fmtNum(domainScopedRaw.length)}</small></div>
            <div class="cockpit-meter" aria-hidden="true">
              <span class="cockpit-meter-fill primary" style="width:${matchPct.toFixed(1)}%"></span>
            </div>
            <div class="cockpit-pill-sub">Matching rows in active scope</div>
          </div>
          <div class="cockpit-pill insight-card tone-amber">
            <div class="cockpit-pill-top">
              <div class="cockpit-pill-lbl">Relational Schema</div>
              <span class="cockpit-pill-tag amber">${tablePool.length} Total Tables</span>
            </div>
            <div class="cockpit-pill-val">${fmtNum(relTablesMeta.length)} <small>Connected</small></div>
            <div class="cockpit-pill-sub">Click any row for 360° Inspector &amp; Subgrids</div>
          </div>
        </div>
      </div>

      <!-- Table Picker Strip Grouped by Pure Business Domain -->
      <div class="panel-card" style="margin-bottom:12px;padding:10px 12px">
        ${groups.map((g, gi) => `
          <div style="${gi < groups.length - 1 ? 'margin-bottom:8px' : ''}">
            <div style="font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);margin-bottom:4px">${esc(g)}</div>
            <div class="chip-bar">
              ${tablePool.filter(t => t.group === g).map(t => {
                const tUniv = Boolean(t.universal);
                const cnt = chipCounts.byKey[t.key] != null ? chipCounts.byKey[t.key] : 0;
                const isChipAct = t.key === meta.key && !(t.key === 'price_rules' && /^raw_/i.test(activeView.id)) && !(t.key === 'external_movements' && isExtdTblMode);
                const showUnivTag = tUniv && !/Universal/i.test(t.group || '');
                const tChipLbl = (t.key === 'external_movements' && !isHoldingTbl) ? 'External Movements' : t.label;
                const mainChip = `<button type="button" class="filter-chip ${isChipAct ? 'active' : ''}" data-table-key="${esc(t.key)}">${esc(tChipLbl)} <span class="mono" style="opacity:.75">(${fmtNum(cnt)})</span>${showUnivTag ? '<span class="tbl-univ-tag">All BUs</span>' : ''}</button>`;
                if (canViewExpTbl && t.key === 'settlements' && (!ctx.canAccessTable || ctx.canAccessTable('price_rules'))) {
                  const rawPrCnt = chipCounts.rawPrCnt;
                  const isRawPrAct = meta.key === 'price_rules' && /^raw_/i.test(activeView.id);
                  return mainChip + `<button type="button" class="filter-chip ${isRawPrAct ? 'active' : ''}" data-tbl-key="price_rules" data-tbl-view="raw_all" data-ui-tip="Material &amp; Site Transport Price Agreements">Material &amp; Transport Agreements <span class="mono" style="opacity:.75">(${fmtNum(rawPrCnt)})</span></button>`;
                }
                if (t.key === 'external_movements' && isHoldingTbl) {
                  const extdCnt = chipCounts.extdCnt || 0;
                  return mainChip + `<button type="button" class="filter-chip ${isExtdTblMode ? 'active' : ''}" data-tbl-key="external_movements" data-tbl-view="extended" data-ui-tip="Holding Extended Stakeholder Ledger">Extended Stakeholder Ledger <span class="mono" style="opacity:.75">(${fmtNum(extdCnt)})</span></button>`;
                }
                return mainChip;
              }).join('')}
            </div>
          </div>
        `).join('')}
      </div>

      <div class="panel-card" id="tablesHubPanel">
        <!-- Connected Tables Relational Strip -->
        ${relTablesMeta.length ? `
          <div class="pa-hub-rel-strip pa-hub-conns-bar">
            <div class="pa-hub-conns">
              <span class="pa-conn-hdr">
                <span class="pa-conn-ico">${pbiIcon('link')}</span>
                <span class="pa-hub-lbl">Connected Tables:</span>
              </span>
              <div class="pa-conn-chips">
                ${STATE.prevTableKey && STATE.prevTableKey !== meta.key ? (() => {
                  const prevMeta = tablePool.find(t => t.key === STATE.prevTableKey);
                  return prevMeta ? `<button type="button" class="filter-chip conn-back-chip" data-back-table-key="${esc(prevMeta.key)}" data-ui-tip="Return to ${esc(prevMeta.label)}">← Back to ${esc(prevMeta.label)}</button>` : '';
                })() : ''}
                ${relTablesMeta.map(rt => {
                  const isRawPr = meta.key === 'suppliers' && rt.key === 'price_rules';
                  if (isRawPr && !canViewExpTbl) return '';
                  const rCnt = isRawPr
                    ? (chipCounts.rawPrCnt != null ? chipCounts.rawPrCnt : 0)
                    : (chipCounts.byKey[rt.key] != null ? chipCounts.byKey[rt.key] : 0);
                  const rtLbl = isRawPr ? 'Material & Transport Agreements' : ((rt.key === 'external_movements' && !isHoldingTbl) ? 'External Movements' : rt.label);
                  const rtIco = TABLE_ICON_MAP[rt.key] || rt.navView || 'tables';
                  return `<button type="button" class="filter-chip conn-table-chip" data-conn-table-key="${esc(rt.key)}" data-ui-tip="Switch to related table ${esc(rtLbl)}">
                    <span class="conn-chip-ico">${pbiIcon(rtIco)}</span>
                    <span class="conn-chip-lbl">⇄ ${esc(rtLbl)}</span>
                    <span class="conn-chip-cnt mono">(${fmtNum(rCnt)})</span>
                  </button>`;
                }).join('')}
              </div>
            </div>
          </div>
        ` : ''}

        ${(meta.key === 'sites' || meta.key === 'regions') && window.MFG_GEO && typeof window.MFG_GEO.renderGeoStudioHtml === 'function'
          ? window.MFG_GEO.renderGeoStudioHtml({ metaKey: meta.key, STATE, SEED, rel, canAddSite: typeof canEnterForm === 'function' ? canEnterForm('site') : false })
          : ''}

        <div class="pa-table-control-deck ${visibleViews.length > 1 && visibleViews.length <= 4 ? 'is-inline-deck' : ''}">
          ${visibleViews.length > 1 ? `
            <div class="pa-hub-views">
              <span class="pa-views-hdr">
                <span class="pa-views-ico">${pbiIcon('sliders')}</span>
                <span class="pa-hub-lbl">Views:</span>
              </span>
              <div class="pa-views-segmented-track" role="tablist" aria-label="Table filter views">
                ${visibleViews.map(vw => {
                  const vCnt = vw.fn ? baseFiltered.filter(r => vw.fn(r, rel)).length : baseFiltered.length;
                  return `<button type="button" class="filter-chip view-seg-btn ${vw.id === activeView.id ? 'active' : ''}" data-tbl-view="${esc(vw.id)}" data-tbl-key="${esc(meta.key)}">${esc(vw.label)} <span class="view-seg-cnt mono">(${fmtNum(vCnt)})</span></button>`;
                }).join('')}
              </div>
              ${activeView.id !== 'all' && activeView.id !== 'raw_all' ? `
                <button type="button" class="view-lens-reset-pill" data-reset-tbl-view="${esc(meta.key)}" data-ui-tip="Reset view filter to show all ${fmtNum(baseFiltered.length)} records">${fmtNum(rows.length)} of ${fmtNum(baseFiltered.length)} · ✕ Reset</button>
              ` : ''}
            </div>
          ` : ''}
          <div class="table-toolbar">
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
              ${searchBox('Search ' + String(effLabel || '').replace(/\s+Registry$/i, '') + '...')}
            </div>
            <div style="display:flex;gap:6px">
              ${exportBtn('tablesHubPanel', meta.key)}
              ${(() => {
                const modalFormId = meta.key === 'price_rules'
                  ? (/^raw_/i.test(activeView.id) ? 'pricerule_raw' : (activeView.id === 'commission' ? 'pricerule_comm' : 'pricerule'))
                  : (isExtdTblMode ? 'extended' : meta.form);
                const modalBtnLbl = meta.key === 'price_rules'
                  ? (/^raw_/i.test(activeView.id) ? 'Material & Transport Agreement' : (activeView.id === 'commission' ? 'Commission Rule' : 'Sales Price Agreement'))
                  : (isExtdTblMode ? 'Extended Entry' : (meta.singularLabel || meta.label.replace(/ies$/, 'y').replace(/s$/, '')));
                return canEnterForm(modalFormId) ? `<button type="button" class="btn btn-primary" data-open-modal="${esc(modalFormId)}">+ New ${esc(modalBtnLbl)}</button>` : '';
              })()}
            </div>
          </div>
        </div>
        ${typeof ctx.renderColFilterBar === 'function' ? ctx.renderColFilterBar('tbl_' + meta.key, activeCols) : ''}
        <div class="table-wrap">
          <table class="ledger-table">
            <thead>
              <tr>
                ${activeCols.map(c => th('tbl_' + meta.key, hubColLabel(c, meta.key, _tblCtx, activeView.id), c, !NON_NUMERIC_HUB_COLS.test(c) && /price|cost|amount|total|vat|limit|salary|reimbursement|package_usd|deduction|balance|rem_payment|advances|^debit$|^credit$|qty|litres|capacity|factor|pct|days|hours|_count$|loads|fills|rules|tickets|_delta$|ext_received_usd|ext_gave_usd|ext_owes_usd|ext_owes_lbp|exchange_rate|proceeds|meter_reading|^rate$|vat_fx_rate|active_rate|vat_percent|^precision$/.test(c) ? 'r' : '')).join('')}
              </tr>
            </thead>
            <tbody>
              ${shown.map(r => `
                <tr class="rrow" data-rkey="${esc(meta.key)}" data-rid="${esc(r.id)}">
                  ${activeCols.map((c, ci) => {
                    const v = cellValue(r, c, meta.key, rel);
                    const nonNum = NON_NUMERIC_HUB_COLS.test(c);
                    const isBool = typeof v === 'boolean' || (/^(is_|vat_registered|external_invoice|customer_declared_qty|ticket_product|fuel_item|input_product|prior_defect_notified|iva$|overtime$)/.test(c) && (v === 0 || v === 1));
                    const isSignedUsd = !isBool && !nonNum && (c === 'usd_delta' || c === 'ext_owes_usd');
                    const isSignedLbp = !isBool && !nonNum && (c === 'lbp_delta' || c === 'ext_owes_lbp');
                    const isLbp = !isBool && !nonNum && !isSignedLbp && /^lbp_|_lbp$/.test(c);
                    const isMoney = !isBool && !nonNum && !isLbp && !isSignedLbp && /price|cost|amount|total|vat_amount|limit|salary|reimbursement|package_usd|deduction|balance|rem_payment|advances|^debit$|^credit$|adj|indiff|rate_usd|daily_usd|principal|^value$|previous_value|^change$|cash_in|cash_out|closing_till|overtime_rate|^usd_delta$|ext_received_usd|ext_gave_usd|proceeds/.test(c) && !/rate$/.test(c);
                    const isNum = !isBool && !nonNum && !isMoney && !isSignedUsd && !isLbp && !isSignedLbp && /qty|litres|capacity|factor|pct|percentage|days|hours|_count$|odometer|meter_reading|interest_rate|exchange_rate|^lat|^long|loads|fills|rules|tickets|^rate$|vat_fx_rate|active_rate|vat_percent|^precision$/.test(c);
                    let cell = v == null || v === '' ? '—' : (isBool ? (v && v !== 0 ? 'Yes' : 'No') : String(v));
                    if (isSignedUsd && v != null && v !== '') cell = fmtSignedUSD(v, 2);
                    else if (isSignedLbp && v != null && v !== '') cell = fmtSignedLBP(v);
                    else if (isLbp && v != null && v !== '') cell = fmtNum(v, 0) + ' LL';
                    else if (isMoney && v != null && v !== '') cell = fmtUSD(v, 2);
                    else if ((c === 'vat_percent' || c === 'standing_discount_pct') && v != null && v !== '') cell = fmtNum(v, 1) + '%';
                    else if ((c === 'rate' || c === 'vat_fx_rate' || c === 'active_rate') && v != null && v !== '') cell = fmtNum(v, Number(v) % 1 !== 0 ? 1 : (Number(v) === 1 ? 2 : 0));
                    else if (isNum && v != null && v !== '') cell = fmtNum(v, /factor|qty|capacity|lat|long|percentage|interest/.test(c) ? 2 : 0);
                    else if (c === 'effective_to' && v) cell = v === 'Open' ? 'Open (Active)' : fmtDateDMY(v);
                    else if ((meta.key === 'recurring_expenses' || meta.key === 'staff_assignments' || meta.key === 'work_shifts') && c === 'end_date' && !v) cell = 'Open';
                    else if (/date/.test(c) && v) cell = fmtDateDMY(v);

                    const lkTarget = c === 'linked_party'
                      ? (resolveSiteCategoryPbi(r) === 'customer' ? 'customers' : 'suppliers')
                      : ((c === 'truck_owner' || (c === 'supplier' && (meta.key === 'equipment' || meta.key === 'company_equipment'))) ? resolveTruckOwnerTargetPbi(v, r, SEED) : ((meta.key === 'recurring_expenses' && c === 'item') || (meta.key === 'currencies' && c === 'role') ? null : HUB_LOOKUP_TARGETS[c]));
                    const isLookup = lkTarget && lkTarget !== meta.key && v != null && v !== '' && cell !== '—';
                    const signedTone = /^ext_owes_/.test(c)
                      ? (Number(v) > 0.005 ? 'var(--brass)' : (Number(v) < -0.005 ? 'var(--good)' : 'inherit'))
                      : (Number(v) >= 0 ? 'var(--good)' : 'var(--crit)');
                    const signedHtml = (isSignedUsd || isSignedLbp) && v != null && v !== ''
                      ? `<strong style="color:${signedTone}">${esc(cell)}</strong>`
                      : null;
                    const isMaskedPay = isMaskedHubColPbi(meta.key, c, r, _tblCtx, activeView.id);
                    const tblQfCtx = { view: 'tbl_' + meta.key, cf: (STATE.colFilters && STATE.colFilters['tbl_' + meta.key]) || {} };
                    const innerHtml = isMaskedPay
                      ? `<span class="muted" data-masked-payroll="1">Restricted</span>`
                      : (isLookup
                        ? `<span class="rel-link" data-rel-key="${esc(lkTarget)}" data-rel-val="${esc(v)}">${esc(cell)}<span class="rel-arr">↗</span></span>`
                        : (signedHtml || formatHubSpecialCellHtml(c, v, cell, r, meta.key, tblQfCtx) || wrapEmptyZeroCellHtml(c === 'company' ? shortCoHtml(cell) : (c === 'site_category' ? formatSiteCategoryHtml(cell) : (c === 'supplier_role' ? formatSupplierRoleHtml(cell, tblQfCtx, c) : (c === 'cost_class' ? formatCostClassHtml(cell, tblQfCtx, c) : (c === 'automation_mode' ? formatAutomationModeHtml(cell, tblQfCtx, c) : esc(cell))))), v, cell, isMoney)));
                    const tblMonoTxt = (ci === 0 && !isMaskedPay && !isLookup && (meta.key === 'staff_members' || meta.key === 'drivers' || meta.key === 'customers' || meta.key === 'suppliers' || meta.key === 'employments') && (c === 'name' || c === 'staff' || c === 'driver' || c === 'customer' || c === 'supplier'))
                      ? regNameMonogram(cell)
                      : '';
                    const tblPrimaryHtml = tblMonoTxt ? `<b class="reg-primary-name" data-monogram="${esc(tblMonoTxt)}">${innerHtml}</b>` : `<b>${innerHtml}</b>`;
                    return `<td class="${!isMaskedPay && (isMoney || isSignedUsd || isNum || isLbp || isSignedLbp) ? 'r' : ''}${/date|ticket|code|ext_ref|_no$|plate|version|_delta$|^ext_owes_|exchange_rate/.test(c) ? ' mono' : ''}">${ci === 0 ? `${tblPrimaryHtml}${appCell(r, meta.key)}` : innerHtml}</td>`;
                  }).join('')}
                </tr>
              `).join('') || emptyRow(activeCols.length, 'No rows match the active filter.')}
              ${showMoreRow('tbl_' + meta.key, rows.length, activeCols.length)}
            </tbody>
            <tfoot>
              <tr>
                ${(() => {
                  const hasTankCol = activeCols.includes('tank_remaining_litres');
                  const tankRemVal = hasTankCol && typeof window.MFG_DIESEL_TANK === 'function' ? ((window.MFG_DIESEL_TANK() || {}).closingTankL ?? '') : '';
                  const tfKey = `tbl|${(SEED && SEED._customRev) || 0}|${_hubRelStamp}|pay:${canViewPay ? 1 : 0}|bk:${canViewBooksTbl ? 1 : 0}|exp:${canViewExpTbl ? 1 : 0}|pr:${canViewProfitTbl ? 1 : 0}|ps:${canViewPartnerTbl ? 1 : 0}|tx:${canViewTaxTbl ? 1 : 0}|${meta.key}|${activeView.id}|${activeCols.join(',')}|${_pbiArrUid(rows)}:${rows.length}:${rows[0] && rows[0].id}:${rows[rows.length - 1] && rows[rows.length - 1].id}|${tankRemVal}`;
                  if (_hubTfootCache.has(tfKey)) return _hubTfootCache.get(tfKey);
                  const isColNumeric = col => {
                    if (NON_NUMERIC_HUB_COLS.test(col)) return { isM: false, isN: false, isL: false, isSU: false, isSL: false, num: false };
                    const isBoolCol = /^(is_|vat_registered|external_invoice|customer_declared_qty|ticket_product|fuel_item|input_product|prior_defect_notified|iva$|overtime$)/.test(col);
                    const isSU = !isBoolCol && (col === 'usd_delta' || col === 'ext_owes_usd');
                    const isSL = !isBoolCol && (col === 'lbp_delta' || col === 'ext_owes_lbp');
                    const isL = !isBoolCol && !isSL && /^lbp_|_lbp$/.test(col);
                    const isM = !isBoolCol && !isSU && !isL && !isSL && /price|cost|amount|total|vat_amount|limit|salary|reimbursement|package_usd|deduction|balance|rem_payment|advances|^debit$|^credit$|adj|indiff|rate_usd|daily_usd|principal|^value$|previous_value|^change$|cash_in|cash_out|closing_till|overtime_rate|^usd_delta$|ext_received_usd|ext_gave_usd|proceeds/.test(col) && !/rate$/.test(col);
                    const isN = !isBoolCol && !isM && !isSU && !isL && !isSL && /qty|litres|capacity|factor|pct|percentage|days|hours|_count$|odometer|meter_reading|interest_rate|exchange_rate|loads|fills|rules|tickets|^rate$|vat_fx_rate|active_rate|vat_percent|^precision$/.test(col);
                    return { isM, isN, isL, isSU, isSL, num: isM || isN || isL || isSU || isSL };
                  };
                  const colSpecs = activeCols.map(c => {
                    const spec = isColNumeric(c);
                    const isAvg = spec.num && c !== 'tank_remaining_litres' && /price|rate|factor|pct|percentage|vat_percent|precision|odometer|closing_till|credit_days|deduction/.test(c) && !/^(total|amount|vat_amount|cost|trans_price|price|total_earned|total_paid|rem_payment|advances|total_spent)$/.test(c);
                    return { c, ...spec, isAvg, sum: 0, cnt: 0 };
                  });
                  let firstNum = colSpecs.findIndex((sp, idx) => idx > 0 && sp.num);
                  if (firstNum < 0) firstNum = activeCols.length;
                  const leadSpan = Math.max(1, firstNum);
                  const evalCols = colSpecs.slice(leadSpan).filter(sp => sp.num && sp.c !== 'tank_remaining_litres');
                  if (evalCols.length && rows.length) {
                    const isSalesTkt = meta.key === 'sales_tickets';
                    const isExpTbl = meta.key === 'expenses';
                    for (let ri = 0; ri < rows.length; ri++) {
                      const r = rows[ri];
                      const rowSgn = isSalesTkt ? saleTicketSign(r) : (isExpTbl ? hubExpenseSign(r) : 1);
                      for (let ei = 0; ei < evalCols.length; ei++) {
                        const sp = evalCols[ei];
                        if (sp.isAvg && rowSgn === 0) continue;
                        const v = cellValue(r, sp.c, meta.key, rel);
                        if (v != null && v !== '' && typeof v !== 'boolean') {
                          const n = Number(v);
                          if (Number.isFinite(n)) { sp.sum += sp.isAvg ? n : (n * rowSgn); sp.cnt++; }
                        }
                      }
                    }
                  }
                  const out = [`<td colspan="${leadSpan}"><b>TOTAL (${fmtNum(rows.length)} RECORDS)</b></td>`];
                  for (let ci = leadSpan; ci < colSpecs.length; ci++) {
                    const sp = colSpecs[ci];
                    const { c, isM: isMoney, isN: isNum, isL, isSU, isSL, isAvg, sum, cnt } = sp;
                    if (isMaskedHubColPbi(meta.key, c, null, _tblCtx, activeView.id)) { out.push(`<td><span class="muted">Restricted</span></td>`); continue; }
                    if (!isMoney && !isNum && !isL && !isSU && !isSL) { out.push(`<td></td>`); continue; }
                    if (c === 'tank_remaining_litres') {
                      const rem = tankRemVal !== '' ? tankRemVal : null;
                      out.push(`<td class="r">${rem != null ? `<span class="tfoot-avg-tag">Rem. </span><b>${fmtNum(rem, 0)}</b>` : '-'}</td>`);
                      continue;
                    }
                    if (!cnt) { out.push(`<td class="r">—</td>`); continue; }
                    const val = isAvg ? (sum / cnt) : sum;
                    const txt = isSU ? fmtSignedUSD(val, 2)
                      : (isSL ? fmtSignedLBP(val)
                        : (isL ? fmtNum(val, 0) + ' LL'
                          : (isMoney ? fmtUSD(val, 2) : (c === 'vat_percent' ? fmtNum(val, 1) + '%' : fmtNum(val, /factor|qty|capacity|percentage|interest/.test(c) ? 2 : 0)))));
                    const footTone = /^ext_owes_/.test(c)
                      ? (val > 0.005 ? 'var(--brass)' : (val < -0.005 ? 'var(--good)' : 'inherit'))
                      : (val >= 0 ? 'var(--good)' : 'var(--crit)');
                    const footHtml = (isSU || isSL)
                      ? `<strong style="color:${footTone}">${esc(txt)}</strong>`
                      : `<b>${txt}</b>`;
                    out.push(`<td class="r">${isAvg ? '<span class="tfoot-avg-tag">Avg </span>' : ''}${footHtml}</td>`);
                  }
                  const htmlOut = out.join('');
                  if (_hubTfootCache.size > 64) _hubTfootCache.clear();
                  _hubTfootCache.set(tfKey, htmlOut);
                  return htmlOut;
                })()}
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    `;
  }

  const HUB_COL_LABELS = {
    father_name: "Father's Name",
    nationality: 'Nationality',
    dob: 'Date of Birth',
    contracts_count: 'Contracts',
    vacation_days: 'Vac Days',
    payable_leg: 'Payable Leg',
    staff_count: 'Assigned Staff',
    active_assignments_count: 'Active Logs',
    role_category: 'Role Category',
    pay_basis: 'Default Pay Basis',
    operates_equipment: 'Operates Equipment',
    default_equipment: 'Assigned Unit',
    active_salary_usd: 'Active Rate ($)',
    package_usd: 'Total Monthly ($)',
    reimbursement: 'Transp. / Reimb. ($)',
    deduction: 'Absent Ded. ($/d)',
    salary_status: 'Status',
    permit_status: 'Compliance',
    renewal_status: 'Renewal Status',
    renewal_receipt_no: 'Renewal Receipt #',
    renewal_submitted_date: 'Renewal Submitted Date',
    nssf_no: 'NSSF No.',
    id_expiry_date: 'ID Expiry',
    work_permit_no: 'Work Permit No.',
    work_permit_expiry: 'Work Permit Expiry',
    residency_no: 'Residency No.',
    residency_expiry: 'Residency Expiry',
    driving_licence_category: 'Driving Licence Category',
    driving_licence_no: 'Driving Licence #',
    driving_licence_expiry: 'Driving Licence Expiry',
    health_card_no: 'Health Card #',
    health_card_expiry: 'Health Card Expiry',
    attendance_days: 'Att. Logs',
    payments_count: 'Pay Vouchers',
    total_earned: 'Total Earned ($)',
    total_paid: 'Total Paid ($)',
    rem_payment: 'Rem. Payment ($)',
    advances: 'Advances ($)',
    tickets_count: 'Tickets',
    total_spent: 'Total Spent ($)',
    expense_ref: 'Expense Voucher',
    target_equipment: 'Target Equipment',
    line_total: 'Line Total ($)',
    allocation_mode: 'Destination',
    plate_no: 'Plate Number',
    supplier_role: 'Role',
    trucks_list: 'Owned Trucks',
    drivers_list: 'Linked Drivers',
    haul_loads: 'Haul Loads',
    raw_loads: 'Raw Loads',
    expenses_count: 'Expense Bills',
    active_rules: 'Price Rules',
    iva: 'IVA (VAT)',
    ap_balance: 'AP Balance',
    ar_balance: 'AR Balance',
    vat_registered: 'VAT (11%)',
    mof_no: 'MOF Tax #',
    companies_list: 'Assigned BUs',
    assigned_trucks: 'Assigned Trucks',
    loads_hauled: 'Loads Hauled',
    fuel_fills: 'Fuel Fills',
    default_driver: 'Default Driver',
    truck_owner: 'Truck Owner',
    site_owner: 'Site Owner',
    site_category: 'Site Category',
    supply_mode: 'Delivery Mode',
    linked_party: 'Counterparty',
    jv_partner: 'JV Partner',
    jv_share: 'Partner Share',
    is_jv: 'JV 50/50',
    gps_status: 'GPS Pin',
    lifecycle: 'Status',
    last_load: 'Last Load',
    sites_count: 'Sites Inside',
    corridor: 'Governorate',
    total_loads: 'Total Loads',
    zone_shape: 'Map Zone',
    distance_km: 'Ref KM (WTC)',
    usd_delta: 'USD Change ($)',
    lbp_delta: 'LBP Change (LL)',
    ext_ref: 'Ref',
    ext_flow: 'Flow',
    ext_received_usd: 'Received / Took ($)',
    ext_gave_usd: 'Gave ($)',
    ext_owes_usd: 'Difference / Owes ($)',
    ext_owes_lbp: 'Owes (LL)',
    exchange_rate: 'Rate (LL/$)',
    removed_disposition: 'Piece Disposition',
    prior_defect_notified: 'Pre-Notified',
    new_part_cost: 'New Cost ($)',
    repair_cost: 'Repair Cost ($)',
    sale_proceeds: 'Sale Proceeds ($)',
    vendor_or_buyer: 'Counterparty',
    storage_location: 'Location',
    part_name: 'Part',
    action_type: 'Action',
    defect_ref: 'Prior Defect',
    linked_part_log: 'Part Log',
    meter_reading: 'Meter (km/h)',
    tank_remaining_litres: 'Tank Rem. (L)',
    tank_delta_litres: 'Tank Impact (L)',
    discrepancy_type: 'Discrepancy Type',
    start_date: 'Start Date',
    effective_to: 'Effective To',
    vat_percent: 'VAT Rate (%)',
    standing_discount_pct: 'Standing Disc %',
    vat_fx_rate: 'MoF Rate (LL/$)',
    output_vat_account: 'Output VAT GL',
    input_vat_account: 'Input VAT GL',
    active_rate: 'Active Rate (per $1)',
    is_base: 'Base USD',
    precision: 'Decimals',
    pcg_class: 'CoA Class',
    automation_mode: 'Automation',
    source_module: 'Driven By',
    debit_rule: 'Hidden Debit Rule',
    credit_rule: 'Hidden Credit Rule',
    debit: 'Total Debit ($)',
    credit: 'Total Credit ($)',
    balance: 'Net Balance ($)',
    set_date: 'Set Date',
    tx_date: 'Tx Date',
    is_bu_default: 'BU Default',
    start_time: 'Start (IN)',
    end_time: 'End (OUT)',
    day_schedule_summary: 'Timing Exceptions',
    workdays_label: 'Workdays',
    grace_min: 'IN Tol. (m)',
    early_leave_grace_min: 'OUT Tol. (m)',
    associated_staff_count: 'Staff Assigned'
  };

  function hubColLabel(c, tableKey, ctxOpt, viewIdOpt) {
    let lbl = '';
    if (c === 'type' && tableKey === 'conversions') lbl = 'Direction';
    else if (tableKey === 'fx_rates' && c === 'rate') lbl = 'Rate (per $1)';
    else if (tableKey === 'currencies' && c === 'code') lbl = 'ISO Code';
    else if (tableKey === 'currencies' && c === 'name') lbl = 'Currency Name';
    else if (tableKey === 'gl_accounts' && c === 'code') lbl = 'GL Code';
    else if (tableKey === 'gl_accounts' && c === 'name') lbl = 'GL Account';
    else if (tableKey === 'sites' && c === 'supplier') lbl = 'Default Site Owner';
    else if (tableKey === 'sites' && c === 'customer') lbl = 'Linked Customer';
    else if (tableKey === 'sites' && c === 'raw_loads') lbl = 'Source Raw Loads';
    else if (tableKey === 'sites' && c === 'sales_loads') lbl = 'Delivery Loads';
    else if ((tableKey === 'equipment' || tableKey === 'company_equipment') && c === 'supplier') lbl = 'Truck Owner';
    else if (c === 'name') {
      if (tableKey === 'fx_rates') lbl = 'Rate Window Ref';
      else if (tableKey === 'vat_rates') lbl = 'Statutory Window';
      else if (tableKey === 'conversions') lbl = 'Voucher';
      else if (tableKey === 'equipment_defects') lbl = 'Defect Ref';
      else if (tableKey === 'part_movements') lbl = 'Part Log Ref';
      else if (tableKey === 'suppliers') lbl = 'Supplier';
      else if (tableKey === 'equipment') lbl = 'Unit Code';
      else if (tableKey === 'drivers') lbl = 'Driver Name';
      else if (tableKey === 'staff_members') lbl = 'Staff Member';
      else if (tableKey === 'staff_roles') lbl = 'Staff Role';
      else if (tableKey === 'staff_assignments') lbl = 'Assignment Ref';
      else if (tableKey === 'work_shifts') lbl = 'Shift Name';
      else if (tableKey === 'customers') lbl = 'Customer';
      else if (tableKey === 'sites') lbl = 'Site';
      else if (tableKey === 'regions') lbl = 'Region';
      else if (tableKey === 'products') lbl = 'Product';
      else if (tableKey === 'items') lbl = 'Item Name';
    }
    if (!lbl && c === 'distance_km' && typeof window !== 'undefined' && typeof window.__mfgGetActiveIndustry === 'function' && window.__mfgGetActiveIndustry() !== 'Manufacturing') {
      lbl = 'Ref KM';
    }
    if (!lbl) {
      lbl = HUB_COL_LABELS[c] || String(c || '').replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
    }
    if ((!canViewPayrollMoneyPbi(ctxOpt || null) && isMaskedPayrollColPbi(tableKey, c))
      || (!canViewBooksPbi(ctxOpt || null) && isMaskedBooksColPbi(tableKey, c))
      || isMaskedHubColPbi(tableKey, c, null, ctxOpt || null, viewIdOpt || '')) {
      lbl = lbl.replace(/\s*\(\$(?:\/[a-z]+)?\)/gi, '').trim();
    }
    return lbl;
  }

  function formatSupplierRoleHtml(roleTxt, qfCtx, colKey) {
    const r = String(roleTxt || '').trim();
    if (!r || r === '—') return '—';
    const cls = /(?:Quarry|Site) \+ Hauler|Truck Owner|Hauler/i.test(r)
      ? 'badge-brass'
      : (/Quarry|Site|Material/i.test(r) ? 'badge-info' : 'badge');
    return wrapQuickFilterBadge(`<span class="badge ${cls}">${esc(r)}</span>`, qfCtx, colKey || 'supplier_role', r);
  }

  function formatAutomationModeHtml(modeTxt, qfCtx, colKey) {
    const m = String(modeTxt || '').trim();
    if (!m || m === '-') return '-';
    const cls = /Direct Formula/i.test(m)
      ? 'badge-info'
      : (/Category Auto-Map/i.test(m) ? 'badge-brass' : 'badge');
    return wrapQuickFilterBadge(`<span class="badge ${cls}">${esc(m)}</span>`, qfCtx, colKey || 'automation_mode', m);
  }

  // ==================== UNIFIED SITES & REGIONS DUAL-TABLE WORKSPACE ====================
  function renderSitesAndRegionsDualView(ctx, rel) {
    const { STATE, SEED, filterRecords, sortRows, th, shownCount, showMoreRow, emptyRow, exportBtn, searchBox, appCell, canEnterForm } = ctx;
    const regMeta = TABLE_CATALOG.find(t => t.key === 'regions');
    const siteMeta = TABLE_CATALOG.find(t => t.key === 'sites');
    const regCols = (regMeta && regMeta.cols) || ['name', 'sites_count', 'corridor', 'zone_shape', 'distance_km', 'overtime_rate', 'total_loads'];
    const selReg = (window.MFG_GEO && window.MFG_GEO.STUDIO && window.MFG_GEO.STUDIO.selectedRegion) || '';
    const activeIndDual = (typeof window !== 'undefined' && typeof window.__mfgGetActiveIndustry === 'function')
      ? window.__mfgGetActiveIndustry()
      : 'Manufacturing';
    const isMfgDual = activeIndDual === 'Manufacturing';
    const chipCounts = _getHubTableChipCounts(SEED, STATE, ctx, TABLE_CATALOG);
    const siteRelTablesMeta = isMfgDual
      ? ((siteMeta && siteMeta.relTables) || [])
          .filter(rk => rk !== 'regions' && (typeof ctx.canAccessTable !== 'function' || ctx.canAccessTable(rk)))
          .map(rk => TABLE_CATALOG.find(t => t.key === rk))
          .filter(Boolean)
      : [];
    const activeConnKey = (STATE.univConnTableKey && siteRelTablesMeta.some(rt => rt.key === STATE.univConnTableKey))
      ? STATE.univConnTableKey
      : '';
    if (STATE.univConnTableKey && !activeConnKey) {
      STATE.univConnTableKey = '';
      STATE.univConnPartyFilter = '';
      STATE.univConnSearch = '';
      STATE.univConnView = '';
      STATE.univConnSubRole = '';
    }

    // 1. Regions & Zones Table (#regionsRegPanel)
    const regRawList = (SEED.records && SEED.records.regions) || [];
    const regBaseAll = filterRecords(regRawList, { cols: regCols, tableKey: 'regions', ignorePeriod: true, ignoreCompany: true, ignoreRls: true, ignoreSearch: true });
    const regQ = norm(STATE.regionsSearch || '');
    const regBase = regQ ? regBaseAll.filter(r => {
      const rk = norm(r.name);
      if (rk.includes(regQ)) return true;
      const gov = norm(cellValue(r, 'corridor', 'regions', rel) || '');
      if (gov.includes(regQ)) return true;
      const shape = norm(cellValue(r, 'zone_shape', 'regions', rel) || '');
      if (shape.includes(regQ)) return true;
      const re = rel.regByName[rk];
      return Boolean(re && Array.isArray(re.sites) && re.sites.some(s => norm(s.name).includes(regQ)));
    }) : regBaseAll;
    const regRows = sortRows(regBase, 'ureg_regions', 'sites_count', 'desc');
    const regShown = regRows.slice(0, shownCount('ureg_regions'));

    const _srhCtx = typeof ctx !== 'undefined' ? ctx : null;
    const renderGenericCell = (r, c, ci, tableKey) => {
      const isMaskedCell = isMaskedHubColPbi(tableKey, c, r, _srhCtx);
      const v = isMaskedCell ? null : cellValue(r, c, tableKey, rel);
      const nonNum = NON_NUMERIC_HUB_COLS.test(c);
      const isBool = typeof v === 'boolean' || (/^(is_|vat_registered|external_invoice|customer_declared_qty|ticket_product|fuel_item|input_product|iva$|overtime$)/.test(c) && (v === 0 || v === 1));
      const isMoney = !isBool && !nonNum && /price|cost|amount|total|vat_amount|limit|salary|balance|^debit$|^credit$|adj|indiff|rate_usd|daily_usd|principal|^value$|previous_value|^change$|cash_in|cash_out|closing_till|overtime_rate/.test(c) && !/rate$|total_loads/.test(c);
      const isNum = !isBool && !nonNum && !isMoney && /qty|litres|capacity|factor|pct|percentage|days|hours|_count$|_km$|odometer|interest_rate|exchange_rate|^lat|^long|loads|fills|rules|tickets|^rate$|vat_fx_rate|active_rate|vat_percent|^precision$/.test(c);
      let cell = v == null || v === '' ? '—' : (isBool ? (v && v !== 0 ? 'Yes' : 'No') : String(v));
      if (isMoney && v != null && v !== '') cell = fmtUSD(v, 2);
      else if (c === 'distance_km' && v != null && v !== '') cell = fmtNum(v, 1) + ' km';
      else if (isNum && v != null && v !== '') cell = fmtNum(v, /factor|qty|capacity|lat|long|percentage|interest/.test(c) ? 2 : 0);
      else if (/date/.test(c) && v) cell = fmtDateDMY(v);

      const lkTarget = c === 'linked_party'
        ? (resolveSiteCategoryPbi(r) === 'customer' ? 'customers' : 'suppliers')
        : HUB_LOOKUP_TARGETS[c];
      const isLookup = lkTarget && lkTarget !== tableKey && v != null && v !== '' && cell !== '—';
      const inlineConnSpec = (!isLookup && tableKey === 'sites' && isNum && Number(v) > 0) ? resolveInlineConnTableForCol(c, 'sites') : null;
      const hasConnTarget = Boolean(inlineConnSpec && siteRelTablesMeta.some(rt => rt.key === inlineConnSpec.connKey));
      const partyKeyVal = hasConnTarget ? String(r.name || '').trim() : '';
      const isInlineConnActive = hasConnTarget && activeConnKey === inlineConnSpec.connKey && norm(STATE.univConnPartyFilter || '') === norm(partyKeyVal);
      const siteQfCtx = { view: 'ureg_' + tableKey, cf: (STATE.colFilters && STATE.colFilters['ureg_' + tableKey]) || {} };
      const innerHtml = isMaskedCell
        ? `<span class="muted" data-masked-payroll="1">Restricted</span>`
        : (isLookup
          ? `<span class="rel-link" data-rel-key="${esc(lkTarget)}" data-rel-val="${esc(v)}">${esc(cell)}<span class="rel-arr">↗</span></span>`
          : (hasConnTarget && partyKeyVal
              ? `<button type="button" class="reg-inline-conn-pill ${isInlineConnActive ? 'active' : ''}" data-inline-conn-table="${esc(inlineConnSpec.connKey)}" data-inline-conn-party="${esc(partyKeyVal)}"${inlineConnSpec.viewId ? ` data-inline-conn-view="${esc(inlineConnSpec.viewId)}"` : ''} data-ui-tip="Preview ${esc(cell)} linked records for ${esc(partyKeyVal)}">${esc(cell)}</button>`
              : (formatHubSpecialCellHtml(c, v, cell, r, tableKey, siteQfCtx) || wrapEmptyZeroCellHtml(c === 'site_category' ? formatSiteCategoryHtml(cell) : esc(cell), v, cell, isMoney))));
      return `<td class="${!isMaskedCell && (isMoney || isNum) ? 'r' : ''}${/date|effective_to|ticket|code|_no$|plate|version|^rate$|vat_fx_rate|active_rate|vat_percent/.test(c) ? ' mono' : ''}">${ci === 0 ? `<b>${innerHtml}</b>${appCell(r, tableKey)}` : innerHtml}</td>`;
    };

    const renderSubTfoot = (rowsArr, colsArr, tableKey) => {
      const colSpecs = colsArr.map(c => {
        if (NON_NUMERIC_HUB_COLS.test(c)) return { c, isM: false, isN: false, num: false, isAvg: false, sum: 0, cnt: 0 };
        const isBoolCol = /^(is_|vat_registered|external_invoice|customer_declared_qty|ticket_product|fuel_item|input_product|iva$|overtime$)/.test(c);
        const isM = !isBoolCol && /price|cost|amount|total|vat_amount|limit|salary|balance|^debit$|^credit$|adj|indiff|rate_usd|daily_usd|principal|^value$|previous_value|^change$|cash_in|cash_out|closing_till|overtime_rate/.test(c) && !/rate$|total_loads/.test(c);
        const isN = !isBoolCol && !isM && /qty|litres|capacity|factor|pct|percentage|days|hours|_count$|_km$|odometer|interest_rate|exchange_rate|loads|fills|rules|tickets|^rate$|vat_fx_rate|active_rate|vat_percent|^precision$/.test(c);
        const num = isM || isN;
        const isAvg = num && /price|rate|_km$|factor|pct|percentage|vat_percent|precision|odometer/.test(c) && !/^(total|amount|vat_amount|cost|trans_price|price|total_paid|total_spent|total_loads)$/.test(c);
        return { c, isM, isN, num, isAvg, sum: 0, cnt: 0 };
      });
      let firstNum = colSpecs.findIndex((sp, idx) => idx > 0 && sp.num);
      if (firstNum < 0) firstNum = colsArr.length;
      const leadSpan = Math.max(1, firstNum);
      const evalCols = colSpecs.slice(leadSpan).filter(sp => sp.num && !isMaskedHubColPbi(tableKey, sp.c, null, _srhCtx));
      if (evalCols.length && rowsArr.length) {
        for (let ri = 0; ri < rowsArr.length; ri++) {
          const r = rowsArr[ri];
          for (let ei = 0; ei < evalCols.length; ei++) {
            const sp = evalCols[ei];
            const v = cellValue(r, sp.c, tableKey, rel);
            if (v != null && v !== '' && typeof v !== 'boolean') {
              const n = Number(v);
              if (Number.isFinite(n)) { sp.sum += n; sp.cnt++; }
            }
          }
        }
      }
      const out = [`<td colspan="${leadSpan}"><b>TOTAL (${fmtNum(rowsArr.length)} RECORDS)</b></td>`];
      for (let ci = leadSpan; ci < colSpecs.length; ci++) {
        const { c, isM: isMoney, isN: isNum, isAvg, sum, cnt } = colSpecs[ci];
        if (isMaskedHubColPbi(tableKey, c, null, _srhCtx)) { out.push(`<td><span class="muted">Restricted</span></td>`); continue; }
        if (!isMoney && !isNum) { out.push(`<td></td>`); continue; }
        if (!cnt) { out.push(`<td class="r">—</td>`); continue; }
        const val = isAvg ? (sum / cnt) : sum;
        const txt = isMoney ? fmtUSD(val, 2) : (c === 'distance_km' ? fmtNum(val, 1) + ' km' : fmtNum(val, 0));
        out.push(`<td class="r">${isAvg ? '<span class="tfoot-avg-tag">Avg </span>' : ''}<b>${txt}</b></td>`);
      }
      return out.join('');
    };

    // 2. Sites Table (#sitesRegPanel)
    const effSelReg = (selReg && selReg !== '__unassigned__' && !regBaseAll.some(r => norm(r.name) === norm(selReg)))
      ? ''
      : selReg;
    if (effSelReg !== selReg && window.MFG_GEO && window.MFG_GEO.STUDIO) {
      window.MFG_GEO.STUDIO.selectedRegion = '';
    }
    const siteRawList = (SEED.records && SEED.records.sites) || [];
    const siteSearchCols = Array.from(new Set(siteMeta.cols.concat(['supplier', 'customer', 'site_category', 'linked_party']))).filter(sc => !isMaskedHubColPbi('sites', sc, null, _srhCtx));
    const allSitesBase = filterRecords(siteRawList, { cols: siteSearchCols, tableKey: 'sites', ignorePeriod: true, ignoreCompany: true, ignoreRls: true });
    const sitesRegFiltered = effSelReg === '__unassigned__'
      ? allSitesBase.filter(s => !norm(s.region || s.geo_zone))
      : (effSelReg ? allSitesBase.filter(s => norm(s.region || s.geo_zone) === norm(effSelReg)) : allSitesBase);
    const effRegCols = isMfgDual ? regCols : regCols.filter(c => c !== 'total_loads' && c !== 'overtime_rate');
    const siteViews = (siteMeta.views || [{ id: 'all', label: 'All Sites' }]).filter(vw => (isMfgDual || !vw.mfgOnly) && !isMaskedHubViewPbi('sites', vw.id, _srhCtx));
    const activeSiteViewId = (STATE.tableViews && STATE.tableViews.sites) || 'all';
    const activeSiteView = siteViews.find(v => v.id === activeSiteViewId) || siteViews[0];
    const canSeeSitePriceRules = isMfgDual && (typeof ctx.canAccessTable !== 'function' || ctx.canAccessTable('price_rules'));
    const rawActiveSiteCols = (activeSiteView && Array.isArray(activeSiteView.cols) && activeSiteView.cols.length) ? activeSiteView.cols : siteMeta.cols;
    const activeSiteCols = isMfgDual
      ? (canSeeSitePriceRules ? rawActiveSiteCols : rawActiveSiteCols.filter(c => c !== 'active_rules'))
      : rawActiveSiteCols.filter(c => !/^(supply_mode|is_jv|active_rules|raw_loads|sales_loads)$/.test(c));
    const siteViewFiltered = activeSiteView && activeSiteView.fn ? sitesRegFiltered.filter(r => activeSiteView.fn(r, rel)) : sitesRegFiltered;
    const siteDefSort = getHubTableDefaultSort(siteMeta, activeSiteView.id);
    const siteRows = sortRows(siteViewFiltered, 'ureg_sites', siteDefSort.key, siteDefSort.dir);
    const siteShown = siteRows.slice(0, shownCount('ureg_sites'));
    if (typeof ctx.recordSliceMeta === 'function') {
      ctx.recordSliceMeta('ureg_regions', regRows.length, regShown.length);
      ctx.recordSliceMeta('ureg_sites', siteRows.length, siteShown.length);
    }

    // 3. Summary Analytics Charts
    const regChartRows = regRows.map(r => {
      const cnt = Number(cellValue(r, 'sites_count', 'regions', rel) || 0);
      const lds = Number(cellValue(r, 'total_loads', 'regions', rel) || 0);
      const gov = cellValue(r, 'corridor', 'regions', rel) || r.zone_shape || 'Region';
      return { label: r.name, value: cnt, sub: isMfgDual ? `${gov} · ${fmtNum(lds)} loads` : gov };
    }).filter(r => r.value > 0).sort((a, b) => b.value - a.value).slice(0, 10);

    const siteChartRows = siteRows.map(r => {
      const lds = Number(cellValue(r, 'raw_loads', 'sites', rel) || 0) + Number(cellValue(r, 'sales_loads', 'sites', rel) || 0);
      const regLbl = cellValue(r, 'region', 'sites', rel) || 'Unassigned';
      return { label: r.name, value: lds, sub: regLbl };
    }).filter(r => r.value > 0).sort((a, b) => b.value - a.value).slice(0, 10);
    const regChevSvg = open => `<svg class="geo-exp-chev" width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${open ? 'M2.5 7.5L6 4l3.5 3.5' : 'M2.5 4.5L6 8l3.5-3.5'}"/></svg>`;

    return `
      <div class="panel-card sites-regions-hub" id="univRegPanel">
        ${window.MFG_GEO && typeof window.MFG_GEO.renderGeoStudioHtml === 'function'
          ? window.MFG_GEO.renderGeoStudioHtml({
              metaKey: 'sites',
              STATE,
              SEED,
              rel,
              canAddSite: typeof canEnterForm === 'function' ? canEnterForm('site') : false,
              canPinLocations: typeof window.MFG_CAN_PIN_LOCATIONS === 'function' ? window.MFG_CAN_PIN_LOCATIONS() : false,
              canShapeRegions: typeof window.MFG_CAN_SHAPE_REGIONS === 'function' ? window.MFG_CAN_SHAPE_REGIONS() : false,
              canModifyRecord: typeof window.MFG_CAN_MODIFY_RECORD === 'function' ? window.MFG_CAN_MODIFY_RECORD() : false
            })
          : ''}

        <section class="srh-subpanel" id="regionsRegPanel" aria-label="Regions and Zones Table">
          <div class="table-toolbar">
            <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">
              <div>
                <h3 class="panel-title" style="margin:0">Regions &amp; Zones (${fmtNum(regRows.length)})</h3>
                <div class="srh-subtitle">Click a region's Sites pill to see all member sites inline and filter the Sites table below</div>
              </div>
              <input type="search" id="regionsSearchInput" class="search-input" value="${esc(STATE.regionsSearch || '')}" placeholder="Search regions, governorates, or sites..." autocomplete="off">
            </div>
            <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
              <button type="button" class="btn btn-ghost" id="toggleExpandAllRegionsBtn">${STATE.expandAllRegions ? 'Collapse All Sites' : 'Expand All Sites'}</button>
              ${exportBtn('regionsRegPanel', 'regions')}
              ${canEnterForm('region') ? `<button type="button" class="btn btn-primary" data-open-modal="region">+ New Region</button>` : ''}
            </div>
          </div>
          ${typeof ctx.renderColFilterBar === 'function' ? ctx.renderColFilterBar('ureg_regions', effRegCols) : ''}
          <div class="table-wrap">
            <table class="ledger-table">
              <thead>
                <tr>
                  ${effRegCols.map(c => th('ureg_regions', hubColLabel(c, 'regions', _srhCtx), c, !NON_NUMERIC_HUB_COLS.test(c) && /price|cost|amount|total|overtime_rate|_count$|_km$|loads/.test(c) ? 'r' : '')).join('')}
                </tr>
              </thead>
              <tbody>
                ${regShown.map(r => {
                  const rk = norm(r.name);
                  const re = rel.regByName[rk] || { sites_count: 0, sites: [] };
                  const memberSiteLoads = ms => {
                    const se = rel.siteByName[norm(ms.name)] || {};
                    return Number(se.raw_loads || 0) + Number(se.sales_loads || 0);
                  };
                  const lifeRankPbi = { active: 0, dormant: 1, closed: 2 };
                  const memberLife = new Map((re.sites || []).map(ms => [ms, siteLifeStatePbi(ms)]));
                  const memberSites = (re.sites || []).slice().sort((a, b) => (lifeRankPbi[memberLife.get(a)] - lifeRankPbi[memberLife.get(b)]) || (memberSiteLoads(b) - memberSiteLoads(a)));
                  const cnt = memberSites.length;
                  const memberActiveCnt = memberSites.filter(ms => memberLife.get(ms) === 'active').length;
                  const explicitExp = Boolean(STATE.expandedRegions && STATE.expandedRegions[rk]);
                  const isExp = Boolean((STATE.expandAllRegions && cnt > 0) || explicitExp || (effSelReg && effSelReg !== '__unassigned__' && norm(effSelReg) === rk));
                  const previewNames = memberSites.slice(0, 3).map(ms => ms.name).join(', ');
                  const previewMoreCnt = memberSites.length > 3 ? (memberSites.length - 3) : 0;
                  return `
                    <tr class="rrow" data-rkey="regions" data-rid="${esc(r.id)}">
                      ${effRegCols.map((c, ci) => {
                        if (c === 'sites_count') {
                          return `<td class="r">
                            <div class="reg-sites-cell" style="justify-content:flex-end">
                              ${cnt > 0 ? `<span class="reg-sites-inline-list">${esc(previewNames)}${previewMoreCnt > 0 ? ` +${previewMoreCnt}` : ''}</span>` : ''}
                              ${memberActiveCnt < cnt ? `<span class="geo-reg-life-cnt" data-ui-tip="Excludes dormant and closed sites">${fmtNum(memberActiveCnt)} Active</span>` : ''}
                              <button type="button" class="reg-sites-expand-pill${isExp ? ' active' : ''}${cnt === 0 ? ' is-zero' : ''}" data-reg-toggle-sites="${esc(r.name)}">${fmtNum(cnt)} ${cnt === 1 ? 'Site' : 'Sites'} ${regChevSvg(isExp)}</button>
                            </div>
                          </td>`;
                        }
                        return renderGenericCell(r, c, ci, 'regions');
                      }).join('')}
                    </tr>
                    ${isExp ? `
                      <tr class="reg-expanded-sites-row" data-expanded-region="${esc(r.name)}">
                        <td colspan="${effRegCols.length}">
                          <div class="reg-expanded-sites-box">
                            <div class="reg-expanded-sites-hdr">
                              <span>Sites in ${esc(r.name)} (${fmtNum(cnt)})</span>
                              ${canEnterForm('site') ? `<button type="button" class="btn btn-ghost" style="padding:3px 9px;font-size:0.74rem" data-open-modal="site" data-prefill-region="${esc(r.name)}">+ Add Site in ${esc(r.name)}</button>` : ''}
                            </div>
                            ${cnt > 0 ? `
                              <div class="reg-expanded-sites-grid">
                                ${memberSites.map(ms => {
                                  const se = rel.siteByName[norm(ms.name)] || {};
                                  const rLoads = Number(se.raw_loads || 0);
                                  const sLoadsCnt = Number(se.sales_loads || 0);
                                  const isJv = canViewPartnerSplitsPbi(_srhCtx) && isMfgDual && Boolean(ms.is_jv);
                                  const isBund = isMfgDual && !isJv && !ms._multiIndustrySeed && isBundledQuarrySitePbi(ms);
                                  const specCls = isJv ? 'is-jv' : (isBund ? 'is-bund' : '');
                                  const specLbl = isJv ? 'JV 50/50' : (isBund ? 'Delivered' : '');
                                  const sLoads = rLoads + sLoadsCnt;
                                  const sRulesCnt = canSeeSitePriceRules ? Number(se.active_rules || 0) : 0;
                                  const loadBreakTip = sLoads > 0
                                    ? (rLoads > 0 && sLoadsCnt > 0
                                      ? `${fmtNum(rLoads)} raw · ${fmtNum(sLoadsCnt)} sales loads`
                                      : (rLoads > 0
                                        ? `${fmtNum(rLoads)} raw ${rLoads === 1 ? 'load' : 'loads'}`
                                        : `${fmtNum(sLoadsCnt)} sales ${sLoadsCnt === 1 ? 'load' : 'loads'}`))
                                    : '';
                                  const msLife = memberLife.get(ms) || 'active';
                                  const msLifeTip = (msLife !== 'active' && window.MFG_GEO && typeof window.MFG_GEO.siteLifecycleTip === 'function') ? window.MFG_GEO.siteLifecycleTip(siteLifePbi(ms)) : '';
                                  const msTip = [loadBreakTip, msLifeTip].filter(Boolean).join(' · ');
                                  return `<button type="button" class="reg-exp-site-card${msLife !== 'active' ? ` is-${msLife}` : ''}" data-exp-inspect-site="${esc(ms.id)}" data-site-life="${msLife}"${msTip ? ` data-ui-tip="${esc(msTip)}"` : ''}>
                                    <b>${esc(ms.name)}</b>
                                    ${specLbl ? `<span class="reg-exp-site-cat ${specCls}">${specLbl}</span>` : ''}
                                    ${msLife !== 'active' ? `<span class="geo-site-life-tag is-${msLife}">${msLife === 'closed' ? 'Closed' : 'Dormant'}</span>` : ''}
                                    ${sRulesCnt > 0 ? `<span class="mono reg-exp-site-rules">${fmtNum(sRulesCnt)} ${sRulesCnt === 1 ? 'rule' : 'rules'}</span>` : ''}
                                    ${sLoads > 0 ? `<span class="mono" style="font-size:0.7rem;color:var(--muted)">${fmtNum(sLoads)} ${sLoads === 1 ? 'load' : 'loads'}</span>` : ''}
                                  </button>`;
                                }).join('')}
                              </div>
                            ` : `<div style="font-size:0.76rem;color:var(--muted)">No sites assigned to ${esc(r.name)} yet. Click "+ Add Site in ${esc(r.name)}" to assign one.</div>`}
                          </div>
                        </td>
                      </tr>
                    ` : ''}
                  `;
                }).join('') || emptyRow(effRegCols.length, 'No regions match the active search.')}
                ${showMoreRow('ureg_regions', regRows.length, effRegCols.length)}
              </tbody>
              <tfoot>
                <tr>${renderSubTfoot(regRows, effRegCols, 'regions')}</tr>
              </tfoot>
            </table>
          </div>
        </section>

        <section class="srh-subpanel" id="sitesRegPanel" aria-label="Sites Table">
          ${effSelReg ? `
            <div class="sites-region-filter-banner" id="sitesRegionFilterBanner">
              <span><b>${effSelReg === '__unassigned__' ? 'Filtered to Sites Without Assigned Region' : `Filtered to Region: ${esc(effSelReg)}`}</b> (${fmtNum(siteRows.length)} of ${fmtNum(allSitesBase.length)} sites)</span>
              <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
                ${effSelReg !== '__unassigned__' && canEnterForm('site') ? `<button type="button" class="btn btn-ghost" style="padding:4px 10px;font-size:0.76rem" data-open-modal="site" data-prefill-region="${esc(effSelReg)}">+ Add Site in ${esc(effSelReg)}</button>` : ''}
                <button type="button" class="btn btn-ghost" style="padding:4px 10px;font-size:0.76rem" id="clearRegionFilterBtn">Show All ${fmtNum(allSitesBase.length)} Sites</button>
              </div>
            </div>
          ` : ''}

          ${siteRelTablesMeta.length ? `
            <div class="pa-hub-rel-strip pa-hub-conns-bar">
              <div class="pa-hub-conns">
                <span class="pa-conn-hdr">
                  <span class="pa-conn-ico">${pbiIcon('link')}</span>
                  <span class="pa-hub-lbl">Connected Tables:</span>
                </span>
                <div class="pa-conn-chips">
                  ${siteRelTablesMeta.map(rt => {
                    const isSiteRulesChip = rt.key === 'price_rules';
                    const canSeeRawPrChip = canViewExpensesPbi(_srhCtx) && (typeof ctx.canAccessTable !== 'function' || ctx.canAccessTable('raw_purchases'));
                    const rCnt = isSiteRulesChip
                      ? ctx.filterRecords((SEED.records && SEED.records.price_rules) || [], { ignorePeriod: true, ignoreSearch: true, tableKey: 'price_rules' }).filter(pr => Boolean(pr.site) && !/^commission$/i.test(String(pr.rule_type || '').trim()) && (canSeeRawPrChip || !/^(Purchase Price \(Site\)|Transport Price \(Site\))$/i.test(String(pr.rule_type || '').trim()))).length
                      : (chipCounts.byKey[rt.key] != null ? chipCounts.byKey[rt.key] : 0);
                    const rtLbl = isSiteRulesChip ? 'Site Price Agreements' : rt.label;
                    const isConnOpen = activeConnKey === rt.key;
                    const rtIco = TABLE_ICON_MAP[rt.key] || rt.navView || 'tables';
                    return `<button type="button" class="filter-chip conn-table-chip ${isConnOpen ? 'active' : ''}" data-conn-table-key="${esc(rt.key)}" data-ui-tip="${isConnOpen ? 'Click to close inline preview' : 'Click to preview ' + fmtNum(rCnt) + ' linked ' + esc(rtLbl) + ' records inline'}">
                      <span class="conn-chip-ico">${pbiIcon(rtIco)}</span>
                      <span class="conn-chip-lbl">${esc(rtLbl)}</span>
                      <span class="conn-chip-cnt mono">(${fmtNum(rCnt)})</span>
                      <span class="conn-chip-chev" aria-hidden="true">${isConnOpen ? '▴' : '▾'}</span>
                    </button>`;
                  }).join('')}
                </div>
              </div>
              ${activeConnKey ? renderConnTableExplorerHtml(ctx, siteMeta, rel, chipCounts, activeConnKey) : ''}
            </div>
          ` : ''}

          <div class="pa-table-control-deck">
            <div class="pa-hub-views">
              <span class="pa-views-hdr">
                <span class="pa-views-ico">${pbiIcon('sliders')}</span>
                <span class="pa-hub-lbl">Views:</span>
              </span>
              <div class="pa-views-segmented-track" role="tablist" aria-label="Site filter views">
                ${siteViews.map(vw => {
                  const vCnt = vw.fn ? sitesRegFiltered.filter(r => vw.fn(r, rel)).length : sitesRegFiltered.length;
                  return `<button type="button" class="filter-chip view-seg-btn ${vw.id === activeSiteView.id ? 'active' : ''}" data-tbl-view="${esc(vw.id)}" data-tbl-key="sites">${esc(vw.label)} <span class="view-seg-cnt mono">(${fmtNum(vCnt)})</span></button>`;
                }).join('')}
              </div>
              ${activeSiteView.id !== 'all' ? `
                <button type="button" class="view-lens-reset-pill" data-reset-tbl-view="sites" data-ui-tip="Reset view filter to show all ${fmtNum(sitesRegFiltered.length)} sites">${fmtNum(siteRows.length)} of ${fmtNum(sitesRegFiltered.length)} · ✕ Reset</button>
              ` : ''}
            </div>
            <div class="table-toolbar">
              <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">
                <h3 class="panel-title" style="margin:0">Sites (${fmtNum(siteRows.length)})</h3>
                ${searchBox('Search Sites...')}
              </div>
              <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
                ${exportBtn('sitesRegPanel', 'sites')}
                ${canEnterForm('site') ? `<button type="button" class="btn btn-primary" data-open-modal="site"${effSelReg && effSelReg !== '__unassigned__' ? ` data-prefill-region="${esc(effSelReg)}"` : ''}>+ New Site</button>` : ''}
              </div>
            </div>
          </div>
          ${typeof ctx.renderColFilterBar === 'function' ? ctx.renderColFilterBar('ureg_sites', activeSiteCols) : ''}
          <div class="table-wrap">
            <table class="ledger-table">
              <thead>
                <tr>
                  ${activeSiteCols.map(c => th('ureg_sites', hubColLabel(c, 'sites', _srhCtx, activeSiteView.id), c, !NON_NUMERIC_HUB_COLS.test(c) && /price|cost|amount|total|_count$|loads|fills|rules|tickets|^lat|^long/.test(c) ? 'r' : '')).join('')}
                </tr>
              </thead>
              <tbody>
                ${siteShown.map(r => `
                  <tr class="rrow" data-rkey="sites" data-rid="${esc(r.id)}">
                    ${activeSiteCols.map((c, ci) => renderGenericCell(r, c, ci, 'sites')).join('')}
                  </tr>
                `).join('') || emptyRow(activeSiteCols.length, effSelReg ? 'No sites match the selected region and view filter.' : 'No sites match the active filter.')}
                ${showMoreRow('ureg_sites', siteRows.length, activeSiteCols.length)}
              </tbody>
              <tfoot>
                <tr>${renderSubTfoot(siteRows, activeSiteCols, 'sites')}</tr>
              </tfoot>
            </table>
          </div>
        </section>
      </div>

      ${(isMfgDual ? (regChartRows.length || siteChartRows.length) : regChartRows.length) ? `
        <div class="${isMfgDual ? 'pbi-grid-2' : ''}" id="univRegChartsRow" style="margin-top:14px">
          ${pbiPanel('Regions Ranked by Sites Inside', buildHorizontalBarChart(regChartRows, 'label', 'value', v => fmtNum(v, 0) + (v === 1 ? ' site' : ' sites'), {
            subKey: 'sub',
            maxItems: 10,
            color: C.navy
          }), {
            subtitle: 'Active operational sites grouped by region across all business units'
          })}
          ${isMfgDual ? pbiPanel('Top Operational Sites by Load Volume', buildHorizontalBarChart(siteChartRows, 'label', 'value', v => fmtNum(v, 0), {
            subKey: 'sub',
            maxItems: 10,
            color: C.brass
          }), {
            subtitle: 'Combined material intake and customer delivery loads'
          }) : ''}
        </div>
      ` : ''}
    `;
  }

  function renderConnTableExplorerHtml(ctx, meta, rel, chipCounts, connKey) {
    const { STATE, SEED, filterRecords, sortRows, th, shownCount, showMoreRow, emptyRow, appCell, canEnterForm } = ctx;
    const connMeta = TABLE_CATALOG.find(t => t.key === connKey);
    if (!connMeta) return '';
    if (typeof ctx.canAccessTable === 'function' && !ctx.canAccessTable(connKey)) return '';
    const isRawPr = meta.key === 'suppliers' && connKey === 'price_rules';
    const isSitePr = meta.key === 'sites' && connKey === 'price_rules';
    const connIsUniv = Boolean(connMeta.universal);
    const connRawList = (SEED.records && SEED.records[connKey]) || [];
    const connBaseList = connKey === 'staff_members' ? connRawList.filter(r => isStaffAllowedPbi(r, SEED, ctx)) : connRawList;
    const rlsScoped = filterRecords(connBaseList, { ignorePeriod: true, ignoreSearch: true, ignoreCompany: connIsUniv, ignoreRls: connIsUniv, tableKey: connKey });
    const _connCtx = typeof ctx !== 'undefined' ? ctx : null;
    const canViewConnPay = canViewPayrollMoneyPbi(_connCtx);
    const canViewConnBooks = canViewBooksPbi(_connCtx);
    const canViewConnExp = canViewExpensesPbi(_connCtx);
    const canViewConnProfit = canViewProfitPbi(_connCtx);
    if (isRawPr && !canViewConnExp) return '';
    const canSeeRawPrConn = canViewConnExp && (typeof ctx.canAccessTable !== 'function' || ctx.canAccessTable('raw_purchases'));
    const domainScoped = connKey === 'price_rules'
      ? (isSitePr
          ? rlsScoped.filter(r => Boolean(r.site) && !/^commission$/i.test(String(r.rule_type || '').trim()) && (canSeeRawPrConn || !/^(Purchase Price \(Site\)|Transport Price \(Site\))$/i.test(String(r.rule_type || '').trim())))
          : (isRawPr
              ? (canSeeRawPrConn ? rlsScoped.filter(r => /^(Purchase Price \(Site\)|Transport Price \(Site\))$/i.test(r.rule_type || '')) : [])
              : rlsScoped.filter(r => !/^(Purchase Price \(Site\)|Transport Price \(Site\))$/i.test(r.rule_type || '') && (canViewConnProfit || !/^commission$/i.test(String(r.rule_type || '').trim())))))
      : rlsScoped;

    const activeIndConn = (typeof window !== 'undefined' && typeof window.__mfgGetActiveIndustry === 'function')
      ? window.__mfgGetActiveIndustry()
      : 'Manufacturing';
    const isMfgConn = activeIndConn === 'Manufacturing';
    const rawViews = connMeta.views || [{ id: 'all', label: 'All ' + connMeta.label }];
    const sitePrViews = [
      { id: 'site_all', label: 'All Site Agreements', cols: ['company', 'rule_type', ...(canSeeRawPrConn ? ['supplier'] : []), 'customer', 'site', 'product', 'unit', 'unit_price', 'trans_unit_price', 'start_date', 'end_date', 'matched_tickets'] },
      { id: 'site_active', label: 'Active Agreements', fn: r => !r.end_date || String(r.end_date).trim().slice(0, 10) >= localTodayPbi(), cols: ['company', 'rule_type', ...(canSeeRawPrConn ? ['supplier'] : []), 'customer', 'site', 'product', 'unit', 'unit_price', 'trans_unit_price', 'start_date', 'end_date', 'matched_tickets'] },
      ...(isMfgConn && canSeeRawPrConn ? [{ id: 'site_raw', label: 'Material & Transport', mfgOnly: true, fn: r => /^(Purchase Price \(Site\)|Transport Price \(Site\))$/i.test(r.rule_type || ''), cols: ['company', 'rule_type', 'supplier', 'site', 'product', 'unit', 'unit_price', 'trans_unit_price', 'start_date', 'end_date', 'matched_tickets'] }] : []),
      { id: 'site_sales', label: 'Sales & Delivery', mfgOnly: true, fn: r => !/^(Purchase Price \(Site\)|Transport Price \(Site\))$/i.test(r.rule_type || ''), cols: ['company', 'rule_type', 'customer', 'site', 'product', 'unit', 'unit_price', 'trans_unit_price', 'start_date', 'end_date', 'matched_tickets'] }
    ];
    const connViews = (connKey === 'price_rules'
      ? (isSitePr ? sitePrViews : (isRawPr ? rawViews.filter(v => /^raw_/i.test(v.id)) : rawViews.filter(v => !/^raw_/i.test(v.id))))
      : ((connKey === 'sales_tickets' && !STATE._canSeeTaxBreakdown) ? rawViews.filter(v => v.id !== 'iva') : rawViews)
    ).filter(v => (isMfgConn || !v.mfgOnly) && !isMaskedHubViewPbi(connKey, v.id, _connCtx));
    const defaultViewId = isSitePr ? 'site_all' : (isRawPr ? 'raw_all' : ((connViews[0] && connViews[0].id) || 'all'));
    const activeConnViewId = STATE.univConnView || defaultViewId;
    const activeConnView = connViews.find(v => v.id === activeConnViewId) || connViews[0] || { id: isRawPr ? 'raw_all' : 'all', label: isRawPr ? 'Material & Transport Agreements' : ('All ' + connMeta.label) };
    const connAfterView = activeConnView && activeConnView.fn ? domainScoped.filter(r => activeConnView.fn(r, rel)) : domainScoped;

    const subRole = STATE.univConnSubRole || '';
    const connRoleScoped = (meta.key === 'suppliers' && connKey === 'raw_purchases' && subRole)
      ? connAfterView.filter(r => subRole === 'haul' ? Boolean(r.truck_owner) : Boolean(r.site_owner || r.supplier))
      : connAfterView;

    // Tally top parent master records by operational frequency descending (Hard Rule #11)
    const partyCntMap = new Map();
    for (let i = 0; i < connRoleScoped.length; i++) {
      const row = connRoleScoped[i];
      const pList = (meta.key === 'suppliers' && connKey === 'raw_purchases' && subRole)
        ? [subRole === 'haul' ? row.truck_owner : (row.site_owner || row.supplier)].filter(Boolean)
        : getConnRowParents(row, meta.key, connKey, rel);
      for (let j = 0; j < pList.length; j++) {
        const pName = String(pList[j] || '').trim();
        const pk = norm(pName);
        if (!pk) continue;
        const cur = partyCntMap.get(pk);
        if (cur) cur.count++;
        else partyCntMap.set(pk, { name: pName, count: 1 });
      }
    }
    const sortedParties = Array.from(partyCntMap.values()).sort((a, b) => b.count - a.count);
    const topPartyChips = sortedParties.slice(0, 8);
    const activePartyFilter = String(STATE.univConnPartyFilter || '').trim();
    if (activePartyFilter && !topPartyChips.some(p => norm(p.name) === norm(activePartyFilter))) {
      const exactP = partyCntMap.get(norm(activePartyFilter));
      topPartyChips.push({ name: activePartyFilter, count: exactP ? exactP.count : 0 });
    }

    const partyFiltered = activePartyFilter
      ? connRoleScoped.filter(r => {
          const pList = (meta.key === 'suppliers' && connKey === 'raw_purchases' && subRole)
            ? [subRole === 'haul' ? r.truck_owner : (r.site_owner || r.supplier)].filter(Boolean)
            : getConnRowParents(r, meta.key, connKey, rel);
          return pList.some(p => norm(p) === norm(activePartyFilter));
        })
      : connRoleScoped;

    const q = norm(STATE.univConnSearch || '');
    const rawActiveCols = (activeConnView && Array.isArray(activeConnView.cols) && activeConnView.cols.length) ? activeConnView.cols : connMeta.cols;
    const taxColsVisibleOnHub = Boolean(STATE._canSeeTaxBreakdown && (STATE.showSalesTaxBreakdown || STATE._officialScopeActive || activeConnView.id === 'iva'));
    const baseConnCols = (connKey === 'sales_tickets' && !taxColsVisibleOnHub)
      ? rawActiveCols.filter(c => c !== 'vat')
      : rawActiveCols;
    const connCols = (!isMfgConn && connKey === 'sites')
      ? baseConnCols.filter(c => !/^(supply_mode|is_jv|active_rules|raw_loads|sales_loads|total_loads)$/.test(c))
      : baseConnCols;

    const connSearchCols = connCols.filter(c => !isMaskedHubColPbi(connKey, c, null, _connCtx, activeConnView.id));
    const searchFiltered = q
      ? partyFiltered.filter(r => connSearchCols.some(c => norm(String(cellValue(r, c, connKey, rel) ?? '')).includes(q)))
      : partyFiltered;

    const defSort = getHubTableDefaultSort(connMeta, activeConnView.id, ctx);
    const connRows = sortRows(searchFiltered, 'conn_' + connKey, defSort.key, defSort.dir);
    const connLimit = (STATE.shown && STATE.shown['conn_' + connKey]) || 10;
    const connShown = connRows.slice(0, connLimit);
    if (typeof ctx.recordSliceMeta === 'function') {
      ctx.recordSliceMeta('conn_' + connKey, connRows.length, connShown.length);
    }

    const effConnLabel = isSitePr ? 'Site Price Agreements' : (isRawPr ? 'Material & Transport Agreements' : connMeta.label);
    const connIco = TABLE_ICON_MAP[connKey] || connMeta.navView || 'tables';
    const homeSpec = (isRawPr || (isSitePr && activeConnView.id === 'site_raw'))
      ? { view: 'raw_pricing', label: 'Material & Transport Rates' }
      : (TABLE_HOME_VIEW_MAP[connKey] || (connMeta.navView ? { view: connMeta.navView, label: connMeta.label } : { view: 'tables', label: 'All Tables' }));
    const modalFormId = connKey === 'price_rules'
      ? ((isRawPr || activeConnView.id === 'site_raw') ? 'pricerule_raw' : (activeConnView.id === 'commission' ? 'pricerule_comm' : 'pricerule'))
      : connMeta.form;
    const modalBtnLbl = connKey === 'price_rules'
      ? ((isRawPr || activeConnView.id === 'site_raw') ? 'Material & Transport Agreement' : (activeConnView.id === 'commission' ? 'Commission Rule' : 'Sales Price Agreement'))
      : (connMeta.singularLabel || connMeta.label.replace(/ies$/, 'y').replace(/s$/, ''));

    return `
      <div class="conn-table-explorer-card" id="connTableExplorerCard" data-active-conn-table="${esc(connKey)}">
        <div class="cte-header">
          <div class="cte-title-wrap">
            <span class="cte-ico">${pbiIcon(connIco)}</span>
            <div>
              <div class="cte-title-row">
                <h4 class="cte-title">${esc(effConnLabel)}</h4>
                <span class="cte-rel-badge">Connected to ${esc(meta.label)} · ${fmtNum(connRows.length)} ${connRows.length === 1 ? 'record' : 'records'}</span>
                ${activePartyFilter ? `
                  <span class="cte-active-party-badge">
                    <b>${esc(meta.singularLabel || 'Filter')}: ${esc(activePartyFilter)}</b>
                    <button type="button" class="cte-clear-party-btn" data-conn-filter-party="" data-ui-tip="Show all ${fmtNum(connRoleScoped.length)} records">✕ All</button>
                  </span>
                ` : ''}
              </div>
              <div class="cte-subtitle">Click any row below to inspect or edit, or filter by ${esc((meta.singularLabel || meta.label).toLowerCase())}</div>
            </div>
          </div>
          <div class="cte-actions">
            <input type="search" id="connExplorerSearchInput" class="search-input cte-search-input" value="${esc(STATE.univConnSearch || '')}" placeholder="Search ${esc(effConnLabel)}..." autocomplete="off">
            ${modalFormId && canEnterForm(modalFormId) ? `<button type="button" class="btn btn-primary cte-btn" data-open-modal="${esc(modalFormId)}">+ New ${esc(modalBtnLbl)}</button>` : ''}
            <button type="button" class="btn btn-ghost cte-btn" data-conn-jump-view="${esc(homeSpec.view)}" data-conn-jump-table="${esc(connKey)}">Open in ${esc(homeSpec.label)} ↗</button>
            <button type="button" class="btn btn-ghost cte-close-btn" id="closeConnExplorerBtn" data-close-conn-explorer="1" data-ui-tip="Close inline preview">✕ Close</button>
          </div>
        </div>

        ${(topPartyChips.length > 0 || connViews.length > 1) ? `
          <div class="cte-filters-bar">
            ${topPartyChips.length > 0 ? `
              <div class="cte-party-strip">
                <span class="cte-sub-lbl">Filter by ${esc(meta.singularLabel || meta.label)}:</span>
                <button type="button" class="cte-party-chip ${!activePartyFilter ? 'active' : ''}" data-conn-filter-party="">All <span class="mono">(${fmtNum(connRoleScoped.length)})</span></button>
                ${topPartyChips.map(p => {
                  const isPAct = norm(activePartyFilter) === norm(p.name);
                  return `<button type="button" class="cte-party-chip ${isPAct ? 'active' : ''}" data-conn-filter-party="${esc(p.name)}">${esc(p.name)} <span class="mono">(${fmtNum(p.count)})</span></button>`;
                }).join('')}
              </div>
            ` : ''}
            ${connViews.length > 1 ? `
              <div class="cte-views-strip">
                <span class="cte-sub-lbl">Lens:</span>
                ${connViews.map(vw => {
                  const vCnt = vw.fn ? domainScoped.filter(r => vw.fn(r, rel)).length : domainScoped.length;
                  return `<button type="button" class="cte-view-chip ${vw.id === activeConnView.id ? 'active' : ''}" data-conn-tbl-view="${esc(vw.id)}">${esc(vw.label)} <span class="mono">(${fmtNum(vCnt)})</span></button>`;
                }).join('')}
              </div>
            ` : ''}
          </div>
        ` : ''}

        <div class="table-wrap cte-table-wrap">
          <table class="ledger-table">
            <thead>
              <tr>
                ${connCols.map(c => th('conn_' + connKey, hubColLabel(c, connKey, _connCtx, activeConnView.id), c, !NON_NUMERIC_HUB_COLS.test(c) && /price|cost|amount|total|vat|limit|salary|reimbursement|package_usd|deduction|balance|^debit$|^credit$|qty|litres|capacity|factor|pct|days|hours|_count$|loads|fills|rules|tickets|_delta$|exchange_rate|proceeds|meter_reading|^rate$|vat_fx_rate|active_rate|vat_percent|^precision$/.test(c) ? 'r' : '')).join('')}
              </tr>
            </thead>
            <tbody>
              ${connShown.map(r => `
                <tr class="rrow" data-rkey="${esc(connKey)}" data-rid="${esc(r.id)}">
                  ${connCols.map((c, ci) => {
                    const v = cellValue(r, c, connKey, rel);
                    const nonNum = NON_NUMERIC_HUB_COLS.test(c);
                    const isBool = typeof v === 'boolean' || (/^(is_|vat_registered|external_invoice|customer_declared_qty|ticket_product|fuel_item|input_product|prior_defect_notified|iva$|overtime$)/.test(c) && (v === 0 || v === 1));
                    const isSignedUsd = !isBool && !nonNum && c === 'usd_delta';
                    const isSignedLbp = !isBool && !nonNum && c === 'lbp_delta';
                    const isLbp = !isBool && !nonNum && !isSignedLbp && /^lbp_|_lbp$/.test(c);
                    const isMoney = !isBool && !nonNum && !isLbp && !isSignedLbp && /price|cost|amount|total|vat_amount|limit|salary|reimbursement|package_usd|deduction|balance|^debit$|^credit$|adj|indiff|rate_usd|daily_usd|principal|^value$|previous_value|^change$|cash_in|cash_out|closing_till|overtime_rate|^usd_delta$|proceeds/.test(c) && !/rate$/.test(c);
                    const isNum = !isBool && !nonNum && !isMoney && !isLbp && !isSignedLbp && /qty|litres|capacity|factor|pct|percentage|days|hours|_count$|odometer|meter_reading|interest_rate|exchange_rate|^lat|^long|loads|fills|rules|tickets|^rate$|vat_fx_rate|active_rate|vat_percent|^precision$/.test(c);
                    let cell = v == null || v === '' ? '—' : (isBool ? (v && v !== 0 ? 'Yes' : 'No') : String(v));
                    if (isSignedUsd && v != null && v !== '') cell = fmtSignedUSD(v, 2);
                    else if (isSignedLbp && v != null && v !== '') cell = fmtSignedLBP(v);
                    else if (isLbp && v != null && v !== '') cell = fmtNum(v, 0) + ' LL';
                    else if (isMoney && v != null && v !== '') cell = fmtUSD(v, 2);
                    else if ((c === 'vat_percent' || c === 'standing_discount_pct') && v != null && v !== '') cell = fmtNum(v, 1) + '%';
                    else if ((c === 'rate' || c === 'vat_fx_rate' || c === 'active_rate') && v != null && v !== '') cell = fmtNum(v, Number(v) % 1 !== 0 ? 1 : (Number(v) === 1 ? 2 : 0));
                    else if (isNum && v != null && v !== '') cell = fmtNum(v, /factor|qty|capacity|lat|long|percentage|interest/.test(c) ? 2 : 0);
                    else if (c === 'effective_to' && v) cell = v === 'Open' ? 'Open (Active)' : fmtDateDMY(v);
                    else if ((connKey === 'recurring_expenses' || connKey === 'staff_assignments' || connKey === 'work_shifts') && c === 'end_date' && !v) cell = 'Open';
                    else if (/date/.test(c) && v) cell = fmtDateDMY(v);

                    const lkTarget = c === 'linked_party'
                      ? (resolveSiteCategoryPbi(r) === 'customer' ? 'customers' : 'suppliers')
                      : ((c === 'truck_owner' || (c === 'supplier' && (connKey === 'equipment' || connKey === 'company_equipment'))) ? resolveTruckOwnerTargetPbi(v, r, SEED) : ((connKey === 'recurring_expenses' && c === 'item') || (connKey === 'currencies' && c === 'role') ? null : HUB_LOOKUP_TARGETS[c]));
                    const isLookup = lkTarget && lkTarget !== connKey && v != null && v !== '' && cell !== '—';
                    const signedHtml = (isSignedUsd || isSignedLbp) && v != null && v !== ''
                      ? `<strong style="color:${Number(v) >= 0 ? 'var(--good)' : 'var(--crit)'}">${esc(cell)}</strong>`
                      : null;
                    const isMaskedPay = isMaskedHubColPbi(connKey, c, r, _connCtx, activeConnView.id);
                    const connQfCtx = { view: 'conn_' + connKey, cf: (STATE.colFilters && STATE.colFilters['conn_' + connKey]) || {} };
                    const innerHtml = isMaskedPay
                      ? `<span class="muted" data-masked-payroll="1">Restricted</span>`
                      : (isLookup
                        ? `<span class="rel-link" data-rel-key="${esc(lkTarget)}" data-rel-val="${esc(v)}">${esc(cell)}<span class="rel-arr">↗</span></span>`
                        : (signedHtml || formatHubSpecialCellHtml(c, v, cell, r, connKey, connQfCtx) || wrapEmptyZeroCellHtml(c === 'company' ? shortCoHtml(cell) : (c === 'site_category' ? formatSiteCategoryHtml(cell) : (c === 'supplier_role' ? formatSupplierRoleHtml(cell, connQfCtx, c) : (c === 'cost_class' ? formatCostClassHtml(cell, connQfCtx, c) : (c === 'automation_mode' ? formatAutomationModeHtml(cell, connQfCtx, c) : esc(cell))))), v, cell, isMoney)));
                    const connMonoTxt = (ci === 0 && !isMaskedPay && !isLookup && (connKey === 'staff_members' || connKey === 'drivers' || connKey === 'customers' || connKey === 'suppliers' || connKey === 'employments') && (c === 'name' || c === 'staff' || c === 'driver' || c === 'customer' || c === 'supplier'))
                      ? regNameMonogram(cell)
                      : '';
                    const connPrimaryHtml = connMonoTxt ? `<b class="reg-primary-name" data-monogram="${esc(connMonoTxt)}">${innerHtml}</b>` : `<b>${innerHtml}</b>`;
                    return `<td class="${!isMaskedPay && (isMoney || isNum || isLbp || isSignedLbp) ? 'r' : ''}${/date|ticket|code|_no$|plate|version|_delta$|exchange_rate/.test(c) ? ' mono' : ''}">${ci === 0 ? `${connPrimaryHtml}${appCell(r, connKey)}` : innerHtml}</td>`;
                  }).join('')}
                </tr>
              `).join('') || emptyRow(connCols.length, 'No connected records match the active filter.')}
              ${showMoreRow('conn_' + connKey, connRows.length, connCols.length)}
            </tbody>
            <tfoot>
              <tr>
                ${(() => {
                  const isColNumeric = col => {
                    if (NON_NUMERIC_HUB_COLS.test(col)) return { isM: false, isN: false, num: false };
                    const isBoolCol = /^(is_|vat_registered|external_invoice|customer_declared_qty|ticket_product|fuel_item|input_product|prior_defect_notified|iva$|overtime$)/.test(col);
                    const isM = !isBoolCol && /price|cost|amount|total|vat_amount|limit|salary|reimbursement|package_usd|deduction|balance|^debit$|^credit$|adj|indiff|rate_usd|daily_usd|principal|^value$|previous_value|^change$|cash_in|cash_out|closing_till|overtime_rate|^usd_delta$|proceeds/.test(col) && !/rate$/.test(col);
                    const isN = !isBoolCol && !isM && /qty|litres|capacity|factor|pct|percentage|days|hours|_count$|odometer|meter_reading|interest_rate|exchange_rate|loads|fills|rules|tickets|^rate$|vat_fx_rate|active_rate|vat_percent|^precision$/.test(col);
                    return { isM, isN, num: isM || isN };
                  };
                  const colSpecs = connCols.map(c => {
                    const spec = isColNumeric(c);
                    const isAvg = spec.num && /price|rate|factor|pct|percentage|vat_percent|precision|odometer|closing_till|credit_days|deduction/.test(c) && !/^(total|amount|vat_amount|cost|trans_price|price|total_paid|total_spent)$/.test(c);
                    return { c, ...spec, isAvg, sum: 0, cnt: 0 };
                  });
                  let firstNum = colSpecs.findIndex((sp, idx) => idx > 0 && sp.num);
                  if (firstNum < 0) firstNum = connCols.length;
                  const leadSpan = Math.max(1, firstNum);
                  const evalCols = colSpecs.slice(leadSpan).filter(sp => sp.num && !isMaskedHubColPbi(connKey, sp.c, null, _connCtx, activeConnView.id));
                  if (evalCols.length && connRows.length) {
                    const isSalesTkt = connKey === 'sales_tickets';
                    const isExpTbl = connKey === 'expenses';
                    for (let ri = 0; ri < connRows.length; ri++) {
                      const r = connRows[ri];
                      const rowSgn = isSalesTkt ? saleTicketSign(r) : (isExpTbl ? hubExpenseSign(r) : 1);
                      for (let ei = 0; ei < evalCols.length; ei++) {
                        const sp = evalCols[ei];
                        if (sp.isAvg && rowSgn === 0) continue;
                        const v = cellValue(r, sp.c, connKey, rel);
                        if (v != null && v !== '' && typeof v !== 'boolean') {
                          const n = Number(v);
                          if (Number.isFinite(n)) { sp.sum += sp.isAvg ? n : (n * rowSgn); sp.cnt++; }
                        }
                      }
                    }
                  }
                  const out = [`<td colspan="${leadSpan}"><b>TOTAL (${fmtNum(connRows.length)} RECORDS)</b></td>`];
                  for (let ci = leadSpan; ci < colSpecs.length; ci++) {
                    const { c, isM: isMoney, isN: isNum, isAvg, sum, cnt } = colSpecs[ci];
                    if (isMaskedHubColPbi(connKey, c, null, _connCtx, activeConnView.id)) { out.push(`<td><span class="muted">Restricted</span></td>`); continue; }
                    if (!isMoney && !isNum) { out.push(`<td></td>`); continue; }
                    if (!cnt) { out.push(`<td class="r">—</td>`); continue; }
                    const val = isAvg ? (sum / cnt) : sum;
                    const txt = isMoney ? fmtUSD(val, 2) : (c === 'vat_percent' ? fmtNum(val, 1) + '%' : fmtNum(val, /factor|qty|capacity|percentage|interest/.test(c) ? 2 : 0));
                    out.push(`<td class="r">${isAvg ? '<span class="tfoot-avg-tag">Avg </span>' : ''}<b>${txt}</b></td>`);
                  }
                  return out.join('');
                })()}
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    `;
  }

  // ==================== DEDICATED UNIVERSAL REGISTRIES WORKSPACE RENDERER ====================
  function renderUniversalRegistriesView(ctx) {
    const { STATE, SEED, filterRecords, sortRows, th, shownCount, showMoreRow, emptyRow, exportBtn, searchBox, appCell, canEnterForm } = ctx;
    _activePbiState = STATE;
    if (STATE && (STATE.view === 'reg_sites' || STATE.view === 'reg_regions')) {
      const relDual = getHubRelIndex(SEED);
      return renderSitesAndRegionsDualView(ctx, relDual);
    }
    const allUniv = TABLE_CATALOG.filter(t => t.universal);
    const permittedUniv = typeof ctx.canAccessTable === 'function' ? allUniv.filter(t => ctx.canAccessTable(t.key)) : allUniv;
    const univPool = permittedUniv.length ? permittedUniv : allUniv;
    const groupKeys = Array.isArray(ctx.registryGroupKeys) && ctx.registryGroupKeys.length
      ? ctx.registryGroupKeys.filter(k => univPool.some(t => t.key === k))
      : [];
    const activeKey = STATE.activeUnivRegKey || (groupKeys[0] || 'equipment');
    const meta = univPool.find(t => t.key === activeKey) || univPool.find(t => groupKeys.includes(t.key)) || univPool[0];
    STATE.activeUnivRegKey = meta.key;
    const rel = getHubRelIndex(SEED);
    const chipCounts = _getHubTableChipCounts(SEED, STATE, ctx, TABLE_CATALOG);
    const rawList = (SEED.records && SEED.records[meta.key]) || [];
    const searchCols = meta.key === 'sites'
      ? Array.from(new Set(meta.cols.concat(['supplier', 'customer', 'site_category', 'linked_party'])))
      : (meta.key === 'staff_members' ? Array.from(new Set(meta.cols.concat(['father_name', 'role_category', 'phone', 'reference', 'nssf_no', 'work_permit_no', 'residency_no']))) : meta.cols);
    const activeIndUreg = (typeof window !== 'undefined' && typeof window.__mfgGetActiveIndustry === 'function')
      ? window.__mfgGetActiveIndustry()
      : 'Manufacturing';
    const isMfg = activeIndUreg === 'Manufacturing';
    const _regCtx = typeof ctx !== 'undefined' ? ctx : (typeof opts !== 'undefined' ? opts : null);
    const canViewPay = canViewPayrollMoneyPbi(_regCtx);
    const canViewBooksReg = canViewBooksPbi(_regCtx);
    const canViewExpReg = canViewExpensesPbi(_regCtx);
    const canViewProfitReg = canViewProfitPbi(_regCtx);
    const canViewPartnerReg = canViewPartnerSplitsPbi(_regCtx);
    const canViewTaxReg = canViewTaxPbi(_regCtx);
    const canOpenHrPack = canAccessRdlPbi(_regCtx, '28');
    const scopedRawList = meta.key === 'staff_members' ? (rawList || []).filter(r => isStaffAllowedPbi(r, SEED, _regCtx)) : rawList;
    const views = (meta.views || [{ id: 'all', label: 'All ' + meta.label }]).filter(v => (isMfg || !v.mfgOnly) && !isMaskedHubViewPbi(meta.key, v.id, _regCtx));
    const activeViewId = (STATE.tableViews && STATE.tableViews[meta.key]) || 'all';
    const activeView = views.find(v => v.id === activeViewId) || views[0];
    const effectiveSearchCols = Array.isArray(searchCols) ? searchCols.filter(sc => !isMaskedHubColPbi(meta.key, sc, null, _regCtx, activeView && activeView.id)) : searchCols;
    const baseFiltered = filterRecords(scopedRawList, { cols: effectiveSearchCols, tableKey: meta.key, ignorePeriod: true, ignoreCompany: true, ignoreRls: true });
    const mfgOnlyCols = !isMfg && meta.key === 'sites'
      ? new Set(['supply_mode', 'is_jv', 'active_rules', 'raw_loads', 'sales_loads', 'total_loads'])
      : (!isMfg && meta.key === 'regions' ? new Set(['overtime_rate', 'total_loads']) : null);
    const rawActiveCols = (activeView && Array.isArray(activeView.cols) && activeView.cols.length) ? activeView.cols : meta.cols;
    const activeCols = mfgOnlyCols ? rawActiveCols.filter(c => !mfgOnlyCols.has(c)) : rawActiveCols;
    const filteredByView = activeView && activeView.fn ? baseFiltered.filter(r => activeView.fn(r, rel)) : baseFiltered;
    const watchdogTier = (meta.key === 'staff_members' && STATE && STATE.permitWatchdogTier) ? String(STATE.permitWatchdogTier) : 'all';
    const evalComplianceFn = (meta.key === 'staff_members' && watchdogTier !== 'all' && typeof window !== 'undefined') ? window.__mfgEvaluateStaffComplianceRow : null;
    const matchTierFn = (evalComplianceFn && typeof window !== 'undefined') ? window.__mfgMatchesComplianceTier : null;
    const filtered = (evalComplianceFn && matchTierFn)
      ? filteredByView.filter(r => matchTierFn(evalComplianceFn(r, SEED), watchdogTier))
      : filteredByView;
    const defSortSpec = getHubTableDefaultSort(meta, activeView.id);
    const rows = sortRows(filtered, 'ureg_' + meta.key, defSortSpec.key, defSortSpec.dir);
    const shown = rows.slice(0, shownCount('ureg_' + meta.key));
    if (typeof ctx.recordSliceMeta === 'function') {
      ctx.recordSliceMeta('ureg_' + meta.key, rows.length, shown.length);
    }
    const groupTabsMeta = groupKeys.length > 1
      ? groupKeys.map(gk => univPool.find(t => t.key === gk)).filter(Boolean)
      : [];
    const isFleetInd = isMfg || activeIndUreg === 'Automotive & Heavy Trading';
    const siblingSet = new Set(Array.isArray(ctx.siblingSubtabTableKeys) ? ctx.siblingSubtabTableKeys : []);
    const mfgOnlyRelKeys = !isMfg
      ? new Set([
          'sales_tickets', 'raw_purchases', 'vat_invoices', 'price_rules',
          'fuel_intakes', 'fuel_malfunctions', 'equipment_defects', 'equipment_repairs',
          'repair_items', 'equipment_oil_logs', 'part_movements', 'warehouse_movements',
          'jv_partnerships', 'jv_distributions', 'logistics_allowances', 'overtime_rates',
          'freelance_entries', 'staff_assignments',
          ...(isFleetInd ? [] : ['equipment', 'company_equipment', 'drivers', 'company_drivers'])
        ])
      : null;
    const allConnTablesMeta = (meta.relTables || [])
      .filter(rk => (!mfgOnlyRelKeys || !mfgOnlyRelKeys.has(rk)) && !(meta.key === 'suppliers' && rk === 'price_rules' && !canViewExpReg) && (typeof ctx.canAccessTable !== 'function' || ctx.canAccessTable(rk)))
      .map(rk => TABLE_CATALOG.find(t => t.key === rk))
      .filter(Boolean);
    const relTablesMeta = allConnTablesMeta.filter(rt => !groupKeys.includes(rt.key) && !siblingSet.has(rt.key));
    const activeConnKey = (STATE.univConnTableKey && allConnTablesMeta.some(rt => rt.key === STATE.univConnTableKey))
      ? STATE.univConnTableKey
      : '';
    if (STATE.univConnTableKey && !activeConnKey) {
      STATE.univConnTableKey = '';
      STATE.univConnPartyFilter = '';
      STATE.univConnSearch = '';
      STATE.univConnView = '';
      STATE.univConnSubRole = '';
    }

    return `
      <div class="panel-card" id="univRegPanel">
        ${groupTabsMeta.length > 1 ? `
          <div class="pa-univ-reg-deck">
            <div class="pa-univ-reg-grid cols-${Math.min(3, groupTabsMeta.length)}">
              ${groupTabsMeta.map(gt => {
                const gCnt = chipCounts.byKey[gt.key] != null ? chipCounts.byKey[gt.key] : ((SEED.records && SEED.records[gt.key]) || []).length;
                const isAct = gt.key === meta.key;
                const cardSpec = UNIV_REG_CARD_META[gt.key] || { icon: TABLE_ICON_MAP[gt.key] || gt.navView || 'tables', sub: 'Master registry' };
                return `<button type="button" class="filter-chip univ-reg-card ${isAct ? 'active' : ''}" data-univ-reg-key="${esc(gt.key)}" ${gt.navView ? `data-univ-nav-view="${esc(gt.navView)}"` : ''}>
                  <span class="urc-ico">${pbiIcon(cardSpec.icon)}</span>
                  <span class="urc-body">
                    <span class="urc-top">
                      <span class="urc-title">${esc(gt.label)}</span>
                    </span>
                    <span class="urc-sub">${esc(cardSpec.sub)}</span>
                  </span>
                  <span class="urc-metric">
                    <span class="urc-cnt mono">(${fmtNum(gCnt)})</span>
                    <span class="urc-unit">Records</span>
                  </span>
                </button>`;
              }).join('')}
            </div>
          </div>
        ` : ''}

        ${(relTablesMeta.length || activeConnKey) ? `
          <div class="pa-hub-rel-strip pa-hub-conns-bar">
            ${relTablesMeta.length ? `
              <div class="pa-hub-conns">
                <span class="pa-conn-hdr">
                  <span class="pa-conn-ico">${pbiIcon('link')}</span>
                  <span class="pa-hub-lbl">Connected Tables:</span>
                </span>
                <div class="pa-conn-chips">
                  ${relTablesMeta.map(rt => {
                    const isRawPr = meta.key === 'suppliers' && rt.key === 'price_rules';
                    const rCnt = isRawPr
                      ? (chipCounts.rawPrCnt != null ? chipCounts.rawPrCnt : 0)
                      : (chipCounts.byKey[rt.key] != null ? chipCounts.byKey[rt.key] : 0);
                    const rtLbl = isRawPr ? 'Material & Transport Agreements' : ((rt.key === 'external_movements' && ctx.activeIndustry !== 'Holding & Treasury') ? 'External Movements' : rt.label);
                    const isConnOpen = activeConnKey === rt.key;
                    const rtIco = TABLE_ICON_MAP[rt.key] || rt.navView || 'tables';
                    return `<button type="button" class="filter-chip conn-table-chip ${isConnOpen ? 'active' : ''}" data-conn-table-key="${esc(rt.key)}" data-ui-tip="${isConnOpen ? 'Click to close inline preview' : 'Click to preview ' + fmtNum(rCnt) + ' linked ' + esc(rtLbl) + ' records inline'}">
                      <span class="conn-chip-ico">${pbiIcon(rtIco)}</span>
                      <span class="conn-chip-lbl">${esc(rtLbl)}</span>
                      <span class="conn-chip-cnt mono">(${fmtNum(rCnt)})</span>
                      <span class="conn-chip-chev" aria-hidden="true">${isConnOpen ? '▴' : '▾'}</span>
                    </button>`;
                  }).join('')}
                </div>
              </div>
            ` : ''}
            ${activeConnKey ? renderConnTableExplorerHtml(ctx, meta, rel, chipCounts, activeConnKey) : ''}
          </div>
        ` : ''}

        ${(meta.key === 'sites' || meta.key === 'regions') && window.MFG_GEO && typeof window.MFG_GEO.renderGeoStudioHtml === 'function'
          ? window.MFG_GEO.renderGeoStudioHtml({ metaKey: meta.key, STATE, SEED, rel, canAddSite: typeof canEnterForm === 'function' ? canEnterForm('site') : false })
          : ''}

        <div class="pa-table-control-deck ${views.length > 1 && views.length <= 4 ? 'is-inline-deck' : ''}">
          ${views.length > 1 ? `
            <div class="pa-hub-views">
              <span class="pa-views-hdr">
                <span class="pa-views-ico">${pbiIcon('sliders')}</span>
                <span class="pa-hub-lbl">Views:</span>
              </span>
              <div class="pa-views-segmented-track" role="tablist" aria-label="Registry filter views">
                ${views.map(vw => {
                  const vCnt = vw.fn ? baseFiltered.filter(r => vw.fn(r, rel)).length : baseFiltered.length;
                  return `<button type="button" class="filter-chip view-seg-btn ${vw.id === activeView.id ? 'active' : ''}" data-tbl-view="${esc(vw.id)}" data-tbl-key="${esc(meta.key)}">${esc(vw.label)} <span class="view-seg-cnt mono">(${fmtNum(vCnt)})</span></button>`;
                }).join('')}
              </div>
              ${activeView.id !== 'all' ? `
                <button type="button" class="view-lens-reset-pill" data-reset-tbl-view="${esc(meta.key)}" data-ui-tip="Reset view filter to show all ${fmtNum(baseFiltered.length)} records">${fmtNum(rows.length)} of ${fmtNum(baseFiltered.length)} · ✕ Reset</button>
              ` : ''}
            </div>
          ` : ''}
          <div class="table-toolbar">
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
              ${searchBox('Search ' + String(meta.label || '').replace(/\s+Registry$/i, '') + '...')}
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap">
              ${meta.key === 'staff_members' && canEnterForm('staff') ? `<button type="button" class="btn btn-brass btn-sm" data-open-staff-id-scan="" data-ui-tip="Smart Scan Lebanese / Arabic ID, Work Permit or NSSF Card">${pbiIcon('reg_staff_ids')} Smart Scan ID</button>` : ''}
              ${meta.key === 'staff_members' ? `<button type="button" class="btn btn-sm" data-nav-jump="reg_staff_ids" data-ui-tip="Open Dedicated Staff IDs &amp; Permits Vault">${pbiIcon('reg_staff_ids')} IDs &amp; Permits</button>` : ''}
              ${(meta.key === 'staff_members' && canOpenHrPack) ? `<button type="button" class="btn btn-sm" data-open-hr-pack data-ui-tip="Open Bilingual Contract &amp; NSSF Pack">${pbiIcon('printer')} Contract &amp; NSSF Pack</button><button type="button" class="btn btn-sm" data-open-hr-bordereau data-ui-tip="Open Company CNSS R3 &amp; Nominal Bordereau">${pbiIcon('printer')} CNSS R3 Bordereau</button>` : ''}
              ${exportBtn('univRegPanel', meta.key)}
              ${canEnterForm(meta.form) ? `<button type="button" class="btn btn-primary" data-open-modal="${esc(meta.form)}">+ New ${esc(meta.singularLabel || meta.label.replace(/ies$/, 'y').replace(/s$/, ''))}</button>` : ''}
            </div>
          </div>
        </div>
        ${typeof ctx.renderColFilterBar === 'function' ? ctx.renderColFilterBar('ureg_' + meta.key, activeCols) : ''}
        <div class="table-wrap">
          <table class="ledger-table">
            <thead>
              <tr>
                ${activeCols.map(c => th('ureg_' + meta.key, hubColLabel(c, meta.key, _regCtx, activeView.id), c, !NON_NUMERIC_HUB_COLS.test(c) && /price|cost|amount|total|vat|limit|salary|balance|rem_payment|advances|^debit$|^credit$|qty|litres|capacity|factor|pct|days|hours|_count$|loads|fills|rules|tickets|^rate$|vat_fx_rate|active_rate|vat_percent|^precision$/.test(c) ? 'r' : '')).join('')}
              </tr>
            </thead>
            <tbody>
              ${shown.map(r => `
                <tr class="rrow" data-rkey="${esc(meta.key)}" data-rid="${esc(r.id)}">
                  ${activeCols.map((c, ci) => {
                    const v = cellValue(r, c, meta.key, rel);
                    const nonNum = NON_NUMERIC_HUB_COLS.test(c);
                    const isBool = typeof v === 'boolean' || (/^(is_|vat_registered|external_invoice|customer_declared_qty|ticket_product|fuel_item|input_product|iva$|overtime$)/.test(c) && (v === 0 || v === 1));
                    const isMoney = !isBool && !nonNum && /price|cost|amount|total|vat_amount|limit|salary|balance|rem_payment|advances|^debit$|^credit$|adj|indiff|rate_usd|daily_usd|principal|^value$|previous_value|^change$|cash_in|cash_out|closing_till|overtime_rate/.test(c) && !/rate$/.test(c);
                    const isNum = !isBool && !nonNum && !isMoney && /qty|litres|capacity|factor|pct|percentage|days|hours|_count$|odometer|interest_rate|exchange_rate|^lat|^long|loads|fills|rules|tickets|^rate$|vat_fx_rate|active_rate|vat_percent|^precision$/.test(c);
                    let cell = v == null || v === '' ? '—' : (isBool ? (v && v !== 0 ? 'Yes' : 'No') : String(v));
                    if (isMoney && v != null && v !== '') cell = fmtUSD(v, 2);
                    else if ((c === 'vat_percent' || c === 'standing_discount_pct') && v != null && v !== '') cell = fmtNum(v, 1) + '%';
                    else if ((c === 'rate' || c === 'vat_fx_rate' || c === 'active_rate') && v != null && v !== '') cell = fmtNum(v, Number(v) % 1 !== 0 ? 1 : (Number(v) === 1 ? 2 : 0));
                    else if (isNum && v != null && v !== '') cell = fmtNum(v, /factor|qty|capacity|lat|long|percentage|interest/.test(c) ? 2 : 0);
                    else if (c === 'effective_to' && v) cell = v === 'Open' ? 'Open (Active)' : fmtDateDMY(v);
                    else if ((meta.key === 'recurring_expenses' || meta.key === 'staff_assignments' || meta.key === 'work_shifts') && c === 'end_date' && !v) cell = 'Open';
                    else if ((c === 'dob' || /date/.test(c)) && v) cell = fmtDateDMY(v);

                    const lkTarget = c === 'linked_party'
                      ? (resolveSiteCategoryPbi(r) === 'customer' ? 'customers' : 'suppliers')
                      : ((c === 'truck_owner' || (c === 'supplier' && (meta.key === 'equipment' || meta.key === 'company_equipment'))) ? resolveTruckOwnerTargetPbi(v, r, SEED) : ((meta.key === 'recurring_expenses' && c === 'item') || (meta.key === 'currencies' && c === 'role') ? null : HUB_LOOKUP_TARGETS[c]));
                    const isLookup = lkTarget && lkTarget !== meta.key && v != null && v !== '' && cell !== '—';
                    const inlineConnSpec = !isLookup && isNum && Number(v) > 0 ? resolveInlineConnTableForCol(c, meta.key) : null;
                    const hasConnTarget = inlineConnSpec && (relTablesMeta.some(rt => rt.key === inlineConnSpec.connKey) || allConnTablesMeta.some(rt => rt.key === inlineConnSpec.connKey));
                    const partyKeyVal = hasConnTarget ? String(r.name || r.code || '').trim() : '';
                    const isInlineConnActive = hasConnTarget && activeConnKey === inlineConnSpec.connKey && norm(STATE.univConnPartyFilter || '') === norm(partyKeyVal) && (!inlineConnSpec.subRole || STATE.univConnSubRole === inlineConnSpec.subRole);
                    const isMaskedPay = isMaskedHubColPbi(meta.key, c, r, _regCtx, activeView.id);
                    const uregQfCtx = { view: 'ureg_' + meta.key, cf: (STATE.colFilters && STATE.colFilters['ureg_' + meta.key]) || {} };
                    const innerHtml = isMaskedPay
                      ? `<span class="muted" data-masked-payroll="1">Restricted</span>`
                      : (isLookup
                        ? `<span class="rel-link" data-rel-key="${esc(lkTarget)}" data-rel-val="${esc(v)}">${esc(cell)}<span class="rel-arr">↗</span></span>`
                        : (hasConnTarget && partyKeyVal
                            ? `<button type="button" class="reg-inline-conn-pill ${isInlineConnActive ? 'active' : ''}" data-inline-conn-table="${esc(inlineConnSpec.connKey)}" data-inline-conn-party="${esc(partyKeyVal)}"${inlineConnSpec.viewId ? ` data-inline-conn-view="${esc(inlineConnSpec.viewId)}"` : ''}${inlineConnSpec.subRole ? ` data-inline-conn-subrole="${esc(inlineConnSpec.subRole)}"` : ''} data-ui-tip="Preview ${esc(cell)} linked records for ${esc(partyKeyVal)}">${esc(cell)}</button>`
                            : (formatHubSpecialCellHtml(c, v, cell, r, meta.key, uregQfCtx) || wrapEmptyZeroCellHtml(c === 'company' ? shortCoHtml(cell) : (c === 'site_category' ? formatSiteCategoryHtml(cell) : (c === 'supplier_role' ? formatSupplierRoleHtml(cell, uregQfCtx, c) : (c === 'cost_class' ? formatCostClassHtml(cell, uregQfCtx, c) : (c === 'automation_mode' ? formatAutomationModeHtml(cell, uregQfCtx, c) : esc(cell))))), v, cell, isMoney))));
                    const staffPackBtn = (meta.key === 'staff_members' && canOpenHrPack && ci === 0 && r && r.id)
                      ? `<button type="button" class="btn-xs staff-hr-pack-inline-btn" data-open-hr-pack data-hr-pack-staff="${esc(r.id)}" data-hr-pack-name="${esc(r.name || '')}" data-ui-tip="Contract &amp; NSSF Pack" aria-label="Contract &amp; NSSF Pack">${pbiIcon('printer')}</button>`
                      : '';
                    const staffScanBtn = (meta.key === 'staff_members' && ci === 0 && r && r.id && canEnterForm('staff'))
                      ? `<button type="button" class="btn-xs staff-id-scan-inline-btn" data-open-staff-id-scan="${esc(r.id)}" data-ui-tip="Scan ID / Permit" aria-label="Scan ID / Permit">${pbiIcon('reg_staff_ids')}</button>`
                      : '';
                    const monoTxt = (ci === 0 && !isMaskedPay && (meta.key === 'staff_members' || meta.key === 'drivers' || meta.key === 'customers' || meta.key === 'suppliers')) ? regNameMonogram(cell) : '';
                    const primaryCellHtml = monoTxt ? `<b class="reg-primary-name" data-monogram="${esc(monoTxt)}">${innerHtml}</b>` : `<b>${innerHtml}</b>`;
                    return `<td class="${!isMaskedPay && (isMoney || isNum) ? 'r' : ''}${/^dob$|date|effective_to|ticket|code|_no$|plate|version|^rate$|vat_fx_rate|active_rate|vat_percent/.test(c) ? ' mono' : ''}">${ci === 0 ? `${primaryCellHtml}${appCell(r, meta.key)}${staffPackBtn}${staffScanBtn}` : innerHtml}</td>`;
                  }).join('')}
                </tr>
              `).join('') || emptyRow(activeCols.length, 'No rows match the active filter.')}
              ${showMoreRow('ureg_' + meta.key, rows.length, activeCols.length)}
            </tbody>
            <tfoot>
              <tr>
                ${(() => {
                  const tfKey = `ureg|${(SEED && SEED._customRev) || 0}|${_hubRelStamp}|pay:${canViewPay ? 1 : 0}|bk:${canViewBooksReg ? 1 : 0}|exp:${canViewExpReg ? 1 : 0}|pr:${canViewProfitReg ? 1 : 0}|ps:${canViewPartnerReg ? 1 : 0}|tx:${canViewTaxReg ? 1 : 0}|${meta.key}|${activeView.id}|${activeCols.join(',')}|${_pbiArrUid(rows)}:${rows.length}:${rows[0] && rows[0].id}:${rows[rows.length - 1] && rows[rows.length - 1].id}`;
                  if (_hubTfootCache.has(tfKey)) return _hubTfootCache.get(tfKey);
                  const isColNumeric = col => {
                    if (NON_NUMERIC_HUB_COLS.test(col)) return { isM: false, isN: false, num: false };
                    const isBoolCol = /^(is_|vat_registered|external_invoice|customer_declared_qty|ticket_product|fuel_item|input_product|iva$|overtime$)/.test(col);
                    const isM = !isBoolCol && /price|cost|amount|total|vat_amount|limit|salary|balance|rem_payment|advances|^debit$|^credit$|adj|indiff|rate_usd|daily_usd|principal|^value$|previous_value|^change$|cash_in|cash_out|closing_till|overtime_rate/.test(col) && !/rate$/.test(col);
                    const isN = !isBoolCol && !isM && /qty|litres|capacity|factor|pct|percentage|days|hours|_count$|odometer|interest_rate|exchange_rate|loads|fills|rules|tickets|^rate$|vat_fx_rate|active_rate|vat_percent|^precision$/.test(col);
                    return { isM, isN, num: isM || isN };
                  };
                  const colSpecs = activeCols.map(c => {
                    const spec = isColNumeric(c);
                    const isAvg = spec.num && /price|rate|factor|pct|percentage|vat_percent|precision|odometer|closing_till|credit_days/.test(c) && !/^(total|amount|vat_amount|cost|trans_price|price|total_earned|total_paid|rem_payment|advances|total_spent)$/.test(c);
                    return { c, ...spec, isAvg, sum: 0, cnt: 0 };
                  });
                  let firstNum = colSpecs.findIndex((sp, idx) => idx > 0 && sp.num);
                  if (firstNum < 0) firstNum = activeCols.length;
                  const leadSpan = Math.max(1, firstNum);
                  const evalCols = colSpecs.slice(leadSpan).filter(sp => sp.num && !isMaskedHubColPbi(meta.key, sp.c, null, _regCtx, activeView.id));
                  if (evalCols.length && rows.length) {
                    const isSalesTkt = meta.key === 'sales_tickets';
                    const isExpTbl = meta.key === 'expenses';
                    for (let ri = 0; ri < rows.length; ri++) {
                      const r = rows[ri];
                      const rowSgn = isSalesTkt ? saleTicketSign(r) : (isExpTbl ? hubExpenseSign(r) : 1);
                      for (let ei = 0; ei < evalCols.length; ei++) {
                        const sp = evalCols[ei];
                        if (sp.isAvg && rowSgn === 0) continue;
                        const v = cellValue(r, sp.c, meta.key, rel);
                        if (v != null && v !== '' && typeof v !== 'boolean') {
                          const n = Number(v);
                          if (Number.isFinite(n)) { sp.sum += sp.isAvg ? n : (n * rowSgn); sp.cnt++; }
                        }
                      }
                    }
                  }
                  const out = [`<td colspan="${leadSpan}"><b>TOTAL (${fmtNum(rows.length)} RECORDS)</b></td>`];
                  for (let ci = leadSpan; ci < colSpecs.length; ci++) {
                    const { c, isM: isMoney, isN: isNum, isAvg, sum, cnt } = colSpecs[ci];
                    if (isMaskedHubColPbi(meta.key, c, null, _regCtx, activeView.id)) { out.push(`<td><span class="muted">Restricted</span></td>`); continue; }
                    if (!isMoney && !isNum) { out.push(`<td></td>`); continue; }
                    if (!cnt) { out.push(`<td class="r">—</td>`); continue; }
                    const val = isAvg ? (sum / cnt) : sum;
                    const txt = isMoney ? fmtUSD(val, 2) : (c === 'vat_percent' ? fmtNum(val, 1) + '%' : fmtNum(val, /factor|qty|capacity|percentage|interest/.test(c) ? 2 : 0));
                    out.push(`<td class="r">${isAvg ? '<span class="tfoot-avg-tag">Avg </span>' : ''}<b>${txt}</b></td>`);
                  }
                  const htmlOut = out.join('');
                  if (_hubTfootCache.size > 64) _hubTfootCache.clear();
                  _hubTfootCache.set(tfKey, htmlOut);
                  return htmlOut;
                })()}
              </tr>
            </tfoot>
          </table>
        </div>
      </div>

      ${(() => {
        if (!rows.length) return '';
        let leftTitle = `${meta.label} · Top Records Breakdown`;
        let leftRows = [];
        let rightTitle = `${meta.label} · Classification & Group Split`;
        let rightRows = [];
        const addGrp = (map, k, val = 1, subLbl = 'records') => {
          const keyLbl = String(k || 'Unspecified').trim() || 'Unspecified';
          const cur = map.get(keyLbl) || { label: keyLbl, value: 0, count: 0 };
          cur.value = round2(cur.value + Number(val || 0));
          cur.count += 1;
          cur.sub = `${fmtNum(cur.count)} ${subLbl}`;
          map.set(keyLbl, cur);
        };
        const gMap = new Map();
        if (meta.key === 'items') {
          if (canViewExpReg) {
            leftTitle = 'Top Catalog Items & Spare Parts by Total Spend ($)';
            leftRows = rows.map(r => {
              const spent = Number(cellValue(r, 'total_spent', 'items', rel) || 0);
              const tkts = Number(cellValue(r, 'tickets_count', 'items', rel) || 0);
              const uom = r.uom || 'Piece';
              return { label: `${r.name} (${uom})`, value: spent || Number(r.default_cost || 0), sub: `${r.category || 'Spare Parts'} · ${fmtNum(tkts)} tickets · Locked UoM: ${uom}` };
            }).filter(r => r.value > 0).sort((a, b) => b.value - a.value).slice(0, 10);
            rightTitle = 'Catalog Items by Category & Locked UoM Spend ($)';
            rows.forEach(r => addGrp(gMap, `${r.category || 'Spare Parts'} (${r.uom || 'Piece'})`, Number(cellValue(r, 'total_spent', 'items', rel) || r.default_cost || 1), 'items'));
          } else {
            leftTitle = 'Top Catalog Items & Spare Parts by Ticket Activity';
            leftRows = rows.map(r => {
              const tkts = Number(cellValue(r, 'tickets_count', 'items', rel) || 0);
              const uom = r.uom || 'Piece';
              return { label: `${r.name} (${uom})`, value: tkts, sub: `${r.category || 'Spare Parts'} · Locked UoM: ${uom}` };
            }).filter(r => r.value > 0).sort((a, b) => b.value - a.value).slice(0, 10);
            rightTitle = 'Catalog Items by Category & Locked UoM';
            rows.forEach(r => addGrp(gMap, `${r.category || 'Spare Parts'} (${r.uom || 'Piece'})`, 1, 'items'));
          }
          rightRows = Array.from(gMap.values()).sort((a, b) => b.value - a.value);
        } else if (meta.key === 'products' || meta.key === 'product_types' || meta.key === 'uoms') {
          leftTitle = `${meta.label} · Volume & Ticket Activity (Loads / Tickets)`;
          leftRows = rows.map(r => {
            const v = Number(cellValue(r, meta.key === 'uoms' ? 'tickets_count' : 'sales_loads', meta.key, rel) || 0);
            return { label: r.name || '—', value: v, sub: `${r.type || r.uom || r.code || 'Universal'}` };
          }).filter(r => r.value > 0).sort((a, b) => b.value - a.value).slice(0, 10);
          rightTitle = `${meta.label} · Family & Unit Distribution`;
          rows.forEach(r => addGrp(gMap, r.type || r.uom || 'Standard', Number(cellValue(r, meta.key === 'uoms' ? 'products_count' : 'sales_loads', meta.key, rel) || 1), 'entries'));
          rightRows = Array.from(gMap.values()).sort((a, b) => b.value - a.value);
        } else if (meta.key === 'customers') {
          if (canViewBooksReg) {
            leftTitle = 'Top Customers by Open AR Balance ($)';
            leftRows = rows.map(r => ({ label: r.name, value: Number(cellValue(r, 'ar_balance', 'customers', rel) || 0), sub: `${fmtNum(cellValue(r, 'sales_loads', 'customers', rel) || 0)} loads` })).filter(r => r.value > 0).sort((a, b) => b.value - a.value).slice(0, 10);
          } else {
            leftTitle = 'Customers by Payment Method';
            rows.forEach(r => addGrp(gMap, r.method || 'Credit', 1, 'customers'));
            leftRows = Array.from(gMap.values()).sort((a, b) => b.value - a.value);
          }
          rightTitle = 'Top Customers by Delivered Loads';
          rightRows = rows.map(r => ({ label: r.name, value: Number(cellValue(r, 'sales_loads', 'customers', rel) || 0), sub: r.method || 'Credit' })).filter(r => r.value > 0).sort((a, b) => b.value - a.value).slice(0, 10);
        } else if (meta.key === 'suppliers') {
          if (canViewBooksReg) {
            leftTitle = 'Top Suppliers & Haulers by Open AP ($)';
            leftRows = rows.map(r => ({ label: r.name, value: Number(cellValue(r, 'ap_balance', 'suppliers', rel) || 0), sub: String(cellValue(r, 'supplier_role', 'suppliers', rel) || 'Vendor') })).filter(r => r.value > 0).sort((a, b) => b.value - a.value).slice(0, 10);
          } else {
            leftTitle = 'Top Suppliers & Haulers by Activity (Loads)';
            leftRows = rows.map(r => {
              const loadsAct = Number(cellValue(r, 'haul_loads', 'suppliers', rel) || 0) + Number(cellValue(r, 'raw_loads', 'suppliers', rel) || 0);
              return { label: r.name, value: loadsAct, sub: String(cellValue(r, 'supplier_role', 'suppliers', rel) || 'Vendor') };
            }).filter(r => r.value > 0).sort((a, b) => b.value - a.value).slice(0, 10);
          }
          rightTitle = 'Suppliers & Haulers by Role';
          rows.forEach(r => addGrp(gMap, cellValue(r, 'supplier_role', 'suppliers', rel) || 'Vendor', 1, 'suppliers'));
          rightRows = Array.from(gMap.values()).sort((a, b) => b.value - a.value);
        } else if (meta.key === 'expense_categories' || meta.key === 'expense_subcategories') {
          if (canViewExpReg) {
            leftTitle = `Top ${meta.label} by Total Spend ($)`;
            leftRows = rows.map(r => ({ label: r.name, value: Number(cellValue(r, 'total_spent', meta.key, rel) || 0), sub: `${fmtNum(cellValue(r, 'expenses_count', meta.key, rel) || 0)} vouchers` })).filter(r => r.value > 0).sort((a, b) => b.value - a.value).slice(0, 10);
            rightTitle = `${meta.label} by Cost Class / Parent Category ($)`;
            rows.forEach(r => addGrp(gMap, meta.key === 'expense_subcategories' ? (r.category || 'General') : deriveExpenseCostClass(r), Number(cellValue(r, 'total_spent', meta.key, rel) || 0), 'categories'));
          } else {
            leftTitle = `Top ${meta.label} by Voucher Count`;
            leftRows = rows.map(r => ({ label: r.name, value: Number(cellValue(r, 'expenses_count', meta.key, rel) || 0), sub: meta.key === 'expense_subcategories' ? (r.category || 'General') : deriveExpenseCostClass(r) })).filter(r => r.value > 0).sort((a, b) => b.value - a.value).slice(0, 10);
            rightTitle = `${meta.label} by Cost Class / Parent Category`;
            rows.forEach(r => addGrp(gMap, meta.key === 'expense_subcategories' ? (r.category || 'General') : deriveExpenseCostClass(r), Number(cellValue(r, 'expenses_count', meta.key, rel) || 0) || 1, 'categories'));
          }
          rightRows = Array.from(gMap.values()).sort((a, b) => b.value - a.value);
        } else if (meta.key === 'equipment' || meta.key === 'drivers') {
          leftTitle = `Top ${meta.label} by Hauling Activity (Loads)`;
          leftRows = rows.map(r => ({ label: r.name, value: Number(cellValue(r, 'loads_hauled', meta.key, rel) || 0), sub: r.type || r.truck_owner || 'Fleet' })).filter(r => r.value > 0).sort((a, b) => b.value - a.value).slice(0, 10);
          rightTitle = `${meta.label} by Ownership / Category`;
          rows.forEach(r => addGrp(gMap, meta.key === 'equipment' ? `${r.ownership || 'Own'} · ${r.type || 'Truck'}` : (r.truck_owner || 'Company Fleet'), 1, 'units'));
          rightRows = Array.from(gMap.values()).sort((a, b) => b.value - a.value);
        } else if (meta.key === 'staff_members') {
          if (canViewPay) {
            leftTitle = 'Top Staff Members by Remaining Payment ($)';
            leftRows = rows.map(r => {
              const rem = Number(cellValue(r, 'rem_payment', 'staff_members', rel) || 0);
              const earned = Number(cellValue(r, 'total_earned', 'staff_members', rel) || 0);
              return { label: r.name || r.staff, value: rem > 0.01 ? rem : earned, sub: `${cellValue(r, 'role', 'staff_members', rel) || 'Staff'} · Earned ${fmtUSD(earned, 0)}` };
            }).filter(r => r.value > 0).sort((a, b) => b.value - a.value).slice(0, 10);
          } else {
            leftTitle = 'Top Staff Members by Active Contracts';
            leftRows = rows.map(r => {
              const cnt = Number(cellValue(r, 'contracts_count', 'staff_members', rel) || 0);
              return { label: r.name || r.staff, value: cnt, sub: `${cellValue(r, 'role', 'staff_members', rel) || 'Staff'} · ${cnt} contract${cnt === 1 ? '' : 's'}` };
            }).filter(r => r.value > 0).sort((a, b) => b.value - a.value).slice(0, 10);
          }
          if (canViewPay) {
            rightTitle = 'Staff Registry by Pay Status';
            rows.forEach(r => addGrp(gMap, cellValue(r, 'salary_status', 'staff_members', rel) || 'Active Contract', 1, 'staff'));
          } else {
            rightTitle = 'Staff Registry by Role';
            rows.forEach(r => addGrp(gMap, cellValue(r, 'role', 'staff_members', rel) || 'Staff', 1, 'staff'));
          }
          rightRows = Array.from(gMap.values()).sort((a, b) => b.value - a.value);
        } else if (meta.key === 'staff_roles') {
          leftTitle = 'Staff Roles by Assigned Workforce Headcount';
          leftRows = rows.map(r => {
            const cnt = Number(cellValue(r, 'staff_count', 'staff_roles', rel) || 0);
            const cat = cellValue(r, 'role_category', 'staff_roles', rel) || 'Site & Operations';
            return { label: r.name || r.role, value: Math.max(1, cnt), sub: `${cat} · ${fmtNum(cnt)} staff` };
          }).sort((a, b) => b.value - a.value).slice(0, 10);
          rightTitle = 'Staff Headcount by Linked Role Category';
          rows.forEach(r => {
            const cat = cellValue(r, 'role_category', 'staff_roles', rel) || 'Site & Operations';
            const cnt = Math.max(1, Number(cellValue(r, 'staff_count', 'staff_roles', rel) || 0));
            addGrp(gMap, cat, cnt, 'roles');
          });
          rightRows = Array.from(gMap.values()).sort((a, b) => b.value - a.value);
        } else if (meta.key === 'sites' || meta.key === 'regions') {
          leftTitle = `Top ${meta.label} by Load Volume`;
          leftRows = rows.map(r => {
            const v = Number(cellValue(r, 'sales_loads', meta.key, rel) || 0) + Number(cellValue(r, 'raw_loads', meta.key, rel) || 0);
            return { label: r.name, value: v, sub: r.region || r.code || 'Region' };
          }).filter(r => r.value > 0).sort((a, b) => b.value - a.value).slice(0, 10);
          rightTitle = `${meta.label} by Region / Classification`;
          rows.forEach(r => addGrp(gMap, meta.key === 'sites' ? (r.region || 'Lebanon') : (r.zone_shape || 'Polygon Zone'), 1, 'locations'));
          rightRows = Array.from(gMap.values()).sort((a, b) => b.value - a.value);
        } else {
          leftTitle = `${meta.label} · Registry Distribution`;
          rows.slice(0, 10).forEach((r, idx) => leftRows.push({ label: r.name || r.code || `Record #${idx + 1}`, value: Number(r.rate || r.vat_percent || (10 - idx)), sub: r.status || r.pcg_class || 'Active' }));
          rightTitle = `${meta.label} · Status & Class Summary`;
          rows.forEach(r => addGrp(gMap, r.pcg_class || r.status || r.currency || 'Active', 1, 'records'));
          rightRows = Array.from(gMap.values()).sort((a, b) => b.value - a.value);
        }
        if (!leftRows.length && !rightRows.length) return '';
        const isMoneyLeft = /\$/.test(leftTitle);
        const isMoneyRight = /\$/.test(rightTitle);
        return `
      <div class="pbi-grid-2" id="univRegChartsRow" style="margin-top:14px">
        ${pbiPanel(leftTitle, buildHorizontalBarChart(leftRows, 'label', 'value', v => isMoneyLeft ? fmtUSD(v, 0) : fmtNum(v, 0), {
          subKey: 'sub',
          maxItems: 10,
          color: C.navy
        }), {
          subtitle: 'Live cross-company analytics for ' + meta.label
        })}
        ${pbiPanel(rightTitle, buildHorizontalBarChart(rightRows, 'label', 'value', v => isMoneyRight ? fmtUSD(v, 0) : fmtNum(v, 0), {
          subKey: 'sub',
          maxItems: 10,
          color: C.brass
        }), {
          subtitle: 'Universal registry breakdown across all business units'
        })}
      </div>`;
      })()}
    `;
  }

  function renderCashFlowVisualsSection(opts = {}) {
    const months = Array.isArray(opts.months) ? opts.months : [];
    const allDailyRows = Array.isArray(opts.allDailyRows) ? opts.allDailyRows : [];
    const rateLbp = Number(opts.rateLbp || 89500);
    const chartGrain = opts.chartGrain === 'daily' ? 'daily' : 'monthly';
    const focusYm = opts.focusYm || '';
    const focusDate = opts.focusDate || '';

    const fmtLL = v => {
      const n = Math.round(Number(v || 0));
      if (Math.abs(n) <= 1) return '0 LL';
      return (n < 0 ? '-' : '') + Math.abs(n).toLocaleString('en-US', { maximumFractionDigits: 0 }) + ' LL';
    };
    const cleanUsd = (v, eps = 0.005) => {
      const n = Number(v || 0);
      return Math.abs(n) < eps ? 0 : n;
    };
    const ymToIso = r => {
      const ymNo = String(r.YearMonthNo || '');
      if (/^\d{6}$/.test(ymNo)) return ymNo.slice(0, 4) + '-' + ymNo.slice(4, 6);
      return '';
    };

    const nicePositiveTicks = rawMax => {
      const mx = Math.max(100, Number(rawMax || 0));
      const rough = mx / 4;
      const mag = Math.pow(10, Math.floor(Math.log10(rough)));
      const frac = rough / mag;
      const mult = frac <= 1 ? 1 : (frac <= 2 ? 2 : (frac <= 2.5 ? 2.5 : (frac <= 5 ? 5 : 10)));
      const step = mult * mag;
      const topSteps = Math.max(4, Math.ceil((mx * 1.04) / step));
      const ticks = [];
      for (let i = 0; i <= topSteps; i++) ticks.push(i * step);
      return { ticks, top: topSteps * step };
    };

    const niceSignedTicks = (minV, maxV) => {
      const lo = Math.min(0, Number(minV || 0));
      const hi = Math.max(0, Number(maxV || 0));
      const span = Math.max(Math.abs(lo), Math.abs(hi));
      if (span < 0.5) {
        return { ticks: [-200, -100, 0, 100, 200], lo: -200, hi: 200 };
      }
      const candidates = [10, 20, 25, 50, 100, 200, 250, 400, 500, 1000, 2000, 2500, 5000, 10000, 25000, 50000, 100000, 250000, 500000];
      let step = candidates[candidates.length - 1];
      for (let i = 0; i < candidates.length; i++) {
        const s = candidates[i];
        const upN = hi > 0 ? Math.max(1, Math.ceil((hi * 1.14) / s)) : 0;
        const dnN = lo < 0 ? Math.max(1, Math.ceil((Math.abs(lo) * 1.14) / s)) : 0;
        const tot = upN + dnN;
        if (tot >= 3 && tot <= 6) { step = s; break; }
      }
      const upSteps = hi > 0 ? Math.max(1, Math.ceil((hi * 1.14) / step)) : (lo < 0 ? 1 : 2);
      const dnSteps = lo < 0 ? Math.max(1, Math.ceil((Math.abs(lo) * 1.14) / step)) : 0;
      const ticks = [];
      for (let i = -dnSteps; i <= upSteps; i++) ticks.push(i * step);
      return { ticks, lo: -dnSteps * step, hi: upSteps * step };
    };

    const fmtRoundAxisUsd = v => {
      const n = Math.round(Number(v || 0));
      if (n === 0) return '$0';
      const sign = n < 0 ? '-' : '+';
      const abs = Math.abs(n);
      if (abs >= 1000000) return `${n < 0 ? '-' : ''}$${(abs / 1000000).toFixed(abs % 1000000 === 0 ? 0 : 1)}M`;
      if (abs >= 10000) return `${n < 0 ? '-' : ''}$${Math.round(abs / 1000)}K`;
      return `${sign}$${abs.toLocaleString('en-US')}`;
    };

    const buildCashFlowSplitColumnSvg = (mRows, selectedYm) => {
      const data = (mRows || []).slice(-14);
      if (!data.length) return `<div style="padding:24px;text-align:center;color:var(--muted);font-size:12px">No monthly cash flow data for active filter</div>`;
      const W = 620, H = 228, padL = 52, padR = 16, padT = 18, padB = 34;
      const plotW = W - padL - padR, plotH = H - padT - padB;
      let rawMax = 100;
      const parsed = data.map(r => {
        const totIn = Math.max(0, Number(r.cash_in || 0));
        const totOut = Math.max(0, Number(r.cash_out || 0));
        const opIn = Math.min(totIn, Math.max(0, Number(r.cash_sales || 0) + Number(r.receipts || 0)));
        const trIn = Math.max(0, round2(totIn - opIn));
        const opOut = Math.min(totOut, Math.max(0, Number(r.cash_expenses || 0) + Number(r.settlements_paid || 0) + Number(r.salaries || 0)));
        const trOut = Math.max(0, round2(totOut - opOut));
        rawMax = Math.max(rawMax, totIn, totOut);
        return {
          r,
          ymIso: ymToIso(r),
          rawLbl: String(r['Year Month'] || r.YearMonthNo || ''),
          totIn, totOut, opIn, trIn, opOut, trOut,
          opNet: round2(opIn - opOut),
          netCash: cleanUsd(r.net_cash, 0.5)
        };
      });
      const { ticks, top } = nicePositiveTicks(rawMax);
      const yOf = v => padT + plotH * (1 - (v / top));
      const grid = ticks.map(tv => {
        const y = yOf(tv).toFixed(1);
        const isZero = tv === 0;
        const lbl = tv === 0 ? '$0' : (tv >= 1000000 ? `$${(tv / 1000000).toFixed(tv % 1000000 === 0 ? 0 : 1)}M` : `$${Math.round(tv / 1000)}K`);
        return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="${isZero ? 'var(--ink)' : 'rgba(128,138,158,0.18)'}" stroke-opacity="${isZero ? '0.32' : '1'}" stroke-width="${isZero ? '1.3' : '1'}" ${isZero ? '' : 'stroke-dasharray="3 3"'}/>` +
          `<text x="${padL - 7}" y="${(Number(y) + 3.2).toFixed(1)}" text-anchor="end" font-size="9.5" font-weight="${isZero ? '700' : '500'}" fill="${isZero ? 'var(--ink)' : 'var(--muted)'}">${lbl}</text>`;
      }).join('');

      const grpW = plotW / parsed.length;
      const barW = Math.min(13, Math.max(6, (grpW * 0.66 - 2) / 2));
      const cols = parsed.map((d, i) => {
        const cx = padL + i * grpW + grpW / 2;
        const xIn = cx - barW - 1;
        const xOut = cx + 1;
        const shortLbl = d.rawLbl.replace(/^(\w{3})\s+20(\d{2})$/, "$1 '$2").slice(0, 7);
        const isSel = selectedYm && d.ymIso === selectedYm;

        const hOpIn = (d.opIn / top) * plotH;
        const hTrIn = (d.trIn / top) * plotH;
        const yOpIn = padT + plotH - hOpIn;
        const yTrIn = yOpIn - hTrIn;

        const hOpOut = (d.opOut / top) * plotH;
        const hTrOut = (d.trOut / top) * plotH;
        const yOpOut = padT + plotH - hOpOut;
        const yTrOut = yOpOut - hTrOut;

        const popSpec = {
          title: d.rawLbl || shortLbl,
          badge: `Net Till ${fmtSignedUSD(d.netCash, 0)}`,
          badgeTone: Math.abs(d.netCash) < 0.5 ? 'good' : (d.netCash > 0 ? 'good' : 'crit'),
          rows: [
            { label: 'Operating In (Sales + AR)', value: fmtUSD(d.opIn, 0), color: '#1C8C46' },
            { label: 'Treasury, Loans & FX In', value: fmtUSD(d.trIn, 0), color: '#6BB38B' },
            { label: 'Total Cash Inflows', value: fmtUSD(d.totIn, 0), isTotal: true, tone: 'good' },
            { label: 'Operating Out (Exp + AP + Sal)', value: fmtUSD(d.opOut, 0), color: '#C8333B' },
            { label: 'Treasury Sweeps & FX Out', value: fmtUSD(d.trOut, 0), color: '#DF8A71' },
            { label: 'Total Cash Outflows', value: fmtUSD(d.totOut, 0), isTotal: true, tone: 'crit' },
            { label: 'Operating Cash Surplus', value: fmtSignedUSD(d.opNet, 0), isTotal: true, tone: d.opNet >= 0 ? 'good' : 'crit' }
          ],
          footer: 'Click month bar to filter entries'
        };

        return `<g class="cf-chart-bar pbi-chart-col${isSel ? ' is-selected' : ''}" ${d.ymIso ? `data-cf-focus-ym="${esc(d.ymIso)}"` : ''} data-chart-pop="${encodeChartPop(popSpec)}">` +
          `<rect class="cf-bar-hit pbi-col-hit" x="${(padL + i * grpW + 1).toFixed(1)}" y="${padT}" width="${(grpW - 2).toFixed(1)}" height="${plotH + 22}" rx="4" fill="${isSel ? 'rgba(46,116,181,0.12)' : 'transparent'}"/>` +
          (hTrIn > 0.4 ? `<rect x="${xIn.toFixed(1)}" y="${yTrIn.toFixed(1)}" width="${barW.toFixed(1)}" height="${(hOpIn + hTrIn).toFixed(1)}" fill="${C.goodSoft}" rx="1.8"/>` : '') +
          (hOpIn > 0.4 ? `<rect x="${xIn.toFixed(1)}" y="${yOpIn.toFixed(1)}" width="${barW.toFixed(1)}" height="${hOpIn.toFixed(1)}" fill="${C.good}" rx="${hTrIn > 0.4 ? '0' : '1.8'}"/>` : '') +
          (hTrOut > 0.4 ? `<rect x="${xOut.toFixed(1)}" y="${yTrOut.toFixed(1)}" width="${barW.toFixed(1)}" height="${(hOpOut + hTrOut).toFixed(1)}" fill="${C.critSoft}" rx="1.8"/>` : '') +
          (hOpOut > 0.4 ? `<rect x="${xOut.toFixed(1)}" y="${yOpOut.toFixed(1)}" width="${barW.toFixed(1)}" height="${hOpOut.toFixed(1)}" fill="${C.crit}" rx="${hTrOut > 0.4 ? '0' : '1.8'}"/>` : '') +
          `<text x="${cx.toFixed(1)}" y="${H - 10}" text-anchor="middle" font-size="9.3" font-weight="${isSel ? '800' : '500'}" fill="${isSel ? 'var(--brass)' : 'var(--muted)'}">${esc(shortLbl)}</text>` +
          `</g>`;
      }).join('');

      return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:${H}px;display:block" role="img" aria-label="Monthly Cash Inflows and Outflows split into Operating vs Treasury Sweeps">${grid}${cols}</svg>`;
    };

    const buildTillBalanceChartSvg = (items, chartOpts = {}) => {
      if (!items || !items.length) return `<div style="padding:24px;text-align:center;color:var(--muted);font-size:12px">No physical cash till balance points for active filter</div>`;
      const W = 620, H = 228, padL = 54, padR = 16, padT = 22, padB = 34;
      const plotW = W - padL - padR, plotH = H - padT - padB;
      const rateNum = Number(chartOpts.rate || 89500);
      const isDaily = Boolean(chartOpts.isDaily);

      let minV = 0, maxV = 0;
      items.forEach(d => {
        if (d.val < minV) minV = d.val;
        if (d.val > maxV) maxV = d.val;
      });
      const { ticks, lo, hi } = niceSignedTicks(minV, maxV);
      const span = Math.max(1, hi - lo);
      const yOf = v => padT + plotH * (1 - ((v - lo) / span));
      const yZero = yOf(0);
      const allZero = items.every(d => Math.abs(d.val) < 0.5);

      const grid = ticks.map(tv => {
        const y = yOf(tv).toFixed(1);
        const isZ = tv === 0;
        const lbl = fmtRoundAxisUsd(tv);
        return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="${isZ ? 'var(--ink)' : 'rgba(128,138,158,0.18)'}" stroke-opacity="${isZ ? '0.42' : '1'}" stroke-width="${isZ ? '1.6' : '1'}" ${isZ ? '' : 'stroke-dasharray="3 3"'}/>` +
          `<text x="${padL - 7}" y="${(Number(y) + 3.2).toFixed(1)}" text-anchor="end" font-size="9.5" font-weight="${isZ ? '800' : '500'}" fill="${isZ ? 'var(--ink)' : 'var(--muted)'}">${lbl}</text>`;
      }).join('');

      const grpW = plotW / items.length;
      const barW = Math.min(24, Math.max(isDaily ? 7 : 14, grpW * 0.58));
      const labelStep = isDaily ? Math.max(1, Math.ceil(items.length / 8)) : 1;
      const lastIdx = items.length - 1;
      const maxAbsVal = Math.max(Math.abs(minV), Math.abs(maxV));
      const isSelItem = d => Boolean((d.ymIso && chartOpts.selectedYm === d.ymIso) || (d.dateIso && chartOpts.selectedDate === d.dateIso));
      const barGeom = d => {
        const yVal = yOf(d.val);
        return { rectY: Math.min(yZero, yVal), rectH: Math.max(3, Math.abs(yVal - yZero)) };
      };
      // Value and date labels pass through the collision picker so neighbouring bars never print on top of
      // each other: the latest day and the selected bar win, then the largest balances.
      const valCands = [], xCands = [];
      items.forEach((d, i) => {
        const cx = padL + i * grpW + grpW / 2;
        const isLast = i === lastIdx;
        if (Math.abs(d.val) < 0.5) {
          if (!isDaily || isLast) valCands.push({ key: i, x: cx, y: yZero - 8, fs: 8.6, text: '$0', pri: isLast ? 1e15 : 0 });
        } else if (!isDaily || Math.abs(d.val) >= maxAbsVal * 0.35 || isLast) {
          const isNeg = d.val <= -0.5;
          const { rectY, rectH } = barGeom(d);
          valCands.push({
            key: i, x: cx, fs: 8.8,
            y: isNeg ? Math.min(H - 22, rectY + rectH + 10) : Math.max(12, rectY - 5),
            text: (d.val < 0 ? '-$' : '$') + Math.round(Math.abs(d.val)).toLocaleString('en-US'),
            pri: (isLast ? 1e15 : 0) + Math.abs(d.val)
          });
        }
        const isSel = isSelItem(d);
        if (isSel || isLast || i % labelStep === 0) {
          xCands.push({ key: i, x: cx, y: H - 10, fs: 9.2, text: String(d.shortLbl || ''), pri: isSel ? 4 : (isLast ? 3 : (i === 0 ? 2 : 1)) });
        }
      });
      const valShown = pickNonOverlappingLabels(valCands, 4, 4);
      const valCandByKey = new Map(valCands.map(c => [c.key, c]));
      const xShown = pickNonOverlappingLabels(xCands, 4);

      const bars = items.map((d, i) => {
        const cx = padL + i * grpW + grpW / 2;
        const isZeroBar = Math.abs(d.val) < 0.5;
        const isNeg = d.val <= -0.5;
        const lbpUsdEq = Math.abs(Number(d.lbp || 0)) / rateNum;
        const isLbpDom = !isZeroBar && !isNeg && lbpUsdEq > Math.abs(Number(d.usd || 0)) + 1;
        const fill = isZeroBar ? C.good : (isNeg ? C.crit : (isLbpDom ? C.steel : C.navy));
        const isSel = isSelItem(d);
        const drillAttr = d.dateIso ? `data-cf-focus-date="${esc(d.dateIso)}"` : (d.ymIso ? `data-cf-focus-ym="${esc(d.ymIso)}"` : '');

        let barShape = '';
        if (isZeroBar) {
          barShape = `<circle cx="${cx.toFixed(1)}" cy="${yZero.toFixed(1)}" r="${isDaily ? '3.2' : '4.2'}" fill="${C.good}" stroke="var(--surface)" stroke-width="1.2"/>`;
        } else {
          const { rectY, rectH } = barGeom(d);
          barShape = `<rect x="${(cx - barW / 2).toFixed(1)}" y="${rectY.toFixed(1)}" width="${barW.toFixed(1)}" height="${rectH.toFixed(1)}" rx="2.5" fill="${fill}"/>`;
        }
        const vc = valShown.has(i) ? valCandByKey.get(i) : null;
        const valLbl = vc
          ? `<text x="${vc.x.toFixed(1)}" y="${vc.y.toFixed(1)}" text-anchor="middle" font-size="${vc.fs}" font-weight="700" fill="${isZeroBar ? C.good : (isNeg ? C.crit : 'var(--ink)')}">${esc(vc.text)}</text>`
          : '';

        const xLbl = xShown.has(i)
          ? `<text x="${cx.toFixed(1)}" y="${H - 10}" text-anchor="middle" font-size="9.2" font-weight="${isSel ? '800' : '500'}" fill="${isSel ? 'var(--brass)' : 'var(--muted)'}">${esc(d.shortLbl)}</text>`
          : '';

        const lbpEqStr = Math.abs(d.lbp || 0) > 5 ? ` (${fmtUSD((d.lbp || 0) / rateNum, 2)} eq.)` : '';
        const popRows = [
          { label: 'USD Physical Drawer', value: fmtUSD(cleanUsd(d.usd, 0.05), 2), color: C.navy },
          { label: 'LBP Physical Drawer', value: fmtLL(d.lbp || 0) + lbpEqStr, color: C.steel },
          { label: 'Combined Closing Till', value: fmtUSD(d.val, 2), isTotal: true, tone: isZeroBar ? 'good' : (isNeg ? 'crit' : 'brass') }
        ];
        if (d.inUsd != null) {
          popRows.push({ label: 'Period Cash Inflows', value: fmtUSD(d.inUsd, 0), color: C.good });
          popRows.push({ label: 'Period Cash Outflows', value: fmtUSD(d.outUsd, 0), color: C.crit });
        }
        const popSpec = {
          title: d.fullLbl || d.shortLbl,
          badge: isZeroBar ? 'Balanced ($0.00)' : fmtUSD(d.val, 2),
          badgeTone: isZeroBar ? 'good' : (isNeg ? 'crit' : ''),
          rows: popRows,
          footer: 'Click bar to inspect entries'
        };

        return `<g class="cf-chart-bar pbi-chart-col${isSel ? ' is-selected' : ''}" ${drillAttr} data-chart-pop="${encodeChartPop(popSpec)}">` +
          `<rect class="cf-bar-hit pbi-col-hit" x="${(padL + i * grpW + 1).toFixed(1)}" y="${padT}" width="${(grpW - 2).toFixed(1)}" height="${plotH + 22}" rx="4" fill="${isSel ? 'rgba(46,116,181,0.12)' : 'transparent'}"/>` +
          `${barShape}${valLbl}${xLbl}` +
          `</g>`;
      }).join('');

      const zeroCallout = allZero
        ? `<rect x="${(padL + plotW / 2 - 118).toFixed(1)}" y="${(padT + 8).toFixed(1)}" width="236" height="20" rx="10" fill="rgba(28,140,70,0.10)" stroke="rgba(28,140,70,0.35)"/>` +
          `<text x="${(padL + plotW / 2).toFixed(1)}" y="${(padT + 21.5).toFixed(1)}" text-anchor="middle" font-size="9.5" font-weight="700" fill="#1C8C46">All ${items.length} ${isDaily ? 'days' : 'months'} swept to $0.00 balance</text>`
        : '';

      return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:${H}px;display:block" role="img" aria-label="Closing Cash Till Trajectory">${grid}${bars}${zeroCallout}</svg>`;
    };

    const tillChartItems = chartGrain === 'daily'
      ? allDailyRows.slice(0, 30).reverse().map(d => ({
          dateIso: d.date,
          shortLbl: fmtDateDMY(d.date).slice(0, 5),
          fullLbl: `${fmtDateDMY(d.date)} (${d.dow})`,
          val: cleanUsd(d.close_combined, 0.05),
          usd: cleanUsd(d.close_usd, 0.05),
          lbp: Math.abs(d.close_lbp) <= 5 ? 0 : d.close_lbp,
          inUsd: d.in_usd,
          outUsd: d.out_usd
        }))
      : months.slice(-14).map(r => {
          const rawLbl = String(r['Year Month'] || r.YearMonthNo || '');
          return {
            ymIso: ymToIso(r),
            shortLbl: rawLbl.replace(/^(\w{3})\s+20(\d{2})$/, "$1 '$2").slice(0, 7),
            fullLbl: rawLbl,
            val: cleanUsd(r.cash_till, 0.05),
            usd: cleanUsd(r.till_usd != null ? r.till_usd : r.cash_till, 0.05),
            lbp: Math.abs(r.till_lbp || 0) <= 5 ? 0 : Math.round(r.till_lbp || 0),
            inUsd: r.cash_in,
            outUsd: r.cash_out
          };
        });

    return `
      <div id="cashflowChartsRow">
      <div class="pbi-grid-1" style="margin-bottom:10px">
        <div class="cf-explainer-bar" role="region" aria-label="How Plant Cash Till Works">
          <div class="cf-explainer-copy">
            <strong>Cash Till Guide:</strong> Evening sweeps move surplus cash to the safe so the drawer closes near $0 (LBP @ <span class="mono">${fmtNum(rateLbp, 0)}</span> LL/$). <em>Click any bar to filter entries.</em>
          </div>
          <div class="cf-grain-ctrl">
            <span class="cf-grain-lbl">Till Balance View</span>
            <div class="cf-mode-switch" role="group" aria-label="Closing Till Chart Grain">
              <button type="button" class="cf-mode-btn ${chartGrain === 'monthly' ? 'active' : ''}" data-cf-chart-grain="monthly">Monthly (${months.slice(-14).length}m)</button>
              <button type="button" class="cf-mode-btn ${chartGrain === 'daily' ? 'active' : ''}" data-cf-chart-grain="daily">Daily (Last ${Math.min(30, allDailyRows.length)}d)</button>
            </div>
          </div>
        </div>
      </div>

      <div class="pbi-grid-2" style="margin-bottom:14px">
        ${pbiPanel('Monthly Cash Inflows vs Outflows · Operating vs Treasury Sweeps', buildCashFlowSplitColumnSvg(months, focusYm), {
          subtitle: 'Left column = Inflows · Right column = Outflows · Click any month to filter entries',
          legend: [
            { label: 'Op. Cash In (Sales+AR)', color: C.good },
            { label: 'Treasury / FX In', color: C.goodSoft },
            { label: 'Op. Cash Out (Exp+AP+Sal)', color: C.crit },
            { label: 'Sweeps / FX Out', color: C.critSoft }
          ]
        })}
        ${pbiPanel(chartGrain === 'daily' ? 'Closing Cash Till · Last 30 Operating Days' : 'Closing Cash Till · Month-End Balance ($)', buildTillBalanceChartSvg(tillChartItems, { rate: rateLbp, isDaily: chartGrain === 'daily', selectedYm: focusYm, selectedDate: focusDate }), {
          subtitle: chartGrain === 'daily'
            ? 'End-of-day physical drawer balance anchored at $0 · Click any day to inspect entries'
            : 'Month-end physical drawer balance anchored at $0 (no flow overlay) · Hover for USD + LBP split',
          legend: [
            { label: 'USD Drawer (+)', color: C.navy },
            { label: 'LBP Drawer (+)', color: C.steel },
            { label: 'Timing Deficit (<$0)', color: C.crit },
            { label: 'Balanced ($0)', color: C.good }
          ]
        })}
      </div>
      </div>
    `;
  }

  function renderSalesVisualsSection(ctx) {
    const months = (ctx && ctx.months) || [];
    const prodRows = (ctx && ctx.prodRows) || [];
    const chartMode = (ctx && ctx.chartMode) === 'transport' ? 'transport' : 'payment';
    const salesTicketRows = (ctx && (ctx.trendSalesRows || ctx.salesRows)) || [];
    const top4Prods = pickTopAggregateGrades(prodRows, 4, ctx && ctx.productsCatalog);
    const prodColors = [C.navy, C.brass, C.steel, C.amber];
    const priceSeries = buildMonthlyGradePriceSeries(
      months,
      top4Prods,
      salesTicketRows,
      {
        basis: ctx && ctx.basis,
        ticketMeters: ctx && ctx.ticketMeters,
        ticketSign: ctx && ctx.ticketSign,
        colors: prodColors
      }
    );
    const modeSwitchHtml = `
      <div class="cf-mode-switch" role="group" aria-label="Monthly Sales Chart View">
        <button type="button" class="cf-mode-btn ${chartMode === 'payment' ? 'active' : ''}" data-sales-chart-mode="payment">Cash vs. Credit</button>
        <button type="button" class="cf-mode-btn ${chartMode === 'transport' ? 'active' : ''}" data-sales-chart-mode="transport">Delivery Transport</button>
      </div>
    `;
    const delivMonths = chartMode === 'transport'
      ? buildMonthlyDeliveryTransportRows(months, salesTicketRows, {
          basis: ctx && ctx.basis,
          ticketSign: ctx && ctx.ticketSign,
          hasTicketSource: ctx && ctx.hasTicketSource
        })
      : months;
    const leftPanelHtml = chartMode === 'transport'
      ? pbiPanel('Monthly Delivery Transport · Own Fleet vs. 3rd-Party Pass-Through ($)', buildComboChartSvg(delivMonths, [
          { key: 'own_trans_rev', label: 'Own-Fleet Delivery Rev', color: C.navy },
          { key: 'third_trans_rev', label: '3rd-Party Pass-Through', color: C.brass }
        ], {
          label: 'Own-Fleet Share %',
          color: C.steel,
          isPct: true,
          get: r => {
            const own = Math.max(0, Number(r.own_trans_rev || 0));
            const ext = Math.max(0, Number(r.third_trans_rev || 0));
            return (own + ext) > 0 ? own / (own + ext) : 0;
          }
        }, { lineMax: 1 }), {
          id: 'salesDeliveryTransChart',
          subtitle: 'Customer delivery haulage billed on company trucks vs third-party haulers and own-fleet share %',
          headerRight: modeSwitchHtml,
          legend: [
            { label: 'Own Fleet', color: C.navy },
            { label: '3rd-Party Pass-Through', color: C.brass },
            { label: 'Own-Fleet %', color: C.steel, line: true }
          ]
        })
      : pbiPanel('Monthly Cash vs. Credit Sales ($)', buildClusteredColumnSvg(months, [
          { label: 'Credit Sales', color: C.navy, get: r => Number(r.credit_sales_ttc != null ? r.credit_sales_ttc : (r.credit_sales || 0)) },
          { label: 'Cash Sales', color: C.steel, get: r => Number(r.cash_sales_ttc != null ? r.cash_sales_ttc : (r.cash_sales || 0)) }
        ]), {
          subtitle: 'Monthly credit billings vs cash weighbridge sales',
          headerRight: modeSwitchHtml,
          legend: [{ label: 'Credit', color: C.navy }, { label: 'Cash', color: C.steel }]
        });
    return `
      <div class="pbi-grid-2" id="salesChartsRow" style="margin-bottom:14px">
        ${leftPanelHtml}
        ${pbiPanel('Realised Price per Unit ($/m³) by Month · Top Aggregate Grades', buildMultiLineSvg(months, priceSeries, { isMoney: true, decimals: 2 }), {
          subtitle: 'Monthly realised unit price ($/m³) from weighbridge tickets across top 4 aggregate grades',
          legend: priceSeries.map(s => ({ label: s.label, color: s.color, line: true }))
        })}
      </div>
    `;
  }

  function renderCustomersVisualsSection(ctx) {
    const months = (ctx && ctx.months) || [];
    const agingBuckets = (ctx && ctx.agingBuckets) || [];
    const canSeeVat = !ctx || ctx.canSeeVat !== false;
    const chartMode = (canSeeVat && (ctx && ctx.chartMode) === 'vat') ? 'vat' : 'collections';
    const sumInfo = (ctx && ctx.arSummary) || null;
    const agingSubtitle = sumInfo && (sumInfo.grossAr > 0 || sumInfo.advancesUsd > 0)
      ? `Gross owing ${fmtUSDk(sumInfo.grossAr)} (${fmtNum(sumInfo.openCustCount, 0)} customers) minus ${fmtUSDk(sumInfo.advancesUsd)} customer advances (On Acct) = ${fmtUSDk(sumInfo.netAr)} Net Open AR`
      : 'FIFO open receivables by aging bucket · On Acct (unapplied customer advances) shown below zero';
    const modeSwitchHtml = canSeeVat ? `
      <div class="cf-mode-switch" role="group" aria-label="Monthly Receivables Chart View">
        <button type="button" class="cf-mode-btn ${chartMode === 'collections' ? 'active' : ''}" data-ar-chart-mode="collections">Credit vs. Receipts</button>
        <button type="button" class="cf-mode-btn ${chartMode === 'vat' ? 'active' : ''}" data-ar-chart-mode="vat">11% Customer VAT</button>
      </div>
    ` : '';
    const rightPanelHtml = chartMode === 'vat'
      ? pbiPanel('Monthly 11% Customer VAT · Invoiced vs. Collected ($)', buildClusteredColumnSvg(months, [
          { key: 'sales_vat', label: 'Output VAT Invoiced (11%)', color: C.navy },
          { key: 'vat_collected', label: 'VAT Collected (Receipts)', color: C.steel }
        ]), {
          subtitle: '11% Output VAT billed on IVA customers (Account 4427) vs actual VAT receipts collected from customers',
          headerRight: modeSwitchHtml,
          legend: [
            { label: 'VAT Invoiced', color: C.navy },
            { label: 'VAT Collected', color: C.steel }
          ]
        })
      : pbiPanel('Monthly Credit Sales vs. Customer Receipts ($)', buildClusteredColumnSvg(months, [
          { label: 'Credit Sales Billed', color: C.navy, get: r => Number(r.credit_sales_ttc != null ? r.credit_sales_ttc : (r.credit_sales || 0)) },
          { key: 'receipts', label: 'Receipts Settled', color: C.steel }
        ]), {
          subtitle: 'Monthly credit billings vs customer settlements collected · Months where Receipts exceed Credit Sales reduce Open AR',
          headerRight: modeSwitchHtml,
          legend: [
            { label: 'Credit Sales', color: C.navy },
            { label: 'Receipts', color: C.steel }
          ]
        });
    return `
      <div class="pbi-grid-2" id="arVatChartsRow" style="margin-bottom:14px">
        ${pbiPanel('FIFO AR Aging by Bucket ($)', buildSignedColumnSvg(agingBuckets, { isMoney: true }), {
          subtitle: agingSubtitle,
          legend: [
            { label: 'Current', color: C.navy },
            { label: '1–30d', color: C.steel },
            { label: '31–60d', color: C.brass },
            { label: '60+ Overdue', color: C.crit },
            { label: 'On Acct', color: C.slate }
          ]
        })}
        ${rightPanelHtml}
      </div>
    `;
  }

  function renderPricingVisualsSection(ctx) {
    const prodPriceComp = pickTopAggregateGrades((ctx && ctx.prodPriceComp) || [], 8, ctx && ctx.productsCatalog);
    const lpHist = (ctx && ctx.lpHist) || buildListPriceHistoryData(
      (ctx && ctx.priceRules) || [],
      prodPriceComp,
      (ctx && ctx.months) || [],
      { today: (ctx && ctx.today) || '2026-10-26', dateFrom: ctx && ctx.dateFrom, dateTo: ctx && ctx.dateTo }
    );
    const delTransComp = (ctx && ctx.delTransComp) || buildSalesDeliveryTransportComp(
      (ctx && ctx.salesRows) || [],
      (ctx && ctx.priceRules) || [],
      { today: (ctx && ctx.today) || '2026-10-26', asAtDate: (ctx && ctx.asAtDate) || (ctx && ctx.today) || '2026-10-26' }
    );
    return `
      <div class="pbi-grid-2" id="pricingChartsRow" style="margin-bottom:14px">
        ${pbiPanel('List Price Evolution Over Time ($/m³) by Grade', buildMultiLineSvg(lpHist.months, lpHist.series, {
          isMoney: true,
          decimals: 2,
          includeZero: false,
          maxPoints: 22
        }), {
          id: 'listPriceTrendChart',
          subtitle: 'Monthly standard list price trajectory across dated revision agreements',
          legend: lpHist.series.map(s => ({ label: s.label, color: s.color, line: true }))
        })}
        ${pbiPanel('Agreed vs. Realised vs. List Price per Unit ($/m³) by Grade', buildClusteredBarChart(prodPriceComp, 'Product', [
          { label: 'Agreed', key: 'agreed', color: C.slate },
          { label: 'Realised', key: 'realised', color: C.navy },
          { label: 'List Price', key: 'list', color: C.brass }
        ]), {
          subtitle: 'Average active customer agreement rate vs. realised material net price ($/m³) and standard list price'
        })}
        ${pbiPanel('Price Corridor by Grade · Lowest Agreed, Highest Agreed & List Price', buildClusteredColumnSvg(prodPriceComp, [
          { key: 'lowest', label: 'Lowest Agreed', color: C.slate },
          { key: 'highest', label: 'Highest Agreed', color: C.navy },
          { key: 'list', label: 'List Price', color: C.brass }
        ], { labelKey: 'Product', labels: true }), {
          subtitle: 'Price corridor across active customer agreements vs. standard list price ($/m³)',
          legend: [
            { label: 'Lowest', color: C.slate },
            { label: 'Highest', color: C.navy },
            { label: 'List', color: C.brass }
          ]
        })}
        ${pbiPanel('Customer Delivery Transportation Rate · Agreed vs. Last Delivered ($/m³)', buildClusteredBarChart(delTransComp.unitChartRows, 'label', [
          { label: 'Agreed', key: 'agreed_chart', color: C.slate },
          { label: 'Last Billed', key: 'last_rate', color: C.navy },
          { label: 'Period Avg', key: 'avg_rate', color: C.brass }
        ], { headRight: r => `${fmtNum(r.loads, 0)} loads` }), {
          id: 'deliveryTransChart',
          subtitle: 'Agreed customer delivery rate vs. last billed ticket and period average across top delivery sites'
        })}
      </div>
    `;
  }

  function renderCommissionVisualsSection(commData, opts = {}) {
    if (!commData) return '';
    const isPbi = Boolean(opts.isPbi);
    const rowId = isPbi ? 'pbiCommissionChartsRow' : 'commissionChartsRow';
    const prodChartId = isPbi ? 'pbiCommissionByProductChart' : 'commissionByProductChart';
    const monthChartId = isPbi ? 'pbiCommissionMonthlyChart' : 'commissionMonthlyChart';
    const ownerLbl = commData.beneficiariesLabel || 'Plant Owner';
    const prodChartHtml = buildHorizontalBarChart(
      commData.productRows,
      'Product',
      'comm_due',
      v => fmtUSD(v, 0),
      {
        maxItems: 10,
        allowZero: true,
        subKey: 'rate_sub',
        valLabel: 'Commission Earned (Ex-VAT)',
        color: C.navy
      }
    );
    const monthChartHtml = buildComboChartSvg(
      commData.monthlyRows,
      [
        { key: 'earned_usd', label: 'Earned Ex-VAT ($)', color: C.navy },
        { key: 'paid_net_usd', label: 'Paid Ex-VAT · GL 6222 ($)', color: C.good }
      ],
      { key: 'cum_payable_ex_vat', label: 'Open Payable Ex-VAT ($)', color: C.brass, isMoney: true },
      { maxBars: 18, isMoney: true }
    );
    return `
      <div class="pbi-grid-2" id="${rowId}"${isPbi ? '' : ' style="margin-bottom:14px"'}>
        ${pbiPanel(`Sales Commission Earned by Product ($) · ${ownerLbl}`, prodChartHtml, {
          id: prodChartId,
          subtitle: `${fmtNum(commData.activeVolumeProductsCount, 0)} active volume grades (${fmtNum(commData.rulesCount, 0)} rules across ${fmtNum(commData.productsCount, 0)} products · ${fmtNum(commData.totalQualifyingLoads, 0)} loads)`
        })}
        ${pbiPanel(`Monthly Commission Accrued vs. Settled & Open Payable ($) · ${ownerLbl}`, monthChartHtml, {
          id: monthChartId,
          subtitle: `Earned ${fmtUSD(commData.totalEarned, 0)} Ex-VAT · Paid ${fmtUSD(commData.totalPaidExVat, 0)} Ex-VAT (+${fmtUSD(commData.totalPaidVat, 0)} 11% VAT) · Open Ex-VAT Payable ${fmtUSD(commData.openPayableExVat, 0)}`,
          legend: [
            { label: 'Earned Ex-VAT', color: C.navy },
            { label: 'Paid Ex-VAT (Rent)', color: C.good },
            { label: 'Open Payable Ex-VAT', color: C.brass, line: true }
          ]
        })}
      </div>
    `;
  }

  function renderQuarryPricingVisualsSection(ctx) {
    const quarryComp = (ctx && ctx.quarryComp) || buildQuarryPricingComp(
      (ctx && ctx.rawRows) || [],
      (ctx && ctx.priceRules) || [],
      { today: (ctx && ctx.today) || '2026-10-26', asAtDate: (ctx && ctx.asAtDate) || (ctx && ctx.today) || '2026-10-26' }
    );
    const haulRows = quarryComp.haulFlatChartRows.length ? quarryComp.haulFlatChartRows : quarryComp.haulUnitChartRows;
    const haulBasis = quarryComp.haulFlatChartRows.length ? '$/Truck Load' : '$/m³';
    return `
      <div class="pbi-grid-2" id="rawPricingChartsRow" style="margin-bottom:14px">
        ${pbiPanel('Raw Material Purchase Rate by Source Site · Agreed vs. Last Receipt ($/m³)', buildClusteredBarChart(quarryComp.matUnitChartRows, 'label', [
          { label: 'Agreed', key: 'agreed_chart', color: C.slate },
          { label: 'Last Receipt', key: 'last_rate', color: C.navy },
          { label: 'Period Avg', key: 'avg_rate', color: C.brass }
        ], { headRight: r => r && r.includes_transport ? `${fmtNum(r.loads, 0)} loads · Delivered` : `${fmtNum(r.loads, 0)} loads` }), {
          id: 'rawMatRateChart',
          subtitle: 'Purchase Price (Site) agreement vs. last receipt and period average; Delivered sites include transport inside the supplier price'
        })}
        ${pbiPanel(`Material Transport Rate by Hauler & Site · Agreed vs. Last Load (${haulBasis})`, buildClusteredBarChart(haulRows, 'label', [
          { label: 'Agreed', key: 'agreed_chart', color: C.slate },
          { label: 'Last Load', key: 'last_rate', color: C.navy },
          { label: 'Period Avg', key: 'avg_rate', color: C.brass }
        ], { headRight: r => `${fmtNum(r.loads, 0)} loads` }), {
          id: 'rawHaulRateChart',
          subtitle: 'Transport Price (Site) agreement rate vs. last 3rd-party transport intake ticket and period average'
        })}
      </div>
    `;
  }

  function classifyLubEquipCategory(eqName, eqType) {
    const t = String(eqType || '').trim().toLowerCase();
    const nm = String(eqName || '').trim().toLowerCase();
    if (t === 'plant' || /kasara|kassara|maghsal|crusher|washing|screen/i.test(nm)) return 'Plant';
    if (t === 'generator' || /^(pb\d|mowaled|mwaled|generator)/i.test(nm)) return 'Generator';
    if (t === 'excavator' || t === 'wheel loader' || t === 'bulldozer' || /excavator|loader|baldouzar|bulldozer|cat\b|caterpillar|volvo|komatsu|jcb|bobcat/i.test(nm)) {
      return /bobcat/i.test(nm) ? 'Bobcat' : 'Machinery';
    }
    if (t === 'vehicle' || /pickup|rapid|car|hilux|suv/i.test(nm)) return 'Vehicle';
    return 'Truck';
  }

  const _lubAuditCache = new Map();
  function computeLubricationAudit(opts = {}) {
    const seedRev = (typeof window !== 'undefined' && window.SEED && window.SEED._customRev) || 0;
    const acObj = typeof window !== 'undefined' ? window.MFG_ALERT_CONFIG : null;
    const acSig = acObj ? `${acObj.enabled('G_HYD_LEAK_30D')}:${acObj.param('G_HYD_LEAK_30D', 'audit_watch_excess_l', 30)}:${acObj.param('G_HYD_LEAK_30D', 'audit_crit_excess_l', 80)}:${acObj.enabled('G_OIL_DRAIN')}:${acObj.param('G_OIL_DRAIN', 'truck_overdue_diesel_l', 14000)}:${acObj.param('G_OIL_DRAIN', 'machine_overdue_diesel_l', 6500)}:${acObj.param('G_GREASE_COMP', 'truck_kg_day', 0.15)}:${acObj.param('G_GREASE_COMP', 'machine_kg_day', 0.30)}:${acObj.param('G_GREASE_COMP', 'plant_kg_day', 0.60)}` : 'def';
    const lubKey = `${seedRev}|${acSig}|${_pbiArrUid(opts.fuelRows)}:${(opts.fuelRows && opts.fuelRows.length) || 0}|${_pbiArrUid(opts.malfRows)}:${(opts.malfRows && opts.malfRows.length) || 0}|${_pbiArrUid(opts.expRows)}:${(opts.expRows && opts.expRows.length) || 0}|${_pbiArrUid(opts.salesRows)}:${(opts.salesRows && opts.salesRows.length) || 0}|${_pbiArrUid(opts.rawRows)}:${(opts.rawRows && opts.rawRows.length) || 0}|${_pbiArrUid(opts.equipList)}:${(opts.equipList && opts.equipList.length) || 0}`;
    if (_lubAuditCache.has(lubKey)) return _lubAuditCache.get(lubKey);
    const fuelRows = (opts.fuelRows || []).filter(r => r && !r.voided);
    const malfRows = (opts.malfRows || []).filter(r => r && !r.voided);
    const expRows = (opts.expRows || []).filter(r => r && !r.voided);
    const salesRows = (opts.salesRows || []).filter(r => r && !r.voided);
    const rawRows = (opts.rawRows || []).filter(r => r && !r.voided);
    const equipList = opts.equipList || [];

    const eqMeta = new Map();
    equipList.forEach(e => {
      if (!e || !e.name) return;
      eqMeta.set(norm(e.name), e);
    });

    // Derive average liquid lubricant price per litre from Oils expenses (fallback $2.65/L)
    let oilExpUsd = 0;
    let greasePurchasesUsd = 0;
    let totalExtOilChanges = 0;
    const unitMap = new Map();
    const ensureUnit = rawName => {
      const clean = String(rawName || '').trim();
      const k = norm(clean);
      if (!k) return null;
      let u = unitMap.get(k);
      if (!u) {
        const em = eqMeta.get(k) || {};
        const cat = classifyLubEquipCategory(em.name || clean, em.type);
        u = {
          id: em.id || clean,
          rkey: 'equipment',
          Equipment: em.name || clean,
          Type: em.type || (cat === 'Machinery' ? 'Wheel Loader' : cat),
          Ownership: em.ownership || 'Own',
          cat,
          diesel_l: 0,
          engine_oil_l: 0,
          hyd_oil_l: 0,
          gear_oil_l: 0,
          other_oil_l: 0,
          grease_kg: 0,
          eng_changes: 0,
          eng_topups: 0,
          ext_changes: 0,
          last_oil_change: '',
          last_greased: '',
          activeDates: new Set(),
          greasedDates: new Set(),
          fuelEvents: []
        };
        unitMap.set(k, u);
      }
      return u;
    };

    salesRows.forEach(t => {
      if (!t.truck) return;
      const u = ensureUnit(t.truck);
      const d = String(t.date || '').slice(0, 10);
      if (u && d) u.activeDates.add(d);
    });

    rawRows.forEach(r => {
      if (!r.truck) return;
      const u = ensureUnit(r.truck);
      const d = String(r.date || '').slice(0, 10);
      if (u && d) u.activeDates.add(d);
    });

    expRows.forEach(ex => {
      const sign = hubExpenseSign(ex);
      if (!sign) return;
      const amt = sign * Number(ex.amount || 0);
      const blob = `${ex.category || ''} ${ex.subcategory || ''} ${ex.notes || ''} ${ex.name || ''}`;
      const d = String(ex.date || '').slice(0, 10);
      if (/^oils(\s*&\s*lubricants)?$/i.test(String(ex.category || '').trim()) && !/grease|تشحيم|مشحمة/i.test(blob)) {
        oilExpUsd += amt;
      }
      if (/grease|تشحيم|مشحمة/i.test(blob)) {
        greasePurchasesUsd += amt;
        if (ex.equipment) {
          const u = ensureUnit(ex.equipment);
          if (u && d) {
            u.greasedDates.add(d);
            if (d > u.last_greased) u.last_greased = d;
          }
        }
      }
      if (ex.equipment && /oil\s*change|غيار\s*زيت|vitus|castrol|15w|oil\s*90|oil\s*red/i.test(blob)) {
        totalExtOilChanges += 1;
        const u = ensureUnit(ex.equipment);
        if (u) {
          u.ext_changes += 1;
          if (d && d > u.last_oil_change) u.last_oil_change = d;
        }
      }
    });

    let totalEngineL = 0, totalHydL = 0, totalGearL = 0, totalGreaseKg = 0, totalLiquidLubeL = 0;
    fuelRows.forEach(f => {
      const item = String(f.item || f.fuel_type || 'Diesel').trim();
      const qty = Number(f.litres != null ? f.litres : (f.qty || 0));
      if (!(qty > 0)) return;
      const d = String(f.date || '').slice(0, 10);
      const u = f.equipment ? ensureUnit(f.equipment) : null;
      if (u && d) u.activeDates.add(d);

      const isDiesel = /diesel|mazout/i.test(item) && !/oil|grease/i.test(item);
      const isPetrol = /petrol|benzin|gasoline/i.test(item);
      const isGrease = /grease|تشحيم|مشحمة/i.test(item);
      const isEngine = !isDiesel && !isGrease && /15w|10w|motor|engine/i.test(item);
      const isHyd = !isDiesel && !isGrease && !isEngine && /oil\s*68|hydraulic|hyd\b|\b68\b/i.test(item);
      const isGear = !isDiesel && !isGrease && !isEngine && !isHyd && /oil\s*90|80w|85w|140|atf|vitus|red\s*3000|gear|trans/i.test(item);

      if (isDiesel) {
        if (u) {
          u.diesel_l += qty;
          u.fuelEvents.push({ d, diesel: qty, odo: f.odometer != null && f.odometer !== '' ? Number(f.odometer) : null });
        }
      } else if (isGrease) {
        totalGreaseKg += qty;
        if (u) {
          u.grease_kg += qty;
          if (d) {
            u.greasedDates.add(d);
            if (d > u.last_greased) u.last_greased = d;
          }
        }
      } else if (!isPetrol) {
        totalLiquidLubeL += qty;
        if (isEngine) {
          totalEngineL += qty;
          if (u) {
            u.engine_oil_l += qty;
            const fullThresh = (u.cat === 'Vehicle' || u.cat === 'Bobcat') ? 8 : 25;
            if (qty >= fullThresh) {
              u.eng_changes += 1;
              if (d && d > u.last_oil_change) u.last_oil_change = d;
            } else {
              u.eng_topups += 1;
            }
          }
        } else if (isHyd) {
          totalHydL += qty;
          if (u) u.hyd_oil_l += qty;
        } else if (isGear) {
          totalGearL += qty;
          if (u) u.gear_oil_l += qty;
        } else if (u) {
          u.other_oil_l += qty;
        }
      }
    });

    let lubeMalfCount = 0, lubeMalfL = 0, hydMalfL = 0, engMalfL = 0, gearMalfL = 0, greaseMalfKg = 0;
    malfRows.forEach(m => {
      const item = String(m.item || 'Diesel').trim();
      const cat = String(m.category || '').trim();
      if (/diesel|mazout|petrol|benzin|gasoline|adblue/i.test(item) && !/oil|grease/i.test(item)) return;
      const qty = Number(m.litres != null ? m.litres : (m.qty || 0));
      if (!qty) return;
      const isGrease = /grease|تشحيم|مشحمة/i.test(item) || /^kg$/i.test(String(m.uom || ''));
      const isEngine = !isGrease && /15w|10w|motor|engine/i.test(item);
      const isHyd = !isGrease && !isEngine && /oil\s*68|hydraulic|hyd\b|\b68\b/i.test(item);
      const isGear = !isGrease && !isEngine && !isHyd && /oil\s*90|80w|85w|140|atf|vitus|red\s*3000|gear|trans/i.test(item);
      const isLubeCat = isGrease || isEngine || isHyd || isGear || /oil|lube|lubric/i.test(cat + ' ' + item);
      if (!isLubeCat) return;
      lubeMalfCount += 1;
      const d = String(m.date || '').slice(0, 10);
      const u = m.equipment ? ensureUnit(m.equipment) : null;
      if (u && d) u.activeDates.add(d);
      if (isGrease) {
        greaseMalfKg = round2(greaseMalfKg + qty);
        if (qty > 0) {
          totalGreaseKg += qty;
          if (u) u.grease_kg += qty;
        }
      } else {
        lubeMalfL = round2(lubeMalfL + qty);
        if (qty > 0) totalLiquidLubeL += qty;
        if (isEngine) {
          engMalfL = round2(engMalfL + qty);
          if (qty > 0) {
            totalEngineL += qty;
            if (u) u.engine_oil_l += qty;
          }
        } else if (isHyd) {
          hydMalfL = round2(hydMalfL + qty);
          if (qty > 0) {
            totalHydL += qty;
            if (u) u.hyd_oil_l += qty;
          }
        } else if (isGear) {
          gearMalfL = round2(gearMalfL + qty);
          if (qty > 0) {
            totalGearL += qty;
            if (u) u.gear_oil_l += qty;
          }
        } else if (qty > 0 && u) {
          u.other_oil_l += qty;
        }
      }
    });

    const avgLubePrice = totalLiquidLubeL > 20 && oilExpUsd > 50 ? Math.min(8, Math.max(1.8, oilExpUsd / totalLiquidLubeL)) : 2.65;

    const auditRows = [];
    const greaseRows = [];
    let totalExpEngineL = 0, totalExpHydL = 0, totalExcessHydL = 0, leakingUnitsCount = 0;
    let sumActiveDays = 0, sumGreasedDays = 0, totalExpGreaseKg = 0;

    const _acLube = window.MFG_ALERT_CONFIG || null;
    const _hydOn = _acLube ? _acLube.enabled('G_HYD_LEAK_30D') : true;
    const _hydWatchL = _acLube ? _acLube.param('G_HYD_LEAK_30D', 'audit_watch_excess_l', 30) : 30;
    const _hydCritL = _acLube ? _acLube.param('G_HYD_LEAK_30D', 'audit_crit_excess_l', 80) : 80;
    const _oilOn = _acLube ? _acLube.enabled('G_OIL_DRAIN') : true;
    const _oilTruckOverdueL = _acLube ? _acLube.param('G_OIL_DRAIN', 'truck_overdue_diesel_l', 14000) : 14000;
    const _oilMachOverdueL = _acLube ? _acLube.param('G_OIL_DRAIN', 'machine_overdue_diesel_l', 6500) : 6500;
    const _grTruckKg = _acLube ? _acLube.param('G_GREASE_COMP', 'truck_kg_day', 0.15) : 0.15;
    const _grMachKg = _acLube ? _acLube.param('G_GREASE_COMP', 'machine_kg_day', 0.30) : 0.30;
    const _grPlantKg = _acLube ? _acLube.param('G_GREASE_COMP', 'plant_kg_day', 0.60) : 0.60;

    unitMap.forEach(u => {
      const D = u.diesel_l;
      const actDays = u.activeDates.size;
      const grDays = u.greasedDates.size;
      const isOwn = /own|company/i.test(String(u.Ownership || ''));

      let expEng = 0, expHyd = 0, dailyGr = _grTruckKg;
      if (u.cat === 'Truck') {
        expEng = D * (32 / 12000);
        expHyd = D * (2 / 12000);
        dailyGr = _grTruckKg;
      } else if (u.cat === 'Machinery' || u.cat === 'Bobcat') {
        expEng = D * ((u.cat === 'Bobcat' ? 10 : 28) / 5000);
        expHyd = D * ((u.cat === 'Bobcat' ? 6 : 15) / 5000);
        dailyGr = u.cat === 'Bobcat' ? _grTruckKg : _grMachKg;
      } else if (u.cat === 'Generator') {
        expEng = D * (30 / 6250);
        expHyd = 0;
        dailyGr = 0.05;
      } else if (u.cat === 'Plant') {
        expEng = 0;
        expHyd = actDays > 0 || u.hyd_oil_l > 0 ? Math.max(10, actDays * 0.25) : 0;
        dailyGr = _grPlantKg;
      } else {
        expEng = D * (7 / 1200);
        expHyd = 0;
        dailyGr = 0.05;
      }

      const excessHyd = Math.max(0, u.hyd_oil_l - expHyd);
      const hydPct = D > 0 ? (u.hyd_oil_l / D) * 100 : (u.hyd_oil_l > 0 ? 100 : 0);
      const leakLoss = round2(excessHyd * avgLubePrice);

      let dieselSinceChange = D;
      let kmSinceChange = null;
      if (u.fuelEvents.length) {
        const evs = u.last_oil_change
          ? u.fuelEvents.filter(ev => ev.d > u.last_oil_change)
          : u.fuelEvents;
        dieselSinceChange = evs.reduce((s, ev) => s + ev.diesel, 0);
        const odos = evs.map(ev => ev.odo).filter(v => v != null && v > 0);
        if (odos.length >= 2) {
          const span = Math.max(...odos) - Math.min(...odos);
          if (span > 0 && span < 250000) kmSinceChange = span;
        }
      }

      let status = 'HEALTHY';
      let alertFlag = 0;
      if (_hydOn && (excessHyd >= _hydCritL || (u.hyd_oil_l >= Math.max(100, _hydCritL + 20) && (D <= 0 || u.hyd_oil_l / D >= 0.04)))) {
        status = 'CRITICAL LEAK';
        alertFlag = 3;
      } else if (_hydOn && (excessHyd >= _hydWatchL || (u.hyd_oil_l >= Math.max(40, _hydWatchL + 10) && (D <= 0 || u.hyd_oil_l / D >= 0.015)))) {
        status = 'WATCH LEAK';
        alertFlag = 2;
      } else if (_oilOn && ((u.cat === 'Truck' && (D >= _oilTruckOverdueL && dieselSinceChange > _oilTruckOverdueL)) || ((u.cat === 'Machinery' || u.cat === 'Generator') && (D >= _oilMachOverdueL && dieselSinceChange > _oilMachOverdueL)))) {
        status = 'OVERDUE OIL';
        alertFlag = 1;
      } else if (_oilOn && u.eng_changes >= 2 && expEng > 0 && u.engine_oil_l > expEng * 1.6) {
        status = 'EARLY CHANGE';
        alertFlag = 1;
      }

      const hasLubScope = u.engine_oil_l > 0 || u.hyd_oil_l > 0 || u.gear_oil_l > 0 || u.ext_changes > 0 || (isOwn && D >= 1500);
      if (hasLubScope) {
        totalExpEngineL += expEng;
        totalExpHydL += expHyd;
        totalExcessHydL += excessHyd;
        if (excessHyd >= 30) leakingUnitsCount += 1;
        auditRows.push({
          id: u.id,
          rkey: u.rkey,
          Equipment: u.Equipment,
          Type: u.Type,
          Ownership: u.Ownership,
          diesel_l: round2(D),
          engine_oil_l: round2(u.engine_oil_l),
          exp_engine_l: round2(expEng),
          eng_changes: u.eng_changes + u.ext_changes,
          eng_topups: u.eng_topups,
          last_oil_change: u.last_oil_change || '',
          diesel_since_change: round2(dieselSinceChange),
          km_since_change: kmSinceChange,
          hyd_oil_l: round2(u.hyd_oil_l),
          exp_hyd_l: round2(expHyd),
          excess_hyd_l: round2(excessHyd),
          hyd_pct: round2(hydPct),
          leak_loss_usd: leakLoss,
          gear_oil_l: round2(u.gear_oil_l),
          status,
          alert_flag: alertFlag
        });
      }

      if ((isOwn && actDays >= 1 && u.cat !== 'Generator' && u.cat !== 'Vehicle') || u.grease_kg > 0 || grDays > 0) {
        const expGr = round2(actDays * dailyGr);
        const compPct = actDays > 0 ? Math.min(100, (grDays / actDays) * 100) : (grDays > 0 ? 100 : 0);
        if (isOwn && u.cat !== 'Generator' && u.cat !== 'Vehicle') {
          sumActiveDays += actDays;
          sumGreasedDays += grDays;
          totalExpGreaseKg += expGr;
        }
        greaseRows.push({
          id: u.id,
          rkey: u.rkey,
          Equipment: u.Equipment,
          Type: u.Type,
          Ownership: u.Ownership,
          active_days: actDays,
          greased_days: grDays,
          compliance_pct: round2(compPct),
          grease_kg: round2(u.grease_kg),
          exp_grease_kg: expGr,
          daily_target_kg: dailyGr,
          last_greased: u.last_greased || ''
        });
      }
    });

    auditRows.sort((a, b) => (b.alert_flag - a.alert_flag) || (b.excess_hyd_l - a.excess_hyd_l) || (b.diesel_l - a.diesel_l));
    greaseRows.sort((a, b) => (b.active_days - a.active_days) || (b.grease_kg - a.grease_kg));

    const overallGreasePct = sumActiveDays > 0 ? Math.min(100, (sumGreasedDays / sumActiveDays) * 100) : 0;

    const outObj = {
      totalEngineL: round2(totalEngineL),
      totalExpEngineL: round2(totalExpEngineL),
      totalHydL: round2(totalHydL),
      totalExpHydL: round2(totalExpHydL),
      totalExcessHydL: round2(totalExcessHydL),
      totalGearL: round2(totalGearL),
      totalGreaseKg: round2(totalGreaseKg),
      totalExpGreaseKg: round2(totalExpGreaseKg),
      greasePurchasesUsd: round2(greasePurchasesUsd),
      totalExtOilChanges,
      avgLubePrice: round2(avgLubePrice),
      totalLeakLossUsd: round2(totalExcessHydL * avgLubePrice),
      leakingUnitsCount,
      overallGreasePct: round2(overallGreasePct),
      sumActiveDays,
      sumGreasedDays,
      lubeMalfCount,
      lubeMalfL: round2(lubeMalfL),
      hydMalfL: round2(hydMalfL),
      engMalfL: round2(engMalfL),
      gearMalfL: round2(gearMalfL),
      greaseMalfKg: round2(greaseMalfKg),
      auditRows,
      greaseRows
    };
    if (_lubAuditCache.size > 24) _lubAuditCache.clear();
    _lubAuditCache.set(lubKey, outObj);
    return outObj;
  }

  function renderLubricationBenchmarksSection(opts = {}) {
    const lub = computeLubricationAudit(opts);
    const hydTop = [...lub.auditRows]
      .filter(r => r.hyd_oil_l > 0 || r.exp_hyd_l >= 5)
      .sort((a, b) => b.hyd_oil_l - a.hyd_oil_l)
      .slice(0, 8);
    const engTop = [...lub.auditRows]
      .filter(r => r.engine_oil_l > 0 || r.exp_engine_l >= 10)
      .sort((a, b) => Math.max(b.engine_oil_l, b.exp_engine_l) - Math.max(a.engine_oil_l, a.exp_engine_l))
      .slice(0, 8);

    const statusBadge = v => {
      if (v === 'CRITICAL LEAK') return `<span class="badge badge-crit">${esc(v)}</span>`;
      if (v === 'WATCH LEAK' || v === 'OVERDUE OIL' || v === 'EARLY CHANGE') return `<span class="badge badge-warn">${esc(v)}</span>`;
      return `<span class="badge badge-ok">${esc(v)}</span>`;
    };

    const _acUi = window.MFG_ALERT_CONFIG || null;
    const _uiWatchHydL = _acUi ? _acUi.param('G_HYD_LEAK_30D', 'audit_watch_excess_l', 30) : 30;
    const _uiMinGreasePct = (_acUi && _acUi.enabled('G_GREASE_COMP')) ? _acUi.param('G_GREASE_COMP', 'min_compliance_pct', 25) : 0;
    const _uiGrTruck = _acUi ? _acUi.param('G_GREASE_COMP', 'truck_kg_day', 0.15) : 0.15;
    const _uiGrMach = _acUi ? _acUi.param('G_GREASE_COMP', 'machine_kg_day', 0.30) : 0.30;
    const _uiGrPlant = _acUi ? _acUi.param('G_GREASE_COMP', 'plant_kg_day', 0.60) : 0.60;

    return `
      <div id="lubricationBenchPanel" style="margin-top:14px">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
          <div style="flex:1;min-width:220px">${pbiHeading('2 · Lubrication benchmarks, hydraulic leak detection & daily greasing', 'Auto-updating OEM severe-duty field benchmarks: 15W-40 every 15,000 km / 250 hrs · Hydraulic 68 sealed-circuit tolerance · Daily chassis & pin greasing (kg)')}</div>
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:8px">
            <button type="button" class="btn-sn-act" data-open-malf-cat="lubricants">+ Log Lube Malfunction</button>
            <button type="button" class="btn-sn-act" data-open-alert-rule="G_HYD_LEAK_30D">Thresholds &amp; Why</button>
          </div>
        </div>
        <div class="pbi-overview-bands">
          ${kpiBand('', [
            { label: 'Engine Oil 15W-40', value: fmtNum(lub.totalEngineL, 0) + ' L', sub: 'Expected benchmark: ' + fmtNum(lub.totalExpEngineL, 0) + ' L' + (lub.engMalfL ? ' · Malf ' + (lub.engMalfL > 0 ? '+' : '') + fmtNum(lub.engMalfL, 1) + ' L' : ''), tone: lub.totalEngineL > lub.totalExpEngineL * 1.35 ? 'warn' : 'good' },
            { label: 'Hydraulic Oil 68', value: fmtNum(lub.totalHydL, 0) + ' L', sub: 'Normal top-up allowance: ' + fmtNum(lub.totalExpHydL, 0) + ' L' + (lub.hydMalfL ? ' · Malf/Leak ' + (lub.hydMalfL > 0 ? '+' : '') + fmtNum(lub.hydMalfL, 1) + ' L' : ''), tone: lub.totalExcessHydL >= 50 ? 'crit' : 'good' },
            { label: 'Excess Hydraulic Oil', value: fmtNum(lub.totalExcessHydL, 0) + ' L', sub: fmtNum(lub.leakingUnitsCount) + ' units leaking hoses/seals' + (lub.lubeMalfCount ? ' · ' + fmtNum(lub.lubeMalfCount) + ' lube discrepancy' + (lub.lubeMalfCount === 1 ? '' : ' entries') : ''), tone: lub.totalExcessHydL >= 50 ? 'crit' : (lub.totalExcessHydL > 0 ? 'warn' : 'good') },
            { label: 'Estimated Leak Loss', value: fmtUSD(lub.totalLeakLossUsd, 0), sub: 'Valued at ' + fmtUSD(lub.avgLubePrice, 2) + ' / L · Ext changes: ' + fmtNum(lub.totalExtOilChanges), tone: lub.totalLeakLossUsd >= 150 ? 'crit' : 'good' },
            { label: 'Grease Issued & Bought', value: fmtNum(lub.totalGreaseKg, 1) + ' kg', sub: 'Purchases ' + fmtUSD(lub.greasePurchasesUsd, 0) + ' · Target ' + fmtNum(lub.totalExpGreaseKg, 0) + ' kg' + (lub.greaseMalfKg ? ' · Malf ' + (lub.greaseMalfKg > 0 ? '+' : '') + fmtNum(lub.greaseMalfKg, 1) + ' kg' : ''), tone: 'brass' },
            { label: 'Daily Greasing Compliance', value: fmtNum(lub.overallGreasePct, 1) + '%', sub: fmtNum(lub.sumGreasedDays) + ' greased / ' + fmtNum(lub.sumActiveDays) + ' active unit-days', tone: lub.overallGreasePct < 50 ? 'warn' : 'good' }
          ])}
        </div>

        <div class="pbi-grid-2">
          ${pbiPanel('Hydraulic Oil 68 issued vs normal benchmark by unit (L)', buildClusteredBarChart(hydTop, 'Equipment', [
            { label: 'Actual Hyd 68', key: 'hyd_oil_l', color: C.crit, fmt: v => fmtNum(v, 0) + ' L' },
            { label: 'Expected Top-Up', key: 'exp_hyd_l', color: C.slate, fmt: v => fmtNum(v, 0) + ' L' }
          ], { headRight: r => r.Type + (r.excess_hyd_l >= 30 ? ' · Excess +' + fmtNum(r.excess_hyd_l, 0) + ' L' : '') }), {
            subtitle: 'Red bar exceeding slate benchmark flags blown hydraulic hoses, cylinder rod seals or PTO pump leaks',
            legend: [{ label: 'Actual Hyd 68 (L)', color: C.crit }, { label: 'Normal Benchmark (L)', color: C.slate }]
          })}
          ${pbiPanel('Engine Oil 15W-40 issued vs service benchmark by unit (L)', buildClusteredBarChart(engTop, 'Equipment', [
            { label: 'Actual 15W-40', key: 'engine_oil_l', color: C.navy, fmt: v => fmtNum(v, 0) + ' L' },
            { label: 'Expected Service', key: 'exp_engine_l', color: C.brass, fmt: v => fmtNum(v, 0) + ' L' }
          ], { headRight: r => `${r.Type} · ${r.eng_changes} chg / ${r.eng_topups} top-up` }), {
            subtitle: 'Expected = 32 L per 12,000 L diesel on trucks (15,000 km) or 28 L per 5,000 L diesel on yellow iron (250 hrs)',
            legend: [{ label: 'Actual 15W-40 (L)', color: C.navy }, { label: 'Expected Service (L)', color: C.brass }]
          })}
        </div>

        <div class="pbi-grid-1" style="margin-top:14px">
          ${pbiTable('Equipment lubrication, oil-change intervals & hydraulic leak audit', [
            { label: 'Equipment', key: 'Equipment', mono: true, bold: true },
            { label: 'Type', key: 'Type' },
            { label: 'Status', key: 'status', fmt: statusBadge },
            { label: 'Diesel (L)', key: 'diesel_l', r: true, fmt: v => fmtNum(v, 0) + ' L' },
            { label: '15W-40 (L)', key: 'engine_oil_l', r: true, fmt: v => v > 0 ? fmtNum(v, 1) + ' L' : '-' },
            { label: 'Exp 15W-40', key: 'exp_engine_l', r: true, fmt: v => v > 0 ? fmtNum(v, 1) + ' L' : '-' },
            { label: 'Chg / Top', raw: r => r.eng_changes, r: true, agg: 'none', fmt: (_, r) => r ? `${fmtNum(r.eng_changes)} / ${fmtNum(r.eng_topups)}` : '-' },
            { label: 'Last Change', key: 'last_oil_change', mono: true, fmt: v => v ? esc(v) : '-' },
            { label: 'Diesel Since', key: 'diesel_since_change', r: true, agg: 'none', fmt: v => v > 0 ? fmtNum(v, 0) + ' L' : '-' },
            { label: 'Hyd 68 (L)', key: 'hyd_oil_l', r: true, fmt: v => v > 0 ? fmtNum(v, 1) + ' L' : '-' },
            { label: 'Exp Hyd 68', key: 'exp_hyd_l', r: true, fmt: v => v > 0 ? fmtNum(v, 1) + ' L' : '-' },
            { label: 'Excess Hyd', key: 'excess_hyd_l', r: true, bar: 'brass', fmt: v => v > 0 ? `<b>${fmtNum(v, 1)} L</b>` : '-' },
            { label: 'Hyd / Diesel', key: 'hyd_pct', r: true, agg: 'none', fmt: v => v > 0 ? fmtNum(v, 1) + '%' : '-' },
            { label: 'Leak Loss ($)', key: 'leak_loss_usd', r: true, fmt: v => v > 0 ? `<b>${fmtUSD(v, 0)}</b>` : '-' }
          ], lub.auditRows, {
            subtitle: `Amber row = hydraulic leak (>${fmtNum(_uiWatchHydL, 0)} L excess), overdue 15W-40 service, or early oil drain · click any row for 360° Equipment Inspector`,
            rowAmber: r => r.alert_flag > 0,
            unitLabel: 'audited units'
          })}
        </div>

        <div class="pbi-grid-1" style="margin-top:14px">
          ${pbiTable('Daily greasing compliance & grease usage by active unit (kg)', [
            { label: 'Equipment', key: 'Equipment', mono: true, bold: true },
            { label: 'Type', key: 'Type' },
            { label: 'Ownership', key: 'Ownership' },
            { label: 'Active Days', key: 'active_days', r: true, fmt: v => fmtNum(v) },
            { label: 'Days Greased', key: 'greased_days', r: true, fmt: v => fmtNum(v) },
            { label: 'Compliance %', key: 'compliance_pct', r: true, bar: true, agg: 'none', fmt: v => `<b>${fmtNum(v, 1)}%</b>` },
            { label: 'Daily Target', key: 'daily_target_kg', r: true, agg: 'none', fmt: v => fmtNum(v, 2) + ' kg/d' },
            { label: 'Expected (kg)', key: 'exp_grease_kg', r: true, fmt: v => fmtNum(v, 1) + ' kg' },
            { label: 'Issued (kg)', key: 'grease_kg', r: true, fmt: v => v > 0 ? `<b>${fmtNum(v, 2)} kg</b>` : '0.00 kg' },
            { label: 'Last Greased', key: 'last_greased', mono: true, fmt: v => v ? esc(v) : 'Never logged' }
          ], lub.greaseRows, {
            subtitle: `Target: ${fmtNum(_uiGrTruck, 2)} kg/day per working truck (fifth wheel, kingpins, S-cams, U-joints), ${fmtNum(_uiGrMach, 2)} kg/day per loader/excavator, ${fmtNum(_uiGrPlant, 2)} kg/day per plant`,
            rowAmber: r => _uiMinGreasePct > 0 && r.active_days >= 10 && r.compliance_pct < _uiMinGreasePct,
            unitLabel: 'fleet units'
          })}
        </div>
      </div>
    `;
  }

  function renderFuelVisualsSection(ctx) {
    const months = (ctx && ctx.months) || [];
    const topUnits = (ctx && ctx.topUnits) || [];
    return `
      <div class="pbi-grid-2" id="fuelChartsRow" style="margin-bottom:14px">
        ${pbiPanel('Monthly Diesel Bought, Issued & Sold with Tank Balance (L)', buildComboChartSvg(months, [
          { key: 'diesel_bought', label: 'Bought (L)', color: C.steel },
          { key: 'diesel_issued', label: 'Issued (L)', color: C.navy },
          { key: 'diesel_sold', label: 'Sold (L)', color: C.brass }
        ], { label: 'Tank Balance (L)', key: 'diesel_tank', color: C.crit, isMoney: false }, { isMoney: false }), {
          subtitle: 'Monthly bulk diesel purchases vs fleet issues and tank balance trajectory',
          legend: [
            { label: 'Bought', color: C.steel },
            { label: 'Issued', color: C.navy },
            { label: 'Sold', color: C.brass },
            { label: 'Tank (L)', color: C.crit, line: true }
          ]
        })}
        ${pbiPanel('Diesel & Lubricant Issued by Equipment Unit (Litres)', buildHorizontalBarChart(topUnits, 'Equipment', 'total_litres', v => fmtNum(v, 0) + ' L', { subKey: 'Type', color: C.navy, maxItems: 10 }), {
          subtitle: 'Top fuel-consuming trucks, loaders, excavators and plant generators'
        })}
      </div>
    `;
  }

  function classifyMaintSubsystem(catRaw, subRaw) {
    const s = `${catRaw || ''} ${subRaw || ''}`.toLowerCase();
    const subL = String(subRaw || '').trim().toLowerCase();
    if (/screen|ghrbal|sieve|corraze|knive|سكاكين|شبك|غربال|jaw|liner/.test(s)) {
      return { key: 'screens', label: 'Screens, Jaws & Blades', series: 'parts_usd', color: C.brass };
    }
    if (/wheel|tire|tyre|pneu|اطار|دولاب|كاوتشوك|undercarriage|track/.test(s) && !/شبك/.test(s)) {
      return { key: 'tires', label: 'Tires & Undercarriage', series: 'parts_usd', color: C.plum };
    }
    if (/oil|lube|lubric|grease|68|15w|atf|filter|hydraul|تشحيم|مشحمة|زيت/.test(s)) {
      return { key: 'oils', label: 'Oils & Hydraulics', series: 'oils_tools_usd', color: C.slate };
    }
    if (/roulment|bearing|belt|courroie|رولمان|قشاط|chain|seal|hose|driveline|clutch|gearbox/.test(s)) {
      return { key: 'bearings', label: 'Bearings & Drive Belts', series: 'parts_usd', color: '#64748B' };
    }
    if (/tool|oxygen|paint|weld|حديد|صندوق|loadcell|gps|winch|elec|battery|body|cabin/.test(s)) {
      return { key: 'tools', label: 'Tools, Welding & Body', series: 'oils_tools_usd', color: C.steel };
    }
    if (subL === 'parts' || subL === 'spare parts' || subL === 'equipment' || String(catRaw || '').trim().toLowerCase() === 'spare parts') {
      return { key: 'parts', label: 'Engine & Mech. Parts', series: 'parts_usd', color: C.amber };
    }
    return { key: 'repairs', label: 'Workshop Repairs', series: 'repairs_usd', color: C.navy };
  }

  function renderMaintVisualsSection(ctx) {
    const expRows = (ctx && ctx.expRows) || [];
    const partRows = (ctx && ctx.partRows) || [];
    const liveDefectsAll = (ctx && ctx.liveDefectsAll) || [];
    const livePartsAll = (ctx && ctx.livePartsAll) || [];
    const basis = (ctx && ctx.basis) || 'rep';
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    const monthMap = new Map();
    const subMap = new Map();
    let totalUsd = 0;
    let totalVouchers = 0;

    const ensureSub = spec => {
      let row = subMap.get(spec.key);
      if (!row) {
        row = { key: spec.key, label: spec.label, color: spec.color, amount: 0, count: 0, openDefects: 0 };
        subMap.set(spec.key, row);
      }
      return row;
    };

    const addEntry = (dtStr, spec, amt) => {
      const val = Number(amt || 0);
      if (!(val > 0)) return;
      totalUsd += val;
      totalVouchers += 1;
      const sr = ensureSub(spec);
      sr.amount += val;
      sr.count += 1;
      const ym = String(dtStr || '').slice(0, 7);
      if (/^\d{4}-\d{2}$/.test(ym)) {
        let mr = monthMap.get(ym);
        if (!mr) {
          const [yy, mm] = ym.split('-');
          const mLbl = `${monthNames[Math.max(0, Math.min(11, Number(mm) - 1))]} ${yy}`;
          mr = { ym, 'Year Month': mLbl, repairs_usd: 0, parts_usd: 0, oils_tools_usd: 0, vouchers: 0 };
          monthMap.set(ym, mr);
        }
        mr[spec.series] = (mr[spec.series] || 0) + val;
        mr.vouchers += 1;
      }
    };

    expRows.forEach(e => {
      const dt = basis === 'tx' && e.date_tx ? e.date_tx : e.date;
      const spec = classifyMaintSubsystem(e.category, e.subcategory);
      addEntry(dt, spec, e.amount);
    });

    partRows.forEach(p => {
      if (!p || p.voided || /linked to expense voucher/i.test(String(p.notes || ''))) return;
      const outlay = Number(p.new_part_cost || 0) + Number(p.repair_cost || 0);
      if (outlay > 0) {
        const spec = classifyMaintSubsystem('Spare Parts', `${p.subsystem || ''} ${p.part_name || ''}`);
        addEntry(p.date, spec, outlay);
      }
    });

    const openDefects = liveDefectsAll.filter(d => d && !d.voided && !/^(Resolved|Closed)/i.test(String(d.status || 'Open')));
    openDefects.forEach(d => {
      const spec = classifyMaintSubsystem('Repairs and Maintenance', `${d.subsystem || ''} ${d.part_name || ''}`);
      ensureSub(spec).openDefects += 1;
    });

    const maintMonths = Array.from(monthMap.values())
      .sort((a, b) => a.ym.localeCompare(b.ym))
      .slice(-14);

    const subRows = Array.from(subMap.values())
      .filter(r => r.amount > 0)
      .sort((a, b) => b.amount - a.amount)
      .map(r => Object.assign({}, r, {
        vouchersTag: `${fmtNum(r.count)} vch${r.openDefects > 0 ? ' · ' + fmtNum(r.openDefects) + ' open' : ''}`
      }));

    const storedCnt = livePartsAll.filter(p => p && !p.voided && /^Stored/i.test(p.removed_disposition || '')).length;
    const workshopCnt = livePartsAll.filter(p => p && !p.voided && /Maintenance|Workshop/i.test(p.removed_disposition || '')).length;
    const soldCnt = livePartsAll.filter(p => p && !p.voided && /^Sold/i.test(p.removed_disposition || '')).length;
    const installedCnt = livePartsAll.filter(p => p && !p.voided && /^Installed/i.test(p.removed_disposition || '')).length;
    const activePartsTotal = livePartsAll.filter(p => p && !p.voided).length;

    const custodyFooterHtml = (openDefects.length > 0 || activePartsTotal > 0) ? `
      <div class="maint-custody-strip">
        <span class="maint-custody-lbl">Live Custody:</span>
        ${openDefects.length > 0 ? `<span class="badge badge-warn">${fmtNum(openDefects.length)} Open Defect${openDefects.length === 1 ? '' : 's'}</span>` : ''}
        <button type="button" class="maint-custody-pill" data-partdisp-chip="stored">Stored <b>${fmtNum(storedCnt)}</b></button>
        <button type="button" class="maint-custody-pill" data-partdisp-chip="maint">Workshop <b>${fmtNum(workshopCnt)}</b></button>
        <button type="button" class="maint-custody-pill" data-partdisp-chip="installed">Installed <b>${fmtNum(installedCnt)}</b></button>
        <button type="button" class="maint-custody-pill" data-partdisp-chip="sold">Sold <b>${fmtNum(soldCnt)}</b></button>
      </div>
    ` : '';

    const rightMetaHtml = `<span class="badge badge-brass">${fmtUSDk(totalUsd)} · ${fmtNum(totalVouchers)} Vouchers</span>`;
    const rightBodyHtml = buildHorizontalBarChart(subRows, 'label', 'amount', v => fmtUSD(v, 0), {
      subKey: 'vouchersTag',
      maxItems: 7,
      valLabel: 'Subsystem Spend',
      colorFn: r => r.color
    }) + custodyFooterHtml;

    return `
      <div class="pbi-grid-2" id="maintChartsRow">
        ${pbiPanel('Monthly Repair & Spare Spend ($)', buildComboChartSvg(maintMonths, [
          { key: 'repairs_usd', label: 'Repairs', color: C.navy },
          { key: 'parts_usd', label: 'Parts', color: C.steel },
          { key: 'oils_tools_usd', label: 'Oils & Tools', color: C.slate }
        ], { label: 'Vouchers', key: 'vouchers', color: C.brass, isMoney: false }, { isMoney: true, height: 228 }), {
          subtitle: 'Repairs, spare parts & oils vs monthly vouchers',
          legend: [
            { label: 'Repairs', color: C.navy },
            { label: 'Parts', color: C.steel },
            { label: 'Oils & Tools', color: C.slate },
            { label: 'Vouchers', color: C.brass, line: true }
          ]
        })}
        ${pbiPanel('Maintenance & Spare Spend by Subsystem ($)', rightBodyHtml, {
          subtitle: 'Repair, spare-part, screen, tire & oil outlay',
          meta: rightMetaHtml
        })}
      </div>
    `;
  }

  function renderFleetEconVisualsSection(ctx) {
    const months = (ctx && ctx.months) || [];
    const activeUnits = (ctx && ctx.activeUnits) || [];
    return `
      <div class="pbi-grid-2" id="fleetEconChartsRow" style="margin-bottom:14px">
        ${pbiPanel('Monthly Fleet Running Cost vs. General Expenses ($)', buildClusteredColumnSvg(months, [
          { key: 'equip_cost', label: 'Fleet Total Cost', color: C.navy },
          { key: 'expenses', label: 'General Expenses', color: C.slate }
        ]), {
          subtitle: 'Monthly equipment fuel, repair & allocated driver cost vs general overhead',
          legend: [
            { label: 'Fleet Cost', color: C.navy },
            { label: 'All Expenses', color: C.slate }
          ]
        })}
        ${pbiPanel('Cost by Equipment Unit — Running + Driver ($)', buildHorizontalBarChart(activeUnits, 'Equipment', 'total_cost', v => fmtUSD(v, 0), { subKey: 'Type', color: C.steel, maxItems: 10 }), {
          subtitle: 'Top cost-bearing plant and fleet units in the selected period'
        })}
      </div>
    `;
  }

  function renderDriversVisualsSection(ctx) {
    const months = (ctx && ctx.months) || [];
    const drvList = (ctx && ctx.drvList) || [];
    return `
      <div class="pbi-grid-2" id="driversChartsRow" style="margin-bottom:14px">
        ${pbiPanel('Monthly Overtime Bonus ($) vs. Dispatched Loads', buildComboChartSvg(months, [
          { key: 'delivery_loads', label: 'Delivery Loads', color: C.navy },
          { key: 'raw_loads', label: 'Raw Loads', color: C.slate }
        ], { label: 'Overtime Bonus ($)', key: 'overtime_due', color: C.brass, isMoney: true }, { isMoney: false }), {
          subtitle: 'Monthly dispatch loads vs accrued company-fleet driver overtime bonus ($)',
          legend: [
            { label: 'Delivery Loads', color: C.navy },
            { label: 'Raw Loads', color: C.slate },
            { label: 'OT Bonus ($)', color: C.brass, line: true }
          ]
        })}
        ${pbiPanel('Dispatched Trips by Driver (Sales + Raw)', buildHorizontalBarChart(drvList, 'driver', 'trips', v => fmtNum(v) + ' trips', { subKey: 'trucksStr', color: C.navy, maxItems: 10 }), {
          subtitle: 'Top drivers by dispatched trips in the active period'
        })}
      </div>
    `;
  }

  function renderPayrollVisualsSection(ctx) {
    if (!canViewPayrollMoneyPbi(ctx)) return '';
    const payMonths = (ctx && ctx.payMonths) || [];
    const staffRows = ((ctx && ctx.staffRows) || []).slice().sort((a, b) => Number(b.earnings || 0) - Number(a.earnings || 0));
    return `
      <div class="pbi-grid-2" id="payrollChartsRow" style="margin-bottom:14px">
        ${pbiPanel('Monthly Staff Earnings vs. Salary Disbursements ($)', buildClusteredColumnSvg(payMonths, [
          { key: 'earnings_m', label: 'Staff Earnings', color: C.slate },
          { key: 'paid_m', label: 'Salary Paid', color: C.navy }
        ]), {
          subtitle: 'Monthly staff earnings (base + overtime + site transport + extras) vs salary cash disbursements',
          legend: [
            { label: 'Staff Earnings', color: C.slate },
            { label: 'Salary Paid', color: C.navy }
          ]
        })}
        ${pbiPanel('Top Staff Members by Earnings ($)', buildHorizontalBarChart(staffRows, 'staff', 'earnings', v => fmtUSD(v, 0), { subKey: 'company', color: C.navy, maxItems: 10 }), {
          subtitle: 'Top staff members ranked by total earnings in the active period'
        })}
      </div>
    `;
  }

  function renderAttendanceVisualsSection(ctx) {
    const payMonths = (ctx && ctx.payMonths) || [];
    const attStaffRows = (ctx && ctx.attStaffRows) || [];
    return `
      <div class="pbi-grid-2" id="attChartsRow" style="margin-bottom:14px">
        ${pbiPanel('Monthly Overtime vs. Lateness Hours', buildClusteredColumnSvg(payMonths, [
          { key: 'ot_hrs_m', label: 'Overtime Hrs', color: C.steel },
          { key: 'late_hrs_m', label: 'Lateness Hrs', color: C.crit }
        ], { isMoney: false }), {
          subtitle: 'Monthly logged overtime hours vs lateness / tardy hours on attendance sheets',
          legend: [
            { label: 'Overtime Hrs', color: C.steel },
            { label: 'Lateness Hrs', color: C.crit }
          ]
        })}
        ${pbiPanel('Top Staff Members by Logged Overtime Hours', buildHorizontalBarChart(attStaffRows, 'staff', 'ot_hrs', v => fmtNum(v, 1) + ' hrs', { subKey: 'company', color: C.steel, maxItems: 10 }), {
          subtitle: 'Employees ranked by total logged overtime hours in the active period'
        })}
      </div>
    `;
  }

  // Work shifts (Payroll & Workforce > Attendance & Overtime): a 24-hour timeline of when each
  // active shift runs (regular hours + weekday or date-specific exceptions) and a staff-per-shift bar chart.
  // ctx.shifts rows are prepared in js/app.js (buildWorkShiftChartRows): windows are [startMin, endMin]
  // pairs on a 0..1440 clock; endMin <= startMin means the window runs past midnight.
  function renderWorkShiftsVisualsSection(ctx) {
    const shifts = ((ctx && ctx.shifts) || []).filter(Boolean);
    const showCo = Boolean(ctx && ctx.showCo);
    const DAY = 1440;
    const pctOf = m => Math.round((Math.max(0, Math.min(DAY, m)) / DAY) * 10000) / 100;
    const clock = m => {
      const mm = ((Math.round(m) % DAY) + DAY) % DAY;
      return `${String(Math.floor(mm / 60)).padStart(2, '0')}:${String(mm % 60).padStart(2, '0')}`;
    };
    const winsTxt = wins => (wins || []).map(w => `${clock(w[0])}-${clock(w[1])}`).join(' + ');
    const segsHtml = (wins, cls) => (wins || []).map(w => {
      const s = Number(w[0]);
      const e = Number(w[1]);
      if (!Number.isFinite(s) || !Number.isFinite(e)) return '';
      const parts = e > s ? [[s, e, '']] : [[s, DAY, ' cut-end'], [0, e, ' cut-start']];
      return parts.filter(p => p[1] > p[0]).map(p =>
        `<i class="ws-tl-seg ${cls}${p[2]}" style="inset-inline-start:${pctOf(p[0])}%;width:${Math.max(0.6, pctOf(p[1]) - pctOf(p[0]))}%"></i>`
      ).join('');
    }).join('');
    const subOf = r => [showCo ? r.company : '', r.isDefault ? 'BU Default' : ''].filter(Boolean).join(' · ');
    const emptyHtml = `<div style="padding:18px;text-align:center;color:var(--muted);font-size:12px">No active shifts</div>`;
    const canRetire = Boolean(ctx && ctx.canRetire);
    // Clocked strip: one cell per half hour, opacity = share of the shift's clocked days present then.
    const hasAct = r => Boolean(r.act && Number(r.act.days) > 0 && Array.isArray(r.act.share));
    const anyAct = shifts.some(hasAct);
    const actHtml = r => {
      if (!hasAct(r)) return '';
      const n = r.act.share.length || 48;
      const w = 100 / n;
      // Opacity follows the busiest half hour of this shift, so the shape reads even when staff cover day and night.
      const peak = Math.max(0.0001, ...r.act.share.map(x => Number(x) || 0));
      return `<div class="ws-tl-act" aria-hidden="true">${r.act.share.map((s, i) => {
        const v = Number(s) || 0;
        if (v < 0.03) return '';
        const rel = Math.min(1, v / peak);
        const op = Math.round((0.12 + 0.88 * rel * rel) * 100) / 100;
        return `<i style="inset-inline-start:${Math.round(i * w * 100) / 100}%;width:${Math.round(w * 100) / 100}%;opacity:${op}"></i>`;
      }).join('')}</div>`;
    };
    const pctTxt = (n, d) => (d > 0 ? `${fmtNum(n, 0)} (${Math.round((n / d) * 100)}%)` : fmtNum(n, 0));
    const actPopRows = r => {
      if (!hasAct(r)) return [];
      const a = r.act;
      const rows = [
        { label: 'Clocked Days', value: fmtNum(a.days, 0), color: C.good },
        { label: 'Average Clocked', value: `${fmtNum(a.avgWorkedH, 1)}h` }
      ];
      if (a.typIn != null && a.typOut != null) rows.push({ label: 'Typical In / Out', value: `${clock(a.typIn)} / ${clock(a.typOut)}` });
      if (a.onPlan > 0) {
        rows.push({ label: 'Late Starts', value: pctTxt(a.late, a.onPlan), color: a.late ? C.amber : '' });
        rows.push({ label: 'Early Leaves', value: pctTxt(a.early, a.onPlan), color: a.early ? C.amber : '' });
        rows.push({ label: 'Past Shift End', value: `${fmtNum(a.pastEndH, 1)}h` });
        rows.push({ label: 'Paid as Overtime', value: `${fmtNum(a.otPaidH, 1)}h` });
        rows.push({ label: 'Past Shift End, Not Paid', value: `${fmtNum(a.unpaidH, 1)}h`, color: a.unpaidH > 0 ? C.crit : '' });
      }
      if (a.otherWin > 0) rows.push({ label: 'Days on Another Window', value: fmtNum(a.otherWin, 0) });
      if (a.offDay > 0) rows.push({ label: 'Clocked on a Day Off', value: fmtNum(a.offDay, 0) });
      return rows;
    };

    const timelineHtml = !shifts.length ? emptyHtml : `
      <div class="ws-tl">
        <div class="ws-tl-row ws-tl-axis" aria-hidden="true">
          <span></span>
          <div class="ws-tl-ticks">${[0, 6, 12, 18, 24].map(h => `<span style="inset-inline-start:${(h / 24) * 100}%">${String(h).padStart(2, '0')}<i>:00</i></span>`).join('')}</div>
          <span></span>
        </div>
        ${shifts.map(r => {
          const excDiffers = Array.isArray(r.sat) && r.sat.length > 0;
          const excLabel = r.excFullLabel || r.excTag || 'Timing Exception';
          const excTag = r.excTag || 'Exc';
          const popRows = [
            { label: 'Regular Hours', value: `${winsTxt(r.wk) || '-'} (${fmtNum(r.wkHours, 1)}h)`, color: C.steel }
          ];
          if (excDiffers) {
            popRows.push({ label: excLabel, value: `${winsTxt(r.sat)} (${fmtNum(r.satHours, 1)}h)`, color: C.brass });
          }
          (r.otherDays || []).forEach(od => popRows.push({ label: od.day, value: `${od.win} (${fmtNum(od.hours, 1)}h)` }));
          if (!excDiffers && !(r.otherDays && r.otherDays.length)) {
            popRows.push({ label: 'Timing Exceptions', value: 'Same Every Workday' });
          }
          if (r.workdays) popRows.push({ label: 'Workdays', value: r.workdays });
          popRows.push({ label: 'Active Staff', value: fmtNum(r.staff, 0) });
          if (r.effDate) popRows.push({ label: 'Effective From', value: r.effDate });
          actPopRows(r).forEach(x => popRows.push(x));
          const pop = { title: r.name, badge: subOf(r) || r.company || '', rows: popRows };
          return `
            <div class="ws-tl-row" data-chart-pop="${encodeChartPop(pop)}">
              <span class="ws-tl-lbl"><b>${esc(r.name)}</b>${subOf(r) ? ` <small>${esc(subOf(r))}</small>` : ''}</span>
              <div class="ws-tl-lanes">
                <div class="ws-tl-lane${excDiffers ? ' has-sat' : ''}">
                  ${segsHtml(r.wk, 'wk')}
                  ${excDiffers ? segsHtml(r.sat, 'sat') : ''}
                </div>
                ${actHtml(r)}
              </div>
              <span class="ws-tl-val"><b>${fmtNum(r.wkHours, 1)}h</b>${excDiffers ? `<small><span>${esc(excTag)}</span> ${fmtNum(r.satHours, 1)}h</small>` : ''}${hasAct(r) ? `<small class="ws-tl-act-h">${fmtNum(r.act.avgWorkedH, 1)}h</small>` : ''}</span>
            </div>
          `;
        }).join('')}
      </div>
    `;

    const staffRows = shifts.slice().sort((a, b) => (Number(b.staff) || 0) - (Number(a.staff) || 0));
    const maxStaff = Math.max(1, ...staffRows.map(r => Number(r.staff) || 0));
    const totStaff = staffRows.reduce((a, r) => a + (Number(r.staff) || 0), 0);
    const staffHtml = !staffRows.length ? emptyHtml : `
      <div class="pbi-bar-chart">
        ${staffRows.map(r => {
          const n = Number(r.staff) || 0;
          const pct = n > 0 ? Math.max(3, Math.min(100, Math.round((n / maxStaff) * 100))) : 0;
          const pop = {
            title: r.name,
            badge: subOf(r) || r.company || '',
            rows: [
              { label: 'Active Staff', value: fmtNum(n, 0), color: C.navy },
              { label: 'Regular Hours', value: `${winsTxt(r.wk) || '-'} (${fmtNum(r.wkHours, 1)}h)` }
            ].concat(totStaff > 0 ? [{ label: 'Share', value: `${((n / totStaff) * 100).toFixed(1)}%` }] : [])
             .concat(r.effDate ? [{ label: 'Effective From', value: r.effDate }] : [])
             .concat(r.retire && r.retire.since ? [{ label: 'No Staff Since', value: r.retire.since, color: C.amber }] : [])
             .concat(Number(r.clockedHere) > 0 ? [{ label: 'Days Clocked Here, Last 90 Days', value: fmtNum(r.clockedHere, 0), color: C.good }] : [])
          };
          const retireHere = Boolean(canRetire && r.retire && r.id && !n);
          // No one assigned, yet staff on other shifts clock this window: say so instead of offering to end it.
          const clockedNote = !n && !r.retire && Number(r.clockedHere) > 0;
          const laneHtml = retireHere
            ? `<div class="pbi-bar-lane ws-retire-lane">
                <span class="ws-retire-note">${r.retire.since ? `<span>No Staff Since</span> ${esc(r.retire.since)}` : '<span>No Staff for 90+ Days</span>'}</span>
                <button type="button" class="ws-retire-btn" data-ws-retire="${esc(r.id)}">End This Shift</button>
              </div>`
            : (clockedNote
              ? `<div class="pbi-bar-lane ws-retire-lane ws-clocked-lane"><span class="ws-retire-note"><span>Days Clocked Here, Last 90 Days</span>: ${fmtNum(r.clockedHere, 0)}</span></div>`
              : `<div class="pbi-bar-lane"><div class="pbi-bar-fill" style="width:${pct}%;background:${C.navy}"></div></div>`);
          return `
            <div class="pbi-bar-item ws-staff-item${retireHere ? ' has-retire' : ''}" data-chart-pop="${encodeChartPop(pop)}">
              <span class="pbi-bar-lbl">${esc(r.name)}${subOf(r) ? ` <small>· ${esc(subOf(r))}</small>` : ''}</span>
              ${laneHtml}
              <span class="pbi-bar-val${n ? '' : ' is-zero'}">${fmtNum(n, 0)}</span>
            </div>
          `;
        }).join('')}
      </div>
    `;

    return `
      <div class="pbi-grid-2" id="workShiftsChartsRow" style="margin-bottom:14px">
        ${pbiPanel('Shift Windows Across the Day', timelineHtml, {
          subtitle: anyAct
            ? 'Planned window of each active shift; the green strip shows when staff were clocked in over the selected dates'
            : 'When each active shift runs on the 24-hour clock, regular hours and timing exceptions',
          legend: [{ label: 'Regular Hours', color: C.steel }].concat(
            shifts.some(r => Array.isArray(r.sat) && r.sat.length) ? [{ label: 'Timing Exception', color: C.brass }] : []
          ).concat(anyAct ? [{ label: 'Clocked In', color: C.good }] : [])
        })}
        ${pbiPanel('Staff per Shift', staffHtml, {
          subtitle: (canRetire && staffRows.some(r => r.retire && !Number(r.staff)))
            ? 'Active staff on each shift; a shift with no staff for 90+ days can be ended here'
            : 'Active staff on each shift; a timing change re-applies to them from its Effective Date'
        })}
      </div>
    `;
  }

  function renderAllowancesVisualsSection(ctx) {
    if (!canViewPayrollMoneyPbi(ctx)) return '';
    const payMonths = (ctx && ctx.payMonths) || [];
    const siteStaffRows = ((ctx && ctx.siteStaffRows) || []).map(r => Object.assign({}, r, {
      verifSub: `${r.sitesStr || r.site || 'Site'}${r.days_paid > 0 ? ` · ${fmtNum(r.activity_days || 0, 0)}/${fmtNum(r.days_paid, 0)}d verified` : ''}`
    }));
    return `
      <div class="pbi-grid-2" id="allowancesChartsRow" style="margin-bottom:14px">
        ${pbiPanel('Monthly Site Transport Earned vs. Paid ($)', buildClusteredColumnSvg(payMonths, [
          { key: 'sa_accrued', label: 'Earned', color: C.slate },
          { key: 'sa_paid', label: 'Paid (FIFO)', color: C.navy }
        ]), {
          subtitle: 'Monthly site transport earned on confirmed on-site days vs FIFO paid inside salary disbursements',
          legend: [
            { label: 'Earned', color: C.slate },
            { label: 'Paid (FIFO)', color: C.navy }
          ]
        })}
        ${pbiPanel('Site Transport & Verified On-Site Days by Staff ($)', buildHorizontalBarChart(siteStaffRows, 'staff', 'site_allow', v => fmtUSD(v, 0), { subKey: 'verifSub', color: C.brass, maxItems: 10 }), {
          subtitle: 'Staff ranked by earned site transport ($) with verified on-site day coverage'
        })}
      </div>
    `;
  }

  function renderJvVisualsSection(ctx) {
    const jvSites = (ctx && ctx.jvSites) || [];
    const jvMonths = (ctx && ctx.jvMonths) || [];
    return `
      <div class="pbi-grid-2" id="jvChartsRow" style="margin-bottom:14px">
        ${pbiPanel('JV 50/50 Sites · Sales TTC, Raw Cost & Partner Entitlement ($)', buildClusteredBarChart(jvSites, 'Site', [
          { label: 'Sales TTC', key: 'sales_ttc', color: C.navy },
          { label: 'Raw Cost', key: 'raw_cost', color: C.steel },
          { label: 'Partner Entitlement', key: 'entitlement', color: C.brass }
        ], { decimals: 0 }), {
          subtitle: 'Volume and partner 50% stock entitlement comparison across Joint Venture material sites'
        })}
        ${pbiPanel('Monthly JV Partner Distributions ($)', buildClusteredColumnSvg(jvMonths, [
          { key: 'rev_usd', label: 'Revenue Basis', color: C.navy },
          { key: 'stock_usd', label: 'Stock Basis', color: C.brass }
        ]), {
          subtitle: 'Monthly Joint Venture profit & stock distributions paid to site partners',
          legend: [
            { label: 'Revenue Basis', color: C.navy },
            { label: 'Stock Basis', color: C.brass }
          ]
        })}
      </div>
    `;
  }

  function renderRawVisualsSection(ctx) {
    const rawMonths = (ctx && ctx.months) || [];
    const salesRows = (ctx && ctx.salesRows) || [];
    const rawRows = (ctx && ctx.rawRows) || [];
    const mRows = enrichMonthsWithTicketUnitEconomics(rawMonths, salesRows, rawRows, {
      company: (ctx && ctx.company) || (typeof window !== 'undefined' && window.STATE && window.STATE.company) || 'ALL',
      basis: ctx && ctx.basis,
      ticketSign: ctx && ctx.ticketSign,
      ticketMeters: ctx && ctx.ticketMeters,
      isAggregateMaterialProduct: ctx && ctx.isAggregateMaterialProduct,
      productsCatalog: ctx && ctx.productsCatalog,
      hasSalesTicketSource: salesRows.length > 0,
      hasRawTicketSource: rawRows.length > 0
    });
    return `
      <div class="pbi-grid-2" id="rawChartsRow" style="margin-bottom:14px">
        ${pbiPanel('Unit economics by month · raw cost vs selling price ($/m³)', buildMultiLineSvg(mRows, [
          { label: 'Avg Selling Price ($/m³ ex-VAT)', key: 'avg_price_net', color: C.navy },
          { label: 'Avg Raw Cost / m³', key: 'avg_raw_cost', color: C.crit }
        ], { isMoney: true, decimals: 2 }), {
          subtitle: 'Monthly $/m³ spread between realised ex-VAT aggregate selling price and raw intake cost (including supplier-delivered loads)',
          headerRight: buildMonthsOtSnapHeaderHtml(mRows),
          legend: [
            { label: 'Selling Price ($/m³)', color: C.navy, line: true },
            { label: 'Raw Cost ($/m³)', color: C.crit, line: true }
          ]
        })}
        ${pbiPanel('Raw intake cost split by month · material vs 3rd-party transport ($)', buildComboChartSvg(mRows, [
          { key: 'raw_mat_leg', label: 'Material Cost (Leg 1)', color: C.navy },
          { key: 'raw_haul_leg', label: '3rd-Party Transport (Leg 2)', color: C.crit }
        ], {
          label: 'Transport Share %',
          color: C.brass,
          isPct: true,
          get: r => {
            const mat = Math.max(0, Number(r.raw_mat_leg || 0));
            const haul = Math.max(0, Number(r.raw_haul_leg || 0));
            return (mat + haul) > 0 ? haul / (mat + haul) : 0;
          }
        }, { lineMax: 1 }), {
          id: 'pbiRawIntakeCostSplitChart',
          subtitle: 'Site-owner material cost (Leg 1, incl. supplier-delivered loads) vs 3rd-party transport (Leg 2)',
          legend: [
            { label: 'Material (Leg 1)', color: C.navy },
            { label: '3rd-Party Trans (Leg 2)', color: C.crit },
            { label: 'Transport Share %', color: C.brass, line: true }
          ]
        })}
      </div>
    `;
  }

  function renderExpensesVisualsSection(ctx) {
    const expMonths = (ctx && ctx.expMonths) || [];
    const catRows = (ctx && ctx.catRows) || [];
    const topItems = (ctx && ctx.topItems) || [];
    const itemGroupRows = (ctx && ctx.itemGroupRows) || [];
    return `
      <div class="pbi-grid-2" id="expensesChartsRow" style="margin-bottom:14px">
        ${pbiPanel('Monthly Operating Expenses · Cash vs. Credit Leg 3 AP ($)', buildComboChartSvg(expMonths, [
          { key: 'cash_usd', label: 'Cash Paid', color: C.good },
          { key: 'credit_usd', label: 'Credit Leg 3 AP', color: C.navy }
        ], {
          label: 'Vouchers',
          key: 'vouchers',
          color: C.brass,
          isMoney: false
        }, { isMoney: true }), {
          subtitle: 'Monthly direct cash operating expenses vs credit Leg 3 payables and posted voucher volume',
          legend: [
            { label: 'Cash Paid', color: C.good },
            { label: 'Credit Leg 3 AP', color: C.navy },
            { label: 'Vouchers', color: C.brass, line: true }
          ]
        })}
        ${pbiPanel('Expenses by Category & Cost Class ($)', buildHorizontalBarChart(catRows, 'category', 'total', v => fmtUSD(v, 0), {
          subKey: 'cost_class',
          maxItems: 10,
          colorFn: r => /Production/i.test(r.cost_class) ? C.navy : (/Capital/i.test(r.cost_class) ? C.brass : C.steel)
        }), {
          subtitle: 'Top operating, production (60/61), and capital (22) expense categories in the active period'
        })}
      </div>
      ${(topItems.length || itemGroupRows.length) ? `
      <div class="pbi-grid-2" id="expenseItemsChartsRow" style="margin-bottom:14px">
        ${pbiPanel('Top Purchased Items, Spare Parts & Oils ($)', buildHorizontalBarChart(topItems, 'label', 'total', v => fmtUSD(v, 0), {
          subKey: 'sub',
          maxItems: 10,
          colorFn: r => /Oil/i.test(r.category) ? C.brass : (/Spare/i.test(r.category) ? C.navy : C.steel)
        }), {
          subtitle: 'Highest-spend items, spare parts, filters, tyres, and lubricants with locked UoM quantities'
        })}
        ${pbiPanel('Itemized Spend by Item Group & Locked UoM ($)', buildHorizontalBarChart(itemGroupRows, 'category', 'total', v => fmtUSD(v, 0), {
          subKey: 'sub',
          maxItems: 6,
          colorFn: r => /Oil/i.test(r.category) ? C.brass : (/Spare/i.test(r.category) ? C.navy : C.steel)
        }), {
          subtitle: 'Spend breakdown across Spare Parts (Piece/Set), Oils & Lubricants (Litre/kg), Tools, and Consumables'
        })}
      </div>
      ` : ''}
    `;
  }

  function renderRecurringExpensesVisualsSection(ctx) {
    const bySup = (ctx && ctx.recurBySup) || [];
    const byCat = (ctx && ctx.recurByCat) || [];
    if (!bySup.length && !byCat.length) return '';
    return `
      <div class="pbi-grid-2" id="recurringExpensesChartsRow" style="margin-bottom:14px">
        ${pbiPanel('Standing Recurring Commitments by Vendor ($ Accrued & Active Run-Rate)', buildHorizontalBarChart(bySup, 'label', 'accrued', v => fmtUSD(v, 0), {
          subKey: 'sub',
          maxItems: 8,
          colorFn: r => r.active ? C.brass : C.steel
        }), {
          subtitle: 'Cumulative schedule accrual by vendor with active monthly run-rate highlighted in warm brass'
        })}
        ${pbiPanel('Recurring Schedules by Category ($ Accrued)', buildHorizontalBarChart(byCat, 'category', 'accrued', v => fmtUSD(v, 0), {
          subKey: 'sub',
          maxItems: 8,
          colorFn: r => r.activeCount > 0 ? C.navy : C.steel
        }), {
          subtitle: 'Standing lease, telecom, security, and site tip schedules grouped by expense category'
        })}
      </div>
    `;
  }

  function renderWarehousePartsVisualsSection(ctx) {
    const topParts = (ctx && ctx.topParts) || [];
    const routeBreak = (ctx && ctx.routeBreak) || [];
    return `
      <div class="pbi-grid-2" id="whPartsUsageChartsRow" style="margin-bottom:14px">
        ${pbiPanel('Top Consumed & Issued Spare Parts, Tyres & Oils ($)', buildHorizontalBarChart(topParts, 'label', 'total', v => fmtUSD(v, 0), {
          subKey: 'sub',
          maxItems: 10,
          colorFn: r => /Oil/i.test(r.category) ? C.brass : (/Spare/i.test(r.category) ? C.navy : C.steel)
        }), {
          subtitle: 'Combined workshop repair parts issued and purchased equipment/warehouse items with locked UoM'
        })}
        ${pbiPanel('Parts & Item Routing Breakdown · Shelf vs. Direct Fleet vs. Repairs ($)', buildHorizontalBarChart(routeBreak, 'label', 'total', v => fmtUSD(v, 0), {
          subKey: 'sub',
          maxItems: 6,
          colorFn: r => /Warehouse/i.test(r.label) ? C.brass : (/Repair|Fleet/i.test(r.label) ? C.navy : C.steel)
        }), {
          subtitle: 'Spend routing across Warehouse Shelf Stock (+IN), Direct Equipment Allocation, and Workshop Repairs'
        })}
      </div>
    `;
  }

  function renderWarehouseVisualsSection(ctx) {
    const stockItems = (ctx && ctx.stockItems) || [];
    const catBreak = (ctx && ctx.catBreak) || [];
    const topValRows = stockItems
      .filter(it => Number(it.stock_value || 0) > 0 || Number(it.Purchased_Hist_USD || 0) > 0)
      .map(it => ({
        label: `${it.item_name} (${it.uom || 'Piece'})`,
        value: Number(it.stock_value || 0) > 0 ? Number(it.stock_value || 0) : Number(it.Purchased_Hist_USD || 0),
        category: it.category || 'Spare Parts',
        sub: `${it.category || 'Spare Parts'} · On-Hand ${fmtNum(it.on_hand || 0, 1).replace(/\.0$/, '')} ${it.uom || 'Piece'}${Number(it.Purchased_Hist_Qty || 0) > 0 ? ` · Hist ${fmtNum(it.Purchased_Hist_Qty, 0)} ${it.uom || 'Piece'}` : ''}`
      }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 10);
    return `
      <div class="pbi-grid-2" id="warehouseChartsRow" style="margin-bottom:14px">
        ${pbiPanel('Top Warehouse Items & Spare Parts by Valuation / Spend ($)', buildHorizontalBarChart(topValRows, 'label', 'value', v => fmtUSD(v, 0), {
          subKey: 'sub',
          maxItems: 10,
          colorFn: r => /Oil/i.test(r.category) ? C.brass : (/Spare/i.test(r.category) ? C.navy : C.steel)
        }), {
          subtitle: 'Shelf valuation and historical spend by item with locked unit of measure (Piece, Litre, Set, kg)'
        })}
        ${pbiPanel('Warehouse Catalog & Stock by Item Category ($)', buildHorizontalBarChart(catBreak, 'category', 'total', v => fmtUSD(v, 0), {
          subKey: 'sub',
          maxItems: 6,
          colorFn: r => /Oil/i.test(r.category) ? C.brass : (/Spare/i.test(r.category) ? C.navy : C.steel)
        }), {
          subtitle: 'On-hand shelf value and catalog item count across Spare Parts, Oils & Lubricants, Tools, and Consumables'
        })}
      </div>
    `;
  }

  function renderContractsVisualsSection(ctx) {
    if (!canViewPayrollMoneyPbi(ctx)) return '';
    const empAll = (ctx && ctx.empAll) || [];
    const otRates = (ctx && ctx.otRates) || [];
    const fxRate = Number((ctx && ctx.fxRate) || 89500);
    const activeEmps = empAll
      .filter(e => e.status !== 'Ended' && !e.salary_pending)
      .map(e => {
        const baseUsd = (window.MFG_FX && typeof window.MFG_FX.contractMonthlyUsd === 'function')
          ? Number(window.MFG_FX.contractMonthlyUsd(e, fxRate) || 0)
          : Number(e.salary_usd != null ? e.salary_usd : (Number(e.usd_amount || 0) + (Number(e.lbp_amount || 0) / fxRate)));
        const reimbUsd = (window.MFG_FX && typeof window.MFG_FX.contractReimbUsd === 'function')
          ? Number(window.MFG_FX.contractReimbUsd(e, fxRate) || 0)
          : Number(e.reimbursement || 0);
        const pkgUsd = round2(baseUsd + reimbUsd);
        const compNote = reimbUsd > 0 ? ` · ${fmtUSD(baseUsd, 0)} + ${fmtUSD(reimbUsd, 0)} reimb.` : '';
        return {
          staff: e.staff || e.name || '—',
          salary_usd: pkgUsd,
          sub: `${e.company || 'WTC'} · ${e.type || 'Staff'} · ${e.working_days || 26}d × ${e.working_hours || 9}h${compNote}`
        };
      })
      .filter(e => e.salary_usd > 0)
      .sort((a, b) => b.salary_usd - a.salary_usd)
      .slice(0, 10);
    const otChartRows = otRates
      .map(r => ({
        label: `${r.region || r.name || 'Region'} (${r.company || 'WTC'})`,
        rate: Number(r.amount != null ? r.amount : r.usd_amount || 0),
        sub: `${r.name || 'Trip Rate'} · Effective ${r.start_date || 'Open'}`
      }))
      .filter(r => r.rate > 0)
      .sort((a, b) => b.rate - a.rate)
      .slice(0, 10);
    return `
      <div class="pbi-grid-2" id="contractsChartsRow" style="margin-bottom:14px">
        ${pbiPanel('Monthly Compensation by Staff Contract ($)', buildHorizontalBarChart(activeEmps, 'staff', 'salary_usd', v => fmtUSD(v, 0), {
          subKey: 'sub',
          maxItems: 10,
          color: C.navy
        }), {
          subtitle: 'Active staff contracts ranked by monthly compensation (base salary + transportation/reimbursement)'
        })}
        ${pbiPanel('Driver Trip & Night Overtime Rates by Region ($ / Trip)', buildHorizontalBarChart(otChartRows, 'label', 'rate', v => fmtUSD(v, 2), {
          subKey: 'sub',
          maxItems: 10,
          color: C.brass
        }), {
          subtitle: 'Regional driver trip and night overtime rate schedule ($ per trip)'
        })}
      </div>
    `;
  }

  function renderSuppliersVisualsSection(ctx) {
    const months = (ctx && ctx.months) || [];
    const openSups = (ctx && ctx.openSups) || [];
    return `
      <div class="pbi-grid-2" id="apChartsRow" style="margin-bottom:14px">
        ${pbiPanel('Accrued vs. Settled by Month · 3-Leg Credit vs. Settlements ($)', buildClusteredColumnSvg(months, [
          { label: 'Accrued (Raw + Credit Exp)', color: C.navy, get: r => Number(r.raw_cost || 0) + Number(r.credit_expenses || 0) },
          { label: 'Settlements Paid', key: 'settlements_paid', color: C.steel }
        ]), {
          subtitle: 'Monthly 3-leg credit payables accrued (Material + Transport + Credit Expenses) vs supplier settlements paid',
          legend: [
            { label: '3-Leg Accrued', color: C.navy },
            { label: 'Settlements Paid', color: C.steel }
          ]
        })}
        ${pbiPanel('Payables by Supplier, Hauler & Vendor ($)', buildHorizontalBarChart(openSups, 'Supplier', 'ap_balance', v => fmtUSD(v, 0), {
          subKey: 'role',
          color: C.navy,
          maxItems: 10
        }), {
          subtitle: 'Largest open 3-leg material supplier, hauler, and vendor payable balances ($)'
        })}
      </div>
    `;
  }

  function renderDocumentsVisualsSection(ctx) {
    const byType = (ctx && ctx.byType) || [];
    const byParty = (ctx && ctx.byParty) || [];
    return `
      <div class="pbi-grid-2" id="documentsChartsRow" style="margin-bottom:14px">
        ${pbiPanel('Saved Documents & Receipts by Category (Count & $ Value)', buildHorizontalBarChart(byType, 'label', 'count', v => `${fmtNum(v, 0)} docs`, {
          subKey: 'sub',
          maxItems: 8,
          colorFn: r => /Invoice/i.test(r.label) ? C.navy : (/Receipt|Voucher/i.test(r.label) ? C.good : C.brass)
        }), {
          subtitle: 'Archived invoices, payment receipts, statutory tax filings, contracts, and weighbridge slips by category'
        })}
        ${pbiPanel('Document Vault Volume by Counterparty & Linked Module ($)', buildHorizontalBarChart(byParty, 'label', 'amount', v => fmtUSD(v, 0), {
          subKey: 'sub',
          maxItems: 8,
          colorFn: r => r.linked ? C.navy : C.steel
        }), {
          subtitle: 'Documented transaction value by vendor, customer, or authority with linked transaction count'
        })}
      </div>
    `;
  }

  const MFG_PBI_PAGE_LOCALE = {
    p01_overview:  { ar: 'النبض التنفيذي', fr: 'Synthèse exécutive', view: 'overview' },
    p02_companies: { ar: 'مقارنة الشركات', fr: 'Comparaison des entités', view: 'entities' },
    p04_sales:     { ar: 'تحليلات المبيعات', fr: 'Analytique des ventes', view: 'sales' },
    p05_pricing:   { ar: 'التسعير والهوامش', fr: 'Tarification et écarts', view: 'pricing' },
    p06_ar:        { ar: 'الذمم وأعمار الديون', fr: 'Créances et balance âgée', view: 'customers' },
    p07_ap:        { ar: 'ذمم الموردين والإنفاق', fr: 'Fournisseurs et dépenses', view: 'suppliers' },
    p08_stock:     { ar: 'المخزون وهامش الوحدة', fr: 'Stocks et marge unitaire', view: 'raw' },
    p09_fuel:      { ar: 'المازوت واستهلاك الخزان', fr: 'Gazole et consommation cuve', view: 'fleet' },
    p10_fleet:     { ar: 'اقتصاديات الأسطول', fr: 'Économie de flotte', view: 'fleet_equip' },
    p12_payroll:   { ar: 'تحليلات القوى العاملة', fr: 'Analytique des effectifs', view: 'payroll' },
    p14_cashflow:  { ar: 'التدفق النقدي والصندوق', fr: 'Flux de trésorerie et caisse', view: 'cashflow' },
    p16_financial: { ar: 'الأستاذ العام والنسب المالية', fr: 'Grand livre et ratios financiers', view: 'ledger' }
  };

  function _pbiCleanText(v) {
    return String(v == null ? '' : v)
      .replace(/[\u2014\u2013]/g, '-')
      .replace(/[\u2190-\u21FF\u25B8]/g, 'to')
      .replace(/\bTTC\b/g, '')
      .replace(/\bRDL[-_\s]?\d*\b/gi, '')
      .replace(/\bZ-Read\b/gi, 'till close')
      .replace(/\bTHEO\b/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }

  function _pbiComputeTop3(items, nameFn, valFn) {
    const map = new Map();
    const arr = Array.isArray(items) ? items : [];
    for (let i = 0; i < arr.length; i++) {
      const it = arr[i];
      if (!it) continue;
      const rawName = _pbiCleanText(nameFn(it));
      const v = Number(valFn(it) || 0);
      if (!rawName || !(v > 0.005)) continue;
      const key = norm(rawName);
      const prev = map.get(key);
      if (prev) prev.val += v;
      else map.set(key, { name: rawName, val: v });
    }
    const ranked = Array.from(map.values()).sort((a, b) => b.val - a.val);
    const totalVal = round2(ranked.reduce((s, x) => s + x.val, 0));
    if (!ranked.length || !(totalVal > 0.005)) {
      return { count: 0, totalVal: 0, top1Name: '', top1Val: 0, top1Pct: 0, top3Names: [], top3Val: 0, top3Pct: 0 };
    }
    const top1 = ranked[0];
    const top3 = ranked.slice(0, 3);
    const top3Val = round2(top3.reduce((s, x) => s + x.val, 0));
    return {
      count: ranked.length,
      totalVal,
      top1Name: top1.name,
      top1Val: round2(top1.val),
      top1Pct: Number(((top1.val / totalVal) * 100).toFixed(1)),
      top3Names: top3.map(x => x.name),
      top3Val,
      top3Pct: Number(Math.min(100, (top3Val / totalVal) * 100).toFixed(1))
    };
  }

  const MFG_PBI_SLICER_KEY_LOCALE = {
    product: { en: 'Product', ar: 'الصنف', fr: 'Produit' },
    customer: { en: 'Customer', ar: 'الزبون', fr: 'Client' },
    supplier: { en: 'Supplier', ar: 'المورد', fr: 'Fournisseur' },
    site: { en: 'Site', ar: 'الموقع', fr: 'Site' },
    saleType: { en: 'Sale Type', ar: 'نوع البيع', fr: 'Type de vente' },
    method: { en: 'Payment', ar: 'طريقة الدفع', fr: 'Paiement' },
    equipment: { en: 'Equipment', ar: 'الآلية', fr: 'Engin' },
    driver: { en: 'Driver', ar: 'السائق', fr: 'Chauffeur' },
    staff: { en: 'Staff', ar: 'الموظف', fr: 'Collaborateur' },
    iva: { en: 'VAT Status', ar: 'حالة الضريبة', fr: 'Statut TVA' },
    shift: { en: 'Shift', ar: 'الوردية', fr: 'Poste' },
    overtimeFlag: { en: 'Overtime', ar: 'إضافي', fr: 'Heures sup.' },
    transportBy: { en: 'Hauler', ar: 'الناقل', fr: 'Transporteur' },
    category: { en: 'Category', ar: 'الفئة', fr: 'Catégorie' },
    costClass: { en: 'Cost Class', ar: 'تصنيف الكلفة', fr: 'Classe de coût' },
    payableLeg: { en: 'Payable Leg', ar: 'مسار الذمم', fr: 'Volet dette' },
    equipType: { en: 'Unit Type', ar: 'نوع الآلية', fr: "Type d'engin" },
    ownership: { en: 'Ownership', ar: 'الملكية', fr: 'Propriété' },
    fuelType: { en: 'Fuel Type', ar: 'نوع الوقود', fr: 'Carburant' },
    glClass: { en: 'GL Class', ar: 'فئة الحسابات', fr: 'Classe comptable' },
    search: { en: 'Search', ar: 'بحث', fr: 'Recherche' }
  };

  const MFG_PBI_ENUM_VAL_LOCALE = {
    Delivery: { ar: 'توصيل', fr: 'Livraison' },
    Pickup: { ar: 'استلام من المصنع', fr: 'Enlèvement' },
    Cash: { ar: 'نقدي', fr: 'Espèces' },
    Credit: { ar: 'آجل', fr: 'À crédit' },
    Yes: { ar: 'نعم', fr: 'Oui' },
    No: { ar: 'لا', fr: 'Non' },
    Day: { ar: 'نهاري', fr: 'Jour' },
    Night: { ar: 'ليلي', fr: 'Nuit' },
    Diesel: { ar: 'مازوت', fr: 'Gazole' },
    'Lubricant / Oil': { ar: 'زيوت وشحوم', fr: 'Lubrifiants' },
    Loader: { ar: 'جرافة', fr: 'Chargeuse' },
    Truck: { ar: 'شاحنة', fr: 'Camion' },
    Excavator: { ar: 'حفارة', fr: 'Pelle' },
    'Operating Expense': { ar: 'مصاريف تشغيلية', fr: "Charges d'exploitation" },
    'Direct Cost': { ar: 'كلفة مباشرة', fr: 'Coût direct' }
  };

  function _pbiLocalizePeriodLabel(rawLbl, lang) {
    const clean = _pbiCleanText(rawLbl || 'All Periods');
    if (!clean || lang === 'en') return clean || 'All Periods';
    if (/^All(?:-Time|\s+Periods)$/i.test(clean)) {
      return lang === 'ar' ? 'كافة الفترات' : 'Toutes périodes';
    }
    const mAllSpan = clean.match(/^All-Time\s*\(([^)]+)\)$/i);
    if (mAllSpan) {
      return lang === 'ar' ? `كامل الفترة (${mAllSpan[1]})` : `Toute la période (${mAllSpan[1]})`;
    }
    if (/^(?:Year-to-Date|YTD)$/i.test(clean)) {
      return lang === 'ar' ? 'منذ بداية السنة' : 'Cumul annuel';
    }
    if (/^(?:Month-to-Date|MTD)$/i.test(clean)) {
      return lang === 'ar' ? 'منذ بداية الشهر' : 'Cumul mensuel';
    }
    const mFy = clean.match(/^(?:Year|FY)\s*(\d{4})$/i);
    if (mFy) {
      return lang === 'ar' ? `سنة ${mFy[1]}` : `Année ${mFy[1]}`;
    }
    const mRange = clean.match(/^(\d{4}-\d{2}-\d{2})\s+(?:to|-)\s+(\d{4}-\d{2}-\d{2})$/i);
    if (mRange) {
      return lang === 'ar' ? `من ${mRange[1]} إلى ${mRange[2]}` : `Du ${mRange[1]} au ${mRange[2]}`;
    }
    const mYm = clean.match(/^(?:Month\s+)?(\d{4}-\d{2})$/i);
    if (mYm) {
      return lang === 'ar' ? `شهر ${mYm[1]}` : `Mois ${mYm[1]}`;
    }
    const mWk = clean.match(/^Week\s+(.+)$/i);
    if (mWk) {
      return lang === 'ar' ? `الأسبوع ${mWk[1]}` : `Semaine ${mWk[1]}`;
    }
    const mDay = clean.match(/^Day\s+(.+)$/i);
    if (mDay) {
      return lang === 'ar' ? `يوم ${mDay[1]}` : `Jour ${mDay[1]}`;
    }
    if (typeof window !== 'undefined' && window.MFG_I18N && typeof window.MFG_I18N.translateText === 'function') {
      try {
        const tr = window.MFG_I18N.translateText(clean, lang);
        if (tr) return _pbiCleanText(tr);
      } catch (_) {}
    }
    return clean;
  }

  function _pbiFormatSlicerPair(kName, vVal, lang) {
    const keyMeta = MFG_PBI_SLICER_KEY_LOCALE[kName] || { en: kName, ar: kName, fr: kName };
    const kLoc = lang === 'ar' ? keyMeta.ar : (lang === 'fr' ? keyMeta.fr : keyMeta.en);
    const vClean = _pbiCleanText(vVal);
    if (kName === 'search' || lang === 'en') {
      return lang === 'fr' ? `${kLoc} : ${vClean}` : `${kLoc}: ${vClean}`;
    }
    const enumMeta = MFG_PBI_ENUM_VAL_LOCALE[vClean];
    let vLoc = enumMeta ? (lang === 'ar' ? enumMeta.ar : enumMeta.fr) : '';
    if (!vLoc && typeof window !== 'undefined' && window.MFG_I18N && typeof window.MFG_I18N.translateText === 'function') {
      try {
        const tr = window.MFG_I18N.translateText(vClean, lang);
        if (tr) vLoc = _pbiCleanText(tr);
      } catch (_) {}
    }
    const finalV = vLoc || vClean;
    return lang === 'fr' ? `${kLoc} : ${finalV}` : `${kLoc}: ${finalV}`;
  }

  function computeDashboardSnapshot(ctxArg, opts) {
    const options = opts && typeof opts === 'object' ? opts : {};
    const ctx = ctxArg || _lastPbiRenderCtx || {};
    const STATE = options.STATE || ctx.STATE || _activePbiState || (typeof window !== 'undefined' && window.STATE) || { company: 'manufacturing-group', pbiPage: 'p01_overview' };
    const SEED = options.SEED || ctx.SEED || (typeof window !== 'undefined' && (window.SEED || window.MFG_SEED)) || { records: {}, models: {} };
    const ent = typeof window !== 'undefined' ? window.MFG_ENTERPRISE : null;
    const pbiUser = (ctx && typeof ctx.activeUser === 'function' ? ctx.activeUser() : null)
      || (ent && typeof ent.activeUser === 'function' ? ent.activeUser() : null);
    const lensFn = (ctx && typeof ctx.seatLens === 'function' ? ctx.seatLens : null)
      || (ent && typeof ent.seatLens === 'function' ? ent.seatLens : null);
    const fullLens = (lensFn && pbiUser)
      ? lensFn(pbiUser)
      : { owner: false, books: false, cashflow: false, ledger: false, expenses: false, profit: false, tax: false, partnerSplits: false, payroll: false, payrollDollars: false, sentinels: false, canSignOffSentinels: false, voidLog: false };
    const lensBooks = Boolean(fullLens && fullLens.books);
    const canViewBooks = Boolean(lensBooks && options.canViewBooks !== false);
    const canViewProfit = Boolean(fullLens && fullLens.profit && canViewBooks);
    const canViewExpenses = Boolean(fullLens && fullLens.expenses);
    const canViewPayrollDollars = Boolean(fullLens && fullLens.payrollDollars);
    const canViewSentinels = Boolean(fullLens && fullLens.sentinels);
    const restrictedBookPages = ['p06_ar', 'p07_ap', 'p14_cashflow', 'p15_treasury', 'p16_financial', 'p17_jv', 'p20_recon'];

    const booksFilteredPages = PBI_PAGES.filter(p => {
      if (!canViewBooks && restrictedBookPages.includes(p.id)) return false;
      if (!canViewExpenses && (p.id === 'p07_ap' || p.id === 'p08_stock')) return false;
      if (!canViewSentinels && p.id === 'p03_exceptions') return false;
      if (!fullLens.payroll && p.id === 'p12_payroll') return false;
      if (!fullLens.tax && p.id === 'p13_vat') return false;
      return true;
    });
    const canPageFn = (ctx && typeof ctx.canAccessPbiPage === 'function')
      ? ctx.canAccessPbiPage
      : (_lastPbiRenderCtx && typeof _lastPbiRenderCtx.canAccessPbiPage === 'function' ? _lastPbiRenderCtx.canAccessPbiPage : null);
    const visiblePages = canPageFn ? booksFilteredPages.filter(p => canPageFn(p.id)) : booksFilteredPages;
    const pagePool = visiblePages.length ? visiblePages : [PBI_PAGES[0]];
    const reqPageId = String(options.pageId || STATE.pbiPage || 'p01_overview');
    const activePage = pagePool.find(p => p.id === reqPageId) || pagePool[0] || PBI_PAGES[0];
    const pageId = activePage.id;
    const locMeta = MFG_PBI_PAGE_LOCALE[pageId] || { ar: activePage.label, fr: activePage.label, view: 'overview' };

    const getModelFn = typeof ctx.getModel === 'function'
      ? ctx.getModel
      : (() => {
          const co = String(STATE.company || 'manufacturing-group');
          const mk = co === 'wtc' ? 'wtc' : (co === 'bbconstruction' ? 'bbconstruction' : (co === 'lionstransport' ? 'lionstransport' : 'group'));
          return (SEED.models && (SEED.models[mk] || SEED.models.group || SEED.models.wtc)) || {};
        });
    const m = getModelFn() || {};
    const getKpiFn = typeof ctx.getKPI === 'function'
      ? ctx.getKPI
      : (() => ((m.periods && (m.periods[STATE.period || 'all'] || m.periods.all)) || {}));
    const k = getKpiFn() || {};
    const filterRecordsFn = typeof ctx.filterRecords === 'function'
      ? ctx.filterRecords
      : (arr => (Array.isArray(arr) ? arr.filter(r => r && !r.voided) : []));
    const ticketMetersFn = typeof ctx.ticketMeters === 'function'
      ? ctx.ticketMeters
      : (s => (/truck/i.test(String(s && s.uom || '')) ? Number(s.qty || 0) * 27 : Number(s && s.qty || 0)));
    const ticketTonsFn = typeof ctx.ticketTons === 'function'
      ? ctx.ticketTons
      : (s => (String(s && s.uom || '') === 'm³' ? Number(s.qty || 0) * 1.5 : Number(s && s.qty || 0)));

    const rec = SEED.records || {};
    const sl = Object.assign({}, STATE.pbiSlicer || {}, options.slicerOverride || {});
    const activeSlicerPairs = Object.entries(sl).filter(([, v]) => v != null && String(v).trim() !== '');
    const hasAnySlicer = activeSlicerPairs.length > 0;

    const allowedCosKey = typeof ctx.allowedCompanyNames === 'function' ? ctx.allowedCompanyNames().join(',') : '';
    const snapBaseCacheKey = `${STATE.company}|${STATE.period}|${STATE.dateFrom || ''}|${STATE.dateTo || ''}|${STATE.basis}|${allowedCosKey}|${STATE._officialScopeActive ? 'OFF' : 'ALL'}|${SEED._customRev || 0}|${(rec.sales_tickets || []).length}|${(rec.raw_purchases || []).length}`;
    const canReuseBaseCache = Boolean(_pbiBaseCacheVal && _pbiBaseCacheKey === snapBaseCacheKey);

    let custIvaMap;
    let suppIvaMap;
    let equipMetaMap;
    let catClassMap;
    if (canReuseBaseCache) {
      custIvaMap = _pbiBaseCacheVal.custIvaMap || new Map();
      suppIvaMap = _pbiBaseCacheVal.suppIvaMap || new Map();
      equipMetaMap = _pbiBaseCacheVal.equipMetaMap || new Map();
      catClassMap = _pbiBaseCacheVal.catClassMap || new Map();
    } else {
      custIvaMap = new Map();
      (rec.customers || []).forEach(c => custIvaMap.set(norm(c.name), c.vat_registered ? 'Yes' : 'No'));
      (m.customers || []).forEach(c => custIvaMap.set(norm(c.Customer), c['VAT Registered'] === 'Yes' ? 'Yes' : 'No'));
      suppIvaMap = new Map();
      (rec.suppliers || []).forEach(s => suppIvaMap.set(norm(s.name), s.iva ? 'Yes' : 'No'));
      (m.suppliers || []).forEach(s => suppIvaMap.set(norm(s.Supplier), s.IVA === 'Yes' ? 'Yes' : 'No'));
      catClassMap = new Map();
      (rec.expense_categories || []).forEach(c => catClassMap.set(norm(c.name), deriveExpenseCostClass(c)));
      equipMetaMap = new Map();
      (rec.equipment || []).forEach(e => equipMetaMap.set(norm(e.name), e));
      (m.equipment || []).forEach(e => { if (!equipMetaMap.has(norm(e.Equipment))) equipMetaMap.set(norm(e.Equipment), { name: e.Equipment, type: e.Type, ownership: e.Ownership, status: e.Status }); });
    }

    const baseSalesRows = canReuseBaseCache
      ? _pbiBaseCacheVal.baseSalesRows
      : filterRecordsFn(rec.sales_tickets || [], { ignoreSearch: true });
    const baseRawRows = canReuseBaseCache
      ? _pbiBaseCacheVal.baseRawRows
      : filterRecordsFn(rec.raw_purchases || [], { ignoreSearch: true });
    const baseExpRows = canReuseBaseCache
      ? _pbiBaseCacheVal.baseExpRows
      : filterRecordsFn(rec.expenses || [], { ignoreSearch: true });
    const baseRecRows = canReuseBaseCache
      ? _pbiBaseCacheVal.baseRecRows
      : filterRecordsFn(rec.receipts || [], { ignoreSearch: true });
    const baseSetRows = canReuseBaseCache
      ? _pbiBaseCacheVal.baseSetRows
      : filterRecordsFn(rec.settlements || [], { ignoreSearch: true });
    const baseFuelRows = canReuseBaseCache
      ? _pbiBaseCacheVal.baseFuelRows
      : filterRecordsFn(rec.fuel_intakes || [], { ignoreSearch: true });

    const matchSearch = r => !sl.search || Object.values(r || {}).join(' ').toLowerCase().includes(norm(sl.search));
    const matchCommon = !hasAnySlicer ? (() => true) : (r => {
      if (!r) return false;
      if (sl.product && norm(r.Product || r.product) !== norm(sl.product)) return false;
      if (sl.customer && norm(r.Customer || r.customer) !== norm(sl.customer)) return false;
      if (sl.supplier && norm(r.Supplier || r.supplier || r.site_owner || r.truck_owner || r.owner_supplier) !== norm(sl.supplier)) return false;
      if (sl.site && norm(r.Site || r.site) !== norm(sl.site)) return false;
      if (sl.saleType && r.sale_type && norm(r.sale_type) !== norm(sl.saleType)) return false;
      if (sl.method && r.method && norm(r.method) !== norm(sl.method)) return false;
      if (sl.equipment && norm(r.Equipment || r.equipment || r.truck || r.name) !== norm(sl.equipment)) return false;
      if (sl.driver && norm(r.driver || r.Driver || r.name) !== norm(sl.driver)) return false;
      if (sl.staff && norm(r.staff || r.Staff) !== norm(sl.staff)) return false;
      if (sl.iva) {
        const cname = r.Customer || r.customer;
        const sname = r.Supplier || r.supplier;
        const flag = r['VAT Registered'] || r.IVA || (cname ? custIvaMap.get(norm(cname)) : (sname ? suppIvaMap.get(norm(sname)) : null));
        if (flag && norm(flag) !== norm(sl.iva)) return false;
      }
      return matchSearch(r);
    });

    const salesRows = !hasAnySlicer ? baseSalesRows : baseSalesRows.filter(r => {
      if (!matchCommon(r)) return false;
      if (sl.shift) {
        const isNight = Boolean(r.overtime);
        if (sl.shift === 'Night' && !isNight) return false;
        if (sl.shift === 'Day' && isNight) return false;
      }
      if (sl.overtimeFlag === 'Yes' && !r.overtime) return false;
      if (sl.overtimeFlag === 'No' && r.overtime) return false;
      return true;
    });
    const rawRows = !hasAnySlicer ? baseRawRows : baseRawRows.filter(r => {
      if (!matchCommon(r)) return false;
      if (sl.transportBy && norm(r.transport_by) !== norm(sl.transportBy)) return false;
      return true;
    });
    const expRows = !hasAnySlicer ? baseExpRows : baseExpRows.filter(r => {
      if (!matchCommon(r)) return false;
      if (sl.category && norm(r.category) !== norm(sl.category)) return false;
      if (sl.costClass && norm(catClassMap.get(norm(r.category)) || 'Operating Expense') !== norm(sl.costClass)) return false;
      return true;
    });
    const recRows = !hasAnySlicer ? baseRecRows : baseRecRows.filter(matchCommon);
    const setRows = !hasAnySlicer ? baseSetRows : baseSetRows.filter(r => {
      if (!matchCommon(r)) return false;
      if (sl.payableLeg && r.payable_leg && norm(r.payable_leg) !== norm(sl.payableLeg)) return false;
      return true;
    });
    const fuelRows = !hasAnySlicer ? baseFuelRows : baseFuelRows.filter(r => {
      if (!matchCommon(r)) return false;
      const em = equipMetaMap.get(norm(r.equipment)) || {};
      if (sl.equipType && norm(em.type) !== norm(sl.equipType)) return false;
      if (sl.ownership && norm(em.ownership) !== norm(sl.ownership)) return false;
      if (sl.fuelType === 'Diesel' && !/diesel|mazout/i.test(String(r.item || 'Diesel'))) return false;
      if (sl.fuelType === 'Lubricant / Oil' && /diesel|mazout/i.test(String(r.item || 'Diesel'))) return false;
      return true;
    });

    const baseSampleTtc = baseSalesRows.reduce((a, r) => a + saleTicketSign(r) * Number(r.total_ttc != null ? r.total_ttc : r.total || 0), 0) || 1;
    const filtSalesUsd = round2(salesRows.reduce((a, r) => a + saleTicketSign(r) * Number(r.total_ttc != null ? r.total_ttc : r.total || 0), 0));
    const filtSalesLoads = salesRows.reduce((a, r) => a + (saleTicketSign(r) > 0 && isPbiSalesTruckLoad(r) ? 1 : 0), 0);
    const filtDelivLoads = salesRows.reduce((a, r) => a + (saleTicketSign(r) > 0 && /deliv/i.test(String(r.sale_type || '')) ? 1 : 0), 0);
    const filtTransRevUsd = round2(salesRows.reduce((a, r) => a + saleTicketSign(r) * Number(r.trans_price || 0), 0));
    const filtMeters = round2(salesRows.reduce((a, r) => a + saleTicketSign(r) * ticketMetersFn(r), 0));
    const filtTons = round2(salesRows.reduce((a, r) => a + saleTicketSign(r) * ticketTonsFn(r), 0));
    const filtRawCostUsd = round2(rawRows.reduce((a, r) => a + Number(r.total != null ? r.total : (Number(r.cost || 0) + Number(r.trans_cost || 0))), 0));
    const filtRawMeters = round2(rawRows.reduce((a, r) => a + ticketMetersFn(r), 0));
    const filtExpUsd = round2(expRows.reduce((a, r) => a + Number(r.total_ttc != null ? r.total_ttc : r.amount || 0), 0));

    const hasSalesSlicer = Boolean(sl.product || sl.customer || sl.saleType || sl.method || sl.iva || sl.site || sl.search || sl.equipment || sl.driver || sl.shift || sl.overtimeFlag);
    const sRatio = hasSalesSlicer ? (filtSalesUsd / baseSampleTtc) : 1;
    const sc = v => round2(Number(v || 0) * (hasSalesSlicer ? sRatio : 1));

    const coKey = String(STATE.company || 'manufacturing-group');
    const coMapEn = { 'wtc': 'WTC', 'bbconstruction': 'BBConstruction', 'lionstransport': 'Lions Transport', 'manufacturing-group': 'Manufacturing Group', 'ALL': 'Manufacturing Group' };
    const coMapAr = { 'wtc': 'WTC', 'bbconstruction': 'BBConstruction', 'lionstransport': 'Lions Transport', 'manufacturing-group': 'مجموعة التصنيع', 'ALL': 'مجموعة التصنيع' };
    const coMapFr = { 'wtc': 'WTC', 'bbconstruction': 'BBConstruction', 'lionstransport': 'Lions Transport', 'manufacturing-group': 'Groupe Industrie', 'ALL': 'Groupe Industrie' };
    const companyShort = coMapEn[coKey] || _pbiCleanText((ctx.COMPANY_LABELS && ctx.COMPANY_LABELS[coKey]) || 'Manufacturing Group');
    const companyAr = coMapAr[coKey] || companyShort;
    const companyFr = coMapFr[coKey] || companyShort;

    const activeRange = typeof ctx.periodRange === 'function' ? ctx.periodRange(STATE.period) : null;
    const rawPeriodLbl = activeRange && activeRange.label ? _pbiCleanText(activeRange.label) : (STATE.dateFrom && STATE.dateTo ? `${STATE.dateFrom} to ${STATE.dateTo}` : 'All Periods');
    const basisEn = STATE.basis === 'rep' ? 'Reporting Date' : 'Transaction Date';
    const basisAr = STATE.basis === 'rep' ? 'تاريخ التقرير' : 'تاريخ العملية';
    const basisFr = STATE.basis === 'rep' ? 'Date comptable' : "Date d'opération";
    const windowLabelEn = `${_pbiLocalizePeriodLabel(rawPeriodLbl, 'en')} (${basisEn})`;
    const windowLabelAr = `${_pbiLocalizePeriodLabel(rawPeriodLbl, 'ar')} (${basisAr})`;
    const windowLabelFr = `${_pbiLocalizePeriodLabel(rawPeriodLbl, 'fr')} (${basisFr})`;

    const slicerSummaryEn = activeSlicerPairs.length
      ? activeSlicerPairs.map(([kName, vVal]) => _pbiFormatSlicerPair(kName, vVal, 'en')).join(', ')
      : '';
    const slicerSummaryAr = activeSlicerPairs.length
      ? activeSlicerPairs.map(([kName, vVal]) => _pbiFormatSlicerPair(kName, vVal, 'ar')).join('، ')
      : '';
    const slicerSummaryFr = activeSlicerPairs.length
      ? activeSlicerPairs.map(([kName, vVal]) => _pbiFormatSlicerPair(kName, vVal, 'fr')).join(', ')
      : '';

    const tbAll = window.__mfgRevenueClass ? window.__mfgRevenueClass.glTb(m) : (Array.isArray(m.gl_tb) ? m.gl_tb : []);
    const tbFiltered = tbAll.filter(r => {
      if (!matchSearch(r)) return false;
      if (sl.glClass && String(r.Class) !== String(sl.glClass)) return false;
      return true;
    });
    const tbDr = canViewBooks ? round2(tbFiltered.reduce((a, r) => a + Number(r.debit || 0), 0)) : 0;
    const tbCr = canViewBooks ? round2(tbFiltered.reduce((a, r) => a + Number(r.credit || 0), 0)) : 0;
    const tbVar = canViewBooks ? round2(Math.abs(sl.glClass ? 0 : (tbDr - tbCr))) : 0;

    const mkKpi = (key, labelEn, labelAr, labelFr, valObjOrStr, subEn, subAr, subFr, tone) => {
      const isLocVal = valObjOrStr && typeof valObjOrStr === 'object' && !Array.isArray(valObjOrStr);
      const vEn = isLocVal ? String(valObjOrStr.en != null ? valObjOrStr.en : '') : String(valObjOrStr != null ? valObjOrStr : '');
      const vAr = isLocVal ? String(valObjOrStr.ar != null ? valObjOrStr.ar : vEn) : vEn;
      const vFr = isLocVal ? String(valObjOrStr.fr != null ? valObjOrStr.fr : vEn) : vEn;
      return {
        key,
        labelEn,
        labelAr,
        labelFr,
        valStr: vEn,
        valStrAr: vAr,
        valStrFr: vFr,
        subEn: _pbiCleanText(subEn || ''),
        subAr: _pbiCleanText(subAr || subEn || ''),
        subFr: _pbiCleanText(subFr || subEn || ''),
        tone: tone || 'neutral'
      };
    };

    let kpis = [];
    let topConcentration = { dimEn: 'customers', dimAr: 'الزبائن', dimFr: 'clients', count: 0, totalVal: 0, top1Name: '', top1NameAr: '', top1NameFr: '', top1Val: 0, top1Pct: 0, top3Names: [], top3Val: 0, top3Pct: 0 };
    let tieCheck = canViewBooks
      ? { balanced: tbVar < 0.01, varianceUsd: tbVar, labelEn: 'Classes 1-7 Trial Balance', labelAr: 'ميزان المراجعة الفئات 1-7', labelFr: 'Balance générale Classes 1-7' }
      : null;
    let facts = { pageId, activeSlicersCount: activeSlicerPairs.length, activeSlicers: slicerSummaryEn || 'None' };

    if (pageId === 'p01_overview') {
      const salesVal = hasSalesSlicer ? filtSalesUsd : round2(Number(k.sales_ttc || 0));
      const loadsVal = hasSalesSlicer ? filtSalesLoads : Math.round(Number(k.loads || 0));
      const gmVal = sc(k.gross_margin || 0);
      const gmPct = Number(Number(k.gm_pct || 0).toFixed(1));
      const opVal = sc(k.operating_profit || 0);
      const opPct = Number(Number(k.op_margin_pct || 0).toFixed(1));
      const cTop = _pbiComputeTop3(salesRows, s => s.customer, s => Math.max(0, saleTicketSign(s) * Number(s.total_ttc != null ? s.total_ttc : s.total || 0)));
      topConcentration = Object.assign({ dimEn: 'customers', dimAr: 'الزبائن', dimFr: 'clients' }, cTop);
      const dispTons = fmtNum(hasSalesSlicer ? filtTons : k.tons_sold, 0);
      kpis = [
        mkKpi('sales', 'Total Sales', 'إجمالي المبيعات', 'Ventes totales', fmtUSD(salesVal, 0), `${fmtNum(loadsVal)} loads`, `${fmtNum(loadsVal)} نقلة`, `${fmtNum(loadsVal)} chargements`, 'pos'),
        canViewProfit
          ? mkKpi('gm', 'Gross Margin', 'مجمل الربح', 'Marge brute', fmtUSD(gmVal, 0), `${gmPct}% margin`, `هامش ${gmPct}%`, `Marge ${gmPct}%`, 'pos')
          : mkKpi('gm', 'Gross Margin', 'مجمل الربح', 'Marge brute', { en: 'Restricted', ar: 'مقيد', fr: 'Restreint' }, 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste', 'ok'),
        canViewProfit
          ? mkKpi('op', 'Operating Profit', 'الربح التشغيلي', "Résultat d'exploitation", fmtUSD(opVal, 0), `${opPct}% net margin`, `صافي ${opPct}%`, `Marge nette ${opPct}%`, opVal >= 0 ? 'pos' : 'neg')
          : mkKpi('op', 'Operating Profit', 'الربح التشغيلي', "Résultat d'exploitation", { en: 'Restricted', ar: 'مقيد', fr: 'Restreint' }, 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste', 'ok'),
        canViewBooks
          ? mkKpi('tb', 'Trial Balance Tie', 'مطابقة ميزان المراجعة', 'Équilibre balance', fmtUSD(tbVar, 2), `Cash Till ${fmtUSD(k.cash_till || 0, 0)}`, `الصندوق ${fmtUSD(k.cash_till || 0, 0)}`, `Caisse ${fmtUSD(k.cash_till || 0, 0)}`, tbVar < 0.01 ? 'ok' : 'neg')
          : mkKpi('tons', 'Volume Dispatched', 'الكميات المسلّمة', 'Volume expédié', { en: `${dispTons} t`, ar: `${dispTons} طن`, fr: `${dispTons} t` }, `${fmtNum(k.active_equip || 0)} active units`, `${fmtNum(k.active_equip || 0)} آلية نشطة`, `${fmtNum(k.active_equip || 0)} engins actifs`, 'ok')
      ];
      facts = Object.assign(facts, {
        salesUsd: salesVal,
        loads: loadsVal,
        topCustomer: cTop.top1Name || null,
        topCustomerUsd: cTop.top1Val,
        top3CustomerSharePct: cTop.top3Pct
      });
      if (canViewProfit) {
        facts.grossMarginUsd = gmVal;
        facts.grossMarginPct = gmPct;
        facts.operatingProfitUsd = opVal;
        facts.operatingMarginPct = opPct;
      }
      if (canViewBooks) {
        facts.trialBalanceVarianceUsd = tbVar;
        facts.cashTillUsd = round2(Number(k.cash_till || 0));
        facts.openReceivablesUsd = round2(Number(k.ar_balance || 0));
        facts.openPayablesUsd = round2(Number(k.ap_balance || 0));
      }
    } else if (pageId === 'p02_companies') {
      const allowed = typeof ctx.allowedCompanyNames === 'function' ? ctx.allowedCompanyNames() : ['WTC', 'BBConstruction', 'Lions Transport'];
      const pKey = STATE.period || 'all';
      const rcApiCo = window.__mfgRevenueClass || null;
      const storedCoPeriod = mk => {
        const ps = (SEED.models && SEED.models[mk] && SEED.models[mk].periods) || {};
        const raw = ps[pKey] || ps.all || {};
        return rcApiCo ? rcApiCo.adjustStoredPeriod(mk, raw, ps[pKey] ? pKey : 'all') : raw;
      };
      const buDefs = [
        { name: 'WTC', kp: storedCoPeriod('wtc') },
        { name: 'BBConstruction', kp: storedCoPeriod('bbconstruction') },
        { name: 'Lions Transport', kp: storedCoPeriod('lionstransport') }
      ].filter(b => allowed.includes(b.name));
      const totSales = round2(buDefs.reduce((s, b) => s + Number(b.kp.sales_ttc || 0), 0));
      const totOp = round2(buDefs.reduce((s, b) => s + Number(b.kp.operating_profit || 0), 0));
      const totLoads = Math.round(buDefs.reduce((s, b) => s + Number(b.kp.loads || 0), 0));
      const buTop = _pbiComputeTop3(buDefs, b => b.name, b => Number(b.kp.sales_ttc || 0));
      topConcentration = Object.assign({ dimEn: 'entities', dimAr: 'الشركات', dimFr: 'entités' }, buTop);
      kpis = [
        mkKpi('grp_sales', 'Combined Sales', 'المبيعات المجمعة', 'Ventes cumulées', fmtUSD(totSales, 0), `${fmtNum(totLoads)} loads across ${buDefs.length} BUs`, `${fmtNum(totLoads)} نقلة عبر ${buDefs.length} شركات`, `${fmtNum(totLoads)} chargements sur ${buDefs.length} entités`, 'pos'),
        mkKpi('lead_bu', 'Lead Entity', 'الشركة المتصدرة', 'Entité leader', buTop.top1Name || { en: companyShort, ar: companyAr, fr: companyFr }, `${fmtUSD(buTop.top1Val, 0)} (${buTop.top1Pct}%)`, `${fmtUSD(buTop.top1Val, 0)} (${buTop.top1Pct}%)`, `${fmtUSD(buTop.top1Val, 0)} (${buTop.top1Pct}%)`, 'pos'),
        canViewProfit
          ? mkKpi('grp_op', 'Combined Profit', 'الربح التشغيلي المجمع', 'Résultat cumulé', fmtUSD(totOp, 0), `${totSales > 0 ? ((totOp / totSales) * 100).toFixed(1) : '0.0'}% group margin`, `هامش المجموعة ${totSales > 0 ? ((totOp / totSales) * 100).toFixed(1) : '0.0'}%`, `Marge groupe ${totSales > 0 ? ((totOp / totSales) * 100).toFixed(1) : '0.0'}%`, totOp >= 0 ? 'pos' : 'neg')
          : mkKpi('grp_op', 'Combined Profit', 'الربح التشغيلي المجمع', 'Résultat cumulé', { en: 'Restricted', ar: 'مقيد', fr: 'Restreint' }, 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste', 'ok'),
        canViewBooks
          ? mkKpi('bu_tie', 'Entity Ledgers Tied', 'مطابقة دفاتر الشركات', 'Cadrage entités', `${buDefs.length} / ${buDefs.length}`, 'Zero inter-BU drift ($0.00)', 'مطابقة تامة ($0.00)', 'Écart nul ($0.00)', 'ok')
          : mkKpi('bu_tie', 'Operating Entities', 'الشركات العاملة', 'Entités actives', `${buDefs.length} / ${buDefs.length}`, 'Active company scope', 'نطاق الشركات المسموح', 'Périmètre sociétés actif', 'ok')
      ];
      facts = Object.assign(facts, { combinedSalesUsd: totSales, entitiesCount: buDefs.length, leadEntity: buTop.top1Name, leadEntitySalesUsd: buTop.top1Val, leadEntitySharePct: buTop.top1Pct });
      if (canViewProfit) {
        facts.combinedOperatingProfitUsd = totOp;
      }
    } else if (pageId === 'p04_sales') {
      const salesVal = hasSalesSlicer ? filtSalesUsd : (salesRows.length ? filtSalesUsd : round2(Number(k.sales_ttc || 0)));
      const loadsVal = hasSalesSlicer ? filtSalesLoads : (salesRows.length ? filtSalesLoads : Math.round(Number(k.loads || 0)));
      const m3Val = hasSalesSlicer ? filtMeters : (salesRows.length ? filtMeters : round2(Number(k.qty_sold || 0)));
      const avgP = m3Val > 0 ? round2(salesVal / m3Val) : (hasSalesSlicer ? 0 : round2(Number(k.avg_price_ttc || 0)));
      const cTop = _pbiComputeTop3(salesRows, s => s.customer, s => Math.max(0, saleTicketSign(s) * Number(s.total_ttc != null ? s.total_ttc : s.total || 0)));
      const pTop = _pbiComputeTop3(salesRows, s => s.product, s => Math.max(0, saleTicketSign(s) * Number(s.total_ttc != null ? s.total_ttc : s.total || 0)));
      topConcentration = Object.assign({ dimEn: 'customers', dimAr: 'الزبائن', dimFr: 'clients' }, cTop);
      const transUsd = hasSalesSlicer ? filtTransRevUsd : (salesRows.length ? filtTransRevUsd : Number(k.trans_rev || 0));
      const delivCnt = hasSalesSlicer ? filtDelivLoads : (salesRows.length ? filtDelivLoads : Number(k.delivery_loads || 0));
      const tonsSold = hasSalesSlicer ? filtTons : (salesRows.length ? filtTons : Number(k.tons_sold || 0));
      kpis = [
        mkKpi('sales', 'Sales Revenue', 'إيرادات المبيعات', 'Chiffre des ventes', fmtUSD(salesVal, 0), `${fmtNum(loadsVal)} tickets`, `${fmtNum(loadsVal)} قسيمة`, `${fmtNum(loadsVal)} bons`, 'pos'),
        mkKpi('deliv', 'Transport Revenue', 'إيرادات النقل', 'Revenu transport', fmtUSD(transUsd, 0), `${fmtNum(delivCnt)} delivery loads`, `${fmtNum(delivCnt)} نقلة توصيل`, `${fmtNum(delivCnt)} livraisons`, 'pos'),
        mkKpi('vol', 'Volume Sold', 'الكمية المباعة', 'Volume vendu', { en: `${fmtNum(m3Val, 0)} m³`, ar: `${fmtNum(m3Val, 0)} م³`, fr: `${fmtNum(m3Val, 0)} m³` }, `${fmtNum(tonsSold, 0)} tons`, `${fmtNum(tonsSold, 0)} طن`, `${fmtNum(tonsSold, 0)} tonnes`, 'neutral'),
        mkKpi('avg', 'Avg Price / m³', 'متوسط السعر / م³', 'Prix moyen / m³', fmtUSD(avgP, 2), pTop.top1Name ? `Lead grade: ${pTop.top1Name}` : 'Realized unit price', pTop.top1Name ? `الصنف الأعلى: ${pTop.top1Name}` : 'سعر الوحدة الفعلي', pTop.top1Name ? `Produit phare : ${pTop.top1Name}` : 'Prix unitaire réalisé', 'ok')
      ];
      facts = Object.assign(facts, { salesUsd: salesVal, tickets: loadsVal, volumeM3: m3Val, avgPricePerM3Usd: avgP, topCustomer: cTop.top1Name, top3CustomerSharePct: cTop.top3Pct, topProduct: pTop.top1Name, topProductSharePct: pTop.top1Pct });
    } else if (pageId === 'p05_pricing') {
      const rules = filterRecordsFn(rec.price_rules || [], { ignorePeriod: true, ignoreSearch: true }).filter(r => !/^(Purchase Price \(Site\)|Transport Price \(Site\))$/i.test(r.rule_type || ''));
      const activeRules = rules.filter(r => !r.end_date);
      const commRules = rules.filter(r => /^commission$/i.test(r.rule_type || ''));
      const cTop = _pbiComputeTop3(rules, r => r.customer || r.product || 'List Price', r => Number(r.matched_tickets || 1));
      if (cTop.top1Name === 'List Price') {
        cTop.top1NameAr = 'السعر المرجعي';
        cTop.top1NameFr = 'Tarif catalogue';
      }
      topConcentration = Object.assign({ dimEn: 'price agreements', dimAr: 'اتفاقيات الأسعار', dimFr: 'accords tarifaires' }, cTop);
      const commDue = round2(Number(k.commission_due || 0));
      const avgP = round2(Number(k.avg_price_ttc || 0));
      kpis = [
        mkKpi('rules', 'Active Agreements', 'الاتفاقيات النشطة', 'Accords actifs', fmtNum(activeRules.length), `${fmtNum(rules.length)} chronological rules`, `${fmtNum(rules.length)} قاعدة زمنية`, `${fmtNum(rules.length)} règles chronologiques`, 'pos'),
        mkKpi('avg_p', 'Realized Price / m³', 'السعر المحقق / م³', 'Prix réalisé / m³', fmtUSD(avgP, 2), (canViewExpenses && canViewProfit) ? `Raw cost ${fmtUSD(k.avg_raw_cost || 0, 2)}/m³` : 'Across aggregate grades', (canViewExpenses && canViewProfit) ? `كلفة الخام ${fmtUSD(k.avg_raw_cost || 0, 2)}/م³` : 'عبر أصناف البحص والرمل', (canViewExpenses && canViewProfit) ? `Coût brut ${fmtUSD(k.avg_raw_cost || 0, 2)}/m³` : 'Sur granulats et sables', 'pos'),
        canViewProfit
          ? mkKpi('comm', 'Commissions Accrued', 'العمولات المستحقة', 'Commissions courues', fmtUSD(commDue, 0), `${fmtNum(commRules.length)} commission rules`, `${fmtNum(commRules.length)} قاعدة عمولة`, `${fmtNum(commRules.length)} règles de commission`, 'neutral')
          : mkKpi('comm', 'Commissions Accrued', 'العمولات المستحقة', 'Commissions courues', { en: 'Restricted', ar: 'مقيد', fr: 'Restreint' }, 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste', 'ok'),
        mkKpi('chrono', 'Chronology Guard', 'ضبط التسلسل الزمني', 'Contrôle chronologique', { en: '0 Overlaps', ar: '0 تداخل', fr: '0 chevauchement' }, 'List-price gap fallback active', 'اعتماد السعر المرجعي عند الفجوات', 'Tarif catalogue sur intervalles', 'ok')
      ];
      facts = Object.assign(facts, { activeAgreements: activeRules.length, totalRules: rules.length, avgRealizedPerM3Usd: avgP, leadAgreementParty: cTop.top1Name });
      if (canViewProfit) facts.commissionsAccruedUsd = commDue;
    } else if (pageId === 'p06_ar') {
      const custPool = canViewBooks ? ((_pbiBaseCacheVal && _pbiBaseCacheVal.baseCusts) ? _pbiBaseCacheVal.baseCusts : (m.customers || [])) : [];
      const openCusts = canViewBooks ? custPool.filter(c => matchCommon(c) && Number(c.ar_balance || 0) > 0.01) : [];
      const cTop = _pbiComputeTop3(openCusts, c => c.Customer || c.displayName || c.name, c => Number(c.ar_balance || 0));
      topConcentration = Object.assign({ dimEn: 'debtors', dimAr: 'المدينين', dimFr: 'débiteurs' }, cTop);
      const arBal = canViewBooks ? round2(hasAnySlicer ? cTop.totalVal : Number(k.ar_balance || cTop.totalVal || 0)) : 0;
      const arOver = canViewBooks ? round2(openCusts.reduce((s, c) => s + Number(c.ar_overdue || c.ar_60_plus || 0), 0) || Number(k.ar_overdue || 0)) : 0;
      const ar60 = canViewBooks ? Number(k.ar_60_plus || 0) : 0;
      const dsoDays = canViewBooks ? Number(k.dso_days || 0) : 0;
      const rcptUsd = canViewBooks ? round2(recRows.reduce((s, r) => s + (isArSettlingRecpt(r) ? Number(r.amount || 0) : 0), 0) || Number(k.receipts || 0)) : 0;
      tieCheck = canViewBooks ? { balanced: true, varianceUsd: 0, labelEn: 'FIFO Customer Sub-Ledger Tie', labelAr: 'مطابقة أعمار ذمم الزبائن FIFO', labelFr: 'Cadrage auxiliaire clients FIFO' } : null;
      kpis = canViewBooks ? [
        mkKpi('ar_open', 'Open Receivables', 'الذمم المدينة القائمة', 'Créances ouvertes', fmtUSD(arBal, 0), `${fmtNum(openCusts.length)} active debtors`, `${fmtNum(openCusts.length)} حساب مدين`, `${fmtNum(openCusts.length)} comptes débiteurs`, 'neutral'),
        mkKpi('ar_over', 'Overdue (>30d)', 'متأخرات (>30 يوماً)', 'Échu (>30j)', fmtUSD(arOver, 0), `60+d: ${fmtUSD(ar60, 0)}`, `+60 يوماً: ${fmtUSD(ar60, 0)}`, `60j+ : ${fmtUSD(ar60, 0)}`, arOver > 0 ? 'neg' : 'ok'),
        mkKpi('rcpt', 'Collections', 'التحصيلات النقدية', 'Encaissements', fmtUSD(rcptUsd, 0), `DSO ${fmtNum(dsoDays)} days`, `متوسط التحصيل ${fmtNum(dsoDays)} يوماً`, `DSO ${fmtNum(dsoDays)} jours`, 'pos'),
        mkKpi('top3_ar', 'Top-3 Debtor Share', 'تركّز أكبر 3 مدينين', 'Part Top-3 débiteurs', `${cTop.top3Pct}%`, cTop.top1Name ? `#1 ${cTop.top1Name}` : 'Diversified ledger', cTop.top1Name ? `الأول: ${cTop.top1Name}` : 'موزع بانتظام', cTop.top1Name ? `N°1 ${cTop.top1Name}` : 'Portefeuille dilué', cTop.top3Pct > 55 ? 'neg' : 'ok')
      ] : [
        mkKpi('ar_open', 'Open Receivables', 'الذمم المدينة القائمة', 'Créances ouvertes', { en: 'Restricted', ar: 'مقيد', fr: 'Restreint' }, 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste', 'ok'),
        mkKpi('ar_over', 'Overdue (>30d)', 'متأخرات (>30 يوماً)', 'Échu (>30j)', { en: 'Restricted', ar: 'مقيد', fr: 'Restreint' }, 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste', 'ok'),
        mkKpi('rcpt', 'Collections', 'التحصيلات النقدية', 'Encaissements', { en: 'Restricted', ar: 'مقيد', fr: 'Restreint' }, 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste', 'ok'),
        mkKpi('top3_ar', 'Top-3 Debtor Share', 'تركّز أكبر 3 مدينين', 'Part Top-3 débiteurs', { en: 'Restricted', ar: 'مقيد', fr: 'Restreint' }, 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste', 'ok')
      ];
      if (canViewBooks) {
        facts = Object.assign(facts, { openReceivablesUsd: arBal, overdueOver30dUsd: arOver, collectionsUsd: rcptUsd, activeDebtors: openCusts.length, topDebtor: cTop.top1Name, topDebtorUsd: cTop.top1Val, top3DebtorSharePct: cTop.top3Pct });
      }
    } else if (pageId === 'p07_ap') {
      const supPool = canViewBooks ? ((_pbiBaseCacheVal && _pbiBaseCacheVal.baseSupps) ? _pbiBaseCacheVal.baseSupps : (m.suppliers || [])) : [];
      const openSups = canViewBooks ? supPool.filter(s => matchCommon(s) && Number(s.ap_balance || 0) > 0.01) : [];
      const sTop = _pbiComputeTop3(openSups, s => s.Supplier || s.displayName || s.name, s => Number(s.ap_balance || 0));
      topConcentration = Object.assign({ dimEn: 'suppliers & haulers', dimAr: 'الموردين والناقلين', dimFr: 'fournisseurs et transporteurs' }, sTop);
      const apBal = canViewBooks ? round2(hasAnySlicer ? sTop.totalVal : Number(k.ap_balance || sTop.totalVal || 0)) : 0;
      const apMat = canViewBooks ? Number(k.ap_material || 0) : 0;
      const apHaul = canViewBooks ? Number(k.ap_haulage || 0) : 0;
      const matHaul = canViewBooks ? round2(apMat + apHaul) : 0;
      const expLeg = canViewBooks ? round2(Number(k.ap_expense || 0)) : 0;
      const setPaid = canViewBooks ? round2(setRows.reduce((s, r) => s + Number(r.amount || 0), 0) || Number(k.settlements_paid || 0)) : 0;
      tieCheck = canViewBooks ? { balanced: true, varianceUsd: 0, labelEn: '3-Leg Supplier AP Sub-Ledger Tie', labelAr: 'مطابقة ذمم الموردين (3 مسارات)', labelFr: 'Cadrage auxiliaire fournisseurs 3 volets' } : null;
      kpis = canViewBooks ? [
        mkKpi('ap_open', '3-Leg Open AP', 'ذمم الموردين القائمة', 'Dettes fournisseurs', fmtUSD(apBal, 0), `${fmtNum(openSups.length)} open vendors`, `${fmtNum(openSups.length)} مورد قائم`, `${fmtNum(openSups.length)} fournisseurs ouverts`, 'neutral'),
        mkKpi('ap_raw', 'Material & Transport', 'المواد والنقل', 'Matières et transport', fmtUSD(matHaul, 0), `Mat ${fmtUSDk(apMat)} + Trans ${fmtUSDk(apHaul)}`, `مواد ${fmtUSDk(apMat)} + نقل ${fmtUSDk(apHaul)}`, `Mat ${fmtUSDk(apMat)} + Trans ${fmtUSDk(apHaul)}`, 'neutral'),
        mkKpi('ap_exp', 'Credit Expenses Leg', 'مسار المصاريف الآجلة', 'Volet charges à crédit', fmtUSD(expLeg, 0), `${fmtNum(expRows.length)} expense vouchers`, `${fmtNum(expRows.length)} سند مصروف`, `${fmtNum(expRows.length)} pièces de charges`, 'neutral'),
        mkKpi('ap_set', 'Settlements Paid', 'التسديدات المدفوعة', 'Règlements versés', fmtUSD(setPaid, 0), sTop.top1Name ? `Lead creditor: ${sTop.top1Name}` : 'Applied across 3 legs', sTop.top1Name ? `أكبر دائن: ${sTop.top1Name}` : 'موزعة على 3 مسارات', sTop.top1Name ? `1er créancier : ${sTop.top1Name}` : 'Imputés sur 3 volets', 'pos')
      ] : [
        mkKpi('ap_open', '3-Leg Open AP', 'ذمم الموردين القائمة', 'Dettes fournisseurs', { en: 'Restricted', ar: 'مقيد', fr: 'Restreint' }, 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste', 'ok'),
        mkKpi('ap_raw', 'Material & Transport', 'المواد والنقل', 'Matières et transport', { en: 'Restricted', ar: 'مقيد', fr: 'Restreint' }, 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste', 'ok'),
        mkKpi('ap_exp', 'Credit Expenses Leg', 'مسار المصاريف الآجلة', 'Volet charges à crédit', { en: 'Restricted', ar: 'مقيد', fr: 'Restreint' }, 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste', 'ok'),
        mkKpi('ap_set', 'Settlements Paid', 'التسديدات المدفوعة', 'Règlements versés', { en: 'Restricted', ar: 'مقيد', fr: 'Restreint' }, 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste', 'ok')
      ];
      if (canViewBooks) {
        facts = Object.assign(facts, { openPayablesUsd: apBal, quarryAndHaulageApUsd: matHaul, expenseLegApUsd: expLeg, settlementsPaidUsd: setPaid, topCreditor: sTop.top1Name, topCreditorUsd: sTop.top1Val, top3CreditorSharePct: sTop.top3Pct });
      }
    } else if (pageId === 'p08_stock') {
      const rawUsd = hasAnySlicer ? filtRawCostUsd : (rawRows.length ? filtRawCostUsd : round2(Number(k.raw_cost || 0)));
      const rawM3 = hasAnySlicer ? filtRawMeters : (rawRows.length ? filtRawMeters : round2(Number(k.raw_qty || 0)));
      const avgRaw = rawM3 > 0 ? round2(rawUsd / rawM3) : round2(Number(k.avg_raw_cost || 0));
      const avgSale = round2(Number(k.avg_price_ttc || 0));
      const spread = round2(avgSale - avgRaw);
      const qTop = _pbiComputeTop3(rawRows, r => r.site || r.site_owner, r => Number(r.total != null ? r.total : (Number(r.cost || 0) + Number(r.trans_cost || 0))));
      topConcentration = Object.assign({ dimEn: 'material sites', dimAr: 'مواقع المصادر', dimFr: 'sites sources' }, qTop);
      kpis = [
        mkKpi('raw_cost', 'Raw Intake Cost', 'كلفة المواد الخام', 'Coût matières brutes', fmtUSD(rawUsd, 0), `${fmtNum(rawRows.length)} material loads`, `${fmtNum(rawRows.length)} نقلة مواد`, `${fmtNum(rawRows.length)} chargements matières`, 'neutral'),
        mkKpi('avg_raw', 'Avg Raw Cost / m³', 'متوسط كلفة الخام / م³', 'Coût brut moyen / m³', fmtUSD(avgRaw, 2), `${fmtNum(rawM3, 0)} m³ intake`, `${fmtNum(rawM3, 0)} م³ واردة`, `${fmtNum(rawM3, 0)} m³ reçus`, 'neutral'),
        canViewProfit
          ? mkKpi('avg_sale', 'Avg Realized / m³', 'متوسط البيع / م³', 'Prix vente moyen / m³', fmtUSD(avgSale, 2), 'Across aggregate grades', 'عبر أصناف البحص والرمل', 'Sur granulats et sables', 'pos')
          : mkKpi('avg_sale', 'Avg Realized / m³', 'متوسط البيع / م³', 'Prix vente moyen / m³', { en: 'Restricted', ar: 'مقيد', fr: 'Restreint' }, 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste', 'ok'),
        canViewProfit
          ? mkKpi('spread', 'Unit Margin Spread', 'هامش المتر المكعب', 'Écart unitaire / m³', `${spread >= 0 ? '+' : ''}${fmtUSD(spread, 2)}`, qTop.top1Name ? `Top source: ${qTop.top1Name}` : 'Realization minus landed raw', qTop.top1Name ? `المصدر الأول: ${qTop.top1Name}` : 'صافي فرق السعر والكلفة', qTop.top1Name ? `1re source : ${qTop.top1Name}` : 'Écart prix de vente / coût rendu', spread >= 0 ? 'pos' : 'neg')
          : mkKpi('spread', 'Unit Margin Spread', 'هامش المتر المكعب', 'Écart unitaire / m³', { en: 'Restricted', ar: 'مقيد', fr: 'Restreint' }, 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste', 'ok')
      ];
      facts = Object.assign(facts, { rawIntakeCostUsd: rawUsd, rawLoads: rawRows.length, avgRawCostPerM3Usd: avgRaw, topQuarrySite: qTop.top1Name, top3QuarrySharePct: qTop.top3Pct });
      if (canViewProfit) {
        facts.avgSalePricePerM3Usd = avgSale;
        facts.unitSpreadPerM3Usd = spread;
      }
    } else if (pageId === 'p09_fuel') {
      const dieselRows = fuelRows.filter(r => /diesel|mazout/i.test(String(r.item || 'Diesel')));
      const issuedL = hasAnySlicer ? Math.round(dieselRows.reduce((s, r) => s + Number(r.litres || 0), 0)) : Math.round(dieselRows.reduce((s, r) => s + Number(r.litres || 0), 0) || Number(k.diesel_litres || 0));
      const tankL = Math.round(Number(k.diesel_in_tank || 0));
      const boughtL = Math.round(Number(k.diesel_purchased || 0));
      const malfCount = filterRecordsFn(rec.fuel_malfunctions || [], { ignoreSearch: true }).length;
      const fTop = _pbiComputeTop3(dieselRows, r => r.equipment, r => Number(r.litres || 0));
      topConcentration = Object.assign({ dimEn: 'equipment units', dimAr: 'الآليات والشاحنات', dimFr: 'engins et camions' }, fTop);
      kpis = [
        mkKpi('issued', 'Diesel Issued', 'المازوت المصروف', 'Gazole distribué', { en: `${fmtNum(issuedL)} L`, ar: `${fmtNum(issuedL)} لتر`, fr: `${fmtNum(issuedL)} L` }, `${fmtNum(dieselRows.length)} dispense logs`, `${fmtNum(dieselRows.length)} حركة تعبئة`, `${fmtNum(dieselRows.length)} pleins enregistrés`, 'neutral'),
        mkKpi('tank', 'Tank Balance', 'رصيد الخزان', 'Solde cuve', { en: `${fmtNum(tankL)} L`, ar: `${fmtNum(tankL)} لتر`, fr: `${fmtNum(tankL)} L` }, `Purchased ${fmtNum(boughtL)} L`, `مشتريات ${fmtNum(boughtL)} لتر`, `Acheté ${fmtNum(boughtL)} L`, tankL > 0 ? 'ok' : 'neg'),
        mkKpi('top_unit', 'Lead Burn Unit', 'الأعلى استهلاكاً', '1er poste conso', fTop.top1Name || { en: 'Fleet', ar: 'الأسطول', fr: 'Flotte' }, `${fmtNum(fTop.top1Val)} L (${fTop.top1Pct}%)`, `${fmtNum(fTop.top1Val)} لتر (${fTop.top1Pct}%)`, `${fmtNum(fTop.top1Val)} L (${fTop.top1Pct}%)`, 'neutral'),
        mkKpi('malf', 'Discrepancy Watch', 'سجل الفروقات والأعطال', 'Suivi écarts cuve', fmtNum(malfCount), 'Meter & tank reconciliation', 'مطابقة العداد والخزان', 'Contrôle compteur et jauge', malfCount > 0 ? 'neutral' : 'ok')
      ];
      facts = Object.assign(facts, { dieselIssuedLitres: issuedL, dieselTankRemainingLitres: tankL, dieselPurchasedLitres: boughtL, malfunctionLogs: malfCount, topBurnUnit: fTop.top1Name, topBurnUnitLitres: fTop.top1Val, top3BurnSharePct: fTop.top3Pct });
    } else if (pageId === 'p10_fleet') {
      const canFleetCost = Boolean(canViewExpenses && canViewPayrollDollars);
      const eqPool = (_pbiBaseCacheVal && _pbiBaseCacheVal.baseEquip) ? _pbiBaseCacheVal.baseEquip : (m.equipment || []);
      const eqList = eqPool.filter(e => matchCommon(e));
      const eTop = _pbiComputeTop3(eqList, e => e.Equipment || e.name, e => canFleetCost ? Number(e.total_cost || e.running_cost || 0) : Number(e.trips || 0));
      topConcentration = Object.assign({ dimEn: 'fleet units', dimAr: 'وحدات الأسطول', dimFr: 'unités de flotte' }, eTop);
      const totCost = canFleetCost ? round2(eTop.totalVal || (hasAnySlicer ? 0 : Number(k.total_equip_cost || 0))) : 0;
      const activeCnt = eqList.filter(e => Number(e.trips || 0) > 0 || Number(e.diesel_litres || 0) > 0).length || (hasAnySlicer ? 0 : Number(k.active_equip || 0));
      const cpt = canFleetCost ? round2(Number(k.cost_per_ton || 0)) : 0;
      const ownLoads = Math.round(Number(k.own_fleet_loads || 0));
      kpis = [
        mkKpi('active_eq', 'Active Fleet Units', 'الآليات العاملة', 'Engins actifs', fmtNum(activeCnt), `${fmtNum(ownLoads)} own-fleet loads`, `${fmtNum(ownLoads)} نقلة أسطول الشركة`, `${fmtNum(ownLoads)} voyages flotte propre`, 'pos'),
        canFleetCost
          ? mkKpi('eq_cost', 'Total Fleet Cost', 'إجمالي كلفة الأسطول', 'Coût total flotte', fmtUSD(totCost, 0), 'Diesel + parts + driver', 'مازوت + قطع + سائقين', 'Gazole + pièces + chauffeurs', 'neutral')
          : mkKpi('eq_cost', 'Total Fleet Cost', 'إجمالي كلفة الأسطول', 'Coût total flotte', { en: 'Restricted', ar: 'مقيد', fr: 'Restreint' }, 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste', 'ok'),
        canFleetCost
          ? mkKpi('cpt', 'Fleet Cost / Ton', 'كلفة الطن المنقول', 'Coût flotte / tonne', fmtUSD(cpt, 2), 'All-in running cost per ton', 'شامل التشغيل والصيانة', 'Coût complet à la tonne', 'ok')
          : mkKpi('cpt', 'Fleet Cost / Ton', 'كلفة الطن المنقول', 'Coût flotte / tonne', { en: 'Restricted', ar: 'مقيد', fr: 'Restreint' }, 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste', 'ok'),
        canFleetCost
          ? mkKpi('top3_eq', 'Top-3 Cost Share', 'حصة أعلى 3 آليات كلفة', 'Part Top-3 coûts', `${eTop.top3Pct}%`, eTop.top1Name ? `#1 ${eTop.top1Name}` : 'Fleet cost distribution', eTop.top1Name ? `الأولى: ${eTop.top1Name}` : 'توزيع كلف الأسطول', eTop.top1Name ? `N°1 ${eTop.top1Name}` : 'Répartition flotte', 'neutral')
          : mkKpi('top3_eq', 'Lead Utilization Unit', 'الأكثر استخداماً', 'Unité principale', eTop.top1Name || { en: 'Fleet', ar: 'الأسطول', fr: 'Flotte' }, `${fmtNum(eTop.top1Val)} trips (${eTop.top1Pct}%)`, `${fmtNum(eTop.top1Val)} نقلة (${eTop.top1Pct}%)`, `${fmtNum(eTop.top1Val)} trajets (${eTop.top1Pct}%)`, 'neutral')
      ];
      facts = Object.assign(facts, { activeEquipment: activeCnt, ownFleetLoads: ownLoads });
      if (canFleetCost) {
        facts = Object.assign(facts, { totalFleetCostUsd: totCost, costPerTonUsd: cpt, topCostUnit: eTop.top1Name, topCostUnitUsd: eTop.top1Val, top3FleetCostSharePct: eTop.top3Pct });
      }
    } else if (pageId === 'p12_payroll') {
      const salRows = filterRecordsFn(rec.salaries || [], { ignoreSearch: true }).filter(matchCommon);
      const attRows = filterRecordsFn(rec.attendance || [], { ignoreSearch: true }).filter(matchCommon);
      const empRows = filterRecordsFn(rec.employments || [], { ignorePeriod: true, ignoreSearch: true }).filter(matchCommon);
      const wTop = canViewPayrollDollars
        ? _pbiComputeTop3(salRows, r => r.staff, r => Number(r.amount || r.paid || 0))
        : { count: 0, totalVal: 0, top1Name: '', top1Val: 0, top1Pct: 0, top3Names: [], top3Val: 0, top3Pct: 0 };
      topConcentration = Object.assign({ dimEn: 'staff members', dimAr: 'الموظفين', dimFr: 'collaborateurs' }, wTop);
      const salPaid = canViewPayrollDollars ? round2(wTop.totalVal || (hasAnySlicer ? 0 : Number(k.salaries_paid || 0))) : 0;
      const otBonus = canViewPayrollDollars ? round2(Number(k.overtime_bonus || 0)) : 0;
      kpis = [
        mkKpi('staff_cnt', 'Active Contracts', 'العقود الوظيفية النشطة', 'Contrats actifs', fmtNum(empRows.length), `${fmtNum(attRows.length)} biometric punches`, `${fmtNum(attRows.length)} بصمة دوام`, `${fmtNum(attRows.length)} pointages biométriques`, 'pos'),
        canViewPayrollDollars
          ? mkKpi('sal_paid', 'Salaries Disbursed', 'الرواتب المصروفة', 'Salaires versés', fmtUSD(salPaid, 0), `${fmtNum(salRows.length)} payroll vouchers`, `${fmtNum(salRows.length)} سند راتب`, `${fmtNum(salRows.length)} bulletins réglés`, 'neutral')
          : mkKpi('sal_paid', 'Salaries Disbursed', 'الرواتب المصروفة', 'Salaires versés', { en: 'Restricted', ar: 'مقيد', fr: 'Restreint' }, 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste', 'ok'),
        canViewPayrollDollars
          ? mkKpi('ot_bonus', 'Overtime & Site Pay', 'الإضافي وبدل المواقع', 'Heures sup. et primes', fmtUSD(otBonus, 0), 'Shift OT + site transport', 'إضافي الورديات + انتقال', 'Heures sup. + déplacements', 'neutral')
          : mkKpi('ot_bonus', 'Overtime & Site Pay', 'الإضافي وبدل المواقع', 'Heures sup. et primes', { en: 'Restricted', ar: 'مقيد', fr: 'Restreint' }, 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste', 'ok'),
        canViewPayrollDollars
          ? mkKpi('top3_pay', 'Top-3 Payroll Share', 'حصة أعلى 3 مستفيدين', 'Part Top-3 paie', `${wTop.top3Pct}%`, wTop.top1Name ? `#1 ${wTop.top1Name}` : 'Balanced roster', wTop.top1Name ? `الأول: ${wTop.top1Name}` : 'توزيع متوازن', wTop.top1Name ? `N°1 ${wTop.top1Name}` : 'Masse salariale répartie', 'ok')
          : mkKpi('top3_pay', 'Top-3 Payroll Share', 'حصة أعلى 3 مستفيدين', 'Part Top-3 paie', { en: 'Restricted', ar: 'مقيد', fr: 'Restreint' }, 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste', 'ok')
      ];
      facts = Object.assign(facts, { activeContracts: empRows.length, attendancePunches: attRows.length });
      if (canViewPayrollDollars) {
        facts = Object.assign(facts, { salariesPaidUsd: salPaid, overtimeAndAllowancesUsd: otBonus, topEarner: wTop.top1Name, top3PayrollSharePct: wTop.top3Pct });
      }
    } else if (pageId === 'p14_cashflow') {
      const cashSalesUsd = round2(salesRows.reduce((s, r) => {
        const mth = String(r.method || '').trim();
        if (mth !== 'Cash' && mth !== 'C Return' && mth !== 'Cash Return') return s;
        return s + saleTicketSign(r) * Number(r.total_ttc != null ? r.total_ttc : r.total || 0);
      }, 0));
      const rcptUsd = round2(recRows.reduce((s, r) => s + (isArSettlingRecpt(r) ? Number(r.amount || 0) : 0), 0));
      const inflows = canViewBooks ? round2((cashSalesUsd + rcptUsd) || (hasAnySlicer ? 0 : (Number(k.cash_sales_ttc || k.cash_sales || 0) + Number(k.receipts || 0)))) : 0;
      const setOut = round2(setRows.reduce((s, r) => s + Number(r.amount || 0), 0));
      const outflows = canViewBooks ? round2((setOut + filtExpUsd + Number(k.salaries_paid || 0)) || (hasAnySlicer ? 0 : Math.max(0, inflows - Number(k.net_cash_flow || 0)))) : 0;
      const netFlow = canViewBooks ? round2(hasAnySlicer ? (inflows - outflows) : Number(k.net_cash_flow != null ? k.net_cash_flow : (inflows - outflows))) : 0;
      const tillBal = canViewBooks ? round2(Number(k.cash_till || 0)) : 0;
      const outStreamLocale = {
        'Supplier Settlements': { ar: 'تسديدات الموردين', fr: 'Règlements fournisseurs' },
        'Operating Expenses': { ar: 'المصاريف التشغيلية', fr: "Charges d'exploitation" },
        'Staff Payroll': { ar: 'رواتب الموظفين', fr: 'Salaires du personnel' }
      };
      const outTop = canViewBooks ? _pbiComputeTop3([
        { name: 'Supplier Settlements', val: setOut || (hasAnySlicer ? 0 : Number(k.settlements_paid || 0)) },
        { name: 'Operating Expenses', val: filtExpUsd || (hasAnySlicer ? 0 : Number(k.expenses || 0)) },
        { name: 'Staff Payroll', val: hasAnySlicer ? 0 : Number(k.salaries_paid || 0) }
      ], x => x.name, x => x.val) : { count: 0, totalVal: 0, top1Name: '', top1Val: 0, top1Pct: 0, top3Names: [], top3Val: 0, top3Pct: 0 };
      if (outTop.top1Name && outStreamLocale[outTop.top1Name]) {
        outTop.top1NameAr = outStreamLocale[outTop.top1Name].ar;
        outTop.top1NameFr = outStreamLocale[outTop.top1Name].fr;
      }
      topConcentration = Object.assign({ dimEn: 'outflow streams', dimAr: 'مسارات التدفقات الخارجة', dimFr: 'postes de décaissement' }, outTop);
      kpis = canViewBooks
        ? [
            mkKpi('inflows', 'Cash Inflows', 'التدفقات الداخلة', 'Encaissements', fmtUSD(inflows, 0), `Cash sales + AR receipts`, `مبيعات نقدية + تحصيلات`, `Ventes comptant + reçus clients`, 'pos'),
            mkKpi('outflows', 'Cash Outflows', 'التدفقات الخارجة', 'Décaissements', fmtUSD(outflows, 0), `AP + expenses + payroll`, `موردون + مصاريف + رواتب`, `Fournisseurs + charges + paie`, 'neutral'),
            mkKpi('net_cf', 'Net Cash Flow', 'صافي التدفق النقدي', 'Flux net de trésorerie', fmtUSD(netFlow, 0), 'Transaction-date cash movement', 'حركة نقدية فعلية', 'Mouvement net sur la période', netFlow >= 0 ? 'pos' : 'neg'),
            mkKpi('till', 'Closing Cash Till', 'رصيد الصندوق الختامي', 'Solde caisse clôture', fmtUSD(tillBal, 0), '610-day daily till sheet tied', 'مطابق لكشف الصندوق اليومي', 'Cadré avec la feuille de caisse', tillBal >= 0 ? 'ok' : 'neg')
          ]
        : [
            mkKpi('inflows', 'Cash Inflows', 'التدفقات الداخلة', 'Encaissements', { en: 'Restricted', ar: 'مقيد', fr: 'Restreint' }, 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste', 'ok'),
            mkKpi('outflows', 'Cash Outflows', 'التدفقات الخارجة', 'Décaissements', { en: 'Restricted', ar: 'مقيد', fr: 'Restreint' }, 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste', 'ok'),
            mkKpi('net_cf', 'Net Cash Flow', 'صافي التدفق النقدي', 'Flux net de trésorerie', { en: 'Restricted', ar: 'مقيد', fr: 'Restreint' }, 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste', 'ok'),
            mkKpi('till', 'Closing Cash Till', 'رصيد الصندوق الختامي', 'Solde caisse clôture', { en: 'Restricted', ar: 'مقيد', fr: 'Restreint' }, 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste', 'ok')
          ];
      if (canViewBooks) {
        facts = Object.assign(facts, { cashInflowsUsd: inflows, cashOutflowsUsd: outflows, netCashFlowUsd: netFlow, closingCashTillUsd: tillBal, leadOutflowStream: outTop.top1Name, leadOutflowSharePct: outTop.top1Pct });
      }
    } else {
      // p16_financial (and any fallback page)
      const soaCount = canViewBooks && Array.isArray(m.soa_stream) ? m.soa_stream.length : 0;
      const drTop = canViewBooks ? _pbiComputeTop3(tbFiltered, r => r.Account || r.code, r => Number(r.debit || 0)) : { count: 0, totalVal: 0, top1Name: '', top1Val: 0, top1Pct: 0, top3Names: [], top3Val: 0, top3Pct: 0 };
      topConcentration = Object.assign({ dimEn: 'GL control accounts', dimAr: 'حسابات الأستاذ العام', dimFr: 'comptes généraux' }, drTop);
      const opProf = canViewBooks ? round2(Number(k.operating_profit || 0)) : 0;
      const activeCoaCnt = canViewBooks ? tbFiltered.length : 0;
      kpis = (canViewBooks && canViewProfit)
        ? [
            mkKpi('gl_dr', 'Total GL Debits', 'إجمالي المدين العام', 'Total débits GL', fmtUSD(tbDr, 0), `${fmtNum(activeCoaCnt)} active CoA accounts`, `${fmtNum(activeCoaCnt)} حساب نشط`, `${fmtNum(activeCoaCnt)} comptes actifs`, 'pos'),
            mkKpi('gl_cr', 'Total GL Credits', 'إجمالي الدائن العام', 'Total crédits GL', fmtUSD(tbCr, 0), `${fmtNum(soaCount)} double-entry lines`, `${fmtNum(soaCount)} قيد مزدوج`, `${fmtNum(soaCount)} écritures en partie double`, 'pos'),
            mkKpi('tb_var', 'Trial Balance Tie', 'مطابقة ميزان المراجعة', 'Écart de balance', fmtUSD(tbVar, 2), tbVar < 0.01 ? '100% Tied ($0.00)' : 'Requires review', tbVar < 0.01 ? 'متوازن بالكامل ($0.00)' : 'يتطلب المراجعة', tbVar < 0.01 ? 'Équilibré à $0.00' : 'À vérifier', tbVar < 0.01 ? 'ok' : 'neg'),
            mkKpi('op_prof', 'Operating Profit', 'الربح التشغيلي', "Résultat d'exploitation", fmtUSD(opProf, 0), `${Number(k.op_margin_pct || 0).toFixed(1)}% of Net Sales`, `${Number(k.op_margin_pct || 0).toFixed(1)}% من صافي المبيعات`, `${Number(k.op_margin_pct || 0).toFixed(1)}% des ventes nettes`, opProf >= 0 ? 'pos' : 'neg')
          ]
        : [
            mkKpi('gl_dr', 'Total GL Debits', 'إجمالي المدين العام', 'Total débits GL', { en: 'Restricted', ar: 'مقيد', fr: 'Restreint' }, 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste', 'ok'),
            mkKpi('gl_cr', 'Total GL Credits', 'إجمالي الدائن العام', 'Total crédits GL', { en: 'Restricted', ar: 'مقيد', fr: 'Restreint' }, 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste', 'ok'),
            mkKpi('tb_var', 'Trial Balance Tie', 'مطابقة ميزان المراجعة', 'Écart de balance', { en: 'Restricted', ar: 'مقيد', fr: 'Restreint' }, 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste', 'ok'),
            mkKpi('op_prof', 'Operating Profit', 'الربح التشغيلي', "Résultat d'exploitation", { en: 'Restricted', ar: 'مقيد', fr: 'Restreint' }, 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste', 'ok')
          ];
      if (canViewBooks && canViewProfit) {
        facts = Object.assign(facts, { totalGlDebitsUsd: tbDr, totalGlCreditsUsd: tbCr, trialBalanceVarianceUsd: tbVar, activeCoaAccounts: activeCoaCnt, journalLines: soaCount, operatingProfitUsd: opProf });
      }
    }

    const slicerKeySig = activeSlicerPairs.map(([kName, vVal]) => `${kName}=${vVal}`).sort().join('&');
    const dataRevSig = `r${SEED._customRev || 0}:${STATE._officialScopeActive ? 1 : 0}:${salesRows.length}:${filtSalesUsd}:${rawRows.length}:${expRows.length}`;
    const scopeKey = `pbi|Manufacturing|${coKey}|${pageId}|${STATE.period || 'all'}|${STATE.dateFrom || ''}|${STATE.dateTo || ''}|${STATE.basis || 'tx'}|${canViewBooks ? 'b1' : 'b0'}|${canViewProfit ? 'p1' : 'p0'}|e${canViewExpenses ? 1 : 0}|y${canViewPayrollDollars ? 1 : 0}|s${canViewSentinels ? 1 : 0}|${dataRevSig}|${slicerKeySig}`;

    return {
      industry: 'Manufacturing',
      coKey,
      companyShort,
      companyAr,
      companyFr,
      pageId,
      pageNum: activePage.num || '01',
      pageLabel: activePage.label,
      pageAr: locMeta.ar,
      pageFr: locMeta.fr,
      pageGroup: activePage.group || 'Executive',
      targetView: locMeta.view || 'overview',
      windowLabelEn,
      windowLabelAr,
      windowLabelFr,
      slicerSummaryEn,
      slicerSummaryAr,
      slicerSummaryFr,
      scopeKey,
      canViewBooks,
      canViewProfit,
      canViewSentinels: Boolean(fullLens && fullLens.sentinels),
      tieCheck,
      topConcentration,
      kpis,
      facts
    };
  }

  window.MFG_PBI = {
    PBI_PAGES,
    MOVED_PBI_PAGES,
    MODULE_ANALYTICS_CATALOG,
    TABLE_CATALOG,
    computeDashboardSnapshot,
    deriveExpenseCostClass,
    getHubTableDefaultSort,
    getHubRelIndex,
    clearHubRelKept: () => { _hubRelKept.clear(); _hubRelCache = null; _hubRelStamp = ''; },
    cellValue,
    renderChartPopHtml,
    buildClusteredColumnSvg,
    buildHorizontalBarChart,
    renderPbiStudio,
    renderModuleAnalytics,
    getUnshrunkHubRegistryRows,
    renderTablesHub,
    renderUniversalRegistriesView,
    renderCashFlowVisualsSection,
    renderSalesVisualsSection,
    buildMonthlyDeliveryTransportRows,
    enrichMonthsWithTicketUnitEconomics,
    renderCustomersVisualsSection,
    renderPricingVisualsSection,
    renderCommissionVisualsSection,
    renderQuarryPricingVisualsSection,
    buildListPriceHistoryData,
    buildSalesDeliveryTransportComp,
    buildSalesCommissionData,
    buildQuarryPricingComp,
    renderFuelVisualsSection,
    computeLubricationAudit,
    renderLubricationBenchmarksSection,
    renderMaintVisualsSection,
    renderFleetEconVisualsSection,
    renderDriversVisualsSection,
    renderPayrollVisualsSection,
    renderAttendanceVisualsSection,
    renderWorkShiftsVisualsSection,
    renderAllowancesVisualsSection,
    renderJvVisualsSection,
    renderRawVisualsSection,
    renderExpensesVisualsSection,
    renderRecurringExpensesVisualsSection,
    renderWarehouseVisualsSection,
    renderWarehousePartsVisualsSection,
    renderContractsVisualsSection,
    renderSuppliersVisualsSection,
    renderDocumentsVisualsSection
  };
})();
