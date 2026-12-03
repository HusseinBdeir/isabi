/* ============================================================================
   ISABI Systems - Shareholder Daily Operations Cockpit (js/daily_ops.js)
   1. Strictly Transaction-Date driven across all 46 ERP tables (never Rep Date).
   2. Bridges Yesterday's After-Hours Sales & Raw tickets logged after close.
   3. Interactive 4-Domain Executive Board + Discrete Slide-Over Records Drawer.
   ============================================================================ */
(function () {
  'use strict';

  const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const DOW_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  let _txIndexCacheKey = '';
  let _txIndexCacheVal = null;
  let _lastDayModel = null;

  function capField(colKey, val, tblKey) {
    const s = val == null ? '' : String(val);
    return (s && typeof window !== 'undefined' && window.MFG_CAP) ? window.MFG_CAP.field(colKey, s, tblKey || '') : s;
  }

  function txDateOf(r) {
    return String((r && r.date) || '').slice(0, 10);
  }

  function repDateOf(r) {
    if (!r) return '';
    const rp = String(r.rep_date || r.set_date || '').slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(rp) ? rp : '';
  }

  function hasRepShift(r) {
    const txD = txDateOf(r);
    const rpD = repDateOf(r);
    return Boolean(txD && rpD && txD !== rpD);
  }

  function fmtDmy(iso) {
    if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso || '-';
    return `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}`;
  }

  function renderRepBadge(ctx, txIso, repIso, extraCls) {
    const txD = String(txIso || '').slice(0, 10);
    const rpD = String(repIso || '').slice(0, 10);
    if (!txD || !rpD || txD === rpD || !/^\d{4}-\d{2}-\d{2}$/.test(rpD)) return '';
    const txDisp = fmtDmy(txD);
    const rpDisp = fmtDmy(rpD);
    const tip = `Reporting Date differs · Tx Date ${txDisp} · Reporting Date ${rpDisp}`;
    return `<button type="button" class="dops-rep-badge${extraCls ? ' ' + extraCls : ''}" data-rep-shift-btn="1" data-tx-date="${ctx.esc(txDisp)}" data-rep-date="${ctx.esc(rpDisp)}" aria-expanded="false" data-ui-tip="${ctx.esc(tip)}">${ctx.ic('rep_shift')}<span>${ctx.esc(fmtShortDay(rpD))}</span></button>`;
  }

  function renderGroupRepBadge(ctx, shiftedCount, totalCount, repDates, txIso) {
    const cnt = Number(shiftedCount || 0);
    if (cnt <= 0) return '';
    const uniq = Array.isArray(repDates) ? repDates.filter(Boolean) : [];
    const datesLbl = uniq.map(fmtShortDay).join(', ');
    const badgeLbl = (uniq.length === 1 && cnt === Number(totalCount || 0))
      ? fmtShortDay(uniq[0])
      : `${ctx.fmtNum(cnt)}${uniq.length === 1 ? ' · ' + fmtShortDay(uniq[0]) : ' shifted'}`;
    const txDisp = fmtDmy(txIso);
    const repSummary = `${cnt} / ${totalCount || cnt}${datesLbl ? ' (' + datesLbl + ')' : ''}`;
    const tip = `Reporting Date differs · ${cnt} of ${totalCount || cnt} ${(totalCount || cnt) === 1 ? 'entry' : 'entries'}${datesLbl ? ' (' + datesLbl + ')' : ''} · Tx Date ${txDisp}`;
    return `<button type="button" class="dops-rep-badge is-group" data-rep-shift-btn="1" data-tx-date="${ctx.esc(txDisp)}" data-rep-summary="${ctx.esc(repSummary)}" aria-expanded="false" data-ui-tip="${ctx.esc(tip)}">${ctx.ic('rep_shift')}<span>${ctx.esc(badgeLbl)}</span></button>`;
  }

  function describeRegAddition(ad) {
    const r = (ad && ad.row) || {};
    const rk = String((ad && ad.rkey) || '');
    if (rk === 'staff_assignments') {
      const cleanName = r.staff || r.driver || (r.name && !/^ASGN-/i.test(String(r.name)) ? r.name : '') || r.id || '-';
      const detail = [r.role || 'Staff Role', r.equipment ? `Unit ${r.equipment}` : '', r.site || ''].filter(Boolean).join(' · ');
      return { name: cleanName, sub: detail || 'Role Assignment', label: ad.label || 'Staff Role' };
    }
    if (rk === 'staff_members') {
      const cleanName = r.name || r.staff || r.id || '-';
      const detail = [r.role || r.default_role || 'Staff Member', r.default_equipment ? `Unit ${r.default_equipment}` : ''].filter(Boolean).join(' · ');
      return { name: cleanName, sub: detail || 'New Staff', label: ad.label || 'New Staff' };
    }
    const cleanName = r.equipment || r.driver || r.customer || r.supplier || r.name || r.site || r.product || r.id || '-';
    const detail = [r.role, r.category, r.ownership, r.region, r.type, r.company].filter(Boolean).join(' · ') || 'Master Registry';
    return { name: cleanName, sub: detail, label: (ad && ad.label) || 'New Record' };
  }

  function matchesQuickSearch(qNorm, parts) {
    if (!qNorm) return true;
    const hay = parts.filter(Boolean).join(' ').toLowerCase();
    return hay.includes(qNorm);
  }

  function startOrEnteredDateOf(r) {
    if (!r) return '';
    const sd = String(r.start_date || r.date || '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(sd)) return sd;
    const ed = String(r.entered_at || r.created_at || '').slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(ed) ? ed : '';
  }

  function enteredDateOf(r) {
    if (!r) return '';
    const ed = String(r.entered_at || r.created_at || '').slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(ed) ? ed : '';
  }

  function shiftIsoDays(iso, delta) {
    if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return '';
    const d = new Date(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
    d.setDate(d.getDate() + delta);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function fmtHumanDay(iso) {
    if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso || '-';
    const y = Number(iso.slice(0, 4));
    const m = Number(iso.slice(5, 7));
    const d = Number(iso.slice(8, 10));
    const dt = new Date(y, m - 1, d);
    return `${DOW_SHORT[dt.getDay()]}, ${String(d).padStart(2, '0')} ${MONTH_SHORT[m - 1]} ${y}`;
  }

  function fmtShortDay(iso) {
    if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso || '-';
    const m = Number(iso.slice(5, 7));
    const d = Number(iso.slice(8, 10));
    return `${String(d).padStart(2, '0')} ${MONTH_SHORT[m - 1]}`;
  }

  function fmtAxisDay(iso) {
    if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso || '-';
    const y = Number(iso.slice(0, 4));
    const m = Number(iso.slice(5, 7));
    const d = Number(iso.slice(8, 10));
    const dt = new Date(y, m - 1, d);
    return `${DOW_SHORT[dt.getDay()]} ${d}`;
  }

  function fmtCompactLbp(v) {
    const abs = Math.abs(Number(v || 0));
    const sign = Number(v || 0) < 0 ? '-' : '';
    if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(2)}B LBP`;
    if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(abs >= 1e8 ? 0 : 1)}M LBP`;
    if (abs >= 1e3) return `${sign}${Math.round(abs / 1e3)}k LBP`;
    return `${sign}${Math.round(abs)} LBP`;
  }

  function safeNotes(ctx, s) {
    const raw = ctx.cleanNotesText ? ctx.cleanNotesText(s) : String(s || '');
    return String(raw || '')
      .replace(/\s*\[LEGACY_PARITY[\s\S]*$/i, '')
      .replace(/\s*\[Items:[^\]]*\]/gi, '')
      .replace(/[\u2014\u2013]/g, '-')
      .replace(/[\u2190-\u21FF\u25B8]/g, 'to')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function resolveDopsDaytimeWindow(ctx, companyOpt, isoDate) {
    if (typeof window !== 'undefined' && window.MFG_DAYTIME && typeof window.MFG_DAYTIME.resolveWindow === 'function') {
      try {
        return window.MFG_DAYTIME.resolveWindow(companyOpt || '', isoDate || '');
      } catch (_) {}
    }
    return {
      company: companyOpt || 'WTC',
      date: String(isoDate || '').slice(0, 10),
      shiftId: 'day_8_4',
      shiftName: 'Day Shift',
      start_time: '08:00',
      end_time: '16:00',
      startMin: 8 * 60,
      endMin: 16 * 60,
      windows: [{ start_time: '08:00', end_time: '16:00', startMin: 480, endMin: 960 }],
      rangeLabel: '08:00-16:00',
      nightLabel: '16:00+'
    };
  }

  function isNightClockTime(hhmm, companyOpt, isoDate) {
    const raw = String(hhmm || '').trim();
    if (!raw) return false;
    if (typeof window !== 'undefined' && window.MFG_DAYTIME && typeof window.MFG_DAYTIME.isNight === 'function') {
      try {
        return Boolean(window.MFG_DAYTIME.isNight(raw, companyOpt || 'WTC', String(isoDate || '').slice(0, 10)));
      } catch (_) {}
    }
    const m = /^(\d{1,2}):(\d{2})/.exec(raw);
    if (!m) return false;
    const mins = Number(m[1]) * 60 + Number(m[2]);
    return mins < 8 * 60 || mins >= 16 * 60;
  }

  function isNightDispatchRow(r, defaultDateIso = '') {
    if (!r || r.voided) return false;
    if (r.overtime || r.after_hours === true || r.after_hours === 1) return true;
    const t = String(r.time || '').trim();
    if (!t) return false;
    const dt = String(r.date || defaultDateIso || '').slice(0, 10);
    return isNightClockTime(t, r.company || 'WTC', dt);
  }

  function normalizeShiftScope(raw) {
    const v = String(raw || 'all').trim().toLowerCase();
    return (v === 'day' || v === 'off_hours') ? v : 'all';
  }

  function rowClockTime(r) {
    if (!r) return '';
    const t = r.time || r.in_time || r.shift_time || r.created_time || '';
    if (t) return String(t).trim().slice(0, 5);
    const ts = String(r.timestamp || r.entered_at || '');
    if (ts.length >= 16 && (ts[10] === 'T' || ts[10] === ' ')) return ts.slice(11, 16);
    return '';
  }

  function isRecordOffHours(ctx, r, defaultDateIso = '', ahSet = null) {
    if (!r || r.voided) return false;
    if (ahSet && r.id && ahSet.has(r.id)) return true;
    if (r.overtime === true || r.overtime === 1 || r.after_hours === true || r.after_hours === 1) return true;
    const tm = rowClockTime(r);
    if (!tm) return false;
    const dt = txDateOf(r) || String(r.date || defaultDateIso || '').slice(0, 10);
    return isNightClockTime(tm, r.company || 'WTC', dt);
  }

  // Deterministic 3-leg Transportation Economics (Customer Delivery Billed, Raw Haulage Cost, 3rd-Party vs Own Fleet & RLS Driver Trip OT)
  function summarizeTransport(ctx, salesList, rawList, expList, defaultDateIso, perms) {
    const { round2, norm } = ctx;
    const canPayroll = Boolean(perms && perms.canPayroll);
    const canExp = Boolean(!perms || perms.canExp);
    const listS = Array.isArray(salesList) ? salesList : [];
    const listR = Array.isArray(rawList) ? rawList : [];
    const listE = canExp && Array.isArray(expList) ? expList : [];
    let billedRev = 0, deliveryLoads = 0, pickupLoads = 0;
    let rawHaulCost = 0, rawOwnHaul = 0, rawThirdPartyHaul = 0, ownFleetTrips = 0, thirdPartyTrips = 0;
    let ownFleetOffHoursTrips = 0, expTransportCost = 0, driverTripOtPay = 0;
    const unitMap = new Map();
    const legRows = [];
    const upsertUnit = (truckName, company, isOwn, leg, trips, m3, tons, costUsd, billedUsd) => {
      const lbl = String(truckName || (isOwn ? 'Company Fleet' : 'Third-Party Hauler')).trim() || 'Truck';
      const uk = `${norm(company || 'WTC')}|${norm(lbl)}|${isOwn ? 1 : 0}`;
      let u = unitMap.get(uk);
      if (!u) {
        u = { key: uk, truck: lbl, company: company || 'WTC', isOwn, trips: 0, m3: 0, tons: 0, billedUsd: 0, costUsd: 0, legs: new Set(), sampleRkey: '', sampleRid: '' };
        unitMap.set(uk, u);
      }
      u.trips += trips;
      u.m3 = round2(u.m3 + m3);
      u.tons = round2(u.tons + tons);
      u.costUsd = round2(u.costUsd + costUsd);
      u.billedUsd = round2(u.billedUsd + billedUsd);
      if (leg) u.legs.add(leg);
      if (!u.subs) u.subs = new Set();
      return u;
    };
    const appendUnitSub = (u, parts) => {
      if (!u || !parts) return;
      for (let idx = 0; idx < parts.length; idx++) {
        const p = String(parts[idx] || '').trim();
        if (p) u.subs.add(p);
      }
    };

    for (let i = 0; i < listS.length; i++) {
      const s = listS[i];
      if (!s || s.voided) continue;
      const sgn = ctx.ticketSign ? ctx.ticketSign(s) : 1;
      if (!sgn) continue;
      const m3 = Number((ctx.ticketMeters ? ctx.ticketMeters(s) : 0) || 0) * sgn;
      const tons = Number((ctx.ticketTons ? ctx.ticketTons(s) : 0) || 0) * sgn;
      const isPickup = /pickup/i.test(String(s.sale_type || ''));
      if (sgn === 1) {
        if (isPickup) pickupLoads += 1;
        else deliveryLoads += 1;
      }
      const trRev = round2(Number(s.trans_price || 0) * sgn);
      billedRev += trRev;
      const isOwn = s.transport_by === 'Company fleet';
      if (!isPickup || s.truck) {
        if (isOwn) ownFleetTrips += 1;
        else if (s.truck || !isPickup) thirdPartyTrips += 1;
        const u = upsertUnit(s.truck || s.transport_by, s.company, isOwn, 'Delivery', 1, m3, tons, 0, trRev);
        appendUnitSub(u, [s.customer, s.site]);
        if (!u.sampleRid) { u.sampleRkey = 'sales_tickets'; u.sampleRid = s.id; }
      }
      if (isOwn && isNightDispatchRow(s, defaultDateIso)) {
        ownFleetOffHoursTrips += 1;
        if (canPayroll && typeof ctx.resolveSiteTripRate === 'function') {
          try {
            const tr = ctx.resolveSiteTripRate(s.company || 'WTC', s.site || '', s.region || '', txDateOf(s) || defaultDateIso, s.customer || '');
            if (tr && Number(tr.rate || 0) > 0) driverTripOtPay = round2(driverTripOtPay + Number(tr.rate));
          } catch (_) {}
        }
      }
      if (trRev !== 0) {
        legRows.push({
          rkey: 'sales_tickets', rid: s.id, company: s.company || 'WTC',
          leg: 'Delivery Billed', party: s.truck || s.customer || 'Delivery',
          sub: [s.customer, s.site].filter(Boolean).join(' · '),
          isOwn, amount: trRev, sign: 1, m3, isNight: isNightDispatchRow(s, defaultDateIso)
        });
      }
    }

    for (let i = 0; i < listR.length; i++) {
      const r = listR[i];
      if (!r || r.voided) continue;
      const m3 = Number((ctx.ticketMeters ? ctx.ticketMeters(r) : 0) || 0);
      const tons = Number((ctx.ticketTons ? ctx.ticketTons(r) : 0) || 0);
      const hc = Number(r.trans_cost || 0);
      rawHaulCost += hc;
      const isOwn = r.transport_by === 'Company fleet';
      if (isOwn) {
        ownFleetTrips += 1;
        rawOwnHaul += hc;
        if (isNightDispatchRow(r, defaultDateIso)) {
          ownFleetOffHoursTrips += 1;
          if (canPayroll && typeof ctx.resolveSiteTripRate === 'function') {
            try {
              const tr = ctx.resolveSiteTripRate(r.company || 'WTC', r.site || '', r.region || '', txDateOf(r) || defaultDateIso, '');
              if (tr && Number(tr.rate || 0) > 0) driverTripOtPay = round2(driverTripOtPay + Number(tr.rate));
            } catch (_) {}
          }
        }
      } else if (r.truck || hc !== 0) {
        thirdPartyTrips += 1;
        rawThirdPartyHaul += hc;
      }
      const u = upsertUnit(r.truck || r.transport_by, r.company, isOwn, 'Quarry Haul', 1, m3, tons, hc, 0);
      appendUnitSub(u, [r.site, r.product, r.site_owner]);
      if (!u.sampleRid) { u.sampleRkey = 'raw_purchases'; u.sampleRid = r.id; }
      if (hc !== 0 || r.truck) {
        legRows.push({
          rkey: 'raw_purchases', rid: r.id, company: r.company || 'WTC',
          leg: 'Quarry Haulage', party: r.truck || r.site_owner || r.site || 'Hauler',
          sub: [r.site, r.product].filter(Boolean).join(' · '),
          isOwn, amount: round2(hc), sign: -1, m3, isNight: isNightDispatchRow(r, defaultDateIso)
        });
      }
    }

    for (let i = 0; i < listE.length; i++) {
      const x = listE[i];
      if (!x || x.voided) continue;
      const sgn = ctx.expenseSign ? ctx.expenseSign(x) : 1;
      if (!sgn || (ctx.expenseKind && ctx.expenseKind(x) === 'VAT')) continue;
      const catBlob = `${x.category || ''} ${x.subcategory || ''} ${x.notes || ''}`;
      if (!/transport|hauler|haulage|freight|trucking|delivery/i.test(catBlob)) continue;
      const a = round2(Number(x.amount || 0) * sgn);
      expTransportCost = round2(expTransportCost + a);
      const u = upsertUnit(x.equipment || x.supplier || x.category || 'Haulage Bill', x.company, false, 'Haulage Bill', 1, 0, 0, a, 0);
      appendUnitSub(u, [x.supplier, x.category, x.equipment || x.subcategory]);
      if (!u.sampleRid) { u.sampleRkey = 'expenses'; u.sampleRid = x.id; }
      legRows.push({
        rkey: 'expenses', rid: x.id, company: x.company || 'WTC',
        leg: 'Haulage Bill', party: x.supplier || x.category || 'Hauler',
        sub: [x.category, x.equipment || x.subcategory].filter(Boolean).join(' · '),
        isOwn: false, amount: a, sign: -1, m3: 0, isNight: isRecordOffHours(ctx, x, defaultDateIso)
      });
    }

    billedRev = round2(billedRev);
    rawHaulCost = round2(rawHaulCost);
    rawOwnHaul = round2(rawOwnHaul);
    rawThirdPartyHaul = round2(rawThirdPartyHaul);
    const totalOutlay = round2(rawHaulCost + expTransportCost);
    const netSpread = round2(billedRev - totalOutlay);
    const byUnit = Array.from(unitMap.values()).map(u => ({
      truck: u.truck, company: u.company, isOwn: u.isOwn, trips: u.trips, m3: u.m3, tons: u.tons,
      costUsd: u.costUsd, billedUsd: u.billedUsd, legLabel: Array.from(u.legs).join(' + '),
      searchText: Array.from(u.subs || []).join(' '),
      sampleRkey: u.sampleRkey, sampleRid: u.sampleRid
    })).sort((a, b) => (Math.abs(b.costUsd) + Math.abs(b.billedUsd)) - (Math.abs(a.costUsd) + Math.abs(a.billedUsd)) || b.trips - a.trips);
    return {
      billedRev, deliveryLoads, pickupLoads,
      rawHaulCost, rawOwnHaul, rawThirdPartyHaul,
      expTransportCost,
      driverTripOtPay: canPayroll ? round2(driverTripOtPay) : null,
      ownFleetTrips, thirdPartyTrips, ownFleetOffHoursTrips,
      totalOutlay, netSpread,
      byUnit, legRows
    };
  }

  function _minsToHHMM(mins) {
    const m = ((Math.round(Number(mins || 0)) % 1440) + 1440) % 1440;
    const h = Math.floor(m / 60);
    const mm = m % 60;
    return `${String(h).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  }

  // Identifies Sales or Raw tickets logged via the "Yesterday's After-Hours" toggle
  function isAfterHoursTicket(r) {
    if (!r || r.voided) return false;
    if (r.after_hours === true || r.after_hours === 1 || r.after_hours === '1' || r.after_hours === 'true') {
      return true;
    }
    if (r.source === 'app' && r.entered_at && r.date) {
      const txD = String(r.date).slice(0, 10);
      const entD = String(r.entered_at).slice(0, 10);
      const overrides = Array.isArray(r.admin_overrides) ? r.admin_overrides : [];
      if (entD.length === 10 && txD.length === 10 && txD === shiftIsoDays(entD, -1) && !overrides.includes('f_date')) {
        return true;
      }
    }
    return false;
  }

  function buildCompanyMatcher(ctx, scopeOverride) {
    const scopeKey = String(scopeOverride || ctx.STATE.company || 'manufacturing-group');
    const allowed = ctx.allowedCompanyNames() || [];
    const isInd = scopeKey.startsWith('industry:');
    const indName = isInd ? scopeKey.slice(9) : '';
    const indSet = isInd
      ? new Set((ctx.getCompanyCatalog() || []).filter(c => (c.industry || 'Manufacturing') === indName).map(c => c.name))
      : null;
    const bu = isInd ? null : (ctx.COMPANY_BU_MATCH ? ctx.COMPANY_BU_MATCH[scopeKey] : null);
    const stObj = ctx && ctx.STATE;
    const offActive = Boolean(stObj && (stObj._officialScopeActive || stObj.officialBookScope));
    const isExclFn = (stObj && typeof stObj.isExcludedFromAllBooks === 'function')
      ? stObj.isExcludedFromAllBooks
      : (typeof window !== 'undefined' && window.MFG_ENTERPRISE && typeof window.MFG_ENTERPRISE.isExcludedFromAllBooks === 'function' ? window.MFG_ENTERPRISE.isExcludedFromAllBooks : null);
    return function matchCo(r) {
      if (!r || r.voided) return false;
      if (!offActive && isExclFn && isExclFn(r)) return false;
      const co = String(r.company || '');
      if (bu && co && co !== bu) return false;
      if (indSet && co && !indSet.has(co)) return false;
      if (allowed.length && co && !allowed.includes(co)) return false;
      return true;
    };
  }

  function getDailyTxIndex(ctx) {
    const { STATE, SEED, MIN_DATE, MAX_DATE, norm } = ctx;
    const scopeKey = String(STATE.company || 'manufacturing-group');
    const allowed = (ctx.allowedCompanyNames() || []).join(',');
    const cr = STATE.customRecords || {};
    let crCount = 0, crHash = 0;
    const crKeys = Object.keys(cr);
    for (let ci = 0; ci < crKeys.length; ci++) {
      const arr = cr[crKeys[ci]];
      if (!Array.isArray(arr)) continue;
      crCount += arr.length;
      for (let ri = 0; ri < arr.length; ri++) {
        const r = arr[ri];
        if (!r) continue;
        crHash += (r.voided ? -99991 : 17) + Math.round(Number(r.total_ttc || r.total || r.amount || r.litres || 0) * 100);
        const dtStr = String(r.date || r.start_date || '');
        if (dtStr.length >= 10) crHash += Number(dtStr.slice(8, 10)) || 0;
      }
    }
    const rec = (SEED && SEED.records) || {};
    const salesLen = Array.isArray(rec.sales_tickets) ? rec.sales_tickets.length : 0;
    const rawLen = Array.isArray(rec.raw_purchases) ? rec.raw_purchases.length : 0;
    const expLen = Array.isArray(rec.expenses) ? rec.expenses.length : 0;
    const prLen = Array.isArray(rec.price_rules) ? rec.price_rules.length : 0;
    const extLen = Array.isArray(rec.external_movements) ? rec.external_movements.length : 0;
    const convLen = Array.isArray(rec.conversions) ? rec.conversions.length : 0;
    const punchLen = Array.isArray(STATE.kioskPunches) ? STATE.kioskPunches.length : 0;
    const key = `${scopeKey}|${allowed}|${STATE._officialScopeActive ? 1 : 0}|${STATE._bookScopeRev || 0}|${SEED._customRev || 0}|${STATE._customRev || 0}|${crCount}:${crHash}|${salesLen}|${rawLen}|${expLen}|${prLen}|${extLen}|${convLen}|${punchLen}`;
    if (_txIndexCacheVal && _txIndexCacheKey === key) return _txIndexCacheVal;

    const matchCo = buildCompanyMatcher(ctx, scopeKey);
    const opDateSet = new Set();

    const indexTable = (list, markActiveDay, dateExtractor) => {
      const byDate = new Map();
      const getD = dateExtractor || txDateOf;
      if (!Array.isArray(list)) return byDate;
      for (let i = 0; i < list.length; i++) {
        const row = list[i];
        if (!matchCo(row)) continue;
        const d = getD(row);
        if (d.length !== 10 || d < MIN_DATE || d > MAX_DATE) continue;
        let arr = byDate.get(d);
        if (!arr) {
          arr = [];
          byDate.set(d, arr);
        }
        arr.push(row);
        if (markActiveDay) opDateSet.add(d);
      }
      return byDate;
    };

    // Index universal tables that carry start_date or entered_at without BU column
    const indexUniversalByDate = (list, dateExtractor) => {
      const byDate = new Map();
      const getD = dateExtractor || startOrEnteredDateOf;
      if (!Array.isArray(list)) return byDate;
      for (let i = 0; i < list.length; i++) {
        const row = list[i];
        if (!row || row.voided) continue;
        const d = getD(row);
        if (d.length !== 10 || d < MIN_DATE || d > MAX_DATE) continue;
        let arr = byDate.get(d);
        if (!arr) {
          arr = [];
          byDate.set(d, arr);
        }
        arr.push(row);
      }
      return byDate;
    };

    const salesByDate = indexTable(rec.sales_tickets, true, txDateOf);
    const rawByDate = indexTable(rec.raw_purchases, true, txDateOf);
    const expByDate = indexTable(rec.expenses, true, txDateOf);
    const expItemsByDate = indexTable(rec.expense_items, false, txDateOf);
    const whByDate = indexTable(rec.warehouse_movements, true, txDateOf);
    const rcptByDate = indexTable(rec.receipts, true, txDateOf);
    const setByDate = indexTable(rec.settlements, true, txDateOf);
    const salByDate = indexTable(rec.salaries, true, txDateOf);
    const extByDate = indexTable(rec.external_movements, true, txDateOf);
    const convByDate = indexTable(rec.conversions, true, txDateOf);
    const loanByDate = indexTable(rec.loans, true, startOrEnteredDateOf);
    const loanSetByDate = indexTable(rec.loan_settlements, true, txDateOf);
    const vatInvByDate = indexTable(rec.vat_invoices, true, txDateOf);
    const jvDistByDate = indexTable(rec.jv_distributions, true, txDateOf);
    const creditTermsByDate = indexTable(rec.credit_terms, false, startOrEnteredDateOf);
    const otRatesByDate = indexTable(rec.overtime_rates, false, startOrEnteredDateOf);
    const fuelByDate = indexTable(rec.fuel_intakes, true, txDateOf);
    const malfByDate = indexTable(rec.fuel_malfunctions, true, txDateOf);
    const defByDate = indexTable(rec.equipment_defects, true, txDateOf);
    const repByDate = indexTable(rec.equipment_repairs, true, txDateOf);
    const oilByDate = indexTable(rec.equipment_oil_logs, true, txDateOf);
    const partByDate = indexTable(rec.part_movements, true, txDateOf);
    const coEqByDate = indexTable(rec.company_equipment, false, startOrEnteredDateOf);
    const attByDate = indexTable(rec.attendance, false, txDateOf);
    const empByDate = indexTable(rec.employments, false, startOrEnteredDateOf);
    const logAllowByDate = indexTable(rec.logistics_allowances, false, startOrEnteredDateOf);
    const flEntryByDate = indexTable(rec.freelance_entries, true, txDateOf);
    const flPayByDate = indexTable(rec.freelance_payments, true, txDateOf);

    const fxRateByDate = indexUniversalByDate(rec.fx_rates, startOrEnteredDateOf);
    const vatRateByDate = indexUniversalByDate(rec.vat_rates, startOrEnteredDateOf);

    // Price Rules: index both by start_date/entered_at AND build fast lookup maps for rate auditing
    const priceRulesByDate = new Map();
    const custProdRules = new Map();
    const quarryPurchRules = new Map();
    const quarryTransRules = new Map();
    const scopedRulesAll = [];
    const prList = Array.isArray(rec.price_rules) ? rec.price_rules : [];
    const checkIndiff = r => (ctx.isMatIndiffRule ? ctx.isMatIndiffRule(r) : (/^truck$/i.test(String(r.unit || r.rate_per || '')) && !(Number(r.unit_price ?? r.price ?? 0) > 0)));

    for (let i = 0; i < prList.length; i++) {
      const r = prList[i];
      if (!matchCo(r)) continue;
      scopedRulesAll.push(r);
      const dStart = String(r.start_date || r.date || '').slice(0, 10);
      const dEnt = enteredDateOf(r);
      const addRuleOnDate = dt => {
        if (dt.length !== 10 || dt < MIN_DATE || dt > MAX_DATE) return;
        let arr = priceRulesByDate.get(dt);
        if (!arr) { arr = []; priceRulesByDate.set(dt, arr); }
        if (!arr.includes(r)) arr.push(r);
      };
      if (dStart) addRuleOnDate(dStart);
      if (dEnt && dEnt !== dStart) addRuleOnDate(dEnt);

      const rt = String(r.rule_type || '').trim();
      if (r.customer && r.product && !/^commission$/i.test(rt) && !checkIndiff(r)) {
        const up = Number(r.unit_price ?? r.price ?? 0);
        if (up > 0) {
          const pk = `${norm(r.company)}|${norm(r.customer)}|${norm(r.product)}`;
          let arr = custProdRules.get(pk);
          if (!arr) { arr = []; custProdRules.set(pk, arr); }
          arr.push(r);
        }
      } else if (rt === 'Purchase Price (Site)' && r.site && r.product) {
        const pk = `${norm(r.company)}|${norm(r.site)}|${norm(r.product)}`;
        let arr = quarryPurchRules.get(pk);
        if (!arr) { arr = []; quarryPurchRules.set(pk, arr); }
        arr.push(r);
      } else if (rt === 'Transport Price (Site)' && r.site) {
        const pk = `${norm(r.company)}|${norm(r.site)}`;
        let arr = quarryTransRules.get(pk);
        if (!arr) { arr = []; quarryTransRules.set(pk, arr); }
        arr.push(r);
      }
    }

    // Universal Registry additions logged via app (entered_at / created_at / start_date)
    const regAdditionsByDate = new Map();
    const regSpecs = [
      ['customers', 'New Customer'],
      ['suppliers', 'New Supplier'],
      ['sites', 'New Site'],
      ['products', 'New Product'],
      ['equipment', 'New Equipment'],
      ['drivers', 'New Driver'],
      ['staff_members', 'New Staff'],
      ['staff_assignments', 'Staff Role']
    ];
    for (let sIdx = 0; sIdx < regSpecs.length; sIdx++) {
      const [rk, lbl] = regSpecs[sIdx];
      const list = Array.isArray(rec[rk]) ? rec[rk] : [];
      for (let i = 0; i < list.length; i++) {
        const row = list[i];
        if (!row || row.voided) continue;
        if (row.company && !matchCo(row)) continue;
        const d = enteredDateOf(row) || (rk === 'staff_assignments' ? String(row.start_date || '').slice(0, 10) : '');
        if (d.length === 10 && d >= MIN_DATE && d <= MAX_DATE) {
          let arr = regAdditionsByDate.get(d);
          if (!arr) { arr = []; regAdditionsByDate.set(d, arr); }
          arr.push({ rkey: rk, label: lbl, row });
        }
      }
    }

    // Truck Adjustment Windows starting on date
    const adjWinByDate = new Map();
    const eqList = Array.isArray(rec.equipment) ? rec.equipment : [];
    for (let i = 0; i < eqList.length; i++) {
      const eq = eqList[i];
      if (!eq || eq.voided || !Array.isArray(eq.adj_windows)) continue;
      for (let j = 0; j < eq.adj_windows.length; j++) {
        const w = eq.adj_windows[j];
        const sd = String((w && w.start_date) || '').slice(0, 10);
        if (sd.length === 10 && sd >= MIN_DATE && sd <= MAX_DATE) {
          let arr = adjWinByDate.get(sd);
          if (!arr) { arr = []; adjWinByDate.set(sd, arr); }
          arr.push({ eq, win: w });
        }
      }
    }

    const openDefects = (Array.isArray(rec.equipment_defects) ? rec.equipment_defects : []).filter(d => {
      if (!matchCo(d)) return false;
      const st = String(d.status || 'Open').toLowerCase();
      return !/resolved|closed|repaired|fixed/.test(st);
    });

    const sortedOpDates = Array.from(opDateSet).sort();
    const latestOpDate = sortedOpDates.length ? sortedOpDates[sortedOpDates.length - 1] : (ctx.SEED_DATE || ctx.todayISO());

    _txIndexCacheKey = key;
    _txIndexCacheVal = {
      salesByDate,
      rawByDate,
      expByDate,
      expItemsByDate,
      whByDate,
      rcptByDate,
      setByDate,
      salByDate,
      extByDate,
      convByDate,
      loanByDate,
      loanSetByDate,
      vatInvByDate,
      jvDistByDate,
      creditTermsByDate,
      otRatesByDate,
      fuelByDate,
      malfByDate,
      defByDate,
      repByDate,
      oilByDate,
      partByDate,
      coEqByDate,
      attByDate,
      empByDate,
      logAllowByDate,
      flEntryByDate,
      flPayByDate,
      fxRateByDate,
      vatRateByDate,
      priceRulesByDate,
      scopedRulesAll,
      custProdRules,
      quarryPurchRules,
      quarryTransRules,
      regAdditionsByDate,
      adjWinByDate,
      openDefects,
      opDateSet,
      sortedOpDates,
      latestOpDate
    };
    return _txIndexCacheVal;
  }

  function resolveTargetDate(ctx, idx) {
    const { STATE } = ctx;
    if (STATE.dailyOpsDate && /^\d{4}-\d{2}-\d{2}$/.test(STATE.dailyOpsDate)) {
      return STATE.dailyOpsDate;
    }
    const today = ctx.todayISO();
    const yest = shiftIsoDays(today, -1);
    const hasToday = idx.opDateSet.has(today);
    const yestSalesAh = (idx.salesByDate.get(yest) || []).some(isAfterHoursTicket);
    const yestRawAh = (idx.rawByDate.get(yest) || []).some(isAfterHoursTicket);
    if (hasToday || yestSalesAh || yestRawAh) {
      return today;
    }
    return idx.latestOpDate || today;
  }

  function summarizeSalesList(ctx, rows, defaultDateIso = '') {
    let loads = 0, deliveryLoads = 0, pickupLoads = 0, otLoads = 0, nightLoads = 0, returnsCount = 0, chainedLoads = 0;
    let ttc = 0, vat = 0, netMat = 0, grossExVat = 0, transRev = 0, m3 = 0, tons = 0;
    let aggM3 = 0, aggTtc = 0;
    let cashTtc = 0, cashNet = 0, creditTtc = 0, creditNet = 0, commUsd = 0, discUsd = 0, tipUsd = 0;
    for (let i = 0; i < rows.length; i++) {
      const s = rows[i];
      const sgn = ctx.ticketSign(s);
      if (sgn === 0) continue;
      if (sgn < 0) returnsCount += 1;
      if (s.origin_ticket || s.origin_id || (s.origin_mode && s.origin_mode !== 'none')) chainedLoads += 1;
      if (sgn === 1) {
        loads += 1;
        if (s.sale_type === 'Delivery') deliveryLoads += 1;
        else if (s.sale_type === 'Pickup') pickupLoads += 1;
        if (s.overtime) otLoads += 1;
        if (isNightDispatchRow(s, defaultDateIso)) nightLoads += 1;
        commUsd += Number(ctx.ticketCommissionUsd(s) || 0);
      }
      const rowTtc = Number(s.total_ttc != null ? s.total_ttc : s.total || 0) * sgn;
      const rowVat = Number(s.vat || 0) * sgn;
      const rowGross = Number(s.total != null ? s.total : (Number(s.total_ttc || 0) - Number(s.vat || 0))) * sgn;
      const rowTr = Number(s.trans_price || 0) * sgn;
      const rowMat = Number(s.price != null ? s.price : (Number(s.total || 0) - Number(s.trans_price || 0))) * sgn;
      const rowM3 = Number(ctx.ticketMeters(s) || 0) * sgn;
      const rowTons = Number(ctx.ticketTons(s) || 0) * sgn;
      ttc += rowTtc;
      vat += rowVat;
      netMat += rowMat;
      grossExVat += rowGross;
      transRev += rowTr;
      m3 += rowM3;
      tons += rowTons;
      discUsd += Math.max(0, Number(s.discount || 0));
      tipUsd += Math.max(0, Number(s.tip || 0));
      if (rowM3 !== 0 && ctx.isAggregateMaterialProduct(s.product, s.uom)) {
        aggM3 += rowM3;
        aggTtc += rowTtc;
      }
      if (ctx.isCashSaleTicket(s)) {
        cashTtc += rowTtc;
        cashNet += rowGross;
      } else if (ctx.isCreditSaleTicket(s)) {
        creditTtc += rowTtc;
        creditNet += rowGross;
      }
    }
    const avgPriceTtc = aggM3 > 0 ? ctx.round2(aggTtc / aggM3) : (m3 > 0 ? ctx.round2(ttc / m3) : 0);
    return {
      count: rows.length,
      loads,
      deliveryLoads,
      pickupLoads,
      otLoads,
      nightLoads,
      returnsCount,
      chainedLoads,
      ttc: ctx.round2(ttc),
      vat: ctx.round2(vat),
      netMat: ctx.round2(netMat),
      grossExVat: ctx.round2(grossExVat),
      transRev: ctx.round2(transRev),
      m3: ctx.round2(m3),
      tons: ctx.round2(tons),
      avgPriceTtc,
      cashTtc: ctx.round2(cashTtc),
      cashNet: ctx.round2(cashNet),
      creditTtc: ctx.round2(creditTtc),
      creditNet: ctx.round2(creditNet),
      commUsd: ctx.round2(commUsd),
      discUsd: ctx.round2(discUsd),
      tipUsd: ctx.round2(tipUsd)
    };
  }

  function summarizeRawList(ctx, rows, defaultDateIso = '') {
    let loads = 0, otLoads = 0, nightLoads = 0, ownLoads = 0, haulerLoads = 0;
    let matCost = 0, haulCost = 0, totalCost = 0, m3 = 0, tons = 0, discUsd = 0, sitePaid = 0;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      loads += 1;
      if (r.overtime) otLoads += 1;
      if (isNightDispatchRow(r, defaultDateIso)) nightLoads += 1;
      if (r.transport_by === 'Company fleet') ownLoads += 1;
      else haulerLoads += 1;
      const mat = Number(r.cost || 0);
      // Site Pays Us: a material leg below zero is money the site pays us (it stays inside matCost).
      if (mat < 0) sitePaid -= mat;
      const haul = Number(r.trans_cost || 0);
      const tot = Number(r.total != null ? r.total : (mat + haul));
      matCost += mat;
      haulCost += haul;
      totalCost += tot;
      discUsd += Math.max(0, Number(r.discount || 0));
      m3 += Number(ctx.ticketMeters(r) || 0);
      tons += Number(ctx.ticketTons(r) || 0);
    }
    return {
      count: rows.length,
      loads,
      otLoads,
      nightLoads,
      ownLoads,
      haulerLoads,
      matCost: ctx.round2(matCost),
      sitePaid: ctx.round2(sitePaid),
      haulCost: ctx.round2(haulCost),
      totalCost: ctx.round2(totalCost),
      discUsd: ctx.round2(discUsd),
      m3: ctx.round2(m3),
      tons: ctx.round2(tons)
    };
  }

  function evalConversion(ctx, cv, fallbackRate) {
    if (ctx.convSignedDeltas) return ctx.convSignedDeltas(cv, fallbackRate);
    const dirStr = String((cv && (cv.type || cv.from_currency)) || '').toUpperCase();
    const u2l = dirStr.includes('USD TO LBP') || dirStr === 'USD';
    const usdMag = Math.abs(Number((cv && (cv.usd_amount != null ? cv.usd_amount : cv.usd_delta)) || 0));
    const lbpMag = Math.round(Math.abs(Number((cv && (cv.lbp_amount != null ? cv.lbp_amount : cv.lbp_delta)) || 0)));
    const explicitRate = Number((cv && (cv.exchange_rate || cv.fx_rate)) || 0);
    const rate = explicitRate > 0 ? explicitRate : (usdMag > 0 && lbpMag > 0 ? lbpMag / usdMag : fallbackRate);
    return {
      u2l,
      usdMag: ctx.round2(usdMag),
      lbpMag,
      usd: ctx.round2(usdMag * (u2l ? -1 : 1)),
      lbp: lbpMag * (u2l ? 1 : -1),
      rate
    };
  }

  function describePriceRule(ctx, r) {
    const rt = String(r.rule_type || 'Price Agreement').trim();
    const up = Number(r.unit_price ?? r.price ?? 0);
    const tp = Number(r.trans_unit_price ?? r.trans_price ?? 0);
    const ind = Number(r.indiff_price ?? r.trans_indiff_price ?? 0);
    const uom = r.unit || r.rate_per || 'm³';
    let badge = 'Rule';
    if (rt === 'Sales (Delivery)') badge = 'Sales Delivery';
    else if (rt === 'Sales (Pickup)') badge = 'Sales Pickup';
    else if (rt === 'List Price') badge = 'List Price';
    else if (rt === 'Purchase Price (Site)') badge = 'Material Buy';
    else if (rt === 'Transport Price (Site)') badge = 'Material Trans';
    else if (/^commission$/i.test(rt)) badge = 'Commission';
    // Site Pays Us: a purchase rate below zero (per unit, or per truck load) is what the site pays us.
    const sitePays = (rt === 'Purchase Price (Site)' || rt === 'Purchase Price (Supplier)') && (up < 0 || (!(Math.abs(up) > 0) && ind < 0));
    if (sitePays) badge = 'Site Pays Us';

    const party = r.customer || r.supplier || r.site || r.product || 'General';
    const subBits = [];
    if (r.product && r.product !== party) subBits.push(r.product);
    if (r.site && r.site !== party) subBits.push(r.site);
    const rateBits = [];
    if (up > 0) rateBits.push(`${ctx.fmtUSD(up, Number.isInteger(up) ? 0 : 2)}/${uom}`);
    else if (sitePays && up < 0) rateBits.push(`${ctx.fmtUSD(-up, Number.isInteger(up) ? 0 : 2)}/${uom}`);
    if (tp > 0) rateBits.push(`Trans ${ctx.fmtUSD(tp, Number.isInteger(tp) ? 0 : 2)}/${uom}`);
    if (!rateBits.length && ind > 0) rateBits.push(`Flat ${ctx.fmtUSD(ind, 0)}/Truck`);
    else if (!rateBits.length && sitePays && ind < 0) rateBits.push(`Flat ${ctx.fmtUSD(-ind, 0)}/Truck`);
    return {
      badge,
      party,
      sitePays,
      sub: subBits.join(' · '),
      primaryRate: rateBits[0] || 'Custom Rate',
      haulRate: rateBits.length > 1 ? `+${rateBits.slice(1).join(' ')}` : '',
      rateTxt: rateBits.join(' + ') || 'Custom Rate'
    };
  }

  function computeQuickDayTotals(ctx, idx, d, includeAh, shiftScope = 'all') {
    const scope = normalizeShiftScope(shiftScope);
    const yest = shiftIsoDays(d, -1);
    const daySalesAll = idx.salesByDate.get(d) || [];
    const ahSales = includeAh ? (idx.salesByDate.get(yest) || []).filter(isAfterHoursTicket) : [];
    const dayRawAll = idx.rawByDate.get(d) || [];
    const ahRaw = includeAh ? (idx.rawByDate.get(yest) || []).filter(isAfterHoursTicket) : [];
    const ahSet = new Set();
    ahSales.forEach(s => { if (s.id) ahSet.add(s.id); });
    ahRaw.forEach(r => { if (r.id) ahSet.add(r.id); });
    const keepDisp = r => scope === 'all' ? true : (scope === 'off_hours' ? (ahSet.has(r.id) || isNightDispatchRow(r, d)) : (!ahSet.has(r.id) && !isNightDispatchRow(r, d)));
    const keepRec = r => scope === 'all' ? true : (scope === 'off_hours' ? isRecordOffHours(ctx, r, d) : !isRecordOffHours(ctx, r, d));
    const effSales = (ahSales.length ? daySalesAll.concat(ahSales) : daySalesAll).filter(keepDisp);
    const effRaw = (ahRaw.length ? dayRawAll.concat(ahRaw) : dayRawAll).filter(keepDisp);
    const sSum = summarizeSalesList(ctx, effSales, d);
    const rSum = summarizeRawList(ctx, effRaw, d);
    const exps = (idx.expByDate.get(d) || []).filter(keepRec);
    let expTotal = 0, expExVat = 0;
    for (let i = 0; i < exps.length; i++) {
      const x = exps[i];
      const sgn = ctx.expenseSign(x);
      if (sgn === 0) continue;
      const a = Number(x.amount || 0) * sgn;
      expTotal += a;
      if (ctx.expenseKind(x) !== 'VAT') expExVat += a;
    }
    const fxRate = Number((ctx.getLbpFxRate ? ctx.getLbpFxRate(d) : 89500) || 89500);
    const sals = (idx.salByDate.get(d) || []).filter(keepRec);
    let salPaid = 0;
    for (let i = 0; i < sals.length; i++) salPaid += salaryRowUsd(sals[i], fxRate);
    const opProfit = ctx.round2(sSum.grossExVat - (rSum.totalCost + expExVat + salPaid + sSum.commUsd));
    return {
      date: d,
      salesTtc: sSum.ttc,
      salesLoads: sSum.loads,
      rawCost: rSum.totalCost,
      rawLoads: rSum.loads,
      expTotal: ctx.round2(expTotal),
      outlay: ctx.round2(rSum.totalCost + expExVat + salPaid + sSum.commUsd),
      opProfit,
      ahLoads: ahSales.length + ahRaw.length
    };
  }

  function salaryRowUsd(s, fxRate) {
    if (!s) return 0;
    const lbp = Number(s.lbp_amount || 0);
    const usd = lbp ? Number(s.usd_amount || 0) : Number(s.usd_amount != null ? s.usd_amount : (s.amount || s.total || 0));
    return usd + (lbp ? lbp / (fxRate || 89500) : 0);
  }

  // The figures the six KPI popovers show for one day, read from the same rows with the same rules as
  // buildDayModel. The popovers' "7-Day Avg" column averages them over the prior active sales days;
  // build/verify_popover_touch_normal.mjs checks they equal the day model on the selected day.
  function computeDayFigures(ctx, idx, d, includeAh, shiftScope = 'all') {
    const { round2, norm } = ctx;
    const scope = normalizeShiftScope(shiftScope);
    const yest = shiftIsoDays(d, -1);
    const daySales = idx.salesByDate.get(d) || [];
    const ahSales = includeAh ? (idx.salesByDate.get(yest) || []).filter(isAfterHoursTicket) : [];
    const dayRaw = idx.rawByDate.get(d) || [];
    const ahRaw = includeAh ? (idx.rawByDate.get(yest) || []).filter(isAfterHoursTicket) : [];
    const ahSet = new Set();
    ahSales.forEach(s => { if (s.id) ahSet.add(s.id); });
    ahRaw.forEach(r => { if (r.id) ahSet.add(r.id); });
    const keepDisp = r => scope === 'all' ? true : (scope === 'off_hours' ? (ahSet.has(r.id) || isNightDispatchRow(r, d)) : (!ahSet.has(r.id) && !isNightDispatchRow(r, d)));
    const keepRec = r => scope === 'all' ? true : (scope === 'off_hours' ? isRecordOffHours(ctx, r, d) : !isRecordOffHours(ctx, r, d));
    const keepAtt = a => {
      if (scope === 'all') return true;
      const isAbs = /absent|leave|off|sick/i.test(String((a && (a.status || a.type)) || '')) || Number((a && a.leave_days) || 0) > 0;
      const off = !isAbs && (Number((a && a.overtime_hours) || 0) > 0 || isRecordOffHours(ctx, a, d));
      return scope === 'off_hours' ? off : !off;
    };
    const effSales = (ahSales.length ? ahSales.concat(daySales) : daySales).filter(keepDisp);
    const effRaw = (ahRaw.length ? ahRaw.concat(dayRaw) : dayRaw).filter(keepDisp);
    const s = summarizeSalesList(ctx, effSales, d);
    const r = summarizeRawList(ctx, effRaw, d);
    const fxRate = Number((ctx.getLbpFxRate ? ctx.getLbpFxRate(d) : 89500) || 89500);

    let expTotal = 0, expExVat = 0, cashExp = 0, creditExp = 0, expCount = 0;
    const exps = (idx.expByDate.get(d) || []).filter(keepRec);
    const keptExpIds = new Set(exps.map(x => String(x.id || '')));
    for (let i = 0; i < exps.length; i++) {
      const x = exps[i];
      const isPend = Boolean(ctx.isPendingPriceExpense(x));
      const sgn = ctx.expenseSign(x);
      if (sgn === 0 && !isPend) continue;
      if (sgn !== 0) expCount += 1;
      const a = round2(Number(x.amount || 0) * (sgn || 1));
      expTotal += a;
      if (ctx.expenseKind(x) !== 'VAT') expExVat += a;
      const isCred = Boolean(ctx.isApCreditExpense(x));
      if (isCred) creditExp += a;
      else if (ctx.isCashExpense(x)) cashExp += a;
    }
    expTotal = round2(expTotal); expExVat = round2(expExVat); cashExp = round2(cashExp); creditExp = round2(creditExp);

    const custSet = new Set();
    effSales.forEach(t => { if (t.customer && ctx.ticketSign(t)) custSet.add(norm(t.customer)); });
    let arCollected = 0;
    (idx.rcptByDate.get(d) || []).filter(keepRec).forEach(rc => {
      if (ctx.receiptKind(rc) !== 'Settlement') return;
      arCollected += Number(rc.amount || 0) + Number(rc.discount || 0);
      if (rc.customer) custSet.add(norm(rc.customer));
    });
    arCollected = round2(arCollected);
    let apPaid = 0;
    (idx.setByDate.get(d) || []).filter(keepRec).forEach(sp => { if (ctx.settlementKind(sp) === 'Payment') apPaid += Number(sp.amount || 0) + Number(sp.discount || 0); });
    apPaid = round2(apPaid);
    let salariesPaid = 0;
    (idx.salByDate.get(d) || []).filter(keepRec).forEach(sl => { salariesPaid += salaryRowUsd(sl, fxRate); });
    salariesPaid = round2(salariesPaid);
    let extInEq = 0, extOutEq = 0;
    (idx.extByDate.get(d) || []).filter(keepRec).forEach(ex => {
      const isOut = /out|expense/i.test(String(ex.direction || ex.flow || ''));
      const lbp = Number(ex.lbp_amount || 0);
      const usd = lbp ? Number(ex.usd_amount || 0) : Number(ex.usd_amount != null ? ex.usd_amount : ex.amount || 0);
      const eqAmt = round2(usd + (lbp ? lbp / fxRate : 0));
      if (isOut) extOutEq += eqAmt; else extInEq += eqAmt;
    });
    extInEq = round2(extInEq); extOutEq = round2(extOutEq);
    let loanInEq = 0, loanOutEq = 0;
    (idx.loanByDate.get(d) || []).filter(keepRec).forEach(ln => {
      const lbp = Number(ln.lbp_amount || 0);
      const usd = Number(ln.usd_amount != null ? ln.usd_amount : (lbp ? 0 : ln.principal || 0));
      const eq = round2(usd + (lbp ? lbp / fxRate : (usd ? 0 : Number(ln.principal || 0))));
      if (/borrow/i.test(String(ln.direction || ''))) loanInEq = round2(loanInEq + eq);
      else loanOutEq = round2(loanOutEq + eq);
    });
    (idx.loanSetByDate.get(d) || []).filter(keepRec).forEach(ls => {
      const lbp = Number(ls.lbp_amount || 0);
      const usd = lbp ? Number(ls.usd_amount || 0) : Number(ls.amount || 0);
      const eq = round2(usd + (lbp ? lbp / fxRate : 0));
      if (/inflow|drawdown/i.test(String(ls.method || ls.type || ''))) loanInEq = round2(loanInEq + eq);
      else loanOutEq = round2(loanOutEq + eq);
    });
    const operatingProfit = round2(s.grossExVat - (r.totalCost + expExVat + salariesPaid + s.commUsd));
    const netCashFlow = round2(round2(s.cashNet + arCollected + extInEq + loanInEq) - round2(cashExp + apPaid + salariesPaid + extOutEq + loanOutEq));

    let dieselIssuedL = 0, ownTrips = 0, haulerTrips = 0, otHours = 0, otStaff = 0;
    const fuels = (idx.fuelByDate.get(d) || []).filter(keepRec);
    fuels.forEach(fl => {
      const itemStr = String(fl.item || fl.fuel_type || 'Diesel');
      if (ctx.isDieselTankRefillIntake(fl) || /grease/i.test(itemStr)) return;
      if (/diesel|mazout/i.test(itemStr)) dieselIssuedL += Number(fl.litres || 0);
    });
    effSales.concat(effRaw).forEach(t => {
      if (t.transport_by === 'Company fleet') ownTrips += 1;
      else if (t.truck) haulerTrips += 1;
    });
    (idx.attByDate.get(d) || []).filter(keepAtt).forEach(a => {
      const oth = Number(a.overtime_hours || 0);
      if (oth > 0) { otHours += oth; otStaff += 1; }
    });
    const expItemsAll = idx.expItemsByDate.get(d) || [];
    const expItemLines = scope === 'all' ? expItemsAll.length : expItemsAll.filter(it => keptExpIds.has(String(it.expense_id || ''))).length;

    return {
      salesTtc: s.ttc,
      salesMat: round2(s.ttc - s.transRev),
      salesTrans: s.transRev,
      salesCash: s.cashTtc,
      salesCredit: s.creditTtc,
      salesLoads: s.loads,
      deliveryLoads: s.deliveryLoads,
      pickupLoads: s.pickupLoads,
      clients: custSet.size,
      avgPriceTtc: s.avgPriceTtc,
      salesExVat: s.grossExVat,
      rawTotal: r.totalCost,
      rawMat: r.matCost,
      rawHaul: r.haulCost,
      rawLoads: r.loads,
      afterRaw: round2(s.grossExVat - r.totalCost),
      expTotal,
      expCash: cashExp,
      expCredit: creditExp,
      expCount,
      expItemLines,
      costsBelowRaw: round2(expExVat + salariesPaid + s.commUsd),
      operatingProfit,
      cashSalesReceipts: round2(s.cashNet + arCollected),
      extIn: extInEq,
      extOut: extOutEq,
      paidOut: round2(apPaid + cashExp + salariesPaid),
      netCashFlow,
      dieselIssuedL: round2(dieselIssuedL),
      fuelFills: fuels.length,
      otHours: round2(otHours),
      otStaff,
      otLoads: s.otLoads,
      ownTrips,
      haulerTrips
    };
  }

  // Average of computeDayFigures over prior days (no after-hours borrowing, as for the 7-day sales benchmark).
  // Days that sold no measured volume do not pull the average price down. Null with fewer than 2 days.
  function averageDayFigures(ctx, idx, dates, shiftScope = 'all') {
    if (!Array.isArray(dates) || dates.length < 2) return null;
    const rows = dates.map(d => computeDayFigures(ctx, idx, d, false, shiftScope));
    const avg = {};
    Object.keys(rows[0]).forEach(k => {
      avg[k] = ctx.round2(rows.reduce((a, x) => a + Number(x[k] || 0), 0) / rows.length);
    });
    const priced = rows.filter(x => x.avgPriceTtc > 0);
    avg.avgPriceTtc = priced.length ? ctx.round2(priced.reduce((a, x) => a + x.avgPriceTtc, 0) / priced.length) : 0;
    return { days: rows.length, from: dates[0], to: dates[dates.length - 1], avg };
  }

  // Column heading of the average: says how many prior days it covers when there are fewer than 7.
  function normAvgLabel(days) {
    return ['7-Day Avg', '7-Day Avg', '2-Day Avg', '3-Day Avg', '4-Day Avg', '5-Day Avg', '6-Day Avg'][Number(days) < 7 ? Number(days) || 0 : 0];
  }

  // Percent gap of a day's figure against its usual level; null when the usual level is too small to compare.
  function normGapPct(cur, avg, floor) {
    const a = Number(avg);
    const c = Number(cur);
    if (!Number.isFinite(a) || !Number.isFinite(c) || Math.abs(a) < (floor || 1)) return null;
    return Math.round(((c - a) / Math.abs(a)) * 100);
  }

  function buildDayModel(ctx) {
    const { STATE, round2, norm } = ctx;
    const idx = getDailyTxIndex(ctx);
    const targetDate = resolveTargetDate(ctx, idx);
    const yestDate = shiftIsoDays(targetDate, -1);
    const includeAh = STATE.dailyOpsIncludeAfterHours !== false;
    const shiftScope = normalizeShiftScope(STATE.dailyOpsShiftScope);
    const overnightBridge = Boolean(shiftScope === 'off_hours' && STATE.dailyOpsOvernightBridge);
    const fxRate = Number((ctx.getLbpFxRate ? ctx.getLbpFxRate(targetDate) : 89500) || 89500);

    const extractRecClockMin = r => {
      if (!r || typeof r !== 'object') return null;
      const raw = String(r.time || r.shift_time || r.in_time || r.out_time || r.created_time || '').trim();
      let hm = /^([01]?\d|2[0-3]):([0-5]\d)/.exec(raw);
      if (!hm) {
        const ts = String(r.timestamp || r.created_at || '');
        const mTs = /T([01]?\d|2[0-3]):([0-5]\d)/.exec(ts);
        if (mTs) hm = mTs;
      }
      return hm ? (Number(hm[1]) * 60 + Number(hm[2])) : null;
    };
    const isBridgePmRec = (r, legDate) => {
      if (!r) return false;
      if (isAfterHoursTicket(r)) return true;
      const min = extractRecClockMin(r);
      if (min == null) return false;
      const win = resolveDopsDaytimeWindow(ctx, r.company || 'WTC', legDate);
      return min >= win.endMin;
    };
    const isBridgeAmRec = (r, legDate) => {
      if (!r) return false;
      const min = extractRecClockMin(r);
      if (min == null) return false;
      const win = resolveDopsDaytimeWindow(ctx, r.company || 'WTC', legDate);
      return min < win.startMin;
    };
    const dedupeByRecId = (arr, tag = 'r') => {
      const seen = new Set();
      const out = [];
      for (let i = 0; i < (arr || []).length; i++) {
        const r = arr[i];
        if (!r) continue;
        const k = r.id ? `${tag}:${r.id}` : `${tag}:i:${i}:${txDateOf(r) || ''}:${r.time || ''}`;
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(r);
      }
      return out;
    };
    const pickScopedBucket = (byDateMap, tag, filterFn) => {
      if (overnightBridge) {
        const pm = (byDateMap.get(yestDate) || []).filter(r => isBridgePmRec(r, yestDate));
        const am = (byDateMap.get(targetDate) || []).filter(r => isBridgeAmRec(r, targetDate));
        return dedupeByRecId(pm.concat(am), tag);
      }
      const list = byDateMap.get(targetDate) || [];
      return filterFn ? list.filter(filterFn) : list;
    };

    const daySales = idx.salesByDate.get(targetDate) || [];
    const ahSalesAll = (idx.salesByDate.get(yestDate) || []).filter(isAfterHoursTicket);
    const dayRaw = idx.rawByDate.get(targetDate) || [];
    const ahRawAll = (idx.rawByDate.get(yestDate) || []).filter(isAfterHoursTicket);

    const effSalesAll = includeAh && ahSalesAll.length ? ahSalesAll.concat(daySales) : daySales;
    const effRawAll = includeAh && ahRawAll.length ? ahRawAll.concat(dayRaw) : dayRaw;

    const ahIdSet = new Set();
    ahSalesAll.forEach(s => { if (s.id) ahIdSet.add(s.id); });
    ahRawAll.forEach(r => { if (r.id) ahIdSet.add(r.id); });

    const keepDispatch = r => {
      if (shiftScope === 'all') return true;
      const off = (r && r.id && ahIdSet.has(r.id)) || isNightDispatchRow(r, targetDate);
      return shiftScope === 'off_hours' ? off : !off;
    };
    const keepScopedRec = r => {
      if (shiftScope === 'all') return true;
      const off = isRecordOffHours(ctx, r, targetDate, ahIdSet);
      return shiftScope === 'off_hours' ? off : !off;
    };
    const keepScopedAtt = a => {
      if (shiftScope === 'all') return true;
      const isAbs = /absent|leave|off|sick/i.test(String((a && (a.status || a.type)) || '')) || Number((a && a.leave_days) || 0) > 0;
      const off = !isAbs && (Number((a && a.overtime_hours) || 0) > 0 || isRecordOffHours(ctx, a, targetDate));
      return shiftScope === 'off_hours' ? off : !off;
    };

    const effSales = overnightBridge
      ? dedupeByRecId(
          (idx.salesByDate.get(yestDate) || []).filter(r => isBridgePmRec(r, yestDate))
            .concat((idx.salesByDate.get(targetDate) || []).filter(r => isBridgeAmRec(r, targetDate))),
          'sales'
        )
      : effSalesAll.filter(keepDispatch);
    const effRaw = overnightBridge
      ? dedupeByRecId(
          (idx.rawByDate.get(yestDate) || []).filter(r => isBridgePmRec(r, yestDate))
            .concat((idx.rawByDate.get(targetDate) || []).filter(r => isBridgeAmRec(r, targetDate))),
          'raw'
        )
      : effRawAll.filter(keepDispatch);
    const daySalesScoped = overnightBridge
      ? (idx.salesByDate.get(targetDate) || []).filter(r => isBridgeAmRec(r, targetDate))
      : daySales.filter(r => shiftScope === 'all' ? true : (shiftScope === 'off_hours' ? isNightDispatchRow(r, targetDate) : !isNightDispatchRow(r, targetDate)));
    const dayRawScoped = overnightBridge
      ? (idx.rawByDate.get(targetDate) || []).filter(r => isBridgeAmRec(r, targetDate))
      : dayRaw.filter(r => shiftScope === 'all' ? true : (shiftScope === 'off_hours' ? isNightDispatchRow(r, targetDate) : !isNightDispatchRow(r, targetDate)));
    const ahSalesScoped = overnightBridge
      ? (idx.salesByDate.get(yestDate) || []).filter(s => isBridgePmRec(s, yestDate) && ahIdSet.has(s.id))
      : effSales.filter(s => ahIdSet.has(s.id));
    const ahRawScoped = overnightBridge
      ? (idx.rawByDate.get(yestDate) || []).filter(r => isBridgePmRec(r, yestDate) && ahIdSet.has(r.id))
      : effRaw.filter(r => ahIdSet.has(r.id));

    const salesSum = summarizeSalesList(ctx, effSales, targetDate);
    const salesTodayOnly = summarizeSalesList(ctx, daySalesScoped, targetDate);
    const salesAhSum = summarizeSalesList(ctx, ahSalesScoped, yestDate);
    const salesSumAll = summarizeSalesList(ctx, effSalesAll, targetDate);
    const offHoursSalesList = effSalesAll.filter(r => (r && r.id && ahIdSet.has(r.id)) || isNightDispatchRow(r, targetDate));
    const offHoursSalesSum = summarizeSalesList(ctx, offHoursSalesList, targetDate);

    const rawSum = summarizeRawList(ctx, effRaw, targetDate);
    const rawTodayOnly = summarizeRawList(ctx, dayRawScoped, targetDate);
    const rawAhSum = summarizeRawList(ctx, ahRawScoped, yestDate);
    const rawSumAll = summarizeRawList(ctx, effRawAll, targetDate);
    const offHoursRawList = effRawAll.filter(r => (r && r.id && ahIdSet.has(r.id)) || isNightDispatchRow(r, targetDate));
    const offHoursRawSum = summarizeRawList(ctx, offHoursRawList, targetDate);

    const fullNightOpsCount = salesSumAll.nightLoads + rawSumAll.nightLoads;
    const ahAvailableCount = ahSalesAll.length + ahRawAll.length;
    const ahAvailableUsd = round2(summarizeSalesList(ctx, ahSalesAll, yestDate).ttc + summarizeRawList(ctx, ahRawAll, yestDate).totalCost);

    // ---- 1. PRICE AGREEMENTS, RATE COMPLIANCE, VAT INVOICES, CREDIT TERMS & JV ----
    const dayPriceRules = shiftScope === 'off_hours' ? [] : (idx.priceRulesByDate.get(targetDate) || []);
    const dayCreditTerms = shiftScope === 'off_hours' ? [] : (idx.creditTermsByDate.get(targetDate) || []);
    const dayOtRates = shiftScope === 'off_hours' ? [] : (idx.otRatesByDate.get(targetDate) || []);
    const dayVatInvoices = pickScopedBucket(idx.vatInvByDate, 'vat_inv', keepScopedRec);
    const dayJvDists = shiftScope === 'off_hours' ? [] : (idx.jvDistByDate.get(targetDate) || []);
    const dayFxRates = shiftScope === 'off_hours' ? [] : (idx.fxRateByDate.get(targetDate) || []);
    const dayVatRates = shiftScope === 'off_hours' ? [] : (idx.vatRateByDate.get(targetDate) || []);

    // Trailing 7-day agreements (for context when 0 new rules today)
    const weekAgoIso = shiftIsoDays(targetDate, -7);
    const recentWeekRules = [];
    for (let dStep = 1; dStep <= 7; dStep++) {
      const pd = shiftIsoDays(targetDate, -dStep);
      const rArr = idx.priceRulesByDate.get(pd) || [];
      for (let k = 0; k < rArr.length; k++) {
        if (recentWeekRules.length < 6 && !dayPriceRules.includes(rArr[k])) recentWeekRules.push(rArr[k]);
      }
    }

    // Audit every effective Sales Ticket against customer+product price_rules
    let agreedSalesLoads = 0, spotSalesLoads = 0, belowAgreedLoads = 0, lapsedSalesLoads = 0, belowShortfallUsd = 0;
    const auditPairMap = new Map();
    const activeRulesUsedMap = new Map();
    const belowTicketEvents = [];

    for (let i = 0; i < effSales.length; i++) {
      const t = effSales[i];
      if (!t || ctx.ticketSign(t) !== 1) continue;
      const qty = Number(t.qty || ctx.ticketMeters(t) || 0);
      const up = Number(t.unit_price || 0);
      const txD = txDateOf(t) || targetDate;
      const pk = `${norm(t.company)}|${norm(t.customer)}|${norm(t.product)}`;
      const allCand = (t.customer && t.product) ? idx.custProdRules.get(pk) : null;

      let status = 'Spot';
      let agreedRate = null;
      let matchedRule = null;
      let shortfall = 0;

      if (allCand && allCand.length && up > 0 && qty > 0) {
        const isPickup = /pickup/i.test(String(t.sale_type || ''));
        const typeCand = allCand.filter(r => {
          const rt = String(r.rule_type || '').toLowerCase();
          return isPickup ? !rt.includes('delivery') : !rt.includes('pickup');
        });
        const pool1 = typeCand.length ? typeCand : allCand;
        const tSite = norm(t.site);
        const exactSite = tSite ? pool1.filter(r => norm(r.site) === tSite) : [];
        const blankSite = pool1.filter(r => !norm(r.site));
        const cand = exactSite.length ? exactSite : (blankSite.length ? blankSite : pool1);

        const actOnDate = cand.filter(r => {
          const s0 = r.start_date ? String(r.start_date).slice(0, 10) : '1900-01-01';
          const e0 = r.end_date ? String(r.end_date).slice(0, 10) : '9999-12-31';
          return s0 <= txD && txD <= e0;
        });

        if (actOnDate.length) {
          let minRule = actOnDate[0];
          let minAg = Number(minRule.unit_price ?? minRule.price ?? 0);
          for (let j = 1; j < actOnDate.length; j++) {
            const rp = Number(actOnDate[j].unit_price ?? actOnDate[j].price ?? 0);
            if (rp > 0 && rp < minAg) { minAg = rp; minRule = actOnDate[j]; }
          }
          agreedRate = minAg;
          matchedRule = minRule;
          if (up + 0.01 < minAg) {
            status = 'Below Rate';
            shortfall = round2((minAg - up) * qty);
            belowAgreedLoads += 1;
            belowShortfallUsd = round2(belowShortfallUsd + shortfall);
            belowTicketEvents.push({
              ticket: t,
              rule: minRule,
              soldPrice: up,
              agreedPrice: minAg,
              shortfall
            });
          } else {
            status = 'Agreed';
            agreedSalesLoads += 1;
          }
          if (minRule && minRule.id) {
            let ru = activeRulesUsedMap.get(minRule.id);
            if (!ru) {
              ru = { rule: minRule, loads: 0, revTtc: 0 };
              activeRulesUsedMap.set(minRule.id, ru);
            }
            ru.loads += 1;
            ru.revTtc = round2(ru.revTtc + Number(t.total_ttc != null ? t.total_ttc : t.total || 0));
          }
        } else {
          const endedBefore = cand.filter(r => r.end_date && String(r.end_date).slice(0, 10) < txD);
          if (endedBefore.length) {
            status = 'Lapsed';
            lapsedSalesLoads += 1;
            agreedRate = Number(endedBefore[endedBefore.length - 1].unit_price ?? endedBefore[endedBefore.length - 1].price ?? 0);
            matchedRule = endedBefore[endedBefore.length - 1];
          } else {
            spotSalesLoads += 1;
          }
        }
      } else {
        spotSalesLoads += 1;
      }

      const pairKey = `${pk}|${status}`;
      let ap = auditPairMap.get(pairKey);
      if (!ap) {
        ap = {
          company: t.company || 'WTC',
          customer: t.customer || 'Walk-in',
          product: t.product || '-',
          uom: t.uom || 'm³',
          loads: 0,
          qty: 0,
          billedAvg: 0,
          billedSum: 0,
          agreedRate,
          status,
          shortfall: 0,
          sampleTicketId: t.id,
          ruleId: matchedRule ? matchedRule.id : '',
          items: []
        };
        auditPairMap.set(pairKey, ap);
      }
      ap.loads += 1;
      ap.qty = round2(ap.qty + qty);
      ap.billedSum += up * (qty || 1);
      ap.billedAvg = ap.qty > 0 ? round2(ap.billedSum / ap.qty) : up;
      ap.shortfall = round2(ap.shortfall + shortfall);
      ap.items.push({ ticket: t, qty, up, shortfall });
    }

    // Track Quarry rate agreements used today as well
    let agreedRawLoads = 0;
    for (let i = 0; i < effRaw.length; i++) {
      const r = effRaw[i];
      const txD = txDateOf(r) || targetDate;
      const qk = `${norm(r.company)}|${norm(r.site)}|${norm(r.product)}`;
      const pRules = (idx.quarryPurchRules.get(qk) || []).filter(pr => {
        const s0 = pr.start_date ? String(pr.start_date).slice(0, 10) : '1900-01-01';
        const e0 = pr.end_date ? String(pr.end_date).slice(0, 10) : '9999-12-31';
        return s0 <= txD && txD <= e0;
      });
      if (pRules.length) {
        agreedRawLoads += 1;
        const mr = pRules[0];
        if (mr && mr.id) {
          let ru = activeRulesUsedMap.get(mr.id);
          if (!ru) {
            ru = { rule: mr, loads: 0, revTtc: 0 };
            activeRulesUsedMap.set(mr.id, ru);
          }
          ru.loads += 1;
          ru.revTtc = round2(ru.revTtc + Number(r.total != null ? r.total : (Number(r.cost || 0) + Number(r.trans_cost || 0))));
        }
      }
    }

    const activeRulesUsed = Array.from(activeRulesUsedMap.values()).sort((a, b) => b.loads - a.loads || b.revTtc - a.revTtc);
    const rateAuditRows = Array.from(auditPairMap.values()).sort((a, b) => {
      const rank = s => (s === 'Below Rate' ? 0 : s === 'Lapsed' ? 1 : s === 'Agreed' ? 2 : 3);
      return rank(a.status) - rank(b.status) || b.loads - a.loads;
    });

    let vatBilledTodayTtc = 0, vatBilledTodayTax = 0;
    dayVatInvoices.forEach(vi => {
      vatBilledTodayTtc += Number(vi.total_ttc || 0);
      vatBilledTodayTax += Number(vi.vat_amount || 0);
    });
    vatBilledTodayTtc = round2(vatBilledTodayTtc);
    vatBilledTodayTax = round2(vatBilledTodayTax);

    let jvDistTodayUsd = 0;
    dayJvDists.forEach(jv => { jvDistTodayUsd += Number(jv.amount || jv.total || 0); });
    jvDistTodayUsd = round2(jvDistTodayUsd);

    const newPoliciesCount = dayPriceRules.length + dayCreditTerms.length + dayOtRates.length;

    // ---- 2. EXPENSES, SPARE PARTS & WAREHOUSE MOVEMENTS ----
    const dayExps = pickScopedBucket(idx.expByDate, 'expenses', keepScopedRec);
    const keptExpIdSet = new Set(dayExps.map(x => String(x.id || '')));
    const dayExpItemsAll = overnightBridge
      ? dedupeByRecId((idx.expItemsByDate.get(yestDate) || []).concat(idx.expItemsByDate.get(targetDate) || []), 'exp_it')
      : (idx.expItemsByDate.get(targetDate) || []);
    const dayExpItems = (shiftScope === 'all' && !overnightBridge) ? dayExpItemsAll : dayExpItemsAll.filter(it => keptExpIdSet.has(String(it.expense_id || '')));
    const dayWhMoves = pickScopedBucket(idx.whByDate, 'wh_moves', keepScopedRec);
    const expItemsByBill = new Map();
    for (let i = 0; i < dayExpItems.length; i++) {
      const it = dayExpItems[i];
      const eid = String(it.expense_id || '');
      if (!eid) continue;
      let arr = expItemsByBill.get(eid);
      if (!arr) { arr = []; expItemsByBill.set(eid, arr); }
      arr.push(it);
    }
    let expTotal = 0, expExVat = 0, cashExp = 0, creditExp = 0, cashExpLbp = 0, expCount = 0;
    const pendingExps = [];
    const expCatMap = new Map();
    const expenseBillRows = [];
    for (let i = 0; i < dayExps.length; i++) {
      const x = dayExps[i];
      const isPend = Boolean(ctx.isPendingPriceExpense(x));
      if (isPend) pendingExps.push(x);
      const sgn = ctx.expenseSign(x);
      if (sgn === 0 && !isPend) continue;
      if (sgn !== 0) expCount += 1;
      const a = round2(Number(x.amount || 0) * (sgn || 1));
      expTotal += a;
      // A VAT line is not a cost of the day: it stays out of the profit figure and out of the cost breakdown.
      const isVatKind = ctx.expenseKind(x) === 'VAT';
      if (!isVatKind) expExVat += a;
      const isCred = Boolean(ctx.isApCreditExpense(x));
      const isCash = !isCred && Boolean(ctx.isCashExpense(x));
      if (isCred) creditExp += a;
      else if (isCash) {
        cashExp += a;
        cashExpLbp += Number(x.lbp_amount || 0) * (sgn || 1);
      }
      const catLbl = [x.category, x.subcategory].filter(Boolean).join(' · ') || 'General Expense';
      const ck = norm(catLbl);
      let cur = expCatMap.get(ck);
      if (!cur) {
        cur = { key: ck, label: catLbl, category: x.category || 'General', subcategory: x.subcategory || '', hasBoth: Boolean(x.category && x.subcategory), count: 0, method: x.method || 'Cash', amount: 0, exVat: 0, costCount: 0, pending: 0, repShiftCount: 0, repShiftDates: [], bills: [], sampleId: x.id };
        expCatMap.set(ck, cur);
      }
      cur.count += 1;
      if (isPend) cur.pending += 1;
      cur.amount = round2(cur.amount + a);
      if (!isVatKind) {
        cur.exVat = round2(cur.exVat + a);
        cur.costCount += 1;
      }
      const xTxDate = txDateOf(x) || targetDate;
      const xRepDate = repDateOf(x);
      const xShifted = Boolean(xRepDate && xRepDate !== xTxDate);
      if (xShifted) {
        cur.repShiftCount += 1;
        if (!cur.repShiftDates.includes(xRepDate)) cur.repShiftDates.push(xRepDate);
      }

      const linkedItems = expItemsByBill.get(String(x.id || '')) || [];
      const cleanDesc = safeNotes(ctx, x.notes || x.description);
      const itemNames = linkedItems.map(li => li.item_name || li.subcategory).filter(Boolean);
      const eqTarget = x.equipment || (linkedItems[0] && (linkedItems[0].target_equipment || linkedItems[0].warehouse_location)) || '';
      const billItem = {
        id: x.id,
        invoice: x.invoice || x.reference || '',
        company: x.company || 'WTC',
        supplier: x.supplier || x.category || 'Expense',
        noSupplier: !String(x.supplier || '').trim(),
        category: x.category || 'General',
        subcategory: x.subcategory || '',
        catLabel: catLbl,
        equipment: eqTarget,
        notes: cleanDesc,
        itemsCount: linkedItems.length || Number(x.qty || 1),
        itemNames,
        method: isPend ? 'Pending' : (isCred ? 'Credit' : (x.method || 'Cash')),
        isCredit: isCred,
        isCash,
        isPending: isPend,
        isVat: isVatKind,
        txDate: xTxDate,
        repDate: xRepDate,
        isRepShifted: xShifted,
        amount: a,
        lbpAmount: Math.round(Number(x.lbp_amount || 0) * (sgn || 1))
      };
      cur.bills.push(billItem);
      expenseBillRows.push(billItem);
    }
    expTotal = round2(expTotal);
    expExVat = round2(expExVat);
    cashExp = round2(cashExp);
    creditExp = round2(creditExp);
    const expCategoryRows = Array.from(expCatMap.values()).sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
    expenseBillRows.sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));

    let whStockedItems = 0, whAllocatedItems = 0;
    dayExpItems.forEach(it => {
      if (/warehouse|stock/i.test(String(it.allocation_mode || '')) || it.warehouse_location) whStockedItems += 1;
      else whAllocatedItems += 1;
    });
    let whMoveInCount = 0, whMoveOutCount = 0;
    dayWhMoves.forEach(wm => {
      const q = Number(wm.qty_delta != null ? wm.qty_delta : wm.qty || 0);
      if (/out|issue|consume/i.test(String(wm.movement_type || wm.direction || '')) || q < 0) whMoveOutCount += 1;
      else whMoveInCount += 1;
    });

    // ---- 3. TREASURY: AR, AP, SALARIES, EXTERNAL TRANSACTIONS, FX CONVERSIONS & LOANS ----
    const dayRcpts = pickScopedBucket(idx.rcptByDate, 'receipts', keepScopedRec);
    let arCollected = 0, arDiscUsd = 0, arRcptCount = 0;
    for (let i = 0; i < dayRcpts.length; i++) {
      const r = dayRcpts[i];
      if (ctx.receiptKind(r) === 'Settlement') {
        arCollected += Number(r.amount || 0) + Number(r.discount || 0);
        arDiscUsd += Math.max(0, Number(r.discount || 0));
        arRcptCount += 1;
      }
    }
    arCollected = round2(arCollected);
    arDiscUsd = round2(arDiscUsd);

    const daySets = pickScopedBucket(idx.setByDate, 'settlements', keepScopedRec);
    let apPaid = 0, apDiscUsd = 0, apSetCount = 0;
    for (let i = 0; i < daySets.length; i++) {
      const sp = daySets[i];
      if (ctx.settlementKind(sp) === 'Payment') {
        apPaid += Number(sp.amount || 0) + Number(sp.discount || 0);
        apDiscUsd += Math.max(0, Number(sp.discount || 0));
        apSetCount += 1;
      }
    }
    apPaid = round2(apPaid);
    apDiscUsd = round2(apDiscUsd);

    const daySals = pickScopedBucket(idx.salByDate, 'salaries', keepScopedRec);
    let salariesPaid = 0, salariesLbp = 0;
    for (let i = 0; i < daySals.length; i++) {
      const s = daySals[i];
      const lbp = Number(s.lbp_amount || 0);
      salariesPaid += salaryRowUsd(s, fxRate);
      salariesLbp += lbp;
    }
    salariesPaid = round2(salariesPaid);

    // External Movements (Inflow vs Outflow, USD + LBP, Counterparties & Notes)
    const dayExts = pickScopedBucket(idx.extByDate, 'ext_moves', keepScopedRec);
    let extInUsd = 0, extInLbp = 0, extInEq = 0, extInCount = 0;
    let extOutUsd = 0, extOutLbp = 0, extOutEq = 0, extOutCount = 0;
    const extItems = [];
    for (let i = 0; i < dayExts.length; i++) {
      const ex = dayExts[i];
      const isOut = /out|expense/i.test(String(ex.direction || ex.flow || ''));
      const lbp = Number(ex.lbp_amount || 0);
      const usd = lbp ? Number(ex.usd_amount || 0) : Number(ex.usd_amount != null ? ex.usd_amount : ex.amount || 0);
      const eqAmt = round2(usd + (lbp ? lbp / fxRate : 0));
      if (isOut) {
        extOutUsd += usd;
        extOutLbp += lbp;
        extOutEq += eqAmt;
        extOutCount += 1;
      } else {
        extInUsd += usd;
        extInLbp += lbp;
        extInEq += eqAmt;
        extInCount += 1;
      }
      extItems.push({
        row: ex,
        id: ex.id,
        company: ex.company || 'WTC',
        isOut,
        counterparty: ex.counterparty || (isOut ? 'External Outflow' : 'External Inflow'),
        noParty: !String(ex.counterparty || '').trim(),
        kind: ex.kind || 'External',
        txDate: txDateOf(ex),
        repDate: repDateOf(ex),
        isRepShifted: hasRepShift(ex),
        usd: round2(usd),
        lbp: Math.round(lbp),
        eqAmt,
        notes: safeNotes(ctx, ex.notes)
      });
    }
    extInUsd = round2(extInUsd);
    extOutUsd = round2(extOutUsd);
    extInEq = round2(extInEq);
    extOutEq = round2(extOutEq);
    extItems.sort((a, b) => b.eqAmt - a.eqAmt);

    // FX Conversions (USD to LBP & LBP to USD)
    const dayConvs = pickScopedBucket(idx.convByDate, 'conversions', keepScopedRec);
    let u2lCount = 0, u2lUsd = 0, u2lLbp = 0;
    let l2uCount = 0, l2uUsd = 0, l2uLbp = 0;
    const convItems = [];
    for (let i = 0; i < dayConvs.length; i++) {
      const cv = dayConvs[i];
      const d = evalConversion(ctx, cv, fxRate);
      if (d.u2l) {
        u2lCount += 1;
        u2lUsd = round2(u2lUsd + d.usdMag);
        u2lLbp += d.lbpMag;
      } else {
        l2uCount += 1;
        l2uUsd = round2(l2uUsd + d.usdMag);
        l2uLbp += d.lbpMag;
      }
      convItems.push({
        row: cv,
        id: cv.id,
        company: cv.company || 'WTC',
        u2l: d.u2l,
        dirLabel: d.u2l ? 'USD to LBP' : 'LBP to USD',
        usdMag: d.usdMag,
        lbpMag: d.lbpMag,
        rate: Math.round(d.rate || fxRate),
        spreadPct: fxRate > 0 ? round2(((d.rate - fxRate) / fxRate) * 100) : 0,
        notes: safeNotes(ctx, cv.notes)
      });
    }
    const totConvUsd = round2(u2lUsd + l2uUsd);
    const totConvLbp = u2lLbp + l2uLbp;
    const avgConvRate = totConvUsd > 0 && totConvLbp > 0 ? Math.round(totConvLbp / totConvUsd) : Math.round(fxRate);

    // Loans Opened Today & Loan Settlements Today
    const dayLoans = pickScopedBucket(idx.loanByDate, 'loans', keepScopedRec);
    const dayLoanSets = pickScopedBucket(idx.loanSetByDate, 'loan_sets', keepScopedRec);
    let loanInEq = 0, loanOutEq = 0;
    const loanEvents = [];
    dayLoans.forEach(ln => {
      const isBorrow = /borrow/i.test(String(ln.direction || ''));
      const lbp = Number(ln.lbp_amount || 0);
      const usd = Number(ln.usd_amount != null ? ln.usd_amount : (lbp ? 0 : ln.principal || 0));
      const eq = round2(usd + (lbp ? lbp / fxRate : (usd ? 0 : Number(ln.principal || 0))));
      if (isBorrow) loanInEq = round2(loanInEq + eq);
      else loanOutEq = round2(loanOutEq + eq);
      loanEvents.push({
        rkey: 'loans',
        id: ln.id,
        company: ln.company || 'WTC',
        badge: isBorrow ? 'Loan Borrowed' : 'Loan Lent',
        isInflow: isBorrow,
        party: ln.counterparty || ln.lender || 'Partner',
        noParty: !String(ln.counterparty || ln.lender || '').trim(),
        usd: round2(usd || (!lbp ? eq : 0)),
        lbp: Math.round(lbp),
        eqAmt: eq,
        notes: safeNotes(ctx, ln.notes)
      });
    });
    dayLoanSets.forEach(ls => {
      const isIn = /inflow|drawdown/i.test(String(ls.method || ls.type || ''));
      const lbp = Number(ls.lbp_amount || 0);
      const usd = lbp ? Number(ls.usd_amount || 0) : Number(ls.amount || 0);
      const eq = round2(usd + (lbp ? lbp / fxRate : 0));
      if (isIn) loanInEq = round2(loanInEq + eq);
      else loanOutEq = round2(loanOutEq + eq);
      loanEvents.push({
        rkey: 'loan_settlements',
        id: ls.id,
        company: ls.company || 'WTC',
        badge: isIn ? 'Repay In' : 'Repay Out',
        isInflow: isIn,
        party: ls.counterparty || ls.borrower || 'Partner',
        noParty: !String(ls.counterparty || ls.borrower || '').trim(),
        usd: round2(usd),
        lbp: Math.round(lbp),
        eqAmt: eq,
        notes: safeNotes(ctx, ls.notes)
      });
    });

    // Day Profit & Complete Cash Waterfall (USD-equivalent across USD + LBP)
    const grossMargin = round2(salesSum.netMat - rawSum.totalCost);
    const gmPct = salesSum.netMat > 0 ? grossMargin / salesSum.netMat : 0;
    const operatingProfit = round2(salesSum.grossExVat - (rawSum.totalCost + expExVat + salariesPaid + salesSum.commUsd));
    const opMarginPct = salesSum.grossExVat > 0 ? operatingProfit / salesSum.grossExVat : 0;

    const cashInflow = round2(salesSum.cashNet + arCollected + extInEq + loanInEq);
    const cashOutflow = round2(cashExp + apPaid + salariesPaid + extOutEq + loanOutEq);
    const netCashFlow = round2(cashInflow - cashOutflow);

    const liveKpi = ctx.getKPI ? ctx.getKPI() : {};
    const liveTillUsd = Number(liveKpi.cash_till_usd != null ? liveKpi.cash_till_usd : (liveKpi.cash_till || 0));
    const liveTillLbp = Number(liveKpi.cash_till_lbp || 0);
    const datedTill = typeof ctx.computeTillAtDate === 'function' ? ctx.computeTillAtDate(ctx.STATE.company, targetDate) : null;
    const tillUsd = (datedTill && datedTill.tracked && datedTill.usd != null)
      ? Number(datedTill.usd)
      : (datedTill && !datedTill.tracked ? null : liveTillUsd);
    const tillLbp = (datedTill && datedTill.tracked && datedTill.lbp != null)
      ? Number(datedTill.lbp)
      : (datedTill && !datedTill.tracked ? 0 : liveTillLbp);
    const tillIsDated = Boolean(datedTill ? datedTill.isDated : (targetDate && ctx.todayISO && targetDate < ctx.todayISO()));

    // ---- 4. PLANT, DIESEL, MAINTENANCE, ONBOARDING & WORKFORCE ----
    const dayFuels = pickScopedBucket(idx.fuelByDate, 'fuel', keepScopedRec);
    const dayMalfs = pickScopedBucket(idx.malfByDate, 'malf', keepScopedRec);
    const dayDefects = pickScopedBucket(idx.defByDate, 'defects', keepScopedRec);
    const dayRepairs = pickScopedBucket(idx.repByDate, 'repairs', keepScopedRec);
    const dayOilLogs = pickScopedBucket(idx.oilByDate, 'oil_logs', keepScopedRec);
    const dayPartMoves = pickScopedBucket(idx.partByDate, 'part_moves', keepScopedRec);
    const dayCoEquip = (shiftScope === 'off_hours' || overnightBridge) ? [] : (idx.coEqByDate.get(targetDate) || []);
    const dayAdjWins = (shiftScope === 'off_hours' || overnightBridge) ? [] : (idx.adjWinByDate.get(targetDate) || []);
    const dayEmps = (shiftScope === 'off_hours' || overnightBridge) ? [] : (idx.empByDate.get(targetDate) || []);
    const dayLogAllows = (shiftScope === 'off_hours' || overnightBridge) ? [] : (idx.logAllowByDate.get(targetDate) || []);
    const dayFlEntries = (shiftScope === 'off_hours' || overnightBridge) ? [] : (idx.flEntryByDate.get(targetDate) || []);
    const dayFlPays = pickScopedBucket(idx.flPayByDate, 'fl_pays', keepScopedRec);
    const untimedHiddenCount = (shiftScope === 'off_hours' && !overnightBridge)
      ? Math.max(0,
        ((idx.expByDate.get(targetDate) || []).length - dayExps.length)
        + ((idx.rcptByDate.get(targetDate) || []).length - dayRcpts.length)
        + ((idx.setByDate.get(targetDate) || []).length - daySets.length)
        + ((idx.salByDate.get(targetDate) || []).length - daySals.length)
        + ((idx.extByDate.get(targetDate) || []).length - dayExts.length)
        + ((idx.convByDate.get(targetDate) || []).length - dayConvs.length)
        + ((idx.loanByDate.get(targetDate) || []).length - dayLoans.length)
        + ((idx.loanSetByDate.get(targetDate) || []).length - dayLoanSets.length)
        + ((idx.fuelByDate.get(targetDate) || []).length - dayFuels.length))
      : 0;
    const rawRegAdds = shiftScope === 'off_hours' ? [] : (idx.regAdditionsByDate.get(targetDate) || []);
    const seenStaffOnboard = new Map();
    const dayRegAdds = [];
    for (let i = 0; i < rawRegAdds.length; i++) {
      const ad = rawRegAdds[i];
      const desc = describeRegAddition(ad);
      const enriched = Object.assign({}, ad, {
        cleanName: desc.name,
        cleanSub: desc.sub,
        cleanLabel: desc.label
      });
      if (ad.rkey === 'staff_members' || ad.rkey === 'staff_assignments') {
        const sk = norm(desc.name);
        if (sk && seenStaffOnboard.has(sk)) {
          const prev = seenStaffOnboard.get(sk);
          if (ad.rkey === 'staff_assignments' && desc.sub && desc.sub !== 'Staff Member' && !prev.cleanSub.includes(desc.sub)) {
            prev.cleanSub = desc.sub;
          }
          if (ad.rkey === 'staff_members') {
            prev.label = 'New Staff';
            prev.cleanLabel = 'New Staff';
            prev.rkey = 'staff_members';
            prev.row = ad.row;
          }
          continue;
        }
        if (sk) seenStaffOnboard.set(sk, enriched);
      }
      dayRegAdds.push(enriched);
    }

    let dieselIssuedL = 0, dieselBoughtL = 0, lubeL = 0, greaseKg = 0;
    const activeTruckSet = new Set();
    const activeStaffSet = new Set();
    const driverTripsByNorm = new Map();
    let companyFleetTrips = 0, haulerTrips = 0;

    effSales.forEach(s => {
      if (s.truck) activeTruckSet.add(norm(s.truck));
      if (s.transport_by === 'Company fleet') {
        companyFleetTrips += 1;
        if (s.driver) {
          const dk = norm(s.driver);
          activeStaffSet.add(dk);
          driverTripsByNorm.set(dk, (driverTripsByNorm.get(dk) || 0) + 1);
        }
      } else if (s.truck) {
        haulerTrips += 1;
      }
    });
    effRaw.forEach(r => {
      if (r.truck) activeTruckSet.add(norm(r.truck));
      if (r.transport_by === 'Company fleet') {
        companyFleetTrips += 1;
        if (r.driver) {
          const dk = norm(r.driver);
          activeStaffSet.add(dk);
          driverTripsByNorm.set(dk, (driverTripsByNorm.get(dk) || 0) + 1);
        }
      } else if (r.truck) {
        haulerTrips += 1;
      }
    });
    dayExps.forEach(x => {
      if (ctx.isBulkDieselExpense(x)) dieselBoughtL += Number(x.qty || 0) * ctx.expenseSign(x);
    });
    dayFuels.forEach(fl => {
      if (fl.equipment) activeTruckSet.add(norm(fl.equipment));
      if (fl.driver) activeStaffSet.add(norm(fl.driver));
      const itemStr = String(fl.item || fl.fuel_type || 'Diesel');
      const q = Number(fl.litres || 0);
      if (ctx.isDieselTankRefillIntake(fl)) dieselBoughtL += q;
      else if (/grease/i.test(itemStr)) greaseKg += q;
      else if (/diesel|mazout/i.test(itemStr)) dieselIssuedL += q;
      else lubeL += q;
    });

    let malfNetL = 0;
    dayMalfs.forEach(m => { malfNetL += Number(m.litres || 0); });
    malfNetL = round2(malfNetL);

    const dayAtt = overnightBridge
      ? dedupeByRecId(
          (idx.attByDate.get(yestDate) || []).filter(a => {
            const isAbs = /absent|leave|off|sick/i.test(String((a && (a.status || a.type)) || '')) || Number((a && a.leave_days) || 0) > 0;
            return !isAbs && isBridgePmRec(a, yestDate);
          }).concat((idx.attByDate.get(targetDate) || []).filter(a => {
            const isAbs = /absent|leave|off|sick/i.test(String((a && (a.status || a.type)) || '')) || Number((a && a.leave_days) || 0) > 0;
            return !isAbs && isBridgeAmRec(a, targetDate);
          })),
          'att'
        )
      : (idx.attByDate.get(targetDate) || []).filter(keepScopedAtt);
    let attOtHours = 0, attOtPayUsd = 0, attOtStaffCount = 0, absentCount = 0, presentAttCount = 0;
    dayAtt.forEach(a => {
      const st = String(a.status || a.type || '').toLowerCase();
      if (/absent|leave|off|sick/.test(st) || Number(a.leave_days || 0) > 0) {
        absentCount += 1;
      } else {
        presentAttCount += 1;
        if (a.staff) activeStaffSet.add(norm(a.staff));
      }
      const oth = Number(a.overtime_hours || 0);
      if (oth > 0) {
        attOtHours += oth;
        attOtStaffCount += 1;
        attOtPayUsd += Number(a.payroll_impact_usd || 0);
      }
    });
    attOtPayUsd = round2(attOtPayUsd);
    const attSortedRows = dayAtt.slice().sort((a, b) => {
      const aAbs = /absent|leave|off|sick/i.test(String(a.status || a.type || '')) || Number(a.leave_days || 0) > 0 ? 1 : 0;
      const bAbs = /absent|leave|off|sick/i.test(String(b.status || b.type || '')) || Number(b.leave_days || 0) > 0 ? 1 : 0;
      if (aAbs !== bAbs) return bAbs - aAbs;
      return Number(b.overtime_hours || 0) - Number(a.overtime_hours || 0) || Number(b.payroll_impact_usd || 0) - Number(a.payroll_impact_usd || 0);
    });
    const fuelSortedRows = dayFuels.slice().sort((a, b) => Number(b.litres || 0) - Number(a.litres || 0));
    const fuelUnitMap = new Map();
    fuelSortedRows.forEach(fl => {
      const unitNm = fl.equipment || 'Plant Tank';
      const uk = norm(unitNm);
      let fu = fuelUnitMap.get(uk);
      if (!fu) {
        fu = {
          key: uk,
          equipment: unitNm,
          company: fl.company || 'WTC',
          category: fl.equipment_category || '',
          uom: /grease/i.test(String(fl.item || '')) ? 'kg' : 'L',
          isRefill: Boolean(ctx.isDieselTankRefillIntake && ctx.isDieselTankRefillIntake(fl)),
          fillsCount: 0,
          litres: 0,
          drivers: [],
          maxOdo: 0,
          odoDelta: 0,
          repShiftCount: 0,
          repShiftDates: [],
          fills: []
        };
        fuelUnitMap.set(uk, fu);
      }
      fu.fillsCount += 1;
      fu.litres = round2(fu.litres + Number(fl.litres || 0));
      if (fl.driver && !fu.drivers.includes(fl.driver)) fu.drivers.push(fl.driver);
      const prevOdo = Number(fl.prev_odometer || 0);
      const curOdo = Number(fl.odometer || 0);
      if (curOdo > fu.maxOdo) fu.maxOdo = curOdo;
      if (curOdo > prevOdo && prevOdo > 0) fu.odoDelta += (curOdo - prevOdo);
      if (hasRepShift(fl)) {
        const rpD = repDateOf(fl);
        fu.repShiftCount += 1;
        if (rpD && !fu.repShiftDates.includes(rpD)) fu.repShiftDates.push(rpD);
      }
      fu.fills.push(fl);
    });
    const fuelUnitRows = Array.from(fuelUnitMap.values()).sort((a, b) => b.litres - a.litres);
    let kioskPunchTodayCount = 0;
    (STATE.kioskPunches || []).forEach(p => {
      if (p && !p.voided && String(p.date || p.timestamp || '').slice(0, 10) === targetDate && keepScopedRec(p)) {
        kioskPunchTodayCount += 1;
        if (p.staff) activeStaffSet.add(norm(p.staff));
      }
    });

    const dtSnap = ctx.getDieselTankLedger ? ctx.getDieselTankLedger(STATE.company, { from: ctx.MIN_DATE, to: targetDate }) : null;
    let closingTankL = null;
    let closingTankLbl = 'Tank';
    if (dtSnap) {
      if ((STATE.company === 'manufacturing-group' || String(STATE.company || '').startsWith('industry:')) && dtSnap.perCo && dtSnap.perCo.WTC && dtSnap.perCo.WTC.closingL != null) {
        closingTankL = round2(dtSnap.perCo.WTC.closingL);
        closingTankLbl = 'WTC Tank';
      } else if (dtSnap.closingTankL != null && dtSnap.closingTankL >= 0) {
        closingTankL = round2(dtSnap.closingTankL);
        closingTankLbl = 'Tank';
      }
    }
    const openCritDefects = idx.openDefects.filter(d => /crit|grave|breakdown|down/i.test(String(d.severity || d.priority || '')));

    // Statutory Reporting-Date Shifted Entries Kept Live on Transaction Date
    let repShiftedCount = 0;
    const countRepDiff = list => {
      for (let i = 0; i < list.length; i++) {
        if (hasRepShift(list[i])) repShiftedCount += 1;
      }
    };
    countRepDiff(effSales);
    countRepDiff(effRaw);
    countRepDiff(dayExps);
    countRepDiff(dayRcpts);
    countRepDiff(daySets);
    countRepDiff(dayFuels);
    countRepDiff(dayAtt);
    countRepDiff(daySals);
    countRepDiff(dayExts);
    const exceptionCount = belowAgreedLoads + pendingExps.length + absentCount + dayMalfs.length + openCritDefects.length;

    const turnaroundDigest = (typeof window !== 'undefined' && window.MFG_TELEMATICS && typeof window.MFG_TELEMATICS.computeSiteTurnaroundDigest === 'function')
      ? window.MFG_TELEMATICS.computeSiteTurnaroundDigest({
          industry: 'manufacturing',
          companyScope: ctx.STATE.company,
          dateIso: targetDate,
          salesTickets: effSales,
          rawTickets: effRaw,
          applyStamps: true
        })
      : { dateIso: targetDate, industry: 'manufacturing', gateRadiusM: 120, maxSiteWaitMin: 45, visits: [], flaggedVisits: [], flaggedCount: 0, avgWaitMin: 0, maxWaitMin: 0, onSiteCount: 0, pairedTickets: new Map(), unpairedFlaggedVisits: [], bySite: new Map(), byQuarry: new Map() };
    const getTaStamp = (tbl, r) => {
      if (!r) return null;
      const k = r.id != null ? `${tbl}:${r.id}` : '';
      if (k && turnaroundDigest.pairedTickets && turnaroundDigest.pairedTickets.has(k)) {
        return turnaroundDigest.pairedTickets.get(k);
      }
      return (typeof window !== 'undefined' && window.MFG_TELEMATICS && typeof window.MFG_TELEMATICS.getTicketTurnaroundStamp === 'function')
        ? window.MFG_TELEMATICS.getTicketTurnaroundStamp(tbl, r)
        : null;
    };

    const permsSnap = resolveDopsPerms(ctx);
    const transportSummary = summarizeTransport(ctx, effSales, effRaw, dayExps, targetDate, permsSnap);

    // 7-Day Transaction Pulse & Benchmark
    const priorActive = idx.sortedOpDates.filter(d => d < targetDate).slice(-6);
    const pulseDates = priorActive.concat([targetDate]);
    const pulseRows = pulseDates.map(d => computeQuickDayTotals(ctx, idx, d, d === targetDate ? includeAh : false, shiftScope));
    const priorSales7 = idx.sortedOpDates
      .filter(d => d < targetDate && (idx.salesByDate.get(d) || []).some(s => ctx.ticketSign(s) !== 0))
      .slice(-7);
    const benchRows = priorSales7.map(d => computeQuickDayTotals(ctx, idx, d, false, shiftScope));
    const avg7Sales = benchRows.length ? round2(benchRows.reduce((a, r) => a + r.salesTtc, 0) / benchRows.length) : 0;
    const avg7Profit = benchRows.length ? round2(benchRows.reduce((a, r) => a + r.opProfit, 0) / benchRows.length) : 0;
    const norm7 = averageDayFigures(ctx, idx, priorSales7, shiftScope);

    // Shift / Hourly Rhythm Buckets (aligned to company's active Daytime Hours work shift)
    const allowedNames = ctx.allowedCompanyNames() || [];
    const buDefs = [
      { key: 'wtc', name: 'WTC' },
      { key: 'bbconstruction', name: 'BBConstruction' },
      { key: 'lionstransport', name: 'Lions Transport' }
    ].filter(b => !allowedNames.length || allowedNames.includes(b.name));
    const scopeCo = (ctx.COMPANY_BU_MATCH && ctx.COMPANY_BU_MATCH[STATE.company]) || '';
    let daytimeWin = resolveDopsDaytimeWindow(ctx, scopeCo || (buDefs[0] && buDefs[0].name) || 'WTC', targetDate);
    if (!scopeCo && buDefs.length > 1) {
      const wins = buDefs.map(b => resolveDopsDaytimeWindow(ctx, b.name, targetDate));
      const distinctLabels = Array.from(new Set(wins.map(w => w.nightLabel || '')));
      if (distinctLabels.length > 1) {
        daytimeWin = Object.assign({}, daytimeWin, { mixed: true, shiftName: 'Mixed Company Shifts', nightLabel: 'After Shift' });
      }
    }
    const dtStartMin = Number.isFinite(daytimeWin.startMin) ? daytimeWin.startMin : 8 * 60;
    const dtEndMin = Number.isFinite(daytimeWin.endMin) ? daytimeWin.endMin : 16 * 60;
    const isStdDaySpan = dtEndMin > dtStartMin;
    const spanMin = isStdDaySpan ? (dtEndMin - dtStartMin) : 8 * 60;
    const snap30 = m => Math.round(m / 30) * 30;
    const cut1 = isStdDaySpan ? Math.min(dtEndMin - 60, Math.max(dtStartMin + 60, snap30(dtStartMin + spanMin / 3))) : (11 * 60);
    const cut2 = isStdDaySpan ? Math.min(dtEndMin - 30, Math.max(cut1 + 30, snap30(dtStartMin + (2 * spanMin) / 3))) : (14 * 60);
    const hourBuckets = [
      { key: 'ah', label: 'Last Night', sub: `After-Hours (${fmtShortDay(yestDate)})`, salesLoads: 0, rawLoads: 0, salesTtc: 0, rawCost: 0 },
      { key: 'pre', label: isStdDaySpan ? `00:00-${_minsToHHMM(dtStartMin)}` : 'Pre-Shift', sub: `Pre-Shift (Before ${daytimeWin.shiftName})`, salesLoads: 0, rawLoads: 0, salesTtc: 0, rawCost: 0 },
      { key: 'am', label: isStdDaySpan ? `${_minsToHHMM(dtStartMin)}-${_minsToHHMM(cut1)}` : 'Morning', sub: 'Morning Dispatch', salesLoads: 0, rawLoads: 0, salesTtc: 0, rawCost: 0 },
      { key: 'mid', label: isStdDaySpan ? `${_minsToHHMM(cut1)}-${_minsToHHMM(cut2)}` : 'Midday', sub: 'Midday Peak', salesLoads: 0, rawLoads: 0, salesTtc: 0, rawCost: 0 },
      { key: 'pm', label: isStdDaySpan ? `${_minsToHHMM(cut2)}-${_minsToHHMM(dtEndMin)}` : 'Late Day', sub: `${daytimeWin.shiftName} Closing`, salesLoads: 0, rawLoads: 0, salesTtc: 0, rawCost: 0 },
      { key: 'eve', label: daytimeWin.nightLabel || `${_minsToHHMM(dtEndMin)}+`, sub: `Night Shift (Outside ${daytimeWin.shiftName})`, salesLoads: 0, rawLoads: 0, salesTtc: 0, rawCost: 0 }
    ];
    const bucketIdxForRow = row => {
      const m = String((row && row.time) || '12:00').match(/^(\d{1,2}):(\d{2})/);
      const mins = m ? (Number(m[1]) * 60 + Number(m[2])) : 12 * 60;
      const rWin = (!scopeCo && row && row.company) ? resolveDopsDaytimeWindow(ctx, row.company, targetDate) : daytimeWin;
      const rStart = Number.isFinite(rWin.startMin) ? rWin.startMin : dtStartMin;
      if (isNightDispatchRow(row, targetDate)) {
        return mins < rStart ? 1 : 5;
      }
      if (!isStdDaySpan) {
        if (mins < 11 * 60) return 2;
        if (mins < 14 * 60) return 3;
        return 4;
      }
      if (mins < cut1) return 2;
      if (mins < cut2) return 3;
      return 4;
    };
    effSales.forEach(s => {
      if (ctx.ticketSign(s) <= 0) return;
      const bi = ahIdSet.has(s.id) ? 0 : bucketIdxForRow(s);
      hourBuckets[bi].salesLoads += 1;
      hourBuckets[bi].salesTtc = round2(hourBuckets[bi].salesTtc + Number(s.total_ttc != null ? s.total_ttc : s.total || 0));
    });
    effRaw.forEach(r => {
      const bi = ahIdSet.has(r.id) ? 0 : bucketIdxForRow(r);
      hourBuckets[bi].rawLoads += 1;
      hourBuckets[bi].rawCost = round2(hourBuckets[bi].rawCost + Number(r.total != null ? r.total : (Number(r.cost || 0) + Number(r.trans_cost || 0))));
    });

    // Breakdowns: Entities, Customers, Products

    const entityRows = buDefs.map(b => {
      const bSales = effSales.filter(r => r.company === b.name);
      const bRaw = effRaw.filter(r => r.company === b.name);
      const bExp = dayExps.filter(r => r.company === b.name);
      const bRcpt = dayRcpts.filter(r => r.company === b.name);
      const bSet = daySets.filter(r => r.company === b.name);
      const bSal = daySals.filter(r => r.company === b.name);
      const bExt = extItems.filter(r => r.company === b.name);
      const ss = summarizeSalesList(ctx, bSales);
      const rs = summarizeRawList(ctx, bRaw);
      let bxExVat = 0, bxCash = 0, bxTotal = 0;
      bExp.forEach(x => {
        const sgn = ctx.expenseSign(x);
        if (!sgn) return;
        const a = Number(x.amount || 0) * sgn;
        bxTotal += a;
        if (ctx.expenseKind(x) !== 'VAT') bxExVat += a;
        if (ctx.isCashExpense(x)) bxCash += a;
      });
      let bRcptAmt = 0;
      bRcpt.forEach(r => { if (ctx.receiptKind(r) === 'Settlement') bRcptAmt += Number(r.amount || 0) + Number(r.discount || 0); });
      let bSetAmt = 0;
      bSet.forEach(s => { if (ctx.settlementKind(s) === 'Payment') bSetAmt += Number(s.amount || 0) + Number(s.discount || 0); });
      let bSalAmt = 0;
      bSal.forEach(s => { bSalAmt += salaryRowUsd(s, fxRate); });
      let bExtNet = 0;
      bExt.forEach(e => { bExtNet += e.isOut ? -e.eqAmt : e.eqAmt; });
      const bProfit = round2(ss.grossExVat - (rs.totalCost + bxExVat + bSalAmt + ss.commUsd));
      const bNetCash = round2((ss.cashNet + bRcptAmt) - (bxCash + bSetAmt + bSalAmt) + bExtNet);
      return {
        key: b.key,
        name: b.name,
        salesLoads: ss.loads,
        rawLoads: rs.loads,
        salesTtc: ss.ttc,
        outlay: round2(rs.totalCost + bxTotal),
        opProfit: bProfit,
        netCash: bNetCash
      };
    });

    const custMap = new Map();
    effSales.forEach(s => {
      if (!s.customer) return;
      const sgn = ctx.ticketSign(s);
      if (!sgn) return;
      const ck = norm(s.customer);
      let cur = custMap.get(ck);
      if (!cur) {
        cur = {
          key: ck,
          name: s.customer,
          company: s.company || 'WTC',
          loads: 0,
          ahLoads: 0,
          delivLoads: 0,
          pickupLoads: 0,
          otLoads: 0,
          nightLoads: 0,
          repShiftCount: 0,
          repShiftDates: [],
          m3: 0,
          ttc: 0,
          cashTtc: 0,
          creditTtc: 0,
          collected: 0,
          sites: [],
          products: [],
          unitPrices: [],
          tickets: [],
          rcpts: [],
          waitCount: 0,
          waitFlagged: 0,
          waitMaxMin: 0,
          waitOnSite: false,
          sampleId: s.id,
          sampleRkey: 'sales_tickets'
        };
        custMap.set(ck, cur);
      }
      cur.tickets.push(s);
      const sTa = getTaStamp('sales_tickets', s);
      if (sTa && sTa.unload_dwell_min != null) {
        cur.waitCount += 1;
        cur.waitMaxMin = Math.max(cur.waitMaxMin, Number(sTa.unload_dwell_min || 0));
        if (sTa.turnaround_flagged) cur.waitFlagged += 1;
        if (sTa.on_site_now) cur.waitOnSite = true;
      }
      if (hasRepShift(s)) {
        const rpD = repDateOf(s);
        cur.repShiftCount += 1;
        if (rpD && !cur.repShiftDates.includes(rpD)) cur.repShiftDates.push(rpD);
      }
      if (sgn === 1) {
        cur.loads += 1;
        if (ahIdSet.has(s.id)) cur.ahLoads += 1;
        if (s.sale_type === 'Delivery') cur.delivLoads += 1;
        else if (s.sale_type === 'Pickup') cur.pickupLoads += 1;
        if (s.overtime) cur.otLoads += 1;
        if (isNightDispatchRow(s, targetDate)) cur.nightLoads += 1;
      }
      if (s.site && !cur.sites.includes(s.site)) cur.sites.push(s.site);
      if (s.product && !cur.products.includes(s.product)) cur.products.push(s.product);
      const up = Number(s.unit_price || 0);
      if (up > 0 && !cur.unitPrices.includes(up)) cur.unitPrices.push(up);
      const rowTtc = Number(s.total_ttc != null ? s.total_ttc : s.total || 0) * sgn;
      cur.m3 = round2(cur.m3 + Number(ctx.ticketMeters(s) || 0) * sgn);
      cur.ttc = round2(cur.ttc + rowTtc);
      if (ctx.isCashSaleTicket(s)) cur.cashTtc = round2(cur.cashTtc + rowTtc);
      else cur.creditTtc = round2(cur.creditTtc + rowTtc);
    });
    dayRcpts.forEach(r => {
      if (!r.customer || ctx.receiptKind(r) !== 'Settlement') return;
      const ck = norm(r.customer);
      let cur = custMap.get(ck);
      if (!cur) {
        cur = {
          key: ck,
          name: r.customer,
          company: r.company || 'WTC',
          loads: 0,
          ahLoads: 0,
          delivLoads: 0,
          pickupLoads: 0,
          otLoads: 0,
          nightLoads: 0,
          repShiftCount: 0,
          repShiftDates: [],
          m3: 0,
          ttc: 0,
          cashTtc: 0,
          creditTtc: 0,
          collected: 0,
          sites: [],
          products: [],
          unitPrices: [],
          tickets: [],
          rcpts: [],
          sampleId: r.id,
          sampleRkey: 'receipts'
        };
        custMap.set(ck, cur);
      }
      cur.rcpts.push(r);
      if (hasRepShift(r)) {
        const rpD = repDateOf(r);
        cur.repShiftCount += 1;
        if (rpD && !cur.repShiftDates.includes(rpD)) cur.repShiftDates.push(rpD);
      }
      cur.collected = round2(cur.collected + Number(r.amount || 0) + Number(r.discount || 0));
    });
    const customerRows = Array.from(custMap.values()).map(c => {
      if ((c.waitCount || 0) === 0 && turnaroundDigest.byUnpairedCustomerSite && turnaroundDigest.byUnpairedCustomerSite.size && Array.isArray(c.sites)) {
        let wCount = 0, wFlagged = 0, wMax = 0, wLive = false;
        c.sites.forEach(sn => {
          const agg = turnaroundDigest.byUnpairedCustomerSite.get(String(sn || '').trim().toLowerCase().replace(/\s+/g, ' '));
          if (agg) {
            wCount = Math.max(wCount, agg.count);
            wFlagged = Math.max(wFlagged, agg.flagged);
            wMax = Math.max(wMax, agg.maxMin);
            if (agg.onSite > 0) wLive = true;
          }
        });
        c.waitCount = wCount;
        c.waitFlagged = wFlagged;
        c.waitMaxMin = wMax;
        c.waitOnSite = wLive;
      }
      return c;
    }).sort((a, b) => (b.ttc - a.ttc) || (b.collected - a.collected));

    // Quarry Sites, Suppliers & 3rd-Party Haulers Breakdown
    const quarryMap = new Map();
    effRaw.forEach(r => {
      const site = r.site || 'Source Site';
      const supplier = r.site_owner || r.supplier || 'Material Supplier';
      const product = r.product || 'Raw Material';
      const qk = `${norm(site)}|${norm(supplier)}|${norm(product)}`;
      let cur = quarryMap.get(qk);
      if (!cur) {
        cur = {
          key: qk,
          site,
          supplier,
          product,
          company: r.company || 'WTC',
          loads: 0,
          ahLoads: 0,
          otLoads: 0,
          nightLoads: 0,
          repShiftCount: 0,
          repShiftDates: [],
          ownLoads: 0,
          haulerLoads: 0,
          haulersMap: new Map(),
          m3: 0,
          tons: 0,
          matCost: 0,
          haulCost: 0,
          totalCost: 0,
          tickets: [],
          waitCount: 0,
          waitFlagged: 0,
          waitMaxMin: 0,
          waitOnSite: false,
          sampleId: r.id
        };
        quarryMap.set(qk, cur);
      }
      cur.tickets.push(r);
      const rTa = getTaStamp('raw_purchases', r);
      if (rTa && rTa.unload_dwell_min != null) {
        cur.waitCount += 1;
        cur.waitMaxMin = Math.max(cur.waitMaxMin, Number(rTa.unload_dwell_min || 0));
        if (rTa.turnaround_flagged) cur.waitFlagged += 1;
        if (rTa.on_site_now) cur.waitOnSite = true;
      }
      cur.loads += 1;
      if (ahIdSet.has(r.id)) cur.ahLoads += 1;
      if (r.overtime) cur.otLoads += 1;
      if (isNightDispatchRow(r, targetDate)) cur.nightLoads += 1;
      if (hasRepShift(r)) {
        const rpD = repDateOf(r);
        cur.repShiftCount += 1;
        if (rpD && !cur.repShiftDates.includes(rpD)) cur.repShiftDates.push(rpD);
      }
      if (r.transport_by === 'Company fleet') {
        cur.ownLoads += 1;
      } else {
        cur.haulerLoads += 1;
        const hName = r.truck_owner || r.driver || 'External Hauler';
        cur.haulersMap.set(hName, (cur.haulersMap.get(hName) || 0) + 1);
      }
      const mat = Number(r.cost || 0);
      const haul = Number(r.trans_cost || 0);
      const tot = Number(r.total != null ? r.total : (mat + haul));
      cur.m3 = round2(cur.m3 + Number(ctx.ticketMeters(r) || 0));
      cur.tons = round2(cur.tons + Number(ctx.ticketTons(r) || 0));
      cur.matCost = round2(cur.matCost + mat);
      cur.haulCost = round2(cur.haulCost + haul);
      cur.totalCost = round2(cur.totalCost + tot);
    });
    const quarryGroupRows = Array.from(quarryMap.values()).map(q => {
      const hList = Array.from(q.haulersMap.entries()).sort((a, b) => b[1] - a[1]).map(([nm, cnt]) => cnt > 1 ? `${nm} (${cnt})` : nm);
      const qAgg = (q.waitCount || 0) === 0 && turnaroundDigest.byUnpairedQuarrySite
        ? turnaroundDigest.byUnpairedQuarrySite.get(String(q.site || '').trim().toLowerCase().replace(/\s+/g, ' '))
        : null;
      const waitCount = Math.max(q.waitCount || 0, qAgg ? qAgg.count : 0);
      const waitFlagged = Math.max(q.waitFlagged || 0, qAgg ? qAgg.flagged : 0);
      const waitMaxMin = Math.max(q.waitMaxMin || 0, qAgg ? qAgg.maxMin : 0);
      const waitOnSite = Boolean(q.waitOnSite || (qAgg && qAgg.onSite > 0));
      return Object.assign({}, q, { haulersTxt: hList.join(', '), waitCount, waitFlagged, waitMaxMin, waitOnSite });
    }).sort((a, b) => (b.totalCost - a.totalCost) || (b.loads - a.loads));

    const prodMap = new Map();
    effSales.forEach(s => {
      if (!s.product) return;
      const sgn = ctx.ticketSign(s);
      if (!sgn) return;
      const pk = norm(s.product);
      let cur = prodMap.get(pk);
      if (!cur) {
        cur = { name: s.product, salesLoads: 0, salesM3: 0, salesTtc: 0, rawLoads: 0, rawM3: 0, rawCost: 0 };
        prodMap.set(pk, cur);
      }
      if (sgn === 1) cur.salesLoads += 1;
      cur.salesM3 = round2(cur.salesM3 + Number(ctx.ticketMeters(s) || 0) * sgn);
      cur.salesTtc = round2(cur.salesTtc + Number(s.total_ttc != null ? s.total_ttc : s.total || 0) * sgn);
    });
    effRaw.forEach(r => {
      if (!r.product) return;
      const pk = norm(r.product);
      let cur = prodMap.get(pk);
      if (!cur) {
        cur = { name: r.product, salesLoads: 0, salesM3: 0, salesTtc: 0, rawLoads: 0, rawM3: 0, rawCost: 0 };
        prodMap.set(pk, cur);
      }
      cur.rawLoads += 1;
      cur.rawM3 = round2(cur.rawM3 + Number(ctx.ticketMeters(r) || 0));
      cur.rawCost = round2(cur.rawCost + Number(r.total != null ? r.total : (Number(r.cost || 0) + Number(r.trans_cost || 0))));
    });
    const productRows = Array.from(prodMap.values()).sort((a, b) => (b.salesTtc - a.salesTtc) || (b.rawCost - a.rawCost));

    // Unified Cash & Treasury Movements for Panel 4 (Cash Sales, AR, AP, Ext In/Out, Loans, Cash Expenses, Payroll, FX)
    const cashMoveRows = [];
    // Config / VATConfig are balances carried forward, not cash (owner 2026-11-18; app.js isCarriedBalanceMethod).
    const isCarried = row => typeof ctx.isCarriedBalanceMethod === 'function' && ctx.isCarriedBalanceMethod(row);
    dayRcpts.forEach(r => {
      if (ctx.receiptKind(r) === 'Excluded' || isCarried(r)) return;
      const amt = round2(Number(r.amount || 0) + Number(r.discount || 0));
      cashMoveRows.push({
        rkey: 'receipts',
        rid: r.id,
        company: r.company || 'WTC',
        badgeCls: 'cash',
        badgeTxt: 'Customer Receipt',
        party: r.customer || 'Customer',
        noParty: !String(r.customer || '').trim(),
        detail: [r.reference ? `#${r.reference}` : '', `${r.method || 'Cash'} Receipt`, Number(r.discount || 0) > 0 ? `Discount ${ctx.fmtUSD(r.discount, 0)}` : ''].filter(Boolean).join(' · '),
        txDate: txDateOf(r) || targetDate,
        repDate: repDateOf(r),
        isRepShifted: hasRepShift(r),
        amount: amt,
        isInflow: true,
        mag: Math.abs(amt),
        orderGroup: 1
      });
    });
    effSales.forEach(s => {
      const sgn = ctx.ticketSign(s);
      if (!sgn || !ctx.isCashSaleTicket(s)) return;
      const rowTtc = round2(Number(s.total_ttc != null ? s.total_ttc : s.total || 0) * sgn);
      const rowNet = round2(Number(s.total != null ? s.total : (Number(s.total_ttc || 0) - Number(s.vat || 0))) * sgn);
      const m3 = round2(Number(ctx.ticketMeters(s) || 0) * sgn);
      cashMoveRows.push({
        rkey: 'sales_tickets',
        rid: s.id,
        company: s.company || 'WTC',
        badgeCls: 'sales',
        badgeTxt: 'Cash Sale',
        party: s.customer || 'Walk-in',
        detail: [s.ticket_no ? `#${s.ticket_no}` : '', s.product || '', m3 ? `${ctx.fmtNum(m3, 0)} m³` : ''].filter(Boolean).join(' · '),
        txDate: txDateOf(s) || targetDate,
        repDate: repDateOf(s),
        isRepShifted: hasRepShift(s),
        amount: rowNet,
        ttcAmt: rowTtc,
        isInflow: rowNet >= 0,
        mag: Math.abs(rowNet),
        orderGroup: 2
      });
    });
    extItems.forEach(ex => {
      const refStr = ex.row && ex.row.reference ? `#${ex.row.reference}` : '';
      cashMoveRows.push({
        rkey: 'external_movements',
        rid: ex.id,
        company: ex.company || 'WTC',
        badgeCls: ex.isOut ? 'exp' : 'ext',
        badgeTxt: ex.isOut ? 'External Out' : 'External In',
        party: ex.counterparty,
        noParty: Boolean(ex.noParty),
        detail: [ex.notes || ex.kind, refStr && !(ex.notes || '').includes(refStr) ? refStr : '', ex.lbp && !ex.usd ? fmtCompactLbp(ex.lbp) : ''].filter(Boolean).join(' · '),
        txDate: txDateOf(ex.row) || targetDate,
        repDate: repDateOf(ex.row),
        isRepShifted: hasRepShift(ex.row),
        amount: ex.isOut ? -ex.eqAmt : ex.eqAmt,
        isInflow: !ex.isOut,
        mag: Math.abs(ex.eqAmt),
        orderGroup: ex.isOut ? 4 : 3
      });
    });
    loanEvents.forEach(ln => {
      cashMoveRows.push({
        rkey: ln.rkey,
        rid: ln.id,
        company: ln.company || 'WTC',
        badgeCls: 'loan',
        badgeTxt: ln.isInflow ? 'Loan In' : 'Loan Out',
        party: ln.party,
        noParty: Boolean(ln.noParty),
        detail: [ln.badge, ln.notes || '', ln.lbp ? fmtCompactLbp(ln.lbp) : ''].filter(Boolean).join(' · '),
        txDate: targetDate,
        repDate: '',
        isRepShifted: false,
        amount: ln.isInflow ? ln.eqAmt : -ln.eqAmt,
        isInflow: ln.isInflow,
        mag: Math.abs(ln.eqAmt),
        orderGroup: ln.isInflow ? 3 : 4
      });
    });
    daySets.forEach(s => {
      if (ctx.settlementKind(s) === 'Excluded' || isCarried(s)) return;
      const amt = round2(Number(s.amount || 0) + Number(s.discount || 0));
      cashMoveRows.push({
        rkey: 'settlements',
        rid: s.id,
        company: s.company || 'WTC',
        badgeCls: 'pay',
        badgeTxt: 'Supplier Payment',
        party: s.supplier || 'Supplier',
        noParty: !String(s.supplier || '').trim(),
        detail: [s.invoice || s.reference || '', `${s.method || 'Cash'} Settlement`].filter(Boolean).join(' · '),
        txDate: txDateOf(s) || targetDate,
        repDate: repDateOf(s),
        isRepShifted: hasRepShift(s),
        amount: -amt,
        isInflow: false,
        mag: Math.abs(amt),
        orderGroup: 5
      });
    });
    daySals.forEach(sa => {
      const lbp = Number(sa.lbp_amount || 0);
      const usd = lbp ? Number(sa.usd_amount || 0) : Number(sa.amount || 0);
      const eq = round2(usd + (lbp ? lbp / fxRate : 0));
      cashMoveRows.push({
        rkey: 'salaries',
        rid: sa.id,
        company: sa.company || 'WTC',
        badgeCls: 'team',
        badgeTxt: 'Salary Out',
        party: sa.staff || 'Staff',
        noParty: !String(sa.staff || '').trim(),
        detail: [sa.payroll_month, sa.method || 'Cash', lbp ? fmtCompactLbp(lbp) : ''].filter(Boolean).join(' · '),
        txDate: txDateOf(sa) || targetDate,
        repDate: repDateOf(sa),
        isRepShifted: hasRepShift(sa),
        amount: -eq,
        isInflow: false,
        mag: Math.abs(eq),
        orderGroup: 6
      });
    });
    expenseBillRows.filter(b => b.isCash && b.amount !== 0).forEach(b => {
      cashMoveRows.push({
        rkey: 'expenses',
        rid: b.id,
        company: b.company || 'WTC',
        badgeCls: 'exp',
        badgeTxt: 'Cash Expense',
        party: b.supplier,
        noParty: Boolean(b.noSupplier),
        detail: [b.equipment, b.subcategory || b.category, b.notes].filter(Boolean).join(' · '),
        txDate: b.txDate || targetDate,
        repDate: b.repDate || '',
        isRepShifted: Boolean(b.isRepShifted),
        amount: -b.amount,
        isInflow: false,
        mag: Math.abs(b.amount),
        orderGroup: 7
      });
    });
    convItems.forEach(cv => {
      cashMoveRows.push({
        rkey: 'conversions',
        rid: cv.id,
        company: cv.company || 'WTC',
        badgeCls: 'fx',
        badgeTxt: 'FX Exchange',
        party: cv.dirLabel,
        detail: `${fmtCompactLbp(cv.lbpMag)} @ ${ctx.fmtNum(cv.rate, 0)}${cv.notes ? ' · ' + cv.notes : ''}`,
        txDate: txDateOf(cv.row) || targetDate,
        repDate: repDateOf(cv.row),
        isRepShifted: hasRepShift(cv.row),
        amount: cv.usdMag,
        isInflow: !cv.u2l,
        isFx: true,
        mag: Math.abs(cv.usdMag),
        orderGroup: 8
      });
    });
    cashMoveRows.sort((a, b) => (b.mag - a.mag) || (a.orderGroup - b.orderGroup));

    // ---- 5. UNIFIED DISCRETE RECORDS STREAM ACROSS ALL DOMAINS ----
    const compactRef = (raw, id, prefix, seq) => {
      const s = String(raw || '').trim();
      if (s && s !== '-') {
        const hashMatch = s.match(/#[A-Za-z0-9-]+$/);
        if (hashMatch) return hashMatch[0];
        if (s.length <= 10 && !/\s/.test(s) && !/^[0-9a-f]{8,}$/i.test(s)) return s;
        const numTail = s.match(/(\d{2,8})$/);
        if (numTail && prefix !== 'PR') return `#${numTail[1]}`;
      }
      const idStr = String(id || '').trim();
      if (!/^[0-9a-f-]{20,}$/i.test(idStr)) {
        const idNum = idStr.match(/(\d{1,8})$/);
        if (idNum) return `${prefix}-${idNum[1]}`;
      }
      return seq != null ? `${prefix}-${seq}` : prefix;
    };

    const stream = [];
    dayPriceRules.forEach((pr, idxSeq) => {
      const info = describePriceRule(ctx, pr);
      stream.push({
        rkey: 'price_rules', rid: pr.id, company: pr.company || 'WTC',
        group: 'agreements', kindCls: 'rule', kindLbl: info.badge,
        isAfterHours: false, isRepShifted: false, repDate: '', txDate: targetDate, time: '',
        ref: compactRef('', pr.id, 'PR', idxSeq + 1),
        party: info.party, detail: info.sub || pr.rule_type || 'Agreement',
        qtyTxt: info.rateTxt, amount: null,
        inflow: false, tier: 1, sortKey: '99_' + String(pr.id || '')
      });
    });
    dayVatInvoices.forEach(vi => {
      stream.push({
        rkey: 'vat_invoices', rid: vi.id, company: vi.company || 'WTC',
        group: 'agreements', kindCls: 'rule', kindLbl: 'Tax Invoice',
        isAfterHours: false, isRepShifted: hasRepShift(vi), repDate: repDateOf(vi), txDate: targetDate, time: '',
        ref: vi.invoice_no ? `#${vi.invoice_no}` : compactRef(vi.name, vi.id, 'VAT'),
        party: capField('customer', vi.customer || 'Customer', 'vat_invoices'), detail: `${vi.tickets_count || 0} tickets · Tax ${ctx.fmtUSD(Number(vi.vat_amount || 0), 0)}`,
        qtyTxt: '11% Tax', amount: round2(Number(vi.total_ttc || 0)),
        inflow: true, tier: 1, sortKey: '98_' + String(vi.invoice_no || '')
      });
    });
    dayCreditTerms.forEach(ct => {
      stream.push({
        rkey: 'credit_terms', rid: ct.id, company: ct.company || 'WTC',
        group: 'agreements', kindCls: 'rule', kindLbl: 'Credit',
        isAfterHours: false, isRepShifted: false, repDate: '', txDate: targetDate, time: '',
        ref: compactRef(ct.name, ct.id, 'CR'),
        party: capField('customer', ct.customer || 'Customer', 'credit_terms'), detail: 'Credit Policy',
        qtyTxt: `${ct.credit_days || 0} days`, amount: null,
        inflow: false, tier: 1, sortKey: '97_' + String(ct.id || '')
      });
    });
    dayJvDists.forEach(jv => {
      const amt = round2(Number(jv.amount || jv.total || 0));
      stream.push({
        rkey: 'jv_distributions', rid: jv.id, company: jv.company || 'WTC',
        group: 'agreements', kindCls: 'rule', kindLbl: 'Partner Split',
        isAfterHours: false, isRepShifted: hasRepShift(jv), repDate: repDateOf(jv), txDate: targetDate, time: '',
        ref: compactRef(jv.name, jv.id, 'JV'),
        party: capField('partner', jv.partner || 'Joint Venture Partner', 'jv_distributions'), detail: [capField('site', jv.site, 'jv_distributions'), jv.basis].filter(Boolean).join(' · '),
        qtyTxt: 'Partner Share', amount: amt,
        inflow: false, tier: 1, sortKey: '96_' + String(jv.id || '')
      });
    });
    effSales.forEach(s => {
      const sgn = ctx.ticketSign(s);
      const isAh = ahIdSet.has(s.id);
      const isNightRow = isNightDispatchRow(s, targetDate);
      const m3 = Number(ctx.ticketMeters(s) || 0) * (sgn || 1);
      const qtyTxt = m3 !== 0 ? `${ctx.fmtNum(m3, m3 % 1 ? 1 : 0)} m³` : `${ctx.fmtNum(Number(s.qty || 0), 0)} ${s.uom || ''}`.trim();
      const amt = round2(Number(s.total_ttc != null ? s.total_ttc : s.total || 0) * (sgn || 1));
      const taStamp = getTaStamp('sales_tickets', s);
      stream.push({
        rkey: 'sales_tickets', rid: s.id, company: s.company || 'WTC',
        group: 'sales', kindCls: sgn < 0 ? 'crit' : 'sales', kindLbl: sgn < 0 ? 'Return' : 'Sale',
        isAfterHours: isAh, isOvertime: Boolean(s.overtime), isNightOp: isNightRow, isRepShifted: hasRepShift(s), isTurnaround: Boolean(taStamp && taStamp.turnaround_flagged), turnaroundStamp: taStamp, repDate: repDateOf(s), txDate: txDateOf(s), time: String(s.time || '').slice(0, 5),
        ref: s.ticket_no ? `#${s.ticket_no}` : compactRef(s.name, s.id, 'S'),
        party: capField('customer', s.customer || 'Walk-in', 'sales_tickets'), detail: [capField('product', s.product, 'sales_tickets'), capField('site', s.site, 'sales_tickets'), s.method].filter(Boolean).join(' · '),
        qtyTxt, amount: amt, inflow: amt >= 0, tier: 2,
        sortKey: String(s.time || '12:00').padStart(5, '0') + '_' + String(s.ticket_no || '').padStart(8, '0')
      });
    });
    effRaw.forEach(r => {
      const isAh = ahIdSet.has(r.id);
      const isNightRow = isNightDispatchRow(r, targetDate);
      const m3 = Number(ctx.ticketMeters(r) || 0);
      const qtyTxt = m3 !== 0 ? `${ctx.fmtNum(m3, m3 % 1 ? 1 : 0)} m³` : `${ctx.fmtNum(Number(r.qty || 0), 0)} ${r.uom || ''}`.trim();
      const amt = round2(Number(r.total != null ? r.total : (Number(r.cost || 0) + Number(r.trans_cost || 0))));
      const taStamp = getTaStamp('raw_purchases', r);
      stream.push({
        rkey: 'raw_purchases', rid: r.id, company: r.company || 'WTC',
        group: 'raw', kindCls: 'raw', kindLbl: 'Material', isSitePays: Number(r.cost || 0) < 0 && !r.price_pending && !/^(C Return|CR Return|Cash Return|Credit Return|Free|Remove|Config)$/.test(String(r.method || '').trim()) && !(r.return_to_wtc === true && r.in_place_return === true),
        isAfterHours: isAh, isOvertime: Boolean(r.overtime), isNightOp: isNightRow, isPendingPrice: Boolean(r.price_pending), isRepShifted: hasRepShift(r), isTurnaround: Boolean(taStamp && taStamp.turnaround_flagged), turnaroundStamp: taStamp, repDate: repDateOf(r), txDate: txDateOf(r), time: String(r.time || '').slice(0, 5),
        ref: r.ticket_no ? `#${r.ticket_no}` : compactRef(r.name, r.id, 'R'),
        party: capField('supplier', r.site_owner || r.truck_owner || r.site || 'Material Source', 'raw_purchases'), detail: [capField('product', r.product, 'raw_purchases'), capField('site', r.site, 'raw_purchases'), capField('truck', r.truck, 'raw_purchases')].filter(Boolean).join(' · '),
        qtyTxt, amount: amt, inflow: false, tier: 2,
        sortKey: String(r.time || '12:00').padStart(5, '0') + '_' + String(r.ticket_no || '').padStart(8, '0')
      });
    });
    (turnaroundDigest.unpairedFlaggedVisits || []).forEach(v => {
      const onSiteLbl = (typeof window !== 'undefined' && window.MFG_I18N && typeof window.MFG_I18N.t === 'function' && ctx.STATE && ctx.STATE.lang && ctx.STATE.lang !== 'en') ? window.MFG_I18N.t('On site now') : 'On site now';
      const tWin = `${v.arrivalHHMM}${v.departureHHMM ? ' to ' + v.departureHHMM : ' (' + onSiteLbl + ')'}`;
      const capVisitSite = capField('site', v.siteName || 'Verified Gate', 'sites');
      const capVisitEq = capField('equipment', v.equipment, 'equipment');
      stream.push({
        rkey: '', rid: '', company: v.company || 'WTC',
        group: 'fuel_maint', kindCls: 'warn', kindLbl: 'Site Wait',
        isAfterHours: false, isOvertime: false, isRepShifted: false, isTurnaround: true,
        isNonCashVisit: true,
        turnaroundStamp: {
          gate_arrival: v.arrivalHHMM,
          unload_dwell_min: v.durationMin,
          site_departure: v.departureHHMM,
          turnaround_flagged: true,
          on_site_now: v.on_site_now,
          max_site_wait_min: v.maxSiteWaitMin,
          gate_name: capVisitSite
        },
        repDate: '', txDate: v.arrivalDate || targetDate, time: v.arrivalHHMM || '',
        ref: capVisitEq || 'GPS',
        party: capVisitSite,
        detail: [capVisitEq, tWin].filter(Boolean).join(' · '),
        qtyTxt: `${ctx.fmtNum(v.durationMin, 0)} min`, amount: null, inflow: false, tier: 5,
        sortKey: String(v.arrivalHHMM || '12:00').padStart(5, '0') + '_' + String(v.id || '')
      });
    });
    extItems.forEach(ex => {
      stream.push({
        rkey: 'external_movements', rid: ex.id, company: ex.company,
        group: 'external', kindCls: 'ext', kindLbl: ex.isOut ? 'External Out' : 'External In',
        isAfterHours: false, isRepShifted: hasRepShift(ex.row), repDate: repDateOf(ex.row), txDate: txDateOf(ex.row) || targetDate, time: '',
        ref: compactRef(ex.row.name, ex.id, 'EXT'),
        party: capField('counterparty', ex.counterparty, 'external_movements'), detail: ex.notes || ex.kind,
        qtyTxt: ex.lbp ? fmtCompactLbp(ex.lbp) : 'USD', amount: ex.isOut ? -ex.eqAmt : ex.eqAmt,
        inflow: !ex.isOut, tier: 3,
        sortKey: String(Math.round(ex.eqAmt)).padStart(9, '0') + '_' + String(ex.id || '')
      });
    });
    convItems.forEach(cv => {
      stream.push({
        rkey: 'conversions', rid: cv.id, company: cv.company,
        group: 'fx_loans', kindCls: 'fx', kindLbl: 'FX Exchange',
        isAfterHours: false, isRepShifted: hasRepShift(cv.row), repDate: repDateOf(cv.row), txDate: txDateOf(cv.row) || targetDate, time: '',
        ref: compactRef(cv.row.name, cv.id, 'FX'),
        party: cv.dirLabel, detail: `${fmtCompactLbp(cv.lbpMag)} @ ${ctx.fmtNum(cv.rate, 0)}${cv.notes ? ' · ' + cv.notes : ''}`,
        qtyTxt: `@ ${ctx.fmtNum(cv.rate, 0)}`, amount: cv.usdMag,
        inflow: !cv.u2l, tier: 3,
        sortKey: String(Math.round(cv.usdMag)).padStart(9, '0') + '_' + String(cv.id || '')
      });
    });
    loanEvents.forEach(ln => {
      stream.push({
        rkey: ln.rkey, rid: ln.id, company: ln.company,
        group: 'fx_loans', kindCls: 'loan', kindLbl: ln.badge,
        isAfterHours: false, isRepShifted: false, repDate: '', txDate: targetDate, time: '',
        ref: compactRef('', ln.id, 'LN'),
        party: capField('counterparty', ln.party, ln.rkey || 'loans'), detail: ln.notes || (ln.lbp ? fmtCompactLbp(ln.lbp) : 'Treasury Loan'),
        qtyTxt: ln.lbp ? fmtCompactLbp(ln.lbp) : 'USD', amount: ln.isInflow ? ln.eqAmt : -ln.eqAmt,
        inflow: ln.isInflow, tier: 3,
        sortKey: String(Math.round(ln.eqAmt)).padStart(9, '0') + '_' + String(ln.id || '')
      });
    });
    dayRcpts.forEach(r => {
      if (ctx.receiptKind(r) === 'Excluded') return;
      const amt = round2(Number(r.amount || 0) + Number(r.discount || 0));
      stream.push({
        rkey: 'receipts', rid: r.id, company: r.company || 'WTC',
        group: 'ar_ap', kindCls: 'cash', kindLbl: 'Customer Receipt',
        isAfterHours: false, isRepShifted: hasRepShift(r), repDate: repDateOf(r), txDate: txDateOf(r), time: '',
        ref: compactRef(r.reference || r.name, r.id, 'RC'),
        party: capField('customer', r.customer || 'Customer', 'receipts'), detail: `${r.method || 'Cash'} Receipt${Number(r.discount || 0) > 0 ? ' · Discount ' + ctx.fmtUSD(r.discount, 0) : ''}`,
        qtyTxt: r.method || 'Cash', amount: amt, inflow: true, tier: 3,
        sortKey: String(Math.round(Math.abs(amt))).padStart(9, '0') + '_' + String(r.id || '')
      });
    });
    daySets.forEach(s => {
      if (ctx.settlementKind(s) === 'Excluded') return;
      const amt = round2(Number(s.amount || 0) + Number(s.discount || 0));
      stream.push({
        rkey: 'settlements', rid: s.id, company: s.company || 'WTC',
        group: 'ar_ap', kindCls: 'pay', kindLbl: 'Supplier Payment',
        isAfterHours: false, isRepShifted: hasRepShift(s), repDate: repDateOf(s), txDate: txDateOf(s), time: '',
        ref: compactRef(s.invoice || s.reference || s.name, s.id, 'ST'),
        party: capField('supplier', s.supplier || 'Supplier', 'settlements'), detail: `${s.method || 'Cash'} Settlement${Number(s.discount || 0) > 0 ? ' · Discount ' + ctx.fmtUSD(s.discount, 2) : ''}`,
        qtyTxt: s.method || 'Cash', amount: amt, inflow: false, tier: 3,
        sortKey: String(Math.round(Math.abs(amt))).padStart(9, '0') + '_' + String(s.id || '')
      });
    });
    dayExps.forEach(x => {
      const sgn = ctx.expenseSign(x);
      if (!sgn && !ctx.isPendingPriceExpense(x)) return;
      const amt = round2(Number(x.amount || 0) * (sgn || 1));
      stream.push({
        rkey: 'expenses', rid: x.id, company: x.company || 'WTC',
        group: 'expenses', kindCls: 'exp', kindLbl: ctx.isPendingPriceExpense(x) ? 'Pending' : 'Expense',
        isAfterHours: false, isPendingPrice: Boolean(ctx.isPendingPriceExpense(x)), isRepShifted: hasRepShift(x), repDate: repDateOf(x), txDate: txDateOf(x), time: '',
        ref: x.invoice ? `#${x.invoice}` : compactRef(x.reference || x.name, x.id, 'EX'),
        party: capField(x.supplier ? 'supplier' : 'category', x.supplier || x.category || 'Expense', 'expenses'), detail: [capField('category', x.category, 'expenses'), capField('subcategory', x.subcategory, 'expenses'), capField('equipment', x.equipment, 'expenses')].filter(Boolean).join(' · '),
        qtyTxt: Number(x.qty || 0) > 1 ? `${ctx.fmtNum(Number(x.qty), 0)} qty` : (x.method || 'Cash'),
        amount: amt, inflow: false, tier: 4,
        sortKey: String(Math.round(Math.abs(amt))).padStart(9, '0') + '_' + String(x.id || '')
      });
    });
    dayWhMoves.forEach(wm => {
      stream.push({
        rkey: 'warehouse_movements', rid: wm.id, company: wm.company || 'WTC',
        group: 'expenses', kindCls: 'exp', kindLbl: 'Stock',
        isAfterHours: false, isRepShifted: false, repDate: '', txDate: targetDate, time: '',
        ref: compactRef(wm.name, wm.id, 'WH'),
        party: capField('item_name', wm.item_name || 'Warehouse Item', 'warehouse_movements'), detail: [capField('warehouse_location', wm.warehouse_location, 'warehouse_movements'), capField('target_equipment', wm.target_equipment, 'warehouse_movements')].filter(Boolean).join(' · '),
        qtyTxt: `${wm.qty_delta || wm.qty || 0} ${wm.uom || ''}`.trim(), amount: null, inflow: false, tier: 4,
        sortKey: '50_' + String(wm.id || '')
      });
    });
    dayFuels.forEach(fl => {
      const q = Number(fl.litres || 0);
      const itemStr = capField('item', String(fl.item || fl.fuel_type || 'Diesel'), 'fuel_intakes');
      const unitStr = /grease/i.test(itemStr) ? 'kg' : 'L';
      stream.push({
        rkey: 'fuel_intakes', rid: fl.id, company: fl.company || 'WTC',
        group: 'fuel_maint', kindCls: 'fuel', kindLbl: 'Fuel',
        isAfterHours: false, isRepShifted: hasRepShift(fl), repDate: repDateOf(fl), txDate: txDateOf(fl), time: '',
        ref: fl.ticket_no ? `#${fl.ticket_no}` : compactRef(fl.name, fl.id, 'FL'),
        party: capField('equipment', fl.equipment || 'Plant Tank', 'fuel_intakes'), detail: [itemStr, capField('driver', fl.driver, 'fuel_intakes')].filter(Boolean).join(' · '),
        qtyTxt: `${ctx.fmtNum(q, q % 1 ? 1 : 0)} ${unitStr}`, amount: null, inflow: false, tier: 5,
        sortKey: String(Math.round(q)).padStart(7, '0') + '_' + String(fl.id || '')
      });
    });
    dayMalfs.forEach(mf => {
      const mfItem = capField('item', String(mf.item || 'Diesel').trim() || 'Diesel', 'fuel_malfunctions');
      const mfUom = String(mf.uom || (/grease|تشحيم|مشحمة/i.test(mfItem) ? 'kg' : 'L')).trim() || 'L';
      const mfQty = Number(mf.litres != null ? mf.litres : (mf.qty || 0));
      const isDieselMf = /diesel|mazout/i.test(mfItem);
      stream.push({
        rkey: 'fuel_malfunctions', rid: mf.id, company: mf.company || 'WTC',
        group: 'fuel_maint', kindCls: 'maint', kindLbl: isDieselMf ? 'Tank Variance' : 'Stock Variance',
        isAfterHours: false, isException: true, isRepShifted: hasRepShift(mf), repDate: repDateOf(mf), txDate: targetDate, time: '',
        ref: mf.ticket_no ? `#${mf.ticket_no}` : compactRef(mf.name, mf.id, 'MF'),
        party: `${mfItem} · ${mf.discrepancy_type || 'Malfunction'}`, detail: safeNotes(ctx, mf.notes) || capField('equipment', mf.equipment, 'fuel_malfunctions') || (isDieselMf ? 'Diesel Tank' : (capField('category', mf.category, 'fuel_malfunctions') || 'Inventory')),
        qtyTxt: `${ctx.fmtNum(mfQty, mfQty % 1 ? 1 : 0)} ${mfUom}`, amount: null, inflow: false, tier: 5,
        sortKey: '90_' + String(mf.id || '')
      });
    });
    dayOilLogs.forEach(ol => {
      stream.push({
        rkey: 'equipment_oil_logs', rid: ol.id, company: ol.company || 'WTC',
        group: 'fuel_maint', kindCls: 'maint', kindLbl: 'Oil Log',
        isAfterHours: false, isRepShifted: false, repDate: '', txDate: targetDate, time: '',
        ref: compactRef(ol.name, ol.id, 'OIL'),
        party: capField('equipment', ol.equipment || 'Equipment', 'equipment_oil_logs'), detail: [capField('oil_type', ol.oil_type, 'equipment_oil_logs'), ol.service_action].filter(Boolean).join(' · '),
        qtyTxt: `${ctx.fmtNum(Number(ol.qty || 0), 0)} L`, amount: Number(ol.cost_usd || 0) || null, inflow: false, tier: 5,
        sortKey: '85_' + String(ol.id || '')
      });
    });
    dayRepairs.forEach(rp => {
      stream.push({
        rkey: 'equipment_repairs', rid: rp.id, company: rp.company || 'WTC',
        group: 'fuel_maint', kindCls: 'maint', kindLbl: 'Repair',
        isAfterHours: false, isRepShifted: false, repDate: '', txDate: targetDate, time: '',
        ref: compactRef(rp.name, rp.id, 'RP'),
        party: capField('equipment', rp.equipment || 'Equipment', 'equipment_repairs'), detail: [rp.repair_source, safeNotes(ctx, rp.notes)].filter(Boolean).join(' · '),
        qtyTxt: 'Maintenance', amount: Number(rp.total_cost || rp.cost || 0) || null, inflow: false, tier: 5,
        sortKey: '84_' + String(rp.id || '')
      });
    });
    dayDefects.forEach(df => {
      stream.push({
        rkey: 'equipment_defects', rid: df.id, company: df.company || 'WTC',
        group: 'fuel_maint', kindCls: /grave|crit/i.test(String(df.severity || '')) ? 'crit' : 'maint', kindLbl: 'Defect',
        isAfterHours: false, isException: true, isRepShifted: false, repDate: '', txDate: targetDate, time: '',
        ref: compactRef(df.name, df.id, 'DF'),
        party: capField('equipment', df.equipment || 'Equipment', 'equipment_defects'), detail: [df.severity, capField('part_name', df.part_name, 'equipment_defects'), safeNotes(ctx, df.description || df.notes)].filter(Boolean).join(' · '),
        qtyTxt: df.status || 'Open', amount: null, inflow: false, tier: 5,
        sortKey: '83_' + String(df.id || '')
      });
    });
    dayCoEquip.forEach(ce => {
      stream.push({
        rkey: 'company_equipment', rid: ce.id, company: ce.company || 'WTC',
        group: 'fuel_maint', kindCls: 'fuel', kindLbl: 'New Unit',
        isAfterHours: false, isRepShifted: false, repDate: '', txDate: targetDate, time: '',
        ref: compactRef(ce.equipment, ce.id, 'EQ'),
        party: capField('equipment', ce.equipment || 'Truck', 'company_equipment'), detail: [ce.ownership, capField('supplier', ce.supplier, 'company_equipment')].filter(Boolean).join(' · '),
        qtyTxt: ce.status || 'Active', amount: null, inflow: false, tier: 5,
        sortKey: '80_' + String(ce.id || '')
      });
    });
    daySals.forEach(sa => {
      const lbp = Number(sa.lbp_amount || 0);
      const usd = lbp ? Number(sa.usd_amount || 0) : Number(sa.amount || 0);
      const eq = round2(usd + (lbp ? lbp / fxRate : 0));
      stream.push({
        rkey: 'salaries', rid: sa.id, company: sa.company || 'WTC',
        group: 'team', kindCls: 'team', kindLbl: 'Payroll',
        isAfterHours: false, isRepShifted: hasRepShift(sa), repDate: repDateOf(sa), txDate: txDateOf(sa) || targetDate, time: '',
        ref: compactRef(sa.name, sa.id, 'SAL'),
        party: sa.staff || 'Staff', detail: [sa.payroll_month, sa.method].filter(Boolean).join(' · '),
        qtyTxt: lbp ? fmtCompactLbp(lbp) : 'USD', amount: eq, inflow: false, tier: 6,
        sortKey: String(Math.round(eq)).padStart(9, '0') + '_' + String(sa.id || '')
      });
    });
    dayEmps.forEach(em => {
      stream.push({
        rkey: 'employments', rid: em.id, company: em.company || 'WTC',
        group: 'team', kindCls: 'team', kindLbl: 'Contract',
        isAfterHours: false, isRepShifted: false, repDate: '', txDate: targetDate, time: '',
        ref: compactRef(em.name, em.id, 'EMP'),
        party: em.staff || 'Employee', detail: `${em.type || 'Staff'} Contract Started`,
        qtyTxt: `${em.working_days || 30}d/mo`, amount: Number(em.salary_usd || 0) || null, inflow: false, tier: 6,
        sortKey: '75_' + String(em.id || '')
      });
    });
    dayAtt.forEach((at, atIdx) => {
      const isAbs = /absent|leave|off|sick/i.test(String(at.status || at.type || '')) || Number(at.leave_days || 0) > 0;
      const oth = Number(at.overtime_hours || 0);
      const isAttNight = !isAbs && (oth > 0 || isNightClockTime(at.in_time, at.company || 'WTC', txDateOf(at) || targetDate));
      const payUsd = round2(Number(at.payroll_impact_usd || 0));
      const shiftTxt = at.in_time && at.out_time ? `${at.in_time}-${at.out_time}` : (at.status || 'Shift');
      stream.push({
        rkey: 'attendance', rid: at.id, company: at.company || 'WTC',
        group: 'team', kindCls: isAbs ? 'crit' : (oth > 0 ? 'loan' : 'team'),
        kindLbl: isAbs ? 'Absent' : (oth > 0 ? `+${ctx.fmtNum(oth, 0)}h Overtime` : 'Shift'),
        isAfterHours: false, isOvertime: oth > 0, isNightOp: isAttNight, isException: isAbs,
        isRepShifted: hasRepShift(at), repDate: repDateOf(at), txDate: txDateOf(at) || targetDate,
        time: String(at.in_time || '').slice(0, 5),
        ref: compactRef(at.name, at.id, 'ATT', atIdx + 1),
        party: at.staff || 'Staff', detail: `${shiftTxt}${at.worked_hours ? ` · ${ctx.fmtNum(at.worked_hours, 0)}h` : ''}`,
        qtyTxt: isAbs ? 'Absent' : (oth > 0 ? `+${ctx.fmtNum(oth, 1)}h Overtime` : `${ctx.fmtNum(at.worked_hours || 0, 0)}h`),
        amount: payUsd > 0 ? payUsd : null, inflow: false, tier: 6,
        sortKey: String(Math.round(oth * 10 + (isAbs ? 500 : 0))).padStart(6, '0') + '_' + String(at.id || '')
      });
    });
    dayRegAdds.forEach((ad, adIdx) => {
      const r = ad.row || {};
      stream.push({
        rkey: ad.rkey, rid: r.id, company: r.company || 'WTC',
        group: 'team', kindCls: 'rule', kindLbl: ad.cleanLabel || ad.label || 'Master',
        isAfterHours: false, isRepShifted: false, repDate: '', txDate: targetDate, time: '',
        ref: compactRef('', r.id, 'MST', adIdx + 1),
        party: ad.cleanName || r.name || '-', detail: ad.cleanSub || 'Master Registry',
        qtyTxt: 'New', amount: null, inflow: false, tier: 6,
        sortKey: '70_' + String(r.id || '')
      });
    });

    stream.sort((a, b) => {
      if (a.isAfterHours !== b.isAfterHours) return a.isAfterHours ? -1 : 1;
      if (a.tier !== b.tier) return a.tier - b.tier;
      return b.sortKey.localeCompare(a.sortKey);
    });

    const prevCalendarDate = shiftIsoDays(targetDate, -1);
    const nextCalendarDate = shiftIsoDays(targetDate, 1);

    const s25Enabled = typeof ctx.isAlertRuleEnabled === 'function' ? ctx.isAlertRuleEnabled('S25') : true;
    const ghostNightDigest = (s25Enabled && typeof window !== 'undefined' && window.MFG_TELEMATICS && typeof window.MFG_TELEMATICS.computeOffHoursGhostLoadDigest === 'function')
      ? window.MFG_TELEMATICS.computeOffHoursGhostLoadDigest({
          industry: 'Manufacturing',
          companyScope: STATE.company,
          dateIso: targetDate,
          lookbackDays: 7
        })
      : { trackedUnitCount: 0, flaggedExits: [], flaggedCount: 0, pendingGraceExits: [], pendingGraceCount: 0, flaggedDatesCount: 0, graceHourStr: '11:00 AM', totalOffHoursExits: 0 };

    const offHoursAttPool = overnightBridge
      ? dayAtt
      : (idx.attByDate.get(targetDate) || []).filter(a => {
          const isAbs = /absent|leave|off|sick/i.test(String((a && (a.status || a.type)) || '')) || Number((a && a.leave_days) || 0) > 0;
          return !isAbs && (Number((a && a.overtime_hours) || 0) > 0 || isRecordOffHours(ctx, a, targetDate));
        });
    const offHoursAttCoSet = new Set(offHoursAttPool.map(a => norm((a && a.company) || '')).filter(Boolean));
    const zeroStaffTktIdSet = new Set();
    let offHoursZeroStaffLoads = 0;
    const offSalesPool = overnightBridge ? effSales : offHoursSalesList;
    const offRawPool = overnightBridge ? effRaw : offHoursRawList;
    offSalesPool.forEach(t => {
      if (!t || ctx.ticketSign(t) !== 1) return;
      const coK = norm(t.company || 'WTC');
      if (!offHoursAttCoSet.has(coK)) {
        offHoursZeroStaffLoads += 1;
        if (t.id) zeroStaffTktIdSet.add(t.id);
      }
    });
    offRawPool.forEach(r => {
      if (!r) return;
      const coK = norm(r.company || 'WTC');
      if (!offHoursAttCoSet.has(coK)) {
        offHoursZeroStaffLoads += 1;
        if (r.id) zeroStaffTktIdSet.add(r.id);
      }
    });

    const offHoursUnpricedSalesCount = offSalesPool.filter(t => t && ctx.ticketSign(t) === 1 && Number(t.unit_price || 0) <= 0 && Number(t.total_ttc != null ? t.total_ttc : (t.total || 0)) <= 0).length;
    const offHoursUnpricedRawCount = offRawPool.filter(r => r && Number(r.total != null ? r.total : (Number(r.cost || 0) + Number(r.trans_cost || 0))) <= 0).length;
    const offHoursPendingExpCount = (shiftScope === 'off_hours')
      ? pendingExps.length
      : (idx.expByDate.get(targetDate) || []).filter(x => x && ctx.isPendingPriceExpense(x) && isRecordOffHours(ctx, x, targetDate, ahIdSet)).length;
    const offHoursUnpricedCount = offHoursUnpricedSalesCount + offHoursUnpricedRawCount + offHoursPendingExpCount;

    const evalNightCashForDate = dtIso => {
      const cashByCo = new Map();
      const bump = (coRaw, usdAmt, lbpAmt) => {
        const coKey = String(coRaw || 'WTC').trim() || 'WTC';
        const cur = cashByCo.get(coKey) || { usd: 0, lbp: 0 };
        cashByCo.set(coKey, {
          usd: round2(cur.usd + Math.max(0, Number(usdAmt || 0))),
          lbp: Math.round(cur.lbp + Math.max(0, Number(lbpAmt || 0)))
        });
      };
      const dtPrev = shiftIsoDays(dtIso, -1);
      // Attribute each Yesterday After-Hours ticket strictly to its rolled-forward morning date (dtIso),
      // so a yestDate after_hours ticket never double-fires in both today's nightCashHandover and priorNightCashHandover.
      const dtSales = (idx.salesByDate.get(dtIso) || []).filter(t => isNightDispatchRow(t, dtIso) && !isAfterHoursTicket(t))
        .concat((idx.salesByDate.get(dtPrev) || []).filter(t => isAfterHoursTicket(t)));
      dtSales.forEach(t => {
        if (!t || ctx.ticketSign(t) !== 1 || !ctx.isCashSaleTicket(t)) return;
        const tot = Number(t.total_ttc != null ? t.total_ttc : (t.total || 0));
        const lbp = Number(t.lbp_amount || 0);
        if (tot > 0 || lbp > 0) bump(t.company || 'WTC', tot, lbp);
      });
      (idx.rcptByDate.get(dtIso) || []).filter(r => isRecordOffHours(ctx, r, dtIso)).forEach(r => {
        if (!r || ctx.receiptKind(r) !== 'Settlement' || isCarried(r)) return;
        if (/bank|transfer|check|cheque|wire|card/i.test(String(r.method || ''))) return;
        const lbp = Number(r.lbp_amount || 0);
        const usd = lbp ? Number(r.usd_amount || 0) : (Number(r.amount || 0) + Number(r.discount || 0));
        if (usd > 0 || lbp > 0) bump(r.company || 'WTC', usd, lbp);
      });
      if (ctx.nightCashApi && typeof ctx.nightCashApi.evaluateNightCashScope === 'function') {
        return ctx.nightCashApi.evaluateNightCashScope({
          industry: 'Manufacturing',
          companyScope: STATE.company,
          dateIso: dtIso,
          nightCashByCompany: cashByCo
        });
      }
      let totalUsd = 0, totalLbp = 0;
      for (const v of cashByCo.values()) { totalUsd = round2(totalUsd + v.usd); totalLbp += v.lbp; }
      return {
        industry: 'Manufacturing',
        dateIso: dtIso,
        hasCash: totalUsd > 0.005 || totalLbp > 0,
        totalUsd,
        totalLbp,
        verifiedUsd: 0,
        verifiedLbp: 0,
        deltaUsd: totalUsd,
        deltaLbp: totalLbp,
        anyDeltaAfterCheck: false,
        allVerified: false,
        needsAttention: false,
        items: []
      };
    };
    const nightCashHandover = evalNightCashForDate(targetDate);
    const priorNightCashHandover = yestDate ? evalNightCashForDate(yestDate) : { hasCash: false, needsAttention: false, totalUsd: 0, deltaUsd: 0 };

    return {
      idx,
      targetDate,
      yestDate,
      fxRate,
      prevDate: prevCalendarDate >= ctx.MIN_DATE ? prevCalendarDate : '',
      nextDate: nextCalendarDate <= ctx.MAX_DATE ? nextCalendarDate : '',
      includeAh,
      ahAvailableCount,
      ahAvailableUsd,
      ahSalesCount: ahSalesAll.length,
      ahRawCount: ahRawAll.length,
      salesSum,
      salesTodayOnly,
      salesAhSum,
      rawSum,
      rawTodayOnly,
      rawAhSum,
      // Commercial & Agreements
      dayPriceRules,
      recentWeekRules,
      dayCreditTerms,
      dayOtRates,
      dayVatInvoices,
      dayJvDists,
      dayFxRates,
      dayVatRates,
      newPoliciesCount,
      agreedSalesLoads,
      spotSalesLoads,
      belowAgreedLoads,
      lapsedSalesLoads,
      belowShortfallUsd,
      agreedRawLoads,
      activeRulesUsed,
      rateAuditRows,
      belowTicketEvents,
      vatBilledTodayTtc,
      vatBilledTodayTax,
      jvDistTodayUsd,
      // Expenses & Warehouse
      expTotal,
      expExVat,
      cashExp,
      cashExpLbp,
      creditExp,
      expCount,
      pendingExps,
      expCategoryRows,
      expenseBillRows,
      dayExpItems,
      dayWhMoves,
      whStockedItems,
      whAllocatedItems,
      whMoveInCount,
      whMoveOutCount,
      // Treasury, External, FX & Loans
      arCollected,
      arDiscUsd,
      arRcptCount,
      dayRcpts,
      apPaid,
      apDiscUsd,
      apSetCount,
      daySets,
      salariesPaid,
      salariesLbp,
      salCount: daySals.length,
      daySals,
      extInUsd,
      extInLbp,
      extInEq,
      extInCount,
      extOutUsd,
      extOutLbp,
      extOutEq,
      extOutCount,
      extItems,
      u2lCount,
      u2lUsd,
      u2lLbp,
      l2uCount,
      l2uUsd,
      l2uLbp,
      totConvUsd,
      totConvLbp,
      avgConvRate,
      convItems,
      loanInEq,
      loanOutEq,
      loanEvents,
      cashMoveRows,
      grossMargin,
      gmPct,
      operatingProfit,
      opMarginPct,
      cashInflow,
      cashOutflow,
      netCashFlow,
      tillUsd,
      tillLbp,
      tillIsDated,
      liveTillUsd,
      liveTillLbp,
      // Plant, Fleet, Maintenance & Team
      activeTrucksCount: activeTruckSet.size,
      companyFleetTrips,
      haulerTrips,
      dieselIssuedL: round2(dieselIssuedL),
      dieselBoughtL: round2(dieselBoughtL),
      lubeL: round2(lubeL),
      greaseKg: round2(greaseKg),
      fuelFillsCount: dayFuels.length,
      dayFuels,
      fuelSortedRows,
      fuelUnitRows,
      closingTankL,
      closingTankLbl,
      dayMalfs,
      malfNetL,
      openCritDefects,
      dayDefects,
      dayRepairs,
      dayOilLogs,
      dayPartMoves,
      dayCoEquip,
      dayAdjWins,
      activeStaffCount: activeStaffSet.size,
      presentAttCount,
      kioskPunchTodayCount,
      absentCount,
      dayAtt,
      attSortedRows,
      dayEmps,
      dayLogAllows,
      dayFlEntries,
      dayFlPays,
      dayRegAdds,
      driverTripsByNorm,
      daytimeWin,
      shiftScope,
      overnightBridge,
      ghostNightDigest,
      offHoursZeroStaffLoads,
      zeroStaffTktIdSet,
      offHoursUnpricedCount,
      nightCashHandover,
      priorNightCashHandover,
      salesSumAll,
      rawSumAll,
      offHoursSalesSum,
      offHoursRawSum,
      untimedHiddenCount,
      transportSummary,
      otTotalLoads: salesSum.otLoads + rawSum.otLoads,
      nightOpsCount: fullNightOpsCount,
      attOtHours: round2(attOtHours),
      attOtStaffCount,
      attOtPayUsd,
      repShiftedCount,
      exceptionCount,
      turnaroundDigest,
      ahIdSet,
      bottleneckCount: turnaroundDigest.flaggedCount || 0,
      bottleneckThresholdMin: turnaroundDigest.maxSiteWaitMin || 45,
      avg7Sales,
      avg7Profit,
      norm7,
      pulseRows,
      hourBuckets,
      entityRows,
      customerRows,
      quarryGroupRows,
      productRows,
      stream
    };
  }

  function renderPulseSvg(ctx, dm, chartMode) {
    const { esc, fmtUSD, fmtUSDk, fmtNum } = ctx;
    const W = 540, H = 108, padL = 42, padR = 10, padT = 10, padB = 20;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    if (chartMode === 'hours') {
      const buckets = (dm.hourBuckets || []).filter(b => {
        if (b.key === 'ah') return Boolean(dm.includeAh) && dm.shiftScope !== 'day';
        if (dm.shiftScope === 'off_hours') return b.key === 'pre' || b.key === 'eve';
        if (dm.shiftScope === 'day') return b.key === 'am' || b.key === 'mid' || b.key === 'pm';
        if (b.key === 'pre') return b.salesLoads > 0 || b.rawLoads > 0;
        return true;
      });
      let maxLoads = 2;
      buckets.forEach(b => {
        if (b.salesLoads > maxLoads) maxLoads = b.salesLoads;
        if (b.rawLoads > maxLoads) maxLoads = b.rawLoads;
      });
      maxLoads = Math.ceil(maxLoads * 1.15);
      const grpW = plotW / buckets.length;
      const barW = Math.min(22, Math.max(8, grpW * 0.28));

      const grid = [0, 0.5, 1].map(f => {
        const y = (padT + plotH * (1 - f)).toFixed(1);
        const val = Math.round(maxLoads * f);
        return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="rgba(128,138,158,0.18)" stroke-dasharray="3 3"/>
                <text x="${padL - 5}" y="${Number(y) + 3}" text-anchor="end" font-size="9" fill="var(--muted)">${val}</text>`;
      }).join('');

      const bars = buckets.map((b, i) => {
        const cx = padL + grpW * (i + 0.5);
        const hSales = Math.max(b.salesLoads > 0 ? 3 : 0, (b.salesLoads / maxLoads) * plotH);
        const hRaw = Math.max(b.rawLoads > 0 ? 3 : 0, (b.rawLoads / maxLoads) * plotH);
        const ySales = padT + plotH - hSales;
        const yRaw = padT + plotH - hRaw;
        const isAhSlot = b.key === 'ah';
        const popSpec = JSON.stringify({
          title: `${b.label} · ${b.sub}`,
          badge: `${b.salesLoads + b.rawLoads} loads`,
          rows: [
            { label: 'Sales Dispatches', value: `${fmtNum(b.salesLoads)} loads (${fmtUSD(b.salesTtc, 0)})`, color: '#2356A8' },
            { label: 'Material & Transport', value: `${fmtNum(b.rawLoads)} loads (${fmtUSD(b.rawCost, 0)})`, color: '#C0892F' }
          ],
          footer: isAhSlot ? 'Logged via Yesterday After-Hours button' : `Transaction Date ${dm.targetDate}`
        });
        return `
          <g class="dops-bar-group" data-chart-pop="${esc(popSpec)}">
            <rect class="dops-hover-bg" x="${(padL + grpW * i + 2).toFixed(1)}" y="${padT}" width="${(grpW - 4).toFixed(1)}" height="${plotH}" rx="4" fill="${isAhSlot ? 'rgba(192,137,47,0.10)' : 'rgba(35,86,168,0.06)'}" opacity="${isAhSlot ? '0.85' : '0'}"/>
            <rect x="${(cx - barW - 1.5).toFixed(1)}" y="${ySales.toFixed(1)}" width="${barW.toFixed(1)}" height="${hSales.toFixed(1)}" rx="2.5" fill="var(--chart-navy, #2356A8)"/>
            <rect x="${(cx + 1.5).toFixed(1)}" y="${yRaw.toFixed(1)}" width="${barW.toFixed(1)}" height="${hRaw.toFixed(1)}" rx="2.5" fill="var(--chart-brass, #C0892F)"/>
            <text x="${cx.toFixed(1)}" y="${H - 5}" text-anchor="middle" font-size="9" font-weight="${isAhSlot ? '700' : '600'}" fill="${isAhSlot ? 'var(--brass-strong, var(--brass))' : 'var(--muted)'}">${esc(b.label)}</text>
          </g>
        `;
      }).join('');

      return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Hourly dispatch rhythm">${grid}${bars}</svg>`;
    }

    const rows = dm.pulseRows;
    const canSeeBooks = resolveDopsPerms(ctx).canFullPnl;
    let maxPos = 100;
    let minProf = 0;
    rows.forEach(r => {
      if (r.salesTtc > maxPos) maxPos = r.salesTtc;
      if (canSeeBooks && r.outlay > maxPos) maxPos = r.outlay;
      if (canSeeBooks && r.opProfit > maxPos) maxPos = r.opProfit;
      if (canSeeBooks && r.opProfit < minProf) minProf = r.opProfit;
    });
    maxPos *= 1.14;
    if (minProf < 0) minProf *= 1.14;
    const span = Math.max(100, maxPos - minProf);
    const yAt = v => padT + ((maxPos - v) / span) * plotH;
    const yZero = yAt(0);

    const grpW = plotW / Math.max(1, rows.length);
    const barW = canSeeBooks ? Math.min(17, Math.max(6, grpW * 0.24)) : Math.min(24, Math.max(8, grpW * 0.42));

    const gridLines = [0, 0.5, 1].map(f => {
      const y = (padT + plotH * (1 - f)).toFixed(1);
      const val = minProf + span * f;
      return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="rgba(128,138,158,0.18)" stroke-dasharray="3 3"/>
              <text x="${padL - 5}" y="${Number(y) + 3}" text-anchor="end" font-size="9" fill="var(--muted)">${fmtUSDk(val)}</text>`;
    }).join('');
    const zeroGuide = minProf < -1
      ? `<line x1="${padL}" y1="${yZero.toFixed(1)}" x2="${W - padR}" y2="${yZero.toFixed(1)}" stroke="rgba(128,138,158,0.45)" stroke-dasharray="2 2"/>`
      : '';
    const grid = gridLines + zeroGuide;

    const profitPts = [];
    const bars = rows.map((r, i) => {
      const cx = padL + grpW * (i + 0.5);
      const isSelected = r.date === dm.targetDate;
      const ySales = r.salesTtc > 0 ? Math.min(yZero - 2.5, yAt(r.salesTtc)) : yZero;
      const hSales = Math.max(0, yZero - ySales);
      const yOut = (canSeeBooks && r.outlay > 0) ? Math.min(yZero - 2.5, yAt(r.outlay)) : yZero;
      const hOut = canSeeBooks ? Math.max(0, yZero - yOut) : 0;
      if (canSeeBooks) {
        const yProf = yAt(Number(r.opProfit || 0));
        profitPts.push({ x: cx, y: yProf, pos: r.opProfit >= 0 });
      }

      const popSpec = JSON.stringify(canSeeBooks ? {
        title: fmtHumanDay(r.date),
        badge: isSelected ? 'Selected Day' : 'Click to inspect',
        badgeTone: r.opProfit >= 0 ? 'good' : 'crit',
        rows: [
          { label: 'Sales Revenue', value: `${fmtUSD(r.salesTtc, 0)} (${fmtNum(r.salesLoads)} loads)`, color: '#2356A8' },
          { label: 'Material + Expenses', value: `${fmtUSD(r.outlay, 0)} (${fmtNum(r.rawLoads)} loads)`, color: '#C0892F' },
          { label: 'Day Operating Profit', value: fmtUSD(r.opProfit, 0), color: r.opProfit >= 0 ? '#1F7A4C' : '#C8333B', tone: r.opProfit >= 0 ? 'good' : 'crit', isTotal: true }
        ],
        footer: r.ahLoads > 0 ? `Includes ${r.ahLoads} Yesterday After-Hours tickets · Tx Date Basis` : 'Transaction Date Basis (click bar to open day)'
      } : {
        title: fmtHumanDay(r.date),
        badge: isSelected ? 'Selected Day' : 'Click to inspect',
        rows: [
          { label: 'Sales Revenue', value: `${fmtUSD(r.salesTtc, 0)} (${fmtNum(r.salesLoads)} loads)`, color: '#2356A8', isTotal: true }
        ],
        footer: 'Click bar to open day'
      });

      return `
        <g class="dops-bar-group" data-dops-pick-date="${esc(r.date)}" data-chart-pop="${esc(popSpec)}">
          <rect class="dops-hover-bg" x="${(padL + grpW * i + 2).toFixed(1)}" y="${padT - 2}" width="${(grpW - 4).toFixed(1)}" height="${plotH + 4}" rx="5" fill="${isSelected ? 'rgba(192,137,47,0.12)' : 'rgba(35,86,168,0.06)'}" stroke="${isSelected ? 'rgba(192,137,47,0.45)' : 'none'}" stroke-width="1" opacity="${isSelected ? '1' : '0'}"/>
          ${canSeeBooks
            ? `<rect x="${(cx - barW - 1.5).toFixed(1)}" y="${ySales.toFixed(1)}" width="${barW.toFixed(1)}" height="${hSales.toFixed(1)}" rx="2.2" fill="var(--chart-navy, #2356A8)"/>
               <rect x="${(cx + 1.5).toFixed(1)}" y="${yOut.toFixed(1)}" width="${barW.toFixed(1)}" height="${hOut.toFixed(1)}" rx="2.2" fill="var(--chart-brass, #C0892F)"/>`
            : `<rect x="${(cx - barW / 2).toFixed(1)}" y="${ySales.toFixed(1)}" width="${barW.toFixed(1)}" height="${hSales.toFixed(1)}" rx="2.2" fill="var(--chart-navy, #2356A8)"/>`}
          <text x="${cx.toFixed(1)}" y="${H - 5}" text-anchor="middle" font-size="9" font-weight="${isSelected ? '700' : '500'}" fill="${isSelected ? 'var(--ink)' : 'var(--muted)'}">${esc(fmtAxisDay(r.date))}</text>
        </g>
      `;
    }).join('');

    const polyLine = canSeeBooks && profitPts.length > 1
      ? `<polyline fill="none" stroke="var(--chart-good, #1F7A4C)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" points="${profitPts.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}" pointer-events="none"/>`
      : '';
    const dots = canSeeBooks
      ? profitPts.map(p => `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3" fill="${p.pos ? 'var(--chart-good, #1F7A4C)' : 'var(--chart-crit, #C8333B)'}" stroke="var(--surface)" stroke-width="1.2" pointer-events="none"/>`).join('')
      : '';

    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="7-day transaction pulse">${grid}${bars}${polyLine}${dots}</svg>`;
  }

    function renderMiniSparkBars(ctx, dm) {
    const { esc, fmtUSD, fmtNum } = ctx;
    const rows = dm.pulseRows || [];
    if (!rows.length) return '';
    const canSeeBooks = resolveDopsPerms(ctx).canFullPnl;
    let maxVal = 100;
    rows.forEach(r => {
      if (r.salesTtc > maxVal) maxVal = r.salesTtc;
      if (canSeeBooks && r.outlay > maxVal) maxVal = r.outlay;
    });
    return `
      <div class="dops-mini-spark" role="group" aria-label="7-day operating pulse">
        ${rows.map(r => {
          const isSel = r.date === dm.targetDate;
          const hSalesPx = Math.max(r.salesTtc > 0 ? 4 : 2, Math.min(20, Math.round((r.salesTtc / maxVal) * 20)));
          const hRawPx = Math.max(r.outlay > 0 ? 3 : 2, Math.min(20, Math.round((r.outlay / maxVal) * 20)));
          const popSpec = JSON.stringify(canSeeBooks ? {
            title: fmtHumanDay(r.date),
            badge: isSel ? 'Selected Day' : 'Click to open',
            badgeTone: r.opProfit >= 0 ? 'good' : 'crit',
            rows: [
              { label: 'Sales Revenue', value: `${fmtUSD(r.salesTtc, 0)} (${fmtNum(r.salesLoads)} loads)`, color: '#2356A8' },
              { label: 'Material + Expenses', value: `${fmtUSD(r.outlay, 0)} (${fmtNum(r.rawLoads)} loads)`, color: '#C0892F' },
              { label: 'Operating Profit', value: fmtUSD(r.opProfit, 0), color: r.opProfit >= 0 ? '#1F7A4C' : '#C8333B', isTotal: true }
            ]
          } : {
            title: fmtHumanDay(r.date),
            badge: isSel ? 'Selected Day' : 'Click to open',
            rows: [
              { label: 'Sales Revenue', value: `${fmtUSD(r.salesTtc, 0)} (${fmtNum(r.salesLoads)} loads)`, color: '#2356A8', isTotal: true }
            ]
          });
          return `
            <button type="button" class="dops-spark-col${isSel ? ' is-sel' : ''}" data-dops-pick-date="${esc(r.date)}" data-chart-pop="${esc(popSpec)}">
              <span class="dops-spark-track"><span class="dops-spark-bar sales" style="height:${hSalesPx}px"></span>${canSeeBooks ? `<span class="dops-spark-bar raw" style="height:${hRawPx}px"></span>` : ''}</span>
              <span class="dops-spark-lbl">${esc(fmtAxisDay(r.date).split(' ')[0])}</span>
            </button>
          `;
        }).join('')}
      </div>
    `;
  }

  function renderTurnaroundBadgeHtml(ctx, stamp, aggStats) {
    const { esc, fmtNum } = ctx;
    if (stamp && stamp.unload_dwell_min != null) {
      const flagged = Boolean(stamp.turnaround_flagged);
      const depTxt = stamp.on_site_now ? 'On site now' : (stamp.site_departure ? `Departure ${stamp.site_departure}` : 'Closed');
      const tip = `Gate Arrival ${stamp.gate_arrival || '-'} · Dwell ${fmtNum(stamp.unload_dwell_min, 0)} min · ${depTxt}`;
      return `<span class="dops-dwell-badge${flagged ? ' is-warn' : ''}" data-no-i18n="1" data-ui-tip="${esc(tip)}">${fmtNum(stamp.unload_dwell_min, 0)}m${stamp.on_site_now ? ' live' : ''}</span>`;
    }
    if (aggStats && aggStats.waitCount > 0 && aggStats.waitMaxMin > 0) {
      const flagged = Boolean(aggStats.waitFlagged > 0);
      const tip = `${fmtNum(aggStats.waitCount, 0)} GPS gate visits · max ${fmtNum(aggStats.waitMaxMin, 0)} min wait`;
      return `<span class="dops-dwell-badge${flagged ? ' is-warn' : ''}" data-no-i18n="1" data-ui-tip="${esc(tip)}">${fmtNum(aggStats.waitMaxMin, 0)}m${aggStats.waitOnSite ? ' live' : ''}</span>`;
    }
    return '';
  }

  function resolveTaStamp(dm, tbl, r) {
    if (!r) return null;
    const k = r.id != null ? `${tbl}:${r.id}` : '';
    const paired = dm && dm.turnaroundDigest && dm.turnaroundDigest.pairedTickets;
    if (k && paired && paired.has(k)) return paired.get(k);
    return (typeof window !== 'undefined' && window.MFG_TELEMATICS && typeof window.MFG_TELEMATICS.getTicketTurnaroundStamp === 'function')
      ? window.MFG_TELEMATICS.getTicketTurnaroundStamp(tbl, r)
      : null;
  }

  function renderPanel1Sales(ctx, dm, lens, isSingleCo) {
    const { esc, ic, fmtUSD, fmtUSDk, fmtNum, coBadge, relLink, norm } = ctx;
    const perms = resolveDopsPerms(ctx);
    const qFilter = String(ctx.STATE.dailyOpsQuickFilter || 'all');
    const qNorm = String(ctx.STATE.dailyOpsQuickSearch || '').trim().toLowerCase();
    const isFiltered = qFilter !== 'all' || Boolean(qNorm);
    const round2 = ctx.round2;
    const expMap = ctx.STATE.dailyOpsExpanded || {};

    if (lens === 'chart') {
      const topCusts = dm.customerRows.filter(c => c.ttc > 0).slice(0, 3);
      const maxCust = topCusts.length ? Math.max(1, topCusts[0].ttc) : 1;
      return `
        <div class="dops-card-body">
          <div class="dops-pulse-wrap is-tall" id="dopsChartWrap">
            ${renderPulseSvg(ctx, dm, 'pulse')}
          </div>
          <div class="dops-top-bars">
            ${topCusts.map(c => {
              const pct = Math.min(100, Math.max(4, Math.round((c.ttc / maxCust) * 100)));
              return `
                <div class="dops-hbar-row" data-dops-lens="comm:pulse">
                  <div class="dops-hbar-name">${esc(c.name)}</div>
                  <div class="dops-hbar-meta">${fmtNum(c.loads)} loads · ${fmtNum(c.m3, 0)} m³</div>
                  <div class="dops-hbar-val">
                    <div class="dops-bar-track"><div class="dops-bar-fill" style="width:${pct}%"></div></div>
                    <strong>${fmtUSD(c.ttc, 0)}</strong>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      `;
    }

    if (lens === 'grades') {
      const pRows = dm.productRows.filter(r => matchesQuickSearch(qNorm, [r.name]));
      const eRows = !isSingleCo ? dm.entityRows.filter(r => matchesQuickSearch(qNorm, [r.name])) : [];
      if (!pRows.length && !eRows.length) {
        return `<div class="dops-card-body"><div class="dops-empty">No material grades or entity dispatches on ${esc(fmtShortDay(dm.targetDate))}.</div></div>`;
      }
      return `
        <div class="dops-card-body no-pad dops-flex-col">
          <div class="dops-tbl-scroll">
            ${eRows.length ? `
              <table class="dops-table dops-fixed-3">
                <colgroup><col style="width:38%"><col style="width:34%"><col style="width:28%"></colgroup>
                <thead>
                  <tr>
                    <th>Entity (BU)</th>
                    <th class="r">Sales (Loads)</th>
                    <th class="r">${perms.canFullPnl ? 'Profit · Cash' : (perms.canBooks ? 'Net Cash' : 'Material Loads')}</th>
                  </tr>
                </thead>
                <tbody>
                  ${eRows.map(r => `
                    <tr class="dops-click-row" data-jump-co="${esc(r.key)}">
                      <td class="dops-trunc">${coBadge(r.name)} <strong>${esc(r.name)}</strong></td>
                      <td class="r"><strong>${fmtUSD(r.salesTtc, 0)}</strong> <small style="color:var(--muted)">(${r.salesLoads} sales${perms.canBooks ? ` · ${r.rawLoads} material` : ''})</small></td>
                      <td class="r">${perms.canFullPnl ? `<strong style="color:${r.opProfit < 0 ? 'var(--crit)' : 'var(--good)'}">${fmtUSD(r.opProfit, 0)}</strong> <small style="color:var(--muted)">(${fmtUSD(r.netCash, 0)})</small>` : (perms.canBooks ? `<strong>${fmtUSD(r.netCash, 0)}</strong>` : `${fmtNum(r.rawLoads)} loads`)}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            ` : ''}
            ${pRows.length ? `
              <table class="dops-table dops-fixed-3">
                <colgroup><col style="width:40%"><col style="width:32%"><col style="width:28%"></colgroup>
                <thead>
                  <tr>
                    <th>Material Grade</th>
                    <th class="r">Sold · Sales</th>
                    <th class="r">${perms.canBooks ? 'Material · Cost' : 'Material Volume'}</th>
                  </tr>
                </thead>
                <tbody>
                  ${pRows.map(r => `
                    <tr>
                      <td class="dops-trunc">${relLink('products', r.name, r.name, true)}</td>
                      <td class="r">${r.salesLoads ? `<strong>${fmtUSD(r.salesTtc, 0)}</strong> <small style="color:var(--muted)">(${fmtNum(r.salesM3, 0)}m³)</small>` : '-'}</td>
                      <td class="r">${r.rawLoads ? (perms.canBooks ? `${fmtUSD(r.rawCost, 0)} <small style="color:var(--muted)">(${fmtNum(r.rawM3, 0)}m³)</small>` : `${fmtNum(r.rawLoads)} loads <small style="color:var(--muted)">(${fmtNum(r.rawM3, 0)}m³)</small>`) : '-'}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            ` : ''}
          </div>
        </div>
      `;
    }

    if (lens === 'hours') {
      const peak = dm.hourBuckets.slice().sort((a, b) => (b.salesLoads + b.rawLoads) - (a.salesLoads + a.rawLoads))[0];
      return `
        <div class="dops-card-body">
          <div class="dops-pulse-wrap is-tall" id="dopsChartWrap">
            ${renderPulseSvg(ctx, dm, 'hours')}
          </div>
          <div class="dops-stat-strip-3">
            <div class="dops-stat-box" data-dops-open-drawer="sales">
              <small>Peak Window</small>
              <b>${peak && (peak.salesLoads + peak.rawLoads) > 0 ? `${esc(peak.label)} (${peak.salesLoads + peak.rawLoads})` : 'Quiet Day'}</b>
            </div>
            <div class="dops-stat-box" data-dops-open-drawer="sales">
              <small>Delivered · Picked Up · Overtime</small>
              <b>${fmtNum(dm.salesSum.deliveryLoads)} · ${fmtNum(dm.salesSum.pickupLoads)} · ${fmtNum(dm.otTotalLoads)}</b>
            </div>
            <div class="dops-stat-box${dm.ahAvailableCount > 0 ? ' tone-brass' : ''}" data-dops-toggle-ah="1">
              <small>After-Hours (${esc(fmtShortDay(dm.yestDate))})</small>
              <b>${dm.ahAvailableCount > 0 ? `${dm.includeAh ? 'Included' : 'Off'} · ${dm.ahAvailableCount} (${fmtUSDk(dm.ahAvailableUsd)})` : '0 logged'}</b>
            </div>
          </div>
        </div>
      `;
    }

    // Default ('pulse' or 'customers'): Compact 7d Spark + Grades Mix Strip + Expandable Client Dispatch Accordion Table
    const belowCustSet = new Set((dm.belowTicketEvents || []).map(ev => norm(ev.ticket && ev.ticket.customer)));
    const belowTktIds = new Set((dm.belowTicketEvents || []).map(ev => ev.ticket && ev.ticket.id).filter(Boolean));
    const ghostUnitSet = new Set(((dm.ghostNightDigest && dm.ghostNightDigest.flaggedExits) || []).map(x => norm(x && x.unit)).filter(Boolean));
    const zeroStaffIds = dm.zeroStaffTktIdSet instanceof Set ? dm.zeroStaffTktIdSet : new Set();
    const allRows = dm.customerRows;
    let rows = allRows;
    if (isFiltered) {
      const unpairedSiteMap = dm.turnaroundDigest && dm.turnaroundDigest.byUnpairedCustomerSite;
      const normTaSite = sn => String(sn || '').trim().toLowerCase().replace(/\s+/g, ' ');
      rows = [];
      for (let i = 0; i < allRows.length; i++) {
        const r = allRows[i];
        if (qFilter === 'exceptions' && !belowCustSet.has(r.key)) continue;
        const custHeaderHit = !qNorm || matchesQuickSearch(qNorm, [r.name, r.company]);
        let hasPairedTa = false;
        if (qFilter === 'turnaround') {
          hasPairedTa = (r.tickets || []).some(t => {
            const st = resolveTaStamp(dm, 'sales_tickets', t);
            return Boolean(st && st.turnaround_flagged);
          });
          if (!hasPairedTa && !(r.waitFlagged > 0)) continue;
        }
        const matchTkts = (r.tickets || []).filter(t => {
          if (qFilter === 'rep_shifted' && !hasRepShift(t)) return false;
          if ((qFilter === 'overtime' || qFilter === 'night' || qFilter === 'ghost_night' || qFilter === 'zero_staff_night') && ctx.ticketSign(t) !== 1) return false;
          if (qFilter === 'overtime' && !t.overtime) return false;
          if (qFilter === 'night' && !isNightDispatchRow(t, dm.targetDate)) return false;
          if (qFilter === 'ghost_night' && (!ghostUnitSet.has(norm(t.truck || '')) || !(isNightDispatchRow(t, dm.targetDate) || (dm.ahIdSet && dm.ahIdSet.has(t.id))))) return false;
          if (qFilter === 'zero_staff_night' && !zeroStaffIds.has(t.id)) return false;
          if (qFilter === 'exceptions' && !belowTktIds.has(t.id) && !(!belowTktIds.size && belowCustSet.has(r.key))) return false;
          if (qFilter === 'turnaround') {
            if (hasPairedTa) {
              const st = resolveTaStamp(dm, 'sales_tickets', t);
              if (!st || !st.turnaround_flagged) return false;
            } else {
              const agg = unpairedSiteMap && t.site ? unpairedSiteMap.get(normTaSite(t.site)) : null;
              if (!agg || !(agg.flagged > 0)) return false;
            }
          }
          if (qNorm && !custHeaderHit && !matchesQuickSearch(qNorm, [t.ticket_no, t.truck, t.driver, t.site, t.product, t.notes])) return false;
          return true;
        });
        const matchRcpts = (r.rcpts || []).filter(rc => {
          if (qFilter === 'rep_shifted' && !hasRepShift(rc)) return false;
          if (qFilter !== 'all' && qFilter !== 'rep_shifted') return false;
          if (qNorm && !custHeaderHit && !matchesQuickSearch(qNorm, [rc.method, rc.reference, rc.notes])) return false;
          return true;
        });
        if (!matchTkts.length && !matchRcpts.length) continue;
        let loads = 0, ahLoads = 0, delivLoads = 0, pickupLoads = 0, otLoads = 0, nightLoads = 0;
        let repShiftCount = 0, m3 = 0, ttc = 0, cashTtc = 0, creditTtc = 0, collected = 0;
        let waitCount = 0, waitFlagged = 0, waitMaxMin = 0, waitOnSite = false;
        const repShiftDates = [], sites = [], products = [], unitPrices = [];
        for (let k = 0; k < matchTkts.length; k++) {
          const t = matchTkts[k];
          const sgn = ctx.ticketSign(t);
          if (!sgn) continue;
          const st = resolveTaStamp(dm, 'sales_tickets', t);
          if (st && st.unload_dwell_min != null) {
            waitCount += 1;
            waitMaxMin = Math.max(waitMaxMin, Number(st.unload_dwell_min || 0));
            if (st.turnaround_flagged) waitFlagged += 1;
            if (st.on_site_now) waitOnSite = true;
          }
          if (hasRepShift(t)) {
            const rpD = repDateOf(t);
            repShiftCount += 1;
            if (rpD && !repShiftDates.includes(rpD)) repShiftDates.push(rpD);
          }
          if (sgn === 1) {
            loads += 1;
            if (dm.ahIdSet && dm.ahIdSet.has(t.id)) ahLoads += 1;
            if (t.sale_type === 'Delivery') delivLoads += 1;
            else if (t.sale_type === 'Pickup') pickupLoads += 1;
            if (t.overtime) otLoads += 1;
            if (isNightDispatchRow(t, dm.targetDate)) nightLoads += 1;
          }
          if (t.site && !sites.includes(t.site)) sites.push(t.site);
          if (t.product && !products.includes(t.product)) products.push(t.product);
          const up = Number(t.unit_price || 0);
          if (up > 0 && !unitPrices.includes(up)) unitPrices.push(up);
          const rowTtc = Number(t.total_ttc != null ? t.total_ttc : t.total || 0) * sgn;
          m3 = round2(m3 + Number(ctx.ticketMeters(t) || 0) * sgn);
          ttc = round2(ttc + rowTtc);
          if (ctx.isCashSaleTicket(t)) cashTtc = round2(cashTtc + rowTtc);
          else creditTtc = round2(creditTtc + rowTtc);
        }
        if (waitCount === 0 && r.waitFlagged > 0 && unpairedSiteMap) {
          sites.forEach(sn => {
            const agg = unpairedSiteMap.get(normTaSite(sn));
            if (agg) {
              waitCount = Math.max(waitCount, agg.count);
              waitFlagged = Math.max(waitFlagged, agg.flagged);
              waitMaxMin = Math.max(waitMaxMin, agg.maxMin);
              if (agg.onSite > 0) waitOnSite = true;
            }
          });
        }
        for (let k = 0; k < matchRcpts.length; k++) {
          const rc = matchRcpts[k];
          if (hasRepShift(rc)) {
            const rpD = repDateOf(rc);
            repShiftCount += 1;
            if (rpD && !repShiftDates.includes(rpD)) repShiftDates.push(rpD);
          }
          collected = round2(collected + Number(rc.amount || 0) + Number(rc.discount || 0));
        }
        rows.push(Object.assign({}, r, {
          loads, ahLoads, delivLoads, pickupLoads, otLoads, nightLoads,
          repShiftCount, repShiftDates, m3, ttc, cashTtc, creditTtc, collected,
          sites, products, unitPrices, waitCount, waitFlagged, waitMaxMin, waitOnSite,
          tickets: matchTkts, rcpts: matchRcpts
        }));
      }
      rows.sort((a, b) => (b.ttc - a.ttc) || (b.collected - a.collected));
    }
    const maxTtc = rows.length ? Math.max(1, ...rows.map(r => Math.abs(r.ttc))) : 1;
    const soldGrades = dm.productRows.filter(p => p.salesLoads > 0 || p.salesM3 > 0);
    const footSales = isFiltered
      ? summarizeSalesList(ctx, rows.reduce((acc, r) => acc.concat(r.tickets || []), []), dm.targetDate)
      : dm.salesSum;
    const footCollected = isFiltered ? ctx.round2(rows.reduce((s, r) => s + Number(r.collected || 0), 0)) : 0;

    return `
      <div class="dops-card-body no-pad dops-flex-col">
        <div class="dops-substrip dops-sales-top-strip">
          ${renderMiniSparkBars(ctx, dm)}
          <div class="dops-mix-pills">
            ${soldGrades.slice(0, 2).map(g => `<span class="dops-micro-pill" data-dops-lens="comm:grades"><b>${esc(capField('product', g.name, 'products'))}</b> ${fmtNum(g.salesM3, 0)}m³ · ${fmtUSD(g.salesTtc, 0)}</span>`).join('')}
            ${soldGrades.length > 2 ? `<span class="dops-micro-pill" data-dops-lens="comm:grades">+${soldGrades.length - 2} grade${soldGrades.length - 2 === 1 ? '' : 's'}</span>` : ''}
            <span class="dops-micro-pill" data-dops-open-drawer="sales"><span>Delivered</span> <b>${fmtNum(dm.salesSum.deliveryLoads)}</b> &#183; <span>Picked Up</span> <b>${fmtNum(dm.salesSum.pickupLoads)}</b>${dm.salesSum.otLoads > 0 ? ` &#183; <b>${dm.salesSum.otLoads}</b> <span>Overtime</span>` : ''}${dm.salesSum.nightLoads > 0 ? ` &#183; <b>${dm.salesSum.nightLoads}</b> <span>Night</span>` : ''}</span>
          </div>
        </div>
        ${rows.length ? `
          <div class="dops-tbl-scroll">
            <table class="dops-table dops-fixed-3">
              <colgroup><col style="width:43%"><col style="width:33%"><col style="width:24%"></colgroup>
              <thead>
                <tr>
                  <th>Client &amp; Site</th>
                  <th>Grade · Loads &amp; Vol</th>
                  <th class="r">Sales</th>
                </tr>
              </thead>
              <tbody>
                ${rows.map(r => {
                  const pct = Math.min(100, Math.max(0, Math.round((Math.abs(r.ttc) / maxTtc) * 100)));
                  const siteTxt = r.sites && r.sites.length ? r.sites.slice(0, 2).map(sNm => capField('site', sNm, 'sales_tickets')).join(', ') : '';
                  const prodTxt = r.products && r.products.length ? r.products.map(pNm => capField('product', pNm, 'sales_tickets')).join(', ') : (r.collected > 0 ? 'Receivables Collection' : '-');
                  const isCash = r.cashTtc > 0 && r.creditTtc === 0;
                  const rateTxt = r.unitPrices && r.unitPrices.length ? `@${fmtUSD(r.unitPrices[0], 1)}` : '';
                  const expKey = `cust:${r.key}`;
                  const innerTktHit = Boolean(isFiltered && qNorm && !matchesQuickSearch(qNorm, [r.name, r.company]));
                  const isExp = Boolean(expMap[expKey] || innerTktHit);
                  const totalEntries = (r.tickets ? r.tickets.length : 0) + (r.rcpts ? r.rcpts.length : 0);
                  const repBadge = renderGroupRepBadge(ctx, r.repShiftCount, totalEntries, r.repShiftDates, dm.targetDate);
                  const subTkts = isExp ? (r.tickets || []) : [];
                  const subRcpts = isExp ? (r.rcpts || []) : [];
                  return `
                    <tr class="dops-group-row${isExp ? ' is-expanded' : ''}" data-dops-expand="${esc(expKey)}" tabindex="0" data-ui-tip="Click to ${isExp ? 'collapse' : 'expand'} ${fmtNum(totalEntries)} individual ${totalEntries === 1 ? 'entry' : 'entries'} for ${esc(r.name)}">
                      <td class="dops-trunc">
                        <div class="dops-grp-head">
                          <span class="dops-exp-chev">${ic(isExp ? 'chevron_down' : 'chevron_right')}</span>
                          ${relLink('customers', r.name, r.name, true)}
                          ${repBadge}
                          ${renderTurnaroundBadgeHtml(ctx, null, r)}
                          ${r.ahLoads > 0 ? `<span class="dops-ah-badge">${ic('moon')}+${r.ahLoads}</span>` : ''}
                          ${r.otLoads > 0 ? `<span class="dops-ot-badge" data-ui-tip="${r.otLoads} overtime dispatch">${ic('overtime')}${r.otLoads}</span>` : ''}
                          ${r.nightLoads > 0 ? `<span class="dops-night-badge" data-ui-tip="${r.nightLoads} night dispatch">${ic('moon')}${r.nightLoads}</span>` : ''}
                        </div>
                        ${siteTxt ? `<small class="dops-cell-sub dops-sub-pad">${esc(siteTxt)}</small>` : ''}
                      </td>
                      <td class="dops-trunc">
                        <span class="dops-kind ${isCash ? 'cash' : (r.loads > 0 ? 'sales' : 'pay')}">${isCash ? 'Cash' : (r.loads > 0 ? 'Credit' : 'Collection')}</span>
                        <span class="dops-cell-inline">${esc(prodTxt)}${rateTxt ? ` <small>${esc(rateTxt)}</small>` : ''}</span>
                        ${r.loads ? `<small class="dops-cell-sub"><b>${fmtNum(r.loads)}</b> ${r.loads === 1 ? 'load' : 'loads'} · <b>${fmtNum(r.m3, 0)} m³</b></small>` : ''}
                      </td>
                      <td class="r">
                        ${r.ttc !== 0 ? `
                          <div class="dops-bar-inline" style="justify-content:flex-end">
                            <div class="dops-bar-track"><div class="dops-bar-fill" style="width:${pct}%"></div></div>
                            <strong>${fmtUSD(r.ttc, 0)}</strong>
                          </div>
                        ` : ''}
                        ${r.collected > 0 ? `<small class="dops-ar-tag">Collected +${fmtUSD(r.collected, 0)}</small>` : ''}
                      </td>
                    </tr>
                    ${subTkts.map(t => {
                      const sgn = ctx.ticketSign(t) || 1;
                      const m3 = ctx.round2(Number(ctx.ticketMeters(t) || 0) * sgn);
                      const rowTtc = ctx.round2(Number(t.total_ttc != null ? t.total_ttc : t.total || 0) * sgn);
                      const tStamp = window.MFG_TELEMATICS && typeof window.MFG_TELEMATICS.getTicketTurnaroundStamp === 'function' ? window.MFG_TELEMATICS.getTicketTurnaroundStamp('sales_tickets', t) : null;
                      return `
                        <tr class="rrow dops-subrow" data-rkey="sales_tickets" data-rid="${esc(String(t.id || ''))}">
                          <td class="dops-trunc">
                            <div class="dops-sub-cell">
                              <span class="dops-sub-indent"></span>
                              <strong class="mono">#${esc(String(t.ticket_no || t.id))}</strong>
                              ${t.time ? `<small class="dops-time-tag">${esc(String(t.time).slice(0, 5))}</small>` : ''}
                              <button type="button" class="tkt-print-mini dops-print-mini" data-print-ticket="sales" data-print-id="${esc(String(t.id || ''))}" data-ui-tip="Print Sales Slip #${esc(String(t.ticket_no || ''))}">${ic('printer')}</button>
                              ${renderRepBadge(ctx, txDateOf(t), repDateOf(t))}
                              ${renderTurnaroundBadgeHtml(ctx, tStamp)}
                              ${t.overtime ? `<span class="dops-ot-badge" data-ui-tip="Overtime dispatch">${ic('overtime')}</span>` : (isNightDispatchRow(t, dm.targetDate) ? `<span class="dops-night-badge" data-ui-tip="Night dispatch">${ic('moon')}</span>` : '')}
                            </div>
                          </td>
                          <td class="dops-trunc">${esc(capField('product', t.product || '-', 'sales_tickets'))} · <b>${fmtNum(m3, m3 % 1 ? 1 : 0)}m³</b>${t.truck ? ` · ${esc(capField('truck', t.truck, 'sales_tickets'))}` : ''}${t.driver ? ` <small style="color:var(--muted)">(${esc(capField('driver', t.driver, 'sales_tickets'))})</small>` : ''}</td>
                          <td class="r"><strong>${fmtUSD(rowTtc, 0)}</strong> <small style="color:var(--muted)">${ctx.isCashSaleTicket(t) ? 'Cash' : 'Credit'}</small></td>
                        </tr>
                      `;
                    }).join('')}
                    ${subRcpts.map(rc => `
                      <tr class="rrow dops-subrow" data-rkey="receipts" data-rid="${esc(String(rc.id || ''))}">
                        <td class="dops-trunc"><div class="dops-sub-cell"><span class="dops-sub-indent"></span><span class="dops-kind cash">Receipt</span> <strong>${esc(rc.reference ? '#' + rc.reference : 'Receipt')}</strong> ${renderRepBadge(ctx, txDateOf(rc), repDateOf(rc))}</div></td>
                        <td class="dops-trunc">${esc(rc.method || 'Cash')} Collection</td>
                        <td class="r"><strong style="color:var(--good)">+${fmtUSD(Number(rc.amount || 0) + Number(rc.discount || 0), 0)}</strong></td>
                      </tr>
                    `).join('')}
                  `;
                }).join('')}
              </tbody>
              <tfoot>
                <tr>
                  <td>${fmtNum(rows.length)} ${rows.length === 1 ? 'Client' : 'Clients'} (${fmtNum(footSales.loads)} loads · ${fmtNum(footSales.m3, 0)} m³)</td>
                  <td>Cash ${fmtUSD(footSales.cashTtc, 0)} · Credit ${fmtUSD(footSales.creditTtc, 0)}</td>
                  <td class="r">${isFiltered && footSales.loads === 0 && footSales.ttc === 0 && footCollected > 0 ? `+${fmtUSD(footCollected, 0)}` : fmtUSD(footSales.ttc, 0)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        ` : `<div class="dops-empty">${qFilter !== 'all' || qNorm ? `No client sales match the active spotlight filter on ${esc(fmtShortDay(dm.targetDate))}.` : `No customer sales or AR collections recorded on ${esc(fmtShortDay(dm.targetDate))}.`}</div>`}
      </div>
    `;
  }

  function renderPanel2QuarryPricing(ctx, dm, lens, isSingleCo) {
    const { esc, ic, fmtUSD, fmtNum, coBadge, relLink } = ctx;
    const qFilter = String(ctx.STATE.dailyOpsQuickFilter || 'all');
    const qNorm = String(ctx.STATE.dailyOpsQuickSearch || '').trim().toLowerCase();
    const isFiltered = qFilter !== 'all' || Boolean(qNorm);
    const round2 = ctx.round2;
    const expMap = ctx.STATE.dailyOpsExpanded || {};
    const totalDispatched = Math.max(0, dm.salesSum.loads);
    const agreedPct = totalDispatched > 0 ? Math.round((dm.agreedSalesLoads / totalDispatched) * 100) : 100;
    const p2Perms = resolveDopsPerms(ctx);
    // AR/AP settlement discounts are treasury figures: counted only for seats that see the books.
    const totDiscAll = ctx.round2(dm.salesSum.discUsd + dm.rawSum.discUsd + (p2Perms.canBooks ? (dm.arDiscUsd + dm.apDiscUsd) : 0));
    if (lens === 'vat_jv' && !p2Perms.canTax && !p2Perms.canJv) lens = 'highlights';

    const topStripHtml = `
      <div class="dops-stat-strip-3 dops-substrip">
        <div class="dops-stat-box" data-dops-open-drawer="raw">
          <small>Raw Material (${fmtNum(dm.rawSum.loads)} loads)</small>
          <b>${fmtUSD(dm.rawSum.matCost, 0)} <span class="dops-stat-muted">· ${fmtNum(dm.rawSum.m3, 0)} m³ (${fmtNum(dm.rawSum.tons, 0)} t)</span>${Number(dm.rawSum.sitePaid || 0) > 0.5 ? ` <span class="dops-stat-muted dops-site-paid" data-ui-tip="Money sites pay us to take their material. It is already taken off the material cost.">· <span>Sites Paid Us</span> <span data-no-i18n="1">${fmtUSD(dm.rawSum.sitePaid, 0)}</span></span>` : ''}</b>
        </div>
        <div class="dops-stat-box${lens === 'transport' ? ' is-active' : ''}" data-dops-lens="deals:transport">
          <small>Transport (Own vs Haulers)</small>
          <b>${fmtUSD(dm.rawSum.haulCost, 0)} <span class="dops-stat-muted">· Own ${fmtNum(dm.rawSum.ownLoads)} / Haulers ${fmtNum(dm.rawSum.haulerLoads)}</span></b>
        </div>
        <div class="dops-stat-box${dm.belowAgreedLoads > 0 ? ' tone-crit' : (dm.agreedSalesLoads > 0 ? ' tone-good' : '')}" data-dops-lens="deals:audit">
          <small>${p2Perms.canTax ? 'Rate Compliance &amp; Tax' : 'Rate Compliance'}</small>
          <b>${dm.belowAgreedLoads > 0 ? `${dm.belowAgreedLoads} Below (-${fmtUSD(dm.belowShortfallUsd, 0)})` : `${agreedPct}% Agreed (${dm.agreedSalesLoads}/${totalDispatched})`}${p2Perms.canTax ? ` <span class="dops-stat-muted">· Tax ${fmtUSD(dm.salesSum.vat, 0)}</span>` : ''}</b>
        </div>
      </div>
    `;

    if (lens === 'transport') {
      const tr = dm.transportSummary || { billedRev: 0, deliveryLoads: 0, pickupLoads: 0, rawHaulCost: 0, expTransportCost: 0, driverTripOtPay: null, ownFleetTrips: 0, thirdPartyTrips: 0, totalOutlay: 0, netSpread: 0, byUnit: [], legRows: [] };
      const unitRows = (tr.byUnit || []).filter(u => matchesQuickSearch(qNorm, [u.truck, u.company, u.legLabel, u.searchText]));
      const footBilled = qNorm ? ctx.round2(unitRows.reduce((a, u) => a + Number(u.billedUsd || 0), 0)) : tr.billedRev;
      const footOutlay = qNorm ? ctx.round2(unitRows.reduce((a, u) => a + Number(u.costUsd || 0), 0)) : tr.totalOutlay;
      const footSpread = ctx.round2(footBilled - footOutlay);
      const fmtSignedFlow = (usd, isCost) => {
        const val = Number(usd || 0);
        if (!val) return '';
        const eff = isCost ? -val : val;
        return `${eff >= 0 ? '+' : '-'}${fmtUSD(Math.abs(val), 0)}`;
      };
      const trSubStrip = `
        <div class="dops-stat-strip-3 dops-substrip">
          <div class="dops-stat-box" data-dops-open-drawer="sales">
            <small>Delivery Billed (${fmtNum(tr.deliveryLoads)} loads)</small>
            <b>${fmtUSD(tr.billedRev, 0)} <span class="dops-stat-muted">· Pickup ${fmtNum(tr.pickupLoads)}</span></b>
          </div>
          <div class="dops-stat-box" data-dops-open-drawer="raw">
            <small>Haulage Outlay (3rd-Party + Bills)</small>
            <b>${fmtUSD(ctx.round2(tr.rawHaulCost + tr.expTransportCost), 0)} <span class="dops-stat-muted">· Raw ${fmtUSD(tr.rawHaulCost, 0)}${tr.expTransportCost > 0 ? ` + Bills ${fmtUSD(tr.expTransportCost, 0)}` : ''}</span></b>
          </div>
          <div class="dops-stat-box" data-dops-lens="fuel:units">
            <small>Fleet Split${p2Perms.canPayroll && tr.driverTripOtPay != null ? ' &amp; Trip OT' : ''}</small>
            <b>Own ${fmtNum(tr.ownFleetTrips)} / Haulers ${fmtNum(tr.thirdPartyTrips)}${p2Perms.canPayroll && tr.driverTripOtPay != null ? ` <span class="dops-stat-muted">· OT ${fmtUSD(tr.driverTripOtPay, 0)}</span>` : ''}</b>
          </div>
        </div>
      `;
      if (!unitRows.length) {
        return `<div class="dops-card-body no-pad dops-flex-col">${trSubStrip}<div class="dops-empty">No matching delivery or haulage records on ${esc(fmtShortDay(dm.targetDate))}.</div></div>`;
      }
      return `
        <div class="dops-card-body no-pad dops-flex-col">
          ${trSubStrip}
          <div class="dops-tbl-scroll">
            <table class="dops-table dops-fixed-3">
              <colgroup><col style="width:44%"><col style="width:32%"><col style="width:24%"></colgroup>
              <thead>
                <tr>
                  <th>Truck / Carrier</th>
                  <th>Leg &amp; Trips</th>
                  <th class="r">Billed / Haul $</th>
                </tr>
              </thead>
              <tbody>
                ${unitRows.map(u => `
                  <tr class="rrow" ${u.sampleRkey && u.sampleRid ? `data-rkey="${esc(u.sampleRkey)}" data-rid="${esc(String(u.sampleRid))}"` : ''}>
                    <td class="dops-trunc"><span class="dops-kind ${u.isOwn ? 'fuel' : 'raw'}">${u.isOwn ? 'Own Fleet' : 'Hauler'}</span>${!isSingleCo ? `${coBadge(u.company)}` : ''}<strong>${esc(u.truck)}</strong></td>
                    <td class="dops-trunc">${esc(u.legLabel || 'Dispatch')} · <strong>${fmtNum(u.trips)}</strong> ${u.trips === 1 ? 'trip' : 'trips'}</td>
                    <td class="r">${u.costUsd !== 0 ? `<strong>${fmtSignedFlow(u.costUsd, true)}</strong>` : ''}${u.billedUsd !== 0 ? `${u.costUsd !== 0 ? ' · ' : ''}<strong style="color:var(--good)">${fmtSignedFlow(u.billedUsd, false)}</strong>` : (!u.costUsd ? '$0' : '')}</td>
                  </tr>
                `).join('')}
              </tbody>
              <tfoot>
                <tr>
                  <td colspan="2">Delivery Billed +${fmtUSD(footBilled, 0)} · Outlay ${footOutlay >= 0 ? `-${fmtUSD(footOutlay, 0)}` : `+${fmtUSD(Math.abs(footOutlay), 0)}`}</td>
                  <td class="r">Spread ${footSpread >= 0 ? '+' : '-'}${fmtUSD(Math.abs(footSpread), 0)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      `;
    }

    if (lens === 'rules') {
      const todayRules = dm.dayPriceRules;
      const showRules = (todayRules.length ? todayRules : dm.recentWeekRules).filter(pr => {
        const info = describePriceRule(ctx, pr);
        return matchesQuickSearch(qNorm, [info.party, info.sub, info.rateTxt, pr.product, pr.site]);
      });
      return `
        <div class="dops-card-body no-pad dops-flex-col">
          ${topStripHtml}
          <div class="dops-tbl-scroll">
            <table class="dops-table dops-fixed-3">
              <colgroup><col style="width:42%"><col style="width:32%"><col style="width:26%"></colgroup>
              <thead>
                <tr>
                  <th>${todayRules.length ? 'New Rule Today' : 'Recent 7-Day Rule'}</th>
                  <th>Grade / Site</th>
                  <th class="r">Agreed Rate</th>
                </tr>
              </thead>
              <tbody>
                ${showRules.map(pr => {
                  const info = describePriceRule(ctx, pr);
                  const dLbl = String(pr.start_date || pr.date || '').slice(5, 10);
                  const ruleLoc = capField(pr.product ? 'product' : 'site', pr.product || pr.site || '-', 'price_rules');
                  return `
                    <tr class="rrow" data-rkey="price_rules" data-rid="${esc(String(pr.id || ''))}">
                      <td class="dops-trunc"><span class="dops-kind rule">${esc(info.badge)}</span> <strong>${esc(info.party)}</strong>${!todayRules.length && dLbl ? ` <small style="color:var(--muted)">${esc(dLbl)}</small>` : ''}</td>
                      <td class="dops-trunc">${esc(ruleLoc)}</td>
                      <td class="r"><strong>${esc(info.rateTxt)}</strong></td>
                    </tr>
                  `;
                }).join('') || `<tr><td colspan="3" class="dops-empty">No price agreements created on this date or trailing 7 days.</td></tr>`}
                ${dm.dayCreditTerms.map(ct => `
                  <tr class="rrow" data-rkey="credit_terms" data-rid="${esc(String(ct.id || ''))}">
                    <td class="dops-trunc"><span class="dops-kind rule">Credit</span> <strong>${esc(capField('customer', ct.customer || '-', 'credit_terms'))}</strong></td>
                    <td>Net Terms</td>
                    <td class="r"><strong>${fmtNum(ct.credit_days || 0)} Days</strong></td>
                  </tr>
                `).join('')}
                ${dm.dayOtRates.map(ot => `
                  <tr class="rrow" data-rkey="overtime_rates" data-rid="${esc(String(ot.id || ''))}">
                    <td class="dops-trunc"><span class="dops-kind rule">Overtime Rate</span> <strong>${esc(capField('region', ot.region || 'Zone', 'overtime_rates'))}</strong></td>
                    <td>Driver Trip</td>
                    <td class="r"><strong>${fmtUSD(Number(ot.amount || 0), 2)}</strong></td>
                  </tr>
                `).join('')}
              </tbody>
              <tfoot>
                <tr>
                  <td colspan="2">${todayRules.length ? `${fmtNum(dm.newPoliciesCount)} New Policies on ${esc(fmtShortDay(dm.targetDate))}` : `0 New on ${esc(fmtShortDay(dm.targetDate))} (Trailing 7d)`}</td>
                  <td class="r">${fmtNum(dm.activeRulesUsed.length)} Rules Active</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      `;
    }

    if (lens === 'audit') {
      let rows = dm.rateAuditRows;
      if (isFiltered) {
        rows = [];
        for (let i = 0; i < dm.rateAuditRows.length; i++) {
          const r = dm.rateAuditRows[i];
          if (qFilter === 'exceptions' && r.status !== 'Below Rate') continue;
          if (!matchesQuickSearch(qNorm, [r.customer, r.product, r.status])) continue;
          if (qFilter === 'night' || qFilter === 'overtime' || qFilter === 'rep_shifted' || qFilter === 'turnaround' || qFilter === 'ghost_night' || qFilter === 'zero_staff_night') {
            const ghostU2 = qFilter === 'ghost_night'
              ? new Set(((dm.ghostNightDigest && dm.ghostNightDigest.flaggedExits) || []).map(x => norm(x && x.unit)).filter(Boolean))
              : null;
            const zIds2 = dm.zeroStaffTktIdSet instanceof Set ? dm.zeroStaffTktIdSet : new Set();
            const matchItems = (r.items || []).filter(it => {
              const t = it && it.ticket;
              if (!t) return false;
              if (qFilter === 'rep_shifted') return hasRepShift(t);
              if (qFilter === 'overtime') return Boolean(t.overtime);
              if (qFilter === 'night') return isNightDispatchRow(t, dm.targetDate);
              if (qFilter === 'ghost_night') return Boolean(ghostU2 && ghostU2.has(norm(t.truck || '')) && isNightDispatchRow(t, dm.targetDate));
              if (qFilter === 'zero_staff_night') return zIds2.has(t.id);
              const st = resolveTaStamp(dm, 'sales_tickets', t);
              return Boolean(st && st.turnaround_flagged);
            });
            if (!matchItems.length) continue;
            let loads = 0, qty = 0, billedSum = 0, shortfall = 0;
            for (let k = 0; k < matchItems.length; k++) {
              const it = matchItems[k];
              loads += 1;
              qty = round2(qty + Number(it.qty || 0));
              billedSum += Number(it.up || 0) * (Number(it.qty || 0) || 1);
              shortfall = round2(shortfall + Number(it.shortfall || 0));
            }
            const billedAvg = qty > 0 ? round2(billedSum / qty) : (matchItems[0] ? Number(matchItems[0].up || 0) : r.billedAvg);
            rows.push(Object.assign({}, r, { loads, qty, billedSum, billedAvg, shortfall, sampleTicketId: matchItems[0].ticket.id }));
          } else {
            rows.push(r);
          }
        }
      }
      if (!rows.length) {
        return `<div class="dops-card-body no-pad dops-flex-col">${topStripHtml}<div class="dops-empty">No customer sales dispatches to audit on ${esc(fmtShortDay(dm.targetDate))}.</div></div>`;
      }
      let agreedLoads = dm.agreedSalesLoads, spotLoads = dm.spotSalesLoads, belowLoads = dm.belowAgreedLoads, shortUsd = dm.belowShortfallUsd;
      if (isFiltered) {
        agreedLoads = 0; spotLoads = 0; belowLoads = 0; shortUsd = 0;
        for (let i = 0; i < rows.length; i++) {
          const r = rows[i];
          if (r.status === 'Agreed') agreedLoads += Number(r.loads || 0);
          else if (r.status === 'Spot') spotLoads += Number(r.loads || 0);
          else if (r.status === 'Below Rate') {
            belowLoads += Number(r.loads || 0);
            shortUsd = ctx.round2(shortUsd + Number(r.shortfall || 0));
          }
        }
      }
      return `
        <div class="dops-card-body no-pad dops-flex-col">
          ${topStripHtml}
          <div class="dops-tbl-scroll">
            <table class="dops-table dops-fixed-3">
              <colgroup><col style="width:44%"><col style="width:32%"><col style="width:24%"></colgroup>
              <thead>
                <tr>
                  <th>Customer &amp; Grade</th>
                  <th class="r">Agreed vs Billed</th>
                  <th class="r">Status</th>
                </tr>
              </thead>
              <tbody>
                ${rows.map(r => {
                  const stCls = r.status === 'Below Rate' ? 'crit' : (r.status === 'Lapsed' ? 'maint' : (r.status === 'Agreed' ? 'cash' : 'pay'));
                  return `
                    <tr class="rrow" data-rkey="${r.ruleId && r.status === 'Agreed' ? 'price_rules' : 'sales_tickets'}" data-rid="${esc(String((r.ruleId && r.status === 'Agreed' ? r.ruleId : r.sampleTicketId) || ''))}">
                      <td class="dops-trunc"><strong>${esc(capField('customer', r.customer, 'sales_tickets'))}</strong> <small class="dops-cell-sub">${esc(capField('product', r.product, 'sales_tickets'))} (${r.loads} loads)</small></td>
                      <td class="r">${r.agreedRate != null ? fmtUSD(r.agreedRate, 1) : 'Spot'} / <strong>${fmtUSD(r.billedAvg, 1)}</strong></td>
                      <td class="r"><span class="dops-kind ${stCls}">${r.status === 'Below Rate' ? `-${fmtUSD(r.shortfall, 0)}` : esc(r.status)}</span></td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
              <tfoot>
                <tr>
                  <td colspan="2">Agreed ${fmtNum(agreedLoads)} · Spot ${fmtNum(spotLoads)}</td>
                  <td class="r">${belowLoads > 0 ? `Short: -${fmtUSD(shortUsd, 0)}` : '100% On Rate'}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      `;
    }

    if (lens === 'vat_jv') {
      return `
        <div class="dops-card-body">
          <div class="dops-stat-strip-4">
            ${p2Perms.canTax ? `<div class="dops-stat-box">
              <small>Ticket 11% Tax</small>
              <b>${fmtUSD(dm.salesSum.vat, 0)}</b>
            </div>
            <div class="dops-stat-box${dm.dayVatInvoices.length ? ' tone-brass' : ''}">
              <small>Tax Invoices (${fmtNum(dm.dayVatInvoices.length)})</small>
              <b>${fmtUSD(dm.vatBilledTodayTtc, 0)}</b>
            </div>` : ''}
            <div class="dops-stat-box">
              <small>Commissions</small>
              <b>${fmtUSD(dm.salesSum.commUsd, 0)}</b>
            </div>
            <div class="dops-stat-box">
              <small>${p2Perms.canJv ? 'Discounts / Partner Splits' : 'Discounts'}</small>
              <b>${fmtUSD(totDiscAll, 0)}${p2Perms.canJv ? ` / ${fmtUSD(dm.jvDistTodayUsd, 0)}` : ''}</b>
            </div>
          </div>
          <div class="dops-event-list">
            ${(p2Perms.canTax ? dm.dayVatInvoices : []).map(vi => `
              <div class="dops-event-item is-new-rule" data-dops-inspect-rkey="vat_invoices" data-dops-inspect-rid="${esc(String(vi.id || ''))}">
                <div class="dops-event-left">
                  <span class="dops-kind rule">Tax Invoice #${esc(String(vi.invoice_no || ''))}</span>
                  <div class="dops-event-txt"><strong>${esc(capField('customer', vi.customer || '-', 'vat_invoices'))}</strong> <span>· ${fmtNum(vi.tickets_count || 0)} tickets · Tax ${fmtUSD(vi.vat_amount || 0, 0)}</span></div>
                </div>
                <span class="dops-event-right">${fmtUSD(vi.total_ttc || 0, 0)}</span>
              </div>
            `).join('')}
            ${(p2Perms.canJv ? dm.dayJvDists : []).map(jv => `
              <div class="dops-event-item" data-dops-inspect-rkey="jv_distributions" data-dops-inspect-rid="${esc(String(jv.id || ''))}">
                <div class="dops-event-left">
                  <span class="dops-kind raw">Partner Split</span>
                  <div class="dops-event-txt"><strong>${esc(capField('partner', jv.partner || '-', 'jv_distributions'))}</strong> <span>· ${esc(capField('site', jv.site || '', 'jv_distributions'))}</span></div>
                </div>
                <span class="dops-event-right">${fmtUSD(jv.amount || jv.total || 0, 0)}</span>
              </div>
            `).join('')}
            <div class="dops-event-item" data-dops-open-drawer="sales">
              <div class="dops-event-left">
                <span class="dops-kind sales">Commercial</span>
                <div class="dops-event-txt"><strong>Transport Revenue ${fmtUSD(dm.salesSum.transRev, 0)}</strong> <span>· Commissions ${fmtUSD(dm.salesSum.commUsd, 0)} · Discounts ${fmtUSD(totDiscAll, 0)}</span></div>
              </div>
              <span class="dops-event-right">${fmtUSD(dm.salesSum.ttc, 0)}</span>
            </div>
          </div>
        </div>
      `;
    }

    // Default ('highlights'): 3-Stat Quarry/Haulage/Compliance Strip + Expandable Quarry Sites & Active Agreements
    let qRows = dm.quarryGroupRows || [];
    if (isFiltered) {
      const unpairedQMap = dm.turnaroundDigest && dm.turnaroundDigest.byUnpairedQuarrySite;
      const normTaSite = sn => String(sn || '').trim().toLowerCase().replace(/\s+/g, ' ');
      if (qFilter === 'exceptions') {
        qRows = [];
      } else {
        const projected = [];
        for (let i = 0; i < qRows.length; i++) {
          const q = qRows[i];
          const qHeaderHit = !qNorm || matchesQuickSearch(qNorm, [q.site, q.supplier, q.product, q.company]);
          let hasPairedTa = false;
          let allowUnpairedTa = false;
          if (qFilter === 'turnaround') {
            hasPairedTa = (q.tickets || []).some(t => {
              const st = resolveTaStamp(dm, 'raw_purchases', t);
              return Boolean(st && st.turnaround_flagged);
            });
            const qAgg = unpairedQMap ? unpairedQMap.get(normTaSite(q.site)) : null;
            allowUnpairedTa = !hasPairedTa && q.waitFlagged > 0 && Boolean(qAgg && qAgg.flagged > 0);
            if (!hasPairedTa && !allowUnpairedTa) continue;
          }
          const ghostU3 = qFilter === 'ghost_night'
            ? new Set(((dm.ghostNightDigest && dm.ghostNightDigest.flaggedExits) || []).map(x => norm(x && x.unit)).filter(Boolean))
            : null;
          const zIds3 = dm.zeroStaffTktIdSet instanceof Set ? dm.zeroStaffTktIdSet : new Set();
          const matchTkts = (q.tickets || []).filter(t => {
            if (qFilter === 'rep_shifted' && !hasRepShift(t)) return false;
            if (qFilter === 'overtime' && !t.overtime) return false;
            if (qFilter === 'night' && !isNightDispatchRow(t, dm.targetDate)) return false;
            if (qFilter === 'ghost_night' && !(ghostU3 && ghostU3.has(norm(t.truck || '')) && isNightDispatchRow(t, dm.targetDate))) return false;
            if (qFilter === 'zero_staff_night' && !zIds3.has(t.id)) return false;
            if (qFilter === 'turnaround' && hasPairedTa) {
              const st = resolveTaStamp(dm, 'raw_purchases', t);
              if (!st || !st.turnaround_flagged) return false;
            }
            if (qNorm && !qHeaderHit && !matchesQuickSearch(qNorm, [t.ticket_no, t.truck, t.driver, t.truck_owner])) return false;
            return true;
          });
          if (!matchTkts.length) continue;
          let loads = 0, ahLoads = 0, otLoads = 0, nightLoads = 0, repShiftCount = 0;
          let ownLoads = 0, haulerLoads = 0, m3 = 0, tons = 0, matCost = 0, haulCost = 0, totalCost = 0;
          let waitCount = 0, waitFlagged = 0, waitMaxMin = 0, waitOnSite = false;
          const repShiftDates = [], haulersMap = new Map();
          for (let k = 0; k < matchTkts.length; k++) {
            const t = matchTkts[k];
            loads += 1;
            if (dm.ahIdSet && dm.ahIdSet.has(t.id)) ahLoads += 1;
            if (t.overtime) otLoads += 1;
            if (isNightDispatchRow(t, dm.targetDate)) nightLoads += 1;
            if (hasRepShift(t)) {
              const rpD = repDateOf(t);
              repShiftCount += 1;
              if (rpD && !repShiftDates.includes(rpD)) repShiftDates.push(rpD);
            }
            if (t.transport_by === 'Company fleet') {
              ownLoads += 1;
            } else {
              haulerLoads += 1;
              const hName = t.truck_owner || t.driver || 'External Hauler';
              haulersMap.set(hName, (haulersMap.get(hName) || 0) + 1);
            }
            const st = resolveTaStamp(dm, 'raw_purchases', t);
            if (st && st.unload_dwell_min != null) {
              waitCount += 1;
              waitMaxMin = Math.max(waitMaxMin, Number(st.unload_dwell_min || 0));
              if (st.turnaround_flagged) waitFlagged += 1;
              if (st.on_site_now) waitOnSite = true;
            }
            const mat = Number(t.cost || 0);
            const haul = Number(t.trans_cost || 0);
            const tot = Number(t.total != null ? t.total : (mat + haul));
            m3 = round2(m3 + Number(ctx.ticketMeters(t) || 0));
            tons = round2(tons + Number(ctx.ticketTons(t) || 0));
            matCost = round2(matCost + mat);
            haulCost = round2(haulCost + haul);
            totalCost = round2(totalCost + tot);
          }
          if (waitCount === 0 && allowUnpairedTa) {
            waitCount = q.waitCount;
            waitFlagged = q.waitFlagged;
            waitMaxMin = q.waitMaxMin;
            waitOnSite = q.waitOnSite;
          }
          const hList = Array.from(haulersMap.entries()).sort((a, b) => b[1] - a[1]).map(([nm, cnt]) => cnt > 1 ? `${nm} (${cnt})` : nm);
          projected.push(Object.assign({}, q, {
            loads, ahLoads, otLoads, nightLoads, repShiftCount, repShiftDates,
            ownLoads, haulerLoads, haulersTxt: hList.join(', '),
            m3, tons, matCost, haulCost, totalCost,
            waitCount, waitFlagged, waitMaxMin, waitOnSite,
            tickets: matchTkts
          }));
        }
        qRows = projected.sort((a, b) => (b.totalCost - a.totalCost) || (b.loads - a.loads));
      }
    }
    const showBelow = qFilter === 'all' || qFilter === 'exceptions'
      ? dm.belowTicketEvents
      : dm.belowTicketEvents.filter(ev => {
          const t = ev && ev.ticket;
          if (!t) return false;
          if (qFilter === 'night') return isNightDispatchRow(t, dm.targetDate);
          if (qFilter === 'overtime') return Boolean(t.overtime);
          if (qFilter === 'rep_shifted') return hasRepShift(t);
          if (qFilter === 'turnaround') {
            const st = resolveTaStamp(dm, 'sales_tickets', t);
            return Boolean(st && st.turnaround_flagged);
          }
          return false;
        });
    const effBelow = showBelow;
    const shownBelow = effBelow.filter(ev => matchesQuickSearch(qNorm, [ev.ticket && ev.ticket.customer, ev.ticket && ev.ticket.product]));
    const showRulesUsed = (qFilter === 'all' ? dm.activeRulesUsed.slice(0, 5) : []).filter(ru => {
      if (!qNorm) return true;
      const info = describePriceRule(ctx, ru.rule);
      return matchesQuickSearch(qNorm, [info.party, info.sub, info.primaryRate]);
    });
    const footRaw = isFiltered
      ? summarizeRawList(ctx, qRows.reduce((acc, q) => acc.concat(q.tickets || []), []), dm.targetDate)
      : dm.rawSum;
    const belowShortSum = isFiltered && !qRows.length && shownBelow.length
      ? ctx.round2(shownBelow.reduce((s, ev) => s + Number(ev.shortfall || 0), 0))
      : 0;

    return `
      <div class="dops-card-body no-pad dops-flex-col">
        ${topStripHtml}
        <div class="dops-tbl-scroll">
          <table class="dops-table dops-fixed-3">
            <colgroup><col style="width:35%"><col style="width:34%"><col style="width:31%"></colgroup>
            <thead>
              <tr>
                <th>Source Site / Agreement</th>
                <th>Grade · Loads &amp; Haul</th>
                <th class="r">Cost / Rate</th>
              </tr>
            </thead>
            <tbody>
              ${shownBelow.map(ev => `
                <tr class="rrow" data-rkey="sales_tickets" data-rid="${esc(String(ev.ticket.id || ''))}">
                  <td class="dops-trunc"><div class="dops-grp-head"><span class="dops-kind crit">Below Rate</span><strong>${esc(capField('customer', ev.ticket.customer || '-', 'sales_tickets'))}</strong>${renderRepBadge(ctx, txDateOf(ev.ticket), repDateOf(ev.ticket))}</div></td>
                  <td class="dops-trunc">${esc(capField('product', ev.ticket.product || '', 'sales_tickets'))} · ${fmtUSD(ev.soldPrice, 1)} vs ${fmtUSD(ev.agreedPrice, 1)}</td>
                  <td class="r"><strong style="color:var(--crit)">-${fmtUSD(ev.shortfall, 0)}</strong></td>
                </tr>
              `).join('')}
              ${qRows.map(q => {
                const expKey = `quarry:${q.key}`;
                const innerHit = Boolean(isFiltered && qNorm && !matchesQuickSearch(qNorm, [q.site, q.supplier, q.product, q.company]));
                const isExp = Boolean(expMap[expKey] || innerHit);
                const repBadge = renderGroupRepBadge(ctx, q.repShiftCount, q.loads, q.repShiftDates, dm.targetDate);
                const subTkts = isExp ? (q.tickets || []) : [];
                return `
                  <tr class="dops-group-row${isExp ? ' is-expanded' : ''}" data-dops-expand="${esc(expKey)}" tabindex="0" data-ui-tip="Click to ${isExp ? 'collapse' : 'expand'} ${fmtNum(q.loads)} material ${q.loads === 1 ? 'ticket' : 'tickets'} from ${esc(q.site)}">
                    <td class="dops-trunc">
                      <div class="dops-grp-head">
                        <span class="dops-exp-chev">${ic(isExp ? 'chevron_down' : 'chevron_right')}</span>
                        <strong>${esc(capField('site', q.site, 'raw_purchases'))}</strong>
                        ${repBadge}
                        ${renderTurnaroundBadgeHtml(ctx, null, q)}
                        ${q.otLoads > 0 ? `<span class="dops-ot-badge" data-ui-tip="${q.otLoads} overtime haul">${ic('overtime')}${q.otLoads}</span>` : ''}
                        ${q.nightLoads > 0 ? `<span class="dops-night-badge" data-ui-tip="${q.nightLoads} night haul">${ic('moon')}${q.nightLoads}</span>` : ''}
                      </div>
                      <small class="dops-cell-sub dops-sub-pad">Source · ${relLink('suppliers', q.supplier, q.supplier, true)}</small>
                    </td>
                    <td class="dops-trunc">
                      <strong>${esc(capField('product', q.product, 'raw_purchases'))}</strong> · ${fmtNum(q.loads)} loads (${fmtNum(q.m3, 0)}m³)
                      <small class="dops-cell-sub">Own ${fmtNum(q.ownLoads)} · Haulers ${fmtNum(q.haulerLoads)}${q.haulersTxt ? ` (${esc(String(q.haulersTxt).split(',').map(h => capField('supplier', h.trim(), 'raw_purchases')).join(', '))})` : ''}</small>
                    </td>
                    <td class="r">
                      ${(q.matCost < 0 && q.totalCost < 0) ? `<span class="dops-site-pays-badge">Net Received</span><strong data-no-i18n="1">${fmtUSD(-q.totalCost, 0)}</strong>` : `<strong>${fmtUSD(q.totalCost, 0)}</strong>`}
                      <small class="dops-cell-sub">${q.matCost < 0 ? `Received ${fmtUSD(-q.matCost, 0)}` : `Material ${fmtUSD(q.matCost, 0)}`} · Transport ${fmtUSD(q.haulCost, 0)}</small>
                    </td>
                  </tr>
                  ${subTkts.map(t => {
                    const mat = Number(t.cost || 0);
                    const haul = Number(t.trans_cost || 0);
                    const tot = ctx.round2(Number(t.total != null ? t.total : (mat + haul)));
                    const m3 = Number(ctx.ticketMeters(t) || 0);
                    const capTruck = t.truck ? capField('truck', t.truck, 'raw_purchases') : '';
                    const capHaulerOwner = t.truck_owner ? capField('truck_owner', t.truck_owner, 'raw_purchases') : (t.driver ? capField('driver', t.driver, 'raw_purchases') : 'Hauler');
                    const haulerTag = t.transport_by === 'Company fleet' ? `Own ${capTruck}` : `${capTruck} (${capHaulerOwner})`;
                    const tStamp = window.MFG_TELEMATICS && typeof window.MFG_TELEMATICS.getTicketTurnaroundStamp === 'function' ? window.MFG_TELEMATICS.getTicketTurnaroundStamp('raw_purchases', t) : null;
                    return `
                      <tr class="rrow dops-subrow" data-rkey="raw_purchases" data-rid="${esc(String(t.id || ''))}">
                        <td class="dops-trunc">
                          <div class="dops-sub-cell">
                            <span class="dops-sub-indent"></span>
                            <strong class="mono">#${esc(String(t.ticket_no || t.id))}</strong>
                            ${t.time ? `<small class="dops-time-tag">${esc(String(t.time).slice(0, 5))}</small>` : ''}
                            <button type="button" class="tkt-print-mini dops-print-mini" data-print-ticket="raw" data-print-id="${esc(String(t.id || ''))}" data-ui-tip="Print Material Slip #${esc(String(t.ticket_no || ''))}">${ic('printer')}</button>
                            ${renderRepBadge(ctx, txDateOf(t), repDateOf(t))}
                            ${renderTurnaroundBadgeHtml(ctx, tStamp)}
                            ${t.overtime ? `<span class="dops-ot-badge" data-ui-tip="Overtime trip">${ic('overtime')}</span>` : (isNightDispatchRow(t, dm.targetDate) ? `<span class="dops-night-badge" data-ui-tip="Night trip">${ic('moon')}</span>` : '')}
                          </div>
                        </td>
                        <td class="dops-trunc"><b>${fmtNum(m3, m3 % 1 ? 1 : 0)}m³</b> · ${esc(haulerTag.trim())}</td>
                        <td class="r">${(mat < 0 && tot < 0) ? `<span class="dops-site-pays-badge">Net Received</span><strong data-no-i18n="1">${fmtUSD(-tot, 0)}</strong>` : `<strong>${fmtUSD(tot, 0)}</strong>`} <small style="color:var(--muted)">${mat < 0 ? `Received ${fmtUSD(-mat, 0)}` : `Material ${fmtUSD(mat, 0)}`} · Transport ${fmtUSD(haul, 0)}</small></td>
                      </tr>
                    `;
                  }).join('')}
                `;
              }).join('')}
              ${/* Money first: the day's quarry cost rows lead, agreements written today follow them. */ ''}
              ${(qFilter === 'all' ? dm.dayPriceRules : []).filter(pr => matchesQuickSearch(qNorm, [pr.customer, pr.supplier, pr.product, pr.site])).map(pr => {
                const info = describePriceRule(ctx, pr);
                return `
                  <tr class="rrow" data-rkey="price_rules" data-rid="${esc(String(pr.id || ''))}">
                    <td class="dops-trunc"><span class="dops-kind rule">New</span> <strong>${esc(info.party)}</strong></td>
                    <td class="dops-trunc">${esc(info.sub || pr.rule_type || 'Agreement')}</td>
                    <td class="r">${info.sitePays ? '<span class="dops-site-pays-badge" data-ui-tip="The site pays us this rate to take the material. It is money owed to us, not a cost.">Site Pays Us</span>' : ''}<strong>${esc(info.primaryRate)}</strong>${info.haulRate ? `<small class="dops-cell-sub">${esc(info.haulRate)}</small>` : ''}</td>
                  </tr>
                `;
              }).join('')}
              ${showRulesUsed.map(ru => {
                const info = describePriceRule(ctx, ru.rule);
                return `
                  <tr class="rrow" data-rkey="price_rules" data-rid="${esc(String(ru.rule.id || ''))}">
                    <td class="dops-trunc"><span class="dops-kind cash">Agreed</span> <strong>${esc(info.party)}</strong></td>
                    <td class="dops-trunc">${esc(info.sub || info.badge)} (${fmtNum(ru.loads)} ${ru.loads === 1 ? 'load' : 'loads'})</td>
                    <td class="r">${info.sitePays ? '<span class="dops-site-pays-badge" data-ui-tip="The site pays us this rate to take the material. It is money owed to us, not a cost.">Site Pays Us</span>' : ''}<strong>${esc(info.primaryRate)}</strong>${info.haulRate ? `<small class="dops-cell-sub">${esc(info.haulRate)}</small>` : ''}</td>
                  </tr>
                `;
              }).join('')}
              ${!qRows.length && !showRulesUsed.length && !shownBelow.length ? `<tr><td colspan="3" class="dops-empty">${qFilter !== 'all' || qNorm ? `No material entries match the active spotlight filter on ${esc(fmtShortDay(dm.targetDate))}.` : `No material purchases or rate agreements active on ${esc(fmtShortDay(dm.targetDate))}.`}</td></tr>` : ''}
            </tbody>
            <tfoot>
              <tr>
                <td>${fmtNum(qRows.length)} Source ${qRows.length === 1 ? 'Site' : 'Sites'} (${fmtNum(footRaw.loads)} loads · ${fmtNum(footRaw.m3, 0)} m³)</td>
                <td>${fmtNum(isFiltered ? showRulesUsed.length : dm.activeRulesUsed.length)} Active Rules Used</td>
                <td class="r">${isFiltered && !qRows.length && belowShortSum > 0 ? `-${fmtUSD(belowShortSum, 0)}` : fmtUSD(footRaw.totalCost, 0)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    `;
  }

  function resolveDopsPerms(ctx) {
    const ent = (typeof window !== 'undefined' && window.MFG_ENTERPRISE) ? window.MFG_ENTERPRISE : null;
    const getUser = (ctx && typeof ctx.activeUser === 'function') ? ctx.activeUser : (ent && typeof ent.activeUser === 'function' ? ent.activeUser : null);
    const u = getUser ? getUser() : null;
    // The page lens (Entry seats see the whole day, owner 2026-11-25) when the caller passes none.
    const entLens = ent ? (typeof ent.dailyOpsSeatLens === 'function' ? ent.dailyOpsSeatLens : (typeof ent.seatLens === 'function' ? ent.seatLens : null)) : null;
    const lensFn = (ctx && typeof ctx.seatLens === 'function') ? ctx.seatLens : entLens;
    const hasCustomMockHooks = Boolean(
      ctx && (
        (typeof ctx.isOwner === 'function' && ent && typeof ent.isOwner === 'function' && ctx.isOwner !== ent.isOwner) ||
        (typeof ctx.canViewHub === 'function' && ent && typeof ent.canViewHub === 'function' && ctx.canViewHub !== ent.canViewHub)
      )
    );
    if (lensFn && !hasCustomMockHooks) {
      const l = lensFn(u);
      return {
        canBooks: Boolean(l.books),
        canExp: Boolean(l.expenses),
        canPayroll: Boolean(l.payrollDollars != null ? l.payrollDollars : l.payroll),
        canFullPnl: Boolean(l.profit),
        canTax: Boolean(l.tax),
        canJv: Boolean(l.partnerSplits)
      };
    }
    const chkOwner = (ctx && typeof ctx.isOwner === 'function') ? ctx.isOwner : (ent && typeof ent.isOwner === 'function' ? ent.isOwner : null);
    const chkHub = (ctx && typeof ctx.canViewHub === 'function') ? ctx.canViewHub : (ent && typeof ent.canViewHub === 'function' ? ent.canViewHub : null);
    const owner = chkOwner ? Boolean(chkOwner(u)) : (!u);
    const canBooks = owner || Boolean(chkHub && chkHub('cashflow', u) && chkHub('ledger', u));
    const canExp = owner || Boolean(!chkHub || chkHub('expenses', u));
    const canPayroll = owner || Boolean(!chkHub || chkHub('payroll', u));
    const canFullPnl = Boolean(canBooks && canExp);
    // Tax figures and partner (JV) splits follow the app's own rules (Entry seats see neither; owner 2026-11-20
    // opened Daily Operations to Entry seats). Fail closed when the checks are not wired.
    const chkTax = (ctx && typeof ctx.canSeeTaxBreakdown === 'function') ? ctx.canSeeTaxBreakdown : null;
    const chkTable = (ctx && typeof ctx.canAccessTable === 'function') ? ctx.canAccessTable : null;
    // No owner shortcut: canSeeTaxBreakdown already passes owners and refuses demo visitors.
    const canTax = Boolean(chkTax && u && chkTax(u));
    const canJv = Boolean(chkTable && u && chkTable('jv_distributions', u));
    return { canBooks, canExp, canPayroll, canFullPnl, canTax, canJv };
  }

  // Where the day's sales went, as one bar: its full width is the larger of sales and total costs, so a loss
  // shows as costs running past the sales mark. Drawn on the Operating Profit card (the cost table under it
  // lists the same figures), and only when the bar and the profit figure agree (a refund can turn a cost
  // negative, which a bar cannot show).
  function renderDayPnlBarHtml(ctx, dm) {
    const payAndComm = ctx.round2(dm.salariesPaid + dm.salesSum.commUsd);
    const bSales = Math.max(0, Number(dm.salesSum.grossExVat) || 0);
    const bQuarry = Math.max(0, Number(dm.rawSum.totalCost) || 0);
    const bExp = Math.max(0, Number(dm.expExVat) || 0);
    const bPay = Math.max(0, Number(payAndComm) || 0);
    const bCosts = bQuarry + bExp + bPay;
    const bBase = Math.max(bSales, bCosts);
    const bPct = v => (bBase > 0 ? Math.max(0, Math.min(100, (v / bBase) * 100)) : 0).toFixed(2);
    const bLoss = bCosts > bSales;
    const bAgrees = Math.abs((bSales - bCosts) - Number(dm.operatingProfit || 0)) < 1;
    if (!(bBase > 0) || !bAgrees) return '';
    return `
        <div class="dops-pnl-bar" role="img" aria-label="Where the day's sales went">
          <span class="dops-pnl-seg q" style="width:${bPct(bQuarry)}%"></span><span class="dops-pnl-seg e" style="width:${bPct(bExp)}%"></span><span class="dops-pnl-seg p" style="width:${bPct(bPay)}%"></span>${bLoss ? '' : `<span class="dops-pnl-seg g" style="width:${bPct(bSales - bCosts)}%"></span>`}
          ${bLoss ? `<span class="dops-pnl-over" style="inset-inline-start:${bPct(bSales)}%"></span><span class="dops-pnl-mark" style="inset-inline-start:${bPct(bSales)}%"></span>` : ''}
        </div>`;
  }

  function renderPanel3ExpensesPnl(ctx, dm, lens, isSingleCo) {
    const { esc, ic, fmtUSD, fmtNum, coBadge, relLink, norm } = ctx;
    const perms = resolveDopsPerms(ctx);
    if (!perms.canExp && !perms.canBooks) {
      return `<div class="dops-card-body no-pad dops-flex-col"><div class="dops-empty">Day P&amp;L and Cash Till balances require Treasury &amp; General Ledger hub permissions.</div></div>`;
    }
    if (!perms.canExp) {
      return `<div class="dops-card-body no-pad dops-flex-col"><div class="dops-empty">Expense bills require Expenses hub permission.</div></div>`;
    }
    const qFilter = String(ctx.STATE.dailyOpsQuickFilter || 'all');
    const qNorm = String(ctx.STATE.dailyOpsQuickSearch || '').trim().toLowerCase();
    const isFiltered = qFilter !== 'all' || Boolean(qNorm);
    const expMap = ctx.STATE.dailyOpsExpanded || {};
    const round2 = ctx.round2;

    if (lens === 'stock' || lens === 'items') {
      const noItemFilter = qFilter === 'overtime' || qFilter === 'night' || qFilter === 'ghost_night' || qFilter === 'zero_staff_night' || qFilter === 'exceptions' || qFilter === 'turnaround';
      const repExpIds = qFilter === 'rep_shifted'
        ? new Set((dm.expenseBillRows || []).filter(b => b.isRepShifted).map(b => String(b.id || '')))
        : null;
      const items = noItemFilter ? [] : dm.dayExpItems.filter(it => {
        if (repExpIds && !repExpIds.has(String(it.expense_id || ''))) return false;
        return matchesQuickSearch(qNorm, [it.item_name, it.subcategory, it.category, it.target_equipment, it.warehouse_location]);
      });
      const wh = noItemFilter ? [] : dm.dayWhMoves.filter(wm => {
        if (qFilter === 'rep_shifted' && !hasRepShift(wm)) return false;
        return matchesQuickSearch(qNorm, [wm.item_name, wm.warehouse_location, wm.target_equipment]);
      });
      const itemsTotal = isFiltered ? round2(items.reduce((s, it) => s + Number(it.line_total || 0), 0)) : dm.expTotal;
      return `
        <div class="dops-card-body no-pad dops-flex-col">
          <div class="dops-tbl-scroll">
            <table class="dops-table dops-fixed-3">
              <colgroup><col style="width:44%"><col style="width:32%"><col style="width:24%"></colgroup>
              <thead>
                <tr>
                  <th>Part / Expense Line Item</th>
                  <th>Target Asset · Qty</th>
                  <th class="r">Line Total</th>
                </tr>
              </thead>
              <tbody>
                ${items.map(it => `
                  <tr class="rrow" data-rkey="expenses" data-rid="${esc(String(it.expense_id || ''))}">
                    <td class="dops-trunc"><strong>${esc(capField(it.item_name ? 'item_name' : 'subcategory', it.item_name || it.subcategory || 'Item', 'expenses'))}</strong> <small class="dops-cell-sub">${esc(capField('category', it.category || '', 'expenses'))}</small></td>
                    <td class="dops-trunc">${esc(capField(it.target_equipment ? 'target_equipment' : 'warehouse_location', it.target_equipment || it.warehouse_location || 'Plant', 'expenses'))} · ×${fmtNum(it.qty || 1, 0)}</td>
                    <td class="r"><strong>${fmtUSD(it.line_total || 0, 0)}</strong></td>
                  </tr>
                `).join('')}
                ${wh.map(wm => `
                  <tr class="rrow" data-rkey="warehouse_movements" data-rid="${esc(String(wm.id || ''))}">
                    <td class="dops-trunc"><span class="dops-kind fuel">Stock</span> <strong>${esc(capField('item_name', wm.item_name || 'Warehouse Item', 'warehouse_movements'))}</strong></td>
                    <td class="dops-trunc">${esc([capField('warehouse_location', wm.warehouse_location, 'warehouse_movements'), capField('target_equipment', wm.target_equipment, 'warehouse_movements')].filter(Boolean).join(' · '))}</td>
                    <td class="r">${fmtNum(wm.qty_delta || wm.qty || 0, 0)} ${esc(wm.uom || '')}</td>
                  </tr>
                `).join('')}
                ${!items.length && !wh.length ? `<tr><td colspan="3" class="dops-empty">No part items or warehouse stock movements on ${esc(fmtShortDay(dm.targetDate))}.</td></tr>` : ''}
              </tbody>
              <tfoot>
                <tr>
                  <td colspan="2">${fmtNum(items.length)} Line Items · ${fmtNum(wh.length)} Stock Moves</td>
                  <td class="r">${fmtUSD(itemsTotal, 0)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      `;
    }

    if (lens === 'bills') {
      // One row per supplier, largest first; a supplier with several bills opens to them. A bill with no
      // supplier name keeps its own row, and in a group view one supplier stays split by company.
      const bills = (dm.expenseBillRows || []).filter(b => {
        if (qFilter === 'rep_shifted' && !b.isRepShifted) return false;
        if (qFilter === 'exceptions' && !b.isPending) return false;
        if (qFilter === 'overtime' || qFilter === 'night' || qFilter === 'ghost_night' || qFilter === 'zero_staff_night' || qFilter === 'turnaround') return false;
        if (qNorm && !matchesQuickSearch(qNorm, [b.supplier, b.category, b.subcategory, b.equipment, b.notes, b.invoice, (b.itemNames || []).join(' ')])) return false;
        return true;
      });
      const whBills = (qFilter === 'all' ? dm.dayWhMoves : []).filter(wm => matchesQuickSearch(qNorm, [wm.item_name, wm.warehouse_location, wm.target_equipment]));
      const supMap = new Map();
      const supGroups = [];
      bills.forEach((b, bi) => {
        const k = b.noSupplier ? `_solo_${bi}` : `${isSingleCo ? '' : `${norm(b.company)}|`}${norm(b.supplier)}`;
        let g = supMap.get(k);
        if (!g) {
          g = { key: k, supplier: b.supplier, company: b.company, bills: [], amount: 0, pending: 0, repShiftCount: 0, repShiftDates: [], methods: [], cats: [] };
          supMap.set(k, g);
          supGroups.push(g);
        }
        g.bills.push(b);
        g.amount = round2(g.amount + b.amount);
        if (b.isPending) g.pending += 1;
        if (b.isRepShifted) {
          g.repShiftCount += 1;
          if (b.repDate && !g.repShiftDates.includes(b.repDate)) g.repShiftDates.push(b.repDate);
        }
        if (b.method && !g.methods.includes(b.method)) g.methods.push(b.method);
        const cl = b.subcategory || b.category;
        if (cl && !g.cats.includes(cl)) g.cats.push(cl);
      });
      supGroups.sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
      const blankChev = supGroups.some(g => g.bills.length > 1) ? '<span class="dops-exp-chev is-blank" aria-hidden="true"></span>' : '';
      const billBadgeCls = b => (b.isPending ? 'maint' : (b.isCredit ? 'rule' : 'exp'));
      const billAmt = b => (b.isPending && b.amount === 0 ? 'Pending' : fmtUSD(b.amount, 0));
      const billNote = b => b.notes || (b.itemNames && b.itemNames.length ? b.itemNames.join(', ') : '');
      let fBillCnt = dm.expCount, fItemCnt = dm.dayExpItems.length, fCashExp = dm.cashExp, fCredExp = dm.creditExp, fTotExp = dm.expTotal;
      if (isFiltered) {
        fBillCnt = bills.length;
        fItemCnt = bills.reduce((a, b) => a + (b.itemNames ? b.itemNames.length : 0), 0);
        fCashExp = 0; fCredExp = 0; fTotExp = 0;
        for (let i = 0; i < bills.length; i++) {
          const b = bills[i];
          fTotExp += Number(b.amount || 0);
          if (b.isCash) fCashExp += Number(b.amount || 0);
          else if (b.isCredit) fCredExp += Number(b.amount || 0);
        }
        fCashExp = round2(fCashExp);
        fCredExp = round2(fCredExp);
        fTotExp = round2(fTotExp);
      }
      return `
      <div class="dops-card-body no-pad dops-flex-col">
        <div class="dops-tbl-scroll">
          <table class="dops-table dops-fixed-3">
            <colgroup><col style="width:41%"><col style="width:37%"><col style="width:22%"></colgroup>
            <thead>
              <tr>
                <th>Supplier &amp; Asset</th>
                <th>Category, Terms &amp; Note</th>
                <th class="r">Amount</th>
              </tr>
            </thead>
            <tbody>
              ${supGroups.map(g => {
                if (g.bills.length === 1) {
                  const b = g.bills[0];
                  const noteOrItem = billNote(b);
                  return `
                  <tr class="rrow" data-rkey="expenses" data-rid="${esc(String(b.id || ''))}">
                    <td class="dops-trunc">
                      <div class="dops-grp-head">${blankChev}${!isSingleCo ? `${coBadge(b.company)} ` : ''}${relLink('suppliers', b.supplier, b.supplier, true)}${renderRepBadge(ctx, b.txDate, b.repDate)}</div>
                      ${b.equipment ? `<small class="dops-cell-sub">Unit: <b>${esc(b.equipment)}</b></small>` : ''}
                    </td>
                    <td class="dops-trunc">
                      <span class="dops-kind ${billBadgeCls(b)}">${esc(b.method)}</span> <strong>${esc(b.subcategory || b.category)}</strong>
                      ${noteOrItem ? `<small class="dops-cell-sub">${esc(noteOrItem)}</small>` : ''}
                    </td>
                    <td class="r"><strong>${billAmt(b)}</strong></td>
                  </tr>`;
                }
                const expKey = `expsup:${g.key}`;
                // A search that hits a bill's note or unit, not the supplier, opens the supplier on that bill.
                const innerHit = Boolean(qNorm && !matchesQuickSearch(qNorm, [g.supplier, g.company]));
                const isExp = Boolean(expMap[expKey] || innerHit);
                const repBadge = renderGroupRepBadge(ctx, g.repShiftCount, g.bills.length, g.repShiftDates, dm.targetDate);
                const grpBadge = g.pending > 0
                  ? `<span class="dops-kind maint">${fmtNum(g.pending)} Pending</span>`
                  : (g.methods.length === 1 ? `<span class="dops-kind ${billBadgeCls(g.bills[0])}">${esc(g.methods[0])}</span>` : '');
                return `
                  <tr class="dops-group-row dops-sup-grp${isExp ? ' is-expanded' : ''}" data-dops-expand="${esc(expKey)}" data-sup-count="${g.bills.length}" tabindex="0" data-ui-tip="Click to ${isExp ? 'collapse' : 'expand'} ${fmtNum(g.bills.length)} bills from ${esc(g.supplier)}">
                    <td class="dops-trunc"><div class="dops-grp-head"><span class="dops-exp-chev">${ic(isExp ? 'chevron_down' : 'chevron_right')}</span>${!isSingleCo ? `${coBadge(g.company)} ` : ''}${relLink('suppliers', g.supplier, g.supplier, true)}${repBadge}</div></td>
                    <td class="dops-trunc">${grpBadge} <span class="dops-cash-count">${fmtNum(g.bills.length)} bills</span>${g.cats.length ? `<span class="dops-cash-sum" data-no-i18n="1"> · ${esc(g.cats.slice(0, 2).join(', '))}</span>` : ''}</td>
                    <td class="r"><strong>${fmtUSD(g.amount, 0)}</strong></td>
                  </tr>${isExp ? g.bills.map(b => {
                    const noteOrItem = billNote(b);
                    return `
                  <tr class="rrow dops-subrow" data-rkey="expenses" data-rid="${esc(String(b.id || ''))}">
                    <td class="dops-trunc"><div class="dops-sub-cell"><span class="dops-sub-indent"></span><strong>${esc(b.subcategory || b.category)}</strong>${b.equipment ? ` <small style="color:var(--muted)">· ${esc(b.equipment)}</small>` : ''} ${renderRepBadge(ctx, b.txDate, b.repDate)}</div></td>
                    <td class="dops-trunc"><span class="dops-kind ${billBadgeCls(b)}">${esc(b.method)}</span>${noteOrItem ? ` <span style="color:var(--muted)">${esc(noteOrItem)}</span>` : ''}</td>
                    <td class="r"><strong>${billAmt(b)}</strong></td>
                  </tr>`;
                  }).join('') : ''}`;
              }).join('')}
              ${whBills.map(wm => `
                <tr class="rrow" data-rkey="warehouse_movements" data-rid="${esc(String(wm.id || ''))}">
                  <td class="dops-trunc"><div class="dops-grp-head">${blankChev}<strong>${esc(wm.item_name || 'Stock Move')}</strong></div></td>
                  <td class="dops-trunc"><span class="dops-kind fuel">Stock</span> ${esc([wm.warehouse_location, wm.target_equipment].filter(Boolean).join(' · '))}</td>
                  <td class="r">${fmtNum(wm.qty_delta || wm.qty || 0, 0)} ${esc(wm.uom || '')}</td>
                </tr>
              `).join('')}
              ${!bills.length && !whBills.length ? `<tr><td colspan="3" class="dops-empty">${qFilter !== 'all' || qNorm ? `No expense bills match the active spotlight filter on ${esc(fmtShortDay(dm.targetDate))}.` : `No operational expenses or stock bills recorded on ${esc(fmtShortDay(dm.targetDate))}.`}</td></tr>` : ''}
            </tbody>
            <tfoot>
              <tr>
                <td>${fmtNum(fBillCnt)} ${fBillCnt === 1 ? 'Bill' : 'Bills'} · ${fmtNum(fItemCnt)} ${fItemCnt === 1 ? 'Item' : 'Items'}</td>
                <td>Cash ${fmtUSD(fCashExp, 0)} · Credit ${fmtUSD(fCredExp, 0)}</td>
                <td class="r">${fmtUSD(fTotExp, 0)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    `;
    }

    // Default ('costs'): every cost of the day in one ranked table. A seat that sees the day's profit gets
    // material and transport, each expense category, payroll and commissions, and a footer that ties them to
    // the profit (sales before VAT less the rows). A seat with expenses only gets the expense categories.
    const full = Boolean(perms.canFullPnl);
    const filtersOff = qFilter === 'all' && !qNorm;
    const tie = full && filtersOff;
    let catRows = dm.expCategoryRows || [];
    if (filtersOff) {
      if (full) catRows = catRows.filter(r => r.costCount > 0);
    } else if (qFilter === 'overtime' || qFilter === 'night' || qFilter === 'ghost_night' || qFilter === 'zero_staff_night' || qFilter === 'turnaround') {
      catRows = [];
    } else {
      const projected = [];
      for (let i = 0; i < catRows.length; i++) {
        const r = catRows[i];
        const cHit = !qNorm || matchesQuickSearch(qNorm, [r.label, r.category, r.method]);
        const matchBills = (r.bills || []).filter(b => {
          if (full && b.isVat) return false;
          if (qFilter === 'rep_shifted' && !b.isRepShifted) return false;
          if (qFilter === 'exceptions' && !b.isPending) return false;
          if (qNorm && !cHit && !matchesQuickSearch(qNorm, [b.supplier, b.equipment, b.notes, b.invoice])) return false;
          return true;
        });
        if (!matchBills.length) continue;
        let amount = 0, exVat = 0, costCount = 0, pending = 0, repShiftCount = 0;
        const repShiftDates = [];
        for (let k = 0; k < matchBills.length; k++) {
          const b = matchBills[k];
          amount = round2(amount + b.amount);
          if (!b.isVat) { exVat = round2(exVat + b.amount); costCount += 1; }
          if (b.isPending) pending += 1;
          if (b.isRepShifted) {
            repShiftCount += 1;
            if (b.repDate && !repShiftDates.includes(b.repDate)) repShiftDates.push(b.repDate);
          }
        }
        projected.push(Object.assign({}, r, {
          bills: matchBills, amount, exVat, count: matchBills.length, costCount, pending, repShiftCount, repShiftDates
        }));
      }
      catRows = projected;
    }
    const costRows = catRows.map(r => ({
      kind: 'exp',
      tone: 'e',
      cat: r,
      amount: full ? Number(r.exVat || 0) : Number(r.amount || 0),
      count: full ? r.costCount : r.count
    }));
    if (tie) {
      const matCost = Number(dm.rawSum.totalCost || 0);
      const payCost = Number(dm.salariesPaid || 0);
      const commCost = Number(dm.salesSum.commUsd || 0);
      if (Math.abs(matCost) >= 0.005) costRows.push({ kind: 'material', tone: 'q', label: 'Material & Transport', amount: matCost, count: Number(dm.rawSum.loads || 0), unit: ['load', 'loads'], attr: 'data-dops-open-drawer="raw"', tip: 'Raw material and third-party transport of the day. Click to see the receipts.' });
      if (perms.canPayroll) {
        if (Math.abs(payCost) >= 0.005) costRows.push({ kind: 'payroll', tone: 'p', label: 'Payroll', amount: payCost, count: Number(dm.salCount || 0), unit: ['voucher', 'vouchers'], attr: 'data-dops-lens="plant:overview"', tip: 'Salaries paid on this day. Click to see who was paid.' });
        if (Math.abs(commCost) >= 0.005) costRows.push({ kind: 'commission', tone: 'p', label: 'Sales Commissions', amount: commCost, count: 0, unit: null, attr: 'data-dops-open-drawer="sales"', tip: 'Commissions due on the day\'s sales tickets. Click to see the tickets.' });
      } else {
        // No payroll dollars for this seat: salaries and commissions stay one figure, with no voucher count.
        const payAndComm = round2(payCost + commCost);
        if (Math.abs(payAndComm) >= 0.005) costRows.push({ kind: 'payroll', tone: 'p', label: 'Payroll & Commissions', amount: payAndComm, count: 0, unit: null, attr: 'data-dops-lens="plant:overview"', tip: 'Salaries and sales commissions paid' });
      }
    }
    costRows.sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
    const shareBase = costRows.reduce((a, r) => a + Math.max(0, r.amount), 0);
    // A category name the dictionary knows is shown translated; any other name is the user's own wording and
    // stays as typed, like every other record value.
    const i18nApi = (typeof window !== 'undefined' && window.MFG_I18N && typeof window.MFG_I18N.isTranslated === 'function') ? window.MFG_I18N : null;
    const rawAttr = txt => ((i18nApi && i18nApi.isTranslated(String(txt || ''), 'ar') && i18nApi.isTranslated(String(txt || ''), 'fr')) ? '' : ' data-no-i18n="1"');
    const sharePct = v => (shareBase > 0 ? Math.max(0, Math.min(100, (Math.max(0, v) / shareBase) * 100)) : 0);
    const shareCell = (row, extraHtml) => {
      const pct = sharePct(row.amount);
      return `<div class="dops-share-cell"><span class="dops-share-track" aria-hidden="true"><span class="dops-share-fill ${row.tone}" style="width:${pct.toFixed(1)}%"></span></span><span class="dops-share-pct">${Math.round(pct)}%</span>${extraHtml || ''}</div>`;
    };
    const costsTotal = tie ? round2(Number(dm.rawSum.totalCost || 0) + Number(dm.expExVat || 0) + Number(dm.salariesPaid || 0) + Number(dm.salesSum.commUsd || 0)) : 0;
    const vatOnBills = tie ? round2(Number(dm.expTotal || 0) - Number(dm.expExVat || 0)) : 0;
    const opProfit = Number(dm.operatingProfit || 0);
    let footCashExp = dm.cashExp, footCredExp = dm.creditExp, footTotExp = dm.expTotal;
    if (!tie && !filtersOff) {
      footCashExp = 0; footCredExp = 0; footTotExp = 0;
      for (let i = 0; i < costRows.length; i++) {
        const cr = costRows[i];
        if (cr.kind !== 'exp' || !cr.cat) continue;
        const bs = cr.cat.bills || [];
        for (let k = 0; k < bs.length; k++) {
          const b = bs[k];
          footTotExp += Number(b.amount || 0);
          if (b.isCash) footCashExp += Number(b.amount || 0);
          else if (b.isCredit) footCredExp += Number(b.amount || 0);
        }
      }
      footCashExp = round2(footCashExp);
      footCredExp = round2(footCredExp);
      footTotExp = round2(footTotExp);
    }
    const offTransHtml = (dm.shiftScope === 'off_hours' && dm.transportSummary) ? (() => {
      const tr = dm.transportSummary;
      return `<div class="dops-cash-bar-box dops-substrip" id="dopsOffHoursTransStrip">
        <div class="dops-cash-bar-top">
          <span><strong>Transportation &amp; Haulage</strong> · Raw Haul <strong>${fmtUSD(tr.rawHaulCost, 0)}</strong>${tr.expTransportCost > 0 ? ` + Bills <strong>${fmtUSD(tr.expTransportCost, 0)}</strong>` : ''} · Delivery Billed <strong>${fmtUSD(tr.billedRev, 0)}</strong>${perms.canPayroll && tr.driverTripOtPay != null ? ` · Driver OT <strong>${fmtUSD(tr.driverTripOtPay, 0)}</strong>` : ''}</span>
        </div>
      </div>`;
    })() : '';
    return `
        <div class="dops-card-body no-pad dops-flex-col">
          ${offTransHtml}
          <div class="dops-tbl-scroll">
            <table class="dops-table dops-fixed-3 dops-cost-table">
              <colgroup><col style="width:52%"><col style="width:26%"><col style="width:22%"></colgroup>
              <thead>
                <tr>
                  <th>${full ? 'Cost' : 'Expense Category'}</th>
                  <th>${full ? 'Share of Costs' : 'Share of Expenses'}</th>
                  <th class="r">Amount</th>
                </tr>
              </thead>
              <tbody>
                ${costRows.map(row => {
                  if (row.kind !== 'exp') {
                    const cntHtml = row.unit && row.count > 0 ? `<span class="dops-cost-cnt">· ${fmtNum(row.count)} ${row.count === 1 ? row.unit[0] : row.unit[1]}</span>` : '';
                    return `
                    <tr class="dops-group-row dops-cost-jump" ${row.attr} data-dops-cost-row="${row.kind}" data-amt="${Number(row.amount).toFixed(2)}" tabindex="0" data-ui-tip="${esc(row.tip)}">
                      <td class="dops-trunc"><div class="dops-grp-head"><span class="dops-exp-chev is-jump">${ic('chevron_right')}</span><i class="dops-pnl-dot ${row.tone}"></i><strong>${esc(row.label)}</strong>${cntHtml}</div></td>
                      <td>${shareCell(row)}</td>
                      <td class="r"><b class="dops-cost-amt">${fmtUSD(row.amount, 0)}</b></td>
                    </tr>`;
                  }
                  const r = row.cat;
                  const expKey = `expcat:${r.key}`;
                  const innerHit = Boolean(!filtersOff && qNorm && !matchesQuickSearch(qNorm, [r.label, r.category, r.method]));
                  const isExp = Boolean(expMap[expKey] || innerHit);
                  // The reporting-day chip stays on the bills (opened rows); on a filtered view it marks the category too.
                  const repBadge = qFilter === 'rep_shifted' ? renderGroupRepBadge(ctx, r.repShiftCount, r.count, r.repShiftDates, dm.targetDate) : '';
                  const subBills = isExp ? (filtersOff ? (r.bills || []).filter(b => !(full && b.isVat)) : (r.bills || [])) : [];
                  const cntHtml = r.pending
                    ? `<span class="dops-kind maint">Pending</span>`
                    : `<span class="dops-cost-cnt">· ${fmtNum(row.count)} ${row.count === 1 ? 'bill' : 'bills'}</span>`;
                  return `
                    <tr class="dops-group-row${isExp ? ' is-expanded' : ''}" data-dops-expand="${esc(expKey)}" data-dops-cost-row="exp" data-amt="${Number(row.amount).toFixed(2)}" tabindex="0" data-ui-tip="Click to ${isExp ? 'collapse' : 'expand'} ${fmtNum(row.count)} expense ${row.count === 1 ? 'bill' : 'bills'}">
                      <td class="dops-trunc">
                        <div class="dops-grp-head">
                          <span class="dops-exp-chev">${ic(isExp ? 'chevron_down' : 'chevron_right')}</span>
                          <i class="dops-pnl-dot e"></i><strong>${r.hasBoth ? `<span${rawAttr(r.category)}>${esc(r.category)}</span> · <span${rawAttr(r.subcategory)}>${esc(r.subcategory)}</span>` : `<span${rawAttr(r.label)}>${esc(r.label)}</span>`}</strong>${cntHtml}${repBadge}
                        </div>
                      </td>
                      <td>${shareCell(row)}</td>
                      <td class="r"><b class="dops-cost-amt">${fmtUSD(row.amount, 0)}</b></td>
                    </tr>
                    ${subBills.map(b => `
                      <tr class="rrow dops-subrow" data-rkey="expenses" data-rid="${esc(String(b.id || ''))}">
                        <td class="dops-trunc"><div class="dops-sub-cell"><span class="dops-sub-indent"></span><strong>${esc(b.supplier)}</strong>${b.equipment ? ` <small style="color:var(--muted)">· ${esc(b.equipment)}</small>` : ''} ${renderRepBadge(ctx, b.txDate, b.repDate)}</div></td>
                        <td class="dops-trunc">${esc(b.notes || b.method)}</td>
                        <td class="r"><strong>${b.isPending && b.amount === 0 ? 'Pending' : fmtUSD(b.amount, 0)}</strong></td>
                      </tr>
                    `).join('')}
                  `;
                }).join('') || `<tr><td colspan="3" class="dops-empty">${filtersOff ? `No costs recorded on ${esc(fmtShortDay(dm.targetDate))}.` : `No expense categories match on ${esc(fmtShortDay(dm.targetDate))}.`}</td></tr>`}
                ${tie && perms.canTax && Math.abs(vatOnBills) >= 0.005 ? `
                    <tr class="dops-cost-note-row" data-dops-cost-vat="${vatOnBills.toFixed(2)}">
                      <td class="dops-trunc" colspan="2"><span style="color:var(--muted)">VAT on Bills · Not Counted as a Cost</span></td>
                      <td class="r"><span style="color:var(--muted)">${fmtUSD(vatOnBills, 0)}</span></td>
                    </tr>` : ''}
              </tbody>
              <tfoot>
                ${tie ? `
                <tr class="dops-cost-foot" data-dops-cost-sales="${Number(dm.salesSum.grossExVat || 0).toFixed(2)}" data-dops-cost-total="${costsTotal.toFixed(2)}" data-dops-cost-profit="${opProfit.toFixed(2)}">
                  <td data-ui-tip="Sales before VAT">Sales Before VAT <b>${fmtUSD(dm.salesSum.grossExVat, 0)}</b></td>
                  <td data-ui-tip="Every cost of the day: material and transport, expenses before VAT, payroll and commissions">Costs <b>${fmtUSD(costsTotal, 0)}</b></td>
                  <td class="r ${opProfit < 0 ? 'crit' : 'good'}" data-ui-tip="Operating profit: sales before VAT less every cost of the day"><span class="dops-cost-res">${opProfit < 0 ? 'Loss' : 'Profit'}</span> <b>${fmtUSD(opProfit, 0)}</b></td>
                </tr>` : `
                <tr>
                  <td colspan="2">Cash ${fmtUSD(footCashExp, 0)} · Credit ${fmtUSD(footCredExp, 0)}</td>
                  <td class="r">${fmtUSD(footTotExp, 0)}</td>
                </tr>`}
              </tfoot>
            </table>
          </div>
        </div>
      `;
  }

  // ---- Cash Flow panel: one row per flow and counterparty (owner 2026-11-24) ----
  // Entries of one flow kind to one counterparty fold into a single row that opens to its entries.
  // External In and External Out of one counterparty net into one row, named by the sign of the net,
  // and lead the table when pinExternal is set. Sums of the day's rows only: nothing is re-derived.
  function cashPartyKey(name) {
    return String(name == null ? '' : name).trim().replace(/\s+/g, ' ').toLowerCase();
  }

  function groupCashMoves(moves, opts) {
    const o = opts || {};
    const cents = v => Math.round(Number(v || 0) * 100);
    const byKey = new Map();
    const groups = [];
    (moves || []).forEach(m => {
      const isExt = m.rkey === 'external_movements';
      // An entry saved with no counterparty carries a stand-in label ("External Inflow", "Supplier"...):
      // nothing says two of those are the same party, so each keeps its own row.
      const key = m.noParty
        ? ['solo', String(m.rkey || ''), String(m.rid == null ? '' : m.rid), String(groups.length)].join('|')
        : [
          isExt ? 'ext' : String(m.badgeTxt || '').toLowerCase(),
          o.splitByCompany ? String(m.company || '').toLowerCase() : '',
          cashPartyKey(m.party)
        ].join('|');
      let g = byKey.get(key);
      if (!g) {
        g = {
          key, isExt, isFx: Boolean(m.isFx), company: m.company, badgeCls: m.badgeCls, badgeTxt: m.badgeTxt,
          party: m.party, items: [], netC: 0, inC: 0, outC: 0, inCount: 0, outCount: 0,
          orderGroup: Number(m.orderGroup || 9), repShiftCount: 0, repByDate: new Map(), names: new Map()
        };
        byKey.set(key, g);
        groups.push(g);
      }
      const c = cents(m.amount);
      g.items.push(m);
      g.netC += c;
      // An amount that rounds to zero still counts on its own side (In or Out).
      const onInSide = c > 0 || (c === 0 && m.isInflow !== false);
      if (onInSide) { g.inC += c; g.inCount += 1; } else { g.outC += -c; g.outCount += 1; }
      g.orderGroup = Math.min(g.orderGroup, Number(m.orderGroup || 9));
      const nm = String(m.party == null ? '' : m.party).trim();
      g.names.set(nm, (g.names.get(nm) || 0) + 1);
      if (m.isRepShifted && m.repDate) {
        // Keyed by both days: yesterday's after-hours entries carry their own transaction day.
        const tx = String(m.txDate || '').slice(0, 10);
        const rk = `${tx}|${m.repDate}`;
        const cur = g.repByDate.get(rk) || { date: m.repDate, txDate: tx, c: 0, count: 0 };
        cur.c += c;
        cur.count += 1;
        g.repByDate.set(rk, cur);
        g.repShiftCount += 1;
      }
    });
    groups.forEach(g => {
      g.net = g.netC / 100;
      g.inSum = g.inC / 100;
      g.outSum = g.outC / 100;
      g.mag = Math.abs(g.net);
      g.count = g.items.length;
      // One counterparty typed two ways (all lowercase and capitalised): show a capitalised spelling when there is one, else the one used most.
      let best = g.party, bestN = -1;
      g.names.forEach((n, nm) => {
        const score = n + (/^[^a-z]/.test(nm) ? 100000 : 0);
        if (score > bestN) { bestN = score; best = nm; }
      });
      g.party = best || g.party;
      if (g.isExt && g.count > 1) {
        g.badgeTxt = g.netC > 0 ? 'External In' : (g.netC < 0 ? 'External Out' : 'External');
        g.badgeCls = g.netC < 0 ? 'exp' : 'ext';
      }
      g.isInflow = g.count === 1 ? Boolean(g.items[0].isInflow) : g.netC >= 0;
      g.repDates = Array.from(g.repByDate.values())
        .map(r => ({ date: r.date, txDate: r.txDate, amount: r.c / 100, count: r.count }))
        .sort((a, b) => (a.date < b.date ? -1 : (a.date > b.date ? 1 : (a.txDate < b.txDate ? -1 : (a.txDate > b.txDate ? 1 : 0)))));
    });
    groups.sort((a, b) => (o.pinExternal ? ((a.isExt ? 0 : 1) - (b.isExt ? 0 : 1)) : 0) || (b.mag - a.mag) || (a.orderGroup - b.orderGroup));
    return groups;
  }

  // Reporting-day chips of a grouped cash row: each other day the group books to, with the amount booked there.
  function renderCashGroupRepBadges(ctx, g, txIso) {
    if (!g || !(g.repShiftCount > 0)) return '';
    const dates = g.repDates || [];
    if (dates.length > 2) return renderGroupRepBadge(ctx, g.repShiftCount, g.count, Array.from(new Set(dates.map(d => d.date))), txIso);
    return dates.map(d => {
      const txDisp = fmtDmy(d.txDate || txIso);
      const tip = `Reporting Date differs · ${d.count} of ${g.count} ${g.count === 1 ? 'entry' : 'entries'} (${fmtShortDay(d.date)}) · Tx Date ${txDisp}`;
      const amtTxt = g.isFx ? ctx.fmtUSD(Math.abs(d.amount), 0) : `${d.amount >= 0 ? '+' : '-'}${ctx.fmtUSD(Math.abs(d.amount), 0)}`;
      const repSummary = `${d.count} / ${g.count} (${fmtShortDay(d.date)}) · ${amtTxt}`;
      return `<button type="button" class="dops-rep-badge is-group is-cash-rep" data-rep-shift-btn="1" data-tx-date="${ctx.esc(txDisp)}" data-rep-summary="${ctx.esc(repSummary)}" data-cash-rep-date="${ctx.esc(d.date)}" aria-expanded="false" data-ui-tip="${ctx.esc(tip)}">${ctx.ic('rep_shift')}<span>${ctx.esc(fmtShortDay(d.date))}</span><b class="dops-rep-amt">${ctx.esc(amtTxt)}</b></button>`;
    }).join('');
  }

  function renderCashGroupRows(ctx, dm, groups, isSingleCo, opts) {
    const o = opts || {};
    const { esc, ic, fmtUSD, fmtNum, coBadge } = ctx;
    const expMap = ctx.STATE.dailyOpsExpanded || {};
    const qNorm = String(ctx.STATE.dailyOpsQuickSearch || '').trim().toLowerCase();
    const amtHtml = (amount, isFx, isInflow, nativeAmt) => {
      // A figure that rounds to zero takes its sign from the flow's direction.
      const sign = amount > 0 ? '+' : (amount < 0 ? '-' : (isInflow === false ? '-' : '+'));
      const txt = isFx ? fmtUSD(amount, 0) : `${sign}${nativeAmt || fmtUSD(Math.abs(amount), 0)}`;
      return `<strong style="color:${isFx ? 'var(--chart-navy)' : (isInflow ? 'var(--good)' : 'var(--ink)')}">${txt}</strong>`;
    };
    const lastExtIdx = o.pinExternal ? groups.reduce((acc, g, i) => (g.isExt ? i : acc), -1) : -1;
    const pinEnds = lastExtIdx >= 0 && lastExtIdx < groups.length - 1;
    // Lone rows keep the arrow's width when the table has rows that open, so every flow label starts on one line.
    const blankChev = groups.some(g => g.count > 1) ? '<span class="dops-exp-chev is-blank" aria-hidden="true"></span>' : '';
    return groups.map((g, gi) => {
      const pinCls = (o.pinExternal && g.isExt) ? ' dops-cash-pinned' : '';
      const endCls = (pinEnds && gi === lastExtIdx) ? ' dops-cash-pin-end' : '';
      if (g.count === 1) {
        const m = g.items[0];
        return `
                <tr class="rrow${pinCls}${endCls}" data-rkey="${esc(m.rkey)}" data-rid="${esc(String(m.rid || ''))}">
                  <td class="dops-trunc"><div class="dops-grp-head">${blankChev}<span class="dops-kind ${m.badgeCls}">${esc(m.badgeTxt)}</span>${!isSingleCo ? `${coBadge(m.company)}` : ''}<strong>${esc(m.party)}</strong>${renderRepBadge(ctx, m.txDate, m.repDate)}</div></td>
                  <td class="dops-trunc"><span style="color:var(--muted)">${esc(m.detail || '-')}</span></td>
                  <td class="r">${amtHtml(m.amount, m.isFx, m.isInflow, m.nativeAmt)}</td>
                </tr>`;
      }
      const expKey = `cash:${g.key}`;
      // A search that hits an entry's reference, not the counterparty, opens the group on that entry.
      const innerHit = Boolean(qNorm && !matchesQuickSearch(qNorm, [g.party, g.badgeTxt, g.company]));
      const isExp = Boolean(expMap[expKey] || innerHit);
      const bothWays = g.isExt && g.inCount > 0 && g.outCount > 0;
      const details = [];
      g.items.forEach(m => { const d = String(m.detail || '').trim(); if (d && d !== '-' && !details.includes(d)) details.push(d); });
      // Second line, only when there is something to say: the In and Out behind a netted external row,
      // and the other day(s) part of the row is reported on, with the amount booked there.
      const waysLine = bothWays ? `In +${fmtUSD(g.inSum, 0)} · Out -${fmtUSD(g.outSum, 0)}` : '';
      const oneDetail = details.length === 1 ? details[0] : '';
      const repLine = renderCashGroupRepBadges(ctx, g, dm.targetDate);
      const twoLine = Boolean(waysLine || repLine);
      const subEnd = isExp ? '' : endCls;
      return `
                <tr class="dops-group-row dops-cash-grp${twoLine ? ' has-sub' : ''}${isExp ? ' is-expanded' : ''}${pinCls}${subEnd}" data-dops-expand="${esc(expKey)}" data-cash-group="${esc(g.key)}" data-cash-count="${g.count}" tabindex="0" data-ui-tip="Click to ${isExp ? 'collapse' : 'expand'} ${fmtNum(g.count)} individual entries for ${esc(g.party)}">
                  <td class="dops-trunc"><div class="dops-grp-head"><span class="dops-exp-chev">${ic(isExp ? 'chevron_down' : 'chevron_right')}</span><span class="dops-kind ${g.badgeCls}">${esc(g.badgeTxt)}</span>${!isSingleCo ? `${coBadge(g.company)}` : ''}<strong>${esc(g.party)}</strong></div>${repLine ? `<div class="dops-cash-rep-line">${repLine}</div>` : ''}</td>
                  <td class="dops-trunc"><span class="dops-cash-count">${fmtNum(g.count)} entries</span>${oneDetail ? `<span class="dops-cash-sum" data-no-i18n="1"> · ${esc(oneDetail)}</span>` : ''}${waysLine ? ` <small class="dops-cell-sub dops-cash-ways">${esc(waysLine)}</small>` : ''}</td>
                  <td class="r">${amtHtml(g.net, g.isFx, g.isInflow)}</td>
                </tr>${isExp ? g.items.map((m, mi) => `
                <tr class="rrow dops-subrow dops-cash-sub${pinCls}${(mi === g.items.length - 1) ? endCls : ''}" data-rkey="${esc(m.rkey)}" data-rid="${esc(String(m.rid || ''))}">
                  <td class="dops-trunc"><div class="dops-sub-cell"><span class="dops-sub-indent"></span><span class="dops-kind ${m.badgeCls}">${esc(m.badgeTxt)}</span>${renderRepBadge(ctx, m.txDate, m.repDate)}</div></td>
                  <td class="dops-trunc"><span style="color:var(--muted)">${esc([m.detail || '', m.nativeAmt || ''].filter(Boolean).join(' · ') || '-')}</span></td>
                  <td class="r">${amtHtml(m.amount, m.isFx, m.isInflow)}</td>
                </tr>`).join('') : ''}`;
    }).join('');
  }

  function renderPanel4Treasury(ctx, dm, lens, isSingleCo) {
    const { esc, fmtUSD, fmtNum, coBadge } = ctx;
    const perms = resolveDopsPerms(ctx);
    if (!perms.canBooks) {
      return `<div class="dops-card-body no-pad dops-flex-col"><div class="dops-empty">Treasury and external cash flows require Cash Flow &amp; General Ledger permissions.</div></div>`;
    }
    const qFilter = String(ctx.STATE.dailyOpsQuickFilter || 'all');
    const qNorm = String(ctx.STATE.dailyOpsQuickSearch || '').trim().toLowerCase();
    const isFiltered = qFilter !== 'all' || Boolean(qNorm);
    const round2 = ctx.round2;
    // In, Out, Net and the closing till are on the Treasury & Cash card above the panels (one place, with the
    // 7-day comparison behind it); the panel is the list of movements. Only a Lebanese pound till balance, which
    // the card has no room for, keeps a line here.
    const cashTopBarHtml = ((dm.tillUsd !== null && dm.tillLbp) || (dm.shiftScope === 'off_hours' && dm.untimedHiddenCount > 0)) ? `
      <div class="dops-cash-bar-box dops-substrip"${dm.shiftScope === 'off_hours' && dm.untimedHiddenCount > 0 ? ' id="dopsUntimedNote"' : ''}>
        <div class="dops-cash-bar-top">
          ${dm.tillUsd !== null && dm.tillLbp ? `<span>Till${dm.tillIsDated ? ` (${esc(fmtShortDay(dm.targetDate))})` : ''}: <strong style="${Math.round(dm.tillUsd) < 0 ? 'color:var(--crit)' : ''}">${fmtUSD(dm.tillUsd, 0)}</strong> + <strong>${fmtCompactLbp(dm.tillLbp)}</strong></span>` : ''}
          ${dm.shiftScope === 'off_hours' && dm.untimedHiddenCount > 0 ? `<span class="dops-untimed-note">Note: <strong>${fmtNum(dm.untimedHiddenCount)}</strong> untimed bills &amp; treasury vouchers stay in Day Shift &amp; All Hours.</span>` : ''}
        </div>
      </div>
    ` : '';

    if (lens === 'external') {
      const extRows = dm.extItems.filter(ex => {
        if (qFilter === 'rep_shifted' && !hasRepShift(ex.row)) return false;
        if (qFilter === 'overtime' || qFilter === 'night' || qFilter === 'exceptions' || qFilter === 'turnaround') return false;
        return matchesQuickSearch(qNorm, [ex.counterparty, ex.notes, ex.kind, ex.company]);
      });
      // Same one-row-per-counterparty rule as the All lens: In and Out of one counterparty net into one row.
      const extGroups = groupCashMoves(extRows.map(ex => ({
        rkey: 'external_movements',
        rid: ex.id,
        company: ex.company,
        badgeCls: ex.isOut ? 'exp' : 'ext',
        badgeTxt: ex.isOut ? 'External Out' : 'External In',
        party: ex.counterparty,
        noParty: Boolean(ex.noParty),
        detail: ex.notes || ex.kind,
        txDate: txDateOf(ex.row) || dm.targetDate,
        repDate: repDateOf(ex.row),
        isRepShifted: hasRepShift(ex.row),
        amount: ex.isOut ? -ex.eqAmt : ex.eqAmt,
        isInflow: !ex.isOut,
        nativeAmt: ex.lbp && !ex.usd ? fmtCompactLbp(ex.lbp) : '',
        orderGroup: ex.isOut ? 4 : 3
      })), { splitByCompany: !isSingleCo });
      if (!extRows.length) {
        return `<div class="dops-card-body no-pad dops-flex-col">${cashTopBarHtml}<div class="dops-empty">No matching external treasury movements on ${esc(fmtShortDay(dm.targetDate))}.</div></div>`;
      }
      let fExtInEq = dm.extInEq, fExtInCnt = dm.extInCount, fExtOutEq = dm.extOutEq, fExtOutCnt = dm.extOutCount;
      if (isFiltered) {
        fExtInEq = 0; fExtInCnt = 0; fExtOutEq = 0; fExtOutCnt = 0;
        for (let i = 0; i < extRows.length; i++) {
          const ex = extRows[i];
          if (ex.isOut) { fExtOutEq = round2(fExtOutEq + ex.eqAmt); fExtOutCnt += 1; }
          else { fExtInEq = round2(fExtInEq + ex.eqAmt); fExtInCnt += 1; }
        }
      }
      return `
        <div class="dops-card-body no-pad dops-flex-col">
          ${cashTopBarHtml}
          <div class="dops-tbl-scroll">
            <table class="dops-table dops-fixed-3">
              <colgroup><col style="width:44%"><col style="width:34%"><col style="width:22%"></colgroup>
              <thead>
                <tr>
                  <th>Flow &amp; Counterparty</th>
                  <th>Notes / Purpose</th>
                  <th class="r">Amount</th>
                </tr>
              </thead>
              <tbody>
                ${renderCashGroupRows(ctx, dm, extGroups, isSingleCo)}
              </tbody>
              <tfoot>
                <tr>
                  <td colspan="2">In +${fmtUSD(fExtInEq, 0)} (${fExtInCnt}) · Out -${fmtUSD(fExtOutEq, 0)} (${fExtOutCnt})</td>
                  <td class="r">Net: ${fExtInEq - fExtOutEq >= 0 ? '+' : ''}${fmtUSD(fExtInEq - fExtOutEq, 0)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      `;
    }

    if (lens === 'fx_loans') {
      const convRows = (qFilter === 'rep_shifted' || qFilter === 'overtime' || qFilter === 'night' || qFilter === 'exceptions' || qFilter === 'turnaround')
        ? []
        : dm.convItems.filter(cv => matchesQuickSearch(qNorm, [cv.dirLabel, cv.notes, cv.company]));
      const lnRows = (qFilter === 'rep_shifted' || qFilter === 'overtime' || qFilter === 'night' || qFilter === 'exceptions' || qFilter === 'turnaround')
        ? []
        : dm.loanEvents.filter(ln => matchesQuickSearch(qNorm, [ln.party, ln.badge, ln.notes, ln.company]));
      if (!convRows.length && !lnRows.length && (!dm.dayFxRates.length || qFilter !== 'all')) {
        return `<div class="dops-card-body no-pad dops-flex-col">${cashTopBarHtml}<div class="dops-empty">No matching FX currency conversions or loan movements on ${esc(fmtShortDay(dm.targetDate))} · Active FX ${fmtNum(dm.fxRate, 0)} LBP/$.</div></div>`;
      }
      const fConvUsd = isFiltered ? round2(convRows.reduce((s, cv) => s + Number(cv.usdMag || 0), 0)) : dm.totConvUsd;
      const fConvCnt = isFiltered ? convRows.length : dm.convItems.length;
      const fLoansNet = isFiltered ? round2(lnRows.reduce((s, ln) => s + (ln.isInflow ? Number(ln.eqAmt || 0) : -Number(ln.eqAmt || 0)), 0)) : round2(dm.loanInEq - dm.loanOutEq);
      return `
        <div class="dops-card-body no-pad dops-flex-col">
          ${cashTopBarHtml}
          <div class="dops-tbl-scroll">
            <table class="dops-table dops-fixed-3">
              <colgroup><col style="width:44%"><col style="width:32%"><col style="width:24%"></colgroup>
              <thead>
                <tr>
                  <th>Type &amp; Counterparty</th>
                  <th>Rate / Currency</th>
                  <th class="r">USD Eq.</th>
                </tr>
              </thead>
              <tbody>
                ${convRows.map(cv => `
                  <tr class="rrow" data-rkey="conversions" data-rid="${esc(String(cv.id || ''))}">
                    <td class="dops-trunc"><span class="dops-kind fx">FX</span> <strong>${esc(cv.dirLabel)}</strong>${cv.notes ? ` <small class="dops-cell-sub">${esc(cv.notes)}</small>` : ''}</td>
                    <td>${fmtCompactLbp(cv.lbpMag)} @ <strong>${fmtNum(cv.rate, 0)}</strong></td>
                    <td class="r"><strong>${fmtUSD(cv.usdMag, 0)}</strong></td>
                  </tr>
                `).join('')}
                ${lnRows.map(ln => `
                  <tr class="rrow" data-rkey="${esc(ln.rkey)}" data-rid="${esc(String(ln.id || ''))}">
                    <td class="dops-trunc"><span class="dops-kind loan">${esc(ln.badge)}</span> <strong>${esc(ln.party)}</strong>${ln.notes ? ` <small class="dops-cell-sub">${esc(ln.notes)}</small>` : ''}</td>
                    <td>${ln.lbp ? fmtCompactLbp(ln.lbp) : 'USD Principal'}</td>
                    <td class="r"><strong style="color:${ln.isInflow ? 'var(--good)' : 'var(--ink)'}">${ln.isInflow ? '+' : '-'}${fmtUSD(ln.eqAmt, 0)}</strong></td>
                  </tr>
                `).join('')}
              </tbody>
              <tfoot>
                <tr>
                  <td colspan="2">FX Converted: ${fmtUSD(fConvUsd, 0)} (${fConvCnt})</td>
                  <td class="r">Loans: ${fLoansNet >= 0 ? '+' : ''}${fmtUSD(fLoansNet, 0)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      `;
    }

    if (lens === 'ar_ap') {
      const rcptRows = dm.dayRcpts.filter(r => {
        if (ctx.receiptKind(r) === 'Excluded') return false;
        if (qFilter === 'rep_shifted' && !hasRepShift(r)) return false;
        if (qFilter === 'overtime' || qFilter === 'night' || qFilter === 'exceptions' || qFilter === 'turnaround') return false;
        return matchesQuickSearch(qNorm, [r.customer, r.method, r.reference, r.notes, r.company]);
      });
      const setRows = dm.daySets.filter(s => {
        if (ctx.settlementKind(s) === 'Excluded') return false;
        if (qFilter === 'rep_shifted' && !hasRepShift(s)) return false;
        if (qFilter === 'overtime' || qFilter === 'night' || qFilter === 'exceptions' || qFilter === 'turnaround') return false;
        return matchesQuickSearch(qNorm, [s.supplier, s.method, s.reference, s.notes, s.company]);
      });
      if (!rcptRows.length && !setRows.length) {
        return `<div class="dops-card-body no-pad dops-flex-col">${cashTopBarHtml}<div class="dops-empty">No matching customer receipts or supplier settlements on ${esc(fmtShortDay(dm.targetDate))}.</div></div>`;
      }
      // One row per customer and one per supplier (receipts first, then payments, each by size).
      const arapMove = (row, isRcpt) => {
        const amt = ctx.round2(Number(row.amount || 0) + Number(row.discount || 0));
        return {
          rkey: isRcpt ? 'receipts' : 'settlements',
          rid: row.id,
          company: row.company || 'WTC',
          badgeCls: isRcpt ? 'cash' : 'pay',
          badgeTxt: isRcpt ? 'Customer Receipt' : 'Supplier Payment',
          party: (isRcpt ? row.customer : row.supplier) || '-',
          noParty: !String((isRcpt ? row.customer : row.supplier) || '').trim(),
          detail: `${row.method || 'Cash'}${row.reference ? ` · #${row.reference}` : ''}`,
          txDate: txDateOf(row) || dm.targetDate,
          repDate: repDateOf(row),
          isRepShifted: hasRepShift(row),
          amount: isRcpt ? amt : -amt,
          isInflow: isRcpt,
          orderGroup: isRcpt ? 1 : 5
        };
      };
      const arapGroups = groupCashMoves(rcptRows.map(r => arapMove(r, true)), { splitByCompany: !isSingleCo })
        .concat(groupCashMoves(setRows.map(s => arapMove(s, false)), { splitByCompany: !isSingleCo }));
      const fArUsd = isFiltered ? round2(rcptRows.reduce((s, r) => s + Number(r.amount || 0) + Number(r.discount || 0), 0)) : dm.arCollected;
      const fArCnt = isFiltered ? rcptRows.length : dm.arRcptCount;
      const fApUsd = isFiltered ? round2(setRows.reduce((s, sp) => s + Number(sp.amount || 0) + Number(sp.discount || 0), 0)) : dm.apPaid;
      return `
        <div class="dops-card-body no-pad dops-flex-col">
          ${cashTopBarHtml}
          <div class="dops-tbl-scroll">
            <table class="dops-table dops-fixed-3">
              <colgroup><col style="width:46%"><col style="width:30%"><col style="width:24%"></colgroup>
              <thead>
                <tr>
                  <th>Flow &amp; Counterparty</th>
                  <th>Method &amp; Ref</th>
                  <th class="r">Amount</th>
                </tr>
              </thead>
              <tbody>
                ${renderCashGroupRows(ctx, dm, arapGroups, isSingleCo)}
              </tbody>
              <tfoot>
                <tr>
                  <td colspan="2">Receipts +${fmtUSD(fArUsd, 0)} (${fArCnt})</td>
                  <td class="r">Payments -${fmtUSD(fApUsd, 0)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      `;
    }

    // Default ('bridge'): Cash Inflow/Outflow Balance Bar + Complete Named Cash, External, AR/AP & Loans Table
    const moves = (dm.cashMoveRows || []).filter(m => {
      if (qFilter === 'rep_shifted' && !m.isRepShifted) return false;
      if (qFilter === 'overtime' || qFilter === 'night' || qFilter === 'exceptions' || qFilter === 'turnaround') return false;
      return matchesQuickSearch(qNorm, [m.party, m.badgeTxt, m.detail, m.company]);
    });
    let fRcpts = dm.arCollected, fCashSales = dm.salesSum.cashNet;
    let fExtLoans = dm.extInEq + dm.loanInEq - dm.extOutEq - dm.loanOutEq, fNetCash = dm.netCashFlow;
    if (isFiltered) {
      fRcpts = 0; fCashSales = 0; fExtLoans = 0; fNetCash = 0;
      for (let i = 0; i < moves.length; i++) {
        const m = moves[i];
        const a = Number(m.amount || 0);
        if (m.rkey === 'receipts') fRcpts += a;
        else if (m.rkey === 'sales_tickets') fCashSales += a;
        else if (m.rkey === 'external_movements' || m.rkey === 'loans' || m.rkey === 'loan_settlements') fExtLoans += a;
        if (!m.isFx) fNetCash += a;
      }
      fRcpts = round2(fRcpts);
      fCashSales = round2(fCashSales);
      fExtLoans = round2(fExtLoans);
      fNetCash = round2(fNetCash);
    }
    return `
      <div class="dops-card-body no-pad dops-flex-col">
        ${cashTopBarHtml}
        <div class="dops-tbl-scroll">
          <table class="dops-table dops-fixed-3">
            <colgroup><col style="width:44%"><col style="width:34%"><col style="width:22%"></colgroup>
            <thead>
              <tr>
                <th>Flow &amp; Counterparty</th>
                <th>Reference / Purpose</th>
                <th class="r">Cash Impact</th>
              </tr>
            </thead>
            <tbody>
              ${renderCashGroupRows(ctx, dm, groupCashMoves(moves, { splitByCompany: !isSingleCo, pinExternal: true }), isSingleCo, { pinExternal: true }) || `<tr><td colspan="3" class="dops-empty">No matching cash, receipts, payables, external, or loan movements on ${esc(fmtShortDay(dm.targetDate))}.</td></tr>`}
            </tbody>
            <tfoot>
              <tr>
                <td>Receipts +${fmtUSD(fRcpts, 0)} · Cash Sales +${fmtUSD(fCashSales, 0)}</td>
                <td>External &amp; Loans ${fExtLoans >= 0 ? '+' : ''}${fmtUSD(fExtLoans, 0)} · Rate ${fmtNum(dm.fxRate, 0)}</td>
                <td class="r">${fNetCash > 0 ? '+' : ''}${fmtUSD(fNetCash, 0)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    `;
  }

  function renderPanel5FleetFuel(ctx, dm, lens, isSingleCo, perms) {
    perms = perms || resolveDopsPerms(ctx);
    const { esc, ic, fmtUSD, fmtNum, coBadge, relLink } = ctx;
    const qFilter = String(ctx.STATE.dailyOpsQuickFilter || 'all');
    const qNorm = String(ctx.STATE.dailyOpsQuickSearch || '').trim().toLowerCase();
    const isFiltered = qFilter !== 'all' || Boolean(qNorm);
    const round2 = ctx.round2;
    const expMap = ctx.STATE.dailyOpsExpanded || {};
    const maintCount = dm.dayOilLogs.length + dm.dayRepairs.length + dm.dayDefects.length + dm.dayPartMoves.length;

    const taDigest = dm.turnaroundDigest || { visits: [], flaggedVisits: [], flaggedCount: 0, maxSiteWaitMin: 45, avgWaitMin: 0 };
    const taFlaggedVisits = Array.isArray(taDigest.flaggedVisits) ? taDigest.flaggedVisits : [];
    const hasFlaggedTaEquip = eqName => {
      const raw = String(eqName || '').trim();
      const re = raw.toLowerCase();
      if (!re) return false;
      const matchFn = (typeof window !== 'undefined' && window.MFG_TELEMATICS && typeof window.MFG_TELEMATICS.unitMatchesRecordEquip === 'function')
        ? window.MFG_TELEMATICS.unitMatchesRecordEquip
        : null;
      return taFlaggedVisits.some(v => {
        if (matchFn) return matchFn({ equipment: v.equipment, plate_no: v.plate_no, aliases: v.aliases }, raw);
        const ve = String(v.equipment || '').trim().toLowerCase();
        const vp = String(v.plate_no || '').trim().toLowerCase();
        return (ve && ve === re) || (vp && vp === re);
      });
    };
    const taBadgeHtml = taDigest.visits && taDigest.visits.length
      ? `<span class="dops-dwell-badge${taDigest.flaggedCount > 0 ? ' is-warn' : ''}" data-no-i18n="1" data-ui-tip="GPS Gate Turnaround: ${fmtNum(taDigest.visits.length)} visits · ${fmtNum(taDigest.avgWaitMin, 0)}m avg">${taDigest.flaggedCount > 0 ? `${fmtNum(taDigest.flaggedCount)} Wait > ${fmtNum(taDigest.maxSiteWaitMin, 0)}m` : `${fmtNum(taDigest.avgWaitMin, 0)}m Wait`}</span>`
      : '';

    const topStripHtml = `
      <div class="dops-stat-strip-3 dops-substrip">
        <div class="dops-stat-box" data-dops-lens="fuel:fuel_maint">
          <small>${esc(dm.closingTankLbl)} Closing</small>
          <b>${dm.closingTankL != null ? `${fmtNum(dm.closingTankL, 0)} L` : 'N/A'} <span class="dops-stat-muted">· ${fmtNum(dm.dieselIssuedL, 0)} L issued</span></b>
        </div>
        <div class="dops-stat-box" data-dops-lens="fuel:units">
          <small>Active Fleet (${fmtNum(dm.activeTrucksCount)} Units) ${taBadgeHtml}</small>
          <b>Own ${fmtNum(dm.companyFleetTrips)} <span class="dops-stat-muted">· Haulers ${fmtNum(dm.haulerTrips)} trips</span></b>
        </div>
        <div class="dops-stat-box${dm.openCritDefects.length > 0 ? ' tone-crit' : (dm.dayMalfs.length > 0 ? ' tone-brass' : '')}" data-dops-lens="fuel:maint_only">
          <small>Maintenance, Oil &amp; Variance</small>
          <b>${dm.dayMalfs.length > 0 ? `${fmtNum(dm.malfNetL, 0)} L Variance` : `${fmtNum(maintCount)} Maintenance`} <span class="dops-stat-muted">· Oil ${fmtNum(dm.lubeL, 0)} L · Grease ${fmtNum(dm.greaseKg, 0)} kg</span></b>
        </div>
      </div>
    `;

    const malfFiltered = (qFilter === 'turnaround' || qFilter === 'ghost_night' || qFilter === 'zero_staff_night' ? [] : dm.dayMalfs).filter(mf => {
      if (qFilter === 'rep_shifted' && !hasRepShift(mf)) return false;
      if (qFilter === 'overtime' || qFilter === 'night') return false;
      return matchesQuickSearch(qNorm, [mf.item, mf.notes, mf.discrepancy_type, mf.company]);
    });
    const repFiltered = (qFilter === 'turnaround' || qFilter === 'ghost_night' || qFilter === 'zero_staff_night' ? [] : dm.dayRepairs).filter(rp => {
      if (qFilter === 'rep_shifted' && !hasRepShift(rp)) return false;
      if (qFilter === 'overtime' || qFilter === 'night' || qFilter === 'exceptions') return false;
      return matchesQuickSearch(qNorm, [rp.equipment, rp.notes, rp.repair_source, rp.company]);
    });
    const taVisFiltered = qFilter === 'turnaround'
      ? taFlaggedVisits.filter(v => matchesQuickSearch(qNorm, [v.equipment, v.siteName, v.company, v.pairedParty]))
      : [];
    const sumFuelRows = list => {
      let boughtL = 0, issuedL = 0;
      for (let i = 0; i < list.length; i++) {
        const fl = list[i];
        const itemStr = String(fl.item || fl.fuel_type || 'Diesel');
        const q = Number(fl.litres || 0);
        if (ctx.isDieselTankRefillIntake && ctx.isDieselTankRefillIntake(fl)) boughtL += q;
        else if (!/grease/i.test(itemStr) && /diesel|mazout/i.test(itemStr)) issuedL += q;
      }
      return { boughtL: round2(boughtL), issuedL: round2(issuedL) };
    };
    const onSitePanelLbl = (typeof window !== 'undefined' && window.MFG_I18N && typeof window.MFG_I18N.t === 'function' && ctx.STATE && ctx.STATE.lang && ctx.STATE.lang !== 'en')
      ? window.MFG_I18N.t('On site now')
      : 'On site now';
    const renderPanel5TurnaroundRows = () => taVisFiltered.map(v => `
      <tr${v.pairedTicketKey && v.pairedTicketKey.includes(':') ? ` class="rrow" data-rkey="${esc(v.pairedTicketKey.split(':')[0])}" data-rid="${esc(v.pairedTicketKey.split(':')[1])}"` : ''}>
        <td class="dops-trunc"><span class="dops-kind warn">Site Wait</span> <strong>${v.equipment ? esc(v.equipment) : '<span>GPS Gate Visit</span>'}</strong></td>
        <td class="dops-trunc">${esc(v.siteName)} · ${esc(v.arrivalHHMM)}${v.departureHHMM ? ` to ${esc(v.departureHHMM)}` : ` (${esc(onSitePanelLbl)})`}</td>
        <td class="r"><span class="dops-dwell-badge is-warn" data-no-i18n="1">${fmtNum(v.durationMin, 0)}m${v.on_site_now ? ' live' : ''}</span></td>
      </tr>
    `).join('');

    if (lens === 'maint' || lens === 'maint_only') {
      const oilFiltered = (qFilter === 'rep_shifted' || qFilter === 'overtime' || qFilter === 'night' || qFilter === 'ghost_night' || qFilter === 'zero_staff_night' || qFilter === 'exceptions' || qFilter === 'turnaround')
        ? []
        : dm.dayOilLogs.filter(ol => matchesQuickSearch(qNorm, [ol.equipment, ol.oil_type, ol.service_action]));
      const defAll = dm.dayDefects.concat(dm.openCritDefects.filter(d => !dm.dayDefects.includes(d)));
      const defFiltered = defAll.filter(df => {
        if (qFilter === 'rep_shifted' && !hasRepShift(df)) return false;
        if (qFilter === 'overtime' || qFilter === 'night' || qFilter === 'ghost_night' || qFilter === 'zero_staff_night' || qFilter === 'turnaround') return false;
        return matchesQuickSearch(qNorm, [df.equipment, df.severity, df.part_name, df.description, df.notes]);
      });
      const hasMaint = malfFiltered.length || oilFiltered.length || repFiltered.length || defFiltered.length || taVisFiltered.length;
      const fOilCnt = isFiltered ? oilFiltered.length : dm.dayOilLogs.length;
      const fRepCnt = isFiltered ? repFiltered.length : dm.dayRepairs.length;
      const fDefCnt = isFiltered ? defFiltered.length : dm.dayDefects.length;
      const fMalfL = isFiltered ? round2(malfFiltered.reduce((s, m) => s + Number(m.litres || 0), 0)) : dm.malfNetL;
      return `
        <div class="dops-card-body no-pad dops-flex-col">
          ${topStripHtml}
          <div class="dops-tbl-scroll">
            <table class="dops-table dops-fixed-3">
              <colgroup><col style="width:42%"><col style="width:36%"><col style="width:22%"></colgroup>
              <thead>
                <tr>
                  <th>Type &amp; Asset</th>
                  <th>Maintenance / Variance Detail</th>
                  <th class="r">Impact</th>
                </tr>
              </thead>
              <tbody>
                ${renderPanel5TurnaroundRows()}
                ${malfFiltered.map(mf => {
                  const mfItem = capField('item', String(mf.item || 'Diesel').trim() || 'Diesel', 'fuel_malfunctions');
                  const mfUom = String(mf.uom || (/grease/i.test(mfItem) ? 'kg' : 'L')).trim() || 'L';
                  const mfQty = Number(mf.litres != null ? mf.litres : (mf.qty || 0));
                  return `
                    <tr class="rrow" data-rkey="fuel_malfunctions" data-rid="${esc(String(mf.id || ''))}">
                      <td class="dops-trunc"><div class="dops-grp-head"><span class="dops-kind crit">Variance</span><strong>${esc(mfItem)}</strong>${renderRepBadge(ctx, txDateOf(mf), repDateOf(mf))}</div></td>
                      <td class="dops-trunc">${esc(safeNotes(ctx, mf.notes) || mf.discrepancy_type || '-')}</td>
                      <td class="r"><strong>${fmtNum(mfQty, 0)} ${esc(mfUom)}</strong></td>
                    </tr>
                  `;
                }).join('')}
                ${repFiltered.map(rp => `
                  <tr class="rrow" data-rkey="equipment_repairs" data-rid="${esc(String(rp.id || ''))}">
                    <td class="dops-trunc"><div class="dops-grp-head"><span class="dops-kind maint">Repair</span><strong>${esc(capField('equipment', rp.equipment || '-', 'equipment_repairs'))}</strong>${renderRepBadge(ctx, txDateOf(rp), repDateOf(rp))}</div></td>
                    <td class="dops-trunc">${esc(safeNotes(ctx, rp.notes) || rp.repair_source || '-')}</td>
                    <td class="r">${(perms && perms.canExp) ? `<strong>${fmtUSD(rp.total_cost || rp.cost || 0, 0)}</strong>` : '<span class="muted">Restricted</span>'}</td>
                  </tr>
                `).join('')}
                ${oilFiltered.map(ol => `
                  <tr class="rrow" data-rkey="equipment_oil_logs" data-rid="${esc(String(ol.id || ''))}">
                    <td class="dops-trunc"><span class="dops-kind maint">Oil</span> <strong>${esc(capField('equipment', ol.equipment || '-', 'equipment_oil_logs'))}</strong></td>
                    <td class="dops-trunc">${esc([capField('oil_type', ol.oil_type, 'equipment_oil_logs'), ol.service_action].filter(Boolean).join(' · '))}</td>
                    <td class="r"><strong>${fmtNum(ol.qty || 0, 0)} L</strong></td>
                  </tr>
                `).join('')}
                ${defFiltered.map(df => `
                  <tr class="rrow" data-rkey="equipment_defects" data-rid="${esc(String(df.id || ''))}">
                    <td class="dops-trunc"><span class="dops-kind crit">Defect</span> <strong>${esc(capField('equipment', df.equipment || '-', 'equipment_defects'))}</strong></td>
                    <td class="dops-trunc">${esc([df.severity, capField('part_name', df.part_name, 'equipment_defects'), safeNotes(ctx, df.description || df.notes)].filter(Boolean).join(' · '))}</td>
                    <td class="r">${esc(df.status || 'Open')}</td>
                  </tr>
                `).join('')}
                ${!hasMaint ? `<tr><td colspan="3" class="dops-empty">0 matching tank variances, breakdowns, oil logs, or defects on ${esc(fmtShortDay(dm.targetDate))}.</td></tr>` : ''}
              </tbody>
              <tfoot>
                <tr>
                  <td colspan="2">Oil ${fmtNum(fOilCnt)} · Repairs ${fmtNum(fRepCnt)} · Defects ${fmtNum(fDefCnt)}</td>
                  <td class="r">Variance: ${fmtNum(fMalfL, 0)} L</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      `;
    }

    if (lens === 'units') {
      const allUnits = dm.fuelUnitRows || [];
      let unitRows = allUnits;
      if (isFiltered) {
        if (qFilter === 'overtime' || qFilter === 'night' || qFilter === 'ghost_night' || qFilter === 'zero_staff_night' || qFilter === 'exceptions') {
          unitRows = [];
        } else {
          const projected = [];
          for (let i = 0; i < allUnits.length; i++) {
            const fu = allUnits[i];
            if (qFilter === 'turnaround' && !hasFlaggedTaEquip(fu.equipment)) continue;
            const uHeaderHit = !qNorm || matchesQuickSearch(qNorm, [fu.equipment, fu.category, fu.company]);
            const matchFills = (fu.fills || []).filter(fl => {
              if (qFilter === 'rep_shifted' && !hasRepShift(fl)) return false;
              if (qNorm && !uHeaderHit && !matchesQuickSearch(qNorm, [fl.driver, fl.ticket_no, fl.item, fl.notes])) return false;
              return true;
            });
            if (!matchFills.length) continue;
            let fillsCount = 0, litres = 0, maxOdo = 0, odoDelta = 0, repShiftCount = 0;
            const drivers = [], repShiftDates = [];
            for (let k = 0; k < matchFills.length; k++) {
              const fl = matchFills[k];
              fillsCount += 1;
              litres = round2(litres + Number(fl.litres || 0));
              if (fl.driver && !drivers.includes(fl.driver)) drivers.push(fl.driver);
              const prevOdo = Number(fl.prev_odometer || 0);
              const curOdo = Number(fl.odometer || 0);
              if (curOdo > maxOdo) maxOdo = curOdo;
              if (curOdo > prevOdo && prevOdo > 0) odoDelta += (curOdo - prevOdo);
              if (hasRepShift(fl)) {
                const rpD = repDateOf(fl);
                repShiftCount += 1;
                if (rpD && !repShiftDates.includes(rpD)) repShiftDates.push(rpD);
              }
            }
            projected.push(Object.assign({}, fu, {
              fillsCount, litres, drivers, maxOdo, odoDelta, repShiftCount, repShiftDates, fills: matchFills
            }));
          }
          unitRows = projected.sort((a, b) => b.litres - a.litres);
        }
      }
      const maxL = unitRows.length ? Math.max(1, ...unitRows.map(u => Math.abs(u.litres))) : 1;
      const allMatchFills = isFiltered ? unitRows.reduce((acc, fu) => acc.concat(fu.fills || []), []) : [];
      const fFuel = isFiltered ? sumFuelRows(allMatchFills) : { boughtL: dm.dieselBoughtL, issuedL: dm.dieselIssuedL };
      const fUnitsCnt = unitRows.length;
      const fFillsCnt = isFiltered ? allMatchFills.length : dm.fuelFillsCount;
      return `
        <div class="dops-card-body no-pad dops-flex-col">
          ${topStripHtml}
          <div class="dops-tbl-scroll">
            <table class="dops-table dops-fixed-3">
              <colgroup><col style="width:41%"><col style="width:36%"><col style="width:23%"></colgroup>
              <thead>
                <tr>
                  <th>Equipment / Unit</th>
                  <th>Drivers, Fills &amp; Odometer</th>
                  <th class="r">Issued</th>
                </tr>
              </thead>
              <tbody>
                ${renderPanel5TurnaroundRows()}
                ${malfFiltered.map(mf => {
                  const mfItem = capField('item', String(mf.item || 'Diesel').trim() || 'Diesel', 'fuel_malfunctions');
                  const mfUom = String(mf.uom || (/grease/i.test(mfItem) ? 'kg' : 'L')).trim() || 'L';
                  const mfQty = Number(mf.litres != null ? mf.litres : (mf.qty || 0));
                  return `
                    <tr class="rrow" data-rkey="fuel_malfunctions" data-rid="${esc(String(mf.id || ''))}">
                      <td class="dops-trunc"><div class="dops-grp-head"><span class="dops-kind crit">Tank Variance</span><strong>${esc(mfItem)}</strong>${renderRepBadge(ctx, txDateOf(mf), repDateOf(mf))}</div></td>
                      <td class="dops-trunc">${esc(safeNotes(ctx, mf.notes) || mf.discrepancy_type || '-')}</td>
                      <td class="r"><strong style="color:${mfQty < 0 ? 'var(--good)' : 'var(--crit)'}">${fmtNum(mfQty, 0)} ${esc(mfUom)}</strong></td>
                    </tr>
                  `;
                }).join('')}
                ${unitRows.map(fu => {
                  const pct = Math.min(100, Math.max(4, Math.round((Math.abs(fu.litres) / maxL) * 100)));
                  const expKey = `fuel:${fu.key}`;
                  const innerHit = Boolean(isFiltered && qNorm && !matchesQuickSearch(qNorm, [fu.equipment, fu.category, fu.company]));
                  const isExp = Boolean(expMap[expKey] || innerHit);
                  const repBadge = renderGroupRepBadge(ctx, fu.repShiftCount, fu.fillsCount, fu.repShiftDates, dm.targetDate);
                  const odoTag = fu.odoDelta > 0 ? ` <span class="dops-odo-tag">+${fmtNum(fu.odoDelta, 0)} km</span>` : (fu.maxOdo > 0 ? ` <span class="dops-odo-tag">${fmtNum(fu.maxOdo, 0)}</span>` : '');
                  const subFills = isExp ? (fu.fills || []) : [];
                  return `
                    <tr class="dops-group-row${isExp ? ' is-expanded' : ''}" data-dops-expand="${esc(expKey)}" tabindex="0" data-ui-tip="Click to ${isExp ? 'collapse' : 'expand'} ${fmtNum(fu.fillsCount)} fuel ${fu.fillsCount === 1 ? 'entry' : 'entries'} for ${esc(capField('equipment', fu.equipment, 'fuel_intakes'))}">
                      <td class="dops-trunc">
                        <div class="dops-grp-head">
                          <span class="dops-exp-chev">${ic(isExp ? 'chevron_down' : 'chevron_right')}</span>
                          ${!isSingleCo ? `${coBadge(fu.company)} ` : ''}${fu.equipment !== 'Plant Tank' ? relLink('equipment', fu.equipment, fu.equipment, true) : `<strong>Plant Tank</strong>`}
                          ${repBadge}
                        </div>
                        ${fu.category ? `<small class="dops-cell-sub dops-sub-pad">${esc(capField('category', fu.category, 'fuel_intakes'))}</small>` : ''}
                      </td>
                      <td class="dops-trunc">
                        ${fu.drivers.length ? `<strong>${esc(fu.drivers.slice(0, 2).map(d => capField('driver', d, 'fuel_intakes')).join(', '))}</strong>` : `<span style="color:var(--muted)">Plant Issue</span>`}${odoTag}
                        <small class="dops-cell-sub"><b>${fmtNum(fu.fillsCount)}</b> ${fu.fillsCount === 1 ? 'fill' : 'fills'}</small>
                      </td>
                      <td class="r">
                        <div class="dops-bar-inline" style="justify-content:flex-end">
                          <div class="dops-bar-track"><div class="dops-bar-fill teal" style="width:${pct}%"></div></div>
                          <strong style="color:${fu.isRefill ? 'var(--good)' : 'var(--ink)'}">${fu.isRefill ? '+' : ''}${fmtNum(fu.litres, 0)} ${fu.uom}</strong>
                        </div>
                      </td>
                    </tr>
                    ${subFills.map(fl => {
                      const prevOdo = Number(fl.prev_odometer || 0);
                      const curOdo = Number(fl.odometer || 0);
                      const dlt = (curOdo > prevOdo && prevOdo > 0) ? (curOdo - prevOdo) : 0;
                      const uom = /grease/i.test(String(fl.item || '')) ? 'kg' : 'L';
                      const isRef = ctx.isDieselTankRefillIntake && ctx.isDieselTankRefillIntake(fl);
                      return `
                        <tr class="rrow dops-subrow" data-rkey="fuel_intakes" data-rid="${esc(String(fl.id || ''))}">
                          <td class="dops-trunc">
                            <div class="dops-sub-cell">
                              <span class="dops-sub-indent"></span>
                              <strong class="mono">${fl.ticket_no ? `#${esc(String(fl.ticket_no))}` : esc(capField('item', fl.item || fl.fuel_type || 'Diesel', 'fuel_intakes'))}</strong>
                              ${fl.time ? `<small class="dops-time-tag">${esc(String(fl.time).slice(0, 5))}</small>` : ''}
                              <button type="button" class="tkt-print-mini dops-print-mini" data-print-ticket="fuel" data-print-id="${esc(String(fl.id || ''))}" data-ui-tip="Print Fuel Slip">${ic('printer')}</button>
                              ${renderRepBadge(ctx, txDateOf(fl), repDateOf(fl))}
                            </div>
                          </td>
                          <td class="dops-trunc">${esc(fl.driver ? capField('driver', fl.driver, 'fuel_intakes') : capField('item', fl.item || fl.fuel_type || 'Diesel', 'fuel_intakes'))}${dlt > 0 ? ` · +${fmtNum(dlt, 0)}km` : (curOdo > 0 ? ` · ${fmtNum(curOdo, 0)}` : '')}</td>
                          <td class="r"><strong>${isRef ? '+' : ''}${fmtNum(fl.litres || 0, 0)} ${uom}</strong></td>
                        </tr>
                      `;
                    }).join('')}
                  `;
                }).join('')}
                ${!unitRows.length && !malfFiltered.length && !taVisFiltered.length ? `<tr><td colspan="3" class="dops-empty">No matching equipment diesel or lube issues on ${esc(fmtShortDay(dm.targetDate))}.</td></tr>` : ''}
              </tbody>
              <tfoot>
                <tr>
                  <td>${fmtNum(fUnitsCnt)} Units · ${fmtNum(fFillsCnt)} Fills</td>
                  <td>Issued ${fmtNum(fFuel.issuedL, 0)} L · Bought ${fmtNum(fFuel.boughtL, 0)} L</td>
                  <td class="r">${dm.closingTankL != null ? `Tank ${fmtNum(dm.closingTankL, 0)} L` : ''}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      `;
    }

    // Individual Fills ('fuel_maint'): 3-Stat Tank/Fleet Strip + All Equipment Fuel Intakes, Odometer Deltas & Maintenance Table
    const fuels = (dm.fuelSortedRows || []).filter(fl => {
      if (qFilter === 'rep_shifted' && !hasRepShift(fl)) return false;
      if (qFilter === 'overtime' || qFilter === 'night' || qFilter === 'ghost_night' || qFilter === 'zero_staff_night' || qFilter === 'exceptions') return false;
      if (qFilter === 'turnaround' && !hasFlaggedTaEquip(fl.equipment)) return false;
      return matchesQuickSearch(qNorm, [fl.equipment, fl.driver, fl.item, fl.ticket_no, fl.equipment_category, fl.notes, fl.company]);
    });
    const fFuelMain = isFiltered ? sumFuelRows(fuels) : { boughtL: dm.dieselBoughtL, issuedL: dm.dieselIssuedL };
    const fMainCnt = isFiltered ? fuels.length : dm.fuelFillsCount;
    return `
      <div class="dops-card-body no-pad dops-flex-col">
        ${topStripHtml}
        <div class="dops-tbl-scroll">
          <table class="dops-table dops-fixed-3">
            <colgroup><col style="width:41%"><col style="width:36%"><col style="width:23%"></colgroup>
            <thead>
              <tr>
                <th>Equipment / Unit</th>
                <th>Driver, Category &amp; Odometer</th>
                <th class="r">Issued</th>
              </tr>
            </thead>
            <tbody>
              ${renderPanel5TurnaroundRows()}
              ${malfFiltered.map(mf => {
                const mfItem = capField('item', String(mf.item || 'Diesel').trim() || 'Diesel', 'fuel_malfunctions');
                const mfUom = String(mf.uom || (/grease/i.test(mfItem) ? 'kg' : 'L')).trim() || 'L';
                const mfQty = Number(mf.litres != null ? mf.litres : (mf.qty || 0));
                return `
                  <tr class="rrow" data-rkey="fuel_malfunctions" data-rid="${esc(String(mf.id || ''))}">
                    <td class="dops-trunc"><div class="dops-grp-head"><span class="dops-kind crit">Tank Variance</span><strong>${esc(mfItem)}</strong>${renderRepBadge(ctx, txDateOf(mf), repDateOf(mf))}</div></td>
                    <td class="dops-trunc">${esc(safeNotes(ctx, mf.notes) || mf.discrepancy_type || '-')}</td>
                    <td class="r"><strong style="color:${mfQty < 0 ? 'var(--good)' : 'var(--crit)'}">${fmtNum(mfQty, 0)} ${esc(mfUom)}</strong></td>
                  </tr>
                `;
              }).join('')}
              ${repFiltered.map(rp => `
                <tr class="rrow" data-rkey="equipment_repairs" data-rid="${esc(String(rp.id || ''))}">
                  <td class="dops-trunc"><div class="dops-grp-head"><span class="dops-kind maint">Repair</span><strong>${esc(capField('equipment', rp.equipment || '-', 'equipment_repairs'))}</strong>${renderRepBadge(ctx, txDateOf(rp), repDateOf(rp))}</div></td>
                  <td class="dops-trunc">${esc(safeNotes(ctx, rp.notes) || rp.repair_source || '-')}</td>
                  <td class="r">${(perms && perms.canExp) ? `<strong>${fmtUSD(rp.total_cost || rp.cost || 0, 0)}</strong>` : '<span class="muted">Restricted</span>'}</td>
                </tr>
              `).join('')}
              ${fuels.map(fl => {
                const prevOdo = Number(fl.prev_odometer || 0);
                const curOdo = Number(fl.odometer || 0);
                const odoDelta = (curOdo > prevOdo && prevOdo > 0) ? (curOdo - prevOdo) : 0;
                const uom = /grease/i.test(String(fl.item || '')) ? 'kg' : 'L';
                const isRefill = ctx.isDieselTankRefillIntake && ctx.isDieselTankRefillIntake(fl);
                const odoTag = odoDelta > 0 ? ` <span class="dops-odo-tag">+${fmtNum(odoDelta, 0)} km</span>` : (curOdo > 0 ? ` <span class="dops-odo-tag">${fmtNum(curOdo, 0)}</span>` : '');
                return `
                  <tr class="rrow" data-rkey="fuel_intakes" data-rid="${esc(String(fl.id || ''))}">
                    <td class="dops-trunc">
                      <div class="dops-grp-head">
                        ${!isSingleCo ? `${coBadge(fl.company)} ` : ''}<strong>${esc(capField('equipment', fl.equipment || 'Plant Tank', 'fuel_intakes'))}</strong>
                        <button type="button" class="tkt-print-mini dops-print-mini" data-print-ticket="fuel" data-print-id="${esc(String(fl.id || ''))}" data-ui-tip="Print Fuel Slip">${ic('printer')}</button>
                        ${renderRepBadge(ctx, txDateOf(fl), repDateOf(fl))}
                      </div>
                      ${fl.equipment_category ? `<small class="dops-cell-sub">${esc(capField('category', fl.equipment_category, 'fuel_intakes'))}</small>` : ''}
                    </td>
                    <td class="dops-trunc">
                      ${fl.driver ? `<strong>${esc(capField('driver', fl.driver, 'fuel_intakes'))}</strong>` : `<span style="color:var(--muted)">${esc(capField('item', fl.item || fl.fuel_type || 'Diesel', 'fuel_intakes'))}</span>`}${odoTag}
                    </td>
                    <td class="r"><strong style="color:${isRefill ? 'var(--good)' : 'var(--ink)'}">${isRefill ? '+' : ''}${fmtNum(fl.litres || 0, 0)} ${uom}</strong></td>
                  </tr>
                `;
              }).join('')}
              ${!fuels.length && !malfFiltered.length && !repFiltered.length && !taVisFiltered.length ? `<tr><td colspan="3" class="dops-empty">No matching diesel fills, lube issues, or fleet repairs on ${esc(fmtShortDay(dm.targetDate))}.</td></tr>` : ''}
            </tbody>
            <tfoot>
              <tr>
                <td>${fmtNum(fMainCnt)} Fills · Bought ${fmtNum(fFuelMain.boughtL, 0)} L</td>
                <td>Issued ${fmtNum(fFuelMain.issuedL, 0)} L</td>
                <td class="r">${dm.closingTankL != null ? `Tank ${fmtNum(dm.closingTankL, 0)} L` : ''}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    `;
  }

  function renderPanel6TrendBody(ctx, dm, perms) {
    const canBooks = Boolean(perms && perms.canFullPnl);
    return `
      <div class="dops-card-body no-pad dops-flex-col dops-trend-body">
        <div class="dops-trend-legend">
          <span><i class="dops-trend-dot sales"></i>Sales</span>
          ${canBooks ? `<span><i class="dops-trend-dot cost"></i>Costs</span><span><i class="dops-trend-dot prof"></i>Profit</span>` : ''}
          <span class="dops-trend-hint">Click any day</span>
        </div>
        <div class="dops-pulse-wrap dops-trend-svg-wrap" id="dopsChartWrap">
          ${renderPulseSvg(ctx, dm, 'pulse')}
        </div>
      </div>
    `;
  }

  function buildStaffMonthPositionPillHtml(opts = {}) {
    const {
      staffName,
      company,
      months = [],
      targetDate = '',
      targetMonth = '',
      salCount = 0,
      canPayroll = false,
      computeStaffMonthPayrollPosition,
      salaryVoucherUsd895,
      fmtUSD,
      round2,
      esc
    } = opts;
    if (!canPayroll || !salCount || !staffName || typeof computeStaffMonthPayrollPosition !== 'function') return '';
    const mList = Array.isArray(months) ? months.filter(Boolean) : [];
    const ym = mList.length === 1 ? mList[0] : (mList.includes(targetMonth) ? targetMonth : (mList[0] || targetMonth));
    if (!/^\d{4}-\d{2}$/.test(String(ym || ''))) return '';
    const pos = computeStaffMonthPayrollPosition(staffName, company, ym, targetDate, null, true);
    const vouchers = Array.isArray(pos && pos.vouchers) ? pos.vouchers : [];
    let paidAsOf = Number((pos && pos.paidSoFar) || 0);
    if (vouchers.length && targetDate) {
      paidAsOf = round2(vouchers.reduce((sum, v) => {
        const vd = String((v && (v.date || v.rep_date)) || '').slice(0, 10);
        if (vd && vd > targetDate) return sum;
        const eq = typeof salaryVoucherUsd895 === 'function'
          ? salaryVoucherUsd895(v)
          : Number((v && (v.amount != null ? v.amount : v.usd_amount)) || 0);
        return sum + Number(eq || 0);
      }, 0));
    }
    if (pos && pos.freelanceWork) {
      const tip = `${ym} · Paid ${fmtUSD(paidAsOf, 2)} · Matched to freelance work · ${fmtUSD(pos.freelanceWork.totalUsd || 0, 2)}`;
      return `<span class="dops-sal-pos-pill" data-ui-tip="${esc(tip)}">Freelance</span>`;
    }
    if (!pos || !pos.hasContract) {
      const tip = `${ym} · Paid ${fmtUSD(paidAsOf, 2)} · No active contract`;
      return `<span class="dops-sal-pos-pill is-warn" data-ui-tip="${esc(tip)}">No Contract</span>`;
    }
    if (pos.salaryPending) {
      const tip = `${ym} · Paid ${fmtUSD(paidAsOf, 2)} · Contract salary pending`;
      return `<span class="dops-sal-pos-pill is-warn" data-ui-tip="${esc(tip)}">Salary Pending</span>`;
    }
    if (targetMonth && ym > targetMonth) {
      const tip = `Paid in advance for ${ym} · Contract Net: ${fmtUSD(pos.monthNetEarned, 2)}`;
      return `<span class="dops-sal-pos-pill is-adv" data-ui-tip="${esc(tip)}">Advance (${esc(ym)})</span>`;
    }
    if (paidAsOf > pos.monthNetEarned + 1) {
      const over = round2(paidAsOf - pos.monthNetEarned);
      const tip = `${ym} Net Earned: ${fmtUSD(pos.monthNetEarned, 2)} · Cumulative paid: ${fmtUSD(paidAsOf, 2)} (+${fmtUSD(over, 2)} above month net)`;
      return `<span class="dops-sal-pos-pill is-adv" data-ui-tip="${esc(tip)}">Advance +${fmtUSD(over, 0)}</span>`;
    }
    if (pos.monthNetEarned > 0 && Math.abs(pos.monthNetEarned - paidAsOf) <= 25) {
      const tip = `${ym} Net Earned: ${fmtUSD(pos.monthNetEarned, 2)} · Paid in full (${fmtUSD(paidAsOf, 2)})`;
      return `<span class="dops-sal-pos-pill is-ok" data-ui-tip="${esc(tip)}">Settled</span>`;
    }
    const rem = Math.max(0, round2(pos.monthNetEarned - paidAsOf));
    const tip = `${ym} Net Earned: ${fmtUSD(pos.monthNetEarned, 2)} · Paid: ${fmtUSD(paidAsOf, 2)} · Remaining: ${fmtUSD(rem, 2)}`;
    return `<span class="dops-sal-pos-pill is-info" data-ui-tip="${esc(tip)}">Paid ${fmtUSD(paidAsOf, 0)} of ${fmtUSD(pos.monthNetEarned, 0)}</span>`;
  }

  function renderPanel6Workforce(ctx, dm, lens, isSingleCo) {
    const { esc, ic, fmtUSD, fmtNum, norm, coBadge, relLink } = ctx;
    const perms = resolveDopsPerms(ctx);
    const qFilter = String(ctx.STATE.dailyOpsQuickFilter || 'all');
    const qNorm = String(ctx.STATE.dailyOpsQuickSearch || '').trim().toLowerCase();
    const isFiltered = qFilter !== 'all' || Boolean(qNorm);
    const round2 = ctx.round2;
    const expMap = ctx.STATE.dailyOpsExpanded || {};

    if (lens === 'trend') {
      return renderPanel6TrendBody(ctx, dm, perms);
    }

    if (lens === 'master' || lens === 'master_gov') {
      const adds = (dm.dayRegAdds || []).filter(ad => {
        if (qFilter === 'rep_shifted' || qFilter === 'overtime' || qFilter === 'night' || qFilter === 'ghost_night' || qFilter === 'zero_staff_night' || qFilter === 'exceptions' || qFilter === 'turnaround') return false;
        return matchesQuickSearch(qNorm, [ad.cleanName, ad.cleanSub, ad.cleanLabel]);
      });
      const addCnt = isFiltered ? adds.length : (dm.dayRegAdds || []).length;
      const polCnt = isFiltered
        ? (qFilter !== 'all' ? 0 : dm.dayPriceRules.concat(dm.dayCreditTerms, dm.dayOtRates).filter(p => matchesQuickSearch(qNorm, [p.customer, p.supplier, p.product, p.site, p.region])).length)
        : Number(dm.newPoliciesCount || 0);
      return `
        <div class="dops-card-body no-pad dops-flex-col">
          <div class="dops-tbl-scroll">
            <table class="dops-table dops-fixed-3">
              <colgroup><col style="width:48%"><col style="width:32%"><col style="width:20%"></colgroup>
              <thead>
                <tr>
                  <th>Registry &amp; Record</th>
                  <th>Details / Role</th>
                  <th class="r">Status</th>
                </tr>
              </thead>
              <tbody>
                ${adds.map(ad => {
                  const r = ad.row || {};
                  const nm = ad.cleanName || r.name || r.staff || r.equipment || r.site || r.product || r.id || '-';
                  const sub = ad.cleanSub || r.role || r.category || r.type || r.company || 'Master Registry';
                  return `
                    <tr class="rrow" data-rkey="${esc(ad.rkey)}" data-rid="${esc(String(r.id || ''))}">
                      <td class="dops-trunc"><span class="dops-kind rule">${esc(ad.cleanLabel || ad.label)}</span> <strong>${esc(nm)}</strong></td>
                      <td class="dops-trunc">${esc(sub)}</td>
                      <td class="r"><span class="dops-kind cash">Active</span></td>
                    </tr>
                  `;
                }).join('') || `<tr><td colspan="3" class="dops-empty">No matching master counterparties, staff, or equipment created on ${esc(fmtShortDay(dm.targetDate))}.</td></tr>`}
              </tbody>
              <tfoot>
                <tr>
                  <td colspan="2">${fmtNum(addCnt)} New Master ${addCnt === 1 ? 'Addition' : 'Additions'}</td>
                  <td class="r">${fmtNum(polCnt)} ${polCnt === 1 ? 'Policy' : 'Policies'}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      `;
    }

    // Team ('overview' or 'team'): distinct 3-stat strip + unified per-staff Payroll & Attendance table + Total Salaries footer
    // The first two boxes narrow the table under them (paid staff, absent staff); a second click shows everyone
    // again. A filter with nothing to show on the day (no salary paid, nobody absent) is ignored.
    const teamFilterRaw = String(ctx.STATE.dailyOpsTeamFilter || 'all');
    const canFilterPaid = perms.canPayroll && dm.salCount > 0;
    const canFilterAbsent = dm.absentCount > 0;
    const teamFilter = (teamFilterRaw === 'paid' && canFilterPaid) || (teamFilterRaw === 'absent' && canFilterAbsent) ? teamFilterRaw : 'all';
    const boxAttr = (key, can) => (can
      ? `data-dops-team-filter="${key}" role="button" tabindex="0" aria-pressed="${teamFilter === key ? 'true' : 'false'}"`
      : 'data-dops-open-drawer="team"');
    const topStripHtml = `
      <div class="dops-stat-strip-3 dops-substrip">
        ${perms.canPayroll ? `
          <div class="dops-stat-box${teamFilter === 'paid' ? ' is-on' : ''}" ${boxAttr('paid', canFilterPaid)}${canFilterPaid ? ' data-ui-tip="Click to show only the staff paid on this day. Click again to show everyone."' : ''}>
            <small>Salaries Paid</small>
            <b>${fmtUSD(dm.salariesPaid, 0)} <span class="dops-stat-muted">· ${fmtNum(dm.salCount)} ${dm.salCount === 1 ? 'voucher' : 'vouchers'}</span></b>
          </div>
        ` : `
          <div class="dops-stat-box" data-dops-open-drawer="team">
            <small>Shifts Logged</small>
            <b>${fmtNum(dm.presentAttCount)} Worked <span class="dops-stat-muted">· ${fmtNum(dm.absentCount)} Absent</span></b>
          </div>
        `}
        <div class="dops-stat-box${teamFilter === 'absent' ? ' is-on' : (canFilterAbsent ? ' tone-crit' : '')}" ${boxAttr('absent', canFilterAbsent)}${canFilterAbsent ? ' data-ui-tip="Click to show only the staff absent on this day. Click again to show everyone."' : ''}>
          <small>On Duty Today</small>
          <b>${canFilterAbsent ? `${fmtNum(dm.absentCount)} Absent <span class="dops-stat-muted">· ${fmtNum(dm.activeStaffCount)} Active</span>` : `${fmtNum(dm.activeStaffCount)} Active <span class="dops-stat-muted">${perms.canPayroll ? `· ${fmtNum(dm.presentAttCount)} Shifts` : `· ${fmtNum(dm.companyFleetTrips)} Own Trips`}</span>`}</b>
        </div>
        <div class="dops-stat-box${qFilter === 'overtime' ? ' tone-brass' : (dm.attOtHours > 0 || dm.otTotalLoads > 0 ? ' tone-brass' : '')}" data-dops-qfilter="overtime" data-ui-tip="Click to filter Daily Operations to Overtime dispatches and shifts">
          <small>Overtime (${fmtNum(dm.attOtStaffCount)} staff)</small>
          <b>+${fmtNum(dm.attOtHours, 1)}h <span class="dops-stat-muted">${perms.canPayroll && dm.attOtPayUsd > 0 ? `(${fmtUSD(dm.attOtPayUsd, 0)}) ` : ''}${dm.otTotalLoads > 0 ? `· ${fmtNum(dm.otTotalLoads)} ${dm.otTotalLoads === 1 ? 'load' : 'loads'}` : ''}</span></b>
        </div>
      </div>
    `;

    const empRows = perms.canPayroll ? dm.dayEmps.filter(em => {
      if (qFilter === 'rep_shifted' && !hasRepShift(em)) return false;
      if (qFilter === 'overtime' || qFilter === 'night' || qFilter === 'ghost_night' || qFilter === 'zero_staff_night' || qFilter === 'exceptions' || qFilter === 'turnaround') return false;
      return matchesQuickSearch(qNorm, [em.staff, em.type, em.company]);
    }) : [];
    const salRows = perms.canPayroll ? dm.daySals.filter(sa => {
      if (qFilter === 'rep_shifted' && !hasRepShift(sa)) return false;
      if (qFilter === 'overtime' || qFilter === 'night' || qFilter === 'ghost_night' || qFilter === 'zero_staff_night' || qFilter === 'exceptions' || qFilter === 'turnaround') return false;
      return matchesQuickSearch(qNorm, [sa.staff, sa.payroll_month, sa.method, sa.notes, sa.company]);
    }) : [];
    const attRows = (dm.attSortedRows || []).filter(at => {
      const isAbs = /absent|leave|off|sick/i.test(String(at.status || at.type || '')) || Number(at.leave_days || 0) > 0;
      const oth = Number(at.overtime_hours || 0);
      if (qFilter === 'rep_shifted' && !hasRepShift(at)) return false;
      if (qFilter === 'overtime' && !(oth > 0)) return false;
      if (qFilter === 'night' && (isAbs || !(oth > 0 || isNightClockTime(at.in_time, at.company || 'WTC', txDateOf(at) || dm.targetDate)))) return false;
      if (qFilter === 'exceptions' && !isAbs) return false;
      if (qFilter === 'turnaround' || qFilter === 'ghost_night' || qFilter === 'zero_staff_night') return false;
      return matchesQuickSearch(qNorm, [at.staff, at.status, at.type, at.in_time, at.out_time, at.notes, at.company]);
    });

    const targetMonth = String(dm.targetDate || '').slice(0, 7);
    const staffGroupMap = new Map();
    let anonSeq = 0;
    const ensureGroup = (staffName, company) => {
      const rawName = String(staffName || '').trim();
      const k = rawName ? norm(rawName) : `_anon_${++anonSeq}`;
      let g = staffGroupMap.get(k);
      if (!g) {
        g = {
          key: k,
          name: rawName || 'Staff',
          company: company || 'WTC',
          sals: [],
          atts: [],
          emps: [],
          records: [],
          salUsd: 0,
          salCashUsd: 0,
          salOtherUsd: 0,
          salLbp: 0,
          months: [],
          methods: [],
          salNotes: [],
          isAbs: false,
          workedHours: 0,
          otHours: 0,
          otPayUsd: 0,
          leaveDays: 0,
          shiftWindow: '',
          attNotes: [],
          repShiftCount: 0,
          repShiftDates: []
        };
        staffGroupMap.set(k, g);
      }
      return g;
    };
    const trackRep = (g, row) => {
      if (!hasRepShift(row)) return;
      const rpD = repDateOf(row);
      g.repShiftCount += 1;
      if (rpD && !g.repShiftDates.includes(rpD)) g.repShiftDates.push(rpD);
    };

    salRows.forEach(sa => {
      const g = ensureGroup(sa.staff, sa.company);
      g.sals.push(sa);
      trackRep(g, sa);
      const eq = ctx.round2(salaryRowUsd(sa, dm.fxRate));
      const mth = String(sa.payroll_month || '').trim();
      const mthMethod = String(sa.method || 'Cash').trim() || 'Cash';
      const lbp = Number(sa.lbp_amount || 0);
      const nt = safeNotes(ctx, sa.notes);
      g.salUsd = ctx.round2(g.salUsd + eq);
      if (/^cash$/i.test(mthMethod)) g.salCashUsd = ctx.round2(g.salCashUsd + eq);
      else g.salOtherUsd = ctx.round2(g.salOtherUsd + eq);
      g.salLbp += lbp;
      if (mth && !g.months.includes(mth)) g.months.push(mth);
      if (mthMethod && !g.methods.includes(mthMethod)) g.methods.push(mthMethod);
      if (nt && !g.salNotes.includes(nt)) g.salNotes.push(nt);
      g.records.push({
        rkey: 'salaries',
        row: sa,
        kindLbl: 'Salary',
        kindCls: 'pay',
        subTxt: [mth, mthMethod, lbp ? fmtCompactLbp(lbp) : '', nt].filter(Boolean).join(' · '),
        valHtml: `<strong>${sa.lbp_amount ? fmtCompactLbp(sa.lbp_amount) : fmtUSD(eq, 0)}</strong>`
      });
    });

    attRows.forEach(at => {
      const g = ensureGroup(at.staff, at.company);
      g.atts.push(at);
      trackRep(g, at);
      const isAbs = /absent|leave|off|sick/i.test(String(at.status || at.type || '')) || Number(at.leave_days || 0) > 0;
      const wh = Number(at.worked_hours || 0);
      const oth = Number(at.overtime_hours || 0);
      const payUsd = Number(at.payroll_impact_usd || 0);
      const ld = Number(at.leave_days || 0);
      const win = at.in_time && at.out_time ? `${at.in_time}-${at.out_time}` : '';
      const nt = safeNotes(ctx, at.notes);
      if (isAbs) g.isAbs = true;
      g.workedHours = ctx.round2(g.workedHours + wh);
      g.otHours = ctx.round2(g.otHours + oth);
      g.otPayUsd = ctx.round2(g.otPayUsd + payUsd);
      g.leaveDays = ctx.round2(g.leaveDays + ld);
      if (!g.shiftWindow && win) g.shiftWindow = win;
      if (nt && !g.attNotes.includes(nt)) g.attNotes.push(nt);
      g.records.push({
        rkey: 'attendance',
        row: at,
        kindLbl: isAbs ? 'Absent' : (oth > 0 ? `+${fmtNum(oth, 0)}h Overtime` : 'Shift'),
        kindCls: isAbs ? 'crit' : (oth > 0 ? 'loan' : 'team'),
        subTxt: [win || (isAbs ? (ld > 0 ? `${fmtNum(ld, 0)}d Leave` : 'No clock-in') : 'Regular shift'), wh > 0 ? `${fmtNum(wh, 0)}h` : '', nt].filter(Boolean).join(' · '),
        valHtml: isAbs ? '<span style="color:var(--muted)">-</span>' : (perms.canPayroll && payUsd > 0 ? `<strong>+${fmtUSD(payUsd, 0)}</strong>` : (oth > 0 ? `<strong>+${fmtNum(oth, 1)}h</strong>` : `${fmtNum(wh, 0)}h`))
      });
    });

    empRows.forEach(em => {
      const g = ensureGroup(em.staff, em.company);
      g.emps.push(em);
      trackRep(g, em);
      g.records.push({
        rkey: 'employments',
        row: em,
        kindLbl: 'Contract',
        kindCls: 'team',
        subTxt: `${em.type || 'Staff'} · ${fmtNum(em.working_days || 30)}d/mo`,
        valHtml: `<strong>${fmtUSD(em.salary_usd || 0, 0)}/mo</strong>`
      });
    });

    const staffGroups = Array.from(staffGroupMap.values()).filter(g => {
      if (teamFilter === 'paid') return g.sals.length > 0;
      if (teamFilter === 'absent') return g.isAbs;
      return true;
    }).sort((a, b) =>
      (b.salUsd - a.salUsd) ||
      ((b.isAbs ? 1 : 0) - (a.isAbs ? 1 : 0)) ||
      (b.otHours - a.otHours) ||
      (b.workedHours - a.workedHours)
    );

    const shownSalStaffCount = staffGroups.filter(g => g.sals.length > 0).length;
    const shownAttOnlyCount = staffGroups.filter(g => g.sals.length === 0 && g.atts.length > 0).length;
    const shownEmpOnlyCount = staffGroups.filter(g => g.sals.length === 0 && g.atts.length === 0 && g.emps.length > 0).length;
    const shownSalTotalUsd = ctx.round2(staffGroups.reduce((a, g) => a + g.salUsd, 0));
    const shownSalCashUsd = ctx.round2(staffGroups.reduce((a, g) => a + g.salCashUsd, 0));
    const shownSalOtherUsd = ctx.round2(staffGroups.reduce((a, g) => a + g.salOtherUsd, 0));
    const shownOtPayUsd = ctx.round2(staffGroups.reduce((a, g) => a + g.otPayUsd, 0));
    const shownWorkedHours = ctx.round2(staffGroups.reduce((a, g) => a + g.workedHours, 0));
    const shownOtHours = ctx.round2(staffGroups.reduce((a, g) => a + g.otHours, 0));
    const shownAbsCount = staffGroups.filter(g => g.isAbs).length;

    const allSalMonths = new Set();
    salRows.forEach(sa => { if (sa.payroll_month) allSalMonths.add(String(sa.payroll_month).trim()); });
    const commonMonth = allSalMonths.size === 1 ? Array.from(allSalMonths)[0] : '';

    const col3Hdr = (perms.canPayroll && shownSalStaffCount > 0 && shownAttOnlyCount === 0 && shownEmpOnlyCount === 0)
      ? 'Salary Paid'
      : ((perms.canPayroll && (shownSalStaffCount > 0 || shownOtPayUsd > 0 || shownEmpOnlyCount > 0)) ? 'Paid / Hours' : 'Hours');

    const driverTripsMap = dm.driverTripsByNorm || new Map();

    return `
      <div class="dops-card-body no-pad dops-flex-col">
        ${topStripHtml}
        <div class="dops-tbl-scroll">
          <table class="dops-table dops-fixed-3">
            <colgroup><col style="width:46%"><col style="width:32%"><col style="width:22%"></colgroup>
            <thead>
              <tr>
                <th>Staff</th>
                <th>Shift / Detail</th>
                <th class="r">${col3Hdr}</th>
              </tr>
            </thead>
            <tbody>
              ${staffGroups.map(g => {
                const isMulti = g.records.length > 1;
                const expKey = `team:${g.key}`;
                const isExp = Boolean(isMulti && expMap[expKey]);
                const singleRec = !isMulti ? g.records[0] : null;
                const repBadge = renderGroupRepBadge(ctx, g.repShiftCount, g.records.length, g.repShiftDates, dm.targetDate);
                const statusBadge = g.isAbs
                  ? `<span class="dops-kind crit">Absent</span>`
                  : (g.salUsd === 0 && g.otHours > 0
                    ? `<span class="dops-kind loan">+${fmtNum(g.otHours, 0)}h Overtime</span>`
                    : (g.salUsd === 0 && g.atts.length === 0 && g.emps.length > 0 ? `<span class="dops-kind team">Contract</span>` : ''));
                const otChip = (g.otHours > 0 && g.salUsd > 0)
                  ? `<span class="dops-ot-badge" data-ui-tip="+${fmtNum(g.otHours, 1)}h overtime">${ic('overtime')}+${fmtNum(g.otHours, 0)}h</span>`
                  : '';

                const detParts = [];
                if (g.isAbs) {
                  if (g.attNotes[0]) detParts.push(`<span data-no-i18n="1">${esc(g.attNotes[0])}</span>`);
                  else detParts.push(g.leaveDays > 0 ? `${fmtNum(g.leaveDays, 0)}d Leave` : 'No clock-in');
                } else if (g.atts.length > 0) {
                  if (g.salUsd !== 0) {
                    if (g.shiftWindow) detParts.push(`<span data-no-i18n="1">${esc(g.shiftWindow)}</span>`);
                    if (g.workedHours > 0) detParts.push(`${fmtNum(g.workedHours, 0)}h`);
                    if (g.otHours > 0) detParts.push(`+${fmtNum(g.otHours, 1)}h Overtime`);
                    if (!detParts.length) detParts.push(g.attNotes[0] ? `<span data-no-i18n="1">${esc(g.attNotes[0])}</span>` : 'Shift');
                  } else if (g.otHours > 0) {
                    detParts.push(g.shiftWindow ? `<span data-no-i18n="1">${esc(g.shiftWindow)}</span>` : 'Shift');
                    if (g.workedHours > 0) detParts.push(`${fmtNum(g.workedHours, 0)}h`);
                  } else {
                    if (g.shiftWindow) detParts.push(`<span data-no-i18n="1">${esc(g.shiftWindow)}</span>`);
                    else if (g.attNotes[0]) detParts.push(`<span data-no-i18n="1">${esc(g.attNotes[0])}</span>`);
                    else detParts.push('Regular shift');
                  }
                }
                if (g.sals.length > 0) {
                  const offMonths = g.months.filter(m => m && m !== targetMonth);
                  if (offMonths.length) detParts.push(`<span data-no-i18n="1">${esc(offMonths.join(', '))}</span>`);
                  if (g.salLbp) detParts.push(`<span data-no-i18n="1">${esc(fmtCompactLbp(g.salLbp))}</span>`);
                  if (g.salNotes.length) detParts.push(`<span data-no-i18n="1">${esc(g.salNotes[0])}</span>`);
                  const nonCash = g.methods.filter(m => m && !/^cash$/i.test(m));
                  if (nonCash.length) detParts.push(`<span data-no-i18n="1">${esc(nonCash.join(', '))}</span>`);
                  if (!detParts.length) {
                    const trips = driverTripsMap.get(g.key) || 0;
                    if (trips > 0) detParts.push(`${fmtNum(trips)} ${trips === 1 ? 'trip' : 'trips'}`);
                    if (g.methods[0] && !/^cash$/i.test(g.methods[0])) detParts.push(`<span data-no-i18n="1">${esc(g.methods[0])}</span>`);
                    else detParts.push('Cash');
                  }
                } else if (g.emps.length > 0 && !detParts.length) {
                  if (g.emps[0].type) detParts.push(`<span data-no-i18n="1">${esc(g.emps[0].type)}</span>`);
                  else detParts.push('Staff');
                  detParts.push(`${fmtNum(g.emps[0].working_days || 30)}d/mo`);
                }
                const detailHtml = detParts.join(' · ') || '-';
                const salPosPillHtml = buildStaffMonthPositionPillHtml({
                  staffName: g.name,
                  company: g.company,
                  months: g.months,
                  targetDate: dm.targetDate,
                  targetMonth,
                  salCount: g.sals.length,
                  canPayroll: perms.canPayroll,
                  computeStaffMonthPayrollPosition: ctx.computeStaffMonthPayrollPosition,
                  salaryVoucherUsd895: ctx.salaryVoucherUsd895,
                  fmtUSD,
                  round2: ctx.round2,
                  esc
                });

                let valHtml = '';
                if (g.salUsd !== 0) valHtml = `<strong>${fmtUSD(g.salUsd, 0)}</strong>`;
                else if (g.emps.length > 0) valHtml = `<strong>${fmtUSD(g.emps[0].salary_usd || 0, 0)}/mo</strong>`;
                else if (g.isAbs) valHtml = '<span style="color:var(--muted)">-</span>';
                else if (perms.canPayroll && g.otPayUsd > 0) valHtml = `<strong>+${fmtUSD(g.otPayUsd, 0)}</strong>`;
                else if (g.otHours > 0) valHtml = `<strong>+${fmtNum(g.otHours, 1)}h</strong>`;
                else valHtml = `${fmtNum(g.workedHours || 0, 0)}h`;

                const rowAttrs = isMulti
                  ? `class="dops-group-row${isExp ? ' is-expanded' : ''}" data-dops-expand="${esc(expKey)}" tabindex="0" data-ui-tip="Click to ${isExp ? 'collapse' : 'expand'} ${fmtNum(g.records.length)} entries for ${esc(g.name)}"`
                  : `class="rrow" data-rkey="${esc(singleRec.rkey)}" data-rid="${esc(String((singleRec.row && singleRec.row.id) || ''))}"`;

                return `
                  <tr ${rowAttrs}>
                    <td class="dops-trunc"><div class="dops-grp-head">${isMulti ? `<span class="dops-exp-chev">${ic(isExp ? 'chevron_down' : 'chevron_right')}</span>` : ''}${!isSingleCo ? `${coBadge(g.company)}` : ''}${statusBadge}${relLink('staff_members', g.name, g.name, true)}${repBadge}${otChip}</div></td>
                    <td class="dops-trunc">${salPosPillHtml}<span style="color:var(--muted)">${detailHtml}</span></td>
                    <td class="r">${valHtml}</td>
                  </tr>
                  ${isExp ? g.records.map(rec => `
                    <tr class="rrow dops-subrow" data-rkey="${esc(rec.rkey)}" data-rid="${esc(String((rec.row && rec.row.id) || ''))}">
                      <td class="dops-trunc"><div class="dops-sub-cell"><span class="dops-sub-indent"></span><span class="dops-kind ${rec.kindCls}">${esc(rec.kindLbl)}</span>${renderRepBadge(ctx, txDateOf(rec.row), repDateOf(rec.row))}</div></td>
                      <td class="dops-trunc"><span style="color:var(--muted)">${esc(rec.subTxt || '-')}</span></td>
                      <td class="r">${rec.valHtml}</td>
                    </tr>
                  `).join('') : ''}
                `;
              }).join('') || `<tr><td colspan="3" class="dops-empty">No matching attendance logs or salaries on ${esc(fmtShortDay(dm.targetDate))} (${fmtNum(dm.activeStaffCount)} active dispatch drivers).</td></tr>`}
            </tbody>
            <tfoot>
              ${perms.canPayroll && shownSalStaffCount > 0 ? `
                <tr>
                  <td>${fmtNum(shownSalStaffCount)} Paid${shownAttOnlyCount > 0 ? ` · ${fmtNum(shownAttOnlyCount)} ${shownAttOnlyCount === 1 ? 'Shift' : 'Shifts'}` : ''}</td>
                  <td>${commonMonth ? `${esc(commonMonth)} · ` : ''}Cash ${fmtUSD(shownSalCashUsd, 0)}${Math.abs(shownSalOtherUsd) >= 0.5 ? ` · Other ${fmtUSD(shownSalOtherUsd, 0)}` : ''}</td>
                  <td class="r">${fmtUSD(shownSalTotalUsd, 0)}</td>
                </tr>
              ` : `
                <tr>
                  <td>${fmtNum(staffGroups.length)} ${staffGroups.length === 1 ? 'Staff Member' : 'Staff Members'}</td>
                  <td>${fmtNum(shownWorkedHours, 0)}h Worked${shownAbsCount > 0 ? ` · ${fmtNum(shownAbsCount)} Absent` : ''}</td>
                  <td class="r">${perms.canPayroll && shownOtPayUsd > 0 ? fmtUSD(shownOtPayUsd, 0) : (shownOtHours > 0 ? `+${fmtNum(shownOtHours, 1)}h` : `${fmtNum(shownWorkedHours, 0)}h`)}</td>
                </tr>
              `}
            </tfoot>
          </table>
        </div>
      </div>
    `;
  }

  function filterDrawerRows(dm, streamFilter, searchStr, perms) {
    const q = String(searchStr || '').trim().toLowerCase();
    return dm.stream.filter(row => {
      if (perms && !perms.canBooks && ['external', 'fx_loans', 'ar_ap'].includes(row.group)) return false;
      if (perms && !perms.canExp && row.group === 'expenses') return false;
      if (perms && !perms.canTax && row.rkey === 'vat_invoices') return false;
      if (perms && !perms.canJv && row.rkey === 'jv_distributions') return false;
      if (perms && !perms.canPayroll && row.group === 'team' && ['salaries', 'employments', 'freelance_entries', 'logistics_allowances'].includes(row.rkey)) return false;
      if (streamFilter === 'after_hours' && !row.isAfterHours) return false;
      else if (streamFilter === 'night' && !row.isNightOp) return false;
      else if (streamFilter === 'rep_shifted' && !row.isRepShifted) return false;
      else if (streamFilter === 'turnaround' && !row.isTurnaround) return false;
      else if (streamFilter === 'sales' && row.group !== 'sales') return false;
      else if (streamFilter === 'raw' && row.group !== 'raw') return false;
      else if (streamFilter === 'agreements' && row.group !== 'agreements') return false;
      else if (streamFilter === 'external' && row.group !== 'external') return false;
      else if (streamFilter === 'fx_loans' && row.group !== 'fx_loans') return false;
      else if (streamFilter === 'ar_ap' && row.group !== 'ar_ap') return false;
      else if (streamFilter === 'treasury' && !['external', 'fx_loans', 'ar_ap'].includes(row.group)) return false;
      else if (streamFilter === 'expenses' && row.group !== 'expenses') return false;
      else if (streamFilter === 'fuel_maint' && row.group !== 'fuel_maint') return false;
      else if (streamFilter === 'team' && row.group !== 'team') return false;
      else if (streamFilter === 'plant' && !['expenses', 'fuel_maint', 'team'].includes(row.group)) return false;
      else if (streamFilter === 'costs') {
        const isCostTeam = (!perms || perms.canPayroll) && row.group === 'team' && ['salaries', 'freelance_entries', 'logistics_allowances'].includes(row.rkey);
        const isCostRaw = (!perms || perms.canExp) && row.group === 'raw';
        const isCostExp = (!perms || perms.canExp) && row.group === 'expenses';
        if (!(isCostRaw || isCostExp || isCostTeam)) return false;
      }

      if (q) {
        const hay = `${row.ref} ${row.kindLbl} ${row.party} ${row.detail} ${row.company} ${row.qtyTxt} ${row.repDate || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderDrawerTableHtml(ctx, dm, streamFilter, searchStr, isSingleCo) {
    const { esc, ic, fmtUSD, fmtNum, coBadge } = ctx;
    const perms = resolveDopsPerms(ctx);
    const filtered = filterDrawerRows(dm, streamFilter, searchStr, perms);
    if (!filtered.length) {
      return `<div class="dops-empty">${streamFilter === 'after_hours'
        ? `No Yesterday's After-Hours tickets were logged for ${esc(fmtShortDay(dm.yestDate))}.`
        : (streamFilter === 'rep_shifted'
          ? `No entries on ${esc(fmtHumanDay(dm.targetDate))} carry a shifted Reporting Date.`
          : (streamFilter === 'costs'
            ? `No material, expense, or payroll cost entries recorded on ${esc(fmtHumanDay(dm.targetDate))}.`
            : `No matching records on ${esc(fmtHumanDay(dm.targetDate))}.`))}</div>`;
    }
    return `
      <table class="dops-table dops-stream-tbl" id="dopsStreamTable">
        <colgroup>
          <col style="width:108px">
          <col style="width:86px">
          <col>
          <col style="width:102px">
          <col style="width:72px">
        </colgroup>
        <thead>
          <tr>
            <th>Ref</th>
            <th>Domain</th>
            <th>Counterparty, Rule or Item</th>
            <th class="r">Qty / Rate</th>
            <th class="r">Amount</th>
          </tr>
        </thead>
        <tbody>
          ${filtered.slice(0, 160).map(row => {
            const hideRowAmt = Boolean(perms && (
              (!perms.canExp && (row.rkey === 'equipment_repairs' || row.rkey === 'equipment_oil_logs'))
              || (!perms.canPayroll && row.rkey === 'attendance')
            ));
            return `
            <tr class="${row.rkey && row.rid ? 'rrow' : ''}${row.isAfterHours ? ' is-afterhours-row' : ''}"${row.rkey && row.rid ? ` data-rkey="${esc(row.rkey)}" data-rid="${esc(String(row.rid || ''))}"` : ''}>
              <td class="mono dops-ref-cell">
                <strong>${esc(row.ref)}</strong>${row.time ? `<small class="dops-time-tag">${esc(row.time)}</small>` : ''}
              </td>
              <td class="dops-type-cell">
                <span class="dops-kind ${row.kindCls}">${esc(row.kindLbl)}</span>
              </td>
              <td class="dops-trunc">${!isSingleCo ? `${coBadge(row.company)} ` : ''}${row.isRepShifted ? renderRepBadge(ctx, row.txDate, row.repDate) : ''}${row.isAfterHours ? `<span class="dops-ah-badge" data-ui-tip="Occurred on ${esc(fmtShortDay(row.txDate))} after accountants left · logged via Yesterday's After-Hours">${ic('moon')}After-Hours</span>` : ''}${row.isOvertime ? `<span class="dops-ot-badge" data-ui-tip="Overtime shift load">${ic('overtime')}Overtime</span>` : (row.isNightOp ? `<span class="dops-night-badge" data-ui-tip="Night operation (outside active Daytime Hours shift)">${ic('moon')}Night</span>` : '')}${row.isPendingPrice ? `<span class="dops-pend-badge" data-ui-tip="Pending supplier invoice price">${ic('clock')}Pending $</span>` : ''}${row.isSitePays ? '<span class="dops-site-pays-badge" data-ui-tip="The site pays us for this load. It is money owed to us, not a cost.">Site Pays Us</span>' : ''}${renderTurnaroundBadgeHtml(ctx, row.turnaroundStamp)}<strong>${esc(row.party)}</strong>${row.detail ? ` <span style="color:var(--muted)">· ${esc(row.detail)}</span>` : ''}</td>
              <td class="r dops-vol-cell">${esc(row.qtyTxt || '-')}</td>
              <td class="r dops-amt-cell">${hideRowAmt ? '<span style="color:var(--muted)">Restricted</span>' : (row.amount == null ? '-' : `<strong style="color:${(row.inflow || (row.isSitePays && row.amount < 0)) ? 'var(--good)' : (row.amount < 0 ? 'var(--crit)' : 'var(--ink)')}">${fmtUSD(row.amount, 0)}</strong>`)}</td>
            </tr>
          `;
          }).join('')}
        </tbody>
        <tfoot>
          <tr>
            <td colspan="5">
              <div class="dops-stream-foot-flex">
                <span>${filtered.length > 160 ? `Showing 160 of ${fmtNum(filtered.length)} entries` : `Total (${fmtNum(filtered.length)} ${filtered.length === 1 ? 'record' : 'records'})`}</span>
                <span>Click any row to edit or inspect 360° Details</span>
              </div>
            </td>
          </tr>
        </tfoot>
      </table>
    `;
  }

  function renderBentoGridHtml(ctx, dm, isSingleCo) {
    const { STATE, esc, ic, fmtNum } = ctx;
    const perms = resolveDopsPerms(ctx);
    const commLens = STATE.dailyOpsCommLens || 'pulse';
    const dealsLensRaw = STATE.dailyOpsDealsLens || 'highlights';
    const dealsLens = (dealsLensRaw === 'vat_jv' && !perms.canTax && !perms.canJv) ? 'highlights' : dealsLensRaw;
    // Profit & Expenses opens on the cost breakdown; the older category lens is the same table.
    const expLensRaw = STATE.dailyOpsExpLens || 'costs';
    const expLens = expLensRaw === 'bills' ? 'bills' : ((expLensRaw === 'stock' || expLensRaw === 'items') ? 'stock' : 'costs');
    const treasuryLens = STATE.dailyOpsTreasuryLens || 'bridge';
    const fuelLens = STATE.dailyOpsFuelLens || 'units';
    // The sixth panel opens on the day's payroll and attendance; the 7-day chart is one tab away.
    const plantLens = STATE.dailyOpsPlantLens || 'overview';

    const cntStream = k => filterDrawerRows(dm, k, '', perms).length;
    const salesCnt = cntStream('sales');
    const rawCnt = cntStream('raw');
    const agrCnt = cntStream('agreements');
    const extCnt = cntStream('external');
    const fxlCnt = cntStream('fx_loans');
    const arapCnt = cntStream('ar_ap');
    const expCnt = cntStream('expenses');
    const fmCnt = cntStream('fuel_maint');
    const teamCnt = cntStream('team');
    // A lens with nothing in it for the day is drawn quiet, so the eye goes to what happened.
    const zc = n => (Number(n) > 0 ? '' : ' is-zero');

    return `
      <!-- PANEL 1: SALES & CLIENT DISPATCH -->
      <div class="dops-card" id="dopsPulseMixCard">
        <div class="dops-card-hd">
          <div class="dops-card-title-wrap">
            <span class="dops-card-ico navy">${ic('sales')}</span>
            <h2 class="dops-card-title">Sales &amp; Dispatch</h2>
          </div>
          <div class="dops-card-actions">
            <div class="dops-seg" role="tablist" aria-label="Commercial Lens">
              <button type="button" class="dops-seg-btn${commLens === 'pulse' || commLens === 'customers' ? ' active' : ''}" data-dops-lens="comm:pulse">Clients</button>
              <button type="button" class="dops-seg-btn${commLens === 'hours' ? ' active' : ''}" data-dops-lens="comm:hours">Shift</button>
              <button type="button" class="dops-seg-btn${commLens === 'grades' ? ' active' : ''}" data-dops-lens="comm:grades">Grades</button>
            </div>
            <button type="button" class="dops-disc-link" data-dops-open-drawer="sales" data-ui-tip="Inspect all ${salesCnt} sales dispatch tickets">${fmtNum(salesCnt)}</button>
            <button type="button" class="dops-add-btn" data-open-modal="sales" data-ui-tip="New Sales Dispatch Ticket" aria-label="New Sales Dispatch Ticket">${ic('plus')}</button>
          </div>
        </div>
        ${renderPanel1Sales(ctx, dm, commLens, isSingleCo)}
      </div>

      <!-- PANEL 2: QUARRY SUPPLY, HAULAGE & PRICING -->
      <div class="dops-card" id="dopsAgreementsCard">
        <div class="dops-card-hd">
          <div class="dops-card-title-wrap">
            <span class="dops-card-ico brass">${ic('quarry')}</span>
            <h2 class="dops-card-title">Material &amp; Pricing</h2>
          </div>
          <div class="dops-card-actions">
            <div class="dops-seg" role="tablist" aria-label="Material & Pricing Lens">
              <button type="button" class="dops-seg-btn${dealsLens === 'highlights' ? ' active' : ''}" data-dops-lens="deals:highlights">Material</button>
              <button type="button" class="dops-seg-btn${zc(dm.rawSum.haulCost + dm.salesSum.transRev + (dm.transportSummary ? dm.transportSummary.expTransportCost : 0))}${dealsLens === 'transport' ? ' active' : ''}" data-dops-lens="deals:transport">Transport</button>
              <button type="button" class="dops-seg-btn${dm.newPoliciesCount > 0 ? ' has-alert' : ''}${dealsLens === 'rules' ? ' active' : ''}" data-dops-lens="deals:rules">Rules</button>
              <button type="button" class="dops-seg-btn${dm.belowAgreedLoads > 0 ? ' has-alert' : ''}${dealsLens === 'audit' ? ' active' : ''}" data-dops-lens="deals:audit">Audit</button>
              ${(perms.canTax || perms.canJv) ? `<button type="button" class="dops-seg-btn${dealsLens === 'vat_jv' ? ' active' : ''}" data-dops-lens="deals:vat_jv">Tax</button>` : ''}
            </div>
            <button type="button" class="dops-disc-link" data-dops-open-drawer="raw" data-ui-tip="Inspect material & agreement records">${fmtNum(rawCnt + agrCnt)}</button>
            <button type="button" class="dops-add-btn" data-open-modal="raw" data-ui-tip="New Raw Material Ticket" aria-label="New Raw Material Ticket">${ic('plus')}</button>
          </div>
        </div>
        ${renderPanel2QuarryPricing(ctx, dm, dealsLens, isSingleCo)}
      </div>

      <!-- PANEL 3: DAY P&L BRIDGE, EXPENSES & BILLS -->
      <div class="dops-card" id="dopsExpensesCard">
        <div class="dops-card-hd">
          <div class="dops-card-title-wrap">
            <span class="dops-card-ico amber">${ic('expenses')}</span>
            <h2 class="dops-card-title">Profit &amp; Expenses</h2>
          </div>
          <div class="dops-card-actions">
            ${perms.canExp ? `<div class="dops-seg" role="tablist" aria-label="Expenses Lens">
              <button type="button" class="dops-seg-btn${expLens === 'costs' ? ' active' : ''}" data-dops-lens="exp:costs">Costs</button>
              <button type="button" class="dops-seg-btn${zc(dm.expenseBillRows.length)}${expLens === 'bills' ? ' active' : ''}" data-dops-lens="exp:bills">Bills</button>
              <button type="button" class="dops-seg-btn${zc(dm.dayExpItems.length)}${expLens === 'stock' ? ' active' : ''}" data-dops-lens="exp:stock">Items</button>
            </div>
            <button type="button" class="dops-disc-link" data-dops-open-drawer="expenses" data-ui-tip="Inspect expense bills & stock purchases">${fmtNum(expCnt)}</button>
            <button type="button" class="dops-add-btn" data-open-modal="expense" data-ui-tip="New Expense / Stock Bill" aria-label="New Expense Bill">${ic('plus')}</button>` : ''}
          </div>
        </div>
        ${renderPanel3ExpensesPnl(ctx, dm, expLens, isSingleCo)}
      </div>

      <!-- PANEL 4: CASH FLOW, EXTERNAL, AR/AP & LOANS -->
      <div class="dops-card" id="dopsTreasuryCard">
        <div class="dops-card-hd">
          <div class="dops-card-title-wrap">
            <span class="dops-card-ico teal">${ic('cashflow')}</span>
            <h2 class="dops-card-title">Cash Flow</h2>
          </div>
          <div class="dops-card-actions">
            ${perms.canBooks ? `<div class="dops-seg" role="tablist" aria-label="Treasury Lens">
              <button type="button" class="dops-seg-btn${treasuryLens === 'bridge' ? ' active' : ''}" data-dops-lens="treasury:bridge">All</button>
              <button type="button" class="dops-seg-btn${zc(dm.extItems.length)}${treasuryLens === 'external' ? ' active' : ''}" data-dops-lens="treasury:external">External</button>
              <button type="button" class="dops-seg-btn${zc(dm.convItems.length + dm.loanEvents.length)}${treasuryLens === 'fx_loans' ? ' active' : ''}" data-dops-lens="treasury:fx_loans">FX &amp; Loans</button>
              <button type="button" class="dops-seg-btn${zc(dm.arRcptCount + dm.apSetCount)}${treasuryLens === 'ar_ap' ? ' active' : ''}" data-dops-lens="treasury:ar_ap">Receipts &amp; Payables</button>
            </div>
            <button type="button" class="dops-disc-link" data-dops-open-drawer="treasury" data-ui-tip="Inspect treasury, external, FX & loan records">${fmtNum(extCnt + fxlCnt + arapCnt)}</button>
            <button type="button" class="dops-add-btn" data-open-modal="external" data-ui-tip="New Treasury / External Movement" aria-label="New Treasury Movement">${ic('plus')}</button>` : ''}
          </div>
        </div>
        ${renderPanel4Treasury(ctx, dm, treasuryLens, isSingleCo)}
      </div>

      <!-- PANEL 5: DIESEL TANK, FUEL CONSUMERS & FLEET -->
      <div class="dops-card" id="dopsFleetFuelCard">
        <div class="dops-card-hd">
          <div class="dops-card-title-wrap">
            <span class="dops-card-ico steel">${ic('fleet')}</span>
            <h2 class="dops-card-title">Fleet &amp; Diesel</h2>
          </div>
          <div class="dops-card-actions">
            <div class="dops-seg" role="tablist" aria-label="Fleet & Fuel Lens">
              <button type="button" class="dops-seg-btn${fuelLens === 'units' ? ' active' : ''}" data-dops-lens="fuel:units">Units</button>
              <button type="button" class="dops-seg-btn${zc(dm.dayFuels.length)}${fuelLens === 'fuel_maint' ? ' active' : ''}" data-dops-lens="fuel:fuel_maint">Fills</button>
              <button type="button" class="dops-seg-btn${zc(dm.dayMalfs.length + dm.dayRepairs.length + dm.dayOilLogs.length + dm.openCritDefects.length)}${(dm.dayMalfs.length + dm.openCritDefects.length) > 0 ? ' has-alert' : ''}${fuelLens === 'maint_only' || fuelLens === 'maint' ? ' active' : ''}" data-dops-lens="fuel:maint_only">Maintenance</button>
            </div>
            <button type="button" class="dops-disc-link" data-dops-open-drawer="fuel_maint" data-ui-tip="Inspect diesel, lubricant & maintenance logs">${fmtNum(fmCnt)}</button>
            <button type="button" class="dops-add-btn" data-open-modal="fuel" data-ui-tip="New Diesel / Lube Issue" aria-label="New Fuel Intake">${ic('plus')}</button>
          </div>
        </div>
        ${renderPanel5FleetFuel(ctx, dm, fuelLens, isSingleCo, perms)}
      </div>

      <!-- PANEL 6: PAYROLL & ATTENDANCE (DEFAULT), 7-DAY SALES & PROFIT TREND & AUDIT -->
      <div class="dops-card" id="dopsPlantCard">
        ${(() => {
          const isTeamLens = plantLens === 'overview' || plantLens === 'team';
          const isAuditLens = plantLens === 'master_gov' || plantLens === 'master';
          const p6IcoCls = isTeamLens || isAuditLens ? 'brass' : 'navy';
          const p6IcoName = isTeamLens ? 'payroll' : (isAuditLens ? 'ledger' : 'sales');
          const p6Title = isTeamLens
            ? (perms.canPayroll ? 'Payroll &amp; Attendance' : 'Team &amp; Attendance')
            : (isAuditLens ? 'Master Additions' : (perms.canFullPnl ? '7-Day Sales &amp; Profit' : '7-Day Sales Trend'));
          const p6Count = isAuditLens ? dm.dayRegAdds.length : teamCnt;
          const p6AddModal = (isTeamLens && perms.canPayroll) ? 'salary' : 'attendance';
          const p6AddTip = (isTeamLens && perms.canPayroll) ? 'New Salary Payment' : 'New Attendance / Shift Entry';
          return `
        <div class="dops-card-hd">
          <div class="dops-card-title-wrap">
            <span class="dops-card-ico ${p6IcoCls}">${ic(p6IcoName)}</span>
            <h2 class="dops-card-title">${p6Title}</h2>
          </div>
          <div class="dops-card-actions">
            <div class="dops-seg" role="tablist" aria-label="Trend & Team Lens">
              <button type="button" class="dops-seg-btn${isTeamLens ? ' active' : ''}" data-dops-lens="plant:overview">Team</button>
              <button type="button" class="dops-seg-btn${plantLens === 'trend' ? ' active' : ''}" data-dops-lens="plant:trend">Trend</button>
              <button type="button" class="dops-seg-btn${zc(dm.dayRegAdds.length)}${dm.dayRegAdds.length > 0 ? ' has-alert' : ''}${isAuditLens ? ' active' : ''}" data-dops-lens="plant:master_gov">Audit</button>
            </div>
            <button type="button" class="dops-disc-link" data-dops-open-drawer="team" data-ui-tip="Inspect attendance, salaries & master records">${fmtNum(p6Count)}</button>
            <button type="button" class="dops-add-btn" data-open-modal="${p6AddModal}" data-ui-tip="${p6AddTip}" aria-label="${p6AddTip}">${ic('plus')}</button>
          </div>
        </div>`;
        })()}
        ${renderPanel6Workforce(ctx, dm, plantLens, isSingleCo)}
      </div>
    `;
  }

  function render(ctx) {
    const { STATE, esc, ic, fmtUSD, fmtUSDk, fmtNum, coBadge } = ctx;
    const perms = resolveDopsPerms(ctx);
    const dm = buildDayModel(ctx);
    _lastDayModel = { ctx, dm, coKey: STATE.company };
    const today = ctx.todayISO();
    const yestWall = shiftIsoDays(today, -1);

    const allowedCos = ctx.allowedCompanyNames() || [];
    const isSingleCo = STATE.company !== 'manufacturing-group' && !String(STATE.company || '').startsWith('industry:') || allowedCos.length === 1;

    const qFilter = String(STATE.dailyOpsQuickFilter || 'all');
    const qSearch = String(STATE.dailyOpsQuickSearch || '');
    const drawerOpen = Boolean(STATE.dailyOpsDrawerOpen);
    const streamFilter = STATE.dailyOpsStreamFilter || 'all';
    const drawerSearch = STATE.dailyOpsDrawerSearch || '';

    // KPI 1: Sales Delta
    const salesVs7 = (dm.avg7Sales > 0 && (dm.salesSum.ttc > 0 || dm.salesSum.loads > 0))
      ? Math.round(((dm.salesSum.ttc - dm.avg7Sales) / dm.avg7Sales) * 100)
      : null;
    const salesDeltaBadge = salesVs7 != null
      ? `<span class="dops-kpi-delta ${salesVs7 >= 0 ? 'good' : (salesVs7 <= -25 ? 'warn' : 'neutral')}" data-ui-tip="Compared with the average of the last 7 active days">${salesVs7 >= 0 ? '&#9650;' : '&#9660;'} ${Math.abs(salesVs7)}%</span>`
      : `<span class="dops-kpi-delta neutral">${dm.salesSum.loads === 0 ? '0 Dispatches' : 'Tx Date'}</span>`;

    // Share of the day's sales (before VAT) that went to quarry material and haulage
    const rawSharePct = dm.salesSum.grossExVat > 0 ? Math.round((dm.rawSum.totalCost / dm.salesSum.grossExVat) * 100) : null;
    const kMoney = v => (Math.abs(Number(v) || 0) >= 10000 ? fmtUSDk(v) : fmtUSD(v, 0));
    // The cash card is the one place the day's In and Out are shown, so it gives them to the dollar while they fit.
    const cashKpiMoney = v => (Math.abs(Number(v) || 0) >= 100000 ? fmtUSDk(v) : fmtUSD(v, 0));

    // "Needs Attention" strip: the few facts that explain the day, ranked by severity. Deterministic, no AI.
    const attChip = (tone, icon, label, value, attr, tip) =>
      `<button type="button" class="dops-att-chip ${tone}" ${attr} data-ui-tip="${esc(tip)}">${ic(icon)}<span class="dops-att-lbl">${label}</span>${value !== '' ? `<bdi class="dops-att-val">${esc(value)}</bdi>` : ''}</button>`;
    const attChips = [];
    if (perms.canFullPnl && dm.salesSum.ttc > 0 && dm.operatingProfit < 0) {
      attChips.push(attChip('crit', 'warn', 'Day Loss', fmtUSD(dm.operatingProfit, 0), 'data-dops-open-drawer="costs"', 'Costs were higher than sales on this day. Click to see the cost breakdown.'));
    }
    if (perms.canBooks && dm.tillUsd !== null && Math.round(dm.tillUsd) < 0) {
      attChips.push(attChip('crit', 'cashflow', 'Till Negative', fmtUSD(dm.tillUsd, 0), 'data-dops-open-drawer="treasury"', 'The US dollar cash till is below zero as of this day. Click to review the cash movements.'));
    }
    if (salesVs7 != null && salesVs7 <= -25) {
      attChips.push(attChip('warn', 'sales', 'Sales Below Usual', `${salesVs7}%`, 'data-dops-open-drawer="sales"', 'Compared with the average of the last 7 active days'));
    }
    const excKinds = [
      [dm.belowAgreedLoads, 'Below Agreed Rate'],
      [dm.pendingExps.length, 'Awaiting Price'],
      [dm.openCritDefects.length, 'Critical Defects'],
      [dm.dayMalfs.length, 'Tank Variance'],
      [dm.absentCount, 'Absent']
    ].filter(k => k[0] > 0);
    const excLabel = excKinds.length === 1 ? excKinds[0][1] : 'Exceptions';
    const turnaroundCount = Number(dm.bottleneckCount || 0);
    const turnaroundThresh = Number(dm.bottleneckThresholdMin || 45);
    const ghostDigest = dm.ghostNightDigest || { flaggedCount: 0, pendingGraceCount: 0, flaggedExits: [], pendingGraceExits: [], graceHourStr: '11:00 AM' };
    const ghostFlagCount = Number(ghostDigest.flaggedCount || 0);
    const ghostGraceCount = Number(ghostDigest.pendingGraceCount || 0);
    const nightCash = dm.nightCashHandover || { hasCash: false, needsAttention: false, allVerified: false, totalUsd: 0, deltaUsd: 0 };
    const priorNightCash = dm.priorNightCashHandover || { hasCash: false, needsAttention: false, totalUsd: 0, deltaUsd: 0 };
    const canMarkNightCash = Boolean(ctx.nightCashApi && typeof ctx.nightCashApi.canMarkNightCashHandover === 'function' && ctx.nightCashApi.canMarkNightCashHandover());
    const canUndoNightCash = Boolean(ctx.nightCashApi && typeof ctx.nightCashApi.canUndoNightCashHandover === 'function' && ctx.nightCashApi.canUndoNightCashHandover());
    const canSeeNightCashAudit = Boolean(perms.canBooks && (canMarkNightCash || (ctx.nightCashApi && typeof ctx.nightCashApi.canViewNightCashAudit === 'function' && ctx.nightCashApi.canViewNightCashAudit())));
    const fmtNightMoney = (usd, lbp) => (Number(usd || 0) > 0.005 ? fmtUSD(usd, 0) : (Number(lbp || 0) > 0 && typeof ctx.fmtLBP === 'function' ? ctx.fmtLBP(lbp) : fmtUSD(0, 0)));
    const showNightCashAtt = Boolean(canSeeNightCashAudit && nightCash.needsAttention);
    const showPriorCashAtt = Boolean(canSeeNightCashAudit && !showNightCashAtt && priorNightCash.needsAttention);
    const hasAttention = attChips.length > 0 || dm.exceptionCount > 0 || turnaroundCount > 0 || ghostFlagCount > 0 || showNightCashAtt || showPriorCashAtt;

    // KPI 3: Expenses & Bills
    const topExpBill = dm.expenseBillRows[0] || null;
    const expDeltaBadge = dm.pendingExps.length > 0
      ? `<span class="dops-kpi-delta warn">${dm.pendingExps.length} Pending</span>`
      : `<span class="dops-kpi-delta ${dm.expCount > 0 ? 'neutral' : 'good'}">${fmtNum(dm.expCount)} ${dm.expCount === 1 ? 'bill' : 'bills'}</span>`;

    // KPI 4: Operating Profit %, with the "where the day's sales went" bar along the card's lower edge
    const pnlBarHtml = perms.canFullPnl ? renderDayPnlBarHtml(ctx, dm) : '';
    const profPctTxt = `${(dm.opMarginPct * 100).toFixed(1)}%`;
    const profDeltaCls = dm.operatingProfit < 0 ? 'crit' : 'good';

    // Legacy Deals value kept hidden for backward compatibility
    const dealsCountToday = dm.newPoliciesCount + dm.convItems.length + dm.loanEvents.length + dm.dayVatInvoices.length;
    const dealsValTxt = dealsCountToday > 0
      ? `${dm.newPoliciesCount} ${dm.newPoliciesCount === 1 ? 'Rule' : 'Rules'} · ${dm.convItems.length} FX`
      : `${dm.activeRulesUsed.length} ${dm.activeRulesUsed.length === 1 ? 'Rule' : 'Rules'} Used`;

    // Hover Popovers for all 6 KPI Cards. Rows carry `n` (the same figure averaged over the last active sales
    // days, dm.norm7) and `g` (this day's gap against it); `go` names the records a pinned or touch popover opens.
    const N7 = dm.norm7 ? dm.norm7.avg : null;
    const popNorm = dm.norm7 ? { label: normAvgLabel(dm.norm7.days), days: dm.norm7.days } : null;
    const nUsd = v => fmtUSD(v, 0);
    const nCnt = v => fmtNum(Math.round(Number(v) || 0));
    const withNorm = (row, nTxt, cur, avg, floor) => (N7 ? Object.assign(row, { n: nTxt, g: cur == null ? null : normGapPct(cur, avg, floor) }) : row);
    const salesMatDisplay = ctx.round2(Number(dm.salesSum.ttc || 0) - Number(dm.salesSum.transRev || 0));
    const salesPop = JSON.stringify({
      title: `Sales & Dispatch · ${fmtHumanDay(dm.targetDate)}`,
      badge: `${fmtNum(dm.salesSum.loads)} loads`,
      norm: popNorm,
      rows: [
        withNorm({ label: 'Total Sales Revenue', value: fmtUSD(dm.salesSum.ttc, 0), color: '#2356A8', isTotal: true, go: 'drawer:sales' }, N7 && nUsd(N7.salesTtc), dm.salesSum.ttc, N7 && N7.salesTtc, 50),
        withNorm({ label: 'Material vs Transport', value: `${fmtUSD(salesMatDisplay, 0)} + ${fmtUSD(dm.salesSum.transRev, 0)}`, color: '#4A90D9', go: 'drawer:sales' }, N7 && `${nUsd(N7.salesMat)} + ${nUsd(N7.salesTrans)}`, null),
        withNorm({ label: 'Cash vs Credit', value: `${fmtUSD(dm.salesSum.cashTtc, 0)} / ${fmtUSD(dm.salesSum.creditTtc, 0)}`, color: '#1F7A4C', go: 'drawer:sales' }, N7 && `${nUsd(N7.salesCash)} / ${nUsd(N7.salesCredit)}`, null),
        withNorm({ label: 'Delivery vs Pickup', value: `${dm.salesSum.deliveryLoads} Delivered · ${dm.salesSum.pickupLoads} Picked Up`, color: '#C0892F', go: 'drawer:sales' }, N7 && `${nCnt(N7.deliveryLoads)} · ${nCnt(N7.pickupLoads)}`, null),
        withNorm({ label: 'Clients · Average Price', value: `${fmtNum(dm.customerRows.length)} · ${fmtUSD(dm.salesSum.avgPriceTtc, 1)}/m³`, color: '#7A889B', go: 'drawer:sales' }, N7 && `${nCnt(N7.clients)} · ${fmtUSD(N7.avgPriceTtc, 1)}/m³`, null)
      ],
      footer: dm.ahSalesCount > 0 ? `Includes ${dm.ahSalesCount} Yesterday After-Hours sales · Click to inspect` : 'Click to inspect sales dispatches'
    });

    const rawPop = JSON.stringify({
      title: `Material, Transport & Pricing · ${fmtHumanDay(dm.targetDate)}`,
      badge: `${fmtNum(dm.rawSum.loads)} loads`,
      norm: popNorm,
      rows: [
        withNorm({ label: 'Total Material & Transport', value: fmtUSD(dm.rawSum.totalCost, 0), color: '#C0892F', isTotal: true, go: 'drawer:raw' }, N7 && nUsd(N7.rawTotal), dm.rawSum.totalCost, N7 && N7.rawTotal, 50),
        withNorm({ label: 'Raw Material Cost', value: fmtUSD(dm.rawSum.matCost, 0), color: '#2356A8', go: 'drawer:raw' }, N7 && nUsd(N7.rawMat), dm.rawSum.matCost, N7 && N7.rawMat, 50),
        withNorm({ label: 'Third-Party Transport', value: fmtUSD(dm.rawSum.haulCost, 0), color: '#4A90D9', go: 'drawer:raw' }, N7 && nUsd(N7.rawHaul), dm.rawSum.haulCost, N7 && N7.rawHaul, 50),
        { label: 'Rate Compliance', value: `${dm.agreedSalesLoads}/${dm.salesSum.loads} Agreed · ${dm.belowAgreedLoads} Below`, color: dm.belowAgreedLoads > 0 ? '#C8333B' : '#1F7A4C', go: 'drawer:sales' }
      ],
      footer: 'Click to inspect material & transport receipts'
    });

    const trSum = dm.transportSummary || { billedRev: 0, rawHaulCost: 0, expTransportCost: 0, ownFleetTrips: 0, thirdPartyTrips: 0, totalOutlay: 0, netSpread: 0, driverTripOtPay: null };
    const transOutlayDisplay = perms.canExp ? trSum.totalOutlay : trSum.rawHaulCost;
    const transPop = JSON.stringify({
      title: `Transportation & Haulage · ${fmtHumanDay(dm.targetDate)}`,
      badge: `${fmtNum(dm.companyFleetTrips + dm.haulerTrips)} trips`,
      rows: [
        { label: 'Haulage Outlay', value: fmtUSD(transOutlayDisplay, 0), color: '#0F766E', isTotal: true, go: 'drawer:raw' },
        { label: 'Quarry Haulage Cost', value: fmtUSD(trSum.rawHaulCost, 0), color: '#C0892F', go: 'drawer:raw' },
        perms.canExp ? { label: 'Haulage & Freight Bills', value: fmtUSD(trSum.expTransportCost, 0), color: '#C96A22', go: 'drawer:expenses' } : null,
        { label: 'Delivery Billed to Clients', value: fmtUSD(trSum.billedRev, 0), color: '#2356A8', go: 'drawer:sales' },
        (perms.canPayroll && trSum.driverTripOtPay != null) ? { label: 'Own-Fleet Night Driver OT', value: fmtUSD(trSum.driverTripOtPay, 0), color: '#7A889B', go: 'drawer:team' } : null
      ].filter(Boolean),
      footer: 'Click to open Transportation lens in Panel 2'
    });

    const expPop = JSON.stringify(perms.canExp ? {
      title: `Expenses & Stock Bills · ${fmtHumanDay(dm.targetDate)}`,
      badge: `${fmtNum(dm.expCount)} bills`,
      norm: popNorm,
      rows: [
        withNorm({ label: 'Total Expenses', value: fmtUSD(dm.expTotal, 0), color: '#C96A22', isTotal: true, go: 'drawer:expenses' }, N7 && nUsd(N7.expTotal), dm.expTotal, N7 && N7.expTotal, 50),
        withNorm({ label: 'Cash vs Credit Bills', value: `${fmtUSD(dm.cashExp, 0)} Cash · ${fmtUSD(dm.creditExp, 0)} Credit`, color: '#2356A8', go: 'drawer:expenses' }, N7 && `${nUsd(N7.expCash)} · ${nUsd(N7.expCredit)}`, null),
        { label: 'Largest Expense Today', value: topExpBill ? `${topExpBill.supplier}: ${fmtUSD(topExpBill.amount != null ? topExpBill.amount : topExpBill.total, 0)}` : 'None', color: '#C8333B', go: 'drawer:expenses' },
        withNorm({ label: 'Warehouse & Stock Items', value: `${fmtNum(dm.dayExpItems.length)} item lines`, color: '#1F7A4C', go: 'drawer:expenses' }, N7 && nCnt(N7.expItemLines), dm.dayExpItems.length, N7 && N7.expItemLines, 1)
      ],
      footer: 'Click to inspect expense bills & stock purchases'
    } : {
      title: `Expenses & Stock Bills · ${fmtHumanDay(dm.targetDate)}`,
      badge: 'Restricted',
      rows: [{ label: 'Expenses & Bills', value: 'Restricted', color: '#64748B', isTotal: true }],
      footer: 'Books Restricted'
    });

    const profPop = JSON.stringify(perms.canFullPnl ? {
      title: `Day Operating P&L · ${fmtHumanDay(dm.targetDate)}`,
      badge: profPctTxt,
      badgeTone: dm.operatingProfit >= 0 ? 'good' : 'crit',
      norm: popNorm,
      rows: [
        withNorm({ label: 'Sales Revenue (Ex-VAT)', value: fmtUSD(dm.salesSum.grossExVat, 0), color: '#2356A8', go: 'drawer:sales' }, N7 && nUsd(N7.salesExVat), dm.salesSum.grossExVat, N7 && N7.salesExVat, 50),
        withNorm({ label: 'Less Material & Transport', value: `-${fmtUSD(dm.rawSum.totalCost, 0)}`, color: '#C0892F', go: 'drawer:raw' }, N7 && `-${nUsd(N7.rawTotal)}`, dm.rawSum.totalCost, N7 && N7.rawTotal, 50),
        withNorm({ label: 'After Material & Transport', value: fmtUSD(ctx.round2(Number(dm.salesSum.grossExVat || 0) - Number(dm.rawSum.totalCost || 0)), 0), color: '#4A90D9' }, N7 && nUsd(N7.afterRaw), ctx.round2(Number(dm.salesSum.grossExVat || 0) - Number(dm.rawSum.totalCost || 0)), N7 && N7.afterRaw, 50),
        withNorm({ label: 'Less Expenses & Payroll', value: `-${fmtUSD(dm.expExVat + dm.salariesPaid + dm.salesSum.commUsd, 0)}`, color: '#C96A22', go: 'drawer:costs' }, N7 && `-${nUsd(N7.costsBelowRaw)}`, dm.expExVat + dm.salariesPaid + dm.salesSum.commUsd, N7 && N7.costsBelowRaw, 50),
        withNorm({ label: 'Day Operating Profit', value: fmtUSD(dm.operatingProfit, 0), color: dm.operatingProfit >= 0 ? '#1F7A4C' : '#C8333B', isTotal: true, go: 'drawer:costs' }, N7 && nUsd(N7.operatingProfit), dm.operatingProfit, N7 && N7.operatingProfit, 50)
      ],
      footer: N7 ? 'Click to inspect expense bills & stock purchases' : `7-day active average: ${fmtUSD(dm.avg7Profit, 0)}/day`
    } : {
      title: `Day Operating P&L · ${fmtHumanDay(dm.targetDate)}`,
      badge: 'Restricted',
      rows: [{ label: 'Day Operating Profit', value: 'Restricted', color: '#64748B', isTotal: true }],
      footer: 'Books Restricted'
    });

    const cashPop = JSON.stringify(perms.canBooks ? {
      title: `Treasury & External Cash · ${fmtHumanDay(dm.targetDate)}`,
      badge: dm.netCashFlow >= 0 ? 'Net Inflow' : 'Net Outflow',
      badgeTone: dm.netCashFlow >= 0 ? 'good' : 'warn',
      norm: popNorm,
      rows: [
        withNorm({ label: 'Cash Sales + Customer Receipts', value: `+${fmtUSD(dm.salesSum.cashNet + dm.arCollected, 0)}`, color: '#1F7A4C', go: 'drawer:treasury' }, N7 && `+${nUsd(N7.cashSalesReceipts)}`, dm.salesSum.cashNet + dm.arCollected, N7 && N7.cashSalesReceipts, 50),
        withNorm({ label: 'External In / Out', value: `+${fmtUSD(dm.extInEq, 0)} / -${fmtUSD(dm.extOutEq, 0)}`, color: '#1E9E8A', go: 'drawer:treasury' }, N7 && `+${nUsd(N7.extIn)} / -${nUsd(N7.extOut)}`, null),
        withNorm({ label: 'Supplier Payments + Cash Expenses + Salaries', value: `-${fmtUSD(dm.apPaid + dm.cashExp + dm.salariesPaid, 0)}`, color: '#C96A22', go: 'drawer:treasury' }, N7 && `-${nUsd(N7.paidOut)}`, dm.apPaid + dm.cashExp + dm.salariesPaid, N7 && N7.paidOut, 50),
        withNorm({ label: 'Net Day Cash Flow', value: `${dm.netCashFlow >= 0 ? '+' : ''}${fmtUSD(dm.netCashFlow, 0)}`, color: '#2356A8', isTotal: true, go: 'drawer:treasury' }, N7 && `${N7.netCashFlow >= 0 ? '+' : ''}${nUsd(N7.netCashFlow)}`, dm.netCashFlow, N7 && N7.netCashFlow, 50)
      ],
      footer: dm.tillUsd === null ? 'Closing Till: Not Tracked Yet' : `Closing Till${dm.tillIsDated ? ` (${fmtShortDay(dm.targetDate)})` : ''}: ${fmtUSD(dm.tillUsd, 0)}${dm.tillLbp ? ' + ' + fmtCompactLbp(dm.tillLbp) : ''}`
    } : {
      title: `Treasury & External Cash · ${fmtHumanDay(dm.targetDate)}`,
      badge: 'Restricted',
      rows: [{ label: 'Closing Cash Till', value: 'Restricted', color: '#64748B', isTotal: true }],
      footer: 'Books Restricted'
    });

    const plantPop = JSON.stringify({
      title: `Plant, Diesel & Workforce · ${fmtHumanDay(dm.targetDate)}`,
      badge: `${fmtNum(dm.activeTrucksCount)} units · ${fmtNum(dm.activeStaffCount)} staff`,
      norm: popNorm,
      rows: [
        withNorm({ label: 'Diesel Issued Today', value: `${fmtNum(dm.dieselIssuedL, 0)} L (${fmtNum(dm.dayFuels.length)} fills)`, color: '#2356A8', isTotal: true, go: 'drawer:fuel_maint' }, N7 && `${fmtNum(N7.dieselIssuedL, 0)} L`, dm.dieselIssuedL, N7 && N7.dieselIssuedL, 20),
        { label: 'WTC Closing Diesel Tank', value: dm.closingTankL != null ? `${fmtNum(dm.closingTankL, 0)} L` : 'N/A', color: '#1F7A4C', go: 'drawer:fuel_maint' },
        withNorm({ label: 'Overtime Logged', value: `+${dm.attOtHours.toFixed(1)}h (${fmtNum(dm.attOtStaffCount)} staff · ${fmtNum(dm.salesSum.otLoads)} overtime loads)`, color: '#C0892F', go: 'drawer:team' }, N7 && `+${Number(N7.otHours || 0).toFixed(1)}h`, dm.attOtHours, N7 && N7.otHours, 1),
        withNorm({ label: 'Fleet Dispatch Split', value: `${fmtNum(dm.companyFleetTrips)} Own · ${fmtNum(dm.haulerTrips)} External Hauler`, color: '#4A90D9', go: 'drawer:fuel_maint' }, N7 && `${nCnt(N7.ownTrips)} · ${nCnt(N7.haulerTrips)}`, null)
      ],
      footer: 'Click to inspect diesel, fleet & attendance'
    });

    const ahBtnTip = dm.ahAvailableCount > 0
      ? `Includes ${dm.ahSalesCount} Sales & ${dm.ahRawCount} Raw tickets from ${fmtShortDay(dm.yestDate)} logged via Yesterday's After-Hours after accountants left`
      : `Includes Sales & Raw tickets from ${fmtShortDay(dm.yestDate)} logged via Yesterday's After-Hours (0 logged for ${fmtShortDay(dm.yestDate)})`;

    const repBtnTip = dm.repShiftedCount > 0
      ? `${dm.repShiftedCount} entries transacted on ${fmtDmy(dm.targetDate)} carry a different Reporting Date. Click to filter all 6 panels to shifted entries.`
      : `0 entries on ${fmtDmy(dm.targetDate)} have a shifted Reporting Date.`;

    // Domain counts for Discrete Drawer chips (filtered by seat permissions)
    const cntStream = k => filterDrawerRows(dm, k, '', perms).length;
    const ahCnt = cntStream('after_hours');
    const repShiftStreamCnt = cntStream('rep_shifted');
    const turnaroundStreamCnt = cntStream('turnaround');

    // Multi-Entity BU Attribution Strip when viewing All Group
    const buStripHtml = (!isSingleCo && dm.entityRows && dm.entityRows.length > 1)
      ? `<div class="dops-bu-strip" id="dopsBuStrip" aria-label="Business Unit Attribution">
          <span class="dops-bu-lead">${perms.canFullPnl ? 'Sales and Profit by Company' : 'Sales by Company'}</span>
          ${dm.entityRows.map(r => {
            const active = r.salesTtc > 0 || (perms.canExp && r.outlay > 0) || r.salesLoads > 0 || r.rawLoads > 0 || (perms.canBooks && r.netCash !== 0);
            const tipTxt = perms.canFullPnl
              ? `Filter Daily Operations to ${esc(r.name)}: Sales ${fmtUSD(r.salesTtc, 0)} · Outlay ${fmtUSD(r.outlay, 0)} · Op Profit ${fmtUSD(r.opProfit, 0)}`
              : `Filter Daily Operations to ${esc(r.name)}: Sales ${fmtUSD(r.salesTtc, 0)}`;
            return `<button type="button" class="dops-bu-pill${active ? ' is-active' : ' is-idle'}" data-jump-co="${esc(r.key)}" data-ui-tip="${tipTxt}">
              ${coBadge(r.name)}
              <span class="dops-bu-val">${fmtUSD(r.salesTtc, 0)}</span>
              ${active && perms.canFullPnl ? `<span class="dops-bu-prof ${r.opProfit >= 0 ? 'pos' : 'neg'}">${r.opProfit >= 0 ? '+' : ''}${fmtUSD(r.opProfit, 0)}</span>` : ''}
            </button>`;
          }).join('')}
        </div>`
      : '';

    const nightBtnTip = `Filter all panels to off-hours operations outside ${dm.daytimeWin.shiftName} (${dm.daytimeWin.rangeLabel}, Night ${dm.daytimeWin.nightLabel})`;
    const isOffScope = dm.shiftScope === 'off_hours';
    const rawMatBought = ctx.round2(dm.rawSum.totalCost - dm.rawSum.haulCost);
    const rawMatUnitPrice = dm.rawSum.m3 > 0 ? `${fmtUSD(ctx.round2(rawMatBought / dm.rawSum.m3), 1)}/m³` : '$0';

    return `
      <div class="dops-stage" id="dailyOpsStage" data-dops-industry="Manufacturing" data-target-date="${esc(dm.targetDate)}" data-include-ah="${dm.includeAh ? '1' : '0'}" data-shift-scope="${esc(dm.shiftScope)}">
        <!-- BAND 1: EXECUTIVE DAY, BU ATTRIBUTION, SPOTLIGHT FILTER, REP-DATE SHIFT & DISCRETE RECORDS BAR -->
        <div class="dops-bar" id="dopsHeaderBar">
          <div class="dops-bar-left">
            <div class="dops-title-group">
              <h1 class="dops-page-title cockpit-title sr-only">Daily Operations</h1>
              <span class="dops-active-date-lbl" id="dopsActiveDateLabel">${esc(fmtHumanDay(dm.targetDate))}</span>
              <div class="dops-day-nav" role="group" aria-label="Step Operating Day">
                <button type="button" class="dops-step-btn" id="dopsPrevDayBtn" ${dm.prevDate ? `data-dops-pick-date="${esc(dm.prevDate)}"` : 'disabled'} aria-label="Previous Day">&lsaquo;</button>
                <input type="date" id="dopsDateInput" class="dops-date-input" min="${esc(ctx.MIN_DATE)}" max="${esc(ctx.MAX_DATE)}" value="${esc(dm.targetDate)}" aria-label="Operating Transaction Date">
                <button type="button" class="dops-step-btn" id="dopsNextDayBtn" ${dm.nextDate ? `data-dops-pick-date="${esc(dm.nextDate)}"` : 'disabled'} aria-label="Next Day">&rsaquo;</button>
              </div>
              <div class="dops-quick-pills" role="group" aria-label="Quick Day Presets">
                <button type="button" class="dops-qpill${dm.targetDate === today ? ' active' : ''}" data-dops-pick-date="${esc(today)}">Today</button>
                <button type="button" class="dops-qpill${dm.targetDate === yestWall ? ' active' : ''}" data-dops-pick-date="${esc(yestWall)}">Yesterday</button>
                ${dm.idx.latestOpDate && dm.idx.latestOpDate !== today && dm.idx.latestOpDate !== yestWall ? `<button type="button" class="dops-qpill${dm.targetDate === dm.idx.latestOpDate ? ' active' : ''}" data-dops-pick-date="${esc(dm.idx.latestOpDate)}">Latest (${esc(fmtShortDay(dm.idx.latestOpDate))})</button>` : ''}
              </div>
              <span class="dops-basis-tag is-quiet" id="dopsTxBasisBadge" data-ui-tip="Always anchored to physical Transaction Date regardless of whether the global system filter is set to Reporting Date or Transaction Date.">${ic('lock')} <span>Tx Date<span class="dops-basis-long"> Basis</span></span></span>
              ${buStripHtml}
            </div>
          </div>

          <div class="dops-bar-controls">
            <div class="dops-att-strip" id="dopsAttentionStrip" role="group" aria-label="Needs Attention">
              ${hasAttention ? `<span class="dops-att-lead">Needs Attention</span>` : `<span class="dops-att-chip good is-static">${ic('check_circle')}<span class="dops-att-lbl">All Clear</span></span>`}
              ${attChips.join('')}
              ${dm.exceptionCount > 0 || qFilter === 'exceptions' ? `
                <button type="button" class="dops-att-chip warn dops-filter-pill exc${qFilter === 'exceptions' ? ' active' : ''}" id="dopsExcFilterBtn" data-dops-qfilter="exceptions" aria-pressed="${qFilter === 'exceptions' ? 'true' : 'false'}" data-ui-tip="Filter all 6 panels to actionable exceptions (${dm.exceptionCount}: below-rate dispatches, pending prices, tank variances, critical defects, or absences)">
                  ${ic('warn')}
                  <span class="dops-att-lbl">${excLabel}</span>
                  <span class="dops-fp-cnt">${fmtNum(dm.exceptionCount)}</span>
                </button>
              ` : ''}
              ${turnaroundCount > 0 || qFilter === 'turnaround' ? `
                <button type="button" class="dops-att-chip warn dops-filter-pill turnaround${qFilter === 'turnaround' ? ' active' : ''}" id="dopsTurnaroundBtn" data-dops-qfilter="turnaround" aria-pressed="${qFilter === 'turnaround' ? 'true' : 'false'}" data-ui-tip="Filter panels to geofenced site stops exceeding ${fmtNum(turnaroundThresh, 0)} minutes">
                  ${ic('clock')}
                  <span class="dops-att-lbl">Site Wait &gt; ${fmtNum(turnaroundThresh, 0)}m</span>
                  <span class="dops-fp-cnt">${fmtNum(turnaroundCount)}</span>
                </button>
              ` : ''}
              ${ghostFlagCount > 0 || qFilter === 'ghost_night' ? `
                <button type="button" class="dops-att-chip crit dops-filter-pill${qFilter === 'ghost_night' ? ' active' : ''}" id="dopsGhostNightBtn" data-night-cash-jump="ghost" aria-pressed="${qFilter === 'ghost_night' ? 'true' : 'false'}" data-ui-tip="Tracked GPS fleet exits during Off-Hours past ${esc(ghostDigest.graceHourStr || '11:00 AM')} cutoff with no paired load ticket">
                  ${ic('truck')}
                  <span class="dops-att-lbl">Ghost Night</span>
                  <span class="dops-fp-cnt">${fmtNum(ghostFlagCount)}</span>
                </button>
              ` : ''}
              ${showNightCashAtt ? `
                <button type="button" class="dops-att-chip warn dops-filter-pill" id="dopsCashHandoverAttBtn" data-night-cash-jump="cash" data-ui-tip="Off-hours cash at gate remains unverified after 10:00 AM Beirut. Click to review and mark handed over.">
                  ${ic('cashflow')}
                  <span class="dops-att-lbl">Night Cash Pending</span>
                  <span class="dops-fp-cnt">${nightCash.anyDeltaAfterCheck ? fmtNightMoney(nightCash.deltaUsd, nightCash.deltaLbp) : fmtNightMoney(nightCash.totalUsd, nightCash.totalLbp)}</span>
                </button>
              ` : ''}
              ${showPriorCashAtt ? `
                <button type="button" class="dops-att-chip warn dops-filter-pill" id="dopsPriorNightCashAttBtn" data-night-cash-jump="prior_cash" data-night-date="${esc(dm.yestDate || '')}" data-ui-tip="Prior night off-hours cash remains unverified after 10:00 AM Beirut. Click to open ${esc(fmtShortDay(dm.yestDate || ''))} Off-Hours.">
                  ${ic('cashflow')}
                  <span class="dops-att-lbl">Prior Night Cash</span>
                  <span class="dops-fp-cnt">${priorNightCash.anyDeltaAfterCheck ? fmtNightMoney(priorNightCash.deltaUsd, priorNightCash.deltaLbp) : fmtNightMoney(priorNightCash.totalUsd, priorNightCash.totalLbp)}</span>
                </button>
              ` : ''}
              ${dm.repShiftedCount > 0 || qFilter === 'rep_shifted' ? `
                <button type="button" class="dops-att-chip info dops-filter-pill rep-shift${qFilter === 'rep_shifted' ? ' active' : ''}${dm.repShiftedCount > 0 ? ' has-items' : ''}" id="dopsRepShiftBtn" data-dops-qfilter="rep_shifted" aria-pressed="${qFilter === 'rep_shifted' ? 'true' : 'false'}" data-ui-tip="${esc(repBtnTip)}">
                  ${ic('rep_shift')}
                  <span class="dops-att-lbl">Booked to Another Day</span>
                  <span class="dops-fp-cnt">${fmtNum(dm.repShiftedCount)}</span>
                </button>
              ` : ''}
            </div>

            <div class="dops-qsearch-wrap${qSearch ? ' has-val' : ''}" id="dopsQuickSearchWrap">
              <span class="dops-qsearch-ico" aria-hidden="true">${ic('search')}</span>
              <input type="search" id="dopsQuickSearchInput" class="dops-qsearch-input" placeholder="Filter day..." value="${esc(qSearch)}" autocomplete="off" aria-label="Spotlight filter across all 6 panels">
              <button type="button" class="dops-qsearch-clear" id="dopsQuickSearchClear" aria-label="Clear filter"${qSearch ? '' : ' hidden'}>&times;</button>
            </div>

            <div class="dops-shift-scope-wrap" role="group" aria-label="Shift Scope">
              <div class="dops-shift-scope-bar" id="dopsShiftScopeBar">
                <button type="button" class="dops-shift-btn${dm.shiftScope === 'all' ? ' active' : ''}" id="dopsShiftAllBtn" data-dops-shift-scope="all" aria-pressed="${dm.shiftScope === 'all' ? 'true' : 'false'}" data-ui-tip="Show all 24h day and off-hours entries">All Hours</button>
                <button type="button" class="dops-shift-btn${dm.shiftScope === 'day' ? ' active' : ''}" id="dopsShiftDayBtn" data-dops-shift-scope="day" aria-pressed="${dm.shiftScope === 'day' ? 'true' : 'false'}" data-ui-tip="Filter all panels to ${esc(dm.daytimeWin.shiftName)} (${esc(dm.daytimeWin.rangeLabel)})">Day Shift</button>
                <button type="button" class="dops-nightops-btn dops-shift-btn${dm.shiftScope === 'off_hours' ? ' active' : ''}${dm.nightOpsCount > 0 ? ' has-items' : ' is-zero'}" id="dopsNightOpsBtn" data-dops-shift-scope="off_hours" aria-pressed="${dm.shiftScope === 'off_hours' ? 'true' : 'false'}" data-ui-tip="${esc(nightBtnTip)}">
                  ${ic('moon')}
                  <span class="dops-nightops-lbl"><span>Off-Hours</span> (<span class="mono" data-no-i18n="1">${esc(dm.daytimeWin.nightLabel)}</span>)</span>
                  <span class="dops-ah-count${dm.nightOpsCount > 0 ? ' has-items' : ''}" id="dopsNightOpsCount">${fmtNum(dm.nightOpsCount)}</span>
                </button>
              </div>
              <button type="button" class="dops-afterhours-btn is-compact${dm.includeAh ? ' active' : ''}${dm.ahAvailableCount > 0 ? '' : ' is-zero'}" id="dopsAfterHoursBtn" aria-pressed="${dm.includeAh ? 'true' : 'false'}" data-ui-tip="${esc(ahBtnTip)}">
                ${ic('moon')}
                <span class="dops-ah-lbl">After-Hours</span>
                <span class="dops-ah-count${dm.ahAvailableCount > 0 ? ' has-items' : ''}" id="dopsAfterHoursCount">${dm.ahAvailableCount > 0 ? `+${fmtNum(dm.ahAvailableCount)} · ${fmtUSDk(dm.ahAvailableUsd)}` : '0'}</span>
              </button>
            </div>

            <button type="button" class="dops-handover-btn" id="dopsHandoverBriefBtn" data-dops-handover="1" aria-expanded="false" aria-label="Shift Handover" data-ui-tip="Open Shift Handover Brief: yesterday-vs-today variance, cash and credit intake, Day P&L bridge, shift priorities, and manager WhatsApp summary">
              ${ic('sparkles')}
              <span class="dops-handover-lbl">Shift Handover</span>
            </button>

            <button type="button" class="dops-handover-btn dops-close-digest-btn" id="dopsCloseDigestBtn" data-dops-close-digest="1" aria-expanded="false" aria-label="Close-of-Day Digest" data-ui-tip="Configure Close-of-Day Needs Attention Web Push & 1-tap WhatsApp summary">
              ${ic('bell')}
              <span class="dops-close-digest-lbl">Close Digest</span>
            </button>

            <button type="button" class="dops-briefing-btn" id="dopsBriefingBtn" data-dops-briefing="1" aria-pressed="false" aria-label="Listen to Daily Briefing" data-ui-tip="Play a spoken morning standup of the selected day's revenue, cash till, and top shift handover priorities">
              ${ic('audio')}
              <span class="dops-brief-lbl">Listen to Daily Briefing</span>
            </button>

            <button type="button" class="dops-records-trigger" id="dopsOpenRecordsBtn" data-dops-open-drawer="all" data-ui-tip="Open discrete Day Records Drawer to search and inspect individual entries across all tables.">
              ${ic('ledger')}
              <span class="dops-rec-lbl">Records</span>
              <span class="dops-records-trigger-cnt" id="dopsTotalRecordsCount">${fmtNum(filterDrawerRows(dm, 'all', '', perms).length)}</span>
            </button>
          </div>
        </div>

        <!-- BAND 2: 6-PILLAR CEO EXECUTIVE SCORECARD -->
        <section class="dops-kpis" id="dopsKpiGrid" aria-label="Daily Shareholder Scorecard">
          <div class="dops-kpi accent-sales" data-dops-open-drawer="sales" data-chart-pop="${esc(salesPop)}" role="button" tabindex="0">
            <div class="dops-kpi-top">
              <span class="dops-kpi-lbl">${isOffScope ? 'Off-Hours Sales' : 'Sales'}</span>
              ${salesDeltaBadge}
            </div>
            <div class="dops-kpi-val-row">
              <span class="dops-kpi-val" id="dopsKpiSalesVal">${fmtUSD(dm.salesSum.ttc, 0)}</span>
              <span class="dops-kpi-unit">${fmtNum(dm.salesSum.loads)} loads · ${fmtNum(dm.salesSum.m3, 0)} m³</span>
            </div>
            <div class="dops-kpi-sub">
              ${dm.includeAh && dm.salesAhSum.count > 0
                ? `<span class="dops-kpi-ah">${ic('moon')} +${fmtUSD(dm.salesAhSum.ttc, 0)} (${dm.salesAhSum.loads})</span> · Today <b>${fmtUSD(dm.salesTodayOnly.ttc, 0)}</b>`
                : `Cash <b>${kMoney(dm.salesSum.cashTtc)}</b> · Credit <b>${kMoney(dm.salesSum.creditTtc)}</b>`}
            </div>
          </div>

          ${isOffScope ? `
          <div class="dops-kpi accent-raw" data-dops-open-drawer="raw" data-chart-pop="${esc(rawPop)}" role="button" tabindex="0">
            <div class="dops-kpi-top">
              <span class="dops-kpi-lbl">Raw Bought</span>
              <span class="dops-kpi-delta neutral">${fmtNum(dm.rawSum.tons, 0)} t</span>
            </div>
            <div class="dops-kpi-val-row">
              <span class="dops-kpi-val" id="dopsKpiRawVal">${fmtUSD(rawMatBought, 0)}</span>
              <span class="dops-kpi-unit">${fmtNum(dm.rawSum.loads)} loads · ${fmtNum(dm.rawSum.m3, 0)} m³</span>
            </div>
            <div class="dops-kpi-sub">
              Quarries <b>${fmtNum(dm.quarryGroupRows.length)}</b> · Avg <b>${esc(rawMatUnitPrice)}</b>
            </div>
          </div>

          <div class="dops-kpi accent-trans" data-dops-lens="deals:transport" data-chart-pop="${esc(transPop)}" role="button" tabindex="0">
            <div class="dops-kpi-top">
              <span class="dops-kpi-lbl">Transportation</span>
              <span class="dops-kpi-delta ${trSum.billedRev > 0 ? 'good' : 'neutral'}">Billed <b>${kMoney(trSum.billedRev)}</b></span>
            </div>
            <div class="dops-kpi-val-row">
              <span class="dops-kpi-val" id="dopsKpiTransVal">${fmtUSD(transOutlayDisplay, 0)}</span>
              <span class="dops-kpi-unit">Own <b>${fmtNum(trSum.ownFleetTrips)}</b> · Haulers <b>${fmtNum(trSum.thirdPartyTrips)}</b></span>
              <span id="dopsKpiExpVal" hidden>${perms.canExp ? fmtUSD(dm.expTotal, 0) : 'Restricted'}</span>
              <span id="dopsKpiDealsVal" hidden>${esc(dealsValTxt)}</span>
            </div>
            <div class="dops-kpi-sub">
              Quarry Haul <b>${kMoney(dm.rawSum.haulCost)}</b>${perms.canExp && trSum.expTransportCost > 0 ? ` · Bills <b>${kMoney(trSum.expTransportCost)}</b>` : (perms.canPayroll && trSum.driverTripOtPay != null ? ` · Driver OT <b>${kMoney(trSum.driverTripOtPay)}</b>` : '')}
            </div>
          </div>

          <div class="dops-kpi accent-profit${perms.canFullPnl && dm.operatingProfit < 0 ? ' is-neg' : ''}${pnlBarHtml ? ' has-pnl-bar' : ''}" data-dops-lens="exp:costs" data-chart-pop="${esc(profPop)}" role="button" tabindex="0">
            ${pnlBarHtml}
            <div class="dops-kpi-top">
              <span class="dops-kpi-lbl">Off-Hours Margin</span>
              ${perms.canFullPnl
                ? `<span class="dops-kpi-delta ${profDeltaCls}" data-ui-tip="Operating profit as a share of the day's sales before VAT"><span>Margin</span> ${esc(profPctTxt)}</span>`
                : '<span class="dops-kpi-delta neutral">Books Restricted</span>'}
            </div>
            <div class="dops-kpi-val-row">
              <span class="dops-kpi-val ${perms.canFullPnl && dm.operatingProfit < 0 ? 'crit' : ''}" id="dopsKpiProfitVal">${perms.canFullPnl ? fmtUSD(dm.operatingProfit, 0) : 'Restricted'}</span>
              <span class="dops-kpi-unit">${perms.canFullPnl ? `<span>After All Costs</span>` : 'Books Restricted'}</span>
            </div>
            <div class="dops-kpi-sub">
              ${perms.canFullPnl ? `Gross <b>${kMoney(dm.grossMargin)}</b> · Bills <b>${kMoney(dm.expExVat)}</b>` : 'Books Restricted'}
            </div>
          </div>

          <div class="dops-kpi accent-cash" data-dops-lens="treasury:bridge" data-chart-pop="${esc(cashPop)}" role="button" tabindex="0">
            <div class="dops-kpi-top">
              <span class="dops-kpi-lbl">Cash at Gate</span>
              <span class="dops-kpi-delta ${perms.canBooks ? (dm.netCashFlow > 0 ? 'good' : (dm.netCashFlow < 0 ? 'warn' : 'neutral')) : 'neutral'}">${perms.canBooks ? `${fmtNum(dm.salesSum.loads)} loads` : 'Books Restricted'}</span>
            </div>
            <div class="dops-kpi-val-row">
              <span class="dops-kpi-val" id="dopsKpiCashVal">${perms.canBooks ? fmtUSD(dm.salesSum.cashTtc, 0) : 'Restricted'}</span>
              <span class="dops-kpi-unit">${perms.canBooks ? `Credit <b>${kMoney(dm.salesSum.creditTtc)}</b>` : 'Books Restricted'}</span>
            </div>
            <div class="dops-kpi-sub">
              ${perms.canBooks ? `Net Cash <b>${cashKpiMoney(dm.netCashFlow)}</b> · Bills <b>${kMoney(dm.cashExp)}</b>` : 'Books Restricted'}
            </div>
            ${(canSeeNightCashAudit && nightCash.hasCash) ? `
              <div class="dops-cash-ho-row" id="dopsCashHoRow">
                ${nightCash.allVerified
                  ? `<span class="dops-cash-ho-badge is-ok" id="dopsCashHandedBadge" data-ui-tip="${esc(nightCash.lastVerifiedBy ? `Verified by ${nightCash.lastVerifiedBy}` : 'Verified night cash handed over')}">${ic('check_circle')} <span>Cash Handed Over</span></span>${canUndoNightCash ? `<button type="button" class="dops-cash-ho-undo" id="dopsUndoCashHandedBtn" data-night-cash-undo="1" data-night-ind="Manufacturing" data-night-co="${esc(STATE.company)}" data-night-date="${esc(dm.targetDate)}">Undo</button>` : ''}`
                  : (nightCash.anyDeltaAfterCheck
                    ? `<span class="dops-cash-ho-badge is-warn"><span>+${fmtNightMoney(nightCash.deltaUsd, nightCash.deltaLbp)} Added Since Check</span></span>${canMarkNightCash ? `<button type="button" class="dops-cash-ho-btn" id="dopsMarkCashHandedBtn" data-night-cash-mark="1" data-night-ind="Manufacturing" data-night-co="${esc(STATE.company)}" data-night-date="${esc(dm.targetDate)}">Re-verify Cash</button>` : ''}`
                    : (canMarkNightCash
                      ? `<button type="button" class="dops-cash-ho-btn" id="dopsMarkCashHandedBtn" data-night-cash-mark="1" data-night-ind="Manufacturing" data-night-co="${esc(STATE.company)}" data-night-date="${esc(dm.targetDate)}">${ic('check_circle')} <span>Mark Cash Handed Over (${fmtNightMoney(nightCash.totalUsd, nightCash.totalLbp)})</span></button>`
                      : `<span class="dops-cash-ho-badge is-pending"><span>Handover Unverified (${fmtNightMoney(nightCash.totalUsd, nightCash.totalLbp)})</span></span>`))}
              </div>
            ` : ''}
          </div>

          <div class="dops-kpi accent-plant" data-dops-lens="fuel:units" data-chart-pop="${esc(plantPop)}" role="button" tabindex="0">
            <div class="dops-kpi-top">
              <span class="dops-kpi-lbl">Night Crew &amp; Fuel</span>
              <span class="dops-kpi-delta ${dm.openCritDefects.length > 0 ? 'crit' : (dm.absentCount > 0 ? 'warn' : 'neutral')}">${dm.openCritDefects.length > 0 ? `${dm.openCritDefects.length} Critical` : `${fmtNum(dm.activeStaffCount)} Staff`}</span>
            </div>
            <div class="dops-kpi-val-row">
              <span class="dops-kpi-val" id="dopsKpiPlantVal">${fmtNum(dm.activeTrucksCount)} Units</span>
              <span class="dops-kpi-unit"><span>Diesel</span> ${fmtNum(dm.dieselIssuedL, 0)} L</span>
            </div>
            <div class="dops-kpi-sub">
              Own <b>${fmtNum(dm.companyFleetTrips)}</b> · Haulers <b>${fmtNum(dm.haulerTrips)}</b>${dm.attOtHours > 0 ? ` · Overtime <b>+${dm.attOtHours.toFixed(0)}h</b>` : ''}
            </div>
          </div>
          ` : `
          <div class="dops-kpi accent-raw" data-dops-open-drawer="raw" data-chart-pop="${esc(rawPop)}" role="button" tabindex="0">
            <div class="dops-kpi-top">
              <span class="dops-kpi-lbl">Material &amp; Trans</span>
              ${dm.belowAgreedLoads > 0
                ? `<span class="dops-kpi-delta crit">${dm.belowAgreedLoads} Below Rate</span>`
                : (rawSharePct != null
                  ? `<span class="dops-kpi-delta ${rawSharePct > 60 ? 'warn' : 'neutral'}" data-ui-tip="Raw material and transport as a share of the day's sales before VAT">${rawSharePct}% <span>of sales</span></span>`
                  : `<span class="dops-kpi-delta neutral">${fmtNum(dm.rawSum.tons, 0)} t</span>`)}
            </div>
            <div class="dops-kpi-val-row">
              <span class="dops-kpi-val" id="dopsKpiRawVal">${fmtUSD(dm.rawSum.totalCost, 0)}</span>
              <span class="dops-kpi-unit">${fmtNum(dm.rawSum.loads)} loads · ${fmtNum(dm.rawSum.m3, 0)} m³</span>
            </div>
            <div class="dops-kpi-sub">
              Material <b>${kMoney(dm.rawSum.matCost)}</b> · <button type="button" class="dops-kpi-sub-link" data-dops-lens="deals:transport" data-ui-tip="Open Transportation breakdown in Panel 2"><span>Transport</span> <b>${kMoney(dm.rawSum.haulCost)}</b></button>
            </div>
          </div>

          <div class="dops-kpi accent-exp" ${perms.canExp ? 'data-dops-open-drawer="expenses"' : ''} data-chart-pop="${esc(expPop)}" role="button" tabindex="0">
            <div class="dops-kpi-top">
              <span class="dops-kpi-lbl">Expenses &amp; Bills</span>
              ${perms.canExp ? expDeltaBadge : '<span class="dops-kpi-delta neutral">Books Restricted</span>'}
            </div>
            <div class="dops-kpi-val-row">
              <span class="dops-kpi-val" id="dopsKpiExpVal">${perms.canExp ? fmtUSD(dm.expTotal, 0) : 'Restricted'}</span>
              <span class="dops-kpi-unit">${perms.canExp ? `${fmtNum(dm.dayExpItems.length)} items` : 'Books Restricted'}</span>
              <span id="dopsKpiDealsVal" hidden>${esc(dealsValTxt)}</span>
            </div>
            <div class="dops-kpi-sub">
              ${perms.canExp ? `Cash <b>${kMoney(dm.cashExp)}</b> · Credit <b>${kMoney(dm.creditExp)}</b>` : 'Books Restricted'}
            </div>
          </div>

          <div class="dops-kpi accent-profit${perms.canFullPnl && dm.operatingProfit < 0 ? ' is-neg' : ''}${pnlBarHtml ? ' has-pnl-bar' : ''}" data-dops-lens="exp:costs" data-chart-pop="${esc(profPop)}" role="button" tabindex="0">
            ${pnlBarHtml}
            <div class="dops-kpi-top">
              <span class="dops-kpi-lbl">Operating Profit</span>
              ${perms.canFullPnl
                ? `<span class="dops-kpi-delta ${profDeltaCls}" data-ui-tip="Operating profit as a share of the day's sales before VAT"><span>Margin</span> ${esc(profPctTxt)}</span>`
                : '<span class="dops-kpi-delta neutral">Books Restricted</span>'}
            </div>
            <div class="dops-kpi-val-row">
              <span class="dops-kpi-val ${perms.canFullPnl && dm.operatingProfit < 0 ? 'crit' : ''}" id="dopsKpiProfitVal">${perms.canFullPnl ? fmtUSD(dm.operatingProfit, 0) : 'Restricted'}</span>
              <span class="dops-kpi-unit">${perms.canFullPnl ? `<span>After All Costs</span>` : 'Books Restricted'}</span>
            </div>
            <div class="dops-kpi-sub">
              ${perms.canFullPnl
                ? (dm.avg7Profit ? `7-Day Average <b>${kMoney(dm.avg7Profit)}</b>` : `Sales Before VAT <b>${kMoney(dm.salesSum.grossExVat)}</b>`)
                : 'Books Restricted'}
            </div>
          </div>

          <div class="dops-kpi accent-cash" data-dops-lens="treasury:bridge" data-chart-pop="${esc(cashPop)}" role="button" tabindex="0">
            <div class="dops-kpi-top">
              <span class="dops-kpi-lbl">Treasury &amp; Cash</span>
              <span class="dops-kpi-delta ${perms.canBooks ? (dm.netCashFlow > 0 ? 'good' : (dm.netCashFlow < 0 ? 'warn' : 'neutral')) : 'neutral'}">${perms.canBooks ? (dm.netCashFlow > 0 ? 'Net In' : (dm.netCashFlow < 0 ? 'Net Out' : 'Even')) : 'Books Restricted'}</span>
            </div>
            <div class="dops-kpi-val-row">
              <span class="dops-kpi-val" id="dopsKpiCashVal">${perms.canBooks ? `${dm.netCashFlow > 0 ? '+' : ''}${fmtUSD(dm.netCashFlow, 0)}` : 'Restricted'}</span>
              <span class="dops-kpi-unit">${perms.canBooks ? (dm.tillUsd === null ? 'Till Untracked' : `Till <b${Math.round(dm.tillUsd) < 0 ? ' class="crit"' : ''}>${fmtUSD(dm.tillUsd, 0)}</b>`) : 'Books Restricted'}</span>
            </div>
            <div class="dops-kpi-sub">
              ${perms.canBooks ? `In <b>${cashKpiMoney(dm.cashInflow)}</b> · Out <b>${cashKpiMoney(dm.cashOutflow)}</b>` : 'Books Restricted'}
            </div>
          </div>

          <div class="dops-kpi accent-plant" data-dops-lens="fuel:units" data-chart-pop="${esc(plantPop)}" role="button" tabindex="0">
            <div class="dops-kpi-top">
              <span class="dops-kpi-lbl">Plant, Fuel &amp; Team</span>
              <span class="dops-kpi-delta ${dm.openCritDefects.length > 0 ? 'crit' : (dm.absentCount > 0 ? 'warn' : 'neutral')}">${dm.openCritDefects.length > 0 ? `${dm.openCritDefects.length} Critical` : (dm.absentCount > 0 ? `${dm.absentCount} Absent` : `${fmtNum(dm.activeStaffCount)} Staff`)}</span>
            </div>
            <div class="dops-kpi-val-row">
              <span class="dops-kpi-val" id="dopsKpiPlantVal">${fmtNum(dm.activeTrucksCount)} Units</span>
              <span class="dops-kpi-unit">${dm.closingTankL != null ? `<span>Tank</span> <b>${fmtNum(dm.closingTankL, 0)} L</b>` : `<span>Diesel</span> ${fmtNum(dm.dieselIssuedL, 0)} L`}</span>
            </div>
            <div class="dops-kpi-sub">
              Own <b>${fmtNum(dm.companyFleetTrips)}</b> · Haulers <b>${fmtNum(dm.haulerTrips)}</b>${dm.attOtHours > 0 ? ` · Overtime <b>+${dm.attOtHours.toFixed(0)}h</b>` : ''}
            </div>
          </div>
          `}
        </section>

        ${isOffScope ? (() => {
          const ghostExpanded = Boolean(STATE._dopsGhostDrawerOpen && (ghostFlagCount > 0 || ghostGraceCount > 0));
          const allGhostRows = (ghostDigest.flaggedExits || []).concat((ghostDigest.pendingGraceExits || []).map(x => Object.assign({ _isGrace: true }, x)));
          const canLogSale = !STATE.kioskLocked && (perms.canEnterSales || perms.modifyData || (typeof ctx.activeUser === 'function' && ctx.activeUser() && /Owner|Supervisor|Entry|Sales/i.test(String(ctx.activeUser().role || ''))));
          return `
            <section class="dops-risk-strip" id="dopsOffHoursRiskStrip" aria-label="Off-Hours Risk and Control Strip">
              <div class="dops-risk-pills">
                <button type="button" class="dops-risk-pill ${ghostFlagCount > 0 ? 'crit' : (ghostGraceCount > 0 ? 'warn' : 'good')}${ghostExpanded ? ' is-active' : ''}" id="dopsRiskGhostPill" data-dops-toggle-ghost-drawer="1" aria-expanded="${ghostExpanded ? 'true' : 'false'}" ${(ghostFlagCount + ghostGraceCount) === 0 ? 'disabled' : ''}>
                  ${ic('truck')}
                  <span>Ghost Night Exits:</span>
                  <b>${fmtNum(ghostFlagCount)}</b>
                  ${ghostGraceCount > 0 ? `<small>(+${fmtNum(ghostGraceCount)} grace)</small>` : ''}
                </button>
                <button type="button" class="dops-risk-pill ${dm.offHoursZeroStaffLoads > 0 ? 'warn' : 'good'}${qFilter === 'zero_staff_night' ? ' is-active' : ''}" id="dopsRiskZeroStaffPill" ${dm.offHoursZeroStaffLoads > 0 ? 'data-dops-qfilter="zero_staff_night"' : 'disabled'} aria-pressed="${qFilter === 'zero_staff_night' ? 'true' : 'false'}">
                  ${ic('payroll')}
                  <span>Zero-Staff Loads:</span>
                  <b>${fmtNum(dm.offHoursZeroStaffLoads || 0)}</b>
                </button>
                ${dm.belowAgreedLoads > 0 ? `
                  <button type="button" class="dops-risk-pill warn${qFilter === 'exceptions' ? ' is-active' : ''}" id="dopsRiskBelowRatePill" data-dops-qfilter="exceptions" aria-pressed="${qFilter === 'exceptions' ? 'true' : 'false'}">
                    ${ic('pricing')}
                    <span>Below Rate:</span>
                    <b>${fmtNum(dm.belowAgreedLoads)}</b>
                  </button>` : ''}
                ${dm.offHoursUnpricedCount > 0 ? `
                  <button type="button" class="dops-risk-pill warn" id="dopsRiskUnpricedPill" data-dops-open-drawer="costs">
                    ${ic('warn')}
                    <span>Unpriced Night:</span>
                    <b>${fmtNum(dm.offHoursUnpricedCount)}</b>
                  </button>` : ''}
                ${(canSeeNightCashAudit && nightCash.hasCash) ? `
                  <span class="dops-risk-pill ${nightCash.allVerified ? 'good' : (nightCash.needsAttention ? 'crit' : 'warn')}" id="dopsRiskCashPill">
                    ${ic('cashflow')}
                    <span>Night Cash:</span>
                    <b>${nightCash.allVerified ? 'Handed Over' : (nightCash.anyDeltaAfterCheck ? `+${fmtNightMoney(nightCash.deltaUsd, nightCash.deltaLbp)} Added` : `Pending ${fmtNightMoney(nightCash.totalUsd, nightCash.totalLbp)}`)}</b>
                  </span>` : ''}
              </div>
              <div class="dops-risk-actions">
                <button type="button" class="dops-risk-bridge-btn${dm.overnightBridge ? ' active' : ''}" id="dopsOpenOvernightBridgeBtn" data-dops-overnight-bridge="1" aria-pressed="${dm.overnightBridge ? 'true' : 'false'}" data-ui-tip="Combine Yesterday Post-Shift Evening with Today Pre-Shift Morning into one continuous overnight handover view">
                  ${ic('moon')}
                  <span>${dm.overnightBridge ? `Overnight Bridge: ${fmtShortDay(dm.yestDate)} PM + ${fmtShortDay(dm.targetDate)} AM` : 'Overnight Bridge (PM + AM)'}</span>
                </button>
              </div>
            </section>
            ${ghostExpanded ? `
              <section class="dops-ghost-drawer" id="dopsGhostNightDetailDrawer" aria-label="Off-Hours Unbilled GPS Exits">
                <div class="dops-ghost-drawer-hd">
                  <span>Off-Hours GPS Exits Without Matched Ticket (${fmtNum(ghostFlagCount)} flagged${ghostGraceCount > 0 ? ` · ${fmtNum(ghostGraceCount)} awaiting ${esc(ghostDigest.graceHourStr || '11:00 AM')} cutoff` : ''})</span>
                  <button type="button" class="dops-ghost-act-btn" data-dops-toggle-ghost-drawer="1">&times; Hide</button>
                </div>
                <div class="dops-tbl-scroll">
                  <table class="dops-table dops-fixed-3">
                    <colgroup><col style="width:32%"><col style="width:40%"><col style="width:28%"></colgroup>
                    <thead><tr><th>Unit · Date &amp; Time</th><th>Location · Status</th><th class="r">Action</th></tr></thead>
                    <tbody>
                      ${allGhostRows.slice(0, 12).map(gx => `
                        <tr>
                          <td><strong data-no-i18n="1">${esc(gx.unit || '-')}</strong> <small data-no-i18n="1">${esc(gx.date || '')} ${esc(gx.exitTime || '')}</small></td>
                          <td class="dops-trunc">${gx.site ? `<span data-no-i18n="1">${esc(gx.site)}</span>` : '<span>Unpinned Corridor</span>'} <span data-no-i18n="1">· ${fmtNum(gx.durationMin || 0, 0)}m · </span><span class="dops-kind ${gx._isGrace ? 'loan' : 'crit'}">${gx._isGrace ? 'Morning Grace' : 'Past 11:00 AM'}</span></td>
                          <td class="r"><div class="dops-ghost-drawer-acts" style="justify-content:flex-end">
                            <button type="button" class="dops-ghost-act-btn" data-ghost-night-map="1" data-ghost-unit="${esc(gx.unit || '')}" data-ghost-date="${esc(gx.date || '')}" data-ghost-time="${esc(gx.exitTime || '')}">${ic('pin')} <span>Map</span></button>
                            ${canLogSale ? `<button type="button" class="dops-ghost-act-btn" data-ghost-night-log="1" data-ghost-unit="${esc(gx.unit || '')}" data-ghost-date="${esc(gx.date || '')}" data-ghost-time="${esc(gx.exitTime || '')}" data-ghost-co="${esc(gx.company || '')}" data-ghost-site="${esc(gx.site || '')}"><span>+ Log Load</span></button>` : ''}
                          </div></td>
                        </tr>
                      `).join('')}
                    </tbody>
                  </table>
                </div>
              </section>
            ` : ''}
          `;
        })() : ''}

        <!-- BAND 3: 6-PANEL CEO INSIGHT BOARD (3x2 ON DESKTOP, FULL ITEMIZED BREAKDOWN) -->
        <div class="dops-bento-grid" id="dopsBentoGrid">
          ${renderBentoGridHtml(ctx, dm, isSingleCo)}
        </div>

        <!-- DISCRETE SLIDE-OVER DAY RECORDS DRAWER (0px ON MAIN CANVAS WHEN CLOSED) -->
        <div class="dops-drawer-layer${drawerOpen ? ' is-open' : ''}" id="dopsRecordsDrawer" aria-hidden="${drawerOpen ? 'false' : 'true'}">
          <div class="dops-drawer-backdrop" id="dopsDrawerBackdrop"></div>
          <aside class="dops-drawer-panel" id="dopsStreamCard" role="dialog" aria-modal="true" aria-labelledby="dopsDrawerTitle">
            <div class="dops-drawer-hd">
              <div>
                <h2 class="dops-drawer-title" id="dopsDrawerTitle">Day Records Ledger · ${esc(fmtHumanDay(dm.targetDate))}</h2>
                <div class="dops-drawer-sub">Strict Transaction Date Basis${dm.includeAh && ahCnt > 0 ? ` · Includes ${ahCnt} Yesterday After-Hours` : ''}${repShiftStreamCnt > 0 ? ` · ${repShiftStreamCnt} Booked to Another Day` : ''} · Click any row to edit</div>
              </div>
              <button type="button" class="dops-drawer-close" id="dopsCloseDrawerBtn" aria-label="Close Day Records Drawer">&times;</button>
            </div>
            <div class="dops-drawer-tools">
              <input type="search" id="dopsDrawerSearchInput" class="dops-drawer-search" placeholder="Search ticket #, counterparty, agreement, note, item..." value="${esc(drawerSearch)}" autocomplete="off" aria-label="Filter day records">
              <div class="dops-drawer-chips" id="dopsDrawerChips" role="tablist" aria-label="Record Domain Filter">
                <button type="button" class="dops-dchip${streamFilter === 'all' ? ' active' : ''}" data-dops-stream="all">All (${fmtNum(cntStream('all'))})</button>
                <button type="button" class="dops-dchip${streamFilter === 'costs' ? ' active' : ''}" data-dops-stream="costs">Costs (${fmtNum(cntStream('costs'))})</button>
                <button type="button" class="dops-dchip is-rep-tab${repShiftStreamCnt > 0 ? ' has-rep' : ''}${streamFilter === 'rep_shifted' ? ' active' : ''}" data-dops-stream="rep_shifted">${ic('rep_shift')} Booked to Another Day (${fmtNum(repShiftStreamCnt)})</button>
                <button type="button" class="dops-dchip is-ah-tab${ahCnt > 0 ? ' has-ah' : ''}${streamFilter === 'after_hours' ? ' active' : ''}" data-dops-stream="after_hours">After-Hours (${fmtNum(ahCnt)})</button>
                <button type="button" class="dops-dchip is-night-tab${dm.nightOpsCount > 0 ? ' has-night' : ''}${streamFilter === 'night' ? ' active' : ''}" data-dops-stream="night">Night (${fmtNum(cntStream('night'))})</button>
                ${turnaroundStreamCnt > 0 || streamFilter === 'turnaround' ? `<button type="button" class="dops-dchip${streamFilter === 'turnaround' ? ' active' : ''}" data-dops-stream="turnaround">Site Wait (${fmtNum(turnaroundStreamCnt)})</button>` : ''}
                <button type="button" class="dops-dchip${streamFilter === 'sales' ? ' active' : ''}" data-dops-stream="sales">Sales (${fmtNum(cntStream('sales'))})</button>
                <button type="button" class="dops-dchip${streamFilter === 'raw' ? ' active' : ''}" data-dops-stream="raw">Material (${fmtNum(cntStream('raw'))})</button>
                <button type="button" class="dops-dchip${streamFilter === 'agreements' ? ' active' : ''}" data-dops-stream="agreements">Agreements (${fmtNum(cntStream('agreements'))})</button>
                <button type="button" class="dops-dchip${streamFilter === 'external' ? ' active' : ''}" data-dops-stream="external">External (${fmtNum(cntStream('external'))})</button>
                <button type="button" class="dops-dchip${streamFilter === 'fx_loans' ? ' active' : ''}" data-dops-stream="fx_loans">FX &amp; Loans (${fmtNum(cntStream('fx_loans'))})</button>
                <button type="button" class="dops-dchip${streamFilter === 'ar_ap' ? ' active' : ''}" data-dops-stream="ar_ap">Receipts &amp; Payments (${fmtNum(cntStream('ar_ap'))})</button>
                <button type="button" class="dops-dchip${streamFilter === 'expenses' ? ' active' : ''}" data-dops-stream="expenses">Expenses &amp; Stock (${fmtNum(cntStream('expenses'))})</button>
                <button type="button" class="dops-dchip${streamFilter === 'fuel_maint' ? ' active' : ''}" data-dops-stream="fuel_maint">Fuel &amp; Maintenance (${fmtNum(cntStream('fuel_maint'))})</button>
                <button type="button" class="dops-dchip${streamFilter === 'team' ? ' active' : ''}" data-dops-stream="team">Team (${fmtNum(cntStream('team'))})</button>
              </div>
            </div>
            <div class="dops-drawer-scroll" id="dopsStreamScroll">
              ${renderDrawerTableHtml(ctx, dm, streamFilter, drawerSearch, isSingleCo)}
            </div>
          </aside>
        </div>
      </div>
    `;
  }

  function wire(container, ctx) {
    if (!container) return;
    const { STATE, renderApp, showRecordInspector, stripNativeTitles } = ctx;
    const stage = container.querySelector('#dailyOpsStage');
    if (!stage) return;

    if (window.MFG_ASK && typeof window.MFG_ASK.rebindBriefingButton === 'function') {
      window.MFG_ASK.rebindBriefingButton(stage.querySelector('#dopsBriefingBtn'), stage.getAttribute('data-target-date') || '');
    }
    if (window.MFG_ASK && typeof window.MFG_ASK.rebindDailyHandoverButtons === 'function') {
      window.MFG_ASK.rebindDailyHandoverButtons(stage);
    }
    if (typeof window !== 'undefined' && window.MFG_TELEMATICS) {
      const targetDt = stage.getAttribute('data-target-date') || '';
      const lCtx = (_lastDayModel && _lastDayModel.ctx) || ctx;
      const au = lCtx && typeof lCtx.activeUser === 'function' ? lCtx.activeUser() : null;
      const tdy = lCtx && typeof lCtx.todayISO === 'function' ? lCtx.todayISO() : '';
      const sig = `${(au && (au.id || au.email)) || 'anon'}|${targetDt}`;
      if (targetDt && tdy && targetDt === tdy && window._dopsTelFetchedSig !== sig && typeof window.MFG_TELEMATICS.fetchSnapshot === 'function') {
        window._dopsTelFetchedSig = sig;
        window.MFG_TELEMATICS.fetchSnapshot({ silent: Boolean(window.__MFG_HEADLESS_TEST) });
      }
      if (targetDt && tdy && targetDt <= tdy && typeof window.MFG_TELEMATICS.ensureTurnaroundHistoryForDate === 'function') {
        window.MFG_TELEMATICS.ensureTurnaroundHistoryForDate(targetDt, { companyScope: STATE.company, silent: Boolean(window.__MFG_HEADLESS_TEST) });
      }
    }

    const refreshBentoInPlace = () => {
      if (!_lastDayModel) {
        renderApp();
        return;
      }
      const { ctx: lCtx, dm: lDm } = _lastDayModel;
      const bentoEl = stage.querySelector('#dopsBentoGrid');
      if (!bentoEl) {
        renderApp();
        return;
      }
      const allowedCos = lCtx.allowedCompanyNames() || [];
      const isSingleCo = STATE.company !== 'manufacturing-group' && !String(STATE.company || '').startsWith('industry:') || allowedCos.length === 1;
      bentoEl.innerHTML = renderBentoGridHtml(lCtx, lDm, isSingleCo);
      if (typeof stripNativeTitles === 'function') stripNativeTitles(bentoEl);
      if (window.MFG_I18N && typeof window.MFG_I18N.translateDom === 'function' && STATE.lang && STATE.lang !== 'en') {
        try { window.MFG_I18N.translateDom(bentoEl); } catch (_) {}
      }
      // Sync header filter button states without touching focused input
      const qf = String(STATE.dailyOpsQuickFilter || 'all');
      const repBtn = stage.querySelector('#dopsRepShiftBtn');
      if (repBtn) {
        repBtn.classList.toggle('active', qf === 'rep_shifted');
        repBtn.setAttribute('aria-pressed', qf === 'rep_shifted' ? 'true' : 'false');
      }
      const excBtn = stage.querySelector('#dopsExcFilterBtn');
      if (excBtn) {
        excBtn.classList.toggle('active', qf === 'exceptions');
        excBtn.setAttribute('aria-pressed', qf === 'exceptions' ? 'true' : 'false');
      }
      const taBtn = stage.querySelector('#dopsTurnaroundBtn');
      if (taBtn) {
        taBtn.classList.toggle('active', qf === 'turnaround');
        taBtn.setAttribute('aria-pressed', qf === 'turnaround' ? 'true' : 'false');
      }
      const zeroStaffPill = stage.querySelector('#dopsRiskZeroStaffPill');
      if (zeroStaffPill) {
        zeroStaffPill.classList.toggle('is-active', qf === 'zero_staff_night');
        zeroStaffPill.setAttribute('aria-pressed', qf === 'zero_staff_night' ? 'true' : 'false');
      }
      const belowRatePill = stage.querySelector('#dopsRiskBelowRatePill');
      if (belowRatePill) {
        belowRatePill.classList.toggle('is-active', qf === 'exceptions');
        belowRatePill.setAttribute('aria-pressed', qf === 'exceptions' ? 'true' : 'false');
      }
      const ghostBtn = stage.querySelector('#dopsGhostNightBtn');
      if (ghostBtn) {
        ghostBtn.classList.toggle('active', qf === 'ghost_night');
        ghostBtn.setAttribute('aria-pressed', qf === 'ghost_night' ? 'true' : 'false');
      }
      const nightBtn = stage.querySelector('#dopsNightOpsBtn');
      const curScope = normalizeShiftScope(STATE.dailyOpsShiftScope);
      if (nightBtn) {
        nightBtn.classList.toggle('active', curScope === 'off_hours');
        nightBtn.setAttribute('aria-pressed', curScope === 'off_hours' ? 'true' : 'false');
      }
      const allShiftBtn = stage.querySelector('#dopsShiftAllBtn');
      if (allShiftBtn) {
        allShiftBtn.classList.toggle('active', curScope === 'all');
        allShiftBtn.setAttribute('aria-pressed', curScope === 'all' ? 'true' : 'false');
      }
      const dayShiftBtn = stage.querySelector('#dopsShiftDayBtn');
      if (dayShiftBtn) {
        dayShiftBtn.classList.toggle('active', curScope === 'day');
        dayShiftBtn.setAttribute('aria-pressed', curScope === 'day' ? 'true' : 'false');
      }
    };

    const toggleAh = () => {
      STATE.dailyOpsIncludeAfterHours = STATE.dailyOpsIncludeAfterHours === false;
      renderApp();
    };

    // Single clean delegated listener on #dailyOpsStage (handles dynamic in-place bento patches too)
    stage.addEventListener('click', ev => {
      const t = ev.target;
      if (!t || typeof t.closest !== 'function') return;

      // Let global workspace delegation handle lookup links, thermal print slips, reporting-date badges, + modals, and BU jumps
      if (t.closest('[data-rel-key], [data-print-ticket], [data-open-modal], [data-jump-co], [data-rep-shift-btn], .dops-rep-badge, [data-ghost-night-map], [data-ghost-night-log], a')) return;

      const isMfgStage = (stage.getAttribute('data-dops-industry') || 'Manufacturing') === 'Manufacturing';
      if (!isMfgStage && t.closest('[data-dops-overnight-bridge], [data-dops-toggle-ghost-drawer], [data-night-cash-mark], [data-night-cash-undo], [data-night-cash-jump]')) return;

      const dopsOvernightBtn = t.closest('[data-dops-overnight-bridge]');
      if (dopsOvernightBtn && stage.contains(dopsOvernightBtn)) {
        ev.preventDefault();
        ev.stopPropagation();
        const nextOn = !STATE.dailyOpsOvernightBridge;
        STATE.dailyOpsOvernightBridge = nextOn;
        if (nextOn) STATE.dailyOpsShiftScope = 'off_hours';
        renderApp();
        return;
      }

      const dopsGhostDrawerBtn = t.closest('[data-dops-toggle-ghost-drawer]');
      if (dopsGhostDrawerBtn && stage.contains(dopsGhostDrawerBtn)) {
        ev.preventDefault();
        ev.stopPropagation();
        STATE._dopsGhostDrawerOpen = !STATE._dopsGhostDrawerOpen;
        renderApp();
        return;
      }

      const nightCashMarkBtn = t.closest('[data-night-cash-mark]');
      if (nightCashMarkBtn && stage.contains(nightCashMarkBtn)) {
        ev.preventDefault();
        ev.stopPropagation();
        const lCtx = (_lastDayModel && _lastDayModel.ctx) || ctx;
        const cashByCo = new Map();
        const dmItems = (_lastDayModel && _lastDayModel.dm && _lastDayModel.dm.nightCashHandover && _lastDayModel.dm.nightCashHandover.items) || [];
        dmItems.forEach(it => { cashByCo.set(it.company, { usd: it.cashUsd, lbp: it.cashLbp }); });
        if (lCtx.nightCashApi && lCtx.nightCashApi.markNightCashHandedOver({
          industry: 'Manufacturing',
          companyScope: nightCashMarkBtn.getAttribute('data-night-co') || STATE.company,
          dateIso: nightCashMarkBtn.getAttribute('data-night-date') || (_lastDayModel && _lastDayModel.dm && _lastDayModel.dm.targetDate) || '',
          nightCashByCompany: cashByCo
        })) {
          renderApp();
        }
        return;
      }

      const nightCashUndoBtn = t.closest('[data-night-cash-undo]');
      if (nightCashUndoBtn && stage.contains(nightCashUndoBtn)) {
        ev.preventDefault();
        ev.stopPropagation();
        const lCtx = (_lastDayModel && _lastDayModel.ctx) || ctx;
        if (lCtx.nightCashApi && lCtx.nightCashApi.undoNightCashHandedOver({
          industry: 'Manufacturing',
          companyScope: nightCashUndoBtn.getAttribute('data-night-co') || STATE.company,
          dateIso: nightCashUndoBtn.getAttribute('data-night-date') || (_lastDayModel && _lastDayModel.dm && _lastDayModel.dm.targetDate) || ''
        })) {
          renderApp();
        }
        return;
      }

      const nightCashJumpBtn = t.closest('[data-night-cash-jump]');
      if (nightCashJumpBtn && stage.contains(nightCashJumpBtn)) {
        ev.preventDefault();
        ev.stopPropagation();
        const mode = nightCashJumpBtn.getAttribute('data-night-cash-jump') || '';
        STATE.dailyOpsShiftScope = 'off_hours';
        if (mode === 'prior_cash') {
          const dt = nightCashJumpBtn.getAttribute('data-night-date');
          if (dt && /^\d{4}-\d{2}-\d{2}$/.test(dt)) STATE.dailyOpsDate = dt;
        } else if (mode === 'ghost') {
          STATE._dopsGhostDrawerOpen = true;
          STATE.dailyOpsQuickFilter = (STATE.dailyOpsQuickFilter === 'ghost_night') ? 'all' : 'ghost_night';
        }
        renderApp();
        return;
      }

      // 0a. 1-Tap Shift Handover Brief & Anomaly Digest Popover ([data-dops-handover])
      const handoverBtn = t.closest('[data-dops-handover]');
      if (handoverBtn && stage.contains(handoverBtn)) {
        ev.preventDefault();
        if (window.MFG_ASK && typeof window.MFG_ASK.toggleDailyHandover === 'function') {
          window.MFG_ASK.toggleDailyHandover(handoverBtn);
        }
        return;
      }

      // 0b. 1-Tap Spoken Executive Daily Briefing / Morning Standup ([data-dops-briefing])
      const briefBtn = t.closest('[data-dops-briefing]');
      if (briefBtn && stage.contains(briefBtn)) {
        ev.preventDefault();
        if (window.MFG_ASK && typeof window.MFG_ASK.speakDailyBriefing === 'function') {
          window.MFG_ASK.speakDailyBriefing(briefBtn);
        }
        return;
      }

      // 1. Inline Accordion Group Row Expand/Collapse ([data-dops-expand])
      const expEl = t.closest('[data-dops-expand]');
      if (expEl && stage.contains(expEl)) {
        ev.preventDefault();
        const k = expEl.getAttribute('data-dops-expand');
        if (k) {
          if (!STATE.dailyOpsExpanded) STATE.dailyOpsExpanded = {};
          STATE.dailyOpsExpanded[k] = !STATE.dailyOpsExpanded[k];
          refreshBentoInPlace();
        }
        return;
      }

      // 2. Cross-Panel Quick Filter Toggle ([data-dops-qfilter])
      const qfEl = t.closest('[data-dops-qfilter]');
      if (qfEl && stage.contains(qfEl)) {
        ev.preventDefault();
        const val = qfEl.getAttribute('data-dops-qfilter') || 'all';
        STATE.dailyOpsQuickFilter = (STATE.dailyOpsQuickFilter === val) ? 'all' : val;
        refreshBentoInPlace();
        return;
      }

      // 2b. Payroll & Attendance table filter (paid staff, absent staff); a second click shows everyone again
      const tfEl = t.closest('[data-dops-team-filter]');
      if (tfEl && stage.contains(tfEl)) {
        ev.preventDefault();
        const val = tfEl.getAttribute('data-dops-team-filter') || 'all';
        STATE.dailyOpsTeamFilter = (STATE.dailyOpsTeamFilter === val) ? 'all' : val;
        refreshBentoInPlace();
        return;
      }

      // 3. Date navigation ([data-dops-pick-date])
      const pickEl = t.closest('[data-dops-pick-date]');
      if (pickEl && stage.contains(pickEl)) {
        ev.preventDefault();
        const dt = pickEl.getAttribute('data-dops-pick-date');
        if (dt && /^\d{4}-\d{2}-\d{2}$/.test(dt)) {
          STATE.dailyOpsDate = dt;
          renderApp();
        }
        return;
      }

      // 4. Shift Scope Bar (All Hours | Day Shift | Off-Hours) & Yesterday's After-Hours toggle
      const shiftScopeBtn = t.closest('[data-dops-shift-scope]');
      if (shiftScopeBtn && stage.contains(shiftScopeBtn)) {
        ev.preventDefault();
        const reqScope = normalizeShiftScope(shiftScopeBtn.getAttribute('data-dops-shift-scope'));
        const curScope = normalizeShiftScope(STATE.dailyOpsShiftScope);
        STATE.dailyOpsShiftScope = (reqScope === 'off_hours' && curScope === 'off_hours') ? 'all' : reqScope;
        if (STATE.dailyOpsQuickFilter === 'night') STATE.dailyOpsQuickFilter = 'all';
        renderApp();
        return;
      }

      if (t.closest('#dopsAfterHoursBtn, [data-dops-toggle-ah]')) {
        ev.preventDefault();
        toggleAh();
        return;
      }

      // 5. Interactive Sub-Lens switchers across all 6 Panels ([data-dops-lens])
      const lensEl = t.closest('[data-dops-lens]');
      if (lensEl && stage.contains(lensEl)) {
        ev.preventDefault();
        const spec = String(lensEl.getAttribute('data-dops-lens') || '');
        const [quad, tab] = spec.split(':');
        if (!quad || !tab) return;
        if (quad === 'comm') STATE.dailyOpsCommLens = tab;
        else if (quad === 'deals') STATE.dailyOpsDealsLens = tab;
        else if (quad === 'exp') STATE.dailyOpsExpLens = tab;
        else if (quad === 'treasury') STATE.dailyOpsTreasuryLens = tab;
        else if (quad === 'fuel') STATE.dailyOpsFuelLens = tab;
        else if (quad === 'plant') {
          if (tab === 'exp_stock') STATE.dailyOpsExpLens = 'bills';
          else if (tab === 'fuel_maint') STATE.dailyOpsFuelLens = 'fuel_maint';
          else STATE.dailyOpsPlantLens = tab;
        }
        refreshBentoInPlace();
        return;
      }

      // 6. Non-table interactive cards/chips opening 360 Record Inspector directly
      const inspEl = t.closest('[data-dops-inspect-rkey]');
      if (inspEl && stage.contains(inspEl) && typeof showRecordInspector === 'function') {
        if (t.closest('button')) return;
        ev.preventDefault();
        const rk = inspEl.getAttribute('data-dops-inspect-rkey');
        const rid = inspEl.getAttribute('data-dops-inspect-rid');
        if (rk && rid) showRecordInspector(rk, rid);
        return;
      }

      // 7. Open Discrete Day Records Drawer ([data-dops-open-drawer])
      const openDrEl = t.closest('[data-dops-open-drawer]');
      if (openDrEl && stage.contains(openDrEl)) {
        ev.preventDefault();
        if (window.MFG_ASK && typeof window.MFG_ASK.closeDailyHandover === 'function') {
          window.MFG_ASK.closeDailyHandover();
        }
        if (window.MFG_ASK && typeof window.MFG_ASK.closeDayCloseDigest === 'function') {
          window.MFG_ASK.closeDayCloseDigest();
        }
        STATE.dailyOpsStreamFilter = openDrEl.getAttribute('data-dops-open-drawer') || 'all';
        STATE.dailyOpsDrawerOpen = true;
        renderApp();
        return;
      }

      // 8. Domain Filter Chips inside Discrete Drawer ([data-dops-stream])
      const streamEl = t.closest('[data-dops-stream]');
      if (streamEl && stage.contains(streamEl)) {
        ev.preventDefault();
        STATE.dailyOpsStreamFilter = streamEl.getAttribute('data-dops-stream') || 'all';
        STATE.dailyOpsDrawerOpen = true;
        renderApp();
      }
    });

    // Keyboard accessibility (Enter / Space) on accordion group rows
    stage.addEventListener('keydown', ev => {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      const t = ev.target;
      if (!t || typeof t.closest !== 'function') return;
      if ((t.matches && t.matches('input, select, textarea, button, a')) || (t.closest && t.closest('button, a, [data-rep-shift-btn], .dops-rep-badge'))) return;
      const expEl = t.closest('[data-dops-expand]');
      if (expEl && stage.contains(expEl)) {
        ev.preventDefault();
        const k = expEl.getAttribute('data-dops-expand');
        if (k) {
          if (!STATE.dailyOpsExpanded) STATE.dailyOpsExpanded = {};
          STATE.dailyOpsExpanded[k] = !STATE.dailyOpsExpanded[k];
          refreshBentoInPlace();
        }
        return;
      }
      // Staff filter boxes and the cost rows that jump (payroll, material, commissions) act as buttons.
      const actEl = t.closest('[data-dops-team-filter], tr.dops-cost-jump');
      if (actEl && stage.contains(actEl)) {
        ev.preventDefault();
        actEl.click();
      }
    });

    const dateInp = stage.querySelector('#dopsDateInput');
    if (dateInp) {
      dateInp.addEventListener('change', () => {
        const v = String(dateInp.value || '').slice(0, 10);
        if (/^\d{4}-\d{2}-\d{2}$/.test(v) && v >= ctx.MIN_DATE && v <= ctx.MAX_DATE) {
          STATE.dailyOpsDate = v;
          renderApp();
        }
      });
    }

    // Focus-Preserving Cross-Panel Spotlight Search (#dopsQuickSearchInput)
    const qInp = stage.querySelector('#dopsQuickSearchInput');
    const qWrap = stage.querySelector('#dopsQuickSearchWrap');
    const qClr = stage.querySelector('#dopsQuickSearchClear');
    if (qInp && qWrap) {
      qInp.addEventListener('input', () => {
        STATE.dailyOpsQuickSearch = qInp.value || '';
        if (qWrap) qWrap.classList.toggle('has-val', Boolean(STATE.dailyOpsQuickSearch));
        if (qClr) qClr.hidden = !STATE.dailyOpsQuickSearch;
        refreshBentoInPlace();
      });
      qInp.addEventListener('keydown', ev => {
        if (ev.key === 'Escape' && qInp.value) {
          ev.stopPropagation();
          qInp.value = '';
          STATE.dailyOpsQuickSearch = '';
          if (qWrap) qWrap.classList.remove('has-val');
          if (qClr) qClr.hidden = true;
          refreshBentoInPlace();
        }
      });
    }
    if (qClr && qInp) {
      qClr.addEventListener('click', ev => {
        ev.preventDefault();
        qInp.value = '';
        STATE.dailyOpsQuickSearch = '';
        if (qWrap) qWrap.classList.remove('has-val');
        qClr.hidden = true;
        refreshBentoInPlace();
        qInp.focus({ preventScroll: true });
      });
    }

    const closeDrawer = () => {
      if (!STATE.dailyOpsDrawerOpen) return;
      STATE.dailyOpsDrawerOpen = false;
      renderApp();
    };
    const closeBtn = stage.querySelector('#dopsCloseDrawerBtn');
    const backdrop = stage.querySelector('#dopsDrawerBackdrop');
    if (closeBtn) closeBtn.addEventListener('click', closeDrawer);
    if (backdrop) backdrop.addEventListener('click', closeDrawer);

    if (!window.__dopsEscBound) {
      window.__dopsEscBound = true;
      document.addEventListener('keydown', ev => {
        if (ev.defaultPrevented || ev.key !== 'Escape' || STATE.view !== 'daily_ops') return;
        const repPop = document.getElementById('repShiftPopover');
        if (repPop && !repPop.hidden) return;
        const insp = document.getElementById('recordInspector');
        if (insp && (insp.classList.contains('open') || !insp.hidden)) return;
        const em = document.getElementById('entryModal');
        if (em && !em.hidden) return;
        if (document.getElementById('dailyOpsHandoverPopover') && window.MFG_ASK && typeof window.MFG_ASK.closeDailyHandover === 'function') {
          ev.stopImmediatePropagation();
          window.MFG_ASK.closeDailyHandover();
          return;
        }
        if (document.getElementById('dopsCloseDigestPopover') && window.MFG_ASK && typeof window.MFG_ASK.closeDayCloseDigest === 'function') {
          ev.stopImmediatePropagation();
          window.MFG_ASK.closeDayCloseDigest();
          return;
        }
        if (STATE.dailyOpsDrawerOpen) {
          STATE.dailyOpsDrawerOpen = false;
          renderApp();
          return;
        }
        if (window.MFG_ASK && typeof window.MFG_ASK.stopBriefingIfActive === 'function') {
          window.MFG_ASK.stopBriefingIfActive();
        }
      });
    }

    // Live Search inside Discrete Drawer (patches #dopsStreamScroll only so input focus never drops!)
    const searchInp = stage.querySelector('#dopsDrawerSearchInput');
    const scrollBox = stage.querySelector('#dopsStreamScroll');
    if (searchInp && scrollBox) {
      searchInp.addEventListener('input', () => {
        STATE.dailyOpsDrawerSearch = searchInp.value || '';
        if (!_lastDayModel) return;
        const { ctx: lCtx, dm: lDm } = _lastDayModel;
        const allowedCos = lCtx.allowedCompanyNames() || [];
        const isSingleCo = STATE.company !== 'manufacturing-group' && !String(STATE.company || '').startsWith('industry:') || allowedCos.length === 1;
        scrollBox.innerHTML = renderDrawerTableHtml(lCtx, lDm, STATE.dailyOpsStreamFilter || 'all', STATE.dailyOpsDrawerSearch, isSingleCo);
        if (typeof stripNativeTitles === 'function') stripNativeTitles(scrollBox);
      });
    }
  }

  window.MFG_DAILY_OPS = {
    isAfterHoursTicket,
    fmtHumanDay,
    computeQuickDayTotals,
    computeDayFigures: (ctx, d, includeAh, shiftScope) => computeDayFigures(ctx, getDailyTxIndex(ctx), d, includeAh, shiftScope),
    normGapPct,
    normAvgLabel,
    opDates: ctx => getDailyTxIndex(ctx).sortedOpDates.slice(),
    buildDayModel,
    buildStaffMonthPositionPillHtml,
    getLastDayModel: () => _lastDayModel,
    buildBriefing: lang => (window.MFG_ASK && typeof window.MFG_ASK.buildDailyBriefing === 'function' ? window.MFG_ASK.buildDailyBriefing(lang) : null),
    render,
    wire
  };
})();
