/**
 * ISABI Systems - Parameterized Aggregator Payout Statement Parser & Reconciliation Engine
 * Pure JS (CSV/TSV + OOXML .xlsx via unpackXlsxSheets).
 * Zero hardcoded tenant, currency, or country constants.
 */

import { unpackXlsxSheets } from './client_workbook.js';

export const MAX_STATEMENT_RAW_BYTES = 4 * 1024 * 1024;
export const MAX_STATEMENT_JSON_BYTES = 6 * 1024 * 1024;
export const MAX_STATEMENT_ROWS = 5000;
export const MAX_STATEMENTS_PER_TENANT = 240;
export const MAX_MAPPINGS_PER_TENANT = 60;

// Claims lifecycle of one statement batch, in fixed lifecycle order. No stored row means 'open_claim'.
export const AGG_CLAIM_STATUSES = ['open_claim', 'submitted', 'credit_note_received', 'written_off'];
export const MAX_CLAIM_HISTORY = 10;
const MAX_CLAIM_REF_LEN = 64;
const MAX_CLAIM_NOTE_LEN = 280;

const FORMULA_ERROR_RE = /^#(REF!|DIV\/0!|VALUE!|NAME\?|N\/A|NUM!|NULL!|GETTING_DATA|SPILL!|CALC!)/i;

const MONTH_MAP = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

export const CANONICAL_AGG_FIELDS = [
  {
    key: 'store',
    required: true,
    label: 'Store / Branch',
    aliases: ['store', 'store name', 'branch', 'branch name', 'outlet', 'restaurant', 'location', 'site id', 'site_id', 'الفرع', 'اسم الفرع', 'المطعم', 'magasin', 'succursale'],
  },
  {
    key: 'platform',
    required: false,
    label: 'Platform',
    aliases: ['platform', 'aggregator', 'channel', 'partner', 'app', 'delivery app', 'المنصة', 'تطبيق التوصيل', 'plateforme', 'agrégateur'],
  },
  {
    key: 'period',
    required: false,
    label: 'Period / Month',
    aliases: ['period', 'month', 'billing period', 'statement month', 'payout date', 'statement date', 'date', 'الشهر', 'الفترة', 'التاريخ', 'période', 'mois'],
  },
  {
    key: 'gross_sales',
    required: true,
    label: 'Gross Sales',
    aliases: ['gross sales', 'gross order sales', 'order subtotal', 'subtotal', 'gmv', 'sales', 'order value', 'food sales', 'إجمالي المبيعات', 'قيمة الطلبات', 'المبيعات', 'ventes brutes'],
  },
  {
    key: 'base_commission',
    required: false,
    label: 'Base Commission',
    aliases: ['base commission', 'commission', 'commission amount', 'platform commission', 'aggregator fee', 'aggregator fees', 'service fee', 'العمولة', 'عمولة المنصة', 'commission de base', 'commission'],
  },
  {
    key: 'promo_cofunding',
    required: false,
    label: 'Promo Co-Funding',
    aliases: ['promo co-funding', 'promo cofunding', 'promo', 'promotions', 'discount', 'discounts', 'vouchers', 'vendor discount', 'merchant discount', 'co-funded discount', 'الخصومات', 'خصم ممول', 'العروض', 'remises', 'promotions'],
  },
  {
    key: 'ad_spend',
    required: false,
    label: 'CPC / Ads',
    aliases: ['cpc / ads', 'cpc ads', 'ad spend', 'ads', 'cpc', 'marketing', 'marketing fee', 'sponsored', 'visibility', 'الإعلانات', 'التسويق', 'publicité'],
  },
  {
    key: 'refunds_penalties',
    required: false,
    label: 'Refunds & Penalties',
    aliases: ['refunds & penalties', 'refunds and penalties', 'refunds', 'chargebacks', 'penalties', 'cancellations', 'rejected orders', 'adjustments debit', 'customer compensation', 'المرتجعات', 'الغرامات', 'الطلبات الملغاة', 'remboursements'],
  },
  {
    key: 'vat_on_fees',
    required: false,
    label: 'VAT on Fees',
    aliases: ['vat on fees', 'fee vat', 'vat', 'tax on commission', 'vat 15%', 'ضريبة القيمة المضافة', 'الضريبة', 'tva'],
  },
  {
    key: 'other_deductions',
    required: false,
    label: 'Other Fees',
    aliases: ['other fees', 'other deductions', 'payment gateway fee', 'delivery fee deduction', 'other', 'رسوم أخرى', 'استقطاعات أخرى', 'autres frais'],
  },
  {
    key: 'net_payout',
    required: false,
    label: 'Net Payout',
    aliases: ['net payout', 'net remittance', 'net settlement', 'payout', 'bank transfer', 'amount payable', 'net amount', 'صافي التحويل', 'صافي المستحق', 'المبلغ الصافي', 'versement net'],
  },
  {
    key: 'order_count',
    required: false,
    label: 'Orders',
    aliases: ['orders', 'order count', 'completed orders', 'transactions', 'عدد الطلبات', 'الطلبات', 'commandes'],
  },
];

function makeAggError(status, code, error) {
  return { ok: false, status, code, error };
}

export function sanitizeSpreadsheetLabel(raw, maxLen = 120) {
  let s = String(raw == null ? '' : raw).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  while (/^[=+\-@\t\r]/.test(s)) {
    s = s.slice(1).trim();
  }
  return s.slice(0, maxLen);
}

const PLAT_ALIAS_MAP = {
  'طلبات': 'talabat',
  'جاهز': 'jahez',
  'هنقرستيشن': 'hungerstation',
  'هنغرستيشن': 'hungerstation',
  'كيتا': 'keeta',
  'ديليفيرو': 'deliveroo',
  'كاري': 'cari',
  'تويو': 'toyou',
  'نينجا': 'ninja',
  'ذا_شيفز': 'the_chefz',
};

export function normPlatformKey(raw) {
  const k = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/['"`]/g, '')
    .replace(/[^a-z0-9\u0600-\u06ff]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'other';
  return PLAT_ALIAS_MAP[k] || k;
}

function normHeaderToken(raw) {
  return String(raw == null ? '' : raw)
    .replace(/^\ufeff/, '')
    .trim()
    .toLowerCase()
    .replace(/[_/\\-]+/g, ' ')
    .replace(/[^\p{L}\p{N}% ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normStoreToken(raw) {
  return String(raw == null ? '' : raw)
    .trim()
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function roundTo(val, dec) {
  const n = Number(val || 0);
  if (!Number.isFinite(n) || n === 0) return 0;
  const factor = Math.pow(10, dec);
  const sign = n < 0 ? -1 : 1;
  const rounded = sign * Math.round((Math.abs(n) + 1e-12) * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * Recoverable claim of one stored statement batch, in the statement currency: the audited
 * summary figure (cap overcharge + unexplained payout shortfall), else the sum of its store rows.
 */
export function aggregatorStatementClaimAmount(summary, rows, decimals) {
  const dec = Number.isInteger(decimals) ? decimals : 2;
  const s = summary && typeof summary === 'object' ? summary : {};
  const fromSummary = Number(s.recoverableClaim);
  if (s.recoverableClaim !== undefined && s.recoverableClaim !== null && Number.isFinite(fromSummary)) {
    return roundTo(Math.max(0, fromSummary), dec);
  }
  let over = 0;
  let short = 0;
  (Array.isArray(rows) ? rows : []).forEach((r) => {
    over += Number((r && r.commission_overcharge) || 0) || 0;
    short += Number((r && r.unexplained_shortfall) || 0) || 0;
  });
  return roundTo(Math.max(0, roundTo(over, dec) + roundTo(short, dec)), dec);
}

/**
 * Validates a claim status change against the batch's claim amount (statement currency).
 * Credit Note Received needs a credit-note reference and a settled amount above zero and at most the
 * claim plus one minor unit (partial settlement allowed). Amounts are compared in integer minor units.
 */
export function validateAggregatorClaimUpdate(body, { claimAmount, decimals }) {
  const dec = Number.isInteger(decimals) ? decimals : 2;
  const factor = Math.pow(10, dec);
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const status = typeof b.status === 'string' ? b.status.trim().toLowerCase() : '';
  if (!AGG_CLAIM_STATUSES.includes(status)) {
    return makeAggError(400, 'invalid_status', 'Claim status must be one of open_claim, submitted, credit_note_received or written_off.');
  }
  const claimMinor = Math.round(Math.max(0, Number(claimAmount) || 0) * factor);
  if (!(claimMinor > 0)) {
    return makeAggError(422, 'no_recoverable_claim', 'This statement carries no recoverable claim.');
  }
  const note = typeof b.note === 'string' ? sanitizeSpreadsheetLabel(b.note, MAX_CLAIM_NOTE_LEN) : '';
  if (status !== 'credit_note_received') {
    return { ok: true, value: { status, settledAmount: 0, creditNoteRef: '', note } };
  }
  const ref = typeof b.creditNoteRef === 'string' ? sanitizeSpreadsheetLabel(b.creditNoteRef, MAX_CLAIM_REF_LEN) : '';
  if (!ref) {
    return makeAggError(422, 'credit_note_ref_required', 'A credit-note reference is required when the credit note is received.');
  }
  const raw = b.settledAmount;
  let n = NaN;
  if (typeof raw === 'number') {
    n = raw;
  } else if (typeof raw === 'string' && /^[ \t\n\r\f\v]*[0-9]+(?:\.[0-9]+)?[ \t\n\r\f\v]*$/.test(raw)) {
    n = Number(raw.trim());
  }
  if (!Number.isFinite(n) || n <= 0) {
    return makeAggError(422, 'invalid_settled_amount', 'Settled amount must be a positive number.');
  }
  const settledMinor = Math.round(n * factor);
  if (settledMinor <= 0) {
    return makeAggError(422, 'invalid_settled_amount', 'Settled amount must be a positive number.');
  }
  if (settledMinor > claimMinor + 1) {
    return makeAggError(422, 'settled_exceeds_claim', 'Settled amount cannot exceed the recoverable claim.');
  }
  // One minor unit of input tolerance (statement rounding), but the stored and logged settlement never exceeds the claim
  const storedMinor = Math.min(settledMinor, claimMinor);
  return { ok: true, value: { status, settledAmount: storedMinor / factor, creditNoteRef: ref, note } };
}

/** Appends one transition to a claim history, keeping the most recent MAX_CLAIM_HISTORY entries. */
export function nextAggregatorClaimHistory(prevHistoryJson, entry) {
  let hist = [];
  try { hist = JSON.parse(String(prevHistoryJson || '[]')); } catch (_) { hist = []; }
  if (!Array.isArray(hist)) hist = [];
  hist.push(entry);
  return hist.slice(-MAX_CLAIM_HISTORY);
}

function parseDelimitedText(text) {
  const clean = String(text || '').replace(/^\ufeff/, '');
  const sampleLines = clean.split(/\r?\n/).filter(l => l.trim().length > 0).slice(0, 6);
  const candidates = [',', ';', '\t'];
  let bestDelim = ',';
  let bestScore = -1;
  for (const d of candidates) {
    const counts = sampleLines.map(l => {
      let inQ = false;
      let c = 0;
      for (let i = 0; i < l.length; i += 1) {
        const ch = l[i];
        if (ch === '"') inQ = !inQ;
        else if (!inQ && ch === d) c += 1;
      }
      return c;
    });
    const minC = counts.length ? Math.min(...counts) : 0;
    const sumC = counts.reduce((a, b) => a + b, 0);
    const score = minC > 0 ? (minC * 100 + sumC) : sumC;
    if (score > bestScore && sumC > 0) {
      bestScore = score;
      bestDelim = d;
    }
  }

  const rows = [];
  let curRow = [];
  let curCell = '';
  let inQuotes = false;
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          curCell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        curCell += ch;
      }
    } else if (ch === '"' && curCell.length === 0) {
      inQuotes = true;
    } else if (ch === bestDelim) {
      curRow.push(curCell);
      curCell = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i += 1;
      curRow.push(curCell);
      if (curRow.some(c => String(c || '').trim() !== '')) rows.push(curRow);
      curRow = [];
      curCell = '';
      if (rows.length >= MAX_STATEMENT_ROWS + 25) {
        throw makeAggError(413, 'too_many_rows', `Statement exceeds ${MAX_STATEMENT_ROWS} row limit.`);
      }
    } else if (ch === '\n') {
      curRow.push(curCell);
      if (curRow.some(c => String(c || '').trim() !== '')) rows.push(curRow);
      curRow = [];
      curCell = '';
      if (rows.length >= MAX_STATEMENT_ROWS + 25) {
        throw makeAggError(413, 'too_many_rows', `Statement exceeds ${MAX_STATEMENT_ROWS} row limit.`);
      }
    } else {
      curCell += ch;
    }
  }
  if (curCell.length > 0 || curRow.length > 0) {
    curRow.push(curCell);
    if (curRow.some(c => String(c || '').trim() !== '')) rows.push(curRow);
  }
  for (let rIdx = 0; rIdx < rows.length; rIdx += 1) {
    for (let cIdx = 0; cIdx < rows[rIdx].length; cIdx += 1) {
      const v = String(rows[rIdx][cIdx] == null ? '' : rows[rIdx][cIdx]).trim();
      if (FORMULA_ERROR_RE.test(v)) {
        throw makeAggError(422, 'formula_error', `Formula error '${v}' in CSV row ${rIdx + 1}.`);
      }
    }
  }
  return { rows, delim: bestDelim };
}

export async function extractStatementTable(fileName, rawBytes, requestedSheet = '') {
  if (!(rawBytes instanceof Uint8Array) || rawBytes.byteLength === 0) {
    return makeAggError(400, 'empty_file', 'Uploaded statement file is empty.');
  }
  if (rawBytes.byteLength > MAX_STATEMENT_RAW_BYTES) {
    return makeAggError(413, 'file_too_large', 'Statement file exceeds 4 MB upload limit.');
  }
  const cleanName = sanitizeSpreadsheetLabel(String(fileName || '').replace(/.*[/\\]/, ''), 140);
  if (!/\.(csv|tsv|xlsx)$/i.test(cleanName)) {
    return makeAggError(400, 'invalid_file_type', 'Please select a valid .csv, .tsv, or .xlsx statement file.');
  }

  let sheetNames = [];
  let selectedSheet = '';
  let rawRows = [];
  let detectedDelim = '';

  if (/\.xlsx$/i.test(cleanName)) {
    const unpacked = await unpackXlsxSheets(rawBytes);
    if (!unpacked.ok) return unpacked;
    const sheets = unpacked.sheets || {};
    sheetNames = Object.keys(sheets);
    if (!sheetNames.length) {
      return makeAggError(422, 'empty_statement', 'Workbook contains no worksheet tabs.');
    }
    const sheetToRows = (sh) => {
      if (Array.isArray(sh)) return sh;
      if (sh && typeof sh === 'object') {
        const hdr = Array.isArray(sh.headers) && sh.headers.length ? [sh.headers] : [];
        const bdy = Array.isArray(sh.rows) ? sh.rows : [];
        return hdr.concat(bdy);
      }
      return [];
    };
    if (requestedSheet && sheets[requestedSheet]) {
      selectedSheet = requestedSheet;
    } else {
      selectedSheet = sheetNames.find(n => !/^(read\s*me|lists|columns)$/i.test(n.trim()) && sheetToRows(sheets[n]).length >= 2)
        || sheetNames[0];
    }
    rawRows = sheetToRows(sheets[selectedSheet]);
  } else {
    let text = '';
    try {
      text = new TextDecoder('utf-8', { fatal: false }).decode(rawBytes);
    } catch (_) {
      return makeAggError(400, 'invalid_encoding', 'Unable to decode statement text as UTF-8.');
    }
    try {
      const parsedCsv = parseDelimitedText(text);
      rawRows = parsedCsv.rows;
      detectedDelim = parsedCsv.delim;
    } catch (err) {
      if (err && err.ok === false) return err;
      return makeAggError(422, 'csv_parse_error', (err && err.message) || 'Unable to parse CSV statement.');
    }
    selectedSheet = 'CSV';
    sheetNames = ['CSV'];
  }

  const nonEmptyRows = rawRows
    .map(r => (Array.isArray(r) ? r.map(c => (c == null ? '' : String(c).trim())) : []))
    .filter(r => r.some(c => c !== ''));

  if (nonEmptyRows.length < 2) {
    return makeAggError(422, 'empty_statement', 'Statement must contain a header row and at least one data row.');
  }
  if (nonEmptyRows.length - 1 > MAX_STATEMENT_ROWS) {
    return makeAggError(413, 'too_many_rows', `Statement exceeds ${MAX_STATEMENT_ROWS} row limit.`);
  }

  // Locate header row among first 20 non-empty rows
  const allAliasNorms = new Set();
  for (const f of CANONICAL_AGG_FIELDS) {
    for (const a of f.aliases) allAliasNorms.add(normHeaderToken(a));
  }
  let headerRowIdx = -1;
  let bestHitScore = -1;
  for (let i = 0; i < Math.min(20, nonEmptyRows.length - 1); i += 1) {
    const row = nonEmptyRows[i];
    const filled = row.filter(c => c !== '');
    if (filled.length < 2) continue;
    let aliasHits = 0;
    for (const c of filled) {
      if (allAliasNorms.has(normHeaderToken(c))) aliasHits += 1;
    }
    const score = aliasHits * 10 + filled.length;
    if (aliasHits >= 2 && score > bestHitScore) {
      bestHitScore = score;
      headerRowIdx = i;
    }
  }
  if (headerRowIdx < 0) {
    headerRowIdx = nonEmptyRows.findIndex(r => r.filter(c => c !== '').length >= 2);
    if (headerRowIdx < 0) headerRowIdx = 0;
  }

  const rawHeaders = nonEmptyRows[headerRowIdx];
  const seenHeaders = new Map();
  const headers = [];
  for (let i = 0; i < rawHeaders.length; i += 1) {
    const base = rawHeaders[i] ? sanitizeSpreadsheetLabel(rawHeaders[i], 80) : `Column ${i + 1}`;
    const cnt = (seenHeaders.get(base) || 0) + 1;
    seenHeaders.set(base, cnt);
    headers.push(cnt > 1 ? `${base} (${cnt})` : base);
  }
  const dataRows = nonEmptyRows.slice(headerRowIdx + 1);
  return {
    ok: true,
    fileName: cleanName,
    sheetNames,
    selectedSheet,
    delim: detectedDelim,
    headers,
    dataRows,
  };
}

function autoDetectColumnMap(headers) {
  const normHeaders = headers.map(h => normHeaderToken(h));
  const usedIdx = new Set();
  const map = {};

  // Pass 1: exact normalized alias match in alias-priority order
  for (const field of CANONICAL_AGG_FIELDS) {
    for (const rawAl of field.aliases) {
      const na = normHeaderToken(rawAl);
      if (!na) continue;
      const idx = normHeaders.findIndex((nh, i) => !usedIdx.has(i) && nh === na);
      if (idx >= 0) {
        map[field.key] = headers[idx];
        usedIdx.add(idx);
        break;
      }
    }
  }
  // Pass 2: substring token match for remaining unmapped fields
  for (const field of CANONICAL_AGG_FIELDS) {
    if (map[field.key]) continue;
    const aliases = field.aliases.map(normHeaderToken).filter(a => a.length >= 4);
    const idx = normHeaders.findIndex((nh, i) => !usedIdx.has(i) && nh && aliases.some(a => nh.includes(a)));
    if (idx >= 0) {
      map[field.key] = headers[idx];
      usedIdx.add(idx);
    }
  }
  return map;
}

function resolveMappingCandidate(headers, explicitMap, savedMappings, defaultPlatform, defaultPeriod, allowedEntities) {
  const headerSet = new Set(headers);
  const autoMap = autoDetectColumnMap(headers);
  const resolved = {};

  const mergeMapObj = (src) => {
    if (!src || typeof src !== 'object' || Array.isArray(src)) return;
    for (const field of CANONICAL_AGG_FIELDS) {
      const h = src[field.key];
      if (typeof h === 'string' && h.trim() && headerSet.has(h.trim()) && !resolved[field.key]) {
        resolved[field.key] = h.trim();
      }
    }
  };

  // 1. Explicit columnMap from user has highest priority
  mergeMapObj(explicitMap);

  // 2. Saved mapping matching defaultPlatform (preferring entity-specific over '*')
  const defPlatKey = defaultPlatform ? normPlatformKey(defaultPlatform) : '';
  const allowAll = Array.isArray(allowedEntities) && allowedEntities.includes('*');
  const allowedSet = new Set(Array.isArray(allowedEntities) ? allowedEntities : []);
  const scopedSaved = (Array.isArray(savedMappings) ? savedMappings : []).filter(m => {
    const ek = String(m.entityKey || '*');
    return allowAll || ek === '*' || allowedSet.has(ek);
  });
  if (defPlatKey) {
    const exactEntitySaved = scopedSaved.find(m => m.mappingKey === defPlatKey && m.entityKey !== '*');
    const wildSaved = scopedSaved.find(m => m.mappingKey === defPlatKey && m.entityKey === '*');
    if (exactEntitySaved) mergeMapObj(exactEntitySaved.columnMap);
    if (wildSaved) mergeMapObj(wildSaved.columnMap);
  }
  // Also try any saved mapping whose saved headers match current file headers
  const hasAnyDedOrNet = () => ['base_commission', 'promo_cofunding', 'ad_spend', 'refunds_penalties', 'vat_on_fees', 'other_deductions', 'net_payout']
    .some(k => Boolean(resolved[k]));
  if (!resolved.store || !resolved.gross_sales || !hasAnyDedOrNet()) {
    let bestSaved = null;
    let bestMatches = 0;
    for (const m of scopedSaved) {
      const cm = m.columnMap || {};
      const hits = Object.values(cm).filter(v => typeof v === 'string' && headerSet.has(v)).length;
      if (hits >= 3 && hits > bestMatches) {
        bestMatches = hits;
        bestSaved = cm;
      }
    }
    if (bestSaved) mergeMapObj(bestSaved);
  }

  // 3. Auto-detected aliases fill remaining slots
  mergeMapObj(autoMap);

  const missingFields = [];
  if (!resolved.store) missingFields.push('store');
  if (!resolved.gross_sales) missingFields.push('gross_sales');
  if (!resolved.platform && !String(defaultPlatform || '').trim()) missingFields.push('platform');
  if (!resolved.period && !/^\d{4}-(0[1-9]|1[0-2])$/.test(String(defaultPeriod || '').trim())) missingFields.push('period');
  const hasDeductionOrNet = ['base_commission', 'promo_cofunding', 'ad_spend', 'refunds_penalties', 'vat_on_fees', 'other_deductions', 'net_payout']
    .some(k => Boolean(resolved[k]));
  if (!hasDeductionOrNet) missingFields.push('base_commission');

  return {
    resolvedMap: resolved,
    complete: missingFields.length === 0,
    missingFields,
  };
}

function parseAggPeriod(rawVal) {
  const s = String(rawVal == null ? '' : rawVal).trim();
  if (!s) return '';
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(s)) return s;
  let m = s.match(/^(\d{4})[-/](0?[1-9]|1[0-2])(?:[-/]\d{1,2})?$/);
  if (m) return `${m[1]}-${String(Number(m[2])).padStart(2, '0')}`;
  m = s.match(/^(?:0?[1-9]|[12]\d|3[01])[-/](0?[1-9]|1[0-2])[-/](\d{4})$/);
  if (m) return `${m[2]}-${String(Number(m[1])).padStart(2, '0')}`;
  m = s.match(/^(0?[1-9]|1[0-2])[-/](\d{4})$/);
  if (m) return `${m[2]}-${String(Number(m[1])).padStart(2, '0')}`;
  m = s.match(/^([A-Za-z]+)[-/\s]+(\d{4})$/);
  if (m && MONTH_MAP[m[1].toLowerCase()]) {
    return `${m[2]}-${String(MONTH_MAP[m[1].toLowerCase()]).padStart(2, '0')}`;
  }
  m = s.match(/^(\d{4})[-/\s]+([A-Za-z]+)$/);
  if (m && MONTH_MAP[m[2].toLowerCase()]) {
    return `${m[1]}-${String(MONTH_MAP[m[2].toLowerCase()]).padStart(2, '0')}`;
  }
  if (/^\d{5}(?:\.\d+)?$/.test(s)) {
    const serial = Math.floor(Number(s));
    if (serial >= 30000 && serial <= 65000) {
      const dt = new Date(Date.UTC(1899, 11, 30) + serial * 86400000);
      if (!Number.isNaN(dt.getTime())) {
        return dt.toISOString().slice(0, 7);
      }
    }
  }
  return '';
}

function parseAggMoney(rawVal, fieldLabel, rowNum, decimalCommaHint = false) {
  let s = String(rawVal == null ? '' : rawVal).trim();
  if (!s || s === '-' || s === '--') return { blank: true, value: 0 };
  if (FORMULA_ERROR_RE.test(s)) {
    throw makeAggError(422, 'formula_error', `Formula error '${s}' in ${fieldLabel} at row ${rowNum}.`);
  }
  if (/%/.test(s)) {
    throw makeAggError(422, 'invalid_number', `Percentage '${s}' is not valid for monetary column '${fieldLabel}' at row ${rowNum}.`);
  }
  let neg = false;
  if (s.startsWith('(') && s.endsWith(')')) {
    neg = true;
    s = s.slice(1, -1).trim();
  }
  s = s.replace(/[$€£\u00a0\s]+/g, '').replace(/^[A-Za-z]{2,4}(?=[-+\d.])|(?<=[\d.,])[A-Za-z]{2,4}$/g, '').trim();
  if (!s || s === '-') return { blank: true, value: 0 };
  if (/^0[xXbBoO]/.test(s) || /_/.test(s)) {
    throw makeAggError(422, 'invalid_number', `Invalid number '${rawVal}' in '${fieldLabel}' at row ${rowNum}.`);
  }
  if (s.includes(',') && s.includes('.')) {
    if (s.lastIndexOf(',') > s.lastIndexOf('.') && /,\d{1,3}$/.test(s)) {
      s = s.replace(/\./g, '').replace(',', '.');
    } else {
      s = s.replace(/,/g, '');
    }
  } else if (s.includes(',')) {
    if (decimalCommaHint && /^[+-]?\d+,\d{1,4}$/.test(s)) {
      s = s.replace(',', '.');
    } else if (/^[+-]?\d{1,3}(?:,\d{3})+$/.test(s)) {
      s = s.replace(/,/g, '');
    } else if (/^[+-]?\d+,\d{1,2}$/.test(s)) {
      s = s.replace(',', '.');
    } else {
      throw makeAggError(422, 'invalid_number', `Ambiguous comma number '${rawVal}' in '${fieldLabel}' at row ${rowNum}.`);
    }
  }
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(s)) {
    throw makeAggError(422, 'invalid_number', `Invalid number '${rawVal}' in '${fieldLabel}' at row ${rowNum}.`);
  }
  let n = Number(s);
  if (!Number.isFinite(n)) {
    throw makeAggError(422, 'invalid_number', `Invalid number '${rawVal}' in '${fieldLabel}' at row ${rowNum}.`);
  }
  if (Math.abs(n) < 1e-9) n = 0;
  return { blank: false, value: neg ? -Math.abs(n) : n };
}

function buildStoreMatcher(doc) {
  const stores = Array.isArray(doc && doc.stores) ? doc.stores : [];
  const exactMap = new Map();
  const normMap = new Map();
  const uniqueNormCandidates = new Map();

  for (const st of stores) {
    if (!st || !st.site_id) continue;
    const isHq = String(st.status || '').trim().toUpperCase() === 'HQ';
    const keys = [st.site_id, st.name_en, st.name_ar].filter(Boolean);
    for (const k of keys) {
      const low = String(k).trim().toLowerCase();
      if (low && (!isHq || k === st.site_id)) {
        if (!exactMap.has(low)) exactMap.set(low, st);
      }
      const nk = normStoreToken(k);
      if (nk && !isHq) {
        if (!normMap.has(nk)) normMap.set(nk, st);
        const set = uniqueNormCandidates.get(nk) || new Set();
        set.add(st.site_id);
        uniqueNormCandidates.set(nk, set);
      }
    }
  }
  return (rawStore) => {
    const low = String(rawStore || '').trim().toLowerCase();
    if (!low) return null;
    if (exactMap.has(low)) return exactMap.get(low);
    const nk = normStoreToken(rawStore);
    if (!nk) return null;
    if (normMap.has(nk)) return normMap.get(nk);
    // Partial unambiguous match (e.g. short branch name inside full store label)
    const hits = [];
    for (const st of stores) {
      if (!st || String(st.status || '').trim().toUpperCase() === 'HQ') continue;
      const nEn = normStoreToken(st.name_en);
      const nAr = normStoreToken(st.name_ar);
      if ((nEn && (nEn.includes(nk) || nk.includes(nEn))) || (nAr && (nAr.includes(nk) || nk.includes(nAr)))) {
        hits.push(st);
      }
    }
    return hits.length === 1 ? hits[0] : null;
  };
}

export async function parseAndReconcileAggregatorStatement({
  fileName,
  rawBytes,
  files = null,
  doc,
  allowedEntities,
  savedMappings = [],
  columnMap = null,
  defaultPlatform = '',
  defaultPeriod = '',
  requestedSheet = '',
  dryRun = false,
}) {
  const inputList = Array.isArray(files) && files.length
    ? files
    : [{ fileName, rawBytes }];
  const totalRaw = inputList.reduce((acc, f) => acc + (f && f.rawBytes instanceof Uint8Array ? f.rawBytes.byteLength : 0), 0);
  if (totalRaw > MAX_STATEMENT_RAW_BYTES) {
    return makeAggError(413, 'file_too_large', 'Combined statement files exceed 4 MB upload limit.');
  }

  const extractedList = [];
  for (const item of inputList) {
    const ext = await extractStatementTable(item.fileName, item.rawBytes, requestedSheet);
    if (!ext.ok) return ext;
    const mRes = resolveMappingCandidate(
      ext.headers,
      columnMap,
      savedMappings,
      defaultPlatform,
      defaultPeriod,
      allowedEntities
    );
    if (!mRes.complete) {
      if (dryRun) {
        return {
          ok: true,
          dryRun: true,
          needsMapping: true,
          fileName: ext.fileName,
          sheetNames: ext.sheetNames,
          selectedSheet: ext.selectedSheet,
          detectedHeaders: ext.headers,
          sampleRows: ext.dataRows.slice(0, 4).map(r => ext.headers.map((_, idx) => String(r[idx] || ''))),
          suggestedMap: mRes.resolvedMap,
          missingFields: mRes.missingFields,
        };
      }
      return makeAggError(
        422,
        'mapping_incomplete',
        'Column mapping is incomplete. Map Store, Gross Sales, and at least one Fee or Net Payout column before applying.'
      );
    }
    extractedList.push({ ext, map: mRes.resolvedMap });
  }

  const primary = extractedList[0];
  const { headers, sheetNames, selectedSheet } = primary.ext;
  const map = primary.map;

  const allowAll = Array.isArray(allowedEntities) && allowedEntities.includes('*');
  const allowedSet = new Set(Array.isArray(allowedEntities) ? allowedEntities : []);
  const findStore = buildStoreMatcher(doc);
  const currMeta = (doc && doc.currencyMeta && typeof doc.currencyMeta === 'object') ? doc.currencyMeta : {};
  const entByKey = new Map((Array.isArray(doc && doc.entities) ? doc.entities : []).map(e => [String(e.key || ''), e]));
  const contracts = Array.isArray(doc && doc.aggregatorContracts) ? doc.aggregatorContracts : [];
  const pnlByKey = new Map();
  for (const r of (Array.isArray(doc && doc.monthlyStorePnl) ? doc.monthlyStorePnl : [])) {
    if (r && r.site_id && r.period) {
      pnlByKey.set(`${r.entity_key}|${r.period}|${r.site_id}`, r);
    }
  }

  const cleanDefPlatform = sanitizeSpreadsheetLabel(defaultPlatform, 64);
  const cleanDefPeriod = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(defaultPeriod || '').trim())
    ? String(defaultPeriod).trim()
    : '';

  const storeAgg = new Map();
  let parsedLineCount = 0;

  try {
    for (const part of extractedList) {
      const partHeaders = part.ext.headers;
      const partMap = part.map;
      const partDelim = part.ext.delim === ';';
      const idxOf = {};
      for (const field of CANONICAL_AGG_FIELDS) {
        idxOf[field.key] = partMap[field.key] ? partHeaders.indexOf(partMap[field.key]) : -1;
      }
      const dataRows = part.ext.dataRows;
      for (let i = 0; i < dataRows.length; i += 1) {
        const row = dataRows[i];
        const cell = (k) => {
          const idx = idxOf[k];
          return idx >= 0 && idx < row.length ? String(row[idx] == null ? '' : row[idx]).trim() : '';
        };
        const rawStore = cell('store');
        if (!rawStore || /\b(?:grand\s+|sub\s*)?totals?\b|\bsubtotal\b|^\s*sum\s*$|الإجمالي|المجموع/i.test(rawStore)) {
          continue;
        }
        const rowNum = i + 2;
        const storeObj = findStore(rawStore);
        if (!storeObj) {
          return makeAggError(422, 'unknown_store', `Unrecognized store '${rawStore}' at row ${rowNum}.`);
        }
        const ek = String(storeObj.entity_key || '').trim();
        if (!allowAll && (!ek || !allowedSet.has(ek))) {
          return makeAggError(403, 'entity_forbidden', 'Statement contains rows for an entity outside your seat permissions.');
        }

        const rawPlat = cell('platform') || cleanDefPlatform;
        if (!rawPlat) {
          return makeAggError(422, 'missing_platform', `Missing delivery platform at row ${rowNum}. Select a default platform or map the Platform column.`);
        }
        const platName = sanitizeSpreadsheetLabel(rawPlat, 64);
        const platKey = normPlatformKey(platName);

        const rawPer = cell('period') || cleanDefPeriod;
        const period = parseAggPeriod(rawPer);
        if (!period) {
          return makeAggError(422, 'invalid_period', `Invalid period '${rawPer}' at row ${rowNum}. Expected YYYY-MM.`);
        }

        const grossRes = parseAggMoney(cell('gross_sales'), 'Gross Sales', rowNum, partDelim);
        const commRes = parseAggMoney(cell('base_commission'), 'Base Commission', rowNum, partDelim);
        const promoRes = parseAggMoney(cell('promo_cofunding'), 'Promo Co-Funding', rowNum, partDelim);
        const adsRes = parseAggMoney(cell('ad_spend'), 'CPC / Ads', rowNum, partDelim);
        const refRes = parseAggMoney(cell('refunds_penalties'), 'Refunds & Penalties', rowNum, partDelim);
        const vatRes = parseAggMoney(cell('vat_on_fees'), 'VAT on Fees', rowNum, partDelim);
        const otherRes = parseAggMoney(cell('other_deductions'), 'Other Fees', rowNum, partDelim);
        const netRes = parseAggMoney(cell('net_payout'), 'Net Payout', rowNum, partDelim);
        const ordRes = parseAggMoney(cell('order_count'), 'Orders', rowNum, partDelim);

        // Skip untouched template / zero rows cleanly
        if (
          Math.abs(grossRes.value) < 1e-9
          && Math.abs(commRes.value) < 1e-9
          && Math.abs(promoRes.value) < 1e-9
          && Math.abs(adsRes.value) < 1e-9
          && Math.abs(refRes.value) < 1e-9
          && Math.abs(vatRes.value) < 1e-9
          && Math.abs(otherRes.value) < 1e-9
          && Math.abs(netRes.value) < 1e-9
        ) {
          continue;
        }

        const aggKey = `${ek}::${period}::${platKey}::${storeObj.site_id}`;
        const entObj = entByKey.get(ek);
        const curr = String((entObj && entObj.defaultCurrency) || 'USD');
        const cur = storeAgg.get(aggKey) || {
          entity_key: ek,
          country: String(storeObj.country || (entObj && entObj.country) || ''),
          currency: curr,
          period,
          platform_key: platKey,
          platform_name: platName,
          site_id: String(storeObj.site_id),
          store_name: String(storeObj.name_en || storeObj.site_id),
          order_count: 0,
          gross_sales: 0,
          base_commission: 0,
          promo_cofunding: 0,
          ad_spend: 0,
          refunds_penalties: 0,
          vat_on_fees: 0,
          other_deductions: 0,
          has_net_payout: false,
          net_payout_raw: 0,
          blank_gross: 0,
          blank_signed_ded: 0,
        };
        cur.order_count += Math.max(0, Math.round(ordRes.value));
        cur.gross_sales += grossRes.value;
        cur.base_commission += commRes.value;
        cur.promo_cofunding += promoRes.value;
        cur.ad_spend += adsRes.value;
        cur.refunds_penalties += refRes.value;
        cur.vat_on_fees += vatRes.value;
        cur.other_deductions += otherRes.value;
        if (idxOf.net_payout >= 0 && !netRes.blank) {
          cur.has_net_payout = true;
          cur.net_payout_raw += netRes.value;
        } else {
          cur.blank_gross += grossRes.value;
          cur.blank_signed_ded += (commRes.value + promoRes.value + adsRes.value + refRes.value + vatRes.value + otherRes.value);
        }
        storeAgg.set(aggKey, cur);
        parsedLineCount += 1;
      }
    }
  } catch (err) {
    if (err && err.ok === false && err.status) return err;
    return makeAggError(422, 'statement_parse_error', (err && err.message) || 'Unable to parse statement rows.');
  }

  if (!parsedLineCount || !storeAgg.size) {
    return makeAggError(422, 'empty_statement', 'No reconcilable store rows were found in the uploaded statement.');
  }

  // Build statement batches keyed by (entity_key, period, platform_key)
  const batchMap = new Map();
  for (const row of storeAgg.values()) {
    if (row.gross_sales < -0.0001) {
      return makeAggError(422, 'negative_gross_sales', `Gross Sales cannot be negative (${roundTo(row.gross_sales, 2)}) for store '${row.store_name}'.`);
    }
    const cm = currMeta[row.currency] || { decimals: 2 };
    const dec = cm.decimals != null ? Number(cm.decimals) : 2;
    const gross = roundTo(row.gross_sales, dec);
    const baseComm = roundTo(Math.abs(row.base_commission), dec);
    const promo = roundTo(Math.abs(row.promo_cofunding), dec);
    const ads = roundTo(Math.abs(row.ad_spend), dec);
    const refunds = roundTo(Math.abs(row.refunds_penalties), dec);
    const vat = roundTo(Math.abs(row.vat_on_fees), dec);
    const other = roundTo(Math.abs(row.other_deductions), dec);
    const itemized = roundTo(baseComm + promo + ads + refunds + vat + other, dec);

    let netPayout = 0;
    let totalDeductions = 0;
    let payoutMathGap = 0;
    if (row.has_net_payout) {
      const totSignedDed = row.base_commission + row.promo_cofunding + row.ad_spend + row.refunds_penalties + row.vat_on_fees + row.other_deductions;
      const dedSign = totSignedDed < 0 ? -1 : 1;
      const impliedBlank = row.blank_gross - (dedSign * row.blank_signed_ded);
      netPayout = roundTo(row.net_payout_raw + impliedBlank, dec);
      totalDeductions = roundTo(gross - netPayout, dec);
      const impliedNet = roundTo(gross - itemized, dec);
      payoutMathGap = roundTo(netPayout - impliedNet, dec);
    } else {
      totalDeductions = itemized;
      netPayout = roundTo(gross - totalDeductions, dec);
      payoutMathGap = 0;
    }

    const rowCompact = row.platform_key.replace(/_/g, '');
    const contract = contracts.find(c => {
      if (c.entity_key !== row.entity_key) return false;
      const ck = normPlatformKey(c.platform_key || c.platform);
      const ckCompact = ck.replace(/_/g, '');
      return ck === row.platform_key || ckCompact === rowCompact || (ckCompact.length >= 4 && rowCompact.includes(ckCompact));
    });
    const capPct = contract ? Number(contract.contract_cap_pct || 0) : 0;
    const baseCommPct = gross > 0 ? roundTo((baseComm / gross) * 100, 2) : 0;
    const overcharge = (capPct > 0 && baseCommPct > capPct + 0.05)
      ? roundTo(Math.max(0, baseComm - (gross * capPct / 100)), dec)
      : 0;
    const shortfall = payoutMathGap < -0.05 ? roundTo(Math.abs(payoutMathGap), dec) : 0;

    const cleanRow = {
      entity_key: row.entity_key,
      country: row.country,
      currency: row.currency,
      period: row.period,
      platform_key: row.platform_key,
      platform_name: row.platform_name,
      site_id: row.site_id,
      store_name: row.store_name,
      order_count: row.order_count,
      gross_sales: gross,
      base_commission: baseComm,
      promo_cofunding: promo,
      ad_spend: ads,
      refunds_penalties: refunds,
      vat_on_fees: vat,
      other_deductions: other,
      itemized_deductions: itemized,
      total_deductions: totalDeductions,
      net_payout: netPayout,
      payout_math_gap: payoutMathGap,
      contract_cap_pct: capPct,
      commission_overcharge: overcharge,
      unexplained_shortfall: shortfall,
      recoverable_claim: roundTo(overcharge + shortfall, dec),
    };

    const batchId = `${row.entity_key}::${row.period}::${row.platform_key}`;
    const b = batchMap.get(batchId) || {
      id: batchId,
      entityKey: row.entity_key,
      country: row.country,
      currency: row.currency,
      period: row.period,
      platformKey: row.platform_key,
      platformName: row.platform_name,
      contractCapPct: capPct,
      rows: [],
    };
    b.rows.push(cleanRow);
    batchMap.set(batchId, b);
  }

  const batches = [];
  let totalMatchedLines = 0;
  let glMatchedStores = 0;
  for (const b of batchMap.values()) {
    const cm = currMeta[b.currency] || { decimals: 2 };
    const dec = cm.decimals != null ? Number(cm.decimals) : 2;
    const grossSales = roundTo(b.rows.reduce((a, r) => a + r.gross_sales, 0), dec);
    const baseComm = roundTo(b.rows.reduce((a, r) => a + r.base_commission, 0), dec);
    const promo = roundTo(b.rows.reduce((a, r) => a + r.promo_cofunding, 0), dec);
    const ads = roundTo(b.rows.reduce((a, r) => a + r.ad_spend, 0), dec);
    const refunds = roundTo(b.rows.reduce((a, r) => a + r.refunds_penalties, 0), dec);
    const vat = roundTo(b.rows.reduce((a, r) => a + r.vat_on_fees, 0), dec);
    const other = roundTo(b.rows.reduce((a, r) => a + r.other_deductions, 0), dec);
    const totalDed = roundTo(b.rows.reduce((a, r) => a + r.total_deductions, 0), dec);
    const netPayout = roundTo(b.rows.reduce((a, r) => a + r.net_payout, 0), dec);
    const overcharge = roundTo(b.rows.reduce((a, r) => a + r.commission_overcharge, 0), dec);
    const shortfall = roundTo(b.rows.reduce((a, r) => a + r.unexplained_shortfall, 0), dec);
    const recoverable = roundTo(overcharge + shortfall, dec);
    const baseCommPct = grossSales > 0 ? roundTo((baseComm / grossSales) * 100, 2) : 0;
    const effTakePct = grossSales > 0 ? roundTo((totalDed / grossSales) * 100, 2) : 0;
    b.rows.forEach(r => {
      if (pnlByKey.has(`${r.entity_key}|${r.period}|${r.site_id}`)) glMatchedStores += 1;
    });
    totalMatchedLines += b.rows.length;
    batches.push({
      id: b.id,
      entityKey: b.entityKey,
      country: b.country,
      currency: b.currency,
      period: b.period,
      platformKey: b.platformKey,
      platformName: b.platformName,
      rows: b.rows,
      summary: {
        storeCount: b.rows.length,
        orderCount: b.rows.reduce((a, r) => a + r.order_count, 0),
        grossSales,
        baseCommission: baseComm,
        baseCommissionPct: baseCommPct,
        contractCapPct: b.contractCapPct,
        promoCofunding: promo,
        adSpend: ads,
        refundsPenalties: refunds,
        vatOnFees: vat,
        otherDeductions: other,
        totalDeductions: totalDed,
        effectiveTakeRatePct: effTakePct,
        netPayout,
        commissionOvercharge: overcharge,
        unexplainedShortfall: shortfall,
        recoverableClaim: recoverable,
      },
    });
  }

  return {
    ok: true,
    needsMapping: false,
    fileName: extractedList.length > 1 ? extractedList.map(x => x.ext.fileName).join(' + ').slice(0, 140) : primary.ext.fileName,
    sheetNames,
    selectedSheet,
    detectedHeaders: headers,
    appliedMap: map,
    batches,
    summary: {
      statementCount: batches.length,
      storeMonthRows: totalMatchedLines,
      glMatchedStores,
      parsedLineCount,
      entities: Array.from(new Set(batches.map(b => b.entityKey))).sort(),
      periods: Array.from(new Set(batches.map(b => b.period))).sort(),
      platforms: Array.from(new Set(batches.map(b => b.platformName))),
    },
  };
}
