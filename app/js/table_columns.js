/* ============================================================================
   ISABI Systems — Interactive Table Column Manager (js/table_columns.js)
   Features:
   - Automatic hiding of redundant "Co." / "Company" / "BU" columns across all
     workspace tables whenever a single corporation is selected (can still be
     toggled back on temporarily from the toolbar Columns popover)
   - Automatic hiding of columns marked th.is-all-zero (blank or zero on every filtered row): by the
     renderer (payroll) or, on every other table, by js/app.js markAutoEmptyColumns, with an
     "Empty Columns" chip that shows them again
   - Hide / Show any table column (via toolbar Columns popover or header quick-hide)
   - Widen / Narrow any table column (drag header edge resizer or click − / + buttons)
   - Dynamic tfoot / tbody colspan alignment & first-visible-column artifact sync
   - Ephemeral by design: automatically reverts to default on view/table/company
     switch or page reload, plus 1-click "↺ Default" reset & double-click border reset
   ============================================================================ */

(function () {
  'use strict';

  const MIN_COL_W = 34;
  const MAX_COL_W = 780;
  const STEP_COL_W = 24;

  // Ephemeral in-memory map (never written to localStorage so reload always starts at default)
  // tableId -> { hiddenCols: Set<number>, shownCols: Set<number>, colWidths: Map<number, number>, baseWidths: number[] }
  const TABLE_COL_STATE = new Map();
  const DYNAMIC_HIDE_CSS = new Map();
  const MOB_PIN_CSS = new Map();
  let batchingDynHide = false;
  let lastDynCssText = '';
  let lastMobPinCssText = '';
  let currentScopeSig = '';
  let currentSingleCorp = false;
  let openPopoverTableId = '';
  let lastResizeEndAt = 0;
  let globalListenersWired = false;
  let firstVisStyleInjected = false;
  let _thProtos = null;

  function getThControlProtos() {
    if (_thProtos) return _thProtos;
    const tools = document.createElement('span');
    tools.className = 'tbl-th-tools';
    tools.setAttribute('aria-hidden', 'true');
    tools.innerHTML =
      `<button type="button" class="tbl-th-tool-btn" data-th-narrow="0" tabindex="-1" data-ui-tip="Narrow column (−${STEP_COL_W}px)" aria-label="Narrow column (−${STEP_COL_W}px)">${ICONS.narrow}</button>` +
      `<button type="button" class="tbl-th-tool-btn" data-th-widen="0" tabindex="-1" data-ui-tip="Widen column (+${STEP_COL_W}px)" aria-label="Widen column (+${STEP_COL_W}px)">${ICONS.widen}</button>` +
      `<button type="button" class="tbl-th-tool-btn hide" data-th-hide="0" tabindex="-1" data-ui-tip="Hide this column" aria-label="Hide this column">${ICONS.hide}</button>`;
    const resizer = document.createElement('span');
    resizer.className = 'tbl-col-resizer';
    resizer.setAttribute('aria-hidden', 'true');
    resizer.setAttribute('data-ui-tip', 'Drag left or right to narrow or widen column · Double-click to revert to default width');
    _thProtos = { tools, resizer };
    return _thProtos;
  }

  function flushDynamicHideCss() {
    if (typeof document === 'undefined' || !document.head) return;
    const nextCss = Array.from(DYNAMIC_HIDE_CSS.values()).join('\n');
    if (nextCss === lastDynCssText && document.getElementById('mfg-col-mgr-dyn-hide')) return;
    lastDynCssText = nextCss;
    let stEl = document.getElementById('mfg-col-mgr-dyn-hide');
    if (!nextCss) {
      if (stEl) stEl.textContent = '';
      return;
    }
    if (!stEl) {
      stEl = document.createElement('style');
      stEl.id = 'mfg-col-mgr-dyn-hide';
      document.head.appendChild(stEl);
    }
    stEl.textContent = nextCss;
  }

  function flushMobilePinCss() {
    if (typeof document === 'undefined' || !document.head) return;
    const rules = Array.from(MOB_PIN_CSS.values());
    const nextCss = rules.length ? `@media (max-width: 860px) {\n${rules.join('\n')}\n}` : '';
    if (nextCss === lastMobPinCssText && (!nextCss || document.getElementById('mfg-col-mgr-mob-pin'))) return;
    lastMobPinCssText = nextCss;
    let stEl = document.getElementById('mfg-col-mgr-mob-pin');
    if (!nextCss) {
      if (stEl) stEl.textContent = '';
      return;
    }
    if (!stEl) {
      stEl = document.createElement('style');
      stEl.id = 'mfg-col-mgr-mob-pin';
      document.head.appendChild(stEl);
    }
    stEl.textContent = nextCss;
  }

  function resolveMobilePinnedColIndex(table, labels, hiddenSet) {
    if (!table || !table.closest || !table.closest('.table-wrap, .table-scroll')) return -1;
    if (table.closest('.a4-sheet, .thermal-paper-roll, #mfgChartPopover, #colFilterPopover, #mobRowPeekSheet')) return -1;
    if (table.classList.contains('rdl-table') || table.classList.contains('ceo-scorecard-table') || table.hasAttribute('data-no-mob-pin')) return -1;
    if (table.id === 'kioskRecentTable' || table.id === 'kioskAttFeedTable') return -1;
    const headRow = table.querySelector('thead tr');
    if (!headRow) return -1;
    const ths = Array.from(headRow.children).filter(el => el.tagName === 'TH' || el.tagName === 'TD');
    if (ths.length < 3 || ths.some(th => Number(th.getAttribute('colspan') || 1) > 1)) return -1;
    const visCols = [];
    for (let c = 0; c < labels.length; c++) {
      if (!hiddenSet.has(c)) visCols.push(c);
    }
    if (visCols.length < 3) return -1;
    const isDateCol = ci => {
      const th = ths[ci];
      const lbl = String(labels[ci] || '').trim();
      const sortKey = th ? String(th.getAttribute('data-sort-key') || '').trim().toLowerCase() : '';
      return /^(date|tx\.?\s*date|rep\.?\s*date|transaction\s*date|reporting\s*date|day|time|التاريخ|تاريخ(?:\s+\S+)?|اليوم|الوقت|date\s*(?:op\.|rep\.|facture|échéance|effet)?)$/i.test(lbl)
        || ['date', 'tx_date', 'rep_date', 'effective_from', 'due_date', 'loss_date'].includes(sortKey);
    };
    const isCoCol = ci => {
      const th = ths[ci];
      const lbl = String(labels[ci] || '').trim();
      const sortKey = th ? String(th.getAttribute('data-sort-key') || '').trim().toLowerCase() : '';
      return /^(co\.?|company|bu|resort|entity|venue|subsidiary|الشركة|الكيان|المنتجع|الفرع|المؤسسة|société|entité|complexe|entreprise)$/i.test(lbl)
        || ['company', 'bu', 'entity', 'resort'].includes(sortKey);
    };
    const isNumCol = ci => {
      const th = ths[ci];
      return Boolean(th && (th.classList.contains('r') || th.classList.contains('n')));
    };
    const isBlankOrCbCol = ci => {
      const th = ths[ci];
      const lbl = String(labels[ci] || '').trim();
      return !lbl || /^Column \d+$/i.test(lbl) || Boolean(th && (th.hasAttribute('data-row-sel-hdr') || th.querySelector('input[type="checkbox"], [data-row-sel]')));
    };
    if (visCols.length >= 3) {
      const scan = visCols.slice(0, 3);
      for (let i = 0; i < scan.length; i++) {
        const ci = scan[i];
        if (!isBlankOrCbCol(ci) && !isDateCol(ci) && !isCoCol(ci) && !isNumCol(ci)) return ci;
      }
    }
    const firstLabeled = visCols.find(ci => !isBlankOrCbCol(ci));
    return firstLabeled !== undefined ? firstLabeled : visCols[0];
  }

  function syncMobilePinnedColumn(table, tableId, labels, hiddenSet, useFastNth) {
    if (!table || !tableId) return -1;
    const pinCol = resolveMobilePinnedColIndex(table, labels, hiddenSet);
    if (pinCol < 0) {
      delete table.dataset.mobPinCol;
      if (MOB_PIN_CSS.delete(tableId) && !batchingDynHide) flushMobilePinCss();
      return -1;
    }
    table.dataset.mobPinCol = String(pinCol);
    const firstVisColIdx = labels.findIndex((_, ci) => !hiddenSet || !hiddenSet.has(ci));
    const isFirstVisPin = firstVisColIdx >= 0 && pinCol === firstVisColIdx;
    const escId = (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(tableId) : tableId.replace(/"/g, '\\"');
    const headColSel = useFastNth ? `:nth-child(${pinCol + 1})` : `[data-col-start="${pinCol}"]`;
    let bodyPinCol = pinCol;
    if (useFastNth) {
      const sampleTr = table.querySelector('tbody tr:not(.total):not(.total-row):not(.totals-row)');
      if (sampleTr && sampleTr.children.length > labels.length) {
        let rem = sampleTr.children.length - labels.length;
        let logi = 0;
        for (let di = 0; di < sampleTr.children.length; di++) {
          const cel = sampleTr.children[di];
          if (rem > 0 && cel.style && cel.style.display === 'none') {
            rem -= 1;
            continue;
          }
          if (logi === pinCol) {
            bodyPinCol = di;
            break;
          }
          logi += 1;
        }
      }
    }
    const bodyColSel = useFastNth ? `:nth-child(${bodyPinCol + 1})` : `[data-col-start="${pinCol}"]`;
    const tRoot = `body:not(.kiosk-locked) table[data-col-mgr-id="${escId}"]`;
    const headSel = `${tRoot} > thead > tr > th${headColSel}:not([colspan])`;
    const bodyTdSel = `${tRoot} > tbody > tr > td${bodyColSel}:not([colspan]), ${tRoot} > tbody > tr > th${bodyColSel}:not([colspan])`;
    const bodyCapSel = `body:not(.kiosk-locked) table[data-col-mgr-id="${escId}"]:not(.has-col-resize) > tbody > tr > td${bodyColSel}:not([colspan]):not(.tbl-col-resized), body:not(.kiosk-locked) table[data-col-mgr-id="${escId}"]:not(.has-col-resize) > tbody > tr > th${bodyColSel}:not([colspan]):not(.tbl-col-resized)`;
    const headCapSel = `body:not(.kiosk-locked) table[data-col-mgr-id="${escId}"]:not(.has-col-resize) > thead > tr > th${headColSel}:not([colspan]):not(.tbl-col-resized)`;
    const hoverSel = `${tRoot} > tbody > tr:hover > td${bodyColSel}:not([colspan]), ${tRoot} > tbody > tr:hover > th${bodyColSel}:not([colspan])`;
    const selRowSel = `${tRoot} > tbody > tr.is-row-selected:not(.is-mob-peek-current):not(.sn-panel-flash) > td${bodyColSel}:not([colspan]), ${tRoot} > tbody > tr.is-row-selected:not(.is-mob-peek-current):not(.sn-panel-flash) > th${bodyColSel}:not([colspan])`;
    const peekRowSel = `${tRoot} > tbody > tr.is-mob-peek-current > td${bodyColSel}:not([colspan]), ${tRoot} > tbody > tr.is-mob-peek-current > th${bodyColSel}:not([colspan])`;
    const peekFlashSel = `${tRoot} > tbody > tr.sn-panel-flash > td${bodyColSel}:not([colspan]), ${tRoot} > tbody > tr.sn-panel-flash > th${bodyColSel}:not([colspan])`;
    const rtlPeekRowSel = `[dir="rtl"] ${tRoot} > tbody > tr.is-mob-peek-current > td${bodyColSel}:not([colspan]), [dir="rtl"] ${tRoot} > tbody > tr.is-mob-peek-current > th${bodyColSel}:not([colspan])`;
    const rtlPeekFlashSel = `[dir="rtl"] ${tRoot} > tbody > tr.sn-panel-flash > td${bodyColSel}:not([colspan]), [dir="rtl"] ${tRoot} > tbody > tr.sn-panel-flash > th${bodyColSel}:not([colspan])`;
    const voidRowSel = `${tRoot} > tbody > tr.is-voided > td${bodyColSel}:not([colspan]), ${tRoot} > tbody > tr.row-voided > td${bodyColSel}:not([colspan])`;
    const rtlHeadSel = `[dir="rtl"] ${headSel}`;
    const rtlBodySel = `[dir="rtl"] ${tRoot} > tbody > tr > td${bodyColSel}:not([colspan]), [dir="rtl"] ${tRoot} > tbody > tr > th${bodyColSel}:not([colspan])`;
    const peekShadowRule = isFirstVisPin ? ' box-shadow: inset 3px 0 0 var(--brass, #C0892F), 2px 0 5px -2px rgba(15, 30, 56, 0.10);' : '';
    const rtlPeekShadowRule = isFirstVisPin ? ' box-shadow: inset -3px 0 0 var(--brass, #C0892F), -2px 0 5px -2px rgba(15, 30, 56, 0.10);' : '';
    const pinCssRules = [
      `  ${headSel} { position: sticky; inset-inline-start: 0; z-index: 6; background-color: var(--surface-2); border-inline-end: 1px solid var(--line-strong); box-shadow: 2px 0 5px -2px rgba(15, 30, 56, 0.10), 0 -2px 0 0 var(--surface-2), 0 1px 0 var(--line); }`,
      `  ${bodyTdSel} { position: sticky; inset-inline-start: 0; z-index: 2; background-color: var(--surface); border-inline-end: 1px solid var(--line-strong); box-shadow: 2px 0 5px -2px rgba(15, 30, 56, 0.10); }`,
      `  ${headCapSel} { max-width: min(148px, 37vw); }`,
      `  ${bodyCapSel} { max-width: min(148px, 37vw); overflow: hidden; text-overflow: ellipsis; }`,
      `  ${hoverSel} { background-color: color-mix(in srgb, var(--brass) 5%, var(--surface)); }`,
      `  ${selRowSel} { background-color: color-mix(in srgb, var(--brass) 13%, var(--surface)) !important; }`,
      `  ${peekRowSel} { background-color: color-mix(in srgb, var(--brass) 14%, var(--surface)) !important;${peekShadowRule} }`,
      `  ${peekFlashSel} { animation: mobPeekTdPulse 1.15s ease-out 1;${peekShadowRule} }`,
      `  ${voidRowSel} { background-color: var(--surface-2); }`,
      `  ${rtlHeadSel} { left: auto; right: 0; box-shadow: -2px 0 5px -2px rgba(15, 30, 56, 0.10), 0 -2px 0 0 var(--surface-2), 0 1px 0 var(--line); }`,
      `  ${rtlBodySel} { left: auto; right: 0; box-shadow: -2px 0 5px -2px rgba(15, 30, 56, 0.10); }`
    ];
    if (isFirstVisPin) {
      pinCssRules.push(`  ${rtlPeekRowSel} {${rtlPeekShadowRule} }`);
      pinCssRules.push(`  ${rtlPeekFlashSel} {${rtlPeekShadowRule} }`);
    }
    MOB_PIN_CSS.set(tableId, pinCssRules.join('\n'));
    if (!batchingDynHide) flushMobilePinCss();
    return pinCol;
  }

  const ICONS = {
    cols: '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="11" rx="1.8"/><line x1="6" y1="2.5" x2="6" y2="13.5"/><line x1="10.5" y1="2.5" x2="10.5" y2="13.5"/></svg>',
    reset: '<svg viewBox="0 0 16 16" width="11.5" height="11.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 8a5.5 5.5 0 1 0 1.6-3.9L2.5 5.8"/><polyline points="2.5 2.4 2.5 5.8 5.9 5.8"/></svg>',
    hide: '<svg viewBox="0 0 16 16" width="10.5" height="10.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 2l12 12"/><path d="M6.5 6.6a2 2 0 0 0 2.9 2.8"/><path d="M4.2 4.3C2.8 5.3 1.8 6.6 1.3 8c1.1 2.8 3.7 4.7 6.7 4.7 1.3 0 2.5-.4 3.6-1"/><path d="M9.9 3.6A6.5 6.5 0 0 1 14.7 8c-.5 1.2-1.3 2.3-2.3 3.1"/></svg>',
    narrow: '<svg viewBox="0 0 12 12" width="9.5" height="9.5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><line x1="2.5" y1="6" x2="9.5" y2="6"/></svg>',
    widen: '<svg viewBox="0 0 12 12" width="9.5" height="9.5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><line x1="6" y1="2.5" x2="6" y2="9.5"/><line x1="2.5" y1="6" x2="9.5" y2="6"/></svg>'
  };

  function ensureFirstVisStyle() {
    if (firstVisStyleInjected || typeof document === 'undefined' || !document.head) return;
    firstVisStyleInjected = true;
    if (document.getElementById('mfg-col-mgr-first-vis')) return;
    const stEl = document.createElement('style');
    stEl.id = 'mfg-col-mgr-first-vis';
    stEl.textContent = [
      'table:is(.ledger-table, .data-table) th.tbl-first-vis-cell, table:is(.ledger-table, .data-table) td.tbl-first-vis-cell { padding-inline-start: 12px; }',
      'table.m-grid th.tbl-first-vis-cell, table.m-grid td.tbl-first-vis-cell { padding-inline-start: 14px; }',
      'tr.rrow td.tbl-first-vis-cell { position: relative; z-index: 0; }',
      ':is(.ledger-table, .data-table) tbody td.tbl-first-vis-cell u.row-sel-dot { position: absolute; inset-inline-end: 3px; top: 50%; transform: translateY(-50%); margin-inline-start: 0; z-index: 3; box-shadow: 0 0 0 1.5px var(--surface); }',
      ':is(.ledger-table, .data-table) tbody td.tbl-first-vis-cell.td-has-inline-act u.row-sel-dot { position: static; inset-inline-end: auto; top: auto; transform: none; margin-inline-start: 4px; vertical-align: middle; box-shadow: none; pointer-events: auto; }',
      'td.tbl-first-vis-cell.td-has-sel-dot:not(.td-has-inline-act) > .void-btn.row-void-hover { inset-inline-end: 25px; }',
      'td.tbl-first-vis-cell.td-has-inline-act.td-has-sel-dot > .void-btn.row-void-hover { inset-inline-end: 4px; }',
      '.tbl-col-auto-tag { font-size: 9.5px; font-weight: 600; opacity: 0.62; margin-inline-start: 3px; }'
    ].join('\n');
    document.head.appendChild(stEl);
  }

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function slug(str) {
    return String(str || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48);
  }

  function clampWidth(w) {
    const n = Math.round(Number(w) || 96);
    return Math.max(MIN_COL_W, Math.min(MAX_COL_W, n));
  }

  function isSingleCorporationScope(stateObj) {
    const st = stateObj || (typeof window !== 'undefined' ? window.STATE : null);
    if (!st) return false;
    const co = String(st.company || '').trim();
    if (!co) return false;
    if (co === 'manufacturing-group') {
      return Array.isArray(st.allowedCompanyNames) && st.allowedCompanyNames.length === 1;
    }
    if (co.startsWith('industry:')) {
      return false;
    }
    return true;
  }

  function buildScopeSignature(stateObj) {
    if (!stateObj) return 'default';
    const v = String(stateObj.view || 'overview');
    const co = String(stateObj.company || '');
    const uk = String(stateObj.activeUnivRegKey || '');
    const tk = String(stateObj.activeTableKey || '');
    const pp = String(stateObj.pbiPage || '');
    const st = String(stateObj.activeStatement || '');
    const tv = stateObj.tableViews ? JSON.stringify(stateObj.tableViews) : '';
    const uck = String(stateObj.univConnTableKey || '');
    const ucv = String(stateObj.univConnView || '');
    const taxBrk = stateObj.showSalesTaxBreakdown ? 'tax1' : 'tax0';
    const offBk = (stateObj._officialScopeActive || stateObj.officialBookScope) ? 'off1' : 'off0';
    const demoInd = co === 'democompany' ? String(stateObj.demoCompanyIndustry || '') : '';
    return [v, co, demoInd, uk, tk, pp, st, tv, uck, ucv, taxBrk, offBk].join('|');
  }

  function getOrCreateState(tableId, createIfMissing) {
    if (!TABLE_COL_STATE.has(tableId)) {
      if (!createIfMissing) return null;
      TABLE_COL_STATE.set(tableId, {
        hiddenCols: new Set(),
        shownCols: new Set(),
        colWidths: new Map(),
        baseWidths: []
      });
    }
    return TABLE_COL_STATE.get(tableId);
  }

  function isStateCustomized(st) {
    if (!st) return false;
    return (st.hiddenCols && st.hiddenCols.size > 0) ||
           (st.shownCols && st.shownCols.size > 0) ||
           (st.colWidths && st.colWidths.size > 0);
  }

  function getTableId(table, idx) {
    if (table.dataset.colMgrId) return table.dataset.colMgrId;
    if (table.id) {
      table.dataset.colMgrId = 'tbl_id_' + table.id;
      return table.dataset.colMgrId;
    }
    const sortTh = table.querySelector('thead th[data-sort-view]');
    if (sortTh) {
      table.dataset.colMgrId = 'tbl_sv_' + sortTh.getAttribute('data-sort-view');
      return table.dataset.colMgrId;
    }
    const sgBox = table.closest('.pa-subgrid-box');
    if (sgBox) {
      const sgId = sgBox.getAttribute('data-subgrid-id') || slug((sgBox.querySelector('.pa-subgrid-title') || {}).textContent) || idx;
      table.dataset.colMgrId = 'tbl_sg_' + sgId;
      return table.dataset.colMgrId;
    }
    const hostPanel = table.closest('.pbi-panel, .panel-card, .panel, [id]');
    const pId = (hostPanel && hostPanel.id) ? hostPanel.id : 'panel';
    const titleEl = hostPanel ? hostPanel.querySelector('.pbi-panel-title, .panel-title, .ph h3, h3') : null;
    const tSlug = titleEl ? slug(titleEl.textContent) : ('idx_' + idx);
    const multiInHost = hostPanel && hostPanel.querySelectorAll('table').length > 1;
    table.dataset.colMgrId = multiInHost ? `tbl_${pId}_${tSlug}_${idx}` : `tbl_${pId}_${tSlug}`;
    return table.dataset.colMgrId;
  }

  function extractHeaderLabels(table) {
    const headRow = table.querySelector('thead tr');
    if (!headRow) return [];
    const ths = Array.from(headRow.children).filter(el => el.tagName === 'TH' || el.tagName === 'TD');
    return ths.map((th, i) => {
      if (th.dataset.colCleanLabel) return th.dataset.colCleanLabel;
      const clone = th.cloneNode(true);
      clone.querySelectorAll('.tbl-col-resizer, .tbl-th-tools, .th-filter-btn, .sr-only, i').forEach(el => el.remove());
      const raw = clone.textContent.replace(/[▲▼▾⧩]/g, '').replace(/\s+/g, ' ').trim();
      const label = raw || ('Column ' + (i + 1));
      th.dataset.colCleanLabel = label;
      return label;
    });
  }

  // Optional figure columns the renderer marked th.is-all-zero: every row of the filtered set (not
  // only the rows on screen) is zero. The renderer decides; this file only hides and offers them back.
  function getZeroAutoHiddenCols(table) {
    const out = new Set();
    // Only where the "Empty Columns" chip can be shown beside "Columns" (see mountTableControls).
    if (!table || table.dataset.colMgrHost !== '1') return out;
    const headRow = table.querySelector('thead tr');
    if (!headRow) return out;
    const ths = Array.from(headRow.children).filter(el => el.tagName === 'TH' || el.tagName === 'TD');
    if (ths.length < 2) return out;
    ths.forEach((th, ci) => {
      if (th.classList.contains('is-all-zero')) out.add(ci);
    });
    if (out.size >= ths.length) out.clear();
    return out;
  }

  // Optional columns the renderer marked th.is-default-hidden: hidden initially, toggleable in Columns.
  function getDefaultHiddenCols(table) {
    const out = new Set();
    if (!table) return out;
    const headRow = table.querySelector('thead tr');
    if (!headRow) return out;
    const ths = Array.from(headRow.children).filter(el => el.tagName === 'TH' || el.tagName === 'TD');
    if (ths.length < 2) return out;
    ths.forEach((th, ci) => {
      if ((th.classList.contains('is-default-hidden') || th.getAttribute('data-default-hidden') === '1')
        && !th.classList.contains('on')
        && !th.classList.contains('col-filtered')
        && !th.classList.contains('th-filtered')) {
        out.add(ci);
      }
    });
    if (out.size >= ths.length) out.clear();
    return out;
  }

  function getAutoHiddenCols(table, labelsOpt) {
    const out = getCoAutoHiddenCols(table, labelsOpt);
    getZeroAutoHiddenCols(table).forEach(ci => out.add(ci));
    getDefaultHiddenCols(table).forEach(ci => out.add(ci));
    const headRow = table && table.querySelector('thead tr');
    const n = headRow ? Array.from(headRow.children).filter(el => el.tagName === 'TH' || el.tagName === 'TD').length : 0;
    if (n && out.size >= n) out.clear();
    return out;
  }

  function getCoAutoHiddenCols(table, labelsOpt) {
    const out = new Set();
    if (!table || !currentSingleCorp) return out;
    if (table.hasAttribute('data-keep-co')) return out;
    const stGlobal = typeof window !== 'undefined' ? window.STATE : null;
    const singleRlsOnly = Boolean(stGlobal && Array.isArray(stGlobal.allowedCompanyNames) && stGlobal.allowedCompanyNames.length === 1);
    if (!singleRlsOnly && table.closest('#recordInspector, #entryModal')) return out;

    const headRow = table.querySelector('thead tr');
    if (!headRow) return out;
    const ths = Array.from(headRow.children).filter(el => el.tagName === 'TH' || el.tagName === 'TD');
    if (ths.length < 2) return out;
    const labels = labelsOpt || extractHeaderLabels(table);

    ths.forEach((th, ci) => {
      const lbl = String(labels[ci] || '').trim();
      const sortKey = String(th.getAttribute('data-sort-key') || '').trim().toLowerCase();
      if (/^(co\.?|company|bu)$/i.test(lbl) || sortKey === 'company') {
        out.add(ci);
      }
    });
    if (out.size >= ths.length) out.clear();
    return out;
  }

  // Empty columns that are hidden right now (a marked column ticked back on in the popover is not).
  function getHiddenZeroCols(table, st) {
    const zeroSet = getZeroAutoHiddenCols(table);
    if (!zeroSet.size) return { zeroSet, hidden: [] };
    const { eff } = computeEffectiveHidden(table, st, extractHeaderLabels(table).length);
    return { zeroSet, hidden: Array.from(zeroSet).filter(ci => eff.has(ci)) };
  }

  // Show the empty columns again, or hide them again. The choice lasts until the view, company or
  // table changes, like every other column choice here.
  function toggleZeroColumns(table) {
    if (!table || !table.dataset.colMgrId) return false;
    const tableId = table.dataset.colMgrId;
    const { zeroSet, hidden } = getHiddenZeroCols(table, getOrCreateState(tableId, false));
    if (!zeroSet.size) return false;
    const st = getOrCreateState(tableId, true);
    zeroSet.forEach(ci => {
      if (!hidden.length) st.shownCols.delete(ci);
      else {
        st.shownCols.add(ci);
        st.hiddenCols.delete(ci);
      }
    });
    if (!isStateCustomized(st)) TABLE_COL_STATE.delete(tableId);
    applyTableColumnState(table);
    return true;
  }

  // CSV export, selection copy and print keep the empty columns (payroll templates read columns by
  // position): show them for the call and hand back a function that hides them again.
  // A column the person hid by hand stays out.
  function showZeroColumnsFor(tables) {
    const touched = [];
    Array.from(tables || []).forEach(table => {
      if (!table || !table.dataset || !table.dataset.colMgrId) return;
      const tableId = table.dataset.colMgrId;
      const { hidden } = getHiddenZeroCols(table, getOrCreateState(tableId, false));
      const st = hidden.length ? getOrCreateState(tableId, true) : null;
      const added = st ? hidden.filter(ci => !st.hiddenCols.has(ci) && !st.shownCols.has(ci)) : [];
      if (!added.length) {
        if (st && !isStateCustomized(st)) TABLE_COL_STATE.delete(tableId);
        return;
      }
      added.forEach(ci => st.shownCols.add(ci));
      touched.push({ table, tableId, added });
      applyTableColumnState(table);
    });
    let done = false;
    return function restoreZeroColumns() {
      if (done) return;
      done = true;
      touched.forEach(({ table, tableId, added }) => {
        const st = getOrCreateState(tableId, false);
        if (st) {
          added.forEach(ci => st.shownCols.delete(ci));
          if (!isStateCustomized(st)) TABLE_COL_STATE.delete(tableId);
        }
        // The register may have been painted again meanwhile (print does not block on phones).
        const live = table.isConnected ? table : document.querySelector(`table[data-col-mgr-id="${CSS.escape(tableId)}"]`);
        if (live) applyTableColumnState(live);
      });
    };
  }

  function computeEffectiveHidden(table, st, colCount, labelsOpt) {
    const autoSet = getAutoHiddenCols(table, labelsOpt);
    const eff = new Set();
    autoSet.forEach(ci => {
      if (!(st && st.shownCols && st.shownCols.has(ci))) {
        eff.add(ci);
      }
    });
    if (st && st.hiddenCols) {
      st.hiddenCols.forEach(ci => eff.add(ci));
    }
    if (colCount > 0 && eff.size >= colCount) {
      const firstHidden = eff.values().next().value;
      eff.delete(firstHidden);
    }
    return { eff, autoSet };
  }

  function indexTableCells(table) {
    if (table._cellsIndexed) return;
    table._cellsIndexed = true;
    const headRow = table.querySelector('thead tr');
    const headColCount = headRow
      ? Array.from(headRow.children).filter(el => el.tagName === 'TH' || el.tagName === 'TD').reduce((s, el) => s + Math.max(1, Number(el.getAttribute('colspan') || 1)), 0)
      : 0;
    const rows = Array.from(table.querySelectorAll('thead tr, tbody tr, tfoot tr'));
    rows.forEach(tr => {
      const cells = Array.from(tr.children).filter(el => el.tagName === 'TH' || el.tagName === 'TD');
      const isTbody = Boolean(tr.parentElement && tr.parentElement.tagName === 'TBODY');
      const totalSpan = cells.reduce((s, el) => s + Math.max(1, Number(el.getAttribute('colspan') || 1)), 0);
      let excessHidden = (isTbody && headColCount > 0 && totalSpan > headColCount) ? (totalSpan - headColCount) : 0;
      let colCursor = 0;
      cells.forEach(cell => {
        if (excessHidden > 0 && cell.style && cell.style.display === 'none') {
          excessHidden -= 1;
          cell.removeAttribute('data-col-start');
          return;
        }
        let origSpan = Number(cell.getAttribute('data-col-orig-span') || 0);
        if (!origSpan || origSpan < 1) {
          origSpan = Math.max(1, Number(cell.getAttribute('colspan') || 1));
          cell.setAttribute('data-col-orig-span', String(origSpan));
        }
        cell.setAttribute('data-col-start', String(colCursor));
        colCursor += origSpan;
      });
    });
  }

  function snapshotBaseWidthsIfNeeded(table, st) {
    const headRow = table.querySelector('thead tr');
    if (!headRow) return;
    const ths = Array.from(headRow.children).filter(el => el.tagName === 'TH' || el.tagName === 'TD');
    const labels = extractHeaderLabels(table);
    if (!Array.isArray(table._naturalWidths) || table._naturalWidths.length !== ths.length) {
      const natWidths = ths.map(th => Math.round(th.getBoundingClientRect().width || 0));
      if (natWidths.some(w => w >= MIN_COL_W)) table._naturalWidths = natWidths;
    }
    const nat = Array.isArray(table._naturalWidths) && table._naturalWidths.length === ths.length ? table._naturalWidths : null;
    if (!st.baseWidths || st.baseWidths.length !== ths.length) {
      st.baseWidths = ths.map((th, i) => {
        const w = (nat && nat[i] >= MIN_COL_W) ? nat[i] : Math.round(th.getBoundingClientRect().width || 0);
        const fallback = /^(co\.?|bu)$/i.test(String(labels[i] || '').trim()) ? 68 : 96;
        return w >= MIN_COL_W ? w : fallback;
      });
    } else {
      ths.forEach((th, i) => {
        if (!st.baseWidths[i] || st.baseWidths[i] < MIN_COL_W) {
          const w = (nat && nat[i] >= MIN_COL_W) ? nat[i] : Math.round(th.getBoundingClientRect().width || 0);
          if (w >= MIN_COL_W) st.baseWidths[i] = w;
        }
      });
    }
  }

  function syncFirstVisibleCellArtifacts(table, firstVisCol) {
    if (!table._hadCol0Shift && firstVisCol <= 0) return;
    table._hadCol0Shift = firstVisCol > 0;
    const bodyRows = Array.from(table.querySelectorAll('tbody tr'));
    bodyRows.forEach(tr => {
      let col0Td = null;
      let firstVisTd = null;
      const hasIndexed = tr.querySelector('td[data-col-start]') !== null;
      for (let i = 0; i < tr.children.length; i++) {
        const cell = tr.children[i];
        if (cell.tagName !== 'TD') continue;
        const origSpan = Number(cell.getAttribute('data-col-orig-span') || cell.getAttribute('colspan') || 1);
        if (origSpan > 1) return;
        if (hasIndexed && !cell.hasAttribute('data-col-start')) continue;
        const start = cell.hasAttribute('data-col-start') ? Number(cell.getAttribute('data-col-start') || 0) : i;
        if (start === 0) col0Td = cell;
        if (start === firstVisCol) firstVisTd = cell;
      }
      if (firstVisCol > 0 && col0Td && firstVisTd && col0Td !== firstVisTd) {
        col0Td.querySelectorAll('.badge-app, .att-inline-badge, button.void-btn, .staff-hr-pack-inline-btn, .staff-id-scan-inline-btn').forEach(el => {
          el.setAttribute('data-from-col0', '1');
          firstVisTd.appendChild(el);
        });
        tr.querySelectorAll('[data-from-col0="1"]').forEach(el => {
          if (el.parentElement !== firstVisTd) firstVisTd.appendChild(el);
        });
        const dot = tr.querySelector('u.row-sel-dot');
        if (dot) firstVisTd.appendChild(dot);
        col0Td.classList.remove('td-has-sel-dot', 'td-has-inline-act', 'td-has-void-hover', 'td-has-rep-shift', 'td-void-armed');
        firstVisTd.classList.toggle('td-has-sel-dot', Boolean(dot));
        firstVisTd.classList.toggle('td-has-void-hover', Boolean(firstVisTd.querySelector('.void-btn.row-void-hover')));
        firstVisTd.classList.toggle('td-has-rep-shift', Boolean(firstVisTd.querySelector('.rep-shift-ico')));
        firstVisTd.classList.toggle('td-void-armed', Boolean(firstVisTd.querySelector('.void-btn.row-void-hover.armed')));
        firstVisTd.classList.toggle('td-has-inline-act', Boolean(firstVisTd.querySelector('.badge-app, .att-inline-badge, .void-btn:not(.row-void-hover)')));
      } else if (firstVisCol === 0 && col0Td) {
        let restoredAny = false;
        tr.querySelectorAll('[data-from-col0="1"]').forEach(el => {
          el.removeAttribute('data-from-col0');
          col0Td.appendChild(el);
          restoredAny = true;
        });
        const movedDot = tr.querySelector('td u.row-sel-dot');
        if (movedDot && (movedDot.parentElement !== col0Td || restoredAny)) {
          if (movedDot.parentElement && movedDot.parentElement !== col0Td) {
            movedDot.parentElement.classList.remove('td-has-sel-dot', 'td-has-inline-act', 'td-has-void-hover', 'td-has-rep-shift', 'td-void-armed');
          }
          col0Td.appendChild(movedDot);
        }
        col0Td.classList.toggle('td-has-sel-dot', Boolean(movedDot));
        col0Td.classList.toggle('td-has-void-hover', Boolean(col0Td.querySelector('.void-btn.row-void-hover')));
        col0Td.classList.toggle('td-has-rep-shift', Boolean(col0Td.querySelector('.rep-shift-ico')));
        col0Td.classList.toggle('td-void-armed', Boolean(col0Td.querySelector('.void-btn.row-void-hover.armed')));
        col0Td.classList.toggle('td-has-inline-act', Boolean(col0Td.querySelector('.badge-app, .att-inline-badge, .void-btn:not(.row-void-hover)')));
      }
    });
  }

  function canUseCssHideFastPath(table, colCount, widthMap) {
    if (widthMap.size > 0 || table._cellsIndexed) return false;
    const headRows = table.querySelectorAll('thead tr');
    if (headRows.length !== 1) return false;
    const headCells = headRows[0].children;
    let hc = 0;
    for (let i = 0; i < headCells.length; i++) {
      const el = headCells[i];
      if (el.tagName !== 'TH' && el.tagName !== 'TD') continue;
      if (Number(el.getAttribute('colspan') || 1) > 1) return false;
      hc++;
    }
    if (hc !== colCount) return false;
    const tbodySpans = table.querySelectorAll('tbody td[colspan], tbody th[colspan]');
    for (let i = 0; i < tbodySpans.length; i++) {
      const sc = tbodySpans[i];
      const tr = sc.parentElement;
      const origSpan = Number(sc.getAttribute('data-col-orig-span') || sc.getAttribute('colspan') || 1);
      if (origSpan > 1 && (!tr || tr.children.length > 1 || origSpan < colCount)) {
        return false;
      }
    }
    const tbody = table.tBodies && table.tBodies[0];
    if (tbody) {
      const bRows = tbody.rows;
      for (let r = 0; r < bRows.length; r++) {
        const br = bRows[r];
        if (!br || br.classList.contains('total-row') || br.classList.contains('totals-row') || br.classList.contains('empty-row') || br.classList.contains('extd-sum-row')) continue;
        let cc = 0;
        let spanSum = 0;
        for (let c = 0; c < br.children.length; c++) {
          const ch = br.children[c];
          if (ch.tagName !== 'TD' && ch.tagName !== 'TH') continue;
          cc += 1;
          spanSum += Number(ch.getAttribute('data-col-orig-span') || ch.getAttribute('colspan') || 1);
        }
        if (cc > 1) {
          if (cc !== colCount || spanSum !== colCount) return false;
          break;
        }
      }
    }
    return true;
  }

  function applyTableColumnState(table) {
    if (!table) return;
    const tableId = table.dataset.colMgrId;
    if (!tableId) return;
    const labels = extractHeaderLabels(table);
    const colCount = labels.length;
    if (colCount < 2) return;

    const st = getOrCreateState(tableId, false);
    const { eff: hiddenSet } = computeEffectiveHidden(table, st, colCount, labels);
    const widthMap = (st && st.colWidths) ? st.colWidths : new Map();
    const useFastNth = canUseCssHideFastPath(table, colCount, widthMap);
    syncMobilePinnedColumn(table, tableId, labels, hiddenSet, useFastNth || !table._cellsIndexed);

    if (hiddenSet.size === 0 && widthMap.size === 0 && !table._hadColCustom) {
      if (DYNAMIC_HIDE_CSS.delete(tableId) && !batchingDynHide) flushDynamicHideCss();
      // Empty columns shown again on an earlier paint: keep the chip that hides them.
      if (table.querySelector(':scope > thead th.is-all-zero')) updateToolbarControlUI(table);
      return;
    }
    table._hadColCustom = hiddenSet.size > 0 || widthMap.size > 0;
    ensureFirstVisStyle();

    const headRowForVis = table.querySelector('thead tr');
    const headThsForVis = headRowForVis
      ? Array.from(headRowForVis.children).filter(el => el.tagName === 'TH' || el.tagName === 'TD')
      : [];
    let firstVisCol = 0;
    for (let c = 0; c < colCount; c++) {
      const preHidTh = headThsForVis[c] && headThsForVis[c].style && headThsForVis[c].style.display === 'none';
      if (!hiddenSet.has(c) && !preHidTh) {
        firstVisCol = c;
        break;
      }
    }

    // Fast-path when no custom column widths are active: hide body columns via scoped :nth-child CSS
    // instead of indexing & mutating classLists on tens of thousands of <td> cells.
    if (useFastNth) {
      const headRow = table.querySelector('thead tr');
      let ci = 0;
      for (let i = 0; i < headRow.children.length; i++) {
        const cell = headRow.children[i];
        if (cell.tagName !== 'TH' && cell.tagName !== 'TD') continue;
        const isHidden = hiddenSet.has(ci);
        cell.classList.toggle('tbl-col-hidden', isHidden);
        cell.classList.toggle('tbl-first-vis-cell', firstVisCol > 0 && ci === firstVisCol);
        ci++;
      }

      if (hiddenSet.size > 0) {
        const escId = (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(tableId) : tableId.replace(/"/g, '\\"');
        const sels = [];
        hiddenSet.forEach(colIdx => {
          const nth = colIdx + 1;
          sels.push(`table[data-col-mgr-id="${escId}"] > tbody > tr > td:nth-child(${nth}):not([colspan])`);
          sels.push(`table[data-col-mgr-id="${escId}"] > tbody > tr > th:nth-child(${nth}):not([colspan])`);
        });
        DYNAMIC_HIDE_CSS.set(tableId, `${sels.join(', ')} { display: none !important; }`);
      } else {
        DYNAMIC_HIDE_CSS.delete(tableId);
      }
      if (!batchingDynHide) flushDynamicHideCss();

      const visTotal = colCount - hiddenSet.size;
      const tbodySpans = table.querySelectorAll('tbody td[colspan], tbody th[colspan]');
      for (let i = 0; i < tbodySpans.length; i++) {
        const sc = tbodySpans[i];
        if (!sc.hasAttribute('data-col-orig-span')) {
          sc.setAttribute('data-col-orig-span', sc.getAttribute('colspan') || String(colCount));
        }
        const origSpan = Number(sc.getAttribute('data-col-orig-span') || 1);
        if (origSpan > 1) {
          if (visTotal <= 0) {
            sc.classList.add('tbl-col-hidden');
            sc.setAttribute('colspan', '1');
          } else {
            sc.classList.remove('tbl-col-hidden');
            sc.setAttribute('colspan', String(visTotal));
          }
        }
      }

      const footRows = table.querySelectorAll('tfoot tr');
      for (let r = 0; r < footRows.length; r++) {
        const tr = footRows[r];
        if (!tr._footIndexed) {
          tr._footIndexed = true;
          let colCursor = 0;
          for (let i = 0; i < tr.children.length; i++) {
            const cell = tr.children[i];
            if (cell.tagName !== 'TH' && cell.tagName !== 'TD') continue;
            let origSpan = Number(cell.getAttribute('data-col-orig-span') || 0);
            if (!origSpan || origSpan < 1) {
              origSpan = Math.max(1, Number(cell.getAttribute('colspan') || 1));
              cell.setAttribute('data-col-orig-span', String(origSpan));
            }
            cell.setAttribute('data-col-start', String(colCursor));
            colCursor += origSpan;
          }
        }
        for (let i = 0; i < tr.children.length; i++) {
          const cell = tr.children[i];
          if (cell.tagName !== 'TH' && cell.tagName !== 'TD') continue;
          const start = Number(cell.getAttribute('data-col-start') || 0);
          const origSpan = Number(cell.getAttribute('data-col-orig-span') || 1);
          if (origSpan <= 1) {
            cell.classList.toggle('tbl-col-hidden', hiddenSet.has(start));
          } else {
            let visSpan = 0;
            for (let c = start; c < start + origSpan; c++) {
              if (!hiddenSet.has(c)) visSpan++;
            }
            if (visSpan <= 0) {
              cell.classList.add('tbl-col-hidden');
              cell.setAttribute('colspan', '1');
            } else {
              cell.classList.remove('tbl-col-hidden');
              cell.setAttribute('colspan', String(visSpan));
            }
          }
        }
      }

      if (firstVisCol > 0 || table._hadCol0Shift || table._lastFirstVisCol) {
        const prevFirst = table._lastFirstVisCol || 0;
        table._lastFirstVisCol = firstVisCol;
        const bodyRows = table.querySelectorAll('tbody tr');
        for (let r = 0; r < bodyRows.length; r++) {
          const tr = bodyRows[r];
          if (tr.children.length <= 1) continue;
          if (prevFirst > 0 && prevFirst !== firstVisCol && tr.children[prevFirst]) {
            tr.children[prevFirst].classList.remove('tbl-first-vis-cell');
          }
          if (firstVisCol > 0 && tr.children[firstVisCol]) {
            tr.children[firstVisCol].classList.add('tbl-first-vis-cell');
          }
        }
        syncFirstVisibleCellArtifacts(table, firstVisCol);
      }

      table.classList.remove('has-col-resize');
      table.style.removeProperty('width');
      table.style.removeProperty('min-width');
      const cgFast = table.querySelector(':scope > colgroup.tbl-col-mgr-colgroup');
      if (cgFast) cgFast.remove();
      updateToolbarControlUI(table);
      return;
    }

    if (DYNAMIC_HIDE_CSS.delete(tableId) && !batchingDynHide) {
      flushDynamicHideCss();
    }
    indexTableCells(table);
    syncMobilePinnedColumn(table, tableId, labels, hiddenSet, false);

    // 1. Apply column visibility & adjust colspans across thead, tbody, tfoot
    const allRows = Array.from(table.querySelectorAll('thead tr, tbody tr, tfoot tr'));
    allRows.forEach(tr => {
      const inFoot = tr.parentElement && tr.parentElement.tagName === 'TFOOT';
      Array.from(tr.children).forEach(cell => {
        if (cell.tagName !== 'TH' && cell.tagName !== 'TD') return;
        const start = Number(cell.getAttribute('data-col-start') || 0);
        const origSpan = Number(cell.getAttribute('data-col-orig-span') || 1);
        if (origSpan <= 1) {
          const isHidden = hiddenSet.has(start);
          cell.classList.toggle('tbl-col-hidden', isHidden);
          cell.classList.toggle('tbl-first-vis-cell', !inFoot && firstVisCol > 0 && start === firstVisCol);
        } else {
          cell.classList.remove('tbl-first-vis-cell');
          let visSpan = 0;
          for (let c = start; c < start + origSpan; c++) {
            if (!hiddenSet.has(c)) visSpan++;
          }
          if (visSpan <= 0) {
            cell.classList.add('tbl-col-hidden');
            cell.setAttribute('colspan', '1');
          } else {
            cell.classList.remove('tbl-col-hidden');
            cell.setAttribute('colspan', String(visSpan));
          }
        }
      });
    });

    syncFirstVisibleCellArtifacts(table, firstVisCol);

    // 2. Apply custom column widths
    const hasCustomWidths = widthMap.size > 0;
    let cg = table.querySelector(':scope > colgroup.tbl-col-mgr-colgroup');
    if (!hasCustomWidths) {
      table.classList.remove('has-col-resize');
      table.style.removeProperty('width');
      table.style.removeProperty('min-width');
      if (cg) cg.remove();
      table.querySelectorAll('.tbl-col-resized').forEach(cell => {
        cell.classList.remove('tbl-col-resized');
        cell.style.removeProperty('--col-custom-w');
      });
    } else {
      snapshotBaseWidthsIfNeeded(table, st);
      if (!cg) {
        cg = document.createElement('colgroup');
        cg.className = 'tbl-col-mgr-colgroup';
        table.insertBefore(cg, table.firstChild);
      }
      let totalVisWidth = 0;
      const colHtml = [];
      for (let ci = 0; ci < colCount; ci++) {
        const isHidden = hiddenSet.has(ci);
        const w = clampWidth(widthMap.has(ci) ? widthMap.get(ci) : (st.baseWidths[ci] || 96));
        if (!isHidden) totalVisWidth += w;
        colHtml.push(`<col style="${isHidden ? 'display:none;width:0px' : `width:${w}px`}">`);
      }
      cg.innerHTML = colHtml.join('');
      table.classList.add('has-col-resize');
      table.style.width = Math.max(180, totalVisWidth) + 'px';
      table.style.minWidth = '0px';

      allRows.forEach(tr => {
        Array.from(tr.children).forEach(cell => {
          const origSpan = Number(cell.getAttribute('data-col-orig-span') || 1);
          if (origSpan !== 1) {
            cell.classList.remove('tbl-col-resized');
            cell.style.removeProperty('--col-custom-w');
            return;
          }
          const ci = Number(cell.getAttribute('data-col-start') || 0);
          const w = clampWidth(widthMap.has(ci) ? widthMap.get(ci) : (st.baseWidths[ci] || 96));
          cell.classList.add('tbl-col-resized');
          cell.style.setProperty('--col-custom-w', w + 'px');
        });
      });
    }

    updateToolbarControlUI(table);
  }

  function toggleColumnVisible(table, colIdx, forceVisible) {
    if (!table) return false;
    const tableId = table.dataset.colMgrId;
    const labels = extractHeaderLabels(table);
    const colCount = labels.length;
    const st = getOrCreateState(tableId, true);
    snapshotBaseWidthsIfNeeded(table, st);
    const { eff: curEff, autoSet } = computeEffectiveHidden(table, st, colCount, labels);
    const currentlyHidden = curEff.has(colIdx);
    const wantVisible = forceVisible != null ? Boolean(forceVisible) : currentlyHidden;
    const isAutoCol = autoSet.has(colIdx);

    if (!wantVisible) {
      const visibleCount = colCount - curEff.size;
      if (visibleCount <= 1) return false; // Keep at least 1 column visible
      if (isAutoCol) {
        st.shownCols.delete(colIdx);
      } else {
        st.hiddenCols.add(colIdx);
      }
    } else {
      st.hiddenCols.delete(colIdx);
      if (isAutoCol) {
        st.shownCols.add(colIdx);
      }
    }

    if (!isStateCustomized(st)) {
      TABLE_COL_STATE.delete(tableId);
    }
    applyTableColumnState(table);
    return true;
  }

  function setColumnWidth(table, colIdx, targetWidthPx) {
    if (!table) return;
    const tableId = table.dataset.colMgrId;
    const st = getOrCreateState(tableId, true);
    snapshotBaseWidthsIfNeeded(table, st);
    const clamped = clampWidth(targetWidthPx);
    st.colWidths.set(colIdx, clamped);
    applyTableColumnState(table);
  }

  function nudgeColumnWidth(table, colIdx, deltaPx) {
    if (!table) return;
    const tableId = table.dataset.colMgrId;
    const st = getOrCreateState(tableId, true);
    snapshotBaseWidthsIfNeeded(table, st);
    const headRow = table.querySelector('thead tr');
    const ths = headRow ? Array.from(headRow.children) : [];
    const measured = ths[colIdx] ? Math.round(ths[colIdx].getBoundingClientRect().width || 0) : 0;
    const baseW = (st.baseWidths && st.baseWidths[colIdx] >= MIN_COL_W) ? st.baseWidths[colIdx] : (measured >= MIN_COL_W ? measured : 96);
    const curW = st.colWidths.has(colIdx) ? st.colWidths.get(colIdx) : baseW;
    setColumnWidth(table, colIdx, curW + deltaPx);
  }

  function resetSingleColumnWidth(table, colIdx) {
    if (!table) return;
    const tableId = table.dataset.colMgrId;
    const st = getOrCreateState(tableId, false);
    if (!st) return;
    st.colWidths.delete(colIdx);
    if (!isStateCustomized(st)) {
      TABLE_COL_STATE.delete(tableId);
    }
    applyTableColumnState(table);
  }

  // Saved views (js/saved_views.js) keep a layout by header label, not by position, so a view still
  // applies when a column is added or reordered later.
  function exportLayout(table) {
    if (!table || !table.dataset.colMgrId) return { hidden: [], shown: [], widths: {} };
    const st = getOrCreateState(table.dataset.colMgrId, false);
    const labels = extractHeaderLabels(table);
    if (!st) return { hidden: [], shown: [], widths: {} };
    const widths = {};
    const widthsIdx = {};
    (st.colWidths || new Map()).forEach((w, ci) => {
      if (labels[ci]) widths[labels[ci]] = clampWidth(w);
      widthsIdx[ci] = clampWidth(w);
    });
    return {
      hidden: Array.from(st.hiddenCols || []).map(ci => labels[ci]).filter(Boolean),
      shown: Array.from(st.shownCols || []).map(ci => labels[ci]).filter(Boolean),
      widths,
      // Positions too: header labels change with the language, the column order does not.
      n: labels.length,
      hiddenIdx: Array.from(st.hiddenCols || []),
      shownIdx: Array.from(st.shownCols || []),
      widthsIdx
    };
  }

  function importLayout(table, layout) {
    if (!table || !table.dataset.colMgrId || !layout || typeof layout !== 'object') return;
    const tableId = table.dataset.colMgrId;
    const labels = extractHeaderLabels(table);
    const idxByLabel = new Map();
    labels.forEach((l, i) => { if (!idxByLabel.has(l)) idxByLabel.set(l, i); });
    const pick = arr => (Array.isArray(arr) ? arr : []).map(l => idxByLabel.get(String(l))).filter(i => i != null);
    const asIdx = arr => (Array.isArray(arr) ? arr : []).map(Number).filter(i => Number.isInteger(i) && i >= 0 && i < labels.length);
    // Labels first; when they do not match (another language) and the column count is the same, positions.
    const listedLabels = (Array.isArray(layout.hidden) ? layout.hidden.length : 0) + (Array.isArray(layout.shown) ? layout.shown.length : 0);
    const labelHits = pick(layout.hidden).length + pick(layout.shown).length;
    const usePositions = Number(layout.n) === labels.length && labelHits < listedLabels;
    TABLE_COL_STATE.delete(tableId);
    const st = getOrCreateState(tableId, true);
    st.hiddenCols = new Set(usePositions ? asIdx(layout.hiddenIdx) : pick(layout.hidden));
    st.shownCols = new Set(usePositions ? asIdx(layout.shownIdx) : pick(layout.shown));
    const byLabel = Object.entries(layout.widths && typeof layout.widths === 'object' ? layout.widths : {})
      .map(([l, w]) => [idxByLabel.get(String(l)), w]).filter(([i]) => i != null);
    const byIdx = Number(layout.n) === labels.length
      ? Object.entries(layout.widthsIdx && typeof layout.widthsIdx === 'object' ? layout.widthsIdx : {}).map(([i, w]) => [Number(i), w]).filter(([i]) => Number.isInteger(i) && i >= 0 && i < labels.length)
      : [];
    const widthEntries = byLabel.length >= byIdx.length ? byLabel : byIdx;
    if (widthEntries.length) snapshotBaseWidthsIfNeeded(table, st);
    widthEntries.forEach(([i, w]) => st.colWidths.set(i, clampWidth(w)));
    if (!isStateCustomized(st)) TABLE_COL_STATE.delete(tableId);
    applyTableColumnState(table);
  }

  function resetTableToDefault(table) {
    if (!table) return;
    const tableId = table.dataset.colMgrId;
    if (tableId) TABLE_COL_STATE.delete(tableId);
    applyTableColumnState(table);
  }

  function resetAllTablesToDefault() {
    TABLE_COL_STATE.clear();
    DYNAMIC_HIDE_CSS.clear();
    MOB_PIN_CSS.clear();
    openPopoverTableId = '';
    batchingDynHide = true;
    try {
      document.querySelectorAll('table[data-col-mgr-id]').forEach(table => {
        applyTableColumnState(table);
      });
    } finally {
      batchingDynHide = false;
      flushDynamicHideCss();
      flushMobilePinCss();
    }
  }

  function renderPopoverInnerHtml(table) {
    const tableId = table.dataset.colMgrId;
    const labels = extractHeaderLabels(table);
    const colCount = labels.length;
    const st = getOrCreateState(tableId, false);
    const { eff: hiddenSet, autoSet } = computeEffectiveHidden(table, st, colCount, labels);
    const widthMap = (st && st.colWidths) ? st.colWidths : new Map();
    const visibleCount = colCount - hiddenSet.size;
    const customized = isStateCustomized(st);
    const coSet = getCoAutoHiddenCols(table, labels);
    const zeroSet = getZeroAutoHiddenCols(table);
    const defSet = getDefaultHiddenCols(table);

    const headRow = table.querySelector('thead tr');
    const ths = headRow ? Array.from(headRow.children) : [];

    return `
      <div class="tbl-col-pop-head">
        <div class="tbl-col-pop-title">
          <strong>Columns (${visibleCount}/${colCount})</strong>
          <small>Hide/show or widen/narrow · reverts to default</small>
        </div>
        <button type="button" class="tbl-col-pop-reset" data-col-pop-reset="${esc(tableId)}" ${customized ? '' : 'disabled'} data-ui-tip="Revert all hidden columns and column widths back to default">
          ${ICONS.reset}<span>Default</span>
        </button>
      </div>
      <div class="tbl-col-pop-list" role="group" aria-label="Table columns">
        ${labels.map((lbl, ci) => {
          const isHidden = hiddenSet.has(ci);
          const isZero = zeroSet.has(ci);
          const isAuto = coSet.has(ci) && !isZero;
          const isDefHidden = defSet.has(ci) && !isZero && !isAuto;
          const hasCustomW = widthMap.has(ci);
          const measuredW = ths[ci] && !isHidden ? Math.round(ths[ci].getBoundingClientRect().width || 0) : ((st && st.baseWidths && st.baseWidths[ci]) || 0);
          const dispW = hasCustomW ? `${widthMap.get(ci)}px` : (measuredW ? `${measuredW}px` : 'Auto');
          const disableHide = !isHidden && visibleCount <= 1;
          const tipSuffix = isAuto
            ? ' (Auto-hidden when 1 corporation is selected)'
            : (isDefHidden ? ' (Optional column, hidden by default)' : '');
          return `
            <div class="tbl-col-pop-row ${isHidden ? 'is-hidden' : ''} ${hasCustomW ? 'is-resized' : ''}" data-col-idx="${ci}">
              <label class="tbl-col-pop-chk">
                <input type="checkbox" data-col-toggle-idx="${ci}" ${isHidden ? '' : 'checked'} ${disableHide ? 'disabled' : ''}>
                <span class="tbl-col-pop-name" data-ui-tip="${esc(lbl)}${tipSuffix}">${esc(lbl)}${isAuto ? '<em class="tbl-col-auto-tag">(Single Co.)</em>' : ''}${isZero ? '<em class="tbl-col-auto-tag" data-ui-tip="Blank or zero on every row in this view">(Empty)</em>' : ''}${isDefHidden ? '<em class="tbl-col-auto-tag" data-ui-tip="Optional column, hidden by default">(Optional)</em>' : ''}</span>
              </label>
              <div class="tbl-col-pop-size">
                <button type="button" class="tbl-col-sz-btn" data-col-narrow-idx="${ci}" ${isHidden ? 'disabled' : ''} data-ui-tip="Narrow ${esc(lbl)} (−${STEP_COL_W}px)" aria-label="Narrow ${esc(lbl)}">−</button>
                <button type="button" class="tbl-col-sz-val ${hasCustomW ? 'custom' : ''}" data-col-reset-w-idx="${ci}" ${isHidden ? 'disabled' : ''} data-ui-tip="${hasCustomW ? 'Click to revert this column width to default' : 'Current column width'}">${esc(dispW)}</button>
                <button type="button" class="tbl-col-sz-btn" data-col-widen-idx="${ci}" ${isHidden ? 'disabled' : ''} data-ui-tip="Widen ${esc(lbl)} (+${STEP_COL_W}px)" aria-label="Widen ${esc(lbl)}">+</button>
              </div>
            </div>
          `;
        }).join('')}
      </div>
      <div class="tbl-col-pop-foot">
        <span>Drag any column border to resize · Double-click border or click <b>Default</b> to revert</span>
      </div>
    `;
  }

  function updateToolbarControlUI(table) {
    const tableId = table.dataset.colMgrId;
    if (!tableId) return;
    const mgrWrap = document.querySelector(`.tbl-col-mgr-wrap[data-for-table="${CSS.escape(tableId)}"]`);
    if (!mgrWrap) return;

    const labels = extractHeaderLabels(table);
    const colCount = labels.length;
    const st = getOrCreateState(tableId, false);
    const { eff: hiddenSet } = computeEffectiveHidden(table, st, colCount, labels);
    const manualHiddenCount = (st && st.hiddenCols) ? st.hiddenCols.size : 0;
    const manualShownCount = (st && st.shownCols) ? st.shownCols.size : 0;
    const resizedCount = (st && st.colWidths) ? st.colWidths.size : 0;
    const customized = manualHiddenCount > 0 || manualShownCount > 0 || resizedCount > 0;
    const visibleCount = colCount - hiddenSet.size;

    const triggerBtn = mgrWrap.querySelector('.tbl-col-trigger-btn');
    const resetBtn = mgrWrap.querySelector('.tbl-col-inline-reset');
    const popover = mgrWrap.querySelector('.tbl-col-popover');

    if (triggerBtn) {
      triggerBtn.classList.toggle('is-customized', customized);
      const countBadge = (manualHiddenCount > 0 || manualShownCount > 0)
        ? ` <span class="tbl-col-badge">${visibleCount}/${colCount}</span>`
        : (resizedCount > 0 ? ` <span class="tbl-col-badge">${resizedCount}W</span>` : '');
      triggerBtn.innerHTML = `${ICONS.cols}<span class="tbl-col-btn-lbl">Columns</span>${countBadge}`;
    }

    if (resetBtn) {
      resetBtn.hidden = !customized;
    }

    syncZeroChip(table, mgrWrap, st);

    if (popover && !popover.hidden) {
      const existingRows = popover.querySelectorAll('.tbl-col-pop-row');
      if (existingRows.length !== colCount) {
        popover.innerHTML = renderPopoverInnerHtml(table);
      } else {
        const widthMap = (st && st.colWidths) ? st.colWidths : new Map();
        const headRow = table.querySelector('thead tr');
        const ths = headRow ? Array.from(headRow.children) : [];
        const titleStrong = popover.querySelector('.tbl-col-pop-title strong');
        if (titleStrong) titleStrong.textContent = `Columns (${visibleCount}/${colCount})`;
        const popReset = popover.querySelector('.tbl-col-pop-reset');
        if (popReset) popReset.disabled = !customized;
        existingRows.forEach((rowEl, ci) => {
          const isHidden = hiddenSet.has(ci);
          const hasCustomW = widthMap.has(ci);
          const measuredW = ths[ci] && !isHidden ? Math.round(ths[ci].getBoundingClientRect().width || 0) : ((st && st.baseWidths && st.baseWidths[ci]) || 0);
          const dispW = hasCustomW ? `${widthMap.get(ci)}px` : (measuredW ? `${measuredW}px` : 'Auto');
          const disableHide = !isHidden && visibleCount <= 1;
          rowEl.classList.toggle('is-hidden', isHidden);
          rowEl.classList.toggle('is-resized', hasCustomW);
          const chk = rowEl.querySelector('[data-col-toggle-idx]');
          if (chk) {
            chk.checked = !isHidden;
            chk.disabled = disableHide;
          }
          const narrowBtn = rowEl.querySelector('[data-col-narrow-idx]');
          if (narrowBtn) narrowBtn.disabled = isHidden;
          const widenBtn = rowEl.querySelector('[data-col-widen-idx]');
          if (widenBtn) widenBtn.disabled = isHidden;
          const valBtn = rowEl.querySelector('[data-col-reset-w-idx]');
          if (valBtn) {
            valBtn.disabled = isHidden;
            valBtn.classList.toggle('custom', hasCustomW);
            valBtn.textContent = dispW;
            valBtn.setAttribute('data-ui-tip', hasCustomW ? 'Click to revert this column width to default' : 'Current column width');
          }
        });
      }
    }
  }

  // The chip beside "Columns" that says how many empty (blank or zero) columns are hidden and brings them back.
  // It stays on screen while they are shown (reading "Hide Empty Columns"), so nothing is hidden silently.
  function syncZeroChip(table, mgrWrap, st) {
    if (!table || !mgrWrap) return;
    const { zeroSet, hidden } = getHiddenZeroCols(table, st);
    let chip = mgrWrap.querySelector(':scope > .tbl-col-zero-chip');
    if (!zeroSet.size) {
      if (chip) chip.hidden = true;
      return;
    }
    if (!chip) {
      chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'btn btn-ghost-bar tbl-col-zero-chip';
      chip.setAttribute('data-col-zero-toggle', table.dataset.colMgrId || '');
      const trig = mgrWrap.querySelector(':scope > .tbl-col-trigger-btn');
      if (trig) mgrWrap.insertBefore(chip, trig);
      else mgrWrap.appendChild(chip);
    }
    const shown = hidden.length === 0;
    const state = shown ? 'shown' : 'hidden';
    if (chip.dataset.zeroState !== state || chip.dataset.zeroCount !== String(hidden.length) || chip.hidden) {
      chip.hidden = false;
      chip.dataset.zeroState = state;
      chip.dataset.zeroCount = String(hidden.length);
      chip.classList.toggle('is-showing', shown);
      chip.setAttribute('aria-pressed', shown ? 'true' : 'false');
      if (shown) {
        chip.setAttribute('data-ui-tip', 'Hide the columns that are blank or zero on every row in this view');
        chip.setAttribute('aria-label', 'Hide the columns that are blank or zero on every row in this view');
        chip.innerHTML = `${ICONS.hide}<span class="tbl-col-zero-lbl">Hide Empty Columns</span>`;
      } else {
        chip.setAttribute('data-ui-tip', 'Columns that are blank or zero on every row in this view are hidden. Click to show them');
        chip.setAttribute('aria-label', 'Columns that are blank or zero on every row in this view are hidden. Click to show them');
        chip.innerHTML = `<span class="tbl-col-badge" data-no-i18n="1">${hidden.length}</span><span class="tbl-col-zero-lbl">Empty Columns</span>`;
      }
    }
  }

  function ensureToolbarActionSlot(tb) {
    if (!tb) return null;
    const directDivs = Array.from(tb.children).filter(el => el.tagName === 'DIV');
    if (directDivs.length >= 2) {
      return directDivs[directDivs.length - 1];
    }
    if (directDivs.length === 1) {
      let autoSlot = tb.querySelector(':scope > .tb-auto-actions');
      if (!autoSlot) {
        autoSlot = document.createElement('div');
        autoSlot.className = 'tb-auto-actions';
        tb.appendChild(autoSlot);
      }
      return autoSlot;
    }
    return tb;
  }

  function findOrAttachControlHost(table) {
    const wrap = table.closest('.table-wrap, .table-scroll, .rdl-table-wrap');
    if (!wrap) return null;

    // Look for an immediately preceding toolbar or header inside the same card/panel
    const prev = wrap.previousElementSibling;
    if (prev && prev.classList.contains('table-toolbar')) {
      return { host: ensureToolbarActionSlot(prev), prepend: true };
    }
    if (prev && prev.classList.contains('pa-table-control-deck')) {
      const tb = prev.querySelector(':scope > .table-toolbar');
      if (tb) return { host: ensureToolbarActionSlot(tb), prepend: true };
    }
    if (prev && prev.classList.contains('col-filter-bar') && prev.previousElementSibling) {
      const prev2 = prev.previousElementSibling;
      if (prev2.classList.contains('table-toolbar')) {
        return { host: ensureToolbarActionSlot(prev2), prepend: true };
      }
      if (prev2.classList.contains('pa-table-control-deck')) {
        const tb = prev2.querySelector(':scope > .table-toolbar');
        if (tb) return { host: ensureToolbarActionSlot(tb), prepend: true };
      }
    }
    const parentCard = wrap.parentElement;
    if (parentCard) {
      const tb = parentCard.querySelector(':scope > .table-toolbar, :scope > .pa-table-control-deck > .table-toolbar');
      if (tb) {
        return { host: ensureToolbarActionSlot(tb), prepend: true };
      }
      const cteRight = parentCard.querySelector(':scope > .cte-header > .cte-actions');
      if (cteRight) {
        return { host: cteRight, prepend: false };
      }
      const cutoffBar = parentCard.querySelector(':scope > .payroll-cutoff-bar:not(.is-pbi)');
      if (cutoffBar) {
        let actSlot = cutoffBar.querySelector(':scope > .payroll-bar-aux > .payroll-bar-actions');
        if (!actSlot) {
          const aux = cutoffBar.querySelector(':scope > .payroll-bar-aux') || cutoffBar;
          actSlot = document.createElement('div');
          actSlot.className = 'payroll-bar-actions';
          aux.appendChild(actSlot);
        }
        return { host: actSlot, prepend: false };
      }
      const pbiHdr = parentCard.querySelector(':scope > .pbi-panel-hdr');
      if (pbiHdr) {
        return { host: pbiHdr, prepend: false };
      }
      const panelHead = parentCard.querySelector(':scope > .panel-head');
      if (panelHead) {
        const panelActions = panelHead.querySelector(':scope > .panel-actions, :scope > .panel-meta');
        if (panelActions) {
          return { host: panelActions, prepend: true };
        }
        return { host: panelHead, prepend: false };
      }
      const sgBar = parentCard.querySelector(':scope > .pa-subgrid-bar');
      if (sgBar) {
        const tools = sgBar.querySelector('.pa-subgrid-tools') || sgBar;
        return { host: tools, prepend: true };
      }
      const ph = parentCard.querySelector(':scope > .ph');
      if (ph) {
        return { host: ph, prepend: false };
      }
      const rdlBar = parentCard.querySelector('.rdl-toolbar-right, .rdl-tb-right');
      if (rdlBar) {
        return { host: rdlBar, prepend: true };
      }
    }
    const rdlShell = table.closest('.rdl-viewer-shell');
    if (rdlShell) {
      const rdlBar = rdlShell.querySelector('.rdl-tb-right');
      if (rdlBar && table === rdlShell.querySelector('table.rdl-table')) {
        return { host: rdlBar, prepend: true };
      }
    }
    return null;
  }

  function syncPopoverAlignLeft(popover) {
    if (!popover) return;
    popover.classList.remove('align-left');
    if ((window.innerWidth || 1280) > 860) {
      try {
        const r = popover.getBoundingClientRect();
        if (r.left < 12) popover.classList.add('align-left');
      } catch (_) {}
    }
  }

  function mountTableControls(table, idx) {
    const headRow = table.querySelector('thead tr');
    if (!headRow) return;
    const ths = Array.from(headRow.children).filter(el => el.tagName === 'TH' || el.tagName === 'TD');
    if (table.classList.contains('ledger-table')) {
      const thCount = headRow.querySelectorAll(':scope > th').length;
      table.classList.toggle('tbl-cols-10', thCount >= 10);
      table.classList.toggle('tbl-cols-13', thCount >= 13);
      table.classList.toggle('tbl-cols-16', thCount >= 16);
      table.classList.toggle('tbl-cols-19', thCount >= 19);
    }
    if (ths.length < 2) return;

    const tableId = getTableId(table, idx);
    extractHeaderLabels(table);

    // 1. Enhance every <th> with cloned prototype controls + single thead delegated listeners
    const thead = table.querySelector('thead');
    if (thead && thead.dataset.colMgrCaptureWired !== '1') {
      thead.dataset.colMgrCaptureWired = '1';
      thead.addEventListener('click', e => {
        const toolBtn = e.target.closest('.tbl-th-tools button');
        if (toolBtn) {
          e.stopPropagation();
          e.preventDefault();
          const th = toolBtn.closest('th, td');
          const ci = th ? Number(th.getAttribute('data-col-idx')) : -1;
          if (ci >= 0) {
            if (toolBtn.hasAttribute('data-th-narrow')) nudgeColumnWidth(table, ci, -STEP_COL_W);
            else if (toolBtn.hasAttribute('data-th-widen')) nudgeColumnWidth(table, ci, STEP_COL_W);
            else if (toolBtn.hasAttribute('data-th-hide')) toggleColumnVisible(table, ci, false);
          }
          return;
        }
        if (Date.now() - lastResizeEndAt < 260 || e.target.closest('.tbl-col-resizer')) {
          e.stopPropagation();
          e.preventDefault();
        }
      }, true);
      thead.addEventListener('dblclick', e => {
        const resizer = e.target.closest('.tbl-col-resizer');
        if (!resizer) return;
        e.stopPropagation();
        e.preventDefault();
        lastResizeEndAt = Date.now();
        const th = resizer.closest('th, td');
        const ci = th ? Number(th.getAttribute('data-col-idx')) : -1;
        if (ci >= 0) resetSingleColumnWidth(table, ci);
      });
      thead.addEventListener('pointerdown', e => {
        if (e.button && e.button !== 0) return;
        const resizer = e.target.closest('.tbl-col-resizer');
        if (!resizer) return;
        const th = resizer.closest('th, td');
        const ci = th ? Number(th.getAttribute('data-col-idx')) : -1;
        if (ci < 0) return;
        e.stopPropagation();
        e.preventDefault();
        const curTableId = getTableId(table, idx);
        const st = getOrCreateState(curTableId, true);
        snapshotBaseWidthsIfNeeded(table, st);
        const startX = e.clientX;
        const startW = Math.round(th.getBoundingClientRect().width || st.baseWidths[ci] || 96);
        resizer.classList.add('dragging');
        document.body.classList.add('is-col-resizing');
        try { resizer.setPointerCapture(e.pointerId); } catch (_) {}

        const onMove = moveEv => {
          const delta = moveEv.clientX - startX;
          setColumnWidth(table, ci, startW + delta);
        };
        const onUp = upEv => {
          lastResizeEndAt = Date.now();
          resizer.classList.remove('dragging');
          document.body.classList.remove('is-col-resizing');
          try { resizer.releasePointerCapture(upEv.pointerId); } catch (_) {}
          resizer.removeEventListener('pointermove', onMove);
          resizer.removeEventListener('pointerup', onUp);
          resizer.removeEventListener('pointercancel', onUp);
        };
        resizer.addEventListener('pointermove', onMove);
        resizer.addEventListener('pointerup', onUp);
        resizer.addEventListener('pointercancel', onUp);
      });
    }

    const protos = getThControlProtos();
    ths.forEach((th, ci) => {
      const ciStr = String(ci);
      th.setAttribute('data-col-idx', ciStr);
      if (!th.querySelector('.tbl-th-tools')) {
        const tools = protos.tools.cloneNode(true);
        tools.children[0].setAttribute('data-th-narrow', ciStr);
        tools.children[1].setAttribute('data-th-widen', ciStr);
        tools.children[2].setAttribute('data-th-hide', ciStr);
        th.appendChild(tools);
      }
      if (!th.querySelector('.tbl-col-resizer')) {
        th.appendChild(protos.resizer.cloneNode(true));
      }
    });

    // 2. Mount toolbar "Columns" + "↺ Default" control
    const targetInfo = findOrAttachControlHost(table);
    if (targetInfo && targetInfo.host) {
      const host = targetInfo.host;
      let existing = host.querySelector(`.tbl-col-mgr-wrap[data-for-table="${CSS.escape(tableId)}"]`);
      if (!existing) {
        // Remove any stale col-mgr-wrap inside this host if table key changed (e.g. Universal Registry or 34-Table Hub tab switch)
        host.querySelectorAll(':scope > .tbl-col-mgr-wrap').forEach(el => el.remove());

        const mgr = document.createElement('div');
        mgr.className = 'tbl-col-mgr-wrap';
        mgr.setAttribute('data-for-table', tableId);
        mgr.innerHTML = `
          <button type="button" class="btn btn-ghost-bar tbl-col-inline-reset" data-col-inline-reset="${esc(tableId)}" hidden data-ui-tip="Revert hidden columns and column widths back to default" aria-label="Revert hidden columns and column widths back to default">
            ${ICONS.reset}<span>Default</span>
          </button>
          <button type="button" class="btn btn-ghost-bar tbl-col-trigger-btn" data-col-trigger="${esc(tableId)}" aria-haspopup="dialog" aria-expanded="false" data-ui-tip="Hide or show columns &amp; widen or narrow column widths" aria-label="Hide or show columns &amp; widen or narrow column widths">
            ${ICONS.cols}<span class="tbl-col-btn-lbl">Columns</span>
          </button>
          <div class="tbl-col-popover" data-col-popover="${esc(tableId)}" hidden></div>
        `;

        const triggerBtn = mgr.querySelector('.tbl-col-trigger-btn');
        const inlineResetBtn = mgr.querySelector('.tbl-col-inline-reset');
        const popover = mgr.querySelector('.tbl-col-popover');

        triggerBtn.addEventListener('click', e => {
          e.stopPropagation();
          const willOpen = popover.hidden;
          closeAllColumnPopovers(willOpen ? tableId : '');
          if (willOpen) {
            openPopoverTableId = tableId;
            popover.innerHTML = renderPopoverInnerHtml(table);
            popover.hidden = false;
            triggerBtn.setAttribute('aria-expanded', 'true');
            syncPopoverAlignLeft(popover);
          }
        });

        inlineResetBtn.addEventListener('click', e => {
          e.stopPropagation();
          resetTableToDefault(table);
        });

        // The empty-columns chip is added later by syncZeroChip, so listen on the wrap.
        mgr.addEventListener('click', e => {
          const zeroBtn = e.target.closest('[data-col-zero-toggle]');
          if (!zeroBtn || !mgr.contains(zeroBtn)) return;
          e.stopPropagation();
          e.preventDefault();
          const liveTable = document.querySelector(`table[data-col-mgr-id="${CSS.escape(tableId)}"]`) || table;
          toggleZeroColumns(liveTable);
        });

        popover.addEventListener('click', e => {
          e.stopPropagation();
          const resetBtn = e.target.closest('[data-col-pop-reset]');
          if (resetBtn) {
            resetTableToDefault(table);
            return;
          }
          const narrowBtn = e.target.closest('[data-col-narrow-idx]');
          if (narrowBtn) {
            const ci = Number(narrowBtn.getAttribute('data-col-narrow-idx'));
            nudgeColumnWidth(table, ci, -STEP_COL_W);
            return;
          }
          const widenBtn = e.target.closest('[data-col-widen-idx]');
          if (widenBtn) {
            const ci = Number(widenBtn.getAttribute('data-col-widen-idx'));
            nudgeColumnWidth(table, ci, STEP_COL_W);
            return;
          }
          const resetWBtn = e.target.closest('[data-col-reset-w-idx]');
          if (resetWBtn) {
            const ci = Number(resetWBtn.getAttribute('data-col-reset-w-idx'));
            resetSingleColumnWidth(table, ci);
          }
        });

        popover.addEventListener('change', e => {
          e.stopPropagation();
          const chk = e.target.closest('[data-col-toggle-idx]');
          if (chk) {
            const ci = Number(chk.getAttribute('data-col-toggle-idx'));
            toggleColumnVisible(table, ci, chk.checked);
          }
        });

        if (targetInfo.prepend && host.firstChild) {
          host.insertBefore(mgr, host.firstChild);
        } else {
          host.appendChild(mgr);
        }
        existing = mgr;
      }
      table.dataset.colMgrHost = '1';
      // Saved views sit beside "Columns" on workspace tables (not inside forms or the 360 inspector).
      if (window.MFG_SAVED_VIEWS && !table.closest('#recordInspector, #entryModal, #inspModifyDrawer')) {
        try { window.MFG_SAVED_VIEWS.mount(existing, table, tableId); } catch (_) {}
      }

      if (openPopoverTableId === tableId) {
        const pop = existing.querySelector('.tbl-col-popover');
        const trig = existing.querySelector('.tbl-col-trigger-btn');
        if (pop && trig) {
          pop.innerHTML = renderPopoverInnerHtml(table);
          pop.hidden = false;
          trig.setAttribute('aria-expanded', 'true');
          syncPopoverAlignLeft(pop);
        }
      }
    }

    // 3. Apply any active in-memory & scope-driven column state for this table
    applyTableColumnState(table);
  }

  function closeAllColumnPopovers(exceptTableId) {
    document.querySelectorAll('.tbl-col-mgr-wrap').forEach(wrap => {
      const tid = wrap.getAttribute('data-for-table') || '';
      if (exceptTableId && tid === exceptTableId) return;
      const pop = wrap.querySelector('.tbl-col-popover');
      const trig = wrap.querySelector('.tbl-col-trigger-btn');
      if (pop) pop.hidden = true;
      if (trig) trig.setAttribute('aria-expanded', 'false');
    });
    if (!exceptTableId) openPopoverTableId = '';
  }

  function ensureGlobalListeners() {
    if (globalListenersWired) return;
    globalListenersWired = true;
    let downInsideMgr = false;
    document.addEventListener('mousedown', e => {
      downInsideMgr = Boolean(openPopoverTableId && e.target && e.target.closest && e.target.closest('.tbl-col-mgr-wrap'));
    }, true);
    document.addEventListener('click', e => {
      const wasDownInside = downInsideMgr;
      downInsideMgr = false;
      if (!openPopoverTableId || wasDownInside) return;
      if (!e.target.closest('.tbl-col-mgr-wrap')) {
        closeAllColumnPopovers('');
      }
    });
    // A printed register carries its empty columns too.
    let restoreAfterPrint = null;
    window.addEventListener('beforeprint', () => {
      if (restoreAfterPrint) restoreAfterPrint();
      restoreAfterPrint = showZeroColumnsFor(document.querySelectorAll('table[data-col-mgr-id]'));
    });
    window.addEventListener('afterprint', () => {
      if (restoreAfterPrint) restoreAfterPrint();
      restoreAfterPrint = null;
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && openPopoverTableId) {
        e.preventDefault();
        e.stopPropagation();
        closeAllColumnPopovers('');
      }
    });
  }

  const ALL_CHIP_SELECTOR = [
    '.filter-chip[data-chip="all"]',
    '.filter-chip[data-cf-chip="all"]',
    '.filter-chip[data-part-chip="all"]',
    '.filter-chip[data-uhealth-chip="all"]',
    '.filter-chip[data-vat-chip="all"]',
    '.filter-chip[data-wf-audit-chip="all"]',
    '.filter-chip[data-staff-id-vault-chip="all"]'
  ].join(', ');

  function enhanceToolbarStructure(root) {
    const toolbars = Array.from((root || document).querySelectorAll('.table-toolbar'));
    toolbars.forEach(tb => {
      const directDivs = Array.from(tb.children).filter(el => el.tagName === 'DIV');
      const actionSlot = directDivs.length >= 2 ? directDivs[directDivs.length - 1] : null;
      if (actionSlot) {
        const items = Array.from(actionSlot.children).filter(el => !el.hidden && !el.classList.contains('hidden') && el.style.display !== 'none');
        let seenUtility = false;
        let markedSep = false;
        items.forEach(el => {
          el.classList.remove('tb-cluster-sep');
          const isExportOrPrimary = el.hasAttribute('data-export-csv') || el.classList.contains('btn-primary');
          if (!isExportOrPrimary && (el.classList.contains('tbl-col-mgr-wrap') || el.classList.contains('btn-ghost-bar') || el.classList.contains('btn'))) {
            seenUtility = true;
          } else if (isExportOrPrimary && seenUtility && !markedSep) {
            el.classList.add('tb-cluster-sep');
            markedSep = true;
          }
        });
      }

      const chipBar = tb.querySelector('.chip-bar');
      if (chipBar) {
        const allChip = chipBar.querySelector(ALL_CHIP_SELECTOR);
        const searchEl = tb.querySelector('.search-input');
        const hasSlice = Boolean(allChip && !allChip.classList.contains('active'));
        const hasSearch = Boolean(searchEl && String(searchEl.value || '').trim().length > 0);
        const isFiltered = hasSlice || hasSearch;
        chipBar.classList.toggle('has-active-filter', isFiltered);
        let resetBtn = chipBar.querySelector(':scope > .tb-chip-reset-btn');
        if (isFiltered) {
          if (!resetBtn) {
            resetBtn = document.createElement('button');
            resetBtn.type = 'button';
            resetBtn.className = 'tb-chip-reset-btn';
            resetBtn.setAttribute('data-ui-tip', 'Clear active filter slice and search query');
            resetBtn.setAttribute('aria-label', 'Clear active filter slice and search query');
            resetBtn.innerHTML = ICONS.reset + '<span>Reset</span>';
            resetBtn.addEventListener('click', e => {
              e.preventDefault();
              e.stopPropagation();
              const hostPanel = resetBtn.closest('.panel-card[id], .pbi-panel[id]');
              const panelSel = hostPanel && hostPanel.id ? '#' + hostPanel.id + ' ' : '#workspace ';
              const liveSearch = document.querySelector(panelSel + '.table-toolbar .search-input') || document.getElementById('tableSearchInput');
              if (liveSearch && String(liveSearch.value || '').trim().length > 0) {
                liveSearch.value = '';
                liveSearch.dispatchEvent(new Event('input', { bubbles: true }));
              }
              const liveAllChip = document.querySelector(panelSel + '.table-toolbar .chip-bar ' + ALL_CHIP_SELECTOR.split(', ').join(', ' + panelSel + '.table-toolbar .chip-bar '));
              if (liveAllChip && !liveAllChip.classList.contains('active')) {
                liveAllChip.click();
              }
            });
            chipBar.appendChild(resetBtn);
          }
        } else if (resetBtn) {
          resetBtn.remove();
        }
      }
    });
  }

  function enhanceAllTables(rootContainer, stateObj) {
    ensureGlobalListeners();
    currentSingleCorp = isSingleCorporationScope(stateObj);
    if (stateObj) {
      const nextSig = buildScopeSignature(stateObj);
      if (currentScopeSig && currentScopeSig !== nextSig) {
        // User navigated to a different view / company / table / system view -> automatically revert back to default
        TABLE_COL_STATE.clear();
        DYNAMIC_HIDE_CSS.clear();
        MOB_PIN_CSS.clear();
        openPopoverTableId = '';
      }
      currentScopeSig = nextSig;
    }

    const root = rootContainer || document;
    const isSortableDataTable = t => Boolean(
      t.classList.contains('data-table')
      && t.id !== 'kioskRecentTable'
      && t.id !== 'kioskAttFeedTable'
      && !t.hasAttribute('data-no-col-mgr')
      && !t.hasAttribute('data-no-mob-pin')
      && !t.classList.contains('ceo-scorecard-table')
      && !t.closest('.modal-card, #mobRowPeekSheet, #pocketBriefOverlay, .thermal-paper-roll, .a4-sheet, .ceo-entities-panel')
      && t.closest('.table-wrap, .table-scroll')
      && t.querySelector('thead tr:only-child th[data-sort-view]')
      && !t.querySelector('thead th[colspan]')
    );
    const tables = Array.from(root.querySelectorAll('table.ledger-table, table.m-grid, table.rdl-table, table.data-table')).filter(t => {
      if (t.id === 'kioskRecentTable' || t.id === 'kioskAttFeedTable') return false;
      if (t.hasAttribute('data-no-col-mgr') || t.classList.contains('ceo-scorecard-table')) return false;
      if (t.closest('.thermal-paper-roll')) return false;
      if (t.classList.contains('data-table') && !t.classList.contains('ledger-table') && !t.classList.contains('m-grid') && !t.classList.contains('rdl-table')) {
        if (!isSortableDataTable(t)) return false;
      }
      return Boolean(t.querySelector('thead tr th'));
    });

    const tableSet = new Set(tables);
    const dataTables = Array.from(root.querySelectorAll('table.data-table')).filter(t => {
      if (tableSet.has(t)) return false;
      if (t.classList.contains('ledger-table') || t.classList.contains('m-grid') || t.classList.contains('rdl-table')) return false;
      if (t.id === 'kioskRecentTable' || t.id === 'kioskAttFeedTable') return false;
      if (t.hasAttribute('data-no-mob-pin') || t.classList.contains('ceo-scorecard-table')) return false;
      if (t.closest('.modal-card, #mobRowPeekSheet, #pocketBriefOverlay, .thermal-paper-roll, .a4-sheet')) return false;
      if (!t.closest('.table-wrap, .table-scroll')) return false;
      return Boolean(t.querySelector('thead tr th'));
    });

    batchingDynHide = true;
    try {
      tables.forEach((table, idx) => {
        // Every managed table, present and future: js/app.js marks the columns that are blank or zero on
        // every filtered row (markAutoEmptyColumns), then they hide like the renderer-marked ones.
        if (window.MFG_EMPTY_COLS && typeof window.MFG_EMPTY_COLS.mark === 'function') {
          try { window.MFG_EMPTY_COLS.mark(table); } catch (err) { console.warn('[table_columns] empty columns', err); }
        }
        mountTableControls(table, idx);
      });
      dataTables.forEach((table, dIdx) => {
        const tableId = getTableId(table, tables.length + dIdx);
        const labels = extractHeaderLabels(table);
        if (labels.length >= 3) {
          syncMobilePinnedColumn(table, tableId, labels, new Set(), true);
        }
      });
    } finally {
      batchingDynHide = false;
      flushDynamicHideCss();
      flushMobilePinCss();
    }
    enhanceToolbarStructure(root);
  }

  window.MFG_TABLE_COLS = {
    enhanceAllTables,
    enhanceToolbarStructure,
    toggleColumnVisible,
    setColumnWidth,
    nudgeColumnWidth,
    resetSingleColumnWidth,
    resetTableToDefault,
    resetAllTablesToDefault,
    toggleZeroColumns,
    showZeroColumnsFor,
    getZeroHiddenCols: getZeroAutoHiddenCols,
    exportLayout,
    importLayout,
    isSingleCorporationScope,
    getMobilePinnedCol: table => (table && table.dataset && table.dataset.mobPinCol !== undefined && table.dataset.mobPinCol !== '') ? Number(table.dataset.mobPinCol) : -1,
    getStateForTable: table => table ? getOrCreateState(table.dataset.colMgrId, false) : null,
    getEffectiveHiddenCols: table => (table && table.matches && table.matches('table.ledger-table, table.m-grid, table.rdl-table, table.data-table[data-col-mgr-id]'))
      ? computeEffectiveHidden(table, getOrCreateState(table.dataset.colMgrId, false), extractHeaderLabels(table).length).eff
      : new Set()
  };
})();
