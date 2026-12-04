/* ============================================================================
 * ISABI Systems — Rev 10 "Ledger" Institutional Vector Icon System (js/icons.js)
 * Uniform 24x24 geometric stroke icons (stroke="currentColor", 100% offline).
 * Replaces inconsistent OS cartoon emojis & broken monochrome Unicode dingbats.
 * ============================================================================ */
(function () {
  'use strict';

  function s(inner, vb) {
    return '<svg class="ic" viewBox="' + (vb || '0 0 24 24') + '" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + inner + '</svg>';
  }

  const ICONS = {
    // ---- Executive & Governance ----
    overview: s('<rect x="3" y="3" width="7.5" height="8.5" rx="1.6"/><rect x="13.5" y="3" width="7.5" height="5" rx="1.6"/><rect x="13.5" y="11" width="7.5" height="10" rx="1.6"/><rect x="3" y="14.5" width="7.5" height="6.5" rx="1.6"/>'),
    daily_ops: s('<rect x="3" y="4.2" width="18" height="16.8" rx="2"/><line x1="16" y1="2.5" x2="16" y2="6"/><line x1="8" y1="2.5" x2="8" y2="6"/><line x1="3" y1="9.2" x2="21" y2="9.2"/><polyline points="6.8 15.2 9.8 15.2 11.4 12.2 13.4 17.6 15.1 14.5 17.4 14.5"/>'),
    reports: s('<rect x="3" y="3.5" width="18" height="17" rx="2"/><line x1="7.5" y1="16.5" x2="7.5" y2="11.5"/><line x1="12" y1="16.5" x2="12" y2="8"/><line x1="16.5" y1="16.5" x2="16.5" y2="10"/>'),
    master: s('<ellipse cx="12" cy="5.5" rx="7.5" ry="2.8"/><path d="M4.5 5.5v6.5c0 1.55 3.36 2.8 7.5 2.8s7.5-1.25 7.5-2.8V5.5"/><path d="M4.5 12v6.5c0 1.55 3.36 2.8 7.5 2.8s7.5-1.25 7.5-2.8V12"/>'),
    coa_classes: s('<rect x="3.5" y="3.5" width="6.5" height="4.5" rx="1"/><rect x="13.5" y="9.8" width="7" height="4.4" rx="1"/><rect x="13.5" y="16" width="7" height="4.4" rx="1"/><path d="M6.8 8v10.2h6.7"/><line x1="6.8" y1="12" x2="13.5" y2="12"/>'),
    gl_automation: s('<rect x="3.5" y="3.5" width="17" height="17" rx="2"/><line x1="3.5" y1="8.8" x2="20.5" y2="8.8"/><polyline points="12.6 11.4 9.8 15 13.2 15 11.2 18.4"/>'),
    entities: s('<rect x="3" y="4" width="8" height="16" rx="1.4"/><rect x="13" y="8" width="8" height="12" rx="1.4"/><line x1="6" y1="8" x2="8" y2="8"/><line x1="6" y1="12" x2="8" y2="12"/><line x1="16" y1="12" x2="18" y2="12"/>'),
    pbi: s('<rect x="3.5" y="13" width="4.2" height="8" rx="1"/><rect x="9.9" y="8" width="4.2" height="13" rx="1"/><rect x="16.3" y="3" width="4.2" height="18" rx="1"/>'),
    tables: s('<rect x="3" y="3.5" width="18" height="17" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="3" y1="14.8" x2="21" y2="14.8"/><line x1="9.2" y1="9" x2="9.2" y2="20.5"/>'),
    table: s('<rect x="3" y="3.5" width="18" height="17" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="3" y1="14.8" x2="21" y2="14.8"/><line x1="9.2" y1="9" x2="9.2" y2="20.5"/>'),
    sentinels: s('<path d="M12 21.5s7.5-3.8 7.5-9.5V5.4L12 2.5 4.5 5.4V12c0 5.7 7.5 9.5 7.5 9.5z"/><path d="m8.8 12 2.2 2.2 4.4-4.5"/>'),
    bell: s('<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>'),
    statements: s('<path d="M14 2.5H6.5A2 2 0 0 0 4.5 4.5v15a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V8z"/><polyline points="14 2.5 14 8 19.5 8"/><line x1="8.2" y1="12.5" x2="15.8" y2="12.5"/><line x1="8.2" y1="16.5" x2="13.8" y2="16.5"/>'),
    users: s('<path d="M16 21v-1.8a3.8 3.8 0 0 0-3.8-3.8H6.8A3.8 3.8 0 0 0 3 19.2V21"/><circle cx="9.5" cy="7.5" r="3.6"/><path d="M19 8v6"/><path d="M22 11h-6"/>'),
    showcase: s('<line x1="19" y1="12" x2="5" y2="12"/><polyline points="11 18 5 12 11 6"/>'),
    sales_vat: s('<path d="M5.5 3h13v18l-2.2-1.6-2.1 1.6-2.2-1.6-2.2 1.6-2.1-1.6L5.5 21V3z"/><line x1="9" y1="9" x2="15" y2="15"/><circle cx="9.5" cy="9.5" r="1"/><circle cx="14.5" cy="14.5" r="1"/>'),
    sales_analytics: s('<rect x="3.5" y="13" width="4.2" height="8" rx="1"/><rect x="9.9" y="8" width="4.2" height="13" rx="1"/><rect x="16.3" y="3" width="4.2" height="18" rx="1"/>'),
    raw_analytics: s('<rect x="3.5" y="13" width="4.2" height="8" rx="1"/><rect x="9.9" y="8" width="4.2" height="13" rx="1"/><rect x="16.3" y="3" width="4.2" height="18" rx="1"/>'),
    raw_jv: s('<circle cx="9.2" cy="12" r="5.5"/><circle cx="14.8" cy="12" r="5.5"/>'),
    jv: s('<circle cx="9.2" cy="12" r="5.5"/><circle cx="14.8" cy="12" r="5.5"/>'),
    fleet_analytics: s('<rect x="3.5" y="13" width="4.2" height="8" rx="1"/><rect x="9.9" y="8" width="4.2" height="13" rx="1"/><rect x="16.3" y="3" width="4.2" height="18" rx="1"/>'),
    cashflow_analytics: s('<rect x="3.5" y="13" width="4.2" height="8" rx="1"/><rect x="9.9" y="8" width="4.2" height="13" rx="1"/><rect x="16.3" y="3" width="4.2" height="18" rx="1"/>'),
    expenses_analytics: s('<rect x="3.5" y="13" width="4.2" height="8" rx="1"/><rect x="9.9" y="8" width="4.2" height="13" rx="1"/><rect x="16.3" y="3" width="4.2" height="18" rx="1"/>'),
    payroll_attendance: s('<circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/>'),
    workforce_map: s('<polygon points="2.5 6 8.8 3 15.2 6 21.5 3 21.5 18 15.2 21 8.8 18 2.5 21 2.5 6"/><line x1="8.8" y1="3" x2="8.8" y2="18"/><line x1="15.2" y1="6" x2="15.2" y2="21"/><circle cx="12" cy="10.5" r="2.3"/>'),
    payroll_allowances: s('<path d="M12 21.2s6.5-5.6 6.5-10.7a6.5 6.5 0 0 0-13 0c0 5.1 6.5 10.7 6.5 10.7z"/><circle cx="12" cy="10.5" r="2.4"/>'),
    payroll_contracts: s('<path d="M14 2.5H6.5A2 2 0 0 0 4.5 4.5v15a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V8z"/><polyline points="14 2.5 14 8 19.5 8"/><path d="m9 14.5 2 2 4-4"/>'),
    payroll_analytics: s('<rect x="3.5" y="13" width="4.2" height="8" rx="1"/><rect x="9.9" y="8" width="4.2" height="13" rx="1"/><rect x="16.3" y="3" width="4.2" height="18" rx="1"/>'),
    ledger_treasury: s('<polyline points="17 2.5 21 6.5 17 10.5"/><line x1="3" y1="6.5" x2="21" y2="6.5"/><polyline points="7 21.5 3 17.5 7 13.5"/><line x1="21" y1="17.5" x2="3" y2="17.5"/>'),
    external: s('<path d="M16 3h5v5"/><line x1="21" y1="3" x2="13.5" y2="10.5"/><path d="M8 21H3v-5"/><line x1="3" y1="21" x2="10.5" y2="13.5"/><rect x="3" y="3" width="7" height="7" rx="1.4"/><rect x="14" y="14" width="7" height="7" rx="1.4"/>'),
    conversions: s('<polyline points="17 2.5 21 6.5 17 10.5"/><line x1="3" y1="6.5" x2="21" y2="6.5"/><polyline points="7 21.5 3 17.5 7 13.5"/><line x1="21" y1="17.5" x2="3" y2="17.5"/>'),

    // ---- Plant, Dispatch & Kiosks ----
    sales: s('<rect x="1.8" y="5" width="12.7" height="11" rx="1.5"/><path d="M14.5 8.5h4.2l3.1 3.6V16h-7.3V8.5z"/><circle cx="6.2" cy="18" r="2.2"/><circle cx="18" cy="18" r="2.2"/>'),
    truck: s('<rect x="1.8" y="5" width="12.7" height="11" rx="1.5"/><path d="M14.5 8.5h4.2l3.1 3.6V16h-7.3V8.5z"/><circle cx="6.2" cy="18" r="2.2"/><circle cx="18" cy="18" r="2.2"/>'),
    hauler: s('<path d="M2 16V8.5l2.5-2.5h8.5v10H2z"/><path d="M13 9.5h4.5l3.5 3.5V16h-8V9.5z"/><circle cx="6" cy="18" r="2.1"/><circle cx="10.5" cy="18" r="2.1"/><circle cx="18" cy="18" r="2.1"/>'),
    raw: s('<path d="m2.5 19.5 6.3-11.2 4.2 6.4 3.3-4.9 5.2 9.7H2.5z"/><path d="m11.2 9.8 2.1-3.3 4.2 6.5"/>'),
    quarry: s('<path d="m2.5 19.5 6.3-11.2 4.2 6.4 3.3-4.9 5.2 9.7H2.5z"/><path d="m11.2 9.8 2.1-3.3 4.2 6.5"/>'),
    fleet: s('<rect x="4" y="3.5" width="10" height="17" rx="1.8"/><line x1="2.5" y1="20.5" x2="15.5" y2="20.5"/><rect x="6.5" y="6.2" width="5" height="3.8" rx="0.6"/><path d="M14 8.5h2.5a2 2 0 0 1 2 2v5a1.8 1.8 0 0 0 3.6 0V9.5l-2.4-2.8"/>'),
    fleet_equip: s('<rect x="1.8" y="5" width="12.7" height="11" rx="1.5"/><path d="M14.5 8.5h4.2l3.1 3.6V16h-7.3V8.5z"/><circle cx="6.2" cy="18" r="2.2"/><circle cx="18" cy="18" r="2.2"/>'),
    fleet_maint: s('<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>'),
    fleet_drivers: s('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.4"/><line x1="12" y1="3" x2="12" y2="9.6"/><line x1="4.2" y1="16.5" x2="9.9" y2="13.2"/><line x1="19.8" y1="16.5" x2="14.1" y2="13.2"/>'),
    fuel: s('<rect x="4" y="3.5" width="10" height="17" rx="1.8"/><line x1="2.5" y1="20.5" x2="15.5" y2="20.5"/><rect x="6.5" y="6.2" width="5" height="3.8" rx="0.6"/><path d="M14 8.5h2.5a2 2 0 0 1 2 2v5a1.8 1.8 0 0 0 3.6 0V9.5l-2.4-2.8"/>'),
    droplet: s('<path d="M12 2.8s6.5 6.8 6.5 11.7a6.5 6.5 0 0 1-13 0C5.5 9.6 12 2.8 12 2.8z"/><path d="M9.5 15.2a2.8 2.8 0 0 0 2.8 2.3"/>'),
    pricing: s('<path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z"/><circle cx="7.8" cy="7.8" r="1.4" fill="currentColor"/>'),
    kiosks: s('<path d="M3.5 7.5V5.5a2 2 0 0 1 2-2h2"/><path d="M16.5 3.5h2a2 2 0 0 1 2 2v2"/><path d="M20.5 16.5v2a2 2 0 0 1-2 2h-2"/><path d="M7.5 20.5h-2a2 2 0 0 1-2-2v-2"/><circle cx="12" cy="10" r="2.8"/><path d="M7.6 17.6a5.2 5.2 0 0 1 8.8 0"/>'),
    plant: s('<path d="M3 20.5h18"/><path d="M4.2 20.5V8.5l4.8 2.8V8.5l4.8 2.8V5h6v15.5"/><line x1="16.6" y1="9" x2="17.8" y2="9"/><line x1="16.6" y1="13" x2="17.8" y2="13"/>'),

    // ---- Treasury & Books ----
    cashflow: s('<rect x="2.5" y="5.5" width="19" height="13" rx="2"/><circle cx="12" cy="12" r="2.8"/><line x1="6" y1="9" x2="6.01" y2="9"/><line x1="18" y1="9" x2="18.01" y2="9"/><line x1="6" y1="15" x2="6.01" y2="15"/><line x1="18" y1="15" x2="18.01" y2="15"/>'),
    customers: s('<rect x="2.5" y="5" width="19" height="14" rx="2"/><line x1="2.5" y1="10" x2="21.5" y2="10"/><line x1="6.5" y1="14.8" x2="11.5" y2="14.8"/>'),
    suppliers: s('<polygon points="12 2.8 2.5 7.6 12 12.4 21.5 7.6 12 2.8"/><polyline points="2.5 12.2 12 17 21.5 12.2"/><polyline points="2.5 16.8 12 21.6 21.5 16.8"/>'),
    expenses: s('<path d="M5.5 3h13v18l-2.2-1.6-2.1 1.6-2.2-1.6-2.2 1.6-2.1-1.6L5.5 21V3z"/><line x1="9" y1="8.2" x2="15" y2="8.2"/><line x1="9" y1="12.2" x2="15" y2="12.2"/><line x1="9" y1="16" x2="12.5" y2="16"/>'),
    warehouse: s('<path d="M3 20.5V9l9-5.5L21 9v11.5"/><path d="M3 20.5h18"/><rect x="7.5" y="12.5" width="4" height="4" rx="0.6"/><rect x="12.5" y="12.5" width="4" height="4" rx="0.6"/><rect x="10" y="8.5" width="4" height="4" rx="0.6"/>'),
    warehousestock: s('<path d="M3 20.5V9l9-5.5L21 9v11.5"/><path d="M3 20.5h18"/><rect x="7.5" y="12.5" width="4" height="4" rx="0.6"/><rect x="12.5" y="12.5" width="4" height="4" rx="0.6"/><rect x="10" y="8.5" width="4" height="4" rx="0.6"/>'),
    repair: s('<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>'),
    oillog: s('<path d="M12 2.8s6.5 6.8 6.5 11.7a6.5 6.5 0 0 1-13 0C5.5 9.6 12 2.8 12 2.8z"/><path d="M9.5 15.2a2.8 2.8 0 0 0 2.8 2.3"/>'),
    group_transfers: s('<rect x="2.5" y="6.5" width="6.5" height="11" rx="1.4"/><rect x="15" y="6.5" width="6.5" height="11" rx="1.4"/><line x1="9" y1="12" x2="14.2" y2="12"/><polyline points="12 9.8 14.2 12 12 14.2"/>'),
    recurring_expenses: s('<rect x="3.5" y="4.5" width="17" height="16" rx="2"/><line x1="8" y1="2.5" x2="8" y2="6.2"/><line x1="16" y1="2.5" x2="16" y2="6.2"/><line x1="3.5" y1="9.5" x2="20.5" y2="9.5"/><path d="M9.2 14.8a3.2 3.2 0 1 1 1.1 2.4"/><polyline points="8.5 13.2 9.2 15.2 11.2 14.5"/>'),
    warehouse_parts: s('<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>'),
    reg_items: s('<circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>'),
    receipt: s('<path d="M5.5 3h13v18l-2.2-1.6-2.1 1.6-2.2-1.6-2.2 1.6-2.1-1.6L5.5 21V3z"/><line x1="9" y1="8.2" x2="15" y2="8.2"/><line x1="9" y1="12.2" x2="15" y2="12.2"/><line x1="9" y1="16" x2="12.5" y2="16"/>'),
    documents: s('<path d="M14 2.5H6.5A2 2 0 0 0 4.5 4.5v15a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V8z"/><polyline points="14 2.5 14 8 19.5 8"/><line x1="8.2" y1="12.5" x2="15.8" y2="12.5"/><line x1="8.2" y1="16.5" x2="13.8" y2="16.5"/>'),
    document: s('<path d="M14 2.5H6.5A2 2 0 0 0 4.5 4.5v15a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V8z"/><polyline points="14 2.5 14 8 19.5 8"/><line x1="8.2" y1="12.5" x2="15.8" y2="12.5"/><line x1="8.2" y1="16.5" x2="13.8" y2="16.5"/>'),
    payroll: s('<path d="M16.5 21v-1.8a3.8 3.8 0 0 0-3.8-3.8H6.8A3.8 3.8 0 0 0 3 19.2V21"/><circle cx="9.8" cy="7.5" r="3.6"/><path d="M21 21v-1.8a3.6 3.6 0 0 0-2.7-3.5"/><path d="M15.6 4.1a3.6 3.6 0 0 1 0 6.9"/>'),
    ledger: s('<path d="M4.5 19.2A2.3 2.3 0 0 1 6.8 17H19.8"/><path d="M6.8 2.5h13v19h-13a2.3 2.3 0 0 1-2.3-2.3V4.8a2.3 2.3 0 0 1 2.3-2.3z"/><line x1="9" y1="7.5" x2="16.2" y2="7.5"/><line x1="9" y1="11.5" x2="14.5" y2="11.5"/>'),

    // ---- Universal Registries ----
    universal: s('<circle cx="12" cy="12" r="9"/><line x1="3" y1="12" x2="21" y2="12"/><path d="M12 3a14 14 0 0 0 0 18 14 14 0 0 0 0-18z"/>'),
    univ_parties: s('<rect x="4" y="3" width="9.5" height="18" rx="1.2"/><path d="M13.5 9h6.5v12h-6.5"/><line x1="7.2" y1="7" x2="10.3" y2="7"/><line x1="7.2" y1="11" x2="10.3" y2="11"/><line x1="7.2" y1="15" x2="10.3" y2="15"/><line x1="16.2" y1="13" x2="17.4" y2="13"/><line x1="16.2" y1="17" x2="17.4" y2="17"/>'),
    univ_staff: s('<rect x="3" y="4.5" width="18" height="15" rx="2.2"/><circle cx="9" cy="10.8" r="2.2"/><path d="M5.5 16.5c.6-2 2-3 3.5-3s2.9 1 3.5 3"/><line x1="14" y1="10" x2="18.5" y2="10"/><line x1="14" y1="14" x2="17.5" y2="14"/>'),
    univ_catalog: s('<path d="M20.5 16V8a2 2 0 0 0-1-1.73l-6.5-3.75a2 2 0 0 0-2 0L4.5 6.27A2 2 0 0 0 3.5 8v8a2 2 0 0 0 1 1.73l6.5 3.75a2 2 0 0 0 2 0l6.5-3.75a2 2 0 0 0 1-1.73z"/><polyline points="3.8 7 12 11.8 20.2 7"/><line x1="12" y1="21.6" x2="12" y2="11.8"/>'),
    univ_fleet: s('<circle cx="6.2" cy="18" r="2.2"/><circle cx="17.8" cy="18" r="2.2"/><path d="M4 18H2.2V7.2a1.2 1.2 0 0 1 1.2-1.2h8.8l2.8 4.8h4.8a2 2 0 0 1 2 2V18H20"/><line x1="8.4" y1="18" x2="15.6" y2="18"/>'),
    reg_equipment: s('<circle cx="6.2" cy="18" r="2.2"/><circle cx="17.8" cy="18" r="2.2"/><path d="M4 18H2.2V7.2a1.2 1.2 0 0 1 1.2-1.2h8.8l2.8 4.8h4.8a2 2 0 0 1 2 2V18H20"/><line x1="8.4" y1="18" x2="15.6" y2="18"/>'),
    reg_drivers: s('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.4"/><line x1="12" y1="3" x2="12" y2="9.6"/><line x1="4.2" y1="16.5" x2="9.9" y2="13.2"/><line x1="19.8" y1="16.5" x2="14.1" y2="13.2"/>'),
    reg_staff: s('<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9.2" cy="10.5" r="2.5"/><path d="M5.5 17a3.8 3.8 0 0 1 7.4 0"/><line x1="15" y1="9.5" x2="18.5" y2="9.5"/><line x1="15" y1="13" x2="18.5" y2="13"/>'),
    reg_staff_ids: s('<rect x="2.5" y="4.5" width="19" height="15" rx="2.2"/><rect x="5" y="7.5" width="5" height="6" rx="1"/><line x1="12" y1="8.8" x2="19" y2="8.8"/><line x1="12" y1="12" x2="18.5" y2="12"/><line x1="5" y1="16" x2="19" y2="16"/>'),
    staff: s('<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9.2" cy="10.5" r="2.5"/><path d="M5.5 17a3.8 3.8 0 0 1 7.4 0"/><line x1="15" y1="9.5" x2="18.5" y2="9.5"/><line x1="15" y1="13" x2="18.5" y2="13"/>'),
    reg_roles: s('<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M9 4V2.5h6V4"/><circle cx="12" cy="10.5" r="2.3"/><path d="M8.2 16.5a4 4 0 0 1 7.6 0"/>'),
    staffrole: s('<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M9 4V2.5h6V4"/><circle cx="12" cy="10.5" r="2.3"/><path d="M8.2 16.5a4 4 0 0 1 7.6 0"/>'),
    staffassignment: s('<rect x="3.5" y="4.5" width="17" height="16" rx="2"/><line x1="8" y1="2.5" x2="8" y2="6.2"/><line x1="16" y1="2.5" x2="16" y2="6.2"/><line x1="3.5" y1="9.5" x2="20.5" y2="9.5"/><circle cx="9.5" cy="13.5" r="1.8"/><path d="M7 18a2.8 2.8 0 0 1 5 0"/><polyline points="14 14.5 15.8 16.2 18.5 13"/>'),
    reg_sites: s('<path d="M20 10c0 5.8-8 11.5-8 11.5S4 15.8 4 10a8 8 0 0 1 16 0z"/><circle cx="12" cy="10" r="2.8"/>'),
    reg_regions: s('<polygon points="2.5 6 8.8 3 15.2 6 21.5 3 21.5 18 15.2 21 8.8 18 2.5 21 2.5 6"/><line x1="8.8" y1="3" x2="8.8" y2="18"/><line x1="15.2" y1="6" x2="15.2" y2="21"/>'),
    reg_products: s('<path d="M20.5 16V8a2 2 0 0 0-1-1.73l-6.5-3.75a2 2 0 0 0-2 0L4.5 6.27A2 2 0 0 0 3.5 8v8a2 2 0 0 0 1 1.73l6.5 3.75a2 2 0 0 0 2 0l6.5-3.75a2 2 0 0 0 1-1.73z"/><polyline points="3.8 7 12 11.8 20.2 7"/><line x1="12" y1="21.6" x2="12" y2="11.8"/>'),
    reg_customers: s('<rect x="4" y="3" width="9.5" height="18" rx="1.2"/><path d="M13.5 9h6.5v12h-6.5"/><line x1="7.2" y1="7" x2="10.3" y2="7"/><line x1="7.2" y1="11" x2="10.3" y2="11"/><line x1="7.2" y1="15" x2="10.3" y2="15"/><line x1="16.2" y1="13" x2="17.4" y2="13"/><line x1="16.2" y1="17" x2="17.4" y2="17"/>'),
    reg_suppliers: s('<path d="M3 20.5V8.5L12 3.5l9 5v12"/><path d="M7.5 20.5v-6.5h9v6.5"/><line x1="7.5" y1="17.2" x2="16.5" y2="17.2"/>'),
    reg_categories: s('<path d="M21.5 18.5a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2h4.8l2.2 2.8h8a2 2 0 0 1 2 2z"/>'),
    univ_rates: s('<circle cx="12" cy="12" r="9"/><path d="M14.8 9.2a2.6 2.6 0 0 0-5.2.5c0 2 5.2 1.8 5.2 4.3a2.6 2.6 0 0 1-5.2.5"/><line x1="12" y1="6.2" x2="12" y2="17.8"/>'),
    reg_fx_rates: s('<polyline points="17 2.5 21 6.5 17 10.5"/><path d="M3 11.5v-2a3 3 0 0 1 3-3h15"/><polyline points="7 21.5 3 17.5 7 13.5"/><path d="M21 12.5v2a3 3 0 0 1-3 3H3"/>'),
    reg_currencies: s('<circle cx="12" cy="12" r="9"/><path d="M14.8 9.2a2.6 2.6 0 0 0-5.2.5c0 2 5.2 1.8 5.2 4.3a2.6 2.6 0 0 1-5.2.5"/><line x1="12" y1="6.2" x2="12" y2="17.8"/>'),
    reg_vat_rates: s('<line x1="18.5" y1="5.5" x2="5.5" y2="18.5"/><circle cx="7.5" cy="7.5" r="2.5"/><circle cx="16.5" cy="16.5" r="2.5"/>'),

    // ---- Thermal Printing, Actions & UI Controls ----
    printer: s('<path d="M6.5 8.5V3.5h11v5"/><rect x="3" y="8.5" width="18" height="7.5" rx="1.8"/><path d="M6.5 13.5h11V21l-2.2-1.4-1.8 1.4-1.5-1.4-1.8 1.4-1.7-1.4-2 1.4v-7.5z"/>'),
    bluetooth: s('<polyline points="6.8 6.8 17.2 17.2 12 22 12 2 17.2 6.8 6.8 17.2"/>'),
    window: s('<rect x="3" y="4" width="18" height="16" rx="2"/><line x1="3" y1="8.5" x2="21" y2="8.5"/><line x1="6.5" y1="6.2" x2="6.6" y2="6.2"/><line x1="9.5" y1="6.2" x2="9.6" y2="6.2"/>'),
    download: s('<path d="M20.5 15v3.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V15"/><polyline points="7.5 10.5 12 15 16.5 10.5"/><line x1="12" y1="15" x2="12" y2="3.5"/>'),
    upload: s('<path d="M20.5 15v3.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V15"/><polyline points="16.5 8.5 12 4 7.5 8.5"/><line x1="12" y1="4" x2="12" y2="15.5"/>'),
    eye: s('<path d="M2 12s3.6-6.8 10-6.8 10 6.8 10 6.8-3.6 6.8-10 6.8S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>'),
    paperclip: s('<path d="m21.4 11.1-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5"/>'),
    plus: s('<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>'),
    dollar: s('<line x1="12" y1="2.5" x2="12" y2="21.5"/><path d="M16.5 6.5H9.8a3.2 3.2 0 0 0 0 6.4h4.4a3.2 3.2 0 0 1 0 6.4H7"/>'),
    building: s('<rect x="4" y="3" width="9.5" height="18" rx="1.2"/><path d="M13.5 9h6.5v12h-6.5"/><line x1="7.2" y1="7" x2="10.3" y2="7"/><line x1="7.2" y1="11" x2="10.3" y2="11"/><line x1="7.2" y1="15" x2="10.3" y2="15"/>'),
    user: s('<path d="M19.5 21v-2a4 4 0 0 0-4-4h-7a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7.5" r="3.8"/>'),
    lock: s('<rect x="4.5" y="11" width="15" height="9.5" rx="2"/><path d="M8 11V7.2a4 4 0 0 1 8 0V11"/>'),
    unlock: s('<rect x="4.5" y="11" width="15" height="9.5" rx="2"/><path d="M8 11V7.2a4 4 0 0 1 7.6-1.5"/>'),
    shield: s('<path d="M12 21.5s7.5-3.8 7.5-9.5V5.4L12 2.5 4.5 5.4V12c0 5.7 7.5 9.5 7.5 9.5z"/><path d="m8.8 12 2.2 2.2 4.4-4.5"/>'),
    sliders: s('<line x1="4" y1="6.5" x2="20" y2="6.5"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="17.5" x2="20" y2="17.5"/><circle cx="9" cy="6.5" r="2"/><circle cx="15.5" cy="12" r="2"/><circle cx="10.5" cy="17.5" r="2"/>'),
    approvals: s('<path d="M3.5 13.5l2.6-7.2A1.6 1.6 0 0 1 7.6 5.2h8.8a1.6 1.6 0 0 1 1.5 1.1l2.6 7.2"/><path d="M3.5 13.5v4.3a1.7 1.7 0 0 0 1.7 1.7h13.6a1.7 1.7 0 0 0 1.7-1.7v-4.3h-5.2l-1.4 2.4h-3.8l-1.4-2.4z"/><polyline points="9.3 9.6 11.3 11.5 14.9 7.9"/>'),
    void_log: s('<rect x="4" y="4" width="16" height="16" rx="2"/><circle cx="12" cy="12" r="4.5"/><line x1="8.8" y1="15.2" x2="15.2" y2="8.8"/>'),
    alert_rules: s('<line x1="4" y1="6.5" x2="20" y2="6.5"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="17.5" x2="20" y2="17.5"/><circle cx="9" cy="6.5" r="2"/><circle cx="15.5" cy="12" r="2"/><circle cx="10.5" cy="17.5" r="2"/>'),
    link: s('<path d="M10 13a5 5 0 0 0 7.1 0l2.8-2.8a5 5 0 0 0-7.1-7.1L11.2 4.7"/><path d="M14 11a5 5 0 0 0-7.1 0l-2.8 2.8a5 5 0 0 0 7.1 7.1l1.6-1.6"/>'),
    calendar: s('<rect x="3.5" y="4.5" width="17" height="16" rx="2"/><line x1="8" y1="2.5" x2="8" y2="6.2"/><line x1="16" y1="2.5" x2="16" y2="6.2"/><line x1="3.5" y1="9.5" x2="20.5" y2="9.5"/>'),
    rep_shift: s('<rect x="3" y="4.2" width="14.5" height="15.8" rx="2"/><line x1="7" y1="2.3" x2="7" y2="5.6"/><line x1="13.5" y1="2.3" x2="13.5" y2="5.6"/><line x1="3" y1="8.8" x2="17.5" y2="8.8"/><path d="M11.5 14.2h9.5"/><polyline points="18 11.2 21 14.2 18 17.2"/>'),
    search: s('<circle cx="10.8" cy="10.8" r="6.8"/><line x1="15.8" y1="15.8" x2="20.8" y2="20.8"/>'),
    chevron_down: s('<polyline points="6 9 12 15 18 9"/>'),
    chevron_left: s('<polyline points="15 6 9 12 15 18"/>'),
    chevron_right: s('<polyline points="9 6 15 12 9 18"/>'),
    calendar_grid: s('<rect x="3.5" y="4.5" width="17" height="16" rx="2"/><line x1="8" y1="2.5" x2="8" y2="6.2"/><line x1="16" y1="2.5" x2="16" y2="6.2"/><line x1="3.5" y1="9.5" x2="20.5" y2="9.5"/><line x1="9.2" y1="9.5" x2="9.2" y2="20.5"/><line x1="14.8" y1="9.5" x2="14.8" y2="20.5"/><line x1="3.5" y1="15" x2="20.5" y2="15"/>'),
    calendar_week: s('<rect x="3.5" y="4.5" width="17" height="16" rx="2"/><line x1="8" y1="2.5" x2="8" y2="6.2"/><line x1="16" y1="2.5" x2="16" y2="6.2"/><line x1="3.5" y1="9.5" x2="20.5" y2="9.5"/><rect x="6.5" y="12.5" width="11" height="4.5" rx="1"/>'),
    sun: s('<circle cx="12" cy="12" r="4"/><line x1="12" y1="2.5" x2="12" y2="4.5"/><line x1="12" y1="19.5" x2="12" y2="21.5"/><line x1="5.3" y1="5.3" x2="6.7" y2="6.7"/><line x1="17.3" y1="17.3" x2="18.7" y2="18.7"/><line x1="2.5" y1="12" x2="4.5" y2="12"/><line x1="19.5" y1="12" x2="21.5" y2="12"/><line x1="5.3" y1="18.7" x2="6.7" y2="17.3"/><line x1="17.3" y1="6.7" x2="18.7" y2="5.3"/>'),
    moon: s('<path d="M20.4 13.4A8.4 8.4 0 1 1 10.6 3.6a6.6 6.6 0 0 0 9.8 9.8z"/>'),
    bolt: s('<polygon points="13 2.5 4 13.8 11.8 13.8 11 21.5 20 10.2 12.2 10.2 13 2.5"/>'),
    edit: s('<path d="M16.8 3.5a2.4 2.4 0 0 1 3.4 3.4L7.8 19.3 3 20.8l1.5-4.8L16.8 3.5z"/>'),
    copy: s('<rect x="8.5" y="8.5" width="11.5" height="11.5" rx="1.8"/><path d="M5.5 15.5H4.8A1.8 1.8 0 0 1 3 13.7V4.8A1.8 1.8 0 0 1 4.8 3h8.9a1.8 1.8 0 0 1 1.8 1.8v.7"/>'),
    trash: s('<path d="M3.5 6h17M8.5 6V4a1.5 1.5 0 0 1 1.5-1.5h4A1.5 1.5 0 0 1 15.5 4v2M18.5 6v13a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2V6M10 10.5v6M14 10.5v6"/>'),
    ruler: s('<path d="M21 7.5 7.5 21 3 16.5 16.5 3 21 7.5z"/><line x1="13.5" y1="6" x2="15.5" y2="8"/><line x1="10.5" y1="9" x2="12.5" y2="11"/><line x1="7.5" y1="12" x2="9.5" y2="14"/>'),
    rotate: s('<path d="M3.5 12a8.5 8.5 0 1 0 2.5-6L3.5 8.5"/><polyline points="3.5 3.5 3.5 8.5 8.5 8.5"/>'),
    expand: s('<polyline points="15 3.5 20.5 3.5 20.5 9"/><polyline points="9 20.5 3.5 20.5 3.5 15"/><line x1="20.5" y1="3.5" x2="14" y2="10"/><line x1="3.5" y1="20.5" x2="10" y2="14"/>'),
    info: s('<circle cx="12" cy="12" r="9"/><line x1="12" y1="16" x2="12" y2="11.5"/><line x1="12" y1="8" x2="12.01" y2="8"/>'),
    warn: s('<path d="M10.3 3.9 2.1 18a2 2 0 0 0 1.7 3h16.4a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><line x1="12" y1="9" x2="12" y2="13.2"/><line x1="12" y1="17" x2="12.01" y2="17"/>'),
    alert: s('<path d="M10.3 3.9 2.1 18a2 2 0 0 0 1.7 3h16.4a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><line x1="12" y1="9" x2="12" y2="13.2"/><line x1="12" y1="17" x2="12.01" y2="17"/>'),
    clock_in: s('<path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><polyline points="10 17 15 12 10 7"/><line x1="15" y1="12" x2="3" y2="12"/>'),
    clock_out: s('<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>'),
    clock: s('<circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/>'),
    overtime: s('<circle cx="10.8" cy="12.5" r="7.8"/><polyline points="10.8 8.2 10.8 12.5 13.8 14.3"/><line x1="19.2" y1="4.5" x2="19.2" y2="9.3"/><line x1="16.8" y1="6.9" x2="21.6" y2="6.9"/>'),
    check: s('<polyline points="20 6 9 17 4 12"/>'),
    check_circle: s('<circle cx="12" cy="12" r="9"/><path d="m8.5 12.2 2.3 2.3 4.8-4.8"/>'),
    camera: s('<path d="M21 18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8.5a2 2 0 0 1 2-2h3.2L9.8 4h4.4l1.6 2.5H19a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="3.6"/>'),
    crop: s('<path d="M6.2 2.5v14.3a1 1 0 0 0 1 1H21.5"/><path d="M2.5 6.2h14.3a1 1 0 0 1 1 1V21.5"/>'),
    qr: s('<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="5.5" y="5.5" width="2" height="2" fill="currentColor" stroke="none"/><rect x="16.5" y="5.5" width="2" height="2" fill="currentColor" stroke="none"/><rect x="5.5" y="16.5" width="2" height="2" fill="currentColor" stroke="none"/><path d="M14 14h3v3h-3z"/><path d="M18 14h3v3"/><path d="M14 19.5h7"/>'),
    smartphone: s('<rect x="6" y="2.5" width="12" height="19" rx="2.2"/><line x1="10.5" y1="18.2" x2="13.5" y2="18.2"/>'),
    zoom_in: s('<circle cx="10.8" cy="10.8" r="6.8"/><line x1="15.8" y1="15.8" x2="20.8" y2="20.8"/><line x1="10.8" y1="7.8" x2="10.8" y2="13.8"/><line x1="7.8" y1="10.8" x2="13.8" y2="10.8"/>'),
    eye_off: s('<path d="M17.9 17.9A10.1 10.1 0 0 1 12 19c-6.4 0-10-7-10-7a18.4 18.4 0 0 1 5.1-5.9"/><path d="M9.9 5.2A9.1 9.1 0 0 1 12 5c6.4 0 10 7 10 7a18.5 18.5 0 0 1-2.2 3.2"/><line x1="2.5" y1="2.5" x2="21.5" y2="21.5"/>'),
    scan_doc: s('<path d="M4 7V5a2 2 0 0 1 2-2h2"/><path d="M16 3h2a2 2 0 0 1 2 2v2"/><path d="M20 17v2a2 2 0 0 1-2 2h-2"/><path d="M8 21H6a2 2 0 0 1-2-2v-2"/><rect x="7" y="6.5" width="10" height="11" rx="1.2"/><line x1="9.5" y1="10" x2="14.5" y2="10"/><line x1="9.5" y1="13.5" x2="13" y2="13.5"/>'),
    audio: s('<polygon points="11 5 6 9 2.5 9 2.5 15 6 15 11 19 11 5"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.8 5.8a9 9 0 0 1 0 12.4"/>'),
    mic: s('<rect x="9" y="2.5" width="6" height="11" rx="3"/><path d="M5.5 10.5a6.5 6.5 0 0 0 13 0"/><line x1="12" y1="17" x2="12" y2="21.5"/><line x1="8.5" y1="21.5" x2="15.5" y2="21.5"/>'),
    sparkles: s('<path d="M12 2.8 14.2 8.8 20.2 11 14.2 13.2 12 19.2 9.8 13.2 3.8 11 9.8 8.8 12 2.8z"/><line x1="19" y1="3.5" x2="19" y2="7.5"/><line x1="17" y1="5.5" x2="21" y2="5.5"/>'),
    layers: s('<polygon points="12 2.8 2.5 7.6 12 12.4 21.5 7.6 12 2.8"/><polyline points="2.5 12.2 12 17 21.5 12.2"/><polyline points="2.5 16.8 12 21.6 21.5 16.8"/>'),
    brain_radar: s('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4.8"/><line x1="12" y1="3" x2="12" y2="6"/><line x1="12" y1="18" x2="12" y2="21"/><line x1="3" y1="12" x2="6" y2="12"/><line x1="18" y1="12" x2="21" y2="12"/>'),
    send_msg: s('<line x1="21.2" y1="2.8" x2="10.5" y2="13.5"/><polygon points="21.2 2.8 14.5 21.2 10.5 13.5 2.8 9.5 21.2 2.8"/>'),
    stop: s('<rect x="6.5" y="6.5" width="11" height="11" rx="2"/>'),
    swap: s('<polyline points="17 2.5 21 6.5 17 10.5"/><line x1="3" y1="6.5" x2="21" y2="6.5"/><polyline points="7 21.5 3 17.5 7 13.5"/><line x1="21" y1="17.5" x2="3" y2="17.5"/>'),
    wrench: s('<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>'),
    cog: s('<circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>'),
    box: s('<path d="M20.5 16V8a2 2 0 0 0-1-1.73l-6.5-3.75a2 2 0 0 0-2 0L4.5 6.27A2 2 0 0 0 3.5 8v8a2 2 0 0 0 1 1.73l6.5 3.75a2 2 0 0 0 2 0l6.5-3.75a2 2 0 0 0 1-1.73z"/><polyline points="3.8 7 12 11.8 20.2 7"/><line x1="12" y1="21.6" x2="12" y2="11.8"/>'),
    user_x: s('<path d="M16 21v-2a4 4 0 0 0-4-4H5.5a4 4 0 0 0-4 4v2"/><circle cx="8.8" cy="7.2" r="3.8"/><line x1="17.5" y1="8.5" x2="22.2" y2="13.2"/><line x1="22.2" y1="8.5" x2="17.5" y2="13.2"/>'),
    pin: s('<path d="M20 10c0 5.8-8 11.5-8 11.5S4 15.8 4 10a8 8 0 0 1 16 0z"/><circle cx="12" cy="10" r="2.8"/>'),
    bookmark: s('<path d="M6.5 3.5h11a1.2 1.2 0 0 1 1.2 1.2V21l-6.7-4.2L5.3 21V4.7a1.2 1.2 0 0 1 1.2-1.2z"/>'),
    pushpin: s('<path d="M9 3.5h6"/><path d="M10 3.5v5.2L7 12.5v1.8h10v-1.8l-3-3.8V3.5"/><line x1="12" y1="14.3" x2="12" y2="21"/>'),
    close_x: s('<line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/>'),
    globe: s('<circle cx="12" cy="12" r="9"/><line x1="3" y1="12" x2="21" y2="12"/><path d="M12 3a14 14 0 0 0 0 18 14 14 0 0 0 0-18z"/>'),
    // Phase 1+ Multi-Industry Hub & Sub-Tab Icons (Holding, Hospitality, Trading, Real Estate, Insurance)
    hld_consolidation: s('<rect x="3" y="3" width="7" height="7" rx="1.2"/><rect x="14" y="3" width="7" height="7" rx="1.2"/><rect x="8.5" y="14" width="7" height="7" rx="1.2"/><path d="M6.5 10v2.2h11V10"/><line x1="12" y1="12.2" x2="12" y2="14"/>'),
    hld_entities: s('<rect x="3.5" y="4" width="7" height="16" rx="1"/><rect x="13.5" y="8" width="7" height="12" rx="1"/><line x1="6" y1="8" x2="8" y2="8"/><line x1="6" y1="12" x2="8" y2="12"/><line x1="16" y1="12" x2="18" y2="12"/><line x1="16" y1="16" x2="18" y2="16"/>'),
    hld_interactions: s('<polyline points="17 2.5 21 6.5 17 10.5"/><line x1="3" y1="6.5" x2="21" y2="6.5"/><polyline points="7 21.5 3 17.5 7 13.5"/><line x1="21" y1="17.5" x2="3" y2="17.5"/>'),
    hld_open_recon: s('<circle cx="12" cy="12" r="8.8"/><polyline points="12 7.5 12 12 15.2 14"/>'),
    hld_due_matrix: s('<rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="3" y1="15" x2="21" y2="15"/><line x1="9" y1="3" x2="9" y2="21"/><line x1="15" y1="3" x2="15" y2="21"/>'),
    hld_partners: s('<circle cx="8.5" cy="7.5" r="3.2"/><circle cx="16.5" cy="9" r="2.6"/><path d="M2.5 19.5c0-3 2.7-5.3 6-5.3s6 2.3 6 5.3"/><path d="M14.5 19.5c.3-2.2 2-3.8 4.4-3.8 1.4 0 2.6.6 3.1 1.6"/>'),
    hld_distributions: s('<line x1="12" y1="2.5" x2="12" y2="21.5"/><path d="M16.5 6.5H9.8a3.1 3.1 0 0 0 0 6.2h4.4a3.1 3.1 0 0 1 0 6.2H6.5"/>'),
    hld_loans: s('<path d="M3 10h18"/><path d="M4.5 10V18"/><path d="M9.5 10V18"/><path d="M14.5 10V18"/><path d="M19.5 10V18"/><polygon points="12 3 2 8 22 8 12 3"/><line x1="2" y1="20" x2="22" y2="20"/>'),
    hld_assets: s('<path d="M20 10c0 5.8-8 11.5-8 11.5S4 15.8 4 10a8 8 0 0 1 16 0z"/><circle cx="12" cy="10" r="2.8"/>'),
    hsp_revenue: s('<path d="M3 18h18"/><path d="M5 18V8a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v10"/><path d="M9 18v-4h6v4"/>'),
    hsp_pos: s('<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M7 20h10"/><line x1="12" y1="16" x2="12" y2="20"/><line x1="7" y1="8.5" x2="17" y2="8.5"/><line x1="7" y1="12" x2="13" y2="12"/>'),
    hsp_vat: s('<path d="M4 3h13l3 3v15l-2.5-1.6L15 21l-2.5-1.6L10 21l-2.5-1.6L5 21V4a1 1 0 0 1 1-1z"/><line x1="8" y1="9" x2="16" y2="9"/><line x1="8" y1="13" x2="16" y2="13"/>'),
    hsp_memberships: s('<rect x="2.5" y="5" width="19" height="14" rx="2"/><line x1="2.5" y1="10" x2="21.5" y2="10"/><line x1="6.5" y1="15" x2="11.5" y2="15"/>'),
    hsp_partners: s('<circle cx="8.5" cy="7.5" r="3.2"/><circle cx="16.5" cy="9" r="2.6"/><path d="M2.5 19.5c0-3 2.7-5.3 6-5.3s6 2.3 6 5.3"/><path d="M14.5 19.5c.3-2.2 2-3.8 4.4-3.8 1.4 0 2.6.6 3.1 1.6"/>'),
    hsp_stock: s('<path d="m12 3 8.5 4.8v8.4L12 21l-8.5-4.8V7.8L12 3z"/><path d="m3.5 7.8 8.5 4.8 8.5-4.8"/><line x1="12" y1="12.6" x2="12" y2="21"/>'),
    hsp_menu: s('<path d="M4 4h16v16H4z"/><line x1="8" y1="8" x2="16" y2="8"/><line x1="8" y1="12" x2="16" y2="12"/><line x1="8" y1="16" x2="13" y2="16"/>'),
    hsp_energy: s('<polygon points="13 2 4 14 11.5 14 10.5 22 20 10 12.5 10 13 2"/>'),
    hsp_maint: s('<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>'),
    trd_sales: s('<path d="M4 3h13l3 3v15l-2.5-1.6L15 21l-2.5-1.6L10 21l-2.5-1.6L5 21V4a1 1 0 0 1 1-1z"/><line x1="8" y1="8.5" x2="15" y2="8.5"/><line x1="8" y1="12.5" x2="15" y2="12.5"/>'),
    trd_receivables: s('<line x1="12" y1="2.5" x2="12" y2="21.5"/><path d="M16.5 6.5H9.8a3.1 3.1 0 0 0 0 6.2h4.4a3.1 3.1 0 0 1 0 6.2H6.5"/>'),
    trd_targets: s('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/>'),
    trd_purchases: s('<path d="M3 7h18v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>'),
    trd_landed: s('<circle cx="12" cy="12" r="9"/><line x1="3" y1="12" x2="21" y2="12"/><path d="M12 3a14 14 0 0 0 0 18 14 14 0 0 0 0-18z"/>'),
    trd_grn: s('<path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>'),
    trd_partners: s('<circle cx="8.5" cy="7.5" r="3.2"/><circle cx="16.5" cy="9" r="2.6"/><path d="M2.5 19.5c0-3 2.7-5.3 6-5.3s6 2.3 6 5.3"/><path d="M14.5 19.5c.3-2.2 2-3.8 4.4-3.8 1.4 0 2.6.6 3.1 1.6"/>'),
    trd_trucks: s('<rect x="1.5" y="5" width="13" height="11" rx="1.5"/><path d="M14.5 9h4.2l2.8 3.3V16h-7V9z"/><circle cx="6" cy="17.5" r="2.2"/><circle cx="17.5" cy="17.5" r="2.2"/>'),
    trd_warranty: s('<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>'),
    trd_stock: s('<path d="m12 3 8.5 4.8v8.4L12 21l-8.5-4.8V7.8L12 3z"/><path d="m3.5 7.8 8.5 4.8 8.5-4.8"/><line x1="12" y1="12.6" x2="12" y2="21"/>'),
    trd_movements: s('<polyline points="17 2.5 21 6.5 17 10.5"/><line x1="3" y1="6.5" x2="21" y2="6.5"/><polyline points="7 21.5 3 17.5 7 13.5"/><line x1="21" y1="17.5" x2="3" y2="17.5"/>'),
    trd_recon: s('<rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="3" y1="15" x2="21" y2="15"/><line x1="9" y1="3" x2="9" y2="21"/><line x1="15" y1="3" x2="15" y2="21"/>'),
    re_leases: s('<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5.5v-6h-5v6H4a1 1 0 0 1-1-1v-9.5z"/>'),
    re_sales: s('<line x1="12" y1="2.5" x2="12" y2="21.5"/><path d="M16.5 6.5H9.8a3.1 3.1 0 0 0 0 6.2h4.4a3.1 3.1 0 0 1 0 6.2H6.5"/>'),
    re_properties: s('<rect x="3.5" y="4" width="7" height="16" rx="1"/><rect x="13.5" y="8" width="7" height="12" rx="1"/><line x1="6" y1="8" x2="8" y2="8"/><line x1="6" y1="12" x2="8" y2="12"/>'),
    re_workorders: s('<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>'),
    ins_policies: s('<path d="M12 2.5 19.5 5.5v6c0 5-3.3 8.6-7.5 10-4.2-1.4-7.5-5-7.5-10v-6L12 2.5z"/><path d="m9 12.2 2 2 4.2-4.2"/>'),
    ins_renewals: s('<path d="M21 12a9 9 0 0 0-15.4-6.4L3 8"/><polyline points="3 3.5 3 8 7.5 8"/><path d="M3 12a9 9 0 0 0 15.4 6.4L21 16"/><polyline points="16.5 16 21 16 21 20.5"/><polyline points="12 7.5 12 12 15 13.8"/>'),
    ins_items: s('<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="10" r="2.2"/><path d="M5.5 16.5c.5-1.8 1.7-2.8 3-2.8s2.5 1 3 2.8"/><line x1="14" y1="9" x2="18.5" y2="9"/><line x1="14" y1="13" x2="18.5" y2="13"/>'),
    ins_billing: s('<rect x="2.5" y="5" width="19" height="14" rx="2"/><line x1="2.5" y1="10" x2="21.5" y2="10"/><line x1="6.5" y1="15" x2="11.5" y2="15"/>'),
    ins_remittances: s('<path d="M3 10h18"/><path d="M5 10v8"/><path d="M10 10v8"/><path d="M14 10v8"/><path d="M19 10v8"/><polygon points="12 3 2 8 22 8 12 3"/><line x1="2" y1="20" x2="22" y2="20"/>'),
    ins_statements: s('<path d="M4 3h13l3 3v15l-2.5-1.6L15 21l-2.5-1.6L10 21l-2.5-1.6L5 21V4a1 1 0 0 1 1-1z"/><line x1="8" y1="9" x2="16" y2="9"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="12" y2="17"/>'),
    ins_claims: s('<circle cx="12" cy="12" r="9"/><line x1="12" y1="8" x2="12" y2="12.5"/><circle cx="12" cy="16" r="0.8" fill="currentColor"/>'),
    ins_catalogue: s('<rect x="3" y="3.5" width="18" height="17" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="9" y1="9" x2="9" y2="20.5"/>'),
    ins_agreements: s('<circle cx="9" cy="9" r="2"/><circle cx="15" cy="15" r="2"/><line x1="16" y1="8" x2="8" y2="16"/><rect x="3" y="3" width="18" height="18" rx="2.5"/>')
  };

  function svg(name, extraCls) {
    const raw = ICONS[name] || ICONS.info;
    if (!extraCls) return raw;
    return raw.replace('class="ic"', 'class="ic ' + extraCls + '"');
  }

  function nav(viewKey, cls) {
    const iconName = ICONS[viewKey] ? viewKey : 'overview';
    return '<i class="' + (cls || 'nav-ico') + '" aria-hidden="true">' + svg(iconName) + '</i>';
  }

  window.MFG_ICONS = {
    ICONS: ICONS,
    svg: svg,
    nav: nav
  };

  // Universal deterministic entity-name capitalization helper (names of people, places, items,
  // counterparties, equipment, roles, and categories across all 6 verticals & kiosks).
  const CAP_CONNECTOR_WORDS = new Set([
    'of', 'and', 'for', 'in', 'on', 'to', 'by', 'with', 'at', 'from',
    'or', 'nor', 'per', 'vs', 'via', 'sur', 'de', 'du', 'des', 'chez'
  ]);
  const CAP_ALWAYS_UNIT_TOKENS = new Set([
    'm³', 'm²', 'm3', 'm2', 'kg', 'km', 'cm', 'mm', 'ml', 'mg',
    'kw', 'kva', 'kwh', 'kwp', 'hp', 'psi', 'rpm', 'ah', 'hz', 'pcs', 'pc'
  ]);
  const CAP_DIGIT_UNIT_TOKENS = new Set(['g', 'l', 'm', 't', 'bar', 'hr', 'hrs', 'min', 'mins', 'sec']);
  const CAP_APOS_SUFFIXES = new Set(['s', 't', 're', 've', 'll', 'd', 'm']);
  const CAP_LOWER_CHECK_RE = /[a-z\u00e0-\u00f6\u00f8-\u00ff]/;
  const CAP_EMAIL_OR_URL_RE = /@|https?:\/\/|^www\./i;
  const CAP_FILENAME_RE = /\.(?:pdf|jpe?g|png|webp|gif|svg|csv|xlsx?|docx?|json|txt|zip|mp4|mov|html?|xml)$/i;
  const CAP_SENTINEL_RE = /^\((?:no site on ticket|unassigned|unspecified|open)\)$/i;
  const CAP_LITERAL_SKIP_RE = /^(?:none|null|undefined|true|false|__empty__|__nonempty__)$/i;
  const CAP_INTERNAL_ID_RE = /^(?:[a-z]{2,4}_[0-9a-f]{8,}|stf_seed_|ws_seed_|dt_\d{4}|[a-z]{2}-m[a-z0-9]{6,}-)/;
  const CAP_TOKEN_RE = /[A-Za-z0-9\u00B2\u00B3\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u00FF]+(?:\.[A-Za-z0-9\u00B2\u00B3\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u00FF]+)*\.?/g;

  const ENTITY_NAME_COLS = new Set([
    'name', 'customer', 'Customer', 'supplier', 'Supplier', 'official_name',
    'site_owner', 'truck_owner', 'jv_partner', 'driver', 'default_driver',
    'day_operator', 'night_operator', 'staff', 'staff_name', 'full_name',
    'father_name', 'mother_name', 'nationality', 'contact', 'reported_by', 'counterparty',
    'borrower', 'lender', 'partner', 'partners_summary', 'party', 'vendor', 'tenant', 'buyer',
    'client', 'insured', 'policyholder', 'carrier', 'broker', 'adjuster', 'producer',
    'beneficiary', 'member', 'member_corporate_account', 'guest', 'cashier', 'contractor', 'inspector', 'appraiser',
    'operator', 'owner_name', 'holder', 'co_ownership_holder', 'freight_vendor', 'insured_client', 'insurer',
    'site', 'Site', 'region', 'Region', 'geo_zone', 'location',
    'warehouse_location', 'storage_location', 'default_location', 'address',
    'zone', 'property', 'property_name', 'property_unit', 'property_asset', 'unit_floor', 'chalet_unit', 'tier_unit_scope', 'building', 'unit_name', 'venue',
    'outlet', 'warehouse', 'store', 'from_wh', 'to_wh', 'origin', 'origin_port', 'port', 'corridor', 'destination',
    'product', 'Product', 'product_name', 'Material Family', 'family', 'input_product', 'item', 'item_detail',
    'item_name', 'item_group', 'item_summary', 'items_summary', 'items_desc', 'part_name', 'part_description', 'equipment',
    'Equipment', 'target_equipment', 'default_equipment', 'asset', 'insured_asset_census', 'truck', 'model',
    'category', 'category_segment', 'risk_category', 'subcategory', 'role', 'role_category', 'worker_category',
    'subsystem', 'oil_type', 'peril', 'line', 'carrier_line', 'line_product', 'plan_name', 'tariff_name', 'asset_name',
    'facility', 'line_name', 'detail', 'oem_supplier', 'technician', 'payee', 'entity', 'terminal', 'chalet', 'cabana', 'tier', 'area', 'building_unit'
  ]);
  const NON_ENTITY_COLS = new Set([
    'id', 'expense_id', 'parent_id', 'user_id', 'staff_id', 'repair_id',
    'code', 'shift_code', 'item_code', 'line_code', 'gl_code', 'gl_payable',
    'tax_seq', 'seq_no', 'cadastry', 'plot_no', 'identifier', 'location_or_vin',
    'doc_ref', 'receipt_ref', 'container_bl', 'container_ref', 'import_file',
    'plate_no', 'plate', 'chassis', 'chassis_vin', 'engine_no', 'vin', 'ticket_no',
    'invoice', 'invoice_no', 'policy_no', 'reference', 'mof_no', 'nssf_no',
    'work_permit_no', 'residency_no', 'phone', 'email', 'uom', 'unit',
    'rate_per', 'currency', 'from_currency', 'to_currency', 'status', 'kind',
    'type', 'method', 'source', 'book_scope', 'notes', 'description',
    'audit_flag', 'wb_truck', 'external_invoice', 'company', 'bu', 'industry'
  ]);

  function capFirstWordChar(tok) {
    if (!tok) return tok;
    let out = tok;
    const ch = out.charAt(0);
    if (CAP_LOWER_CHECK_RE.test(ch)) {
      const up = ch.toUpperCase();
      if (up !== ch) out = up + out.slice(1);
    }
    if (out.indexOf('.') > 0) {
      out = out.replace(/(\.)([a-z\u00e0-\u00f6\u00f8-\u00ff])/g, (all, dot, c) => dot + c.toUpperCase());
    }
    return out;
  }

  const CAP_NAME_MEMO = new Map();
  const CAP_MEMO_LIMIT = 8192;
  function _memoCapSet(raw, res) {
    if (raw.length <= 160) {
      if (CAP_NAME_MEMO.size >= CAP_MEMO_LIMIT) CAP_NAME_MEMO.clear();
      CAP_NAME_MEMO.set(raw, res);
    }
    return res;
  }

  function capitalizeEntityName(raw) {
    if (typeof raw !== 'string' || !raw) return raw;
    const memoHit = CAP_NAME_MEMO.get(raw);
    if (memoHit !== undefined) return memoHit;
    if (!CAP_LOWER_CHECK_RE.test(raw)) return _memoCapSet(raw, raw);
    const trimmed = raw.trim();
    if (!trimmed) return raw;
    if (CAP_EMAIL_OR_URL_RE.test(trimmed) || CAP_FILENAME_RE.test(trimmed) ||
        CAP_SENTINEL_RE.test(trimmed) || CAP_LITERAL_SKIP_RE.test(trimmed) ||
        CAP_INTERNAL_ID_RE.test(trimmed)) {
      return _memoCapSet(raw, raw);
    }
    let out = '';
    let lastEnd = 0;
    let changed = false;
    CAP_TOKEN_RE.lastIndex = 0;
    let m;
    while ((m = CAP_TOKEN_RE.exec(raw)) !== null) {
      const tok = m[0];
      const idx = m.index;
      const gap = raw.slice(lastEnd, idx);
      if (gap) out += gap;
      let rep = tok;
      const prevChar = idx > 0 ? raw.charAt(idx - 1) : '';
      const prevPrevChar = idx > 1 ? raw.charAt(idx - 2) : '';
      const isAposCont = (prevChar === "'" || prevChar === '\u2019') && /[A-Za-z\u00C0-\u00FF]/.test(prevPrevChar);
      const isPhraseStart = lastEnd === 0 || /[:\u00b7\u2022(\[\u2014\u2013/\n]|(?:^|\s)-\s*$/.test(gap);
      const low = tok.toLowerCase();
      if (prevChar === '#') {
        rep = tok;
      } else if (isAposCont && CAP_APOS_SUFFIXES.has(low)) {
        rep = tok;
      } else if (/^x\d{1,2}(?:\.\d+)?$/i.test(tok) || /^\d+x\d+(?:x\d+)?$/i.test(tok)) {
        rep = tok;
      } else if (low === 'jv') {
        rep = 'JV';
      } else if (low === 'sarl') {
        rep = 'SARL';
      } else if (low === 's.a.r.l' || low === 's.a.r.l.') {
        rep = low.endsWith('.') ? 'S.A.R.L.' : 'S.A.R.L';
      } else if (low === 's.a.l' || low === 's.a.l.') {
        rep = low.endsWith('.') ? 'S.A.L.' : 'S.A.L';
      } else if (CAP_ALWAYS_UNIT_TOKENS.has(low) && !isPhraseStart) {
        rep = tok;
      } else if (CAP_ALWAYS_UNIT_TOKENS.has(low) && raw.trim() === tok) {
        rep = tok;
      } else if (CAP_DIGIT_UNIT_TOKENS.has(low) && /\d\s*$/.test(raw.slice(0, idx))) {
        rep = tok;
      } else if (!isPhraseStart && CAP_CONNECTOR_WORDS.has(low)) {
        rep = tok;
      } else if (CAP_LOWER_CHECK_RE.test(tok.charAt(0))) {
        rep = capFirstWordChar(tok);
      }
      if (rep !== tok) changed = true;
      out += rep;
      lastEnd = idx + tok.length;
    }
    if (!changed) return _memoCapSet(raw, raw);
    if (lastEnd < raw.length) out += raw.slice(lastEnd);
    return _memoCapSet(raw, out);
  }

  function isEntityCol(colKey, tableKey) {
    if (!colKey || typeof colKey !== 'string' || colKey.charCodeAt(0) === 95) return false;
    if (colKey === 'doc' && tableKey === 'soa_stream') return true;
    if (colKey === 'unit' && /^(?:hsp_|re_|hospitality|realestate|membershipRows|leases|re_sales|units|workorders)/i.test(String(tableKey || ''))) return true;
    if (NON_ENTITY_COLS.has(colKey)) return false;
    if (colKey === 'name' && tableKey === 'uoms') return false;
    if (colKey === 'origin' && tableKey === 'attendance') return false;
    return ENTITY_NAME_COLS.has(colKey);
  }

  const HEADER_NON_ENTITY_RE = /(?:^|_)(?:id|no|num|ref|code|sku|seq|vin|chassis|plate|plot|cadastry|date|time|month|year|days|hrs|hours|min|mins|qty|quantity|count|loads|entries|bills|jobs|amount|total|price|cost|rate|tax|vat|fee|discount|payable|receivable|balance|settled|billed|collected|paid|margin|profit|spend|budget|actual|variance|status|stage|mode|method|direction|flow|flag|notes|note|email|phone|company|bu|industry)$/;
  function isEntityHeader(headerLabel, tableKey) {
    if (!headerLabel || typeof headerLabel !== 'string') return false;
    if (/[$%]|#\s*$|\b(?:usd|lbp|l\.l\.?|sqm|m2|m3)\b|m²|m³|\(\s*(?:m2|m3|kg|t|l|km|%|usd|lbp|hrs|days)\s*\)/i.test(headerLabel)) return false;
    const cleanLabel = headerLabel.replace(/\([^)]*\)/g, ' ').trim();
    const fullSlug = cleanLabel.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
    if (!fullSlug) return false;
    if (isEntityCol(fullSlug, tableKey)) return true;
    if (NON_ENTITY_COLS.has(fullSlug) || HEADER_NON_ENTITY_RE.test(fullSlug)) return false;
    const parts = cleanLabel.split(/[\/&,+·]+/);
    for (let i = 0; i < parts.length; i++) {
      const pslug = parts[i].trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
      if (!pslug || NON_ENTITY_COLS.has(pslug) || HEADER_NON_ENTITY_RE.test(pslug)) {
        if (pslug === 'unit' && isEntityCol('unit', tableKey)) return true;
        continue;
      }
      if (isEntityCol(pslug, tableKey)) return true;
      const words = pslug.split('_').filter(Boolean);
      if (words.length >= 2 && isEntityCol(words[words.length - 1], tableKey)) return true;
    }
    return false;
  }

  function capField(colKey, val, tableKey) {
    if (typeof val !== 'string' || !val || !isEntityCol(colKey, tableKey)) return val;
    return capitalizeEntityName(val);
  }

  function polishRowInPlace(row, tableKey) {
    if (!row || typeof row !== 'object') return row;
    const keys = Object.keys(row);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (!isEntityCol(k, tableKey)) continue;
      const v = row[k];
      if (typeof v === 'string' && v) {
        const c = capitalizeEntityName(v);
        if (c !== v) row[k] = c;
      }
    }
    return row;
  }

  function polishRowCopy(row, tableKey) {
    if (!row || typeof row !== 'object') return row;
    let clone = null;
    const keys = Object.keys(row);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (!isEntityCol(k, tableKey)) continue;
      const v = row[k];
      if (typeof v === 'string' && v) {
        const c = capitalizeEntityName(v);
        if (c !== v) {
          if (!clone) clone = Object.assign({}, row);
          clone[k] = c;
        }
      }
    }
    return clone || row;
  }

  window.MFG_CAP = {
    name: capitalizeEntityName,
    field: capField,
    isEntityCol: isEntityCol,
    isEntityHeader: isEntityHeader,
    polishRowInPlace: polishRowInPlace,
    polishRowCopy: polishRowCopy
  };
})();
