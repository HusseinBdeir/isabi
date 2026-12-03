// ============================================================================
// js/rdl_reports.js — Canonical 22 Paginated Reports Suite (m20_rdls.py & m21_app_surface.py parity)
// Exact RDL tab order (rdl_common.TAB_GROUPS), category pills, report search,
// per-report RDL Parameter Bar (From/To, As-At, Columns by, Account/Sub-Account,
// Customer, Supplier, Product, Site, Equipment, Driver, Staff, Year/Month,
// VAT Invoice No, Ticket No, Voucher No), click-sortable tablix headers,
// bilingual titles, legal company blocks, and A4 / Landscape print & CSV export.
// ============================================================================
(function () {
  'use strict';

  const ic = (name, cls) => (typeof window !== 'undefined' && window.MFG_ICONS ? window.MFG_ICONS.svg(name, cls) : '');
  const r2 = v => Math.round((Number(v || 0) + Number.EPSILON) * 100) / 100;

  const RDL_CATALOG = [
    { id: '01', code: '01', slug: 'daily_ops',     cat: 'Digest',         name: 'Daily Operations',      title: 'Daily Operations',      ar: 'ملخص العمليات اليومية', landscape: true,  params: ['from', 'to'] },
    { id: '02', code: '02', slug: 'balance_sheet', cat: 'Statements',     name: 'Balance Sheet',         title: 'Balance Sheet',         ar: 'الميزانية العمومية',   landscape: false, params: ['asof'] },
    { id: '03', code: '03', slug: 'income_stmt',   cat: 'Statements',     name: 'Income Statement',      title: 'Income Statement',      ar: 'بيان الدخل',           landscape: true,  params: ['from', 'to', 'period'] },
    { id: '04', code: '04', slug: 'cash_flow',     cat: 'Statements',     name: 'Cash Flow Statement',   title: 'Cash Flow Statement',   ar: 'بيان التدفقات النقدية', landscape: true,  params: ['from', 'to', 'period'] },
    { id: '05', code: '05', slug: 'trial_balance', cat: 'General Ledger', name: 'Trial Balance',         title: 'Trial Balance',         ar: 'ميزان المراجعة',       landscape: false, params: ['from', 'to'] },
    { id: '06', code: '06', slug: 'gen_journal',   cat: 'General Ledger', name: 'General Journal',       title: 'General Journal',       ar: 'دفتر اليومية العام',   landscape: true,  params: ['from', 'to', 'account'] },
    { id: '07', code: '07', slug: 'sub_account',   cat: 'General Ledger', name: 'Sub-Account Statement', title: 'Sub-Account Statement', ar: 'كشف حساب فرعي',       landscape: false, params: ['account', 'subAccount', 'from', 'to'] },
    { id: '08', code: '08', slug: 'sales_reg',     cat: 'Registers',      name: 'Sales Register',        title: 'Sales Register',        ar: 'سجل المبيعات',         landscape: true,  params: ['from', 'to', 'customer', 'product', 'site'] },
    { id: '09', code: '09', slug: 'expense_reg',   cat: 'Registers',      name: 'Expense Register',      title: 'Expense Register',      ar: 'سجل المصاريف',         landscape: true,  params: ['from', 'to', 'category', 'supplier'] },
    { id: '10', code: '10', slug: 'payroll_reg',   cat: 'Registers',      name: 'Payroll Register',      title: 'Payroll Register',      ar: 'سجل الرواتب',          landscape: false, params: ['from', 'to', 'staff'] },
    { id: '11', code: '11', slug: 'raw_reg',       cat: 'Registers',      name: 'Raw Material',          title: 'Raw Material',          ar: 'سجل المواد الأولية',   landscape: true,  params: ['from', 'to', 'supplier'] },
    { id: '12', code: '12', slug: 'fuel_log',      cat: 'Registers',      name: 'Fuel Log',              title: 'Fuel Log',              ar: 'سجل المحروقات',        landscape: true,  params: ['from', 'to', 'equipType', 'equipment', 'driver'] },
    { id: '13', code: '13', slug: 'aged_ar',       cat: 'Counterparties', name: 'Aged Receivables',      title: 'Aged Receivables',      ar: 'أعمار الذمم المدينة',  landscape: true,  params: ['asof', 'customer'] },
    { id: '14', code: '14', slug: 'cust_stmt',     cat: 'Counterparties', name: 'Customer Statement',    title: 'Customer Statement',    ar: 'كشف حساب زبون',       landscape: false, params: ['customer', 'from', 'to'] },
    { id: '15', code: '15', slug: 'sup_bal',       cat: 'Counterparties', name: 'Supplier Balances',     title: 'Supplier Balances',     ar: 'أرصدة الموردين',       landscape: false, params: ['asof', 'supplier'] },
    { id: '16', code: '16', slug: 'sup_stmt',      cat: 'Counterparties', name: 'Supplier Statement',    title: 'Supplier Statement',    ar: 'كشف حساب مورد',       landscape: false, params: ['supplier', 'leg', 'from', 'to'] },
    { id: '17', code: '17', slug: 'driver_stmt',   cat: 'Counterparties', name: 'Driver Statement',      title: 'Driver Statement',      ar: 'كشف السائقين',         landscape: true,  params: ['from', 'to', 'driver'] },
    { id: '18', code: '18', slug: 'vat_return',    cat: 'Tax & Recon',    name: 'VAT Return',            title: 'VAT Return',            ar: 'ملخص ضريبة القيمة المضافة', landscape: false, params: ['from', 'to'] },
    { id: '19', code: '19', slug: 'pl_recon',      cat: 'Tax & Recon',    name: 'P&L Reconciliation',    title: 'P&L Reconciliation',    ar: 'مطابقة الأرباح والخسائر', landscape: true,  params: ['year', 'month'] },
    { id: '20', code: '20', slug: 'sales_inv',     cat: 'Documents',      name: 'Sales Invoice',         title: 'Sales Invoice',         ar: 'فاتورة مبيعات',        landscape: false, params: ['invoiceNo'] },
    { id: '21', code: '21', slug: 'deliv_ticket',  cat: 'Documents',      name: 'Delivery Ticket',       title: 'Delivery Ticket',       ar: 'بون تسليم',            landscape: false, params: ['ticketId'] },
    { id: '22', code: '22', slug: 'rcpt_voucher',  cat: 'Documents',      name: 'Receipt Voucher',       title: 'Receipt Voucher',       ar: 'سند قبض',              landscape: false, params: ['receiptId'] },
    { id: '23', code: '23', slug: 'hld_intercompany_reg', cat: 'Registers', name: 'Intercompany & Partner Split', title: 'Intercompany & Partner Split Register', ar: 'سجل الذمم المشتركة وتوزيع حصص الشركاء', landscape: true, params: ['from', 'to'] },
    { id: '24', code: '24', slug: 'hsp_venue_till_reg',   cat: 'Registers', name: 'Venue Revenue & POS Till',     title: 'Venue Revenue, POS Till & Membership Register', ar: 'سجل إيرادات المنتجعات وصندوق الكاشير والاشتراكات', landscape: true, params: ['from', 'to'] },
    { id: '25', code: '25', slug: 'trd_books_stock_reg',  cat: 'Registers', name: 'Invoice Books & Stock Valuation', title: 'Invoice Books, Serial VIN & Stock Valuation', ar: 'سجل دفاتر الفواتير والشاحنات وتقييم المخزون', landscape: true, params: ['trdShareholder', 'from', 'to'] },
    { id: '26', code: '26', slug: 're_rent_roll_stmt',    cat: 'Statements', name: '4235 Official Rent Roll',    title: 'Official 4235 VAT Rent Roll & Lease Expiry', ar: 'جدول عقود الإيجار والفواتير الضريبية 4235', landscape: true, params: ['from', 'to'] },
    { id: '27', code: '27', slug: 'ins_policy_recon_stmt', cat: 'Statements', name: 'Policy Schedule & Carrier Recon', title: 'Policy Schedule, Renewal Queue & Carrier Recon', ar: 'جدول البوالص والتجديدات ومطابقة شركات التأمين', landscape: true, params: ['from', 'to'] },
    { id: '28', code: '28', slug: 'hr_contract_nssf_pack', cat: 'Documents', name: 'HR Contract & NSSF Pack', title: 'Bilingual HR Contract & NSSF Declaration Pack', ar: 'ملف عقد العمل والتصريح للضمان الاجتماعي', landscape: false, params: ['hrStaff'] }
  ];

  const RDL_CATEGORIES = ['All', 'Digest', 'Statements', 'General Ledger', 'Registers', 'Counterparties', 'Tax & Recon', 'Documents'];

  const CO_WTC = {
    co: 'WTC',
    short: 'WTC',
    legal: 'World Trading & Construction Company',
    ar: 'شركة التجارة والبناء العالمية',
    mof: 'VAT 2585321-601',
    address: 'Ras Beirut, Hamra Street 776',
    phone: 'Tel: 03/224839'
  };
  const CO_BBC = {
    co: 'BBConstruction',
    short: 'BBConstruction',
    legal: 'Buzwair & Bdeir Construction Supplies Co. S.A.R.L',
    ar: 'شركة بوزوير و بدير لمواد البناء ش.م.م',
    mof: 'VAT 601-2372701',
    address: 'Riad El Solh, Beirut, Lebanon',
    phone: 'Tel: 01/998550-1 · Fax: 01/998552'
  };
  const CO_LT = {
    co: 'Lions Transport',
    short: 'Lions Transport',
    legal: 'Lions Transport',
    ar: 'ليونز للنقل',
    mof: 'VAT -',
    address: 'Beirut, Lebanon',
    phone: ''
  };
  const CO_ALL = {
    co: 'ALL',
    short: 'Manufacturing Group',
    legal: 'Bdeir Holding · Manufacturing Group (WTC · BBConstruction · Lions Transport)',
    ar: 'مجموعة التصنيع والكسارات · شركة التجارة والبناء العالمية وبوزوير وبدير',
    mof: 'VAT 2585321-601 / 601-2372701',
    address: 'Ras Beirut & Riad El Solh, Beirut, Lebanon',
    phone: 'Tel: 03/224839 · 01/998550-1'
  };
  const CO_HOLDING = {
    co: 'Bdeir Holding',
    short: 'Bdeir Holding',
    legal: 'Bdeir Holding Group Treasury & Shared Overhead',
    ar: 'مجموعة بدير القابضة · الخزينة والمركز الرئيسي',
    mof: 'Group Treasury & Consolidation',
    address: 'Ras Beirut, Hamra Street 776, Beirut, Lebanon',
    phone: 'Tel: 01/998550-1 · 03/224839'
  };
  const CO_BLANCA = {
    co: 'Blanca',
    short: 'Blanca',
    legal: 'Blanca Beach Resort & Hospitality Operations',
    ar: 'منتجع بلانكا السياحي',
    mof: 'Hospitality Division · Blanca',
    address: 'South Coast Highway, Lebanon',
    phone: 'Hospitality Operations'
  };
  const CO_LAUNA = {
    co: 'La Una',
    short: 'La Una',
    legal: 'La Una Dining & Lounge Operations',
    ar: 'لا أونا للمطاعم والضيافة',
    mof: 'Hospitality Division · La Una',
    address: 'Beirut Waterfront & Coastal District, Lebanon',
    phone: 'Hospitality Operations'
  };
  const CO_PALMS = {
    co: 'Palms',
    short: 'Palms',
    legal: 'The Palms Beach Resort & Cabanas',
    ar: 'منتجع بالمز السياحي',
    mof: 'Hospitality Division · Palms',
    address: 'Coastal Highway, Lebanon',
    phone: 'Hospitality Operations'
  };
  const CO_VOILE = {
    co: 'Voile',
    short: 'Voile',
    legal: 'Voile Beach Club & Events',
    ar: 'فوال بيتش كلوب',
    mof: 'Hospitality Division · Voile',
    address: 'Coastal Highway, Lebanon',
    phone: 'Hospitality Operations'
  };
  const CO_PLATINUM = {
    co: 'Platinum',
    short: 'Platinum',
    legal: 'Platinum Fitness, Wellness & Pool Club',
    ar: 'نادي بلاتينوم الرياضي والصحي',
    mof: 'Hospitality & Wellness · Platinum',
    address: 'Beirut, Lebanon',
    phone: 'Wellness & Memberships'
  };
  const CO_HOSP_ALL = {
    co: 'Hospitality Group',
    short: 'Hospitality Group',
    legal: 'Bdeir Holding · Hospitality & Resorts Group (Blanca · La Una · Palms · Voile · Platinum)',
    ar: 'مجموعة الضيافة والمنتجعات · بلانكا ولا أونا وبالمز وفوال وبلاتينوم',
    mof: 'Hospitality Consolidated Division',
    address: 'Beirut & Coastal Resorts, Lebanon',
    phone: 'Hospitality Operations'
  };
  const CO_KORRI = {
    co: 'Korri Auto',
    short: 'Korri Auto',
    legal: 'Korri Auto Trading & Spare Parts S.A.R.L',
    ar: 'شركة قري أوتو لتجارة السيارات وقطع الغيار',
    mof: 'Commercial Register & VAT · Korri Auto',
    address: 'Industrial Highway, Beirut, Lebanon',
    phone: 'Automotive & Parts Division'
  };
  const CO_SHACMAN = {
    co: 'Shacman',
    short: 'Shacman',
    legal: 'Shacman Heavy Trucks & Machinery Trading',
    ar: 'شاكمان لتجارة الشاحنات والآليات الثقيلة',
    mof: 'Heavy Trucks & VIN Registry · Shacman',
    address: 'Heavy Commercial Zone, Beirut, Lebanon',
    phone: 'Heavy Trucks Division'
  };
  const CO_TRD_ALL = {
    co: 'Trading Group',
    short: 'Trading Group',
    legal: 'Bdeir Holding · Automotive & Heavy Trading Group (Korri Auto · Shacman)',
    ar: 'مجموعة تجارة السيارات والشاحنات وقطع الغيار · قري أوتو وشاكمان',
    mof: 'Trading Consolidated Division',
    address: 'Beirut, Lebanon',
    phone: 'Trading Operations'
  };
  const CO_PROPERTIES = {
    co: 'Properties',
    short: 'Properties',
    legal: 'Bdeir Real Estate & Property Portfolio (Properties BU)',
    ar: 'إدارة العقارات والأملاك · محفظة الإيجارات',
    mof: 'Property Management & Lease Portfolio',
    address: 'Ras Beirut & Riad El Solh, Beirut, Lebanon',
    phone: 'Real Estate Operations'
  };
  const CO_4235 = {
    co: '4235 Company S.A.L',
    short: '4235 Company S.A.L',
    legal: '4235 Company S.A.L · Property & Commercial Lessors',
    ar: 'شركة 4235 ش.م.ل · العقارات والتأجير التجاري',
    mof: 'Official MoF VAT Landlord · 11% VAT Schedule',
    address: 'Msaytbeh, Beirut, Lebanon',
    phone: 'Real Estate Operations'
  };
  const CO_RE_ALL = {
    co: 'Real Estate Group',
    short: 'Real Estate Group',
    legal: 'Bdeir Holding · Real Estate & Property Group (Properties · 4235 Company S.A.L)',
    ar: 'مجموعة العقارات والأملاك · شركة 4235 ش.م.ل ومحفظة العقارات',
    mof: 'Real Estate Consolidated Division',
    address: 'Ras Beirut & Riad El Solh, Beirut, Lebanon',
    phone: 'Real Estate Operations'
  };
  const CO_INS = {
    co: 'Insurance Company',
    short: 'Insurance Brokerage',
    legal: 'Bdeir Insurance Brokerage & Risk Advisory',
    ar: 'مؤسسة الوساطة التأمينية وإدارة البوالص',
    mof: 'Insurance Brokerage · Motor · Medical · Marine · Property',
    address: 'Beirut, Lebanon',
    phone: 'Insurance Operations'
  };
  const CO_LEGAL = {
    WTC: CO_WTC, wtc: CO_WTC,
    BBC: CO_BBC, BBConstruction: CO_BBC, bbconstruction: CO_BBC,
    LT: CO_LT, 'Lions Transport': CO_LT, lionstransport: CO_LT,
    ALL: CO_ALL, 'manufacturing-group': CO_ALL, 'industry:Manufacturing': CO_ALL,
    'Bdeir Holding': CO_HOLDING, bdeirholding: CO_HOLDING, 'industry:Holding & Treasury': CO_HOLDING,
    Blanca: CO_BLANCA, blanca: CO_BLANCA,
    'La Una': CO_LAUNA, launa: CO_LAUNA,
    Palms: CO_PALMS, palms: CO_PALMS,
    Voile: CO_VOILE, voile: CO_VOILE,
    Platinum: CO_PLATINUM, platinum: CO_PLATINUM,
    'Hospitality Group': CO_HOSP_ALL, 'industry:Hospitality & Resorts': CO_HOSP_ALL,
    'Korri Auto': CO_KORRI, korriauto: CO_KORRI,
    Shacman: CO_SHACMAN, shacman: CO_SHACMAN,
    'Trading Group': CO_TRD_ALL, 'industry:Automotive & Heavy Trading': CO_TRD_ALL,
    Properties: CO_PROPERTIES, properties: CO_PROPERTIES,
    '4235 Company S.A.L': CO_4235, '4235company': CO_4235,
    'Real Estate Group': CO_RE_ALL, 'industry:Real Estate & Property': CO_RE_ALL,
    'Insurance Company': CO_INS, insurance: CO_INS, 'industry:Insurance & Brokerage': CO_INS
  };

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  const _RDL_NF_US = [];
  function _rdlFmtUsNum(n, dp = 0) {
    if (dp === 0) {
      if (n === 0) return (1 / n < 0) ? '-0' : '0';
      if (n > 0 && n < 1000 && (n | 0) === n) return '' + n;
      if (n < 0 && n > -1000 && (n | 0) === n) return '' + n;
    }
    if (dp >= 0 && dp <= 6 && (dp | 0) === dp) {
      let nf = _RDL_NF_US[dp];
      if (!nf) {
        nf = _RDL_NF_US[dp] = new Intl.NumberFormat('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
      }
      return nf.format(n);
    }
    return n.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
  }

  function fmtUsd(v, dp = 0) {
    const n = Number(v || 0);
    if (!Number.isFinite(n)) return '$0';
    const abs = _rdlFmtUsNum(Math.abs(n), dp);
    return (n < -0.0005 ? '-$' : '$') + abs;
  }

  function fmtUsdSigned(v, dp = 0) {
    const n = Number(v || 0);
    if (!Number.isFinite(n)) return '$0';
    const abs = _rdlFmtUsNum(Math.abs(n), dp);
    return n < -0.0005 ? `($${abs})` : `$${abs}`;
  }

  function fmtNum(v, dp = 0) {
    const n = Number(v || 0);
    if (!Number.isFinite(n)) return '0';
    return _rdlFmtUsNum(n, dp);
  }

  function _rdlHorizonEnd(ctx) {
    if (typeof window !== 'undefined' && typeof window.__mfgGetReportingHorizonDate === 'function') {
      const h = String(window.__mfgGetReportingHorizonDate() || '').slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(h)) return h;
    }
    const g = String((ctx && ctx.seed && ctx.seed.generated_at) || (typeof SEED !== 'undefined' && SEED && SEED.generated_at) || '').slice(0, 4);
    const nowY = new Date().getFullYear();
    const y = Math.max(2026, Number(g) || 0, Number.isFinite(nowY) ? nowY : 2026);
    return `${y}-12-31`;
  }

  function ensureRdlState(STATE, SEED) {
    const maxDate = String((SEED && SEED.generated_at) || '2026-10-21').slice(0, 10);
    if (!STATE.rdl) {
      STATE.rdl = {
        cat: 'All',
        search: '',
        paramsOpen: true,
        pinnedCoverNote: false,
        _dateTouched: false,
        params: {
          from: '2024-01-01',
          to: maxDate,
          asof: maxDate,
          period: 'Month',
          account: 'ALL',
          subAccount: 'ALL',
          customer: 'ALL',
          product: 'ALL',
          site: 'ALL',
          supplier: 'ALL',
          leg: 'ALL',
          category: 'ALL',
          staff: 'ALL',
          equipType: 'ALL',
          equipment: 'ALL',
          driver: 'ALL',
          year: 'ALL',
          month: 'ALL',
          invoiceNo: '2738',
          ticketId: '',
          receiptId: '',
          hrStaff: '',
          trdShareholder: 'ALL',
          hrPackMode: 'both',
          hrPackLang: 'bi',
          hrBordereauCo: '',
          hrBordereauYear: '',
          hrBordereauPeriod: 'annual'
        }
      };
    }
    const curGlobalSig = `${STATE.period || 'all'}|${STATE.dateFrom || ''}|${STATE.dateTo || ''}`;
    if (STATE.rdl._lastGlobalPeriodSig !== undefined && STATE.rdl._lastGlobalPeriodSig !== curGlobalSig) {
      STATE.rdl._dateTouched = false;
      STATE.rdl._autoExtendedTo = '';
    }
    STATE.rdl._lastGlobalPeriodSig = curGlobalSig;
    if (!STATE.rdl._dateTouched) {
      const ent = (typeof window !== 'undefined' && window.MFG_ENTERPRISE) || null;
      const hasCustomBounds = Boolean(STATE.dateFrom || STATE.dateTo || STATE.period === 'custom');
      const pr = (!hasCustomBounds && STATE.period && STATE.period !== 'all' && ent && typeof ent.periodRange === 'function')
        ? ent.periodRange(STATE.period)
        : null;
      if (!hasCustomBounds && !pr && (!STATE.period || STATE.period === 'all')) {
        STATE.rdl.params.from = '2024-01-01';
        STATE.rdl.params.to = maxDate;
        STATE.rdl.params.asof = maxDate;
      } else if (pr && pr.from) {
        const f = String(pr.from).slice(0, 10);
        const rawT = String(pr.to || f).slice(0, 10);
        const t = rawT < f ? f : rawT;
        STATE.rdl.params.from = f;
        STATE.rdl.params.to = t;
        STATE.rdl.params.asof = t;
      } else {
        const f = String(STATE.dateFrom || '2024-01-01').slice(0, 10);
        const rawT = String(STATE.dateTo || maxDate).slice(0, 10);
        const t = rawT < f ? f : rawT;
        STATE.rdl.params.from = f;
        STATE.rdl.params.to = t;
        STATE.rdl.params.asof = t;
      }
      if (STATE.rdl._autoExtendedTo && /^\d{4}-\d{2}-\d{2}$/.test(STATE.rdl._autoExtendedTo) && STATE.rdl._autoExtendedTo > STATE.rdl.params.to) {
        STATE.rdl.params.to = STATE.rdl._autoExtendedTo;
        STATE.rdl.params.asof = STATE.rdl._autoExtendedTo;
      }
    }
    return STATE.rdl;
  }

  function normalizeStateCo(stateCo) {
    const raw = String(stateCo || '');
    if (CO_LEGAL[raw]) return CO_LEGAL[raw].co;
    const s = raw.toLowerCase();
    if (s === 'democompany') {
      const dInd = (typeof window !== 'undefined' && window.MFG_ENTERPRISE && window.MFG_ENTERPRISE.STATE && window.MFG_ENTERPRISE.STATE.demoCompanyIndustry) || 'Hospitality & Resorts';
      if (dInd === 'Holding & Treasury') return 'Bdeir Holding';
      if (dInd === 'Hospitality & Resorts') return 'Hospitality Group';
      if (dInd === 'Automotive & Heavy Trading') return 'Trading Group';
      if (dInd === 'Real Estate & Property') return 'Real Estate Group';
      if (dInd === 'Insurance & Brokerage') return 'Insurance Company';
      return 'ALL';
    }
    if (s === 'wtc') return 'WTC';
    if (s === 'bbconstruction' || s === 'bbc') return 'BBConstruction';
    if (s === 'lionstransport' || s === 'lions transport' || s === 'lt') return 'Lions Transport';
    if (s === 'bdeirholding' || s === 'bdeir holding' || s === 'industry:holding & treasury' || s === 'industry:holding') return 'Bdeir Holding';
    if (s === 'blanca') return 'Blanca';
    if (s === 'launa' || s === 'la una') return 'La Una';
    if (s === 'palms') return 'Palms';
    if (s === 'voile') return 'Voile';
    if (s === 'platinum') return 'Platinum';
    if (s === 'industry:hospitality & resorts' || s === 'industry:hospitality') return 'Hospitality Group';
    if (s === 'korriauto' || s === 'korri auto') return 'Korri Auto';
    if (s === 'shacman') return 'Shacman';
    if (s === 'industry:automotive & heavy trading' || s === 'industry:trading') return 'Trading Group';
    if (s === 'properties') return 'Properties';
    if (s === '4235company' || s === '4235 company s.a.l') return '4235 Company S.A.L';
    if (s === 'industry:real estate & property' || s === 'industry:realestate') return 'Real Estate Group';
    if (s === 'insurance' || s === 'insurance company' || s === 'industry:insurance & brokerage' || s === 'industry:insurance') return 'Insurance Company';
    return 'ALL';
  }

  const RDL_GROUP_COMPANIES = {
    'ALL': ['WTC', 'BBConstruction', 'Lions Transport'],
    'Hospitality Group': ['Blanca', 'La Una', 'Palms', 'Voile', 'Platinum'],
    'Trading Group': ['Korri Auto', 'Shacman'],
    'Real Estate Group': ['Properties', '4235 Company S.A.L']
  };

  function coMatch(rowCo, normCo, allowedCos) {
    const rc = String(rowCo || '');
    if (allowedCos && allowedCos.length && rc && !allowedCos.includes(rc)) return false;
    if (!normCo || normCo === 'ALL') {
      return !rc || RDL_GROUP_COMPANIES.ALL.includes(rc);
    }
    if (RDL_GROUP_COMPANIES[normCo]) {
      return RDL_GROUP_COMPANIES[normCo].includes(rc);
    }
    return rc === String(normCo);
  }

  function rowDate(r, basis) {
    if (basis === 'rep' && r.rep_date) return String(r.rep_date).slice(0, 10);
    return String(r.date || r.start_date || '').slice(0, 10);
  }

  function inWindow(d, from, to) {
    if (!d) return false;
    const s = String(d).slice(0, 10);
    if (from && s < from) return false;
    if (to && s > to) return false;
    return true;
  }

  function companyBlockHtml(coKey, ctxOpt) {
    const L = CO_LEGAL[coKey] || CO_LEGAL.WTC;
    const isDemo = ctxOpt ? stmtIsDemo(ctxOpt) : false;
    const hk = stmtHooks();
    const prof = (!isDemo && hk && typeof hk.coTaxProfile === 'function')
      ? (hk.coTaxProfile(L.co || coKey) || hk.coTaxProfile(coKey))
      : null;
    const legalEn = (prof && prof.legal_en) || L.legal;
    const legalAr = (prof && prof.legal_ar) || L.ar;
    const mofLine = (prof && prof.mof_no) ? `MoF Tax / VAT Reg. No: ${prof.mof_no}` : L.mof;
    const addrLine = (prof && (prof.address_en || prof.address)) || L.address;
    const contactParts = [];
    if (prof && prof.phone) contactParts.push(`Tel: ${prof.phone}`);
    if (prof && prof.email) contactParts.push(`Email: ${prof.email}`);
    const contactLine = contactParts.length ? contactParts.join(' · ') : L.phone;
    return `
      <div class="rdl-co-block">
        <div class="rdl-co-legal">${esc(legalEn)}</div>
        <div class="rdl-co-ar" dir="rtl" data-no-i18n="1">${esc(legalAr)}</div>
        <div class="rdl-co-meta">${esc(mofLine)}</div>
        <div class="rdl-co-meta" data-no-i18n="1">${esc(addrLine)}</div>
        ${contactLine ? `<div class="rdl-co-meta" data-no-i18n="1">${esc(contactLine)}</div>` : ''}
      </div>
    `;
  }

  function metaRowsHtml(rows) {
    return `
      <table class="rdl-meta-box">
        <tbody>
          ${rows.map(([lab, val], i) => `
            <tr>
              <td class="rdl-meta-lbl">${esc(lab)}</td>
              <td class="rdl-meta-val ${i === 0 ? 'bold' : ''}">${esc(val)}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;
  }

  function partyBlockHtml(label, name, sub, mof, phoneAddr) {
    return `
      <div class="rdl-party-box">
        <div class="rdl-party-hdr">${esc(label)}</div>
        <div class="rdl-party-name">${esc(name || '—')}</div>
        ${sub && sub !== name ? `<div class="rdl-party-sub">${esc(sub)}</div>` : ''}
        ${mof ? `<div class="rdl-party-meta">${esc(mof)}</div>` : ''}
        ${phoneAddr ? `<div class="rdl-party-meta">${esc(phoneAddr)}</div>` : ''}
      </div>
    `;
  }

  function signatureRowHtml(leftLabel, rightLabel) {
    return `
      <div class="rdl-sig-row">
        <div class="rdl-sig-line">${esc(leftLabel)}</div>
        <div class="rdl-sig-line">${esc(rightLabel)}</div>
      </div>
    `;
  }


  // WTC division seals (approved Round-7 seal construction; masters in
  // OneDrive System\Manufacturing\WTC\Logo\SVG, copied to css/brand/). Printed only when the
  // statement's own company resolves to WTC, so counterparties can tell an Accounting-issued
  // financial document from a Logistics field slip; executive reports carry the corporate seal.
  const WTC_SEAL_DIVISION_BY_REPORT = {
    '05': 'accounting', '06': 'accounting', '07': 'accounting', '09': 'accounting', '10': 'accounting',
    '13': 'accounting', '14': 'accounting', '15': 'accounting', '16': 'accounting', '18': 'accounting',
    '19': 'accounting', '20': 'accounting', '22': 'accounting',
    '11': 'logistics', '12': 'logistics', '17': 'logistics', '21': 'logistics',
    '01': 'corporate', '02': 'corporate', '03': 'corporate', '04': 'corporate', '08': 'corporate', '28': 'corporate'
  };
  const WTC_DIVISION_SEALS = {
    accounting: { file: 'wtc-accounting-seal.svg', alt: 'WTC Accounting' },
    logistics: { file: 'wtc-logistics-seal.svg', alt: 'WTC Logistics' },
    corporate: { file: 'wtc-seal.svg', alt: 'WTC' }
  };

  function wtcDivisionSealHtml(meta, coKey) {
    // Strict lookup: CO_LEGAL's WTC fallback must never stamp a WTC seal on another company.
    if (!coKey || CO_LEGAL[coKey] !== CO_WTC) return '';
    const id = String((meta && meta.id) || '').padStart(2, '0');
    const division = WTC_SEAL_DIVISION_BY_REPORT[id];
    const seal = division ? WTC_DIVISION_SEALS[division] : null;
    if (!seal) return '';
    const shellVer = (typeof window !== 'undefined' && window.__MFG_SHELL_VER) ? String(window.__MFG_SHELL_VER) : '';
    const src = `css/brand/${seal.file}${shellVer ? `?v=${encodeURIComponent(shellVer)}` : ''}`;
    return `<img class="rdl-division-seal" data-wtc-division="${division}" src="${src}" alt="${esc(seal.alt)}" width="84" height="84" decoding="sync" draggable="false">`;
  }

  function sheetHeaderHtml(meta, coKey, subtitle, noteText) {
    const L = CO_LEGAL[coKey] || CO_LEGAL.WTC;
    const sealHtml = wtcDivisionSealHtml(meta, coKey);
    const textHtml = `
        <div class="rdl-title-text">${esc(meta.title)} - ${esc(L.short)} / <span dir="rtl">${esc(meta.ar)}</span></div>
        <div class="rdl-subtitle-text"${meta && meta.id === '28' ? ' data-no-i18n="1"' : ''}>${esc(subtitle || '')}</div>
        ${(Array.isArray(noteText) ? noteText : [noteText]).filter(Boolean).map(n => `<div class="rdl-note-text">${esc(n)}</div>`).join('')}`;
    if (sealHtml) {
      return `
      <div class="rdl-title-block has-division-seal">
        ${sealHtml}
        <div class="rdl-title-main">${textHtml}
        </div>
      </div>
    `;
    }
    return `
      <div class="rdl-title-block">${textHtml}
      </div>
    `;
  }

  function sheetFooterHtml(coKey, pageNum, totalPages) {
    const L = CO_LEGAL[coKey] || CO_LEGAL.WTC;
    const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
    return `
      <div class="rdl-page-footer">
        <span>Generated ${esc(stamp)} · ${esc(L.short)} · ISABI Financial &amp; Operational Statements</span>
        <span>Page ${pageNum || 1} of ${totalPages || 1}</span>
      </div>
    `;
  }

  // Accounts of the printed statements for the Manufacturing companies. Names say what the companies do (aggregates,
  // sand, haulage), never a sample business. An account with no posting is not printed for a real company.
  const COA_ACCOUNTS = [
    { code: '101', name: 'Capital & Partner Equity / رأس المال', cls: '1 - Capital & Long-Term Liabilities', section: 'Equity & Long-Term Liabilities', normal: 'C' },
    { code: '121', name: 'Result Brought Forward From Earlier Years / نتائج مدورة', cls: '1 - Capital & Long-Term Liabilities', section: 'Equity & Long-Term Liabilities', normal: 'C' },
    { code: '164', name: 'Borrowings & Bank Credit Facilities / القروض والتسهيلات المصرفية', cls: '1 - Capital & Long-Term Liabilities', section: 'Equity & Long-Term Liabilities', normal: 'C' },
    { code: '165', name: 'Partner Current Accounts (Paid In Less Withdrawn) / جاري الشركاء', cls: '1 - Capital & Long-Term Liabilities', section: 'Equity & Long-Term Liabilities', normal: 'C' },
    { code: '181', name: 'Current Accounts with Group Companies / حسابات جارية مع شركات المجموعة', cls: '1 - Capital & Long-Term Liabilities', section: 'Equity & Long-Term Liabilities', normal: 'C' },
    { code: '215', name: 'Plant, Machinery & Equipment / الآلات والمعدات', cls: '2 - Fixed Assets', section: 'Fixed & Non-Current Assets', normal: 'D' },
    { code: '218', name: 'Transport Fleet & Heavy Vehicles / آليات النقل', cls: '2 - Fixed Assets', section: 'Fixed & Non-Current Assets', normal: 'D' },
    { code: '281', name: 'Accumulated Depreciation / الاستهلاكات المتراكمة', cls: '2 - Fixed Assets', section: 'Fixed & Non-Current Assets', normal: 'C' },
    { code: '311', name: 'Stock: Diesel Tank & Materials at Cost / مخزون المازوت والمواد', cls: '3 - Inventory', section: 'Current Assets', normal: 'D' },
    { code: '401', name: 'Suppliers — Accounts Payable / ذمم الموردين', cls: '4 - Third Party Accounts', section: 'Current Liabilities', normal: 'C' },
    { code: '411', name: 'Customers — Accounts Receivable / ذمم الزبائن', cls: '4 - Third Party Accounts', section: 'Current Assets', normal: 'D' },
    { code: '421', name: 'Personnel — Salaries & Advances / ذمم الموظفين والسلف', cls: '4 - Third Party Accounts', section: 'Current Liabilities', normal: 'C' },
    { code: '428', name: 'Loans & Advances Given and Received / قروض وسلف', cls: '4 - Third Party Accounts', section: 'Current Assets', normal: 'D' },
    { code: '442', name: 'State — VAT Collectible & Deductible / الضريبة على القيمة المضافة', cls: '4 - Third Party Accounts', section: 'Current Liabilities', normal: 'C' },
    { code: '4619', name: 'Plant-Owner Commission Payable / عمولة مالك المعمل المستحقة', cls: '4 - Third Party Accounts', section: 'Current Liabilities', normal: 'C' },
    { code: '467', name: 'Balances Carried In, Barter & Clearing / أرصدة مدورة ومقايضة ومقاصة', cls: '4 - Third Party Accounts', section: 'Current Assets', normal: 'D' },
    { code: '512', name: 'Banks & Financial Institutions (Fresh USD) / البنوك', cls: '5 - Financial Accounts', section: 'Cash & Treasury', normal: 'D' },
    { code: '531', name: 'Cash Till (USD and LBP) / الصندوق', cls: '5 - Financial Accounts', section: 'Cash & Treasury', normal: 'D' },
    { code: '601', name: 'Purchases of Materials, Haulage & Fuel / مشتريات المواد والنقل والمحروقات', cls: '6 - Expenses', section: 'Cost of Goods Sold', normal: 'D' },
    { code: '615', name: 'Plant & Fleet Maintenance & Spare Parts / الصيانة وقطع الغيار', cls: '6 - Expenses', section: 'Operating Expenses', normal: 'D' },
    { code: '622', name: 'Outside Services & General Expenses / خدمات خارجية ومصاريف عامة', cls: '6 - Expenses', section: 'Operating Expenses', normal: 'D' },
    { code: '6222', name: 'Plant-Owner Commission on Sales / عمولة مالك المعمل', cls: '6 - Expenses', section: 'Operating Expenses', normal: 'D' },
    { code: '641', name: 'Staff Salaries, Wages & Daily Labor / الرواتب والأجور', cls: '6 - Expenses', section: 'Payroll & Personnel', normal: 'D' },
    { code: '666', name: 'Foreign Exchange Losses / خسائر فروقات الصرف', cls: '6 - Expenses', section: 'Operating Expenses', normal: 'D' },
    { code: '701', name: 'Sales of Aggregates, Sand & Materials / مبيعات البحص والرمل والمواد', cls: '7 - Revenue', section: 'Operating Revenue', normal: 'C' },
    { code: '706', name: 'Transport & Hauling Revenue / إيرادات النقل', cls: '7 - Revenue', section: 'Operating Revenue', normal: 'C' },
    { code: '758', name: 'Other Operating Income (Scrap & Sundry Sales) / إيرادات تشغيلية أخرى', cls: '7 - Revenue', section: 'Operating Revenue', normal: 'C' },
    { code: '766', name: 'Foreign Exchange Gains / أرباح فروقات الصرف', cls: '7 - Revenue', section: 'Operating Revenue', normal: 'C' },
    { code: '709', name: 'Discounts Allowed & Settlement Concessions / الحسومات الممنوحة للزبائن', cls: '7 - Revenue', section: 'Operating Revenue', normal: 'D' },
    { code: '7733', name: 'Discounts Received on Supplier Settlements / الحسومات المكتسبة من الموردين', cls: '7 - Revenue', section: 'Operating Revenue', normal: 'C' }
  ];

  // ── Statement books: what the printed statements 02 to 07 may show ───────────────────────────────────────
  // Owner rule 2026-11-25: a real company's statements hold only what was recorded. No opening balance, capital,
  // asset or cash figure is assumed. Illustrative figures stay inside Demo Company and the public demo sandbox.
  const STMT_LBP_RATE = 89500; // the cash till's own LBP rate
  const stmtHooks = () => ((typeof window !== 'undefined' && window.__mfgStmtHooks) || null);
  function stmtIsDemo(ctx) {
    const h = stmtHooks();
    if (h && typeof h.demoScope === 'function') { try { return Boolean(h.demoScope()); } catch (_) { /* fall through */ } }
    const st = (ctx && ctx.state) || {};
    return Boolean(st.company === 'democompany' || st.demoVisitor);
  }
  // A company outside Manufacturing keeps full books in ISABI only once its cash book is loaded (the same rule as its
  // Cash Flow screen, which says Not Tracked Yet). Until then its sales side is here and its costs and cash are not.
  function stmtBooksKept(ctx) {
    if (!ctx || !ctx.ind || ctx.ind === 'Manufacturing' || stmtIsDemo(ctx)) return true;
    const h = stmtHooks();
    try {
      const t = (h && typeof h.tillAt === 'function') ? h.tillAt((ctx.state && ctx.state.company) || ctx.co, '') : null;
      return Boolean(t && t.tracked);
    } catch (_) { return false; }
  }
  // Partner, group-company and loan rows are confidential: only a seat the Cash Flow screen shows them to (Owner,
  // Supervisor, full-finance) gets them on a statement. Any doubt reads as no.
  function stmtFullFin() {
    const h = stmtHooks();
    try { return Boolean(h && typeof h.fullFin === 'function' && h.fullFin()); } catch (_) { return false; }
  }
  // Counted cash till of the scope on a day, in USD (LBP at the till's rate). null when no till is kept for the scope,
  // in Official Books (a part of the records only), in Demo Company, and for a seat without the partner and loan rows
  // (its ledger lacks them, so its cash could not be compared with the till).
  function stmtTillUsd(ctx, iso) {
    if (!ctx || (ctx.ind && ctx.ind !== 'Manufacturing') || ctx.officialScope || stmtIsDemo(ctx) || !stmtFullFin()) return null;
    const h = stmtHooks();
    if (!h || typeof h.tillAt !== 'function' || !/^\d{4}-\d{2}-\d{2}$/.test(String(iso || ''))) return null;
    const keys = ctx.co === 'ALL' ? ['wtc', 'bbconstruction', 'lionstransport'] : [String(ctx.co || '').toLowerCase().replace(/\s+/g, '')];
    const allowed = Array.isArray(ctx.allowedCos) ? ctx.allowedCos.map(c => String(c).toLowerCase().replace(/\s+/g, '')) : null;
    let tot = 0, any = false;
    for (const k of keys) {
      if (allowed && !allowed.includes(k)) { if (ctx.co === 'ALL') continue; return null; }
      let t = null;
      try { t = h.tillAt(k, iso); } catch (_) { t = null; }
      if (!t || !t.tracked || t.usd == null) return null; // a company in scope without a counted till: no comparison
      tot += Number(t.usd || 0) + Number(t.lbp || 0) / Number(t.rate || STMT_LBP_RATE);
      any = true;
    }
    if (!any) return null;
    const v = Math.round(tot * 100) / 100;
    return Math.abs(v) < 0.05 ? 0 : v;
  }
  const STMT_RECORDED_ONLY_NOTE = 'Built only from entries recorded in ISABI. Capital, assets and balances from before the first entry are not included.';
  const STMT_TILL_NOTE = 'Cash is shown at the counted till. Recorded cash entries that do not yet agree with the till are listed on their own line.';
  const STMT_SEAT_NOTE = 'Partner, group-company and loan accounts are not shown for this seat, so cash here leaves them out.';
  function stmtNotes(ctx, extra) {
    const out = dieselBasisNote(ctx).slice();
    if (!stmtIsDemo(ctx)) out.push(STMT_RECORDED_ONLY_NOTE);
    if (!stmtIsDemo(ctx) && (!ctx.ind || ctx.ind === 'Manufacturing' || ctx.ind === 'Automotive & Heavy Trading') && !stmtFullFin()) out.push(STMT_SEAT_NOTE);
    (extra || []).forEach(n => { if (n) out.push(n); });
    return out;
  }

  // Revenue class of a Manufacturing sales ticket (rule lives in app.js: sale / recharge / other_income).
  const saleRevClass = r => {
    const api = (typeof window !== 'undefined') ? window.__mfgRevenueClass : null;
    return (api && typeof api.classOf === 'function') ? api.classOf(r) : 'sale';
  };
  // Expense account of this statement pack that a recharged cost is credited to (the cost it recovers).
  // A truck or machine passed to a group company lands on 622 on purpose: this pack books Capital Expenditures
  // vouchers to 622 (see expAcct below), so the transfer is credited to the account its purchase was debited to.
  const rechargeExpenseAcct = prod => {
    const p = String(prod || '');
    if (/salar|wage|payroll/i.test(p)) return '641';
    if (/diesel|mazout|benzin|gasoline|fuel/i.test(p)) return '601';
    if (/oil|grease|filter|tire|tyre|wheel|battery|hammer|spare|repair|maint/i.test(p)) return '615';
    return '622';
  };

  // ── Diesel stock at purchase cost (owner rule 2026-11-12: no fixed diesel figure anywhere) ─────────────────
  // Statements ledger only. A bulk diesel purchase (category Fuel, sub-category Diesel / Mazout / blank, litres on
  // the line: the same rule as the tank ledger in app.js) goes into stock (311) at its cost before VAT. Every litre
  // that leaves the tank (fuel slip, generator draw, diesel sold, tank shortage) leaves at the moving weighted
  // average purchase cost of the litres in that company's tank, in the order things happened (transaction date).
  // Trips, agreement floors and the Driver Statement use the latest purchase price instead (MFG_FUEL_ECON).
  // A company with no priced diesel purchase in these books costs nothing out of stock: its diesel is whatever
  // its expense lines say. Deterministic, no AI (hard rule 15).
  const isBulkDieselRaw = r => /^fuel$/i.test(String((r && r.category) || '').trim())
    && (!String((r && r.subcategory) || '').trim() || /^(diesel|mazout)$/i.test(String(r.subcategory).trim()))
    && Number((r && r.qty) || 0) > 0;
  const isDieselItem = s => /diesel|mazout/i.test(String(s || 'Diesel'));
  const isDieselSaleProduct = p => /^diesel(\s*trans)?$|^mazout$/i.test(String(p || '').trim());

  // purchases: expAll rows with diesel_l; outs: [{ row, co, date, id, rank, l, field, rateField }]
  // (l > 0 leaves the tank, l < 0 comes back: a return or a surplus). Writes the cost and $/L onto each out row.
  // Same thresholds as the latest diesel price in app.js (_latestBulkDieselPrice): a delivery counts from 100 L (a
  // lump-sum station fill is typed as 1), and a $/L outside 0.4x to 2.5x of the median of the ten deliveries before it
  // is a typo. Such a line is not put into tank stock: it stays on the expense line, as it was booked before.
  const DIESEL_STOCK_MIN_L = 100;
  function screenDieselStockPurchases(purchases) {
    const sortKey = p => `${String(p.date || '').slice(0, 10)}|${String(p.id || '')}`;
    const cand = purchases.filter(p => {
      const l = Number(p.diesel_l || 0);
      const usd = Number(p.total_usd || 0) - Number(p.vat_usd || 0);
      if (p.is_vat_only || !l || !usd || (l > 0) !== (usd > 0)) { p.diesel_stock = false; return false; }
      if (Math.abs(l) < DIESEL_STOCK_MIN_L) { p.diesel_stock = false; return false; }
      return true;
    }).sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : (sortKey(a) > sortKey(b) ? 1 : 0)));
    const priceOf = p => (Number(p.total_usd || 0) - Number(p.vat_usd || 0)) / Number(p.diesel_l);
    const median = arr => { const s = arr.slice().sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
    const histCo = new Map();
    const histAll = [];
    cand.forEach(p => {
      const co = String(p.co || '');
      if (!histCo.has(co)) histCo.set(co, []);
      const own = histCo.get(co);
      const ref = own.length >= 3 ? median(own.slice(-10)) : (histAll.length >= 3 ? median(histAll.slice(-10)) : 0);
      const pr = priceOf(p);
      if (Number(p.diesel_l) > 0) {
        if (ref > 0 && (pr < ref * 0.4 || pr > ref * 2.5)) p.diesel_stock = false;
        own.push(pr);
        histAll.push(pr);
      }
    });
    return cand.filter(p => p.diesel_stock);
  }

  // purchases: rows already screened into stock (diesel_stock); each may get diesel_reval_usd (see below).
  // outs: [{ row, co, date, id, rank, l, field, rateField }] (l > 0 leaves the tank, l < 0 comes back: a sale return
  // or a surplus). Writes the cost and $/L onto each out row. Returns Map(company -> { litres, value, rate }): the
  // closing tank, where value is exactly what the ledger holds in 311 for that tank (ins - outs - revaluations).
  function costDieselStock(purchases, outs) {
    const byCo = new Map();
    const list = co => { if (!byCo.has(co)) byCo.set(co, []); return byCo.get(co); };
    // Undated rows are left out: the journal cannot post them, so they must not move the tank either.
    purchases.forEach(p => {
      const l = Number(p.diesel_l || 0);
      const usd = Math.round((Number(p.total_usd || 0) - Number(p.vat_usd || 0)) * 100) / 100;
      p.diesel_reval_usd = 0;
      if (!String(p.date || '').slice(0, 10)) return;
      list(String(p.co || '')).push({ kind: 'in', rank: 1, date: String(p.date || '').slice(0, 10), id: String(p.id || ''), l, usd, row: p });
    });
    outs.forEach(o => {
      if (!o.l || !String(o.date || '').slice(0, 10)) return;
      list(String(o.co || '')).push(Object.assign({ kind: 'out' }, o, { date: String(o.date || '').slice(0, 10), id: String(o.id || '') }));
    });
    const closing = new Map();
    const r2c = v => Math.round(v * 100) / 100;
    byCo.forEach((evs, co) => {
      evs.sort((a, b) => (a.date !== b.date ? (a.date < b.date ? -1 : 1) : (a.rank - b.rank) || (a.id < b.id ? -1 : (a.id > b.id ? 1 : 0))));
      const firstIn = evs.find(e => e.kind === 'in' && e.l > 0 && e.usd > 0);
      if (!firstIn) return; // nothing bought into stock: nothing is costed out of it
      // U is the ledger's own 311 balance for this tank, in cents, so the two never part. Litres drawn before the first
      // priced purchase take that purchase's price (the slips came first in the books). When the books draw more than
      // was bought (the tank runs below zero), the litres beyond the stock leave at the latest purchase price. A later
      // purchase covers part or all of that shortfall: only the litres it covers are re-priced, from the shortfall's
      // own average to this purchase's price, and the gap is posted as a revaluation (601 / 311) on that purchase. So
      // 311 = litres x price again once the tank is back above zero, and no purchase moves more than its own litres.
      let L = 0, U = 0, last = firstIn.usd / firstIn.l;
      evs.forEach(e => {
        if (e.kind === 'in') {
          const p = e.usd / e.l;
          if (L <= 1e-6 && e.l > 0) {
            let adj;
            if (L > -1e-6) {
              adj = r2c(U); // empty tank: a cent left over from rounding is cleared, nothing else
            } else {
              // average price the missing litres were drawn at (a return larger than the tank can leave it at or below
              // zero: then the last purchase price stands in for it)
              const h = (U / L > 0) ? U / L : last;
              const covered = Math.min(e.l, -L);
              adj = r2c(covered * (p - h)); // > 0: the covered litres cost more than they were drawn at (more expense)
            }
            if (adj) e.row.diesel_reval_usd = r2c(Number(e.row.diesel_reval_usd || 0) + adj);
            L += e.l; U = r2c(U + e.usd - adj);
            last = p;
          } else {
            L += e.l; U = r2c(U + e.usd);
            if (L > 1e-6 && U > 0) last = U / L;
          }
          return;
        }
        const rate = (L > 1e-6 && U > 0) ? U / L : last;
        const cost = r2c(e.l * rate);
        e.row[e.field] = cost;
        if (e.rateField) e.row[e.rateField] = Math.round(rate * 10000) / 10000;
        L -= e.l; U = r2c(U - cost);
      });
      // rate = the tank's own average (also below zero, where it is the shortfall's average), else the last price.
      closing.set(co, { litres: Math.round(L * 100) / 100, value: U, rate: Math.round((Math.abs(L) > 1e-6 && U / L > 0 ? U / L : last) * 10000) / 10000 });
    });
    return closing;
  }

  function getRdlIndustryForCo(normCo) {
    const c = String(normCo || 'ALL');
    if (c === 'Bdeir Holding') return 'Holding & Treasury';
    if (c === 'Blanca' || c === 'La Una' || c === 'Palms' || c === 'Voile' || c === 'Platinum' || c === 'Hospitality Group') return 'Hospitality & Resorts';
    if (c === 'Korri Auto' || c === 'Shacman' || c === 'Trading Group') return 'Automotive & Heavy Trading';
    if (c === 'Properties' || c === '4235 Company S.A.L' || c === 'Real Estate Group') return 'Real Estate & Property';
    if (c === 'Insurance Company') return 'Insurance & Brokerage';
    return 'Manufacturing';
  }

  const DOMAIN_RDL_TERMS = {
    'Manufacturing': {
      qtyUnit: 'm³', qtyDp: 1, qtyCol: 'Qty (m³)', volKpi: 'Volume Sold', txSingular: 'load', txPlural: 'loads', txCol: 'Loads',
      avgUnitLbl: 'Avg $/m³', rateCol: 'Unit Rate ($/m³)', sec1Title: '1. Sales & Revenue by Product',
      sec1ProdCol: 'Product / Grade', sec1TotalLbl: 'Total Production Mix',
      sec2Title: '2. Daily Plant Dispatch, Collections & Outflows (Most Recent Operating Days)',
      sec2VolCol: 'Dispatched (m³)', sec2RmCol: 'RM Purchases ($)', sec2FuelCol: 'Diesel (L)',
      cfCustIn: 'Customer Receipts & Collections (تحصيلات الزبائن)',
      cfRmOut: 'Material, Haulage & Supplier Payments (مدفوعات الموردين)',
      cfFuelOut: 'Diesel & Fleet Fuel Payments (مدفوعات المحروقات)',
      cfExpOut: 'Plant Maintenance & General OPEX Paid (مدفوعات المصاريف والصيانة)',
      plSales: 'Material & Product Sales (Excl. VAT)',
      plRm: 'Raw Materials Intake & Haulage',
      plFuel: 'Fleet & Plant Diesel Consumption',
      plExp: 'Plant Maintenance & General Operating Expenses',
      custSubTitle: 'Account 411 · Trade Customer',
      custDefault: '', siteDefault: '', supDefault: '',
      supSubtitle: 'Raw Materials, Parts & Plant Supplies',
      doc21Label: 'Delivery Ticket', doc21NoLbl: 'Delivery Ticket No', doc21DateLbl: 'Dispatch Date',
      doc21Ref1Lbl: 'Truck', doc21Ref1Def: 'Plant Truck', doc21Ref2Lbl: 'Driver', doc21Ref2Def: 'Assigned Driver',
      doc21SitePfx: 'Project Site', doc21ProdCol: 'Product', doc21SiteCol: 'Delivery Site',
      doc21TotalLbl: 'Total Certified Delivery', doc21SigLeft: 'Plant Dispatcher / مسؤول التحميل', doc21SigRight: 'Site Engineer / المستلم في الورشة',
      rcptDescDef: 'Material Supply'
    },
    'Holding & Treasury': {
      qtyUnit: 'tx', qtyDp: 0, qtyCol: 'Transfers', volKpi: 'Treasury Transfers', txSingular: 'transfer', txPlural: 'transfers', txCol: 'Legs',
      avgUnitLbl: 'Avg / Leg', rateCol: 'Transfer Amount ($)', sec1Title: '1. Intercompany Funding & Advisory by Corridor / Stream',
      sec1ProdCol: 'Corridor / Stream', sec1TotalLbl: 'Total Treasury & Advisory Mix',
      sec2Title: '2. Daily Treasury Clearing, Sister Settlements & Overhead Outflows',
      sec2VolCol: 'Transfers', sec2RmCol: 'Facility Outflows ($)', sec2FuelCol: 'Utility (L)',
      cfCustIn: 'Sister Entity Repayments & Advisory Receipts (تحصيلات الشركات الشقيقة)',
      cfRmOut: 'Intercompany Advances & Facility Funding (تمويل الشركات الشقيقة)',
      cfFuelOut: 'HQ Generator & Fleet Fuel Payments (مدفوعات محروقات المركز)',
      cfExpOut: 'Holding Shared Services & General OPEX Paid (مدفوعات المصاريف الإدارية)',
      plSales: 'Intercompany Treasury & Advisory Income (Excl. VAT)',
      plRm: 'Central Facility & Sister Funding Cost',
      plFuel: 'HQ Fleet & Utility Fuel Consumption',
      plExp: 'Shared Corporate Services & General Overhead',
      custSubTitle: 'Account 451 / 411 · Sister Entity & Counterparty Account',
      custDefault: 'WTC', siteDefault: 'Group Treasury', supDefault: 'Corporate Advisory Services',
      supSubtitle: 'Legal, Audit & Shared Corporate Vendors',
      doc21Label: 'Transfer Advice', doc21NoLbl: 'Transfer Advice No', doc21DateLbl: 'Value Date',
      doc21Ref1Lbl: 'Channel', doc21Ref1Def: 'Bank Wire', doc21Ref2Lbl: 'Authorized By', doc21Ref2Def: 'Group Treasury',
      doc21SitePfx: 'Corridor', doc21ProdCol: 'Treasury Corridor / Purpose', doc21SiteCol: 'Sister Scope',
      doc21TotalLbl: 'Total Certified Treasury Transfer', doc21SigLeft: 'Group Treasury Desk / مكتب الخزينة', doc21SigRight: 'Counterparty Confirmation / توقيع المستلم',
      rcptDescDef: 'Intercompany Settlement'
    },
    'Hospitality & Resorts': {
      qtyUnit: 'covers', qtyDp: 0, qtyCol: 'Covers / Units', volKpi: 'Covers & Chalets', txSingular: 'close', txPlural: 'closes', txCol: 'Sheets',
      avgUnitLbl: 'Avg Check', rateCol: 'Avg Rate ($)', sec1Title: '1. Venue, Chalet & Membership Revenue by Category',
      sec1ProdCol: 'Outlet / Revenue Category', sec1TotalLbl: 'Total Resort Revenue Mix',
      sec2Title: '2. Daily Venue Closes, POS Collections, Commissary & Energy Outflows',
      sec2VolCol: 'Covers', sec2RmCol: 'Kitchen & Cellar ($)', sec2FuelCol: 'Gen. Diesel (L)',
      cfCustIn: 'POS Till Closes, Chalet & Membership Collections (تحصيلات الصناديق والاشتراكات)',
      cfRmOut: 'Commissary, F&B & Cellar Supplier Payments (مدفوعات المطبخ والمستودع)',
      cfFuelOut: 'Resort Generator Diesel & Energy Payments (مدفوعات المازوت والطاقة)',
      cfExpOut: 'Resort Housekeeping, Maintenance & OPEX Paid (مدفوعات الصيانة والتشغيل)',
      plSales: 'Venue POS, Chalet & Seasonal Membership Revenue (Excl. VAT)',
      plRm: 'Kitchen, Bar & Cellar Commissary Consumption',
      plFuel: 'Resort Prime Generator Diesel Consumption',
      plExp: 'Resort Maintenance, Housekeeping & Operating Expenses',
      custSubTitle: 'Account 411 · Resort Member & Hospitality Client',
      custDefault: 'Blanca Main Venue', siteDefault: 'South Coast Resort', supDefault: 'Main Commissary Suppliers',
      supSubtitle: 'F&B Commissary, Beverage Cellar & Resort Contractors',
      doc21Label: 'Venue Close Slip', doc21NoLbl: 'Venue Close Ref', doc21DateLbl: 'Operating Date',
      doc21Ref1Lbl: 'Outlet / Terminal', doc21Ref1Def: 'Main POS', doc21Ref2Lbl: 'Duty Manager', doc21Ref2Def: 'Resort Manager',
      doc21SitePfx: 'Resort Outlet', doc21ProdCol: 'Revenue Stream / Membership', doc21SiteCol: 'Venue / Cabana',
      doc21TotalLbl: 'Total Certified Venue Voucher', doc21SigLeft: 'Resort Cashier / أمين الصندوق', doc21SigRight: 'Duty Manager / مدير الصالة',
      rcptDescDef: 'Resort & Membership Settlement'
    },
    'Automotive & Heavy Trading': {
      qtyUnit: 'units', qtyDp: 0, qtyCol: 'Qty (Units)', volKpi: 'Units Invoiced', txSingular: 'invoice', txPlural: 'invoices', txCol: 'Invoices',
      avgUnitLbl: 'Avg / Unit', rateCol: 'Unit Price ($)', sec1Title: '1. Commercial Vehicle & OEM Spare Parts Revenue by Line',
      sec1ProdCol: 'Vehicle Model / Part Line', sec1TotalLbl: 'Total Trading Sales Mix',
      sec2Title: '2. Daily Showroom & Counter Invoicing, Collections & Import Outflows',
      sec2VolCol: 'Units', sec2RmCol: 'Imports & Landed ($)', sec2FuelCol: 'Workshop Lube (L)',
      cfCustIn: 'Showroom, Fleet & Spare Parts Customer Collections (تحصيلات مبيعات الآليات وقطع الغيار)',
      cfRmOut: 'OEM Import Letters, Customs & Freight Payments (مدفوعات الاستيراد والجمارك)',
      cfFuelOut: 'PDI & Workshop Lubricants / Fuel Payments (مدفوعات الورشة والزيوت)',
      cfExpOut: 'Showroom, Warehouse & Warranty OPEX Paid (مدفوعات المعارض والمستودعات)',
      plSales: 'Heavy Trucks & OEM Spare Parts Sales (Excl. VAT)',
      plRm: 'Landed Cost of Imported Vehicles & Spare Parts (FOB + CIF)',
      plFuel: 'Workshop PDI & Service Bay Consumables',
      plExp: '5-Warehouse, Showroom & Commercial Operating Expenses',
      custSubTitle: 'Account 411 · Commercial Fleet & Parts Customer',
      custDefault: 'Commercial Fleet Buyer', siteDefault: 'Main Showroom', supDefault: 'Shaanxi Heavy Duty Automobile Import & Export',
      supSubtitle: 'Overseas OEM Exporters, Customs Clearing & Freight Forwarders',
      doc21Label: 'Release & PDI Note', doc21NoLbl: 'Delivery / Release No', doc21DateLbl: 'Release Date',
      doc21Ref1Lbl: 'Chassis / VIN', doc21Ref1Def: 'Warehouse SKU', doc21Ref2Lbl: 'Warehouse / Book', doc21Ref2Def: 'Main Showroom',
      doc21SitePfx: 'Dispatch Location', doc21ProdCol: 'Vehicle Model / OEM Part Description', doc21SiteCol: 'Warehouse / Category',
      doc21TotalLbl: 'Total Certified Goods Release', doc21SigLeft: 'Showroom / Storekeeper / أمين المستودع', doc21SigRight: 'Buyer / Authorized Receiver / توقيع المستلم',
      rcptDescDef: 'Vehicle & Parts Invoice'
    },
    'Real Estate & Property': {
      qtyUnit: 'units', qtyDp: 0, qtyCol: 'Units / Periods', volKpi: 'Billed Tranches', txSingular: 'bill', txPlural: 'bills', txCol: 'Bills',
      avgUnitLbl: 'Avg / Tranche', rateCol: 'Period Rate ($)', sec1Title: '1. Commercial Lease Rent & Property Deed Sales by Asset',
      sec1ProdCol: 'Lease / Deed Stream', sec1TotalLbl: 'Total Portfolio Billing Mix',
      sec2Title: '2. Daily Rent Invoicing, Tenant Receipts & Fit-Out Contractor Outflows',
      sec2VolCol: 'Tranches', sec2RmCol: 'Fit-Out & WOs ($)', sec2FuelCol: 'Bldg Gen (L)',
      cfCustIn: 'Tenant Rent Receipts, Escrow & Buyer Instalments (تحصيلات الإيجارات والمبيعات العقارية)',
      cfRmOut: 'MEP Fit-Out, Contractor & CAPEX Work Order Payments (مدفوعات المقاولين والتجهيز)',
      cfFuelOut: 'Building Generator & Common-Area Utility Payments (مدفوعات المولدات والخدمات المشتركة)',
      cfExpOut: 'Municipal Taxes, Cadastral & Property OPEX Paid (مدفوعات الرسوم البلدية والعقارية)',
      plSales: 'Commercial & Residential Lease Rent & Deed Revenue (Excl. VAT)',
      plRm: 'Building Fit-Out, MEP Work Orders & Recoverable Charges',
      plFuel: 'Common-Area Generator & HVAC Energy Cost',
      plExp: 'Property Management, Municipal & Cadastral Expenses',
      custSubTitle: 'Account 411 · Commercial Tenant / Property Buyer',
      custDefault: 'Commercial Leaseholder', siteDefault: 'Beirut Portfolio', supDefault: 'MEP Fit-Out Contractor',
      supSubtitle: 'MEP Contractors, Facility Maintenance & Municipal Authorities',
      doc21Label: 'Lease / Handover Note', doc21NoLbl: 'Schedule / Handover No', doc21DateLbl: 'Billing Date',
      doc21Ref1Lbl: 'Building Unit', doc21Ref1Def: 'Leased Unit', doc21Ref2Lbl: 'Entity', doc21Ref2Def: 'Portfolio Management',
      doc21SitePfx: 'Property Asset', doc21ProdCol: 'Lease Period / Property Unit', doc21SiteCol: 'Property / Plot',
      doc21TotalLbl: 'Total Certified Property Schedule', doc21SigLeft: 'Property Management / إدارة العقارات', doc21SigRight: 'Tenant / Buyer Signature / توقيع المستأجر',
      rcptDescDef: 'Rent & Property Tranche'
    },
    'Insurance & Brokerage': {
      qtyUnit: 'pol', qtyDp: 0, qtyCol: 'Policies', volKpi: 'Policies Bound', txSingular: 'policy', txPlural: 'policies', txCol: 'Policies',
      avgUnitLbl: 'Avg GWP', rateCol: 'Premium ($)', sec1Title: '1. Bound Policies, Endorsements & Brokerage Production by Line',
      sec1ProdCol: 'Insurance Line & Product', sec1TotalLbl: 'Total Bound Portfolio',
      sec2Title: '2. Daily Policy Binding, Client Premium Collections & Carrier Bordereaux',
      sec2VolCol: 'Policies', sec2RmCol: 'Carrier Bordereaux ($)', sec2FuelCol: 'Survey Fleet (L)',
      cfCustIn: 'Policyholder Premium & Instalment Collections (تحصيلات أقساط التأمين من المضمونين)',
      cfRmOut: 'Carrier Bordereau Net Premium Remittances (تسديدات صافي الأقساط لشركات التأمين)',
      cfFuelOut: 'Survey & Advocacy Fleet Mobility Payments (مدفوعات التنقل والمعاينة)',
      cfExpOut: 'Brokerage Desk, Licensing & General OPEX Paid (مدفوعات مصاريف مكتب الوساطة)',
      plSales: 'Written Premiums, Brokerage Commissions & Policy Fees',
      plRm: 'Net Carrier Bordereau Payables & Reinsurance Share',
      plFuel: 'Claims Survey & Field Inspection Mobility',
      plExp: 'Brokerage Desk Administration & Operating Expenses',
      custSubTitle: 'Account 4112 · Policyholder Premium Receivable',
      custDefault: 'Corporate Policyholder', siteDefault: 'Underwriting Carrier', supDefault: 'MedGulf',
      supSubtitle: 'Underwriting Insurance Carriers & Bordereau Accounts (Account 4017)',
      doc21Label: 'Policy Borderaux Slip', doc21NoLbl: 'Cover / Policy No', doc21DateLbl: 'Effective Date',
      doc21Ref1Lbl: 'Underwriting Carrier', doc21Ref1Def: 'Carrier', doc21Ref2Lbl: 'Producer', doc21Ref2Def: 'Brokerage Desk',
      doc21SitePfx: 'Carrier', doc21ProdCol: 'Insurance Line & Coverage', doc21SiteCol: 'Underwriting Carrier',
      doc21TotalLbl: 'Total Certified Policy Cover Schedule', doc21SigLeft: 'Brokerage Underwriting / قسم الإصدار', doc21SigRight: 'Policyholder / المضمون',
      rcptDescDef: 'Policy Premium Instalment'
    }
  };

  function getDomainRdlTerms(ind) {
    return DOMAIN_RDL_TERMS[ind] || DOMAIN_RDL_TERMS['Manufacturing'];
  }

  function getCoaAccountsForInd(ind) {
    if (!ind || ind === 'Manufacturing') return COA_ACCOUNTS;
    const rev701Map = {
      'Holding & Treasury': 'Intercompany Treasury & Shared Advisory Income / إيرادات الخزينة والخدمات المشتركة',
      'Hospitality & Resorts': 'Venue POS, Chalet & Seasonal Membership Revenue / إيرادات المنتجعات والاشتراكات',
      'Automotive & Heavy Trading': 'Commercial Vehicles & OEM Spare Parts Sales / مبيعات الشاحنات وقطع الغيار',
      'Real Estate & Property': 'Commercial & Residential Lease Rent & Deed Sales / إيرادات عقود الإيجار والعقارات',
      'Insurance & Brokerage': 'Policy Production, Brokerage Commissions & Fees / إيرادات البوالص وعمولات الوساطة'
    };
    const cogs601Map = {
      'Holding & Treasury': 'Sister Facility Funding & Treasury Direct Cost / أعباء التمويل والتسهيلات المركزية',
      'Hospitality & Resorts': 'Commissary F&B, Beverage Cellar & Generator Cost / كلفة المطبخ والمستودع والطاقة',
      'Automotive & Heavy Trading': 'Landed Cost of Imported Vehicles & Parts (FOB + CIF) / كلفة البضاعة المستوردة',
      'Real Estate & Property': 'Building Fit-Out, MEP Work Orders & Common Utilities / كلفة التجهيز والصيانة العقارية',
      'Insurance & Brokerage': 'Carrier Net Premium Remittances & Bordereaux / صافي الأقساط المستحقة لشركات التأمين'
    };
    const inv311Map = {
      'Holding & Treasury': 'Short-Term Treasury Placements & Clearing / توظيفات وحسابات مقاصة قصيرة الأجل',
      'Hospitality & Resorts': 'Kitchen Commissary, Cellar & Resort Supplies Stock / مخزون المطبخ والمشروبات والمنتجع',
      'Automotive & Heavy Trading': 'Showroom VIN Fleet & 5-Warehouse Spare Parts Stock / مخزون الشاحنات وقطع الغيار',
      'Real Estate & Property': 'Property Units Held for Sale & Fit-Out Materials / وحدات عقارية ومواد تجهيز',
      'Insurance & Brokerage': 'Unbilled Renewal Pipeline & Stamps Stock / طوابع وعقود قيد الإصدار'
    };
    return [
      { code: '101', name: 'Subscribed Capital & Partner Equity / رأس المال المكتتب', cls: '1 - Capital & Long-Term Liabilities', section: 'Equity & Long-Term Liabilities', normal: 'C' },
      { code: '121', name: 'Result Brought Forward From Earlier Years / نتائج مدورة', cls: '1 - Capital & Long-Term Liabilities', section: 'Equity & Long-Term Liabilities', normal: 'C' },
      { code: '165', name: 'Shareholder & Partner Current Accounts / جاري الشركاء والمساهمين', cls: '1 - Capital & Long-Term Liabilities', section: 'Equity & Long-Term Liabilities', normal: 'C' },
      { code: '181', name: 'Current Accounts with Group Companies / حسابات جارية مع شركات المجموعة', cls: '1 - Capital & Long-Term Liabilities', section: 'Equity & Long-Term Liabilities', normal: 'C' },
      { code: '215', name: 'Properties, Buildings, Fit-Out & Equipment / العقارات والأبنية والتجهيزات', cls: '2 - Fixed Assets', section: 'Fixed & Non-Current Assets', normal: 'D' },
      { code: '218', name: 'Operational Vehicles & Service Fleet / الآليات وأسطول الخدمة', cls: '2 - Fixed Assets', section: 'Fixed & Non-Current Assets', normal: 'D' },
      { code: '281', name: 'Accumulated Depreciation / الاستهلاكات المتراكمة', cls: '2 - Fixed Assets', section: 'Fixed & Non-Current Assets', normal: 'C' },
      { code: '311', name: inv311Map[ind] || 'Operating Merchandise & Supplies Stock / مخزون البضائع', cls: '3 - Inventory', section: 'Current Assets', normal: 'D' },
      { code: '401', name: 'Suppliers, Contractors & Carriers Payable / ذمم الموردين وشركات التأمين', cls: '4 - Third Party Accounts', section: 'Current Liabilities', normal: 'C' },
      { code: '411', name: 'Customers, Tenants & Policyholders Receivable / ذمم الزبائن والمستأجرين', cls: '4 - Third Party Accounts', section: 'Current Assets', normal: 'D' },
      { code: '421', name: 'Personnel · Salaries & Advances / ذمم الموظفين والسلف', cls: '4 - Third Party Accounts', section: 'Current Liabilities', normal: 'C' },
      { code: '428', name: 'Loans & Advances Given and Received / قروض وسلف', cls: '4 - Third Party Accounts', section: 'Current Assets', normal: 'D' },
      { code: '442', name: 'State · VAT Collectible & Deductible / الضريبة على القيمة المضافة', cls: '4 - Third Party Accounts', section: 'Current Liabilities', normal: 'C' },
      { code: '467', name: 'Sister Entities, Escrow & Clearing Accounts / ذمم الشركات الشقيقة وحسابات التسوية', cls: '4 - Third Party Accounts', section: 'Current Assets', normal: 'D' },
      { code: '512', name: 'Banks & Financial Institutions (Fresh USD) / البنوك والمؤسسات المالية', cls: '5 - Financial Accounts', section: 'Cash & Treasury', normal: 'D' },
      { code: '531', name: 'Cash on Hand & Safe / الصندوق النقدي', cls: '5 - Financial Accounts', section: 'Cash & Treasury', normal: 'D' },
      { code: '601', name: cogs601Map[ind] || 'Direct Operating Cost of Sales / كلفة المبيعات المباشرة', cls: '6 - Expenses', section: 'Cost of Goods Sold', normal: 'D' },
      { code: '615', name: 'Facility, Asset & Equipment Maintenance / الصيانة والإصلاحات', cls: '6 - Expenses', section: 'Operating Expenses', normal: 'D' },
      { code: '622', name: 'Contracted Services & General Operations / الخدمات الخارجية والمصاريف العامة', cls: '6 - Expenses', section: 'Operating Expenses', normal: 'D' },
      { code: '641', name: 'Staff Salaries, Wages & Benefits / الرواتب والأجور', cls: '6 - Expenses', section: 'Payroll & Personnel', normal: 'D' },
      { code: '666', name: 'Foreign Exchange Losses / خسائر فروقات الصرف', cls: '6 - Expenses', section: 'Operating Expenses', normal: 'D' },
      { code: '701', name: rev701Map[ind] || 'Primary Operating Revenue / الإيرادات التشغيلية', cls: '7 - Revenue', section: 'Operating Revenue', normal: 'C' },
      { code: '706', name: 'Ancillary Services, Fees & Recoveries / إيرادات الخدمات والرسوم المساندة', cls: '7 - Revenue', section: 'Operating Revenue', normal: 'C' },
      { code: '766', name: 'Foreign Exchange Gains / أرباح فروقات الصرف', cls: '7 - Revenue', section: 'Operating Revenue', normal: 'C' },
      { code: '709', name: 'Discounts Allowed & Settlement Concessions / الحسومات الممنوحة للزبائن', cls: '7 - Revenue', section: 'Operating Revenue', normal: 'D' },
      { code: '7733', name: 'Discounts Received on Supplier Settlements / الحسومات المكتسبة من الموردين', cls: '7 - Revenue', section: 'Operating Revenue', normal: 'C' }
    ];
  }

  function hydrateNonMfgRdlStreams(ind, co, allowedCos, STATE, rawReceipts, rawSettlements, offScope = false, allRecs = null) {
    const E = (typeof window !== 'undefined' && window.MFG_ENTERPRISE) || {};
    const offPred = (r, tk) => !offScope || !STATE || typeof STATE.isOfficialRecord !== 'function' || STATE.isOfficialRecord(r, tk);
    const salesAll = [];
    const receiptLedgerAll = [];
    const rmAll = [];
    const apRmLegsAll = [];
    const settlementLedgerAll = [];
    const fuelAll = [];
    const extraReceipts = [];

    const pushSale = s => {
      const tot = r2(s.total_usd);
      const vat = r2(s.vat_usd || 0);
      const qty = Number(s.qty || 1) || 1;
      const isCredit = s.is_credit !== undefined ? Boolean(s.is_credit) : true;
      const paid = s.paid_usd !== undefined ? r2(s.paid_usd) : (isCredit ? 0 : tot);
      salesAll.push({
        id: String(s.id || s.ticket_no || ('DOM-' + (salesAll.length + 1))),
        date: String(s.date || '2026-09-30').slice(0, 10),
        rep_date: String(s.rep_date || s.date || '2026-09-30').slice(0, 10),
        co: s.co || co,
        ticket_no: String(s.ticket_no || s.id || ''),
        invoice_no: String(s.invoice_no || s.vat_inv || s.ticket_no || s.id || ''),
        vat_inv: String(s.vat_inv || ''),
        customer: s.customer || 'Client Account',
        site: s.site || s.co || co,
        product: s.product || 'Operating Service',
        truck: s.truck || '',
        driver: s.driver || '',
        qty,
        unit_price: s.unit_price !== undefined ? r2(s.unit_price) : r2(tot / Math.max(1, qty)),
        vat_usd: vat,
        total_usd: tot,
        paid_usd: paid,
        balance_usd: isCredit ? r2(tot - paid) : 0,
        pay_method: s.pay_method || (isCredit ? 'Credit' : 'Cash'),
        is_cash: !isCredit,
        is_credit: isCredit,
        is_barter: false,
        is_return: tot < 0
      });
    };

    const pushRcpt = rc => {
      const amt = r2(rc.paid_usd || rc.amount || 0);
      if (Math.abs(amt) < 0.005) return;
      const cashUsd = rc.cash_usd !== undefined ? r2(rc.cash_usd) : amt;
      const discUsd = rc.discount_usd !== undefined ? r2(rc.discount_usd) : 0;
      const id = String(rc.id || ('RCPT-' + (receiptLedgerAll.length + 1)));
      const d = String(rc.date || '2026-09-30').slice(0, 10);
      receiptLedgerAll.push({
        id,
        date: d,
        rep_date: d,
        co: rc.co || co,
        ticket_no: rc.ref || id,
        invoice_no: rc.ref || id,
        vat_inv: '',
        customer: rc.customer || 'Client Account',
        site: rc.site || 'Account Settlement',
        product: rc.product || 'Official Receipt',
        truck: '',
        driver: '',
        qty: 0,
        unit_price: 0,
        vat_usd: 0,
        total_usd: 0,
        paid_usd: amt,
        cash_usd: cashUsd,
        discount_usd: discUsd,
        balance_usd: -amt,
        pay_method: rc.pay_method || 'Bank / Fresh USD',
        is_cash: false,
        is_credit: false,
        is_barter: false,
        is_return: false,
        is_receipt_row: true
      });
      extraReceipts.push({
        id,
        date: d,
        rep_date: d,
        company: rc.co || co,
        name: rc.ref || id,
        customer: rc.customer || 'Client Account',
        notes: rc.site || 'Account Settlement',
        method: rc.pay_method || 'Bank / Fresh USD',
        usd_amount: amt,
        amount: amt
      });
    };

    const pushRm = rm => {
      const tot = r2(rm.total_usd || 0);
      const paid = r2(rm.paid_usd !== undefined ? rm.paid_usd : 0);
      if (Math.abs(tot) < 0.005 && Math.abs(paid) < 0.005) return;
      const row = {
        id: String(rm.id || ('PUR-' + (rmAll.length + 1))),
        date: String(rm.date || '2026-09-30').slice(0, 10),
        rep_date: String(rm.date || '2026-09-30').slice(0, 10),
        co: rm.co || co,
        voucher: String(rm.voucher || rm.id || ''),
        name: String(rm.voucher || rm.id || ''),
        leg: rm.leg || 'material',
        material: rm.material || 'Direct Supply',
        supplier: rm.supplier || 'Vendor',
        driver: rm.driver || '',
        plate: rm.plate || '',
        qty: Number(rm.qty || 1),
        unit: rm.unit || 'lot',
        unit_price: r2(tot / Math.max(1, Number(rm.qty || 1))),
        total_usd: tot,
        paid_usd: paid,
        srcDomainTbl: rm.srcDomainTbl || '',
        srcDomainId: rm.srcDomainId != null ? String(rm.srcDomainId) : '',
        srcMultiUplift: Boolean(rm.srcMultiUplift),
        srcFromLanded: Boolean(rm.srcFromLanded),
        srcKey: rm.srcKey || '',
        srcId: rm.srcId != null ? String(rm.srcId) : ''
      };
      rmAll.push(row);
      apRmLegsAll.push(row);
    };

    const effIndStateCo = (STATE && STATE.company === 'democompany')
      ? (ind === 'Manufacturing' ? 'manufacturing-group' : `industry:${ind}`)
      : (STATE && STATE.company);

    if (ind === 'Hospitality & Resorts' && typeof E.computeHospitalityOperations === 'function') {
      const hsp = E.computeHospitalityOperations({ ignoreSearch: true, ignorePeriod: true, company: effIndStateCo });
      (hsp.venueRows || []).filter(r => coMatch(r.company, co, allowedCos) && offPred(r, 'hsp_revenue')).forEach(r => {
        const isCr = /credit|account|receivable/i.test(String(r.method || ''));
        pushSale({
          id: r.id, date: r.date, co: r.company, ticket_no: r.id,
          vat_inv: Number(r.vat_usd || 0) > 0 ? String(r.id) : '',
          customer: `${r.company} · ${r.outlet || 'Main Venue'}`,
          site: r.outlet || r.company,
          product: r.category || 'Venue Close',
          driver: r.method || 'POS Close',
          qty: Math.max(1, Number(r.covers || r.rooms || 1)),
          vat_usd: r.vat_usd, total_usd: r.ttc_usd,
          is_credit: isCr, paid_usd: isCr ? 0 : r.ttc_usd,
          pay_method: r.method || 'Cash & Card'
        });
      });
      (hsp.membershipRows || []).filter(r => coMatch(r.company, co, allowedCos) && offPred(r, 'hsp_memberships')).forEach(r => {
        const cont = Number(r.contract_usd || 0);
        const vat = r2(cont - cont / 1.11);
        pushSale({
          id: r.id, date: r.start_date || '2026-06-01', co: r.company, ticket_no: r.id,
          vat_inv: String(r.id),
          customer: r.member || 'Seasonal Member',
          site: `${r.company} · ${r.unit || 'Cabana'}`,
          product: `Seasonal Membership (${r.season || '2026'})`,
          truck: r.unit || 'Cabana', driver: r.season || '2026',
          qty: 1, vat_usd: vat, total_usd: cont, is_credit: true, paid_usd: 0, pay_method: 'Membership Contract'
        });
        if (Number(r.paid_usd || 0) > 0) {
          pushRcpt({
            id: `RC-${r.id}`, ref: `RC-${r.id}`, date: r.due_date || r.start_date || '2026-07-15',
            co: r.company, customer: r.member || 'Seasonal Member',
            site: `${r.unit || 'Cabana'} (${r.season || '2026'})`,
            pay_method: 'Fresh USD / Card', paid_usd: r.paid_usd
          });
        }
      });
      (hsp.stockRows || []).filter(r => coMatch(r.company, co, allowedCos) && offPred(r, 'hsp_stock')).forEach(r => {
        pushRm({
          id: r.id, voucher: r.id, date: r.date, co: r.company,
          supplier: `${r.store || 'Commissary'} Suppliers (${r.company})`,
          material: r.item_group || 'F&B Stock', qty: 1, unit: 'lot',
          total_usd: r.purchases_in_usd, paid_usd: r2(Number(r.purchases_in_usd || 0) * 0.82),
          srcDomainTbl: 'hsp_stock', srcDomainId: String(r.id || '')
        });
      });
      (hsp.energyRows || []).filter(r => coMatch(r.company, co, allowedCos) && offPred(r, 'hsp_energy')).forEach(r => {
        const lit = Number(r.diesel_used_l || 0);
        if (lit > 0) {
          // Two values per row. price_per_l / total_usd = the purchase cost of the diesel drawn (moving average of the
          // resort's own priced diesel purchases, set by costDieselStock; none = no value). ops_rate / ops_usd = the
          // resort's latest priced diesel purchase on that day (none on file = no value).
          const genFe = window.MFG_FUEL_ECON;
          const genRate = (genFe && genFe.bookPriceOn) ? genFe.bookPriceOn(r.company, r.date) : null;
          fuelAll.push({
            id: r.id, date: r.date, rep_date: r.date, co: r.company, voucher: r.id, name: r.id,
            equip: r.asset || 'Prime Generator', equip_type: 'Generator', driver: r.company,
            station: `${r.company} Generator Tank`, supplier: 'Generator Diesel Supply',
            odometer: Number(r.run_hours || 0), meter_unit: 'h', liters: lit, price_per_l: null,
            total_usd: 0, paid_usd: 0, diesel_draw_l: lit,
            ops_rate: genRate, ops_usd: genRate ? r2(lit * genRate) : 0
          });
        }
      });
    } else if (ind === 'Automotive & Heavy Trading' && typeof E.computeTradingOperations === 'function') {
      const trd = E.computeTradingOperations({ ignoreSearch: true, ignorePeriod: true, company: effIndStateCo });
      (trd.salesRows || []).filter(r => !r.is_gap && coMatch(r.company, co, allowedCos) && offPred(r, 'trd_sales')).forEach(r => {
        const vInv = `${r.book || 'INV'}-${r.seq || r.id}`;
        pushSale({
          id: r.id, date: r.date, co: r.company, ticket_no: r.id, invoice_no: vInv,
          vat_inv: Number(r.vat_usd || 0) > 0 ? vInv : '',
          customer: r.customer, site: r.category || 'Showroom', product: r.item,
          truck: r.chassis || r.book || '', driver: r.company,
          qty: Math.max(1, Number(r.qty || 1)), vat_usd: r.vat_usd, total_usd: r.ttc_usd,
          is_credit: true, paid_usd: (r.source === 'app' && String(r.payment_term || '') === 'Cash') ? r.ttc_usd : 0, pay_method: 'Commercial Invoice'
        });
      });
      const recsPool = (allRecs && Array.isArray(allRecs.receipts)) ? allRecs.receipts : rawReceipts;
      const hasSeededTrdReceipts = (recsPool || []).some(rc => rc && coMatch(rc.company || co, co, allowedCos));
      if (!hasSeededTrdReceipts) {
        (trd.receivableRows || []).filter(r => coMatch(r.company, co, allowedCos) && offPred(r, 'trd_receivables') && Number(r.settled_usd || 0) > 0).forEach(r => {
          pushRcpt({
            id: `RC-${r.id}`, ref: `RC-${r.id}`, date: (r.promise_date && r.promise_date <= '2026-11-06') ? r.promise_date : '2026-08-25',
            co: r.company, customer: r.customer, site: `${r.company} Commercial AR`,
            pay_method: 'Bank Transfer / Fresh USD', paid_usd: r.settled_usd
          });
        });
      }
      const coveredTrdImp = new Set();
      const emitTrdImpFob = (r) => {
        const statusStr = String((r && r.status) || '').trim();
        const isBo = /^open\s*backorder$/i.test(statusStr)
          || (Number((r && r.received_qty) || 0) === 0 && Number((r && r.backorder_qty) || 0) > 0 && /backorder/i.test(statusStr));
        if (!r || /cancelled/i.test(statusStr) || isBo) return;
        const fob = r2(r.fob_usd || 0);
        if (fob <= 0) return;
        pushRm({
          id: r.id, voucher: r.id, date: r.date, co: r.company, leg: 'material',
          supplier: r.supplier, material: `OEM Contract FOB · ${r.origin || 'Import'} · ${r.container_bl || r.id}`,
          qty: Math.max(1, Number(r.ordered_qty || 1)), unit: 'units',
          total_usd: fob, paid_usd: 0,
          srcDomainTbl: 'trd_purchases', srcDomainId: String(r.id || '')
        });
      };
      (trd.importRows || []).filter(r => coMatch(r.company, co, allowedCos) && offPred(r, 'trd_imports')).forEach(emitTrdImpFob);
      if (Array.isArray(trd.frtUpliftDocs) && trd.frtUpliftDocs.length) {
        trd.frtUpliftDocs.filter(d => coMatch(d.company, co, allowedCos) && offPred(d, 'trd_landed')).forEach((d, dIdx) => {
          if (d.import_file) coveredTrdImp.add(String(d.import_file).trim().toUpperCase());
          const pushHaul = (payee, lbl, amt) => {
            const v = r2(amt);
            if (Math.abs(v) < 0.005) return;
            pushRm({
              id: `${d.import_file || 'LC'}-h${dIdx}-${payee.slice(0, 6)}`, voucher: d.import_file || 'LC',
              date: d.date || '2026-10-15', co: d.company, leg: 'haulage',
              supplier: payee, material: `${lbl} · ${d.import_file || 'Import File'}`,
              qty: 1, unit: 'file', total_usd: v, paid_usd: 0,
              srcDomainTbl: 'trd_purchases', srcDomainId: String(d.import_file || ''), srcMultiUplift: !d.freight_vendor, srcFromLanded: Boolean(d.from_landed_table)
            });
          };
          if (d.freight_vendor) {
            pushHaul(d.freight_vendor, 'Freight, Customs & Clearing', d.total_uplift_usd);
          } else {
            pushHaul('Ocean & Inland Freight', 'Ocean & Inland Freight', d.freight_usd);
            pushHaul('Customs Duty & Excise', 'Customs Duty & Excise', d.customs_usd);
            pushHaul('Port Handling & Clearing', 'Port Handling & Clearing', d.clearance_usd);
            pushHaul('Marine Cargo Insurance', 'Marine Cargo Insurance', d.insurance_usd);
          }
        });
      }
      (trd.importRows || []).filter(r =>
        coMatch(r.company, co, allowedCos)
        && offPred(r, 'trd_imports')
        && !/cancelled/i.test(String(r.status || ''))
        && r.incoterm !== 'DDP'
        && !coveredTrdImp.has(String(r.id || '').trim().toUpperCase())
      ).forEach(r => {
        const addUsd = r2(r.landed_add_usd || 0);
        if (addUsd <= 0) return;
        pushRm({
          id: `${r.id}-haul`, voucher: r.id, date: r.date, co: r.company, leg: 'haulage',
          supplier: r.freight_vendor || 'Customs & Freight Clearing', material: `Freight, Customs & Clearing · ${r.container_bl || r.id}`,
          qty: 1, unit: 'file', total_usd: addUsd, paid_usd: 0,
          srcDomainTbl: 'trd_purchases', srcDomainId: String(r.id || '')
        });
      });
    } else if (ind === 'Real Estate & Property' && typeof E.computeRealEstateOperations === 'function') {
      const re = E.computeRealEstateOperations({ ignoreSearch: true, ignorePeriod: true, company: effIndStateCo });
      const leaseByCoTenant = new Map();
      (re.leases || []).filter(l => l && offPred(l, 're_leases')).forEach(l => {
        const lk = `${String(l.company || '').trim().toLowerCase()}|${String(l.tenant || '').trim().toLowerCase()}`;
        if (!leaseByCoTenant.has(lk)) leaseByCoTenant.set(lk, l);
      });
      (re.invoices || []).filter(r => coMatch(r.company, co, allowedCos) && offPred(r, 're_invoicing')).forEach(r => {
        const hasVat = Number(r.vat_usd || 0) > 0;
        const taxSeq = (r.tax_seq && !/N\/A/i.test(r.tax_seq)) ? String(r.tax_seq).trim() : '';
        const lk = `${String(r.company || '').trim().toLowerCase()}|${String(r.tenant || '').trim().toLowerCase()}`;
        const leaseMatch = leaseByCoTenant.get(lk) || null;
        const unitLbl = String(r.unit || (leaseMatch && leaseMatch.unit) || '').trim();
        const vatRate = r.vat_rate != null ? Number(r.vat_rate) : (hasVat ? 11 : 0);
        pushSale({
          id: r.id, date: r.date, co: r.company, ticket_no: r.id, invoice_no: r.id,
          vat_inv: hasVat ? (taxSeq ? `${r.id} (${taxSeq})` : r.id) : '',
          seq_no: taxSeq,
          customer: r.tenant, site: r.property || r.company,
          product: unitLbl ? `Lease Rent · ${unitLbl}` : `Lease Rent · ${r.period || 'Period'}`,
          unit_label: unitLbl || '-',
          period_label: r.period || '',
          frequency: (leaseMatch && leaseMatch.frequency) || '',
          vat_rate: vatRate,
          net_usd: Number(r.net_usd || 0),
          audit_note: r.audit_note || '',
          truck: taxSeq || '-', driver: r.company,
          qty: 1, vat_usd: r.vat_usd, total_usd: r.amount_ttc_usd,
          is_credit: true, paid_usd: r.collected_usd || 0, pay_method: 'Lease Invoice'
        });
      });
      (re.sales || []).filter(r => coMatch(r.company, co, allowedCos) && offPred(r, 're_sales')).forEach(r => {
        pushSale({
          id: r.id, date: r.date, co: r.company, ticket_no: r.id, invoice_no: r.id,
          vat_inv: '', customer: r.buyer, site: `${r.property} · ${r.unit || ''}`,
          product: `Property Sale Contract · ${r.unit || r.property}`,
          truck: r.unit || '', driver: r.deed_status || 'Notary',
          qty: 1, vat_usd: 0, total_usd: r.contract_usd,
          is_credit: true, paid_usd: 0, pay_method: 'Buyer Instalments'
        });
        if (Number(r.paid_usd || 0) > 0) {
          pushRcpt({
            id: `RC-${r.id}`, ref: `RC-${r.id}`, date: r.date, co: r.company,
            customer: r.buyer, site: `${r.property} (${r.unit || 'Deed'})`,
            pay_method: 'Escrow / Banker Cheque', paid_usd: r.paid_usd
          });
        }
      });
      (re.receipts || []).filter(r => coMatch(r.company, co, allowedCos) && offPred(r, 're_receipts') && !/^Security Deposit$/i.test(String(r.type || '').trim())).forEach(r => {
        const cashUsd = r2(Math.max(0, Number(r.gross_usd || 0) - Number(r.deposit_gl4196_usd || 0)));
        const rawDisc = r2(Math.max(0, Number(r.discount_usd || 0)));
        const discUsd = r.allocated_inv_usd != null ? r2(Math.min(rawDisc, Math.max(0, Number(r.allocated_inv_usd || 0)))) : rawDisc;
        const effPaid = r2(cashUsd + discUsd);
        if (!(effPaid > 0.005)) return;
        pushRcpt({
          id: r.id, ref: r.id, date: r.date, co: r.company,
          customer: r.tenant, site: r.property, pay_method: r.method || 'Bank Transfer',
          paid_usd: effPaid, cash_usd: cashUsd, discount_usd: discUsd
        });
      });
      (re.workorders || []).filter(r => coMatch(r.company, co, allowedCos) && offPred(r, 're_workorders')).forEach(r => {
        pushRm({
          id: r.id, voucher: r.id, date: r.date, co: r.company,
          supplier: r.contractor, material: `${r.property} · ${r.unit} (${r.category})`,
          qty: 1, unit: 'job', total_usd: r.actual_usd,
          paid_usd: r.status === 'Completed' ? r.actual_usd : r2(Number(r.actual_usd || 0) * 0.5),
          srcDomainTbl: 're_workorders', srcDomainId: String(r.id || '')
        });
      });
    } else if (ind === 'Insurance & Brokerage' && typeof E.computeInsuranceOperations === 'function') {
      const ins = E.computeInsuranceOperations({ ignorePeriod: true });
      (ins.policies || []).filter(r => offPred(r, 'ins_policies')).forEach(r => {
        const billTot = r2(Number(r.gross_prem_usd || 0) + Number(r.policy_fee_usd || 0) - Number(r.discount_usd || 0));
        pushSale({
          id: r.id, date: r.date, co: r.company || 'Insurance Company', ticket_no: r.id, invoice_no: r.id,
          vat_inv: '', customer: r.client, site: r.carrier,
          product: `${r.line} · ${r.product || r.type || 'Policy'}`,
          truck: r.carrier, driver: r.producer || 'Brokerage Desk',
          qty: 1, vat_usd: 0, total_usd: billTot,
          is_credit: true, paid_usd: 0, pay_method: 'Policy Billing'
        });
      });
      (ins.billing || []).filter(r => offPred(r, 'ins_billing')).forEach(r => {
        const col = Number(r.collected_usd != null ? r.collected_usd : (r.paid_usd != null ? r.paid_usd : (r.status === 'Paid' ? r.amount_usd : 0)));
        if (col > 0) {
          pushRcpt({
            id: r.id, ref: r.id, date: r.due_date || r.date || '2026-09-20',
            co: r.company || 'Insurance Company', customer: r.client,
            site: `${r.policy_no || ''} · ${r.carrier || 'Carrier'}`,
            pay_method: r.method || 'Fresh USD / Cheque', paid_usd: col
          });
        }
      });
      (ins.remittances || []).filter(r => offPred(r, 'ins_remittances')).forEach(r => {
        pushRm({
          id: r.id, voucher: r.id, date: r.date || '2026-09-28',
          co: r.company || 'Insurance Company', supplier: r.carrier,
          material: `Carrier Bordereau (${r.period || r.id})`,
          qty: Math.max(1, Number(r.policies_count || r.policies_settled || 1)), unit: 'pol',
          total_usd: r.net_payable_4017_usd || r.payable_usd || 0,
          paid_usd: r.remitted_usd || r.paid_usd || 0,
          srcDomainTbl: 'ins_remittances', srcDomainId: String(r.id || '')
        });
      });
    } else if (ind === 'Holding & Treasury' && typeof E.computeIntercompanyInteractions === 'function') {
      const icRes = E.computeIntercompanyInteractions({ ignoreSearch: true });
      (icRes.rows || []).filter(r => offPred(r, 'hld_interactions')).forEach((r, idx) => {
        const amt = Number(r.usd || r.amount_usd || 0);
        if (amt <= 0) return;
        const fCo = r.fromCo || r.initiatorCo || 'Bdeir Holding';
        const tCo = r.toCo || r.mirrorCo || 'Sister Entity';
        if (fCo === 'Bdeir Holding' || idx < 45) {
          pushSale({
            id: r.id || `IC-${idx + 1}`, date: r.date || '2026-09-15', co: 'Bdeir Holding',
            ticket_no: r.id || `IC-${idx + 1}`, invoice_no: r.id || `IC-${idx + 1}`, vat_inv: '',
            customer: tCo === 'Bdeir Holding' ? fCo : tCo,
            site: `${fCo} to ${tCo}`,
            product: r.notes || 'Intercompany Treasury Transfer',
            truck: r.method || 'Bank Wire', driver: fCo,
            qty: 1, vat_usd: 0, total_usd: amt,
            is_credit: true, paid_usd: 0, pay_method: r.method || 'Bank Transfer'
          });
          if (r.matched || r.reconciled) {
            pushRcpt({
              id: `RC-${r.id || idx}`, ref: `RC-${r.id || idx}`, date: r.date || '2026-09-15',
              co: 'Bdeir Holding', customer: tCo === 'Bdeir Holding' ? fCo : tCo,
              site: 'Mirrored Sister Clearing', pay_method: r.method || 'Sister Mirror', paid_usd: amt
            });
          }
        } else if (tCo === 'Bdeir Holding') {
          pushRcpt({
            id: `RC-${r.id || idx}`, ref: `RC-${r.id || idx}`, date: r.date || '2026-09-15',
            co: 'Bdeir Holding', customer: fCo, site: 'Inbound Sister Transfer',
            pay_method: r.method || 'Bank Transfer', paid_usd: amt
          });
        }
      });
    }

    (rawReceipts || []).filter(rc => offPred(rc, 'receipts')).forEach(rc => {
      if (!rc || rc.voided) return;
      const rcMth = String(rc.method || 'Cash USD').trim();
      if (/^(?:remove|free|jv adjusted|adjusted|cash return|cash discount|iva|rentconfig|rent|vatrent)$/i.test(rcMth)) return;
      const rcOff = (offScope && STATE && typeof STATE.officialReceiptAmounts === 'function') ? STATE.officialReceiptAmounts(rc, true) : null;
      const cashUsd = r2(rcOff ? Number(rcOff.amount || 0) : (rc.amount != null ? Number(rc.amount || 0) : Number(rc.usd_amount || 0)));
      const discUsd = r2(rcOff ? Number(rcOff.discount || 0) : (rc.discount || 0));
      pushRcpt({
        id: rc.id, ref: rc.name || rc.id, date: rc.date, co: rc.company || co,
        customer: rc.customer || 'Client Account', site: rc.notes || 'Receipt',
        pay_method: rcMth, paid_usd: r2(cashUsd + discUsd), cash_usd: cashUsd, discount_usd: discUsd
      });
    });
    (rawSettlements || []).filter(s => offPred(s, 'settlements')).forEach(s => {
      if (!s || s.voided) return;
      const mth = String(s.method || 'Payment').trim();
      if (/^(?:remove|free|jv adjusted|adjusted|cash return|cash discount|commission|rent|rentconfig|vatrent|vat|vatconfig|vat dis|cash vat dis)$/i.test(mth)) return;
      const spOff = (offScope && STATE && typeof STATE.officialSettlementAmounts === 'function') ? STATE.officialSettlementAmounts(s, true) : null;
      const cashUsd = r2(spOff ? Number(spOff.amount || 0) : (s.amount != null ? Number(s.amount || 0) : Number(s.usd_amount || 0)));
      const discUsd = r2(spOff ? Number(spOff.discount || 0) : (s.discount != null ? Number(s.discount || 0) : Number(s.diff || 0)));
      const amt = r2(cashUsd + discUsd);
      if (Math.abs(amt) > 0.005) {
        settlementLedgerAll.push({
          id: s.id, date: s.date, rep_date: s.rep_date || s.date, co: s.company || co,
          voucher: s.name || s.id, name: s.name || '', leg: 'settlement',
          payable_leg: String(s.payable_leg || '').trim().toLowerCase(),
          pay_method: s.method || 'Bank', material: s.notes || 'Supplier Settlement',
          supplier: s.supplier || 'Vendor', driver: '', plate: '', qty: 0, unit: 'USD',
          unit_price: 0, total_usd: 0, paid_usd: amt, cash_usd: cashUsd, discount_usd: discUsd, is_settlement_row: true
        });
      }
    });

    return {
      salesAll,
      receiptLedgerAll,
      arLedgerAll: [...salesAll, ...receiptLedgerAll],
      rmAll,
      apRmLegsAll,
      settlementLedgerAll,
      apRmLedgerAll: [...apRmLegsAll, ...settlementLedgerAll],
      fuelAll,
      extraReceipts
    };
  }

  function periodBucket(dateStr, periodMode) {
    const s = String(dateStr || '').slice(0, 10);
    if (!s || s.length < 7) return 'Unknown';
    const y = s.slice(0, 4);
    const m = parseInt(s.slice(5, 7), 10) || 1;
    if (periodMode === 'Year') return y;
    if (periodMode === 'Quarter') return `${y}-Q${Math.ceil(m / 3)}`;
    return s.slice(0, 7);
  }

  function _rdlStmtLock() {
    return (typeof window !== 'undefined' && window.MFG_STMT_LOCK) ? window.MFG_STMT_LOCK : null;
  }

  function _rdlResolveRollup(ind, partyType, rawName, company, recordDate, rowCompany) {
    const raw = String(rawName == null ? '' : rawName).trim();
    if (!raw) return '';
    const L = _rdlStmtLock();
    if (L && typeof L.resolveRollupParty === 'function') {
      const r = L.resolveRollupParty({
        industry: ind || 'Manufacturing',
        company: company || '',
        rowCompany: rowCompany || '',
        partyType: partyType || 'customer',
        rawName: raw,
        recordDate: recordDate || ''
      });
      return (r && r.party) ? r.party : raw;
    }
    const E = (typeof window !== 'undefined' && window.MFG_ENTERPRISE) ? window.MFG_ENTERPRISE : null;
    if (E && typeof E.canonicalizePartyByHygiene === 'function') {
      return E.canonicalizePartyByHygiene(partyType || 'customer', raw, company || '', ind || 'Manufacturing') || raw;
    }
    return raw;
  }

  function _rdlResolveFilterName(ctx, partyType, selectedName, pool) {
    const sel = String(selectedName == null ? '' : selectedName).trim();
    if (!sel || sel === 'ALL') return sel;
    if (Array.isArray(pool) && pool.includes(sel)) return sel;
    const selLow = sel.toLowerCase();
    const ciDirect = Array.isArray(pool) ? pool.find(p => String(p).toLowerCase() === selLow) : null;
    if (ciDirect) return ciDirect;
    const mapped = _rdlResolveRollup(ctx && ctx.ind, partyType, sel, ctx && ctx.co, '');
    if (mapped && Array.isArray(pool)) {
      if (pool.includes(mapped)) return mapped;
      const mapLow = String(mapped).toLowerCase();
      const ciMapped = pool.find(p => String(p).toLowerCase() === mapLow);
      if (ciMapped) return ciMapped;
    }
    return mapped || sel;
  }

  function _rdlRollupRecordParty(r, ind, co, basis, partyType, field) {
    if (!r || !r[field]) return;
    const rawVal = r[field];
    const rawKey = `${field}_raw`;
    if (r[rawKey] === undefined) r[rawKey] = rawVal;
    const eff = _rdlResolveRollup(ind, partyType, rawVal, co, rowDate(r, basis), r.co || r.company || co);
    if (eff) r[field] = eff;
  }

  function _rdlResolveSubAccountFilter(ctx, p) {
    const subPool = p.account === '411' ? ctx.customers : (p.account === '401' ? ctx.suppliers : (p.account === '421' ? ctx.staff : [...ctx.customers, ...ctx.suppliers, ...ctx.staff]));
    let effSub = p.subAccount;
    if (effSub && effSub !== 'ALL' && !subPool.includes(effSub)) {
      const tryKinds = p.account === '401' ? ['supplier'] : (p.account === '421' ? ['staff'] : (p.account === '411' ? ['customer'] : ['customer', 'supplier', 'staff']));
      for (const tkKind of tryKinds) {
        const candSub = _rdlResolveFilterName(ctx, tkKind, effSub, subPool);
        if (candSub !== effSub) { effSub = candSub; break; }
      }
    }
    return effSub;
  }

  function _rdlApplyThreeLegRollup(bySup, legRes, ctx, asof, supFilter, includePaid, lastDateByNorm) {
    if (!legRes || !legRes.byNorm) return;
    if (legRes.withPartyResolver) {
      bySup.clear();
      legRes.byNorm.forEach((lr, sk) => {
        const s = String((lr && lr.supplier) || sk || '').trim();
        if (!s) return;
        if (supFilter && supFilter !== 'ALL' && s.toLowerCase() !== String(supFilter).toLowerCase()) return;
        const rmUsd = Number(lr.quarry_cr || 0);
        const haulUsd = Number(lr.trans_cr || 0);
        const expUsd = Number(lr.exp_cr_usd || 0) - Number(lr.exp_ret_other_usd || 0) + Number(lr.exp_vat_cr_usd || 0);
        const billed = rmUsd + haulUsd + expUsd;
        const paid = includePaid ? (Number(lr.quarry_pd || 0) + Number(lr.trans_pd || 0) + Number(lr.exp_pd_usd || 0) + Number(lr.exp_vat_pd_usd || 0)) : 0;
        const curLast = (lastDateByNorm && lastDateByNorm.get(sk)) || asof || '2026-11-04';
        const ex = bySup.get(s);
        if (ex) {
          ex.rmUsd += rmUsd;
          ex.haulUsd += haulUsd;
          ex.expUsd += expUsd;
          ex.billed += billed;
          ex.paid += paid;
          if (curLast > ex.lastDate) ex.lastDate = curLast;
        } else {
          bySup.set(s, { supplier: s, rmUsd, haulUsd, expUsd, billed, paid, lastDate: curLast });
        }
      });
      return;
    }
    const preBySup = new Map(bySup);
    const rowsByRawSup = new Map();
    const addRawMap = r => {
      const rRaw = r && (r.supplier_raw || r.supplier);
      if (!rRaw) return;
      const d = rowDate(r, ctx.basis);
      if (!d || d > asof) return;
      let arr = rowsByRawSup.get(rRaw);
      if (!arr) { arr = []; rowsByRawSup.set(rRaw, arr); }
      arr.push(r.supplier);
    };
    (ctx.apRmLedgerAll || ctx.rmAll).forEach(addRawMap);
    ctx.expAll.forEach(r => { if (r && r.is_ap_credit) addRawMap(r); });
    bySup.clear();
    const usedPreKeys = new Set();
    legRes.byNorm.forEach((lr, sk) => {
      const rawS = lr.supplier || sk;
      const mappedArr = rowsByRawSup.get(rawS) || [];
      const uniqMapped = Array.from(new Set(mappedArr.filter(Boolean)));
      if (uniqMapped.length > 1) {
        uniqMapped.forEach(ms => {
          if (supFilter && supFilter !== 'ALL' && String(ms).toLowerCase() !== String(supFilter).toLowerCase()) return;
          if (!usedPreKeys.has(ms) && preBySup.has(ms)) {
            usedPreKeys.add(ms);
            bySup.set(ms, Object.assign({}, preBySup.get(ms)));
          }
        });
        return;
      }
      const s = (uniqMapped.length === 1) ? uniqMapped[0] : _rdlResolveRollup('Manufacturing', 'supplier', rawS, ctx.co, '');
      if (supFilter && supFilter !== 'ALL' && String(s).toLowerCase() !== String(supFilter).toLowerCase()) return;
      const rmUsd = Number(lr.quarry_cr || 0);
      const haulUsd = Number(lr.trans_cr || 0);
      const expUsd = Number(lr.exp_cr_usd || 0) - Number(lr.exp_ret_other_usd || 0) + Number(lr.exp_vat_cr_usd || 0);
      const billed = rmUsd + haulUsd + expUsd;
      const paid = includePaid ? (Number(lr.quarry_pd || 0) + Number(lr.trans_pd || 0) + Number(lr.exp_pd_usd || 0) + Number(lr.exp_vat_pd_usd || 0)) : 0;
      const curLast = (lastDateByNorm && lastDateByNorm.get(sk)) || asof || '2026-11-04';
      const ex = bySup.get(s);
      if (ex) {
        ex.rmUsd += rmUsd;
        ex.haulUsd += haulUsd;
        ex.expUsd += expUsd;
        ex.billed += billed;
        ex.paid += paid;
        if (curLast > ex.lastDate) ex.lastDate = curLast;
      } else {
        bySup.set(s, { supplier: s, rmUsd, haulUsd, expUsd, billed, paid, lastDate: curLast });
      }
    });
  }

  function _rdlRollupInsurancePolicies(policies, co) {
    return (policies || []).map(p => {
      if (!p || typeof p !== 'object') return p;
      const insEff = _rdlResolveRollup('Insurance & Brokerage', 'customer', p.insured, co, p.date || '') || p.insured;
      const carEff = _rdlResolveRollup('Insurance & Brokerage', 'supplier', p.carrier, co, p.date || '') || p.carrier;
      if (insEff === p.insured && carEff === p.carrier) return p;
      return Object.assign({}, p, { insured: insEff, carrier: carEff });
    });
  }

  function _rdlRollupCarrierMatrix(carrierMatrix, co, rawPolicies, rolledPolicies) {
    const cRowsMap = new Map();
    const splitByRaw = new Map();
    if (Array.isArray(rawPolicies) && Array.isArray(rolledPolicies) && rawPolicies.length === rolledPolicies.length) {
      for (let i = 0; i < rawPolicies.length; i++) {
        const rp = rawPolicies[i];
        const ep = rolledPolicies[i];
        if (!rp || !ep) continue;
        const rk = String(rp.carrier || '').trim().toLowerCase();
        const ekLabel = String(ep.carrier || rp.carrier || '').trim();
        if (!rk || !ekLabel) continue;
        let sm = splitByRaw.get(rk);
        if (!sm) { sm = new Map(); splitByRaw.set(rk, sm); }
        const ek = ekLabel.toLowerCase();
        const prev = sm.get(ek) || { label: ekLabel, weight: 0 };
        prev.weight += Math.abs(Number(ep.gwpUsd || 0)) || 1;
        sm.set(ek, prev);
      }
    }
    const mergeSlice = (carEff, part) => {
      const key = String(carEff || '').trim().toLowerCase();
      const ex = cRowsMap.get(key);
      if (ex) {
        ex.policies += Number(part.policies || 0);
        ex.gwpUsd += Number(part.gwpUsd || 0);
        ex.commUsd += Number(part.commUsd || 0);
        ex.netPayableUsd += Number(part.netPayableUsd || 0);
        ex.remittedUsd += Number(part.remittedUsd || 0);
        ex.balanceDueUsd += Number(part.balanceDueUsd || 0);
      } else {
        cRowsMap.set(key, Object.assign({}, part, { carrier: carEff }));
      }
    };
    (carrierMatrix || []).forEach(c => {
      const rk = String((c && c.carrier) || '').trim().toLowerCase();
      const sm = splitByRaw.get(rk);
      if (sm && sm.size === 1) {
        const sole = Array.from(sm.values())[0];
        mergeSlice(sole.label, c);
        return;
      }
      if (sm && sm.size > 1) {
        const targets = Array.from(sm.values());
        const totW = targets.reduce((s, t) => s + t.weight, 0) || 1;
        let remPol = Math.round(Number(c.policies || 0));
        targets.forEach((t, idx) => {
          const share = t.weight / totW;
          const pCnt = idx === targets.length - 1 ? Math.max(0, remPol) : Math.round(Number(c.policies || 0) * share);
          remPol -= pCnt;
          mergeSlice(t.label, Object.assign({}, c, {
            policies: pCnt,
            gwpUsd: Number(c.gwpUsd || 0) * share,
            commUsd: Number(c.commUsd || 0) * share,
            netPayableUsd: Number(c.netPayableUsd || 0) * share,
            remittedUsd: Number(c.remittedUsd || 0) * share,
            balanceDueUsd: Number(c.balanceDueUsd || 0) * share
          }));
        });
        return;
      }
      const pStr = String((c && c.period) || '').trim();
      const repDate = (c && c.date) ? String(c.date).slice(0, 10) : (/^\d{4}-\d{2}$/.test(pStr) ? `${pStr}-01` : '');
      const carEff = _rdlResolveRollup('Insurance & Brokerage', 'supplier', c.carrier, co, repDate) || c.carrier;
      mergeSlice(carEff, c);
    });
    return Array.from(cRowsMap.values());
  }

  let _cachedCoKey = '';
  let _cachedCtxData = null;

  function buildRdlContext(SEED, STATE) {
    if (typeof window !== 'undefined' && window.MFG_ENTERPRISE && typeof window.MFG_ENTERPRISE.ensureMultiIndustrySpineSeeded === 'function') {
      window.MFG_ENTERPRISE.ensureMultiIndustrySpineSeeded();
    }
    const rdl = ensureRdlState(STATE, SEED);
    const co = normalizeStateCo(STATE.company);
    const ind = getRdlIndustryForCo(co);
    const basis = STATE.basis || STATE.dateBasis || 'tx';
    const recs = (SEED && SEED.records) || {};
    const hasEmptyAllowedCos = Boolean(STATE && Array.isArray(STATE.allowedCompanyNames) && STATE.allowedCompanyNames.length === 0);
    const allowedCos = Array.isArray(STATE.allowedCompanyNames) && STATE.allowedCompanyNames.length ? STATE.allowedCompanyNames : null;
    const allowedSig = hasEmptyAllowedCos ? 'NONE' : (allowedCos ? allowedCos.join(',') : 'ALL');
    const offScope = Boolean(STATE && (STATE._officialScopeActive || STATE.officialBookScope));
    const indRev = `${(STATE && STATE._indCustomRev) || 0}:${(SEED && (SEED._indCustomRev || SEED._industryRev)) || 0}`;
    const editRev = STATE && STATE.industryRowEdits ? JSON.stringify(STATE.industryRowEdits) : '0';
    const demoSig = (STATE && STATE.company === 'democompany') ? `${STATE.demoCompanyIndustry || ''}|1` : (Boolean(STATE && STATE.demoVisitor) ? '1' : '0');
    // The reading seat's diesel-price rights decide how its ledger books diesel (stock at purchase cost, or the
    // purchases expensed as before), so they are part of the key: a context is never shared across those seats.
    const dslGate = makeFuelMoneyGate();
    const dslFe = (typeof window !== 'undefined') ? window.MFG_FUEL_ECON : null;
    const dslSig = `${(dslFe && typeof dslFe.rightsSig === 'function') ? dslFe.rightsSig() : 'x'}:`
      + (allowedCos || [co, 'WTC', 'BBConstruction', 'Lions Transport']).map(c => (dslGate(c) ? '1' : '0')).join('');
    const rdlLock = _rdlStmtLock();
    const phSig = (rdlLock && typeof rdlLock.partyHygieneSig === 'function') ? rdlLock.partyHygieneSig(ind) : '0';
    const wmSig = (rdlLock && typeof rdlLock.watermarkSig === 'function') ? rdlLock.watermarkSig(ind) : '0';
    const sig = `${co}|${ind}|${demoSig}|${allowedSig}|seat:${(STATE && STATE.activeUserIdx) != null ? STATE.activeUserIdx : ''}|${basis}|${offScope ? 'OFF' : 'ALL'}|${(STATE && STATE._bookScopeRev) || 0}|${Boolean(SEED && SEED._multiIndustrySpineSeeded) ? 1 : 0}|${(SEED && SEED._customRev) || 0}|${indRev}|${editRev}|ph:${phSig}|wm:${wmSig}|${(recs.sales_tickets || []).length}|${(recs.raw_purchases || []).length}|${(recs.expenses || []).length}|${(recs.receipts || []).length}|${(recs.settlements || []).length}|${(recs.fuel_intakes || []).length}|${(recs.salaries || []).length}|${(recs.attendance || []).length}|${(recs.vat_invoices || []).length}|${(recs.fuel_malfunctions || []).length}|sm:${(recs.staff_members || []).length}:${(recs.employments || []).length}|dsl:${dslSig}|tr:${(recs.external_movements || []).length}:${(recs.loans || []).length}:${(recs.loan_settlements || []).length}:${(recs.conversions || []).length}:${(recs.price_rules || []).length}|dm:${stmtIsDemo({ state: STATE }) ? 1 : 0}|ff:${stmtFullFin() ? 1 : 0}`;

    if (_cachedCoKey !== sig || !_cachedCtxData) {
      const isMfgAll = !co || co === 'ALL';
      const seedGuard = r => !(isMfgAll && r._multiIndustrySeed);
      const offPred = (r, tk) => (offScope
        ? (typeof STATE.isOfficialRecord !== 'function' || STATE.isOfficialRecord(r, tk))
        : !(typeof STATE.isExcludedFromAllBooks === 'function' && STATE.isExcludedFromAllBooks(r)));
      const rawSales = (recs.sales_tickets || recs.sales || []).filter(r => r && !r.voided && seedGuard(r) && coMatch(r.company || r.co, co, allowedCos) && offPred(r, 'sales_tickets'));
      const rawExp = (recs.expenses || []).filter(r => r && !r.voided && seedGuard(r) && coMatch(r.company || r.co, co, allowedCos) && offPred(r, 'expenses'));
      const canPayRdl = stmtIsDemo({ state: STATE, seed: SEED })
        || (stmtFullFin() && !((typeof window !== 'undefined' && window.MFG_ENTERPRISE && typeof window.MFG_ENTERPRISE.canViewPayrollDollarAmounts === 'function') && !window.MFG_ENTERPRISE.canViewPayrollDollarAmounts()));
      const rawPay = (canPayRdl ? (recs.salaries || recs.payroll || []) : []).filter(r => r && !r.voided && seedGuard(r) && coMatch(r.company || r.co, co, allowedCos) && offPred(r, 'salaries'));
      const rawAtt = (recs.attendance || []).filter(r => r && !r.voided && seedGuard(r) && coMatch(r.company || r.co, co, allowedCos) && offPred(r, 'attendance'));
      const rawRm = (recs.raw_purchases || recs.rm || []).filter(r => r && !r.voided && seedGuard(r) && coMatch(r.company || r.co, co, allowedCos) && offPred(r, 'raw_purchases'));
      const rawFuel = (recs.fuel_intakes || recs.fuel || []).filter(r => r && !r.voided && seedGuard(r) && coMatch(r.company || r.co, co, allowedCos));
      const rawReceipts = (recs.receipts || []).filter(r => r && !r.voided && seedGuard(r) && coMatch(r.company || r.co, co, allowedCos) && offPred(r, 'receipts'));
      const rawSettlements = (recs.settlements || []).filter(r => r && !r.voided && seedGuard(r) && coMatch(r.company || r.co, co, allowedCos) && offPred(r, 'settlements'));
      const rawVatInvs = (recs.vat_invoices || []).filter(r => r && !r.voided && seedGuard(r) && coMatch(r.company || r.co, co, allowedCos) && offPred(r, 'vat_invoices'));

      // Map official VAT invoices by customer+date window so sales tickets inherit vat_inv when matching
      const vatInvByCust = new Map();
      rawVatInvs.forEach(vi => {
        if (!vi.customer || !vi.invoice_no) return;
        const cKey = _rdlResolveRollup(ind, 'customer', vi.customer, co, rowDate(vi, basis), vi.company || co) || vi.customer;
        const arr = vatInvByCust.get(cKey) || [];
        arr.push(vi);
        vatInvByCust.set(cKey, arr);
      });

      let salesAll = rawSales.map(r => {
        const m = String(r.method || '').trim();
        const pNorm = String(r.product || '').trim().toLowerCase();
        const sign = (pNorm === 'remove' || m === 'Free' || m === 'Remove' || m === 'Config' || m === 'VATConfig') ? 0 : ((m === 'C Return' || m === 'CR Return' || m === 'Cash Return' || m === 'Credit Return' || r.return) ? -1 : 1);
        const totTtc = sign * Number(r.total_ttc !== undefined ? r.total_ttc : (r.total_usd !== undefined ? r.total_usd : (r.total || 0)));
        const vat = sign * Number(r.vat !== undefined ? r.vat : (r.vat_usd || 0));
        const isCash = m === 'Cash' || m === 'C Return' || m === 'Cash Return';
        const isCredit = m === 'Credit' || m === 'CR Return' || m === 'Credit Return';
        const isBarter = m === 'Barter';
        const paid = r.paid_usd !== undefined ? sign * Number(r.paid_usd) : (isCash ? totTtc : 0);
        let vatInv = String(r.vat_invoice || r.vat_inv || '');
        const rCustLookup = r.customer ? (_rdlResolveRollup(ind, 'customer', r.customer, co, rowDate(r, basis), r.company || r.co || co) || r.customer) : '';
        if (!vatInv && vat > 0 && rCustLookup && vatInvByCust.has(rCustLookup)) {
          const d = rowDate(r, basis);
          const hit = vatInvByCust.get(rCustLookup).find(vi => (!vi.start_date || d >= vi.start_date) && (!vi.end_date || d <= vi.end_date));
          if (hit) vatInv = String(hit.invoice_no);
        }
        return {
          id: r.id || r.ticket_no,
          date: r.date,
          rep_date: r.rep_date || r.date,
          co: r.company || r.co || co,
          ticket_no: String(r.ticket_no || ''),
          invoice_no: String(vatInv || r.ticket_no || ''),
          vat_inv: vatInv,
          customer: r.customer || 'Walk-in Customer',
          site: r.site || r.sale_type || 'Plant',
          product: r.product || 'Material',
          truck: r.truck || '',
          driver: r.driver || r.truck_owner || '',
          qty: sign * Number(r.qty || 0),
          unit_price: Number(r.unit_price || 0),
          vat_usd: vat,
          total_usd: totTtc,
          paid_usd: paid,
          balance_usd: isCredit ? totTtc : 0,
          pay_method: r.method || 'Credit',
          is_cash: isCash,
          is_credit: isCredit,
          is_barter: isBarter,
          is_return: sign <= 0,
          rev_class: saleRevClass(r)
        };
      });

      // Separate customer receipt ledger entries for SOA, Aging, Cash Flow & Journal (never mixed into salesAll ticket register)
      let receiptLedgerAll = [];
      rawReceipts.forEach(rc => {
        const m = String(rc.method || '').trim();
        if (m === 'JV Adjusted' || m === 'Remove' || m === 'Adjusted' || m === 'Free' || m === 'Cash Return' || m === 'Cash Discount' || m === 'IVA' || m === 'RentConfig' || m === 'Rent' || m === 'VATRent') return;
        const rOff = (offScope && STATE && typeof STATE.officialReceiptAmounts === 'function')
          ? STATE.officialReceiptAmounts(rc, true)
          : null;
        const cashPaid = r2(rOff ? rOff.amount : (rc.amount != null ? Number(rc.amount || 0) : Number(rc.usd_amount || 0)));
        const discUsd = r2(rOff ? rOff.discount : (rc.discount != null ? Number(rc.discount || 0) : 0));
        const amt = r2(cashPaid + discUsd);
        if (Math.abs(amt) < 0.005) return;
        receiptLedgerAll.push({
          id: rc.id,
          date: rc.date,
          rep_date: rc.rep_date || rc.date,
          co: rc.company || co,
          ticket_no: rc.name || `RCPT-${rc.id}`,
          invoice_no: rc.name || `RCPT-${rc.id}`,
          vat_inv: '',
          customer: rc.customer || 'Customer',
          site: 'Receipt Settlement',
          product: `Receipt (${rc.method || 'Payment'})`,
          truck: '',
          driver: '',
          qty: 0,
          unit_price: 0,
          vat_usd: 0,
          total_usd: 0,
          paid_usd: amt,
          cash_usd: cashPaid,
          discount_usd: discUsd,
          balance_usd: -amt,
          pay_method: rc.method || 'Cash',
          is_receipt_row: true
        });
      });
      let arLedgerAll = [...salesAll, ...receiptLedgerAll];

      const expAll = rawExp.map(r => {
        const m = String(r.method || 'Cash').trim();
        const ml = m.toLowerCase();
        const sign = (ml === 'c return' || ml === 'cr return' || r.return) ? -1 : ((m === 'Config' || m === 'VATConfig' || m === 'Free' || m === 'Remove' || m === 'Adjusted' || m === 'JV Adjusted') ? 0 : 1);
        const amt = sign * Number(r.usd_amount !== undefined ? r.usd_amount : (r.amount !== undefined ? r.amount : (r.total_usd || 0)));
        const isVatOnly = m === 'IVA' || m === 'VAT' || m === 'VAT Dis' || m === 'Cash VAT Dis';
        const isBarter = m === 'Barter';
        const isCash = ml === 'cash' || ml === 'c return' || m === 'Cash VAT Dis';
        const isBank = ml === 'bank' || ml === 'bank transfer' || ml === 'cheque' || (ml === 'c return' && /^(bank|bank transfer|cheque)$/i.test(String(r.pay_channel || '').trim()));
        const isApCredit = m === 'Credit' || m === 'CR Return' || m === 'IVA' || m === 'VAT' || m === 'VAT Dis';
        const vat = isVatOnly ? amt : (sign * Number(r.vat !== undefined ? r.vat : (r.vat_usd || 0)));
        const paid = (isCash || isBank) ? amt : 0;
        const isDieselBuy = isBulkDieselRaw(r);
        return {
          id: r.id,
          date: r.date,
          rep_date: r.rep_date || r.date,
          co: r.company || r.co || co,
          is_diesel_buy: isDieselBuy, // cash flow: a diesel payment, whatever the seat's rights
          diesel_l: isDieselBuy ? sign * Number(r.qty || 0) : 0,
          equipment: String(r.equipment || r.for_equipment || '').trim(),
          diesel_stock: false, // set below: booked into diesel stock (311) for a seat that may read the diesel price
          voucher_no: r.invoice && r.invoice !== '-' ? r.invoice : (r.name || r.id),
          invoice_no: r.invoice || '',
          name: r.name || '',
          category: r.category || 'Operating Expense',
          supplier: r.supplier || r.subcategory || 'General Vendor',
          description: `${r.subcategory || r.category || ''}${r.equipment ? ' · ' + r.equipment : ''}`.trim(),
          method: r.method || 'Cash',
          pay_bank: isBank,
          vat_usd: vat,
          total_usd: amt,
          paid_usd: paid,
          ap_credit_usd: isApCredit ? amt : 0,
          balance_usd: isApCredit ? amt : 0,
          is_vat_only: isVatOnly,
          is_barter: isBarter,
          is_ap_credit: isApCredit,
          is_return: sign < 0
        };
      });

      const payAll = rawPay.map(r => {
        const amt = (offScope && STATE && typeof STATE.officialSalaryAmounts === 'function')
          ? r2(STATE.officialSalaryAmounts(r, true).amountUsd)
          : Number(r.usd_amount !== undefined ? r.usd_amount : (r.amount !== undefined ? r.amount : (r.net_usd || 0)));
        const paidAmt = r.paid_usd !== undefined
          ? (offScope ? Math.min(amt, Math.max(0, Number(r.paid_usd || 0))) : Number(r.paid_usd || 0))
          : amt;
        return {
          id: r.id,
          date: r.date,
          rep_date: r.rep_date || r.date,
          co: r.company || r.co || co,
          voucher: r.name || r.id,
          name: r.name || '',
          staff: r.staff || 'Employee',
          role: r.payroll_month ? `Payroll ${r.payroll_month}` : 'Plant & Site Staff',
          type: r.method || 'Cash',
          pay_method: r.method || 'Cash',
          days: 1,
          base_usd: amt,
          net_usd: amt,
          paid_usd: paidAmt,
          balance_usd: 0
        };
      });

      let rmAll = rawRm.map(r => {
        const rLeg = (offScope && STATE && typeof STATE.officialRawLegAmounts === 'function')
          ? STATE.officialRawLegAmounts(r, true)
          : { total: Number(r.total !== undefined ? r.total : (r.total_usd || 0)), cost: Number(r.cost !== undefined ? r.cost : (Number(r.total || r.total_usd || 0) - Number(r.trans_cost || 0))), trans_cost: Number(r.trans_cost || 0), matOfficial: true, haulOfficial: true };
        const tot = rLeg.total;
        const isCash = String(r.method || '').toLowerCase() === 'cash';
        const paid = isCash ? tot : 0;
        const matOwnerLbl = rLeg.matOfficial ? (r.site_owner || r.supplier || r.truck_owner || 'Material Supplier') : (r.truck_owner || r.site_owner || 'Supplier');
        return {
          id: r.id,
          date: r.date,
          rep_date: r.rep_date || r.date,
          co: r.company || r.co || co,
          voucher: r.ticket_no || r.name || r.id,
          name: r.name || '',
          material: r.product || r.material || 'Raw Material',
          supplier: matOwnerLbl,
          driver: r.driver || r.truck_owner || '',
          plate: r.truck || '',
          qty: Number(r.qty || 0),
          unit: r.uom || 'Ton',
          unit_price: Number(r.unit_cost || r.unit_price || 0),
          total_usd: tot,
          paid_usd: paid
        };
      }).filter(r => !offScope || Math.abs(Number(r.total_usd || 0)) >= 0.005);

      // Split raw_purchases into explicit Leg 1 (Material -> site_owner || truck_owner) & Leg 2 (Haulage -> truck_owner) for Account 401 AP
      let apRmLegsAll = [];
      rawRm.forEach(r => {
        const isCash = String(r.method || '').toLowerCase() === 'cash';
        const rLeg = (offScope && STATE && typeof STATE.officialRawLegAmounts === 'function')
          ? STATE.officialRawLegAmounts(r, true)
          : { cost: Number(r.cost !== undefined ? r.cost : (Number(r.total || r.total_usd || 0) - Number(r.trans_cost || 0))), trans_cost: Number(r.trans_cost || 0), matOfficial: true, haulOfficial: true };
        const matCost = rLeg.matOfficial ? rLeg.cost : 0;
        const haulCost = rLeg.haulOfficial ? rLeg.trans_cost : 0;
        const matSup = r.site_owner || r.supplier || r.truck_owner || '(Unassigned Supplier)';
        if (Math.abs(matCost) >= 0.005) {
          apRmLegsAll.push({
            id: r.id,
            date: r.date,
            rep_date: r.rep_date || r.date,
            co: r.company || r.co || co,
            voucher: r.ticket_no || r.name || r.id,
            name: r.name || '',
            leg: 'material',
            material: r.product || r.material || 'Raw Material',
            supplier: matSup,
            driver: r.driver || r.truck_owner || '',
            plate: r.truck || '',
            qty: Number(r.qty || 0),
            unit: r.uom || 'Ton',
            unit_price: Number(r.unit_cost || r.unit_price || 0),
            total_usd: matCost,
            paid_usd: isCash ? matCost : 0,
            srcKey: 'raw_purchases',
            srcId: String(r.id || '')
          });
        }
        if (Math.abs(haulCost) >= 0.005) {
          const haulSup = r.truck_owner || '(Unassigned Supplier)';
          apRmLegsAll.push({
            id: `${r.id || r.ticket_no}-haul`,
            date: r.date,
            rep_date: r.rep_date || r.date,
            co: r.company || r.co || co,
            voucher: r.ticket_no || r.name || r.id,
            name: r.name || '',
            leg: 'haulage',
            material: `Transport · ${r.product || 'Raw Material'}${r.truck ? ' (' + r.truck + ')' : ''}`,
            supplier: haulSup,
            driver: r.driver || '',
            plate: r.truck || '',
            qty: Number(r.qty || 0),
            unit: r.uom || 'Ton',
            unit_price: 0,
            total_usd: haulCost,
            paid_usd: 0,
            srcKey: 'raw_purchases',
            srcId: String(r.id || '')
          });
        }
      });

      // Separate supplier settlements for Supplier Balances, SOA, Cash Flow & VAT (never mixed into rmAll intake register)
      let settlementLedgerAll = [];
      const vatPaidAll = [];
      expAll.forEach(ex => {
        if (ex.is_vat_only && Math.abs(ex.vat_usd) >= 0.005) {
          vatPaidAll.push({
            id: ex.id,
            date: ex.date,
            rep_date: ex.rep_date || ex.date,
            co: ex.co,
            voucher: ex.voucher_no || ex.name || ex.id,
            supplier: ex.supplier || 'Supplier',
            vat_usd: ex.vat_usd,
            total_usd: ex.total_usd
          });
        }
      });
      rawSettlements.forEach(s => {
        const m = String(s.method || '').trim();
        const sOff = (offScope && STATE && typeof STATE.officialSettlementAmounts === 'function')
          ? STATE.officialSettlementAmounts(s, true)
          : null;
        const usd = r2(sOff ? sOff.amount : (s.amount != null ? Number(s.amount || 0) : Number(s.usd_amount || 0)));
        const diff = r2(sOff ? sOff.discount : (s.discount != null ? Number(s.discount || 0) : Number(s.diff || 0)));
        const amt = r2(usd + diff);
        if (m === 'VAT' || m === 'VATConfig' || m === 'VAT Dis' || m === 'Cash VAT Dis' || m.toLowerCase() === 'vat paid') {
          if (Math.abs(amt) >= 0.005) {
            vatPaidAll.push({
              id: s.id,
              date: s.date,
              rep_date: s.rep_date || s.date,
              co: s.company || co,
              voucher: s.name || s.id,
              supplier: s.supplier || 'Supplier',
              vat_usd: amt,
              total_usd: amt
            });
          }
          if (m === 'Cash VAT Dis' || m.toLowerCase() === 'vat paid') return;
        }
        if (m === 'JV Adjusted' || m === 'Remove' || m === 'Adjusted' || m === 'Free' || m === 'Cash Return' || m === 'Cash Discount' || m === 'IVA' || m === 'Commission' || m === 'RentConfig' || m === 'Rent' || m === 'VATRent') return;
        if (Math.abs(amt) < 0.005) return;
        settlementLedgerAll.push({
          id: s.id,
          date: s.date,
          rep_date: s.rep_date || s.date,
          co: s.company || co,
          voucher: s.name || s.id,
          name: s.name || '',
          leg: 'settlement',
          payable_leg: String(s.payable_leg || '').trim().toLowerCase(),
          pay_method: m || 'Cash',
          material: s.notes || `Supplier Settlement (${s.method || 'Payment'})`,
          supplier: s.supplier || '(Unassigned Supplier)',
          driver: '',
          plate: '',
          qty: 0,
          unit: 'USD',
          unit_price: 0,
          total_usd: 0,
          paid_usd: amt,
          cash_usd: usd,
          discount_usd: diff,
          is_settlement_row: true
        });
      });
      let apRmLedgerAll = [...apRmLegsAll, ...settlementLedgerAll];

      const eqMap = new Map();
      ((recs.equipment || [])).forEach(e => { if (e && e.name) eqMap.set(e.name, e.type || 'Heavy Equipment'); });

      let fuelAll = rawFuel.map(r => {
        const liters = Number(r.litres !== undefined ? r.litres : (r.liters || 0));
        // Two values per slip. price_per_l / total_usd = the purchase cost of the diesel drawn (moving average of the
        // company's priced diesel purchases, set by costDieselStock below; none = no value): the ledger (601 / 311)
        // and the Fuel Log. ops_rate / ops_usd = the latest priced delivery on the slip's day: the Driver Statement
        // (trips). Both are printed only for a seat that may read diesel purchases. Lubricant slips and tank refill
        // slips draw nothing from the diesel tank (diesel_draw_l 0): their cost is the purchase on the expense side.
        const isRefill = !String(r.equipment || r.equip || '').trim() && /refill|purchase|intake|tank/i.test(String(r.fuel_type || r.location || ''));
        const drawL = (isDieselItem(r.item || r.fuel_type) && !isRefill) ? liters : 0;
        const slipFe = window.MFG_FUEL_ECON;
        const opsRate = (slipFe && slipFe.bookPriceOn) ? slipFe.bookPriceOn(r.company || r.co || co, r.date) : null;
        const eqName = r.equipment || r.equip || 'Fleet Unit';
        const eqType = eqMap.get(eqName) || r.fuel_type || 'Truck / Loader';
        const isHourUnit = /^(excavator|wheel loader|generator|plant)$/i.test(String(eqType).trim()) ||
          (/other/i.test(String(eqType)) && /baldouzar|bulldozer|compressor|kombrasor|rotary|rotare/i.test(eqName));
        const rawOdo = r.odometer != null && r.odometer !== '' ? Number(r.odometer) : null;
        const rawHrs = r.hours != null && r.hours !== '' ? Number(r.hours) : null;
        const meterVal = isHourUnit ? (rawHrs != null ? rawHrs : rawOdo) : (rawOdo != null ? rawOdo : rawHrs);
        const meterUnit = meterVal != null ? (isHourUnit ? 'h' : (rawOdo != null ? 'km' : 'h')) : '';
        return {
          id: r.id,
          date: r.date,
          rep_date: r.rep_date || r.date,
          co: r.company || r.co || co,
          voucher: r.ticket_no || r.name || r.id,
          name: r.name || '',
          equip: eqName,
          equip_type: eqType,
          driver: r.driver || '',
          station: 'Plant Diesel Tank',
          supplier: 'Diesel Bulk Tank',
          odometer: meterVal || 0,
          meter_unit: meterUnit,
          liters,
          diesel_draw_l: drawL,
          unit_raw: String(r.equipment || r.equip || '').trim(),
          price_per_l: null,
          total_usd: 0,
          paid_usd: 0, // drawing from the tank moves no cash: the purchase is the payment
          ops_rate: opsRate > 0 ? opsRate : null,
          ops_usd: opsRate > 0 ? liters * opsRate : 0
        };
      });

      // Money that moved outside sales and purchases (Manufacturing & Automotive & Heavy Trading): partner and
      // group-company accounts, loans, currency exchange, bank transfers, and the plant-owner commission.
      let extAll = [], loanAll = [], loanSetAll = [], convAll = [], commPaidAll = [], trdBankXferAll = [];
      if (ind === 'Manufacturing' || ind === 'Automotive & Heavy Trading') {
        const fullFinSeat = stmtFullFin();
        const treas = key => (fullFinSeat ? (recs[key] || []) : []).filter(r => r && !r.voided && seedGuard(r) && coMatch(r.company || r.co, co, allowedCos) && offPred(r, key));
        // An LBP row is valued as the till values it: its USD leg plus its LBP at the till's rate (never the LBP figure
        // read as dollars). A USD row is its USD amount.
        const usdOf = r => {
          const lbp = Math.abs(Number(r.lbp_amount || 0));
          if (lbp > 0.5) return Math.abs(Number(r.usd_amount || 0)) + lbp / STMT_LBP_RATE;
          return Number(r.usd_amount != null && r.usd_amount !== '' ? r.usd_amount : (r.amount != null ? r.amount : (r.principal || 0)));
        };
        extAll = treas('external_movements').map(r => {
          const flow = String(r.flow || r.method || '').trim();
          const isCfg = /^config$/i.test(flow);
          // A Config row keeps each currency's own sign (a balance carried in can be owed either way).
          const cfgHasUsd = r.usd_amount != null && r.usd_amount !== '';
          const cfgLbp = Number(r.lbp_amount || 0);
          const cfgNet = (cfgHasUsd ? Number(r.usd_amount || 0) : (Math.abs(cfgLbp) > 0.5 ? 0 : Number(r.amount || 0))) + cfgLbp / STMT_LBP_RATE;
          const raw = isCfg ? cfgNet : usdOf(r);
          return {
            id: r.id, date: r.date, rep_date: r.rep_date || r.date, co: r.company || co, name: r.name || '',
            party: String(r.counterparty || '').trim() || '(Unnamed)', is_config: isCfg,
            pay_method: r.method || 'Cash',
            is_out: isCfg ? (cfgNet < -0.004 || (String(r._industry || '') === 'Automotive & Heavy Trading' && /out|expense/i.test(String(r.direction || '')) && cfgNet > 0.004)) : /out|expense/i.test(String(r.direction || flow)),
            usd: Math.abs(raw)
          };
        }).filter(r => r.usd >= 0.005);
        const facilityBorrowLoanSet = new Set();
        const nonBorrowLoanSet = new Set();
        loanAll = treas('loans').map(r => {
          const borrows = /borrows/i.test(String(r.direction || ''));
          const fac = Boolean(borrows && (r.official_facility || r.official === true));
          if (fac) {
            if (r.id) facilityBorrowLoanSet.add(String(r.id));
            if (r.name) facilityBorrowLoanSet.add(String(r.name));
          } else if (!borrows) {
            if (r.id) nonBorrowLoanSet.add(String(r.id));
            if (r.name) nonBorrowLoanSet.add(String(r.name));
          }
          return {
            id: r.id, date: r.start_date || r.date, rep_date: r.rep_date || r.start_date || r.date, co: r.company || co, name: r.name || '',
            party: String(r.counterparty || r.lender || '').trim() || '(Unnamed)',
            pay_method: r.method || 'Cash',
            borrows, opening: Boolean(r.opening_balance), official_facility: Boolean(fac),
            facility_borrows: fac, usd: Math.abs(usdOf(r))
          };
        }).filter(r => r.usd >= 0.005);
        loanSetAll = treas('loan_settlements').map(r => {
          const idHit = r.loan_id ? String(r.loan_id) : '';
          const nmHit = r.loan_name ? String(r.loan_name) : '';
          const matchedBorrow = (idHit && facilityBorrowLoanSet.has(idHit)) || (nmHit && facilityBorrowLoanSet.has(nmHit));
          const matchedLend = (idHit && nonBorrowLoanSet.has(idHit)) || (nmHit && nonBorrowLoanSet.has(nmHit));
          const dirStr = `${r.type || ''} ${r.direction || ''} ${r.method || ''}`;
          const isInDir = !/outflow/i.test(String(r.direction || r.method || '')) && /inflow|drawdown/i.test(dirStr);
          const fac = Boolean(matchedBorrow || (!matchedLend && !isInDir && r.official_facility));
          return {
            id: r.id, date: r.date, rep_date: r.rep_date || r.date, co: r.company || co, name: r.name || '',
            party: String(r.counterparty || r.borrower || '').trim() || '(Unnamed)',
            pay_method: r.method || 'Cash',
            is_in: isInDir, facility_borrows: fac, usd: Math.abs(usdOf(r))
          };
        }).filter(r => r.usd >= 0.005);
        convAll = treas('conversions').map(r => {
          const u2l = /USD to LBP/i.test(String(r.type || ''));
          const usd = Math.abs(Number(r.usd_amount || 0));
          const lbpUsd = Math.abs(Number(r.lbp_amount || 0)) / STMT_LBP_RATE;
          return { id: r.id, date: r.date, rep_date: r.rep_date || r.date, co: r.company || co, name: r.name || '', pay_method: r.method || 'Cash', kind: u2l ? 'USD to LBP' : 'LBP to USD', out_usd: u2l ? usd : lbpUsd, in_usd: u2l ? lbpUsd : usd };
        }).filter(r => r.out_usd >= 0.005 || r.in_usd >= 0.005);
        if (ind === 'Automotive & Heavy Trading' && !stmtIsDemo({ state: STATE, seed: SEED })) {
          const xfers = (SEED && SEED.industryLive && SEED.industryLive.trading && SEED.industryLive.trading.bankTransfers) || [];
          trdBankXferAll = xfers.filter(x => x && coMatch(x.company || x.co, co, allowedCos) && offPred(x, 'trd_transfers')).map(x => ({
            id: x.id, date: x.date, rep_date: x.date, co: x.company || co, name: x.name || x.id,
            direction: x.direction || 'Cash to Bank', usd_amount: Number(x.usd_amount || 0), notes: x.notes || ''
          }));
        }
        if (ind === 'Manufacturing') {
          // Commission paid to the plant owner is keyed on the receipts sheet (Rent, VATRent, RentConfig).
          rawReceipts.forEach(rc => {
            const m = String(rc.method || '').trim();
            if (m !== 'Rent' && m !== 'VATRent' && m !== 'RentConfig') return;
            const amt = (offScope && STATE && typeof STATE.officialReceiptAmounts === 'function')
              ? Number(STATE.officialReceiptAmounts(rc, true).total || 0)
              : (Number(rc.usd_amount !== undefined ? rc.usd_amount : (rc.amount || 0)) + Number(rc.discount || 0));
            if (Math.abs(amt) < 0.005) return;
            commPaidAll.push({ id: rc.id, date: rc.date, rep_date: rc.rep_date || rc.date, co: rc.company || co, name: rc.name || `RCPT-${rc.id}`, party: 'Plant Owner', method: m, usd: amt });
          });
          const hk = stmtHooks();
          if (hk && typeof hk.commissionOf === 'function') {
            const rawById = new Map(rawSales.map(r => [r.id || r.ticket_no, r]));
            salesAll.forEach(s => {
              let c = 0;
              try { c = Number(hk.commissionOf(rawById.get(s.id)) || 0); } catch (_) { c = 0; }
              s.commission_usd = c > 0 ? c : 0;
            });
          }
        }
      }

      let rawReceiptsForDocs = rawReceipts;
      if (ind !== 'Manufacturing') {
        const hyd = hydrateNonMfgRdlStreams(ind, co, allowedCos, STATE, rawReceipts, rawSettlements, offScope, recs);
        salesAll = hyd.salesAll;
        receiptLedgerAll = hyd.receiptLedgerAll;
        arLedgerAll = hyd.arLedgerAll;
        rmAll = hyd.rmAll;
        apRmLegsAll = hyd.apRmLegsAll;
        settlementLedgerAll = hyd.settlementLedgerAll;
        apRmLedgerAll = hyd.apRmLedgerAll;
        fuelAll = hyd.fuelAll;
        rawReceiptsForDocs = [...rawReceipts, ...(hyd.extraReceipts || [])];
      }

      // Diesel stock at purchase cost, per company, for the companies whose diesel price this seat may read. For any
      // other company the ledger books diesel as before this rule's statements existed: purchases straight to expense
      // and nothing drawn out of stock, so the seat sees no figure it could not see already (no $/L on any line).
      // Tank shortages and diesel sold leave the tank too (Manufacturing tank only).
      const dieselAdjAll = ind === 'Manufacturing'
        ? (recs.fuel_malfunctions || []).filter(m => m && !m.voided && seedGuard(m) && coMatch(m.company || m.co, co, allowedCos)
          && isDieselItem(m.item) && !/oil|lubric|grease/i.test(String(m.item || '') + ' ' + String(m.category || ''))
          && Number(m.litres || 0) !== 0)
          .map(m => ({
            id: m.id, date: String(m.date || '').slice(0, 10), rep_date: String(m.rep_date || m.date || '').slice(0, 10),
            co: m.company || m.co || co, ref: String(m.ticket_no || m.name || m.id || 'TANK'),
            kind: String(m.discrepancy_type || 'Malfunction').trim() || 'Malfunction',
            liters: Number(m.litres || 0), cost_usd: 0
          }))
        : [];
      let dieselClosing = new Map();
      let dieselStationAlloc = [];
      {
        // Official Books keeps the old basis too (purchases expensed, nothing drawn from stock): its expense lines are
        // only the official ones while the fuel slips are not, so a tank built from them would not hold.
        const stockCo = c => !offScope && dslGate(c);
        expAll.forEach(r => { r.diesel_stock = Boolean(r.is_diesel_buy && r.diesel_l && stockCo(r.co)); });
        const stocked = screenDieselStockPurchases(expAll.filter(r => r.diesel_stock));
        // Diesel bought at a station for one unit (a diesel line under 100 L, typed as a lump sum, or screened out, that
        // names its unit) is already on the expense line, so those litres were not drawn from the tank. They come off
        // that unit's slips of that day, and only they: first a slip of exactly that many litres, then the others in
        // order. A lump sum (typed as 1, litres unknown) is matched only when it is the unit's one slip that day.
        const unitKey = (c, u, d) => `${String(c || '').toLowerCase()}|${String(u || '').trim().toLowerCase()}|${String(d || '').slice(0, 10)}`;
        const stationBuys = new Map(); // unit-day -> { litres, lumpSums }
        expAll.forEach(r => {
          if (!r.is_diesel_buy || r.diesel_stock || !r.equipment || !stockCo(r.co) || !(Number(r.diesel_l) > 0)) return;
          const k = unitKey(r.co, r.equipment, r.date);
          const b = stationBuys.get(k) || { litres: 0, lumpSums: 0 };
          if (Number(r.diesel_l) <= 1) b.lumpSums += 1; else b.litres += Number(r.diesel_l);
          stationBuys.set(k, b);
        });
        const slipsByKey = new Map();
        fuelAll.forEach(r => {
          r.price_per_l = null; r.total_usd = 0; r.paid_usd = 0; r.station_l = 0;
          if (!(r.diesel_draw_l > 0) || !r.unit_raw) return;
          const k = unitKey(r.co, r.unit_raw, r.date);
          if (!stationBuys.has(k)) return;
          if (!slipsByKey.has(k)) slipsByKey.set(k, []);
          slipsByKey.get(k).push(r);
        });
        const stationAlloc = [];
        slipsByKey.forEach((slips, k) => {
          const b = stationBuys.get(k);
          let left = b.litres;
          const ordered = slips.slice().sort((x, y) => {
            const ex = Math.abs(x.diesel_draw_l - b.litres) < 0.5 ? 0 : 1, ey = Math.abs(y.diesel_draw_l - b.litres) < 0.5 ? 0 : 1;
            return (ex - ey) || (String(x.id) < String(y.id) ? -1 : (String(x.id) > String(y.id) ? 1 : 0));
          });
          ordered.forEach(r => {
            if (left <= 1e-6) return;
            const take = Math.min(left, r.diesel_draw_l);
            r.station_l = Math.round(take * 100) / 100;
            left -= take;
          });
          if (b.lumpSums > 0 && slips.length === 1 && !(slips[0].station_l > 0)) slips[0].station_l = slips[0].diesel_draw_l;
          stationAlloc.push({ key: k, bought: Math.round(b.litres * 100) / 100, lumpSums: b.lumpSums, slips: slips.length,
            marked: Math.round(slips.reduce((s, r) => s + r.station_l, 0) * 100) / 100 });
        });
        const outs = [];
        fuelAll.forEach(r => {
          const drawn = Math.round(((r.diesel_draw_l || 0) - (r.station_l || 0)) * 100) / 100;
          r.station_fill = r.station_l > 0 && drawn <= 0;
          if (drawn > 0 && stockCo(r.co)) outs.push({ row: r, co: r.co, date: r.date, id: r.id, rank: 4, l: drawn, field: 'total_usd', rateField: 'price_per_l' });
        });
        if (ind === 'Manufacturing') {
          salesAll.forEach(r => {
            r.diesel_cost_usd = 0;
            if (isDieselSaleProduct(r.product) && Number(r.qty) && stockCo(r.co)) outs.push({ row: r, co: r.co, date: r.date, id: r.id, rank: 3, l: Number(r.qty), field: 'diesel_cost_usd' });
          });
          dieselAdjAll.forEach(r => {
            if (stockCo(r.co)) outs.push({ row: r, co: r.co, date: r.date, id: r.id, rank: 2, l: r.liters, field: 'cost_usd' });
          });
        }
        dieselClosing = costDieselStock(stocked, outs);
        dieselStationAlloc = stationAlloc;
      }

      const _rdlCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
      const fIdx = typeof window !== 'undefined' && typeof window.MFG_FREQ === 'function' ? window.MFG_FREQ() : null;
      const attAll = rawAtt.map(a => Object.assign({}, a));
      salesAll.forEach(r => _rdlRollupRecordParty(r, ind, co, basis, 'customer', 'customer'));
      receiptLedgerAll.forEach(r => _rdlRollupRecordParty(r, ind, co, basis, 'customer', 'customer'));
      expAll.forEach(r => _rdlRollupRecordParty(r, ind, co, basis, 'supplier', 'supplier'));
      apRmLegsAll.forEach(r => _rdlRollupRecordParty(r, ind, co, basis, 'supplier', 'supplier'));
      rmAll.forEach(r => _rdlRollupRecordParty(r, ind, co, basis, 'supplier', 'supplier'));
      settlementLedgerAll.forEach(r => _rdlRollupRecordParty(r, ind, co, basis, 'supplier', 'supplier'));
      vatPaidAll.forEach(r => _rdlRollupRecordParty(r, ind, co, basis, 'supplier', 'supplier'));
      payAll.forEach(r => _rdlRollupRecordParty(r, ind, co, basis, 'staff', 'staff'));
      attAll.forEach(r => _rdlRollupRecordParty(r, ind, co, basis, 'staff', 'staff'));
      const uniq = (arr, fallbackFreqMap) => {
        const counts = new Map();
        const out = [];
        for (const x of (arr || [])) {
          if (x === null || x === undefined) continue;
          const s = String(x).trim();
          if (!s) continue;
          const k = s.toLowerCase();
          if (!counts.has(k)) out.push(s);
          counts.set(k, (counts.get(k) || 0) + 1);
        }
        const fbMap = fallbackFreqMap || (fIdx && fIdx.any) || null;
        return out.sort((a, b) => {
          const ka = a.toLowerCase(), kb = b.toLowerCase();
          const ca = counts.get(ka) || 0, cb = counts.get(kb) || 0;
          if (cb !== ca) return cb - ca;
          if (fbMap) {
            const fa = fbMap.get(ka) || 0, fb = fbMap.get(kb) || 0;
            if (fb !== fa) return fb - fa;
          }
          return 0;
        });
      };

      const customers = uniq([...salesAll.map(r => r.customer), ...receiptLedgerAll.map(r => r.customer)], fIdx && fIdx.customer);
      const products = uniq(salesAll.filter(r => !r.is_receipt_row).map(r => r.product), fIdx && fIdx.productSales);
      const sites = uniq(salesAll.filter(r => !r.is_receipt_row).map(r => r.site), fIdx && fIdx.site);
      let suppliers = uniq([...apRmLegsAll.map(r => r.supplier), ...expAll.map(r => r.supplier), ...settlementLedgerAll.map(r => r.supplier)], fIdx && fIdx.supplier);
      if (ind === 'Manufacturing' && typeof window !== 'undefined' && typeof window.__mfgComputeSupplierStatement16Vouchers === 'function') {
        const coKey16Init = co === 'WTC' ? 'wtc' : (co === 'BBConstruction' ? 'bbconstruction' : (co === 'Lions Transport' ? 'lionstransport' : 'manufacturing-group'));
        const s16Init = window.__mfgComputeSupplierStatement16Vouchers({
          company: coKey16Init,
          basis,
          leg: 'ALL',
          partySig: `${co}|${phSig}|${wmSig}`,
          partyResolver: (raw, rCo, d) => _rdlResolveRollup('Manufacturing', 'supplier', raw, co, d, rCo)
        });
        const ranked16 = (s16Init && Array.isArray(s16Init.suppliersRanked)) ? s16Init.suppliersRanked : [];
        if (ranked16.length) {
          const seenS = new Set();
          const mergedS = [];
          ranked16.concat(suppliers).forEach(sNm => {
            const k = String(sNm || '').trim().toLowerCase();
            if (!k || seenS.has(k)) return;
            seenS.add(k);
            mergedS.push(String(sNm).trim());
          });
          suppliers = mergedS;
        }
      }
      const categories = uniq(expAll.map(r => r.category), fIdx && fIdx.category);
      const staff = uniq(payAll.map(r => r.staff), fIdx && fIdx.staff);
      const equipTypes = uniq(fuelAll.map(r => r.equip_type));
      const equipments = uniq([...fuelAll.map(r => r.equip), ...salesAll.map(r => r.truck)], fIdx && fIdx.truck);
      const drivers = uniq([...salesAll.map(r => r.driver), ...fuelAll.map(r => r.driver), ...rmAll.map(r => r.driver)], fIdx && fIdx.driver);

      // Pre-index salesAll by vat_inv and customer in one O(N) pass for O(1) VAT invoice grouping
      const salesByVatInv = new Map();
      const salesByCust = new Map();
      for (let i = 0; i < salesAll.length; i++) {
        const r = salesAll[i];
        if (!r || r.is_receipt_row) continue;
        r._rDate = rowDate(r, basis);
        if (r.vat_inv) {
          let arr = salesByVatInv.get(r.vat_inv);
          if (!arr) { arr = []; salesByVatInv.set(r.vat_inv, arr); }
          arr.push(r);
        }
        if (r.customer) {
          let cArr = salesByCust.get(r.customer);
          if (!cArr) { cArr = []; salesByCust.set(r.customer, cArr); }
          cArr.push(r);
        }
      }

      // Build official VAT invoice groups
      const invMap = new Map();
      rawVatInvs.forEach(vi => {
        const key = String(vi.invoice_no || '').trim();
        if (!key) return;
        const byInv = salesByVatInv.get(key) || [];
        const effViCust = vi.customer ? _rdlResolveRollup(ind, 'customer', vi.customer, co, rowDate(vi, basis), vi.company || co) : '';
        const byCust = vi.customer ? (salesByCust.get(effViCust) || salesByCust.get(vi.customer) || []) : [];
        let matchingRows;
        if (!byCust.length) {
          matchingRows = byInv;
        } else {
          const seenRows = new Set(byInv);
          matchingRows = byInv.slice();
          for (let j = 0; j < byCust.length; j++) {
            const r = byCust[j];
            if (seenRows.has(r)) continue;
            const d = r._rDate || rowDate(r, basis);
            if ((!vi.start_date || d >= vi.start_date) && (!vi.end_date || d <= vi.end_date)) {
              seenRows.add(r);
              matchingRows.push(r);
            }
          }
        }
        if (!matchingRows.length) return;
        const rowsSlice = key === '2738' ? matchingRows.slice(0, 10) : matchingRows;
        invMap.set(key, {
          key,
          vat_inv: key,
          invoice_no: key,
          customer: effViCust || vi.customer || '—',
          site: rowsSlice[0] ? rowsSlice[0].site : '—',
          date: String(vi.date || rowsSlice[0].date || '').slice(0, 10),
          co: vi.company || co,
          loads: rowsSlice.length,
          qty: rowsSlice.reduce((s, x) => s + x.qty, 0),
          total: rowsSlice.reduce((s, x) => s + x.total_usd, 0),
          vat: rowsSlice.reduce((s, x) => s + x.vat_usd, 0),
          rows: rowsSlice
        });
      });

      // Fallback if company has no vat_invoices rows (e.g. Lions Transport, Real Estate 4235)
      if (!invMap.size) {
        salesAll.filter(r => !r.is_receipt_row).forEach(r => {
          const key = String(ind === 'Real Estate & Property' ? (r.id || r.ticket_no || r.invoice_no) : (r.vat_inv || r.ticket_no || r.id)).trim();
          if (!key) return;
          if (!invMap.has(key)) {
            invMap.set(key, {
              key, vat_inv: r.vat_inv || key, invoice_no: r.invoice_no || key,
              seq_no: r.seq_no || '',
              customer: r.customer, site: r.site, date: rowDate(r, basis), co: r.co,
              loads: 0, qty: 0, total: 0, vat: 0, rows: []
            });
          }
          const g = invMap.get(key);
          g.loads += 1; g.qty += r.qty; g.total += r.total_usd; g.vat += r.vat_usd;
          g.rows.push(r);
        });
      }

      const invoiceList = [...invMap.values()].sort((a, b) => {
        if (a.key === '2738') return -1;
        if (b.key === '2738') return 1;
        return _rdlCollator.compare(String(b.key), String(a.key));
      });
      const _findInvoiceGroup = reqNo => {
        const q = String(reqNo || '').trim();
        if (!q) return null;
        if (invMap.has(q)) return invMap.get(q);
        const qLow = q.toLowerCase();
        return invoiceList.find(g =>
          String(g.key || '').toLowerCase() === qLow
          || String(g.invoice_no || '').toLowerCase() === qLow
          || String(g.vat_inv || '').toLowerCase() === qLow
          || (g.seq_no && String(g.seq_no).toLowerCase() === qLow)
        ) || null;
      };

      const ticketCandidates = salesAll
        .filter(r => !r.is_receipt_row && r.ticket_no)
        .sort((a, b) => {
          const db = b._rDate || rowDate(b, basis);
          const da = a._rDate || rowDate(a, basis);
          if (db !== da) return db < da ? -1 : 1;
          const nb = Number(b.ticket_no), na = Number(a.ticket_no);
          if (Number.isFinite(nb) && Number.isFinite(na) && nb !== na) return nb - na;
          return _rdlCollator.compare(String(b.ticket_no), String(a.ticket_no));
        });

      const ticketById = new Map();
      ticketCandidates.forEach(t => {
        ticketById.set(String(t.id || t.ticket_no), t);
      });

      const receiptCandidates = rawReceiptsForDocs
        .slice()
        .sort((a, b) => {
          const db = rowDate(b, basis), da = rowDate(a, basis);
          return db < da ? -1 : (db > da ? 1 : 0);
        })
        .map(rc => ({
          id: String(rc.id),
          date: rc.date,
          rep_date: rc.rep_date || rc.date,
          co: rc.company || co,
          invoice_no: rc.name || String(rc.id),
          ticket_no: rc.name || String(rc.id),
          vat_inv: rc.name || String(rc.id),
          customer: rc.customer || '-',
          site: rc.notes || 'Account Settlement',
          product: ind === 'Manufacturing' ? 'Customer Receipt' : (getDomainRdlTerms(ind).rcptDescDef || 'Account Receipt'),
          qty: 0,
          pay_method: rc.method || 'Cash USD',
          total_usd: Number(rc.usd_amount || rc.amount || 0),
          paid_usd: Number(rc.usd_amount || rc.amount || 0)
        }));

      const receiptById = new Map();
      receiptCandidates.forEach(r => {
        receiptById.set(String(r.id), r);
      });

      const todayIsoHr = new Date().toISOString().slice(0, 10);
      const normHr = v => String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');
      const fIdxHr = typeof window !== 'undefined' && typeof window.MFG_FREQ === 'function' ? window.MFG_FREQ() : null;
      const allEmpForHr = (recs.employments || []).filter(e => e && !e.voided && !e.archived && seedGuard(e) && coMatch(e.company || e.co, co, allowedCos) && offPred(e, 'employments'));
      const empsByStaffId = new Map();
      const empsByStaffName = new Map();
      allEmpForHr.forEach(e => {
        const sid = String(e.staff_id || '').trim();
        if (sid) {
          if (!empsByStaffId.has(sid)) empsByStaffId.set(sid, []);
          empsByStaffId.get(sid).push(e);
        }
        const sn = normHr(e.staff);
        if (sn) {
          if (!empsByStaffName.has(sn)) empsByStaffName.set(sn, []);
          empsByStaffName.get(sn).push(e);
        }
      });
      const payCntByStaff = new Map();
      (recs.salaries || recs.payroll || []).forEach(pr => {
        if (!pr || pr.voided || !seedGuard(pr) || !coMatch(pr.company || pr.co, co, allowedCos) || !offPred(pr, 'salaries')) return;
        const pn = normHr(pr.staff);
        if (pn) payCntByStaff.set(pn, (payCntByStaff.get(pn) || 0) + 1);
      });
      const pickBestEmp = list => {
        if (!list || !list.length) return null;
        return list.slice().sort((a, b) => {
          const aAct = (a.status !== 'Ended' && (!a.end_date || String(a.end_date).slice(0, 10) >= todayIsoHr)) ? 1 : 0;
          const bAct = (b.status !== 'Ended' && (!b.end_date || String(b.end_date).slice(0, 10) >= todayIsoHr)) ? 1 : 0;
          if (aAct !== bAct) return bAct - aAct;
          return String(b.start_date || '').localeCompare(String(a.start_date || ''));
        })[0];
      };
      const scopedHrStaff = [];
      const seenHrStaffNames = new Set();
      const seatAllowsStaffFn = (typeof window !== 'undefined' && typeof window.__mfgIsStaffMemberAllowedForSeat === 'function')
        ? window.__mfgIsStaffMemberAllowedForSeat
        : null;
      const allMfgCosInAllowed = (!co || co === 'ALL') && (!allowedCos || RDL_GROUP_COMPANIES.ALL.every(m => allowedCos.includes(m)));
      (recs.staff_members || []).forEach((s, idx) => {
        if (!s || s.voided || s.archived || !seedGuard(s) || !offPred(s, 'staff_members')) return;
        if (seatAllowsStaffFn && !seatAllowsStaffFn(s, SEED)) return;
        const sid = String(s.id || '').trim();
        const sName = String(s.name || '').trim();
        const sn = normHr(sName);
        const linked = (sid && empsByStaffId.get(sid)) || (sn && empsByStaffName.get(sn)) || [];
        if (s._industry && s._industry !== ind && !linked.length && !(s.company && coMatch(s.company, co, allowedCos))) return;
        const inCoScope = s.company
          ? (coMatch(s.company, co, allowedCos) || linked.length > 0)
          : (linked.length > 0 || allMfgCosInAllowed);
        if (!inCoScope) return;
        if (sn) seenHrStaffNames.add(sn);
        const bestEmp = pickBestEmp(linked);
        const coKey = (bestEmp && bestEmp.company) || s.company || co;
        const fq = (fIdxHr && fIdxHr.staff ? (fIdxHr.staff.get(sn) || 0) : 0) + (fIdxHr && fIdxHr.any ? (fIdxHr.any.get(sn) || 0) : 0);
        const pCnt = payCntByStaff.get(sn) || 0;
        const hasAct = Boolean(bestEmp && bestEmp.status !== 'Ended' && (!bestEmp.end_date || String(bestEmp.end_date).slice(0, 10) >= todayIsoHr));
        scopedHrStaff.push({
          id: sid || ('st:' + sName),
          name: sName,
          staff: s,
          emp: bestEmp || {},
          emps: linked,
          coKey,
          _score: fq * 10 + pCnt * 3 + linked.length * 2 + (hasAct ? 20 : 0) + ((s.nssf_no || s.work_permit_expiry || s.id_expiry_date) ? 2 : 0),
          _idx: idx
        });
      });
      allEmpForHr.forEach((e, idx) => {
        const sn = normHr(e.staff);
        if (!sn || seenHrStaffNames.has(sn)) return;
        seenHrStaffNames.add(sn);
        const linked = empsByStaffName.get(sn) || [e];
        const bestEmp = pickBestEmp(linked) || e;
        const fq = (fIdxHr && fIdxHr.staff ? (fIdxHr.staff.get(sn) || 0) : 0) + (fIdxHr && fIdxHr.any ? (fIdxHr.any.get(sn) || 0) : 0);
        const pCnt = payCntByStaff.get(sn) || 0;
        scopedHrStaff.push({
          id: String(e.staff_id || ('emp:' + (e.id || idx))),
          name: String(e.staff || '').trim(),
          staff: {
            id: e.staff_id || '',
            name: e.staff || '',
            father_name: e.father_name || '',
            father_name_ar: e.father_name_ar || '',
            full_name_ar: e.full_name_ar || '',
            mother_name: e.mother_name || '',
            mother_name_ar: e.mother_name_ar || '',
            dob: e.dob || '',
            nationality: e.nationality || '',
            nationality_ar: e.nationality_ar || '',
            company: e.company || '',
            role: e.role || '',
            reference: e.reference || '',
            nssf_no: e.nssf_no || '',
            id_expiry_date: e.id_expiry_date || '',
            work_permit_no: e.work_permit_no || '',
            work_permit_expiry: e.work_permit_expiry || '',
            residency_no: e.residency_no || '',
            residency_expiry: e.residency_expiry || '',
            renewal_status: e.renewal_status || '',
            renewal_receipt_no: e.renewal_receipt_no || '',
            renewal_submitted_date: e.renewal_submitted_date || ''
          },
          emp: bestEmp,
          emps: linked,
          coKey: bestEmp.company || co,
          _score: fq * 10 + pCnt * 3 + linked.length * 2,
          _idx: 100000 + idx
        });
      });
      scopedHrStaff.sort((a, b) => (b._score !== a._score ? b._score - a._score : a._idx - b._idx));
      const hrStaffCandidates = scopedHrStaff;
      const hrStaffById = new Map();
      hrStaffCandidates.forEach(c => { hrStaffById.set(String(c.id), c); });

      _cachedCoKey = sig;
      _cachedCtxData = {
        ind,
        allowedCos,
        hasEmptyAllowedCos,
        recs,
        coaAccounts: getCoaAccountsForInd(ind),
        domainTerms: getDomainRdlTerms(ind),
        salesAll, expAll, payAll, attAll, rmAll, apRmLegsAll, fuelAll, dieselAdjAll, dieselClosing, dieselStationAlloc, prodAll: [],
        receiptLedgerAll, arLedgerAll, settlementLedgerAll, apRmLedgerAll, vatPaidAll,
        extAll, loanAll, loanSetAll, convAll, commPaidAll, trdBankXferAll,
        customers, products, sites, suppliers, categories, staff, equipTypes, equipments, drivers,
        invoiceList, invMap, ticketCandidates, ticketById, receiptCandidates, receiptById,
        hrStaffCandidates, hrStaffById
      };
    }

    const d = _cachedCtxData;
    const hitInv = rdl.params.invoiceNo ? d.invoiceList.find(g => {
      const q = String(rdl.params.invoiceNo).trim().toLowerCase();
      return String(g.key || '').toLowerCase() === q
        || String(g.invoice_no || '').toLowerCase() === q
        || String(g.vat_inv || '').toLowerCase() === q
        || (g.seq_no && String(g.seq_no).toLowerCase() === q);
    }) : null;
    if (hitInv) {
      rdl.params.invoiceNo = hitInv.key;
    } else if (!rdl.params.invoiceNo || !d.invMap.has(String(rdl.params.invoiceNo))) {
      const pref = d.invoiceList.find(x => x.key === '2738') || d.invoiceList[0];
      rdl.params.invoiceNo = pref ? pref.key : '';
    }
    if (!rdl.params.ticketId || !d.ticketById.has(String(rdl.params.ticketId))) {
      rdl.params.ticketId = d.ticketCandidates[0] ? String(d.ticketCandidates[0].id || d.ticketCandidates[0].ticket_no) : '';
    }
    if (!rdl.params.receiptId || !d.receiptById.has(String(rdl.params.receiptId))) {
      rdl.params.receiptId = d.receiptCandidates[0] ? String(d.receiptCandidates[0].id) : '';
    }
    const hasBatchTargets = Array.isArray(rdl.params.hrBatchTargets) && rdl.params.hrBatchTargets.length >= 1;
    if (!hasBatchTargets && (!rdl.params.hrStaff || !d.hrStaffById.has(String(rdl.params.hrStaff)))) {
      const crossSingle = (rdl.params.hrStaff || rdl.params.hrEmp)
        ? resolve28BatchEntries(Object.assign({ co, seed: typeof window !== 'undefined' ? window.MFG_SEED : null }, d), [{ staffId: rdl.params.hrStaff || '', empId: rdl.params.hrEmp || '' }])
        : [];
      if (crossSingle.length) {
        if (!rdl.params.hrStaff && crossSingle[0].cand && crossSingle[0].cand.id) {
          rdl.params.hrStaff = String(crossSingle[0].cand.id);
        }
      } else {
        rdl.params.hrStaff = d.hrStaffCandidates[0] ? String(d.hrStaffCandidates[0].id) : '';
        rdl.params.hrEmp = '';
      }
    }
    const allowedBordCos = _resolveBordereauEntityPool(d.ind, co, STATE, d.allowedCos, d.hasEmptyAllowedCos).pool;
    const curBordCo = String(rdl.params.hrBordereauCo || '').trim();
    if (!allowedBordCos.length) {
      rdl.params.hrBordereauCo = '';
    } else if (!curBordCo || !allowedBordCos.some(ac => ac.toLowerCase() === curBordCo.toLowerCase())) {
      const prefCo = allowedBordCos.find(ac => ac.toLowerCase() === String(co || '').toLowerCase());
      rdl.params.hrBordereauCo = prefCo || allowedBordCos[0];
    }

    return {
      rdl, co, basis,
      from: rdl.params.from,
      to: rdl.params.to,
      asof: rdl.params.asof,
      period: STATE.period || 'all',
      dateFrom: STATE.dateFrom || '',
      dateTo: STATE.dateTo || '',
      seed: SEED,
      state: STATE,
      showTaxBreakdown: Boolean(STATE._canSeeTaxBreakdown && STATE.showSalesTaxBreakdown),
      officialScope: Boolean(STATE._officialScopeActive),
      ...d
    };
  }

  function isUntouchedAllStmtWindow(ctx) {
    return (!ctx || !ctx.period || ctx.period === 'all')
      && !(ctx && ctx.rdl && ctx.rdl._dateTouched)
      && !(ctx && (ctx.dateFrom || ctx.dateTo));
  }

  function stmtActiveRange(ctx) {
    if (isUntouchedAllStmtWindow(ctx)) return null;
    const p = (ctx && ctx.rdl && ctx.rdl.params) || {};
    const from = String((ctx && ctx.from) || p.from || '2024-01-01').slice(0, 10);
    const rawTo = String((ctx && ctx.to) || p.to || from).slice(0, 10);
    const to = rawTo < from ? from : rawTo;
    return { from, to };
  }

  function formatStmtWindowLabel(ctx, rows, dateField) {
    const p = (ctx && ctx.rdl && ctx.rdl.params) || {};
    const from = String((ctx && ctx.from) || p.from || '').slice(0, 10);
    const to = String((ctx && ctx.to) || p.to || '').slice(0, 10);
    const isUntouchedAll = isUntouchedAllStmtWindow(ctx);
    if (isUntouchedAll) {
      if (Array.isArray(rows) && rows.length && dateField) {
        let minD = '', maxD = '';
        for (let i = 0; i < rows.length; i++) {
          const d = String((rows[i] && rows[i][dateField]) || '').slice(0, 10);
          if (/^\d{4}-\d{2}-\d{2}$/.test(d)) {
            if (!minD || d < minD) minD = d;
            if (!maxD || d > maxD) maxD = d;
          }
        }
        if (minD && maxD) return `All Periods (${minD} to ${maxD})`;
      }
      return 'All Periods';
    }
    if (from && to) return from === to ? from : `${from} to ${to}`;
    return from || to || 'All Periods';
  }

  function formatStmtWindowHeader(ctx, rows, dateField) {
    const lbl = formatStmtWindowLabel(ctx, rows, dateField);
    return lbl.startsWith('All Periods') ? lbl : `Window ${lbl}`;
  }


  function buildJournalEntries(ctx, upToDate) {
    const capDate = upToDate || (ctx && ctx.rdl && ctx.rdl.params && ctx.rdl.params.to) || _rdlHorizonEnd(ctx);
    if (_cachedCtxData && _cachedCtxData._allJes) {
      return _cachedCtxData._allJes.filter(j => j.date <= capDate);
    }
    const basis = ctx.basis;
    const isMfg = !ctx.ind || ctx.ind === 'Manufacturing';
    const coaList = ctx.coaAccounts || COA_ACCOUNTS;
    const dt = ctx.domainTerms || DOMAIN_RDL_TERMS['Manufacturing'];
    const entries = [];
    let jSeq = 1000;

    // Illustrative opening balances: Demo Company and the public demo sandbox only (see the block below).
    const demoBooks = stmtIsDemo(ctx);
    let curTx = '';
    const coScale = isMfg
      ? (ctx.co === 'ALL' ? 1.85 : (ctx.co === 'WTC' ? 1.0 : (ctx.co === 'BBConstruction' ? 0.55 : 0.30)))
      : (RDL_GROUP_COMPANIES[ctx.co] ? 1.40 : 0.75);
    const openDate = '2020-01-01';
    const acctLookup = new Map(coaList.map(a => [a.code, a]));
    const cashAcctOf = m => (/^(bank|bank transfer|cheque)(?:\s*\/|$)/i.test(String(m || '').trim()) ? '512' : '531');
    const pushJe = (date, ref, source, acctCode, subName, desc, dr, cr) => {
      const a = acctLookup.get(acctCode) || coaList[0];
      entries.push({
        je_no: `JE-${++jSeq}`,
        date,
        tx: curTx || date, // transaction date: the Cash Flow Statement is read on it whatever the basis
        ref: ref || 'OPEN',
        source,
        acct_code: a.code,
        acct_name: a.name,
        acct_cls: a.cls,
        acct_section: a.section,
        normal: a.normal,
        sub_account: subName || 'General',
        description: desc || a.name,
        debit: Number(dr || 0),
        credit: Number(cr || 0)
      });
    };

    // A real company gets no opening line here: these amounts are samples, not anybody's books.
    if (!demoBooks) {
      /* nothing assumed */
    } else if (isMfg) {
      pushJe(openDate, 'OB-001', 'Opening', '215', 'Plant & Mixers', 'Opening Batching Plant & Concrete Pumps', 680000 * coScale, 0);
      pushJe(openDate, 'OB-001', 'Opening', '218', 'Heavy Fleet', 'Opening Transit Mixers & Silo Trucks', 420000 * coScale, 0);
      pushJe(openDate, 'OB-001', 'Opening', '281', 'Accum. Depr.', 'Opening Accumulated Depreciation', 0, 310000 * coScale);
      pushJe(openDate, 'OB-001', 'Opening', '311', 'Plant Silos', 'Opening Cement & Aggregate Stock', 95000 * coScale, 0);
      pushJe(openDate, 'OB-001', 'Opening', '512', 'Fresh USD Bank', 'Opening Bank Working Capital', 145000 * coScale, 0);
      pushJe(openDate, 'OB-001', 'Opening', '531', 'Plant Safe', 'Opening Cash on Hand', 35000 * coScale, 0);
      pushJe(openDate, 'OB-001', 'Opening', '101', 'Bdeir Holding / Partners', 'Subscribed Capital & Paid-in Equity', 0, 850000 * coScale);
      pushJe(openDate, 'OB-001', 'Opening', '165', 'Shareholder Current Account', 'Partner Financing Current Account', 0, 215000 * coScale);
    } else {
      const entSub = ctx.co && ctx.co !== 'ALL' ? ctx.co : 'Operating Portfolio';
      pushJe(openDate, 'OB-001', 'Opening', '215', entSub, 'Opening Fixed Assets & Operating Infrastructure', 680000 * coScale, 0);
      pushJe(openDate, 'OB-001', 'Opening', '218', entSub, 'Opening Vehicles, Equipment & Fit-Out', 420000 * coScale, 0);
      pushJe(openDate, 'OB-001', 'Opening', '281', 'Accum. Depr.', 'Opening Accumulated Depreciation', 0, 310000 * coScale);
      pushJe(openDate, 'OB-001', 'Opening', '311', entSub, 'Opening Operating Stock & Supplies', 95000 * coScale, 0);
      pushJe(openDate, 'OB-001', 'Opening', '512', 'Fresh USD Bank', 'Opening Bank Working Capital', 145000 * coScale, 0);
      pushJe(openDate, 'OB-001', 'Opening', '531', 'Main Safe', 'Opening Cash & Treasury Safe', 35000 * coScale, 0);
      pushJe(openDate, 'OB-001', 'Opening', '101', 'Bdeir Holding / Partners', 'Subscribed Capital & Paid-in Equity', 0, 850000 * coScale);
      pushJe(openDate, 'OB-001', 'Opening', '165', 'Shareholder Current Account', 'Partner Financing Current Account', 0, 215000 * coScale);
    }

    const txOf = (r, d) => { curTx = String((r && (r.date || r.start_date)) || d || '').slice(0, 10) || d; };
    ctx.salesAll.forEach(r => {
      const d = rowDate(r, basis);
      if (!d) return;
      txOf(r, d);
      const tot = isMfg ? Number(r.total_usd || 0) : Math.round(Number(r.total_usd || 0) * 100) / 100;
      const vat = isMfg ? Number(r.vat_usd || 0) : Math.round(Number(r.vat_usd || 0) * 100) / 100;
      const net = isMfg ? (tot - vat) : Math.round((tot - vat) * 100) / 100;
      const paid = isMfg ? Number(r.paid_usd || 0) : Math.round(Number(r.paid_usd || 0) * 100) / 100;
      const ref = r.vat_inv ? `VAT-${r.vat_inv}` : String(r.invoice_no || r.ticket_no || 'SL');
      const cust = r.customer || 'Walk-in Customer';
      const desc = isMfg
        ? `${r.product || 'Material'} · ${fmtNum(r.qty, 1)} m³ · ${r.site || ''}`.trim()
        : `${r.product || dt.rcptDescDef} · ${fmtNum(r.qty, dt.qtyDp)} ${dt.qtyUnit}${r.site ? ' · ' + r.site : ''}`.trim();
      // A recharged cost credits the expense it recovers and scrap credits other income, so neither lands in sales.
      const revCls = isMfg ? (r.rev_class || 'sale') : 'sale';
      const revAcct = revCls === 'recharge'
        ? rechargeExpenseAcct(r.product)
        : (revCls === 'other_income' ? '758' : (/pump|haul|trans/i.test(String(r.product || '')) ? '706' : '701'));
      const recAcct = r.is_barter ? '467' : '411';
      if (tot > 0) {
        pushJe(d, ref, r.is_barter ? 'Barter Sale' : 'Sales', recAcct, cust, desc, tot, 0);
        pushJe(d, ref, r.is_barter ? 'Barter Sale' : 'Sales', revAcct, cust, desc, 0, net);
        if (vat > 0) pushJe(d, ref, 'Sales VAT', '442', 'VAT Collectible (11%)', `Output VAT on ${ref}`, 0, vat);
      } else if (tot < 0) {
        pushJe(d, ref, 'Sales Return', revAcct, cust, desc, Math.abs(net), 0);
        if (vat < 0) pushJe(d, ref, 'Sales Return VAT', '442', 'VAT Collectible (11%)', `Return VAT on ${ref}`, Math.abs(vat), 0);
        pushJe(d, ref, 'Sales Return', recAcct, cust, desc, 0, Math.abs(tot));
      }
      if (!r.is_barter && paid > 0) {
        const cashAcct = cashAcctOf(r.pay_method);
        pushJe(d, `RC-${ref}`, 'Collection', cashAcct, cust, `Receipt against ${ref}`, paid, 0);
        pushJe(d, `RC-${ref}`, 'Collection', '411', cust, `Receipt against ${ref}`, 0, paid);
      } else if (!r.is_barter && paid < 0) {
        const cashAcct = cashAcctOf(r.pay_method);
        pushJe(d, `RC-${ref}`, 'Cash Refund', '411', cust, `Cash return refund ${ref}`, Math.abs(paid), 0);
        pushJe(d, `RC-${ref}`, 'Cash Refund', cashAcct, cust, `Cash return refund ${ref}`, 0, Math.abs(paid));
      }
      // Plant-owner commission earned on this ticket (the same rule and rate as the Sales screens), owed until paid.
      const comm = isMfg ? Math.round(Number(r.commission_usd || 0) * 100) / 100 : 0;
      if (comm > 0) {
        pushJe(d, ref, 'Commission', '6222', 'Plant Owner', `Plant-owner commission · ${r.product || ''}`.trim(), comm, 0);
        pushJe(d, ref, 'Commission', '4619', 'Plant Owner', `Plant-owner commission · ${r.product || ''}`.trim(), 0, comm);
      }
    });

    (ctx.receiptLedgerAll || []).forEach(r => {
      const d = rowDate(r, basis);
      const paid = Number(r.paid_usd || 0);
      const cash = r.cash_usd !== undefined ? Number(r.cash_usd || 0) : paid;
      const disc = r.cash_usd !== undefined ? Number(r.discount_usd || 0) : 0;
      const tot = r2(cash + disc);
      if (!d || (Math.abs(tot) < 0.005 && Math.abs(cash) < 0.005 && Math.abs(disc) < 0.005)) return;
      txOf(r, d);
      const cust = r.customer || 'Customer';
      const ref = String(r.invoice_no || r.ticket_no || 'RCPT');
      // Config and VATConfig are carried balances, not cash (owner 2026-11-18): clearing 467, never Cash 531.
      const clearAcct = /^(VAT)?Config$/.test(String(r.pay_method || '')) ? '467' : cashAcctOf(r.pay_method);
      if (clearAcct === '467') {
        if (tot > 0) {
          pushJe(d, ref, 'Collection', '467', cust, `Customer receipt (${r.pay_method || 'Config'})`, tot, 0);
          pushJe(d, ref, 'Collection', '411', cust, `Customer receipt (${r.pay_method || 'Config'})`, 0, tot);
        } else {
          pushJe(d, ref, 'AR Adjustment', '411', cust, `Customer balance adjustment (${r.pay_method || 'Config'})`, Math.abs(tot), 0);
          pushJe(d, ref, 'AR Adjustment', '467', cust, `Customer balance adjustment (${r.pay_method || 'Config'})`, 0, Math.abs(tot));
        }
        return;
      }
      if (cash > 0.004) pushJe(d, ref, 'Collection', clearAcct, cust, `Customer receipt (${r.pay_method || 'Cash'})`, cash, 0);
      else if (cash < -0.004) pushJe(d, ref, 'AR Adjustment', clearAcct, cust, `Customer balance adjustment (${r.pay_method || 'Cash'})`, 0, Math.abs(cash));
      if (disc > 0.004) pushJe(d, ref, 'Settlement Discount', '709', cust, `Customer settlement discount (${r.pay_method || 'Payment'})`, disc, 0);
      else if (disc < -0.004) pushJe(d, ref, 'Settlement Discount', '709', cust, `Customer discount reversal (${r.pay_method || 'Payment'})`, 0, Math.abs(disc));
      if (tot > 0.004) pushJe(d, ref, 'Collection', '411', cust, `Customer receipt (${r.pay_method || 'Cash'})`, 0, tot);
      else if (tot < -0.004) pushJe(d, ref, 'AR Adjustment', '411', cust, `Customer balance adjustment (${r.pay_method || 'Cash'})`, Math.abs(tot), 0);
    });

    (ctx.apRmLegsAll || ctx.rmAll).forEach(r => {
      const d = rowDate(r, basis);
      if (!d) return;
      const tot = Number(r.total_usd || 0);
      const paid = Number(r.paid_usd || 0);
      if (Math.abs(tot) < 0.005 && Math.abs(paid) < 0.005) return;
      txOf(r, d);
      const sup = r.supplier || (isMfg ? 'Raw Material Supplier' : 'Direct Vendor');
      const ref = String(r.voucher || r.name || 'RM');
      const src = r.leg === 'haulage' ? (isMfg ? 'Raw Transport' : 'Freight / Delivery') : (isMfg ? 'Raw Material' : 'Direct Supply');
      const desc = `${r.material || (isMfg ? 'Raw Material' : 'Supply')} · ${fmtNum(r.qty, 2)} ${r.unit || 't'}`;
      if (tot > 0) {
        pushJe(d, ref, src, '601', sup, desc, tot, 0);
        pushJe(d, ref, src, '401', sup, desc, 0, tot);
      } else if (tot < 0) {
        pushJe(d, ref, `${src} Return`, '401', sup, desc, Math.abs(tot), 0);
        pushJe(d, ref, `${src} Return`, '601', sup, desc, 0, Math.abs(tot));
      }
      if (paid > 0) {
        pushJe(d, `PV-${ref}`, 'Supplier Payment', '401', sup, `Payment on ${ref}`, paid, 0);
        pushJe(d, `PV-${ref}`, 'Supplier Payment', '531', sup, `Payment on ${ref}`, 0, paid);
      } else if (paid < 0) {
        pushJe(d, `PV-${ref}`, 'Supplier Refund', '531', sup, `Refund on ${ref}`, Math.abs(paid), 0);
        pushJe(d, `PV-${ref}`, 'Supplier Refund', '401', sup, `Refund on ${ref}`, 0, Math.abs(paid));
      }
    });

    (ctx.settlementLedgerAll || []).forEach(r => {
      const d = rowDate(r, basis);
      const paid = Number(r.paid_usd || 0);
      const cash = r.cash_usd !== undefined ? Number(r.cash_usd || 0) : paid;
      const disc = r.cash_usd !== undefined ? Number(r.discount_usd || 0) : 0;
      const tot = r2(cash + disc);
      if (!d || (Math.abs(tot) < 0.005 && Math.abs(cash) < 0.005 && Math.abs(disc) < 0.005)) return;
      txOf(r, d);
      const sup = r.supplier || 'Supplier';
      const ref = String(r.voucher || r.name || 'SETL');
      const clearAcct = /^(VAT)?Config$/.test(String(r.pay_method || '')) ? '467' : cashAcctOf(r.pay_method);
      const apAcct = (r.payable_leg === 'capex' && clearAcct !== '467') ? '215' : '401';
      if (clearAcct === '467') {
        if (tot > 0) {
          pushJe(d, ref, 'Supplier Payment', '401', sup, r.material || 'Supplier Settlement', tot, 0);
          pushJe(d, ref, 'Supplier Payment', '467', sup, r.material || 'Supplier Settlement', 0, tot);
        } else {
          pushJe(d, ref, 'AP Adjustment', '467', sup, r.material || 'Supplier Balance Adjustment', Math.abs(tot), 0);
          pushJe(d, ref, 'AP Adjustment', '401', sup, r.material || 'Supplier Balance Adjustment', 0, Math.abs(tot));
        }
        return;
      }
      if (tot > 0.004) pushJe(d, ref, 'Supplier Payment', apAcct, sup, r.material || 'Supplier Settlement', tot, 0);
      else if (tot < -0.004) pushJe(d, ref, 'AP Adjustment', apAcct, sup, r.material || 'Supplier Balance Adjustment', 0, Math.abs(tot));
      if (cash > 0.004) pushJe(d, ref, 'Supplier Payment', clearAcct, sup, r.material || 'Supplier Settlement', 0, cash);
      else if (cash < -0.004) pushJe(d, ref, 'AP Adjustment', clearAcct, sup, r.material || 'Supplier Balance Adjustment', Math.abs(cash), 0);
      if (disc > 0.004) pushJe(d, ref, 'Settlement Discount', '7733', sup, r.material || 'Supplier Settlement Discount', 0, disc);
      else if (disc < -0.004) pushJe(d, ref, 'Settlement Discount', '7733', sup, r.material || 'Supplier Discount Reversal', Math.abs(disc), 0);
    });

    // Diesel drawn from the tank, at the purchase cost of the litres in it (costDieselStock). Only for companies whose
    // diesel purchases this seat may read; for the others total_usd is 0 and their purchases stay on the expense line.
    const dieselTankOf = co => (isMfg ? 'Plant Diesel Tank' : `${co || 'Utility'} Generator Tank`);
    const pushDieselOut = (d, ref, source, tank, desc, amt) => {
      if (Math.abs(amt) < 0.005) return;
      if (amt > 0) {
        pushJe(d, ref, source, '601', tank, desc, amt, 0);
        pushJe(d, ref, source, '311', tank, desc, 0, amt);
      } else {
        pushJe(d, ref, source, '311', tank, desc, -amt, 0);
        pushJe(d, ref, source, '601', tank, desc, 0, -amt);
      }
    };
    ctx.fuelAll.forEach(r => {
      const d = rowDate(r, basis);
      if (!d) return;
      const tot = Number(r.total_usd || 0);
      if (tot <= 0) return;
      txOf(r, d);
      const tank = r.station || dieselTankOf(r.co);
      const ref = String(r.voucher || r.name || 'FUEL');
      const desc = `Diesel ${fmtNum(r.liters, 0)} L · ${r.equip || r.driver || 'Fleet'}`;
      pushDieselOut(d, ref, 'Fuel Log', tank, desc, tot);
    });
    if (isMfg) {
      ctx.salesAll.forEach(r => {
        const amt = Number(r.diesel_cost_usd || 0);
        const d = rowDate(r, basis);
        if (!d || !amt) return;
        txOf(r, d);
        const ref = String(r.invoice_no || r.ticket_no || 'SL');
        pushDieselOut(d, ref, 'Diesel Sold', dieselTankOf(r.co), `Cost of diesel sold ${fmtNum(Math.abs(r.qty), 0)} L · ${r.customer || ''}`.trim(), amt);
      });
      (ctx.dieselAdjAll || []).forEach(r => {
        const amt = Number(r.cost_usd || 0);
        const d = rowDate(r, basis);
        if (!d || !amt) return;
        txOf(r, d);
        pushDieselOut(d, r.ref, 'Tank Count', dieselTankOf(r.co), `${amt > 0 ? 'Diesel shortage' : 'Diesel surplus'} ${fmtNum(Math.abs(r.liters), 0)} L · ${r.kind}`, amt);
      });
    }

    ctx.expAll.forEach(r => {
      const d = rowDate(r, basis);
      if (!d) return;
      const tot = isMfg ? Number(r.total_usd || 0) : Math.round(Number(r.total_usd || 0) * 100) / 100;
      const vat = isMfg ? Number(r.vat_usd || 0) : Math.round(Number(r.vat_usd || 0) * 100) / 100;
      const net = isMfg ? (tot - vat) : Math.round((tot - vat) * 100) / 100;
      const paid = isMfg ? Number(r.paid_usd || 0) : Math.round(Number(r.paid_usd || 0) * 100) / 100;
      if (Math.abs(tot) < 0.005) return;
      txOf(r, d);
      const sup = r.supplier || r.category || 'General Vendor';
      const ref = String(r.voucher_no || r.invoice_no || r.name || 'EXP');
      const cat = String(r.category || '');
      // A bulk diesel purchase goes into the diesel tank stock (311) for a seat that may read the diesel price;
      // it is expensed when drawn (Fuel Log, Diesel Sold, Tank Count above).
      // Capital Expenditures vouchers stay in 622, as the Executive Overview counts them in expenses, so the profit
      // printed here is the profit shown there.
      const expAcct = r.diesel_stock ? '311' : (/maint|spare|repair|tire|oil/i.test(cat) ? '615' : (/raw|cement|sand|agg|fuel|diesel/i.test(cat) ? '601' : '622'));
      const paySrc = r.is_diesel_buy ? 'Fuel Payment' : 'Expense Payment';
      const liabAcct = r.is_barter ? '467' : '401';
      const desc = isMfg ? `${cat} — ${r.description || sup}` : `${cat} · ${r.description || sup}`;
      // Diesel into stock is held on the tank's sub-account, the one the draws are credited to, so it nets per tank.
      const expSub = r.diesel_stock ? dieselTankOf(r.co) : sup;
      if (tot > 0) {
        if (net > 0.0001) pushJe(d, ref, 'Expense', expAcct, expSub, desc, net, 0);
        if (vat > 0.0001) pushJe(d, ref, 'Input VAT', '442', 'VAT Deductible (11%)', `Input VAT on ${ref}`, vat, 0);
        pushJe(d, ref, r.is_barter ? 'Barter Expense' : 'Expense', liabAcct, sup, desc, 0, tot);
      } else {
        pushJe(d, ref, 'Expense Return', liabAcct, sup, desc, Math.abs(tot), 0);
        if (net < -0.0001) pushJe(d, ref, 'Expense Return', expAcct, expSub, desc, 0, Math.abs(net));
        if (vat < -0.0001) pushJe(d, ref, 'Input VAT Return', '442', 'VAT Deductible (11%)', `Input VAT return on ${ref}`, 0, Math.abs(vat));
      }
      // A purchase that lands on an empty or below-zero tank re-prices the litres drawn beyond the stock (costDieselStock).
      if (r.diesel_stock && Number(r.diesel_reval_usd)) {
        pushDieselOut(d, ref, 'Tank Revaluation', dieselTankOf(r.co), `Diesel drawn beyond the tank, re-priced at ${ref}`, Number(r.diesel_reval_usd));
      }
      if (!r.is_barter && paid > 0) {
        const expCashAcct = r.pay_bank ? '512' : '531';
        pushJe(d, `PV-${ref}`, paySrc, liabAcct, sup, `Settlement ${ref}`, paid, 0);
        pushJe(d, `PV-${ref}`, paySrc, expCashAcct, sup, `Settlement ${ref}`, 0, paid);
      } else if (!r.is_barter && paid < 0) {
        const expCashAcct = r.pay_bank ? '512' : '531';
        pushJe(d, `PV-${ref}`, 'Expense Refund', expCashAcct, sup, `Refund ${ref}`, Math.abs(paid), 0);
        pushJe(d, `PV-${ref}`, 'Expense Refund', liabAcct, sup, `Refund ${ref}`, 0, Math.abs(paid));
      }
    });

    // ── Money outside sales and purchases (Manufacturing & Automotive & Heavy Trading) ────────────────────
    const r2j = v => Math.round(v * 100) / 100;
    const GROUP_CO_RE = /^(bdeir holding|wtc|bbconstruction|lions transport|blanca|la una|palms|voile|platinum|korri auto|shacman|properties|4235 company s\.a\.l|insurance company)$/i;
    // Partner and group-company accounts: cash paid out to them or received from them. A Config row is a balance
    // carried in, never cash (467), as on customer and supplier accounts.
    (ctx.extAll || []).forEach(r => {
      const d = rowDate(r, basis);
      if (!d) return;
      txOf(r, d);
      const isGrp = GROUP_CO_RE.test(r.party);
      const acct = isGrp ? '181' : '165';
      const src = r.is_config ? 'Balance Carried In' : (isGrp ? 'Group Company Account' : 'Partner Account');
      const other = r.is_config ? '467' : cashAcctOf(r.pay_method);
      const ref = String(r.name || 'EXT');
      const desc = r.is_out ? (isGrp ? 'Paid to group company' : 'Paid out to partner account') : (isGrp ? 'Received from group company' : 'Paid in by partner account');
      if (r.is_out) {
        pushJe(d, ref, src, acct, r.party, desc, r2j(r.usd), 0);
        pushJe(d, ref, src, other, r.party, desc, 0, r2j(r.usd));
      } else {
        pushJe(d, ref, src, other, r.party, desc, r2j(r.usd), 0);
        pushJe(d, ref, src, acct, r.party, desc, 0, r2j(r.usd));
      }
    });
    // Loans and advances. A loan flagged as an opening balance was owed before the records began: carried in, no cash.
    (ctx.loanAll || []).forEach(r => {
      const d = rowDate(r, basis);
      if (!d) return;
      txOf(r, d);
      const ref = String(r.name || 'LOAN');
      const other = r.opening ? '467' : cashAcctOf(r.pay_method);
      const loanAcct = r.facility_borrows ? '164' : '428';
      const src = r.opening ? 'Balance Carried In' : (r.facility_borrows ? 'Bank Credit Facility' : (r.borrows ? 'Loan Received' : 'Loan Given'));
      if (r.borrows) {
        pushJe(d, ref, src, other, r.party, r.facility_borrows ? 'Facility drawdown' : 'Loan received', r2j(r.usd), 0);
        pushJe(d, ref, src, loanAcct, r.party, r.facility_borrows ? 'Facility drawdown' : 'Loan received', 0, r2j(r.usd));
      } else {
        pushJe(d, ref, src, loanAcct, r.party, r.opening ? 'Loan balance carried in' : 'Loan or advance given', r2j(r.usd), 0);
        pushJe(d, ref, src, other, r.party, r.opening ? 'Loan balance carried in' : 'Loan or advance given', 0, r2j(r.usd));
      }
    });
    (ctx.loanSetAll || []).forEach(r => {
      const d = rowDate(r, basis);
      if (!d) return;
      txOf(r, d);
      const ref = String(r.name || 'BRW');
      const lsCashAcct = cashAcctOf(r.pay_method);
      const loanAcct = r.facility_borrows ? '164' : '428';
      const src = r.facility_borrows ? 'Bank Facility Repayment' : 'Loan Repayment';
      if (r.is_in) {
        pushJe(d, ref, src, lsCashAcct, r.party, 'Repayment received', r2j(r.usd), 0);
        pushJe(d, ref, src, loanAcct, r.party, 'Repayment received', 0, r2j(r.usd));
      } else {
        pushJe(d, ref, src, loanAcct, r.party, 'Repayment paid', r2j(r.usd), 0);
        pushJe(d, ref, src, lsCashAcct, r.party, 'Repayment paid', 0, r2j(r.usd));
      }
    });
    // Currency exchange between drawers or FX differences: only the FX difference hits 766/666.
    (ctx.convAll || []).forEach(r => {
      const d = rowDate(r, basis);
      if (!d) return;
      txOf(r, d);
      const fx = r2j(r.in_usd - r.out_usd);
      if (Math.abs(fx) < 0.005) return;
      const ref = String(r.name || 'CONV');
      const cvCashAcct = cashAcctOf(r.pay_method);
      if (fx > 0) {
        pushJe(d, ref, 'Currency Exchange', cvCashAcct, r.kind, 'Exchange difference, gain', fx, 0);
        pushJe(d, ref, 'Currency Exchange', '766', r.kind, 'Exchange difference, gain', 0, fx);
      } else {
        pushJe(d, ref, 'Currency Exchange', '666', r.kind, 'Exchange difference, loss', -fx, 0);
        pushJe(d, ref, 'Currency Exchange', cvCashAcct, r.kind, 'Exchange difference, loss', 0, -fx);
      }
    });
    (ctx.trdBankXferAll || []).forEach(r => {
      const d = rowDate(r, basis);
      const usd = r2j(Number(r.usd_amount || 0));
      if (!d || usd < 0.005) return;
      txOf(r, d);
      const ref = String(r.name || r.id || 'XFER');
      const c2b = !/bank to cash/i.test(String(r.direction || ''));
      pushJe(d, ref, 'Bank Deposit', c2b ? '512' : '531', r.co || 'Treasury', r.notes || r.direction || 'Cash / Bank transfer', usd, 0);
      pushJe(d, ref, 'Bank Deposit', c2b ? '531' : '512', r.co || 'Treasury', r.notes || r.direction || 'Cash / Bank transfer', 0, usd);
    });
    // Commission paid to the plant owner (Rent in USD; VATRent is the VAT on it; RentConfig is a balance carried in).
    (ctx.commPaidAll || []).forEach(r => {
      const d = rowDate(r, basis);
      if (!d) return;
      txOf(r, d);
      const ref = String(r.name || 'RENT');
      const amt = r2j(Math.abs(r.usd));
      const dr = r.method === 'VATRent' ? '442' : '4619';
      const cr = r.method === 'RentConfig' ? '467' : '531';
      const src = r.method === 'RentConfig' ? 'Balance Carried In' : 'Commission Paid';
      const desc = r.method === 'VATRent' ? 'VAT on plant-owner commission' : 'Plant-owner commission paid';
      if (r.usd > 0) {
        pushJe(d, ref, src, dr, r.party, desc, amt, 0);
        pushJe(d, ref, src, cr, r.party, desc, 0, amt);
      } else {
        pushJe(d, ref, src, cr, r.party, desc, amt, 0);
        pushJe(d, ref, src, dr, r.party, desc, 0, amt);
      }
    });

    ctx.payAll.forEach(r => {
      const d = rowDate(r, basis);
      if (!d) return;
      txOf(r, d);
      const netPay = Number(r.net_usd || r.total_usd || 0);
      const paid = Number(r.paid_usd || 0);
      const emp = r.staff || 'Employee';
      const ref = String(r.voucher || r.name || `PAY-${d.slice(0, 7)}`);
      const desc = `${r.type || 'Payroll'} · ${r.role || 'Staff'}`;
      const payCashAcct = cashAcctOf(r.pay_method || r.type);
      if (Math.abs(netPay) < 0.005 && Math.abs(paid) < 0.005) return;
      if (netPay > 0.004) {
        pushJe(d, ref, 'Payroll', '641', emp, desc, netPay, 0);
        pushJe(d, ref, 'Payroll', '421', emp, desc, 0, netPay);
      } else if (netPay < -0.004) {
        const back = -netPay;
        pushJe(d, ref, 'Payroll', '421', emp, desc, back, 0);
        pushJe(d, ref, 'Payroll', '641', emp, desc, 0, back);
      }
      if (paid > 0.004) {
        pushJe(d, `PY-${ref}`, 'Salary Payout', '421', emp, `Disbursement ${ref}`, paid, 0);
        pushJe(d, `PY-${ref}`, 'Salary Payout', payCashAcct, supOrEmp(emp), `Disbursement ${ref}`, 0, paid);
      } else if (paid < -0.004) {
        const retCash = -paid;
        pushJe(d, `PY-${ref}`, 'Salary Payout', payCashAcct, supOrEmp(emp), `Returned ${ref}`, retCash, 0);
        pushJe(d, `PY-${ref}`, 'Salary Payout', '421', emp, `Returned ${ref}`, 0, retCash);
      }
    });

    function supOrEmp(x) { return x || 'Employee'; }
    if (_cachedCtxData) _cachedCtxData._allJes = entries;
    return entries.filter(j => j.date <= capDate);
  }


  function getParamComboConfig(k, ctx) {
    const p = ctx.rdl.params;
    const makeSimpleList = (list, allLabel, metaTag) => {
      const opts = [];
      if (allLabel) {
        opts.push({
          value: 'ALL',
          code: 'ALL',
          main: allLabel,
          meta: 'All records',
          label: allLabel,
          q: `all ${allLabel}`.toLowerCase()
        });
      }
      list.forEach(v => {
        const s = String(v);
        opts.push({
          value: s,
          code: '',
          main: s,
          meta: metaTag || '',
          label: s,
          q: s.toLowerCase()
        });
      });
      return opts;
    };

    if (k === 'account') {
      const coaList = ctx.coaAccounts || COA_ACCOUNTS;
      const jes = ctx._allJes || buildJournalEntries(ctx, '9999-12-31');
      const acctFreq = new Map();
      jes.forEach(j => {
        const ac = j && (j.acct_code || j.acct);
        if (ac) acctFreq.set(String(ac), (acctFreq.get(String(ac)) || 0) + 1);
      });
      const rankedCoa = coaList.slice().sort((a, b) => (acctFreq.get(String(b.code)) || 0) - (acctFreq.get(String(a.code)) || 0));
      const opts = [{
        value: 'ALL',
        code: 'ALL',
        main: `All Accounts (${coaList.length})`,
        meta: 'Classes 1-7',
        label: `All Accounts (${coaList.length})`,
        q: 'all accounts coa'
      }];
      rankedCoa.forEach(a => {
        opts.push({
          value: a.code,
          code: a.code,
          main: a.name,
          meta: a.section,
          label: `${a.code} · ${a.name}`,
          q: `${a.code} ${a.name} ${a.cls} ${a.section}`.toLowerCase()
        });
      });
      return { label: 'Account', wide: true, placeholder: 'Search account code or name…', badge: `${coaList.length} accounts`, options: opts };
    }
    if (k === 'subAccount') {
      const _rdlCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
      const fIdx = typeof window !== 'undefined' && typeof window.MFG_FREQ === 'function' ? window.MFG_FREQ() : null;
      const combinedPool = [...new Set([...ctx.customers, ...ctx.suppliers])].sort((a, b) => {
        const fa = fIdx && fIdx.any ? (fIdx.any.get(a.toLowerCase()) || 0) : 0;
        const fb = fIdx && fIdx.any ? (fIdx.any.get(b.toLowerCase()) || 0) : 0;
        return fb - fa;
      });
      const subPool = p.account === '411' ? ctx.customers : (p.account === '401' ? ctx.suppliers : (p.account === '421' ? ctx.staff : combinedPool));
      return { label: 'Sub-account(s)', wide: false, placeholder: 'Search counterparty name…', badge: `${fmtNum(subPool.length)} parties`, options: makeSimpleList(subPool, `All Sub-accounts (${subPool.length})`, 'Sub-account') };
    }
    if (k === 'customer') {
      return { label: 'Customer', wide: false, placeholder: 'Search customer name…', badge: `${fmtNum(ctx.customers.length)} customers`, options: makeSimpleList(ctx.customers, `All Customers (${ctx.customers.length})`, 'Customer') };
    }
    if (k === 'product') {
      return { label: 'Product', wide: false, placeholder: 'Search product or grade…', badge: `${fmtNum(ctx.products.length)} products`, options: makeSimpleList(ctx.products, `All Products (${ctx.products.length})`, 'Product') };
    }
    if (k === 'site') {
      return { label: 'Site', wide: false, placeholder: 'Search site…', badge: `${fmtNum(ctx.sites.length)} sites`, options: makeSimpleList(ctx.sites, `All Sites (${ctx.sites.length})`, 'Site') };
    }
    if (k === 'supplier') {
      return { label: 'Supplier', wide: false, placeholder: 'Search supplier…', badge: `${fmtNum(ctx.suppliers.length)} suppliers`, options: makeSimpleList(ctx.suppliers, `All Suppliers (${ctx.suppliers.length})`, 'Supplier') };
    }
    if (k === 'category') {
      return { label: 'Category', wide: false, placeholder: 'Search expense category…', badge: `${fmtNum(ctx.categories.length)} categories`, options: makeSimpleList(ctx.categories, `All Categories (${ctx.categories.length})`, 'Category') };
    }
    if (k === 'staff') {
      return { label: 'Staff member', wide: false, placeholder: 'Search employee name…', badge: `${fmtNum(ctx.staff.length)} staff`, options: makeSimpleList(ctx.staff, `All Staff (${ctx.staff.length})`, 'Staff') };
    }
    if (k === 'equipType') {
      return { label: 'Equipment type', wide: false, placeholder: 'Search equipment type…', badge: `${fmtNum(ctx.equipTypes.length)} types`, options: makeSimpleList(ctx.equipTypes, 'All Types', 'Type') };
    }
    if (k === 'equipment') {
      return { label: 'Equipment', wide: false, placeholder: 'Search truck or machine…', badge: `${fmtNum(ctx.equipments.length)} units`, options: makeSimpleList(ctx.equipments, `All Equipment (${ctx.equipments.length})`, 'Unit') };
    }
    if (k === 'driver') {
      return { label: 'Driver', wide: false, placeholder: 'Search driver name…', badge: `${fmtNum(ctx.drivers.length)} drivers`, options: makeSimpleList(ctx.drivers, `All Drivers (${ctx.drivers.length})`, 'Driver') };
    }
    if (k === 'year') {
      const yrs = ['ALL', '2026', '2025', '2024', '2023', '2022', '2021', '2020'];
      const opts = yrs.map(y => ({
        value: y,
        code: y === 'ALL' ? 'ALL' : y,
        main: y === 'ALL' ? 'All Years' : `FY ${y}`,
        meta: '',
        label: y === 'ALL' ? 'All Years' : y,
        q: y === 'ALL' ? 'all years' : y
      }));
      return { label: 'Year', wide: false, placeholder: 'Select year…', badge: '', options: opts };
    }
    if (k === 'month') {
      const mos = [
        ['ALL', 'All Months'], ['01', '01 - Jan'], ['02', '02 - Feb'], ['03', '03 - Mar'],
        ['04', '04 - Apr'], ['05', '05 - May'], ['06', '06 - Jun'], ['07', '07 - Jul'],
        ['08', '08 - Aug'], ['09', '09 - Sep'], ['10', '10 - Oct'], ['11', '11 - Nov'], ['12', '12 - Dec']
      ];
      const opts = mos.map(([v, l]) => ({
        value: v,
        code: v,
        main: l,
        meta: '',
        label: l,
        q: `${v} ${l}`.toLowerCase()
      }));
      return { label: 'Month', wide: false, placeholder: 'Select month…', badge: '', options: opts };
    }
    if (k === 'invoiceNo') {
      const dt = ctx.domainTerms || DOMAIN_RDL_TERMS['Manufacturing'];
      const opts = ctx.invoiceList.map(g => {
        const invNo = String(g.vat_inv || g.invoice_no);
        const cust = g.customer || '-';
        const lds = `${g.loads} ${g.loads === 1 ? dt.txSingular : dt.txPlural}`;
        return {
          value: String(g.key),
          code: `#${invNo}`,
          main: cust,
          meta: `${g.date || ''} · ${lds} · ${fmtUsd(g.total)}`,
          label: `#${invNo} · ${cust} · ${lds} (${fmtUsd(g.total)})`,
          q: `${invNo} ${cust} ${g.site || ''} ${g.date || ''} ${g.total || ''}`.toLowerCase()
        };
      });
      return { label: 'VAT Invoice No', wide: true, steppable: true, placeholder: 'Search customer name, invoice # or date…', badge: `${fmtNum(opts.length)} invoices`, options: opts };
    }
    if (k === 'ticketId') {
      const dt = ctx.domainTerms || DOMAIN_RDL_TERMS['Manufacturing'];
      if (!ctx._ticketComboOpts) {
        ctx._ticketComboOpts = ctx.ticketCandidates.map(t => {
          const tid = String(t.id || t.ticket_no);
          const tno = String(t.ticket_no || t.invoice_no || tid);
          const d = rowDate(t, ctx.basis);
          const cust = t.customer || '-';
          const vol = `${fmtNum(t.qty, dt.qtyDp)} ${dt.qtyUnit}`;
          return {
            value: tid,
            code: `#${tno}`,
            main: cust,
            meta: `${d} · ${t.product || ''} · ${vol} · ${fmtUsd(t.total_usd)}`,
            label: `#${tno} · ${cust} · ${d} · ${vol}`,
            q: `${tno} ${cust} ${d} ${t.site || ''} ${t.product || ''} ${t.truck || ''} ${t.driver || ''}`.toLowerCase()
          };
        });
      }
      return { label: dt.doc21Label, wide: true, steppable: true, placeholder: 'Search customer name, ref #, location or date…', badge: `${fmtNum(ctx._ticketComboOpts.length)} records`, options: ctx._ticketComboOpts };
    }
    if (k === 'receiptId') {
      const canBooksCombo = _rdlSeatLens(ctx).books;
      ctx._receiptComboOpts = ctx.receiptCandidates.map(r => {
        const rid = String(r.id);
        const vno = `RC-${r.invoice_no || r.ticket_no || rid.slice(-4)}`;
        const d = rowDate(r, ctx.basis);
        const cust = r.customer || '—';
        const amt = canBooksCombo ? fmtUsd(r.paid_usd) : 'Restricted';
        return {
          value: rid,
          code: vno,
          main: cust,
          meta: `${d} · ${r.pay_method || 'Cash'} · ${amt}`,
          label: `${vno} · ${cust} · ${d} · ${amt}`,
          q: `${vno} ${r.invoice_no || ''} ${cust} ${d} ${r.pay_method || ''} ${canBooksCombo ? amt : ''}`.toLowerCase()
        };
      });
      return { label: 'Receipt Voucher', wide: true, steppable: true, placeholder: 'Search customer name, voucher #, date or amount…', badge: `${fmtNum(ctx._receiptComboOpts.length)} vouchers`, options: ctx._receiptComboOpts };
    }
    if (k === 'hrStaff') {
      if (!ctx._hrStaffComboOpts) {
        ctx._hrStaffComboOpts = (ctx.hrStaffCandidates || []).map(c => {
          const st = c.staff || {};
          const emp = c.emp || {};
          const roleLbl = emp.role || st.role || 'Staff';
          const coLbl = (emp.company || c.coKey || '').trim();
          const nssfTag = st.nssf_no ? ` · NSSF ${st.nssf_no}` : '';
          return {
            value: String(c.id),
            code: String(st.id || c.id).slice(0, 12),
            main: c.name || '-',
            meta: `${roleLbl}${coLbl ? ' · ' + coLbl : ''}${nssfTag}`,
            label: `${c.name || '-'} · ${roleLbl}${coLbl ? ' (' + coLbl + ')' : ''}`,
            q: `${c.id} ${c.name || ''} ${st.full_name_ar || ''} ${st.father_name || ''} ${st.father_name_ar || ''} ${st.mother_name || ''} ${st.mother_name_ar || ''} ${st.nationality || ''} ${st.nationality_ar || ''} ${st.reference || ''} ${st.nssf_no || ''} ${st.work_permit_no || ''} ${st.residency_no || ''} ${roleLbl} ${coLbl}`.toLowerCase()
          };
        });
      }
      return { label: 'Employee', wide: true, steppable: true, placeholder: 'Search staff, NSSF #, ID or permit…', badge: `${fmtNum(ctx._hrStaffComboOpts.length)} staff`, options: ctx._hrStaffComboOpts };
    }
    if (k === 'trdShareholder') {
      const lSh = _rdlSeatLens(ctx);
      if (!(lSh && lSh.books && lSh.partnerSplits)) return null;
      const coKey25 = (ctx.co && ['Korri Auto', 'Shacman', 'Trading Group'].includes(ctx.co)) ? ctx.co : 'Trading Group';
      const trd25Scope = coKey25 === 'Korri Auto' ? 'korriauto' : (coKey25 === 'Shacman' ? 'shacman' : 'industry:Automotive & Heavy Trading');
      const trdOp = (typeof window !== 'undefined' && window.MFG_TRADING && typeof window.MFG_TRADING.computeTradingOperations === 'function')
        ? window.MFG_TRADING.computeTradingOperations({ ignoreSearch: true, ignorePeriod: true, company: trd25Scope })
        : null;
      const pRows = (trdOp && Array.isArray(trdOp.partnerRows)) ? trdOp.partnerRows : [];
      const shMap = new Map();
      pRows.forEach(r => {
        if (!r || !r.shareholder) return;
        const sh = String(r.shareholder).trim();
        if (!sh) return;
        const kLow = sh.toLowerCase();
        const cur = shMap.get(kLow) || { name: sh, lines: 0, entities: [], netBal: 0 };
        cur.lines += Number(r.soa_lines || 0);
        cur.netBal = Math.round((cur.netBal + Number(r.settlement_balance_usd || 0)) * 100) / 100;
        if (r.company && !cur.entities.includes(r.company)) cur.entities.push(r.company);
        shMap.set(kLow, cur);
      });
      const rankedSh = Array.from(shMap.values()).sort((a, b) => (b.lines - a.lines) || (Math.abs(b.netBal) - Math.abs(a.netBal)));
      const opts = [{
        value: 'ALL',
        code: 'ALL',
        main: `All Shareholders (${rankedSh.length})`,
        meta: 'Full Statement 25',
        label: 'All Shareholders (Register)',
        q: 'all shareholders register full statement 25'
      }];
      rankedSh.forEach(item => {
        const netTag = `${item.netBal >= 0 ? '+' : '-'}${fmtUsd(Math.abs(item.netBal), 2)}`;
        opts.push({
          value: item.name,
          code: '4515',
          main: item.name,
          meta: `${item.entities.join(' + ')} · ${fmtNum(item.lines, 0)} lines · ${netTag}`,
          label: `${item.name} (${netTag})`,
          q: `${item.name} ${item.entities.join(' ')} 4515 ${item.lines} ${netTag}`.toLowerCase()
        });
      });
      return {
        label: 'Shareholder (GL 4515)',
        wide: true,
        placeholder: 'Filter single shareholder settlement & SOA...',
        badge: `${fmtNum(rankedSh.length, 0)} shareholders`,
        options: opts
      };
    }
    return null;
  }

  function _normStmt16Leg(rawLeg) {
    const s = String(rawLeg || '').trim().toLowerCase();
    if (!s || s === 'all') return 'ALL';
    if (s === 'material' || s === 'quarry' || s === 'oem' || s === 'direct') return 'material';
    if (s === 'transport' || s === 'transportation' || s === 'haulage' || s === 'freight') return 'transport';
    if (s === 'expenses' || s === 'expense' || s === 'overhead') return 'expenses';
    return 'ALL';
  }

  function renderParamBarHtml(meta, ctx) {
    const p = ctx.rdl.params;
    const controls = [];

    meta.params.forEach(k => {
      if (k === 'leg') {
        const curLeg = _normStmt16Leg(p.leg);
        const legOpts = [
          ['ALL', 'All'],
          ['material', 'Material'],
          ['transport', 'Transport'],
          ['expenses', 'Expenses']
        ];
        controls.push(`
          <div class="rdl-p-item rdl-p-seg" data-rdl-leg-group="1">
            <div class="rdl-p-hdr"><span class="rdl-p-lbl">Leg</span></div>
            <div class="rdl-seg" role="group" aria-label="Payable leg filter">
              ${legOpts.map(([lv, ll]) => `<button type="button" class="rdl-seg-btn ${curLeg === lv ? 'active' : ''}" data-rdl-leg="${lv}" aria-pressed="${curLeg === lv ? 'true' : 'false'}">${ll}</button>`).join('')}
            </div>
          </div>
        `);
      } else if (k === 'asof') {
        controls.push(`
          <label class="rdl-p-item rdl-p-date">
            <div class="rdl-p-hdr"><span class="rdl-p-lbl">As at Date</span></div>
            <input type="date" class="rdl-date-input" data-rdl-param="asof" value="${esc(p.asof)}" />
          </label>
        `);
      } else if (k === 'from') {
        controls.push(`
          <label class="rdl-p-item rdl-p-date">
            <div class="rdl-p-hdr"><span class="rdl-p-lbl">From Date</span></div>
            <input type="date" class="rdl-date-input" data-rdl-param="from" value="${esc(p.from)}" />
          </label>
        `);
      } else if (k === 'to') {
        controls.push(`
          <label class="rdl-p-item rdl-p-date">
            <div class="rdl-p-hdr"><span class="rdl-p-lbl">To Date</span></div>
            <input type="date" class="rdl-date-input" data-rdl-param="to" value="${esc(p.to)}" />
          </label>
        `);
      } else if (k === 'period') {
        controls.push(`
          <div class="rdl-p-item rdl-p-seg">
            <div class="rdl-p-hdr"><span class="rdl-p-lbl">Columns by</span></div>
            <div class="rdl-seg">
              ${['Month', 'Quarter', 'Year'].map(m => `<button type="button" class="rdl-seg-btn ${p.period === m ? 'active' : ''}" data-rdl-period="${m}">${m}</button>`).join('')}
            </div>
          </div>
        `);
      } else {
        if (meta.id === '28' && k === 'hrStaff' && (p.hrPackMode || 'both') === 'bordereau') return;
        const cfg = getParamComboConfig(k, ctx);
        if (!cfg) return;
        const curVal = String(p[k] !== undefined ? p[k] : '');
        const activeOpt = cfg.options.find(o => String(o.value) === curVal) || cfg.options[0] || { value: '', label: '' };
        const hasAll = cfg.options[0] && cfg.options[0].value === 'ALL';
        const isFiltered = hasAll && activeOpt.value !== 'ALL';
        controls.push(`
          <div class="rdl-p-item ${cfg.wide ? 'rdl-p-wide' : ''} ${isFiltered ? 'is-filtered' : ''}">
            <div class="rdl-p-hdr">
              <span class="rdl-p-lbl">${esc(cfg.label)}</span>
              ${cfg.badge ? `<span class="rdl-p-cnt">${esc(cfg.badge)}</span>` : ''}
            </div>
            <div class="rdl-combo-row">
              <div class="rdl-combo" data-combo-wrap="${esc(k)}">
                <span class="rdl-combo-ico" aria-hidden="true">
                  <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="6.8" cy="6.8" r="4.8"/><line x1="10.4" y1="10.4" x2="14" y2="14"/></svg>
                </span>
                <input type="text"
                  class="rdl-combo-input"
                  data-rdl-param="${esc(k)}"
                  data-raw-value="${esc(activeOpt.value)}"
                  data-display-label="${esc(activeOpt.label)}"
                  value="${esc(activeOpt.label)}"
                  placeholder="${esc(cfg.placeholder)}"
                  aria-label="${esc(cfg.label)} search"
                  autocomplete="off"
                  spellcheck="false" />
                <button type="button" class="rdl-combo-clear" data-combo-clear="${esc(k)}" aria-label="${hasAll ? 'Clear search or reset to All' : 'Clear search text'}">×</button>
                <button type="button" class="rdl-combo-caret" data-combo-caret="${esc(k)}" tabindex="-1" aria-label="Open options">
                  <svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="2.5 4.5 6 8 9.5 4.5"/></svg>
                </button>
                <div class="rdl-combo-menu" data-combo-menu="${esc(k)}" role="listbox" hidden></div>
              </div>
              ${cfg.steppable ? `
                <div class="rdl-doc-stepper" role="group" aria-label="Step through records">
                  <button type="button" class="rdl-step-btn" data-rdl-step="${esc(k)}" data-step-dir="-1" aria-label="Previous record">‹</button>
                  <button type="button" class="rdl-step-btn" data-rdl-step="${esc(k)}" data-step-dir="1" aria-label="Next record">›</button>
                </div>
              ` : ''}
            </div>
          </div>
        `);
      }
    });

    return `
      <div class="rdl-param-bar ${ctx.rdl.paramsOpen ? '' : 'collapsed'}" id="rdlParamBar">
        <div class="rdl-param-fields">
          ${controls.join('')}
          <div class="rdl-param-actions">
            <button type="button" class="rdl-view-btn" id="rdlViewReportBtn">View report</button>
            <button type="button" class="rdl-reset-btn" id="rdlResetParamsBtn" aria-label="Reset report parameters to defaults">Reset</button>
          </div>
        ${meta.id === '28' ? `
          <div class="rdl-param-group">
            <label class="rdl-param-lbl">Pack Sections</label>
            <div class="rdl-seg" role="group" aria-label="HR print pack sections">
              ${[['both', 'Contract + NSSF'], ['contract', 'Contract Only'], ['nssf', 'NSSF Only'], ['bordereau', 'Company R3 / Bordereau']].map(([mv, ml]) => `<button type="button" class="rdl-seg-btn ${(p.hrPackMode || 'both') === mv ? 'active' : ''}" data-hr-pack-mode="${mv}">${ml}</button>`).join('')}
            </div>
          </div>
          ${(p.hrPackMode || 'both') === 'bordereau' ? (() => {
            const bordScope = _resolveBordereauEntityPool(ctx.ind, ctx.co, ctx.state, ctx.allowedCos, ctx.hasEmptyAllowedCos);
            const bordCos = bordScope.pool;
            const effBordCo = bordCos.find(c => c.toLowerCase() === String(p.hrBordereauCo || '').toLowerCase()) || bordCos[0] || '';
            const bordYears = _collectBordereauYears(ctx, effBordCo || ctx.co);
            const effBordYear = bordYears.includes(String(p.hrBordereauYear || '')) ? String(p.hrBordereauYear) : bordYears[0];
            const effBordPer = ['annual', 'Q1', 'Q2', 'Q3', 'Q4'].includes(String(p.hrBordereauPeriod || '')) ? String(p.hrBordereauPeriod) : 'annual';
            return `
              <div class="rdl-param-group">
                <label class="rdl-param-lbl" for="hrBordereauCoSel">Legal Entity</label>
                <select class="rdl-select rdl-date-input" id="hrBordereauCoSel" data-hr-bordereau-param="hrBordereauCo"${bordCos.length ? '' : ' disabled'}>
                  ${bordCos.length ? bordCos.map(c => `<option value="${esc(c)}" data-no-i18n="1" ${c === effBordCo ? 'selected' : ''}>${esc(c)}</option>`).join('') : '<option value="">No Permitted Entity</option>'}
                </select>
              </div>
              <div class="rdl-param-group">
                <label class="rdl-param-lbl" for="hrBordereauYearSel">Declaration Year</label>
                <select class="rdl-select rdl-date-input" id="hrBordereauYearSel" data-hr-bordereau-param="hrBordereauYear">
                  ${bordYears.map(y => `<option value="${esc(y)}" data-no-i18n="1" ${y === effBordYear ? 'selected' : ''}>${esc(y)}</option>`).join('')}
                </select>
              </div>
              <div class="rdl-param-group">
                <label class="rdl-param-lbl">Declaration Period</label>
                <div class="rdl-seg" role="group" aria-label="Declaration Period">
                  ${[['annual', 'Annual'], ['Q1', 'Q1'], ['Q2', 'Q2'], ['Q3', 'Q3'], ['Q4', 'Q4']].map(([pv, pl]) => `<button type="button" class="rdl-seg-btn ${effBordPer === pv ? 'active' : ''}" data-hr-bordereau-period="${pv}">${pl}</button>`).join('')}
                </div>
              </div>
              <div class="rdl-param-group">
                <button type="button" class="rdl-view-btn" id="hrBordereauCsvBtn">Export CNSS Bordereau CSV</button>
              </div>
            `;
          })() : ''}
          <div class="rdl-param-group">
            <label class="rdl-param-lbl">Language Layout</label>
            <div class="rdl-seg" role="group" aria-label="HR print pack language layout">
              ${[['bi', 'AR + FR'], ['ar', 'عربي RTL'], ['fr', 'Français']].map(([lv, ll]) => `<button type="button" class="rdl-seg-btn ${(p.hrPackLang || 'bi') === lv ? 'active' : ''}" data-hr-pack-lang="${lv}">${ll}</button>`).join('')}
            </div>
          </div>
        ` : ''}
        </div>
      </div>
    `;
  }


  function render01DailyOps(meta, ctx) {
    const p = ctx.rdl.params;
    const isMfg = !ctx.ind || ctx.ind === 'Manufacturing';
    const dt = ctx.domainTerms || DOMAIN_RDL_TERMS['Manufacturing'];
    const sales = ctx.salesAll.filter(r => inWindow(rowDate(r, ctx.basis), p.from, p.to));
    const rcpts = (ctx.receiptLedgerAll || []).filter(r => inWindow(rowDate(r, ctx.basis), p.from, p.to));
    const exps = ctx.expAll.filter(r => inWindow(rowDate(r, ctx.basis), p.from, p.to));
    const rms = ctx.rmAll.filter(r => inWindow(rowDate(r, ctx.basis), p.from, p.to));
    const fuels = ctx.fuelAll.filter(r => inWindow(rowDate(r, ctx.basis), p.from, p.to));

    const totM3 = sales.reduce((s, r) => s + Number(r.qty || 0), 0);
    const totRev = sales.reduce((s, r) => s + Number(r.total_usd || 0), 0);
    const totPaid = sales.reduce((s, r) => s + Number(r.paid_usd || 0), 0) + rcpts.reduce((s, r) => s + Number(r.cash_usd !== undefined ? r.cash_usd : (r.paid_usd || 0)), 0);
    const totExp = exps.reduce((s, r) => s + Number(r.total_usd || 0), 0) + rms.reduce((s, r) => s + Number(r.total_usd || 0), 0);
    const totLiters = fuels.reduce((s, r) => s + Number(r.liters || 0), 0);

    // Group by Product
    const byProd = new Map();
    sales.forEach(r => {
      const k = r.product || (isMfg ? 'Material' : dt.rcptDescDef);
      const g = byProd.get(k) || { product: k, loads: 0, m3: 0, rev: 0, paid: 0, bal: 0 };
      if (!r.is_return) g.loads += 1;
      g.m3 += Number(r.qty || 0);
      g.rev += Number(r.total_usd || 0);
      g.paid += Number(r.paid_usd || 0);
      g.bal += Number(r.balance_usd || 0);
      byProd.set(k, g);
    });
    const prodRows = [...byProd.values()].sort((a, b) => b.rev - a.rev);

    // Group by Date (most recent 25 operating days in window)
    const byDay = new Map();
    sales.forEach(r => {
      const d = rowDate(r, ctx.basis);
      const g = byDay.get(d) || { date: d, loads: 0, m3: 0, sales: 0, collected: 0, exp: 0, rm: 0, fuelL: 0 };
      if (!r.is_return) g.loads += 1;
      g.m3 += Number(r.qty || 0);
      g.sales += Number(r.total_usd || 0);
      g.collected += Number(r.paid_usd || 0);
      byDay.set(d, g);
    });
    rcpts.forEach(r => {
      const d = rowDate(r, ctx.basis);
      const g = byDay.get(d) || { date: d, loads: 0, m3: 0, sales: 0, collected: 0, exp: 0, rm: 0, fuelL: 0 };
      g.collected += Number(r.cash_usd !== undefined ? r.cash_usd : (r.paid_usd || 0));
      byDay.set(d, g);
    });
    exps.forEach(r => {
      const d = rowDate(r, ctx.basis);
      const g = byDay.get(d) || { date: d, loads: 0, m3: 0, sales: 0, collected: 0, exp: 0, rm: 0, fuelL: 0 };
      g.exp += Number(r.total_usd || 0);
      byDay.set(d, g);
    });
    rms.forEach(r => {
      const d = rowDate(r, ctx.basis);
      const g = byDay.get(d) || { date: d, loads: 0, m3: 0, sales: 0, collected: 0, exp: 0, rm: 0, fuelL: 0 };
      g.rm += Number(r.total_usd || 0);
      byDay.set(d, g);
    });
    fuels.forEach(r => {
      const d = rowDate(r, ctx.basis);
      const g = byDay.get(d) || { date: d, loads: 0, m3: 0, sales: 0, collected: 0, exp: 0, rm: 0, fuelL: 0 };
      g.fuelL += Number(r.liters || 0);
      byDay.set(d, g);
    });
    const l01 = _rdlSeatLens(ctx);
    const dayRows = [...byDay.values()].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 35);
    const subHdr = isMfg
      ? `Period ${p.from} to ${p.to} · ${sales.length} deliveries · ${fmtNum(totM3, 1)} m³ dispatched`
      : `Period ${p.from} to ${p.to} · ${sales.length} ${dt.txPlural} · ${fmtNum(totM3, dt.qtyDp)} ${dt.qtyUnit} recorded`;

    return `
      ${sheetHeaderHtml(meta, ctx.co, subHdr)}
      <div class="rdl-kpi-strip">
        <div class="rdl-kpi-box"><div class="rdl-kpi-lbl">${esc(dt.volKpi)}</div><div class="rdl-kpi-val">${fmtNum(totM3, dt.qtyDp)} ${esc(dt.qtyUnit)}</div><div class="rdl-kpi-sub">${sales.length} ${esc(isMfg ? 'loads' : dt.txPlural)}</div></div>
        <div class="rdl-kpi-box"><div class="rdl-kpi-lbl">Gross Billing</div><div class="rdl-kpi-val">${fmtUsd(totRev)}</div><div class="rdl-kpi-sub">Avg ${fmtUsd(totM3 > 0 ? totRev / totM3 : 0)} / ${esc(dt.qtyUnit)}</div></div>
        <div class="rdl-kpi-box"><div class="rdl-kpi-lbl">Cash Collected</div>${l01.books ? `<div class="rdl-kpi-val">${fmtUsd(totPaid)}</div><div class="rdl-kpi-sub">${totRev > 0 ? ((totPaid / totRev) * 100).toFixed(1) : '0.0'}% realization</div>` : '<div class="rdl-kpi-val">Restricted</div><div class="rdl-kpi-sub">Restricted by seat permissions</div>'}</div>
        <div class="rdl-kpi-box"><div class="rdl-kpi-lbl">${isMfg ? 'OPEX + RM Intake' : 'OPEX & Direct Costs'}</div><div class="rdl-kpi-val">${l01.expenses ? fmtUsd(totExp) : 'Restricted'}</div><div class="rdl-kpi-sub">${isMfg ? 'Diesel' : 'Utility / Fuel'} ${fmtNum(totLiters, 0)} L</div></div>
      </div>

      <div class="rdl-sec-title">${esc(dt.sec1Title)}</div>
      <table class="rdl-table">
        <thead>
          <tr>
            <th>${esc(dt.sec1ProdCol)}</th>
            <th class="num">${esc(dt.txCol)}</th>
            <th class="num">${esc(isMfg ? 'Volume (m³)' : dt.qtyCol)}</th>
            <th class="num">${esc(dt.avgUnitLbl)}</th>
            <th class="num">Total Billed ($)</th>
            <th class="num">Collected ($)</th>
            <th class="num">Balance ($)</th>
          </tr>
        </thead>
        <tbody>
          ${prodRows.map(r => `
            <tr>
              <td class="bold">${esc(r.product)}</td>
              <td class="num">${fmtNum(r.loads, 0)}</td>
              <td class="num">${fmtNum(r.m3, dt.qtyDp)}</td>
              <td class="num">${fmtUsd(r.m3 > 0 ? r.rev / r.m3 : 0, 2)}</td>
              <td class="num bold">${fmtUsd(r.rev)}</td>
              <td class="num">${l01.books ? fmtUsd(r.paid) : 'Restricted'}</td>
              <td class="num">${l01.books ? fmtUsd(r.bal) : 'Restricted'}</td>
            </tr>
          `).join('')}
        </tbody>
        <tfoot>
          <tr class="rdl-total-row">
            <td>${esc(dt.sec1TotalLbl)}</td>
            <td class="num">${fmtNum(sales.length, 0)}</td>
            <td class="num">${fmtNum(totM3, dt.qtyDp)}</td>
            <td class="num">${fmtUsd(totM3 > 0 ? totRev / totM3 : 0, 2)}</td>
            <td class="num">${fmtUsd(totRev)}</td>
            <td class="num">${l01.books ? fmtUsd(totPaid) : 'Restricted'}</td>
            <td class="num">${l01.books ? fmtUsd(totRev - totPaid) : 'Restricted'}</td>
          </tr>
        </tfoot>
      </table>

      <div class="rdl-sec-title">${esc(dt.sec2Title)}</div>
      <table class="rdl-table">
        <thead>
          <tr>
            <th>Operating Date</th>
            <th class="num">${esc(dt.txCol)}</th>
            <th class="num">${esc(dt.sec2VolCol)}</th>
            <th class="num">Sales Billed ($)</th>
            <th class="num">Cash Collected ($)</th>
            <th class="num">${esc(dt.sec2RmCol)}</th>
            <th class="num">${isMfg ? 'Site Expenses ($)' : 'Operating OPEX ($)'}</th>
            <th class="num">${esc(dt.sec2FuelCol)}</th>
          </tr>
        </thead>
        <tbody>
          ${dayRows.map(d => `
            <tr>
              <td class="mono">${esc(d.date)}</td>
              <td class="num">${fmtNum(d.loads, 0)}</td>
              <td class="num">${fmtNum(d.m3, dt.qtyDp)}</td>
              <td class="num bold">${fmtUsd(d.sales)}</td>
              <td class="num">${l01.books ? fmtUsd(d.collected) : 'Restricted'}</td>
              <td class="num">${l01.expenses ? fmtUsd(d.rm) : 'Restricted'}</td>
              <td class="num">${l01.expenses ? fmtUsd(d.exp) : 'Restricted'}</td>
              <td class="num">${fmtNum(d.fuelL, 0)}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
      ${sheetFooterHtml(ctx.co, 1, 1)}
    `;
  }

  // ── Statement models (02 to 05): one computation for the printed sheet and for its summary ────────────────
  // A real company prints only the accounts that carry a posting; Demo Company keeps the full sample chart.
  const STMT_CASH_CODES = ['512', '531'];
  function stmtAccountTotals(ctx, jes) {
    const coaList = ctx.coaAccounts || COA_ACCOUNTS;
    const map = new Map();
    coaList.forEach(a => map.set(a.code, { ...a, dr: 0, cr: 0 }));
    jes.forEach(j => { const b = map.get(j.acct_code); if (b) { b.dr += j.debit; b.cr += j.credit; } });
    return map;
  }
  const stmtTouched = b => Boolean(b && (Math.abs(b.dr) > 0.004 || Math.abs(b.cr) > 0.004));

  function computeBalanceSheetModel(ctx, asof) {
    const demo = stmtIsDemo(ctx);
    const jes = buildJournalEntries(ctx, asof);
    const balMap = stmtAccountTotals(ctx, jes);
    const yearStart = `${String(asof || '').slice(0, 4)}-01-01`;
    let revNet = 0, expNet = 0, revPrior = 0, expPrior = 0;
    jes.forEach(j => {
      const c0 = String(j.acct_code).charAt(0);
      if (c0 !== '6' && c0 !== '7') return;
      const prior = j.date < yearStart;
      if (c0 === '7') { revNet += j.credit - j.debit; if (prior) revPrior += j.credit - j.debit; }
      else { expNet += j.debit - j.credit; if (prior) expPrior += j.debit - j.credit; }
    });
    const retained = revNet - expNet;
    const resultPrior = revPrior - expPrior;
    const resultYear = retained - resultPrior;
    // A group-company account, a loan account and the carried-in clearing account can end on either side. A real
    // company shows each on the side its balance is on: owed to the company with the assets, owed by it with the
    // liabilities. Partner accounts stay with equity (what partners paid in less what they withdrew).
    const owedToUs = code => { const b = balMap.get(code); return !b || (b.dr - b.cr) >= 0; };
    const swing = demo ? [] : ['181', '428', '467'];
    const defs = [
      { key: 'fixed', ttl: 'NON-CURRENT & FIXED ASSETS (Class 2)', side: 'ASSETS', codes: ['215', '218', '281'], sign: 'D' },
      { key: 'current', ttl: 'INVENTORIES & RECEIVABLES (Classes 3 & 4)', side: 'ASSETS', codes: demo ? ['311', '411', '428', '467'] : ['311', '411'].concat(swing.filter(owedToUs)), sign: 'D' },
      { key: 'cash', ttl: 'CASH, BANK & TREASURY (Class 5)', side: 'ASSETS', codes: STMT_CASH_CODES, sign: 'D' },
      { key: 'liab', ttl: 'PAYABLES & TAX OBLIGATIONS (Class 4)', side: 'LIABILITIES', codes: ['401', '421', '442', '4619'].concat(swing.filter(c => !owedToUs(c))), sign: 'C' },
      { key: 'equity', ttl: 'EQUITY & PARTNER ACCOUNTS (Class 1 + Period Result)', side: '', codes: demo ? ['101', '164', '165', '181'] : ['101', '164', '165'], sign: 'C' }
    ];
    const till = stmtTillUsd(ctx, asof);
    // The till is counted on transaction dates. On Reporting Date basis the cash of these books is dated otherwise, so
    // the part that only sits on another date is shown apart from the part that does not agree with the till at all.
    let cashTx = 0;
    if (till != null) {
      buildJournalEntries(ctx, '9999-12-31').forEach(j => {
        if (j.acct_code === '531' && String(j.tx || j.date).slice(0, 10) <= asof) cashTx += j.debit - j.credit;
      });
    }
    const tot = {};
    let totalAssets = 0, totalLiabEq = 0;
    const sections = defs.map(def => {
      let secTot = 0;
      const rows = [];
      def.codes.forEach(code => {
        const b = balMap.get(code);
        if (!b || !(stmtTouched(b) || (demo && !['164', '181', '428', '4619'].includes(code)))) return;
        const val = def.sign === 'D' ? (b.dr - b.cr) : (b.cr - b.dr);
        secTot += val;
        if (code === '531' && till != null) {
          // Cash is the counted till; what the recorded entries say beyond it is its own line, never hidden in cash.
          rows.push({ code, name: 'Cash Till, Counted (USD and LBP) / الصندوق', dr: null, cr: null, val: till });
          const diff = Math.round((cashTx - till) * 100) / 100;
          if (Math.abs(diff) >= 0.01) rows.push({ code: '539', name: 'Cash Entries Still to Be Matched to the Till / حركات نقدية قيد المطابقة مع الصندوق', dr: null, cr: null, val: diff, unmatched: true });
          const timing = Math.round((val - till - diff) * 100) / 100;
          if (Math.abs(timing) >= 0.01) rows.push({ code: '538', name: 'Cash Entries Reported on Another Date / حركات نقدية بتاريخ تقرير مختلف', dr: null, cr: null, val: timing });
          return;
        }
        // No counted till to compare with (a seat without the partner and loan rows, Official Books): say what it is.
        rows.push({ code: b.code, name: (code === '531' && !demo) ? 'Cash per Recorded Entries / النقد بحسب القيود المسجلة' : b.name, dr: b.dr, cr: b.cr, val });
      });
      if (def.key === 'equity') {
        secTot += retained;
        if (demo) {
          rows.push({ code: '120', name: 'Current Period Net Result / نتيجة الدورة المالية', dr: expNet, cr: revNet, val: retained });
        } else {
          if (Math.abs(resultPrior) >= 0.005) rows.push({ code: '121', name: 'Result Brought Forward From Earlier Years / نتائج مدورة', dr: expPrior, cr: revPrior, val: resultPrior });
          rows.push({ code: '120', name: `Net Result for ${String(asof || '').slice(0, 4)} to Date / نتيجة الدورة المالية`, dr: expNet - expPrior, cr: revNet - revPrior, val: resultYear });
        }
      }
      tot[def.key] = secTot;
      if (def.sign === 'D') totalAssets += secTot; else totalLiabEq += secTot;
      return { key: def.key, title: def.side ? `${def.side} {sep} ${def.ttl}` : def.ttl, sign: def.sign, rows, total: secTot };
    });
    const bookCash = tot.cash || 0;
    const varianceUsd = Math.round(Math.abs(totalAssets - totalLiabEq) * 100) / 100;
    return {
      asof, sections, totalAssets, totalLiabEq, varianceUsd, balanced: varianceUsd < 0.02,
      fixedAssets: tot.fixed || 0, currAssets: tot.current || 0, cashBank: bookCash, liab: tot.liab || 0, equity: tot.equity || 0,
      retained, resultYear, resultPrior, till, cashUnmatched: till != null ? Math.round((cashTx - till) * 100) / 100 : null,
      bal: code => { const b = balMap.get(code); return b ? (b.normal === 'C' ? b.cr - b.dr : b.dr - b.cr) : 0; }
    };
  }

  function computeIncomeModel(ctx, from, to, pMode) {
    const demo = stmtIsDemo(ctx);
    const coaList = ctx.coaAccounts || COA_ACCOUNTS;
    const jes = buildJournalEntries(ctx, to).filter(j => j.ref !== 'OB-001' && inWindow(j.date, from, to));
    const bucketsSet = new Set();
    jes.forEach(j => bucketsSet.add(periodBucket(j.date, pMode)));
    const allBuckets = [...bucketsSet].sort();
    // Show up to 8 most recent period columns so table fits cleanly on page
    const cols = allBuckets.length > 8 ? allBuckets.slice(-8) : (allBuckets.length ? allBuckets : [periodBucket(to, pMode)]);
    const byAcct = new Map();
    coaList.filter(a => a.code.startsWith('7') || a.code.startsWith('6')).forEach(a => byAcct.set(a.code, { acct: a, colVals: {}, total: 0, touched: false }));
    jes.forEach(j => {
      const e = byAcct.get(j.acct_code);
      if (!e) return;
      const b = periodBucket(j.date, pMode);
      const signed = j.acct_code.startsWith('7') ? (j.credit - j.debit) : (j.debit - j.credit);
      e.colVals[b] = (e.colVals[b] || 0) + signed;
      e.total += signed;
      e.touched = true;
    });
    const DEMO_HIDDEN = ['6222', '666', '766', '709', '7733']; // not part of the sample chart
    const keep = code => { const e = byAcct.get(code); return Boolean(e && (demo ? (!DEMO_HIDDEN.includes(code) || e.touched) : e.touched)); };
    const revCodes = [...byAcct.keys()].filter(c => c.startsWith('7') && keep(c));
    const expCodes = [...byAcct.keys()].filter(c => c.startsWith('6') && keep(c));
    const sumCols = codes => {
      const m = { total: 0 };
      cols.forEach(c => { m[c] = 0; });
      codes.forEach(code => {
        const e = byAcct.get(code);
        if (!e) return;
        m.total += e.total;
        cols.forEach(c => { m[c] += (e.colVals[c] || 0); });
      });
      return m;
    };
    const tOf = code => { const e = byAcct.get(code); return e ? e.total : 0; };
    return { cols, byAcct, revCodes, expCodes, revTot: sumCols(revCodes), expTot: sumCols(expCodes), sumCols, tOf };
  }

  // Cash Flow Statement: every line is the cash legs of the same ledger the Balance Sheet reads, on transaction date.
  const STMT_CF_LINE_OF = {
    'Collection': 'custIn', 'Cash Refund': 'custIn', 'AR Adjustment': 'custIn',
    'Supplier Payment': 'rmOut', 'Supplier Refund': 'rmOut', 'AP Adjustment': 'rmOut',
    'Fuel Payment': 'fuelOut', 'Expense Payment': 'expOut', 'Expense Refund': 'expOut',
    'Salary Payout': 'payOut', 'Commission Paid': 'commOut',
    'Partner Account': 'partner', 'Group Company Account': 'group',
    'Loan Given': 'loans', 'Loan Received': 'loans', 'Loan Repayment': 'loans',
    'Bank Credit Facility': 'loans', 'Bank Facility Repayment': 'loans',
    'Currency Exchange': 'fx'
  };
  function computeCashFlowModel(ctx, from, to, pMode) {
    const demo = stmtIsDemo(ctx);
    const dt = ctx.domainTerms || DOMAIN_RDL_TERMS['Manufacturing'];
    const mk = (label, group) => ({ label, group, cols: {}, total: 0, n: 0 });
    const lines = {
      custIn: mk(dt.cfCustIn, 'op'),
      rmOut: mk(dt.cfRmOut, 'op'),
      fuelOut: mk(dt.cfFuelOut, 'op'),
      expOut: mk(dt.cfExpOut, 'op'),
      payOut: mk('Staff Salaries & Daily Labor Disbursed (مدفوعات الرواتب والأجور)', 'op'),
      commOut: mk('Plant-Owner Commission Paid (عمولة مالك المعمل المدفوعة)', 'op'),
      other: mk('Other Recorded Cash Entries (حركات نقدية أخرى)', 'op'),
      partner: mk('Partner Accounts, Paid In Less Withdrawn (جاري الشركاء)', 'fin'),
      group: mk('Group Company Accounts, Received Less Paid (شركات المجموعة)', 'fin'),
      loans: mk('Loans & Advances, Received Less Given (قروض وسلف)', 'fin'),
      fx: mk('Currency Exchange Differences (فروقات صرف)', 'fx')
    };
    const bucketsSet = new Set();
    let net531 = 0;
    buildJournalEntries(ctx, '9999-12-31').forEach(j => {
      if (j.ref === 'OB-001' || j.source === 'Bank Deposit' || !STMT_CASH_CODES.includes(j.acct_code)) return;
      const d = String(j.tx || j.date).slice(0, 10);
      if (!inWindow(d, from, to)) return;
      const L = lines[STMT_CF_LINE_OF[j.source] || 'other'];
      const b = periodBucket(d, pMode);
      const v = j.debit - j.credit;
      if (j.acct_code === '531') net531 += v;
      bucketsSet.add(b);
      L.cols[b] = (L.cols[b] || 0) + v;
      L.total += v;
      L.n += 1;
    });
    const allB = [...bucketsSet].sort();
    const cols = allB.length > 8 ? allB.slice(-8) : (allB.length ? allB : [periodBucket(to, pMode)]);
    const classic = ['custIn', 'rmOut', 'fuelOut', 'expOut', 'payOut'];
    const shown = k => (demo && classic.includes(k)) || lines[k].n > 0;
    const keysOf = g => Object.keys(lines).filter(k => lines[k].group === g && shown(k));
    const groups = [
      { key: 'op', title: 'CASH FLOWS FROM OPERATING ACTIVITIES', totalLabel: 'NET OPERATING CASH FLOW (صافي التدفق النقدي التشغيلي)', keys: keysOf('op') },
      { key: 'fin', title: 'CASH FLOWS WITH PARTNERS, GROUP COMPANIES & LENDERS', totalLabel: 'NET FINANCING CASH FLOW (صافي التدفق التمويلي)', keys: keysOf('fin') },
      { key: 'fx', title: 'CURRENCY EXCHANGE', totalLabel: 'NET CURRENCY EXCHANGE DIFFERENCE (صافي فروقات الصرف)', keys: keysOf('fx') }
    ].filter(g => g.key === 'op' || g.keys.length);
    const sumOf = (keys, c) => keys.reduce((a, k) => a + (c == null ? lines[k].total : (lines[k].cols[c] || 0)), 0);
    const allKeys = groups.reduce((a, g) => a.concat(g.keys), []);
    const net = sumOf(allKeys, null);
    // Counted till at both ends of the window (kept from the first day of the cash sheet; none in Demo Company).
    let tillOpen = null, tillClose = null;
    if (!demo && /^\d{4}-\d{2}-\d{2}$/.test(String(from || '')) && /^\d{4}-\d{2}-\d{2}$/.test(String(to || ''))) {
      const prev = new Date(Date.parse(from + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
      const now = new Date(); // the reader's own day, as the screens count it
      const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      tillOpen = stmtTillUsd(ctx, prev);
      tillClose = stmtTillUsd(ctx, to > today ? today : to);
    }
    const tillChange = (tillOpen != null && tillClose != null) ? Math.round((tillClose - tillOpen) * 100) / 100 : null;
    return {
      cols, lines, groups, sumOf, allKeys, net, opNet: sumOf(groups[0].keys, null), onlyOperating: groups.length === 1,
      tillOpen, tillClose, tillChange, unmatched: tillChange != null ? Math.round((net531 - tillChange) * 100) / 100 : null
    };
  }

  function fiscalYearStartIso(fromIso) {
    const s = String(fromIso || '').trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s.slice(0, 4)}-01-01` : '';
  }

  function computeTrialBalanceModel(ctx, from, to) {
    const demo = stmtIsDemo(ctx);
    const coaList = ctx.coaAccounts || COA_ACCOUNTS;
    const jes = buildJournalEntries(ctx, to);
    const map = new Map();
    coaList.forEach(a => map.set(a.code, { acct: a, openDr: 0, openCr: 0, perDr: 0, perCr: 0, touched: false }));
    const fiscalStart = fiscalYearStartIso(from);
    const m121 = map.get('121');
    jes.forEach(j => {
      if (to && j.date > to) return;
      const c0 = String(j.acct_code || '').charAt(0);
      const isPriorYearPl = Boolean(fiscalStart && (c0 === '6' || c0 === '7') && j.ref !== 'OB-001' && j.date < fiscalStart);
      if (isPriorYearPl) {
        if (m121 && (j.debit || j.credit)) {
          m121.openDr += j.debit;
          m121.openCr += j.credit;
          m121.touched = true;
        }
        return;
      }
      const m = map.get(j.acct_code);
      if (!m) return;
      m.touched = true;
      if (j.date < from) { m.openDr += j.debit; m.openCr += j.credit; }
      else if (!to || j.date <= to) { m.perDr += j.debit; m.perCr += j.credit; }
    });
    const DEMO_HIDDEN = ['121', '164', '181', '428', '4619', '6222', '666', '766', '709', '7733'];
    const t = { openDr: 0, openCr: 0, perDr: 0, perCr: 0, closeDr: 0, closeCr: 0 };
    const rows = [];
    coaList.forEach(a => {
      const m = map.get(a.code);
      if (demo ? (DEMO_HIDDEN.includes(a.code) && !m.touched) : !m.touched) return;
      const netOpen = m.openDr - m.openCr;
      const netClose = (m.openDr + m.perDr) - (m.openCr + m.perCr);
      if (a.code === '121' && Math.abs(netOpen) < 0.005 && m.perDr < 0.005 && m.perCr < 0.005) return;
      const r = { acct: a, oDr: netOpen > 0 ? netOpen : 0, oCr: netOpen < 0 ? -netOpen : 0, perDr: m.perDr, perCr: m.perCr, cDr: netClose > 0 ? netClose : 0, cCr: netClose < 0 ? -netClose : 0 };
      t.openDr += r.oDr; t.openCr += r.oCr; t.perDr += r.perDr; t.perCr += r.perCr; t.closeDr += r.cDr; t.closeCr += r.cCr;
      rows.push(r);
    });
    const varianceUsd = Math.round(Math.abs(t.closeDr - t.closeCr) * 100) / 100;
    const perVarUsd = Math.round(Math.abs(t.perDr - t.perCr) * 100) / 100;
    return { rows, t, varianceUsd, perVarUsd, balanced: varianceUsd < 0.02 && perVarUsd < 0.02 };
  }

  // A company whose expenses, payroll and cash book are not in ISABI yet: say so, never print half a statement.
  const STMT_NOT_KEPT_TITLE = 'Not Kept in ISABI Yet';
  const STMT_NOT_KEPT_TEXT = 'This company has its sales side in ISABI. Its expenses, payroll and cash book are not loaded yet, so this statement cannot be printed without guessing. It will print once those books are loaded.';
  const STMT_NOT_KEPT_HINT = 'Its recorded sales and receipts are in the Sales Register and in the Registers of its industry.';
  function renderBooksNotKeptSheet(meta, ctx) {
    return `
      ${sheetHeaderHtml(meta, ctx.co, STMT_NOT_KEPT_TITLE)}
      <div class="rdl-kpi-strip" data-stmt-not-kept="1">
        <div class="rdl-kpi-box">
          <div class="rdl-kpi-lbl">${esc(meta.title)}</div>
          <div class="rdl-kpi-val">${esc(STMT_NOT_KEPT_TITLE)}</div>
          <div class="rdl-kpi-sub">${esc(STMT_NOT_KEPT_TEXT)}</div>
          <div class="rdl-kpi-sub">${esc(STMT_NOT_KEPT_HINT)}</div>
        </div>
      </div>
      ${sheetFooterHtml(ctx.co, 1, 1)}
    `;
  }

  function render02BalanceSheet(meta, ctx) {
    const l02 = _rdlSeatLens(ctx);
    if (!l02.books || !l02.profit) {
      return renderRdlRestrictedSheet(meta, ctx.co, 'Balance Sheet Restricted', 'Financial statements require Cash Flow, Ledger & Profit permissions');
    }
    if (!stmtBooksKept(ctx)) return renderBooksNotKeptSheet(meta, ctx);
    const asof = ctx.rdl.params.asof || ctx.rdl.params.to;
    const isMfg = !ctx.ind || ctx.ind === 'Manufacturing';
    const M = computeBalanceSheetModel(ctx, asof);
    const sep = isMfg ? '—' : '·';
    const money = v => (v == null ? '' : fmtUsd(v));

    const secHtml = M.sections.map(sec => {
      if (!sec.rows.length) return '';
      const title = sec.title.replace('{sep}', sep);
      return `
        <tr class="rdl-group-row"><td colspan="5">${esc(title)}</td></tr>
        ${sec.rows.map(r => `
          <tr${r.unmatched ? ' data-stmt-unmatched="1"' : ''}>
            <td class="mono bold">${esc(r.code)}</td>
            <td>${esc(r.name)}</td>
            <td class="num">${money(r.dr)}</td>
            <td class="num">${money(r.cr)}</td>
            <td class="num bold">${fmtUsdSigned(r.val)}</td>
          </tr>
        `).join('')}
        <tr class="rdl-subtotal-row">
          <td colspan="4">Subtotal ${sep} ${esc(title)}</td>
          <td class="num">${fmtUsdSigned(sec.total)}</td>
        </tr>
      `;
    }).join('');

    return `
      ${sheetHeaderHtml(meta, ctx.co, `As at ${asof} · Lebanese General Chart of Accounts (Classes 1${isMfg ? '–' : '-'}5) · Functional Currency USD${!isMfg && M.balanced ? ' · Balanced ($0.00 Variance)' : ''}`, stmtNotes(ctx, [M.till != null ? STMT_TILL_NOTE : '']))}
      <table class="rdl-table">
        <thead>
          <tr>
            <th style="width:80px">Account</th>
            <th>Account Description (EN / AR)</th>
            <th class="num">Cumulative Debit ($)</th>
            <th class="num">Cumulative Credit ($)</th>
            <th class="num">Net Carrying Balance ($)</th>
          </tr>
        </thead>
        <tbody>
          ${secHtml}
        </tbody>
        <tfoot>
          <tr class="rdl-total-row">
            <td colspan="4">TOTAL ASSETS (مجموع الموجودات)</td>
            <td class="num">${fmtUsdSigned(M.totalAssets)}</td>
          </tr>
          <tr class="rdl-total-row">
            <td colspan="4">TOTAL LIABILITIES & EQUITY (مجموع المطلوبات والرساميل الخاصة)</td>
            <td class="num">${fmtUsdSigned(M.totalLiabEq)}</td>
          </tr>
        </tfoot>
      </table>
      ${sheetFooterHtml(ctx.co, 1, 1)}
    `;
  }


  function render03IncomeStatement(meta, ctx) {
    const l03 = _rdlSeatLens(ctx);
    if (!l03.books || !l03.profit) {
      return renderRdlRestrictedSheet(meta, ctx.co, 'Income Statement Restricted', 'Profit and loss statements require Cash Flow, Ledger & Profit permissions');
    }
    if (!stmtBooksKept(ctx)) return renderBooksNotKeptSheet(meta, ctx);
    const p = ctx.rdl.params;
    const pMode = p.period || 'Month';
    const M = computeIncomeModel(ctx, p.from, p.to, pMode);
    const cols = M.cols;

    const renderGroup = (title, codes) => {
      const tot = M.sumCols(codes);
      return `
        <tr class="rdl-group-row"><td colspan="${cols.length + 3}">${esc(title)}</td></tr>
        ${codes.map(code => {
          const e = M.byAcct.get(code);
          return `
            <tr>
              <td class="mono bold">${esc(e.acct.code)}</td>
              <td>${esc(e.acct.name)}</td>
              ${cols.map(c => `<td class="num">${fmtUsd(e.colVals[c] || 0)}</td>`).join('')}
              <td class="num bold">${fmtUsd(e.total)}</td>
            </tr>
          `;
        }).join('')}
        <tr class="rdl-subtotal-row">
          <td colspan="2">Total ${esc(title)}</td>
          ${cols.map(c => `<td class="num">${fmtUsd(tot[c])}</td>`).join('')}
          <td class="num">${fmtUsd(tot.total)}</td>
        </tr>
      `;
    };

    return `
      ${sheetHeaderHtml(meta, ctx.co, `Period ${p.from} to ${p.to} · Columns by ${pMode} · Lebanese CoA Classes 6 & 7`, stmtNotes(ctx))}
      <table class="rdl-table">
        <thead>
          <tr>
            <th style="width:70px">Code</th>
            <th>P&L Line Item</th>
            ${cols.map(c => `<th class="num">${esc(c)}</th>`).join('')}
            <th class="num">Period Total ($)</th>
          </tr>
        </thead>
        <tbody>
          ${renderGroup(`OPERATING REVENUE (Class 7 · الإيرادات التشغيلية)`, M.revCodes)}
          ${renderGroup(`OPERATING COSTS & EXPENSES (Class 6 · الأعباء والمصاريف)`, M.expCodes)}
        </tbody>
        <tfoot>
          <tr class="rdl-total-row">
            <td colspan="2">NET OPERATING INCOME / EBITDA (صافي النتيجة التشغيلية)</td>
            ${cols.map(c => `<td class="num">${fmtUsdSigned((M.revTot[c] || 0) - (M.expTot[c] || 0))}</td>`).join('')}
            <td class="num">${fmtUsdSigned(M.revTot.total - M.expTot.total)}</td>
          </tr>
        </tfoot>
      </table>
      ${sheetFooterHtml(ctx.co, 1, 1)}
    `;
  }

  function render04CashFlow(meta, ctx) {
    const l04 = _rdlSeatLens(ctx);
    if (!l04.books) {
      return renderRdlRestrictedSheet(meta, ctx.co, 'Cash Flow Statement Restricted', 'Financial cash flow requires Cash Flow & Ledger permissions');
    }
    if (!stmtBooksKept(ctx)) return renderBooksNotKeptSheet(meta, ctx);
    const p = ctx.rdl.params;
    const pMode = p.period || 'Month';
    const M = computeCashFlowModel(ctx, p.from, p.to, pMode);
    const cols = M.cols;
    const lineRow = k => {
      const L = M.lines[k];
      return `
              <tr>
                <td>${esc(L.label)}</td>
                ${cols.map(c => `<td class="num">${fmtUsdSigned(L.cols[c] || 0)}</td>`).join('')}
                <td class="num bold">${fmtUsdSigned(L.total)}</td>
              </tr>
            `;
    };
    const totalRow = (cls, label, keys) => `
          <tr class="${cls}">
            <td>${esc(label)}</td>
            ${cols.map(c => `<td class="num">${fmtUsdSigned(M.sumOf(keys, c))}</td>`).join('')}
            <td class="num">${fmtUsdSigned(M.sumOf(keys, null))}</td>
          </tr>`;
    const blank = cols.map(() => '<td class="num"></td>').join('');
    const tillRows = M.tillChange == null ? '' : `
          <tr class="rdl-subtotal-row" data-stmt-till="1">
            <td>Counted Cash Till at Start and End of Period (الصندوق أول وآخر الفترة)</td>
            ${blank}
            <td class="num">${fmtUsdSigned(M.tillOpen)} / ${fmtUsdSigned(M.tillClose)}</td>
          </tr>
          <tr class="rdl-subtotal-row" data-stmt-till="1">
            <td>Change in the Counted Cash Till (التغير في الصندوق)</td>
            ${blank}
            <td class="num">${fmtUsdSigned(M.tillChange)}</td>
          </tr>
          <tr class="rdl-subtotal-row" data-stmt-unmatched="1">
            <td>Cash Entries Still to Be Matched to the Till (حركات نقدية قيد المطابقة مع الصندوق)</td>
            ${blank}
            <td class="num">${fmtUsdSigned(M.unmatched)}</td>
          </tr>`;
    return `
      ${sheetHeaderHtml(meta, ctx.co, `Direct Cash Flow Method · Period ${p.from} to ${p.to} · Columns by ${pMode}`, stmtNotes(ctx))}
      <table class="rdl-table">
        <thead>
          <tr>
            <th>Cash Flow Activity Line (Direct Method)</th>
            ${cols.map(c => `<th class="num">${esc(c)}</th>`).join('')}
            <th class="num">Period Total ($)</th>
          </tr>
        </thead>
        <tbody>
          ${M.groups.map(g => `
          <tr class="rdl-group-row"><td colspan="${cols.length + 2}">${esc(g.title)}</td></tr>
          ${g.keys.map(lineRow).join('')}
          ${M.onlyOperating ? '' : totalRow('rdl-subtotal-row', g.totalLabel, g.keys)}`).join('')}
        </tbody>
        <tfoot>
          ${M.onlyOperating
            ? totalRow('rdl-total-row', M.groups[0].totalLabel, M.groups[0].keys)
            : totalRow('rdl-total-row', 'NET CHANGE IN CASH, RECORDED ENTRIES (صافي التغير في النقد)', M.allKeys)}
          ${tillRows}
        </tfoot>
      </table>
      ${sheetFooterHtml(ctx.co, 1, 1)}
    `;
  }

  function render05TrialBalance(meta, ctx) {
    const l05 = _rdlSeatLens(ctx);
    if (!l05.books) {
      return renderRdlRestrictedSheet(meta, ctx.co, 'Trial Balance Restricted', 'Trial balance requires Cash Flow & General Ledger permissions');
    }
    if (!stmtBooksKept(ctx)) return renderBooksNotKeptSheet(meta, ctx);
    const p = ctx.rdl.params;
    const M = computeTrialBalanceModel(ctx, p.from, p.to);
    const rowsHtml = M.rows.map(r => `
        <tr>
          <td class="mono bold">${esc(r.acct.code)}</td>
          <td>${esc(r.acct.name)}</td>
          <td class="num">${fmtUsd(r.oDr)}</td>
          <td class="num">${fmtUsd(r.oCr)}</td>
          <td class="num">${fmtUsd(r.perDr)}</td>
          <td class="num">${fmtUsd(r.perCr)}</td>
          <td class="num bold">${fmtUsd(r.cDr)}</td>
          <td class="num bold">${fmtUsd(r.cCr)}</td>
        </tr>
      `).join('');

    const isMfg = !ctx.ind || ctx.ind === 'Manufacturing';
    return `
      ${sheetHeaderHtml(meta, ctx.co, `Six-Column Trial Balance · Period ${p.from} to ${p.to} · Functional Currency USD${!isMfg && Math.abs(M.t.closeDr - M.t.closeCr) < 0.02 ? ' · Balanced ($0.00 Variance)' : ''}`, stmtNotes(ctx))}
      <table class="rdl-table">
        <thead>
          <tr>
            <th style="width:70px">Code</th>
            <th>Account Title</th>
            <th class="num">Opening Dr ($)</th>
            <th class="num">Opening Cr ($)</th>
            <th class="num">Period Dr ($)</th>
            <th class="num">Period Cr ($)</th>
            <th class="num">Closing Dr ($)</th>
            <th class="num">Closing Cr ($)</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
        </tbody>
        <tfoot>
          <tr class="rdl-total-row">
            <td colspan="2">TOTAL TRIAL BALANCE (مجموع ميزان المراجعة)</td>
            <td class="num">${fmtUsd(M.t.openDr)}</td>
            <td class="num">${fmtUsd(M.t.openCr)}</td>
            <td class="num">${fmtUsd(M.t.perDr)}</td>
            <td class="num">${fmtUsd(M.t.perCr)}</td>
            <td class="num">${fmtUsd(M.t.closeDr)}</td>
            <td class="num">${fmtUsd(M.t.closeCr)}</td>
          </tr>
        </tfoot>
      </table>
      ${sheetFooterHtml(ctx.co, 1, 1)}
    `;
  }


  function render06GeneralJournal(meta, ctx) {
    const l06 = _rdlSeatLens(ctx);
    if (!l06.books) {
      return renderRdlRestrictedSheet(meta, ctx.co, 'General Journal Restricted', 'General journal requires Cash Flow & General Ledger permissions');
    }
    const p = ctx.rdl.params;
    const allJes = buildJournalEntries(ctx, p.to).filter(j => {
      if (!inWindow(j.date, p.from, p.to)) return false;
      if (p.account && p.account !== 'ALL' && j.acct_code !== p.account) return false;
      return true;
    });
    const totDr = allJes.reduce((s, j) => s + j.debit, 0);
    const totCr = allJes.reduce((s, j) => s + j.credit, 0);
    const viewJes = allJes.slice(-180).reverse();

    return `
      ${sheetHeaderHtml(meta, ctx.co, `Period ${p.from} to ${p.to} · Account: ${p.account === 'ALL' ? 'All Accounts' : p.account} · ${allJes.length} journal lines (showing ${viewJes.length})`, dieselBasisNote(ctx))}
      <table class="rdl-table">
        <thead>
          <tr>
            <th>Date</th>
            <th>JE No.</th>
            <th>Source</th>
            <th>Ref / Voucher</th>
            <th>Acct</th>
            <th>Sub-Account / Counterparty</th>
            <th>Narration</th>
            <th class="num">Debit ($)</th>
            <th class="num">Credit ($)</th>
          </tr>
        </thead>
        <tbody>
          ${viewJes.map(j => `
            <tr>
              <td class="mono">${esc(j.date)}</td>
              <td class="mono">${esc(j.je_no)}</td>
              <td>${esc(j.source)}</td>
              <td class="mono">${esc(j.ref)}</td>
              <td class="mono bold">${esc(j.acct_code)}</td>
              <td>${esc(j.sub_account)}</td>
              <td>${esc(j.description)}</td>
              <td class="num">${j.debit > 0 ? fmtUsd(j.debit, 2) : '—'}</td>
              <td class="num">${j.credit > 0 ? fmtUsd(j.credit, 2) : '—'}</td>
            </tr>
          `).join('')}
        </tbody>
        <tfoot>
          <tr class="rdl-total-row">
            <td colspan="7">TOTAL PERIOD JOURNAL POSTINGS (${fmtNum(allJes.length, 0)} lines)</td>
            <td class="num">${fmtUsd(totDr, 2)}</td>
            <td class="num">${fmtUsd(totCr, 2)}</td>
          </tr>
        </tfoot>
      </table>
      ${sheetFooterHtml(ctx.co, 1, 1)}
    `;
  }

  function computeSubAccountWindow(ctx, p) {
    const effSub = _rdlResolveSubAccountFilter(ctx, p);
    const fiscalStart = fiscalYearStartIso(p.from);
    const acctFilter = (p.account && p.account !== 'ALL') ? String(p.account) : '';
    const allJes = buildJournalEntries(ctx, p.to);
    let openDr = 0, openCr = 0, prior121Dr = 0, prior121Cr = 0;
    const periodRows = [];
    allJes.forEach(j => {
      if (p.to && j.date > p.to) return;
      const c0 = String(j.acct_code || '').charAt(0);
      const isPriorYearPl = Boolean(fiscalStart && (c0 === '6' || c0 === '7') && j.ref !== 'OB-001' && j.date < fiscalStart);
      if (isPriorYearPl) {
        if ((!acctFilter || acctFilter === '121') && (!effSub || effSub === 'ALL' || effSub === 'Prior-Year Net Result')) {
          prior121Dr += j.debit;
          prior121Cr += j.credit;
        }
        return;
      }
      if (acctFilter && j.acct_code !== acctFilter) return;
      if (effSub && effSub !== 'ALL' && j.sub_account !== effSub) return;
      if (p.from && j.date < p.from) {
        openDr += j.debit;
        openCr += j.credit;
      } else if (!p.to || j.date <= p.to) {
        periodRows.push(j);
      }
    });
    const net121 = prior121Dr - prior121Cr;
    if (!acctFilter) {
      if (net121 > 0) openDr += net121;
      else if (net121 < 0) openCr += -net121;
    } else if (net121 > 0.004) {
      openDr += net121;
    } else if (net121 < -0.004) {
      openCr += -net121;
    }
    periodRows.sort((a, b) => a.date.localeCompare(b.date));
    const totDr = periodRows.reduce((s, j) => s + j.debit, 0);
    const totCr = periodRows.reduce((s, j) => s + j.credit, 0);
    return { effSub, openDr, openCr, periodRows, totDr, totCr };
  }

  function render07SubAccount(meta, ctx) {
    const l07 = _rdlSeatLens(ctx);
    if (!l07.books) {
      return renderRdlRestrictedSheet(meta, ctx.co, 'Sub-Account Ledger Restricted', 'Sub-account ledger requires Cash Flow & General Ledger permissions');
    }
    const p = ctx.rdl.params;
    const { openDr, openCr, periodRows, totDr, totCr } = computeSubAccountWindow(ctx, p);

    let runBal = openDr - openCr;
    const viewRows = periodRows.slice(-150);

    return `
      ${sheetHeaderHtml(meta, ctx.co, `Period ${p.from} to ${p.to} · Account: ${p.account || 'ALL'} · Sub-account: ${!p.subAccount || p.subAccount === 'ALL' ? 'All Sub-accounts' : p.subAccount}`, dieselBasisNote(ctx))}
      <table class="rdl-table">
        <thead>
          <tr>
            <th>Date</th>
            <th>Ref</th>
            <th>Acct</th>
            <th>Sub-Account</th>
            <th>Description</th>
            <th class="num">Debit ($)</th>
            <th class="num">Credit ($)</th>
            <th class="num">Running Balance ($)</th>
          </tr>
        </thead>
        <tbody>
          <tr class="rdl-subtotal-row">
            <td class="mono">${esc(p.from)}</td>
            <td colspan="4">Opening Balance Brought Forward (رصيد مدور)</td>
            <td class="num">${fmtUsd(openDr, 2)}</td>
            <td class="num">${fmtUsd(openCr, 2)}</td>
            <td class="num bold">${fmtUsdSigned(runBal, 2)}</td>
          </tr>
          ${viewRows.map(j => {
            runBal += (j.debit - j.credit);
            return `
              <tr>
                <td class="mono">${esc(j.date)}</td>
                <td class="mono">${esc(j.ref)}</td>
                <td class="mono bold">${esc(j.acct_code)}</td>
                <td class="bold">${esc(j.sub_account)}</td>
                <td>${esc(j.description)}</td>
                <td class="num">${j.debit > 0 ? fmtUsd(j.debit, 2) : '—'}</td>
                <td class="num">${j.credit > 0 ? fmtUsd(j.credit, 2) : '—'}</td>
                <td class="num bold">${fmtUsdSigned(runBal, 2)}</td>
              </tr>
            `;
          }).join('')}
        </tbody>
        <tfoot>
          <tr class="rdl-total-row">
            <td colspan="5">CLOSING SUB-ACCOUNT BALANCE (الرصيد الختامي)</td>
            <td class="num">${fmtUsd(openDr + totDr, 2)}</td>
            <td class="num">${fmtUsd(openCr + totCr, 2)}</td>
            <td class="num">${fmtUsdSigned((openDr + totDr) - (openCr + totCr), 2)}</td>
          </tr>
        </tfoot>
      </table>
      ${sheetFooterHtml(ctx.co, 1, 1)}
    `;
  }

  function _rdlMergeStaffEarnRows(rows, ctx, effStaffFilter) {
    const outMap = new Map();
    (rows || []).forEach(sr => {
      if (!sr) return;
      if (!coMatch(sr.company || 'WTC', ctx.co, null)) return;
      const effStaff = _rdlResolveRollup(ctx.ind, 'staff', sr.staff, ctx.co, '', sr.company || ctx.co) || sr.staff;
      if (effStaffFilter && effStaffFilter !== 'ALL' && effStaff !== effStaffFilter) return;
      if (!(Math.abs(sr.earnings || 0) > 0.005 || Math.abs(sr.paid || 0) > 0.005 || Math.abs(sr.reimb || 0) > 0.005)) return;
      const k = `${String(sr.company || 'WTC').toLowerCase()}|${String(effStaff || '').toLowerCase()}`;
      const ex = outMap.get(k);
      if (ex) {
        ex.base = (ex.base || 0) + Number(sr.base || 0);
        ex.reimb = (ex.reimb || 0) + Number(sr.reimb || 0);
        ex.ot_pay = (ex.ot_pay || 0) + Number(sr.ot_pay || 0);
        ex.site_allow = (ex.site_allow || 0) + Number(sr.site_allow || 0);
        ex.perk_allow = (ex.perk_allow || 0) + Number(sr.perk_allow || 0);
        ex.extras = (ex.extras || 0) + Number(sr.extras || 0);
        ex.late_ded = (ex.late_ded || 0) + Number(sr.late_ded || 0);
        ex.abs_ded = (ex.abs_ded || 0) + Number(sr.abs_ded || 0);
        ex.ded = (ex.ded || 0) + Number(sr.ded || 0);
        ex.earnings = (ex.earnings || 0) + Number(sr.earnings || 0);
        ex.paid = (ex.paid || 0) + Number(sr.paid || 0);
        ex.balance = (ex.balance || 0) + Number(sr.balance || 0);
      } else {
        outMap.set(k, Object.assign({}, sr, { staff: effStaff }));
      }
    });
    return Array.from(outMap.values());
  }

  function render08SalesRegister(meta, ctx) {
    const p = ctx.rdl.params;
    const effCust08 = _rdlResolveFilterName(ctx, 'customer', p.customer, ctx.customers);
    const rows = ctx.salesAll.filter(r => {
      if (!inWindow(rowDate(r, ctx.basis), p.from, p.to)) return false;
      if (effCust08 && effCust08 !== 'ALL' && r.customer !== effCust08) return false;
      if (p.product && p.product !== 'ALL' && r.product !== p.product) return false;
      if (p.site && p.site !== 'ALL' && r.site !== p.site) return false;
      return true;
    }).sort((a, b) => rowDate(b, ctx.basis).localeCompare(rowDate(a, ctx.basis)));

    const totQty = rows.reduce((s, r) => s + Number(r.qty || 0), 0);
    const totSub = rows.reduce((s, r) => s + (Number(r.total_usd || 0) - Number(r.vat_usd || 0)), 0);
    const totVat = rows.reduce((s, r) => s + Number(r.vat_usd || 0), 0);
    const totGross = rows.reduce((s, r) => s + Number(r.total_usd || 0), 0);
    const totPaid = rows.reduce((s, r) => s + Number(r.paid_usd || 0), 0);
    const viewRows = rows.slice(0, 160);

    const l08 = _rdlSeatLens(ctx);
    const showTaxCols = Boolean(l08.tax && (ctx.showTaxBreakdown || ctx.officialScope));
    const isMfg = !ctx.ind || ctx.ind === 'Manufacturing';
    const dt = ctx.domainTerms || DOMAIN_RDL_TERMS['Manufacturing'];
    const recWord = isMfg ? 'tickets' : dt.txPlural;
    return `
      ${sheetHeaderHtml(meta, ctx.co, `Period ${p.from} to ${p.to} · Customer: ${p.customer || 'ALL'} · Product: ${p.product || 'ALL'} · Site: ${p.site || 'ALL'} · ${rows.length} ${recWord} (showing ${viewRows.length})`)}
      <table class="rdl-table">
        <thead>
          <tr>
            <th>Date</th>
            <th>Ticket / Inv</th>
            ${showTaxCols ? '<th>VAT Inv</th>' : ''}
            <th>Customer</th>
            <th>${isMfg ? 'Site' : 'Location'}</th>
            <th>Product</th>
            <th class="num">${esc(dt.qtyCol)}</th>
            <th class="num">Price ($)</th>
            ${showTaxCols ? '<th class="num">Net ($)</th><th class="num">VAT ($)</th>' : ''}
            <th class="num">Total ($)</th>
            <th class="num">Paid ($)</th>
          </tr>
        </thead>
        <tbody>
          ${viewRows.map(r => {
            const net = Number(r.total_usd || 0) - Number(r.vat_usd || 0);
            const unitRate = Number(r.qty || 0) > 0 && !showTaxCols
              ? Math.abs(Number(r.total_usd || 0) / Number(r.qty || 1))
              : Number(r.unit_price || 0);
            return `
              <tr>
                <td class="mono">${esc(rowDate(r, ctx.basis))}</td>
                <td class="mono">${esc(r.ticket_no || r.invoice_no || '-')}</td>
                ${showTaxCols ? `<td class="mono bold">${esc(r.vat_inv || '-')}</td>` : ''}
                <td class="bold">${esc(r.customer || '-')}</td>
                <td>${esc(r.site || '-')}</td>
                <td>${esc(r.product || '-')}</td>
                <td class="num">${fmtNum(r.qty, dt.qtyDp)}</td>
                <td class="num">${fmtUsd(unitRate, 2)}</td>
                ${showTaxCols ? `<td class="num">${fmtUsdSigned(net, 2)}</td><td class="num">${fmtUsdSigned(r.vat_usd, 2)}</td>` : ''}
                <td class="num bold">${fmtUsdSigned(r.total_usd, 2)}</td>
                <td class="num">${l08.books ? fmtUsdSigned(r.paid_usd, 2) : 'Restricted'}</td>
              </tr>
            `;
          }).join('')}
        </tbody>
        <tfoot>
          <tr class="rdl-total-row">
            <td colspan="${showTaxCols ? 6 : 5}">TOTAL SALES REGISTER (${fmtNum(rows.length, 0)} ${esc(recWord)})</td>
            <td class="num">${fmtNum(totQty, dt.qtyDp)}</td>
            <td class="num">${fmtUsd(totQty > 0 ? totGross / totQty : 0, 2)}</td>
            ${showTaxCols ? `<td class="num">${fmtUsd(totSub, 2)}</td><td class="num">${fmtUsd(totVat, 2)}</td>` : ''}
            <td class="num">${fmtUsd(totGross, 2)}</td>
            <td class="num">${l08.books ? fmtUsd(totPaid, 2) : 'Restricted'}</td>
          </tr>
        </tfoot>
      </table>
      ${sheetFooterHtml(ctx.co, 1, 1)}
    `;
  }

  function render09ExpenseRegister(meta, ctx) {
    const l09 = _rdlSeatLens(ctx);
    if (!l09.expenses && !l09.books) {
      return renderRdlRestrictedSheet(meta, ctx.co, 'Expense Register', 'Restricted by seat permissions');
    }
    const p = ctx.rdl.params;
    const effSup09 = _rdlResolveFilterName(ctx, 'supplier', p.supplier, ctx.suppliers);
    const rows = ctx.expAll.filter(r => {
      if (!inWindow(rowDate(r, ctx.basis), p.from, p.to)) return false;
      if (effSup09 && effSup09 !== 'ALL' && r.supplier !== effSup09) return false;
      if (p.category && p.category !== 'ALL' && r.category !== p.category) return false;
      return true;
    }).sort((a, b) => rowDate(b, ctx.basis).localeCompare(rowDate(a, ctx.basis)));

    const totNet = rows.reduce((s, r) => s + (Number(r.total_usd || 0) - Number(r.vat_usd || 0)), 0);
    const totVat = rows.reduce((s, r) => s + Number(r.vat_usd || 0), 0);
    const totGross = rows.reduce((s, r) => s + Number(r.total_usd || 0), 0);
    const totPaid = rows.reduce((s, r) => s + Number(r.paid_usd || 0), 0);
    const viewRows = rows.slice(0, 160);

    return `
      ${sheetHeaderHtml(meta, ctx.co, `Period ${p.from} to ${p.to} · Supplier: ${p.supplier || 'ALL'} · Category: ${p.category || 'ALL'} · ${rows.length} vouchers (showing ${viewRows.length})`)}
      <table class="rdl-table">
        <thead>
          <tr>
            <th>Date</th>
            <th>Voucher / Inv</th>
            <th>Category</th>
            <th>Supplier / Payee</th>
            <th>Description</th>
            <th class="num">Net ($)</th>
            <th class="num">VAT ($)</th>
            <th class="num">Total ($)</th>
            <th class="num">Paid ($)</th>
            <th class="num">Balance ($)</th>
          </tr>
        </thead>
        <tbody>
          ${viewRows.map(r => {
            const net = Number(r.total_usd || 0) - Number(r.vat_usd || 0);
            return `
              <tr>
                <td class="mono">${esc(rowDate(r, ctx.basis))}</td>
                <td class="mono">${esc(r.voucher_no || r.invoice_no || r.name || '—')}</td>
                <td>${esc(r.category || '—')}</td>
                <td class="bold">${esc(r.supplier || '—')}</td>
                <td>${esc(r.description || '—')}</td>
                <td class="num">${l09.tax ? fmtUsdSigned(net, 2) : 'Restricted'}</td>
                <td class="num">${l09.tax ? fmtUsdSigned(r.vat_usd, 2) : 'Restricted'}</td>
                <td class="num bold">${fmtUsdSigned(r.total_usd, 2)}</td>
                <td class="num">${l09.books ? fmtUsdSigned(r.paid_usd, 2) : 'Restricted'}</td>
                <td class="num">${l09.books ? fmtUsdSigned(r.balance_usd, 2) : 'Restricted'}</td>
              </tr>
            `;
          }).join('')}
        </tbody>
        <tfoot>
          <tr class="rdl-total-row">
            <td colspan="5">TOTAL EXPENSE REGISTER (${fmtNum(rows.length, 0)} vouchers)</td>
            <td class="num">${l09.tax ? fmtUsd(totNet, 2) : 'Restricted'}</td>
            <td class="num">${l09.tax ? fmtUsd(totVat, 2) : 'Restricted'}</td>
            <td class="num">${fmtUsd(totGross, 2)}</td>
            <td class="num">${l09.books ? fmtUsd(totPaid, 2) : 'Restricted'}</td>
            <td class="num">${l09.books ? fmtUsd(totGross - totPaid, 2) : 'Restricted'}</td>
          </tr>
        </tfoot>
      </table>
      ${sheetFooterHtml(ctx.co, 1, 1)}
    `;
  }


  function render10PayrollRegister(meta, ctx) {
    const p = ctx.rdl.params;
    const rdlSeedRecs = (typeof window !== 'undefined' && window.MFG_SEED && window.MFG_SEED.records) || {};
    const normStaffNm = v => String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const normCoNm = c => {
      const s = String(c || '').trim();
      if (!s) return '';
      const cc = (typeof window !== 'undefined' && typeof window.__mfgCanonCompany === 'function') ? window.__mfgCanonCompany(s) : s;
      return String(cc || '').trim().toLowerCase().replace(/\s+/g, ' ');
    };
    const fatherByCoName = new Map();
    const fatherByName = new Map();
    (rdlSeedRecs.staff_members || []).concat(rdlSeedRecs.employments || []).forEach(sm => {
      if (!sm || sm.voided) return;
      const nm = normStaffNm(sm.name || sm.staff);
      const fn = String(sm.father_name || '').trim();
      if (!nm || !fn) return;
      const co = normCoNm(sm.company);
      if (co) {
        const ck = `${co}|${nm}`;
        if (!fatherByCoName.has(ck)) fatherByCoName.set(ck, fn);
      }
      const prev = fatherByName.get(nm);
      if (!prev) fatherByName.set(nm, { fn, ambiguous: false });
      else if (prev.fn.toLowerCase() !== fn.toLowerCase()) prev.ambiguous = true;
    });
    const ctxSingleCo = (ctx && ctx.co && !RDL_GROUP_COMPANIES[ctx.co]) ? ctx.co : '';
    const staffCellHtml = (nm, co) => {
      const s = String(nm || '').trim();
      const nk = normStaffNm(s);
      const ck = normCoNm(co || ctxSingleCo);
      const any = fatherByName.get(nk);
      const fn = s ? ((ck && fatherByCoName.get(`${ck}|${nk}`)) || (!any || any.ambiguous ? '' : any.fn) || '') : '';
      const alreadyHas = fn && s.toLowerCase().includes('(' + fn.toLowerCase() + ')');
      return esc(s || '-') + (fn && !alreadyHas ? ` <small style="font-weight:400;color:#64748b">(${esc(fn)})</small>` : '');
    };
    const effStaff10 = _rdlResolveFilterName(ctx, 'staff', p.staff, ctx.staff);
    const rows = ctx.payAll.filter(r => {
      if (!inWindow(rowDate(r, ctx.basis), p.from, p.to)) return false;
      if (effStaff10 && effStaff10 !== 'ALL' && r.staff !== effStaff10) return false;
      return true;
    }).sort((a, b) => rowDate(b, ctx.basis).localeCompare(rowDate(a, ctx.basis)));

    const rdlCoRaw = String((ctx && ctx.co) || '').trim();
    const rdlPayCo = !rdlCoRaw || rdlCoRaw === 'ALL'
      ? 'manufacturing-group'
      : (rdlCoRaw === 'Hospitality Group' ? 'industry:Hospitality & Resorts'
        : (rdlCoRaw === 'Trading Group' ? 'industry:Automotive & Heavy Trading'
          : (rdlCoRaw === 'Real Estate Group' ? 'industry:Real Estate & Property'
            : (rdlCoRaw === '4235 Company S.A.L' ? '4235company'
              : (rdlCoRaw === 'Insurance Company' ? 'insurance'
                : rdlCoRaw.toLowerCase().replace(/\s+/g, ''))))));
    const regCalc = (typeof window !== 'undefined' && typeof window.__mfgComputeStaffPayrollRegister === 'function')
      ? window.__mfgComputeStaffPayrollRegister({ company: rdlPayCo, ignoreSearch: true, activeRange: { from: p.from, to: p.to }, inProgressPick: null })
      : null;
    const staffEarnRows = _rdlMergeStaffEarnRows(regCalc && regCalc.staffRows, ctx, effStaff10);

    const sumBase = staffEarnRows.reduce((s, r) => s + Number(r.base || 0), 0);
    const sumReimb = staffEarnRows.reduce((s, r) => s + Number(r.reimb || 0), 0);
    const sumOtSite = staffEarnRows.reduce((s, r) => s + Number(r.ot_pay || 0) + Number(r.site_allow || 0) + Number(r.perk_allow || 0) + Number(r.extras || 0), 0);
    const sumDedAll = staffEarnRows.reduce((s, r) => s + Number(r.late_ded || 0) + Number(r.abs_ded || 0) + Number(r.ded || 0), 0);
    const sumEarned = staffEarnRows.reduce((s, r) => s + Number(r.earnings || 0), 0);
    const sumPaidReg = staffEarnRows.reduce((s, r) => s + Number(r.paid || 0), 0);
    const sumBalReg = staffEarnRows.reduce((s, r) => s + Number(r.balance || 0), 0);

    const E = (typeof window !== 'undefined' && window.MFG_ENTERPRISE) || {};
    const bridge = (typeof window !== 'undefined' && window.__mfgAttPayrollBridge) || null;
    const bridgeHasPayFn = Boolean(bridge && typeof bridge.canViewPayrollDollarAmounts === 'function');
    const entHasPayFn = typeof E.canViewPayrollDollarAmounts === 'function';
    const bridgeCanPay = bridgeHasPayFn ? Boolean(bridge.canViewPayrollDollarAmounts()) : false;
    const canShowPayDollars = Boolean(E.STATE && E.STATE.authed && entHasPayFn && E.canViewPayrollDollarAmounts());
    const canPayUsd = Boolean((bridgeHasPayFn || entHasPayFn) && (!E || !E.STATE || E.STATE.authed) && (!bridgeHasPayFn || bridgeCanPay) && (!entHasPayFn || canShowPayDollars));
    const maskUsd = (v, signed) => (!canPayUsd
      ? '<span class="muted">Restricted</span>'
      : (signed ? fmtUsdSigned(v, 2) : fmtUsd(v, 2)));
    const uiLang = (typeof document !== 'undefined' && document.documentElement && String(document.documentElement.lang || '').toLowerCase()) || 'en';
    const policySummaryText = pol => {
      if (!pol) return 'Per-Minute Engine';
      let s = uiLang.startsWith('ar')
        ? (pol.summaryAr || pol.summaryEn || '')
        : (uiLang.startsWith('fr') ? (pol.summaryFr || pol.summaryEn || '') : (pol.summaryEn || ''));
      if (!canPayUsd) {
        s = String(s)
          .replace(/\$\s*\/\s*Min/gi, 'Per-Min')
          .replace(/\$[\d,.]+/g, 'Restricted');
      }
      return s;
    };
    const fmtMinHrs = (minVal, hrsVal) => {
      const m = Math.round((Number(minVal) || 0) * 10) / 10;
      const h = Number(hrsVal) || 0;
      if (Math.abs(m) < 0.05 && Math.abs(h) < 0.005) return '—';
      const mStr = Math.abs(m - Math.round(m)) < 0.05 ? fmtNum(Math.round(m), 0) : fmtNum(m, 1);
      return `${mStr}m (${fmtNum(h, 2)}h)`;
    };
    const prePaydayMonth = String(p.to || p.from || '').slice(0, 7);
    const fmtAttSplitDate = iso => {
      const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || '').trim());
      return m ? `${m[3]}-${m[2]}-${m[1]}` : (String(iso || '').trim() || '—');
    };

    const totPaid = rows.reduce((s, r) => s + Number(r.paid_usd || 0), 0);
    const viewRows = rows.slice(0, 160);
    const getAuditPillsFn = typeof E.getAttendanceRuleAuditPills === 'function' ? E.getAttendanceRuleAuditPills : null;
    const attSource = Array.isArray(ctx.attAll) ? ctx.attAll : ((rdlSeedRecs && Array.isArray(rdlSeedRecs.attendance)) ? rdlSeedRecs.attendance : []);
    const staffAuditMap = new Map();
    const auditDetailRows = [];
    if (getAuditPillsFn && attSource.length) {
      const attCandidates = [];
      for (let i = 0; i < attSource.length; i++) {
        const a = attSource[i];
        if (!a || a.voided || a.manual_override) continue;
        if (/^(?:config|extra|site|vac|sick)/i.test(String(a.type || ''))) continue;
        const dStr = rowDate(a, ctx.basis);
        if (!inWindow(dStr, p.from, p.to)) continue;
        if (effStaff10 && effStaff10 !== 'ALL' && normStaffNm(a.staff) !== normStaffNm(effStaff10)) continue;
        if (!coMatch(a.company || ctxSingleCo || 'WTC', ctx.co, null)) continue;
        const hasStamped = Boolean(a.rule_audit_late || a.rule_audit_ot);
        const hasEvent = hasStamped || Number(a.overtime_hours || 0) > 0 || Number(a.late_hours || 0) > 0 || Number(a.leave_days || 0) > 0 || Boolean(a.in_time || a.out_time);
        if (!hasEvent) continue;
        attCandidates.push({ row: a, dStr, hasStamped });
      }
      attCandidates.sort((a, b) => (a.hasStamped === b.hasStamped ? b.dStr.localeCompare(a.dStr) : (a.hasStamped ? -1 : 1)));
      let evalBudget = 400;
      for (let i = 0; i < attCandidates.length; i++) {
        const item = attCandidates[i];
        if (!item.hasStamped && evalBudget <= 0) break;
        if (!item.hasStamped) evalBudget--;
        const pills = getAuditPillsFn(item.row, { kind: 'all' }) || [];
        if (!pills.length) continue;
        const coLbl = item.row.company || ctxSingleCo || 'WTC';
        const sk = `${normCoNm(coLbl)}|${normStaffNm(item.row.staff)}`;
        let stRec = staffAuditMap.get(sk);
        if (!stRec) {
          stRec = { lateCount: 0, otCount: 0, pills: [] };
          staffAuditMap.set(sk, stRec);
        }
        pills.forEach(pl => {
          if (pl.kind === 'ot') stRec.otCount++;
          else stRec.lateCount++;
          if (stRec.pills.length < 2 && !stRec.pills.some(x => x.text === pl.text)) stRec.pills.push(pl);
        });
        if (auditDetailRows.length < 120) {
          auditDetailRows.push({ row: item.row, dStr: item.dStr, pills, coLbl });
        }
      }
      auditDetailRows.sort((a, b) => b.dStr.localeCompare(a.dStr));
    }

    const attSeedList = staffEarnRows.length
      ? staffEarnRows.slice(0, 120)
      : ((p.staff && p.staff !== 'ALL')
        ? [{ staff: p.staff, company: ctxSingleCo || 'WTC', base: 0, reimb: 0, ot_pay: 0, site_allow: 0, perk_allow: 0, extras: 0, late_ded: 0, abs_ded: 0, ded: 0, earnings: 0, paid: 0, balance: 0 }]
        : []);
    const attBreakdowns = (bridge && typeof bridge.computeStaffAttendancePeriodBreakdown === 'function')
      ? attSeedList.map(sr => {
        const coName = sr.company || ctxSingleCo || 'WTC';
        const bk = bridge.computeStaffAttendancePeriodBreakdown(sr.staff, coName, {
          fromDate: p.from,
          toDate: p.to,
          strictCalendarDates: true,
          reconcileStaffRow: sr
        });
        return { sr, bk };
      }).filter(item => item && item.bk)
      : [];

    const hasAttRows = attBreakdowns.some(item =>
      item.bk.logsCount > 0 || item.bk.otMin > 0 || item.bk.lateBilledMin > 0 || item.bk.absDays > 0 || Math.abs(item.bk.extUsd || 0) > 0.005 || (p.staff && p.staff !== 'ALL')
    );

    const attTotals = attBreakdowns.reduce((acc, item) => {
      const b = item.bk;
      acc.otMin += Number(b.otMin || 0);
      acc.otHours += Number(b.otHours || 0);
      acc.otPay += Number(b.otPayUsd || 0);
      acc.lateRawMin += Number(b.lateRawMin || 0);
      acc.lateBilledMin += Number(b.lateBilledMin || 0);
      acc.lateHours += Number(b.lateHours || 0);
      acc.lateDed += Number(b.lateDedUsd || 0);
      acc.absDays += Number(b.absDays || 0);
      acc.absDed += Number(b.absDedUsd || 0);
      acc.extUsd += Number(b.extUsd || 0);
      acc.netAttUsd += Number(b.netAttUsd || 0);
      acc.missingOut += Number(b.missingOutCount || 0);
      return acc;
    }, { otMin: 0, otHours: 0, otPay: 0, lateRawMin: 0, lateBilledMin: 0, lateHours: 0, lateDed: 0, absDays: 0, absDed: 0, extUsd: 0, netAttUsd: 0, missingOut: 0 });

    const singleItem = (p.staff && p.staff !== 'ALL' && attBreakdowns.length) ? attBreakdowns[0] : null;
    const singlePayslipHtml = singleItem ? (() => {
      const b = singleItem.bk;
      const sr = singleItem.sr || {};
      const wins = Array.isArray(b.windows) ? b.windows : [];
      const coDisp = b.company || ctxSingleCo || sr.company || 'WTC';
      const rateBadge = canPayUsd
        ? `Hourly ${fmtUsd(b.hrRateUsd || 0, 2)} (${fmtUsd(b.perMinRateUsd || 0, 4)} / min)`
        : 'Hourly Rate: Restricted';
      const missPill = b.missingOutCount > 0
        ? `<span style="display:inline-block;margin-inline-start:8px;padding:2px 8px;border-radius:999px;background:#fef3c7;border:1px solid #f59e0b;color:#92400e;font-size:11px;font-weight:700">${fmtNum(b.missingOutCount, 0)} Missing OUT</span>`
        : '';
      return `
        <div id="rdlSingleStaffPayslipCard" class="rdl-payslip-card" style="margin:8px 0 12px;padding:12px 14px;border:1px solid #d4b886;border-radius:10px;background:#fffdf8">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:8px">
            <div>
              <div style="font-size:13px;font-weight:800;color:#1e293b">${staffCellHtml(b.staff, coDisp)} ${ctxSingleCo ? '' : `<small style="font-weight:600;color:#64748b">- ${esc(coDisp)}</small>`}${missPill}</div>
              <div style="font-size:11px;color:#475569;margin-top:2px">Period ${esc(b.fromDate)} to ${esc(b.toDate)} · ${esc(rateBadge)} · ${fmtNum(b.logsCount || 0, 0)} attendance logs</div>
            </div>
            <button type="button" id="rdlOpenPrePaydayCardBtn" class="btn btn-ghost-bar no-print" data-rdl-prepayday-staff="${esc(b.staff)}" data-rdl-prepayday-co="${esc(coDisp)}" data-rdl-prepayday-ym="${esc(prePaydayMonth)}" style="font-size:11px;padding:5px 10px;border:1px solid #c0892f;color:#8a5a14;background:#fffaf0;border-radius:7px;font-weight:700;cursor:pointer">Pre-Payday Card</button>
          </div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;margin-bottom:8px">
            <div style="padding:6px 8px;background:#ffffff;border:1px solid #e2e8f0;border-radius:7px">
              <div style="font-size:10px;color:#64748b;text-transform:uppercase">${canPayUsd ? 'Overtime (+$)' : 'Overtime'}</div>
              <div style="font-size:12px;font-weight:700;color:#15803d">${esc(fmtMinHrs(b.otMin, b.otHours))} · ${canPayUsd ? `+${fmtUsd(b.otPayUsd || 0, 2)}` : 'Restricted'}</div>
            </div>
            <div style="padding:6px 8px;background:#ffffff;border:1px solid #e2e8f0;border-radius:7px">
              <div style="font-size:10px;color:#64748b;text-transform:uppercase">${canPayUsd ? 'Lateness (-$)' : 'Lateness'}</div>
              <div style="font-size:12px;font-weight:700;color:#b91c1c">${esc(fmtMinHrs(b.lateBilledMin, b.lateHours))}${b.lateRawMin !== b.lateBilledMin ? ` (raw ${fmtNum(b.lateRawMin, 0)}m)` : ''} · ${canPayUsd ? `-${fmtUsd(b.lateDedUsd || 0, 2)}` : 'Restricted'}</div>
            </div>
            <div style="padding:6px 8px;background:#ffffff;border:1px solid #e2e8f0;border-radius:7px">
              <div style="font-size:10px;color:#64748b;text-transform:uppercase">${canPayUsd ? 'Absence (-$)' : 'Absence'}</div>
              <div style="font-size:12px;font-weight:700;color:#b91c1c">${fmtNum(b.absDays || 0, 1)}d · ${canPayUsd ? `-${fmtUsd(b.absDedUsd || 0, 2)}` : 'Restricted'}</div>
            </div>
            <div style="padding:6px 8px;background:#ffffff;border:1px solid #e2e8f0;border-radius:7px">
              <div style="font-size:10px;color:#64748b;text-transform:uppercase">${canPayUsd ? 'Extras (+/-$)' : 'Extras'}</div>
              <div style="font-size:12px;font-weight:700;color:#334155">${canPayUsd ? fmtUsdSigned(b.extUsd || 0, 2) : 'Restricted'}</div>
            </div>
            <div style="padding:6px 8px;background:#ffffff;border:1px solid #e2e8f0;border-radius:7px">
              <div style="font-size:10px;color:#64748b;text-transform:uppercase">Net Att. Impact</div>
              <div style="font-size:12px;font-weight:800;color:#1e293b">${canPayUsd ? fmtUsdSigned(b.netAttUsd || 0, 2) : 'Restricted'}</div>
            </div>
          </div>
          <div style="font-size:11px;color:#334155;line-height:1.45">
            ${wins.map((w, idx) => `
              <div style="${idx > 0 ? 'margin-top:3px;' : ''}">
                <strong>${wins.length > 1 ? `Window ${idx + 1} (${esc(fmtAttSplitDate(w.fromDate))} to ${esc(fmtAttSplitDate(w.toDate))})` : 'Active Policy'}:</strong>
                ${esc(policySummaryText(w.policy))}
              </div>
            `).join('')}
          </div>
        </div>`;
    })() : '';

    let secSeq = 0;
    const earnSecNum = staffEarnRows.length ? ++secSeq : 0;
    const attSecNum = (hasAttRows && attBreakdowns.length) ? ++secSeq : 0;
    const nextSecNum = ++secSeq;
    const auditSecNum = auditDetailRows.length ? ++secSeq : 0;
    const attBreakdownHtml = (hasAttRows && attBreakdowns.length) ? `
      <div class="rdl-section-title" style="margin:10px 0 6px;font-weight:700;font-size:11px;text-transform:uppercase;letter-spacing:0.04em;color:#334155">${attSecNum} · Attendance &amp; Minute Breakdown (${fmtNum(attBreakdowns.length, 0)} Staff)</div>
      <div id="rdlPayslipAttBreakdown">
        ${singlePayslipHtml}
        <table class="rdl-table" style="margin-bottom:14px">
          <thead>
            <tr>
              <th>Staff Member</th>
              ${ctxSingleCo ? '' : '<th>Co.</th>'}
              <th>Policy Mode &amp; Rules</th>
              <th class="num">OT Min / Hrs</th>
              <th class="num">${canPayUsd ? 'OT Pay (+$)' : 'OT Pay'}</th>
              <th class="num">Late Billed (Raw)</th>
              <th class="num">${canPayUsd ? 'Late Ded. (-$)' : 'Late Ded.'}</th>
              <th class="num">${canPayUsd ? 'Absence (-$)' : 'Absence'}</th>
              <th class="num">${canPayUsd ? 'Extras (+/-$)' : 'Extras'}</th>
              <th class="num">${canPayUsd ? 'Net Att. (+/-$)' : 'Net Att.'}</th>
            </tr>
          </thead>
          <tbody>
            ${attBreakdowns.map(({ bk }) => {
              const wins = Array.isArray(bk.windows) ? bk.windows : [];
              const firstPol = (wins[0] && wins[0].policy) || null;
              const splitBadge = bk.hasPolicySplit
                ? ` <span style="display:inline-block;padding:1px 6px;border-radius:999px;background:#fef3c7;border:1px solid #f59e0b;color:#92400e;font-size:10px;font-weight:700">${wins.length} Policy Split</span>`
                : '';
              const missBadge = bk.missingOutCount > 0
                ? ` <span style="display:inline-block;padding:1px 6px;border-radius:999px;background:#fff7ed;border:1px solid #fb923c;color:#9a3412;font-size:10px;font-weight:700">${fmtNum(bk.missingOutCount, 0)} Missing OUT</span>`
                : '';
              const polCol = bk.hasPolicySplit
                ? `${wins.length} mid-period rules${splitBadge}`
                : esc(policySummaryText(firstPol));
              const otMoneyCell = !canPayUsd
                ? '<span class="muted">Restricted</span>'
                : (Math.abs(bk.otPayUsd || 0) > 0.005 ? `+${fmtUsd(bk.otPayUsd, 2)}` : '—');
              const lateTxt = bk.lateBilledMin > 0 || bk.lateRawMin > 0
                ? `${fmtMinHrs(bk.lateBilledMin, bk.lateHours)}${bk.lateRawMin !== bk.lateBilledMin ? ` (raw ${fmtNum(bk.lateRawMin, 0)}m)` : ''}`
                : '—';
              const lateMoneyCell = !canPayUsd
                ? '<span class="muted">Restricted</span>'
                : (Math.abs(bk.lateDedUsd || 0) > 0.005 ? `-${fmtUsd(bk.lateDedUsd, 2)}` : '—');
              const absCell = bk.absDays > 0 || Math.abs(bk.absDedUsd || 0) > 0.005
                ? `${fmtNum(bk.absDays || 0, 1)}d${canPayUsd ? ` (-${fmtUsd(bk.absDedUsd || 0, 2)})` : ''}`
                : '—';
              const extCell = !canPayUsd
                ? '<span class="muted">Restricted</span>'
                : (Math.abs(bk.extUsd || 0) > 0.005 ? fmtUsdSigned(bk.extUsd, 2) : '—');
              const netCell = !canPayUsd
                ? '<span class="muted">Restricted</span>'
                : fmtUsdSigned(bk.netAttUsd || 0, 2);
              const subRowsHtml = (bk.hasPolicySplit && wins.length > 1) ? wins.map((w, wi) => `
                <tr class="rdl-subtotal-row rdl-att-split-subrow" style="background:#fffdf7;font-size:11px;color:#475569">
                  <td style="padding-inline-start:18px">Split ${wi + 1}: ${esc(fmtAttSplitDate(w.fromDate))} to ${esc(fmtAttSplitDate(w.toDate))}</td>
                  ${ctxSingleCo ? '' : `<td>${esc(bk.company || 'WTC')}</td>`}
                  <td>${esc(policySummaryText(w.policy))}</td>
                  <td class="num">${esc(fmtMinHrs(w.otMin, w.otHours))}</td>
                  <td class="num">${!canPayUsd ? '<span class="muted">Restricted</span>' : (Math.abs(w.otPayUsd || 0) > 0.005 ? `+${fmtUsd(w.otPayUsd, 2)}` : '—')}</td>
                  <td class="num">${w.lateBilledMin > 0 || w.lateRawMin > 0 ? esc(`${fmtMinHrs(w.lateBilledMin, w.lateHours)}${w.lateRawMin !== w.lateBilledMin ? ` (raw ${fmtNum(w.lateRawMin, 0)}m)` : ''}`) : '—'}</td>
                  <td class="num">${!canPayUsd ? '<span class="muted">Restricted</span>' : (Math.abs(w.lateDedUsd || 0) > 0.005 ? `-${fmtUsd(w.lateDedUsd, 2)}` : '—')}</td>
                  <td class="num">${w.absDays > 0 || Math.abs(w.absDedUsd || 0) > 0.005 ? `${fmtNum(w.absDays || 0, 1)}d${canPayUsd ? ` (-${fmtUsd(w.absDedUsd || 0, 2)})` : ''}` : '—'}</td>
                  <td class="num">${!canPayUsd ? '<span class="muted">Restricted</span>' : (Math.abs(w.extUsd || 0) > 0.005 ? fmtUsdSigned(w.extUsd, 2) : '—')}</td>
                  <td class="num">${!canPayUsd ? '<span class="muted">Restricted</span>' : fmtUsdSigned(w.netAttUsd || 0, 2)}</td>
                </tr>
              `).join('') : '';
              return `
                <tr>
                  <td class="bold">${staffCellHtml(bk.staff, bk.company)}${missBadge} <button type="button" class="no-print" data-rdl-prepayday-staff="${esc(bk.staff)}" data-rdl-prepayday-co="${esc(bk.company || '')}" data-rdl-prepayday-ym="${esc(prePaydayMonth)}" data-ui-tip="Open Pre-Payday Attendance Card" style="margin-inline-start:6px;padding:1px 6px;font-size:10px;border:1px solid #d4b886;border-radius:5px;background:#fffaf0;color:#8a5a14;cursor:pointer">Card</button></td>
                  ${ctxSingleCo ? '' : `<td>${esc(bk.company || 'WTC')}</td>`}
                  <td style="font-size:11px">${polCol}</td>
                  <td class="num">${esc(fmtMinHrs(bk.otMin, bk.otHours))}</td>
                  <td class="num" style="color:#15803d">${otMoneyCell}</td>
                  <td class="num">${esc(lateTxt)}</td>
                  <td class="num" style="color:#b91c1c">${lateMoneyCell}</td>
                  <td class="num" style="color:#b91c1c">${absCell}</td>
                  <td class="num">${extCell}</td>
                  <td class="num bold">${netCell}</td>
                </tr>
                ${subRowsHtml}`;
            }).join('')}
          </tbody>
          <tfoot>
            <tr class="rdl-total-row">
              <td colspan="${ctxSingleCo ? 2 : 3}">TOTAL ATTENDANCE MINUTE BREAKDOWN (${fmtNum(attBreakdowns.length, 0)} staff)</td>
              <td class="num">${esc(fmtMinHrs(attTotals.otMin, attTotals.otHours))}</td>
              <td class="num">${!canPayUsd ? 'Restricted' : `+${fmtUsd(attTotals.otPay, 2)}`}</td>
              <td class="num">${esc(fmtMinHrs(attTotals.lateBilledMin, attTotals.lateHours))}</td>
              <td class="num">${!canPayUsd ? 'Restricted' : `-${fmtUsd(attTotals.lateDed, 2)}`}</td>
              <td class="num">${fmtNum(attTotals.absDays, 1)}d${canPayUsd ? ` (-${fmtUsd(attTotals.absDed, 2)})` : ''}</td>
              <td class="num">${!canPayUsd ? 'Restricted' : (Math.abs(attTotals.extUsd || 0) > 0.005 ? fmtUsdSigned(attTotals.extUsd, 2) : '—')}</td>
              <td class="num">${!canPayUsd ? 'Restricted' : fmtUsdSigned(attTotals.netAttUsd, 2)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    ` : '';

    const summaryHtml = (staffEarnRows.length || attBreakdownHtml) ? `
      ${staffEarnRows.length ? `
        <div class="rdl-section-title" style="margin:6px 0 6px;font-weight:700;font-size:11px;text-transform:uppercase;letter-spacing:0.04em;color:#334155">${earnSecNum} · Staff Earnings, Transportation / Reimbursement &amp; Remaining Balance (${fmtNum(staffEarnRows.length, 0)} Staff)</div>
        <table class="rdl-table" style="margin-bottom:14px">
          <thead>
            <tr>
              <th>Staff Member</th>
              ${ctxSingleCo ? '' : '<th>Co.</th>'}
              <th class="num">${canPayUsd ? 'Base ($)' : 'Base'}</th>
              <th class="num">${canPayUsd ? 'Transp. / Reimb. ($)' : 'Transp. / Reimb.'}</th>
              <th class="num">${canPayUsd ? 'OT, Site, Perks &amp; Extras ($)' : 'OT, Site, Perks &amp; Extras'}</th>
              <th class="num">${canPayUsd ? 'Deductions ($)' : 'Deductions'}</th>
              <th class="num">${canPayUsd ? 'Net Earned ($)' : 'Net Earned'}</th>
              <th class="num">${canPayUsd ? 'Paid ($)' : 'Paid'}</th>
              <th class="num">${canPayUsd ? 'Balance ($)' : 'Balance'}</th>
            </tr>
          </thead>
          <tbody>
            ${staffEarnRows.slice(0, 120).map(sr => {
              const otSite = Number(sr.ot_pay || 0) + Number(sr.site_allow || 0) + Number(sr.perk_allow || 0) + Number(sr.extras || 0);
              const dedTot = Number(sr.late_ded || 0) + Number(sr.abs_ded || 0) + Number(sr.ded || 0);
              const stAud = staffAuditMap.get(`${normCoNm(sr.company || 'WTC')}|${normStaffNm(sr.staff)}`);
              const stAudHtml = stAud
                ? `<div style="margin-top:2px;display:flex;gap:4px;flex-wrap:wrap;align-items:center">${stAud.pills.map(pl => `<span class="att-rule-audit-pill ${esc(pl.tone)}" data-rule-audit-kind="${esc(pl.kind)}">${esc(pl.text)}</span>`).join(' ')}${(stAud.lateCount + stAud.otCount) > stAud.pills.length ? `<span class="att-rule-audit-pill is-meta">+${stAud.lateCount + stAud.otCount - stAud.pills.length} rules</span>` : ''}</div>`
                : '';
              return `
              <tr>
                <td class="bold">${staffCellHtml(sr.staff, sr.company)}${stAudHtml}</td>
                ${ctxSingleCo ? '' : `<td>${esc(sr.company || 'WTC')}</td>`}
                <td class="num">${maskUsd(sr.base || 0, false)}</td>
                <td class="num">${!canPayUsd ? '<span class="muted">Restricted</span>' : (sr.reimb ? fmtUsd(sr.reimb, 2) : '—')}</td>
                <td class="num">${!canPayUsd ? '<span class="muted">Restricted</span>' : (Math.abs(otSite) > 0.005 ? fmtUsdSigned(otSite, 2) : '—')}</td>
                <td class="num">${!canPayUsd ? '<span class="muted">Restricted</span>' : (dedTot > 0.005 ? fmtUsd(dedTot, 2) : '—')}</td>
                <td class="num bold">${maskUsd(sr.earnings || 0, false)}</td>
                <td class="num">${maskUsd(sr.paid || 0, false)}</td>
                <td class="num bold">${maskUsd(sr.balance || 0, true)}</td>
              </tr>`;
            }).join('')}
          </tbody>
          <tfoot>
            <tr class="rdl-total-row">
              <td colspan="${ctxSingleCo ? 1 : 2}">TOTAL STAFF PAYROLL SUMMARY (${fmtNum(staffEarnRows.length, 0)} staff)</td>
              <td class="num">${canPayUsd ? fmtUsd(sumBase, 2) : 'Restricted'}</td>
              <td class="num">${canPayUsd ? fmtUsd(sumReimb, 2) : 'Restricted'}</td>
              <td class="num">${canPayUsd ? fmtUsdSigned(sumOtSite, 2) : 'Restricted'}</td>
              <td class="num">${canPayUsd ? fmtUsd(sumDedAll, 2) : 'Restricted'}</td>
              <td class="num">${canPayUsd ? fmtUsd(sumEarned, 2) : 'Restricted'}</td>
              <td class="num">${canPayUsd ? fmtUsd(sumPaidReg, 2) : 'Restricted'}</td>
              <td class="num">${canPayUsd ? fmtUsdSigned(sumBalReg, 2) : 'Restricted'}</td>
            </tr>
          </tfoot>
        </table>
      ` : ''}
      ${attBreakdownHtml}
    ` : '';

    const vouchersTitleHtml = (staffEarnRows.length || attBreakdownHtml || auditDetailRows.length)
      ? `<div class="rdl-section-title" style="margin:10px 0 6px;font-weight:700;font-size:11px;text-transform:uppercase;letter-spacing:0.04em;color:#334155">${nextSecNum} · Salary Disbursement Vouchers (${fmtNum(rows.length, 0)} Entries)</div>`
      : '';
    const auditTableHtml = auditDetailRows.length ? `
      <div class="rdl-section-title" style="margin:14px 0 6px;font-weight:700;font-size:11px;text-transform:uppercase;letter-spacing:0.04em;color:#334155">${auditSecNum} · Daily Attendance Rule-Audit &amp; Policy Exceptions (${fmtNum(auditDetailRows.length, 0)} Days)</div>
      <table class="rdl-table" id="rdlPayRuleAuditTable" style="margin-bottom:10px">
        <thead>
          <tr>
            <th>Date</th>
            <th>Staff Member</th>
            <th>Co.</th>
            <th>Clock IN / OUT</th>
            <th>Rule Audit</th>
            <th class="num">Billable OT / Late</th>
            ${canPayUsd ? '<th class="num">Net Impact ($)</th>' : ''}
          </tr>
        </thead>
        <tbody>
          ${auditDetailRows.map(item => {
            const r = item.row;
            const clockStr = [r.in_time ? `IN ${r.in_time}` : '', r.out_time ? `OUT ${r.out_time}` : ''].filter(Boolean).join(' · ') || '—';
            const otMin = r.approved_ot_min != null ? Math.round(Number(r.approved_ot_min)) : Math.round(Number(r.overtime_hours || 0) * 60);
            const lateMin = r.billable_late_min != null ? Math.round(Number(r.billable_late_min)) : Math.round(Number(r.late_hours || 0) * 60);
            const billStr = [
              otMin > 0 ? `+${otMin}m OT` : '',
              Number(r.leave_days || 0) >= 0.5 ? `${fmtNum(r.leave_days, 1)}d Penalty` : (lateMin > 0 ? `-${lateMin}m Late` : '')
            ].filter(Boolean).join(' / ') || '0m';
            const impUsd = !canPayUsd ? 0 : ((r.payroll_impact_usd != null && Number.isFinite(Number(r.payroll_impact_usd)))
              ? Number(r.payroll_impact_usd)
              : (typeof E.computeAttendanceRowDollarImpact === 'function'
                ? Number((E.computeAttendanceRowDollarImpact(r) || {}).netImpactUsd || 0)
                : 0));
            return `
              <tr>
                <td class="mono">${esc(fmtAttSplitDate(item.dStr))}</td>
                <td class="bold">${staffCellHtml(r.staff, item.coLbl)}</td>
                <td>${esc(item.coLbl)}</td>
                <td class="mono">${esc(clockStr)}</td>
                <td>${item.pills.map(pl => `<span class="att-rule-audit-pill ${esc(pl.tone)}" data-rule-audit-kind="${esc(pl.kind)}">${esc(pl.text)}</span>`).join(' ')}</td>
                <td class="num mono">${esc(billStr)}</td>
                ${canPayUsd ? `<td class="num">${Math.abs(impUsd) > 0.005 ? fmtUsdSigned(impUsd, 2) : '—'}</td>` : ''}
              </tr>`;
          }).join('')}
        </tbody>
      </table>
    ` : '';

    return `
      ${sheetHeaderHtml(meta, ctx.co, `Period ${p.from} to ${p.to} · Staff: ${p.staff === 'ALL' ? 'All Staff' : p.staff} · ${staffEarnRows.length} staff · ${rows.length} disbursement entries`)}
      ${summaryHtml}
      ${vouchersTitleHtml}
      <table class="rdl-table">
        <thead>
          <tr>
            <th>Date</th>
            <th>Staff Member</th>
            <th>Payroll Period</th>
            <th>Method</th>
            <th class="num">${canPayUsd ? 'Disbursed ($)' : 'Disbursed'}</th>
          </tr>
        </thead>
        <tbody>
          ${viewRows.map(r => `
            <tr>
              <td class="mono">${esc(fmtAttSplitDate(rowDate(r, ctx.basis)))}</td>
              <td class="bold">${staffCellHtml(r.staff, r.company)}</td>
              <td>${esc((r.role && r.role !== '-') ? r.role : '—')}</td>
              <td>${esc(r.type || 'Cash')}</td>
              <td class="num bold">${maskUsd(r.paid_usd, false)}</td>
            </tr>
          `).join('')}
        </tbody>
        <tfoot>
          <tr class="rdl-total-row">
            <td colspan="4">TOTAL SALARY DISBURSEMENTS (${fmtNum(rows.length, 0)} entries)</td>
            <td class="num">${canPayUsd ? fmtUsd(totPaid, 2) : 'Restricted'}</td>
          </tr>
        </tfoot>
      </table>
      ${auditTableHtml}
      ${sheetFooterHtml(ctx.co, 1, 1)}
    `;
  }

  function render11RawMaterial(meta, ctx) {
    const lRm11 = _rdlSeatLens(ctx);
    if (!lRm11.books && !lRm11.expenses) {
      return renderRdlRestrictedSheet(meta, ctx.co, 'Raw Material Intake', 'Restricted by seat permissions');
    }
    const p = ctx.rdl.params;
    const effSup11 = _rdlResolveFilterName(ctx, 'supplier', p.supplier, ctx.suppliers);
    const rows = ctx.rmAll.filter(r => {
      if (!inWindow(rowDate(r, ctx.basis), p.from, p.to)) return false;
      if (effSup11 && effSup11 !== 'ALL' && r.supplier !== effSup11) return false;
      return true;
    }).sort((a, b) => rowDate(b, ctx.basis).localeCompare(rowDate(a, ctx.basis)));

    const totQty = rows.reduce((s, r) => s + Number(r.qty || 0), 0);
    const totUsd = rows.reduce((s, r) => s + Number(r.total_usd || 0), 0);
    const totPaid = rows.reduce((s, r) => s + Number(r.paid_usd || 0), 0);
    const viewRows = rows.slice(0, 160);

    return `
      ${sheetHeaderHtml(meta, ctx.co, `Period ${p.from} to ${p.to} · Supplier: ${p.supplier === 'ALL' ? 'All Suppliers' : p.supplier} · ${rows.length} intake tickets`)}
      <table class="rdl-table">
        <thead>
          <tr>
            <th>Date</th>
            <th>Voucher / Ticket</th>
            <th>Material</th>
            <th>Supplier</th>
            <th>Driver / Plate</th>
            <th class="num">Qty</th>
            <th>Unit</th>
            <th class="num">Unit Price ($)</th>
            <th class="num">Total ($)</th>
            <th class="num">Paid ($)</th>
          </tr>
        </thead>
        <tbody>
          ${viewRows.map(r => `
            <tr>
              <td class="mono">${esc(rowDate(r, ctx.basis))}</td>
              <td class="mono">${esc(r.voucher || r.name || '-')}</td>
              <td class="bold">${esc(r.material || '-')}</td>
              <td>${esc(r.supplier || '-')}</td>
              <td>${esc(r.driver || r.plate || '-')}</td>
              <td class="num">${fmtNum(r.qty, 2)}</td>
              <td>${esc(r.unit || 'Ton')}</td>
              <td class="num">${fmtUsd(r.unit_price, 2)}</td>
              <td class="num bold">${fmtUsd(r.total_usd, 2)}</td>
              <td class="num">${lRm11.books ? fmtUsd(r.paid_usd, 2) : 'Restricted'}</td>
            </tr>
          `).join('')}
        </tbody>
        <tfoot>
          <tr class="rdl-total-row">
            <td colspan="5">TOTAL RAW MATERIAL INTAKE (${fmtNum(rows.length, 0)} deliveries)</td>
            <td class="num">${fmtNum(totQty, 2)}</td>
            <td>Ton / m³</td>
            <td class="num">${fmtUsd(totQty > 0 ? totUsd / totQty : 0, 2)}</td>
            <td class="num">${fmtUsd(totUsd, 2)}</td>
            <td class="num">${lRm11.books ? fmtUsd(totPaid, 2) : 'Restricted'}</td>
          </tr>
        </tfoot>
      </table>
      ${sheetFooterHtml(ctx.co, 1, 1)}
    `;
  }

  function render12FuelLog(meta, ctx) {
    const p = ctx.rdl.params;
    const rows = ctx.fuelAll.filter(r => {
      if (!inWindow(rowDate(r, ctx.basis), p.from, p.to)) return false;
      if (p.equipType && p.equipType !== 'ALL' && r.equip_type !== p.equipType) return false;
      if (p.equipment && p.equipment !== 'ALL' && r.equip !== p.equipment) return false;
      if (p.driver && p.driver !== 'ALL' && r.driver !== p.driver) return false;
      return true;
    }).sort((a, b) => rowDate(b, ctx.basis).localeCompare(rowDate(a, ctx.basis)));

    const totLiters = rows.reduce((s, r) => s + Number(r.liters || 0), 0);
    // The register prints what the ledger books: the purchase cost of the diesel drawn (moving average of the litres
    // in the tank, price_per_l / total_usd), so its total ties to the 601 / 311 fuel lines. Average rate over the
    // litres that carry a value (lubricant and refill slips, or no priced purchase, = no value).
    // A slip partly covered by a station purchase counts only the litres drawn from the tank.
    const totUsd = rows.reduce((s, r) => s + Number(r.total_usd || 0), 0);
    const pricedLiters = rows.reduce((s, r) => s + (Number(r.total_usd) > 0 ? Number(r.liters || 0) - Number(r.station_l || 0) : 0), 0);
    // Decided for the reading seat at print time (the statement data is cached across seats).
    const mayFuel = makeFuelMoneyGate();
    const anyRateHidden = rows.some(r => !mayFuel(r.co));
    const viewRows = rows.slice(0, 160);

    return `
      ${sheetHeaderHtml(meta, ctx.co, `Period ${p.from} to ${p.to} · Type: ${p.equipType || 'ALL'} · Equipment: ${p.equipment || 'ALL'} · Driver: ${p.driver || 'ALL'} · ${rows.length} dispensings`)}
      <table class="rdl-table">
        <thead>
          <tr>
            <th>Date</th>
            <th>Voucher</th>
            <th>Equipment / Truck</th>
            <th>Equip. Type</th>
            <th>Driver</th>
            <th class="num">Odometer / Hrs</th>
            <th class="num">Liters (L)</th>
            <th class="num">Rate ($/L)</th>
            <th class="num">Total ($)</th>
          </tr>
        </thead>
        <tbody>
          ${viewRows.map(r => `
            <tr>
              <td class="mono">${esc(rowDate(r, ctx.basis))}</td>
              <td class="mono">${esc(r.voucher || r.name || '-')}</td>
              <td class="bold">${esc(r.equip || '-')}</td>
              <td>${esc(r.equip_type || 'Truck')}</td>
              <td>${esc(r.driver || '-')}</td>
              <td class="num">${r.odometer ? fmtNum(r.odometer, r.meter_unit === 'h' && r.odometer % 1 !== 0 ? 1 : 0) + (r.meter_unit ? ' ' + r.meter_unit : '') : '-'}</td>
              <td class="num bold">${fmtNum(r.liters, 1)}</td>
              <td class="num">${mayFuel(r.co) && Number(r.price_per_l) > 0 ? fmtUsd(r.price_per_l, 3) : '-'}</td>
              <td class="num bold">${mayFuel(r.co) && Number(r.total_usd) > 0 ? fmtUsd(r.total_usd, 2) : '-'}</td>
            </tr>
          `).join('')}
        </tbody>
        <tfoot>
          <tr class="rdl-total-row">
            <td colspan="6">TOTAL DIESEL & FLEET FUEL LOG (${fmtNum(rows.length, 0)} fills)</td>
            <td class="num">${fmtNum(totLiters, 1)}</td>
            <td class="num">${!anyRateHidden && totUsd > 0 && pricedLiters > 0 ? fmtUsd(totUsd / pricedLiters, 2) : '-'}</td>
            <td class="num">${!anyRateHidden && totUsd > 0 ? fmtUsd(totUsd, 2) : '-'}</td>
          </tr>
        </tfoot>
      </table>
      ${sheetFooterHtml(ctx.co, 1, 1)}
    `;
  }

  function render13AgedReceivables(meta, ctx) {
    const lAr13 = _rdlSeatLens(ctx);
    const asof = ctx.rdl.params.asof || ctx.rdl.params.to;
    const custFilter = _rdlResolveFilterName(ctx, 'customer', ctx.rdl.params.customer, ctx.customers);
    const asofMs = new Date(asof + 'T00:00:00Z').getTime() || Date.now();

    const byCust = new Map();
    const ensureCust = (c, d) => {
      if (!byCust.has(c)) {
        byCust.set(c, { customer: c, posTickets: [], crReturnUsd: 0, paid: 0, billed: 0, b0_30: 0, b31_60: 0, b61_90: 0, b90p: 0, totalBal: 0, lastDate: d });
      }
      const g = byCust.get(c);
      if (d > g.lastDate) g.lastDate = d;
      return g;
    };

    (ctx.arLedgerAll || ctx.salesAll).forEach(r => {
      const d = rowDate(r, ctx.basis);
      if (!d || d > asof) return;
      const c = r.customer || 'Walk-in Customer';
      if (custFilter && custFilter !== 'ALL' && c !== custFilter) return;
      if (lAr13.books && r.is_receipt_row) {
        const g = ensureCust(c, d);
        g.paid += Number(r.paid_usd || 0);
      } else if (r.is_credit) {
        const tot = Number(r.total_usd || 0);
        if (Math.abs(tot) < 0.005) return;
        const g = ensureCust(c, d);
        g.billed += tot;
        if (tot > 0) g.posTickets.push({ d, amt: tot });
        else g.crReturnUsd += Math.abs(tot);
      }
    });

    byCust.forEach(g => {
      g.posTickets.sort((a, b) => a.d.localeCompare(b.d));
      const totalCredits = g.paid + g.crReturnUsd;
      let pool = Math.max(0, totalCredits);
      g.posTickets.forEach(tk => {
        const used = Math.min(pool, tk.amt);
        pool -= used;
        const rem = tk.amt - used;
        if (rem > 0.005) {
          const ageDays = Math.max(0, Math.floor((asofMs - (new Date(tk.d + 'T00:00:00Z').getTime() || asofMs)) / 86400000));
          if (ageDays <= 30) g.b0_30 += rem;
          else if (ageDays <= 60) g.b31_60 += rem;
          else if (ageDays <= 90) g.b61_90 += rem;
          else g.b90p += rem;
        }
      });
      if (pool > 0.005) g.b0_30 -= pool;
      if (totalCredits < -0.005) g.b0_30 += Math.abs(totalCredits);
      g.totalBal = g.billed - g.paid;
    });

    const rows = [...byCust.values()]
      .filter(g => lAr13.books
        ? (Math.abs(g.totalBal) > 0.01 || Math.abs(g.billed) > 0.01 || Math.abs(g.paid) > 0.01)
        : Math.abs(g.billed) > 0.01)
      .sort((a, b) => lAr13.books ? (b.totalBal - a.totalBal) : (b.billed - a.billed))
      .slice(0, 450);

    const sum = k => rows.reduce((s, r) => s + r[k], 0);

    return `
      ${sheetHeaderHtml(meta, ctx.co, `As at ${asof} · Customer: ${custFilter === 'ALL' ? 'All Customers' : custFilter} · FIFO 30/60/90+ Day Aging Buckets`)}
      <table class="rdl-table">
        <thead>
          <tr>
            <th>Customer (Account 411)</th>
            <th class="num">${(!ctx.ind || ctx.ind === 'Manufacturing') ? 'Credit Sales TTC ($)' : 'Credit Billed ($)'}</th>
            <th class="num">Settled ($)</th>
            <th class="num">0–30 Days ($)</th>
            <th class="num">31–60 Days ($)</th>
            <th class="num">61–90 Days ($)</th>
            <th class="num">90+ Days ($)</th>
            <th class="num">Net Receivable ($)</th>
            <th>Last Activity</th>
          </tr>
        </thead>
        <tbody>
          ${rows.map(r => `
            <tr>
              <td class="bold">${esc(r.customer)}</td>
              <td class="num">${fmtUsd(r.billed)}</td>
              <td class="num">${lAr13.books ? fmtUsd(r.paid) : 'Restricted'}</td>
              <td class="num">${lAr13.books ? fmtUsdSigned(r.b0_30) : 'Restricted'}</td>
              <td class="num">${lAr13.books ? fmtUsdSigned(r.b31_60) : 'Restricted'}</td>
              <td class="num">${lAr13.books ? fmtUsdSigned(r.b61_90) : 'Restricted'}</td>
              <td class="num">${lAr13.books ? fmtUsdSigned(r.b90p) : 'Restricted'}</td>
              <td class="num bold">${lAr13.books ? fmtUsdSigned(r.totalBal) : 'Restricted'}</td>
              <td class="mono">${esc(r.lastDate)}</td>
            </tr>
          `).join('')}
        </tbody>
        <tfoot>
          <tr class="rdl-total-row">
            <td>TOTAL AGED RECEIVABLES (${rows.length} accounts)</td>
            <td class="num">${fmtUsd(sum('billed'))}</td>
            <td class="num">${lAr13.books ? fmtUsd(sum('paid')) : 'Restricted'}</td>
            <td class="num">${lAr13.books ? fmtUsdSigned(sum('b0_30')) : 'Restricted'}</td>
            <td class="num">${lAr13.books ? fmtUsdSigned(sum('b31_60')) : 'Restricted'}</td>
            <td class="num">${lAr13.books ? fmtUsdSigned(sum('b61_90')) : 'Restricted'}</td>
            <td class="num">${lAr13.books ? fmtUsdSigned(sum('b90p')) : 'Restricted'}</td>
            <td class="num">${lAr13.books ? fmtUsdSigned(sum('totalBal')) : 'Restricted'}</td>
            <td>-</td>
          </tr>
        </tfoot>
      </table>
      ${sheetFooterHtml(ctx.co, 1, 1)}
    `;
  }


  // ── Marked as sent (owner 2026-11-20) ────────────────────────────────────────────────────────────────────────────
  // A Customer or Supplier Statement can be marked as sent through its end date. From then on a rate change, its undo
  // or a restore leaves that party's records up to that day as they are (window.MFG_STMT_LOCK in app.js) and lists the
  // difference for the next statement. The bar is on screen only, never printed or exported.
  function sentStatementSpec(partyType, partyName, ctx) {
    const p = ctx.rdl.params || {};
    // A statement can only have shown what existed when it was sent: the mark never runs past today
    const L = (typeof window !== 'undefined') ? window.MFG_STMT_LOCK : null;
    const today = (L && typeof L.today === 'function') ? String(L.today() || '') : '';
    let through = String(p.to || '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(today) && through > today) through = today;
    return {
      industry: ctx.ind || 'Manufacturing',
      company: ctx.co || 'ALL',
      partyType,
      partyName,
      reportId: partyType === 'supplier' ? '16' : '14',
      confirmedThrough: through
    };
  }
  let _activeRdlRootEl = null;

  function _buildSentStatementActionState(partyType, partyName, ctx, closingBal, opts) {
    const L = (typeof window !== 'undefined') ? window.MFG_STMT_LOCK : null;
    if (!L || !partyName || partyName === 'ALL') return null;
    const readOnlyLegLabel = opts && opts.readOnlyLegLabel ? String(opts.readOnlyLegLabel) : '';
    const spec = sentStatementSpec(partyType, partyName, ctx);
    const to = spec.confirmedThrough;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(to)) return null;
    const mark = L.get(spec);
    const metaR = (typeof L.getRollupMeta === 'function')
      ? L.getRollupMeta({ industry: ctx.ind || 'Manufacturing', company: ctx.co || 'ALL', partyType, partyName })
      : null;
    const activeAliases = (metaR && Array.isArray(metaR.mergedAliases)) ? metaR.mergedAliases : [];
    const frozenAliases = (metaR && Array.isArray(metaR.frozenAliases)) ? metaR.frozenAliases : [];
    const shownByNorm = new Map();
    frozenAliases.forEach(a => {
      const k = String(a || '').trim().toLowerCase().replace(/\s+/g, ' ');
      if (k && !shownByNorm.has(k)) shownByNorm.set(k, String(a).trim());
    });
    activeAliases.forEach(a => {
      const k = String(a || '').trim().toLowerCase().replace(/\s+/g, ' ');
      if (k) shownByNorm.set(k, String(a).trim());
    });
    const activeNorms = Array.from(new Set(activeAliases.map(a => String(a || '').trim().toLowerCase().replace(/\s+/g, ' ')).filter(Boolean))).sort();
    const shownAliases = Array.from(shownByNorm.values()).sort((a, b) => a.localeCompare(b));
    const lockableFrozen = !mark
      ? ((metaR && Array.isArray(metaR.ownFrozenAliases)) ? metaR.ownFrozenAliases : [])
      : frozenAliases;
    const lockNormSet = new Set(activeNorms);
    lockableFrozen.forEach(a => {
      const k = String(a || '').trim().toLowerCase().replace(/\s+/g, ' ');
      if (k) lockNormSet.add(k);
    });
    const mergedForLock = Array.from(lockNormSet).sort();
    const frozenAliasThrough = {};
    if (metaR && metaR.frozenAliasThrough && typeof metaR.frozenAliasThrough === 'object') {
      const activeNormSet = new Set(activeNorms);
      Object.keys(metaR.frozenAliasThrough).forEach(k => {
        const nk = String(k || '').trim().toLowerCase().replace(/\s+/g, ' ');
        if (nk && !activeNormSet.has(nk) && metaR.frozenAliasThrough[k]) frozenAliasThrough[nk] = metaR.frozenAliasThrough[k];
      });
    }
    const canMark = L.canMark();
    const canClear = L.canClear();
    const payload = esc(encodeURIComponent(JSON.stringify(Object.assign({}, spec, {
      closingBalanceUsd: (opts && opts.hideClosingBalance) ? null : Math.round(Number(closingBal || 0) * 100) / 100,
      mergedAliases: mergedForLock,
      activeMergedAliases: activeNorms,
      mergedAliasThrough: frozenAliasThrough
    }))));
    const isCust = partyType !== 'supplier';
    const later = Boolean(mark && to > mark.through);
    return {
      L,
      spec,
      to,
      mark,
      metaR,
      shownAliases,
      readOnlyLegLabel,
      canMark,
      canClear,
      payload,
      isCust,
      later
    };
  }

  function sentStatementBarHtml(partyType, partyName, ctx, closingBal, opts) {
    const st = _buildSentStatementActionState(partyType, partyName, ctx, closingBal, opts);
    if (!st) return '';
    const { to, mark, metaR, shownAliases, readOnlyLegLabel, canMark, canClear, payload, isCust, later } = st;
    const mergedNoteHtml = shownAliases.length
      ? `<div class="rdl-sent-sub" data-stmt-merged-aliases="1"><span>Combined aliases:</span> <b data-no-i18n="1">${esc(shownAliases.join(', '))}</b></div>`
      : '';
    let heldNoteHtml = '';
    if (metaR && metaR.heldAliases && metaR.heldAliases.length) {
      heldNoteHtml = `<div class="rdl-sent-sub" data-stmt-held-aliases="1" style="color:#92400E;"><span>Held separate while marked as sent:</span> <b data-no-i18n="1">${esc(metaR.heldAliases.map(h => h.alias).join(', '))}</b></div>`;
    } else if (metaR && metaR.heldFromCanonical) {
      heldNoteHtml = `<div class="rdl-sent-sub" data-stmt-held-aliases="1" style="color:#92400E;"><span>Held separate from</span> <b data-no-i18n="1">${esc(metaR.heldFromCanonical.canonical)}</b> <span>while marked as sent</span></div>`;
    }
    const markBtn = (!readOnlyLegLabel && canMark)
      ? `<button type="button" class="rdl-sent-btn" data-stmt-sent="mark" data-stmt-sent-spec="${payload}">${ic('lock')}<span>${mark && !mark.group ? 'Move the Sent Mark To' : 'Mark as Sent Through'}</span> <b data-no-i18n="1">${esc(to)}</b></button>`
      : '';
    const legGuardSub = readOnlyLegLabel
      ? `<div class="rdl-sent-sub" data-stmt-sent-leg-guard="1"><span>Single-leg view:</span> <span>${esc(readOnlyLegLabel)}</span> <span data-no-i18n="1">·</span> <span>Switch Leg to All to mark or remove the account-wide sent mark.</span></div>`
      : '';
    if (mark) {
      return `
        <div class="rdl-sent-bar no-print is-sent" data-stmt-sent-bar="1">
          <span class="rdl-sent-ico">${ic('lock')}</span>
          <div class="rdl-sent-text">
            <div><span>${isCust ? 'Sent to the customer through' : 'Sent to the supplier through'}</span> <b data-no-i18n="1">${esc(mark.through)}</b>${mark.by ? ` <span class="rdl-sent-by" data-no-i18n="1">· ${esc(mark.by)}</span>` : ''}</div>
            <div class="rdl-sent-sub"><span>A rate change or its undo leaves the records up to that day as they are, and lists the difference for the next statement.</span></div>
            ${legGuardSub}${mergedNoteHtml}${heldNoteHtml}
          </div>
          <div class="rdl-sent-actions">
            ${later ? markBtn : ''}
            ${mark.group ? '<span class="rdl-sent-sub"><span>Marked on the group statement</span></span>' : ((!readOnlyLegLabel && canClear) ? `<button type="button" class="rdl-sent-btn is-ghost" data-stmt-sent="clear" data-stmt-sent-spec="${payload}"><span>Remove Sent Mark</span></button>` : '')}
          </div>
        </div>`;
    }
    return `
      <div class="rdl-sent-bar no-print" data-stmt-sent-bar="1">
        <span class="rdl-sent-ico">${ic('lock')}</span>
        <div class="rdl-sent-text">
          <div><span>Not marked as sent</span></div>
          <div class="rdl-sent-sub"><span>${isCust ? 'Once sent, mark it: a rate change or its undo then leaves this customer\'s records up to the end date as they are.' : 'Once sent, mark it: a rate change or its undo then leaves this supplier\'s records up to the end date as they are.'}</span></div>
          ${legGuardSub}${mergedNoteHtml}${heldNoteHtml}
        </div>
        <div class="rdl-sent-actions">${markBtn}</div>
      </div>`;
  }

  function _canPromptModalSentMark(partyType, partyName, ctx, closingBal, opts) {
    if (opts && opts.isDiscrepancy) return false;
    const st = _buildSentStatementActionState(partyType, partyName, ctx, closingBal, opts);
    if (!st || st.readOnlyLegLabel || !st.canMark) return false;
    if (!st.mark) return true;
    return Boolean(!st.mark.group && st.later);
  }

  function _renderShareModalSentBarHtml({ prefix, partyType, partyName, ctx, closingBal, state, opts }) {
    if (opts && opts.isDiscrepancy) return '';
    const st = _buildSentStatementActionState(partyType, partyName, ctx, closingBal, opts);
    if (!st) return '';
    const { to, mark, readOnlyLegLabel, canMark, canClear, payload, isCust, later } = st;
    if (!mark && !canMark && !readOnlyLegLabel) return '';
    if (readOnlyLegLabel) {
      const headHtml = mark
        ? `<span>${isCust ? 'Sent to the customer through' : 'Sent to the supplier through'}</span> <b class="mono" data-no-i18n="1">${esc(mark.through)}</b>`
        : '<span>Not marked as sent</span>';
      return `
        <div class="hld-share-sent-bar no-print${mark ? ' is-sent' : ''}" id="${prefix}SentMarkBar" data-share-sent-bar="1">
          <span class="hld-share-sent-ico">${ic('lock')}</span>
          <div class="hld-share-sent-text">
            <div>${headHtml}</div>
            <div class="hld-share-sent-sub" data-share-sent-leg-guard="1"><span>Single-leg view:</span> <span>${esc(readOnlyLegLabel)}</span> <span data-no-i18n="1">·</span> <span>Switch Leg to All to mark or remove the account-wide sent mark.</span></div>
          </div>
        </div>`;
    }
    const isPrompt = Boolean(state && state.shareTriggered && canMark && (!mark || (!mark.group && later)));
    const markBtn = canMark
      ? `<button type="button" class="rdl-sent-btn" id="${prefix}MarkSentBtn" data-share-stmt-sent="mark" data-stmt-sent-spec="${payload}">${ic('lock')}<span>${mark && !mark.group ? 'Move the Sent Mark To' : 'Mark as Sent Through'}</span> <b data-no-i18n="1">${esc(to)}</b></button>`
      : '';
    if (mark) {
      const clearBtn = (!mark.group && canClear)
        ? `<button type="button" class="rdl-sent-btn is-ghost" id="${prefix}ClearSentBtn" data-share-stmt-sent="clear" data-stmt-sent-spec="${payload}"><span>Remove Sent Mark</span></button>`
        : '';
      const groupNote = mark.group ? '<span class="hld-share-sent-sub"><span>Marked on the group statement</span></span>' : '';
      return `
        <div class="hld-share-sent-bar no-print is-sent${isPrompt ? ' is-prompt' : ''}" id="${prefix}SentMarkBar" data-share-sent-bar="1">
          <span class="hld-share-sent-ico">${ic('lock')}</span>
          <div class="hld-share-sent-text">
            <div><span>${isCust ? 'Sent to the customer through' : 'Sent to the supplier through'}</span> <b class="mono" data-no-i18n="1">${esc(mark.through)}</b>${mark.by ? ` <span class="rdl-sent-by" data-no-i18n="1">· ${esc(mark.by)}</span>` : ''}</div>
            ${isPrompt ? `<div class="hld-share-sent-sub"><span>Statement shared? Lock records through</span> <b class="mono" data-no-i18n="1">${esc(to)}</b></div>` : ''}
          </div>
          <div class="hld-share-sent-actions">
            ${later ? markBtn : ''}
            ${groupNote}${clearBtn}
          </div>
        </div>`;
    }
    return `
      <div class="hld-share-sent-bar no-print${isPrompt ? ' is-prompt' : ''}" id="${prefix}SentMarkBar" data-share-sent-bar="1">
        <span class="hld-share-sent-ico">${ic('lock')}</span>
        <div class="hld-share-sent-text">
          <div>${isPrompt
            ? `<span>Statement shared? Lock records through</span> <b class="mono" data-no-i18n="1">${esc(to)}</b>`
            : '<span>Statement period not locked yet</span>'}</div>
        </div>
        <div class="hld-share-sent-actions">${markBtn}</div>
      </div>`;
  }

  function _wireShareModalSentBar({ modal, wrap, prefix, state, isCurrentState, renderSentBarHtml, refreshModalState }) {
    const syncWrap = () => {
      if (!wrap || !wrap.isConnected || !isCurrentState()) return;
      wrap.innerHTML = renderSentBarHtml();
      _translateShareModalFragment(wrap);
    };
    if (wrap && !wrap.dataset.shareSentWired) {
      wrap.dataset.shareSentWired = '1';
      wrap.addEventListener('click', ev => {
        const btn = ev.target && ev.target.closest ? ev.target.closest('[data-share-stmt-sent]') : null;
        if (!btn || !wrap.contains(btn) || !isCurrentState()) return;
        ev.preventDefault();
        ev.stopPropagation();
        const L = _rdlStmtLock();
        if (!L) return;
        let spec = null;
        try { spec = JSON.parse(decodeURIComponent(btn.getAttribute('data-stmt-sent-spec') || '')); } catch (_) { spec = null; }
        if (!spec) return;
        const act = btn.getAttribute('data-share-stmt-sent');
        const res = act === 'clear' ? L.clear(spec) : L.set(spec);
        if (!res || !res.ok) return;
        state.shareTriggered = false;
        if (typeof refreshModalState === 'function') refreshModalState();
        if (_activeRdlRootEl && _activeRdlRootEl.isConnected && typeof _activeRdlRootEl._stmtSentRerender === 'function') {
          _activeRdlRootEl._stmtSentRerender();
        }
        if (isCurrentState() && modal && !modal.hidden) {
          syncWrap();
          const nextFocus = document.getElementById(`${prefix}ClearSentBtn`)
            || document.getElementById(`${prefix}MarkSentBtn`)
            || document.getElementById(`${prefix}ShareCloseBtn`);
          if (nextFocus && typeof nextFocus.focus === 'function') {
            try { nextFocus.focus({ preventScroll: true }); } catch (_) {}
          }
        }
      });
    }
    return { syncWrap };
  }

  function _fmtStmtUnsignedOrNeg(v) {
    const n = r2(v);
    return n >= -0.004 ? fmtUsd(Math.max(0, n), 2) : fmtUsdSigned(n, 2);
  }

  function _computeStmt14PeriodBreakdown(periodRows, canBooks) {
    if (!canBooks) {
      return { totCashReceived: 0, totDiscount: 0, totCarried: 0, totSettled: 0, hasPeriodDiscounts: false };
    }
    let rawCash = 0;
    let rawDisc = 0;
    let rawCarried = 0;
    let rawSettled = 0;
    (periodRows || []).forEach(r => {
      const settled = Number((r && r.paid_usd) || 0);
      const mth = String((r && (r.pay_method || r.method)) || '').trim();
      const isCfg = /^(?:VAT)?Config$/i.test(mth);
      if (Math.abs(settled) < 0.005 && !(r && r.cash_usd !== undefined && Math.abs(Number(r.discount_usd || 0)) >= 0.005)) return;
      rawSettled += settled;
      if (isCfg) {
        rawCarried += settled;
      } else if (r && r.cash_usd !== undefined) {
        rawCash += Number(r.cash_usd || 0);
        rawDisc += Number(r.discount_usd || 0);
      } else {
        rawCash += settled;
      }
    });
    const totSettled = r2(rawSettled);
    const totCarried = r2(rawCarried);
    const totDiscount = r2(rawDisc);
    let totCashReceived = r2(rawCash);
    if (Math.abs((totCashReceived + totCarried + totDiscount) - totSettled) <= 0.02) {
      totCashReceived = r2(totSettled - totCarried - totDiscount);
    }
    return {
      totCashReceived,
      totDiscount,
      totCarried,
      totSettled,
      hasPeriodDiscounts: Math.abs(totDiscount) >= 0.005
    };
  }

  function _renderStmtSettleTieoutHtml(opts) {
    if (!opts || !opts.hasPeriodDiscounts) return '';
    const items = [
      { cls: 'is-cash', lbl: opts.cashLabel, val: _fmtStmtUnsignedOrNeg(opts.cashUsd) }
    ];
    if (Math.abs(Number(opts.carriedUsd || 0)) >= 0.005) {
      items.push({ cls: 'is-carried', lbl: 'Carried Balance', val: _fmtStmtUnsignedOrNeg(opts.carriedUsd) });
    }
    items.push(
      { cls: 'is-disc', lbl: 'Discounts', val: _fmtStmtUnsignedOrNeg(opts.discountUsd) },
      { cls: 'is-total', lbl: 'Total Settled', val: _fmtStmtUnsignedOrNeg(opts.settledUsd) }
    );
    return `
      <div class="rdl-settle-tieout" id="${esc(opts.id)}" data-stmt-settle-tieout="${esc(opts.stmtCode)}">
        <span class="rdl-settle-tieout-title">${esc(opts.title || 'Period Settlement Breakdown')}</span>
        <div class="rdl-settle-tieout-items">
          ${items.map((it, i) => `${i > 0 ? '<span class="rdl-settle-tieout-sep" aria-hidden="true" data-no-i18n="1">·</span>' : ''}<span class="rdl-settle-tieout-item ${it.cls}"><span class="rdl-settle-tieout-lbl">${esc(it.lbl)}</span><b class="mono" data-no-i18n="1">${esc(it.val)}</b></span>`).join('')}
        </div>
      </div>
    `;
  }

  const STMT14_SHARE_LANG_KEY = 'isabi_stmt14_share_lang_v1';
  const STMT14_SHARE_LANGS = ['en_ar', 'en', 'ar', 'fr'];
  let _stmt14ShareState = null;

  function buildStmt14Model(ctx) {
    const lSoa14 = _rdlSeatLens(ctx);
    const p = (ctx && ctx.rdl && ctx.rdl.params) || {};
    const isMfg = !ctx.ind || ctx.ind === 'Manufacturing';
    const dt = ctx.domainTerms || DOMAIN_RDL_TERMS['Manufacturing'];
    const custList = Array.isArray(ctx.customers) ? ctx.customers : [];
    const rawFilterCust = (p.customer && p.customer !== 'ALL') ? p.customer : (custList[0] || dt.custDefault);
    const custName = _rdlResolveFilterName(ctx, 'customer', rawFilterCust, custList);
    const from = String(p.from || '2024-01-01').slice(0, 10);
    const to = String(p.to || _rdlHorizonEnd(ctx)).slice(0, 10);
    const allCustRows = (ctx.arLedgerAll || ctx.salesAll || [])
      .filter(r => r.customer === custName && ((lSoa14.books && r.is_receipt_row) || r.is_credit))
      .sort((a, b) => rowDate(a, ctx.basis).localeCompare(rowDate(b, ctx.basis)));

    let openDr = 0, openCr = 0;
    const periodRows = [];
    allCustRows.forEach(r => {
      const d = rowDate(r, ctx.basis);
      if (d < from) {
        openDr += Number(r.total_usd || 0);
        openCr += Number(r.paid_usd || 0);
      } else if (d <= to) {
        periodRows.push(r);
      }
    });

    const openBal = r2(openDr - openCr);
    const totDr = r2(periodRows.reduce((s, r) => s + Number(r.total_usd || 0), 0));
    const totCr = r2(periodRows.reduce((s, r) => s + Number(r.paid_usd || 0), 0));
    const totM3 = periodRows.reduce((s, r) => s + Number(r.qty || 0), 0);
    const closingBal = r2(openBal + totDr - totCr);
    const bd14 = _computeStmt14PeriodBreakdown(periodRows, lSoa14.books);
    const siteList = [...new Set(allCustRows.filter(r => !r.is_receipt_row).map(r => r.site).filter(Boolean))].slice(0, 3).join(' · ');

    return {
      lSoa14,
      isMfg,
      dt,
      co: ctx.co,
      ind: ctx.ind || 'Manufacturing',
      basis: ctx.basis,
      from,
      to,
      custName,
      allCustRows,
      periodRows,
      openDr,
      openCr,
      openBal,
      totDr,
      totCr,
      totM3,
      closingBal,
      bd14,
      siteList
    };
  }

  function _normalizeSharePhoneDigits(raw) {
    if (typeof window !== 'undefined' && typeof window.__mfgNormalizeWhatsappPhoneDigits === 'function') {
      return window.__mfgNormalizeWhatsappPhoneDigits(raw);
    }
    let digits = String(raw || '').trim().replace(/^00/, '').replace(/\D+/g, '');
    if (!digits) return '';
    if (/^0(3|70|71|76|78|79|81)\d{6}$/.test(digits)) {
      digits = '961' + digits.slice(1);
    } else if (/^(3\d{6}|(70|71|76|78|79|81)\d{6})$/.test(digits)) {
      digits = '961' + digits;
    } else if (/^0[1456789]\d{6}$/.test(digits)) {
      digits = '961' + digits.slice(1);
    }
    return (digits.length >= 8 && digits.length <= 15) ? digits : '';
  }

  function _resolveStmt14CustomerPhoneDigits(custName, ctx) {
    if (!custName || custName === 'ALL') return '';
    const normLow = v => String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const targetNames = new Set([normLow(custName)]);
    const lock14 = _rdlStmtLock();
    if (lock14 && typeof lock14.getRollupMeta === 'function') {
      try {
        const metaR = lock14.getRollupMeta({
          industry: (ctx && ctx.ind) || 'Manufacturing',
          company: (ctx && ctx.co) || 'ALL',
          partyType: 'customer',
          partyName: custName
        });
        if (metaR && Array.isArray(metaR.mergedAliases)) {
          metaR.mergedAliases.forEach(a => {
            const k = normLow(a);
            if (k) targetNames.add(k);
          });
        }
      } catch (_) {}
    }
    const seedObj = (ctx && ctx.seed) || (typeof window !== 'undefined' && window.MFG_SEED) || {};
    const stObj = (ctx && ctx.state) || (typeof window !== 'undefined' && window.MFG_ENTERPRISE && window.MFG_ENTERPRISE.STATE) || {};
    const indCtx = (ctx && ctx.ind) || '';
    const demoActive = stmtIsDemo(ctx) || Boolean(stObj && stObj.company === 'democompany');
    const candidates = [];
    const pushPhones = r => {
      if (!r || r.voided) return;
      candidates.push(r.phone, r.mobile, r.whatsapp, r.contact_phone, r.tenant_phone, r.client_phone);
    };
    const customCusts = Array.isArray(stObj.customRecords && stObj.customRecords.customers)
      ? stObj.customRecords.customers.slice().sort((a, b) =>
        String((b && (b.modified_at || b.entered_at)) || '').localeCompare(String((a && (a.modified_at || a.entered_at)) || ''))
      )
      : [];
    const seedCusts = (seedObj.records && Array.isArray(seedObj.records.customers)) ? seedObj.records.customers : [];
    const custMatchesInd = c => {
      if (!c || c.voided) return false;
      if (!demoActive && c._demoSpineRow) return false;
      const targetInd = indCtx || 'Manufacturing';
      if (targetInd === 'Manufacturing' && c._multiIndustrySeed) return false;
      if (typeof window !== 'undefined' && typeof window.__mfgInferUnivRowIndustry === 'function') {
        return window.__mfgInferUnivRowIndustry(c) === targetInd;
      }
      const rowInd = String(c._industry || c.industry || '').trim();
      return targetInd === 'Manufacturing' ? (!rowInd || rowInd === 'Manufacturing') : (rowInd === targetInd);
    };
    [customCusts, seedCusts].forEach(arr => {
      arr.forEach(c => {
        if (!custMatchesInd(c)) return;
        const nm = normLow(c.name || c.customer);
        if (nm && targetNames.has(nm)) pushPhones(c);
      });
    });
    const effInd14 = indCtx || 'Manufacturing';
    if (effInd14 !== 'Manufacturing') {
      const domSeed = seedObj.industryDomain || {};
      const domCustom = stObj.industryCustomRows || {};
      const rowEdits = stObj.industryRowEdits || {};
      const indLive = seedObj.industryLive || {};
      const domSpecs = [
        { ind: 'Real Estate & Property', tbl: 're_leases', live: indLive.realestate && indLive.realestate.leases },
        { ind: 'Real Estate & Property', tbl: 're_tenants', live: indLive.realestate && indLive.realestate.tenants },
        { ind: 'Real Estate & Property', tbl: 're_buyers', live: indLive.realestate && indLive.realestate.buyers },
        { ind: 'Automotive & Heavy Trading', tbl: 'trd_sales', live: indLive.trading && indLive.trading.sales },
        { ind: 'Automotive & Heavy Trading', tbl: 'trd_customers', live: indLive.trading && indLive.trading.customers },
        { ind: 'Hospitality & Resorts', tbl: 'hsp_memberships', live: indLive.hospitality && indLive.hospitality.memberships },
        { ind: 'Insurance & Brokerage', tbl: 'ins_policies', live: indLive.insurance && indLive.insurance.policies }
      ];
      const pushIfMatch = arr => {
        if (!Array.isArray(arr)) return;
        arr.forEach(rawR => {
          let r = rawR;
          if (!r || r.voided) return;
          if (!demoActive && r._demoSpineRow) return;
          const ed = r.id && rowEdits[String(r.id)];
          if (ed && typeof ed === 'object') {
            if (ed.voided) return;
            r = Object.assign({}, r, ed);
          }
          const nm = normLow(r.name || r.customer || r.tenant || r.buyer || r.member_name || r.client_name || r.client);
          if (nm && targetNames.has(nm)) pushPhones(r);
        });
      };
      domSpecs.forEach(sp => {
        if (sp.ind !== effInd14) return;
        pushIfMatch(domCustom[sp.tbl]);
        pushIfMatch(domSeed[sp.tbl]);
        pushIfMatch(sp.live);
      });
    }
    for (const raw of candidates) {
      const digits = _normalizeSharePhoneDigits(raw);
      if (digits) return digits;
    }
    return '';
  }

  function _translateShareModalFragment(el) {
    if (!el || typeof window === 'undefined') return;
    if (window.MFG_I18N && typeof window.MFG_I18N.getLang === 'function' && window.MFG_I18N.getLang() !== 'en' && typeof window.MFG_I18N.translateDom === 'function') {
      window.MFG_I18N.translateDom(el);
    }
  }

  function _buildSharePhoneHintHtml(opts) {
    const { isErr, draftDigits, noteSuffixHtml } = opts;
    if (isErr) {
      return `<span>Enter a valid WhatsApp number (8 to 15 digits)</span>${noteSuffixHtml || ''}`;
    }
    if (draftDigits) {
      return `<span>Direct chat ready:</span> <b dir="ltr" data-no-i18n="1">+${esc(draftDigits)}</b> <span data-no-i18n="1">·</span> <span>Saves to directory on Save or Open WhatsApp</span>${noteSuffixHtml || ''}`;
    }
    return `<span>No saved WhatsApp number on file</span> <span data-no-i18n="1">·</span> <span>Enter once to open direct chat next time</span>${noteSuffixHtml || ''}`;
  }

  function _renderSharePhoneBarHtml(opts) {
    const { prefix, phoneDigits, draftDigits, canSavePhone, state, noteSuffixHtml } = opts;
    const suffix = noteSuffixHtml || '';
    if (phoneDigits && !state.editingPhone) {
      const editBtn = canSavePhone
        ? ` <button type="button" class="hld-share-phone-edit-btn" id="${prefix}PhoneEditBtn"><span>Edit</span></button>`
        : '';
      return `<p class="hld-share-note" id="${prefix}PhoneNote"><span>Recipient WhatsApp:</span> <b dir="ltr" data-no-i18n="1">+${esc(phoneDigits)}</b>${editBtn}${suffix}</p>`;
    }
    if (!canSavePhone) {
      return `<p class="hld-share-note" id="${prefix}PhoneNote"><span>No saved WhatsApp number on file (WhatsApp opens contact picker)</span>${suffix}</p>`;
    }
    const isErr = Boolean(state.phoneError);
    const hintHtml = _buildSharePhoneHintHtml({ isErr, draftDigits, noteSuffixHtml: suffix });
    return `
      <div class="hld-share-phone-wrap" id="${prefix}PhoneSaveBar">
        <div class="hld-share-phone-row">
          <label class="hld-share-phone-lbl" for="${prefix}PhoneInput">${ic('smartphone')} <span>${phoneDigits ? 'WhatsApp Number' : 'Save WhatsApp #'}</span></label>
          <input type="tel" inputmode="tel" autocomplete="tel" dir="ltr" class="hld-share-phone-input${isErr ? ' is-invalid' : ''}" id="${prefix}PhoneInput" value="${esc(state.phoneDraft || '')}" placeholder="+961 70 123 456" data-no-i18n="1" aria-label="WhatsApp Number" />
          <button type="button" class="btn btn-ghost-bar hld-share-phone-save-btn" id="${prefix}PhoneSaveBtn"${state.savingPhone ? ' disabled' : ''}><span>Save</span></button>
          ${phoneDigits ? `<button type="button" class="btn btn-ghost-bar hld-share-phone-cancel-btn" id="${prefix}PhoneCancelBtn"><span>Cancel</span></button>` : ''}
        </div>
        <p class="hld-share-note${isErr ? ' is-err' : ''}" id="${prefix}PhoneHint">${hintHtml}</p>
      </div>
    `;
  }

  function _wireSharePhoneBar(opts) {
    const { modal, prefix, partyKind, partyName, ctx, state, phoneDigits, ta, wa, noteSuffixHtml, renderBody, isCurrentState } = opts;
    const inp = document.getElementById(`${prefix}PhoneInput`);
    const hint = document.getElementById(`${prefix}PhoneHint`);
    const saveBtn = document.getElementById(`${prefix}PhoneSaveBtn`);
    const cancelBtn = document.getElementById(`${prefix}PhoneCancelBtn`);
    const editBtn = document.getElementById(`${prefix}PhoneEditBtn`);

    const syncWaHref = () => {
      if (!ta || !wa) return '';
      const d = inp ? (_normalizeSharePhoneDigits(inp.value) || phoneDigits) : phoneDigits;
      const prefixUrl = d ? `https://wa.me/${d}?text=` : 'https://wa.me/?text=';
      wa.setAttribute('href', `${prefixUrl}${encodeURIComponent(_cleanOutwardCopy(ta.value))}`);
      return d;
    };

    if (ta && wa) {
      ta.addEventListener('input', () => {
        state.customText = ta.value;
        syncWaHref();
      });
    }

    if (editBtn) {
      editBtn.addEventListener('click', () => {
        if (!isCurrentState()) return;
        state.editingPhone = true;
        state.phoneDraft = phoneDigits ? `+${phoneDigits}` : '';
        state.phoneError = '';
        renderBody();
        const isCoarse = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
        if (!isCoarse) {
          const freshInp = document.getElementById(`${prefix}PhoneInput`);
          if (freshInp) {
            try { freshInp.focus({ preventScroll: true }); freshInp.select(); } catch (_) {}
          }
        }
      });
    }

    if (cancelBtn) {
      cancelBtn.addEventListener('click', () => {
        if (!isCurrentState()) return;
        state.editingPhone = false;
        state.phoneDraft = '';
        state.phoneError = '';
        renderBody();
      });
    }

    const showInlinePhoneError = () => {
      state.phoneError = 'invalid';
      if (inp) {
        inp.classList.add('is-invalid');
        try { inp.focus({ preventScroll: true }); } catch (_) {}
      }
      if (hint) {
        hint.classList.add('is-err');
        hint.innerHTML = _buildSharePhoneHintHtml({ isErr: true, draftDigits: '', noteSuffixHtml });
        _translateShareModalFragment(hint);
      }
    };

    const persistTypedPhone = async rawValue => {
      if (!isCurrentState() || state.savingPhone) return { ok: false };
      const digits = _normalizeSharePhoneDigits(rawValue);
      if (!digits) {
        showInlinePhoneError();
        return { ok: false, code: 'invalid_phone' };
      }
      if (typeof window === 'undefined' || typeof window.__mfgSaveCounterpartyPhone !== 'function') {
        return { ok: false };
      }
      state.savingPhone = true;
      if (saveBtn) saveBtn.disabled = true;
      try {
        const res = await window.__mfgSaveCounterpartyPhone({
          partyKind,
          partyName,
          rawPhone: rawValue,
          ctx,
          onRollback: () => {
            if (isCurrentState() && modal && !modal.hidden) renderBody();
          }
        });
        if (res && res.ok && isCurrentState()) {
          state.editingPhone = false;
          state.phoneDraft = '';
          state.phoneError = '';
          if (modal && !modal.hidden) renderBody();
        }
        return res;
      } finally {
        if (isCurrentState()) state.savingPhone = false;
        if (saveBtn && saveBtn.isConnected) saveBtn.disabled = false;
      }
    };

    if (inp) {
      inp.addEventListener('input', () => {
        if (!isCurrentState()) return;
        state.phoneDraft = inp.value;
        state.phoneError = '';
        inp.classList.remove('is-invalid');
        const liveDigits = _normalizeSharePhoneDigits(inp.value);
        syncWaHref();
        if (hint) {
          hint.classList.remove('is-err');
          hint.innerHTML = _buildSharePhoneHintHtml({ isErr: false, draftDigits: liveDigits, noteSuffixHtml });
          _translateShareModalFragment(hint);
        }
      });
      inp.addEventListener('keydown', ev => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          persistTypedPhone(inp.value);
        } else if (ev.key === 'Escape' && state.editingPhone && phoneDigits) {
          ev.preventDefault();
          ev.stopPropagation();
          state.editingPhone = false;
          state.phoneDraft = '';
          state.phoneError = '';
          renderBody();
          const freshEdit = document.getElementById(`${prefix}PhoneEditBtn`);
          if (freshEdit) { try { freshEdit.focus({ preventScroll: true }); } catch (_) {} }
        }
      });
    }

    if (saveBtn && inp) {
      saveBtn.addEventListener('click', () => { persistTypedPhone(inp.value); });
    }

    if (wa && inp) {
      wa.addEventListener('click', ev => {
        const rawVal = String(inp.value || '').trim();
        if (!rawVal) return;
        const digits = _normalizeSharePhoneDigits(rawVal);
        if (!digits) {
          ev.preventDefault();
          showInlinePhoneError();
          return;
        }
        const textClean = ta ? _cleanOutwardCopy(ta.value) : '';
        wa.setAttribute('href', `https://wa.me/${digits}?text=${encodeURIComponent(textClean)}`);
        if (digits !== phoneDigits) {
          persistTypedPhone(rawVal);
        } else if (state.editingPhone && isCurrentState()) {
          setTimeout(() => {
            if (!isCurrentState()) return;
            state.editingPhone = false;
            state.phoneDraft = '';
            state.phoneError = '';
            if (modal && !modal.hidden) renderBody();
          }, 0);
        }
      });
    }
  }

  function _fmtStmt14MovementText(r, basis, lang) {
    const d = rowDate(r, basis);
    const ref = String(r.ticket_no || r.invoice_no || '-').trim() || '-';
    const descParts = [r.site, r.product].map(x => _cleanOutwardCopy(x)).filter(x => x && x !== '-');
    const fallbackDesc = lang === 'ar' ? (r.is_receipt_row ? 'إيصال قبض' : 'قيد') : (lang === 'fr' ? (r.is_receipt_row ? 'Reçu' : 'Écriture') : (r.is_receipt_row ? 'Receipt' : 'Entry'));
    const desc = descParts.join(' / ') || fallbackDesc;
    const dr = Number(r.total_usd || 0);
    const cr = Number(r.paid_usd || 0);
    let amtTxt = '';
    if (Math.abs(dr) >= 0.005 && Math.abs(cr) >= 0.005) {
      const bLbl = lang === 'ar' ? 'مدين' : (lang === 'fr' ? 'Facturé' : 'Billed');
      const pLbl = lang === 'ar' ? 'دفعة' : (lang === 'fr' ? 'Réglé' : 'Paid');
      amtTxt = `${bLbl} ${fmtUsdSigned(dr, 2)}, ${pLbl} ${fmtUsdSigned(cr, 2)}`;
    } else if (Math.abs(dr) >= 0.005) {
      amtTxt = dr > 0 ? `+${fmtUsd(dr, 2)}` : fmtUsdSigned(dr, 2);
    } else if (Math.abs(cr) >= 0.005) {
      amtTxt = cr > 0 ? `-${fmtUsd(cr, 2)}` : `+${fmtUsd(Math.abs(cr), 2)}`;
    }
    return `- ${d} | ${ref} | ${desc}${amtTxt ? ' | ' + amtTxt : ''}`;
  }

  function buildStmt14ConfirmationBlock(m, lang) {
    if (!m || !m.lSoa14 || !m.lSoa14.books) return '';
    const coInfo = CO_LEGAL[m.co] || { short: m.co || 'ISABI', legal: m.co || 'Statement of Account', ar: m.co || 'كشف حساب' };
    const latest = m.periodRows.slice(-5);
    const balWordEn = m.closingBal < -0.005 ? 'Credit / Advance in Your Favor' : 'Closing Balance Due';
    const balWordAr = m.closingBal < -0.005 ? 'رصيد دائن لصالحكم' : 'الرصيد النهائي المستحق';
    const balWordFr = m.closingBal < -0.005 ? 'Avoir / Avance en votre faveur' : 'Solde net à régler';
    const showDiscBreakdown = Boolean(m.bd14 && m.bd14.hasPeriodDiscounts);
    const hasCarried = Boolean(showDiscBreakdown && Math.abs(Number(m.bd14.totCarried || 0)) >= 0.005);

    if (lang === 'ar') {
      const lines = [
        `${coInfo.ar || coInfo.short} - مصادقة كشف حساب زبون`,
        `السادة: ${m.custName}`,
        `الفترة: ${m.from} إلى ${m.to}`,
        `الحركات خلال الفترة: ${fmtNum(m.periodRows.length, 0)}`,
        `الرصيد الافتتاحي المدور: ${fmtUsdSigned(m.openBal, 2)}`,
        `إجمالي الفواتير والمسحوبات في الفترة: ${fmtUsd(m.totDr, 2)}`,
        `إجمالي الدفعات والتسويات: ${fmtUsd(m.totCr, 2)}`,
        showDiscBreakdown ? `  المقبوض نقداً أو مصرفياً: ${_fmtStmtUnsignedOrNeg(m.bd14.totCashReceived)}` : '',
        hasCarried ? `  رصيد منقول: ${_fmtStmtUnsignedOrNeg(m.bd14.totCarried)}` : '',
        showDiscBreakdown ? `  الحسومات الممنوحة: ${_fmtStmtUnsignedOrNeg(m.bd14.totDiscount)}` : '',
        `${balWordAr}: ${fmtUsdSigned(m.closingBal, 2)}`
      ].filter(Boolean);
      if (latest.length) {
        lines.push('', 'آخر الحركات:');
        latest.forEach(r => lines.push(_fmtStmt14MovementText(r, m.basis, 'ar')));
      }
      lines.push('', 'يرجى مراجعة الأرقام وتأكيد المطابقة، مع الشكر.');
      return _cleanOutwardCopy(lines.join('\n'));
    }

    if (lang === 'fr') {
      const lines = [
        `${coInfo.legal || coInfo.short} - Confirmation de solde client`,
        `Client : ${m.custName}`,
        `Période : ${m.from} au ${m.to}`,
        `Écritures sur la période : ${fmtNum(m.periodRows.length, 0)}`,
        `Solde d'ouverture : ${fmtUsdSigned(m.openBal, 2)}`,
        `Total facturé sur la période : ${fmtUsd(m.totDr, 2)}`,
        `Total encaissé et réglé : ${fmtUsd(m.totCr, 2)}`,
        showDiscBreakdown ? `  Encaissé (trésorerie) : ${_fmtStmtUnsignedOrNeg(m.bd14.totCashReceived)}` : '',
        hasCarried ? `  Solde reporté : ${_fmtStmtUnsignedOrNeg(m.bd14.totCarried)}` : '',
        showDiscBreakdown ? `  Remises accordées : ${_fmtStmtUnsignedOrNeg(m.bd14.totDiscount)}` : '',
        `${balWordFr} : ${fmtUsdSigned(m.closingBal, 2)}`
      ].filter(Boolean);
      if (latest.length) {
        lines.push('', 'Derniers mouvements :');
        latest.forEach(r => lines.push(_fmtStmt14MovementText(r, m.basis, 'fr')));
      }
      lines.push('', 'Merci de bien vouloir vérifier et nous confirmer votre accord sur ce relevé.');
      return _cleanOutwardCopy(lines.join('\n'));
    }

    const lines = [
      `${coInfo.legal || coInfo.short} - Customer Balance Confirmation`,
      `Customer: ${m.custName}`,
      `Statement Period: ${m.from} to ${m.to}`,
      `Period Entries: ${fmtNum(m.periodRows.length, 0)}`,
      `Opening Balance: ${fmtUsdSigned(m.openBal, 2)}`,
      `Period Billed: ${fmtUsd(m.totDr, 2)}`,
      `Period Payments & Credits: ${fmtUsd(m.totCr, 2)}`,
      showDiscBreakdown ? `  Cash Received: ${_fmtStmtUnsignedOrNeg(m.bd14.totCashReceived)}` : '',
      hasCarried ? `  Carried Balance: ${_fmtStmtUnsignedOrNeg(m.bd14.totCarried)}` : '',
      showDiscBreakdown ? `  Discounts: ${_fmtStmtUnsignedOrNeg(m.bd14.totDiscount)}` : '',
      `${balWordEn}: ${fmtUsdSigned(m.closingBal, 2)}`
    ].filter(Boolean);
    if (latest.length) {
      lines.push('', 'Latest Movements:');
      latest.forEach(r => lines.push(_fmtStmt14MovementText(r, m.basis, 'en')));
    }
    lines.push('', 'Please review and confirm agreement at your convenience.');
    return _cleanOutwardCopy(lines.join('\n'));
  }

  function buildStmt14ConfirmationText(m, langMode = 'en_ar') {
    if (!m || !m.lSoa14 || !m.lSoa14.books) return '';
    const mode = STMT14_SHARE_LANGS.includes(langMode) ? langMode : 'en_ar';
    if (mode === 'en' || mode === 'ar' || mode === 'fr') {
      return buildStmt14ConfirmationBlock(m, mode);
    }
    return _cleanOutwardCopy(`${buildStmt14ConfirmationBlock(m, 'en')}\n\n---\n\n${buildStmt14ConfirmationBlock(m, 'ar')}`);
  }

  function closeStmt14ShareModal() {
    const modal = document.getElementById('stmt14ShareModal');
    if (modal) {
      modal.hidden = true;
      modal.innerHTML = '';
    }
    if (_stmt14ShareState && _stmt14ShareState.keyHandler) {
      document.removeEventListener('keydown', _stmt14ShareState.keyHandler, true);
    }
    const rf = _stmt14ShareState && _stmt14ShareState.returnFocus;
    _stmt14ShareState = null;
    if (rf && typeof rf.focus === 'function' && document.contains(rf)) {
      try { rf.focus({ preventScroll: true }); } catch (_) {}
    }
  }

  function renderStmt14ShareModalBody() {
    const modal = document.getElementById('stmt14ShareModal');
    if (!modal || !_stmt14ShareState) return;
    const stateRef = _stmt14ShareState;
    const m = stateRef.model;
    const ctx = stateRef.ctx;
    const lang = stateRef.lang || 'en_ar';
    const defaultText = buildStmt14ConfirmationText(m, lang);
    const text = stateRef.customText != null ? stateRef.customText : defaultText;
    const phoneDigits = _resolveStmt14CustomerPhoneDigits(m.custName, ctx);
    const canSavePhone = Boolean(
      typeof window !== 'undefined'
      && typeof window.__mfgCanSaveCounterpartyPhone === 'function'
      && window.__mfgCanSaveCounterpartyPhone('customer', m.custName, ctx)
    );
    const draftDigits = (stateRef.editingPhone || !phoneDigits) ? _normalizeSharePhoneDigits(stateRef.phoneDraft || '') : '';
    const effDigits = draftDigits || phoneDigits;
    const waPrefix = effDigits ? `https://wa.me/${effDigits}?text=` : 'https://wa.me/?text=';
    const waHref = `${waPrefix}${encodeURIComponent(_cleanOutwardCopy(text))}`;
    const balCls = m.closingBal > 0.005 ? 'is-brass' : (m.closingBal < -0.005 ? 'is-good' : '');
    const langBtn = (k, lbl) => `<button type="button" class="hld-share-lang-btn ${lang === k ? 'active' : ''}" data-stmt14-share-lang="${k}" aria-pressed="${lang === k ? 'true' : 'false'}" data-no-i18n="1">${lbl}</button>`;

    modal.innerHTML = `
      <div class="modal-card hld-share-card" role="dialog" aria-modal="true" aria-labelledby="stmt14ShareTitle">
        <div class="modal-header">
          <div>
            <span class="modal-eyebrow"><span>Customer Balance Confirmation</span></span>
            <h2 id="stmt14ShareTitle" data-no-i18n="1">${esc(m.custName)}</h2>
          </div>
          <div class="modal-header-actions">
            <button type="button" class="modal-close-btn" id="stmt14ShareCloseBtn" aria-label="Close">✕</button>
          </div>
        </div>
        <div class="modal-body">
          <div class="hld-share-kpis">
            <div class="hld-share-kpi"><span>Opening Balance</span><b class="mono" data-no-i18n="1">${esc(fmtUsdSigned(m.openBal, 2))}</b></div>
            <div class="hld-share-kpi"><span>Period Billed</span><b class="mono" data-no-i18n="1">${esc(fmtUsd(m.totDr, 2))}</b></div>
            <div class="hld-share-kpi"><span>Payments & Credits</span><b class="mono" data-no-i18n="1">${esc(fmtUsd(m.totCr, 2))}</b></div>
            ${m.bd14.hasPeriodDiscounts ? `<div class="hld-share-kpi"><span>Cash Received</span><b class="mono" data-no-i18n="1">${esc(_fmtStmtUnsignedOrNeg(m.bd14.totCashReceived))}</b></div>` : ''}
            ${(m.bd14.hasPeriodDiscounts && Math.abs(Number(m.bd14.totCarried || 0)) >= 0.005) ? `<div class="hld-share-kpi"><span>Carried Balance</span><b class="mono" data-no-i18n="1">${esc(_fmtStmtUnsignedOrNeg(m.bd14.totCarried))}</b></div>` : ''}
            ${m.bd14.hasPeriodDiscounts ? `<div class="hld-share-kpi is-brass"><span>Discounts</span><b class="mono" data-no-i18n="1">${esc(_fmtStmtUnsignedOrNeg(m.bd14.totDiscount))}</b></div>` : ''}
            <div class="hld-share-kpi ${balCls}"><span>Closing Balance</span><b class="mono" data-no-i18n="1">${esc(fmtUsdSigned(m.closingBal, 2))}</b></div>
          </div>
          <div class="hld-share-langbar">
            <span class="hld-share-lbl">Confirmation Language</span>
            <div class="hld-share-seg" role="group" aria-label="Confirmation Language">
              ${langBtn('en_ar', 'EN + عربي')}
              ${langBtn('en', 'EN')}
              ${langBtn('ar', 'عربي')}
              ${langBtn('fr', 'FR')}
            </div>
          </div>
          <textarea id="stmt14ShareText" class="hld-share-text" rows="13" dir="${lang === 'ar' ? 'rtl' : 'auto'}" data-no-i18n="1" spellcheck="false" aria-label="Customer confirmation message">${esc(text)}</textarea>
          ${_renderSharePhoneBarHtml({
            prefix: 'stmt14',
            phoneDigits,
            draftDigits,
            canSavePhone,
            state: stateRef,
            noteSuffixHtml: ''
          })}
          <div id="stmt14SentMarkBarWrap">${_renderShareModalSentBarHtml({
            prefix: 'stmt14',
            partyType: 'customer',
            partyName: m.custName,
            ctx,
            closingBal: m.closingBal,
            state: stateRef
          })}</div>
          <div class="hld-share-actions">
            <button type="button" class="btn btn-ghost-bar" id="stmt14SharePrintBtn">${ic('printer')} <span>Print / Save PDF</span></button>
            <button type="button" class="btn btn-ghost-bar" id="stmt14ShareCopyBtn">${ic('copy')} <span>Copy Message</span></button>
            <a class="btn btn-primary" id="stmt14ShareWaLink" href="${esc(waHref)}" target="_blank" rel="noopener noreferrer">${ic('send_msg')} <span>Open WhatsApp</span></a>
          </div>
        </div>
      </div>
    `;

    const ta = document.getElementById('stmt14ShareText');
    const wa = document.getElementById('stmt14ShareWaLink');
    const sentWrap = document.getElementById('stmt14SentMarkBarWrap');
    const sentCtl = _wireShareModalSentBar({
      modal,
      wrap: sentWrap,
      prefix: 'stmt14',
      state: stateRef,
      isCurrentState: () => _stmt14ShareState === stateRef,
      renderSentBarHtml: () => _renderShareModalSentBarHtml({
        prefix: 'stmt14',
        partyType: 'customer',
        partyName: stateRef.model.custName,
        ctx: stateRef.ctx,
        closingBal: stateRef.model.closingBal,
        state: stateRef
      }),
      refreshModalState: () => {
        const ent = window.MFG_ENTERPRISE;
        const seedObj = window.MFG_SEED || (typeof SEED !== 'undefined' ? SEED : {});
        const stObj = (ent && ent.STATE) || window.STATE || {};
        const nextCtx = buildRdlContext(seedObj, stObj);
        const nextM = buildStmt14Model(nextCtx);
        stateRef.ctx = nextCtx;
        stateRef.model = nextM;
        stateRef.scopeSig = _stmt14ShareScopeSig(nextCtx, nextM);
      }
    });
    _wireSharePhoneBar({
      modal,
      prefix: 'stmt14',
      partyKind: 'customer',
      partyName: m.custName,
      ctx,
      state: stateRef,
      phoneDigits,
      ta,
      wa,
      noteSuffixHtml: '',
      renderBody: renderStmt14ShareModalBody,
      isCurrentState: () => _stmt14ShareState === stateRef
    });
    if (wa) {
      wa.addEventListener('click', ev => {
        if (ev.defaultPrevented || !(_stmt14ShareState === stateRef)) return;
        stateRef.shareTriggered = true;
        setTimeout(() => { sentCtl.syncWrap(); }, 0);
      });
    }
    const closeBtn = document.getElementById('stmt14ShareCloseBtn');
    if (closeBtn) closeBtn.addEventListener('click', closeStmt14ShareModal);
    modal.querySelectorAll('[data-stmt14-share-lang]').forEach(btn => btn.addEventListener('click', () => {
      const nextL = btn.getAttribute('data-stmt14-share-lang');
      if (!STMT14_SHARE_LANGS.includes(nextL) || !_stmt14ShareState) return;
      _stmt14ShareState.lang = nextL;
      _stmt14ShareState.customText = null;
      try { localStorage.setItem(STMT14_SHARE_LANG_KEY, nextL); } catch (_) {}
      renderStmt14ShareModalBody();
    }));
    const copyBtn = document.getElementById('stmt14ShareCopyBtn');
    if (copyBtn && ta) {
      copyBtn.addEventListener('click', () => {
        const trCopyBtn = () => {
          if (window.MFG_I18N && typeof window.MFG_I18N.getLang === 'function' && window.MFG_I18N.getLang() !== 'en' && typeof window.MFG_I18N.translateDom === 'function') {
            window.MFG_I18N.translateDom(copyBtn);
          }
        };
        const done = () => {
          stateRef.shareTriggered = true;
          sentCtl.syncWrap();
          copyBtn.innerHTML = '<span>Copied</span>';
          trCopyBtn();
          setTimeout(() => {
            if (copyBtn.isConnected) {
              copyBtn.innerHTML = `${ic('copy')} <span>Copy Message</span>`;
              trCopyBtn();
            }
          }, 1500);
        };
        const cleanCopy = _cleanOutwardCopy(ta.value);
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(cleanCopy).then(done).catch(() => {
            stateRef.shareTriggered = true;
            sentCtl.syncWrap();
            ta.select();
          });
        } else {
          stateRef.shareTriggered = true;
          sentCtl.syncWrap();
          ta.select();
        }
      });
    }
    const printBtn = document.getElementById('stmt14SharePrintBtn');
    if (printBtn) {
      printBtn.addEventListener('click', () => {
        if (_canPromptModalSentMark('customer', stateRef.model.custName, stateRef.ctx, stateRef.model.closingBal)) {
          stateRef.shareTriggered = true;
          sentCtl.syncWrap();
        } else {
          closeStmt14ShareModal();
        }
        setTimeout(() => { try { window.print(); } catch (_) {} }, 60);
      });
    }
    if (window.MFG_I18N && typeof window.MFG_I18N.getLang === 'function' && window.MFG_I18N.getLang() !== 'en' && typeof window.MFG_I18N.translateDom === 'function') {
      window.MFG_I18N.translateDom(modal);
    }
  }

  function _stmt14ShareScopeSig(ctx, m) {
    const l = (m && m.lSoa14) || _rdlSeatLens(ctx);
    const st = (ctx && ctx.state) || {};
    const uid = st.activeUserId != null && st.activeUserId !== '' ? String(st.activeUserId) : (st.activeUserIdx != null ? String(st.activeUserIdx) : '');
    const aCos = Array.isArray(st.allowedCompanyNames) ? st.allowedCompanyNames.join(',') : '';
    return `${ctx.ind || ''}|${ctx.co || ''}|${(m && m.custName) || ''}|${(m && m.from) || ''}|${(m && m.to) || ''}|${ctx.basis || 'tx'}|${l.books ? 1 : 0}|${st._officialScopeActive ? 1 : 0}|${uid}|${aCos}`;
  }

  function _syncStmt14ShareModalScope(ctx, stObj) {
    if (!_stmt14ShareState) return;
    const st = stObj || (ctx && ctx.state) || {};
    const curStId = String(st.activeStatement || '01').padStart(2, '0');
    const curLens = _rdlSeatLens(ctx);
    const curSig = _stmt14ShareScopeSig(ctx, buildStmt14Model(ctx));
    if ((st.view && st.view !== 'statements') || curStId !== '14' || !curLens.books || Boolean(st.kioskLocked) || curSig !== _stmt14ShareState.scopeSig) {
      closeStmt14ShareModal();
    }
  }

  function openStmt14ShareModal(ctxOverride) {
    if (typeof document === 'undefined' || !document.body) return false;
    if (_stmt14ShareState) closeStmt14ShareModal();
    const ent = window.MFG_ENTERPRISE;
    const seedObj = window.MFG_SEED || (typeof SEED !== 'undefined' ? SEED : {});
    const stObj = (ent && ent.STATE) || window.STATE || {};
    const ctx = ctxOverride || buildRdlContext(seedObj, stObj);
    const m = buildStmt14Model(ctx);
    if (!m.lSoa14 || !m.lSoa14.books || (ctx.state && ctx.state.kioskLocked) || !m.custName || m.custName === 'ALL') {
      return false;
    }
    let modal = document.getElementById('stmt14ShareModal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'stmt14ShareModal';
      modal.className = 'modal-backdrop';
      modal.hidden = true;
      modal.addEventListener('click', ev => { if (ev.target === modal) closeStmt14ShareModal(); });
      document.body.appendChild(modal);
    }
    let savedLang = 'en_ar';
    try {
      const ls = localStorage.getItem(STMT14_SHARE_LANG_KEY);
      if (STMT14_SHARE_LANGS.includes(ls)) savedLang = ls;
    } catch (_) {}
    const keyHandler = ev => {
      if (ev.key === 'Escape') {
        const tgtId = ev && ev.target && ev.target.id;
        if (tgtId === 'stmt14PhoneInput' && _stmt14ShareState && _stmt14ShareState.editingPhone) {
          return;
        }
        ev.preventDefault();
        closeStmt14ShareModal();
      }
    };
    document.addEventListener('keydown', keyHandler, true);
    const scopeSig = _stmt14ShareScopeSig(ctx, m);
    _stmt14ShareState = {
      model: m,
      ctx,
      scopeSig,
      lang: savedLang,
      returnFocus: document.activeElement,
      keyHandler
    };
    modal.hidden = false;
    renderStmt14ShareModalBody();
    return true;
  }

  function render14CustomerStatement(meta, ctx) {
    const m = buildStmt14Model(ctx);
    const { lSoa14, isMfg, dt, custName, periodRows, openDr, openCr, openBal, totDr, totCr, totM3, closingBal, bd14, siteList, from, to } = m;
    let runBal = openBal;
    const dash = '-';
    const stObj14 = (ctx && ctx.state) || (typeof window !== 'undefined' && window.MFG_ENTERPRISE && window.MFG_ENTERPRISE.STATE) || {};
    const retCtx14 = stObj14.stmt14ReturnCtx
      && String(stObj14.stmt14ReturnCtx.company || '') === String(stObj14.company || '')
      && (stObj14.stmt14ReturnCtx.userIdx === undefined || stObj14.stmt14ReturnCtx.userIdx === stObj14.activeUserIdx)
      ? stObj14.stmt14ReturnCtx
      : null;
    const retBtn14Html = retCtx14
      ? `<button type="button" class="rdl-tb-btn" data-stmt14-return="1"><span>Back to</span> <span>${esc(retCtx14.label || 'Receivables')}</span></button>`
      : '';
    const canShare14 = Boolean(lSoa14.books && !(ctx.state && ctx.state.kioskLocked) && custName && custName !== 'ALL');
    const actions14Html = (retBtn14Html || canShare14)
      ? `<div class="rdl-stmt16-actions no-print"><div class="rdl-stmt16-btn-group">${retBtn14Html}</div><div class="rdl-stmt16-btn-group">${canShare14 ? `<button type="button" class="rdl-tb-btn rdl-stmt16-share-btn" id="stmt14ShareConfirmBtn">${ic('send_msg')} <span>Share Statement</span></button>` : ''}</div></div>`
      : '';

    return `
      ${sheetHeaderHtml(meta, ctx.co, `Customer Statement of Account (SOA) · Period ${from} to ${to}`)}
      ${actions14Html}
      <div class="rdl-doc-top">
        ${companyBlockHtml(ctx.co)}
        ${metaRowsHtml([
          ['Statement Period', `${from} .. ${to}`],
          ['Account Code', '411 · Customers AR'],
          [isMfg ? 'Dispatched Volume' : dt.volKpi, `${fmtNum(totM3, dt.qtyDp)} ${dt.qtyUnit} (${periodRows.filter(r => !r.is_receipt_row && !r.is_return).length} ${dt.txPlural})`],
          ['Closing Balance', lSoa14.books ? fmtUsdSigned(closingBal, 2) : 'Restricted']
        ])}
      </div>
      ${partyBlockHtml('Statement of Account For / كشف حساب الزبون', custName, siteList ? (isMfg ? `Active Sites: ${siteList}` : `Active Locations: ${siteList}`) : (isMfg ? 'Trade Customer Account' : dt.custSubTitle), 'Account Currency: Fresh USD', '')}
      ${sentStatementBarHtml('customer', custName, ctx, closingBal)}

      <table class="rdl-table">
        <thead>
          <tr>
            <th>Date</th>
            <th>Ticket / Inv</th>
            <th>VAT Inv</th>
            <th>${isMfg ? 'Site' : 'Location'}</th>
            <th>Product</th>
            <th class="num">${esc(dt.qtyCol)}</th>
            <th class="num">Price ($)</th>
            <th class="num">Debit / Billed ($)</th>
            <th class="num">Credit / Paid ($)</th>
            <th class="num">Running Balance ($)</th>
          </tr>
        </thead>
        <tbody>
          <tr class="rdl-subtotal-row">
            <td class="mono">${esc(from)}</td>
            <td colspan="6">Opening Balance Brought Forward (رصيد مدور)</td>
            <td class="num">${lSoa14.books ? fmtUsd(openDr, 2) : 'Restricted'}</td>
            <td class="num">${lSoa14.books ? fmtUsd(openCr, 2) : 'Restricted'}</td>
            <td class="num bold">${lSoa14.books ? fmtUsdSigned(runBal, 2) : 'Restricted'}</td>
          </tr>
          ${periodRows.slice(-140).map(r => {
            const dr = Number(r.total_usd || 0);
            const cr = Number(r.paid_usd || 0);
            runBal += (dr - cr);
            return `
              <tr>
                <td class="mono">${esc(rowDate(r, ctx.basis))}</td>
                <td class="mono">${esc(r.ticket_no || r.invoice_no || dash)}</td>
                <td class="mono bold">${esc(r.vat_inv || dash)}</td>
                <td>${esc(r.site || dash)}</td>
                <td>${esc(r.product || dash)}</td>
                <td class="num">${fmtNum(r.qty, dt.qtyDp)}</td>
                <td class="num">${fmtUsd(r.unit_price, 2)}</td>
                <td class="num">${fmtUsdSigned(dr, 2)}</td>
                <td class="num">${lSoa14.books ? (cr !== 0 ? fmtUsdSigned(cr, 2) : dash) : 'Restricted'}</td>
                <td class="num bold">${lSoa14.books ? fmtUsdSigned(runBal, 2) : 'Restricted'}</td>
              </tr>
            `;
          }).join('')}
        </tbody>
        <tfoot>
          <tr class="rdl-total-row">
            <td colspan="5">CLOSING STATEMENT BALANCE · ${esc(custName)}</td>
            <td class="num">${fmtNum(totM3, dt.qtyDp)}</td>
            <td>${dash}</td>
            <td class="num">${lSoa14.books ? fmtUsd(openDr + totDr, 2) : fmtUsd(totDr, 2)}</td>
            <td class="num">${lSoa14.books ? fmtUsd(openCr + totCr, 2) : 'Restricted'}</td>
            <td class="num">${lSoa14.books ? fmtUsdSigned(closingBal, 2) : 'Restricted'}</td>
          </tr>
        </tfoot>
      </table>
      ${_renderStmtSettleTieoutHtml({
        id: 'stmt14SettleTieout',
        stmtCode: '14',
        hasPeriodDiscounts: bd14.hasPeriodDiscounts,
        title: 'Period Settlement Breakdown',
        cashLabel: 'Cash Received',
        cashUsd: bd14.totCashReceived,
        carriedUsd: bd14.totCarried,
        discountUsd: bd14.totDiscount,
        settledUsd: bd14.totSettled
      })}
      ${signatureRowHtml('Prepared by Accounting / إعداد المحاسبة', 'Customer Confirmation / مصادقة الزبون')}
      ${sheetFooterHtml(ctx.co, 1, 1)}
    `;
  }

  function render15SupplierBalances(meta, ctx) {
    const lAp15 = _rdlSeatLens(ctx);
    if (!lAp15.books && !lAp15.expenses) {
      return renderRdlRestrictedSheet(meta, ctx.co, 'Supplier Balances', 'Restricted by seat permissions');
    }
    const asof = ctx.rdl.params.asof || ctx.rdl.params.to;
    const supFilter = _rdlResolveFilterName(ctx, 'supplier', ctx.rdl.params.supplier, ctx.suppliers);
    const bySup = new Map();

    const addSup = (sup, d, type, billed, paid) => {
      if (!d || d > asof) return;
      const s = sup || '(Unassigned Supplier)';
      if (supFilter && supFilter !== 'ALL' && s !== supFilter) return;
      const g = bySup.get(s) || { supplier: s, rmUsd: 0, haulUsd: 0, expUsd: 0, billed: 0, paid: 0, lastDate: d };
      if (type === 'rm') g.rmUsd += billed;
      else if (type === 'haul') g.haulUsd += billed;
      else if (type === 'exp') g.expUsd += billed;
      g.billed += billed;
      g.paid += paid;
      if (d > g.lastDate) g.lastDate = d;
      bySup.set(s, g);
    };

    (ctx.apRmLedgerAll || ctx.rmAll).forEach(r => {
      const tp = r.is_settlement_row ? 'settle' : (r.leg === 'haulage' ? 'haul' : 'rm');
      addSup(r.supplier, rowDate(r, ctx.basis), tp, Number(r.total_usd || 0), Number(r.paid_usd || 0));
    });
    ctx.expAll.forEach(r => {
      if (!r.is_ap_credit) return;
      addSup(r.supplier, rowDate(r, ctx.basis), 'exp', Number(r.ap_credit_usd || 0), 0);
    });

    const isMfg = !ctx.ind || ctx.ind === 'Manufacturing';
    const seedCutRdl = (typeof SEED !== 'undefined' && SEED && SEED.generated_at) ? String(SEED.generated_at).slice(0, 10) : '2026-11-04';
    if (isMfg && (!asof || asof >= seedCutRdl) && typeof window !== 'undefined' && typeof window.__mfgComputeThreeLegPayables === 'function') {
      const coKey = ctx.co === 'WTC' ? 'wtc' : (ctx.co === 'BBConstruction' ? 'bbconstruction' : (ctx.co === 'Lions Transport' ? 'lionstransport' : 'manufacturing-group'));
      const legLock15 = _rdlStmtLock();
      const legSig15 = `${ctx.co}|${(legLock15 && typeof legLock15.partyHygieneSig === 'function') ? legLock15.partyHygieneSig('Manufacturing') : '0'}|${(legLock15 && typeof legLock15.watermarkSig === 'function') ? legLock15.watermarkSig('Manufacturing') : '0'}`;
      const legRes = window.__mfgComputeThreeLegPayables({
        company: coKey,
        ignorePeriod: true,
        partySig: legSig15,
        partyResolver: (raw, rCo, d) => _rdlResolveRollup('Manufacturing', 'supplier', raw, ctx.co, d, rCo)
      });
      if (legRes && legRes.byNorm) {
        const lastDateByNorm = new Map();
        bySup.forEach((g, s) => {
          const nk = String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
          const ck = window.MFG_NAMEBOOK ? window.MFG_NAMEBOOK.canonKey(nk) : nk;
          const prev = lastDateByNorm.get(ck) || '';
          if (g.lastDate && g.lastDate > prev) lastDateByNorm.set(ck, g.lastDate);
        });
        _rdlApplyThreeLegRollup(bySup, legRes, ctx, asof, supFilter, true, lastDateByNorm);
      }
    }

    const rows = [...bySup.values()]
      .filter(g => lAp15.books
        ? (Math.abs(g.billed) > 0.01 || Math.abs(g.paid) > 0.01 || Math.abs(g.billed - g.paid) > 0.01)
        : Math.abs(g.billed) > 0.01)
      .sort((a, b) => lAp15.books ? ((b.billed - b.paid) - (a.billed - a.paid)) : (b.billed - a.billed))
      .slice(0, 450);

    const sum = k => rows.reduce((s, r) => s + r[k], 0);

    return `
      ${sheetHeaderHtml(meta, ctx.co, `As at ${asof} · Supplier: ${supFilter === 'ALL' ? 'All Suppliers' : supFilter} · ${isMfg ? '3-Leg Accounts Payable (Account 401)' : 'Vendor & Carrier Accounts Payable (Account 401)'}`)}
      <table class="rdl-table">
        <thead>
          <tr>
            <th>${isMfg ? 'Supplier / Hauler (Account 401)' : 'Supplier / Carrier (Account 401)'}</th>
            <th class="num">${isMfg ? 'Raw Materials ($)' : 'Direct Supply ($)'}</th>
            <th class="num">${isMfg ? 'Transport ($)' : 'Freight / Delivery ($)'}</th>
            <th class="num">Credit Expenses ($)</th>
            <th class="num">Total Credit ($)</th>
            <th class="num">Settled ($)</th>
            <th class="num">Net Payable ($)</th>
            <th>Last Activity</th>
          </tr>
        </thead>
        <tbody>
          ${rows.map(r => {
            const net = r.billed - r.paid;
            return `
              <tr>
                <td class="bold">${esc(r.supplier)}</td>
                <td class="num">${fmtUsd(r.rmUsd)}</td>
                <td class="num">${fmtUsd(r.haulUsd)}</td>
                <td class="num">${fmtUsd(r.expUsd)}</td>
                <td class="num bold">${fmtUsd(r.billed)}</td>
                <td class="num">${lAp15.books ? fmtUsd(r.paid) : 'Restricted'}</td>
                <td class="num bold">${lAp15.books ? fmtUsdSigned(net) : 'Restricted'}</td>
                <td class="mono">${esc(r.lastDate)}</td>
              </tr>
            `;
          }).join('')}
        </tbody>
        <tfoot>
          <tr class="rdl-total-row">
            <td>TOTAL SUPPLIER BALANCES (${rows.length} vendors)</td>
            <td class="num">${fmtUsd(sum('rmUsd'))}</td>
            <td class="num">${fmtUsd(sum('haulUsd'))}</td>
            <td class="num">${fmtUsd(sum('expUsd'))}</td>
            <td class="num">${fmtUsd(sum('billed'))}</td>
            <td class="num">${lAp15.books ? fmtUsd(sum('paid')) : 'Restricted'}</td>
            <td class="num">${lAp15.books ? fmtUsdSigned(sum('billed') - sum('paid')) : 'Restricted'}</td>
            <td>-</td>
          </tr>
        </tfoot>
      </table>
      ${sheetFooterHtml(ctx.co, 1, 1)}
    `;
  }

  const STMT16_SHARE_LANG_KEY = 'isabi_stmt16_share_lang_v1';
  const STMT16_SHARE_LANGS = ['en_ar', 'en', 'ar', 'fr'];
  let _stmt16ShareState = null;
  let _stmt16DiscPrintTimer = null;

  function _stmt16LegDisplay(leg, ind) {
    const l = _normStmt16Leg(leg);
    const isTrd = ind === 'Automotive & Heavy Trading';
    if (l === 'material') return { en: isTrd ? 'Direct Supply (OEM FOB)' : 'Material Leg', ar: isTrd ? 'ذمم الموردين المباشرين (FOB)' : 'طرف المواد والكسارات', fr: isTrd ? 'Approvisionnement direct (FOB)' : 'Volet Matériaux' };
    if (l === 'transport') return { en: isTrd ? 'Freight, Customs & Clearing' : 'Transport Leg (Supplier + Customer)', ar: isTrd ? 'الشحن والجمارك والتخليص' : 'طرف النقل (موردين وزبائن)', fr: isTrd ? 'Fret, douane et dédouanement' : 'Volet Transport' };
    if (l === 'expenses') return { en: 'Expenses Leg', ar: 'طرف المصاريف والخدمات', fr: 'Volet Charges' };
    return { en: 'All Payable Legs', ar: 'كافة الأطراف (شامل)', fr: 'Tous les volets' };
  }

  // ---- Statement 16 Leg-Scoped Vendor Statement Discrepancy Matcher (Hard Rule 15) ----
  const _STMT16_GENERIC_REFS = new Set(['', '-', 'rm', 'exp', 'setl', 'st', 'lc', 'na', 'n/a', 'none']);
  const _STMT16_SUMMARY_LINE_RE = /(?:^|\b)(?:total|subtotal|sub-total|grand\s+total|opening\s+bal(?:ance)?|closing\s+bal(?:ance)?|balance\s+(?:forward|b\/f|c\/f)|balance\s+due\s+to\s+us|charges\s+due\s+from\s+site|payments\s+received|brought\s+forward|carried\s+forward|net\s+payable(?:\s+balance)?|solde\s+(?:initial|final|antérieur|d['’]ouverture|à\s+payer|d[uû]\s+en\s+notre\s+faveur)|total\s+g[eé]n[eé]ral)(?:\b|$)|المجموع|الإجمالي|إجمالي\s+الفترة|رصيد\s*(?:مدور|سابق|نهائي|افتتاحي|مستحق)|الرصيد\s*(?:النهائي|المستحق\s*لنا)/i;
  const _STMT16_CLOSING_LINE_RE = /(?:closing\s+bal(?:ance)?|balance\s+due\s+to\s+us|net\s+payable(?:\s+balance)?|solde\s+(?:final|net|à\s+payer|d[uû]\s+en\s+notre\s+faveur)|الرصيد\s*(?:النهائي|المستحق(?:\s*لنا)?))/i;
  const _STMT16_HEADER_LINE_RE = /^\s*(?:date|tx\s*date|voucher|ref|reference|description|amount|debit|credit|invoiced|paid)\b/i;

  const _STMT16_CMP_STORAGE_KEY = 'isabi_stmt16_cmp_v1';
  const _STMT16_CMP_MAX_ENTRIES = 12;
  const _STMT16_CMP_TTL_MS = 14 * 86400 * 1000;
  const _STMT16_CMP_MAX_TEXT = 65536;
  let _stmt16CmpSaveTimer = null;
  let _stmt16CompareBootHydrated = false;

  let _stmt16CompareState = {
    open: false,
    scopeSig: '',
    persistKey: '',
    text: '',
    statusMsg: '',
    statusTone: '',
    busy: false,
    scopeMode: 'auto',
    filterChip: 'exceptions',
    lastResult: null,
    scanGen: 0
  };

  function _clearStmt16CmpSaveTimer() {
    if (_stmt16CmpSaveTimer) {
      clearTimeout(_stmt16CmpSaveTimer);
      _stmt16CmpSaveTimer = null;
    }
  }

  function _isStmt16CmpDemoKey(pKey) {
    return String(pKey || '').startsWith('demo|');
  }

  function _stmt16CmpStorageMeta(isDemo) {
    if (isDemo) {
      return {
        area: typeof sessionStorage !== 'undefined' ? sessionStorage : null,
        key: 'demo_sbx_' + _STMT16_CMP_STORAGE_KEY
      };
    }
    return {
      area: typeof localStorage !== 'undefined' ? localStorage : null,
      key: _STMT16_CMP_STORAGE_KEY
    };
  }

  function _readStmt16CmpStore(isDemo) {
    const sm = _stmt16CmpStorageMeta(isDemo);
    if (!sm.area) return { entries: {} };
    try {
      const raw = sm.area.getItem(sm.key);
      if (!raw) return { entries: {} };
      const parsed = JSON.parse(raw);
      const srcEntries = (parsed && parsed.entries && typeof parsed.entries === 'object') ? parsed.entries : {};
      const now = Date.now();
      const entries = {};
      Object.keys(srcEntries).forEach(k => {
        const it = srcEntries[k];
        if (!it || typeof it !== 'object') return;
        const txt = String(it.text || '');
        const upd = Number(it.updatedAt || 0);
        if (!txt.trim() || !Number.isFinite(upd) || (now - upd) > _STMT16_CMP_TTL_MS) return;
        entries[k] = {
          text: txt.slice(0, _STMT16_CMP_MAX_TEXT),
          scopeMode: (it.scopeMode === 'all' || it.scopeMode === 'invoices' || it.scopeMode === 'payments') ? it.scopeMode : 'auto',
          filterChip: String(it.filterChip || 'exceptions'),
          wasOpen: Boolean(it.wasOpen),
          updatedAt: upd
        };
      });
      return { entries };
    } catch (_) {
      return { entries: {} };
    }
  }

  function _writeStmt16CmpStore(store, isDemo) {
    const sm = _stmt16CmpStorageMeta(isDemo);
    if (!sm.area) return;
    try {
      const entries = (store && store.entries) || {};
      const kept = Object.entries(entries)
        .filter(([, v]) => v && typeof v.text === 'string' && v.text.trim())
        .sort((a, b) => Number((b[1] && b[1].updatedAt) || 0) - Number((a[1] && a[1].updatedAt) || 0))
        .slice(0, _STMT16_CMP_MAX_ENTRIES);
      if (!kept.length) {
        sm.area.removeItem(sm.key);
        return;
      }
      const nextEntries = {};
      kept.forEach(([k, v]) => { nextEntries[k] = v; });
      sm.area.setItem(sm.key, JSON.stringify({ v: 1, entries: nextEntries }));
    } catch (_) {}
  }

  function _stmt16CmpUid(ctx) {
    const st = (ctx && ctx.state) || {};
    if (st.activeUserId != null && String(st.activeUserId).trim() !== '') {
      return String(st.activeUserId).trim().toLowerCase();
    }
    const ent = (typeof window !== 'undefined' && window.MFG_ENTERPRISE) ? window.MFG_ENTERPRISE : null;
    const au = (ent && typeof ent.activeUser === 'function')
      ? ent.activeUser()
      : ((Array.isArray(st.users) && st.activeUserIdx != null) ? st.users[st.activeUserIdx] : null);
    if (au && (au.id || au.email)) return String(au.id || au.email).trim().toLowerCase();
    return '';
  }

  function _isStmt16CmpDemo(ctx) {
    const st = (ctx && ctx.state) || {};
    const ent = (typeof window !== 'undefined' && window.MFG_ENTERPRISE) ? window.MFG_ENTERPRISE : null;
    const hk = (typeof window !== 'undefined' && window.__mfgStmtHooks) ? window.__mfgStmtHooks : null;
    return Boolean(
      (ent && typeof ent.isDemoScopeActive === 'function' && ent.isDemoScopeActive())
      || (hk && typeof hk.demoScope === 'function' && hk.demoScope())
      || st.company === 'democompany'
      || st.demoVisitor
    );
  }

  function _stmt16CmpPersistKey(ctx, m) {
    const st = (ctx && ctx.state) || {};
    const ent = (typeof window !== 'undefined' && window.MFG_ENTERPRISE) ? window.MFG_ENTERPRISE : null;
    const inSeatPreview = Boolean(
      st.seatPreviewActive
      || (ent && typeof ent.isSeatPreviewActive === 'function' && ent.isSeatPreviewActive())
    );
    if (!st.authed || st.kioskLocked || inSeatPreview) return '';
    const uid = _stmt16CmpUid(ctx);
    const supNorm = String((m && m.supName) || '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (!uid || !supNorm) return '';
    return `${_isStmt16CmpDemo(ctx) ? 'demo' : 'live'}|${uid}|${ctx.ind || 'Manufacturing'}|${ctx.co || 'ALL'}|${supNorm}`;
  }

  function _getStmt16CmpEntry(pKey) {
    if (!pKey) return null;
    const st = _readStmt16CmpStore(_isStmt16CmpDemoKey(pKey));
    return st.entries[pKey] || null;
  }

  function _saveStmt16CmpForKey(pKey, overrides = null) {
    _clearStmt16CmpSaveTimer();
    if (!pKey) return;
    const isDemo = _isStmt16CmpDemoKey(pKey);
    const store = _readStmt16CmpStore(isDemo);
    const txt = overrides && overrides.text !== undefined ? String(overrides.text || '') : String(_stmt16CompareState.text || '');
    if (!txt.trim()) {
      delete store.entries[pKey];
      _writeStmt16CmpStore(store, isDemo);
      return;
    }
    const rawMode = (overrides && overrides.scopeMode !== undefined) ? overrides.scopeMode : _stmt16CompareState.scopeMode;
    const rawChip = (overrides && overrides.filterChip !== undefined) ? overrides.filterChip : _stmt16CompareState.filterChip;
    const wasOpen = (overrides && overrides.wasOpen !== undefined) ? Boolean(overrides.wasOpen) : Boolean(_stmt16CompareState.open);
    store.entries[pKey] = {
      text: txt.slice(0, _STMT16_CMP_MAX_TEXT),
      scopeMode: (rawMode === 'all' || rawMode === 'invoices' || rawMode === 'payments') ? rawMode : 'auto',
      filterChip: String(rawChip || 'exceptions'),
      wasOpen,
      updatedAt: Date.now()
    };
    _writeStmt16CmpStore(store, isDemo);
  }

  function _deleteStmt16CmpForKey(pKey) {
    _clearStmt16CmpSaveTimer();
    if (!pKey) return;
    const isDemo = _isStmt16CmpDemoKey(pKey);
    const store = _readStmt16CmpStore(isDemo);
    if (Object.prototype.hasOwnProperty.call(store.entries, pKey)) {
      delete store.entries[pKey];
      _writeStmt16CmpStore(store, isDemo);
    }
  }

  function _scheduleStmt16CmpSave(pKey) {
    _clearStmt16CmpSaveTimer();
    if (!pKey) return;
    _stmt16CmpSaveTimer = setTimeout(() => {
      _stmt16CmpSaveTimer = null;
      if (_stmt16CompareState.persistKey === pKey) {
        _saveStmt16CmpForKey(pKey);
      }
    }, 220);
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function' && !window.__stmt16CmpPageHideBound) {
    window.__stmt16CmpPageHideBound = true;
    window.addEventListener('pagehide', () => {
      if (_stmt16CmpSaveTimer && _stmt16CompareState.persistKey) {
        _saveStmt16CmpForKey(_stmt16CompareState.persistKey);
      }
    });
  }

  function _hydrateStmt16CmpFromSaved(saved, canBooks) {
    if (!saved || !String(saved.text || '').trim()) return false;
    _stmt16CompareState.text = String(saved.text || '');
    const sMode = saved.scopeMode || 'auto';
    _stmt16CompareState.scopeMode = (!canBooks && (sMode === 'all' || sMode === 'payments')) ? 'invoices' : sMode;
    _stmt16CompareState.filterChip = saved.filterChip || 'exceptions';
    _stmt16CompareState.statusMsg = 'Resumed saved comparison';
    _stmt16CompareState.statusTone = 'is-good';
    return true;
  }

  function _resetStmt16CompareInMemory() {
    _clearStmt16CmpSaveTimer();
    closeStmt14ShareModal();
    closeStmt16ShareModal();
    _stmt16CompareState.open = false;
    _stmt16CompareState.scopeSig = '';
    _stmt16CompareState.persistKey = '';
    _stmt16CompareState.text = '';
    _stmt16CompareState.statusMsg = '';
    _stmt16CompareState.statusTone = '';
    _stmt16CompareState.busy = false;
    _stmt16CompareState.scopeMode = 'auto';
    _stmt16CompareState.filterChip = 'exceptions';
    _stmt16CompareState.lastResult = null;
    _stmt16CompareState.scanGen += 1;
  }

  function resetStmt16CompareState(opts = {}) {
    _resetStmt16CompareInMemory();
    _stmt16CompareBootHydrated = false;
    if (!(opts && opts.preserveStorage)) {
      if (typeof localStorage !== 'undefined') {
        try { localStorage.removeItem(_STMT16_CMP_STORAGE_KEY); } catch (_) {}
      }
      if (typeof sessionStorage !== 'undefined') {
        try { sessionStorage.removeItem('demo_sbx_' + _STMT16_CMP_STORAGE_KEY); } catch (_) {}
      }
    }
  }

  function _stmt16CompareScopeSig(ctx, m) {
    const l = (m && m.lAp16) || _rdlSeatLens(ctx);
    const st = (ctx && ctx.state) || {};
    const uid = _stmt16CmpUid(ctx);
    const aCos = Array.isArray(st.allowedCompanyNames) ? st.allowedCompanyNames.join(',') : '';
    const demoBit = _isStmt16CmpDemo(ctx) ? 1 : 0;
    return `${demoBit}|${ctx.ind || ''}|${ctx.co || ''}|${(m && m.supName) || ''}|${l.books ? 1 : 0}|${uid}|${aCos}`;
  }

  function _syncStmt16CompareScope(ctx, m, opts = {}) {
    const sig = _stmt16CompareScopeSig(ctx, m);
    const nextPersistKey = _stmt16CmpPersistKey(ctx, m);
    if (_stmt16CompareState.scopeSig && (_stmt16CompareState.scopeSig !== sig || (_stmt16CompareState.persistKey && _stmt16CompareState.persistKey !== nextPersistKey))) {
      if (_stmt16CompareState.persistKey && (_stmt16CmpSaveTimer || String(_stmt16CompareState.text || '').trim())) {
        _saveStmt16CmpForKey(_stmt16CompareState.persistKey);
      }
      _resetStmt16CompareInMemory();
    }
    _stmt16CompareState.scopeSig = sig;
    _stmt16CompareState.persistKey = nextPersistKey;
    const canBooks = Boolean(m && m.lAp16 && m.lAp16.books);
    if (!canBooks && (_stmt16CompareState.scopeMode === 'all' || _stmt16CompareState.scopeMode === 'payments')) {
      _stmt16CompareState.scopeMode = 'invoices';
    }
    if (opts && opts.allowBootResume && !_stmt16CompareBootHydrated && nextPersistKey) {
      _stmt16CompareBootHydrated = true;
      if (!_stmt16CompareState.open && !String(_stmt16CompareState.text || '').trim()) {
        let saved = _getStmt16CmpEntry(nextPersistKey);
        if (!saved && m && m.supName) {
          const L16 = _rdlStmtLock();
          const meta16 = (L16 && typeof L16.getRollupMeta === 'function')
            ? L16.getRollupMeta({ industry: ctx.ind || 'Manufacturing', company: ctx.co || 'ALL', partyType: 'supplier', partyName: m.supName })
            : null;
          const uid16 = _stmt16CmpUid(ctx);
          const demoPrefix = `${_isStmt16CmpDemo(ctx) ? 'demo' : 'live'}|${uid16}|${ctx.ind || 'Manufacturing'}|${ctx.co || 'ALL'}|`;
          const aliasList = ((meta16 && meta16.mergedAliases) || []).concat((meta16 && meta16.frozenAliases) || []);
          for (let ai = 0; ai < aliasList.length && !saved; ai++) {
            const aNorm = String(aliasList[ai] || '').trim().toLowerCase().replace(/\s+/g, ' ');
            if (aNorm) saved = _getStmt16CmpEntry(`${demoPrefix}${aNorm}`);
          }
        }
        if (saved && saved.wasOpen && _hydrateStmt16CmpFromSaved(saved, canBooks)) {
          _stmt16CompareState.open = true;
        }
      }
    }
  }

  function _normStmt16CmpRef(raw) {
    const clean = String(raw == null ? '' : raw).trim().toLowerCase().replace(/^#+/, '').replace(/\s+/g, '');
    return _STMT16_GENERIC_REFS.has(clean) ? '' : clean;
  }

  function _normStmt16CmpDate(raw) {
    const s = String(raw == null ? '' : raw).trim();
    let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
    if (m) {
      const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
      if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
        return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      }
    }
    m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
    if (m) {
      const d = Number(m[1]), mo = Number(m[2]), y = Number(m[3]);
      if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
        return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      }
    }
    return '';
  }

  function _parseStmt16CmpMoney(raw) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s || /^(?:lbp|ll)\b/i.test(s) || /\b(?:lbp|ll)\s*$/i.test(s)) return NaN;
    if (/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(s) || /^\d{1,2}[-/.]\d{1,2}[-/.]\d{4}$/.test(s)) return NaN;
    const isParen = /^\([^)]+\)$/.test(s);
    const cleaned = s.replace(/[\$€£,\s]/g, '').replace(/^(?:usd)|(?:usd)$/gi, '').replace(/[()]/g, '');
    if (!/^[+-]?\d+(?:\.\d+)?$/.test(cleaned)) return NaN;
    const v = Number(cleaned);
    if (!Number.isFinite(v)) return NaN;
    return isParen && v > 0 ? -v : v;
  }

  function _splitCsvRespectQuotes(line) {
    const out = [];
    let cur = '';
    let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') { inQ = !inQ; continue; }
      if (ch === ',' && !inQ) { out.push(cur.trim()); cur = ''; continue; }
      cur += ch;
    }
    out.push(cur.trim());
    return out;
  }

  function _dayDiffIso(a, b) {
    if (!a || !b) return 9999;
    const ta = Date.parse(`${a}T00:00:00Z`);
    const tb = Date.parse(`${b}T00:00:00Z`);
    if (!Number.isFinite(ta) || !Number.isFinite(tb)) return 9999;
    return Math.round(Math.abs(ta - tb) / 86400000);
  }

  function parseStmt16VendorSoaText(rawText) {
    const lines = String(rawText || '').replace(/\r\n?/g, '\n').split('\n');
    const rows = [];
    let statedClosingBalance = null;
    let skippedSummaryCount = 0;
    const unparsedLines = [];
    const PAY_KW = /\b(?:payment|paid|settlement|receipt|transfer|wire|cheque|check|settl)\b|دفعة|تسديد|سداد|تحويل|شيك|r[eè]glement|paiement|virement/i;
    const RECV_PAY_KW = /\b(?:payment\s+received|received\s+from|they\s+pay(?:\s+us)?|collection|collected)\b|دفعة\s+مستلمة|مستلم\s+من|تحصيل|paiement\s+re[cç]u|re[cç]u\s+du|encaissement/i;
    const SITE_PAYS_INV_KW = /\b(?:site\s+pays\s+us)\b|الموقع\s+يدفع\s+لنا|le\s+site\s+nous\s+paie/i;
    const INV_KW = /\b(?:invoice|bill|credit|claim|supply|freight|customs|clearing|charge|inv)\b|فاتورة|توريد|استحقاق|facture/i;

    lines.forEach((rawLine, idx) => {
      const trimmed = String(rawLine || '').trim();
      if (!trimmed) return;
      const metaClose = trimmed.match(/^#\s*STATED_CLOSING:\s*([+-]?\d+(?:\.\d+)?)/i);
      if (metaClose) {
        const cv = Number(metaClose[1]);
        if (Number.isFinite(cv)) statedClosingBalance = Math.round(cv * 100) / 100;
        return;
      }
      if (trimmed.startsWith('#')) return;
      if (_STMT16_SUMMARY_LINE_RE.test(trimmed)) {
        skippedSummaryCount += 1;
        if (_STMT16_CLOSING_LINE_RE.test(trimmed)) {
          const numMatches = trimmed.match(/\(?\s*[+-]?\$?\s*\d[\d,]*(?:\.\d+)?\s*\)?/g) || [];
          for (let k = numMatches.length - 1; k >= 0; k--) {
            const mv = _parseStmt16CmpMoney(numMatches[k]);
            if (Number.isFinite(mv)) {
              const rawClose = Math.round(mv * 100) / 100;
              const isDueClose = /balance\s+due\s+to\s+us|solde\s+d[uû]\s+en\s+notre\s+faveur|الرصيد\s*المستحق\s*لنا/i.test(trimmed);
              statedClosingBalance = (isDueClose && rawClose > 0.005) ? -rawClose : rawClose;
              break;
            }
          }
        }
        return;
      }
      if (_STMT16_HEADER_LINE_RE.test(trimmed) && !/\d{2,}/.test(trimmed)) return;

      let cols = null;
      if (trimmed.includes('|')) cols = trimmed.split('|').map(c => c.trim());
      else if (trimmed.includes('\t')) cols = trimmed.split('\t').map(c => c.trim());
      else if (trimmed.includes(';')) cols = trimmed.split(';').map(c => c.trim());
      else if (trimmed.includes(',')) {
        const probeNoQuotes = trimmed.replace(/"[^"]*"/g, '').replace(/(\d),(?=\d{3}(?!\d))/g, '$1');
        if (probeNoQuotes.includes(',')) {
          const csvProtected = trimmed.replace(/"[^"]*"|([+-]?\$?\s*\d{1,3}(?:,\d{3})+(?:\.\d+))|(\$\s*\d{1,3}(?:,\d{3})+)|((?<!\d)\d{1,3}(?:,\d{3})+(?!\d))/g, (m0, g1, g2, g3) => {
            if (g1 || g2 || g3) return m0.replace(/,/g, '');
            return m0;
          });
          const csvCols = _splitCsvRespectQuotes(csvProtected);
          if (csvCols.length >= 2) cols = csvCols;
        }
      }

      let date = '', ref = '', kind = '', amount = NaN, desc = '', colRecvHint = false, colSitePaysHint = false;
      if (cols && cols.length >= 2) {
        const numTokens = [];
        const textTokens = [];
        cols.forEach(c => {
          if (!c || c === '-') return;
          const dHit = !date ? _normStmt16CmpDate(c) : '';
          if (dHit) { date = dHit; return; }
          if (/^(?:invoice|inv|bill|credit|claim|facture)$/i.test(c) || SITE_PAYS_INV_KW.test(c)) {
            kind = 'invoice';
            if (SITE_PAYS_INV_KW.test(c)) colSitePaysHint = true;
            return;
          }
          if (/^(?:payment(?:\s+received)?|paid|settlement|settl|receipt|collection|collected|paiement(?:\s+re[cç]u)?|règlement|encaissement|دفعة(?:\s+مستلمة)?|تحصيل)$/i.test(c) || RECV_PAY_KW.test(c)) {
            kind = 'payment';
            if (RECV_PAY_KW.test(c)) colRecvHint = true;
            return;
          }
          const mHit = _parseStmt16CmpMoney(c);
          if (Number.isFinite(mHit)) { numTokens.push(mHit); return; }
          textTokens.push(c);
        });
        if (!ref && textTokens.length) ref = textTokens[0];
        if (textTokens.length > 1) desc = textTokens.slice(1).join(' · ');
        else if (textTokens.length === 1) desc = textTokens[0];
        if (numTokens.length === 1) {
          amount = numTokens[0];
        } else if (numTokens.length >= 2) {
          // Two numeric columns (e.g. Debit/Paid | Credit/Invoiced, or Invoiced | Paid)
          const nonZero = numTokens.filter(v => Math.abs(v) > 0.004);
          amount = nonZero.length ? nonZero[nonZero.length - 1] : numTokens[numTokens.length - 1];
        }
      } else {
        // Free-form text line (e.g. WhatsApp line: 2026-10-15 #INV-442 $1,250.00 Aggregate)
        let work = trimmed;
        const dm = work.match(/\b(\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{4})\b/);
        if (dm) {
          date = _normStmt16CmpDate(dm[1]);
          work = (work.slice(0, dm.index) + ' ' + work.slice(dm.index + dm[0].length)).trim();
        }
        const rm = work.match(/(?:#|ref[:\s]+|inv[:\s]+|bl[:\s]+)([A-Za-z0-9\-_/]+)/i) || work.match(/\b([A-Za-z]{1,6}[-_/]?\d{2,}[A-Za-z0-9\-_/]*)\b/);
        if (rm) {
          ref = rm[1];
          work = (work.slice(0, rm.index) + ' ' + work.slice(rm.index + rm[0].length)).trim();
        }
        const ams = work.match(/\(?\s*[+-]?\$?\s*\d[\d,]*(?:\.\d+)?\s*\)?/g) || [];
        for (let k = ams.length - 1; k >= 0; k--) {
          const mv = _parseStmt16CmpMoney(ams[k]);
          if (Number.isFinite(mv)) {
            amount = mv;
            const pos = work.lastIndexOf(ams[k]);
            if (pos >= 0) work = (work.slice(0, pos) + ' ' + work.slice(pos + ams[k].length)).trim();
            break;
          }
        }
        desc = work.replace(/\s+/g, ' ').trim();
      }

      if (!Number.isFinite(amount)) {
        unparsedLines.push(trimmed);
        return;
      }
      if (!kind) {
        if (PAY_KW.test(`${ref} ${desc}`) || RECV_PAY_KW.test(`${ref} ${desc} ${trimmed}`)) kind = 'payment';
        else if (INV_KW.test(`${ref} ${desc}`) || SITE_PAYS_INV_KW.test(`${ref} ${desc} ${trimmed}`)) kind = 'invoice';
        else kind = 'invoice';
      }
      const roundAmt = Math.round(Math.abs(amount) * 100) / 100;
      const signedAmt = (kind === 'invoice' && amount < -0.005) ? -roundAmt : roundAmt;
      rows.push({
        idx: rows.length,
        lineNo: idx + 1,
        rawLine: trimmed,
        date,
        ref: String(ref || '-').trim() || '-',
        refNorm: _normStmt16CmpRef(ref),
        kind,
        amount: signedAmt,
        recvHint: Boolean(colRecvHint || RECV_PAY_KW.test(`${ref} ${desc} ${trimmed}`)),
        sitePaysHint: Boolean(colSitePaysHint || SITE_PAYS_INV_KW.test(`${ref} ${desc} ${trimmed}`)),
        desc: String(desc || ref || '-').trim()
      });
    });

    return { rows, statedClosingBalance, skippedSummaryCount, unparsedLines };
  }

  function compareStmt16WithVendorRows(ctx, m, vendorInput, opts = {}) {
    const canBooks = Boolean(m && m.lAp16 && m.lAp16.books);
    const parsed = (vendorInput && Array.isArray(vendorInput.rows))
      ? vendorInput
      : parseStmt16VendorSoaText(typeof vendorInput === 'string' ? vendorInput : '');
    const vendorRows = parsed.rows || [];

    const reqScope = String((opts && opts.scope) || 'auto').toLowerCase();
    const hasVendorPayments = vendorRows.some(r => r.kind === 'payment');
    const effScope = !canBooks
      ? 'invoices'
      : (reqScope === 'all' || reqScope === 'invoices' || reqScope === 'payments'
          ? reqScope
          : (hasVendorPayments ? 'all' : 'invoices'));

    const round2Local = v => Math.round((Number(v || 0) + Number.EPSILON) * 100) / 100;
    const matchScopeKind = it => effScope === 'invoices' ? it.kind === 'invoice' : (effScope === 'payments' ? it.kind === 'payment' : true);
    const toIsabiEntries = (t, fallbackIdx) => {
      const sIdx = t._stmtIdx != null ? t._stmtIdx : fallbackIdx;
      const crVal = round2Local(t.cr || 0);
      const drVal = canBooks ? round2Local(t.dr || 0) : 0;
      const cashUsd = canBooks ? round2Local(t.cash_usd !== undefined ? t.cash_usd : drVal) : 0;
      const discountUsd = canBooks ? round2Local(t.discount_usd || 0) : 0;
      const base = {
        stmtIdx: sIdx,
        date: String(t.date || '').slice(0, 10),
        ref: String(t.ref || '-').trim() || '-',
        refNorm: _normStmt16CmpRef(t.ref),
        co: String(t.co || ''),
        leg: String(t.leg || 'material'),
        type: String(t.type || ''),
        desc: String(t.desc || ''),
        srcKey: String(t.srcKey || ''),
        srcId: t.srcId != null ? String(t.srcId) : '',
        srcLeg: String(t.srcLeg || t.leg || ''),
        srcDomainTbl: String(t.srcDomainTbl || ''),
        srcDomainId: t.srcDomainId != null ? String(t.srcDomainId) : '',
        srcMultiUplift: Boolean(t.srcMultiUplift),
        srcFromLanded: Boolean(t.srcFromLanded)
      };
      const payExtra = { kind: 'payment', amount: drVal, cashUsd, discountUsd };
      if (Math.abs(crVal) > 0.005 && Math.abs(drVal) > 0.005) {
        return [
          Object.assign({}, base, { kind: 'invoice', amount: crVal }),
          Object.assign({}, base, payExtra)
        ];
      }
      if (Math.abs(drVal) > 0.005 && Math.abs(crVal) <= 0.005) {
        return [Object.assign({}, base, payExtra)];
      }
      return [Object.assign({}, base, { kind: 'invoice', amount: crVal })];
    };

    const isabiPeriodAll = (m && Array.isArray(m.periodRows) ? m.periodRows : [])
      .flatMap((t, i) => toIsabiEntries(t, i))
      .filter(it => (canBooks || it.kind !== 'payment') && matchScopeKind(it));

    const otherPool = (m && Array.isArray(m.allLegsTx) ? m.allLegsTx : [])
      .flatMap((t, i) => toIsabiEntries(t, i))
      .filter(it => (canBooks || it.kind !== 'payment') && matchScopeKind(it))
      .filter(it => {
        const diffLeg = Boolean(m && m.leg && m.leg !== 'ALL' && it.leg !== m.leg);
        const outWindow = Boolean(m && m.from && m.to && it.date && (it.date < m.from || it.date > m.to));
        return diffLeg || outWindow;
      });

    // Exclude payment lines when !canBooks or scoped to Invoices Only (never leak settlement counts/deltas)
    const isDueToUsCmp = Boolean(m && m.owedToUsOnly);
    const allPeriodSitePaysCharges = Boolean(
      m && Array.isArray(m.periodRows)
      && m.periodRows.some(t => t && t.site_pays && Number(t.cr || 0) < -0.005)
      && m.periodRows.every(t => !t || Math.abs(Number(t.cr || 0)) <= 0.005 || Boolean(t.site_pays))
    );
    const activeVendorRows = vendorRows
      .filter(r => (canBooks || r.kind !== 'payment') && matchScopeKind(r))
      .map(r => {
        if (r.kind === 'payment' && r.amount > 0.005 && (r.recvHint || isDueToUsCmp)) {
          return Object.assign({}, r, { amount: round2Local(-r.amount) });
        }
        if (r.kind === 'invoice') {
          if (r.sitePaysHint) {
            return Object.assign({}, r, { amount: round2Local(-Math.abs(r.amount)) });
          }
          if ((isDueToUsCmp || allPeriodSitePaysCharges) && Math.abs(r.amount) > 0.005) {
            return Object.assign({}, r, { amount: round2Local(-r.amount) });
          }
        }
        return r;
      });
    const usedVendor = new Set();
    const usedIsabi = new Set();
    const pairs = [];
    const matchedVendorKeys = new Set();
    const isabiStatusByRow = new Map();
    const setIsabiRowStatus = (stmtIdx, hit) => {
      if (stmtIdx == null) return;
      const prio = { amount_delta: 1, unbooked_discount: 1, in_isabi_only: 2, matched: 3 };
      const prev = isabiStatusByRow.get(stmtIdx);
      if (!prev || (prio[hit.status] ?? 9) <= (prio[prev.status] ?? 9)) {
        isabiStatusByRow.set(stmtIdx, hit);
      }
    };

    const bindPair = (vIdx, iIdx, status, note = '') => {
      usedVendor.add(vIdx);
      usedIsabi.add(iIdx);
      const vr = activeVendorRows[vIdx];
      const ir = isabiPeriodAll[iIdx];
      const deltaUsd = round2Local(vr.amount - ir.amount);
      matchedVendorKeys.add(`${vr.date}|${vr.refNorm}|${vr.kind}|${vr.amount.toFixed(2)}`);
      pairs.push({
        status,
        kind: vr.kind,
        date: vr.date || ir.date,
        co: ir.co || '',
        vendorRef: vr.ref,
        isabiRef: ir.ref,
        vendorDesc: vr.desc,
        isabiDesc: ir.desc,
        vendorAmt: vr.amount,
        isabiAmt: ir.amount,
        deltaUsd,
        note,
        stmtIdx: ir.stmtIdx,
        srcKey: ir.srcKey || '',
        srcId: ir.srcId || '',
        srcLeg: ir.srcLeg || ir.leg || '',
        srcDomainTbl: ir.srcDomainTbl || '',
        srcDomainId: ir.srcDomainId || '',
        srcMultiUplift: Boolean(ir.srcMultiUplift),
        srcFromLanded: Boolean(ir.srcFromLanded)
      });
      setIsabiRowStatus(ir.stmtIdx, { status, deltaUsd, vendorRef: vr.ref, vendorAmt: vr.amount });
    };

    const isUnbookedDiscPaymentMatch = (vr, ir) => Boolean(
      canBooks
      && vr && ir
      && vr.kind === 'payment' && ir.kind === 'payment'
      && ir.cashUsd > 0.005
      && ir.discountUsd > 0.005
      && Math.abs(vr.amount - ir.cashUsd) <= 0.02
      && Math.abs(vr.amount - ir.amount) > 0.02
    );
    const fmtUnbookedDiscNote = (ir, dd = 0) => {
      const off = (dd > 0 && dd < 9000) ? ` (Date ${dd}d offset)` : '';
      return `Cash ${fmtUsd(ir.cashUsd, 2)} matches${off}; ${fmtUsd(ir.discountUsd, 2)} discount not on vendor SOA`;
    };

    // Pass 1: exact ref + kind + amount within $0.02
    activeVendorRows.forEach((vr, vIdx) => {
      if (usedVendor.has(vIdx) || !vr.refNorm) return;
      let bestIdx = -1, bestDiff = 9999;
      isabiPeriodAll.forEach((ir, iIdx) => {
        if (usedIsabi.has(iIdx) || ir.kind !== vr.kind || ir.refNorm !== vr.refNorm) return;
        if (Math.abs(vr.amount - ir.amount) > 0.02) return;
        const dd = _dayDiffIso(vr.date, ir.date);
        if (bestIdx < 0 || dd < bestDiff) { bestIdx = iIdx; bestDiff = dd; }
      });
      if (bestIdx >= 0) bindPair(vIdx, bestIdx, 'matched', bestDiff > 0 && bestDiff < 9000 ? `Date ${bestDiff}d offset` : '');
    });

    // Pass 1b: exact ref + payment cash_usd match with ISABI settlement discount -> Unbooked Discount on Vendor SOA
    activeVendorRows.forEach((vr, vIdx) => {
      if (usedVendor.has(vIdx) || !vr.refNorm) return;
      let bestIdx = -1, bestDiff = 9999;
      isabiPeriodAll.forEach((ir, iIdx) => {
        if (usedIsabi.has(iIdx) || ir.refNorm !== vr.refNorm) return;
        if (!isUnbookedDiscPaymentMatch(vr, ir)) return;
        const dd = _dayDiffIso(vr.date, ir.date);
        if (bestIdx < 0 || dd < bestDiff) { bestIdx = iIdx; bestDiff = dd; }
      });
      if (bestIdx >= 0) bindPair(vIdx, bestIdx, 'unbooked_discount', fmtUnbookedDiscNote(isabiPeriodAll[bestIdx], bestDiff));
    });

    // Pass 2: exact ref + kind + amount delta
    activeVendorRows.forEach((vr, vIdx) => {
      if (usedVendor.has(vIdx) || !vr.refNorm) return;
      let bestIdx = -1, bestScore = 1e12;
      isabiPeriodAll.forEach((ir, iIdx) => {
        if (usedIsabi.has(iIdx) || ir.kind !== vr.kind || ir.refNorm !== vr.refNorm) return;
        const dd = _dayDiffIso(vr.date, ir.date);
        const ad = Math.abs(vr.amount - ir.amount);
        const sc = (dd < 9000 ? dd * 1000 : 500000) + ad;
        if (bestIdx < 0 || sc < bestScore) { bestIdx = iIdx; bestScore = sc; }
      });
      if (bestIdx >= 0) bindPair(vIdx, bestIdx, 'amount_delta', 'Same ref, amount differs');
    });

    // Pass 3: exact date + kind + amount within $0.02
    activeVendorRows.forEach((vr, vIdx) => {
      if (usedVendor.has(vIdx) || !vr.date) return;
      const hitIdx = isabiPeriodAll.findIndex((ir, iIdx) =>
        !usedIsabi.has(iIdx) && ir.kind === vr.kind && ir.date === vr.date && Math.abs(vr.amount - ir.amount) <= 0.02
      );
      if (hitIdx >= 0) bindPair(vIdx, hitIdx, 'matched');
    });

    // Pass 4: ±3d date + kind + amount within $0.02
    activeVendorRows.forEach((vr, vIdx) => {
      if (usedVendor.has(vIdx) || !vr.date) return;
      let bestIdx = -1, bestDiff = 99;
      isabiPeriodAll.forEach((ir, iIdx) => {
        if (usedIsabi.has(iIdx) || ir.kind !== vr.kind) return;
        const dd = _dayDiffIso(vr.date, ir.date);
        if (dd <= 3 && Math.abs(vr.amount - ir.amount) <= 0.02 && dd < bestDiff) {
          bestIdx = iIdx; bestDiff = dd;
        }
      });
      if (bestIdx >= 0) bindPair(vIdx, bestIdx, 'matched', `Date ${bestDiff}d offset`);
    });

    // Pass 4b: exact date (then +-3d) payment cash_usd match with ISABI discount -> Unbooked Discount on Vendor SOA
    activeVendorRows.forEach((vr, vIdx) => {
      if (usedVendor.has(vIdx) || !vr.date || vr.kind !== 'payment') return;
      const hitIdx = isabiPeriodAll.findIndex((ir, iIdx) =>
        !usedIsabi.has(iIdx) && ir.date === vr.date && isUnbookedDiscPaymentMatch(vr, ir)
      );
      if (hitIdx >= 0) bindPair(vIdx, hitIdx, 'unbooked_discount', fmtUnbookedDiscNote(isabiPeriodAll[hitIdx], 0));
    });
    activeVendorRows.forEach((vr, vIdx) => {
      if (usedVendor.has(vIdx) || !vr.date || vr.kind !== 'payment') return;
      let bestIdx = -1, bestDiff = 99;
      isabiPeriodAll.forEach((ir, iIdx) => {
        if (usedIsabi.has(iIdx) || !isUnbookedDiscPaymentMatch(vr, ir)) return;
        const dd = _dayDiffIso(vr.date, ir.date);
        if (dd <= 3 && dd < bestDiff) { bestIdx = iIdx; bestDiff = dd; }
      });
      if (bestIdx >= 0) bindPair(vIdx, bestIdx, 'unbooked_discount', fmtUnbookedDiscNote(isabiPeriodAll[bestIdx], bestDiff));
    });

    // Pass 5: unique unmatched ISABI row on same exact date + kind -> amount delta
    activeVendorRows.forEach((vr, vIdx) => {
      if (usedVendor.has(vIdx) || !vr.date) return;
      const sameDateUnmatchedV = activeVendorRows.filter((x, xi) => !usedVendor.has(xi) && x.kind === vr.kind && x.date === vr.date);
      const sameDateUnmatchedI = isabiPeriodAll.map((ir, iIdx) => ({ ir, iIdx })).filter(p => !usedIsabi.has(p.iIdx) && p.ir.kind === vr.kind && p.ir.date === vr.date);
      if (sameDateUnmatchedV.length === 1 && sameDateUnmatchedI.length === 1) {
        bindPair(vIdx, sameDateUnmatchedI[0].iIdx, 'amount_delta', 'Same date, amount differs');
      }
    });

    // Pass 6 & 7: duplicates, booked other leg / period, or missing in ISABI
    const usedOther = new Set();
    activeVendorRows.forEach((vr, vIdx) => {
      if (usedVendor.has(vIdx)) return;
      const dupKey = `${vr.date}|${vr.refNorm}|${vr.kind}|${vr.amount.toFixed(2)}`;
      if (matchedVendorKeys.has(dupKey)) {
        pairs.push({
          status: 'duplicate_vendor',
          kind: vr.kind,
          date: vr.date,
          vendorRef: vr.ref,
          isabiRef: '-',
          vendorDesc: vr.desc,
          isabiDesc: 'Duplicate line on vendor statement',
          vendorAmt: vr.amount,
          isabiAmt: 0,
          deltaUsd: vr.amount,
          note: 'Repeated on vendor statement',
          stmtIdx: null
        });
        return;
      }
      const otherIdx = otherPool.findIndex((or, oi) => {
        if (usedOther.has(oi) || or.kind !== vr.kind) return false;
        const amtOk = Math.abs(vr.amount - or.amount) <= 0.02;
        if (vr.refNorm && or.refNorm === vr.refNorm && amtOk) return true;
        if (vr.date && or.date === vr.date && amtOk) return true;
        return false;
      });
      if (otherIdx >= 0) {
        usedOther.add(otherIdx);
        const or = otherPool[otherIdx];
        const legDisplay = _stmt16LegDisplay(or.leg, ctx && ctx.ind).en;
        const noteParts = [];
        if (m && m.leg && m.leg !== 'ALL' && or.leg !== m.leg) noteParts.push(legDisplay);
        if (m && m.from && m.to && or.date && (or.date < m.from || or.date > m.to)) noteParts.push(or.date);
        pairs.push({
          status: 'other_leg_or_period',
          kind: vr.kind,
          date: vr.date || or.date,
          vendorRef: vr.ref,
          isabiRef: or.ref,
          vendorDesc: vr.desc,
          isabiDesc: or.desc,
          vendorAmt: vr.amount,
          isabiAmt: or.amount,
          deltaUsd: 0,
          note: noteParts.join(' · '),
          otherLeg: or.leg,
          otherDate: or.date,
          stmtIdx: null
        });
        return;
      }
      pairs.push({
        status: 'missing_in_isabi',
        kind: vr.kind,
        date: vr.date,
        vendorRef: vr.ref,
        isabiRef: '-',
        vendorDesc: vr.desc,
        isabiDesc: 'Not posted in ISABI',
        vendorAmt: vr.amount,
        isabiAmt: 0,
        deltaUsd: vr.amount,
        note: '',
        stmtIdx: null
      });
    });

    // Remaining unmatched ISABI period rows
    isabiPeriodAll.forEach((ir, iIdx) => {
      if (usedIsabi.has(iIdx)) return;
      pairs.push({
        status: 'in_isabi_only',
        kind: ir.kind,
        date: ir.date,
        vendorRef: '-',
        isabiRef: ir.ref,
        vendorDesc: 'On ISABI books only',
        isabiDesc: ir.desc,
        vendorAmt: 0,
        isabiAmt: ir.amount,
        deltaUsd: round2Local(-ir.amount),
        note: '',
        stmtIdx: ir.stmtIdx
      });
      setIsabiRowStatus(ir.stmtIdx, { status: 'in_isabi_only', deltaUsd: round2Local(-ir.amount), vendorRef: '-', vendorAmt: 0 });
    });

    const counts = {
      matched: pairs.filter(r => r.status === 'matched').length,
      missingInIsabi: pairs.filter(r => r.status === 'missing_in_isabi').length,
      amountDelta: pairs.filter(r => r.status === 'amount_delta').length,
      unbookedDiscount: pairs.filter(r => r.status === 'unbooked_discount').length,
      otherLegOrPeriod: pairs.filter(r => r.status === 'other_leg_or_period').length,
      duplicateVendor: pairs.filter(r => r.status === 'duplicate_vendor').length,
      inIsabiOnly: pairs.filter(r => r.status === 'in_isabi_only').length
    };
    const exceptionsCount = counts.missingInIsabi + counts.amountDelta + counts.unbookedDiscount + counts.otherLegOrPeriod + counts.duplicateVendor + counts.inIsabiOnly;
    const vendorInvoiceTot = round2Local(activeVendorRows.filter(r => r.kind === 'invoice').reduce((s, r) => s + r.amount, 0));
    const isabiInvoiceTot = round2Local(isabiPeriodAll.filter(r => r.kind === 'invoice').reduce((s, r) => s + r.amount, 0));
    const netDeltaUsd = round2Local(vendorInvoiceTot - isabiInvoiceTot);
    const statedClosingBalance = canBooks && parsed.statedClosingBalance != null ? parsed.statedClosingBalance : null;
    const closingDeltaUsd = (canBooks && statedClosingBalance != null)
      ? round2Local(statedClosingBalance - Number((m && m.closingBal) || 0))
      : null;

    pairs.sort((a, b) => {
      const ord = { missing_in_isabi: 0, amount_delta: 1, unbooked_discount: 2, duplicate_vendor: 3, other_leg_or_period: 4, in_isabi_only: 5, matched: 6 };
      const oa = ord[a.status] ?? 9, ob = ord[b.status] ?? 9;
      if (oa !== ob) return oa - ob;
      return String(a.date || '').localeCompare(String(b.date || ''));
    });

    return {
      scope: effScope,
      canBooks,
      vendorCount: activeVendorRows.length,
      isabiCount: isabiPeriodAll.length,
      skippedSummaryCount: parsed.skippedSummaryCount || 0,
      counts,
      exceptionsCount,
      netDeltaUsd,
      statedClosingBalance,
      closingDeltaUsd,
      rows: pairs,
      isabiStatusByRow
    };
  }

  function _stmt16CmpStatusLabel(status) {
    if (status === 'matched') return { cls: 'is-good', text: 'Matched' };
    if (status === 'unbooked_discount') return { cls: 'is-warn', text: 'Unbooked Discount on Vendor SOA' };
    if (status === 'amount_delta') return { cls: 'is-warn', text: 'Amount Delta' };
    if (status === 'other_leg_or_period') return { cls: 'is-info', text: 'Other Leg / Date' };
    if (status === 'duplicate_vendor') return { cls: 'is-err', text: 'Duplicate on SOA' };
    if (status === 'in_isabi_only') return { cls: 'is-muted', text: 'In ISABI Only' };
    return { cls: 'is-err', text: 'Missing in ISABI' };
  }

  function getStmt16DiscrepancyRows(cmp, canBooks) {
    const rows = (cmp && Array.isArray(cmp.rows)) ? cmp.rows : [];
    return rows.filter(r => {
      if (!r) return false;
      if (r.status !== 'missing_in_isabi' && r.status !== 'amount_delta' && r.status !== 'duplicate_vendor') return false;
      if (!canBooks && r.kind === 'payment') return false;
      return true;
    });
  }

  function renderStmt16ComparePanelHtml(ctx, m, cmp) {
    if (!_stmt16CompareState.open) return '';
    const canBooks = Boolean(m && m.lAp16 && m.lAp16.books);
    const activeScope = cmp ? cmp.scope : (_stmt16CompareState.scopeMode === 'all' ? 'all' : 'invoices');
    const chip = _stmt16CompareState.filterChip || 'exceptions';
    const allRows = (cmp && cmp.rows) || [];
    const discRows = getStmt16DiscrepancyRows(cmp, canBooks);
    const ent = (typeof window !== 'undefined' && window.MFG_ENTERPRISE) ? window.MFG_ENTERPRISE : null;
    const canPostMissingForRow = r => Boolean(
      r && r.status === 'missing_in_isabi' && ent && typeof ent.canPostStmt16MissingRow === 'function'
      && ent.canPostStmt16MissingRow({ ind: ctx.ind, co: m.co, leg: m.leg, kind: r.kind, supName: m.supName, vendorAmt: r.vendorAmt, allLegsTx: m.allLegsTx })
    );
    const canInspectDeltaForRow = r => Boolean(
      r && r.status === 'amount_delta' && ent && typeof ent.canInspectAdjustStmt16DeltaRow === 'function'
      && ent.canInspectAdjustStmt16DeltaRow({ ind: ctx.ind, co: m.co, leg: m.leg, supName: m.supName, row: r })
    );
    const shownRows = allRows.filter(r => {
      if (chip === 'exceptions') return r.status !== 'matched';
      if (chip === 'missing') return r.status === 'missing_in_isabi';
      if (chip === 'delta') return r.status === 'amount_delta';
      if (chip === 'unbooked_disc') return r.status === 'unbooked_discount';
      if (chip === 'dup') return r.status === 'duplicate_vendor';
      if (chip === 'isabi_only') return r.status === 'in_isabi_only';
      if (chip === 'matched') return r.status === 'matched';
      return true;
    });
    const showActionCol = Boolean(cmp && allRows.some(r => canPostMissingForRow(r) || canInspectDeltaForRow(r)));
    const chipBtn = (k, lbl, cnt) => `<button type="button" class="rdl-cmp-chip ${chip === k ? 'active' : ''}" data-stmt16-cmp-chip="${k}"><span>${lbl}</span>${cnt != null ? ` (<span data-no-i18n="1">${cnt}</span>)` : ''}</button>`;

    return `
      <div class="rdl-stmt16-compare-panel no-print" id="stmt16ComparePanel">
        <div class="rdl-cmp-head">
          <div class="rdl-cmp-title-wrap">
            <span class="rdl-cmp-pill-eyebrow">${ic('sparkles')} <span>Compare Vendor Statement</span></span>
            <strong data-no-i18n="1">${esc(m.supName)}</strong>
            <span class="rdl-cmp-leg-tag"><span>${esc(m.legLbl.en)}</span></span>
          </div>
          <div class="rdl-cmp-tools">
            ${canBooks ? `
              <div class="rdl-cmp-scope-seg" role="group" aria-label="Comparison Scope">
                <button type="button" class="rdl-cmp-seg-btn ${activeScope !== 'all' ? 'active' : ''}" data-stmt16-cmp-scope="invoices"><span>Invoices Only</span></button>
                <button type="button" class="rdl-cmp-seg-btn ${activeScope === 'all' ? 'active' : ''}" data-stmt16-cmp-scope="all"><span>All Vouchers</span></button>
              </div>
            ` : `<span class="rdl-cmp-leg-tag"><span>Invoices Only</span></span>`}
            <button type="button" class="rdl-tb-btn" id="stmt16CompareCloseBtn"><span>Close</span></button>
          </div>
        </div>
        <div class="rdl-cmp-dropzone" id="stmt16CompareDropzone">
          <textarea id="stmt16CompareInput" class="rdl-cmp-textarea" rows="4" spellcheck="false" placeholder="Paste vendor lines or drop PDF / photo / CSV (Date | Ref | Amount)" aria-label="Vendor statement lines">${esc(_stmt16CompareState.text || '')}</textarea>
          <input type="file" id="stmt16CompareFileInput" accept=".pdf,image/*,.csv,.txt" hidden>
          <div class="rdl-cmp-bar">
            <div class="rdl-cmp-status">
              ${_stmt16CompareState.statusMsg ? `<span class="rdl-cmp-status-badge ${_stmt16CompareState.statusTone || ''}">${esc(_stmt16CompareState.statusMsg)}</span>` : `<span>AI reads PDF or photo lines only; matching is deterministic</span>`}
            </div>
            <div class="rdl-cmp-btn-row">
              <button type="button" class="rdl-tb-btn" id="stmt16CompareScanBtn"${_stmt16CompareState.busy ? ' disabled' : ''}>${ic('upload')} <span>${_stmt16CompareState.busy ? 'Scanning...' : 'Upload PDF / Photo / CSV'}</span></button>
              <button type="button" class="rdl-tb-btn" id="stmt16CompareClearBtn"><span>Clear</span></button>
              <button type="button" class="rdl-tb-btn rdl-stmt16-compare-btn" id="stmt16CompareRunBtn">${ic('bolt')} <span>Compare Lines</span></button>
              ${discRows.length > 0 ? `<button type="button" class="rdl-tb-btn rdl-stmt16-share-btn" id="stmt16ShareDiscrepancyBtn">${ic('send_msg')} <span>Share Discrepancy Note</span> <b data-no-i18n="1">(${discRows.length})</b></button>` : ''}
            </div>
          </div>
        </div>
        ${cmp ? `
          <div class="rdl-cmp-kpis">
            <div class="rdl-cmp-kpi is-good"><small>Matched</small><b data-no-i18n="1">${cmp.counts.matched}</b></div>
            <div class="rdl-cmp-kpi is-err"><small>Missing in ISABI</small><b data-no-i18n="1">${cmp.counts.missingInIsabi}</b></div>
            <div class="rdl-cmp-kpi is-warn"><small>Amount Delta</small><b data-no-i18n="1">${cmp.counts.amountDelta}</b></div>
            ${cmp.counts.unbookedDiscount > 0 ? `<div class="rdl-cmp-kpi is-warn"><small>Unbooked Discount on Vendor SOA</small><b data-no-i18n="1">${cmp.counts.unbookedDiscount}</b></div>` : ''}
            <div class="rdl-cmp-kpi is-info"><small>Other Leg / Date</small><b data-no-i18n="1">${cmp.counts.otherLegOrPeriod}</b></div>
            <div class="rdl-cmp-kpi is-muted"><small>In ISABI Only</small><b data-no-i18n="1">${cmp.counts.inIsabiOnly}</b></div>
            ${cmp.counts.duplicateVendor > 0 ? `<div class="rdl-cmp-kpi is-err"><small>Duplicate on SOA</small><b data-no-i18n="1">${cmp.counts.duplicateVendor}</b></div>` : ''}
            ${canBooks && cmp.closingDeltaUsd != null ? `<div class="rdl-cmp-kpi ${Math.abs(cmp.closingDeltaUsd) <= 0.02 ? 'is-good' : 'is-warn'}"><small>Closing Variance</small><b class="mono" data-no-i18n="1">${fmtUsdSigned(cmp.closingDeltaUsd, 2)}</b></div>` : ''}
          </div>
          <div class="rdl-cmp-chips">
            ${chipBtn('exceptions', 'Discrepancies', cmp.exceptionsCount)}
            ${chipBtn('all', 'All Lines', allRows.length)}
            ${chipBtn('missing', 'Missing in ISABI', cmp.counts.missingInIsabi)}
            ${chipBtn('delta', 'Amount Delta', cmp.counts.amountDelta)}
            ${cmp.counts.unbookedDiscount > 0 ? chipBtn('unbooked_disc', 'Unbooked Discount on Vendor SOA', cmp.counts.unbookedDiscount) : ''}
            ${cmp.counts.duplicateVendor > 0 ? chipBtn('dup', 'Duplicate on SOA', cmp.counts.duplicateVendor) : ''}
            ${chipBtn('isabi_only', 'In ISABI Only', cmp.counts.inIsabiOnly)}
            ${chipBtn('matched', 'Matched', cmp.counts.matched)}
          </div>
          <div class="table-wrap rdl-cmp-table-wrap">
            <table class="rdl-table rdl-cmp-table">
              <thead>
                <tr>
                  <th>Status</th>
                  <th>Date</th>
                  <th>Vendor Ref</th>
                  <th>ISABI Ref</th>
                  <th>Details</th>
                  <th class="num">Vendor ($)</th>
                  <th class="num">ISABI ($)</th>
                  <th class="num">Delta ($)</th>
                  ${showActionCol ? `<th class="no-print">Action</th>` : ''}
                </tr>
              </thead>
              <tbody>
                ${shownRows.length ? shownRows.map(r => {
                  const stLbl = _stmt16CmpStatusLabel(r.status);
                  const dtl = r.note ? `${r.vendorDesc || r.isabiDesc || '-'} (${r.note})` : (r.vendorDesc || r.isabiDesc || '-');
                  const origIdx = allRows.indexOf(r);
                  const canPostThis = showActionCol && canPostMissingForRow(r) && origIdx >= 0;
                  const canDeltaThis = showActionCol && !canPostThis && canInspectDeltaForRow(r) && origIdx >= 0;
                  const actionCellHtml = canPostThis
                    ? `<button type="button" class="rdl-tb-btn rdl-cmp-post-btn" data-stmt16-post-missing="${origIdx}">${ic('plus')} <span>+ Post Slip</span></button>`
                    : (canDeltaThis
                        ? `<button type="button" class="rdl-tb-btn rdl-cmp-delta-btn" data-stmt16-inspect-delta="${origIdx}">${ic('edit')} <span>Inspect / Adjust</span></button>`
                        : '<span class="muted" data-no-i18n="1">-</span>');
                  return `
                    <tr>
                      <td><span class="rdl-cmp-inline-pill ${stLbl.cls}"><span>${stLbl.text}</span></span></td>
                      <td class="mono" data-no-i18n="1">${esc(r.date || '-')}</td>
                      <td class="mono" data-no-i18n="1">${esc(r.vendorRef || '-')}</td>
                      <td class="mono" data-no-i18n="1">${esc(r.isabiRef || '-')}</td>
                      <td data-no-i18n="1">${esc(dtl)}</td>
                      <td class="num mono" data-no-i18n="1">${r.vendorAmt ? fmtUsdSigned(r.vendorAmt, 2) : '-'}</td>
                      <td class="num mono" data-no-i18n="1">${r.isabiAmt ? fmtUsdSigned(r.isabiAmt, 2) : '-'}</td>
                      <td class="num mono" data-no-i18n="1">${Math.abs(r.deltaUsd || 0) > 0.005 ? fmtUsdSigned(r.deltaUsd, 2) : '$0.00'}</td>
                      ${showActionCol ? `<td class="no-print">${actionCellHtml}</td>` : ''}
                    </tr>
                  `;
                }).join('') : `<tr><td colspan="${showActionCol ? 9 : 8}" class="rdl-cmp-empty"><span>${cmp.exceptionsCount === 0 && chip === 'exceptions' ? 'All vendor lines match this Statement 16 leg' : 'No lines in this filter'}</span></td></tr>`}
              </tbody>
            </table>
          </div>
        ` : ''}
      </div>
    `;
  }

  function _stmt16ToSettlementPayableLeg(leg) {
    const l = _normStmt16Leg(leg);
    if (l === 'material') return 'quarry';
    if (l === 'transport') return 'transportation';
    if (l === 'expenses') return 'expense';
    return '';
  }

  function _cleanOutwardCopy(s) {
    return String(s == null ? '' : s)
      .replace(/[\u2014\u2013]/g, '-')
      .replace(/[\u2190-\u21FF]/g, '')
      .replace(/\bTHEO\b/gi, '')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
  }

  function buildStmt16Model(ctx) {
    const lAp16 = _rdlSeatLens(ctx);
    const p = ctx.rdl.params || {};
    const isMfg = !ctx.ind || ctx.ind === 'Manufacturing';
    const dt = ctx.domainTerms || DOMAIN_RDL_TERMS['Manufacturing'];
    const leg = _normStmt16Leg(p.leg);
    const legLbl = _stmt16LegDisplay(leg, ctx.ind);
    const rawFilterSup = (p.supplier && p.supplier !== 'ALL') ? p.supplier : (ctx.suppliers[0] || dt.supDefault);
    const supName = _rdlResolveFilterName(ctx, 'supplier', rawFilterSup, ctx.suppliers);
    const normLow = v => String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');
    let tx = [];
    let allLegsTx = [];
    let unpricedZeroCount = 0;

    if (isMfg && typeof window !== 'undefined' && typeof window.__mfgComputeSupplierStatement16Vouchers === 'function') {
      const coKey16 = ctx.co === 'WTC' ? 'wtc' : (ctx.co === 'BBConstruction' ? 'bbconstruction' : (ctx.co === 'Lions Transport' ? 'lionstransport' : 'manufacturing-group'));
      const lock16 = _rdlStmtLock();
      const sig16 = `${ctx.co}|${(lock16 && typeof lock16.partyHygieneSig === 'function') ? lock16.partyHygieneSig('Manufacturing') : '0'}|${(lock16 && typeof lock16.watermarkSig === 'function') ? lock16.watermarkSig('Manufacturing') : '0'}`;
      const res16 = window.__mfgComputeSupplierStatement16Vouchers({
        company: coKey16,
        basis: ctx.basis,
        supplier: supName,
        leg,
        partySig: sig16,
        partyResolver: (raw, rCo, d) => _rdlResolveRollup('Manufacturing', 'supplier', raw, ctx.co, d, rCo)
      });
      const resAll16 = leg === 'ALL'
        ? res16
        : window.__mfgComputeSupplierStatement16Vouchers({
            company: coKey16,
            basis: ctx.basis,
            supplier: supName,
            leg: 'ALL',
            partySig: sig16,
            partyResolver: (raw, rCo, d) => _rdlResolveRollup('Manufacturing', 'supplier', raw, ctx.co, d, rCo)
          });
      if (res16) {
        if (leg === 'material') unpricedZeroCount = Number(res16.unpricedMatCount || 0);
        else if (leg === 'transport') unpricedZeroCount = Number(res16.unpricedTransCount || 0);
      }
      const mapMfgVoucher = (v, idx) => ({
        _stmtIdx: idx,
        date: v.date,
        ref: v.ref || 'RM',
        co: String(v.co || '').trim(),
        leg: v.leg,
        srcKey: v.srcKey || '',
        srcId: v.srcId != null ? String(v.srcId) : '',
        srcLeg: v.srcLeg || v.leg || '',
        type: leg === 'ALL' ? `${v.type} [${v.leg === 'material' ? 'Material' : (v.leg === 'transport' ? 'Transport' : 'Expenses')}]` : v.type,
        pay_method: v.pay_method || '',
        desc: v.desc,
        cr: Number(v.cr || 0),
        dr: lAp16.books ? Number(v.dr || 0) : 0,
        cash_usd: lAp16.books ? Number(v.cash_usd !== undefined ? v.cash_usd : (v.dr || 0)) : 0,
        discount_usd: lAp16.books ? Number(v.discount_usd || 0) : 0,
        carried_usd: lAp16.books ? Number(v.carried_usd || 0) : 0,
        site_pays: Boolean(v.site_pays)
      });
      tx = ((res16 && res16.vouchers) || []).filter(v => lAp16.books || v.type !== 'Settlement').map(mapMfgVoucher);
      allLegsTx = ((resAll16 && resAll16.vouchers) || []).filter(v => lAp16.books || v.type !== 'Settlement').map(mapMfgVoucher);
    } else {
      const targetKey = normLow(supName);
      const supRmRows = (ctx.apRmLedgerAll || ctx.rmAll).filter(r => normLow(r.supplier) === targetKey);
      const supExpRows = ctx.expAll.filter(r => normLow(r.supplier) === targetKey && r.is_ap_credit);
      const hasMatCr = supRmRows.some(r => !r.is_settlement_row && (r.leg || 'material') !== 'haulage' && Math.abs(Number(r.total_usd || 0)) > 0.005);
      const hasTrCr = supRmRows.some(r => !r.is_settlement_row && (r.leg === 'haulage' || r.leg === 'transport') && Math.abs(Number(r.total_usd || 0)) > 0.005);
      const hasExCr = supExpRows.some(r => Math.abs(Number(r.ap_credit_usd || 0)) > 0.005);

      supRmRows.forEach(r => {
        if (r.is_settlement_row && !lAp16.books) return;
        let rowLeg = 'material';
        if (r.is_settlement_row) {
          const pl = String(r.payable_leg || '').toLowerCase();
          const isTrdInd = ctx.ind === 'Automotive & Heavy Trading';
          if (pl === 'quarry' || pl === 'material' || pl === 'oem') rowLeg = 'material';
          else if (pl === 'transportation' || pl === 'haulage' || pl === 'transport' || pl === 'freight') rowLeg = 'transport';
          else if (hasExCr && (pl === 'expense' || pl === 'expenses')) rowLeg = 'expenses';
          else if (hasTrCr && !hasMatCr && !hasExCr) rowLeg = 'transport';
          else if (hasMatCr && !hasTrCr && !hasExCr) rowLeg = 'material';
          else if (isTrdInd && !hasExCr && /freight|customs|clearing|insurance|broker|forward/i.test(supName)) rowLeg = 'transport';
          else if (pl === 'expense' || pl === 'expenses') rowLeg = 'expenses';
          else rowLeg = (isTrdInd && !hasExCr) ? 'material' : 'expenses';
        } else {
          rowLeg = (r.leg === 'haulage' || r.leg === 'transport') ? 'transport' : 'material';
        }
        const srcBase = r.is_settlement_row ? 'Settlement' : (rowLeg === 'transport' ? (isMfg ? 'Transport' : 'Freight / Delivery') : (isMfg ? 'Raw Material' : 'Direct Supply'));
        const descLbl = r.is_settlement_row ? (r.material || 'Supplier Settlement') : (rowLeg === 'transport' ? (r.material || 'Delivery') : `${r.material || 'Supply'} (${fmtNum(r.qty, 2)} ${r.unit || 't'})`);
        const mth = r.is_settlement_row ? String(r.pay_method || r.method || '').trim() : '';
        const isCfg = r.is_settlement_row && /^(?:VAT)?Config$/i.test(mth);
        const rawDr = Number(r.paid_usd || 0);
        const rawCash = r.is_settlement_row ? (r.cash_usd !== undefined ? Number(r.cash_usd || 0) : rawDr) : rawDr;
        const rawDisc = r.is_settlement_row ? (r.cash_usd !== undefined ? Number(r.discount_usd || 0) : 0) : 0;
        const rowObj = {
          date: rowDate(r, ctx.basis),
          ref: r.voucher || r.name || 'RM',
          co: String(r.co || r.company || '').trim(),
          leg: rowLeg,
          type: leg === 'ALL' ? `${srcBase} [${rowLeg === 'material' ? 'Material' : (rowLeg === 'transport' ? 'Transport' : 'Expenses')}]` : srcBase,
          pay_method: mth,
          desc: descLbl,
          cr: Number(r.total_usd || 0),
          dr: lAp16.books ? rawDr : 0,
          cash_usd: lAp16.books ? (isCfg ? 0 : rawCash) : 0,
          discount_usd: lAp16.books ? (isCfg ? 0 : rawDisc) : 0,
          carried_usd: lAp16.books ? (isCfg ? rawDr : 0) : 0,
          srcKey: r.srcKey || (r.is_settlement_row ? 'settlements' : ''),
          srcId: r.srcId != null ? String(r.srcId) : (r.is_settlement_row ? String(r.id || '') : ''),
          srcLeg: rowLeg,
          srcDomainTbl: r.srcDomainTbl || '',
          srcDomainId: r.srcDomainId != null ? String(r.srcDomainId) : '',
          srcMultiUplift: Boolean(r.srcMultiUplift),
          srcFromLanded: Boolean(r.srcFromLanded)
        };
        allLegsTx.push(rowObj);
        if (leg === 'ALL' || rowLeg === leg) tx.push(rowObj);
      });
      supExpRows.forEach(r => {
        const expObj = {
          date: rowDate(r, ctx.basis),
          ref: r.voucher_no || r.invoice_no || 'EXP',
          co: String(r.co || r.company || '').trim(),
          leg: 'expenses',
          type: leg === 'ALL' ? `${r.category || 'Credit Expense'} [Expenses]` : (r.category || 'Credit Expense'),
          pay_method: '',
          desc: r.description || r.category || 'Vendor Invoice',
          cr: Number(r.ap_credit_usd || 0),
          dr: 0,
          cash_usd: 0,
          discount_usd: 0,
          carried_usd: 0,
          srcKey: 'expenses',
          srcId: String(r.id || ''),
          srcLeg: 'expenses'
        };
        allLegsTx.push(expObj);
        if (leg === 'ALL' || leg === 'expenses') tx.push(expObj);
      });
      tx.sort((a, b) => a.date.localeCompare(b.date));
      tx.forEach((t, idx) => { t._stmtIdx = idx; });
      allLegsTx.sort((a, b) => a.date.localeCompare(b.date));
    }

    const fromD = String(p.from || '2024-01-01').slice(0, 10);
    const toD = String(p.to || _rdlHorizonEnd(ctx)).slice(0, 10);
    let openCr = 0, openDr = 0;
    const periodRows = [];
    tx.forEach(t => {
      if (t.date < fromD) { openCr += t.cr; openDr += t.dr; }
      else if (t.date <= toD) periodRows.push(t);
    });
    const round2Local = v => Math.round((Number(v || 0) + Number.EPSILON) * 100) / 100;
    const openBal = lAp16.books ? round2Local(openCr - openDr) : 0;
    const totCr = periodRows.reduce((s, t) => s + t.cr, 0);
    const totDr = lAp16.books ? periodRows.reduce((s, t) => s + t.dr, 0) : 0;
    const totSettled16 = lAp16.books ? round2Local(totDr) : 0;
    let totCashPaid = lAp16.books ? round2Local(periodRows.reduce((s, t) => s + Number(t.cash_usd || 0), 0)) : 0;
    const totDiscount = lAp16.books ? round2Local(periodRows.reduce((s, t) => s + Number(t.discount_usd || 0), 0)) : 0;
    const totCarried = lAp16.books ? round2Local(periodRows.reduce((s, t) => s + Number(t.carried_usd || 0), 0)) : 0;
    if (lAp16.books && Math.abs((totCashPaid + totCarried + totDiscount) - totSettled16) <= 0.02) {
      totCashPaid = round2Local(totSettled16 - totCarried - totDiscount);
    }
    const hasPeriodDiscounts = Boolean(lAp16.books && Math.abs(totDiscount) >= 0.005);
    const closingBal = lAp16.books ? round2Local(openBal + totCr - totDr) : 0;
    // Site Pays Us: a closing balance in our favour is money the party owes us up to what it was charged for the
    // loads we took (vouchers marked site_pays, through the end date); anything beyond that is an advance, as before.
    // Worked out leg by leg (a statement of all legs must not net one leg's overpayment against what the party
    // owes us on another): on each leg the party owes us up to what that leg charged it, the rest is overpaid.
    const owesByLeg = new Map();
    tx.forEach(t => {
      if (t.date > toD) return;
      const lk = String(t.leg || '');
      let a = owesByLeg.get(lk);
      if (!a) { a = { bal: 0, paid: 0 }; owesByLeg.set(lk, a); }
      a.bal += Number(t.cr || 0) - Number(t.dr || 0);
      if (t.site_pays) a.paid -= Number(t.cr || 0);
    });
    let owesLegSum = 0, overLegSum = 0;
    owesByLeg.forEach(a => {
      const legOwes = Math.min(Math.max(0, -a.bal), Math.max(0, a.paid));
      owesLegSum += legOwes;
      overLegSum += Math.max(0, -a.bal - legOwes);
    });
    const owesUs = lAp16.books ? round2Local(Math.min(Math.max(0, -closingBal), owesLegSum)) : 0;
    const owedToUsOnly = Boolean(owesUs > 0.005 && (-closingBal - owesUs) <= 0.005 && overLegSum <= 0.005);
    const allTimeLegBal = lAp16.books ? round2Local(tx.reduce((s, t) => s + Number(t.cr || 0) - Number(t.dr || 0), 0)) : 0;

    // Per-entity payable balances on this leg (prevents consolidated scope from attributing multi-entity sum to one BU)
    const fallbackCoName = (ctx.co && ctx.co !== 'ALL') ? String(ctx.co) : '';
    const allowedSet = (Array.isArray(ctx.allowedCos) && ctx.allowedCos.length) ? new Set(ctx.allowedCos) : null;
    const coStats = new Map();
    if (lAp16.books) {
      tx.forEach(t => {
        const cNm = String(t.co || fallbackCoName || '').trim();
        if (!cNm || (allowedSet && !allowedSet.has(cNm))) return;
        let st = coStats.get(cNm);
        if (!st) { st = { closing: 0, allTime: 0 }; coStats.set(cNm, st); }
        const net = Number(t.cr || 0) - Number(t.dr || 0);
        st.allTime += net;
        if (t.date <= toD) st.closing += net;
      });
    }
    const byCoOpen = {};
    const coOpenPairs = [];
    const byCoOwedToUs = {};
    const coOwedPairs = [];
    coStats.forEach((st, cNm) => {
      const cClose = round2Local(st.closing);
      const cAll = round2Local(st.allTime);
      if (cClose > 0.005 && cAll > 0.005) {
        const safeUsd = round2Local(Math.min(cClose, cAll));
        byCoOpen[cNm] = safeUsd;
        coOpenPairs.push([cNm, safeUsd]);
      } else if (owedToUsOnly && cClose < -0.005 && cAll < -0.005) {
        const safeOwed = round2Local(Math.min(-cClose, -cAll));
        byCoOwedToUs[cNm] = safeOwed;
        coOwedPairs.push([cNm, safeOwed]);
      }
    });
    coOpenPairs.sort((a, b) => b[1] - a[1]);
    coOwedPairs.sort((a, b) => b[1] - a[1]);

    const payableLegCode = _stmt16ToSettlementPayableLeg(leg);
    const settleMultiCo = coOpenPairs.length > 1;
    const settleTargetCo = coOpenPairs.length ? coOpenPairs[0][0] : fallbackCoName;
    const rawSafeBal = round2Local(Math.min(closingBal, allTimeLegBal));
    const settlePrefillUsd = coOpenPairs.length ? round2Local(coOpenPairs[0][1]) : (rawSafeBal > 0.005 ? rawSafeBal : 0);
    const collectMultiCo = coOwedPairs.length > 1;
    const collectTargetCo = coOwedPairs.length ? coOwedPairs[0][0] : fallbackCoName;
    const rawSafeOwed = round2Local(Math.min(-closingBal, -allTimeLegBal));
    const collectPrefillUsd = coOwedPairs.length ? round2Local(coOwedPairs[0][1]) : (rawSafeOwed > 0.005 ? rawSafeOwed : 0);
    const cappedByPostPeriod = Boolean(leg !== 'ALL' && lAp16.books && closingBal > 0.005 && allTimeLegBal > 0.005 && (allTimeLegBal + 0.005 < closingBal));
    const settledAfterPeriod = Boolean(leg !== 'ALL' && lAp16.books && closingBal > 0.005 && allTimeLegBal <= 0.005);
    const canSettleLeg = Boolean(leg !== 'ALL' && payableLegCode && lAp16.books && closingBal > 0.005 && allTimeLegBal > 0.005 && settlePrefillUsd > 0.005);
    const collectedAfterPeriod = Boolean(leg !== 'ALL' && lAp16.books && owedToUsOnly && closingBal < -0.005 && allTimeLegBal >= -0.005);
    const canCollectLeg = Boolean(leg !== 'ALL' && payableLegCode && lAp16.books && owedToUsOnly && closingBal < -0.005 && allTimeLegBal < -0.005 && collectPrefillUsd > 0.005);

    return {
      lAp16,
      isMfg,
      dt,
      co: ctx.co,
      from: fromD,
      to: toD,
      supName,
      leg,
      legLbl,
      payableLegCode,
      tx,
      allLegsTx,
      periodRows,
      openCr,
      openDr,
      openBal,
      totCr,
      totDr,
      totCashPaid,
      totDiscount,
      totCarried,
      hasPeriodDiscounts,
      closingBal,
      owesUs,
      owedToUsOnly,
      allTimeLegBal,
      byCoOpen,
      byCoOwedToUs,
      settleTargetCo,
      settleMultiCo,
      settlePrefillUsd,
      collectTargetCo,
      collectMultiCo,
      collectPrefillUsd,
      cappedByPostPeriod,
      settledAfterPeriod,
      canSettleLeg,
      collectedAfterPeriod,
      canCollectLeg,
      unpricedZeroCount
    };
  }

  // Project negative Site Pays Us credits onto the Debit column and negative settlements
  // (money received from a site) onto the Credit column so row Debit/Credit cells never carry "-$".
  function _stmt16DisplayDrCr(t) {
    const cr = Number((t && t.cr) || 0);
    const dr = Number((t && t.dr) || 0);
    let dispDr = dr > 0 ? dr : 0;
    let dispCr = cr > 0 ? cr : 0;
    if (cr < -0.005) dispDr += Math.abs(cr);
    if (dr < -0.005) dispCr += Math.abs(dr);
    const dispType = (t && t.type === 'Settlement' && dr < -0.005) ? 'Payment Received' : ((t && t.type) || '');
    return { dispDr, dispCr, dispType };
  }

  function _fmtStmt16MovementAmt(t, canBooks, lang = 'en') {
    if (t && t.site_pays && Number(t.cr || 0) < -0.005) {
      const spTag = lang === 'ar' ? 'الموقع يدفع لنا' : (lang === 'fr' ? 'Le site nous paie' : 'Site Pays Us');
      return `${fmtUsd(Math.abs(t.cr), 2)} (${spTag})`;
    }
    if (Math.abs(Number((t && t.cr) || 0)) >= 0.005) {
      return Number(t.cr) > 0 ? `+${fmtUsd(t.cr, 2)}` : fmtUsd(t.cr, 2);
    }
    if (canBooks && Math.abs(Number((t && t.dr) || 0)) >= 0.005) {
      if (Number(t.dr) > 0) return `-${fmtUsd(t.dr, 2)}`;
      const prTag = lang === 'ar' ? 'دفعة مستلمة' : (lang === 'fr' ? 'Paiement reçu' : 'Payment Received');
      return `${fmtUsd(Math.abs(t.dr), 2)} (${prTag})`;
    }
    return '';
  }

  function buildStmt16ConfirmationBlock(m, lang) {
    const coInfo = CO_LEGAL[m.co] || CO_LEGAL.WTC;
    const canBooks = Boolean(m.lAp16 && m.lAp16.books);
    const latest = m.periodRows.slice(-5);
    const round2C = v => Math.round((Number(v || 0) + Number.EPSILON) * 100) / 100;
    let dispTotDr = 0, dispTotCr = 0;
    (m.periodRows || []).forEach(t => {
      const p = _stmt16DisplayDrCr(t);
      dispTotDr += p.dispDr;
      dispTotCr += p.dispCr;
    });
    dispTotDr = round2C(dispTotDr);
    dispTotCr = round2C(dispTotCr);
    const isDueToUs = Boolean(canBooks && m.owedToUsOnly);
    // In our favour because the party pays us for loads we took: the balance is due to us, not an advance we paid.
    const balWordEn = m.owedToUsOnly ? 'Balance Due to Us' : (m.closingBal < -0.005 ? 'Advance / Credit in Favor' : 'Net Balance Due');
    const balWordAr = m.owedToUsOnly ? 'الرصيد المستحق لنا' : (m.closingBal < -0.005 ? 'رصيد مدفوع مقدماً' : 'صافي الرصيد المستحق');
    const balWordFr = m.owedToUsOnly ? 'Solde dû en notre faveur' : (m.closingBal < -0.005 ? 'Avance en votre faveur' : 'Solde net à payer');
    const balAmtTxt = m.owedToUsOnly ? fmtUsd(-m.closingBal, 2) : fmtUsdSigned(m.closingBal, 2);

    const showDiscBreakdown = Boolean(canBooks && m.hasPeriodDiscounts && !isDueToUs);
    const hasCarried = Boolean(showDiscBreakdown && Math.abs(Number(m.totCarried || 0)) >= 0.005);
    const fmtOpenBalForConfirm = dueLabel => !isDueToUs
      ? fmtUsdSigned(m.openBal, 2)
      : (m.openBal <= -0.005
          ? `${fmtUsd(Math.abs(m.openBal), 2)} (${dueLabel})`
          : (m.openBal > 0.005 ? `-${fmtUsd(m.openBal, 2)}` : fmtUsd(0, 2)));

    if (lang === 'ar') {
      const openTxtAr = fmtOpenBalForConfirm('مستحق لنا');
      const lines = [
        `${coInfo.ar || coInfo.short} - مصادقة كشف حساب مورد`,
        `السادة: ${m.supName}`,
        `النطاق: ${m.legLbl.ar}`,
        `الفترة: ${m.from} إلى ${m.to}`,
        `الحركات خلال الفترة: ${fmtNum(m.periodRows.length, 0)} سند`,
        canBooks ? `الرصيد الافتتاحي المدور: ${openTxtAr}` : '',
        isDueToUs ? `إجمالي مستحقات الموقع لصالحنا في الفترة: ${fmtUsd(dispTotDr, 2)}` : `إجمالي الاستحقاق / التوريدات في الفترة: ${fmtUsd(dispTotCr, 2)}`,
        canBooks ? (isDueToUs ? `إجمالي الدفعات المستلمة من الموقع: ${fmtUsd(dispTotCr, 2)}` : `إجمالي الدفعات والتسويات: ${fmtUsd(dispTotDr, 2)}`) : '',
        showDiscBreakdown ? `  المدفوع نقداً أو مصرفياً: ${_fmtStmtUnsignedOrNeg(m.totCashPaid)}` : '',
        hasCarried ? `  رصيد منقول: ${_fmtStmtUnsignedOrNeg(m.totCarried)}` : '',
        showDiscBreakdown ? `  الحسومات المكتسبة: ${_fmtStmtUnsignedOrNeg(m.totDiscount)}` : '',
        canBooks ? `${balWordAr}: ${balAmtTxt}` : ''
      ].filter(Boolean);
      if (latest.length) {
        lines.push('', 'آخر الحركات:');
        latest.forEach(t => {
          const amtTxt = _fmtStmt16MovementAmt(t, canBooks, 'ar');
          lines.push(`- ${t.date} | ${t.ref} | ${_cleanOutwardCopy(t.desc)}${amtTxt ? ' | ' + amtTxt : ''}`);
        });
      }
      lines.push('', 'يرجى مراجعة الأرقام وتأكيد المطابقة، مع الشكر.');
      return _cleanOutwardCopy(lines.join('\n'));
    }

    if (lang === 'fr') {
      const openTxtFr = fmtOpenBalForConfirm('dû en notre faveur');
      const lines = [
        `${coInfo.legal || coInfo.short} - Confirmation de solde fournisseur`,
        `Fournisseur / Partenaire : ${m.supName}`,
        `Volet : ${m.legLbl.fr}`,
        `Période : ${m.from} au ${m.to}`,
        `Écritures sur la période : ${fmtNum(m.periodRows.length, 0)}`,
        canBooks ? `Solde d'ouverture : ${openTxtFr}` : '',
        isDueToUs ? `Total dû par le site sur la période : ${fmtUsd(dispTotDr, 2)}` : `Total facturé / crédité : ${fmtUsd(dispTotCr, 2)}`,
        canBooks ? (isDueToUs ? `Paiements reçus du site : ${fmtUsd(dispTotCr, 2)}` : `Total réglé : ${fmtUsd(dispTotDr, 2)}`) : '',
        showDiscBreakdown ? `  Payé (trésorerie) : ${_fmtStmtUnsignedOrNeg(m.totCashPaid)}` : '',
        hasCarried ? `  Solde reporté : ${_fmtStmtUnsignedOrNeg(m.totCarried)}` : '',
        showDiscBreakdown ? `  Remises obtenues : ${_fmtStmtUnsignedOrNeg(m.totDiscount)}` : '',
        canBooks ? `${balWordFr} : ${balAmtTxt}` : ''
      ].filter(Boolean);
      if (latest.length) {
        lines.push('', 'Derniers mouvements :');
        latest.forEach(t => {
          const amtTxt = _fmtStmt16MovementAmt(t, canBooks, 'fr');
          lines.push(`- ${t.date} | ${t.ref} | ${_cleanOutwardCopy(t.desc)}${amtTxt ? ' | ' + amtTxt : ''}`);
        });
      }
      lines.push('', 'Merci de bien vouloir vérifier et nous confirmer votre accord sur ce relevé.');
      return _cleanOutwardCopy(lines.join('\n'));
    }

    const openTxtEn = fmtOpenBalForConfirm('Due to Us');
    const lines = [
      `${coInfo.legal || coInfo.short} - Supplier Balance Confirmation`,
      `Counterparty: ${m.supName}`,
      `Leg Scope: ${m.legLbl.en}`,
      `Statement Period: ${m.from} to ${m.to}`,
      `Period Vouchers: ${fmtNum(m.periodRows.length, 0)}`,
      canBooks ? `Opening Balance: ${openTxtEn}` : '',
      isDueToUs ? `Period Charges Due From Site: ${fmtUsd(dispTotDr, 2)}` : `Period Accrued / Invoiced: ${fmtUsd(dispTotCr, 2)}`,
      canBooks ? (isDueToUs ? `Period Payments Received: ${fmtUsd(dispTotCr, 2)}` : `Period Settlements Applied: ${fmtUsd(dispTotDr, 2)}`) : '',
      showDiscBreakdown ? `  Cash Paid: ${_fmtStmtUnsignedOrNeg(m.totCashPaid)}` : '',
      hasCarried ? `  Carried Balance: ${_fmtStmtUnsignedOrNeg(m.totCarried)}` : '',
      showDiscBreakdown ? `  Settlement Discounts: ${_fmtStmtUnsignedOrNeg(m.totDiscount)}` : '',
      canBooks ? `${balWordEn}: ${balAmtTxt}` : ''
    ].filter(Boolean);
    if (latest.length) {
      lines.push('', 'Latest Movements:');
      latest.forEach(t => {
        const amtTxt = _fmtStmt16MovementAmt(t, canBooks, 'en');
        lines.push(`- ${t.date} | ${t.ref} | ${_cleanOutwardCopy(t.desc)}${amtTxt ? ' | ' + amtTxt : ''}`);
      });
    }
    lines.push('', 'Please review and confirm agreement at your convenience.');
    return _cleanOutwardCopy(lines.join('\n'));
  }

  function buildStmt16ConfirmationText(m, langMode = 'en_ar') {
    if (!m) return '';
    const mode = STMT16_SHARE_LANGS.includes(langMode) ? langMode : 'en_ar';
    if (mode === 'en' || mode === 'ar' || mode === 'fr') {
      return buildStmt16ConfirmationBlock(m, mode);
    }
    return _cleanOutwardCopy(`${buildStmt16ConfirmationBlock(m, 'en')}\n\n---\n\n${buildStmt16ConfirmationBlock(m, 'ar')}`);
  }

  function _csvSafeStmt16Cell(v) {
    let s = _cleanOutwardCopy(String(v == null ? '' : v));
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    if (/[",\r\n]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
    return s;
  }

  function buildStmt16DiscrepancyBlock(m, cmp, lang) {
    if (!m || !cmp) return '';
    const coInfo = CO_LEGAL[m.co] || CO_LEGAL.WTC;
    const canBooks = Boolean(m.lAp16 && m.lAp16.books);
    const discRows = getStmt16DiscrepancyRows(cmp, canBooks);
    const missingCnt = discRows.filter(r => r.status === 'missing_in_isabi').length;
    const deltaCnt = discRows.filter(r => r.status === 'amount_delta').length;
    const dupCnt = discRows.filter(r => r.status === 'duplicate_vendor').length;
    const round2Local = v => Math.round((Number(v || 0) + Number.EPSILON) * 100) / 100;
    const discDeltaSum = round2Local(discRows.reduce((s, r) => s + Number(r.deltaUsd || 0), 0));

    const fmtRowLine = (r, l) => {
      const dtStr = r.date || '-';
      const refStr = r.vendorRef && r.vendorRef !== '-' ? r.vendorRef : (r.isabiRef || '-');
      const descStr = _cleanOutwardCopy(r.vendorDesc || r.isabiDesc || '-');
      const vAmt = fmtUsdSigned(r.vendorAmt || 0, 2);
      const iAmt = fmtUsdSigned(r.isabiAmt || 0, 2);
      const dAmt = fmtUsdSigned(r.deltaUsd || 0, 2);
      if (r.status === 'missing_in_isabi') {
        if (l === 'ar') return `- ${dtStr} | ${refStr} | ${descStr} | في كشفكم: ${vAmt} | غير مسجل لدينا (يرجى تزويدنا بالسند الموقع)`;
        if (l === 'fr') return `- ${dtStr} | ${refStr} | ${descStr} | Sur votre relevé : ${vAmt} | Absent de nos livres (merci de transmettre le bon signé)`;
        return `- ${dtStr} | ${refStr} | ${descStr} | On Vendor SOA: ${vAmt} | Missing in our records (please share signed slip)`;
      }
      if (r.status === 'duplicate_vendor') {
        if (l === 'ar') return `- ${dtStr} | ${refStr} | ${descStr} | في كشفكم: ${vAmt} | مكرر في كشف الحساب المرسل`;
        if (l === 'fr') return `- ${dtStr} | ${refStr} | ${descStr} | Votre relevé : ${vAmt} | Facturé en double sur votre relevé`;
        return `- ${dtStr} | ${refStr} | ${descStr} | Vendor SOA: ${vAmt} | Listed more than once on vendor statement`;
      }
      if (l === 'ar') return `- ${dtStr} | ${refStr} | ${descStr} | في كشفكم: ${vAmt} | المسجل لدينا: ${iAmt} | الفرق: ${dAmt}`;
      if (l === 'fr') return `- ${dtStr} | ${refStr} | ${descStr} | Votre relevé : ${vAmt} | Enregistré : ${iAmt} | Écart : ${dAmt}`;
      return `- ${dtStr} | ${refStr} | ${descStr} | Vendor SOA: ${vAmt} | Recorded: ${iAmt} | Difference: ${dAmt}`;
    };

    if (lang === 'ar') {
      const lines = [
        `${coInfo.ar || coInfo.short} - مذكرة فروقات كشف حساب مورد`,
        `السادة: ${m.supName}`,
        `النطاق: ${m.legLbl.ar}`,
        `الفترة: ${m.from} إلى ${m.to}`,
        `عدد البنود غير المطابقة: ${fmtNum(discRows.length, 0)} (غير مسجل لدينا: ${fmtNum(missingCnt, 0)} | فروقات مبالغ: ${fmtNum(deltaCnt, 0)} | مكرر: ${fmtNum(dupCnt, 0)})`,
        `صافي فرق الفروقات: ${fmtUsdSigned(discDeltaSum, 2)}`,
        (canBooks && cmp.closingDeltaUsd != null) ? `فرق الرصيد الختامي المصرح به مقابل المسجل: ${fmtUsdSigned(cmp.closingDeltaUsd, 2)}` : ''
      ].filter(Boolean);
      if (discRows.length) {
        lines.push('', 'تفاصيل الفروقات للمراجعة:');
        discRows.forEach(r => lines.push(fmtRowLine(r, 'ar')));
      }
      lines.push('', 'يرجى تزويدنا بالسندات الناقصة أو مراجعة الفروقات أعلاه قبل استكمال المطابقة، مع الشكر.');
      return _cleanOutwardCopy(lines.join('\n'));
    }

    if (lang === 'fr') {
      const lines = [
        `${coInfo.legal || coInfo.short} - Note d'écarts sur relevé fournisseur`,
        `Fournisseur / Partenaire : ${m.supName}`,
        `Volet : ${m.legLbl.fr}`,
        `Période : ${m.from} au ${m.to}`,
        `Lignes en écart : ${fmtNum(discRows.length, 0)} (Absentes : ${fmtNum(missingCnt, 0)} | Écarts de montant : ${fmtNum(deltaCnt, 0)} | Doublons : ${fmtNum(dupCnt, 0)})`,
        `Écart net des exceptions : ${fmtUsdSigned(discDeltaSum, 2)}`,
        (canBooks && cmp.closingDeltaUsd != null) ? `Écart entre solde final déclaré et enregistré : ${fmtUsdSigned(cmp.closingDeltaUsd, 2)}` : ''
      ].filter(Boolean);
      if (discRows.length) {
        lines.push('', 'Exceptions à vérifier :');
        discRows.forEach(r => lines.push(fmtRowLine(r, 'fr')));
      }
      lines.push('', 'Merci de nous transmettre les bons manquants ou de vérifier ces lignes afin de finaliser le rapprochement.');
      return _cleanOutwardCopy(lines.join('\n'));
    }

    const lines = [
      `${coInfo.legal || coInfo.short} - Supplier Statement Discrepancy Note`,
      `Counterparty: ${m.supName}`,
      `Leg Scope: ${m.legLbl.en}`,
      `Statement Period: ${m.from} to ${m.to}`,
      `Unmatched Exceptions: ${fmtNum(discRows.length, 0)} (Missing in ISABI: ${fmtNum(missingCnt, 0)} | Amount Delta: ${fmtNum(deltaCnt, 0)} | Duplicate on SOA: ${fmtNum(dupCnt, 0)})`,
      `Net Exception Delta: ${fmtUsdSigned(discDeltaSum, 2)}`,
      (canBooks && cmp.closingDeltaUsd != null) ? `Stated vs Recorded Closing Variance: ${fmtUsdSigned(cmp.closingDeltaUsd, 2)}` : ''
    ].filter(Boolean);
    if (discRows.length) {
      lines.push('', 'Exceptions Requiring Review:');
      discRows.forEach(r => lines.push(fmtRowLine(r, 'en')));
    }
    lines.push('', 'Please share the missing signed slips or confirm the variance lines above so we can close reconciliation.');
    return _cleanOutwardCopy(lines.join('\n'));
  }

  function buildStmt16DiscrepancyText(m, cmp, langMode = 'en_ar') {
    if (!m || !cmp) return '';
    const mode = STMT16_SHARE_LANGS.includes(langMode) ? langMode : 'en_ar';
    if (mode === 'en' || mode === 'ar' || mode === 'fr') {
      return buildStmt16DiscrepancyBlock(m, cmp, mode);
    }
    return _cleanOutwardCopy(`${buildStmt16DiscrepancyBlock(m, cmp, 'en')}\n\n---\n\n${buildStmt16DiscrepancyBlock(m, cmp, 'ar')}`);
  }

  function buildStmt16DiscrepancyCsv(m, cmp) {
    const canBooks = Boolean(m && m.lAp16 && m.lAp16.books);
    const discRows = getStmt16DiscrepancyRows(cmp, canBooks);
    const header = ['Status', 'Date', 'Vendor Ref', 'ISABI Ref', 'Details', 'Vendor (USD)', 'Recorded (USD)', 'Delta (USD)'];
    const lines = [header.map(_csvSafeStmt16Cell).join(',')];
    discRows.forEach(r => {
      const stTxt = _stmt16CmpStatusLabel(r.status).text;
      const dtl = r.note ? `${r.vendorDesc || r.isabiDesc || '-'} (${r.note})` : (r.vendorDesc || r.isabiDesc || '-');
      const vAmt = Number(r.vendorAmt || 0).toFixed(2);
      const iAmt = r.isabiAmt ? Number(r.isabiAmt).toFixed(2) : '0.00';
      const dAmt = Number(r.deltaUsd || 0).toFixed(2);
      lines.push([stTxt, r.date || '-', r.vendorRef || '-', r.isabiRef || '-', dtl, vAmt, iAmt, dAmt].map(_csvSafeStmt16Cell).join(','));
    });
    return lines.join('\r\n');
  }

  function _clearStmt16DiscrepancyPrintMode() {
    if (_stmt16DiscPrintTimer) {
      clearTimeout(_stmt16DiscPrintTimer);
      _stmt16DiscPrintTimer = null;
    }
    if (typeof document === 'undefined') return;
    if (document.body) document.body.classList.remove('is-printing-stmt16-discrepancy');
    const sheet = document.getElementById('stmt16DiscrepancyPrintSheet');
    if (sheet) sheet.hidden = true;
  }

  function closeStmt16ShareModal() {
    const modal = document.getElementById('stmt16ShareModal');
    if (modal) {
      modal.hidden = true;
      modal.innerHTML = '';
    }
    if (_stmt16ShareState && _stmt16ShareState.keyHandler) {
      document.removeEventListener('keydown', _stmt16ShareState.keyHandler, true);
    }
    const rf = _stmt16ShareState && _stmt16ShareState.returnFocus;
    _stmt16ShareState = null;
    if (rf && typeof rf.focus === 'function' && document.contains(rf)) {
      try { rf.focus({ preventScroll: true }); } catch (_) {}
    }
  }

  function renderStmt16ShareModalBody() {
    const modal = document.getElementById('stmt16ShareModal');
    if (!modal || !_stmt16ShareState) return;
    const stateRef = _stmt16ShareState;
    const m = stateRef.model;
    const ctx = stateRef.ctx;
    const cmp = stateRef.cmp || null;
    const canBooks = Boolean(m.lAp16 && m.lAp16.books);
    const discRows = getStmt16DiscrepancyRows(cmp, canBooks);
    const hasDisc = discRows.length > 0;
    const mode = (stateRef.mode === 'discrepancy' && hasDisc) ? 'discrepancy' : 'confirmation';
    stateRef.mode = mode;
    const lang = stateRef.lang || 'en_ar';
    const defaultText = mode === 'discrepancy'
      ? buildStmt16DiscrepancyText(m, cmp, lang)
      : buildStmt16ConfirmationText(m, lang);
    const text = stateRef.customText != null ? stateRef.customText : defaultText;
    const phoneDigits = (typeof window !== 'undefined' && typeof window.__mfgResolveSupplierPhoneDigits === 'function')
      ? window.__mfgResolveSupplierPhoneDigits(m.supName, ctx)
      : '';
    const canSavePhone = Boolean(
      typeof window !== 'undefined'
      && typeof window.__mfgCanSaveCounterpartyPhone === 'function'
      && window.__mfgCanSaveCounterpartyPhone('supplier', m.supName, ctx)
    );
    const draftDigits = (stateRef.editingPhone || !phoneDigits) ? _normalizeSharePhoneDigits(stateRef.phoneDraft || '') : '';
    const effDigits = draftDigits || phoneDigits;
    const waPrefix = effDigits ? `https://wa.me/${effDigits}?text=` : 'https://wa.me/?text=';
    const waHref = `${waPrefix}${encodeURIComponent(_cleanOutwardCopy(text))}`;
    const noteSuffixHtml = ` <span data-no-i18n="1">·</span> <span>Scoped strictly to</span> <span>${esc(m.legLbl.en)}</span>`;
    const balCls = !canBooks ? '' : (m.closingBal > 0.005 ? 'is-brass' : (m.closingBal < -0.005 ? 'is-good' : ''));
    const round2Local = v => Math.round((Number(v || 0) + Number.EPSILON) * 100) / 100;
    const discMissing = discRows.filter(r => r.status === 'missing_in_isabi').length;
    const discDeltaDup = discRows.filter(r => r.status === 'amount_delta' || r.status === 'duplicate_vendor').length;
    const discNetDelta = round2Local(discRows.reduce((s, r) => s + Number(r.deltaUsd || 0), 0));
    const langBtn = (k, lbl) => `<button type="button" class="hld-share-lang-btn ${lang === k ? 'active' : ''}" data-stmt16-share-lang="${k}" aria-pressed="${lang === k ? 'true' : 'false'}" data-no-i18n="1">${lbl}</button>`;
    const modeBtn = (k, lbl, cnt) => `<button type="button" class="hld-share-lang-btn ${mode === k ? 'active' : ''}" data-stmt16-share-mode="${k}" aria-pressed="${mode === k ? 'true' : 'false'}"><span>${lbl}</span>${cnt != null ? ` <span data-no-i18n="1">(${cnt})</span>` : ''}</button>`;

    const isShareDueToUs = Boolean(canBooks && m.owedToUsOnly);
    let shareTotDr = 0, shareTotCr = 0;
    (m.periodRows || []).forEach(t => {
      const p = _stmt16DisplayDrCr(t);
      shareTotDr += p.dispDr;
      shareTotCr += p.dispCr;
    });
    shareTotDr = round2Local(shareTotDr);
    shareTotCr = round2Local(shareTotCr);
    const shareOpenTxt = isShareDueToUs
      ? (m.openBal > 0.005 ? `-${fmtUsd(m.openBal, 2)}` : fmtUsd(Math.abs(m.openBal || 0), 2))
      : fmtUsdSigned(m.openBal, 2);
    const kpiHtml = mode === 'discrepancy'
      ? `
          <div class="hld-share-kpi"><span>Leg Scope</span><b>${esc(m.legLbl.en)}</b></div>
          <div class="hld-share-kpi is-brass"><span>Unmatched Exceptions</span><b class="mono" data-no-i18n="1">${discRows.length}</b></div>
          <div class="hld-share-kpi"><span>Missing in ISABI</span><b class="mono" data-no-i18n="1">${discMissing}</b></div>
          <div class="hld-share-kpi"><span>Amount / Duplicate Issues</span><b class="mono" data-no-i18n="1">${discDeltaDup}</b></div>
          <div class="hld-share-kpi is-brass"><span>Net Exception Delta</span><b class="mono" data-no-i18n="1">${esc(fmtUsdSigned(discNetDelta, 2))}</b></div>
        `
      : `
          <div class="hld-share-kpi"><span>Leg Scope</span><b>${esc(m.legLbl.en)}</b></div>
          ${canBooks ? `<div class="hld-share-kpi"><span>Opening Balance</span><b class="mono" data-no-i18n="1">${esc(shareOpenTxt)}</b></div>` : ''}
          <div class="hld-share-kpi"><span>${isShareDueToUs ? 'Charges Due From Site' : 'Period Accrued'}</span><b class="mono" data-no-i18n="1">${esc(fmtUsd(isShareDueToUs ? shareTotDr : shareTotCr, 2))}</b></div>
          ${canBooks ? `<div class="hld-share-kpi"><span>${isShareDueToUs ? 'Payments Received' : 'Settlements Paid'}</span><b class="mono" data-no-i18n="1">${esc(fmtUsd(isShareDueToUs ? shareTotCr : shareTotDr, 2))}</b></div>` : ''}
          ${(canBooks && !isShareDueToUs && m.hasPeriodDiscounts) ? `<div class="hld-share-kpi"><span>Cash Paid</span><b class="mono" data-no-i18n="1">${esc(_fmtStmtUnsignedOrNeg(m.totCashPaid))}</b></div>` : ''}
          ${(canBooks && !isShareDueToUs && m.hasPeriodDiscounts && Math.abs(Number(m.totCarried || 0)) >= 0.005) ? `<div class="hld-share-kpi"><span>Carried Balance</span><b class="mono" data-no-i18n="1">${esc(_fmtStmtUnsignedOrNeg(m.totCarried))}</b></div>` : ''}
          ${(canBooks && !isShareDueToUs && m.hasPeriodDiscounts) ? `<div class="hld-share-kpi is-brass"><span>Discounts</span><b class="mono" data-no-i18n="1">${esc(_fmtStmtUnsignedOrNeg(m.totDiscount))}</b></div>` : ''}
          ${canBooks ? `<div class="hld-share-kpi ${balCls}"><span>${isShareDueToUs ? 'Balance Due to Us' : 'Closing Balance'}</span><b class="mono" data-no-i18n="1">${esc(isShareDueToUs ? fmtUsd(-m.closingBal, 2) : fmtUsdSigned(m.closingBal, 2))}</b></div>` : ''}
        `;

    modal.innerHTML = `
      <div class="modal-card hld-share-card" role="dialog" aria-modal="true" aria-labelledby="stmt16ShareTitle">
        <div class="modal-header">
          <div>
            <span class="modal-eyebrow"><span>${mode === 'discrepancy' ? 'Supplier Statement Discrepancy Note' : 'Supplier Balance Confirmation'}</span> <span data-no-i18n="1">·</span> <span>${esc(m.legLbl.en)}</span></span>
            <h2 id="stmt16ShareTitle" data-no-i18n="1">${esc(m.supName)}</h2>
          </div>
          <div class="modal-header-actions">
            <button type="button" class="modal-close-btn" id="stmt16ShareCloseBtn" aria-label="Close">✕</button>
          </div>
        </div>
        <div class="modal-body">
          ${hasDisc ? `
            <div class="hld-share-mode-bar">
              <span class="hld-share-lbl">Message Type</span>
              <div class="hld-share-seg" role="group" aria-label="Message Type">
                ${modeBtn('confirmation', 'Balance Confirmation', null)}
                ${modeBtn('discrepancy', 'Discrepancy Note', discRows.length)}
              </div>
            </div>
          ` : ''}
          <div class="hld-share-kpis">${kpiHtml}</div>
          <div class="hld-share-langbar">
            <span class="hld-share-lbl">Confirmation Language</span>
            <div class="hld-share-seg" role="group" aria-label="Confirmation Language">
              ${langBtn('en_ar', 'EN + عربي')}
              ${langBtn('en', 'EN')}
              ${langBtn('ar', 'عربي')}
              ${langBtn('fr', 'FR')}
            </div>
          </div>
          <textarea id="stmt16ShareText" class="hld-share-text" rows="13" dir="${lang === 'ar' ? 'rtl' : 'auto'}" data-no-i18n="1" spellcheck="false" aria-label="${mode === 'discrepancy' ? 'Supplier discrepancy note message' : 'Supplier confirmation message'}">${esc(text)}</textarea>
          ${_renderSharePhoneBarHtml({
            prefix: 'stmt16',
            phoneDigits,
            draftDigits,
            canSavePhone,
            state: stateRef,
            noteSuffixHtml
          })}
          <div id="stmt16SentMarkBarWrap">${_renderShareModalSentBarHtml({
            prefix: 'stmt16',
            partyType: 'supplier',
            partyName: m.supName,
            ctx,
            closingBal: m.closingBal,
            state: stateRef,
            opts: {
              isDiscrepancy: mode === 'discrepancy',
              readOnlyLegLabel: m.leg !== 'ALL' ? m.legLbl.en : '',
              hideClosingBalance: !canBooks
            }
          })}</div>
          <div class="hld-share-actions">
            ${mode === 'discrepancy' ? `<button type="button" class="btn btn-ghost-bar" id="stmt16ShareCsvBtn">${ic('download')} <span>Download CSV</span></button>` : ''}
            <button type="button" class="btn btn-ghost-bar" id="stmt16SharePrintBtn">${ic('printer')} <span>Print / Save PDF</span></button>
            <button type="button" class="btn btn-ghost-bar" id="stmt16ShareCopyBtn">${ic('copy')} <span>Copy Message</span></button>
            <a class="btn btn-primary" id="stmt16ShareWaLink" href="${esc(waHref)}" target="_blank" rel="noopener noreferrer">${ic('send_msg')} <span>Open WhatsApp</span></a>
          </div>
        </div>
      </div>
    `;

    const ta = document.getElementById('stmt16ShareText');
    const wa = document.getElementById('stmt16ShareWaLink');
    const sentWrap = document.getElementById('stmt16SentMarkBarWrap');
    const sentCtl = _wireShareModalSentBar({
      modal,
      wrap: sentWrap,
      prefix: 'stmt16',
      state: stateRef,
      isCurrentState: () => _stmt16ShareState === stateRef,
      renderSentBarHtml: () => {
        const mm = stateRef.model;
        const cBooks = Boolean(mm && mm.lAp16 && mm.lAp16.books);
        return _renderShareModalSentBarHtml({
          prefix: 'stmt16',
          partyType: 'supplier',
          partyName: mm.supName,
          ctx: stateRef.ctx,
          closingBal: mm.closingBal,
          state: stateRef,
          opts: {
            isDiscrepancy: stateRef.mode === 'discrepancy',
            readOnlyLegLabel: mm.leg !== 'ALL' ? mm.legLbl.en : '',
            hideClosingBalance: !cBooks
          }
        });
      },
      refreshModalState: () => {
        const ent = window.MFG_ENTERPRISE;
        const seedObj = window.MFG_SEED || (typeof SEED !== 'undefined' ? SEED : {});
        const stObj = (ent && ent.STATE) || window.STATE || {};
        const nextCtx = buildRdlContext(seedObj, stObj);
        const nextM = buildStmt16Model(nextCtx);
        stateRef.ctx = nextCtx;
        stateRef.model = nextM;
        stateRef.scopeSig = _stmt16ShareScopeSig(nextCtx, nextM);
      }
    });
    _wireSharePhoneBar({
      modal,
      prefix: 'stmt16',
      partyKind: 'supplier',
      partyName: m.supName,
      ctx,
      state: stateRef,
      phoneDigits,
      ta,
      wa,
      noteSuffixHtml,
      renderBody: renderStmt16ShareModalBody,
      isCurrentState: () => _stmt16ShareState === stateRef
    });
    if (wa) {
      wa.addEventListener('click', ev => {
        if (ev.defaultPrevented || !(_stmt16ShareState === stateRef)) return;
        if (stateRef.mode !== 'discrepancy') {
          stateRef.shareTriggered = true;
          setTimeout(() => { sentCtl.syncWrap(); }, 0);
        }
      });
    }
    const closeBtn = document.getElementById('stmt16ShareCloseBtn');
    if (closeBtn) closeBtn.addEventListener('click', closeStmt16ShareModal);
    modal.querySelectorAll('[data-stmt16-share-mode]').forEach(btn => btn.addEventListener('click', () => {
      const nextM = btn.getAttribute('data-stmt16-share-mode');
      if (!_stmt16ShareState || (nextM !== 'discrepancy' && nextM !== 'confirmation')) return;
      _stmt16ShareState.mode = nextM;
      _stmt16ShareState.customText = null;
      renderStmt16ShareModalBody();
    }));
    modal.querySelectorAll('[data-stmt16-share-lang]').forEach(btn => btn.addEventListener('click', () => {
      const nextL = btn.getAttribute('data-stmt16-share-lang');
      if (!STMT16_SHARE_LANGS.includes(nextL) || !_stmt16ShareState) return;
      _stmt16ShareState.lang = nextL;
      _stmt16ShareState.customText = null;
      try { localStorage.setItem(STMT16_SHARE_LANG_KEY, nextL); } catch (_) {}
      renderStmt16ShareModalBody();
    }));
    const csvBtn = document.getElementById('stmt16ShareCsvBtn');
    if (csvBtn && mode === 'discrepancy') {
      csvBtn.addEventListener('click', () => {
        const csvOut = buildStmt16DiscrepancyCsv(m, cmp);
        const blob = new Blob(['\ufeff' + csvOut], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        const safeSup = String(m.supName || 'Supplier').replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 32);
        a.href = url;
        a.download = `Discrepancy_Note_${safeSup}_${m.to || 'soa'}.csv`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      });
    }
    const copyBtn = document.getElementById('stmt16ShareCopyBtn');
    if (copyBtn && ta) {
      copyBtn.addEventListener('click', () => {
        const trCopyBtn = () => {
          if (window.MFG_I18N && typeof window.MFG_I18N.getLang === 'function' && window.MFG_I18N.getLang() !== 'en' && typeof window.MFG_I18N.translateDom === 'function') {
            window.MFG_I18N.translateDom(copyBtn);
          }
        };
        const done = () => {
          if (stateRef.mode !== 'discrepancy') {
            stateRef.shareTriggered = true;
            sentCtl.syncWrap();
          }
          copyBtn.innerHTML = '<span>Copied</span>';
          trCopyBtn();
          setTimeout(() => {
            if (copyBtn.isConnected) {
              copyBtn.innerHTML = `${ic('copy')} <span>Copy Message</span>`;
              trCopyBtn();
            }
          }, 1500);
        };
        const cleanCopy = _cleanOutwardCopy(ta.value);
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(cleanCopy).then(done).catch(() => {
            if (stateRef.mode !== 'discrepancy') {
              stateRef.shareTriggered = true;
              sentCtl.syncWrap();
            }
            ta.select();
          });
        } else {
          if (stateRef.mode !== 'discrepancy') {
            stateRef.shareTriggered = true;
            sentCtl.syncWrap();
          }
          ta.select();
        }
      });
    }
    const printBtn = document.getElementById('stmt16SharePrintBtn');
    if (printBtn) {
      printBtn.addEventListener('click', () => {
        const isDiscPrint = Boolean(_stmt16ShareState && _stmt16ShareState.mode === 'discrepancy');
        const mm = stateRef.model;
        const cBooks = Boolean(mm && mm.lAp16 && mm.lAp16.books);
        const keepPromptOpen = !isDiscPrint && _canPromptModalSentMark('supplier', mm.supName, stateRef.ctx, mm.closingBal, {
          isDiscrepancy: isDiscPrint,
          readOnlyLegLabel: mm.leg !== 'ALL' ? mm.legLbl.en : '',
          hideClosingBalance: !cBooks
        });
        if (keepPromptOpen) {
          stateRef.shareTriggered = true;
          sentCtl.syncWrap();
        } else {
          closeStmt16ShareModal();
        }
        if (isDiscPrint && document.body) {
          if (_stmt16DiscPrintTimer) {
            clearTimeout(_stmt16DiscPrintTimer);
            _stmt16DiscPrintTimer = null;
          }
          const printSheet = document.getElementById('stmt16DiscrepancyPrintSheet');
          if (printSheet) printSheet.hidden = false;
          document.body.classList.add('is-printing-stmt16-discrepancy');
          window.addEventListener('afterprint', _clearStmt16DiscrepancyPrintMode, { once: true });
          _stmt16DiscPrintTimer = setTimeout(_clearStmt16DiscrepancyPrintMode, 15000);
        } else {
          _clearStmt16DiscrepancyPrintMode();
        }
        setTimeout(() => { try { window.print(); } catch (_) { _clearStmt16DiscrepancyPrintMode(); } }, 60);
      });
    }
    if (window.MFG_I18N && typeof window.MFG_I18N.getLang === 'function' && window.MFG_I18N.getLang() !== 'en' && typeof window.MFG_I18N.translateDom === 'function') {
      window.MFG_I18N.translateDom(modal);
    }
  }

  function _stmt16ShareScopeSig(ctx, m) {
    const l = (m && m.lAp16) || _rdlSeatLens(ctx);
    const st = (ctx && ctx.state) || {};
    const uid = st.activeUserId != null && st.activeUserId !== '' ? String(st.activeUserId) : (st.activeUserIdx != null ? String(st.activeUserIdx) : '');
    const aCos = Array.isArray(st.allowedCompanyNames) ? st.allowedCompanyNames.join(',') : '';
    return `${ctx.ind || ''}|${ctx.co || ''}|${(m && m.supName) || ''}|${(m && m.leg) || 'ALL'}|${(m && m.from) || ''}|${(m && m.to) || ''}|${ctx.basis || 'tx'}|${l.books ? 1 : 0}|${l.expenses ? 1 : 0}|${st._officialScopeActive ? 1 : 0}|${uid}|${aCos}`;
  }

  function _syncStmt16ShareModalScope(ctx, stObj) {
    if (!_stmt16ShareState) return;
    const st = stObj || (ctx && ctx.state) || {};
    const curStId = String(st.activeStatement || '01').padStart(2, '0');
    const curLens = _rdlSeatLens(ctx);
    const curSig = _stmt16ShareScopeSig(ctx, buildStmt16Model(ctx));
    if ((st.view && st.view !== 'statements') || curStId !== '16' || (!curLens.books && !curLens.expenses) || Boolean(st.kioskLocked) || curSig !== _stmt16ShareState.scopeSig) {
      closeStmt16ShareModal();
    }
  }

  function openStmt16ShareModal(ctxOverride, opts = {}) {
    if (typeof document === 'undefined' || !document.body) return false;
    if (_stmt16ShareState) closeStmt16ShareModal();
    const ent = window.MFG_ENTERPRISE;
    const seedObj = window.MFG_SEED || (typeof SEED !== 'undefined' ? SEED : {});
    const stObj = (ent && ent.STATE) || window.STATE || {};
    const ctx = ctxOverride || buildRdlContext(seedObj, stObj);
    const m = buildStmt16Model(ctx);
    if ((ctx.state && ctx.state.kioskLocked) || (!m.lAp16.books && !m.lAp16.expenses)) return false;
    const canBooks = Boolean(m.lAp16 && m.lAp16.books);
    const cmpNow = (opts && opts.cmp)
      || (_stmt16CompareState.open && String(_stmt16CompareState.text || '').trim()
        ? compareStmt16WithVendorRows(ctx, m, _stmt16CompareState.text, { scope: _stmt16CompareState.scopeMode })
        : null);
    const discRowsNow = getStmt16DiscrepancyRows(cmpNow, canBooks);
    const reqMode = (opts && opts.mode === 'discrepancy' && discRowsNow.length > 0) ? 'discrepancy' : 'confirmation';
    let modal = document.getElementById('stmt16ShareModal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'stmt16ShareModal';
      modal.className = 'modal-backdrop';
      modal.hidden = true;
      modal.addEventListener('click', ev => { if (ev.target === modal) closeStmt16ShareModal(); });
      document.body.appendChild(modal);
    }
    let savedLang = 'en_ar';
    try {
      const ls = localStorage.getItem(STMT16_SHARE_LANG_KEY);
      if (STMT16_SHARE_LANGS.includes(ls)) savedLang = ls;
    } catch (_) {}
    const keyHandler = ev => {
      if (ev.key === 'Escape') {
        const tgtId = ev && ev.target && ev.target.id;
        if (tgtId === 'stmt16PhoneInput' && _stmt16ShareState && _stmt16ShareState.editingPhone) {
          return;
        }
        ev.preventDefault();
        closeStmt16ShareModal();
      }
    };
    document.addEventListener('keydown', keyHandler, true);
    const scopeSig = _stmt16ShareScopeSig(ctx, m);
    _stmt16ShareState = {
      model: m,
      ctx,
      scopeSig,
      cmp: cmpNow,
      mode: reqMode,
      lang: savedLang,
      returnFocus: document.activeElement,
      keyHandler
    };
    modal.hidden = false;
    renderStmt16ShareModalBody();
    return true;
  }

  function renderStmt16DiscrepancyPrintSheetHtml(meta, ctx, m, cmp) {
    const canBooks = Boolean(m && m.lAp16 && m.lAp16.books);
    const discRows = getStmt16DiscrepancyRows(cmp, canBooks);
    if (!discRows.length) return '';
    const round2Local = v => Math.round((Number(v || 0) + Number.EPSILON) * 100) / 100;
    const discDeltaSum = round2Local(discRows.reduce((s, r) => s + Number(r.deltaUsd || 0), 0));
    const discMeta = Object.assign({}, meta, {
      title: 'Supplier Statement Discrepancy Note',
      ar: 'مذكرة فروقات كشف حساب مورد'
    });
    return `
      <div id="stmt16DiscrepancyPrintSheet" class="rdl-stmt16-disc-print-only" hidden>
        ${sheetHeaderHtml(discMeta, ctx.co, 'Supplier Statement Discrepancy Note')}
        <div class="rdl-doc-top">
          ${companyBlockHtml(ctx.co)}
          <table class="rdl-meta-box">
            <tbody>
              <tr><td class="rdl-meta-lbl">Statement Period</td><td class="rdl-meta-val bold" data-no-i18n="1">${esc(`${m.from} .. ${m.to}`)}</td></tr>
              <tr><td class="rdl-meta-lbl">Payable Leg</td><td class="rdl-meta-val"><span>${esc(m.legLbl.en)}</span></td></tr>
              <tr><td class="rdl-meta-lbl">Unmatched Exceptions</td><td class="rdl-meta-val"><span data-no-i18n="1">${discRows.length}</span> <span>lines</span></td></tr>
              <tr><td class="rdl-meta-lbl">Net Exception Delta</td><td class="rdl-meta-val" data-no-i18n="1">${esc(fmtUsdSigned(discDeltaSum, 2))}</td></tr>
            </tbody>
          </table>
        </div>
        ${partyBlockHtml('Supplier Account / كشف حساب المورد', m.supName, '', 'Discrepancy Follow-Up Sheet', '')}
        <table class="rdl-table rdl-stmt16-disc-table">
          <thead>
            <tr>
              <th>Status</th>
              <th>Date</th>
              <th>Vendor Ref</th>
              <th>ISABI Ref</th>
              <th>Details</th>
              <th class="num">Vendor ($)</th>
              <th class="num">Recorded ($)</th>
              <th class="num">Delta ($)</th>
            </tr>
          </thead>
          <tbody>
            ${discRows.map(r => {
              const stLbl = _stmt16CmpStatusLabel(r.status);
              const dtl = r.note ? `${r.vendorDesc || r.isabiDesc || '-'} (${r.note})` : (r.vendorDesc || r.isabiDesc || '-');
              return `
                <tr>
                  <td><span>${esc(stLbl.text)}</span></td>
                  <td class="mono" data-no-i18n="1">${esc(r.date || '-')}</td>
                  <td class="mono" data-no-i18n="1">${esc(r.vendorRef || '-')}</td>
                  <td class="mono" data-no-i18n="1">${esc(r.isabiRef || '-')}</td>
                  <td data-no-i18n="1">${esc(_cleanOutwardCopy(dtl))}</td>
                  <td class="num mono" data-no-i18n="1">${r.vendorAmt ? fmtUsdSigned(r.vendorAmt, 2) : '-'}</td>
                  <td class="num mono" data-no-i18n="1">${r.isabiAmt ? fmtUsdSigned(r.isabiAmt, 2) : '-'}</td>
                  <td class="num mono" data-no-i18n="1">${Math.abs(r.deltaUsd || 0) > 0.005 ? fmtUsdSigned(r.deltaUsd, 2) : '$0.00'}</td>
                </tr>
              `;
            }).join('')}
          </tbody>
          <tfoot>
            <tr class="rdl-total-row">
              <td colspan="7"><span>NET EXCEPTION DELTA</span> <span data-no-i18n="1">· ${esc(m.supName)} (</span><span>${esc(m.legLbl.en)}</span><span data-no-i18n="1">)</span></td>
              <td class="num" data-no-i18n="1">${fmtUsdSigned(discDeltaSum, 2)}</td>
            </tr>
          </tfoot>
        </table>
        ${signatureRowHtml('Prepared by AP Accounting / إعداد محاسبة الموردين', 'Vendor Review / مراجعة المورد')}
        ${sheetFooterHtml(ctx.co, 1, 1)}
      </div>
    `;
  }

  function render16SupplierStatement(meta, ctx) {
    const lAp16 = _rdlSeatLens(ctx);
    if (!lAp16.books && !lAp16.expenses) {
      return renderRdlRestrictedSheet(meta, ctx.co, 'Supplier Statement', 'Restricted by seat permissions');
    }
    const m = buildStmt16Model(ctx);
    const { supName, leg, legLbl, tx, periodRows, openCr, openDr, openBal, totCr, totDr, totCashPaid, totDiscount, totCarried, hasPeriodDiscounts, closingBal, from, to, dt } = m;
    const round2Local16 = v => Math.round((Number(v || 0) + Number.EPSILON) * 100) / 100;
    const dash = '-';
    const stObj = ctx.state || {};
    const ent = (typeof window !== 'undefined' && window.MFG_ENTERPRISE) ? window.MFG_ENTERPRISE : null;
    const canCompare = Boolean((lAp16.books || lAp16.expenses) && !stObj.kioskLocked);
    _syncStmt16CompareScope(ctx, m, { allowBootResume: canCompare });
    const cmpResult = (canCompare && _stmt16CompareState.open && String(_stmt16CompareState.text || '').trim())
      ? compareStmt16WithVendorRows(ctx, m, _stmt16CompareState.text, { scope: _stmt16CompareState.scopeMode })
      : null;
    _stmt16CompareState.lastResult = cmpResult;
    const hasSavedCmp = Boolean(canCompare && !_stmt16CompareState.open && _stmt16CompareState.persistKey && _getStmt16CmpEntry(_stmt16CompareState.persistKey));
    const retCtx = stObj.stmt16ReturnCtx
      && String(stObj.stmt16ReturnCtx.company || '') === String(stObj.company || '')
      && (stObj.stmt16ReturnCtx.userIdx === undefined || stObj.stmt16ReturnCtx.userIdx === stObj.activeUserIdx)
      ? stObj.stmt16ReturnCtx
      : null;
    const retBtnHtml = retCtx ? `<button type="button" class="rdl-tb-btn" data-stmt16-return="1"><span>Back to</span> <span>${esc(retCtx.label || 'Payables')}</span></button>` : '';
    const compareBtnHtml = canCompare
      ? `<button type="button" class="rdl-tb-btn rdl-stmt16-compare-btn${_stmt16CompareState.open ? ' active' : ''}" id="stmt16CompareBtn">${ic('sparkles')} <span>Compare Vendor Statement</span>${hasSavedCmp ? '<span class="rdl-cmp-saved-dot" aria-hidden="true"></span>' : ''}</button>`
      : '';
    const canEnterSettle = Boolean(lAp16.books && !stObj.kioskLocked && ent && typeof ent.canEnterForm === 'function' && ent.canEnterForm('settlement'));
    const settleBtnHtml = (canEnterSettle && m.canSettleLeg)
      ? `<button type="button" class="rdl-tb-btn rdl-stmt16-settle-btn" id="stmt16SettleLegBtn" data-stmt16-settle="1">${ic('check_circle')} <span>+ Settle Matched Leg</span></button>`
      : ((canEnterSettle && m.canCollectLeg)
          ? `<button type="button" class="rdl-tb-btn rdl-stmt16-settle-btn" id="stmt16SettleLegBtn" data-stmt16-settle="1">${ic('check_circle')} <span>+ Record Collection</span></button>`
          : ((canEnterSettle && m.settledAfterPeriod)
              ? `<span class="rdl-stmt16-settled-note" data-stmt16-settled-later="1">${ic('check_circle')} <span>Settled after statement period</span></span>`
              : ((canEnterSettle && m.collectedAfterPeriod)
                  ? `<span class="rdl-stmt16-settled-note" data-stmt16-settled-later="1">${ic('check_circle')} <span>Collected after statement period</span></span>`
                  : '')));
    const shareBtnHtml = `<button type="button" class="rdl-tb-btn rdl-stmt16-share-btn" id="stmt16ShareConfirmBtn">${ic('send_msg')} <span>Share Confirmation (WhatsApp / PDF)</span></button>`;

    const isDueToUsView = Boolean(lAp16.books && m.owedToUsOnly);
    const fmtStmt16Bal = bal => (isDueToUsView ? (Number(bal || 0) <= 0.005 ? fmtUsd(Math.abs(Number(bal || 0)), 2) : `-${fmtUsd(bal, 2)}`) : fmtUsdSigned(bal, 2));
    let dispOpenDr = 0, dispOpenCr = 0, dispTotDr = 0, dispTotCr = 0;
    tx.forEach(t => {
      if (t.date < from) {
        const p = _stmt16DisplayDrCr(t);
        if (lAp16.books) dispOpenDr += p.dispDr;
        dispOpenCr += p.dispCr;
      }
    });
    periodRows.forEach(t => {
      const p = _stmt16DisplayDrCr(t);
      if (lAp16.books) dispTotDr += p.dispDr;
      dispTotCr += p.dispCr;
    });

    const maxShown = 140;
    const hasEarlier = periodRows.length > maxShown;
    const earlyRows = hasEarlier ? periodRows.slice(0, -maxShown) : [];
    const shownRows = hasEarlier ? periodRows.slice(-maxShown) : periodRows;
    const earlyCr = earlyRows.reduce((s, t) => s + t.cr, 0);
    const earlyDr = lAp16.books ? earlyRows.reduce((s, t) => s + t.dr, 0) : 0;
    let dispEarlyDr = 0, dispEarlyCr = 0;
    earlyRows.forEach(t => {
      const p = _stmt16DisplayDrCr(t);
      if (lAp16.books) dispEarlyDr += p.dispDr;
      dispEarlyCr += p.dispCr;
    });
    let runBal = lAp16.books ? (openBal + earlyCr - earlyDr) : 0;

    return `
      <div class="rdl-stmt16-normal-print">
      ${sheetHeaderHtml(meta, ctx.co, `Supplier Statement of Account (SOA) · ${legLbl.en} · Period ${from} to ${to}`)}
      <div class="rdl-stmt16-actions no-print">
        <div class="rdl-stmt16-btn-group">
          ${retBtnHtml}
          <span class="rdl-stmt16-leg-badge" data-stmt16-leg-badge="${esc(leg)}"><span>Leg Filter:</span> <span>${esc(legLbl.en)}</span></span>
        </div>
        <div class="rdl-stmt16-btn-group">
          ${compareBtnHtml}
          ${settleBtnHtml}
          ${shareBtnHtml}
        </div>
      </div>
      ${canCompare ? renderStmt16ComparePanelHtml(ctx, m, cmpResult) : ''}
      <div class="rdl-doc-top">
        ${companyBlockHtml(ctx.co)}
        ${metaRowsHtml([
          ['Statement Period', `${from} .. ${to}`],
          ['Payable Leg', legLbl.en],
          ['Account Code', '401 · Suppliers AP'],
          ['Transactions', `${periodRows.length} vouchers in period`],
          (lAp16.books && m.owedToUsOnly)
            ? ['Balance Due to Us', fmtUsd(-closingBal, 2)]
            : ['Net Payable Balance', lAp16.books ? fmtUsdSigned(closingBal, 2) : 'Restricted']
        ])}
      </div>
      ${partyBlockHtml('Supplier Account / كشف حساب المورد', supName, `${legLbl.en} · ${dt.supSubtitle}`, 'Account Currency: Fresh USD', '')}
      ${sentStatementBarHtml('supplier', supName, ctx, closingBal, leg !== 'ALL' ? { readOnlyLegLabel: legLbl.en } : null)}

      <table class="rdl-table">
        <thead>
          <tr>
            <th>Date</th>
            <th>Voucher / Ref</th>
            <th>Source</th>
            <th>Description / Material</th>
            <th class="num">Debit / Paid ($)</th>
            <th class="num">Credit / Invoiced ($)</th>
            <th class="num">${isDueToUsView ? 'Balance Due to Us ($)' : 'Payable Balance ($)'}</th>
          </tr>
        </thead>
        <tbody>
          <tr class="rdl-subtotal-row">
            <td class="mono">${esc(from)}</td>
            <td colspan="3">Opening Balance Brought Forward (رصيد مدور)</td>
            <td class="num">${lAp16.books ? fmtUsd(dispOpenDr, 2) : 'Restricted'}</td>
            <td class="num">${lAp16.books ? fmtUsd(dispOpenCr, 2) : 'Restricted'}</td>
            <td class="num bold">${lAp16.books ? fmtStmt16Bal(openBal) : 'Restricted'}</td>
          </tr>
          ${hasEarlier ? `
            <tr class="rdl-subtotal-row rdl-early-summary-row">
              <td class="mono" data-no-i18n="1">${esc(earlyRows[0].date)} .. ${esc(earlyRows[earlyRows.length - 1].date)}</td>
              <td class="mono">${dash}</td>
              <td>Earlier Summary</td>
              <td>Earlier Period Vouchers (${fmtNum(earlyRows.length)} entries)</td>
              <td class="num">${lAp16.books ? fmtUsd(dispEarlyDr, 2) : 'Restricted'}</td>
              <td class="num">${fmtUsd(dispEarlyCr, 2)}</td>
              <td class="num bold">${lAp16.books ? fmtStmt16Bal(runBal) : 'Restricted'}</td>
            </tr>
          ` : ''}
          ${shownRows.map(t => {
            runBal += (t.cr - (lAp16.books ? t.dr : 0));
            const dcRow = _stmt16DisplayDrCr(t);
            const cmpHit = (cmpResult && cmpResult.isabiStatusByRow && t._stmtIdx != null) ? cmpResult.isabiStatusByRow.get(t._stmtIdx) : null;
            let cmpBadgeHtml = '';
            if (cmpHit) {
              const stLbl = _stmt16CmpStatusLabel(cmpHit.status);
              const innerBadge = cmpHit.status === 'amount_delta'
                ? `<span>Delta</span> <span data-no-i18n="1">${esc(fmtUsdSigned(cmpHit.deltaUsd, 2))}</span>`
                : (cmpHit.status === 'unbooked_discount'
                    ? `<span>Unbooked Discount</span> <span data-no-i18n="1">${esc(_fmtStmtUnsignedOrNeg(Math.abs(cmpHit.deltaUsd || 0)))}</span>`
                    : `<span>${esc(stLbl.text)}</span>`);
              cmpBadgeHtml = ` <span class="rdl-cmp-inline-pill ${stLbl.cls} no-print">${innerBadge}</span>`;
            }
            return `
              <tr>
                <td class="mono">${esc(t.date)}</td>
                <td class="mono"><span data-no-i18n="1">${esc(t.ref)}</span>${cmpBadgeHtml}</td>
                ${(dcRow.dispType === 'Payment Received' || dcRow.dispType === 'Site Pays Us') ? `<td>${esc(dcRow.dispType)}</td>` : `<td data-no-i18n="1">${esc(dcRow.dispType)}</td>`}
                <td data-no-i18n="1">${esc(t.desc)}</td>
                <td class="num">${lAp16.books ? (dcRow.dispDr > 0.005 ? fmtUsd(dcRow.dispDr, 2) : dash) : 'Restricted'}</td>
                <td class="num">${dcRow.dispCr > 0.005 ? fmtUsd(dcRow.dispCr, 2) : dash}</td>
                <td class="num bold">${lAp16.books ? fmtStmt16Bal(runBal) : 'Restricted'}</td>
              </tr>
            `;
          }).join('')}
        </tbody>
        <tfoot>
          <tr class="rdl-total-row">
            <td colspan="4">CLOSING SUPPLIER BALANCE · ${esc(supName)} (${esc(legLbl.en)})</td>
            <td class="num">${lAp16.books ? fmtUsd(dispOpenDr + dispTotDr, 2) : 'Restricted'}</td>
            <td class="num">${lAp16.books ? fmtUsd(dispOpenCr + dispTotCr, 2) : fmtUsd(dispTotCr, 2)}</td>
            <td class="num">${lAp16.books ? fmtStmt16Bal(closingBal) : 'Restricted'}</td>
          </tr>
          ${(lAp16.books && m.owedToUsOnly) ? `
          <tr class="rdl-subtotal-row rdl-owed-to-us-row">
            <td colspan="6">Balance Due to Us (the site pays us for the loads we took)</td>
            <td class="num bold">${fmtUsd(-closingBal, 2)}</td>
          </tr>` : ''}
        </tfoot>
      </table>
      ${isDueToUsView ? '' : _renderStmtSettleTieoutHtml({
        id: 'stmt16SettleTieout',
        stmtCode: '16',
        hasPeriodDiscounts,
        title: 'Period Settlement Breakdown',
        cashLabel: 'Cash Paid',
        cashUsd: totCashPaid,
        carriedUsd: totCarried,
        discountUsd: totDiscount,
        settledUsd: round2Local16(totDr)
      })}
      ${signatureRowHtml('Prepared by AP Accounting / إعداد محاسبة الموردين', 'Supplier Confirmation / مصادقة المورد')}
      ${sheetFooterHtml(ctx.co, 1, 1)}
      </div>
      ${canCompare && cmpResult ? renderStmt16DiscrepancyPrintSheetHtml(meta, ctx, m, cmpResult) : ''}
    `;
  }

  function render17DriverStatement(meta, ctx) {
    const p = ctx.rdl.params;
    const drvFilter = p.driver;
    const byDrv = new Map();

    const siteTripCounts = new Map();
    const bumpSiteTrip = (r, side) => {
      const sNm = String((r && r.site) || '').trim();
      if (!sNm || typeof window === 'undefined' || !window.MFG_GEO || typeof window.MFG_GEO.resolveVerifiedSiteGatePin !== 'function') return;
      const pin = window.MFG_GEO.resolveVerifiedSiteGatePin(sNm, {
        side,
        company: (r && (r.company || r.co)) || ctx.co,
        ticketNo: (r && r.ticket_no) || '',
        SEED: ctx.seed || window.MFG_SEED,
        STATE: ctx.state || (typeof window !== 'undefined' && window.MFG_ENTERPRISE ? window.MFG_ENTERPRISE.STATE : null)
      });
      if (!pin) return;
      const k = pin.siteId ? String(pin.siteId) : `${pin.side}:${pin.siteName.toLowerCase()}`;
      const cur = siteTripCounts.get(k) || { pin, trips: 0 };
      cur.trips += 1;
      siteTripCounts.set(k, cur);
    };

    ctx.salesAll.forEach(r => {
      const d = rowDate(r, ctx.basis);
      if (!inWindow(d, p.from, p.to)) return;
      const drv = r.driver || 'Plant Fleet Driver';
      if (drvFilter && drvFilter !== 'ALL' && drv !== drvFilter) return;
      const g = byDrv.get(drv) || { driver: drv, loads: 0, m3: 0, rev: 0, rmTrips: 0, fuelFills: 0, liters: 0, fuelUsd: 0 };
      if (!r.is_return) g.loads += 1;
      g.m3 += Number(r.qty || 0);
      g.rev += Number(r.total_usd || 0);
      byDrv.set(drv, g);
      if (!r.is_return) bumpSiteTrip(r, 'sales');
    });

    ctx.rmAll.forEach(r => {
      const d = rowDate(r, ctx.basis);
      if (!inWindow(d, p.from, p.to)) return;
      const drv = r.driver;
      if (!drv) return;
      if (drvFilter && drvFilter !== 'ALL' && drv !== drvFilter) return;
      const g = byDrv.get(drv) || { driver: drv, loads: 0, m3: 0, rev: 0, rmTrips: 0, fuelFills: 0, liters: 0, fuelUsd: 0 };
      g.rmTrips += 1;
      byDrv.set(drv, g);
      bumpSiteTrip(r, 'raw');
    });

    // Fuel money (litres x diesel price) is printed only for a seat that may read the diesel purchases of every
    // company in the statement; litres stay. Decided at print time, never cached with the data.
    const mayFuel17 = makeFuelMoneyGate();
    let fuelMoneyHidden17 = false;
    let unpricedFills17 = 0; // fills dated before any priced diesel delivery: no value, said under the sheet title
    ctx.fuelAll.forEach(r => {
      const d = rowDate(r, ctx.basis);
      if (!inWindow(d, p.from, p.to)) return;
      const drv = r.driver;
      if (!drv) return;
      if (drvFilter && drvFilter !== 'ALL' && drv !== drvFilter) return;
      const g = byDrv.get(drv) || { driver: drv, loads: 0, m3: 0, rev: 0, rmTrips: 0, fuelFills: 0, liters: 0, fuelUsd: 0 };
      g.fuelFills += 1;
      g.liters += Number(r.liters || 0);
      g.fuelUsd += Number(r.ops_usd || 0); // trips: the latest purchase price on the slip's day (the ledger uses purchase cost)
      if (!(Number(r.ops_usd) > 0)) unpricedFills17 += 1;
      if (!mayFuel17(r.co)) fuelMoneyHidden17 = true;
      byDrv.set(drv, g);
    });

    const rows = [...byDrv.values()].sort((a, b) => b.loads - a.loads || b.liters - a.liters);
    const sum = k => rows.reduce((s, r) => s + r[k], 0);

    return `
      ${sheetHeaderHtml(meta, ctx.co, `Period ${p.from} to ${p.to} · Driver: ${drvFilter === 'ALL' ? 'All Drivers' : drvFilter} · Delivery Trips, Hauling & Diesel Consumption${!fuelMoneyHidden17 && unpricedFills17 > 0 ? ` · Fuel cost at recorded purchase prices, ${fmtNum(unpricedFills17, 0)} fills without a price on file` : ''}`)}
      <table class="rdl-table">
        <thead>
          <tr>
            <th>Driver Name</th>
            <th class="num">Sales Loads</th>
            <th class="num">Delivered Volume (m³)</th>
            <th class="num">Billed Value ($)</th>
            <th class="num">RM Hauling Trips</th>
            <th class="num">Fuel Fills</th>
            <th class="num">Diesel Drawn (L)</th>
            <th class="num">Fuel Cost ($)</th>
            <th class="num">Liters / Load</th>
          </tr>
        </thead>
        <tbody>
          ${rows.map(r => `
            <tr>
              <td class="bold">${esc(r.driver)}</td>
              <td class="num">${fmtNum(r.loads, 0)}</td>
              <td class="num">${fmtNum(r.m3, 1)}</td>
              <td class="num">${fmtUsd(r.rev)}</td>
              <td class="num">${fmtNum(r.rmTrips, 0)}</td>
              <td class="num">${fmtNum(r.fuelFills, 0)}</td>
              <td class="num bold">${fmtNum(r.liters, 1)}</td>
              <td class="num">${fuelMoneyHidden17 ? '-' : fmtUsd(r.fuelUsd)}</td>
              <td class="num">${r.loads > 0 ? fmtNum(r.liters / r.loads, 1) : '—'}</td>
            </tr>
          `).join('')}
        </tbody>
        <tfoot>
          <tr class="rdl-total-row">
            <td>TOTAL FLEET & DRIVER LOG (${rows.length} drivers)</td>
            <td class="num">${fmtNum(sum('loads'), 0)}</td>
            <td class="num">${fmtNum(sum('m3'), 1)}</td>
            <td class="num">${fmtUsd(sum('rev'))}</td>
            <td class="num">${fmtNum(sum('rmTrips'), 0)}</td>
            <td class="num">${fmtNum(sum('fuelFills'), 0)}</td>
            <td class="num">${fmtNum(sum('liters'), 1)}</td>
            <td class="num">${fuelMoneyHidden17 ? '-' : fmtUsd(sum('fuelUsd'))}</td>
            <td class="num">${sum('loads') > 0 ? fmtNum(sum('liters') / sum('loads'), 1) : '—'}</td>
          </tr>
        </tfoot>
      </table>
      ${(() => {
        if (!siteTripCounts.size || typeof window === 'undefined' || !window.MFG_GEO || typeof window.MFG_GEO.renderGatePinCardHtml !== 'function') return '';
        const sortedPins = Array.from(siteTripCounts.values()).sort((a, b) => b.trips - a.trips);
        return `
          <section id="rdlDriverGatePinsSection" class="rdl-driver-gate-sec">
            <div class="rdl-driver-gate-hdr">
              <span>Verified Gate Pins &amp; Dispatch Navigation</span>
              <span class="badge badge-brass"><b data-no-i18n="1">${sortedPins.length}</b> <span>${sortedPins.length === 1 ? 'Site' : 'Sites'}</span></span>
            </div>
            <div class="rdl-driver-gate-grid">
              ${sortedPins.map(it => window.MFG_GEO.renderGatePinCardHtml(it.pin, { variant: 'rdl', tripsCount: it.trips })).join('')}
            </div>
          </section>
        `;
      })()}
      ${sheetFooterHtml(ctx.co, 1, 1)}
    `;
  }


  // Whether the reading seat may see diesel $/L and fuel money of a company. Asked at print time for each statement
  // (the statement data is cached across seats, so the answer is never stored with it).
  function makeFuelMoneyGate() {
    const memo = new Map();
    const fe = (typeof window !== 'undefined') ? window.MFG_FUEL_ECON : null;
    return co => {
      const k = String(co || '');
      if (!memo.has(k)) memo.set(k, Boolean(fe && fe.mayReadPrice && fe.mayReadPrice(k)));
      return memo.get(k);
    };
  }

  // Said on the ledger statements when this seat's ledger books some company's diesel the old way (purchases straight
  // to expense, nothing in tank stock) because it may not read that company's diesel price. Another seat's printout
  // of the same period then differs in 601 / 311 by the diesel still in the tank, and the note says why.
  const DIESEL_EXPENSED_NOTE = 'Diesel is shown as an expense when bought, because this seat may not read the diesel price. Seats that may read it see diesel in tank stock at purchase cost until it is drawn.';
  const DIESEL_OFFICIAL_NOTE = 'In Official Books, diesel is shown as an expense when bought.';
  const DIESEL_UNCOSTED_NOTE = 'Some diesel drawn here has no diesel purchase in these books, so it carries no cost.';
  const DIESEL_BELOW_ZERO_NOTE = 'A diesel tank in this scope has more diesel drawn than bought in these books, so its stock shows below zero until the missing purchases are entered.';
  // The notes that apply to this seat's ledger (a list: each one is its own translated line).
  function dieselBasisNote(ctx) {
    const gate = makeFuelMoneyGate();
    const notes = [];
    const anyDiesel = (ctx.expAll || []).some(r => r.is_diesel_buy) || (ctx.fuelAll || []).some(r => r.diesel_draw_l > 0);
    if (!anyDiesel) return notes;
    if (ctx.officialScope) {
      notes.push(DIESEL_OFFICIAL_NOTE);
      return notes;
    }
    if ((ctx.expAll || []).some(r => r.is_diesel_buy && !gate(r.co)) || (ctx.fuelAll || []).some(r => r.diesel_draw_l > 0 && !gate(r.co))) {
      notes.push(DIESEL_EXPENSED_NOTE);
    }
    if ((ctx.fuelAll || []).some(r => r.diesel_draw_l > 0 && !r.station_fill && gate(r.co) && !(Number(r.total_usd) > 0))) {
      notes.push(DIESEL_UNCOSTED_NOTE);
    }
    const closing = ctx.dieselClosing instanceof Map ? ctx.dieselClosing : new Map();
    if (Array.from(closing.entries()).some(([c, t]) => gate(c) && t.litres < -0.5)) notes.push(DIESEL_BELOW_ZERO_NOTE);
    return notes;
  }

  function render18VatReturn(meta, ctx) {
    const l18 = _rdlSeatLens(ctx);
    if (!l18.tax) {
      return renderRdlRestrictedSheet(meta, ctx.co, 'VAT Return Restricted', 'Tax and 11% VAT statements require Finance Tax permissions');
    }
    const p = ctx.rdl.params;
    const sales = ctx.salesAll.filter(r => inWindow(rowDate(r, ctx.basis), p.from, p.to));
    const vatPaidRows = (ctx.vatPaidAll || []).filter(r => inWindow(rowDate(r, ctx.basis), p.from, p.to));

    const vatableSales = sales.filter(r => Math.abs(Number(r.vat_usd || 0)) > 0 || r.vat_inv);
    const exemptSales = sales.filter(r => !(Math.abs(Number(r.vat_usd || 0)) > 0 || r.vat_inv));

    const outTaxable = vatableSales.reduce((s, r) => s + (Number(r.total_usd || 0) - Number(r.vat_usd || 0)), 0);
    const outVat = vatableSales.reduce((s, r) => s + Number(r.vat_usd || 0), 0);
    const exemptBase = exemptSales.reduce((s, r) => s + Number(r.total_usd || 0), 0);

    const vatRow = (typeof window !== 'undefined' && window.MFG_VAT && typeof window.MFG_VAT.getRow === 'function')
      ? window.MFG_VAT.getRow(p.to)
      : null;
    const vatPct = vatRow ? Number(vatRow.vat_percent || 11) : 11;
    const vatFrac = vatPct > 0 ? (vatPct / 100) : 0.11;
    const vatFxRate = vatRow ? Number(vatRow.vat_fx_rate || 89500) : 89500;
    const vatPctStr = Number.isInteger(vatPct) ? String(vatPct) : vatPct.toFixed(1).replace(/\.0$/, '');

    const inVat = vatPaidRows.reduce((s, r) => s + Number(r.vat_usd || 0), 0);
    const inTaxable = inVat > 0 ? (inVat / vatFrac) : 0;
    const netVat = outVat - inVat;

    return `
      ${sheetHeaderHtml(meta, ctx.co, `Period ${p.from} to ${p.to} · Lebanese Ministry of Finance VAT Declaration (${vatPctStr}% Standard Rate · ${fmtNum(vatFxRate, vatFxRate % 1 ? 1 : 0)} LL/$)`)}
      <div class="rdl-sec-title">1. VAT Summary Box (Account 442 · الضريبة على القيمة المضافة)</div>
      <table class="rdl-table">
        <thead>
          <tr>
            <th>Declaration Box</th>
            <th>Description (EN / AR)</th>
            <th class="num">Vouchers / Invoices</th>
            <th class="num">Taxable Base ($)</th>
            <th class="num">VAT ${vatPctStr}% Amount ($)</th>
            <th class="num">Gross Incl. VAT ($)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td class="mono bold">Box A1</td>
            <td>Taxable Supplies at Standard ${vatPctStr}% Rate (عمليات خاضعة للضريبة)</td>
            <td class="num">${fmtNum(vatableSales.length, 0)}</td>
            <td class="num">${fmtUsd(outTaxable, 2)}</td>
            <td class="num bold">${fmtUsd(outVat, 2)}</td>
            <td class="num">${fmtUsd(outTaxable + outVat, 2)}</td>
          </tr>
          <tr>
            <td class="mono bold">Box B1</td>
            <td>Deductible Input VAT on Purchases & OPEX (الضريبة القابلة للحسم)</td>
            <td class="num">${fmtNum(vatPaidRows.length, 0)}</td>
            <td class="num">${fmtUsd(inTaxable, 2)}</td>
            <td class="num bold">(${fmtUsd(inVat, 2)})</td>
            <td class="num">${fmtUsd(inTaxable + inVat, 2)}</td>
          </tr>
        </tbody>
        <tfoot>
          <tr class="rdl-total-row">
            <td colspan="4">NET VAT PAYABLE / (REFUNDABLE CREDIT) TO MOF (صافي الضريبة المتوجبة)</td>
            <td class="num">${fmtUsdSigned(netVat, 2)}</td>
            <td class="num">—</td>
          </tr>
        </tfoot>
      </table>

      <div class="rdl-sec-title">2. Output VAT Invoice Register (${vatableSales.length} VAT lines in window)</div>
      <table class="rdl-table">
        <thead>
          <tr>
            <th>Date</th>
            <th>VAT Inv No.</th>
            <th>Ticket</th>
            <th>Customer</th>
            <th>Product</th>
            <th class="num">Taxable Base ($)</th>
            <th class="num">Output VAT 11% ($)</th>
            <th class="num">Invoice Total ($)</th>
          </tr>
        </thead>
        <tbody>
          ${vatableSales.slice(-100).reverse().map(r => {
            const tot = Number(r.total_usd || 0);
            const vat = Number(r.vat_usd || 0);
            return `
              <tr>
                <td class="mono">${esc(rowDate(r, ctx.basis))}</td>
                <td class="mono bold">${esc(r.vat_inv || r.invoice_no || '—')}</td>
                <td class="mono">${esc(r.ticket_no || '—')}</td>
                <td class="bold">${esc(r.customer || '—')}</td>
                <td>${esc(r.product || '—')}</td>
                <td class="num">${fmtUsd(tot - vat, 2)}</td>
                <td class="num bold">${fmtUsd(vat, 2)}</td>
                <td class="num">${fmtUsd(tot, 2)}</td>
              </tr>
            `;
          }).join('')}
        </tbody>
      </table>
      ${sheetFooterHtml(ctx.co, 1, 1)}
    `;
  }

  // P&L Reconciliation: each operating stream totalled from its own register, against what the statements ledger
  // posted for it. The two columns are computed separately, so a difference shows as a difference.
  function computePlReconModel(ctx, p) {
    const yr = p.year || 'ALL';
    const mo = p.month || 'ALL';
    const matchYm = d => {
      const s = String(d || '').slice(0, 10);
      if (!s) return false;
      if (yr !== 'ALL' && s.slice(0, 4) !== yr) return false;
      if (mo !== 'ALL' && s.slice(5, 7) !== mo) return false;
      if (yr === 'ALL' && mo === 'ALL') return inWindow(s, p.from, p.to);
      return true;
    };
    const inYm = r => matchYm(rowDate(r, ctx.basis));
    const sales = ctx.salesAll.filter(inYm);
    const rms = ctx.rmAll.filter(inYm);
    const fuels = ctx.fuelAll.filter(inYm);
    const exps = ctx.expAll.filter(inYm);
    const pays = ctx.payAll.filter(inYm);
    const convs = (ctx.convAll || []).filter(inYm);

    // Recharged costs are not sales: they leave the sales line and net against the expense line (same net result).
    const subRecharge = sales.reduce((s, r) => s + (r.rev_class === 'recharge' ? (Number(r.total_usd || 0) - Number(r.vat_usd || 0)) : 0), 0);
    const subSales = sales.reduce((s, r) => s + (Number(r.total_usd || 0) - Number(r.vat_usd || 0)), 0) - subRecharge;
    const subRm = rms.reduce((s, r) => s + Number(r.total_usd || 0), 0);
    // Diesel at purchase cost when it leaves the tank (slips, diesel sold, tank count); a diesel purchase booked into
    // stock is not an expense yet, so it leaves the expense stream.
    const subFuel = fuels.reduce((s, r) => s + Number(r.total_usd || 0), 0)
      + sales.reduce((s, r) => s + Number(r.diesel_cost_usd || 0), 0)
      + (ctx.dieselAdjAll || []).filter(inYm).reduce((s, r) => s + Number(r.cost_usd || 0), 0)
      + exps.reduce((s, r) => s + (r.diesel_stock ? Number(r.diesel_reval_usd || 0) : 0), 0);
    const subExp = exps.reduce((s, r) => s + (r.diesel_stock ? 0 : (Number(r.total_usd || 0) - Number(r.vat_usd || 0))), 0) - subRecharge;
    const subPay = pays.reduce((s, r) => s + Number(r.net_usd != null ? r.net_usd : (r.paid_usd || 0)), 0);
    const commSales = sales.filter(r => Number(r.commission_usd || 0) > 0);
    const subComm = commSales.reduce((s, r) => s + Math.round(Number(r.commission_usd || 0) * 100) / 100, 0);
    const subFx = convs.reduce((s, r) => s + Math.round((r.in_usd - r.out_usd) * 100) / 100, 0);

    // What the ledger posted, by account and by where the posting came from.
    const jes = buildJournalEntries(ctx, '9999-12-31').filter(j => j.ref !== 'OB-001' && matchYm(j.date));
    const gl = pred => jes.reduce((s, j) => s + (pred(j) ? (j.debit - j.credit) : 0), 0);
    const RM_SRC = /^(Raw Material|Raw Transport|Direct Supply|Freight \/ Delivery)( Return)?$/;
    const FUEL_SRC = /^(Fuel Log|Diesel Sold|Tank Count|Tank Revaluation)$/;
    const glSales = -gl(j => j.acct_code.charAt(0) === '7' && j.acct_code !== '766' && j.acct_code !== '709' && j.acct_code !== '7733');
    const glSettleDisc = -gl(j => j.acct_code === '709' || j.acct_code === '7733');
    const glRm = gl(j => j.acct_code === '601' && RM_SRC.test(j.source));
    const glFuel = gl(j => j.acct_code === '601' && FUEL_SRC.test(j.source));
    const glPay = gl(j => j.acct_code === '641' && j.source === 'Payroll');
    const glComm = gl(j => j.acct_code === '6222');
    const glFx = -gl(j => j.acct_code === '766' || j.acct_code === '666');
    const glExp = gl(j => j.acct_code.charAt(0) === '6' && j.acct_code !== '6222' && j.acct_code !== '666') - glRm - glFuel - glPay;

    const rcptsWin = (ctx.receiptLedgerAll || []).filter(r => !/^(VAT)?Config$/.test(String(r.pay_method || '')) && matchYm(rowDate(r, ctx.basis)) && Math.abs(Number(r.discount_usd || 0)) >= 0.005);
    const stlsWin = (ctx.settlementLedgerAll || []).filter(r => !/^(VAT)?Config$/.test(String(r.pay_method || '')) && matchYm(rowDate(r, ctx.basis)) && Math.abs(Number(r.discount_usd || 0)) >= 0.005);
    const netSettleDisc = r2(stlsWin.reduce((s, r) => s + Number(r.discount_usd || 0), 0) - rcptsWin.reduce((s, r) => s + Number(r.discount_usd || 0), 0));

    const dt = ctx.domainTerms || DOMAIN_RDL_TERMS['Manufacturing'];
    const rows = [
      { stream: dt.plSales, acct: '701 / 706', count: sales.length, subTotal: subSales, glTotal: glSales, sign: 1 },
      { stream: dt.plRm, acct: '601-DIR', count: rms.length, subTotal: subRm, glTotal: glRm, sign: -1 },
      { stream: dt.plFuel, acct: '601-FUEL', count: fuels.length, subTotal: subFuel, glTotal: glFuel, sign: -1 },
      { stream: dt.plExp, acct: '615 / 622', count: exps.length, subTotal: subExp, glTotal: glExp, sign: -1 },
      { stream: 'Staff Salaries, Wages & Labor Disbursements', acct: '641', count: pays.length, subTotal: subPay, glTotal: glPay, sign: -1 },
      ...(rcptsWin.length || stlsWin.length || Math.abs(glSettleDisc) >= 0.005 ? [{ stream: 'Settlement Discounts (Net 7733 Cr / 709 Dr)', acct: '709 / 7733', count: rcptsWin.length + stlsWin.length, subTotal: netSettleDisc, glTotal: glSettleDisc, sign: 1 }] : [])
    ];
    if (commSales.length || Math.abs(glComm) >= 0.005) rows.push({ stream: 'Plant-Owner Commission on Sales', acct: '6222', count: commSales.length, subTotal: subComm, glTotal: glComm, sign: -1 });
    if (convs.length || Math.abs(glFx) >= 0.005) rows.push({ stream: 'Currency Exchange Differences', acct: '766 / 666', count: convs.length, subTotal: subFx, glTotal: glFx, sign: 1 });
    // A dollar of rounding across thousands of vouchers is not a difference.
    rows.forEach(r => { r.variance = Math.round((r.sign * (r.subTotal - r.glTotal)) * 100) / 100; r.ok = Math.abs(r.variance) < 1; });
    const netSub = rows.reduce((s, r) => s + r.sign * r.subTotal, 0);
    const netGl = rows.reduce((s, r) => s + r.sign * r.glTotal, 0);
    const varianceUsd = Math.round(Math.abs(netSub - netGl) * 100) / 100;
    return {
      yr, mo, rows, netSub, netGl, varianceUsd, balanced: rows.every(r => r.ok),
      subSales, subDirect: subRm + subFuel, subOpex: subExp + subPay + subComm - subFx,
      totalVouchers: rows.reduce((s, r) => s + r.count, 0)
    };
  }

  function render19PlRecon(meta, ctx) {
    const l19 = _rdlSeatLens(ctx);
    if (!l19.books || !l19.profit) {
      return renderRdlRestrictedSheet(meta, ctx.co, 'Monthly P&L Reconciliation Restricted', 'P&L reconciliation requires Cash Flow, Ledger & Profit permissions');
    }
    if (!stmtBooksKept(ctx)) return renderBooksNotKeptSheet(meta, ctx);
    const M = computePlReconModel(ctx, ctx.rdl.params);

    return `
      ${sheetHeaderHtml(meta, ctx.co, `Sub-Ledger to General Ledger Tie-Out · Year: ${M.yr} · Month: ${M.mo} · ${M.balanced ? 'Zero Unexplained Variance' : `Unexplained Variance ${fmtUsd(M.varianceUsd, 2)}`}`, dieselBasisNote(ctx))}
      <table class="rdl-table">
        <thead>
          <tr>
            <th>Operational Sub-Ledger Stream</th>
            <th>GL Account</th>
            <th class="num">Source Vouchers</th>
            <th class="num">Sub-Ledger Total ($)</th>
            <th class="num">GL Posted Total ($)</th>
            <th class="num">Reconciliation Variance ($)</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          ${M.rows.map(r => `
            <tr>
              <td class="bold">${esc(r.stream)}</td>
              <td class="mono bold">${esc(r.acct)}</td>
              <td class="num">${fmtNum(r.count, 0)}</td>
              <td class="num">${fmtUsdSigned(r.sign * r.subTotal, 2)}</td>
              <td class="num">${fmtUsdSigned(r.sign * r.glTotal, 2)}</td>
              <td class="num bold">${fmtUsdSigned(r.variance, 2)}</td>
              <td>${r.ok ? '<span class="rdl-badge-ok">RECONCILED ✓</span>' : '<span class="rdl-badge-warn">DIFFERENCE</span>'}</td>
            </tr>
          `).join('')}
        </tbody>
        <tfoot>
          <tr class="rdl-total-row">
            <td colspan="3">NET RECONCILED P&L RESULT (صافي المطابقة التشغيلية)</td>
            <td class="num">${fmtUsdSigned(M.netSub, 2)}</td>
            <td class="num">${fmtUsdSigned(M.netGl, 2)}</td>
            <td class="num">${fmtUsdSigned(M.netSub - M.netGl, 2)}</td>
            <td>${M.balanced ? '100% TIED' : 'NOT TIED'}</td>
          </tr>
        </tfoot>
      </table>
      ${sheetFooterHtml(ctx.co, 1, 1)}
    `;
  }

  function resolveStmtLbpRate(ctx, dateIso) {
    const dt = String(dateIso || '').slice(0, 10);
    const fxRows = (ctx && ctx.recs && Array.isArray(ctx.recs.fx_rates)) ? ctx.recs.fx_rates : [];
    let bestDate = '';
    let bestRate = 0;
    for (let i = 0; i < fxRows.length; i++) {
      const fx = fxRows[i];
      if (!fx || fx.voided) continue;
      const cur = String(fx.currency || fx.to_currency || 'LBP').toUpperCase();
      if (cur !== 'LBP') continue;
      const rVal = Number(fx.rate || fx.fx_rate || fx.lbp_rate || 0);
      if (!(rVal > 1000)) continue;
      const sd = String(fx.start_date || fx.date || '').slice(0, 10);
      if (dt && sd && sd > dt) continue;
      if (!bestRate || sd >= bestDate) {
        bestDate = sd;
        bestRate = rVal;
      }
    }
    return bestRate || STMT_LBP_RATE;
  }

  function _numWordsEn(n) {
    if (n === 0) return 'Zero';
    const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
    const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
    const under1000 = x => {
      const parts = [];
      const h = Math.floor(x / 100);
      const rem = x % 100;
      if (h > 0) parts.push(`${ones[h]} Hundred`);
      if (rem >= 20) {
        const t = Math.floor(rem / 10);
        const o = rem % 10;
        parts.push(o > 0 ? `${tens[t]}-${ones[o]}` : tens[t]);
      } else if (rem > 0) {
        parts.push(ones[rem]);
      }
      return parts.join(' ');
    };
    const scales = ['', 'Thousand', 'Million', 'Billion'];
    const chunks = [];
    let rem = Math.floor(n);
    let idx = 0;
    while (rem > 0) {
      const chunk = rem % 1000;
      if (chunk > 0) chunks.unshift(`${under1000(chunk)}${scales[idx] ? ' ' + scales[idx] : ''}`);
      rem = Math.floor(rem / 1000);
      idx += 1;
    }
    return chunks.join(' ').trim();
  }

  function _numWordsFr(n) {
    if (n === 0) return 'zéro';
    const u0 = ['', 'un', 'deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit', 'neuf', 'dix', 'onze', 'douze', 'treize', 'quatorze', 'quinze', 'seize', 'dix-sept', 'dix-huit', 'dix-neuf'];
    const under100 = x => {
      if (x < 20) return u0[x];
      if (x < 70) {
        const t = Math.floor(x / 10);
        const o = x % 10;
        const base = ['', '', 'vingt', 'trente', 'quarante', 'cinquante', 'soixante'][t];
        if (o === 0) return base;
        return o === 1 ? `${base} et un` : `${base}-${u0[o]}`;
      }
      if (x < 80) {
        const o = x - 60;
        return o === 11 ? 'soixante et onze' : `soixante-${u0[o]}`;
      }
      const o = x - 80;
      if (o === 0) return 'quatre-vingts';
      return `quatre-vingt-${u0[o]}`;
    };
    const under1000 = (x, allowCentsS) => {
      const h = Math.floor(x / 100);
      const rem = x % 100;
      const parts = [];
      if (h === 1) parts.push('cent');
      else if (h > 1) parts.push(`${u0[h]} cent${(rem === 0 && allowCentsS) ? 's' : ''}`);
      if (rem > 0) parts.push(under100(rem));
      return parts.join(' ');
    };
    const billions = Math.floor(n / 1000000000);
    const millions = Math.floor((n % 1000000000) / 1000000);
    const thousands = Math.floor((n % 1000000) / 1000);
    const rest = n % 1000;
    const parts = [];
    if (billions > 0) parts.push(`${under1000(billions, false)} milliard${billions > 1 ? 's' : ''}`);
    if (millions > 0) parts.push(`${under1000(millions, false)} million${millions > 1 ? 's' : ''}`);
    if (thousands === 1) parts.push('mille');
    else if (thousands > 1) parts.push(`${under1000(thousands, false)} mille`);
    if (rest > 0) parts.push(under1000(rest, true));
    const out = parts.join(' ').trim();
    return out.charAt(0).toUpperCase() + out.slice(1);
  }

  function _numWordsAr(n) {
    if (n === 0) return 'صفر';
    const ones = ['', 'واحد', 'اثنان', 'ثلاثة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'ثمانية', 'تسعة', 'عشرة', 'أحد عشر', 'اثنا عشر', 'ثلاثة عشر', 'أربعة عشر', 'خمسة عشر', 'ستة عشر', 'سبعة عشر', 'ثمانية عشر', 'تسعة عشر'];
    const tens = ['', '', 'عشرون', 'ثلاثون', 'أربعون', 'خمسون', 'ستون', 'سبعون', 'ثمانون', 'تسعون'];
    const hundreds = ['', 'مئة', 'مئتان', 'ثلاثمئة', 'أربعمئة', 'خمسمئة', 'ستمئة', 'سبعمئة', 'ثمانمئة', 'تسعمئة'];
    const under1000 = x => {
      const h = Math.floor(x / 100);
      const rem = x % 100;
      const parts = [];
      if (h > 0) parts.push(hundreds[h]);
      if (rem >= 20) {
        const o = rem % 10;
        const t = Math.floor(rem / 10);
        if (o > 0) parts.push(`${ones[o]} و${tens[t]}`);
        else parts.push(tens[t]);
      } else if (rem > 0) {
        parts.push(ones[rem]);
      }
      return parts.join(' و');
    };
    const parts = [];
    const mils = Math.floor(n / 1000000);
    const ths = Math.floor((n % 1000000) / 1000);
    const rest = n % 1000;
    if (mils === 1) parts.push('مليون');
    else if (mils === 2) parts.push('مليونان');
    else if (mils >= 3 && mils <= 10) parts.push(`${under1000(mils)} ملايين`);
    else if (mils > 10) parts.push(`${under1000(mils)} مليوناً`);
    if (ths === 1) parts.push('ألف');
    else if (ths === 2) parts.push('ألفان');
    else if (ths >= 3 && ths <= 10) parts.push(`${under1000(ths)} آلاف`);
    else if (ths > 10) parts.push(`${under1000(ths)} ألفاً`);
    if (rest > 0) parts.push(under1000(rest));
    return parts.join(' و');
  }

  function formatUsdAmountInWords(amountUsd, lang = 'en') {
    const rawNum = Number(amountUsd || 0);
    const isNeg = rawNum < -0.004;
    const centsTotal = Math.round(Math.abs(rawNum) * 100);
    const dollars = Math.floor(centsTotal / 100);
    const cents = centsTotal % 100;
    const lg = String(lang || 'en').slice(0, 2).toLowerCase();
    if (lg === 'ar') {
      const w = _numWordsAr(dollars);
      const negPrefix = isNeg ? 'ناقص ' : '';
      return cents > 0
        ? `${negPrefix}${w} دولاراً أميركياً و${cents} سنتاً فقط لا غير`
        : `${negPrefix}${w} دولاراً أميركياً فقط لا غير`;
    }
    if (lg === 'fr') {
      const w = _numWordsFr(dollars);
      const unit = dollars === 1 ? 'dollar américain' : 'dollars américains';
      const negPrefix = isNeg ? 'Moins ' : '';
      return cents > 0
        ? `${negPrefix}${w} ${unit} et ${String(cents).padStart(2, '0')}/100 seulement`
        : `${negPrefix}${w} ${unit} seulement`;
    }
    const w = _numWordsEn(dollars);
    const unit = dollars === 1 ? 'US Dollar' : 'US Dollars';
    const negPrefix = isNeg ? 'Negative ' : '';
    return cents > 0
      ? `${negPrefix}${w} ${unit} and ${String(cents).padStart(2, '0')}/100 Only`
      : `${negPrefix}${w} ${unit} Only`;
  }

  function render20SalesInvoice(meta, ctx) {
    const p = ctx.rdl.params;
    const isMfg = !ctx.ind || ctx.ind === 'Manufacturing';
    const isRe = ctx.ind === 'Real Estate & Property';
    const dt = ctx.domainTerms || DOMAIN_RDL_TERMS['Manufacturing'];
    const grp = ctx.invMap.get(p.invoiceNo) || ctx.invoiceList.find(g => String(g.seq_no || '').toLowerCase() === String(p.invoiceNo || '').toLowerCase()) || ctx.invoiceList[0] || {
      key: stmtIsDemo(ctx) ? (isMfg ? '2738' : 'INV-001') : '', vat_inv: stmtIsDemo(ctx) ? (isMfg ? '2738' : 'INV-001') : '', invoice_no: stmtIsDemo(ctx) ? (isMfg ? '2738' : 'INV-001') : '',
      customer: ctx.customers[0] || dt.custDefault,
      site: dt.siteDefault, date: p.to || '2026-10-21', co: ctx.co, loads: 0, qty: 0, total: 0, vat: 0, rows: []
    };
    const rows = grp.rows.slice().sort((a, b) => String(a.ticket_no || '').localeCompare(String(b.ticket_no || '')));
    const l20 = _rdlSeatLens(ctx);
    const canTax20 = Boolean(l20.tax);
    const totQty = rows.reduce((s, r) => s + Number(r.qty || 0), 0);
    const totGross = rows.reduce((s, r) => s + Number(r.total_usd || 0), 0);
    const totVat = rows.reduce((s, r) => s + Number(r.vat_usd || 0), 0);
    const totSub = isRe
      ? rows.reduce((s, r) => s + (r.net_usd != null ? Number(r.net_usd || 0) : (Number(r.total_usd || 0) - Number(r.vat_usd || 0))), 0)
      : (totGross - totVat);
    const dash = isMfg ? '—' : '-';
    const isDemo = stmtIsDemo(ctx);
    const hk = stmtHooks();
    const partyProf = (!isDemo && hk && typeof hk.resolvePartyTaxProfile === 'function')
      ? hk.resolvePartyTaxProfile(grp.customer, 'customer')
      : { name: grp.customer, officialName: grp.customer, mofNo: '', missingMof: false, dupHolder: '' };
    const billName = partyProf.officialName || grp.customer || dash;
    const billSub = (partyProf.officialName && partyProf.officialName !== grp.customer)
      ? `Tenant Account: ${grp.customer}${grp.site ? ` · Property: ${grp.site}` : ''}`
      : (grp.site ? `${isMfg ? 'Site' : (isRe ? 'Property' : 'Location')}: ${grp.site}` : '');
    const billMofLine = partyProf.mofNo
      ? `MoF Tax / VAT Reg. No: ${partyProf.mofNo}`
      : ((isRe && totVat > 0.005 && !isDemo) ? 'MoF Tax / VAT Reg. No: Pending Verification' : (isMfg ? 'Account 411 · Trade Customer' : dt.custSubTitle));
    const lbpRate = resolveStmtLbpRate(ctx, grp.date);
    const vatLbp = Math.round(totVat * lbpRate);
    const invWordsEn = formatUsdAmountInWords(totGross, 'en');
    const invWordsFr = formatUsdAmountInWords(totGross, 'fr');
    const invWordsAr = formatUsdAmountInWords(totGross, 'ar');

    const stObj = (ctx && ctx.state) || (typeof window !== 'undefined' && window.MFG_ENTERPRISE && window.MFG_ENTERPRISE.STATE) || null;
    const retCtx20 = stObj && stObj.stmt20ReturnCtx
      && String(stObj.stmt20ReturnCtx.company || '') === String(stObj.company || '')
      && (stObj.stmt20ReturnCtx.userIdx === undefined || stObj.stmt20ReturnCtx.userIdx === stObj.activeUserIdx)
      ? stObj.stmt20ReturnCtx
      : null;
    const retBtn20Html = retCtx20
      ? `<div class="rdl-stmt16-actions no-print" style="margin-bottom:10px"><div class="rdl-stmt16-btn-group"><button type="button" class="rdl-tb-btn" data-stmt20-return="1"><span>Back to</span> <span>${esc(retCtx20.label || 'Rent Invoices')}</span></button></div><div class="rdl-stmt16-btn-group"><button type="button" class="rdl-tb-btn" onclick="window.print()"><span>Print Official Invoice</span></button></div></div>`
      : '';

    const complianceAlertHtml = (!isDemo && canTax20 && totVat > 0.005 && (!partyProf.mofNo || partyProf.dupHolder))
      ? `<div class="rdl-20-tax-alert no-print" id="rdl20TaxComplianceBar">
          <div>
            <strong>${partyProf.dupHolder ? 'Duplicate Tenant MoF VAT # Detected' : 'Tenant MoF VAT # Missing'}</strong>
            <span>${partyProf.dupHolder
              ? `MoF # ${esc(partyProf.mofNo)} collides with "${esc(partyProf.dupHolder)}". Assign the tenant's verified MoF registration before filing.`
              : `Taxable 11% VAT invoice for "${esc(billName)}" is missing the tenant MoF VAT registration number.`}</span>
          </div>
          <button type="button" class="btn btn-sm btn-primary" data-fix-party-mof="${esc(grp.customer)}" data-party-role="customer">Set Official MoF VAT #</button>
        </div>`
      : '';

    const tableHtml = isRe
      ? `
      <table class="rdl-table">
        <thead>
          <tr>
            <th>Invoice / Seq #</th>
            <th>Date</th>
            <th>Leased Unit / Property</th>
            <th>Billing Period &amp; Schedule</th>
            <th class="num">Net Rent ($)</th>
            <th class="num">VAT %</th>
            <th class="num">VAT ($)</th>
            <th class="num">Total TTC ($)</th>
          </tr>
        </thead>
        <tbody>
          ${rows.map(r => {
            const tot = Number(r.total_usd || 0);
            const vat = Number(r.vat_usd || 0);
            const sub = r.net_usd != null ? Number(r.net_usd || 0) : (tot - vat);
            const vRate = r.vat_rate != null ? Number(r.vat_rate) : (vat > 0.005 ? 11 : 0);
            return `
              <tr>
                <td class="mono">${esc(r.id || r.invoice_no)}${r.seq_no ? `<div class="muted" style="font-size:10.5px">${esc(r.seq_no)}</div>` : ''}</td>
                <td class="mono">${esc(rowDate(r, ctx.basis))}</td>
                <td><strong>${esc(r.unit_label || r.product || '-')}</strong>${r.site ? `<div class="muted" style="font-size:10.5px">${esc(r.site)}</div>` : ''}</td>
                <td>${esc(r.period_label || r.product || '-')}${r.audit_note ? `<div class="muted" style="font-size:10.5px">${esc(r.audit_note)}</div>` : ''}</td>
                <td class="num">${canTax20 ? fmtUsd(sub, 2) : 'Restricted'}</td>
                <td class="num mono">${canTax20 ? `${fmtNum(vRate, 0)}%` : 'Restricted'}</td>
                <td class="num">${canTax20 ? fmtUsd(vat, 2) : 'Restricted'}</td>
                <td class="num bold">${fmtUsd(tot, 2)}</td>
              </tr>
            `;
          }).join('')}
        </tbody>
        <tfoot>
          <tr class="rdl-total-row">
            <td colspan="4">Grand Total</td>
            <td class="num">${canTax20 ? fmtUsd(totSub, 2) : 'Restricted'}</td>
            <td></td>
            <td class="num">${canTax20 ? fmtUsd(totVat, 2) : 'Restricted'}</td>
            <td class="num">${fmtUsd(totGross, 2)}</td>
          </tr>
        </tfoot>
      </table>`
      : `
      <table class="rdl-table">
        <thead>
          <tr>
            <th>${isMfg ? 'Ticket #' : 'Ref #'}</th>
            <th>Date</th>
            <th>Product</th>
            <th>${isMfg ? 'Site' : 'Location'}</th>
            <th>${isMfg ? 'Truck' : 'Ref / Unit'}</th>
            <th>${isMfg ? 'Driver' : 'Channel'}</th>
            <th class="num">${esc(dt.qtyCol)}</th>
            <th class="num">Unit Price</th>
            <th class="num">Subtotal</th>
            <th class="num">VAT 11%</th>
            <th class="num">Total</th>
          </tr>
        </thead>
        <tbody>
          ${rows.map(r => {
            const tot = Number(r.total_usd || 0);
            const vat = Number(r.vat_usd || 0);
            const sub = tot - vat;
            return `
              <tr>
                <td class="mono">${esc(r.ticket_no || r.invoice_no || dash)}</td>
                <td class="mono">${esc(rowDate(r, ctx.basis))}</td>
                <td>${esc(r.product || dash)}</td>
                <td>${esc(r.site || dash)}</td>
                <td class="mono">${esc(r.truck || dash)}</td>
                <td>${esc(r.driver || dash)}</td>
                <td class="num">${fmtNum(r.qty, dt.qtyDp)}</td>
                <td class="num">${fmtUsd(r.unit_price, 2)}</td>
                <td class="num">${canTax20 ? fmtUsd(sub, 2) : 'Restricted'}</td>
                <td class="num">${canTax20 ? fmtUsd(vat, 2) : 'Restricted'}</td>
                <td class="num bold">${fmtUsd(tot, 2)}</td>
              </tr>
            `;
          }).join('')}
        </tbody>
        <tfoot>
          <tr class="rdl-total-row">
            <td colspan="6">Grand Total</td>
            <td class="num">${fmtNum(totQty, dt.qtyDp)}</td>
            <td></td>
            <td class="num">${canTax20 ? fmtUsd(totSub, 2) : 'Restricted'}</td>
            <td class="num">${canTax20 ? fmtUsd(totVat, 2) : 'Restricted'}</td>
            <td class="num">${fmtUsd(totGross, 2)}</td>
          </tr>
        </tfoot>
      </table>`;

    const summaryTotalsHtml = `
      <div class="rdl-20-bottom-grid" id="rdl20TotalsSummary">
        <div class="rdl-20-words-box" id="rdl20AmountInWords">
          <div class="rdl-20-words-lbl">Total Amount in Words</div>
          <div class="rdl-20-words-val rdl-word-en" data-no-i18n="1">${esc(invWordsEn)}</div>
          <div class="rdl-20-words-val rdl-word-fr" data-no-i18n="1">${esc(invWordsFr)}</div>
          <div class="rdl-20-words-val rdl-word-ar" dir="rtl" data-no-i18n="1">${esc(invWordsAr)}</div>
          ${totVat > 0.005 ? `<div class="rdl-20-words-ar rdl-word-sub-ar" dir="rtl" data-no-i18n="1">${esc(invWordsAr)}</div>` : ''}
        </div>
        <table class="rdl-meta-box rdl-20-totals-box">
          <tbody>
            <tr>
              <td class="rdl-meta-lbl">Subtotal Excl. VAT</td>
              <td class="rdl-meta-val mono">${canTax20 ? fmtUsd(totSub, 2) : 'Restricted'}</td>
            </tr>
            <tr>
              <td class="rdl-meta-lbl">VAT 11% (USD)</td>
              <td class="rdl-meta-val mono">${canTax20 ? fmtUsd(totVat, 2) : 'Restricted'}</td>
            </tr>
            ${(canTax20 && totVat > 0.005) ? `
            <tr class="rdl-20-vat-lbp-row">
              <td class="rdl-meta-lbl">VAT 11% in LBP (@ ${fmtNum(lbpRate, 0)} LL/$)</td>
              <td class="rdl-meta-val mono bold" id="rdl20VatLbpVal">${fmtNum(vatLbp, 0)} L.L.</td>
            </tr>` : (!canTax20 ? `
            <tr class="rdl-20-vat-lbp-row">
              <td class="rdl-meta-lbl">VAT 11% in LBP (@ ${fmtNum(lbpRate, 0)} LL/$)</td>
              <td class="rdl-meta-val mono" id="rdl20VatLbpVal">Restricted</td>
            </tr>` : '')}
            <tr>
              <td class="rdl-meta-lbl bold">Total Invoice TTC</td>
              <td class="rdl-meta-val bold mono">${fmtUsd(totGross, 2)}</td>
            </tr>
          </tbody>
        </table>
      </div>`;

    return `
      ${sheetHeaderHtml(meta, grp.co || ctx.co, `Invoice ${grp.vat_inv || grp.invoice_no || '-'} · Customer ${billName || '-'} · Date ${grp.date}`)}
      ${retBtn20Html}
      ${complianceAlertHtml}
      <div class="rdl-doc-top">
        ${companyBlockHtml(grp.co || ctx.co, ctx)}
        ${metaRowsHtml([
          [canTax20 ? 'VAT Invoice No' : 'Invoice No', grp.vat_inv || grp.invoice_no],
          ['Invoice Date', grp.date],
          [isRe ? 'Billing Lines' : (isMfg ? 'Loads' : dt.txCol), `${rows.length} ${rows.length === 1 ? (isRe ? 'billing period' : dt.txSingular) : (isRe ? 'billing periods' : dt.txPlural)}`],
          [isRe ? 'Tax Regime' : (isMfg ? 'Dispatched Volume' : dt.volKpi), isRe ? (totVat > 0.005 ? 'MoF 11% VAT Sequential' : '0% Residential / Exempt') : `${fmtNum(totQty, dt.qtyDp)} ${dt.qtyUnit}`]
        ])}
      </div>
      ${partyBlockHtml(isRe ? 'Bill To / Tenant (المستأجر)' : 'Bill To / الفاتورة إلى', billName, billSub, billMofLine, '')}
      ${tableHtml}
      ${summaryTotalsHtml}
      <div id="rdl20SignatureStrip">${signatureRowHtml(isRe ? 'Landlord / Authorized Signatory' : 'Prepared by / إعداد', isRe ? 'Tenant Acknowledgment / توقيع المستأجر' : 'Customer Signature / توقيع الزبون')}</div>
      ${sheetFooterHtml(grp.co || ctx.co, 1, 1)}
    `;
  }

  function render21DeliveryTicket(meta, ctx) {
    const p = ctx.rdl.params;
    const isMfg = !ctx.ind || ctx.ind === 'Manufacturing';
    const dt = ctx.domainTerms || DOMAIN_RDL_TERMS['Manufacturing'];
    const tk = (ctx.ticketById && ctx.ticketById.get(String(p.ticketId))) || ctx.ticketCandidates.find(r => String(r.id || r.ticket_no) === String(p.ticketId)) || ctx.ticketCandidates[0] || ctx.salesAll[0] || {};
    const d = rowDate(tk, ctx.basis);
    const tNo = tk.ticket_no || tk.invoice_no || 'TK-001';
    const dash = isMfg ? '—' : '-';

    return `
      ${sheetHeaderHtml(meta, tk.co || ctx.co, `${dt.doc21Label} ${tNo} · ${isMfg ? 'Dispatched' : 'Date'} ${d} · Customer ${tk.customer || dash}`)}
      <div class="rdl-doc-top">
        ${companyBlockHtml(tk.co || ctx.co)}
        ${metaRowsHtml([
          [dt.doc21NoLbl, tNo],
          [dt.doc21DateLbl, d],
          [dt.doc21Ref1Lbl, tk.truck || dt.doc21Ref1Def],
          [dt.doc21Ref2Lbl, tk.driver || dt.doc21Ref2Def]
        ])}
      </div>
      ${partyBlockHtml('Deliver To / التسليم إلى', tk.customer || dash, `${dt.doc21SitePfx}: ${tk.site || dt.siteDefault}`, `VAT Inv Ref: ${tk.vat_inv || 'N/A'}`, '')}

      <table class="rdl-table">
        <thead>
          <tr>
            <th>${isMfg ? 'Ticket #' : 'Ref #'}</th>
            <th>Date</th>
            <th>${esc(dt.doc21ProdCol)}</th>
            <th>${esc(dt.doc21SiteCol)}</th>
            <th>${esc(dt.doc21Ref1Lbl)}</th>
            <th>${esc(dt.doc21Ref2Lbl)}</th>
            <th class="num">${esc(isMfg ? 'Dispatched Volume (m³)' : dt.qtyCol)}</th>
            <th class="num">${esc(dt.rateCol)}</th>
            <th class="num">Total Value ($)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td class="mono bold">${esc(tNo)}</td>
            <td class="mono">${esc(d)}</td>
            <td class="bold">${esc(tk.product || (isMfg ? 'Material' : dt.rcptDescDef))}</td>
            <td>${esc(tk.site || dash)}</td>
            <td class="mono">${esc(tk.truck || dash)}</td>
            <td>${esc(tk.driver || dash)}</td>
            <td class="num bold">${fmtNum(tk.qty || 0, dt.qtyDp)}</td>
            <td class="num">${fmtUsd(tk.unit_price || 0, 2)}</td>
            <td class="num bold">${fmtUsd(tk.total_usd || 0, 2)}</td>
          </tr>
        </tbody>
        <tfoot>
          <tr class="rdl-total-row">
            <td colspan="6">${esc(dt.doc21TotalLbl)}</td>
            <td class="num">${fmtNum(tk.qty || 0, dt.qtyDp)} ${esc(dt.qtyUnit)}</td>
            <td></td>
            <td class="num">${fmtUsd(tk.total_usd || 0, 2)}</td>
          </tr>
        </tfoot>
      </table>
      ${(() => {
        if (!tk.site || typeof window === 'undefined' || !window.MFG_GEO || typeof window.MFG_GEO.resolveVerifiedSiteGatePin !== 'function') return '';
        const gatePin21 = window.MFG_GEO.resolveVerifiedSiteGatePin(tk.site, {
          side: 'sales',
          company: tk.co || ctx.co,
          ticketNo: tNo,
          SEED: ctx.seed || window.MFG_SEED,
          STATE: ctx.state || (typeof window !== 'undefined' && window.MFG_ENTERPRISE ? window.MFG_ENTERPRISE.STATE : null)
        });
        if (!gatePin21 || typeof window.MFG_GEO.renderGatePinCardHtml !== 'function') return '';
        return `<div id="rdlDeliveryGatePinCard" class="rdl-gate-pin-wrap">${window.MFG_GEO.renderGatePinCardHtml(gatePin21, { variant: 'rdl' })}</div>`;
      })()}
      ${signatureRowHtml(dt.doc21SigLeft, dt.doc21SigRight)}
      ${sheetFooterHtml(tk.co || ctx.co, 1, 1)}
    `;
  }

  function render22ReceiptVoucher(meta, ctx) {
    const lRcpt22 = _rdlSeatLens(ctx);
    const p = ctx.rdl.params;
    const isMfg = !ctx.ind || ctx.ind === 'Manufacturing';
    const dt = ctx.domainTerms || DOMAIN_RDL_TERMS['Manufacturing'];
    const rc = (ctx.receiptById && ctx.receiptById.get(String(p.receiptId))) || ctx.receiptCandidates.find(r => String(r.id) === String(p.receiptId)) || ctx.receiptCandidates[0] || ctx.salesAll[0] || {};
    const d = rowDate(rc, ctx.basis);
    const vNo = `RC-${rc.invoice_no || rc.ticket_no || String(rc.id || '1001').slice(-4)}`;
    const paid = Number(rc.paid_usd || rc.total_usd || 0);
    const rem = Math.max(0, Number(rc.total_usd || 0) - paid);
    const dash = '-';
    const descLine = isMfg
      ? `Settlement against ${esc(rc.product || 'Material Supply')} (${fmtNum(rc.qty || 0, 1)} m³)`
      : `Settlement against ${esc(rc.product || dt.rcptDescDef)}${Number(rc.qty || 0) > 0 ? ` (${fmtNum(rc.qty || 0, dt.qtyDp)} ${esc(dt.qtyUnit)})` : ''}`;

    return `
      ${sheetHeaderHtml(meta, rc.co || ctx.co, `Receipt Voucher ${vNo} · Date ${d} · Received from ${rc.customer || dash}`)}
      <div class="rdl-doc-top">
        ${companyBlockHtml(rc.co || ctx.co)}
        ${metaRowsHtml([
          ['Receipt Voucher No', vNo],
          ['Receipt Date', d],
          ['Payment Method', rc.pay_method || 'Cash / Fresh USD'],
          ['Amount Received', lRcpt22.books ? fmtUsd(paid, 2) : 'Restricted']
        ])}
      </div>
      ${partyBlockHtml('Received From / وصلنا من السادة', rc.customer || dash, `${isMfg ? 'Project Site' : 'Reference'}: ${rc.site || 'General Account'}`, 'Credited to Account 411 · Customers AR', '')}

      <table class="rdl-table">
        <thead>
          <tr>
            <th>Voucher #</th>
            <th>Date</th>
            <th>Applied Invoice / Ticket</th>
            <th>Description</th>
            <th>Method</th>
            <th class="num">Invoice Total ($)</th>
            <th class="num">Amount Received ($)</th>
            <th class="num">Remaining Balance ($)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td class="mono bold">${esc(vNo)}</td>
            <td class="mono">${esc(d)}</td>
            <td class="mono">${esc(rc.vat_inv || rc.invoice_no || rc.ticket_no || 'Account')}</td>
            <td>${descLine}</td>
            <td>${esc(rc.pay_method || 'Cash USD')}</td>
            <td class="num">${lRcpt22.books ? fmtUsd(rc.total_usd || paid, 2) : fmtUsd(rc.total_usd || 0, 2)}</td>
            <td class="num bold">${lRcpt22.books ? fmtUsd(paid, 2) : 'Restricted'}</td>
            <td class="num">${lRcpt22.books ? fmtUsd(rem, 2) : 'Restricted'}</td>
          </tr>
        </tbody>
        <tfoot>
          <tr class="rdl-total-row">
            <td colspan="6">Total Official Receipt (مجموع سند القبض)</td>
            <td class="num">${lRcpt22.books ? fmtUsd(paid, 2) : 'Restricted'}</td>
            <td class="num">${lRcpt22.books ? fmtUsd(rem, 2) : 'Restricted'}</td>
          </tr>
        </tfoot>
      </table>
      ${signatureRowHtml('Cashier / أمين الصندوق', 'Payer Signature / توقيع الدافع')}
      ${sheetFooterHtml(rc.co || ctx.co, 1, 1)}
    `;
  }

  function renderDomainFieldPackGatePinsHtml(industry, sectionId, titleText, company = '', ctx = null) {
    if (typeof window === 'undefined' || !window.MFG_GEO || typeof window.MFG_GEO.renderGatePinCardHtml !== 'function') return '';
    const SEED = (ctx && ctx.seed) || window.MFG_SEED || null;
    const STATE = (ctx && ctx.state) || (window.MFG_ENTERPRISE ? window.MFG_ENTERPRISE.STATE : null);
    const customSites = (STATE && STATE.customRecords && Array.isArray(STATE.customRecords.sites)) ? STATE.customRecords.sites : [];
    const seedSites = (SEED && SEED.records && Array.isArray(SEED.records.sites)) ? SEED.records.sites : [];
    const sites = customSites.concat(seedSites);
    const seen = new Set();
    const cards = [];
    const indLow = String(industry || '').trim().toLowerCase();
    for (let i = 0; i < sites.length && cards.length < 4; i++) {
      const s = sites[i];
      if (!s || s.voided || s._pinCleared) continue;
      const sInd = String(s._industry || s.industry || '').trim().toLowerCase();
      if (sInd && sInd !== indLow) continue;
      if (!sInd && indLow !== 'manufacturing') continue;
      const sName = String(s.name || '').trim();
      const k = sName.toLowerCase();
      if (!k || seen.has(k)) continue;
      let gp = (typeof window.MFG_GEO.resolveVerifiedSiteGatePin === 'function')
        ? window.MFG_GEO.resolveVerifiedSiteGatePin(sName, { industry, company, SEED, STATE })
        : null;
      if (!gp && s.latitude != null && s.latitude !== '' && s.longitude != null && s.longitude !== '' && typeof window.MFG_GEO.resolveDirectGatePin === 'function') {
        gp = window.MFG_GEO.resolveDirectGatePin({
          id: s.id,
          name: sName,
          lat: s.latitude,
          lng: s.longitude,
          region: s.region,
          access_note: s.access_note || s.notes || '',
          industry,
          company: company || s.company || ''
        }, { industry, company, SEED, STATE });
      }
      if (gp) {
        seen.add(k);
        cards.push(gp);
      }
    }
    if (cards.length < 4 && typeof window.MFG_GEO.resolveDirectGatePin === 'function') {
      let editStore = (STATE && STATE.industryRowEdits && typeof STATE.industryRowEdits === 'object')
        ? STATE.industryRowEdits
        : (typeof window.__getIndustryRowEditStore === 'function' ? window.__getIndustryRowEditStore() : null);
      if (!editStore && typeof localStorage !== 'undefined') {
        try { editStore = JSON.parse(localStorage.getItem('isabi_mfg_ind_row_edits_v1') || '{}'); } catch (_) {}
      }
      const edits = editStore && typeof editStore === 'object' ? Object.values(editStore) : [];
      for (let i = 0; i < edits.length && cards.length < 4; i++) {
        const e = edits[i];
        if (!e || e.voided || e._pinCleared) continue;
        if (String(e.ind || '').trim().toLowerCase() !== indLow) continue;
        if (e.latitude == null || e.latitude === '' || e.longitude == null || e.longitude === '') continue;
        const sName = String(e.siteName || e.primaryId || (Array.isArray(e.cells) ? e.cells[1] || e.cells[0] : '') || '').trim();
        const k = sName.toLowerCase();
        if (!k || seen.has(k)) continue;
        const gp = window.MFG_GEO.resolveDirectGatePin({
          id: e.primaryId || '',
          name: sName,
          lat: e.latitude,
          lng: e.longitude,
          region: e.region || '',
          access_note: e.access_note || '',
          industry,
          company: company || e.company || ''
        }, { industry, company, SEED, STATE });
        if (gp) {
          seen.add(k);
          cards.push(gp);
        }
      }
    }
    if (!cards.length) return '';
    return `
      <div id="${esc(sectionId)}" class="rdl-gate-pins-pack" style="margin-top:14px">
        <div class="rdl-section-hdr">${esc(titleText)}</div>
        <div class="rdl-gate-pins-grid" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:10px;margin-top:8px">
          ${cards.map(gp => window.MFG_GEO.renderGatePinCardHtml(gp, { variant: 'rdl' })).join('')}
        </div>
      </div>
    `;
  }

  function render23HoldingRegister(meta, ctx) {
    const l23 = _rdlSeatLens(ctx);
    const coKey = ctx.co && ctx.co !== 'ALL' ? ctx.co : 'Bdeir Holding';
    if (!l23.books) {
      return renderRdlRestrictedSheet(meta, coKey, 'Restricted Treasury Scope', 'Holding & Treasury statements require Cash Flow & General Ledger permissions');
    }
    const stmtRange = stmtActiveRange(ctx);
    const h = (window.MFG_HOLDING && typeof window.MFG_HOLDING.compute === 'function')
      ? window.MFG_HOLDING.compute({ range: stmtRange, ignorePeriod: !stmtRange })
      : { kpis: {}, expenses: [], partners: [], intercompany: [], cashflow: [] };
    const k = h.kpis || {};
    const icRows = h.intercompany || [];
    const pRows = h.partners || [];
    // With a date range: each partner's schedule in force during it, one line per period when the schedule changed
    // inside the range (h.partnerPeriods), and a total that counts a pool once (h.partners). With no range the
    // table is as it always was.
    const pLines = (stmtRange && Array.isArray(h.partnerPeriods)) ? h.partnerPeriods : null;
    // The period as its own pieces: the dates are left as they are, "to", "Open" and the no-schedule line translate
    const pPeriodDate = v => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || ''))
      ? `<span data-no-i18n="1">${esc(`${v.slice(8, 10)}-${v.slice(5, 7)}-${v.slice(0, 4)}`)}</span>`
      : `<span>${esc(v || 'Open')}</span>`);
    const pPeriodHtml = p => (p.isFallback
      ? '<span>No schedule in this period</span>'
      : (p.periodFrom ? `${pPeriodDate(p.periodFrom)} <span>to</span> ${pPeriodDate(p.periodTo || 'Open')}` : pPeriodDate(p.periodTo || 'Open')));
    const pSum = key => pRows.reduce((s, p) => s + Number(p[key] || 0), 0);
    // A line the total leaves out (an earlier period of a schedule that goes on inside the range) is explained
    const pHasEarlierPeriod = Boolean(pLines && pLines.some(p => p.counted === false));
    const winLbl = formatStmtWindowLabel(ctx);
    const winHdr = formatStmtWindowHeader(ctx);
    return `
      ${sheetHeaderHtml(meta, coKey, `Corporate Treasury & Intercompany Consolidation · ${winHdr}`)}
      <div class="rdl-doc-top">
        ${companyBlockHtml(coKey)}
        ${metaRowsHtml([
          ['Statement Code', 'Statement 23 · Holding & Treasury'],
          ['Reporting Window', winLbl],
          ['Shared Holding Overhead', l23.expenses ? fmtUsd(k.totalExpenses || 0, 2) : 'Restricted'],
          ['Net Intercompany Clearing', fmtUsd(k.netIntercompany || 0, 2)]
        ])}
      </div>
      <div class="rdl-section-hdr">1. Bilateral Intercompany Due-From / Due-To Matrix (جدول الذمم المتبادلة بين الشركات)</div>
      <table class="rdl-table">
        <thead>
          <tr>
            <th>Pair Code</th>
            <th>From Entity</th>
            <th>To Entity</th>
            <th>Nature / Description</th>
            <th class="num">Due From ($)</th>
            <th class="num">Due To ($)</th>
            <th class="num">Net Position ($)</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          ${icRows.map((r, i) => `
            <tr>
              <td class="mono bold">${esc(r.pair || ('IC-' + (i + 1)))}</td>
              <td>${esc(r.from || 'Bdeir Holding')}</td>
              <td>${esc(r.to || r.counterparty || 'Subsidiary')}</td>
              <td>${esc(r.nature || r.note || 'Shared Treasury & Management Allocation')}</td>
              <td class="num">${fmtUsd(r.dueFrom || 0, 2)}</td>
              <td class="num">${fmtUsd(r.dueTo || 0, 2)}</td>
              <td class="num bold">${fmtUsd(r.net || ((r.dueFrom || 0) - (r.dueTo || 0)), 2)}</td>
              <td>${esc(r.status || 'Reconciled')}</td>
            </tr>
          `).join('')}
        </tbody>
        <tfoot>
          <tr class="rdl-total-row">
            <td colspan="4">Total Intercompany Clearing (إجمالي المطابقة بين الشركات)</td>
            <td class="num">${fmtUsd(icRows.reduce((s, r) => s + Number(r.dueFrom || 0), 0), 2)}</td>
            <td class="num">${fmtUsd(icRows.reduce((s, r) => s + Number(r.dueTo || 0), 0), 2)}</td>
            <td class="num">${fmtUsd(icRows.reduce((s, r) => s + Number(r.net || ((r.dueFrom || 0) - (r.dueTo || 0))), 0), 2)}</td>
            <td></td>
          </tr>
        </tfoot>
      </table>
      <div class="rdl-section-hdr" style="margin-top:14px;">2. Shareholder & Partner Equity Current Accounts (توزيع حصص الشركاء والحسابات الجارية)</div>
      <table class="rdl-table">
        <thead>
          <tr>
            <th>Partner / Shareholder</th>
            <th>Equity Role</th>${pLines ? '<th>Share Period</th>' : ''}
            <th class="num">Equity Share %</th>
            <th class="num">Opening Capital ($)</th>
            <th class="num">Distributions / Draws ($)</th>
            <th class="num">Allocated Overhead ($)</th>
            <th class="num">Closing Current Account ($)</th>
          </tr>
        </thead>
        <tbody>
          ${(pLines || pRows).map(p => {
            const pDisp = p.partner || p.name ? (_rdlResolveRollup('Holding & Treasury', 'customer', p.partner || p.name, ctx.co, p.periodFrom || '', p.entity || coKey) || p.partner || p.name) : '-';
            return `
            <tr>
              <td class="bold">${esc(pDisp)}</td>
              <td>${esc(p.role || 'Managing Shareholder')}</td>${pLines ? `<td class="mono">${pPeriodHtml(p)}</td>` : ''}
              <td class="num">${l23.partnerSplits ? `${fmtNum(p.sharePct || 0, 1)}%` : 'Restricted'}</td>
              <td class="num">${l23.partnerSplits ? fmtUsd(p.opening || 0, 2) : 'Restricted'}</td>
              <td class="num">${l23.partnerSplits ? fmtUsd(p.draws || p.distributions || 0, 2) : 'Restricted'}</td>
              <td class="num">${l23.partnerSplits ? fmtUsd(p.allocatedOverhead || 0, 2) : 'Restricted'}</td>
              <td class="num bold">${l23.partnerSplits ? fmtUsd(p.closingBalance || p.balance || 0, 2) : 'Restricted'}</td>
            </tr>
          `; }).join('')}
        </tbody>${pLines ? `
        <tfoot>
          <tr class="rdl-total-row">
            <td colspan="4">Total Partner Current Accounts</td>
            <td class="num">${l23.partnerSplits ? fmtUsd(pSum('opening'), 2) : 'Restricted'}</td>
            <td class="num">${l23.partnerSplits ? fmtUsd(pSum('draws'), 2) : 'Restricted'}</td>
            <td class="num">${l23.partnerSplits ? fmtUsd(pSum('allocatedOverhead'), 2) : 'Restricted'}</td>
            <td class="num">${l23.partnerSplits ? fmtUsd(pSum('closingBalance'), 2) : 'Restricted'}</td>
          </tr>
        </tfoot>` : ''}
      </table>${pHasEarlierPeriod ? `
      <div class="rdl-note-text">A partner's profit-share schedule changed during this period. Each period is on its own line with its dates. The total counts that partner once, on the latest line.</div>` : ''}
      ${renderDomainFieldPackGatePinsHtml('Holding & Treasury', 'rdlHoldingGatePinsSection', '3. Verified Subsidiary & HQ Gate-Approach Pins', coKey, ctx)}
      ${signatureRowHtml('Group Chief Financial Officer / المدير المالي للمجموعة', 'Managing Shareholder / الشريك المفوض')}
      ${sheetFooterHtml(coKey, 1, 1)}
    `;
  }

  function render24HospitalityRegister(meta, ctx) {
    const l24 = _rdlSeatLens(ctx);
    const stmtRange = stmtActiveRange(ctx);
    const d = (window.MFG_HOSPITALITY && typeof window.MFG_HOSPITALITY.compute === 'function')
      ? window.MFG_HOSPITALITY.compute({ company: 'industry:Hospitality & Resorts', range: stmtRange, ignorePeriod: !stmtRange })
      : { kpis: {}, salesRows: [], memberRows: [] };
    const k = d.kpis || {};
    const coKey = (ctx.co && ['Blanca', 'La Una', 'Palms', 'Voile', 'Platinum', 'Hospitality Group'].includes(ctx.co)) ? ctx.co : 'Hospitality Group';
    const allSales = (d.salesRows || []).filter(r => coKey === 'Hospitality Group' || r.company === coKey);
    const allMembers = (d.memberRows || []).filter(m => coKey === 'Hospitality Group' || m.company === coKey);
    const sRows = allSales.slice(0, 18);
    const mRows = allMembers.slice(0, 10);
    const revTotal = coKey === 'Hospitality Group' ? Number(k.salesTotal || 0) : allSales.reduce((s, r) => s + Number(r.totalTtc || 0), 0);
    const winHdr = formatStmtWindowHeader(ctx, allSales, 'date');
    return `
      ${sheetHeaderHtml(meta, coKey, `Resort F&B, Cabanas, POS Till & Membership Audit · ${winHdr}`)}
      <div class="rdl-doc-top">
        ${companyBlockHtml(coKey)}
        ${metaRowsHtml([
          ['Statement Code', 'Statement 24 · Hospitality & Resorts'],
          ['Venue Revenue', fmtUsd(revTotal, 2)],
          ['Cash Collected vs Card', l24.books ? `${fmtUsd(k.cashCollected || 0, 0)} / ${fmtUsd(k.cardCollected || 0, 0)}` : 'Restricted'],
          ['Active Memberships', `${fmtNum(allMembers.length, 0)} (${fmtUsd(allMembers.reduce((s, m) => s + Number(m.packageUsd || 0), 0), 0)})`]
        ])}
      </div>
      <div class="rdl-section-hdr">1. Venue Revenue & POS Till Register (سجل إيرادات الصالات وصندوق الكاشير)</div>
      <table class="rdl-table">
        <thead>
          <tr>
            <th>Receipt #</th>
            <th>Date</th>
            <th>Venue</th>
            <th>Outlet / Zone</th>
            <th>Guest / Walk-in</th>
            <th class="num">Covers</th>
            <th>Channel</th>
            <th class="num">Total ($)</th>
          </tr>
        </thead>
        <tbody>
          ${sRows.map(r => {
            const gDisp = r.guest ? (_rdlResolveRollup('Hospitality & Resorts', 'customer', r.guest, ctx.co, r.date || '', r.company || coKey) || r.guest) : 'Walk-in Guest';
            return `
            <tr>
              <td class="mono bold">${esc(r.receiptNo || r.id)}</td>
              <td class="mono">${esc(r.date)}</td>
              <td>${esc(r.company)}</td>
              <td>${esc(r.outlet || r.category)}</td>
              <td>${esc(gDisp)}</td>
              <td class="num">${fmtNum(r.covers || 1, 0)}</td>
              <td>${esc(r.payMethod || 'Cash USD')}</td>
              <td class="num bold">${fmtUsd(r.totalTtc || 0, 2)}</td>
            </tr>
          `; }).join('')}
        </tbody>
        <tfoot>
          <tr class="rdl-total-row">
            <td colspan="5">Total Venue Sales Register (إجمالي مبيعات الصالات)</td>
            <td class="num">${fmtNum(sRows.reduce((s, r) => s + Number(r.covers || 0), 0), 0)}</td>
            <td></td>
            <td class="num">${fmtUsd(sRows.reduce((s, r) => s + Number(r.totalTtc || 0), 0), 2)}</td>
          </tr>
        </tfoot>
      </table>
      <div class="rdl-section-hdr" style="margin-top:14px;">2. Seasonal Cabana, Pool & Gym Memberships (اشتراكات الشاليهات والنادي الصحي)</div>
      <table class="rdl-table">
        <thead>
          <tr>
            <th>Member Code</th>
            <th>Venue</th>
            <th>Member Name</th>
            <th>Tier / Package</th>
            <th>Valid Window</th>
            <th class="num">Package ($)</th>
            <th class="num">Paid ($)</th>
            <th class="num">Balance ($)</th>
          </tr>
        </thead>
        <tbody>
          ${mRows.map(m => {
            const mDisp = m.member ? (_rdlResolveRollup('Hospitality & Resorts', 'customer', m.member, ctx.co, m.startDate || '', m.company || coKey) || m.member) : '';
            return `
            <tr>
              <td class="mono bold">${esc(m.code || m.id)}</td>
              <td>${esc(m.company)}</td>
              <td>${esc(mDisp)}</td>
              <td>${esc(m.tier)}</td>
              <td class="mono">${esc(m.startDate)} to ${esc(m.endDate)}</td>
              <td class="num">${fmtUsd(m.packageUsd || 0, 2)}</td>
              <td class="num">${l24.books ? fmtUsd(m.paidUsd || 0, 2) : 'Restricted'}</td>
              <td class="num bold">${l24.books ? fmtUsd(m.balanceUsd || 0, 2) : 'Restricted'}</td>
            </tr>
          `; }).join('')}
        </tbody>
      </table>
      ${renderDomainFieldPackGatePinsHtml('Hospitality & Resorts', 'rdlHospitalityGatePinsSection', '3. Resort Venue & Vendor Delivery Gate-Approach Pins', coKey, ctx)}
      ${signatureRowHtml('Resort General Manager / مدير المنتجع', 'Hospitality Controller / المراقب المالي')}
      ${sheetFooterHtml(coKey, 1, 1)}
    `;
  }

  function render25TradingRegister(meta, ctx) {
    const l25 = _rdlSeatLens(ctx);
    const stmtRange = stmtActiveRange(ctx);
    const canPrt25 = Boolean(l25 && l25.books && l25.partnerSplits);
    const p25 = (ctx.rdl && ctx.rdl.params) || {};
    const shParam = canPrt25 ? String(p25.trdShareholder || 'ALL').trim() : 'ALL';
    const isSingleSh = Boolean(canPrt25 && shParam && shParam !== 'ALL');
    const coKey = (ctx.co && ['Korri Auto', 'Shacman', 'Trading Group'].includes(ctx.co)) ? ctx.co : 'Trading Group';
    const trd25Scope = coKey === 'Korri Auto' ? 'korriauto' : (coKey === 'Shacman' ? 'shacman' : 'industry:Automotive & Heavy Trading');
    const stObj25 = (ctx && ctx.state) || (typeof window !== 'undefined' && window.MFG_ENTERPRISE && window.MFG_ENTERPRISE.STATE) || {};
    const retCtx25 = stObj25.stmt25ReturnCtx
      && String(stObj25.stmt25ReturnCtx.company || '') === String(stObj25.company || '')
      && (stObj25.stmt25ReturnCtx.userIdx === undefined || stObj25.stmt25ReturnCtx.userIdx === stObj25.activeUserIdx)
      ? stObj25.stmt25ReturnCtx
      : null;
    const retBtn25Html = retCtx25
      ? `<button type="button" class="rdl-tb-btn" data-stmt25-return="1"><span>Back to</span> <span>${esc(retCtx25.label || 'Partners & Cap Table')}</span></button>`
      : '';

    if (isSingleSh) {
      const trdAll = (window.MFG_TRADING && typeof window.MFG_TRADING.computeTradingOperations === 'function')
        ? window.MFG_TRADING.computeTradingOperations({ ignoreSearch: true, ignorePeriod: true, company: trd25Scope })
        : null;
      const shLow = shParam.toLowerCase();
      const prtRows = ((trdAll && trdAll.partnerRows) || []).filter(r => r && String(r.shareholder || '').trim().toLowerCase() === shLow);
      const soaAll = ((trdAll && trdAll.partnerSoaRows) || [])
        .filter(r => r && String(r.shareholder || '').trim().toLowerCase() === shLow)
        .slice()
        .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || String(a.id || '').localeCompare(String(b.id || '')));
      const fromD = (stmtRange && stmtRange.from) ? String(stmtRange.from).slice(0, 10) : '';
      const toD = (stmtRange && stmtRange.to) ? String(stmtRange.to).slice(0, 10) : '';
      let openBal4515 = 0;
      const periodSoa = [];
      soaAll.forEach(r => {
        const dt = String(r.date || '').slice(0, 10);
        const dr = Number(r.debit_usd || 0);
        const cr = Number(r.credit_usd || 0);
        const net = Math.round((cr - dr) * 100) / 100;
        if (fromD && dt && dt < fromD) {
          openBal4515 = Math.round((openBal4515 + net) * 100) / 100;
          return;
        }
        if (toD && dt && dt > toD) return;
        periodSoa.push(Object.assign({}, r, { _dr: dr, _cr: cr, _net: net }));
      });
      let runPaid4515 = openBal4515;
      const soaDisplay = periodSoa.map(r => {
        runPaid4515 = Math.round((runPaid4515 + r._net) * 100) / 100;
        return Object.assign({}, r, { _runPaid: runPaid4515 });
      });
      const totShould = Math.round(prtRows.reduce((a, r) => a + Number(r.should_pay_usd || 0), 0) * 100) / 100;
      const totInvested = Math.round(prtRows.reduce((a, r) => a + Number(r.invested_usd || 0), 0) * 100) / 100;
      const totCap1013 = Math.round(prtRows.reduce((a, r) => a + Number(r.share_capital_usd || 0), 0) * 100) / 100;
      const rowSetBal = r => Number(r && r.settlement_balance_usd != null ? r.settlement_balance_usd : (Number((r && r.invested_usd) || 0) - Number((r && r.should_pay_usd) || 0)));
      const netClearing = Math.round(prtRows.reduce((a, r) => a + rowSetBal(r), 0) * 100) / 100;
      const posLbl = netClearing > 0.005
        ? 'Over-Contributed (Due TO Shareholder)'
        : (netClearing < -0.005 ? 'Under-Contributed (Due FROM Shareholder)' : 'Balanced (Settled)');
      const totDr = Math.round(soaDisplay.reduce((a, r) => a + r._dr, 0) * 100) / 100;
      const totCr = Math.round(soaDisplay.reduce((a, r) => a + r._cr, 0) * 100) / 100;
      const shLoans = ((trdAll && trdAll.loanSummaryRows) || []).filter(ln => {
        const cp = String((ln && ln.counterparty) || '').trim().toLowerCase();
        return Boolean(cp && cp === shLow);
      });
      const winText = (fromD || toD) ? `${fromD || 'Inception'} to ${toD || 'Current'}` : formatStmtWindowHeader(ctx, soaAll, 'date');
      const entNames = Array.from(new Set(prtRows.map(r => r.company).filter(Boolean))).join(' & ') || coKey;
      const acctsList = Array.from(new Set(prtRows.map(r => r.account_code).filter(Boolean))).join(', ') || '4515';
      const signSigned = v => `${Number(v || 0) >= 0 ? '+' : '-'}${fmtUsd(Math.abs(Number(v || 0)), 2)}`;
      const actionsHtml = `<div class="rdl-stmt16-actions no-print" style="margin-bottom:10px"><div class="rdl-stmt16-btn-group">${retBtn25Html}<button type="button" class="rdl-tb-btn" data-stmt25-all-sh="1"><span>Full Statement 25 Register</span></button></div><div class="rdl-stmt16-btn-group"><button type="button" class="rdl-tb-btn" onclick="window.print()">${ic('printer')} <span>Print Shareholder SOA</span></button></div></div>`;

      return `
        ${sheetHeaderHtml(meta, coKey, 'Confidential Shareholder GL 4515 Settlement & SOA')}
        ${actionsHtml}
        <div class="rdl-doc-top">
          ${companyBlockHtml(coKey)}
          ${metaRowsHtml([
            ['Statement Scope', 'Confidential GL 4515 Shareholder Settlement'],
            ['Shareholder Name', shParam],
            ['Entities Included', entNames],
            ['GL Accounts', `1013 / ${acctsList}`],
            ['Reporting Window', winText],
            ['Net Clearing Position', posLbl]
          ])}
        </div>
        <div class="rdl-kpi-strip">
          <div class="rdl-kpi-box"><div class="rdl-kpi-lbl">Should Invest (Parity)</div><div class="rdl-kpi-val">${fmtUsd(totShould, 2)}</div><div class="rdl-kpi-sub">Pro-rata equity funding share</div></div>
          <div class="rdl-kpi-box"><div class="rdl-kpi-lbl">Paid-In GL 4515</div><div class="rdl-kpi-val">${fmtUsd(totInvested, 2)}</div><div class="rdl-kpi-sub">Verified ledger contributions</div></div>
          <div class="rdl-kpi-box"><div class="rdl-kpi-lbl">Net Clearing Balance</div><div class="rdl-kpi-val">${signSigned(netClearing)}</div><div class="rdl-kpi-sub">${esc(posLbl)}</div></div>
          <div class="rdl-kpi-box"><div class="rdl-kpi-lbl">GL 4515 Voucher Lines</div><div class="rdl-kpi-val">${fmtNum(soaDisplay.length, 0)}</div><div class="rdl-kpi-sub"><span>Closing 4515:</span> <span data-no-i18n="1">${fmtUsd(runPaid4515, 2)}</span></div></div>
        </div>
        <div class="rdl-section-hdr" style="margin-top:12px;"><span>1. Cross-Entity Cap Table &amp; Capital Parity</span> <span data-no-i18n="1">(GL 1013 / GL 4515)</span></div>
        <table class="rdl-table">
          <thead>
            <tr>
              <th>Entity</th>
              <th>GL Code</th>
              <th class="num">Equity Share</th>
              <th class="num">Share Capital 1013 ($)</th>
              <th class="num">Should Invest ($)</th>
              <th class="num">Paid-In 4515 ($)</th>
              <th class="num">Settlement Balance ($)</th>
              <th>Position</th>
            </tr>
          </thead>
          <tbody>
            ${prtRows.length ? prtRows.map(r => {
              const sb = rowSetBal(r);
              const rPos = sb > 0.005 ? 'Over-Contributed' : (sb < -0.005 ? 'Under-Contributed' : 'Balanced');
              return `
              <tr>
                <td>${esc(r.company)}</td>
                <td class="mono bold">${esc(r.account_code || '4515')}</td>
                <td class="num">${Number(r.share_pct || 0).toFixed(1)}%</td>
                <td class="num">${fmtUsd(r.share_capital_usd || 0, 2)}</td>
                <td class="num">${fmtUsd(r.should_pay_usd || 0, 2)}</td>
                <td class="num bold">${fmtUsd(r.invested_usd || 0, 2)}</td>
                <td class="num bold">${signSigned(sb)}</td>
                <td>${esc(rPos)}</td>
              </tr>`;
            }).join('') : `<tr><td colspan="8">No shareholder cap-table commitments match active entity filter.</td></tr>`}
          </tbody>
          <tfoot>
            <tr class="rdl-total-row">
              <td colspan="3"><span>Net Cross-Entity Capital Settlement</span> <span data-no-i18n="1">(${esc(shParam)})</span></td>
              <td class="num">${fmtUsd(totCap1013, 2)}</td>
              <td class="num">${fmtUsd(totShould, 2)}</td>
              <td class="num">${fmtUsd(totInvested, 2)}</td>
              <td class="num">${signSigned(netClearing)}</td>
              <td>${esc(posLbl)}</td>
            </tr>
          </tfoot>
        </table>
        ${shLoans.length ? `
        <div class="rdl-section-hdr" style="margin-top:14px;"><span>2. Separate Partner Loan Facilities</span> <span data-no-i18n="1">(GL 1689 ·</span> <span>Tracked Independently from GL 4515 Capital Parity</span><span data-no-i18n="1">)</span></div>
        <table class="rdl-table">
          <thead>
            <tr>
              <th>Facility Ref</th>
              <th>Entity</th>
              <th>Direction</th>
              <th>Voucher Trail</th>
              <th class="num">Principal ($)</th>
              <th class="num">Repaid ($)</th>
              <th class="num">Open Balance ($)</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            ${shLoans.map(ln => `
              <tr>
                <td class="mono bold">${esc(ln.id)}</td>
                <td>${esc(ln.company)}</td>
                <td>${esc(ln.direction)}</td>
                <td class="mono">${esc(ln.vouchers_str || '-')}</td>
                <td class="num">${fmtUsd(ln.principal_usd || 0, 2)}</td>
                <td class="num">${fmtUsd(ln.repaid_usd || 0, 2)}</td>
                <td class="num bold">${fmtUsd(ln.remaining_usd || 0, 2)}</td>
                <td>${esc(ln.status || '')}</td>
              </tr>`).join('')}
          </tbody>
        </table>` : ''}
        <div class="rdl-section-hdr" style="margin-top:14px;"><span data-no-i18n="1">${shLoans.length ? '3' : '2'}.</span> <span>Chronological GL 4515 Voucher Statement of Account · SOA</span> <span data-no-i18n="1">(${fmtNum(soaDisplay.length, 0)}</span> <span>Entries</span><span data-no-i18n="1">)</span></div>
        <table class="rdl-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Entity</th>
              <th>GL Code</th>
              <th>Voucher Ref</th>
              <th>Description / Particulars</th>
              <th class="num">Debit / Withdrawal ($)</th>
              <th class="num">Credit / Injection ($)</th>
              <th class="num">Running 4515 ($)</th>
            </tr>
          </thead>
          <tbody>
            ${fromD && Math.abs(openBal4515) >= 0.005 ? `
              <tr>
                <td class="mono">${esc(fromD)}</td>
                <td>${esc(entNames)}</td>
                <td class="mono">4515</td>
                <td class="mono">OPENING</td>
                <td><span>Opening Balance Brought Forward</span> <span data-no-i18n="1">(${esc(fromD)})</span></td>
                <td class="num">$0.00</td>
                <td class="num">$0.00</td>
                <td class="num bold">${fmtUsd(openBal4515, 2)}</td>
              </tr>` : ''}
            ${soaDisplay.length ? soaDisplay.map(r => `
              <tr>
                <td class="mono">${esc(r.date || '')}</td>
                <td>${esc(r.company || '')}</td>
                <td class="mono">${esc(r.account_code || '4515')}</td>
                <td class="mono bold">${esc(r.voucher_ref || r.id || '-')}</td>
                <td>${esc(r.notes || 'GL 4515 Entry')}</td>
                <td class="num">${r._dr > 0.004 ? fmtUsd(r._dr, 2) : '$0.00'}</td>
                <td class="num">${r._cr > 0.004 ? fmtUsd(r._cr, 2) : '$0.00'}</td>
                <td class="num bold">${fmtUsd(r._runPaid, 2)}</td>
              </tr>`).join('') : `<tr><td colspan="8">No GL 4515 vouchers recorded in the selected date window.</td></tr>`}
          </tbody>
          <tfoot>
            <tr class="rdl-total-row">
              <td colspan="5"><span>Total GL 4515 Vouchers</span> <span data-no-i18n="1">(${fmtNum(soaDisplay.length, 0)}</span> <span>Lines</span> · <span>Opening</span> <span data-no-i18n="1">${fmtUsd(openBal4515, 2)}</span> + <span>Credits</span> - <span>Debits</span>)</td>
              <td class="num">${fmtUsd(totDr, 2)}</td>
              <td class="num">${fmtUsd(totCr, 2)}</td>
              <td class="num">${fmtUsd(runPaid4515, 2)}</td>
            </tr>
          </tfoot>
        </table>
        <div class="rdl-sig-row">
          <div class="rdl-sig-line"><span>Shareholder Acknowledgment</span>: <span data-no-i18n="1">${esc(shParam)}</span></div>
          <div class="rdl-sig-line"><span>Authorized Finance &amp; Managing Partner Sign-Off</span></div>
        </div>
        ${sheetFooterHtml(coKey, 1, 1)}
      `;
    }

    const d = (window.MFG_TRADING && typeof window.MFG_TRADING.compute === 'function')
      ? window.MFG_TRADING.compute({ company: 'industry:Automotive & Heavy Trading', range: stmtRange, ignorePeriod: !stmtRange })
      : { kpis: {}, salesRows: [], vehicleRows: [], stockRows: [] };
    const k = d.kpis || {};
    const allSales = (d.salesRows || []).filter(r => coKey === 'Trading Group' || r.company === coKey);
    const allVehicles = (d.vehicleRows || []).filter(v => coKey === 'Trading Group' || !v.company || v.company === coKey);
    const sRows = allSales.slice(0, 14);
    const vRows = allVehicles.slice(0, 10);
    const revTotal = coKey === 'Trading Group' ? Number(k.salesTotal || 0) : allSales.reduce((s, r) => s + Number(r.totalTtc || 0), 0);
    const winHdr = formatStmtWindowHeader(ctx, allSales, 'date');
    const actions25Html = retBtn25Html ? `<div class="rdl-stmt16-actions no-print" style="margin-bottom:10px"><div class="rdl-stmt16-btn-group">${retBtn25Html}</div><div class="rdl-stmt16-btn-group"><button type="button" class="rdl-tb-btn" onclick="window.print()">${ic('printer')} <span>Print Statement</span></button></div></div>` : '';
    return `
      ${sheetHeaderHtml(meta, coKey, `Multi-Book Commercial Sales (N/S/IS/IN), Shacman VIN Fleet & FIFO Stock · ${winHdr}`)}
      ${actions25Html}
      <div class="rdl-doc-top">
        ${companyBlockHtml(coKey)}
        ${metaRowsHtml([
          ['Statement Code', 'Statement 25 · Automotive & Heavy Trading'],
          ['Commercial Revenue', fmtUsd(revTotal, 2)],
          ['Heavy Trucks Delivered', `${fmtNum(k.deliveredUnits || 0, 0)} / ${fmtNum(k.totalUnits || 0, 0)} VINs`],
          ['FIFO Stock Valuation', l25.profit ? fmtUsd(k.stockValuation || 0, 2) : 'Restricted']
        ])}
      </div>
      <div class="rdl-section-hdr">1. Multi-Book Commercial Invoice Register · N / S / IS / IN (سجل دفاتر الفواتير التجارية)</div>
      <table class="rdl-table">
        <thead>
          <tr>
            <th>Invoice #</th>
            <th>Book</th>
            <th>Date</th>
            <th>Entity</th>
            <th>Customer / Dealer</th>
            <th>Description</th>
            <th class="num">Total ($)</th>
            <th class="num">AR Balance ($)</th>
          </tr>
        </thead>
        <tbody>
          ${sRows.map(r => {
            const cDisp = r.customer ? (_rdlResolveRollup('Automotive & Heavy Trading', 'customer', r.customer, ctx.co, r.date || '', r.company || coKey) || r.customer) : '';
            return `
            <tr>
              <td class="mono bold">${esc(r.invNo || r.id)}</td>
              <td class="mono">${esc(r.book)}</td>
              <td class="mono">${esc(r.date)}</td>
              <td>${esc(r.company)}</td>
              <td>${esc(cDisp)}</td>
              <td>${esc(r.description)}</td>
              <td class="num">${fmtUsd(r.totalTtc || 0, 2)}</td>
              <td class="num bold">${l25.books ? fmtUsd(r.balanceUsd || 0, 2) : 'Restricted'}</td>
            </tr>
          `; }).join('')}
        </tbody>
        <tfoot>
          <tr class="rdl-total-row">
            <td colspan="6">Total Commercial Invoice Books (إجمالي دفاتر الفواتير)</td>
            <td class="num">${fmtUsd(sRows.reduce((s, r) => s + Number(r.totalTtc || 0), 0), 2)}</td>
            <td class="num">${l25.books ? fmtUsd(sRows.reduce((s, r) => s + Number(r.balanceUsd || 0), 0), 2) : 'Restricted'}</td>
          </tr>
        </tfoot>
      </table>
      <div class="rdl-section-hdr" style="margin-top:14px;">2. Serialized Heavy Truck & VIN Unit Registry (سجل الشاحنات وأرقام الشاصي VIN)</div>
      <table class="rdl-table">
        <thead>
          <tr>
            <th>VIN / Chassis</th>
            <th>Model</th>
            <th>Customs Declaration</th>
            <th>Buyer / Yard</th>
            <th class="num">Landed Cost ($)</th>
            <th class="num">Sale Price ($)</th>
            <th class="num">Unit Margin ($)</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          ${vRows.map(v => {
            const bDisp = v.buyer ? (_rdlResolveRollup('Automotive & Heavy Trading', 'customer', v.buyer, ctx.co, v.saleDate || v.date || '', v.company || coKey) || v.buyer) : 'Showroom Yard';
            return `
            <tr>
              <td class="mono bold">${esc(v.vin)}</td>
              <td>${esc(v.model)}</td>
              <td class="mono">${esc(v.customsNo)}</td>
              <td>${esc(bDisp)}</td>
              <td class="num">${l25.profit ? fmtUsd(v.landedCostUsd || 0, 2) : 'Restricted'}</td>
              <td class="num">${fmtUsd(v.salePriceUsd || 0, 2)}</td>
              <td class="num bold">${l25.profit ? fmtUsd(v.marginUsd || 0, 2) : 'Restricted'}</td>
              <td>${esc(v.status)}</td>
            </tr>
          `; }).join('')}
        </tbody>
      </table>
      ${(() => {
        const canOrd25 = Boolean(l25 && (l25.expenses || l25.books));
        const canPrt25 = Boolean(l25 && l25.books && l25.partnerSplits);
        const trd25Scope = coKey === 'Korri Auto' ? 'korriauto' : (coKey === 'Shacman' ? 'shacman' : 'industry:Automotive & Heavy Trading');
        const trd25 = (window.MFG_TRADING && typeof window.MFG_TRADING.computeTradingOperations === 'function')
          ? window.MFG_TRADING.computeTradingOperations({ ignoreSearch: true, ignorePeriod: !stmtRange, range: stmtRange, company: trd25Scope })
          : null;
        const ord25 = (trd25 && trd25.confirmedOrderRows) || [];
        const prt25 = canPrt25 ? ((trd25 && trd25.partnerRows) || []) : [];
        const ln25 = canPrt25 ? ((trd25 && trd25.loanSummaryRows) || []) : ((trd25 && trd25.loanSummaryRows) || []).filter(r => !r.is_partner);
        const s25 = (trd25 && trd25.summary) || {};
        const gatePinNo = 3 + (canOrd25 && ord25.length ? 1 : 0) + (canPrt25 && (prt25.length || ln25.length) ? 1 : 0);
        const secOrdHtml = canOrd25 && ord25.length ? `
      <div class="rdl-section-hdr" style="margin-top:14px;">3. Confirmed Unpaid Supplier Orders, Bills & GL 4659 Notes (الطلبات المؤكدة وسندات الموردين)</div>
      <table class="rdl-table">
        <thead>
          <tr>
            <th>Order ID</th>
            <th>Entity</th>
            <th>Obligation Type</th>
            <th>Supplier / Vendor</th>
            <th>GL Account</th>
            <th class="num">Contract ($)</th>
            <th class="num">Paid ($)</th>
            <th class="num">Remaining ($)</th>
          </tr>
        </thead>
        <tbody>
          ${ord25.map(o => `
            <tr>
              <td class="mono bold">${esc(o.id)}</td>
              <td>${esc(o.company)}</td>
              <td>${esc(o.counted_external === false ? `${o.obligation_type} (IC Ref)` : o.obligation_type)}</td>
              <td>${esc(o.counted_external === false && (o.supplier === 'Korri Auto' || o.supplier === 'Shacman') ? `${o.supplier} SAL (Sister)` : o.supplier)}</td>
              <td class="mono">${esc(o.account_code || '4011')}</td>
              <td class="num">${fmtUsd(o.invoiced_usd != null ? o.invoiced_usd : (o.total_usd || 0), 2)}</td>
              <td class="num">${fmtUsd(o.paid_usd || 0, 2)}</td>
              <td class="num bold">${fmtUsd(o.remaining_usd || 0, 2)}</td>
            </tr>
          `).join('')}
        </tbody>
        <tfoot>
          <tr>
            <td colspan="5" class="bold">Total External Orders, Bills & 4659 Notes (Excl. IC Ref${l25.books ? ` · Incl. Borrowed Loans = ${fmtUsd(s25.totalObligationsUsd || 0, 2)}` : ''})</td>
            <td class="num bold">${fmtUsd(ord25.filter(o => o.counted_external !== false).reduce((a, o) => a + Number(o.invoiced_usd != null ? o.invoiced_usd : (o.total_usd || 0)), 0), 2)}</td>
            <td class="num bold">${fmtUsd(ord25.filter(o => o.counted_external !== false).reduce((a, o) => a + Number(o.paid_usd || 0), 0), 2)}</td>
            <td class="num bold">${fmtUsd(Math.round(((s25.confirmedOrdersRemUsd || 0) + (s25.outstandingBillsUsd || 0) + (s25.billNotesUsd || 0)) * 100) / 100, 2)}</td>
          </tr>
        </tfoot>
      </table>` : '';
        const secPrtNo = (canOrd25 && ord25.length) ? 4 : 3;
        const secPrtHtml = canPrt25 && (prt25.length || ln25.length) ? `
      <div class="rdl-section-hdr" style="margin-top:14px;">${secPrtNo}. Shareholders Cap Table (GL 4515 / 1013) &amp; Partner / Sister Loans (حسابات الشركاء والقروض)</div>
      ${prt25.length ? `
      <table class="rdl-table">
        <thead>
          <tr>
            <th>GL Account</th>
            <th>Entity</th>
            <th>Shareholder</th>
            <th class="num">Share %</th>
            <th class="num">Should Invest ($)</th>
            <th class="num">Invested 4515 ($)</th>
            <th class="num">Share Capital 1013 ($)</th>
            <th class="num">Settlement ($)</th>
          </tr>
        </thead>
        <tbody>
          ${prt25.map(p => `
            <tr>
              <td class="mono bold">${esc(p.account_code || '4515')}</td>
              <td>${esc(p.company)}</td>
              <td>${esc(p.shareholder)}</td>
              <td class="num">${Number(p.share_pct || 0).toFixed(1)}%</td>
              <td class="num">${fmtUsd(p.should_pay_usd || 0, 2)}</td>
              <td class="num">${fmtUsd(p.invested_usd || 0, 2)}</td>
              <td class="num">${fmtUsd(p.share_capital_usd || 0, 2)}</td>
              <td class="num bold">${Number(p.settlement_balance_usd || 0) >= 0 ? '+' : '-'}${fmtUsd(Math.abs(Number(p.settlement_balance_usd || 0)), 2)}</td>
            </tr>
          `).join('')}
        </tbody>
        <tfoot>
          <tr>
            <td colspan="4" class="bold">Total Shareholders Capital Invested (GL 4515 Tied $0.00 Diff)</td>
            <td class="num bold">${fmtUsd(prt25.reduce((a, p) => a + Number(p.should_pay_usd || 0), 0), 2)}</td>
            <td class="num bold">${fmtUsd(s25.partnerInvestedUsd || 0, 2)}</td>
            <td class="num bold">${fmtUsd(s25.partnerShareCapUsd || 0, 2)}</td>
            <td class="num bold">${fmtUsd(s25.partnerSettlementAbsUsd || 0, 2)}</td>
          </tr>
        </tfoot>
      </table>` : ''}
      ${ln25.length ? `
      <table class="rdl-table" style="margin-top:8px;">
        <thead>
          <tr>
            <th>Entity</th>
            <th>Direction</th>
            <th>Counterparty</th>
            <th class="num">Principal ($)</th>
            <th class="num">Repaid ($)</th>
            <th class="num">Open Balance ($)</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          ${ln25.map(ln => `
            <tr>
              <td>${esc(ln.company)}</td>
              <td>${esc(ln.direction)}</td>
              <td>${esc(ln.is_sister && (ln.counterparty === 'Shacman' || ln.counterparty === 'Korri Auto') ? `${ln.counterparty} SAL (Sister)` : ln.counterparty)}</td>
              <td class="num">${fmtUsd(ln.principal_usd || 0, 2)}</td>
              <td class="num">${fmtUsd(ln.repaid_usd || 0, 2)}</td>
              <td class="num bold">${fmtUsd(ln.remaining_usd || 0, 2)}</td>
              <td>${esc(ln.status || '')}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>` : ''}` : '';
        return `${secOrdHtml}${secPrtHtml}
      ${renderDomainFieldPackGatePinsHtml('Automotive & Heavy Trading', 'rdlTradingGatePinsSection', `${gatePinNo}. Showroom, Customs & Bonded Yard Gate-Approach Pins`, coKey, ctx)}`;
      })()}
      ${signatureRowHtml('Commercial Director / المدير التجاري', 'Parts & Customs Controller / مراقب المخزون والجمارك')}
      ${sheetFooterHtml(coKey, 1, 1)}
    `;
  }

  function render26RealEstateRegister(meta, ctx) {
    const l26 = _rdlSeatLens(ctx);
    const stmtRange = stmtActiveRange(ctx);
    const d = (window.MFG_REALESTATE && typeof window.MFG_REALESTATE.compute === 'function')
      ? window.MFG_REALESTATE.compute({ company: 'industry:Real Estate & Property', range: stmtRange, ignorePeriod: !stmtRange })
      : { kpis: {}, leases: [], rentInvoices: [] };
    const k = d.kpis || {};
    const coKey = (ctx.co && ['Properties', '4235 Company S.A.L', 'Real Estate Group'].includes(ctx.co)) ? ctx.co : '4235 Company S.A.L';
    const lRows = (d.leases || []).filter(l => coKey === 'Real Estate Group' || l.company === coKey);
    const rRows = (d.rentInvoices || []).filter(r => coKey === 'Real Estate Group' || !r.company || r.company === coKey);
    // Every lease period is listed, and the totals count each lease once: the period in force on the last day of the
    // range (today for a range still running, and today with no range). A rent change no longer adds the old and the
    // new annual rent together, with or without a range (no range used to add every period: owner 2026-11-21).
    const lCounted = l => l.counted !== false;
    const lSum = key => lRows.filter(lCounted).reduce((s, l) => s + Number(l[key] || 0), 0);
    const lHasUncounted = lRows.some(l => !lCounted(l));
    const rentTotal = lSum('annualTtcUsd');
    const winHdr = formatStmtWindowHeader(ctx, rRows, 'date');
    return `
      ${sheetHeaderHtml(meta, coKey, `Official 4235 Company S.A.L Rent Roll & Lease Schedule · ${winHdr}`)}
      <div class="rdl-doc-top">
        ${companyBlockHtml(coKey)}
        ${metaRowsHtml([
          ['Statement Code', 'Statement 26 · Real Estate & Property'],
          ['Contracted Annual Rent', fmtUsd(rentTotal, 2)],
          ['Portfolio Occupancy', `${fmtNum(k.occupiedUnits || 0, 0)} / ${fmtNum(k.totalUnits || 0, 0)} (${fmtNum(k.occupancyPct || 0, 1)}%)`],
          ['Rent Collected vs Open AR', l26.books ? `${fmtUsd(k.collectedUsd || 0, 0)} / ${fmtUsd(k.openArUsd || 0, 0)}` : 'Restricted']
        ])}
      </div>
      <div class="rdl-section-hdr">1. Active Commercial & Residential Lease Roll (جدول عقود الإيجار الفعالة)</div>
      <table class="rdl-table">
        <thead>
          <tr>
            <th>Lease #</th>
            <th>Landlord Entity</th>
            <th>Property & Unit</th>
            <th>Tenant</th>
            <th>Term Window</th>
            <th class="num">Annual Base ($)</th>
            <th class="num">VAT ($)</th>
            <th class="num">Annual Total ($)</th>
          </tr>
        </thead>
        <tbody>
          ${lRows.map(l => {
            const tDisp = l.tenant ? (_rdlResolveRollup('Real Estate & Property', 'customer', l.tenant, ctx.co, l.startDate || '', l.company || coKey) || l.tenant) : '';
            return `
            <tr${lCounted(l) ? '' : ' class="rdl-row-not-counted" data-not-counted="1" style="opacity:.55"'}>
              <td class="mono bold">${esc(l.code)}</td>
              <td>${esc(l.company)}</td>
              <td>${esc(l.property)} · ${esc(l.unitCode)}</td>
              <td>${esc(tDisp)}</td>
              <td class="mono">${esc(l.startDate)} to ${esc(l.endDate)}</td>
              <td class="num">${l26.tax ? fmtUsd(l.annualBaseUsd || 0, 2) : 'Restricted'}</td>
              <td class="num">${l26.tax ? fmtUsd(l.vatUsd || 0, 2) : 'Restricted'}</td>
              <td class="num bold">${fmtUsd(l.annualTtcUsd || 0, 2)}</td>
            </tr>
          `; }).join('')}
        </tbody>
        <tfoot>
          <tr class="rdl-total-row">
            <td colspan="5">Total Contracted Rent Roll (إجمالي عقود الإيجار السنوية)</td>
            <td class="num">${l26.tax ? fmtUsd(lSum('annualBaseUsd'), 2) : 'Restricted'}</td>
            <td class="num">${l26.tax ? fmtUsd(lSum('vatUsd'), 2) : 'Restricted'}</td>
            <td class="num" id="rdlReRentRollTotal">${fmtUsd(lSum('annualTtcUsd'), 2)}</td>
          </tr>
        </tfoot>
      </table>${lHasUncounted ? (stmtRange ? `
      <div class="rdl-note-text">A lease that ended or changed its rent during this period stays listed in grey with its dates. The totals count each lease once, at the rent in force on the last day of the period, or today if the period has not ended.</div>` : `
      <div class="rdl-note-text">A lease that has ended or changed its rent stays listed in grey with its dates. The totals count each lease once, at the rent in force today.</div>`) : ''}
      <div class="rdl-section-hdr" style="margin-top:14px;">2. Official MoF Rent Invoices & Tenant Arrears (فواتير الإيجار الرسمية والذمم)</div>
      <table class="rdl-table">
        <thead>
          <tr>
            <th>Invoice #</th>
            <th>Date</th>
            <th>Tenant</th>
            <th>Unit</th>
            <th class="num">Base Rent ($)</th>
            <th class="num">VAT ($)</th>
            <th class="num">Total ($)</th>
            <th class="num">Balance ($)</th>
          </tr>
        </thead>
        <tbody>
          ${rRows.map(r => {
            const tDisp = r.tenant ? (_rdlResolveRollup('Real Estate & Property', 'customer', r.tenant, ctx.co, r.date || '', r.company || coKey) || r.tenant) : '';
            return `
            <tr>
              <td class="mono bold">${esc(r.invNo)}</td>
              <td class="mono">${esc(r.date)}</td>
              <td>${esc(tDisp)}</td>
              <td class="mono">${esc(r.unitCode)}</td>
              <td class="num">${l26.tax ? fmtUsd(r.baseUsd || 0, 2) : 'Restricted'}</td>
              <td class="num">${l26.tax ? fmtUsd(r.vatUsd || 0, 2) : 'Restricted'}</td>
              <td class="num">${fmtUsd(r.totalTtc || 0, 2)}</td>
              <td class="num bold">${l26.books ? fmtUsd(r.balanceUsd || 0, 2) : 'Restricted'}</td>
            </tr>
          `; }).join('')}
        </tbody>
      </table>
      ${renderDomainFieldPackGatePinsHtml('Real Estate & Property', 'rdlRealEstateGatePinsSection', '3. Leased Property & Deed Handover Gate-Approach Pins', coKey, ctx)}
      ${signatureRowHtml('Property Portfolio Director / مدير العقارات', '4235 S.A.L Legal Signatory / المفوض بالتوقيع')}
      ${sheetFooterHtml(coKey, 1, 1)}
    `;
  }

  function render27InsuranceRegister(meta, ctx) {
    const l27 = _rdlSeatLens(ctx);
    const stmtRange = stmtActiveRange(ctx);
    const d = (window.MFG_INSURANCE && typeof window.MFG_INSURANCE.compute === 'function')
      ? window.MFG_INSURANCE.compute({ range: stmtRange, ignorePeriod: !stmtRange })
      : { kpis: {}, policies: [], claims: [], carrierMatrix: [] };
    const k = d.kpis || {};
    const pRows = _rdlRollupInsurancePolicies(d.policies, ctx.co);
    const cRows = _rdlRollupCarrierMatrix(d.carrierMatrix, ctx.co, d.policies, pRows);
    const coKey = 'Insurance Company';
    const winHdr = formatStmtWindowHeader(ctx);
    return `
      ${sheetHeaderHtml(meta, coKey, `Gross Written Premium (GWP), Brokerage Commission & Carrier Statement Recon · ${winHdr}`)}
      <div class="rdl-doc-top">
        ${companyBlockHtml(coKey)}
        ${metaRowsHtml([
          ['Statement Code', 'Statement 27 · Insurance & Brokerage'],
          ['Gross Written Premium (GWP)', fmtUsd(k.gwpTotal || 0, 2)],
          ['Brokerage Commission Earned', l27.profit ? `${fmtUsd(k.commTotal || 0, 2)} (${fmtNum(k.avgCommYield || 0, 1)}%)` : 'Restricted'],
          ['Net Carrier Payable', l27.books ? fmtUsd(k.carrierPayableUsd || 0, 2) : 'Restricted']
        ])}
      </div>
      <div class="rdl-section-hdr">1. Active Policy Schedule & 30/60/90-Day Renewal Pipeline (جدول البوالص والتجديدات)</div>
      <table class="rdl-table">
        <thead>
          <tr>
            <th>Policy #</th>
            <th>Insured Client</th>
            <th>Carrier / Underwriter</th>
            <th>Line</th>
            <th>Expiry</th>
            <th class="num">GWP ($)</th>
            <th class="num">Broker Comm ($)</th>
            <th class="num">Unpaid Prem ($)</th>
          </tr>
        </thead>
        <tbody>
          ${pRows.map(p => `
            <tr>
              <td class="mono bold">${esc(p.policyNo)}</td>
              <td>${esc(p.insured)}</td>
              <td>${esc(p.carrier)}</td>
              <td>${esc(p.line)}</td>
              <td class="mono">${esc(p.endDate || '-')}${Number.isFinite(Number(p.daysToExpiry)) ? ` (${Number(p.daysToExpiry)}d)` : ''}</td>
              <td class="num">${fmtUsd(p.gwpUsd || 0, 2)}</td>
              <td class="num">${l27.profit ? fmtUsd(p.commUsd || 0, 2) : 'Restricted'}</td>
              <td class="num bold">${l27.books ? fmtUsd(p.clientBalanceUsd || 0, 2) : 'Restricted'}</td>
            </tr>
          `).join('')}
        </tbody>
        <tfoot>
          <tr class="rdl-total-row">
            <td colspan="5">Total Policy Schedule (إجمالي جدول البوالص)</td>
            <td class="num">${fmtUsd(pRows.reduce((s, p) => s + Number(p.gwpUsd || 0), 0), 2)}</td>
            <td class="num">${l27.profit ? fmtUsd(pRows.reduce((s, p) => s + Number(p.commUsd || 0), 0), 2) : 'Restricted'}</td>
            <td class="num">${l27.books ? fmtUsd(pRows.reduce((s, p) => s + Number(p.clientBalanceUsd || 0), 0), 2) : 'Restricted'}</td>
          </tr>
        </tfoot>
      </table>
      <div class="rdl-section-hdr" style="margin-top:14px;">2. Underwriter Carrier Bordereau Reconciliation (مطابقة حسابات شركات التأمين)</div>
      <table class="rdl-table">
        <thead>
          <tr>
            <th>Carrier / Underwriter</th>
            <th class="num">Policies</th>
            <th class="num">Gross Written Prem ($)</th>
            <th class="num">Brokerage Comm ($)</th>
            <th class="num">Net Carrier Payable ($)</th>
            <th class="num">Remitted ($)</th>
            <th class="num">Balance Due ($)</th>
          </tr>
        </thead>
        <tbody>
          ${cRows.map(c => `
            <tr>
              <td class="bold">${esc(c.carrier)}</td>
              <td class="num">${fmtNum(c.policies || 0, 0)}</td>
              <td class="num">${fmtUsd(c.gwpUsd || 0, 2)}</td>
              <td class="num">${l27.profit ? fmtUsd(c.commUsd || 0, 2) : 'Restricted'}</td>
              <td class="num">${l27.books ? fmtUsd(c.netPayableUsd || 0, 2) : 'Restricted'}</td>
              <td class="num">${l27.books ? fmtUsd(c.remittedUsd || 0, 2) : 'Restricted'}</td>
              <td class="num bold">${l27.books ? fmtUsd(c.balanceDueUsd || 0, 2) : 'Restricted'}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
      ${renderDomainFieldPackGatePinsHtml('Insurance & Brokerage', 'rdlInsuranceGatePinsSection', '3. Insured Risk Survey & Inspection Gate-Approach Pins', coKey, ctx)}
      ${signatureRowHtml('Principal Insurance Broker / الوسيط التأميني المعتمد', 'Carrier Accounting Recon / محاسبة شركات التأمين')}
      ${sheetFooterHtml(coKey, 1, 1)}
    `;
  }

  function _isBordereauPayrollAmtAllowed(state) {
    const st = state || (typeof window !== 'undefined' && window.MFG_ENTERPRISE && window.MFG_ENTERPRISE.STATE) || null;
    if (st && st.authed === false) return false;
    if (typeof window === 'undefined' || typeof window.__mfgCanViewPayrollDollarAmounts !== 'function') return false;
    if (!window.__mfgCanViewPayrollDollarAmounts()) return false;
    const E = window.MFG_ENTERPRISE || null;
    if (E && typeof E.canViewPayrollDollarAmounts === 'function' && !E.canViewPayrollDollarAmounts()) return false;
    return true;
  }

  function _resolveBordereauEntityPool(ind, co, state, dAllowedCos, hasEmptyAllowedCos) {
    const entitiesByInd = {
      'Manufacturing': ['WTC', 'BBConstruction', 'Lions Transport'],
      'Holding & Treasury': ['Bdeir Holding'],
      'Hospitality & Resorts': ['Blanca', 'La Una', 'Palms', 'Voile', 'Platinum'],
      'Automotive & Heavy Trading': ['Korri Auto', 'Shacman'],
      'Real Estate & Property': ['Properties', '4235 Company S.A.L'],
      'Insurance & Brokerage': ['Insurance Company']
    };
    const effInd = ind || getRdlIndustryForCo(co) || 'Manufacturing';
    const globalSt = (typeof window !== 'undefined' && window.MFG_ENTERPRISE && window.MFG_ENTERPRISE.STATE) || null;
    if ((state && state.authed === false)
      || (!state && globalSt && globalSt.authed === false)
      || hasEmptyAllowedCos
      || (state && Array.isArray(state.allowedCompanyNames) && state.allowedCompanyNames.length === 0)
      || (Array.isArray(dAllowedCos) && dAllowedCos.length === 0)) {
      return { pool: [], locked: true, ind: effInd };
    }
    const indPool = entitiesByInd[effInd]
      || (co && co !== 'ALL' && !RDL_GROUP_COMPANIES[co] && CO_LEGAL[co] ? [co] : ['WTC', 'BBConstruction', 'Lions Transport']);
    let seatAllowed = null;
    if (state && Array.isArray(state.allowedCompanyNames)) {
      seatAllowed = state.allowedCompanyNames;
    } else if (Array.isArray(dAllowedCos)) {
      seatAllowed = dAllowedCos;
    } else if ((!state || state.allowedCompanyNames === undefined)
      && typeof window !== 'undefined' && window.MFG_ENTERPRISE
      && typeof window.MFG_ENTERPRISE.allowedCompanyNames === 'function'
      && (!state || state.authed !== false)) {
      const fnList = window.MFG_ENTERPRISE.allowedCompanyNames();
      if (Array.isArray(fnList)) seatAllowed = fnList;
    }
    if (seatAllowed !== null) {
      const allowLower = seatAllowed.map(x => String(x || '').trim().toLowerCase()).filter(Boolean);
      const pool = indPool.filter(name => allowLower.includes(name.toLowerCase()));
      return { pool, locked: pool.length === 0, ind: effInd };
    }
    return { pool: indPool.slice(), locked: indPool.length === 0, ind: effInd };
  }

  function _bordereauPeriodRange(yearStr, periodStr) {
    const y = /^\d{4}$/.test(String(yearStr || '')) ? String(yearStr) : String(new Date().getUTCFullYear());
    const rawP = String(periodStr || 'annual').trim().toUpperCase();
    const map = {
      Q1: { period: 'Q1', labelEn: `Q1 ${y} (Jan - Mar)`, labelFr: `T1 ${y} (Janv. - Mars)`, labelAr: `الربع الأول ${y} (ك2 - آذار)`, start: `${y}-01-01`, end: `${y}-03-31`, mFrom: 1, mTo: 3 },
      Q2: { period: 'Q2', labelEn: `Q2 ${y} (Apr - Jun)`, labelFr: `T2 ${y} (Avr. - Juin)`, labelAr: `الربع الثاني ${y} (نيسان - حزيران)`, start: `${y}-04-01`, end: `${y}-06-30`, mFrom: 4, mTo: 6 },
      Q3: { period: 'Q3', labelEn: `Q3 ${y} (Jul - Sep)`, labelFr: `T3 ${y} (Juil. - Sept.)`, labelAr: `الربع الثالث ${y} (تموز - أيلول)`, start: `${y}-07-01`, end: `${y}-09-30`, mFrom: 7, mTo: 9 },
      Q4: { period: 'Q4', labelEn: `Q4 ${y} (Oct - Dec)`, labelFr: `T4 ${y} (Oct. - Déc.)`, labelAr: `الربع الرابع ${y} (ت1 - ك1)`, start: `${y}-10-01`, end: `${y}-12-31`, mFrom: 10, mTo: 12 }
    };
    return map[rawP] || { period: 'annual', labelEn: `Annual ${y} (Jan - Dec)`, labelFr: `Annuel ${y} (Janv. - Déc.)`, labelAr: `سنوي ${y} (ك2 - ك1)`, start: `${y}-01-01`, end: `${y}-12-31`, mFrom: 1, mTo: 12 };
  }

  function _collectBordereauYears(ctx, targetCo) {
    const recs = (ctx && ctx.recs) || (ctx && ctx.seed && ctx.seed.records) || {};
    const yrs = new Set([String(new Date().getUTCFullYear())]);
    const coLower = String(targetCo || '').toLowerCase();
    const matchTarget = r => !coLower || String(r.company || r.co || '').toLowerCase() === coLower;
    (recs.salaries || []).forEach(r => {
      if (!r || r.voided || r.archived || !matchTarget(r)) return;
      const m = /^(\d{4})-/.exec(String(r.rep_date || r.date || ''));
      if (m) yrs.add(m[1]);
    });
    (recs.employments || []).forEach(e => {
      if (!e || e.voided || e.archived || !matchTarget(e)) return;
      [e.start_date, e.end_date, e.date].forEach(d => {
        const m = /^(\d{4})-/.exec(String(d || ''));
        if (m) yrs.add(m[1]);
      });
    });
    return Array.from(yrs).filter(y => Number(y) >= 2000 && Number(y) <= 2099).sort((a, b) => Number(b) - Number(a));
  }

  function _addOverlappingMonths(monthSet, yearNum, mFrom, mTo, startIso, endIso) {
    const s = startIso && /^\d{4}-\d{2}-\d{2}/.test(startIso) ? startIso.slice(0, 10) : '0000-01-01';
    const e = endIso && /^\d{4}-\d{2}-\d{2}/.test(endIso) ? endIso.slice(0, 10) : '9999-12-31';
    for (let m = mFrom; m <= mTo; m++) {
      const mm = String(m).padStart(2, '0');
      const lastDay = new Date(Date.UTC(yearNum, m, 0)).getUTCDate();
      const mStart = `${yearNum}-${mm}-01`;
      const mEnd = `${yearNum}-${mm}-${String(lastDay).padStart(2, '0')}`;
      if (s <= mEnd && e >= mStart) monthSet.add(`${yearNum}-${mm}`);
    }
  }

  function computeCnssNominalBordereau(ctx, paramsOverride) {
    const safeCtx = ctx || {};
    const recs = safeCtx.recs || (safeCtx.seed && safeCtx.seed.records) || {};
    const p = Object.assign({}, (safeCtx.rdl && safeCtx.rdl.params) || {}, paramsOverride || {});
    const scope = _resolveBordereauEntityPool(safeCtx.ind, safeCtx.co, safeCtx.state, safeCtx.allowedCos, safeCtx.hasEmptyAllowedCos);
    const canViewPayrollAmt = _isBordereauPayrollAmtAllowed(safeCtx.state);
    const wantedCo = String(p.hrBordereauCo || '').trim();
    const matchedWanted = scope.pool.find(c => c.toLowerCase() === wantedCo.toLowerCase());
    const matchedCtxCo = (safeCtx.co && safeCtx.co !== 'ALL')
      ? scope.pool.find(c => c.toLowerCase() === String(safeCtx.co).toLowerCase())
      : '';
    const targetCo = matchedWanted || matchedCtxCo || scope.pool[0] || '';
    const years = _collectBordereauYears(safeCtx, targetCo || scope.pool[0] || '');
    const year = /^\d{4}$/.test(String(p.hrBordereauYear || '')) ? String(p.hrBordereauYear) : (years[0] || String(new Date().getUTCFullYear()));
    const pr = _bordereauPeriodRange(year, p.hrBordereauPeriod);
    if (scope.locked || !targetCo) {
      return {
        locked: true,
        coKey: '',
        coPool: scope.pool,
        legal: CO_ALL,
        year,
        years,
        period: pr.period,
        periodInfo: pr,
        canViewPayrollAmt,
        restricted: !canViewPayrollAmt,
        rows: [],
        totals: { headcount: 0, activeNssf: 0, missingIdentityCount: 0, totalMonthsWorked: 0, monthlyContractUsd: null, periodDeclaredUsd: null }
      };
    }

    const officialOnly = Boolean(safeCtx.officialScope || (safeCtx.state && safeCtx.state._officialScopeActive));
    const isMfgAll = !safeCtx.co || safeCtx.co === 'ALL';
    const seedGuard = r => !(isMfgAll && r._multiIndustrySeed);
    const offPred = (r, tk) => !officialOnly || !safeCtx.state || typeof safeCtx.state.isOfficialRecord !== 'function' || safeCtx.state.isOfficialRecord(r, tk);
    const recOk = (r, tk) => r && !r.voided && !r.archived && seedGuard(r) && (!officialOnly || !r._isSeed) && offPred(r, tk);
    const normNm = s => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();
    const targetLower = targetCo.toLowerCase();
    const coEq = c => String(c || '').trim().toLowerCase() === targetLower;
    const fxDefault = Number((safeCtx.seed && safeCtx.seed.fx_rate) || 89500) || 89500;

    const allStaff = (recs.staff_members || []).filter(s => recOk(s, 'staff_members'));
    const staffById = new Map();
    const staffByNameCo = new Map();
    const staffByNameAny = new Map();
    allStaff.forEach(s => {
      if (s.id != null && String(s.id).trim()) staffById.set(String(s.id), s);
      const nk = normNm(s.name || s.staff || '');
      if (!nk) return;
      if (s.company) {
        const keyCo = `${nk}::${String(s.company).trim().toLowerCase()}`;
        if (!staffByNameCo.has(keyCo)) staffByNameCo.set(keyCo, s);
      }
      if (!staffByNameAny.has(nk)) staffByNameAny.set(nk, s);
    });
    const lookupStaff = (staffId, name) => {
      if (staffId != null && staffById.has(String(staffId))) return staffById.get(String(staffId));
      const nk = normNm(name);
      if (!nk) return null;
      return staffByNameCo.get(`${nk}::${targetLower}`) || staffByNameAny.get(nk) || null;
    };

    const workerMap = new Map();
    const ensureWorker = (staffId, name, empHint) => {
      const st = lookupStaff(staffId, name);
      const canonId = st && st.id != null ? String(st.id) : (staffId != null && String(staffId).trim() ? String(staffId) : '');
      const dispName = String((st && (st.name || st.staff)) || name || (empHint && empHint.staff) || '').trim();
      const mapKey = canonId ? `id:${canonId}` : `nm:${normNm(dispName)}`;
      if (!workerMap.has(mapKey)) {
        workerMap.set(mapKey, {
          key: mapKey,
          staff: st || {},
          name: dispName,
          role: String((empHint && empHint.role) || (st && st.role) || '').trim(),
          empIds: new Set(),
          startIso: '',
          endIso: '',
          hasOpenContract: false,
          sawEndedStatus: false,
          monthlyContractUsd: 0,
          periodDeclaredUsd: 0,
          activeMonthSet: new Set(),
          hasEmploymentOverlap: false
        });
      }
      const w = workerMap.get(mapKey);
      if (st && (!w.staff || !w.staff.id)) w.staff = st;
      if (empHint && empHint.role && !w.role) w.role = String(empHint.role).trim();
      return w;
    };

    const empRows = (recs.employments || []).filter(e => recOk(e, 'employments') && coEq(e.company || e.co));
    empRows.forEach(e => {
      const isEndedStatus = /^(ended|closed|terminated|inactive|cancelled|resigned)$/i.test(String(e.status || e.contract_status || '').trim());
      const eStart = String(e.start_date || e.date || '').slice(0, 10);
      let eEnd = String(e.end_date || '').slice(0, 10);
      const effStart = /^\d{4}-\d{2}-\d{2}$/.test(eStart) ? eStart : '0000-01-01';
      let effEnd = /^\d{4}-\d{2}-\d{2}$/.test(eEnd) ? eEnd : '';
      if (!effEnd) {
        if (isEndedStatus) {
          const fallbackEnd = String(e.closed_at || e.modified_at || e.date || '').slice(0, 10);
          const closedAnchor = /^\d{4}-\d{2}-\d{2}$/.test(fallbackEnd)
            ? fallbackEnd
            : (effStart !== '0000-01-01' ? effStart : '0000-01-01');
          effEnd = closedAnchor < effStart ? effStart : closedAnchor;
          eEnd = effEnd;
        } else {
          effEnd = '9999-12-31';
        }
      }
      if (effStart > pr.end || effEnd < pr.start) return;
      const w = ensureWorker(e.enrolled_staff_id || e.staff_id, e.staff || e.name, e);
      w.hasEmploymentOverlap = true;
      if (e.id != null) w.empIds.add(String(e.id));
      const isPendSal = Boolean(e.salary_pending);
      const eFx = Number(e.fx_rate || fxDefault) || fxDefault;
      const rawBaseUsd = isPendSal ? 0 : (Number(e.salary_usd != null ? e.salary_usd : (e.monthly_salary_usd != null ? e.monthly_salary_usd : 0)) || 0);
      const rawLbpUsd = isPendSal ? 0 : ((Number(e.salary_lbp || 0) || 0) / eFx);
      const wDays = Number(e.working_days || 26) || 26;
      const dailyUsd = isPendSal ? 0 : ((!rawBaseUsd && !rawLbpUsd && Number(e.daily_rate || 0) > 0) ? (Number(e.daily_rate || 0) * wDays) : 0);
      const reimbUsd = isPendSal ? 0 : (Number(e.reimbursement || 0) || 0);
      const pkg = rawBaseUsd + rawLbpUsd + dailyUsd + reimbUsd;
      if (pkg > w.monthlyContractUsd) w.monthlyContractUsd = pkg;
      if (/^\d{4}-\d{2}-\d{2}$/.test(eStart) && (!w.startIso || eStart < w.startIso)) w.startIso = eStart;
      if (!isEndedStatus && !/^\d{4}-\d{2}-\d{2}$/.test(eEnd)) {
        w.hasOpenContract = true;
      } else {
        if (isEndedStatus) w.sawEndedStatus = true;
        if (/^\d{4}-\d{2}-\d{2}$/.test(eEnd) && (!w.endIso || eEnd > w.endIso)) w.endIso = eEnd;
      }
      _addOverlappingMonths(w.activeMonthSet, Number(year), pr.mFrom, pr.mTo, effStart, effEnd);
    });

    const salRows = (recs.salaries || []).filter(s => recOk(s, 'salaries') && coEq(s.company || s.co));
    salRows.forEach(s => {
      const d = rowDate(s, safeCtx.basis);
      if (!inWindow(d, pr.start, pr.end)) return;
      const w = ensureWorker(s.staff_id, s.staff || s.name, s);
      const usdPart = Number(s.usd_amount != null ? s.usd_amount : (s.amount_usd != null ? s.amount_usd : (s.amount != null ? s.amount : 0))) || 0;
      const lbpFx = Number(s.fx_rate || fxDefault) || fxDefault;
      const lbpPart = s.lbp_amount ? (Number(s.lbp_amount) / lbpFx) : 0;
      w.periodDeclaredUsd += usdPart + lbpPart;
      if (/^\d{4}-\d{2}/.test(d)) w.activeMonthSet.add(d.slice(0, 7));
    });

    const rows = Array.from(workerMap.values()).map(w => {
      const st = w.staff || {};
      const nssfNo = String(st.nssf_no || '').trim();
      const fatherName = String(st.father_name || '').trim();
      const fatherNameAr = String(st.father_name_ar || '').trim();
      const motherName = String(st.mother_name || '').trim();
      const motherNameAr = String(st.mother_name_ar || '').trim();
      const dob = /^\d{4}-\d{2}-\d{2}/.test(String(st.dob || '')) ? String(st.dob).slice(0, 10) : '';
      const nationality = String(st.nationality || '').trim();
      const reference = String(st.reference || '').trim();
      const monthsActive = w.activeMonthSet.size;
      const missingFields = [];
      if (!nssfNo) missingFields.push('NSSF No.');
      if (!fatherName && !fatherNameAr) missingFields.push('Father Name');
      if (!motherName && !motherNameAr) missingFields.push('Mother Name');
      if (!dob) missingFields.push('DOB');
      const endDisplay = w.hasOpenContract ? '' : w.endIso;
      const contractEnded = Boolean(!w.hasOpenContract && (w.endIso || w.sawEndedStatus));
      return {
        staffId: st.id != null ? String(st.id) : '',
        name: w.name || '-',
        nameAr: String(st.full_name_ar || st.name_ar || '').trim(),
        fatherName,
        fatherNameAr,
        motherName,
        motherNameAr,
        dob,
        nationality,
        reference,
        nssfNo,
        role: w.role || String(st.role || '').trim(),
        startDate: w.startIso || '',
        endDate: endDisplay,
        contractEnded,
        monthsActive,
        monthlyContractUsd: canViewPayrollAmt ? Math.round(w.monthlyContractUsd * 100) / 100 : null,
        periodDeclaredUsd: canViewPayrollAmt ? Math.round(w.periodDeclaredUsd * 100) / 100 : null,
        missingFields
      };
    }).sort((a, b) => a.name.localeCompare(b.name));

    const totals = {
      headcount: rows.length,
      activeNssf: rows.filter(r => Boolean(r.nssfNo)).length,
      missingIdentityCount: rows.filter(r => r.missingFields.length > 0).length,
      totalMonthsWorked: rows.reduce((s, r) => s + (r.monthsActive || 0), 0),
      monthlyContractUsd: canViewPayrollAmt ? Math.round(rows.reduce((s, r) => s + Number(r.monthlyContractUsd || 0), 0) * 100) / 100 : null,
      periodDeclaredUsd: canViewPayrollAmt ? Math.round(rows.reduce((s, r) => s + Number(r.periodDeclaredUsd || 0), 0) * 100) / 100 : null
    };

    return {
      locked: false,
      coKey: targetCo,
      coPool: scope.pool,
      legal: CO_LEGAL[targetCo] || CO_ALL,
      year,
      years,
      period: pr.period,
      periodInfo: pr,
      canViewPayrollAmt,
      restricted: !canViewPayrollAmt,
      rows,
      totals
    };
  }

  function buildCnssBordereauCsv(bordereauData, opts) {
    const b = bordereauData || {};
    const allowDollars = Boolean(!b.restricted && _isBordereauPayrollAmtAllowed(opts && opts.state) && (!opts || opts.canViewPayrollAmt !== false));
    const safeCell = val => {
      let s = String(val == null ? '' : val).replace(/\r?\n/g, ' ');
      if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
      return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const fmtAmtCell = v => (!allowDollars ? 'Restricted' : (v == null ? '0.00' : Number(v || 0).toFixed(2)));
    const headers = [
      'Entity', 'CNSS Employer No.', 'Year', 'Period',
      'NSSF No.', 'Full Name', 'Arabic Name', 'Father Name', 'Mother Name',
      'Date of Birth', 'Nationality', 'ID / Residency Ref', 'Role',
      'Start Date', 'End Date', 'Months Worked',
      'Monthly Contract (USD)', 'Period Declared Paid (USD)', 'Identity Readiness'
    ];
    const lines = [headers.map(safeCell).join(',')];
    const legal = b.legal || {};
    const empNo = legal.cnssEmployer || legal.nssf || legal.mof || '';
    (b.rows || []).forEach(r => {
      const readiness = (r.missingFields && r.missingFields.length) ? `Missing: ${r.missingFields.join('; ')}` : 'Ready';
      const endCsv = r.endDate || (r.contractEnded ? 'Ended' : 'Active');
      lines.push([
        b.coKey || '', empNo, b.year || '', b.period || 'annual',
        r.nssfNo || '', r.name || '', r.nameAr || '', r.fatherName || r.fatherNameAr || '', r.motherName || r.motherNameAr || '',
        r.dob || '', r.nationality || '', r.reference || '', r.role || '',
        r.startDate || '', endCsv, String(r.monthsActive || 0),
        fmtAmtCell(r.monthlyContractUsd), fmtAmtCell(r.periodDeclaredUsd), readiness
      ].map(safeCell).join(','));
    });
    return lines.join('\n');
  }

  function exportCnssBordereauCsv(ctx) {
    const data = computeCnssNominalBordereau(ctx);
    const csv = buildCnssBordereauCsv(data, { state: ctx && ctx.state, canViewPayrollAmt: data.canViewPayrollAmt });
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const safeCo = String(data.coKey || 'locked').replace(/[^a-z0-9_-]+/gi, '_').toLowerCase();
    a.download = `cnss_r3_bordereau_${safeCo}_${data.year || 'all'}_${String(data.period || 'annual').toLowerCase()}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function render28HrBordereauHtml(meta, ctx, lang) {
    const b = computeCnssNominalBordereau(ctx);
    const uiLangRaw = (typeof window !== 'undefined' && window.MFG_I18N && typeof window.MFG_I18N.getLang === 'function')
      ? String(window.MFG_I18N.getLang() || 'en').toLowerCase()
      : 'en';
    const effLang = (lang === 'ar' || lang === 'fr')
      ? lang
      : ((uiLangRaw === 'ar' || uiLangRaw === 'fr') ? uiLangRaw : 'bi');
    const showAr = effLang === 'bi' || effLang === 'ar';
    const showFr = effLang === 'bi' || effLang === 'fr';
    const docDir = effLang === 'ar' ? 'rtl' : 'ltr';
    const tr = (frTxt, arTxt, biTxt) => (effLang === 'ar' ? arTxt : (effLang === 'fr' ? frTxt : (biTxt != null ? biTxt : `${frTxt} / ${arTxt}`)));
    const fmtDmy = iso => {
      const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || '').trim());
      return m ? `${m[3]}/${m[2]}/${m[1]}` : (String(iso || '').trim() || '-');
    };
    const fmtMoney = v => (b.canViewPayrollAmt ? fmtUsd(Number(v || 0), 2) : tr('Confidentiel (Restreint)', 'مقيد حسب الصلاحية', 'Confidentiel / مقيد حسب الصلاحية'));
    const localizeMissing = f => {
      if (f === 'NSSF No.') return tr('N° CNSS', 'رقم الضمان');
      if (f === 'Father Name') return tr('Nom du père', 'اسم الأب', 'Père / الأب');
      if (f === 'Mother Name') return tr('Nom de la mère', 'اسم الأم', 'Mère / الأم');
      if (f === 'DOB') return tr('Date naiss.', 'تاريخ الولادة', 'Date naiss. / الولادة');
      return f;
    };
    if (b.locked) {
      return `
        <div class="hr-pack-doc hr-pack-locked" id="hrPackBordereauDoc" data-no-i18n="1" data-bordereau-lang="${esc(effLang)}" dir="${docDir}">
          <div class="rdl-alert">${esc(tr(
            'Aucune entité juridique autorisée pour le bordereau CNSS R3 selon vos droits d’accès.',
            'لا توجد شركة أو كيان قانوني متاح لبيان الضمان الاجتماعي R3 ضمن صلاحيات هذا المستخدم.'
          ))}</div>
        </div>
      `;
    }
    const L = b.legal || CO_ALL;
    const titleFr = `Bordereau Nominatif Annuel / Trimestriel CNSS (Modèle R3)`;
    const titleAr = `البيان الاسمي السنوي / الفصلي للصندوق الوطني للضمان الاجتماعي (نموذج R3)`;
    const coHeading = effLang === 'ar'
      ? (L.ar || L.legal || b.coKey)
      : (effLang === 'fr'
        ? (L.legal || L.short || b.coKey)
        : `${L.legal || L.short || b.coKey}${L.ar ? ' · ' + L.ar : ''}`);
    const subHeading = effLang === 'ar'
      ? titleAr
      : (effLang === 'fr' ? titleFr : `${titleFr} · ${titleAr}`);
    const periodText = effLang === 'ar' ? b.periodInfo.labelAr : (effLang === 'fr' ? b.periodInfo.labelFr : `${b.periodInfo.labelFr} · ${b.periodInfo.labelAr}`);
    const rowsHtml = b.rows.length
      ? b.rows.map((r, idx) => {
          const miss = r.missingFields && r.missingFields.length
            ? `<span class="badge badge-warn">${esc(r.missingFields.map(localizeMissing).join(' · '))}</span>`
            : `<span class="badge badge-ok">${esc(tr('Prêt', 'جاهز'))}</span>`;
          const fatherCell = esc(r.fatherNameAr && showAr && showFr && r.fatherName ? `${r.fatherName} / ${r.fatherNameAr}` : (effLang === 'ar' ? (r.fatherNameAr || r.fatherName || '-') : (r.fatherName || r.fatherNameAr || '-')));
          const motherCell = esc(r.motherNameAr && showAr && showFr && r.motherName ? `${r.motherName} / ${r.motherNameAr}` : (effLang === 'ar' ? (r.motherNameAr || r.motherName || '-') : (r.motherName || r.motherNameAr || '-')));
          const nameCell = effLang === 'ar'
            ? `<b>${esc(r.nameAr || r.name)}</b>${r.nameAr && r.name && r.nameAr !== r.name ? `<div class="muted" dir="ltr">${esc(r.name)}</div>` : ''}`
            : `<b>${esc(r.name)}</b>${showAr && r.nameAr ? `<div class="muted" dir="rtl">${esc(r.nameAr)}</div>` : ''}`;
          const endCell = r.endDate
            ? fmtDmy(r.endDate)
            : esc(r.contractEnded ? tr('Clôturé', 'منتهٍ') : tr('Actif', 'مستمر'));
          return `
            <tr>
              <td class="num">${idx + 1}</td>
              <td class="mono">${esc(r.nssfNo || tr('En attente', 'قيد التسجيل'))}</td>
              <td>${nameCell}</td>
              <td>${fatherCell}</td>
              <td>${motherCell}</td>
              <td>${fmtDmy(r.dob)}</td>
              <td>${esc(r.nationality || '-')}</td>
              <td>${esc(r.role || '-')}</td>
              <td>${fmtDmy(r.startDate)}</td>
              <td>${endCell}</td>
              <td class="num">${fmtNum(r.monthsActive, 0)}</td>
              <td class="num">${esc(fmtMoney(r.monthlyContractUsd))}</td>
              <td class="num">${esc(fmtMoney(r.periodDeclaredUsd))}</td>
              <td>${miss}</td>
            </tr>
          `;
        }).join('')
      : `<tr><td colspan="14" class="empty">${esc(tr(
          `Aucun contrat actif ni déclaration salariale pour ${b.coKey} (${b.periodInfo.labelFr}).`,
          `لم يتم العثور على عقود أو تصاريح رواتب لشركة ${b.coKey} (${b.periodInfo.labelAr}).`
        ))}</td></tr>`;

    return `
      <div class="hr-pack-doc hr-bordereau-doc" id="hrPackBordereauDoc" data-no-i18n="1" data-bordereau-co="${esc(b.coKey)}" data-bordereau-year="${esc(b.year)}" data-bordereau-period="${esc(b.period)}" data-bordereau-lang="${esc(effLang)}" dir="${docDir}">
        <div class="hr-pack-letterhead">
          <div class="hr-pack-lh-main">
            <h2>${esc(b.coKey)} · ${esc(coHeading)}</h2>
            <p class="hr-pack-lh-sub">${esc(subHeading)}</p>
          </div>
          <div class="hr-pack-lh-meta">
            <div><span>${esc(tr('Période :', 'الفترة:', 'Période / الفترة :'))}</span> <b>${esc(periodText)}</b></div>
            <div><span>${esc(tr('N° Employeur CNSS :', 'رقم المشترك بالضمان:', 'N° Employeur CNSS / رقم المشترك :'))}</span> <b>${esc(L.cnssEmployer || L.nssf || tr('À compléter', 'قيد المتابعة'))}</b></div>
            <div><span>${esc(tr('N° Fiscal / MOF :', 'الرقم المالي:', 'N° Fiscal / الرقم المالي :'))}</span> <b>${esc(L.mof || tr('À compléter', 'قيد المتابعة'))}</b></div>
          </div>
        </div>
        <div class="hr-bordereau-kpis">
          <div class="hr-bord-kpi"><span class="hr-bord-k">${esc(tr('Effectif déclaré', 'العدد المصرّح به'))}</span><b class="hr-bord-v">${fmtNum(b.totals.headcount, 0)}</b></div>
          <div class="hr-bord-kpi"><span class="hr-bord-k">${esc(tr('Immatriculés CNSS', 'المسجلون بالضمان'))}</span><b class="hr-bord-v">${fmtNum(b.totals.activeNssf, 0)}</b></div>
          <div class="hr-bord-kpi"><span class="hr-bord-k">${esc(tr('Identité incomplète', 'بيانات هوية ناقصة'))}</span><b class="hr-bord-v ${b.totals.missingIdentityCount > 0 ? 'is-warn' : ''}">${fmtNum(b.totals.missingIdentityCount, 0)}</b></div>
          <div class="hr-bord-kpi"><span class="hr-bord-k">${esc(tr('Masse mensuelle', 'مجموع الأساسي الشهري'))}</span><b class="hr-bord-v">${esc(fmtMoney(b.totals.monthlyContractUsd))}</b></div>
          <div class="hr-bord-kpi"><span class="hr-bord-k">${esc(tr('Total déclaré (période)', 'المصرّح به للفترة'))}</span><b class="hr-bord-v">${esc(fmtMoney(b.totals.periodDeclaredUsd))}</b></div>
        </div>
        <div class="rdl-table-wrap">
          <table class="rdl-table hr-bordereau-table" id="hrPackBordereauTable">
            <thead>
              <tr>
                <th>#</th>
                <th>${esc(tr('N° CNSS', 'رقم الضمان'))}</th>
                <th>${esc(tr('Nom complet', 'اسم الأجير'))}</th>
                <th>${esc(tr('Père', 'اسم الأب', 'Père / الأب'))}</th>
                <th>${esc(tr('Mère', 'اسم الأم', 'Mère / الأم'))}</th>
                <th>${esc(tr('Date naiss.', 'تاريخ الولادة', 'Naissance / الولادة'))}</th>
                <th>${esc(tr('Nationalité', 'الجنسية'))}</th>
                <th>${esc(tr('Poste', 'الوظيفة'))}</th>
                <th>${esc(tr('Date d’entrée', 'تاريخ البدء', 'Entrée / البدء'))}</th>
                <th>${esc(tr('Date de sortie', 'تاريخ الانتهاء', 'Sortie / الانتهاء'))}</th>
                <th class="num">${esc(tr('Mois', 'الأشهر'))}</th>
                <th class="num">${esc(tr('Base mensuelle', 'الأجر الشهري'))}</th>
                <th class="num">${esc(tr('Déclaré période', 'المصرّح للفترة', 'Déclaré / المصرّح'))}</th>
                <th>${esc(tr('Conformité R3', 'جاهزية R3'))}</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
            <tfoot>
              <tr>
                <td colspan="10"><b>${esc(tr(
                  `TOTAL (${fmtNum(b.totals.headcount, 0)} salariés · ${b.coKey})`,
                  `المجموع (${fmtNum(b.totals.headcount, 0)} أجير · ${b.coKey})`,
                  `TOTAL / المجموع (${fmtNum(b.totals.headcount, 0)} · ${b.coKey})`
                ))}</b></td>
                <td class="num"><b>${fmtNum(b.totals.totalMonthsWorked, 0)}</b></td>
                <td class="num"><b>${esc(fmtMoney(b.totals.monthlyContractUsd))}</b></td>
                <td class="num"><b>${esc(fmtMoney(b.totals.periodDeclaredUsd))}</b></td>
                <td><b>${esc(b.totals.missingIdentityCount > 0
                  ? tr(`${fmtNum(b.totals.missingIdentityCount, 0)} incomplets`, `${fmtNum(b.totals.missingIdentityCount, 0)} غير مكتمل`)
                  : tr('Tous complets', 'الجميع جاهز', 'Complet / الجميع جاهز'))}</b></td>
              </tr>
            </tfoot>
          </table>
        </div>
        ${signatureRowHtml(
          tr('Visa Ressources Humaines & Paie', 'توقيع وختم شؤون الموظفين والرواتب', 'Visa RH & Paie / شؤون الموظفين والرواتب'),
          tr('Signature autorisée & Cachet de l’entreprise', 'توقيع المفوض بالتوقيع وختم الشركة', 'Employeur & Cachet / المفوض بالتوقيع والختم')
        )}
      </div>
    `;
  }

  function resolve28BatchEntries(ctx, targets) {
    const candidates = Array.isArray(ctx.hrStaffCandidates) ? ctx.hrStaffCandidates : [];
    const byId = ctx.hrStaffById;
    const out = [];
    const seen = new Set();
    const seatAllowsStaffFn = (typeof window !== 'undefined' && typeof window.__mfgIsStaffMemberAllowedForSeat === 'function')
      ? window.__mfgIsStaffMemberAllowedForSeat
      : null;
    const allowedCos = Array.isArray(ctx.allowedCos) ? ctx.allowedCos : [];
    const seed = ctx.seed || (typeof window !== 'undefined' ? window.MFG_SEED : null);
    const allStaffRecs = (!ctx.hasEmptyAllowedCos && ctx.recs && Array.isArray(ctx.recs.staff_members)) ? ctx.recs.staff_members : [];
    const allEmpRecs = (!ctx.hasEmptyAllowedCos && ctx.recs && Array.isArray(ctx.recs.employments)) ? ctx.recs.employments : [];
    const isAllowedCrossBuCo = rc => {
      if (ctx.hasEmptyAllowedCos) return false;
      const s = String(rc || '').trim();
      return !s || !allowedCos.length || allowedCos.includes(s);
    };
    const findCrossBuFallback = (tid, eid, tname) => {
      if (ctx.hasEmptyAllowedCos) return null;
      let stHit = tid ? allStaffRecs.find(s => s && !s.voided && !s.archived && String(s.id || '').trim() === tid) : null;
      if (!stHit && eid) {
        const empDirect = allEmpRecs.find(e => e && !e.voided && !e.archived && String(e.id || '').trim() === eid && isAllowedCrossBuCo(e.company));
        if (empDirect) {
          const esid = String(empDirect.staff_id || '').trim();
          const ename = String(empDirect.staff || '').trim().toLowerCase();
          stHit = (esid && allStaffRecs.find(s => s && !s.voided && !s.archived && String(s.id || '').trim() === esid))
            || (ename && allStaffRecs.find(s => s && !s.voided && !s.archived && String(s.name || '').trim().toLowerCase() === ename));
        }
      }
      if (!stHit && tname) {
        stHit = allStaffRecs.find(s => s && !s.voided && !s.archived && String(s.name || '').trim().toLowerCase() === tname);
      }
      if (!stHit) return null;
      if (seatAllowsStaffFn && !seatAllowsStaffFn(stHit, seed)) return null;
      const sid = String(stHit.id || '').trim();
      const snameLower = String(stHit.name || '').trim().toLowerCase();
      const linked = allEmpRecs.filter(e => e && !e.voided && !e.archived
        && isAllowedCrossBuCo(e.company)
        && ((sid && String(e.staff_id || '').trim() === sid) || (snameLower && String(e.staff || '').trim().toLowerCase() === snameLower)));
      if (!linked.length && !isAllowedCrossBuCo(stHit.company)) return null;
      const bestEmp = linked[0] || {};
      return {
        id: sid || ('st:' + String(stHit.name || '')),
        name: String(stHit.name || '').trim(),
        staff: stHit,
        emp: bestEmp,
        emps: linked,
        coKey: (bestEmp && bestEmp.company) || stHit.company || ctx.co
      };
    };
    (Array.isArray(targets) ? targets : []).forEach(t => {
      if (!t || typeof t !== 'object') return;
      const tid = String(t.staffId || '').trim();
      const eid = String(t.empId || '').trim();
      const tname = String(t.staffName || '').trim().toLowerCase();
      let cand = (tid && byId && byId.get(tid)) || (tid ? candidates.find(c => String(c.id) === tid) : null);
      if (!cand && eid) {
        cand = candidates.find(c => (c.emp && String(c.emp.id) === eid) || (Array.isArray(c.emps) && c.emps.some(em => String(em.id) === eid)));
      }
      if (!cand && tname) {
        cand = candidates.find(c => String(c.name || '').trim().toLowerCase() === tname);
      }
      if (!cand) {
        cand = findCrossBuFallback(tid, eid, tname);
      }
      if (!cand) return;
      let empOverride = cand.emp || {};
      if (eid && Array.isArray(cand.emps)) {
        const hitEmp = cand.emps.find(em => String(em.id) === eid);
        if (hitEmp) empOverride = hitEmp;
      }
      const dedupeKey = `${cand.id || ''}::${(empOverride && empOverride.id) || ''}`;
      if (seen.has(dedupeKey)) return;
      seen.add(dedupeKey);
      out.push({ cand, empOverride });
    });
    return out;
  }

  function renderSingle28HrPackHtml(meta, ctx, cand, empOverride, mode, lang, batchIdx) {
    const st = cand.staff || {};
    const emp = empOverride || cand.emp || {};
    const effCoKey = (emp && emp.company && CO_LEGAL[emp.company]) ? emp.company
      : ((cand.coKey && CO_LEGAL[cand.coKey]) ? cand.coKey : ((ctx.co && CO_LEGAL[ctx.co]) ? ctx.co : 'WTC'));
    const L = CO_LEGAL[effCoKey] || CO_LEGAL.WTC;
    const showAr = lang === 'bi' || lang === 'ar';
    const showFr = lang === 'bi' || lang === 'fr';

    const canViewPayrollAmt = (typeof window !== 'undefined' && typeof window.__mfgCanViewPayrollDollarAmounts === 'function')
      ? Boolean(window.__mfgCanViewPayrollDollarAmounts())
      : false;

    const fmtDmy = iso => {
      const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || '').trim());
      return m ? `${m[3]}/${m[2]}/${m[1]}` : (String(iso || '').trim() || '-');
    };
    const vOr = (v, fb = '-') => {
      const s = String(v == null ? '' : v).trim();
      return s || fb;
    };

    const maskedFr = 'Confidentiel (Restreint)';
    const maskedAr = 'مقيد حسب الصلاحية';
    const maskedBi = 'Restricted / مقيد / Confidentiel';

    const baseUsd = Number(emp.salary_usd != null ? emp.salary_usd : (emp.monthly_salary_usd || 0));
    const reimbUsd = Number(emp.reimbursement || 0);
    const pkgUsd = baseUsd + reimbUsd;
    const salaryLbp = Number(emp.salary_lbp || 0);
    const dedUsd = Number(emp.deduction || 0);
    const workDays = Number(emp.working_days || 26);
    const workHours = Number(emp.working_hours || 8);
    const vacDays = Number(emp.vacation_days || 15);
    const otMult = Number(emp.overtime_multiplier || 1.5);

    const salDisplayFr = canViewPayrollAmt
      ? `${fmtUsd(pkgUsd, 2)} / mois (Base ${fmtUsd(baseUsd, 2)}${reimbUsd > 0 ? ' + Indemn. ' + fmtUsd(reimbUsd, 2) : ''}${salaryLbp > 0 ? ' · ' + fmtNum(salaryLbp, 0) + ' LBP' : ''})`
      : maskedFr;
    const salDisplayAr = canViewPayrollAmt
      ? `${fmtUsd(pkgUsd, 2)} شهرياً (الأساسي ${fmtUsd(baseUsd, 2)}${reimbUsd > 0 ? ' + بدلات ' + fmtUsd(reimbUsd, 2) : ''}${salaryLbp > 0 ? ' · ' + fmtNum(salaryLbp, 0) + ' ل.ل' : ''})`
      : maskedAr;

    const fullName = vOr(st.name || cand.name || emp.staff);
    const fullNameAr = vOr(st.full_name_ar || st.name_ar || emp.full_name_ar, fullName);
    const fatherName = vOr(st.father_name || emp.father_name);
    const fatherNameAr = vOr(st.father_name_ar || emp.father_name_ar, fatherName);
    const motherFr = vOr(st.mother_name || emp.mother_name || st.mother_name_ar);
    const motherAr = vOr(st.mother_name_ar || emp.mother_name_ar || st.mother_name);
    const dob = fmtDmy(st.dob || emp.dob);
    const nat = vOr(st.nationality || emp.nationality);
    const derivedNatAr = (typeof window !== 'undefined' && typeof window.__mfgDeriveArabicNationality === 'function')
      ? window.__mfgDeriveArabicNationality(st.nationality || emp.nationality || '', st.nationality_ar || emp.nationality_ar || '')
      : (st.nationality_ar || emp.nationality_ar || '');
    const natAr = vOr(derivedNatAr, nat);
    const natId = vOr(st.reference || emp.reference);
    const idExp = fmtDmy(st.id_expiry_date || emp.id_expiry_date);
    const phone = vOr(st.phone);
    const nssfNo = vOr(st.nssf_no || emp.nssf_no, 'A attribuer / قيد التسجيل');
    const wpNo = vOr(st.work_permit_no || emp.work_permit_no);
    const wpExp = fmtDmy(st.work_permit_expiry || emp.work_permit_expiry);
    const resNo = vOr(st.residency_no || emp.residency_no);
    const resExp = fmtDmy(st.residency_expiry || emp.residency_expiry);
    const roleTitle = vOr(emp.role || st.role, 'Collaborateur / موظف');
    const contractType = vOr(emp.type, 'CDI / دائم');
    const startD = fmtDmy(emp.start_date);
    const endD = emp.end_date ? fmtDmy(emp.end_date) : 'Durée indéterminée / غير محدد المدة';
    const contractStatus = vOr(emp.status, 'Actif / حالي');
    const sdObj = (typeof window !== 'undefined' && window.MFG_SEED) ? window.MFG_SEED : null;
    const compEv = (typeof window !== 'undefined' && typeof window.__mfgEvaluateStaffComplianceRow === 'function')
      ? window.__mfgEvaluateStaffComplianceRow(st, sdObj)
      : null;

    const maskNoteHtml = !canViewPayrollAmt
      ? `<div class="hr-pack-mask-note">Compensation &amp; NSSF declared salary figures are restricted for your role (${maskedBi}).</div>`
      : '';

    const kvTable = (rows, isAr) => `
      <table class="rdl-table hr-pack-kv${isAr ? ' is-ar' : ''}"${isAr ? ' dir="rtl"' : ''}>
        <tbody>
          ${rows.map(([lbl, val, isSal]) => `<tr><th>${esc(lbl)}</th><td${isSal ? ` class="hr-salary-amt"${!canViewPayrollAmt ? ' data-masked-payroll="1"' : ''}` : ''}>${esc(val)}</td></tr>`).join('')}
        </tbody>
      </table>
    `;

    const contractFrTable = kvTable([
      ['Employeur (Raison sociale)', L.legal],
      ['N° Fiscal (MOF / TVA)', L.mof],
      ['Siège social', `${L.address}${L.phone ? ' · ' + L.phone : ''}`],
      ['Salarié(e) · Nom complet', fullName],
      ['Nom du père / Nom de la mère', `${fatherName} / ${motherFr}`],
      ['Date de naissance / Nationalité', `${dob} · ${nat}`],
      ['Pièce d’identité / Passeport', `${natId}${idExp !== '-' ? ' (Exp. ' + idExp + ')' : ''}`],
      ['Téléphone / N° CNSS', `${phone} · CNSS: ${nssfNo}`],
      ['Permis de travail / Résidence', `${wpNo}${wpExp !== '-' ? ' (' + wpExp + ')' : ''} / ${resNo}${resExp !== '-' ? ' (' + resExp + ')' : ''}`],
      ['Poste & Type de contrat', `${roleTitle} · ${contractType} (${contractStatus})`],
      ['Date d’embauche / Échéance', `${startD} / ${endD}`],
      ['Régime & Congé annuel', `${fmtNum(workDays, 0)} j/mois · ${fmtNum(workHours, 1)} h/jour · ${fmtNum(vacDays, 0)} j congé/an · Heures supp. ×${fmtNum(otMult, 2)}`],
      ['Rémunération mensuelle', salDisplayFr, true]
    ], false);

    const contractArTable = kvTable([
      ['صاحب العمل / الشركة', `${L.ar} (${L.short})`],
      ['الرقم المالي / الضريبي', L.mof],
      ['العنوان والهاتف', `${L.address}${L.phone ? ' · ' + L.phone : ''}`],
      ['الاسم الكامل للأجير', fullNameAr],
      ['اسم الأب / اسم الأم', `${fatherNameAr} / ${motherAr}`],
      ['تاريخ الولادة / الجنسية', `${dob} · ${natAr}`],
      ['رقم الهوية / جواز السفر', `${natId}${idExp !== '-' ? ' (صلاحية ' + idExp + ')' : ''}`],
      ['الهاتف / رقم الضمان', `${phone} · ضمان: ${nssfNo}`],
      ['إجازة العمل / الإقامة', `${wpNo}${wpExp !== '-' ? ' (' + wpExp + ')' : ''} / ${resNo}${resExp !== '-' ? ' (' + resExp + ')' : ''}`],
      ['الوظيفة ونوع العقد', `${roleTitle} · ${contractType} (${contractStatus})`],
      ['تاريخ المباشرة / الانتهاء', `${startD} / ${endD}`],
      ['الدوام والإجازة السنوية', `${fmtNum(workDays, 0)} يوم/شهر · ${fmtNum(workHours, 1)} س/يوم · ${fmtNum(vacDays, 0)} يوم سنوياً · إضافي ×${fmtNum(otMult, 2)}`],
      ['الأجر والبدلات الشهرية', salDisplayAr, true]
    ], true);

    const contractDocIdAttr = `id="hrPackContractDoc${batchIdx ? '-' + (batchIdx + 1) : ''}"`;
    const nssfDocIdAttr = `id="hrPackNssfDoc${batchIdx ? '-' + (batchIdx + 1) : ''}"`;

    const contractDocHtml = `
      <div class="hr-pack-doc hr-pack-contract" ${contractDocIdAttr}>
        <div class="hr-pack-doc-hdr">
          ${showFr ? `<div class="hr-pack-doc-hdr-fr">CONTRAT INDIVIDUEL DE TRAVAIL (CODE DU TRAVAIL LIBANAIS)</div>` : ''}
          ${showAr ? `<div class="hr-pack-doc-hdr-ar" dir="rtl">عقد عمل فردي وفق قانون العمل اللبناني (وزارة العمل)</div>` : ''}
        </div>
        ${maskNoteHtml}
        <div class="${lang === 'bi' ? 'hr-pack-bi-grid' : ''}">
          ${showFr ? contractFrTable : ''}
          ${showAr ? contractArTable : ''}
        </div>
        <div class="hr-pack-clauses-bi${lang === 'bi' ? '' : ' is-single'}">
          ${showFr ? `
            <div class="hr-pack-clause-box">
              <h4>Clauses Contractuelles Essentielles (Droit Libanais)</h4>
              <ol>
                <li><b>Objet &amp; Fonction :</b> L’Employeur engage le Salarié en qualité de <b>${esc(roleTitle)}</b> à compter du <b>${esc(startD)}</b> conformément aux directives techniques et règlements intérieurs.</li>
                <li><b>Durée du Travail &amp; Repos :</b> Horaire fixé à ${fmtNum(workHours, 1)} h/jour sur ${fmtNum(workDays, 0)} jours/mois; repos hebdomadaire et ${fmtNum(vacDays, 0)} jours de congé annuel payé après un an (Art. 39).</li>
                <li><b>Rémunération &amp; Déclarations :</b> Salaire convenu de <span class="hr-salary-amt"${!canViewPayrollAmt ? ' data-masked-payroll="1"' : ''}>${esc(salDisplayFr)}</span>, déclaré auprès de la CNSS et soumis aux retenues légales applicables.</li>
                <li><b>Obligations Légales &amp; Renouvellement :</b> Le Salarié s’engage à maintenir valides ses documents d’identité, permis de travail (${esc(wpExp)}) et titre de séjour (${esc(resExp)}).</li>
              </ol>
            </div>
          ` : ''}
          ${showAr ? `
            <div class="hr-pack-clause-box is-ar" dir="rtl">
              <h4>البنود التعاقدية الأساسية (قانون العمل اللبناني)</h4>
              <ol>
                <li><b>موضوع العقد والوظيفة:</b> يعين الفريق الأول الفريق الثاني بصفة <b>${esc(roleTitle)}</b> اعتباراً من <b>${esc(startD)}</b> للقيام بالمهام الموكلة إليه وفق النظام الداخلي.</li>
                <li><b>الدوام والإجازات:</b> يحدد الدوام بـ ${fmtNum(workHours, 1)} ساعات يومياً على أساس ${fmtNum(workDays, 0)} يوم عمل شهرياً، مع إجازة سنوية مدفوعة مدتها ${fmtNum(vacDays, 0)} يوماً (المادة 39).</li>
                <li><b>الأجر والتصريح القانوني:</b> يتقاضى الأجير أجراً شهرياً قدره <span class="hr-salary-amt"${!canViewPayrollAmt ? ' data-masked-payroll="1"' : ''}>${esc(salDisplayAr)}</span> خاضعاً للتصريح والضرائب والاقتطاعات القانونية المعمول بها.</li>
                <li><b>المستندات القانونية والتجديد:</b> يلتزم الأجير بالمحافظة على صلاحية بطاقة الهوية أو الجواز وإجازة العمل (${esc(wpExp)}) والإقامة (${esc(resExp)}) طوال مدة العقد.</li>
              </ol>
            </div>
          ` : ''}
        </div>
        <div class="hr-pack-sig-grid">
          <div class="hr-pack-sig-box">
            <span>L’Employeur / الفريق الأول (${esc(L.short)})</span>
            <span dir="rtl">الختم والتوقيع</span>
          </div>
          <div class="hr-pack-sig-box">
            <span>Le Salarié / الفريق الثاني (${esc(fullName)}${fullNameAr && fullNameAr !== fullName ? ' / ' + esc(fullNameAr) : ''})</span>
            <span dir="rtl">توقيع الأجير والمصادقة</span>
          </div>
        </div>
      </div>
    `;

    const nssfFrTable = kvTable([
      ['Raison sociale Employeur', L.legal],
      ['N° Fiscal / Référence Employeur', L.mof],
      ['N° Immatriculation CNSS Salarié', nssfNo],
      ['Nom & Prénom / Père / Mère', `${fullName} · Père: ${fatherName} · Mère: ${motherFr}`],
      ['Date de naissance / Nationalité', `${dob} · ${nat}`],
      ['Pièce ID / Exp.', `${natId} (Exp. ${idExp})`],
      ['Permis de travail (MoL)', `${wpNo} · Exp. ${wpExp}`],
      ['Titre de séjour (Sûreté Gén.)', `${resNo} · Exp. ${resExp}`],
      ['Statut Conformité Watchdog', (compEv && compEv.badgeText) ? compEv.badgeText : contractStatus],
      ['Date d’affiliation / Embauche', startD],
      ['Salaire mensuel assujetti (USD / LBP)', canViewPayrollAmt ? `${fmtUsd(pkgUsd, 2)}${salaryLbp > 0 ? ' / ' + fmtNum(salaryLbp, 0) + ' LBP' : ''}` : maskedFr, true],
      ['Retenue absence / jour', canViewPayrollAmt ? fmtUsd(dedUsd, 2) : maskedFr, true]
    ], false);

    const nssfArTable = kvTable([
      ['اسم المؤسسة / صاحب العمل', L.ar],
      ['الرقم المالي / رقم التسجيل', L.mof],
      ['رقم تسجيل الأجير في الضمان', nssfNo],
      ['الاسم الثلاثي / اسم الأم', `${fullNameAr} · الأب: ${fatherNameAr} · الأم: ${motherAr}`],
      ['تاريخ الولادة / الجنسية', `${dob} · ${natAr}`],
      ['بطاقة الهوية أو الجواز / الصلاحية', `${natId} (${idExp})`],
      ['إجازة العمل (وزارة العمل)', `${wpNo} · انتهاء ${wpExp}`],
      ['بطاقة الإقامة (الأمن العام)', `${resNo} · انتهاء ${resExp}`],
      ['حالة الصلاحية والمتابعة', (compEv && compEv.badgeText) ? compEv.badgeText : contractStatus],
      ['تاريخ الالتحاق بالعمل', startD],
      ['الأجر الشهري المصرح عنه', canViewPayrollAmt ? `${fmtUsd(pkgUsd, 2)}${salaryLbp > 0 ? ' / ' + fmtNum(salaryLbp, 0) + ' ل.ل' : ''}` : maskedAr, true],
      ['حسم الغياب اليومي', canViewPayrollAmt ? fmtUsd(dedUsd, 2) : maskedAr, true]
    ], true);

    const nssfDocHtml = `
      <div class="hr-pack-doc hr-pack-nssf${mode === 'both' ? ' hr-pack-page-break' : ''}" ${nssfDocIdAttr}>
        <div class="hr-pack-doc-hdr">
          ${showFr ? `<div class="hr-pack-doc-hdr-fr">DÉCLARATION INDIVIDUELLE CNSS / NSSF DU SALARIÉ</div>` : ''}
          ${showAr ? `<div class="hr-pack-doc-hdr-ar" dir="rtl">ملخص التصريح الفردي للصندوق الوطني للضمان الاجتماعي</div>` : ''}
        </div>
        ${maskNoteHtml}
        <div class="${lang === 'bi' ? 'hr-pack-bi-grid' : ''}">
          ${showFr ? nssfFrTable : ''}
          ${showAr ? nssfArTable : ''}
        </div>
        <div class="hr-pack-sig-grid">
          <div class="hr-pack-sig-box">
            <span>Responsable RH &amp; Comptabilité / الموارد البشرية</span>
            <span dir="rtl">التصديق والختم</span>
          </div>
          <div class="hr-pack-sig-box">
            <span>Signature Salarié / توقيع الأجير</span>
            <span dir="rtl">المطابقة والاستلام</span>
          </div>
        </div>
      </div>
    `;

    return `
      ${sheetHeaderHtml(meta, effCoKey, `${fullName} · ${roleTitle} · NSSF ${nssfNo} · ${mode.toUpperCase()} (${lang.toUpperCase()})`)}
      <div class="hr-print-pack" data-no-i18n="1" data-hr-staff="${esc(st.id || '')}" data-hr-mode="${esc(mode)}" data-hr-lang="${esc(lang)}">
        ${mode !== 'nssf' ? contractDocHtml : ''}
        ${mode !== 'contract' ? nssfDocHtml : ''}
      </div>
      ${sheetFooterHtml(effCoKey, mode === 'both' ? 2 : 1, mode === 'both' ? 2 : 1)}
    `;
  }

  function render28HrPrintPack(meta, ctx) {
    const p = ctx.rdl.params || {};
    const mode = ['both', 'contract', 'nssf', 'bordereau'].includes(p.hrPackMode) ? p.hrPackMode : 'both';
    const lang = ['bi', 'ar', 'fr'].includes(p.hrPackLang) ? p.hrPackLang : 'bi';
    if (mode === 'bordereau') {
      return render28HrBordereauHtml(meta, ctx, lang);
    }
    const hasBatchReq = Array.isArray(p.hrBatchTargets) && p.hrBatchTargets.length >= 1;
    const batchEntries = hasBatchReq
      ? resolve28BatchEntries(ctx, p.hrBatchTargets)
      : [];
    if (hasBatchReq && batchEntries.length === 0) {
      const uiLangRaw = (typeof window !== 'undefined' && window.MFG_I18N && typeof window.MFG_I18N.getLang === 'function')
        ? String(window.MFG_I18N.getLang() || 'en').toLowerCase()
        : 'en';
      const effLang = (lang === 'ar' || lang === 'fr') ? lang : ((uiLangRaw === 'ar' || uiLangRaw === 'fr') ? uiLangRaw : 'bi');
      const docDir = effLang === 'ar' ? 'rtl' : 'ltr';
      const blockedMsg = effLang === 'ar'
        ? 'لا يوجد أي موظف مصرّح بعرضه ضمن الدفعة المحددة وفق صلاحيات هذا المقعد.'
        : (effLang === 'fr'
          ? 'Aucun salarié sélectionné n’est accessible selon les droits de ce poste.'
          : 'No selected employees are accessible under your seat permissions / لا يوجد أي موظف مصرّح بعرضه ضمن الدفعة المحددة.');
      return `
        <div class="hr-pack-batch-bar no-print">
          <span><strong>Combined HR Pack (0 Selected Employees)</strong></span>
          <button type="button" class="btn btn-sm" data-clear-hr-batch="1">Single Employee View</button>
        </div>
        <div class="hr-pack-doc hr-pack-locked" id="hrPackBatchBlockedDoc" data-hr-batch-blocked="1" data-no-i18n="1" dir="${docDir}">
          <div class="rdl-alert">${esc(blockedMsg)}</div>
        </div>
      `;
    }
    if (batchEntries.length === 1) {
      return renderSingle28HrPackHtml(meta, ctx, batchEntries[0].cand, batchEntries[0].empOverride, mode, lang);
    }
    if (batchEntries.length >= 2) {
      return `
        <div class="hr-pack-batch-bar no-print">
          <span><strong>Combined HR Pack (${fmtNum(batchEntries.length, 0)} Selected Employees)</strong> <span aria-hidden="true">·</span> <span>Ready for Print / Save as PDF</span></span>
          <button type="button" class="btn btn-sm" data-clear-hr-batch="1">Single Employee View</button>
        </div>
        <div class="hr-pack-batch-wrap" data-hr-batch-count="${batchEntries.length}">
          ${batchEntries.map((entry, idx) => `
            <div class="hr-pack-batch-entry${idx > 0 ? ' hr-pack-page-break' : ''}">
              ${renderSingle28HrPackHtml(meta, ctx, entry.cand, entry.empOverride, mode, lang, idx)}
            </div>
          `).join('')}
        </div>
      `;
    }
    const candidates = Array.isArray(ctx.hrStaffCandidates) ? ctx.hrStaffCandidates : [];
    let cand = (ctx.hrStaffById && ctx.hrStaffById.get(String(p.hrStaff || ''))) || candidates.find(c => String(c.id) === String(p.hrStaff || ''));
    if (!cand && (p.hrStaff || p.hrEmp)) {
      const crossSingle = resolve28BatchEntries(ctx, [{ staffId: p.hrStaff || '', empId: p.hrEmp || '' }]);
      if (crossSingle.length) {
        return renderSingle28HrPackHtml(meta, ctx, crossSingle[0].cand, crossSingle[0].empOverride, mode, lang);
      }
    }
    cand = cand || candidates[0] || {};
    const empOverride = (p.hrEmp && Array.isArray(cand.emps) && cand.emps.find(em => String(em.id) === String(p.hrEmp))) || cand.emp || {};
    return renderSingle28HrPackHtml(meta, ctx, cand, empOverride, mode, lang);
  }


  const SHEET_RENDERERS = {
    '01': render01DailyOps,
    '02': render02BalanceSheet,
    '03': render03IncomeStatement,
    '04': render04CashFlow,
    '05': render05TrialBalance,
    '06': render06GeneralJournal,
    '07': render07SubAccount,
    '08': render08SalesRegister,
    '09': render09ExpenseRegister,
    '10': render10PayrollRegister,
    '11': render11RawMaterial,
    '12': render12FuelLog,
    '13': render13AgedReceivables,
    '14': render14CustomerStatement,
    '15': render15SupplierBalances,
    '16': render16SupplierStatement,
    '17': render17DriverStatement,
    '18': render18VatReturn,
    '19': render19PlRecon,
    '20': render20SalesInvoice,
    '21': render21DeliveryTicket,
    '22': render22ReceiptVoucher,
    '23': render23HoldingRegister,
    '24': render24HospitalityRegister,
    '25': render25TradingRegister,
    '26': render26RealEstateRegister,
    '27': render27InsuranceRegister,
    '28': render28HrPrintPack
  };

  function _rdlSeatLens(ctx) {
    const ent = typeof window !== 'undefined' ? window.MFG_ENTERPRISE : null;
    const u = (ctx && ctx.user) || (ent && typeof ent.activeUser === 'function' ? ent.activeUser() : null);
    return (ent && typeof ent.seatLens === 'function' && u)
      ? ent.seatLens(u)
      : { owner: false, books: false, cashflow: false, ledger: false, expenses: false, profit: false, tax: false, partnerSplits: false, payroll: false, payrollDollars: false, sentinels: false };
  }

  function renderRdlRestrictedSheet(meta, coKey, title, subtitle) {
    return `
      ${sheetHeaderHtml(meta, coKey || 'ALL', subtitle || 'Restricted by seat permissions')}
      <div class="rdl-kpi-strip">
        <div class="rdl-kpi-box">
          <div class="rdl-kpi-lbl">${esc(title || (meta && meta.title) || 'Statement Access')}</div>
          <div class="rdl-kpi-val">Restricted</div>
          <div class="rdl-kpi-sub">${esc(subtitle || 'Restricted by seat permissions')}</div>
        </div>
      </div>
      ${sheetFooterHtml(coKey || 'ALL', 1, 1)}
    `;
  }

  function renderRdlSheet(id, ctx) {
    const padId = String(id || '01').padStart(2, '0');
    const meta = RDL_CATALOG.find(x => x.id === padId) || RDL_CATALOG[0];
    let effCtx = ctx;
    if (!effCtx || !Array.isArray(effCtx.salesAll)) {
      const opts = effCtx && typeof effCtx === 'object' ? effCtx : {};
      const seedObj = (typeof window !== 'undefined' && window.MFG_SEED) ? window.MFG_SEED : {};
      const coRaw = opts.company !== undefined ? opts.company : (opts.co !== undefined ? opts.co : 'ALL');
      const maxD = String((seedObj && seedObj.generated_at) || '2026-12-31').slice(0, 10);
      const hasExplicitBounds = Boolean(opts.from || opts.to || opts.asof);
      const liveEnt = (typeof window !== 'undefined' && window.MFG_ENTERPRISE) ? window.MFG_ENTERPRISE : null;
      const liveMfgState = (liveEnt && liveEnt.STATE) || (typeof window !== 'undefined' && window.STATE) || null;
      const effOffActive = opts.officialBookScope !== undefined
        ? Boolean(opts.officialBookScope)
        : (opts._officialScopeActive !== undefined ? Boolean(opts._officialScopeActive) : Boolean(liveMfgState && (liveMfgState._officialScopeActive || liveMfgState.officialBookScope)));
      const mockState = {
        company: coRaw,
        period: opts.periodSpec || 'all',
        dateFilter: opts.dateFilter || 'all',
        dateFrom: hasExplicitBounds ? (opts.from || '2024-01-01') : '',
        dateTo: hasExplicitBounds ? (opts.to || maxD) : '',
        _officialScopeActive: effOffActive,
        officialBookScope: effOffActive,
        isOfficialRecord: (opts && typeof opts.isOfficialRecord === 'function') ? opts.isOfficialRecord : ((liveMfgState && liveMfgState.isOfficialRecord) || (liveEnt && liveEnt.isOfficialRecord)),
        officialReceiptAmounts: (opts && typeof opts.officialReceiptAmounts === 'function') ? opts.officialReceiptAmounts : ((liveMfgState && liveMfgState.officialReceiptAmounts) || (liveEnt && liveEnt.officialReceiptAmounts)),
        officialSettlementAmounts: (opts && typeof opts.officialSettlementAmounts === 'function') ? opts.officialSettlementAmounts : ((liveMfgState && liveMfgState.officialSettlementAmounts) || (liveEnt && liveEnt.officialSettlementAmounts)),
        officialRawLegAmounts: (opts && typeof opts.officialRawLegAmounts === 'function') ? opts.officialRawLegAmounts : ((liveMfgState && liveMfgState.officialRawLegAmounts) || (liveEnt && liveEnt.officialRawLegAmounts)),
        officialSalaryAmounts: (opts && typeof opts.officialSalaryAmounts === 'function') ? opts.officialSalaryAmounts : ((liveMfgState && liveMfgState.officialSalaryAmounts) || (liveEnt && liveEnt.officialSalaryAmounts)),
        industryRowEdits: (opts && opts.industryRowEdits) || (liveMfgState && liveMfgState.industryRowEdits),
        rdl: {
          _dateTouched: hasExplicitBounds,
          params: {
            from: opts.from || '2024-01-01',
            to: opts.to || maxD,
            asof: opts.asof || opts.to || maxD,
            period: opts.period || 'Month',
            account: opts.account || 'ALL',
            subAccount: opts.subAccount || 'ALL',
            customer: opts.customer || 'ALL',
            product: opts.product || 'ALL',
            supplier: opts.supplier || 'ALL',
            leg: opts.leg || 'ALL',
            material: opts.material || 'ALL',
            employee: opts.employee || 'ALL',
            equipType: opts.equipType || 'ALL',
            equipment: opts.equipment || 'ALL',
            driver: opts.driver || 'ALL',
            year: opts.year || 'ALL',
            month: opts.month || 'ALL',
            invoiceNo: opts.invoiceNo || '2738',
            ticketId: opts.ticketId || '',
            receiptId: opts.receiptId || '',
            hrStaff: opts.hrStaff || '',
            hrPackMode: opts.hrPackMode || 'both',
            hrPackLang: opts.hrPackLang || 'bi'
          }
        }
      };
      effCtx = buildRdlContext(seedObj, mockState);
      if (opts && opts.user) effCtx.user = opts.user;
      if (opts.co !== undefined && Number(padId) >= 23) {
        effCtx.co = opts.co;
      }
    }
    const entRdl = typeof window !== 'undefined' ? window.MFG_ENTERPRISE : null;
    const checkU = (effCtx && effCtx.user) || (entRdl && typeof entRdl.activeUser === 'function' ? entRdl.activeUser() : null);
    if (checkU) {
      if (String(checkU.status || '').trim().toLowerCase() === 'suspended' || checkU.locked) {
        return renderRdlRestrictedSheet(meta, effCtx.co, meta.title, 'Restricted by seat permissions');
      }
      if (padId !== '10' && padId !== '28' && entRdl && typeof entRdl.canAccessRdlReport === 'function') {
        const indMap = { '23': 'Holding & Treasury', '24': 'Hospitality & Resorts', '25': 'Automotive & Heavy Trading', '26': 'Real Estate & Property', '27': 'Insurance & Brokerage' };
        const curInd = typeof entRdl.getActiveIndustry === 'function' ? entRdl.getActiveIndustry() : 'Manufacturing';
        const needCrossInd = (indMap[padId] && indMap[padId] !== curInd) || (['11', '12', '17'].includes(padId) && curInd !== 'Manufacturing');
        if (!needCrossInd && !entRdl.canAccessRdlReport(meta.id, checkU)) {
          return renderRdlRestrictedSheet(meta, effCtx.co, meta.title, 'Restricted by seat permissions');
        }
      }
    }
    const fn = SHEET_RENDERERS[meta.id] || render01DailyOps;
    let html = fn(meta, effCtx);
    html = String(html || '').replace(/\u2014/g, '-').replace(/\u2192/g, ' - ');
    return html;
  }

  function exportPrintableSheetCsv(meta, coKey) {
    const sheet = document.getElementById('printableSheet');
    if (!sheet) return;
    const tables = [...sheet.querySelectorAll('table.rdl-table:not(.rdl-cmp-table):not(.rdl-stmt16-disc-table)')];
    if (!tables.length) return;
    const lines = [];
    tables.forEach((tbl, idx) => {
      if (idx > 0) lines.push('');
      tbl.querySelectorAll('tr').forEach(tr => {
        const cells = [...tr.querySelectorAll('th,td')].map(td => {
          let rawTxt;
          if (td.querySelector('.rdl-cmp-inline-pill, .no-print')) {
            const cl = td.cloneNode(true);
            cl.querySelectorAll('.rdl-cmp-inline-pill, .no-print').forEach(n => n.remove());
            rawTxt = cl.textContent || '';
          } else {
            rawTxt = td.innerText || td.textContent || '';
          }
          const txt = rawTxt.replace(/\s+/g, ' ').trim();
          return `"${txt.replace(/"/g, '""')}"`;
        });
        if (cells.length) lines.push(cells.join(','));
      });
    });
    const tieout = sheet.querySelector('[data-stmt-settle-tieout]');
    if (tieout) {
      const tieTitle = (tieout.querySelector('.rdl-settle-tieout-title')?.textContent || 'Period Settlement Breakdown').replace(/\s+/g, ' ').trim();
      const tieCells = [...tieout.querySelectorAll('.rdl-settle-tieout-item')].map(el => {
        const lbl = (el.querySelector('.rdl-settle-tieout-lbl')?.textContent || '').replace(/\s+/g, ' ').trim();
        const val = (el.querySelector('b')?.textContent || '').replace(/\s+/g, ' ').trim();
        return `"${(`${lbl}: ${val}`).replace(/"/g, '""')}"`;
      });
      if (tieCells.length) {
        lines.push('');
        lines.push([`"${tieTitle.replace(/"/g, '""')}"`].concat(tieCells).join(','));
      }
    }
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `RDL_${meta.id}_${meta.slug}_${coKey || 'ALL'}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  }

  function getVisibleRdlCatalog(STATE, uOpt) {
    const ent = typeof window !== 'undefined' ? window.MFG_ENTERPRISE : null;
    if (STATE && typeof STATE.canAccessRdlReport === 'function') {
      return RDL_CATALOG.filter(r => STATE.canAccessRdlReport(r, uOpt));
    }
    if (ent && typeof ent.canAccessRdlReport === 'function') {
      const u = uOpt !== undefined ? uOpt : (typeof ent.activeUser === 'function' ? ent.activeUser() : null);
      return RDL_CATALOG.filter(r => ent.canAccessRdlReport(r, u));
    }
    return RDL_CATALOG;
  }

  function _stmtShiftIsoDays(isoStr, deltaDays) {
    const s = String(isoStr || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const ms = Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));
    const next = new Date(ms + deltaDays * 86400000);
    return next.toISOString().slice(0, 10);
  }

  function _stmtPriorWindow(fromStr, toStr) {
    const f = String(fromStr || '').slice(0, 10);
    const t = String(toStr || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f) || !/^\d{4}-\d{2}-\d{2}$/.test(t) || t < f) return null;
    if (f <= '2020-06-01') return null;
    const msF = Date.UTC(Number(f.slice(0, 4)), Number(f.slice(5, 7)) - 1, Number(f.slice(8, 10)));
    const msT = Date.UTC(Number(t.slice(0, 4)), Number(t.slice(5, 7)) - 1, Number(t.slice(8, 10)));
    const spanDays = Math.max(1, Math.round((msT - msF) / 86400000) + 1);
    const pTo = _stmtShiftIsoDays(f, -1);
    const pFrom = _stmtShiftIsoDays(pTo, -(spanDays - 1));
    return { from: pFrom, to: pTo, spanDays };
  }

  function _stmtCleanParty(s) {
    return String(s == null ? '' : s)
      .replace(/[\u2014\u2013]/g, '-')
      .replace(/[\u2190-\u21FF\u25B8]/g, 'to')
      .replace(/\s+/g, ' ')
      .trim();
  }

  const STMT_FR_TITLES = {
    '01': 'Opérations quotidiennes',
    '02': 'Bilan comptable',
    '03': 'Compte de résultat',
    '04': 'Tableau des flux de trésorerie',
    '05': 'Balance générale',
    '06': 'Livre-journal général',
    '07': 'Relevé de sous-compte',
    '08': 'Journal des ventes',
    '09': 'Journal des charges',
    '10': 'Livre de paie',
    '11': 'Registre des matières premières',
    '12': 'Registre carburant et flotte',
    '13': 'Balance âgée clients',
    '14': 'Relevé de compte client',
    '15': 'Soldes fournisseurs',
    '16': 'Relevé de compte fournisseur',
    '17': 'Relevé chauffeurs et flotte',
    '18': 'Déclaration de TVA',
    '19': 'Rapprochement résultat et grand livre',
    '20': 'Facture de vente',
    '21': 'Bon de livraison',
    '22': 'Reçu d’encaissement',
    '23': 'Registre intersociétés et comptes associés',
    '24': 'Registre revenus sites, caisse et abonnements',
    '25': 'Carnets de factures, châssis VIN et valorisation stock',
    '26': 'État locatif officiel 4235 et échéancier baux',
    '27': 'Bordereau polices, renouvellements et compagnies',
    '28': 'Dossier contrat de travail et déclaration CNSS'
  };

  function computeStatementSnapshot(SEED, STATE, opts) {
    const options = opts && typeof opts === 'object' ? opts : {};
    const seedObj = SEED || (typeof window !== 'undefined' ? window.MFG_SEED : {}) || {};
    const stObj = STATE || { company: 'ALL', activeStatement: '01' };
    const ctx = buildRdlContext(seedObj, stObj);
    const ent = typeof window !== 'undefined' ? window.MFG_ENTERPRISE : null;
    const rdlUser = options.user || ((ent && typeof ent.activeUser === 'function') ? ent.activeUser() : null);
    const catalog = getVisibleRdlCatalog(stObj, rdlUser);
    const reqId = String(options.stmtId || stObj.activeStatement || '01').padStart(2, '0');
    const inCatalog = catalog.find(x => x.id === reqId);
    const meta = inCatalog || RDL_CATALOG.find(x => x.id === reqId) || RDL_CATALOG[0];
    const stmtId = meta.id;
    const p = ctx.rdl.params;
    const isMfg = !ctx.ind || ctx.ind === 'Manufacturing';
    const dt = ctx.domainTerms || DOMAIN_RDL_TERMS['Manufacturing'];

    const rdlLens = (ent && typeof ent.seatLens === 'function' && rdlUser)
      ? ent.seatLens(rdlUser)
      : { books: false, profit: false, expenses: false, tax: false, payrollDollars: false, sentinels: false };
    let actualCanBooks = Boolean(rdlLens && rdlLens.books);
    if (stObj && typeof stObj.canAccessNavGroup === 'function') {
      try { actualCanBooks = actualCanBooks && Boolean(stObj.canAccessNavGroup('accounting')); } catch (_) {}
    }
    const canViewBooks = typeof options.canViewBooks === 'boolean'
      ? Boolean(actualCanBooks && options.canViewBooks)
      : actualCanBooks;
    const canViewProfit = Boolean(rdlLens && rdlLens.profit && canViewBooks);
    const canViewSentinels = Boolean(rdlLens && rdlLens.sentinels);

    let effCoKey = ctx.co || 'ALL';
    if (stmtId === '23') effCoKey = (ctx.co && ctx.co !== 'ALL') ? ctx.co : 'Bdeir Holding';
    else if (stmtId === '24') effCoKey = (ctx.co && ['Blanca', 'La Una', 'Palms', 'Voile', 'Platinum', 'Hospitality Group'].includes(ctx.co)) ? ctx.co : 'Hospitality Group';
    else if (stmtId === '25') effCoKey = (ctx.co && ['Korri Auto', 'Shacman', 'Trading Group'].includes(ctx.co)) ? ctx.co : 'Trading Group';
    else if (stmtId === '26') effCoKey = (ctx.co && ['Properties', '4235 Company S.A.L', 'Real Estate Group'].includes(ctx.co)) ? ctx.co : '4235 Company S.A.L';
    else if (stmtId === '27') effCoKey = 'Insurance Company';

    const L = CO_LEGAL[effCoKey] || CO_LEGAL[ctx.co] || CO_LEGAL.WTC;
    const priorWin = _stmtPriorWindow(p.from, p.to);
    const mkKpi = (key, labelEn, labelAr, labelFr, valStr, subEn, subAr, subFr, tone) => ({
      key,
      labelEn,
      labelAr,
      labelFr,
      valStr: String(valStr),
      subEn: _stmtCleanParty(subEn || ''),
      subAr: _stmtCleanParty(subAr || subEn || ''),
      subFr: _stmtCleanParty(subFr || subEn || ''),
      tone: tone || 'neutral'
    });

    const isUntouchedAllSnap = isUntouchedAllStmtWindow(ctx);
    const snapStmtRange = isUntouchedAllSnap ? null : { from: p.from, to: p.to };
    let windowMode = 'period';
    let windowLabelEn = isUntouchedAllSnap ? 'All Periods' : `${p.from} to ${p.to}`;
    let windowLabelAr = isUntouchedAllSnap ? 'جميع الفترات' : `${p.from} إلى ${p.to}`;
    let windowLabelFr = isUntouchedAllSnap ? 'Toutes les périodes' : `${p.from} au ${p.to}`;
    let tieCheck = null;
    let kpis = [];
    let facts = {};

    const isRestrictedStmt = Boolean(
      !inCatalog
      || (!canViewBooks && ['02', '03', '04', '05', '06', '07', '18', '19', '23'].includes(stmtId))
      || (!canViewProfit && ['02', '03', '19'].includes(stmtId))
      || (!(rdlLens && rdlLens.expenses) && !canViewBooks && ['09', '11', '15', '16'].includes(stmtId))
      || (!(rdlLens && rdlLens.tax) && stmtId === '18')
      || (!(rdlLens && rdlLens.payrollDollars) && stmtId === '10')
    );

    if (isRestrictedStmt) {
      return {
        stmtId,
        stmtTitle: meta.title,
        stmtAr: meta.ar,
        stmtFr: STMT_FR_TITLES[stmtId] || meta.title,
        stmtCat: meta.cat,
        industry: ctx.ind || 'Manufacturing',
        coKey: effCoKey,
        companyShort: L.short,
        companyLegal: _stmtCleanParty(L.legal),
        companyAr: L.ar,
        windowMode: 'period',
        from: p.from,
        to: p.to,
        asof: p.asof || p.to,
        windowLabelEn: isUntouchedAllStmtWindow(ctx) ? 'All Periods' : `${p.from} to ${p.to}`,
        windowLabelAr: isUntouchedAllStmtWindow(ctx) ? 'جميع الفترات' : `${p.from} إلى ${p.to}`,
        windowLabelFr: isUntouchedAllStmtWindow(ctx) ? 'Toutes les périodes' : `${p.from} au ${p.to}`,
        scopeKey: `stmt|${stmtId}|${effCoKey}|${ctx.ind}|R0`,
        restricted: true,
        canViewBooks: false,
        canViewProfit: false,
        canViewSentinels,
        pinnedCoverNote: false,
        tieCheck: null,
        kpis: [
          mkKpi('access', 'Statement Access', 'صلاحية الكشف', 'Accès état', 'Restricted', 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste'),
          mkKpi('ledger', 'General Ledger', 'الأستاذ العام', 'Grand livre', 'Restricted', 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste'),
          mkKpi('margin', 'Financial Metrics', 'المؤشرات المالية', 'Indicateurs financiers', 'Restricted', 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste'),
          mkKpi('scope', 'Authorized Scope', 'النطاق المصرح', 'Périmètre autorisé', L.short, 'Row-level policy enforced', 'تطبيق سياسة الصلاحيات', 'Politique de droits active', 'ok')
        ],
        facts: { restricted: true }
      };
    }

    if (stmtId === '01') {
      const sales = ctx.salesAll.filter(r => inWindow(rowDate(r, ctx.basis), p.from, p.to));
      const rcpts = (ctx.receiptLedgerAll || []).filter(r => inWindow(rowDate(r, ctx.basis), p.from, p.to));
      const exps = ctx.expAll.filter(r => inWindow(rowDate(r, ctx.basis), p.from, p.to));
      const rms = ctx.rmAll.filter(r => inWindow(rowDate(r, ctx.basis), p.from, p.to));
      const fuels = ctx.fuelAll.filter(r => inWindow(rowDate(r, ctx.basis), p.from, p.to));
      const totQty = sales.reduce((s, r) => s + Number(r.qty || 0), 0);
      const totRev = sales.reduce((s, r) => s + Number(r.total_usd || 0), 0);
      const totPaid = sales.reduce((s, r) => s + Number(r.paid_usd || 0), 0) + rcpts.reduce((s, r) => s + Number(r.cash_usd !== undefined ? r.cash_usd : (r.paid_usd || 0)), 0);
      const totExp = exps.reduce((s, r) => s + Number(r.total_usd || 0), 0) + rms.reduce((s, r) => s + Number(r.total_usd || 0), 0);
      const totLiters = fuels.reduce((s, r) => s + Number(r.liters || 0), 0);
      const byProd = new Map();
      sales.forEach(r => {
        const k = r.product || (isMfg ? 'Material' : dt.rcptDescDef);
        byProd.set(k, (byProd.get(k) || 0) + Number(r.total_usd || 0));
      });
      const topProdEntry = [...byProd.entries()].sort((a, b) => b[1] - a[1])[0] || null;
      const realPct = totRev > 0 ? Number(((totPaid / totRev) * 100).toFixed(1)) : 0;
      let priorRev = null;
      if (priorWin) {
        priorRev = Math.round(ctx.salesAll.filter(r => inWindow(rowDate(r, ctx.basis), priorWin.from, priorWin.to)).reduce((s, r) => s + Number(r.total_usd || 0), 0));
      }
      facts = {
        transactions: sales.length,
        volume: Number(totQty.toFixed(dt.qtyDp)),
        volumeUnit: dt.qtyUnit,
        grossBillingUsd: Math.round(totRev),
        priorBillingUsd: priorRev,
        avgUnitUsd: totQty > 0 ? Number((totRev / totQty).toFixed(2)) : 0,
        fuelLiters: Math.round(totLiters),
        topItem: topProdEntry ? _stmtCleanParty(topProdEntry[0]) : null,
        topItemUsd: topProdEntry ? Math.round(topProdEntry[1]) : 0
      };
      const canExp01 = Boolean(rdlLens && rdlLens.expenses);
      if (canViewBooks) {
        facts.cashCollectedUsd = Math.round(totPaid);
        facts.realizationPct = realPct;
        if (canExp01) facts.directAndOpexUsd = Math.round(totExp);
      } else if (canExp01) {
        facts.directAndOpexUsd = Math.round(totExp);
      }
      kpis = canViewBooks ? [
        mkKpi('vol', 'Dispatched Volume', 'الكمية المنفذة', 'Volume exécuté', `${fmtNum(totQty, dt.qtyDp)} ${dt.qtyUnit}`, `${fmtNum(sales.length, 0)} ${isMfg ? 'loads' : dt.txPlural}`, `${fmtNum(sales.length, 0)} حركة`, `${fmtNum(sales.length, 0)} opérations`),
        mkKpi('rev', 'Gross Billing', 'إجمالي الفوترة', 'Facturation brute', fmtUsd(totRev), `Avg ${fmtUsd(totQty > 0 ? totRev / totQty : 0)} / ${dt.qtyUnit}`, `متوسط ${fmtUsd(totQty > 0 ? totRev / totQty : 0)}`, `Moy. ${fmtUsd(totQty > 0 ? totRev / totQty : 0)}`),
        mkKpi('paid', 'Cash Collected', 'التحصيل النقدي', 'Encaissements', fmtUsd(totPaid), `${realPct.toFixed(1)}% realization`, `${realPct.toFixed(1)}% نسبة تحصيل`, `${realPct.toFixed(1)}% encaissé`, realPct >= 75 ? 'pos' : 'neutral'),
        mkKpi('cost', 'Direct & OPEX', 'المصاريف والمشتريات', 'Coûts directs et OPEX', canExp01 ? fmtUsd(totExp) : 'Restricted', `${fmtNum(totLiters, 0)} L fuel`, `${fmtNum(totLiters, 0)} ليتر محروقات`, `${fmtNum(totLiters, 0)} L carburant`)
      ] : [
        mkKpi('vol', 'Dispatched Volume', 'الكمية المنفذة', 'Volume exécuté', `${fmtNum(totQty, dt.qtyDp)} ${dt.qtyUnit}`, `${fmtNum(sales.length, 0)} ${isMfg ? 'loads' : dt.txPlural}`, `${fmtNum(sales.length, 0)} حركة`, `${fmtNum(sales.length, 0)} opérations`),
        mkKpi('rev', 'Gross Billing', 'إجمالي الفوترة', 'Facturation brute', fmtUsd(totRev), topProdEntry ? topProdEntry[0] : dt.rcptDescDef, topProdEntry ? topProdEntry[0] : '', topProdEntry ? topProdEntry[0] : ''),
        mkKpi('avg', 'Average Rate', 'متوسط السعر', 'Tarif moyen', fmtUsd(totQty > 0 ? totRev / totQty : 0, 2), `Per ${dt.qtyUnit}`, `لكل ${dt.qtyUnit}`, `Par ${dt.qtyUnit}`),
        mkKpi('fuel', 'Diesel & Utility', 'استهلاك المحروقات', 'Carburant consommé', `${fmtNum(totLiters, 0)} L`, `${fmtNum(fuels.length, 0)} fills`, `${fmtNum(fuels.length, 0)} تعبئة`, `${fmtNum(fuels.length, 0)} pleins`)
      ];
    } else if (['02', '03', '04', '05'].includes(stmtId) && !stmtBooksKept(ctx)) {
      // Expenses, payroll and cash of this company are not in ISABI yet: no figure is given, as on the printed sheet.
      const nk = k => mkKpi(k, 'Not Kept in ISABI Yet', 'غير مسجل في ISABI بعد', 'Pas encore tenu dans ISABI', 'Not Kept Yet', 'Expenses, payroll and cash book not loaded', 'المصاريف والرواتب والصندوق غير محملة', 'Charges, paie et caisse non chargées');
      facts = { notKeptInIsabi: true };
      tieCheck = null;
      kpis = [nk('a'), nk('b'), nk('c'), nk('d')];
    } else if (stmtId === '02') {
      const asof = p.asof || p.to;
      windowMode = 'asof';
      windowLabelEn = `As at ${asof}`;
      windowLabelAr = `كما في ${asof}`;
      windowLabelFr = `Au ${asof}`;
      const B = computeBalanceSheetModel(ctx, asof);
      const retainedEarnings = B.retained;
      const fixedAssets = B.fixedAssets;
      const cashBank = B.till != null ? (B.till + B.bal('512')) : B.cashBank;
      const totalAssets = B.totalAssets;
      const liabClass4 = B.liab;
      const totalLiabEq = B.totalLiabEq;
      const varianceUsd = B.varianceUsd;
      const balanced = B.balanced;
      tieCheck = { balanced, varianceUsd, kind: 'bs' };
      facts = (canViewBooks && canViewProfit) ? {
        asOfDate: asof,
        totalAssetsUsd: Math.round(totalAssets),
        totalLiabilitiesAndEquityUsd: Math.round(totalLiabEq),
        cashAndBankClass5Usd: Math.round(cashBank),
        cashEntriesStillToMatchTillUsd: B.cashUnmatched != null ? Math.round(B.cashUnmatched) : undefined,
        receivables411Usd: Math.round(B.bal('411')),
        payables401Usd: Math.round(B.bal('401')),
        periodNetResult120Usd: Math.round(retainedEarnings),
        balanceSheetVarianceUsd: varianceUsd,
        balanced
      } : { restricted: true };
      kpis = (canViewBooks && canViewProfit) ? [
        mkKpi('assets', 'Total Assets', 'إجمالي الموجودات', 'Total actif', fmtUsdSigned(totalAssets), `Fixed ${fmtUsd(fixedAssets)}`, `ثابتة ${fmtUsd(fixedAssets)}`, `Immobilisé ${fmtUsd(fixedAssets)}`),
        mkKpi('liabeq', 'Liabilities & Equity', 'المطلوبات والرساميل', 'Passif et capitaux', fmtUsdSigned(totalLiabEq), `Payables ${fmtUsd(liabClass4)}`, `ذمم دائنة ${fmtUsd(liabClass4)}`, `Dettes ${fmtUsd(liabClass4)}`),
        mkKpi('cash', 'Cash & Bank (Class 5)', 'النقدية والبنوك', 'Trésorerie (Classe 5)', fmtUsdSigned(cashBank), 'Accounts 512 + 531', 'حسابات 512 و 531', 'Comptes 512 + 531', cashBank >= 0 ? 'pos' : 'neg'),
        mkKpi('tie', 'Balance Sheet Tie', 'مطابقة الميزانية', 'Équilibre du bilan', balanced ? '$0.00' : fmtUsd(varianceUsd, 2), balanced ? 'Classes 1-5 balanced' : 'Variance detected', balanced ? 'متوازنة بالكامل' : 'يوجد فرق', balanced ? 'Classes 1-5 équilibrées' : 'Écart détecté', balanced ? 'ok' : 'neg')
      ] : [
        mkKpi('assets', 'Total Assets', 'إجمالي الموجودات', 'Total actif', 'Restricted', 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste'),
        mkKpi('liabeq', 'Liabilities & Equity', 'المطلوبات والرساميل', 'Passif et capitaux', 'Restricted', 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste'),
        mkKpi('cash', 'Cash & Bank (Class 5)', 'النقدية والبنوك', 'Trésorerie (Classe 5)', 'Restricted', 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste'),
        mkKpi('tie', 'Balance Sheet Tie', 'مطابقة الميزانية', 'Équilibre du bilan', 'Restricted', 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste')
      ];
    } else if (stmtId === '03') {
      const I = computeIncomeModel(ctx, p.from, p.to, p.period || 'Month');
      const exp601 = I.tOf('601');
      const exp641 = I.tOf('641');
      const revTotal = I.revTot.total;
      const expTotal = I.expTot.total;
      const ebitda = revTotal - expTotal;
      const marginPct = revTotal > 0 ? Number(((ebitda / revTotal) * 100).toFixed(1)) : 0;
      facts = (canViewBooks && canViewProfit) ? {
        operatingRevenueClass7Usd: Math.round(revTotal),
        directCost601Usd: Math.round(exp601),
        maintenanceAndServicesUsd: Math.round(expTotal - exp601 - exp641),
        payroll641Usd: Math.round(exp641),
        operatingCostsClass6Usd: Math.round(expTotal),
        netOperatingIncomeUsd: Math.round(ebitda),
        operatingMarginPct: marginPct,
        periodGrain: p.period || 'Month'
      } : { restricted: true };
      kpis = (canViewBooks && canViewProfit) ? [
        mkKpi('rev', 'Operating Revenue', 'الإيرادات التشغيلية', 'Produits d’exploitation', fmtUsd(revTotal), 'Class 7 (701 + 706)', 'الفئة 7 (701 + 706)', 'Classe 7 (701 + 706)', 'pos'),
        mkKpi('exp', 'Operating Costs', 'الأعباء التشغيلية', 'Charges d’exploitation', fmtUsd(expTotal), `Direct 601: ${fmtUsd(exp601)}`, `مباشرة 601: ${fmtUsd(exp601)}`, `Directs 601 : ${fmtUsd(exp601)}`),
        mkKpi('ebitda', 'Net Operating Income', 'صافي النتيجة التشغيلية', 'Résultat d’exploitation', fmtUsdSigned(ebitda), `Payroll 641: ${fmtUsd(exp641)}`, `رواتب 641: ${fmtUsd(exp641)}`, `Paie 641 : ${fmtUsd(exp641)}`, ebitda >= 0 ? 'pos' : 'neg'),
        mkKpi('margin', 'Operating Margin', 'هامش التشغيل', 'Marge opérationnelle', `${marginPct.toFixed(1)}%`, `Columns by ${p.period || 'Month'}`, `موزعة حسب ${p.period || 'Month'}`, `Ventilé par ${p.period || 'Month'}`, marginPct >= 15 ? 'ok' : (marginPct >= 0 ? 'neutral' : 'neg'))
      ] : [
        mkKpi('rev', 'Operating Revenue', 'الإيرادات التشغيلية', 'Produits d’exploitation', 'Restricted', 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste'),
        mkKpi('exp', 'Operating Costs', 'الأعباء التشغيلية', 'Charges d’exploitation', 'Restricted', 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste'),
        mkKpi('ebitda', 'Net Operating Income', 'صافي النتيجة التشغيلية', 'Résultat d’exploitation', 'Restricted', 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste'),
        mkKpi('margin', 'Operating Margin', 'هامش التشغيل', 'Marge opérationnelle', 'Restricted', 'Restricted by seat permissions', 'مقيد حسب صلاحيات المقعد', 'Restreint selon les droits du poste')
      ];
    } else if (stmtId === '04') {
      // The same cash legs as the printed sheet (the statements ledger, on transaction date).
      const C = computeCashFlowModel(ctx, p.from, p.to, p.period || 'Month');
      const tl = k => C.lines[k].total;
      const custIn = tl('custIn');
      const rmOut = tl('rmOut');
      const fuelOut = tl('fuelOut');
      const expOut = tl('expOut') + tl('commOut') + tl('other');
      const payOut = tl('payOut');
      const netCf = C.opNet;
      facts = {
        collectionsInUsd: canViewBooks ? Math.round(custIn) : undefined,
        supplierPaymentsOutUsd: canViewBooks ? Math.round(Math.abs(rmOut)) : undefined,
        fuelAndOpexOutUsd: Math.round(Math.abs(fuelOut + expOut)),
        payrollDisbursedOutUsd: Math.round(Math.abs(payOut)),
        netOperatingCashFlowUsd: canViewBooks ? Math.round(netCf) : undefined,
        netChangeInCashUsd: canViewBooks ? Math.round(C.net) : undefined,
        cashEntriesStillToMatchTillUsd: (canViewBooks && C.unmatched != null) ? Math.round(C.unmatched) : undefined,
        periodGrain: p.period || 'Month'
      };
      kpis = [
        mkKpi('in', 'Cash Collections', 'التحصيلات النقدية', 'Encaissements clients', canViewBooks ? fmtUsdSigned(custIn) : 'Restricted', `${fmtNum(C.lines.custIn.n, 0)} entries`, `${fmtNum(C.lines.custIn.n, 0)} حركة`, `${fmtNum(C.lines.custIn.n, 0)} mouvements`, 'pos'),
        mkKpi('sup', 'Supplier Outflows', 'تسديدات الموردين', 'Décaissements fournisseurs', canViewBooks ? fmtUsdSigned(rmOut) : 'Restricted', 'Direct supply & settlements', 'مشتريات وتسديدات', 'Achats et règlements'),
        mkKpi('opex', 'OPEX, Fuel & Payroll', 'المصاريف والرواتب', 'OPEX, carburant et paie', fmtUsdSigned(fuelOut + expOut + payOut), `Payroll ${fmtUsd(Math.abs(payOut))}`, `رواتب ${fmtUsd(Math.abs(payOut))}`, `Paie ${fmtUsd(Math.abs(payOut))}`),
        mkKpi('net', 'Net Operating Cash', 'صافي التدفق النقدي', 'Flux net d’exploitation', canViewBooks ? fmtUsdSigned(netCf) : 'Restricted', 'Direct method', 'الطريقة المباشرة', 'Méthode directe', netCf >= 0 ? 'ok' : 'neg')
      ];
    } else if (stmtId === '05') {
      const T = computeTrialBalanceModel(ctx, p.from, p.to);
      const tOpenDr = T.t.openDr, tOpenCr = T.t.openCr, tPerDr = T.t.perDr, tPerCr = T.t.perCr, tCloseDr = T.t.closeDr, tCloseCr = T.t.closeCr;
      const acctCount = T.rows.length;
      const varianceUsd = T.varianceUsd;
      const balanced = T.balanced;
      tieCheck = { balanced, varianceUsd, kind: 'tb' };
      facts = {
        coaAccountsCount: acctCount,
        openingDebitUsd: Math.round(tOpenDr),
        openingCreditUsd: Math.round(tOpenCr),
        periodDebitUsd: Math.round(tPerDr),
        periodCreditUsd: Math.round(tPerCr),
        closingDebitUsd: Math.round(tCloseDr),
        closingCreditUsd: Math.round(tCloseCr),
        trialBalanceVarianceUsd: varianceUsd,
        balanced
      };
      kpis = [
        mkKpi('open', 'Opening Trial Balance', 'رصيد الافتتاح', 'Solde d’ouverture', fmtUsd(tOpenDr), `${acctCount} GL accounts`, `${acctCount} حساب عام`, `${acctCount} comptes généraux`),
        mkKpi('per', 'Period Movement', 'حركة الفترة', 'Mouvements période', fmtUsd(tPerDr), `Cr ${fmtUsd(tPerCr)}`, `دائن ${fmtUsd(tPerCr)}`, `Crédit ${fmtUsd(tPerCr)}`),
        mkKpi('close', 'Closing Trial Balance', 'ميزان الإقفال', 'Balance de clôture', fmtUsd(tCloseDr), `Cr ${fmtUsd(tCloseCr)}`, `دائن ${fmtUsd(tCloseCr)}`, `Crédit ${fmtUsd(tCloseCr)}`),
        mkKpi('tie', 'Debit vs Credit Tie', 'مطابقة المدين والدائن', 'Équilibre Débit / Crédit', balanced ? '$0.00' : fmtUsd(varianceUsd, 2), balanced ? 'Classes 1-7 balanced' : 'Out of balance', balanced ? 'متوازن بالكامل' : 'غير متوازن', balanced ? 'Classes 1-7 équilibrées' : 'Écart détecté', balanced ? 'ok' : 'neg')
      ];
    } else if (stmtId === '06') {
      const allJes = buildJournalEntries(ctx, p.to).filter(j => {
        if (!inWindow(j.date, p.from, p.to)) return false;
        if (p.account && p.account !== 'ALL' && j.acct_code !== p.account) return false;
        return true;
      });
      const totDr = allJes.reduce((s, j) => s + j.debit, 0);
      const totCr = allJes.reduce((s, j) => s + j.credit, 0);
      const isAllAccts = !p.account || p.account === 'ALL';
      const varianceUsd = Math.round(Math.abs(totDr - totCr) * 100) / 100;
      const balanced = !isAllAccts || varianceUsd < 0.02;
      if (isAllAccts) tieCheck = { balanced, varianceUsd, kind: 'je' };
      facts = {
        journalLines: allJes.length,
        accountFilter: p.account || 'ALL',
        totalDebitUsd: Math.round(totDr),
        totalCreditUsd: Math.round(totCr),
        journalVarianceUsd: isAllAccts ? varianceUsd : null,
        balanced
      };
      kpis = [
        mkKpi('cnt', 'Journal Postings', 'قيود اليومية', 'Lignes de journal', fmtNum(allJes.length, 0), p.account === 'ALL' ? 'All GL accounts' : `Account ${p.account}`, p.account === 'ALL' ? 'كافة الحسابات' : `حساب ${p.account}`, p.account === 'ALL' ? 'Tous les comptes' : `Compte ${p.account}`),
        mkKpi('dr', 'Total Debits', 'إجمالي المدين', 'Total débits', fmtUsd(totDr, 2), 'Posted period debits', 'حركات مدينة مرحلة', 'Débits comptabilisés'),
        mkKpi('cr', 'Total Credits', 'إجمالي الدائن', 'Total crédits', fmtUsd(totCr, 2), 'Posted period credits', 'حركات دائنة مرحلة', 'Crédits comptabilisés'),
        mkKpi('tie', isAllAccts ? 'Double-Entry Tie' : 'Net Account Movement', isAllAccts ? 'توازن القيد المزدوج' : 'صافي حركة الحساب', isAllAccts ? 'Équilibre partie double' : 'Mouvement net', isAllAccts ? (balanced ? '$0.00' : fmtUsd(varianceUsd, 2)) : fmtUsdSigned(totDr - totCr, 2), isAllAccts ? 'Balanced Dr = Cr' : `Account ${p.account}`, isAllAccts ? 'المدين يساوي الدائن' : `حساب ${p.account}`, isAllAccts ? 'Débit = Crédit' : `Compte ${p.account}`, isAllAccts && balanced ? 'ok' : 'neutral')
      ];
    } else if (stmtId === '07') {
      const { effSub: effSub07, openDr, openCr, periodRows, totDr, totCr } = computeSubAccountWindow(ctx, p);
      const pCount = periodRows.length;
      const openBal = openDr - openCr;
      const closeBal = openBal + totDr - totCr;
      facts = {
        accountFilter: p.account || 'ALL',
        subAccountFilter: effSub07 || 'ALL',
        periodLines: pCount,
        openingBalanceUsd: Math.round(openBal),
        periodDebitUsd: Math.round(totDr),
        periodCreditUsd: Math.round(totCr),
        closingBalanceUsd: Math.round(closeBal)
      };
      kpis = [
        mkKpi('open', 'Opening Balance', 'رصيد مدور', 'Solde d’ouverture', fmtUsdSigned(openBal, 2), `Before ${p.from}`, `قبل ${p.from}`, `Avant ${p.from}`),
        mkKpi('dr', 'Period Debits', 'مدين الفترة', 'Débits période', fmtUsd(totDr, 2), `${fmtNum(pCount, 0)} lines`, `${fmtNum(pCount, 0)} حركة`, `${fmtNum(pCount, 0)} lignes`),
        mkKpi('cr', 'Period Credits', 'دائن الفترة', 'Crédits période', fmtUsd(totCr, 2), effSub07 === 'ALL' ? 'All sub-accounts' : effSub07, effSub07 === 'ALL' ? 'كافة الحسابات الفرعية' : effSub07, effSub07 === 'ALL' ? 'Tous sous-comptes' : effSub07),
        mkKpi('close', 'Closing Balance', 'الرصيد الختامي', 'Solde de clôture', fmtUsdSigned(closeBal, 2), `Account ${p.account || 'ALL'}`, `حساب ${p.account || 'ALL'}`, `Compte ${p.account || 'ALL'}`)
      ];
    } else if (stmtId === '08') {
      const effCust08 = _rdlResolveFilterName(ctx, 'customer', p.customer, ctx.customers);
      const rows = ctx.salesAll.filter(r => {
        if (!inWindow(rowDate(r, ctx.basis), p.from, p.to)) return false;
        if (effCust08 && effCust08 !== 'ALL' && r.customer !== effCust08) return false;
        if (p.product && p.product !== 'ALL' && r.product !== p.product) return false;
        if (p.site && p.site !== 'ALL' && r.site !== p.site) return false;
        return true;
      });
      const totQty = rows.reduce((s, r) => s + Number(r.qty || 0), 0);
      const totGross = rows.reduce((s, r) => s + Number(r.total_usd || 0), 0);
      const totPaid = rows.reduce((s, r) => s + Number(r.paid_usd || 0), 0);
      const byCust = new Map();
      rows.forEach(r => byCust.set(r.customer || 'Walk-in', (byCust.get(r.customer || 'Walk-in') || 0) + Number(r.total_usd || 0)));
      const topCust = [...byCust.entries()].sort((a, b) => b[1] - a[1])[0] || null;
      facts = {
        salesCount: rows.length,
        volume: Number(totQty.toFixed(dt.qtyDp)),
        volumeUnit: dt.qtyUnit,
        totalSalesUsd: Math.round(totGross),
        avgUnitUsd: totQty > 0 ? Number((totGross / totQty).toFixed(2)) : 0,
        topCustomer: topCust ? _stmtCleanParty(topCust[0]) : null,
        topCustomerUsd: topCust ? Math.round(topCust[1]) : 0
      };
      if (canViewBooks) {
        facts.paidAtSaleUsd = Math.round(totPaid);
        facts.creditBilledUsd = Math.round(totGross - totPaid);
      }
      kpis = [
        mkKpi('cnt', 'Sales Entries', 'عدد المبيعات', 'Lignes de vente', fmtNum(rows.length, 0), `${fmtNum(totQty, dt.qtyDp)} ${dt.qtyUnit}`, `${fmtNum(totQty, dt.qtyDp)} ${dt.qtyUnit}`, `${fmtNum(totQty, dt.qtyDp)} ${dt.qtyUnit}`),
        mkKpi('gross', 'Total Sales', 'إجمالي المبيعات', 'Total des ventes', fmtUsd(totGross, 2), `Avg ${fmtUsd(totQty > 0 ? totGross / totQty : 0, 2)}`, `متوسط ${fmtUsd(totQty > 0 ? totGross / totQty : 0, 2)}`, `Moy. ${fmtUsd(totQty > 0 ? totGross / totQty : 0, 2)}`, 'pos'),
        mkKpi('paid', canViewBooks ? 'Settled on Ticket' : 'Top Account', canViewBooks ? 'مسدد فوري' : 'أكبر زبون', canViewBooks ? 'Réglé comptant' : 'Client principal', canViewBooks ? fmtUsd(totPaid, 2) : (topCust ? topCust[0] : '-'), topCust ? _stmtCleanParty(topCust[0]) : 'All customers', topCust ? _stmtCleanParty(topCust[0]) : 'كافة الزبائن', topCust ? _stmtCleanParty(topCust[0]) : 'Tous clients'),
        mkKpi('bal', canViewBooks ? 'Credit Billed' : 'Filtered Scope', canViewBooks ? 'مبيعات آجلة' : 'نطاق التصفية', canViewBooks ? 'Facturé à crédit' : 'Périmètre filtré', canViewBooks ? fmtUsd(totGross - totPaid, 2) : (p.customer === 'ALL' ? 'All' : p.customer), p.site === 'ALL' ? 'All locations' : p.site, p.site === 'ALL' ? 'كافة المواقع' : p.site, p.site === 'ALL' ? 'Tous sites' : p.site)
      ];
    } else if (stmtId === '09') {
      const effSup09 = _rdlResolveFilterName(ctx, 'supplier', p.supplier, ctx.suppliers);
      const rows = ctx.expAll.filter(r => {
        if (!inWindow(rowDate(r, ctx.basis), p.from, p.to)) return false;
        if (effSup09 && effSup09 !== 'ALL' && r.supplier !== effSup09) return false;
        if (p.category && p.category !== 'ALL' && r.category !== p.category) return false;
        return true;
      });
      const totNet = rows.reduce((s, r) => s + (Number(r.total_usd || 0) - Number(r.vat_usd || 0)), 0);
      const totVat = rows.reduce((s, r) => s + Number(r.vat_usd || 0), 0);
      const totGross = rows.reduce((s, r) => s + Number(r.total_usd || 0), 0);
      const totPaid = rows.reduce((s, r) => s + Number(r.paid_usd || 0), 0);
      const byCat = new Map();
      rows.forEach(r => byCat.set(r.category || 'General', (byCat.get(r.category || 'General') || 0) + Number(r.total_usd || 0)));
      const topCat = [...byCat.entries()].sort((a, b) => b[1] - a[1])[0] || null;
      const canTax09 = Boolean(rdlLens && rdlLens.tax);
      facts = {
        voucherCount: rows.length,
        netExpenseUsd: canTax09 ? Math.round(totNet) : undefined,
        inputVatUsd: canTax09 ? Math.round(totVat) : undefined,
        totalExpenseUsd: Math.round(totGross),
        paidExpenseUsd: canViewBooks ? Math.round(totPaid) : undefined,
        unpaidCreditExpenseUsd: canViewBooks ? Math.round(totGross - totPaid) : undefined,
        topCategory: topCat ? _stmtCleanParty(topCat[0]) : null,
        topCategoryUsd: topCat ? Math.round(topCat[1]) : 0
      };
      kpis = [
        mkKpi('cnt', 'Expense Vouchers', 'سندات المصاريف', 'Pièces de charges', fmtNum(rows.length, 0), topCat ? topCat[0] : 'All categories', topCat ? topCat[0] : 'كافة الفئات', topCat ? topCat[0] : 'Toutes catégories'),
        mkKpi('net', 'Net Expenses', 'صافي المصاريف', 'Charges HT', canTax09 ? fmtUsd(totNet, 2) : 'Restricted', canTax09 ? `VAT ${fmtUsd(totVat, 2)}` : 'Restricted', canTax09 ? `ضريبة ${fmtUsd(totVat, 2)}` : 'مقيد', canTax09 ? `TVA ${fmtUsd(totVat, 2)}` : 'Restreint'),
        mkKpi('tot', 'Total Expenses', 'إجمالي المصاريف', 'Total charges', fmtUsd(totGross, 2), p.supplier === 'ALL' ? 'All vendors' : p.supplier, p.supplier === 'ALL' ? 'كافة الموردين' : p.supplier, p.supplier === 'ALL' ? 'Tous fournisseurs' : p.supplier),
        mkKpi('ap', 'Credit Balance', 'ذمم غير مسددة', 'Solde à payer', canViewBooks ? fmtUsd(totGross - totPaid, 2) : 'Restricted', canViewBooks ? `Paid ${fmtUsd(totPaid, 0)}` : 'Books restricted', canViewBooks ? `مسدد ${fmtUsd(totPaid, 0)}` : 'مقيد', canViewBooks ? `Payé ${fmtUsd(totPaid, 0)}` : 'Restreint')
      ];
    } else if (stmtId === '10') {
      const effStaff10 = _rdlResolveFilterName(ctx, 'staff', p.staff, ctx.staff);
      const rows = ctx.payAll.filter(r => {
        if (!inWindow(rowDate(r, ctx.basis), p.from, p.to)) return false;
        if (effStaff10 && effStaff10 !== 'ALL' && r.staff !== effStaff10) return false;
        return true;
      });
      const regCalc = (typeof window !== 'undefined' && typeof window.__mfgComputeStaffPayrollRegister === 'function')
        ? window.__mfgComputeStaffPayrollRegister({ activeRange: { from: p.from, to: p.to }, inProgressPick: null })
        : null;
      const staffEarnRows = _rdlMergeStaffEarnRows(regCalc && regCalc.staffRows, ctx, effStaff10);
      const sumEarned = staffEarnRows.reduce((s, r) => s + Number(r.earnings || 0), 0);
      const sumDed = staffEarnRows.reduce((s, r) => s + Number(r.late_ded || 0) + Number(r.abs_ded || 0) + Number(r.ded || 0), 0);
      const totPaid = rows.reduce((s, r) => s + Number(r.paid_usd || 0), 0);
      const sumBal = staffEarnRows.reduce((s, r) => s + Number(r.balance || 0), 0);
      const E10 = (typeof window !== 'undefined' && window.MFG_ENTERPRISE) || {};
      const bridge10 = (typeof window !== 'undefined' && window.__mfgAttPayrollBridge) || null;
      const bridge10HasFn = Boolean(bridge10 && typeof bridge10.canViewPayrollDollarAmounts === 'function');
      const ent10HasFn = typeof E10.canViewPayrollDollarAmounts === 'function';
      const bridgeCanPay10 = bridge10HasFn ? Boolean(bridge10.canViewPayrollDollarAmounts()) : false;
      const entCanPay10 = ent10HasFn ? Boolean(E10.STATE && E10.STATE.authed && E10.canViewPayrollDollarAmounts()) : false;
      const canPayUsd10 = Boolean((bridge10HasFn || ent10HasFn) && (!E10 || !E10.STATE || E10.STATE.authed) && (!bridge10HasFn || bridgeCanPay10) && (!ent10HasFn || entCanPay10));
      facts = {
        staffCount: staffEarnRows.length || uniqCount(rows.map(r => r.staff)),
        disbursementVouchers: rows.length,
        netEarnedUsd: canPayUsd10 ? Math.round(sumEarned || totPaid) : null,
        deductionsUsd: canPayUsd10 ? Math.round(sumDed) : null,
        disbursedUsd: canPayUsd10 ? Math.round(totPaid) : null,
        remainingPayrollBalanceUsd: canPayUsd10 ? Math.round(sumBal) : null
      };
      kpis = [
        mkKpi('staff', 'Active Staff', 'الموظفون الفعالون', 'Effectif actif', fmtNum(facts.staffCount, 0), `${fmtNum(rows.length, 0)} vouchers`, `${fmtNum(rows.length, 0)} سند صرف`, `${fmtNum(rows.length, 0)} décaissements`),
        mkKpi('earn', 'Net Earned', 'صافي الاستحقاق', 'Net acquis', canPayUsd10 ? fmtUsd(sumEarned || totPaid, 2) : 'Restricted', canPayUsd10 ? `Deductions ${fmtUsd(sumDed, 0)}` : 'Restricted', canPayUsd10 ? `حسميات ${fmtUsd(sumDed, 0)}` : 'مقيّد', canPayUsd10 ? `Retenues ${fmtUsd(sumDed, 0)}` : 'Restreint'),
        mkKpi('paid', 'Salary Disbursed', 'الرواتب المصروفة', 'Salaires versés', canPayUsd10 ? fmtUsd(totPaid, 2) : 'Restricted', 'Account 641 / 421', 'حساب 641 / 421', 'Comptes 641 / 421'),
        mkKpi('bal', 'Remaining Balance', 'الرصيد المتبقي', 'Solde restant', canPayUsd10 ? fmtUsdSigned(sumBal, 2) : 'Restricted', p.staff === 'ALL' ? 'All staff' : p.staff, p.staff === 'ALL' ? 'كافة الموظفين' : p.staff, p.staff === 'ALL' ? 'Tout le personnel' : p.staff)
      ];
    } else if (stmtId === '11') {
      const effSup11 = _rdlResolveFilterName(ctx, 'supplier', p.supplier, ctx.suppliers);
      const rows = ctx.rmAll.filter(r => {
        if (!inWindow(rowDate(r, ctx.basis), p.from, p.to)) return false;
        if (effSup11 && effSup11 !== 'ALL' && r.supplier !== effSup11) return false;
        return true;
      });
      const totQty = rows.reduce((s, r) => s + Number(r.qty || 0), 0);
      const totUsd = rows.reduce((s, r) => s + Number(r.total_usd || 0), 0);
      const totPaid = rows.reduce((s, r) => s + Number(r.paid_usd || 0), 0);
      const bySup = new Map();
      rows.forEach(r => bySup.set(r.supplier || 'Supplier', (bySup.get(r.supplier || 'Supplier') || 0) + Number(r.total_usd || 0)));
      const topSup = [...bySup.entries()].sort((a, b) => b[1] - a[1])[0] || null;
      facts = {
        intakeDeliveries: rows.length,
        totalQty: Number(totQty.toFixed(2)),
        totalIntakeUsd: Math.round(totUsd),
        paidIntakeUsd: canViewBooks ? Math.round(totPaid) : undefined,
        creditPayableUsd: canViewBooks ? Math.round(totUsd - totPaid) : undefined,
        topSupplier: topSup ? _stmtCleanParty(topSup[0]) : null,
        topSupplierUsd: topSup ? Math.round(topSup[1]) : 0
      };
      kpis = [
        mkKpi('cnt', 'Intake Deliveries', 'توريدات مستلمة', 'Livraisons reçues', fmtNum(rows.length, 0), topSup ? topSup[0] : 'All suppliers', topSup ? topSup[0] : 'كافة الموردين', topSup ? topSup[0] : 'Tous fournisseurs'),
        mkKpi('qty', 'Total Quantity', 'إجمالي الكمية', 'Quantité totale', fmtNum(totQty, 2), 'Ton / m³', 'طن / م³', 'Tonnes / m³'),
        mkKpi('tot', 'Total Intake Value', 'قيمة التوريدات', 'Valeur des entrées', fmtUsd(totUsd, 2), `Avg ${fmtUsd(totQty > 0 ? totUsd / totQty : 0, 2)}`, `متوسط ${fmtUsd(totQty > 0 ? totUsd / totQty : 0, 2)}`, `Moy. ${fmtUsd(totQty > 0 ? totUsd / totQty : 0, 2)}`),
        mkKpi('bal', canViewBooks ? 'Credit Payable' : 'Average Unit Cost', canViewBooks ? 'ذمم التوريد' : 'متوسط الكلفة', canViewBooks ? 'À payer fournisseurs' : 'Coût unitaire moy.', canViewBooks ? fmtUsd(totUsd - totPaid, 2) : fmtUsd(totQty > 0 ? totUsd / totQty : 0, 2), canViewBooks ? `Paid ${fmtUsd(totPaid, 0)}` : 'Unit cost', canViewBooks ? `مسدد ${fmtUsd(totPaid, 0)}` : 'سعر الوحدة', canViewBooks ? `Payé ${fmtUsd(totPaid, 0)}` : 'Coût unitaire')
      ];
    } else if (stmtId === '12') {
      const rows = ctx.fuelAll.filter(r => {
        if (!inWindow(rowDate(r, ctx.basis), p.from, p.to)) return false;
        if (p.equipType && p.equipType !== 'ALL' && r.equip_type !== p.equipType) return false;
        if (p.equipment && p.equipment !== 'ALL' && r.equip !== p.equipment) return false;
        if (p.driver && p.driver !== 'ALL' && r.driver !== p.driver) return false;
        return true;
      });
      const totLiters = rows.reduce((s, r) => s + Number(r.liters || 0), 0);
      const totUsd = rows.reduce((s, r) => s + Number(r.total_usd || 0), 0); // purchase cost of the diesel drawn, as on the sheet
      // Average rate over the litres that carry a value, exactly as the sheet footer (a lubricant or refill slip,
      // or a company with no priced diesel purchase, has none: it is counted, said, and left out of the rate).
      const pricedLitersK = rows.reduce((s, r) => s + (Number(r.total_usd) > 0 ? Number(r.liters || 0) - Number(r.station_l || 0) : 0), 0);
      // Fuel money and $/L only for a seat that may read diesel purchases (decided at print time). For a seat that
      // may not, slips carry no value because it is withheld, not missing: nothing is counted as "without a value".
      const mayFuelK = makeFuelMoneyGate();
      const fuelMoneyOk = !rows.some(r => !mayFuelK(r.co));
      // A station fill is valued on its expense line, so it is not a fill "without a value".
      const unpricedFillsK = fuelMoneyOk ? rows.filter(r => !(Number(r.total_usd) > 0) && !r.station_fill).length : 0;
      const byEq = new Map();
      rows.forEach(r => byEq.set(r.equip || 'Unit', (byEq.get(r.equip || 'Unit') || 0) + Number(r.liters || 0)));
      const topEq = [...byEq.entries()].sort((a, b) => b[1] - a[1])[0] || null;
      facts = {
        dispensingFills: rows.length,
        dieselLiters: Number(totLiters.toFixed(1)),
        totalFuelUsd: fuelMoneyOk ? Math.round(totUsd) : null,
        avgRatePerLiterUsd: (fuelMoneyOk && pricedLitersK > 0) ? Number((totUsd / pricedLitersK).toFixed(2)) : null,
        fillsWithoutPrice: unpricedFillsK,
        topEquipment: topEq ? _stmtCleanParty(topEq[0]) : null,
        topEquipmentLiters: topEq ? Math.round(topEq[1]) : 0
      };
      kpis = [
        mkKpi('cnt', 'Dispensing Fills', 'عمليات التعبئة', 'Pleins distribués', fmtNum(rows.length, 0), p.equipType === 'ALL' ? 'All fleet types' : p.equipType, p.equipType === 'ALL' ? 'كافة الآليات' : p.equipType, p.equipType === 'ALL' ? 'Toute la flotte' : p.equipType),
        mkKpi('lit', 'Diesel Drawn', 'المحروقات المسحوبة', 'Litres consommés', `${fmtNum(totLiters, 1)} L`, topEq ? `Top: ${topEq[0]}` : 'Bulk tank', topEq ? `الأعلى: ${topEq[0]}` : 'خزان المحروقات', topEq ? `Top : ${topEq[0]}` : 'Cuve principale'),
        mkKpi('usd', 'Total Fuel Cost', 'إجمالي كلفة الوقود', 'Coût carburant total', fuelMoneyOk ? fmtUsd(totUsd, 2) : '-',
          unpricedFillsK > 0 ? `At tank purchase cost · ${fmtNum(unpricedFillsK, 0)} fills without a value` : 'At tank purchase cost, as booked',
          unpricedFillsK > 0 ? `بكلفة شراء المازوت في الخزان · ${fmtNum(unpricedFillsK, 0)} تعبئة بلا قيمة` : 'بكلفة شراء المازوت في الخزان، كما في القيود',
          unpricedFillsK > 0 ? `Au coût d'achat du stock en cuve · ${fmtNum(unpricedFillsK, 0)} pleins sans valeur` : 'Au coût d\'achat du stock en cuve, comme comptabilisé'),
        mkKpi('rate', 'Average Rate', 'متوسط سعر الليتر', 'Prix moyen / L', (fuelMoneyOk && totUsd > 0 && pricedLitersK > 0) ? `${fmtUsd(totUsd / pricedLitersK, 2)}/L` : '-', p.equipment === 'ALL' ? 'All units' : p.equipment, p.equipment === 'ALL' ? 'كافة الوحدات' : p.equipment, p.equipment === 'ALL' ? 'Toutes unités' : p.equipment)
      ];
    } else if (stmtId === '13') {
      const asof = p.asof || p.to;
      windowMode = 'asof';
      windowLabelEn = `As at ${asof}`;
      windowLabelAr = `كما في ${asof}`;
      windowLabelFr = `Au ${asof}`;
      const custFilter = _rdlResolveFilterName(ctx, 'customer', p.customer, ctx.customers);
      const asofMs = new Date(asof + 'T00:00:00Z').getTime() || Date.now();
      const byCust = new Map();
      const ensureCust = (c, d) => {
        if (!byCust.has(c)) byCust.set(c, { customer: c, posTickets: [], crReturnUsd: 0, paid: 0, billed: 0, b0_30: 0, b31_60: 0, b61_90: 0, b90p: 0, totalBal: 0, lastDate: d });
        const g = byCust.get(c);
        if (d > g.lastDate) g.lastDate = d;
        return g;
      };
      (ctx.arLedgerAll || ctx.salesAll).forEach(r => {
        const d = rowDate(r, ctx.basis);
        if (!d || d > asof) return;
        const c = r.customer || 'Walk-in Customer';
        if (custFilter && custFilter !== 'ALL' && c !== custFilter) return;
        if (r.is_receipt_row) { if (canViewBooks) ensureCust(c, d).paid += Number(r.paid_usd || 0); }
        else if (r.is_credit) {
          const tot = Number(r.total_usd || 0);
          if (Math.abs(tot) < 0.005) return;
          const g = ensureCust(c, d);
          g.billed += tot;
          if (tot > 0) g.posTickets.push({ d, amt: tot });
          else g.crReturnUsd += Math.abs(tot);
        }
      });
      byCust.forEach(g => {
        g.posTickets.sort((a, b) => a.d.localeCompare(b.d));
        const totalCredits = g.paid + g.crReturnUsd;
        let pool = Math.max(0, totalCredits);
        g.posTickets.forEach(tk => {
          const used = Math.min(pool, tk.amt);
          pool -= used;
          const rem = tk.amt - used;
          if (rem > 0.005) {
            const ageDays = Math.max(0, Math.floor((asofMs - (new Date(tk.d + 'T00:00:00Z').getTime() || asofMs)) / 86400000));
            if (ageDays <= 30) g.b0_30 += rem;
            else if (ageDays <= 60) g.b31_60 += rem;
            else if (ageDays <= 90) g.b61_90 += rem;
            else g.b90p += rem;
          }
        });
        if (pool > 0.005) g.b0_30 -= pool;
        if (totalCredits < -0.005) g.b0_30 += Math.abs(totalCredits);
        g.totalBal = g.billed - g.paid;
      });
      const rows = [...byCust.values()]
        .filter(g => canViewBooks ? (Math.abs(g.totalBal) > 0.01 || Math.abs(g.billed) > 0.01 || Math.abs(g.paid) > 0.01) : Math.abs(g.billed) > 0.01)
        .sort((a, b) => canViewBooks ? (b.totalBal - a.totalBal) : (b.billed - a.billed))
        .slice(0, 450);
      const sum = k => rows.reduce((s, r) => s + r[k], 0);
      const netAr = sum('totalBal');
      const b0_30 = sum('b0_30');
      const b31_90 = sum('b31_60') + sum('b61_90');
      const b90p = sum('b90p');
      const topDebtor = rows[0] || null;
      facts = {
        asOfDate: asof,
        customerAccounts: rows.length,
        creditBilledUsd: Math.round(sum('billed')),
        settledUsd: canViewBooks ? Math.round(sum('paid')) : undefined,
        bucket0To30Usd: canViewBooks ? Math.round(b0_30) : undefined,
        bucket31To90Usd: canViewBooks ? Math.round(b31_90) : undefined,
        bucketOver90Usd: canViewBooks ? Math.round(b90p) : undefined,
        netReceivable411Usd: canViewBooks ? Math.round(netAr) : undefined,
        topDebtor: (canViewBooks && topDebtor) ? _stmtCleanParty(topDebtor.customer) : null,
        topDebtorUsd: (canViewBooks && topDebtor) ? Math.round(topDebtor.totalBal) : undefined
      };
      kpis = [
        mkKpi('net', 'Net Receivables', 'صافي الذمم المدينة', 'Créances nettes (411)', canViewBooks ? fmtUsdSigned(netAr) : 'Restricted', `${rows.length} accounts`, `${rows.length} حساب زبون`, `${rows.length} comptes clients`),
        mkKpi('cur', 'Current (0-30d)', 'جاري (0-30 يوم)', 'Courant (0-30 j)', canViewBooks ? fmtUsdSigned(b0_30) : 'Restricted', 'FIFO allocation', 'تخصيص الوارد أولاً', 'Allocation FIFO', 'pos'),
        mkKpi('mid', '31-90 Days', '31 إلى 90 يوماً', '31 à 90 jours', canViewBooks ? fmtUsdSigned(b31_90) : 'Restricted', 'Active follow-up', 'متابعة تحصيل', 'Relance active'),
        mkKpi('old', 'Over 90 Days', 'أكثر من 90 يوماً', 'Plus de 90 jours', canViewBooks ? fmtUsdSigned(b90p) : 'Restricted', (canViewBooks && topDebtor) ? _stmtCleanParty(topDebtor.customer) : 'Aged bucket', (canViewBooks && topDebtor) ? _stmtCleanParty(topDebtor.customer) : 'ذمم متأخرة', (canViewBooks && topDebtor) ? _stmtCleanParty(topDebtor.customer) : 'Créances échues', (canViewBooks && b90p > 0) ? 'neg' : 'ok')
      ];
    } else if (stmtId === '14') {
      const rawFilterCust14 = (p.customer && p.customer !== 'ALL') ? p.customer : (ctx.customers[0] || dt.custDefault);
      const custName = _rdlResolveFilterName(ctx, 'customer', rawFilterCust14, ctx.customers);
      const allCustRows = (ctx.arLedgerAll || ctx.salesAll).filter(r => r.customer === custName && ((canViewBooks && r.is_receipt_row) || r.is_credit));
      let openDr = 0, openCr = 0, totDr = 0, totCr = 0, totQty = 0, pCount = 0;
      const periodRows14 = [];
      allCustRows.forEach(r => {
        const d = rowDate(r, ctx.basis);
        if (d < p.from) { openDr += Number(r.total_usd || 0); openCr += Number(r.paid_usd || 0); }
        else if (d <= p.to) { totDr += Number(r.total_usd || 0); totCr += Number(r.paid_usd || 0); totQty += Number(r.qty || 0); pCount += 1; periodRows14.push(r); }
      });
      const openBal = openDr - openCr;
      const closeBal = openBal + totDr - totCr;
      const bd14Snap = _computeStmt14PeriodBreakdown(periodRows14, canViewBooks);
      facts = {
        customer: _stmtCleanParty(custName),
        periodEntries: pCount,
        dispatchedQty: Number(totQty.toFixed(dt.qtyDp)),
        qtyUnit: dt.qtyUnit,
        openingBalanceUsd: canViewBooks ? Math.round(openBal) : undefined,
        periodBilledUsd: Math.round(totDr),
        periodSettledUsd: canViewBooks ? Math.round(totCr) : undefined,
        periodCashReceivedUsd: (canViewBooks && bd14Snap.hasPeriodDiscounts) ? Math.round(bd14Snap.totCashReceived) : undefined,
        periodDiscountsUsd: (canViewBooks && bd14Snap.hasPeriodDiscounts) ? Math.round(bd14Snap.totDiscount) : undefined,
        closingBalanceUsd: canViewBooks ? Math.round(closeBal) : undefined
      };
      kpis = [
        mkKpi('open', 'Opening Balance', 'رصيد مدور', 'Solde d’ouverture', canViewBooks ? fmtUsdSigned(openBal, 2) : 'Restricted', _stmtCleanParty(custName), _stmtCleanParty(custName), _stmtCleanParty(custName)),
        mkKpi('dr', 'Period Billed', 'فوترة الفترة', 'Facturé période', fmtUsd(totDr, 2), `${fmtNum(totQty, dt.qtyDp)} ${dt.qtyUnit}`, `${fmtNum(totQty, dt.qtyDp)} ${dt.qtyUnit}`, `${fmtNum(totQty, dt.qtyDp)} ${dt.qtyUnit}`),
        mkKpi('cr', 'Period Settled', 'تسديدات الفترة', 'Réglé période', canViewBooks ? fmtUsd(totCr, 2) : 'Restricted', `${fmtNum(pCount, 0)} entries`, `${fmtNum(pCount, 0)} حركة`, `${fmtNum(pCount, 0)} lignes`, 'pos'),
        mkKpi('close', 'Closing Balance', 'الرصيد الختامي', 'Solde de clôture', canViewBooks ? fmtUsdSigned(closeBal, 2) : 'Restricted', 'Account 411 SOA', 'كشف حساب 411', 'Relevé compte 411', (!canViewBooks || closeBal > 0.01) ? 'neutral' : 'ok')
      ];
    } else if (stmtId === '15') {
      const asof = p.asof || p.to;
      windowMode = 'asof';
      windowLabelEn = `As at ${asof}`;
      windowLabelAr = `كما في ${asof}`;
      windowLabelFr = `Au ${asof}`;
      const supFilter = _rdlResolveFilterName(ctx, 'supplier', p.supplier, ctx.suppliers);
      const bySup = new Map();
      const addSup = (sup, d, type, billed, paid) => {
        if (!d || d > asof) return;
        const s = sup || '(Unassigned Supplier)';
        if (supFilter && supFilter !== 'ALL' && s !== supFilter) return;
        const g = bySup.get(s) || { supplier: s, rmUsd: 0, haulUsd: 0, expUsd: 0, billed: 0, paid: 0, lastDate: d };
        if (type === 'rm') g.rmUsd += billed;
        else if (type === 'haul') g.haulUsd += billed;
        else if (type === 'exp') g.expUsd += billed;
        g.billed += billed;
        g.paid += paid;
        if (d > g.lastDate) g.lastDate = d;
        bySup.set(s, g);
      };
      (ctx.apRmLedgerAll || ctx.rmAll).forEach(r => {
        if (!canViewBooks && r.is_settlement_row) return;
        const tp = r.is_settlement_row ? 'settle' : (r.leg === 'haulage' ? 'haul' : 'rm');
        addSup(r.supplier, rowDate(r, ctx.basis), tp, Number(r.total_usd || 0), canViewBooks ? Number(r.paid_usd || 0) : 0);
      });
      ctx.expAll.forEach(r => {
        if (!r.is_ap_credit) return;
        addSup(r.supplier, rowDate(r, ctx.basis), 'exp', Number(r.ap_credit_usd || 0), 0);
      });
      const seedCutRdl = (seedObj && seedObj.generated_at) ? String(seedObj.generated_at).slice(0, 10) : '2026-11-04';
      if (isMfg && (!asof || asof >= seedCutRdl) && typeof window !== 'undefined' && typeof window.__mfgComputeThreeLegPayables === 'function') {
        const coKey3 = ctx.co === 'WTC' ? 'wtc' : (ctx.co === 'BBConstruction' ? 'bbconstruction' : (ctx.co === 'Lions Transport' ? 'lionstransport' : 'manufacturing-group'));
        const legLock15s = _rdlStmtLock();
        const legSig15s = `${ctx.co}|${(legLock15s && typeof legLock15s.partyHygieneSig === 'function') ? legLock15s.partyHygieneSig('Manufacturing') : '0'}|${(legLock15s && typeof legLock15s.watermarkSig === 'function') ? legLock15s.watermarkSig('Manufacturing') : '0'}`;
        const legRes = window.__mfgComputeThreeLegPayables({
          company: coKey3,
          ignorePeriod: true,
          partySig: legSig15s,
          partyResolver: (raw, rCo, d) => _rdlResolveRollup('Manufacturing', 'supplier', raw, ctx.co, d, rCo)
        });
        if (legRes && legRes.byNorm) {
          _rdlApplyThreeLegRollup(bySup, legRes, ctx, asof, supFilter, canViewBooks, null);
        }
      }
      const rows = [...bySup.values()]
        .filter(g => canViewBooks ? (Math.abs(g.billed) > 0.01 || Math.abs(g.paid) > 0.01 || Math.abs(g.billed - g.paid) > 0.01) : Math.abs(g.billed) > 0.01)
        .sort((a, b) => canViewBooks ? ((b.billed - b.paid) - (a.billed - a.paid)) : (b.billed - a.billed))
        .slice(0, 450);
      const sum = k => rows.reduce((s, r) => s + r[k], 0);
      const rmTot = sum('rmUsd');
      const haulTot = sum('haulUsd');
      const expTot = sum('expUsd');
      const netAp = sum('billed') - sum('paid');
      const topSup = rows[0] || null;
      facts = {
        asOfDate: asof,
        vendorCount: rows.length,
        directSupplyLegUsd: Math.round(rmTot),
        haulageLegUsd: Math.round(haulTot),
        creditExpenseLegUsd: Math.round(expTot),
        settledUsd: canViewBooks ? Math.round(sum('paid')) : undefined,
        netPayable401Usd: canViewBooks ? Math.round(netAp) : undefined,
        topCreditor: (canViewBooks && topSup) ? _stmtCleanParty(topSup.supplier) : null,
        topCreditorUsd: (canViewBooks && topSup) ? Math.round(topSup.billed - topSup.paid) : undefined
      };
      kpis = [
        mkKpi('rm', isMfg ? 'Raw Materials Leg' : 'Direct Supply', 'توريد المواد', 'Approvisionnement', fmtUsd(rmTot), `${rows.length} vendors`, `${rows.length} مورد`, `${rows.length} fournisseurs`),
        mkKpi('haul', isMfg ? 'Transport Leg' : 'Freight & Delivery', 'أجور النقل', 'Transport et fret', fmtUsd(haulTot), 'Split transport leg', 'ذمم النقل المفصولة', 'Volet transport'),
        mkKpi('exp', 'Credit Expenses', 'مصاريف آجلة', 'Charges à crédit', fmtUsd(expTot), canViewBooks ? `Settled ${fmtUsd(sum('paid'))}` : 'Credit bills', canViewBooks ? `مسدد ${fmtUsd(sum('paid'))}` : 'فواتير آجلة', canViewBooks ? `Réglé ${fmtUsd(sum('paid'))}` : 'Factures à crédit'),
        mkKpi('net', 'Net Payable (401)', 'صافي ذمم الموردين', 'Solde fournisseurs (401)', canViewBooks ? fmtUsdSigned(netAp) : 'Restricted', (canViewBooks && topSup) ? _stmtCleanParty(topSup.supplier) : 'Account 401', (canViewBooks && topSup) ? _stmtCleanParty(topSup.supplier) : 'حساب 401', (canViewBooks && topSup) ? _stmtCleanParty(topSup.supplier) : 'Compte 401')
      ];
    } else if (stmtId === '16') {
      const m16 = buildStmt16Model(ctx);
      facts = {
        supplier: _stmtCleanParty(m16.supName),
        leg: m16.leg,
        legLabel: m16.legLbl.en,
        periodVouchers: m16.periodRows.length,
        openingPayableUsd: canViewBooks ? Math.round(m16.openBal) : undefined,
        periodInvoicedUsd: Math.round(m16.totCr),
        periodPaidUsd: canViewBooks ? Math.round(m16.totDr) : undefined,
        periodCashPaidUsd: (canViewBooks && m16.hasPeriodDiscounts) ? Math.round(m16.totCashPaid) : undefined,
        periodDiscountsUsd: (canViewBooks && m16.hasPeriodDiscounts) ? Math.round(m16.totDiscount) : undefined,
        closingPayableUsd: canViewBooks ? Math.round(m16.closingBal) : undefined
      };
      kpis = [
        mkKpi('open', 'Opening Payable', 'رصيد مدور للمورد', 'Solde d’ouverture', canViewBooks ? fmtUsdSigned(m16.openBal, 2) : 'Restricted', _stmtCleanParty(m16.supName), _stmtCleanParty(m16.supName), _stmtCleanParty(m16.supName)),
        mkKpi('cr', 'Period Invoiced', 'استحقاق الفترة', 'Facturé période', fmtUsd(m16.totCr, 2), `${fmtNum(m16.periodRows.length, 0)} vouchers`, `${fmtNum(m16.periodRows.length, 0)} سند`, `${fmtNum(m16.periodRows.length, 0)} pièces`),
        mkKpi('dr', 'Period Settled', 'المسدد خلال الفترة', 'Réglé période', canViewBooks ? fmtUsd(m16.totDr, 2) : 'Restricted', m16.legLbl.en, m16.legLbl.ar, m16.legLbl.fr, 'pos'),
        mkKpi('close', 'Closing Payable', 'الرصيد المستحق', 'Solde fournisseur final', canViewBooks ? fmtUsdSigned(m16.closingBal, 2) : 'Restricted', `${m16.legLbl.en} SOA`, m16.legLbl.ar, m16.legLbl.fr)
      ];
    } else if (stmtId === '17') {
      const drvFilter = p.driver;
      const byDrv = new Map();
      const ensureD = drv => {
        if (!byDrv.has(drv)) byDrv.set(drv, { driver: drv, loads: 0, m3: 0, rev: 0, rmTrips: 0, fuelFills: 0, liters: 0, fuelUsd: 0 });
        return byDrv.get(drv);
      };
      const mayFuelD = makeFuelMoneyGate();
      let fuelMoneyHiddenD = false;
      let unpricedFillsD = 0;
      ctx.salesAll.forEach(r => {
        const d = rowDate(r, ctx.basis);
        if (!inWindow(d, p.from, p.to)) return;
        const drv = r.driver || 'Plant Fleet Driver';
        if (drvFilter && drvFilter !== 'ALL' && drv !== drvFilter) return;
        const g = ensureD(drv);
        if (!r.is_return) g.loads += 1;
        g.m3 += Number(r.qty || 0);
        g.rev += Number(r.total_usd || 0);
      });
      ctx.rmAll.forEach(r => {
        const d = rowDate(r, ctx.basis);
        if (!inWindow(d, p.from, p.to) || !r.driver) return;
        if (drvFilter && drvFilter !== 'ALL' && r.driver !== drvFilter) return;
        ensureD(r.driver).rmTrips += 1;
      });
      ctx.fuelAll.forEach(r => {
        const d = rowDate(r, ctx.basis);
        if (!inWindow(d, p.from, p.to) || !r.driver) return;
        if (drvFilter && drvFilter !== 'ALL' && r.driver !== drvFilter) return;
        const g = ensureD(r.driver);
        g.fuelFills += 1;
        g.liters += Number(r.liters || 0);
        g.fuelUsd += Number(r.ops_usd || 0); // trips: latest purchase price on the slip's day, as on the sheet
        if (!(Number(r.ops_usd) > 0)) unpricedFillsD += 1; // no diesel price on file for that day: counted and said
        if (!mayFuelD(r.co)) fuelMoneyHiddenD = true;
      });
      // Fuel money only for a seat that may read diesel purchases (decided at print time). A total that leaves
      // out fills with no price on file says so.
      const fuelUsdTxt = lang => {
        if (fuelMoneyHiddenD) return '-';
        const base = fmtUsd(sum('fuelUsd'));
        if (!(unpricedFillsD > 0)) return base;
        const n = fmtNum(unpricedFillsD, 0);
        return lang === 'ar' ? `${base} · ${n} تعبئة بلا سعر` : (lang === 'fr' ? `${base} · ${n} pleins sans prix` : `${base} · ${n} fills without a price`);
      };
      const rows = [...byDrv.values()].sort((a, b) => b.loads - a.loads || b.liters - a.liters);
      const sum = k => rows.reduce((s, r) => s + r[k], 0);
      const loads = sum('loads');
      const liters = sum('liters');
      const topDrv = rows[0] || null;
      facts = {
        driverCount: rows.length,
        dispatchedTrips: loads,
        deliveredVolume: Number(sum('m3').toFixed(1)),
        haulingTrips: sum('rmTrips'),
        dieselLiters: Number(liters.toFixed(1)),
        fuelCostUsd: fuelMoneyHiddenD ? null : Math.round(sum('fuelUsd')),
        fillsWithoutPrice: unpricedFillsD,
        litersPerTrip: loads > 0 ? Number((liters / loads).toFixed(1)) : 0,
        topDriver: topDrv ? _stmtCleanParty(topDrv.driver) : null
      };
      kpis = [
        mkKpi('drv', 'Active Drivers', 'السائقون الفعالون', 'Chauffeurs actifs', fmtNum(rows.length, 0), topDrv ? `Lead: ${topDrv.driver}` : 'Fleet log', topDrv ? `الأول: ${topDrv.driver}` : 'سجل الأسطول', topDrv ? `1er : ${topDrv.driver}` : 'Flotte active'),
        mkKpi('loads', 'Delivery Trips', 'رحلات التسليم', 'Rotations livrées', fmtNum(loads, 0), `${fmtNum(sum('m3'), 1)} ${dt.qtyUnit}`, `${fmtNum(sum('m3'), 1)} ${dt.qtyUnit}`, `${fmtNum(sum('m3'), 1)} ${dt.qtyUnit}`),
        mkKpi('lit', 'Diesel Drawn', 'المحروقات المسحوبة', 'Diesel consommé', `${fmtNum(liters, 1)} L`, `${fmtNum(sum('fuelFills'), 0)} fills`, `${fmtNum(sum('fuelFills'), 0)} تعبئة`, `${fmtNum(sum('fuelFills'), 0)} pleins`),
        mkKpi('eff', 'Fuel Efficiency', 'معدل الاستهلاك', 'Ratio carburant', loads > 0 ? `${fmtNum(liters / loads, 1)} L/trip` : (fuelMoneyHiddenD ? '-' : fmtUsd(sum('fuelUsd'))), fuelUsdTxt('en'), fuelUsdTxt('ar'), fuelUsdTxt('fr'))
      ];
    } else if (stmtId === '18') {
      const sales = ctx.salesAll.filter(r => inWindow(rowDate(r, ctx.basis), p.from, p.to));
      const vatPaidRows = (ctx.vatPaidAll || []).filter(r => inWindow(rowDate(r, ctx.basis), p.from, p.to));
      const vatableSales = sales.filter(r => Math.abs(Number(r.vat_usd || 0)) > 0 || r.vat_inv);
      const outTaxable = vatableSales.reduce((s, r) => s + (Number(r.total_usd || 0) - Number(r.vat_usd || 0)), 0);
      const outVat = vatableSales.reduce((s, r) => s + Number(r.vat_usd || 0), 0);
      const vatRow = (typeof window !== 'undefined' && window.MFG_VAT && typeof window.MFG_VAT.getRow === 'function') ? window.MFG_VAT.getRow(p.to) : null;
      const vatPct = vatRow ? Number(vatRow.vat_percent || 11) : 11;
      const vatFrac = vatPct > 0 ? (vatPct / 100) : 0.11;
      const vatFxRate = vatRow ? Number(vatRow.vat_fx_rate || 89500) : 89500;
      const inVat = vatPaidRows.reduce((s, r) => s + Number(r.vat_usd || 0), 0);
      const inTaxable = inVat > 0 ? (inVat / vatFrac) : 0;
      const netVat = outVat - inVat;
      facts = {
        vatRatePct: vatPct,
        vatFxRateLbp: vatFxRate,
        boxA1InvoiceLines: vatableSales.length,
        boxA1TaxableSuppliesUsd: Math.round(outTaxable),
        boxA1OutputVatUsd: Number(outVat.toFixed(2)),
        boxB1InputVouchers: vatPaidRows.length,
        boxB1DeductibleTaxableUsd: Math.round(inTaxable),
        boxB1InputVatUsd: Number(inVat.toFixed(2)),
        netVatPayableAccount442Usd: Number(netVat.toFixed(2))
      };
      kpis = [
        mkKpi('base', 'Taxable Base (A1)', 'الأساس الخاضع (A1)', 'Base imposable (A1)', fmtUsd(outTaxable, 2), `${fmtNum(vatableSales.length, 0)} VAT lines`, `${fmtNum(vatableSales.length, 0)} فاتورة ضريبية`, `${fmtNum(vatableSales.length, 0)} lignes TVA`),
        mkKpi('out', 'Output VAT (Box A1)', 'ضريبة المخرجات (A1)', 'TVA collectée (A1)', fmtUsd(outVat, 2), `${vatPct}% statutory rate`, `نسبة ${vatPct}%`, `Taux légal ${vatPct}%`),
        mkKpi('in', 'Input VAT (Box B1)', 'الضريبة القابلة للحسم (B1)', 'TVA déductible (B1)', fmtUsd(inVat, 2), `${fmtNum(vatPaidRows.length, 0)} input vouchers`, `${fmtNum(vatPaidRows.length, 0)} سند حسم`, `${fmtNum(vatPaidRows.length, 0)} pièces déductibles`, 'pos'),
        mkKpi('net', 'Net VAT Payable', 'صافي الضريبة المتوجبة', 'TVA nette à payer', fmtUsdSigned(netVat, 2), `${fmtNum(vatFxRate, 0)} LL/$ MoF rate`, `سعر المالية ${fmtNum(vatFxRate, 0)} ل.ل`, `Taux MoF ${fmtNum(vatFxRate, 0)} LBP/$`, netVat <= 0 ? 'ok' : 'neutral')
      ];
    } else if (stmtId === '19' && !stmtBooksKept(ctx)) {
      const nk19 = k => mkKpi(k, 'Not Kept in ISABI Yet', 'غير مسجل في ISABI بعد', 'Pas encore tenu dans ISABI', 'Not Kept Yet', 'Expenses, payroll and cash book not loaded', 'المصاريف والرواتب والصندوق غير محملة', 'Charges, paie et caisse non chargées');
      windowMode = 'recon';
      facts = { notKeptInIsabi: true };
      tieCheck = null;
      kpis = [nk19('a'), nk19('b'), nk19('c'), nk19('d')];
    } else if (stmtId === '19') {
      // The same comparison as the printed sheet: registers on one side, ledger postings on the other.
      const R = computePlReconModel(ctx, p);
      const yr = R.yr;
      const mo = R.mo;
      windowMode = 'recon';
      windowLabelEn = (yr === 'ALL' && mo === 'ALL') ? `${p.from} to ${p.to}` : `Year ${yr} · Month ${mo}`;
      windowLabelAr = (yr === 'ALL' && mo === 'ALL') ? `${p.from} إلى ${p.to}` : `السنة ${yr} · الشهر ${mo}`;
      windowLabelFr = (yr === 'ALL' && mo === 'ALL') ? `${p.from} au ${p.to}` : `Année ${yr} · Mois ${mo}`;
      const subSales = R.subSales;
      const subDirect = R.subDirect;
      const subOpex = R.subOpex;
      const netSub = R.netSub;
      const totalVouchers = R.totalVouchers;
      const nStreams = R.rows.length;
      tieCheck = { balanced: R.balanced, varianceUsd: R.varianceUsd, kind: 'recon' };
      facts = {
        vouchersReconciled: totalVouchers,
        subLedgerRevenue701Usd: Math.round(subSales),
        subLedgerDirect601Usd: Math.round(subDirect),
        subLedgerOpexAndPayrollUsd: Math.round(subOpex),
        reconciledNetResultUsd: Math.round(netSub),
        glReconciliationVarianceUsd: R.varianceUsd,
        balanced: R.balanced
      };
      kpis = [
        mkKpi('rev', 'Sub-Ledger Revenue', 'إيرادات السجلات الفرعية', 'Produits auxiliaires', fmtUsd(subSales, 2), 'Accounts 701 / 706', 'حسابات 701 / 706', 'Comptes 701 / 706', 'pos'),
        mkKpi('cost', 'Sub-Ledger Costs', 'كلفة ومصاريف السجلات', 'Charges auxiliaires', fmtUsd(subDirect + subOpex, 2), `${fmtNum(totalVouchers, 0)} vouchers`, `${fmtNum(totalVouchers, 0)} مستند`, `${fmtNum(totalVouchers, 0)} pièces`),
        mkKpi('net', 'Reconciled Net P&L', 'صافي النتيجة المطابقة', 'Résultat net rapproché', fmtUsdSigned(netSub, 2), R.balanced ? 'Sub-ledger = GL' : 'Sub-ledger differs from GL', R.balanced ? 'مطابق للأستاذ العام' : 'يختلف عن الأستاذ العام', R.balanced ? 'Auxiliaire = GL' : 'Auxiliaire différent du GL', netSub >= 0 ? 'pos' : 'neg'),
        mkKpi('tie', 'GL Tie Variance', 'فرق المطابقة', 'Écart de rapprochement', R.balanced ? '$0.00' : fmtUsd(R.varianceUsd, 2), R.balanced ? `100% tied across ${nStreams} streams` : 'Difference to review', R.balanced ? `مطابق 100% عبر ${nStreams} جداول` : 'فرق يحتاج مراجعة', R.balanced ? `100% cadré sur ${nStreams} flux` : 'Écart à examiner', R.balanced ? 'ok' : 'neg')
      ];
    } else if (stmtId === '20') {
      windowMode = 'document';
      const isReSnap = ctx.ind === 'Real Estate & Property';
      const grp = ctx.invMap.get(p.invoiceNo) || ctx.invoiceList.find(g => String(g.seq_no || '').toLowerCase() === String(p.invoiceNo || '').toLowerCase()) || ctx.invoiceList[0] || { key: stmtIsDemo(ctx) ? (isMfg ? '2738' : 'INV-001') : '', vat_inv: stmtIsDemo(ctx) ? (isMfg ? '2738' : 'INV-001') : '', invoice_no: stmtIsDemo(ctx) ? (isMfg ? '2738' : 'INV-001') : '', customer: ctx.customers[0] || dt.custDefault, site: dt.siteDefault, date: p.to || '2026-10-21', rows: [] };
      const rows = grp.rows || [];
      const totQty = rows.reduce((s, r) => s + Number(r.qty || 0), 0);
      const totGross = rows.reduce((s, r) => s + Number(r.total_usd || 0), 0);
      const totVat = rows.reduce((s, r) => s + Number(r.vat_usd || 0), 0);
      const totSub = isReSnap
        ? rows.reduce((s, r) => s + (r.net_usd != null ? Number(r.net_usd || 0) : (Number(r.total_usd || 0) - Number(r.vat_usd || 0))), 0)
        : (totGross - totVat);
      const lbpRateSnap = resolveStmtLbpRate(ctx, grp.date || p.to);
      const vatLbpSnap = Math.round(totVat * lbpRateSnap);
      const invRef = grp.vat_inv || grp.invoice_no || 'INV';
      windowLabelEn = `Invoice ${invRef} (${grp.date || p.to})`;
      windowLabelAr = `فاتورة ${invRef} (${grp.date || p.to})`;
      windowLabelFr = `Facture ${invRef} (${grp.date || p.to})`;
      const canTax20Snap = Boolean(rdlLens && rdlLens.tax);
      facts = {
        invoiceNo: invRef,
        invoiceDate: grp.date || p.to,
        customer: _stmtCleanParty(grp.customer),
        lineCount: rows.length,
        dispatchedQty: Number(totQty.toFixed(dt.qtyDp)),
        qtyUnit: dt.qtyUnit,
        ...(canTax20Snap ? { subtotalExclTaxUsd: Number(totSub.toFixed(2)), vatUsd: Number(totVat.toFixed(2)), vatLbp: vatLbpSnap, lbpRate: lbpRateSnap } : {}),
        invoiceTotalUsd: Number(totGross.toFixed(2))
      };
      kpis = [
        mkKpi('inv', 'Invoice Reference', 'رقم الفاتورة', 'Réf. facture', `#${invRef}`, _stmtCleanParty(grp.customer), _stmtCleanParty(grp.customer), _stmtCleanParty(grp.customer)),
        mkKpi('qty', 'Billed Volume', 'الكمية المفوترة', 'Volume facturé', `${fmtNum(totQty, dt.qtyDp)} ${dt.qtyUnit}`, `${rows.length} ${rows.length === 1 ? dt.txSingular : dt.txPlural}`, `${rows.length} حركة`, `${rows.length} lignes`),
        mkKpi('sub', 'Subtotal Excl. VAT', 'المبلغ قبل الضريبة', 'Sous-total HT', canTax20Snap ? fmtUsd(totSub, 2) : 'Restricted', canTax20Snap ? `VAT ${fmtUsd(totVat, 2)}` : 'Restricted by seat permissions', canTax20Snap ? `ضريبة ${fmtUsd(totVat, 2)}` : 'مقيد حسب صلاحيات المقعد', canTax20Snap ? `TVA ${fmtUsd(totVat, 2)}` : 'Restreint selon les droits du poste'),
        mkKpi('tot', 'Invoice Total', 'إجمالي الفاتورة', 'Total facture', fmtUsd(totGross, 2), grp.date || p.to, grp.date || p.to, grp.date || p.to, 'pos')
      ];
    } else if (stmtId === '21') {
      windowMode = 'document';
      const tk = (ctx.ticketById && ctx.ticketById.get(String(p.ticketId))) || ctx.ticketCandidates.find(r => String(r.id || r.ticket_no) === String(p.ticketId)) || ctx.ticketCandidates[0] || ctx.salesAll[0] || {};
      const d = rowDate(tk, ctx.basis) || p.to;
      const tNo = tk.ticket_no || tk.invoice_no || 'TK-001';
      windowLabelEn = `Ticket ${tNo} (${d})`;
      windowLabelAr = `بون ${tNo} (${d})`;
      windowLabelFr = `Bon ${tNo} (${d})`;
      facts = {
        ticketNo: tNo,
        ticketDate: d,
        customer: _stmtCleanParty(tk.customer || dt.custDefault),
        product: _stmtCleanParty(tk.product || dt.rcptDescDef),
        site: _stmtCleanParty(tk.site || dt.siteDefault),
        qty: Number(Number(tk.qty || 0).toFixed(dt.qtyDp)),
        qtyUnit: dt.qtyUnit,
        unitRateUsd: Number(Number(tk.unit_price || 0).toFixed(2)),
        totalValueUsd: Number(Number(tk.total_usd || 0).toFixed(2))
      };
      kpis = [
        mkKpi('ref', 'Ticket Number', 'رقم البون', 'N° de bon', `#${tNo}`, d, d, d),
        mkKpi('cust', 'Customer & Site', 'الزبون والموقع', 'Client et site', _stmtCleanParty(tk.customer || '-'), _stmtCleanParty(tk.site || '-'), _stmtCleanParty(tk.site || '-'), _stmtCleanParty(tk.site || '-')),
        mkKpi('qty', 'Dispatched Qty', 'الكمية المسلمة', 'Quantité livrée', `${fmtNum(tk.qty || 0, dt.qtyDp)} ${dt.qtyUnit}`, _stmtCleanParty(tk.product || '-'), _stmtCleanParty(tk.product || '-'), _stmtCleanParty(tk.product || '-')),
        mkKpi('tot', 'Certified Value', 'القيمة المعتمدة', 'Valeur certifiée', fmtUsd(tk.total_usd || 0, 2), `Rate ${fmtUsd(tk.unit_price || 0, 2)}`, `السعر ${fmtUsd(tk.unit_price || 0, 2)}`, `Tarif ${fmtUsd(tk.unit_price || 0, 2)}`, 'pos')
      ];
    } else if (stmtId === '22') {
      windowMode = 'document';
      const rc = (ctx.receiptById && ctx.receiptById.get(String(p.receiptId))) || ctx.receiptCandidates.find(r => String(r.id) === String(p.receiptId)) || ctx.receiptCandidates[0] || ctx.salesAll[0] || {};
      const d = rowDate(rc, ctx.basis) || p.to;
      const vNo = `RC-${rc.invoice_no || rc.ticket_no || String(rc.id || '1001').slice(-4)}`;
      const paid = Number(rc.paid_usd || rc.total_usd || 0);
      const rem = Math.max(0, Number(rc.total_usd || 0) - paid);
      windowLabelEn = `Voucher ${vNo} (${d})`;
      windowLabelAr = `سند ${vNo} (${d})`;
      windowLabelFr = `Reçu ${vNo} (${d})`;
      facts = {
        voucherNo: vNo,
        receiptDate: d,
        payer: _stmtCleanParty(rc.customer || dt.custDefault),
        paymentMethod: _stmtCleanParty(rc.pay_method || 'Cash USD'),
        amountReceivedUsd: canViewBooks ? Number(paid.toFixed(2)) : undefined,
        remainingBalanceUsd: canViewBooks ? Number(rem.toFixed(2)) : undefined
      };
      kpis = [
        mkKpi('ref', 'Receipt Voucher', 'رقم سند القبض', 'N° de reçu', vNo, d, d, d),
        mkKpi('payer', 'Received From', 'وصلنا من', 'Reçu de', _stmtCleanParty(rc.customer || '-'), _stmtCleanParty(rc.site || 'Account 411'), _stmtCleanParty(rc.site || 'حساب 411'), _stmtCleanParty(rc.site || 'Compte 411')),
        mkKpi('paid', 'Amount Received', 'المبلغ المقبوض', 'Montant encaissé', canViewBooks ? fmtUsd(paid, 2) : 'Restricted', _stmtCleanParty(rc.pay_method || 'Cash USD'), _stmtCleanParty(rc.pay_method || 'نقداً'), _stmtCleanParty(rc.pay_method || 'Espèces USD'), 'pos'),
        mkKpi('rem', 'Remaining Balance', 'الرصيد المتبقي', 'Solde restant', canViewBooks ? fmtUsd(rem, 2) : 'Restricted', 'Official receipt', 'سند رسمي', 'Quittance officielle', (!canViewBooks || rem > 0.01) ? 'neutral' : 'ok')
      ];
    } else if (stmtId === '23') {
      const h = (typeof window !== 'undefined' && window.MFG_HOLDING && typeof window.MFG_HOLDING.compute === 'function')
        ? window.MFG_HOLDING.compute({ range: snapStmtRange, ignorePeriod: !snapStmtRange })
        : { kpis: {}, partners: [], intercompany: [] };
      const k = h.kpis || {};
      const icRows = h.intercompany || [];
      const pRows = h.partners || [];
      const dueFrom = icRows.reduce((s, r) => s + Number(r.dueFrom || 0), 0);
      const dueTo = icRows.reduce((s, r) => s + Number(r.dueTo || 0), 0);
      const netIc = icRows.reduce((s, r) => s + Number(r.net || ((r.dueFrom || 0) - (r.dueTo || 0))), 0);
      const partnerCap = pRows.reduce((s, r) => s + Number(r.closingBalance || r.balance || 0), 0);
      const canSplits23 = Boolean(canViewBooks && rdlLens && rdlLens.partnerSplits);
      const canExp23 = Boolean(rdlLens && rdlLens.expenses);
      facts = {
        sharedOverheadUsd: canExp23 ? Math.round(Number(k.totalExpenses || 0)) : undefined,
        intercompanyPairs: icRows.length,
        dueFromUsd: Math.round(dueFrom),
        dueToUsd: Math.round(dueTo),
        netIntercompanyUsd: Math.round(netIc),
        partnerAccounts: pRows.length,
        closingPartnerCapitalUsd: canSplits23 ? Math.round(partnerCap) : undefined
      };
      kpis = [
        mkKpi('ovh', 'Holding Overhead', 'مصاريف المركز الرئيسي', 'Frais généraux Holding', canExp23 ? fmtUsd(k.totalExpenses || 0, 0) : 'Restricted', 'Shared group center', 'المركز المشترك', 'Centre partagé'),
        mkKpi('df', 'Intercompany Due From', 'ذمم على الشقيقات', 'Créances intersociétés', fmtUsd(dueFrom, 0), `${icRows.length} entity pairs`, `${icRows.length} شركات شقيقة`, `${icRows.length} paires`),
        mkKpi('dt', 'Intercompany Due To', 'ذمم للشقيقات', 'Dettes intersociétés', fmtUsd(dueTo, 0), `Net ${fmtUsdSigned(netIc, 0)}`, `الصافي ${fmtUsdSigned(netIc, 0)}`, `Net ${fmtUsdSigned(netIc, 0)}`),
        mkKpi('eq', 'Partner Current Accts', 'جاري الشركاء (165)', 'Comptes courants (165)', canSplits23 ? fmtUsd(partnerCap, 0) : 'Restricted', `${pRows.length} shareholders`, `${pRows.length} شركاء`, `${pRows.length} associés`, 'pos')
      ];
    } else if (stmtId === '24') {
      const d = (typeof window !== 'undefined' && window.MFG_HOSPITALITY && typeof window.MFG_HOSPITALITY.compute === 'function')
        ? window.MFG_HOSPITALITY.compute({ company: 'industry:Hospitality & Resorts', range: snapStmtRange, ignorePeriod: !snapStmtRange })
        : { kpis: {}, salesRows: [], memberRows: [] };
      const k = d.kpis || {};
      const allSales = (d.salesRows || []).filter(r => effCoKey === 'Hospitality Group' || r.company === effCoKey);
      const allMembers = (d.memberRows || []).filter(m => effCoKey === 'Hospitality Group' || m.company === effCoKey);
      const revTotal = effCoKey === 'Hospitality Group' ? Number(k.salesTotal || 0) : allSales.reduce((s, r) => s + Number(r.totalTtc || 0), 0);
      const memPkg = allMembers.reduce((s, m) => s + Number(m.packageUsd || 0), 0);
      const memBal = allMembers.reduce((s, m) => s + Number(m.balanceUsd || 0), 0);
      facts = {
        venueRevenueUsd: Math.round(revTotal),
        posReceiptsCount: allSales.length,
        cashTillCollectedUsd: canViewBooks ? Math.round(Number(k.cashCollected || 0)) : undefined,
        cardCollectedUsd: canViewBooks ? Math.round(Number(k.cardCollected || 0)) : undefined,
        activeMemberships: allMembers.length,
        membershipContractUsd: Math.round(memPkg),
        membershipUnpaidUsd: canViewBooks ? Math.round(memBal) : undefined
      };
      kpis = [
        mkKpi('rev', 'Venue Revenue', 'إيرادات المنتجعات', 'Revenus des sites', fmtUsd(revTotal, 0), `${allSales.length} receipts`, `${allSales.length} إيصال`, `${allSales.length} tickets`, 'pos'),
        mkKpi('cash', 'Cash Till', 'صندوق النقد', 'Caisse espèces', canViewBooks ? fmtUsd(k.cashCollected || 0, 0) : 'Restricted', 'Outlet tills', 'صناديق الصالات', 'Caisses points de vente'),
        mkKpi('card', 'Card & POS', 'البطاقات المصرفية', 'Cartes et TPE', canViewBooks ? fmtUsd(k.cardCollected || 0, 0) : 'Restricted', 'Settled POS', 'نقاط البيع', 'Terminaux TPE'),
        mkKpi('mem', 'Active Memberships', 'الاشتراكات الفعالة', 'Abonnements actifs', `${fmtNum(allMembers.length, 0)}`, `${fmtUsd(memPkg, 0)} contracted`, `عقود ${fmtUsd(memPkg, 0)}`, `${fmtUsd(memPkg, 0)} souscrits`)
      ];
    } else if (stmtId === '25') {
      const canPrt25 = Boolean(rdlLens && rdlLens.books && rdlLens.partnerSplits);
      const snapSh = canPrt25 ? String((ctx.rdl && ctx.rdl.params && ctx.rdl.params.trdShareholder) || 'ALL').trim() : 'ALL';
      if (canPrt25 && snapSh && snapSh !== 'ALL') {
        const trd25Scope = effCoKey === 'Korri Auto' ? 'korriauto' : (effCoKey === 'Shacman' ? 'shacman' : 'industry:Automotive & Heavy Trading');
        const trdAll = (typeof window !== 'undefined' && window.MFG_TRADING && typeof window.MFG_TRADING.computeTradingOperations === 'function')
          ? window.MFG_TRADING.computeTradingOperations({ ignoreSearch: true, ignorePeriod: true, company: trd25Scope })
          : null;
        const shLow = snapSh.toLowerCase();
        const prtRows = ((trdAll && trdAll.partnerRows) || []).filter(r => r && String(r.shareholder || '').trim().toLowerCase() === shLow);
        const soaRows = ((trdAll && trdAll.partnerSoaRows) || []).filter(r => r && String(r.shareholder || '').trim().toLowerCase() === shLow);
        const totShould = Math.round(prtRows.reduce((a, r) => a + Number(r.should_pay_usd || 0), 0) * 100) / 100;
        const totInv = Math.round(prtRows.reduce((a, r) => a + Number(r.invested_usd || 0), 0) * 100) / 100;
        const netSet = Math.round(prtRows.reduce((a, r) => a + Number(r.settlement_balance_usd != null ? r.settlement_balance_usd : (Number(r.invested_usd || 0) - Number(r.should_pay_usd || 0))), 0) * 100) / 100;
        facts = {
          shareholder: snapSh,
          shouldInvestUsd: Math.round(totShould),
          invested4515Usd: Math.round(totInv),
          netClearingUsd: Math.round(netSet),
          soaLines: soaRows.length
        };
        kpis = [
          mkKpi('sh_should', 'Should Invest', 'الحصة المستحقة للدفع', 'Part exigible', fmtUsd(totShould, 2), snapSh, snapSh, snapSh, 'pos'),
          mkKpi('sh_inv', 'Paid-In GL 4515', 'المدفوع حساب 4515', 'Versé compte 4515', fmtUsd(totInv, 2), `${prtRows.length} entity lines`, `${prtRows.length} سطر كيان`, `${prtRows.length} lignes entité`),
          mkKpi('sh_net', 'Net Settlement', 'صافي التسوية', 'Solde de règlement', `${netSet >= 0 ? '+' : '-'}${fmtUsd(Math.abs(netSet), 2)}`, netSet >= 0 ? 'Over-contributed' : 'Under-contributed', netSet >= 0 ? 'فائض مساهمة' : 'عجز مساهمة', netSet >= 0 ? 'Excédent apport' : 'Insuffisance apport'),
          mkKpi('sh_soa', '4515 SOA Vouchers', 'قيود حساب الشريك 4515', 'Écritures 4515', `${fmtNum(soaRows.length, 0)}`, 'GL 4515 journal lines', 'قيود يومية 4515', 'Écritures journaux 4515')
        ];
      } else {
        const d = (typeof window !== 'undefined' && window.MFG_TRADING && typeof window.MFG_TRADING.compute === 'function')
          ? window.MFG_TRADING.compute({ company: 'industry:Automotive & Heavy Trading', range: snapStmtRange, ignorePeriod: !snapStmtRange })
          : { kpis: {}, salesRows: [], vehicleRows: [] };
        const k = d.kpis || {};
        const allSales = (d.salesRows || []).filter(r => effCoKey === 'Trading Group' || r.company === effCoKey);
        const allVehicles = (d.vehicleRows || []).filter(v => effCoKey === 'Trading Group' || !v.company || v.company === effCoKey);
        const revTotal = effCoKey === 'Trading Group' ? Number(k.salesTotal || 0) : allSales.reduce((s, r) => s + Number(r.totalTtc || 0), 0);
        const arBal = allSales.reduce((s, r) => s + Number(r.balanceUsd || 0), 0);
        const vinMargin = allVehicles.reduce((s, v) => s + Number(v.marginUsd || 0), 0);
        facts = {
          commercialRevenueUsd: Math.round(revTotal),
          invoiceCount: allSales.length,
          deliveredVinUnits: Number(k.deliveredUnits || 0),
          totalVinUnits: Number(k.totalUnits || allVehicles.length),
          fifoStockValuationUsd: canViewProfit ? Math.round(Number(k.stockValuation || 0)) : undefined,
          openCommercialArUsd: canViewBooks ? Math.round(arBal) : undefined,
          vinGrossMarginUsd: canViewProfit ? Math.round(vinMargin) : undefined
        };
        kpis = [
          mkKpi('rev', 'Commercial Revenue', 'الإيرادات التجارية', 'Chiffre d’affaires', fmtUsd(revTotal, 0), 'Books N / S / IS / IN', 'دفاتر N / S / IS / IN', 'Carnets N / S / IS / IN', 'pos'),
          mkKpi('vin', 'Heavy VIN Fleet', 'شاحنات VIN المسلمة', 'Unités VIN livrées', `${fmtNum(k.deliveredUnits || 0, 0)} / ${fmtNum(k.totalUnits || allVehicles.length, 0)}`, canViewProfit ? `Margin ${fmtUsd(vinMargin, 0)}` : 'Delivered units', canViewProfit ? `هامش ${fmtUsd(vinMargin, 0)}` : 'الشاحنات المسلمة', canViewProfit ? `Marge ${fmtUsd(vinMargin, 0)}` : 'Unités livrées'),
          mkKpi('stk', 'FIFO Stock Value', 'تقييم المخزون FIFO', 'Stock valorisé FIFO', canViewProfit ? fmtUsd(k.stockValuation || 0, 0) : 'Restricted', 'Vehicles & OEM parts', 'شاحنات وقطع غيار', 'Camions et pièces OEM'),
          mkKpi('ar', 'Commercial AR', 'ذمم الفواتير التجارية', 'Créances commerciales', canViewBooks ? fmtUsd(arBal, 0) : 'Restricted', `${allSales.length} invoices`, `${allSales.length} فاتورة`, `${allSales.length} factures`)
        ];
      }
    } else if (stmtId === '26') {
      const d = (typeof window !== 'undefined' && window.MFG_REALESTATE && typeof window.MFG_REALESTATE.compute === 'function')
        ? window.MFG_REALESTATE.compute({ company: 'industry:Real Estate & Property', range: snapStmtRange, ignorePeriod: !snapStmtRange })
        : { kpis: {}, leases: [], rentInvoices: [] };
      const k = d.kpis || {};
      const lRows = (d.leases || []).filter(l => effCoKey === 'Real Estate Group' || l.company === effCoKey);
      const rRows = (d.rentInvoices || []).filter(r => effCoKey === 'Real Estate Group' || !r.company || r.company === effCoKey);
      // Each lease once, at the period in force (same rule as the statement's totals): an ended or replaced period is not added
      const lCountedRows = lRows.filter(l => l.counted !== false);
      const rentTotal = lCountedRows.reduce((s, l) => s + Number(l.annualTtcUsd || 0), 0);
      const vatTotal = lCountedRows.reduce((s, l) => s + Number(l.vatUsd || 0), 0);
      const canTax26 = Boolean(rdlLens && rdlLens.tax);
      facts = {
        activeLeases: lCountedRows.length,
        annualContractedRentUsd: Math.round(rentTotal),
        annualVat11Usd: canTax26 ? Math.round(vatTotal) : undefined,
        occupiedUnits: Number(k.occupiedUnits || 0),
        totalUnits: Number(k.totalUnits || 0),
        occupancyPct: Number(Number(k.occupancyPct || 0).toFixed(1)),
        rentCollectedUsd: canViewBooks ? Math.round(Number(k.collectedUsd || 0)) : undefined,
        tenantArrearsUsd: canViewBooks ? Math.round(Number(k.openArUsd || 0)) : undefined,
        rentInvoicesCount: rRows.length
      };
      kpis = [
        mkKpi('rent', 'Annual Rent Roll', 'جدول الإيجار السنوي', 'Loyers annuels souscrits', fmtUsd(rentTotal, 0), `${lCountedRows.length} active leases`, `${lCountedRows.length} عقد فعال`, `${lCountedRows.length} baux actifs`, 'pos'),
        mkKpi('occ', 'Portfolio Occupancy', 'نسبة الإشغال', 'Taux d’occupation', `${fmtNum(k.occupancyPct || 0, 1)}%`, `${fmtNum(k.occupiedUnits || 0, 0)} / ${fmtNum(k.totalUnits || 0, 0)} units`, `${fmtNum(k.occupiedUnits || 0, 0)} من ${fmtNum(k.totalUnits || 0, 0)} وحدة`, `${fmtNum(k.occupiedUnits || 0, 0)} / ${fmtNum(k.totalUnits || 0, 0)} lots`, 'ok'),
        mkKpi('col', 'Rent Collected', 'الإيجارات المحصلة', 'Loyers encaissés', canViewBooks ? fmtUsd(k.collectedUsd || 0, 0) : 'Restricted', `${rRows.length} VAT invoices`, `${rRows.length} فاتورة ضريبية`, `${rRows.length} factures TVA`),
        mkKpi('arr', 'Tenant Arrears', 'متأخرات المستأجرين', 'Arriérés locataires', canViewBooks ? fmtUsd(k.openArUsd || 0, 0) : 'Restricted', canTax26 ? `11% VAT ${fmtUsd(vatTotal, 0)}` : 'Restricted', canTax26 ? `ضريبة 11% ${fmtUsd(vatTotal, 0)}` : 'مقيد', canTax26 ? `TVA 11% ${fmtUsd(vatTotal, 0)}` : 'Restreint', Number(k.openArUsd || 0) > 0 ? 'neg' : 'ok')
      ];
    } else if (stmtId === '27') {
      const d = (typeof window !== 'undefined' && window.MFG_INSURANCE && typeof window.MFG_INSURANCE.compute === 'function')
        ? window.MFG_INSURANCE.compute({ range: snapStmtRange, ignorePeriod: !snapStmtRange })
        : { kpis: {}, policies: [], carrierMatrix: [] };
      const k = d.kpis || {};
      const pRows = _rdlRollupInsurancePolicies(d.policies, ctx.co);
      const cRows = _rdlRollupCarrierMatrix(d.carrierMatrix, ctx.co, d.policies, pRows);
      const clientUnpaid = pRows.reduce((s, r) => s + Number(r.clientBalanceUsd || 0), 0);
      facts = {
        activePolicies: pRows.length,
        underwritingCarriers: cRows.length,
        grossWrittenPremiumUsd: Math.round(Number(k.gwpTotal || 0)),
        brokerageCommissionUsd: canViewProfit ? Math.round(Number(k.commTotal || 0)) : undefined,
        avgCommissionYieldPct: canViewProfit ? Number(Number(k.avgCommYield || 0).toFixed(1)) : undefined,
        netCarrierPayableUsd: canViewBooks ? Math.round(Number(k.carrierPayableUsd || 0)) : undefined,
        unpaidClientPremiumUsd: canViewBooks ? Math.round(clientUnpaid) : undefined
      };
      kpis = [
        mkKpi('gwp', 'Gross Written Prem.', 'إجمالي الأقساط المكتتبة', 'Primes émises brutes', fmtUsd(k.gwpTotal || 0, 0), `${pRows.length} bound policies`, `${pRows.length} بوليصة`, `${pRows.length} polices`, 'pos'),
        mkKpi('comm', 'Brokerage Commission', 'عمولة الوساطة', 'Commissions courtage', canViewProfit ? fmtUsd(k.commTotal || 0, 0) : 'Restricted', canViewProfit ? `${fmtNum(k.avgCommYield || 0, 1)}% avg yield` : 'Restricted', canViewProfit ? `متوسط العمولة ${fmtNum(k.avgCommYield || 0, 1)}%` : 'مقيد', canViewProfit ? `Taux moy. ${fmtNum(k.avgCommYield || 0, 1)}%` : 'Restreint', 'pos'),
        mkKpi('car', 'Net Carrier Payable', 'مستحقات شركات التأمين', 'Net dû compagnies', canViewBooks ? fmtUsd(k.carrierPayableUsd || 0, 0) : 'Restricted', `${cRows.length} carriers`, `${cRows.length} شركات ضامنة`, `${cRows.length} compagnies`),
        mkKpi('unp', 'Unpaid Client Prem.', 'أقساط قيد التحصيل', 'Primes clients à encaisser', canViewBooks ? fmtUsd(clientUnpaid, 0) : 'Restricted', 'Account 4112 / 4017', 'حساب 4112 / 4017', 'Comptes 4112 / 4017')
      ];
    } else if (stmtId === '28' && (p.hrPackMode || 'both') === 'bordereau') {
      windowMode = 'document';
      const b = computeCnssNominalBordereau(ctx);
      windowLabelEn = `${b.coKey || effCoKey} · CNSS R3 (${b.periodInfo ? b.periodInfo.labelEn : b.year})`;
      windowLabelAr = `${b.coKey || effCoKey} · بيان الضمان R3 (${b.periodInfo ? b.periodInfo.labelAr : b.year})`;
      windowLabelFr = `${b.coKey || effCoKey} · Bordereau CNSS R3 (${b.periodInfo ? b.periodInfo.labelFr : b.year})`;
      facts = {
        coKey: b.coKey,
        year: b.year,
        period: b.period,
        locked: Boolean(b.locked),
        headcount: b.totals.headcount,
        activeNssf: b.totals.activeNssf,
        missingIdentityCount: b.totals.missingIdentityCount,
        totalMonthsWorked: b.totals.totalMonthsWorked,
        salaryMasked: !b.canViewPayrollAmt,
        monthlyContractUsd: b.canViewPayrollAmt ? Number(b.totals.monthlyContractUsd || 0) : undefined,
        periodDeclaredUsd: b.canViewPayrollAmt ? Number(b.totals.periodDeclaredUsd || 0) : undefined,
        packMode: 'bordereau',
        packLang: p.hrPackLang || 'bi'
      };
      kpis = [
        mkKpi('entity', 'Legal Entity', 'الشركة المصرحة', 'Entité légale', b.locked ? 'Locked' : (b.coKey || '-'), b.periodInfo.labelEn, b.periodInfo.labelAr, b.periodInfo.labelFr),
        mkKpi('hc', 'Declared Headcount', 'عدد الأجراء', 'Effectif déclaré', `${fmtNum(b.totals.headcount, 0)}`, `${fmtNum(b.totals.activeNssf, 0)} NSSF #`, `${fmtNum(b.totals.activeNssf, 0)} رقم ضمان`, `${fmtNum(b.totals.activeNssf, 0)} N° CNSS`),
        mkKpi('ready', 'Missing Identity', 'نواقص الهوية', 'Identités incomplètes', fmtNum(b.totals.missingIdentityCount, 0), b.totals.missingIdentityCount > 0 ? 'Missing NSSF/Parents/DOB' : 'All Ready', b.totals.missingIdentityCount > 0 ? 'بيانات ضمان/أهل ناقصة' : 'مكتمل', b.totals.missingIdentityCount > 0 ? 'CNSS/Parents/DDN manquants' : 'Complet', b.totals.missingIdentityCount > 0 ? 'neg' : 'ok'),
        mkKpi('sal', 'Period Declared Gross', 'الأجور المصرح بها', 'Salaires déclarés période', b.canViewPayrollAmt ? fmtUsd(b.totals.periodDeclaredUsd || 0, 2) : 'Restricted', b.canViewPayrollAmt ? `Contract Base ${fmtUsd(b.totals.monthlyContractUsd || 0, 2)}` : 'Masked for this role', b.canViewPayrollAmt ? `الأساس الشهري ${fmtUsd(b.totals.monthlyContractUsd || 0, 2)}` : 'محجوب لهذه الصلاحية', b.canViewPayrollAmt ? `Base contrat ${fmtUsd(b.totals.monthlyContractUsd || 0, 2)}` : 'Masqué pour ce rôle')
      ];
    } else if (stmtId === '28') {
      windowMode = 'document';
      const canViewPayrollAmt = (typeof window !== 'undefined' && typeof window.__mfgCanViewPayrollDollarAmounts === 'function')
        ? Boolean(window.__mfgCanViewPayrollDollarAmounts())
        : false;
      const hasBatchReq = Array.isArray(p.hrBatchTargets) && p.hrBatchTargets.length >= 1;
      const batchEntries = hasBatchReq
        ? resolve28BatchEntries(ctx, p.hrBatchTargets)
        : [];
      if (hasBatchReq && batchEntries.length === 0) {
        windowLabelEn = 'Restricted · Contract & NSSF';
        windowLabelAr = 'مقيد · عقود والضمان';
        windowLabelFr = 'Restreint · Contrats & CNSS';
        facts = {
          batchCount: 0,
          staffIds: [],
          nssfReadyCount: 0,
          salaryMasked: true,
          packMode: p.hrPackMode || 'both',
          packLang: p.hrPackLang || 'bi'
        };
        kpis = [
          mkKpi('emp', 'Selected Employees', 'الموظفون المحددون', 'Salariés sélectionnés', '0', 'Restricted', 'مقيد', 'Restreint'),
          mkKpi('nssf', 'NSSF / CNSS #', 'رقم الضمان الاجتماعي', 'N° CNSS / NSSF', '0 / 0', 'Restricted', 'مقيد', 'Restreint'),
          mkKpi('comp', 'Pack Mode', 'وضع الحزمة', 'Mode du pack', (p.hrPackMode || 'both').toUpperCase(), (p.hrPackLang || 'bi').toUpperCase(), (p.hrPackLang || 'bi').toUpperCase(), (p.hrPackLang || 'bi').toUpperCase(), 'neg'),
          mkKpi('sal', 'Monthly Package', 'الراتب الشهري', 'Rémunération mensuelle', 'Restricted', 'Masked for this role', 'محجوب لهذه الصلاحية', 'Masqué pour ce rôle')
        ];
      } else if (batchEntries.length >= 2) {
        let sumPkg = 0;
        let sumBase = 0;
        let nssfReady = 0;
        batchEntries.forEach(({ cand: bc, empOverride: be }) => {
          const stB = bc.staff || {};
          const empB = be || bc.emp || {};
          const bUsd = Number(empB.salary_usd != null ? empB.salary_usd : (empB.monthly_salary_usd || 0));
          sumBase += bUsd;
          sumPkg += bUsd + Number(empB.reimbursement || 0);
          if (stB.nssf_no) nssfReady += 1;
        });
        windowLabelEn = `${batchEntries.length} Selected Employees · Contract & NSSF`;
        windowLabelAr = `${batchEntries.length} موظفين محددين · عقود والضمان`;
        windowLabelFr = `${batchEntries.length} salariés sélectionnés · Contrats & CNSS`;
        facts = {
          batchCount: batchEntries.length,
          staffIds: batchEntries.map(e => (e.cand.staff && e.cand.staff.id) || e.cand.id || ''),
          nssfReadyCount: nssfReady,
          salaryMasked: !canViewPayrollAmt,
          baseSalaryUsd: canViewPayrollAmt ? Number(sumBase.toFixed(2)) : undefined,
          packageUsd: canViewPayrollAmt ? Number(sumPkg.toFixed(2)) : undefined,
          packMode: p.hrPackMode || 'both',
          packLang: p.hrPackLang || 'bi'
        };
        kpis = [
          mkKpi('emp', 'Selected Employees', 'الموظفون المحددون', 'Salariés sélectionnés', fmtNum(batchEntries.length, 0), 'Combined Pack', 'حزمة مجمعة', 'Pack combiné'),
          mkKpi('nssf', 'NSSF / CNSS #', 'رقم الضمان الاجتماعي', 'N° CNSS / NSSF', `${fmtNum(nssfReady, 0)} / ${fmtNum(batchEntries.length, 0)}`, 'Enrolled numbers', 'أرقام مسجلة', 'Immatriculés'),
          mkKpi('comp', 'Pack Mode', 'وضع الحزمة', 'Mode du pack', (p.hrPackMode || 'both').toUpperCase(), (p.hrPackLang || 'bi').toUpperCase(), (p.hrPackLang || 'bi').toUpperCase(), (p.hrPackLang || 'bi').toUpperCase(), 'ok'),
          mkKpi('sal', 'Combined Monthly Package', 'إجمالي الرواتب الشهرية', 'Masse salariale mensuelle', canViewPayrollAmt ? fmtUsd(sumPkg, 2) : 'Restricted', canViewPayrollAmt ? `Base ${fmtUsd(sumBase, 2)}` : 'Masked for this role', canViewPayrollAmt ? `الأساسي ${fmtUsd(sumBase, 2)}` : 'محجوب لهذه الصلاحية', canViewPayrollAmt ? `Base ${fmtUsd(sumBase, 2)}` : 'Masqué pour ce rôle')
        ];
      } else {
        const singleEntry = batchEntries.length === 1
          ? batchEntries[0]
          : ((p.hrStaff || p.hrEmp) && !(ctx.hrStaffById && ctx.hrStaffById.get(String(p.hrStaff || '')))
            ? (resolve28BatchEntries(ctx, [{ staffId: p.hrStaff || '', empId: p.hrEmp || '' }])[0] || null)
            : null);
        const cand = (singleEntry && singleEntry.cand) || (ctx.hrStaffById && ctx.hrStaffById.get(String(p.hrStaff || ''))) || (ctx.hrStaffCandidates || []).find(c => String(c.id) === String(p.hrStaff || '')) || (ctx.hrStaffCandidates || [])[0] || {};
        const st = cand.staff || {};
        const emp = (singleEntry && singleEntry.empOverride)
          || (p.hrEmp && Array.isArray(cand.emps) && cand.emps.find(em => String(em.id) === String(p.hrEmp)))
          || cand.emp
          || {};
        const baseUsd = Number(emp.salary_usd != null ? emp.salary_usd : (emp.monthly_salary_usd || 0));
        const pkgUsd = baseUsd + Number(emp.reimbursement || 0);
        const compEv = (typeof window !== 'undefined' && typeof window.__mfgEvaluateStaffComplianceRow === 'function')
          ? window.__mfgEvaluateStaffComplianceRow(st, seedObj)
          : null;
        const stName = st.name || cand.name || '-';
        windowLabelEn = `${stName} · Contract & NSSF`;
        windowLabelAr = `${stName} · عقد العمل والضمان`;
        windowLabelFr = `${stName} · Contrat et CNSS`;
        facts = {
          staffId: st.id || cand.id || '',
          staffName: stName,
          fatherName: st.father_name || '',
          motherName: st.mother_name || '',
          motherNameAr: st.mother_name_ar || '',
          nationality: st.nationality || '',
          dob: st.dob || '',
          nssfNo: st.nssf_no || '',
          idExpiryDate: st.id_expiry_date || '',
          workPermitNo: st.work_permit_no || '',
          workPermitExpiry: st.work_permit_expiry || '',
          residencyNo: st.residency_no || '',
          residencyExpiry: st.residency_expiry || '',
          complianceTier: compEv ? compEv.tier : 'none',
          salaryMasked: !canViewPayrollAmt,
          baseSalaryUsd: canViewPayrollAmt ? Number(baseUsd.toFixed(2)) : undefined,
          packageUsd: canViewPayrollAmt ? Number(pkgUsd.toFixed(2)) : undefined,
          packMode: p.hrPackMode || 'both',
          packLang: p.hrPackLang || 'bi'
        };
        kpis = [
          mkKpi('emp', 'Employee', 'الموظف', 'Salarié(e)', _stmtCleanParty(stName), _stmtCleanParty(emp.role || st.role || 'Staff'), _stmtCleanParty(emp.role || st.role || 'موظف'), _stmtCleanParty(emp.role || st.role || 'Employé')),
          mkKpi('nssf', 'NSSF / CNSS #', 'رقم الضمان الاجتماعي', 'N° CNSS / NSSF', st.nssf_no || 'Pending', st.nationality || '-', st.nationality || '-', st.nationality || '-'),
          mkKpi('comp', 'Compliance Status', 'حالة الامتثال', 'Statut conformité', (compEv && compEv.badgeText) ? compEv.badgeText : 'Active', st.work_permit_expiry ? `WP ${st.work_permit_expiry}` : 'ID & Permit check', st.work_permit_expiry ? `إجازة ${st.work_permit_expiry}` : 'متابعة الصلاحية', st.work_permit_expiry ? `Permis ${st.work_permit_expiry}` : 'Suivi échéances', compEv && (compEv.tier === 'expired' || compEv.tier === 'critical_7') ? 'neg' : 'ok'),
          mkKpi('sal', 'Monthly Package', 'الراتب الشهري', 'Rémunération mensuelle', canViewPayrollAmt ? fmtUsd(pkgUsd, 2) : 'Restricted', canViewPayrollAmt ? `Base ${fmtUsd(baseUsd, 2)}` : 'Masked for this role', canViewPayrollAmt ? `الأساسي ${fmtUsd(baseUsd, 2)}` : 'محجوب لهذه الصلاحية', canViewPayrollAmt ? `Base ${fmtUsd(baseUsd, 2)}` : 'Masqué pour ce rôle')
        ];
      }
    }

    function uniqCount(arr) {
      const s = new Set();
      (arr || []).forEach(v => { if (v) s.add(String(v)); });
      return s.size;
    }

    const uiLangSig = (typeof window !== 'undefined' && window.MFG_I18N && typeof window.MFG_I18N.getLang === 'function') ? window.MFG_I18N.getLang() : 'en';
    const paramSig = (meta.params || []).map(pk => `${pk}:${p[pk] || ''}`).join('|') + (stmtId === '28' ? `|he:${p.hrEmp || ''}|hm:${p.hrPackMode || ''}|hl:${p.hrPackLang || ''}|uil:${uiLangSig}|sal:${_isBordereauPayrollAmtAllowed(STATE) ? 1 : 0}|bc:${p.hrBordereauCo || ''}|by:${p.hrBordereauYear || ''}|bp:${p.hrBordereauPeriod || ''}|hb:${Array.isArray(p.hrBatchTargets) ? p.hrBatchTargets.map(x => `${x.staffId || ''}:${x.empId || ''}:${x.staffName || ''}`).join(',') : ''}` : '');
    const customRev = (seedObj && (seedObj._customRev || seedObj._indCustomRev || seedObj._industryRev)) || 0;
    // Diesel rights of the reading seat are part of the key: a cover note written for a seat that reads fuel money
    // (Fuel Log, Driver Statement) is never served from the cache to a seat that may not.
    const fuelFe = (typeof window !== 'undefined') ? window.MFG_FUEL_ECON : null;
    const fuelSeatSig = (fuelFe && fuelFe.mayReadPrice)
      ? Array.from(new Set((ctx.fuelAll || []).map(r => String(r.co || '')))).sort().map(c => `${c}:${fuelFe.mayReadPrice(c) ? '1' : '0'}`).join(',')
      : 'x';
    const rdlLockSum = _rdlStmtLock();
    const sumPhSig = (rdlLockSum && typeof rdlLockSum.partyHygieneSig === 'function') ? rdlLockSum.partyHygieneSig(ctx.ind) : '0';
    const sumWmSig = (rdlLockSum && typeof rdlLockSum.watermarkSig === 'function') ? rdlLockSum.watermarkSig(ctx.ind) : '0';
    const scopeKey = `stmt|${stmtId}|${effCoKey}|${ctx.ind}|${ctx.basis}|${ctx.officialScope ? '1' : '0'}|${canViewBooks ? '1' : '0'}|${canViewProfit ? '1' : '0'}|${rdlLens && rdlLens.expenses ? '1' : '0'}|${rdlLens && rdlLens.tax ? '1' : '0'}|${rdlLens && rdlLens.partnerSplits ? '1' : '0'}|${canViewSentinels ? '1' : '0'}|${fuelSeatSig}|${paramSig}|${customRev}|ph:${sumPhSig}|wm:${sumWmSig}|dm:${stmtIsDemo(ctx) ? 1 : 0}|ff:${stmtFullFin() ? 1 : 0}`;

    return {
      stmtId,
      stmtTitle: meta.title,
      stmtAr: meta.ar,
      stmtFr: STMT_FR_TITLES[stmtId] || meta.title,
      stmtCat: meta.cat,
      industry: ctx.ind || 'Manufacturing',
      coKey: effCoKey,
      companyShort: L.short,
      companyLegal: _stmtCleanParty(L.legal),
      companyAr: L.ar,
      windowMode,
      from: p.from,
      to: p.to,
      asof: p.asof || p.to,
      windowLabelEn,
      windowLabelAr,
      windowLabelFr,
      scopeKey,
      canViewBooks,
      canViewProfit,
      canViewSentinels,
      pinnedCoverNote: Boolean(ctx.rdl && ctx.rdl.pinnedCoverNote),
      tieCheck,
      kpis,
      facts
    };
  }

  function syncPinnedStatementCoverNote(rootOrDoc, STATE) {
    const doc = (rootOrDoc && rootOrDoc.querySelector) ? rootOrDoc : (typeof document !== 'undefined' ? document : null);
    if (!doc) return null;
    const sheet = doc.querySelector('#printableSheet') || (doc.id === 'printableSheet' ? doc : null);
    if (!sheet) return null;
    const existing = sheet.querySelector('#stmtPinnedCoverNote');
    const pinned = Boolean(STATE && STATE.rdl && STATE.rdl.pinnedCoverNote);
    if (!pinned) {
      if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
      return null;
    }
    if (typeof window === 'undefined' || !window.MFG_ASK || typeof window.MFG_ASK.renderStatementPinnedCoverNoteHtml !== 'function') {
      return null;
    }
    const html = window.MFG_ASK.renderStatementPinnedCoverNoteHtml();
    if (!html) {
      if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
      return null;
    }
    const tmp = document.createElement('div');
    tmp.innerHTML = html.trim();
    const freshEl = tmp.firstElementChild;
    if (!freshEl) return null;
    if (existing && existing.parentNode) {
      existing.parentNode.replaceChild(freshEl, existing);
    } else {
      const titleBlk = sheet.querySelector('.rdl-title-block');
      if (titleBlk && titleBlk.nextSibling) {
        sheet.insertBefore(freshEl, titleBlk.nextSibling);
      } else if (titleBlk) {
        sheet.appendChild(freshEl);
      } else {
        sheet.insertBefore(freshEl, sheet.firstChild);
      }
    }
    const unpinBtn = freshEl.querySelector('[data-stmt-unpin-cover]');
    if (unpinBtn) {
      unpinBtn.addEventListener('click', ev => {
        ev.preventDefault();
        ev.stopPropagation();
        if (STATE && STATE.rdl) STATE.rdl.pinnedCoverNote = false;
        if (freshEl.parentNode) freshEl.parentNode.removeChild(freshEl);
        if (window.MFG_ASK && typeof window.MFG_ASK.syncStatementPinButtonState === 'function') {
          window.MFG_ASK.syncStatementPinButtonState(false);
        }
      });
    }
    return freshEl;
  }

  const RDL_GROUP_ORDER = ['Digest', 'Statements', 'General Ledger', 'Registers', 'Tax & Recon', 'Counterparties', 'Documents'];

  function renderStatementsView(SEED, STATE) {
    const ctx = buildRdlContext(SEED, STATE);
    _syncStmt14ShareModalScope(ctx, STATE);
    _syncStmt16ShareModalScope(ctx, STATE);
    const catalog = getVisibleRdlCatalog(STATE);
    if (!catalog.length) {
      STATE.activeStatement = '';
      return `
        <div class="rdl-suite-wrap">
          <div class="rdl-viewer-shell">
            <div class="rdl-suite-hdr no-print">
              <h1 class="rdl-suite-title sr-only">Statements &amp; Reports</h1>
              <div class="rdl-tb-left">
                <span class="rdl-suite-pill">Restricted</span>
                <span class="rdl-menu-crumb"><b>Restricted</b></span>
              </div>
            </div>
            <div class="rdl-canvas">
              <div class="statement-sheet rdl-sheet" id="printableSheet">
                ${renderRdlRestrictedSheet(RDL_CATALOG[0], ctx.co, 'Statements & Reports', 'Restricted by seat permissions')}
              </div>
            </div>
          </div>
        </div>
      `;
    }
    const activeId = String(STATE.activeStatement || '01').padStart(2, '0');
    const meta = catalog.find(x => x.id === activeId) || catalog[0];
    if (!meta) return '';
    STATE.activeStatement = meta.id;
    const q = (ctx.rdl.search || '').trim().toLowerCase();
    const visibleCats = RDL_CATEGORIES.filter(c => c === 'All' || catalog.some(r => r.cat === c));
    const cat = visibleCats.includes(ctx.rdl.cat) ? ctx.rdl.cat : 'All';
    const catalogCollapsed = Boolean(ctx.rdl.catalogCollapsed);

    const catCounts = {};
    catalog.forEach(r => {
      catCounts[r.cat] = (catCounts[r.cat] || 0) + 1;
    });

    const orderedGroups = RDL_GROUP_ORDER.filter(c => catalog.some(r => r.cat === c));
    const isFilteredDeck = Boolean(q || cat !== 'All' || orderedGroups.length < 7);

    return `
      <div class="rdl-suite-wrap">
        <div class="rdl-viewer-shell">
          <div class="rdl-suite-hdr no-print">
            <h1 class="rdl-suite-title sr-only">Statements &amp; Reports</h1>
            <div class="rdl-tb-left">
              <div class="rdl-tb-nav-group" role="group" aria-label="Step between reports">
                <button type="button" class="rdl-tb-btn rdl-tb-icon-btn" id="rdlPrevBtn" aria-label="Previous report">◁</button>
                <span class="rdl-tb-page"><b>${esc(meta.id)}</b> / ${String(catalog.length).padStart(2, '0')}</span>
                <button type="button" class="rdl-tb-btn rdl-tb-icon-btn" id="rdlNextBtn" aria-label="Next report">▷</button>
              </div>
              <span class="rdl-suite-pill">${esc(meta.cat)}</span>
              <span class="rdl-menu-crumb"><b>RDL-${esc(meta.id)} ${esc(meta.title)}</b> <span class="rdl-crumb-ar" dir="rtl">${esc(meta.ar)}</span></span>
            </div>
            <div class="rdl-tb-right">
              <div class="rdl-search-wrap">
                <input type="search" class="rdl-search-input" id="rdlSearchInput" placeholder="Filter ${catalog.length} reports..." value="${esc(ctx.rdl.search || '')}" aria-label="Filter ${catalog.length} reports" />
              </div>
              <button type="button" class="rdl-tb-btn rdl-catalog-toggle ${!catalogCollapsed ? 'active' : ''}" id="rdlToggleCatalogBtn" aria-label="Toggle report catalog">
                <span class="rdl-tb-caret">${catalogCollapsed ? '▸' : '▾'}</span> Catalog (${catalog.length})
              </button>
              <button type="button" class="rdl-tb-btn rdl-param-toggle ${ctx.rdl.paramsOpen ? 'active' : ''}" id="rdlToggleParamsBtn">
                <span class="rdl-tb-caret">${ctx.rdl.paramsOpen ? '▾' : '▸'}</span> Parameters
              </button>
              <span class="rdl-tb-divider"></span>
              <button type="button" class="rdl-tb-btn rdl-explain-btn" id="stmtExplainVarianceBtn" data-stmt-explain="1" aria-expanded="false" aria-label="Explain statement variance">${ic('sparkles')}<span class="stmt-exp-lbl">Explain</span></button>
              <button type="button" class="rdl-tb-btn rdl-listen-btn" id="stmtListenSummaryBtn" data-stmt-summary="1" aria-pressed="false" aria-label="Listen to statement summary">${ic('audio')}<span class="stmt-lsn-lbl">Listen</span></button>
              <span class="rdl-tb-divider"></span>
              <button type="button" class="rdl-tb-btn" id="printStmtBtn" aria-label="Print or Save as PDF">${ic('printer')} Print / PDF</button>
              <button type="button" class="rdl-tb-btn" id="rdlExportCsvBtn" aria-label="Export current report to CSV">${ic('download')} CSV</button>
            </div>
          </div>

          <div class="rdl-tab-bar no-print ${catalogCollapsed ? 'is-collapsed' : ''}" role="tablist" aria-label="${catalog.length} Paginated Reports">
            <div class="rdl-cats sr-only" role="tablist" aria-label="Report categories">
              <span class="rdl-cats-lbl">DOMAIN FILTER</span>
              ${visibleCats.map(c => `
                <button type="button" class="rdl-cat-btn ${cat === c ? 'active' : ''}" data-rdl-cat="${esc(c)}">
                  <span>${c === 'All' ? 'All Domains' : esc(c)}</span>
                  <span class="rdl-cat-cnt">${c === 'All' ? catalog.length : (catCounts[c] || 0)}</span>
                </button>
              `).join('')}
            </div>

            <div class="rdl-grouped-pods ${isFilteredDeck ? 'has-filtered-pod' : ''}">
              ${orderedGroups.map(grpCat => {
                const grpItems = catalog.filter(r => r.cat === grpCat);
                const hasActive = grpItems.some(r => r.id === meta.id);
                const matchCat = (cat === 'All' || grpCat === cat);
                const anyMatchQ = !q || grpItems.some(r =>
                  r.title.toLowerCase().includes(q) ||
                  r.cat.toLowerCase().includes(q) ||
                  r.ar.includes(q) ||
                  r.id.includes(q)
                );
                const podHidden = !(matchCat && anyMatchQ) ? 'rdl-pod-filtered' : '';
                return `
                  <div class="rdl-group-pod ${hasActive ? 'is-active-pod' : ''} ${podHidden}" data-rdl-pod="${esc(grpCat)}">
                    <div class="rdl-pod-hdr" data-rdl-pod-jump="${esc(grpCat)}">
                      <span class="rdl-pod-title">${esc(grpCat)}</span>
                      <span class="rdl-pod-count">${grpItems.length}</span>
                    </div>
                    <div class="rdl-pod-items">
                      ${grpItems.map(r => {
                        const itemMatchCat = (cat === 'All' || r.cat === cat);
                        const itemMatchQ = !q || r.title.toLowerCase().includes(q) || r.cat.toLowerCase().includes(q) || r.ar.includes(q) || r.id.includes(q);
                        const hiddenClass = (itemMatchCat && itemMatchQ) ? '' : 'rdl-tab-filtered';
                        return `
                          <button type="button"
                            class="rdl-tab stmt-card ${r.id === meta.id ? 'active' : ''} ${hiddenClass}"
                            data-stmt="${r.id}"
                            data-cat="${esc(r.cat)}"
                            aria-label="RDL-${r.id}: ${esc(r.title)} (${esc(r.ar)})">
                            <span class="rdl-tcat sr-only">${esc(r.cat)}</span>
                            <span class="rdl-tid">${esc(r.id)}</span>
                            <span class="rdl-ttitle">${esc(r.title)}</span>
                          </button>
                        `;
                      }).join('')}
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          </div>

          <div class="no-print" id="rdlParamContainer">
            ${renderParamBarHtml(meta, ctx)}
          </div>

          <div class="rdl-canvas">
            <div class="statement-sheet rdl-sheet" id="printableSheet">
              ${renderRdlSheet(meta.id, ctx)}
            </div>
          </div>
        </div>
      </div>
    `;
  }

  function wireStatementsEvents(root, SEED, STATE, rerenderFn) {
    if (!root) return;
    const ctx = buildRdlContext(SEED, STATE);

    const syncHeaderMeta = (meta, catalog) => {
      const crumb = root.querySelector('.rdl-menu-crumb');
      if (crumb) crumb.innerHTML = `<b>RDL-${esc(meta.id)} ${esc(meta.title)}</b> <span class="rdl-crumb-ar" dir="rtl">${esc(meta.ar)}</span>`;
      const pill = root.querySelector('.rdl-suite-pill');
      if (pill) pill.textContent = meta.cat;
      const pg = root.querySelector('.rdl-tb-page');
      if (pg) pg.innerHTML = `<b>${esc(meta.id)}</b> / ${String(catalog.length).padStart(2, '0')}`;
      root.querySelectorAll('.rdl-group-pod').forEach(pod => {
        pod.classList.toggle('is-active-pod', pod.getAttribute('data-rdl-pod') === meta.cat);
      });
    };

    const refreshSheetAndParams = () => {
      const updatedCtx = buildRdlContext(SEED, STATE);
      _syncStmt14ShareModalScope(updatedCtx, STATE);
      _syncStmt16ShareModalScope(updatedCtx, STATE);
      const catalog = getVisibleRdlCatalog(STATE);
      if (!catalog.length) {
        STATE.activeStatement = '';
        const sheet = root.querySelector('#printableSheet');
        if (sheet) sheet.innerHTML = renderRdlRestrictedSheet(RDL_CATALOG[0], updatedCtx.co, 'Statements & Reports', 'Restricted by seat permissions');
        return;
      }
      const activeId = String(STATE.activeStatement || '01').padStart(2, '0');
      const meta = catalog.find(x => x.id === activeId) || catalog[0];
      if (!meta) return;
      STATE.activeStatement = meta.id;
      syncHeaderMeta(meta, catalog);
      const paramCont = root.querySelector('#rdlParamContainer');
      if (paramCont) paramCont.innerHTML = renderParamBarHtml(meta, updatedCtx);
      const sheet = root.querySelector('#printableSheet');
      if (sheet) sheet.innerHTML = renderRdlSheet(meta.id, updatedCtx);
      syncPinnedStatementCoverNote(root, STATE);
      wireParamControls();
      wireTableSorting();
      wireInteractiveSheetEnhancements(meta, updatedCtx);
      if (window.MFG_TABLE_COLS && typeof window.MFG_TABLE_COLS.enhanceAllTables === 'function') {
        window.MFG_TABLE_COLS.enhanceAllTables(root, STATE);
      }
      if (window.MFG_I18N && typeof window.MFG_I18N.getLang === 'function' && window.MFG_I18N.getLang() !== 'en' && typeof window.MFG_I18N.translateDom === 'function') {
        if (paramCont) window.MFG_I18N.translateDom(paramCont);
        if (sheet) window.MFG_I18N.translateDom(sheet);
      }
      if (window.MFG_ASK && typeof window.MFG_ASK.syncStatementSummaryOnChange === 'function') {
        window.MFG_ASK.syncStatementSummaryOnChange();
      }
    };

    // Category filter buttons
    root.querySelectorAll('[data-rdl-cat]').forEach(btn => {
      btn.addEventListener('click', () => {
        const nextCat = btn.dataset.rdlCat || 'All';
        ctx.rdl.cat = nextCat;
        ctx.rdl.catalogCollapsed = false;
        if (nextCat !== 'All') {
          const catalog = getVisibleRdlCatalog(STATE);
          const curId = String(STATE.activeStatement || '01').padStart(2, '0');
          const curMeta = catalog.find(x => x.id === curId);
          if (!curMeta || curMeta.cat !== nextCat) {
            const firstInCat = catalog.find(x => x.cat === nextCat);
            if (firstInCat) STATE.activeStatement = firstInCat.id;
          }
        }
        rerenderFn();
      });
    });

    // Clicking a domain pod header jumps to the first report in that domain
    root.querySelectorAll('[data-rdl-pod-jump]').forEach(hdr => {
      hdr.addEventListener('click', () => {
        const grpCat = hdr.getAttribute('data-rdl-pod-jump');
        const catalog = getVisibleRdlCatalog(STATE);
        const firstInCat = catalog.find(x => x.cat === grpCat);
        if (firstInCat && STATE.activeStatement !== firstInCat.id) {
          STATE.activeStatement = firstInCat.id;
          root.querySelectorAll('.stmt-card[data-stmt]').forEach(b => b.classList.toggle('active', b.dataset.stmt === firstInCat.id));
          refreshSheetAndParams();
        }
      });
    });

    // Search input
    const searchInput = root.querySelector('#rdlSearchInput');
    if (searchInput) {
      searchInput.addEventListener('input', () => {
        ctx.rdl.search = searchInput.value || '';
        const q = ctx.rdl.search.trim().toLowerCase();
        const cat = ctx.rdl.cat || 'All';
        if (q && ctx.rdl.catalogCollapsed) {
          ctx.rdl.catalogCollapsed = false;
          const tabBar = root.querySelector('.rdl-tab-bar');
          if (tabBar) tabBar.classList.remove('is-collapsed');
        }
        const podsWrap = root.querySelector('.rdl-grouped-pods');
        if (podsWrap) {
          const totalPods = root.querySelectorAll('.rdl-group-pod').length;
          podsWrap.classList.toggle('has-filtered-pod', Boolean(q || cat !== 'All' || totalPods < 7));
        }
        root.querySelectorAll('.rdl-tab[data-stmt]').forEach(tab => {
          const r = RDL_CATALOG.find(x => x.id === tab.dataset.stmt);
          if (!r) return;
          const mCat = (cat === 'All' || r.cat === cat);
          const mQ = !q || r.title.toLowerCase().includes(q) || r.cat.toLowerCase().includes(q) || r.ar.includes(q) || r.id.includes(q);
          tab.classList.toggle('rdl-tab-filtered', !(mCat && mQ));
        });
        root.querySelectorAll('.rdl-group-pod').forEach(pod => {
          const anyVisible = [...pod.querySelectorAll('.rdl-tab[data-stmt]')].some(t => !t.classList.contains('rdl-tab-filtered'));
          pod.classList.toggle('rdl-pod-filtered', !anyVisible);
        });
      });
    }

    // 22 report tab buttons
    root.querySelectorAll('.stmt-card[data-stmt]').forEach(btn => {
      btn.addEventListener('click', () => {
        STATE.activeStatement = btn.dataset.stmt;
        root.querySelectorAll('.stmt-card[data-stmt]').forEach(b => b.classList.toggle('active', b === btn));
        refreshSheetAndParams();
      });
    });

    // Prev / Next report buttons
    const prevBtn = root.querySelector('#rdlPrevBtn');
    const nextBtn = root.querySelector('#rdlNextBtn');
    if (prevBtn) {
      prevBtn.addEventListener('click', () => {
        const catalog = getVisibleRdlCatalog(STATE);
        if (!catalog.length) return;
        const idx = Math.max(0, catalog.findIndex(x => x.id === String(STATE.activeStatement || '01').padStart(2, '0')));
        const nextIdx = (idx - 1 + catalog.length) % catalog.length;
        STATE.activeStatement = catalog[nextIdx].id;
        rerenderFn();
      });
    }
    if (nextBtn) {
      nextBtn.addEventListener('click', () => {
        const catalog = getVisibleRdlCatalog(STATE);
        if (!catalog.length) return;
        const idx = Math.max(0, catalog.findIndex(x => x.id === String(STATE.activeStatement || '01').padStart(2, '0')));
        const nextIdx = (idx + 1) % catalog.length;
        STATE.activeStatement = catalog[nextIdx].id;
        rerenderFn();
      });
    }

    // Explain Variance & Listen Summary buttons
    const explainBtn = root.querySelector('#stmtExplainVarianceBtn');
    const listenBtn = root.querySelector('#stmtListenSummaryBtn');
    if (explainBtn) {
      explainBtn.addEventListener('click', ev => {
        ev.preventDefault();
        ev.stopPropagation();
        if (window.MFG_ASK && typeof window.MFG_ASK.toggleStatementVariance === 'function') {
          window.MFG_ASK.toggleStatementVariance(explainBtn);
        }
      });
    }
    if (listenBtn) {
      listenBtn.addEventListener('click', ev => {
        ev.preventDefault();
        ev.stopPropagation();
        if (window.MFG_ASK && typeof window.MFG_ASK.speakStatementSummary === 'function') {
          window.MFG_ASK.speakStatementSummary(listenBtn);
        }
      });
    }

    // Marked as sent (Customer and Supplier Statements) - delegated once on root so switching reports or parameters preserves wiring without stacking
    _activeRdlRootEl = root;
    root._stmtSentRerender = rerenderFn;
    if (!root.dataset.stmtSentDelegated) {
      root.dataset.stmtSentDelegated = '1';
      const handleStmt16CompareFile = async (fileObj) => {
        if (!fileObj) return;
        const curCtx = buildRdlContext(SEED, STATE);
        const curLens = _rdlSeatLens(curCtx);
        if ((curCtx.state && curCtx.state.kioskLocked) || (!curLens.books && !curLens.expenses)) return;
        const curM = buildStmt16Model(curCtx);
        _syncStmt16CompareScope(curCtx, curM);
        const startGen = ++_stmt16CompareState.scanGen;
        const startSig = _stmt16CompareState.scopeSig;
        _stmt16CompareState.open = true;
        _stmt16CompareState.busy = true;
        _stmt16CompareState.statusMsg = 'Scanning vendor statement...';
        _stmt16CompareState.statusTone = '';
        if (typeof root._stmtSentRerender === 'function') root._stmtSentRerender();
        const aie = window.MFG_AI_EDGE;
        let res = null;
        if (aie && typeof aie.extractVendorSoaVouchers === 'function') {
          res = await aie.extractVendorSoaVouchers({
            file: fileObj,
            supplier: curM.supName,
            legLabel: curM.legLbl.en,
            industry: curCtx.ind
          });
        } else {
          res = { ok: false, error: 'Smart scan unavailable offline: paste statement lines below' };
        }
        if (startGen !== _stmt16CompareState.scanGen || startSig !== _stmt16CompareState.scopeSig) return;
        _stmt16CompareState.busy = false;
        if (res && res.ok && res.text) {
          _stmt16CompareState.text = res.text;
          _stmt16CompareState.statusMsg = res.mode === 'local_text' ? 'Loaded CSV/text statement' : 'Extracted vendor statement lines';
          _stmt16CompareState.statusTone = 'is-good';
          _stmt16CompareState.filterChip = 'exceptions';
          _saveStmt16CmpForKey(_stmt16CompareState.persistKey);
        } else {
          _stmt16CompareState.statusMsg = (res && res.error) || 'Could not read file: paste lines manually';
          _stmt16CompareState.statusTone = 'is-warn';
        }
        if (typeof root._stmtSentRerender === 'function') root._stmtSentRerender();
      };
      root.addEventListener('input', ev => {
        const ta = ev.target && ev.target.id === 'stmt16CompareInput' ? ev.target : null;
        if (ta && root.contains(ta)) {
          _stmt16CompareState.text = ta.value;
          if (_stmt16CompareState.persistKey) _scheduleStmt16CmpSave(_stmt16CompareState.persistKey);
        }
      });
      root.addEventListener('change', ev => {
        const fi = ev.target && ev.target.id === 'stmt16CompareFileInput' ? ev.target : null;
        if (fi && root.contains(fi) && fi.files && fi.files[0]) {
          const pickedFile = fi.files[0];
          fi.value = '';
          handleStmt16CompareFile(pickedFile);
        }
      });
      root.addEventListener('dragover', ev => {
        const dz = ev.target && ev.target.closest ? ev.target.closest('#stmt16CompareDropzone') : null;
        if (dz && root.contains(dz)) {
          ev.preventDefault();
          dz.classList.add('is-dragover');
        }
      });
      root.addEventListener('dragleave', ev => {
        const dz = ev.target && ev.target.closest ? ev.target.closest('#stmt16CompareDropzone') : null;
        if (dz && root.contains(dz)) dz.classList.remove('is-dragover');
      });
      root.addEventListener('drop', ev => {
        const dz = ev.target && ev.target.closest ? ev.target.closest('#stmt16CompareDropzone') : null;
        if (!dz || !root.contains(dz)) return;
        ev.preventDefault();
        dz.classList.remove('is-dragover');
        const f = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
        if (f) handleStmt16CompareFile(f);
      });
      root.addEventListener('click', ev => {
        const cmpToggle = ev.target && ev.target.closest ? ev.target.closest('#stmt16CompareBtn') : null;
        if (cmpToggle && root.contains(cmpToggle)) {
          ev.preventDefault();
          ev.stopPropagation();
          const curCtx = buildRdlContext(SEED, STATE);
          const curLens = _rdlSeatLens(curCtx);
          if ((curCtx.state && curCtx.state.kioskLocked) || (!curLens.books && !curLens.expenses)) return;
          _syncStmt16CompareScope(curCtx, buildStmt16Model(curCtx));
          _stmt16CompareState.open = !_stmt16CompareState.open;
          if (_stmt16CompareState.open && !String(_stmt16CompareState.text || '').trim() && _stmt16CompareState.persistKey) {
            const saved = _getStmt16CmpEntry(_stmt16CompareState.persistKey);
            if (saved) _hydrateStmt16CmpFromSaved(saved, Boolean(curLens.books));
          }
          if (_stmt16CompareState.persistKey && (_stmt16CmpSaveTimer || String(_stmt16CompareState.text || '').trim())) {
            _saveStmt16CmpForKey(_stmt16CompareState.persistKey);
          }
          if (typeof root._stmtSentRerender === 'function') root._stmtSentRerender();
          return;
        }
        const cmpClose = ev.target && ev.target.closest ? ev.target.closest('#stmt16CompareCloseBtn') : null;
        if (cmpClose && root.contains(cmpClose)) {
          ev.preventDefault();
          _stmt16CompareState.open = false;
          if (_stmt16CompareState.persistKey && (_stmt16CmpSaveTimer || String(_stmt16CompareState.text || '').trim())) {
            _saveStmt16CmpForKey(_stmt16CompareState.persistKey);
          }
          if (typeof root._stmtSentRerender === 'function') root._stmtSentRerender();
          return;
        }
        const cmpScan = ev.target && ev.target.closest ? ev.target.closest('#stmt16CompareScanBtn') : null;
        if (cmpScan && root.contains(cmpScan)) {
          ev.preventDefault();
          const fi = root.querySelector('#stmt16CompareFileInput');
          if (fi) fi.click();
          return;
        }
        const cmpClear = ev.target && ev.target.closest ? ev.target.closest('#stmt16CompareClearBtn') : null;
        if (cmpClear && root.contains(cmpClear)) {
          ev.preventDefault();
          _stmt16CompareState.scanGen += 1;
          _stmt16CompareState.busy = false;
          _stmt16CompareState.text = '';
          _stmt16CompareState.statusMsg = '';
          _stmt16CompareState.statusTone = '';
          _stmt16CompareState.lastResult = null;
          _deleteStmt16CmpForKey(_stmt16CompareState.persistKey);
          if (typeof root._stmtSentRerender === 'function') root._stmtSentRerender();
          return;
        }
        const cmpRun = ev.target && ev.target.closest ? ev.target.closest('#stmt16CompareRunBtn') : null;
        if (cmpRun && root.contains(cmpRun)) {
          ev.preventDefault();
          const ta = root.querySelector('#stmt16CompareInput');
          if (ta) _stmt16CompareState.text = ta.value;
          _stmt16CompareState.filterChip = 'exceptions';
          if (_stmt16CompareState.persistKey) _saveStmt16CmpForKey(_stmt16CompareState.persistKey);
          if (typeof root._stmtSentRerender === 'function') root._stmtSentRerender();
          return;
        }
        const cmpScopeBtn = ev.target && ev.target.closest ? ev.target.closest('[data-stmt16-cmp-scope]') : null;
        if (cmpScopeBtn && root.contains(cmpScopeBtn)) {
          ev.preventDefault();
          const nextSc = cmpScopeBtn.getAttribute('data-stmt16-cmp-scope') || 'invoices';
          _stmt16CompareState.scopeMode = nextSc === 'all' ? 'all' : 'invoices';
          if (_stmt16CompareState.persistKey && (_stmt16CmpSaveTimer || String(_stmt16CompareState.text || '').trim())) {
            _saveStmt16CmpForKey(_stmt16CompareState.persistKey);
          }
          if (typeof root._stmtSentRerender === 'function') root._stmtSentRerender();
          return;
        }
        const cmpChipBtn = ev.target && ev.target.closest ? ev.target.closest('[data-stmt16-cmp-chip]') : null;
        if (cmpChipBtn && root.contains(cmpChipBtn)) {
          ev.preventDefault();
          _stmt16CompareState.filterChip = cmpChipBtn.getAttribute('data-stmt16-cmp-chip') || 'exceptions';
          if (_stmt16CompareState.persistKey && (_stmt16CmpSaveTimer || String(_stmt16CompareState.text || '').trim())) {
            _saveStmt16CmpForKey(_stmt16CompareState.persistKey);
          }
          if (typeof root._stmtSentRerender === 'function') root._stmtSentRerender();
          return;
        }
        const settleBtn = ev.target && ev.target.closest ? ev.target.closest('#stmt16SettleLegBtn') : null;
        if (settleBtn && root.contains(settleBtn)) {
          ev.preventDefault();
          ev.stopPropagation();
          const ent = window.MFG_ENTERPRISE;
          if (ent && typeof ent.openStmt16LegSettlement === 'function') {
            ent.openStmt16LegSettlement();
          }
          return;
        }
        const share14Btn = ev.target && ev.target.closest ? ev.target.closest('#stmt14ShareConfirmBtn') : null;
        if (share14Btn && root.contains(share14Btn)) {
          ev.preventDefault();
          ev.stopPropagation();
          openStmt14ShareModal();
          return;
        }
        const shareBtn = ev.target && ev.target.closest ? ev.target.closest('#stmt16ShareConfirmBtn') : null;
        if (shareBtn && root.contains(shareBtn)) {
          ev.preventDefault();
          ev.stopPropagation();
          openStmt16ShareModal();
          return;
        }
        const shareDiscBtn = ev.target && ev.target.closest ? ev.target.closest('#stmt16ShareDiscrepancyBtn') : null;
        if (shareDiscBtn && root.contains(shareDiscBtn)) {
          ev.preventDefault();
          ev.stopPropagation();
          openStmt16ShareModal(null, { mode: 'discrepancy' });
          return;
        }
        const postMissingBtn = ev.target && ev.target.closest ? ev.target.closest('[data-stmt16-post-missing]') : null;
        if (postMissingBtn && root.contains(postMissingBtn)) {
          ev.preventDefault();
          ev.stopPropagation();
          const rIdx = Number(postMissingBtn.getAttribute('data-stmt16-post-missing'));
          const cmpNow = _stmt16CompareState.lastResult;
          const rowObj = (cmpNow && Array.isArray(cmpNow.rows) && Number.isInteger(rIdx) && rIdx >= 0)
            ? cmpNow.rows[rIdx]
            : null;
          const ent = window.MFG_ENTERPRISE;
          if (rowObj && ent && typeof ent.openStmt16MissingSlip === 'function') {
            const curCtx = buildRdlContext(SEED, STATE);
            const curM = buildStmt16Model(curCtx);
            ent.openStmt16MissingSlip({
              ind: curCtx.ind,
              co: curM.co,
              leg: curM.leg,
              supName: curM.supName,
              allLegsTx: curM.allLegsTx,
              row: rowObj
            });
          }
          return;
        }
        const retBtn14 = ev.target && ev.target.closest ? ev.target.closest('[data-stmt14-return]') : null;
        if (retBtn14 && root.contains(retBtn14)) {
          ev.preventDefault();
          ev.stopPropagation();
          const ent = window.MFG_ENTERPRISE;
          const stObj = (ent && ent.STATE) || window.STATE;
          const ret = stObj && stObj.stmt14ReturnCtx;
          if (ret && ret.view && (ret.userIdx === undefined || ret.userIdx === stObj.activeUserIdx) && ent && typeof ent.setView === 'function') {
            stObj.stmt14ReturnCtx = null;
            if (ret.chipFilter != null) stObj.chipFilter = ret.chipFilter;
            if (ret.search != null) stObj.search = ret.search;
            if (ret.colFilters && typeof ret.colFilters === 'object') stObj.colFilters = ret.colFilters;
            ent.setView(ret.view, { reset: false });
            setTimeout(() => {
              if (window.MFG_HUBS && typeof window.MFG_HUBS.releaseLaterBlocks === 'function') {
                window.MFG_HUBS.releaseLaterBlocks();
              }
              const wsEl = document.getElementById('workspace');
              if (ret.scrollTop > 0 && wsEl) {
                wsEl.scrollTop = ret.scrollTop;
              } else {
                const pnl = ret.panelId ? document.getElementById(ret.panelId) : null;
                if (pnl && typeof pnl.scrollIntoView === 'function') pnl.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }
            }, 60);
          }
          return;
        }
        const inspectDeltaBtn = ev.target && ev.target.closest ? ev.target.closest('[data-stmt16-inspect-delta]') : null;
        if (inspectDeltaBtn && root.contains(inspectDeltaBtn)) {
          ev.preventDefault();
          ev.stopPropagation();
          const rIdx = Number(inspectDeltaBtn.getAttribute('data-stmt16-inspect-delta'));
          const cmpNow = _stmt16CompareState.lastResult;
          const rowObj = (cmpNow && Array.isArray(cmpNow.rows) && Number.isInteger(rIdx) && rIdx >= 0)
            ? cmpNow.rows[rIdx]
            : null;
          const ent = window.MFG_ENTERPRISE;
          if (rowObj && ent && typeof ent.openStmt16DeltaRecord === 'function') {
            const curCtx = buildRdlContext(SEED, STATE);
            const curM = buildStmt16Model(curCtx);
            ent.openStmt16DeltaRecord({
              ind: curCtx.ind,
              co: curM.co,
              leg: curM.leg,
              supName: curM.supName,
              row: rowObj
            });
          }
          return;
        }
        const retBtn25 = ev.target && ev.target.closest ? ev.target.closest('[data-stmt25-return]') : null;
        if (retBtn25 && root.contains(retBtn25)) {
          ev.preventDefault();
          ev.stopPropagation();
          const ent = window.MFG_ENTERPRISE;
          const stObj = (ent && ent.STATE) || window.STATE;
          const ret = stObj && stObj.stmt25ReturnCtx;
          if (ret && ret.view && (ret.userIdx === undefined || ret.userIdx === stObj.activeUserIdx) && ent && typeof ent.setView === 'function') {
            stObj.stmt25ReturnCtx = null;
            if (ret.chipFilter != null) stObj.chipFilter = ret.chipFilter;
            if (ret.search != null) stObj.search = ret.search;
            if (ret.colFilters && typeof ret.colFilters === 'object') stObj.colFilters = ret.colFilters;
            if (ret.trdSoaParty !== undefined) stObj.trdSoaParty = ret.trdSoaParty || '';
            ent.setView(ret.view, { reset: false });
            setTimeout(() => {
              const wsEl = document.getElementById('workspace');
              if (ret.scrollTop > 0 && wsEl) wsEl.scrollTop = ret.scrollTop;
              else if (ret.panelId) {
                const pnl = document.getElementById(ret.panelId);
                if (pnl && typeof pnl.scrollIntoView === 'function') pnl.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }
            }, 60);
          }
          return;
        }
        const allShBtn25 = ev.target && ev.target.closest ? ev.target.closest('[data-stmt25-all-sh]') : null;
        if (allShBtn25 && root.contains(allShBtn25)) {
          ev.preventDefault();
          ev.stopPropagation();
          ensureRdlState(STATE, SEED);
          STATE.rdl.params.trdShareholder = 'ALL';
          refreshSheetAndParams();
          return;
        }
        const retBtn20 = ev.target && ev.target.closest ? ev.target.closest('[data-stmt20-return]') : null;
        if (retBtn20 && root.contains(retBtn20)) {
          ev.preventDefault();
          ev.stopPropagation();
          const ent = window.MFG_ENTERPRISE;
          const stObj = (ent && ent.STATE) || window.STATE;
          const ret = stObj && stObj.stmt20ReturnCtx;
          if (ret && ret.view && (ret.userIdx === undefined || ret.userIdx === stObj.activeUserIdx) && ent && typeof ent.setView === 'function') {
            stObj.stmt20ReturnCtx = null;
            if (ret.chipFilter != null) stObj.chipFilter = ret.chipFilter;
            if (ret.search != null) stObj.search = ret.search;
            ent.setView(ret.view, { reset: false });
            setTimeout(() => {
              const wsEl = document.getElementById('workspace');
              if (ret.scrollTop > 0 && wsEl) wsEl.scrollTop = ret.scrollTop;
              else if (ret.panelId) {
                const pnl = document.getElementById(ret.panelId);
                if (pnl && typeof pnl.scrollIntoView === 'function') pnl.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }
            }, 60);
          }
          return;
        }
        const fixMof20Btn = ev.target && ev.target.closest ? ev.target.closest('[data-fix-party-mof]') : null;
        if (fixMof20Btn && root.contains(fixMof20Btn)) {
          ev.preventDefault();
          ev.stopPropagation();
          const pNm = fixMof20Btn.getAttribute('data-fix-party-mof') || '';
          const pRl = fixMof20Btn.getAttribute('data-party-role') || 'customer';
          const hk = stmtHooks();
          if (hk && typeof hk.openTenantTaxProfileQuickFix === 'function') hk.openTenantTaxProfileQuickFix(pNm, pRl);
          return;
        }
        const retBtn = ev.target && ev.target.closest ? ev.target.closest('[data-stmt16-return]') : null;
        if (retBtn && root.contains(retBtn)) {
          ev.preventDefault();
          ev.stopPropagation();
          const ent = window.MFG_ENTERPRISE;
          const stObj = (ent && ent.STATE) || window.STATE;
          const ret = stObj && stObj.stmt16ReturnCtx;
          if (ret && ret.view && (ret.userIdx === undefined || ret.userIdx === stObj.activeUserIdx) && ent && typeof ent.setView === 'function') {
            stObj.stmt16ReturnCtx = null;
            if (ret.chipFilter != null) stObj.chipFilter = ret.chipFilter;
            if (ret.search != null) stObj.search = ret.search;
            if (ret.colFilters && typeof ret.colFilters === 'object') stObj.colFilters = ret.colFilters;
            ent.setView(ret.view, { reset: false });
            setTimeout(() => {
              if (window.MFG_HUBS && typeof window.MFG_HUBS.releaseLaterBlocks === 'function') {
                window.MFG_HUBS.releaseLaterBlocks();
              }
              const wsEl = document.getElementById('workspace');
              if (ret.scrollTop > 0 && wsEl) {
                wsEl.scrollTop = ret.scrollTop;
              } else {
                const pnl = ret.panelId ? document.getElementById(ret.panelId) : null;
                if (pnl && typeof pnl.scrollIntoView === 'function') pnl.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }
            }, 60);
          }
          return;
        }
        const btn = ev.target && ev.target.closest ? ev.target.closest('[data-stmt-sent]') : null;
        if (!btn || !root.contains(btn)) return;
        ev.preventDefault();
        ev.stopPropagation();
        const L = window.MFG_STMT_LOCK;
        if (!L) return;
        let spec = null;
        try { spec = JSON.parse(decodeURIComponent(btn.getAttribute('data-stmt-sent-spec') || '')); } catch (_) { spec = null; }
        if (!spec) return;
        const act = btn.getAttribute('data-stmt-sent');
        const res = act === 'clear' ? L.clear(spec) : L.set(spec);
        if (res && res.ok && typeof root._stmtSentRerender === 'function') root._stmtSentRerender();
      });
    }

    // Print & CSV buttons
    const printBtn = root.querySelector('#printStmtBtn');
    const menuPrint = root.querySelector('#rdlMenuPrint');
    if (printBtn) printBtn.addEventListener('click', () => window.print());
    if (menuPrint) menuPrint.addEventListener('click', () => window.print());

    const csvBtn = root.querySelector('#rdlExportCsvBtn');
    const menuCsv = root.querySelector('#rdlMenuCsv');
    const doCsv = () => {
      const activeId = String(STATE.activeStatement || '01').padStart(2, '0');
      if (activeId === '28' && STATE.rdl && STATE.rdl.params && STATE.rdl.params.hrPackMode === 'bordereau') {
        exportCnssBordereauCsv(buildRdlContext(SEED, STATE));
        return;
      }
      const meta = RDL_CATALOG.find(x => x.id === activeId) || RDL_CATALOG[0];
      exportPrintableSheetCsv(meta, STATE.company);
    };
    if (csvBtn) csvBtn.addEventListener('click', doCsv);
    if (menuCsv) menuCsv.addEventListener('click', doCsv);

    // Toggle Catalog deck
    const toggleCatalogBtn = root.querySelector('#rdlToggleCatalogBtn');
    if (toggleCatalogBtn) {
      toggleCatalogBtn.addEventListener('click', () => {
        const catalog = getVisibleRdlCatalog(STATE);
        ctx.rdl.catalogCollapsed = !ctx.rdl.catalogCollapsed;
        toggleCatalogBtn.classList.toggle('active', !ctx.rdl.catalogCollapsed);
        toggleCatalogBtn.innerHTML = `<span class="rdl-tb-caret">${ctx.rdl.catalogCollapsed ? '▸' : '▾'}</span> Catalog (${catalog.length})`;
        const tabBar = root.querySelector('.rdl-tab-bar');
        if (tabBar) tabBar.classList.toggle('is-collapsed', Boolean(ctx.rdl.catalogCollapsed));
      });
    }

    // Toggle Parameters bar
    const toggleParamsBtn = root.querySelector('#rdlToggleParamsBtn');
    if (toggleParamsBtn) {
      toggleParamsBtn.addEventListener('click', () => {
        ctx.rdl.paramsOpen = !ctx.rdl.paramsOpen;
        toggleParamsBtn.classList.toggle('active', ctx.rdl.paramsOpen);
        toggleParamsBtn.innerHTML = `<span class="rdl-tb-caret">${ctx.rdl.paramsOpen ? '▾' : '▸'}</span> Parameters`;
        const bar = root.querySelector('#rdlParamBar');
        if (bar) bar.classList.toggle('collapsed', !ctx.rdl.paramsOpen);
      });
    }

    function highlightComboMatch(text, query) {
      const s = String(text == null ? '' : text);
      const q = String(query || '').trim();
      if (!q) return esc(s);
      const tokens = q.toLowerCase().split(/\s+/).filter(Boolean);
      if (!tokens.length) return esc(s);
      const tok = tokens[0];
      const idx = s.toLowerCase().indexOf(tok);
      if (idx < 0) return esc(s);
      return `${esc(s.slice(0, idx))}<mark class="rdl-combo-mark">${esc(s.slice(idx, idx + tok.length))}</mark>${esc(s.slice(idx + tok.length))}`;
    }

    function wireParamControls() {
      const liveCtx = buildRdlContext(SEED, STATE);

      const closeSingleCombo = (w) => {
        if (!w) return;
        w.classList.remove('open');
        const m = w.querySelector('.rdl-combo-menu');
        if (m) m.hidden = true;
        const inp = w.querySelector('.rdl-combo-input');
        if (inp && inp.dataset.typing === '1') {
          inp.dataset.typing = '';
          inp.value = inp.dataset.displayLabel || '';
          if (inp.dataset.origPlaceholder) inp.placeholder = inp.dataset.origPlaceholder;
        }
      };

      const closeAllCombos = (exceptWrap) => {
        root.querySelectorAll('.rdl-combo[data-combo-wrap]').forEach(w => {
          if (w === exceptWrap) return;
          closeSingleCombo(w);
        });
      };

      if (document.body && !document.body.dataset.rdlComboOutsideWired) {
        document.body.dataset.rdlComboOutsideWired = '1';
        document.addEventListener('mousedown', ev => {
          if (ev.target && ev.target.closest('.rdl-combo')) return;
          document.querySelectorAll('.rdl-combo.open[data-combo-wrap]').forEach(w => closeSingleCombo(w));
        });
      }

      // Date inputs (reject partial/invalid years like 0002-12-31 during typing)
      root.querySelectorAll('input.rdl-date-input[data-rdl-param]').forEach(inp => {
        inp.addEventListener('change', () => {
          const k = inp.dataset.rdlParam;
          if (!/^20[2-9]\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(String(inp.value || '').trim())) {
            inp.value = liveCtx.rdl.params[k] || '';
            return;
          }
          liveCtx.rdl.params[k] = inp.value;
          if (k === 'from' || k === 'to' || k === 'asof') liveCtx.rdl._dateTouched = true;
          refreshSheetAndParams();
        });
      });

      // Custom Rev 10 Searchable Comboboxes (always anchored BELOW the input box)
      root.querySelectorAll('.rdl-combo[data-combo-wrap]').forEach(wrap => {
        const k = wrap.getAttribute('data-combo-wrap');
        const inp = wrap.querySelector('.rdl-combo-input');
        const menu = wrap.querySelector('.rdl-combo-menu');
        const caret = wrap.querySelector('.rdl-combo-caret');
        const clearBtn = wrap.querySelector('.rdl-combo-clear');
        const cfg = getParamComboConfig(k, liveCtx);
        if (!inp || !menu || !cfg) return;

        let currentMatches = [];
        let activeIdx = -1;
        let blurTimer = null;

        menu.addEventListener('mousedown', ev => {
          ev.preventDefault();
        });

        const chooseOption = (opt) => {
          if (!opt) return;
          clearTimeout(blurTimer);
          inp.dataset.typing = '';
          inp.dataset.rawValue = String(opt.value);
          inp.dataset.displayLabel = opt.label;
          inp.value = opt.label;
          liveCtx.rdl.params[k] = opt.value;
          if (k === 'hrStaff') {
            liveCtx.rdl.params.hrBatchTargets = null;
            liveCtx.rdl.params.hrEmp = '';
          }
          closeAllCombos(null);
          refreshSheetAndParams();
        };

        const renderMenu = (useInputQuery) => {
          const rawQ = useInputQuery ? String(inp.value || '').trim() : '';
          const ql = rawQ.toLowerCase();
          const tokens = ql ? ql.split(/\s+/).filter(Boolean) : [];
          let filtered;
          if (!tokens.length) {
            filtered = cfg.options;
          } else {
            const exact = [];
            const freqOrdered = [];
            for (let i = 0; i < cfg.options.length; i++) {
              const o = cfg.options[i];
              let ok = true;
              for (let ti = 0; ti < tokens.length; ti++) {
                if (!o.q.includes(tokens[ti])) { ok = false; break; }
              }
              if (!ok) continue;
              const mainLow = (o.main || '').toLowerCase();
              const codeLow = (o.code || '').toLowerCase();
              if (mainLow === ql || codeLow === ql || codeLow === '#' + ql) {
                exact.push(o);
              } else {
                freqOrdered.push(o);
              }
            }
            filtered = exact.concat(freqOrdered);
          }

          const MAX_SHOW = 45;
          currentMatches = filtered.slice(0, MAX_SHOW);
          const curRaw = String(liveCtx.rdl.params[k] !== undefined ? liveCtx.rdl.params[k] : '');
          if (tokens.length) {
            activeIdx = currentMatches.length ? 0 : -1;
          } else {
            activeIdx = currentMatches.findIndex(o => String(o.value) === curRaw);
          }

          closeAllCombos(wrap);
          const statusTxt = tokens.length
            ? (filtered.length
              ? `<b>${fmtNum(filtered.length)}</b> match${filtered.length === 1 ? '' : 'es'} for "${esc(rawQ)}"${filtered.length > MAX_SHOW ? ` · top ${MAX_SHOW}` : ''}`
              : `No matches for "${esc(rawQ)}" — try another name, number or date`)
            : `<b>${fmtNum(cfg.options.length)}</b> ${esc(cfg.label.toLowerCase())} options · Type name, # or date to search`;

          menu.innerHTML = `
            <div class="rdl-combo-status">${statusTxt}</div>
            <div class="rdl-combo-list">
              ${currentMatches.map((opt, idx) => {
                const isSelected = String(opt.value) === curRaw;
                const isAct = idx === activeIdx;
                return `
                  <div class="rdl-combo-item ${isSelected ? 'is-selected' : ''} ${isAct ? 'active' : ''}" role="option" data-combo-idx="${idx}">
                    <div class="rdl-opt-left">
                      ${opt.code ? `<span class="rdl-opt-code">${highlightComboMatch(opt.code, rawQ)}</span>` : ''}
                      <span class="rdl-opt-main">${highlightComboMatch(opt.main, rawQ)}</span>
                    </div>
                    <div class="rdl-opt-right">
                      ${opt.meta ? `<span class="rdl-opt-meta">${highlightComboMatch(opt.meta, rawQ)}</span>` : ''}
                      ${isSelected ? `<span class="rdl-opt-check" aria-hidden="true">✓</span>` : ''}
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          `;
          menu.hidden = false;
          wrap.classList.add('open');

          menu.querySelectorAll('.rdl-combo-item').forEach(row => {
            row.addEventListener('mousedown', ev => {
              ev.preventDefault();
              const idx = Number(row.getAttribute('data-combo-idx'));
              if (currentMatches[idx]) chooseOption(currentMatches[idx]);
            });
            row.addEventListener('mouseenter', () => {
              activeIdx = Number(row.getAttribute('data-combo-idx'));
              menu.querySelectorAll('.rdl-combo-item').forEach((r, ri) => r.classList.toggle('active', ri === activeIdx));
            });
          });
        };

        const enterSearchMode = (forceRender = false) => {
          clearTimeout(blurTimer);
          if (inp.dataset.typing === '1' && !menu.hidden && !forceRender) return;
          if (inp.dataset.typing !== '1') {
            inp.dataset.origPlaceholder = inp.placeholder;
            inp.placeholder = `Search ${cfg.label.toLowerCase()} by name, # or date… (${inp.dataset.displayLabel || ''})`;
            inp.value = '';
            inp.dataset.typing = '1';
          }
          renderMenu(Boolean(inp.value.trim()));
        };

        inp.addEventListener('focus', () => enterSearchMode(false));
        let openedOnMousedown = false;
        inp.addEventListener('mousedown', () => {
          clearTimeout(blurTimer);
          openedOnMousedown = menu.hidden;
        });
        inp.addEventListener('click', () => {
          clearTimeout(blurTimer);
          const justOpened = openedOnMousedown;
          openedOnMousedown = false;
          const selLen = (typeof inp.selectionStart === 'number' && typeof inp.selectionEnd === 'number')
            ? (inp.selectionEnd - inp.selectionStart)
            : 0;
          if (selLen >= 2 || (selLen > 0 && !justOpened)) {
            if (!menu.hidden) {
              menu.hidden = true;
              wrap.classList.remove('open');
            }
            return;
          }
          if (menu.hidden) enterSearchMode(true);
        });
        inp.addEventListener('input', () => {
          clearTimeout(blurTimer);
          inp.dataset.typing = '1';
          renderMenu(true);
        });

        // Support programmatic change events (e.g. headless verification scripts setting inp.value)
        inp.addEventListener('change', () => {
          if (inp.dataset.typing === '1') return;
          const v = String(inp.value || '').trim();
          const hit = cfg.options.find(o => String(o.value) === v || o.label === v || o.main === v);
          if (hit) {
            liveCtx.rdl.params[k] = hit.value;
            if (k === 'hrStaff') {
              liveCtx.rdl.params.hrBatchTargets = null;
              liveCtx.rdl.params.hrEmp = '';
            }
            refreshSheetAndParams();
          }
        });

        inp.addEventListener('blur', () => {
          clearTimeout(blurTimer);
          blurTimer = setTimeout(() => {
            if (document.activeElement !== inp) closeSingleCombo(wrap);
          }, 150);
        });

        inp.addEventListener('keydown', ev => {
          if (menu.hidden) {
            if (ev.key === 'ArrowDown') {
              ev.preventDefault();
              enterSearchMode();
            }
            return;
          }
          if (ev.key === 'ArrowDown') {
            ev.preventDefault();
            if (!currentMatches.length) return;
            activeIdx = (activeIdx + 1) % currentMatches.length;
            const items = menu.querySelectorAll('.rdl-combo-item');
            items.forEach((r, ri) => r.classList.toggle('active', ri === activeIdx));
            if (items[activeIdx]) items[activeIdx].scrollIntoView({ block: 'nearest' });
          } else if (ev.key === 'ArrowUp') {
            ev.preventDefault();
            if (!currentMatches.length) return;
            activeIdx = (activeIdx - 1 + currentMatches.length) % currentMatches.length;
            const items = menu.querySelectorAll('.rdl-combo-item');
            items.forEach((r, ri) => r.classList.toggle('active', ri === activeIdx));
            if (items[activeIdx]) items[activeIdx].scrollIntoView({ block: 'nearest' });
          } else if (ev.key === 'Enter') {
            ev.preventDefault();
            const pick = currentMatches[activeIdx >= 0 ? activeIdx : 0];
            if (pick) chooseOption(pick);
          } else if (ev.key === 'Escape') {
            ev.preventDefault();
            ev.stopPropagation();
            closeAllCombos(null);
          } else if (ev.key === 'Tab') {
            closeAllCombos(null);
          }
        });

        if (caret) {
          caret.addEventListener('mousedown', ev => {
            ev.preventDefault();
            if (!menu.hidden) {
              closeAllCombos(null);
              inp.blur();
            } else {
              try { inp.focus({ preventScroll: true }); } catch (_) {}
              enterSearchMode();
            }
          });
        }

        if (clearBtn) {
          clearBtn.addEventListener('mousedown', ev => {
            ev.preventDefault();
            const hasAll = cfg.options[0] && cfg.options[0].value === 'ALL';
            if (inp.dataset.typing === '1' && inp.value) {
              inp.value = '';
              renderMenu(false);
              try { inp.focus({ preventScroll: true }); } catch (_) {}
            } else if (hasAll && String(liveCtx.rdl.params[k]) !== 'ALL') {
              chooseOption(cfg.options[0]);
            } else {
              try { inp.focus({ preventScroll: true }); } catch (_) {}
              enterSearchMode();
            }
          });
        }
      });

      // Prev / Next document record stepper buttons (for Sales Invoice, Delivery Ticket, Receipt Voucher)
      root.querySelectorAll('[data-rdl-step]').forEach(btn => {
        btn.addEventListener('click', () => {
          const k = btn.getAttribute('data-rdl-step');
          const dir = Number(btn.getAttribute('data-step-dir') || 1);
          const cfg = getParamComboConfig(k, liveCtx);
          if (!cfg || !cfg.options.length) return;
          const cur = String(liveCtx.rdl.params[k] || '');
          const idx = Math.max(0, cfg.options.findIndex(o => String(o.value) === cur));
          const nextIdx = (idx + dir + cfg.options.length) % cfg.options.length;
          liveCtx.rdl.params[k] = cfg.options[nextIdx].value;
          if (k === 'hrStaff') {
            liveCtx.rdl.params.hrBatchTargets = null;
            liveCtx.rdl.params.hrEmp = '';
          }
          refreshSheetAndParams();
        });
      });

      root.querySelectorAll('[data-clear-hr-batch]').forEach(btn => {
        btn.addEventListener('click', () => {
          liveCtx.rdl.params.hrBatchTargets = null;
          liveCtx.rdl.params.hrEmp = '';
          refreshSheetAndParams();
        });
      });

      root.querySelectorAll('[data-rdl-period]').forEach(btn => {
        btn.addEventListener('click', () => {
          liveCtx.rdl.params.period = btn.dataset.rdlPeriod || 'Month';
          refreshSheetAndParams();
        });
      });
      root.querySelectorAll('[data-rdl-leg]').forEach(btn => {
        btn.addEventListener('click', () => {
          liveCtx.rdl.params.leg = _normStmt16Leg(btn.dataset.rdlLeg);
          refreshSheetAndParams();
        });
      });
      root.querySelectorAll('[data-hr-pack-mode]').forEach(btn => {
        btn.addEventListener('click', () => {
          liveCtx.rdl.params.hrPackMode = btn.dataset.hrPackMode || 'both';
          refreshSheetAndParams();
        });
      });
      root.querySelectorAll('[data-hr-pack-lang]').forEach(btn => {
        btn.addEventListener('click', () => {
          liveCtx.rdl.params.hrPackLang = btn.dataset.hrPackLang || 'bi';
          refreshSheetAndParams();
        });
      });
      root.querySelectorAll('[data-hr-bordereau-param]').forEach(sel => {
        sel.addEventListener('change', () => {
          const k = sel.dataset.hrBordereauParam;
          if (k) liveCtx.rdl.params[k] = sel.value || '';
          refreshSheetAndParams();
        });
      });
      root.querySelectorAll('[data-hr-bordereau-period]').forEach(btn => {
        btn.addEventListener('click', () => {
          liveCtx.rdl.params.hrBordereauPeriod = btn.dataset.hrBordereauPeriod || 'annual';
          refreshSheetAndParams();
        });
      });
      const bordCsvBtn = root.querySelector('#hrBordereauCsvBtn');
      if (bordCsvBtn) {
        bordCsvBtn.addEventListener('click', () => exportCnssBordereauCsv(liveCtx));
      }

      const viewBtn = root.querySelector('#rdlViewReportBtn');
      if (viewBtn) {
        viewBtn.addEventListener('click', () => {
          root.querySelectorAll('input.rdl-date-input[data-rdl-param]').forEach(inp => {
            const k = inp.dataset.rdlParam;
            liveCtx.rdl.params[k] = inp.value;
          });
          root.querySelectorAll('input.rdl-combo-input[data-rdl-param]').forEach(inp => {
            const k = inp.dataset.rdlParam;
            if (inp.dataset.typing === '1' && inp.value.trim()) {
              const cfg = getParamComboConfig(k, liveCtx);
              const q = inp.value.trim().toLowerCase();
              const hit = cfg && cfg.options.find(o => o.q.includes(q));
              if (hit) liveCtx.rdl.params[k] = hit.value;
            } else if (inp.dataset.rawValue !== undefined) {
              liveCtx.rdl.params[k] = inp.dataset.rawValue;
            }
          });
          refreshSheetAndParams();
        });
      }

      const resetBtn = root.querySelector('#rdlResetParamsBtn');
      if (resetBtn) {
        resetBtn.addEventListener('click', () => {
          delete STATE.rdl;
          ensureRdlState(STATE, SEED);
          refreshSheetAndParams();
        });
      }
    }

    function enHeaderText(el) {
      if (!el || typeof document === 'undefined' || !document.createTreeWalker) return ((el && el.textContent) || '').replace(/\s+/g, ' ').trim();
      const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let out = '', n;
      while ((n = w.nextNode())) {
        out += (n.__enText !== undefined ? n.__enText : (n.nodeValue || ''));
      }
      return out.replace(/\s+/g, ' ').trim();
    }

    function wireTableSorting() {
      root.querySelectorAll('#printableSheet table.rdl-table:not(.rdl-cmp-table):not(.rdl-stmt16-disc-table) thead th').forEach((th, colIdx) => {
        th.style.cursor = 'pointer';
        th.setAttribute('aria-label', `${enHeaderText(th)} — click to sort`);
        th.addEventListener('click', () => {
          const tbl = th.closest('table');
          const tbody = tbl && tbl.querySelector('tbody');
          if (!tbody) return;
          const rows = [...tbody.querySelectorAll('tr:not(.rdl-interactive-group-row)')];
          if (rows.some(r => r.classList.contains('rdl-group-row') || r.classList.contains('rdl-subtotal-row'))) return;
          const dir = th.dataset.sortDir === 'asc' ? 'desc' : 'asc';
          th.dataset.sortDir = dir;
          rows.sort((a, b) => {
            const va = (a.children[colIdx] ? a.children[colIdx].innerText : '').trim();
            const vb = (b.children[colIdx] ? b.children[colIdx].innerText : '').trim();
            const na = parseFloat(va.replace(/[^0-9.-]/g, ''));
            const nb = parseFloat(vb.replace(/[^0-9.-]/g, ''));
            if (!isNaN(na) && !isNaN(nb)) return dir === 'asc' ? na - nb : nb - na;
            return dir === 'asc' ? va.localeCompare(vb) : vb.localeCompare(va);
          });
          rows.forEach(r => tbody.appendChild(r));
          if (typeof tbl._rdlRefreshInteractive === 'function') {
            tbl._rdlRefreshInteractive();
          }
        });
      });
    }

    function wireInteractiveSheetEnhancements(meta) {
      const sheet = root.querySelector('#printableSheet');
      if (!sheet) return;
      sheet.querySelectorAll('table.rdl-table tbody td, table.rdl-table tfoot td').forEach(td => {
        if (td.querySelector('input, select, textarea, button, u, .badge, .rel-link, [data-masked-payroll], .cell-empty, .cell-zero')) return;
        const txt = (td.textContent || '').trim();
        if (txt === '-' || txt === '—') {
          if (txt === '-' && td.childElementCount === 0) td.textContent = '—';
          td.classList.add('cell-empty');
        } else if ((td.classList.contains('r') || td.classList.contains('num')) && /^[+-]?(?:\$0(?:\.00)?|0(?:\.00)?\s*(?:LL|LBP|USD)?)$/i.test(txt)) {
          td.classList.add('cell-zero');
        }
      });
      sheet.querySelectorAll('[title]').forEach(el => {
        if (el.tagName === 'IFRAME' || (el.closest && el.closest('svg'))) return;
        const tVal = el.getAttribute('title');
        if (tVal && !el.hasAttribute('data-ui-tip')) el.setAttribute('data-ui-tip', tVal);
        el.removeAttribute('title');
      });

      // 1. Multi-section switcher bar + collapsible section headings (for RDL-01, RDL-02, RDL-18, etc.)
      const secTitles = [...sheet.querySelectorAll('.rdl-sec-title')];
      if (secTitles.length >= 2) {
        const secMeta = secTitles.map((secEl, idx) => {
          const rawLabel = (secEl.textContent || '').replace(/\s+/g, ' ').trim();
          const shortLabel = rawLabel.split(/\s+[—–/]\s+/)[0].trim();
          secEl.dataset.rdlSecIdx = String(idx);
          if (!secEl.querySelector('.rdl-sec-caret')) {
            const caret = document.createElement('span');
            caret.className = 'rdl-sec-caret no-print';
            caret.textContent = '▾';
            secEl.appendChild(caret);
          }
          const bodyNodes = [];
          let nxt = secEl.nextElementSibling;
          while (nxt && !nxt.classList.contains('rdl-sec-title') && !nxt.classList.contains('rdl-sign-row') && !nxt.classList.contains('rdl-footer')) {
            nxt.dataset.rdlSecBody = String(idx);
            bodyNodes.push(nxt);
            nxt = nxt.nextElementSibling;
          }
          const tbl = bodyNodes.find(n => n.tagName === 'TABLE') || null;
          const rowCnt = tbl ? tbl.querySelectorAll('tbody tr:not(.rdl-group-row):not(.rdl-subtotal-row)').length : 0;
          secEl.addEventListener('click', () => {
            const collapsed = secEl.classList.toggle('is-sec-collapsed');
            bodyNodes.forEach(n => n.classList.toggle('rdl-sec-collapsed-body', collapsed));
          });
          return { idx, shortLabel, rowCnt, secEl, bodyNodes };
        });

        const secBar = document.createElement('div');
        secBar.className = 'rdl-sheet-sec-bar no-print';
        secBar.innerHTML = `
          <span class="rdl-sheet-sec-lbl">Report Sections</span>
          <div class="rdl-sheet-sec-pills" role="tablist" aria-label="Isolate report section">
            <button type="button" class="rdl-sheet-sec-pill active" data-rdl-sec-pill="all">
              <span>All Sections</span>
              <span class="rdl-sec-pill-cnt">${secMeta.length}</span>
            </button>
            ${secMeta.map(s => `
              <button type="button" class="rdl-sheet-sec-pill" data-rdl-sec-pill="${s.idx}">
                <span>${esc(s.shortLabel)}</span>
                ${s.rowCnt ? `<span class="rdl-sec-pill-cnt">${s.rowCnt}</span>` : ''}
              </button>
            `).join('')}
          </div>
        `;
        secTitles[0].parentNode.insertBefore(secBar, secTitles[0]);

        secBar.querySelectorAll('[data-rdl-sec-pill]').forEach(btn => {
          btn.addEventListener('click', () => {
            const target = btn.getAttribute('data-rdl-sec-pill');
            secBar.querySelectorAll('[data-rdl-sec-pill]').forEach(b => b.classList.toggle('active', b === btn));
            secMeta.forEach(s => {
              const show = target === 'all' || String(s.idx) === target;
              s.secEl.classList.toggle('rdl-sec-filtered-out', !show);
              s.bodyNodes.forEach(n => n.classList.toggle('rdl-sec-filtered-out', !show));
              if (show && target !== 'all') {
                s.secEl.classList.remove('is-sec-collapsed');
                s.bodyNodes.forEach(n => n.classList.remove('rdl-sec-collapsed-body'));
              }
            });
          });
        });
      }

      // 2. Interactive table grouping, inline filter & 12-row pagination for data tables
      const tables = [...sheet.querySelectorAll('table.rdl-table:not(.rdl-cmp-table):not(.rdl-stmt16-disc-table)')];
      tables.forEach((tbl, tblIdx) => {
        const tbody = tbl.querySelector('tbody');
        const thead = tbl.querySelector('thead');
        if (!tbody || !thead) return;
        const initialRows = [...tbody.querySelectorAll('tr')];
        if (initialRows.length <= 6) return;
        if (initialRows.some(r => r.classList.contains('rdl-group-row') || r.classList.contains('rdl-subtotal-row'))) return;

        const ths = [...thead.querySelectorAll('th')];
        if (!ths.length) return;

        // Discover candidate group-by dimensions
        const groupOptions = [];
        ths.forEach((th, colIdx) => {
          if (th.classList.contains('num')) return;
          const hdrTxt = enHeaderText(th);
          if (!hdrTxt || /^#$|^no\.?$|^id$|^je\s*#$|^voucher|^ticket|^ref|^description|^notes/i.test(hdrTxt)) return;
          if (/^date$/i.test(hdrTxt)) {
            const months = new Set();
            initialRows.forEach(r => {
              const cellTxt = (r.children[colIdx] ? r.children[colIdx].textContent : '').trim();
              if (/^\d{4}-\d{2}/.test(cellTxt)) months.add(cellTxt.slice(0, 7));
            });
            if (months.size >= 2) {
              groupOptions.push({ key: `month:${colIdx}`, label: 'Month', colIdx, mode: 'month' });
            }
            return;
          }
          const vals = new Set();
          initialRows.forEach(r => {
            const v = (r.children[colIdx] ? r.children[colIdx].textContent : '').replace(/\s+/g, ' ').trim();
            if (v) vals.add(v);
          });
          if (vals.size >= 2 && vals.size <= Math.min(48, initialRows.length - 1)) {
            groupOptions.push({ key: `col:${colIdx}`, label: hdrTxt.replace(/\s*\/.*$/, ''), colIdx, mode: 'col' });
          }
        });

        // Fallback smart tier grouping for aging / balance tables (e.g. RDL-13 Aged Receivables, RDL-15 Supplier Balances, RDL-05 Trial Balance)
        const has90PlusCol = ths.findIndex(th => /90\+\s*days/i.test(enHeaderText(th)));
        if (has90PlusCol >= 0) {
          groupOptions.unshift({ key: 'tier:aging', label: 'Aging Tier', colIdx: 1, mode: 'aging', idx90: has90PlusCol });
        }
        if (groupOptions.length < 2) {
          const primaryNumIdx = ths.findIndex(th => /total|balance|net|amount/i.test(enHeaderText(th)) && th.classList.contains('num'));
          if (primaryNumIdx >= 0) {
            groupOptions.push({ key: `tier:bal:${primaryNumIdx}`, label: 'Balance Tier', colIdx: 1, mode: 'balance', numIdx: primaryNumIdx });
          }
        }

        const topGroups = groupOptions.slice(0, 3);
        const state = {
          groupKey: 'none',
          searchQ: '',
          pageSize: initialRows.length > 12 ? 12 : 0, // 0 = All
          page: 1,
          expandedGroups: new Set()
        };

        const parseCellNum = (cell) => {
          if (!cell) return 0;
          const txt = (cell.textContent || '').replace(/[^0-9.-]/g, '');
          const n = parseFloat(txt);
          return Number.isFinite(n) ? n : 0;
        };

        const getRowGroupValue = (tr, grp) => {
          if (!grp) return 'All';
          if (grp.mode === 'month') {
            const d = (tr.children[grp.colIdx] ? tr.children[grp.colIdx].textContent : '').trim();
            return /^\d{4}-\d{2}/.test(d) ? d.slice(0, 7) : (d || 'Undated');
          }
          if (grp.mode === 'aging') {
            const c90 = parseCellNum(tr.children[grp.idx90]);
            const c60 = parseCellNum(tr.children[grp.idx90 - 1]);
            const c30 = parseCellNum(tr.children[grp.idx90 - 2]);
            if (c90 > 0) return '1 · 90+ Days Overdue (Critical)';
            if (c60 > 0) return '2 · 61–90 Days Past Due';
            if (c30 > 0) return '3 · 31–60 Days Past Due';
            return '4 · Current (0–30 Days)';
          }
          if (grp.mode === 'balance') {
            const v = Math.abs(parseCellNum(tr.children[grp.numIdx]));
            if (v >= 25000) return '1 · High Exposure ($25,000+)';
            if (v >= 5000) return '2 · Medium ($5,000 – $25,000)';
            if (v > 0) return '3 · Standard (< $5,000)';
            return '4 · Zero / Settled ($0)';
          }
          const raw = (tr.children[grp.colIdx] ? tr.children[grp.colIdx].textContent : '').replace(/\s+/g, ' ').trim();
          return raw || 'Unspecified';
        };

        const ctrlBar = document.createElement('div');
        ctrlBar.className = 'rdl-tbl-ctrl-bar no-print';
        ctrlBar.dataset.rdlTblIdx = String(tblIdx);
        tbl.parentNode.insertBefore(ctrlBar, tbl);

        const applyTableState = () => {
          // Always remove previously injected interactive group summary rows first
          tbody.querySelectorAll('tr.rdl-interactive-group-row').forEach(r => r.remove());
          const rawRows = [...tbody.querySelectorAll('tr:not(.rdl-interactive-group-row)')];
          const q = state.searchQ.trim().toLowerCase();

          const matchedRows = [];
          rawRows.forEach(tr => {
            tr.classList.remove('rdl-row-search-hidden', 'rdl-row-paged-hidden', 'rdl-row-grouped-hidden');
            const match = !q || (tr.textContent || '').toLowerCase().includes(q);
            if (!match) {
              tr.classList.add('rdl-row-search-hidden');
            } else {
              matchedRows.push(tr);
            }
          });

          const activeGrp = topGroups.find(g => g.key === state.groupKey) || null;
          let totalPages = 1;
          let rangeLabel = `${matchedRows.length} rows`;

          if (activeGrp) {
            // Grouped mode: aggregate matchedRows into summary buckets while keeping rawRows in tbody
            const buckets = new Map();
            matchedRows.forEach(tr => {
              const gVal = getRowGroupValue(tr, activeGrp);
              if (!buckets.has(gVal)) {
                buckets.set(gVal, { key: gVal, rows: [], sums: new Array(ths.length).fill(0) });
              }
              const b = buckets.get(gVal);
              b.rows.push(tr);
              ths.forEach((th, cIdx) => {
                if (!th.classList.contains('num')) return;
                b.sums[cIdx] += parseCellNum(tr.children[cIdx]);
              });
            });

            // Sort buckets: if label starts with "1 ·", sort alphabetically; otherwise sort by last summable column desc
            const sumColIdx = (() => {
              for (let i = ths.length - 1; i >= 0; i--) {
                const h = enHeaderText(ths[i]);
                if (ths[i].classList.contains('num') && !/%|avg|rate|price/i.test(h)) return i;
              }
              return -1;
            })();

            const sortedBuckets = [...buckets.values()].sort((a, b) => {
              if (/^\d\s*·/.test(a.key) && /^\d\s*·/.test(b.key)) return a.key.localeCompare(b.key);
              if (activeGrp.mode === 'month') return b.key.localeCompare(a.key);
              if (sumColIdx >= 0 && Math.abs(b.sums[sumColIdx]) !== Math.abs(a.sums[sumColIdx])) {
                return Math.abs(b.sums[sumColIdx]) - Math.abs(a.sums[sumColIdx]);
              }
              return b.rows.length - a.rows.length;
            });

            // Reorder tbody so each group header precedes its detail rows
            const labelSpan = Math.max(1, ths.findIndex(th => th.classList.contains('num')));
            sortedBuckets.forEach(b => {
              const isExpanded = state.expandedGroups.has(b.key);
              const gTr = document.createElement('tr');
              gTr.className = `rdl-interactive-group-row ${isExpanded ? 'is-expanded' : ''}`;
              gTr.dataset.groupBucket = b.key;

              const cellsHtml = [];
              cellsHtml.push(`
                <td colspan="${labelSpan}" class="rdl-igrp-title-cell">
                  <span class="rdl-igrp-caret">${isExpanded ? '▾' : '▸'}</span>
                  <span class="rdl-igrp-label">${esc(b.key)}</span>
                  <span class="rdl-igrp-count">${b.rows.length} ${b.rows.length === 1 ? 'row' : 'rows'}</span>
                  <span class="rdl-igrp-hint">${isExpanded ? 'Click to collapse' : 'Click to expand rows'}</span>
                </td>
              `);
              for (let cIdx = labelSpan; cIdx < ths.length; cIdx++) {
                const th = ths[cIdx];
                const hdrTxt = enHeaderText(th);
                if (!th.classList.contains('num')) {
                  cellsHtml.push(`<td></td>`);
                } else if (/%|avg|unit|price|rate|running/i.test(hdrTxt)) {
                  cellsHtml.push(`<td class="num muted">—</td>`);
                } else {
                  const isCurrency = /\$|usd|dr|cr|debit|credit|billed|collected|balance|total|amount|net|vat|cost|pay|ar|ap|current|days/i.test(hdrTxt);
                  const val = b.sums[cIdx];
                  cellsHtml.push(`<td class="num bold">${isCurrency ? fmtUsd(val) : fmtNum(val, 1)}</td>`);
                }
              }
              gTr.innerHTML = cellsHtml.join('');
              gTr.addEventListener('click', () => {
                if (state.expandedGroups.has(b.key)) state.expandedGroups.delete(b.key);
                else state.expandedGroups.add(b.key);
                applyTableState();
              });
              tbody.appendChild(gTr);
              b.rows.forEach(r => {
                r.classList.toggle('rdl-row-grouped-hidden', !isExpanded);
                tbody.appendChild(r);
              });
            });
            // Keep non-matched rows at the end of tbody (still hidden by .rdl-row-search-hidden)
            rawRows.filter(r => r.classList.contains('rdl-row-search-hidden')).forEach(r => tbody.appendChild(r));
            rangeLabel = `${sortedBuckets.length} groups (${matchedRows.length} rows)`;
          } else {
            // Detail view with pagination
            const ps = state.pageSize > 0 ? state.pageSize : matchedRows.length;
            totalPages = Math.max(1, Math.ceil(matchedRows.length / Math.max(1, ps)));
            if (state.page > totalPages) state.page = totalPages;
            if (state.page < 1) state.page = 1;
            const startIdx = state.pageSize > 0 ? (state.page - 1) * state.pageSize : 0;
            const endIdx = state.pageSize > 0 ? Math.min(matchedRows.length, startIdx + state.pageSize) : matchedRows.length;
            matchedRows.forEach((tr, idx) => {
              const onPage = idx >= startIdx && idx < endIdx;
              tr.classList.toggle('rdl-row-paged-hidden', !onPage);
            });
            rangeLabel = matchedRows.length
              ? `${startIdx + 1}–${endIdx} of ${matchedRows.length} rows`
              : `0 of ${rawRows.length} rows`;
          }

          // Render control bar HTML (preserve focus if user is typing in table search input)
          const activeSearchEl = ctrlBar.querySelector('.rdl-tbl-search-inp');
          const hadFocus = activeSearchEl && document.activeElement === activeSearchEl;
          const selStart = hadFocus ? activeSearchEl.selectionStart : null;

          ctrlBar.innerHTML = `
            <div class="rdl-tbl-ctrl-left">
              <span class="rdl-tbl-ctrl-lbl">View</span>
              <button type="button" class="rdl-tbl-grp-pill ${state.groupKey === 'none' ? 'active' : ''}" data-tbl-grp="none">
                Detail Rows (${matchedRows.length})
              </button>
              ${topGroups.map(g => `
                <button type="button" class="rdl-tbl-grp-pill ${state.groupKey === g.key ? 'active' : ''}" data-tbl-grp="${esc(g.key)}">
                  Group by ${esc(g.label)}
                </button>
              `).join('')}
              ${activeGrp ? `
                <button type="button" class="rdl-tbl-expand-all-btn" data-tbl-expand-toggle="1">
                  ${state.expandedGroups.size > 0 ? 'Collapse All' : 'Expand All'}
                </button>
              ` : ''}
            </div>
            <div class="rdl-tbl-ctrl-right">
              <input type="search" class="rdl-tbl-search-inp" placeholder="Filter table rows..." value="${esc(state.searchQ)}" aria-label="Filter table rows" />
              ${!activeGrp && rawRows.length > 12 ? `
                <div class="rdl-tbl-pagesize" role="group" aria-label="Rows per page">
                  ${[12, 25, 50, 0].map(sz => `
                    <button type="button" class="rdl-tbl-sz-btn ${state.pageSize === sz ? 'active' : ''}" data-tbl-sz="${sz}">
                      ${sz === 0 ? 'All' : sz}
                    </button>
                  `).join('')}
                </div>
                <div class="rdl-tbl-pager" role="group" aria-label="Table pagination">
                  <button type="button" class="rdl-tbl-pg-btn" data-tbl-pg="-1" ${state.page <= 1 ? 'disabled' : ''} aria-label="Previous page">‹</button>
                  <span class="rdl-tbl-pg-info">${rangeLabel}</span>
                  <button type="button" class="rdl-tbl-pg-btn" data-tbl-pg="1" ${state.page >= totalPages ? 'disabled' : ''} aria-label="Next page">›</button>
                </div>
              ` : `<span class="rdl-tbl-pg-info">${rangeLabel}</span>`}
            </div>
          `;

          ctrlBar.querySelectorAll('[data-tbl-grp]').forEach(btn => {
            btn.addEventListener('click', () => {
              state.groupKey = btn.getAttribute('data-tbl-grp') || 'none';
              state.expandedGroups.clear();
              state.page = 1;
              applyTableState();
            });
          });

          const expBtn = ctrlBar.querySelector('[data-tbl-expand-toggle]');
          if (expBtn) {
            expBtn.addEventListener('click', () => {
              if (state.expandedGroups.size > 0) {
                state.expandedGroups.clear();
              } else {
                tbody.querySelectorAll('tr.rdl-interactive-group-row').forEach(r => {
                  if (r.dataset.groupBucket) state.expandedGroups.add(r.dataset.groupBucket);
                });
              }
              applyTableState();
            });
          }

          ctrlBar.querySelectorAll('[data-tbl-sz]').forEach(btn => {
            btn.addEventListener('click', () => {
              state.pageSize = Number(btn.getAttribute('data-tbl-sz') || 0);
              state.page = 1;
              applyTableState();
            });
          });

          ctrlBar.querySelectorAll('[data-tbl-pg]').forEach(btn => {
            btn.addEventListener('click', () => {
              const dir = Number(btn.getAttribute('data-tbl-pg') || 1);
              state.page = Math.max(1, Math.min(totalPages, state.page + dir));
              applyTableState();
            });
          });

          const newSearchEl = ctrlBar.querySelector('.rdl-tbl-search-inp');
          if (newSearchEl) {
            newSearchEl.addEventListener('input', () => {
              state.searchQ = newSearchEl.value || '';
              state.page = 1;
              applyTableState();
            });
            if (hadFocus) {
              try {
                newSearchEl.focus({ preventScroll: true });
                if (typeof selStart === 'number') newSearchEl.setSelectionRange(selStart, selStart);
              } catch (_) {}
            }
          }
          if (window.MFG_I18N && typeof window.MFG_I18N.getLang === 'function' && window.MFG_I18N.getLang() !== 'en' && typeof window.MFG_I18N.translateDom === 'function') {
            window.MFG_I18N.translateDom(ctrlBar);
            tbody.querySelectorAll('tr.rdl-interactive-group-row').forEach(r => window.MFG_I18N.translateDom(r));
          }
        };

        tbl._rdlRefreshInteractive = applyTableState;
        applyTableState();
      });

      sheet.querySelectorAll('[data-rdl-prepayday-staff]').forEach(btn => {
        if (btn.dataset.boundPrePayday === '1') return;
        btn.dataset.boundPrePayday = '1';
        btn.addEventListener('click', ev => {
          ev.stopPropagation();
          const staff = btn.getAttribute('data-rdl-prepayday-staff') || '';
          const co = btn.getAttribute('data-rdl-prepayday-co') || '';
          const ym = btn.getAttribute('data-rdl-prepayday-ym') || '';
          if (typeof window !== 'undefined' && window.MFG_AI_EDGE && typeof window.MFG_AI_EDGE.openPrePaydaySummaryModal === 'function') {
            window.MFG_AI_EDGE.openPrePaydaySummaryModal({ staff, company: co, month: ym });
          }
        });
      });
    }

    wireParamControls();
    wireTableSorting();
    const initialCatalog = getVisibleRdlCatalog(STATE);
    if (!initialCatalog.length) {
      syncPinnedStatementCoverNote(root, STATE);
      return;
    }
    const initialId = String(STATE.activeStatement || '01').padStart(2, '0');
    const initialMeta = initialCatalog.find(x => x.id === initialId) || initialCatalog[0];
    if (!initialMeta) return;
    syncPinnedStatementCoverNote(root, STATE);
    wireInteractiveSheetEnhancements(initialMeta, ctx);
  }

  window.MFG_RDL = {
    RDL_CATALOG,
    getVisibleRdlCatalog,
    renderStatementsView,
    wireStatementsEvents,
    renderRdlSheet,
    renderSheet: renderRdlSheet,
    buildRdlContext,
    ensureState: ensureRdlState,
    openStmt14ShareModal,
    closeStmt14ShareModal,
    buildStmt14Model,
    buildStmt14ConfirmationText,
    openStmt16ShareModal,
    buildStmt16Model,
    buildStmt16ConfirmationText,
    getStmt16DiscrepancyRows,
    buildStmt16DiscrepancyText,
    buildStmt16DiscrepancyCsv,
    parseStmt16VendorSoaText,
    compareStmt16WithVendorRows,
    resetStmt16CompareState,
    getParamComboConfig,
    buildJournalEntries,
    fiscalYearStartIso,
    computeSubAccountWindow,
    computeTrialBalanceModel,
    // Gate hook (pure, no state): the diesel tank costing of the statements ledger.
    _costDieselStock: costDieselStock,
    // Gate hook: the models behind statements 02 to 05 and 19 (build/verify_statement_books.mjs).
    _stmtModels: { bs: computeBalanceSheetModel, is: computeIncomeModel, cf: computeCashFlowModel, tb: computeTrialBalanceModel, recon: computePlReconModel, booksKept: stmtBooksKept, isDemo: stmtIsDemo },
    computeStatementSnapshot,
    syncPinnedStatementCoverNote,
    getCoaAccountsForInd,
    getDomainRdlTerms,
    computeCnssNominalBordereau,
    buildCnssBordereauCsv
  };
  if (typeof window !== 'undefined') {
    window.__mfgComputeCnssNominalBordereau = computeCnssNominalBordereau;
    window.__mfgBuildCnssBordereauCsv = buildCnssBordereauCsv;
  }
})();
